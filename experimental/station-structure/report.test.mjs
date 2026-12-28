import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("The standalone steel report lists both cases, all excluded nodes and the original holds", () => {
  const report = fileURLToPath(new URL("./report.mjs", import.meta.url));
  const html = execFileSync(process.execPath, [report], { encoding: "utf8" });
  assert.match(html, /ON HOLD · SYNTHETIC SCENARIO/);
  assert.match(html, /No structural approval/);
  assert.match(html, /Node 3: the branch connection is not declared/);
  assert.match(html, /gap 12 is held open but the result says closed/);
  assert.match(html, /Load sensitivity/);
  assert.match(html, /40 assumed fixed bases/);
  assert.match(html, /Excluded pipe loads · 12 points/);
  assert.match(html, /Frame results · 16 frames/);
  assert.doesNotMatch(html, /NaN|undefined|<script|https?:\/\//);
  const tables = [...html.matchAll(/<tbody>(.*?)<\/tbody>/gs)].map(([, body]) => body);
  assert.deepEqual(tables.map((body) => body.match(/<tr>/g).length), [2, 4, 12, 32]);
  for (const id of [1, 3, 4, 5, 6, 7, 10, 14, 17, 40, 41, 46])
    assert.ok(tables[2].includes("<td>N" + id + "</td>"));
  for (const kind of ["OPE", "SUS"])
    assert.equal(tables[3].split("<td>" + kind + "</td>").length - 1, 16);
  assert.equal((html.match(/<code>[a-f0-9]{64}<\/code>/g) ?? []).length, 2);
  const holds = html.split("<h2>Original station</h2>")[1];
  assert.equal(holds.match(/<li>/g).length, 9);
});
