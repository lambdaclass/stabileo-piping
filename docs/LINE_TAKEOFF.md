# Line sheets and material takeoff

Open the [cooling water review project](examples/cooling-water-review.json) in the workbench. Choose **Deliverables → Line sheets**. The project contains two numbered lines, a pump, a vessel and an exchanger. The project class deliberately flags the discharge pressure. All dimensions and rules in this example are illustrative.

For CAD coordination, [export the selected 3D axes](LINE_DXF.md) at 1:1 in mm. The DXF includes every page of the selection in plant coordinates.

## Trace the discharge

1. Choose **CW-102**. The drawing starts at the P-101 discharge, N20, and ends at N18 on HX-201. Each callout gives a run ID and the node-to-node distance in millimetres. The table gives the terminal elevation in metres, measured on the pipe centreline.
2. Use **Reverse view** to separate runs that overlap in projection. Choose **Save SVG** for the visible sheet. Each page contains up to 14 runs in schedule order. The footer totals cover the selected scope across all its pages.
3. Click N13 in the drawing or enter **N13** in **Split at**. The orange circle marks the chosen boundary. **Spool list** divides the discharge into SP-01 with 6 runs and 11.25 m, and SP-02 with 5 runs and 10.30 m. Both groups meet at N13.
4. Return to **Drawing** and select a spool under **Scope**. Its sheet and tables now cover just those runs. Choose **Full line** to restore the 21.55 m discharge. The spool list always covers the selected line.
5. Open **Materials**, **Fittings** or **Joints** and choose **Export CSV**. Files carry the drawing scope, manual breaks, revision when present, network fingerprint, import warning count and a summary of the [project class check](PIPING_CLASSES.md). Check every finding before using quantities.

The [line schedule](LINE_SCHEDULE.md) holds the line numbers and service names. The [equipment register](PLANT_EQUIPMENT.md) supplies the terminal nozzle IDs and coordinates. Repair unresolved nozzle assignments before exporting.

## Read the dimensions and support loads

Choose a spool and open [Spool detail](SPOOL_DETAIL.md) to see the basis for each review length and any missing inputs. The [dimension lines](LINE_DIMENSIONS.md) show centreline distances in mm. When geometry overlaps, check the footer for omitted dimensions and read the run table or switch views. A dimension across a manual split measures the model geometry before end deductions.

Open **Supports** to calculate a support sheet for each operating condition. The selected line or spool filters the displayed nodes. The calculations use the whole network. Select a node number to leave the sheet and locate that support in 3D.

- **Seat changes** compares sustained (SUS) and operating (OPE) vertical contact, with openings in mm. Lift-off means a seat closed in SUS opens in OPE. A dash means there is no reported vertical seat for that row.
- **Forces and moments** gives the actions of the pipe on the support, in global axes with Z up. Values are in kN and kN·m at the pipe node. SUS and OPE are separate reference totals. Never add them together or count a shared support once per line.
- **Locations** lists node coordinates in metres and adjoining line numbers. **Warnings** retains the solver messages for the whole network.

**Calculation notes** preserves each condition’s solver notes. The forces table, CSV and HTML show raw pipe actions and the unapplied operating reaction factor. The node editor shows the support reaction on the pipe with its operating increment adjusted. For identical inputs, reverse the raw OPE sign, subtract the sustained reaction with operating contacts held, scale that difference by the factor, then add the held reaction back. The installed SUS column can differ from held SUS. The workbench also solves coupled profiles, so the sheet alone cannot reconstruct the editor result.

**Load paths** looks for horizontal beam axes directly below the pipe node, up to 250 mm from the centreline. It uses the placed, visible steel reference and excludes the demo rack. The Stabileo exporter defaults to a separate 5 mm attachment tolerance. At HX-201 all 15 candidate beam axes lie 240 mm below their pipe centres, so none match at the export default. It does not create a connection or change the structural export tolerance. It considers straight beams with supported horizontal profiles, no imposed roll and no custom local axis. It excludes other members. A missing match requires review. An equipment connection and a beam at the same point, or several beam candidates, are marked ambiguous.

The gaps are measured from the top of the beam to the bottom of the largest adjoining bare and insulated pipe envelopes at the node. Negative values indicate overlap. Check actual insulation cutbacks and shoe details separately. Choose a category to filter the table. Exports retain all categories in the selected scope, including the placed geometry fingerprint when available.

**Path totals** groups the selected supports by beam candidate, equipment, unassigned or ambiguous. Each condition has separate SUS and OPE rows. Select a group to see its supports, then select a node to find it in 3D. Down and Up show positive magnitudes so opposing actions stay visible. Signed FZ equals Up minus Down. Moments are summed about the plant origin after adding the lever arm of each force. These are resultants of the selected node actions. A shared support carries its entire load on each line that touches it. Use **All runs** to count each support once.

**Export totals CSV** keeps the unrounded resultants, model fingerprint, scope, geometry basis and solver notes. The **All paths** row already includes every group.

**Beam actions** shows only points with a single beam candidate and no conflicting equipment connection. At beam point B below pipe node P, the force stays the same and the moment is M + (P − B) × F. The coordinates are in the plant frame and use metres throughout the calculation. The table displays the drop in mm. The structural exporter independently selects its own targets and rotates into rack axes. It already includes this moment when it transfers a load.

**Export CSV** on this tab includes both totals and the warnings. The beam point and beam moment columns stay empty without a unique candidate. **Line package HTML** includes the support register for the full numbered line. If the sheet is incomplete or the records do not match the model, the workbench withholds the support CSV and gives a reason in the package. A reported load does not establish support capacity. See [axial stop stiffness](PRESSURE_STOP_VALIDATION.md) and the [HX-201 structural assessment](STATION_STRUCTURE.md).

### Axial stiffness of a line stop

Select a line stop in the model and enter a positive **Axial stiffness (kN/m)**, or use the **Rate** column in the Supports grid. The value applies to both axial faces after the gap closes. On a horizontal pipe the vertical bearing keeps its automatic stiffness. Clearing the field restores the spacing-based estimate. Changing the support type removes the entry.

The node editor shows the operating force of the support on the pipe in global XYZ. The support load sheet uses the opposite direction, the action on the support. Its location register and CSV record the stiffness choice. A change in stiffness requires fresh loads but does not change a spool's dimensional basis.

Save the project JSON to retain the setting. Check it again after exchanging neutral files. The PCF and CII export commands warn that the axial stiffness is omitted. CII represents the stop as rigid. A loaded stop still requires independent review of the stop and anchor reactions.

To reproduce the editor check, load the [10 m line](../experimental/pressure-review/stop-audit/repro/long-run.json) as a project using its `network` field. Select N2 and enter an illustrative 250000 kN/m. The default workbench calculation gives +31.307 kN along X on the pipe and −31.307 kN on the support. Repeat with the [extra vertical rest](../experimental/pressure-review/stop-audit/repro/long-run-extra-rest.json) and set the same stiffness at N3. The axial result stays the same. Running these files as audit commands enables Bourdon pressure elongation and gives a different result. Keep the calculation options with each comparison.

## What a spool means here

The planner groups connected pipe runs and bend chords. Branches, equipment, line changes, recorded joints, inline components and recorded reducer centres interrupt a group. Use additional internal node numbers separated by commas or spaces. The planner rejects duplicate nodes, points off the selected route and existing boundaries. A single break can leave a closed loop connected around the other side.

Choose **Apply plan** on a numbered line to save its manual boundaries, [end deductions](SPOOL_LENGTHS.md) and weld register together. A single undo reverses the edit. Individual SVG and CSV previews identify unapplied drafts. The combined package requires an applied plan. The all-runs overview excludes saved line plans.

If a saved plan no longer matches its line geometry or connections, inspect the new layout, choose **Reset plan**, then re-enter the reviewed values and apply. A change to pressure scenarios or nozzle limits alone leaves the plan intact.

If a line number disappears, **Line sheets** lists the unmatched plan under its original number. Expand it to inspect the welds, splits and deductions. Editing and sheet exports pause until you resolve the unmatched plans.

For a simple rename, select the new line number. **Restore on …** is available only when substituting the old number reproduces the saved fingerprint and the destination has no plan. This moves the records in one undoable edit. If the route also changed, restore the original line in the worksheet or review the records and explicitly remove the obsolete plan before replanning. Check design scenarios and component records separately after renumbering.

Spool numbers follow the first run ID in each group and can change after an edit. Keep the exported list with its project revision. A manual split does not add a weld, cut the model, change a support or determine a fabrication face.

## Record welds

Select a numbered line and open **Welds**. The register starts empty. It holds only the welds you enter, each with:

- **Weld ID**, unique on the line regardless of case. It takes up to 20 letters, digits, dots, dashes or slashes.
- **Node**, chosen from the nodes of the selected line. Several welds can share a node, for example around a tee. Use the detail to tell them apart.
- **Shop** or **Field**.
- **Detail** and **Source**, such as the joint description and the drawing revision that specifies it.

Choose **Set weld** to add the entry to the draft, then **Apply plan** to save it with the project. To change or delete a weld, pick it under **Entry** and choose **Set weld** or **Remove weld**. Undo, redo and project files carry the register with the rest of the plan. **Reset plan** clears the register too.

The drawing marks a shop weld with a filled dot and a field weld with a diamond, and labels each with its ID. If a crowded sheet has no room for a callout, the legend states how many are missing. **Export CSV** and the line package list every weld in scope with its connected runs and adjoining spools. A weld on a spool boundary appears on both spool sheets, so count welds from the full line. Record a weld where two numbered lines meet on one line only. The same ID at the same node on a second line is rejected. Different IDs can represent separate welds at a tee. The register, CSV and line package flag other lines and weld IDs at the same node for manual reconciliation before counting.

If an imported register puts a weld outside its line, open **Welds**. The editor selects the first misplaced entry. Correct its node and choose **Set weld**, or choose **Remove weld**. Repeat for each flagged record and apply the plan. The other welds, splits and deductions are retained. Exports stay disabled while any weld is off the line.

If the line geometry or connections change, the saved register is withheld from sheets and exports. The **Welds** tab still shows the previous entries for reference until you reset the plan. Re-enter the ones that remain valid.

The register is a planning record. It does not hold weld procedures, welder qualifications or inspection results, and it does not approve fabrication. A shop weld at a manual split is flagged for confirmation because the two spools would leave the shop joined.

## Share a line review

Select the numbered line and choose **Line package HTML**. Open this single file offline or print it on A3 landscape. It includes the full line and each distinct spool drawing, the planning list, straight lengths, materials, connections, fitting evidence, component records and any recorded welds. The package always covers the full selected line, even when the screen shows a single spool.

The review includes separate operating and design findings. Where equipment is attached, it also lists the signed nozzle actions at the face in global axes, any entered component limits and their source. An absent limit leaves that component unchecked. The equipment and line sheets share a model fingerprint with the project class CSV. Keep the project JSON with these exports to reproduce the review.

## Quantity basis

- **Pipe stock** groups pipes and bend chords separately by DN, schedule and material ID. Quantity counts model runs. Length sums the same node-to-node distances as the schedule, including bend chords. An incomplete length identifies the affected runs.
- **Components** list modeled pumps, valves, flange spans, inline components and rigid links separately from stock. The visual vessel and exchanger are equipment references. They do not contribute pipe length.
- **[Fittings](LINE_FITTINGS.md)** counts modelled bends and documented fittings. Blank quantities flag entries such as hydraulic losses that supply no additional parts. Count a flange shown in both registers only once.
- **Joints** identify recorded connections, changes of section, branch sites, miter details and equipment interfaces. The basis column distinguishes recorded data from missing details. A hydraulic transition requires confirmation of fitting type and location. Adjacent runs outside the selected scope carry an explicit label.
- **Welds** cannot be inferred from every node. Intermediate supports, bend corners, unspecified pipe ends and manual planning splits alone create no weld rows. Enter known welds in the [weld register](#record-welds) and check each against the detail design.

Use these outputs for planning and review. Centreline distances omit fitting takeout, end preparation, flange faces, weld gaps and shop allowances. The sheets are schematic and must not be scaled or issued for fabrication.

## Reproduction

Run the following from the web directory after building the WASM engine.

```sh
npm run build
node --test tests/line-drawing.test.mjs tests/line-spools.test.mjs tests/line-takeoff.test.mjs tests/line-weld.test.mjs tests/industrial-project-ui.test.mjs
```

Set `PLANT_SHOTS` to an existing directory to collect the browser screenshots, project JSON, SVG sheets and CSV files. The browser test checks one project across the drawing, material, equipment and class workflows.
