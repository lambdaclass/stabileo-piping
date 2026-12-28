# Core · Contrasting a measured history with a Water Hammer timeline

[`compare_measurements.py`](../experimental/transient-review/compare_measurements.py)
reads one measured channel, one timeline CSV downloaded from Water Hammer
and a small contract that states what the measurement is. It reports the
coverage and the signed residual. It fits nothing, shifts nothing and
fills no gaps.

It is a numerical contrast of one channel with one solve. It does not
validate the model, accept the measurement or qualify either for
industrial use. No exit code authorizes anything. The repository holds
no real measured histories, so every history in the tests is synthetic
and is evidence only that the reader does its arithmetic.

## Compare in the workbench

1. In **Water Hammer**, enable structural time history, choose probe nodes, solve and select one probe. Download **Export timeline CSV**. Keep this solve open.
2. Expand **Compare measurements**. Choose hydraulic head or a signed displacement in plant axes. Check the physical point, unit and time origin against the instrument log. Enter the number of actual readings, choose **Field** for recorded data or **Synthetic** for a control, and use **Export contract JSON**. The default source is synthetic.
3. Prepare the two-column CSV and run the [reader](#run) with `--overlay pairs.json`. The Python report explains coverage and the largest gap. Review hydraulic and stress warnings separately.
4. In the same timeline choose **Open comparison JSON** and select `pairs.json`. The viewer checks the run, network, probe, channel, time and each simulated reading against the open solve. It recomputes the signed differences and jumps to the earliest largest absolute difference. The orange dots share the simulated signal's scale. Use the cursor for a signed difference. A dash means no reading at this exact step. The motion display converts metres to millimetres.
5. **Clear comparison** removes the dots and local statistics. Changing the probe, changing the displayed motion axis for a motion comparison or solving again clears obsolete readings. Reading the files leaves the model and its simulation CSV unchanged.

The overlay is a local display file. Anyone who edits it can change the observations or their declared source. Preserve the original records, conversion and acquisition metadata separately. The viewer accepts files up to 32 MiB. On dense histories it thins the display by time bins, retaining their extrema. Cursor readings and statistics still use all matched samples.

[The integration test](../experimental/transient-review/measurement.test.mjs) exports the demo's solver history, generates synthetic displacement and head readings, runs the Python reader and opens both comparisons. It checks that a deliberately introduced −0.5 mm discrepancy is found, a gap stays blank and an overlay from a different run or probe is rejected. Run it from `web/` after a production build with `node --test ../experimental/transient-review/measurement.test.mjs`.

## What the timeline CSV states

The timeline is written by `timelineCsv` in `web/src/surge-timeline.ts`.

| Column | Meaning | Comparable |
| --- | --- | --- |
| `head_m` | Total hydraulic head at the probe node, in metres above the elevation datum of the model. Present only on rows with `head_recorded` = `true`. Node histories can be decimated, so the other rows have an empty cell. | Yes |
| `probe_ux_m`, `probe_uy_m`, `probe_uz_m` | Incremental translation of the probe in plant axes since the start of the solve. The integration starts from rest, so the first value is zero. `probe_point` says whether it is the node or the arc midpoint that replaces a trimmed bend. Present only when the solver returned motion for the probe. | Yes |
| `probe_displacement_m` | Norm of the translation. It has no sign, so a signed residual is undefined. | No |
| `network_max_displacement_m`, `network_governing_ratio` | Maxima over the whole network. They belong to no point. | No |

The export holds no pressure, density, elevation, strain, acceleration
or support reaction. A pressure transducer reading in kPa or bar cannot
be contrasted as it stands. Convert it to total head in metres at the
model datum first and keep the conversion with the measurement. The
reader refuses any unit other than `m`.

The timeline must carry the trace columns `run_id`, `network_sha256`,
`condition_id`, `event` and `event_edge_id`. An untraced export cannot
be tied to a solve and is rejected.

## Inputs

The measurement is a CSV with the exact header `time_s,value`. Times are
solver seconds, finite, increasing and not negative. Values are finite.
Empty cells are rejected. Leave out the rows that were not measured.

The contract is a JSON object. Every field is required. Unknown and
repeated fields are rejected.

```json
{
  "format": "piping-field-history/v1",
  "run_id": "<32 hex digits, from the export>",
  "network_sha256": "<64 hex digits, the model revision>",
  "probe_node_id": 13,
  "probe_point": "node",
  "channel": "head_m",
  "unit": "m",
  "reference": "totalHeadModelDatum",
  "time_origin": "solveStart",
  "source": "field",
  "samples": 240
}
```

| Field | Accepted values |
| --- | --- |
| `channel` | `head_m`, `probe_ux_m`, `probe_uy_m`, `probe_uz_m` |
| `unit` | `m` |
| `reference` | `totalHeadModelDatum` for `head_m`. `plantAxesFromSolveStart` for the translations. |
| `probe_point` | `node` or `bendMidpoint`. Head belongs to the hydraulic node, so `head_m` needs `node`. For a translation it must equal the `probe_point` of the export. |
| `time_origin` | `solveStart`. Measured time zero is solver time zero. Align the record before supplying it. |
| `source` | `field` or `synthetic` |
| `samples` | Number of rows in the measurement, two or more. A truncated file is rejected. |

`run_id`, `network_sha256` and `probe_node_id` must equal those of the
export. A measurement taken for another solve, revision or node is
rejected.

## Matching

A measured time is compared only with an export sample at exactly the
same time, as parsed floating-point numbers, that states the channel.
Any other measured time is rejected. The reader never takes the nearest
sample, resamples or interpolates. Write measured times with the same
digits as the export.

Export samples with no measurement are gaps. They lower the coverage and
are reported. They are never filled.

## Run

Python 3.9 or later, standard library only.

```sh
python3 experimental/transient-review/compare_measurements.py \
  --timeline timeline.csv --measurement measured.csv --contract contract.json \
  --expect-run run.json --overlay pairs.json
python3 -m unittest discover -s experimental/transient-review -p 'test_compare_measurements.py'
```

| Exit | Meaning |
| --- | --- |
| 0 | Computed. Every comparable sample has a measurement, the export has no stress issues and the matched run meets the modal mass target. |
| 1 | Computed, review needed. There are gaps, stress issues, missing modal evidence or low participation. |
| 2 | Rejected. The reason is on standard error and nothing is written. |

Keep the run record from the same event. The optional `--expect-run` checks
identity, peak ratio and row count against the timeline, plus the requested
probe and clock when present. Omitting the record preserves the comparison
and overlay with a review flag. See [modal mass](CORE_SUPPORT_HISTORY.md#check-the-mass-in-each-retained-basis).

## Report

Standard output is one JSON object with aggregates only. It never lists
samples.

- Trace of the solve, channel, point, unit, reference and `source`.
- `coverage`. Comparable and matched sample counts, their fraction, the
  first and last matched times, the number of uncovered runs and the
  longest gap with its bounding times.
- `residual`, defined as measured minus predicted. Mean, RMS, the largest
  and smallest signed values with their times and the peak by magnitude
  with its time.
- `measured_peaks` and `predicted_peaks_matched`. Maximum and minimum
  with their times over the matched pairs.
- `predicted_peaks_export`. Maximum and minimum of the channel over the
  whole export, each with `measured` saying whether that instant has a
  measurement. A predicted extreme inside a gap was not contrasted.
- `stress_verified` and `stress_issues` copied from the export.
- `inputs`. SHA-256 of the three files.
- `review_required`, `industrial_validation` and `scope`.
  `industrial_validation` is always `false`. With a synthetic source the
  report also carries `evidence` = `syntheticOnly`.

The reader sets no tolerance and gives no pass or fail. Judging the
residual belongs to whoever owns the measurement and its uncertainty.

## Overlay file

`--overlay` writes the validated pairs for plotting. The file is created
exclusively. If it exists, the run is rejected with exit 2 and the file
is left unchanged. It is written only after the whole comparison is
valid.

```json
{"format":"piping-measurements/v1","run_id":"…","network_sha256":"…",
 "probe_node_id":13,"probe_point":"node","channel":"head_m","synthetic":false,
 "samples":[[0.0,250.5,250.0],[0.2,261.5,262.5]]}
```

Each sample is `[time_s, measured_m, predicted_m]`, in increasing time,
with two or more finite pairs. `synthetic` is `true` when the contract
source is `synthetic`. The overlay holds the measured values, so treat
it with the same confidentiality as the measurement.

## Limits

- One channel, one probe and one solve per run.
- No unit conversion, time shift, filtering or sensor model. Sensor
  uncertainty, response time and sampling jitter are not represented.
- Exact time equality means a logger on its own clock must be brought
  onto the export grid by its owner, who then answers for that step.
- Agreement on one channel says nothing about other points, other
  quantities or other events.
