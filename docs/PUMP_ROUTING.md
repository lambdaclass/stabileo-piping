# Comparing pump layouts

A more flexible connection can reduce expansion stress and still overload a nozzle.
The route study compares the same pump group at several positions, with the
rest of the network connected. Each candidate is a fresh hydraulic and stress
solve. No search result authorizes installation.

## Reproduce the two-pump example

1. In **Model → Open**, load [the station](examples/twin-pump-station.json).
   The model has two DN 150 pumps, a suction gate valve on each branch, a check
   valve followed by a gate valve on each discharge, and a common control valve.
   Pump centres and horizontal shaft directions are explicit example inputs.
2. Under **Views → Visual catalog → Load JSON**, load the [station catalog](examples/twin-pump-station.catalog.json).
   It identifies the valve families, both vessels, motor and coupling bounds, and
   a WIKA 213.53 gauge from the [component library](examples/component-library.json).
   Pump and valve dimensions are illustrative. Only the gauge uses a manufacturer template.
3. Under **Structure → Open Stabileo…**, load the [station steelwork](examples/twin-pump-station.frame.txt)
   and leave it visible at its original placement. The 91 members include walkway
   framing, rails and pipe supports. They are clearance references. The model has
   no deck plate, foundations, floor or structural capacity check.
4. Select **PUMP_A** (E4) in the model tree, choose **Suggest routes…**, include
   **PUMP_B** (E6), and click **Compare routes** with the default values.
   Choose **Balanced**. Click a row to preview the two new connections per pump.
   The original equipment remains visible. Use **Study JSON** to keep the
   candidate metrics, inputs, selected pattern, leg lengths and exclusions.
5. Review the proposed support moves, nozzle cases, access directions and solver notes.
   **Apply trial & solve** replaces the network and runs the solver again.
   **Results → Pump loads** shows the governing vectors and **All load cases**.
   **Undo** restores the entire previous network in one step.

## Search pump positions and suction rests together

Follow steps 1–4 above with both pumps selected. Set the axis to **−X**, travel to
**3000 mm** and enable **Search suction rests**. Leave friction at 0.30, set the
extra installation allowance to 35 USD per new rest and choose **Balanced**.
Click **Compare routes**.

The default search still evaluates 54 patterns without adding rests. The joint
search also tries a 20% discharge share. For each of the 72 resulting layouts
it tries no additional supports or a sliding rest on each horizontal suction
offset at one third, one half or two thirds of the distance between the two
bend vertices, measured from the header side. **Rest at** gives that common
share. Each triangle marks a proposed support node. The split retains both
elbow losses and checks each remaining straight length after bend trimming.

With the original station, catalog and steelwork, 48 of 288 patterns reached
the comparison table. The first balanced trial moved both pumps 3 m along −X
with 90° elbows, 70% suction and 20% discharge shares, and one rest per pump
at one third. Peak expansion was 25.4%. Both pumps delivered 22 L/s and the
highest Table 5 ratio was 91.9%. A separate solve with friction removed on
all rests, guides and line stops gave 89.1%. The estimate of 16,024 USD
includes the network cost, eight elbow allowances and 70 USD for installing
the two rests. The network cost already includes the standard support price.

Every compared trial includes both solves in **Study JSON**. The worse
eligibility tier of the two controls ranking. The objective values are from
the as-modelled solve. **Apply trial & solve** keeps the entered friction.
The search samples a finite set of positions and does not locate bearing steel
or check shoe clearance, structural capacity or foundations. Review the
proposed seats before using a layout. The saved example below uses slightly
different bend positions.

## A station within Table 5

Open the [supported station](examples/twin-pump-station-table5.json) in **Model → Open**.
Use the same catalog and steelwork as above. In **Results → Pump loads**, select
each pump and expand **All load cases**. The default route search does not
add supports. This example comes from a separate search over pump position,
bend location and support placement.

Both pumps and their port restraints move 3 m along −X. The headers, vessels,
valves, pump curves, shaft directions, DN 150 Schedule 40 pipe and OPE1
(150 °C, 1.5 MPa) stay fixed. The eight new 90° bends have a 225 mm
centreline radius. Each suction has 975 mm of straight pipe at the nozzle.
The first discharge bend intersects the riser axis 400 mm above the port,
leaving 175 mm of straight pipe after trimming. Check actual flange, weld,
tool and valve clearances before detailing either spool.

With just the offsets the highest Table 5 ratio is 1.162 and ten runs are
flagged for support spacing. Add a sliding rest on each suction crosspiece,
1 m from the first elbow centreline intersection toward the pump. N40 and
N41 sit at (2.5, −1.3, 1) m and (2.5, 1.3, 1) m. Both use the existing rest
friction coefficient of 0.30. The spacing flags clear and the solver reports
a direct Table 5 pass in every evaluated row.

| Highest Table 5 ratio | PUMP_A | PUMP_B |
| --- | ---: | ---: |
| Workbench, as modelled | 0.9043 | 0.7923 |
| Stress calculation including the zero-friction repeat | 0.9044 | 0.8961 |

The [regression](../web/tests/pump-routing.test.mjs) checks both pumps for
operating and sustained loads with installed and held support states. It
also runs `solveStress` with `options.frictionEnvelope` enabled. Discharge Fy
on PUMP_A governs. The default workbench solve gives 25.3% peak expansion
utilization, 22 L/s per pump, 34.34 m minimum NPSH margin and 0.187 m maximum
local loss across one pump's two connecting lines. The illustrative estimate
is $15,954 including eight $180 elbows, before foundation and steel changes.

No new proximity flags appear against the 91 reference members and catalog.
The full scan still flags 16 pipe-to-steel pairs and one instrument stem near
E12 on both layouts. Review these interfaces individually. The 1.4 m outward
motor probes clear with 50 mm side allowance, subject to the catalog limits
below. The example does not size the supports or foundations. Hot surfaces,
assumed tee details, a held contact warning, numerical conditioning and
second-order effects remain open. The Table 5 result covers the modelled duty
only. It does not establish suitability for construction.

## What the search measures

The example tests 54 combinations. It applies one common translation to one to
eight selected pumps. Choose a horizontal axis and a maximum travel. The study
tries half, three quarters and all of that travel, with paired 45° or 90°
elbows of centreline radius 1.5 × nominal diameter. On each affected pipe, a
45° offset consumes one transverse offset of axial space. A 90° offset consumes
none. The fraction of the remaining axial space at the pump is 50, 60 or 70%
at suction and 35, 50 or 65% at discharge. An axial resize needs no new elbows.
A separate **Move equipment…** command allows a single move with free angles
or a centred pair of standard elbows.

Straight lengths come from the trimmed centrelines, including the existing
downstream bend. The example uses 150 mm minimum clear straight length and
6 × DN from the suction flange to the first tangent. These are editable study
assumptions. KSB discusses how [inlet conditions](https://www.ksb.com/en-global/centrifugal-pump-lexicon/article/inlet-conditions-1116678)
depend on flow disturbances. Check the actual vendor drawing, inlet geometry,
slope, weld spacing, reducers and fitting take-outs separately. The study
does not predict inlet swirl, gas pockets, or field cut lengths.

The study rejects ambiguous connections, changed nozzle sizes, recorded
fittings or catalog assignments on the replaced runs, and analysis data it
cannot transfer. The original lumped loss coefficient stays on one run.
Each added elbow contributes one catalogue loss. The ordinary free-angle
editor still needs a manual loss review. Unmodeled valve losses and existing
lumped coefficients remain the analyst's responsibility.

Clearance uses the insulated lines, bends, obstacles, supplied component
bounds and visible steel. Old maintenance reservations stay in plant
coordinates. Where a motor envelope exists the study probes 1.4 m of
withdrawal in six plant directions with 50 mm side allowance. These are
geometric probes only. The study cannot establish that a motor can be
disconnected or lifted. Check the casing, valve bodies, bases, rigging,
operating access and maintenance path against the actual equipment. The
valve inventory stops at the first branch and does not prove valve orientation
or operability. A catalog symbol alone adds no hydraulic control.

## Reading the results

Of 54 patterns, 45 miss the geometric targets and three conflict with steel
members M78 and M82. Six reach the solver. The balanced layout moves the
pumps, their port supports and declared centres 2 m along +X. Each inlet has
965 mm of straight pipe after trimming. Each discharge has a 50% axial share.
The vessels, header and operating conditions stay fixed.

| Quantity | Original | Selected trial |
| --- | ---: | ---: |
| Maximum expansion stress / allowable, L4 | 116.8% | 23.4% |
| Highest pump Table 5 ratio | 160.718 | 1.559 |
| Worst loss on one pump's two connecting lines | 0.078 m | 0.173 m |
| Minimum selected pump NPSH margin | 34.39 m | 34.35 m |
| Network estimate including new elbow allowance | $11,548 | $15,206 |

The unusually high original nozzle loads are a consequence of this idealized
restrained example. They are not plant measurements. On the trial, operating
loads exceed Table 5. The Annex F ratio is 0.779 and **purchaser approval is
required**. Review the hot surface, tee assumptions, contact state and
numerical warnings separately. The example does not establish safe service.

The network verdict sorts first. Within each verdict, the study separates
pump and duty issues from cases requiring purchaser approval and cases within
Table 5. The four objectives are maximum expansion ratio, highest Table 5
ratio for the selected pumps, worst local head loss and estimated cost.
Balanced adds equally weighted, min–max normalized objectives within each
group. A constant column contributes zero. Cost is rounded to cents and the
other scores to eight decimals for sorting. A tie prefers a centred discharge.
Results are limited to the sampled patterns. The cost adds an editable
$180 per new elbow to the network estimate. It excludes installation labor,
relocated foundations, new structural steel and downtime.

The horizontal API 610 check now keeps operating and sustained rows together
across held and installed supports, conditions and friction repeats.
The detailed nozzle vectors correspond to the first case in `pumpChecks[].cases`. An unavailable
check takes priority, then a failure, an Annex F result requiring purchaser
approval, and finally a Table 5 result. Ratios break ties only when the decision
and acceptance basis both match. If two cases fail on different bases, the
first stays at the top and both remain in the case table. For example,
a cold Table 5 ratio of 0.757 must never hide an operating Annex F ratio of 0.744 with a Table 5 ratio of 1.487. The
[solver regression](../crates/piping-stress/tests/api610_nozzle_loads.rs),
[report tests](../web/tests/pump-routing.test.mjs) and
[browser replay](../web/tests/pump-routing-ui.test.mjs) exercise these paths.

Run the following after installing the web dependencies and Playwright Chromium.

```sh
cargo test --locked -p piping-stress --test api610_nozzle_loads
cd web
npm run build:wasm
npm run build
node --test tests/pump-routing*.test.mjs
```
