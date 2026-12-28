import test from "node:test";
import assert from "node:assert/strict";
import { describeReturn, returnedNetwork } from "../src/console-network.ts";
import { toWasmNetwork } from "../src/engine.ts";

function fixture() {
  const lineSpec = {number:"CW-001", service:"Cooling water", pipingClass:""};
  const edge = {id:1,from:1,to:2,kind:{kind:"pipe",dn:50}};
  const network = {nodes:[1,2].map(id=>({id,hydraulic:{kind:'junction'},support:{kind:'free'}})), edges:[edge]};
  const source = {
    network: {...network, edges:[{...edge,lineSpec}],plantEquipment:[{nodeId:2}]},
    importFormat:"cii", importWarnings:["Original source"]
  };
  const target = {network:structuredClone(network)};
  const run = (command,data,net=source.network) => describeReturn(JSON.stringify({command,network:toWasmNetwork(net)}), data, source, target);
  return {run,source,target,lineSpec};
}

test("import provenance takes precedence over a network injected into an unrelated command", () => {
  for (const command of ["importPcf","importCii","importCaesarXml","loadExample","routeManifold3d"]) {
    const {run,target} = fixture();
    const {replacement,note} = run(command,{warnings:[{message:"New source",code:"assumedSupport",line:2}]});
    assert.ok(replacement);
    assert.match(note,/equipment records \(1\)/);
    assert.equal(target.network.edges[0].lineSpec,undefined);
    assert.equal(target.network.plantEquipment,undefined);
    if (command.startsWith("import")) {
      assert.deepEqual(target.importWarnings,["New source (line 2)"]);
      assert.equal(target.importFormat,command === "importPcf" ? "pcf":"cii");
    } else assert.equal(target.importWarnings,undefined);
  }
});

test("support splits carry the original line on both legs only for the active input", () => {
  const {run,target,source,lineSpec} = fixture();
  const [edge] = target.network.edges;
  target.network.nodes.push({id:3});
  target.network.edges = [{...edge,to:3},{...edge,id:2,from:3}];
  assert.equal(run("placeSupports").replacement,false);
  assert.deepEqual(target.network.edges.map(e=>e.lineSpec),[lineSpec,lineSpec]);
  assert.deepEqual(target.importWarnings,source.importWarnings);
  const other=fixture();
  assert.equal(other.run("placeSupports",{}, {...source.network,name:"Changed"}).replacement,true);
  assert.equal(other.target.network.plantEquipment,undefined);
});

test("a partial network is rejected and a hydraulics result is not a network", () => {
  assert.throws(() => returnedNetwork({network:{conditions:[{temperatureC:20}],nodes:[],edges:[]}}));
  assert.equal(returnedNetwork({nodes:[],edges:[]}),undefined);
});
