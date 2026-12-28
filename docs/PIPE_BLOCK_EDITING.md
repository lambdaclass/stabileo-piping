# Edit a block of pipe properties

In a solved model, open **Runs → Worksheet… → Edit pipes**. Filter by the original tag, material ID or exact run ID. The grid follows the network order and skips pumps, valves, recorded sections and inline components. Check the run IDs before you apply a block. Adjacent rows can belong to different branches.

## Paste and fill

1. Copy a rectangle from a spreadsheet without headers or run IDs. Click its top-left destination and paste. To constrain the destination, click one corner and Shift+click the opposite corner. A paste into a multi-cell selection must match its dimensions exactly.
2. To reuse the first row of values, select two or more rows and choose **Fill range**. Each column takes the value at the top of that column, even when selecting upwards. Shift+arrow keys extend or shrink the rectangle across pages of 60 pipes. Switching filters clears the selection.
3. For a single property through the last filtered pipe, select one cell and choose **Fill column down**. For example, edit a material ID and fill only the filtered pipes that should receive it.
4. **Draft preview** compares the original values with the current draft across every page and filter. Errors appear first. Click a preview row to focus its cell. If the run is hidden, the worksheet clears the filter. A red cell blocks the entire application until corrected or undone.
5. **Undo edit** reverses one paste, fill or editing session in a cell. The worksheet keeps up to 40 draft steps. **Cancel** discards the draft. **Apply & solve** applies all validated pipe edits and any [line assignments](LINE_SCHEDULE.md) together. One workbench **Undo** restores the previous network.

## Values and units

The worksheet uses the units printed in its headings, regardless of the drawing display. Use plain tab-separated text, decimal points and no unit suffixes. Quoted fields with embedded tabs or line breaks are unsupported. Ragged or oversized blocks leave the draft unchanged.

| Column | Entry |
| --- | --- |
| Tag | Literal text. An empty tag clears the label. |
| DN and Schedule | A positive integer DN and a matching catalogue schedule. |
| Material ID | An exact ID from the list below the grid. |
| Roughness | Millimetres. |
| Loss K | Dimensionless loss coefficient. |
| Insulation and Density | Thickness in millimetres and density in kg/m³. Use positive values together, or zero for both. |

For the sample model, filter by **SUCT** and click **E1 Roughness**. Paste these two rows to set four properties on E1 and E2.

```text
0.064	0.35	25	90
0.045	0.40	50	120
```

The first row gives 0.000064 m roughness and 0.025 m insulation in the network. Review nozzle sizes, transitions, bend radii and catalogue assignments after any size change. Cell checks cover data entry. Recheck the resulting solution before using it.

## Verification

After building the web app, run from `web/`.

```sh
node --test tests/pipe-block.test.mjs tests/pipe-block-ui.test.mjs tests/pipe-sheet-ui.test.mjs
```

Set `PIPE_BLOCK_SHOTS` to a directory to capture the valid preview and the same example with cell errors.
