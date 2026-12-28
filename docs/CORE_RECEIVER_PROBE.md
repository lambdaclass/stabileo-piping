# Receiving a transient support history in Stabileo

This note records what Stabileo can do today with a Piping [support history CSV](CORE_SUPPORT_HISTORY.md). Its six simultaneous components use plant axes, the `onStructure` sign and midpoint times. It was checked against Stabileo commit `31d33fe708` by reading the source and by running its real time-history solver on synthetic data.

**Result.** The engine accepts arbitrary six-component nodal force records at arbitrary times. The [clock preview](CORE_SUPPORT_HISTORY.md#check-the-structural-time-step) exposes its start ramp, interpolation and final hold. The receiving web app lacks a file import for these histories. This probe checks input sampling only.

## Run the probe

Run the probe from the repository root with `../stabileo` checked out beside it.

```sh
node experimental/transient-review/receiver-probe.mjs
```

It needs a Node that runs `.ts` imports directly (checked on 26.13), the Rust toolchain Stabileo pins and its crates already in the local cargo cache. It builds offline and takes about 40 s. It copies `engine/src` and the manifest to a temporary directory, adds one binary for both `solve_time_history_3d` and its native traced variant, and deletes the copy afterwards. Nothing in `../stabileo` is written. `--keep` retains the copy and `--stabileo DIR` points elsewhere.

- Exit 0 means every observation below still holds.
- Exit 1 means the receiver changed. The `changed` list names the observation.
- Exit 2 means the probe could not run.

The history comes from Piping's own `supportHistoryCsv` and passes `supportHistories`. It has 50 samples at 4 ms, starting at 2 ms, on node 5. The structure is Stabileo's public fixture `engine/tests/fixtures/ex-3d-portal-frame-input.json`, loaded at free node 8. That node is a stand-in. This experiment assumes a mapping for testing.

## What accepts nodal forces

| Route | Arbitrary six-component history | Evidence |
| --- | --- | --- |
| Engine `solve_time_history_3d`, field `forceHistory` | Yes | `engine/src/types/input.rs` `TimeHistoryInput3D`, `TimeForceRecord3D`; probe `acceptsSixComponentRecords` |
| Web app time-history panel | No | `web/src/lib/engine/dynamics/time-history-spec.ts` `ForceSpec`: a sine or a step, one of `x`, `y`, `z`, no moments, no file |
| Ground acceleration (`groundAccelX/Y/Z`, record files) | No | A base motion applied through the mass. A support load has no equivalent ground motion, so the probe does not convert one |
| Static load cases | No | No time. The six signed minima and maxima never occurred together |

Each record is `{time, loads: [{nodeId, fx, fy, fz, mx, my, mz}]}`. The engine interpolates linearly between records.

## What the probe observed

1. **The engine assumes a ramp.** The engine always integrates from t = 0 and has no start-time field. Before the first record it scales that record by `t / t0`, a ramp from zero. Adding an explicit zero record at t = 0 gives a bit-identical response (`implicitRampEqualsExplicitZero`). Holding the first sample from t = 0 instead changes the peak-normalised response by 1.6% in this example (`startAssumptionChangesResponse`). The midpoint clock never has a sample at t = 0, so every transfer meets this.
2. **A step between records interpolates both loads.** The engine evaluates loads at `k · timeStep`. The original response experiments take 99 steps at 2 ms. Odd steps land on the midpoints and the run ends on the last record at 198 ms. The three clock experiments below continue to 200 ms and check the final hold.
3. **There is no load side.** The `onPipe` file is accepted and mirrors the response exactly. The record schema rejects any extra field (`unknown field loadSide`), so side, axes, units, clock, scope and run identity cannot travel with the data. The receiver's wrapper must check them first, as the probe does.
4. **Time order is not validated.** Reversed records are accepted and change the response by more than 100% of its peak. Only finite values and existing nodes are checked.
5. **Static loads are dropped.** With `forceHistory` present the model's own loads are not applied. This matches `dynamicOnly`, but nothing combines the result with sustained load.
6. **The output is motion only.** Displacement, velocity and acceleration histories per node. `peakReactions` is withheld with a diagnostic stating that no total reaction history exists. There are no member force histories.
7. **Stabileo warns about its own solver.** Every run returns known issue #760, `TH-RECIPROCITY`. Linear time history has failed reciprocity checks by up to a factor of 33 and the affected inputs are not isolated. It also returns #370 on omitted rotary inertia.

## Clock preview checked against the native load vector

The probe runs the same 50 `onStructure` records at their original times on three grids, each lasting 200 ms. The axes coincide by assumption. In the same offline build, `solve_time_history_3d_traced` returns the raw load vector `DynamicTrace.f` at step zero and every integration step. The native wrapper uses `DofNumbering::build_3d` and `global_dof` to locate the six free degrees of freedom at node 8. It checks the trace width against the free count and rejects any load outside those six positions. This direct indexing applies to the public portal, which has no dependent degrees of freedom.

All 178 vectors matched the expected samples of this fixture. The initial vector was zero. Each interior step either coincided with a CSV record or took the average of its two neighbours. All three runs held the 198 ms vector at 200 ms.

| Steps | Step (ms) | Peak force norm at time (ms) | Force loss | Peak moment norm at time (ms) | Moment loss |
| ---: | ---: | ---: | ---: | ---: | ---: |
| CSV | 4 | 2.513991 at 10 | — | 0.403394 at 162 | — |
| 25 | 8 | 2.458945 at 8 | 2.190% | 0.380258 at 160 | 5.735% |
| 50 | 4 | 2.459910 at 100 | 2.151% | 0.389749 at 164 | 3.383% |
| 100 | 2 | 2.513991 at 10 | 0% | 0.403394 at 162 | 0% |

The numbers use the CSV scales of kN and kN·m without conversion. Loss compares absolute peak magnitudes in the trace and CSV. A small loss can hide a change in sign or timing. At 50 steps the signed maximum by magnitude of Mz shifted from −0.119970 at 6 ms to +0.112106 at 92 ms, a 6.554% loss. The 4 ms step matches the spacing but misses every midpoint.

The probe compares these native peaks and the original CSV peaks with [receiverClock](../web/src/receiver-clock.ts) on the same synthetic `onPipe` row. For each norm and all six signed component extrema, it checks peak value, time, the six simultaneous components and loss percentage. All 24 comparisons matched within `1e-12 × max(1, |a|, |b|)`. The JSON report lists each grid under `receiverClocks` with `heldLast`, `metrics` and `differences`. A mismatch makes `observed.receiverClockMatchesNative` false and returns exit 1. Matching the applied load does not establish convergence or accuracy of the structural response.

## Not verified

- Whether plant X, Y, Z in Piping match Stabileo's global axes for a given project, including which is vertical. The fixture's columns run along Y.
- Units. Stabileo's web code labels nodal force amplitudes in kN. The engine's moment unit was not traced.
- The WASM build. The probe compiles the same Rust entry natively.
- Any real plant structure, node mapping, or the offset between a pipe support and a beam centreline.
- Accuracy of the structural response. The probe checks reception, and item 7 stands.

## What a transfer still needs

- Stabileo needs a file import for six-component nodal histories in the web app, a declared rule for the interval before the first sample and after the last, ordered-time validation, reaction and member force histories, and resolution of #760.
- The two programs need to agree on the load at t = 0 or an explicit statement that the event starts from rest, the axis and unit mapping, and the support-to-structure node and offset.
- A receiver wrapper that runs `check_support_history.py` first and refuses anything other than `onStructure`, `plantXYZ`, `dynamicOnly` and `midpoint`.

## Check the mapped browser export

Run the [placement example](CORE_SUPPORT_HISTORY.md#map-a-support-to-a-structural-node) first, including the independent Python checks for both files. With the same output directory and a sibling Stabileo checkout, run the following from the repository root.

```sh
node experimental/transient-review/placed-receiver.mjs "$out/review.json"
node experimental/transient-review/placed-receiver.mjs "$out/oblique.json"
```

The probe accepts the simple unquoted public CSV layout. It checks the source record digest, recomputes the transformed rows and compares the recorded peaks. Add `--origin-only` to stop there. The native path reuses the previous probe's temporary offline build. It runs a synthetic portal with and without the moment contribution from the offset and records the applied load at every integration step. Both paths report the status of the original calculation separately from differences at the receiver.

- Exit 0 requires agreement and clear source checks. It never authorizes transfer.
- Exit 1 reports changed observations, incomplete evidence or a source requiring review. Read `origin.supportChecks`, `origin.modalMass`, the device checks and `changed` separately. Both public placements return 1 even when every mapped value agrees.
- Exit 2 denotes invalid or contradictory evidence, refusal or a missing prerequisite.

The probe checks the CSV flags on every row against the run and placement records. Unverified stress (including a pending branch factor), utilization above one, support sensitivity, hydraulic warnings, violations, failed checks and column separation all require review. Counts and peak utilization come from the record. A support trace alone cannot establish them. The [Python placement reader](CORE_SUPPORT_HISTORY.md) reports `review_required` separately and uses exit 0 for consistent files even when review is required.

| Turn and receiver steps | Mapped rows reproduced | Instants checked including zero | Peak force lost | Largest added couple |
|---|---:|---:|---:|---:|
| 90°, 940 | 470 | 941 | 0% | 1.58 kN·m |
| 27.3°, 470 | 470 | 471 | 1.29% | 1.55 kN·m |

At Stabileo revision `31d33fe708`, all six input components and the added couple agreed at each instant. All eight sampled peak checks matched. The probe also exercised an absent node and 200,001 steps. These were rejected. The six-free-DOF check is local to the probe.

This test treats the portal's node 8 as a numerical input point. Its columns follow Y, while the workbench placement assumes Z up. Never infer a project axis convention from this test. The browser in this exercise is Piping. The receiving solver runs natively. Structural response accuracy, especially issue #760, real project units and geometry, sustained actions and receiving application import remain open.
