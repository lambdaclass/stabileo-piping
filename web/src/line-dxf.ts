import type { SheetInfo } from "./line-drawing.ts";
import type { EndPoint, LineSchedule } from "./line-schedule.ts";
import type { Vec3 } from "./types.ts";

// AutoCAD colour indices. Keep entity colours and line types ByLayer.
// ACI 7 lets the host adapt annotations to light and dark backgrounds.
const layers = { "0": 7, AXES: 4, COMPONENTS: 6, LENGTHS: 7, NODES: 7, SUPPORTS: 3, TRACE: 7 };
type Layer = keyof typeof layers;

// R2000 TEXT uses single-line ASCII with UTF-16 escapes. Encode literal
// backslashes, carets and percent signs too, before CAD can interpret them.
function textLines(value: string) {
  const lines: string[] = [];
  let line = "";
  const clean = value
    .replace(/[\ud800-\udfff\ufffe\uffff]/gu, "\ufffd")
    .replace(/[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu, " ");
  for (const char of clean) {
    const token = /^[ -~]$/.test(char) && !"\\%^".includes(char) ? char :
      char.split("").map(c => "\\U+" + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")).join("");
    // Never split a surrogate pair or a DXF escape across two TEXT records.
    if (line.length + token.length > 240) {
      lines.push(line);
      line = "";
    }
    line += token;
  }
  if (line) lines.push(line);
  return lines;
}

function geometry(scope: LineSchedule) {
  if (!scope.rows.length) throw Error("No runs to export.");
  const nodes = new Map<number, { point: Vec3; support: string }>();
  const ids = new Set<number>();
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  const node = (n: EndPoint) => {
    if (!Number.isSafeInteger(n?.id)) throw Error("Missing or invalid node ID.");
    const p = n.position;
    if (p?.length !== 3 || ![p[0], p[1], p[2]].every(v => Number.isFinite(v) && Number.isFinite(v * 1000)))
      throw Error("Missing coordinates or invalid value for N" + n.id + ".");
    const point: Vec3 = [p[0] * 1000, p[1] * 1000, p[2] * 1000];
    const prev = nodes.get(n.id);
    if (prev && (prev.support !== n.support || point.some((v, i) => v !== prev.point[i])))
      throw Error("Conflicting coordinates or support at N" + n.id + ".");
    nodes.set(n.id, { point, support: n.support });
    point.forEach((v, i) => {
      low[i] = Math.min(low[i], v);
      high[i] = Math.max(high[i], v);
    });
    return point;
  };
  const runs = scope.rows.map(row => {
    if (!Number.isSafeInteger(row.id) || ids.has(row.id)) throw Error("Invalid or duplicate run E" + row.id + ".");
    ids.add(row.id);
    const a = node(row.from), b = node(row.to);
    const length = Math.hypot(...a.map((v, i) => b[i] - v));
    if (!Number.isFinite(length) || length <= 0 || row.lengthM === undefined || !Number.isFinite(row.lengthM) ||
        row.lengthM <= 0 || Math.abs(length - row.lengthM * 1000) > Math.max(1e-6, length * 1e-9))
      throw Error("Missing or inconsistent 3D length for E" + row.id + ".");
    return { row, a, b, length };
  });
  // Annotation size changes with the scope. Model coordinates never do.
  const height = Math.hypot(...high.map((v, i) => v - low[i])) / 160;
  if (!(height > 0 && Number.isFinite(height))) throw Error("Invalid drawing extents.");
  return { nodes, runs, low, height };
}

function trace(scope: LineSchedule, info: SheetInfo, nodeIds: Set<number>) {
  const lines = [
    "REVIEW ONLY - 3D CENTRELINE AXES - NOT FOR CUTTING OR FABRICATION" + (info.draft ? " / UNSAVED DRAFT" : ""),
    "Model space 1:1 in mm / WCS +Z up / Node-to-node lengths / Bends shown as axes or chords",
    "Project " + info.project,
    "Line " + info.title + (info.spool ? " / Spool " + info.spool : ""),
    "Revision " + (info.revision || "unassigned"),
    "Network SHA-256 " + info.networkSha256,
    "Import warnings " + info.warningCount + " / Scope data gaps " + scope.gaps,
    "Operating check " + (info.check || "Not checked") + " / Design check " + (info.designCheck || "Not checked"),
  ];
  if (info.historyLabel) lines.push("History " + info.historyLabel);
  const breaks = info.breaks?.filter(id => nodeIds.has(id));
  if (breaks?.length) lines.push("Planning splits " + breaks.map(id => "N" + id).join(" "));
  for (const w of info.welds ?? []) {
    if (nodeIds.has(w.node)) lines.push(["Recorded weld " + w.id + " at N" + w.node, w.place, w.detail, w.source].join(" / "));
  }
  for (const port of info.nozzles ?? []) lines.push("Nozzle " + port);
  return lines;
}

/** ASCII DXF R2000. Export the whole selected scope in global model coordinates,
 * independently of sheet pagination, drawing projection and tangent deductions. */
export function lineDxf(scope: LineSchedule, info: SheetInfo): string {
  const { nodes, runs, low, height } = geometry(scope);
  const tags: (string | number)[] = [];
  let next = 1;
  const handle = () => (next++).toString(16).toUpperCase();
  const write = (...items: (string | number)[]) => {
    if (items.some(item => typeof item === "number" && !Number.isFinite(item))) throw Error("Invalid DXF coordinate.");
    tags.push(...items);
  };
  const point = ([x, y, z]: Vec3, code = 10) => write(code, x, code + 10, y, code + 20, z);
  const section = (name: string) => write(0, "SECTION", 2, name);
  const end = () => write(0, "ENDSEC");

  section("HEADER");
  write(9, "$ACADVER", 1, "AC1015", 9, "$DWGCODEPAGE", 3, "ANSI_1252");
  write(9, "$INSUNITS", 70, 4, 9, "$MEASUREMENT", 70, 1, 9, "$LUNITS", 70, 2);
  write(9, "$INSBASE");
  point([0, 0, 0]);
  write(9, "$HANDSEED", 5, "");
  const seed = tags.length - 1;
  end();

  section("TABLES");
  // Symbol records belong to their table. Each entity belongs to its space.
  function table(name: string, type: string, count: number, entries: (record: (key: string) => string) => void) {
    const owner = handle();
    write(0, "TABLE", 2, name, 5, owner, 330, "0", 100, "AcDbSymbolTable", 70, count);
    entries(key => {
      const id = handle();
      write(0, name, 5, id, 330, owner, 100, "AcDbSymbolTableRecord", 100, type, 2, key);
      return id;
    });
    write(0, "ENDTAB");
  }
  table("LTYPE", "AcDbLinetypeTableRecord", 3, record => {
    for (const key of ["ByBlock", "ByLayer", "Continuous"]) {
      record(key);
      write(70, 0, 3, "", 72, 65, 73, 0, 40, 0);
    }
  });
  table("LAYER", "AcDbLayerTableRecord", Object.keys(layers).length, record => {
    for (const [name, colour] of Object.entries(layers)) {
      record(name);
      write(70, 0, 62, colour, 6, "Continuous");
    }
  });
  table("STYLE", "AcDbTextStyleTableRecord", 1, record => {
    record("Standard");
    write(70, 0, 40, 0, 41, 1, 50, 0, 71, 0, 42, height, 3, "txt", 4, "");
  });
  const spaces = ["*Model_Space", "*Paper_Space"];
  const owners: string[] = [];
  table("BLOCK_RECORD", "AcDbBlockTableRecord", spaces.length, record => {
    for (const name of spaces) owners.push(record(name));
  });
  end();

  const entity = (kind: string, type: string, layer: Layer, owner = owners[0]) =>
    write(0, kind, 5, handle(), 330, owner, 100, "AcDbEntity", 8, layer, 100, type);
  section("BLOCKS");
  spaces.forEach((name, i) => {
    entity("BLOCK", "AcDbBlockBegin", "0", owners[i]);
    write(2, name, 70, 0);
    point([0, 0, 0]);
    write(3, name, 1, "");
    entity("ENDBLK", "AcDbBlockEnd", "0", owners[i]);
  });
  end();

  section("ENTITIES");
  const text = (layer: Layer, p: Vec3, value: string) => {
    entity("TEXT", "AcDbText", layer);
    point(p);
    write(40, height, 1, value, 7, "Standard", 100, "AcDbText");
  };
  // Stack labels above their XY anchors so risers stay legible in plan.
  // Preserve the original elevation of each insertion point.
  const occupied = new Map<number, [number, number][]>();
  const nextBand = new Map<string, number>();
  const label = (layer: Layer, [x, y, z]: Vec3, value: string) => {
    const base = Math.round((y - low[1]) / (height * 2)) + 1;
    // A vertical stack shares its XY anchor. Skip its occupied bands in one step.
    const key = x + "/" + base;
    let band = nextBand.get(key) ?? base;
    for (const line of textLines(value)) {
      const right = x + (line.length + 1) * height;
      while (occupied.get(band)?.some(([a, b]) => x < b && right > a)) band++;
      const slots = occupied.get(band) ?? [];
      slots.push([x, right]);
      occupied.set(band, slots);
      text(layer, [x + height / 2, low[1] + band * height * 2, z], line);
      band++;
    }
    nextBand.set(key, band);
  };
  for (const { row, a, b, length } of runs) {
    const pipe = row.kind === "Pipe" || row.kind === "Bend chord";
    entity("LINE", "AcDbLine", pipe ? "AXES" : "COMPONENTS");
    point(a);
    point(b, 11);
    const mid = a.map((v, i) => v + (b[i] - v) / 2) as Vec3;
    label("LENGTHS", mid, `E${row.id}  ${+length.toFixed(3)} mm  N${row.from.id}-N${row.to.id}  ${row.kind}`);
  }
  for (const [id, n] of nodes) {
    entity("POINT", "AcDbPoint", "NODES");
    point(n.point);
    label("NODES", n.point, "N" + id);
    if (n.support) label("SUPPORTS", n.point, "N" + id + "  " + n.support);
  }
  let y = low[1] - 4 * height;
  for (const note of trace(scope, info, new Set(nodes.keys()))) {
    for (const line of textLines(note)) {
      text("TRACE", [low[0], y, low[2]], line);
      y -= 2 * height;
    }
  }
  end();
  tags[seed] = handle();
  write(0, "EOF");
  return tags.join("\r\n") + "\r\n";
}
