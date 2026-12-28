// Static receiver probe: does Stabileo read the node and member load records
// that Piping writes with `supportLoadSheet` + `exportStabileoLoads`?
//
// What runs for real:
//   - Piping's WASM (`web/src/wasm`): the sheet and the export of the public
//     `pump-to-vessel` example onto a synthetic steel structure.
//   - Stabileo's engine `solve_3d`, built natively and offline from a temporary
//     copy of `../stabileo/engine/src`. Nothing in `../stabileo` is written.
//
// Run web-receiver.mjs to also pass the same merged text through the real
// Stabileo web parser and solver input builder. This standalone control keeps
// its own reader and needs no receiver web dependencies.
//
//   node experimental/structure-exchange/static-receiver.mjs [--stabileo DIR] [--keep]
//
// Exit 0: every observation matched what this file documents.
// Exit 1: an observation changed; read `changed` in the report.
// Exit 2: the probe could not run (no receiver, toolchain or offline crates).
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");

export class Unavailable extends Error {}
const unavailable = message => { throw new Unavailable(message); };

// ---- small vector helpers ---------------------------------------------------
const add = (a, b) => a.map((x, i) => x + b[i]);
const sub = (a, b) => a.map((x, i) => x - b[i]);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const maxAbs = v => v.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
/** Force and moment about the global origin of a force F and couple M acting at point p. */
const wrenchAt = (p, F, M) => [...F, ...add(M, cross(p, F))];

// ---- 1. Piping: real sheet and real export ---------------------------------
const PLACEMENT = { rotationZDeg: 90, translationM: [10, 5, 0] };
const TOLERANCE_M = 0.1;
// Independent of the exporter: +90 degrees about Z, then the translation.
const turn = ([x, y, z]) => [-y, x, z];
const place = p => add(turn(p), PLACEMENT.translationM);
// Offsets from the placed pipe support to the structure, m. All inside the tolerance.
const NODE_ARM = [0.03, 0.02, -0.04]; // "eccentric" kind: the model node sits here relative to the support
const BEAM_ARM = [0, 0.02, 0]; // "member" kind: the beam axis passes this far from the support
const KINDS = ["node", "member", "eccentric"];

function piping() {
  const wasm = join(root, "web/src/wasm");
  if (!existsSync(join(wasm, "piping_wasm_bg.wasm"))) unavailable("no built Piping WASM in web/src/wasm");
  return import(pathToFileURL(join(wasm, "piping_wasm.js")).href).then(m => {
    m.initSync({ module: readFileSync(join(wasm, "piping_wasm_bg.wasm")) });
    const cmd = request => {
      const r = JSON.parse(m.execute_command_json(JSON.stringify(request)));
      if (r.status !== "ok") throw Error("Piping refused " + request.command + ": " + r.message);
      return r.data;
    };
    const bundle = JSON.parse(m.load_example_bundle_json("pump-to-vessel")).data;
    const sheet = cmd({ command: "supportLoadSheet", network: bundle.network, conditionIndex: 0, sheetOptions: { occasional: [] } });
    return { cmd, sheet };
  });
}

/** One small fixed-base substructure per support, cycling node / member / eccentric node. */
function structure(sheet) {
  const lines = ["stabileo-model 1", "mode 3d", "# Synthetic receiver fixture. Not a designed structure.",
    "material 1 e=200000 nu=0.3", "section 1 declared=true a=0.006 iy=0.00005 iz=0.00005 j=0.0001"];
  const intent = [];
  let node = 100, member = 0, support = 0;
  const column = top => {
    const [x, y, z] = top, id = ++node, base = ++node;
    lines.push("node " + id + " " + top.join(" "), "node " + base + " " + [x, y, z - 1].join(" "),
      "member " + ++member + " frame " + base + " " + id + " materialId=1 sectionId=1",
      "support " + ++support + " " + base + " fixed3d");
    return id;
  };
  sheet.supports.forEach((s, i) => {
    const p = place(s.positionM), kind = KINDS[i % 3];
    if (kind === "node") intent.push({ kind, modelNodeId: column(p) });
    else if (kind === "eccentric") intent.push({ kind, modelNodeId: column(add(p, NODE_ARM)) });
    else {
      const a = column(add(p, [-0.4, ...BEAM_ARM.slice(1)])), b = column(add(p, [0.6, ...BEAM_ARM.slice(1)]));
      lines.push("member " + ++member + " frame " + a + " " + b + " materialId=1 sectionId=1");
      intent.push({ kind, memberId: member, aM: 0.4 });
    }
  });
  return { text: lines.join("\n") + "\n", intent };
}

// ---- 2. The probe's own reader of model code (NOT Stabileo's parser) -------
// Reads only what this fixture and the appended loads use. `name=value` values
// are JSON literals, as Stabileo's `format.ts` documents.
function readCode(text) {
  const model = { nodes: new Map(), members: new Map(), supports: [], cases: new Map(), loads: [], materials: {}, sections: {} };
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    if (!line || line.startsWith("#")) continue;
    const tokens = line.match(/[A-Za-z_][A-Za-z0-9_]*="(?:[^"\\]|\\.)*"|"(?:[^"\\]|\\.)*"|\S+/g);
    const pos = tokens.filter(t => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t));
    const fields = Object.fromEntries(tokens.filter(t => /^[A-Za-z_][A-Za-z0-9_]*=/.test(t))
      .map(t => [t.slice(0, t.indexOf("=")), JSON.parse(t.slice(t.indexOf("=") + 1))]));
    const [kw, ...p] = pos;
    if (kw === "node") model.nodes.set(Number(p[0]), p.slice(1, 4).map(Number));
    else if (kw === "member") model.members.set(Number(p[0]), { nodeI: Number(p[2]), nodeJ: Number(p[3]), ...fields });
    else if (kw === "support") model.supports.push({ nodeId: Number(p[1]), type: p[2] });
    else if (kw === "case") model.cases.set(Number(p[0]), JSON.parse(p[2]));
    else if (kw === "load") model.loads.push({ type: p[0], id: Number(p[1]), ...fields });
    else if (kw === "material") model.materials[p[0]] = { id: Number(p[0]), ...fields };
    else if (kw === "section") model.sections[p[0]] = { id: Number(p[0]), name: "probe", a: fields.a, iy: fields.iy, iz: fields.iz, j: fields.j };
    else if (!["stabileo-model", "mode"].includes(kw)) throw Error("probe reader: unexpected line: " + line);
  }
  return model;
}

/** Where a load record acts, and its global force and moment there. */
function recordPoint(model, load) {
  if (load.type === "nodal3d")
    return { at: model.nodes.get(load.nodeId), F: [load.fx, load.fy, load.fz], M: [load.mx, load.my, load.mz] };
  const m = model.members.get(load.elementId), i = model.nodes.get(m.nodeI), j = model.nodes.get(m.nodeJ);
  const L = Math.hypot(...sub(j, i));
  return { at: add(i, sub(j, i).map(x => x * load.a / L)), F: [load.px, load.py, load.pz], M: [load.mx, load.my, load.mz], member: m, L };
}

/**
 * Engine input for one case. A `nodal3d` goes to the engine's `nodal` field by
 * field, as `solver-service.ts` does. A `pointOnElement3d` with a moment or an
 * axial part cannot enter the engine as a member load, so the member is cut at
 * the point and the load goes to the new node. Stabileo's web code describes
 * that same cut (`member-point-loads.ts`); this is an imitation of it.
 */
function engineInput(model, caseId, rawMemberLoads = false) {
  const nodes = new Map(model.nodes), elements = [];
  const cuts = new Map(); // memberId -> node at the cut
  const loads = [];
  let nextNode = Math.max(...nodes.keys());
  for (const load of model.loads.filter(l => l.caseId === caseId)) {
    const r = recordPoint(model, load);
    if (load.type === "nodal3d" || !rawMemberLoads) {
      let nodeId = load.nodeId;
      if (load.type !== "nodal3d") {
        if (!cuts.has(load.elementId)) { nodes.set(++nextNode, r.at); cuts.set(load.elementId, nextNode); }
        nodeId = cuts.get(load.elementId);
      }
      loads.push({ type: "nodal", data: { nodeId, fx: r.F[0], fy: r.F[1], fz: r.F[2], mx: r.M[0], my: r.M[1], mz: r.M[2] } });
    } else {
      // Handed to the engine as written, with global components named as local ones. Diagnostic only.
      loads.push({ type: "pointOnElement", data: { elementId: load.elementId, a: load.a, px: load.px, py: load.py, pz: load.pz, mx: load.mx, my: load.my, mz: load.mz } });
    }
  }
  let nextElement = Math.max(...model.members.keys());
  for (const [id, m] of model.members) {
    const e = { type: "frame", materialId: m.materialId, sectionId: m.sectionId };
    if (!cuts.has(id)) elements.push({ id, nodeI: m.nodeI, nodeJ: m.nodeJ, ...e });
    else elements.push({ id, nodeI: m.nodeI, nodeJ: cuts.get(id), ...e }, { id: ++nextElement, nodeI: cuts.get(id), nodeJ: m.nodeJ, ...e });
  }
  const fixed = { rx: true, ry: true, rz: true, rrx: true, rry: true, rrz: true };
  return {
    nodes: Object.fromEntries([...nodes].map(([id, [x, y, z]]) => [id, { id, x, y, z }])),
    materials: Object.fromEntries(Object.entries(model.materials).map(([k, m]) => [k, { id: m.id, e: m.e, nu: m.nu }])),
    sections: model.sections,
    elements: Object.fromEntries(elements.map(e => [e.id, e])),
    supports: Object.fromEntries(model.supports.map((s, i) => [i + 1, { nodeId: s.nodeId, ...fixed }])),
    loads,
  };
}

// ---- 3. Receiver source, read only -----------------------------------------
const SOURCE = [
  ["codeParserKeepsAnyLoadType", "web/src/lib/model/code/format.ts", /case 'load':[\s\S]{0,500}s\.loads\.push\(\{ type, data: \{ id, \.\.\.fields \} \}\)/],
  ["nodal3dMapsToEngineNodal", "web/src/lib/engine/solver-service.ts", /l\.type === 'nodal3d'\) \{[\s\S]{0,200}fx: d\.fx, fy: d\.fy, fz: d\.fz, mx: d\.mx, my: d\.my, mz: d\.mz/],
  ["memberPointBranchExists", "web/src/lib/engine/solver-service.ts", /l\.type === 'pointOnElement3d'\) \{/],
  ["memberPointReadsGlobalFrame", "web/src/lib/engine/member-point-loads.ts", /\(d\.frame \?\? 'local'\) === 'global'/],
  ["memberPointMomentNeedsCut", "web/src/lib/engine/member-point-loads.ts", /throw new PointLoadNeedsCut\(m\.elementId\)/],
  ["engineRejectsMemberPointMoment", "engine/src/types/numeric.rs", /Unsupported point load field/],
];
const FIELD_TABLE = "web/src/lib/engine/model-input-numbers.ts";

function readSource(stabileo) {
  const found = {};
  for (const [name, file, pattern] of SOURCE) {
    const path = join(stabileo, file);
    found[name] = existsSync(path) && pattern.test(readFileSync(path, "utf8"));
  }
  const table = existsSync(join(stabileo, FIELD_TABLE)) ? readFileSync(join(stabileo, FIELD_TABLE), "utf8") : "";
  const list = text => text ? [...text.matchAll(/'([A-Za-z0-9]+)'/g)].map(m => m[1]) : null;
  const nodal = table.match(/nodal3d: \{\s*required: \[([^\]]*)\][\s\S]{0,80}?basicProjection: \{ required: \[([^\]]*)\]/);
  const point = table.match(/pointOnElement3d: \{ required: \[([^\]]*)\], optional: \[([^\]]*)\]/);
  return { found, fields: {
    nodal3d: nodal && { required: [...list(nodal[1]), ...list(nodal[2])], optional: [] },
    pointOnElement3d: point && { required: list(point[1]), optional: list(point[2]) },
  } };
}

// ---- 4. Temporary native build of the real engine --------------------------
function buildEngine(stabileo, keep) {
  const engine = join(stabileo, "engine");
  if (!existsSync(join(engine, "src/lib.rs"))) unavailable("no Stabileo engine at " + engine);
  const work = mkdtempSync(join(tmpdir(), "static-receiver-"));
  const cleanup = () => { if (!keep) rmSync(work, { recursive: true, force: true }); };
  try {
    cpSync(join(engine, "src"), join(work, "src"), { recursive: true });
    cpSync(join(engine, "build.rs"), join(work, "build.rs"));
    cpSync(join(stabileo, "Cargo.lock"), join(work, "Cargo.lock"));
    if (existsSync(join(stabileo, "rust-toolchain.toml"))) cpSync(join(stabileo, "rust-toolchain.toml"), join(work, "rust-toolchain.toml"));
    const manifest = readFileSync(join(engine, "Cargo.toml"), "utf8");
    writeFileSync(join(work, "Cargo.toml"), manifest.slice(0, manifest.search(/^\[\[(test|bench)\]\]/m)) + "\n[workspace]\n");
    mkdirSync(join(work, "src/bin"), { recursive: true });
    writeFileSync(join(work, "src/bin/static_receiver.rs"), `
// JSON text in, JSON text out, through the same SolverInput3D and solve_3d the
// WASM entry reaches after its typed-units layer.
use dedaliano_engine::{solver::linear::solve_3d, types::SolverInput3D};
use serde_json::{json, Value};
use std::io::Read;

fn solve(text: &str) -> Result<Value, String> {
    let input: SolverInput3D = serde_json::from_str(text).map_err(|e| format!("Parse error: {}", e))?;
    let r = solve_3d(&input)?;
    let reactions: Vec<Value> = r.reactions.iter()
        .map(|x| json!({"nodeId": x.node_id, "w": [x.fx, x.fy, x.fz, x.mx, x.my, x.mz]})).collect();
    Ok(json!({"reactions": reactions}))
}
fn main() {
    let mut text = String::new();
    std::io::stdin().read_to_string(&mut text).unwrap();
    let inputs: Vec<String> = serde_json::from_str(&text).unwrap();
    let out: Vec<Value> = inputs.iter().map(|t| solve(t).unwrap_or_else(|e| json!({"error": e}))).collect();
    println!("{}", serde_json::to_string(&out).unwrap());
}
`);
    const env = { ...process.env, CARGO_TARGET_DIR: join(work, "target"), STABILEO_GIT_COMMIT: "static-receiver", CARGO_NET_OFFLINE: "true" };
    const build = spawnSync("cargo", ["build", "--offline", "--quiet", "--bin", "static_receiver"], { cwd: work, env, encoding: "utf8" });
    if (build.status !== 0) unavailable("offline build failed: " + (build.stderr ?? build.error?.message ?? "").slice(-600));
    return { cleanup, work, env, solve(inputs) {
      const run = spawnSync(join(work, "target/debug/static_receiver"), { input: JSON.stringify(inputs.map(i => JSON.stringify(i))), encoding: "utf8", maxBuffer: 1 << 28 });
      if (run.status !== 0) unavailable("probe binary failed: " + (run.stderr ?? "").slice(-400));
      return JSON.parse(run.stdout);
    } };
  } catch (e) { cleanup(); throw e; }
}

// ---- 5. The probe -----------------------------------------------------------
export async function receiverFixture() {
  const { cmd, sheet } = await piping();
  if (sheet.units?.force !== "kN" || sheet.axes?.verticalAxis !== "Z") unavailable("the sheet's units or axes changed");
  const { text, intent } = structure(sheet);
  const transfer = cmd({ command: "exportStabileoLoads", sheet, options: { structuralModel: text, placement: PLACEMENT, toleranceM: TOLERANCE_M } });
  return { sheet, transfer, intent };
}

export async function runProbe({ stabileo = join(root, "../stabileo"), keep = false, webReceiver } = {}) {
  stabileo = resolve(stabileo);
  const { sheet, transfer, intent } = await receiverFixture();
  const model = readCode(transfer.mergedModel);

  // 5a. Attachment: every support landed on the target the fixture intends.
  const attached = transfer.supports.every((s, i) => {
    const want = intent[i], got = s.target;
    return want.kind === "member"
      ? got.kind === "member" && got.memberId === want.memberId && Math.abs(got.aM - want.aM) < 1e-9
      : got.kind === "node" && got.modelNodeId === want.modelNodeId;
  });
  const types = Object.fromEntries(["nodal3d", "pointOnElement3d"].map(t => [t, model.loads.filter(l => l.type === t).length]));

  // 5b. Exported cases against the sheet's.
  const caseIndex = new Map();
  for (const [id, name] of model.cases) caseIndex.set(id, sheet.cases.findIndex(c => name.startsWith(c.id + ":")));
  const exportedCases = [...model.cases].map(([id]) => sheet.cases[caseIndex.get(id)]?.id ?? null);
  const references = sheet.cases.filter(c => c.reference).map(c => c.id);

  // 5c. Independent wrench of each support about the global origin, from the
  // sheet alone: rotate, translate, r x F. No export field is used.
  const sheetWrench = (s, k) => {
    const l = s.loads[k];
    return wrenchAt(place(s.positionM), turn(l.slice(0, 3)), turn(l.slice(3, 6)));
  };
  // The same wrench from the record as written, about the same origin, from
  // where the record acts in the structure. Catches a wrong arm or a wrong sign
  // in one record even where another would cancel it.
  const key = l => l.type === "nodal3d" ? "n" + l.nodeId : "m" + l.elementId;
  const targetKey = t => t.kind === "node" ? "n" + t.modelNodeId : "m" + t.memberId;
  let recordError = 0, armMoment = 0, withoutArm = 0, omittedRows = 0, omittedPeak = 0, scale = 0;
  const byCase = [];
  for (const [caseId] of model.cases) {
    const k = caseIndex.get(caseId);
    const lines = new Map(model.loads.filter(l => l.caseId === caseId).map(l => [key(l), l]));
    const expected = Array(6).fill(0);
    transfer.supports.forEach((placed, i) => {
      const want = sheetWrench(sheet.supports[i], k);
      want.forEach((x, c) => expected[c] += x);
      scale = Math.max(scale, maxAbs(want));
      const line = lines.get(targetKey(placed.target));
      if (!line) { omittedRows++; omittedPeak = Math.max(omittedPeak, maxAbs(sheet.supports[i].loads[k])); return; }
      const r = recordPoint(model, line);
      recordError = Math.max(recordError, maxAbs(sub(wrenchAt(r.at, r.F, r.M), want)));
      const arm = sub(place(sheet.supports[i].positionM), r.at);
      armMoment = Math.max(armMoment, maxAbs(cross(arm, r.F)));
      // What the record would miss if the couple of the offset were left out.
      const pure = turn(sheet.supports[i].loads[k].slice(3, 6));
      withoutArm = Math.max(withoutArm, maxAbs(sub(wrenchAt(r.at, r.F, pure), want)));
    });
    byCase.push({ caseId, sheetCase: sheet.cases[k].id, expected });
  }

  // 5d. Stabileo's declared fields for the two record types.
  const source = readSource(stabileo);
  const fieldsFit = type => {
    const f = source.fields[type];
    if (!f) return null;
    const allowed = new Set([...f.required, ...f.optional, "type", "id", "caseId", "frame"]);
    return model.loads.filter(l => l.type === type).every(l => f.required.every(n => typeof l[n] === "number") && Object.keys(l).every(n => allowed.has(n)));
  };

  // 5e. Run both mappings through the same native build when the web
  // adapter is supplied. Keep its inputs separate from the control's.
  const engine = buildEngine(stabileo, keep);
  let results, web;
  try {
    web = await webReceiver?.({ sheet, transfer, intent }, engine);
    const webInputs = web ? byCase.map(c => web.inputs.get(c.caseId)) : [];
    const first = model.cases.keys().next().value;
    const tampered = structuredClone(engineInput(model, first));
    tampered.loads[0].data.fz += 1; // 1 kN that the sheet never had
    const memberLine = model.loads.find(l => l.type === "pointOnElement3d" && maxAbs([l.mx, l.my, l.mz]) > 0);
    const raw = engineInput({ ...model, loads: [memberLine] }, memberLine.caseId, true);
    results = engine.solve([...byCase.map(c => engineInput(model, c.caseId)), tampered, raw, ...webInputs]);
  } finally { engine.cleanup(); }
  const nodes = model.nodes;
  const reactionWrench = r => r.reactions.reduce((sum, x) => add(sum, wrenchAt(nodes.get(x.nodeId), x.w.slice(0, 3), x.w.slice(3, 6))), Array(6).fill(0));
  const balance = solved => byCase.map((c, i) => {
    const r = solved[i];
    if (r.error) return { ...c, error: r.error };
    const residual = add(c.expected, reactionWrench(r));
    return { caseId: c.caseId, sheetCase: c.sheetCase, appliedAboutOrigin: c.expected, residual, maxResidual: maxAbs(residual) };
  });
  const equilibrium = balance(results);
  // Compare every support reaction, even if opposite errors would cancel
  // in the global balance. Match on node id, never on result row order.
  const compare = solved => balance(solved).map((c, i) => {
    if (c.error || equilibrium[i].error) return c;
    const baseline = new Map(results[i].reactions.map(r => [r.nodeId, r.w]));
    let maxReactionError = 0;
    for (const { nodeId, w } of solved[i].reactions) {
      if (!baseline.has(nodeId)) return { ...c, error: "Unexpected or repeated support reaction" };
      maxReactionError = Math.max(maxReactionError, maxAbs(sub(w, baseline.get(nodeId))));
      baseline.delete(nodeId);
    }
    return baseline.size ? { ...c, error: "Missing support reaction" } : { ...c, maxReactionError };
  });
  const webEquilibrium = web && compare(results.slice(byCase.length + 2));
  const wasmEquilibrium = web?.wasmResults && compare(web.wasmResults);
  const tamperedResult = results[byCase.length], rawResult = results[byCase.length + 1];
  const tamperedResidual = tamperedResult.error ? null : add(byCase[0].expected, reactionWrench(tamperedResult));

  // ---- Observations --------------------------------------------------------
  const tol = 1e-6 * Math.max(1, scale);
  const observed = {
    exportAttachedAsIntended: attached,
    bothRecordTypesWritten: types.nodal3d > 0 && types.pointOnElement3d > 0,
    referenceCasesNotExported: references.every(id => !exportedCases.includes(id)) && !exportedCases.includes(null),
    onlyZeroRowsOmitted: omittedPeak === 0,
    recordsMatchSheetAboutOrigin: recordError < 1e-9 * Math.max(1, scale),
    offsetCoupleIsNeeded: armMoment > 1e-3 && withoutArm > 1e-3,
    nodalFieldsFitDeclaredTable: fieldsFit("nodal3d") === true,
    memberFieldsFitDeclaredTable: fieldsFit("pointOnElement3d") === true,
    ...source.found,
    ...(web && {
      webInputsSolvedEveryCase: webEquilibrium.every(c => !c.error),
      webSixComponentEquilibrium: webEquilibrium.every(c => !c.error && c.maxResidual < tol),
      webReactionsMatchControl: webEquilibrium.every(c => c.maxReactionError < 1e-9),
    }),
    ...(wasmEquilibrium && {
      wasmSolvedEveryCase: wasmEquilibrium.every(c => !c.error),
      wasmSixComponentEquilibrium: wasmEquilibrium.every(c => !c.error && c.maxResidual < tol),
      wasmReactionsMatchControl: wasmEquilibrium.every(c => c.maxReactionError < 1e-9),
    }),
    engineSolvedEveryCase: equilibrium.every(c => !c.error),
    sixComponentEquilibrium: equilibrium.every(c => !c.error && c.maxResidual < tol),
    // One extra kN applied makes the reactions answer with one more than the sheet accounts for.
    tamperedLoadIsDetected: !!tamperedResidual && Math.abs(tamperedResidual[2] + 1) < tol,
    engineRefusesMemberMomentAsWritten: /Unsupported point load field/.test(rawResult.error ?? ""),
  };
  const changed = Object.entries(observed).filter(([, ok]) => !ok).map(([name]) => name);
  return {
    ran: true, changed, observed,
    fixture: { example: "pump-to-vessel", condition: sheet.conditionId, supports: sheet.supports.length, placement: PLACEMENT, toleranceM: TOLERANCE_M,
      targets: Object.fromEntries(KINDS.map(k => [k, intent.filter(i => i.kind === k).length])) },
    records: { ...types, cases: exportedCases, referenceCasesInSheet: references, omittedZeroRows: omittedRows },
    checks: { units: "kN, kN·m, about the global origin of the structure", toleranceAbs: tol, largestSupportWrench: scale,
      maxRecordError: recordError, maxOffsetCouple: armMoment, maxErrorWithoutOffsetCouple: withoutArm,
      equilibrium, tamperedResidual, rawMemberLoadError: rawResult.error ?? null },
    declaredFields: source.fields,
    ...(web && { web: { cases: web.cases, equilibrium: webEquilibrium } }),
    ...(wasmEquilibrium && { wasm: { equilibrium: wasmEquilibrium } }),
    notExecuted: [...(web ? [] : ["Stabileo codeToModel (code panel parser)", "Stabileo buildSolverInput3D and its member cut"]),
      ...(wasmEquilibrium ? [] : ["Stabileo WASM build and typed-units layer"]), "Stabileo web UI"],
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const i = args.indexOf("--stabileo");
  try {
    const report = await runProbe({ stabileo: i < 0 ? undefined : args[i + 1], keep: args.includes("--keep") });
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.changed.length ? 1 : 0);
  } catch (e) {
    if (!(e instanceof Unavailable)) throw e;
    console.log(JSON.stringify({ ran: false, reason: e.message }));
    process.exit(2);
  }
}
