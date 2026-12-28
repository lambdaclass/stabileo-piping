import { exactPipeOdM } from "./pipe-od.ts";
import type { PipingEdge, PipingNetwork, Vec3 } from "./types.ts";

/** Drawing dimensions. Projection runs along the extraction axis to the outer
 * face of the cap. Branch diameter includes the rim of that cap. */
export type Strainer = {
  kind: "y" | "basket";
  flow: "forward" | "reverse";
  lengthMm: number;
  bodyDiaMm: number;
  branchDiaMm: number;
  projectionMm: number;
  pullMm: number;
  rollDeg: number;
};

export type StrainerFrame = {
  center: Vec3;
  axis: Vec3;
  branch: Vec3;
  cap: Vec3;
  tip: Vec3;
  inlet: Vec3;
  outlet: Vec3;
};

const dimensions = ["lengthMm", "bodyDiaMm", "branchDiaMm", "projectionMm", "pullMm"] as const;
const fields = ["kind", "flow", ...dimensions, "rollDeg"];
const renderable = (metres: number) => Number.isFinite(Math.fround(metres));

export function strainerDeclaration(raw: unknown): Strainer {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
      Object.keys(raw).length !== fields.length || !fields.every(k => Object.hasOwn(raw, k)))
    throw Error("Expected a strainer family, flow direction, five dimensions and roll.");
  const d = raw as Strainer;
  if (d.kind !== "y" && d.kind !== "basket") throw Error("Choose a Y or basket strainer.");
  if (d.flow !== "forward" && d.flow !== "reverse") throw Error("Choose forward or reverse flow.");
  for (const key of dimensions) {
    const mm = d[key];
    // The 3D view stores vertex coordinates in single-precision metres.
    if (!Number.isFinite(mm) || Math.fround(mm / 1000) <= 0 || !renderable(mm / 1000))
      throw Error("Enter a positive, finite strainer dimension in mm for " + key + ".");
  }
  if (!Number.isFinite(d.rollDeg)) throw Error("Enter a finite strainer roll in degrees.");
  const { kind, flow, lengthMm, bodyDiaMm, branchDiaMm, projectionMm, pullMm } = d;
  if (branchDiaMm > bodyDiaMm) throw Error("The branch diameter exceeds the body diameter.");
  // The nearest point on a 45° cap is one projected rim radius closer to the pipe.
  const nearest = kind === "y" ? (projectionMm - branchDiaMm / 2) * Math.SQRT1_2 : projectionMm;
  if (nearest < bodyDiaMm / 2) throw Error("Increase projection until the cap clears the body.");
  return { kind, flow, lengthMm, bodyDiaMm, branchDiaMm, projectionMm, pullMm, rollDeg: d.rollDeg % 360 || 0 };
}

function along(p: Vec3, axis: Vec3, length: number): Vec3 {
  return [p[0] + length * axis[0], p[1] + length * axis[1], p[2] + length * axis[2]];
}

function segment(a: Vec3, b: Vec3) {
  const x = b[0] - a[0], y = b[1] - a[1], z = b[2] - a[2];
  const length = Math.hypot(x, y, z);
  if (!(length > 0 && Number.isFinite(length))) throw Error("Check the run length and end coordinates.");
  const axis: Vec3 = [x / length, y / length, z / length];
  return { axis, length };
}

function extractionAxis(axis: Vec3, spec: Strainer): Vec3 {
  // Project plant +Z onto the cross-section. Use +Y on a vertical line.
  // Positive roll follows the right-hand rule about the declared flow axis.
  const [x, y, z] = axis;
  const plan = Math.hypot(x, y);
  const up: Vec3 = plan ? [-z * x / plan, -z * y / plan, plan] : [0, 1, 0];
  const side: Vec3 = plan ? [y / plan, -x / plan, 0] : [-z, 0, 0];
  const angle = spec.rollDeg * Math.PI / 180;
  const c = Math.cos(angle), s = Math.sin(angle);
  const radial: Vec3 = [up[0] * c + side[0] * s, up[1] * c + side[1] * s, up[2] * c + side[2] * s];
  if (spec.kind === "basket") return radial;
  // At zero roll a Y points equally downstream and down.
  return [(x - radial[0]) * Math.SQRT1_2, (y - radial[1]) * Math.SQRT1_2, (z - radial[2]) * Math.SQRT1_2];
}

/** Validate a proposed installation even before it is assigned to the run.
 * Stations are in plant metres. The inlet and outlet are the two body faces.
 * The pull beyond the cap is a maintenance volume, checked separately. */
export function strainerFrame(net: PipingNetwork, edge: PipingEdge, d: Strainer): StrainerFrame {
  const spec = strainerDeclaration(d);
  const matches = net.edges.filter(e => e.id === edge.id);
  const run = matches[0];
  if (matches.length !== 1 || run.from !== edge.from || run.to !== edge.to ||
      run.kind.kind !== "pipe" || edge.kind.kind !== "pipe" || run.kind.dn !== edge.kind.dn)
    throw Error("Select a single pipe run with unchanged ends and DN.");
  const data = net.stressData;
  if (data?.sections?.[run.id] || data?.inlineComponents?.[run.id] ||
      data?.ciiReducerMidpoints?.some(id => id === run.from || id === run.to) ||
      run.hydraulicData?.fittings?.length || run.hydraulicData?.pumpCurve)
    throw Error("Choose a plain pipe without recorded sections, components, reducers or hydraulic fittings.");

  const od = exactPipeOdM(run.kind.dn);
  const insulation = run.kind.insulationThicknessM ?? 0;
  if (!Number.isSafeInteger(run.kind.dn) || !od || !Number.isFinite(insulation) || insulation < 0)
    throw Error("Check the pipe DN and insulation thickness.");
  if (spec.bodyDiaMm / 1000 <= od + 2 * insulation)
    throw Error("Use a body diameter larger than the pipe OD including insulation.");

  const nodes = new Map(net.nodes.map(n => [n.id, n.position]));
  if (nodes.size !== net.nodes.length) throw Error("Resolve duplicate node IDs first.");
  const position = (id: number): Vec3 => {
    const p = nodes.get(id);
    if (!Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite)) throw Error("Check the coordinates at N" + id + ".");
    return p;
  };
  const forward = spec.flow === "forward";
  const start = forward ? run.from : run.to;
  const end = forward ? run.to : run.from;
  const a = position(start), b = position(end);
  const { axis, length } = segment(a, b);
  const half = length / 2;
  const center = along(a, axis, half);

  // Either the host or the adjacent run can carry an elbow at its 'to' end.
  function available(id: number, corner: Vec3, sign: number) {
    const here = net.edges.filter(e => e.from === id || e.to === id);
    const elbows = here.filter(e => e.to === id && e.kind.kind === "pipe" && (e.kind.bendRadiusM ?? 0) !== 0);
    if (!elbows.length) return half;
    const elbow = elbows[0].kind;
    const radius = elbow.kind === "pipe" ? elbow.bendRadiusM ?? 0 : 0;
    const other = here.find(e => e.id !== run.id);
    if (elbows.length !== 1 || here.length !== 2 || other?.kind.kind !== "pipe" ||
        !Number.isFinite(radius) || radius <= 0)
      throw Error("Check the elbow and adjoining runs at N" + id + ".");
    const { axis: v } = segment(corner, position(other.from === id ? other.to : other.from));
    const cosine = sign * (axis[0] * v[0] + axis[1] * v[1] + axis[2] * v[2]);
    const turn = Math.acos(Math.max(-1, Math.min(1, cosine)));
    return half - radius * Math.tan(turn / 2);
  }

  const y = spec.kind === "y";
  const bodyHalf = spec.lengthMm / 2000;
  const rim = spec.branchDiaMm / 2000 * (y ? Math.SQRT1_2 : 1);
  const projection = spec.projectionMm / 1000;
  // Project the entire installed cylinder onto the run, including the cap rim.
  const before = Math.max(bodyHalf, rim);
  const after = Math.max(bodyHalf, rim + (y ? projection * Math.SQRT1_2 : 0));
  const roundoff = Number.EPSILON * half;
  if (before > available(start, a, -1) + roundoff || after > available(end, b, 1) + roundoff)
    throw Error("The strainer body, branch or cap does not fit on the straight length of E" + run.id + " between the end faces or bend tangencies.");

  const branch = extractionAxis(axis, spec);
  const cap = along(center, branch, projection);
  const tip = along(cap, branch, spec.pullMm / 1000);
  const inlet = along(center, axis, -bodyHalf), outlet = along(center, axis, bodyHalf);
  if (![inlet, outlet, cap, tip].every(p => p.every(renderable)) ||
      inlet.every((x, i) => x === outlet[i]) || cap.every((x, i) => x === tip[i]))
    throw Error("Check the scale of the strainer dimensions and plant coordinates.");
  return { center, axis, branch, cap, tip, inlet, outlet };
}

// The engine never receives these drawing dimensions. An automatic topology
// change cannot decide which of two new runs should own the whole strainer.
export function restoreStrainers(edges: PipingEdge[], target: PipingNetwork) {
  const saved = edges.filter(e => e?.strainer !== undefined);
  if (!saved.length) return;
  const byId = new Map(target.edges.map(e => [e.id,e]));
  if (byId.size !== target.edges.length || new Set(edges.map(e => e.id)).size !== edges.length)
    throw Error("Cannot locate strainers with duplicate run IDs.");
  for (const source of saved) {
    const edge = byId.get(source.id);
    if (!edge || source.kind?.kind !== "pipe" || edge.kind.kind !== "pipe" ||
        source.from !== edge.from || source.to !== edge.to || source.kind.dn !== edge.kind.dn)
      throw Error("E" + source.id + " carries a strainer. Remove it before splitting, rerouting or resizing this run.");
    edge.strainer = strainerDeclaration(source.strainer);
  }
}
