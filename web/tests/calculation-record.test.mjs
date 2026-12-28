import assert from "node:assert/strict";
import { test } from "node:test";
import { calculatedFile, checkRecord, recordMismatch } from "../src/calculation-record.ts";

const inputs = () => ({
  network: { id: "A", nodes: [{ id:1, position:[0,1,2] }, { id:2, position:[1,0,0] }],
    conditions: [{ id:"hot", pressurePa:200000 }] },
  solvedBy: { engine:"test", kind:"evaluate", constraints:{maxStressRatio:0.93} },
  evaluation: { feasible:true, stress:{maxRatio:0.8} }, report: "# Report",
  importWarnings: ["Assumed material."], reportInfo:{revision:"0"}
});
const file = async () => JSON.parse(await calculatedFile(inputs()));

test("the editable title block and object field order are independent of the saved calculation", async () => {
  const project = await file();
  project.reportInfo.revision = "A";
  project.network.nodes[0] = {position:[0,1,2], id:1};
  assert.equal(await checkRecord(JSON.parse(JSON.stringify(project))), true);
  assert.equal(await checkRecord(inputs()), false);
  await assert.rejects(calculatedFile(project),/fresh calculation/);
  await assert.rejects(calculatedFile({...inputs(),solvedBy:undefined}),/fresh calculation/);
});

for (const [label, edit] of Object.entries({
  pressure: p => p.network.conditions[0].pressurePa++,
  geometry: p => p.network.nodes[0].position[1] += 1e-10,
  order: p => p.network.nodes.reverse(),
  load: p => p.network.nodes[0].externalLoadKn = [0,0,-10,0,0,0],
  constraints: p => p.solvedBy.constraints.maxStressRatio = 1,
  engine: p => p.solvedBy.engine = "other",
  stress: p => p.evaluation.stress.maxRatio = 0,
  missing: p => delete p.evaluation,
  report: p => p.report += " PASS",
  assumption: p => p.importWarnings.pop(),
  format: p => p.calculationRecord.format = "unknown",
  blank: p => p.calculationRecord = null,
  truncated: p => p.calculationRecord.sha256 = p.calculationRecord.sha256.slice(1),
})) {
  test("cannot reuse results with altered " + label, async () => {
    const project = await file();
    edit(project);
    await assert.rejects(checkRecord(project), {message:recordMismatch});
  });
}
