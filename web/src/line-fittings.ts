import type { PipingEdge, PipingNetwork, StressSectionData } from "./types.ts";
import type { LineSchedule } from "./line-schedule.ts";

/**
 * Fittings evidenced by the model for the runs of one `LineSchedule`, as plain text.
 * A companion to `lineTakeoff`: never add its rows to the material takeoff.
 *
 * Quantity is "1" (or the flanged end count) only for a recorded or modelled item.
 * It stays blank for anything that does not identify a part, and for an item that
 * another row or another line already counts. An item shared by several lines is
 * counted by the line that holds its lowest connected run ID.
 */
export const FITTINGS_HEADER = ["Location", "Fitting", "Tag", "DN", "Quantity", "Evidence", "Basis", "Connected runs"];

const words = (key: string) => {
  const text = key.replace(/([a-z])([A-Z0-9])/g, "$1 $2").toLowerCase();
  return text[0].toUpperCase() + text.slice(1);
};
// Tags are user text: keep them on one line and inert in a spreadsheet.
const safe = (value: string) => {
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ");
  return /^\s*[=+\-@＝＋－＠]/.test(text) ? "'" + text : text;
};

export function fittingRegister(network: PipingNetwork, line: LineSchedule): string[][] {
  const data = network.stressData;
  const scope = new Set(line.rows.map((r) => r.id));
  const edges = new Map(network.edges.map((e) => [e.id, e]));
  const nodes = new Map(network.nodes.map((n) => [n.id, n]));
  const incident = new Map<number, PipingEdge[]>();
  for (const e of [...network.edges].sort((a, b) => a.id - b.id))
    for (const id of new Set([e.from, e.to])) {
      const list = incident.get(id);
      if (list) list.push(e);
      else incident.set(id, [e]);
    }
  const section = (id: number): StressSectionData | undefined => data?.sections?.[id];
  const rows: { order: number[]; cells: string[] }[] = [];

  // `connected` are all runs of the item, in or out of scope.
  function add(
    at: { node: number } | { run: number },
    fitting: string,
    connected: number[],
    quantity: string,
    evidence: string,
    basis: string,
  ) {
    if (!connected.some((id) => scope.has(id))) return;
    const ids = [...new Set(connected)].sort((a, b) => a - b);
    const shared = !scope.has(ids[0]);
    const dns = [...new Set(ids.flatMap((id) => edges.get(id)?.kind.dn ?? []))].sort((a, b) => b - a);
    const isNode = "node" in at;
    const id = isNode ? at.node : at.run;
    rows.push({
      order: [isNode ? 0 : 1, id],
      cells: [
        (isNode ? "N" : "E") + id,
        fitting,
        safe((isNode ? nodes.get(id)?.name : edges.get(id)?.name) ?? ""),
        dns.join(" / "),
        shared ? "" : quantity,
        evidence,
        shared && quantity ? basis + "; counted on the line of E" + ids[0] : basis,
        ids.map((i) => "E" + i + (scope.has(i) ? "" : " (outside line)")).join(", "),
      ],
    });
  }

  const flangeSpan = (e: PipingEdge) => data?.inlineComponents?.[e.id]?.kind === "flange";
  const flangeAt = (node: number) =>
    /Flange/.test(data?.joints?.[node] ?? "") || (incident.get(node) ?? []).some(flangeSpan);

  for (const [node, list] of incident) {
    const ids = list.map((e) => e.id);
    const joint = data?.joints?.[node];
    if (joint) {
      const flange = joint !== "threaded";
      const covered = flange && list.some(flangeSpan);
      add(
        { node },
        flange ? words(joint) : "Threaded joint",
        ids,
        covered ? "" : "1",
        "recorded",
        covered ? "joint record at a flange span; not counted twice" : "joint record",
      );
    }
    const branch = data?.branches?.[node];
    if (list.length > 2)
      add(
        { node },
        branch ? words(branch) + " branch" : "Branch, type not recorded",
        ids,
        branch ? "1" : "",
        branch ? "recorded" : "unconfirmed",
        branch ? "branch record" : "connectivity only; fitting not identified",
      );
    const reducer = data?.ciiReducerMidpoints?.includes(node);
    if (reducer) add({ node }, "Reducer", ids, "1", "recorded", "imported reducer record");
    else if (
      list.length === 2 &&
      list.every((e) => e.kind.kind === "pipe") &&
      list[0].kind.dn !== list[1].kind.dn &&
      !list.some((e) =>
        data?.ciiReducerMidpoints?.some((mid) => mid === e.from || mid === e.to),
      )
    )
      add({ node }, "Size change", ids, "", "unconfirmed", "DN changes; no reducer record");

    // Modelled bend corner: the carrier run ends here with a bend radius.
    const carriers = list.filter(
      (e) => e.to === node && e.kind.kind === "pipe" && (e.kind.bendRadiusM ?? 0) > 0 && !section(e.id)?.bendArc,
    );
    if (!carriers.length) continue;
    const carrier = carriers[0];
    const angle = line.rows.find((r) => r.id === carrier.id)?.bend?.angleDeg;
    const valid =
      carriers.length === 1 && list.length === 2 && list.every((e) => e.kind.kind === "pipe");
    // A carrier outside the schedule belongs to its own line, with its angle.
    if (!scope.has(carrier.id)) continue;
    const miter = data?.miterBends?.[carrier.id]?.joints;
    const ok = valid && angle !== undefined;
    const radius = (carrier.kind as { bendRadiusM: number }).bendRadiusM;
    const detail =
      (angle === undefined ? "" : +angle.toFixed(1) + " deg, ") + "R " + +(radius * 1000).toFixed(1) + " mm";
    add(
      { node },
      (miter ? "Miter bend (" + miter + (miter === 1 ? " joint), " : " joints), ") : "Bend, ") + detail,
      [carrier.id],
      ok ? "1" : "",
      ok ? (miter ? "recorded" : "modelled") : "unconfirmed",
      ok ? (miter ? "miter record" : "bend radius at a corner") : "bend radius without a valid two-pipe corner",
    );
    const ends = section(carrier.id)?.bendFlangedEnds;
    if (ends) flangedEnds(node, [carrier], ends, [carrier.from, carrier.to]);
  }

  function flangedEnds(node: number, bend: PipingEdge[], count: number, endNodes: number[]) {
    const covered = endNodes.some(flangeAt);
    add(
      { node },
      "Bend flanged ends",
      bend.map((e) => e.id),
      covered ? "" : String(count),
      "recorded",
      covered ? "may repeat a listed flange; not counted" : "bend flanged-end count, not a flange part list",
    );
  }

  // Imported bends are chains of chords: count the chain once, not each chord.
  const arcEdge = (e: PipingEdge) => (e.kind.kind === "pipe" ? section(e.id)?.bendArc : undefined);
  const seen = new Set<number>();
  for (const first of [...network.edges].sort((a, b) => a.id - b.id)) {
    const arc = arcEdge(first);
    if (!arc || seen.has(first.id)) continue;
    const key = JSON.stringify(arc);
    const chain: PipingEdge[] = [first];
    seen.add(first.id);
    for (let i = 0; i < chain.length; i++)
      for (const node of [chain[i].from, chain[i].to]) {
        const list = incident.get(node)!;
        if (list.length !== 2) continue;
        for (const e of list)
          if (!seen.has(e.id) && JSON.stringify(arcEdge(e)) === key) {
            seen.add(e.id);
            chain.push(e);
          }
      }
    // Adjacent bends with identical data form one chain: the swept angle separates them.
    const sweep = chain.reduce((sum, e) => {
      const a = nodes.get(e.from)?.position, b = nodes.get(e.to)?.position;
      if (!a || !b) return NaN;
      return sum + 2 * Math.asin(Math.min(1, Math.hypot(...a.map((x, j) => b[j] - x)) / 2 / arc.radiusM));
    }, 0);
    const ratio = arc.angleRad ? sweep / arc.angleRad : NaN;
    const count = Math.round(ratio);
    const ok = count >= 1 && Math.abs(ratio - count) < 0.02;
    const ids = chain.map((e) => e.id).sort((a, b) => a - b);
    const detail =
      (arc.angleRad ? +((arc.angleRad * 180) / Math.PI).toFixed(1) + " deg, " : "") +
      "R " + +(arc.radiusM * 1000).toFixed(1) + " mm";
    add(
      { run: ids[0] },
      "Bend, " + detail,
      ids,
      ok ? String(count) : "",
      ok ? "recorded" : "unconfirmed",
      ok ? "imported bend arc, " + chain.length + " chords" : "arc chords do not match the recorded angle",
    );
    const ends = section(ids[0])?.bendFlangedEnds;
    if (ends) {
      const covered = chain.flatMap((e) => [e.from, e.to]).some(flangeAt);
      add(
        { run: ids[0] },
        "Bend flanged ends",
        ids,
        covered || count !== 1 ? "" : String(ends),
        "recorded",
        covered ? "may repeat a listed flange; not counted" : "bend flanged-end count, not a flange part list",
      );
    }
  }

  for (const row of line.rows) {
    const edge = edges.get(row.id);
    if (!edge) continue;
    if (flangeSpan(edge))
      add({ run: edge.id }, "Flange pair", [edge.id], "1", "recorded", "flange span; also in material takeoff");
    const losses = new Map<string, number>();
    for (const f of edge.hydraulicData?.fittings ?? [])
      if (/^(elbow|tee|transition)/.test(f.kind)) losses.set(f.kind, (losses.get(f.kind) ?? 0) + 1);
    for (const [kind, n] of losses)
      add(
        { run: edge.id },
        words(kind) + " loss entry" + (n > 1 ? " (x" + n + ")" : ""),
        [edge.id],
        "",
        "hydraulic only",
        "loss coefficient; does not identify a part",
      );
  }

  rows.sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1]);
  return [FITTINGS_HEADER, ...rows.map((r) => r.cells)];
}
