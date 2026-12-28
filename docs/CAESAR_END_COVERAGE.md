# Member end coverage in the CAESAR comparison

25 December 2026 · Diagnostic only, engineering review required

[`end-coverage.mjs`](../experimental/caesar-mechanics/end-coverage.mjs) runs `compare_caesar_exports` in WebAssembly and measures its member end rows. It reports how many directed ends N→M have a usable match and how far those matches are from the reference. It does not solve, fit or rebuild anything itself.

## Contract

An end is the ordered pair (`node`, `to`) within one case. N→M and M→N are different ends.

| Quantity | Components | Unit | Expected in |
|---|---:|---|---|
| `End force` | 3, signed, export axes | kN | every case with end actions |
| `End moment` | 3, signed, export axes | kN·m | every case with end actions |
| `End S_L` | 1 | MPa | SUS |
| `End S_E` | 1 | MPa | EXP |

Each case reports:

| Field | Meaning |
|---|---|
| `uniqueEnds`, `uniquePairs` | Distinct ends seen in any end row or declared omission, and runs with both ends among them |
| `quantities[q].ends` | Ends with exactly one valid row |
| `quantities[q].completePairs` | Runs where N→M and M→N are both valid |
| `max`, `rms` | Over the norms ‖calculated − reference‖, one per valid end. `null` without valid ends |
| `omitted` | `uniqueEnds` minus valid ends, split into `noRow`, `duplicateEnds` and `invalidEnds` |
| `forceAndMoment` | Ends and complete pairs where both actions are valid at the same end |
| `forceMomentAndStress` | The same with the stress expected for the case. `null` where no end stress is expected |
| `declaredOmissions` | Ends the comparison itself listed as unmatched |
| `unreadOmissions`, `unknownEndRows`, `rowsWithoutEnd` | Text or rows that could not be assigned. Investigate any value above zero |

`allCases` adds the counts over cases, so one physical end counts once per case. Its RMS pools ends, not case averages. `eligibleEnds` counts ends only in cases that expect a stress.

Every copy of a duplicated end is excluded, even when the copies agree. Null, non-finite or wrongly sized values are omitted and never read as zero.

The report identifies models by argument order and cases by position and type. It holds no job names, node numbers, dimensions, paths or raw messages. A failed model shows a fixed `withheld` category, and the command exits with 1.

## Reproduce

Run from the repository root. Each model runs in its own worker.

```sh
node --test experimental/caesar-mechanics/end-coverage.test.mjs
node experimental/caesar-mechanics/end-coverage.mjs "$INPUT_XML" "$OUTPUT_XML"
node experimental/caesar-mechanics/end-coverage.mjs --bilinear "$E_IN" "$E_OUT" "$F_IN" "$F_OUT"
```

## Six paired exports with end stresses

The 25 December 2026 WebAssembly replay used the same six source pairs with initial stiffness (K1) and static bilinear stops (K1–K2). All counts below are per case. The two laws have identical coverage. The denominator for joint coverage includes only reported ends in eligible SUS and EXP cases. A dash indicates no comparable value.

| Model | Cases with ends / all | Force and moment / reported ends | S_L ends | S_E ends | All three / eligible ends | Runs with all three at both ends |
|---|---:|---:|---:|---:|---:|---:|
| A | 3 / 3 | 90 / 90 | 24 | 24 | 48 / 60 | 24 |
| B | 2 / 2 | 148 / 148 | 54 | 0 | 54 / 74 | 26 |
| C | 7 / 7 | 336 / 336 | 38 | 76 | 114 / 144 | 57 |
| D | 6 / 7 | 1214 / 1236 | 324 | 326 | 650 / 824 | 321 |
| E | 10 / 14 | 5740 / 5880 | 738 | 1845 | 2583 / 4116 | 1267 |
| F | 8 / 12 | 3888 / 3920 | 382 | 1528 | 1910 / 2450 | 950 |

The current WebAssembly replay covers **5,359 of 7,668** directed ends (69.9%), up from 4,368 (57.0%) at `830778c`. Both ends have all three quantities for 2,645 runs counted by case. The two stop laws use the same set of cases and have identical aggregate coverage. Neither replay produced malformed, duplicated or unclassified end rows.

C has one heated case labelled SUS. Its named primary solution now supplies 38 end stresses. The other ten ends lack a printed stress and factor. Earlier versions withheld all 48. The original comparison remains visible when a plain-junction sensitivity is run. Its peak sustained difference changes from 72.817 to 13.011 MPa and the RMS from 18.224 to 3.260 MPa. Six differences exceed 10 MPa in the original, two in the sensitivity. The XML cannot establish what fittings were installed.

## End screen v1

For each complete SUS or EXP end, compute three ratios. The numerator is the magnitude of the signed difference, using the Euclidean norm for each vector. The denominator is 5% of the reference magnitude plus a floor of 0.1 kN, 0.1 kN·m or 1 MPa respectively. Flag the end once if the largest ratio exceeds one. The review thresholds were chosen to prioritize inspection. They carry no engineering acceptance or parity verdict. The end screen tracks unverified branch declarations independently, including 40 directed ends in D.

| Stop law | Within screen | Flagged once | Force | Moment | Stress |
|---|---:|---:|---:|---:|---:|
| K1 | 3,352 | 2,007 | 1,493 | 1,215 | 1,028 |
| Bilinear trial | 3,612 | 1,747 | 1,229 | 805 | 693 |

The [global hinge correction](CAESAR_GUIDE_GAPS.md) was already present at `4a8361b`. Under each stop law 32 of the 38 additional ends fall within this screen and six are flagged. These runs use the ordinary merged translations.

The last three counts can overlap. Incomplete ends are excluded from these ratios and kept in the denominator. The CLI includes anonymized totals in `screen` and withholds a model if the workbench and the independent count disagree. The per-case screen in the local workbench also shows peak ratios and reasons. User-entered quantity tolerances have no effect on this screen.

## Why 2,309 directed ends are incomplete

The `missing` object counts one cause per incomplete end in SUS and EXP. The same reasons appear in **Stress review**. The denominator retains the 2,186 ends without reported stress information. An absent stress does not mean zero stress.

| Reason | Ends |
|---|---:|
| Neither stress nor SIF printed, unique direct match to a modeled rigid item | 2,092 |
| Neither stress nor SIF printed, no such rigid match | 94 |
| Stress printed on an item modeled as rigid | 57 |
| Distance to the far tangent differs | 46 |
| Printed element cannot be identified at the bend | 14 |
| Unbalanced load at an intermediate station | 6 |

Checking [bend stations](CAESAR_STATIONS.md) also removes some earlier matches. For example, D loses eight stress comparisons at tangents. The drawing identifies the nominal node. The comparison verifies the side and distance at the far tangent, subject to the station numbering assumption. The exported JSON marks those directions in `tangentEnds` and ends with neither stress nor SIF in `unstressedEnds`. The independently matched rigid subset is marked in `unstressedRigidEnds`.

E L14 now contributes 369 stress comparisons. Each signed operating minus installed range must match internally in pressure and factors. Each uses its own operating modulus scale. Between two such ranges, the same bend member, physical section, bending plane and axial and torsion factors must agree. The comparison uses the larger bending factor in each plane as in `check::operating_range` and records both pairs in `endFactors[].rangeBending`. The commercial rule remains unknown. The printed factors have no role in this choice. The 38 new ends have a peak difference of 7.847 MPa and RMS of 2.486 MPa under the bilinear trial.

## Errors on comparable ends

Each entry gives peak / RMS absolute error. The action columns pool all reported cases. Stress columns include only the named quantity.

| Model | Stops | Force (kN) | Moment (kN·m) | S_L (MPa) | S_E (MPa) |
|---|---|---:|---:|---:|---:|
| A | K1 | 1.664 / 0.458 | 1.648 / 0.563 | 4.425 / 1.001 | 31.167 / 6.404 |
| B | K1 | 0.121 / 0.045 | 0.099 / 0.027 | 2.749 / 0.917 | — |
| C | K1 | 0.151 / 0.057 | 0.482 / 0.150 | 72.817 / 18.224 | 75.576 / 19.698 |
| D | K1 | 1.533 / 0.275 | 2.393 / 0.292 | 9.522 / 1.717 | 100.785 / 10.919 |
| E | K1 | 115.477 / 22.318 | 112.177 / 12.896 | 31.973 / 2.540 | 6190.190 / 797.185 |
| E | K1–K2 | 2.813 / 0.514 | 0.896 / 0.115 | 31.973 / 2.540 | 118.940 / 9.132 |
| F | K1 | 2.258 / 0.575 | 5.245 / 0.483 | 31.162 / 1.889 | 31.828 / 2.884 |
| F | K1–K2 | 2.136 / 0.377 | 1.291 / 0.258 | 32.313 / 1.934 | 22.064 / 2.110 |

Read the [stress attribution](CAESAR_STRESS_ATTRIBUTION.md), [fitting factors](CAESAR_FITTING_FACTORS.md) and limitations of E1 (historical study) alongside these errors. The replay uses historical XML. A controlled friction rerun (historical study) is still outstanding.

## Limits

- Coverage is relative to the ends the comparison mentions. Export stations that it merges or drops earlier, and cases without any end row, are not in the denominator. Read `casesWithEnds` too.
- `present: false` cannot distinguish an old WebAssembly from a new one that omitted every end.
- An end is a run between shared stations, not always one element of the export.
- A small error on matched ends says nothing about omitted ends. A complete pair is not evidence of equilibrium.
- Errors have no tolerance, normalization or pass criterion. A peak in kN is not comparable between models of different size.
- Force, moment and stress errors are not independent. They come from the same solve.
- The CLI tests cover aggregation. Separate Rust and WebAssembly tests check section recovery, path matching and signed subtraction on synthetic models.
