import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {obstacleSections} from "../src/bypass-sections.ts";
import {bypass,corridor} from "../src/bypass.ts";
import {routeDiameter,routePrice,routeSection,eligible} from "../src/bypass-cost.ts";
import {normalizeBundle} from "../src/types.ts";
import {summarizeSize} from "../src/pipe-study.ts";
import {engine} from "../src/engine.ts";
import {initSync} from "../src/wasm/piping_wasm.js";

const read=path=>readFileSync(new URL(path,import.meta.url));
initSync({module:read("../src/wasm/piping_wasm_bg.wasm")});
const fixture=()=>normalizeBundle(JSON.parse(read("../../docs/examples/offset-corridor.json"))).network;
const options={minimum:1,clearance:0.05,rests:true,maxRests:2,spatial:true};
const close=(value,expected)=>assert.ok(Math.abs(value-expected)<1e-9,value+" vs "+expected);

test("the enclosed corridor requires two offsets and the six-elbow route passes a real solve",async()=>{
  assert.equal((await engine.init()).mode,"wasm");
  const net=fixture(),before=structuredClone(net);
  const old=corridor(net,[1]).directions;
  assert.deepEqual(old,["+Y","-Y","+Z","-Z"]);
  assert.deepEqual(corridor(net,[1],{spatial:false}).directions,old);
  assert.throws(()=>bypass(net,[1],"+Y/+Z",{...options,spatial:false},0),/axis/);
  assert.throws(()=>bypass(net,[1],"+Y/-Y",options,0),/axis/);
  for (const dir of old) {
    const planar=bypass(net,[1],dir,{...options,spatial:false},0);
    assert.ok(planar.conflicts.length);
    assert.deepEqual(bypass(net,[1],dir,options,0),planar);
  }
  const dirs=corridor(net,[1],options).directions;
  assert.equal(new Set(dirs).size,12);
  for (const dir of dirs.slice(4)) {
    const draft=bypass(net,[1],dir,options,2);
    assert.deepEqual(draft.conflicts,[]);
    assert.deepEqual(draft.network.nodes.slice(0,2),net.nodes);
    assert.equal(draft.supports.length,2);
    assert.equal(draft.runIds.length,9);
    assert.equal(draft.network.edges.filter(e=>e.kind.bendRadiusM===0.229).length,6);
    assert.equal(draft.network.edges.flatMap(e=>e.hydraulicData?.fittings??[]).filter(f=>f.kind==="elbow90").length,6);
    close(draft.offset,dir[1]==="Y"?1.23515:1.03515);
    close(draft.secondOffset,dir[1]==="Y"?1.03515:1.23515);
    close(draft.addedLength,4.5406);
    close(draft.closest.gapM,.051);
    const sections=obstacleSections(draft,options.clearance);
    assert.deepEqual(sections.map(s=>s.station),[4.5,6]);
    for (const cut of sections) {
      assert.match(cut.svg,/bp-margin/);
      assert.doesNotMatch(cut.svg,/NaN|Infinity/);
      const radius=kind=>Number(cut.svg.match(new RegExp('class="bp-'+kind+'"[^>]+ r="([^"]+)"'))[1]);
      close(radius("required-gap")/radius("jacket"),(.08415+.05)/.08415);
    }
    for (const [k,p] of draft.path.slice(1).entries())
      assert.equal(p.filter((x,i)=>x!==draft.path[k][i]).length,1);
    const {bundle}=await engine.evaluate(draft.network);
    const result=summarizeSize(bundle);
    assert.equal(bundle.evaluation.clearance.collisionCount,0);
    assert.deepEqual(bundle.evaluation.stress.warnings,[]);
    const pricing=routePrice(result.cost,2,{shoeExtraUsd:10,steelExtraUsd:5});
    assert.ok(eligible({result,...pricing},false),JSON.stringify(result.issues));
    close(pricing.total,result.cost+30);
  }
  assert.deepEqual(net,before);
});

test("a fixed obstruction distinguishes entry order and a crossing pipe moves the second leg",()=>{
  const net=fixture();
  net.obstacles=[{id:"entry",min:[0,.5,2.95],max:[.7,.6,3.05]}];
  assert.match(bypass(net,[1],"+Y/+Z",options,0).conflicts.join(),/entry/);
  assert.deepEqual(bypass(net,[1],"+Z/+Y",options,0).conflicts,[]);
  net.obstacles=[];
  net.nodes.push({...net.nodes[0],id:3,position:[5,-2,4]},{...net.nodes[1],id:4,position:[5,2,4]});
  net.edges.push({...net.edges[0],id:2,from:3,to:4});
  const draft=bypass(net,[1],"+Y/+Z",options,0);
  close(draft.offset,1);
  close(draft.secondOffset,1+.1683+.05+.001);
  assert.deepEqual(draft.conflicts,[]);
  assert.deepEqual(draft.network.edges.at(-1),net.edges[1]);
});

test("diameter, wall, insulation, tangent allowances and loss assignment follow the selected chain",()=>{
  const net=fixture();
  net.edges[0].kind.insulationThicknessM=.03;
  net.edges[0].kind.minorLossK=.7;
  const larger=routeDiameter(net,[1],200);
  const draft=bypass(larger,[1],"+Y/-Z",options,1);
  close(draft.offset,1+.10955+.03+.1+.05+.001);
  close(draft.secondOffset,.8+.10955+.03+.1+.05+.001);
  const changed=routeSection(draft.network,draft.runIds,"10S");
  assert.ok(changed.edges.every(e=>e.kind.dn===200 && e.kind.schedule==="10S"));
  close(changed.edges.reduce((s,e)=>s+e.kind.minorLossK,0),.7);
  net.obstacles=[];
  const small=bypass(net,[1],"+Y/+Z",{...options,minimum:.01},0);
  close(small.offset,2*small.radius+.1);
  close(small.secondOffset,2*small.radius+.1);
  net.nodes[1].position[0]=1;
  assert.throws(()=>bypass(net,[1],"+Y/+Z",options,0),/tangents/);
  net.nodes[1].position[0]=10;
  net.edges[0].id=0xffffffff-5;
  assert.throws(()=>bypass(net,[net.edges[0].id],"+Y/+Z",options,0),/No free IDs/);
});

test("the unseated probe chooses a route over the required beam and replays it exactly",()=>{
  const net=fixture();
  net.obstacles=[];
  const top=4.2;
  const rack={beams:[{id:7,a:[5,0,4.1],b:[5,3,4.1],top}],
    boxes:[{id:"M7",min:[4.9,0,4.17],max:[5.1,3,top]}]};
  const opts={...options,rack,maxGap:.25,stations:{limit:4,required:[7],excluded:[]}};
  const probe=bypass(net,[1],"+Y/+Z",opts,0);
  assert.deepEqual(probe.available.map(s=>s.member),[7]);
  assert.ok(probe.secondOffset>1);
  const draft=bypass(net,[1],"+Y/+Z",opts,1,probe.available);
  assert.deepEqual(draft.conflicts,[]);
  assert.equal(draft.secondOffset,probe.secondOffset);
  assert.deepEqual(draft.path.filter(p=>p[0]!==5),probe.path);
  assert.deepEqual(draft.network.nodes.find(n=>n.id===draft.supports[0]).position,[5,1,3+probe.secondOffset]);
  assert.throws(()=>bypass(net,[1],"+Y/+Z",opts,1,[{...probe.available[0],member:8}]),/eligible beam/);
});

test("a planar turn keeps its two normals and a vertical selection never seats a rest on a riser",()=>{
  const net=fixture();
  net.obstacles=[];
  net.nodes[1].position=[0,0,13];
  assert.deepEqual(bypass(net,[1],"-X/+Y",options,0).conflicts,[]);
  assert.throws(()=>bypass(net,[1],"-X/+Y",options,1),/No horizontal/);
  net.nodes.push({...net.nodes[1],id:3,position:[10,0,13]});
  net.nodes[1].support={kind:"free"};
  net.nodes[1].hydraulic={kind:"junction",demandM3S:0};
  net.edges.push({...net.edges[0],id:2,from:2,to:3});
  assert.deepEqual(corridor(net,[1,2],options).directions,["+Y","-Y"]);
  assert.throws(()=>bypass(net,[1,2],"+Y/-Z",options,0),/axis/);
});

test("cross sections follow flow and keep labels separate from SVG markup",()=>{
  const net=fixture();
  [net.edges[0].from,net.edges[0].to]=[2,1];
  net.obstacles[1].name="<foreignObject>";
  const cuts=obstacleSections(bypass(net,[1],"-Z/+Y",options,0),.05);
  assert.deepEqual(cuts.map(c=>c.station),[6,4.5]);
  assert.equal(cuts[0].name,"<foreignObject>");
  assert.ok(cuts.every(c=>!c.svg.includes("foreignObject")));
  net.obstacles=[];
  assert.deepEqual(obstacleSections(bypass(net,[1],"+Z/+Y",options,0),.05),[]);
  assert.deepEqual(obstacleSections(bypass(net,[1],"+Z",options,0),.05),[]);
});
