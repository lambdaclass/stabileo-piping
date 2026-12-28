// Nonlinear static lateral study of the synthetic HX-201 pipe. Diagnostic only.
// Usage: node experimental/station-structure/lateral-contact.mjs [--json]
// Wind and equivalent horizontal inertia are entered as nodal forces of the
// operating case, so lift-off, friction and the N12 guide clearance are solved
// again with weight, temperature, pressure and lateral load acting together.
// No support reaction is ever obtained by adding a lateral increment to OPE.
import { pathToFileURL } from "node:url";
import { assess, stationNetwork } from "./assess.mjs"; // Also initializes the engine.
import { optionFrame, seatOption } from "./scenario.mjs";
import * as core from "./lateral-core.mjs";
export { LATERAL_TOLERANCE, checkLateral, lateralNodalLoads, resultant } from "./lateral-core.mjs";
export const loadMesh = (spacing) => core.loadMesh(stationNetwork(), spacing);
export async function lateralContactStation(options) {
  const option = seatOption();
  const { supports, condition } = await assess({ frameText: optionFrame(option) });
  return core.lateralContactStation({ source: stationNetwork(), option, supports, condition }, options);
}
export async function lateralContact({ motion, ...options } = {}) {
  return core.lateralContact(await lateralContactStation(options), motion);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.some((a) => a !== "--json")) throw Error("Usage: node lateral-contact.mjs [--json]");
  const r = await lateralContact();
  if (args.length) console.log(JSON.stringify(r, null, 2));
  else {
    console.log(
      "HX-201 lateral contact study. Synthetic, on hold. OPE open seats: " + r.reference.openNodes.join(", "),
    );
    for (const c of r.cases)
      console.log(
        c.solved
          ? [
              c.id,
              "applied " + c.appliedKn.map((v) => v.toFixed(3)).join(" / ") + " kN",
              "open " + (c.openNodes.join(", ") || "none"),
              "largest change N" + c.largestChange.node + " " + c.largestChange.kn.toFixed(3) + " kN",
              "guide Y " + c.guideYKn.toFixed(3) + " kN",
              "residual " + c.equilibrium.forceResidualKn.toExponential(1) + " kN",
            ].join(" | ")
          : c.id + " | NOT SOLVED | " + c.reason,
      );
    for (const w of r.warnings) console.log("- " + w);
  }
}
