import * as wasm from "./wasm/piping_wasm.js";
import type { bareFrame } from "./structure-exchange-frame.ts";
import type { Vec3 } from "./types.ts";

const MAX_RELATIVE_RESIDUAL = 1e-6;
export type Geometry = Pick<ReturnType<typeof bareFrame>, "nodes" | "elements" | "sections">;
export type Seat = { node: number; member: number; fraction: number };
const xyz = (n: Geometry["nodes"][number]) => [n.x, n.y, n.z];
type StructuralResult = {
  equilibrium: { residualOk: boolean; equilibriumOk: boolean; relativeResidual: number };
  structuredDiagnostics?: { severity: string; message: string }[];
  warnings?: string[];
  displacements: { nodeId: number; ux: number; uy: number; uz: number }[];
};

// Subdivide the actual members at each seat before adding weightless arms.
export function splitMembers(frame: Geometry, seats: Seat[], segments: number, localY: Vec3) {
  const nodes = structuredClone(frame.nodes),
    elements: Geometry["elements"] = {},
    feet: Record<number, number> = {},
    origin: Record<number, number> = {};
  let node = Math.max(...Object.keys(nodes).map(Number)),
    id = Math.max(...Object.keys(frame.elements).map(Number));
  for (const e of Object.values(frame.elements)) {
    const a = xyz(frame.nodes[e.nodeI]),
      b = xyz(frame.nodes[e.nodeJ]);
    const mine = seats.filter((s) => s.member === e.id);
    if (e.type !== "frame" && mine.length)
      throw Error("M" + e.id + " is a truss member and cannot carry a pipe seat.");
    const cuts: { t: number; seat?: number }[] = mine.map((s) => ({ t: s.fraction, seat: s.node }));
    if (e.type === "frame")
      for (let k = 1; k < segments; k++)
        if (!cuts.some((c) => Math.abs(c.t - k / segments) < 1e-9)) cuts.push({ t: k / segments });
    cuts.sort((p, q) => p.t - q.t);
    const vertical = Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-9;
    const axis = vertical ? { localYx: localY[0], localYy: localY[1], localYz: localY[2] } : {};
    let left = e.nodeI,
      span = e.id;
    for (const { t, seat } of cuts) {
      const [x, y, z] = a.map((v, i) => v + t * (b[i] - v));
      nodes[++node] = { id: node, x, y, z };
      if (seat !== undefined) feet[seat] = node;
      elements[span] = { ...e, ...axis, id: span, nodeI: left, nodeJ: node };
      origin[span] = e.id;
      left = node;
      span = ++id;
    }
    elements[span] = { ...e, ...axis, id: span, nodeI: left, nodeJ: e.nodeJ };
    origin[span] = e.id;
  }
  return { nodes, elements, feet, origin };
}

/** Linear and P-Delta solve. Any unresolved result rejects the scenario. */
export function solveSteel(
  input: unknown,
  { maxIterations, tolerance }: { maxIterations: number; tolerance: number },
  name: string,
) {
  const fail = (why: string) => {
    throw Error(name + ": " + why + " Result rejected.");
  };
  const sound = (r: StructuralResult, order: string) => {
    const q = r.equilibrium;
    if (!q?.residualOk || !q.equilibriumOk || !(q.relativeResidual <= MAX_RELATIVE_RESIDUAL))
      fail("unresolved " + order + " equilibrium.");
    if ((r.structuredDiagnostics ?? []).some((d) => d.severity === "error")) fail(order + " solver error.");
  };
  const linear = wasm.solve_3d(input);
  sound(linear, "linear");
  const p: {
    converged: boolean;
    isStable: boolean;
    b2Factor: number;
    iterations: number;
    results: StructuralResult;
  } = JSON.parse(wasm.solve_pdelta_3d(JSON.stringify(input), maxIterations, tolerance));
  if (!p.converged || !p.isStable || !Number.isFinite(p.b2Factor)) fail("no stable P-Delta solution.");
  sound(p.results, "second-order");
  return { linear, second: p.results, iterations: p.iterations, b2Factor: p.b2Factor };
}
