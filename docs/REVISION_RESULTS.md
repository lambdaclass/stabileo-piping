# Workbench 7.1 · Compare revision results

Open **Model → Compare**. Choose a previous accepted model or **Saved JSON…** and select a project saved by the workbench. **Network inputs** opens first. It lists normalized field changes by ID, including additions and removals. Switch **Revision view** to **Compare results** to recalculate both networks locally with the live WASM engine and the same workbench defaults.

## Stop or repeat a comparison

For **Compare results**, **Pipe quantities** and **BOM quantities** the
workbench starts a dedicated local worker. It recalculates the two models
in sequence. The saved baseline uses the original calculation inputs. Any
evaluation stored with the file is ignored.

Choose **Stop comparison** to terminate the running worker. The baseline
selection remains available. Use **Retry comparison** after stopping or
correcting a temporary problem. Switching views, changing the baseline,
replacing the panel or closing it cancels an active calculation. A pending
design edit immediately clears the old table and download buttons. Finish
or cancel the edit and verify the selected revision before trying again.
Undo or opening another model can close the panel. Reopen Compare and
choose the baseline again.

**Network inputs** works without the calculation engine. Comparing inputs,
transferring results, building the table, formatting reports and writing
downloads still occupy the interface. Worker startup and data transfer
can increase the time to the first table.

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

## Vector components and direction

For displacement, force and moment the default shows the difference between magnitudes. Select **Global X**, **Y** or **Z** for signed components. **Vector difference |Δ|** retains both magnitudes and compares the norm of the difference between the full vectors. A force that reverses from −5 to +5 kN along Y has a magnitude change of 0 kN, a signed Y change of +10 kN and a vector difference of 10 kN. The last metric has no sign. The axes must describe the same plant frame in both networks.

## Change report

**Change report** and **Report CSV** appear beside the result controls once both revisions are solved. They cover every shared operating case, every structural metric and the hydraulic reference, independent of the current filter.

- The HTML report opens with the baseline and current labels and a notice that it is a diagnostic, not an approval. Print it from the browser to obtain a PDF.
- **Attention** lists sign reversals, shared case IDs whose inputs changed, cases present in only one revision, result IDs without a counterpart, design verdicts other than pass and incomplete results.
- **Sign reversals** lists each global X, Y or Z component of an OPE reaction force, moment or displacement whose sign changes. Both values must be at least 0.01 in the quantity's unit and 0.1 % of the largest component of that case and quantity. Reactions appear first. The same check marks rows **Reverses X, Y** in the table and adds a **Sign reversals** filter. A magnitude change of zero can hide a reversal.
- **Results without a counterpart** merges baseline-only, current-only, changed-run and non-finite rows. Their Δ stays empty in the report and the CSV. Renumbering a run shows one removal and one addition.
- **Not compared** names each case and metric that the comparison rejected, for example an unconverged solve or missing per-condition results.
- **Largest changes** shows the ten largest paired changes per case and metric with units. Stress ratio Δ is in percentage points. Vector quantities use the vector difference.
- The CSV holds one row per compared result, component and case, with baseline, current, Δ, the Δ unit, a status and the reversed axes. Each comparison that could not be made adds one row with the reason.

The report repeats each revision's own verdict. It cannot establish causality between two changes that occur together.

## Pipe quantities

Choose **Pipe quantities** in **Revision view**. Each row groups bare pipe by DN, schedule and material ID. The rows count runs and sum distances between their end nodes, including the chord of an imported arc. The list excludes pumps, valves, rigid links, insulation, fittings and fitting take-out. These lengths do not define fabrication cuts.

Mass uses the material density and the recorded outside diameter and wall thickness where present. Otherwise the WASM engine looks up the exact DN and schedule. If any run in a group lacks data, the mass of the group and affected totals are unavailable. A missing group on one side contributes zero there. The group state captures changes in count, length, mass or mass availability. **All quantities CSV** exports every metric, with missing data left blank.

## BOM quantities

Choose **BOM quantities** to compare fittings, equipment, supports and insulation. The workbench runs `generateBom` on each recalculated network. Saved material lists are ignored. Both lists exclude imported rigid links, including zero-mass links, from pipe stock, insulation and fitting inference. The comparison matches groups by specification across the two models, so renumbering a node alone does not change quantities. A replacement with a different specification appears as one removal and one addition. The table reports **current − baseline** for each quantity and group mass. A change in mass, volume or mass basis counts even if the number of items is unchanged.

| Section | Group and mass basis |
|---|---|
| Fittings | Type, primary and secondary DN, schedule and material name. The engine infers elbows, tees and reducers from network geometry and connectivity. The estimated mass sums individual fittings, including differing bend radii in one group. |
| Valves | DN and schedule. **Entered** uses positive valve masses. **Estimated** uses the engine's Class 150 gate valve estimate with a 25 kg fallback. **Mixed** includes both. |
| Pumps | DN and schedule. The estimate is 2.5 times the gate valve estimate, using 60 kg before multiplication when the DN is unavailable. |
| Supports | Count by restraint type. Mass is unavailable. |
| Insulation | Positive thickness and density, grouped to 0.01 mm and 0.01 kg/m³. Length follows pipe spans. The engine calculates annular volume from nominal OD and thickness, then multiplies by insulation density. |

Choose a section or **Changes only** to narrow the table. **BOM CSV** exports the matching groups, including both mass bases and the before, after and delta insulation volumes. A dash in the table becomes an empty CSV field. Absent groups contribute zero for known quantities. Missing weights never produce a mass delta.

These are planning estimates. The BOM can substitute Schedule 40 or approximate dimensions for missing catalog entries and infer fittings from topology alone. Check equipment weights against vendor data. Review bare pipe separately in **Pipe quantities**, which uses the stricter section and catalog rules above. Adding the two views' masses without accounting for fitting take-out can double count material.

## Scope and safeguards

- The current model must have a successful live solve matching the accepted history entry. Preview models, failed edits and geometry-only drafts retain input comparison. A new solve or an undo closes the panel. Replacing a baseline clears old results immediately. A late file read cannot overwrite a newer comparison.
- Saved evaluations and reports are ignored. Saved network data goes directly to the solver in the workbench's JSON wire format. An older export that only works after input normalization may require reopening and saving with the current workbench. Both networks are recalculated on demand. Large solves can delay the UI.
- Cases match by explicit ID. For multiple conditions, structural results must come from a unique per-condition record. The envelope and governing condition are never substituted. The coupled solver exposes one hydraulic state. The first operating condition supplies the default fluid reference, so both first IDs must match for hydraulic comparisons.
- The selected analysis must converge in both revisions. Unknown or duplicate result IDs are rejected. Runs with the same ID must have the same type and ordered endpoints. Inspect the inputs if IDs have been reassigned or stations moved. Only reported result rows enter the comparison. A missing support reaction is never converted to zero.
- The displayed design verdict belongs to the full recalculated network. A smaller value, an unchanged result or a converged solve alone cannot establish acceptance. Check warnings and certificates in the model's results. The comparison excludes session catalogs, drawings, standalone checks and dynamic histories.

## Verification

Run these tests from `web/` after building the workbench and installing Playwright Chromium.

```sh
node --test --test-concurrency=1 tests/revision-*.test.mjs tests/engineering-review.test.mjs
```

The numerical tests cover ID matching, case selection, units, signed differences, bend stations, material groups, mass availability and incompatible results. The report tests reverse a reaction without changing its magnitude, renumber a run, leave a revision unconverged and check that the three facts agree across the report and the CSV. Browser checks exercise history, file replacement, recalculation, 3D selection, filtered material exports and undo.
