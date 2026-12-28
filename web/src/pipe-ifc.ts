import type { PipingEdge, PipingNetwork, Vec3 } from "./types.ts";
import { sha256Hex } from "./offline/snapshot.ts";

const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$";
const utf8 = new TextEncoder();

// A UUIDv8 with a project-specific namespace, packed most significant bits first
// into IFC's 22 digits. STEP record numbers are local to one file.
function globalId(project: string, role: string, key: string | number = "") {
  const hash = sha256Hex(utf8.encode(JSON.stringify(["stabileo-piping-ifc-v1", project, role, key])));
  let bits = BigInt("0x" + hash.slice(0, 32));
  bits = (bits & ~0xf000c000000000000000n) | 0x80008000000000000000n;
  let id = "";
  for (let i = 0; i < 22; i++, bits >>= 6n) id = alphabet[Number(bits & 63n)] + id;
  return "'" + id + "'";
}

function identifier(value: string, max: number, field: string) {
  if (typeof value !== "string" || !value || value !== value.trim() || value.length > max ||
      /[\u0000-\u001f\u007f-\u009f\u2028\u2029\ud800-\udfff]/u.test(value))
    throw Error(`Enter a single-line ${field} of 1 to ${max} characters without outer spaces.`);
}

// ISO 10303-21 strings. One literal backslash must never start a STEP directive.
function label(value: string) {
  let out = "'";
  for (const c of value) {
    const n = c.codePointAt(0)!;
    if (c === "'") out += "''";
    else if (c === "\\" || n > 126)
      out += (n > 65535 ? "\\X4\\" : "\\X2\\") +
        n.toString(16).toUpperCase().padStart(n > 65535 ? 8 : 4, "0") + "\\X0\\";
    else out += c;
  }
  return out + "'";
}

function real(n: number) {
  const [mantissa, power] = String(n).split("e");
  return (mantissa.includes(".") ? mantissa : mantissa + ".") + (power ? "E" + power : "");
}

function excluded(e: PipingEdge, net: PipingNetwork, reducers: Set<number>) {
  if (e.kind.kind === "pump") return "Pump";
  if (e.kind.kind === "valve") return "Valve";
  if (e.kind.kind !== "pipe") throw Error("Unknown IFC run type for E" + e.id + ".");
  const radius = e.kind.bendRadiusM ?? 0;
  if (!Number.isFinite(radius) || radius < 0) throw Error("Check the bend radius for E" + e.id + ".");
  const data = net.stressData, section = data?.sections?.[e.id];
  if (data?.inlineComponents?.[e.id]) return "Inline component";
  if (section?.rigidMassKg != null) return "Rigid link";
  if (section?.bendArc || data?.miterBends?.[e.id]) return "Bend";
  if (reducers.has(e.from) || reducers.has(e.to)) return "Reducer";
  if (e.strainer) return "Strainer";
}

export interface AxisReview {
  scope: string;
  networkSha256: string;
  revision: string;
  draft: boolean;
  warningCount: number;
}

/** IFC4 coordination review of selected node-to-node pipe axes, in plant metres.
 * Keep the project key and run IDs stable across revisions. Never reuse them for
 * unrelated objects. An entirely skipped selection returns no downloadable file. */
export function pipeIfc(net: PipingNetwork, projectKey: string, edgeIds?: number[], review?: AxisReview) {
  identifier(projectKey, 255, "IFC project key");
  if (review && (!/^[a-f0-9]{64}$/.test(review.networkSha256) ||
      !Number.isSafeInteger(review.warningCount) || review.warningCount < 0))
    throw Error("Missing IFC revision evidence.");
  const edges = new Map(net.edges.map(e => [e.id, e]));
  const nodes = new Map(net.nodes.map(n => [n.id, n.position]));
  const validId = (id: number) => Number.isSafeInteger(id) && id >= 0;
  if (edges.size !== net.edges.length || net.edges.some(e => !validId(e.id)) ||
      nodes.size !== net.nodes.length || net.nodes.some(n => !validId(n.id)))
    throw Error("Resolve invalid or duplicate node and run IDs before IFC export.");
  const ids = edgeIds === undefined ? [...edges.keys()] : edgeIds;
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length ||
      [...ids].some(id => !edges.has(id)))
    throw Error("Select one or more distinct, existing runs for IFC export.");
  function position(id: number) {
    const p = nodes.get(id);
    if (!Array.isArray(p) || p.length !== 3 || ![p[0], p[1], p[2]].every(Number.isFinite))
      throw Error("Check IFC coordinates at N" + id + ".");
    return p;
  }

  // A neighbouring corner can lie outside the selection. Its tangent deduction
  // is intentionally absent from these node-to-node axes.
  const corners = new Set<number>();
  for (const e of net.edges) {
    if (e.kind.kind === "pipe" && ((e.kind.bendRadiusM ?? 0) > 0 || net.stressData?.miterBends?.[e.id]))
      corners.add(e.to);
  }
  const reducers = new Set(net.stressData?.ciiReducerMidpoints);
  const skipped: { id: number; reason: string }[] = [];
  const exported: number[] = [];
  const rows: string[] = [];
  const add = (record: string) => {
    const ref = "#" + (rows.length + 1);
    rows.push(ref + "=" + record + ";");
    return ref;
  };
  const guid = (role: string, key?: string | number) => globalId(projectKey, role, key);
  const point = (p: Vec3) => add(`IFCCARTESIANPOINT((${p.map(real).join(",")}))`);
  const origin = point([0, 0, 0]);
  const world = add(`IFCAXIS2PLACEMENT3D(${origin},$,$)`);
  const context = add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-8,${world},$)`);
  const metre = add("IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)");
  const units = add(`IFCUNITASSIGNMENT((${metre}))`);
  const note = "Node-to-node review only. No tangent deductions or solids." + (review ?
    " " + review.scope + (review.draft ? " · UNSAVED DRAFT" : "") + " · Revision " + review.revision +
    " · Import warnings " + review.warningCount + " · Network SHA-256 " + review.networkSha256 : "");
  if (/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(note)) throw Error("Check IFC drawing metadata.");
  const project = add(`IFCPROJECT(${guid("project")},$,'Pipe axes',${label(note)},$,$,$,(${context}),${units})`);
  const plant = add(`IFCLOCALPLACEMENT($,${world})`);
  const site = add(`IFCSITE(${guid("site")},$,'Plant',$,$,${plant},$,$,.ELEMENT.,$,$,$,$,$)`);
  add(`IFCRELAGGREGATES(${guid("project-site")},$,$,$,${project},(${site}))`);

  const segments: string[] = [];
  const systems = new Map<string, {refs:string[],ids:number[]}>();
  const unassigned:number[]=[];
  for (const id of [...ids].sort((a, b) => a - b)) {
    const e = edges.get(id)!;
    if (e.lineSpec != null) identifier(e.lineSpec.number, 64, "line number");
    const reason = excluded(e, net, reducers);
    if (reason) {
      skipped.push({ id, reason });
      continue;
    }
    if(e.kind.kind!=="pipe") throw Error("Expected a pipe.");
    const a = position(e.from), b = position(e.to);
    const delta: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const length = Math.hypot(...delta);
    if (!Number.isFinite(length) || length <= 1e-8)
      throw Error(`E${id} has no finite span above IFC model precision.`);
    if (delta.some((d, i) => Math.abs(a[i] + d - b[i]) > 1e-8))
      throw Error("IFC placement loses endpoint precision for E" + id + ".");
    const axis = add(`IFCAXIS2PLACEMENT3D(${point(a)},$,$)`);
    const placement = add(`IFCLOCALPLACEMENT(${plant},${axis})`);
    const line = add(`IFCPOLYLINE((${origin},${point(delta)}))`);
    const shape = add(`IFCSHAPEREPRESENTATION(${context},'Axis','Curve3D',(${line}))`);
    const product = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${shape}))`);
    const trim = [e.from, e.to].filter(n => corners.has(n)).map(n => "N" + n);
    const description = `Node-to-node axis N${e.from} to N${e.to}.` +
      (trim.length ? " Bend vertex at " + trim.join(" and ") + ". Axis continues to the vertex." : "") +
      " DN" + e.kind.dn + " Sch " + e.kind.schedule + (e.lineSpec?.service ? " · " + e.lineSpec.service : "");
    if (/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(description))
      throw Error("Check the pipe record on E" + id + ".");
    const segment = add(`IFCPIPESEGMENT(${guid("run", id)},$,'E${id}',${label(description)},$,${placement},${product},'E${id}',.NOTDEFINED.)`);
    exported.push(id);
    segments.push(segment);
    if (e.lineSpec != null) {
      const number = e.lineSpec.number;
      if (!systems.has(number)) systems.set(number, {refs:[],ids:[]});
      const group=systems.get(number)!;
      group.refs.push(segment);
      group.ids.push(id);
    } else unassigned.push(id);
  }
  const summary={exported,skipped,unassigned,systems:[...systems].map(([number,g])=>({number,ids:g.ids}))};
  if (!segments.length) return { text: "", ...summary };
  // Product IDs are project-wide. A relationship identifies its specific member set.
  add(`IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid("containment",JSON.stringify(exported))},$,$,$,(${segments}),${site})`);
  for (const [number, members] of systems) {
    const system = add(`IFCDISTRIBUTIONSYSTEM(${guid("line", number)},$,${label(number)},$,$,$,.NOTDEFINED.)`);
    add(`IFCRELASSIGNSTOGROUP(${guid("membership", JSON.stringify([number,members.ids]))},$,$,$,(${members.refs}),$,${system})`);
  }
  const text = [
    "ISO-10303-21;", "HEADER;",
    "FILE_DESCRIPTION(('Node-to-node axes in plant metres, Z up. Review only. No solids or fabrication lengths.'," +
      [label(`Selected ${ids.length}, exported ${exported.length}, skipped ${skipped.length}.`),
        ...skipped.map(s=>label("Omitted E"+s.id+" - "+s.reason))].join(",") + "),'2;1');",
    `FILE_NAME('pipe-axes.ifc','${new Date().toISOString().slice(0, 19)}',(''),(''),'Stabileo Piping','Stabileo Piping','');`,
    "FILE_SCHEMA(('IFC4'));", "ENDSEC;", "DATA;", ...rows, "ENDSEC;", "END-ISO-10303-21;", "",
  ].join("\n");
  return { text, ...summary };
}
