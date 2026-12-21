# Draw a pipe in the workbench

Open a solved model, restore its full undeformed view and choose **Model → Draw pipe**.
Pick a start node on the model or in **From**. A selected node is prefilled.
The list includes nodes whose labels would overlap in the current projection.

- **Connect to a station.** Pick another node or use **To**. Connecting two
  existing nodes preserves their hydraulic boundary conditions.
- **Extend the network.** Leave **To** at **New point**. Type XYZ in metres,
  or enter the plane elevation Z and click the drawing. X and Y snap to the
  selected grid. Enter the new demand in L/s. The default is zero.
- **Compare routes.** Each button gives the order of the straight legs in
  global coordinates. Use **Via Z** to set a common routing elevation.
  **Fit** brings an off-screen endpoint back into view. **Plan** helps
  distinguish paths that overlap in the isometric projection.
- **Try the edit.** Orange means a conflict. A teal path has cleared the
  modeled geometry checks. The worker then runs hydraulics and stress for
  the whole network. A failed design remains editable. Changing a route or
  demand cancels the previous trial and removes its readings.
- **Apply & solve** adds the connection in one edit. Use **Undo** to restore
  the previous network. **Cancel** or Escape discards the preview.

## Reproduce a conflict

Use the built-in pump-to-vessel hot-water example. Connect **N12** to
**N14**. Both legs of the direct route enter the exchanger bay.

1. Choose **Find a higher route**. The search tries the next twelve
   half-metre elevations above the current path. At each elevation it checks
   both horizontal orders and stops at the first clear elevation.
2. At **4 m**, Z → X → Y → Z clears the bay in **8.31 m** along the
   centreline. Switch to Z → Y → X → Z and the bay blocks the route.
3. Enter **6 m**. Both orders clear the bay and each needs **12.31 m**.
   The default network still reaches **109.8%** of the stress allowable.
   Clearance and network results answer different questions.

The [browser test](../web/tests/draw-pipe-ui.test.mjs) exercises both
routes, edits demand, checks invalidation and restores the original network.

## What to review

This tool adds axis-aligned, constant-section runs. It accepts perpendicular
branches at straight stations, axial extensions of open pipes or valves,
and open pump ports. Pump direction and body clearance need vendor review.
A new free node has no restraint. Size, material and schedule must match
at existing tie-ins. A pipe start supplies its roughness and insulation.
An equipment start uses 0.045 mm roughness and no insulation.

Bends use 1.5 times nominal diameter, with at least 150 mm straight after
trimming. Each 90° turn adds one hydraulic elbow. Length includes the
circular arcs. Review branch details, junction losses, supports and local
clearances before using the result. The tool does not add tee loss factors,
select reinforcement or size supports.

Clearance uses the new pipe surfaces, insulation, bends, modeled obstacles,
visible steel reference and available catalog bounds. Check intended
connections and unmodeled objects separately. Adjacent pipes with a common
node are excluded from pipe-to-pipe clash testing. Recorded stress data
other than pump metadata and uniform corrosion allowance can block the
edit. Use [the pump study](PUMP_ROUTING.md) for moving connected equipment.
