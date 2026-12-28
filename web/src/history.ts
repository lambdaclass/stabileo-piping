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

/** Accepted inputs only. Geometry has been validated by the importer but has no coupled results. */
type State = "solved" | "geometry" | "preview";
export interface HistoryEntry {
  /** Crossing this revision detaches references to the other network. */
  replacesNetwork?: true;
  snapshot: string;
  label: string;
  notes: ImportNotes;
  revision: number;
  state: State;
}

interface Change {
  at: string;
  action: "Open" | "Edit" | "Undo" | "Redo" | "Recalculate";
  from: number | null;
  to: number;
  label: string;
  state: State;
}

interface Journal {
  version: 1;
  modelId: string;
  lastRevision: number;
  events: Change[];
  entries: HistoryEntry[];
  index: number;
}

const EVENTS = 100;
const MAX_CHARS = 1_000_000;
const MAX_ENTRIES = 21;

// Detect accidental corruption, including a journal attached to the wrong model.
// This is a local consistency check, not a signature.
function checksum(...parts: string[]): number {
  let sum = 2166136261;
  for (const part of parts) {
    for (let i = 0; i < part.length; i++) sum = Math.imul(sum ^ part.charCodeAt(i), 16777619);
  }
  return sum >>> 0;
}

function modelId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
}

/** The undo stack is linear. Its log also keeps actions on abandoned branches. */
export class ModelHistory {
  private entries: HistoryEntry[] = [];
  private index = -1;
  private readonly limit: number;
  private lastRevision = 0;
  private events: Change[] = [];
  private id = "";

  constructor(limit = 100) {
    this.limit = limit;
  }

  reset(snapshot: string, notes: ImportNotes, state: State = "solved"): void {
    this.id = modelId();
    this.entries = [{ snapshot, label: "Open model", notes, revision: 1, state }];
    this.index = 0;
    this.lastRevision = 1;
    this.events = [];
    this.log("Open", null, "Open model");
  }

  private log(action: Change["action"], from: number | null, label: string): void {
    const { revision, state } = this.entries[this.index];
    this.events.push({ at: new Date().toISOString(), action, from, to: revision, label, state });
    if (this.events.length > EVENTS) this.events.shift();
  }

  get journal() {
    return { modelId: this.id, revision: this.current?.revision, events: this.events.map(e => ({ ...e })) };
  }

  /** Only changed inputs start a new revision and discard redo. */
  record(snapshot: string, label: string, notes: ImportNotes, state: State = "solved", replacesNetwork = false): boolean {
    const current = this.current;
    if (current?.snapshot === snapshot) {
      if (current.state === state) return false;
      // Replaying these inputs would reproduce the new state, so the old
      // state belongs in the log but cannot be an undo target.
      current.state = state;
      current.notes = notes;
      this.log("Recalculate", current.revision, current.label);
      return true;
    }
    const from = current?.revision ?? null;
    this.entries.splice(this.index + 1);
    this.entries.push({ ...(replacesNetwork && { replacesNetwork: true as const }), snapshot, label: label.slice(0, 240), notes, revision: ++this.lastRevision, state });
    if (this.entries.length > this.limit) this.entries.shift();
    this.index = this.entries.length - 1;
    this.log("Edit", from, this.current!.label);
    return true;
  }

  /** Keep the log and a contiguous window around the cursor. The current inputs
   * already live in autosave and must not consume the history budget twice. */
  serialize(withSteps = true) {
    const current = this.current!;
    const data: Journal = {
      version: 1, modelId: this.id, lastRevision: this.lastRevision, events: this.journal.events,
      entries: [{ ...current, snapshot: "", notes: {} }], index: 0,
    };
    let remaining = MAX_CHARS - JSON.stringify(data).length;
    for (let d = 1; withSteps && d < this.entries.length && data.entries.length < MAX_ENTRIES; d++) {
      let added = false;
      for (const offset of [-d, d]) {
        const entry = this.entries[this.index + offset];
        // A gap on one side must not skip over a revision.
        const adjacent = offset < 0 ? -data.index - 1 : data.entries.length - data.index;
        if (!entry || offset !== adjacent) continue;
        const size = JSON.stringify(entry).length + 1;
        if (size > remaining || data.entries.length === MAX_ENTRIES) continue;
        remaining -= size;
        if (offset < 0) {
          data.entries.unshift({ ...entry });
          data.index++;
        } else data.entries.push({ ...entry });
        added = true;
      }
      if (!added) break;
    }
    return {
      modelId: this.id,
      history: data,
      historyCheck: checksum(current.snapshot, JSON.stringify(current.notes), JSON.stringify(data)),
    };
  }

  /** Called only after the autosave's inputs have been re-evaluated by WASM. */
  restore(saved: AutosavedModel): boolean {
    const data = saved.history;
    const current = this.current;
    if (!data || !current || data.version !== 1 || data.modelId !== saved.modelId || !/^[0-9a-f]{32}$/.test(data.modelId)) return false;
    try {
      const raw = JSON.stringify(data);
      if (raw.length > MAX_CHARS || saved.historyCheck !== checksum(current.snapshot, JSON.stringify(current.notes), raw)) return false;
      if (!Array.isArray(data.entries) || data.entries.length > Math.min(this.limit, MAX_ENTRIES) ||
          !Array.isArray(data.events) || data.events.length > EVENTS || !Number.isInteger(data.index) ||
          !Number.isSafeInteger(data.lastRevision)) return false;
      const valid = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= data.lastRevision;
      const accepted = (state: State) => state === "geometry" || state === "solved";
      const selected = data.entries[data.index];
      if (selected.state !== current.state || selected.snapshot !== "" || data.events.at(-1)?.to !== selected.revision) return false;
      for (const [i, e] of data.events.entries()) {
        if (!valid(e.to) || !accepted(e.state) || typeof e.label !== "string" ||
            !["Open", "Edit", "Undo", "Redo", "Recalculate"].includes(e.action) || !Number.isFinite(Date.parse(e.at)) ||
            (i > 0 && e.from !== data.events[i - 1].to)) return false;
      }
      const entries = data.entries.map((entry, i) => {
        if (!valid(entry.revision) || (i && entry.revision <= data.entries[i - 1].revision) ||
            !accepted(entry.state) || typeof entry.label !== "string") throw new Error("Invalid revision");
        if (entry.replacesNetwork !== undefined && entry.replacesNetwork !== true) throw Error("Invalid replacement marker");
        if (i === data.index) return { ...current, ...(entry.replacesNetwork && { replacesNetwork: true as const }), label: entry.label, revision: entry.revision };
        const network = JSON.parse(entry.snapshot);
        if (!Array.isArray(network.nodes) || !Array.isArray(network.edges) ||
            !Array.isArray(network.conditions) || !Array.isArray(network.obstacles)) throw new Error("Invalid inputs");
        return { ...entry, notes: importNotes(entry.notes) };
      });
      this.entries = entries;
      this.events = data.events;
      this.id = data.modelId;
      this.lastRevision = data.lastRevision;
      this.index = data.index;
      return true;
    } catch {
      return false;
    }
  }

  /** A failed edit is outside the stack. Its baseline is the last accepted state. */
  previous(network: PipingNetwork): Pick<HistoryEntry, "snapshot" | "label">[] {
    const end = this.current?.snapshot === snapshotNetwork(network) ? this.index : this.index + 1;
    return this.entries.slice(0, end).reverse().map(({ snapshot, label }) => ({ snapshot, label }));
  }

  get current(): HistoryEntry | undefined {
    return this.entries[this.index];
  }

  adjacent(direction: -1 | 1): HistoryEntry | undefined {
    return this.entries[this.index + direction];
  }

  undo(): { entry: HistoryEntry; undone: string } | null {
    if (this.index <= 0) return null;
    const { label: undone, revision } = this.entries[this.index--];
    this.log("Undo", revision, undone);
    return { entry: this.entries[this.index], undone };
  }

  redo(): HistoryEntry | null {
    if (this.index >= this.entries.length - 1) return null;
    const { revision } = this.entries[this.index++];
    this.log("Redo", revision, this.entries[this.index].label);
    return this.entries[this.index];
  }

  get undoLabel(): string | null {
    return this.index > 0 ? this.entries[this.index].label : null;
  }

  get redoLabel(): string | null {
    return this.adjacent(1)?.label ?? null;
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
  if (JSON.stringify(before.conditions) !== JSON.stringify(after.conditions)) {
    const [a] = before.conditions, [b] = after.conditions;
    if (a && b && a.id === b.id) {
      const details = [];
      if (a.temperatureC !== b.temperatureC) details.push(`${a.temperatureC} → ${b.temperatureC} °C`);
      if (a.pressurePa !== b.pressurePa) details.push(`${a.pressurePa / 1e5} → ${b.pressurePa / 1e5} bar`);
      if (details.length) return `${a.id} · ${details.join(", ")}`;
    }
    const renamed = after.conditions.filter((c,i) => c.id === before.conditions[i]?.id && c.name !== before.conditions[i].name);
    if (renamed.length === 1) return "Rename condition " + renamed[0].id;
    return "Edit operating conditions";
  }
  if (before.installTemperatureC !== after.installTemperatureC) {
    return `Installation · ${before.installTemperatureC} → ${after.installTemperatureC} °C`;
  }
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
  modelId?: string;
  history?: Journal;
  historyCheck?: number;
}

export type StorageStatus = "saved" | "limited" | "model-only" | "unavailable";

export function writeAutosave(history: ModelHistory, reportInfo?: ReportInfo): StorageStatus {
  const current = history.current!;
  const model = { savedAt: new Date().toISOString(), network: JSON.parse(current.snapshot), reportInfo, ...current.notes };
  // One atomic replacement. Never remove the last good save to make room.
  for (const status of ["saved", "limited", "model-only"] as const) {
    try {
      const extra = status === "model-only" ? {} : history.serialize(status === "saved");
      localStorage.setItem(AUTOSAVE_KEY, JSON.stringify({ ...model, ...extra }));
      return status;
    } catch {
      // Retry without neighbouring snapshots, then without any history.
    }
  }
  return "unavailable";
}

export function readAutosave(): string | null {
  return localStorage.getItem(AUTOSAVE_KEY);
}

export function parseAutosave(raw: string): AutosavedModel | null {
  try {
    const parsed = JSON.parse(raw) as Partial<AutosavedModel>;
    if (!parsed.network || !Array.isArray(parsed.network.edges) || !Array.isArray(parsed.network.nodes)) return null;
    return { ...importNotes(parsed), modelId: parsed.modelId, history: parsed.history, historyCheck: parsed.historyCheck, savedAt: String(parsed.savedAt ?? ""), network: parsed.network, reportInfo: parseReportInfo(parsed.reportInfo) };
  } catch {
    return null;
  }
}
