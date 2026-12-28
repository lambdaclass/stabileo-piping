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
| `resolved` | The returned time step, step count, duration, last structural sample time and number of retained modes. The number retained can be smaller than the number requested. Check `reducedModes` and `reducedPeakRatio` for the smaller run. |

The workbench checks the returned event, structural clock and retained modes before offering these results. Editing the form removes the prior results. Each new submission receives a new run ID. The network fingerprint can stay the same across different events. The modal and grid comparisons leave the starting record unchanged.

If a requested reaction history is missing, check the warnings and repeat the event with a smaller selection or shorter duration as appropriate. The load panel withholds the incomplete set. The run record marks `support_history_error` and issues no digests for this set. An empty selection means no reaction history was requested.

The Python readers check the declared selection, structural clock, mode counts and relevant CSVs. Earlier records can lack the three settings fields and the liquid fields together. Removing all of these fields is indistinguishable from an older record. A digest checks the recorded numbers, and cannot establish which choices the operator intended. Retain the original record independently and compare its settings against the intended event before interpreting any loads. Neither settings nor receiver checks authorize a transfer.

### When the stress comparison is unavailable

The smaller basis cannot split a repeated frequency. If no modes remain,
`reducedModes` is zero and `reducedPeakRatio` is null. A zero ratio with a
positive number of modes is a different result. The estimates stay visible
with `stress_verified=false` and `modeNotCompared` in the record and CSVs.
All edge passes are withheld. A finer time grid alone cannot clear this issue.
The Python readers reject a claimed verification for a one-mode result or
an absent comparison in a recorded support or device family.

To reproduce in the public pump-to-vessel example, trip E4 at 1480 rpm with
WR² of 1 kg·m². Use 0.2 s, four minimum reaches, 100 hydraulic points, DLF
zero, 3% damping and probes 5, 7 and 13. Record reactions. With one mode,
hydraulics passes and the peak stress ratio is 0.31724. All 17 edges remain
unverified. With two modes the stress comparison raises no flags and the
support loads still require review. Neither run establishes convergence.

### Check the modal and liquid evidence

### Trace a requested radius that was ignored

If a positive bend radius cannot be applied, the structural calculation can
continue with a straight corner. The history and the occasional result
list those corners in `ignoredBendNodes`. Check the warning for each node.
A terminal or multiway connection, a restraint or applied load at the
corner, an adjacent component, an unsuitable turn or insufficient straight
length can all prevent construction of the requested bend. A modelled bend
with another warning does not by itself trigger this flag.

For a public example, put a frictionless rest at N2 on the pump line.
Run a pump trip on E4 with the history enabled. The review names N2
even if the recorded reactions are at N5 and N7. The run record retains
`resolved.ignoredBendNodes` and the stress flags in the CSVs include
`ignoredBend`. The Python reader checks these together. A pending junction
factor has its own node list and can occur alongside this issue.

Keep the reactions for diagnosis. A value below the allowable remains
unverified and an exceedance still fails. A support sheet refuses to
transfer a supplied occasional result when the receiving model discards a
radius, even when a prior engine supplied a passing verdict without this
field. These guards do not recover the requested geometry.

### Static design with a discarded bend

Open [rotation-bend.json](examples/rotation-bend.json). The turn at N2 has
two legs. The requested radius at the free tip N3 has only one. The solver
issues a warning and solves with a straight corner there. The coupled
stress ratio is about 0.742. The original geometry still needs review.

- Select E2 in Results and inspect N3 in the offline review. Look for
  `ignoredBendNodes` in the static result and `ignoredBend` in the coupled
  issues. The design, the stress assessment and otherwise passing static
  code rows remain incomplete. Every span and the pump loads depend on
  the same stiffness model. The editor identifies the incident runs.
- An exceeded limit still fails. A pump finding explicitly classified as
  advisory stays visible on its own row without turning a geometry hold into
  a coupled failure. A solver error certificate only describes numerical
  error for the model that ran.
- For a control, remove just the terminal radius from the example and
  recalculate. The ratio is unchanged and the geometry hold clears. In
  engineering work first check the intended geometry and connected runs.
  Never discard a physical fitting to clear a warning.

For a saved model with an earlier compiler warning, the workbench recovers
the node from the warning and withholds stale report text. A previously
downloaded HTML file embeds its own viewer. Reopen the project with the
current engine and export again to use these checks.

Repeat with `cargo test -p piping-api --lib ignored_bend` and, from a
current web release, `node --test tests/static-bend.test.mjs
tests/offline-review-browser.test.mjs tests/revision-report.test.mjs`.

### Preserve elbows during sizing

When an elbow is already ignored, U-loop sizing returns the original
network with a list of corners to check. A trial that loses a bend cannot
win the loop search or diameter sweep. Pump relief excludes protected
corners from candidate rests. Inspect the original span and nozzle limits
if no candidate improves them.

In the public rotation example, select E1 and try a loop in +Z. The
workbench keeps the line, selection, results and undo history. Without
the terminal radius the same example meets the sizing checks and needs
no loop. The test in `web/tests/loop-sizing-ui.test.mjs` also constructs
a hot anchored line where the loop adds four nodes and Undo restores
the exact initial network. An improved alternative can still miss a
design target. Check its evaluation after insertion.

### Reaction limits

The solver checks each support before selecting a peak or recording a row, including supports without a requested history. A non-finite time, squared force or moment norm, or simultaneous difference stops the solve and identifies the node. This also covers finite components too large to square. The [cantilever regression](../crates/piping-stress/tests/response_spectrum.rs) deliberately applies an extreme load at a fixed anchor with recording on and off. It exercises the error path only.

For each viscous damper the solver checks force (N), projected speed (m/s), midpoint time and step length (s) before updating the signed force peak and cumulative dissipated energy (J). It also checks the simultaneous full and reduced forces and their difference. Even finite forces of opposite sign can overflow on subtraction. Invalid samples or work stop the solve and identify the device number and node. Equal absolute peaks keep the first signed sample.

The browser checks the full and reduced peak rows for every support before displaying a history, including repeats at other mode counts and time steps. It recomputes the peak magnitude changes and same-time vector differences for force and moment separately. Each comparison uses the existing solver rule, strictly greater than the larger of 5% of the corresponding full peak and 0.000001 in kN or kN·m. Both bases must refer to the same support and use the structural midpoint clock. Only recorded probes have a full series against which to cross-check the saved sample. The reduced series is unavailable, so the browser cannot prove that no larger difference occurred elsewhere.

Each peak carries both the force and moment at its own midpoint. The
reported maximum vector difference must cover every known pair of
simultaneous vectors. At a recorded support the full history supplies the
matching vector at each reduced peak. At other supports only coincident
samples can be checked. Tied maxima retain their earliest occurrence.
A conflict blocks the history receipts. This check cannot reconstruct
unknown samples of the smaller run.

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

## Two staggered pulses on a fixed span

The [signed pulse test](../crates/piping-stress/tests/modal_span_mesh/signed_pulses.rs)
compares **support on pipe** in global axes at both clamps. Reproduce with
`cargo test --release -p piping-stress --test modal_span_mesh fixed_span_signed -- --nocapture`.
The input is a synthetic 12 m water-filled DN150 Sch 40 span with 48 elements.
Its axis is (3, 4, 12)/13. At midspan apply a 1000 N half sine along
u = (−4, 3, 0)/5 from 0 to 35 ms, then a second, overlapping −720 N half
sine along axis × u from 15 to 65 ms. Record through 240 ms at 3.5% modal
damping. The 481-interval grid places the nonzero pulse boundaries between samples.

The independent calculation uses Euler–Bernoulli beam roots, fixed
dimensions, material properties and a closed-form damped response to
each pulse. No solver frequencies or eigenvectors enter the reference.
For each symmetric pair, the shape has integral of its square equal to L,
modal mass μL and forcing φ(L/2) P(t). Recover the transverse shear from
EI φ‴(0) q and the left moment from −EI φ″(0) axis × q. The right shear
has the same sign and the right couple has the opposite sign. Damping
acts on modal motion. This test assumes no separate damping force at the
clamp. The solver uses interval averages while the analytical reference
is evaluated at each exact midpoint.

The error below is the largest absolute discrepancy over all midpoints,
divided by that component's own peak absolute analytical value, then
maximized over six components and both supports. Each component changes
sign. The existing 0.3% transient regression bound applies. Peak norms
are sampled analytical values and can occur at different instants.

| Modes | Intervals | Worst component error | Peak force (kN) | Peak moment (kN·m) | Load check |
|---:|---:|---:|---:|---:|---|
| 2 | 480 | 0.03481% | 0.61042 | 1.57621 | No reduced basis |
| 2 | 481 | 0.03340% | 0.61042 | 1.57619 | No reduced basis |
| 2 | 1920 | 0.00608% | 0.61043 | 1.57622 | No reduced basis |
| 4 | 1920 | 0.00608% | 0.61043 | 1.57622 | Within threshold vs 2 |
| 6 | 1920 | 0.01999% | 0.77747 | 1.74857 | Review vs 2 |
| 10 | 1920 | 0.03201% | 0.78989 | 1.75777 | Review vs 4 |

**Check a larger basis even after a quiet comparison.** The second
bending pair has zero participation under these central forces. Four
modes therefore agree with two. Adding the next pair gives a maximum
same-time vector difference of 0.41911 kN and 0.45741 kN·m against two
modes. These differences are checked separately from the peaks.
Agreement for the same retained modes does not establish convergence.
Even under a static central force P, the first pair alone gives shear
of about 0.660 P per end versus P/2 for the full beam. These are
prescribed mechanical pulses. Hydraulic feedback, physical support
flexibility and measured responses require separate evidence.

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

## Compare two modal runs at each support

In **Water Hammer**, select structural history, choose up to three probes and
enable **Record support loads**. Run the event, then choose **Compare with …
modes**. This repeats the captured network and settings with twice the requested
mode count. Check how many modes the solver retained. The mesh can change too.
The stress, support and damper checks in each column compare that run with its
own reduced basis. The reaction changes below the table compare the two actual
runs.

For each selected support the workbench subtracts the original vector from the
second at every common interval midpoint in global XYZ, acting **on the pipe**.
It reports the largest Euclidean change separately for force in kN and moment
in kN·m. The first equal maximum wins. Times are in seconds. Every solver
interval counts, including any samples after column separation or beyond the
nominal duration. A peak after the nominal duration gets an explicit label.
Pressure samples can be much sparser. The review requires identical saved
hydraulic heads, clocks, duration, event and separation onset. Missing support
records on either side stop the comparison, even if both omit the same node.
A bend with motion only has no reaction entry.

**Export mode comparison JSON** writes `piping-mode-refinement/v1`. Each
entry in `runs` includes its own trace, submitted settings, resolved clock and
mode counts, warnings and verification issues. Each maximum under
`reactions.changes` includes both simultaneous signed vectors and their
difference. The original history CSV and run record stay tied to the first
submission. Editing the event clears the comparison. A small change alone
cannot establish convergence or measured accuracy.

Reproduce with the public pump-to-vessel model, pump trip E4, inertia 1 kg·m²,
1480 rpm, 0.2 s, 4 minimum reaches, 100 target head samples, DLF 0, damping 3%,
probes 5, 7 and 17, and 2 then 4 modes. There are 119 hydraulic samples, 471
structural times and 470 reaction midpoints. At N17 the two scalar moment peaks
differ by about 0.55% of the second peak. The largest simultaneous change is
0.130723 kN·m at 0.119973 s, about 56% of that peak. Its XYZ components are
(−0.010852, −0.109676, −0.070299) kN·m. Force reaches its largest change of
0.048882 kN at a different time, 0.121677 s. Both runs flag support loads for
review even though neither flags stress sensitivity.

## Check the mass in each retained basis

The support history, timeline and run header flag low cumulative translational
mass separately from stress verification and the support comparison. Inspect
each column in **Mode refinement**. The second solve can retain a different
fraction on each plant axis. The run record and each run in the comparison
carry the unrounded fractions in `resolved.modalMass`, with keys `x`, `y`,
`z` and `target`. They come from the basis used for that history. The
water hammer command uses the modal solver's default target of 0.90.

On the public pump-to-vessel example, trip E4 with inertia 1 kg·m², 1,480 rpm,
two modes, four minimum reaches, 3% damping, DLF zero, probes 5, 7 and 13 and
support recording. A 1 ms request isolates the warning. The first few steps
give a quiet support comparison and no stress issues, while the retained mass
is only 17.1%, 20.6% and 1.0% along X, Y and Z. The solver completes the
last interval and can exceed the requested duration. This short window
cannot characterize the event. At 0.2 s the support comparison also flags
sensitivity.

The Python readers report `modal_mass_check` as `belowTarget`, `meetsTarget`
or `unknown`, alongside the raw block and `low_mass_axes`. One low axis
or absent evidence requires review. A present but malformed block or changed
target is rejected. Standalone CSVs always require review.
Keep the original run record with the files. A record is a statement of what
the solver reported and cannot independently establish the accuracy of the
modal basis. Reaching the target gives no convergence or transfer approval.

## Cross-check modal mass in the exports

Keep the run JSON separately. Current records declare
`modal_mass_columns: true`. The traced timeline, support history, selected
sample, reaction differences and damper loads repeat four columns before
the solver diagnostics in every row. They carry dimensionless fractions with round-trip
precision in the order `modal_mass_x`, `modal_mass_y`, `modal_mass_z`,
`modal_mass_target`. Four blank cells mean unavailable. A literal zero is a
reported value. Compare the numbers before rounding to percentages.

Python reports `modal_mass_source` alongside the independent review flags.

| Source | What the reader checked |
|---|---|
| `runAndCsv` | Each supplied row agrees with the retained run on all axes and the target. |
| `legacyRun` | The earlier JSON supplied the values. Its paired CSVs have no modal columns. |
| `csvOnly` | The available rows agree. Keep the result in review until the original run record is checked. |
| `unknown` | No fractions are available. Review required. |

A missing column, partial set of values, different target or contradiction
between exports makes the evidence invalid. Do not combine old and new
formats. The placement probe also checks every original support row before
running the synthetic receiver. The history digest still covers the time and
six signed components on the pipe. The mass cross-check detects disagreement
between files. It cannot detect coordinated edits to both sources or verify
the physical model.

## Read the last interval

The solver completes the final step. Compare the nominal `resolved.durationS`
(including automatically chosen durations) with `resolved.lastSampleS` before
using a peak. Motion samples sit at step boundaries, including time zero.
Reactions sit at interval midpoints. A boundary past the duration can still
have a midpoint inside it.

The run record adds `resolved.sampleWindow`. Its `timelineSamples` and
`supportMidpoints` count positions at or before the duration on each full
clock, independently of probe selection and hydraulic plot decimation.
`lastMidpointS` is the final reaction time. Zero in-window midpoints means
there is no sampled reaction in that window. Avoid treating this as zero load.
The cursors mark later samples. **Last in window** jumps to the last included
reaction when available. Peaks, signed histories, comparison and CSV retain
the complete final step. Allow for that step when replaying loads.

In the public E4 pump trip in `web/tests/surge-window.test.mjs`, 1 ms gives
three intervals. Two midpoints fall inside, and the largest N5 force occurs
at 1.0655 ms outside the window. At 1.1 ms the same peak falls inside while
the 1.2786 ms boundary remains outside. At 0.1 ms the first midpoint is
already outside. These deliberately short events test clock handling only.

## Identify missing traces

For any omitted requested trace the structural result now reports
`recordingOmissions` with one `nodeId`, `quantity` and `reason` per missing
series. The workbench preserves a copy in `resolved.recordingOmissions`
in the run record. Each quantity has a separate 250,000 sample limit.

| Quantity | Reason | What to review |
|---|---|---|
| Either | `sampleLimit` | The whole quantity was omitted. Shorten the recording or select fewer probes. |
| `probeMotion` | `stationUnavailable` | The engine could not pair a unique structural station across the retained modes. |
| `probeMotion` | `nonFiniteMotion` | An invalid displacement made this trace unusable. |
| `supportHistory` | `noReaction` | The engine recovered no reaction. Check whether this node was just a hydraulic probe. |
| `supportHistory` | `incompleteHistory` | The complete midpoint record was unavailable. |

A free bend probe can return motion at the bend midpoint without a load.
A snubber can give that node a reaction. Compare `requested_supports`
with `support_histories`. A missing requested support withholds the
history export and the grid comparison. A missing movement series leaves
unaffected support histories available. The grid report lists missing
movement nodes separately from the peaks it actually compared.

The absence of a reason is normal on older results and complete runs.
Still check the returned series. No omission stands for zero, invalidates
a separate peak by itself or establishes a stress result. The web reader
rejects contradictory reasons, duplicate entries, unexpected probes and
a simultaneous claim of an omitted and a delivered series.

Run these checks in `web/` on a fresh release build.

```sh
node --test tests/surge-recording.test.mjs tests/surge-grid.test.mjs
node tests/surge-recording-limit.mjs
```

The second command uses all 17 probes of the public pump-to-vessel model
through the API. The form accepts up to three. At 14,704 intervals there
are 17 motion traces and 11 reaction histories. At 14,705, motion would
take 250,002 samples including time zero and reactions take 249,985
midpoints. All 11 reaction histories remain. At 14,706 neither quantity
fits. The 11 support peaks remain available in all three runs.

### Cross-check missing traces after download

Keep the original run record separately. With that record the history,
group, receiver, load and measurement readers reject contradictions
between recording omissions, requested quantities, the two sample counts
and retained reactions. The load and measurement readers also check the
motion columns of a supplied timeline. A free probe with no reaction
does not put another support on hold. A lost motion or incomplete
history calls for review. A contradictory file set exits with code 2.

For example, record N17, N13 and N1 in the public pump-to-vessel example
(valve E11 closing in 50 ms, duration 100 ms, four reaches, eight modes).
The time history at N13 contains bend motion. Its missing reaction is
expected. The other two nodes each have 235 midpoint loads. Changing
either of those node IDs into an omitted reaction in the record alone
must reject the download. These tests include a separate synthetic
measurement channel.

```sh
cd web
node --test ../experimental/transient-review/{export,measurement,placed-receiver}.test.mjs
cd ../experimental/transient-review
python3 -B -m unittest discover
```

A CSV alone cannot tell which recordings were requested. Legacy records
and complete runs can both lack the omission list. Automatic probes use
the two event endpoints, whose IDs cannot be inferred from settings
alone. Matching exports checks internal consistency only. It does not
verify the physical model, authenticate a file set or authorize transfer.

## Read the modal solver record

Use **Modal basis** in the history header, the grid comparison and both
columns of the mode comparison. Each run has its own record. Check the
structural warnings for the full messages. These checks are independent
of the stress ratio, retained mass and reaction sensitivity.

The engine returns `structuralHistory.modalDiagnostics`. The workbench
copies it into `resolved.modalDiagnostics` in the run JSON, without the
solver messages. The time-grid review keeps the block for each grid.

| Field | Interpretation |
| --- | --- |
| `nullModeCount` | Number of zero-frequency modes excluded from the retained frequencies. Any positive count requires review of the restraints. |
| `finiteSpectrumReported` | The solver emitted a finite-spectrum note. Read it before interpreting the retained count. This alone does not indicate failure. |
| `solver` | Distinct code and severity pairs. An error requires review. Several warnings can share the same code, including `KnownIssue`. Read the separate messages in the workbench. |

The Python readers report `modal_diagnostics` and
`modal_diagnostics_review_required`. The placement probe reports
`origin.modalDiagnostics`. Missing or null diagnostics, including legacy
records and standalone CSVs, require review. A malformed record or duplicate
pair invalidates the evidence. A warning by itself does not change the exit
status. A clear diagnostic record gives no transfer authorization.

### Match diagnostics to the exported readings

New run records declare `modal_diagnostics_columns: true`. The traced
timeline, selected support sample, full history, reaction comparisons and
damper exports end each row with three columns in this order.

| Field | Contents |
|---|---|
| `modal_null_mode_count` | Number of zero-frequency modes excluded from the retained basis |
| `modal_finite_spectrum_reported` | `true` if the solver reported a finite spectrum, otherwise `false` |
| `modal_solver_diagnostics` | Ordered pairs such as `KnownIssue:warning`, separated by a vertical bar |

Keep an empty last field when the solver reported no codes. For example
`0,false,` supplies a count and flag. Three blank fields mean the
diagnostic record is unavailable. A truncated row is invalid.

Check each row against the separately retained `resolved.modalDiagnostics`.
The Python readers identify the source as `runAndCsv`, `legacyRun`,
`csvOnly` or `unknown`. A record from before this change can be read with
its original files but requires review, even if the run JSON alone says
there were no flags. CSV alone also requires review. The readers reject
a missing column, disagreement between rows or a change to only one file.
Coordinated edits to both sources are outside this check. Keep the
original files together. A matching set still needs independent review
of the solution, signs, units and transfer assumptions.

For a reproducible check, run `node --test tests/surge-history.test.mjs`
from `web/` after rebuilding WASM. The public surge line retains four
requested modes. A synthetic version with nodes 2 and 3 at 0.1 and 0.2 m
returns 12 of 48 with a finite-spectrum note. Both carry a solver warning.
The excluded-mode and solver-error controls use synthetic result data.
A separate under-restrained example failed during extraction and supplied
no completed history. Plant measurements and receiver acceptance remain open.

## Identify a modal mesh limit

Read **Modal mesh** for each run, including a second mode count or a time
grid comparison. Each column uses the final mesh of its own extraction.
The run JSON copies `structuralHistory.meshRefinement` into
`resolved.meshRefinement`. Frequencies are in Hz.

- `limitedEdgeIds` lists the original pipe IDs in ascending order. A straight
  span on each listed pipe would require more than 64 divisions. Review
  subdivision on these pipes and check convergence. The screen lists up to
  twelve IDs and the record keeps them all.
- `targetHz` is the frequency used to build this mesh. When `highestHz`,
  the highest solved modal frequency, exceeds that target, the mesh stopped
  at the 10,000 Hz frequency cap. This can happen with no listed pipes.
- Either condition sets `spanMeshLimit`. Both may occur together. The stress
  check stays unverified. A run without this flag can still need review for
  other reasons, including mass participation and load sensitivity.

In the public pump-to-vessel variant with N17 at X = 420 m, E17 reaches
the division limit at a 10 Hz target even though the highest of two
retained modes is below 10 Hz. A short synthetic line instead reaches
41,862 Hz with no capped spans. Reproduce with
`cd web && node --test tests/surge-{mesh,mesh-ui,history}.test.mjs` after
building the current WASM and workbench. These are diagnostic controls.

The independent readers check the structure of this block and agreement
with the recorded stress issue. Older records can lack the detail. A CSV
alone carries the issue code. To confirm which spans were limited, retain
the run record separately. The CSV cannot authenticate the listed IDs
or frequencies, and these checks never authorize transfer.

## Keep the reaction check without selected histories

Save the run JSON separately from the CSV files. In a time history,
the force and moment peaks cover all reacting supports, including those
outside the selected probe list. The workbench checks the two peak lists,
the signed simultaneous differences and their review flags before it
copies the verdict into `resolved.supportModeCheck`. The accompanying
`resolved.reactingSupports` counts nodes with both peaks. A node can have a
zero reaction. The count is independent of the number of selected histories.

| Check in the run record | Evidence required |
|---|---|
| `withinThreshold` or `review` | A reduced basis, one or more reacting supports and two comparison rows per reacting node |
| `notCompared` | Reacting supports, no reduced basis and no comparison rows |
| `noSupports` | No reacting supports, no history receipts and no comparison rows |
| Both fields absent | Legacy run, unknown coverage, review required |

A partial pair, an impossible row count, or disagreement with a retained
history receipt makes the run record invalid. The load reader also checks
the verdict recalculated from the reaction differences CSV. It rejects a
contradiction even if the run did not request support histories. A timeline
or measurement comparison has no copy of those reaction vectors. It carries
the verdict forward from the record, so agreement at every recorded probe
cannot clear a reaction review elsewhere. A clean support check still
leaves independent stress, damper, mass, diagnostic and hydraulic checks.

In the public [reader regression](../experimental/transient-review/test_support_verdict.py),
changing the sign of one reduced component changes the simultaneous
difference from 39 to 1 at an unchanged full peak of 20. Even when all
CSV flags agree with the edited vectors, the original run record retains
the review. The comparison concerns the aggregate decision and support
count. Those two fields alone cannot detect an edit that preserves both.
No result authorizes load transfer or establishes agreement with plant
measurements.

### Checking the signed reaction differences

Keep the original run record separately. With reaction rows present, the
workbench writes `support_differences_sha256` in that record. Supply it to
`check_loads.py --expect-run run.json` along with the complete reaction
differences CSV and any damper CSV from the same run. The reader rejects
a different digest even if reversing both vectors leaves every norm and
review flag unchanged. The output `support_differences_check` is `matched`
for that comparison, `unknown` (review required) for rows without a digest
and `noRows` when no support comparison file was supplied. A malformed
digest or a digest for zero expected rows is invalid.

Sort by numeric node ID, force before moment. Concatenate these 14
little-endian IEEE 754 binary64 numbers per row, mapping either zero to
positive zero. Use node ID, quantity (0 force or 1 moment), midpoint in
seconds, reduced XYZ, full XYZ, difference norm, full peak norm, reduced
peak norm, vector review and peak review (false 0, true 1). Units are kN
and kN·m. SHA-256 covers the concatenation. Reordering complete rows and
equivalent decimal spellings are harmless.

This checks consistency against a retained record. Someone who can replace
both files can also replace the checksum. The separate history receipts
still cover individual support series. A timeline or history alone cannot
confirm the values in the differences file.
