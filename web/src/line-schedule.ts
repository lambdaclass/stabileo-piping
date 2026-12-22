import type { PipingEdge, PipingNetwork, PipingNode, SupportKind, Vec3 } from "./types.ts";
import { exactPipeOdM } from "./pipe-od.ts";
import { textCell, type MetalArea } from "./revision-quantities.ts";

/**
 * Run-by-run schedule of the open line, in SI units.
 *
 * - Length is the distance between the two nodes, the same base as the BOM.
 * - Straight is that length less the tangents of the bends at its ends. It is
 *   not a cut length: tees, reducers, flanges and weld gaps are not deducted.
 * - Elevations are node (centreline) Z.
 * - A dimension that the model cannot supply stays undefined and is named in
 *   `gaps`. Nothing is estimated.
 */
export type RunKind = "Pipe" | "Bend chord" | "Rigid link" | "Valve" | "Pump" | "Flange" | "Inline";

export interface EndPoint {
  id: number;
  tag: string;
  position?: Vec3;
  support: string;
}

export interface ScheduleRow {
  lineSpec?: PipingEdge["lineSpec"];
  id: number;
  tag: string;
  kind: RunKind;
  route: number;
  /** The route walks this run from its `to` node to its `from` node. */
  against: boolean;
  from: EndPoint;
  to: EndPoint;
  dn: number;
  schedule: string;
  odM?: number;
  wallM?: number;
  componentMassKg?: number;
  massSource?: "recorded rigid" | "valve" | "dry replacement";
  sizeSource: "catalogue" | "recorded" | "";
  material: string;
  lengthM?: number;
  straightM?: number;
  tangentFromM?: number;
  tangentToM?: number;
  insulationM: number;
  bend?: { radiusM: number; angleDeg?: number; joints?: number };
  /** Branches, joints and size changes at either node. */
  connections: string[];
  /** Hydraulic loss entries. They do not prove that a fitting is installed. */
  losses: string[];
  gaps: string[];
}

export interface LineSchedule {
  name: string;
  rows: ScheduleRow[];
  routes: number;
  pipeRuns: number;
  pipeLengthM: number;
  equipment: number;
  supports: number;
  /** Distinct gaps. One at a shared node appears on every adjoining run. */
  gaps: number;
  minZ?: number;
  maxZ?: number;
}

const EPS = 1e-6;
const at = (id: number) => "N" + id;
const words = (key: string) => {
  const text = key.replace(/([a-z])([A-Z0-9])/g, "$1 $2").toLowerCase();
  return text[0].toUpperCase() + text.slice(1);
};
const mm = (value: number) => String(+(value * 1000).toFixed(2)) + " mm";

export function supportText(support: SupportKind): string {
  const friction = "friction" in support && support.friction !== undefined ? ", friction " + support.friction : "";
  switch (support.kind) {
    case "free": return "";
    case "anchor": return "Anchor";
    case "rest": return "Rest" + friction;
    case "guide":
    case "lineStop":
      return words(support.kind) + (support.clearanceM === undefined ? "" : ", gap " + mm(support.clearanceM)) + friction;
    case "spring":
      return "Spring " + +support.rateKnM.toFixed(3) + " kN/m" +
        (support.coldLoadKn === undefined ? "" : ", cold load " + +support.coldLoadKn.toFixed(3) + " kN");
    case "flexible": return "Flexible restraint";
  }
}

/** Outside diameter and wall from the exact catalogue entry, never a nearby schedule. */
export function catalogueSize(dn: number, schedule: string, area: MetalArea) {
  const odM = exactPipeOdM(dn), metal = area(dn, schedule);
  if (odM === undefined || !metal || !(metal > 0)) return;
  const bore = odM * odM - (4 * metal) / Math.PI;
  if (!(bore > 0)) return;
  // Published walls have at most two decimals in millimetres.
  return { odM, wallM: Number(((odM - Math.sqrt(bore)) / 2).toFixed(5)) };
}

// Walk each route once, in the drawn direction where possible. Routes break at
// branches and line ends. Closed loops start at their first recorded run.
function routeOrder(edges: PipingEdge[], incident: Map<number, PipingEdge[]>) {
  const order: { edge: PipingEdge; route: number; against: boolean }[] = [];
  const seen = new Set<PipingEdge>();
  let route = 0;
  const walk = (first: PipingEdge, start: number) => {
    route++;
    let edge: PipingEdge | undefined = first, node = start;
    while (edge && !seen.has(edge)) {
      seen.add(edge);
      const against: boolean = edge.from !== node;
      order.push({ edge, route, against });
      node = against ? edge.from : edge.to;
      const here: PipingEdge[] = incident.get(node)!;
      edge = here.length === 2 ? here.find(e => !seen.has(e)) : undefined;
    }
  };
  const ends = [...incident].filter(([, list]) => list.length !== 2);
  for (const [id, list] of ends) for (const e of list) if (!seen.has(e) && e.from === id) walk(e, id);
  for (const [id, list] of ends) for (const e of list) if (!seen.has(e)) walk(e, id);
  for (const e of edges) if (!seen.has(e)) walk(e, e.from);
  return { order, routes: route };
}

export function lineSchedule(net: PipingNetwork, area: MetalArea): LineSchedule {
  const nodes = new Map<number, PipingNode>();
  for (const node of net.nodes) {
    if (nodes.has(node.id)) throw Error("Resolve duplicate node ID " + node.id + " before listing the line.");
    nodes.set(node.id, node);
  }
  if (new Set(net.edges.map(e => e.id)).size !== net.edges.length)
    throw Error("Resolve duplicate run IDs before listing the line.");
  const data = net.stressData, sections = data?.sections;
  const incident = new Map<number, PipingEdge[]>();
  for (const edge of net.edges) for (const id of [edge.from, edge.to]) {
    const list = incident.get(id);
    if (list) list.push(edge);
    else incident.set(id, [edge]);
  }
  const vector = (edge: PipingEdge, from: number): Vec3 | undefined => {
    const a = nodes.get(from)?.position, b = nodes.get(edge.from === from ? edge.to : edge.from)?.position;
    const v = a && b && (b.map((x, i) => x - a[i]) as Vec3);
    return v?.every(Number.isFinite) && Math.hypot(...v) > EPS ? v : undefined;
  };
  const arcOf = (edge: PipingEdge) => edge.kind.kind === "pipe" ? sections?.[edge.id]?.bendArc : undefined;
  const isRigid = (edge: PipingEdge) => sections?.[edge.id]?.rigidMassKg != null;

  // Facts that belong to a node are resolved once and shared by its runs.
  const corners = new Map<number, { carrier: number; angleDeg?: number; tangentM?: number }>();
  const nodeGaps = new Map<number, string[]>(), nodeNotes = new Map<number, string[]>();
  for (const [id, list] of incident) {
    const gaps: string[] = [], notes: string[] = [];
    nodeGaps.set(id, gaps);
    nodeNotes.set(id, notes);
    const node = nodes.get(id);
    if (!node) {
      gaps.push(at(id) + " is missing");
      continue;
    }
    if (node.support.kind === "spring" && node.support.coldLoadKn === undefined) gaps.push(at(id) + " spring cold load not recorded");
    const joint = data?.joints?.[id];
    if (joint) notes.push(words(joint) + " at " + at(id));
    if (data?.snubbers?.[id]?.length) notes.push("Snubber at " + at(id));
    if (list.length > 2) {
      const type = data?.branches?.[id];
      if (type) notes.push(words(type) + " at " + at(id));
      else gaps.push(at(id) + " branch type not recorded");
    } else if (list.length === 2 && list.every(e => e.kind.kind === "pipe") && list[0].kind.dn !== list[1].kind.dn) {
      const size = "DN" + list[0].kind.dn + " / DN" + list[1].kind.dn + " at " + at(id);
      notes.push("Size change " + size);
      const imported = data?.ciiReducerMidpoints?.some(mid => mid === id || list.some(e => e.from === mid || e.to === mid));
      if (!imported && !list.some(e => e.hydraulicData?.fittings?.some(f => f.kind === "transition")))
        gaps.push(size + " has no reducer entry");
    }
    const carriers = list.filter(e => e.to === id && e.kind.kind === "pipe" && (e.kind.bendRadiusM ?? 0) > 0 && !arcOf(e));
    if (!carriers.length) continue;
    const carrier = carriers[0], corner: { carrier: number; angleDeg?: number; tangentM?: number } = { carrier: carrier.id };
    corners.set(id, corner);
    const other = list.find(e => e !== carrier);
    if (list.length !== 2 || carriers.length > 1 || other?.kind.kind !== "pipe") {
      gaps.push(at(id) + " bend does not join exactly two pipes");
      continue;
    }
    const u = vector(carrier, id), v = vector(other, id);
    if (!u || !v || carrier.kind.kind !== "pipe") continue;
    const dot = u.reduce((sum, x, i) => sum + x * v[i], 0) / Math.hypot(...u) / Math.hypot(...v);
    const turn = Math.PI - Math.acos(Math.max(-1, Math.min(1, dot)));
    if (turn < 1e-3 || turn > Math.PI - 1e-3) {
      gaps.push(at(id) + (turn < 1 ? " has a bend radius on a straight run" : " bend folds back on itself"));
      continue;
    }
    corner.angleDeg = (turn * 180) / Math.PI;
    corner.tangentM = carrier.kind.bendRadiusM! * Math.tan(turn / 2);
    if (node.support.kind !== "free") gaps.push(at(id) + " support is on the bend corner. Confirm its location");
  }

  const { order, routes } = routeOrder(net.edges, incident);
  const endpoint = (id: number): EndPoint => {
    const node = nodes.get(id);
    return { id, tag: node?.name ?? "", position: node?.position, support: node ? supportText(node.support) : "" };
  };
  const rows = order.map(({ edge, route, against }): ScheduleRow => {
    const k = edge.kind, section = sections?.[edge.id], arc = arcOf(edge);
    const component = data?.inlineComponents?.[edge.id];
    const kind: RunKind = component ? (component.kind === "flange" ? "Flange" : "Inline") : k.kind === "valve" ? "Valve" : k.kind === "pump" ? "Pump"
      : isRigid(edge) ? "Rigid link" : arc ? "Bend chord" : "Pipe";
    const own: string[] = [];
    const v = vector(edge, edge.from), a = nodes.get(edge.from), b = nodes.get(edge.to);
    const lengthM = v && Math.hypot(...v);
    if (a && b && lengthM === undefined) own.push("E" + edge.id + " has no length");

    const row: ScheduleRow = {
      id: edge.id, tag: edge.name ?? "", kind, route, against,
      lineSpec: edge.lineSpec,
      from: endpoint(edge.from), to: endpoint(edge.to),
      dn: k.dn, schedule: k.schedule, sizeSource: "",
      material: net.materials[edge.material]?.name || edge.material,
      lengthM, insulationM: section?.insulationThicknessM ?? (k.kind === "pipe" ? k.insulationThicknessM ?? 0 : 0),
      connections: [], losses: (edge.hydraulicData?.fittings ?? []).map(f => words(f.kind)), gaps: [],
    };
    // Match the static compiler. A recorded section supersedes the catalogue
    // model, including its added valve mass. A massless rigid is explicit.
    if (component) {
      if (k.kind === "pipe" && !section && component.massKg > 0 && Number.isFinite(component.massKg)) {
        row.componentMassKg = component.massKg;
        row.massSource = "dry replacement";
      } else own.push("E" + edge.id + " invalid inline mass or conflicting section");
    } else if (section?.rigidMassKg != null) {
      if (Number.isFinite(section.rigidMassKg) && section.rigidMassKg >= 0) {
        row.componentMassKg = section.rigidMassKg;
        row.massSource = "recorded rigid";
      } else own.push("E" + edge.id + " recorded rigid mass is invalid");
    } else if (k.kind === "valve") {
      if (section) own.push("E" + edge.id + " recorded section has no rigid mass. Valve mass is not applied");
      else if (k.massKg != null && Number.isFinite(k.massKg) && k.massKg > 0) {
        row.componentMassKg = k.massKg;
        row.massSource = "valve";
      } else own.push("E" + edge.id + " valve mass missing or zero");
    }
    if (kind === "Valve" || kind === "Pump") {
      if (!row.tag.trim()) own.push("E" + edge.id + " " + kind.toLowerCase() + " tag not recorded");
      if (k.kind === "valve" && k.control) row.connections.push(words(k.control.type) + " valve");
      else if (kind === "Valve") own.push("E" + edge.id + " valve type not recorded");
    } else {
      if (!Object.hasOwn(net.materials, edge.material)) own.push("E" + edge.id + " material " + edge.material + " is not defined");
      if (section) {
        if (section.odM > 0 && section.wallM > 0 && 2 * section.wallM < section.odM)
          Object.assign(row, { odM: section.odM, wallM: section.wallM, sizeSource: "recorded" });
        else if (kind !== "Rigid link") own.push("E" + edge.id + " recorded OD or wall is invalid");
      } else {
        const size = catalogueSize(k.dn, k.schedule, area);
        if (size) Object.assign(row, { ...size, sizeSource: "catalogue" });
        else own.push("E" + edge.id + " DN" + k.dn + " Sch " + k.schedule + " is not in the catalogue");
      }
      if (arc) row.bend = { radiusM: arc.radiusM, angleDeg: arc.angleRad === undefined ? undefined : (arc.angleRad * 180) / Math.PI };
      const corner = corners.get(edge.to);
      if (corner && corner.carrier === edge.id && k.kind === "pipe")
        row.bend = { radiusM: k.bendRadiusM!, angleDeg: corner.angleDeg, joints: data?.miterBends?.[edge.id]?.joints };
      if (kind === "Pipe") {
        const ends = [edge.from, edge.to].map(id => corners.get(id));
        row.tangentFromM = ends[0] ? ends[0].tangentM : 0;
        row.tangentToM = ends[1] ? ends[1].tangentM : 0;
        if (lengthM !== undefined && ends.every(c => !c || c.tangentM !== undefined)) {
          const straight = lengthM - ends.reduce((sum, c) => sum + (c?.tangentM ?? 0), 0);
          if (straight < -EPS) own.push("E" + edge.id + " bend tangents overlap by " + mm(-straight));
          else row.straightM = Math.max(0, straight);
        }
      }
    }
    const ends = [...new Set([edge.from, edge.to])];
    row.connections.push(...ends.flatMap(id => nodeNotes.get(id)!));
    row.gaps = [...own, ...ends.flatMap(id => nodeGaps.get(id)!)];
    return row;
  });

  return summarize(net.name, rows, routes);
}

// Scope totals to the selected runs while retaining their original route IDs,
// tangent deductions and data gaps at connections to other lines.
function summarize(name: string, rows: ScheduleRow[], routes: number): LineSchedule {
  // Same stock rule as the BOM. Imported bend chords count, rigid links do not.
  const stock = rows.filter(r => (r.kind === "Pipe" || r.kind === "Bend chord") && r.lengthM !== undefined);
  const levels = rows.flatMap(r => [r.from, r.to]).flatMap(p => Number.isFinite(p.position?.[2]) ? [p.position![2]] : []);
  const supported = new Set(rows.flatMap(r => [r.from,r.to]).filter(n => n.support).map(n => n.id));
  return {
    name, rows, routes,
    pipeRuns: stock.length,
    pipeLengthM: stock.reduce((sum, r) => sum + r.lengthM!, 0),
    equipment: rows.filter(r => r.kind === "Valve" || r.kind === "Pump").length,
    supports: supported.size,
    gaps: new Set(rows.flatMap(r => r.gaps)).size,
    minZ: levels.length ? levels.reduce((x, y) => Math.min(x, y)) : undefined,
    maxZ: levels.length ? levels.reduce((x, y) => Math.max(x, y)) : undefined,
  };
}

export function lineGroups(schedule: LineSchedule) {
  const groups = new Map<string, ScheduleRow[]>();
  for (const row of schedule.rows) {
    const key = row.lineSpec?.number ?? "";
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key,[row]);
  }
  return [...groups].map(([number,rows]) => ({
    number, spec: rows[0].lineSpec,
    schedule: summarize(number || "Unassigned",rows,new Set(rows.map(r=>r.route)).size),
  }));
}

export function scheduleMatches(row: ScheduleRow, query: string) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (/^e\d+$/.test(q)) return q === "e" + row.id;
  if (/^n\d+$/.test(q)) return q === "n" + row.from.id || q === "n" + row.to.id;
  return [row.tag, row.kind, row.material, row.from.tag, row.to.tag, row.lineSpec?.number, row.lineSpec?.service, row.lineSpec?.pipingClass].some(s => s?.toLowerCase().includes(q));
}

export const scheduleColumns = [
  "Line", "Route", "Sequence", "Run", "Tag", "Type", "From", "From tag", "To", "To tag", "Against route",
  "From X (m)", "From Y (m)", "From Z centreline (m)", "To X (m)", "To Y (m)", "To Z centreline (m)", "Rise From to To (m)",
  "DN", "Schedule", "OD (mm)", "Nominal wall (mm)", "OD and wall source", "Material", "Insulation thickness (mm)",
  "Length node to node (m)", "Straight between bend tangents (m)",
  "Bend radius at To (mm)", "Bend angle at To (deg)", "Miter joints at To",
  "Support at From", "Support at To", "Connections", "Hydraulic loss entries", "Data gaps",
  "Component mass (kg)", "Mass source", "Line number", "Service", "Piping class", "History label", "Report revision", "Network SHA-256", "Original import warnings (network count)",
];

function number(value: number | undefined, scale = 1, digits = 6) {
  if (value === undefined || !Number.isFinite(value)) return "";
  // Adding zero drops the sign of -0. toFixed avoids exponents in the file.
  return (Number((value * scale).toFixed(digits)) + 0).toFixed(digits).replace(/\.?0+$/, "");
}
// Also neutralize the full-width operators that some spreadsheet locales accept.
const text = (value: string) => textCell(/^\s*[＝＋－＠]/.test(value) ? "'" + value : value);

export interface ScheduleSource {
  revision?: string;
  historyLabel?: string;
  networkSha256: string;
  warningCount: number;
}

/** One header row, then one row per run. The caller filters nothing. */
export function scheduleCsv(schedule: LineSchedule, source?: ScheduleSource) {
  const lines = [scheduleColumns.map(text).join(",")];
  schedule.rows.forEach((r, index) => {
    const a = r.from.position, b = r.to.position;
    // On an imported chord the radius describes the run, not a corner at To.
    const corner = r.kind === "Bend chord" ? undefined : r.bend;
    const connections = r.kind === "Bend chord" && r.bend
      ? ["Bend chord, radius " + mm(r.bend.radiusM), ...r.connections] : r.connections;
    lines.push([
      text(schedule.name), r.route, index + 1, "E" + r.id, text(r.tag), r.kind,
      at(r.from.id), text(r.from.tag), at(r.to.id), text(r.to.tag), r.against ? "yes" : "no",
      ...[0, 1, 2].map(i => number(a?.[i])), ...[0, 1, 2].map(i => number(b?.[i])), a && b ? number(b[2] - a[2]) : "",
      number(r.dn), text(r.schedule), number(r.odM, 1000, 3), number(r.wallM, 1000, 3), r.sizeSource, text(r.material),
      number(r.insulationM, 1000, 3), number(r.lengthM), number(r.straightM),
      number(corner?.radiusM, 1000, 3), number(corner?.angleDeg, 1, 3), corner?.joints ?? "",
      text(r.from.support), text(r.to.support), text(connections.join("; ")), text(r.losses.join("; ")), text(r.gaps.join("; ")),
      number(r.componentMassKg), r.massSource ?? "", text(r.lineSpec?.number ?? ""), text(r.lineSpec?.service ?? ""), text(r.lineSpec?.pipingClass ?? ""), text(source?.historyLabel ?? ""), text(source?.revision ?? ""), text(source?.networkSha256 ?? ""), source?.warningCount ?? "",
    ].join(","));
  });
  return lines.join("\r\n") + "\r\n";
}

export function scheduleFilename(name: string) {
  const slug = name.normalize("NFKD").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).toLowerCase();
  return (slug ? slug + "-" : "") + "line-schedule.csv";
}


export function lineListCsv(schedule: LineSchedule, source: ScheduleSource) {
  const lines = [["Network","Line number","Service","Piping class","Runs","Pipe runs","Pipe length (m)","Supported nodes","Valves and pumps","Run IDs","Data gaps","Report revision","Network SHA-256","Original import warnings (network count)"].join(",")];
  for (const {number: id, spec, schedule: group} of lineGroups(schedule)) {
    lines.push([text(schedule.name),text(id),text(spec?.service ?? ""),text(spec?.pipingClass ?? ""),
      group.rows.length,group.pipeRuns,number(group.pipeLengthM),group.supports,group.equipment,
      text(group.rows.map(r=>"E"+r.id).join(" ")),group.gaps,text(source.revision ?? ""),text(source.networkSha256),source.warningCount].join(","));
  }
  return lines.join("\r\n")+"\r\n";
}
