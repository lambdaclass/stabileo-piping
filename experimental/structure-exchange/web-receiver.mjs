// Run from Piping with the two checkouts side by side:
//   node experimental/structure-exchange/web-receiver.mjs [--stabileo DIR] [--keep] [--wasm]
// STABILEO_WEB_MODULES may point to an existing receiver web/node_modules.
// --wasm additionally runs the web solve3D wrapper and the receiver's own
// wasm-bindgen solve_3d. No browser, package installation or dev server.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runProbe, Unavailable } from "./static-receiver.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const sibling = join(root, "../stabileo");

// Compile the receiver TypeScript directly, without loading its Vite config
// or writing into the source tree. Match the worker's empty dictionaries
// (web/vite.config.ts). No translated UI or locale overlays are requested.
export async function loadReceiver(stabileo = sibling, wasmWork) {
  const web = resolve(stabileo, "web");
  if (!existsSync(join(web, "src/lib/model/code/format.ts"))) throw new Unavailable("Missing Stabileo web source.");
  const modules = process.env.STABILEO_WEB_MODULES ? resolve(process.env.STABILEO_WEB_MODULES) :
    [join(web, "node_modules"), join(root, "../stabileo-piping/web/node_modules")]
      .find(dir => existsSync(join(dir, "svelte/compiler")));
  if (!modules || !existsSync(join(modules, "svelte/compiler")))
    throw new Unavailable("Set STABILEO_WEB_MODULES to the receiver web/node_modules directory.");
  const local = createRequire(join(root, "web/package.json"));
  const requireWeb = createRequire(join(modules, "../package.json"));
  let esbuild, compiler;
  try {
    esbuild = local("esbuild");
    compiler = requireWeb("svelte/compiler");
  } catch (error) {
    throw new Unavailable(error.message);
  }
  for (const name of ["three", "polygon-clipping", "robust-predicates"]) {
    if (!existsSync(join(modules, name))) throw new Unavailable("Missing Stabileo web dependency " + name);
  }
  const features = JSON.parse(readFileSync(join(web, "config/features.json"), "utf8")).production;
  const bundle = await esbuild.build({
    stdin: { resolveDir: join(web, "src/lib"), contents: `
      export { codeToModel } from "./model/code/format";
      export { buildSolverInput3D } from "./engine/solver-service";
      export { serializeInput3D, initSolver, solve3D } from "./engine/wasm-solver";
    ` },
    bundle: true, format: "esm", platform: "node", write: false, nodePaths: [modules],
    define: { __PUBLIC_FEATURES__: JSON.stringify(features), __PUBLIC_FEATURES_COMPILED__: "true",
      "import.meta.env": "{\"PROD\":true}", "import.meta.glob": "localeOverlays", localStorage: "undefined" },
    banner: { js: `function localeOverlays(pattern) {
      if (pattern !== "./variants/overlays/*.ts") throw Error("Unsupported Vite glob " + pattern);
      return {};
    }` },
    plugins: [{ name: "receiver-web", setup(build) {
      // Lazy UI and WASM imports stay lazy. Missing static imports still fail.
      build.onResolve({ filter: /.*/ }, a => a.kind === "dynamic-import" ? { path: a.path, external: true } : null);
      build.onResolve({ filter: /^virtual:public-i18n$/ }, a => ({ path: a.path, namespace: "locales" }));
      build.onLoad({ filter: /.*/, namespace: "locales" }, () => ({
        contents: "loaders en es pt de fr tr hu it zh nl ru id ja vi ko pl".split(" ").map(k => "export const " + k + "={};").join("\n"),
      }));
      build.onLoad({ filter: /\.svelte\.ts$/ }, async ({ path }) => {
        const { code } = await esbuild.transform(readFileSync(path, "utf8"), { loader: "ts", target: "esnext" });
        return { contents: compiler.compileModule(code, { filename: path, generate: "server" }).js.code };
      });
    }}],
  });
  // initSolver's Node entry opens ../wasm/dedaliano_engine{.js,_bg.wasm}
  // relative to the bundle. Preserve this layout inside the temporary copy.
  const work = mkdtempSync(join(wasmWork ?? tmpdir(), "stabileo-web-"));
  try {
    const file = join(work, "receiver.mjs");
    writeFileSync(file, bundle.outputFiles[0].contents);
    const receiver = await import(pathToFileURL(file).href);
    if (wasmWork) await receiver.initSolver();
    return receiver;
  } finally { rmSync(work, { recursive: true, force: true }); }
}

const requireMatch = (ok, message) => { if (!ok) throw Error(message); };
const position = p => [p.x, p.y, p.z];
const distance = (a, b) => Math.max(...a.map((x, i) => Math.abs(x - b[i])));
const types = { Do: "D", De: "D", Dt: "Dt", Af: "T", Ff: "Ff" };

// Identify the new node by connectivity, independently of generated ids.
// The fixture's four horizontal beams all run along +X.
function cutNode(model, input, target) {
  const parent = model.elements.get(target.memberId);
  const pieces = Object.values(input.elements);
  const first = pieces.find(e => e.nodeI === parent.nodeI && !model.nodes.has(e.nodeJ));
  requireMatch(first && pieces.some(e => e.nodeI === first.nodeJ && e.nodeJ === parent.nodeJ),
    "Missing member cut " + target.memberId);
  const start = model.nodes.get(parent.nodeI);
  requireMatch(distance(position(input.nodes[first.nodeJ]), [start.x + target.aM, start.y, start.z]) < 1e-10,
    "Wrong cut station on member " + target.memberId);
  return first.nodeJ;
}

// Independent +90° rotation and offset from the pipe to the actual loaded
// node. A check on a case resultant alone could miss two opposite errors.
function expectedAt(support, column, node) {
  const [x, y, z] = support.positionM;
  const [a, b, c] = [10 - y - node.x, 5 + x - node.y, z - node.z];
  const [fx, fy, fz, mx, my, mz] = support.loads[column];
  return [-fy, fx, fz, -my + b * fz - c * fx, mx - c * fy - a * fz, mz + a * fx + b * fy];
}

export function webInputs(receiver, { transfer, sheet, intent }, wasm = false) {
  const { snapshot, errors } = receiver.codeToModel(transfer.mergedModel);
  requireMatch(snapshot && !errors.length, "codeToModel rejected the merged file: " + JSON.stringify(errors));
  const model = { ...snapshot };
  for (const k of ["nodes", "elements", "supports", "materials", "sections", "plates", "quads", "connectors", "groups"])
    model[k] = new Map(snapshot[k]);
  const columns = sheet.cases.filter(c => !c.reference);
  requireMatch(snapshot.analysisMode === "3d" && snapshot.loadCases.length === columns.length &&
    model.loads.every(l => snapshot.loadCases.some(c => c.id === l.data.caseId)), "Unexpected mode or case set");
  const inputs = new Map(), wasmResults = wasm ? [] : undefined;
  const cases = columns.map((column, i) => {
    const c = snapshot.loadCases[i];
    const alternatives = ["Do", "De"].includes(column.id) ? "piping-dead-load" : undefined;
    requireMatch(c.id === i + 1 && c.name === column.id + ": " + column.name &&
      c.type === types[column.id] && c.category === column.actionCategory && c.alternatives === alternatives,
      "Incorrect case metadata for " + column.id);
    const loads = model.loads.filter(l => l.data.caseId === c.id);
    const points = loads.filter(l => l.type === "pointOnElement3d");
    requireMatch(points.every(l => l.data.frame === "global") &&
      loads.every(l => ["nodal3d", "pointOnElement3d"].includes(l.type)), "Unexpected load type or frame");
    // Supply only the authored records of this case. The receiver itself
    // validates, splits members and maps the six components to the wire.
    const built = receiver.buildSolverInput3D({ ...model, loads });
    requireMatch(built, "No 3D input for " + column.id);
    const input = JSON.parse(receiver.serializeInput3D(built));
    inputs.set(c.id, input);
    const cuts = Object.keys(input.nodes).length - model.nodes.size;
    requireMatch(cuts === points.length && cuts === Object.keys(input.elements).length - model.elements.size &&
      input.loads.length === loads.length && input.loads.every(l => l.type === "nodal"), "Unexpected cut or load count");
    const rows = new Map(input.loads.map(l => [l.data.nodeId, l.data]));
    requireMatch(rows.size === loads.length, "Duplicate loaded node");
    const k = sheet.cases.indexOf(column);
    let maxLoadError = 0;
    for (const [j, target] of intent.entries()) {
      const s = sheet.supports[j];
      if (s.loads[k].every(x => x === 0)) continue;
      const id = target.kind === "member" ? cutNode(model, input, target) : target.modelNodeId;
      const row = rows.get(id);
      requireMatch(row, "Missing target for support " + s.nodeId);
      rows.delete(id);
      const actual = [row.fx, row.fy, row.fz, row.mx, row.my, row.mz];
      const error = distance(actual, expectedAt(s, k, input.nodes[id]));
      requireMatch(error < 1e-9, "Signed load mismatch for " + column.id + " at support " + s.nodeId);
      maxLoadError = Math.max(maxLoadError, error);
    }
    requireMatch(!rows.size, "Unexpected support loads");
    if (wasm) {
      // Use the original Map-based input. The real web wrapper owns the
      // JS object boundary, the typed Rust solve and result processing.
      const result = receiver.solve3D(built);
      wasmResults.push({ reactions: result.reactions.map(r =>
        ({ nodeId: r.nodeId, w: [r.fx, r.fy, r.fz, r.mx, r.my, r.mz] })) });
    }
    return { sheetCase: column.id, caseId: c.id, type: c.type, category: c.category, alternatives,
      records: loads.length, cuts, maxLoadError };
  });
  return { cases, inputs, wasmResults };
}

// Use the local toolchain only. A wasm-pack cache may have the matching
// bindgen even when a newer CLI is on PATH. No optimizer or installer.
function buildWasm({ work, env }) {
  const run = (cmd, args) => {
    const result = spawnSync(cmd, args, { cwd: work, env, encoding: "utf8" });
    if (result.status !== 0) throw new Unavailable("Receiver WASM build failed: " +
      (result.stderr ?? result.error?.message ?? "").slice(-800));
  };
  const target = "wasm32-unknown-unknown";
  run("cargo", ["build", "--lib", "--offline", "--locked", "--target", target]);
  const lock = readFileSync(join(work, "Cargo.lock"), "utf8");
  const version = lock.match(/name = "wasm-bindgen"\s+version = "([^"]+)"/)?.[1];
  const cache = process.platform === "darwin" ? join(homedir(), "Library/Caches") :
    process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  const cached = join(cache, ".wasm-pack", "wasm-bindgen-cargo-install-" + version, "wasm-bindgen");
  run(process.env.WASM_BINDGEN || (existsSync(cached) ? cached : "wasm-bindgen"),
    [join(env.CARGO_TARGET_DIR, target, "debug/dedaliano_engine.wasm"), "--target", "web", "--out-dir", "wasm"]);
  writeFileSync(join(work, "wasm/package.json"), '{"type":"module"}');
}

export async function runWebProbe({ stabileo = sibling, keep = false, wasm = false } = {}) {
  return runProbe({ stabileo, keep, webReceiver: async (fixture, engine) => {
    if (wasm) buildWasm(engine);
    const receiver = await loadReceiver(stabileo, wasm ? engine.work : undefined);
    return webInputs(receiver, fixture, wasm);
  } });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), i = args.indexOf("--stabileo");
  try {
    const report = await runWebProbe({ stabileo: i < 0 ? undefined : args[i + 1], keep: args.includes("--keep"), wasm: args.includes("--wasm") });
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.changed.length ? 1 : 0;
  } catch (error) {
    console.log(JSON.stringify({ ran: false, reason: error.message }));
    process.exitCode = error instanceof Unavailable ? 2 : 1;
  }
}
