# Water hammer | Finite valve closure and branch reflections

These two synthetic cases compare the characteristic solver against a separate staggered finite-volume calculation. The checks cover signed valve flow, arrival times, reflected waves, peak and minimum heads and signed pressure thrusts at both ends of each straight leg. Both simulations remain above vapour pressure.

## Reproduce

```sh
cargo run --release --locked -p piping-api --bin piping-cli -- --input docs/examples/surge-line.json
cargo run --release --locked -p piping-api --bin piping-cli -- --input docs/examples/surge-branch.json
cargo test --release --locked -p piping-hydraulics --test surge_reference -- --nocapture
```

The [integration test](../crates/piping-hydraulics/tests/surge_reference.rs) reads the [line](../crates/piping-hydraulics/tests/data/surge/line.json) and [branch](../crates/piping-hydraulics/tests/data/surge/branch.json) references directly. The optional [generator](../crates/piping-hydraulics/tests/data/surge/generate.py) requires Python 3 and NumPy. Running it rewrites both reference files from physical inputs without invoking the application. Review the diff before accepting regenerated values. These tests are separate from the recorded V&V totals.

## Inspect valve flow in the workbench

Open either example and choose the valve closure in the water hammer tool. Set **Closure start** to 0.1 s, **Closure time** to 0.2 s and **Opening exponent** to 2. The exponent controls the remaining flow coefficient. The actual flow also depends on the changing head across the valve.

Use **Hydraulic model and sampling** to match the reference grid. Choose **Constant flow**, set the wave speed to 1,000 m/s, duration to 3 s and target samples to 3,100. Set **Pipe stress DLF** to 0 and leave structural time history off. The reference covers hydraulic response only.

| Example | Minimum pipe reaches | Head probes |
|---|---:|---|
| Single line | 600 | 2 |
| Branch | 100 | 2, 4, 5 |

Both setups give 3,001 samples including time zero. The requested sampling density controls output storage. The minimum number of reaches controls the solver time step subject to the computational work limit. For an ordinary study the default withdrawal is pressure dependent and the wave speed is calculated separately in each pipe.

The chart shows L/s with a dashed line at the initial flow. **Export valve flow CSV** writes the sampled time in seconds, edge ID and flow in m³/s. Positive flow follows the edge from its start node to its end node. The same samples are available in `valveFlowHistoryM3S` aligned with `historyTimesS` for valve closures only. Editing the event clears the previous result and download. Opening a project loads the network only. Re-enter these settings when opening the tool again or use the CLI commands above.

## Inputs

The [single line](examples/surge-line.json) runs 600 m from a reservoir at head 250 m to the inlet of a valve. The valve discharges to a second reservoir at 240 m. The [branched line](examples/surge-branch.json) adds a tee 400 m from the supply. A 100 m side pipe ends at a constant withdrawal of 0.004 m³/s. This idealized demand gives a fixed-flow reflection. The tee has a structural anchor to keep the auxiliary frame solve well conditioned on import. It leaves the hydraulic junction and flow balance unchanged. The long spans and supports are schematic and are unsuitable for a structural design check. The valve has no hydraulic length. All elevations are zero.

Both cases use DN150 Schedule 40 pipe, 0.15408 m bore, 45 μm roughness, water density 998.2 kg/m³, dynamic viscosity 0.001 Pa·s, g = 9.80665 m/s² and a prescribed 1,000 m/s wave speed. The initial valve loss coefficient is 250. The reference finds the initial velocity by balancing the 10 m head drop using bisection and a Colebrook fixed-point iteration. Each pipe keeps its own steady Darcy factor during the transient. Friction changes with velocity as v|v|.

The closure starts at 0.100 s and lasts 0.200 s. Here A is the pipe bore area, τ is the fraction of initial flow coefficient and ΔH is the valve head drop.

```text
τ(t) = clamp((0.300 − t) / 0.200, 0, 1)²
Q(t) = A τ(t) sign(ΔH) √(2 g |ΔH| / 250)
```

| Model | Initial flow (L/s) | Flow at 0.200 s (L/s) | Flow at 0.300 s (L/s) |
|---|---:|---:|---:|
| Single line | 14.51510 | 8.38886 | 0 |
| Branch | 13.88224 | 8.11659 | 0 |

At 0.200 s, the flow coefficient has fallen to 25% but each valve still passes over half its steady flow because the inlet pressure has risen. The test checks the valve equation at every solver step and compares the actual flow histories at common times.

The JSON result for a closure includes `valveFlowHistoryM3S` in m³/s, positive along the valve edge from its `from` node to its `to` node. It uses `historyTimesS`, including the initial steady value at zero, the same decimation as node heads and the last solver step. It is omitted for pump trips. Older results may lack this array. The test reverses the valve edge and checks signed flow, unchanged head and sampling through the last point.

The scheduled end 0.1 + 0.2 and the sample 300 × 0.001 can round to adjacent floating-point numbers. The characteristic solver treats the adjacent sample just below the end as closed when it is already past the start. This prevents an artificial tiny opening from driving the valve resistance high enough to defeat the boundary solve. The sample one full interval earlier must still carry flow.

## Independent calculation

The finite-volume reference stores heads H at cell boundaries and velocities v at midpoints, half a step apart. For Δx = a Δt, the momentum balance advances each velocity with the pressure gradient and drag at the mean velocity. The reference solves that scalar quadratic algebraically. The mass balance then advances the head using the difference in volume flux. For equal pipe areas the interior updates are

```text
v̄ = (v⁺ + v⁻) / 2
v⁺ − v⁻ = (g/a)(H_left − H_right) − f Δt v̄ |v̄| / (2 D)
H_new − H_old = (a/g)(v⁺_in − v⁺_out)
```

At the tee, the control volume includes three half cells, giving a factor 2a/(3g) on the net incoming velocity. Each terminal half cell uses 2a/g. The valve passes the average of the old and new boundary flows over the step. Eliminating the new head against the opening law gives a scalar root without a Newton iteration. The upstream reservoir head stays fixed. This implementation shares the physical assumptions and unit Courant number with the characteristic solver. The discretization of friction and the boundary equations differ.

The generator checks 0.25 m and 0.125 m grids at every common time to 0.01 m in head and 10⁻⁷ m³/s in flow. The saved values use the 0.125 m grid and 0.125 ms time step. Each file contains 301 rows at 10 ms intervals from 0 to 3 s. Each row stores flow followed by head at N2, then N4 and N5 for the branch. The extrema come from all 24,001 fine-grid samples.

## Results and tolerances

| Model and probe | Initial head (m) | Crest (m) | Time (s) | Trough (m) | Time (s) |
|---|---:|---:|---:|---:|---:|
| Single line N2, valve | 247.72440 | 329.22654 | 1.3000 | 172.83873 | 2.5000 |
| Branch N2, valve | 247.06552 | 340.74238 | 0.9000 | 123.18221 | 2.3000 |
| Branch N4, tee | 247.76391 | 332.15817 | 0.7000 | 161.81095 | 2.1000 |
| Branch N5, withdrawal | 247.72770 | 348.54847 | 0.6000 | 161.38164 | 2.0595 |

The reservoir round trip takes 1.2 s. In the single line the first returning relief begins at 1.300 s. In the branched line the first disturbance reaches N4 at 0.300 s and N5 at 0.400 s. The valve sees the tee reflection from 0.500 s and the return from the fixed withdrawal from 0.700 s. The largest head in the branch occurs at N5. Looking only at N2 would miss it.

The Rust tests use 2 ms and 1 ms grids with no wave-speed adjustment. At each probe the first change above 10⁻⁶ m must occur on the first interval after wave arrival. The head history and both extrema must match within 0.005 m, the extrema times within 1.01 solver steps and the valve flow history within 10⁻⁷ m³/s. The head error must decrease on refinement. The test enables `recordLegForces` to compare the signed increments −AρgΔH at the start and +AρgΔH at the end of each leg within 1 N. Here ΔH is the change at that end relative to its own steady head.

| Model | Step (ms) | Max head error (m) | Max flow error (m³/s) | Max end thrust error (N) |
|---|---:|---:|---:|---:|
| Single line | 2 | 0.000417 | 3.89 × 10⁻⁹ | 0.0760 |
| Single line | 1 | 0.000096 | 7.44 × 10⁻¹⁰ | 0.0175 |
| Branch | 2 | 0.000360 | 3.59 × 10⁻⁹ | 0.0657 |
| Branch | 1 | 0.000083 | 6.88 × 10⁻¹⁰ | 0.0152 |

Errors in the last table are upper bounds rounded up over the 301 shared times. The consistency check addresses two matched numerical models. Measured valve characteristics, fluid–structure feedback, wave-speed prediction, unsteady friction, cavitation and industrial network validation remain open.
