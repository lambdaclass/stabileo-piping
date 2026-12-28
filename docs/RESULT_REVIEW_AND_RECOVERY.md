# Opening a model and checking the results

## Open, stop and recover

Use **Import** or drop a project onto the workbench. A separate worker reads the file and, when WASM is available, calculates the project. The dialog shows the source name, file size, elapsed time and current operation. The time is elapsed wall time. Large contact problems may spend minutes in the solver without sending progress events.

- Choose **Stop import** or press **Esc** to keep the previous project, results and revision history. Dropping a replacement file stops the earlier attempt. A failed import leaves the project in place.
- For a CAESAR II XML with possible reducers, review the candidate list before committing anything. Confirm only documented fittings. Cancelling the second solve discards the proposed changes and the preliminary pipe-only result.
- After a browser reload, **Stop recovery** opens the example with autosave paused. Use **Download original** to retain the original inputs or reload to retry. **Replace original** requires confirmation.
- Editing a model with 200 or more runs uses a worker for the regular coupled solve. Stopping leaves a draft. Results and reports are unavailable until a successful solve. Save to download the draft, retry with **Solve**, or undo the edit. Large undo and redo targets also recalculate in a worker. Stopping keeps the current revision and history cursor.

The 200-run threshold is a UI scheduling choice informed by the [plant timing study](PLANT_SOLVE.md). It does not change the model, tolerances, contact iterations or acceptance criteria. All imports, autosave recovery and both worksheets use workers regardless of size. Small live edits can still take time. This control does not cover every analysis command, view reconstruction or serialization. A worker can raise peak memory while the old project is still open. Measure the complete application on target hardware.

## Edit design data

In **Cases → Design data**, **T** and **P** edit the primary operating condition. **Tinst** and **CA** set the installation temperature and line corrosion allowance. Each control changes only its own value. Static preview keeps these controls read-only.

The two pressure editors use bar gauge and accept partial vacuum down to −1.01325 bar g. The temperature fields require a value above −273.15 °C. The allowance must be zero or positive in mm. These input checks leave the engineering checks to the solver.

If an entry is blank, outside those limits or cannot be converted to the model units, the field shows the last accepted value in the recovery message. The workbench stops pending calculations, hides the previous load cases and disables result exports. Saving the project while that warning is active retains the accepted inputs only.

- Correct the entry to recalculate.
- Press **Esc** or leave the field to restore the last accepted value. A rejected entry creates no undo step. An unchanged solved revision can display its results again immediately.
- Use **Undo** after a valid change to return to the previous revision.

## Reopen a saved calculation

**With the live engine**, Open recalculates the inputs. It ignores the previous result and report, even if the file contains a calculation record. Check the current project settings when comparing two runs. Reopening uses the current import path and its defaults. The stored request is for tracing the previous calculation.

**Without the engine**, use a saved result for review. The workbench checks the calculation record before displaying data.

| Project | What opens | What Save keeps |
| --- | --- | --- |
| Matching record with consistent fluid settings | The original readings and decision in static preview | A copy of the original calculation, with any title block changes |
| Record damaged, inconsistent or missing confirmation that a selected fluid model was used | A warning. The open project stays in place | The current project remains available |
| Older file without a record | Historical readings. A pass is withheld and an existing failure remains visible. CSV and print carry a warning. | Inputs only |
| Inputs only | A request to reopen with the engine | The current project remains available |

On the [braced rack](examples/rack-restraints.json), changing only the operating temperature from 81 to 350 °C takes the calculated stress ratio from 23.7% to 213.8%. The previous preview still showed a pass alongside 350 °C. The browser test also moves one point by 4 m and adds a 60 kN load in separate copies. All three edits keep the original IDs.

The browser writes a `piping-calculation/v1` record for a current live result. A worker takes a copy at the time of Save. The SHA-256 checksum covers the saved model, results, report, source notes and `solvedBy`. The latter records the engine version and entry point. For direct evaluations it includes the constraints sent to the engine. Imports record the fluid and loss options applied to the validated network. Built-in examples and generated routes use their own defaults. The version string alone does not identify a specific build.

The digest uses UTF-8 JSON of `{format, data}` with recursively sorted object keys and array order preserved. The data excludes `calculationRecord` and the editable title block (`reportInfo`). This detects accidental changes. Anyone able to rewrite the file could also replace its checksum. It certifies neither authorship nor engineering suitability.

From a built web workbench, run `node --test --test-concurrency=1 tests/calculation-record.test.mjs tests/calculation-preview-ui.test.mjs tests/saves.test.mjs`.

## Check the operating fluid

When the project specifies a fluid property model, the workbench asks the engine to use it on import, edit, support placement, support and diameter optimization, loop sizing and pump nozzle relief. The search and the subsequent evaluation both receive the operating options. A separate study can explicitly override these settings. Reopening always recalculates with the current project settings when the engine is available.

If a saved result specifies a fluid model but its calculation record cannot confirm that the solver used it, static preview asks for a live recalculation. An intact checksum alone cannot establish that the caller chose the correct options.

To reproduce on the [cooling water example](examples/cooling-water-p101.json), set the primary temperature to 140 °C and inspect **Hydraulics → Pumps NPSH**. Place supports, save, reopen, set 139 °C and undo. The 140 °C calculation gives a margin of −0.744 m at E18 throughout. The 139 °C control gives +0.395 m. Previously, placing zero supports changed the margin to +37.732 m and cleared the failure. On the [industrial station](examples/industrial-station.json), reopening now retains the calculated loss coefficients on all 63 runs, including K = 0.3 on E2.

These tests compare paths through the same solver. Independent validation still requires a separate reference for the fluid and pump.

## Read the evidence before using a load

The solver reports one stress convergence flag across all operating conditions. An unconverged run cannot identify an unaffected condition. The base operating, sustained, held and expansion cases therefore carry a shared warning, including ranges. The stress summary keeps an over-limit row at **FAIL** and holds below-limit rows at **INCOMPLETE**. Element, reaction and displacement tables retain diagnostic values with warnings in the report, printed page and CSV. Occasional and hydrostatic analyses have separate results.

A saved result must report convergence, hydraulic balance certification, a stress decision and the run ratios. Missing rows, repeated run IDs and incomplete range coverage cannot establish a pass. Missing evidence remains distinguishable from an explicit failure when an older result is normalized again. Untrusted summaries are withheld. In live mode the workbench recalculates imported inputs. Preview mode cannot supply missing checks.

A converged contact solution can lack a linear floating-point bound. That missing bound alone does not imply failure. See [offline review](OFFLINE_REVIEW.md) for the distinct indicators and the limits of the portable snapshot.

The [transient record](CORE_SUPPORT_HISTORY.md) checks stress history length, modal basis, individual sensitivity flags, support coverage, recorded vectors and times before retaining a support history digest. An inconsistency sets `support_history_error`. An older receipt lacks the source information for a retrospective check.

## Saved displacements

Use **Results → Displacements** after selecting a case. The range table reports the signed change in operating position, To minus From. Its convention differs from the stress combination printed alongside the case name.

A saved shape needs all three translations and rotations in OPE, installed SUS and EXP. Held SUS and its EXP must occur together when present. The workbench expects every model node exactly once, with a complete near, mid and far triplet replacing a trimmed bend corner. Two cases can be subtracted only when their node and station IDs and undeformed positions match. Row order does not matter.

In static preview a damaged condition loses its deformed shape and movement tables, including differences that use it. The CSV and printed page explain the missing data. Independent cases remain selectable. A real zero is retained. Spring travel continues to require complete spring readings.

In the [public contact example](examples/pressure-contact.json), HIGH to LIFT gives +15.33 mm vertical movement and −0.2635° rotation about Y at the tip. Removing the LIFT operating vector from a saved copy used to produce a false 0.00 mm. Reopen with a live engine to calculate the missing values. Run `node --test --test-concurrency=1 tests/displacement-evidence.test.mjs tests/saved-motion-ui.test.mjs` from a built web workbench.

## Saved support reactions

In **Results → Reactions**, select an operating, sustained or held case. Each support has its own row even when all components are zero. A valid row carries three force and three moment components for both operating and installed loads. When held readings are present, both vectors must be complete. When both are absent on a valid row, the held case uses that support’s installed reading.

The workbench matches supports by node ID. A partial or duplicate support table cannot provide the selected case's reaction vectors. The case, printout and CSV explain why the readings are unavailable. Other complete cases remain accessible. A damaged governing table also holds the overall review. A legacy file that omitted reactions entirely still allows separate movement review.

In the [elbow with two frictional rests](examples/pressure-rests.json), removing a held moment in HOT_LIFT must withhold that table. The browser test checks that COLD_LOW still opens. Run `node --test --test-concurrency=1 tests/support-reactions.test.mjs tests/support-reactions-ui.test.mjs` from the built web workbench. These tests check preservation and completeness of recorded components. They do not establish the physical accuracy of the loads.

## Design verdict and individual cases

The Stress view, the project overview, the printed heading and the stress summary CSV now use the coupled design decision. A case row covers its own code stress. The envelope can combine cycles from several conditions and the project can require a lower limit. A numerical upper bound above the project limit leaves compliance unconfirmed even when the estimate is below the limit. A bound describes the numerical result under the stated assumptions.

Select **Review issues** beside the verdict. For a group of runs, use the arrows or type a listed ID such as E560 and press Enter to locate it. Escape restores the last ID. **Full message** retains the original list. A missing run, duplicate ID or conflicting structured list leaves the message intact without a navigator.

The coupled evaluator now attaches the actual limit and its basis to stress findings. Multiple affected runs can travel in `edgeIds`. Older files can lack these fields. The workbench leaves the detailed limit out when the evidence is missing. It never infers a project limit from the default or assigns the global numerical bound to the selected case.

The public regression fixtures in [design-check.test.mjs](../web/tests/design-check.test.mjs) exercise three outcomes.

| Synthetic line | Visible value | Design decision |
| --- | --- | --- |
| 8 runs at 125 and 130 °C | Expansion case 76.8% | FAIL. The envelope reaches 90.2% against a 90.0% limit. |
| 640 runs with 8 rests | Sustained case 89.5% | FAIL. The numerical upper bound reaches 107.9%. The span and pressure findings remain visible. |
| 24 runs with 8 rests | Sustained case 3.1% | INCOMPLETE. The operating range needs review. |

## Reproduction

From `web/` with WASM built and Playwright Chromium installed, run

```sh
npm run build:wasm
npm run build
node --test tests/design-check.test.mjs
node --test --test-concurrency=1 tests/hydraulic-*.test.mjs
node --test --test-concurrency=1 tests/import-cancel.test.mjs tests/recovery-cancel.test.mjs \
  tests/solution-evidence.test.mjs tests/pressure-ranges.test.mjs tests/offline-*.test.mjs \
  tests/support-receipt.test.mjs tests/worksheet-solve.test.mjs tests/invalid-conditions-ui.test.mjs
```

The cancellation tests deliberately hold one worker to exercise stopping independently of machine speed. Retries use the actual engine. The 200-run line is synthetic. The failed-solve test changes the flags on a real public pump example to exercise the report path. The industrial station supplies a converged example without a linear bound. These checks establish application behavior. External validation still requires independent results and field data.
