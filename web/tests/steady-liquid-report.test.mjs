import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync } from "../src/wasm/piping_wasm.js";
import { engine, PipingEngine, toProjectNetwork } from "../src/engine.ts";
import { calculatedFile } from "../src/calculation-record.ts";
import { normalizeBundle } from "../src/types.ts";

const read = name => readFileSync(new URL(name,import.meta.url));
initSync({module:read("../src/wasm/piping_wasm_bg.wasm")});
assert.equal((await engine.init()).mode, "wasm");
const fixture = () => JSON.parse(read("../../docs/examples/cooling-water-straight.json")).network;

async function solve({k=50, reverse=false, throttle=false} = {}) {
  const network = fixture();
  network.conditions[0].temperatureC = 120;
  const valve = network.edges.find(e=>e.id===2);
  valve.kind = {kind:"valve",dn:150,schedule:"40",minor_loss_k:k,open:true};
  if (throttle) valve.kind.control = {type:"throttle"};
  if (reverse) [valve.from,valve.to]=[valve.to,valve.from];
  // Replace the elbow, including its existing fitting loss.
  valve.hydraulicData = {temperatureC:70};
  network.edges.find(e=>e.id===7).hydraulicData = {temperatureC:70};
  return (await engine.importText(JSON.stringify({network}))).bundle;
}

test("local valve pressure agrees with node pressures corrected for local lift, in both directions", async ()=>{
  for (const reverse of [false,true]) for (const k of [0,50]) {
    const {network,evaluation,report}=await solve({k,reverse});
    const h=evaluation.hydraulics;
    assert.ok(h.converged && h.certificate.certified);
    assert.equal(h.referenceFluid.temperatureC,120);
    const raw=network.edges.find(e=>e.id===2);
    const a=h.nodes.find(n=>n.nodeId===raw.from), b=h.nodes.find(n=>n.nodeId===raw.to);
    const v=h.edges.find(e=>e.edgeId===2);
    const rho=v.fluidState.properties.densityKgM3;
    assert.equal(v.fluidState.temperatureC,70);
    const dp=a.pressurePa-b.pressurePa-rho*9.80665*(b.elevationM-a.elevationM);
    assert.ok(Math.abs(dp-v.isolationDpPa)<1e-5);
    assert.ok(Math.abs(0.5*rho*k*Math.abs(v.velocityMS)*v.velocityMS-dp)<1e-5);
    assert.ok(Math.abs(network.fluid.densityKgM3*9.80665*v.headLossM-dp)>1000);
    const row=report.split("### Valves")[1].split("\n").find(l=>l.startsWith("| 2 |"));
    assert.equal(Number(row.split("|")[7]), k===0 ? 0 : reverse ? -28.1 : 28.1);
    if (k) {
      const control=(await solve({k,reverse,throttle:true})).evaluation.hydraulics.edges.find(e=>e.edgeId===2);
      assert.ok(Math.abs(control.valve.dpPa-v.isolationDpPa)<1e-5);
    }
  }
});

test("pump table, detailed record, live reopen and offline preview retain the same curve point",async()=>{
  const b=await solve();
  const source=await calculatedFile({...b,network:toProjectNetwork(b.network)});
  for (const result of [b,(await engine.importText(source)).bundle,(await new PipingEngine().importText(source)).bundle]) {
    const h=result.evaluation.hydraulics;
    const pump=h.pumps.find(p=>p.edgeId===7);
    const edge=h.edges.find(e=>e.edgeId===7);
    assert.ok(Math.abs(edge.headLossM+29.0302)<.001);
    assert.ok(Math.abs(pump.flowM3S-.02)<1e-10);
    assert.ok(Math.abs(pump.headGainM-28)<1e-7);
    assert.equal(edge.parabolicPump.headM,pump.headGainM);
    assert.equal(h.referenceFluid.temperatureC,120);
    assert.match(result.report,/Hydraulic reference · model at 120\.00 °C.*943\.207 kg\/m³/);
    assert.match(result.report,/\| 7 \| P-101 \| 0.0200 \| 28\.00 \|/);
  }
  const raw=JSON.parse(source);
  raw.evaluation.hydraulics.pumps[0].headGainM=123;
  assert.equal(normalizeBundle(raw).evaluation.hydraulics.pumps[0].headGainM,b.evaluation.hydraulics.pumps[0].headGainM);
});

test("missing or shut component results cannot produce a nominal 0 kPa or an apparent pump head",async()=>{
  const b=await solve({throttle:true});
  const h=b.evaluation.hydraulics;
  const pump=h.edges.find(e=>e.edgeId===7);
  const valve=h.edges.find(e=>e.edgeId===2);
  delete valve.valve.dpPa;
  delete h.pumps;
  delete pump.parabolicPump;
  delete h.referenceFluid.properties.densityKgM3;
  const saved=normalizeBundle(b).evaluation.hydraulics;
  assert.equal(saved.referenceFluid,undefined);
  assert.equal(saved.edges.find(e=>e.edgeId===2).valve.dpPa,undefined);
  assert.equal(saved.pumps[0].headGainM,undefined);
  pump.parabolicPump={closed:true,headM:456};
  const shut=normalizeBundle(b).evaluation.hydraulics.pumps[0];
  assert.equal(shut.closed,true);
  assert.equal(shut.headGainM,undefined);
});

test("built-in pump and isolation valve carry the same details before and after Solve", async () => {
  const {bundle}=await engine.loadExample("pump-to-vessel");
  const solved=(await engine.evaluate(bundle.network)).bundle.evaluation.hydraulics;
  const raw=bundle.evaluation.hydraulics;
  assert.ok(raw.pumps.length>0 && raw.pumps.every(p=>Number.isFinite(p.headGainM)));
  assert.deepEqual(raw.pumps,solved.pumps);
  const valve=raw.edges.find(e=>e.edgeId===11);
  assert.ok(Number.isFinite(valve.isolationDpPa));
  assert.equal(valve.isolationDpPa,solved.edges.find(e=>e.edgeId===11).isolationDpPa);
});
