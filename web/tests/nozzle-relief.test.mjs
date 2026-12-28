import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// Only the timeline stylesheet needs a browser loader.
const hooks = registerHooks({ load(url, context, next) {
  return url.endsWith(".css") ? {format:"module",source:"",shortCircuit:true} : next(url, context);
} });
const { renderCommandResult } = await import("../src/command-results.ts");
hooks.deregister();

function render(stress, issues = [], addedRests = [8]) {
  const network = {nodes:[{id:8},{id:14}]};
  const pumpChecks = [
    {label:"A", passed:true, ratio:0.612, basis:"table5"},
    {label:"B", passed:true, ratio:0.8, basis:"annexF", requiresPurchaserApproval:true},
    {label:"C", passed:false, ratio:1.265, basis:"annexF"},
    {label:"D", passed:null, ratio:null},
  ];
  const data = {network,addedRests,evaluation:{stress:{pumpChecks,...stress},issues}};
  const before = structuredClone(data);
  const text = [];
  const element = () => ({
    append(){}, replaceChildren(){}, setAttribute(){},
    createTHead:element, createTBody:element, insertRow:element,
    set textContent(s) { text.push(s); },
  });
  const previous = globalThis.document;
  try {
    globalThis.document = {createElement:element};
    const {updatedNetwork} = renderCommandResult("relievePumpNozzles", data, element());
    assert.deepEqual(data, before);
    return {text, updatedNetwork, network};
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
}

test("ignored bends block relief and preserve overloads, ratios and purchaser requirements", () => {
  for (const result of [
    render({ignoredBendNodes:[14]}),
    render({warnings:["Node 14: bend radius 0.220 m ignored because corner carries a support"]}),
    render({}, [{source:"ignoredBend",nodeId:14}]),
    render({ignoredBendNodes:[14]}, [], []),
  ]) {
    const {text, updatedNetwork} = result;
    assert.equal(updatedNetwork, undefined);
    assert.match(text.join(" "), /Ignored bend radii at N14.*No changes can be applied/);
    assert.ok(!text.includes("Pass"));
    for (const value of ["Incomplete","Incomplete · Purchaser approval required","Fail","Unevaluated","61.2","126.5"])
      assert.ok(text.includes(value), value);
  }
});

test("only a relief trial with clear bend evidence and added rests offers Apply", () => {
  const clean = render({ignoredBendNodes:[]});
  assert.equal(clean.updatedNetwork, clean.network);
  assert.ok(clean.text.includes("Pass") && clean.text.includes("Purchaser approval required"));
  assert.equal(render({}, [], []).updatedNetwork, undefined);
  for (const ignoredBendNodes of [null, [999], [14,14]]) {
    const result = render({ignoredBendNodes});
    assert.equal(result.updatedNetwork, undefined);
    assert.ok(!result.text.includes("Pass"));
  }
});
