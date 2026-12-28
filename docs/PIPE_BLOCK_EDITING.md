# Edit a block of pipe properties

Open **Runs → Worksheet… → Edit pipes** on a solved model or a [validated import](PIPE_STRESS_WORKFLOW.md#edit-a-validated-import). When every section is recorded, only **Line schedule** opens. Filter by the original tag, material ID or exact run ID. The grid follows the network order and skips pumps, valves, recorded sections and inline components. Check the run IDs before you apply a block. Adjacent rows can belong to different branches.

## Paste and fill

1. Copy a rectangle from a spreadsheet without headers or run IDs. Click its top-left destination and paste. To constrain the destination, click one corner and Shift+click the opposite corner. A paste into a multi-cell selection must match its dimensions exactly.
2. To reuse the first row of values, select two or more rows and choose **Fill range**. Each column takes the value at the top of that column, even when selecting upwards. Shift+arrow keys extend or shrink the rectangle across pages of 60 pipes. Switching filters clears the selection.
3. For a single property through the last filtered pipe, select one cell and choose **Fill column down**. For example, edit a material ID and fill only the filtered pipes that should receive it.
4. **Draft preview** compares the original values with the current draft across every page and filter. Errors appear first. Click a preview row to focus its cell. If the run is hidden, the worksheet clears the filter. A red cell blocks the entire application until corrected or undone.
5. **Undo edit** (Ctrl/Cmd+Z) reverses one paste, fill, line assignment or editing session in a cell. Use **Redo edit** (Ctrl/Cmd+Shift+Z or Ctrl+Y) before making a new change. Filter and line-entry fields keep their own text undo. The worksheet keeps up to 40 draft steps. **Cancel** discards the draft. **Apply & solve** applies all validated pipe edits and any [line assignments](LINE_SCHEDULE.md) together. One workbench **Undo** restores the previous network.

## Stop and retry

For input-only geometry, **Check & apply** can record validated edits even if the calculation still fails. In that case each exported schedule row carries **Geometry only** in the history label.

On a solved model, **Apply & solve** evaluates a copy in a separate worker. The window shows the elapsed time. **Stop calculation** or Escape terminates that attempt and returns to the draft with the filter and edit history intact. A rejected solve also leaves the original model unchanged. Correct the draft and try again. Once a solve succeeds, review the results and warnings. The entire batch is one workbench **Undo**.

## Values and units

The worksheet uses the units printed in its headings, regardless of the drawing display. Use plain tab-separated text and [choose the paste decimal](#paste-decimal-commas). Omit thousands separators and unit suffixes. Quoted fields with embedded tabs or line breaks are unsupported. Ragged or oversized blocks leave the draft unchanged.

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

## Editing one run

Select a run and use **Properties**. Changing one field leaves the other stored values alone. For example, renaming a throttle preserves its opening, coefficient and pressure drop. A partially open throttle needs Cv or Kv. Choose the coefficient unit first, then enter a positive value. To remove a coefficient, return the valve to full opening first. Check the resulting operating point after an intentional change.

The inspector restores the saved value and explains a rejected input. Use an explicit zero to remove the bend radius and its miter joints. The diameter and schedule of a weighted inline component are locked in both **Line** and **Properties**. An imported section retains its own recorded dimensions when you change catalog values. The bend radius is in metres and stays fixed across a diameter change.

For a parabolic pump, both heads must be positive and the shutoff head must exceed the design head. When a table drives the pump those heads are inactive. Open **Hydraulic properties** to review the table.

### Regression check

From `web/`, build the web app and run `node --test tests/run-editor-integrity.test.mjs`. The browser tests use variants of the public industrial station. In one test E11 starts with a linear throttle, Kv 119.9 and 33.06% opening. Renaming the valve keeps the minimum pressure near −851 Pa and the design verdict at FAIL. Explicitly entering 33.1% changes the minimum to about +2,689 Pa and the verdict to PASS. This synthetic example checks which stored inputs changed. It provides no evidence of actual valve performance.

## Keep the local liquid when changing a run

**Remove point** keeps both pipes if the local temperature, absolute
pressure or roughness differs. The message names the runs and shows the
conflicting fluid settings. An inherited setting may follow a future
operating condition, so it stays distinct from an explicit value even when
the two readings currently match. Compare **Hydraulic properties** on both
sides before changing either one. A refused edit leaves the current results
and the undo history intact.

**Split run** retains the hydraulic state on each piece. An inserted valve
or pump uses those same local temperature and pressure settings. A single
45° or 90° elbow loss on a pipe with a bend stays with the bend at the far
end. The new valve has its own fitting. Other lumped losses stay on the
first piece. Check the actual fitting locations before splitting a bent
run with several fittings. A join that would reverse a pipe with hydraulic
fittings is held for review.

The [join test](../web/tests/pipe-join-liquid-ui.test.mjs) places a free
point between two lengths of the public cooling water example. It checks
separate temperature and pressure differences, inherited settings, matching
settings and undo. The [split test](../web/tests/split-hydraulics-ui.test.mjs)
checks the saved and solved values at 73.25 °C and 675432 Pa absolute on
both sides of a new valve and on the valve itself.

## Paste decimal commas

In either the pipe worksheet or the node and support worksheet, choose **Paste decimals** to match your spreadsheet. Each opening starts with **Point · 1.25**. Choose **Comma · 1,25** before pasting numbers such as the following three tab-separated cells into N12 Support in the two-pump example.

```text
Guide	6,5	0,22
```

Review the 6.5 mm gap and 0.22 friction coefficient before applying. The choice affects incoming numeric cells only. Type individual values using a decimal point. A recovered draft also uses points. Tags, materials, schedule labels, support types and existing entries keep their original text.

Never include thousands separators. In comma mode `1,234` means 1.234. A mismatched decimal separator in a numeric cell rejects the entire block and identifies its row and column, counted from the top left of the pasted text. Earlier edits and their undo history are preserved. Normal worksheet validation still applies before the model can change.
