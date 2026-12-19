# Industrial Viewer 11

## Compare fluid and surface temperature

In the model toolbar, choose **Temp.** and a load case tied to a single operating condition. Switch between **Mean fluid** and **Outer surface**. Pick an edge for its value, select a legend band to isolate its runs, or toggle SI and English units. The PNG uses the same legend.

The coupled calculation returns a compact `temperatureMaps` entry per operating condition, keyed by condition ID and edge ID. Mean fluid is the steady-state integral mean along a run. Outer surface is the mean exterior jacket or bare surface. Both come from the heat-transfer calculation before any stress overrides. Selecting SUS or EXP shows the associated operating profile. An operating range spanning two conditions has no single profile. Old bundles without profiles, unavailable cases and failed thermal solves leave the runs uncoloured. An uncertified thermal result is labelled. A zero-flow run uses the thermal solver's ambient limit. When the mean fluid temperature differs from the operating stress input, the legend counts the affected runs. Select a run to read its stress temperature, including overrides.

The six colour intervals scale to the selected field. The labels give the observed extrema within occupied intervals. A spread below 0.1 °C uses one colour. Colour alone does not indicate a touch hazard or a design verdict.

## Inspect a node during a pressure cycle

Load the [two-elbow riser](examples/pressure-bend.json). In **Issues → Structural review**, choose **Pressure cycle**, LOW to HIGH, 16 steps per leg and two cycles. Run it and choose **View cycle in 3D**. Select N5 or open **Node history** and choose it from the list. Switch from the norm to a signed plant axis. Select a sample on any curve to move the common cursor. A step is a quasi-static load increment, with no elapsed time attached.

| Trace | Definition |
|---|---|
| Pipe motion | Translation in mm. A generated corner follows the elbow midpoint. |
| Pipe − seat | Pipe displacement less the displacement of the selected seat in mm. The marker connects the seat and pipe at the selected motion scale. The badge gives the unscaled vector norm. |
| Face → pipe | Force on the pipe from the chosen face in kN, equal to normal force times its unit normal plus global friction. Other faces are excluded. |
| Pipe peak | Maximum nominal von Mises stress for the adjacent run at that step, in MPa. The critical location may move. |

Each curve has its own vertical limits. Hover over it for the extrema. The original contact selector follows changes of sampled face. At nodes without sampled contact, only available motion and adjacent pipe peaks are plotted. No anchor reaction is inferred. The plots are on-screen controls. The PNG includes the 3D annotations. Change the review input or close playback to remove the histories.

**Bend mesh** compares the two chord counts independently of the pressure-step check. If classifications differ, the jump opens the first differing sample on the original mesh. See [Core 8](CORE_8_PRESSURE.md) for the numerical reference, cost limit and remaining verification work.

See [revision comparisons](REVISION_RESULTS.md) for the signed difference charts and [Workbench 6](WORKBENCH_6.md) for pipe group edits.

## Reproduce

From the web directory, rebuild WASM and the application, then run the following tests with Chromium installed.

```sh
npm run build:wasm && npm run build
node --test tests/viewer11.test.mjs tests/pressure-cycle.test.mjs
node --test tests/pressure-scale.mjs tests/viewer-scale.mjs
```

The pressure benchmark adds a straight supply upstream of the fixed anchor at one metre per run with anchors every eight metres. It checks IDs, node counts and contact coverage at 33 samples on 4, 80, 320 and 640 runs. The last model exceeds the 20,000 element-sample budget for optional bend refinement. It must retain the original solution and warn. A separate ill-conditioned input subdivides 0.9 m into hundreds of pieces and exercises a stability rejection. Timings cover the WASM command and response serialization. Linear memory capacity is cumulative within a process. The separate viewer benchmark measures a synthetic 640-run drawing. These checks do not establish throughput on an industrial network.
