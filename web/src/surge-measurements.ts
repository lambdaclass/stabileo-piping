import type { SurgeTrace } from "./surge-trace.ts";
import type { Timeline } from "./surge-timeline.ts";

// Mirror experimental/transient-review/compare_measurements.py. Field data
// remains separate from the simulated timeline, run record and model.
const channels = ["head_m", "probe_ux_m", "probe_uy_m", "probe_uz_m"] as const;
export type Channel = typeof channels[number];

export function channelFor(axis: number): Channel {
  const channel = channels[axis];
  if (!channel) throw Error("Select head or one signed motion component.");
  return channel;
}

export function fieldContract(model: Timeline, selected: number, trace: SurgeTrace,
  channel: Channel, count: number, synthetic: boolean) {
  const probe = model.probes[selected];
  const head = channel === "head_m";
  const available = head ? model.probeSteps.length : model.times.length;
  if (!head && !probe.motion) throw Error("No motion recorded at this probe.");
  if (!Number.isSafeInteger(count) || count < 2 || count > available)
    throw Error("Enter a sample count between 2 and " + available + ".");
  return {
    format: "piping-field-history/v1",
    run_id: trace.run, network_sha256: trace.revision, probe_node_id: probe.nodeId,
    probe_point: head ? "node" : probe.motion!.point, channel, unit: "m",
    reference: head ? "totalHeadModelDatum" : "plantAxesFromSolveStart",
    time_origin: "solveStart", source: synthetic ? "synthetic" : "field", samples: count,
  };
}

export type Overlay = {
  synthetic: boolean;
  axis: number;
  steps: number[];
  values: number[];
  residuals: number[];
  worst: number;
  rms: number;
  mean: number;
  available: number;
};

// Treat overlay files as untrusted. Recheck every time and predicted value
// against this solve. No matching by index, rounding, resampling or time shift.
export function readOverlay(input: unknown, model: Timeline, selected: number, trace: SurgeTrace): Overlay {
  if (!input || typeof input !== "object") throw Error("Choose a measurement overlay JSON.");
  const data = input as Record<string, unknown>;
  const probe = model.probes[selected];
  if (data.format !== "piping-measurements/v1" || typeof data.synthetic !== "boolean" ||
      !Array.isArray(data.samples)) throw Error("Expected an overlay from compare_measurements.py.");
  if (data.run_id !== trace.run || data.network_sha256 !== trace.revision)
    throw Error("The measurement file belongs to another solve or network revision.");
  if (data.probe_node_id !== probe.nodeId) throw Error("Select the probe recorded in this file first.");
  const axis = channels.findIndex(c => c === data.channel);
  const contract = fieldContract(model, selected, trace, channelFor(axis), data.samples.length, data.synthetic);
  if (data.probe_point !== contract.probe_point) throw Error("The physical probe location differs.");
  const steps: number[] = [], values: number[] = [], residuals: number[] = [];
  let i = 0, worst = 0, sum = 0, squares = 0;
  for (const sample of data.samples) {
    if (!Array.isArray(sample) || sample.length !== 3 || !sample.every(Number.isFinite))
      throw Error("Every measurement needs a finite time, reading and prediction.");
    const [t, value, predicted] = sample;
    while (i < model.times.length && model.times[i] < t) i++;
    if (model.times[i] !== t) throw Error("Sample times must increase and match the solve exactly.");
    const expected = axis === 0 ? probe.headM[model.probeIndex[i]] : probe.motion!.translationM[i][axis - 1];
    if (expected === undefined) throw Error("No hydraulic head was saved for this time.");
    if (expected !== predicted) throw Error("The predicted reading differs from this solve.");
    const error = value - expected;
    if (Math.abs(error) > Math.abs(residuals[worst] ?? 0)) worst = steps.length;
    sum += error;
    squares += error * error;
    steps.push(i++);
    values.push(value);
    residuals.push(error);
  }
  if (!Number.isFinite(squares) || !Number.isFinite(sum)) throw Error("Residuals exceed the numeric range.");
  return { synthetic: data.synthetic, axis, steps, values, residuals, worst,
    rms: Math.sqrt(squares / steps.length), mean: sum / steps.length,
    available: axis === 0 ? model.probeSteps.length : model.times.length };
}
