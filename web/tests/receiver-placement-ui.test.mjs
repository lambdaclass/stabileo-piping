import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, download } from "./workbench.mjs";

test("mapped midpoints, peaks, sign and safety flags survive browser download and a separate reader", async (t) => {
  const p = await open(t);
  p.setDefaultTimeout(18000);
  await p.setViewportSize({ width: 1220, height: 2200 });
  await p.locator("#btn-open-surge").evaluate((b) => b.click());
  await p.click('button[data-layout="table"]');
  await p.selectOption("#surge-event", "valve:11");
  await p.check("#surge-history");
  for (const [name, v] of Object.entries({
    duration: 0.2,
    tc: 0.05,
    dlf: 0,
    modes: 8,
    reaches: 4,
    points: 100,
    probes: 13,
  }))
    await p.fill("#surge-" + name, String(v));
  for (const id of [5, 7]) await p.selectOption("#surge-support-pick", String(id));
  await p.click(".surge-form button[type=submit]");
  const area = p.locator(".surge-support"),
    clock = area.locator(".receiver-clock");
  await area.getByLabel("Load direction").selectOption("onStructure");
  await clock.locator("summary").click();
  const dir = await mkdtemp(join(tmpdir(), "piping-placement-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = (name) => download(p, () => area.getByRole("button", { name }).click());
  const history = await file("Export support history CSV");
  const run = await file("Save run record");
  await writeFile(join(dir, "history.csv"), history);
  await writeFile(join(dir, "run.json"), run);
  const exportsDir = process.env.PLACEMENT_EXPORTS;
  const keep = async (name, data) => {
    if (exportsDir) await writeFile(join(exportsDir, name), data, { flag: "wx" });
  };
  await keep("history.csv", history);
  await keep("run.json", run);
  const shot = async (name) => {
    if (!process.env.PLACEMENT_SHOTS) return;
    await clock.evaluate((c) => c.scrollIntoView({ block: "center" }));
    await clock.screenshot({ path: join(process.env.PLACEMENT_SHOTS, name + ".png") });
  };
  const toggle = clock.getByRole("checkbox"),
    fields = clock.locator("fieldset input"),
    table = clock.getByRole("table");
  const frame = clock.getByLabel("Receiving node ID");
  const position = clock.getByLabel("Receiver to support X (mm)");
  await clock.getByText("Double count").click();
  await toggle.check();
  assert.ok(await table.isHidden());
  for (const [i, n] of [8, 90, 30, -20, 40].entries()) await fields.nth(i).fill(String(n));
  const capture = async (angle, steps) => {
    const raw = await file("Export placement review JSON");
    const review = JSON.parse(raw);
    assert.equal(review.format, "piping-receiver-placement/v1");
    assert.equal(review.axes, "receiverXYZ");
    assert.equal(review.loadSide, "onStructure");
    assert.equal(review.transferApproved, false);
    assert.equal(review.assumptions.receiverMappingVerified, false);
    assert.equal(review.checks.hydraulicPass, false);
    assert.equal(review.checks.columnSeparation, true);
    assert.equal(review.samples.length, 470);
    assert.deepEqual(review.placement, {
      nodeId: 8,
      rotationZDeg: angle,
      receiverToSupportM: [0.03, -0.02, 0.04],
    });
    assert.equal(review.steps, steps);
    assert.equal(review.trace.run, JSON.parse(run).run_id);
    await writeFile(join(dir, "review.json"), raw);
    const checker = fileURLToPath(
      new URL("../../experimental/transient-review/receiver_placement.py", import.meta.url),
    );
    const check = (support) =>
      spawnSync(
        "python3",
        [
          "-B",
          checker,
          "--history",
          "history.csv",
          "--run",
          "run.json",
          "--review",
          "review.json",
          "--node",
          "8",
          "--support",
          String(support),
          "--angle-deg",
          String(angle),
          "--offset-m",
          "0.03",
          "-0.02",
          "0.04",
          "--steps",
          String(steps),
        ],
        { cwd: dir, encoding: "utf8" },
      );
    const passed = check(5);
    assert.equal(passed.status, 0, passed.stderr + passed.stdout);
    const result = JSON.parse(passed.stdout);
    assert.equal(result.transfer_authorized, false);
    assert.equal(result.review_required, true);
    assert.equal(result.modal_mass_source, "runAndCsv");
    const changed = JSON.parse(run);
    changed.resolved.modalMass.z = changed.resolved.modalMass.z === 1 ? 0 : 1;
    await writeFile(join(dir, "run.json"), JSON.stringify(changed));
    assert.equal(check(5).status, 2, "Mapped history must preserve the original modal mass");
    await writeFile(join(dir, "run.json"), run);
    assert.equal(check(7).status, 2);
    await keep(steps === 940 ? "review.json" : "oblique.json", raw);
    // Change one intermediate, non-peak value and keep the signed source unchanged.
    review.samples[2][4] += 1;
    await writeFile(join(dir, "review.json"), JSON.stringify(review));
    assert.equal(check(5).status, 2);
    return review;
  };
  const first = await capture(90, 940);
  assert.ok(Math.abs(first.metrics[1].source.value - 4.44335) < 1e-5);
  const slider = clock.getByRole("slider");
  const show = async () => {
    const i = Number(await slider.inputValue());
    const values = await clock.locator("dd").allTextContents();
    assert.deepEqual(
      values.map(Number),
      first.samples[i].slice(1).map((v) => Number(v.toPrecision(5))),
    );
    return first.samples[i][0];
  };
  assert.equal(await show(), first.metrics[1].source.timeS);
  await slider.press("Home");
  assert.equal(await show(), first.firstMidpointS);
  await clock.getByRole("button", { name: "Peak |M| at node" }).click();
  assert.equal(await show(), first.metrics[1].source.timeS);
  await shot("placement");
  await clock.getByLabel("Placement rotation (degrees)").fill("27.3");
  await clock.getByLabel("Receiver steps").fill("470");
  const oblique = await capture(27.3, 470);
  assert.ok(oblique.metrics[0].lossPercent > 1);
  assert.equal(await file("Export support history CSV"), history);
  await shot("placement-oblique");
  for (const [field, value] of [
    [position, ""],
    [frame, "8.5"],
    [fields.nth(1), "181"],
  ]) {
    const old = await field.inputValue();
    await field.fill(value);
    assert.ok(await table.isHidden());
    assert.ok(await clock.locator("section").isHidden());
    assert.equal(await clock.locator("dd").count(), 0);
    await field.fill(old);
    assert.ok(await table.isVisible());
  }
  await p.setViewportSize({ width: 1080, height: 960 });
  assert.equal(await clock.evaluate((x) => x.scrollWidth - x.clientWidth), 0);
  await area.getByLabel("Recorded support").selectOption("7");
  assert.equal(await toggle.isChecked(), false);
  assert.equal(JSON.parse(await file("Export time step review JSON")).support.node_id, 7);
  await toggle.check();
  assert.equal(await frame.inputValue(), "");
  assert.equal(await position.inputValue(), "0");
  await frame.fill("99");
  await area.getByLabel("Load direction").selectOption("onPipe");
  assert.ok(await clock.isHidden());
  await area.getByLabel("Load direction").selectOption("onStructure");
  assert.equal(await toggle.isChecked(), false);
  await p.fill("#surge-probes", "13");
  assert.equal(await area.count(), 0);
});
