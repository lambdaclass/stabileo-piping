# Core 11 | Numerical validation protocol

These are engineering regression targets for this study. They grant no design approval. Keep the same thresholds when a run fails. Compare signed components at shared samples, retaining the ordering of both excursions. Do not fit any coefficient to the new cases.

* Rerun CalculiX 2.24 on the straight tube and 1,152 / 2,304 / 4,608-element solid meshes. Require the straight closed-end strain within 1%, finite flexibility, reciprocity within 1e−9 m/kN, positive definite seat compliance, and agreement with the stored contact histories within 1e−6 kN and 1e−9 m, including all contact states.
* Add 6,144 elements (16 subdivisions per bend, 32 around the circumference, two through the wall). Compare with 4,608 elements on the nominal riser. Test the nominal radius of 228.6 mm and two more radii of 180 and 310 mm. For the 160-element harmonic wall vs fresh 6,144-element solid, target at most 5 N absolute difference at either seat in any force component, 0.5 µm in opening and identical state at every one of the 130 seat samples per geometry. Apply the same targets to the two solid meshes on the nominal riser. Compare 16 vs 32 pressure increments and adaptive stepping (local 0.1 N) against 4,096 increments on each harmonic wall. Target less than 1 N normal difference for adaptive stepping, lower cost than 256 uniform increments, and unchanged sampled states.
* Compare the actual production pressure command (two cycles, 16 steps per leg) with the fresh solids at all three radii. Separately check the optional prescribed-turn replay with the previously published nominal rotation at the nominal radius. Require each seat's maximum normal error to stay within 5% of its own reference peak, the maximum opening difference within 10 µm, and matching sampled contact states. This comparison can fail even if the numerical reference models agree.
* For vertical pumps, compare the two published rounded examples and their separate SI catalog replays. Use 0.1 MPa or 10 psi absolute tolerance for rounded examples. For catalog replays require matching sides of the principal stress threshold and flag any deviations above 5% from the printed examples. Test 2,048 additional simultaneous load pairs (seed 6102026), including both families and all support arrangements. Require independent tensor and projection checks within 1e−9 times max(1, magnitude) and zero classification mismatches. Exercise the component and stress boundaries separately.
* For dynamics use the existing 5% per-support criterion. Any missed discrepancy blocks promotion. Keep false alarms separate. For randomized contact require matching states without retries and agreement within 1e−7 kN and 1e−10 m for all 48 new paths. The detailed protocols accompany the individual studies.

## Results · 20 December 2026

**The production beam pressure path failed the comparison at all three radii.** The two wall implementations met the reference targets. The numerical differences here compare mathematical models. CalculiX supplied small-strain elasticity, gravity and closed-end pressure responses. A Python contact enumerator applied ring-average loads and friction to those responses. The harmonic wall used its own elastic assembly, condensation and projection contact solver. They share the support idealization. There are no physical measurements in this comparison.

### Wall contact in the application

The [opt-in wall history](CORE_11_PRESSURE.md#running-3d-wall-contact) runs in Rust/WASM on the actual network. It uses no stored influence vectors, fitted rotation or reference reactions. The references use the solid fields with an independent Python contact enumerator. Both methods idealize the supports as ring averages with penalty and friction. Apply both targets above, including 5 N on each component, 0.5 µm on opening and no state mismatches. Compare every simultaneous sample on the requested 16- and 32-increment grids.

| Lower / upper radius (mm) | Axial elements | Max component error, N (16 / 32) | Max gap error, µm | Mismatched states (both grids) |
|---|---:|---:|---:|---:|
| 180 / 180 | 100 | 0.108 / 0.108 | 0.0646 | 0 / 388 |
| 228.6 / 228.6 | 95 | 0.085 / 0.085 | 0.0455 | 0 / 388 |
| 310 / 310 | 87 | 0.109 / 0.112 | 0.0341 | 0 / 388 |
| 190 / 275 | 95 | 0.214 / 0.214 | 0.0503 | 0 / 388 |

The fourth geometry was added after implementation. It reverses the pressure history (HIGH to LOW and back), changes friction to 0.18 and 0.42 and uses fresh 6,144-element CalculiX fields. The worst per-seat normalized normal error across the eight runs was 0.034% rounded up. The nominal N5 value at step 58 was 3.511 N from the wall, 3.522 N from the reference and 147.27 N from the beam. The 1,552 samples include repeated excursions and nested grids. Agreement on equal grids does not validate the physical support law, time of contact transition, stresses or other geometries.

### Adaptive pressure increments

The [dense-grid comparison](../crates/piping-stress/tests/data/validate_adaptive.py) uses 4,096 uniform increments per leg on the CalculiX elastic fields. SciPy solves a projection problem for each contact update, independently of Rust. The replay carries friction through two complete cycles. It compares the WASM samples by pressure, direction, step and node ID. The absolute targets are less than 1 N normal error for adaptive stepping, at most 5 N in any force component, 0.5 µm opening and no mismatched states. The original uniform path retains its own comparison at the same grid density.

Each cell pairs results for 16 and 32 requested increments per leg. Differences are maxima over the shared samples and supports. The first four lines use two rests. The [last case](examples/pressure-three-rests.json) adds N6 with friction 0.20 on the vertical leg at 0.75 m. The solid reference has 6,144 elements.

| Radius or model | Uniform vs dense, N | Adaptive vs dense, N | Adaptive solves |
|---|---:|---:|---:|
| 180 mm | 24.107 / 16.615 | 0.210 / 0.210 | 2,208 / 2,240 |
| 228.6 mm | 23.812 / 16.501 | 0.247 / 0.269 | 2,203 / 2,210 |
| 310 mm | 24.564 / 17.287 | 0.305 / 0.312 | 2,298 / 2,280 |
| 190 / 275 mm, reversed | 2.984 / 7.376 | 0.892 / 0.889 | 4,288 / 4,225 |
| Three rests | 6.432 / 4.457 | 0.990 / 0.990 | 3,378 / 3,320 |

All 2,134 sampled contact classifications agreed. The largest adaptive component difference was 0.991 N rounded up and the largest opening difference was under 0.065 µm. The dense history requires 16,385 contact solves. The counts for adaptive stepping include trials, with a single initial application of weight and pressure. They exclude elasticity and the separate uniform histories.

The three-rest model initially differed by 2.023 N with 102 axial elements. Refining straight runs and elbows to 282 elements reduced that difference to 0.991 N rounded up. Against 9,216 and 12,288 solid elements the maximum discrepancies over both grids were 0.806 and 0.912 N rounded up. This case guided mesh selection and leaves very little margin to the 1 N target. Separately, the Rust dense-grid test holds the elastic fields fixed to isolate the integrator. At 16 output increments per leg the maximum normal differences were 0.1951 N on the nominal two-rest case and 0.0975 N with three rests, both rounded up. These are numerical checks on a shared idealization. These five riser cases use unbranched lines. Measured seat loads remain unavailable.

### Flexible tee comparison

The wall option in the application uses continuous solid intersections by default on branched lines. The [comparison protocol and results](CORE_11_TEE_SOLID.md) cover the live WASM path, independent CalculiX meshes and separate contact replays. The rigid checks below explicitly request `wallTeeModel: "rigid"`.

### Rigid tee comparison

**Scope of the result.** The [continuous solid tee](CORE_11_TEE_SOLID.md#support-reactions)
changes the sign of a friction component at N4. The maximum discrepancy is
119.52 N. Agreement below applies only to tubes joined by rigid rings.

The [independent CalculiX model](../crates/piping-stress/tests/data/ccx_branch.py) uses separate quadratic solid meshes with linear constraint equations tying three end sections to six shared degrees of freedom at each tee. The horizontal, unequal and inclined tees use 1,152 and 6,144 C3D20R elements. The [double tee](examples/pressure-double-tee.json) has a free run end and uses 1,920 and 10,240 elements. Each mesh supplies six unit force responses, self-weight including contents and a closed-end pressure response. The largest absolute entry change divided by the peak magnitude in the fine field stayed below 0.133% across the four geometries. All compliance matrices passed reciprocity and positive definiteness checks. The Rust test checks every signed entry against the [fine fields](../crates/piping-stress/tests/data/ccx_branch.json), including loads transferred between branches. The maximum field discrepancy was below 0.030% by the same measure, against a 0.2% limit.

The [contact replay](../crates/piping-stress/tests/data/validate_branch.py) compares the actual WASM uniform history against active-set enumeration on the same grid and the adaptive history against a separate 4,096-increment-per-leg replay. Both comparisons use 16 and 32 output increments per leg over two cycles, starting at 0.1 MPa. The table gives the largest absolute differences across both grids. Component differences include both horizontal friction components and normal force.

| Case | Peak pressure (MPa) | Uniform component (N) | Adaptive component (N) | Adaptive normal (N) | Adaptive opening (µm) |
|---|---:|---:|---:|---:|---:|
| Horizontal | 8 | 0.00727 | 0.11822 | 0.00326 | 0 |
| Unequal, reversed branch | 8 | 0.00717 | 0.07745 | 0.00242 | 0 |
| Inclined | 8 | 0.08863 | 0.18405 | 0.18405 | 0 |
| Inclined with lift | 12 | 0.10462 | 0.20142 | 0.20142 | 0.02630 |
| Double tee | 8 | 0.06503 | 0.34891 | 0.00824 | 0 |

All 1,940 seat samples matched the expected contact state in each comparison. Both comparisons met the 5 N component and 0.5 µm opening targets. Adaptive normal forces also met the separate 1 N target. On the [inclined tee at 12 MPa](examples/pressure-tee-lift.json), N4 first opens at sample 15 and reseats at sample 18 on the 16-increment grid. On the double tee the two rests have different slip states at sample 18.

Of 16,385 samples per dense history, the SciPy projection could not find an admissible root at two samples each on the horizontal and 8 MPa inclined cases. Active-set enumeration resolved those four steps at the same pressure from the previous slip state. All other dense steps used projection. The two output grids share each dense reference. The five paths cover four geometries. All use a rigid idealization of each junction and the same contact law. These checks do not validate weld stresses, local fitting compliance, actual seat loads or transition times between samples.

The [scale study](CORE_11_SCALE.md) also exercises eight simultaneous contacts across seven rigid junctions. Its [workbench probe](CORE_11_SCALE.md#workbench-with-3d-navigation) changes the 3D view while computing the wall history.

### Production beam compared with 6,144 solid elements

Each percentage is the largest absolute normal-force difference at corresponding times divided by that seat's maximum reference force over the history. It is not a difference between two peaks. The two legs of each of two excursions give 65 samples at 16 increments per leg. The follow-up at 32 increments gives 129 samples. Both calculations start each replay at the low pressure with zero prior slip. The follow-up uses the same solid influence fields and twice as many contact increments.

| Radius (mm) | Path | Increments | N2 (%) | N5 (%) | N5 opening difference (µm) | N5 state mismatches |
|---:|---|---:|---:|---:|---:|---:|
| 180 | Base | 16 | 9.71 | 56.22 | 146.43 | 32/65 |
| 180 | Base | 32 | 9.71 | 56.58 | 146.43 | 63/129 |
| 228.6 | Base | 16 | 9.66 | 55.34 | 128.66 | 27/65 |
| 228.6 | Base | 32 | 9.66 | 55.30 | 128.66 | 58/129 |
| 228.6 | Prescribed turn | 16 | 9.66 | 6.44 | 4.34 | 0/65 |
| 228.6 | Prescribed turn | 32 | 9.66 | 6.42 | 4.34 | 0/129 |
| 310 | Base | 16 | 9.57 | 49.72 | 103.42 | 27/65 |
| 310 | Base | 32 | 9.57 | 50.18 | 103.42 | 53/129 |

All N2 states agree. At the nominal radius, the largest N5 normal difference in the base history is 143.745 N at step 58. The beam gives 147.27 N and the solid reference gives 3.52 N. Applying the prior isolated-elbow estimate of 46.677356 µrad/MPa at both elbows recovers all sampled classifications but still leaves a 225.05 N difference at N2. Doubling the increments does not resolve this gap. No coefficients were tuned. Keep the network approval restriction and examine the free gravity response and compliance separately, as in the [response split](CORE_10_PRESSURE.md).

### Numerical controls

The straight-tube strain control passed. All three original CalculiX 2.24 meshes and the uniform-strain control reproduced every exported reaction, motion and classification. Increasing the nominal solid mesh from 4,608 to 6,144 elements changed the largest force component by 0.1572 N and the opening by 0.04252 µm with unchanged states. That comparison only refines the axial direction.

The first two numeric columns below compare a locally refined 160-element harmonic wall with fresh CalculiX fields at 16 increments per leg. The remaining columns compare pressure grids **on that same harmonic wall** with 4,096 uniform increments per leg at 65 common samples. Adaptive counts include rejected trials. All 390 sampled seat classifications matched across the three wall comparisons. All three adaptive runs met the 1 N target, with little margin at 180 mm.

| Radius (mm) | Largest force difference (N) | Opening difference (µm) | Normal difference at 16 / 32 / 256 (N) | Adaptive normal difference (N) | Adaptive solves |
|---:|---:|---:|---:|---:|---:|
| 180 | 0.309 | 0.0647 | 24.108 / 14.423 / 2.096 | 0.9973 | 688 |
| 228.6 | 0.268 | 0.0413 | 23.838 / 14.241 / 2.069 | 0.5421 | 783 |
| 310 | 0.232 | 0.0329 | 24.623 / 14.696 / 2.138 | 0.5360 | 793 |

NumPy 2.0.2 on macOS emitted warnings during matrix multiplication. The affected assembly and condensation products now use SciPy BLAS, and the rigid-motion control uses explicit contractions. Repeating the three-radius study with warnings treated as errors changed the largest reported force difference by less than 0.00012 N. The sampled states and adaptive costs stayed the same.

The [random contact study](CORE_11_PRESSURE.md#appendix--randomized-contact-holdout) reproduced 3,168/3,168 classifications, 130 lift-offs and 130 reseatings without a retry on 48 synthetic paths. This isolates the contact update from the beam model.

### Dynamics and equipment

* [Dynamics 11](CORE_11_DYNAMICS.md#locked-results) reproduced 306 frequencies and 518,400 signed reactions against SciPy. In the new ring the previous estimator missed two histories, both variants of r07 at N7. Combining the estimator with forward refinement detected 274/274 local discrepancies with 38 false alarms. Combining all three controls detected the same discrepancies with 66 false alarms. At history level the combined diagnostic caught 56 of 56 affected histories on both discretizations. False alarms rose from 6 to 10 on the original ring and reached 14 on the second discretization. Earlier cases still show why the first combination alone cannot establish verification.
* The [ladder and fork](CORE_11_DYNAMICS.md#results-on-the-two-new-topologies) added 612 frequencies and 1,036,800 signed comparisons. In 144 histories, the combined diagnostic detected all 82 above threshold with 22 false alarms. It flagged 348 of 348 individual reaction discrepancies with 128 false alarms.
* [Vertical pump tests](../web/tests/vertical-pump-validation.test.mjs) checked the rounded 2A calculations within 0.022 MPa and 2B within 3.54 psi by maximizing normal traction on a rotated plane. The engine accepts SI inputs. Converting the USC example to SI and using catalog sections in both examples kept each nozzle on the expected side of the threshold. The maximum deviation from the printed values was 0.88%. The two examples describe closely related loads, not independent installations.
* The randomized pump checks covered 2,048 rotated load pairs across seven nominal sizes, both families, three supports and all five routing outcomes. Of 1,364 principal stresses checked, none changed classification. The largest scaled numeric discrepancy across all field comparisons was 1.20e−14. The independent calculation shares the specified section assumptions. This tests the manual command only.

## Reproduction

Run from the repository root. Set `CCX` to the absolute path of CalculiX 2.24. Use the Python environment with NumPy and SciPy. The Node scripts use the WASM build in this checkout.

```sh
export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=2 VECLIB_MAXIMUM_THREADS=1
D=crates/piping-stress/tests/data
OUT=$(mktemp -d)
(cd web && npm run build:wasm && npm run build && node --test --test-concurrency=1 tests/vertical-pump*.test.mjs tests/pressure-examples.test.mjs tests/pressure-wall.test.mjs tests/pressure-cycle-bends.test.mjs)
cargo test --locked -p piping-api --test vertical_pump --test bend_opening
cargo test --locked -p piping-stress --test pressure_cycle
cargo test --release --locked -p piping-stress --lib pressure_cycle::wall
(cd "$D" && python3 -B -W error -m unittest test_harmonic_riser test_riser_contact test_contact_holdout test_pressure_split)
python3 -B -W error "$D/ccx_branch.py" "$CCX" "$OUT"
node experimental/pressure-review/validate_branch.mjs "$OUT"
python3 -B -W error "$D/validate_branch.py" "$OUT" > "$OUT/branches.jsonl"
python3 -B -W error "$D/ccx_flexible_tee.py" "$CCX" "$OUT/flexible"
python3 -B -W error "$D/ccx_flexible_header.py" "$CCX" "$OUT/flexible"
python3 -B -W error "$D/validate_flexible_tee.py" "$OUT" --header-fields "$OUT/flexible/ccx_flexible_header.json" --fields "$OUT/flexible/ccx_flexible_tee.json" > "$OUT/flexible-comparison.json"
python3 -B "$D/ccx_cycle.py" "$CCX" > "$OUT/rebuilt.json"
python3 -B "$D/validate_core11.py" "$OUT" --generate "$CCX"
node experimental/pressure-review/validate_beam.mjs "$OUT"
python3 -B -W error "$D/validate_core11.py" "$OUT" > "$OUT/final.json"
for n in 16 24 32; do
  python3 -B -W error "$D/validate_adaptive.py" "$OUT" --mesh "$n" > "$OUT/adaptive-$n.jsonl" || exit 1
done
```

The [continuous tee comparison](CORE_11_TEE_SOLID.md#support-reactions) reports rigid agreement separately. The fixed flexible set passes. The extra 13,440-brick inclined reference changes two states and exceeds the opening target. Use `--require-refined` to require agreement with it (exit 4). The separate `--require-rigid` option currently exits 2.

The adaptive checks include all five cases at 16 solid elements per bend and the three-rest case at 24 and 32. The separate `validate_core11.py` command checks the reference models (failure status 1) and the WASM wall history (failure status 3). It always reports the original beam comparison as `production_ok`, currently false. Add `--require-beam` to require that separate target too (failure status 2). Dynamics commands and independent time integration are in the [ring instructions](CORE_11_DYNAMICS.md#reproduce-the-locked-test).
