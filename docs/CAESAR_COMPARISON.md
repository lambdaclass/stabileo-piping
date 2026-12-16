# CAESAR II comparison

**16 December 2026 · Local core with Viewer 7 integrated**

Stabileo was rerun against the published CAESAR II Applications Guide 15.1 Tutorial A and six previously exported XML input/output pairs. No live CAESAR II process was used. The public example checks specific quantities against explicit tolerances. The XML runs are exploratory and have gaps in input data and load-case coverage. Neither exercise validates all solver features.

## Tutorial A

The [test suite](../crates/piping-stress/tests/caesar_tutorial_a.rs) now runs 12 tests by default. Running the two known disagreements as well yields **196 of 207 comparisons within their individual tolerances**. Ten differences are stress intensification factors (SIFs) on five tee legs at nodes 10 and 25. One is the expansion stress at node 10. These quantities share a model and cannot be interpreted as independent samples or a product accuracy rate.

The reference uses the earlier Appendix D factors. The B31J-2017 model uses different factors for the run and the branch. At the run, the out-of-plane factor changes from 2.328 to 1.000 and the in-plane factor from 1.996 to 2.1253.

| Node 10 expansion stress | psi | Difference from CASE 5 |
|---|---:|---:|
| CAESAR II CASE 5, published | 16,004.9 | — |
| Stabileo B31J model, solver envelope | 11,514.9 | −28.05% |
| B31J model reactions, reconstructed with reference factors and installed SUS | 16,253.5 | +1.55% |
| Rigid-tee model reactions, same reconstruction | 16,210.2 | +1.28% |
| Published reactions, same reconstruction | 16,001.5 | −0.02% |

The last three rows are diagnostic calculations from the node 5 anchor reactions. The two Stabileo reconstructions satisfy the existing 3% criterion. The default envelope still differs materially. Recheck against a CAESAR II run with matched tee definitions, code edition, contact states and stress range before changing any default.

## Six XML models

The [comparison harness](../crates/piping-stress/src/caesar_xml_bench.rs) obtained a converged solution for each import. A successful harness exit means each model contributed data. It imposes no acceptance limit. The table gives selected maximum absolute differences over matched points for individual cases. A dash marks missing stress comparisons. Each row is a different network and load combination.

| Model | Imported edges | Operating translation | Stress difference | Interpretation |
|---|---:|---|---|---|
| A | 15 | L3 · 0.925 mm | L5 expansion · 1.747 MPa | Treating a candidate as a reducer increases the difference. |
| B | 57 | L3 · 0.420 mm | L4 sustained · 2.896 MPa | Expansion stress missing from the comparison. |
| C | 48 | L3 · 19.800 mm | L8 expansion · 75.576 MPa | Both B31J fittings active. The XML leaves their branch types unspecified. |
| D | 185 | L2 · 2.381 mm | L21 expansion · 100.785 MPa | The XML omits reducer definitions. Investigate run 20280–20290. |
| E | 378 | L2 · 2,228.414 mm | L10 expansion · 6,533.988 MPa | Exclude this comparison from acceptance. The imposed lift causes large rotations at bilinear restraints modeled only with initial stiffness. |
| F | 265 | L2 · 10.804 mm | L9 expansion · 33.487 MPa | Compare restraint behavior and friction separately. |

The harness also skips unsupported terms such as WW+HP, omits unmatched points and uses some reference results to infer modeling choices. See [known limitations](KNOWN_ISSUES.md) for input assumptions. Original XML files remain local.

### Model C and tee sensitivity

The earlier result (1.649 mm on L3 and 0.943 MPa on L8) came from an automatic retry with the tee fittings disabled. That option changed the model. The harness now propagates solver errors. The six paired imports converged with their fitting settings intact.

The structural compiler now uses 2.5 × 10¹¹ kN/m for the translational penalty of a B31J tee connector. The other node links, snubbers, rotational properties and numerical rejection thresholds are unchanged. This applies to every model using these tee connectors. A component test applies 1000 kN on each global axis and checks 4 nm of connector slip. In a separate two-condition input-only solve of C, doubling the penalty changed individual operating translation components by at most 0.00155 mm and operating reaction components by less than 0.000024 kN and 0.000064 kN·m. This checks sensitivity to the penalty only.

The largest paired differences with the default branch assumptions occur at node 80 for L3 translation and run 35–85 for L8 expansion stress. Explicitly assigning both junctions (35 and 40) as welding tees gives differences of 3.730 mm and 13.029 MPa. Assigning both as welded-on fittings gives 7.485 mm and 75.238 MPa. These alternatives are sensitivity studies. Obtain the actual connection types, code edition, geometry and source SIF settings before adopting either. The default remains unchanged for unspecified branch types.

### Reducer sensitivity

Changing only the XML reducer inference option moves the maximum expansion stress difference for model D, L21 from 100.785 to 41.390 MPa. The worst location moves to 22100–22110. For model A, L5 the same option increases the difference from 1.747 to 24.239 MPa. Keep inference opt-in. Obtain the actual part type and cone geometry for each candidate, then repeat both cases. Do not select the option based on which result is closer.

### Selective inference in Model D

An additional run applied only the proposed eccentric reducer between source nodes 20280 and 20290. The table reports the largest absolute expansion stress difference across the same 83 matched runs in each load case.

| XML interpretation | L21, MPa | L40, MPa |
|---|---:|---:|
| All four candidates retained as pipe | 100.785 | 85.700 |
| Only 20280 → 20290 treated as a reducer | 46.086 | 29.586 |
| All four candidates treated as reducers | 41.390 | 69.517 |

The selective run moves both maxima to 22100–22110. The ranking changes with the load case. Resolve the original fitting geometry and cone angle before drawing engineering conclusions.

## Workbench review

Use **Open** on a CAESAR II XML input. Each candidate starts unchecked. Review source node pairs, end diameters, projected length and offset type. Cancel or press Escape to keep the previous project. The workbench records the selected and retained pairs in import warnings. Reopen the original XML to make a different selection. For the command API, use `"reducerElements":[[20280,20290]]` with `importCaesarXml`. Reversed, duplicate or unmatched pairs are rejected. Keep `inferB169Reducers` off for selective imports.

The following browser runs used the imported input alone. The separate XML comparison harness above also reads reference outputs, reconstructs load cases and takes explicit overrides for sensitivity runs.

| Model | Elements in view | Browser outcome |
|---|---:|---|
| A | 15 | Coupled results with issues. Kept the proposed reducer as pipe. |
| B | 57 | Coupled results with issues. |
| C | 48 | Coupled solve completed with both tees active. Stress and wall checks fail. |
| D | 186 | Coupled results with issues. The selected reducer adds one midpoint and one analysis edge to the 185-edge model. |
| E | 378 | Stress-only review available. The hydraulic circuit containing node 10 lacks a fixed head. |
| F | 265 | Stress-only review available. The hydraulic circuit containing node 50 lacks a fixed head. |

**Geometry only** is available after network validation succeeds and the coupled solve fails. The project remains navigable. Open Issues for the solver error, circuits missing a pressure reference and original import warnings. A structural connection does not supply hydraulic head. Save writes the inputs and import notes without an evaluation or report. Reopening attempts the solve again. Invalid topology or dimensions that fail validation still block import.

### Structural review for E and F

For a validated CII import with a failed coupled solve and a missing hydraulic reference, open **Issues → Run stress only**. A cancellable worker runs `solveStress` using the temperatures and pressures supplied by the model. Select a peak or restraint row to locate its node or run. The envelope includes ranges between conditions. The individual condition peaks may therefore be lower. The review leaves hydraulic outputs and coupled exports disabled. Editing the model, solving again or reopening the project discards the review.

Reimport the original XML or CII to populate `stressData.bilinearStops` in projects saved before this update. A historical warning string alone cannot restore the source fields. Each new entry retains the global DOF, Fy and second stiffness. Translation uses kN and kN/m. Rotation uses kN·m and kN·m/rad. The solver still uses the initial restraint throughout. `bilinearScreens` retains the absolute installed sustained and operating nodal reactions before the reporting modulus and cold-spring adjustments. Each condition and optional frictionless repeat has its own rows. A missing threshold or reaction yields a null comparison. The reaction is a nodal resultant and can include other restraints at the node. The screen does not model redistribution, unloading or large rotations.

With the original XML inputs and default import choices, E reached or exceeded the input threshold in 8 of 30 stop/condition checks and F in 6 of 15. All rows had both reactions and a positive threshold. These counts refer to individual axes and conditions, not distinct physical joints. The first operating condition of E produced a rotation vector of approximately 91 degrees in the small-displacement model. Treat the resulting loads as diagnostic only. A small cantilever test checks that a 2 kN·m end torque reaches a 1.5 kN·m threshold even when the scaled reported reaction falls below it. The stress verdict, engineering audit and coupled feasibility check block sign-off while these initial-slope approximations remain. Verification requires independent force–rotation curves, unloading cases and a large-rotation reference solution with the same imposed movements.

**Display** can hide collision rings for inspection. The issues stay in the model. The optional minimum stroke of 2.4 pixels in solid orthographic views switches off during measurement, sectioning and fading. It affects neither pipe diameters nor model coordinates. Split CII reducers with compatible straight adjacent axes use a tapered display shell. Each half retains its analysis edge and uses the larger end radius for conservative path screening. The drawing supplies no manufacturer geometry or cone-angle verification.

## Reproduction

Run from the repository root. The second command intentionally exits with two failures until the documented differences are resolved.

```sh
cargo test --release --locked -p piping-stress --test caesar_tutorial_a
cargo test --release --locked -p piping-stress --test caesar_tutorial_a -- --include-ignored --nocapture --test-threads=1
```

For the local XML study, point CAESAR_XML_DIR at the root containing the matching exports. For the reducer sensitivity run, point it at the subset containing models A–D.

```sh
export CAESAR_XML_DIR=/path/to/paired-exports
cargo test --release --locked -p piping-stress --lib caesar_xml_benchmarks -- --ignored --nocapture
CAESAR_XML_MATCH=BM3 CAESAR_XML_BRANCHES='{"35":"weldingTee","40":"weldingTee"}' cargo test --release --locked -p piping-stress --lib caesar_xml_benchmarks -- --ignored --nocapture
CAESAR_XML_INFER_REDUCERS=1 cargo test --release --locked -p piping-stress --lib caesar_xml_benchmarks -- --ignored --nocapture
CAESAR_XML_MATCH='<model D file name>' CAESAR_XML_REDUCER_ELEMENTS='[[20280,20290]]' cargo test --release --locked -p piping-stress --lib caesar_xml_benchmarks -- --ignored --nocapture
(cd web && node --test tests/caesar-review.test.mjs)
```

Next, compare one eccentric reducer and one bilinear swivel against independent reference solutions, including the post-yield branch of the swivel. Compare displacements and end forces before stress factors. Keep a separate list of omitted terms, unmatched nodes and fallback solutions.
