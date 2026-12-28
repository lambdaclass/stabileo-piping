import { ciiNodeLinks } from "./cii-node-links.ts";
import { importedReducers } from "./imported-reducer.ts";
import { importedBendEdits } from "./stress-data.ts";
import { pumpTranslations, applyCentres } from "./pump-position.ts";
import { checkSheetBounds, type CellErrors, type EditMap, type PipeRange } from "./pipe-sheet.ts";
import type { PipingNetwork, PipingNode, SupportKind } from "./types.ts";

export const nodeColumns = ["Tag", "X · m", "Y · m", "Z · m", "Support", "Gap · mm", "Friction μ", "Spring · kN/m"];
export const supportColumn = 4;
const gap = 5, friction = 6, rate = 7;
const labels = {
  free: "Free", anchor: "Anchor", rest: "Rest", guide: "Guide", lineStop: "Line stop", spring: "Spring", flexible: "Flexible",
};
type Kind = SupportKind["kind"];
const kinds = Object.keys(labels) as Kind[];
export const supportChoices = kinds.filter(k => k !== "flexible").map(k => labels[k]);
const kindOf = (value: string) => kinds.find(k => k.toLowerCase() === value.trim().toLowerCase().replace(/^line stop$/, "linestop"));
const hasGap = (kind: Kind) => kind === "guide" || kind === "lineStop";
const slides = (kind: Kind) => kind === "rest" || hasGap(kind);

export function nodeCells(node: PipingNode): string[] {
  const s = node.support;
  return [node.name ?? "", ...node.position.map(String), labels[s.kind],
    s.kind === "guide" || s.kind === "lineStop" ? String(+((s.clearanceM ?? 0) * 1000).toPrecision(14)) : "",
    s.kind === "rest" || s.kind === "guide" || s.kind === "lineStop" ? String(s.friction ?? 0) : "",
    s.kind === "spring" ? String(s.rateKnM) : ""];
}

// A type-only edit uses the same defaults as the Supports tab. Keep compatible
// properties, and show every added or removed parameter in the review.
function changeKind(row: string[], kind: Kind) {
  row[gap] = hasGap(kind) ? row[gap] || (kind === "guide" ? "3" : "0") : "";
  row[friction] = slides(kind) ? row[friction] || "0.3" : "";
  row[rate] = kind === "spring" ? row[rate] || "100" : "";
}

// A blank for a future parameter may look identical to the original cell.
// Keep that intent by node in the same immutable snapshot as the visible edits.
export class NodeDraft extends Map<number, string[]> {
  readonly blanks: Map<number, ReadonlySet<number>>;
  constructor(previous?: EditMap) {
    super(previous);
    this.blanks = new Map(previous instanceof NodeDraft ? previous.blanks : undefined);
  }
}

// No data means Fill range. Row numbers address the filtered view only here.
// Every draft, error, preview and eventual solve is keyed by immutable node ID.
function writeNodes(locks: ReadonlyMap<number, string>, rows: PipingNode[], draft: EditMap, range: PipeRange, data?: string[][]): NodeDraft {
  checkSheetBounds(rows.length, nodeColumns.length, range);
  const { top, left, bottom, right } = range;
  if (data && (data.length !== bottom - top + 1 || data.some(row => row.length !== right - left + 1)))
    throw Error("The pasted cells do not match the selection.");
  const cells = (node: PipingNode) => draft.get(node.id) ?? nodeCells(node);
  const source = cells(rows[top]).slice(left, right + 1);
  const result = new NodeDraft(draft);
  for (let i = data ? top : top + 1; i <= bottom; i++) {
    const node = rows[i], original = nodeCells(node);
    const row = [...(draft.get(node.id) ?? original)], values = data?.[i - top] ?? source;
    const blanks = new Set(result.blanks.get(node.id));
    // A rejected type is visible for correction. It must never clear or
    // initialize parameters on a locked support, even in a filtered fill.
    if (!locks.has(node.id) && left <= supportColumn && right >= supportColumn) {
      const kind = kindOf(values[supportColumn - left]);
      if (kind && kind !== kindOf(row[supportColumn])) {
        changeKind(row, kind);
        for (const column of blanks) row[column] = "";
      }
    }
    // Explicitly pasted cells always win, including blanks.
    row.splice(left, values.length, ...values);
    for (let j = Math.max(gap, left); j <= right; j++) {
      if (row[j].trim()) blanks.delete(j);
      else blanks.add(j);
    }
    if (blanks.size) result.blanks.set(node.id, blanks);
    else result.blanks.delete(node.id);
    if (row.every((value, j) => value === original[j])) result.delete(node.id);
    else result.set(node.id, row);
  }
  return result;
}

function typeLocks(net: PipingNetwork, inline = false, reducers = importedReducers(net)) {
  const locks = new Map(reducers.midpoints);
  const stress = net.stressData;
  if (Array.isArray(stress?.nodeLinks)) for (const {a,b} of stress.nodeLinks) {
    locks.set(a, "Linked restraint");
    locks.set(b, "Linked restraint");
  }
  for (const condition of Object.values(stress?.cases ?? {})) {
    for (const id of Object.keys(condition.movements ?? {})) locks.set(Number(id), "Case movement");
  }
  for (const { id, support, imposedDisplacementM } of net.nodes) {
    if (imposedDisplacementM) locks.set(id, "Imposed movement");
    for (const [key, reason] of [
      ["fixedDofs", "Fixed directions"], ["oneWayDofs", "One-way restraint"], ["guideStops", "Guide with stop"],
      ["snubbers", "Snubber"], ["bilinearStops", "Bilinear stop"], ["lineStopStiffnessKnM", "Custom axial stiffness"],
    ]) {
      // The individual editors explicitly remove the custom rate when a
      // line stop is removed. Batch editing cannot review that change.
      if (inline && key === "lineStopStiffnessKnM" && support.kind === "lineStop") continue;
      if (stress?.[key] && Object.hasOwn(stress[key], id)) locks.set(id, reason);
    }
    if (support.kind === "spring" && support.coldLoadKn != null) locks.set(id, "Cold load " + support.coldLoadKn + " kN");
    if (support.kind === "flexible") locks.set(id, "Directional stiffness");
  }
  return locks;
}

/** Type change from an individual editor. Use the same units and protections as a worksheet. */
export function inlineSupport(net: PipingNetwork, node: PipingNode, value: string): SupportKind {
  const kind = kindOf(value);
  if (kind === node.support.kind) return node.support;
  if (!kind || kind === "flexible") throw Error("Choose an editable support type.");
  const lock = typeLocks(net, true).get(node.id);
  if (lock) throw Error(lock + ". Support type is locked.");
  const row = nodeCells(node);
  changeKind(row, kind);
  row[supportColumn] = labels[kind];
  const { next, errors } = inspect(node, row);
  if (errors.size) throw Error(errors.values().next().value);
  return next.support;
}

function inspect(node: PipingNode, row: string[], lock?: string) {
  if (row.length !== nodeColumns.length) throw Error("Unexpected columns at N" + node.id + ".");
  const original = nodeCells(node), errors: CellErrors = new Map();
  const next: PipingNode = { ...node, position: [...node.position] };
  if (row[0] !== original[0]) next.name = row[0].trim() || undefined;
  if (/[\t\n\r]/.test(row[0]) && row[0] !== original[0]) errors.set(0, "Use a single line for the tag.");

  function numeric(j: number, required = true) {
    const raw = row[j].trim(), value = Number(raw);
    if (!required) {
      if (raw) errors.set(j, "Leave " + nodeColumns[j] + " blank for " + row[supportColumn] + ".");
    } else if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) || !Number.isFinite(value) ||
      (value === 0 && /[1-9]/.test(raw.split(/e/i)[0])) || (j === gap && value !== 0 && value / 1000 === 0)) {
      errors.set(j, nodeColumns[j] + " needs a number. Use a decimal point without units.");
    } else if (j === rate && value <= 0) errors.set(j, "Spring rate must be above zero in kN/m.");
    else if (j >= gap && value < 0) errors.set(j, nodeColumns[j] + " must be zero or greater.");
    return value;
  }
  for (let j = 1; j <= 3; j++) {
    const value = numeric(j);
    if (value !== node.position[j - 1]) next.position[j - 1] = value;
  }
  const kind = kindOf(row[supportColumn]), s = node.support;
  if (lock && kind !== s.kind) errors.set(supportColumn, lock + ". Support type is locked. Undo this edit.");
  else if (!kind || (kind === "flexible" && s.kind !== kind)) errors.set(supportColumn, "Choose " + supportChoices.join(", ") + ".");
  else {
    const mm = numeric(gap, hasGap(kind)), mu = numeric(friction, slides(kind)), spring = numeric(rate, kind === "spring");
    // Retain exact original precision, optional fields and any preset cold load.
    const changed = (j: number, value: number) => value !== Number(original[j]);
    if (kind === "guide" || kind === "lineStop") {
      // Guides and line stops share the same parameters. The displayed
      // gap is rounded in mm and must not overwrite an untouched clearance.
      const updated = s.kind === "guide" || s.kind === "lineStop"
        ? { ...s, kind } : { kind, clearanceM: mm / 1000, friction: mu };
      if (changed(gap, mm)) updated.clearanceM = mm / 1000;
      if (changed(friction, mu)) updated.friction = mu;
      next.support = updated;
    } else if (kind === "rest") {
      if (kind !== s.kind || changed(friction, mu)) next.support = { kind, friction: mu };
    } else if (kind === "spring") {
      next.support = s.kind === kind ? { ...s, rateKnM: spring } : { kind, rateKnM: spring };
    } else if (kind !== "flexible" && kind !== s.kind) next.support = { kind };
  }
  return { next, errors, original };
}

export function nodeWorksheet(net: PipingNetwork) {
  const byId = new Map(net.nodes.map(node => [node.id, node]));
  if (!byId.size) throw Error("No nodes in this model.");
  if (byId.size !== net.nodes.length) throw Error("Resolve duplicate node IDs before editing.");
  const reducers = importedReducers(net, byId);
  const links = ciiNodeLinks(net, byId);
  const locks = typeLocks(net, false, reducers);
  const {stations,tangentIssue} = importedBendEdits(net,byId);

  // Only a row's own inputs determine this part. Check all relationships
  // again below, even when both ends of a run are outside the current page.
  function checkRow(node: PipingNode, row: string[]) {
    const { next, errors, original } = inspect(node, row, locks.get(node.id));
    const axes = [1, 2, 3].filter(j => node.position[j - 1] !== next.position[j - 1]);
    const bend = stations.get(node.id);
    if (bend) for (const j of axes) if (!errors.has(j)) errors.set(j, bend);
    const changed = !errors.size && nodeCells(next).some((v, j) => v !== original[j]);
    return { next: changed ? next : undefined, errors: errors.size ? errors : undefined, axes: axes.length ? axes : undefined };
  }

  // The source model is fixed for the lifetime of the dialog. Keep at most
  // one preview per node, independent of the number of undo steps. Compare
  // actual cell contents so even an in-place correction invalidates the row.
  const previews = new Map<number, { cells: string[]; result: ReturnType<typeof checkRow> }>();
  function previewRow(node: PipingNode, row: string[]) {
    const previous = previews.get(node.id);
    if (previous && previous.cells.length === row.length && previous.cells.every((v, j) => v === row[j]))
      return previous.result;
    const result = checkRow(node, row);
    previews.set(node.id, { cells: [...row], result });
    return result;
  }

  function evaluate(draft: EditMap, readRow: typeof checkRow) {
    const changes = new Map<number, PipingNode>();
    const failures = new Map<number, CellErrors>();
    const moved = new Map<number, number[]>();
    for (const [id, row] of draft) {
      const node = byId.get(id);
      if (!node) throw Error("Missing node N" + id + ".");
      const { next, errors, axes } = readRow(node, row);
      if (errors) { failures.set(id, errors); continue; }
      if (next) changes.set(id, next);
      if (axes) moved.set(id, axes);
    }
    // Validate connected lengths after all moves, including hidden endpoints.
    if (moved.size) for (const { id, from, to } of net.edges) {
      if (!moved.has(from) && !moved.has(to)) continue;
      const a = (changes.get(from) ?? byId.get(from))!.position;
      const b = (changes.get(to) ?? byId.get(to))!.position;
      const distance = Math.hypot(...a.map((v, i) => v - b[i]));
      if (Number.isFinite(distance) && distance > 1e-6) continue;
      for (const endpoint of [from, to]) {
        const axes = moved.get(endpoint);
        if (axes) failures.set(endpoint, new Map(axes.map(j => [j, "Invalid length for E" + id + " (N" + from + " to N" + to + ")."])));
      }
    }
    for (const [id, axes] of moved) {
      const position = changes.get(id)!.position;
      const issue = tangentIssue(id, position, failures) ?? reducers.moveIssue(id, position, changes) ??
        links.moveIssue(id, position, changes);
      if (issue && !failures.has(id)) failures.set(id, new Map(axes.map(j => [j,issue])));
    }
    const {moves, errors} = pumpTranslations(net, byId, changes);
    for (const [id, message] of errors) {
      const axes = moved.get(id);
      if (axes) failures.set(id, new Map(axes.map(j => [j, message])));
    }
    return { changes, failures, moves };
  }
  // The preview is read-only. Review and Apply always re-parse the full draft.
  function preview(draft: EditMap) {
    if (!draft.size) previews.clear();
    return evaluate(draft, previewRow);
  }
  const review = (draft: EditMap) => evaluate(draft, checkRow);
  function apply(draft: EditMap) {
    const { changes, failures, moves } = review(draft);
    for (const [id, errors] of failures) throw Error("N" + id + " · " + errors.values().next().value);
    if (!changes.size) throw Error("No changes.");
    const next = structuredClone({ ...net, nodes: net.nodes.map(node => changes.get(node.id) ?? node) });
    applyCentres(next,moves);
    return next;
  }
  function write(rows: PipingNode[], draft: EditMap, range: PipeRange, data?: string[][]) {
    return writeNodes(locks, rows, draft, range, data);
  }
  return { byId, locks, write, preview, review, apply };
}
