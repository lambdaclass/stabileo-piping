# Transient loads at a support

Use **Water Hammer → Structural time history → Support probe** to record the six loads at a support during an event. The three probe slots are shared with hydraulic heads and motion. Selecting a support adds its node ID and checks **Record support loads**. To free a slot, edit the probe IDs. Typing IDs by hand also works if at least one is a support and the box is checked.

## Read the event

1. Run the event and check the hydraulic, separation, modal and stress warnings. The panel starts at the first peak of the selected support's force magnitude.
2. Choose **On pipe** for the support acting on the pipe, or **On structure** for the pipe acting on the support. Both the force in kN and the moment in kN·m reverse together. All components use global plant axes at the support. Both directions exclude the sustained load. No force or moment has been transported to a beam centreline.
3. Use the time slider, arrows, a trace or a signed minimum or maximum to read six simultaneous components. Each trace has its own scale and a dotted zero line. Changing supports preserves the time. **Peak |F|** and **Peak |M|** seek the first maximum of each vector norm. Combining the six individual extremes could create a load that never occurred.
4. Check [three time grids](CORE_SURGE_GRID.md#workbench). Each grid uses its own recorded reaction midpoints up to the requested duration. The primary comparison stops strictly before the earliest column separation. When all three separate on the same pipe, the optional comparison includes cavity response. A finer request can change wave speeds and spatial discretisation.

The public pump example illustrates the difference. Close E11 over 0.05 s, request 0.2 s, 4 minimum reaches, 100 hydraulic history points, DLF zero, 8 modes, 3% damping and probes 13, 5 and 7. At N5 the peak force is 43.238 kN at 174.95 ms. The peak moment is 4.3177 kN·m at 105.48 ms. This example fails hydraulic checks, includes column separation and requires modal review. The last two grids change the full-window peak force by about 8.1%. These are sampled simulation results. No field measurements were used.

## Check the submitted event

Use **Export run record JSON** or **Save run record**. The two buttons save the same record for the original calculation. The summary shows the requested duration and the last structural sample separately. A 200 ms request in the example above produces 470 steps of about 0.4261902 ms. Its last structural sample is at 200.3094 ms. The two support histories contain 470 midpoint loads each. The hydraulic head probes have a separate, potentially shorter sequence of saved times.

New `piping-load-review/v1` records retain three additional fields.

| Field | What to review |
| --- | --- |
| `settings` | The submitted event, hydraulic options and stress options as sent to the solver, before any refinement. Damping is a fraction, damper deadband is in m/s and time is in seconds. Omitted settings use engine defaults. |
| `requested_supports` | The selected reaction nodes. Other probes can track head or movement only. A node with a snubber can have a dynamic reaction even when its static support is free. |
| `resolved` | The returned time step, step count, duration, last structural sample time and number of retained modes. The number retained can be smaller than the number requested. |

The workbench checks the returned event, structural clock and retained modes before offering these results. Editing the form removes the prior results. Each new submission receives a new run ID. The network fingerprint can stay the same across different events. The modal and grid comparisons leave the starting record unchanged.

If a requested reaction history is missing, check the warnings and repeat the event with a smaller selection or shorter duration as appropriate. The load panel withholds the incomplete set. The run record marks `support_history_error` and issues no digests for this set. An empty selection means no reaction history was requested.

The Python readers check the declared selection, structural clock, mode counts and relevant CSVs. Earlier records can lack the three settings fields and the liquid fields together. Removing all of these fields is indistinguishable from an older record. A digest checks the recorded numbers, and cannot establish which choices the operator intended. Retain the original record independently and compare its settings against the intended event before interpreting any loads. Neither settings nor receiver checks authorize a transfer.

### Check the modal and liquid evidence

The browser checks the full and reduced peak rows for every support before displaying a history, including repeats at other mode counts and time steps. It recomputes the peak magnitude changes and same-time vector differences for force and moment separately. Each comparison uses the existing solver rule, strictly greater than the larger of 5% of the corresponding full peak and 0.000001 in kN or kN·m. Both bases must refer to the same support and use the structural midpoint clock. Only recorded probes have a full series against which to cross-check the saved sample. The reduced series is unavailable, so the browser cannot prove that no larger difference occurred elsewhere.

For example, with a full peak of 10 kN, simultaneous vectors (5, 0, 0) and (2, 0, 0) kN differ by 3 kN even if both force peaks agree. The support requires review. An inconsistent flag blocks the result and the history digest. The comparison detects sensitivity to retained modes. It cannot establish convergence.

The Python run-record readers also compare the declared liquid source with the submitted options. A frozen operating state must carry the selected thermal state and match the hydraulic density, viscosity and vapour pressure. Project constants cannot be combined with a frozen state. These checks establish consistency within the record. Verify actual physical properties independently.

## Combine recorded supports

Select **Combine supports** after recording two or three support histories. All requested supports must have a record. Use the checkboxes to choose the load path to review. This is a resultant for the selected supports only. A missing support invalidates the group option, and selecting fewer than two hides the plots and exports.

The group always shows the dynamic increment **on the structure**. Choose the plant origin, a recorded node or a user point in millimetres. The displayed coordinates and saved review use metres. At each interval midpoint, reverse both signed vectors from the on-pipe history. With the arm from the reference to the original model node, sum the forces and the moments including each arm cross force. This uses the model node coordinates at dispatch. It assumes no additional offsets to a seat or beam. The lower table shows the individual contributions about the selected point at the cursor. Its force columns are in kN and its moment columns in kN·m.

The example above gives 470 midpoints at N5 and N7. The peak resultant moment about the plant origin is 428.27 kN·m at 174.95 ms. The hydraulic failure, column separation and modal review also apply to this sum. Moving the point changes moments and can change their peak time. Forces remain unchanged. The group excludes static loads, support flexibility in a receiving model and any response calculation.

Save the group JSON, the run record, the original network and one on-structure CSV per included support. Keep the model and all downloads private. Tell the reviewer which supports and origin were intended independently of the files. Preserve every byte of the network JSON. For the example, rename the downloads as below and run the following command from the repository root.

```sh
python3 -B experimental/transient-review/support_group.py \
  --run run.json --network network.json --review group.json \
  --support 5 --support 7 --origin-m 0 0 0 \
  --history n5.csv --history n7.csv
```

The separate reader checks the network fingerprint, original event, support positions, receipt, checks and histories. It reconstructs each simultaneous row and eight peaks, keeping the full signed row at the first occurrence of each absolute extreme. Exit 2 rejects inconsistent files. Exit 0 indicates file agreement, including any warnings. It gives no design or transfer approval. The files alone cannot establish who calculated the model or whether the selected nodes transfer to the same structure.

## Send and verify the history

**Export support history CSV** writes one support in the chosen direction. **Export current row** keeps the sample number within that file. **Save run record** writes the JSON for the original solve. Retain the JSON independently of the CSVs and agree on the intended node and direction with the recipient. Keep the original precision when opening the CSVs in a spreadsheet.

Run the check from the repository root. The current row is optional.

```sh
python3 -B experimental/transient-review/check_support_history.py \
  --expect-run run.json --node 5 --side onStructure \
  --history history.csv --sample sample.csv
```

- Exit 2 rejects the files. Check the requested node, direction, run, clock, missing data, edited values and evidence.
- Exit 1 means the files matched with issues requiring review. The public example above should return 1.
- Exit 0 means the checked fields matched without flags. All outcomes leave load transfer, load combinations and capacity checks to engineering review.

The run record retains a SHA-256 digest per recorded support, independent of display direction. Each row contributes seven little-endian binary64 values in chronological order, starting with seconds followed by Fx, Fy, Fz, Mx, My and Mz on the pipe. Zero has a positive sign. The reader converts structure loads back to the pipe convention before checking. This detects a change relative to a trusted record. Someone replacing both files could generate a new matching pair.

## Solver contract and limits

The optional `analyzeSurge` fields are `stress.timeHistory: true`, `stress.recordSupportHistory: true` and explicit `options.historyNodes`. The solver records `structuralHistory.supportHistory` for the selected supports on the full retained modal basis. Each entry contains `nodeId`, `timesS`, `forceKn` and `momentKnm`. One sample represents the midpoint of each structural interval. Displacement uses interval boundaries and hydraulic heads can have an independent stride. The plots preserve extrema per bin while the cursor and exports use all samples.

Free nodes have no support row. Above 250,000 requested node-interval samples the engine omits the quantity with a warning. Choose fewer probes or shorten the event. Missing data never supply a zero reaction. The panel checks both peak times and companion vectors before export. The comparison does not bound peaks between samples, establish convergence or validate equipment against field data.

Build WASM and the web app, then run these checks from `web/`.

```sh
node --test tests/surge-support.test.mjs tests/surge-grid.test.mjs
python3 -B -m unittest discover -s ../experimental/transient-review
```

## Check the structural time step

In **Water Hammer**, record support reactions, select **On structure** and open **Check the structural time step**. Enter a whole number of receiver steps over the computed structural duration, including its final interval. **Match count** and **Double count** use the number of source midpoints. The preview accepts 1 through 200,000 steps, the receiver's current limit.

The left column uses every signed midpoint from Piping. The receiver column applies the force record convention observed in [Stabileo's native solver](CORE_RECEIVER_PROBE.md). For a duration T and count n, evaluate the six simultaneous loads at k·(T/n) from k = 0 through n. Ramp from zero to the first midpoint, interpolate linearly between records and hold the final vector to T. These end conditions are assumptions. By default the preview preserves plant axes, assumes no offset, and performs no structural solve.

- The first two rows show the largest force and moment magnitudes with their respective times. Axis rows retain the sign at the first largest absolute value. Opposite signs can indicate that different cycles govern.
- Loss is 100 × (1 − receiver magnitude / recorded magnitude). A dash indicates a zero source magnitude. The JSON keeps full precision, the six simultaneous values at each peak, directions, run trace, source digest and review flags. Its values are for review only.
- Keep the complete CSV and run record. The default clock review contains extrema only. Before transferring loads, check the receiving node, axes, lever arm, units, time origin and sustained loads. Stabileo ignores its model's static loads when a force history is supplied. Its current web interface cannot import this arbitrary history.

In the public pump example at N5, 470 receiver steps sample the 43.238 kN peak as 42.680 kN, a loss of 1.29%. At 940 steps all eight peak magnitudes agree to numerical precision. Doubling works for that uniform midpoint spacing. It says nothing about peaks between recorded samples, or the reliability of post-separation loads. See the [independent sampling study](CORE_PEAK_SAMPLING.md) and [hydraulic grid comparison](CORE_SURGE_GRID.md).

## Map a support to a structural node

Choose **Map to a structural node** in the time step check. Enter the receiving node, rotation about Z in degrees and the three coordinates of the offset **from the receiving node to the support** in millimetres. Enter that vector in receiver axes. Both frames must be Z up. A positive 90° turn maps plant X to receiver Y. Check the node and placement against the structural model independently.

The record acts on the pipe. For each instant the workbench evaluates F = −R Fpipe and M = −R Mpipe + r × F, with r in metres. It then samples the mapped history on the receiver clock. Use the chart or arrow keys to inspect the moment magnitudes at the two points and all six signed components at the node. Shading marks the interval from column separation onward. **Peak |M| at node** returns to the first largest recorded node moment. Changing the support or load side clears the mapping. Invalid inputs hide the previous result and disable its download.

Save **Export placement review JSON**, the **On structure** history CSV and the run record separately. The CSV remains in plant axes. The placement JSON includes every transformed midpoint as [seconds, Fx, Fy, Fz, Mx, My, Mz] in kN and kN·m, with the offset in metres. Retain the record independently. A party with control of all three files could replace them together.

Reproduce the public pump example from the repository root after building the web app. Use an empty destination. This browser test saves both placements in one run.

```sh
out=$(mktemp -d)
(cd web && PLACEMENT_EXPORTS="$out" node --test tests/receiver-placement-ui.test.mjs)
python3 -B experimental/transient-review/receiver_placement.py \
  --review "$out/review.json" --history "$out/history.csv" --run "$out/run.json" \
  --support 5 --node 8 --angle-deg 90 --offset-m 0.03 -0.02 0.04 --steps 940
```

Supply the expected support, node, rotation, offset and step count from the intended placement. To verify the second export, substitute `oblique.json`, 27.3 degrees and 470 steps. The independent reader requires Python 3.9 or newer. Exit 2 rejects the input. Exit 0 means that the files and the stated mapping agree. Review the warnings even on exit 0. Both public runs fail hydraulic checks and need modal review. The reader checks the spreadsheet-safe condition text, so a condition beginning with a formula character and its apostrophe-escaped spelling may be indistinguishable.

At 90° the moment at the seat peaks at 4.318 kN·m and at the receiving node at 4.443 kN·m, both at 105.48 ms. The force peaks at 174.95 ms. At 27.3° the node moment peaks at 4.329 kN·m. The [native receiver check](CORE_RECEIVER_PROBE.md#check-the-mapped-browser-export) measures what reaches the integrator. Both exports are for review only. They cannot certify a mapping, a structural response or a load combination.
