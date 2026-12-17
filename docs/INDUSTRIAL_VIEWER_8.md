# Industrial Viewer 8.0 and Workbench 5.0

## Keep the model in view

The temporary side review shares the drawing with one result panel. It hides the project tree, property editor, ribbon commands and lower table without overwriting their preferences. Close it with × or Escape. Choosing a workspace, another dock or a new solve ends the review. On windows narrower than 1000 CSS pixels the regular reports remain available.

### Welding tees

Open [Tutorial A](examples/tee-comparison.json) and choose **Issues → Compare tees**. At 1300 CSS pixels and above the side review opens automatically. On smaller desktops choose **Side review**. Select an end in the list to locate its pipe. Use **Zoom** for a close view and **Full table** for the complete assumptions, solver notes and exports.

The B31J edge stress range belongs to the selected condition. It excludes ranges between conditions. The two historical Appendix D values apply only at run ends. A change in contact between the flexible and rigid models can also change the forces. See [comparison basis](CORE_4_TEE_COMPARISON.md).

### Support reactions

On a solved network choose **Vectors** next to the load case selector. If the current case has no reactions, the workbench selects an available reaction case, preferring the same condition. A follows the selected load case. B can be changed independently or turned off. Select a station in the list to inspect its signed global components or zoom to it. **Report** returns to the conventional restraints report.

- Reactions act on the pipe. Operating reactions include the existing reaction modulus adjustment. Occasional reactions retain their linear assumptions.
- Choose forces or moments. Both series share the largest three-dimensional magnitude for that quantity. A is solid teal and B dashed amber. Lengths are projected, so a vector pointing toward the camera can appear short. A dot or cross indicates an end-on vector toward or away from the camera. Very small vectors can be subpixel. The numerical table retains all reported stations, including those outside the current view.
- The component column gives B − A. The resultant column gives |B| − |A|, which can be negative. Missing values remain unavailable. Zero force alone does not establish an open gap.
- Overlays use the undeformed positions and are screen annotations. The exported PNG omits the reaction arrows and contact markers. They are separate from the engineering report and design verdict.

### Contact playback

In Tutorial A select **Issues → Load / unload → Run cycles → View contacts**. Play the recorded steps, drag the slider or jump to the end of a leg. Select a gap to see its opening trace and locate its node. **Load plot** returns to the original plot at the same step.

The diagnostic uses the existing quasi-static load path. The cursor visits solved equilibria. The interval between frames has no physical time meaning. Lines join samples only as visual guides. The displayed opening in mm includes the specified clearance and relative normal motion of the pipe and support. Closed contacts report zero opening. Lift-off indicates a rest that was closed at the initial sustained state and is now open. A guide can have several distinct gaps on one node.

The additive `reviewLoadPath.steps[].contacts[]` fields are `nodeId`, `gapId`, `closed`, `sliding` and `openingM` (metres). Sampling precedes the reset of slip flags for the next increment. The data volume scales with the number of gaps times the number of steps. Check convergence with finer load steps before interpreting a change of contact. This diagnostic does not update design results or animate physical hardware.

### Equipment and support geometry

Choose **Display → Studio → Inspection lighting** in Model. The key, fill, shadow filtering and metal roughness change together. The motor now has a cable run and an open coupling guard. The skid includes ties and levelling studs. The rest shoe bears on a separate sliding surface. Pump faces, solver axes, support definitions and clearance screening inputs stay unchanged.

Use **Supports → Guide → Detail** for a close view. In the nominal guide the inner face is one displayed pipe radius plus the specified gap from the axis. A line stop measures clearance from its collar. The run direction uses aligned adjacent tangents. Near-vertical runs use the global riser convention. Hardware dimensions remain schematic, including the collar, shoe and fasteners. The solids are unsuitable for fabrication or vendor clearance checks.

Contact playback adds a local section through one face. The dashed line is the initial clearance. The pipe face moves relative to the seat with one fixed display scale across the recorded steps. The 3D solids remain at their nominal positions. The additional sample fields are the global unit normal `normal`, the initial clearance `initialGapM` and the signed relative displacement `relativeM`. A contact penalty may produce a small negative relative motion beyond closure. The opening is clamped to zero for a closed contact.

### Two synchronized 3D cases

Choose a case with displacement results, turn on **Deformed**, choose a second case and select **Side by side**. Orbit, zoom, projection, sections, visibility and animation phase are shared. The model underneath is the common undeformed reference. The two colored traces represent the two displacement results. Each header gives the unscaled maximum translation magnitude across all reported stations in that case. The automatic display multiplier uses the larger of both maxima. Clicking **Side by side** again returns to the overlay. PNG export includes both views and their case labels.

The comparison is intended for shape review. Any background result colors and the main workbench tables still belong to the active case. The split hides single-view tags and disables rectangle selection. **Measure** and **Vectors** return to a single view. Compare the numerical tables before interpreting magnified motion.

### Editing in the viewport

Select a station or straight pipe and choose **Move**. The handles constrain movement to a global axis. Dragging snaps the change to 10 mm, or 1 mm while holding Shift. Type exact coordinates in metres for other increments. A view along an axis can hide that handle. Rotate the view or enter the coordinate in the panel.

For a pipe, select the moving endpoint. The length field sets the straight chord along the original direction with the opposite node fixed. It is independent of the developed length through bends. Moving a node changes all incident segments. For guides and stops, the gap field gives the clearance on each side in millimetres.

Dashed lines preview the proposed centre lines. **Cancel** or Escape discards the draft. **Apply & solve** sends one edit through the existing history and solver. Check the resulting issues. A failed solve can be undone. Stations on equipment, valves or imported bend arcs are excluded from this tool.

## Reproduce the checks

From the repository root run `cargo test --release --locked -p piping-stress --lib path_`. In `web`, rebuild with `npm run build:wasm` and `npm run build`, then run `node --test tests/review-side.test.mjs tests/viewer8.test.mjs` with Playwright Chromium available.
