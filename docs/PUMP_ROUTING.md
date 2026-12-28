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
eligibility tier of the two controls ranking. Expansion and nozzle scores use the larger
ratio from the two solves. The EXP column shows this maximum. Head loss
and cost come from the as-modeled solve. **Apply trial & solve** keeps the entered friction.
With **Require rack beams** off, this search samples a finite set of positions and does not locate bearing steel
or check shoe clearance, structural capacity or foundations. Review the
proposed seats before using a layout. The saved example below uses slightly
different bend positions.

## Require a beam under each suction rest

The 91-member station frame has no suitable bearing steel beneath the suction
offsets. Try the joint search above with **Require rack beams** on. It returns
no layouts. For a second run, open the [proposed low frame](examples/pump-rack-low.frame.txt)
under **Structure** before starting the study. This example adds two illustrative
columns M92 and M93 and a transverse beam M94 to the same station. The added
steel is a proposal, separate from the original installation.

Repeat the two-pump search with **Require rack beams** enabled and **Gap ≤ mm**
set to 200. Keep the frame visible at its original placement. In the reference run,
12 of 72 layouts reached the comparison table. **Balanced** selected a 3 m move
along −X, a 70% inlet share and a 20% outlet share. The rests sit 35% of the way
from the header along the two new offsets, directly above M94 at x = 2.45 m.
The pipe centerlines are at z = 1 m. Subtracting 84.15 mm of pipe radius,
50 mm of insulation and 760 mm of flange elevation leaves 105.85 mm.
Reducing the gap limit to 100 mm eliminates every layout. Peak expansion was
25.4% and the highest Table 5 ratio was 91.9% as modeled and 89.1% with μ = 0.
The 16,024 USD estimate excludes the new steel, foundations and shoe fabrication.

The beam search replaces fractional sampling. It needs one rest per selected
pump on a horizontal X or Y offset. It uses the visible, placed rack and only
horizontal transverse members with unrotated H, I, rectangular or RHS sections.
Each seat must clear the beam ends by the insulated pipe radius and leave both
the minimum straight length and at least one insulated radius beyond each bend
tangent. The top elevation comes from the member profile in the placed model.
The gap must meet the 50 mm clearance floor and the entered upper limit.
An intervening rack member box blocks the vertical bearing line. The search
samples up to eight combinations per geometry in station order. Each geometry
excluded before generating seat combinations counts once. A selected triangle
marks a proposed seat and the teal line marks the beam top.

Use **Pipe → beam** to inspect simultaneous forces for one condition, load case,
support basis and friction setting. In OPE1, operating forces on M94 at N40
and N41 are (+0.486, −0.325, −2.002) and (+0.486, +0.325, −2.002) kN.
These are forces exerted by the pipe at its centerline, in global XYZ, opposite
the support reactions. **Study JSON** records the placed axes and top elevations
in `bearingStudy.beams`, member IDs and gaps in each row's `rests[].bearing`,
and signed vectors in `metrics.seatLoads` and `frictionless.seatLoads`.
Keep operating, installed sustained and available held sustained vectors separate.
Account for eccentricity when moving loads to a member axis.

Open the member row to see the moment diagram for the selected case.
The diagram isolates a simply supported beam between the declared start
and end. It includes only vertical forces from the new seats. For a downward
load P at distance x on a span L, the end reaction is P·x/L and the start
reaction is P·(1−x/L). Signed moments are linear between load stations.
The highest absolute ordinate over the supports and stations gives peak
bending. In the example, two operating loads of 2.002 kN act 0.59 m from
each end of a 3.80 m span. Each reaction is 2.002 kN and the peak is
1.181 kN·m. The [beam tests](../web/tests/pump-seat-beam.test.mjs) include
uplift, reversed beam orientation and incomplete simultaneous sets.

**Lowest beam |M|** orders eligible layouts by peak absolute bending over
the new seats' beams, operating and installed sustained cases, conditions
and both friction settings. **Balanced** keeps the four existing objectives.
Held sustained cases are available for inspection when recorded at every
seat on a beam. An incomplete set has a null span in the JSON. This
calculation excludes self-weight, existing loads, lateral forces, moments,
frame continuity and feedback to the pipe. Use a structural model for those.

Applying a layout adds ordinary pipe rests. The beam placement remains a
session reference. Check shoe dimensions, local bearing, connection details,
steel capacity, foundations and maintenance access independently. **Solve portal**
keeps the pipe reactions fixed. **Solve feedback** returns the operating seat
movements to the pipe and recomputes the reactions.

### Compare the beam with a 3D portal

In the low-frame example above, keep the **Balanced** winner, choose
**OPE1 · OPE** in **Pipe → beam**, then click **Solve portal** under M94.
The plot shows the signed crossbeam bending moment about local y from the
start of M94 to its end, with sagging positive. The three numbers are peak
absolute values. Only the first enters the beam ranking.

| Load and structural model | Peak bending (kN·m) | Location |
| --- | ---: | --- |
| Vertical forces on the simple span | 1.181 | Between N40 and N41 |
| Same vertical forces on the portal | 0.790 | Both knees, hogging |
| Full XYZ forces on the portal, with eccentricity | 0.730 | Both knees, hogging |

The placed file supplies member geometry. It does not specify the stiffness
and boundary conditions needed to analyze the whole station. The button is
available for an isolated horizontal beam with one vertical column at each
end, identified by shared node IDs. All three members need unrotated,
constant I/H sections with explicit dimensions. The linear 3D model assumes
fixed bases, rigid knees, E = 200 GPa, ν = 0.30, sharp corners and thin-wall
Saint-Venant torsion. It omits warping restraint, steel weight, existing loads,
foundation flexibility, second-order effects and feedback to the pipe.
Check the solver warnings before interpreting displacements. These moments
do not establish steel, shoe or connection capacity.

The calculation splits M94 at each seat and applies the force at the beam
axis with a couple **r × F**. The rigid arm **r** reaches the pipe centerline,
0.36 m above the beam axis here. A couple causes a jump in the moment diagram.
At N40 the combined case gives 0.220 mm global X movement at the beam axis.
Rotation adds 2.445 mm at pipe elevation, giving **2.665 mm**. This estimate
is sensitive to the assumed torsional stiffness and the idealized rigid arm.

Open **Base moments and balance** for global reactions and solver notes.
Both portal solves must satisfy the engine equilibrium check and a relative
residual of at most 10⁻⁶. An independent sum of the original pipe forces
and base reactions about the first base must close within 10⁻⁶ kN and
10⁻⁶ kN·m per component. The [portal tests](../web/tests/pump-portal.test.mjs)
also check symmetric bending and deflection by slope-deflection, twist under
transverse loading and invariance under a quarter turn of the installation.

**Study JSON** saves the current comparison in `bearingStudy.selectedPortals`.
Each entry includes the case, friction setting, section properties, supports,
seat forces, movements, reactions and both diagrams alongside the simple span.
To reproduce either solve, call `solve_3d({ ...entry.frame, loads: entry.combined.loads })`
or substitute `entry.vertical.loads`. Changing the selected layout or load basis
clears the comparison. Solve again before saving a different case.

### Return portal movement to the pipe

With **OPE1 · OPE** and the same portal selected, click **Solve feedback**.
This study requires one operating condition and all new rests on one isolated
portal. Run it separately for the modelled friction and μ = 0. It moves the
new seats in operation only. Other restraints keep their specified movements
and the sustained seat positions stay fixed. A smooth rest can slide freely
in both horizontal directions.

The low-frame example takes 12 pipe solves with friction, including replay.
Each seat moves +0.880 mm along global X. At each seat, the X force on the
beam falls from +0.504 to +0.161 kN. Meanwhile the global suction moment Mz
on pump E4 changes from −0.795 to −1.066 kN·m and E6 mirrors it. Those moments
are on the held support basis. The peak operating Table 5 ratios still round
to 91.9% and 80.5%. A change in nozzle load can be significant even when
another component continues to govern.

The preliminary portal comparison uses the reported OPE reactions. Feedback
needs the unscaled forces for mechanical equilibrium. It undoes the reporting
modulus adjustment around held SUS (common SUS when there is no split), with
zero cold spring, then reverses the sign for pipe loads on the beam. This
gives an initial global X movement of 2.765 mm at N40 before feedback.
API 610 comparisons retain the solver's reported nozzle loads.

Each iteration solves the nonlinear pipe with prescribed seat movements and
returns the resulting loads to the linear portal, including arm eccentricity.
An inverse Broyden update targets agreement at pipe elevation. Once the
maximum movement mismatch reaches 10⁻¹⁰ m, a fresh solve uses the portal's
actual movements. The replay must reproduce the interface forces within
10⁻⁶ kN and movements within 10⁻⁹ m per component. The study rejects incomplete
cases and stops after at most 32 solves. These tolerances measure numerical
agreement only. Check the contact margins and the portal assumptions above
before using the comparison. Feedback leaves ranking and **Apply** unchanged.

**Study JSON** includes `bearingStudy.selectedPortals[].feedback` with the
initial and replayed loads, seat contacts, pump cases, diagrams, convergence
history and solver notes. The [feedback tests](../web/tests/pump-rack.test.mjs)
check the smooth case against a scalar force–displacement intersection, a
lifted seat beside a loaded seat, and replay of the signed nozzle loads.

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

## Compare losses at different temperatures

**Lowest head loss** sorts within the same review group. For each pump, add the
absolute head loss in each suction and discharge pipe, in metres of the
liquid in that pipe. The largest pump total governs. Study JSON records this
definition in `lossBasis` and lists the trials in the displayed order.
The sort never changes an individual design verdict.

The hydraulic solver reports a signed head difference on a common reference
density. For a pipe rising by Δz metres, let s be the pipe density divided by
the reference density. The signed loss in metres of local liquid is
`(ΔH_ref − (s − 1) Δz) / s`. This includes wall friction and fittings.
With constant properties the result is ΔH_ref. A missing fluid state in a
property-based path leaves the comparison incomplete. This ranking does
not predict pump power or cost of operation.

To reproduce the [browser test](../web/tests/pump-routing-loss-ui.test.mjs),
use the public pump-to-vessel example with the water model at 32 °C and
set E7 and E9 to 120 °C. Select E4 and E6, +X travel up to 1000 mm,
45° elbows and 70% inlet share. Compare the 750 mm move with 35% outlet
share (0.14044 m) to 1000 mm with 50% outlet share (0.14202 m).
Both fail the network checks. The [independent comparison](../web/tests/pump-routing-loss.test.mjs)
reconstructs each pipe loss from nodal pressure difference divided by local
specific weight minus the elevation rise. It checks that each new elbow is
counted once even when all three pieces inherit the same temperature.

A transverse move splits each affected pipe. Remove a layout strainer from
that pipe first and check its location again afterwards. An axial move can
retain the strainer if it fits between the remaining faces or tangencies.
Review maintenance access at the new position.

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
node --test tests/pump-routing*.test.mjs tests/pump-rack*.test.mjs
```
