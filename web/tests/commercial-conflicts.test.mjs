import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { download, open } from "./workbench.mjs";

const demo = (name) => fileURLToPath(new URL("../../docs/examples/commercial-review/" + name, import.meta.url));
const output = readFileSync(demo("DEMO_OUTPUT.XML"), "utf8");
const [block] = output.match(/<DISPLACEMENT_REPORT\b[^>]*>[\s\S]*?<\/DISPLACEMENT_REPORT>/);
const withCopy = (copy) => output.replace(block, block + "\n" + copy);
const repetition = /(?:repeat|duplicat|identical).*report|report.*(?:repeat|duplicat|identical)/i;

async function start(t) {
  const page = await open(t);
  await page.setViewportSize({ width: 1500, height: 1130 });
  await page.click('[data-workspace="analysis"]');
  await page.click("#btn-commercial-benchmark");
  const dialog = page.locator("#commercial-benchmark");
  const run = dialog.locator("[data-run]");
  const confirm = dialog.locator("[data-confirm] input");
  const alert = dialog.locator("[role=alert]");
  const json = dialog.locator("[data-json]");
  const html = dialog.locator("[data-html]");
  const csv = dialog.getByRole("button", { name: "Case ends CSV" });
  await dialog.locator("[data-input]").setInputFiles(demo("DEMO_INPUT.XML"));

  async function noResults() {
    assert.ok(await json.isHidden(), "Previous JSON is still available");
    assert.ok(await html.isHidden(), "Previous printable report is still available");
    assert.equal(await dialog.locator(".cb-summary, .cb-current").count(), 0);
    assert.equal(await csv.count(), 0);
  }

  async function compare(xml) {
    // Engineers often regenerate the output in place. Keep its name unchanged across retries.
    await dialog.locator("[data-output]").setInputFiles({
      name: "DEMO_OUTPUT.XML",
      mimeType: "application/xml",
      buffer: Buffer.from(xml),
    });
    await noResults();
    assert.equal(await alert.innerText(), "");
    assert.ok(!(await confirm.isChecked()));
    assert.ok(await run.isDisabled());
    await confirm.check();
    await run.click();
    await dialog.locator(".cb-current, [role=alert]:not(:empty)").first().waitFor();
  }

  async function rejected(xml, ...reasons) {
    await compare(xml);
    assert.ok(await alert.isVisible(), "Expected an error for " + reasons.join(" and ") + " but received a comparison");
    const message = await alert.innerText();
    for (const reason of reasons) assert.match(message, reason);
    await noResults();
  }

  async function accepted(xml, repeated = false) {
    await compare(xml);
    assert.equal(await alert.innerText(), "");
    const warnings = dialog.locator(".cb-notes details").filter({ hasText: "Import warnings" });
    if (repeated) {
      await warnings.locator("summary").click();
      assert.match(await warnings.innerText(), repetition);
      await dialog.locator("[data-display]").selectOption("ends");
      assert.ok(await csv.isVisible());
    }
    const report = JSON.parse(await download(page, () => json.click()));
    assert.equal(report.coverage.rows, 214);
    assert.equal(report.coverage.skipped, 1);
    assert.equal(report.synthetic, true);
    assert.equal(report.verdict, null);
    assert.equal(report.outputSha256, createHash("sha256").update(xml).digest("hex"));
    assert.equal(report.notes.filter((line) => repetition.test(line)).length, repeated ? 1 : 0);
    const printable = await download(page, () => html.click());
    assert.ok(printable.includes(report.outputSha256));
    assert.equal(repetition.test(printable.replace(/<[^>]+>/g, "\n")), repeated);
    return report;
  }
  return { accepted, rejected };
}

test("Identical output reports warn once per case. A conflicting copy blocks export until corrected", async (t) => {
  const { accepted, rejected } = await start(t);
  const repeated = await accepted(withCopy(block), true);
  const changed = block.replace('DX="1.8000"', 'DX="1.8001"');
  assert.notEqual(changed, block);
  await rejected(withCopy(changed), /conflicting/i, /DISPLACEMENT_REPORT/);
  const corrected = await accepted(output);
  assert.deepEqual(corrected.cases, repeated.cases);
});

test("A declared node count must match the complete report before comparison", async (t) => {
  const { rejected, accepted } = await start(t);
  const wrongCount = output.replace('NUM_NODES="8"', 'NUM_NODES="9"');
  assert.notEqual(wrongCount, output);
  await rejected(wrongCount, /NUM_NODES/);
  await accepted(output);
});
