import { withSusReactions } from "./commercial-reaction-fixture.mjs";
import { open, download } from "./workbench.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, compare_caesar_exports, compare_caesar_trial } from "../src/wasm/piping_wasm.js";
import { input, output, positions, motions } from "./commercial-active-fixture.mjs";

initSync({ module: readFileSync(new URL("../src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
const paths = {
  base: (src, xml) => compare_caesar_exports(src, xml, false),
  trial: (src, xml) => compare_caesar_trial(src, xml, JSON.stringify({ frictionless: true })),
};
const at = (d, n) => d.cases.find(c => c.name.startsWith("CASE " + n + " "));
const sus = output.match(/<RESTRAINT_REPORT [^]*?<\/RESTRAINT_REPORT>/g).find(t => t.includes("CASE 2 "));
const z = sus.replaceAll('FY="-1700" FZ="0"', 'FY="0" FZ="-1700"');
const nodes = (a, b) => z.replace('NODE="10"', 'NODE="' + a + '"').replace('NODE="80"', 'NODE="' + b + '"');
const forces = c => c.rows.filter(r => r.quantity === "Force").map(r => r.node);
const motion = output.match(motions).find(t => t.includes("CASE 2 "));

for (const [path, call] of Object.entries(paths)) {
  function compare(xml, src = input) {
    const result = JSON.parse(call(src, xml));
    assert.equal(result.status, "ok", result.message);
    return result.data;
  }

  test(path + " · unmatched SUS restraints cannot rotate other cases or supply a partial sum", () => {
    const baseline = compare(output.replace(sus, ""));
    for (const [a, b] of [[991, 998], [20, 30], [991, 80], [20, 80]]) {
      const actual = compare(output.replace(sus, nodes(a, b)));
      assert.equal(actual.vertical, baseline.vertical);
      assert.deepEqual(actual.replayBasis.gravity, []);
      assert.deepEqual(actual.replayBasis.pressureStretch, baseline.replayBasis.pressureStretch);
      assert.match(actual.notes.join(" "), new RegExp("Gravity inference withheld for L2.*N" + a));
      assert.deepEqual(at(actual, 1).rows, at(baseline, 1).rows);
      assert.deepEqual(at(actual, 3).rows, at(baseline, 3).rows);
      const c = at(actual, 2);
      assert.equal(c.rows.filter(r => r.quantity === "Translation").length, 8);
      assert.deepEqual(forces(c), b === 80 ? [80] : []);
      assert.ok(c.unmatched.some(t => t.startsWith("Restraint N" + a)));
    }
  });

  test(path + " · discarded sums keep axis conflict and X-up diagnostics", () => {
    const src = input.replace("</PIPINGELEMENT>", '<RESTRAINT NODE="20" TYPE="11"/></PIPINGELEMENT>');
    const extra = (motion + z).replaceAll("CASE 2", "CASE 5");
    for (const xml of positions(output, extra)) {
      const r = compare(xml, src);
      assert.deepEqual(r.replayBasis.gravity, []);
      assert.match(r.notes.join(" "), /Excluded sums only.*Conflicting sustained gravity directions/);
      assert.equal(r.vertical, "Y");
    }
    const x = sus.replace(/FX="0" FY="-1700"/g, 'FX="-1700" FY="0"');
    assert.notEqual(x, sus);
    const r = compare(output.replace(sus, x), src);
    assert.deepEqual(r.replayBasis.gravity, []);
    assert.match(r.notes.join(" "), /Excluded sums only.*suggests X-up/);
  });

  test(path + " · a conflicting SUS table with unmatched restraints cannot veto a supported sum", () => {
    const baseline = compare(output);
    const extra = (motion + nodes(20, 80)).replaceAll("CASE 2", "CASE 5");
    for (const xml of positions(output, extra)) {
      const actual = compare(xml);
      assert.deepEqual(actual.replayBasis.gravity, baseline.replayBasis.gravity);
      assert.deepEqual(forces(at(actual, 5)), [80]);
      assert.match(actual.notes.join(" "), /Gravity inference withheld for L5.*N20/);
      for (const n of [1, 2, 3]) assert.deepEqual(at(actual, n).rows, at(baseline, n).rows);
    }
  });

  test(path + " · a repeated anchor cannot rotate gravity from Y to Z", () => {
    const pair = sus.replace('FZ="0"', 'FZ="-6000"').replace('FZ="0"', 'FZ="6000"');
    const repeated = pair.replace('NUM_RESTRAINTS="2"', 'NUM_RESTRAINTS="3"')
      .replace(/<RESTRAINT NODE="10"[^]*?<\/RESTRAINT>/, "$&$&");
    assert.equal(compare(output.replace(sus, pair)).replayBasis.gravity[0].axis, "Y");
    const actual = compare(output.replace(sus, repeated));
    assert.equal(actual.vertical, "Y");
    assert.deepEqual(actual.replayBasis.gravity, []);
    assert.match(actual.notes.join(" "), /Gravity inference withheld for L2.*N10/);
  });

  test(path + " · omitting one anchor cannot rotate the replay even if all reports are filtered", () => {
    // The lateral pair cancels only when both anchors are present.
    const full = output.replace(sus, sus.replace('FZ="0"', 'FZ="-5000"').replace('FZ="0"', 'FZ="5000"'));
    const without80 = block => block.replace('NUM_RESTRAINTS="2"', 'NUM_RESTRAINTS="1"')
      .replace(/<RESTRAINT NODE="80"[^]*?<\/RESTRAINT>/, "");
    const complete = compare(full);
    assert.deepEqual(complete.replayBasis.gravity[0].resultantN, [0, -3400, 0]);
    for (const all of [false, true]) {
      const xml = full.replace(/<RESTRAINT_REPORT [^]*?<\/RESTRAINT_REPORT>/g,
        block => all || block.includes("CASE 2 ") ? without80(block) : block);
      const actual = compare(xml);
      assert.equal(actual.vertical, "Y");
      assert.deepEqual(actual.replayBasis.gravity, []);
      assert.match(actual.notes.join(" "), /Gravity inference withheld for L2.*N80/);
      assert.deepEqual(forces(at(actual, 2)), [10]);
      assert.equal(at(actual, 2).notes.some(n => /Report coverage differs.*RESTRAINT_REPORT/.test(n)), !all);
      const f10 = d => at(d, 1).rows.find(r => r.quantity === "Force" && r.node === 10);
      assert.deepEqual(f10(actual), f10(complete));
    }
  });

  test(path + " · a partial conflicting table cannot veto a complete gravity source", () => {
    const extra = z.replace("CASE 2", "CASE 5").replace('NUM_RESTRAINTS="2"', 'NUM_RESTRAINTS="1"')
      .replace(/<RESTRAINT NODE="80"[^]*?<\/RESTRAINT>/, "");
    for (const xml of positions(output, extra)) {
      const actual = compare(xml);
      assert.deepEqual(actual.replayBasis.gravity, compare(output).replayBasis.gravity);
      assert.deepEqual(forces(at(actual, 5)), [10]);
      assert.match(actual.notes.join(" "), /Gravity inference withheld for L5.*N80/);
    }
  });

  test(path + " · a rotational restraint alone does not require a force row", () => {
    const rx = '<RESTRAINT NODE="20" TYPE="4" STIFFNESS="-1.0101" GAP="-1.0101" FRIC_COEF="-1.0101" CNODE="-1.0101"/>';
    const src = input.replace("</PIPINGELEMENT>", rx + "</PIPINGELEMENT>");
    const xml = output.replace(sus, z);
    const expected = compare(xml, src);
    assert.equal(expected.replayBasis.gravity[0].axis, "Z");
    const printed = compare(withSusReactions(xml, [[20, "Rigid RX", 0, 0, 0]]), src);
    assert.deepEqual(forces(at(printed, 2)), [10, 20, 80]);
    assert.equal(printed.replayBasis.gravity[0].axis, "Z");
    const contradicted = compare(withSusReactions(xml, [[20, "Rigid RX", 0, 5000, 0]]), src);
    assert.deepEqual(contradicted.replayBasis.gravity, []);
    assert.match(contradicted.notes.join(" "), /Gravity inference withheld for L2.*N20.*rotations/);
    assert.ok(at(contradicted, 2).rows.some(r => r.quantity === "Moment" && r.node === 20));
  });

  test(path + " · directional and one-way restraints need their own node even with a zero force", () => {
    for (const [type, name] of [[1, "X"], [2, "Y"], [3, "Z"], [17, "+Y"], [18, "+Z"], [9, "GUI"], [10, "LIM"]]) {
      const restraint = `<RESTRAINT NODE="20" TYPE="${type}" STIFFNESS="-1.0101" GAP="-1.0101" FRIC_COEF="-1.0101" CNODE="-1.0101"/>`;
      const src = input.replace("</PIPINGELEMENT>", restraint + "</PIPINGELEMENT>");
      const printed = compare(withSusReactions(output, [[20, "Rigid " + name, 0, 0, 0]]), src);
      assert.deepEqual(forces(at(printed, 2)), [10, 20, 80]);
      assert.equal(printed.replayBasis.gravity[0].axis, "Y");
      const missing = compare(output, src);
      assert.deepEqual(missing.replayBasis.gravity, []);
      assert.match(missing.notes.join(" "), /Gravity inference withheld for L2.*N20/);
    }
  });

  test(path + " · only the surviving support ID can supply a reaction after import", () => {
    const joined = input.replace('DELTA_X="2500"', 'DELTA_X="0"').replace('NODE="10" TYPE="0"', 'NODE="20" TYPE="0"');
    const connected = input.replace('CNODE="-1.010100"', 'CNODE="997"');
    for (const [src, unmapped] of [[joined, 20], [connected, 997]]) {
      const paired = compare(output.replace(sus, z), src);
      assert.deepEqual(forces(at(paired, 2)), [10, 80]);
      if (src === joined) {
        assert.equal(paired.replayBasis.gravity[0].axis, "Z");
      } else {
        // N10 still has a reaction, but grounding its missing connector
        // changes the restraint. The same node number cannot prove coverage.
        assert.deepEqual(paired.replayBasis.gravity, []);
        assert.equal(paired.vertical, "Y");
        assert.match(paired.notes.join(" "), /Cannot separate CNODE.*ciiConnected/);
      }
      const other = compare(output.replace(sus, nodes(unmapped, 80)), src);
      assert.deepEqual(forces(at(other, 2)), [80]);
      assert.deepEqual(other.replayBasis.gravity, []);
    }
  });

  test(path + " · a matched designed spring can supply gravity", () => {
    const hanger = '<HANGER NODE="20" NUM_HGR="1" COLD_LOAD="1000" HOT_LOAD="1000"/>';
    const design = '<HANGER_REPORT NUM_HANGERS="1"><HANGER NODE="20" NUMREQUIRED="1" VERT_MOVEMENT="-40" ' +
      'HOT_LOAD="7000" TH_INSTALL_LOAD="6000" SPRING_RATE="250" LOAD_CNVCON="4.448222" ' +
      'MOVEMENT_CNVCON="25.4" SPRING_CNVCON="1.751269"/></HANGER_REPORT>';
    const src = input.replace("</PIPINGELEMENT>", hanger + "</PIPINGELEMENT>");
    const xml = output.replace(sus, z).replace("</PIPINGMODEL>", design + "</PIPINGMODEL>")
      .replaceAll("W+T1+P1", "W+T1+P1+H").replaceAll("W+P1", "W+P1+H");
    const partial = compare(xml, src);
    assert.deepEqual(partial.replayBasis.gravity, []);
    assert.match(partial.notes.join(" "), /Gravity inference withheld for L2.*N20/);
    const actual = compare(withSusReactions(xml, [[20, "Spring hanger", 0, 0, -1000]]), src);
    assert.deepEqual(forces(at(actual, 2)), [10, 20, 80]);
    assert.equal(actual.replayBasis.gravity[0].axis, "Z");
  });
}

const filtered = output.replace(sus, z).replace(/<RESTRAINT_REPORT [^]*?<\/RESTRAINT_REPORT>/g, block =>
  block.replace('NUM_RESTRAINTS="2"', 'NUM_RESTRAINTS="1"').replace(/<RESTRAINT NODE="80"[^]*?<\/RESTRAINT>/, ""));

// Omitting the lateral component leaves a larger Z sum even though every
// support node still appears and NUM_RESTRAINTS is internally consistent.
const pair = input.replace("</PIPINGELEMENT>",
  '<RESTRAINT NODE="20" TYPE="2"/><RESTRAINT NODE="20" TYPE="7" GAP="4" ZCOSINE="1"/></PIPINGELEMENT>');
const seatOnly = withSusReactions(output.replace(sus,sus.replace('FZ="0"','FZ="-5000"')),
  [[20,"Rigid Y",0,-1000,0]]);
for (const [name, xml, warning, node, source=input] of [
  ["unknown-type", seatOnly, /Gravity inference withheld for L2.*TYPE.*coverage/, 20, pair.replace('TYPE="7"', 'TYPE="8"')],
  ["missing-side", seatOnly, /Gravity inference withheld for L2.*components at N20/, 20, pair],
  ["gravity-source", output.replace(sus, nodes(991, 80)), /Gravity inference withheld for L2.*N991/, 80],
  ["missing-anchor", filtered, /Gravity inference withheld for L2.*Missing reaction at translational support N80/, 10],
]) {
  test(name + " · incomplete sustained reactions stay comparable without deciding the vertical axis", async t => {
    const page = await open(t);
    page.setDefaultTimeout(20000);
    await page.setViewportSize({width:1500,height:1150});
    await page.click('[data-workspace="analysis"]');
    await page.click("#btn-commercial-benchmark");
    const box = page.locator("#commercial-benchmark");
    for (const [key, text] of Object.entries({input:source,output:xml})) {
      await box.locator("[data-"+key+"]").setInputFiles({
        name:"DEMO_"+key.toUpperCase()+".XML",mimeType:"application/xml",buffer:Buffer.from(text),
      });
    }
    await box.locator("[data-confirm] input").check();
    await box.locator("[data-run]").click();
    await box.locator(".cb-current").waitFor();
    await box.locator("[data-case]").selectOption("1");
    const basis = box.locator(".cb-replay");
    assert.ok(await basis.evaluate(el => el.open));
    assert.match(await basis.locator("summary").innerText(), /Gravity tables excluded: 1/);
    assert.match(await basis.innerText(), warning);
    assert.match(await basis.innerText(), /Y-up assumed/);
    const report = JSON.parse(await download(page,()=>box.locator("[data-json]").click()));
    assert.deepEqual(report.replayBasis.gravity,[]);
    assert.deepEqual(forces(at(report,2)),node===20?[10,20,80]:[node]);
    assert.match(report.notes.join(" "), warning);
    if (node === 80) assert.match(at(report,2).unmatched.join(" "),/Restraint N991/);
    else if(name==="unknown-type") assert.match(report.notes.join(" "), /ciiRestraintSkipped .*20 TYPE 8/);
    else if(node===20) assert.match(report.notes.join(" "), /Expected force components Y, GUI/);
    else assert.doesNotMatch(at(report,2).notes.join(" "),/Report coverage differs.*RESTRAINT_REPORT/);
    assert.equal(report.verdict,null);
    const html = await download(page,()=>box.locator("[data-html]").click());
    assert.match(html,warning);
    assert.match(html,/Y-up assumed/);
    if (process.env.CAESAR_SHOTS) await page.screenshot({path:process.env.CAESAR_SHOTS+"/"+name+".png"});
  });
}
