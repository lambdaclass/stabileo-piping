# Core 103/104 · Peaks lost to output sampling

**Dropping every other row failed to identify both support moments that grew by more than 5% when additional instants were evaluated.** It flagged 25 other series. A check on a thinned history measures the cost of discarding existing samples. It cannot establish that the original clock resolved a rapid load.

This experiment separates two questions raised by [fast-load refinement](CORE_FAST_REFINEMENT.md). The first uses only subsets of a single recorded response. The second adds output instants to the same analytical solution. Neither changes the hydraulic mesh, retained basis, damping or integration method. The loads are prescribed, with no hydraulic solve.

## Trials

The existing `core10_dynamics` example supplies three synthetic networks, `ring`, `ladder` and `fork`. Each has 12 loads, three anchors N7–N9 and two reaction norms per anchor. This gives 216 series. The models have six subdivisions per run, 3.5% damping and respectively 306, 336 and 276 free degrees of freedom. Only the complete modal reference enters the comparisons.

1. **Discard known samples.** The three `*-validation` commands return the six signed components on each anchor at 2,400 interval midpoints over 1.2 s. For stride s, try each phase p from 0 to s − 1. Retain exactly the rows with zero-based index i satisfying `i % s === p`. The time is (i + ½) × 0.5 ms. No interpolation, re-integration or change of load takes place.
2. **Evaluate more instants.** Run the same engine in study mode at 2,400 and 7,200 midpoints. At triple density, original index i coincides mathematically with fine index 3i + 1. Doubling the count would omit every original midpoint. The [analytical integrator](../crates/piping-stress/src/dynamics/ritz.rs) propagates state between prescribed load knots and evaluates the response inside each interval. Output samples do not advance the state.

For each force or moment, P is the larger grid's sampled maximum Euclidean norm, Q the subset's maximum. Report 100(P − Q)/P and count a loss when P − Q exceeds max(0.05 P, 10⁻⁶) in kN or kN·m, following [Dynamics 11](CORE_11_DYNAMICS.md). No component maxima are combined across instants.

The script checks the complete modal diagnostics on both study grids. At 2,400 it also checks every reconstructed peak against the study reference and checks a signed reference vector per series at the reported time of largest candidate error. The numerical allowance of 10⁻¹² relative covers rounding of norms and mathematically coincident clocks. The loss comparison keeps the original strict rule. The study report supplies the finer reference peak magnitude only. Its error time is unsuitable for dating that peak.

## What disappeared when rows were discarded

A phase check covers one series and one starting offset. Affected series count once when any offset exceeds the threshold. Offsets are correlated.

| Stride | Retained spacing | Losses / phase checks | Affected / 216 | Worst loss | Model, load, support and quantity |
| ---: | ---: | ---: | ---: | ---: | --- |
| 2 | 1 ms | 25 / 432 | 25 | 22.29% | ladder h09 N8 force |
| 3 | 1.5 ms | 73 / 648 | 52 | 26.55% | ring r09 N9 force |
| 4 | 2 ms | 162 / 864 | 83 | 60.66% | fork h09 N9 moment |
| 8 | 4 ms | 550 / 1,728 | 114 | 71.91% | ladder h09 N7 moment |

For ladder h09 N8, phase 1 of stride 2 loses the 0.552657 kN force at 19.25 ms. Its largest remaining force is 0.429482 kN at 19.75 ms. For fork h09 N9, phase 3 of stride 4 shifts the largest moment from 0.236928 kN·m at 38.75 ms to 0.093219 kN·m at 59.75 ms.

The [ladder and fork loads](../crates/piping-stress/examples/core10_dynamics/holdout.rs) include a frequency control. Each train has 12 triangular cycles on three channels, with successive quarter-cycle delays. Frequencies, delays and total train duration vary together. At stride 2 there are 24 phase checks per train across these two networks.

| Train | Frequency | Original samples per cycle | Losses / 24 | Worst thinning loss | Worst 2,400 deficit against 7,200 |
| --- | ---: | ---: | ---: | ---: | ---: |
| h07 | 12.5 Hz | 160 | 0 | 0.145% | 0.277% |
| h08 | 100 Hz | 20 | 2 | 6.06% | 0.994% |
| h09 | 250 Hz | 8 | 7 | 22.29% | 6.63% |

## What the original clock missed

Two of 216 reference peaks exceeded the threshold when the extra midpoints were evaluated. Both are moments in fork h09.

| Anchor | 2,400 peak (kN·m) | 7,200 peak (kN·m) | Deficit | Worst stride 2 loss |
| --- | ---: | ---: | ---: | ---: |
| N7 | 0.241886 | 0.259069 | 6.63% | 3.86% |
| N8 | 0.064589 | 0.069080 | 6.50% | 2.35% |

Using thinning as a predictor of these two deficits gives zero matches at stride 2, one at stride 3 and both at strides 4 and 8. The same checks identify 25, 51, 81 and 112 additional series respectively. These additional losses are real for the thinned samples. They do not imply a corresponding loss on the original clock.

An independent analytical control illustrates why. For a scalar force 1 + 0.5 cos(2πt/Δ) kN, every midpoint of intervals of width Δ gives 0.5 kN, as does any subset. Triple density samples 1.25 kN. The exact maximum is 1.5 kN. This identity is a separate test of the sampling logic and contributes no solver data to the tables.

## Keeping sampled peaks in a preview

For each block of eight original rows per support, retain the first row attaining maximum force norm and the first attaining maximum moment norm. Keep the original six components together, merge duplicate indices and preserve time order. This retained **all 216 sampled peaks** in 320–496 rows per 2,400-row history, 44,434 rows total across 108 histories. A uniform stride of four keeps 600 rows per history and loses more than 5% in at least one phase for 83 series.

The block selection preserves the two sampled norm peaks by construction. It can omit signed component extremes and changes the spacing. Keep the full [support history](CORE_SUPPORT_HISTORY.md) for exports and downstream calculations. A [hydraulic grid comparison](CORE_SURGE_GRID.md) can also change the pressure wave and the mesh, so its differences cannot be attributed solely to sampling. This experiment changes no product behavior.

## Reproduction and limits

From the repository root, using Node 20 or later and the existing release example, run

```sh
node experimental/fast-refinement/peak-sampling.mjs
node experimental/fast-refinement/peak-sampling.mjs --json > /tmp/peak-sampling.json
node --test experimental/fast-refinement/peak-sampling.test.mjs
```

The CLI prints a JSON summary. `--json` adds every phase, sampled peak row, reference comparison and solver warning. Supply `--bin PATH` or set `CORE10_DYNAMICS_BIN` to select another binary. The default is `target/release/examples/core10_dynamics`, SHA-256 `52770c484094319c00ecedb38d025ef53ce0ebe6ffb06bf96df7d73dbaad2e16` in this trial. The real fork test skips if the binary is absent.

For each case the script runs `<case>-validation PATH` and `<case> 6 24 8 <steps> --substeps 4 --json PATH` at both study counts. The 24-mode, eight-block and Newmark candidates are incidental outputs of the study command. The script reads the complete reference's `peak` from the analytical row. Two runs reproduced the same per-series results.

The denser sampling still gives no continuous-time bound. The complete modal basis belongs to one beam discretization. The solver warns about omitted bending rotary inertia, possible modal non-orthogonality and modal participation. These synthetic examples establish neither physical accuracy nor an acceptable sampling rate for another system.
