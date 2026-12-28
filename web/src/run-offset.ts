// The existing run editor treats shifts below 1e-9 m as a no-op.
export const sameOffset = (shift: number) => Math.abs(shift) < 1e-9;

/** Display only. A millimetre label must reproduce an endpoint exactly
 * in at least one direction, keep the sign and survive re-entry unchanged.
 * The full subtraction remains available when the short label differs. */
export function runOffset(from: number, to: number) {
  const delta = to - from;
  const shown = delta.toFixed(3);
  const parsed = Number(shown);
  if (parsed === delta) return { value: shown, title: "" };
  if (parsed !== 0 && sameOffset(parsed - delta) && (from + parsed === to || to - parsed === from))
    return { value: shown, title: "Unrounded offset " + delta + " m" };
  return { value: String(delta), title: "" };
}
