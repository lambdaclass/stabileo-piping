import { sha256Hex } from "./offline/snapshot.ts";
import { exactPipeOdM } from "./pipe-od.ts";
import type { PipingNetwork, Vec3, PumpComponent } from "./types.ts";

export const loadAxes: PumpComponent[] = ["fx", "fy", "fz", "mx", "my", "mz"];
export type LoadLimits = { source: string } & Partial<Record<PumpComponent, number>>;

export function readLimits(value: unknown): LoadLimits {
  const spec = value as LoadLimits;
  if (
    !spec ||
    typeof spec.source !== "string" ||
    !spec.source.trim() ||
    spec.source.trim().length > 160 ||
    /[\u0000-\u001f\u007f]/.test(spec.source)
  )
    throw Error("Provide a source and revision for the component limits.");
  if (Object.keys(spec).some((k) => k !== "source" && !loadAxes.some((a) => a === k)))
    throw Error("Component limits may only use FX, FY, FZ, MX, MY or MZ.");
  const result: LoadLimits = { source: spec.source.trim() };
  for (const axis of loadAxes) {
    if (!Object.hasOwn(spec, axis)) continue;
    const limit = spec[axis];
    if (typeof limit !== "number" || !Number.isFinite(limit) || limit <= 0)
      throw Error(axis.toUpperCase() + " limit must be positive, or leave it blank.");
    result[axis] = limit;
  }
  if (Object.keys(result).length === 1) throw Error("Enter at least one component limit or clear the source.");
  return result;
}

export interface EquipmentSpec {
  limits?: LoadLimits;
  nodeId: number;
  tag: string;
  nozzle: string;
  kind: "exchanger" | "vessel";
  diameterM: number;
  lengthM: number;
  projectionM: number;
  dn: number;
}

export interface EquipmentPort {
  nodeId: number;
  edgeId: number;
  line: string;
  dn: number;
  odM: number;
  face: Vec3;
  outward: Vec3;
}

export type PlacedEquipment = EquipmentSpec &
  EquipmentPort & {
    centre: Vec3;
    axis: Vec3;
    axial: boolean;
  };

export function equipmentPorts(network: PipingNetwork) {
  const nodes = new Map(network.nodes.map((n) => [n.id, n]));
  const degree = new Map<number, number>();
  for (const e of network.edges) for (const id of [e.from, e.to]) degree.set(id, (degree.get(id) ?? 0) + 1);
  const ports = new Map<number, EquipmentPort>();
  for (const e of network.edges) {
    if (e.kind.kind !== "pipe") continue;
    const section = network.stressData?.sections?.[e.id];
    if (section?.bendArc || section?.rigidMassKg != null || network.stressData?.inlineComponents?.[e.id]) continue;
    const dn = e.kind.dn;
    const odM = section ? section.odM : exactPipeOdM(dn);
    if (!Number.isSafeInteger(dn) || dn <= 0 || !odM || !Number.isFinite(odM) || odM <= 0) continue;
    for (const id of [e.from, e.to]) {
      const node = nodes.get(id),
        adjacent = nodes.get(id === e.from ? e.to : e.from);
      if (degree.get(id) !== 1 || !node || !adjacent || node.hydraulic.kind === "tank") continue;
      const face = node.position;
      const diff = face.map((v, i) => adjacent.position[i] - v);
      const len = Math.hypot(...diff);
      if (!Number.isFinite(len) || len < 1e-6) continue;
      const outward = diff.map((v) => v / len) as Vec3;
      // Straight radial or axial nozzles. Do not silently flatten a slope.
      if (Math.abs(diff[2]) > 1e-9 && Math.hypot(diff[0], diff[1]) > 1e-9) continue;
      ports.set(id, {
        nodeId: id,
        edgeId: e.id,
        dn,
        odM,
        face: [...face],
        outward,
        line: e.lineSpec?.number ?? "",
      });
    }
  }
  return ports;
}

function label(value: unknown, name: string) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 48 || /[\u0000-\u001f\u007f]/.test(value))
    throw Error(name + " must be a single line of 1–48 characters.");
  return value.trim();
}

export function equipmentSpec(raw: unknown): EquipmentSpec {
  const s = raw as EquipmentSpec;
  if (
    !s ||
    !Number.isSafeInteger(s.nodeId) ||
    !Number.isSafeInteger(s.dn) ||
    s.dn <= 0 ||
    (s.kind !== "vessel" && s.kind !== "exchanger")
  )
    throw Error("Invalid equipment entry. Remove it or choose a valid terminal.");
  const { nodeId, kind, dn, diameterM, lengthM, projectionM } = s;
  if (
    ![diameterM, lengthM, projectionM].every(Number.isFinite) ||
    diameterM < 0.1 ||
    diameterM > 30 ||
    lengthM < 0.1 ||
    lengthM > 100 ||
    projectionM < 0.05 ||
    projectionM > 5
  )
    throw Error("Use a shell Ø of 100–30,000 mm, length 100–100,000 mm and projection 50–5,000 mm.");
  return {
    nodeId,
    kind,
    dn,
    diameterM,
    lengthM,
    projectionM,
    tag: label(s.tag, "Equipment tag"),
    nozzle: label(s.nozzle, "Nozzle ID"),
    ...(s.limits !== undefined ? { limits: readLimits(s.limits) } : {}),
  };
}

function place(spec: EquipmentSpec, p?: EquipmentPort): PlacedEquipment {
  if (!p) throw Error("N" + spec.nodeId + " needs a horizontal or vertical pipe end. Review its connection.");
  if (p.dn !== spec.dn)
    throw Error(
      "N" + spec.nodeId + " is now DN" + p.dn + ". Confirm the changed nozzle size by editing this connection.",
    );
  if (spec.diameterM <= p.odM || spec.lengthM <= p.odM)
    throw Error("Shell diameter and length must exceed the nozzle OD.");
  const vertical = Math.abs(p.outward[2]) > 0.5;
  const axial = vertical === (spec.kind === "vessel");
  const axis: Vec3 = spec.kind === "vessel" ? [0, 0, 1] : vertical ? [1, 0, 0] : [...p.outward];
  const r = spec.diameterM / 2;
  const reach = spec.projectionM + (axial ? spec.lengthM / 2 + r / 2 : r);
  const centre = p.face.map((x, i) => x - p.outward[i] * reach) as Vec3;
  return { ...spec, ...p, centre, axis, axial };
}

// A stale nozzle must not prevent a model from opening or make the rest
// of the register inaccessible. Apply and export require all entries to resolve.
export function inspectEquipment(network: PipingNetwork, rows: unknown[], ports = equipmentPorts(network)) {
  const tags = new Map<string, number>(),
    nodes = new Map<number, number>();
  const errors = new Map<number, string>();
  const specs = rows.map((row, i) => {
    try {
      const s = equipmentSpec(row);
      const tag = s.tag.toUpperCase();
      const dupe = (prev: number | undefined, msg: string) => {
        if (prev !== undefined) {
          errors.set(i, msg);
          errors.set(prev, msg);
        }
      };
      dupe(tags.get(tag), "Duplicate equipment tag " + s.tag + ".");
      dupe(nodes.get(s.nodeId), "N" + s.nodeId + " already has a nozzle.");
      tags.set(tag, i);
      nodes.set(s.nodeId, i);
      return s;
    } catch (e) {
      errors.set(i, (e as Error).message);
    }
  });
  const placed = new Map<number, PlacedEquipment>();
  specs.forEach((s, i) => {
    if (!s || errors.has(i)) return;
    try {
      placed.set(s.nodeId, place(s, ports.get(s.nodeId)));
    } catch (e) {
      errors.set(i, (e as Error).message);
    }
  });
  return { placed, errors, specs };
}

export function layoutEquipment(network: PipingNetwork) {
  const rows = network.plantEquipment;
  return Array.isArray(rows) && rows.length
    ? inspectEquipment(network, rows).placed
    : new Map<number, PlacedEquipment>();
}

export function equipmentCsv(network: PipingNetwork, rows: unknown[]) {
  const { placed, errors } = inspectEquipment(network, rows);
  if (errors.size) throw Error([...errors.values()][0]);
  const sha = sha256Hex(new TextEncoder().encode(JSON.stringify(network)));
  const header = [
    "Network",
    "Equipment",
    "Type",
    "Nozzle",
    "Node",
    "Run",
    "Line number",
    "DN",
    "Nozzle OD (mm)",
    "Shell OD (mm)",
    "Shell length (mm)",
    "Projection (mm)",
    ...["Face", "Shell centre"].flatMap((s) => ["X", "Y", "Z"].map((a) => s + " " + a + " (m)")),
    ...["Nozzle outward", "Shell axis"].flatMap((s) => ["X", "Y", "Z"].map((a) => s + " " + a)),
    "Scope",
    "Network SHA-256",
  ];
  const data = Array.from(placed.values(), (r) => [
    network.name,
    r.tag,
    r.kind,
    r.nozzle,
    r.nodeId,
    r.edgeId,
    r.line,
    r.dn,
    ...[r.odM, r.diameterM, r.lengthM, r.projectionM].map((v) => Number((v * 1000).toFixed(6))),
    ...[...r.face, ...r.centre, ...r.outward, ...r.axis].map((v) => Number(v.toFixed(9))),
    "Layout only. No nozzle load or capacity check.",
    sha,
  ]);
  const cell = (v: string | number) =>
    typeof v === "number" ? String(v) : '"' + (/^[\s]*[=+@-]/.test(v) ? "'" : "") + v.replace(/"/g, '""') + '"';
  return [header, ...data].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}
