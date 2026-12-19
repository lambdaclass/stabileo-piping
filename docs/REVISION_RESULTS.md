# Viewer 11 · Compare revision results

Open **Model → Compare**. Choose a previous accepted model or **Saved JSON…** and select a project saved by the workbench. **Network inputs** opens first. It lists normalized field changes by ID, including additions and removals. Switch **Revision view** to **Compare results** to recalculate both networks locally with the live WASM engine and the same workbench defaults.

## Read the comparison

1. Choose a metric and, for structural results, a shared operating condition ID. Review changes in the condition's pressure, temperature, cycles and other inputs separately. Matching IDs can describe changed operating assumptions.
2. Read the columns from baseline to current. The signed difference is **current − baseline**. Increases extend right and decreases left. Bar lengths share the largest absolute difference of the selected metric and case, even after filtering. The first comparable row has the largest absolute change.
3. Filter by direction or search by ID or name. **No comparison** shows results unique to one revision, changed runs and non-finite pairs. The table shows the first 500 matches. A dash means no usable value. A displayed zero is a calculated value. Hover over a number for its full value.
4. Select an ID to focus the corresponding run or node in the **current** 3D model. Removed items have no focus button. Bend stations focus the same network corner. The revision panel does not change the current model or add an undo step.

| Metric | Comparison basis |
|---|---|
| Stress ratio | Governing stress ratio for the selected condition, shown as a percentage. Δ is in percentage points. A change from 80% to 60% is −20 pp. |
| Sustained and expansion stress | Per-run S_L and S_E for that condition, MPa. |
| OPE displacement | Magnitude of operating translation, mm. Bend near, mid and far stations are matched separately. |
| OPE reaction | Magnitude of operating force in kN or moment in kN·m. A reversal can have unchanged magnitude. |
| Flow and velocity | Per-run values in m³/h and m/s, preserving solver signs. |
| Pressure and total head | Nodal pressure in bar and total head in m. |

## Scope and safeguards

- The current model must have a successful live solve matching the accepted history entry. Preview models, failed edits and geometry-only drafts retain input comparison. A new solve or an undo closes the panel. Replacing a baseline clears old results immediately. A late file read cannot overwrite a newer comparison.
- Saved evaluations and reports are ignored. Saved network data goes directly to the solver in the workbench's JSON wire format. An older export that only works after input normalization may require reopening and saving with the current workbench. Both networks are recalculated on demand. Large solves can delay the UI.
- Cases match by explicit ID. For multiple conditions, structural results must come from a unique per-condition record. The envelope and governing condition are never substituted. The coupled solver exposes one hydraulic state. The first operating condition supplies the default fluid reference, so both first IDs must match for hydraulic comparisons.
- The selected analysis must converge in both revisions. Unknown or duplicate result IDs are rejected. Runs with the same ID must have the same type and ordered endpoints. Inspect the inputs if IDs have been reassigned or stations moved. Only reported result rows enter the comparison. A missing support reaction is never converted to zero.
- The displayed design verdict belongs to the full recalculated network. A smaller value, an unchanged result or a converged solve alone cannot establish acceptance. Check warnings and certificates in the model's results. The comparison excludes session catalogs, drawings, quantities, standalone checks and dynamic histories.

## Verification

Run these tests from `web/` after building the workbench and installing Playwright Chromium.

```sh
node --test --test-concurrency=1 tests/revision-results*.test.mjs tests/engineering-review.test.mjs
```

The numerical tests cover ID matching, case selection, units, signed differences, bend stations and incompatible results. Browser checks exercise history, file replacement, recalculation, 3D selection and undo.
