# Surge time history of the piping

The `structuralHistory.modalMass` object reports the raw cumulative translational
mass fractions `x`, `y`, `z` and the modal solver's `target`. The
[participation warning](CORE_SUPPORT_HISTORY.md#check-the-mass-in-each-retained-basis)
is independent of the stress and support comparisons. Keep the exported run
record for this check.

`analyzeSurge` can integrate the piping's response to the pressure transient in time, instead of applying each leg's peak force statically with a dynamic load factor (DLF). In the web workbench, open **Water Hammer**, check **Structural time history** and set the duration, the minimum pipe reaches, the modes and the modal damping. **Add viscous damper** places a device between a node and ground. A pipe stress DLF of 0 skips the separate static check.

The same run as a JSON command, with `network` the result of `loadExample` named `pump-to-vessel` (the damper values are arbitrary):

```json
{
  "command": "analyzeSurge",
  "event": {"kind": "valveClosure", "edgeId": 11, "closureTimeS": 0.05},
  "options": {"durationS": 0.2, "minReaches": 16},
  "stress": {
    "timeHistory": true, "dynamicLoadFactor": 0, "modes": 20, "damping": 0.03,
    "dampers": [{"nodeId": 13, "axis": [1, 0, 1], "dampingNsM": 10000, "deadbandMS": 0}]
  }
}
```

Check [which pipe declares each bend](INTEROP_TRANSFER.md#declare-a-bend-on-one-incoming-pipe)
before computing a structural history. A duplicate positive radius at the same
corner stops the structural calculation. Recheck older work when both incoming
pipes declared the bend, even if the recorded stress check was verified.

## Dampers and snubbers

`dampers` are viscous devices given with the analysis. The force is −c·sign(v)·max(|v| − v₀, 0) along the axis, with c in N·s/m and the deadband v₀ in m/s (mm/s in the web form). The axis is normalized. Lock-up, release rate, stroke and hysteresis of a manufacturer's device are not modelled.

The snubbers of the model (`stressData.snubbers`) are another thing: rigid, or with their own stiffness, and active in every dynamic solve. They are part of the modal stiffness here too, and their reactions appear in `supportPeaks`.

## Results: `structuralHistory`

- `timesS`, `maxDisplacementM`, `governingRatio`: one sample per hydraulic step, the initial state included. The displacement is the largest translation over the model's nodes; the node can change from one instant to the next.
- `edgePeaks`: for each edge, the instant of its largest utilization with S_L, S_occ, their sum and the occasional allowable. Member forces are summed over the modes with their sign before the stresses are evaluated. The evaluation is that of the occasional check (ASME B31.3 §302.3.6, k = 1.33). An edge has `passed: true` only if the history is verified and its ratio is at most 1. An unverified estimate keeps the ratio, stresses and peak time for diagnosis.
- `verified` and `verificationIssues` describe the structural history independently of the hydraulic pressure check. Treat older results without these fields as unverified. The following conditions block all edge passes.

| Issue | When it occurs | Follow-up |
|---|---|---|
| `bilinearInitialStiffness` | The model includes bilinear stops. The dynamic response uses only the initial stiffness. | Check yielding and post-yield travel separately. The same limitation blocks occasional and spectrum stress approval even with a fixed load factor. |
| `sustainedContactFallback` | Requested sustained contact failed, gave competing support equilibria or could not be mapped to the modal mesh. | Check restraints and resolve the sustained case. Deliberately linear supports do not trigger this issue. |
| `unverifiedSif` | The history mesh has unresolved or out-of-range stress intensification factors. `unverifiedSifNodes` lists the affected junctions. | Review the fitting and branch declarations, geometry and compiler warnings at each listed node. |
| `ignoredBend` | The structural mesh used a straight corner where the model requests a bend radius. `ignoredBendNodes` lists these corners. | Check the end connections, adjacent components, available lengths, supports and loads at each corner before recalculating. |
| `spanMeshLimit` | A straight pipe needed more than 64 elements or a solved mode exceeded the 10 kHz refinement target. | Subdivide long spans and compare frequencies. |
| `modeNotCompared` | No smaller basis was available. This can occur with one mode or a repeated frequency cluster. | Request more modes and check the time step again. Refining the time grid alone cannot supply a modal comparison. |
| `modeSensitive` | The reduced basis changes the peak ratio by more than 5% of the full peak, or changes the limit verdict. | Repeat with more modes and compare peak forces and stresses. |
| `coarseTimeStep` | The largest integration interval exceeds 1/20 of the shortest retained period. | Refine the hydraulic time grid. |

A true flag means that none of these diagnostics fired. It cannot establish convergence, particularly when no reduced basis is available. Check the time grid and modal truncation independently.

The [API regression](../crates/piping-api/src/lib.rs) adds an upstream valve to the [riser with competing equilibria](CONTACT_AMBIGUITY.md). With eight modes and the lower guide at friction 0.5, the fallback alone blocks every edge pass. At 0.4 the contact solve completes. Explicitly choosing linear supports at 0.5 also avoids the fallback flag. That choice changes the model and cannot resolve the original ambiguity.

- `damperSummaries` follows the device input order. Each entry includes `device` with the original node, axis, coefficient and deadband. The `full` and `reduced` results retain the signed force on the pipe at its first absolute peak (`peakForceN`), the interval midpoint (`peakTimeS`) and the event total `dissipatedEnergyJ`. The solver sums −FvΔt with the final midpoint velocity along the unit device axis. The total excludes modal damping. Reversing the axis changes the signed force and preserves the energy.
- `modalMotion` and `reducedModalMotion` in each damper summary report whether any retained mode can move the device on its axis. The second field is null without a reduced basis. Check [device projection](CORE_5_REACTION_HISTORY.md#check-each-damper-axis) separately from the numerical comparison.
- `forceSensitive` compares peak magnitudes. `forceDifference` compares signed damper forces at each common midpoint and stores the first largest difference. Each check flags changes greater than both 5% of the full peak and 0.001 N. Without a reduced basis `reduced`, `forceDifference` and `forceSensitive` are null. Use **Export damper loads CSV** to compare both bases, peaks and simultaneous samples. See the [independent two-device check](CORE_3_BRANCHED_TRANSIENT.md#two-viscous-dampers-with-velocity-deadbands).
- `supportModeCheck` and `damperModeCheck` summarize the independent load comparisons. Check them alongside stress verification. Both CSV exports carry the [verification fields](CORE_5_REACTION_HISTORY.md#read-the-verification-fields-before-transferring-loads) on every row.
- `damperForcesN`: one row per damper, in input order: the force on the pipe along the given axis at the midpoint of each step, so one sample fewer than `timesS`.
- `supportPeaks`: for each support, the dynamic force (kN) at the instant of its largest norm and the moment (kN·m) at that same instant. Sustained reactions are not included, and the largest moment can occur at another time.
- `supportMomentPeaks` stores the same signed fields as `supportPeaks` at the largest moment norm. Each row has its own midpoint time. Keep each force vector with its simultaneous moment.
- `supportSensitivity` has one row per node with `forceSensitive`, `momentSensitive`, `reducedForcePeak` and `reducedMomentPeak`. Compare the two reduced rows with the corresponding full rows by node ID. An empty array means no comparison. Flags indicate a change in peak norm greater than both 5% of the full value and 10⁻⁶ kN or kN·m. They are independent of the stress field `verified`. Changes in sign or timing alone do not trigger either flag. See the [damped step reference](CORE_3_BRANCHED_TRANSIENT.md#unequal-arms-with-modal-damping).
- Each comparison also includes `forceDifference` and `momentDifference`. Their `reduced` and `full` vectors belong to the same midpoint `timeS` at the largest vector difference. The `magnitude` is the norm of the difference in kN or kN·m. The separate `sensitive` flag compares it with both 5% of the full peak and the same absolute floor. Use **Export reaction differences CSV** to review the [sign and timing check](CORE_5_REACTION_HISTORY.md).
- `frequenciesHz`, `reducedModes`, `reducedPeakRatio`: a second integration with about half of the modes, never splitting a repeated frequency. A warning is given when the two peaks differ by more than 5 % or fall on opposite sides of 1. It indicates sensitivity to the mode count; it does not prove convergence.
- `warnings`.

The hydraulic `pass` and the optional static check `occasionalStress` are independent of the time history. The DLF does not multiply the forces integrated here.

### How to interpret a limited mesh

Check `dynamicLoadFactors.spanMeshLimited` for computed factors and `spanMeshLimited` in the modal result for a spectrum. When the modal mesh reaches a limit, the occasional check using those modes reports `verified: false`. Both case and edge passes are withheld. A fixed factor does not use those modes, so an issue in the optional history alone leaves that static check unchanged.

### Check junction factors in occasional cases

Each occasional stress check uses the unresolved stress intensification factors from its own compiled model. A nonempty `unverifiedSifNodes` list withholds the case and edge passes. The case retains its ratios, forces and displacements. The element report identifies the adjacent edges as incomplete for SIF and keeps overloads visible as failures. Recalculate older cases to obtain this check. The support sheet also checks the receiving model before accepting a precomputed occasional result. Older files could carry a positive flag despite an unresolved factor.

This applies to fixed and calculated surge factors, seismic and wind loads, the occasional check accompanying a spectrum and each calculated slug bend case. A spectrum without an occasional check has no such stress verdict. For a reproducible example, move N3 of the pump-to-vessel example by +0.35 m in X. Inspect N3 in both the fixed-factor and calculated-factor checks. The independent modal mass review applies to the latter.

The workbench highlights history issues beside the hydraulic verdict. An unverified ratio below the limit remains available for diagnosis. A ratio above the limit still displays as over limit. The occasional summary and CSV use INCOMPLETE for unverified checks within the limit and FAIL for overloads.

To repeat the regression tests, build the current WASM and web app first, then run from the repository root.

```sh
cargo test --release --locked -p piping-api --lib dynamic_
cargo test --release --locked -p piping-stress --test modal_span_mesh
(cd web && node --test tests/verification.test.mjs)
```

## Method

The method of characteristics gives, for each leg, the thrusts −A·Δp at its start and +A·Δp at its end along its axis, relative to the steady state. Every step is kept, whatever the chart decimation; more than four million leg samples are refused. With `recordLegForces` the result also returns `legForceTimesS`, `endThrustsN` and their sum `forceHistoryN`.

The modal equations start from rest and are integrated with the implicit midpoint rule. The damper force is solved together with the midpoint velocity; an error is returned if that iteration does not converge. At an elbow, the corner is represented by the middle of the arc.

Member forces are recovered from Kφ = ω²Mφ on the free degrees of freedom. Reactions add the projected excitation on the restrained degrees of freedom and subtract the load applied directly to them. Like the stresses, they come from the elastic member forces: the modal damping force is not added.

## Limits

- Supports are linear: no lift-off, gaps or friction during the transient. S_L does include the support states of the sustained case when nonlinear contact is on.
- The pipe's motion does not act back on the fluid.
- Residual flexibility and missing mass of the truncated modes are not included, so a leg's axial force away from the retained modes can be underestimated.
- Hoop stress from the transient pressure is not included; the hydraulic result checks pressure separately.
- A warning is given below 20 steps per shortest retained period. It does not detect a coarse hydraulic grid: in the `pump-to-vessel` example (valve 11 closing in 0.05 s, 0.5 s, 20 modes, 3 % damping, no dampers) the peak utilization is 2.85 with 4 minimum reaches (the default of the command), 2.52 with 16 (the default of the web form) and 2.55 with 64. For a real model, raise the modes and the reaches independently until the quantities of interest settle.
- Modes that are not orthogonal in the mass matrix are refused, since superposing them would count motion twice.

## Verification

- `crates/piping-stress/tests/response_spectrum.rs`: a step force at the tip of a cantilever against the closed-form first bending mode: shear, moment, stress, displacement and time of the peak within 0.3 %.
- `crates/piping-stress/src/dynamics/transient.rs`: the integrator against analytical oscillators, energy dissipated by a coupled damper, second-order convergence in time.
- `web/tests/surge-history.test.mjs`: the wasm module with 20 and 40 modes, and 8 and 16 minimum reaches, on one example. Displacement and utilization change less than 2 % and the damper force less than 5 %. Those are regression limits for that example.

The synthetic branched network has an independent out-of-plane frame comparison with prescribed loads. A full industrial network comparison and manufacturer validation of the damper law remain open.

## Review the modal basis for each result

In **Water Hammer**, select **DLF per leg from the piping modes** to see the cumulative mass in X, Y and Z used to extract the natural frequencies. Read it with the occasional stress ratio. A fixed user factor has no modal basis. The separate time history reports its own mass alongside its verification issues.

The response spectrum and CIRSOC spectrum forms now accept a mode count (default 12). Edit the count to clear the previous result and run again. Compare the participation, the governing run and the stresses. The summary identifies axes below the actual target using unrounded fractions. A low value on any axis, an unresolved mesh limit or missing evidence makes an otherwise passing occasional check read **Review** in the workbench. An exceeded ratio still reads **Fail**. Meeting a mass target alone cannot establish convergence of a reaction or a stress.

The API keeps the stress-specific `verified` and `passed` values. Read them with the basis before using results.

| Calculation | Evidence | Basis |
| --- | --- | --- |
| Modal or spectrum | `minMassParticipation` and `cumulativeMassRatioX/Y/Z` in the modal summary | The actual requested target. Older summaries may lack the target. The legacy `meets90PercentMassX/Y/Z` keys compare against that target even when it differs from 90%. |
| Computed DLF | `dynamicLoadFactors.modalMass` with `x`, `y`, `z`, `target`, plus `modalConditionId` and `stressConditionId` alongside it | The first operating condition (null for ambient) with default stress options supplies the modes. The oscillator uses the specified damping. If the occasional condition differs, review both. |
| Transient | `structuralHistory.modalMass` | Uses the requested condition and stress options. Never substitute the DLF record. |

On the public `pump-to-vessel` example the +X CQC spectrum with the engine's example curve and the occasional check gives X participation of 3.62% with one mode and 71.62% with twelve. The governing ratio moves from 0.402 at E8 to 1.022 at E10. Both are below the 90% participation target. The CIRSOC test with zone 4, SC and k = 1.33 uses a different curve. Its twelve-mode ratio is 0.969 and is flagged for review. These are software tests on example spectra. Site spectra, project-specific settings and checks against independent measurements remain separate.

Reproduce with the matching WASM build and `cd web && npm run build && node --test tests/modal-coverage*.test.mjs`.

### Diagnostics for the retained basis

Check [the modal solver record](CORE_SUPPORT_HISTORY.md#read-the-modal-solver-record)
for each calculation. Modal analysis and each spectrum store `modalDiagnostics`
on the modal summary. A computed factor carries its own record in
`dynamicLoadFactors.modalDiagnostics`. A fixed factor has no modal extraction.
The workbench flags excluded zero-frequency modes, solver errors and missing
or unreadable records for review. It preserves a failing stress result.
Warnings and finite-spectrum notices are displayed separately from those
reasons for review. Read the full messages before interpreting the result.

The two-node free-torsion example in `web/tests/modal-coverage.test.mjs`
exercises the WASM modal and spectrum commands directly. The commands retain
two positive modes and report one zero-frequency mode. The normal project
import rejects the static mechanism, so this case is a command-level control.

The transient extraction reports excluded zero-frequency modes,
finite-spectrum notice presence and distinct warning or error codes under
`structuralHistory.modalDiagnostics`. A positive excluded count or an error
holds load review independently of `verified`, which refers to stress.
Retain the run JSON when reviewing any signed series outside the workbench.
[Compare the three diagnostic columns](CORE_SUPPORT_HISTORY.md#match-diagnostics-to-the-exported-readings)
on every row against its run. Older exports without the columns require review.
