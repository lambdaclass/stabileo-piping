// Response-spectrum study of the synthetic HX-201 pipe. Diagnostic only.
// Usage: node experimental/station-structure/seismic.mjs [--json]
import { pathToFileURL } from "node:url";
import { normalizeBundle } from "../../web/src/types.ts";
import { stationDynamic } from "../../web/src/station-dynamic.ts";
import { seismicBases } from "../../web/src/seismic-bases.ts";
import { stationNetwork } from "./assess.mjs"; // Also initializes the engine.

export const seismic = () => stationDynamic(normalizeBundle(stationNetwork()).network);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.length > 1 || args.some((a) => a !== "--json")) throw Error("Usage: node seismic.mjs [--json]");
  const r = seismic();
  if (args.length) console.log(JSON.stringify(r, null, 2));
  else {
    const m = r.modal, pct = (v) => (100 * v).toFixed(1) + " %";
    console.log("HX-201 response spectrum study. Synthetic, on hold, no verdict.");
    const evidence = seismicBases(r);
    console.log(evidence.scope);
    if (evidence.review) console.log(evidence.review);
    for (const [label, modes, record] of evidence.rows) console.log(`${label} | ${modes} modes | ${record}`);
    console.log(m.totalMassKg.toFixed(1) + " kg | " + m.modeCounts.mass + " modes, " + m.fundamentalHz.toFixed(3) + " to " + m.highestHz.toFixed(1) + " Hz | mass X " + pct(m.cumulativeMass.X) + ", Y " + pct(m.cumulativeMass.Y) + ", Z " + pct(m.cumulativeMass.Z));
    for (const c of r.cases) {
      const b = c.baseShearKn, p = c.peakDisplacement;
      console.log("\n" + c.axis + " | base shear " + b.amplitude.toFixed(3) + " kN, static " + b.static.toFixed(3) + " kN, ratio " + b.ratio.toFixed(2) +
        " | peak movement " + (1000 * p.m).toFixed(1) + " mm at N" + p.node + ", static maximum " + (1000 * p.staticMaxM).toFixed(1) + " mm");
      console.log("Linear contact in doubt: " + (c.linearContactQuestioned.map((n) => "N" + n).join(", ") || "none"));
      console.log("Checks: " + Object.entries(c.checks).map(([k, v]) => k + " " + (typeof v === "number" && !Number.isInteger(v) ? v.toExponential(1) : v)).join(", "));
      const size = (s) => Math.hypot(...s.amplitude.slice(0, 3));
      for (const s of [...c.supports].sort((a, b) => size(b) - size(a)).slice(0, 8))
        console.log("N" + s.node + " | amplitude " + s.amplitude.slice(0, 3).map((v) => v.toFixed(3)).join(" / ") + " kN | static " + s.static.slice(0, 3).map((v) => v.toFixed(3)).join(" / ") + " kN | ratio " + (s.forceRatio?.toFixed(2) ?? "-"));
    }
    for (const w of [...r.limitations, ...r.warnings]) console.log("- " + w);
  }
}
