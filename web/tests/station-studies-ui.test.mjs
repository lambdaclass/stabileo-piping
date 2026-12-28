import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { open, download } from "./workbench.mjs";

async function dialog(t) {
  const p = await open(t);
  p.setDefaultTimeout(20000);
  await p.setViewportSize({ width: 1480, height: 1080 });
  await p.click("#example-summary");
  await p.click("[data-example=industrial-station-seats]");
  await p.waitForFunction(() => document.querySelector("#structure-count").textContent === "130");
  if (!(await p.isVisible("#station-studies"))) await p.click("#structure-panel summary");
  await p.click("#station-studies");
  const d = p.locator("#hx-studies");
  await d.waitFor();
  return { p, d };
}
const cases = [
  [
    "Moving cycles",
    "52-moving",
    (r) => {
      assert.equal(r.steps.length, 33);
      assert.equal(r.coupling.flexibleSeats, 20);
      assert.equal(r.checks.length, 9);
      assert.ok(r.checks.every((c) => c.passed));
      assert.ok(r.summary.hotSeatEffect.differenceKn > 0);
    },
  ],
  [
    "Thermal cycles",
    "48-cycles",
    (r) => {
      assert.equal(r.steps.length, 33);
      assert.equal(r.memory.firstReturn[0].node, 31);
      assert.ok(r.events.length > 0);
    },
  ],
  [
    "Wind & inertia",
    "49-lateral",
    (r) => {
      assert.equal(r.cases.length, 8);
      assert.equal(r.unsolved.length, 0);
      assert.equal(r.cases.filter((c) => c.reseated.includes(48)).length, 6);
    },
  ],
  [
    "Seismic spectrum",
    "50-seismic",
    (r) => {
      assert.equal(r.modal.modes.length, 130);
      assert.deepEqual(r.modal.targetAxes, ["X", "Y"]);
      assert.equal(r.modal.adequate.Z, false);
      assert.ok(Array.isArray(r.modal.modalDiagnostics.solver));
      for (const c of r.cases) {
        assert.ok(Array.isArray(c.modalDiagnostics.coarse.solver));
        assert.ok(Array.isArray(c.modalDiagnostics.fine.solver));
      }
      assert.ok(Math.abs(r.cases[0].baseShearKn.amplitude - 6.531) < 0.002);
    },
  ],
  [
    "Support stiffness",
    "51-bases",
    (r) => {
      assert.equal(r.cases.length, 4);
      assert.equal(r.evidence.synthetic, true);
      assert.equal(r.stiffness.applied.pump.translationKnM, r.evidence.stiffness.pump.translationKnM);
      assert.equal(r.extrapolations.length, 0);
    },
  ],
];
for (const [label, name, check] of cases)
  test("Station studies · " + label, async (t) => {
    const { p, d } = await dialog(t);
    await d.getByText(label, { exact: true }).click();
    if (label === "Support stiffness") {
      const sample = await download(p, () => d.locator("[data-template]").click());
      assert.equal(JSON.parse(sample).basis, "synthetic");
      await d
        .locator("[type=file]")
        .setInputFiles({ name: "local.json", mimeType: "application/json", buffer: Buffer.from(sample) });
    }
    await d.locator("[data-run]").click();
    await d.locator("[data-save]:visible,[role=alert]:not(:empty)").first().waitFor({ timeout: 480000 });
    assert.equal(await d.locator("[role=alert]").textContent(), "");
    if (process.env.STATION_SHOTS) {
      await p.mouse.move(2, 2);
      await d.screenshot({ path: join(process.env.STATION_SHOTS, name + ".png") });
    }
    const r = JSON.parse(await download(p, () => d.locator("[data-save]").click()));
    assert.equal(r.status, "hold");
    assert.equal(r.verdict, null);
    assert.ok(r.fixture.proposedFrameSha256);
    check(r);
    if (label === "Seismic spectrum") {
      const text = await d.innerText();
      assert.match(text, /90% mass target applies to X and Y.*Z participation.*reference only/);
      assert.doesNotMatch(text, /Review modal basis|Diagnostics unavailable/);
      for (const axis of ["X", "Y"])
        for (const level of ["coarse", "fine"]) assert.ok(text.includes(axis + " · " + level));
    }
    if (label === "Thermal cycles") {
      await d.getByText("Moving cycles", { exact: true }).click();
      assert.equal(await d.locator("[data-save]").isVisible(), false);
      await d.getByText("Thermal cycles", { exact: true }).click();
      assert.equal(await d.locator("[data-save]").isVisible(), true);
      await d.getByLabel("Cycles", { exact: true }).fill("3");
      assert.equal(await d.locator("[data-save]").isVisible(), false);
      await d.locator("[data-run]").click();
      await d.getByText("Cancel study").click();
      assert.match(await d.locator("output").textContent(), /cancelled/);
    }
  });
test("Invalid stiffness records cannot fall back to the example", async (t) => {
  const { d } = await dialog(t);
  await d.getByText("Support stiffness", { exact: true }).click();
  await d
    .locator("[type=file]")
    .setInputFiles({ name: "invalid.json", mimeType: "application/json", buffer: Buffer.from("{}") });
  await d.locator("[data-run]").click();
  await d.locator("[role=alert]:not(:empty)").waitFor();
  assert.match(await d.locator("[role=alert]").textContent(), /evidence|schema/i);
  assert.equal(await d.locator("[data-save]").isVisible(), false);
});

test("An edited placement invalidates the study before export", async (t) => {
  const { p, d } = await dialog(t);
  await p.locator("#ref-x").evaluate((input) => {
    input.value = "0.15";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await d.locator("[data-run]").click();
  await d.locator("[role=alert]:not(:empty)").waitFor();
  assert.match(await d.locator("[role=alert]").textContent(), /Station changed/);
  assert.equal(await d.locator("[data-save]").isVisible(), false);
});
