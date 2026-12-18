# Industrial Viewer 10 | Pressure cycle playback

Use this review to find when a support lifts or slides, how the pipe moves and which two steps govern the nominal stress range. Each frame is a solved quasi-static increment. Playback speed has no physical time scale.

## Inspect a riser

1. Import [pressure-3d.json](examples/pressure-3d.json). Open **Issues → Structural review → Pressure cycle · Stress and contact**.
2. Select **LOW → HIGH**, **16 steps per leg** and **2 round trips**. Choose **Run pressure cycle**. Step 0 is the initial equilibrium and step 64 is the final return.
3. Select the contact at **N5**, **Friction Y**, and **View cycle in 3D**. The viewer and the chart use the same cursor. Play or step through the recorded states. Dragging either slider or selecting a step pauses playback.
4. Compare steps 8 and 24. Both are at 4.05 MPa, but friction on the pipe changes from −0.002418 to +0.006704 kN. At step 16 the support has lifted 0.05580 mm and carries zero normal load.
5. Select **E3** in the pipe selector. The two buttons under **History max range** take you to steps 16 and 64. The maximum range is 84.5547 MPa at the end of element 3, on the inner wall at 180°. E1 reaches its maximum between steps 0 and 16. Its initial loading warning disappears when you switch to E3.

## Read the model

- **Colour** shows the peak nominal von Mises stress at modeled element ends on that pipe at the displayed step. The scale spans all recorded steps and pipes, including hidden ones. Grey traces represent motion without stress data. The high end of the scale carries no pass or fail meaning.
- **Peak** in the viewport is the maximum over the network. The selected pipe badge sits near its midpoint to identify the pipe. Hover over **Peak at step** in the panel to read the actual element, end, wall and local angle.
- **History max range** compares signed stress tensors at a common material point over every stored pair. Subtracting two displayed peak values can give a different answer. A step 0 marker identifies ranges that include the first equilibrium with zero prior slip. The calculation includes every recorded step and makes no claim of stabilization. The angle runs from local +Y toward +Z. **Radial XYZ** gives the global unit vector from the pipe centreline to the critical wall point. In this example the E3 range governs along global +Y. See [Core 7](CORE_7_PRESSURE.md) for assumptions and independent checks.
- **Motion** defaults to one magnification for the entire history. Automatic magnification stays at ×1 below 1 µm and is capped at ×1,000. Choose ×1 for true scale or Off for the original path. These limits affect drawing only. The trace interpolates between solved nodal displacements along the displayed centreline. It does not recover the exact deflection between nodes. **Max |u|** is the actual maximum absolute nodal displacement in mm, regardless of magnification.
- **Contact** labels show opening relative to the seat in mm when open, otherwise normal force in kN. Pink indicates open, amber sliding, green sticking and grey frictionless. One face per node is drawn, with the selected face taking priority. In crowded views use the selector to inspect all faces. The strip above the slider shows the selected face at each step. **Next change** wraps to its first transition after the last one.
- **Step sensitivity** compares common samples with a coarser run. A state change on refinement deserves investigation even if the displacement difference is small. Neither step size establishes a rigorous error bound.

## Export and scope

The viewport PNG includes the current step, pressure, motion factor, contact marks and diagnostic caption. Use the CSV buttons for contact forces, nodal displacement vectors, per-step pipe peaks and governing pairs. CSVs retain the source and destination conditions. Both stress files include the three global radial components. The ranges file also records `involves_initial_state`. **Export JSON** keeps the complete review including warnings. Changing the review inputs clears the display.

If the viewer lacks a drawable pipe path, for example at a catalogue reducer, the bar and PNG identify the missing 3D trace. Numeric results remain in the pipe selector and contribute to network peaks.

Stress results can be unavailable for rigid parts or an unsupported layout. A large pair count can also suppress ranges while preserving per-step peaks. Read the warnings and check the available exports. This review leaves the design evaluation unchanged. It supplies no code or fatigue verdict.
