# Model F expansion error traced to end actions and factors

24 December 2026 · Diagnostic only, engineering review required

The two largest L9 errors in the [paired friction study](CAESAR_FRICTION.md) have different causes. The worst K1 run has the right maximum stress intensification factor (SIF) and about twice the reference stress, so its end moments are wrong. The worst K1–K2 run is mainly a missing reducer factor. On that second run K1 looks better only because two errors partly cancel.

## Method

[`end-actions.mjs`](../experimental/caesar-mechanics/end-actions.mjs) rebuilds L9 from the reference export alone. It subtracts the signed global end forces and moments of L8 from those of L2, resolves them about each bend plane, and applies the printed factors to the nominal section. The stress is √((|S_a| + S_b)² + 4S_t²), with S_b = √((i_i M_i)² + (i_o M_o)²)/Z. Bending Z comes from the input dimensions, and S_a is the printed axial value. Nothing is fitted.

The independent reconstruction below uses Stabileo run maxima only after rebuilding the reference. A separate [paired comparison](#paired-end-actions) now checks signed vectors from the same solves.

## The reference is consistent

| Check | Count | Peak difference |
|---|---:|---:|
| Range forces on the two ends of an element sum to zero | 321 | 0.0035 N |
| Moment equilibrium, straight elements | 203 | 4.05 N·m |
| Moment equilibrium from leg start to far tangent, bends | 38 | 0.86 N·m |
| Rebuilt and printed stress, ends with unit factors | 357 | 0.00003 MPa |
| Rebuilt and printed stress, bend ends with factors | 151 | 0.0006 MPa |
| Near-tangent stress predicted from the leg start and compared with the print | 36 | 0.0001 MPa |

These checks support three conventions. Printed forces and moments act on the element at both ends. L9 stress uses the signed difference L2−L8. In-plane and out-of-plane factors apply about the bend-plane axes used here.

Six more ends have unequal factors outside a bend, so their plane is unknown. All six printed stresses lie between the two possible extremes.

The reducer candidate prints its far end with the section of the adjoining pipe. Using that section reproduces the stress to within 0.00001 MPa. Using the element's own section misses by 28.569 MPa. Its governing stress is at the other end and is unaffected.

## Largest errors

| Run | Reference (MPa) | K1 (MPa) | K1–K2 (MPa) | Maximum SIF, reference / calculated |
|---|---:|---:|---:|---:|
| P: bend, worst under K1 | 30.143 | 63.630 | Not among the five largest errors | 1.561 / 1.561 |
| Q: reducer candidate, worst under K1–K2 | 53.236 | 44.524 | 31.656 | 1.907 / 1.000 |
| R: bend, next worst under K1–K2 | 118.371 | 108.966 | 108.967 | 1.561 / 1.561 |

**P: end moments.** The comparison skips the near tangent here because the export does not print it. Rebuilding it gives 29.129 MPa, below the printed maximum, so the omission does not explain the error. K1 gives 2.11 times the reference stress. The reference range moments at the governing end are 3.305 in-plane, 2.200 out-of-plane and 0.840 kN·m torsion. The stop law removes this run from the largest errors, which points to stop load redistribution. Factors cannot explain the error. Even with 1.561 on every component, the reference actions give at most 32.3 MPa.

**Q: factor first.** A calculated maximum of 1 means both planes use 1. Applying unit factors to the reference moments gives 34.333 MPa. The error then splits as follows:

| Stop law | Missing factor (MPa) | End actions (MPa) | Total (MPa) |
|---|---:|---:|---:|
| K1 | −18.903 | +10.191 | −8.712 |
| K1–K2 | −18.903 | −2.677 | −21.580 |

The split applies the factor change first, at the reference moments. It compares run maxima, which may sit at different ends. The missing factor explains about 88% of the K1–K2 error. This does not confirm that the fitting is a reducer, and the wall-ratio guard should stay until its data are verified.

**Remaining bias.** Among runs with equal maximum SIFs and at least 20 MPa in the reference, the median calculated/reference ratio is 0.961 for K1 and 0.963 for K1–K2 across 89 runs. Run R and the next largest bend errors barely depend on the stop law. The cause is not established. Modulus, thermal strain, bend flexibility and support stiffness are candidates to test.

The near tangent raises no reference run maximum. The run attribution covers 183 of 192 runs. The other nine could not be traced as one unique directed path. Their largest error is 5.32 MPa.

## Paired end actions

The [commercial benchmark](COMMERCIAL_BENCHMARK.md) matched 420 oriented ends in F for L9, computed as L2 minus L8. Another 70 ends lacked a unique coincident match and stay outside these statistics. Errors are norms of component differences in export axes. RMS is over those 420 norms.

| Stop law | Peak force (kN) | RMS force (kN) | Peak moment (kN·m) | RMS moment (kN·m) |
|---|---:|---:|---:|---:|
| K1 | 2.086 | 0.755 | 4.847 | 0.609 |
| K1–K2 | 0.865 | 0.368 | 1.229 | 0.281 |

At P the one comparable end under K1 gives a moment magnitude of 8.370 kN·m against 4.042 kN·m, with vector error 4.648 kN·m. The opposite end is unmatched. At Q the two moment errors under the bilinear trial are 0.235 and 0.228 kN·m. The stress attribution above still requires confirmation of the actual fitting. No wall-ratio guard was removed.

## Inferred reducer end sensitivity

The F input has a single matching concentric transition. The large end wall inferred from the adjoining rigid component divided by the small end wall gives 0.986301. This is below the formula limit of 1 in the design solver. The XML omits the fitting record. Neither the actual wall nor the original modeling choice is confirmed.

In the explicit inferred trial, Piping additionally extrapolates the default reducer equation for this reversed wall ratio. Other geometry guards still apply. The factor computed from dimensions alone is 1.906941 in bending and 1 in torsion. The printed bending factors agree to six decimal places. They are never used as inputs. This calculation runs **only in the comparison after the solve**. Neither the guarded factor of 1 in the ordinary run table nor any design decision changes.

The diagnostic requires a unique directed stress record and both signed force and moment vectors at both ends for OPE minus installed SUS. Each end uses its own nominal section. The recomputed stress in MPa uses the absolute axial force over area and resultant bending moment over section modulus, both multiplied by the bending factor, combined in quadrature with the factored twisting moment over section modulus. The two columns of reconstructed stresses differ only in which signed actions they use. An eccentric transition or a missing action withholds the pair.

| Case | End | Printed MPa | XML actions MPa | Piping K1 MPa | Piping bilinear MPa |
| --- | --- | ---: | ---: | ---: | ---: |
| L9 | Small | 53.236 | 53.236 | 79.530 | 52.592 |
| L9 | Large | 21.634 | 21.634 | 32.633 | 21.369 |
| L10 | Small | 50.173 | 50.173 | 72.526 | 49.297 |
| L10 | Large | 20.432 | 20.432 | 29.759 | 20.078 |
| L11 | Small | 1.694 | 1.694 | 3.418 | 1.720 |
| L11 | Large | 0.632 | 0.632 | 1.410 | 0.644 |

Maximum absolute difference across these six ends is below 0.000004 MPa with XML actions, 26.294 MPa with K1 and 0.876 MPa with bilinear stops. This isolates a likely reporting convention. It cannot justify extrapolation for design. Even excluding this reducer, the other 191 matched L9 runs still differ by up to 9.404 MPa in the bilinear inferred trial.

For the public synthetic case, change the first wall in `DEMO_REDUCER_INPUT.XML` from 8.18 to 7 mm in a copy. Pair it with `DEMO_OUTPUT.XML` using **Infer B16.9 reducers**. Select case 3 and **S_E**. The reference data are invented. Run `cd web && node --test tests/commercial-*.test.mjs` after rebuilding WebAssembly and the web application.

## Next checks

1. Recover the missing reporting station at P and trace the signed moment differences to nearby stop reactions.
2. Obtain the original reducer report or neutral input at Q to verify both walls independently of the printed stresses.
3. Compare moment ratios on R and the other long-standing bend errors. A common ratio in all components would favor a modulus or thermal strain difference. A changing ratio would favor flexibility or restraint.

When pairing moments, compare forces and moments acting on the element. Reverse one side if Stabileo reports internal actions. Split bends at the near tangent and take the bend normal from the leg directions.

## Reproduce

The script expects XML exports in mm, N, N·m and kPa with the case labels of the friction study. It runs both stop laws in parallel and prints no node numbers, names or paths.

```sh
node experimental/caesar-mechanics/end-actions.mjs "$INPUT_XML" "$OUTPUT_XML"
node --test experimental/caesar-mechanics/end-actions.test.mjs
```

The tests use an invented pipe with one bend. They cover equilibrium, separate planes, a reversed end convention, an unprinted near tangent, cancelling errors and refusal of ambiguous data.
