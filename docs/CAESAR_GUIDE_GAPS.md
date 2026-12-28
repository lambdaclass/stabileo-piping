# Bilateral guide clearance replay

A two-way vertical restraint can occur with a gapped guide and an axial limit stop at the same point. The neutral-file conversion merges that combination into a support with three fixed translations. The original axis clearances survive in the XML. In the **Stress and loads** comparison, **XML gaps · two-way vertical** uses them in an isolated sensitivity run. The ordinary import, design calculation and saved network are unchanged.

## What the option means

- The export must have an identifiable Y-up gravity resultant. The three input restraints must be a bilateral Y restraint, a guide and a limit stop with explicit directions. Both horizontal clearances must be positive. The seat must have zero gap and an explicit, nonnegative friction coefficient. The other faces must have zero friction.
- The support must have exactly three fixed translations and free rotations in the converted model. We reject conflicting supports, node links, prescribed motion, added springs, ambiguous fields, placeholder directions, and axes inconsistent with any adjacent pipe. The trial is withheld when it cannot identify an eligible group.
- The compiler uses the six contact faces shared with the rotation review. Opposing vertical faces have identical finite penalty stiffness. Only the compressed face contributes friction. Case friction multipliers still apply. Check the actual hold-down and shoe details before using this model.
- **Translation** and **Force** display the available travel comparisons. Both vectors are projected on the declared XML axes. Margin equals the gap minus the absolute trial travel. Negative margin measures penetration in this finite-stiffness model. It does not measure an allowable. JSON keeps the input axes, gaps in mm, friction and signed comparison vectors. The printable report includes the travel table.
- The existing **Base** bars always refer to the as-imported model with initial stop stiffness. If more than one option is enabled the bars include all those changes. Use the paired replay below to isolate clearances with the same stop law.

## Replay of model E with global link axes

Run from the repository root after rebuilding the browser WASM.

```sh
node experimental/caesar-mechanics/guide-gaps.mjs "$INPUT_XML" "$OUTPUT_XML"
```

Both runs use bilinear stops. The comparison requires identical directed end keys and printed values for stress and both action vectors. Its output is aggregate only. The [action filters](CAESAR_ACTION_OUTLIERS.md) select an absolute difference above 10 MPa with a simultaneous difference of at least 1 kN in force or 1 kN·m in moment. These are diagnostic filters.

The linear model previously used a connector whose local axis followed a 7.9 µm
loop closure error at a hinge. This tilted its free axis by about 27°. The solver
now ties the declared global degrees of freedom directly for links with a residual
offset and for coincident five-DOF hinges. The 1 mm distance limit, node coordinates,
grounded stop law and finite-rotation path are unchanged. The [axis tests](../crates/piping-stress/tests/global_link_axes.rs)
exercise each global hinge axis, both node orders, springs and the distance limit.

| Diagnostic after correction | Merged translations | XML gaps |
|---|---:|---:|
| Ends with stress and both actions | 2,583 | 2,583 |
| Above 10 MPa, irrespective of actions | 103 | 63 |
| Above both filters, entire model | 0 | 0 |
| Expansion ends | 1,845 | 1,845 |
| RMS expansion difference, MPa | 9.132 | 8.946 |
| Peak expansion difference, MPa | 118.940 | 133.049 |
| Difference at the original peak with XML gaps, MPa | 4.838 | 0.031 |

With XML gaps the calculated expansion stress at the previously worst end changed
from 168.788 to 22.743 MPa against 22.774 MPa in the export. In the governing
operating case the moment transmitted on the free axis fell from 1.332 kN·m to
below 3e−11 kN·m. On the original 1,807 expansion ends the RMS fell from 16.128 to 9.032 MPa
and the count above 90 MPa fell from 27 to 7. A different end now has the largest
discrepancy. Enabling XML gaps reduces the RMS but increases the remaining maximum.

The CLI reports the full expansion population in `allExpansionMpa`. Statistics
for an empty filtered group are null. The historical export (historical study)
uses infinitesimal rotations even at large angles. Agreement with it cannot
validate the finite-rotation solution.

## Historical values before the axis correction at `58d0652`

| Comparison | Merged translations | XML gaps |
|---|---:|---:|
| Ends with stress and both actions | 2,545 | 2,545 |
| Above 10 MPa, irrespective of actions | 163 | 128 |
| Above both filters, entire model | 63 | 36 |
| Original 63 still above both filters | 63 | 34 |
| Original 63 still above 10 MPa | 63 | 45 |
| Median stress difference on the original 63, MPa | 27.886 | 20.712 |
| Peak stress difference on the original 63, MPa | 147.006 | 146.014 |
| Median force difference on the original 63, kN | 0.910 | 0.879 |
| Median moment difference on the original 63, kN·m | 1.066 | 0.920 |

Two other ends cross both filters in the trial. In the operating case with imposed travel the two gaps close, as reported by the reference. The difference in the guide's resultant load falls from 3.324 to 2.719 kN. The largest stress discrepancy remains. The static replay compares the infinitesimal kinematics in this export (historical study). It cannot validate finite rotations, friction history or a design decision.
