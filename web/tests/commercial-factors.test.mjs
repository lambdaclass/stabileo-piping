import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { initSync, execute_command_json, compare_caesar_exports } from "../src/wasm/piping_wasm.js";
import { endCsv, members } from "../src/commercial-ends.ts";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const [input, output] = ["INPUT", "OUTPUT"].map((k) =>
  readFileSync(new URL("../../docs/examples/commercial-review/DEMO_" + k + ".XML", import.meta.url), "utf8"),
);
function typed(type) {
  return input.replace(
    "</PIPINGELEMENT>",
    '<SIF NODE="20" TYPE="' + type + '" SIF_NUM="1"/></PIPINGELEMENT>',
  );
}
function command(command, opts) {
  const r = JSON.parse(execute_command_json(JSON.stringify({ command, ...opts })));
  assert.equal(r.status, "ok", r.message);
  return r.data;
}
test("Printed bending changes the diagnostic only, retaining the actual axial and torsional indices", () => {
  const [, sus, exp] = JSON.parse(compare_caesar_exports(typed(11), output, false)).data.cases;
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, JSON.stringify({ a, b }));
  const at = (c, n) => c.endFactors.find((f) => f.node === n && f.toward === (n === 10 ? 20 : 10));
  near(at(sus, 20).bending[0], 1.725);
  assert.equal(at(sus, 20).axial, 1);
  assert.deepEqual(at(exp, 10).bending, [1, 1]);
  const f = at(exp, 20);
  assert.deepEqual(f.bending, [2.3, 2.3]);
  assert.deepEqual(f.reported, [1, 1]);
  const end = members(exp).find((m) => m.a === 10 && m.b === 20).ends[1];
  const [fx] = end.get("End force").calculated,
    [mx, my, mz] = end.get("End moment").calculated;
  const d = 168.3,
    bore = d - 2 * 7.11,
    area = (Math.PI / 4) * (d * d - bore * bore),
    z = (Math.PI * (d ** 4 - bore ** 4)) / (32 * d);
  const stress = (i) =>
    Math.hypot((2.3 * Math.abs(fx) * 1e3) / area + (i * Math.hypot(my, mz) * 1e6) / z, (2.3 * mx * 1e6) / z);
  near(f.withReportedBendingMpa, stress(1));
  near(end.get("End S_E").calculated[0], stress(2.3));
});
test("An unresolved two-leg branch survives JSON, blocks sign-off, and is disclosed in exports", () => {
  const { network } = command("importCaesarXml", { content: typed(5) });
  assert.deepEqual(network.stressData.pendingBranchSifs, { 20: "weldedOnFitting" });
  const { audit } = command("auditStress", { network });
  assert.equal(audit.signable, false);
  assert.ok(audit.issues.some((x) => x.kind === "junctionOutOfRange" && x.items.includes("20")));
  for (const name of ["exportCii", "exportPcf"])
    assert.match(command(name, { network }).warnings.join(" "), /omits the unresolved .*N20/);
  const data = JSON.parse(compare_caesar_exports(typed(5), output, false)).data;
  const exp = data.cases[2];
  assert.deepEqual(exp.pendingBranchSifs, network.stressData.pendingBranchSifs);
  assert.match(endCsv({...data,inputSha256:"demo",outputSha256:"demo"}, exp, {}), /20,10,"End S_E".*weldedOnFitting/);
  const blank = command("importCaesarXml", { content: typed(0) }).network;
  assert.equal(blank.stressData?.pendingBranchSifs, undefined);
  assert.equal(command("auditStress", { network: blank }).audit.signable, true);
});

test("fitting checks distinguish an empty SIF entry from a branch without a modeled leg", () => {
  for (const [type, reason] of [[0, "blankSif"], [5, "missingBranch"], [11, null]]) {
    const result = JSON.parse(compare_caesar_exports(typed(type), output, false));
    assert.equal(result.status, "ok");
    const checks = (result.data.cases[2].fittingChecks ?? []).filter(([n]) => n === 20);
    assert.deepEqual(checks, reason ? [[20, 10, reason], [20, 30, reason]] : []);
  }
});
