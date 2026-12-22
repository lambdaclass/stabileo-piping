# Riser with friction guides

This benchmark checks a pipe resting on one support and passing through two guides. It follows the pipe as it lifts, reseats, slides and reverses direction. The guides have clearance and friction on both sides.

The [contact solver](../crates/piping-stress/src/support_contact.rs) at `5c79d5c` matches all 196 pressure samples and both moving-guide histories. All four regressions found on `36d409f` run by default in the [Rust suite](../crates/piping-stress/tests/support_contact_reference.rs). The benchmark checks agreement with an idealized beam model. Physical validation and P0 102 remain open.

## Model

DN150 schedule 40 steel pipe filled with water, in the XZ plane. Supports act on the pipe centreline.

```text
          N5  upper guide   z = 5.5 m    friction 0.5
          |
          |
          N4  lower guide   z = 1.5 m    friction 0.5
          |
N1 ---N2--N3                N2 rest at x = 3 m, friction 0.3
anchor    corner at x = 4 m
```

| Input file | Load | Guide clearance per side | Guide movement (X, Z) |
|---|---|---|---|
| [pressure-guides.json](../experimental/support-validation/pressure-guides.json) | 0.1 to 8 MPa and back, twice. Constant 3.2 kN lift at N3 | 0.5 and 0.3 mm | Constant offsets of (0.8, 6) and (0.8, 1) mm |
| [moving-guides.json](../experimental/support-validation/moving-guides.json) | 21 to 101 °C and back, twice | 1.5 and 1 mm | Ramps with temperature to (−2, 8) and (−4, 8) mm |

The dimensions were chosen, using the reference alone, so that contacts open, close and reverse. They are not recommended clearances. The original pressure and moving-guide histories and tolerances were fixed before the first engine comparison. The regression inputs below were added after the first comparison.

## Independent calculation

[reference.py](../experimental/support-validation/reference.py) uses only the input file, pipe dimensions and beam theory.

1. Unit-load integrals give the displacement of the three supported points per unit force, and under weight. No stiffness matrix is assembled.
2. At each load step the rest is open, sticking or sliding either way (4 patterns). Each guide is open or does the same on either face (7 patterns). All 4 × 7 × 7 = 196 linear systems are solved.
3. **Exactly one distinct solution must satisfy every contact and friction inequality.** Otherwise the script stops.
4. Each face keeps its own friction origin. An open face follows the pipe. Sliding must dissipate energy.

[Its own tests](../experimental/support-validation/test_reference.py) check the flexibility against textbook cantilever formulas and the anchor against statics.

Both calculations assume linear beams, a rigid corner, small displacements and closed-end pressure elongation. Normal stiffness is 10⁴ × 3EI/L³, with L the pipe distance to the nearest support. Shear stiffness is μ times that value.

The engine solves a 3D frame with a Newton iteration, including the ±Y guide faces, which must stay open here. The reference is planar, so it cannot exclude out-of-plane solutions.

## Results

The pressure comparison covers both starting pressures at 8 and 16 steps per leg: every signed force component, relative motion, opening, friction limit and state on nine faces. Limits are 10⁻⁸ kN and 10⁻¹⁰ m.

| Check | Largest difference |
|---|---:|
| Pressure cycle, forces | 4.9 × 10⁻¹⁰ kN |
| Pressure cycle, motion | 8.7 × 10⁻¹⁴ m |
| Engine forces applied to the independent line, motion | 4.3 × 10⁻¹⁴ m |
| Moving guides, 8 steps per leg, normal force | 4.4 × 10⁻¹¹ kN |
| Moving guides, 8 steps per leg, normal travel | 5.1 × 10⁻¹⁵ m |
| Moving guides, 16 steps per leg, normal force | 2.7 × 10⁻¹¹ kN |
| Moving guides, 16 steps per leg, normal travel | 5.1 × 10⁻¹⁵ m |

The anchor force and moment from `solveStress` also match statics within 10⁻⁸ kN and kN·m at both pressures. `reviewLoadPath` does not output friction force, so the moving case compares normal force and sliding state only.

Selected steps of the pressure cycle, LOW to HIGH at 16 steps per leg. Each cell gives the state, then the force on the pipe along X and Z in kN.

| Step | Pressure (MPa) | Rest N2 | Lower guide N4 | Upper guide N5 |
|---:|---:|---|---|---|
| 0 | 0.1 | open | +X face, slide: +0.6036, +0.3018 | −X face, slide: −0.0246, +0.0123 |
| 1 | 0.59375 | reseated, slide: −0.0140, +0.0468 | +X, slide: +0.5504, +0.2752 | −X, slide: −0.0187, −0.0094 |
| 8 | 4.05 | slide: −0.1439, +0.4795 | +X, slide: +0.2635, −0.1318 | open |
| 16 | 8 | slide: −0.1086, +0.3621 | +X, slide: +0.1562, −0.0781 | +X, slide: +0.0125, −0.0062 |
| 17 | 7.50625 | slide: +0.0755, +0.2517 | +X, stick: +0.2268, +0.0097 | +X, slide: +0.0060, +0.0030 |
| 24 | 4.05 | slide: +0.0253, +0.0843 | +X, slide: +0.3826, +0.1913 | open |
| 32 | 0.1 | open | +X, slide: +0.6036, +0.3018 | −X, slide: −0.0246, +0.0123 |

Compare steps 8 and 24. The pressure is the same, but friction has reversed and the rest carries 0.084 kN instead of 0.480 kN.

**Adverse controls.** The same comparison rejects a reference that resets the friction origins at each reversal (0.161 kN, 4 wrong states). It also rejects an engine model with the upper clearance 10 µm too large (0.067 kN, 7 wrong states).

## Regressions

| Input | Before the fix (`36d409f`) | After the fix (`5c79d5c`) |
|---|---|---|
| [First load](../experimental/support-validation/defect-first-load.json) | The pressure cycle stopped at the first step. | The cycle matches the reference, including N4 sticking and N5 sliding at the first step. |
| [Moving guides](../experimental/support-validation/moving-guides.json) | The engine refused 22 of 32 resolutions. With 16 steps per leg, the first unloading step failed. | All 32 resolutions match. The maximum difference in normal travel is 1.6 × 10⁻¹⁴ m. |
| [Static friction](../experimental/support-validation/defect-static-friction.json) | The design solve passed with 1.03401 kN of shear at N4 against a limit of 1.00499 kN. | The normal reaction is 2.04754 kN. Both shear and limit are 1.02377 kN. All three support reactions match the reference. |
| [Load reversal](../experimental/support-validation/defect-friction-limit.json) | N4 was reported as sliding at step 12, with shear below the sliding limit. | N4 sticks at step 12. Normal motion, inferred normal force and contact states match throughout the history. |

The old displacement tolerance multiplied by the guide stiffness allowed force errors comparable to the reaction itself. The [revised acceptance check](CORE_2_PRESSURE_CONTACT.md#moving-guides-and-the-friction-limit) also bounds the force error relative to the reaction. When a direct solve stalls, the solver can restore friction in stages without advancing the physical slip origins.

## Random layouts

[holdout.py](../experimental/support-validation/holdout.py) varies dimensions, friction, clearances, guide movements and lift. Each layout runs one excursion with eight steps per leg. Seeds 0 through 1,199 are included. At a touching face within 10⁻⁷ kN of the friction limit, sticking and sliding may describe the same solution. The comparison still checks contact closure and motion.

| Outcome | Pressure before | Pressure after | Moving guides before | Moving guides after |
|---|---:|---:|---:|---:|
| Matches a unique reference | 551 | 556 | 616 | 639 |
| Refuses a unique reference | 5 | 0 | 9 | 0 |
| Returns a different state | 0 | 0 | 14 | 0 |
| Multiple reference solutions, results withheld | 5 | 5 | 0 | 0 |
| Multiple reference solutions, result with warning | 0 | 0 | 0 | 0 |

The largest force difference in the 556 pressure matches was 1.92 × 10⁻⁹ kN. The largest motion differences were 1.76 × 10⁻¹² m for pressure and 5.12 × 10⁻¹⁴ m for moving guides.

Five layouts admitted three distinct planar solutions each. All five histories were withheld and excluded from the agreement count. The [second-equilibrium search](CONTACT_AMBIGUITY.md) identified alternatives for [seed 283](examples/guide-friction-ambiguity.json) at step 0, seed 593 at step 8, seed 663 at step 4, seed 827 at step 6 and seed 841 at step 4. The benchmark verifies both printed vectors against the enumeration at the named support and step. It rejects any returned history for an ambiguous layout, even if accompanied by a warning.

Seeds 827 and 841 previously stopped at steps 4 and 3 respectively, while the planar solution was still unique. Restarting Newton with a different initial contact state at fixed slip history resolves those steps. An earlier refusal now fails the benchmark, even if a later step admits several equilibria.

## Reproduce

Run from the repository root with Python 3 and NumPy. The Python tests regenerate the reference in memory and compare it with the checked-in values. The Rust tests read those values directly.

```sh
python3 -B experimental/support-validation/test_reference.py
cargo test --offline --locked -j 2 -p piping-stress --test support_contact_reference -- --nocapture
cargo build --offline --locked -j 2 -p piping-api --bin piping-cli
python3 -B experimental/support-validation/holdout.py --sweep --jobs 4
python3 -B experimental/support-validation/holdout.py --count 1200 --jobs 4
```

Use `python3 -B experimental/support-validation/holdout.py --show 403` to print the [return-leg example](examples/guide-friction-boundary.json). Running `python3 -B experimental/support-validation/reference.py` rewrites [reference.json](../experimental/support-validation/reference.json).

## Limits

The tests cover planar beam behaviour. They do not cover curved fittings, spatial friction directions, line stops, a flexible rack, large rotations, measured guide loads or comparison with other piping software. The results apply to this sample.
