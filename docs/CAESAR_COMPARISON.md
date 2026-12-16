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
| C | 48 | L3 · 1.649 mm | L8 expansion · 0.943 MPa | The harness retried without B31J tee fittings after a conditioning failure. |
| D | 185 | L2 · 2.381 mm | L21 expansion · 100.785 MPa | The XML omits reducer definitions. Investigate run 20280–20290. |
| E | 378 | L2 · 2,228.414 mm | L10 expansion · 6,533.988 MPa | Exclude this comparison from acceptance. The imposed lift causes large rotations at bilinear restraints modeled only with initial stiffness. |
| F | 265 | L2 · 10.804 mm | L9 expansion · 33.487 MPa | Compare restraint behavior and friction separately. |

The harness also skips unsupported terms such as WW+HP, omits unmatched points and uses some reference results to infer modeling choices. See [known limitations](KNOWN_ISSUES.md) for input assumptions. Original XML files remain local.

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

The following browser runs used the imported input alone. The separate XML comparison harness above also reads reference outputs, reconstructs load cases and can retry a model with different fitting settings.

| Model | Elements in view | Browser outcome |
|---|---:|---|
| A | 15 | Coupled results with issues. Kept the proposed reducer as pipe. |
| B | 57 | Coupled results with issues. |
| C | 48 | Geometry only. The matrix conditioning check failed at nodes 383–386. The browser retains the original tee model. |
| D | 186 | Coupled results with issues. The selected reducer adds one midpoint and one analysis edge to the 185-edge model. |
| E | 378 | Geometry only. A hydraulic component containing node 10 has no fixed head. |
| F | 265 | Geometry only. A hydraulic component containing node 50 has no fixed head. |

**Geometry only** is available after network validation succeeds and the coupled solve fails. The project remains navigable. Open Issues for the solver error, circuits missing a pressure reference and original import warnings. A structural connection does not supply hydraulic head. Save writes the inputs and import notes without an evaluation or report. Reopening attempts the solve again. Invalid topology or dimensions that fail validation still block import.

**Display** can hide collision rings for inspection. The issues stay in the model. The optional minimum stroke of 2.4 pixels in solid orthographic views switches off during measurement, sectioning and fading. It affects neither pipe diameters nor model coordinates. Split CII reducers with compatible straight adjacent axes use a tapered display shell. Each half retains its analysis edge and uses the larger end radius for conservative path screening. The drawing supplies no manufacturer geometry or cone-angle verification.

## Reproduction

Run from the repository root. The second command intentionally exits with two failures until the documented differences are resolved.

```sh
cargo test --release --locked -p piping-stress --test caesar_tutorial_a
cargo test --release --locked -p piping-stress --test caesar_tutorial_a -- --include-ignored --nocapture --test-threads=1
```

For the local XML study, point CAESAR_XML_DIR at the root containing the matching exports. For the sensitivity run, point it at the subset containing models A–D.

```sh
export CAESAR_XML_DIR=/path/to/paired-exports
cargo test --release --locked -p piping-stress --lib caesar_xml_benchmarks -- --ignored --nocapture
CAESAR_XML_INFER_REDUCERS=1 cargo test --release --locked -p piping-stress --lib caesar_xml_benchmarks -- --ignored --nocapture
CAESAR_XML_MATCH='<model D file name>' CAESAR_XML_REDUCER_ELEMENTS='[[20280,20290]]' cargo test --release --locked -p piping-stress --lib caesar_xml_benchmarks -- --ignored --nocapture
(cd web && node --test tests/caesar-review.test.mjs)
```

The next comparison should isolate one eccentric reducer and one bilinear swivel in small, independently specified models. Compare displacements and end forces before stress factors. Keep a separate list of omitted terms, unmatched nodes and fallback solutions.
