# Line sheets and material takeoff

Open the [cooling water review project](examples/cooling-water-review.json) in the workbench. Choose **Deliverables → Line sheets**. The project contains two numbered lines, a pump, a vessel and an exchanger. The project class deliberately flags the discharge pressure. All dimensions and rules in this example are illustrative.

## Trace the discharge

1. Choose **CW-102**. The drawing starts at the P-101 discharge, N20, and ends at N18 on HX-201. Each callout gives a run ID and the node-to-node distance in millimetres. The table gives the terminal elevation in metres, measured on the pipe centreline.
2. Use **Reverse view** to separate runs that overlap in projection. Choose **Save SVG** for the visible sheet. Each page contains up to 14 runs in schedule order. The footer totals cover the selected scope across all its pages.
3. Click N13 in the drawing or enter **N13** in **Split at**. The orange circle marks the chosen boundary. **Spool list** divides the discharge into SP-01 with 6 runs and 11.25 m, and SP-02 with 5 runs and 10.30 m. Both groups meet at N13.
4. Return to **Drawing** and select a spool under **Scope**. Its sheet and tables now cover just those runs. Choose **Full line** to restore the 21.55 m discharge. The spool list always covers the selected line.
5. Open **Materials**, **Fittings** or **Joints** and choose **Export CSV**. Files carry the drawing scope, manual breaks, revision when present, network fingerprint, import warning count and a summary of the [project class check](PIPING_CLASSES.md). Check every finding before using quantities.

The [line schedule](LINE_SCHEDULE.md) holds the line numbers and service names. The [equipment register](PLANT_EQUIPMENT.md) supplies the terminal nozzle IDs and coordinates. Repair unresolved nozzle assignments before exporting.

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
