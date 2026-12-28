import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { engine } from "../src/engine.ts";
import { initSync } from "../src/wasm/piping_wasm.js";
import { normalizeBundle } from "../src/types.ts";
import { pipeLosses, displayedPipeLosses } from "../src/pipe-loss.ts";

const read = name => readFileSync(new URL(name, import.meta.url));
initSync({module:read("../src/wasm/piping_wasm_bg.wasm")});
assert.equal((await engine.init()).mode, "wasm");
async function example(reverse = false) {
  const {network} = JSON.parse(read("../../docs/examples/cooling-water-straight.json"));
  const pipe = network.edges.find(e => e.id === 2);
  pipe.hydraulicData.temperatureC = 120;
  if (reverse) {
    [pipe.from,pipe.to] = [pipe.to,pipe.from];
    // The bend belongs to the pipe arriving at its corner. E8 already owns the one at N2.
    delete pipe.kind.bendRadiusM;
    delete pipe.kind.bend_radius_m;
  }
  return (await engine.importText(JSON.stringify({network}))).bundle;
}
const edge = bundle => bundle.evaluation.hydraulics.edges.find(e => e.edgeId === 2);

test("reverse flow reverses the signed loss, independently reconstructed from pressure and elevation", async () => {
  for (const reverse of [false, true]) {
    const bundle = await example(reverse);
    const h = bundle.evaluation.hydraulics, row = edge(bundle);
    const pipe = bundle.network.edges.find(e => e.id === 2);
    const [a,b] = [pipe.from,pipe.to].map(id => h.nodes.find(n => n.nodeId === id));
    const rho = row.fluidState.properties.densityKgM3;
    const observed = (a.pressurePa-b.pressurePa)/(rho*9.80665) - (b.elevationM-a.elevationM);
    const loss = displayedPipeLosses(bundle)(2);
    assert.ok(h.converged && Math.abs(loss-observed) < 1e-7);
    assert.equal(Math.sign(loss), reverse ? -1 : 1);
    assert.ok(Math.abs(loss) > Math.abs(row.minorLossHeadM));
    assert.equal(Math.sign(row.headLossM), -Math.sign(loss));
    assert.equal(displayedPipeLosses(bundle)(7), undefined);
  }
});

test("legacy results keep real zeroes and aliases without fabricating fitting losses from K", async () => {
  const source = await example();
  const row = edge(source);
  delete row.headLossM;
  delete row.minorLossHeadM;
  const raw = source.network.edges.find(e => e.id === 2);
  raw.kind.minorLossK = 3;
  for (const x of [undefined,null,"0",Infinity,NaN]) {
    row.headLossM = x;
    const bundle = normalizeBundle(source);
    assert.equal(edge(bundle).headLossM, undefined);
    assert.equal(edge(bundle).minorLossHeadM, undefined);
    assert.equal(pipeLosses(bundle)(2), undefined);
  }
  delete row.headLossM;
  row.minor_loss_head_m = 0;
  for (const key of ["headLossM", "head_loss_m", "headLoss"]) {
    row[key] = 0;
    assert.equal(edge(normalizeBundle(source)).headLossM, 0);
    assert.equal(edge(normalizeBundle(source)).minorLossHeadM, 0);
    delete row[key];
  }
});

test("the display withholds local loss without complete, unambiguous liquid and geometry evidence", async () => {
  const source = await example();
  for (const mutate of [
    b => delete edge(b).fluidState,
    b => delete b.evaluation.hydraulics.referenceFluid,
    b => edge(b).fluidState.properties.densityKgM3 = 0,
    b => b.network.edges.push(b.network.edges[0]),
    b => b.network.nodes.push(b.network.nodes[0]),
    b => b.evaluation.hydraulics.edges.push(edge(b)),
    b => b.network.nodes.find(n=>n.id===2).position[2] = NaN,
    b => {
      delete b.evaluation.hydraulics.referenceFluid;
      for(const e of b.evaluation.hydraulics.edges) delete e.fluidState;
    },
  ]) {
    const bundle = structuredClone(source);
    mutate(bundle);
    assert.equal(displayedPipeLosses(bundle)(2), undefined);
  }
});
