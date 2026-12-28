import { download, open } from "./workbench.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compare_caesar_exports, compare_caesar_trial, initSync } from "../src/wasm/piping_wasm.js";

const read = path => readFileSync(new URL(path, import.meta.url));
initSync({ module: read("../src/wasm/piping_wasm_bg.wasm") });
const [input, output] = ["INPUT", "OUTPUT"].map(part =>
  read("../../docs/examples/commercial-review/DEMO_" + part + ".XML").toString());
const paths = {
  base: (a, b) => compare_caesar_exports(a, b, false),
  trial: (a, b) => compare_caesar_trial(a, b, JSON.stringify({ frictionless: true })),
};
const at = (r, n) => r.cases.find(c => c.name.startsWith("CASE " + n + " "));
const rest = n => '<RESTRAINT NUM="1" NODE="' + n +
  '" TYPE="17" STIFFNESS="-1.010100" GAP="-1.010100" FRIC_COEF="0.3" CNODE="-1.010100"/>';
const model = [20, 30].reduce((xml, n) => xml.replace(
  new RegExp('<PIPINGELEMENT FROM_NODE="' + n + '"[^>]*>'), tag => tag + rest(n)), input);

const reaction = (node, x, y) => '<RESTRAINT NODE="' + node +
  '" TYPE="Rigid +Y"><FORCES UNITS="N." FX="' + x + '" FY="' + y +
  '" FZ="0" CNVCON="4.448222"/><MOMENTS MX="0" MY="0" MZ="0" CNVCON="0.112985"/></RESTRAINT>';

// Preserve the signed L1−L2 range and exact counts in each synthetic restraint table.
// Omitting N30 from all three cases defeats a cross-report coverage check.
function reports(variant, onlyCase = 0) {
  return output.replace(/<RESTRAINT_REPORT NUM_RESTRAINTS="2" LOADCASE="CASE (\d) [^]*?<\/RESTRAINT_REPORT>/g,
    (block, id) => {
      const mode = onlyCase && onlyCase !== Number(id) ? "full" : variant;
      const y = id === "3" || mode === "unloaded" ? 0 : -1000;
      const x = mode === "full" ? [0, -300, -50, -250][id] : 0;
      const n30 = reaction(30, x, y);
      const rows = [reaction(20, 0, y)];
      if (mode !== "missing") rows.push(mode === "wrong" ? n30.replace("Rigid +Y", "Rigid GUI") : n30);
      if (mode === "multiple") rows.push(reaction(30, 0, 0));
      return block.replace('NUM_RESTRAINTS="2"', 'NUM_RESTRAINTS="' + (2 + rows.length) + '"')
        .replace("</RESTRAINT_REPORT>", rows.join("") + "</RESTRAINT_REPORT>");
    });
}
function compare(xml, run = paths.base, source = model) {
  const result = JSON.parse(run(source, xml));
  assert.equal(result.status, "ok", result.message);
  return result.data;
}
const f20 = r => at(r, 1).rows.find(row => row.quantity === "Force" && row.node === 20).calculated;
const warnings = r => r.notes.filter(note => /cannot infer zero friction/i.test(note));
const inferred = r => r.notes.filter(note => /assumed multiplier 0/i.test(note));

test("Omitted, ambiguous or mismatched rough rests cannot turn off friction for the entire case", () => {
  const full = compare(reports("full"));
  assert.ok(f20(full)[0] > 0.6 && f20(full)[2] < -0.6);
  assert.deepEqual(warnings(full), []);
  for (const mode of ["missing", "multiple", "wrong"]) {
    const r = compare(reports(mode));
    assert.deepEqual(f20(r), f20(full));
    assert.equal(warnings(r).length, 2);
    for (const note of warnings(r)) {
      assert.match(note, /N30.*Keeping input friction/);
      if (mode === "multiple") assert.match(note, /multiple restraint rows at N30/);
    }
    if (mode === "multiple") assert.deepEqual(r.replayBasis.gravity, []);
    assert.deepEqual(inferred(r), []);
    assert.deepEqual(r.cases.map(c => c.rows.length), mode === "missing" ? [50, 85, 85, 0] : [52, 87, 87, 0]);
  }
  const one = compare(reports("missing", 1));
  assert.deepEqual(one.cases.map(c => c.rows.length), [50, 87, 87, 0]);
  assert.equal(warnings(one).length, 1);
  assert.match(warnings(one)[0], /CASE 1 .*N30/);
  assert.deepEqual(at(one, 3).rows, at(full, 3).rows);
});

test("Zero inference needs at least one loaded rest and never overrides a signed horizontal force", () => {
  const full = compare(reports("full"));
  const zero = compare(reports("zero"));
  assert.equal(inferred(zero).length, 2);
  assert.match(at(zero, 1).notes.join(" "), /2\/2 matched.*\|V\| 1.00000 kN.*H\/V 0.00000/);
  assert.match(at(full, 1).notes.join(" "), /largest at N(20|30).*does not establish slip/);
  assert.deepEqual(warnings(zero), []);
  assert.ok(Math.abs(f20(zero)[0]) < 1e-9 && Math.abs(f20(zero)[2]) < 1e-9);
  const unloaded = compare(reports("unloaded"));
  assert.deepEqual(inferred(unloaded), []);
  assert.deepEqual(f20(unloaded), f20(full));
  assert.deepEqual(warnings(compare(output, paths.base, input)), []);
});

test("A deliberate sensitivity stays explicit with complete or filtered tables", () => {
  const zero = compare(reports("zero"));
  for (const mode of ["full", "zero", "missing"]) {
    const trial = compare(reports(mode), paths.trial);
    assert.deepEqual(f20(trial), f20(zero));
    assert.match(trial.notes.join(" "), /Sensitivity only · support friction multiplier set to zero/);
    assert.deepEqual(inferred(trial), []);
    assert.equal(warnings(trial).length, mode === "missing" ? 2 : 0);
    for (const warning of warnings(trial)) assert.match(warning, /N30.*explicit sensitivity/);
  }
});

test("A corrupt force row still stops both paths before any fallback", () => {
  const bad = reports("full").replace('FX="-300"', "");
  for (const run of Object.values(paths)) {
    const r = JSON.parse(run(model, bad));
    assert.equal(r.status, "error");
    assert.match(r.message, /FX/);
  }
});

// Rotate about X to make Z vertical. These restraint labels are synthetic.
test("Z-up reactions need the matching vertical restraint and complete coverage too", () => {
  const rotate = text => text.replace(/\b(DELTA_|[DRFM])Y="([^"]+)" \1Z="([^"]+)"/g,
    (_, prefix, y, z) => prefix + 'Y="' + -Number(z) + '" ' + prefix + 'Z="' + y + '"');
  const zModel = rotate(model).replaceAll('TYPE="17"', 'TYPE="18"');
  const replay = mode => compare(rotate(reports(mode)).replaceAll("Rigid +Y", "Rigid +Z"), paths.base, zModel);
  const full = replay("full"), missing = replay("missing"), zero = replay("zero");
  assert.deepEqual(f20(missing), f20(full));
  assert.equal(warnings(missing).length, 2);
  assert.equal(inferred(missing).length, 0);
  assert.equal(inferred(zero).length, 2);
  assert.notDeepEqual(f20(zero), f20(full));
  const mislabeled = compare(rotate(reports("zero")), paths.base, zModel);
  assert.equal(inferred(mislabeled).length, 0);
  for (const text of warnings(mislabeled)) assert.match(text, /expected Rigid [+]Z/);
  assert.deepEqual(f20(mislabeled), f20(full));
});

test("a filtered table keeps input friction in the active case, the download and print", async t => {
  const p = await open(t);
  p.setDefaultTimeout(20000);
  await p.setViewportSize({ width: 1500, height: 1130 });
  await p.click('[data-workspace="analysis"]');
  await p.click("#btn-commercial-benchmark");
  const box = p.locator("#commercial-benchmark");
  for (const [key, content] of [["input", model], ["output", reports("missing")]]) {
    await box.locator("[data-" + key + "]").setInputFiles({
      name: "DEMO_" + key.toUpperCase() + ".XML", mimeType: "text/xml", buffer: Buffer.from(content),
    });
  }
  await box.locator("[data-confirm] input").check();
  await box.locator("[data-run]").click();
  await box.locator(".cb-current").waitFor();
  const detail = /cannot infer zero friction.*N30.*Keeping input friction/i;
  const coverage = box.locator(".cb-coverage");
  await coverage.getByRole("button", { name: /CASE 2/ }).click();
  assert.match(await box.locator("[data-case] option:checked").innerText(), /CASE 2/);
  assert.match(await box.locator(".cb-friction").innerText(), detail);
  await coverage.getByRole("button", { name: /CASE 1/ }).click();
  await box.locator("[data-quantity]").selectOption("Force");
  assert.match(await box.locator(".cb-friction").innerText(), detail);
  if (process.env.CASE_SHOTS) await box.screenshot({path:process.env.CASE_SHOTS+"/friction.png"});
  const saved = JSON.parse(await download(p, () => box.locator("[data-json]").click()));
  assert.equal(saved.verdict, null);
  assert.match(at(saved, 1).notes.join(" "), detail);
  assert.deepEqual(f20(saved), f20(compare(reports("full"))));
  const html = await download(p, () => box.locator("[data-html]").click());
  assert.match(html, detail);
  await box.locator("[data-case]").selectOption("2");
  assert.equal(await box.locator(".cb-friction").count(), 0);
});

test("a different friction basis for SUS is not mistaken for a missing pressure", () => {
  const filtered = reports("zero").replace(/<RESTRAINT_REPORT NUM_RESTRAINTS="4" LOADCASE="CASE 1 [^]*?<\/RESTRAINT_REPORT>/,
    block => block.replace('NUM_RESTRAINTS="4"', 'NUM_RESTRAINTS="3"').replace(/<RESTRAINT NODE="30"[^]*?<\/RESTRAINT>/,""));
  const r = compare(filtered);
  assert.equal(at(r, 2).rows.length, 0);
  assert.match(at(r, 2).notes.join(" "), /different friction basis/);
  assert.deepEqual(r.replayBasis.gravity, []);
  assert.deepEqual(r.replayBasis.pressureStretch.cases, []);
  assert.equal(r.replayBasis.bourdonEnabled, false);
  assert.match(r.notes.join(" "), /No sustained gravity resultant/);
  assert.equal(at(r, 3).rows.length, 0);

  // A conflicting axis on an unrelated SUS must not turn this review
  // into a global error or re-admit the withheld pair on the last import.
  const extra = filtered.match(/<RESTRAINT_REPORT [^>]*CASE 2 [^]+?<\/RESTRAINT_REPORT>/)[0]
    .replace("CASE 2", "CASE 5").replace("W+P1", "W")
    .replaceAll(/FY="(-?\d+)" FZ="0"/g, 'FY="0" FZ="$1"');
  const withExtra = compare(filtered.replace("</PIPINGMODEL>", extra + "</PIPINGMODEL>"));
  assert.deepEqual(withExtra.replayBasis, r.replayBasis);
  for (const n of [1, 2, 3]) assert.deepEqual(at(withExtra, n).rows, at(r, n).rows);
});

test("Unpaired gravity cannot suppress a sustained case without a reaction sum", () => {
  const source = model.replaceAll('PRESSURE1="1000"', 'PRESSURE1="1000" PRESSURE2="2000"');
  const xml = reports("zero");
  const sus = xml.match(/<RESTRAINT_REPORT [^>]*CASE 2 [^]+?<\/RESTRAINT_REPORT>/)[0];
  const reference = xml.replace(sus, "");
  const extra = sus.replace("CASE 2", "CASE 5").replace("W+P1", "W+P2");
  for (const run of Object.values(paths)) {
    const expected = compare(reference, run, source);
    assert.ok(at(expected, 2).rows.length && at(expected, 3).rows.length);
    for (const text of [reference.replace("<DISPLACEMENT_REPORT", extra + "<DISPLACEMENT_REPORT"),
                        reference.replace("</PIPINGMODEL>", extra + "</PIPINGMODEL>")]) {
      const actual = compare(text, run, source);
      assert.match(at(actual, 5).notes.join(" "), /Skipped.*same pressure/);
      assert.deepEqual(actual.replayBasis, expected.replayBasis);
      for (const n of [1, 2, 3]) assert.deepEqual(at(actual, n).rows, at(expected, n).rows);
    }
  }
});

test("a missing anchor with both rough rests printed still explains the friction basis", () => {
  const filtered = reports("zero").replace(/<RESTRAINT_REPORT [^>]*CASE 2 [^]*?<\/RESTRAINT_REPORT>/,
    table => table.replace('NUM_RESTRAINTS="4"', 'NUM_RESTRAINTS="3"')
      .replace(/<RESTRAINT NODE="80"[^]*?<\/RESTRAINT>/, ""));
  for (const [name, path] of Object.entries(paths)) {
    const r = compare(filtered, path);
    assert.deepEqual(r.replayBasis.gravity, []);
    assert.deepEqual(inferred(r), []);
    assert.equal(warnings(r).length, 2);
    for (const note of warnings(r)) {
      assert.match(note, /vertical axis unconfirmed/);
      assert.match(note, name === "base" ? /Keeping input friction/ : /explicit sensitivity/);
    }
  }
});

test("A single rest on a merged short pipe retains its original reaction and case friction", () => {
  // The synthetic N20 rest is now at N21, one mm away. The importer keeps N20.
  const short = (length, support = rest(21)) => model
    .replace('NUMELT="7"', 'NUMELT="8"')
    .replace(/(<PIPINGELEMENT FROM_NODE="20" TO_NODE="30"[^>]*>)[^]*?<\/PIPINGELEMENT>/,
      (_, tag) => tag.replace('TO_NODE="30"', 'TO_NODE="21"').replace('DELTA_X="1500"', 'DELTA_X="' + length + '"')
        + support + "</PIPINGELEMENT>" + tag.replace('FROM_NODE="20"', 'FROM_NODE="21"') + "</PIPINGELEMENT>");
  const xml = reports("zero").replaceAll('<RESTRAINT NODE="20"', '<RESTRAINT NODE="21"');
  const at21 = r => at(r, 1).rows.find(row => row.quantity === "Force" && row.node === 21);
  const paired = compare(xml, paths.base, short(1));
  assert.match(paired.notes.join(" "), /Rest N21 retained at N20/);
  assert.equal(inferred(paired).length, 2);
  assert.deepEqual(at21(paired).calculated, f20(compare(reports("zero"))));
  const signed = reports("full").replaceAll('<RESTRAINT NODE="20"', '<RESTRAINT NODE="21"');
  const full = compare(signed, paths.base, short(1));
  assert.deepEqual(at21(full).calculated, f20(compare(reports("full"))));
  assert.deepEqual(inferred(full), []);
  assert.equal(at(full, 1).rows.some(row => row.quantity === "Force" && row.node === 20), false);
  for (const invalid of [short(0), short(1, rest(21) + rest(20).replace('NUM="1"', 'NUM="2"'))]) {
    const r = compare(xml, paths.base, invalid);
    assert.deepEqual(inferred(r), []);
    assert.equal(at21(r), undefined);
    assert.deepEqual(r.replayBasis.gravity, []);
  }
  // Corrupt only the operating reaction. The SUS gravity evidence still stands.
  const original = reaction(21, 0, -1000);
  for (const wrong of [original.replace("Rigid +Y", "Rigid +Z"), original.replace('MX="0"', 'MX="5"')]) {
    const mismatch = compare(signed.replace(original, wrong), paths.base, short(1));
    assert.equal(at21(mismatch), undefined);
    assert.deepEqual(inferred(mismatch), []);
    assert.equal(mismatch.replayBasis.gravity.length, 1);
    assert.match(warnings(mismatch)[0], /N21/);
    const badGravity = compare(signed.replaceAll(original, wrong), paths.base, short(1));
    assert.deepEqual(badGravity.replayBasis.gravity, []);
    assert.match(badGravity.notes.join(" "), /N21 does not match the merged ground rest/);
  }
  for (const extra of [20, 21]) {
    const both = xml.replaceAll('NUM_RESTRAINTS="4"', 'NUM_RESTRAINTS="5"')
      .replaceAll("</RESTRAINT_REPORT>", reaction(extra, 0, 0) + "</RESTRAINT_REPORT>");
    const ambiguous = compare(both, paths.base, short(1));
    assert.equal(at21(ambiguous), undefined);
    assert.deepEqual(ambiguous.replayBasis.gravity, []);
    assert.deepEqual(inferred(ambiguous), []);
  }
});
