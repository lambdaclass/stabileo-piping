# Contact refusal at gap 33 in model E

Historical diagnosis from 23 December 2026. The [displacement correction](CONTACT_REFINEMENT.md) now resolves the refusal at all five tested movement levels without changing the acceptance limits. The following evidence describes the original failure.

**In every failed solve we replayed, the contact iteration converges and the final check then refuses the result.** The friction residual is between 1 and 11 millionths of a kN. Changing the pipe wall by one part per billion or less changes which gaps fail, and sometimes removes the failure. This points to amplified rounding between two solves of the same contact state, not to a missing equilibrium.

This follows the first next step in the [mechanics study](CAESAR_MECHANICS.md). Only the input of E was read, and only its first condition, which has the 2.2 m movement.

## Method

[`contact-trace.mjs`](../experimental/caesar-mechanics/contact-trace.mjs) repeats the engine's two-slope stop iteration one contact solve at a time. The engine's own refusal gives only gap numbers. The replay gives the residual, the pass where contact first fails and the state of each failing face. It also varies friction and stiffness and runs `reviewLoadPath`.

```sh
node experimental/caesar-mechanics/contact-trace.mjs <input.xml> [condition number] [movement factor]
node --test experimental/caesar-mechanics/
```

At 1, 2 and 2.6% of the movement, where the engine converges, the replay gives identical displacements. The output holds internal gap numbers but no node numbers, positions, names or paths.

## First failure

| Share of the movement | Pass | Stop axes released | Gaps | Friction residual (kN) |
|---:|---:|---:|---|---:|
| 2.6% | None | 4 at the solution | None | Passes |
| 3% | 2 | 5 | 42 | 1.74 × 10⁻⁶ |
| 5% | 2 | 5 | 6, 41, 42 | 3.35 × 10⁻⁶ |
| 12.5% | 2 | 7 | 1, 6, 41, 42 | 9.25 × 10⁻⁶ |
| 100% | 1 | 0 | 33 | 2.78 × 10⁻⁶ |

A single two-slope solve starts to fail between 2.6 and 2.8%. At full movement gap 33 fails before any stop is released, so the two-slope law does not cause that refusal. The base and two-slope trials fail there for the same reason.

All these gaps are vertical bearings with friction in two directions, sliding at the friction limit. The normal residual is zero in every case.

| Gap 33 at full movement | |
|---|---:|
| Normal force | 1.187 kN |
| Friction force | 0.356 kN |
| Movement of its pipe node | 57.5 mm |
| Allowed residual, 10⁻⁶ of the normal force | 1.19 × 10⁻⁶ kN |
| Residual / allowed | 2.34 |

These values come from a refused solve. They locate the failure and are not support loads.

## Why this looks like rounding

The failed contact solve was repeated with very small changes.

| Relative change | 3% | 5% | 12.5% | 100% |
|---|---|---|---|---|
| None | 42 | 6, 41, 42 | 1, 6, 41, 42 | 33 |
| Wall −10⁻⁹ | Passes | 6, 42 | 1, 6, 41, 42 | 33 |
| Wall −10⁻¹⁰ | Passes | Passes | 1, 6 | 32 |
| Wall +10⁻¹⁰ | Passes | Passes | 1 | 33 |
| Wall +10⁻⁹ | Passes | 6 | 1, 6 | Passes |
| Movement ±10⁻⁹ or ±10⁻¹⁰ | Same | Same | Same | Same |

With the wall changes, the residual at full movement ranges from below the limit to 7.23 × 10⁻⁶ kN. No physical response is that sensitive to the wall. Changing the movement leaves the stiffness matrix and its factorization error alone, which fits the unchanged last row.

A pass in this table is evidence about the refusal. **It is not a way to obtain a result for E.**

From the [contact solver](../crates/piping-stress/src/support_contact.rs), the iteration works on a condensed flexibility matrix. The final check uses a separate full solve in which the sliding force is fixed at μN from the iteration. If the two solves give slightly different normal forces, the friction no longer matches. The support stiffness turns a tiny displacement difference into force. We infer this mechanism from the code and the table. The two displacement vectors are not exposed, so their difference was not measured.

## Friction and load path

| Friction factor | 3% | 5% | 100% |
|---|---|---|---|
| 0.5 | Passes | Passes | 33 |
| 0.9 | Passes | 6, 41, 42 | 33 |
| 1.0 | 42 | 6, 41, 42 | 33 |
| 1.1 | 42 | 6, 41, 42 | 33 |

Half the friction lowers the residual at full movement to 1.22 × 10⁻⁶ kN, which still fails. At one tenth, the solve with initial stop stiffness passes. The two-slope solve then fails at gaps 1, 6, 41 and 42.

| `reviewLoadPath`, steps per leg | 3% | 5% | 100% |
|---|---|---|---|
| 1 | Fails at the end | Fails at the end | Fails at the end, gap 33 |
| 8 | Completes | Fails at factor 0.75 | Fails at the first loaded step, 0.125 |
| 32 | Completes | Fails at factor 0.78 | Fails at the first loaded step, 0.031 |

Finer steps help at 3% and do not help at full movement. The previous refusal suggested finer steps and gave no residual. Bilinear reviews now include the engine diagnostics for iteration and final contact checks, including peak normal and friction residuals when available. This does not change the acceptance limits.

## Recommended solver changes

1. **Correct the condensed solve with the full one.** When the iteration has converged and only the final check fails, take the difference between the full and condensed displacements. Multiply it by the condensed matrix of that state with the sliding loads fixed, and add it to `u0`. Then run Newton again from the current point and repeat the full solve. Allow two or three corrections with loads, slip origins and held states unchanged. Accept only through the existing check.
2. **Refine the full linear solve.** Compute the force residual in higher precision and correct the displacements before the check. This matters if the full solve also carries part of the error.
3. **Report the kind of failure.** Return whether the iteration converged, plus the residual, limit and state of each failing gap. Include them in the bilinear and load path errors. Suggest finer steps only when the iteration itself fails.
4. **Keep the 10⁻⁶ limit.** A looser limit would hide this error and would not correct it.

Start with 3, because it gives a direct measurement of the displacement difference. Then test 1 on E at 3, 5, 12.5 and 100%. The result should pass with every wall change in the table, and the forces of those runs should agree closely.

## Limits

- **The refusal has no synthetic reproduction yet.** Straight runs with up to 300 elements, short pieces, node links and movements up to 20 m all converged. The solver change needs a native regression that captures this failure.
- The tests cover the diagnostic: agreement with the engine for elastic and rigid stops in both directions, message parsing, face data, unchanged inputs and clean refusals.
- The replay stops if the stop states repeat. The engine then tries further combinations.
- The engine reports one residual for the whole model. With several failing gaps it cannot be assigned to one of them.
- Solves of E that pass can still warn that the search for other equilibria was cut short. Passing would not prove a unique friction state.
- Fixing this refusal does not make full movement usable. The [large-rotation limit](CAESAR_MECHANICS.md#large-rotation-limit) still applies.
