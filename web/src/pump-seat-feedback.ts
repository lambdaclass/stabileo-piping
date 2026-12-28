import { reviewedPumpCase } from "./nozzle-schedule.ts";
import { evaluate_network_json } from "./wasm/piping_wasm.js";
import { toWasmNetwork } from "./engine.ts";
import {
  DEFAULT_CONSTRAINTS,
  normalizeBundle,
  type PipingNetwork,
  type Vec3,
  type SupportReactionResult,
  type NodeDisplacementResult,
} from "./types.ts";
import { solvePortal, type PortalResult } from "./pump-portal.ts";
import { zeroFriction, type TrialRest } from "./pump-routing.ts";

export type FeedbackInput = {
  network: PipingNetwork;
  pumps: number[];
  rests: TrialRest[];
  portal: PortalResult;
  frictionless: boolean;
};

const max = (v: number[]) => Math.max(...v.map(Math.abs));
const diff = (v: number[], u: number[]) => v.map((x, i) => x - u[i]);
const dot = (x: number[], y: number[]) => x.reduce((s, v, i) => s + v * y[i], 0);
const motionLimitM = 1e-9,
  forceLimitKn = 1e-6,
  maxSolves = 32;

export function seatFeedback(input: FeedbackInput, progress?: (n: number) => void) {
  const { portal, rests, pumps, frictionless } = input;
  const vector = (a?: Vec3): a is Vec3 => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);
  const { conditionId, beam, points } = portal;
  if (
    portal.key !== "opeForceKn" ||
    input.network.conditions.length !== 1 ||
    input.network.conditions[0].id !== conditionId
  )
    throw Error("Select OPE in a single-condition model.");
  if (
    !points.length ||
    points.length !== rests.length ||
    rests.some((s) => s.bearing?.member !== beam.id) ||
    new Set(points.map((p) => p.node)).size !== points.length
  )
    throw Error("All new seats must share a single portal.");
  if (!pumps.length || new Set(pumps).size !== pumps.length) throw Error("Select distinct pumps.");
  const net = frictionless ? zeroFriction(input.network) : structuredClone(input.network);
  const seats = points.map((p) => {
    const n = net.nodes.find((n) => n.id === p.node);
    const rest = rests.find((s) => s.node === p.node);
    if (
      !n ||
      n.support.kind !== "rest" ||
      n.imposedDisplacementM ||
      !rest ||
      !vector(p.force) ||
      !vector(p.position) ||
      max(diff(p.position, n.position)) > 1e-9 ||
      max(diff(p.position, rest.position)) > 1e-9 ||
      net.stressData?.cases?.[conditionId]?.movements?.[p.node]
    )
      throw Error("Seat N" + p.node + " changed or has a prescribed movement.");
    return { node: n, mu: n.support.friction ?? 0 };
  });
  const constraints = {
    ...DEFAULT_CONSTRAINTS,
    stressOptions: { coldSpringFraction: 0 },
    hydraulicOptions: { useFluidProperties: net.fluid.propertyModel !== undefined, includeLossDetails: true },
  };
  let solves = 0;
  function evaluate(q: number[]) {
    solves++;
    progress?.(solves);
    seats.forEach(({ node, mu }, i) => {
      const [x, y, z] = q.slice(i * 3, i * 3 + 3);
      if (![x, y, z].every(Number.isFinite)) throw Error("Non-finite portal motion.");
      // A smooth rest follows only vertical seat motion, with free lateral slip.
      node.imposedDisplacementM = mu > 0 ? [x, y, z] : [0, 0, z];
    });
    const reply = JSON.parse(
      evaluate_network_json(JSON.stringify(toWasmNetwork(net)), JSON.stringify(constraints)),
    );
    if (reply.status !== "ok") throw Error(reply.message || "Pipe solve failed.");
    const raw = reply.data.evaluation.stress;
    const { stress, hydraulics } = normalizeBundle(reply.data).evaluation;
    if (
      raw.converged !== true ||
      !raw.usedNonlinearContact ||
      !hydraulics.converged ||
      raw.frictionEnveloped ||
      raw.solverDiagnostics?.some((d: { severity: string }) => d.severity === "error")
    )
      throw Error("The nonlinear operating solve is incomplete.");
    const set = stress.nozzleLoadSets?.[0];
    if (
      !set ||
      stress.nozzleLoadSets?.length !== 1 ||
      !set.converged ||
      set.conditionId !== conditionId ||
      set.frictionlessRepeat ||
      set.initialStiffnessOnly
    )
      throw Error("Missing simultaneous nozzle loads.");
    const contacts = seats.map(({ node, mu }, i) => {
      // Read raw components so a missing vector or modulus factor cannot
      // acquire a display default from bundle normalization.
      const rows = (raw.reactions as SupportReactionResult[]).filter((r) => r.nodeId === node.id);
      const r = rows[0],
        factor = r?.reactionModulusRatio;
      const motion = (raw.displacements as NodeDisplacementResult[])?.find((d) => d.nodeId === node.id)?.ope
        ?.translationM;
      if (
        rows.length !== 1 ||
        !vector(motion) ||
        !vector(r.opeForceKn) ||
        !vector(r.susForceKn) ||
        (r.susHeldForceKn !== undefined && !vector(r.susHeldForceKn)) ||
        !(factor > 0 && Number.isFinite(factor))
      )
        throw Error("Missing reaction or travel at N" + node.id + ".");
      // OPE in the routing table includes the reporting modulus adjustment.
      // Undo that scaling around held SUS for mechanical equilibrium, never for API 610.
      const held = r.susHeldForceKn ?? r.susForceKn;
      const force = r.opeForceKn.map((v, j) => -held[j] - (v - held[j]) / factor) as Vec3;
      const seatM = q.slice(3 * i, 3 * i + 3);
      const gapM = motion[2] - seatM[2],
        compression = -force[2];
      if (
        ![...motion, ...force, mu].every(Number.isFinite) ||
        mu < 0 ||
        compression < -forceLimitKn ||
        Math.hypot(force[0], force[1]) > mu * Math.max(0, compression) + forceLimitKn ||
        (gapM > motionLimitM && compression > forceLimitKn)
      )
        throw Error("Inconsistent bearing contact at N" + node.id + ".");
      const state = compression > forceLimitKn ? "loaded" : gapM > motionLimitM ? "lifted" : "near zero";
      if (
        solves === 1 &&
        max(
          diff(
            r.opeForceKn,
            points[i].force.map((x) => -x),
          ),
        ) > forceLimitKn
      )
        throw Error("Replayed seat loads differ from the selected route.");
      return {
        node: node.id,
        member: beam.id,
        conditionId,
        seatM,
        pipeM: motion,
        gapM,
        state,
        mu,
        factor,
        heldSusKn: held.map((v) => -v),
        reportedOpeKn: r.opeForceKn.map((v) => -v),
        opeForceKn: force,
        susForceKn: r.susForceKn.map((v) => -v) as Vec3,
      };
    });
    const frame = solvePortal(beam, rests, contacts, "opeForceKn");
    const pumpsOpe = pumps.map((pump) => {
      const e = net.edges.find((e) => e.id === pump);
      const checks = stress.pumpChecks?.filter((c) => c.edgeId === pump);
      const cases = checks?.[0]?.cases?.filter((c) => c.operating) ?? [];
      const loads = set.loads.filter((r) => r.pumpEdgeId === pump && r.operating);
      const bases = set.splitSupportState ? ["held", "installed"] : ["common"];
      if (
        !e ||
        e.kind.kind !== "pump" ||
        checks?.length !== 1 ||
        cases.length !== bases.length ||
        loads.length !== 2 * bases.length ||
        cases.some(
          (c) =>
            c.conditionId !== conditionId ||
            c.frictionlessRepeat ||
            !Number.isFinite(c.table5) ||
            c.passed == null,
        ) ||
        bases.some(
          (b) =>
            cases.filter((c) => c.supportBasis === b).length !== 1 ||
            [e.from, e.to].some((n) => loads.filter((l) => l.basis === b && l.nodeId === n).length !== 1),
        )
      )
        throw Error("Incomplete OPE pump evidence on E" + pump + ".");
      const suction = loads.find((l) => l.nodeId === e.from && l.basis === bases[0])!;
      return {
        pump,
        suction: e.from,
        mzKnm: suction.load.mz,
        basis: suction.basis,
        table5: Math.max(...cases.map((c) => c.table5!)),
        cases: cases.map(c => reviewedPumpCase(c, stress.ignoredBendNodes)),
        loads,
      };
    });
    if (frame.points.some((p, i) => p.node !== points[i].node))
      throw Error("Seat order changed during the portal study.");
    const next = frame.combined.movement.flatMap((m) => m.seatMm.map((x) => x / 1000));
    return {
      contacts,
      pumpsOpe,
      ...(stress.ignoredBendNodes?.length ? { ignoredBendNodes: stress.ignoredBendNodes } : {}),
      next,
      forces: contacts.flatMap((c) => c.opeForceKn),
      portal: frame.combined,
      certificate: stress.certificate,
      warnings: stress.warnings,
      diagnostics: raw.solverDiagnostics,
    };
  }
  let q = points.flatMap(() => [0, 0, 0]);
  // Inverse (second) Broyden update for q - portal(pipe(q)). A full
  // fixed-point step can oscillate when the beam twists under sliding friction.
  let inverse = q.map((_, i) => q.map((_, j): number => (i === j ? 0.35 : 0)));
  const apply = (x: number[]) => inverse.map((row) => dot(row, x));
  let prev: { q: number[]; r: number[] } | undefined, initial: ReturnType<typeof evaluate> | undefined;
  const history: number[] = [];
  while (solves < maxSolves - 1) {
    const a = evaluate(q);
    initial ??= a;
    const r = diff(a.next, q),
      residualM = max(r);
    history.push(residualM);
    if (residualM <= motionLimitM / 10) {
      // Replay the unrelaxed portal motion in a fresh pipe solve. Do not
      // report a small step as convergence unless both interface checks pass.
      const check = evaluate(a.next);
      const forceResidualKn = max(diff(check.forces, a.forces));
      const motionResidualM = max(diff(check.next, a.next));
      if (forceResidualKn <= forceLimitKn && motionResidualM <= motionLimitM)
        return {
          solves,
          history,
          forceResidualKn,
          motionResidualM,
          forceLimitKn,
          motionLimitM,
          initial,
          final: check,
          conditionId,
          frictionless,
          constraints,
          scope:
            "Operating rest feedback only. Unscaled pipe-on-seat forces in global kN, signed reported pipe-on-pump nozzle loads in global kN and kN·m. SUS seats fixed. Other restraints unchanged. Linear isolated portal, no steel weight, capacity assessment or route approval.",
        };
    }
    if (prev) {
      const y = diff(prev.r, r),
        den = dot(y, y);
      if (!(den > 0 && Number.isFinite(den))) break;
      const err = diff(diff(q, prev.q), apply(y));
      inverse = inverse.map((row, i) => row.map((k, j) => k + (err[i] * y[j]) / den));
    }
    prev = { q, r };
    q = apply(r).map((x, i) => q[i] + x);
  }
  throw Error("Pipe and portal did not reach verified operating equilibrium in " + solves + " solves.");
}
export type SeatFeedback = ReturnType<typeof seatFeedback>;
