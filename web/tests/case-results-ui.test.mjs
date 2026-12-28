import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { open, save } from "./workbench.mjs";

const rack = fileURLToPath(new URL("../../docs/examples/rack-restraints.json", import.meta.url));
const cases = [
  { key: "ope:HOT",     title: "L1 (OPE)", fz: "0.76", anchor: "0.30", dz: "-0.69" },
  { key: "sus:HOT",     title: "L2 (SUS)", fz: "0.80", anchor: "0.05", dz: "-1.27", ratio: "19.2%" },
  { key: "susHeld:HOT", title: "L3 (SUS)", fz: "0.97", anchor: "-0.77", dz: "-3.39" },
  { key: "exp:HOT",     title: "L4 (EXP)", dz: "0.58", ratio: "23.7%" },
];

test("load case buttons select signed rack results and preserve the installed and held states", async t => {
  const p = await open(t);
  p.setDefaultTimeout(18000);
  await p.setViewportSize({ width: 1440, height: 900 });
  await p.setInputFiles("#file-upload", rack);
  await p.waitForFunction(() => document.querySelector("#network-title").textContent.startsWith("Thermal movement"));
  await p.waitForSelector("#btn-export-md:enabled", { state: "attached" });
  const before = await save(p);
  const spring = before.evaluation.stress.reactions.find(r => r.nodeId === 3);
  assert.deepEqual([spring.opeForceKn, spring.susForceKn, spring.susHeldForceKn].map(v => v[2].toFixed(3)),
    ["0.755", "0.801", "0.971"]);

  const row = c => p.locator(`#load-cases-table tr[data-case-key="${c.key}"]`);
  const button = (c, kind) => row(c).locator(`button[data-case-result="${kind}"]`);
  async function back(c) {
    assert.equal(await p.getAttribute("#pipe-stress", "aria-pressed"), "true");
    await p.click("#stress-cases");
    await p.waitForSelector("#load-cases-table:visible");
    if (c) {
      assert.equal(await p.inputValue("#case-select"), c.key);
      assert.equal(await row(c).getAttribute("aria-selected"), "true");
      assert.equal(await p.locator('#load-cases-table tr[aria-selected="true"]').count(), 1);
    }
  }
  await p.click("#pipe-stress");
  await back();
  assert.equal(await p.locator("#load-cases-table tr[data-case-key]").count(), 4);
  assert.ok(await p.locator("#load-cases-table").evaluate(e => e.parentElement.scrollWidth === e.parentElement.clientWidth));
  await row(cases[2]).locator("button.row-select").press("Enter");
  assert.equal(await p.inputValue("#case-select"), cases[2].key);
  assert.ok(await row(cases[2]).locator("button.row-select").evaluate(e => e === document.activeElement));
  for (const c of cases) {
    for (const [kind, available] of [["stress", !!c.ratio], ["displacements", true], ["restraints", !!c.fz]]) {
      assert.equal(await button(c,kind).count(), Number(available), c.key + " " + kind);
    }
  }
  // The absent quantity is explained in the result cell itself.
  const resultText = c => row(c).locator("td").last().innerText();
  assert.match(await resultText(cases[0]), /no .*check|no .*stress|operating|B31\.3/i);
  assert.match(await resultText(cases[2]), /L2/);
  assert.match(await resultText(cases[3]), /EXP|range|OPE|SUS|no .*reaction/i);

  async function show(c, kind, keyboard = false) {
    if (keyboard) {
      await button(c,kind).focus();
      await p.keyboard.press("Enter");
    } else await button(c,kind).click();
    const stress = kind === "stress";
    await p.waitForSelector(stress ? "#stress-table:visible" : "#report-body .report-table:visible");
    assert.equal(await p.inputValue("#case-select"), c.key);
    assert.equal(await p.getAttribute("#tab-button-results", "aria-selected"), "true");
    const grid = stress ? "stress" : "reports";
    assert.equal(await p.getAttribute(`[data-result-grid="${grid}"]`, "aria-pressed"), "true");
    if (stress) {
      assert.equal(await p.getAttribute('[data-stress-scope="case"]', "aria-pressed"), "true");
      const ratio = p.locator('#stress-table tr[data-select-edge="1"] .ratio-cell');
      assert.equal((await ratio.innerText()).trim(), c.ratio);
    } else {
      assert.equal(await p.inputValue("#report-select"), kind);
      assert.ok(["__selected", c.key].includes(await p.inputValue("#report-case-select")));
      const report = p.locator("#report-body .report-block");
      assert.equal(await report.count(), 1);
      assert.ok((await report.locator(".report-title").innerText()).includes(c.title));
      const n3 = report.locator("tbody tr").filter({ hasText: "Corner hanger" });
      assert.equal(await n3.locator("td").first().innerText(), "3 Corner hanger");
      const reaction = kind === "restraints";
      assert.equal(await report.locator("th").nth(4).innerText(), reaction ? "FZ (kN)" : "DZ (mm)");
      assert.equal(await n3.locator("td").nth(4).innerText(), reaction ? c.fz : c.dz);
      if (reaction) {
        assert.match(await report.locator(".report-caption").innerText(), /support on the pipe/);
        const n1 = report.locator("tbody tr").filter({ hasText: "1 Anchor" });
        assert.equal(await n1.locator("td").nth(4).innerText(), c.anchor);
      }
    }
  }

  for (const c of cases) {
    if (c.fz) {
      await show(c, "restraints", c === cases[0]);
      if (c === cases[0]) {
        await p.selectOption("#report-case-select", "__all");
        assert.equal(await p.locator("#report-body .report-block").count(), 4);
      }
      await back(c);
    }
    await show(c, "displacements");
    await back(c);
    if (c.ratio) {
      await show(c, "stress", c === cases[3]);
      assert.ok(await p.locator('[data-stress-filter="all"]').evaluate(e => e.classList.contains("active")));
      if (c === cases[1]) {
        // The next request must open the explicit EXP case even after
        // filtering an envelope that has no failing rows.
        await p.click('[data-stress-scope="envelope"]');
        await p.click('[data-stress-filter="fail"]');
        assert.equal(await p.locator("#stress-table tr[data-select-edge]").count(), 0);
      }
      await back(c);
    }
  }
  const after = await save(p);
  assert.deepEqual(after.network, before.network);
  assert.deepEqual(after.evaluation, before.evaluation);
});
