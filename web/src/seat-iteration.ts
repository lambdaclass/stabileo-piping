// Inverse multisecant iteration on seat translations. Least squares uses
// orthogonalized changes of residual, newest first. Reject dependent columns.
type V = number[];
type Sample = { q: V; residual: V };
type Trial = { next: V; forces: V; moments: V };
export type SeatStep = { iteration: number; motionResidualM: number; forceChangeKn: number | null };
const dot = (a: V, b: V) => a.reduce((sum, x, i) => sum + x * b[i], 0);
const add = (a: V, b: V, k: number) => a.map((v, i) => v + k * b[i]);
const diff = (a: V, b: V) => add(a, b, -1);
const norm = (v: V) => Math.max(...v.map(Math.abs));
function update(samples: Sample[], damping: number, relax: V, independence: number) {
  const basis: { y: V; x: V }[] = [];
  for (let i = samples.length - 1; i > 0; i--) {
    let y = diff(samples[i].residual, samples[i - 1].residual);
    let x = diff(samples[i].q, samples[i - 1].q);
    const scale = Math.hypot(...y);
    for (const b of basis) {
      const a = dot(y, b.y);
      y = add(y, b.y, -a);
      x = add(x, b.x, -a);
    }
    const length = Math.hypot(...y);
    if (length <= Math.max(1e-14, independence * scale)) continue;
    basis.push({ y: y.map((v) => v / length), x: x.map((v) => v / length) });
  }
  const { q, residual } = samples.at(-1)!;
  const scaled = (v: V) => v.map((x, i) => x * relax[i]);
  let next = add(q, scaled(residual), damping);
  for (const b of basis) next = add(next, add(b.x, scaled(b.y), damping), -dot(b.y, residual));
  return next;
}

export function iterateSeats<T extends Trial>(
  initialQ: V,
  evaluate: (q: V) => T,
  {
    maxSteps = 80,
    damping = 0.98,
    depth = 14,
    independence = 0.001,
    warmSteps = 34,
    progress = () => {},
  }: {
    maxSteps?: number;
    damping?: number;
    depth?: number;
    independence?: number;
    warmSteps?: number;
    progress?: (step: SeatStep, state: T) => void;
  } = {},
) {
  if (
    !Array.isArray(initialQ) ||
    !initialQ.length ||
    !initialQ.every(Number.isFinite) ||
    !Number.isInteger(maxSteps) ||
    maxSteps < 1 ||
    !Number.isInteger(depth) ||
    depth < 1 ||
    !Number.isInteger(warmSteps) ||
    warmSteps < 0 ||
    !(independence > 0 && independence < 1) ||
    !(damping > 0 && damping <= 1)
  )
    throw Error("Invalid iteration settings");
  let q = initialQ,
    initial: T | undefined,
    previous: (T & { residual?: V }) | undefined;
  const history: SeatStep[] = [],
    samples: Sample[] = [];
  const relax = q.map(() => 1);
  let warm = true;
  function run(q: V) {
    const trial = evaluate(q);
    if (
      !trial.next ||
      trial.next.length !== initialQ.length ||
      !trial.forces?.length ||
      trial.moments?.length !== trial.forces.length ||
      (initial && trial.forces.length !== initial.forces.length) ||
      ![...q, ...trial.next, ...trial.forces, ...trial.moments].every(Number.isFinite)
    )
      throw Error("Invalid coupled state");
    return trial;
  }
  while (history.length < maxSteps) {
    const trial = run(q);
    initial ??= trial;
    const residual = diff(trial.next, q);
    const motionResidualM = norm(residual);
    const forceChangeKn = previous ? norm(diff(trial.forces, previous.forces)) : null;
    const row = { iteration: history.length + 1, motionResidualM, forceChangeKn };
    history.push(row);
    progress(row, trial);
    if (motionResidualM <= 1e-11) {
      const check = run(trial.next);
      const replay = {
        forceResidualKn: norm(diff(trial.forces, check.forces)),
        momentResidualKnm: norm(diff(trial.moments, check.moments)),
        motionResidualM: norm(diff(trial.next, check.next)),
      };
      if (
        replay.forceResidualKn <= 1e-6 &&
        replay.momentResidualKnm <= 1e-6 &&
        replay.motionResidualM <= 1e-9
      )
        return { initial, final: check, history, replay };
    }
    // Near a change of friction direction a raw update can jump all the
    // way across the sticking interval. Damp by coordinate on reversal.
    if (warm && motionResidualM > 1e-6 && history.length <= warmSteps) {
      q = q.map((value, i) => {
        if (previous) {
          const last = previous.residual![i];
          if (last * residual[i] < 0 && Math.abs(residual[i]) > Math.abs(last) * 0.25)
            relax[i] = Math.max(1e-5, relax[i] * Math.max(0.12, (0.9 * last) / (last - residual[i])));
          else if (last * residual[i] > 0) relax[i] = Math.min(1, relax[i] * 1.35);
        }
        return value + relax[i] * residual[i];
      });
      previous = { ...trial, residual };
      continue;
    }
    // Keep the small step only on coordinates with extreme contact stiffness.
    // Other coordinates resume full multisecant updates after the warm-up.
    if (warm)
      relax.forEach((v, i) => {
        if (v > 0.002) relax[i] = 1;
      });
    warm = false;
    samples.push({ q, residual });
    if (samples.length > depth + 1) samples.shift();
    previous = trial;
    q = update(samples, damping, relax, independence);
  }
  throw Error("Failed to verify coupled seat motion in " + maxSteps + " iterations");
}
