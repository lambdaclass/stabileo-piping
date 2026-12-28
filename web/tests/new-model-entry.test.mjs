import { test } from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";

async function line(t) {
  const p = await open(t);
  p.setDefaultTimeout(18000);
  await p.setViewportSize({ width: 1480, height: 1070 });
  await p.click("#btn-new");
  const form = p.locator("#nm-form");
  const legs = form.locator("#nm-legs tr");
  const axis = (i, name) => legs.nth(i).locator("[data-axis=" + name + "]");
  const create = form.locator("button[type=submit]");
  const error = form.locator("#nm-error");
  const end = form.locator("#nm-endpoint");
  return { p, form, legs, axis, create, error, end };
}

test("New line keeps an invalid start or offset visible and requires explicit insulation", async t => {
  const { p, form, legs, axis, create, error, end } = await line(t);
  for (const id of ["name", "x0", "temp", "ins", "flow"]) {
    await form.locator("#nm-" + id).press("Enter");
    assert.ok(await form.isVisible());
  }
  await p.fill("#nm-x0", "");
  await p.click("#nm-sketch");
  assert.match(await error.innerText(), /start coordinates/);
  await create.click();
  assert.match(await error.innerText(), /start coordinates/);
  assert.doesNotMatch(await end.innerText(), /End N/);
  await p.fill("#nm-x0", "-1,5");
  for (const value of ["", "-0.02", "1e-500", "1,234.0"]) {
    await p.fill("#nm-ins", value);
    await create.click();
    assert.match(await error.innerText(), /insulation/);
  }
  await p.fill("#nm-ins", "0");
  const y = axis(2, "y");
  await y.fill("1e-500");
  await y.press("Enter");
  assert.equal(await legs.count(), 3);
  assert.equal(await y.getAttribute("aria-invalid"), "true");
  assert.ok(await y.evaluate(el => el === document.activeElement));
  await create.click();
  assert.match(await error.innerText(), /Leg 3/);
  await y.fill("0");
  await y.press("Enter");
  assert.equal(await legs.count(), 3);
  assert.match(await error.innerText(), /50 mm/);
  await p.click("#nm-cancel");
});

test("New line From and To match saved points with signed comma offsets and an explicit rest", async t => {
  const { p, form, legs, axis, create, end } = await line(t);
  await p.fill("#nm-name","Transfer line");
  await p.fill("#nm-x0","-1,5");
  await p.fill("#nm-z0","1,25");
  await p.fill("#nm-ins","2,5");
  await p.fill("#nm-flow","20,25");
  await p.fill("#nm-temp","61,5");
  const x = axis(0,"x");
  await x.fill("3,75");
  await x.press("Enter");
  await p.keyboard.type("4,25");
  await axis(1,"z").fill("0");
  await axis(2,"y").fill("-2,5");
  const rest = legs.first().locator("[data-rest]");
  const auto = p.locator("#nm-place-supports");
  for (const wanted of [true,false,true]) {
    await auto.setChecked(wanted);
    await rest.check();
    assert.ok(await auto.isDisabled());
    assert.ok(!await auto.isChecked());
    await rest.uncheck();
    assert.equal(await auto.isChecked(), wanted);
  }
  await rest.check();
  await p.check("#nm-losses");
  await p.uncheck("#nm-elbows");
  assert.ok(!await p.isChecked("#nm-losses"));
  await p.check("#nm-elbows");
  assert.ok(await p.isChecked("#nm-losses"));
  await axis(2,"y").press("Enter");
  const y = axis(3, "y");
  assert.ok(await y.evaluate(el => el === document.activeElement && el.selectionEnd === el.value.length));
  await axis(3,"z").fill("2,25");
  assert.equal(await end.innerText(),"End N5 · X 6.5 · Y -2.5 · Z 3.5 m");
  const visible = await legs.evaluateAll(rows => rows.map(row => [row.cells[0].textContent, row.cells[1].textContent]));
  assert.deepEqual(visible,[["N1","N2"],["N2","N3"],["N3","N4"],["N4","N5"]]);
  if (process.env.LINE_SHOTS) {
    await p.mouse.move(0,0);
    await form.locator(".nm-section").last().screenshot({path:process.env.LINE_SHOTS+"/elements.png"});
    await form.screenshot({path:process.env.LINE_SHOTS+"/form.png"});
  }
  await create.focus();
  await p.keyboard.press("Enter");
  await p.waitForFunction(() => /Transfer line/.test(document.querySelector("#network-title").textContent));
  const net = (await save(p)).network;
  assert.deepEqual(net.nodes.map(n => n.position), [[-1.5,0,1.25],[2.25,0,1.25],[6.5,0,1.25],[6.5,-2.5,1.25],[6.5,-2.5,3.5]]);
  assert.deepEqual(net.edges.map(e => ["N"+e.from,"N"+e.to]), visible);
  assert.equal(net.edges[0].kind.insulation_thickness_m,0.0025);
  assert.equal(net.nodes[1].support.kind,"rest");
  assert.equal(net.nodes[4].hydraulic.demand_m3_s,20.25/3600);
});

test("The leg table keeps its endpoints and offset controls accessible on smaller displays", async t => {
  const {p, form, legs, axis} = await line(t);
  await p.click("#nm-cancel");
  await p.click("#toggle-theme");
  await p.click("#btn-new");
  for (const [width,height] of [[430,840],[760,850],[800,650],[1366,768],[1500,1060]]) {
    await p.setViewportSize({width,height});
    await axis(0,"x").press("Enter");
    assert.ok(await axis(1,"x").evaluate(el => document.activeElement === el));
    assert.equal(await legs.count(),3);
    assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth+1), "overflow at "+width);
    assert.ok(await form.locator(".nm-legs-table").isVisible());
  }
  if (process.env.LINE_SHOTS) {
    await form.locator(".nm-section").last().screenshot({path:process.env.LINE_SHOTS+"/dark.png"});
  }
  await p.click("#nm-cancel");
});
