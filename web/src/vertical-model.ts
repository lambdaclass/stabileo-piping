import { nozzleCases } from "./nozzle-schedule.ts";
import type { NozzleLoad, PipingBundle, PipingNetwork, Vec3 } from "./types.ts";

type Geometry = { shaftAxis?: Vec3; centerM?: Vec3 };

function geometry(network: PipingNetwork, edgeId: number) {
  return (network.stressData?.pumps as Record<string, Geometry> | undefined)?.[edgeId];
}

function vector(v: unknown): v is Vec3 {
  return Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
}

/** Same predicate as api610::shaft_issue. Never infer a shaft from piping direction. */
export function declaredVertical(network: PipingNetwork, edgeId: number) {
  const v = geometry(network, edgeId)?.shaftAxis;
  return vector(v) && v[2] !== 0 && Math.hypot(v[0], v[1]) <= 1e-9 * Math.abs(v[2]);
}

function one<T>(values: T[], name: string): T {
  if (values.length !== 1) throw Error("Missing or ambiguous " + name + ".");
  return values[0];
}

function port(dn: number, v: NozzleLoad["load"]) {
  return { dn, forceKn: [v.fx, v.fy, v.fz], momentKnm: [v.mx, v.my, v.mz] };
}

function inlineGeometry(network: PipingNetwork, edgeId: number) {
  const edge = one(network.edges.filter(e => e.id === edgeId), "pump edge");
  if (edge.kind.kind !== "pump" || !declaredVertical(network, edgeId))
    throw Error("An explicitly vertical pump shaft is required.");
  const node = (id: number) => one(network.nodes.filter(n => n.id === id), "node N" + id);
  const suction = node(edge.from), discharge = node(edge.to);
  const a = suction.position, b = discharge.position;
  const dx = a[0] - b[0], dy = a[1] - b[1], length = Math.hypot(dx, dy);
  if (!vector(a) || !vector(b) || a[2] !== b[2] || !Number.isFinite(length) || !length)
    throw Error("The two flange nodes must be distinct and at the same elevation.");
  const x = dx / length, y = dy / length;
  // Check direction, allowing only floating-point roundoff in the line test.
  const along = (p: Vec3, origin: Vec3, direction: number) => {
    const u = p[0] - origin[0], v = p[1] - origin[1];
    return (u * x + v * y) * direction > 0 &&
      Math.abs(u * y - v * x) <= 32 * Number.EPSILON * Math.hypot(u, v);
  };
  const center = geometry(network, edgeId)?.centerM;
  if (center != null && (!vector(center) || !along(center, a, -1) || !along(center, b, 1)))
    throw Error("The shaft centre must lie between the faces in plan. Offset pumps need separate review.");
  const flange = (n: typeof suction, direction: number, given: number | undefined, fallback: number) => {
    const side = one(network.edges.filter(e => e.id !== edgeId && (e.from === n.id || e.to === n.id)),
      "single attached pipe at N" + n.id);
    const p = node(side.from === n.id ? side.to : side.from).position;
    if (side.kind.kind !== "pipe" || !vector(p) || p[2] !== a[2] || !along(p, n.position, direction) ||
        network.stressData?.sections?.[side.id]?.bendArc)
      throw Error("N" + n.id + " needs a straight horizontal pipe pointing away from its flange.");
    if (given == null && fallback !== side.kind.dn)
      throw Error("The pipe and pump sizes differ at N" + n.id + ". Specify the nozzle DN.");
    const dn = given ?? fallback;
    if (!Number.isSafeInteger(dn) || dn <= 0) throw Error("Invalid nozzle DN at N" + n.id + ".");
    if (n.support.kind !== "anchor" && n.support.kind !== "flexible")
      throw Error("Use the manual review with confirmed equipment weight and loads. Model review needs anchored or flexible casing connections at both flanges.");
    return { nodeId: n.id, dn, dnSource: given == null ? "pump" : "nozzle", support: n.support.kind };
  };
  const angle = Math.atan2(dy, dx) * 180 / Math.PI;
  const azimuth = angle < 0 ? angle + 360 : angle;
  return {
    edgeId, tag: edge.name ?? "", suctionAzimuthDeg: azimuth === 360 ? 0 : azimuth,
    suction: flange(suction, 1, edge.kind.suctionDn, edge.kind.dn),
    discharge: flange(discharge, -1, edge.kind.dischargeDn, edge.kind.dn),
  };
}

/** Keep the two faces together. Cross-check the complete schedule against
 * the solver's independent pump case inventory, including friction repeats. */
export function verticalModel(bundle: PipingBundle, edgeId: number) {
  const pump = inlineGeometry(bundle.network, edgeId);
  const { stress, hydraulics } = bundle.evaluation;
  if (!stress.converged || !hydraulics.converged)
    throw Error("Solve the hydraulics and stress model to convergence first.");
  const cases = one((stress.pumpChecks ?? []).filter(c => c.edgeId === edgeId), "pump check").cases;
  if (!cases?.length || cases.some(c => c.passed != null))
    throw Error("Expected the case list for a shaft outside the horizontal check.");
  const schedule = nozzleCases(bundle);
  const left = [...schedule(pump.suction.nodeId, edgeId)];
  const right = [...schedule(pump.discharge.nodeId, edgeId)];
  const sets = stress.nozzleLoadSets ?? [];
  if (sets.some(s => s.loads.filter(l => l.pumpEdgeId === edgeId).length !== (s.splitSupportState ? 8 : 4)) ||
      sets.reduce((n, s) => n + (s.splitSupportState ? 4 : 2), 0) !== cases.length ||
      left.length !== cases.length || right.length !== cases.length)
    throw Error("Incomplete or unexpected load inventory. Review the nozzle schedule and solve again.");
  const rows = left.map((s, i) => {
    const d = right[i];
    const name = s.id + " · " + s.label + (s.repeat ? " · μ=0" : "");
    if (s.geometryNote) throw Error(s.geometryNote);
    if (s.id !== d.id || s.repeat !== d.repeat || s.operating !== d.operating || s.basis !== d.basis ||
        s.note || d.note || !s.load || !d.load)
      throw Error(name + " · " + (s.note || d.note || "Mismatched faces") + ". Review the nozzle schedule.");
    one(cases.filter(c => c.conditionId === s.id && c.operating === s.operating &&
      c.frictionlessRepeat === s.repeat && c.supportBasis === s.basis), name + " case");
    return {
      conditionId: s.id, frictionlessRepeat: s.repeat, operating: s.operating, basis: s.basis,
      suction: port(pump.suction.dn, s.load), discharge: port(pump.discharge.dn, d.load),
    };
  });
  return { pump, rows };
}
