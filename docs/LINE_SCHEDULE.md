# Line schedule

Use the schedule to check a route against its layout and hand over a run list. Assign line numbers to separate services within one network. The schedule lists geometry and components. It does not certify pressure ratings or report stress results.

1. Build the line with [Sketch legs](PUMP_INSTALLATION.md#sketch-both-alternatives) and insert any pump. Solve it.
2. Open **Runs → Worksheet… → Line schedule**.
3. Read down the route. Each run starts where the previous one ended. A new band marks a branch or a separate route. The route order is independent of the line number.
4. Select a run number to edit its pipe cells. Pumps, valves and recorded sections have no link because the worksheet cannot edit them. If every pipe is locked, the worksheet opens on the schedule.
5. Select the data gap count to show only the affected runs.
6. Choose **Export CSV**.

## Assign line numbers

1. Choose **Select runs** in the schedule. Tick individual rows or use **All matching** to select across pages. Changing the filter or line clears the selection. Alternatively, Ctrl-click or ⌘-click pipes in 3D and choose **Assign line number…** in the group panel.
2. Enter a **Line number** and optionally a **Service** and **Piping class**. Choose **Assign**. You can label valves, pumps and locked imported runs without changing their dimensions.
3. Review the highlighted rows and apply the worksheet. One undo restores the prior assignments and any pipe edits applied with them. **Unassign** removes labels from the selected runs.
4. Select a numbered line to inspect its totals or choose **Isolate line in 3D**. Isolation includes the whole numbered line even when the table shows a narrower search.

Line numbers are case-sensitive. All runs with the same number must share the same service and class. To change either field on an existing line, select all its runs. A number groups the runs you choose, even when they are disconnected. The workbench never infers the line boundary from connectivity.

Use [Pipe classes](PIPING_CLASSES.md) to compare these drawing references with project rules, and [Line sheets](LINE_TAKEOFF.md) to prepare a drawing for one line. Entering a piping class does not select a material, set a wall thickness, check a pressure rating or change the solver inputs used for calculations. Save the workbench project JSON to retain the labels. PCF, CII and standalone Rust solver output omit them.

### Try the cooling water example

Open [P-101](examples/cooling-water-p101.json). Assign E1–E7 to CW-101 for cooling water suction and E19 plus E8–E17 to CW-102 for discharge. Leave E18, the pump, unassigned. The line list reports 7.05 m and 21.55 m of pipe respectively. The total remains 28.60 m. The unassigned row accounts for the pump separately.

## Which export to use

| Need | Export |
|---|---|
| All runs in route order with elevations, wall, bends, supports and missing data | **Export CSV** |
| All runs on the selected numbered line | **Export line CSV** |
| One row per line with run IDs, pipe lengths, support counts, equipment counts and data gaps | **Export line list** |
| Quantities by size and mass | Bill of materials |
| Solver input echo, materials and conditions | **Reports → Input echo** |
| Geometry for another program | PCF or CAESAR II |

## Units and conventions

The preview and file always use SI, whatever the report units. Lengths, coordinates and elevations are in metres. OD, wall, insulation and bend radius are in millimetres.

- **Elevation** is node Z on the pipe centreline. It is not bottom of pipe or top of steel.
- **Length** is the straight distance between two nodes, the same base as the bill of materials. The pipe total includes imported bend chords. It excludes valves, pumps, rigid links and weighted inline spans.
- **Straight** deducts the tangent of each bend at the run ends, R tan(θ/2). It is **not a cut length**. Deduct tees, reducers, flanges and weld gaps separately. A dash means that a bend is unresolved, the tangents overlap or the run is not straight pipe.
- **OD and wall** come from the exact catalogue entry or the recorded section. The wall is nominal, before corrosion allowance and mill tolerance.
- **Component mass** is in kg. A weighted flange or inline span shows the dry mass used in place of pipe metal. The CSV calls this basis `dry replacement`. A valve without a recorded section shows the mass added to the pipe by the static model. A missing or zero valve mass leaves the cell blank and flags the run. A recorded section takes precedence. Its rigid mass, including an explicit zero, is listed separately as `recorded rigid`. The column excludes distributed pipe, insulation and water masses. An angle valve or a three-way valve can span multiple rows, each with its share of the mass.
- **Bend** belongs to the To node of its run. The angle is the change in direction.
- **Against route** marks a run drawn opposite to the listing order. From, To and Rise keep the drawn direction.
- **Hydraulic loss entries** affect pressure drop. They do not show that a fitting is installed. The preview hides an elbow loss beside its bend. The CSV keeps it.

## Data gaps

The schedule leaves an unknown value blank and names it. It reports missing nodes or materials, sizes outside the catalogue, unspecified branch types, size changes without a reducer entry, unresolved or overlapping bends, supports on a bend corner, spring cold loads, valve types and equipment tags.

A count of zero means that these checks found nothing. The schedule does not check pressure class, flange rating, gaskets, bolting, weld maps, spool breaks or support details. Parts placed with the visual catalogue are not listed.

## Drafts and export

The schedule shows the report revision, the current history label and the first 12 characters of the network SHA-256. Hover over the hash to see all 64 characters. An unassigned revision stays blank in the CSV. A history label describes how the current model was reached and can repeat.

The preview includes unapplied worksheet edits and tints their rows. **Draft based on** identifies the last applied model. The draft has no exported identity until applied. Export stays disabled until you apply or undo them. An invalid edit hides the preview and names the run. Export also stops if the model changes behind the dialog. Applying still creates one workbench undo step.

**Export CSV** includes every run in the network. **Export line CSV** includes the entire selected numbered line. Neither export truncates the data to the visible page or text filter. **Export line list** becomes available once at least one line has a number. It includes all numbered lines plus a row with a blank number for any unassigned runs. Supports count once within each group. A shared support can appear in two groups, so count distinct node numbers for the plant total.

Text that a spreadsheet could run as a formula starts with an apostrophe. Numeric cells remain numbers. The file is UTF-8 without a byte order mark. Run-level files include the history label. Each exported row includes the report revision when available, the SHA-256 of the open network and the count of original import warnings for the entire network. The count repeats on every row. Do not sum it. Expand the warning list above the table to read the original assumptions, even when there are zero run data gaps.

To match a schedule to the [import review](INTEROP_2.md), compare **Network SHA-256** with `networkSha256` in **Export all JSON**. The digest covers the current network only. The history label, report revision, warning text and original source file are outside it. Save the project and review JSON alongside the schedule.

## Checks

From `web/`, after `npm run build`:

```sh
node --test tests/line-schedule.test.mjs
node --test tests/line-schedule-ui.test.mjs
```

The first command compares the pipe totals and every tabulated wall with the bill of materials engine. It also covers bend tangents, branches, loops, missing data and CSV quoting. The second sketches a line, installs P-101 and exports its schedule in Chromium. It also checks draft blocking, stale models, undo, redo, project reopen, line isolation and unchanged hydraulic results and peak expansion ratio after labelling. Set `LINE_SHOTS` to an existing directory to save screenshots, the example network and its CSV.
