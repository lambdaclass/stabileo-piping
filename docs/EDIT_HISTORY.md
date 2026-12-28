# Edit history

Choose **Model → History** to see the current model, its revision and recent actions. The table shows the newest action first. Each row gives local time, the action, the transition between revisions, the original edit and the state reached. Hover over the time for UTC or the short model ID for the full ID. A solved revision can still have engineering issues.

**Undo** and **Redo** recalculate the adjacent revision. **Model → Compare** can inspect earlier retained inputs in detail. If you undo R3 to R2 and edit again, the new revision is R4. The log retains the original R3 action and its reversal. R3 leaves the redo stack. Recalculating unchanged inputs preserves redo.

**Export log** downloads a chronological JSON summary with UTC timestamps, model ID, model name and current revision. It omits network snapshots and results. Use **Save** separately to keep the project. The log summarizes model edits. It excludes title block changes, view changes, failed edits and pending input. For an imported network accepted as geometry only, the log identifies that state explicitly. Undoing a failed edit simply returns to the accepted inputs.

## Edit an operating condition

In **Cases**, edit a name, temperature, pressure or cycle count. Press **Enter** to commit, **Tab** to advance, or **Esc** to discard your entry. While a cell is being edited, report downloads are disabled. If you wait in the next cell during recalculation, the workbench keeps focus on that field of the same condition.

A completed rename updates the report and records the condition ID in the history. Use **Undo** to recover the previous name and report. Rapid edits accepted by one calculation share one revision. Static preview keeps this table read-only.

If recalculating identical inputs changes the project from validated geometry to solved, **Recalculate** records the new state at the existing revision. That preserves nearby undo and redo targets without adding a duplicate set of inputs. A repeated solve with the same state adds no event.

Run `node --test --test-concurrency=1 tests/history*.test.mjs tests/condition-history-ui.test.mjs` from the built web project to check revision recovery, keyboard editing and the downloaded report.

## Storage and recovery

The browser keeps one local autosave per origin. Reloading it continues the history. Opening a file, a new model or an example starts a fresh history, even when the name matches. Save the project and export its log before switching models or clearing browser data. Use one editing tab at a time. This local log has no user authentication, tamper protection or cross-device synchronization.

The optional history in `stabileo-piping.autosave.v1` stores up to 100 actions and a contiguous window of up to 21 revisions centered on the cursor, subject to a 1,000,000-character history budget. The current inputs are stored once in the autosave. Large projects can retain fewer undo steps. Older autosaves start at R1.

The workbench validates the current inputs with the live engine before accepting a saved log. A model ID mismatch, a failed consistency check or damaged history starts a new log for the recovered inputs. If the model itself cannot be recovered, the existing recovery notice protects the original autosave. The engine recalculates each requested step before moving the cursor and checks that its inputs and solve state still match.

Under storage pressure, autosave first retries with the log alone alongside the current model, then with just the model. If every write fails, the last successful autosave stays in place. The panel indicates when the log or undo steps are available only in the current tab.
