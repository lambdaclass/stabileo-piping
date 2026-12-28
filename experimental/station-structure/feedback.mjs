// HX-201 nonlinear OPE diagnostic. Use --braced for the seven extra struts.
// One simultaneous state at a time. No category sums, display scaling or envelope.
import { pathToFileURL } from "node:url";
import { writeFileSync } from "node:fs";
import { feedbackStation } from "./scenario.mjs";
import { movingPipe } from "./moving-pipe.mjs";
import { checkFeedback } from "./feedback-check.mjs";
import { iterateSeats } from "./feedback-iteration.mjs";
import { feedbackView } from "./feedback-view.mjs";

export async function runFeedback({ braced = false, refined = false, progress } = {}) {
  const station = await feedbackStation({ braced, refined });
  const { seats, baseline, scenario } = station;
  function evaluate(q) {
    const motion = Object.fromEntries(seats.map((s, i) => [s.node, q.slice(3 * i, 3 * i + 3)]));
    const pipe = movingPipe(seats, motion);
    const equilibrium = checkFeedback(baseline.supports, pipe.actions, pipe.openings);
    const steel = station.steel(pipe.actions);
    return {
      motion,
      pipe,
      steel,
      equilibrium,
      next: seats.flatMap((s) => steel.motion[s.node]),
      forces: baseline.supports.flatMap((s) => pipe.actions[s.node].slice(0, 3)),
      moments: baseline.supports.flatMap((s) => pipe.actions[s.node].slice(3)),
    };
  }
  const { initial, final, history, replay } = iterateSeats(
    seats.flatMap(() => [0, 0, 0]),
    evaluate,
    { progress },
  );
  for (const s of baseline.supports)
    if (s.loads.OPE.some((v, i) => Math.abs(v - initial.pipe.actions[s.node][i]) > 1e-9))
      throw Error("The zero-motion solution differed from the support sheet at N" + s.node);
  const structural = station.finalCheck(final.pipe.actions);
  const warnings = [
    ...new Set([
      ...initial.pipe.warnings,
      ...final.pipe.warnings,
      ...final.steel.warnings,
      "Fixed foundations and the seat arms are assumed. The steel load includes self-weight. No deck, live, wind or earthquake load is applied.",
      "N1 and the six equipment supports keep their original boundaries. Their reactions may change. No equipment flexibility or capacity is verified.",
      "Only the operating state is coupled. This static solution does not establish uniqueness, sliding history or the expansion range.",
    ]),
  ];
  return {
    format: "hx201-seat-feedback/1",
    status: "hold",
    verdict: null,
    caseId: "OPE",
    conditionId: baseline.condition,
    layout: braced ? "Braced platform" : "Proposed seats",
    scenario,
    frameSha256: station.frameSha256,
    engine: baseline.engine,
    units: { motion: "m", actions: "global pipe on support, kN and kN·m" },
    history,
    replay,
    equilibrium: final.equilibrium,
    warnings,
    seats: seats.map(({ node, member, positionM }) => ({
      node,
      member,
      positionM,
      initialKn: initial.pipe.actions[node],
      finalKn: final.pipe.actions[node],
      initialOpeningM: initial.pipe.openings[node],
      openingM: final.pipe.openings[node],
      initialContact: initial.pipe.contacts[node],
      contact: final.pipe.contacts[node],
      initialSteelM: initial.steel.motion[node],
      motionM: final.steel.motion[node],
      imposedM: final.motion[node],
    })),
    outsideSteel: baseline.supports
      .filter((s) => s.role !== "steel")
      .map(({ node, tag, role, positionM }) => ({
        node,
        tag,
        role,
        positionM,
        initialKn: initial.pipe.actions[node],
        finalKn: final.pipe.actions[node],
      })),
    structural,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const base = args.find((v) => !v.startsWith("--"));
  if (!base || args.some((v) => ![base, "--braced", "--refined"].includes(v)))
    throw Error("Usage: node feedback.mjs output-prefix [--braced] [--refined]");
  const r = await runFeedback({
    braced: args.includes("--braced"),
    refined: args.includes("--refined"),
    progress: ({ iteration, motionResidualM, forceChangeKn }) =>
      console.error(iteration, motionResidualM, forceChangeKn),
  });
  const html = feedbackView(r);
  writeFileSync(base + ".json", JSON.stringify(r, null, 2) + "\n");
  writeFileSync(base + ".html", html);
  console.log(r.layout, r.history.length, r.replay, r.equilibrium.openNodes);
}
