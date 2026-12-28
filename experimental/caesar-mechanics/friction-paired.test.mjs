import test from "node:test";
import assert from "node:assert/strict";
import { removeFriction, matched, mobilization } from "./friction-paired.mjs";

const restraint = (id, type, mu) =>
  `<RESTRAINT NODE="${id}" TYPE="${type}" FRIC_COEF="${mu}" XCOSINE="0" YCOSINE="1" ZCOSINE="0" CNODE="-1.0101"/>`;

test("ordinary support friction is removed while Fy, blanks and non-restraint fields survive", () => {
  const keep = [31,32,33].map(type => restraint(11, type, 123)).join("") +
    restraint(12, 9, -1.0101) + '<OTHER FRIC_COEF="45"/>';
  const result = removeFriction(restraint(3,17,0.4) + restraint(3,12,0.6) + restraint(4,17,0.2) + keep);
  assert.equal(result.xml, restraint(3,17,0) + restraint(3,12,0) + restraint(4,17,0) + keep);
  assert.equal(result.removed, 3);
  assert.deepEqual([...result.rests], [[4,0.2]]);
  assert.throws(() => removeFriction(restraint(3,29,1)), /Unknown/);
});

const name = "CASE 2 (OPE) W+T1+P1";
const report = rows => ({ vertical: "Y", cases: [{ name, rows }] });
const row = (node, reference, calculated, quantity = "Translation") =>
  ({ node, to: null, quantity, reference, calculated });

test("match by station, preserve direction, and distinguish peak error from change", () => {
  const a = row(1,[3,0,0],[-3,0,0]), b = row(2,[0,0,0],[0,0,0]);
  const p = report([a,b]), q = report([b,{...a, calculated:[3,0,0]}]);
  const result = matched([p,q,p,q],name,"Translation");
  assert.equal(result.errors[0].peak,6);
  assert.equal(result.errors[0].rms,Math.sqrt(18));
  assert.equal(result.errors[1].peak,0);
  assert.equal(result.changeStopLaw.peak,6);
  assert.equal(result.removeFrictionK1.peak,0);
  for (const bad of [[a], [a,a], [a,{...b,node:3}], [a,{...b,reference:[0,0,1]}]])
    assert.throws(() => matched([p,q,p,report(bad)],name,"Translation"));
});

test("stress and SIF use the same run including its far end", () => {
  const stress = (to, quantity, v) => ({ node: 7, to, quantity, reference:[2], calculated:[v] });
  const p = report([stress(8,"S_E",2),stress(9,"S_E",6),stress(8,"SIF",3),stress(9,"SIF",1)]);
  const result = matched([p,p,p,p],name,"S_E");
  assert.deepEqual(result.errors[0].peakRunSif,[2,1]);
});

test("mobilization uses both tangents and excludes unloaded or low-travel pairs", () => {
  const p = report([row(1,[20,0,0],[10,0,0]), row(1,[3,-20,4],[6,-20,8],"Force"),
    row(2,[2,0,0],[0,0,0]), row(2,[1,-1,0],[1,-1,0],"Force"),
    row(3,[2,0,0],[3,0,0]), row(3,[1,0,0],[1,-1,0],"Force")]);
  const result = mobilization(p,new Map([[1,0.5],[2,0.5],[3,0.5]]));
  assert.equal(result.count,1);
  assert.deepEqual(result.atPeakTranslationError,[0.5,1]);
});
