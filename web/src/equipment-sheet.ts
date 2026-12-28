import { checkSheetBounds, parseSheetPaste, pipeRange, type EditMap } from "./pipe-sheet.ts";
import {
  compressorDirections, equipmentPorts, inspectEquipment, loadAxes, type CompressorLayout,
  type EquipmentPort, type EquipmentSpec, type LoadLimits,
} from "./plant-equipment.ts";
import type { PipingNetwork } from "./types.ts";

export const equipmentColumns = [
  "Tag", "Nozzle", "Type", "Diameter", "Length", "Projection", "Source", ...loadAxes.map(k => k.toUpperCase()),
  "Axis", "Station", "Direction",
];
export const sourceColumn = 6;
export const axisColumn = sourceColumn + 1 + loadAxes.length;

function cells(spec?: EquipmentSpec) {
  if (!spec) return equipmentColumns.map(() => "");
  return [
    spec.tag, spec.nozzle, spec.kind,
    ...[spec.diameterM, spec.lengthM, spec.projectionM].map(m => String(m * 1000)),
    spec.limits?.source ?? "", ...loadAxes.map(k => String(spec.limits?.[k] ?? "")),
    ...(spec.compressor ? [String(spec.compressor.axisDeg), String(spec.compressor.stationM*1000),
      spec.compressor.direction] : ["","",""]),
  ];
}

type Slot = { port: EquipmentPort; original?: EquipmentSpec; initial: string[] };
type Errors = Map<number, string>;

function readRow(slot: Slot, row: string[], errors: Errors) {
  function number(j: number) {
    const text = row[j].trim();
    const value = Number(text);
    if (!/^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text) || !Number.isFinite(value) || value <= 0)
      errors.set(j, equipmentColumns[j] + " needs a positive number. Use a decimal point and omit units.");
    return value;
  }
  function dimension(j: number, original?: number) {
    const mm = number(j);
    // Keep untouched binary64 values through a millimetre display round trip.
    return original !== undefined && mm === original * 1000 ? original : mm / 1000;
  }
  const { port, original } = slot;
  const [tag, nozzle, kind] = row;
  for (const j of [0, 1]) {
    if (!row[j].trim() || row[j].trim().length > 48 || /[\u0000-\u001f\u007f]/.test(row[j]))
      errors.set(j, equipmentColumns[j] + " needs 1–48 characters.");
  }
  let compressor: CompressorLayout | undefined;
  if (kind === "compressor") {
    const [angle,station,direction]=row.slice(axisColumn).map(v=>v.trim());
    const numeric=(s:string)=>/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(s) && Number.isFinite(Number(s));
    if (!numeric(angle) || Number(angle)<0 || Number(angle)>=360)
      errors.set(axisColumn,"Enter the casing axis in degrees from 0 to less than 360.");
    if (!numeric(station)) errors.set(axisColumn+1,"Enter the signed station in mm. Use 0 on axial ends.");
    if (!compressorDirections.some(d=>d===direction))
      errors.set(axisColumn+2,"Choose "+compressorDirections.join(", ")+".");
    const prior=original?.compressor?.stationM;
    compressor={axisDeg:Number(angle), direction:direction as CompressorLayout["direction"],
      stationM:prior!==undefined && Number(station)===prior*1000 ? prior : Number(station)/1000};
  } else {
    if (kind !== "exchanger" && kind !== "vessel") errors.set(2, "Type must be exchanger, vessel or compressor.");
    row.slice(axisColumn).forEach((v,i)=>{
      if(v!=="") errors.set(axisColumn+i,"Clear compressor fields for this equipment type.");
    });
  }
  const limits: LoadLimits = { source: row[sourceColumn] };
  loadAxes.forEach((axis, i) => {
    const j = sourceColumn + 1 + i;
    if (row[j] !== "") limits[axis] = number(j);
  });
  const hasLimits = Object.keys(limits).length > 1;
  if (hasLimits && !limits.source.trim()) errors.set(sourceColumn, "Enter a source and revision for these limits.");
  if (!hasLimits && limits.source) errors.set(sourceColumn, "Enter a component limit or clear the source.");
  return {
    nodeId: port.nodeId, dn: port.dn, tag, nozzle, kind,
    diameterM: dimension(3, original?.diameterM),
    lengthM: dimension(4, original?.lengthM),
    projectionM: dimension(5, original?.projectionM),
    ...(compressor ? {compressor} : {}),
    ...(hasLimits || limits.source ? { limits } : {}),
  };
}

// Keep register order, including the first radial nozzle which can locate
// the shell. Append one blank slot per unused terminal. IDs are never pasted.
export function equipmentWorksheet(network: PipingNetwork, register: unknown[]) {
  if (new Set(network.nodes.map(n => n.id)).size !== network.nodes.length ||
      new Set(network.edges.map(e => e.id)).size !== network.edges.length ||
      network.nodes.some(n => n.position.length !== 3 || !n.position.every(Number.isFinite)))
    throw Error("Resolve duplicate IDs or invalid plant coordinates before batch editing.");
  const ports = equipmentPorts(network);
  const before = inspectEquipment(network, register, ports);
  if (before.errors.size) throw Error("Repair unresolved register entries before batch editing.");
  const slots: Slot[] = before.specs.map((spec, i) => {
    const original = spec!;
    if (Object.keys(register[i] as object).some(key => !Object.hasOwn(original, key)))
      throw Error("N" + original.nodeId + " has unrecognized fields. Review the equipment record first.");
    return { port: ports.get(original.nodeId)!, original, initial: cells(original) };
  });
  for (const port of ports.values()) {
    if (!before.placed.has(port.nodeId)) slots.push({ port, initial: cells() });
  }
  const ids = new Set(slots.map(s => s.port.nodeId));
  if (!slots.length || slots.some(({ port }) => !Number.isSafeInteger(port.nodeId)))
    throw Error("No valid terminal IDs for batch editing.");

  function paste(draft: EditMap, i: number, j: number, text: string) {
    if (!text) throw Error("Paste plain text from a spreadsheet.");
    const { range, data } = parseSheetPaste(pipeRange(i, j), text);
    checkSheetBounds(slots.length, equipmentColumns.length, range);
    if (data.some(row => row.some(value => /[\u0000-\u001f\u007f]/.test(value))))
      throw Error("Remove control characters before pasting.");
    const next = new Map(draft);
    data.forEach((values, offset) => {
      const { port, initial } = slots[i + offset];
      const row = [...(draft.get(port.nodeId) ?? initial)];
      row.splice(j, values.length, ...values);
      if (row.every((v, col) => v === initial[col])) next.delete(port.nodeId);
      else next.set(port.nodeId, row);
    });
    return next;
  }

  function review(draft: EditMap) {
    const failures = new Map<number, Errors>();
    const members: Slot[] = [];
    const proposed: unknown[] = [];
    const changes = new Map<number, string[]>();
    const confirmLimits: number[] = [];
    for (const [id, row] of draft) {
      if (!ids.has(id) || row.length !== equipmentColumns.length || row.some(v => typeof v !== "string"))
        throw Error("Unknown terminal or invalid worksheet row.");
    }
    for (const slot of slots) {
      const { port: { nodeId }, original } = slot;
      const row = draft.get(nodeId);
      if (!original && !row?.some(v => v !== "")) continue;
      const errors: Errors = new Map();
      members.push(slot);
      proposed.push(row ? readRow(slot, row, errors) : original);
      if (errors.size) failures.set(nodeId, errors);
    }
    // Validate the entire proposal in one pass, including unchanged siblings.
    const result = inspectEquipment(network, proposed, ports);
    members.forEach(({ port: { nodeId }, original, initial }, i) => {
      const after = result.specs[i];
      const values = draft.get(nodeId) ?? initial;
      const error = result.errors.get(i);
      if (error && !failures.has(nodeId)) {
        // A shared shell mismatch can be caused by another row. Show the
        // diagnostic even if this terminal has no local edits.
        const columns = error.startsWith("Duplicate nozzle") ? [1] :
          error.includes("compressor") ? [axisColumn+2,axisColumn+1,axisColumn,5,4,3,2] :
          error.includes("does not meet") ? [5, 4, 3, 2] : [0, 1, 2, 3, 4, 5, sourceColumn];
        const col = columns.find(j => values[j] !== initial[j]) ?? columns[0];
        failures.set(nodeId, new Map([[col, error]]));
      }
      const normalized = failures.has(nodeId) ? values : cells(after);
      if (normalized.some((v, j) => v !== initial[j])) changes.set(nodeId, normalized);
      if (original?.limits && after?.limits &&
          (original.kind !== after.kind || original.tag !== after.tag || original.nozzle !== after.nozzle ||
            original.compressor?.direction !== after.compressor?.direction ||
            original.compressor?.stationM !== after.compressor?.stationM ||
            original.compressor?.axisDeg !== after.compressor?.axisDeg))
        confirmLimits.push(nodeId);
    });
    return { failures, changes, confirmLimits, placed: result.placed,
      specs: failures.size ? undefined : result.specs as EquipmentSpec[] };
  }
  return { slots, before: before.placed, paste, review };
}
