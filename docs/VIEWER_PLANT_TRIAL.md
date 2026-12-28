# Local navigation trial with an imported plant

From `web/`, use a matching web build, WASM module and Playwright Chromium.
Set `PLANT_SCALE_CII` locally to one authorized neutral file. Run once per
input and keep the shell environment private.

```sh
node --test --test-name-pattern='private neutral' tests/plant-scale.mjs
```

Check that one test ran. Without the variable the private test is absent.
The test imports read-only, without a solver run. It loads a separate
Chromium page with SwiftShader, local styles and the viewer bundled from
source. It blocks other requests. It never captures a private image. The
report contains aggregate counts, timings and state flags. If set,
`PLANT_SCALE_OUTPUT` writes that report as `plant-scale-cii.json`, replacing
the previous run. Use the [synthetic test](VIEWER_NAVIGATION.md) for PNG costs.

## Reading the measurements

- `importMs` times one Node WASM import, including JSON encoding and decoding.
  File I/O, WASM initialization and transfer into Chromium are excluded.
- `buildMs` times the synchronous viewer update after normalization.
  `firstFramesMs` starts at the same instant and includes two animation
  callbacks. `selectionFramesMs` includes two callbacks after selecting an
  item. These measure browser scheduling and rendering work together.
- `orbitMs` uses the viewer's [navigation window](VIEWER_NAVIGATION.md).
  After two warm-up intervals, it measures 24 consecutive camera changes at
  fixed angular increments. When symbols are available during motion,
  `solidOrbitMs` repeats the same angles with **Keep distant runs visible**
  off. The legacy `medianFrameMs` includes idle frames during preset changes.
- `heap` reports the renderer's V8 used heap in bytes. Sampling starts before
  model transfer and ends after the final orbit. Each Chromium DevTools
  `Runtime.getHeapUsage` request follows a 100 ms delay. A busy renderer can
  defer samples. The largest observation is a lower bound on peak heap
  usage. It includes test overhead and excludes the Node importer, GPU
  allocations and memory outside the JavaScript heap.

## Local trial on 26 December 2026

The three largest distinct imports by run count used Studio defaults,
orthographic model view and software rendering. The first experiment
substituted a 600-run minimum during motion in memory. It kept the
1,500-run minimum and size test at rest. On the two smaller plants, the
moving median fell from 340 to 27 ms and from 537 to 60 ms respectively.
Only the largest qualified for symbols at rest.

The tables show a second pass using the integrated TypeScript viewer
and the existing HTML, CSS and WASM. The test bundled the viewer directly
from source. It bypassed the production application entry point.

| Runs | Symbols median (ms) | Symbols P95 (ms) | Solids median (ms) | Solids P95 (ms) |
|---:|---:|---:|---:|---:|
| 619 | 26.95 | 39.10 | 317.00 | 331.50 |
| 867 | 57.45 | 71.40 | 407.20 | 415.70 |
| 1,779 | 102.20 | 104.50 | 817.70 | 888.00 |

| Runs | Import (ms) | Build (ms) | Through two callbacks (ms) | Selection (ms) | Highest sampled JS heap (MiB) | Samples |
|---:|---:|---:|---:|---:|---:|---:|
| 619 | 56 | 281 | 1,025 | 54 | 197.0 | 97 |
| 867 | 65 | 365 | 1,070 | 320 | 222.9 | 138 |
| 1,779 | 89 | 685 | 1,577 | 214 | 386.6 | 239 |

The short orbits support using symbols during motion on the two smaller
plants when **Keep distant runs visible** is enabled. Selection follows
the preset changes and can straddle the 180 ms return to full detail.
That makes its cost particularly sensitive to frame scheduling. The symbols
sweep always ran first. Repeat on a target GPU before setting any timing
budget or drawing conclusions about tail latency.
