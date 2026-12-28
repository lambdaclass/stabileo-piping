import { modalDiagnosticsSummary } from "./surge-diagnostics.ts";
import type { StationDynamic } from "./station-dynamic.ts";

// A converged change in reactions does not describe the quality of any of
// the five modal solves. Keep each record with the basis that produced it.
export function seismicBases({ modal, cases }: Pick<StationDynamic, "modal" | "cases">) {
  const counts = modal.modeCounts;
  const flagged: string[] = [];
  const row = (name: string, modes: number, evidence: unknown) => {
    const { text, warning } = modalDiagnosticsSummary(evidence);
    if (warning) flagged.push(name);
    return [name, modes, text];
  };
  const rows = [
    row("Mass", counts.mass, modal.modalDiagnostics),
    ...cases.flatMap(c => [
      row(c.axis + " · coarse", counts.coarse, c.modalDiagnostics?.coarse),
      row(c.axis + " · fine", counts.fine, c.modalDiagnostics?.fine),
    ]),
  ];
  const target = Number((100 * modal.target).toFixed(8));
  const z = (100 * modal.cumulativeMass.Z).toFixed(1);
  return {
    rows,
    review: flagged.length ? "Review modal basis · " + flagged.join(", ") : "",
    scope: `The ${target}% mass target applies to X and Y. Z participation (${z}%) is for reference only. No vertical excitation.`,
  };
}
