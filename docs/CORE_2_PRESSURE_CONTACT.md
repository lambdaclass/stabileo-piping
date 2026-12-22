# Core 2.0 · Pressure and support contact

## What changed

A sustained solve (SUS) can hold the vertical contact pattern from the operating solve (OPE). Previously, a seated bearing also kept a fixed stick condition with zero tangential offset. A sustained load large enough to cause sliding could then generate a friction force above the Coulomb limit. The installed solve was discarded when its vertical contact pattern matched, even if it had correctly resolved sliding.

The stress solver now holds only the open or closed choice for these bearings. It starts friction from the installed reference and solves stick or slide under the sustained loads. It checks the final tangential residual and includes sliding in the certificate limitations. The public contact solver still honors an explicitly frozen slip direction. The load-history solver still carries slip between load steps.

## Reproducible analytical check

The [standalone request](examples/pressure-contact.json) passes explicit pressures and enables closed-end elongation. Use the CLI to reproduce the numerical values. Opening the network in the workbench runs its own coupled settings and may replace the pressure inputs.

Run from the repository root.

```sh
cargo run --release --locked -p piping-api --bin piping-cli -- --input docs/examples/pressure-contact.json
cargo test --release --locked -p piping-stress --test friction_rests pressure_contact_reference
cargo test --release --locked -p piping-stress --lib held_bearing_settles_both_friction_axes
```

The [WASM regression](../web/tests/pressure-contact.test.mjs) sends the same JSON through the browser engine. After rebuilding WASM, run `cd web && node --test tests/pressure-contact.test.mjs`.

The [line test](../crates/piping-stress/tests/friction_rests.rs) uses a 5 m horizontal DN150 Schedule 40 cantilever, fixed at the origin, with a unilateral tip rest and friction coefficient μ = 0.3. Steel and water contribute to the weight w in kN/m. All cases are at 21 °C. The test uses a constant elastic modulus E of 200 GPa and Poisson ratio ν of 0.3. A force F acts upward at the tip in operation only.

| Condition | Pressure | F | Expected behavior with pressure elongation enabled |
|---|---:|---:|---|
| LOW | 0.01 MPa | 0 | Stick with finite tangential stiffness |
| HIGH | 1 MPa | 0 | Slide at μN |
| LIFT | 1 MPa | 2 × 3wL/8 | Open in OPE, seated in installed SUS |

### Independent equilibrium calculation

Use kN and metres. For this span the normal penalty stiffness is inside the solver's stiffness bounds.

1. Tip stiffnesses are kₐ = EA/L and kᵦ = 3EI/L³. The bearing springs are kₙ = 10⁴ kᵦ and kₜ = μkₙ.
2. Weight produces the same tip displacement as a downward point force W = 3wL/8. When seated, z = (F − W)/(kᵦ + kₙ) and N = −kₙz. When lifted, z = (F − W)/kᵦ and N = 0.
3. Axial pressure elongation is equivalent to an outward end force P = (1 − 2ν) p Aᵦ, with p in kN/m² and Aᵦ the bore area. With elongation disabled set P = 0. The friction magnitude is min(P kₜ/(kₐ + kₜ), μN). The tip travels (P − friction)/kₐ along X.
4. For installed SUS set F = 0 and let the bearing seat. For held SUS use F = 0 and preserve the OPE normal state. HIGH and LOW each have identical OPE and SUS loads. The model's displacement range formula therefore gives zero for that pair. With LIFT the held tip is free, giving a moment increment FL at the anchor and a governing bending range FL/Z, where Z is the elastic section modulus.

| Quantity with elongation enabled | Before | Closed form and corrected solve |
|---|---:|---:|
| HIGH sustained friction magnitude | 4.023653 kN | 0.258553 kN |
| LOW to HIGH displacement stress range | 1.045729 MPa | 0 MPa |
| HIGH to LIFT displacement stress range | 62.952418 MPa | 61.906689 MPa |

The test repeats both input orders with elongation enabled and disabled. It checks forces in kN, translations in mm and ranges in MPa to an absolute tolerance of 10⁻⁷ in each displayed unit. A separate two-axis test checks sliding, normal tension and the certificate.

## Three sliding bearings

The regression `three_bearings_slide_under_transverse_sustained_loads` uses the same section and material. A line anchored at 0 m has rests at 5, 10 and 13 m. The friction coefficients are 0.3, 0.3 and 0.1 respectively. Horizontal loads (Fx, Fy) in kN are (−0.5, −1), (2, 0) and (−2, 2). The operating temperature is 150 °C and pressure is 0.01 MPa with axial pressure elongation enabled.

Starting from sticking bearings can stall even when all three should slide. A stalled direct solve now tries a full-load displacement estimate with friction temporarily removed from bearings that can settle their tangential forces. This applies to operating, installed and held sustained solves. Explicitly frozen slip directions are preserved. The solver restores their actual friction and repeats Newton from that estimate with the original reference offsets. Only the full-friction solution undergoes the final equilibrium and contact checks. If the restart fails, the existing incremental retries remain available. The restart never replaces a previous history step.

The independent bar and beam comparison gives transverse forces of approximately −0.708, −0.616 and −0.043 kN. The regression checks those forces, both horizontal force balances and each friction limit.

## Prescribed normal force and lift-off

When a prescribed closed bearing pulls, its friction capacity is zero. Even at zero tangential travel it contributes no tangential stiffness. The numerical certificate checks that the sign of the normal force stays fixed throughout the displacement error bound. In tension, that certifies only the imposed linear model and its zero friction capacity. The held-state warning remains because a unilateral bearing cannot physically pull. A sign change within the bound prevents confirmation. This distinction applies with and without friction.

The installed solution must converge before the solver can decide that it duplicates the held solution. An unconverged installed iterate prevents a pass and a stress ratio bound even if its open and closed flags match the operating pattern.

The drop-leg regression in [friction_rests.rs](../crates/piping-stress/tests/friction_rests.rs) exercises a bearing at N4 that seats in operation and lifts off under sustained loads. The installed reaction is zero at N4 and 3.111 kN vertically at the anchor. With μ = 0.6 at N4 the first span gives 49.93 MPa sustained stress and 51.61 MPa displacement stress range. Removing friction at N4 leaves the installed forces unchanged but changes the operating reactions and the range to 69.36 MPa. These are regression values, without independent validation of the complete model.

To cross-check the 51.61 MPa range, subtract the installed anchor reactions from the operating ones. The distributed weight cancels. At the far end of the 5.875664 m first span, transport the anchor moment difference to that section using ΔMy + L ΔFz and ΔMz − L ΔFy. With the nominal 168.3 × 7.11 mm section and unit intensification factors, the combined axial, bending and torsion range is 51.6144 MPa there and 33.2447 MPa at the anchor.

## Support load sheet

Run the same example with `command` set to `supportLoadSheet` and `conditionIndex` set to 0, 1 or 2. The operating categories separate friction once.

- `Do` takes the weight with the normal support pattern from the frictionless installed sustained solve.
- `So` takes the remainder of that frictionless sustained solve. It includes the response to pressure elongation when enabled.
- `Af` takes the frictionless operating increment relative to the frictionless sustained solve with the operating support pattern held.
- `Ff` takes the entire difference between operating loads with and without friction.

The reference totals `SUS` and `OPE` retain actual friction. Consequently `Do + So` can differ from `SUS`. For HIGH, N2 has zero horizontal dead load and +0.258553 kN horizontal friction on the support. The category sum matches OPE for LOW and HIGH. LIFT retains a closure residual because the installed and held support patterns differ.

## Moving guides and the friction limit

A guide can have a high contact stiffness and carry only a small force. Multiplying the displacement tolerance by that stiffness allowed a static solve to report convergence at 1.03401 kN of friction with a limit of 1.00499 kN. The corrected solve gives 1.02377 kN for both the force and the limit. The normal reaction changes too.

The solver now limits the condensed Newton residual to at most 10⁻¹² m. After an independent linear solve at the selected contact state, the normal and friction force errors must each be within the smaller of the original displacement tolerance times stiffness and 10⁻⁶ times the larger of 1 kN and the compressive contact force. Held normal states still allow tension by prescription. Their available sliding resistance drops to zero in tension.

If a direct solve stalls, a history step first retries from the previous equilibrium. A further retry starts with a frictionless estimate and restores full friction in one, four or sixteen increments at the target load. If both attempts stall, the solver tries other initial contact states for that same history step. These are numerical trials. The physical slip origins and imposed ground motions stay fixed. At the stick/slide boundary, where both laws give the same traction, the linear replay uses the sticking tangent within a roundoff band capped at one billionth of the penetration. On a history step, a sliding face that fails replay and falls inside the sticking region gets one full replay with a sticking tangent. The final force check still uses the exact Coulomb projection at every face.

The [return-leg example](examples/guide-friction-boundary.json) reaches this boundary at N4 in step 12. The [browser engine tests](../web/tests/pressure-contact.test.mjs) check its reaction and travel against independent planar contact enumeration, and reproduce the static case above.

In 1,200 synthetic layouts, all 639 moving-guide histories and all 556 pressure histories with a unique planar reference matched within 10⁻⁸ kN for reported pressure-cycle forces and 10⁻¹⁰ m for travel. The five other pressure layouts admitted three planar solutions each. All five histories were withheld. The [second-equilibrium search](CONTACT_AMBIGUITY.md) found alternatives at the first ambiguous step of each layout. A converged contact state alone cannot establish uniqueness or authorize design loads.

## Scope and next checks

This is a small-displacement equilibrium check with the documented penalty springs. It verifies the implementation of the current range formula. A zero displacement stress range does not establish that a pressure cycle is acceptable. Pairs with different effective pressures still require independent review and cannot grant approval. The equal-pressure HIGH to LIFT pair checks that a change of support state alone is handled separately.

The [Core 3.0 references](CORE_3_VALIDATION.md) cover an elbow, two sliding rests on load reversal and transient sampling. The [rack study](STRUCTURAL_COUPLING.md) covers one-way transfer and two-way equilibrium at three points. Industrial rack and independent pressure-cycle comparisons remain open.
