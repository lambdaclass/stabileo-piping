// Runs the static receiver probe once (about 40 s: it builds Stabileo's engine
// offline in a temporary directory). Skipped when ../stabileo, the Rust
// toolchain or the offline crates are missing.
//
//   node --test experimental/structure-exchange/static-receiver.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { runProbe, Unavailable } from "./static-receiver.mjs";

let report, reason;
try { report = await runProbe(); } catch (e) { if (!(e instanceof Unavailable)) throw e; reason = e.message; }
const probe = (name, body) => test(name, { skip: reason ? "probe unavailable: " + reason : false }, body);

probe("Piping writes both record types on the intended targets", () => {
  const { observed, records, fixture } = report;
  assert.ok(observed.exportAttachedAsIntended);
  assert.deepEqual(fixture.targets, { node: 4, member: 4, eccentric: 3 });
  assert.ok(records.nodal3d > 0 && records.pointOnElement3d > 0);
  assert.deepEqual(records.cases, ["Do", "De", "Dt", "Af", "Ff"]);
  assert.ok(observed.referenceCasesNotExported && observed.onlyZeroRowsOmitted);
});

probe("each record equals the sheet's wrench about the origin, offset couple included", () => {
  const { observed, checks } = report;
  assert.ok(observed.recordsMatchSheetAboutOrigin, "max error " + checks.maxRecordError);
  // The control has power: without the couple of the offset the same check fails.
  assert.ok(checks.maxOffsetCouple > 1e-3 && checks.maxErrorWithoutOffsetCouple > 1e-3);
});

probe("the real engine balances every case in all six components", () => {
  const { observed, checks } = report;
  assert.ok(observed.engineSolvedEveryCase);
  for (const c of checks.equilibrium) {
    assert.equal(c.residual.length, 6);
    assert.ok(c.maxResidual < checks.toleranceAbs, c.sheetCase + " residual " + c.maxResidual);
  }
  assert.ok(observed.tamperedLoadIsDetected, "a 1 kN change must show: " + checks.tamperedResidual);
});

probe("receiver limits still stand as documented", () => {
  const { observed, checks, notExecuted } = report;
  assert.match(checks.rawMemberLoadError, /Unsupported point load field/);
  for (const name of ["codeParserKeepsAnyLoadType", "nodal3dMapsToEngineNodal", "memberPointBranchExists",
    "memberPointReadsGlobalFrame", "memberPointMomentNeedsCut", "engineRejectsMemberPointMoment",
    "nodalFieldsFitDeclaredTable", "memberFieldsFitDeclaredTable"]) assert.ok(observed[name], name);
  assert.equal(notExecuted.length, 4);
  assert.deepEqual(report.changed, []);
});
