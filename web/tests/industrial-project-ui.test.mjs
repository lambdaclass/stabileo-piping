import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { download, open, save } from "./workbench.mjs";
const output = process.env.PLANT_SHOTS;
async function artifact(name, content) {
  if (output) await writeFile(join(output, name), content);
}
async function capture(p, name, selector) {
  if (!output) return;
  await p.mouse.move(6, 5);
  for (const toast of await p.locator("#toast-stack .toast").all())
    await toast.click({ timeout: 350 }).catch(() => {});
  await p.waitForTimeout(450);
  await (selector ? p.locator(selector) : p).screenshot({ path: join(output, name + ".png") });
}
const ready = (p) => p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
async function load(t) {
  const p = await open(t);
  p.setDefaultTimeout(14000);
  await p.setViewportSize({ width: 1480, height: 960 });
  const { network } = JSON.parse(await readFile("../docs/examples/cooling-water-p101.json", "utf8"));
  for (const e of network.edges) {
    if (e.id === 18) continue;
    const suction = e.id <= 7;
    e.lineSpec = {
      number: suction ? "CW-101" : "CW-102",
      service: "Cooling water " + (suction ? "suction" : "discharge"),
      pipingClass: "CS-150",
    };
  }
  await p.setInputFiles("#file-upload", {
    name: "lines.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ network })),
  });
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.includes("HX-201"));
  await ready(p);
  await p.click('[data-workspace="model"]');
  return p;
}
test("P-101 equipment and project rules survive history and reopen without changing calculated loads", async (t) => {
  const p = await load(t);
  const original = await save(p);
  await p.click("#btn-plant-equipment");
  const dialog = p.locator("#plant-equipment");
  await dialog.locator("[type=submit]").click();
  await dialog.locator("[type=submit]").click();
  await capture(p, "01-equipment", "#plant-equipment");
  await dialog.locator("[data-apply]").click();
  await ready(p);
  const installed = await save(p);
  assert.deepEqual(
    installed.network.plantEquipment.map((e) => e.tag),
    ["V-101", "HX-201"],
  );
  await p.click('[data-layout="drawing"]');
  await p.click('[data-preset="plant"]');
  await capture(p, "02-layout");
  await p.click("#btn-plant-equipment");
  const nozzles = await download(p, () => dialog.locator("[data-export]").click());
  assert.match(nozzles, /HX-201/);

  await dialog.locator("[data-close]").click();
  await p.click("#btn-undo");
  await ready(p);
  assert.deepEqual((await save(p)).network, original.network);
  await p.click("#btn-redo");
  await ready(p);
  assert.deepEqual((await save(p)).network, installed.network);
  await p.click("#btn-piping-classes");
  const classes = p.locator("#piping-classes");
  const click = (name) => classes.getByRole("button", { name, exact: true }).click();
  const fill = (key, value) => classes.getByLabel(key, { exact: true }).fill(value);
  await click("Define CS-150");
  await fill("Class revision", "DEMO");
  await fill("Rule source", "P-101 example only · pipe schedule");
  await click("Add size row");
  await fill("Size 1 DN from", "150");
  await fill("Size 1 DN to", "150");
  await fill("Size 1 schedules", "40");
  await fill("Size 1 material", "ASTM A106 Gr. B");
  await fill("Minimum bend radius", "1.5");
  await fill("Limit source", "Illustrative project limits only");
  await fill("Minimum temperature", "0");
  await click("Add limit row");
  await fill("Limit 1 temperature", "60");
  await fill("Limit 1 pressure", "5");
  await capture(p, "03-rules", "#piping-classes");
  await click("Apply rules");
  await ready(p);
  const both = await save(p);
  assert.equal(both.network.pipingClasses[0].name, "CS-150");
  assert.deepEqual(both.network.plantEquipment, installed.network.plantEquipment);
  assert.deepEqual(both.evaluation.hydraulics.edges, original.evaluation.hydraulics.edges);
  assert.equal(both.evaluation.stress.maxSeRatio, original.evaluation.stress.maxSeRatio);
  await p.reload();
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.includes("HX-201"));
  await ready(p);
  assert.deepEqual((await save(p)).network, both.network);
  await p.click('[data-workspace="model"]');
  await p.click("#btn-piping-classes");
  await click("Line check");
  await capture(p, "04-check", "#piping-classes");
  const csv = await download(p, () => click("Export results CSV"));
  assert.match(csv, /CW-102/);
  await artifact("class-check.csv", csv);
  await artifact("station.json", JSON.stringify({ network: both.network }, null, 2) + "\n");
  assert.equal(csv.split("\n").filter((r) => r.startsWith("CW-102,") && r.includes(",Deviation,")).length, 11);
  await click("Cancel");
  assert.deepEqual(
    both.network,
    JSON.parse(await readFile("../docs/examples/cooling-water-review.json", "utf8")).network,
  );
  await p.click("#btn-plant-equipment");
  const appliedNozzles = await download(p, () => dialog.locator("[data-export]").click());
  await artifact("nozzles.csv", appliedNozzles);
  await dialog.locator("[data-close]").click();
  await p.click('[data-workspace="deliverables"]');
  await p.click("#btn-line-drawings");
  const draw = p.locator("#line-drawings");
  const exportSheet = () => download(p, () => draw.locator("[data-export]").click());
  const tab = (name) => draw.getByRole("button", { name, exact: true }).click();
  await draw.getByLabel("Drawing line").selectOption({ label: "CW-102" });
  const drawing = await exportSheet();
  assert.match(drawing, /11 deviations/);
  assert.match(drawing, /HX-201/);
  const digest = drawing.match(/MODEL +([a-f0-9]{64})/)[1];
  assert.ok(csv.includes(digest));
  assert.ok(appliedNozzles.includes(digest));
  await artifact("CW-102.svg", drawing);
  await capture(p, "07-connected", "#line-drawings");
  await tab("Joints");
  const joints = await exportSheet();
  assert.match(joints, /HX-201/);
  assert.match(joints, /P-101/);
  await artifact("CW-102-joints.csv", joints);
  await tab("Materials");
  await artifact("CW-102-materials.csv", await exportSheet());
  await draw.getByLabel("Spool break nodes").fill("N13");
  await tab("Spool list");
  await artifact("CW-102-spools.csv", await exportSheet());
  await tab("Drawing");
  for (const id of ["SP-01", "SP-02"]) {
    await draw.getByLabel("Spool scope").selectOption(id);
    await artifact("CW-102-" + id + ".svg", await exportSheet());
  }
  await capture(p, "08-split", "#line-drawings");
  p.once("dialog", (dialog) => dialog.accept());
  await draw.getByLabel("Drawing line").selectOption({ label: "CW-101" });
  const suction = await exportSheet();
  assert.match(suction, /V-101/);
  assert.match(suction, /0 deviations/);
  await artifact("CW-101.svg", suction);
  await tab("Materials");
  await artifact("CW-101-materials.csv", await exportSheet());
  await tab("Joints");
  await artifact("CW-101-joints.csv", await exportSheet());
});

test("Discharge drawing, spool sheets, stock and joint lists share the selected scope", async (t) => {
  const p = await load(t);
  await p.click('[data-workspace="deliverables"]');
  await p.click("#btn-line-drawings");
  const d = p.locator("#line-drawings");
  const click = (name) => d.getByRole("button", { name, exact: true }).click();
  const exportNow = () => download(p, () => d.locator("[data-export]").click());
  await d.getByLabel("Drawing line").selectOption({ label: "CW-102" });
  const svg = await exportNow();
  assert.match(svg, /21.550 m pipe/);
  assert.match(svg, /N20 → N8/);
  assert.doesNotMatch(svg, /CW-101/);
  await capture(p, "05-discharge", "#line-drawings");
  await click("Reverse view");
  assert.notEqual(await exportNow(), svg);
  await click("Reverse view");
  const splits = d.getByLabel("Spool break nodes");
  await splits.fill("N999");
  assert.ok(await d.locator("[data-export]").isDisabled());
  assert.equal(await d.locator("svg").count(), 0);
  await splits.fill("N13");
  await click("Spool list");
  const list = await exportNow();
  const headers = list.split("\r\n")[0].split(",");
  assert.equal(new Set(headers).size, headers.length);
  assert.match(list, /SP-01/);
  assert.match(list, /SP-02/);
  await click("Drawing");
  const lengths = [];
  for (const id of ["SP-01", "SP-02"]) {
    await d.getByLabel("Spool scope").selectOption(id);
    const sheet = await exportNow();
    assert.ok(sheet.includes(id));
    lengths.push(Number(sheet.match(/([\d.]+) m pipe/)[1]));
    if (id === "SP-01") await capture(p, "06-spool", "#line-drawings");
  }
  assert.ok(Math.abs(lengths[0] + lengths[1] - 21.55) < 1e-9);
  await d.getByLabel("Spool scope").selectOption("");
  await click("Materials");
  const stock = await exportNow();
  assert.match(stock, /21\.55/);
  assert.doesNotMatch(stock, /CW-101/);
  await click("Joints");
  const joints = await exportNow();
  assert.match(joints, /E18/);
  assert.doesNotMatch(joints, /^N13,/m);
  assert.match(joints, /,N13,,[a-f0-9]{64},/);
  await click("Drawing");
  p.once("dialog", (dialog) => dialog.accept());
  await d.getByLabel("Drawing line").selectOption({ label: "All runs" });
  assert.equal(await splits.inputValue(), "");
  await click("Next sheet");
  assert.match(await exportNow(), /SHEET +2 \/ 2/);
});
