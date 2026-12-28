import { editNumber } from "./edit-number.ts";

export const pasteDecimalControl = `<label class="sheet-decimal">Paste decimals
        <select data-paste-decimal>
          <option value=".">Point · 1.25</option>
          <option value=",">Comma · 1,25</option>
        </select>
      </label>`;

export type PasteFormat = { sheet: "pipe" | "node"; decimal: string };

// The remaining columns contain tags, material and schedule IDs or a support type.
const numeric = { pipe: [1,4,5,6,7], node: [1,2,3,5,6,7] };

/** Normalize only the private clipboard block, before touching the draft or undo stack.
 * Never convert existing drafts or turn an explicit blank into a zero. */
export function pastedNumbers(data: string[][], left: number, {sheet, decimal}: PasteFormat) {
  if (decimal !== "." && decimal !== ",") throw Error("Choose the decimal separator for pasted numbers.");
  for (const [i, row] of data.entries()) {
    for (const [j, cell] of row.entries()) {
      if (!numeric[sheet].includes(left + j) || !cell.trim()) continue;
      if (decimal === ".") {
        if (cell.includes(","))
          throw Error(`Paste row ${i+1}, column ${j+1} contains a comma. Choose Comma for decimal commas and remove thousands separators. Nothing pasted.`);
        continue;
      }
      if (cell.includes(".") || editNumber(cell) === undefined)
        throw Error(`Paste row ${i+1}, column ${j+1} needs a number in comma format. No units or thousands separators. Nothing pasted.`);
      row[j] = cell.replace(",", ".");
    }
  }
}
