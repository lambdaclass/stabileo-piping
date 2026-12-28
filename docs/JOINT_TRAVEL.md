# Expansion joint inspection

Use **Expansion Joints** to inspect a single bellows or a tied universal joint for a selected pipe. **View joint in 3D** opens an independent drawing. The pipe, its stiffness and the solved network stay unchanged. The tool does not read movement demand from the ends of the straight pipe.

## Enter the geometry

Check the segment number and direction. The pipe OD comes from the registered section when present, otherwise from the tabulated DN. Unknown sizes need a section. Replace the illustrative face-to-face length and bellows OD with supplier dimensions in mm. The folds, collars, flanges and two rods of a tied assembly have schematic proportions.

The renderer accepts a pipe OD from 1 to 10,000 mm, a length of 1.5 to 12 times that diameter and a bellows OD of 1.05 to 2 times that diameter. These limits keep the drawing legible. They have no bearing on fabrication or service suitability.

## Inspect the neutral right face

Enter positive one-way amplitudes from the supplier. Leave unavailable values blank. These limits are independent. The tool draws all entered guides together for inspection, with the joint always neutral.

| Guide | Entry | Meaning |
| --- | --- | --- |
| Axial | mm | Two rings mark equal distances on either side of the neutral face. |
| Lateral | mm | The circle gives the offset radius of the centre in the face plane. |
| Angular | mrad | Two rays and an arc show bending about the face centre in one plane. Torsion is excluded. |

Select a guide to isolate it. **Right face** centres the camera on that flange. Drag to rotate and scroll to zoom. With keyboard focus on the canvas, use the arrow keys, +, − and Home. Tiny separations can appear coincident at screen resolution. Read the entered numbers for the dimensions. The drawing accepts translations up to the face-to-face length and bending up to 1000 mrad.

**Save drawing** writes a separate `piping-joint-drawing/v1` JSON file. **Open drawing** checks the pipe ID, node order, OD and joint type before replacing the drawing fields. This checks geometric compatibility only. Confirm the project and the supplier revision yourself. Closing the window drops unsaved entries. A project save excludes the drawing.

## Screen pressure thrust

Choose the nominal condition, check its gauge pressure and enter the supplier's effective bellows area in cm². The command sends that condition's ID and pressure in Pa. It does not use hydraulic pressures, pipe overrides or effective areas derived from the drawing. Hinged, gimbal and pressure-balanced designs have pressure screening only.

For a reproducible example open [the offset riser](examples/pressure-3d.json) and select E1. With an illustrative 200 cm² area, LOW at 1 bar g gives 2 kN and HIGH at 80 bar g gives 160 kN. Editing the pressure selection, type, segment or area clears the previous result.

The assumed restraint comes from the chosen construction. The force is the pressure thrust before restraint. It is neither a force per rod nor an anchor design load. No movement, combined allowance, hardware capacity, piping interaction, fatigue or installation check follows from this screen. For a tied assembly check axial restraint and permissible movement combinations with the supplier.

## Reproduce the checks

From `web/` run `npm run build` then `node --test --test-concurrency=1 tests/joint-*.test.mjs`. Geometry tests check the end planes, mesh integrity, tie hardware and guide coordinates. The browser tests use the public riser, run both nominal pressures through WASM and compare the project and evaluation before and after inspecting the two assemblies.
