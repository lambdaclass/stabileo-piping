# Core 5.0 | Support loads during reversal

Two nearly equal peak magnitudes can hide very different reactions at the same time. In the reversing three-arm example, the two force peaks at N13 differ by 0.047% of the larger-basis peak. At 84.331 ms the two vertical forces are −0.04025 and −0.23797 kN. Their difference is 27.03% of the full peak.

## Inspect a run

In Water Hammer, enable **Structural time history**, request several modes and solve. In **Dynamic support reactions**, look for **Largest same-time differences**. Each row shows one support and quantity. Read the two signed plant vectors at the listed instant. The subsequent peak tables answer the separate question of how large each load becomes over the entire event. All values exclude sustained reactions.

**Export reaction differences CSV** includes both mode counts, node, quantity, units, time, vectors, difference norm, full peak norm and independent flags for changes in the vector and the peak. A one-mode run has no smaller basis and omits this table and download.

### Read the verification fields before transferring loads

`structuralHistory.verified` applies to structural stress. The independent `supportModeCheck` and `damperModeCheck` fields summarize the mode comparison for each family of loads. Each returns `review` if any peak magnitude or simultaneous difference in the family crosses the threshold, `withinThreshold` when a comparison exists and none crosses it, or `notCompared` when there are no comparisons. A small difference alone cannot establish convergence or capacity.

### Junctions needing stress factor review

An unresolved stress intensification factor (SIF) anywhere in the compiled history model withholds stress verification for that history. The issue code is `unverifiedSif`. The API lists the junction IDs in `structuralHistory.unverifiedSifNodes` and the downloaded run record keeps them in `resolved.unverifiedSifNodes`. This sorted list is present only with that issue. Check the listed nodes against the model revision and the detailed structural warnings. Earlier engines could omit the issue even when the text warned about a missing factor. Repeat those runs with the updated solver.

For a public control, use the pump-to-vessel example with an E4 pump trip, two modes and a 1 ms event. In separate copies, move N3 by +350 mm in X or set E2 to DN 300. Each change leaves N3 with a factor to review. The pressure and reaction comparisons keep their independent results. Values above the stress limit still show as over limit. These short events test reporting only.

Both CSV exports repeat the following fields on every row so they survive filtering.

| Column | Meaning |
| --- | --- |
| `stress_verified` | The stress check has an explicit positive flag and an empty list of issues. |
| `stress_issues` | Issue codes separated by `\|`, including `spanMeshLimit` and `coarseTimeStep`. Missing evidence gives `unverified`. |
| `load_mode_check` | Aggregate comparison for the entire exported family. Older output missing this field gives `unknown`. Individual rows retain their own flags. |

For a viscous damper, compare the signed force on the pipe along the normalized device axis. `damperSummaries[].forceDifference` stores the first midpoint at which the absolute difference is largest, with both signed samples in N. Its `sensitive` flag uses the larger of 5% of the full absolute peak and 0.001 N. The independent `forceSensitive` flag still compares peak magnitudes. A one-mode run returns null for both comparisons. The two-device regression checks each simultaneous difference against a separate reduced run.

An occasional result with a missing or negative `verified` flag remains diagnostic. Reports retain overloads as failures and withhold passing verdicts for in-limit rows. `supportLoadSheet` rejects these precomputed cases because its structural load fragment cannot carry a verification flag. The workbench lists any omitted unverified cases in the report and sheet JSON so the remaining load columns stay available. Recalculate the omitted cases before transferring their loads. A verified result that exceeds a stress limit can still supply reactions.

A support sheet that failed to converge or used only the initial slope of bilinear stops still exposes its numerical rows for diagnosis. The API returns `transferIssue` and omits the Stabileo fragment and merged model. The workbench keeps the sheet JSON available. A later attempt to export or envelope the saved sheet also checks `converged` and `initialStiffnessOnly`. The `piping-support-loads/2` schema requires an explicit `initialStiffnessOnly` flag, including when false. Regenerate version 1 sheets from the source network before export or enveloping. Older sheets lack this evidence.

### Match downloads from one solve

The structural timeline, reaction differences and damper loads CSVs share `run_id`, `network_sha256`, `condition_id`, `event` and `event_edge_id`. Use column names when reading these files. The workbench shows the first 12 characters of each identifier. The network fingerprint covers the JSON snapshot used by the review tools. Ordering and formatting can affect it. Repeating the solve on the same revision creates a fresh run ID. The operating condition is the first on the network, or DEFAULT at installation temperature when there are none. Spreadsheet-sensitive condition IDs receive a leading apostrophe.

The two load tables repeat `export_rows` and `network_peak_stress_ratio` on every row. The peak is the largest sampled SUS plus transient utilization across the network. An overload and missing verification can occur together. Support rows also include `reduced_peak_norm`, in the row units. Support reactions exclude sustained loads. Damper forces act on the pipe. The timeline has its own clock and stays separate from the two load tables.

Run the [external reader](../experimental/transient-review/check_loads.py) with Python 3.8+ on one or both complete load tables from a single run. Preserve original precision. Filtered rows still carry the review fields, but a subset cannot establish the aggregate comparison.

```sh
python3 experimental/transient-review/check_loads.py reaction-differences.csv damper-loads.csv
```

Both families must agree on the full and reduced mode counts. Their review flags remain independent. The reader checks the saved differences, thresholds and comparison flags. A change in peak magnitude cannot exceed the largest simultaneous difference. A damper sample cannot exceed its own absolute peak and must match the signed peak if the times coincide.

Use `--timeline` with one [probe timeline](VIEWER_12_HISTORY.md#export-and-regression) from that solve to cross-check the run, revision, condition, event and stress evidence on each structural step. For example, with probe N10, run

```sh
python3 experimental/transient-review/check_loads.py reaction-differences.csv damper-loads.csv --timeline surge-timeline-N10.csv
```

The structural clock must increase from zero at a single probe. The largest sampled governing ratio must equal the load tables' peak ratio. Every reaction difference, damper peak and damper difference must fall at an interval midpoint, including intervals between saved hydraulic heads. The JSON `timeline` entry reports the probe ID and structural sample count. The reader does not check the head or motion values.

### Check the intended solve

Select **Export run record JSON** beside the run ID. Keep the record from the intended solve separately. Give the reader both complete load families if the record lists both. The probe timeline remains optional.

```sh
python3 experimental/transient-review/check_loads.py reaction-differences.csv damper-loads.csv \
  --expect-run run-0123456789ab.json --timeline surge-timeline-N13.csv
```

The example filenames stand for the downloads. The reader matches the full solve ID, network fingerprint, CSV-safe condition, event, stress evidence, peak ratio and expected row counts. With a timeline, it checks the number of samples too. An older solve on an identical network has a different run ID. Without the record a whole family can be absent, and a complete stale set can agree with itself.

The record carries the hydraulic pass flag, counts of warnings and violations, and the first column separation time when present. Any hydraulic flag calls for review even if the stress and mode checks are clear. The JSON output includes `expected_run_matched` and `hydraulics` only when the record was checked. The load CSVs alone carry no hydraulic verdict.

| Exit | Meaning |
| --- | --- |
| 2 | Invalid, missing or inconsistent evidence. Examples include mixed runs or modes, missing identity fields, unknown or duplicate issue codes, the `unverified` placeholder and a mesh warning present only in the timeline. |
| 1 | Review required. This includes a reported stress issue such as `spanMeshLimit`, utilization above one, an absent mode comparison, sensitivity in either supplied family, or [low or missing modal mass](CORE_SUPPORT_HISTORY.md#check-the-mass-in-each-retained-basis). Standalone CSVs always require review, even with [consistent modal columns](CORE_SUPPORT_HISTORY.md#cross-check-modal-mass-in-the-exports). |
| 0 | The supplied tables raised no flags. |

The reader cannot authenticate the files, detect every edit, reconstruct the original force histories or approve loads for transfer. A record taken from the wrong solve can agree with the wrong tables. Keep the independent copy under the receiving team’s control. The network hash alone says nothing about the transient settings or solver version.

Run the synthetic controls from the repository root with `python3 -B -m unittest discover -s experimental/transient-review -v`. They cover mixed bases, independent review flags, inconsistent peaks, missing evidence, mesh warnings and a nonuniform clock with sparse heads.

The browser integration test writes real workbench downloads to a temporary directory and invokes the reader. From `web/`, run `npm run build:wasm && npm run build && node --test ../experimental/transient-review/export.test.mjs` with Chromium installed for Playwright.

### HX-201 station integration test

The [browser test](../experimental/transient-review/export.test.mjs) opens [Twin pumps & exchanger](examples/industrial-station.json) in the workbench. The [surge solver](../crates/piping-hydraulics/src/surge.rs) requires numeric loss coefficients and rejects the 13 edges with explicit hydraulic fittings. The test makes a temporary copy with each affected edge's `minor_loss_k` set to the total `minorLossK` from the steady solution, including its existing losses. It removes the corresponding fitting lists to avoid counting them twice. All 63 nodes and 63 edges remain. Before the transient, the test checks the steady flow and head loss on every edge against the original within 10⁻¹⁰ m³/s and 10⁻¹⁰ m respectively. This fixes the coefficients at one operating point.

For OPE1, close E11 over 0.05 s from time zero and request 0.2 s with four minimum reaches, 100 target head samples and probes N10, N11 and N13. Use eight modes, 3% damping, DLF zero and one X damper at N13 with 10,000 N·s/m and zero deadband. The workbench compares four and eight modes.

| Download | Observed result |
| --- | --- |
| Reaction differences | 54 rows for 27 supports. At N17 the peak forces are 20.670 and 20.826 kN. The same-time difference of 1.470 kN at 130.281 ms triggers review despite the similar peaks. |
| Damper loads | Two rows. The full-basis peak is −1,041.41 N at 53.996 ms. At the largest difference the signed forces are +20.59 and −1,041.00 N. |
| N13 timeline | 2,922 structural samples and 102 saved heads. Peak network utilization is 48.5076% at 122.919 ms, between saved heads. The cursor shows +4.48831 mm in X at the bend midpoint and a dash for head. |

The test reconstructs the full-basis damper force from consecutive N13 displacements using `F = −c Δx / Δt` at each midpoint. It checks the signed peak, peak time, force at the largest difference and dissipated energy `Σ(−F Δx)`. All three downloads retain `modeSensitive`. Both load families require review and the reader exits 1. Clearing the stress warning in both load tables while leaving the timeline intact gives exit 2.

The hydraulic run also reports column separation at E12. The load CSVs omit this hydraulic failure. The test checks the separate JSON record, the hydraulic flags and both family counts. This synthetic integration test provides no field measurements, convergence evidence or approval for transferring loads.

To save the visible history at peak stress, run from `web/` with a current build. The test prints elapsed time from submission to results and the sample counts. Omit `HX_HISTORY_SHOT` to skip the screenshot.

```sh
HX_HISTORY_SHOT=/tmp/hx-201.png node --test --test-name-pattern=HX-201 ../experimental/transient-review/export.test.mjs
```

## Comparison

The [integrator](../crates/piping-stress/src/dynamics/transient.rs) recovers full and reduced reactions on the same mesh. It includes the respective damper reactions and sums ground reactions by physical node before the comparison. At each common interval midpoint, compute the Euclidean norm of the full vector minus the reduced vector. Keep the first maximum and the two simultaneous vectors. Force and moment have separate maxima. This adds constant storage per support, independent of the number of time steps.

For each quantity, flag a difference exceeding both 5% of the maximum full vector norm over the event and 0.000001 in kN or kN·m. This is an engineering review threshold. It cannot establish numerical convergence or support capacity. Peak-only flags and the stress verification result retain their existing meanings.

## Independent reference

Use the [unequal three-arm frame](CORE_3_BRANCHED_TRANSIENT.md#unequal-arms-with-modal-damping) with a rigid junction and 3.5% modal damping. A prescribed vertical joint force ramps from zero to +1 kN in 20 ms, reverses to −1 kN at 80 ms, then falls in magnitude to zero at 120 ms. Observe free vibration until 240 ms. The full 3D runs retain 8 and 16 modes, corresponding to 4 and 9 participating out-of-plane modes.

The [NumPy reference](../crates/piping-stress/tests/data/reversing_arms.py) superposes analytical ramp solutions at the slope changes. For a unit ramp starting at time zero, a mode with frequency ω, decay a = ζω and damped frequency b has response

```text
c = 2a / ω²
q(t) = [t − c + exp(−at) (c cos(bt) + (ac − 1) sin(bt) / b)] / ω²
```

It checks two meshes of 24 and 48 spans per arm and samples every 6.25 µs. The [reference data](../crates/piping-stress/tests/data/reversing_arms.json) retain both vectors at the governing instant. All six changes in peak norm stay below 5%. Four same-time differences require review.

| Node | Quantity | Time (ms) | Maximum difference | % of full peak |
|---|---|---:|---:|---:|
| N13 | Force | 84.331 | 0.197728 kN | 27.03 |
| N13 | Moment | 84.231 | 0.174553 kN·m | 10.24 |
| N25 | Force | 98.431 | 0.060804 kN | 9.64 |
| N25 | Moment | 109.413 | 0.041321 kN·m | 2.88 |
| N37 | Force | 86.650 | 0.076773 kN | 8.20 |
| N37 | Moment | 86.150 | 0.089146 kN·m | 4.31 |

The [Rust test](../crates/piping-stress/tests/response_spectrum.rs) uses 12 spans per arm. Relative to the 48-span reference, the largest error in the difference norm is 0.096% of the full peak at 1,200 steps and 0.109% at 4,800 steps. Spatial and temporal errors can partly cancel. Comparing to an analytical solution on the same 12-span mesh isolates time integration and sampling. The maximum error then drops from 0.0140% to 0.00089%. The test checks both comparisons, the signed components, the peak norms, the event times and the flags.

```sh
python3 -B crates/piping-stress/tests/data/reversing_arms.py > /tmp/reversing_arms.json
diff -u crates/piping-stress/tests/data/reversing_arms.json /tmp/reversing_arms.json
cargo test --release --locked -p piping-stress --test response_spectrum reversing_arms -- --nocapture
```

This is a synthetic mechanical test. Hydraulic feedback, time-varying support contact and measurements from an installation remain open. The check is separate from the published V&V totals.

A second control translates every station with X ≥ 14 m by another 240 m in X in an in-memory copy. This deliberately extends E30 and E53 to trigger the span mesh limit with four requested modes. It checks the warning path only. The original station remains unchanged. Stripping `spanMeshLimit` and declaring the stress verified in both load tables and the timeline still produces exit 2 against the retained run record.

## Check each damper axis

A zero force can occur when no retained mode moves the device along its
axis, or when projected velocity stays inside the deadband. A comparison
of two zero forces cannot distinguish those situations.

The initial result exposes the structural warnings and assumptions from
the engine, including the affected edges and frequency when the mesh hits
the span subdivision cap. A separate axis warning identifies each device
whose full or smaller basis has no projection. Both modal runs carry their
own evidence. The warning count in the run record includes informational
assumptions. The record omits the messages themselves.

Keep the CSV and run JSON together. The CSV checks numerical sensitivity.
In the record, `resolved.damperMotion` follows `settings.stress.dampers`
in device order, including multiple devices at one node. Match by index and
check the node and device settings. Each row contains the following fields.

* `nodeId` identifies the device location.
* `modalMotion` is true when any mode in the retained basis has a nonzero
  projection on this axis.
* `reducedModalMotion` checks the smaller basis used by this same solve.
  It is null when no comparison ran.

The Python readers mark absent evidence for configured devices as
`unknown` and a missing projection as `unprojected`. Both require review.
The load reader rejects nonzero force or work on a basis with no projection.
A `projected` status only establishes that motion is possible. Review the
actual response, mass, stress, sampling and force sensitivity separately.

Reproduce with the public pump-to-vessel line and valve E11 closing in
50 ms. Run 200 ms with four minimum reaches and eight modes. Use two
10,000 N·s/m dampers along X, one at N5 with zero deadband and one at
N13 with a 200 mm/s deadband. Both give zero force at all 470 midpoints.
N5 is fixed. N13 has a projection in both bases. The browser test in
`experimental/transient-review/export.test.mjs` repeats with 16 modes,
reopens the exported data in Python and checks the original run is intact.
This synthetic exercise does not establish damper capacity or performance
in service.

The placed receiver reports the axis check under `origin.damperMotion`.
Use `--origin-only` to check the files without running the native solver.
An unknown or unprojected axis requires review (exit 1). Inconsistent
device or basis records stop the check before integration (exit 2).
No exit code approves transfer.

## Retain damper force sensitivity with a support history

A damper can have a nonzero projection on both modal bases yet produce
different forces. For a run with devices, `resolved.damperModeCheck` in
the run JSON retains the aggregate from that same solve. The workbench
checks it against the peak and simultaneous difference flags for each
device. The independent load reader compares it to `load_mode_check` in
the damper CSV. The support CSV has its own load check.

| Device evidence | Meaning for a reader with the run JSON |
| --- | --- |
| `withinThreshold` | The force comparison alone requires no further review. Check the projection separately. |
| `review` | At least one device has a sensitive peak magnitude or simultaneous force difference. Inspect the device CSV. |
| `notCompared` | No smaller basis was available. Review required. |
| Missing for a configured device | Older record. Treat as unknown and repeat the solve. |
| No devices | The record omits the field. Readers report `noDampers`. |

The [pump trip regression](../web/tests/surge-history.test.mjs) uses a
synthetic 10 m line between reservoirs, 32 modes and an axial damper at
N4. Reducing the specified inertia from 200 to 10 kg·m² switches the
device comparison from `withinThreshold` to `review`. The support checks,
mass coverage and stress check remain clear. This short interval isolates
the reporting logic. A support history alone cannot reconstruct the
device comparison or establish capacity. Retain the damper CSV to check
the record against the device rows.

### Check the original calculation when mapping a support

The [placed receiver probe](CORE_RECEIVER_PROBE.md) compares the original
support history, run and placement checks before applying the loads. A
matching rotation, offset and receiver clock can still return exit 1.
For example, the public N5 history has an unresolved support comparison,
hydraulic violations and low modal mass. Check the source flags even
when the list of differences at the receiving node is empty.

## Review the support comparison even with no histories

The [independent reaction check](CORE_SUPPORT_HISTORY.md#keep-the-reaction-check-without-selected-histories)
applies with and without selected support histories. When reading a placed
history, compare `resolved.supportModeCheck` and `resolved.reactingSupports`
with the receipt and the expected row count. More nodes may react than were
recorded. A placed history cannot come from a run declaring `noSupports`.
Missing legacy evidence requires review. Conflicting evidence stops the
check before receiver integration.

To check the same-time comparison vectors, supply the full reaction
differences CSV to the [signed differences check](CORE_SUPPORT_HISTORY.md#checking-the-signed-reaction-differences).
Its digest covers all compared supports, including nodes without a history.
