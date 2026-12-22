# Review pressure changes between operating conditions

An expansion ratio can be low even when a pressure change moves the pipe or redistributes support loads. The displacement calculation subtracts the sustained solution for each operating condition. It can therefore remove a pressure contribution that matters to the review.

## Follow a pressure change in the workbench

1. Solve a network with at least two operating conditions. For a simple example, give the same line 10 bar gauge in A and 5 bar gauge in B.
2. Open **Issues → Incomplete → Review pressure changes**. The same tables are available under **Results → Reports → Pressure changes** when the result contains pressure differences.
3. Select a run number to locate it in 3D. Read the table heading for the direction of the pair. ΔP is the second value minus the first. In the example, ΔP is −5 bar.
4. Review the whole range. Compare the installed and held support states, reactions and operating displacements. A local change can move other runs.

| Basis | From and To | Shared |
| --- | --- | --- |
| Applied | Pressures the stress calculation used after overrides | Empty |
| Masked | Pressures the inputs would specify without the common hydraulic default | Gauge pressure the calculation used for both conditions |

For example, a masked row with 10 and 5 bar and a shared value of 7.19 bar means the two stress calculations both used 7.19 bar on that run. Their results cannot establish the response to the specified 5 bar drop. One pair can contain both kinds of rows. Runs with equal pressures are omitted from the table.

## Share the evidence

The current report CSV, full CSV and print view use the workbench pressure units. The engine's Markdown and HTML reports show pressures in Pa. In saved results, inspect `evaluation.stress.conditionRanges[].edges[].pressureChange`. The two values are `fromPa` and `toPa`. A present `sharedHydraulicPa`, even zero, identifies a masked change.

A pressure review alone leaves the design **INCOMPLETE** and excludes it from feasible optimization results. Independent failures still give **FAIL**. Missing range verification in older results requires a fresh solve. A pair with incompatible structural models has no numerical comparison to display. Check the solver diagnostics even if the pressure table is absent.

The table explains why a review is open. It does not compute a pressure-cycle allowable or establish suitability for service. See [known limitations](KNOWN_ISSUES.md) for the displacement calculation and reference tests.

See the [independent pressure-range validation](PRESSURE_RANGE_VALIDATION.md) for the six-condition example, input checks and report regressions.
