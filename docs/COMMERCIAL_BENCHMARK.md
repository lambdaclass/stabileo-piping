# Compare a pair of CAESAR II exports

Open **Analysis → Commercial benchmark**. Select **Try synthetic example** to run a seven-element [input](examples/commercial-review/DEMO_INPUT.XML) against [invented reference values](examples/commercial-review/DEMO_OUTPUT.XML). The example exercises the controls. It has no standing as validation evidence.

To review a job, choose its input and output XML files (UTF-8, up to 32 MiB each). Confirm that both came from the same revision and select **Compare XML**. The worker runs locally and leaves the open project unchanged. Cancel stops the worker. Replacing either file clears the results and the confirmation. Changing the stop model clears the results too.

Where present, the XML job names must agree after removing directories, case differences and internal file extensions such as `._A`. A missing identifier produces a warning. Matching names and node numbers alone cannot verify the revision. Keep the two original files with the review.

## Read a difference

1. Choose a load case and quantity. The first row has the largest difference. Filter by exact node number, select a table row or select a point on the drawing. A point shared by several matching runs selects the largest difference there.
2. Check the signs below the drawing. The table shows vector magnitudes. Error is the length of **Stabileo minus reference**, calculated before rounding. Vectors of equal length in opposite directions have a nonzero error. Scalar error is the absolute difference.
3. Set an optional absolute tolerance per quantity. It applies to every case for that quantity. **Above tolerance** filters the table using the unrounded values. Without a tolerance the report leaves the comparison unclassified.
4. Check the skipped cases, unmatched entries, assumptions and warnings. **Printable report** summarizes the peak of each quantity by case. **Export JSON** preserves all compared rows, including those outside the current filter. Both contain source fingerprints and can contain sensitive model information. Keep them with the private job.

Geometry uses plant coordinates in metres, Z up. The drawing projects node-to-node lines and highlights run endpoints. It does not reconstruct bend surfaces or every intermediate reporting station. Vector components use the original export axes with the inferred vertical shown above the component table. Translation is in mm, rotation in degrees, pipe loads on supports in kN and kN·m. Restraint rows at one node are summed. Stress comparisons use run maxima, minimum positive allowables and maximum reported SIF. The notes identify reconstructed near-tangent stresses.

### Inspect one end of a run

Choose **End force** (kN) or **End moment** (kN·m). The selected node acts on the member toward the other node, in the original report axes. At a terminal anchor these actions oppose the pipe loads on the restraint. **Inspect opposite end** switches ends when both are matched. The comparison keeps the sign of each component, including for differences such as L2 minus L8. It uses the global report for the selected case when available and otherwise reconstructs an explicit two-case subtraction if both global reports exist. SUS uses the installed support state.

A displaced reporting station, ambiguous path or missing end cannot establish a match. Check **Unmatched** before interpreting a peak. See [model F and the signed comparison](CAESAR_END_ACTIONS.md#paired-end-actions).

## Limits of a replay

The browser uses the same [case reconstruction](../crates/piping-stress/src/caesar_xml_bench.rs) as the local comparison harness. It reads load combinations and may infer the vertical axis, hanger settings, pressure elongation and bend settings from the output. The replay is diagnostic. It cannot certify solver accuracy or approve a design.

The base run uses the initial stop stiffness. **Bilinear stops** tries a static two-slope backbone where defined. It omits unloading history and large rotations. If the solver cannot settle contact, the entire model is withheld. The original fitting choices remain in place unless you explicitly select a different fitting model. See [trial controls, a public reducer example and C–F results](CAESAR_TRIALS.md). The separate [import review](IMPORT_WORKFLOW.md) and [intersection diagnostics](CAESAR_IMPORT_REVIEW.md) help check the model before rerunning the source application.

Missing required result components, invalid conversion factors, duplicate displacement nodes and conflicting case numbers stop the comparison. Repeated blocks for the same report type and case label retain the first block and raise a warning. Unsupported combinations remain visible. Counts cover matched quantities and explicitly unmatched records, not every field of a commercial output report. A skipped case contributes no rows. A case with motion results can still lack comparable stresses.

## Signed expansion ranges and shared sustained cases

A direct OPE minus SUS comparison now takes signed axial force, torsion and bending at each member end, subtracts the named **installed** sustained actions, computes the local expansion stress and only then selects the maximum. In particular, a sustained case can be shared by operating cases with different temperatures. The member lists, nominal sections and pressures must agree. Incompatible cases can still show motion and reaction comparisons. The design check continues to consider both installed and held states. OPE minus OPE retains the separate operating-range calculation.

The 24 December replay added 572 expansion stress rows and their allowable and factor rows across the six base models. The count of cases with any data stays at 40 of 45. The total rises from 40,256 to 41,972 rows with 1,340 unmatched entries. Existing expansion stress comparisons in D, E and F can change because the design envelope previously included held-state ranges. Reactions, movements, support states and solver decisions are unchanged.

| Newly paired range | Runs | Peak absolute difference, initial stiffness (MPa) | Bilinear (MPa) |
| --- | ---: | ---: | ---: |
| E L12 | 188 | 27.497 | 27.497 |
| F L10 | 192 | 28.679 | 20.651 |
| F L11 | 192 | 7.110 | 7.139 |

For the [reducer end diagnostic](CAESAR_END_ACTIONS.md#inferred-reducer-end-sensitivity), choose **Infer B16.9 reducers** and a supported expansion case. Select **S_E** or **SIF**. The supplemental table stays separate from the run maxima, counts and tolerances in the interface, JSON and print report.

## Alternate sustained stress

The [CAESAR II user guide](https://docs.hexagonppm.com/r/ru-RU/CAESAR-II-Users-Guide/Version-12/733935) ties alternate sustained stresses to the preceding operating support state. The comparison uses the preceding **case number**, even when the XML lists stress tables out of order. It requires a primary OPE with compatible weight, pressure and hanger terms. An unsupported load or a missing predecessor leaves the case unpaired.

Piping holds the vertical contact status from that operating solution and solves again for friction and lateral gaps. This approximation can differ from the support state used by the reference. Only sustained stress, allowable and sustained index are compared. Neither the installed value nor the design envelope can replace that operating-state stress. Alternate cases supply no reactions, displacements, member actions or operands for combinations.

### Six paired exports on 24 December 2026

The base replay returned rows for 40 of 45 cases, up from 34. All previously compared rows were identical. The 3,420 new rows include 1,140 sustained stress comparisons, plus matching allowable and index counts. Six additional run records in E could not be paired. Hydrotests in D, E and F and expansion cases L13 and L14 in E still lack a comparison. These numbers measure coverage only.

| Model | Alt-SUS | Matched runs | Peak absolute stress difference, initial stiffness (MPa) | Bilinear trial (MPa) |
| --- | --- | ---: | ---: | ---: |
| E | L3 | 188 | 405.078 | 52.333 |
| E | L5 | 188 | 31.948 | 31.948 |
| E | L7 | 188 | 30.084 | 30.084 |
| F | L3 | 192 | 27.620 | 28.771 |
| F | L5 | 192 | 27.618 | 28.769 |
| F | L7 | 192 | 27.372 | 28.523 |

In E L3, 94 of 188 runs differ by more than 10 MPa in the base replay and 18 do in the bilinear trial. The 10 MPa count illustrates the distribution and carries no acceptance criterion. The bilinear trial reduces the largest discrepancy in E and increases all three peaks in F. E's first operating state has extreme rotations. Its dependent L3 remains outside validated use. Neither trial demonstrates parity. These are historical XML pairs. No new commercial solver runs were performed.

With current WebAssembly, run `cd web && node --test tests/commercial-alternate.test.mjs tests/commercial-benchmark-ui.test.mjs`. The public fixture lifts off a rest. A separate cantilever calculation checks the hot sustained stress against 7.418329 MPa. The cold state is checked against the installed solution. Swapping the hot and cold operating cases must swap the corresponding alternate stresses.

## Earlier replay with signed member actions on 24 December 2026

The rebuilt WebAssembly replay produced rows for 8 of 14 cases in E and 8 of 12 in F. The totals of 15,128 and 14,566 comparison rows respectively include the new end vectors. These are coverage counts. No new commercial analyses were run.

E now clears the [final contact check](CONTACT_REFINEMENT.md) with the original tolerances. Across 542 comparable L2 ends the peak force difference drops from 123.79 to 3.69 kN with the bilinear law. Another 46 ends remain unmatched. The peak linear OPE rotation reaches 90.63° with initial stiffness and 80.31° with bilinear stops. The screen and print report flag apparent rigid-arm elongation above 1% using √(1 + θ²) − 1 for θ in radians. This is a diagnostic display threshold. The large-movement case remains outside the validated scope.

## Historical replay on 23 December 2026

This earlier run predates the end-action comparison and contact correction.

The rebuilt WebAssembly engine read six previously exported private pairs. Nobody reran CAESAR II for this exercise. Each vector counts once. The two stop models are separate trials, and the table counts only the base run.

| Model | Compared rows | Skipped cases | Unmatched entries |
|---|---:|---:|---:|
| A | 252 | 0 | 0 |
| B | 316 | 0 | 16 |
| C | 534 | 0 | 0 |
| D | 2,592 | 1 | 54 |
| E | Withheld | — | — |
| F | 7,846 | 4 | 80 |
| Total across five solved models | 11,540 | 5 | 150 |

The native rerun reproduced the historical maximum differences for the selected cases in A–D and F. For example, the expansion stress difference reached 75.576 MPa in C (L8) and 100.785 MPa in D (L21). In F (L9) it changed from 33.487 MPa with initial stiffness to 21.580 MPa with the bilinear trial. An improvement in this one quantity does not establish that the assumed stop law is correct.

The earlier replay withheld E at the final friction check at gap 33 in both trials. See the [original contact replay](CAESAR_CONTACT.md), [mechanics study](CAESAR_MECHANICS.md) and [rerun checklist](CAESAR_RERUN.md).

## Reproduce the public checks

From the web directory, run the following commands.

```sh
npm run build:wasm
npm run build
node --test tests/commercial-*.test.mjs tests/import-workflow.test.mjs ../experimental/caesar-mechanics/*.test.mjs
```
