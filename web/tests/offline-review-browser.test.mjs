import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { open, download, save } from "./workbench.mjs";
import { embedJson, offlinePackageHtml } from "../src/offline/snapshot.ts";

// OFFLINE_SHOTS=<absolute dir> also writes the example HTML and the screenshots there.
const shots = process.env.OFFLINE_SHOTS;
let exported;
let offlineBrowser;
after(() => offlineBrowser?.close());

/** Export once from the solved example, then reuse the downloaded file. */
async function exportedFile(t) {
  if (exported) return exported;
  const page = await open(t);
  await page.waitForSelector("#btn-export-offline:enabled", { state: "attached" });
  const html = await download(page, () => page.evaluate(() => document.querySelector("#btn-export-offline").click()));
  const dir = await mkdtemp(join(tmpdir(), "offline-review-"));
  const file = join(dir, "review.html");
  await writeFile(file, html);
  if (shots) await writeFile(join(shots, "offline-review-example.html"), html);
  const json = html.match(/<script id="review-data" type="application\/json">([\s\S]*?)<\/script>/)[1];
  exported = { html, file, data: JSON.parse(json) };
  return exported;
}

/** Open the file with the network disabled. Any request other than the file itself fails the test. */
async function openOffline(t, file, ready = "body[data-ready=true]") {
  offlineBrowser ??= await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const context = await offlineBrowser.newContext({ offline: true, viewport: { width: 1600, height: 950 } });
  const requests = [], errors = [];
  await context.route("**/*", route => {
    const url = route.request().url();
    if (url === "file://" + file) return route.continue();
    requests.push(url);
    return route.abort();
  });
  const viewer = await context.newPage();
  viewer.on("pageerror", e => errors.push(e.message));
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, []);
    assert.deepEqual(requests, []);
  });
  await viewer.goto("file://" + file);
  await viewer.waitForSelector(ready);
  return viewer;
}

const find = (viewer, text) => viewer.getByLabel("Find node, run or tag").fill(text);

test("export a solved model as one HTML that opens offline, read-only, with signed support reactions", async t => {
  const { html, file, data } = await exportedFile(t);
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /<script[^>]+src=|<link[^>]+href=|sourceMappingURL/);
  const viewer = await openOffline(t, file);
  assert.match(await viewer.locator(".readonly").innerText(), /Read-only snapshot/);
  assert.match(await viewer.locator(".meta").innerText(), /fingerprint [0-9a-f]{12}/);
  // Only the find box and the comment form accept input; nothing edits the model.
  assert.equal(await viewer.locator("[contenteditable]").count(), 0);
  assert.deepEqual(await viewer.locator("input:not([type=file]), textarea").evaluateAll(els => els.map(e => e.getAttribute("aria-label"))),
    ["Find node, run or tag"]);
  assert.ok(["PASS", "FAIL", "INCOMPLETE"].includes(await viewer.locator(".verdict-value").innerText()));
  assert.match(await viewer.locator(".verdict h2").innerText(), /whole network, all cases/);
  assert.match(await viewer.getByText(/Reactions are shown for this case only/).innerText(), /maximum stress ratio cover all cases/);
  await viewer.waitForTimeout(400);
  if (shots) await viewer.screenshot({ path: join(shots, "01-offline-review-overview.png") });
  await viewer.locator(".support-row", { hasText: "N5" }).first().click();
  assert.match(await viewer.locator(".selection").innerText(), /reaction of the support on the pipe, global axes/);
  const n5 = Object.values(data.reactions)[0].find(r => r.nodeId === 5);
  const values = await viewer.locator(".selection table.reactions td.num").evaluateAll(cells => cells.map(c => Number(c.title)));
  assert.deepEqual(values, [...n5.opeForceKn, ...n5.opeMomentKnm, ...n5.susForceKn, ...n5.susMomentKnm]);
  const cells = await viewer.locator(".selection table.reactions td.num").allInnerTexts();
  assert.equal(cells.length, 12);
  assert.ok(cells.every(c => c === "—" || c === "0" || /^[+−]\d/.test(c)), cells.join(" "));
  await viewer.waitForTimeout(400);
  if (shots) await viewer.screenshot({ path: join(shots, "02-offline-review-support.png") });
});

test("the public pressure example retains the incomplete verdict and identifies the affected ranges offline", async t => {
  const page = await open(t);
  const buffer = await readFile(new URL("../../docs/examples/pressure-contact.json", import.meta.url));
  await page.setInputFiles("#file-upload", { name: "pressure.json", mimeType: "application/json", buffer });
  await page.waitForFunction(name => document.querySelector("#network-title").textContent === name, JSON.parse(buffer).network.name);
  await page.waitForSelector("#btn-export-offline:enabled", { state: "attached" });
  const html = await download(page, () => page.evaluate(() => document.querySelector("#btn-export-offline").click()));
  const file = join(await mkdtemp(join(tmpdir(), "offline-review-")), "pressure.html");
  await writeFile(file, html);
  const viewer = await openOffline(t, file);
  const verdict = await viewer.locator(".verdict").innerText();
  assert.match(verdict, /INCOMPLETE/);
  assert.match(verdict, /1 of 3 verified/);
  assert.match(verdict, /LOW → HIGH · pressure change/);
  assert.match(verdict, /LOW → LIFT · pressure change/);
  assert.match(await viewer.locator(".evidence").innerText(), /Final contact state/);
  await viewer.getByLabel("Operating case").selectOption("LIFT");
  assert.equal(await viewer.locator(".verdict").innerText(), verdict);
  if (shots) await viewer.screenshot({ path: join(shots, "07-offline-pressure.png") });
});

test("a changed, truncated or unchecked offline review cannot display a stale PASS", async t => {
  const page = await open(t);
  const { network } = JSON.parse(await readFile(new URL("../../docs/examples/rack-restraints.json", import.meta.url)));
  await page.setInputFiles("#file-upload", {
    name: "rack.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ network })),
  });
  await page.waitForFunction(name => document.querySelector("#network-title").textContent === name, network.name);
  const html = await download(page, () => page.evaluate(() => document.querySelector("#btn-export-offline").click()));
  const dir = await mkdtemp(join(tmpdir(), "offline-review-"));
  const save = async (name, content) => {
    const file = join(dir, name + ".html");
    await writeFile(file, content);
    return file;
  };
  const intact = await openOffline(t, await save("intact", html));
  assert.equal(await intact.locator(".verdict-value").innerText(), "PASS");
  assert.match(await intact.locator(".ratio").innerText(), /23\.7 %/);
  if (shots) await intact.screenshot({ path: join(shots, "08-offline-review-intact.png") });
  const [block, raw] = html.match(/<script id="review-data" type="application\/json">([\s\S]*?)<\/script>/);
  const checksum = html.match(/<meta name="review-data-sha256" content="[0-9a-f]{64}">/)[0];
  const changed = JSON.parse(raw);
  changed.conditions[0].temperatureC = 350;
  const staleResults = JSON.parse(raw);
  staleResults.verification.maxStressRatio = 0;
  const variants = {
    edited: html.replace(raw, () => embedJson(changed)),
    results: html.replace(raw, () => embedJson(staleResults)),
    truncated: html.replace(raw, () => raw.slice(0, -10)),
    missing: html.replace(block, ""),
    repeated: html.replace(block, () => block + block),
    unchecked: html.replace(checksum, ""),
    duplicate: html.replace(checksum, checksum + checksum),
  };
  for (const [name, content] of Object.entries(variants)) {
    const viewer = await openOffline(t, await save(name, content), '[role="alert"]');
    assert.match(await viewer.getByRole("alert").innerText(), /checksum/);
    assert.doesNotMatch(await viewer.locator("body").innerText(), /PASS/);
    assert.equal(await viewer.locator(".verdict, .reactions, canvas").count(), 0);
    if (shots && name === "edited") await viewer.screenshot({ path: join(shots, "08-offline-review-changed.png") });
  }
  // If the file ends inside the JSON block, even the viewer script is gone.
  const cut = await openOffline(t, await save("cut", html.slice(0, html.indexOf(raw) + 100)), "#review-status");
  assert.match(await cut.locator("body").innerText(), /incomplete/);
  assert.doesNotMatch(await cut.locator("body").innerText(), /PASS/);
});

test("older snapshot with missing convergence withholds stale reactions and keeps SIF review visible", async t => {
  const { html, data } = await exportedFile(t);
  const legacy = structuredClone(data);
  legacy.verification = { hydraulicsConverged: false, maxStressRatio: 0.25, unverifiedSifNodes: [5] };
  legacy.conditions.push({ ...legacy.conditions[0], id: "B" });
  const file = join(await mkdtemp(join(tmpdir(), "offline-review-")), "legacy.html");
  // Repackage older v1 fields with a matching checksum to exercise the
  // compatibility path separately from accidental changes after export.
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  await writeFile(file, offlinePackageHtml(legacy, script));
  const viewer = await openOffline(t, file);
  const evidence = await viewer.locator(".evidence").innerText();
  assert.match(evidence, /Stress solve\s+not reported/);
  assert.match(evidence, /Hydraulic solve\s+did not converge/);
  assert.match(evidence, /Hydraulic balance\s+not reported/);
  assert.match(evidence, /Stress solve certificate\s+not reported/);
  assert.match(await viewer.locator(".verdict").innerText(), /Max stress ratio · unavailable/);
  assert.match(await viewer.locator(".verdict").innerText(), /Operating ranges · verification not reported/);
  await viewer.locator(".sif").getByRole("button", { name: "N5" }).click();
  const selection = viewer.locator(".selection");
  assert.match(await selection.innerText(), /Unverified SIF at N5/);
  assert.match(await selection.innerText(), /Reactions withheld/);
  assert.equal(await selection.locator(".reactions").count(), 0);
  await find(viewer, "E" + data.edges.find(e => e.from === 5 || e.to === 5).id);
  await viewer.getByLabel("Find node, run or tag").press("Enter");
  assert.match(await selection.innerText(), /Unverified SIF at N5/);
});

test("find nodes and runs by N/E id and by tag", async t => {
  const { file, data } = await exportedFile(t);
  const viewer = await openOffline(t, file);
  const results = viewer.locator(".results .result");
  await find(viewer, "n12");
  assert.equal(await results.first().getAttribute("data-item"), "node12");
  await find(viewer, "E3");
  assert.equal(await results.first().getAttribute("data-item"), "edge3");
  await viewer.getByLabel("Find node, run or tag").press("Enter");
  assert.match(await viewer.locator(".selection h2").innerText(), /^E3/);
  // A tag fragment finds every node and run whose name contains it.
  const tag = "rack";
  const expected = [
    ...data.nodes.filter(n => n.name.toLowerCase().includes(tag)).map(n => "node" + n.id),
    ...data.edges.filter(e => e.name.toLowerCase().includes(tag)).map(e => "edge" + e.id),
  ];
  assert.ok(expected.length > 1);
  await find(viewer, "RACK");
  assert.deepEqual(await results.evaluateAll(rows => rows.map(r => r.dataset.item)), expected);
  await find(viewer, "zz-no-such-tag");
  await viewer.getByText("No node, run or tag matches.").waitFor();
});

test("isolate a support with its connected runs and restore everything", async t => {
  const { file, data } = await exportedFile(t);
  const viewer = await openOffline(t, file);
  const viewport = viewer.locator(".viewport");
  assert.equal(await viewer.locator("[data-action=isolate]").isDisabled(), true);
  await find(viewer, "N12");
  await viewer.getByLabel("Find node, run or tag").press("Enter");
  await viewer.locator("[data-action=isolate]").click();
  const runs = data.edges.filter(e => e.from === 12 || e.to === 12);
  const keys = new Set(["node12", ...runs.map(e => "edge" + e.id), ...runs.flatMap(e => ["node" + e.from, "node" + e.to])]);
  assert.deepEqual((await viewport.getAttribute("data-isolated")).split(" ").sort(), [...keys].sort());
  await viewer.waitForTimeout(300);
  const visibleChips = await viewer.locator(".chip:not([hidden])").evaluateAll(c => c.map(x => Number(x.dataset.node)));
  assert.ok(visibleChips.includes(12));
  assert.ok(visibleChips.every(id => keys.has("node" + id)), visibleChips.join(","));
  assert.match(await viewer.locator(".selection").innerText(), /OPE F · kN/);
  if (shots) await viewer.screenshot({ path: join(shots, "03-offline-review-find-isolate.png") });
  await viewer.locator("[data-action=show-all]").click();
  assert.equal(await viewport.getAttribute("data-isolated"), "");
  await viewer.locator("[data-action=isolate]").click();
  await viewer.keyboard.press("Escape");
  assert.equal(await viewport.getAttribute("data-isolated"), "");
});

test("measure the straight distance between two nodes with units and a scope note", async t => {
  const { file, data } = await exportedFile(t);
  const viewer = await openOffline(t, file);
  await viewer.locator("[data-action=measure]").click();
  assert.equal(await viewer.locator("[data-action=measure]").getAttribute("aria-pressed"), "true");
  for (const id of ["N1", "N17"]) {
    await find(viewer, id);
    await viewer.getByLabel("Find node, run or tag").press("Enter");
  }
  const [a, b] = [1, 17].map(id => data.nodes.find(n => n.id === id).position);
  const expected = Math.hypot(...a.map((x, k) => b[k] - x));
  const measured = Number(await viewer.locator(".viewport").getAttribute("data-measure"));
  assert.ok(Math.abs(measured - expected) < 1e-6, measured + " vs " + expected);
  const panel = await viewer.locator(".card.measure").innerText();
  assert.match(panel, new RegExp("Straight distance\\s+" + expected.toFixed(3).replace(".", "\\.") + " m"));
  assert.match(panel, /ΔX · ΔY · ΔZ/);
  assert.match(panel, /Not the length along the pipe route/);
  assert.equal(await viewer.locator(".measure-label").innerText(), expected.toFixed(3) + " m");
  // Selection stays unchanged while measuring.
  assert.match(await viewer.locator(".selection").innerText(), /Click a support/);
  await viewer.locator("[data-action=measure]").click();
  await viewer.waitForTimeout(400);
  if (shots) await viewer.screenshot({ path: join(shots, "04-offline-review-measure.png") });
  await viewer.locator(".card.measure .link").click();
  assert.equal(await viewer.locator(".card.measure").isHidden(), true);
});

test("labels never overlap and bends drawn as corners are declared", async t => {
  const { file, data } = await exportedFile(t);
  const viewer = await openOffline(t, file);
  for (const view of ["Iso", "Top", "Front", "Side"]) {
    await viewer.getByRole("button", { name: view, exact: true }).click();
    await viewer.waitForTimeout(250);
    const rects = await viewer.locator(".chip:not([hidden])").evaluateAll(c => c.map(x => {
      const r = x.getBoundingClientRect();
      return [r.left, r.top, r.right, r.bottom];
    }));
    assert.ok(rects.length > 0, view);
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
      const [p, q] = [rects[i], rects[j]];
      const overlap = p[0] < q[2] && q[0] < p[2] && p[1] < q[3] && q[1] < p[3];
      assert.ok(!overlap, view + ": " + JSON.stringify([p, q]));
    }
  }
  const bends = data.edges.filter(e => e.bendRadiusM !== null);
  assert.ok(bends.length > 0);
  assert.match(await viewer.locator(".bend-note").innerText(), new RegExp(bends.length + " bends? drawn as sharp corners"));
  await find(viewer, "E" + bends[0].id);
  await viewer.getByLabel("Find node, run or tag").press("Enter");
  assert.match(await viewer.locator(".selection .note").innerText(),
    new RegExp("Declared bend radius " + (bends[0].bendRadiusM * 1000).toFixed(0) + " mm at N" + bends[0].to + "\\. Drawn as a sharp corner here\\. This snapshot does not record whether the analysis used this radius"));
});

async function comment(viewer, item, text, author = "", isolate = false) {
  await find(viewer, item);
  await viewer.getByLabel("Find node, run or tag").press("Enter");
  if (isolate) await viewer.locator("[data-action=isolate]").click();
  if (author) await viewer.getByLabel("Reviewer name").fill(author);
  await viewer.getByLabel("Comment", { exact: true }).fill(text);
  await viewer.locator("[data-action=add-comment]").click();
}

async function exportComments(viewer) {
  const [file] = await Promise.all([viewer.waitForEvent("download"), viewer.locator("[data-action=export-comments]").click()]);
  return JSON.parse(await (await import("node:fs/promises")).readFile(await file.path(), "utf8"));
}

let roundTrip;

test("reviewer comments export with item, case and view, and reopen to restore them offline", async t => {
  const { file, data } = await exportedFile(t);
  const viewer = await openOffline(t, file);
  assert.match(await viewer.locator(".comments").innerText(), /Select a node or run to comment/);
  await comment(viewer, "N12", "<img src=x onerror=alert(1)> Guide load reverses?", "Reviewer A");
  await viewer.getByRole("button", { name: "Top", exact: true }).click();
  await viewer.waitForTimeout(200);
  await comment(viewer, "E3", "Check DN on this run");
  await comment(viewer, "N5", "Anchor at pump discharge, view isolated", "", true);
  assert.match(await viewer.getByRole("status").last().innerText(), /Not exported yet/);
  const saved = await exportComments(viewer);
  assert.equal(saved.format, "stabileo-piping-review-comments");
  assert.equal(saved.revision.fingerprint, data.revision.fingerprint);
  assert.deepEqual(saved.comments.map(c => [c.anchor.kind, c.anchor.id, c.condition, c.isolated]),
    [["node", 12, data.conditions[0].id, false], ["edge", 3, data.conditions[0].id, false], ["node", 5, data.conditions[0].id, true]]);
  assert.equal(saved.comments[0].author, "Reviewer A");
  assert.deepEqual(saved.comments[0].anchor.position, data.nodes.find(n => n.id === 12).position);
  assert.notDeepEqual(saved.comments[0].camera, saved.comments[1].camera);
  roundTrip = saved;

  // A fresh copy of the same file restores item, case, isolation and camera from the JSON.
  const author = await openOffline(t, file);
  await author.getByLabel("Open comment file").setInputFiles({
    name: "comments.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(saved)),
  });
  await author.getByText("Loaded 3 comments.").waitFor();
  assert.equal(await author.locator(".comment-list img").count(), 0);
  assert.match(await author.locator(".comment-list li").first().innerText(), /<img src=x onerror=alert\(1\)> Guide load reverses\?/);
  for (const [k, c] of saved.comments.entries()) {
    await author.locator(".comment-list li").nth(k).locator("[data-action=show-comment]").click();
    assert.equal(await author.locator(".viewport").getAttribute("data-restored"), c.id);
    const pose = JSON.parse(await author.locator(".viewport").getAttribute("data-camera"));
    for (const key of ["eye", "target"]) pose[key].forEach((x, i) => assert.ok(Math.abs(x - c.camera[key][i]) < 1e-6, key));
    assert.match(await author.locator(".selection h2").innerText(), new RegExp("^" + (c.anchor.kind === "node" ? "N" : "E") + c.anchor.id + "\\b"));
    assert.equal(await author.getByLabel("Operating case").inputValue(), c.condition);
    assert.equal(!!(await author.locator(".viewport").getAttribute("data-isolated")), c.isolated);
  }
  await author.locator(".comment-list li").first().locator("[data-action=show-comment]").click();
  await author.locator(".comments").scrollIntoViewIfNeeded();
  await author.waitForTimeout(400);
  if (shots) {
    await author.screenshot({ path: join(shots, "05-offline-review-comments.png") });
    await writeFile(join(shots, "review-comments-example.json"), JSON.stringify(saved, null, 2));
  }
});

test("comments from another revision or with a moved item are not attached", async t => {
  const { file } = await exportedFile(t);
  assert.ok(roundTrip, "needs the previous test");
  const viewer = await openOffline(t, file);
  const other = structuredClone(roundTrip);
  other.revision.fingerprint = "0".repeat(64);
  await viewer.getByLabel("Open comment file").setInputFiles({ name: "o.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(other)) });
  await viewer.getByText(/Not loaded: these comments belong to revision 000000000000/).waitFor();
  assert.equal(await viewer.locator(".comment-list li").count(), 0);
  const moved = structuredClone(roundTrip);
  moved.comments[0].anchor.position[2] += 0.5;
  await viewer.getByLabel("Open comment file").setInputFiles({ name: "m.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(moved)) });
  await viewer.getByText(/Loaded 2 comments\. Skipped 1: N12 has a different name or position\./).waitFor();
  await viewer.getByLabel("Open comment file").setInputFiles({ name: "x.json", mimeType: "application/json", buffer: Buffer.from("{\"format\":\"other\"}") });
  await viewer.getByText("Not a Stabileo Piping review comment file.").waitFor();
});

test("the author opens the reviewer's comments in the workbench and restores item and camera only in the same revision", async t => {
  assert.ok(roundTrip, "needs the first comment test");
  const page = await open(t);
  await page.waitForSelector("#btn-export-offline:enabled", { state: "attached" });
  const upload = data => page.locator("#review-comments-file").setInputFiles({
    name: "comments.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data)),
  });
  await upload(roundTrip);
  const panel = page.locator(".review-comments");
  await page.locator(".review-comments[data-revision=match]").waitFor();
  assert.match(await panel.getByRole("status").innerText(), /3 comments for this revision/);
  assert.match(await panel.getByRole("status").innerText(), /workbench load case is not changed/);
  assert.equal(await panel.locator("img").count(), 0);
  await panel.locator("li").first().getByRole("button", { name: "Show in 3D" }).click();
  await page.waitForTimeout(600);
  assert.equal(await page.inputValue("#quick-select"), "node:12");
  assert.equal(await page.locator(".review-comments").getAttribute("data-restored"), roundTrip.comments[0].id);
  const pose = JSON.parse(await page.locator(".review-comments").getAttribute("data-camera"));
  const want = roundTrip.comments[0].camera;
  for (const key of ["eye", "target"]) pose[key === "eye" ? "eye" : "target"].forEach((x, i) => assert.ok(Math.abs(x - want[key][i]) < 1e-6, key + " " + pose[key]));
  if (shots) {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.locator(".review-comments li").first().getByRole("button", { name: "Show in 3D" }).click();
    await page.waitForTimeout(700);
    await page.screenshot({ path: join(shots, "06-workbench-review-comments.png") });
  }

  // After an edit the fingerprint differs: comments are listed but never located.
  await page.evaluate(() => {
    const input = document.querySelector("#op-temp");
    input.value = "95";
    input.dispatchEvent(new Event("input"));
  });
  await page.waitForSelector("#btn-undo:enabled");
  await upload(roundTrip);
  await page.locator(".review-comments[data-revision=mismatch]").waitFor();
  assert.match(await page.locator(".review-comments").getByRole("status").innerText(), /belong to revision .* The open model is/);
  assert.equal(await page.locator(".review-comments").getByRole("button", { name: "Show in 3D" }).count(), 0);
  assert.equal(await page.locator(".review-comments .review-comment-reason").count(), 3);
});

test("ignored bend evidence follows a public model through live results, offline review and correction", async t => {
  const page = await open(t);
  await page.setViewportSize({width:1536,height:1000});
  const {network} = JSON.parse(await readFile(new URL("../../docs/examples/rotation-bend.json",import.meta.url),"utf8"));
  const load = async name => {
    network.name=name;
    await page.setInputFiles("#file-upload",{name:"rotation.json",mimeType:"application/json",
      buffer:Buffer.from(JSON.stringify({network}))});
    await page.waitForFunction(title=>document.querySelector("#network-title").textContent===title,name);
    await page.waitForSelector("#btn-export-md:enabled",{state:"attached"});
    return save(page);
  };
  const held = await load("Public bend with terminal radius");
  assert.equal(held.evaluation.designVerdict,"incomplete");
  assert.deepEqual(held.evaluation.stress.ignoredBendNodes,[3]);
  assert.match(held.report,/Design Check:\*\* INCOMPLETE/);
  assert.match(await page.textContent("#stress-verdict"),/INCOMPLETE/);
  await page.click("#tab-button-results");
  assert.match(await page.locator('#stress-table [data-select-edge="2"]').first().innerText(),/Ignored bend.*N3/i);
  const csv = await download(page,()=>page.evaluate(()=>document.querySelector("#btn-report-csv-all").click()));
  assert.match(csv,/INCOMPLETE/);
  assert.match(csv,/Ignored bend/i);
  const html = await download(page,()=>page.evaluate(()=>document.querySelector("#btn-export-offline").click()));
  const dir = await mkdtemp(join(tmpdir(),"bend-review-"));
  const file = join(dir,"bend.html");
  t.after(() => rm(dir,{recursive:true,force:true}));
  await writeFile(file,html);
  const viewer = await openOffline(t,file);
  assert.equal(await viewer.locator(".verdict-value").innerText(),"INCOMPLETE");
  await viewer.locator(".ignored-bend button").filter({hasText:"N3"}).click();
  await viewer.getByText(/Ignored bend radius at N3/).first().waitFor();
  if (shots) {
    await page.screenshot({path:join(shots,"corner-live.png")});
    await viewer.screenshot({path:join(shots,"corner-offline.png")});
  }
  delete network.edges.find(e=>e.id===2).kind.bend_radius_m;
  const fixed=await load("Public bend without terminal radius");
  assert.equal(fixed.evaluation.designVerdict,"pass");
  assert.equal(fixed.evaluation.stress.maxRatio,held.evaluation.stress.maxRatio);
  assert.match(fixed.report,/Design Check:\*\* PASS/);
  assert.ok(!fixed.evaluation.stress.ignoredBendNodes?.length);
});

test("pump dock retains the computed limits but withholds approval after a remote bend was ignored", async t => {
  const page = await open(t);
  const {network} = await save(page);
  network.name = "Public line with N2 resting";
  network.nodes.find(n => n.id === 2).support = {kind:"rest",friction:0};
  network.conditions[0].temperatureC = network.installTemperatureC;
  for (const n of network.nodes) if (n.id >= 13) n.position[0] -= n.id === 17 ? 4 : 2;
  await page.setInputFiles("#file-upload",{name:"cold.json",mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({network}))});
  await page.waitForFunction(name=>document.querySelector("#network-title").textContent===name,network.name);
  await page.waitForSelector("#btn-export-md:enabled",{state:"attached"});
  const {evaluation} = await save(page);
  assert.deepEqual(evaluation.stress.ignoredBendNodes,[2]);
  assert.ok(evaluation.stress.pumpChecks.length && evaluation.stress.pumpChecks.every(p => p.passed));
  await page.click('[data-workspace="results"]');
  await page.click('[data-result-grid="pumps"]');
  const panel = page.locator("#pump-result-grid");
  await panel.getByText(/All load cases/).click();
  assert.match(await panel.innerText(),/INCOMPLETE/);
  assert.match(await panel.innerText(),/ignored bend radii at N2/);
  assert.doesNotMatch(await panel.innerText(),/\bPASS\b/i);
});
