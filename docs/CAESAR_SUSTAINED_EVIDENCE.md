# Sustained stress at the nine flagged ends in E

26 December 2026 · [Strict-limit replay](CAESAR_PEAK_GROUP.md#equation-limits-and-sustained-stress) on `e4f5f4f`

Of 738 directed sustained comparisons, nine differ by more than 10 MPa. Eight differences primarily come from the bending index. The ninth primarily comes from the pressure term on a different effective section. All values below are diagnostic. The [equation limits](CAESAR_REDUCER_AUDIT.md#equation-limits-checked-on-26-december-2026), design checks and ordinary comparison rows are unchanged.

## Eight observations outside the small-end D/t range

Both sustained stress reports print the same bending index in both planes. Independently, the signed end actions in the global force report and the XML sections reproduce the printed bending stress with that index. The section is the body's at the from end and the continuation's at the to end, each less the corrosion allowance. The longitudinal pressure component distinguishes this section from all three alternatives among the two nominal and two corroded sections.

| Observations | Printed and recovered SUS bending index | Applied in the trial |
|---:|---:|---:|
| 6 | 1.583558 | 1 |
| 2 | 1.987955 | 1 |

On each observation the printed index also equals the printed expansion factor in all five expansion cases. The sustained components alone establish its use. At fixed printed actions, the smallest absolute bending error is 9.409 MPa for a unit index and 6.383 MPa for `max(1, 0.75 × printed factor)`, rounded to three decimals. The largest error across pressure, signed axial force stress, bending, torsion and total with the printed index is below 0.000011 MPa.

The [reducer replay](../experimental/caesar-mechanics/reducer-replay.mjs) independently confirms the failed nominal D/t test. The trial keeps the unit fallback. Switching from the printed actions to the trial actions at the printed index changes the total by −1.558 to −0.482 MPa. Then switching to the trial index changes it by −18.498 to −8.815 MPa. Neither the observed commercial convention nor the fallback establishes an acceptable design index outside the range.

## The ninth observation and a second pressure at the same end

The signed differences below are Stabileo minus the printed value in MPa. The second sustained case at the same physical end is below the screen. It provides a check with a different local pressure.

| Contribution | Above screen | Second pressure |
|---|---:|---:|
| Longitudinal pressure stress | +10.49546 | +3.74579 |
| Signed member force divided by metal area | −0.11501 | −0.02595 |
| Bending stress | +0.53179 | +0.47323 |
| Effect of torsion on the combined total | +0.00006 | +0.00008 |
| **Total** | **+10.91229** | **+4.19316** |

The sum of pressure and signed force stress is positive on both sides. The last contribution is the difference in `hypot(axial + bending, 2 × torsion) − (axial + bending)`. The raw change in torsional shear does not add directly to the total.

All four section alternatives miss the printed pressure stress by more than 0.05 MPa in both cases. For a circular annulus of the far outside diameter D, the first printed longitudinal pressure term L and the local XML pressure P alone imply a bore of `D × sqrt(L / (P + L))`. This follows from `L = P × bore area / metal area`. The implied annulus predicts signed force stress, bending and torsion separately in both sustained cases, including the second pressure term. Adding the XML corrosion allowance back to its wall also predicts the three mechanical components in all five expansion cases. The test uses the printed indices for each case. It cannot establish an installed wall, the source of the missing section information or the fitting geometry.

A separate decomposition changes one assumption at a time in a fixed order. Its entries depend on that order and must not be added to the component table.

| Change in total, MPa | Above screen | Second pressure |
|---|---:|---:|
| Use the XML far section, recomputing pressure and mechanical stresses at printed actions and indices | +12.05894 | +5.32802 |
| Apply the trial actions | +0.05201 | +0.03787 |
| Apply the trial bending index | −1.19866 | −1.17273 |

Here the trial uses the in-range reducer factor and the repository's sustained reduction. Substituting only the printed bending index increases the discrepancy to 12.111 MPa. The small action change and the opposite sign of the index change distinguish the section effect.

## Reproduction

With the existing comparison WASM, run from the repository root.

```sh
node experimental/caesar-mechanics/sustained-evidence.mjs INPUT.xml OUTPUT.xml
node --test experimental/caesar-mechanics/sustained-evidence.test.mjs
```

The [script](../experimental/caesar-mechanics/sustained-evidence.mjs) requests bilinear stops, bilateral guides, inferred reducers, eligible short splits and the single plain junction. It reads only simple sustained weight-plus-pressure cases in kPa with geometry in mm. Each direct straight size change must have a unique continuation and matched signed actions. Axial tension is positive, with opposite projection signs at the two ends. The trial total and the separate bending substitution must both replay within 0.0001 MPa. Independent mechanical component checks also require nonzero signals and relative error below 0.1%. Missing or contradictory evidence leaves an observation unresolved. The output omits source identifiers, paths, dimensions and actions.
