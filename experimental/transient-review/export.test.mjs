// Run from web/ against a fresh build. The CSV consumer uses only Python's standard library.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { download, open, save } from "../../web/tests/workbench.mjs";

const checker = fileURLToPath(new URL("./check_loads.py", import.meta.url));

test("external consumer keeps the revision, stress and modal checks separate", async t => {
  const dir = await mkdtemp(join(tmpdir(), "transient-check-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const page = await open(t);
  const check = async (...reports) => {
    const names = await Promise.all(reports.map(async (csv, i) => {
      const name = join(dir, i + ".csv");
      await writeFile(name, csv);
      return name;
    }));
    const result = spawnSync("python3", ["-B", checker, ...names], { encoding: "utf8" });
    assert.ifError(result.error);
    return result;
  };
  async function read(...files) {
    const r = await check(...files);
    assert.equal(r.status, 1, r.stderr || r.stdout);
    return JSON.parse(r.stdout);
  }
  const network = (await save(page)).network;
  // A deliberately awkward condition exercises CSV quoting and formula protection.
  network.conditions[0].id = '=case,"1"';
  network.name = "CSV run trace";
  await page.setInputFiles("#file-upload", { name: "run.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ network })) });
  await page.locator("#network-title").filter({ hasText:network.name }).waitFor({ state:"attached" });
  await page.locator("#btn-open-surge").evaluate(b => b.click());
  await page.selectOption("#surge-event", "valve:11");
  await page.check("#surge-history");
  await page.click("#surge-add-device");
  const device = page.locator(".surge-device");
  await device.locator("select").selectOption("13");
  await device.locator("input").nth(3).fill("10000");
  const out = page.locator(".surge-results");
  async function solve(modes, reaches) {
    for (const [key,v] of Object.entries({duration:0.2,tc:0.05,dlf:0,modes,reaches,probes:"10,11"}))
      await page.fill("#surge-"+key, String(v));
    await page.click(".surge-form button[type=submit]");
    await out.locator(".surge-trace").waitFor({ state:"attached" });
  }
  const get = name => download(page, () => out.getByRole("button",{name:"Export "+name+" CSV"}).click());
  await solve(8,16);
  const reactions = await get("reaction differences");
  const devices = await get("damper loads");
  const timeline = await get("timeline");
  const linked = await read(reactions, devices);
  assert.equal(linked.condition_id, "'"+network.conditions[0].id);
  assert.equal(linked.event, "valveClosure");
  assert.equal(linked.event_edge_id, 11);
  assert.equal(linked.comparisons.supports, "review");
  assert.ok(timeline.includes(linked.run_id + "," + linked.network_sha256));
  assert.ok((await out.locator(".surge-trace").innerText()).includes(linked.run_id.slice(0,12)));
  const lines = reactions.trim().split("\r\n");
  const bad = lines[1].split(",");
  bad[12] = "999999";
  for (const csv of [lines.slice(0,-1).join("\r\n"), [lines[0],lines[2],...lines.slice(2)].join("\r\n"),
      reactions.replace(lines[1],bad.join(",")), reactions.replace("stress_verified","absent"),
      reactions.replace("load_mode_check","absent"), reactions.replace(linked.run_id,"0".repeat(32))]) {
    const r = await check(csv);
    assert.equal(r.status, 2, r.stdout);
  }
  await solve(20,1);
  const coarse = await get("damper loads");
  const report = await read(coarse);
  assert.equal(report.network_sha256,linked.network_sha256);
  assert.notEqual(report.run_id,linked.run_id);
  assert.equal(report.stress_verified,false);
  assert.match(report.stress_issues,/coarseTimeStep/);
  assert.equal(report.over_limit,true);
  assert.equal((await check(reactions,coarse)).status,2);
  await solve(1,16);
  const single = await read(await get("damper loads"));
  assert.equal(single.comparisons.dampers,"notCompared");

  network.nodes.find(n => n.id === 17).position[0] = 420;
  network.name = "CSV mesh limit";
  await page.setInputFiles("#file-upload", { name: "mesh.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ network })) });
  await page.locator("#network-title").filter({hasText:network.name}).waitFor({state:"attached"});
  await page.locator("#btn-open-surge").evaluate(b => b.click());
  await page.selectOption("#surge-event", "valve:11");
  await page.check("#surge-history");
  await solve(2,4);
  const capped = await read(await get("reaction differences"));
  assert.notEqual(capped.network_sha256,linked.network_sha256);
  assert.equal(capped.stress_verified,false);
  assert.match(capped.stress_issues,/spanMeshLimit/);
});
