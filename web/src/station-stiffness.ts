// Converts load/deflection pairs for HX-201 into the spring inputs used by
// experimental/station-structure/flexible-bases.mjs. It checks the record and
// the numbers. It cannot check that a test happened or that a report is genuine.
export const EVIDENCE_SCHEMA = "hx201-stiffness-evidence/1";
export const REVIEW_SCHEMA = "hx201-stiffness-review/1";

const GROUPS = ["pump", "exchanger", "steelBase"] as const;
const COMPONENTS = ["fx", "fy", "fz", "mx", "my", "mz"] as const;
export type StiffnessGroup = (typeof GROUPS)[number];
export type StiffnessComponent = (typeof COMPONENTS)[number];
export type Spring = { translationKnM: number; rotationKnmRad: number };
type Kind = "translation" | "rotation";
type Pair = [load: number, movement: number];
type Range = { negative: number; positive: number };

/** Connections and steel bases in the HX-201 model. The one-way pump rests N4 and N6 have no rotational spring. */
export const LOCATIONS: Record<StiffnessGroup, Record<Kind, readonly number[]>> = {
  pump: { translation: [4, 5, 6, 7], rotation: [5, 7] },
  exchanger: { translation: [17, 46], rotation: [17, 46] },
  steelBase: bothKinds([
    1, 2, 3, 4, 5, 6, 13, 14, 15, 16, 21, 22, 23, 24, 52, 53, 56, 57, 60, 61, 64, 65, 66, 67, 70, 71, 74, 75, 78, 79,
    82, 83, 86, 87, 90, 91, 94, 95, 98, 99, 102, 103, 106, 107, 110, 111, 112,
  ]),
};
function bothKinds(nodes: number[]) {
  return { translation: nodes, rotation: nodes };
}

/** Screening limits chosen for this workflow. They do not come from a code or standard. */
export const LIMITS = Object.freeze({
  fitLoadsPerDirection: 3,
  heldOutLoadsPerDirection: 2,
  sampledSteelBases: 2,
  fitError: 0.05, // largest residual / largest movement, against the series' own line
  heldOutError: 0.1, // same ratio on the held-out run, against the adopted spring
  spread: 0.1, // any series stiffness against the adopted spring
  uncertainty: 0.1, // first-order bound on stiffness from the stated reading errors
});

const UNITS = {
  force: { N: 1e-3, kN: 1 },
  moment: { "N·m": 1e-3, "kN·m": 1 },
  translation: { mm: 1e-3, m: 1 },
  rotation: { mrad: 1e-3, rad: 1 },
} as const;

type Row = Record<string, unknown>;

function fail(message: string): never {
  throw Error("Stiffness evidence: " + message);
}

/** A plain object with exactly these fields. Unknown fields may hide a typo or an unread condition. */
function record(value: unknown, where: string, keys: readonly string[]): Row {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(where + " must be an object.");
  const missing = keys.filter((k) => !Object.hasOwn(value, k));
  if (missing.length) fail(where + " is missing " + missing.join(", ") + ".");
  const extra = Object.keys(value).filter((k) => !keys.includes(k));
  if (extra.length) fail(where + " has unknown fields: " + extra.join(", ") + ".");
  return value as Row;
}
function text(value: unknown, where: string): string {
  return typeof value === "string" && value.trim() ? value.trim() : fail(where + " must be non-empty text.");
}
function choice<T extends string>(value: unknown, where: string, allowed: readonly T[]): T {
  return allowed.includes(value as T) ? (value as T) : fail(where + " must be " + allowed.join(" or ") + ".");
}
function list(value: unknown, where: string): unknown[] {
  return Array.isArray(value) && value.length ? value : fail(where + " must be a non-empty list.");
}
function sha256(value: unknown, where: string): string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value)
    ? value
    : fail(where + " must be a lowercase SHA-256.");
}
function isoDate(value: unknown, where: string): string {
  const s = text(value, where);
  const d = new Date(s + "T00:00:00Z");
  if (!/^\d{4}-\d\d-\d\d$/.test(s) || Number.isNaN(+d) || d.toISOString().slice(0, 10) !== s)
    fail(where + " must be a real date, YYYY-MM-DD.");
  return s;
}
function factor(value: unknown, where: string, units: Record<string, number>): number {
  return units[choice(value, where, Object.keys(units))];
}

function readSource(value: unknown, i: number, measured: boolean) {
  const at = "sources[" + i + "]";
  const s = record(value, at, ["id", "kind", "title", "revision", "date", "issuer", "locator", "calibration", "sha256"]);
  if (s.kind !== (measured ? "test-report" : "generated"))
    fail(at + ".kind must be " + (measured ? "test-report for measured" : "generated for synthetic") + " evidence.");
  if (!measured && (s.calibration !== null || s.sha256 !== null))
    fail(at + " is synthetic, so calibration and sha256 must be null.");
  return {
    id: text(s.id, at + ".id"),
    kind: s.kind as string,
    title: text(s.title, at + ".title"),
    revision: text(s.revision, at + ".revision"),
    date: isoDate(s.date, at + ".date"),
    issuer: text(s.issuer, at + ".issuer"),
    locator: text(s.locator, at + ".locator"),
    calibration: measured ? text(s.calibration, at + ".calibration") : null,
    sha256: measured ? sha256(s.sha256, at + ".sha256") : null,
  };
}

function readRun(value: unknown, at: string, perDirection: number, loadUnit: number, movementUnit: number) {
  const r = record(value, at, ["run", "pairs"]);
  const pairs = list(r.pairs, at + ".pairs").map((p, i): Pair => {
    if (!Array.isArray(p) || p.length !== 2 || !p.every((v) => typeof v === "number" && Number.isFinite(v)))
      fail(at + ".pairs[" + i + "] must be two finite numbers, [load, movement].");
    return [p[0] * loadUnit, p[1] * movementUnit];
  });
  for (const sign of [-1, 1])
    if (new Set(pairs.map((p) => p[0]).filter((f) => f * sign > 0)).size < perDirection)
      fail(at + " needs at least " + perDirection + " different loads in each direction.");
  return { run: text(r.run, at + ".run"), pairs };
}

const largest = (values: number[]) => values.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
/** Largest movement residual about u = F / k, relative to the largest movement in the run. */
const lineError = (pairs: Pair[], k: number) =>
  largest(pairs.map(([f, u]) => u - f / k)) / largest(pairs.map((p) => p[1]));
const span = (pairs: Pair[]): Range => ({
  negative: pairs.reduce((m, p) => Math.min(m, p[0]), 0),
  positive: pairs.reduce((m, p) => Math.max(m, p[0]), 0),
});
/** The part of the load range present in every run. */
const common = (ranges: Range[]): Range => ({
  negative: Math.max(...ranges.map((r) => r.negative)),
  positive: Math.min(...ranges.map((r) => r.positive)),
});

/**
 * Validates one evidence file and returns springs plus the audit behind them.
 * Throws if anything is missing, out of scope or outside LIMITS. A returned
 * review is always on hold: it supports an input value, not an approval.
 */
export function readStiffnessEvidence(value: unknown) {
  const doc = record(value, "file", [
    "schema", "id", "basis", "statement", "scope", "units", "method", "sources", "steelBaseSampling", "series",
  ]);
  if (doc.schema !== EVIDENCE_SCHEMA) fail("schema must be " + EVIDENCE_SCHEMA + ".");
  const basis = choice(doc.basis, "basis", ["synthetic", "measured"]);
  const measured = basis === "measured";

  const rawScope = record(doc.scope, "scope", ["station", "axes", "networkSha256", "frameSha256"]);
  const scope = {
    station: choice(rawScope.station, "scope.station", ["HX-201"]),
    axes: choice(rawScope.axes, "scope.axes", ["plant"]),
    networkSha256: sha256(rawScope.networkSha256, "scope.networkSha256"),
    frameSha256: sha256(rawScope.frameSha256, "scope.frameSha256"),
  };
  const rawMethod = record(doc.method, "method", ["loading", "movementReference", "setup"]);
  const method = {
    loading: choice(rawMethod.loading, "method.loading", ["single-component"]),
    movementReference: choice(rawMethod.movementReference, "method.movementReference", ["ground"]),
    setup: text(rawMethod.setup, "method.setup"),
  };
  const units = record(doc.units, "units", Object.keys(UNITS));
  const scale = {
    translation: [factor(units.force, "units.force", UNITS.force),
      factor(units.translation, "units.translation", UNITS.translation)],
    rotation: [factor(units.moment, "units.moment", UNITS.moment),
      factor(units.rotation, "units.rotation", UNITS.rotation)],
  };
  const sources = list(doc.sources, "sources").map((s, i) => readSource(s, i, measured));
  if (new Set(sources.map((s) => s.id)).size !== sources.length) fail("source ids must be unique.");
  const steelBaseSampling = text(doc.steelBaseSampling, "steelBaseSampling");

  const seen = new Set<string>();
  const once = (key: string, what: string) => {
    if (seen.has(key)) fail(what + " is repeated.");
    seen.add(key);
  };
  const series = list(doc.series, "series").map((raw, i) => {
    let at = "series[" + i + "]";
    const s = record(raw, at, ["group", "node", "component", "source", "uncertainty", "fit", "heldOut"]);
    const group = choice(s.group, at + ".group", GROUPS);
    const component = choice(s.component, at + ".component", COMPONENTS);
    const kind: Kind = component[0] === "f" ? "translation" : "rotation";
    const node = s.node as number;
    if (!LOCATIONS[group][kind].includes(node)) fail(at + ": N" + String(node) + " has no " + group + " " + kind + " spring.");
    at = group + " N" + node + " " + component;
    once("series:" + at, at);
    const source = text(s.source, at + ".source");
    if (!sources.some((q) => q.id === source)) fail(at + " cites unknown source " + source + ".");

    const [loadUnit, movementUnit] = scale[kind];
    const fit = readRun(s.fit, at + " fit", LIMITS.fitLoadsPerDirection, loadUnit, movementUnit);
    const heldOut = readRun(s.heldOut, at + " heldOut", LIMITS.heldOutLoadsPerDirection, loadUnit, movementUnit);
    for (const r of [fit, heldOut]) {
      once("run:" + r.run, "Run " + r.run); // Also keeps the held-out run separate from the fit.
      once("pairs:" + JSON.stringify(r.pairs), at + ": the data of another run");
    }
    const fitRange = span(fit.pairs), heldOutRange = span(heldOut.pairs);
    const fitLoads = new Set(fit.pairs.map((p) => p[0]));
    if (heldOut.pairs.some((p) => p[0] !== 0 && fitLoads.has(p[0]))) fail(at + ": held-out loads must differ from the fit loads.");
    if (heldOutRange.negative < fitRange.negative || heldOutRange.positive > fitRange.positive)
      fail(at + ": held-out loads must lie inside the fit range.");

    const u = record(s.uncertainty, at + " uncertainty", ["load", "movement"]);
    for (const v of [u.load, u.movement])
      if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) fail(at + ": reading uncertainties must be finite and positive.");
    const uncertainty = { load: (u.load as number) * loadUnit, movement: (u.movement as number) * movementUnit };

    // Least-squares flexibility through the zeroed origin, because the model spring has no offset.
    const loadSquared = fit.pairs.reduce((t, p) => t + p[0] * p[0], 0);
    const flexibility = fit.pairs.reduce((t, p) => t + p[0] * p[1], 0) / loadSquared;
    const stiffness = 1 / flexibility;
    if (!(stiffness > 0) || !Number.isFinite(stiffness)) fail(at + ": movement does not follow the load.");
    if (!largest(heldOut.pairs.map((p) => p[1]))) fail(at + ": the held-out run shows no movement.");
    return {
      group, node, component, kind, source,
      runs: { fit: fit.run, heldOut: heldOut.run },
      stiffness, flexibility,
      fitError: lineError(fit.pairs, stiffness),
      // |dc| / c <= sum|F| / sum F² · (δu / c + δF), near the fitted line.
      uncertaintyRatio: (fit.pairs.reduce((t, p) => t + Math.abs(p[0]), 0) / loadSquared) *
        (uncertainty.movement / flexibility + uncertainty.load),
      uncertainty,
      checkedRange: common([fitRange, heldOutRange]),
      pairs: { fit: fit.pairs, heldOut: heldOut.pairs },
    };
  });
  const unused = sources.filter((q) => !series.some((s) => s.source === q.id));
  if (unused.length) fail("no series cites source " + unused.map((q) => q.id).join(", ") + ".");

  // Coverage. The study has one spring value per group and kind, so all three axes must support it.
  const rejected: string[] = [];
  const audited: Array<Omit<(typeof series)[number], "kind"> & { heldOutError: number; adoptedDifference: number }> = [];
  const review = (group: StiffnessGroup, kind: Kind) => {
    const rows = series.filter((s) => s.group === group && s.kind === kind);
    const nodes = LOCATIONS[group][kind];
    for (const c of COMPONENTS.filter((q) => (q[0] === "f") === (kind === "translation"))) {
      const tested = rows.filter((s) => s.component === c).length;
      const needed = group === "steelBase" ? LIMITS.sampledSteelBases : nodes.length;
      if (tested < needed) fail(group + " " + c + " needs " + needed + " tested locations, found " + tested + ".");
    }
    // Mean flexibility, from fit runs only. Held-out pairs never influence it.
    const adopted = rows.length / rows.reduce((t, s) => t + s.flexibility, 0);
    for (const { kind: _, ...s } of rows) {
      const heldOutError = lineError(s.pairs.heldOut, adopted);
      const adoptedDifference = s.stiffness / adopted - 1;
      for (const [name, got, limit] of [
        ["fit error", s.fitError, LIMITS.fitError],
        ["reading uncertainty", s.uncertaintyRatio, LIMITS.uncertainty],
        ["difference from the adopted spring", Math.abs(adoptedDifference), LIMITS.spread],
        ["held-out error", heldOutError, LIMITS.heldOutError],
      ] as const)
        if (!(got <= limit)) rejected.push(group + " N" + s.node + " " + s.component + " " + name + " " +
          (100 * got).toFixed(1) + "% > " + 100 * limit + "%");
      audited.push({ ...s, heldOutError, adoptedDifference });
    }
    const values = rows.map((s) => s.stiffness);
    const testedNodes = nodes.filter((n) => rows.some((s) => s.node === n));
    return {
      stiffness: adopted, lowest: Math.min(...values), highest: Math.max(...values),
      testedNodes, untestedNodes: nodes.filter((n) => !testedNodes.includes(n)),
      checkedRange: common(rows.map((s) => s.checkedRange)),
    };
  };
  const both = (group: StiffnessGroup) => ({
    translation: review(group, "translation"), rotation: review(group, "rotation"),
  });
  const groups = { pump: both("pump"), exchanger: both("exchanger"), steelBase: both("steelBase") };
  if (rejected.length)
    fail("rejected. " + rejected.slice(0, 6).join("; ") + (rejected.length > 6 ? "; and " + (rejected.length - 6) + " more" : "") + ".");
  const spring = (g: StiffnessGroup): Spring => ({
    translationKnM: groups[g].translation.stiffness, rotationKnmRad: groups[g].rotation.stiffness,
  });

  return {
    schema: REVIEW_SCHEMA, status: "hold" as const, verdict: null,
    evidenceId: text(doc.id, "id"), basis, synthetic: !measured, statement: text(doc.statement, "statement"),
    stiffness: { pump: spring("pump"), exchanger: spring("exchanger"), steelBase: spring("steelBase") },
    units: { force: "kN", moment: "kN·m", translation: "m", rotation: "rad", stiffness: "kN/m; kN·m/rad" },
    scope, method, steelBaseSampling, sources, limits: LIMITS, groups, series: audited,
    warnings: [
      measured
        ? "Source identity, calibration and SHA-256 are recorded as declared. This reader does not open or authenticate the reports."
        : "Synthetic pairs. They exercise the import and say nothing about real HX-201 equipment, steel or foundations.",
      "The springs apply only within checkedRange. Compare every calculated support action with it.",
      "One value serves all three axes and every location in a group. Coupling between axes and between locations is not checked.",
      "Untested steel bases rely on the stated sampling reason. Strength, uplift, long-term settlement and temperature effects are not checked.",
      "The limits are workflow choices, not code requirements. An engineer must review the test and its use.",
    ],
  };
}
export type StiffnessReview = ReturnType<typeof readStiffnessEvidence>;
