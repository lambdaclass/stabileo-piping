import * as wasm from "./wasm/piping_wasm.js";
import { toWasmNetwork } from "./engine.ts";
import { checkSheetBasis, momentAt } from "./support-transfer.ts";
import { verifySheetRates } from "./line-stop-input.ts";
import type { PipingNetwork, SupportLoadSheet } from "./types.ts";
import { checkThermalInput } from "./project-thermal.ts";
import { seatLayout } from "./seat-layout.ts";
import { fixedSeatFrame } from "./seat-response.ts";
import { coupledFrame, STUB } from "./seat-coupling.ts";
import type { RackReview } from "./rack-coupling.ts";

function execute<T>(command: string, net: PipingNetwork, params: object): T {
  const r = JSON.parse(
    wasm.execute_command_json(JSON.stringify({ command, network: toWasmNetwork(net), ...params })),
  );
  if (r.status !== "ok") throw Error(r.message || "Analysis failed.");
  return r.data;
}
export type SpringOptions = { conditionIndex: number; node: number; k: number; kr: number; source: string };
const positive = (x: number) => Number.isFinite(x) && x > 0;
export function projectSpring(net: PipingNetwork, options: SpringOptions) {
  const { conditionIndex, node, k, kr, source } = options;
  const anchor = net.nodes.find((n) => n.id === node);
  if (
    !net.conditions[conditionIndex] ||
    anchor?.support.kind !== "anchor" ||
    !positive(k) ||
    !positive(kr) ||
    !source.trim()
  )
    throw Error("Choose an anchor and specify both positive rates and their source.");
  if (
    anchor.imposedDisplacementM ||
    Object.values(net.stressData?.cases ?? {}).some((c) => c.movements?.[node]) ||
    ["fixedDofs", "oneWayDofs", "bilinearStops", "snubbers", "guideStops"].some(
      (key) => (net.stressData?.[key] as Record<string, unknown> | undefined)?.[node] != null,
    )
  )
    throw Error("This anchor has prescribed motion or additional restraints.");
  const trial = structuredClone(net);
  trial.nodes.find((n) => n.id === node)!.support = {
    kind: "flexible",
    kTransKnM: [k, k, k],
    kRotKnmRad: [kr, kr, kr],
  };
  function solve(n: PipingNetwork) {
    const s = execute<SupportLoadSheet>("supportLoadSheet", n, {
      conditionIndex,
      sheetOptions: { occasional: [] },
    });
    checkSheetBasis(s);
    verifySheetRates(n, s);
    const byId = new Map(s.supports.map((r) => [r.nodeId, r]));
    const supports = n.nodes.filter((p) => p.support.kind !== "free");
    if (
      s.conditionId !== n.conditions[conditionIndex].id ||
      byId.size !== supports.length ||
      s.supports.length !== supports.length
    )
      throw Error("Incomplete support sheet.");
    function actions(id: string) {
      const i = s.cases.findIndex((c) => c.id === id);
      return supports.map((p) => {
        const row = byId.get(p.id),
          a = row?.loads[i];
        if (
          !row ||
          row.supportType !== p.support.kind ||
          !a ||
          a.length !== 6 ||
          !a.every(Number.isFinite) ||
          p.position.some((x, j) => !(Math.abs(x - row.positionM[j]) <= 1e-9))
        )
          throw Error("Invalid " + id + " action at N" + p.id);
        return { node: p.id, action: a, total: [...a.slice(0, 3), ...momentAt(a, p.position, [0, 0, 0])] };
      });
    }
    return { SUS: actions("SUS"), OPE: actions("OPE"), warnings: s.warnings ?? [] };
  }
  const a = solve(net),
    b = solve(trial);
  const cases = (["OPE", "SUS"] as const).map((id) => {
    const residual = Array<number>(6).fill(0);
    const rows = a[id].map((from, i) => {
      const to = b[id][i];
      if (from.node !== to.node) throw Error("Support identity changed.");
      from.total.forEach((x, j) => (residual[j] += to.total[j] - x));
      const delta = to.action.map((x, j) => x - from.action[j]);
      return {
        node: from.node,
        original: from.action,
        trial: to.action,
        delta,
        changeKn: Math.hypot(...delta.slice(0, 3)),
      };
    });
    if (!residual.every((v, i) => Math.abs(v) <= (i < 3 ? 1e-5 : 1e-4)))
      throw Error(id + " resultant changed. Check the load basis.");
    const motion = rows.find((r) => r.node === node)!.trial.map((x, j) => x / (j < 3 ? k : kr));
    return { id, residual, motion, rows: rows.sort((x, y) => y.changeKn - x.changeKn) };
  });
  return {
    format: "project-spring/1" as const,
    status: "hold" as const,
    verdict: null,
    options,
    cases,
    warnings: [...new Set([...a.warnings, ...b.warnings])],
    limitations: [
      "Raw pipe loads on supports in global axes (kN, kN·m). SUS and OPE are separate totals. No hot reaction factor applied.",
      "One anchor replaced by independent, identical springs on all three translation axes and all three rotation axes. Motion in m and rad. No foundation interaction or capacity check.",
      "The stated stiffness source is unverified.",
    ],
  };
}

export type CycleOptions = { stepsPerLeg: number; cycles: number; conditionIndex: number };
export type MovingOptions = CycleOptions & { eMPa: number; density: number; bases: number[]; shear: number };
export function projectMoving(net: PipingNetwork, text: string, options: MovingOptions) {
  const { stepsPerLeg, cycles, conditionIndex, bases, eMPa, density, shear } = options;
  const layout = seatLayout(net, text);
  const conditionId = net.conditions[conditionIndex]?.id;
  if (
    !conditionId ||
    ![density, eMPa, shear].every(positive) ||
    !bases.length ||
    new Set(bases).size !== bases.length ||
    bases.some((id) => !Number.isInteger(id) || !layout.frame.nodes[id]) ||
    !Number.isInteger(stepsPerLeg) ||
    stepsPerLeg < 2 ||
    stepsPerLeg > 32 ||
    !Number.isInteger(cycles) ||
    cycles < 1 ||
    cycles > 4
  )
    throw Error("Check the fixed base IDs, material, shear stiffness and cycle settings.");
  checkThermalInput(net, options);
  const { model, tops, weight } = fixedSeatFrame(layout, options);
  const stubs = layout.external.map((s) => ({
    node: s.node,
    positionM: net.nodes.find((n) => n.id === s.node)!.position,
  }));
  const { frame, nodeOf } = coupledFrame(
    { ...model, loads: weight.loads },
    Object.fromEntries(layout.seats.map((s, i) => [s.node, tops[i]])),
    stubs,
    [0, -1, 0],
  );
  const attachments = Object.entries(nodeOf).map(([key, rackNode]) => ({ pipeNode: +key, rackNode }));
  const study = {
    frame,
    attachments,
    frictionStepsPerLeg: stepsPerLeg,
    frictionCycles: cycles,
    tangentialStiffnessKnM: shear,
  };
  const r = execute<RackReview>("reviewRackCoupling", net, { conditionId, study });
  const h = r.frictionHistory;
  if (
    !h ||
    r.conditionId !== conditionId ||
    h.cycles !== cycles ||
    h.stepsPerLeg !== stepsPerLeg ||
    h.steps.length !== 1 + 2 * cycles * stepsPerLeg ||
    r.cases.length !== 1 + 2 * cycles
  )
    throw Error("Incomplete coupled cycle history.");
  const cases = r.cases.map((c, i) => {
    const map = new Map(c.connections.map((s) => [s.pipeNode, s]));
    if (
      c.label !== (i === 0 ? "SUS" : i % 2 ? "OPE" : "RETURN") ||
      map.size !== attachments.length ||
      c.connections.length !== map.size ||
      ![
        c.maxForceResidualKn,
        c.maxMomentResidualKnm,
        c.maxTranslationResidualM,
        c.maxRotationResidualRad,
      ].every((x, j) => Number.isFinite(x) && x >= 0 && x <= (j < 2 ? 1e-5 : 1e-7)) ||
      attachments.some((a) => {
        const s = map.get(a.pipeNode);
        return (
          !s ||
          s.rackNode !== a.rackNode ||
          [s.seatMotion, s.onRack, s.onPipe].some((v) => v.length !== 6 || !v.every(Number.isFinite))
        );
      })
    )
      throw Error("Incomplete connections or excessive residuals at " + c.label);
    return { ...c, seats: layout.seats.map((s) => map.get(s.node)!) };
  });
  const changes = h.steps.flatMap((s, step) =>
    s.contacts
      .filter((c) => c.refinedState != null || c.refinedFace != null)
      .map((c) => ({
        step,
        node: c.pipeNode,
        factor: s.factor,
        original: c.face + " · " + c.state,
        refined: (c.refinedFace ?? c.face) + " · " + (c.refinedState ?? c.state),
      })),
  );
  if (h.contactChangedOnRefinement !== changes.length > 0) throw Error("Missing contact refinement detail.");
  return {
    format: "project-moving/1" as const,
    changes,
    status: "hold" as const,
    verdict: null,
    options,
    seats: layout.seats,
    external: layout.external,
    stub: STUB,
    history: h,
    cases,
    warnings: r.warnings,
    limitations: [
      "Linear steel with self-weight, fixed bases and unverified material properties. No P-Delta or capacity check.",
      "Beam seats use stiff weightless arms. Truss members use released frames. Other supports use separate near-rigid stubs.",
      "Friction history uses an assumed tangential stiffness. Review refinement and all contact changes.",
    ],
  };
}
