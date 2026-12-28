# Measuring navigation in the 3D viewer

Open **Display → Navigation timing**. Orbit, pan or zoom in the model. The panel
shows the median and 95th percentile in milliseconds. Lower values mean less
time between moving frames. The bars show the last 120 intervals, oldest at the
left, scaled to the largest interval shown. Use **Reset** before comparing a new
view or appearance. The panel stays local to the tab and out of saved models,
saved views and exported drawings.

An interval runs between the starts of consecutive animation frames with camera
changes, including inertia and animated presets. A stationary frame or tab
visibility change breaks the sequence. A scene rebuild clears the samples.
The even-size median averages the centre pair. P95 is the element at rank
`ceil(0.95 × count)`. Browser scheduling and rendering work affect this number.
It cannot measure input-to-display latency, GPU time or peak memory in isolation.

## Drawing behaviour

In Studio with model colours, ambient occlusion pauses during navigation and
resumes on the first eligible frame after 180 ms without motion. The existing
large-plant symbol view still takes precedence. Clear **Keep distant runs
visible** to retain the solids while moving. The directional light reuses its
shadow map until geometry, clipping, visibility or lighting changes. A stable
camera can reuse the depth pass. The WebGL context restoration path invalidates
both caches. The PNG path always requests the full rendering of the selected
appearance, even during a gesture.

## Reproduce the synthetic drawing test

From `web/`, with Playwright Chromium installed, run

```sh
npm run build
PLANT_MOTION=1 PLANT_SCALE_OUTPUT=/tmp/piping-viewer node --test tests/plant-scale.mjs
node --test tests/viewer-motion.test.mjs tests/viewer-timing.test.mjs
```

The extra test uses 3,200 runs at 1,440 × 900. It keeps the solid geometry,
Studio appearance and shadow cache fixed. The control renders with full
occlusion during motion. The other path pauses occlusion. Both rerun the same
camera angles twice in reverse order (A, B, B, A). Each sweep discards the first
two intervals and keeps 12. The test checks all 60 camera changes, the 30
paused frames and identical settled pixels. Timing thresholds are deliberately
absent. Separate workbench tests compare PNG bytes during zoom and at rest,
and count WebGL passes across camera, lighting and visibility changes.

A local run on 26 December 2026 used Chromium with SwiftShader. Times below are
milliseconds per interval, with 24 intervals per path.

| Run | Always shaded median | Paused median | Always shaded P95 | Paused P95 |
|---|---:|---:|---:|---:|
| First trial, other tests active | 951.5 | 684.6 | 1,249.3 | 1,853.0 |
| Final viewer build | 873.3 | 673.6 | 1,014.3 | 779.2 |

The median dropped by 23% in the final run. The first trial had worse tail
latency with pausing. A short run on a shared CPU cannot predict the tail on
a workstation GPU. The two trials also span a change to motion detection.
The final full-detail export took 4.52 s and produced 2,589,367 bytes. The
separate overview test kept symbols on and measured a median of 100.75 ms over
18 preset samples. It moved a pump 750 mm and checked the two new connections,
the original input and the selection. Its preset sample protocol differs from
the paired orbit test.

Repeat on the target GPU with a representative plant. Solver time, memory
high-water marks, and selection and redraw latency for real project files are
separate measurements.

## Navigation detail

With **Keep distant runs visible** enabled in Display, solid model views can switch to symbols while the camera moves on drawings with at least 600 runs. From 600 through 1,499 runs the solids return after navigation. A stationary drawing with 1,500 or more runs still needs to meet the existing distance test before showing symbols. Inspection, measurements, section cuts and exports keep their detail. Clear the option for continuous solids. See the [three imported plant trials](VIEWER_PLANT_TRIAL.md) for timings and limits.
