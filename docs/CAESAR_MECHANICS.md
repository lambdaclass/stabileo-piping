# Stop law, imposed movement and friction in models E and F

Updated 2026-12-23. Diagnostic only. It gives no sign-off and changes no solver, tolerance or code check.

This study asks which mechanism drives the response of the commercial models E and F in the [CAESAR comparison](CAESAR_COMPARISON.md). It solves the input alone. The reference output is never opened, so these numbers are changes between our own solves and not errors against CAESAR II.

## Method

[`diagnose.mjs`](../experimental/caesar-mechanics/diagnose.mjs) solves each condition with every combination of three factors:

- **Stop law:** initial stiffness (K1) or the static two-slope law (K1-K2).
- **Movement:** as entered or held at zero. Prescribed axes stay restrained.
- **Friction:** as entered or multiplied by zero.

It reports the largest vector change at any station when one factor changes. For conditions with movement it also solves 1, 5, 10, 25 and 50% of that movement. These are independent solves from zero, not a load history. The output holds counts, maxima and refusal categories, without node numbers, names or paths.

```sh
node experimental/caesar-mechanics/diagnose.mjs <input.xml> [condition number]
node --test experimental/caesar-mechanics/
```

It uses the engine already built in `web/src/wasm`. The runs below used the default import, without the load reconstruction of the paired harness.

## Original input study on 23 December 2026

Only the first condition of each model has a nonzero movement, about 2.2 m. In the other two, the movement factor changes nothing.

| First condition | E | F |
|---|---:|---:|
| Movement held, K1: largest stop load / yield load | 0.77 | 3.58 |
| Movement held: change from K1 to K1-K2 | 0 | 1.96 mm, 0.140° |
| Movement held, K1-K2: change from removing friction | 95.3 mm, 0.971° | 156.7 mm, 0.978° |
| Movement applied, K1: largest stop load / yield load | 80.6 | 12.95 |
| Movement applied, frictionless: change from K1 to K1-K2 | 2,228 mm, 78.3° | 2,155 mm, 41.9° |
| Largest rotation, K1 and then K1-K2, frictionless | 90.6°, 80.3° | 8.87°, 42.4° |
| Largest rotation between the ends of one edge, K1 and then K1-K2, frictionless | 80.8°, 4.1° | 3.43°, 0.87° |
| K1-K2 with movement and friction | Refused, contact not settled | Refused, contact not settled |

**E.** The movement starts the divergence. Without it no stop reaches yield and both laws give the same result. With it, K1 carries up to 81 times the yield load and bends the pipe. K1-K2 releases the stops, and the pipe swings almost rigidly.

**F.** One stop yields even without movement, but the stop law then changes little. The reference L2 of F excludes the movement, so the 2 m changes above cannot explain its L2 difference. For that case use the held rows, where friction has a much larger effect than the stop law.

**Friction in the original run.** With K1-K2 the first run failed from 5% movement in E and at 50% in F. All frictionless solves converged. The original K1 solves with movement and friction reported incomplete convergence. See the updated E results below.

## Large-rotation limit

A linear solve moves the end of a rigid link along the tangent. A computed rotation θ stretches the link by √(1 + θ²) − 1.

| θ | 2° | 5° | 8.13° | 10° | 20° | 45° | 80° |
|---|---:|---:|---:|---:|---:|---:|---:|
| False stretch | 0.06% | 0.38% | 1.00% | 1.51% | 5.92% | 27.2% | 71.7% |

The 1% row is a reading aid, not an acceptance limit. The frictionless K1-K2 solves compare with it as follows:

| Share of the movement | 5% | 10% | 25% | 50% | 100% |
|---|---:|---:|---:|---:|---:|
| E: rotation, chord difference | 3.8°, 0.22% | 7.4°, 0.83% | 19.1°, 5.3% | 39.5°, 21.3% | 80.3°, 71.9% |
| F: rotation, chord difference | 2.3°, 0.08% | 4.4°, 0.29% | 10.7°, 1.7% | 21.3°, 6.6% | 42.4°, 24.2% |

Both models pass 1% between 10 and 25% of the movement. The two-slope law corrects the stop loads but not this geometry. At full movement neither law gives a usable position, load or stress.

The [mechanical rotation review](ROTATION_REVIEW.md) now accepts imposed translations and grounded bilinear stops, including a single-axis hinge. Contact gaps, node links, pressure and thermal strain remain outside its scope. It cannot yet represent E or F in full.

## Controls

The tests use synthetic cantilevers with independent answers:

- Torque on a stop, against T/K1 and the second slope.
- Lateral movement on a yielded stop, against compatibility and equilibrium. The pipe flexibility comes from the K1 solve.
- Movement held at zero, which leaves the stop below yield and the input unchanged.
- A small lateral load on a rest, which sticks with friction and slides without it.
- Pure bending with large rotation, against the exact circular arc.
- Prescribed lateral translation against a grounded two-slope hinge.

## Follow-up on 24 December 2026

The [contact correction](CONTACT_REFINEMENT.md) recovers E at all five movement fractions tested. With friction and the bilinear law, the first condition at full movement reaches 3,046 mm translation and 80.31° linear rotation. Seven of ten stops reach yield. The contact check passes, while the large motion still rules out using this result for acceptance.

Try [the moving hinge](examples/moving-hinge.json) in **Issues → Structural review → Large rotations**. A 500 mm transverse movement on a 2 m arm produces about 63.5 mm of axial retreat. The linear model misses that retreat. The remaining work is to combine finite rotation with links, contact and operating loads, then repeat the comparison. See [signed end actions](CAESAR_END_ACTIONS.md) for F.
