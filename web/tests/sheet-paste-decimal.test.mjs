import { test } from "node:test";
import assert from "node:assert/strict";
import { open, save } from "./workbench.mjs";

const ready = p => p.waitForSelector("#btn-export-md:enabled", { state: "attached" });

async function worksheet(t, kind, pointCell, mixedCell, mixedBlock) {
  const p = await open(t);
  p.setDefaultTimeout(20000);
  await p.setViewportSize({ width: 1560, height: 990 });
  const original = (await save(p)).network;
  await p.locator("#toast-stack .toast").filter({ hasText: "Model saved" }).first().click();
  await p.click(kind === "node" ? "#tab-button-supports" : "#tab-button-line");
  await p.click(kind === "node" ? "#btn-node-sheet" : "#btn-sheet");
  const sheet = p.locator("#" + kind + "-sheet");
  const decimal = sheet.locator("[data-paste-decimal]");
  const cell = name => sheet.getByLabel(name, { exact: true });
  const button = name => sheet.getByRole("button", { name, exact: true });
  const apply = button("Apply & solve");
  const grid = () => sheet.locator("tbody input").evaluateAll(inputs => inputs.map(i => i.value));
  async function paste(name, text) {
    await cell(name).click();
    await cell(name).evaluate((el, text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData, cancelable: true, bubbles: true }));
    }, text);
  }

  const initial = await grid();
  assert.equal(await decimal.inputValue(), ".");
  await paste(pointCell,"0,18");
  const status = sheet.locator('strong[role="status"]');
  assert.match(await status.innerText(),/Choose Comma.*Nothing pasted/);
  assert.deepEqual(await grid(),initial);
  assert.ok(await button("Undo edit").isDisabled());
  await paste(pointCell, "0.18");
  assert.ok(await apply.isEnabled());
  const prior = await grid();
  assert.notDeepEqual(prior, initial);
  await decimal.selectOption(",");
  // The selector applies to paste only. Inline edits still require points.
  await cell(pointCell).fill("0,27");
  assert.ok(await apply.isDisabled());
  await button("Undo edit").click();
  assert.deepEqual(await grid(), prior);

  // Only the final number uses the wrong separator. No partial rows or undo entry.
  await paste(mixedCell, mixedBlock);
  assert.equal(await status.getAttribute("data-error"), "true");
  assert.match(await status.innerText(), /Paste row 2, column [23].*Nothing pasted/);
  if (process.env.DECIMAL_SHOTS) {
    await status.screenshot({path:process.env.DECIMAL_SHOTS+"/"+kind+"-error.png"});
    await sheet.locator(".sheet-decimal").screenshot({path:process.env.DECIMAL_SHOTS+"/"+kind+"-picker.png"});
  }
  assert.deepEqual(await grid(), prior);
  await button("Undo edit").click();
  assert.deepEqual(await grid(), initial);
  await button("Redo edit").click();
  assert.deepEqual(await grid(), prior);

  async function verify(expected) {
    assert.ok(await apply.isEnabled());
    await apply.click();
    await sheet.waitFor({ state: "detached" });
    await ready(p);
    assert.deepEqual((await save(p)).network, expected);
    await p.click("#btn-undo");
    await ready(p);
    assert.deepEqual((await save(p)).network, original);
  }
  const preview = async () => {
    if (!process.env.DECIMAL_SHOTS) return;
    await p.mouse.move(0,0);
    await sheet.locator(".sheet-preview").screenshot({path:process.env.DECIMAL_SHOTS+"/"+kind+"-preview.png"});
    const rect = await sheet.locator(".sheet-preview").boundingBox();
    await p.screenshot({path:process.env.DECIMAL_SHOTS+"/"+kind+"-change.png", clip:{...rect, width:Math.min(rect.width,470)}});
    await sheet.screenshot({path:process.env.DECIMAL_SHOTS+"/"+kind+"-full.png"});
  };
  return { p, sheet, decimal, original, preview, paste, cell, button, verify, expected: structuredClone(original) };
}

test("Node worksheet accepts decimal commas in pasted coordinates, gap and friction", async t => {
  const { p, sheet, decimal, original, preview, paste, cell, button, expected, verify } = await worksheet(t, "node",
    "N6 Friction μ", "N12 Support", "Guide\t6,5\t0,22\r\nRest\t\t0.24\r\n");
  await paste("N12 Tag", "RACK,12.A\t11,7");
  assert.equal(await cell("N12 Tag").inputValue(), "RACK,12.A");
  await button("Undo edit").click();
  await paste("N12 X · m", "11,7");
  await paste("N12 Support", "Guide\t6,5\t0,22\r\n");
  await preview();
  await sheet.getByText(/Draft saved for reload/).waitFor();
  await p.reload();
  await ready(p);
  assert.deepEqual((await save(p)).network,original);
  await p.click("#tab-button-supports");
  await p.click("#btn-node-sheet");
  await button("Review draft").click();
  assert.equal(await decimal.inputValue(), ".");
  assert.equal(await cell("N12 Gap · mm").inputValue(),"6.5");
  assert.equal(await cell("N12 Friction μ").inputValue(),"0.22");
  expected.nodes.find(n => n.id === 6).support.friction = 0.18;
  const node = expected.nodes.find(n => n.id === 12);
  node.position[0] = 11.7;
  node.support.clearance_m = 0.0065;
  node.support.friction = 0.22;
  await verify(expected);
});

test("Pipe worksheet converts only numeric cells in an Excel block with decimal commas", async t => {
  const { sheet, decimal, preview, paste, cell, button, expected, verify } = await worksheet(t, "pipe",
    "E3 Loss K", "E1 Roughness · mm", "0,125\t0,45\r\n0,25\t0.28\r\n");
  // These deliberately unknown identifiers must stay literal for correction.
  await paste("E1 Tag", "A,7.2\t150\t40,1\tMat,2.3\t0,125\t0,45");
  assert.equal(await cell("E1 Tag").inputValue(), "A,7.2");
  assert.equal(await cell("E1 Schedule").inputValue(), "40,1");
  assert.equal(await cell("E1 Material ID").inputValue(), "Mat,2.3");
  await button("Undo edit").click();
  await paste("E1 Roughness · mm", "0,125\t0,45\r\n0,25\t0,28\r\n");
  await preview();
  await sheet.locator('[data-view=schedule]').click();
  assert.ok(await decimal.isHidden());
  await sheet.locator('[data-view=edit]').click();
  assert.equal(await decimal.inputValue(), ",");
  const pipe = id => expected.edges.find(e => e.id === id).kind;
  pipe(1).roughness_m = 0.000125;
  pipe(1).minor_loss_k = 0.45;
  pipe(2).roughness_m = 0.00025;
  pipe(2).minor_loss_k = 0.28;
  pipe(3).minor_loss_k = 0.18;
  await verify(expected);
});
