# Core 9 | Modal sensitivity on a twelve-branch header

At the left anchor N1, increasing the basis from 48 to 96 modes changed the force and moment peaks by just **2.27% and 2.34%** of the respective 96-mode peaks. At **88.5 ms** the two solutions disagreed by **23.22% and 12.78%** of those same peaks. The signed vertical reaction at that instant went from −0.148 to −0.348 kN. A comparison of peak magnitudes alone misses both warnings at N1.

All ten configurations returned `supportModeCheck = review`. At 96 modes and 1 ms the stress diagnostics returned `verified = true`, but the maximum stress ratio was **1.138**. Even the initial sustained state exceeded the allowable (ratio 1.121). This is a deliberately demanding numerical example. The support loads still require review and the line is overloaded.

## Reproduce

From the repository root with the locked dependencies cached, Python 3.9+ and Darwin or GNU `/usr/bin/time` installed, run

```sh
export CARGO_BUILD_JOBS=2
cargo test --release --offline --locked -p piping-stress --example core9_dynamics
cargo build --release --offline --locked -p piping-stress --example core9_dynamics
python3 crates/piping-stress/examples/core9_dynamics/sweep.py \
  target/release/examples/core9_dynamics --repeats 3 --raw /tmp/core9.jsonl
```

For one run, `target/release/examples/core9_dynamics 8 96 1200` writes the complete history as JSON. Arguments are divisions per straight run, retained modes and time intervals. The [sweep](../crates/piping-stress/examples/core9_dynamics/sweep.py) reports the first history and warns if repeated histories differ. The optional JSON lines file includes all histories, solver warnings, timings and peak memory. The [example tests](../crates/piping-stress/examples/core9_dynamics.rs) check physical identities after subdivision, compare the reduced 12-mode result against a separate 12-mode extraction and exercise the coarse-step guard.

## Model and sampling

- Water-filled Schedule 40 A106 Gr B steel at 21 °C and zero gauge pressure. A 65 m DN200 header along X has 13 equal bays. Each interior station feeds a DN100 horizontal run along alternating ±Y followed by a vertical drop. The twelve horizontal lengths range from 3.52 to 4.84 m and the drops from 3 to 4 m. Both ends of the header and all branch tips are anchored. The other nodes are free. Junctions and corners are rigid, without tee flexibility or curved elbows.
- The [mechanical time integrator](../crates/piping-stress/src/dynamics/transient.rs) uses 3.5% modal damping and two prescribed loads. A global Z force at N6 ramps from zero to +2 kN at 20 ms, to −2 kN at 80 ms and to zero at 120 ms. The global Y load at N31 follows the same profile multiplied by −0.6 with a 30 ms delay. Each grid samples every slope change. The 1.2 s record covers just over two fundamental periods (1.806 Hz).
- The 37 physical runs keep their original order, first the 13 header bays, then the horizontal and vertical run of each branch. Subdivision preserves anchor IDs. For `d` equal divisions per run, edge `e` belongs to run `1 + floor((e − 1) / d)`. Edge counts describe solver **input**. The production modal solver may further subdivide straight spans based on the highest frequency requested.
- Force and moment are separate maximum Euclidean norms of incremental reactions, sampled at interval midpoints and excluding sustained loads. Stress is the maximum combined sustained plus occasional stress over the run's edges at time grid points, with a common allowable of 183.54 MPa. Never combine independently peaked force and moment components as one load vector.

## Modal refinement

At 296 input edges and a 1 ms step, each entry gives the peak, physical station or run and time in ms. The governing anchor and run can change.

| Modes | Highest Hz | Force kN / node / ms | Moment kN·m / node / ms | Stress MPa / run / ms |
| ---: | ---: | ---: | ---: | ---: |
| 12 | 4.6994 | 0.274407 / N22 / 231.5 | 0.961906 / N1 / 356.5 | 208.432878 / 30 / 245 |
| 24 | 7.7212 | 0.489860 / N1 / 219.5 | 1.456380 / N1 / 218.5 | 208.475254 / 30 / 233 |
| 48 | 21.8261 | 0.851203 / N1 / 151.5 | 2.093555 / N1 / 206.5 | 208.822061 / 28 / 584 |
| 96 | 46.3002 | 0.894351 / N14 / 212.5 | 2.050883 / N14 / 211.5 | 208.843467 / 28 / 584 |

The production [same-time comparison](CORE_5_REACTION_HISTORY.md) reintegrates the smaller basis on the full solve's mesh and reports the norm of the **vector difference** at each common midpoint. The worst deltas for 48 versus 96 modes were 0.202247 kN and 0.261439 kN·m at N1. Force differences crossed the review threshold at all 14 anchors, moment differences at 12. Even at 96 modes the solver reported only 83.2% cumulative mass participation in X and 80.0% in Z against its 90% target.

## Changes at fixed physical locations

For each pair of separate solves, take the absolute change of each location's peak magnitude, then select the largest change for each quantity. Each column can govern at a different site. The script also lists the site and signed shift in peak time. The mesh series holds 48 modes and 1 ms fixed. The time series holds 296 edges and 96 modes fixed.

| Change | Δ force kN | Δ moment kN·m | Δ stress MPa |
| --- | ---: | ---: | ---: |
| Modes 12 → 24 | 0.228876 | 0.494474 | 2.005520 |
| Modes 24 → 48 | 0.401274 | 0.697219 | 2.523632 |
| Modes 48 → 96 | 0.055589 | 0.060811 | 0.873343 |
| Divisions 4 → 8 | 0.000277 | 0.000580 | 0.079557 |
| Divisions 8 → 16 | 0.000017 | 0.000036 | 0.060570 |
| Divisions 16 → 32 | 0.000001 | 0.000002 | 0.004774 |
| Step 2 → 1 ms | 0.002956 | 0.006632 | 0.044181 |
| Step 1 → 0.5 ms | 0.000809 | 0.001116 | 0.010889 |
| Step 0.5 → 0.25 ms | 0.000190 | 0.000244 | 0.003087 |

The 2 ms grid triggered `coarseTimeStep` and moved the governing moment from N14 to N1. The mesh and time differences shrank in these sweeps. Modal differences remained larger. None of these differences bounds the error relative to an exact solution.

## Measured cost

Apple M4 Max, 36 GiB, macOS 27.2.1 arm64, Rust 1.99.1 release, 2026-12-19. Each configuration ran in three fresh processes. Times are median wall seconds inside `transient::solve`, including modal extraction, the sustained case, full and reduced integration and peak recovery. Maximum resident set size is the largest whole-process high-water mark across the three runs, including setup and JSON output. Compilation and the Python driver are excluded. Other development jobs shared the host. Histories were identical across the three repeats of each configuration.

| Input edges | Modes | Intervals | Median s | Peak RSS MiB |
| ---: | ---: | ---: | ---: | ---: |
| 296 | 12 | 1200 | 0.331 | 34.2 |
| 296 | 24 | 1200 | 0.474 | 39.2 |
| 148 | 48 | 1200 | 0.446 | 28.8 |
| 296 | 48 | 1200 | 0.926 | 53.9 |
| 592 | 48 | 1200 | 2.078 | 97.2 |
| 1184 | 48 | 1200 | 4.669 | 185.3 |
| 296 | 96 | 600 | 2.517 | 77.3 |
| 296 | 96 | 1200 | 2.700 | 76.5 |
| 296 | 96 | 2400 | 3.413 | 78.9 |
| 296 | 96 | 4800 | 4.602 | 77.2 |

These measurements cover one synthetic topology and the native release binary. The initial sweep above uses the same solver throughout. Core 9.1 below independently reproduces the discrete frame and reaction recovery. The solver warns about omitted bending rotary inertia, possible non-orthogonal or duplicate modes, missing mass and residual flexibility. There is no hydraulic feedback, transient pressure stress, contact, friction or discrete damper in this model. For an independent small-frame reference see [Core 3](CORE_3_BRANCHED_TRANSIENT.md).

## Core 9.1 | Independent reaction reference

**Modal truncation still controls the force discrepancy at 128 modes.** At 0.5 ms, six anchors exceed the 5% vector screen against a complete solution on the same 296-element mesh. The largest discrepancy relative to the anchor's own peak is 12.54% at N26. For this same basis, the largest time integration discrepancy is 0.41%. Increasing the mesh from 8 to 12 divisions with complete bases changes the sampled forces by at most 0.20% of the finer reference peak.

After the release build above, run the [reference](../crates/piping-stress/examples/core9_dynamics/reference.py) and [small tests](../crates/piping-stress/examples/core9_dynamics/test_reference.py) with NumPy installed.

```sh
export VECLIB_MAXIMUM_THREADS=2 OPENBLAS_NUM_THREADS=2
python3 -B crates/piping-stress/examples/core9_dynamics/test_reference.py
python3 -B crates/piping-stress/examples/core9_dynamics/reference.py \
  target/release/examples/core9_dynamics --raw /tmp/core9-anchors.json
```

The optional JSON records each anchor's reference peak, maximum vector discrepancy, its time, both signed XYZ vectors at that instant and the screen result separately for force and moment. The comparison uses the largest norm of the signed vector difference at common midpoints. The denominator is the larger-basis, analytical or finer-mesh peak **at that anchor**, according to the study. The screen flags a difference strictly above the larger of 5% of this peak and 0.000001 kN or kN·m. These counts isolate vector differences. The native guard also examines differences between peak magnitudes.

On the host above, one complete study with Python 3.9.6 and NumPy 2.0.2 took 96.86 s wall time with a peak RSS of 905.9 MiB. This includes the native run, whose solve took 6.78 s with a whole-process peak RSS of 90.4 MiB.

### Independent construction and native cross-check

The script reconstructs the frame from dimensions and materials in SI units. Four-point Gauss quadrature integrates linear axial and torsional interpolation and cubic Hermite bending in two planes. The consistent mass includes water and polar inertia. The generalized eigenproblem uses a dense Cholesky factor of the free stiffness and symmetric diagonalization. For each of the two unit loads, the complete modes must reconstruct the applied load through both the mass and static flexibility equations.

The native example retains its 128-mode limit. The NumPy calculation uses the first 64 and 128 modes with average-acceleration Newmark, averaging adjacent endpoint responses at the production midpoints. At restrained rows it recovers `K_rf Φ q + M_rf Φ (p − Ω² q)`, where `p` is the projected force. This includes the inertial and modal damping terms. Neither pulse acts directly on a restrained degree of freedom.

At 0.5 ms the script checks all 128 frequencies, 56 force- or moment-governed records with all six components, and 28 simultaneous vector discrepancies with both contributing vectors, times and sensitivity flags. Maximum relative frequency difference was 3.36 × 10⁻¹². Maximum absolute peak component difference was 3.31 × 10⁻¹² in kN or kN·m. The checks require 10⁻⁸ relative on frequency, 10⁻⁷ absolute on components and discrepancy norms and 10⁻¹² s on time. The native 64 versus 128 comparison flags 13 forces and 8 moments. It still reports `supportModeCheck = review`.

### Separating truncation, integration and mesh

The complete basis contains 1,698 modes after fixing all 14 anchors. On each linear load segment the independent calculation adds a decaying sinusoid to the particular solution `(p − 2ζ ṗ/ω) / ω²` for each mode. It carries displacement and velocity continuously across slope changes. This gives an analytical time response of the discrete frame for each retained basis, sampled at 2,400 common midpoints.

| Retained vs 1,698 | Forces flagged / 14 | Max Δ kN | Worst relative force | Moments flagged / 14 | Max Δ kN·m | Worst relative moment |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 48 | 14 | 0.161411 | 43.38% N24 | 10 | 0.213781 | 23.17% N24 |
| 96 | 11 | 0.057569 | 22.20% N32 | 2 | 0.052664 | 8.91% N32 |
| 128 | 6 | 0.050380 | 12.54% N26 | 0 | 0.038034 | 2.24% N26 |
| 256 | 7 | 0.063342 | 21.87% N24 | 0 | 0.005686 | 1.77% N28 |
| 512 | 2 | 0.017162 | 6.09% N32 | 0 | 0.003121 | 0.75% N32 |
| 1,024 | 0 | 0.007170 | 2.76% N32 | 0 | 0.000961 | 0.23% N32 |

At 128 modes N1, N22, N24, N26, N28 and N32 exceed the force screen. The largest absolute difference occurs at N1 at 23.25 ms. The worst relative result is at N26 at 21.75 ms. At 512 modes N24 and N32 still exceed the screen. Repeating the analytical comparisons at 0.25 ms gives the same counts at 128, 512 and 1,024 modes, with worst force differences of 12.56%, 6.12% and 2.84%. The increase at 256 modes shows that adding modes need not reduce every reaction error.

| Separate check | Worst force change | Worst moment change |
| --- | ---: | ---: |
| 128 modes, Newmark 1 ms vs analytical | 1.633% | 1.362% |
| 128 modes, Newmark 0.5 ms vs analytical | 0.407% | 0.343% |
| 128 modes, Newmark 0.25 ms vs analytical | 0.102% | 0.086% |
| Complete bases, 4 → 8 divisions, 810 → 1,698 modes | 2.202% | 0.322% |
| Complete bases, 8 → 12 divisions, 1,698 → 2,586 modes | 0.195% | 0.019% |

The two implementations share a beam idealization, rigid junctions, omitted bending rotary inertia, frequency-independent modal damping ratio and load histories. High-frequency accuracy remains conditional on these assumptions. The screen samples discrete instants and can miss between-sample peaks. This experiment supplies a numerical reference for incremental reactions on one topology. It does not certify stress, establish a universal mode count or authorize load transfer. A production correction for omitted high-frequency response would need separate validation against these simultaneous vectors and further load histories.

## Core 9.2 | Recovering static flexibility from omitted modes

**The experimental correction brings the original 128-mode reactions within the 5% comparison screen on all 14 anchors. It fails on faster loads.** The original 64- and 128-mode corrected predictions still disagree by more than the screen at ten anchors in force and three in moment. Keep the production reaction review in place. This experiment runs entirely in the Python example. It changes neither the solver nor the stress check.

### Calculation

Use the same 296-element frame, with load channels at N6 in Z and N31 in Y. Let `B` contain the two unit loads on free rows, `F(t)` their amplitudes in N, and `Φr` the mass-normalized retained modes with circular frequencies `Ωr`. The matrix `Kaf` maps free displacements into the restrained stiffness rows. First solve two static load cases directly using the Cholesky factor of `Kff`. At each midpoint add the missing signed static reaction to the usual dynamic reaction.

```text
Kff U = B
D = Kaf U − (Kaf Φr) Ωr⁻² (Φrᵀ B)
Rcorrected(t) = Rretained(t) + D F(t)
```

The second term in `D` removes the static contribution of the retained modes to avoid double counting. The retained response still includes the consistent inertia and modal damping terms. The correction has no inertia, dissipation or memory of its own and vanishes immediately when both applied forces are zero. It uses no omitted frequencies, shapes or measured errors. The full eigensolution is needed only to supply the comparison and check complete-basis closure.

The [controls](../crates/piping-stress/examples/core9_dynamics/test_residual.py) check global force and moment equilibrium for each static unit load, reconstruction of the static response with mixed signed loads at four truncations, zero added load after unloading and vanishing residual at the full basis. The [experiment](../crates/piping-stress/examples/core9_dynamics/residual.py) retains all signed vectors at their respective worst instants. As in Core 9.1, each difference is normalized to that anchor's own reference peak and screened against the larger of 5% of that peak and the absolute floor. Different force and moment peaks can occur on different anchors.

### Same geometry, four excitations

The original pulses have a 20 ms rise time. The slow and fast cases scale **all** times in the two load histories, including the delay, by 4 and 0.1 respectively. Amplitudes stay unchanged. A separate burst applies ten cycles of a ±1.2 kN triangular wave to N31 alone, with quarter-period 3 ms and then no external force from 120 ms onward. Its 83.33 Hz fundamental exceeds the 128-mode cutoff of 75.82 Hz. Each history starts from rest, spans 1.2 s and places all slope changes on both integration grids.

The table uses analytical time integration of both the retained and full 1,698-mode responses, sampled at 0.5 ms interval midpoints. Each pair shows the largest simultaneous vector difference in percent before and after correction.

| Load | Modes | Force % | Force flags / 14 | Moment % | Moment flags / 14 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original | 48 | 43.383 → 22.353 | 14 → 14 | 23.173 → 17.229 | 10 → 9 |
| Original | 64 | 20.168 → 11.389 | 12 → 10 | 9.776 → 5.696 | 8 → 3 |
| Original | 96 | 22.199 → 6.700 | 11 → 3 | 8.909 → 1.730 | 2 → 0 |
| Original | 128 | 12.544 → 4.213 | 6 → 0 | 2.239 → 0.905 | 0 → 0 |
| Original | 256 | 21.873 → 1.643 | 7 → 0 | 1.774 → 0.209 | 0 → 0 |
| Original | 512 | 6.087 → 0.495 | 2 → 0 | 0.751 → 0.052 | 0 → 0 |
| Original | 1,024 | 2.765 → 0.167 | 0 → 0 | 0.231 → 0.010 | 0 → 0 |
| Slow | 128 | 8.314 → 0.977 | 1 → 0 | 1.725 → 0.174 | 0 → 0 |
| Fast | 128 | 118.804 → 117.630 | 14 → 14 | 65.315 → 65.315 | 14 → 14 |
| Burst | 64 | 103.561 → 116.212 | 14 → 14 | 93.208 → 100.264 | 14 → 14 |
| Burst | 128 | 95.334 → 95.334 | 14 → 14 | 82.116 → 82.116 | 14 → 14 |

The correction **increases** the worst errors at 64 modes for the burst. At 128 modes the governing corrected burst force error occurs at N24 at 150.75 ms, 30.75 ms after unloading. At that instant both external loads are zero. No instantaneous static correction can recover the omitted free vibration. Relative vector errors can exceed 100% when phases or directions disagree.

### Time and sampling checks

The comparison below uses the **corrected** 128-mode response against the analytical full basis on each common grid. Entries give the worst force / moment differences in percent. Newmark uses endpoint averages as in the native method. All eight original and slow comparisons have zero flagged anchors. All eight fast and burst comparisons flag every anchor in both quantities.

| Load | Analytical 0.5 ms | Analytical 0.25 ms | Newmark 0.5 ms | Newmark 0.25 ms |
| --- | ---: | ---: | ---: | ---: |
| Original | 4.213 / 0.905 | 4.203 / 0.906 | 4.163 / 0.980 | 4.190 / 0.925 |
| Slow | 0.977 / 0.174 | 0.974 / 0.173 | 0.970 / 0.175 | 0.973 / 0.174 |
| Fast | 117.630 / 65.315 | 119.673 / 65.016 | 117.045 / 64.864 | 119.529 / 64.911 |
| Burst | 95.334 / 82.116 | 95.460 / 82.512 | 95.103 / 82.168 | 95.405 / 82.532 |

These sampled errors apply to this linear discrete frame with common modal damping and two fixed load directions. The full-basis comparison does not bound between-sample extrema, spatial discretization error or physical model error. Higher counts above 128 are reference-only. A practical follow-up would test a basis enriched with dynamic load-dependent shapes against the post-unloading errors before considering any production change.

### Reproduce the residual experiment

Run with Python and NumPy from the repository root. The first command includes the original four reference checks and four additional residual checks. The second writes the full study with both time grids, all four excitations and 72 comparisons. Each record includes signed force and moment vectors at the individual anchor's worst difference. The corrected 64 versus 128 comparison uses the latter's peak as its denominator.

```sh
export VECLIB_MAXIMUM_THREADS=2 OPENBLAS_NUM_THREADS=2
python3 -B -m unittest discover -s crates/piping-stress/examples/core9_dynamics -p 'test_*.py'
python3 -B crates/piping-stress/examples/core9_dynamics/residual.py --raw /tmp/core9-residual.json
```

## Core 9.2 | Load-dependent vibration after unloading

The [Ritz experiment](../crates/piping-stress/examples/core9_dynamics/ritz.py) tests an alternative to instantaneous static recovery. It carries dynamic coordinates for additional shapes, so the contribution persists after the pulse ends. Both the basis and the time step matter. This remains a Python experiment outside the operating solver.

### Basis construction

Use the same anchor rows, two loads and 3.5% modal damping as the full reference. With the Cholesky factor `L` of the free stiffness, form `A = L⁻¹ M L⁻ᵀ` and `G = L⁻¹ B`. Retain the first 128 modes in these stiffness-normalized coordinates. Remove their projections from the two static directions in G, orthonormalize and repeat with A times the newest pair. Each block uses two orthogonalization passes against all previous columns. Stop on rank loss. Project A onto the resulting space, diagonalize, mass-normalize and recover both stiffness and inertia contributions at the anchors. This applies the same damping ratio to the projected modes. There is no additional static correction.

This dense prototype computes a full eigendecomposition to extract the initial 128 columns and separately solves the full reference. The remaining eigenvectors are not inputs to construction of the extra directions. It does not establish a runtime or memory advantage. Static reaction closure is checked for both unit loads at every reduction size.

### Measured force differences

The first comparison fixes the dimension at 384 and uses analytical time propagation between load breakpoints. The reference contains 1,698 modes. All entries give the worst per-anchor simultaneous vector difference as a percentage of that anchor's reference peak, at 2,400 common midpoints. The second comparison keeps the enriched basis and changes time integration. The one-step method averages adjacent endpoint states. With even substeps, the integrator samples the midpoint directly. The pressure grid and structural solver options in the application are unchanged.

| Load | First 384 modes | 128 modes + 256 Ritz vectors | Enriched Newmark, 0.5 ms | 8 substeps | 16 substeps | 32 substeps |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Original | 7.631 | 0.062 | 2.044 | 0.148 | 0.062 | 0.062 |
| Slow | 2.292 | 0.016 | 0.373 | 0.016 | 0.016 | 0.016 |
| Fast | 26.424 | 2.291 | 92.752 | 4.446 | 2.131 | 2.207 |
| Burst | 33.848 | 2.038 | 116.276 | 5.502 | 2.209 | 2.011 |

At 16 substeps (31.25 µs) the maximum moment differences are 0.006%, 0.001%, 0.598% and 0.632% respectively. The apparent improvement over the analytical result for some step sizes can come from cancellation between projection and integration errors. Even with analytical propagation the burst has a 33.15% force difference with only 128 additional vectors and 5.64% with 192 additional vectors. The 384-dimensional space was selected after exploring this particular load family. It is not a universal minimum or an acceptance rule.

The [tests](../crates/piping-stress/examples/core9_dynamics/test_ritz.py) exercise rank loss, static coverage, midpoint sampling and a counterexample with inadequate time resolution. The study outputs 148 comparisons, including equal-size modal baselines and the 0.25 ms grid. Each record stores the governing signed vectors separately for each anchor. Numeric `method` values denote the number of Newmark substeps.

```sh
export VECLIB_MAXIMUM_THREADS=1 OPENBLAS_NUM_THREADS=1
python3 -B -m unittest discover -s crates/piping-stress/examples/core9_dynamics -p 'test_*.py'
python3 -B crates/piping-stress/examples/core9_dynamics/ritz.py --raw /tmp/core9-ritz.json
```

Before considering adoption, test a different header, moving load channels, nonuniform time grids and independent device responses. The current implementation assumes linear interpolation between samples and checks that every load breakpoint lies on the outer grid for substepping. The result does not authorize transfer of dynamic support loads.
