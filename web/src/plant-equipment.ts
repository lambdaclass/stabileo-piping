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

export const compressorDirections = ["axial+", "axial-", "left", "right", "top", "bottom"] as const;
export interface CompressorLayout {
  /** Horizontal casing axis, measured from +X toward +Y in the plant. */
  axisDeg: number;
  /** Signed radial nozzle station relative to the casing centre. Zero for either end. */
  stationM: number;
  /** Outward from the casing. Left is global +Z crossed with the casing axis. */
  direction: typeof compressorDirections[number];
}

function readCompressor(c?: CompressorLayout): CompressorLayout {
  if (!c || !Number.isFinite(c.axisDeg) || c.axisDeg < 0 || c.axisDeg >= 360 ||
      !Number.isFinite(c.stationM) || !compressorDirections.includes(c.direction) ||
      Object.keys(c).some(k => !["axisDeg", "stationM", "direction"].includes(k)))
    throw Error("Declare the compressor axis (0 to less than 360°), station and nozzle direction.");
  if (c.direction.startsWith("axial") && c.stationM !== 0)
    throw Error("Axial compressor nozzles are centred on a flat end. Use station 0.");
  return { axisDeg: c.axisDeg, stationM: c.stationM, direction: c.direction };
}

export interface EquipmentSpec {
  limits?: LoadLimits;
  nodeId: number;
  tag: string;
  nozzle: string;
  kind: "exchanger" | "vessel" | "compressor";
  compressor?: CompressorLayout;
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
    /** Terminal whose nozzle locates the shell. Nozzles on one shell share it. */
    shellNodeId: number;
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
    (s.kind !== "vessel" && s.kind !== "exchanger" && s.kind !== "compressor")
  )
    throw Error("Invalid equipment entry. Remove it or choose a valid terminal.");
  const { nodeId, kind, dn, diameterM, lengthM, projectionM } = s;
  if (kind !== "compressor" && s.compressor !== undefined)
    throw Error("Compressor settings require the compressor equipment type.");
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
    ...(kind === "compressor" ? { compressor: readCompressor(s.compressor) } : {}),
    ...(s.limits !== undefined ? { limits: readLimits(s.limits) } : {}),
  };
}

const isAxial = (kind: EquipmentSpec["kind"], p: EquipmentPort) =>
  Math.abs(p.outward[2]) > 0.5 === (kind === "vessel");
const headReach = (s: EquipmentSpec) => s.lengthM / 2 + s.diameterM / 4;
const offset = (p: Vec3, d: Vec3, t: number) => p.map((x, i) => x + d[i] * t) as Vec3;
const dot = (a: Vec3, b: Vec3) => a.reduce((sum, x, i) => sum + x * b[i], 0);
const distance = (a: Vec3, b: Vec3) => Math.hypot(...a.map((x, i) => x - b[i]));
const mm = (m: number) => Number((m * 1000).toFixed(1)) + " mm";

/** Largest mismatch accepted between a nozzle and a shell located by another nozzle. */
export const shellToleranceM = 0.001;

function place(spec: EquipmentSpec, p?: EquipmentPort): PlacedEquipment {
  if (!p) throw Error("N" + spec.nodeId + " needs a horizontal or vertical pipe end. Review its connection.");
  if (p.dn !== spec.dn)
    throw Error(
      "N" + spec.nodeId + " is now DN" + p.dn + ". Confirm the changed nozzle size by editing this connection.",
    );
  if (spec.diameterM <= p.odM || spec.lengthM <= p.odM)
    throw Error("Shell diameter and length must exceed the nozzle OD.");
  if (spec.kind === "compressor") {
    const { axisDeg, stationM, direction } = spec.compressor!;
    const a = axisDeg * Math.PI / 180;
    const axis: Vec3 = [Math.cos(a), Math.sin(a), 0];
    const directions: Record<CompressorLayout["direction"], Vec3> = {
      "axial+": axis, "axial-": [-axis[0], -axis[1], 0],
      left: [-axis[1], axis[0], 0], right: [axis[1], -axis[0], 0],
      top: [0, 0, 1], bottom: [0, 0, -1],
    };
    if (distance(p.outward, directions[direction]) > 1e-6)
      throw Error("N" + spec.nodeId + " pipe direction does not match compressor nozzle " + direction + ".");
    const axial = direction.startsWith("axial");
    if (!axial && Math.abs(stationM) + p.odM / 2 > spec.lengthM / 2)
      throw Error("N" + spec.nodeId + " nozzle station must fit within the compressor casing length.");
    const reach = spec.projectionM + (axial ? spec.lengthM : spec.diameterM) / 2;
    const centre = offset(offset(p.face, p.outward, -reach), axis, -stationM);
    return { ...spec, ...p, centre, axis, axial, shellNodeId: spec.nodeId };
  }
  const vertical = Math.abs(p.outward[2]) > 0.5;
  const axial = isAxial(spec.kind, p);
  const axis: Vec3 = spec.kind === "vessel" ? [0, 0, 1] : vertical ? [1, 0, 0] : [...p.outward];
  const reach = spec.projectionM + (axial ? headReach(spec) : spec.diameterM / 2);
  return { ...spec, ...p, centre: offset(p.face, p.outward, -reach), axis, axial, shellNodeId: spec.nodeId };
}

/** Attach a further nozzle to a located shell. The pipe never moves to fit. */
function attach(own: PlacedEquipment, shell: PlacedEquipment): PlacedEquipment {
  if (own.kind === "compressor") {
    if (own.compressor!.axisDeg !== shell.compressor!.axisDeg)
      throw Error("Nozzles on " + own.tag + " must use the same compressor axis.");
    const gap = distance(own.centre, shell.centre);
    if (gap > shellToleranceM)
      throw Error("N" + own.nodeId + " locates the compressor centre " + mm(gap) +
        " from the centre given by N" + shell.nodeId + ". Review the station, projection and pipe face.");
    return { ...own, centre: [...shell.centre], shellNodeId: shell.nodeId };
  }
  const id = "N" + own.nodeId,
    along = dot(own.outward, shell.axis);
  const axial = Math.abs(along) > 1 - 1e-6;
  if (!axial && Math.abs(along) > 1e-6)
    throw Error(id + " is neither parallel nor perpendicular to the " + shell.tag + " shell axis.");
  const station = axial ? 0 : dot(own.face.map((x, i) => x - shell.centre[i]) as Vec3, shell.axis);
  if (!axial && Math.abs(station) + own.odM / 2 > shell.lengthM / 2)
    throw Error(id + " misses the straight shell of " + shell.tag + ". Radial nozzles must fit between the heads.");
  const reach = own.projectionM + (axial ? headReach(shell) : shell.diameterM / 2);
  const expected = offset(offset(shell.centre, shell.axis, station), own.outward, reach);
  const gap = distance(own.face, expected);
  if (gap > shellToleranceM)
    throw Error(
      id +
        " does not meet the " +
        shell.tag +
        " shell located by N" +
        shell.nodeId +
        ". Its face is " +
        mm(gap) +
        " from X / Y / Z " +
        expected.map((x) => x.toFixed(3)).join(" / ") +
        " m. Correct the shell size, projection or pipe.",
    );
  return { ...own, axial, centre: [...shell.centre], axis: [...shell.axis], shellNodeId: shell.nodeId };
}

/** Pick one drawable nozzle per shell, preferring the one that locates it. */
export function equipmentShellOwners(
  placed: Iterable<PlacedEquipment>,
  drawable: (nodeId: number) => boolean = () => true,
) {
  const owners = new Map<number, number>();
  for (const e of placed)
    if (drawable(e.nodeId) && (!owners.has(e.shellNodeId) || e.nodeId === e.shellNodeId))
      owners.set(e.shellNodeId, e.nodeId);
  return new Set(owners.values());
}

// A stale nozzle must not prevent a model from opening or make the rest
// of the register inaccessible. Apply and export require all entries to resolve.
// Rows with the same tag are separate nozzles on one shell.
export function inspectEquipment(network: PipingNetwork, rows: unknown[], ports = equipmentPorts(network)) {
  const groups = new Map<string, number[]>(),
    nodes = new Map<number, number>();
  const errors = new Map<number, string>();
  const invalidTags = new Map<string, number>();
  const specs = rows.map((row, i) => {
    try {
      return equipmentSpec(row);
    } catch (e) {
      // Even an unreadable row may be the one that locates this shell.
      const tag = (row as Partial<EquipmentSpec> | null)?.tag;
      if (typeof tag === "string") invalidTags.set(tag.trim().toUpperCase(), i);
      errors.set(i, (e as Error).message);
    }
  });
  const conflict = (a: number, b: number, msg: string) => {
    errors.set(a, msg);
    errors.set(b, msg);
  };
  specs.forEach((s, i) => {
    if (!s) return;
    const prev = nodes.get(s.nodeId);
    if (prev !== undefined) conflict(prev, i, "N" + s.nodeId + " already has a nozzle.");
    nodes.set(s.nodeId, i);
    const tag = s.tag.toUpperCase();
    const group = groups.get(tag) ?? [];
    groups.set(tag, group);
    for (const j of group) {
      const other = specs[j]!;
      if (
        s.kind !== other.kind ||
        Math.abs(s.diameterM - other.diameterM) > 1e-6 ||
        Math.abs(s.lengthM - other.lengthM) > 1e-6
      )
        conflict(j, i, "Nozzles on " + s.tag + " must use the same equipment type, shell diameter and length.");
      else if (s.nozzle.toUpperCase() === other.nozzle.toUpperCase())
        conflict(j, i, "Duplicate nozzle " + s.nozzle + " on " + s.tag + ".");
    }
    group.push(i);
  });
  const resolved = new Map<number, PlacedEquipment>();
  for (const [tag, group] of groups) {
    const invalid = invalidTags.get(tag);
    if (invalid !== undefined) {
      for (const i of group)
        errors.set(i, tag + " shares its shell with invalid row " + (invalid + 1) + ". Repair that nozzle first.");
      continue;
    }
    const good = new Map<number, PlacedEquipment>();
    for (const i of group) {
      if (errors.has(i)) continue;
      try {
        good.set(i, place(specs[i]!, ports.get(specs[i]!.nodeId)));
      } catch (e) {
        errors.set(i, (e as Error).message);
      }
    }
    // An axial nozzle fixes the shell position. Radial nozzles alone leave its
    // station free, so the first one sits at mid-length. Do not shift a shell
    // while the nozzle that locates it is unresolved.
    const failed = group.filter((i) => !good.has(i));
    const unknown = failed.some((i) => {
      const s = specs[i]!,
        port = ports.get(s.nodeId);
      return !port || isAxial(s.kind, port);
    });
    // Every compressor face locates the body. Use a stable datum independent of row order.
    const compressor = specs[group[0]]!.kind === "compressor";
    const shell = compressor
      ? [...good.values()].sort((a,b) => a.nodeId - b.nodeId)[0]
      : [...good.values()].find((e) => e.axial) ?? (unknown ? undefined : good.get(group[0]));
    const attached: PlacedEquipment[] = shell ? [shell] : [];
    for (const [i, own] of good) {
      try {
        if (!shell)
          throw Error(
            own.tag + " shares its shell with N" + specs[failed[0]]!.nodeId + ". Repair that nozzle first.",
          );
        if (own === shell) {
          resolved.set(i, own);
          continue;
        }
        const item = attach(own, shell);
        const root = (e: PlacedEquipment) => offset(e.face, e.outward, -e.projectionM);
        const clash = attached.find((e) => distance(root(e), root(item)) < (e.odM + item.odM) / 2);
        if (clash)
          throw Error("N" + item.nodeId + " overlaps nozzle " + clash.nozzle + " on the " + item.tag + " shell.");
        attached.push(item);
        resolved.set(i, item);
      } catch (e) {
        errors.set(i, (e as Error).message);
      }
    }
    if (compressor && group.some(i => errors.has(i))) {
      for (const i of group) {
        resolved.delete(i);
        if (!errors.has(i)) errors.set(i, "Review the other nozzle entries on compressor " + tag + ".");
      }
    }
  }
  const placed = new Map<number, PlacedEquipment>();
  specs.forEach((_, i) => {
    const item = resolved.get(i);
    if (item) placed.set(item.nodeId, item);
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
  const hasCompressor = [...placed.values()].some(e => e.kind === "compressor");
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
    ...(hasCompressor ? ["Compressor axis (deg)", "Nozzle station (mm)", "Nozzle direction"] : []),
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
    ...(hasCompressor ? (r.compressor
      ? [r.compressor.axisDeg, Number((r.compressor.stationM * 1000).toFixed(6)), r.compressor.direction]
      : ["", "", ""]) : []),
    "Layout only. No nozzle load or capacity check.",
    sha,
  ]);
  const cell = (v: string | number) =>
    typeof v === "number" ? String(v) : '"' + (/^[\s]*[=+@-]/.test(v) ? "'" : "") + v.replace(/"/g, '""') + '"';
  return [header, ...data].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}
