# Several support equilibria for the same loads

With friction, one set of loads can have more than one valid support state. A riser can rest hard against a guide or stand clear of it, with every force balanced in both. The model does not say which one occurs.

After every friction solve, the [contact solver](../crates/piping-stress/src/support_contact.rs) now looks for a second equilibrium. If it finds one, it withholds acceptance and reports both support forces. **Finding none does not prove that the solution is unique.**

## What the user sees

Open the [riser example](examples/guide-friction-ambiguity.json) in the workbench. In **Issues → Structural review**, select **Pressure cycle**, LOW to HIGH, eight steps per leg and one round trip. Run the cycle. At step 0, N4 can carry load or stand clear. The panel shows both force vectors and withholds the history and export controls.

The CLI reports the same diagnostic.

> Pressure step 0 at 100000 Pa: More than one support equilibrium satisfies these loads and friction history. At N4 the support force on the pipe can be (0.8066, 0.0000, 0.4033) or (0.0000, 0.0000, 0.0000) kN (X, Y, Z). The model does not determine which one occurs, so neither can be used for design. Review friction, clearances and the loading sequence at the supports.

| Command | When a second equilibrium is found |
|---|---|
| Pressure cycle, load path, bilinear review | Error with the message above. No results. |
| Design check | `converged` and `passed` are false. The message is in the warnings. |
| Support load sheet | `converged` is false. The message is in the warnings. |
| Occasional loads | The existing fallback for an unusable contact solve applies, and the case is not verified. |

There may be more than two equilibria. The message quotes the first pair found, at the node where the forces differ most.

## Why retries were the wrong trigger

Seeds 283 and 593 of the [random layouts](SUPPORT_CONTACT_VALIDATION.md#random-layouts) returned results with a general warning. That warning came from a different solve in the history, which had needed a friction retry. **The ambiguous step itself converged directly in both cases.** In layouts with higher friction, 22 ambiguous histories were returned without even that warning.

The search therefore runs after every accepted solve that includes friction, not only after a retry.

## How a second equilibrium is found

The search solves exactly the same problem again: same loads, support movements, friction origins and held states. Only the starting point changes.

1. Newton starts from the motion on reference springs, the previous equilibrium (or the installed position), the frictionless equilibrium and all supports open.
2. It then starts from each contact in turn moved to another state: open, stuck, or sliding either way along each friction axis. This is done from the accepted state and from all supports open.
3. A candidate must converge to the original tolerance, then pass the same full linear solve and the same contact and friction check as the accepted solution.
4. Its force at some support must differ by more than 10⁻⁵ of the larger of 1 kN and that force. The difference must also exceed 1,000 times the estimated numerical error of both solutions.

Sticking and sliding exactly at the friction limit give the same force, so they count as one solution. If the tangent is singular at either solution, the error estimate is infinite and nothing is claimed.

The search changes neither the accepted solution nor the friction origins passed to the next step. Contacts held open or closed stay held. Bilinear stops must agree with the second equilibrium in their present state.

## Recovering a unique solution

A contact solve can also stall before reaching any ambiguity. After the previous-motion and friction retries fail, a history step now tries different initial contact tangents at the same load. The new starts have a separate work budget. They preserve prescribed contacts, support movements and slider origins. The full linear replay, force checks and search for competing equilibria still run.

On unloading, the condensed solution can predict sliding while the full displacement falls just inside the sticking region. If the full friction check fails at that face, the solver tries a sticking tangent once. It keeps this replay only if all contacts pass the original checks. Otherwise it returns the original refusal.

Open the [recovered riser](examples/guide-friction-retry.json) with the same cycle settings as above. The chart and JSON contain 17 steps. At step zero N4 sticks with 4.879948 kN normal force and 1.712108 kN of friction along Z.

## Evidence

The [planar enumeration](../experimental/support-validation/reference.py) tests every contact pattern at each step. The [comparison](../experimental/support-validation/holdout.py) checks the first ambiguous step and both reported force vectors against distinct enumerated solutions. It rejects a history returned with a warning as well as a refusal before the first ambiguous step.

The standard set draws guide friction from 0.2 through 0.5 in increments of 0.1. The high-friction set draws from 0.5 through 1.0 in the same increments. The changed choices also affect the random sequence. A seed in one set may produce different geometry or loading in the other.

| Result | Standard, seeds 0–2,999 | High friction, seeds 0–2,499 |
|---|---:|---:|
| Pressure histories matching one solution | 1,459 | 1,122 |
| Moving-guide histories matching one solution | 1,534 | 1,302 |
| Pressure histories withheld at the first ambiguous step | 7 | 74 |
| Moving-guide histories withheld at the first ambiguous step | 0 | 2 |
| Other refusals, mismatches or accepted ambiguous steps | 0 | 0 |
| Largest force difference, pressure cycles (kN) | 1.92 × 10⁻⁹ | 1.74 × 10⁻⁹ |
| Largest travel difference across both history types (m) | 5.16 × 10⁻¹² | 1.54 × 10⁻¹¹ |

Moving-guide histories report normal travel and state. They do not report the full friction vector for each step. For a withheld history the check covers the diagnostic at the first ambiguous step. No subsequent steps are predicted.

In seeds 0–1,199 of the standard set, all 1,195 unique histories match. All five ambiguous histories are withheld at the first ambiguous step, including seeds 827 and 841, which previously stopped earlier. In the larger standard set, seed 1470 is the recovered riser and seed 1643 reaches the ambiguous step after a restart. The high-friction regressions include seeds 1109 and 1311 at the sticking boundary on unloading.

The [Rust tests](../crates/piping-stress/tests/contact_ambiguity.rs) cover the recovery and unloading cases, seeds 283 and 593, those two layouts with less friction, the design check, the load sheet and a bilinear stop. A unit test compares a tilted contact with hand enumeration over 240 combinations of load, friction and slip origin. The solver found the second equilibrium in all 52 ambiguous combinations and accepted 170 unique ones. It refused the other 18 without converging.

## Limits

- The starts are a finite list. An equilibrium that none of them reaches goes unreported.
- The comparison covers small planar layouts with three supports and nine contact faces. Larger models have not been compared with an enumeration.
- The search has a work limit, which grows tight as contacts increase. A result warns when the search was cut short. A test line with 30 friction rests already reached it.
- The search adds time. Design checks of lines with 10 to 200 friction rests took 0.1 to 0.35 s longer on a laptop.
- Ambiguity is tested at each load step against the history already accepted. If a solve falls back to internal load increments, only the last increment is tested.
- With bilinear stops, a second contact state that disagrees with the current stop state produces a warning. Other stop states are not searched for it.
- The separate rack friction and 3D wall contact solvers do not have this check.
- A finite retry budget can still stop a solve with a unique solution. A refusal does not establish ambiguity.

An ambiguous result is a property of the idealized model with Coulomb friction. It does not predict that the pipe will jump between states.

## Reproduce

```sh
cargo test --offline --locked -j 2 -p piping-stress --test contact_ambiguity
cargo test --offline --locked -j 2 -p piping-stress --lib support_contact
cargo build --offline --locked -j 2 -p piping-api --bin piping-cli
python3 -B experimental/support-validation/holdout.py --count 3000 --jobs 4
python3 -B experimental/support-validation/holdout.py --high-friction --count 2500 --jobs 4
```

Use `--show 1470` to generate the recovered riser request. Set `PIPING_CLI` to an absolute executable path to check a different build.

Rebuild WebAssembly from these sources before running the [browser regression](../web/tests/contact-ambiguity-ui.test.mjs).

```sh
cd web
npm run build:wasm
npm run build
node --test tests/contact-ambiguity-ui.test.mjs
```
