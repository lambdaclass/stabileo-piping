# Core 11 | Pressure review at the WASM limits

The [scale probe](../web/tests/pressure-wall-scale.mjs) exercises `reviewPressureCycle` through the same WASM command used by the workbench. Its synthetic DN150 lines isolate computational cost. Their spans and junction spacing carry no design recommendation. The [solid comparison](CORE_11_VALIDATION.md#rigid-tee-comparison) independently checks the elastic model under the same rigid-junction assumption.

The original header and lift measurements here explicitly use rigid junctions. Use `solid-lift` and `solid-header` for the default flexible wall. Counts for the latter are 20-node solid elements. The rigid cases count axial elements.

## Flexible junctions

The optional solid cases use the same network and pressure command as the viewer.
These local times include other checks running concurrently. The measurements
use the WASM build with SHA-256 prefix `9d0424512e63`. Four commands per case
returned byte-identical JSON. The seven-tee case exercises scale and contact
checks only. It has no independent solid reference.

| Case | Tees | Seats | Bricks | Output samples | Adaptive solves | Cold (s) | Median repeat (s) | WASM memory (MiB) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| solid-lift | 1 | 2 | 5,208 | 65 | 5,208 | 7.36 | 6.77 | 11.75 |
| solid-header | 7 | 8 | 18,144 | 33 | 5,832 | 23.43 | 21.67 | 17.94 |

## Reproduce

From the repository root, with dependencies and Playwright Chromium installed, run the following commands. Rebuild both WASM and the web bundle after changing Rust.

```sh
cd web
npm run build:wasm
npm run build
node tests/pressure-wall-scale.mjs > /tmp/pressure-wall-scale.json
node tests/pressure-wall-scale.mjs --worker > /tmp/pressure-wall-worker.json
node tests/pressure-wall-scale.mjs --friction > /tmp/pressure-wall-friction.json
node tests/pressure-wall-scale.mjs --case seven-tees
node tests/pressure-wall-scale.mjs --case solid-lift
node tests/pressure-wall-scale.mjs --case solid-header
node --test tests/pressure-wall-workbench-scale.mjs
```

The default command launches one fresh Node process per case. After WASM initialization and request encoding, it measures one cold command and three repeats. The median covers WASM input decoding, both the beam cycle and any requested wall histories, result encoding and copying the result into a JS string. JSON parsing by the caller is timed separately. All four raw outputs must match byte for byte within the process. The reported memory is the size of the WebAssembly linear memory after the repeats. It excludes the WASM module, the JS runtime, parsed data and graphics. The per-case process prevents a larger preceding solve from inflating the next memory reading.

The [worker probe](../web/tests/pressure-wall-worker-scale.mjs) creates a fresh production worker three times per case in one Chromium page. Playwright provides its built assets locally and checks that the bundled WASM matches the Node build. The round trip includes worker startup, module loading, JSON conversion and delivery of the structured clone. Browser compilation caches can be warm. Set `PRESSURE_DIST` to an alternate build directory if needed. Frame intervals measure a blank page while the worker runs. Rendering a large 3D network and updating tables carry additional costs.

## Coverage and numerical controls

* A straight line with 24 edges uses 1 through 8 evenly distributed vertical rests, including the outlet. The friction coefficient is 0.25. The horizontal spacing is 5.5 × OD/4 per edge. With three added elements at each refined boundary this family spans 150 to 192 axial wall elements. The inclined line rises at 0.03 rad and uses steps of 10.5, 10.5 and 11.5 × OD/16 repeated eight times, giving 320 elements with eight rests.
* Unless specified, each leg has eight increments, with two cycles from 0.1 to 8 MPa and back. The longest histories on both lines and the seven-tee header use 32 increments per leg for four cycles, giving 257 output times. The [lift example](examples/pressure-tee-lift.json) runs two cycles up to 12 MPa at 16 increments per leg.
* The two headers place a vertical rest at each branch end and at the main outlet. All runs are 0.24 m long with successive branches alternating between +Y and −Y. Six and seven rigid tees give 156 and 180 elements. The seven-tee case also runs without friction.
* The beam-only series extends the horizontal line to 80, 320 and 640 edges, keeping eight rests. Length increases with edge count. All cases check node, stress and contact coverage. Both wall histories preserve the pressure grid, node and gap identities and must have finite reactions, non-negative normal force and gap, complementary contact and shear inside the friction disk. The probe checks per-step solve counts and the subdivision budget.
* The split check removes the 16 free intermediate stations on each 24-edge straight with eight rests. The seat IDs and coordinates remain fixed. It compares all simultaneous adaptive forces and states against the 8-edge solve. The criterion is identical states and less than 1 N maximum signed-component difference. This checks sensitivity to redundant free nodes on these two lines.
* Cases with 25 edges, nine rests, 193 horizontal elements or 321 inclined elements must return an error without any partial history. Raising capacity would require further conditioning and runtime studies. The examples below do not establish an error bound for larger networks.

## Seven-tee contact regression

The first implementation stalled in the wall line search on all four frictional variants below at eight increments per leg. The beam calculation succeeded, as did the frictionless header. The failed wall command returned an error with no partial history. A fallback now takes full Newton steps after both damped attempts fail. It starts from the last accepted reaction, holds the same slip origins and still requires the original projection and physical spring checks.

The `--friction` control compares the first two excursions at the same pressures. The short history uses 8 increments per leg for 2 cycles. The longer history uses 32 increments per leg for 4 cycles. Every fourth sample from the first half of the longer history aligns with the short history. Counts of contact solves include rejected trials and both extra cycles of the longer run.

| Friction coefficient | Short / long solves | Short / long maximum depth | Maximum shear component difference (N) |
|---:|---:|---:|---:|
| 0.10 | 2,362 / 5,829 | 14 / 12 | 0.001716 |
| 0.20 | 3,932 / 9,199 | 14 / 9 | 0.004094 |
| 0.25 | 4,202 / 9,689 | 13 / 11 | 0.005112 |
| 0.30 | 4,572 / 10,414 | 11 / 10 | 0.004765 |

All 1,056 sampled contact states agreed. The normal forces differed by less than 1e−11 N. The same elastic system underlies both histories, so this primarily tests integration of the friction history. Two short runs reached depth 14, the current limit. A small change in geometry or loading may exhaust it. No case here exercises all 50,000 allowed contact solves.

## Node results

Apple M4 Max, Node 26.13.1, release WASM. The measurements were taken while other builds and tests ran. These are indicative costs for this machine. Repeated runs on an idle target are needed for regression budgets. Each row gives the median of three timed calls following warm-up. The payload is the entire JSON reply, in decimal MB. Adaptive solves count attempts on the wall contact path only.

| Case | Elements | Output steps | Adaptive solves | Median (ms) | WASM memory (MiB) | Payload (MB) |
|---|---:|---:|---:|---:|---:|---:|
| Level, 1 rest | 150 | 33 | 97 | 639 | 5.94 | 0.508 |
| Level, 2 rests | 156 | 33 | 97 | 637 | 5.94 | 0.572 |
| Level, 3 rests | 162 | 33 | 97 | 713 | 5.94 | 0.635 |
| Level, 4 rests | 168 | 33 | 97 | 789 | 6.00 | 0.699 |
| Level, 5 rests | 174 | 33 | 97 | 845 | 6.06 | 0.762 |
| Level, 6 rests | 180 | 33 | 97 | 918 | 6.06 | 0.826 |
| Level, 7 rests | 186 | 33 | 97 | 1,047 | 6.13 | 0.890 |
| Level, 8 rests | 192 | 33 | 97 | 1,262 | 6.13 | 0.954 |
| Inclined, 8 rests | 320 | 33 | 97 | 1,719 | 5.94 | 0.982 |
| Level, 8 rests | 192 | 257 | 769 | 1,997 | 32.31 | 7.334 |
| Inclined, 8 rests | 320 | 257 | 769 | 2,401 | 32.31 | 7.538 |
| Inclined tee with lift | 306 | 65 | 1,183 | 1,006 | 5.81 | 0.405 |
| Six tees | 156 | 33 | 3,627 | 984 | 6.06 | 0.729 |
| Seven tees, frictionless | 180 | 33 | 97 | 1,003 | 6.13 | 0.792 |
| Seven tees | 180 | 33 | 4,202 | 1,324 | 6.13 | 0.833 |
| Seven tees | 180 | 257 | 9,689 | 2,192 | 29.31 | 6.373 |
| Beam, 24 runs | — | 33 | — | 73 | 5.38 | 0.591 |
| Beam, 80 runs | — | 33 | — | 230 | 9.81 | 1.585 |
| Beam, 320 runs | — | 33 | — | 932 | 32.63 | 5.852 |
| Beam, 640 runs | — | 33 | — | 2,012 | 62.69 | 11.521 |

All 20 in-budget cases completed. The split check matched all 264 contact states per line. Maximum force component differences stayed below 0.00135 N horizontally and 0.00120 N on the incline. All four requests outside the wall envelope returned explicit errors and no history.

At fixed mesh size, storing 257 samples instead of 33 increased the inclined line’s WASM memory from 5.94 to 32.31 MiB. The beam-only 640-run case used 62.69 MiB with just 33 samples. For larger models, examine the output and copy costs alongside any proposed wall mesh increase. The seven-tee case shows why element count alone predicts neither adaptive work nor convergence.

## Browser worker

On Chromium 159.0.8154.6 these are the medians of the three round trips and the maximum frame interval during them. The reader should allow for contention with builds and tests on the same machine.

| Workload | Output steps | Round trip (s) | Largest frame interval (ms) |
|---|---:|---:|---:|
| Inclined line, eight rests | 257 | 2.339 | 18.8 |
| Seven tees | 33 | 1.453 | 17.8 |
| Seven tees | 257 | 2.446 | 21.1 |
| Beam, 640 runs | 33 | 2.330 | 23.7 |
| Rejected request, 25 wall runs | 0 | 0.359 | 17.5 |

The 25-run request reported the 24-run limit in all three trials. The seven-tee short history failed on all three attempts with the previous worker and completed on all three with the fallback.

## Workbench with 3D navigation

The [workbench probe](../web/tests/pressure-wall-workbench-scale.mjs)
opens each network in the application at 1440 × 1080 in Chromium with
SwiftShader. After model import it measures from clicking **Run pressure
cycle** to the first animation callback that finds the wall result panel.
It requests new camera presets at 250 ms intervals during each solve.
The test also reads the exported JSON and requires all eight contacts at
each of the 257 adaptive samples. The output check runs outside the timer.

| Network | Median time to panel, three runs (s) | Largest animation callback gap (ms) |
|---|---:|---:|
| Inclined line, 320 wall elements | 2.209 | 461 |
| Seven tees, 180 wall elements | 2.304 | 270 |

Each run issued eight or nine view changes. The maximum callback gaps show
that the interface can pause while rendering. The web suite was running
concurrently. Browser caches, scheduling and software rendering affect these
numbers. The blank-page trial and this trial ran under different loads, so
subtracting the times would give an unreliable estimate of rendering cost.
