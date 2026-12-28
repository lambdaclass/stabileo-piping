import { nozzleCases, vesselPoints } from "./nozzle-schedule.ts";
import { inspectEquipment, loadAxes, type PlacedEquipment } from "./plant-equipment.ts";
import type { PipingBundle, PumpComponent, NozzleLoad } from "./types.ts";
import { sha256Hex } from "./offline/snapshot.ts";
import { textCell } from "./revision-quantities.ts";

export interface EquipmentLoadRow {
  port: PlacedEquipment;
  condition: string;
  label: string;
  friction: string;
  load?: NozzleLoad["load"];
  note: string;
  ratios: Partial<Record<PumpComponent, number>>;
  exceeded: PumpComponent[];
}

/** Compare raw simultaneous actions on each eligible nozzle, never rounded report cells. */
export function equipmentLoads(bundle: PipingBundle): EquipmentLoadRow[] {
  const {
    network,
    evaluation: { stress },
  } = bundle;
  const { placed, errors } = inspectEquipment(network, network.plantEquipment ?? []);
  if (errors.size) throw Error("Repair equipment references before reviewing loads.");
  const eligible = new Set(vesselPoints(network).map((n) => n.id));
  const cases = nozzleCases(bundle);
  const rows: EquipmentLoadRow[] = [];
  for (const port of placed.values()) {
    for (const c of cases(port.nodeId)) {
      const supported = eligible.has(port.nodeId);
      const load = supported ? c.load : undefined;
      let note = !supported
        ? "Needs anchor or flexible support"
        : c.note || (!stress.converged ? "Unconverged" : "");
      const ratios: EquipmentLoadRow["ratios"] = {};
      const exceeded: PumpComponent[] = [];
      if (load && !note && port.limits) {
        for (const k of loadAxes) {
          const limit = port.limits[k];
          if (limit === undefined) continue;
          const value = Math.abs(load[k]);
          const ratio = value / limit;
          if (!Number.isFinite(ratio)) {
            note = "Ratio out of range";
            break;
          }
          ratios[k] = ratio;
          if (value > limit) exceeded.push(k);
        }
      }
      rows.push({
        port,
        condition: c.id,
        label: c.label,
        friction: c.repeat ? "μ = 0" : "Model",
        load,
        // Geometry withholds acceptance. Finite simultaneous loads still
        // show their ratios and any exceedances.
        note: [note, c.geometryNote].filter(Boolean).join(" · "),
        ratios: note ? {} : ratios,
        exceeded: note ? [] : exceeded,
      });
    }
  }
  return rows;
}

export function equipmentComparison(r: EquipmentLoadRow) {
  const count = Object.keys(r.ratios).length;
  if (r.note && !count) return r.note + " · no check";
  if (!r.port.limits) return "No limits";
  const result = r.exceeded.length
    ? "Over " + r.exceeded.join(", ").toUpperCase()
    : r.note ? "Incomplete" : "Within entered limits";
  return result + " · " + count + "/6" + (r.note ? " · " + r.note : "") +
    (r.port.kind === "compressor" ? " · Plant components only. Machine axes and interaction unchecked." : "");
}

export function equipmentLoadsCsv(bundle: PipingBundle) {
  const hash = sha256Hex(new TextEncoder().encode(JSON.stringify(bundle.network)));
  const unit = (k: PumpComponent) => k.toUpperCase() + (k[0] === "f" ? " (kN)" : " (kN·m)");
  const header = [
    "Equipment",
    "Nozzle",
    "Node",
    "Run",
    "Line",
    "Condition",
    "Case",
    "Friction",
    ...loadAxes.map(unit),
    ...loadAxes.map((k) => "Absolute limit " + unit(k)),
    ...loadAxes.map((k) => k.toUpperCase() + " ratio"),
    "Source",
    "Comparison",
    "Axes and basis",
    "Network",
    "Network SHA-256",
  ];
  const rows = equipmentLoads(bundle).map((r) => [
    r.port.tag,
    r.port.nozzle,
    "N" + r.port.nodeId,
    "E" + r.port.edgeId,
    r.port.line,
    r.condition,
    r.label,
    r.friction,
    ...loadAxes.map((k) => r.load?.[k]),
    ...loadAxes.map((k) => r.port.limits?.[k]),
    ...loadAxes.map((k) => r.ratios[k]),
    r.port.limits?.source,
    equipmentComparison(r),
    "Pipe on equipment at face · global Z up · independent components only",
    bundle.network.name,
    hash,
  ]);
  return (
    [header, ...rows]
      .map((row) => row.map((v) => (typeof v === "number" ? String(v) : textCell(v ?? ""))).join(","))
      .join("\r\n") + "\r\n"
  );
}

export function renderEquipmentLoads(target: HTMLElement, bundle: PipingBundle) {
  const rows = equipmentLoads(bundle);
  const table = document.createElement("table");
  table.className = "pe-load-table";
  const head = table.createTHead().insertRow();
  for (const label of [
    "Tag / nozzle",
    "Condition",
    "Case",
    "Friction",
    ...loadAxes.map((k) => k.toUpperCase()),
    "Comparison",
  ]) {
    const h = document.createElement("th");
    h.textContent = label;
    head.append(h);
  }
  const body = table.createTBody();
  const equipment = new Set<PlacedEquipment>();
  for (const row of rows) {
    const { port, load } = row;
    equipment.add(port);
    const tr = body.insertRow();
    for (const value of [
      port.tag + " / " + port.nozzle + " · N" + port.nodeId,
      row.condition,
      row.label,
      row.friction,
    ])
      tr.insertCell().textContent = value;
    for (const axis of loadAxes) {
      const td = tr.insertCell();
      const ratio = row.ratios[axis];
      td.textContent = load ? String(+load[axis].toPrecision(6)) : "—";
      if (load) td.title = String(load[axis]);
      if (ratio !== undefined) {
        const badge = document.createElement("small");
        badge.textContent = Number((100 * ratio).toPrecision(5)) + "%";
        td.append(badge);
      }
      if (row.exceeded.includes(axis)) td.className = "pe-exceeded";
    }
    const result = tr.insertCell();
    result.textContent = equipmentComparison(row);
    if (row.note || row.exceeded.length) result.className = "pe-exceeded";
  }
  target.replaceChildren(table);
  for (const port of equipment) {
    const p = document.createElement("p");
    const values = loadAxes
      .filter((k) => port.limits?.[k] !== undefined)
      .map((k) => k.toUpperCase() + " " + port.limits?.[k] + (k[0] === "f" ? " kN" : " kN·m"));
    p.textContent =
      port.tag +
      " / " +
      port.nozzle +
      " · " +
      (port.limits ? values.join(" · ") + " — " + port.limits.source : "No limits entered");
    target.append(p);
  }
}
