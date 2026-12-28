# Comparing Water Hammer grids

`experimental/fast-refinement/surge-grid.mjs` reruns one Water Hammer case on the built WASM at
several `minReaches` and states which peaks can be contrasted between the grids. It is a research
control. It changes no solver, default or tolerance, and it shares no code with the web UI.

```sh
node experimental/fast-refinement/surge-grid.mjs            # three cases, Markdown tables
node experimental/fast-refinement/surge-grid.mjs --case main --json
node --test experimental/fast-refinement/surge-grid.test.mjs
```

The numbers below come from `web/src/wasm/piping_wasm_bg.wasm` as built on 2026-12-26. A new build
can change them. Rerun the script after a build.

## Protocol

Example `pump-to-vessel`, closure of valve E11 from t = 0 with exponent 1, duration 0.2 s,
`minReaches` 4, 8 and 16, structural time history with 8 modes and 3 % damping, DLF 0, probes at
nodes 10, 11 and 13, 100 target samples, pressure-dependent withdrawal, no wave profile.

| case | closure (s) | role |
|---|---|---|
| `main` | 0.05 | load |
| `noSeparation` | 0.22 | control where the window ends before the column separates |
| `fastPulse` | 0.005 | load |

## What `minReaches` does to the grid

The solver can adjust the requested minimum reach count. In `surge.rs` the preferred step is the shortest
pipe travel time over `minReaches`, capped at one twentieth of the closure time. The solver then
scans steps up to 1.5 times that value and keeps the one with the smallest wave-speed adjustment.
The run has `ceil(duration / dt)` steps, so it ends up to one step after the requested duration.

| case | minReaches | dt (ms) | steps | end (s) | reaches, shortest pipe | wave-speed adjustment |
|---|---|---|---|---|---|---|
| `main`, `noSeparation` | 4 | 0.4262 | 470 | 0.200309 | 4 | 7.12 % |
| | 8 | 0.1982 | 1009 | 0.200012 | 8 | 3.03 % |
| | 16 | 0.1206 | 1659 | 0.200057 | 13 | 1.24 % |
| `fastPulse` | 4 | 0.3125 | 640 | 0.200000 | 5 | 3.89 % |
| | 8 and 16 | as above | | | | |

## Interpreting the grids

- The step ratios are 2.15 and 1.64 (1.58 and 1.64 for the fast pulse). Asking for 16
  reaches gives 13. An order of convergence cannot be read from these three runs.
- The grids share no sample instant except t = 0. Comparing histories sample by sample would need
  interpolation, so the control compares peaks only.
- The runs end at different instants, 0.012 to 0.309 ms after 0.2 s.
- The wave speed each pipe uses changes with the grid, so the three runs do not solve exactly the
  same hydraulic model. The adjustment falls from 7.1 % to 1.2 %.
- The exported head histories are strided (119, 102 and 105 samples here, every 4, 10 and 16
  steps). They are not used.

## The common horizon

The horizon is the requested duration, 0.2 s. Every run covers it, and only the tails differ.

- **Stamped peaks** include leg forces, node pressures, support forces and support moments, each with its own timestamp. A stamped peak is inside the horizon when its instant is
  at or before 0.2 s. If any grid holds its peak in the tail, the row is `tailPeak` and is not
  judged, because the value inside the horizon cannot be recovered from the output. Support peak
  instants fall on half steps.
- **Series peaks** use samples at or before 0.2 s for each probe translation axis, the largest displacement and the governing stress ratio. Each grid stops at
  its own last step inside the horizon (0.199883, 0.199814 and 0.199936 s). No value is read at
  0.2 s itself, so a response that is still rising is cut up to one coarse step early.

Each coarser grid is contrasted with the finest one. A row `exceeds` when the difference is above
5 % of the finest peak (the existing Core 11 threshold). Peaks below 0.1 % of the largest
peak of their kind are `negligible`. If the grids disagree on column separation, every row is
`regimeDiffers`. A row also says whether the peak instant moved by more than two coarse steps,
which can indicate a shift to a different cycle.

The comparison covers the magnitude of the support force, the magnitude of
the support moment, each leg force, each node pressure, and the x, y and z translation of each
probe. The output has no support reaction series, so there is no per-axis reaction peak.

## Results

| case | comparable | beyond 5 % | at a different instant | in a tail | negligible |
|---|---|---|---|---|---|
| `main` | 47 | 16 | 27 | 1 | 14 |
| `noSeparation` | 17 | 0 | 6 | 36 | 9 |
| `fastPulse` | 48 | 17 | 28 | 0 | 14 |

`main`. All three grids separate on E12 between 0.04777 and 0.04816 s. Cavity collapses go from
698 to 1719 to 4662.

- The leg forces downstream of the valve peak at 0.048
  to 0.061 s and differ by 0.3 to 2.2 %.
- The eight upstream leg forces differ by 9.9 to 31.3 %, node pressures at
  N2 to N7 by 6.5 to 12.7 %, and the support force at N5 and N7 by 8.1 % (43.2, 41.7 and 45.4 kN).
  The differences are not monotonic in the grid and the peaks sit at different instants.
- Support moments differ by up to 0.9 %, probe translations by 1.3 %, the largest displacement by 0.7 % and the stress ratio by 0.3 %.
- The support force at N17 is a tail peak on the coarse grid (0.200096 s).

`noSeparation`. No grid separates. Nothing exceeds 5 %, and the series peaks agree within 3.6 %.
The load is still rising when the window ends, which limits this control. The 36 stamped peaks in the tail have different end instants. The support force at N5 is
3.204, 3.113 and 3.150 kN at 0.200096, 0.199913 and 0.199996 s. No closure of E11 was found that
finishes inside 0.2 s without separation.

The `fastPulse` case has larger pressures. Upstream leg forces differ by 12.3 to
27.1 %, the support force at N5 and N7 by 8.7 %, and the structural peaks stay within 0.4 %.

## Limitations

- The step ratios are unequal and noninteger. Convergence of the finest grid remains unverified.
- The solver warns that the discrete vapour cavity model can produce short pressure spikes that
  depend on the grid. The post-collapse differences are consistent with that warning. The control
  does not show whether a finer grid would settle them.
- Node pressures that never rise above the steady state (N1, N11 to N17) are counted as
  comparable with a moved instant. Their instants are roundoff.
- Peak instants are compared with a tolerance of two coarse steps. This label carries no acceptance decision.
- One model, one valve and one 0.2 s window. Nothing here is validated against a measurement or
  another program.

## Workbench

In Water Hammer, enable structural history and submit an event. Under **Time grid refinement**, choose **Compare three grids**. The workbench repeats the captured network, event, protection, probes and structural settings with twice and four times the requested minimum reaches. Editing the event removes the comparison. Each repeat runs only if its panel is still present. An already dispatched solve can finish in the worker.

The table shows actual minimum and total reaches, time step, maximum wave speed adjustment and the number of samples used. The step must decrease on both repeats. The duration, modal frequencies and physical probes must match. No interpolation or alignment by index is performed. The structural histories use every step, including instants with no recorded hydraulic head. The solver can change spatial spacing and wave speeds at the same time.

- Each peak is the largest sampled stress ratio, network displacement magnitude or individual probe displacement magnitude in the common window. Its time is the first occurrence. The peaks need not coincide or occur at the same governing location.
- A last step beyond the requested duration is excluded. The first table ends strictly before the earliest reported column separation across all runs. The workbench withholds the comparison when fewer than two samples remain on any grid. When all grids first separate in the same identified pipe within the requested window, **Include cavity response** shows the full-window peaks separately. Otherwise the workbench withholds that table. Collapse counts refer to the complete solver runs, including any ceiling step.
- The last column compares the middle and finest peaks. It uses the absolute difference divided by the finest peak. Two zeros give zero change. A nonzero middle peak followed by zero has no defined relative change. Amber marks this case and changes above 5% for inspection. No near-zero filtering is applied here. The independent script above uses a wider set of quantities, a different window and its own small-peak filter.
- **Export grid JSON** records the original run identity, settings, three grid descriptions, warnings, peak times and both adjacent changes. The original timeline and downloads remain unchanged. The check cannot certify convergence or determine whether a peak between samples was missed.

For the 50 ms closure in the example above, 113, 241 and 397 structural samples precede the earliest separation. The pre-separation stress ratio peaks are approximately 0.3331, 0.3328 and 0.3335. The peaks through 200 ms are 0.7495, 0.7518 and 0.7521. These are different windows of a synthetic example. The hydraulic warnings still apply.
