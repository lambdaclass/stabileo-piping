import { build_section_geometry } from "./wasm/piping_wasm.js";
import { pathReview } from "./line-load-path.ts";
import type { Geometry, Seat } from "./seat-frame.ts";
import type { PipingNetwork, Vec3 } from "./types.ts";
import type { RackBeam } from "./bypass-rack.ts";

export type Bearing = Seat & { positionM: Vec3; dropM: number; kind: string };
export type SeatSettings = { bases: number[]; eMPa: number; density: number; condition: number };

// Deliberately narrow input. No project steel properties, releases, axes, loads
// or restraints may disappear into the illustrative material/base assumptions.
export function seatLayout(net: PipingNetwork, text: string) {
  const frame: Geometry = { nodes: {}, elements: {}, sections: {} };
  const { nodes, elements, sections } = frame;
  const heights = new Map<number, number>();
  const records = text
    .split(/\r?\n/)
    .map((l) => l.split("#")[0].trim())
    .filter(Boolean);
  if (records.shift() !== "stabileo-model 1" || records.shift() !== "mode 3d")
    throw Error("Expected a geometry-only Stabileo 3D reference.");
  const id = (s: string) => /^[1-9]\d*$/.test(s) && +s < 0x7fffffff;
  const numeric = (s: string) => /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(s) && Number.isFinite(+s);
  for (const line of records) {
    const [kind, key, ...args] = line.split(/\s+/),
      k = +key;
    const bad = Error(
      "Unsupported or duplicate " +
        kind +
        " " +
        key +
        ". Use geometry only, with unrotated H, I or RHS sections. For a declared frame use Rack exchange.",
    );
    if (!id(key)) throw bad;
    if (kind === "node" && !nodes[k] && args.length === 3 && args.every(numeric)) {
      nodes[k] = { id: k, x: +args[0], y: +args[1], z: +args[2] };
    } else if (
      kind === "member" &&
      !elements[k] &&
      args.length === 4 &&
      ["frame", "truss"].includes(args[0]) &&
      id(args[1]) &&
      id(args[2]) &&
      args[3].startsWith("sectionId=") &&
      id(args[3].slice(10))
    ) {
      elements[k] = {
        id: k,
        type: args[0],
        nodeI: +args[1],
        nodeJ: +args[2],
        materialId: 1,
        sectionId: +args[3].slice(10),
      };
    } else if (kind === "section" && !sections[k]) {
      const fields = new Map<string, string>();
      for (const a of args) {
        const [name, v, ...rest] = a.split("=");
        if (!v || rest.length || fields.has(name)) throw bad;
        fields.set(name, v);
      }
      const shape = fields.get("shape")?.replace(/^"(.*)"$/, "$1");
      const keys = shape === "RHS" ? ["b", "h", "t"] : ["b", "h", "tf", "tw"];
      if (
        !shape ||
        !["H", "I", "RHS"].includes(shape) ||
        fields.size !== keys.length + 1 ||
        keys.some((n) => !numeric(fields.get(n)!) || !(Number(fields.get(n)) > 0))
      )
        throw bad;
      const input = {
        kind: shape === "RHS" ? "rhs" : "iSection",
        ...Object.fromEntries(keys.map((n) => [n, Number(fields.get(n))])),
      };
      const { a, iy, iz, j } = JSON.parse(build_section_geometry(JSON.stringify(input))).properties;
      if (![a, iy, iz, j].every((x) => Number.isFinite(x) && x > 0)) throw bad;
      sections[k] = { id: k, a, iy, iz, j };
      heights.set(k, Number(fields.get("h")));
    } else throw bad;
  }
  const beams: RackBeam[] = [];
  const points = Object.values(nodes);
  const seen = new Set<number>();
  for (const e of Object.values(elements)) {
    const a = nodes[e.nodeI],
      b = nodes[e.nodeJ];
    if (!a || !b || !sections[e.sectionId] || !(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) > 1e-6))
      throw Error("Invalid member M" + e.id);
    seen.add(a.id);
    seen.add(b.id);
    if (Math.abs(a.z - b.z) < 1e-9)
      beams.push({
        id: e.id,
        a: [a.x, a.y, a.z],
        b: [b.x, b.y, b.z],
        top: a.z + heights.get(e.sectionId)! / 2,
      });
  }
  if (!points.length || points.length !== seen.size) throw Error("Empty frame or unused structural nodes.");
  const bottom = points.reduce((v, n) => Math.min(v, n.z), Infinity);
  const bases = points.filter((n) => Math.abs(n.z - bottom) < 1e-8).map((n) => n.id);
  if (
    net.nodes.some((n) => n.imposedDisplacementM) ||
    Object.values(net.stressData?.cases ?? {}).some((c) => Object.keys(c.movements ?? {}).length)
  )
    throw Error("Existing imposed movements require a separate study.");
  const supports = net.nodes.filter((n) => n.support.kind !== "free").sort((a, b) => a.id - b.id);
  const paths = pathReview(net, supports, { name: "Reference", beams, boxes: [], omitted: 0 });
  const seats: Bearing[] = [];
  const external: { node: number; basis: string }[] = [];
  supports.forEach(({ id, position, support }, i) => {
    const [role, name, drop, , , gap] = paths.rows[i];
    if (role === "Ambiguous") throw Error("Resolve the competing load paths at N" + id + " before solving.");
    if (role !== "Beam candidate") {
      external.push({ node: id, basis: role === "Equipment" ? String(name) : "No matching beam" });
      return;
    }
    const member = Number(String(name).slice(1)),
      e = elements[member];
    const a = nodes[e.nodeI],
      b = nodes[e.nodeJ];
    const fraction =
      ((position[0] - a.x) * (b.x - a.x) + (position[1] - a.y) * (b.y - a.y)) /
      ((b.x - a.x) ** 2 + (b.y - a.y) ** 2);
    const dropM = position[2] - a.z;
    if (
      !["rest", "guide"].includes(support.kind) ||
      e.type !== "frame" ||
      gap === "" ||
      +gap < 0 ||
      !(dropM > 0 && Number(drop) > 0 && fraction > 1e-6 && fraction < 1 - 1e-6) ||
      seats.some((s) => s.member === member && Math.abs(s.fraction - fraction) < 1e-6)
    )
      throw Error(
        "Check N" +
          id +
          " on M" +
          member +
          ". A separate horizontal rest or guide above the clear interior of a frame beam is required.",
      );
    seats.push({ node: id, positionM: position, kind: support.kind, member, fraction, dropM });
  });
  if (!seats.length) throw Error("No seats directly above a beam axis within 250 mm.");
  return { frame, bases, external, seats };
}
