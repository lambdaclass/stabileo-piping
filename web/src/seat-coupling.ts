import type { fixedSeatFrame } from "./seat-response.ts";
import type { Vec3 } from "./types.ts";
type Steel = ReturnType<typeof fixedSeatFrame>;
export const nextId = (o: object) => Math.max(...Object.keys(o).map(Number)) + 1;
export const STUB = Object.freeze({ lengthM: 1, stiffness: 3e9 }); // kN/m axial, kN·m/rad bending
export function fixed(nodeId: number) {
  return { nodeId, rx: true, ry: true, rz: true, rrx: true, rry: true, rrz: true } as const;
}

/**
 * Frame for the coupled command. It needs a free frame node at every pipe support,
 * so the listed supports get a short near-rigid stub, separate from the station
 * steel. It accepts no truss type: braces become frames with released end bending and torsion.
 */
export function coupledFrame(
  steel: Steel["model"] & { loads: Steel["weight"]["loads"] },
  tops: Record<number, number>,
  stubs: { node: number; positionM: Vec3 }[],
  localY: Vec3,
) {
  const frame = structuredClone(steel);
  const nodeOf = { ...tops };
  const e = steel.materials[1].e * 1000;
  const area = (STUB.stiffness * STUB.lengthM) / e;
  const sectionId = nextId(frame.sections);
  frame.sections[sectionId] = { id: sectionId, a: area, iy: area, iz: area, j: area };
  const [localYx, localYy, localYz] = localY;
  for (const {
    node,
    positionM: [x, y, z],
  } of stubs) {
    const base = nextId(frame.nodes),
      top = base + 1,
      id = nextId(frame.elements);
    frame.nodes[base] = { id: base, x, y, z: z - STUB.lengthM };
    frame.nodes[top] = { id: top, x, y, z };
    const stub = {
      id,
      type: "frame",
      nodeI: base,
      nodeJ: top,
      materialId: 1,
      sectionId,
      localYx,
      localYy,
      localYz,
    };
    frame.elements[id] = stub;
    frame.supports[nextId(frame.supports)] = fixed(base);
    nodeOf[node] = top;
  }
  for (const m of Object.values(frame.elements))
    if (m.type === "truss")
      Object.assign(m, {
        type: "frame",
        releaseMyStart: true,
        releaseMyEnd: true,
        releaseMzStart: true,
        releaseMzEnd: true,
        releaseTStart: true,
      });
  return { frame, nodeOf };
}
