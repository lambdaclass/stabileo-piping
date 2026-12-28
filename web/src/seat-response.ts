import * as wasm from "./wasm/piping_wasm.js";
import { toWasmNetwork } from "./engine.ts";
import { sha256Hex } from "./offline/snapshot.ts";
import { rackGravity } from "./structure-exchange-frame.ts";
import { splitMembers, solveSteel } from "./seat-frame.ts";
import { iterateSeats, type SeatStep } from "./seat-iteration.ts";
import { seatLayout, type SeatSettings } from "./seat-layout.ts";
import { checkSheetBasis, momentAt } from "./support-transfer.ts";
import { verifySheetRates } from "./line-stop-input.ts";
import type { PipingNetwork, SupportLoadSheet, SupportSheetRow, Vec3 } from "./types.ts";

type Action = SupportSheetRow["loads"][number];
const digest = (s: string) => sha256Hex(new TextEncoder().encode(s));
const maxId = (obj: object) => Object.keys(obj).reduce((n, k) => Math.max(n, +k), 0);

// A gap normal is compression on the pipe. The two tangential values
// already describe the action on the support in the recorded tangent axes.
export function checkBearing(s: SupportSheetRow, load: Action) {
  const err = Error("Unverified bearing forces at N" + s.nodeId);
  const v = s.verticalSeat;
  if (
    !v ||
    !["open", "closed"].includes(v.operating) ||
    !Number.isFinite(v.operatingOpeningM) ||
    (v.operating === "open" && v.operatingOpeningM! < 0) ||
    !s.gaps?.length ||
    !s.gaps.some((g) => g.gapId === v.gapId && g.operating.status === v.operating)
  )
    throw err;
  const sum = [0, 0, 0, 0, 0, 0];
  for (const g of s.gaps) {
    const a = g.operating,
      mu = g.frictionCoefficient ?? 0;
    if (
      !Number.isFinite(mu) ||
      !Number.isFinite(a.normalKn) ||
      a.unsettled !== false ||
      !["open", "closed"].includes(a.status) ||
      !(a.normalKn >= 0 && mu >= 0) ||
      (a.status === "open" && a.normalKn > 1e-6) ||
      !(Math.hypot(...a.frictionKn) <= mu * a.normalKn + 1e-6)
    )
      throw err;
    for (let i = 0; i < 3; i++) {
      sum[i] -= g.normal[i] * a.normalKn;
      a.frictionKn.forEach((f, j) => {
        sum[i] += f * (g.frictionAxes?.[j]?.[i] ?? 0);
      });
    }
  }
  if (sum.some((x, i) => !(Math.abs(x - load[i]) <= 1e-6))) throw err;
  return { state: v.operating, openingM: v.operating === "open" ? v.operatingOpeningM! : 0, gaps: s.gaps };
}

export function fixedSeatFrame(
  { frame, seats }: Pick<ReturnType<typeof seatLayout>, "frame" | "seats">,
  { bases, eMPa, density }: Omit<SeatSettings, "condition">,
) {
  const supports = Object.fromEntries(
    bases.map((nodeId, i) => [
      i + 1,
      { nodeId, rx: true, ry: true, rz: true, rrx: true, rry: true, rrz: true } as const,
    ]),
  );
  const { nodes, elements, feet } = splitMembers(frame, seats, 4, [0, -1, 0]);
  const model = {
    nodes,
    elements,
    sections: { ...frame.sections },
    materials: { 1: { id: 1, e: eMPa, nu: 0.3 } },
    supports,
  };
  const weight = rackGravity(model, density);
  const sectionId = maxId(frame.sections) + 1,
    ref = frame.sections[Math.min(...Object.keys(frame.sections).map(Number))];
  model.sections[sectionId] = {
    id: sectionId,
    a: 100 * ref.a,
    iy: 100 * ref.iy,
    iz: 100 * ref.iz,
    j: 100 * ref.j,
  };
  let node = maxId(nodes),
    member = maxId(elements);
  const tops = seats.map((s) => {
    const [x, y, z] = s.positionM;
    nodes[++node] = { id: node, x, y, z };
    const arm = {
      id: ++member,
      type: "frame",
      nodeI: feet[s.node],
      nodeJ: node,
      materialId: 1,
      sectionId,
      localYx: 0,
      localYy: -1,
      localYz: 0,
    };
    elements[member] = arm;
    return node;
  });
  const apply = (actions: Action[]) => {
    const applied = tops.map((nodeId, i) => {
      const [fx, fy, fz, mx, my, mz] = actions[i];
      return { type: "nodal", data: { nodeId, fx, fy, fz, mx, my, mz } };
    });
    const steel = solveSteel(
      { ...model, loads: [...applied, ...weight.loads] },
      { maxIterations: 50, tolerance: 1e-8 },
      "Moving seats",
    );
    const motion = new Map(steel.second.displacements.map((d) => [d.nodeId, [d.ux, d.uy, d.uz]]));
    const next = tops.flatMap((id) => motion.get(id) ?? []);
    return { steel, next };
  };
  return { apply, weight, ref, model, tops };
}

export function seatResponse(
  net: PipingNetwork,
  text: string,
  settings: SeatSettings,
  progress?: (s: SeatStep) => void,
) {
  const { seats, external, frame } = seatLayout(net, text);
  const { bases, eMPa, density, condition } = settings;
  const cond = net.conditions[condition];
  if (
    !Number.isInteger(condition) ||
    !cond ||
    ![density, eMPa].every((x) => Number.isFinite(x) && x > 0) ||
    !bases.length ||
    new Set(bases).size !== bases.length ||
    bases.some((n) => !Number.isInteger(n) || !frame.nodes[n])
  )
    throw Error("Check the condition, material and fixed base IDs.");
  const { apply, weight, ref } = fixedSeatFrame({ frame, seats }, settings);
  const indices = new Map(seats.map((s, i) => [s.node, i]));
  const byId = new Map(net.nodes.map((n) => [n.id, n]));
  const order = [...seats, ...external].map((s) => s.node);
  let reference: number[] | undefined;
  const solve = (q: number[]) => {
    const moved = net.nodes.map((n) => {
      const i = indices.get(n.id);
      return i === undefined ? n : { ...n, imposedDisplacementM: q.slice(3 * i, 3 * i + 3) as Vec3 };
    });
    const result = JSON.parse(
      wasm.execute_command_json(
        JSON.stringify({
          command: "supportLoadSheet",
          network: toWasmNetwork({ ...net, nodes: moved }),
          conditionIndex: condition,
          sheetOptions: { occasional: [] },
        }),
      ),
    );
    if (result.status !== "ok") throw Error(result.message ?? "Support solve failed.");
    const sheet: SupportLoadSheet = result.data;
    checkSheetBasis(sheet);
    verifySheetRates(net, sheet);
    const column = sheet.cases.findIndex((c) => c.id === "OPE");
    if (
      column < 0 ||
      sheet.conditionId !== cond.id ||
      !sheet.nonlinearSupports ||
      sheet.supports.length !== order.length
    )
      throw Error("A complete nonlinear operating support sheet is required.");
    const rows = new Map(sheet.supports.map((s) => [s.nodeId, s]));
    const total = [0, 0, 0, 0, 0, 0];
    const actions = order.map((id) => {
      const s = rows.get(id),
        p = byId.get(id)!;
      const a = s?.loads[column];
      if (
        !s ||
        s.supportType !== p.support.kind ||
        !a ||
        a.length !== 6 ||
        !a.every(Number.isFinite) ||
        p.position.some((x, i) => !(Math.abs(x - s.positionM[i]) <= 1e-9))
      )
        throw Error("Invalid action at N" + id);
      [...a.slice(0, 3), ...momentAt(a, p.position, [0, 0, 0])].forEach((x, i) => {
        total[i] += x;
      });
      return a;
    });
    reference ??= total;
    const residual = total.map((x, i) => x - reference![i]);
    if (!residual.every((x, i) => Math.abs(x) <= (i < 3 ? 1e-5 : 1e-4)))
      throw Error("Support reactions no longer balance the fixed-seat load.");
    const contacts = seats.map((s, i) => checkBearing(rows.get(s.node)!, actions[i]));
    const { steel, next } = apply(actions);
    return {
      q,
      next,
      forces: actions.flatMap((a) => a.slice(0, 3)),
      moments: actions.flatMap((a) => a.slice(3)),
      actions,
      contacts,
      residual,
      equilibrium: steel.second.equilibrium,
      b2: steel.b2Factor,
      warnings: [
        ...sheet.warnings,
        ...(steel.second.warnings ?? []),
        ...(steel.second.structuredDiagnostics ?? [])
          .filter((d) => d.severity !== "info")
          .map((d) => d.message),
      ],
    };
  };
  const { initial, final, history, replay } = iterateSeats(
    seats.flatMap(() => [0, 0, 0]),
    solve,
    { progress },
  );
  return {
    format: "moving-seats/1",
    status: "hold",
    verdict: null,
    network: net.name,
    conditionId: cond.id,
    settings,
    engine: wasm.version(),
    networkSha256: digest(JSON.stringify(net)),
    frameSha256: digest(text),
    scope:
      "Static OPE. Raw pipe actions on supports, plant XYZ in kN and kN·m. Motion in metres. Self-weight once, fixed bases, ν 0.3, vertical local Y = −Y, four frame divisions. Weightless arms with 100× properties of section " +
      ref.id +
      ". No capacity, installation or friction history check.",
    steelWeightKn: weight.totalWeightKN,
    history,
    replay,
    residual: final.residual,
    equilibrium: final.equilibrium,
    b2: final.b2,
    warnings: [...new Set([...initial.warnings, ...final.warnings])],
    seats: seats.map((s, i) => ({
      ...s,
      before: initial.actions[i],
      after: final.actions[i],
      beforeContact: initial.contacts[i],
      afterContact: final.contacts[i],
      imposedM: final.q.slice(i * 3, i * 3 + 3),
      motionM: final.next.slice(i * 3, i * 3 + 3),
    })),
    external: external.map((s, i) => ({
      ...s,
      before: initial.actions[i + seats.length],
      after: final.actions[i + seats.length],
    })),
  };
}
export type SeatReport = ReturnType<typeof seatResponse>;
