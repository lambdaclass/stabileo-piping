# Full workbench timing probe

Run from `web/` with a built workbench and Playwright Chromium installed. The CLI routes requests to files in the selected build. It starts a fresh headless Chromium instance for each row, with SwiftShader, one 1440 × 900 page and no server. The CLI only uses the built-in startup project and generated JSON. It never reads a customer model.

```sh
node tests/plant-workbench.mjs --out /tmp/plant-results
node tests/plant-workbench.mjs --dist dist --runs 24,160,640 --repeat 3 --timeout-ms 30000 --out /tmp/plant-repeats
node --test tests/plant-workbench.test.mjs
```

The last command tests the memory parser only. Browser measurements are opt-in. Use separate build and output directories when comparing versions. Without `--out`, the CLI only writes JSON lines to stdout. With it, each finished row also updates `plant-workbench.json`, and the first repetition captures the results screen for each size with transient notifications hidden.

The [synthetic line generator](../web/tests/pressure-wall-models.mjs) makes straight DN150 pipes with eight frictional rests and two pressure conditions. More runs mean a longer line and wider support spacing. These cases measure one family of workloads. Branched networks, different contact states, import formats and graphics hardware can behave differently.

## What a row verifies

- **Complete** opens the JSON through the actual file input, then presses **Solve** on the same model. Each action must finish with the expected project, run count, visible canvas, enabled exports and a freshly saved evaluation with both solves converged. The saved design verdict is recorded independently. A completed workflow can produce a failed design.
- **Cancel** starts a real import of at least 640 runs, or the largest requested size if greater. The probe clicks **Stop import** after the worker announces calculation. It requires worker closure, dialog removal and no delivered result. The initial and final saved files, autosave, title and undo/redo availability must match. A missed cancellation fails the trial.
- A page error, crash, worker failure, failed verification or phase timeout produces a nonzero exit and a row with the affected phase. A Node timer bounds each startup, action, verification or capture independently of the renderer. The default is 30 seconds per phase. A deliberately short `--timeout-ms 1 --runs 24` exercises the timeout exit. Browser launch has Playwright's own timeout.

## How to read the timings

The startup project gets twelve animation frames after the live engine and report are ready. This interval is recorded as `warmupMs`. Each action starts at the captured file-change or click event. The timer stops on the second animation-frame callback following the result's DOM update or dialog dismissal. Two callbacks give the browser a paint opportunity. Actual display presentation, GPU completion and the operating system's file picker are outside the measurement. Row wall time includes launch, checks, optional capture and shutdown.

| Field | Interpretation |
| --- | --- |
| `elapsedMs` | End to end in the page, including solver and UI activity |
| `engineMs` | Time reported by the real application. Includes conversion and normalization. Main-thread Solve uses the rounded status text. |
| `workerStartupMs`, `fileReadMs`, `workerRoundTripMs` | Time to the first read or solve message, interval between read and solve messages, and time to result receipt. These include scheduling and message delivery. Main-thread Solve has no worker timings. |
| `applyStartMs`, `applyDomMs`, `domToFramesMs` | Time to the engine status write, synchronous UI work through its mutation observer, then time to the second frame. These three intervals partition elapsed time. |
| `maxFrameGapMs`, `maxTimerDelayMs` | Largest gap between animation callbacks including the first wait, and largest delay beyond a 16 ms timer period. Software rendering and OS scheduling affect both. |
| `longTasks`, `maxLongTaskMs` | Chromium long tasks overlapping the action and longest observed overlap, clipped to the measurement window |
| `layoutMs`, `styleMs`, `layouts` | Renderer performance-counter deltas bracketing the Playwright action. Include actionability checks and polling. They overlap other timings. |
| `stopToDismissMs`, `stopToFramesMs`, `stopCommandToWorkerCloseMs` | Page click to removal and to the second frame. The last value runs from the Playwright click command to the worker close event on the host. |
| `rss` | Baseline and maximum sampled sum of process RSS in MiB, plus sample and miss counts |

For RSS on macOS and Linux, the probe asks the dedicated browser for its process IDs and requests only those rows from `ps` about every 100 ms. Incomplete samples are ignored. Unsupported or unavailable measurements yield `null`. This sum includes browser and graphics overhead, can count shared pages multiple times, and can miss short peaks or unlisted processes. It cannot isolate the solver, GPU allocations or WASM memory.

The probe observes the existing worker messages and the workbench's engine-status write. It does not modify application files, worker payloads or results. Treat these observations as diagnostic samples. Use the same browser, machine load, input hashes and build for repeats, and compare several repetitions before setting a performance target.

## Baseline on 26 December 2026

One pass on macOS arm64, Chromium 159.0.8154.6, default sizes and a 30-second phase timeout. This used the previously built workbench before changes to grid and explorer rendering. The SHA-256 of its `index.html` was `6de3e1674e71556c2a49041749c92456918ed60a890de45c34d55cadf047205e`. Times are in milliseconds. RSS columns give the largest sample for the dedicated browser processes.

| Runs | Action | Elapsed | Engine | Apply DOM | Max timer delay | Longest task | Style | RSS MiB | Design |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 24 | Import | 498.5 | 38.6 | 47.1 | 144.1 | 144.0 | 16.2 | 1746.9 | Incomplete |
| 24 | Solve | 306.0 | 34.0 | 33.9 | 290.0 | 223.0 | 33.3 | 1843.0 | Incomplete |
| 160 | Import | 715.6 | 99.9 | 90.2 | 296.6 | 310.0 | 34.7 | 1797.3 | Incomplete |
| 160 | Solve | 391.5 | 87.0 | 130.8 | 375.5 | 259.7 | 148.3 | 1966.4 | Incomplete |
| 640 | Import | 843.2 | 342.8 | 238.3 | 297.5 | 252.0 | 105.5 | 1894.5 | Fail |
| 640 | Solve | 1539.9 | 317.8 | 457.8 | 856.0 | 507.0 | 668.8 | 2304.8 | Fail |

On 640 runs **Solve** returned from the worker after 644.2 ms. Applying the result and switching to the Results workspace took a further 457.8 ms from the status write, followed by 396.8 ms to the second frame. Chromium recorded 19 layouts and 76.7 ms in layout. Style recalculation contributed more time than layout in this trial. A separate CPU profile identified the workspace switch and repeated explorer rebuilds as places to examine.

Stopping the 640-run import removed the dialog in 3.8 ms. The host observed worker closure 336.6 ms after issuing the click. The second frame arrived 593.7 ms after the page received the click. The saved project and autosave matched their originals. A separate 1 ms deadline test returned exit code 1 and identified the startup timeout.

## Refreshing an unchanged large model

The repeat solve previously built the geometry tables, replaced the project tree and applied old cases before rebuilding the new ones. For 200 or more runs the workbench now keeps runs and points only when the network snapshot is identical and neither grid has received an edit. Even rejected input invalidates the snapshot. The project tree refreshes just its case group when the displayed model entries are unchanged and there is no filter. A different system, filter or label forces a redraw. The workbench switches visible dock content before resetting scroll positions and discards previous cases before painting the new bundle.

The comparison used the same probe on the build at `ead6034` and a build with the receiver review and refresh changes, before the history-panel timing fix below. It used separate output directories with `--runs 24,640 --repeat 3`. All 18 trial groups completed, including six cancellation checks. The table gives medians of three runs per build for **Solve** after import, with the same generated inputs and Chromium on macOS arm64. Timings are in ms. RSS is the sum of process samples in MiB.

| Runs | Build | Elapsed | Engine | Apply DOM | Recalculate style | Longest task | Timer delay | Peak sampled RSS |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 24 | Previous | 282 | 34 | 34 | 33 | 199 | 266 | 1,848 |
| 24 | Updated | 278 | 34 | 30 | 27 | 204 | 262 | 1,843 |
| 640 | Previous | 1,538 | 316 | 459 | 669 | 508 | 854 | 2,297 |
| 640 | Updated | 1,247 | 315 | 244 | 492 | 309 | 594 | 2,099 |

The large solve took 19% less elapsed time. The 24-run design remained incomplete because shared hydraulic pressure masks a change in the specified pressure. The 640-run design still failed. Its computed stress ratio was 0.895386, but its certified upper bound of 1.078825 exceeded the project limit of 0.900. It also exceeded the recommended support spans. The largest timer delay still exceeded half a second. SwiftShader and a synthetic line do not establish hardware requirements for an industrial project. Timing excludes the user's next action. Across runs, memory samples may include shared pages counted more than once.

Run `node --test tests/large-refresh.test.mjs` from `web` to check table identity on a repeat solve, saved results, invalid input recovery, tags, undo and redo, search filters and replacement by another model with the same run count.

The 200-run regression checks that consecutive solved files are identical. The first JSON import differs from the subsequent save in import metadata and the representation of zero minor loss. The generator omits K and the normalized network supplies zero on Solve. The test checks the full evaluation with only this optional value made explicit.

### History during an automatic recalculation

Opening the edit log between a field change and the scheduled evaluation used to close it as soon as the calculation started. The journal now stays open if the edit is rejected and refreshes after the engine accepts the new revision. If the user switches to another tab, the workbench respects that choice. Explicit **Solve** still navigates to Results. Two tests in `tests/history-ui.test.mjs` open the log in the same task as the edit to exercise this timing reliably.

### Recalculation and review panels

On large layouts a control changing visibility, selection or pressed state could make the browser reconsider styles across both grids. The application now updates the workbench's layout classes when it opens or closes a review or changes isolation. The same code that sets panel visibility sets the corresponding class before focus moves or the viewer reads panel sizes. No solver or design criteria changed.

The run below used the same 640-run synthetic line in two isolated production builds on macOS arm64 with Chromium 159, software rendering and a fresh browser per run. The starting build was `73c89c0`. Values are medians of three repetitions. Run the following once for each build with separate output directories.

```sh
cd web
node tests/plant-workbench.mjs --runs 640 --repeat 3 --timeout-ms 30000 --out /tmp/plant-layout-results
node --test tests/plant-edit-refresh.test.mjs tests/large-refresh.test.mjs
```

| Measurement | Starting build | Targeted layout updates |
|---|---:|---:|
| Import, end to end (ms) | 864.9 | 816.4 |
| Repeat Solve, end to end (ms) | 1,290.9 | 998.8 |
| Reported Solve engine time (ms) | 316.8 | 315.9 |
| Style recalculation during Solve (ms) | 512.6 | 188.1 |
| Longest Solve frame gap (ms) | 559.6 | 306.2 |
| Longest Solve task (ms) | 325 | 264 |
| Peak sampled browser RSS during Solve (MiB) | 2,104.5 | 2,093.7 |

Repeat Solve took about 23% less elapsed time on this machine. The renderer still paused for about 0.3 s. The memory difference is too small to establish an improvement. The probe sums browser processes and may double-count shared memory. All six complete runs preserved the failing design verdict and all six cancellations restored the starting model. A separate 240-run edit exercises selection, tree filtering, scroll position, persistence, undo and isolation. These runs do not measure native contact time, total system memory or hardware GPU performance.

### Entering Results from an input table

Opening a results grid used to reset the inspector scroll position while the old grid was still visible. The tab switch now hides the outgoing table first and performs a single scroll reset. Switching grids within Results still resets the scroll and selects the appropriate display mode.

A separate set of alternating browser runs used the same generated 640-run network, three complete runs and three cancellation checks per build on macOS arm64, Chromium 159. Each pair used the same workbench snapshot apart from the tab transition. The table shows medians. Timings can overlap.

| Measurement | Earlier layout | Deferred reset |
|---|---:|---:|
| Solve layouts | 15 | 14 |
| Solve style recalculation (ms) | 193.0 | 162.4 |
| Solve DOM update (ms) | 232.0 | 214.2 |
| Solve elapsed (ms) | 1023.9 | 1005.6 |
| Import elapsed (ms) | 821.7 | 851.6 |

All three trials saved one layout. Solve elapsed ranged from 931.2 to 1131.5 ms on the new build. The timings are too variable for an overall speed claim. Every cancellation preserved the project. The example retained its failing engineering verdict.

Run the browser probe above against separate builds. The regression in `web/tests/plant-edit-refresh.test.mjs` observes the visibility of both tabs at each scroll reset for stress, hydraulic, pump and report views. It also checks the saved project after all four transitions.
