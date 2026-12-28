import { readFileSync } from "node:fs";

const [input, output] = ["INPUT", "OUTPUT"].map(key =>
  readFileSync(new URL("../../docs/examples/commercial-review/DEMO_" + key + ".XML", import.meta.url), "utf8"));
const skipped = table => table.replace("CASE 2","CASE 5").replace("W+P1","W+P1+D1");
const positions = (xml, table) => [
  xml.replace("<DISPLACEMENT_REPORT", table + "<DISPLACEMENT_REPORT"),
  xml.replace("</PIPINGMODEL>", table + "</PIPINGMODEL>"),
];
const foreign = table => table.replace(/<NODE NUMBER="(\d+)"/g,'<NODE NUMBER="99$1"');
const motions = /<DISPLACEMENT_REPORT [^]*?<\/DISPLACEMENT_REPORT>/g;
const extra = skipped(output.match(motions).find(t=>t.includes("CASE 2 ")));
const stresses = output.match(/<STRESS_REPORT [^]*?<\/STRESS_REPORT>/g);

// Synthetic output station spacing. Join the two runs at N20 so the active
// reports use N10 to N30, but retain N20 in the discarded L5 only.
function compact(table) {
  const [a,b] = table.match(/<ELEMENT [^]*?<\/ELEMENT>/g);
  const to = b.match(/<CODE_STRESS FROM="[^"]+" TO="([^"]+)"/)[1];
  const joined = a.replace('TO_NODE="20"','TO_NODE="30"')
    .replace(/(<CODE_STRESS FROM="[^"]+" TO=")[^"]+"/, (_, prefix) => prefix + to + '"');
  return table.replace('NUM_ELEMENTS="7"','NUM_ELEMENTS="6"').replace(a,joined).replace(b,"");
}
const active = stresses.reduce((xml,t)=>xml.replace(t,compact(t)),output);

export { input, output, active, extra, foreign, motions, positions, skipped, stresses };
