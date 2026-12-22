import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { open, save, download } from "./workbench.mjs";
const button = (d, name) => d.getByRole("button", { name, exact: true });
const ready = (p) => p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
const shots = process.env.STATION_SHOTS;
async function capture(p, name, area = p) {
  if (!shots) return;
  for (const toast of await p.locator("#toast-stack .toast").all())
    await toast.click({ timeout: 500 }).catch(() => {});
  await p.mouse.move(2, 2);
  await p.waitForTimeout(500);
  await area.screenshot({ path: join(shots, name + ".png") });
}
async function load(t) {
  const p = await open(t);
  p.setDefaultTimeout(18000);
  await p.setViewportSize({ width: 1540, height: 960 });
  await p.click("#example-summary");
  await p.click("[data-example=industrial-station]");
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.includes("HX-201"));
  await ready(p);
  return p;
}
test("Twin pumps and HX-201 share one shell with two distinct nozzle load histories", async (t) => {
  const p = await load(t);
  if (shots) {
    await p.click("#structure-panel summary");
    await p.click("#display-menu summary");
    for (const key of ["nodeNumbers", "obstacles", "posts", "equipmentTags"])
      await p.uncheck("[data-display=" + key + "]");
    await p.click("[data-finish=cad]");
    await p.click("#display-menu summary");
    await capture(p, "01-hx");
  }
  const saved = await save(p);
  assert.equal(saved.network.plantEquipment.length, 2);
  assert.equal(saved.network.pipingClasses[0].componentDatasheets.length, 9);
  assert.equal(saved.evaluation.hydraulics.converged, true);
  assert.equal(saved.evaluation.stress.converged, true);
  const flow = (id) => saved.evaluation.hydraulics.edges.find((edge) => edge.edgeId === id).flowM3S;
  for (const id of [4, 6]) assert.ok(Math.abs(flow(id) - 0.022) < 1e-10);
  for (const id of [17, 46]) assert.ok(Math.abs(flow(id) - 0.044) < 1e-10);
  assert.deepEqual(saved.evaluation.violations, []);
  assert.equal(await p.locator("#structure-count").textContent(), "118");
  await p.click("#btn-plant-equipment");
  const e = p.locator("#plant-equipment");
  await capture(p, "02-nozzles", e);
  assert.equal(await e.locator("[data-add-nozzle]").count(), 2);
  await e.locator("[data-loads]").click();
  await capture(p, "03-loads", e);
  const csv = await download(p, () => e.locator("[data-load-export]").click());
  if (shots) writeFileSync(join(shots, "HX-201-loads.csv"), csv);
  for (const key of ["HX-201,IN,N17,E17,HW-102,", "HX-201,OUT,N46,E46,HW-103,"])
    assert.equal(csv.split("\n").filter((row) => row.startsWith(key)).length, 4);
  await e.locator("[data-close]").click();
  await p.click("#btn-piping-classes");
  const d = p.locator("#piping-classes");
  await button(d, "Line check").click();
  await d.getByLabel("Filter runs").fill("E11");
  await capture(p, "04-valve", d);
  const row = d.locator('tr[data-run="11"]');
  assert.equal(await row.getAttribute("data-component-status"), "within");
  assert.equal(await row.getAttribute("data-component-design-status"), "deviation");
});
test("Return line records carry into the SVG, CSV and printable package and survive undo and reload", async (t) => {
  const p = await load(t);
  const d = p.locator("#line-drawings");
  const line = async (number) => {
    await p.click('[data-workspace="deliverables"]');
    await p.click("#btn-line-drawings");
    await d.getByLabel("Drawing line").selectOption({ label: number });
  };
  const take = async (name, action) => {
    const text = await download(p, action);
    if (shots) writeFileSync(join(shots, name), text);
    return text;
  };
  await line("HW-101");
  await take("HW-101.html", () => d.locator("[data-package]").click());
  await d.getByLabel("Drawing line").selectOption({ label: "HW-102" });
  const discharge = await take("HW-102.html", () => d.locator("[data-package]").click());
  for (const label of ["CONTROL_VALVE", "15.5 bar(g)", "Valve and flange records", "HX-201 / IN", "Deviation"])
    assert.ok(discharge.includes(label), label);
  await d.getByLabel("Drawing line").selectOption({ label: "HW-103" });
  await capture(p, "05-split", d);
  assert.equal(await d.getByLabel("Spool break nodes").inputValue(), "N61, N62");
  const svg = await take("HW-103.svg", () => d.locator("[data-export]").click());
  for (const id of ["W-01", "W-02", "W-03"]) assert.ok(svg.includes('data-weld="' + id + '"'));
  const sha = svg.match(/MODEL +([a-f0-9]{64})/)[1];
  const pack = await take("HW-103.html", () => d.locator("[data-package]").click());
  for (const word of [sha, "HX-201 / OUT", "W-03", "SP-03", "Fittings ·", "Weld register"])
    assert.ok(pack.includes(word), word);
  for (const tab of ["Fittings", "Welds"]) {
    await button(d, tab).click();
    await capture(p, "06-" + tab, d);
    const csv = await take("HW-103-" + tab + ".csv", () => d.locator("[data-export]").click());
    assert.ok(csv.includes(sha));
    if (tab === "Fittings") {
      assert.equal(csv.match(/,1,modelled,/g)?.length, 5);
      assert.equal(csv.match(/,,hydraulic only,/g)?.length, 5);
    } else assert.equal(csv.trim().split("\n").length, 4);
  }
  await d.getByLabel("Weld entry").selectOption("W-03");
  await d.getByLabel("Weld location").selectOption("field");
  await button(d, "Set weld").click();
  assert.ok(await d.locator("[data-package]").isDisabled());
  await d.locator("[data-apply]").click();
  await ready(p);
  const check = async (place) => assert.equal((await save(p)).network.linePlans[0].welds[2].place, place);
  await check("field");
  await p.click("#btn-undo");
  await ready(p);
  await check("shop");
  await p.click("#btn-redo");
  await ready(p);
  await check("field");
  await p.reload();
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.includes("HX-201"));
  await ready(p);
  await check("field");
  await line("HW-103");
  assert.ok(await d.locator("[data-package]").isEnabled());
});
test("Reconnecting an exchanger nozzle and replacing a valve record keep the hydraulic solution", async (t) => {
  const p = await load(t);
  const base = await save(p);
  const e = p.locator("#plant-equipment");
  await p.click("#btn-plant-equipment");
  await button(e, "Remove").last().click();
  await button(e, "Add nozzle").click();
  assert.equal(await e.locator("select[name=terminal]").inputValue(), "46");
  await e.locator("[name=nozzle]").fill("N2");
  await e.locator("[name=projection]").fill("500");
  assert.ok(await button(e, "Add to register").isDisabled());
  await e.locator("[name=projection]").fill("400");
  await button(e, "Add to register").click();
  await button(e, "Edit").first().click();
  await e.locator("[name=tag]").fill("HX-202");
  await button(e, "Update row").click();
  await e.locator("[data-apply]").click();
  await ready(p);
  const edited = await save(p);
  assert.deepEqual(
    edited.network.plantEquipment.map((n) => [n.tag, n.nozzle, n.limits]),
    [
      ["HX-202", "IN", undefined],
      ["HX-202", "N2", undefined],
    ],
  );
  assert.deepEqual(edited.evaluation.hydraulics.edges, base.evaluation.hydraulics.edges);
  await p.click("#btn-undo");
  await ready(p);
  assert.deepEqual((await save(p)).network.plantEquipment, base.network.plantEquipment);
  await p.click("#btn-piping-classes");
  const d = p.locator("#piping-classes");
  await button(d, "Class rules").click();
  await d.getByLabel("Datasheet E11 source", { exact: true }).fill("Demo alternate valve · Rev 2");
  await d.getByLabel("Datasheet E11 row 1 pressure", { exact: true }).fill("17");
  await button(d, "Apply rules").click();
  await ready(p);
  await p.click("#btn-piping-classes");
  await button(d, "Line check").click();
  await d.getByLabel("Filter runs").fill("E11");
  const row = d.locator('tr[data-run="11"]');
  assert.equal(await row.getAttribute("data-component-design-status"), "within");
  assert.equal(await row.getAttribute("data-status"), "missing");
  const csv = await download(p, () => button(d, "Export results CSV").click());
  assert.match(csv, /Demo alternate valve · Rev 2/);
  await capture(p, "07-replacement", d);
});

async function importStation(p, project, name) {
  await p.setInputFiles("#file-upload", {
    name,
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(project)),
  });
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.includes("HX-201"));
  await ready(p);
}

test("A renamed return exposes its unmatched weld register and blocks incomplete packages", async (t) => {
  const p = await open(t);
  const project = JSON.parse(readFileSync("../docs/examples/industrial-station.json", "utf8"));
  for (const edge of project.network.edges) if (edge.lineSpec?.number === "HW-103") edge.lineSpec.number = "HW-203";
  await importStation(p, project, "renamed.json");
  const d = p.locator("#line-drawings");
  const show = async () => {
    await p.click('[data-workspace="deliverables"]');
    await p.click("#btn-line-drawings");
    await d.getByLabel("Drawing line").selectOption({ label: "HW-203" });
  };
  await show();
  assert.ok(await d.locator("[data-package]").isDisabled());
  assert.ok(await d.locator("[data-export]").isDisabled());
  assert.match(await d.innerText(), /HW-103/);
  await d.locator(".ld-unmatched summary").click();
  assert.match(await d.innerText(), /W-01.*N61/);
  await button(d, "Restore on HW-203").click();
  await ready(p);
  const [plan] = (await save(p)).network.linePlans;
  assert.equal(plan.line, "HW-203");
  assert.deepEqual(plan.welds, project.network.linePlans[0].welds);
  await show();
  assert.equal(await d.getByLabel("Spool break nodes").inputValue(), "N61, N62");
  assert.ok(await d.locator("[data-package]").isEnabled());
});

test("Imported component gaps survive class checks, CSV and line-package export", async (t) => {
  const p = await open(t);
  const project = JSON.parse(readFileSync("../docs/examples/industrial-station.json", "utf8"));
  const records = project.network.pipingClasses[0].componentDatasheets;
  records.find((s) => s.identity.run === 19).ratingClass = "";
  records.find((s) => s.identity.run === 27).identity.run = 999;
  project.network.stressData.corrosionAllowanceM = 0;
  await importStation(p, project, "changed.json");
  const d = p.locator("#piping-classes");
  await p.click("#btn-piping-classes");
  await button(d, "Line check").click();
  const valve = d.locator('tr[data-run="19"]');
  assert.equal(await valve.getAttribute("data-design-status"), "missing");
  assert.equal(await valve.getAttribute("data-component-design-status"), "missing");
  const flange = d.locator('tr[data-run="21"]');
  assert.equal(await flange.getAttribute("data-status"), "deviation");
  assert.match(await flange.innerText(), /corrosion allowance 0 mm/);
  const csv = await download(p, () => button(d, "Export results CSV").click());
  assert.match(csv, /E999,LINK-B,Unmatched datasheet/);
  assert.match(csv, /Datasheet: rating class not recorded/);
  await button(d, "Cancel").click();
  await p.click('[data-workspace="deliverables"]');
  await p.click("#btn-line-drawings");
  const drawing = p.locator("#line-drawings");
  await drawing.getByLabel("Drawing line").selectOption({ label: "HW-101" });
  const html = await download(p, () => drawing.locator("[data-package]").click());
  for (const issue of ["E999", "Datasheet: rating class not recorded", "corrosion allowance 0 mm"])
    assert.ok(html.includes(issue), issue);
});

test("Repair misplaced return welds without losing the rest of the imported plan", async (t) => {
  const p = await open(t);
  const project = JSON.parse(readFileSync("../docs/examples/industrial-station.json", "utf8"));
  const [plan] = project.network.linePlans;
  const original = structuredClone(plan);
  plan.welds[0].node = 9999;
  plan.welds[1].node = 9998;
  await importStation(p, project, "misplaced.json");
  await p.click('[data-workspace="deliverables"]');
  await p.click("#btn-line-drawings");
  const d = p.locator("#line-drawings");
  await d.getByLabel("Drawing line").selectOption({ label: "HW-103" });
  assert.match(await d.innerText(), /W-01.*N9999/);
  await button(d, "Welds").click();
  for (const { id, node } of original.welds.slice(0, 2)) {
    assert.ok(await d.locator("[data-package]").isDisabled());
    assert.ok(await d.locator("[data-apply]").isDisabled());
    assert.ok(await d.locator("[data-export]").isDisabled());
    assert.equal(await d.getByLabel("Weld entry").inputValue(), id);
    await d.getByLabel("Weld node").selectOption(String(node));
    await button(d, "Set weld").click();
  }
  assert.ok(await d.locator("[data-package]").isDisabled());
  assert.ok(await d.locator("[data-export]").isEnabled());
  await d.locator("[data-apply]").click();
  await ready(p);
  assert.deepEqual((await save(p)).network.linePlans, [original]);
});

test("Shared weld nodes reject duplicate marks and name the other line before applying a new mark", async (t) => {
  const p = await open(t);
  const project = JSON.parse(readFileSync("../docs/examples/industrial-station.json", "utf8"));
  project.network.linePlans[0].welds[2].node = 1;
  await importStation(p, project, "shared.json");
  await p.click('[data-workspace="deliverables"]');
  await p.click("#btn-line-drawings");
  const d = p.locator("#line-drawings");
  await d.getByLabel("Drawing line").selectOption({ label: "HW-101" });
  await button(d, "Welds").click();
  await d.locator("[name=weld-id]").fill("w-03");
  await d.getByLabel("Weld node").selectOption("1");
  await d.getByLabel("Weld location").selectOption("shop");
  await d.locator("[name=weld-detail]").fill("Inlet weld");
  await d.locator("[name=weld-source]").fill("Demo");
  await button(d, "Set weld").click();
  assert.match(await d.innerText(), /already recorded on HW-103/);
  assert.ok(await d.locator("[data-export]").isDisabled());
  await d.locator("[name=weld-id]").fill("IN-01");
  await button(d, "Set weld").click();
  assert.match(await d.innerText(), /Check for duplicate welds.*HW-103 \/ W-03/);
  assert.ok(await d.locator("[data-apply]").isEnabled());
});
