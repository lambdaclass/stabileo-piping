import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { open, save } from "./workbench.mjs";

const straight = [
  ["X", 7.5],
  ["Z", 3.5],
  ["Y", 4],
  ["X", 6],
  ["Z", -2.5],
  ["X", 3],
];
const offset = [
  ["X", 0.6],
  ["Y", 1.5],
  ["X", 0.5],
  ["X", 0.5],
  ["Y", -1.5],
  ["X", 1.4],
  ["X", 3.6],
  ["X", 0.9],
  ["Z", 3.5],
  ["Y", 0.6],
  ["Y", 3.4],
  ["X", 1.2],
  ["X", 3.6],
  ["X", 1.2],
  ["Z", -2.5],
  ["X", 1.5],
  ["X", 1.5],
];
for (const revised of [false, true])
  test("Install P-101 from scratch · " + (revised ? "supported offset" : "straight suction"), async (t) => {
    const legs = revised ? offset : straight;
    const target = revised ? 7 : 1;
    const page = await open(t);
    await page.setViewportSize({ width: 1536, height: 980 });
    const capture = async (name) => {
      if (!process.env.STUDY_SHOTS) return;
      if (name === "water-run" || name === "water-installed")
        await page.waitForSelector("#toast-stack .toast", { state: "detached" });
      await page.mouse.move(100, 100);
      await page.waitForTimeout(500);
      await page.screenshot({
        path: join(process.env.STUDY_SHOTS, (revised ? "offset-" : "") + name + ".png"),
      });
    };
    const name = "Cooling water · P-101 to HX-201";
    await page.click("#btn-new");
    const form = page.locator("#nm-form");
    for (const [id, value] of Object.entries({
      name,
      flow: 72,
      press: 3,
      temp: 32,
      z0: 1.1,
      ins: 0,
      corrosion: 1,
    }))
      await form.locator("#nm-" + id).fill(String(value));
    await form.locator("#nm-dn").selectOption("150");
    await form.locator("#nm-sketch").click();
    const d = page.locator("#draw-pipe");
    for (const [axis, length] of legs) {
      await d.locator('[data-axis="' + axis + '"]').click();
      await d.locator("[name=distance]").fill(String(length));
      await d.locator("[name=distance]").press("Enter");
    }
    await d.locator("[name=stations]").uncheck();
    await capture("water-sketch");
    await d.locator(".dp-apply").click();
    await form.locator("#nm-losses").check();
    if (revised) {
      for (const i of [3, 6, 7, 10, 12, 13, 16])
        await form.getByLabel("Rest after leg " + i, { exact: true }).check();
      assert.ok(await form.locator("#nm-place-supports").isDisabled());
      await capture("water-rests");
    } else await form.locator("#nm-place-supports").uncheck();
    await form.locator("button[type=submit]").click();
    await page.waitForFunction((name) => document.querySelector("#network-title").textContent === name, name);
    const ready = () => page.waitForSelector("#btn-export-md:enabled", { state: "attached" });
    await ready();
    const original = (await save(page)).network;
    assert.equal(original.edges.length, legs.length);
    await page.click("#tab-button-line");
    await page.selectOption("#quick-select", "edge:" + target);
    await page.locator("#ed-e-at").fill(revised ? "1.5" : "3");
    await capture("water-run");
    await page.click("#btn-ed-pump");
    const dialog = page.locator("#pump-install");
    const field = (n) => dialog.locator("[name=" + n + "]");
    assert.equal(Number(await field("flow").inputValue()), 72);
    for (const [k, v] of Object.entries({ tag: "P-101", span: 900, head: 28, shutoff: 34, required: 2.8 }))
      await field(k).fill(String(v));
    await field("restraint").selectOption("anchor");
    await field("shaft").selectOption("left");
    const check = dialog.getByText("Check pump", { exact: true });
    const preview = async () => {
      await check.click();
      await dialog.getByText("Insert & solve", { exact: true }).waitFor();
      return dialog.locator("[role=status]").innerText();
    };
    if (revised) {
      // At X = 5.5 m the network is feasible only with Annex F approval.
      await field("centre").fill("2.5");
      const conditional = await preview();
      assert.match(conditional, /Network REVIEW/);
      assert.match(conditional, /Annex F requires purchaser approval/);
      assert.match(conditional, /Table 5 193\.63 %/);
      await capture("water-approval");
      await field("centre").fill("1.5");
      await field("shaft").selectOption("inferred");
      const inferred = await preview();
      assert.match(inferred, /Network REVIEW/);
      assert.match(inferred, /inferred shaft/i);
      assert.doesNotMatch(inferred, /purchaser approval/);
      await capture("water-inferred");
      await field("shaft").selectOption("left");
    }
    await preview();
    await capture("water-pump-duty");
    const decision = await dialog.locator("[role=status]").innerText();
    console.log(decision);
    assert.match(decision, revised ? /Network PASS/ : /Network FAIL/);
    assert.match(decision, /72.00 m³\/h/);
    assert.doesNotMatch(decision, /purchaser approval|inferred shaft/i);
    assert.match(decision, revised ? /Discharge FY.*1\.237/ : /Suction FY.*-106\.456/);
    await field("head").fill("29");
    assert.equal(await dialog.locator("[role=status]").innerText(), "");
    await field("head").fill("28");
    await check.click();
    await dialog.getByText("Insert & solve").click();
    await ready();
    const result = await save(page);
    const { network } = result;
    const file = revised ? "cooling-water-p101.json" : "cooling-water-straight.json";
    const example = JSON.parse(
      await readFile(new URL("../../docs/examples/" + file, import.meta.url), "utf8"),
    );
    assert.deepEqual(network, example.network);
    const pump = network.edges.find((e) => e.kind.kind === "pump");
    assert.equal(pump.name, "P-101");
    assert.equal(network.edges.length, legs.length + 2);
    assert.equal(network.nodes.length, legs.length + 3);
    assert.equal(pump.kind.curve.designFlowM3S, 0.02);
    assert.equal(
      network.edges.find((e) => e.id === legs.length + 2).kind.bend_radius_m,
      original.edges[target - 1].kind.bend_radius_m,
    );
    assert.equal(network.edges.flatMap((e) => e.hydraulicData?.fittings ?? []).length, revised ? 9 : 5);
    assert.equal(network.nodes.filter((n) => n.support.kind === "rest").length, revised ? 7 : 0);
    await capture("water-installed");
    if (process.env.STUDY_SHOTS)
      await writeFile(
        join(process.env.STUDY_SHOTS, revised ? "offset-water.json" : "water.json"),
        JSON.stringify({ network }, null, 2),
      );
    await page.click('[data-workspace="results"]');
    await page.click('[data-result-grid="pumps"]');
    await page.waitForSelector("#pump-result-grid table");
    await capture("water-nozzles");
    await page.click("#btn-undo");
    await page.waitForSelector("#btn-redo:enabled", { state: "attached" });
    await ready();
    assert.deepEqual((await save(page)).network, original);
  });
