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

## Filtering a 640-run draft

From `web`, run `node tests/worksheet-filter.mjs` with the local WASM and
Chromium installed. The probe uses the synthetic 640-run line with eight
rests. Both versions keep the last schedule. The control disables only
the early return on an unchanged draft and line assignment. Both check for
a changed model before returning. A different edit or assignment map
requires a fresh schedule.

On macOS arm64 (Node 26.13.1, Chromium 159.0.8154.6), one excluded warm-up
pair and five alternating measured pairs gave these medians.

| Synchronous work | Recompute | Reuse |
|---|---:|---:|
| Open, paste 640 tags and switch to the schedule | 22.1 ms | 22.0 ms |
| Six filter inputs from C through CW-001, summed | 18.2 ms | 5.5 ms |

No long tasks overlapped those intervals. The timings include DOM updates and
exclude later paint, frame waits and checks. They measure worksheet work only.
In three separate pairs with forced collection, the median V8 heap increase
on opening was 553,376 vs 552,648 bytes. This does not establish a memory
saving or measure peak RSS or WASM memory.

All ten trials produced identical displayed row states and the same
151,698-byte CSV after undo, including rows outside the active filter.
Export of pending edits stayed blocked. The unit tests also exercise stale
models and replacement of either map.

## Reopening a project with saved results

A live import recomputes the network. A file written by the workbench may
also carry a long report and evaluation. The live path now parses it once
in JS and excludes those two fields from the text sent to the solver when
the original encoding can be reproduced exactly. Arbitrary number tokens
such as `1e400` or `7000.0` must still reach the existing input checks.
Legacy node conversion and removal of drawing declarations remain separate
transformations. The original file still supplies the notes, drawings and
static preview with its calculation record.

Build the control at `04fc19c` and the candidate with identical WASM and
dependencies. Keep the two production output directories separate. From
`web/` in the candidate run

```sh
node tests/saved-reopen.mjs --control /path/to/control/dist --optimized dist --rounds 3 --memory > reopen.json
```

The probe generates two public synthetic lines with eight rests. It
compares worker output against a fresh inputs-only solve, checks the saved
calculation record and compares saved project digests. It alternates order
after a warm-up pair, with a fresh browser context per import. Memory
instrumentation runs in a separate pair. Use `--smoke` for a single timed
pair without warm-up. The JSON includes individual samples and build hashes.

26 December 2026, macOS arm64, Node 26.13.1, headless Chromium 159.0.8154.6
with SwiftShader. Each cell gives control → candidate. Times are medians
in ms over three measured pairs per line.

| Runs × conditions | Input to WASM (bytes) | Worker WASM memory (MiB) | Import solve | Solving to receipt | Change to title update | Largest frame gap |
|---|---:|---:|---:|---:|---:|---:|
| 240 × 2 | 2,141,527 → 82,619 | 14.125 → 13.5 | 151.5 → 146.1 | 156.5 → 151.2 | 457.4 → 450.6 | 212.7 → 215.8 |
| 120 × 5 | 2,482,069 → 41,804 | 16.3125 → 14 | 197.1 → 190.3 | 202.8 → 196.1 | 473.9 → 473.7 | 201.0 → 204.2 |

All 20 reopens agreed, including the failing and incomplete verdicts.
Memory is linear memory at worker response time. Peak process RSS and
JS heap savings remain unmeasured here. The solve time includes import
and normalization. The title update measures DOM publication before paint.
Both builds still recorded nine main-thread long tasks per line over three
timed imports (maximum 111 → 110 ms and 120 → 105 ms respectively). These
samples show a smaller solver input and memory footprint. They do not
establish a perceptible improvement in time to display or responsiveness.

### Rebuilding the incoming scene once

For the next comparison, build `03de38c` as control and use the same
reopen command with `--rounds 5 --memory`. The probe records the number
of scene builds from file selection to the second animation frame. A fresh
project now clears any vessel nozzle drawings during the incoming scene
build. Recalculating the current model retains the drawings. The browser
test opens two projects with the same node IDs and checks both transitions.

The 26 December run used the same browser and host as above. All 28
imports, including warm-ups and memory passes, reproduced the calculation
and resaved project. Each timed import went from two scene builds to one.
Times are medians in ms over five measured pairs.

| Runs × conditions | Receipt to title update | Change to title update | Change to second frame | Largest frame gap |
|---|---:|---:|---:|---:|
| 240 × 2 | 107.0 → 80.1 | 448.3 → 424.8 | 511.6 → 548.4 | 215.7 → 207.1 |
| 120 × 5 | 81.3 → 55.7 | 469.3 → 444.5 | 576.7 → 569.1 | 202.1 → 202.6 |

This removes work before the DOM update. It leaves worker linear memory
unchanged at 13.5 and 14 MiB. Both versions recorded 15 main-thread long
tasks per model. The longest rose from 110 and 111 ms respectively to 126 ms.
The second frame arrived later for the 240-run case. No consistent benefit
in frame latency or peak browser memory has been established.

## Opening a project with the Markdown preview closed

The workstation now renders the Markdown preview on opening its panel and
releases the generated table cells on close. Copy and download read the
current report directly. An open panel tracks title-block edits and is
cleared immediately when the model needs a new solve.

Build the control at `b00995b` and the updated workbench with the same
WASM file. From `web/` run the following with local Chromium.

```sh
node tests/saved-reopen.mjs --control /path/to/control/dist --optimized dist --report --rounds 3 --memory > reopen-report.json
node --test tests/markdown-preview.test.mjs
```

The optional report check uses a 640-run line with two conditions and a
120-run line with five. Each import downloads Markdown with the panel closed
and inspects the rendered HTML after opening. Those actions take place after
the second animation frame and after any memory measurements. The probe
compares the hashes of the Markdown, HTML, saved project and calculation,
and verifies the new build starts with zero descendants in the preview.

All 20 imports on 26 December passed these comparisons, including the
warm-up and separate memory passes. Chromium 159.0.8154.6 used software
rendering. Each timed import built one scene. Values below are medians
over three alternating pairs. Receipt means the page received the worker
response. Publication means the title changed in the DOM.

| Runs × conditions | Closed preview elements | Receipt to publication (ms) | Selection to publication (ms) | Selection to second frame (ms) | Largest frame gap (ms) |
|---|---:|---:|---:|---:|---:|
| 640 × 2 | 65,770 → 0 | 180.1 → 142.1 | 750.5 → 715.1 | 805.1 → 808.7 | 271.1 → 248.2 |
| 120 × 5 | 22,513 → 0 | 55.7 → 42.2 | 442.8 → 432.6 | 574.9 → 563.9 | 201.2 → 201.5 |

The longest main-thread tasks were 198 → 200 ms and 142 → 133 ms.
Worker linear memory after import stayed at 29.69 and 14 MiB respectively.
One separate post-collection main JS heap sample per build gave 15.77 →
15.45 MiB and 10.89 → 10.88 MiB. That measurement excludes much of the
browser's native DOM storage. Peak process memory and consistent gains in
frame latency remain unproven. Opening the preview still incurs its full
rendering cost.

## Check the first Line interaction

Run the same production build twice to establish local variation, then
substitute the candidate build for the second path. Run on an otherwise idle
host with the identical WASM and local browser in both builds. From `web/` run

```sh
node tests/saved-reopen.mjs --control dist --optimized dist --rounds 3 --report --line --memory > reopen.json
```

The `--line` probe starts after the saved-file and optional report checks.
It opens the closed dock using the Line button. `lineOpen` measures the
synchronous handler, and `lineSecondFrame` runs from the same click through
the second animation frame. Both are in milliseconds. The probe rejects
an unopened grid or missing rows and compares a digest of both table bodies
plus the current values of all inputs and selectors across both builds.
The tab opening is measured separately from file loading and heap sampling.

For each timed import, pair `samples[build][i].mainLongTasks` with
`longTaskStartOffsets` by index. Each pair gives the entire observed task
duration and start offset in milliseconds from the file change. Both lists
are null without browser support. A long task can cross the worker receipt
or DOM publication timestamp. These observations cannot attribute the
entire task to a single function. The two frames are a responsiveness probe,
not a measurement of when a physical monitor displays pixels.

### Rejected experiments

Two local experiments on the synthetic 640-run line with two conditions
illustrate why earlier DOM publication alone is inadequate. Each comparison
used three alternating timed pairs plus separate warm-up and memory pairs
on Chromium 159 with software rendering. All timings below are medians in ms.

| Experimental change | Receipt to publication | Selection to second frame | Click Line to second frame |
|---|---:|---:|---:|
| Replace the explorer in one fragment and skip the scroll read | 142.5 → 103.4 | 769.1 → 810.4 | 250.6 → 249.1 |
| Also defer both input tables while the dock is closed | 141.6 → 61.8 | 767.0 → 784.3 | 249.0 → 304.7 |

The second experiment removed 39,694 elements before opening Line.
It left the worker's final linear memory at 31,129,600 bytes and increased
the first Line opening time. Neither experiment improved the second-frame
measurement on the large line. Both production changes were discarded.
The new probe and the regression checks for project selection, filtering,
focus and scroll remain available.

A repeat of the explorer-only trial with offset recording reproduced the
second-frame delay on 640 runs (772.3 → 806.9 ms). In all six timed imports
the first overlapping task lasted 197–202 ms but began 192.3–196.5 ms
**before** the file change. Only 4.6–5.9 ms of that task followed the
change. This interval includes the automated file handoff. Treating the
entire duration as work performed by the importer would overstate the
stall. Later tasks also exceeded 100 ms. Measure physical file selection
and browser rendering separately before drawing conclusions about plant use.

## Check selection after reopening

From `web/`, compare two production builds of the workbench with the same WASM.

```sh
node tests/saved-reopen.mjs --control /tmp/control/dist --optimized dist --report --memory --line --select --rounds 5
```

After opening Line, the probe uses the quick selector to pick the last
run, pick N2 and clear the selection. For each change it measures the
synchronous handler and the time through the second animation frame,
then verifies the highlight and pressed state of every row across grids.
The validation scan is outside both timers. Memory samples and long tasks
here describe reopening only, before these selections.

A trial against ef16ab7 limited accessible button writes to changed
highlights. Two batches with three and five timed pairs used Chromium
159.0.8154.6 with software rendering on macOS arm64. Each batch had
separate warm-up and memory pairs for each line. These are pooled medians
in ms over the eight timed samples per build and size.

| Runs × conditions | Change to second frame on import | First Line to second frame | Three synchronous handlers, total | Pick last run to second frame | Pick N2 to second frame | Clear to second frame |
|---|---:|---:|---:|---:|---:|---:|
| 640 × 2 | 771.15 → 767.75 | 250.60 → 250.05 | 240.40 → 237.30 | 151.55 → 151.20 | 150.30 → 148.50 | 132.55 → 162.60 |
| 120 × 5 | 561.65 → 566.25 | 134.70 → 133.45 | 51.00 → 50.55 | 127.10 → 127.50 | 35.15 → 37.90 | 195.50 → 182.40 |

All 48 imports reproduced the worker result, saved project, report,
editable line and selection checks. The 640-run case retained 29.69 MiB
of WASM linear memory and 15.44–15.45 MiB of sampled JS heap. The eight
timed imports per build still overlapped 24 long tasks per build.
Unchanged rows now avoid repeated accessibility mutations. The timings
do not establish a visible speedup. In particular, clearing selection
on the larger line took longer through the second frame in both batches
despite slightly less synchronous work. Keep that interaction in future
comparisons.

### Skip layout reads in hidden grids

With the same command and environment as above, compare 23b1def against
a build that checks for a hidden ancestor before reading a row's
`offsetParent`. The normal scroll path still runs in a visible table.
The five timed pairs per size, a warm-up pair and a separate memory pair
passed all project, report and selection checks (28 imports).

| Runs × conditions | Last run handler | N2 handler | Three handlers, total | Last run to second frame | N2 to second frame | Clear to second frame |
|---|---:|---:|---:|---:|---:|---:|
| 640 × 2 | 85.1 → 79.9 | 118.5 → 111.1 | 236.6 → 223.6 | 150.4 → 138.6 | 144.0 → 135.7 | 145.4 → 161.9 |
| 120 × 5 | 19.5 → 18.8 | 24.3 → 22.8 | 50.6 → 48.4 | 126.4 → 123.6 | 35.0 → 34.3 | 194.9 → 184.6 |

Times are medians in milliseconds. On the larger model, all five N2
handlers finished in 110.8–111.6 ms compared with 117.8–119.1 ms in the
control. Clearing the selection still varied from 132.9 to 164.5 ms to
the second frame (131.0–164.1 ms in the control). The handler itself took
32.9 vs 33.0 ms. Clearing has no selected row to measure. The median
regression in frame time remains open. The larger import still overlapped
15 long tasks per build across the five timed samples, with 29.69 MiB of
WASM memory and 15.45 MiB of main JS heap on the separate memory pair.

## Reuse the parsed project in the import worker

On 27 December 2026 the worker was changed to take the import notes and
title block from the parsed source. Live calculation still replaces
the old results. A static preview still checks the original record.
This removes a second parse of the whole project after calculation.

Build the control at `140e942` and the candidate with the same release
WASM (SHA-256 prefix `e3b2497064b3`). Run the candidate's
`tests/saved-reopen.mjs` command above with three rounds and `--memory`,
without the optional report or line views. The separate instrumentation
pair counts exact matches to the file text passed to `JSON.parse`.
Timing pairs run without this instrumentation.

Medians in milliseconds on macOS arm64, Chromium 159.0.8154.6 with
SwiftShader, Node 26.13.1. Each pair lists control → candidate.

| Runs × conditions | Full parses | Solving to receipt | Change to title | Change to second frame | Largest frame gap | Long tasks, count and longest (ms) |
|---|---:|---:|---:|---:|---:|---:|
| 240 × 2 | 2 → 1 | 149.6 → 148.7 | 411.7 → 409.2 | 514.8 → 519.0 | 210.8 → 213.0 | 9 (108) → 9 (111) |
| 120 × 5 | 2 → 1 | 196.2 → 194.6 | 428.9 → 429.6 | 547.3 → 564.1 | 203.6 → 200.8 | 6 (132) → 6 (138) |

All 20 opens preserved the worker replies and saved project digests,
including the failing and incomplete verdicts. Worker linear memory
at reply stayed at 13.5 and 14 MiB respectively. Main page JS heap
after collection differed by less than 2 KiB between builds per fixture.
The instrumented process holds the original text for comparison, so
`workerHeapMaxBytes` is null. Neither peak worker heap nor process RSS
can be inferred from these readings. This removes duplicate work.
The second frame was later on both lines and the long tasks remain.

## Form the envelope of several conditions

The stress solver used a fresh linear search for every edge in every
condition. For unique IDs it now checks the row at the same position
first. The existing per-condition range maps detect duplicates. When
a row is missing, reordered or ambiguous, the original lookup preserves
first-match semantics. This changes neither range construction nor the
order in which the solver compares conditions.

To measure only `envelope_conditions`, run this command on the candidate.
In a second copy, keep the benchmark in `lib.rs` and use `check.rs` from
control `24150aa`. Use the same release profile in each copy.

```sh
cargo test --offline -p piping-stress --release --lib bench_condition_envelope -- --ignored --nocapture --test-threads=1
```

The benchmark builds synthetic DN150 lines with eight rests and prescribed
conditions. It prepares the static solutions and sustained floors outside
the timed interval. Each process alternates normal row order with reversed
rows in the other conditions. Two warm-up pairs precede 21 timed pairs.
The test restores the input order of the source tables for comparison
and checks the full result each time. The printed fingerprint allows
comparison between processes. It is a regression check only.

On 27 December 2026 on macOS arm64, the two release test binaries ran
in control, candidate, candidate, control order with one test thread.
These are medians of 42 samples per cell, in microseconds.

| Runs × conditions | Other conditions | Control | Candidate | Result fingerprint |
|---|---|---:|---:|---|
| 120 × 5 | Aligned | 809.5 | 794.5 | d0676c7d2510b7ff |
| 120 × 5 | Reversed | 809.9 | 799.1 | d0676c7d2510b7ff |
| 640 × 2 | Aligned | 933.6 | 803.6 | bd74cde2b1c11230 |
| 640 × 2 | Reversed | 932.9 | 845.0 | bd74cde2b1c11230 |

Maximum process RSS from `/usr/bin/time -l` was 38.7–40.5 MB for the
control and 38.8–38.9 MB for the candidate, including model preparation,
both sizes and verification. These ranges overlap.

For a complete solve, build each checkout with `wasm-pack build crates/piping-wasm
--target web --out-dir /absolute/path/to/output` in release mode. Keep the two
outputs separate, then run from the candidate root.

```sh
node web/tests/condition-envelope.mjs /absolute/path/to/control /absolute/path/to/candidate
```

Node 26.13.1, same host, no concurrent test suite. For each model the
script warms each module once, then alternates the order over five timed
pairs. The clock includes the JSON call. It excludes fixture creation,
response parsing and comparison. Each of the 48 replies was checked against
the first reply for its model, including warnings and a converged stress
solution. All four examples were infeasible, as in the control.

| Model × conditions | Control median (ms) | Candidate median (ms) | Linear memory after model, both builds (bytes) |
|---|---:|---:|---:|
| 24, nonsequential IDs × 3 | 43.73 | 43.86 | 3,604,480 |
| 23, branch header × 2 | 95.70 | 96.96 | 3,604,480 |
| 120 × 5 | 151.91 | 150.38 | 14,680,064 |
| 640 × 2 | 279.89 | 279.39 | 31,326,208 |

The modules are reused in table order, so memory includes earlier growth.
The isolated envelope improved most for the longer line. Whole-solve
differences were small in either direction and do not demonstrate a general
speedup. Browser responsiveness and larger operating plants remain open.

## Preview a group translation

A preview now indexes final point positions once for groups of at least
32 changed points in models of at least 128 nodes. A nearby cell is only
a candidate. The distance check still uses the same 1 µm limit and the
first conflict in model order wins. Unsafe integer cell coordinates use
the original scan. The preview reuses the existing coordinate cells while
typing and empties the table on an invalid edit. No index survives the
preview.

From `web/`, compare the baseline source with this build. The second
command runs outside the browser. Then run the same workbench script
separately on each production build with the same release WASM, local
Chromium and test files. Keep other tests and builds idle.

```sh
git show db1756d:web/src/group-transform.ts > /tmp/group-control.ts
node --single-threaded tests/group-transform-scale.mjs /tmp/group-control.ts
npm run build
GROUP_RUNS=640 node --test --test-isolation=none tests/group-transform-workbench.mjs
GROUP_RUNS=1800 node --test --test-isolation=none tests/group-transform-workbench.mjs
```

On 27 December 2026, Node 26.13.1 compared seven alternating pairs after
two warm-ups. The harness checks deep equality of previews and unchanged
inputs. Another 76 comparisons gave identical answers including 54
rejections. Counts of Math.hypot calls come from separate untimed runs.

| Selection | Median before / after (ms) | Calls before / after |
|---|---:|---:|
| 120 runs | 3.548 / 2.616 | 15,361 / 15,361 |
| One run of 640 | 3.622 / 3.309 | 2,570 / 2,570 |
| 640 runs | 15.841 / 3.948 | 414,721 / 4,481 |
| 640 runs with turns | 17.861 / 4.814 | 414,721 / 4,481 |
| 1,800 runs | 69.900 / 10.738 | 3,254,401 / 12,601 |

The first two rows use the same search in both builds. Treat those
differences as timing variation.

The browser test starts with a line derived from the public pressure tee
and translates all nodes. It measures the input event from capture through
bubbling, then separately to the second animation callback. The latter is
a responsiveness proxy, including other work in the page. Each build gets
two warm-ups and seven timed edits in Chromium 159.0.8154.6 with SwiftShader.
The order was control first at 640, candidate first at 1,800 and on the
640 repeat. Each cell gives control / candidate.

| Runs | Median input (ms) | Median to frame 2 (ms) | Overlapping long tasks | Preview page heap (MiB) |
|---|---:|---:|---:|---:|
| 640 | 13.4 / 3.8 | 178.9 / 177.3 | 0 / 0 | 23.4 / 27.5 |
| 1,800 | 90.0 / 10.4 | 334.4 / 333.3 | 7 / 0 | 46.6 / 49.2 |
| 640 repeat | 13.3 / 3.7 | 176.5 / 179.4 | 0 / 0 | 23.2 / 27.5 |

The longest overlap at 1,800 was 144.8 ms. The browser reported no long
task overlapping those seven edits after indexing. Frame latency remains
high. At 1,800 the full Apply took 2,722 / 2,724 ms and Undo took
2,263 / 2,175 ms, one sample per build. Page heap snapshots after preview
were higher on the candidate. They depend on garbage collection and
exclude workers and graphics. They cannot establish a peak or a memory
saving. The JSON includes each timing, hashes and four memory samples.

All displayed coordinates, the translated model, autosave and undo were
checked. The input, SVG paths, saved network digests and design verdicts
agreed across builds. Both solves converged and both designs still failed
their checks. Performance measurements do not qualify a plant design.

## Keep the view behind the group dialog

The group transform uses its own drawing. After the main 3D view settles,
the viewer can keep its last frame behind that modal for selections of at
least 32 runs. Active playback, deformation animation, camera changes,
navigation timing, measurement, movement and split views still redraw.
The frame belongs to that open dialog. Scene changes, recoloring, resizing,
export or context restoration require a fresh draw. Closing the dialog
resumes normal rendering.

Repeat the group translation procedure with the same script and helper on
both builds. The control is 7578fb7 with indexed previews. Set
`GROUP_GL=control` there and `GROUP_GL=held` on the candidate. Outside
the timed edits, the script counts real scene draw calls across four frames
in the dialog and again after Apply. The lifecycle test also checks canvas
pixels after a resize and WebGL context loss and restoration, then presses
Escape and checks that drawing resumes without a model change.

```sh
GROUP_GL=held GROUP_RUNS=1800 node --test --test-isolation=none tests/group-transform-workbench.mjs
node --test tests/group-frame-ui.test.mjs
```

Same Chromium and seven-edit method as above, 27 December 2026.
Numbers in each cell are control / candidate.

| Runs | Median input to second callback (ms) | Scene draws in dialog | Scene draws after Apply | Heap after preview (MiB) |
|---|---:|---:|---:|---:|
| 640 | 179.2 / 107.4 | 24 / 0 | 24 / 24 | 27.6 / 30.8 |
| 640 repeat | 179.1 / 112.0 | 24 / 0 | 24 / 24 | 27.4 / 27.4 |
| 1,800 | 326.4 / 198.7 | 16 / 0 | 16 / 16 | 68.8 / 39.8 |
| 1,800 repeat | 333.3 / 199.0 | 16 / 0 | 16 / 16 | 39.8 / 39.7 |

The two 1,800-run pairs reverse the execution order. There were no
overlapping long tasks. The SVG paths, network digests, verdicts and WASM
hash agreed. These results measure a software renderer. A visible delay
remains, and these samples cannot establish an improvement in memory
use, solver cost or hardware GPU performance.

## Index members for operating ranges

For each pair of conditions the older range check searched all members
of the first frame for each run. The new check groups members by run
once per first condition and reuses that index for the remaining pairs.
A run sees its members in their original order even when the members of
two runs are interleaved. Force tables borrow the solved end actions.
Mesh compatibility checks, sustained stress floors and tie rules are
unchanged.

On 27 December 2026 on macOS arm64, release builds used control
`8498520` and the same sources with the range index and borrowed actions.
Run the [envelope benchmark](#form-the-envelope-of-several-conditions)
with the current test harness in both copies. Only `check.rs` differs.
Run the two executables in control, indexed, indexed, control order.
Each cell below contains the two medians in ms for the isolated envelope,
21 measurements per process after warm-up. The fingerprint is shared by
both binaries and both row orders.

| Runs × conditions | Control aligned | Indexed aligned | Control reversed | Indexed reversed | Result |
|---|---:|---:|---:|---:|---|
| 120 × 5 | 0.792 / 0.792 | 0.553 / 0.556 | 0.799 / 0.797 | 0.555 / 0.560 | d0676c7d2510b7ff |
| 640 × 2 | 0.834 / 0.794 | 0.583 / 0.572 | 0.865 / 0.830 | 0.616 / 0.612 | bd74cde2b1c11230 |
| 640 × 5 | 6.200 / 6.165 | 3.670 / 3.598 | 6.537 / 6.515 | 4.029 / 3.956 | 8f1fdaae86a10b60 |
| 1,800 × 2 | 4.962 / 4.958 | 2.148 / 2.154 | 5.492 / 5.432 | 2.668 / 2.590 | d1b1bc3791a1503e |

On the last line 3,240,000 membership comparisons become 1,800 insertions
and 1,800 visits. These are operation counts for a line with one member
per run. Peak process RSS including preparation of all four models was
91.47 and 81.87 MB for control, 82.03 and 113.15 MB for indexed, from
`/usr/bin/time -l`. These observations do not show a memory saving.

Build the two WebAssembly directories as above. An external process
tracks which module, model, iteration and phase is in progress. The
default timeout is 30 s for startup and for each solve and comparison.
Exit 124 means that a phase exceeded the chosen time budget. The phase
includes any delay in receiving the progress message. A rejected solve
or unequal result instead fails the test. Neither outcome establishes a
timing for that model.

```sh
node --test web/tests/condition-envelope-scale.test.mjs
node web/tests/condition-envelope-scale.mjs /absolute/path/to/control /absolute/path/to/candidate --timeout-ms 30000
```

Node 26.13.1, one warm-up and five alternating timed pairs per model.
All 72 full responses matched the corresponding first response. All
stress solves converged and all designs remained infeasible. Memory
reports the linear memory length after each fixture in the same module.

| Runs × conditions | Control ms | Indexed ms | Bytes in either module |
|---|---:|---:|---:|
| 24 × 3, sparse IDs | 43.79 | 44.39 | 3,604,480 |
| 23 × 2, header | 97.48 | 97.43 | 3,604,480 |
| 120 × 5 | 150.67 | 150.77 | 14,680,064 |
| 640 × 2 | 280.08 | 279.99 | 31,326,208 |
| 640 × 5 | 677.62 | 676.69 | 63,111,168 |
| 1,800 × 2 | 878.75 | 877.17 | 92,667,904 |

The isolated improvement is visible in the native envelope. Differences
in whole-solve medians are small compared with the variation between
runs. These synthetic networks leave full plant performance open.

## Compare the two sustained contact solutions

When a converged operating state can supply the bearing pattern, the
nonlinear solver runs both the sustained case with that pattern held and
the sustained case free to settle from installation. Both must run even
when their final patterns agree. The fast path now moves the original
linear reference displacement and compliance matrix between those two
solves. The private pair owns one input. Only the starting contact state,
hold and settling controls change. No matrix is retained between
conditions, analyses or edits.

Each state builds its own nonlinear system, checks contact residuals,
replays the accepted state, looks for other equilibria and computes its
own certificate when requested. Corrections to a trial system stay local.
Bilinear stops, previous-step histories and fallback probe condensation
retain independent preparations. A failed installed solve still counts
as a failure to establish the installed state.

A temporary profile of the original fast path compared all 600 doubles
of the two reference arrays and the node order per pair. The arrays agreed
bit for bit. In three serial release runs of five samples per size, median
repeated preparation took 13.63 ms of 233.12 ms for 640 pipes and 42.50 ms
of 703.49 ms for 1,800. This measures the isolated cost. The following
whole-solve benchmark excludes that profiling instrumentation.

### Reproduce the comparison

Use two clean copies with identical dependencies and the benchmark in
`crates/piping-stress/src/lib.rs`. In the control copy use `check.rs`
and `support_contact.rs` from `fcb3bc7`. Build both with
`cargo test --offline -j 2 -p piping-stress --release --lib --no-run`.
Set `CONTROL` and `CANDIDATE` to the respective test executables and run
in a shell on macOS.

```sh
out=$(mktemp -d)
for n in 640 1800; do
  for run in old1 new1 new2 old2 new3 old3 old4 new4; do
    case "$run" in old*) bin=$CONTROL ;; new*) bin=$CANDIDATE ;; esac
    folder="$out/$n-$run"
    mkdir "$folder" || exit 1
    STRESS_BENCH_DIR="$folder" /usr/bin/time -l "$bin" "tests::bench_sus_$n" \
      --exact --ignored --nocapture --test-threads=1 || exit 1
    cmp "$out/$n-old1/stress-$n.json" "$folder/stress-$n.json" || exit 1
  done
done
```

Each process warms up once and records five complete `solve_stress`
calls in nanoseconds for the same two-pressure DN150 line with eight
frictional rests. Results must equal the warm-up, including reactions,
movements, stress ranges and verdicts. Timing excludes equality checks,
model construction and serialization. Maximum RSS includes all of those
steps and two live results. The pre-existing
[WASM comparison](#index-members-for-operating-ranges) adds
hydraulics and the JSON boundary, with an independent timeout.

On this macOS host, all eight saved results per size matched byte for
byte. Every solve converged and the design still failed its limits.
Medians pool 20 timed solves per build and size. RSS is the range of
process peaks in decimal MB.

| Pipes | Original ms | Shared reference ms | Time saved | Original RSS | Shared RSS |
|---:|---:|---:|---:|---:|---:|
| 640 | 232.53 | 219.59 | 5.6% | 36.88–37.14 | 37.03–55.89 |
| 1,800 | 706.43 | 662.67 | 6.2% | 91.70–131.19 | 86.47–131.30 |

The measurements do not establish a memory saving. On 640 pipes one
candidate process reached 55.89 MB. Keep monitoring peak memory separately
from elapsed time.

From the repository root, use the same release WASM directories for
`node web/tests/sustained-reference.mjs CONTROL_DIR CANDIDATE_DIR`.
It compares complete static responses on 22 public networks with
certification requested and disabled. All 44 agreed, including 40 using
contact, eight with distinct held reactions in a condition, four without
convergence and 12 passing. These groups overlap. The regression checks
preservation of results, not their physical accuracy.

The [whole evaluation](#index-members-for-operating-ranges) used Node
26.13.1. The table uses a repeat without concurrent tests, one warm-up
and five alternating timed pairs. Each of 72 replies matched the first
reply for the fixture, including the negative feasibility verdict.
The memory columns measure linear memory after the model, in bytes.

| Pipes × conditions | Original ms | Shared reference ms | Original bytes | Shared bytes |
|---|---:|---:|---:|---:|
| 24 × 3, sparse IDs | 43.87 | 43.95 | 3,604,480 | 3,604,480 |
| 23 × 2, header | 98.13 | 97.09 | 3,604,480 | 3,604,480 |
| 120 × 5 | 150.95 | 143.87 | 14,680,064 | 14,680,064 |
| 640 × 2 | 280.31 | 265.16 | 31,326,208 | 31,326,208 |
| 640 × 5 | 678.60 | 641.19 | 63,111,168 | 63,111,168 |
| 1,800 × 2 | 878.99 | 832.25 | 92,667,904 | 92,667,904 |

On the largest synthetic line this saves 46.74 ms (5.3%) for the full
WASM call. Small models can show no measurable gain. Timing and memory
for operator models and the browser rendering path remain separate.

## Index hydraulic results on reopening and solve

The browser prepares a bundle after a solve and when opening a saved
preview. In both paths it looks up run names and pump curves by edge ID.
The parabolic pump fallback previously searched all runs for each hydraulic
row, even for an ordinary pipe. A line of 3,200 runs with ordered results
needed 5,121,600 ID comparisons. The two pump paths now share one index
built for that bundle when it has hydraulic rows. For older previews with
repeated IDs the first match still supplies the name. This lookup does
not validate duplicate IDs for calculation.

Reproduce from the repository root with Node 26 and the release WASM
built in `web/src/wasm`. Set `before` to the revision without the index.
Only use trusted source revisions. The harness loads both versions of
`types.ts` as local code and uses one WASM build throughout.

```sh
before=f8bba84
dir=$(mktemp -d)
git archive "$before" web/src web/package.json | tar -xf - -C "$dir"
cd web
node tests/normalize-scale.mjs --before "$dir/web/src/types.ts" > "$dir/forward.jsonl"
node tests/normalize-scale.mjs --before "$dir/web/src/types.ts" --reverse > "$dir/reverse.jsonl"
node --test tests/pump-lookup.test.mjs
```

The [probe](../web/tests/normalize-scale.mjs) generates public DN150
lines with eight rests. It starts a fresh Node process for each size and
version. The 30 s watchdog covers startup, solve and checks. A deliberate
`--timeout-ms 1` stops the first child. Each child solves once and times
only `normalizeBundle` on the parsed response, discarding ten warmups.
Every iteration checks the SHA-256 of the complete serialized bundle
outside the timer. The parent compares the model, WASM and result hashes.

Node 26.13.1 on the development host, medians of 15 calls, in milliseconds.
Each cell below reports the original followed by the indexed version, even
in the second sweep when both execution orders were reversed.

| Pipes | Forward (ms) | Reverse (ms) | Peak RSS forward (MiB) | Peak RSS reverse (MiB) | WASM bytes |
|---:|---:|---:|---:|---:|---:|
| 640 | 4.25 → 3.57 | 4.23 → 3.47 | 517.4 → 511.3 | 489.1 → 514.7 | 31,326,208 |
| 1,800 | 14.82 → 8.29 | 14.95 → 7.99 | 712.9 → 716.2 | 688.4 → 700.9 | 94,699,520 |
| 3,200 | 34.87 → 14.60 | 32.66 → 14.99 | 913.8 → 928.1 | 918.2 → 950.9 | 169,279,488 |

The 300 timed and warmup calls all reproduced their expected outputs.
Linear memory was unchanged. Peak RSS includes WASM, the solver, Node
allocation and serialization for the checks. It rose in both large cases
and does not isolate the cost of the index. Another native stress test
was running during the sweeps. These local timings apply only to result
preparation. End-to-end latency also includes calculation, data transfer,
rendering and interaction.

### Separate retained memory from repeated result hashing

Repeat each command with `--memory` to remove all intermediate digests.
The child runs with `--expose-gc`. It records the process peak after
solving, then after 25 preparations and before the only result digest.
The heap delta measures live JS heap after a forced collection at each
end, keeping the parsed input and the final result alive. It can include
runtime caches. It misses temporary allocations that have been collected.

| Pipes | Peak RSS forward (MiB) | Peak RSS reverse (MiB) | Live heap delta forward (MiB) | Live heap delta reverse (MiB) |
|---:|---:|---:|---:|---:|
| 640 | 419.2 → 411.2 | 403.6 → 417.0 | 3.57 → 3.57 | 3.57 → 3.57 |
| 1,800 | 614.9 → 620.6 | 625.9 → 601.9 | 8.71 → 8.72 | 8.71 → 8.72 |
| 3,200 | 730.9 → 786.8 | 744.7 → 746.3 | 15.00 → 15.00 | 14.99 → 15.00 |

These separate runs overlapped browser tests. All result hashes matched
the timing sweeps. At 3,200 pipes both sweeps still showed higher peak
RSS with the index, with very different increments. Budget for the peak
and repeat on the target host. The run index is local to each call.

## Check pipe pairs on large plants

The coupled evaluation compares non-adjacent pipe capsules and checks
the clearance to obstacles. Starting at 64 elements it looks up the first
node of each ID in a map and builds a tree over consecutive ranges of pipe
axes. Each box includes the raw ends and the endpoint obtained by evaluating
the segment at 1. This covers cancellation in the interpolated coordinates.
The box separation, less the two maximum outer radii, bounds every possible
clearance in a pair of ranges. Skip a range only when that bound, rounded
down, exceeds both the current minimum and the requested clearance.
Overlapping boxes and ties still reach the exact test. Unusable bounds or
extreme inputs take the full pair scan.

The traversal preserves the original edge order, the shared-node exclusion
and the two radius subtractions. Obstacle comparisons still run first.
The index is rebuilt per evaluation. Overlapping boxes can still require
quadratic work, as can a list of actual collisions.

### Reproduce the isolated measurement

Build `cargo test --offline --release -p piping-optimize --lib --no-run`
and assign the resulting executable path to `BIN`. On macOS run the
following commands with no concurrent tests. The release probe constructs
the models independently of the web workbench. Each process reports five
timed calls per layout in nanoseconds after warm-up. Compare the minimum
bit patterns across modes and the process peak resident memory separately.

```sh
for mode in scan index index scan index scan scan index
do
  CLEARANCE_MODE=$mode /usr/bin/time -l "$BIN" --ignored --exact clearance::tests::measure_clearance --nocapture --test-threads=1
done
```

Medians in ms on macOS arm64, 27 December 2026, with 20 calls per cell.
The third layout retraces the same segment with a negative screening
threshold solely for timing. This avoids allocating millions of messages.
Positive thresholds and collision order are exercised in the ordinary tests.

| Pipes | Ordered scan | Ordered index | Shuffled scan | Shuffled index | Overlap scan | Overlap index |
|---:|---:|---:|---:|---:|---:|---:|
| 64 | 0.023 | 0.009 | 0.023 | 0.012 | 0.023 | 0.026 |
| 640 | 2.092 | 0.079 | 2.084 | 1.705 | 2.073 | 2.143 |
| 1,800 | 16.442 | 0.262 | 16.548 | 12.702 | 16.506 | 16.893 |
| 3,200 | 53.037 | 0.454 | 53.465 | 25.242 | 53.410 | 52.990 |

Peak RSS across the four processes per mode was 5.91–6.14 MB for the
scan and 6.23–6.26 MB for the index. The extra storage buys little for
overlapping ranges. At 640 and 1,800 pipes the overlapping cases slowed
down by 3.4% and 2.3% respectively.

### Check the full solve

Run `node web/tests/condition-envelope-scale.mjs CONTROL CANDIDATE` with
release wasm-pack directories. The control used the solver from `bf9d10d`.
The parent process stops the child after 30 seconds without progress.
With Node 26.13.1 all 72 full responses matched, including the negative
feasibility verdicts. Each median excludes warm-up and uses five paired
calls. Linear memory after each model was identical across builds.

| Pipes × conditions | Control ms | Indexed ms | WASM bytes |
|---|---:|---:|---:|
| 24 × 3 | 43.29 | 43.51 | 3,604,480 |
| 23 × 2 | 97.45 | 97.89 | 3,604,480 |
| 120 × 5 | 144.22 | 144.43 | 14,680,064 |
| 640 × 2 | 265.56 | 263.58 | 31,326,208 |
| 640 × 5 | 641.82 | 638.20 | 63,111,168 |
| 1,800 × 2 | 831.95 | 814.32 | 92,667,904 |

The largest case took 2.1% less time in this run. The smaller differences
are too small to claim a general speedup. These synthetic cases cannot
establish responsiveness or memory requirements for an operator's plant.

The [Chromium check](../web/tests/large-refresh.test.mjs) shortens E320
by 100 mm in the 640-pipe line. The exported capsule report identifies
exactly E319 and E321, with a negative minimum, before and after another
solve and reopening the saved project. This tests the solver's straight
capsules, including their end caps. Solid fitting, rack and accessory
interferences have separate scope.

## Serialize the workbench evaluation

The successful `evaluate_network_json` response now writes the evaluation
and Markdown directly into the output string. Formerly the intermediate
JSON tree held a second copy of both at once. The network still uses its
original ordering because a changed input snapshot can invalidate an edit
or transfer. Clients must compare the evaluation as JSON. Its object keys
can arrive in a different order after Solve than after Import. Array order,
the network and report text, solver options and calculation record format
are unchanged. A digest of the entire raw WASM reply can change. The
workbench record sorts object keys before hashing.

Build the control at `2b0c1e3` and the candidate in separate checkouts
using `wasm-pack build crates/piping-wasm --target web --out-dir "$OUT"`
with different absolute output directories. From the candidate root, use
those directories as CONTROL and CANDIDATE.

```sh
node web/tests/evaluation-wire-scale.mjs "$CONTROL" "$CANDIDATE"
node web/tests/evaluation-wire-scale.mjs "$CONTROL" "$CANDIDATE" --reverse
node web/tests/condition-envelope-scale.mjs "$CONTROL" "$CANDIDATE" --timeout-ms 30000
node --test web/tests/evaluation-wire-scale.test.mjs
```

The first two probes launch a fresh Node process for each module and size.
Each process solves `line(n,8)` with two conditions once to warm up, then
five times. The clock includes the full WASM call and returning the JSON
string. The probe records memory before parsing the reply. It compares the
full result, byte length, network and Markdown text, and checks a project
record against the other version's evaluation. A stalled child gets 120 s
by default for the whole run. Use `--timeout-ms` to change this. A timeout
reports the module and size and exits 124. The third command has a separate
watchdog per stage and alternates modules inside one process.

Local release runs on 27 December 2026 used macOS arm64, Apple M4 Max,
Node 26.13.1, rustc 1.99.1 and wasm-pack 0.15.1. Each pair shows control
followed by candidate even when the execution order was reversed.

| Pipes | Executed first | Median ms | Peak process RSS MiB | WASM linear bytes |
|---:|---|---:|---:|---:|
| 640 | Control | 266.02 → 261.84 | 337.8 → 327.5 | 31,326,208 → 20,643,840 |
| 640 | Candidate | 264.67 → 260.51 | 333.0 → 332.2 | 31,326,208 → 20,643,840 |
| 1,800 | Control | 831.71 → 812.01 | 465.9 → 427.9 | 94,699,520 → 64,684,032 |
| 1,800 | Candidate | 831.72 → 812.03 | 470.2 → 428.7 | 94,699,520 → 64,684,032 |

The 1,800-pipe reply contained 300,979 evaluation fields and occupied
10,606,978 bytes in both builds. A separate prototype keeping all keys
sorted serialized one tree at a time. It reserved 70,647,808 bytes for
the same case and returned the original bytes. Direct serialization saved
another 5,963,776 bytes. Linear memory measures reserved pages. RSS also
includes Node, V8, the compiled module and retained response strings.
Neither metric predicts browser memory on an operator's model.

The alternating probe compared 72 complete parsed replies including a
branched header, reordered pipe IDs and up to five conditions. In that run
the 1,800-pipe median changed from 813.38 to 805.98 ms. The smaller gain
than in the isolated runs argues against assuming a fixed speedup.
The cases converge structurally and keep their original infeasibility
flags. This probe does not establish design acceptance.

## Compare two recalculated revisions

From `web/`, give the browser probe two production builds with their respective workers and WASM. The control here was `f1c6a92`. Use an external directory for the control, since the next build replaces `dist`. The separate Node check runs both calculation paths against the candidate engine.

```sh
for n in 200 640
do
  node tests/revision-pause.mjs "$n"
  node tests/revision-browser-scale.mjs /path/to/control-dist dist "$n"
done
```

One local series on Apple M4 Max with Node 26.13.1 and headless Chromium using SwiftShader gave the following measurements in ms. The line has eight rests and two conditions. Each browser measurement opens a fresh browser, loads the generated line and supplies a baseline file with the first temperature increased by 5 °C. Order was control, worker, worker, control.

| Pipes | Browser path | Time to table | Longest gap | Timer ticks |
| ---: | --- | ---: | ---: | ---: |
| 200 | Original | 238.0–238.3 | 238.0–238.3 | 0 |
| 200 | Worker | 440.8–442.2 | 48.9–50.5 | 78 |
| 640 | Original | 812.8–815.5 | 812.8–815.5 | 0 |
| 640 | Worker | 1039.8–1061.9 | 276.1–279.0 | 152–157 |

The clock goes from the baseline file change event to insertion of the first results table, before paint. Gaps include both ends of that interval and use a 5 ms page timer. A host watchdog closes the browser after 90 s and prints the stage. Each size requires identical displayed table text across all four runs. A worker lets the interface process events during both solves and costs extra time to reach the table. A substantial pause remains at 640 pipes. The measurement includes worker startup, copying both evaluations and preparing the view. It does not measure a click-to-paint interval or memory use.

The Node check uses a saved evaluation and changes the second condition. It compares both entire normalized networks, both complete evaluations and the input changes by deep equality. At 200 and 640 pipes the longest gaps fell from 198 and 558 ms to 6 and 16 ms respectively. Elapsed times increased to 253 and 639 ms. This check excludes the table and browser rendering. For cancellation, retry, invalidation and downloads see [revision comparisons](REVISION_RESULTS.md) and `tests/revision-worker.test.mjs`.

## Building revision tables

After the worker change, creating up to 500 visible rows still blocked interaction. The result view now builds those rows in a separate HTML document and inserts one fragment into the live table. The controls, formatting, grouping, sorting and 500-row limit are unchanged. In an isolated 640-pipe control, a fragment built in the active document still had a 283 ms maximum timer gap.

Use the same browser probe above with the worker build at `f7da44f` as control. The probe also filters for the last edge, clears the filter, switches metrics and components, returns to the initial table, downloads the full CSV and HTML and checks focus. The four runs for each size must match on table markup, filtered views, focus, CSV bytes and HTML after removing just the generated timestamp. In this series the CSV contained 4,192 and 12,992 rows respectively.

| Pipes | Build | To first table (ms) | Longest gap (ms) | Clear filter (ms) | Select movement (ms) | Heap after table (MiB) |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 200 | Worker | 435.9–436.2 | 49.5–49.7 | 39.7–40.1 | 41.5–41.6 | 1.41–1.46 |
| 200 | Separate document | 396.7–398.5 | 10.0–12.0 | 2.2 | 4.6–4.8 | 1.41–1.47 |
| 640 | Worker | 1047.2–1049.6 | 271.2–273.0 | 258.0–259.6 | 259.0–262.0 | 4.41 |
| 640 | Separate document | 799.4–815.5 | 32.3–35.0 | 10.2 | 15.7 | 4.41 |

This second series used the same machine and browser setup. Filter and metric times cover synchronous event dispatch through row creation. All times end before paint. Heap figures are the increase in the page's JavaScript heap after garbage collection relative to the open comparison before choosing the file. They exclude worker peaks, native DOM memory, graphics and process RSS. After generating both reports and focusing a row the 640-pipe heap increases were 4.92 and 4.94 MiB. No memory reduction was established. Larger projects and other browsers still need measurement.

## Restore a project before discovering automation tools

The workbench used to ask the main WASM instance for its tool catalog during
startup, even for users who only opened a saved calculation. It now asks a
temporary worker for that schema when Automation opens. The worker loads
the same local binary without receiving the project or console input.
The first request is shared across reopens. Typing remains available while
the list loads. The tool buttons are then reused. Static preview still
requires the live engine. Worker startup failures, bad replies or 30 seconds
without a response fall back to the existing main engine. Discovery on that
fallback can still block the UI.

### Cold-start measurements

Build two production directories from the parent and this branch with
the same WASM binary. From `web`, run the following commands.

```sh
node tests/startup-scale.mjs /path/to/parent-dist dist ABBAAB
PROFILE_WORKER=1 node tests/startup-scale.mjs /path/to/parent-dist dist B
node --test tests/startup-lazy.test.mjs
```

The first command restores a synthetic line of 640 runs and two conditions
in six fresh Chromium instances with SwiftShader. It compares the saved
project bytes, design verdict, tool list, example payload and schema.
A 90 s host timer bounds each browser run. The second command instruments
the worker in a separate run.

| Median of three starts per build | Parent 0bf69ce | On demand |
|---|---:|---:|
| Navigation to restored title with live exports, ms | 3725.9 | 3471.7 |
| Navigation to second animation frame after restore, ms | 3792.6 | 3535.3 |
| Main WASM linear memory after restore, MiB | 3.00 | 1.94 |
| JavaScript heap after collection, MiB | 14.14 | 13.80 |
| First Automation click to available tools, ms | 0.1 | 373.4 |
| Main WASM linear memory after discovery, MiB | 3.00 | 1.94 |

The original list was ready before the click. With deferred discovery the
three first opens took 370.4–383.9 ms and the longest intervals on a 5 ms
timer were 6.4–7.7 ms. The separately instrumented worker reached 3.00 MiB
of additional linear memory before termination. These are snapshots.
They exclude peak RSS, graphics memory and peak worker heap. A second
animation frame is a responsiveness marker, not proof of a complete paint.
All six exports had the same project bytes and the same failing design
verdict. All 64 tools were available.

The revision benchmark also scopes two Playwright selectors to the open
comparison panel. This avoids walking the labels in large hidden tables
during setup. The measurement still starts at the file change event.

## Preserving repeated node keys on reopen

The JSON reader retains input pairs until the network can reject duplicate
operating vectors. Previously an intermediate object could discard the first
vector. The new reader also avoids cloning the whole document to try a direct
network before the two supported wrappers. See the [end moment check](OPERATING_ACTIONS.md).

Use a control built from `d42a8cb` and a separate build with this reader.
Pass the control's own WASM binary explicitly. Without that option both
directories must still use the fixture generator's WASM. Each directory
must use one binary across its UI and worker. The control and candidate
must still reproduce the same fresh solve, saved project, Markdown and
rendered report. Run from the candidate's `web/` directory.

```sh
node tests/saved-reopen.mjs --control /path/to/control/web/dist \
  --control-wasm /path/to/control/web/src/wasm/piping_wasm_bg.wasm \
  --optimized dist --rounds 3 --memory --report > reopen-pairs.json
```

On 27 December 2026, Chromium 159.0.8154.6 on macOS arm64 with Node
26.13.1 ran one warm-up pair, three timed pairs and one separate memory pair
per line. The figures below are control → candidate. Times are medians in ms.

| Runs × conditions | File bytes | Solver input bytes | Worker solve | Change to second frame | Longest frame gap | Worker WASM after import, MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 640 × 2 | 5,638,934 | 219,592 | 337.2 → 333.8 | 770.5 → 725.7 | 243.3 → 246.4 | 29.69 → 29.69 |
| 120 × 5 | 2,482,125 | 41,848 | 181.7 → 181.5 | 526.9 → 534.2 | 203.9 → 200.1 | 14 → 14 |

All 20 imports preserved the checked outputs. The workbench already omits
old results from the wire for these canonical saves. Neither the time samples
nor the linear memory measurements establish a general speedup. Worker JS
heap peak was unavailable. On the 640-run line both builds recorded nine
main-thread long tasks across the timed runs. The candidate still took
139.1 ms to publish after receipt, with 83,207 DOM elements at report
inspection and an empty closed Markdown preview. Responsiveness during
publication remains open.

## Editing visible runs

At 200 or more runs, Line keeps a row button and the two endpoint IDs for
every run. It builds the remaining controls around the visible rows. The
focused row, its neighbours, the first and last rows and uncommitted edits
stay available during scrolling. Find a distant run by ID or select it in
the model to bring its controls into view. Browser text search and tools
that inspect only the current DOM cannot see every offscreen input. The
worksheet, saved network and calculations still cover the full line.

From the candidate's `web/` directory, use a production control built at
`07fa484` with the same WASM file. The harness opens Runs, selects the
last run and N2, clears the selection, then visits both tabs to verify
every row's HTML and input values outside the timed selection interval.

```sh
node --test tests/run-editors.test.mjs
node tests/saved-reopen.mjs --control /path/to/control/web/dist \
  --optimized dist --rounds 3 --memory --report --line --select > run-editor-pairs.json
```

Chromium 159.0.8154.6, 1440 × 900, 27 December 2026. Each model had
one warm-up pair, three alternating timed pairs and a separate memory
pair. All 20 imports agreed on the evaluation, saved project, report,
preview and complete tables. Times are medians in milliseconds, control
→ candidate. Frame times include scheduling and software rendering.

| Measure | 640 runs × 2 conditions | 120 runs × 5 conditions |
|---|---:|---:|
| DOM elements before opening Line | 83,207 → 58,320 | 18,125 → 18,125 |
| Worker solve | 334.7 → 335.2 | 181.7 → 181.7 |
| Result received to published | 139.1 → 94.8 | 41.3 → 42.3 |
| File change to second frame | 724.7 → 719.6 | 536.2 → 539.8 |
| Largest frame gap during import | 246.6 → 241.7 | 206.4 → 201.5 |
| Open Line handler | 182.9 → 40.1 | 35.4 → 35.6 |
| Open Line to second frame | 248.2 → 172.6 | 132.3 → 154.7 |
| Select last run to second frame | 126.6 → 116.0 | 111.4 → 111.6 |
| Clear selection to second frame | 147.8 → 165.0 | 182.5 → 182.6 |
| Page JS heap after GC, MiB | 15.16 → 15.29 | 10.56 → 10.58 |
| Worker WASM linear memory, MiB | 29.69 → 29.69 | 14 → 14 |

The large case spent less time publishing results and opening Line. Both
builds recorded nine main-thread long tasks in its three timed imports.
The smaller model still builds all controls and showed variable frame
times. There is no evidence of a general pause or memory improvement.
The heap sample excludes native DOM and GPU memory. The worker JS heap
peak was unavailable. Keep the long pauses under review.

## Opening result tables

At 200 or more runs, the browser builds hidden rows for hydraulic pipes,
hydraulic nodes and displacements when their tab becomes visible. The
selection follows the current node or run into view. A change of units,
case or model replaces pending rows. CSV and print use the case data
even before a grid opens. Browser text search cannot see an unopened
table. Opening a table still builds all its rows.

From `web/`, compare two production builds with the same WASM, using
`19977aa` as control. This adds the first visit to each result table
after the measurements of reopening, memory and Line. Each visit runs
from the tab click through the second animation frame and includes
scheduling and software rendering. The harness checks all row IDs and
formatted cell values, including offscreen rows.

```sh
node --test tests/result-rows.test.mjs
node tests/saved-reopen.mjs --control /path/to/control/web/dist \
  --optimized dist --rounds 3 --memory --report --line --select --results > grid-pairs.json
```

On 27 December 2026, each synthetic model had one warm-up pair, three alternating timed pairs and one separate memory pair. All 20 imports agreed on the evaluation, saved project, report, preview and complete tables.

Chromium 159.0.8154.6, 1440 × 900. Control → candidate. Medians in milliseconds unless indicated.

| Measurement | 640 runs × 2 conditions | 120 runs × 5 conditions |
|---|---:|---:|
| DOM elements before opening the grids | 58,320 → 34,619 | 18,125 → 18,125 |
| Worker solve | 339.0 → 339.0 | 181.8 → 181.0 |
| Receive to publish | 95.0 → 82.8 | 41.8 → 41.0 |
| Open project to second frame | 763.9 → 721.6 | 532.0 → 530.3 |
| Longest frame gap during reopening | 289.0 → 246.3 | 202.8 → 201.6 |
| Open hydraulic pipes to second frame | 185.4 → 156.0 | 111.8 → 115.2 |
| Open hydraulic nodes to second frame | 63.1 → 64.3 | 45.5 → 50.6 |
| Open support displacements to second frame | 198.9 → 181.6 | 144.4 → 139.9 |
| Long tasks in the three timed imports | 9 → 9 | 6 → 6 |
| Longest main-thread task, all three timed imports | 195 → 192 | 141 → 129 |
| Main JS heap after garbage collection, MiB | 15.29 → 15.45 | 10.58 → 10.57 |
| Worker WASM linear memory, MiB | 29.69 → 29.69 | 14.00 → 14.00 |

The large model built 23,701 fewer elements at startup. Publication was
12.2 ms faster in this run. Opening hydraulic nodes cost 1.2 ms more on
the large case and 5.1 ms more on the smaller control, which still builds
all rows immediately. Three pairs cannot distinguish small changes from
scheduling noise. Nine long tasks intersected the large case's three
timed imports. Worker solve time and WASM memory were unchanged there. The heap
sample excludes native DOM and GPU memory and the peak worker heap was
unavailable. Repeat on operator hardware before drawing capacity limits.

## Rendering while an import is pending

The old project remains visible while the worker reads and solves a file.
For a stationary view the viewer draws the old scene once for that import
dialog, then reuses its WebGL buffer. It still checks controls and overlays
every frame and refreshes the old scene once per second on longer imports.
Camera motion, deformation animation and playback keep drawing. Resize,
lighting, recolouring, scene changes and WebGL context restoration invalidate
the retained frame. Export renders at PNG resolution. Closing the dialog
by cancellation, failure or success resumes regular rendering.

Repeat the paired command under [Opening result tables](#opening-result-tables)
with control `8728f1c` and identical WASM in both builds. From `web/` run
`node --test tests/{group-frame-ui,reopen-intervals}.test.mjs` separately.
The UI test delays file handoff to exercise cancellation, focus, timer updates,
resize, context recovery, animation, byte-identical PNG downloads and replacement
of the model. The timing experiment uses real file handoff without this delay.

The interval starts at the file input change and ends at the second animation
callback after publication. The JSON separates publication to first callback
from first to second, and locates the longest gap by offsets from the change.
Callbacks indicate opportunities for input processing. They cannot measure
GPU presentation time. Each long task retains its original offset and duration.
A negative offset means the task started before the change. Only the intersecting
part contributes to `longTaskOverlaps` and `maxTaskOverlap`. Missing Long Tasks
API support yields null, distinct from a measured zero.

On 27 December 2026, Chromium 159.0.8154.6 with SwiftShader at 1440 × 900
on macOS ARM64 and Node 26.13.1 ran one warm-up pair, three alternating
timed pairs and a separate memory pair for each model. Across 20 imports
the worker output, saved project, report, preview, input and result tables
agreed. Each timed run built the incoming scene once. Times below are
medians in ms, control → candidate, except where indicated.

| Measurement | 640 runs × 2 conditions | 120 runs × 5 conditions |
|---|---:|---:|
| Worker solve | 336.6 → 327.8 | 182.3 → 178.0 |
| Receive to publish | 82.6 → 79.7 | 41.6 → 40.7 |
| Publish to first callback | 99.1 → 38.5 | 126.8 → 9.7 |
| First to second callback | 9.0 → 8.9 | 3.3 → 3.3 |
| Open to second callback | 717.5 → 646.5 | 540.4 → 428.1 |
| Longest callback gap | 238.1 → 136.1 | 201.9 → 65.3 |
| Long tasks intersecting the three imports, count | 9 → 6 | 6 → 3 |
| Longest task overlap per import | 106.0 → 85.0 | 129.0 → 4.8 |
| Open hydraulic pipes to second callback | 146.3 → 160.1 | 106.2 → 121.3 |
| Main JS heap after garbage collection, MiB | 15.45 → 15.50 | 10.58 → 10.55 |
| Worker WASM linear memory, MiB | 29.69 → 29.69 | 14.00 → 14.00 |

On 640 runs, the longest full task in the candidate lasted 193 ms.
Only 4.8 ms fell inside the interval. A separate task still occupied
84–85 ms around publication. The hydraulic pipes grid opened more slowly
on both models. Medians are independent and need not add up. The two
builds had identical solver binaries. This test neither isolates solver
speed nor measures peak worker heap, native DOM or GPU memory. Repeat
on operator hardware with real projects before setting size limits.

## Point and support editor windows

On large lines, Points now uses the same row window as Runs. The Supports
grid enables it for 200 or more restraints. Every row retains its selection
button. Editable cells are created around the viewport, with the focused
row, its immediate neighbours and changed controls retained while scrolling.
Enter after a coordinate edit prepares the next row before restoring focus.
A height reservation prevents the support type selector from shifting the
target when a window is mounted. Unmounted cell text may be absent from
the browser's native page search. Use the project filter or point selector
to navigate by name or ID. The bulk worksheet remains separate.

Compare against `a3b419c` with identical WASM and production builds. From
`web/` run the following commands. The original benchmark defaults remain
available by omitting both specimen flags.

```sh
node tests/saved-reopen.mjs --control /path/to/control/web/dist --optimized dist \
  --grids --report --line --select --results --memory --rounds 3 > point-pairs.json
node tests/saved-reopen.mjs --control /path/to/control/web/dist --optimized dist \
  --dense-supports --report --line --select --results --memory --rounds 3 > support-pairs.json
node --test tests/{large-refresh,plant-edit-refresh,point-editors,run-editors}.test.mjs
```

The public synthetic DN150 lines have two conditions and eight rests
plus the inlet restraint. The dense variant adds a 60 kN/m spring at
each free even-numbered node. Each specimen has one warm-up pair, three
timed pairs with alternating order and one instrumented memory pair.
Chromium 159.0.8154.6, 1440 × 900, 27 December 2026. Medians in ms
except where indicated. Each arrow runs from control to candidate.

| Runs / supports | DOM elements | Select N2 | Clear selection | Open saved file | Largest frame gap during open | Longest main task across timed opens |
| --- | --- | --- | --- | --- | --- | --- |
| 640 / 9 | 34619 → 28539 | 124.8 → 71.5 | 150.4 → 182.1 | 661.3 → 657.5 | 127.9 → 134.7 | 194 → 194 |
| 1200 / 9 | 61525 → 49845 | 204.5 → 110.4 | 219.9 → 187.6 | 1055.1 → 1042.8 | 225.8 → 209.4 | 373 → 369 |
| 640 / 329 | 46019 → 35795 | 126.3 → 74.3 | 152.5 → 165.8 | 859.8 → 835.0 | 460.1 → 450.2 | 227 → 219 |

Selection, clearing and opening end at the second animation frame. DOM
counts are taken before opening the tables. The dense support grid itself
fell from 5930 to 1786 descendants and opening it took 175.0 → 167.2 ms.
Clearing a selection regressed on both 640-run lines. Main-thread stalls
remain and three pairs give limited evidence for changes to opening time.
CPU contention with a separate reference calculation and software rendering
can affect this local sample.

The profiled main JS heap after collection was 15.51 → 15.59, 21.73 →
21.89 and 16.43 → 16.55 MiB respectively. Worker WASM memory stayed at
29.69, 54.75 and 30.25 MiB. These readings exclude native DOM and GPU
allocations and do not measure worker peaks. There is no demonstrated
heap saving. All 30 imports preserved the expected evaluation and saved
data, report comparisons and row coverage. The sparse specimens still
failed and the dense one remained incomplete. These are workload fixtures,
with no claim of design acceptance.

## Locate in long reports

In **Displacements → All cases**, locating a row changes the active
case in the drawing. A pinned report already contains the requested
case. Retain the mounted rows when locating from either of these
scopes. **Selected case**, edited models, units and report changes
still rebuild the tables. See [Find row](PIPE_STRESS_WORKFLOW.md#find-a-row-in-a-case-report)
for the keyboard workflow.

From `web`, use the same local WASM build and Playwright installation for
both distributions. The control is the web build of `35cad0a`. Each line
below starts a fresh offline Chromium process. The JSON includes the
entry asset, Chromium version, individual observations and medians.

```sh
npm run build
node --test tests/report-find.test.mjs
node tests/report-locate-scale.mjs /path/to/control/dist > control-1.json
node tests/report-locate-scale.mjs dist > current-1.json
node tests/report-locate-scale.mjs dist > current-2.json
node tests/report-locate-scale.mjs /path/to/control/dist > control-2.json
```

The public straight DN150 fixture has 320 elements, four conditions,
18 tables and 5,778 displacement rows. The probe presses Enter on
N161, changes between the first three operating cases and immediately
repeats each location after the camera settles. It checks focus, the
single marked row, model selection, case key, filter and row counts.
A weak reference set counts how many table bodies survive each action.
The initial navigation and two separate memory probes do not contribute
to the timings. The browser test exercises search on the same fixture.

Medians of ten observations per action and build in Chromium 159.0.8154.6
with SwiftShader, 1480 × 950 CSS pixels, 27 December 2026.

| Action | Synchronous handler (ms) | Through second animation frame (ms) | Bodies retained |
| --- | ---: | ---: | ---: |
| Switch case, control | 543.7 | 614.7 | 0/18 |
| Switch case, current | 37.6 | 68.2 | 18/18 |
| Repeat case, control | 34.4 | 56.4 | 18/18 |
| Repeat case, current | 34.0 | 55.2 | 18/18 |

For a case change the main JavaScript heap before navigation, after
navigation and after forced collection was 15.51–15.52, 15.72–15.78
and 15.63–15.64 MB in the control. The corresponding samples were
15.50, 16.18–16.19 and 15.58–15.59 MB in the current build. The
immediate sample increased. Sampling misses peaks, native DOM storage,
graphics allocations and other processes. The timing starts at the
row click generated by Enter. It excludes solving, opening the report,
typing a query and camera settling. These observations apply to this
fixture and machine.
