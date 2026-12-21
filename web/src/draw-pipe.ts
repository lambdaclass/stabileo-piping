import { segmentAxis } from "./pipe-sketch.ts";
import { Vector3 } from "three";
import type { PipingNetwork, PipingEdge, Vec3 } from "./types.ts";
import { pipeSpans } from "./bypass-pipe-clearance.ts";
import { relocationClearance } from "./relocation-clearance.ts";
import { exactPipeOdM } from "./pipe-od.ts";
import type { RouteRack } from "./bypass-rack.ts";
import type { Envelope } from "./envelopes.ts";

export type DrawRequest = {
  from: number;
  to: number | Vec3;
  viaZ?: number;
  demandLps?: number;
  corners?: Vec3[];
  customBendK?: number;
};
export type DrawTrial = {
  network: PipingNetwork;
  runs: PipingEdge[];
  order: string;
  length: number;
  radius: number;
  points: Vec3[];
  path: Vec3[][];
  warnings: string[];
  conflicts: string[];
};

const vector = (p: Vec3) => new Vector3(...p);
const tol = 1e-7;
const orders = ["XYZ", "XZY", "YXZ", "YZX", "ZXY", "ZYX"];

function endpoint(net: PipingNetwork, id: number) {
  const node = net.nodes.find((n) => n.id === id);
  if (!node) throw Error("Unknown node N" + id);
  const links = net.edges.filter((e) => e.from === id || e.to === id);
  if (!links.length || links.length > 2)
    throw Error("Choose an open end or a straight pipe station at N" + id + ".");
  const axes = links.map((e) => {
    const far = net.nodes.find((n) => n.id === (e.from === id ? e.to : e.from))!;
    return vector(far.position).sub(vector(node.position)).normalize();
  });
  if (links.some((e) => e.kind.kind === "pipe" && e.to === id && e.kind.bendRadiusM))
    throw Error("N" + id + " is a bend. Split a straight run for the tie-in.");
  if (links.length === 2 && (links.some((e) => e.kind.kind !== "pipe") || axes[0].dot(axes[1]) > -1 + tol))
    throw Error("N" + id + " needs a straight through run. Do not branch at a corner or occupied port.");
  const edge = links[0];
  const diameter = (e: PipingEdge) =>
    e.kind.kind === "pump" ? ((id === e.from ? e.kind.suctionDn : e.kind.dischargeDn) ?? e.kind.dn) : e.kind.dn;
  if (
    links.some(
      (e) =>
        diameter(e) !== diameter(edge) || e.kind.schedule !== edge.kind.schedule || e.material !== edge.material,
    )
  )
    throw Error("Review section or material changes at N" + id + " before connecting.");
  return {
    node,
    edge,
    dn: diameter(edge),
    check: (p: Vec3) => {
      const dir = vector(p).sub(vector(node.position)).normalize();
      const dot = dir.dot(axes[0]);
      if (links.length === 2 && Math.abs(dot) > tol)
        throw Error("Branch perpendicular to the run at N" + id + ".");
      if (links.length === 1 && edge.kind.kind !== "pump" && dot > -1 + tol)
        throw Error("Continue along the open axis at N" + id + ".");
      if (edge.kind.kind === "pump" && dot > 1 - tol) throw Error("The pipe would enter the pump at N" + id + ".");
    },
  };
}

export function drawOptions(net: PipingNetwork, req: DrawRequest, rack?: RouteRack, volumes: Envelope[] = []) {
  const ids = new Set(net.nodes.map((n) => n.id)),
    edges = new Set(net.edges.map((e) => e.id));
  if (ids.size !== net.nodes.length || edges.size !== net.edges.length)
    throw Error("Resolve duplicate IDs before drawing.");
  for (const [k, v] of Object.entries(net.stressData ?? {})) {
    if (
      v != null &&
      k !== "pumps" &&
      k !== "corrosionAllowanceM" &&
      (typeof v !== "object" || Object.keys(v).length)
    )
      throw Error("Review recorded stress data before adding a connection (" + k + ").");
  }
  if (req.corners && req.viaZ != null) throw Error("Manual corners cannot be combined with a routing elevation.");
  if (
    req.corners &&
    (req.corners.length > 99 || req.corners.some((p) => p.length !== 3 || !p.every(Number.isFinite)))
  )
    throw Error("Use up to 100 runs with finite coordinates.");
  const a = endpoint(net, req.from);
  const b = typeof req.to === "number" ? endpoint(net, req.to) : undefined;
  const start = a.node.position,
    end = b?.node.position ?? (req.to as Vec3);
  if (![...start, ...end, req.viaZ ?? 0, req.demandLps ?? 0].every(Number.isFinite) || (req.demandLps ?? 0) < 0)
    throw Error("Enter finite coordinates and a nonnegative demand.");
  if (b && req.demandLps) throw Error("Existing nodes retain their boundary conditions.");
  if (vector(start).distanceTo(vector(end)) < tol) throw Error("Choose a different endpoint.");
  if (!b && net.nodes.some((n) => vector(n.position).distanceTo(vector(end)) < tol))
    throw Error("This point coincides with a node. Snap to its ID to connect.");
  const { edge, dn } = a,
    k = edge.kind;
  if (!exactPipeOdM(dn)) throw Error("Unknown outside diameter.");
  if (b && (dn !== b.dn || k.schedule !== b.edge.kind.schedule || edge.material !== b.edge.material))
    throw Error("This connection would need a transition. Match size, schedule and material first.");
  const radius = 0.0015 * dn,
    trials: DrawTrial[] = [],
    errors = new Set<string>();
  const seen = new Set<string>();
  for (const order of req.corners ? [""] : orders) {
    const points: Vec3[] = [start];
    const add = (axis: number, v: number) => {
      const p = points[points.length - 1];
      if (p[axis] === v) return;
      const next: Vec3 = [...p];
      next[axis] = v;
      points.push(next);
    };
    if (req.viaZ != null) add(2, req.viaZ);
    for (const axis of order)
      if (axis !== "Z" || req.viaZ == null) add("XYZ".indexOf(axis), end["XYZ".indexOf(axis)]);
    if (req.corners) points.push(...req.corners, end);
    else add(2, end[2]);
    const key = JSON.stringify(points);
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const directions = points.slice(1).map((p, i) => {
        const axis = segmentAxis(points[i], p);
        if (i > 0 && axis === segmentAxis(points[i - 1], points[i]))
          throw Error("Choose a different axis at each corner.");
        if (points.slice(0, i + 1).some((q) => vector(q).distanceTo(vector(p)) < tol))
          throw Error("Do not return to an earlier corner.");
        return vector(p).sub(vector(points[i])).normalize();
      });
      const angles = directions.slice(1).map((d, i) => Math.acos(Math.min(1, Math.max(-1, d.dot(directions[i])))));
      const trims = angles.map((theta) => radius * Math.tan(theta / 2));
      const custom = angles.map((theta) => Math.abs(theta - Math.PI / 2) > 1e-7);
      if (custom.some(Boolean) && (!Number.isFinite(req.customBendK) || req.customBendK! < 0))
        throw Error("Enter a loss K for each non-90° turn, or use a level run.");
      a.check(points[1]);
      b?.check(points[points.length - 2]);
      const network = { ...net, nodes: [...net.nodes], edges: [...net.edges] };
      const runs: PipingEdge[] = [],
        axes: string[] = [];
      let from = req.from,
        length = 0;
      let nextNode = net.nodes.reduce((m, n) => Math.max(m, n.id), 0);
      let nextEdge = net.edges.reduce((m, e) => Math.max(m, e.id), 0);
      for (let i = 1; i < points.length; i++) {
        const p = points[i],
          prev = points[i - 1],
          last = i === points.length - 1;
        const axis = segmentAxis(prev, p);
        axes.push(axis);
        const leg = vector(p).distanceTo(vector(prev));
        if (leg - (trims[i - 2] ?? 0) - (trims[i - 1] ?? 0) < 0.15 - 1e-9)
          throw Error("Leave at least 150 mm of straight pipe after elbow trims.");
        length += leg;
        const to = last && b ? b.node.id : ++nextNode;
        if (nextNode > 0xffffffff || ++nextEdge > 0xffffffff) throw Error("No free model ID.");
        if (!last || !b) {
          if (!last && net.nodes.some((n) => vector(n.position).distanceTo(vector(p)) < tol))
            throw Error("Elbow overlaps an existing station.");
          network.nodes.push({
            id: to,
            position: p,
            support: { kind: "free" },
            hydraulic: { kind: "junction", demandM3S: last ? (req.demandLps ?? 0) / 1000 : 0 },
          });
        }
        const run: PipingEdge = {
          id: nextEdge,
          from,
          to,
          material: edge.material,
          kind: {
            kind: "pipe",
            dn,
            schedule: k.schedule,
            roughnessM: k.kind === "pipe" ? k.roughnessM : 4.5e-5,
            ...(k.kind === "pipe"
              ? { insulationThicknessM: k.insulationThicknessM, insulationDensityKgM3: k.insulationDensityKgM3 }
              : {}),
            ...(!last ? { bendRadiusM: radius } : {}),
            ...(custom[i - 1] ? { minorLossK: req.customBendK } : {}),
          },
          ...(!last && !custom[i - 1]
            ? { hydraulicData: { fittings: [{ kind: "elbow90" as const, radiusRatio: 1.5 }] } }
            : {}),
        };
        runs.push(run);
        network.edges.push(run);
        from = to;
      }
      const spans = pipeSpans(network, runs, 0, () => 0).filter((s) => s.selected);
      if (spans.filter((s) => s.bendNode != null).length !== 2 * (runs.length - 1))
        throw Error("The bend tangencies do not fit.");
      const { hits, warnings } = relocationClearance(
        { network, affected: runs, contacts: new Set(), ports: new Set() },
        [0, 0, 0],
        volumes,
        rack,
        true,
      );
      if (
        warnings.some(
          (w) =>
            w.startsWith("Incomplete") ||
            w.startsWith("Unknown") ||
            w.startsWith("No rounded") ||
            w.startsWith("Invalid ") ||
            w.includes("rack members omitted"),
        )
      )
        throw Error(warnings.join(" "));
      if ([a, b].some((t) => t?.edge.kind.kind === "pump"))
        warnings.push("Verify nozzle direction and body clearance with the vendor.");
      if (custom.some(Boolean))
        warnings.push(
          "User K = " + req.customBendK + " per non-90° bend. Verify fitting losses and available bend angles.",
        );
      trials.push({
        network,
        runs,
        order: axes.join(" → "),
        length: length - angles.reduce((sum, theta, i) => sum + 2 * trims[i] - radius * theta, 0),
        radius,
        points,
        path: spans.map((s) => s.points.map((p) => p.toArray())),
        warnings,
        conflicts: hits,
      });
    } catch (e) {
      errors.add(e instanceof Error ? e.message : String(e));
    }
  }
  if (!trials.length) throw Error([...errors].join(" "));
  return trials.sort((a, b) => a.conflicts.length - b.conflicts.length);
}
