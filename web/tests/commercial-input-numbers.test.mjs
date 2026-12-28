import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { open, save } from "./workbench.mjs";
import {
  initSync,
  import_text_and_solve_with_options_json,
  compare_caesar_exports,
} from "../src/wasm/piping_wasm.js";

const read = (path) => readFileSync(new URL(path, import.meta.url));
initSync({ module: read("../src/wasm/piping_wasm_bg.wasm") });
const demo = (part) => read("../../docs/examples/commercial-review/DEMO_" + part + ".XML").toString();
const output = demo("OUTPUT");
// Shorten the synthetic runs to isolate pressure. The 0 Pa control passes.
// At 30 MPa, every wall is too thin using the same geometry.
const short = demo("INPUT").replace(/(DELTA_[XYZ]=")([^"]+)/g, (_, key, value) => key + Number(value) / 5);
const input = (value) => short.replaceAll('PRESSURE1="1000"', 'PRESSURE1="' + value + '"');
const solve = (xml) => JSON.parse(import_text_and_solve_with_options_json(xml, "{}"));
const compare = (xml) => JSON.parse(compare_caesar_exports(xml, output, false));
const file = (xml) => ({ name: "pressure.xml", mimeType: "text/xml", buffer: Buffer.from(xml) });

test("explicit zero and numeric high pressure are distinct through import and solve", () => {
  const low = solve(input("0")).data;
  assert.equal(low.network.conditions[0].pressurePa, 0);
  assert.equal(low.evaluation.feasible, true);
  for (const number of ["30000", "3.00E+4"]) {
    const high = solve(input(number)).data;
    assert.equal(high.network.conditions[0].pressurePa, 30e6);
    assert.equal(high.evaluation.feasible, false);
    assert.ok(high.evaluation.stress.maxRatio > 1.13);
    assert.equal(high.evaluation.stress.edges.filter((e) => !e.pressureThicknessOk).length, 7);
  }
});

test("bad pressure cannot produce a solution or comparison, including a later carried field", () => {
  for (const value of ["30,000", "NaN", "1e999", "-Inf", ""]) {
    for (const xml of [input(value), short.replace('PRESSURE1="1000"', 'PRESSURE1="' + value + '"')]) {
      for (const run of [solve, compare]) {
        const result = run(xml);
        assert.notEqual(result.status, "ok", run.name + " accepted " + value);
        assert.ok(!result.data);
        assert.match(result.message, /line 4: invalid numeric attribute PRESSURE1/);
      }
    }
  }
  const later = input("30000").replace(
    /(<PIPINGELEMENT FROM_NODE="20"[^>]*?)PRESSURE1="30000"/,
    '$1PRESSURE1="bad"',
  );
  assert.notEqual(later, input("30000"));
  for (const run of [solve, compare])
    assert.match(run(later).message, /line 7: invalid numeric attribute PRESSURE1/);
});

test("a failed import preserves the open project and a rejected comparison clears the previous rows", async (t) => {
  const p = await open(t);
  const previous = await save(p);
  await p.setInputFiles("#file-upload", file(input("30,000")));
  await p.locator("#toast-stack .toast.fail").filter({ hasText: "PRESSURE1" }).waitFor();
  assert.deepEqual((await save(p)).network, previous.network);
  await p.setViewportSize({ width: 1500, height: 1040 });
  await p.click('[data-workspace="analysis"]');
  await p.click("#btn-commercial-benchmark");
  const d = p.locator("#commercial-benchmark");
  await d.locator("[data-demo]").click();
  await d.locator(".cb-current").waitFor();
  await d.locator("[data-input]").setInputFiles(file(input("NaN")));
  await d.locator("[data-output]").setInputFiles({ ...file(output), name: "output.xml" });
  await d.locator("[data-confirm] input").check();
  await d.locator("[data-run]").click();
  await d.locator("[role=alert]").filter({ hasText: "PRESSURE1" }).waitFor();
  assert.equal(await d.locator(".cb-current").count(), 0);
  assert.ok(await d.locator("[data-json]").isHidden());
});
