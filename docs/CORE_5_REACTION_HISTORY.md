# Core 5.0 | Support loads during reversal

Two nearly equal peak magnitudes can hide very different reactions at the same time. In the reversing three-arm example, the two force peaks at N13 differ by 0.047% of the larger-basis peak. At 84.331 ms the two vertical forces are −0.04025 and −0.23797 kN. Their difference is 27.03% of the full peak.

## Inspect a run

In Water Hammer, enable **Structural time history**, request several modes and solve. In **Dynamic support reactions**, look for **Largest same-time differences**. Each row shows one support and quantity. Read the two signed plant vectors at the listed instant. The subsequent peak tables answer the separate question of how large each load becomes over the entire event. All values exclude sustained reactions.

**Export reaction differences CSV** includes both mode counts, node, quantity, units, time, vectors, difference norm, full peak norm and independent flags for changes in the vector and the peak. A one-mode run has no smaller basis and omits this table and download.

### Read the verification fields before transferring loads

`structuralHistory.verified` applies to structural stress. The independent `supportModeCheck` and `damperModeCheck` fields summarize the mode comparison for each family of loads. Each returns `review` if any peak magnitude or simultaneous difference in the family crosses the threshold, `withinThreshold` when a comparison exists and none crosses it, or `notCompared` when there are no comparisons. A small difference alone cannot establish convergence or capacity.

Both CSV exports repeat the following fields on every row so they survive filtering.

| Column | Meaning |
| --- | --- |
| `stress_verified` | The stress check has an explicit positive flag and an empty list of issues. |
| `stress_issues` | Issue codes separated by `\|`, including `spanMeshLimit` and `coarseTimeStep`. Missing evidence gives `unverified`. |
| `load_mode_check` | Aggregate comparison for the entire exported family. Older output missing this field gives `unknown`. Individual rows retain their own flags. |

For a viscous damper, compare the signed force on the pipe along the normalized device axis. `damperSummaries[].forceDifference` stores the first midpoint at which the absolute difference is largest, with both signed samples in N. Its `sensitive` flag uses the larger of 5% of the full absolute peak and 0.001 N. The independent `forceSensitive` flag still compares peak magnitudes. A one-mode run returns null for both comparisons. The two-device regression checks each simultaneous difference against a separate reduced run.

An occasional result with a missing or negative `verified` flag remains diagnostic. Reports retain overloads as failures and withhold passing verdicts for in-limit rows. `supportLoadSheet` rejects these precomputed cases because its structural load fragment cannot carry a verification flag. The workbench lists any omitted unverified cases in the report and sheet JSON so the remaining load columns stay available. Recalculate the omitted cases before transferring their loads. A verified result that exceeds a stress limit can still supply reactions.

A support sheet that failed to converge or used only the initial slope of bilinear stops still exposes its numerical rows for diagnosis. The API returns `transferIssue` and omits the Stabileo fragment and merged model. The workbench keeps the sheet JSON available. A later attempt to export or envelope the saved sheet also checks `converged` and `initialStiffnessOnly`. The `piping-support-loads/2` schema requires an explicit `initialStiffnessOnly` flag, including when false. Regenerate version 1 sheets from the source network before export or enveloping. Older sheets lack this evidence.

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
