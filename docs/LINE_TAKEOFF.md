# Line sheets and material takeoff

Open the [cooling water review project](examples/cooling-water-review.json) in the workbench. Choose **Deliverables → Line sheets**. The project contains two numbered lines, a pump, a vessel and an exchanger. The project class deliberately flags the discharge pressure. All dimensions and rules in this example are illustrative.

## Trace the discharge

1. Choose **CW-102**. The drawing starts at the P-101 discharge, N20, and ends at N18 on HX-201. Each callout gives a run ID and the node-to-node distance in millimetres. The table gives the terminal elevation in metres, measured on the pipe centreline.
2. Use **Reverse view** to separate runs that overlap in projection. Choose **Save SVG** for the visible sheet. Each page contains up to 14 runs in schedule order. The footer totals cover the selected scope across all its pages.
3. Click N13 in the drawing or enter **N13** in **Split at**. The orange circle marks the chosen boundary. **Spool list** divides the discharge into SP-01 with 6 runs and 11.25 m, and SP-02 with 5 runs and 10.30 m. Both groups meet at N13.
4. Return to **Drawing** and select a spool under **Scope**. Its sheet and tables now cover just those runs. Choose **Full line** to restore the 21.55 m discharge. The spool list always covers the selected line.
5. Open **Materials** or **Joints** and choose **Export CSV**. Files carry the drawing scope, manual breaks, revision when present, network fingerprint, import warning count and a summary of the [project class check](PIPING_CLASSES.md). Check every finding before using quantities.

The [line schedule](LINE_SCHEDULE.md) holds the line numbers and service names. The [equipment register](PLANT_EQUIPMENT.md) supplies the terminal nozzle IDs and coordinates. Repair unresolved nozzle assignments before exporting.

## What a spool means here

The planner groups connected pipe runs and bend chords. Branches, equipment, line changes, recorded joints, inline components and recorded reducer centres interrupt a group. Use additional internal node numbers separated by commas or spaces. The planner rejects duplicate nodes, points off the selected route and existing boundaries. A single break can leave a closed loop connected around the other side.

Choose **Apply plan** on a numbered line to save its manual boundaries and [end deductions](SPOOL_LENGTHS.md) together. A single undo reverses the edit. Individual SVG and CSV previews identify unapplied drafts. The combined package requires an applied plan. The all-runs overview excludes saved line plans.

If a saved plan no longer matches its line geometry or connections, inspect the new layout, choose **Reset plan**, then re-enter the reviewed values and apply. A change to pressure scenarios or nozzle limits alone leaves the plan intact.

Spool numbers follow the first run ID in each group and can change after an edit. Keep the exported list with its project revision. A manual split does not add a weld, cut the model, change a support or determine a fabrication face.

## Share a line review

Select the numbered line and choose **Line package HTML**. Open this single file offline or print it on A3 landscape. It includes the full line and each distinct spool drawing, the planning list, straight lengths, materials and connections. The package always covers the full selected line, even when the screen shows a single spool.

The review includes separate operating and design findings. Where equipment is attached, it also lists the signed nozzle actions at the face in global axes, any entered component limits and their source. An absent limit leaves that component unchecked. The equipment and line sheets share a model fingerprint with the project class CSV. Keep the project JSON with these exports to reproduce the review.

## Quantity basis

- **Pipe stock** groups pipes and bend chords separately by DN, schedule and material ID. Quantity counts model runs. Length sums the same node-to-node distances as the schedule, including bend chords. An incomplete length identifies the affected runs.
- **Components** list modeled pumps, valves, flange spans, inline components and rigid links separately from stock. The visual vessel and exchanger are equipment references. They do not contribute pipe length.
- **Joints** identify recorded connections, changes of section, branch sites, miter details and equipment interfaces. The basis column distinguishes recorded data from missing details. A hydraulic transition requires confirmation of fitting type and location. Adjacent runs outside the selected scope carry an explicit label.
- **Welds** cannot be inferred from every node. Intermediate supports, bend corners, unspecified pipe ends and manual planning splits alone create no weld rows. Check the connection detail, weld type and field location separately.

Use these outputs for planning and review. Centreline distances omit fitting takeout, end preparation, flange faces, weld gaps and shop allowances. The sheets are schematic and must not be scaled or issued for fabrication.

## Reproduction

Run the following from the web directory after building the WASM engine.

```sh
npm run build
node --test tests/line-drawing.test.mjs tests/line-spools.test.mjs tests/line-takeoff.test.mjs tests/industrial-project-ui.test.mjs
```

Set `PLANT_SHOTS` to an existing directory to collect the browser screenshots, project JSON, SVG sheets and CSV files. The browser test checks one project across the drawing, material, equipment and class workflows.
