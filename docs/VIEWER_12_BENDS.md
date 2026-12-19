# Experimental bend rotation in a pressure cycle

Use this comparison to ask how a prescribed free rotation at one or more bends would change contact along a pressure cycle. A second, independently initialized history uses the same pressure steps and includes the prescribed rotations. The first history is the usual axial Bourdon response with pressure-dependent bend flexibility. Neither history gives design approval.

## Run a comparison

1. Open [the offset riser](examples/pressure-bend.json), then **Issues → Structural review → Pressure cycle · Stress and contact**. Choose **LOW** to **HIGH**, 16 steps per leg and two round trips.
2. Enable **Bend rotation · Experimental**. Enter a positive free opening **in µrad per MPa of gauge pressure** for each bend to study. Leave unused entries blank. A positive value decreases the total turn across the bend. The coefficient applies to the complete arc. At 8 MPa an input of 46.677356 gives 373.418848 µrad of free opening.
3. For this particular numerical example, use 46.677356 at both N3 and N4. This input comes from the [isolated elbow experiment](CORE_9_PRESSURE.md). Other geometries, sections, materials and restraints require independent evidence. The viewer never supplies a default coefficient.
4. Select **Run pressure cycle**. The comparison initially selects the face with the largest absolute change in opening. Switch the contact selector to inspect another face. The main cycle inspector and the comparison share their selection and cursor.

In this example N5 first opens at step 13 in the base history and at step 7 with rotation. The first closure moves from step 20 to step 26. At step 16 (8 MPa), the opening changes from 0.027604 to 0.151925 mm. These values describe a sensitivity experiment. Agreement with the solid's sampled transition steps cannot establish the actual contact state at an installation.

Only declared smooth bend candidates are offered. The solver requires a generated arc at each chosen corner. An ignored corner, miter or imported bend chord cannot receive a rotation. Opening at peak pressure must be at most 0.01 rad and stay below the bend's turn angle. The comparison is optional. Editing its inputs clears the preceding results and cancels any running study. Turning it off restores the normal command. Coefficients never change the project, autosave, stress verdict or reports.

## Read the two traces

The horizontal coordinate is the **recorded step** through all cycles. The solid trace shows the base model and the dashed trace includes prescribed free rotations. The default ordinate is opening in mm when either history opens, otherwise compressive normal force in kN. The vertical scale is shared between the two traces. Change the signal to inspect the other quantity. Click the plot or use the base step slider to move the cursor.

- **Opens** and **Closes** jump to the first sample in the new state after a transition. A dash means no such transition occurred. The initial state is not a transition. Exact event times or pressures within an increment are unknown.
- **Δ** is the value with rotation minus the base value at the cursor. **Max |Δ|** jumps to the first largest absolute difference across the entire history. The state count includes stick and slide changes even if both faces remain closed.
- The 3D playback, motion and friction plots, stresses, stress ranges, mesh refinement and step sensitivity always refer to the base history.

**Bend comparison CSV** records both contact states, openings, normal forces, signed differences and prescribed coefficients for **all** faces at every step. **Export JSON** keeps the second path in `bendOpeningStudy`. The standard CSV files contain only the base path.

## Reproduce the UI checks

After rebuilding WASM and the workbench, run from the web directory

```sh
node --test tests/pressure-cycle-bends.test.mjs
```
