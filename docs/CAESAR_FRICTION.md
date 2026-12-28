# Model F paired friction study

On 23 December 2026 the [commercial comparison](COMMERCIAL_BENCHMARK.md) reproduced the same peak L2 translation error under both stop laws. Switching to a two-slope stop reduced the L9 expansion error and moved its peak to a run with a different stress intensification factor (SIF). Removing friction increased errors in both cases. These observations support checking friction and fitting assumptions separately. They establish no acceptance limit.

## Paired replay

The [diagnostic](../experimental/caesar-mechanics/friction-paired.mjs) calls the existing WebAssembly comparison four times with the same output export. The harness reconstructs L2 as W+T1+P1 without D1, L8 as W+P1 and L9 as L2−L8. This differs from the [input-only study](CAESAR_MECHANICS.md). For the frictionless trials the diagnostic zeros 130 positive ordinary restraint coefficients in memory. It preserves the yield torques stored in the same field on XML types 31–33. The reference always retains its original loads and friction settings.

Each cell shows **peak / root mean square** error over exactly the same matched records. Vector error is the norm of the signed component differences. Expansion compares run maxima.

| Stop law | Friction | L2 translation, 318 stations (mm) | L2 force, 128 stations (kN) | L9 expansion, 192 runs (MPa) |
|---|---|---:|---:|---:|
| K1 | Entered | 10.804 / 3.157 | 2.678 / 0.339 | 33.487 / 3.821 |
| K1–K2 | Entered | 10.804 / 3.133 | 1.175 / 0.188 | 21.580 / 2.818 |
| K1 | Zero | 159.052 / 62.026 | 22.923 / 2.763 | 99.056 / 25.992 |
| K1–K2 | Zero | 159.052 / 62.024 | 22.487 / 2.730 | 99.056 / 25.873 |

Direct changes at matched locations tell a different part of the story. With friction, changing the stop law moves the calculated translation by up to 2.019 mm and changes the expansion stress by up to 33.967 MPa. With two slopes, removing friction changes those quantities by up to 159.225 mm and 95.711 MPa. Sensitivity to removing friction cannot identify the source of the remaining error.

## Checks before changing the model

**L2.** At isolated +Y rests, divide the resultant horizontal support load by μ times the compressive vertical load. Require more than 1 N compression and more than 1 mm horizontal travel in both results to select a comparable moving sample. The 88 selected rests give reference ratios from 0.876 to 1.146 with median 1.000. Both Stabileo trials with friction give 1.000 throughout at this precision. At the station of maximum translation error the ratios are 0.941 and 1.000 respectively. The spread on both sides of unity merits checking individual source restraint rows, friction iterations, previous slip and load-case options before changing the [Coulomb projection](../crates/piping-stress/src/support_contact.rs). The sample filters do not determine sliding status. The aggregate data cannot justify fitting a global multiplier.

**L9.** On the worst K1 run the reference and calculated maximum SIFs are 1.561451 and 1.561288. On the worst K1–K2 run they are 1.906941 and 1.000000. The latter run coincides with the single reducer candidate in the import review. The adjacent junction triggers the [reducer wall-ratio guard](../crates/piping-stress/src/tees.rs). Flag this coincidence in comparison review, confirm the fitting and wall data, and compare signed end moments and factors by plane before assigning the stress difference to contact. Run maxima need not occur at the same end. Keep the guard and the default import choice.

## Reproduce

Use canonical double-quoted CAESAR input XML and its matching output with these case labels and Y vertical. The script expects the existing build in `web/src/wasm`. It withholds results on a refused solve, changed matches or changed reference values. It prints aggregates only.

```sh
node experimental/caesar-mechanics/friction-paired.mjs "$INPUT_XML" "$OUTPUT_XML"
node --test experimental/caesar-mechanics/friction-paired.test.mjs
```
