import { test } from "node:test";
import assert from "node:assert/strict";
import { importedBendEdits, sameStressData, splitStressData } from "../src/stress-data.ts";
import { nodeCells, nodeWorksheet } from "../src/node-sheet.ts";

// A 381 mm elbow with an attached 45° station. Split either one-metre
// approach at its midpoint, just as Split run creates a new free N6.
function splitApproach(edgeId) {
  const a = .381 / Math.sqrt(2);
  const nodes = [[0,0,0], [1,0,0], [1.381,.381,0], [1.381,1.381,0], [1+a,.381-a,0]]
    .map((position,i) => ({ id:i+1, position, support:i===4 ? {kind:"rest",friction:0} : {kind:"free"} }));
  const edges = [[1,2], [2,5], [3,4], [5,3]].map(([from,to],i) => ({ id:i+1, from, to, kind:{kind:"pipe"} }));
  const section = { odM:.1683, wallM:.00711, fluidDensityKgM3:998.2 };
  const arc = {...section, bendArc:{radiusM:.381, normal:[0,0,1], angleRad:Math.PI/2}};
  const net = {nodes, edges, stressData:{
    sections:{1:section, 2:arc, 3:section, 4:arc},
    ciiBends:[{chords:[2,4], vertexOffsetM:[0,-.381,0], absorbedTangents:[false,false], stations:{5:45}}],
  }};
  const edge = edges[edgeId-1];
  nodes.push({id:6, position:edgeId===1 ? [.5,0,0] : [1.381,.881,0], support:{kind:"free"}});
  splitStressData(net,edgeId,[[edgeId,.5],[5,.5]]);
  edges.push({...edge, id:5, from:6});
  edge.to = 6;
  return net;
}

const edits = net => importedBendEdits(net,new Map(net.nodes.map(n=>[n.id,n])));

test("removing a split point cannot bypass the imported bend direction lock", () => {
  for (const [split,outer,station,axis,approach] of [[1,1,2,1,5],[3,4,3,0,3]]) {
    const net = splitApproach(split);
    const end = net.nodes[outer-1];
    const row = nodeCells(end);
    row[1+axis] = String(end.position[axis]+.0005);
    const next = nodeWorksheet(net).apply(new Map([[outer,row]]));
    // Both ordinary join conditions hold: section data match and the two
    // half-metre pieces are within the normal angular tolerance.
    assert.equal(sameStressData(next,split,5),true);
    assert.ok(-.5/Math.hypot(.5,.0005) < -.9999);
    const before = structuredClone(next);
    for (const [a,b] of [[outer,station],[station,outer]]) {
      const issue = edits(next).joinIssue(6,a,b);
      assert.match(issue,new RegExp("E"+approach+".*N"+station));
    }
    assert.deepEqual(next,before);
    row[1+axis] = String(end.position[axis]);
    row[2-axis] = String(end.position[1-axis]+.04);
    const axial = nodeWorksheet(net).apply(new Map([[outer,row]]));
    assert.equal(edits(axial).joinIssue(6,outer,station),undefined);
  }
});
