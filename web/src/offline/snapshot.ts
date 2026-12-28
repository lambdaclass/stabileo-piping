import type { PipingBundle, SupportKind, SupportReactionResult, Vec3 } from "../types.ts";
import type { ReportInfo } from "../report-info.ts";

/**
 * Frozen, read-only review snapshot of a solved model. Plain data only: the offline viewer
 * renders it without the engine, so nothing in it can be recalculated or edited.
 *
 * Absent results stay absent (`null` or a missing case), never zero.
 */

export const SNAPSHOT_FORMAT = "stabileo-piping-offline-review";
export const SNAPSHOT_VERSION = 1;

export interface SnapshotReaction {
  nodeId: number;
  /** Operating reactions exerted by the support on the pipe, global axes, kN and kN·m. */
  opeForceKn: Vec3 | null;
  opeMomentKnm: Vec3 | null;
  /** Sustained reactions of the installed support state. */
  susForceKn: Vec3 | null;
  susMomentKnm: Vec3 | null;
}

interface RangeGap {
  /** Indices into the snapshot conditions, never arbitrary labels from a result. */
  from: number;
  to: number;
  reason: "duplicate" | "pressure change" | "incomplete run data" | "unverified";
}

export interface ReviewSnapshot {
  format: typeof SNAPSHOT_FORMAT;
  formatVersion: typeof SNAPSHOT_VERSION;
  generated: string;
  project: { name: string; titleBlock: Partial<ReportInfo> };
  revision: { label: string; fingerprint: string };
  units: Record<string, string>;
  conditions: { id: string; name: string; temperatureC: number | null; pressureBarG: number | null }[];
  /** Design verdict of the whole recalculated network, as the workbench reported it. */
  verdict: { design: string; overallPass: boolean };
  /** Diagnostics: solver state and review signals. Not a verdict. */
  verification: {
    stressConverged: boolean | null;
    hydraulicsConverged: boolean | null;
    usedNonlinearContact: boolean | null;
    unverifiedSifNodes: number[];
    maxStressRatio: number | null;
    /** Additive fields. Older v1 snapshots did not record these checks. */
    ignoredBendNodes?: number[];
    stressCertified?: boolean | null;
    hydraulicsCertified?: boolean | null;
    maxRatioUpperBound?: number | null;
    ranges?: { expected: number; verified: number; missing: number; invalid: number; gaps: RangeGap[] };
  };
  violations: string[];
  warnings: string[];
  issues: { severity: string; source: string; message: string; nodeId: number | null; edgeId: number | null }[];
  nodes: { id: number; name: string; position: Vec3; support: SupportKind }[];
  edges: {
    id: number; name: string; from: number; to: number; kind: string; dn: number | null; schedule: string; odM: number | null;
    /** Declared bend radius at the `to` corner. The offline view draws the corner sharp. */
    bendRadiusM: number | null;
  }[];
  /** Reactions by operating condition ID. A missing key means no per-case reactions were recorded. */
  reactions: Record<string, SnapshotReaction[]>;
}

function vec(v: unknown): Vec3 | null {
  return Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? [v[0], v[1], v[2]] : null;
}

function finite(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function flag(v: unknown, reported?: boolean): boolean | null {
  return reported !== false && typeof v === "boolean" ? v : null;
}

/** Summarize the recorded range checks without copying pressure or per-run results. */
function rangeEvidence({ network, evaluation }: PipingBundle) {
  const n = network.conditions.length;
  const expected = n * (n - 1) / 2;
  const order = new Map(network.conditions.map((c, i) => [c.id, i]));
  const runs = new Set(network.edges.map(e => e.id));
  const pairs = new Map<string, RangeGap | null>();
  let invalid = 0;
  for (const row of evaluation.stress.conditionRanges ?? []) {
    const from = order.get(row.fromCondition), to = order.get(row.toCondition);
    if (order.size !== n || from === undefined || to === undefined || from >= to) {
      invalid++;
      continue;
    }
    const key = from + ":" + to;
    const edges = row.edges ?? [];
    const reason = pairs.has(key) ? "duplicate"
      : edges.some(e => e.pressureChange != null) ? "pressure change"
      : !edges.length || edges.length !== runs.size || edges.some(e => !runs.has(e.edgeId))
          || new Set(edges.map(e => e.edgeId)).size !== runs.size ? "incomplete run data"
      : row.verified === true ? null : "unverified";
    pairs.set(key, reason ? { from, to, reason } : null);
  }
  const gaps = [...pairs.values()].filter(gap => gap !== null);
  return { expected, verified: pairs.size - gaps.length, missing: expected - pairs.size, invalid, gaps };
}

function reactionRows(list: SupportReactionResult[]): SnapshotReaction[] {
  return list.map(r => ({
    nodeId: r.nodeId,
    opeForceKn: vec(r.opeForceKn), opeMomentKnm: vec(r.opeMomentKnm),
    susForceKn: vec(r.susForceKn), susMomentKnm: vec(r.susMomentKnm),
  }));
}

const K = Uint32Array.from([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
  0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
  0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
  0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** SHA-256 in plain JS: `crypto.subtle` is missing outside secure contexts. */
export function sha256Hex(bytes: Uint8Array): string {
  const h = Uint32Array.from([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const length = Math.ceil((bytes.length + 9) / 64) * 64;
  const data = new Uint8Array(length);
  data.set(bytes);
  data[bytes.length] = 0x80;
  const view = new DataView(data.buffer);
  view.setUint32(length - 8, Math.floor(bytes.length / 0x20000000));
  view.setUint32(length - 4, (bytes.length * 8) >>> 0);
  const w = new Uint32Array(64);
  const rot = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rot(w[i - 15], 7) ^ rot(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rot(w[i - 2], 17) ^ rot(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
      const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  }
  return [...h].map(x => x.toString(16).padStart(8, "0")).join("");
}

export async function fingerprint(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  if (!globalThis.crypto?.subtle) return sha256Hex(bytes);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
}

/** Older v1 exports may have only the stress compiler's node warnings.
 * A declared radius alone says nothing about its use in the stress model. */
export function bendReview(data: Pick<ReviewSnapshot, "verification" | "warnings" | "verdict">) {
  const { verification, verdict } = data;
  const ignored = new Set(verification.ignoredBendNodes);
  for (const warning of data.warnings) {
    const node = /^Node (\d+):/.exec(warning);
    if (node && /bend radius/i.test(warning) && /ignored|falling back/i.test(warning)) {
      const id = Number(node[1]);
      if (Number.isSafeInteger(id)) ignored.add(id);
    }
  }
  // Never downgrade an independent design failure or an overload.
  const failed = verdict.design === "fail" || (verification.maxStressRatio ?? 0) > 1;
  return { ignored, verdict: ignored.size
    ? { design: failed ? "fail" : "incomplete", overallPass: false }
    : verdict };
}

export function buildSnapshot(
  bundle: PipingBundle,
  meta: { revisionLabel: string; fingerprint: string; titleBlock?: ReportInfo; generated?: string; outsideDiameter: (dn: number) => number | undefined },
): ReviewSnapshot {
  const { network, evaluation } = bundle;
  const { stress, hydraulics } = evaluation;
  const stressConverged = flag(stress.converged, stress.convergenceReported);
  const stressCertified = flag(stress.certificate?.linearCertified ?? stress.certificate?.certified, stress.certificate?.reported);
  const maxStressRatio = stressConverged ? finite(stress.maxRatio) : null;
  const bound = finite(stress.certificate?.maxRatioUpperBound);
  const reactions = new Map<string, SnapshotReaction[]>();
  const ambiguous = new Set<string>();
  if (stressConverged && network.conditions.length > 1) {
    for (const entry of stress.conditionReactions ?? []) {
      // An ambiguous case is left out rather than guessed.
      if (reactions.has(entry.conditionId) || ambiguous.has(entry.conditionId)) {
        ambiguous.add(entry.conditionId);
        reactions.delete(entry.conditionId);
        continue;
      }
      reactions.set(entry.conditionId, reactionRows(entry.reactions));
    }
  } else if (stressConverged && network.conditions.length === 1) {
    const id = stress.conditionId ?? network.conditions[0]?.id;
    if (id === network.conditions[0].id && stress.reactions) reactions.set(id, reactionRows(stress.reactions));
  }
  const titleBlock = Object.fromEntries(Object.entries(meta.titleBlock ?? {}).filter(([, v]) => typeof v === "string" && v.trim()));
  const snapshot: ReviewSnapshot = {
    format: SNAPSHOT_FORMAT,
    formatVersion: SNAPSHOT_VERSION,
    generated: meta.generated ?? new Date().toISOString(),
    project: { name: network.name, titleBlock },
    revision: { label: meta.revisionLabel, fingerprint: meta.fingerprint },
    units: { length: "m", displacement: "mm", force: "kN", moment: "kN·m", stress: "MPa", pressure: "bar(g)", temperature: "°C" },
    conditions: network.conditions.map(c => ({
      id: c.id, name: c.name ?? "", temperatureC: finite(c.temperatureC),
      pressureBarG: finite(c.pressurePa) === null ? null : c.pressurePa / 1e5,
    })),
    verdict: { design: evaluation.designVerdict, overallPass: evaluation.overallPass },
    verification: {
      stressConverged,
      hydraulicsConverged: flag(hydraulics.converged, hydraulics.convergenceReported),
      usedNonlinearContact: flag(stress.usedNonlinearContact),
      unverifiedSifNodes: [...(stress.unverifiedSifNodes ?? [])],
      ignoredBendNodes: stress.ignoredBendNodes,
      maxStressRatio,
      stressCertified,
      hydraulicsCertified: flag(hydraulics.certificate?.certified, hydraulics.certificate?.reported),
      maxRatioUpperBound: stressCertified && maxStressRatio !== null && bound !== null && bound >= maxStressRatio ? bound : null,
      ranges: rangeEvidence(bundle),
    },
    violations: [...(evaluation.violations ?? [])],
    warnings: [...new Set([...(stress.warnings ?? []), ...(hydraulics.warnings ?? [])])],
    issues: (evaluation.issues ?? []).map(i => ({
      severity: i.severity, source: i.source, message: i.message, nodeId: i.nodeId ?? null, edgeId: i.edgeId ?? null,
    })),
    nodes: network.nodes.map(n => ({ id: n.id, name: n.name ?? "", position: [...n.position] as Vec3, support: n.support })),
    edges: network.edges.map(e => {
      const dn = "dn" in e.kind && Number.isFinite(e.kind.dn) ? e.kind.dn : null;
      return {
        id: e.id, name: e.name ?? "", from: e.from, to: e.to, kind: e.kind.kind, dn,
        schedule: "schedule" in e.kind ? String(e.kind.schedule ?? "") : "",
        odM: dn === null ? null : meta.outsideDiameter(dn) ?? null,
        bendRadiusM: e.kind.kind === "pipe" && finite(e.kind.bendRadiusM) !== null && e.kind.bendRadiusM! > 0 ? e.kind.bendRadiusM! : null,
      };
    }),
    reactions: Object.fromEntries(reactions),
  };
  const { ignored, verdict } = bendReview(snapshot);
  snapshot.verification.ignoredBendNodes = [...ignored].sort((a, b) => a - b);
  snapshot.verdict = verdict;
  return snapshot;
}

/** JSON that is safe inside a `<script type="application/json">` element. */
export function embedJson(value: unknown) {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** One self-contained page: the snapshot as inert JSON and the bundled viewer inline. */
export function offlinePackageHtml(snapshot: ReviewSnapshot, viewerScript: string) {
  const script = viewerScript.replace(/\n\/\/# sourceMappingURL=\S*\s*$/, "\n").replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
  // The network fingerprint identifies the revision for comments. This separate
  // checksum covers the exact escaped JSON, including the frozen results.
  const json = embedJson(snapshot);
  const checksum = sha256Hex(new TextEncoder().encode(json));
  const title = `Offline review · ${snapshot.project.name}`;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="review-data-sha256" content="${checksum}">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:">
<title>${escapeHtml(title)}</title>
</head><body>
<noscript>This offline review needs JavaScript to draw the model.</noscript>
<p id="review-status" role="status" style="font:16px system-ui;margin:2rem">Checking offline review data. If the model does not appear, this file may be incomplete. Request a fresh export.</p>
<script id="review-data" type="application/json">${json}</script>
<script>${script}</script>
</body></html>
`;
}
