import { test } from "node:test";
import assert from "node:assert/strict";
import { open, download } from "./workbench.mjs";

test("coupled motion follows the 150 mm seat arm through case changes and clears on edit", async t => {
  const page = await open(t);
  await page.setViewportSize({ width: 1440, height: 1040 });
  await page.setInputFiles("#file-upload", "../docs/examples/rack-bays.json");
  await page.waitForFunction(() => document.querySelector("#network-title").textContent.startsWith("Transfer header"));
  await page.click('[data-workspace="deliverables"]');
  await page.selectOption("#report-select", "supportLoads");
  await page.fill("#stabileo-tol", "160");
  await page.press("#stabileo-tol", "Tab");
  await page.setInputFiles("#stabileo-model-file", "../docs/examples/rack-bays.stabileo.txt");
  await page.locator("#stabileo-model-name").filter({ hasText: "rack-bays.stabileo" }).waitFor();
  await page.waitForSelector("#btn-report-stabileo:enabled");
  await page.click("#btn-structure-exchange");
  const box = page.locator("#structure-exchange");
  const arms = box.locator("[data-offsets]");
  const motion = box.locator("section[data-motion]");
  const output = box.locator("[data-coupled-export]");
  await arms.check();
  await box.locator("[data-gravity]").check();
  await box.locator("[data-couple]").click();
  await box.locator('[data-coupled]:visible, [role=alert]:not(:empty)').first().waitFor();
  assert.equal(await box.locator("[role=alert]").innerText(), "");
  const report = JSON.parse(await download(page, () => output.click()));
  assert.equal(report.format, "piping-rack-coupled/1");
  assert.equal(report.selfWeight.densityKgM3, 7850);

  for (const [conditionId, state] of [["HOT", "lifted"], ["COLD", "seated"]]) {
    const caseKey = "ope:" + conditionId;
    await box.locator("[data-all-cases] button").filter({ hasText: caseKey }).click();
    await motion.waitFor({ state: "visible" });
    await motion.locator("[data-motion-node]").selectOption("4");
    const study = report.conditions.find(c => c.conditionId === conditionId);
    const link = study.attachments.find(a => a.pipeNode === 4);
    assert.deepEqual(link.offsetM.slice(0, 2), [0, 0]);
    const dz = link.offsetM[2];
    assert.ok(Math.abs(dz - 0.15) < 1e-12);
    const load = study.cases.find(c => c.caseKey === caseKey);
    const row = load.connections.find(p => p.pipeNode === 4 && p.rackNode === link.rackNode);
    assert.equal(row.state, state);

    // Unrotated rack, linear rigid arm. Recover the seat independently as u + θ × (0,0,dz).
    const [x, y, z, rx, ry] = row.rackMotion;
    const seat = [x + ry * dz, y - rx * dz, z];
    assert.ok(Math.abs(seat[0] - x) > 1e-6, "This seat must distinguish interface and rack motion");
    seat.forEach((v, i) => assert.ok(Math.abs(v - row.seatMotion[i]) < 1e-12));
    const pipe = row.pipeMotion.slice(0, 3);
    const delta = pipe.map((v, i) => v - seat[i]);
    for (const [kind, vector] of Object.entries({ pipe, seat, delta })) {
      const cells = await motion.locator(`[data-vector="${kind}"] td`).allTextContents();
      assert.equal(cells.length, 3);
      cells.forEach((s, i) => {
        assert.match(s.trim(), /^[+-]?\d+\.\d{6}$/);
        assert.ok(Math.abs(Number(s) - vector[i] * 1000) <= 5.001e-7, `${caseKey} ${kind} ${"XYZ"[i]}: ${s}`);
      });
    }
  }

  await arms.uncheck();
  assert.ok(await motion.isHidden());
  assert.ok(await output.isHidden());
});
