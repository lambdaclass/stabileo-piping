// Rebuild piping-wasm before running. No precomputed fields are sent to the engine.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import assert from "node:assert/strict";
import { initSync, execute_command_json } from "../../web/src/wasm/piping_wasm.js";

const file = path => readFileSync(new URL(path, import.meta.url));
initSync({module:file("../../web/src/wasm/piping_wasm_bg.wasm")});
const source=file("../../docs/examples/pressure-tee.json");
assert.equal(createHash("sha256").update(source).digest("hex"),
  "0118e5e4ba17b96fa84ab40e8f9993a7c0a584de610454702c35685426e7da21");
const lift=file("../../docs/examples/pressure-tee-lift.json");
assert.equal(createHash("sha256").update(lift).digest("hex"),
  "08d4f81b2157358501b0b44f8bc9fd53c2aef7d0d2e8202142cdb7d0bebb5d48");
const header=file("../../docs/examples/pressure-double-tee.json");
assert.equal(createHash("sha256").update(header).digest("hex"),
  "a1f80c3f13723c948c35850b08d3d12983f287d91ccd45e5ec2ae0e62f3aedc8");
for(const [name,x,y,z] of [["tee",2,1,0],["offset",2.25,-.75,0],["inclined",2,.6,.8],["lift",2,.6,.8],["double",2,1,0]]) {
  const {network}=JSON.parse(name==="double"?header:name==="lift"?lift:source);
  network.nodes.find(n=>n.id===3).position=[x,0,0];
  network.nodes.find(n=>n.id===4).position=[1,y,z];
  const trials={},solid={};
  for(const stepsPerLeg of [16,32]) {
    const reply=JSON.parse(execute_command_json(JSON.stringify({
      command:"reviewPressureCycle",network,wallContact:true,wallTeeModel:"rigid",stepsPerLeg,cycles:2,
      fromCondition:"LOW",toCondition:"HIGH",
    })));
    assert.equal(reply.status,"ok",reply.message);
    const study=reply.data.wallContactStudy;
    assert.deepEqual(study.rigidTeeNodes,name==="double"?[2,3]:[2]);
    assert.ok(!("verified" in study || "passed" in study));
    trials[stepsPerLeg]=study;
    const result=JSON.parse(execute_command_json(JSON.stringify({
      command:"reviewPressureCycle",network,wallContact:true,stepsPerLeg,cycles:2,
      fromCondition:"LOW",toCondition:"HIGH",
    })));
    assert.equal(result.status,"ok",name+": "+result.message);
    assert.deepEqual(result.data.steps,reply.data.steps);
    const flexible=result.data.wallContactStudy;
    assert.deepEqual(flexible.flexibleTeeNodes,study.rigidTeeNodes);
    assert.deepEqual(flexible.rigidTeeNodes,[]);
    assert.equal(flexible.solidMesh.nodesPerBrick,20);
    assert.equal(flexible.solidMesh.layers,2);
    solid[stepsPerLeg]=flexible;
  }
  writeFileSync(join(process.argv[2],"solid-"+name+".json"),JSON.stringify(solid));
  writeFileSync(join(process.argv[2],"wall-"+name+".json"),JSON.stringify(trials));
}
