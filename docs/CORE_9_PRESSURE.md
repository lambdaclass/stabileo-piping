# Core 9 | What changes when pressure acts on the curved wall?

For [the two-elbow riser](examples/pressure-bend.json), Piping predicts the upper seat N5 lifts at step **13**. With a linear solid model of the pressurized wall and the same contact law, it lifts at step **7**. The difference persists across three solid meshes. Refining the beam discretization alone cannot resolve it.

**The pressure-cycle check remains open.** This study measures model sensitivity. Neither model is a plant measurement or an acceptance criterion. The default beam model and the design gates are unchanged. The pressure review warns about this limitation on models with bends.

## First recorded change of state

Pressure rises from 0.1 to 8 MPa and returns, twice, with 16 equal increments per leg. Step 0 includes weight and initial pressure, starting with zero slip. Each index is the first recorded sample in the new state. Changes occur somewhere within the preceding increment. The table uses millimetres relative to the fixed seat base.

| Pressure response | Elements | N5 lift | N5 reseat | N5 opening at step 16 | N5 X at step 16 |
| --- | ---: | --- | --- | ---: | ---: |
| Piping, eight chords per bend | Beam | 13, 45 | 20, 52 | 0.027604 | 0.265598 |
| Pressure on the bore and end thrust | 1,152 | 7, 39 | 26, 58 | 0.156613 | 0.818381 |
| Same, finer surface | 2,304 | 7, 39 | 26, 58 | 0.156332 | 0.817330 |
| Same, two layers through the wall | 4,608 | 7, 39 | 26, 58 | 0.156305 | 0.817423 |
| Uniform free strain on the 4,608-element compliance | Control | 13, 45 | 20, 52 | 0.024589 | 0.282563 |

In the control only the free pressure response changes. The two runs share the solid compliance, weight response, seat springs and friction algorithm. Replacing the wall pressure response by uniform closed-end elongation recovers the beam transition indices. At 1 MPa the free N5 displacement in X is about 0.0772 mm under spatial pressure and 0.0104 mm under uniform strain. This isolates a major source of sensitivity on this geometry. It does not assign the difference uniquely to a specific elbow mechanism.

## Calculation and controls

- [CalculiX 2.24 input generator](../crates/piping-stress/tests/data/ccx_cycle.py) sweeps C3D20R bricks through the straight portions and two quarter circles. The three meshes use 8, 12 and 12 elements per bend, 24, 32 and 32 around the circumference, and 1, 1 and 2 through the wall. A 288-element trial changed a transition by one sample and is excluded from the three-mesh comparison.
- The inlet ring is clamped. The steel carries an equivalent body density for pipe and liquid weight. Uniform internal pressure acts on the bore. The free end receives pressure times bore area distributed axially over the annulus. A separate 3 m straight-tube check requires the axial extension to agree within 1% with the closed-end elastic strain and bounds spurious transverse movement.
- CalculiX supplies eight linear responses per mesh. Six unit loads give the coupled translational compliance of N2 and N5. The same ring weights distribute forces and average motion. The generator checks reciprocity and positive definiteness. The last two solves supply gravity and the response per MPa. The solid compliance is linear, whereas Piping adjusts flexibility with pressure.
- The [independent Python contact calculation](../crates/piping-stress/tests/data/pressure_3d.py) enumerates open, stick and slide combinations at the two seats and checks the Coulomb projection. CalculiX does not solve nonlinear friction here. The control uses the same axial strain formula as Piping. The calculations share the penalty law, friction coefficients, zero-slip initialization, sampling and the previous free position at reseating. The solid uses exact centreline lengths for the penalty law. The beam uses chord lengths.
- The [Rust test](../crates/piping-stress/tests/pressure_cycle/bend.rs) checks all 65 samples at both seats. Against the finest solid, component differences on the other two solid meshes stay below 1 µm in motion, 2 N in normal force and 0.5 N in shear. The beam discrepancy is pinned separately so an unexpected change triggers investigation. Passing this regression does not establish agreement between solids and beams.

## Reproduction

Run from the repository root with Python 3, NumPy and an absolute path to CalculiX. The test only reads the [frozen histories](../crates/piping-stress/tests/data/ccx_cycle.json). The final record uses zero as a sentinel for the uniform-strain control on the finest mesh.

```sh
OMP_NUM_THREADS=2 OPENBLAS_NUM_THREADS=1 python3 -B crates/piping-stress/tests/data/ccx_cycle.py /path/to/ccx > /tmp/ccx_cycle.json
cargo test --release --locked -p piping-stress --test pressure_cycle bend::
```

## Core 9.1 | Independent solid and sensitivity study

A second [solid calculation](../crates/piping-stress/tests/data/solid_cycle.py) uses 27-node quadratic bricks, a single quadratic layer through the wall, 3 × 3 × 3 integration and a sparse direct solve. It assembles its own geometry, elasticity, gravity, bore pressure, end thrust and six unit ring loads. Checks cover the resultant and moment of pressure at the inlet, a straight closed tube with radial freedom, stiffness equilibrium and reciprocal seat flexibility. Both solid studies use the **same** Python friction enumerator. Agreement tests the linear pressure response and its effect on the recorded contact states. It leaves the contact law itself unvalidated.

The 2,304-element quadratic model and the 4,608-element CalculiX model agree on all **130 seat states** (two seats × 65 samples). Across the two seats the largest absolute component differences are 1.82 µm in displacement, 7.71 N in normal reaction and 2.32 N in shear, rounded up. At step 16 the N5 openings are 0.156705 and 0.156305 mm respectively. Before applying seat reactions the X response of N5 is 0.077204 and 0.077220 mm/MPa. The quadratic model also gives a transverse displacement gradient of about 46.7 µm/m per MPa over the middle half of the straight riser.

| Quadratic mesh, nominal radius | First lift and reseat, 16 increments per leg | Same, 32 per leg | Opening at 8 MPa, mm |
| --- | --- | --- | ---: |
| 576, clamped inlet | 6 and 27 | 12 and 53 | 0.160144 |
| 1,440, clamped inlet | 7 and 26 | 13 and 52 | 0.157354 |
| 2,304, clamped inlet | 7 and 26 | 13 and 52 | 0.156705 |
| 1,440, inlet free to expand radially | 7 and 26 | 13 and 52 | 0.155062 |

With radial freedom, the inlet stays in its plane and tangential motion is blocked at the four quadrants. The coarsest mesh moves the observed transitions by one sample. Allowing radial motion at the inlet reduces the opening by 2.292 µm on the 1,440-element mesh without moving the sampled transition brackets. At 32 increments per leg the two finer clamped meshes first lift between 3.0625 and 3.309375 MPa, while Piping lifts between 6.271875 and 6.51875 MPa. These brackets describe this discrete path and do not locate an exact event.

### Radius sweep

Both centreline radii change together at fixed tangent intersections. The inlet is clamped and the wall mesh has 1,440 elements. The last three columns give N5 opening in mm at the first 8 MPa sample. The control substitutes uniform free strain in the quadratic solid, retaining each radius's own compliance and weight response.

| Radius, mm | Solid first lift and reseat, 16 per leg | Same, 32 per leg | Wall pressure | Piping | Uniform control |
| ---: | --- | --- | ---: | ---: | ---: |
| 160.0 | 6 and 27 | 12 and 53 | 0.182460 | 0.026286 | 0.024387 |
| 228.6 | 7 and 26 | 13 and 52 | 0.157354 | 0.027604 | 0.025735 |
| 350.0 | 8 and 25 | 15 and 50 | 0.119881 | 0.026693 | 0.025951 |

Piping gives steps 13 and 20 for all three radii at 16 increments per leg and 26 and 39 at 32. All three uniform controls reproduce the first pair. Changing the inlet restraint, radius or increment count did not remove the discrepancy on these cases. A single multiplier fitted at one radius would miss the variation in opening.

Regenerate the [quadratic histories](../crates/piping-stress/tests/data/solid_cycle.json) with NumPy and SciPy. The generator writes results to standard output and progress to standard error. The Rust tests use frozen results and require neither Python nor CalculiX.

```sh
OPENBLAS_NUM_THREADS=1 VECLIB_MAXIMUM_THREADS=1 python3 -B crates/piping-stress/tests/data/solid_cycle.py > /tmp/solid_cycle.json
cargo test --release --locked -p piping-stress --test pressure_cycle bend::
```

The next check should compare measured seat motion and bend rotations under pressure with both predictions. No solid stress recovery, contact patch stress, geometric nonlinearity or cyclic fatigue rating is inferred from the ring response.

## Core 9.2 | Transfer of an isolated elbow rotation

[Experimental comparison in the viewer](VIEWER_12_BENDS.md) · [Single-elbow model](../crates/piping-stress/tests/data/elbow_opening.py) · [Virtual work check](../crates/piping-stress/tests/data/opening_work.py)

**An independently supplied rotation recovers the sampled N5 transitions on this riser. Normal forces still differ.** The default pressure cycle, stress checks, model and approval criteria are unchanged. No default angle is inferred from the radius.

### Rotation input

A separate Q2 specimen has one quarter turn, the same steel and pipe section, and tangent intersections 1 m from each end. The inlet may expand radially. Bore pressure and closed-end thrust act at 1 MPa. The fit uses the pressure-only displacement columns. No second bend, seat reaction, gravity deflection or observation from N5 enters the fit. For a turn from +X to +Z, we sum the slope of Z motion along the inlet and X motion along the outlet. A positive sum means the bend turns less. The linear fits use ring averages over 0.50 to 0.75 m from the tangent intersection on both straight legs.

The [frozen rotations](../crates/piping-stress/tests/data/elbow_opening.json) come from 512 and 1,536 quadratic elements. Both bends in the offset riser receive the finer coefficient for their radius. This transfer assumes that a free, isolated elbow represents the pressure-induced rotation inside the assembled system. The comparison tests that assumption for one geometry family.

| Radius mm | Coarse µrad/MPa | Fine µrad/MPa | N5 opening, base mm | With rotation mm | Two-elbow Q2 mm | First open / closed steps at 16 and 32 increments per leg |
| ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 160.0 | 48.359015 | 48.056648 | 0.026286 | 0.173556 | 0.182460 | 6 / 27 and 12 / 53 |
| 228.6 | 46.763694 | 46.677356 | 0.027604 | 0.151925 | 0.157354 | 7 / 26 and 13 / 52 |
| 350.0 | 45.513143 | 45.528731 | 0.026693 | 0.115639 | 0.119881 | 8 / 25 and 15 / 50 |

Apertures are sampled at the first 8 MPa peak. The comparison uses the 1,440-element, clamped-inlet Q2 riser at each radius. The transition indices apply to both the prescribed rotation and that Q2 reference. Both cycles are checked. The openings with rotation remain below the Q2 openings. At the nominal radius the 4,608-element CalculiX result is 0.156305 mm. All 130 seat states match that reference, yet the maximum absolute component differences are **0.2250 kN normal, 0.0675 kN shear and 22.94 µm displacement**. The prescribed turn changes the free motion but leaves the beam compliance, chord geometry and contact law intact. The two numerical references share the test-side friction calculation. Measured motion, forces and rotations remain open.

### Command and scope

For the network in [pressure-bend.json](examples/pressure-bend.json), use the following command fields in place of the design command and its options. Retain the network.

```json
{
  "command": "reviewPressureCycle",
  "fromCondition": "LOW",
  "toCondition": "HIGH",
  "stepsPerLeg": 16,
  "cycles": 2,
  "bendOpenings": [
    {"nodeId": 3, "microRadPerMpa": 46.677356},
    {"nodeId": 4, "microRadPerMpa": 46.677356}
  ]
}
```

Omit the optional array for the ordinary result. Each entry names one generated smooth bend, with a unique node ID and a finite positive slope. The experimental small-rotation limit is 0.01 rad per bend at peak pressure and the opening must remain below the original turn. This is a numerical guard, not a code limit. No other bend receives a rotation.

The [alternate load path](../crates/piping-stress/src/pressure_cycle/opening.rs) starts with fresh contact memory. At each sample it distributes minus the prescribed opening about the oriented normal over the total chord length. The local bending gradients represent initial curvature. Their uniform strain component is zero, preserving the single closed-end elongation. The engine uses the element's actual bending stiffness. The optional output `bendOpeningStudy` contains the coefficients and aligned pressure and contact samples only. All wall stresses, ranges, motion plots and mesh comparisons remain those of the base path.

The [independent history](../crates/piping-stress/tests/data/opening_work.json) uses virtual work. The two free rotations contribute a displacement at N5 given by each rotation vector crossed with the lever from the length-weighted chord midpoint to N5. The [tests](../crates/piping-stress/tests/pressure_cycle/bend.rs) compare all signed components, rotate the model, reverse the pressure order, reject invalid inputs and verify that the base path is unchanged.

```sh
python3 -B crates/piping-stress/tests/data/elbow_opening.py > /tmp/elbow_opening.json
# The next script reads the checked-in isolated elbow coefficients.
python3 -B crates/piping-stress/tests/data/opening_work.py > /tmp/opening_work.json
cargo test --release --locked -p piping-stress --test pressure_cycle bend::
cargo test --release --locked -p piping-api --test bend_opening
```
