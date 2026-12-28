import type { ComparisonCase, EndFactors, Report } from "./commercial-benchmark.ts";
import {
  difference,
  isEndAction,
  isEndpoint,
  units,
  type Limits,
  type Quantity,
  type Row,
} from "./commercial-rows.ts";

export type Member = { a: number; b: number; ends: [Map<Quantity, Row | null>, Map<Quantity, Row | null>] };
export const endQuantities = ["End force", "End moment", "End S_L", "End S_E"] as const;
export function members(c: ComparisonCase) {
  const byPair = new Map<string, Member>();
  // Retain runs where every known end was withheld. Never supply a value
  // from an unmatched record or from an undirected run maximum.
  for (const [node, to] of c.unstressedEnds ?? []) {
    if (!Number.isSafeInteger(node) || !Number.isSafeInteger(to) || node === to) continue;
    const a = Math.min(node, to),
      b = Math.max(node, to);
    byPair.set(a + "/" + b, { a, b, ends: [new Map(), new Map()] });
  }
  for (const omission of c.unmatched) {
    const m = /^End\b[^·]*?\bN(\d+) toward N(\d+)\b/.exec(omission);
    if (!m) continue;
    const a = Math.min(+m[1], +m[2]),
      b = Math.max(+m[1], +m[2]);
    if (a !== b && Number.isSafeInteger(a) && Number.isSafeInteger(b))
      byPair.set(a + "/" + b, { a, b, ends: [new Map(), new Map()] });
  }
  for (const row of c.rows) {
    if (!isEndpoint(row)) continue;
    const { node, to, quantity } = row;
    if (to === null || !Number.isSafeInteger(node) || !Number.isSafeInteger(to) || node === to)
      throw Error("Invalid endpoint identifiers.");
    if (row.reference.length !== (isEndAction(row) ? 3 : 1)) throw Error("Invalid endpoint components.");
    difference(row, {});
    const a = Math.min(node, to),
      b = Math.max(node, to),
      key = a + "/" + b;
    let pair = byPair.get(key);
    if (!pair) {
      pair = { a, b, ends: [new Map(), new Map()] };
      byPair.set(key, pair);
    }
    const end = pair.ends[node === a ? 0 : 1];
    // Two observations at the same directed location cannot be assigned uniquely.
    end.set(quantity, end.has(quantity) ? null : row);
  }
  return [...byPair.values()].sort((x, y) => x.a - y.a || x.b - y.b);
}

export function endFields(c: ComparisonCase) {
  const seen = new Set(c.rows.map((r) => r.quantity));
  return endQuantities.filter(
    (q) =>
      seen.has(q) ||
      q === "End force" ||
      q === "End moment" ||
      (q === "End S_L" && (seen.has("S_L") || c.name.includes("(SUS)"))) ||
      (q === "End S_E" && (seen.has("S_E") || c.name.includes("(EXP)"))),
  );
}

export function endCoverage(c: ComparisonCase, pairs = members(c)) {
  const fields = endFields(c);
  return fields.map((q) => {
    let count = 0,
      both = 0,
      sum = 0;
    for (const { ends } of pairs) {
      if (ends.every((e) => e.get(q))) both++;
      for (const e of ends) {
        const row = e.get(q);
        if (row) {
          count++;
          sum = Math.hypot(sum, difference(row, {}).error);
        }
      }
    }
    return { quantity: q, count, both, rms: count ? sum / Math.sqrt(count) : null };
  });
}

function cell(x: number | string) {
  if (typeof x === "number") return String(x);
  const safe = /^[\s\u0000-\u001f]*[=+@\-＝＋－＠]/u.test(x) ? "'" + x : x;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function tangentKeys(c: ComparisonCase) {
  return new Set((c.tangentEnds ?? []).map(([node, to]) => node + "/" + to));
}

export function factorIndex(c: ComparisonCase) {
  const entries = new Map<string, EndFactors | null>();
  for (const f of c.endFactors ?? []) {
    const key = f.node + "/" + f.toward;
    entries.set(key, entries.has(key) ? null : f);
  }
  return entries;
}

// Input-only flags are independent of load size and comparison tolerances.
// Keep the supplementary section test distinct from a geometry declaration.
export function fittingIndex(c: ComparisonCase) {
  const labels: Record<string, string> = {
    missingBranch: "Branch pipe missing",
    untypedJunction: "Junction type missing",
    blankSif: "Blank SIF record",
    enteredSifData: "Check entered fitting data",
    unknownSif: "Unknown fitting type",
    offTableLength: "Size change · off-table length",
    unlistedSize: "Size change · unlisted pair",
    sizeChange: "Confirm size change",
  };
  const flags = new Map<string, string>();
  for (const [node, to, kind] of c.fittingChecks ?? [])
    flags.set(node + "/" + to, labels[kind] ?? "Check fitting");
  for (const e of c.reducerEnds ?? []) {
    const key = e.node + "/" + e.toward;
    const parts = [flags.get(key) ?? "Check reducer"];
    if (e.splitTrial) parts.push("trial split");
    if (e.sectionConflict) parts.push("section conflict");
    flags.set(key, parts.join(" · "));
  }
  const limits: Record<string, string> = {
    smallEndSlenderness: "Small-end D/t",
    wallRatio: "Wall ratio",
    coneAngle: "Cone angle",
    knuckleRadius: "Knuckle radius",
  };
  function add(node: number, to: number, reason: string) {
    const key = node + "/" + to;
    flags.set(key, (flags.get(key) ?? "Check reducer") + " · " + reason);
  }
  for (const [node, to, limit] of c.reducerLimits ?? [])
    add(node, to, (limits[limit] ?? "Geometry") + " outside B31J range");
  for (const [node, to] of c.expansionSectionConflicts ?? [])
    add(node, to, "EXP section conflict · verify both walls");
  return flags;
}

export function bendingDifference(f?: EndFactors | null) {
  if (!f || f.reported.some((x) => x === null)) return null;
  return f.bending.some((b, i) => b.toFixed(3) !== f.reported[i]!.toFixed(3));
}

// Keep both sensitivities separate from the comparison and its screening ratios.
export function probeText(f?: EndFactors | null) {
  const section = f?.adjacentSection;
  if (section)
    return "Section toward N" + section.toward + " · " + section.odMm.toFixed(3) + " × " +
      section.wallMm.toFixed(3) + " mm · " + section.stressMpa.toFixed(4) + " MPa";
  const tee = f?.historicalTee;
  if (tee)
    return "Historical tee · i = " + tee.factor.toFixed(6) + " · " + tee.stressMpa.toFixed(4) + " MPa";
  return "";
}
export function probeNotes(c: ComparisonCase): string[] {
  const notes: string[] = [];
  if (c.endFactors?.some(f => f.adjacentSection))
    notes.push("Section trial · short transition outlet with the next pipe’s OD and wall, including its pressure thrust for S_L. End actions and factors stay fixed. Reducer geometry is unconfirmed.");
  if (c.endFactors?.some(f => f.historicalTee))
    notes.push("Historical tee trial · unresolved welding tee with two legs. At this end only, raise each bending factor to at least the historical single factor. Keep axial, torsion and end actions fixed. The branch still needs review.");
  return notes;
}

export const unitNote =
  "Unit factors · expansion stress with bending, axial and torsion factors set to 1. Same Stabileo end actions, section and flexibility. Diagnostic only. Excludes bends and reducers.";

export const bendingNote =
  "In-plane / out-of-plane bending factors at the same end. Trial replaces only bending with the printed pair. Forces, section, axial and torsion factors stay fixed. Trial requires both factors ≥ 1 and an identified plane for unequal factors.";
export function endCsv(report: Report, c: ComparisonCase, limits: Limits) {
  const fields = endFields(c);
  const section = c.endFactors?.some(f => f.adjacentSection);
  const tee = c.endFactors?.some(f => f.historicalTee);
  const tangent = tangentKeys(c);
  const factors = factorIndex(c);
  const review = new Map(stressReview(c).map((x) => [x.node + "/" + x.to, x]));
  const lines = [
    [
      "Case",
      "End",
      "Toward",
      "Quantity",
      "Unit",
      "Component",
      "Reference",
      "Stabileo",
      "Signed delta",
      "Error norm",
      "Tolerance",
      "Above tolerance",
      "Pairing",
      "Vertical axis",
      "Origin",
      "Analysis",
      "Input SHA256",
      "Output SHA256",
      "Status",
      "Station",
      "CAESAR bending in",
      "CAESAR bending out",
      "Applied bending in",
      "Applied bending out",
      "Applied axial",
      "Applied torsion",
      "Trial with printed bending only (MPa)",
      "Fitting check",
      "Unverified branch declaration",
      "Stress basis",
      "End screen v1 (ratio)",
      "End screen v1 (driver)",
      "Incomplete end reason",
      "Unit factors at fixed actions (MPa)",
      ...(section ? ["Next pipe toward", "Next OD (mm)", "Next wall (mm)", "Next section trial (MPa)"] : []),
      ...(tee ? ["Historical tee factor", "Historical tee trial (MPa)"] : []),
    ].join(","),
  ];
  const options = report.trial?.settings;
  const basis = options
    ? JSON.stringify({
        ...options,
        reducers: options.reducers.length,
        outlets: options.outlets.length,
        reportSha256: report.trial?.reportSha256,
      })
    : "Base";
  for (const { a, b, ends } of members(c)) {
    for (const [i, e] of ends.entries()) {
      const check = review.get((i ? b : a) + "/" + (i ? a : b));
      for (const q of fields) {
        const row = e.get(q);
        const diff = row && difference(row, limits);
        const factor = row && q === stressQuantity(c) ? factors.get(row.node + "/" + row.to) : null;
        for (let j = 0; j < (row?.reference.length ?? 1); j++) {
          lines.push(
            [
              c.name,
              i ? b : a,
              i ? a : b,
              q,
              units[q],
              row?.reference.length === 3 ? "XYZ"[j] : "",
              row?.reference[j] ?? "",
              row?.calculated[j] ?? "",
              diff?.delta[j] ?? "",
              diff?.error ?? "",
              limits[q] ?? "",
              String(diff?.above ?? ""),
              row ? "Matched" : row === null ? "Ambiguous" : "Unavailable",
              report.vertical,
              report.synthetic ? "Synthetic" : "Local XML",
              basis,
              report.inputSha256,
              report.outputSha256,
              "Hold",
              row ? (tangent.has((i ? b : a) + "/" + (i ? a : b)) ? "Bend far tangent" : "Node") : "",
              factor?.reported[0] ?? "",
              factor?.reported[1] ?? "",
              factor?.bending[0] ?? "",
              factor?.bending[1] ?? "",
              factor?.axial ?? "",
              factor?.torsion ?? "",
              factor?.withReportedBendingMpa ?? "",
              check?.fitting ?? "",
              c.pendingBranchSifs?.[i ? b : a] ?? "",
              factor?.rangeBending
                ? stressBasis(c) + " · bend envelope " + factor.rangeBending.map(pair => pair.join("/")).join(" and ")
                : factor?.reducer ? stressBasis(c) + " · split reducer" : check ? stressBasis(c) : "",
              check?.screen?.ratio ?? "",
              check?.screen?.driver ?? "",
              check?.reason ?? "",
              factor?.withUnitFactorsMpa ?? "",
              ...(section ? [factor?.adjacentSection?.toward ?? "", factor?.adjacentSection?.odMm ?? "",
                factor?.adjacentSection?.wallMm ?? "", factor?.adjacentSection?.stressMpa ?? ""] : []),
              ...(tee ? [factor?.historicalTee?.factor ?? "", factor?.historicalTee?.stressMpa ?? ""] : []),
            ]
              .map(cell)
              .join(","),
          );
        }
      }
    }
  }
  return lines.join("\r\n") + "\r\n";
}

export function stressQuantity(c: ComparisonCase) {
  if (c.name.includes("(SUS)")) return "End S_L";
  if (c.name.includes("(EXP)")) return "End S_E";
  return undefined;
}

export const screenLimits = Object.freeze({ relative: 0.05, forceKn: 0.1, momentKnm: 0.1, stressMpa: 1 });
export const screenRule =
  "Review only · Each difference is divided by 5% of the reference magnitude plus 0.1 kN, 0.1 kN·m or 1 MPa. The largest ratio at an end drives the screen. Above 1 flags a difference. Separate from reviewer tolerances.";
export function stressBasis(c: ComparisonCase) {
  if (c.notes.some((note) => note.startsWith("End stresses withheld"))) return "Stress withheld";
  return c.primarySustained
    ? "Heated primary SUS"
    : stressQuantity(c) === "End S_L"
      ? "Installed SUS"
      : "Expansion";
}

function screenEnd(force: Row, moment: Row, stress: Row) {
  function normalized(row: Row, floor: number) {
    const reference = Math.hypot(...row.reference);
    if (!Number.isFinite(reference)) throw Error("Non-finite end reference norm.");
    return difference(row, {}).error / (floor + screenLimits.relative * reference);
  }
  const ratios = {
    force: normalized(force, screenLimits.forceKn),
    moment: normalized(moment, screenLimits.momentKnm),
    stress: normalized(stress, screenLimits.stressMpa),
  };
  const drivers = ["force", "moment", "stress"] as const;
  const driver = drivers.reduce((a, b) => (ratios[a] >= ratios[b] ? a : b));
  const ratio = ratios[driver];
  if (!Number.isFinite(ratio)) throw Error("Non-finite end screen ratio.");
  return { ratios, ratio, driver: ratio === 0 ? null : driver };
}

export function stressReview(c: ComparisonCase) {
  const q = stressQuantity(c);
  if (!q) return [];
  const tangent = tangentKeys(c);
  const factors = factorIndex(c);
  const fittings = fittingIndex(c);
  const why = new Map<string, string>();
  const omitted = new Set<string>();
  for (const [node, to] of c.unstressedEnds ?? []) why.set(node + "/" + to, "No printed stress or SIF");
  const rigid = new Set<string>();
  for (const [node, to] of c.unstressedRigidEnds ?? []) {
    const key = node + "/" + to;
    if (why.has(key)) {
      rigid.add(key);
      why.set(key, "Rigid item · no printed stress or SIF");
    }
  }
  for (const message of c.unmatched) {
    const absent = /^End\b[^·]*?\bN(\d+) toward N(\d+)\b/.exec(message);
    if (absent) omitted.add(absent[1] + "/" + absent[2]);
    const m = /^End N(\d+) toward N(\d+) · stress · (.+)$/.exec(message);
    if (m) {
      const k = m[1] + "/" + m[2];
      rigid.delete(k);
      why.set(k, m[3]);
    }
  }
  const withheld = c.notes.find((n) => n.startsWith("End stresses withheld"));
  const norm = (row: Row | null | undefined) => (row ? difference(row, {}).error : null);
  return members(c)
    .flatMap(({ a, b, ends }) =>
      ends.map((end, i) => {
        const node = i ? b : a,
          to = i ? a : b;
        const row = end.get(q),
          force = end.get("End force"),
          moment = end.get("End moment");
        const df = norm(force),
          dm = norm(moment);
        const delta = row ? difference(row, {}).delta[0] : null;
        const reason = [row, force, moment].includes(null)
          ? "Duplicate at this end"
          : !row
            ? (why.get(node + "/" + to) ?? withheld ?? "No comparable stress row")
            : !force || !moment
              ? "Missing end actions"
              : "";
        const focused =
          delta !== null && Math.abs(delta) > 10 && df !== null && dm !== null && df < 1 && dm < 1;
        return {
          node,
          to,
          factor: row ? factors.get(node + "/" + to) : undefined,
          tangent: tangent.has(node + "/" + to),
          fitting: fittings.get(node + "/" + to),
          stress: row,
          unreportedRigid:
            row === undefined && force !== null && moment !== null && rigid.has(node + "/" + to),
          screen: !reason && force && moment && row ? screenEnd(force, moment, row) : null,
          select: row ?? force ?? moment,
          df,
          dm,
          delta,
          reason,
          focused,
        };
      }),
    )
    .filter(
      (x) =>
        x.select ||
        x.reason === "Duplicate at this end" ||
        why.has(x.node + "/" + x.to) ||
        omitted.has(x.node + "/" + x.to),
    )
    .sort(
      (a, b) =>
        (b.delta === null ? -1 : Math.abs(b.delta)) - (a.delta === null ? -1 : Math.abs(a.delta)) ||
        a.node - b.node ||
        a.to - b.to,
    );
}
