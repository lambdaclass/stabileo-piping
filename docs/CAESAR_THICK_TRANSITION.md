# CAESAR II thick size transitions: the expansion gaps left in model E

**26 December 2026 · Follow-up to the [reducer audit](CAESAR_REDUCER_AUDIT.md) and the [fitting coverage study](CAESAR_FITTING_COVERAGE.md) · Base `689dda3`**

Diagnostic only. Nothing here is calibrated, nothing changes a default, and nothing is a statement about what a code requires. One model and two size pairs are evidence of what one reference run printed, not of a rule.

## Question

In the opt-in comparison of model E (bilinear stops, inferred reducers, split short transitions, measured guide gaps), 18 directed ends still differ from the reference expansion stress by more than 10 MPa and carry the fitting reason `sizeChange`. How many are held back by the small-end diameter over wall limit, how many by an offset, and which part of the residual is which?

## Method

`experimental/caesar-mechanics/thick-transition.mjs` reads the input XML and one comparison report. It calls no solver.

- **Cause, from the input alone.** Each gated size-change body is classed by its two sections and two axes. `thick`: the first failing range test of the reducer equation is the small-end slenderness, at or below 5. `offset`: the body leaves the axis of its continuation by more than 1 mm, the tolerance the importer uses to call a body concentric. `skew`: the axes are not collinear to 1e-10, yet the lateral stays within that 1 mm.
- **Stress, from signed pairs.** The expansion stress of each end is recomputed from the section the input holds at that end and the signed end force and moment rows of the report, along the body's own chord. The report's `End S_E` is checked against it, not trusted.
- **Four signed terms that add up to the error exactly.**

| Term | Definition | Reads as |
|---|---|---|
| replay | reported − applied factor at calculated actions | section or recovery mismatch, expected nil |
| factor | applied factor − printed factor, both at calculated actions | the factor the reference printed and the comparison omits |
| actions | printed factor at calculated − at reference actions | force and moment differences, solver side |
| closure | printed factor at reference actions − reference stress | what section, factor and actions leave open |

- **Control on every end.** Every end of every studied body in every expansion case is replayed, whatever its error or reason, with two hypothetical factors: the one the reference printed, and the repository equation with no range test and default taper geometry, which uses no reference value. Ends that get worse, cross 10 MPa or change sign are counted.

The printed factor enters as evidence only. An end whose printed in-plane and out-of-plane factors differ, or whose signed rows are incomplete, is withheld.

## Result

Seven bodies, 70 directed ends, 5 expansion cases. Four bodies passed the size and length gate; three have an off-table length.

| Count of the 18 ends | |
|---|---:|
| Fail the small-end slenderness limit | 18 |
| Have an offset above the 1 mm tolerance | 0 |
| Thick only, body collinear | 10 (3 bodies) |
| Thick and skew within tolerance | 8 (1 body) |
| Underestimates | 18 |
| Small end / large end | 12 / 6 |
| Listed in the supplemental `reducerEnds` table before the offset correction | 10 |
| Listed after the offset correction | 18 |

**All 18 fail the small-end slenderness check.** The earlier supplemental estimate omitted eight on one slightly skew body. It tested collinearity to 1e-10, then required a lateral offset above 1 mm. For inferred thick ends the estimate now follows the importer's inclusive 1 mm concentric allowance with a forward outlet and retains the actual chord for both projections. Genuine eccentricity combined with a thick-end extrapolation stays withheld. All 40 paired results on the four bodies now have a separate sensitivity value. The ordinary stress rows remain unchanged.

| Term, over the 40 ends of the four gated bodies | Peak, MPa |
|---|---:|
| replay | 3e-14 |
| factor | 60.7 |
| actions | 10.6 |
| closure | 2e-5 |

The factor term is the largest of the four on all 18 ends. Its share of the error has median 0.99 and minimum 0.78; the rest is the actions term. Replay and closure are nil, so the sections taken from the input and the signed pairs reproduce both the comparison and the reference. The comparison applies unity at all 40 ends, the reference prints a factor above one at all 40, at the large end as well as the small one.

The unrestricted equation matches the printed factor within 0.1% on 40 of 40 ends of the gated bodies. This says the reference run did not apply the lower slenderness bound on these two size pairs. It does not say the bound may be dropped.

### Control

| Group | Ends | Improved | Worsened | Above 10 MPa before → after | Newly above | Sign flips |
|---|---:|---:|---:|---:|---:|---:|
| Gated bodies, printed factor | 40 | 40 | 0 | 18 → 1 | 0 | 0 |
| Gated bodies, unrestricted equation | 40 | 40 | 0 | 18 → 1 | 0 | 0 |
| Off-table bodies, printed factor | 30 | 14 | 16 | 0 → 0 | 0 | 2 |
| Off-table bodies, unrestricted equation | 30 | 0 | 0 | 0 → 0 | 0 | 0 |

The one end left above 10 MPa sits at 10.6 MPa and is the actions term alone, on the skew body. The 16 off-table ends that worsen do so by at most 1.0 MPa and stay below 3 MPa; the report already applies a factor there, so the equation column is unchanged by construction.

### The eccentric body

The one true eccentric transition, with a lateral near half the diameter difference, is not among the 18. Its length is off the table, its section pair is inside every range test, and the report already gives it a factor along the body chord. Its ten ends stay below 10 MPa before and after. In the off-table group the equation matches the printed factor on 10 of 30 ends; this study does not resolve which body they belong to. No end of the 18 can therefore inform how an eccentric body should be treated.

## Residual and limits

In the [single-junction replay](CAESAR_PEAK_GROUP.md#isolating-the-remaining-32-expansion-differences), changing the reference actions one group at a time on the same section gives −10.43 MPa for bending, −0.093 MPa for axial load and −0.028 MPa for torsion at the remaining peak. Changing all three together gives −10.56 MPa. The stress norm is nonlinear, so the individual effects need not add exactly. `equationPeakEffects` reports the signed values at the maximum absolute error after applying the equation.

The factor dominates the original 18 differences. The trial extrapolates below the equation range on all four bodies. Only one model and two size pairs are represented. The synthetic controls include adverse outcomes when the printed factor is one or the calculated actions already exceed the reference.

## Reproduce

```
node experimental/caesar-mechanics/thick-transition.mjs <input XML> <comparison report JSON>
node --test experimental/caesar-mechanics/thick-transition.test.mjs
```

The report is the JSON `data` of the comparison under study. Output is aggregated and holds no node numbers, names, paths or dimensions. `status` is `hold` and `signOff` is `false`. The nine tests use an invented line and cover the cause classes and the tolerance boundary, the exact sum of the four terms, a wrong section, both adverse patterns, a sign flip, an end kept above the peak by actions alone, the skew body missing from the table, the three withheld cases and isolated bending, twist and axial changes on an oblique chord.
