// Separate simultaneous OPE states. Each step reapplies the same external
// nodal forces and distributed steel loads to a newly solved contact state.
import { pathToFileURL } from "node:url";
import { lateralContactStation } from "./lateral-contact.mjs";
import { feedbackStation, seatOption } from "./scenario.mjs";
import { iterateSeats } from "./feedback-iteration.mjs";

const searches = {
  standard: { maxSteps: 80, depth: 14, independence: 0.001, damping: 0.98, warmSteps: 34 },
  extended: { maxSteps: 128, depth: 30, independence: 1e-7, damping: 0.98, warmSteps: 34 },
  damped: { maxSteps: 128, depth: 35, independence: 1e-6, damping: 0.85, warmSteps: 52 },
};
export async function lateralFeedback(action, direction, progress, strategy = "auto") {
  if (strategy !== "auto" && !Object.hasOwn(searches, strategy)) throw Error("Unknown iteration strategy.");
  const trial = { action, direction };
  const steel = await feedbackStation({ lateral: trial });
  const pipe = await lateralContactStation();
  const baseline = pipe.reference();
  const { seats, supports } = pipe;
  // Fix the reference for the wrench check. The resultant of the loads at
  // all 27 supports is independent of the 20 prescribed seat translations.
  function evaluate(q) {
    const imposed = Object.fromEntries(seats.map(({ node }, i) => [node, q.slice(i * 3, i * 3 + 3)]));
    const response = pipe.solveLateral(trial, imposed, baseline);
    const frame = steel.steel(response.actions);
    return {
      imposed,
      response,
      frame,
      next: seats.flatMap((s) => frame.motion[s.node]),
      forces: supports.flatMap((s) => response.actions[s.node].slice(0, 3)),
      moments: supports.flatMap((s) => response.actions[s.node].slice(3)),
    };
  }
  // Restart only a stalled search, from the identical zero-motion state.
  // A longer history retains smaller independent secants. The checks on
  // the physical solution and the fresh replay are identical for all trials.
  const attempts = [];
  const modes = strategy === "auto" ? Object.keys(searches) : [strategy];
  let verified;
  for (const mode of modes) {
    const settings = searches[mode];
    attempts.push({ mode, ...settings });
    try {
      verified = iterateSeats(
        seats.flatMap(() => [0, 0, 0]),
        evaluate,
        { ...settings, progress },
      );
      break;
    } catch (error) {
      if (mode === modes.at(-1) || !/^Failed to verify coupled seat motion/.test(error.message)) throw error;
    }
  }
  const { initial, final, history, replay } = verified;
  const { equilibrium, checks, peak, buckling, secondOrder, applied, upliftBases } = steel.finalCheck(
    final.response.actions,
  );
  const open = (state) =>
    seats.filter((s) => state.response.contacts[s.node].state === "open").map((s) => s.node);
  return {
    format: "hx201-lateral-feedback/1",
    status: "hold",
    verdict: null,
    trial,
    frameSha256: steel.frameSha256,
    conditionId: pipe.condition,
    engine: steel.baseline.engine,
    settings: { ...seatOption().lateral, spacingM: pipe.spacingM },
    attempts,
    history,
    replay,
    units: "Plant XYZ. Pipe on support in kN and kN·m. Motion in m. Steel load per original member in kN.",
    steelLateral: steel.steelLateral,
    pipeNodalLoads: final.response.nodalLoads,
    pipeEquilibrium: final.response.equilibrium,
    steel: { equilibrium, checks, peak, buckling, secondOrder, applied, upliftBases },
    initialOpen: open(initial),
    finalOpen: open(final),
    supports: supports.map(({ node, role, positionM }) => ({
      node,
      role,
      positionM,
      before: initial.response.actions[node],
      after: final.response.actions[node],
      imposedM: final.imposed[node],
      motionM: final.frame.motion[node],
      initialOpeningM: initial.response.openings[node],
      openingM: final.response.openings[node],
      contact: final.response.contacts[node],
    })),
    warnings: [
      ...new Set([
        ...steel.baseline.pipeWarnings,
        ...initial.response.warnings,
        ...final.response.warnings,
        ...final.frame.warnings,
        "Synthetic static operating case. Assumed fixed bases, steel self-weight, no deck or live load. Equipment retains its original boundaries.",
        "Simultaneous loading only. No dynamic earthquake response, loading sequence, capacity or code verification.",
      ]),
    ],
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , action, direction, strategy] = process.argv;
  const r = await lateralFeedback(
    action,
    direction,
    (row) => console.error(row.iteration, row.motionResidualM),
    strategy,
  );
  console.log(JSON.stringify(r));
}
