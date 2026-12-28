# Displacement correction of the final contact check

Updated 2026-12-24. Implements the first recommendation of the [contact replay](CAESAR_CONTACT.md). The acceptance limits did not change.

**Model E's first condition now passes the unchanged contact check at every movement tried, from 3 to 100%.** This removes a rounding refusal. It does not validate the results at full movement: the [large-rotation limit](CAESAR_MECHANICS.md#large-rotation-limit) still applies.

## What it does

The contact iteration works on a condensed flexibility matrix. The final check uses a separate full solve. In E the two sets of equations differ by about 10⁻¹⁰ to 10⁻⁹ m. A soft direction of the line amplifies that to as much as 1.6 µm of motion, and stiff supports turn the remaining normal difference into a friction error.

When the iteration has converged and only the final check fails, the solver:

1. takes `e`, the full displacement minus the condensed one;
2. computes the shift of the condensed equations that explains it, `δu0 = e − C·Σ(K − T)·e`, where `K` are the reference springs and `T` the springs of the full solve (its sliding loads are fixed, so they cancel);
3. adds the shift to `u0`, runs Newton again from the current point and repeats the full solve and its check.

At most three corrections are tried. Loads, support movements, slip origins and held states stay fixed. If a corrected state passes, its iterate, contact state, forces, friction history and certificate are used together, and the search for other equilibria uses the corrected equations. Otherwise the original refusal and its residual are returned. A corrected result carries a diagnostic.

Two guards can only refuse a correction. The shift must stay within the solve tolerance. The motion must stay within 10⁻⁵ of the largest translation, or within the solve tolerance if that is larger. In E the largest ratio seen was about 8 × 10⁻⁷.

If another equilibrium candidate fails its own final check after a corrected solve, the result says that the search was incomplete, since the same rounding could be the cause.

## Results on E

Native release build, first condition, two-slope stop iteration of `contact-trace.mjs`. "Before" uses the same source with the previous contact solver and reproduces the residuals of the earlier study.

| Share of the movement | Before: gaps | Before: friction residual (kN) | Now |
|---:|---|---:|---|
| 3% | 42 | 1.74 × 10⁻⁶ | Settles in 3 passes |
| 5% | 6, 41, 42 | 3.35 × 10⁻⁶ | Settles in 3 passes |
| 12.5% | 1, 6, 41, 42 | 9.25 × 10⁻⁶ | Settles in 3 passes |
| 50% | Not run | Not run | Settles in 3 passes |
| 100% | 33 | 2.78 × 10⁻⁶ | Settles in 3 passes |

One correction was enough every time. `reviewLoadPath` with 1 and 8 steps per leg completes at all five movements. It was not repeated with 32 steps.

All the wall and movement changes of ±10⁻⁹ and ±10⁻¹⁰ in the earlier study now pass. The table compares the settled state with the four wall changes.

| Share of the movement | Largest change in a support force component (kN) | Largest change in a displacement component (m) |
|---:|---:|---:|
| 3% | 1.6 × 10⁻⁵ | 8.4 × 10⁻⁸ |
| 5% | 2.7 × 10⁻⁵ | 1.5 × 10⁻⁷ |
| 12.5% | 6.9 × 10⁻⁵ | 4.9 × 10⁻⁷ |
| 50% | 2.8 × 10⁻⁴ | 2.1 × 10⁻⁶ |
| 100% | 5.6 × 10⁻⁴ | 4.1 × 10⁻⁶ |

The largest force component is 12 to 14 kN. The 3% row needed no correction, so this sensitivity belongs to the model and the linear solve. **Passing the 10⁻⁶ contact check does not mean that E's support forces are accurate to 10⁻⁶.**

## Tests

```sh
cargo test --release -p piping-stress --lib support_contact
```

- The shift formula against a hand calculation.
- A 3 × 10⁻¹¹ m error added to the condensed equations of three sliding cases. The correction must run and recover the reactions, contact state and slip history of the clean solve.
- Larger errors, one above the solve tolerance and one amplified past the motion guard. Both must still be refused.

## Limits

- **The refusal still has no natural synthetic reproduction.** Lines with stiff pieces, up to 32 rests and movements up to 5 m either passed without a correction or were refused by the conditioning check. The tests inject the error through a hook that exists only in test builds. E itself is not in the test suite.
- The correction makes the condensed equations agree with the full solve. It does not reduce the error of the full solve. Refinement with a higher-precision force residual remains open.
- E still warns that the search for other equilibria was cut short. Passing does not prove a unique friction state.
- The correction does not act when the iteration itself fails to converge.
- The rebuilt optimized WebAssembly module also settled at 3%, 5%, 12.5%, 50% and 100% in `contact-trace.mjs`. The [paired comparison](COMMERCIAL_BENCHMARK.md) still flags large rotation.
