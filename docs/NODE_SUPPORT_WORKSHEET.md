# Edit nodes and supports in a worksheet

Open **Supports → Node & support worksheet** on a solved model. Every existing node appears in network order, including free points. The first column holds the permanent node ID. Filter by the original tag, support type or an exact ID such as **N12**. Changing the filter clears the selection and keeps all draft edits.

## Try it on the public pump example

Filter by **RACK** and select **N12 Support**. Copy these two tab-separated rows. The two tabs after `Rest` leave its gap blank.

```text
Guide	6.5	0.22
Rest		0.2
```

Check **Draft preview**. N12 remains a guide with a 6.5 mm gap and friction 0.22. N13 changes from a free point to a rest with friction 0.2. A negative friction in either row blocks both edits. Review the support location and resulting loads before using any revised layout.

## Paste, fill and review

- Select the first destination cell and paste a rectangle without headers or IDs. Pasting into a multi-cell selection requires an exact size match. Use decimal points without suffixes or grouping separators. Ragged, quoted and oversized blocks leave the draft unchanged.
- Move with Tab, Shift+Tab, Enter, Shift+Enter or the arrows. Shift+click or Shift+arrows extends the selection. **Fill range** copies its top row down. **Fill column down** copies a single cell through the last filtered node, including later pages. Each page holds up to 60 nodes.
- Use **Draft preview** to review every edited row, including changes to support parameters caused by a type change. Errors appear first. Click a preview row to reveal the node and jump to the first error or change.
- **Undo edit** (Ctrl/Cmd+Z) reverses one paste, fill or cell editing session, up to 40 draft steps. **Redo edit** (Ctrl/Cmd+Shift+Z or Ctrl+Y) reapplies the step. A new edit discards later steps. The filter keeps its own text undo. **Cancel** or Escape discards the draft.
- **Apply & solve** checks the complete draft, including lengths of connected runs after all moves. The workbench solves a separate copy. A failed solve leaves the worksheet open with the error and preserves the original model. A successful solve creates one **History** entry. **Undo** and **Redo** act on the whole batch.

### Verify a paste with a filter

In the default public model filter by **RACK**. Enter 65 in **N12 Gap · mm**, then paste two temporary tags on separate lines starting at **N12 Tag**. With a cell focused, press Ctrl/Cmd+Z. Both original tags should reappear and the preview should still show the 65 mm gap. After **Apply & solve**, a saved project has `clearance_m` of 0.065 on N12. Workbench Undo restores the whole original model. A second regression pastes 66 tags across two pages and checks every node after undoing the block.

### Correct a locked support in a pasted range

The type column can be read-only when the support carries additional
data such as a cold load or custom stop stiffness. An incompatible paste
or fill shows the attempted type and blocks the batch. Correct the type
in the source and paste the range again, or use **Undo edit**. A change
to the locked type alone leaves the draft gap, friction and spring rate
intact. A column you pasted explicitly, even a blank, is still a draft
edit and has to pass validation.

Try [rack-restraints](examples/rack-restraints.json). N3 starts with
80 kN/m and a cold load of 0.7 kN. Enter 92 kN/m. At **N2 Support**
paste two lines, `Guide` and `Free`. Check the error on N3. Starting
again at N2, paste `Guide` and `Spring`. Preview should show the N2
type and the N3 change from 80 to 92 kN/m. With no prior rate edit,
only N2 should change. Use **Apply & solve** to record both rows as a
single revision. After reloading, project **Undo** and **Redo** should
recover both versions. Closing the worksheet discards unapplied edits.

## Stop and retry

**Apply & solve** evaluates a copy in a separate worker. The window shows the elapsed time. **Stop calculation** or Escape terminates that attempt and returns to the draft with the filter and edit history intact. A rejected solve also leaves the original model unchanged. Correct the draft and try again. Once a solve succeeds, review the results and warnings. The entire batch is one workbench **Undo**.

## Fields and limits

Use the units in the headings regardless of the drawing display.

| Field | Input |
| --- | --- |
| Tag | Text on one line. An empty value clears the tag. |
| X, Y, Z | Absolute global coordinates in metres, Z positive upwards. |
| Support | Free, Anchor, Rest, Guide, Line stop or Spring. Use Free to remove an ordinary restraint. |
| Gap | Nonnegative clearance in mm for Guide and Line stop. |
| Friction μ | Nonnegative coefficient for Rest, Guide and Line stop. |
| Spring | Positive spring rate in kN/m. |

Leave inapplicable parameters blank. Changing only the support type keeps compatible parameters, clears those that no longer apply and supplies missing defaults. A new guide gap defaults to 3 mm, a line stop gap to 0 mm, friction to 0.3 and a spring rate to 100 kN/m. Explicit pasted values override defaults. An explicit blank in a required field needs correction.

The worksheet leaves hydraulics, applied loads, imposed movements, case data and other model fields unchanged. It locks type changes on flexible supports, preset springs, custom axial stops, combined guide stops, linked or directional restraints, snubbers and nodes with specified movements. Select a locked type to see why. A preset spring still allows a rate change while keeping its cold load. The Spring column does not edit axial stop stiffness.

## Editing one point

**Line → Points** and **Properties** edit the same node. Moving or renaming a selected point in the table updates its inspector immediately. Changing one field in the inspector leaves the other coordinates, load components, movements, snubbers and support parameters alone. A point with invalid geometry remains unsolved through a label change. Correct the coordinate or undo the edit before exporting results.

The individual editors preserve compatible values when changing a support. A spring rate in kN/m never becomes a friction coefficient. Preset springs keep their cold load, including when editing a rate below 1 kN/m. The support type locks above also apply to the individual editors, with the existing exception for a custom axial stop. Explicitly replacing that stop removes its dedicated rate. The worksheet continues to block this conversion.

Keep an explicit zero when you intend to remove an offset. A blank, malformed or underflowed run offset leaves the previous geometry intact. A merge or terminal deletion stops when it would discard a load, movement or another point reference. Removing an operating condition also clears its case data so a later condition with the same ID starts clean. Undo restores the original condition and case together.

To reproduce the regression check, open the public rack-restraints example. Select N3 in Points, change X from 15 to 35 m and then change its tag in Properties. The evaluation must still show the failing design with a maximum stress ratio of about 1.576 and an operating vertical reaction of about 8.542 kN. The position, ratio and all reactions must survive the rename. A separate check moves N3 to 12.5 m, coincident with N2. A tag change must leave the solve rejected and the reports unavailable.

## Translating a declared pump

If a pump has a declared centre, shaft or vertical installation, edit **both flange nodes by the same displacement** in the worksheet. The draft checks the whole network, including filtered rows. It shows the original and proposed centre on the suction row. The translation keeps the shaft direction and any eccentricity. The worksheet rejects an unequal shift and keeps the draft for correction. The individual point grid and inspector restore the original coordinate when only one face would move.

**Line → Runs** also moves the pump centre when changing an upstream length translates both faces. Changing only the downstream pipe leaves the centre in place. A change that would stretch the pump is rejected before any coordinates are written. Use **Move equipment** to plan new connections. These checks preserve the recorded geometry. They do not verify nozzle alignment or actual equipment clearances.

In the public cooling-water example, increasing E7 ΔX from 1.05 to 1.65 m moves the centre from X = 4.5 to 5.1 m. The same translation in the worksheet sets N19 to X = 4.65 m and N20 to X = 5.55 m. **Undo** restores both faces and the centre. See the [position tests](../web/tests/pump-position.test.mjs) and [Chromium regressions](../web/tests/pump-offset-ui.test.mjs).

## Verification

After building the web app, run from `web/`.

```sh
node --test tests/worksheet-solve.test.mjs tests/node-sheet.test.mjs tests/node-sheet-ui.test.mjs tests/node-editor-integrity.test.mjs tests/pipe-block.test.mjs tests/pipe-block-ui.test.mjs tests/pipe-sheet-ui.test.mjs
```

Set `NODE_SHEET_SHOTS` to a directory to capture the public example with valid and invalid drafts.

## Protect imported bend stations

Changing a chord endpoint can change the physical bend angle while leaving the imported flexibility angle and virtual corner unchanged. The worksheet now locks coordinates at either end of each imported arc piece, including internal stations. A section arc, chord list or explicit CII station is enough to protect a point. A paste that moves one of these points marks the affected cells and blocks the full batch. Undo the paste or restore the original coordinates. You can still edit a tag or a permitted support property.

The Points grid, point inspector and downstream axis edits also reject such moves before changing the model. This includes moving both ends together. Revise the geometry in the originating model and reimport it if a bend must move.

Run `cd web && npm run build && node --test tests/imported-bend-editor.test.mjs`. The synthetic four-point case shortens a 90° bend of radius 381 mm at N3. The test checks both cells, undo, a tag change, project save and reopen. These editor checks do not certify the geometry of a file modified outside the application.

### Keep the direction of a bend approach

At an imported arc end, the other point of a connected straight pipe
may slide along the existing line. Shorten or extend it without crossing
the fixed tangent point. For an oblique line, paste all three coordinates
together. A shared point has to preserve the direction of each approach.
The worksheet checks the full draft even across filters. **Move** uses
the same check for its preview and when applying an edit. The Points
grid, inspector and downstream coordinate edits reject the move before
committing any point or pump centre.

On the four-point example, N3 is fixed at (1.381, 0.381, 0) m. Changing
N4 from (1.381, 1.381, 0) to (1.3815, 1.381, 0) would introduce a kink.
Moving it to (1.381, 1.6, 0) is allowed. After CII export and reimport,
the 381 mm radius and right angle are preserved. The simple example
uses a virtual corner. With a physical support at 45°, the neutral file
retains the station and its support.

This guard preserves the directions present at import. It does not
certify that the original geometry was tangent. At an arc end with
several pipes it conservatively preserves each of their directions.
A branch on an intermediate chord station is outside this restriction.
A replacement bend requires revised geometry from the source model.

### Remove a split point next to an imported bend

**Remove point** checks both approaches before joining two straight
pieces. If joining would rotate the segment at the imported bend, the
message names the point, segment and station. Keep the point or align the
pieces before trying again. A rejected removal leaves the saved model
and undo history unchanged.

The [browser regression](../web/tests/imported-bend-editor.test.mjs)
splits E3 half a metre from N3 and moves N4 sideways by 0.5 mm. The
split point N6 must stay in place. The downloaded CII reopens in Piping
with the 45° station and its rest. Undoing the movement restores alignment,
so N6 can then be removed. Reopening in CAESAR II remains a separate check.

### Edit both faces of an imported reducer

The CII importer represents one reducer with two analysis runs meeting at
a generated midpoint. Keep that point free of supports, snubbers, loads
and new branches. Use a face for attachments. The worksheet checks all
three final positions together, including hidden rows. To move the reducer
0.5 mm in Y, add 0.0005 m to the Y coordinate of both faces and the
midpoint in one draft. The midpoint must stay within 0.002 mm of the
average face position in three dimensions.

The point inspector and Move check individual position edits as well.
Splitting a half or removing a face can lose the original component.
The [synthetic example](../web/tests/imported-reducer.test.mjs) checks
the downloaded CII by reopening it in Stabileo Piping. It covers an
intact imported reducer. Review export warnings for previously modified
layouts. A licensed CAESAR II round trip remains separate.

### Keep connected restraint points together

A rigid connecting-node restraint (CNODE) can couple displacement on
one axis. The local CII reader checks the **three-dimensional separation**
of the points even for that single axis. A gap greater than 0.1 mm can
turn the link into a restraint to ground on reopen. Static convergence
alone does not establish that the link will survive.

The worksheet, inspector, axis shifts and Move check edits to linked
points that start within this distance. For a translation, include both
ends and all linked neighbours in the same draft. An existing offset
above the limit can still be repaired. Export keeps the CNODE record
and warns about the risk with the two node numbers and the separation.
The writer reopens the generated text once for links inside the limit
and checks the linked node numbers and restrained axes. This catches
a gap that crosses the limit after rounding and summing the written
element lengths. The warning leaves the exported coordinates intact.
This check uses the Stabileo reader. Verify the restraint in the
receiving application as well.

The [regression](../web/tests/cii-node-links.test.mjs) uses a synthetic
line that returns to the same position at N2 and N6. Only X is linked.
It exercises a displacement in Y and checks the actual restraint
after download and reimport in Stabileo Piping.

## Correct a type without filling missing values

When a pasted block or a manual edit leaves a gap, friction or rate cell
empty, the worksheet remembers the blank for that node. Retyping the
support, filtering the view or filling the type column from another row
leaves the required field in error until it has a value. Undo and redo
restore the blanks along with the text. A type-only change on untouched
parameters still previews the standard defaults. An explicit zero is a
value and can be used for gap or friction.

Try the [rack example](examples/rack-restraints.json) in the node sheet.
Paste three cells in N2 starting at Support, with “Lin stop” followed by
two empty cells. Correct the spelling to “Line stop”. Both the gap in mm
and friction remain required. Enter 1.5 and 0, review the change from
1 mm, apply and undo. The [browser test](../web/tests/node-sheet-ui.test.mjs)
checks the entire saved network after applying and after undo.

## Extend a selection after undo

Undo or redo from a cell keeps that cell selected. The next Shift+arrow
or Shift+click starts there. A previous rectangular selection collapses
to the focused cell. Check the first and last node in the selection
label before pasting.

In the public pump-to-vessel example, filter for **Rest**. Edit friction
at N3, undo with Ctrl/Cmd+Z, then press Shift+Down. The range should be
N3 through N4. Paste 0.19 and 0.18 on separate lines. The preview should
show those two nodes. After **Apply & solve**, N6 still has 0.3. One
model undo restores both changed values.

## Recover after reloading a tab

While the node sheet is open, edits are saved separately in this tab's
session storage. Reloading a tab restores the last accepted model through
the usual calculation. A notice then offers **Open worksheet**. You can
also open the sheet from Supports. A matching draft has three choices.

* **Review draft** restores the edited rows as one undoable block. This
  includes invalid cells and explicitly empty support parameters. The
  preview checks all rows again, including any outside the visible page.
  Correct the errors before using **Apply & solve**. Stopping or failing a
  solve keeps the edits available.
* **Later** closes the offer and keeps the draft. Escape or the close
  button does the same while the offer is visible.
* **Discard draft** removes the saved edits and opens a fresh sheet.

After you start or resume editing, Cancel, Escape and the close button
discard the draft. A successful solve also clears it. Model undo then
restores the whole previous revision. Closing the tab can remove its
session storage. This recovery feature does not export a project or keep
the individual keystrokes, filters, selection or undo stack across reloads.

The draft is scoped to the history model ID and revision. Recovery checks
the exact solved inputs, the stored data checksum, row IDs and cell
shapes. A new import with the same name cannot inherit these edits.
Draft rows stay in the browser and are absent from project downloads and
the model autosave. Writes are coalesced over 200 ms and flushed when the
document is hidden, on navigation and before a calculation. An abrupt
process exit can lose pending changes. Model-only autosave, a failed
model restore, or unavailable browser storage can prevent recovery. If the
sheet warns that saving failed, finish the edit before reloading.

## Measure corrections in a large draft

From `web/` with the current WASM, run `npm run build` and
`node --test tests/node-sheet-scale.mjs` in an environment with Playwright
Chromium installed. The test opens a synthetic DN150 line with 3,200 runs
and eight rests, waits for the worksheet solver and pastes 3,200 proposed
guides starting at N2. This deliberately large edit exercises the worksheet.
The test never applies those guides to the solver.

On the last page, a blank gap at N3201 must block Apply. Undo once to restore
the gap, then again to drop the paste. Closing and saving must preserve every
original support type. The preview keeps one local check per edited node
and compares the eight input strings on every edit. The worksheet always
checks connections, imported geometry and pump centres across pages. Apply
parses all rows again. An empty draft releases the saved local checks.

Two runs per version on the same machine with Node 26.13.1 and Playwright
Chromium build 1255 gave these observations. The reference is `423e980`
with the same test script.

| Measurement | Reference | Reused row checks |
|---|---:|---:|
| Paste and final page layout, ms | 76.3 / 70.1 | 63.9 / 65.2 |
| Median correction, ms | 4.85 / 5.00 | 2.90 / 3.10 |
| 95th percentile correction, ms | 5.5 / 5.5 | 3.4 / 3.4 |
| JS heap increase with saved draft, MiB | 2.27 / 1.95 | 2.62 / 2.57 |

Each correction sample covers synchronous input handling and layout.
There are six warm-up inputs and 30 samples per run. No measured
correction reached 50 ms. The initial paste still exceeded 50 ms in both
runs. Timings exclude paint, deferred storage and the solve. Heap deltas
use forced collection before paste and after the tab reports the draft
saved. They include the live worksheet and are sensitive to collection timing.
They do not measure peak process memory. These are observations on one
synthetic model. The test has no speed or memory acceptance threshold.
