# Compare a pair of CAESAR II exports

Open **Analysis → Commercial benchmark**. Select **Try synthetic example** to run a seven-element [input](examples/commercial-review/DEMO_INPUT.XML) against [invented reference values](examples/commercial-review/DEMO_OUTPUT.XML). The example exercises the controls. It has no standing as validation evidence.

To review a job, choose its input and output XML files (UTF-8, up to 32 MiB each). Confirm that both came from the same revision and select **Compare XML**. The worker runs locally and leaves the open project unchanged. Cancel stops the worker. Replacing either file clears the results and the confirmation. Changing the stop model clears the results too.

Where present, the XML job names must agree after removing directories, case differences and internal file extensions such as `._A`. A missing identifier produces a warning. Matching names and node numbers alone cannot verify the revision. Keep the two original files with the review.

## Reopen regenerated exports

When CAESAR writes a new version over the same file, select it again in **Input XML**, **Output XML** or the supplemental fitting report. The workbench checks whether the picker supplied a new file, even when its name, size and timestamp stayed the same. It stops any comparison in progress, clears the previous tables and downloads and names the selection to recheck. Closing the picker without a new file keeps the current comparison.

Confirm that all selected files belong together and run **Compare XML** again. The newly exported JSON records the input and output digests and, for a report trial, the fitting report digest. They describe the selected bytes. The browser does not monitor changes on disk or establish that the files were generated in the same analysis.

## Check the named loads

When the comparison lists **Missing or incomplete load vectors**, select the case in that notice. Check the load combinations and regenerate the two exports together if they differ. A skipped case and differences that depend on it have no comparison rows. JSON lists the affected vectors in `loadGaps`. Both the case notes and the printable report give the reason. With no comparable rows the replay stops.

The base comparison and the trial both check the original XML records before constructing operating cases.

- T and P are independent. A temperature on the first element carries forward through blanks. The same rule applies to pressure. A first value partway down the line leaves a gap at the start. In the checked XML comparison an explicit zero retains its units, including 0 °C and 0 pressure. An absent P2 cannot borrow P1.
- F and D require at least one entered component in the named vector. An entirely blank VECTOR record supplies no evidence. A force or movement that cannot be mapped in full holds the affected case. Repeated terms and multiple displacement vectors in one combination are outside this replay.
- When an input hanger needs sizing, the replay requires its spring design in the output. Without any hangers, a standard combination containing H gets an explicit note about the empty preset.
- A sustained case can still use its own pressure when there is no usable operating condition. The replay keeps the installed state of a matching primary when available.

The destination of each F and D record is checked again after geometry cleanup, including records explicitly set to zero. If two coincident nodes merge, a load mapped onto a surviving node can still be compared. If an isolated link disappears with its nodes, the whole affected vector is incomplete, even if another node carries part of the load. In the public regression a synthetic F3 of 1.25 kN survives at node 20 while 200 kN at node 100 would be lost. The operating and dependent expansion comparisons are withheld. The independent sustained case keeps its 83 rows.

The XML importer rejects an explicit displacement component that would collide with the free-component marker of the shared neutral-file representation (9999.99 in input units). Check the component and its units in the source. A blank, an explicit zero and a value that cannot be represented have different meanings.

These checks apply to the commercial XML comparison. Neutral-file import and the separate geometric diagnostic have their own load conventions. The synthetic regressions exercise failure handling. An export pair still requires independent checks of what was modeled and loaded.

### Follow signed case differences

Reports can list a difference before either operand. The reviewer resolves
the operand cases first and keeps the report order for display and export.
A missing or withheld case supplies no rows to a dependent difference.
The notes identify cycles and cases blocked by a cycle. The existing limit
of eight nested differences applies in either order.

Where a difference has no printed global force report, the end action note
lists the actual printed cases with their signs. In the [synthetic
example](../web/tests/commercial-difference-order.test.mjs),
`L7 = L6 - L3`, `L6 = L5 - L2` and `L3 = L1 - L2`. Read
`+L5 -L2 -L1 +L2` as the signed contributions at the **same directed end**.
The X reference at N10 is −1 kN. The repeated L2 entries show both paths
through the reports. These are synthetic arithmetic and coverage checks.
Acceptance requires independent engineering review.

### Check friction before reading a reaction difference

The XML pair does not give the replay a per-case friction multiplier.
Inspect the active case, its notes and the settings in the downloaded
report. The base replay can infer zero only when each imported vertical
rest with positive friction has one identifiable restraint row on the
expected axis, at least one carries weight, and the loaded rests show
no horizontal force under the existing reporting thresholds. A
non-sliding system can show the same pattern. This inference needs
confirmation from the case settings.

A missing, duplicated or differently labelled row keeps the input
friction and identifies the first affected node. Check the complete
restraint report, even if the same node is missing from every case.
A sustained case requires an operating case at the same pressure and
with the same friction basis. Check a withheld sustained case before
using a dependent expansion difference. The **Zero friction** sensitivity
is an explicit override and has its own note.

The [synthetic XML checks](../web/tests/commercial-friction-evidence.test.mjs)
exercise Y and Z vertical and partial restraint tables. Their invented
values and restraint labels do not establish a licensed exporter’s
behaviour.

### Exclude cases without a matching sustained state

A pressure vector can be present in the input and still lack an operating
condition with the same pressure and friction basis. Check **Skipped**
in the case selector. A case excluded during load planning contributes
neither a gravity direction nor a pressure stretch sample. A sustained
case can still stand alone when there is no operating owner.

Gravity affects how the importer orients the model and how it interprets
friction. The replay checks the proposed axis against the retained cases
before any stress solve. A provisional conflict first
requires a neutral check of case ownership. At most one oriented import
and one final fallback follow. Each discards provisional notes and loads.
When the only
axis evidence disappears, the replay uses the input restraint codes and
keeps the input friction unless the user selected the explicit sensitivity.
It withholds rejected sources of the provisional axis, then rechecks
cases without a reaction sum on the final friction basis. An unresolved
axis, conflicting directions among retained reports or a retained X-up
result stops comparison. Check any assumed axis in the original job.

The [public regression](../web/tests/commercial-case-isolation.test.mjs)
adds a full P2 and a synthetic L5 with weight and P2 to a model with an
operating case at P1. Moving L5 before or after the other reports, changing
its restraint resultant to X, Y or Z, and setting its six straight-span
stretches to zero must leave all L1–L3 rows unchanged. Supplying a P2
operating owner makes those zero samples count. The test exercises the
existing inference rules, without validating the reference settings.

### Check the replay settings

Open **Replay settings** above the results. The printable report shows the same evidence. The JSON preserves the numbers in `replayBasis` for both a baseline run and a trial run. These settings can affect every reported displacement. The replay uses numbered weight cases with optional hanger preset and a fully mapped pressure term if present. It excludes repeated terms, forces, imposed displacements, thermal loads and combinations from these two inferences.

- Gravity uses the largest absolute component of the summed restraint forces in each eligible sustained report with a resultant. Conflicting directions stop the replay. Without a resultant the importer uses its restraint-code fallback. The comparison uses that same axis and flags the assumption for review. Check the signed sum in the export axes (N) against the actual load case. A nearly tied pair of components, reversed sign or very small resultant can still pick an axis. The selector does not verify the model weight.
- The elongation diagnostic uses eligible operating or sustained cases with pressure. Check the supplied pressure and the displacement coverage. A skipped case with incomplete pressure data cannot contribute samples. The case rows give the pressure slot, contributing span count and upper median of axial elongation divided by closed-cylinder pressure strain. The upper median over **all spans pooled** above 0.5 turns on Bourdon. When the single-case choices disagree, the panel opens with a warning. Without a sample, pressure elongation defaults to off. The reference translations also enter the comparison, so their agreement is not an independent check of this choice.
- The 2022 bend options use the CODE attribute on compared stress reports or their elements. XML comments and skipped stress cases supply no edition. Only explicit B31.3-2018 and B31.3-2022 are supported. Spacing around the hyphen is optional. Other standards, unsupported years, ambiguous labels and conflicting explicit editions stop the replay. An undated B31.3 table or missing CODE is listed separately. A dated report with a supported stress state supplies the bend options for the entire replay. An active case with motion only can still expose a conflicting or unsupported CODE. Its edition cannot select the bend options. Without any qualifying year, the default bend options remain in effect and the edition stays unknown. Check the printed options against the source job.
- A difference such as `CASE 3 (EXP) L3=L1-L2` must assign the result to its own case number. A conflicting assignment withholds the difference and any dependent comparisons.

These are consistency checks on the files. They cannot establish which settings were actually used in a commercial run. The public DEMO has invented reference values. L2 gives ΣF = (0, −3400, 0) N and an upper median of 9.20508 over six spans. L2 and L3 give no year. Keep the comparison on hold even though the stretch heuristic selected on. Run `node --test tests/commercial-case-isolation.test.mjs` from `web/` after rebuilding WASM to reproduce the controlled changes.

## Compare report coverage

Only comparable reports establish common displacement nodes and stations for matching runs. The reader still checks every XML table and lists skipped cases with their reasons. A skipped table cannot make foreign displacement IDs look compatible, veto an export without active displacements or subdivide another case's stress or action runs. Alt-SUS contributes stress stations only. Its printed forces can still recover its own near-tangent stress at a bend.

For example, join the first two runs of the synthetic DEMO stress tables into N10→30. A rejected L5 with D1 missing can still print N20. The active cases keep their 48, 78 and 78 comparisons with or without L5. See `web/tests/commercial-active-reports.test.mjs` and `commercial-active-ui.test.mjs` for the setup and the screen, JSON and print checks. These rows exercise matching only. The reference values are invented.

Check the stress state separately from the case label. For example, add an L5 labelled `(EXP) W+T1+P1` to that same synthetic pair. Its translations and rotations supply 16 rows. There is no corresponding expansion stress state, so its printed N20 cannot subdivide N10→30 for L2 or L3. Each keeps 78 rows. A supported `(EXP) L5=L1-L2` still supplies N20 and 14 directed end stresses. The test in `web/tests/commercial-stress-sources.test.mjs` also adds a synthetic 381 mm bend and checks that an unsupported stress state cannot change the calculated N10 reaction through its CODE. These controls cover the base replay and a trial.

Use **Review report coverage** to jump to affected cases. For each family of comparable nonempty reports the comparison uses the largest printed case as a reference, with ties going to the lowest case number. It compares displacement nodes, restraints by node and type including repeated rows, and directed element pairs separately for stress and global forces. Equal row counts alone can hide a changed location. A difference can reflect intentional filtering. Check the scope of both cases before interpreting the results. The comparison cannot detect rows missing from every case, or infer the intended scope of an empty or absent report.

For S_h and S_A, expand **Reference allowables** to see the run and number of positive reference ends. All printed ends must have positive values for a complete reference minimum. A run with some positive values retains its minimum positive value and the original calculated minimum for inspection. These minima may cover different ends. The partial row is excluded from peaks, tolerance checks and base versus trial changes. If no end is positive the location is listed without an allowable comparison. Stress and index rows remain independent.

The printable report identifies the affected locations. The JSON adds `coverage.allowables` totals for full, partial and absent reference minima, `partialEnds` as [positive, printed] on partial rows, and `missingAllowables` as [quantity, from, to, printed] on the affected case. A partial row has `above: null`. These counts cover runs considered for an allowable comparison. A full count describes the printed ends only.

A local replay across six historical pairs retained all 51,323 numeric rows in 42 of 45 cases. Twelve runs in three pairs had partial reference minima. None of the considered runs lacked a positive value at both ends. This checks regression and coverage only. The public test deletes one restraint with a consistent row count and separately exercises partial and absent minima.

## Read a difference

1. Choose a load case and quantity. The first row has the largest difference. Filter by exact node number, select a table row or select a point on the drawing. A point shared by several matching runs selects the largest difference there.
2. Check the signs below the drawing. The table shows vector magnitudes. Error is the length of **Stabileo minus reference**, calculated before rounding. Vectors of equal length in opposite directions have a nonzero error. Scalar error is the absolute difference.
3. Set an optional absolute tolerance per quantity. It applies to every case for that quantity. **Above tolerance** filters the table using the unrounded values. Without a tolerance the report leaves the comparison unclassified.
4. Check the skipped cases, unmatched entries, assumptions and warnings. **Printable report** summarizes the peak of each quantity by case. **Export JSON** preserves all compared rows, including those outside the current filter. Both contain source fingerprints and can contain sensitive model information. Keep them with the private job.

Geometry uses plant coordinates in metres, Z up. The drawing projects node-to-node lines and highlights run endpoints. It does not reconstruct bend surfaces or every intermediate reporting station. Vector components use the original export axes with the inferred vertical shown above the component table. Translation is in mm, rotation in degrees, pipe loads on supports in kN and kN·m. Restraint rows at one node are summed. Stress comparisons use run maxima, minimum positive allowables and maximum reported SIF. The notes identify reconstructed near-tangent stresses.

### Inspect end coverage

Open **End coverage · SUS / EXP** and choose a count to see the associated directions. **Above screen** sorts ends by the worst normalized force, moment or stress difference. The [screen definition and replay counts](CAESAR_END_COVERAGE.md#end-screen-v1) include the absolute floors and the fixed relative weight. A missing or duplicated component makes the end incomplete. The screen leaves reviewer tolerances and the hold status unchanged. JSON carries the summary in `endScreen`, and the case CSV includes the stress basis, ratio, controlling quantity and omission reason.

### Compare both ends of a run

Select **Both ends**, then choose a run or step between runs with the arrows. The two ends are separate sections. N10 → N20 is the section at N10. Its opposite is the section at N20. Use the node filter to narrow the list. **Case ends CSV** includes the entire selected case, including missing or ambiguous matches, the active trial settings and source hashes. Signed differences are Stabileo minus CAESAR II. The tolerance applies to the norm of the difference vector. The case summary and printable report count matched ends and runs with two matched ends separately.

**End S_L** normally uses the installed sustained actions at that section. A case labelled SUS with explicit `W+Tn+Pm` and optional hanger term uses the signed actions of its named primary solution, including thermal effects. Both input slots must cover every imported edge, with no other terms. This diagnostic keeps pressure thrust and sustained indices. It is marked **Heated primary SUS** in the interface and exports and `primarySustained` in JSON. It cannot stand in for the installed design result. **End S_E** subtracts signed actions at the same section before computing stress. For a difference of two operating minus installed ranges, the comparison first forms both signed force and moment vectors and then subtracts them. A direct operating minus operating difference can differ from the design range on a run. Neither end uses the run peak as a substitute. Unsupported combinations, incompatible section data, missing bend tangencies and ambiguous routes can leave blanks. Alternate sustained results do not have these end stresses.

The comparison checks intermediate stations present only in the reference for unmatched loads when global reports are available. It allows 5 N and 5 N·m per component for print rounding. A larger imbalance withholds both ends. Numbering alone cannot establish that two sections have identical coordinates. Check the source model and [coverage by case](CAESAR_END_COVERAGE.md) before interpreting differences.

### Investigate stress differences

Select a sustained or expansion case and choose **Stress review**. Select **Incomplete** to see omissions or **Small action differences** to isolate stress differences above 10 MPa with force and moment differences below 1 kN and 1 kN·m on the same end. These filters leave reviewer tolerances unchanged. Select a direction to inspect both ends. A **Far tangent** label identifies a [checked bend station](CAESAR_STATIONS.md). The map marks the nominal node. The member CSV includes a Station column.

Use **Check fittings** in **Stress review** for directed ends with a missing junction type, unresolved or blank SIF declaration, or change of section. The flags come from the input even when the stress difference is small. A blank SIF on a straight run may be intentional. Section conflicts are supplementary comparisons with printed bending and torsion. The selected case CSV, JSON and print summary retain the checks. See [input coverage](CAESAR_FITTING_COVERAGE.md) and [section evidence](CAESAR_SECTION_EVIDENCE.md).

For a difference of two operating minus installed ranges, pressure must agree within each range. Between ranges the same bend may have different bending factors. The comparison uses the larger value in each plane with both source pairs retained. The [current coverage table](CAESAR_END_COVERAGE.md) supersedes earlier replay counts below.

### Inspect one end of a run

Choose **End force** (kN) or **End moment** (kN·m). The selected node acts on the member toward the other node, in the original report axes. At a terminal anchor these actions oppose the pipe loads on the restraint. **Inspect opposite end** switches ends when both are matched. The comparison keeps the sign of each component, including for differences such as L2 minus L8. It uses the global report for the selected case when available and otherwise reconstructs signed differences, including nested differences, when all component reports exist. SUS uses the installed support state.

A displaced reporting station, ambiguous path or missing end cannot establish a match. Check **Unmatched** before interpreting a peak. See [model F and the signed comparison](CAESAR_END_ACTIONS.md#paired-end-actions).

## Limits of a replay

See [contact solver performance](CAESAR_CONTACT_PERFORMANCE.md) for timings and unresolved cases on the separate neutral CII imports.

The browser uses the same [case reconstruction](../crates/piping-stress/src/caesar_xml_bench.rs) as the local comparison harness. It reads load combinations and may infer the vertical axis, hanger settings, pressure elongation and bend settings from the output. The replay is diagnostic. It cannot certify solver accuracy or approve a design.

The base run uses the initial stop stiffness. **Bilinear stops** tries a static two-slope backbone where defined. It omits unloading history and large rotations. If the solver cannot settle contact, the entire model is withheld. The original fitting choices remain in place unless you explicitly select a different fitting model. See [trial controls, a public reducer example and C–F results](CAESAR_TRIALS.md). The separate [import review](IMPORT_WORKFLOW.md) and [intersection diagnostics](CAESAR_IMPORT_REVIEW.md) help check the model before rerunning the source application.

**XML gaps · two-way vertical** restores eligible guide and limit-stop clearances in a separate run. See [the support assumptions and paired replay](CAESAR_GUIDE_GAPS.md) to isolate the effect with the same stop law.

Missing required result components, invalid conversion factors, duplicate displacement nodes and conflicting case numbers stop the comparison. Repeated blocks for the same report type and case label retain the first block and raise a warning. Unsupported combinations remain visible. Counts cover matched quantities and explicitly unmatched records, not every field of a commercial output report. A skipped case contributes no rows. A case with motion results can still lack comparable stresses.

## Signed expansion ranges and shared sustained cases

A direct OPE minus SUS comparison now takes signed axial force, torsion and bending at each member end, subtracts the named **installed** sustained actions, computes the local expansion stress and only then selects the maximum. In particular, a sustained case can be shared by operating cases with different temperatures. The member lists, nominal sections and pressures must agree. Incompatible cases can still show motion and reaction comparisons. The design check continues to consider both installed and held states. OPE minus OPE retains the separate operating-range calculation.

The 24 December replay added 572 expansion stress rows and their allowable and factor rows across the six base models. The count of cases with any data stays at 40 of 45. The total rises from 40,256 to 41,972 rows with 1,340 unmatched entries. Existing expansion stress comparisons in D, E and F can change because the design envelope previously included held-state ranges. Reactions, movements, support states and solver decisions are unchanged.

| Newly paired range | Runs | Peak absolute difference, initial stiffness (MPa) | Bilinear (MPa) |
| --- | ---: | ---: | ---: |
| E L12 | 188 | 27.497 | 27.497 |
| F L10 | 192 | 28.679 | 20.651 |
| F L11 | 192 | 7.110 | 7.139 |

For the [reducer end diagnostic](CAESAR_REDUCER_AUDIT.md), choose **Infer B16.9 reducers** and a supported expansion case. Select **S_E** or **SIF**. The trial applies available in-range factors at both ends of the split body. The separate table labels extrapolations, unconfirmed lengths and conflicts with the two available sections. These supplemental estimates never enter trial maxima, counts or tolerances.

In **Stress review → Check fittings**, inferred reducers carry the first failed equation limit at both directed ends, regardless of load size. The case JSON exposes `reducerLimits` as triples of node, opposite node and limit. A sustained row can also carry `expansionSectionConflicts` for a matching ordered pair when the printed expansion components imply a section outside both candidates. Confirm the wall from the fitting record. This warning has no effect on the sustained calculation. See [equation limits and sustained stress](CAESAR_PEAK_GROUP.md#equation-limits-and-sustained-stress).

**Infer reducers + split short transitions** runs a separate [stiffness sensitivity](CAESAR_PEAK_GROUP.md#re-solving-short-transitions). The chart compares it with inferred catalogue reducers under the same stop, guide and friction settings. The JSON retains `trial.baselineSettings`, `splitTransitions` and the `splitTrial` flag on affected supplemental rows. When no short body qualifies, the trial returns a reason. No fitting is confirmed by this comparison.

**Single untyped tee · plain joint** isolates [one junction](CAESAR_PEAK_GROUP.md#isolating-the-remaining-32-expansion-differences) in the stress comparison. The original and plain solves share the same stops, clearances, friction and reducer choices, including optional short splits. Exactly one untyped three-leg junction must exist. Every expansion case must report unit bending factors in both planes once on each original leg at the junction. A missing, repeated or ambiguous end, an entered fitting value or a reported fitting table blocks this trial. Other declared fittings keep their models. Unit factors alone cannot establish the installed joint's flexibility.

For both plain junction trials, each proposed tee needs a single compared EXP case with three distinct **End S_E** results directed from that tee. An omitted case, a displacement comparison alone or a mix of incomplete cases cannot establish that coverage. The original input and factor checks still apply to the complete XML, including non-unit factors in skipped cases. If the trial stops, run the base comparison and inspect the load definitions and unmatched ends before repeating it.

The **End S_E · all cases** summary counts absolute errors above 10 MPa and above the stress component of the end screen. It shows baseline totals only when the directed expansion end sets and reference stresses match. The D/t ≤ 5 row is a separate extrapolation using calculated actions. The JSON includes the node in `plainSingleJunction` and the diagnostic counts in `trial.expansion`. Neither threshold grants approval.

## Alternate sustained stress

The [CAESAR II user guide](https://docs.hexagonppm.com/r/ru-RU/CAESAR-II-Users-Guide/Version-12/733935) ties alternate sustained stresses to the preceding operating support state. The comparison uses the preceding **case number**, even when the XML lists stress tables out of order. It requires a primary OPE with compatible weight, pressure and hanger terms. An unsupported load or a missing predecessor leaves the case unpaired.

Piping holds the vertical contact status from that operating solution and solves again for friction and lateral gaps. This approximation can differ from the support state used by the reference. Only sustained stress, allowable and sustained index are compared. Neither the installed value nor the design envelope can replace that operating-state stress. Alternate cases supply no reactions, displacements, member actions or operands for combinations.

### Six paired exports on 24 December 2026

The base replay returned rows for 40 of 45 cases, up from 34. All previously compared rows were identical. The 3,420 new rows include 1,140 sustained stress comparisons, plus 1,140 allowable rows and 1,140 index rows. Those row counts include any partial reference minima. Six additional run records in E could not be paired. Hydrotests in D, E and F and expansion cases L13 and L14 in E still lack a comparison. These numbers measure coverage only.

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

## Factors at a directed end

In **Stress review**, select **Bending mismatch** to compare the printed and applied in-plane and out-of-plane factors rounded to three decimals. Click an end to inspect the opposite end and the applied axial and torsional indices. The end CSV and the case JSON retain the underlying values. Sustained cases report the applied sustained indices. Expansion cases report the SIFs.

Each `endFactors` record identifies one `node` and `toward` pair. `withReportedBendingMpa` recomputes stress using only the two printed bending factors with the calculated actions, section, axial and torsional indices fixed. It stays null when either input is missing or below one, or when unequal factors cannot be assigned to planes. This diagnostic uses reference output and therefore cannot count as a prediction. It never changes the base solve.

A branch declaration on fewer than three modeled legs is preserved in `stressData.pendingBranchSifs`. The compiler marks the node as unverified, which blocks the strict stress audit. The benchmark marks affected ends, and CII and PCF exports warn of the loss. Keep the project JSON. Resolve the fitting and its geometry against the source before replacing a pending declaration with a modeled junction. The solver cannot infer the missing branch dimensions.

### Replay on six historical pairs

Build the web WASM and use Node with TypeScript stripping enabled. The following commands print only aggregate results. Supply each input followed by its corresponding output.

```sh
node experimental/caesar-mechanics/end-factors.mjs --inferReducers INPUT.xml OUTPUT.xml
node experimental/caesar-mechanics/end-factors.mjs --plainJunctions INPUT.xml OUTPUT.xml
```

The bilinear replay matched force, moment and stress on 5,359 of 7,668 directed ends. After the [global hinge correction](CAESAR_GUIDE_GAPS.md), the count above 10 MPa fell from 207 to 147 on the original 5,321 ends. None of the 38 newly comparable ends exceeded 10 MPa. Of these 147 differences above 10 MPa, 96 had different bending pairs. Substituting the printed bending factors reduced absolute error in 87 and left 59 at or below 10 MPa. The [independent stress attribution](CAESAR_STRESS_ATTRIBUTION.md) considers a stricter subset.

The following are separate solves using one input option at a time. Each cell reports peak absolute expansion difference in MPa and the count above 10 MPa. The counts of paired expansion ends were unchanged. Model B had no expansion rows.

| Model | Expansion ends | Base | Infer reducers | Plain junctions |
|---|---:|---:|---:|---:|
| A | 24 | 31.167 / 1 | 3.012 / 0 | — |
| C | 76 | 75.576 / 8 | — | 1.198 / 0 |
| D | 326 | 100.785 / 23 | 37.106 / 16 | — |
| E | 1,845 | 118.940 / 93 | 118.927 / 89 | — |
| F | 1,528 | 22.064 / 4 | 19.772 / 4 | — |

With the [strict reducer limits](CAESAR_REDUCER_AUDIT.md), A has equal walls and its inferred factor remains unverified. Its earlier 28.951 MPa peak used a factor at the excluded boundary. The section conflict in A remains open. Applying in-range factors at the physical ends changed the trial peak in D from 48.525 to 37.106 MPa. The [off-table transition in E](CAESAR_PEAK_GROUP.md) is a separate hypothesis.

Model C uses the [independent junction evidence](CAESAR_TEE_EVIDENCE.md). Its RMS expansion difference falls from 19.698 to 0.298 MPa. Geometry alone cannot confirm the [reducer candidates](CAESAR_JOINT_EVIDENCE.md). The installed fittings, commercial solver settings and controlled reruns (historical study) remain open. All comparisons are diagnostic and sign-off stays disabled.

## Check printed output units

Before using a reported value, the XML reader checks a recognized metric
label against the dimension and SI scale produced by its own conversion
factor. A contradiction stops the comparison, including trials. The workbench withdraws any previous export.
Check the source report and regenerate the pair before continuing.

The check covers translation, restraint force and moment, element stress,
global end force and moment, and hanger load, movement and spring rate.
For the latter three, the optional labels `LOAD_UNITS`, `MOVEMENT_UNITS`
and `SPRING_UNITS` have synthetic test coverage only. Whitespace and final
periods are ignored. The reader keeps the existing power-of-ten rounding
for factors within 0.1%. Absent or unrecognized labels give no independent
scale check and still use the factor. This check cannot detect a label and
a factor that agree with one another but both misdescribe the values.

With the public DEMO pair, N10 has a 1.5 kN reference component. Changing
only the N factor from 4.448222 to 0.004448222 previously yielded 1500 kN.
A label of MPa with a stress factor of 6.894757 instead of 0.006895
similarly yielded 0.014 instead of 14 MPa on 10–20. Both now stop. Rescaling
the reaction and its label and factor together to kN preserves the entire
stress and trial results. Restoring the DEMO pair returns 214 comparison
rows and no verdict. These are synthetic file checks. A licensed run
remains separate.

Run `cargo test --offline -p piping-interop --lib` and, from `web/` with a
current WASM build and production bundle, run
`node --test tests/commercial-{pair-reader,benchmark-ui}.test.mjs`.
