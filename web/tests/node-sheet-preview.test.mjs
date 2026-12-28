import assert from "node:assert/strict";
import { test } from "node:test";
import { NodeDraft, nodeWorksheet } from "../src/node-sheet.ts";
import { pipeRange } from "../src/pipe-sheet.ts";

function line() {
  return {
    nodes: Array.from({ length: 132 }, (_, i) => ({
      id: i + 1, name: "Node " + i, position: [i, 0, 0], support: {kind:"free"},
    })),
    edges: Array.from({ length: 131 }, (_, i) => ({
      id: i + 1, from: i + 1, to: i + 2, kind: {kind:"pipe"},
    })),
  };
}

function checked(sheet, draft) {
  const preview = sheet.preview(draft);
  const full = sheet.review(draft);
  assert.deepEqual(preview, full);
  for (const key of ["changes", "failures"])
    assert.deepEqual([...preview[key]], [...full[key]]);
  return preview;
}

test("a filtered correction rechecks hidden lengths, pump translations and the whole applied model", () => {
  const net = line();
  net.edges[59].kind = {kind:"pump"};
  net.stressData = {pumps:{60:{centerM:[59.5,0,0],shaftAxis:[0,1,0]}}};
  const original = structuredClone(net), sheet = nodeWorksheet(net);
  const draft = sheet.write(net.nodes,new NodeDraft(),pipeRange(0,0,131,0),net.nodes.map(n=>["T"+n.id]));
  assert.equal(checked(sheet, draft).changes.size, 132);
  const move = (from,id,x) => sheet.write([net.nodes[id-1]],from,pipeRange(0,1),[[String(x)]]);
  const one = move(draft,60,59.5);
  assert.match(checked(sheet,one).failures.get(60).get(1), /pump E60/);
  assert.throws(()=>sheet.apply(one), /pump E60/);
  const both = move(one,61,60.5);
  assert.deepEqual(checked(sheet,both).moves[0].after,[60,0,0]);
  const bad = move(both,62,60.5);
  assert.deepEqual([...checked(sheet,bad).failures.keys()],[61,62]);
  assert.throws(()=>sheet.apply(bad), /E61/);
  // Undo the collision, then undo and redo the second face.
  for (const next of [both,one,both]) checked(sheet,next);
  const applied = sheet.apply(both);
  assert.deepEqual(applied.stressData.pumps[60].centerM,[60,0,0]);
  assert.equal(applied.nodes[131].name,"T132");
  assert.deepEqual(net,original);
});

test("correcting invalid cells preserves locked types and explicit blanks through preview", () => {
  const net = line();
  net.nodes[131].support = {kind:"spring",rateKnM:80,coldLoadKn:.7};
  const sheet = nodeWorksheet(net), rows = [net.nodes[0],net.nodes[131]];
  const bad = sheet.write(rows,new NodeDraft(),pipeRange(0,4,1,6),[["Gude","","0"],["Free","",""]]);
  assert.deepEqual([...checked(sheet,bad).failures.keys()],[1,132]);
  const fixed = sheet.write(rows,bad,pipeRange(0,4,1,4),[["Guide"],["Spring"]]);
  assert.ok(checked(sheet,fixed).failures.get(1).has(5));
  assert.throws(()=>sheet.apply(fixed), /Gap/);
  const valid = sheet.write(rows,fixed,pipeRange(0,5),[["2"]]);
  assert.equal(checked(sheet,valid).failures.size,0);
  assert.equal(sheet.apply(valid).nodes[0].support.clearanceM,.002);
  // Even a caller modifying an existing array must not receive a stale preview.
  valid.get(1)[5] = "-1";
  assert.throws(()=>sheet.apply(valid), /Gap/);
  assert.ok(checked(sheet,valid).failures.get(1).has(5));
});

test("a previously blocked row can move when its linked point or reducer neighbours move", () => {
  const net = line();
  net.nodes[99].position = [...net.nodes[1].position];
  net.stressData = {ciiReducerMidpoints:[35],nodeLinks:[{a:2,b:100,dofs:[true]}]};
  const sheet = nodeWorksheet(net);
  const shift = (draft,id) => sheet.write([net.nodes[id-1]],draft,pipeRange(0,2),[["0.25"]]);
  const half = shift(new NodeDraft(),2);
  assert.match(checked(sheet,half).failures.get(2).get(2), /CNODE/);
  const pair = shift(half,100);
  assert.equal(checked(sheet,pair).failures.size,0);
  const mid = shift(pair,35);
  assert.match(checked(sheet,mid).failures.get(35).get(2), /reducer/i);
  const side = shift(mid,34);
  assert.equal(checked(sheet,side).failures.size,2);
  const all = shift(side,36);
  assert.equal(checked(sheet,all).failures.size,0);
  assert.equal(sheet.apply(all).nodes[34].position[1],.25);
  assert.throws(()=>sheet.apply(side), /reducer/i);
});

test("releasing a bend station rechecks the tangent on its unchanged neighbour", () => {
  const net = line();
  net.stressData = {ciiBends:[{chords:[2]}]};
  const sheet = nodeWorksheet(net);
  const shift = (draft,id,y) => sheet.write(net.nodes,draft,pipeRange(id-1,2),[[y]]);
  const both = shift(shift(new NodeDraft(),2,"0.1"),1,"0.1");
  assert.deepEqual([...checked(sheet,both).failures.keys()],[2]);
  const tangent = shift(both,2,"0");
  assert.match(checked(sheet,tangent).failures.get(1).get(2), /imported bend/);
  assert.throws(()=>sheet.apply(tangent), /imported bend/);
  checked(sheet, both);
  checked(sheet, new NodeDraft());
  checked(sheet, tangent);
});
