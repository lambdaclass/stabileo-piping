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

## Tie into a straight run

Click **Pick pipe**, then click the straight part of a pipe where you want
the junction. The station snaps to the grid. If two runs overlap in the
view or you are looking along the pipe, select its E label or choose it
under **Tie into pipe** in **From** or **To**. Those choices start at
the midpoint of the usable interval.

Drag either gold handle **A** or **B** along its pipe, or focus the
handle and use the arrow keys to move one grid step. Press **Esc** while
dragging to restore the previous station. The sliders show distances in
metres from the named original nodes. Each change updates the route preview.
Choose **Pick pipe** again to return to node selection.

In the pump-to-separator example, pick E12 and E15. Set the stations to
2.50 m from N11 and 1.25 m from N14. Select **Via Z** and enter 6 m.
**Apply & solve** creates two free, zero-demand nodes and the bypass
in one edit. The [browser test](../web/tests/pipe-taps-ui.test.mjs)
checks the positions, the three connections at each tee and a full undo.

Each selected run must be a different axis-aligned pipe with a known OD.
The tie-in needs at least 150 mm or the insulated radius, whichever is
greater, on either side after trimming. Runs with assigned fittings,
pump curves, catalog line tags, reducers or edge-mounted envelopes are
excluded. The upstream piece keeps its ID. The downstream piece retains
the far elbow. The two pieces share the original minor loss K in proportion
to their centerline lengths. Flow can differ on either side of the new
branch, so this allocation can change the calculated head loss. Assign
localized losses to their actual run and specify the tee type and branch
losses separately.

## Move the routing elevation

In **Auto route** and **Isometric**, drag the gold Z handle vertically or
focus it and press ↑ or ↓. Both endpoints stay fixed. The handle follows
the longest level leg when the horizontal legs share one elevation.
Motion snaps in increments of the drawing grid. Press Escape during a
drag to restore the original path. A second Escape closes the tool.
A riser too short for its bend trims cannot be committed. Use **Via Z**
for a specific elevation, including in **Plan**.

## Move individual runs in 3D

In **Draw pipe**, choose an **Auto route** or finish a **Continuous**
sketch with level and vertical legs. Choose **Move runs in 3D** to zoom
to the proposed connection, even if it crosses an obstacle. Both ends
stay fixed. This edits the proposed route before applying it. For graded
legs, use the Continuous editor.

1. Select a numbered grip or use **Selected run** if grips overlap.
2. Choose a perpendicular axis under **Move along**. Drag the grip along
   that axis in grid steps, or enter an absolute coordinate in metres
   and choose **Set position**. Use **Isometric** for vertical drags.
3. The dashed line shows the run's previous position. Adjacent pipes
   change length where possible. Otherwise the tool inserts connecting
   legs and elbows. Grip numbers follow the new route from start to end.
   Use **Fit** to bring a displaced run back into view.
4. Press Escape during a drag to cancel that move. A move with invalid
   connections or insufficient bend room reverts on release. A route
   with a clash stays editable in orange and cannot be applied.
5. **Undo move** and **Redo** step through the changes. **Discard moves
   & return** restores the initial route for further editing. **Apply
   & solve** adds the whole connection in one model edit.

### Move around the exchanger bay

In the pump-to-separator example, connect N12 to N14 via Z = 5 m and
select **Z → Y → X → Z**. The Y run enters the exchanger bay. In
**Move runs in 3D**, select run 2 and move it along X from 11.5 to
14.5 m. The five runs clear the bay in 10.21 m. Keep the same segment
selected (now run 3), choose Z and lift it to 6.6 m. Two new risers
bring the route to seven runs and 13.22 m. The network still reaches
109.8% of allowable stress. Review the failed stress check separately.

The [browser regression](../web/tests/draw-pipe-grips-ui.test.mjs)
checks both moves, the saved coordinates, local undo and redo, and
restoration of the original network with one model undo.

## Sketch a new line

Open **New → Sketch legs**. Start at the coordinates in the form. Choose X,
Y or Z with the keyboard or the axis buttons. Click on the drawing to snap
the next length to the selected grid or type a signed distance in metres
and press Enter. The start plane grid lines are a scale reference. The snap
interval can be finer. In plan view, type vertical lengths.

Edit a run in the list to move all the following points. **Undo leg** and
**Redo** affect the sketch. **Use legs** replaces the form rows. Cancelling
a new sketch leaves those rows intact. **Create & solve** builds the line
with the selected end restraints and elbow settings. The sketch shows
untrimmed centerlines. **Include hydraulic losses** adds a fitting with
R/D = 1.5 for each 90° long-radius turn. Check losses at other angles
separately.

Tick **Rest** after a leg to place a sliding rest with friction coefficient
0.30 at a station on a horizontal straight. Selecting any rest disables
automatic placement. Replacing the legs from a new sketch clears manual
rests. To try the full workflow, [sketch a cooling-water line and insert
a pump](PUMP_INSTALLATION.md).

For a support study, select **Add midpoint nodes on horizontal runs**.
This splits each level leg of at least 100 mm into two equal runs. Each
new node starts free. The same elbow-room check applies to both halves.
To compare support layouts from the end restraints alone, turn off **Place
intermediate supports** before creating the line. Run **Exact supports**
after solving. A bend corner cannot serve as a candidate rest.

### Reproduce the support study

Start a fresh line with the default DN150 Sch 40 settings and both end
anchors. Set the start elevation to 1.5 m. Sketch X +6, Y +4, Z +3.5,
X +5, Y −3, Z −1.5 and X +4 m. Select the midpoint option, use the legs,
turn off intermediate supports and solve. The line has six elbows and
five free stations. Apply the **Exact supports** proposal, then run
**Place supports** to address the remaining span warnings.

| Layout | Rest nodes | Peak sustained ratio | Runs flagged for spacing | Estimated USD |
| --- | --- | ---: | ---: | ---: |
| End anchors only | None | 128.9% | 12 | 5,234 |
| Exact supports | 4, 7, 9 | 19.0% | 7 | 5,594 |
| After spacing review | 2, 4, 7, 9, 12 | 15.9% | 0 | 5,834 |

The exact search optimizes the linear sustained model. The intermediate
layout still fails a spacing check in the full evaluation. The last layout
passes the configured checks for this example. The estimate excludes any
steelwork needed to carry the rests.

## Draw continuously on an existing model

In **Draw pipe → Continuous**, choose the start station, then draw up to
100 runs. An X or Y leg can have a grade from −20% to +20%. A positive
grade climbs in the travel direction even when the signed run is negative.
Grade is rise over horizontal length. Choose a different axis at each turn.
Select an existing node to finish with a final aligned leg. Choose **New
point** again to resume editing the preceding legs.

The solver uses the actual bend angle for tangent take-up and arc length.
For turns other than 90°, supply a loss coefficient K. The same K applies
once per such bend, including oblique transitions to a riser. Review the
available fittings and their individual losses before using this assumption.
The [sketch tests](../web/tests/pipe-sketch-ui.test.mjs) exercise both workflows.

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

Draw pipe adds constant-section runs aligned with the plant axes in plan. It accepts perpendicular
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
