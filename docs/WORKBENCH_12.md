# Workbench 12 · Plant editing

Start with a solved network in the browser. Keep a project copy with its separate visual catalog. Changes made in a move dialog or the worksheet stay in a draft until **Apply & solve**. Cancel discards the draft. A single workbench **Undo** restores the network before the whole edit. Reopen a draft if the model changes.

## Work plane for Move

Select a point, pipe or group and open **Move → Work plane**. Choose the origin, a second node on the positive U axis and a third node toward positive V. **Use plane** builds a right-handed orthonormal frame. N is U × V and its signed coordinates are shown in plant axes. Choose three distinct, non-collinear points. A pending or invalid definition blocks Apply until you correct it or return to **Plant XYZ**.

- For a point, enter U, V and N in metres from the origin. N is the signed distance from the plane. Keep it unchanged to move parallel to the plane or enter zero to put the point on the plane.
- For a whole run or group, enter offsets. The origin affects only positions. The three drag handles follow the chosen axes in 10 mm steps, or 1 mm with Shift.
- Check the plant XYZ readout before applying. The length field still follows the run, and snap and clearance search directions remain in plant axes. Changing coordinates or frames withdraws the previous clearance acknowledgement.
- The reference positions stay fixed for the current Move operation. Switching frames alone leaves the plant coordinates intact. **Enter** in a coordinate field applies the preview if all checks allow it. **Escape** discards the move. Undo restores the previous network in one step. The frame is local to Move. The separate pipe sketch tool, loads, support axes and solver retain their existing coordinate conventions.

In [the public cooling-water example](examples/cooling-water-review.json), select E15 and **Whole run**. Use N9, N12 and N8 in that order. Enter 0.2 m along U and 0.125 m along V, leaving N at zero. The preview shows plant offsets of approximately −0.125, +0.150515 and +0.131701 m. Check the connected runs and any remaining clearance warnings before accepting the change.

## Move a pump or valve

1. Select the pump or valve in the model and choose **Move equipment…**. In the two-pump example, select E4 and enter 1050 mm for ΔX. The other two offsets stay at zero.
2. Inspect the new position and connecting axes in teal. Change the view or the bend radius in mm. The two ports move together. A recorded pump centre moves with them, keeping the original shaft direction.
3. Review each changed run, the supports moving with the unit, and the clearance messages. Confirm the review, apply and inspect the recalculated model. The example adds four runs and four nodes. Check every new elbow, support and hydraulic loss. The preview shows the tangents and the applied model rounds the bends.

Translation preserves both end directions. An axial connection changes length in place. For transverse travel, the first and last legs each take a third of the available axial projection. An oblique middle leg connects them with two equal-radius bends. The original ID, tag, local loss and fitting list stay on the first leg in the original run direction. The remaining legs inherit pipe and distributed fluid properties. Enter additional local losses as required. This tool does not rotate equipment or choose a route around obstacles.

The editor rejects branched or shared ports, imposed loads and boundary conditions at the ports, reversed runs, coincident points, inadequate bend tangents and structural records it cannot transfer safely. Check catalog assignments before splitting runs. A recorded section on an unrelated edge can stay in place. Use the source model for equipment represented as an imported rigid link.

Clearance messages cover the destination. Review translated catalog bounds, insulation, neighboring bends, fixed obstacles and available rack boxes. Bounds can overlap at intentional connections. Missing geometry and the installation path require a separate check. [Access reservations](WORKBENCH_11.md) remain at their original plant coordinates. Move or recreate them after relocating equipment.

## Snap to geometry

Expand **Snap to geometry** in a move dialog. Enter a target and select the global axes to update. Press **Snap** or Enter. Other coordinates retain their current draft values. For equipment, select the midpoint or either port under **Snap from**. For a group, the origin is the average of the distinct selected nodes.

| Target | Coordinates used |
|---|---|
| `N3` | Node location |
| `E7` | Midpoint between the original endpoints |
| `E1/E2` | Unique intersection of the finite 3D segments, within 10⁻⁸ m |
| `B1`, `B1+Z` | Centre or positive Z face centre of the first listed box |

Segments use the untrimmed axes. A crossing in a screen projection is insufficient. Snapping only changes coordinates. It creates no joint, tee or connection. The point and run tools list obstacle boxes. Equipment moves also list available rack boxes and axis-aligned catalog bounds. Faces refer to these boxes, including for curved or rotated components.

## Paste pipe properties

Open **Worksheet…** beside **Runs**. Filter by the original tag, material or exact ID such as E7. Click a cell, paste a tab-separated rectangle without headings, or choose **Fill column down** to copy that value through the last filtered run. A paste can span pages of 60 rows. Use Enter and Shift+Enter to move vertically. **Undo edit** keeps up to 40 draft changes.

- Columns are tag, DN, schedule, material ID, roughness in mm, loss K, insulation thickness in mm and insulation density in kg/m³.
- Refer to the material IDs beneath the table. DN and schedule must resolve together in the pipe catalog. Enter thickness and density together or clear both with zeros.
- Pumps, valves and recorded sections are excluded. Draft errors block application across all pages and filters. All edited rows apply together. Review size transitions, nozzle compatibility, bend radii and visual assignments after resizing.

For manufacturer dimensions, reusable templates, installation on several nodes, STL import and export of visual assignments, see the [catalog guide](VISUAL_CATALOG.md). A drawn accessory changes the appearance and the clearance envelopes. Define the analytical support and its stiffness separately.

## Drawing large plants

For at least 1,500 modeled runs, **Keep distant runs visible** also enables a lighter drawing while navigating in solid model view. The orthographic overview retains symbols at rest when even the largest pipe diameter including insulation projects below 4.8 pixels. Zoom in or turn off the option to inspect solid detail. Measurements, sections, isolated items and image exports keep the full drawing.

After building the WASM and web packages, run from `web/`. Set `PLANT_SCALE_CII` to an authorized local neutral file to exercise an imported plant. Only the synthetic drawing generates images.

```sh
node --test tests/industrial-edit.test.mjs tests/equipment-move-ui.test.mjs tests/pipe-sheet-ui.test.mjs tests/catalog-library.test.mjs
PLANT_SCALE_OUTPUT=/tmp/plant-scale node --test tests/plant-scale.mjs
```

The drawing test starts with 40 independent rows of 80 runs, including 20 pumps, 80 valves and 160 bends. Moving a pump 750 mm along Y adds four runs and four bends with 200 mm radii. It checks the port displacement, selection, original network, zoom and display override. A second test loads and selects an item from a private neutral file. Neither drawing test solves the plant. A separate worksheet test checks atomic edits with an invalid final cell in 3,200 rows.

In one Chromium run with SwiftShader at 1,440 × 900, the median frame interval across 18 camera samples was 104 ms for the synthetic drawing and 114 ms for the 1,779-run CII import. Selection through two animation callbacks took 345 and 237 ms respectively. In earlier runs with only the moving camera simplified, selection through two callbacks took 6.72 and 7.13 seconds. The timing includes scheduling and concurrent work. The initial draw through two callbacks still took 3.04 and 1.46 seconds. These are local observations on software rendering. Check the target workstation and dense zoomed views before setting a performance budget.
