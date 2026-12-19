import type { PipingNetwork } from "./types.ts";
import type { VisualCatalog } from "./catalog.ts";

export type Cut = { edgeId: number; nodeId: number };
export type Site = Cut & {
  dn: number;
  other: number;
  label: string;
  equipment?: number;
  schematic?: boolean;
  candidate: boolean;
};
export type Spec = { location: Cut; flangeClass: string; materialGroup: string; gasketDiameterMm: number };
export type Reading = {
  conditionId: string;
  loadState: string;
  frictionless: boolean;
  temperatureC: number;
  pressureKpa: number;
  axialKn: number;
  bendingKnm: number;
  localBendingKnm?: [number, number];
  localAxesYz?: [[number, number, number], [number, number, number]];
  externalKpa: number;
  totalKpa: number;
  ratingKpa: number;
  ratio: number;
};
export type Row = { spec: Spec; cases: Reading[]; issue: string | null };
export type Review = { rows: Row[]; networkFingerprint: string; warnings: string[] };
export const classes = [150, 300, 400, 600, 900, 1500, 2500];
export const groups = ["1.1", "1.9", "2.1", "2.2", "2.3"];
export const key = (c: Cut) => c.edgeId + ":" + c.nodeId;
export const state = (c: Reading) =>
  c.conditionId +
  " · " +
  (c.loadState === "operating" ? "OPE" : c.loadState === "sustainedInstalled" ? "SUS installed" : "SUS") +
  (c.frictionless ? " · μ=0" : "");
export function peak(row?: Row) {
  if (!row || row.issue || !row.cases.length) return;
  return row.cases.reduce((a, b) => (a.ratio >= b.ratio ? a : b));
}
export function sites(network: PipingNetwork, catalog?: VisualCatalog) {
  const list: Site[] = [];
  const equipment = new Map<number, { id: number; type: string; slipOn: boolean }>();
  for (const e of network.edges) {
    if (e.kind.kind === "pipe") continue;
    if (
      e.kind.kind === "valve" &&
      !e.kind.control &&
      network.stressData?.sections?.[e.id]?.rigidMassKg != null
    )
      continue;
    const valve = catalog?.valves.find((v) => v.edge === e.id);
    if (valve && ["weld", "union"].includes(valve.connection)) continue;
    for (const n of [e.from, e.to])
      equipment.set(n, {
        id: e.id,
        slipOn: valve?.connection === "slipOn",
        type: e.kind.kind === "pump" ? "Pump" : "Valve",
      });
  }
  for (const edge of network.edges) {
    if (edge.kind.kind !== "pipe") continue;
    for (const nodeId of [edge.from, edge.to]) {
      const eq = equipment.get(nodeId);
      const joint = network.stressData?.joints?.[nodeId];
      const declared = joint === "doubleWeldedSlipOnFlange" || joint === "lapJointFlange";
      const label = eq ? eq.type + " E" + eq.id : declared ? "Joint" : "Pipe";
      list.push({
        edgeId: edge.id,
        nodeId,
        other: nodeId === edge.from ? edge.to : edge.from,
        dn: edge.kind.dn,
        label,
        equipment: eq?.id,
        schematic: declared || eq?.slipOn,
        candidate: !!eq || declared,
      });
    }
  }
  return list.sort(
    (a, b) => Number(b.candidate) - Number(a.candidate) || a.nodeId - b.nodeId || a.edgeId - b.edgeId,
  );
}

// A register is an explicit companion file. Never load computed outcomes from it.
// Include the other end, nominal size and equipment to detect reused IDs.
const signature = (s: Site) =>
  JSON.stringify([s.edgeId, s.nodeId, s.other, s.dn, s.equipment ?? null, s.label]);
export class FlangeBook {
  specs = new Map<string, Spec>();
  baseline?: Review;
  private bindings = new Map<string, string>();
  reset() {
    this.specs.clear();
    this.bindings.clear();
    this.baseline = undefined;
  }
  bind(list: Site[]) {
    const next = new Map(list.map((s) => [key(s), signature(s)]));
    const stale = [
      ...this.specs.keys(),
      ...(this.baseline?.rows.map((r) => key(r.spec.location)) ?? []),
    ].some((k) => !next.has(k) || this.bindings.get(k) !== next.get(k));
    if (stale) this.reset();
    this.bindings = next;
    return stale;
  }
  save() {
    return JSON.stringify(
      {
        format: "piping-flange-register/1",
        cuts: [...this.specs.values()].map((spec) => ({
          identity: this.bindings.get(key(spec.location)),
          spec,
        })),
      },
      null,
      2,
    );
  }
  load(text: string) {
    const input = JSON.parse(text);
    if (input?.format !== "piping-flange-register/1" || !Array.isArray(input.cuts) || !input.cuts.length)
      throw Error("Expected a piping flange register.");
    const next = new Map<string, Spec>();
    for (const cut of input.cuts) {
      const location = cut?.spec?.location;
      if (!location || typeof location !== "object" || Array.isArray(location))
        throw Error("Invalid flange register entry. Expected a cut with a pipe and node.");
      const { spec, identity } = cut;
      const { edgeId, nodeId } = spec.location,
        id = key(spec.location);
      if (
        !Number.isSafeInteger(edgeId) ||
        !Number.isSafeInteger(nodeId) ||
        !this.bindings.has(id) ||
        this.bindings.get(id) !== identity
      )
        throw Error("Model mismatch at " + id + ". Check the connected pipe and DN.");
      if (next.has(id)) throw Error("Duplicate cut " + id);
      const { flangeClass, materialGroup, gasketDiameterMm } = spec;
      if (
        !classes.some((c) => "class" + c === flangeClass) ||
        !groups.some((g) => "group" + g.replace(".", "_") === materialGroup) ||
        !Number.isFinite(gasketDiameterMm) ||
        gasketDiameterMm <= 0
      )
        throw Error("Invalid flange specification at " + id);
      next.set(id, { location: { edgeId, nodeId }, flangeClass, materialGroup, gasketDiameterMm });
    }
    this.specs.clear();
    for (const [k, v] of next) this.specs.set(k, v);
  }
}
