# Pipe stress workspace

Open **Pipe stress** beside **Model**, or use **Ctrl/Cmd+K**, type
`CAESAR` and choose **Pipe stress**. The drawing and element table open
together. Input, load cases and output commands stay in place as you
change tables. **Model**, **Analysis**, **Results** and **Deliverables**
return to the standard workspaces.

## Review steps

Choose **Pipe stress → Review steps** or press **Ctrl/Cmd+K** and search
for `Review steps`. The panel shows the current model, the design status or
the calculation state, and four groups of commands.

1. Start a new line or open a model and inspect its import assumptions.
2. Review elements, nodes, restraints and conditions in global coordinates.
3. Check the inputs, solve, read Issues and inspect the list of load cases.
4. Pick a combination and open Stresses, Displacements or Reactions.
   The selection stays local to the panel until you open an output.
   Unavailable results are explained. Close with Escape to keep the
   previous case.

On the [public rack](examples/rack-restraints.json) compare the installed
and held SUS cases at the corner hanger N3. In the metric reaction table
the displayed FZ values are 0.80 and 0.97 kN on the pipe. Read the case
description before transferring a value. The expansion range has no
reaction table. A geometry-only import has no solved outputs here.
A saved preview identifies itself and cannot run a live calculation.

## Start with an element list

Choose **New** to [enter a chain with the keyboard](DRAW_PIPE.md#enter-elements-by-keyboard)
or [paste three columns of signed offsets](DRAW_PIPE.md#paste-a-route-from-a-spreadsheet).
Check the source vertical axis and units, the proposed final coordinates
and any manual rest changes before creating the line.

## First pass on Pump-to-Vessel

1. Choose **Examples → Pump-to-Vessel**. For a file, use **Open** and
   **Import review** instead. Compare sections, restraints and warnings
   with your source before proceeding. Model identifiers can change
   during import, particularly at bend stations.
2. In **Elements**, read E1 from N1 to N2. Its ΔZ is −3 m. Global Z is
   up. Offsets are signed endpoint differences. Changing an offset can
   move downstream nodes. **Add pipe** appends from a node. **Nodes**
   edits absolute XYZ positions and shows loads. Use **Pipe properties**
   for bulk size, schedule and material changes.
3. In **Restraints**, inspect gaps, friction and spring rates. The
   **Node & support worksheet** provides a preview before applying
   a batch. Both worksheets can also [edit a validated import](#edit-a-validated-import)
   before the first successful solve.
4. In **Conditions**, check temperature, gauge pressure and cycles.
   **Check** reviews inputs. **Solve** (F5) calculates the current model.
   Review **Issues**, including assumptions and any unavailable results.
5. In **Load cases**, select a combination. The L numbers here belong
   to this model and can change when conditions change. Match the
   combination and support state before comparing to another program.
   Use **Stresses**, **Displacements** or **Reactions** for the selected
   case. The reaction report gives the load on the pipe in global axes.
   Use the column units and read the operating reaction note.

The example intentionally shows an overall failure. A lower sustained
ratio in one case leaves the envelope and pump findings in force. The
workspace uses the existing calculations and checks. It provides no
commercial validation or automatic mapping of source load cases.

## First frame after resizing

Changing from a full drawing to the element grid resizes the 3D canvas.
The viewer now repaints that canvas in the resize callback. Resetting
its backing store after the animation callback previously left only
HTML labels and the page background until the next frame.

Run `node --test tests/viewport-resize.test.mjs` after building in
`web/`. On Pump-to-Vessel the browser samples the actual WebGL layer
in a second resize observer before paint. Check both light geometry and
dark background in Plant, or dark geometry and a pale background in
Paper. The seven transitions cover entering Pipe stress, changing the
dock twice, toggling Properties twice, resizing the window and returning
to Model.

The UI theme and the drawing finish are separate. Use **Display → Paper**
for a white drawing. With the public model in Chromium (SwiftShader),
the light UI, dark UI and light UI with Paper each lost seven first
frames before the resize fix. All 21 transitions kept visible content
after the fix with the same WASM build. The regression also exercises
a light UI at 1.25× and a dark UI with Paper at 2×, including the actual
pixel dimensions of the WebGL canvas. This checks first paint only.
Frame rate, other browsers and physical graphics drivers need separate
measurements.

## Find an element from the drawing or input table

From the drawing or input table, press **Ctrl/Cmd+F**. In a case
report, **Ctrl/Cmd+Shift+F** always opens the model explorer.
The explorer selects the search text. On the public [XML input](examples/commercial-review/DEMO_INPUT.XML)
try the following lookups.

| Enter | Result |
| --- | --- |
| `20>30` or `N20 → N30` | E2 from N20 to N30 with ΔX +1.500 m |
| `30>20` | No direct element in that direction |
| `30-20` | E2 with the stored direction unchanged |
| `N20` | Node 20, its supports and incident elements |
| `E2` | Just element 2 |
| `"20-30"` | Text search for a tag containing 20-30 |

Use **↑** and **↓** to browse exact matches and **Enter** to select.
For several parallel elements, Enter in the search field first focuses a
choice. The active line filter still restricts the matches and **Isolate**
uses the same filtered elements. **Esc** clears the search and keeps the
line filter. Double-click a result to zoom.

Use the model's current IDs. A source record may have become multiple
elements or been absorbed into a bend. The search does not trace a chain
or interpret an element ID as a source row number. The XML above exercises
the interface with synthetic input only.

## Open a result from its combination

In **Load cases**, select the L number to change the active combination
or choose **Stress**, **Displacements** or **Reactions** in the same row.
Use Tab and Enter to open a result with the keyboard. The stress action
opens the complete case table and clears any previous band or row filter.
The other actions open the report for just that case, even after viewing
all cases. **Load cases** returns to the selected combination.

Check the public [thermal rack](examples/rack-restraints.json) in SI.
At N3 (Corner hanger), read FZ in **Reactions**. The sign is the support
acting on the pipe, global Z up. The operating case L1 gives +0.76 kN.
The installed sustained case L2 gives +0.80 kN and L3, sustained with
the operating support state held, gives +0.97 kN. L3 refers to L2 for
the stress check. It has its own force and displacement results.
For L4 (EXP) the displacement range is available and there is no reaction
table. A missing quantity is never a zero result.

## Locate a support from a reaction

In the docked **Reactions** report, click the underlined support or tab
to it and press **Enter**. In **All cases**, the row selects its own
combination. The report keeps its case filter and the keyboard stays on
that support in that case. **Table** switches to **Split** to show the
model. The origin and pipe size for **Add pipe** stay unchanged.

Try N3 in L2 and L3 on the [thermal rack](examples/rack-restraints.json).
The highlighted row gives the signed components on the pipe. The 3D
selection card gives the resultant force magnitude |F| in the display
units, labeled with the active case. In L4 (EXP) there is no reaction
for this example, so the card omits |F|. Check the case warnings before
using the values.

Locating a support returns to the undeformed case view and ends playback
and isolation. It enables support symbols, clears a section box if it
excludes the point, and reveals incident runs if all were hidden. The
CSV, printout and detached report keep plain node names.

## Compare one element across cases

1. In **Pipe stress → Stresses**, select a run and open **Compare element…**.
   The same button is available in **Reports → Element stresses**. Search
   by tag, element ID (`E3`), incident node (`N3`), directed ends (`3>4`)
   or either orientation (`4-3`). If several elements match, choose one.
   The IDs refer to the open model.
2. Read the code stress, allowable and ratio together. Each combination keeps
   its own basis, verification notes and units. A dash can mean that a check
   is missing, belongs on a combined case or does not apply. The row explains
   why. Check the review notes before using any value.
3. Click **Highest case ratio** to focus the corresponding row. Repeating
   the click steps through exact ties. Press **Enter** on the case or click
   its name to locate the element in the drawing and the report. **All
   cases** stays open. A pinned single case follows the chosen combination.
   **Esc** cancels the comparison without changing the selection.
4. **Download CSV** saves the current element with all cases, including rows
   with no reading. It includes the displayed precision, element envelope
   and design status. A linked saved preview is labeled. Changing units or
   loading new results closes the comparison.

### Which ratio controls

On the [public elbow with two seats](examples/pressure-rests.json), compare
**E3** from N3 to N4. The highest reported case ratio is **6.7%** on L10
(SUS, held state). The static envelope is **6.8%** in expansion from
COLD_HIGH to HOT_LIFT. It uses 34,780 equivalent cycles and an allowable of
206.4 MPa. The overall design still calls for review. In the
[restrained elbow](examples/pressure-elbow.json), E1 has four equal
sustained ratios on L5–L8. The comparison finds ties before rounding.

An individual ratio describes one check. The base design can have a stricter
design limit, a different critical element or other constraints. Additional
occasional and hydrostatic checks carry their own review. The comparison
does not certify the model or establish parity with a commercial solver.

## Compare one support across cases

1. Open **Pipe stress → Reactions → Compare support…**. The currently
   selected support is suggested. Choose another in the list to inspect
   it without moving the model. The comparison includes every load case
   even when the underlying report shows one.
2. Read FX, FY, FZ and MX, MY, MZ together. They act **on the pipe** in
   global axes with Z up. Units follow the report. The narrow layout
   shows forces above moments for each case.
3. Select an underlined case to locate that exact support and combination
   in the drawing and report. **All cases** stays open. A single-case report
   switches to the chosen combination. **Esc** leaves the selection alone.
4. **Download CSV** in the comparison saves just that support with its
   case labels, combinations, units, notes and displayed precision.
   Use the support load sheet for a structural transfer.

On the [thermal rack](examples/rack-restraints.json), the N1 anchor
changes sign between the installed and held sustained solutions.

| N1 | FZ (kN) | MX (kN·m) | MY (kN·m) |
| --- | ---: | ---: | ---: |
| L2 SUS, installed | +0.05 | −0.06 | +0.20 |
| L3 SUS, held | −0.77 | +2.09 | +0.88 |

At N3 the corresponding forces are +0.80 and +0.97 kN. The two states
share installed values where the solver reports no change. Read each
row as a simultaneous set. OPE follows the reported §319.5.1 adjustment.
Occasional loading alone and its combination with sustained loading use
separate rows. Review all warnings before using readings.

A dash marks an unavailable value. In particular, L4 EXP on the rack
has no reaction result. Ambiguous cases, duplicate support records and
incomplete vectors have no location link. A saved preview is labeled
in the comparison and CSV. Unlinked previews cannot open the comparison.

## Locate a displacement or element stress

Open **Pipe stress → Displacements** or choose **Results → Reports →
Element stresses**. Click the underlined node or element, or focus it
with Tab and press Enter. In **All cases**, each row opens its own case.
The selected row stays highlighted and the report stays open.

### Compare displacements at one point

Open **Pipe stress → Displacements → Compare point…**. Use a node ID
or tag. At a bend, choose **Near**, **Mid** or **Far**, or type `N2 mid`.
The corner number alone leaves the choice open. Press Enter in the
search box to focus the active case when available, then select a case
to locate that exact station. Esc leaves the drawing unchanged.

Each row shows simultaneous translations and rotations in the global
axes, Z up. Positions are in m or ft, translations in mm or in, and
rotations in degrees. For movement between operating cases, read the
signed difference in **Motion**. For example, L3−L1 subtracts the L1
position from L3. The stress combination can differ. Use **Download CSV**
to keep all cases for that station, including unavailable results and
review notes. Conflicting station coordinates block comparison.

In the [thermal rack](examples/rack-restraints.json), compare N3 and
read DZ. Installed sustained L2 gives −1.27 mm and sustained with the
operating support state held L3 gives −3.39 mm. Both use the same
location (15, −4, 2) m.

### Three stations at a bend

On the [pressure elbow](examples/pressure-elbow.json), select the L14
expansion range (displacement L3−L1) and try the three N2 rows. The
circle and case label identify the undeformed location on the pipe.
The properties card shows the signed movement there. **Vertex X, Y, Z**
is the theoretical intersection used by the input editor.

| Row | X, Y at the station (m) | DX, DY (mm) |
| --- | --- | --- |
| bend near | 2.771, 0.000 | +1.99, +0.77 |
| bend mid | 2.933, 0.067 | +2.06, +0.92 |
| bend far | 3.000, 0.229 | +1.96, +1.10 |

The input vertex is at (3, 0, 0) m. Positions use the engine's station
coordinates. The displacement colours summarize each run, so consult
the row or the card for the individual components. The interactive
badge clears on changing case or selection. PNG export uses the normal
drawing labels. CSV, print and the detached report keep the full rows
without interactive controls.

### Check the selected stress

On the [thermal rack](examples/rack-restraints.json), locate E1 from L2
and then from L4. **Ratio (case)** reads 19.2% and 23.7%, respectively.
Selecting the row switches from envelope to case colouring and clears
the utilization filter. **Envelope SL / SE** remains a separate reading.

The links require results associated with the model. Unlinked previews
and duplicate case or location keys retain the report without navigation
from ambiguous entries. Review the warnings even when a location is
available.

## Find a row in a case report

Open **Results → Reports**. Choose **Element stresses**, **Restraint
summary** or **Displacements**. Select **All cases** to compare readings
across the model's combinations, or pin a single case to limit the search.

Choose **Find row** or press **Ctrl/Cmd+F**. Type a reference. **Enter**
locates the first match in the model. Press it again to advance.
**Shift+Enter** reverses direction. Both wrap at the ends. **Esc** closes
the search and focuses the located row. The label above the rows gives
the position among the matches, load case and exact model ID.

| Public example | Report | Search | Reading to check |
| --- | --- | --- | --- |
| [Rack](examples/rack-restraints.json) | Restraint summary | `L2 N3`, then `L3 N3` | Installed and held FZ are +0.80 and +0.97 kN |
| Rack | Element stresses | `L4 1>2` or `L4 Inlet` | E1 in the expansion case at 23.7% |
| [Elbow](examples/pressure-elbow.json) | Displacements | `L14 N2` | Near, mid and far readings in that order |
| Elbow | Displacements | `L14 N2 mid` | DX +2.06 mm and DY +0.92 mm |

A bare number identifies an element in the stress table and a node
in the other two. Use `N2` in the stress table for elements incident
on that node. `1>2` follows the input direction and `2-1` finds either
direction. Quote text such as `"20-30"` to look for it in a name.
Use current model numbers and recheck the L labels after a case edit.

Only linked rows with a unique location in the displayed report are
searchable. A missing match can mean the case is outside the report
or has no reading. Check the case headings and warnings. Search leaves
all rows, notes, print and CSV in place. Use **Ctrl/Cmd+Shift+F** to
search the model independently.

## Type consecutive coordinates

In **Elements** enter a signed ΔX, ΔY or ΔZ in metres. In **Nodes**
enter an absolute coordinate instead. **Enter** confirms the edit and
selects the same column in the next row. Both decimal commas and points
are accepted. For example, type `0,25`, Enter, then `0,5`, Enter.
The second cell keeps the prefix even if you pause after the comma.
**Esc** during typing restores the current cell. Finish the value with
Enter or Tab before using the keyboard shortcuts to solve or save.

When the next edit starts during the preceding calculation, the workbench
waits for the new value. On large lines the calculation notice leaves the
active grid available. **Esc** during calculation stops the worker and
keeps confirmed inputs available as a draft. Use **Solve** to recalculate
before reviewing results. Changes that reach a single completed solve
share one undo entry. The last saved calculation stays intact until then.

## Edit a validated import

With the live engine, an imported CII, CAESAR XML, PCF or stress project
can open as **Geometry only**. The importer has accepted the inputs.
Coupled results are still unavailable. Check **Import review** for
assumptions and omissions before editing.

1. Choose **Restraints → Node & support worksheet** or
   **Elements → Pipe properties**. Review the banner and preview.
   Directional restraints and recorded sections keep their existing
   protections. If every pipe is locked, use **Line schedule** to
   inspect it. Its CSV marks the history label **Geometry only**.
2. Choose **Check & apply**. The engine checks a copy and attempts
   a calculation. If the input checks succeed but the calculation
   still fails, the model stays in **Geometry only** with the reason
   visible. Saved files omit the evaluation and coupled results stay
   unavailable. **Stop calculation** returns to the draft.
3. Review the new revision. **Undo** restores the original input-only
   state even after a successful calculation. **Redo** checks the edited
   revision again. If offered a recovered node worksheet after reload,
   choose **Review draft** to inspect the edits before applying them.

For a reproducible example open [Transfer header](examples/transfer-header.pcf).
Change only the tag of E1 and check that the model remains input-only.
The [browser tests](../web/tests/geometry-worksheets-ui.test.mjs) also use
a temporary anchor at N10 to exercise the transition to coupled results.
Determine support types from the installation before using a real model.

Correct or undo rejected inline edits first. Only a recorded input revision
that still matches the current model can use this path. A previously solved
model keeps the usual **Apply & solve** behavior. A rejected calculation
there leaves the draft open and the previously solved model intact.

## Edit an endpoint from an element

Open **Pipe stress → Elements** and click an underlined node under
**From** or **To**. With the run identifier focused, use **←** for
From and **→** for To. Tab still moves straight from the run to ΔX.
Finish an active coordinate edit and let its calculation finish first.

The node worksheet opens at the support type with the node ID as its
filter. The two buttons at the top switch ends without discarding the
draft. **Shared with** identifies other elements connected to that node.
A support or position edit affects the node used by all those elements.
Positions here are absolute global XYZ in metres. Clear the filter to
include other nodes. Review all changes, including filtered rows, before
applying. On reopening a pending draft, review it first across all rows.

Try [Cooling water](examples/cooling-water-p101.json). In E3 choose
**To N4**, change Rest to Guide and enter a 6.5 mm gap. Switch to
**From N3** and edit its tag. Both changes appear in the preview.
After applying, open **From N4** on E4 and check the same guide.
One model **Undo** reverses both edits. The example exercises the
editor and does not establish the suitability of the guide.

Applying or cancelling returns focus to the endpoint that opened the
worksheet. Inspecting either end leaves the next drawing start point
alone. Linked, preset and directional restraints retain their type
locks. Ctrl/Cmd+click and group picking still select runs.

## Read signed offsets

On E3 in [Cooling water](examples/cooling-water-p101.json), X runs from
0.6 to 1.1 m. The **ΔX** cell reads 0.500 m. Hover over it to see the
unrounded subtraction, 0.5000000000000001 m.

The element grid uses the three-decimal label only for an exact value
or when that label recreates one endpoint from the other in floating-point
arithmetic and retyping it would leave the geometry unchanged under the
existing edit check. A nonzero offset never becomes zero. A real change
to 0.50025 m still shows the extra precision. Absolute point inputs and
project files keep their original precision.

## Resume a line after Undo

Choose **Add pipe** and select the starting node. After an extension,
**From node** follows the newly added end. Undoing that extension in
the same session returns to its origin and keeps the chosen DN and
schedule. Redo follows the restored end. A different starting node
you selected stays selected when it still exists.

The starting point is a local editing choice. Choose it again after
reloading a project or switching models. If a starting point disappears
and there is no recorded extension to follow, the field stays empty
until you choose a valid node.

In [Pressure tee](examples/pressure-tee.json) extend from N4 with
ΔX = 0, ΔY = 2 and ΔZ = 0 m, DN100 and Schedule 80. Undo and retry the
same leg. E4 should run from N4 to N5 at (1, 3, 0) m. The existing
extension rule moves the outlet demand of 0.001 m³/s from N4 to N5.
Review the outlet and the support arrangement after changing a line.

## Preview an extension

In **Add pipe**, choose **From node**. Fill all three signed offsets
in metres. A decimal point or comma works. Use 0 on unchanged axes.
The minimum length is 0.05 m. A direction button uses the current
length, including fractions of a millimetre.

Try N4 of [Pressure tee](examples/pressure-tee.json) with ΔX = −0.75,
ΔY = 1 and ΔZ = 0. E4 will be 1.25 m long and end at N5, global XYZ
(0.25, 2, 0) m. The preview identifies E3 as the source of the material,
roughness and insulation settings. Confirm the DN, schedule and end
support in the controls. The 3.6 m³/h demand will move to N5. At a
branch, check the displayed source carefully. A new leg gets the
existing default minor loss K of 0.3.

For a turn at a free outlet the preview identifies any proposed
long-radius elbow on the incoming element. A short leg can leave
the corner sharp. Use **Append pipe & solve** to apply the inputs,
then review the actual geometry, restraints and calculation warnings.
Previewing an extension alone leaves the model and results unchanged.

## Enter consecutive elements

If **From node** is empty and you have selected an element, **Add pipe**
starts at its **To** end. An already chosen starting point takes
precedence. Check **From node** before entering the offsets. A new
project resets the form, including the name, offsets, end support and
elbow option.

Press **Enter** in an offset to append. The next ΔX is selected and all
three offsets start at zero. Type the next vector using **Tab** between
axes. To repeat a length and direction, choose **Reuse Δ**, review the
proposed endpoint and press **Enter** again. Holding Enter adds one
element. DN, schedule and end support stay selected.

While a large calculation runs you can type the next offsets. Confirm
them once that calculation finishes. **Esc** stops the calculation and
leaves the previous extension unsolved. Solve it or undo it before
appending another element.

Immediately after an append, **Ctrl/Cmd+Z** from the untouched ΔX
restores the previous origin and inputs for a retry. Once you type,
the same shortcut edits the text. Use the model Undo button for a
revision. If Undo removes the starting node of an edited draft,
choose another node explicitly. Redo keeps a manually edited start.

## Review saved element readings

When a saved calculation lacks a code stress or an allowable, the element
report leaves that value blank (—). A missing SUS or EXP ratio withholds
that reading. An unidentified row cannot be attached to an element by its
position in the file. A missing or ambiguous condition cannot supply a
substitute case. Recalculate before using incomplete results.

A recorded ratio above 100% or a recorded stress above its positive allowable
still fails the design even if another reading is incomplete. A saved preview
can only show the evidence available in the file. Live import recalculates
the model.
