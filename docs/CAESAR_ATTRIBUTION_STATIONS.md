# Run ends that the reference prints in pieces

25 December 2026 · Diagnostic only, engineering review required

This note extends [the stress attribution](CAESAR_STRESS_ATTRIBUTION.md). It covers the 16 S_E ends that had no reference record under their directed node pair. No limit was changed and no end was dropped from the 137.

## Result

All 16 ends belong to one model. Each is the end of a run that the reference report prints as a chain of shorter elements: a straight leg with a node the reference generated inside it, a bend leg printed through its stations, or a run that stops at a bend station. The stress and factors of the run end are printed at the outer end of the first or last element of that chain.

| Diagnostic on the 137 ends | S_L before | S_L now | S_E before | S_E now |
|---|---:|---:|---:|---:|
| Consistent with unit factors | 6 | 6 | 28 | 28 |
| Unit factors and another section | 0 | 0 | 5 | 5 |
| Another section only | 1 | 1 | 0 | 0 |
| Action difference accounts for the stress difference | 0 | 0 | 32 | 45 |
| No tested change fits | 2 | 2 | 24 | 24 |
| Reference stress cannot be reconstructed | 3 | 3 | 18 | 18 |
| No usable reference record at this directed pair | 0 | 0 | 16 | 0 |
| Unknown factor plane | 0 | 0 | 2 | 5 |

Of the 16 ends, 13 now close on the reference and show no recovery difference: the proven rule applied to the calculated actions gives the calculated stress, with a largest remainder of 0.11 MPa over all 45 such ends. Their stress difference comes from action differences below the 1 kN and 1 kN·m filters. The other 3 print unequal in-plane and out-of-plane factors at a point that is not a bend station, so the plane is not known and nothing is said.

The fixed tests now identify a candidate explanation for 85 ends and leave 52 unresolved. The 52 are 26 with no fitting change, 21 where the reference does not rebuild and 5 with an unknown plane. This work did not examine those further.

## How a piece is matched

[`locate`](../experimental/caesar-mechanics/stress-attribution.mjs) accepts a split run only when every condition holds. Any failure leaves the end as "no reference record" and counts the reason.

1. No record exists under the node pair in either direction. A direct record is used exactly as before.
2. One chain of printed elements joins the two nodes in one direction, and none in the other.
3. Both nodes lie on a single input leg that is not rigid, as its ends or its bend stations.
4. Every node inside the chain is a bend station of that leg or does not appear in the input. A node the input uses elsewhere could carry a branch or a section change, so the chain is refused.
5. When the leg has a bend, the bend geometry must be available, since it gives the axis at a station.
6. The code stress printed at the outer element end equals the reference stress of the run end within 0.005 MPa.

Conditions 2 to 5 select the record from topology alone. Condition 6 confirms it against the print. The calculated stress is not read at any step. The section candidates are unchanged: the nominal and corroded sections of the owning leg and of the legs sharing the end.

The plane test is now stated per point. Unequal factors are placed only at a bend station. Before, any end of a leg with a bend took the bend plane. No end with a direct record changed class.

## Wider check

The same matching applies to ends outside the 137, where it tests the method. Ends with both actions, over six pairs:

| Record | S_L | S_E |
|---|---:|---:|
| Under the directed pair | 1,252 | 3,146 |
| In a printed chain | 214 | 611 |
| Refused, no single input leg | 2 | 4 |

Among ends with a stress difference of 10 MPa or less, the proven rule reproduces the calculated stress within 0.5 MPa as follows.

| Ends | S_L rebuilt | S_L reproduced | S_E rebuilt | S_E reproduced |
|---|---:|---:|---:|---:|
| Direct records | 1,175 | 1,117 | 2,845 | 2,774 |
| Printed chains | 201 | 166 | 525 | 511 |

S_E behaves alike on both kinds of record, 97.5% and 97.3%. S_L reproduces less often on printed chains, 82.6% against 95.1%. The cause is not established, and no S_L target end depends on a printed chain.

## Limits

- A matching printed stress confirms the record. It does not prove that the reference actions of the comparison were taken at the same element end. The zero recovery remainder on the 13 ends supports it for those ends only.
- The chain search stops at six elements. Longer chains stay unresolved.
- The summary gains one optional field, `records`, with counts per record kind for all ends and for target ends. Existing fields and cause names are unchanged.

## Reproduce

```sh
node --test experimental/caesar-mechanics/stress-attribution.test.mjs
node experimental/caesar-mechanics/stress-attribution.mjs INPUT.xml OUTPUT.xml [INPUT.xml OUTPUT.xml ...]
```

The tests use invented data and include the refusals above as negative controls. The command prints counts and magnitudes only. Keep both exports local.
