# Equipment and nozzle register

Use **Model → Equipment** to attach a vertical vessel, horizontal heat exchanger or horizontal compressor to an existing pipe end. The register records one row per nozzle for layout review. Rows with the same equipment tag are separate nozzles on one shell.

Use the [equipment worksheet](EQUIPMENT_WORKSHEET.md) to paste dimensions and component limits, correct several nozzles and apply the register in one revision.

## Reproduce the cooling water layout

1. Open [P-101](examples/cooling-water-p101.json) and wait for the solve.
2. Choose **Equipment**. Select N1, the horizontal DN150 pipe end on E1. Add a vertical vessel tagged V-101 with nozzle N1, a 1,400 mm diameter, a 1,400 mm shell length and a 350 mm projection.
3. Choose **Add to register**. On N18, add a horizontal heat exchanger tagged HX-201 with nozzle N1, a 900 mm diameter, a 3,200 mm shell length and a 350 mm projection. The dimensions and tags in this example are illustrative.
4. Choose **Apply**. The equipment bodies and nozzle tags appear in the 3D view. Selecting a body selects the pipe terminal. One undo restores the previous register.
5. Reopen **Equipment** to edit or remove a connection or choose **Export nozzle CSV**. Apply changes before exporting. Save the workbench JSON to keep the register with the model.

## Horizontal compressors

Choose **Horizontal compressor** and a terminal for each nozzle. The centreline of the connected pipe must agree with the declared nozzle direction. The pipe terminal fixes the face position and DN.

- **Casing axis** runs from 0° inclusive to 360° exclusive, measured from +X towards +Y in plant coordinates. For a horizontal pipe, choose a direction then use **Get axis from pipe** to avoid rounding the angle.
- **Direction** points from the casing towards the pipe. Use `axial+` or `axial-` on a flat end. Looking along the positive axis, `left` is +Z crossed with the axis, and `right` is its opposite. The `top` and `bottom` ports face +Z and −Z.
- **Station** is the signed distance along the positive casing axis from the centre to a radial nozzle in mm. Enter 0 at an axial end. Projection starts from the casing radius or the flat end.
- Each nozzle must locate the same casing within 1 mm of the centre given by the lowest-numbered terminal. A mismatch withholds the whole machine. Use the [worksheet](EQUIPMENT_WORKSHEET.md) to convert a shared shell or edit several faces at once. A changed orientation requires fresh review of limits and the visual attachment.

To reproduce a two-nozzle layout on a copy of [Industrial station](examples/industrial-station.json), change HX-201 to K-201 in Batch edit. Keep the pipe terminals, use a 1,200 mm diameter, 3,800 mm length, 400 mm projections, axis 0° and stations 0. Give N17 direction `axial-` and N46 direction `axial+`. Clear both original limits. Check the centre at (20.3, 5, 7) m, then stage and apply. Export nozzle CSV includes the three declarations whenever a compressor is present.

This example only changes the layout register. The casing, fasteners and skid are schematic. The register supplies no compressor performance, gas model, weights, stiffness or capacity assessment. The nozzle comparison accepts only independent absolute limits in **global plant axes**. Machine-axis loads and combined criteria require separate review.

## Connect several nozzles to a vessel or exchanger

1. Register the first nozzle as above. For an exchanger with nozzles on both heads, start with either axial nozzle.
2. Choose **Add nozzle** on its row. The form keeps the tag, type and shell size and proposes the next nozzle ID. It selects a free terminal that already meets the shell when there is one.
3. Check the projection, enter limits for this nozzle if available and choose **Add to register**. Repeat for further nozzles, then **Apply**.

The pipe model must already place each terminal on the shell. The register never moves a pipe. All nozzles on a tag use the same type, shell diameter and length. Nozzle IDs must differ, ignoring case. Each nozzle has its own terminal, DN, projection and limits.

For vessels and exchangers, the first axial nozzle in the register locates the shell. Without one, the first radial nozzle sits at mid-length. Every other face must be within 1 mm of its position on that shell:

- **Opposed axial nozzles:** the two pipes are collinear and leave in opposite directions. The distance between faces is shell length + shell diameter / 2 + both projections. For a 900 mm × 3,200 mm shell with two 350 mm projections it is 4,350 mm.
- **Radial nozzles:** the pipe is perpendicular to the shell axis and points at it. The distance from the axis to the face is shell diameter / 2 + projection. The whole nozzle OD must lie on the straight shell between the heads.
- Nozzles may not overlap on the shell. Each head takes one axial nozzle on its centreline. Offset head nozzles, tangential nozzles and nozzles on the curved heads are not supported.

A nozzle that misses the shell reports the required face position. If the nozzle that locates the shell is unresolved, repair it before the others. An unreadable record with a known tag hides that shell until the record is repaired or removed. This prevents a different nozzle from relocating the shell. Editing the tag, type or shell size of one nozzle updates every nozzle on that tag. A new tag or type clears their limits. Changing one row to a tag already in the register moves only that nozzle.

A shared shell is a drawing relationship. It adds no flow path, pressure drop, heat transfer or stiffness between terminals. Each terminal keeps its own boundary conditions, and its loads are reviewed separately without a resultant for the equipment.

## Review the loads at a nozzle

Open the [cooling water review](examples/cooling-water-review.json), then **Model → Equipment → Nozzle loads**. The register must be applied and the model solved. **Export loads CSV** includes all rows, entered limits, source, ratios and the network SHA-256. **Export nozzle CSV** on the register tab still exports geometry.

The [nozzle schedule](NOZZLE_SCHEDULE.md) and this panel read the same simultaneous static actions. Each row is the pipe load on the equipment at the pipe terminal in global axes, Z up. Forces are in kN and moments in kN·m. Signs match the opposite of the support reaction. Applied nodal loads are included. Moments stay at the face. They are not transported to the vessel centre.

- OPE uses the reported operating load with the solver's modulus and cold spring scaling. SUS is the sustained state.
- When supports change state, held and installed rows stay separate for both OPE and SUS. A frictionless repeat appears only when included in the solution.
- Only anchors and flexible restraints outside pump flanges supply vessel or exchanger vectors. Other terminal types, missing or ambiguous cases and non-finite vectors show no comparison. Unconverged and initial-stiffness results are diagnostic only.
- The panel does not derive loads from the drawn body. Each nozzle has its own rows, identified by its node, and uses only its own limits. A supported pipe end alone does not establish a realistic equipment boundary condition.

### Compare supplied component limits

Choose **Register → Edit → Component limits**. Enter the source and revision and one or more positive absolute limits in the same global frame. Leave unknown limits blank. Choose **Update row → Apply**, reopen **Equipment**, and select **Nozzle loads**.

The comparison divides the absolute value of each signed component by its own limit using full precision. A value above the limit is flagged separately for each case. The fraction shown alongside the comparison counts the components compared out of six. Unspecified components have no ratio. Changing a terminal, type, tag or nozzle ID in the editor clears previously entered limits. Reconfirm limits after a change of DN. Use limits only when the source permits this reference point, these axes and independent absolute comparisons.

For a reproducible UI test, use invented limits of 1 kN for FX and 0.8 kN·m for MY at HX-201 with source “Test data only”. The operating FX is about +1.385 kN and exceeds that test limit. The operating MY is about +0.599 kN·m. Both sustained components are within those two example limits. The remaining four components are unchecked. Do not use these demonstration values as vendor data.

The comparison does not evaluate combined load interaction, local shell stresses, nozzle capacity or manufacturer acceptance. It excludes occasional, test and dynamic cases.

## Geometry

The nozzle face is the terminal node. Its outward unit vector points from the face along the pipe, independent of flow and run order. The adjoining run supplies the DN and either the recorded OD or the exact catalog OD. Projection is the distance along the nozzle axis from the face to the shell surface. Shell length is the distance between head tangent planes. Each head has a depth of one quarter of the shell diameter.

Without another nozzle to locate the shell, a vertical vessel takes a radial connection at shell mid-height on a horizontal pipe and an axial connection on a vertical pipe. A horizontal exchanger aligns its shell with a horizontal pipe for an axial connection. On a vertical pipe its shell axis is global X with a radial nozzle at mid-length. Each CSV row includes the terminal and run IDs, line number when assigned, face and shell centre in metres, dimensions in millimetres, nozzle direction and shell axis in global coordinates.

The viewer draws schematic shells, heads and nozzle necks. Visual catalog accessories and a temporary vessel nozzle review take visual precedence at the same node. Avoid duplicate representations at a terminal.

## Checks and limits

- Use an existing horizontal or vertical terminal with one pipe, an available OD and no modeled hydraulic tank. Slopes, imported arcs, recorded rigid spans and weighted inline components are excluded.
- Use one tag per physical shell, ignoring case. Each terminal can host one connection. Enter dimensions that fit the terminal OD.
- The equipment follows its node when the pipe moves. Reopen the register to confirm a changed DN or repair an invalid connection. Unresolved items are omitted from the drawing and prevent applying or exporting the register until resolved or removed.
- The register adds drawing data only. It leaves supports, pressures, temperatures, flows and loads unchanged. Check nozzle capacity, equipment weight, foundations, clearances, maintenance access and actual manufacturer geometry separately. The register does not define a flow path through the exchanger, even when both ends are registered on it.

## Tests

From the web directory, run `node --test tests/plant-equipment*.test.mjs tests/compressor.test.mjs tests/equipment-sheet*.test.mjs`. The tests check both shell orientations, face positions, mesh bounds, shared shells with opposed axial and radial nozzles, a single drawn body per shell, invalid entries, project reload, the signs of all six actions, support-state and friction variants, missing cases, component limits and CSV values.
