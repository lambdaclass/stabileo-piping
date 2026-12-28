// All moments are about the point named by their row. Both frames use Z up.
import { sampleClock } from "./receiver-clock.ts";
import { type Reaction, type Vector } from "./surge-support.ts";

export interface Placement {
  nodeId: number;
  rotationZDeg: number;
  /** Lever arm from the receiver node to the pipe support, in receiver axes. */
  receiverToSupportM: Vector;
}

function rotation(deg: number) {
  if (!Number.isFinite(deg) || Math.abs(deg) > 180) throw Error("Use a Z rotation from −180° to 180°.");
  // Preserve zeros on axis-aligned models, including at half turns.
  if (deg === 0) return [1, 0];
  if (Math.abs(deg) === 90) return [0, Math.sign(deg)];
  if (Math.abs(deg) === 180) return [-1, 0];
  const theta = (deg * Math.PI) / 180;
  return [Math.cos(theta), Math.sin(theta)];
}

export function placedHistory(row: Reaction, placement: Placement) {
  const { nodeId, rotationZDeg, receiverToSupportM: arm } = placement;
  if (!Number.isSafeInteger(nodeId) || nodeId <= 0 || nodeId > 2147483647)
    throw Error("Enter a receiving node from 1 to 2147483647.");
  if (arm.length !== 3 || !arm.every(Number.isFinite))
    throw Error("Enter all three offsets in mm. Use zero for coincident points.");
  const [a, b, c] = arm;
  const [cos, sin] = rotation(rotationZDeg);
  const rotate = ([x, y, z]: Vector): Vector => [cos * x - sin * y, sin * x + cos * y, z];
  if (row.timesS.length !== row.forceKn.length || row.timesS.length !== row.momentKnm.length)
    throw Error("Missing midpoint loads.");
  return row.timesS.map((time, i) => {
    const f = row.forceKn[i],
      m = row.momentKnm[i];
    if (f.length !== 3 || m.length !== 3 || !f.every(Number.isFinite) || !m.every(Number.isFinite))
      throw Error("Expected six finite load components.");
    // The raw record acts on the pipe. Reverse both signs exactly once.
    const [fx, fy, fz] = rotate(f);
    const [mx, my, mz] = rotate(m);
    const values = [time, -fx, -fy, -fz, -mx - b * fz + c * fy, -my - c * fx + a * fz, -mz - a * fy + b * fx];
    if (!values.every(Number.isFinite)) throw Error("Invalid mapped load. Check offsets and units.");
    return values.map((v) => (v === 0 ? 0 : v));
  });
}

export function placementReview(row: Reaction, placement: Placement, durationS: number, steps: number) {
  const samples = placedHistory(row, placement);
  const clock = sampleClock(row.timesS, (i) => samples[i].slice(1), durationS, steps);
  return { ...clock, placement, samples };
}
