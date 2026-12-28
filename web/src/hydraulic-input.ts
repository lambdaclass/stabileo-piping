import type { TabulatedPumpCurve } from "./types.ts";

/** A comma is a field separator. Never collapse two separators or coerce a missing cell to 0. */
export function hydraulicTable(text: string, columns: number): number[][] {
  const result: number[][] = [];
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const fields = line.includes(",") ? line.split(",").map(s => s.trim()) : line.trim().split(/\s+/);
    if (fields.length !== columns) {
      throw new Error(`Row ${i + 1} needs ${columns} numbers. Use decimal points and separate values with commas or spaces.`);
    }
    result.push(fields.map((cell, j) => {
      const value = Number(cell);
      if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(cell) || !Number.isFinite(value)
          || (value === 0 && /[1-9]/.test(cell.split(/e/i)[0]))) {
        throw new Error(`Row ${i + 1}, column ${j + 1} needs a number. Write zero explicitly if intended.`);
      }
      return value;
    }));
  }
  if (!result.length) throw new Error(`Enter ${columns} numbers per line.`);
  return result;
}

// Avoid exposing conversion noise such as 55.00000000000001% when the shorter
// display converts back to exactly the stored fraction.
function displayUnits(value: number, scale: number): number {
  const full = value * scale;
  const short = Number(full.toPrecision(15));
  return short / scale === value ? short : full;
}

export function pumpRows(curve?: TabulatedPumpCurve): string {
  return (curve?.points ?? []).map(p =>
    [displayUnits(p.flowM3S, 3600), p.headM, displayUnits(p.efficiency, 100), p.npshRequiredM].join(", "),
  ).join("\n");
}

/** Keep the original SI values for cells unchanged in display units, even after another cell changes. */
export function parsePumpPoints(text: string, source?: TabulatedPumpCurve): TabulatedPumpCurve["points"] {
  return hydraulicTable(text, 4).map(([q, headM, eta, npshRequiredM], i) => {
    const old = source?.points[i];
    const flowM3S = old && q === old.flowM3S * 3600 ? old.flowM3S : q / 3600;
    const efficiency = old && eta === old.efficiency * 100 ? old.efficiency : eta / 100;
    if ((q !== 0 && flowM3S === 0) || (eta !== 0 && efficiency === 0)) {
      throw new Error(`Pump point ${i + 1} is too small to represent in model units.`);
    }
    return { flowM3S, headM, efficiency, npshRequiredM };
  });
}
