# Opening a model and checking the results

## Open, stop and recover

Use **Import** or drop a project onto the workbench. A separate worker reads the file and, when WASM is available, calculates the project. The dialog shows the source name, file size, elapsed time and current operation. The time is elapsed wall time. Large contact problems may spend minutes in the solver without sending progress events.

- Choose **Stop import** or press **Esc** to keep the previous project, results and revision history. Dropping a replacement file stops the earlier attempt. A failed import leaves the project in place.
- For a CAESAR II XML with possible reducers, review the candidate list before committing anything. Confirm only documented fittings. Cancelling the second solve discards the proposed changes and the preliminary pipe-only result.
- After a browser reload, **Stop recovery** opens the example with autosave paused. Use **Download original** to retain the original inputs or reload to retry. **Replace original** requires confirmation.
- Editing a model with 200 or more runs uses a worker for the regular coupled solve. Stopping leaves a draft. Results and reports are unavailable until a successful solve. Save to download the draft, retry with **Solve**, or undo the edit. Large undo and redo targets also recalculate in a worker. Stopping keeps the current revision and history cursor.

The 200-run threshold is a UI scheduling choice informed by the [plant timing study](PLANT_SOLVE.md). It does not change the model, tolerances, contact iterations or acceptance criteria. All imports, autosave recovery and both worksheets use workers regardless of size. Small live edits can still take time. This control does not cover every analysis command, view reconstruction or serialization. A worker can raise peak memory while the old project is still open. Measure the complete application on target hardware.

## Reselect a revised study

After an external program writes a new version of a local file, choose that file again. The browser does not monitor the directory. A replacement can have the same name, size and modification time as the previous file.

- **Compare revisions** clears the previous comparison and reads the new baseline. An incompatible case list leaves the change report and CSV unavailable.
- **Structural review → Rack coupling** removes the previous connections and export. Choose **Solve rack** to check the new study against the open piping model.
- **HX-201 → Support stiffness** removes the previous study and JSON, including when switching tabs. Choose **Run study** to apply the new load tests.
- For [CAESAR II exports](COMMERCIAL_BENCHMARK.md#reopen-regenerated-exports), confirm the pair again before comparing.

Dismissing the picker with the same file object preserves the review. A browser that supplies a fresh file object on reselect triggers a new review even if the bytes are unchanged.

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

## Read a steady hydraulic result

**Hydraulics** identifies the reference fluid used for nodal pressures. A modelled state gives the temperature and absolute pressure used to evaluate its properties. The **Nodes** table gives calculated pressure. **Pipes** highlights densities for local state overrides. Select the row for the local temperature, density and equipment reading. The report lists local overrides separately and identifies the stored density used by default for static contents weight.

| Reading | Meaning |
| --- | --- |
| ΔH ref, m | Signed reference head drop from the first node to the second, including the density correction for elevation. A pump normally gives a negative value. |
| Pipe loss, m | Signed friction and fitting loss in metres of local liquid. Positive follows the stored pipe direction. Negative indicates reverse flow. |
| Minor Δh, m | Signed fitting and K contribution in metres of local liquid. This is already included in the total pipe loss. |
| Valve Δp, kPa | Signed from-to pressure difference after subtracting local hydrostatic lift. Reversing the declared direction reverses its sign. |
| Pump head, m | Developed head on the pump curve at the calculated flow, before fitting losses. A shut pump has no delivered head. |

The [straight cooling line](examples/cooling-water-straight.json) regression uses a modified copy. Set the condition to 120 °C, replace the elbow on E2 and its fitting loss with an open K = 50 valve, and give E2 and pump E7 local temperatures of 70 °C. The reference density is 943.207 kg/m³ and the local density is 977.911 kg/m³. At 72 m³/h, the valve differential is 28.13 kPa and P-101 develops 28.00 m. Multiplying the reference head by the stored density previously gave 30.93 kPa, and negating the pump link head gave 29.03 m.

The checks compare the valve with both nodal pressure balance and the K relation. They also cover reversed edges, zero K, a shut pump, fittings, saved results and the downloaded Markdown file. These are synthetic checks. They establish neither supplier performance nor a measured plant pressure. Recalculate older saved reports if the liquid state or component reading is missing.

Run `cargo test --release -p piping-hydraulics --test process_hydraulics` and `cargo test --release -p piping-api steady_report_uses_solved_liquid`. From a rebuilt `web/`, run `node --test --test-concurrency=1 tests/steady-liquid*.test.mjs`.

### Check an incomplete project

When opening an older viewer project, check the original values before resubmitting a rejected file. The error identifies the condition by its one-based position and names the missing or invalid quantity in file units. In the project JSON, operating and installation temperatures are in °C. The operating pressure is gauge pressure in Pa and the fluid vapour pressure is absolute in Pa. For the [offset riser](examples/pressure-3d.json), HIGH is the second condition. Its 80 bar g must be entered as 8000000 Pa. Do not use that example pressure to fill a missing value in another project.

The compatibility reader requires finite process temperatures, pressures, fluid density and dynamic viscosity. It checks condition IDs for uniqueness and accepts a zero pressure. Missing and conflicting camelCase and snake_case values are rejected. Omitting the cycle count requests the engine default of 7000. An explicitly invalid number of cycles cannot request that default. An empty list of conditions is distinct from a damaged entry.

The same checks apply in static preview, when reading a revision baseline and before offering a network returned by a console command. A hydraulic solution with node and edge rows alone cannot become a project. On an import error the current working model remains open. Correct the source file using the original engineering record.

### Check a rising pipe

In the public cooling-water-straight example set the hydraulic temperature
of E2 to 120 °C, keeping the elbow and the network reference at 32 °C.
E2 rises 3.5 m. The signed reference head drop is −0.150 m. The local loss
is +0.035 m, including +0.014 m at the elbow. [Compare pump routes](PUMP_ROUTING.md#compare-losses-at-different-temperatures)
uses the magnitude of each local loss. The **Pipes** table and the selected
pipe keep its sign. For a separate check, divide the upstream minus downstream
pressure by the local specific weight and subtract the elevation rise, taking
both differences in the stored pipe direction.

A dash means the reading is unavailable or inapplicable. For example, an
older file can omit the fitting loss, and a pump has no pipe loss entry.
Recalculate with the live engine for missing details. The
[browser regression](../web/tests/steady-liquid-ui.test.mjs) checks the
saved preview without the two head readings. The [pressure balance
check](../web/tests/pipe-loss-evidence.test.mjs) reverses the pipe and
also covers incomplete density records and legacy field names.

## Check the liquid before water hammer

With a property model, open **Water Hammer** and check the first operating condition, including absolute pressure. Confirm that one set of properties can be held fixed throughout the event. Enter the liquid bulk modulus in GPa or override the wave speed in m/s. A speed override disables the modulus input. Neither quantity is inferred from a temperature table. The pressure rating still uses its separate metal temperature rule.

The transient uses a private copy of the initial liquid for steady flow, pressure and head conversion, vapor pressure, leg thrusts and structural response. The project keeps its property model. A conflicting local state, a property evaluation warning or a conflicting structural section density stops the affected calculation. The first two also stop a hydraulics-only run. Constant-property projects retain their inputs and the editable 2.19 GPa default. Check its applicability before use. A fixed-property transient cannot establish how fluid properties evolve during the event.

For the JSON command `analyzeSurge`, explicitly request both `hydraulicOptions.useFluidProperties` and `options.freezeLiquid` for a property model. The hydraulic condition defaults to the first. Explicit hydraulic temperature and absolute pressure override the condition. Local temperature and pressure take precedence on an edge and must yield the same state as the reference. If requesting stress, use the same condition for both analyses. The default command modulus is 2.19 GPa when neither input is supplied. Read `liquidBasis` and, for a model, `frozenLiquid` in the response. The structural run record retains them as `liquid_basis` and `frozen_liquid`. Pressure in these fields is absolute, in Pa.

To reproduce the regression, use the public pump-to-vessel example with the water model initially evaluated at 32 °C, 15 bar gauge. Change only the operating temperature to 160 °C. Trip E4 without inertia for 0.3 s. Hold the modulus at 2.19 GPa for this comparison only. The old path reused the 32 °C constants and reported a hydraulic pass. The initial 160 °C state gives 908.037 kg/m³ and a vapor pressure of 618.139 kPa absolute. The transient detects column separation with 4, 8, 16 and 32 requested reaches, matching a manual constant-state control. These are regression checks on one solver. They do not validate that modulus or the event against plant data.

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

## Check a network from the tool console

Choose **Run** to inspect the command response. **OK** here describes command execution only. For example, the public `overhanging-guides.pcf` imports as six nodes and five runs. The subsequent calculation reports a mechanism or insufficient numerical stability.

1. Choose **Check returned network** for a response containing a complete network. The workbench runs a separate calculation with its operating settings in a worker. **Stop check** or Esc interrupts this calculation. The original command still runs on the main thread.
2. Review the name, node and run counts, design verdict and replacement notice. A solved model can still show **FAIL** or **INCOMPLETE**. A calculation error leaves the raw response available for inspection and withholds Apply.
3. Choose **Apply as revision** to switch to the checked model and results. Undo and Redo recalculate the target inputs. A change to the request, injection of a network, selection of another template or reopening the console discards the preview.

For support or diameter optimization, support placement, pump relief and loop sizing, the request must contain the exact active network to carry forward drawing references and source notes. Check equipment and spool plans after geometry changes. Other commands and edited input networks replace the inputs, even if some IDs match. The review lists affected drawing assignments and any new source warnings by count. This is a revision in the same project, so check the retained title block before issuing a report. External structural references and placement offsets detach on crossing the replacement in either direction. Reload those references when needed. Undo restores network inputs, including drawing data.

## Follow a report in a second window

Choose **Deliverables**, pick a report and choose **Second window ↗**. Move the read-only window to another monitor. If your browser blocks it, allow pop-ups for the workbench or keep using the dock. Choosing the button again brings the same window forward.

- For a per-case report use **Selected case** to follow the model while switching views. Pick a specific case to keep it fixed, or **All cases** to review every case. Change the report, units and selection in the workbench.
- Check the model name, design verdict, case and units on the second screen. **Static preview** means the displayed values came from the saved project. Design status and individual case status have different scopes.
- During an edit or failed calculation the old table disappears. Correct the edit, cancel it or use Undo to restore results. The window follows a replacement project in the same workbench tab.
- Use the main window for locating elements in 3D, editing, exporting CSV and printing all cases. Closing or reloading the workbench disconnects the report. Reopen it from Deliverables after reloading either page.

Chromium tests use two browser windows on one host. Actual window placement, scaling across displays and pop-up policy depend on the workstation.

## Pin and order commands

Open **Commands** with Ctrl+K or ⌘K. Search for a command or use the arrow keys to highlight it. **Pin command** (Alt+Enter) adds the highlighted command to the workspace bar. Use **Move up** and **Move down** (Alt+↑ and Alt+↓) to move it left or right. Enter runs the highlighted command. Escape closes the list. The three dots on the bar reopen the list with pinned commands first.

For a compact review, pin **Solve model**, **Support reactions**, **B31.3** and **Measure distance**. Collapse the ribbon and open **Support reactions**. Choose the OPE or SUS case in the case selector to see the corresponding loads. When the workbench holds results during an edit, the shortcuts that need those results are unavailable too.

The order is a browser preference shared across projects on this site. It stays out of project files and Undo. If the browser refuses storage, changes last for the current tab. Use **Unpin command** to remove a shortcut. Removing the last one hides the bar.
