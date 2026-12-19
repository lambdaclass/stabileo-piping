# Industrial Viewer 12.1 · Water hammer history

Enable **Structural time history** in **Water hammer**, choose the probe node IDs and run the analysis. The **Hydraulic & structural history** table uses elapsed seconds from one `analyzeSurge` result. Enlarge the dock with **Table** to see all four traces at once. The panel works independently of **Record 3D wave**.

## Reading the cursor

Select a probe, click or drag across a trace, or use the slider with the arrow keys. Home and End select the first and last samples. Changing the probe or the motion component keeps the time. The initial cursor is at the highest recorded head on the first probe. Each value in **Jump to peak** moves the cursor to the first occurrence of that row's peak. For a signed axis this means the largest absolute excursion with its original sign.

| Signal | At the selected time | Source |
| --- | --- | --- |
| Head, m | Hydraulic head at the selected node | `history[].headM` |
| N… motion, mm | Dynamic translation at this probe, shown as the norm or a signed plant X, Y or Z component | `structuralHistory.probeMotion[].translationM` × 1,000 |
| Max \|u\|, mm | Largest norm of dynamic translation across the structural model | `structuralHistory.maxDisplacementM` × 1,000 |
| Stress use, % | Governing sustained plus transient stress ratio across the model | `structuralHistory.governingRatio` × 100 |

The node and pipe governing the two network maxima may change at each step and may be remote from the probe. Vertical scales are independent. Peak head refers to the maximum among **saved** samples. Compare the hydraulic envelope for extrema between those samples. The panel preserves the structural verification warning and adds no design verdict. Review the solver warnings, including column separation and sensitivity to grid or mode count.

## Local motion

The workbench requests `stress.recordProbeMotion: true` on `analyzeSurge` whenever **Structural time history** is enabled. API callers can omit the flag for the original response. Recording requires a time history, also computed when dampers are present. With no explicit `options.historyNodes`, the event endpoints serve as probes. If an API request repeats an ID, hydraulic history preserves the requested order and repetitions. Structural motion records each available node once, sorted by node ID.

The structural solver records one signed XYZ vector in metres per structural time, starting from rest. These are incremental dynamic translations from the retained modes. Static displacements are excluded. The viewer pairs series by `nodeId`. The point is the physical node (`node`) or the arc midpoint at a trimmed elbow (`bendMidpoint`). In the latter case hydraulic head still refers to the hydraulic node. A dashed line marks zero when a signed trace changes sign. The chart draws a flat line for excursions entirely below 10⁻¹² m to avoid magnifying modal roundoff. Readings and exports retain their original values.

Above 250,000 XYZ samples (requested probes × structural times), the solver skips all local motion and emits a warning. Shorten the duration or select fewer probes. Reducing **Target samples** only thins the heads. An individual station without a unique displacement in each retained mode is omitted with a warning. The panel still shows head and network maxima for these probes and for older responses. An absent local motion never becomes a zero.

## Time alignment

The structural clock is `structuralHistory.timesS`. Hydraulic probes can be saved less often, with a shorter final interval. Every `historyTimesS` value must match a structural time exactly. Both clocks must start at zero, increase strictly, have the same final time and contain finite values. Missing or mismatched arrays, repeated probe IDs and incompatible times disable this comparison. The original reports remain available.

Sparse probe histories appear as dots. At a structural time without a saved probe value the head reads **—**. **Shared steps only** restricts navigation to saved probe times. Jumping to a structural peak between probe times clears the filter so the peak remains accessible. No readings are interpolated. Drawing long traces retains the minima and maxima in each horizontal bin. The cursor, peak search and export use the original samples.

This view excludes static pressure cycle steps, damper forces sampled at interval midpoints and support reactions available only at selected peaks. The separate 3D wave controls and the individual plots stay independent of this cursor.

## Export and regression

**Export timeline CSV** writes one row per structural step for the selected probe, even with the shared filter active. The columns carry seconds, node ID, head in metres, a `head_recorded` flag, maximum displacement in metres, dimensionless governing ratio, `stress_verified` and `stress_issues`. An absent head is an empty cell with `head_recorded=false`. A measured zero stays numeric. When local motion is available the CSV also contains `probe_point`, `probe_ux_m`, `probe_uy_m`, `probe_uz_m` and `probe_displacement_m` (the norm). All components are exported regardless of which one is plotted. The verification flag applies only to structural stress.

To reproduce the sampling check, use `pump-to-vessel`, close valve E11 over 0.05 s, set duration to 0.2 s, probes to N10 and N11, minimum reaches to 16, modes to 20 and DLF to zero. Compare **Target samples** of 10,000 and 20. The WASM test checks that the complete structural histories are identical and every retained head matches the dense run at its exact time. Select N11, choose **Motion → Y** and jump to its peak. At about 0.13952 s the local Y motion is −1.9592 mm and the maximum translation norm in the network is 18.524 mm. Browser tests also exercise a trimmed elbow at N2 and an unverified result with a coarse grid.

Run from `web` after building WASM and the workbench.

```sh
node --test tests/surge-timeline.test.mjs tests/surge-timeline-ui.test.mjs
```
