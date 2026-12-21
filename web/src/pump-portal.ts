import { solve_3d, version } from "./wasm/piping_wasm.js";
import type { RackBeam } from "./bypass-rack.ts";
import type { PortalGeometry } from "./pump-portal-geometry.ts";
import type { Metrics, TrialRest } from "./pump-routing.ts";
import { simpleSpan } from "./pump-seat-beam.ts";
import type { Vec3 } from "./types.ts";

type SeatLoad = NonNullable<Metrics["seatLoads"]>[number];
export type PortalBasis = "opeForceKn" | "susForceKn" | "susHeldForceKn";
type Force = { nodeId: number; fx: number; fy: number; fz: number; mx: number; my: number; mz: number };
type Results = {
  displacements: { nodeId: number; ux: number; uy: number; uz: number; rx: number; ry: number; rz: number }[];
  reactions: Force[];
  elementForces: { elementId: number; myStart: number; myEnd: number }[];
  equilibrium: { equilibriumOk: boolean; residualOk: boolean; relativeResidual: number };
  structuredDiagnostics: { severity: string; message: string }[];
};

const steel = { id: 1, e: 200000, nu: 0.3 };
function properties(id: number, { b, h, tw, tf }: PortalGeometry["section"]) {
  // Sharp corners and thin open plates, in m² and m⁴. Local z is section depth.
  const web = h - 2 * tf;
  const a = 2 * b * tf + tw * web;
  const iy = (b * h ** 3 - (b - tw) * web ** 3) / 12;
  const iz = (2 * tf * b ** 3 + web * tw ** 3) / 12;
  const j = (2 * b * tf ** 3 + web * tw ** 3) / 3;
  if (![a, iy, iz, j].every((v) => Number.isFinite(v) && v > 0)) throw Error("Invalid portal section.");
  return { id, a, iy, iz, j };
}
const node = (id: number, [x, y, z]: Vec3) => ({ id, x, y, z });
const fixed = (nodeId: number) => ({ nodeId, rx: true, ry: true, rz: true, rrx: true, rry: true, rrz: true });
const element = (id: number, nodeI: number, nodeJ: number, sectionId: number) => ({
  id,
  type: "frame",
  nodeI,
  nodeJ,
  sectionId,
  materialId: 1,
});
const action = (r: Force) => [r.fx, r.fy, r.fz, r.mx, r.my, r.mz];

// Isolate a placed three-member portal under one simultaneous set of forces.
// Forces act at pipe elevation. Each rigid arm's moment is r × F at the
// corresponding point on the beam, and the seat motion is u + theta × r.
export function solvePortal(beam: RackBeam, rests: TrialRest[], rows: SeatLoad[], key: PortalBasis) {
  const portal = beam.portal;
  if (!portal) throw Error("This beam needs an isolated I/H portal with two vertical columns.");
  const {
    left,
    right,
    columnLocalY: [localYx, localYy, localYz],
  } = portal;
  const { a, b } = beam,
    dx = b[0] - a[0],
    dy = b[1] - a[1],
    lengthM = Math.hypot(dx, dy);
  if (!(lengthM > 0 && Math.abs(a[2] - b[2]) < 1e-8)) throw Error("Expected a horizontal crossbeam.");
  const selected = rests.filter((s) => s.bearing?.member === beam.id);
  const cases = rows.filter((s) => s.member === beam.id);
  if (
    !selected.length ||
    new Set(cases.map((r) => r.conditionId)).size !== 1 ||
    selected.length !== cases.length ||
    new Set(selected.map((r) => r.node)).size !== selected.length
  )
    throw Error("Choose one complete simultaneous set of seat loads.");
  const seats = selected
    .map(({ node, position }) => {
      const [x, y, z] = position,
        row = cases.find((r) => r.node === node);
      const force = row?.[key];
      if (!force?.every(Number.isFinite) || force.length !== 3)
        throw Error("Missing simultaneous load at N" + node + ".");
      const stationM = ((x - a[0]) * dx + (y - a[1]) * dy) / lengthM;
      if (
        !(
          stationM > 0 &&
          stationM < lengthM &&
          z >= beam.top &&
          Math.abs((x - a[0]) * dy - (y - a[1]) * dx) < 1e-7 * lengthM
        )
      )
        throw Error("Seat N" + node + " does not align with the beam.");
      return { node, position, stationM, offsetM: z - a[2], force };
    })
    .sort((p, q) => p.stationM - q.stationM);
  const points = seats.map((s, i) => {
    if (i > 0 && s.stationM - seats[i - 1].stationM < 1e-6)
      throw Error("Separate the seat stations before solving the portal.");
    return { ...s, frameNode: i + 5 };
  });
  const nodes = [
    node(1, left.base),
    node(2, right.base),
    node(3, a),
    node(4, b),
    ...points.map((s) => node(s.frameNode, [s.position[0], s.position[1], a[2]])),
  ];
  const stations = [0, ...points.map((p) => p.stationM), lengthM];
  const top = [3, ...points.map((p) => p.frameNode), 4];
  const spans = top
    .slice(1)
    .map((to, i) => ({
      ...element(i + 3, top[i], to, 3),
      localYx: -dy / lengthM,
      localYy: dx / lengthM,
      localYz: 0,
    }));
  const columns = [element(1, 1, 3, 1), element(2, 2, 4, 2)].map((m) => ({ ...m, localYx, localYy, localYz }));
  const frame = {
    nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
    materials: { 1: steel },
    sections: {
      1: properties(1, left.section),
      2: properties(2, right.section),
      3: properties(3, portal.section),
    },
    supports: { 1: fixed(1), 2: fixed(2) },
    elements: Object.fromEntries([...columns, ...spans].map((m) => [m.id, m])),
  };
  function solve(verticalOnly: boolean) {
    const loads = points.map(({ force, frameNode: nodeId, offsetM: h }) => {
      const fx = verticalOnly ? 0 : force[0],
        fy = verticalOnly ? 0 : force[1],
        fz = force[2];
      return { type: "nodal", data: { nodeId, fx, fy, fz, mx: -h * fy, my: h * fx, mz: 0 } };
    });
    const out: Results = solve_3d({ ...frame, loads });
    const eq = out.equilibrium;
    if (
      !eq?.equilibriumOk ||
      !eq.residualOk ||
      !(eq.relativeResidual >= 0 && eq.relativeResidual <= 1e-6) ||
      out.structuredDiagnostics.some((d) => d.severity === "error")
    )
      throw Error("Portal equilibrium or stiffness could not be verified.");
    // Reconstruct all six components from the original pipe coordinates
    // independently of the eccentric moments supplied to solve_3d.
    const residual = [0, 0, 0, 0, 0, 0];
    function sum(p: Vec3, [fx, fy, fz, mx = 0, my = 0, mz = 0]: number[]) {
      const [x, y, z] = p.map((v, i) => v - left.base[i]);
      [fx, fy, fz, mx + y * fz - z * fy, my + z * fx - x * fz, mz + x * fy - y * fx].forEach(
        (v, i) => (residual[i] += v),
      );
    }
    const reactions = [left, right].map((side, i) => {
      const r = out.reactions.find((r) => r.nodeId === i + 1);
      if (!r) throw Error("Missing portal base reaction.");
      sum(side.base, action(r));
      return { ...r, sourceNode: side.bottom };
    });
    const movement = points.map((p) => {
      sum(p.position, verticalOnly ? [0, 0, p.force[2]] : p.force);
      const d = out.displacements.find((r) => r.nodeId === p.frameNode);
      if (!d || ![d.ux, d.uy, d.uz, d.rx, d.ry, d.rz].every(Number.isFinite))
        throw Error("Missing portal motion.");
      const rotationRad = [d.rx, d.ry, d.rz],
        beamMm = [d.ux, d.uy, d.uz].map((v) => v * 1000);
      const seatMm = [d.ux + d.ry * p.offsetM, d.uy - d.rx * p.offsetM, d.uz].map((v) => v * 1000);
      return { node: p.node, beamMm, rotationRad, seatMm };
    });
    if (!residual.every((v) => Math.abs(v) <= 1e-6))
      throw Error("Portal reactions do not balance the original pipe loads.");
    const diagram = spans.flatMap((m, i) => {
      const f = out.elementForces.find((f) => f.elementId === m.id);
      if (!f || ![f.myStart, f.myEnd].every(Number.isFinite)) throw Error("Missing crossbeam bending moment.");
      return [
        { stationM: stations[i], momentKnm: f.myStart },
        { stationM: stations[i + 1], momentKnm: f.myEnd },
      ];
    });
    return {
      loads,
      reactions,
      movement,
      residual,
      relativeResidual: eq.relativeResidual,
      diagram,
      peakKnm: Math.max(...diagram.map((d) => Math.abs(d.momentKnm))),
      warnings: out.structuredDiagnostics.filter((d) => d.severity !== "info").map((d) => d.message),
    };
  }
  const simple = simpleSpan(
    lengthM,
    points.map(({ node, stationM, force }) => ({ node, stationM, downKn: -force[2] })),
  );
  return {
    version: version(),
    beam,
    conditionId: cases[0].conditionId,
    key,
    points,
    frame,
    simple,
    vertical: solve(true),
    combined: solve(false),
    scope:
      "Linear isolated portal. Rigid knees, fixed bases, steel E 200 GPa and Poisson ratio 0.30. Sharp I/H profiles with thin-wall torsion. Global XYZ, m, kN and kN·m. Residual about the first base. Crossbeam bending about local y. New seat forces only, applied at pipe elevation. Rigid arms, no steel weight, existing loads, pipe feedback, foundation flexibility or capacity check.",
  };
}
export type PortalResult = ReturnType<typeof solvePortal>;
