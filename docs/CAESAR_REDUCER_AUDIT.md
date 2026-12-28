# CAESAR II reducer candidates: gate, end sections and the trial

**25 December 2026 · Follow-up to the [two-leg and transition study](CAESAR_JOINT_EVIDENCE.md) and the [directed-end trial](COMMERCIAL_BENCHMARK.md#factors-at-a-directed-end)**

## Equation limits checked on 26 December 2026

ASME B31J-2017, Table 1-1, item 3.1, Note (11)(a) and (e) require open intervals for the cone angle and the ratio of large-end to small-end wall thickness. The equation now requires `5° < α < 60°` and `1 < T1/T2 < 2.12`. A default estimate capped at 60° also fails the angle check. The small-end condition `5 < D2/T2 < 80` remains in force. The equation itself is unchanged. The numerical checks cannot confirm the installed fitting or the wall profile through its body under Note (11)(c). Verify these from fitting records.

The stricter limits apply to design and review. A unit fallback for an inapplicable fitting remains unverified. Neither a good fit to a commercial result nor an extrapolation provides a design factor. The XML comparison only exposes the existing separate sensitivities for a single low wall ratio or a thick small end. It never extrapolates equal walls.

The six-pair replay reproduced all 66 ordinary candidate ends in the original and inferred solves. The independent calculation reproduced all 64 available supplemental rows, including both sets of actions. These comprise 16 in-range rows in D, 40 thick-end extrapolations in E and 8 low wall-ratio extrapolations in F. Two equal-wall ends in A now have no supplemental value. In C, eight ordinary factor rows change, all at unlisted size pairs with almost no load. Their affected stress differences change by less than 0.000001 MPa. The base comparison rows for A, B, D, E and F stayed identical to `02cceb0` under both stop laws.

For E, the additional off-table length probe retains 20 of the original 30 eligible rows. See [the paired E results](CAESAR_PEAK_GROUP.md#equation-limits-and-sustained-stress) for the effect of withholding a short body with equal walls.

## Earlier replay with split reducer factors on `02cceb0`

In the opt-in comparison, the two halves of a split reducer share the factor calculated at the synthetic midpoint. Each compatible physical end uses its own signed actions and section for `End S_L` and `End S_E`. The JSON marks these ends with `endFactors[].reducer`. The design calculation and the default import are unchanged.

The independent replay reproduced the expansion rows on all 66 paired candidate ends, under both the base and the trial, and all 66 supplemental estimates offered for those candidates. In A, applying the factor increased the trial peak from 3.012 to 28.951 MPa. In D it reduced the peak from 48.525 to 37.106 MPa. The ordinary trial peaks in E and F were unchanged. The historical files do not establish the installed fittings.

| Supplemental basis | Candidate ends | Treatment |
|---|---:|---|
| `inRange` | 18 | A and D, both sections within the equation limits |
| `wallRatio` | 8 | F, wall ratio below one |
| `smallEndSlenderness` | 40 | E, small-end diameter over wall at or below five |

Ten of those 40 results in E belong to a body with a small lateral deviation inside the 1 mm concentric allowance. The [thick-end check](CAESAR_THICK_TRANSITION.md) now includes them on the actual body chord. The probe still excludes a genuine eccentric offset combined with extrapolation. Separately, 30 ends in E carry `unconfirmedLength` where the size pair is in the table but the length fails the 1 mm gate. This estimate uses the original chord and unchanged actions, a unique continuation and compatible offset, and requires the equation to be in range. The fixed-action estimate leaves the body intact. A [separate opt-in sensitivity](CAESAR_PEAK_GROUP.md#re-solving-short-transitions) now re-solves the short subset with changed stiffness. See the [peak example](CAESAR_PEAK_GROUP.md).

The `sectionConflict` warning requires the printed bending and torsion components to imply consistent section moduli differing from both available sections by more than 0.5%. It cannot supply a missing wall thickness. No printed result sets a factor, selects a candidate or changes the imported model. Supplemental rows never enter the ordinary comparison.

## Earlier audit on `4a8361b`

The following observations and tables describe the previous binary. It placed factors only at the synthetic midpoint. Ten bodies in the six historical pairs passed the length and size gate, five against a rigid neighbour. The trial changed the far section and omitted the midpoint factor at the source ends.

Expansion cases only. Diagnostic. No default changes, and nothing here is a statement about what a code requires.

## Method

[reducer-audit.mjs](../experimental/caesar-mechanics/reducer-audit.mjs) has three parts that do not feed each other.

1. **Gate, input only.** Every straight element whose only continuation has another outside diameter gets the outcome of the importer's test: candidate, length, offset, large end not listed, small end below the listed range. The size table is parsed from `B169_REDUCERS` in the importer source at run time, so no dimension is restated. The result is compared with the candidates the current WebAssembly import lists.
2. **Reference, input and output only.** At each end the printed end moment is split along the body's own axis. The modulus implied by `factor × bending moment / printed bending stress` is compared with the body's section and with the next element's section, to 0.5 %. The printed torsion stress carries no factor and gives a second, independent modulus.
3. **Trial, two Stabileo reports.** For each candidate end, the change of `End S_E` between the base run and the trial is compared with what a new far section and the redistributed end moment alone would give. The reference stress over the trial stress, with the moment difference removed, is compared with the printed factor.

The printed factor is also compared with `reducer_equation` of [tees.rs](../crates/piping-stress/src/tees.rs) evaluated with that file's defaults, in and out of its range tests. This asks whether the reference printed what this repository would compute. The probe in the audit module was transcribed from the repository and **not checked against the code text**.

[reducer-replay.mjs](../experimental/caesar-mechanics/reducer-replay.mjs) is a fourth, separate part. It recomputes the stress at each candidate end from the signed end force and moment rows of the base report and of the trial report, on the two sections the input holds. Its equation, range tests and report-only wall extrapolation were transcribed from the code text of `reducer_factors`, `reducer_equation` and `xml_wall_sensitivity`, and agree with the audit's probe. The reference is used there only as the value to compare with and as evidence of the section it used. It never sets a section, a factor or an action.

## Findings

### Gate

The audit's gate agrees with the import on all six inputs.

| Outcome of the gate | A | B | C | D | E | F | Total |
|---|---:|---:|---:|---:|---:|---:|---:|
| Candidate | 1 | 0 | 0 | 4 | 4 | 1 | 10 |
| … with a rigid neighbour | 1 | 0 | 0 | 1 | 2 | 1 | 5 |
| Rejected on length | 0 | 0 | 2 | 0 | 3 | 0 | 5 |
| … with a rigid neighbour | 0 | 0 | 0 | 0 | 1 | 0 | 1 |
| Rejected, large end not listed | 0 | 0 | 2 | 0 | 0 | 0 | 2 |

- A rigid neighbour neither blocks nor forces a candidate. The gate reads the rigid element's entered diameter and wall as the far section.
- The reference intensifies nine of the ten candidates. The tenth, in A, prints a unit factor.
- The three bodies of E rejected on length are all intensified by the reference. Their length differs from the table value by more than the 1 mm the gate allows. The four of C are at unit factor and carry no load.
- No straight element changes size at its from end only, against something the gate did not measure. Fifteen elements in B, C, E and F change size at a junction or a line end, which the gate does not consider.

### Section used at each end

| Candidates, all expansion cases with moments | All | Rigid neighbour |
|---|---:|---:|
| Bodies | 10 | 5 |
| From end closes on the body's own section | 10 | 5 |
| To end closes on the next element's section | 8 | 4 |
| To end closes on neither section | 2 | 1 |
| Torsion checks that agree with the bending modulus | 41 of 41 | |

- The reference prints the same factor at both ends and applies it to bending on **different sections**: the body's own at the from end, the far one at the to end. This resolves the nine "other" ends of the earlier study, which tested the neighbour's section without splitting the moment along the axis.
- With a rigid neighbour the far section is the rigid element's diameter and wall as entered, in four of five bodies. The importer takes the same values. **No import defect.**
- Two bodies (one in A, one in D) close on neither section at the to end, in every loaded case, and bending and torsion imply the same modulus. A far section with the next element's diameter and **another wall** reproduces that modulus. For the body in D, the repository equation evaluated with that wall then equals the printed factor to 0.2 %. The same holds for one of E's length-rejected bodies.
- This is consistent with a far wall held in a reducer record that the XML export drops. It cannot be recovered from the input.
- The body in A is one of the two. Its far end is not on plain-pipe section, so the reference treated it as a transition and still printed a unit factor. The earlier reading that the modeller left it as plain pipe does not follow from the unit factor alone.

### Printed factor against the repository equation

| Intensified candidates | Bodies |
|---|---:|
| Equal, in range | 1 |
| Equal, outside the small-end slenderness test | 4 |
| Equal, outside the wall-ratio test | 1 |
| Differs, closed by the wall implied at the far end | 1 |
| Differs, unresolved | 2 |

- Six of nine printed factors equal the equation with default geometry to 0.2 %. Five of those are outside a range test, where Stabileo declines to apply the equation and leaves a unit factor.
- The two unresolved bodies in D are the same size pair in opposite directions. Their far section closes, so the wall is not the cause. In an exploratory fit outside the module, a cone angle of about half the default reproduces the factor, which may again be a dropped record field. Not established.

### Why `End S_E` moves in the trial

| Candidate ends, bilinear base against the trial | From ends | To ends |
|---|---:|---:|
| Paired ends, A + D + E + F | 33 | 33 |
| Change within 5 % of section ratio × moment change | 32 | 22 |
| Element carries a trial factor above one (A and D only) | 9 | 9 |

- The to end moves by the ratio of the two section moduli. The from end moves only with the redistributed moment, a few percent. Eleven to-end misses are in E (ten) and D (one), where the moment split between bending, torsion and axial load changes with the large rotations.
- **No directed end receives the factor.** The import splits the body at mid-length and the factor is assigned at the synthetic midpoint. The reference has no row there. In D the reference stress over the trial stress, with the moment difference removed, is within 5 % of the printed factor at 12 of 16 ends. In E it is at 19 of 24.
- In D, ends differing by more than 10 MPa go from 9 in the base to 6 in the trial. Multiplying the trial's end stress by the trial's own midpoint factor leaves 3, by the printed factor 0. These products apply a bending factor to the whole stress and are an illustration, not a calculation.
- In F the same ratio is 0.80 of the printed factor at all eight ends. Torsion is a large share there and is not multiplied by the bending factor. The benchmark's existing end sensitivity, which treats bending and torsion separately on each end's section, reproduces those reference stresses.
- In A the trial brings the to end within 10 MPa because the section changes. Applying a factor there would add an error, since the reference printed one.
- In E and F the trial factor is one on every candidate. The range tests reject the geometry, so the trial changes the section and nothing else.

## End sensitivity replay

The importer splits an inferred reducer at mid-length. The run calculation assigns the fitting factors at that interior station. The directed rows at the two original nodes consequently lack those factors. The ordinary rows remain visible. In the explicit inference trial, a separate `reducerEnds` table now evaluates the factors on both nominal end sections. Each end uses its own signed force and moment vectors. The second section comes from the downstream element, which can be rigid.

The diagnostic requires one directed printed stress record, independently matched stress and actions at both ends, and a supported operating minus installed expansion case. The equation uses the repository's default taper dimensions. For an eccentric candidate, bending and torsion are resolved about the body's chord in export axes. The original moments already act at the respective ends. No additional offset couple is applied. The eccentric calculation requires a one-sided offset within the existing 1 mm dimensional tolerance and an in-range equation. It cannot combine an offset with wall extrapolation.

The table below compares peak absolute differences in MPa over exactly the ends admitting the extra diagnostic. All comparisons use bilinear stops where present. The last column also uses the same end sections and factors, substituting only the reference actions. All three columns compare with the printed code stress.

| Model | End observations | Assumption | Ordinary inferred End S_E | Separate end trial | With reference actions |
|---|---:|---|---:|---:|---:|
| A | 2 | Eccentric, in range | 3.012 | 28.951 | 25.243 |
| D | 16 | Eccentric, in range | 48.525 | 37.106 | 39.976 |
| F | 6 | Concentric, wall-ratio extrapolation | 19.353 | 0.876 | <0.001 |

Both A differences increase. All 16 D and six F differences decrease. In particular, A's unit factor cannot establish a plain pipe. Its far-end modulus conflicts with the assumed sections. Confirm the actual fitting geometry before interpreting any improvement. The extra table never changes design checks, end counts, run maxima or base rows.

E's four inferred bodies fail the small-end slenderness test. Their end sensitivity is withheld with a note. Three other intensified bodies in E miss the catalogue length by more than 1 mm and remain outside the candidate set. The study leaves both limits unchanged. B and C have no inferred candidates.

## Independent replay per end before the correction

The replay recomputes every number above without reading the reports' stresses. One row is one candidate end in one paired expansion case.

**What the code does, as replayed.** At a directed end the stress is `hypot(i · (|N|/A + M_b/Z), i_t · M_t/Z)`. The force and moment are split along the body's chord. The bending factor multiplies the axial stress as well as the bending stress. A separate torsion factor, from the equation with halved coefficients and the same clamp to one, multiplies the torsion term. `A` and `Z` are nominal, the body's own at the from end and the next element's at the to end.

| Replay, bilinear base and trial | A | D | E | F |
|---|---:|---:|---:|---:|
| Paired ends | 2 | 16 | 40 | 8 |
| Base `End S_E` reproduced with unit factors, own section at both ends | 2 | 16 | 40 | 8 |
| Trial `End S_E` reproduced with unit factors, far section at the to end | 2 | 16 | 40 | 8 |
| `reducerEnds` rows | 2 | 16 | 0 | 6 |
| … reproduced, trial actions and reference actions | 2 | 16 | | 6 |
| Basis of the factor | in range | in range | withheld | wall-ratio extrapolation |

- Both reports' `End S_E` follow from their own signed end actions to 0.1 % at all 66 ends, with unit factors. This confirms independently that the ordinary trial row changes the to-end section and carries no factor at either end, in A and D too, where the midpoint has one.
- All 24 `reducerEnds` rows are reproduced, with both sets of actions. F has eight paired ends and six rows. The other two are in a case that is not an operating minus installed range, which the diagnostic does not admit.

**Why E receives no factor.** In all four candidates the small end's diameter over wall is **below the lower bound of 5** of the slenderness test. It is a thick small end, not a thin one. `reducer_factors` returns the limit before evaluating the equation, the ordinary run falls back to a unit factor at the midpoint, and `reducerEnds` withholds the body. The report-only extrapolation covers the wall-ratio test alone. Nothing else rejects them: the cone angle, knuckle and wall-ratio tests pass.

| E, 40 ends, peak absolute difference from the printed stress | Peak, MPa | Ends above 10 MPa |
|---|---:|---:|
| Base | 116.6 | 16 |
| Trial as reported | 78.80 | 12 |
| Equation without the range test, trial actions | 29.41 | 16 |
| Equation without the range test, reference actions | <0.001 | 0 |

- With the reference's own actions, the equation without the range test and the two input sections reproduce all 40 printed end stresses. The equation equals the printed factor to 0.2 % at all 24 ends where a factor is paired. So the reference evaluates the same equation outside this limit, on the sections the XML holds.
- With the trial's actions the same factor lowers the peak and brings 20 of 40 ends closer, the other 20 farther. More ends are above 10 MPa than without it. The remaining difference in E is in the end actions, not in the factor or the section. This row is a what-if outside the equation's stated range. It is not a proposal to lift the limit.

**Factor taken at mid-length.** The import puts the factor at the synthetic midpoint. The replay evaluates the same factor and section on the moment at mid-length, obtained from each end's actions by equilibrium. The two ends agree on that moment to 1e-8 of the end moment in every row.

| Stress at mid-length over stress at the end, same factor and section | A | D | E | F |
|---|---:|---:|---:|---:|
| Largest departure from one | 3.6 % | 19 % | 11 % | 6.8 % |
| Ends beyond 5 % | 0 of 2 | 4 of 16 | 22 of 40 | 2 of 8 |

- Carrying the midpoint stress or the midpoint moment to the ends would leave these differences, on top of the choice between the two sections that meet at the midpoint. The factor has to be evaluated with each end's own actions on each end's own section, as `reducerEnds` does.

**A section the XML does not support.** An end is marked unsupported when the reference's own bending and torsion stresses imply one modulus, and that modulus is neither the body's nor the next element's to 0.5 %. The test reads input and output only and is independent of both runs.

| Ends by that test | A | D | E | F |
|---|---:|---:|---:|---:|
| Supported | 1 | 14 | 40 | 8 |
| Not supported | 1 | 2 | 0 | 0 |

- The three unsupported ends are the to ends of the two bodies found above. `reducerEnds` evaluates them on the next element's section like any other. It has no field that tells them apart.
- In D the two unsupported ends are within 2.1 MPa with or without the factor, and the equation is 5.7 % above the printed factor there. In A the factor moves the unsupported end from 3.0 to 18.9 MPa and the supported one from 2.4 to 29.0 MPa, since the reference printed a unit factor. An agreement at an unsupported end is not evidence for the assumed section.

## Run it

```sh
node experimental/caesar-mechanics/reducer-audit.mjs INPUT.XML OUTPUT.XML
node experimental/caesar-mechanics/reducer-replay.mjs INPUT.XML OUTPUT.XML
node --test experimental/caesar-mechanics/reducer-audit.test.mjs experimental/caesar-mechanics/reducer-replay.test.mjs
```

The output is aggregated and holds no names, paths, node numbers or dimensions. It needs the built WebAssembly package.

## Limits

- Six historical pairs and ten candidates. No new commercial run.
- The bilinear base and trial are used, as in the benchmark table. E's operating state has extreme rotations and stays outside validated use.
- An end is counted when its unintensified bending is above 1 MPa on the stiffer section, and torsion is checked above 0.1 MPa. Sensitivity to these thresholds was not measured.
- "Closes" means 0.5 % on the section modulus. It does not identify diameter and wall separately. The implied wall assumes the next element's diameter.
- The implied wall and the implied cone angle are inferences from one equation. They are not evidence of what the record contained.
- The tests use invented runs. They cover each gate outcome, a rigid neighbour, the diameter rounding, bodies the gate never measures, the range tests of the probe, the section closure at each end including an eccentric body and a mismatched torsion, a far wall the export dropped, the section-ratio move of the to end, a trial that already carries the factor, and unpaired cases. The replay's tests cover each factor basis, both sides of the slenderness test, the stress formula, the mid-length moment from either end, a report that does not follow from its own actions, a withheld and an offset body, an unsupported section, and unpaired cases.
- The replay matches a report's stress to 0.1 % or 0.001 MPa. It assumes no load along the body when it moves a moment to mid-length, which holds for a range between two states of the same weight.
