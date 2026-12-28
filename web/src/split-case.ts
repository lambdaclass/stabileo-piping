import type { PipingEdge, PipingNetwork, Vec3 } from "./types.ts";

export type PumpGeometry = {shaftAxis?: Vec3; centerM?: Vec3};

// The sketch uses a horizontal shaft through a declared centre. Verify both
// outward connections from the current inputs, including unsolved geometry.
// This is a drawing guard, independent of nozzle load and equipment checks.
export function splitCaseIssue(net: PipingNetwork, pump: PipingEdge,
  geometry = (net.stressData?.pumps as Record<number, PumpGeometry> | undefined)?.[pump.id]) {
  const { shaftAxis, centerM } = geometry ?? {};
  if (!Array.isArray(shaftAxis) || !Array.isArray(centerM) || shaftAxis.length !== 3 || centerM.length !== 3 ||
      ![...shaftAxis,...centerM].every(Number.isFinite) ||
      shaftAxis[2] !== 0 || !(Math.hypot(...shaftAxis) > 0))
    return "Enter a horizontal shaft direction and centre for the split casing.";
  const point = (id: number) => net.nodes.find(n => n.id === id)?.position;
  const a = point(pump.from), b = point(pump.to);
  const subtract = (p: Vec3,q: Vec3) => p.map((v,i) => v-q[i]) as Vec3;
  const dot = (u: Vec3,v: Vec3) => u[0]*v[0]+u[1]*v[1]+u[2]*v[2];
  if (!a || !b || ![...a,...b].every(Number.isFinite)) return "Check the two flange positions.";
  const span = subtract(b,a);
  const length = Math.hypot(...span);
  const axis = span.map(v => v/length) as Vec3;
  const eps = 1e-8;
  if (!(length > 0) || Math.abs(axis[2]) > eps || Math.abs(dot(axis,shaftAxis)) > eps*Math.hypot(...shaftAxis))
    return "Set the two side connections at the same elevation, across the horizontal shaft.";
  const offset = subtract(centerM,a);
  const depth = dot(offset,axis);
  if (!(depth > 0 && depth < length) || Math.hypot(...offset.map((d,i) => d-depth*axis[i])) > eps*length)
    return "The split casing centre must lie between the two flange faces.";
  for (const [id, flange, sign] of [[pump.from,a,-1],[pump.to,b,1]] as const) {
    const links = net.edges.filter(e => e.id !== pump.id && (e.from === id || e.to === id));
    const e = links[0];
    const far = links.length === 1 && e.kind.kind === "pipe" ? point(e.from === id ? e.to : e.from) : undefined;
    if (far) {
      const run = subtract(far,flange);
      const size = Math.hypot(...run);
      if (size > 0 && Math.hypot(...run.map((v,i)=> v/size-sign*axis[i])) <= eps) continue;
    }
    return "Check N" + id + ". Each flange needs one outward pipe on the line through both side connections.";
  }
}
