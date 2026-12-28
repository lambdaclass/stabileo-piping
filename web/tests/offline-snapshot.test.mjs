import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { bendReview, buildSnapshot, embedJson, offlinePackageHtml, sha256Hex } from "../src/offline/snapshot.ts";
import { anchorOf, checkComments, commentFile, parseCommentFile } from "../src/offline/comments.ts";

const FP = "a".repeat(64);

function bundle(conditions = [{ id: "OPE1", name: "Hot", temperatureC: 150, pressurePa: 1.5e6 }]) {
  const reaction = id => ({ nodeId: id, opeForceKn: [1, -2, 3], opeMomentKnm: [0, 0, 0], susForceKn: [0, 0, -4], susMomentKnm: [0, 0, 0] });
  return {
    network: {
      name: "Line <A>", version: 1, conditions,
      nodes: [
        { id: 1, name: "</script><b>x", position: [0, 0, 0], support: { kind: "anchor" } },
        { id: 2, name: "SHOE", position: [5, 0, 0], support: { kind: "rest" } },
        { id: 3, position: [5, 5, 0], support: { kind: "free" } },
      ],
      edges: [
        { id: 10, from: 1, to: 2, kind: { kind: "pipe", dn: 150, schedule: "40", bendRadiusM: 0.229 } },
        { id: 11, from: 2, to: 3, kind: { kind: "pipe", dn: 999, schedule: "40" } },
      ],
    },
    evaluation: {
      designVerdict: "incomplete", overallPass: false, violations: [], issues: [],
      stress: { converged: true, maxRatio: 0.5, unverifiedSifNodes: [2], warnings: ["w"], reactions: [reaction(1), reaction(2)] },
      hydraulics: { converged: true, warnings: [] },
    },
  };
}
const meta = { revisionLabel: "Open model", fingerprint: FP, generated: "2026-12-19T00:00:00Z", outsideDiameter: dn => ({ 150: 0.1683 })[dn] };

test("snapshot keeps absent and ambiguous results absent instead of zero", () => {
  const single = buildSnapshot(bundle(), meta);
  assert.deepEqual(Object.keys(single.reactions), ["OPE1"]);
  assert.equal(single.edges[0].odM, 0.1683);
  assert.equal(single.edges[1].odM, null, "an untabulated DN is not approximated");
  assert.equal(single.edges[0].bendRadiusM, 0.229);
  assert.equal(single.edges[1].bendRadiusM, null);
  assert.equal(single.verdict.design, "incomplete");
  assert.deepEqual(single.verification.unverifiedSifNodes, [2]);

  const broken = bundle();
  broken.evaluation.stress.reactions[0].opeForceKn = [NaN, 1, 2];
  broken.evaluation.stress.reactions[1].susMomentKnm = undefined;
  const rows = buildSnapshot(broken, meta).reactions.OPE1;
  assert.equal(rows[0].opeForceKn, null);
  assert.equal(rows[1].susMomentKnm, null);

  const unconverged = bundle();
  unconverged.evaluation.stress.converged = false;
  const none = buildSnapshot(unconverged, meta);
  assert.deepEqual(none.reactions, {});
  assert.equal(none.verification.maxStressRatio, null);

  const multi = bundle([{ id: "A", name: "", temperatureC: 20, pressurePa: 0 }, { id: "B", name: "", temperatureC: 90, pressurePa: NaN }]);
  const r = multi.evaluation.stress.reactions;
  multi.evaluation.stress.conditionReactions = [
    { conditionId: "A", reactions: r }, { conditionId: "B", reactions: r }, { conditionId: "B", reactions: r }, { conditionId: "B", reactions: r },
  ];
  const cases = buildSnapshot(multi, meta);
  assert.deepEqual(Object.keys(cases.reactions), ["A"], "a case reported more than once is left out, however many times");
  assert.equal(cases.conditions[1].pressureBarG, null);
  multi.evaluation.stress.converged = false;
  assert.deepEqual(buildSnapshot(multi, meta).reactions, {});
  multi.evaluation.stress.converged = true;
  multi.evaluation.stress.conditionReactions = [];
  assert.deepEqual(buildSnapshot(multi, meta).reactions, {}, "several cases never fall back to the governing reactions");
});

test("offline review keeps ignored bend radii independent of junction factors and failures", () => {
  const model = bundle();
  const { evaluation } = model, { stress } = evaluation;
  Object.assign(evaluation, { designVerdict: "pass", overallPass: true });
  stress.unverifiedSifNodes = [];
  assert.equal(buildSnapshot(model, meta).verdict.design, "pass", "drawing a bend sharp is not solver evidence");
  stress.ignoredBendNodes = [2];
  const snap = buildSnapshot(model, meta);
  assert.deepEqual(snap.verdict, { design: "incomplete", overallPass: false });
  assert.deepEqual(snap.verification.unverifiedSifNodes, []);
  assert.deepEqual(snap.verification.ignoredBendNodes, [2]);
  assert.equal(snap.verification.maxStressRatio, 0.5);
  const html = offlinePackageHtml(snap, "");
  const frozen = JSON.parse(html.match(/<script id="review-data" type="application\/json">([\s\S]*?)<\/script>/)[1]);
  assert.deepEqual([...bendReview(frozen).ignored], [2]);
  assert.deepEqual(frozen.verdict, snap.verdict);
  assert.equal(evaluation.overallPass, true, "snapshot export does not edit the bundle");

  stress.ignoredBendNodes.push(3);
  assert.deepEqual(snap.verification.ignoredBendNodes, [2]);
  stress.unverifiedSifNodes = [1, 2];
  stress.maxRatio = 1.0000000000000002;
  const overload = buildSnapshot(model, meta);
  assert.deepEqual(overload.verdict, { design: "fail", overallPass: false });
  assert.deepEqual(overload.verification.ignoredBendNodes, [2, 3]);
  assert.deepEqual(overload.verification.unverifiedSifNodes, [1, 2]);
  stress.maxRatio = 0.5;
  evaluation.designVerdict = "fail";
  assert.equal(buildSnapshot(model, meta).verdict.design, "fail", "other failures take precedence");
});

test("the viewer recognizes earlier node warnings without inferring analysis from drawn corners", () => {
  const old = buildSnapshot(bundle(), meta);
  delete old.verification.ignoredBendNodes;
  old.verdict = { design: "pass", overallPass: true };
  old.verification.unverifiedSifNodes = [];
  old.warnings = ["Node 2: bend radius 0.229 m.", "Node 1: load ignored.", "Edge 10: bend radius ignored."];
  assert.deepEqual(bendReview(old).verdict, old.verdict);
  old.warnings.push("Node 2: bend radius 0.229 m ignored because corner carries a support, snubber or nodal load.");
  old.warnings.push("Node 2: insufficient tangent length for bend radius 0.229 m; falling back to straight corner.");
  const review = bendReview(old);
  assert.deepEqual([...review.ignored], [2]);
  assert.deepEqual(review.verdict, { design: "incomplete", overallPass: false });
  assert.equal(old.verdict.design, "pass", "the saved record stays unchanged");
});

test("missing solver evidence stays distinct from failure and from the reported design", () => {
  const model = bundle();
  const { stress, hydraulics } = model.evaluation;
  model.evaluation.designVerdict = "fail";
  delete stress.converged;
  hydraulics.converged = false;
  hydraulics.certificate = { certified: false };
  let snap = buildSnapshot(model, meta);
  assert.equal(snap.verdict.design, "fail");
  assert.equal(snap.verification.stressConverged, null);
  assert.equal(snap.verification.hydraulicsConverged, false);
  assert.equal(snap.verification.stressCertified, null);
  assert.equal(snap.verification.hydraulicsCertified, false);
  assert.deepEqual(snap.reactions, {});
  assert.equal(snap.verification.maxStressRatio, null);
  stress.converged = "false";
  assert.deepEqual(buildSnapshot(model, meta).reactions, {});

  stress.converged = true;
  stress.certificate = { linearCertified: true, note: "private-note", maxRatioUpperBound: 0.501 };
  hydraulics.certificate = { certified: true, solverBackend: "private-backend" };
  hydraulics.converged = true;
  snap = buildSnapshot(model, meta);
  assert.equal(snap.verdict.design, "fail", "numeric certificates cannot clear a design failure");
  assert.equal(snap.verification.maxRatioUpperBound, 0.501);
  assert.doesNotMatch(embedJson(snap), /private-/);
  for (const bound of [undefined, 0.49, NaN, Infinity]) {
    stress.certificate.maxRatioUpperBound = bound;
    assert.equal(buildSnapshot(model, meta).verification.maxRatioUpperBound, null);
  }
  stress.certificate = { linearCertified: false, maxRatioUpperBound: 0.501 };
  assert.equal(buildSnapshot(model, meta).verification.maxRatioUpperBound, null);
  stress.convergenceReported = false;
  hydraulics.certificate.reported = false;
  snap = buildSnapshot(model, meta);
  assert.equal(snap.verification.stressConverged, null);
  assert.equal(snap.verification.hydraulicsCertified, null);
  assert.deepEqual(snap.reactions, {});
});

test("every pair needs one ordered range, explicit verification and every run", () => {
  const model = bundle([{ id: "A" }, { id: "B" }, { id: "C" }]);
  const ab = { fromCondition: "A", toCondition: "B", verified: true, edges: [{ edgeId: 10 }, { edgeId: 11 }] };
  const ac = { ...ab, toCondition: "C" };
  const bc = { ...ac, fromCondition: "B" };
  function summary(...ranges) {
    model.evaluation.stress.conditionRanges = ranges;
    return buildSnapshot(model, meta).verification.ranges;
  }
  assert.deepEqual(summary(ab, ac, bc), { expected: 3, verified: 3, missing: 0, invalid: 0, gaps: [] });
  assert.deepEqual(summary(ab, ab, bc), { expected: 3, verified: 1, missing: 1, invalid: 0,
    gaps: [{ from: 0, to: 1, reason: "duplicate" }] });
  for (const edges of [[], [{ edgeId: 10 }], [{ edgeId: 10 }, { edgeId: 10 }], [{ edgeId: 10 }, { edgeId: 100 }]])
    assert.equal(summary({ ...ab, edges }).gaps[0].reason, "incomplete run data");
  for (const verified of [false, undefined, "true"])
    assert.equal(summary({ ...ab, verified }).gaps[0].reason, "unverified");
  const pressure = { ...ab, edges: [{ edgeId: 10, pressureChange: { fromPa: 0, toPa: 123456 } }, { edgeId: 11 }] };
  const bad = summary(pressure, { ...ac, toCondition: "unexpected-id" }, { ...bc, toCondition: "A" });
  assert.equal(bad.invalid, 2);
  assert.equal(bad.missing, 2);
  assert.equal(bad.gaps[0].reason, "pressure change");
  assert.doesNotMatch(embedJson(buildSnapshot(model, meta)), /unexpected-id|123456/);
});

test("embedded JSON and the page shell cannot break out of their elements", () => {
  const snap = buildSnapshot(bundle(), meta);
  const json = embedJson({ a: "</script><!-- \u2028 & >" });
  assert.doesNotMatch(json, /<|>|&|\u2028/);
  assert.deepEqual(JSON.parse(json), { a: "</script><!-- \u2028 & >" });
  const html = offlinePackageHtml(snap, "var s='</script><!--';\n//# sourceMappingURL=viewer.js.map\n");
  assert.equal(html.match(/<\/script>/g).length, 2, "only the two closing tags of the shell");
  assert.match(html, /<title>Offline review · Line &lt;A&gt;<\/title>/);
  assert.doesNotMatch(html, /sourceMappingURL/);
  assert.match(html, /default-src 'none'/);
  const data = JSON.parse(html.match(/<script id="review-data" type="application\/json">([\s\S]*?)<\/script>/)[1]);
  assert.equal(data.nodes[0].name, "</script><b>x");
  const payload = embedJson(snap);
  const checksum = createHash("sha256").update(payload).digest("hex");
  assert.ok(html.includes(`<meta name="review-data-sha256" content="${checksum}">`));
  assert.equal(data.revision.fingerprint, FP, "the network fingerprint is independent of the package checksum");
});

test("the JS SHA-256 matches Node for the fingerprint fallback", () => {
  for (const text of ["", "abc", "ñ€ 💧", "x".repeat(10000)])
    assert.equal(sha256Hex(new TextEncoder().encode(text)), createHash("sha256").update(text).digest("hex"));
});

function model(fp = FP) {
  const net = bundle().network;
  return { fingerprint: fp, nodes: net.nodes, edges: net.edges, conditions: net.conditions };
}
function sample() {
  const m = model();
  const camera = { eye: [10, -10, 8], target: [2.5, 0, 0] };
  const base = { created: "2026-12-19T00:00:00Z", author: "R", condition: "OPE1", camera, isolated: false };
  return commentFile("Line <A>", { fingerprint: FP, label: "Open model" }, [
    { ...base, id: "c1", text: "Check shoe <b>", anchor: anchorOf(m, { kind: "node", id: 2 }) },
    { ...base, id: "c2", text: "Run", anchor: anchorOf(m, { kind: "edge", id: 10 }), isolated: true },
  ], "2026-12-19T01:00:00Z");
}

test("comments round trip through JSON and are located only in the same revision and item", () => {
  const file = parseCommentFile(JSON.stringify(sample()));
  assert.equal(file.comments[0].text, "Check shoe <b>");
  const ok = checkComments(file, model());
  assert.ok(ok.sameRevision && ok.comments.every(c => c.located && c.caseFound));

  const other = checkComments(file, model("b".repeat(64)));
  assert.equal(other.sameRevision, false);
  assert.ok(other.comments.every(c => !c.located && /Different revision/.test(c.reason)));

  // Same fingerprint claimed but the item changed: never reattach.
  const moved = model();
  moved.nodes = moved.nodes.map(n => n.id === 2 ? { ...n, position: [5, 0, 0.001] } : n);
  assert.match(checkComments(file, moved).comments[0].reason, /different name or position/);
  const renamed = model();
  renamed.nodes = renamed.nodes.map(n => n.id === 2 ? { ...n, name: "SHOE-2" } : n);
  assert.equal(checkComments(file, renamed).comments[0].located, false);
  const rewired = model();
  rewired.edges = rewired.edges.map(e => e.id === 10 ? { ...e, to: 3 } : e);
  assert.match(checkComments(file, rewired).comments[1].reason, /different name or end nodes/);
  const gone = model();
  gone.nodes = gone.nodes.filter(n => n.id !== 2);
  assert.match(checkComments(file, gone).comments[0].reason, /not in this model/);
  const noCase = model();
  noCase.conditions = [{ id: "OPE2" }];
  const c = checkComments(file, noCase).comments[0];
  assert.equal(c.located, true);
  assert.equal(c.caseFound, false);
  assert.match(c.reason, /Case OPE1 is not in this model/);
});

test("malformed comment files are rejected whole", () => {
  const bad = mutate => { const f = sample(); mutate(f); return () => parseCommentFile(JSON.stringify(f)); };
  assert.throws(() => parseCommentFile("not json"), /not JSON/);
  assert.throws(() => parseCommentFile("{}"), /Not a Stabileo Piping review comment file/);
  assert.throws(bad(f => { f.formatVersion = 2; }), /Unsupported/);
  assert.throws(bad(f => { f.revision.fingerprint = "xyz"; }), /fingerprint/);
  assert.throws(bad(f => { f.comments[0].anchor.kind = "pump"; }), /no item/);
  assert.throws(bad(f => { delete f.comments[0].anchor.position; }), /no node position/);
  assert.throws(bad(f => { f.comments[1].anchor.to = "2"; }), /no run ends/);
  assert.throws(bad(f => { f.comments[0].camera.eye = [0, 0, NaN]; }), /no view/);
  assert.throws(bad(f => { f.comments[0].camera.zoom = 0; }), /invalid camera/);
  assert.throws(bad(f => { f.comments[0].camera.eye = f.comments[0].camera.target; }), /invalid camera/);
  assert.throws(bad(f => { f.comments[1].id = f.comments[0].id; }), /repeated comment/);
  assert.throws(bad(f => { f.comments[0].text = 7; }), /must be text/);
  assert.throws(bad(f => { f.comments[0].text = "x".repeat(4001); }), /too long/);
});
