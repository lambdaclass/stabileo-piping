# End stress differences split into actions and recovery

25 December 2026 · Diagnostic only, engineering review required

## Replay after the global hinge correction

The six bilinear comparisons have 5,359 complete directed ends out of 7,668.
The 38 additional [bend ends](CAESAR_END_COVERAGE.md) all differ by less than 10 MPa.
On the original set the count above 10 MPa fell from 207 to 147, including 18 sustained and 129 expansion
ends. Of these, 146 have force differences below 1 kN and moment differences below
1 kN·m. The remaining [one end in F](CAESAR_ACTION_OUTLIERS.md) exceeds an action filter.
The arithmetic identifies candidate explanations for 144 of 146. One expansion end
has a section outside the candidates and another fails reference reconstruction.

| Diagnostic | S_L | S_E |
|---|---:|---:|
| Unit factors | 6 | 31 |
| Unit factors and another section | 1 | 23 |
| Unit factors and the leg's own section, wall basis open | 0 | 2 |
| Another section only | 1 | 1 |
| Own section and corresponding pressure thrust | 2 | 0 |
| Action difference accounts for the stress difference | 0 | 47 |
| Applied end factors | 6 | 22 |
| Own corroded section, pressure thrust and unit factors | 2 | 0 |
| Reference section outside the input candidates | 0 | 1 |
| Reference stress cannot be reconstructed | 0 | 1 |

The control at or below 10 MPa reproduces 3,506 of 3,605 expansion ends and 1,342
of 1,459 sustained ends within 0.5 MPa. Only E changes in the [end comparison](CAESAR_END_COVERAGE.md).
The separate [XML gap trial](CAESAR_GUIDE_GAPS.md) reduces the six-model total above
10 MPa to 107, with a higher remaining peak in E. The filters are diagnostic.

## Earlier replay with verified bend stations at `58d0652`

Of 5,321 complete directed ends, 207 differ by more than 10 MPa with bilinear stops. Of those, 143 have both force error below 1 kN and moment error below 1 kN·m. The filters select cases for investigation. They do not define a design tolerance.

| Diagnostic on these ends | S_L | S_E |
|---|---:|---:|
| Consistent with unit factors | 6 | 28 |
| Unit factors and another section | 1 | 19 |
| Unit factors and the leg's own section, wall basis open | 0 | 2 |
| Another section only | 1 | 1 |
| Own section and corresponding pressure thrust | 2 | 0 |
| Action difference accounts for the stress difference | 0 | 50 |
| Applied end factors | 6 | 22 |
| Reference section is outside the input candidates | 0 | 2 |
| Reference stress cannot be reconstructed | 0 | 1 |
| Own corroded section, pressure thrust and unit factors | 2 | 0 |
| Unknown factor plane | 0 | 0 |

The first reference section and sign consistent with print rounding are used. Other candidates can satisfy the same tolerance. The fixed tests identify a candidate explanation for 140 ends. Two of the other three indicate a reference section outside the candidate list and one fails reference reconstruction. The previous replay named 122 and left 21. The additional 18 are described below. Reference actions and printed factors serve only to diagnose a completed comparison. No factors or loads have been changed in the solver. The reader accepts the N/mm² stress units used by C and keeps factors dimensionless. The [64 other large stress discrepancies](CAESAR_ACTION_OUTLIERS.md) are investigated separately.

The [station audit](CAESAR_ATTRIBUTION_STATIONS.md) locates all 16 previously missing records. The limits are unchanged: 0.05 MPa to close the reference and 0.5 MPa to match the calculation.

C now adds 38 heated primary SUS comparisons to the previous 5,283. Six exceed 10 MPa with small action differences. Four fit the applied end factors. Two expose a change in section and its associated pressure thrust.

For those two ends, changing the actions on the reference section accounts for less than 0.001 MPa. The input pressure on the adjacent bore reproduces the printed longitudinal pressure stress and the reference total. On the local bore it reproduces the calculated total. The section change accounts for about 13.01 MPa per end. Reusing the printed pressure term on both sections misses this effect.

This extra test requires an explicitly heated primary case, one positive pressure in the named input slot, known metric units, a direct straight end with just one adjacent pipe, zero allowances and unit indices. It checks each bore area divided by the corresponding wall area, using the sign from the end orientation. Both reconstructions must meet the original tolerances and the crossed sections must fail. The pressure and section are never fitted. This identifies an arithmetic difference. Establishing the physical section still requires fitting data.

### The 21 ends that did not rebuild

All 21 are the far end of a straight leg whose next element enters a new diameter. In 20 the reference prints equal factors above 1 there. The earlier candidate list held the leg and the flexible legs at the node. Two sections were added, both fixed by topology and listed last, so no earlier closure changes:

- **Rigid neighbour.** The nominal and corroded section of a rigid leg at the node.
- **Leg past a lone neighbour.** When a single leg joins at the node and a single leg continues it at its far node, the section of that continuing leg.

A section from either group counts only when it reproduces three printed numbers: the total within 0.05 MPa, and the bending and torsion stress separately within 0.05 MPa each. The total does not determine the two components, so this is a separate test on the reference alone. The calculated stress is not read. The limits are unchanged.

| Result on the 21 ends | S_L | S_E |
|---|---:|---:|
| Rebuilds on the rigid neighbour | 3 | 10 |
| Rebuilds on the leg past a lone neighbour | 0 | 5 |
| Still outside the candidates | 0 | 2 |
| Still does not rebuild | 0 | 1 |

After the reference rebuilds, the unchanged split names 16 of the 18. Fourteen S_E ends and one S_L end are the leg's own section with unit factors in the calculation. One S_E end, with printed factors of 1, is the leg's own section alone. The last two S_L ends rebuild on the corroded rigid neighbour. Their recovery difference is about 31.8 MPa.

A separate test accounts for those two cases. It requires a direct straight end followed by one rigid element of different diameter, positive allowances, a simple W+Pn case and equal positive input pressure on those two elements. A blank marker inherits the preceding pressure. The reference uses the corroded rigid bore and its printed equal-plane bending factors. The calculation uses the local corroded bore and unit indices. Both totals and the printed pressure component close within their original tolerances. The calculation with only the printed bending factors substituted must also match the engine's independent substitution row. Crossed sections and unchanged factors must fail the same tests. One crossed section misses by only 0.537 MPa against the 0.5 MPa test. These are candidate explanations of the arithmetic. There is no independent confirmation of the fitting or its wall.

The 19 S_E ends now under unit factors and another section have an action part with a median of 5.5 MPa and a peak of 77.6 MPa, and a recovery part with a median of 69.2 MPa and a peak of 167.7 MPa. The large action parts come from small sections, where a moment difference below 1 kN·m is a large stress.

The three ends still open share one implied modulus. It reproduces the printed torsion stress and is about 19% above the modulus of the only neighbour, a flexible leg. The leg past that neighbour has the neighbour's section. No input section tested gives it.

Controls on the full replay:

- The component test refused no closure, in the six models or in either quantity. Every added section that matched a total also matched both components. The refusal path is exercised only by the invented tests.
- Across all ends the reference rebuilds on a rigid neighbour at 21 S_E and 9 S_L ends and on the leg past a lone neighbour at 5 S_E and 1 S_L ends.
- At ends at or below 10 MPa that rebuild on an added section, the proven rule reproduces the calculation at 2 of 7 S_E ends and 1 of 7 S_L ends. The calculation recovers on the leg's own section there too, so these ends carry the same departure at a smaller size. They lower the method check below and are not failures of the reference rule.
- Counts of every cause named before this change are the same.

What this does not establish:

- The match is arithmetic. A size change with printed factors above 1 is the pattern of a reducer, and the input has no reducer records. Naming the fitting needs fitting data.
- In the 5 ends of the second group the neighbour enters a diameter and leaves the wall blank, and the reference uses the wall entered on the following leg. Whether the reference carries that wall back or the reader inherits the blank wall in the wrong order was not examined.
- The added sections are two more candidates. At ends with a stress of a few MPa, 0.05 MPa is about 1% and three matches are weaker evidence than at 100 MPa. Six of the 16 named ends are below 30 MPa.

### Earlier set of 137 ends with small action differences

The following analysis reduced 50 unresolved ends to 21 in this set, before the heated SUS case was added.

**Plane from joint geometry, 27 ends.** Off a bend station the factor plane used to be unknown. It is now taken from the input geometry when a bend ends at the node and leaves along the end axis, or when the other legs at the node are not collinear with it. Every source must give the same plane, otherwise there is none. Nothing is searched.

- 22 ends: the reference prints factors of 1 and the solver applied an unequal pair at a branch connection. With the derived plane, the solver's own indices rebuild the calculated stress within 0.5 MPa, and the bending-only substitution rebuilds the solver's separate trial value within 0.5 MPa. Their recovery part has a median of 35.3 MPa and a peak of 90.1 MPa. Whether the reference or the solver has the right factors at these connections is a physical question for review.
- 5 ends: the reference prints an unequal pair next to a bend. With the plane of that bend the reference closes within 0.05 MPa and the recovery part is zero to rounding. The stress difference is an action difference.

**Wall basis left open, 2 ends.** The calculated stress fits unit factors on the leg's own section, and at these small stresses the nominal and corroded wall both fit within 0.5 MPa. The departure is named with the wall undecided. Departures on different legs are still not merged.

**Reference section outside the candidates, 13 ends at that time.** The reference prints bending and torsion stress separately. The modulus implied by the printed bending stress reproduces the printed torsion stress within 0.05 MPa, and no candidate section reproduces either component. The reference therefore recovers on a section that is neither the leg's nor an adjoining flexible leg's. This locates the reason the reference does not rebuild. It does not split the difference, because the implied modulus is not used for anything else. The input has no reducer records, so the source of that section is open.

**Still open, 8 ends at that time.** Five S_E ends do not rebuild and do not pass the component test. The reason was not examined per end. Three S_L ends do not rebuild, and the component test is not applied to S_L because the printed axial term includes pressure.

In the pre-correction replay, ends at or below 10 MPa test the method. The proven rule reproduces the calculated stress within 0.5 MPa at 3,428 of 3,518 ends for S_E and 1,342 of 1,459 for S_L. The 14 ends added to the check are those that rebuild on an added section. The 141 S_E ends that the derived plane added to this check are all reproduced.

## Earlier sample at `830778c`

The counts and breakdown below record the diagnostic before bend station matching, pressure range changes and support for N/mm² in the shared reader. The reproduction command at the end uses the current implementation.

Across the six paired exports with bilinear stops, 177 ends differ from the reference by more than 10 MPa. In 111 of them the end actions agree to within 1 kN and 1 kN·m. This study explains 61 of those 111 with a cause that can be checked, and leaves 50 without one.

| Finding | Ends |
|---|---:|
| Calculated stress uses a factor of 1 where the reference prints a larger factor | 33 |
| The same, and the reference also prints the end with the adjoining section | 4 |
| Calculated stress uses another section basis | 1 |
| Recovery is identical. The small action error alone moves the stress | 23 |
| **Explained** | **61** |
| Recovery differs and no listed departure fits | 15 |
| Reference stress could not be rebuilt from its own actions | 16 |
| Reference has no usable record for the end | 17 |
| Unequal factors outside a bend, plane unknown | 2 |
| **Not attributed** | **50** |

Most of the gap is recovery: 38 ends are a missing or different factor or section. For 23 ends the 1 kN·m limit is simply too loose, because the recovery part is zero to rounding and the action part has a median of 16.8 MPa and a peak of 31.6 MPa.

## Method

[`stress-attribution.mjs`](../experimental/caesar-mechanics/stress-attribution.mjs) works on each end in three steps. Nothing is fitted, and the limits are fixed in advance.

1. **Prove the rule on the reference.** The stress is rebuilt from the reference end actions, the printed factors and the input section as √((|S_a| + S_b)² + 4S_t²). For S_L the printed longitudinal pressure stress is added to S_a. The rebuilt value must match the printed one within 0.05 MPa. Candidate sections are the nominal and corroded sections of the leg and of the flexible legs sharing the end. A rigid leg at the end and the leg past a lone neighbour are also candidates, and must reproduce the printed bending and torsion stress as well.
2. **Split.** The proven rule is applied to the calculated actions. The change from the reference stress is the action part. What remains up to the calculated stress is the recovery part.
3. **Name the recovery part.** When it exceeds 0.5 MPa, the solver's own end factors are tested first, on the proven section and in a known plane. Then a fixed list of departures is tried on the calculated actions: unit factors, each other candidate section, and no axial force. A cause is named only when a single smallest departure reproduces the calculated stress within 0.5 MPa, or when the smallest departures differ only in the wall basis of one leg.

## The reference rule holds

| Quantity | Ends rebuilt | Own nominal | Own corroded | Adjoining section |
|---|---:|---:|---:|---:|
| S_E | 2,491 | 2,478 | 0 | 13 |
| S_L | 1,138 | 84 | 1,045 | 9 |

The reference computes S_E on the nominal section and S_L on the corroded section. The S_L ends that rebuild on the nominal section were not examined further.

Ends with a stress difference of 10 MPa or less test the method. There the proven rule reproduces the calculated stress within 0.5 MPa at 2,314 of 2,371 ends for S_E and 1,068 of 1,129 for S_L.

## The 111 ends by model

Models are lettered in the order of the study.

| Model | Quantity | Ends | Unit factors | Unit factors and section | Section | Actions | Not attributed |
|---|---|---:|---:|---:|---:|---:|---:|
| A | S_E | 1 | 0 | 0 | 0 | 0 | 1 |
| C | S_E | 8 | 0 | 0 | 0 | 0 | 8 |
| D | S_E | 23 | 17 | 2 | 0 | 0 | 4 |
| E | S_E | 64 | 7 | 2 | 0 | 23 | 32 |
| E | S_L | 10 | 5 | 0 | 1 | 0 | 4 |
| F | S_E | 3 | 3 | 0 | 0 | 0 | 0 |
| F | S_L | 2 | 1 | 0 | 0 | 0 | 1 |

Model B has no such end.

**S_E in D.** 19 of 23 ends are a factor of 1 in the calculation against a printed factor above 1. All are outside bends with equal in-plane and out-of-plane factors, which is the pattern of a fitting such as a tee or reducer. Their recovery part has a median of 18.2 MPa.

**S_L in E and F.** 6 of 12 ends are the same missing factor, with a median recovery part of 11.3 MPa. One end in E fits the corroded section of its own leg where the reference uses another basis.

**S_E in E.** 23 ends carry no recovery difference at all. Their error comes from action differences below 1 kN·m.

## Size of the two parts

| Cause | Quantity | Ends | Action part, median (MPa) | Action part, peak (MPa) | Recovery part, median (MPa) | Recovery part, peak (MPa) |
|---|---|---:|---:|---:|---:|---:|
| Unit factors | S_E | 27 | 1.81 | 31.46 | 18.25 | 42.32 |
| Unit factors | S_L | 6 | 1.30 | 2.74 | 11.27 | 31.86 |
| Unit factors and section | S_E | 4 | 2.30 | 2.76 | 87.62 | 103.54 |
| Section | S_L | 1 | 1.33 | 1.33 | 23.38 | 23.38 |
| Actions | S_E | 23 | 16.82 | 31.56 | 0.00 | 0.11 |
| No listed departure fits | S_E | 13 | 1.57 | 3.84 | 28.15 | 78.14 |
| No listed departure fits | S_L | 2 | 0.73 | 0.73 | 11.60 | 11.60 |

## Not attributed

- **15 ends with an unexplained recovery part.** The reference rule closes and the action part is small, so the calculation recovers stress differently. A factor other than 1 and other than the printed one is the obvious candidate. The comparison reports calculated factors per run and not per end, so this was not tested.
- **16 ends where the reference does not rebuild.** 13 are S_E and 3 are S_L, 12 of them in E. The cause is not established.
- **8 ends in C.** That export prints stress in N/mm², which the earlier shared report reader refused.
- **9 ends in E** have no stress record under the same node pair in the reference report.
- **2 ends in E** have unequal factors outside a bend.

## Limits

- "Unit factors" means the calculated stress equals the proven rule with every factor set to 1. It does not say which fitting is missing or why.
- The split applies the reference rule to the calculated actions first. Applying the calculated rule first would move part of a mixed error between the two columns.
- A 0.5 MPa match on a fixed list can coincide by chance. Requiring a single smallest departure reduces that risk and does not remove it.
- The study covers only ends with matched actions. The other 66 ends above 10 MPa have action errors over the limits and are outside this study.

## Reproduce

```sh
node --test experimental/caesar-mechanics/stress-attribution.test.mjs
node experimental/caesar-mechanics/stress-attribution.mjs INPUT.xml OUTPUT.xml [INPUT.xml OUTPUT.xml ...]
```

The tests use invented data. The command prints counts and magnitudes only, with no names, node numbers or dimensions. Keep both exports local.
