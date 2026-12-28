# CAESAR II peak group: actions against recovery at size-change bodies

**25 December 2026 · Follow-up to the [reducer audit](CAESAR_REDUCER_AUDIT.md) and the [guide gap study](CAESAR_GUIDE_GAPS.md)**

The largest directed-end expansion stress difference of pair E under the bilateral guide trial, 133.0 MPa, sits at the to end of a size-change body that the reducer gate rejects on length. It is a recovery difference. The end actions there agree with the reference to 3 %. The bilateral guide trial did not create it: it removed an action difference of opposite sign that hid part of it.

Expansion cases only. Diagnostic. No default changes, nothing is fitted, and nothing here is a statement about what a code requires.

## Equation limits and sustained stress

The [sustained stress follow-up](CAESAR_SUSTAINED_EVIDENCE.md) separates the nine observations by component. The [reducer record check](CAESAR_FITTING_SOURCES.md) identifies an additional data source for D. No equivalent record for E is available.

**26 December 2026.** The tables below this section document earlier experiments. The [updated range checks](CAESAR_REDUCER_AUDIT.md#equation-limits-checked-on-26-december-2026) withhold one of the three proposed short splits because both walls have the same thickness. Its catalogue length is also unconfirmed. The replay uses the same two-slope law, bilateral guide, inferred reducers and one plain junction as the earlier trial. Only two short bodies are now split. All case names, directed pairs and reference values matched the previous run.

| E, sensitivity only | Ends | Peak absolute error, MPa | RMS error, MPa | Above 10 MPa |
|---|---:|---:|---:|---:|
| Expansion on `02cceb0` | 1,845 | 61.069 | 3.325 | 18 |
| Expansion with strict limits | 1,845 | 118.755 | 5.298 | 24 |
| Sustained on `02cceb0` | 738 | 19.353 | 1.884 | 9 |
| Sustained with strict limits | 738 | 19.361 | 1.902 | 9 |

All six new expansion differences over 10 MPa are at the withheld transition. The nine sustained differences over that screen are the same nine as before. Eight are on inferred reducers whose small-end D/t is outside the equation range. The remaining end differs by 10.912 MPa. Bending and torsion in a separate expansion case suggest a section modulus inconsistent with either available XML section at that end. This warning alone cannot establish which wall applies in the sustained case.

ASME B31.3-2022 §320.2 uses sustained indices. Printed expansion factors cannot be applied directly as sustained indices. As a diagnostic, replacing only the applied bending indices with the printed pair on the sustained row leaves at most 1.56 MPa at those eight ends and increases the ninth difference to 12.11 MPa. No replacement enters design or the paired counts.

Run `node experimental/caesar-mechanics/transition-trial.mjs INPUT.xml OUTPUT.xml --bilateral --single-junction` after building WASM. The `sustainedReview` field groups only measured differences over 10 MPa by the checks attached to each directed end in that case. Multiple checks share one count. The screen prioritizes investigation and cannot grant approval.

## Earlier side calculation

With bilinear stops and the bilateral guide, the peak difference is 133.049 MPa. Splitting the four eligible reducers elsewhere in the model leaves 132.921 MPa at this end. The body at the peak still fails the length gate.

For that body only, the separate `unconfirmedLength` estimate uses the next section and a bending factor of 1.8565 calculated from input geometry. With the same trial actions this gives 176.045 MPa against 169.639 MPa printed, a difference of 6.406 MPa. This estimate cannot establish the fitting type or far wall. It leaves the 132.921 MPa comparison intact and has no effect on sign-off.

## Method

[peak-group.mjs](../experimental/caesar-mechanics/peak-group.mjs) takes the bodies the reducer gate measures and, at each directed end, compares two fixed rules:

- **Reference rule.** Own section at the from end, the next element's section at the to end, the printed factor on bending and axial stress, torsion without a factor. This is the rule the reducer audit found. An end is split only if this rule rebuilds the printed stress from the printed actions within 0.5 MPa.
- **Plain rule.** Own section at both ends, unit factor.

The stress difference is then two parts. The **action part** is the reference rule on the calculated actions minus the reference stress. The **recovery part** is the calculated stress minus the reference rule on the calculated actions. The reverse counterfactual, the plain rule on the reference actions, is reported too. The calculated stress is also tested against four fixed rules (reference or other section, with or without the factor) to name what the calculation did.

The counterfactuals re-evaluate stress on unchanged actions. They are not a re-solve: a body modelled as a reducer has another stiffness and would move the actions.

Run: `node experimental/caesar-mechanics/peak-group.mjs <input XML> <output XML>`. Tests use invented bodies only.

## Evidence, pair E

The input declares no reducer. The gate measures seven size-change bodies: four candidates and three rejected on length. The reference intensifies all seven.

| | Candidates | Rejected on length |
|---|---|---|
| Bodies | 4 | 3 |
| Reference: from end on own section, to end on next section | 4 | 2 (the third closes on neither at the to end) |
| Length along the run over the table length | 1.00 | 1.12 to 1.28 |
| Inline / offset equal to half the diameter difference | 4 / 0 | 2 / 1 |
| Directed ends where the reference rule closes | 40 of 40 | 26 of 30 |

Ends above 10 MPa and peak, by option:

| Option | Group | Calculated | Action part alone | Recovery part alone | Peak calculated | Peak action | Peak recovery | Parts oppose |
|---|---|---|---|---|---|---|---|---|
| Bilinear | length | 14 | 8 | 15 | 118.9 | 78.9 | 196.7 | 6 |
| Bilinear + bilateral guides | length | 15 | 0 | 15 | 133.0 | 6.4 | 138.8 | 0 |
| Bilinear + infer reducers | length | 14 | 8 | 15 | 118.9 | 79.3 | 197.0 | 6 |
| All three | length | 15 | 0 | 15 | 132.9 | 6.7 | 139.3 | 0 |
| Bilinear | candidates | 16 | 18 | 24 | 116.6 | 26.0 | 93.4 | 4 |
| Bilinear + bilateral guides | candidates | 18 | 2 | 17 | 107.3 | 16.1 | 111.3 | 0 |
| Bilinear + infer reducers | candidates | 12 | 16 | 24 | 78.8 | 29.4 | 50.3 | 0 |
| All three | candidates | 17 | 2 | 16 | 62.3 | 10.6 | 60.0 | 0 |

- **The peak end.** Under bilinear alone its calculated moment is 1.47 times the reference moment: action part +79 MPa, recovery part −197 MPa, net −118. With bilateral guides the ratio is 1.03: action part +6 MPa, recovery part −139 MPa, net −133. The file-wide count of ends above 10 MPa falls from 93 to 53 in the same step.
- **What the calculation does.** At every unambiguous end of both groups, without inference, it follows the plain rule: 33 of 35 from ends and 29 of 31 to ends that close.
- **What the inference trial corrects.** At the candidates' to ends the calculation moves to the reference section (19 of 20, one ambiguous). No end gets the factor. The length-rejected bodies are untouched: same counts, same peak.
- **Plain rule on reference actions.** With the reference's own actions the plain rule still leaves 15 length-group ends and 18 candidate ends above 10 MPa. Better actions cannot close these ends.
- **Reference rule on calculated actions.** Under bilateral guides the two groups hold 33 of the file's 53 ends above 10 MPa. With the reference rule 2 ends of the groups stay above, peak 16 MPa.

## Reading

Evidence:

- The peak is recovery. The reference rule closes on the reference to 0.0 MPa at the peak end and the plain rule closes on the calculation to 0.0 MPa.
- The file maximum rises from 118.9 to 133.0 MPa because this end, at 117.8 MPa under bilinear alone, loses a cancelling action difference. The earlier maximum sits at another body of the same group and does not move. It is not a regression of the bilateral guide trial.
- The inference trial fixes the far section at candidates only. The factor is missing at every directed end, as the reducer audit already found.

Hypotheses, not shown here:

- That the three length-rejected bodies are reducers. The input does not say so. What the input shows is a short body between two diameters, 12 to 28 % longer than the table length, one of them with the lateral offset of an eccentric body. What the reference shows is reducer treatment. For two of the three the printed factor equals the repository equation, which does not use the length, to 0.2 %.
- That a wider length tolerance is safe. Three bodies in one file cannot set a tolerance, and the reducer audit found four length-rejected bodies in another pair at unit factor and without load, which neither support nor contradict it.
- That the third body's far section has another wall. The reducer audit found a wall that reproduces its modulus. It stays unconfirmed.

## Limits

- One pair, seven bodies, expansion cases only.
- Counterfactuals keep the actions fixed.
- Four ends of the length group do not close under the reference rule and are not split.
- The margins are ratios against the importer's own table. They describe the gate and do not classify a body.

## Re-solving short transitions

The optional **Infer reducers + split short transitions** comparison re-solves the whole model. The baseline includes the inferred catalogue bodies and leaves the other size changes intact. The trial changes only the eligible short bodies. Both solves use the same input and reference, stop law, guides and friction. This differs from the fixed-action estimate above.

Selection uses only input geometry, before reading any end differences. The [earlier two-leg study](CAESAR_JOINT_EVIDENCE.md) used a length of at most twice the larger outside diameter as a screening heuristic. Here that length is the full chord. The body must also qualify for the existing off-table end calculation. This requires a listed size pair, positive axial projection outside the 1 mm length tolerance, unique continuation, compatible offset and in-range equation. Adjacent hypotheses and unverifiable midpoint splits stop the trial. A qualifying body is split at half length with the adjoining outlet section. It is still an unconfirmed fitting. The ordinary importer and design solver retain their original rules.

### Paired results for E

Both runs used bilinear stops and the two-way vertical guide with its XML gaps. Each row compares identical directed ends with unchanged reference stresses. The count uses an absolute difference above 10 MPa as a diagnostic screen.

| Quantity | Ends | Peak difference (MPa), intact → split | RMS difference (MPa), intact → split | Above 10 MPa, intact → split |
|---|---:|---:|---:|---:|
| Expansion, three short bodies | 30 | 132.921 → 3.037 | 52.966 → 1.395 | 19 → 0 |
| Expansion, all | 1,845 | 132.921 → 89.015 | 8.466 → 5.070 | 50 → 32 |
| Sustained, three short bodies | 12 | 9.282 → 10.904 | 5.870 → 3.869 | 0 → 1 |
| Sustained, all | 738 | 19.133 → 19.353 | 2.122 → 2.053 | 10 → 11 |

The particular expansion end with the former peak now differs by 1.110 MPa. The new maximum lies at a junction without a type. The 32 remaining expansion differences above 10 MPa are at this junction (14) and size changes (18). For diagnosis, substituting only the printed bending pair in the 15 compared results at the junction brings their peak difference to 3.771 MPa. Those printed factors never entered either solve. Four records still have a [section conflict](CAESAR_SECTION_EVIDENCE.md).

The conclusions depend on the restraint model. Keeping the default merged translations with the same bilinear law leaves 8 of 30 expansion differences above 10 MPa on the three bodies after splitting, with a peak of 68.206 MPa. On the other five inputs there was no eligible short transition. This replay cannot verify the fittings, the far walls or the commercial solver settings.

Run the paired check with a rebuilt web WASM from the repository root. Omit the last flag for the merged translations. The command checks that both populations match before printing aggregate results.

```sh
node experimental/caesar-mechanics/transition-trial.mjs "$INPUT_XML" "$OUTPUT_XML" --bilateral
```

## Isolating the remaining 32 expansion differences

26 December 2026. We repeated the historical E replay with bilinear stops, bilateral XML guide clearances, inferred catalogue reducers and the same three short bodies split. Each row below has the same expansion cases, directed stations and reference stresses. The 10 MPa threshold tracks the original outliers. The other screen compares the absolute **stress** difference against 1 MPa plus 5% of the absolute reference stress. That count excludes the force and moment tests in the full end screen.

| Model E, 1,845 paired End S_E results | Over 10 MPa | Newly over 10 | Over stress screen | Peak absolute error (MPa) | RMS (MPa) |
|---|---:|---:|---:|---:|---:|
| Original junction | 32 | — | 129 | 89.015 | 5.070 |
| Single plain junction, re-solved | 18 | 0 | 114 | 61.069 | 3.325 |
| Separate out-of-range calculation on 40 of those ends | 1 | 0 | 83 | 10.558 | 1.128 |

**Junction.** The [reference-only checks](CAESAR_JUNCTION_CONTROL.md) support a plain joint for this export. The optional solve drops the undeclared tee's fitting flexibility, offset and intensification together. Across its 15 expansion ends the peak fell from 89.015 to 2.356 MPa and all 14 differences over 10 MPa disappeared. The other 1,790 ends outside that joint and the four thick transitions stayed below 10 MPa. On the 738 paired sustained ends, the count over 10 MPa went from 11 to 9 and RMS from 2.053 to 1.884 MPa. The sustained peak remained 19.353 MPa.

The same single-junction check withheld A through D because the input did not identify exactly one eligible untyped junction. F lacked complete matching EXP end evidence. The prior numerical comparison rows across A through F were unchanged with this option off.

**Thick ends.** The [independent calculation](CAESAR_THICK_TRANSITION.md) probes four inferred bodies outside the small-end slenderness limit. The last table row keeps the preceding solve and replaces only those 40 stresses in the diagnostic summary. It uses the calculated actions and the equation with input sections. It leaves all ordinary stresses, design checks, screen flags and tolerances untouched. The one difference above 10 MPa is in a difference of expansion ranges. Changing only the bending moment from reference to calculated produces a signed effect of −10.43 MPa at that end.

All results remain on hold. The actual fitting type, end walls, restraint behavior and commercial settings still need independent confirmation. These are historical exports. The large motion in this reference also exceeds the small-rotation regime.

Run with a rebuilt WASM and Node with TypeScript type stripping. The command checks the population before emitting aggregate results.

```sh
node experimental/caesar-mechanics/transition-trial.mjs "$INPUT_XML" "$OUTPUT_XML" --bilateral --single-junction
```
