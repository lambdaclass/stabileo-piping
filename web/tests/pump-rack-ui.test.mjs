import { writeFile } from "node:fs/promises";
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { open, save, download } from "./workbench.mjs";

test("require rack beams, inspect simultaneous seat loads, apply and undo both rests", async (t) => {
  const page = await open(t);
  page.setDefaultTimeout(90000);
  await page.setViewportSize({ width: 1580, height: 1040 });
  await page.setInputFiles("#file-upload", "../docs/examples/twin-pump-station.json");
  await page.locator('#project-tree [data-edge="28"]').waitFor({ state: "attached" });
  await page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  const original = await save(page);
  await page.click('[data-workspace="model"]');
  await page.setInputFiles("#catalog-file", "../docs/examples/twin-pump-station.catalog.json");
  await page.click("#structure-panel summary");
  await page.setInputFiles("#structure-file", "../docs/examples/pump-rack-low.frame.txt");
  await page.click("#structure-fit");
  await page.click("#display-menu summary");
  for (const key of ["nodeNumbers", "obstacles", "posts", "equipmentTags"])
    await page.uncheck("[data-display=" + key + "]");
  await page.click("[data-finish=cad]");
  await page.click("#display-menu summary");
  await page.click('#project-tree [data-edge="4"]');
  await page.click("#btn-pump-routes");
  const d = page.locator("#pump-routes");
  await d.getByLabel(/E6/).check();
  await d.locator("[name=axis]").selectOption("−X");
  await d.locator("[name=travel]").fill("3000");
  await d.getByLabel("Search suction rests").check();
  await d.locator("[name=restCost]").fill("35");
  await d.getByLabel("Require rack beams").check();
  await d.locator("[name=gap]").fill("100");
  await d.getByText("Compare routes").click();
  await d.getByText(/No routes to compare.*No qualifying beam/).waitFor();
  assert.ok(!(await d.locator("#pr-apply").isVisible()));
  await d.locator("[name=gap]").fill("200");
  await d.getByText("Compare routes").click();
  await d.locator("tbody tr[data-current=true]").waitFor();
  if (process.env.STUDY_SHOTS) {
    await page.waitForTimeout(1000);
    await page.screenshot({ path: join(process.env.STUDY_SHOTS, "pump-rack.png") });
  }
  await d.locator(".pr-span summary").click();
  assert.match(await d.locator(".pr-span").innerText(), /Peak .*1\.181 kN·m/);
  if (process.env.STUDY_SHOTS) {
    await d.locator(".pr-span").scrollIntoViewIfNeeded();
    await d.locator(".pr-bearing").screenshot({ path: join(process.env.STUDY_SHOTS, "beam-section.png") });
  }
  await d.locator(".pr-span > details > summary").click();
  await d.getByRole("button", { name: "Solve portal" }).click();
  assert.match(await d.locator(".pr-portal").innerText(), /0\.730/);
  if (process.env.STUDY_SHOTS) {
    await d.locator(".pr-bearing").evaluate((el) => el.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(process.env.STUDY_SHOTS, "portal-full.png") });
    await d.locator(".pr-bearing").screenshot({ path: join(process.env.STUDY_SHOTS, "portal.png") });
  }
  const read = async () => JSON.parse(await download(page, () => d.locator("#pr-save").click()));
  assert.equal((await read()).bearingStudy.selectedPortals[0].feedback, undefined);
  await d.getByRole("button", { name: "Solve feedback" }).click();
  const feedback = d.locator(".pr-feedback");
  await feedback.locator("table").waitFor({ timeout: 15000 });
  assert.match(await feedback.innerText(), /-1\.066/);
  if (process.env.STUDY_SHOTS) {
    await feedback.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(process.env.STUDY_SHOTS, "feedback-full.png") });
    await feedback.screenshot({ path: join(process.env.STUDY_SHOTS, "feedback.png") });
  }
  const report = await read();
  const selected = report.rows.find((r) => JSON.stringify(r.pattern) === JSON.stringify(report.selected));
  if (process.env.STUDY_SHOTS)
    await writeFile(join(process.env.STUDY_SHOTS, "pump-rack.json"), JSON.stringify(report, null, 2));
  const [proof] = report.bearingStudy.selectedPortals;
  assert.equal(proof.frictionless, false);
  assert.ok(proof.feedback.forceResidualKn < 1e-6);
  assert.ok(proof.feedback.motionResidualM < 1e-9);
  assert.ok(Math.abs(proof.feedback.final.contacts[0].seatM[0] * 1000 - 0.880017) < 1e-6);
  assert.equal(proof.feedback.final.pumpsOpe.length, 2);
  assert.equal(proof.key, "opeForceKn");
  assert.equal(proof.beam.id, 94);
  assert.deepEqual(
    proof.points.map((p) => p.node),
    [40, 41],
  );
  assert.ok(proof.combined.residual.every((v) => Math.abs(v) < 1e-9));
  assert.equal(report.total, 72);
  assert.equal(report.rows.length, 12);
  assert.ok(report.bearingStudy.beams.some((b) => b.id === 94));
  assert.equal(report.rows.length + report.rejected.reduce((count, [, n]) => count + n, 0), report.total);
  assert.deepEqual(selected.rests, report.addedRests);
  assert.equal(selected.rests.length, 2);
  assert.equal(selected.elbows, 8);
  assert.ok(report.rows.every((r) => r.rests.length === 2 && r.rests.every((s) => s.bearing.member === 94)));
  assert.deepEqual(selected.pattern.members, [94, 94]);
  assert.ok(Math.abs(selected.rests[0].bearing.gapM - 0.10585) < 1e-7);
  const beamCase = selected.metrics.beamCases.find((c) => c.key === "opeForceKn");
  assert.equal(beamCase.member, 94);
  assert.deepEqual(proof.simple, beamCase.span);
  assert.ok(
    Math.abs(
      beamCase.span.startKn +
        beamCase.span.endKn +
        selected.metrics.seatLoads.reduce((s, v) => s + v.opeForceKn[2], 0),
    ) < 1e-9,
  );
  const loads = d.locator(".pr-loads");
  assert.match(await loads.innerText(), /M94/);
  assert.match(await loads.innerText(), /-2.002/);
  const basis = d.getByLabel("Simultaneous seat loads");
  await basis.selectOption({ label: "OPE1 · SUS installed" });
  assert.match(await loads.innerText(), /-1.433/);
  assert.equal(await d.locator(".pr-actions").count(), 0);
  assert.equal(await d.locator(".pr-feedback").count(), 0);
  assert.deepEqual((await read()).bearingStudy.selectedPortals, []);
  await basis.selectOption({ label: "OPE1 · OPE · μ=0" });
  assert.match(
    await loads.innerText(),
    new RegExp(selected.frictionless.seatLoads[0].opeForceKn[2].toFixed(3)),
  );
  await d.getByRole("button", { name: "Solve portal" }).click();
  await d.getByRole("button", { name: "Solve feedback" }).click();
  await feedback.locator("table").waitFor({ timeout: 15000 });
  const [repeat] = (await read()).bearingStudy.selectedPortals;
  assert.equal(repeat.feedback.frictionless, true);
  assert.equal(repeat.feedback.final.contacts[0].mu, 0);
  assert.equal(repeat.frictionless, true);
  assert.deepEqual(repeat.points[0].force, selected.frictionless.seatLoads[0].opeForceKn);
  for (const m of [selected.metrics, selected.frictionless]) {
    assert.equal(m.verdict, "pass");
    assert.equal(m.decision, "Table 5");
    assert.ok(m.nozzle < 1);
    assert.ok(m.flows.every((q) => Math.abs(q - 0.022) < 1e-8));
  }
  assert.match(await d.locator(".pr-info").innerText(), /μ = 0 · Table 5/);
  await d.locator("[name=rank]").selectOption("beam");
  const sorted = await read();
  assert.deepEqual(sorted.bearingStudy.selectedPortals, []);
  const winner = sorted.rows.find((r) => JSON.stringify(r.pattern) === JSON.stringify(sorted.selected));
  const worse = (r) => Math.max(r.metrics.beam, r.frictionless.beam);
  const eligible = sorted.rows.filter((r) =>
    [r.metrics, r.frictionless].every(
      (m) => m.verdict === "pass" && !m.dutyNeedsReview && m.decision === "Table 5",
    ),
  );
  assert.ok(eligible.length > 0 && worse(winner) <= Math.min(...eligible.map(worse)) + 1e-8);
  await d.locator("[name=rank]").selectOption("balanced");
  await d.locator(".pr-confirm input").check();
  await d.locator("#pr-apply").click();
  await page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  const after = await save(page);
  assert.equal(after.network.nodes.length, original.network.nodes.length + 10);
  for (const r of selected.rests) {
    const seat = after.network.nodes.find((n) => n.id === r.node);
    assert.equal(seat.support.kind, "rest");
    const reaction = after.evaluation.stress.reactions.find((s) => s.nodeId === seat.id);
    const load = selected.metrics.seatLoads.find((s) => s.node === seat.id);
    for (const key of ["opeForceKn", "susForceKn", "susHeldForceKn"])
      for (const [i, value] of reaction[key].entries()) assert.ok(Math.abs(load[key][i] + value) < 1e-7);
    assert.equal(seat.support.friction, 0.3);
    assert.deepEqual(seat.position, r.position);
  }
  assert.ok(Math.abs(after.evaluation.estimatedCostUsd + 8 * 180 + 2 * 35 - selected.metrics.cost) < 0.01);
  assert.ok(
    Math.abs(
      Math.max(...after.evaluation.stress.pumpChecks.flatMap((p) => p.cases.map((c) => c.table5))) -
        selected.metrics.nozzle,
    ) < 1e-6,
  );
  await page.click("#btn-undo");
  await page.waitForSelector("#btn-redo:enabled");
  assert.deepEqual((await save(page)).network, original.network);
});
