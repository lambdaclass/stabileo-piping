import { sourceWarnings } from "./import-warnings.ts";
import type { PipingNetwork, PipingBundle } from "./types";
import { parseReportInfo, type ReportInfo } from "./report-info.ts";

/** Source assumptions belong to the model, not to any particular solve. */
export type ImportNotes = Pick<PipingBundle, "importFormat" | "importWarnings" | "importWarningRecords" | "teeConditionId">;

export function importNotes(source: ImportNotes): ImportNotes {
  const importFormat = typeof source.importFormat === "string" ? source.importFormat : undefined;
  const importWarnings = Array.isArray(source.importWarnings)
    ? source.importWarnings.filter((w): w is string => typeof w === "string" && w.trim() !== "") : [];
  const notes: ImportNotes = {};
  if (typeof source.teeConditionId === "string") notes.teeConditionId = source.teeConditionId;
  if (importWarnings.length && Array.isArray(source.importWarningRecords)) {
    notes.importWarningRecords = sourceWarnings(importWarnings, source.importWarningRecords);
  }
  if (importWarnings.length) return { ...notes, importFormat, importWarnings };
  // A validated structural draft needs its format to reopen even when
  // the importer had no source warnings to preserve.
  if (importFormat === "stress" || importFormat === "cii" || importFormat === "pcf") notes.importFormat = importFormat;
  return notes;
}

/** One accepted state of the model: the network as JSON and what changed to reach it. */
export interface HistoryEntry {
  snapshot: string;
  label: string;
  notes: ImportNotes;
}

/** Linear undo/redo stack of model states. */
export class ModelHistory {
  private entries: HistoryEntry[] = [];
  private index = -1;

  private readonly limit: number;

  constructor(limit = 100) {
    this.limit = limit;
  }

  reset(snapshot: string, notes: ImportNotes): void {
    this.entries = [{ snapshot, label: "Open model", notes }];
    this.index = 0;
  }

  /** Records a new state; returns false when it equals the current one. */
  record(snapshot: string, label: string, notes: ImportNotes): boolean {
    if (this.index >= 0 && this.entries[this.index].snapshot === snapshot) return false;
    this.entries.splice(this.index + 1);
    this.entries.push({ snapshot, label, notes });
    if (this.entries.length > this.limit) this.entries.shift();
    this.index = this.entries.length - 1;
    return true;
  }

  /** A failed edit is outside the stack. Its baseline is the last accepted state. */
  previous(network: PipingNetwork): Pick<HistoryEntry, "snapshot" | "label">[] {
    const end = this.current?.snapshot === snapshotNetwork(network) ? this.index : this.index + 1;
    return this.entries.slice(0, end).reverse().map(({ snapshot, label }) => ({ snapshot, label }));
  }

  get current(): HistoryEntry | undefined {
    return this.entries[this.index];
  }

  /** The state to go back to and the change being undone. */
  undo(): { entry: HistoryEntry; undone: string } | null {
    if (this.index <= 0) return null;
    const undone = this.entries[this.index].label;
    this.index -= 1;
    return { entry: this.entries[this.index], undone };
  }

  redo(): HistoryEntry | null {
    if (this.index >= this.entries.length - 1) return null;
    this.index += 1;
    return this.entries[this.index];
  }

  get undoLabel(): string | null {
    return this.index > 0 ? this.entries[this.index].label : null;
  }

  get redoLabel(): string | null {
    return this.index < this.entries.length - 1 ? this.entries[this.index + 1].label : null;
  }
}

export function snapshotNetwork(network: PipingNetwork): string {
  return JSON.stringify(network);
}

/** Short description of what changed between two model states, e.g. "Add E18" or "Edit E3". */
export function describeChange(before: PipingNetwork, after: PipingNetwork): string {
  const diff = <T extends { id: number | string }>(a: T[], b: T[], prefix: string) => {
    const old = new Map(a.map((x) => [x.id, JSON.stringify(x)]));
    const now = new Map(b.map((x) => [x.id, JSON.stringify(x)]));
    const added = [...now.keys()].filter((id) => !old.has(id)).map((id) => `${prefix}${id}`);
    const removed = [...old.keys()].filter((id) => !now.has(id)).map((id) => `${prefix}${id}`);
    const edited = [...now.keys()].filter((id) => old.has(id) && old.get(id) !== now.get(id)).map((id) => `${prefix}${id}`);
    return { added, removed, edited };
  };
  const list = (ids: string[]) => (ids.length <= 2 ? ids.join(", ") : `${ids.length} items`);
  const edges = diff(before.edges, after.edges, "E");
  const nodes = diff(before.nodes, after.nodes, "N");
  const obstacles = diff(before.obstacles, after.obstacles, "");
  const supported = (n: PipingNetwork) => n.nodes.filter((x) => x.support.kind !== "free").length;
  const newSupports = supported(after) - supported(before);
  if (newSupports > 1) return `Place ${newSupports} supports`;
  if (edges.added.length) return `Add ${list(edges.added)}`;
  if (edges.removed.length) return `Delete ${list(edges.removed)}`;
  if (obstacles.added.length) return `Add obstacle ${list(obstacles.added)}`;
  if (obstacles.removed.length) return `Delete obstacle ${list(obstacles.removed)}`;
  if (nodes.added.length) return `Add ${list(nodes.added)}`;
  if (nodes.removed.length) return `Delete ${list(nodes.removed)}`;
  const touched = [...edges.edited, ...nodes.edited];
  if (touched.length === 1 && nodes.edited.length === 1) {
    // One point changed: say which part of it, when it is only its support.
    const id = Number(nodes.edited[0].slice(1));
    const [b, a] = [before, after].map((n) => n.nodes.find((x) => x.id === id));
    const { support: sb, ...restB } = b ?? ({} as never);
    const { support: sa, ...restA } = a ?? ({} as never);
    if (JSON.stringify(restB) === JSON.stringify(restA) && JSON.stringify(sb) !== JSON.stringify(sa)) return `Edit support ${nodes.edited[0]}`;
  }
  if (touched.length) return `Edit ${list(touched)}`;
  if (obstacles.edited.length) return `Edit obstacle ${list(obstacles.edited)}`;
  if (JSON.stringify(before.conditions) !== JSON.stringify(after.conditions)) return "Edit operating conditions";
  if (JSON.stringify(before.fluid) !== JSON.stringify(after.fluid)) return "Edit fluid";
  if (JSON.stringify(before.stressData?.lineStopStiffnessKnM ?? {}) !== JSON.stringify(after.stressData?.lineStopStiffnessKnM ?? {})) return "Edit axial stop stiffness";
  if (JSON.stringify(before.stressData?.branches ?? {}) !== JSON.stringify(after.stressData?.branches ?? {})) return "Edit branch connection";
  if ((before.stressData?.corrosionAllowanceM ?? 0) !== (after.stressData?.corrosionAllowanceM ?? 0)) return "Edit corrosion allowance";
  if (JSON.stringify(before.pipingClasses) !== JSON.stringify(after.pipingClasses)) return "Edit piping classes";
  if (JSON.stringify(before.plantEquipment) !== JSON.stringify(after.plantEquipment)) return "Edit equipment register";
  if (JSON.stringify(before.linePlans) !== JSON.stringify(after.linePlans)) return "Edit spool planning";
  return "Edit model";
}

const AUTOSAVE_KEY = "stabileo-piping.autosave.v1";

export interface AutosavedModel extends ImportNotes {
  savedAt: string;
  network: PipingNetwork;
  reportInfo?: ReportInfo;
}

export function writeAutosave(network: PipingNetwork, notes: ImportNotes, reportInfo?: ReportInfo): boolean {
  try {
    localStorage.setItem(AUTOSAVE_KEY, JSON.stringify({ savedAt: new Date().toISOString(), network, reportInfo, ...notes }));
    return true;
  } catch {
    return false;
  }
}

export function readAutosave(): string | null {
  return localStorage.getItem(AUTOSAVE_KEY);
}

export function parseAutosave(raw: string): AutosavedModel | null {
  try {
    const parsed = JSON.parse(raw) as Partial<AutosavedModel>;
    if (!parsed.network || !Array.isArray(parsed.network.edges) || !Array.isArray(parsed.network.nodes)) return null;
    return { ...importNotes(parsed), savedAt: String(parsed.savedAt ?? ""), network: parsed.network, reportInfo: parseReportInfo(parsed.reportInfo) };
  } catch {
    return null;
  }
}
