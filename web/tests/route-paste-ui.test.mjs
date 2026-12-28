import assert from "node:assert/strict";
import { test } from "node:test";
import { open, save } from "./workbench.mjs";

const tsv = "2000\t0\t0\r\n2000\t0\t0\r\n3000,5\t0\t0\r\n0\t0\t2500\r\n0\t1500\t0\r\n";
async function route(t, dark = false) {
  const p = await open(t);
  p.setDefaultTimeout(22000);
  await p.setViewportSize({width:1440,height:1050});
  if (dark) await p.click("#toggle-theme");
  await p.click("#btn-new");
  await p.fill("#nm-name","Transfer loop");
  await p.fill("#nm-z0","1,25");
  await p.fill("#nm-x0","-2");
  await p.fill("#nm-flow","36");
  await p.check("#nm-losses");
  const legs = p.locator("#nm-legs tr");
  await legs.first().locator("[data-axis=x]").fill("4,0");
  await legs.nth(1).locator("[data-axis=z]").fill("0");
  await legs.nth(1).locator("[data-axis=x]").fill("5");
  await legs.first().locator("[data-rest]").check();
  const values = () => p.locator("#nm-legs input").evaluateAll(inputs => inputs.map(i => i.type === "checkbox" ? i.checked : i.value));
  const before = await values();
  const modal = p.locator("#nm-route");
  const apply = modal.locator("#nm-replace");
  const consent = modal.locator("#nm-remove-rests");
  const text = modal.locator("textarea");
  const status = modal.locator("#nm-rest-status");
  const error = modal.locator("#nm-paste-error");
  const paste = async data => {
    const target = legs.nth(1).locator("[data-axis=z]");
    await target.focus();
    await target.evaluate((el, data) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", data);
      const event = new ClipboardEvent("paste",{bubbles:true, cancelable:true, clipboardData});
      el.dispatchEvent(event);
      if (!event.defaultPrevented) throw Error("The offset block reached a single field");
    },data);
    await modal.waitFor();
    assert.deepEqual(await values(),before);
  };
  async function shot(name) {
    if (!process.env.ROUTE_SHOTS) return;
    await p.mouse.move(0,0);
    await modal.screenshot({path:process.env.ROUTE_SHOTS+"/"+name+".png"});
  }
  return { p, legs, before, values, modal, apply, consent, text, status, error, paste, shot };
}

test("Y-up clipboard · convert mm to metres, retain the actual station, undo and solve", async t => {
  const {p,legs,before,values,modal,apply,consent,status,error,paste,shot} = await route(t);
  for (const repeat of [false,true]) {
    await paste(tsv);
    assert.ok(await apply.isDisabled());
    await modal.locator("#nm-units").selectOption("mm");
    assert.ok(await apply.isDisabled());
    await modal.locator("#nm-vertical").selectOption("Y");
    assert.ok(await apply.isDisabled());
    await modal.locator("[data-paste-decimal]").selectOption(".");
    assert.match(await error.innerText(),/Row 3, ΔX/);
    await modal.locator("[data-paste-decimal]").selectOption(",");
    assert.ok(await apply.isEnabled());
    assert.ok(await consent.isHidden());
    assert.match(await status.innerText(), /old N2 → new N3/);
    assert.match(await modal.locator("#nm-arrival").innerText(),/N6 · X 5.0005 · Y -2.5 · Z 2.75 m/);
    if (!repeat) await shot("y-up");
    await apply.click();
    await modal.waitFor({state:"detached"});
    assert.ok(await legs.nth(1).locator("[data-rest]").isChecked());
    assert.ok(!await legs.nth(0).locator("[data-rest]").isChecked());
    assert.equal(await legs.count(),5);
    if (!repeat) {
      await p.click("#nm-undo-route");
      assert.deepEqual(await values(),before);
      assert.ok(await p.isChecked("#nm-losses"));
    }
  }
  if (process.env.ROUTE_SHOTS)
    await p.locator("#nm-form .nm-section").last().screenshot({path:process.env.ROUTE_SHOTS+"/accepted.png"});
  await p.click("#nm-form button[type=submit]");
  await p.waitForFunction(() => /Transfer loop/.test(document.querySelector("#network-title").textContent));
  const net = (await save(p)).network;
  const x = 2 + 3000.5/1000;
  assert.deepEqual(net.nodes.map(n=>n.position), [[-2,0,1.25],[0,0,1.25],[2,0,1.25],[x,0,1.25],[x,-2.5,1.25],[x,-2.5,2.75]]);
  assert.deepEqual(net.nodes.filter(n=>n.support.kind==="rest").map(n=>n.id),[3]);
  assert.equal(net.nodes.at(-1).hydraulic.demand_m3_s,0.01);
  assert.equal(net.edges.filter(e=>e.kind.bend_radius_m).length,2);
  if (process.env.ROUTE_SHOTS) {
    await p.click("#pipe-stress");
    await p.click("#display-menu summary");
    await p.click("[data-finish=paper]");
    await p.click("#display-menu summary");
    await p.setViewportSize({width:430,height:965});
    await p.waitForSelector('#toast-stack:empty',{state:'attached',timeout:16000});
    await p.click('[data-preset="fit"]');
    await p.mouse.move(0,0);
    await p.waitForTimeout(600);
    await p.locator("#viewport-stage").screenshot({path:process.env.ROUTE_SHOTS+"/solved.png"});
  }
});

test("Paste review · changing the block invalidates consent to remove a rest", async t => {
  const {p,legs,before,values,modal,apply,consent,text,status,error,shot} = await route(t,true);
  await p.setViewportSize({width:430,height:880});
  await p.click("#nm-paste");
  await modal.locator("#nm-units").selectOption("m");
  await modal.locator("#nm-vertical").selectOption("Z");
  await modal.locator("[data-paste-decimal]").selectOption(".");
  await text.fill("1\t0\t0\n0\t0\t0.06");
  assert.ok(await apply.isDisabled());
  assert.match(await error.innerText(),/elbow/);
  await text.fill("3\t0\t0\n0\t0\t2");
  assert.ok(await apply.isDisabled());
  assert.match(await status.innerText(),/N2/);
  assert.ok(await modal.evaluate(d=>d.scrollWidth<=d.clientWidth+1));
  await shot("remove");
  await consent.check();
  assert.ok(await apply.isEnabled());
  await text.fill("3\t0\t0\n0\t1\t");
  assert.match(await error.innerText(),/Row 2, ΔZ/);
  assert.ok(await apply.isDisabled());
  assert.ok(!await consent.isChecked());
  await text.fill("3\t0\t0\n0\t1\t0");
  assert.ok(await apply.isDisabled());
  await p.keyboard.press("Escape");
  await modal.waitFor({state:"detached"});
  assert.deepEqual(await values(),before);
  await p.click("#nm-paste");
  await modal.locator("#nm-units").selectOption("m");
  await modal.locator("#nm-vertical").selectOption("Z");
  await modal.locator("[data-paste-decimal]").selectOption(".");
  await text.fill("3\t0\t0\n0\t1\t0");
  await consent.check();
  await apply.click();
  assert.ok(await p.isChecked("#nm-place-supports"));
  assert.equal(await legs.count(),2);
  await p.click("#nm-undo-route");
  assert.deepEqual(await values(),before);
  assert.ok(await p.isDisabled("#nm-place-supports"));
});

test("Replacing manual rests with a sketch · cancel returns to the sketch and undo restores exact input", async t => {
  const {p,before,values,modal,apply,consent} = await route(t);
  await p.click("#nm-sketch");
  const d = p.locator("#draw-pipe");
  await d.locator("[data-axis=X]").click();
  await d.locator("[name=distance]").fill("7");
  await d.locator("[name=distance]").press("Enter");
  await d.locator(".dp-apply").click();
  assert.ok(await apply.isDisabled());
  await modal.locator("#nm-keep").click();
  await modal.waitFor({state:"detached"});
  assert.ok(await d.isVisible());
  assert.deepEqual(await values(),before);
  await d.locator(".dp-apply").click();
  await consent.check();
  await apply.click();
  await d.waitFor({state:"detached"});
  assert.ok(await p.isChecked("#nm-place-supports"));
  await p.click("#nm-undo-route");
  assert.deepEqual(await values(),before);
});

test("A single cell stays local. Old N3 and new N3 are distinct and holding Enter cannot undo replacement",async t => {
  const {p,legs,apply,modal,status,consent,text,shot} = await route(t);
  const first = legs.first().locator("[data-axis=x]");
  assert.ok(await first.evaluate(el => {
    const data = new DataTransfer();
    data.setData("text/plain", "6\r\n");
    return el.dispatchEvent(new ClipboardEvent("paste", {clipboardData:data, bubbles:true, cancelable:true}));
  }));
  assert.equal(await modal.count(),0);
  await p.fill("#nm-x0","0");
  await first.fill("2");
  await legs.nth(1).locator("[data-axis=x]").fill("2");
  await legs.nth(2).locator("[data-axis=y]").fill("0");
  await legs.nth(2).locator("[data-axis=x]").fill("2");
  await legs.nth(1).locator("[data-rest]").check();
  await p.click("#nm-paste");
  await text.fill("1\t0\t0\n1\t0\t0\n3\t0\t0\n3\t0\t0");
  await modal.locator("#nm-units").selectOption("m");
  await modal.locator("#nm-vertical").selectOption("Z");
  await modal.locator("[data-paste-decimal]").selectOption(".");
  assert.match(await status.innerText(),/old N2 → new N3/);
  assert.match(await status.innerText(),/Old N3 · X 4 · Y 0 · Z 1.25 m/);
  await shot("stations");
  await consent.check();
  await apply.focus();
  await p.keyboard.down("Enter");
  await p.keyboard.down("Enter");
  await p.keyboard.up("Enter");
  await modal.waitFor({state:"detached"});
  assert.equal(await legs.count(),4);
  assert.ok(await legs.nth(1).locator("[data-rest]").isChecked());
  assert.ok(await p.isVisible("#nm-undo-route"));
  await first.fill("1.25");
  assert.ok(await p.isHidden("#nm-undo-route"));
});
