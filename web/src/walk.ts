import type { Vec3 } from "./types.ts";

/** Eye in plant metres, yaw from +X towards +Y, positive pitch looks up (+Z). */
export type WalkState = { eye: Vec3; yawDeg: number; pitchDeg: number };

export const walkKeys: ReadonlySet<string> = new Set([
  "KeyW", "KeyA", "KeyS", "KeyD", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown",
]);

const rad = Math.PI / 180;
export const maxWalkPitchDeg = 89;
export const maxWalkFrameMs = 250;

function point(v: Vec3): Vec3 {
  if (!Array.isArray(v) || v.length !== 3 ||
      !Number.isFinite(v[0]) || !Number.isFinite(v[1]) || !Number.isFinite(v[2]))
    throw Error("Use three finite plant coordinates in metres.");
  return v;
}

function yaw(angle: number) {
  if (!Number.isFinite(angle)) throw Error("Enter a finite yaw in degrees.");
  const a = angle % 360;
  return a >= 180 ? a - 360 : a < -180 ? a + 360 : a || 0;
}

function pitch(angle: number) {
  if (!Number.isFinite(angle)) throw Error("Enter a finite pitch in degrees.");
  // Avoid the singular lookAt direction parallel to camera.up.
  return Math.max(-maxWalkPitchDeg, Math.min(maxWalkPitchDeg, angle));
}

export function walkState(eye: Vec3, yawDeg = 0, pitchDeg = 0): WalkState {
  return { eye: [...point(eye)], yawDeg: yaw(yawDeg), pitchDeg: pitch(pitchDeg) };
}

/** Start from a known floor station. No ground elevation is inferred from the pipe model. */
export function walkAt(feet: Vec3, eyeHeightM: number, yawDeg = 0, pitchDeg = 0): WalkState {
  const [x, y, z] = point(feet);
  if (!Number.isFinite(eyeHeightM) || !(eyeHeightM > 0) || z + eyeHeightM === z)
    throw Error("Enter a positive eye height in metres.");
  return walkState([x, y, z + eyeHeightM], yawDeg, pitchDeg);
}

/** Preserve an existing view direction. An exactly vertical view has no heading, so use +X. */
export function walkFromPose(eye: Vec3, target: Vec3): WalkState {
  point(eye);
  point(target);
  const x = target[0] - eye[0], y = target[1] - eye[1], z = target[2] - eye[2];
  const horizontal = Math.hypot(x, y);
  if (!Number.isFinite(horizontal) || !Number.isFinite(z) || (!horizontal && !z))
    throw Error("Choose a look target distinct from the eye position.");
  return walkState(eye, horizontal ? Math.atan2(y, x) / rad : 0, Math.atan2(z, horizontal) / rad);
}

// Preserve exact plant axes when looking or walking along a cardinal direction.
function heading(degrees: number) {
  const a = yaw(degrees);
  const c = Math.abs(a) === 90 ? 0 : Math.cos(a * rad);
  const s = a === -180 ? 0 : Math.sin(a * rad);
  return { c, s };
}

/** Compatible with PipingViewer3D.capturePose(). The focus distance does not affect walking speed. */
export function walkPose(state: WalkState, focusM = 1) {
  if (!Number.isFinite(focusM) || focusM <= 0) throw Error("Use a positive look distance in metres.");
  const eye: Vec3 = [...point(state.eye)];
  const { c, s } = heading(state.yawDeg);
  const tilt = pitch(state.pitchDeg) * rad;
  const run = focusM * Math.cos(tilt);
  const target = point([eye[0] + run * c, eye[1] + run * s, eye[2] + focusM * Math.sin(tilt)]);
  if (target[0] === eye[0] && target[1] === eye[1])
    throw Error("Look distance is too small for these plant coordinates.");
  return { eye, target, zoom: 1, orthographic: false };
}

export function turnWalk(state: WalkState, deltaYawDeg: number, deltaPitchDeg: number): WalkState {
  const nextYaw = yaw(state.yawDeg + deltaYawDeg);
  const nextPitch = pitch(state.pitchDeg + deltaPitchDeg);
  if (nextYaw === state.yawDeg && nextPitch === state.pitchDeg) return state;
  return walkState(state.eye, nextYaw, nextPitch);
}

/**
 * Integrate a constant set of KeyboardEvent.code values over a visible frame.
 * Clear keys and reset the previous timestamp on blur or visibility changes.
 * A stale interval is discarded in full to avoid resuming with a jump.
 */
export function walkStep(
  state: WalkState, keys: ReadonlySet<string>, elapsedMs: number,
  speedMps = 1.5, turnDegPerSec = 90,
): WalkState {
  if (!Number.isFinite(speedMps) || speedMps < 0 || !Number.isFinite(turnDegPerSec) || turnDegPerSec < 0)
    throw Error("Use finite nonnegative walking and turning speeds.");
  if (!(elapsedMs > 0 && elapsedMs <= maxWalkFrameMs) || !keys.size) return state;

  const axis = (positive: string, negative: string) => Number(keys.has(positive)) - Number(keys.has(negative));
  const dt = elapsedMs / 1000;
  const turn = axis("ArrowLeft", "ArrowRight") * turnDegPerSec * dt;
  const tilt = axis("ArrowUp", "ArrowDown") * turnDegPerSec * dt;
  const view = turnWalk(state, turn, tilt);
  const forward = axis("KeyW", "KeyS"), left = axis("KeyA", "KeyD");
  const length = Math.hypot(forward, left);
  if (!length || !speedMps) return view;

  // Integrate the horizontal arc exactly when turning while walking. The chord
  // follows the midpoint heading and is shorter than the distance travelled.
  const half = turn * rad / 2;
  const chord = speedMps * dt * (half ? Math.sin(half) / half : 1) / length;
  const { c, s } = heading(state.yawDeg + turn / 2);
  const [x, y, z] = point(state.eye);
  const eye = point([x + chord * (forward * c - left * s), y + chord * (forward * s + left * c), z]);
  return { ...view, eye };
}
