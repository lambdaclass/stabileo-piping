import type { PipingNetwork } from "./types.ts";
import type { LineSchedule } from "./line-schedule.ts";
import { sha256Hex } from "./offline/snapshot.ts";
import { readWelds, type LineWeld } from "./line-weld.ts";

export type { SpoolAllowance as EndAllowance } from "./spool-lengths.ts";
import type { SpoolAllowance as EndAllowance } from "./spool-lengths.ts";
/** `welds` is present only when the register has entries, so older plans keep their shape. */
export type LinePlan = {
  line: string;
  basis: string;
  breaks: number[];
  allowances: EndAllowance[];
  welds?: LineWeld[];
};

export function readPlans(value: unknown): LinePlan[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw Error("Invalid spool plans.");
  const ids = new Set<string>();
  const marks = new Map<string, string>();
  return value.map((r) => {
    if (
      !r ||
      typeof r.line !== "string" ||
      !r.line.trim() ||
      r.line !== r.line.trim() ||
      r.line.length > 64 ||
      /[\x00-\x1f\x7f]/.test(r.line) ||
      ids.has(r.line) ||
      typeof r.basis !== "string" ||
      !/^[a-f0-9]{64}$/.test(r.basis) ||
      !Array.isArray(r.breaks) ||
      r.breaks.some((n: unknown) => !Number.isSafeInteger(n)) ||
      new Set(r.breaks).size !== r.breaks.length ||
      !Array.isArray(r.allowances)
    )
      throw Error("Invalid or duplicate line plan.");
    ids.add(r.line);
    const runs = new Set<number>();
    const allowances = r.allowances.map((a: EndAllowance) => {
      if (
        !a ||
        !Number.isSafeInteger(a.run) ||
        runs.has(a.run) ||
        ![a.fromMm, a.toMm].every((v) => Number.isFinite(v) && v >= 0) ||
        typeof a.source !== "string" ||
        !a.source.trim() ||
        a.source.length > 160 ||
        /[\x00-\x1f]/.test(a.source)
      )
        throw Error("Check run ID, both end deductions and source for " + r.line + ".");
      runs.add(a.run);
      return { run: a.run, fromMm: a.fromMm, toMm: a.toMm, source: a.source.trim() };
    });
    const welds = readWelds(r.welds, r.line);
    for (const w of welds) {
      // The same mark at the same node on two lines would count one weld twice.
      const key = w.node + " " + w.id.toUpperCase();
      if (marks.has(key))
        throw Error("Weld " + w.id + " at N" + w.node + " is already recorded on " + marks.get(key) + ".");
      marks.set(key, r.line);
    }
    return {
      line: r.line,
      basis: r.basis,
      breaks: [...r.breaks],
      allowances,
      ...(welds.length ? { welds } : {}),
    };
  });
}

// Bind the plan to the directed runs and both sides of each connection.
// Unrelated line edits and new operating scenarios need not invalidate a cut review.
export function planBasis(net: PipingNetwork, line: LineSchedule) {
  const nodes = new Set(line.rows.flatMap((r) => [r.from.id, r.to.id]));
  const adjoining = net.edges
    .filter((e) => nodes.has(e.from) || nodes.has(e.to))
    .map((e) => [
      e.id,
      e.from,
      e.to,
      e.kind,
      e.material,
      e.lineSpec?.number,
      net.stressData?.sections?.[e.id],
      net.stressData?.inlineComponents?.[e.id],
    ]);
  const equipment =
    net.plantEquipment
      ?.filter((p) => nodes.has((p as { nodeId: number }).nodeId))
      .map((p) => {
        const { limits, ...geometry } = p as Record<string, unknown>;
        return geometry;
      }) ?? [];
  return sha256Hex(new TextEncoder().encode(JSON.stringify([line.rows, adjoining, equipment])));
}

export function parseBreaks(text: string) {
  return text.trim()
    ? text
        .trim()
        .split(/[,\s]+/)
        .map((t) => {
          if (!/^N?\d+$/i.test(t)) throw Error("Enter node numbers such as N13, N16.");
          const id = Number(t.replace(/^n/i, ""));
          if (!Number.isSafeInteger(id)) throw Error("Invalid split node number.");
          return id;
        })
    : [];
}
// Restore only a pure renumbering. Recompute the old fingerprint with the
// original number in both the schedule and the incident edge references.
export function renamedPlan(net: PipingNetwork, line: LineSchedule, saved: LinePlan): LinePlan | undefined {
  const number = line.rows[0]?.lineSpec?.number;
  if (
    !number ||
    net.linePlans?.some((p) => p.line === number) ||
    net.edges.some((e) => e.lineSpec?.number === saved.line) ||
    line.rows.some((r) => r.lineSpec?.number !== number)
  )
    return;
  const before = {
    ...net,
    edges: net.edges.map((e) =>
      e.lineSpec?.number === number ? { ...e, lineSpec: { ...e.lineSpec, number: saved.line } } : e,
    ),
  };
  const previous = {
    ...line,
    rows: line.rows.map((r) => ({ ...r, lineSpec: { ...r.lineSpec!, number: saved.line } })),
  };
  if (planBasis(before, previous) !== saved.basis) return;
  return { ...saved, line: number, basis: planBasis(net, line) };
}

export function replacePlan(net: PipingNetwork, plan: LinePlan, previousLine = plan.line) {
  const plansBefore = readPlans(net.linePlans);
  if (
    previousLine !== plan.line &&
    (plansBefore.some((p) => p.line === plan.line) ||
      !plansBefore.some((p) => p.line === previousLine) ||
      net.edges.some((e) => e.lineSpec?.number === previousLine))
  )
    throw Error("Line plans changed. Reopen Line sheets.");
  const others = plansBefore.filter((p) => p.line !== previousLine);
  const used = plan.allowances.length || plan.breaks.length || plan.welds?.length;
  const plans = used ? readPlans([...others, plan]) : others;
  const next = { ...net };
  if (plans.length) next.linePlans = plans;
  else delete next.linePlans;
  return next;
}
