// Paired CAESAR replay. Keep both original files and all identifiers local.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { initSync, compare_caesar_exports } from "../../web/src/wasm/piping_wasm.js";

// Canonical XML input exports only. TYPE numbers are XML codes, not CII codes.
// FRIC_COEF at RX2/RY2/RZ2 carries yield torque, so never zero the whole column.
export function removeFriction(input) {
  const rests = new Map(), seen = new Set();
  let removed = 0;
  const xml = input.replace(/<RESTRAINT\s[^>]*>/g, tag => {
    const number = key => Number(tag.match(new RegExp('\\s' + key + '="([^"]+)"'))?.[1]);
    const type = number("TYPE"), id = number("NODE"), mu = number("FRIC_COEF");
    if (!Number.isFinite(type) || !Number.isFinite(mu)) throw Error("Unsupported restraint format");
    if (type < 0) return tag;
    if (seen.has(id)) rests.delete(id);
    else if (type === 17 && id > 0 && mu > 0 && number("CNODE") <= 0 &&
             number("XCOSINE") === 0 && number("YCOSINE") === 1 && number("ZCOSINE") === 0)
      rests.set(id, mu);
    seen.add(id);
    if (mu <= 0 || [31, 32, 33].includes(type)) return tag;
    if (![1, 2, 3, 7, 9, 10, 12, 16, 17, 18].includes(type)) throw Error("Unknown friction field");
    removed++;
    return tag.replace(/\sFRIC_COEF="[^"]+"/, ' FRIC_COEF="0"');
  });
  if (!removed) throw Error("No support friction found");
  return { xml, removed, rests };
}

function index(report, name, quantity) {
  const cases = report.cases.filter(c => c.name === name);
  if (cases.length !== 1) throw Error("Missing or ambiguous case");
  const rows = new Map();
  for (const row of cases[0].rows.filter(r => r.quantity === quantity)) {
    const key = JSON.stringify([row.node, row.to]);
    if (rows.has(key)) throw Error("Duplicate match");
    if (row.reference.length !== (row.to == null ? 3 : 1) ||
        row.calculated.length !== row.reference.length ||
        ![...row.reference, ...row.calculated].every(Number.isFinite)) throw Error("Invalid result");
    rows.set(key, row);
  }
  if (!rows.size) throw Error("No comparable rows");
  return rows;
}

function stats(values) {
  return { count: values.length, peak: Math.max(...values),
    rms: Math.sqrt(values.reduce((sum, x) => sum + x*x, 0) / values.length) };
}

const distance = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
const operating = "CASE 2 (OPE) W+T1+P1";
const expansion = "CASE 9 (EXP) L9=L2-L8";

// Compare both error against the export and direct change in prediction.
// Subtracting peak errors alone can hide a large shift at another station.
export function matched(reports, name, quantity) {
  const sets = reports.map(r => index(r, name, quantity));
  const first = sets[0];
  for (const set of sets) {
    if (set.size !== first.size) throw Error("Changed coverage");
    for (const [key, row] of first) {
      if (!set.has(key) || distance(row.reference, set.get(key).reference) !== 0)
        throw Error("Changed match or reference");
    }
  }
  const errors = sets.map((set, trial) => {
    const values = [...set.values()].map(row => distance(row.calculated, row.reference));
    const summary = stats(values);
    if (quantity === "S_E") {
      const peak = [...set.keys()][values.indexOf(summary.peak)];
      const sif = index(reports[trial], name, "SIF").get(peak);
      summary.peakRunSif = sif ? [sif.reference[0], sif.calculated[0]] : null;
    }
    return summary;
  });
  function change(i, j) {
    return stats([...first.keys()].map(key => distance(sets[i].get(key).calculated, sets[j].get(key).calculated)));
  }
  return { errors, changeStopLaw: change(0, 1), removeFrictionK1: change(0, 2),
    removeFrictionBilinear: change(1, 3), changeStopLawWithoutFriction: change(2, 3) };
}

// The load acts on the support. Include only isolated +Y rests with compression
// above 1 N and horizontal travel above 1 mm on BOTH sides. These are sample
// filters, never comparison tolerances or a test of sliding history.
export function mobilization(report, rests) {
  if (report.vertical !== "Y") throw Error("Expected Y vertical");
  const forces = index(report, operating, "Force");
  const translations = index(report, operating, "Translation");
  const ratios = [];
  let worst, peak = -1;
  for (const [key, d] of translations) {
    const err = distance(d.calculated, d.reference);
    if (err > peak) { peak = err; worst = key; }
    const f = forces.get(key), mu = rests.get(d.node);
    if (!f || !mu) continue;
    const pair = ["reference", "calculated"].map(side => {
      const [x, y, z] = f[side], [u, , w] = d[side];
      return y < -0.001 && Math.hypot(u,w) > 1 ? Math.hypot(x,z) / (-mu*y) : null;
    });
    if (!pair.includes(null)) ratios.push({ key, pair });
  }
  if (!ratios.length) return { count: 0 };
  const range = side => {
    const v = ratios.map(r => r.pair[side]).sort((a,b) => a-b);
    return { min: v[0], median: (v[Math.floor((v.length-1)/2)] + v[Math.floor(v.length/2)])/2,
      max: v.at(-1) };
  };
  return { count: ratios.length, reference: range(0), calculated: range(1),
    atPeakTranslationError: ratios.find(r => r.key === worst)?.pair ?? null };
}

export function study(input, output) {
  const { xml, removed, rests } = removeFriction(input);
  const reports = [input, xml].flatMap(text => [false, true].map(bilinear => {
    const result = JSON.parse(compare_caesar_exports(text, output, bilinear));
    if (result.status !== "ok") throw Error("Replay withheld");
    if (!result.data.cases.some(c => c.name === "CASE 8 (SUS) W+P1" && c.rows.length))
      throw Error("Missing sustained case");
    return result.data;
  }));
  return {
    signOff: false, removed,
    order: ["K1", "bilinear", "K1 frictionless", "bilinear frictionless"],
    translationMm: matched(reports, operating, "Translation"),
    forceKn: matched(reports, operating, "Force"),
    expansionMpa: matched(reports, expansion, "S_E"),
    mobilization: reports.slice(0,2).map(r => mobilization(r, rests)),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    initSync({ module: readFileSync(new URL("../../web/src/wasm/piping_wasm_bg.wasm", import.meta.url)) });
    const result = study(readFileSync(process.argv[2], "utf8"), readFileSync(process.argv[3], "utf8"));
    console.log(JSON.stringify(result, (_, v) => typeof v === "number" ? +v.toPrecision(7) : v, 2));
  } catch {
    console.error("Paired friction study withheld. Check the exports, case coverage and convergence.");
    process.exitCode = 1;
  }
}
