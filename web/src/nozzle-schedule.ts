import type { Cell, ReportTable } from "./reports.ts";
import type { NozzleLoad, PipingBundle, PipingNetwork } from "./types.ts";
import type { Units } from "./units.ts";
import { sha256Hex } from "./offline/snapshot.ts";
import { snapshotNetwork } from "./history.ts";

export function vesselPoints(network: PipingNetwork) {
  const pumpNodes = new Set(network.edges.filter(e => e.kind.kind === "pump").flatMap(e => [e.from, e.to]));
  return network.nodes.filter(n => (n.support.kind === "anchor" || n.support.kind === "flexible") && !pumpNodes.has(n.id));
}

/** Exact, simultaneous pipe-on-equipment vectors, global SI. Build the
 * indexes once per bundle. Never synthesize a row from support envelopes. */
export function nozzleCases({ network, evaluation: { stress } }: PipingBundle) {
  const sets = stress.nozzleLoadSets ?? [];
  const conditions = network.conditions.length ? network.conditions.map(c => c.id) : ["DEFAULT"];
  const variants = [false, true].flatMap(repeat => conditions.flatMap(id => {
    const matches = sets.filter(s => s.conditionId === id && s.frictionlessRepeat === repeat);
    if (repeat && !matches.length) return [];
    const set = matches.length === 1 && conditions.indexOf(id) === conditions.lastIndexOf(id) ? matches[0] : undefined;
    const byNode = new Map<number, NozzleLoad[]>();
    for (const load of set?.loads ?? []) {
      const list = byNode.get(load.nodeId) ?? [];
      list.push(load);
      byNode.set(load.nodeId, list);
    }
    return [{ id, repeat, set, byNode }];
  }));
  return function* (node: number, pump?: number) {
    for (const {id, repeat, set, byNode} of variants) {
      const loads = byNode.get(node)?.filter(l => l.pumpEdgeId === pump) ?? [];
      const split = set?.splitSupportState;
      for (const operating of [true, false]) {
        const bases = split ? ["held", "installed"] : ["common"];
        for (const basis of bases) {
          const matching = loads.filter(l => l.operating === operating && l.basis === basis);
          const load = matching.length === 1 && loads.every(l => (l.basis !== "common") === split) ? matching[0].load : undefined;
          const values = [load?.fx, load?.fy, load?.fz, load?.mx, load?.my, load?.mz];
          const valid = values.every(Number.isFinite);
          const note = !valid ? "Unavailable" : !set?.converged ? "Unconverged" :
            set.initialStiffnessOnly ? "Initial stiffness" : "";
          const label = (operating ? "OPE" : "SUS") + (split ? " · " + basis : "");
          yield { id, repeat, label, basis, operating, note, load: valid ? load : undefined };
        }
      }
    }
  };
}

interface Port { tag: string; name: string; node: number; pump?: number }

/** Same global frame for both families. Never reconstruct from an enveloped
 * reaction, a pump-local API component or a missing result. */
export function nozzleSchedule(bundle: PipingBundle, u: Units, vessels: ReadonlyMap<number, string>): ReportTable {
  const { network } = bundle;
  const ports: Port[] = [];
  for (const edge of network.edges) {
    if (edge.kind.kind !== "pump") continue;
    const tag = edge.name || "Pump";
    ports.push({ tag, name: "Suction E" + edge.id, node: edge.from, pump: edge.id },
      { tag, name: "Discharge E" + edge.id, node: edge.to, pump: edge.id });
  }
  for (const node of vesselPoints(network)) {
    const tag = vessels.get(node.id);
    if (tag) ports.push({ tag, name: "Vessel", node: node.id });
  }

  const rows: Cell[][] = [];
  const cases = nozzleCases(bundle);
  for (const port of ports) {
    for (const {id, repeat, label, note, load} of cases(port.node, port.pump)) {
      const values = [load?.fx, load?.fy, load?.fz, load?.mx, load?.my, load?.mz];
      rows.push([{ text: port.tag }, { text: port.name }, { text: "N" + port.node, nozzleNode: port.node },
        { text: id }, { text: label }, { text: repeat ? "μ = 0" : "Model" },
        ...values.map((v, i) => ({ text: load ? u.fmt(i < 3 ? "force" : "moment", v, 4) : "—" })),
        { text: note || "—", tone: note ? "warn" : "muted" }]);
    }
  }
  const hasNotes = rows.some(row => row.at(-1)?.tone === "warn");
  if (!hasNotes) for (const row of rows) row.pop();
  const hash = sha256Hex(new TextEncoder().encode(snapshotNetwork(network)));
  return {
    title: "Nozzle load schedule · " + network.name,
    caption: "Pipe on equipment · Global axes, Z up · OPE scaled per §319.5.1 · SUS sustained · Review only, no equipment approval. "
      + "Vessel points assigned for this solve only. Network SHA-256 " + hash,
    columns: ["Equipment", "Port", "Node", "Condition", "Case", "Friction",
      ...["FX", "FY", "FZ"].map(q => u.head(q, "force")), ...["MX", "MY", "MZ"].map(q => u.head(q, "moment")), ...(hasNotes ? ["Review"] : [])],
    numeric: [6, 7, 8, 9, 10, 11],
    rows, empty: "No scheduled ports. Assign a vessel at an anchor or flexible support, or solve a line with a pump.",
  };
}
