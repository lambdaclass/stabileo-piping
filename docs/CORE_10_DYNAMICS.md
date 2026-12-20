# Core 10 | Load-dependent Ritz enrichment in the Rust engine

**The Rust experiment reproduces the published Core 9.2 force differences to three decimal places on the header. On an expansion loop the same approach can increase moment errors under a burst load.** This is an experimental diagnostic module. The production transient, its defaults, its `verified` flag, `supportModeCheck` and every approval path are unchanged. Nothing in the application calls it.

## What it does

[`dynamics::ritz`](../crates/piping-stress/src/dynamics/ritz.rs) builds three reaction bases for one operating condition from the same modal solver input that `transient::solve` uses.

- **Retained.** The production Lanczos modes. Each mode is replaced by the engine's static solution for its own inertia load `ω² M φ`, so every column has an exact stiffness image `K x`.
- **Ritz.** The retained modes followed by `blocks` Krylov blocks `K⁻¹B, (K⁻¹M)K⁻¹B, …` for the fixed load directions `B`. Each new column is mass-orthogonalized against all previous columns in two classical Gram–Schmidt passes. A Rayleigh–Ritz projection of `K` then gives decoupled coordinates. Only sparse static solves of the prepared engine factorization and sparse mass products are used. No omitted mode enters the construction.
- **Complete.** An independent dense reference with every free mode. The flexibility `K_ff⁻¹` and the restrained-row map `K_rf K_ff⁻¹` come from one static solve per free DOF. With the Cholesky factor `F = GGᵀ`, the eigenvalues of `GᵀM_ffG` are `1/ω²`. The module has its own Householder tridiagonalization and implicit QL eigensolver. Limited to 4,000 free DOFs.

Every basis feeds the same recovery as the production transient. At each interval midpoint the reaction is `K_rf Ψ q + M_rf Ψ (p − Ω² q)`, aggregated to the physical support. Time integration is either exact for piecewise linear loads (`Analytical`) or average-acceleration Newmark with `substeps` per output interval. One substep averages endpoint states as the native solver does. An even number samples the midpoint state directly.

`compare` reports the Core 9 screen for each support. It rejects missing or nonfinite vectors, empty histories and differing or non-increasing midpoint grids. It computes the largest norm of the signed vector difference at a common midpoint, normalized by that support's own reference peak. It flags differences strictly above the larger of 5% of that peak and 10⁻⁶ kN or kN·m. Force and moment are screened separately.

### Guards

The following conditions stop the calculation with a diagnostic.

- a new Krylov direction whose mass norm falls below 10⁻¹⁰ of its norm before orthogonalization (dependent load directions, or a duplicate production mode)
- lost mass orthogonality above 10⁻⁸
- a nonpositive projected stiffness (observed with 24 modes plus 128 blocks on the 456-DOF loop below)
- odd substep counts, or load slope changes off the output grid for step integration.

Each build also returns static closure, orthogonality, projection symmetry, production mode residual and, for the complete basis, agreement with the production frequencies.

`convergence_guard` needs no reference. It compares `blocks` against `blocks/2` enrichment, both analytical, and Newmark at `s` and `2s` substeps. It also raises `coarseTimeStep` below 20 substeps per shortest projected period. Any flag returns `review`. A quiet guard does not establish convergence. The experimental estimate of [Dynamics 10.1](#dynamics-101--reference-free-reaction-error-estimate) is reported beside it and replaces nothing.

## Reproduce

Run from the repository root with the locked dependencies cached.

```sh
export CARGO_BUILD_JOBS=2
cargo test --release --offline --locked -p piping-stress --lib dynamics::ritz
cargo test --release --offline --locked -p piping-stress --example core10_dynamics
cargo build --release --offline --locked -p piping-stress --example core10_dynamics
target/release/examples/core10_dynamics header 8 128 128 2400 --substeps 16 --json /tmp/core10-header.json
target/release/examples/core10_dynamics loop 8 24 64 2400 --substeps 16 --json /tmp/core10-loop.json
```

The tables below focus on the original header and loop histories. The detector study also exercises `impact`, `sweep`, `step` and a third geometry, `riser`.

Arguments are case, divisions per run, production modes, Ritz blocks and output intervals over 1.2 s. Each run prints a table and optionally writes every per-support record, with signed vectors at the worst instant, diagnostics, guards, warnings and phase timings.

The [example tests](../crates/piping-stress/examples/core10_dynamics.rs) cover the following checks using models with two divisions per run.

- complete and Ritz static closure below 10⁻⁸
- a retained-only closure deficit above 10⁻³
- production frequency agreement
- Ritz frequencies bounded from below by the complete spectrum
- a smaller force error after enrichment
- rejection of a duplicated channel
- the coarse-step guard.

One test runs `transient::solve` with the same 12 modes and loads. The retained basis with one Newmark substep reproduces every native peak force time and the six simultaneous components within 10⁻⁷ kN or kN·m.

## Header comparison with Core 9.2

This is the Core 9 header at 8 divisions with 1,698 free DOFs. It has the same N6 Z and N31 Y channels, four load families and 3.5% damping, 2,400 midpoints and analytical reference with all 1,698 modes. Production frequencies match the dense reference within 2.6 × 10⁻¹². Complete and Ritz static closure is 1.6 × 10⁻¹² and 5.6 × 10⁻¹⁰. The 128 retained modes miss 1.9% of the largest static reaction.

Each entry gives the worst force / moment difference in percent of the support's own reference peak.

| Load | 128 modes | First 384 modes | 128 + 256 Ritz | Ritz, Newmark 0.5 ms | Ritz, 16 substeps |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original | 12.544 / 2.239 | 7.631 / 0.687 | 0.062 / 0.005 | 2.044 / 0.356 | 0.062 / 0.006 |
| Slow | 8.314 / 1.725 | 2.292 / 0.310 | 0.016 / 0.001 | 0.373 / 0.044 | 0.016 / 0.001 |
| Fast | 118.804 / 65.315 | 26.424 / 6.253 | 2.291 / 0.606 | 92.752 / 30.511 | 2.131 / 0.598 |
| Burst | 95.334 / 82.116 | 33.848 / 7.881 | 2.038 / 0.621 | 116.276 / 32.091 | 2.209 / 0.632 |

All force entries and the 16-substep moments equal the [Core 9.2 tables](CORE_9_DYNAMICS.md#core-92--load-dependent-vibration-after-unloading) to the printed digits. The native path shares the beam idealization with the Python reference but no code. The Ritz rows have zero flagged supports except Newmark at 0.5 ms for the fast and burst loads, which flag all 14.

## Expansion loop with three channels

The second topology is a DN150 Schedule 40 water-filled line with a 6 m horizontal loop, a tee, a DN80 drop and two DN80 branches. It has five anchors (N1, N7, N9, N10, N11). Three load channels drive the model.

- X at the loop corner N3: a 3 kN trapezoid, 10 ms rise, held to 40 ms, zero at 50 ms
- Y at N5: a −2 kN triangle from 15 to 45 ms
- the oblique axis (1, 0, −1) at N8.

The experiment uses three load histories.

- **Original.** The first two channels.
- **Fast.** The same two channels with all times scaled by 0.1.
- **Burst.** Eight cycles of a ±1 kN triangular wave at N8 alone, starting at 50 ms with a 2 ms quarter period (125 Hz).

The production solver subdivides the spans according to the retained frequency. At 8 divisions this gives 456 free DOFs with 24 modes and 744 with 96. Each comparison uses the complete basis on its own mesh.

| Basis | Size | Original | Fast | Burst |
| --- | ---: | ---: | ---: | ---: |
| 24 modes | 24 | 19.666 / 9.811 | 114.141 / 41.271 | 101.446 / 107.353 |
| First 48 modes | 48 | 11.659 / 0.925 | 99.189 / 23.097 | 102.665 / 100.884 |
| 24 + 24 Ritz | 48 | 5.058 / 0.872 | 91.726 / 20.680 | 134.940 / 158.822 |
| First 72 modes | 72 | 2.781 / 0.393 | 85.838 / 11.747 | 56.541 / 65.858 |
| 24 + 48 Ritz | 72 | 2.296 / 0.142 | 88.829 / 15.367 | 103.912 / 291.240 |
| First 120 modes | 120 | 17.464 / 1.038 | 48.410 / 10.882 | 87.160 / 13.556 |
| 24 + 96 Ritz | 120 | 1.071 / 0.057 | 78.452 / 10.417 | 26.397 / 10.592 |
| First 216 modes | 216 | 1.125 / 0.118 | 10.237 / 1.455 | 3.909 / 4.064 |
| 24 + 192 Ritz | 216 | 0.119 / 0.006 | 4.791 / 0.606 | 3.999 / 2.387 |
| 96 modes (744 DOFs) | 96 | 3.709 / 0.433 | 53.750 / 12.771 | 26.984 / 65.101 |
| 96 + 192 Ritz (744 DOFs) | 288 | 0.055 / 0.002 | 2.108 / 0.277 | 1.622 / 0.695 |

Enrichment consistently improves the slow pulse. For the fast pulse and the burst it can be **worse than the equal-size modal basis, and worse than the retained modes alone**. With 48 Ritz vectors the burst moment error rises from 107% to 291%. A projected coordinate near the excitation frequency with the wrong participation can amplify the response. Below 192 vectors no Ritz basis clears the screen for these two loads. Equal-size modal errors also do not decrease monotonically (2.78% at 72 modes, 17.46% at 120).

## Nested basis check against the complete modal reference

For each of the 22 history and basis combinations above (header 128 + 128 blocks, loop 24 + 8, 16, 32 and 64 blocks, 48 + 32 and 96 + 64), compare the nested basis guard with whether the analytically integrated enrichment actually flags any support against the complete reference.

| | Reference flags a support | Reference flags none |
| --- | ---: | ---: |
| Guard `review` | 9 | 5 |
| Guard `withinThreshold` | 0 | 8 |

There were no missed flags, but this sample is small and does not bound the miss rate. The false alarms include the header fast and burst cases, where the half-size enrichment errs by up to 32.8% while the full enrichment errs by 2.3%. At 16 substeps the time guard always differed by less than 1%. `coarseTimeStep` still fires whenever the Ritz spectrum reaches a few kHz, so in practice the composite guard returns `review` for every header case.

## Dynamics 10.1 | Reference-free reaction error estimate

**On 1,664 support components outside its calibration set, `ritz::error_estimate` missed 4 flags and raised 116 false alarms. The nested guard missed 2 and raised 315. The composite guard missed 1 and raised 687.** It is experimental. It does not replace `convergence_guard`, does not relax any production guard and verifies nothing. The complete modal reference is used only to score it in the bench.

### What it estimates

`error_estimate(basis, next, …)` takes the enrichment with `b` blocks and the one with `b + 1`, both from the same `RitzModel`. It reports, per support and separately for force and moment, four quantities in percent of the candidate's own peak.

- **Residual.** The Galerkin displacement misses `e ≈ K⁻¹ r(t)` for the dynamic residual `r = B f − M ü − K u`. The static loads are in the space, and the image `K⁻¹ M x` of every earlier block is in it by construction. So the part outside the space is `e⊥ ≈ −Σⱼ q̈ⱼ (I − P) K⁻¹ M ψⱼ`, with `q̈ⱼ = pⱼ − ωⱼ² qⱼ`. Only the next block enters. Modal acceleration for this term is evaluated analytically even for Newmark candidates. A coordinate contributes only if it is both an inexact eigenpair and dynamically excited. Very stiff coordinates that respond quasi-statically do not contribute, unlike the old highest-frequency rule. This term neglects the inertia of `e`, damping and `M_rf ë`. It underestimates omitted modes driven near resonance (median 0.54 of the true error).
- **Next block.** The largest vector change of the reaction when one block is added, both integrated analytically. It carries the dynamic part the residual misses.
- **Time** (Newmark only). Richardson extrapolation `4/3 |h(s) − h(2s)|`.
- **Unresolved exposure** (Newmark only). The analytical dynamic reaction `K_rf ψ (q − p/ω²) + M_rf ψ (p − ω² q)` of the coordinates above 20 substeps per period. Large exposure means the Richardson estimate cannot be trusted.

A support is flagged when `1.5 · (max(residual, next block) + time)` or the exposure exceeds 5% of its peak, with the same 10⁻⁶ floor as the screen. The output also lists the five coordinates with the largest share of the residual estimate, with their frequency and out-of-space residual `ω² ‖(I − P) K⁻¹ M ψ‖_M`. That residual is a lower bound of the Ritz pair residual `‖K⁻¹(Kψ − ω²Mψ)‖_M`.

`RitzDiagnostics.residualCrossCheck` solves `K⁻¹ M ψ` directly for five coordinates and compares the projected result with the cheap residual. The displacement difference uses the mass norm of the full direct image as its denominator. The reaction difference uses the largest absolute reaction of that same image. Both denominators are taken before projection. The normalized difference was below 6 × 10⁻¹⁴ in the benchmark. The relative error in a small projected remainder can be much larger.

A variant with the full mode-acceleration correction (the in-space part as well, one more static solve per column) was tried on the calibration set and discarded. It caught 2 more components but raised 6 false alarms and added cost, so the rule with the next block was kept.

### How it was calibrated and tested

The combination (`max` of the two basis terms) and the factor 1.5 were chosen on the expansion loop with 24 production modes alone (8, 16, 32 and 64 blocks, five histories). Using the residual as the sole basis term missed 29 of 187 flagged components there. Using the next block instead missed 7. The following runs were held out during calibration.

- the loop with 48 production modes (16 and 32 blocks) and with 96 (32 and 64 blocks), each on its own mesh
- the Core 9 header with 128 modes (32, 64 and 128 blocks) and six histories, including two new ones: `impact`, a 2 ms 3 kN triangle at N31, and `sweep`, triangular half waves at N6 from 50 to 500 Hz
- a new topology, `riser`: a DN200 riser with two offsets, a DN150 arm with a 12 m DN100 drop, a DN200 header and a DN80 branch, four anchors, 366 free DOFs. Channels act at N2 (X), N4 (Y) and N5 (Z). Histories are `original`, `fast`, an 83 Hz `burst` on the arm and `impact`.

Each history is scored analytically and with Newmark at 16 substeps over 2,400 intervals. The reference flags a difference above both 5% of the reference peak and the absolute floor of 10⁻⁶ in the row units.

For analytical candidates the composite and nested guards both use only the basis comparison. For Newmark both also check step refinement, and the composite guard additionally checks the shortest period. The residual and next-block rows each use one basis term without the safety factor. On Newmark rows both still include Richardson and unresolved exposure.

| Detector | Calibration: caught / missed / false / quiet | Out-of-sample: caught / missed / false / quiet | Out-of-sample histories: missed / false of 108 |
| --- | ---: | ---: | ---: |
| Estimate (rule above) | 187 / 0 / 21 / 192 | 575 / **4** / **116** / 969 | 0 / 11 |
| Residual basis term, 5% | 158 / 29 / 0 / 213 | 416 / 163 / 14 / 1,071 | 8 / 4 |
| Next-block basis term, 5% | 180 / 7 / 5 / 208 | 544 / 35 / 41 / 1,044 | 1 / 2 |
| Nested guard (`b/2` vs `b`, plus `s` vs `2s`) | 187 / 0 / 55 / 158 | 577 / 2 / 315 / 770 | 0 / 20 |
| Composite guard (with `coarseTimeStep` for Newmark) | 187 / 0 / 100 / 113 | 578 / 1 / 687 / 398 | 0 / 35 |

For components with a true error of at least 1%, the estimate over the true error ranged from 0.17 to 10.3, with median 1.03. For the nested guard it ranged from 0.31 to 34.0, median 2.48.

The four misses are the header with 64 blocks, `burst` at N14 (true 5.07%, estimate 2.72%) and `sweep` at N1 (6.24% and 3.04%), each both analytical and Newmark. In both histories other supports are flagged, so the history still returns `review`. The nested guard missed two components in the loop with 48 modes. The composite guard missed the analytical N10 moment under `sweep` with 16 blocks. The reference error there was 10.13% and the basis comparison gave 4.07%. Other supports still flagged that history.

Most estimator false alarms are in histories that do have a flagged support. At history level there are 11, all with a true worst error between 2.0% and 4.3%, so none is far from the screen. Examples are the header `burst` with 128 blocks, where the residual is 6.9% against a true 2.0%, and the header `sweep` with 128 blocks (true 4.2%). The loop `burst` with 96 modes and 32 blocks (true 3.7%) and the riser `original` with 8 blocks (true 3.5%) appear too. Three Newmark cases are raised by the unresolved exposure or the safety factor on the Richardson term: header `fast` with 128 blocks (exposure 5.9%, true 2.1%), and riser `fast` and `impact` with 64 blocks (true 2.3% and 3.4%, exposure 3.9% and 7.3%). The estimator stays quiet on the header `original` and `slow` histories at every block count, and so do the header `fast` with 128 blocks, analytical, and the loop and riser cases that converge.

This is one sample of three topologies and 15 histories, with one calibrated factor. The estimator raised fewer false alarms but missed more individual components than the nested guard. The ratio of estimated to actual error spans nearly two orders of magnitude. A quiet estimate does not prove a small error.

### Combining the checks after inspecting the misses

The benchmark also scores `either`, which flags a support force or moment when the estimate or the nested guard flags it. We chose this combination after inspecting the original results. On the 1,664 checks outside calibration it caught all 579 reference flags. False alarms rose from 116 to 320. Both methods caught all 56 affected histories out of 108, with 11 false alarms for the estimate and 20 for the combination.

We then held the rules fixed and ran the same loop topology with six divisions, 32 retained modes and 16, 24 or 48 blocks. This separate run produced 300 checks across 30 histories. The estimate caught 148 of 152 reference flags. It missed N10 moments under `fast` with 24 blocks and `burst` with 48 blocks, each with both integration methods. The combination caught all 152, increasing false alarms from 7 to 42. The nested guard alone caught all 152 with 38 false alarms. All three methods caught all 22 affected histories. The estimate had zero false history alarms and the other two had two each.

These results apply only to the sampled runs. The combination remains in the benchmark. It changes neither the production transient nor load transfer eligibility.

### Reproduce

```sh
export CARGO_BUILD_JOBS=2
cargo build --release --offline --locked -j 2 -p piping-stress --example core10_dynamics
B=target/release/examples/core10_dynamics
$B diagnose loop 8 24 2400 --blocks 8,16,32,64 --substeps 16 --json /tmp/diag-loop-24.json
$B diagnose loop 8 48 2400 --blocks 16,32 --substeps 16 --json /tmp/diag-loop-48.json
$B diagnose loop 8 96 2400 --blocks 32,64 --substeps 16 --json /tmp/diag-loop-96.json
$B diagnose riser 8 24 2400 --blocks 8,16,32,64 --substeps 16 --json /tmp/diag-riser-24.json
$B diagnose header 8 128 2400 --blocks 32,64,128 --substeps 16 --json /tmp/diag-header-128.json
$B summarize /tmp/diag-loop-24.json /tmp/diag-loop-48.json /tmp/diag-loop-96.json /tmp/diag-riser-24.json /tmp/diag-header-128.json --json /tmp/diag-summary.json
$B diagnose loop 6 32 2400 --blocks 16,24,48 --substeps 16 --json /tmp/extra-loop.json
```

Each `diagnose` prints one line per block count, history and integration: the true worst error, the estimate and its four parts, the composite guard and the top contributing coordinate. It then prints the confusion table. The JSON holds `configs` (Ritz diagnostics and, per history, the full `truth`, `estimate` and `oldGuard` objects with signed vectors) and a flat `records` array with one entry per support component and every detector's percent and flag, ready to plot. `summarize` pools the `records` of several files. The five runs took 167 s in total at 216 MiB peak RSS, of which 107 s were the header.

The example test `residual_estimate_uses_the_next_block_and_flags_an_unresolved_burst` checks the cross-check below 10⁻⁶, near-zero residuals for the retained modes, that every support the reference flags under the loop burst is flagged, the Newmark terms, and rejection of a `next` basis from another model instance or with the wrong block count.

## Cost

Apple M4 Max, macOS 27.2.1, Rust release, single process, 2026-12-19, other jobs sharing the host. The header study above took 36.3 s wall time at 206 MiB peak RSS.

| Phase | s |
| --- | ---: |
| Production modes (128) | 3.0 |
| Retained and 384-vector Ritz bases | 3.4 |
| Complete dense reference (1,698 static solves, Cholesky, eigensolution) | 7.8 |
| 20 histories plus four guards | 21.8 |

The guard recomputes both enrichments for each history. The loop runs take 1 to 2 s each. Ritz construction costs one static solve per retained mode and per new vector, plus O(N² n) Gram–Schmidt and an O(N³) projected eigensolution for N columns and n DOFs. These measurements do not establish a runtime advantage over a larger modal extraction.

## Limits

- Reactions only. Element forces, stresses, displacements and device forces are not recovered from the enriched basis.
- Fixed load directions and linear supports. No dampers, no contact or friction, no hydraulic feedback. Loads must be piecewise linear. Step integration requires slope changes on the output grid.
- The reference shares the engine's beam idealization, mass matrix and frequency-independent modal damping. It isolates truncation and integration error. It cannot quantify model error. Samples are discrete midpoints and can miss peaks between them.
- The original study used two topologies and seven load histories. The detector study covers three topologies and 15 load histories. The block counts are not a universal rule. The second case shows that enrichment can degrade fast and resonant responses at moderate size.
- The production transient does not use this module. Before adoption, enrichment would need its own stress recovery. The Dynamics 10.1 estimate is sharper than the nested comparison on this sample but is not a bound, and its safety factor was fitted to one topology. Adoption would also need tests with moving load channels, nonuniform grids and devices. Its output does not authorize transfer of dynamic support loads.
