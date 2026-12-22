# Restraint conditions on import

A CAESAR II node can carry several restraints. The importer combines them into one support. This page describes what that support keeps, what the import reports, and which losses remain. It applies to the neutral file (CII) and to the CAESAR II input XML, which share the same mapping.

## CAESAR II supports

**A guide no longer holds a horizontal pipe up.** When a guide shared a node with a limit stop, a hanger or another directional restraint, and the node had no plain rest, the importer also fixed the vertical direction. A guide beside a spring hanger replaced the hanger rate with a rigid support. The guide now acts only across the pipe in the horizontal plane, as it already did when alone. On a vertical pipe it still holds both horizontal directions.

**Conditions the support cannot carry are reported.** These reports do not change the network. Review each approximation before using the model.

| Warning | Meaning |
| --- | --- |
| `ciiFrictionLoss` | The combined support has no friction, or uses a larger coefficient from another restraint at the node. Lists each restraint and its coefficient. Friction on a link between two pipe nodes is listed too. |
| `ciiStiffnessLoss` | A finite stiffness is not in the combined support. Previously `ciiStiffness` could say it was preserved, for example on a one-way rest or an anchor. |
| `ciiStiffness` | The stiffness is in the network. |
| `ciiGap` | Now also lists gaps on anchors, which are imported as fully fixed. |

Friction is kept on rests, guides combined with a rest, and limit stops combined with a rest. A double-acting vertical restraint has no such support type, so its friction is reported. Turning it into a rest would keep the friction but let the pipe lift. That choice belongs to the engineer.

## Before using the results

1. Read `ciiFrictionLoss`. Without friction, thermal movement at those nodes meets no sliding resistance, so anchor and nozzle loads can be too low. Decide for each node whether a rest with friction represents the actual support.
2. Read `ciiStiffnessLoss` and enter the support stiffness by hand where it matters.
3. Reimport and solve any model imported earlier that has a guide with a hanger, or with a limit stop and no rest. The earlier import had a vertical support that the source file does not contain.

## Evidence

The [regression tests](../crates/piping-interop/tests/restraint_conditions.rs) use synthetic models only. They cover both axes, a riser, a hanger, unequal friction, finite stiffness, a skipped restraint, anchor gaps, the XML path and a PCF to CII transfer.

On 21 December 2026 the importers before and after the CAESAR II change were compared on a private local set of 22 CII, 18 XML and 86 PCF files. Of these, 104 import. The other 22 are rejected with the same message by both versions, including XML files that are not input exports. All imported networks were identical. The new report listed 139 restraints in six CAESAR II files whose friction had been dropped without notice. No file in the set had finite restraint stiffness, or the guide arrangement corrected here. Only synthetic cases show those two.

No CAESAR II process was available. The guide direction follows the [XML importer notes](../crates/piping-interop/src/caesar_xml.rs), which were matched against exported CAESAR II output. Solver results were not compared for this change.

```sh
cargo test --locked --offline -j 2 -p piping-interop
```

## Losses that remain

CAESAR II input

- Friction, finite one-way stiffness and anchor gaps are reported and stay outside the model.
- A combined hanger loses its cold load, with `ciiSupportApproximation`. An unsized hanger combined with other directional restraints also reports the rigid vertical assumption in `ciiSupportApproximation`.
- A rest with a guide on a vertical pipe is two-way, with `ciiSupportApproximation`.
- Two restraints across the pipe with different gaps use the larger gap. Only the general `supportsMerged` note appears.

## PCF assumptions and omissions

When an import yields a usable network, review the source line in each warning. An omitted segment can separate a line from its equipment. Check connectivity and support counts against the original drawing before solving.

| Warning | What to check |
| --- | --- |
| `pcfComponentOmitted` | A pipe or bend lacks usable endpoints, a bend lacks its centre, or a support lacks coordinates. Restore the missing geometry in the PCF. |
| `pcfMissingBore` | A segment has no usable bore and is absent. A straight pipe can still use a single endpoint bore or a supported [component bore](INTEROP_TRANSFER.md#local-exchange-evidence). |
| `pcfBranchOmitted` | An olet has a centre but no usable branch point. A header marking does not create the branch pipe. |
| `pcfHangerAsRest` | A hanger without a positive rate enters the support combination as a rest. Check the spring rate and cold load. |
| `pcfAssumedFriction` | The final support uses an assumed friction coefficient of 0.3. A merged anchor carries no such assumption. |

The [PCF tests](../crates/piping-interop/tests/pcf_assumptions.rs) cover partial geometry, missing rates, explicit springs and merged anchors. The [workbench test](../web/tests/imports.test.mjs) checks that the source warnings survive edits, undo, reload and a saved copy.

Replaying 86 private PCF files through the previous and rebuilt WebAssembly importers produced 75 identical networks and 11 identical rejections. The new warnings identified 191 assumed friction coefficients across 50 files and one hanger without a usable rate. The geometry omission checks use synthetic cases. This comparison checks import behaviour only.

## Reviewing an imported installation

Open [the CW-204 example](examples/transfer-header.pcf) in the workbench. This synthetic transfer line has a flange, a vertical rise, one rest and two free ends. The importer assumes a hydraulic head at N10. The original restraints leave the line unstable. A PCF that passes geometry validation can now open for inspection even if its coupled solve fails. The workbench clears the previous reports and saves just the inputs and import notes. Malformed files and invalid geometry still fail import.

1. Open **Issues → Review restraints** or **Import review → Restraints**. Compare the current supports with the original assumptions. A default reservoir provides a hydraulic reference. It cannot hold a pipe in place.
2. Check the ends and the support types for each connected set of pipe runs. Select a node to locate it in 3D. Confirm the actual nozzle, continuation, restraint direction, stiffness, gap and friction against the source documents. The circuit grouping follows pipe edges only. A free end can be intentional and node links can couple separate circuits.
3. Choose **Check support loads**. The worker requests a structural load sheet for each operating condition, including the friction-free repeats needed to separate load categories. It leaves the model unchanged. Inspect the solver messages and the failed case if available. A converged sheet does not establish the physical restraints or give design approval.
4. Expand **Compare restraint layouts**. Add a hypothetical anchor at N10 to A and an anchor at N80 to B. Select **Run comparison**. The current layout remains unavailable. In this example A gives a peak support force of 10.201 kN at N20 and a peak moment of 6.448 kN·m at N10. B gives 1.994 kN at N20 and 3.351 kN·m at N80. Expand **Signed loads by support** to see each vector and the vertical seat state where available. Neither anchor is specified by the file.
5. **Export all JSON** includes the model fingerprint, original assumptions, circuit directions and any completed checks and trials for the current review. Each trial includes the added restraints relative to the fingerprinted model. Filters only affect the view. Changing the set of trial restraints clears the comparison. Model changes block the export.
6. For a separate editing exercise on this synthetic model, choose **N10** in the table and set **Anchor** in the point editor. Check the sheet again. It should have two support rows. Undo restores the original geometry and support assignments.

### What the directions mean

For each connected pipe circuit the screen treats the pipe as a rigid body. X, Y and Z are translations along global axes. Rx, Ry and Rz are rotations about parallel axes through the indicated reference node. The origin is the first supported point in the traversal, or the first point if there are no supports. The original CW-204 rest at N20 allows X, Y and all three rotations. Three non-collinear vertical rests still allow X, Y and Rz when friction is removed.

Each held translation in direction **d** at relative position **r** contributes a row `[d, r × d]`. A held rotation contributes `[0, d]`. Lever arms are divided by the greatest distance to the reference node. The screen counts independent rows by reorthogonalization with a threshold of 1e-10. Six minus that rank gives the number of free rigid motions. The display counts combinations separately when individual global axes cannot describe all the free motions.

The screen counts every positive spring direction, fixed axis and potential contact normal as engaged. It ignores friction, gap width and stiffness magnitude. A zero count can coexist with a failed solve, for example when a rest lifts off. The screen withholds directions for isolated points, degenerate circuits, networks with node links and guides or stops with an ambiguous run axis. The support sheet still runs.

### Why a restrained line can still have no load sheet

Open [CW-205](examples/overhanging-guides.pcf) and run **Check support loads**. The screen finds no free rigid motions when all three guides are engaged. The independent weight check identifies a possible motion that lifts N30. Use **Locate N30** to inspect the guide and compare it with the actual restraint detail. This is a virtual movement used to test equilibrium. It does not predict the displacement of a converged pipe.

The [weight check](../crates/piping-stress/src/seat_balance.rs) runs after a refused installed sustained solve. It uses the compiled sustained load vector and ignores friction. For a rigid virtual motion it requires zero work from fixed and elastic directions, nonnegative upward motion at every vertical bearing and positive work from the applied loads. All other gap normals are allowed to react in both directions. Compressive bearing reactions can only add nonnegative work, so the total cannot be zero. The search checks up to 4,096 candidate extensions and skips inclined supports. An absent message establishes nothing about equilibrium or uniqueness.

For [BR-101](examples/branch-conditioning.pcf), a stiff tee makes the original static matrix difficult to resolve. The [retry](../crates/piping-stress/src/relative_tee.rs) represents the joint displacement difference d with an auxiliary pair at +d and −d. The spring between them has stiffness K/4 and extension 2d, preserving the energy K|d|²/2. Joint rotation, translational stiffness, support assumptions and solver thresholds stay the same. The retry requires coincident tee nodes and a model without existing multipoint constraints. It checks the residual, force balance and auxiliary displacement identities before returning the physical nodes. A recovered solution carries a warning and has no accuracy certificate from this retry. [Regression tests](../crates/piping-stress/tests/import_conditioning.rs) check the weight and first moments at the single anchor.

A second synthetic check uses three DN 50 branches, each 0.5 m long, at the quarter points of a cantilever header. With a 7 m header the recovered anchor moment was 2.19273806 kN·m against 2.19273652 kN·m by statics. The difference exceeded the initial absolute test tolerance of 0.000001 kN·m. The regression now uses one part per million of each reference component, with a floor of 1 kN or 1 kN·m for the comparison scale. This affects the test alone. At 20 m the solver still refused the sheet. This example illustrates the limited range of the retry.

A conditioning or constraint-rounding refusal leaves stability unresolved. **Inspect short or parallel pipe spans** lists pipe endpoints up to 10 mm apart and pairs joined by multiple pipes in either direction. Select an endpoint to locate it. Compare the source drawing, section changes and connections before editing. The 10 mm cutoff is a review filter only. The workbench neither merges nor removes runs. The review JSON includes the span list and any support diagnosis.

### Comparing restraint assumptions

Use one or both trial layouts. Each starts with the current supports, including any importer defaults. Add anchors, rests, guides or line stops at free points. The new contacts have zero friction and zero clearance. The worker computes each layout separately without changing the saved project, undo history or current design verdict. Only the point editor changes actual support assignments.

The comparison uses the operating (OPE) and installed sustained (SUS) reference totals from each condition's support sheet. Forces and moments are exerted by the pipe on the support in global axes. The peak force and moment are separate Euclidean norms and may occur at different supports. The worker withholds totals for failed, unconverged, initial-stiffness-only or nontransferable sheets. Use trials to investigate sensitivity. Confirm the real tie-ins and recheck the full edited model before relying on results.

### Local PCF replay

Of 86 local files, 11 failed parsing or validation and 75 had valid geometry. The coupled calculation returned results for 45. Of those, 32 also produced a support sheet and 13 stopped at the frictionless installed sustained case. The remaining 30 opened for geometry inspection and stopped at the first installed sustained case. Calculations used the imported supports throughout.

| As imported | All valid PCFs | With inline masses |
| --- | ---: | ---: |
| Coupled result and sheet, no default anchor | 14 | 4 |
| Coupled result and sheet, importer supplied an anchor | 18 | 3 |
| Coupled result only | 13 | 5 |
| Geometry only | 30 | 12 |

The previous build produced 29 sheets. All 29 support row arrays were identical when replayed on the same input networks. Of the 11 remaining files that previously had zero free rigid motions yet no sheet, three recovered via relative tee translations. Five had no friction-free weight equilibrium with compressive bearings alone. Four of those five were identical files. One other file reached the conditioning limit and two stopped during constraint reduction. Those three numerical refusals need further investigation. All three have short pipe spans and one also has two pipes between the same endpoints. These observations do not identify the cause of the refusals.

Of the 43 files still without a sheet, 35 had at least one free rigid motion on the screen. Of the 32 with a sheet, 31 had zero free motions and one could not be screened. A sheet can depend on an assumed anchor. Verify the actual restraints before using the loads.

For a separate sensitivity exercise, the test adds one hypothetical anchor to each of two independent copies of each of the 43 files without a sheet. A uses the lowest-numbered free end and B the highest. All 43 had two such ends. Both copies returned sheets in 34 files, one copy in 2 and neither in 7. Node numbering provides a reproducible sampling rule only. These counts do not establish where anchors exist or whether a configuration is suitable. The test also checks that the original model remains unchanged.

After building WASM and the web app, run from the repository root. Omit the environment variables for the public fixtures alone. To compare load rows on identical networks, also set `PCF_AUDIT_PREVIOUS_WASM` to the previous compatible WASM binary saved before the rebuild.

```sh
PCF_AUDIT_DIR=/absolute/path/to/files node --test web/tests/import-boundaries.test.mjs
cd web
shots=$(mktemp -d)
BOUNDARY_SHOTS="$shots" node --test tests/import-boundaries-ui.test.mjs
```
