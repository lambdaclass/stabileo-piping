# CAESAR II stress factors by fitting type

The [joint audit](CAESAR_JOINT_EVIDENCE.md) supersedes the earlier plain-pipe classification for the 1.463 and 1.907 factors in D and F. Both bodies adjoin a rigid element of another diameter. That locates a transition without proving a reducer was installed.

**25 December 2026 · Diagnostic from the `830778c` replay**

Several large expansion differences in C, D, E and F coincide with different stress factors at junctions, size changes and ends with unexplained printed factors. In A the factors agree on the ten matched runs. Some large bend differences in E occur even with matching factors. The second expansion case of E also contains ten unexplained bend factor differences. These findings use run maxima. See the [end analysis](CAESAR_STRESS_ATTRIBUTION.md) for the expanded set of directed ends.

Expansion (displacement range) cases only. Sustained indices are a different quantity and were not read, compared or assumed equal to these factors. Nothing was fitted and the solver was not changed.

## Method

[fitting-factors.mjs](../experimental/caesar-mechanics/fitting-factors.mjs) works in two steps.

1. **Reference alone.** Each printed element end gets a fitting type from the input topology and records. Its *implied* factor is the printed bending stress divided by |M_b|/Z, where M_b is the printed end moment less the torsion recovered from the printed torsion stress, and Z is the nominal section modulus. No element axis or bend plane is assumed. If the printed in-plane and out-of-plane factors were really used, the implied value lies between them. No Stabileo result enters this step.
2. **Pairing.** For each matched run the comparison gives one reference and one calculated factor and both S_E. The *factor part* is the stress change from swapping the factor at the reference moments and axial stress. It needs no change of stiffness or end action. The *remainder* is everything else. The split is withheld when the printed code stress does not close on its own printed parts.

Fitting types, from the input only:

| Type | Rule |
|---|---|
| Bend | A bend element ends at the node, or the station is one of its generated points |
| Declared tee | Three or more elements meet and the node has a `SIF` record |
| Undeclared junction | Three or more elements meet with no `SIF` record |
| Declared inline | A `SIF` record at a node where two elements meet. The type code is not interpreted |
| Size change | Two pipes of different outside diameter meet. None of the six inputs has a `REDUCER` record |
| Beside size change | Far end of an element that touches a size change. Either neighbour may be the reducer body |
| Plain | None of the above |

Measured on the six local pairs with the prebuilt WASM comparison, bilinear trial requested. It was used in E and F and is not applicable in A, C and D. Model B has no expansion case in its output.

## The reference check holds on plain pipe

Loaded plain ends with unit printed factors give a median implied factor of 1.0000 in A, D, E and F and 0.9999 in C. That supports the nominal section modulus and the torsion removal. E and F print no force report for their expansion ranges, so the signed difference of the two source cases was used. The same control closes there. Two of E's five expansion cases have no usable source cases and are reported as such.

## Findings by fitting type

Stress differences are calculated minus reference, in MPa, for the worst run of that type in the worst expansion case. A peak is a run that differs by more than 10 MPa.

| Type | Model | Runs | Factor differs | Peaks (with factor difference) | Worst run | Factor ratio, calc/ref | Factor part / remainder |
|---|---|---:|---:|---:|---:|---:|---|
| Bend | A, C, D, F | 1, 10, 27, 30 | 0, 2, 0, 0 | 0 | ≤ 6.5 | 1.000 | ≈ 0 / all |
| Bend | E | 39 | 0 | 13 (0) | +143.4 | 1.000 | 0.0 / +143.4 |
| Undeclared junction | C | 5 | 5 | 4 (4) | +75.58 | 5.325 | +72.39 / +3.19 |
| Undeclared junction | F | 2 | 2 | 0 | −4.25 | 2.155 | not located, see limits |
| Declared tee | E | 17 | 3 | 5 (3) | +60.12 | 2.217 | +65.01 / −4.89 |
| Declared tee | D | 4 | 1 | 1 (1) | −20.99 | 0.839 | withheld |
| Declared tee | F | 6 | 0 | 0 | −3.30 | 1.000 | 0.0 / all |
| Declared inline | D | 15 | 7 | 6 (6) | −22.29 | 0.434 | withheld |
| Size change | D | 6 | 3 | 2 (2) | −100.8 | 0.597 | −39.4 / −46.3 in the other case |
| Size change | E | 6 | 5 | 5 (4) | −114.1 | 0.539 | withheld |
| Plain | D | 26 | 1 | 1 (1) | −46.09 | 0.683 | withheld |
| Plain | E | 95 | 3 | 10 (3) | −123.2 | 0.631 | −60.8 / −62.4 |
| Plain | F | 114 | 1 | 2 (1) | −22.06 | 0.524 | withheld |
| Plain, bend | A | 9, 1 | 0, 0 | 0 | +0.97 | 1.000 | 0.0 / all |

### Bend factors and end actions

- The two sides give the same bend factor on every bend run in A, D and F, and in E's worst case. C has two differing runs, neither a peak. Its worst bend run differs by under 1 MPa.
- In the reference, every loaded bend end with a factor above one contains that factor in its stress (40 ends in D, 151 in F, 8 in A, 4 in C).
- The median printed out-of-plane to in-plane ratio is 0.8333 = 0.75/0.9 in A, C, D and F, and 0.837 in E.
- The magnitude is 0.93 to 0.95 of the unstiffened elbow formula evaluated on nominal dimensions (E varies from 0.82 to 1.30). That formula was written from memory and **not checked against the code text**, so the gap is an observation. Both sides agree on it anyway.
- E's bend peaks (13 runs, up to +143.4 MPa) have equal factors. They are end action differences under the imposed lift, already excluded from acceptance.

### C: undeclared junctions

All six junction ends in the reference are loaded and built with a unit factor (implied 0.9999). The input declares no intersection. Stabileo applies 5.325 on the worst run. Factor part 72.39 of 75.58 MPa. The split scales bending only, so the 3.19 MPa left includes the axial factor. This confirms [the tee evidence](CAESAR_TEE_EVIDENCE.md) by a different route: no bend plane, no closure test.

### D: three separate sources, all with a lower calculated factor

1. **Size change, −100.8 MPa.** The reference prints a factor above one at an undeclared size change and builds the stress with the adjoining pipe's section. With the element's own section the implied factor would be 17. Stabileo applies one (ratio 0.597). In the second expansion case, where the split closes, 39.4 of 85.7 MPa is the factor and 46.3 MPa is not. That remainder is consistent with the section convention, which this split does not separate.
2. **Declared inline records, up to −22.3 MPa.** Thirteen `SIF` records, eleven on two-element nodes. Nine of those 21 ends print a factor above one and all nine contain it. Seven of 15 runs differ and all six peaks are among them. The calculated/reference end stress has a median of 0.43 on loaded ends. The calculated side does not carry these declared factors.
3. **One plain run, −46.1 MPa.** The reference applies 1.463 at an end with no record and no size change. The stress contains the factor. The input XML does not say where it comes from.

Bends: 0 of 27 runs differ and the worst is 3.7 MPa.

### E: mixed, and still excluded

Factor differences exist in both directions: 2.217 times the reference on three declared tee runs where the reference stress contains a unit factor (+47 to +60 MPa, factor part 54.6 to 65.0), and 0.54 to 0.63 on size changes and three plain runs. Seven of ten plain peaks and all 13 bend peaks have equal factors. Factor differences explain a minority of E's peaks.

### F: one factor, plus a uniform bias

- The peak (−20.7 to −22.1 MPa in three cases) is a single plain run where the reference applies 1.907 and Stabileo about one (ratio 0.524). The reference stress contains the factor. The outside diameter does not change there, so only the wall can identify it as a fitting. This is the reducer candidate of the [end action study](CAESAR_END_ACTIONS.md).
- Declared tees agree on all six runs, within 3.3 MPa.
- With equal factors, loaded plain ends run at a median 0.958 to 0.961 of the reference (82 to 86 ends) and bends at 0.98 to 0.99. That bias is not a factor effect.
- The two undeclared junction runs get 2.155 against a unit factor in the reference, yet differ by at most 4.3 MPa.

### A

No run differs in factor. The ten matched runs agree within 0.97 MPa. Two runs are unmatched, so the 1.747 MPa of the [comparison](CAESAR_COMPARISON.md) is not attributed here.

## What this supports

1. **Junctions.** An undeclared junction is a modelling choice the import makes, and the reference made the opposite one in C and F. The labelled second run proposed in the tee evidence covers it. E shows the same pattern at three *declared* tee runs, which needs the per-end factors to locate.
2. **Declared inline factors.** D's records are in the input. Reading them is an import question that can be settled without any reference stress.
3. **Size changes.** The factor and the section convention move together. Do not adopt the adjoining section because it reduces D's difference. The fitting has to be declared first.
4. **Unexplained plain factors (D, E, F).** The input XML does not contain their source. They need the original neutral file or report, not inference from printed stresses.

None of this shows which factor is right for the built fitting.

## Run it

```sh
node experimental/caesar-mechanics/fitting-factors.mjs INPUT.XML OUTPUT.XML            # reference only
node experimental/caesar-mechanics/fitting-factors.mjs INPUT.XML OUTPUT.XML web/src/wasm  # with pairing
node --test experimental/caesar-mechanics/fitting-factors.test.mjs
```

The output is aggregated by fitting type and holds no names, paths, node numbers or dimensions.

## Limits

- The comparison gives one factor per run, not per end. The swap goes to the reference end with the largest printed factor, or to the end of the run's fitting type when both print the same. Where the calculated factor sits at another end the split is wrong. F's undeclared junctions show it: a factor part of +34 to +53 MPa against a total of −2.6 to −4.3 MPa. Those values are not used above.
- Both plane factors are scaled alike and the axial factor is left unchanged.
- The code stress form used to gate the split is the 2018 B31.3 displacement stress as coded here. It was not checked against the text. Where it does not close the split is withheld (most of D).
- End rows and run maxima can disagree. In A one end row differs by 31 MPa while its run agrees within 1 MPa. The tables above use run maxima. End medians are supporting evidence only.
- Unmatched runs are outside every count: 2 in A, 5 in D, 31 in E, 40 to 42 in F.
- Sixteen tee ends in E and F and two in D are generated stations with no section in the input. They are counted and carry no verdict.
- E's second expansion case reports ten differing bend factors that the other cases do not. Not investigated.
- The WASM build is the one in the tree. It was not rebuilt.
- The tests use an invented line. They cover type classification, a planted factor with torsion, a printed factor the stress does not contain, unequal plane factors, the adjoining section, a factor difference against an end action difference, a stress that does not close, and an expansion range with and without its source cases.
