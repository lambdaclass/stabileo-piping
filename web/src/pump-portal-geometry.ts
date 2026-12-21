import type { StructuralLayer, StructuralPreview } from "./structure.ts";
import type { Vec3 } from "./types.ts";
import { Vector3 } from "three";

type Member = StructuralPreview["members"][number];

function profile(layer: StructuralLayer, m: Member) {
  const s = layer.data.sections[m.attrs.sectionId!];
  if (
    !s ||
    (s.shape !== "H" && s.shape !== "I") ||
    s.rotation ||
    m.attrs.rollAngle ||
    m.attrs.localYx != null ||
    m.attrs.localYy != null ||
    m.attrs.localYz != null ||
    m.attrs.variableSection
  )
    return;
  const { b = 0, h = 0, tw = 0, tf = 0 } = s;
  if (![b, h, tw, tf].every(Number.isFinite) || !(b > tw && tw > 0 && h > 2 * tf && tf > 0)) return;
  return { shape: s.shape, b, h, tw, tf };
}

// The placed preview supplies dimensions only. Do not infer joint fixity,
// material, or structural connectivity from intersecting member boxes.
export function portalGeometry(layer: StructuralLayer) {
  const ends = new Map<number, Member[]>();
  for (const m of layer.data.members)
    for (const n of [m.nodeI, m.nodeJ]) {
      const list = ends.get(n) ?? [];
      list.push(m);
      ends.set(n, list);
    }
  const world = (v: Vec3) => new Vector3(...v).applyMatrix4(layer.matrixWorld).toArray();
  // Stabileo uses source +X as the local depth axis on a vertical column.
  const y = new Vector3(0, -1, 0).transformDirection(layer.matrixWorld).toArray();
  function column(beam: Member, top: number) {
    const side = ends.get(top)!;
    if (side.length !== 2) return;
    const col = side.find((m) => m.id !== beam.id);
    if (!col) return;
    const bottom = col.nodeI === top ? col.nodeJ : col.nodeI;
    const base = world(col.nodeI === top ? col.end : col.start);
    const knee = world(top === beam.nodeI ? beam.start : beam.end);
    const section = profile(layer, col);
    if (
      !section ||
      ends.get(bottom)?.length !== 1 ||
      !(knee[2] > base[2] + 1e-6) ||
      Math.hypot(base[0] - knee[0], base[1] - knee[1]) > 1e-8
    )
      return;
    return { member: col.id, bottom, top, base, section };
  }
  return (beam: Member) => {
    const section = profile(layer, beam);
    if (!section) return;
    const left = column(beam, beam.nodeI),
      right = column(beam, beam.nodeJ);
    if (!left || !right || left.member === right.member) return;
    return { section, left, right, columnLocalY: y };
  };
}

export type PortalGeometry = NonNullable<ReturnType<ReturnType<typeof portalGeometry>>>;
