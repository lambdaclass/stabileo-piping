# CAESAR II comparison

**18 December 2026 · Local comparison harness**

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

### Core 4.0 follow-up

The [welding tee comparison](CORE_4_TEE_COMPARISON.md) now computes the historical factors from nominal run dimensions and uses the actual local end moments. The rigid tee reconstruction gives 16,206.9 psi at N10. All eleven historical comparisons are within the original tolerances. The original B31J comparison and the six XML studies keep their existing results.

## Six XML models

**23 December 2026 update.** The [current paired replay](COMMERCIAL_BENCHMARK.md) converges for A–D and F. E is withheld because contact at gap 33 fails in both the base and bilinear trials. The all-pairs test reports that failure. See the separate [movement and friction study](CAESAR_MECHANICS.md) and [XML intersection review](CAESAR_IMPORT_REVIEW.md).

### Historical comparison on 18 December 2026

The [comparison harness](../crates/piping-stress/src/caesar_xml_bench.rs) obtained a converged solution for each import. It rejects unconverged models and flags unverified operating ranges in the comparison output. A successful run with the local exports means each selected model contributed data. It imposes no acceptance limit. The table uses the initial stiffness K1 throughout and gives selected maximum absolute differences over matched points for individual cases. A dash marks missing stress comparisons. Each row is a different network and load combination.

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

The earlier result (1.649 mm on L3 and 0.943 MPa on L8) came from an automatic retry with the tee fittings disabled. That option changed the model. The harness now propagates solver errors. In that earlier run, the six paired imports converged with their fitting settings intact.

The structural compiler now uses 2.5 × 10¹¹ kN/m for the translational penalty of a B31J tee connector. The other node links, snubbers, rotational properties and numerical rejection thresholds are unchanged. This applies to every model using these tee connectors. A component test applies 1000 kN on each global axis and checks 4 nm of connector slip. In a separate two-condition input-only solve of C, doubling the penalty changed individual operating translation components by at most 0.00155 mm and operating reaction components by less than 0.000024 kN and 0.000064 kN·m. This checks sensitivity to the penalty only.

The [tee endpoint diagnostic](../crates/piping-stress/src/caesar_xml_bench/tee_ends.rs) compares in-plane and out-of-plane factors separately at each physical leg of a tee. The usual run maximum can come from a different fitting at the opposite end. Matching uses shared stations and follows the tee end through split runs, reversed directions and rigid branch offsets. Missing factors and ambiguous matches are labeled and excluded. This diagnostic reads EXP factors even if the stress combination cannot be reconstructed. Its rows do not count toward stress coverage.

In the existing export for C, L8 and L9 both report **1.000000 in each plane at all six tee ends** at N35 and N40. The following sensitivity runs reuse that export. The factors are pairs in the order (in-plane, out-of-plane). L3 and L8 list maximum absolute differences over 25 nodes and 19 runs respectively.

| Assumption at both junctions | Run SIFs | Branch SIFs | L3 translation, mm | L8 expansion, MPa | Worst L8 run |
|---|---|---|---:|---:|---|
| Undeclared, fabricated tee default | 2.446461, 1.000000 | 2.238118, 5.324629 | 19.800 | 75.576 | 35–85 |
| Welding tee | 1.555240, 1.000000 | 1.400152, 1.642769 | 3.730 | 13.029 | 35–40 |
| Welded-on fitting | 2.446461, 1.000000 | 2.063550, 5.305265 | 7.485 | 75.238 | 35–85 |
| Tee model explicitly disabled | — | — | 1.649 | 0.943 | 5–10 |

On 35–85 the default gives 93.052 MPa against 17.476 MPa. The smaller discrepancy with tee modeling disabled cannot establish that assumption. Removing the fittings changes both stiffness and stress factors. Unit factors in the output cannot establish the original flexibility settings or the as-built branch type. Obtain the tee declarations, flexibility options and source end actions at both nodes before accepting a model change. The default remains unchanged.

The [paired export study](CAESAR_TEE_EVIDENCE.md) now checks moment and rotation evidence for C independently of the Stabileo results.

### Reducer sensitivity

Changing only the XML reducer inference option moves the maximum expansion stress difference for model D, L21 from 100.785 to 41.390 MPa. The worst location moves to 22100–22110. For model A, L5 the same option increases the difference from 1.747 to 24.239 MPa. Keep inference opt-in. Obtain the actual part type and cone geometry for each candidate, then repeat both cases. Do not select the option based on which result is closer.

### Selective inference in Model D (historical run)

An additional run applied only the proposed eccentric reducer between source nodes 20280 and 20290. The table reports the largest absolute expansion stress difference across the same 83 matched runs in each load case.

| XML interpretation | L21, MPa | L40, MPa |
|---|---:|---:|
| All four candidates retained as pipe | 100.785 | 85.700 |
| Only 20280 → 20290 treated as a reducer | 46.086 | 29.586 |
| All four candidates treated as reducers | 41.390 | 69.517 |

The [current browser replay](CAESAR_TRIALS.md) gives 39.331 MPa for L40 with all four candidates inferred. It does not reproduce the historical 69.517 MPa above. The reason for that difference remains open. The new replay also tests separately supplied fitting dimensions.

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

Reimport the original XML or CII to populate `stressData.bilinearStops` in projects saved before this update. A historical warning string alone cannot restore the source fields. Each new entry retains the global DOF, Fy and second stiffness. Translation uses kN and kN/m. Rotation uses kN·m and kN·m/rad. K1 is the default for existing commands and for the initial review. `bilinearScreens` retains the absolute installed sustained and operating nodal reactions before the reporting modulus and cold-spring adjustments. Each condition and optional frictionless repeat has its own rows. A missing threshold or reaction yields a null comparison. The reaction is a nodal resultant and can include other restraints at the node. The K1 screen does not model redistribution, unloading or large rotations.

With the original XML inputs, default import choices and K1, E reached or exceeded the input threshold in 8 of 30 stop/condition checks and F in 6 of 15. All rows had both reactions and a positive threshold. These counts refer to individual axes and conditions, not distinct physical joints. The first operating condition of E produced a rotation vector of approximately 91 degrees in the small-displacement model. Treat the resulting loads as diagnostic only. A small cantilever test checks that a 2 kN·m end torque reaches a 1.5 kN·m threshold even when the scaled reported reaction falls below it. The stress verdict, engineering audit and coupled feasibility check block sign-off while these initial-slope approximations remain. Verification requires independent force–rotation curves, unloading cases and a large-rotation reference solution with the same imposed movements.

### Static bilinear review

In **Issues**, choose **K1 → K2 · Static review**, then **Run stress only**. **Review stops** shows the signed translation or rotation from sustained to operating load and the unscaled reaction magnitudes. **Check geometry** locates the straight member for which the displaced chord length and its projection on the original axis differ most relative to its original length. This measures a geometric term omitted by linear kinematics. It cannot correct the displacement or bound the stress error. Bends are excluded from that particular check.

The command API accepts `"bilinearBackbone": true` at the top level of `solveStress`. Each row in `bilinearScreens` then includes `backbone.sustained`, `backbone.operating` (signed m or rad) and `backbone.secondStiffness`. Both options prevent a design pass. A converged solve describes only the selected model.

The static option supports individual global axes at grounded, two-way flexible restraints. Each sustained and operating solve starts from zero. For finite initial stiffness, the displacement at yield is Fy/K1. For an initially held axis it is zero. Beyond yield, the restoring load has magnitude Fy + K2 × (absolute travel − travel at yield). Each trial solves contact and friction with the current slopes and intercepts. The result includes the intercept in the support reaction. A relative band of 1e−8 around Fy handles roundoff at the transition. An unstable release, unresolvable cycle, invalid stiffness, missing Fy or failed contact iteration stops the review. The solver does not substitute a K1 answer after a failure.

**Hold movements at zero** keeps prescribed axes restrained, clears their imposed travel and leaves free axes free. **Frictionless** sets the support friction multiplier to zero in every operating condition. Both are temporary alternatives. Changing a setting discards the last review and cancels running work. The stored network and its import notes are unchanged.

The input-only and output-matched runs have different load definitions. E includes the 2.2 m lift in L2. F contains a 2.2 m movement in the input, but the reference L2 is W+T1+P1 without D1. Use **Hold movements at zero** for the latter sensitivity study. The paired harness also reconstructs other terms and assumptions. The workbench cannot infer the reference case from the input alone.

The table below records historical results. The current solver withholds E under both stop laws. F still reproduces the reported L9 expansion differences.

| Paired output comparison | K1 maximum error | K1 → K2 maximum error | Matched points or runs |
|---|---:|---:|---:|
| E · L2 translation | 2,228.414 mm | 87.874 mm | 340 |
| E · L2 rotation | 71.754° | 35.411° | 340 |
| E · L10 expansion stress | 6,533.988 MPa | 145.477 MPa | 188 |
| F · L2 translation | 10.804 mm | 10.804 mm | 318 |
| F · L2 rotation | 0.144° | 0.090° | 318 |
| F · L9 expansion stress | 33.487 MPa | 27.487 MPa | 192 |

In the input-only browser review with K1 → K2, the largest OPE1 chord difference reached 60.5882% for E with the imposed lift. For F with movements held at zero it reached 0.0546%. The E result exposes a large geometric contribution omitted by the linear frame model. A small chord difference alone cannot establish the validity of the whole model.

The largest residual for E L10 is on 2169–2170. Inspect the large rotations around 2190 and the assumed restraint axes at 2140. For F, inspect the thermal movement at 1340 and the stress range on 250–260. The two-slope study redistributes load but leaves the frame geometry linear and has no unloading or friction history between independent load cases. Neither model is validated for sign-off.

Vector error is the norm of the difference of the two vectors. Their individual magnitudes are printed separately. Earlier harness output added the error magnitude to the reference when printing the predicted magnitude. The error statistic itself was unchanged. Restraints without a corresponding reaction record, including some internal CNODE links, are listed separately and excluded from reaction statistics. A missing reaction cannot be treated as a measured zero.

**Display** can hide collision rings for inspection. The issues stay in the model. The optional minimum stroke of 2.4 pixels in solid orthographic views switches off during measurement, sectioning and fading. It affects neither pipe diameters nor model coordinates. Split CII reducers with compatible straight adjacent axes use a tapered display shell. Each half retains its analysis edge and uses the larger end radius for conservative path screening. The drawing supplies no manufacturer geometry or cone-angle verification.

### Load and unload cycles

**Try the [stop reversal example](examples/stop-reversal.json).** Open the file in the workbench. The two-metre cantilever has a grounded RX stop and a 3 kN·m operating torque. With two cycles and four steps per leg, N1 reaches 0.0205 rad at the first peak. The final unloaded rotation is 0.0095 rad (0.544°), while the slider reference is 0.0100 rad. The stop dissipates 0.0475 kJ in total. The return torque is zero within roundoff.

Open **Issues → Structural review** on a solved network. For E and F the controls are already visible in **Issues** after the hydraulic failure. Select **Load / unload · Linear geometry**, a condition, steps per leg and a cycle count. Choose **Run cycles**. **Expand / split** enlarges the plot. Select a stop axis, use the slider or jump to a load reversal. Clicking a result locates the node or edge on the original model. The point on the graph marks the selected step. The segments join computed states and do not locate the exact time of yielding. With no stops the graph shows the largest shift at each step.

The API command `reviewLoadPath` requires `network`, `conditionId`, `stepsPerLeg` (1–32) and `cycles` (1–4). This is a quasi-static diagnostic with no time scale, stress verdict or fatigue interpretation. The selected condition defines both end states. The analysis first equilibrates sustained load (SUS) from a virgin state. It then cycles from SUS to operating load (OPE) and back to SUS. The step factor λ runs from 0 to 1 and back. Every leg interpolates the compiled load vectors as (1−λ) SUS + λ OPE, including the strain loads. Restraint movements scale with λ. Gravity and other common terms remain present. This review uses the default stress options with Bourdon pressure elongation off. Section and material properties stay fixed. The solver never treats the list of conditions or the design cycle count as an operating sequence.

A prescribed case value of zero still restrains that axis. A case with at least one prescribed component overrides the node's default displacement vector. The review checks the compiled restraints before starting. If a prescribed pipe axis disappeared at a trimmed corner or the support cannot apply the movement, the review stops and names the node and axis. To move a contact base, use the node displacement on a supported contact direction. A fixed translational axis on a flexible support accepts its default imposed travel. A finite spring or a bilinear slider alone does not impose that travel.

The stop model assumes kinematic hardening. A spring K2 acts in parallel with an elastic slider of stiffness K1−K2 and force limit Q = Fy−K2 × knee. Here knee = Fy/K1, or zero for an initially fixed axis. The slider reference p starts at zero. Sticking retains p, while sliding sets p to signed travel minus the signed knee displacement. The reported reaction acts on the pipe. Positive travel and positive reaction use the same global axis. Cumulative stop dissipation adds Q × |Δp| at each accepted step, including initial seating. It excludes support friction. Translational axes use m and kN, rotational axes rad and kN·m. The workbench displays mm and degrees.

Every trial uses the last accepted slip and contact references. When contact opens, the reference follows the pipe relative to the moving support along both tangents. Recontact uses the last sampled open position. A coarse step can miss the exact point of first touch or a lift and return within one step. Numerical retries keep the friction reference fixed until equilibrium. If a step fails, the command withholds the entire path. Residual shift is measured relative to the first SUS equilibrium at all sampled pipe stations, including bend points. The controlling location can change. A result points to a network node, a named bend point or a position on an edge. The peak chord swing measures the angle between the original and displaced element axes, including bend chords. It excludes twist about the chord. The entire path uses linear frame geometry, including at large swing angles.

Two cycles with the imported OPE1 definitions and eight steps per leg gave the following local sensitivity results. The imposed movements in the last row were held at zero for comparison with the loading convention of F L2. These are predictions under the assumed slider law. The paired XML files supply no corresponding unload history.

| Input | Peak element swing | Largest shift on first return to SUS | Second return |
|---|---:|---:|---:|
| E with imposed lift | 54.373° on E386 | 50.176 mm at N820 | 50.197 mm at N820 |
| F with imposed lift | 36.307° on E240 | 64.191 mm at N920 | 71.006 mm at N1340 |
| F with movements held at zero | 1.894° on E25 | 64.222 mm at N920 | 71.006 mm at N1340 |

With the imposed lift in F, two steps per leg left gap 144 unsettled on step 7. The solver withheld the path. Four and eight steps completed both cycles. At four steps per leg the first return in F with movements held at zero was 63.602 mm. Repeat with finer steps and compare like nodes before interpreting a residual. In particular, E and F with lift show substantial geometric effects beyond the assumptions of this path.

### Large rotations of mechanical frames

**Try the [frame rotation example](examples/frame-rotation.json).** Open **Issues → Structural review** and compare at 16 increments and 16 divisions. The end moment is deliberately large to test geometry. It is unrelated to a permissible load. The linear tip translation in Y is 1 m. The corotational tip moves about −316.8 mm in X and +919.5 mm in Y. The distance between the two predicted tip positions is 326.84 mm. Repeat with 32 divisions. The warning about an end turning more than 0.02 rad relative to its chord (NL-3) clears in this example. The linear solver still flags its own small-displacement limit.

Choose **Large rotations · Mechanical 3D** and **Compare rotations**. The command `reviewLargeRotation` requires `network`, `conditionId`, `increments` (1–64) and `divisions` (2–64). It ramps mechanical OPE loads from zero. The corotational and linear solvers use the same refined mesh and the same nodal weight distribution. The compiler projects gravity onto the local axes of each actual subdivision, including near-vertical members where the reference axis can change. Each element contributes half its weight at each end, preserving the total weight and first moment without freezing reference end couples. This quadrature is approximate. A coarse mesh can give poor results even when equilibrium converges.

Increase the load increments and straight-member divisions independently. Generated bends use at least eight chords and round an odd target up to preserve the midpoint. Imported bend pieces retain all original stations. The review uses each piece's chord length, radius and oriented plane normal to reconstruct a minor circular arc. A positive turn follows the right-hand rule from the start toward the end about that normal. Each piece receives at least two subdivisions, scaled to its share of the full bend angle where available. Check source normals before use. Reversing the endpoints requires reversing the normal. Two endpoints and a radius alone cannot identify the intended side. For stations rounded to six decimal places in metres, the chord checks allow up to √3 μm of endpoint rounding plus a small relative tolerance. They compare distances in metres to avoid amplifying rounding on short pieces. The result states the actual numbers of bend elements and frame stations. Compare these counts before claiming a refinement changed the mesh. The 600-node limit bounds dense reference matrix storage.

The result ranks every sampled station by the distance between the two predicted positions. Each row gives both translations in metres, the corotational rotation vector in radians and the original location. The trimmed corner maps to near, mid and far bend stations. Intermediate mesh points point to the parent edge. A 12 m DN25 Sch 40 pipe fixed at both ends under gravity provides a useful check. With 16 straight divisions the largest difference is about 153 mm at 6 m, although both ends have zero translation.

For both commands, `geometry` describes the element with the largest swing. The independent `axial` record describes the greatest absolute change in element length and preserves the sign. The quantities refer to the indicated mesh element, whose reference length is included. The length minus its axial projection measures geometric shortening relative to the original axis. The corotational solution already includes this effect. None of these metrics measures stress error or the extension of a whole pipeline.

This mode requires zero gauge pressure and excludes thermal strain, gap contact and node links. It supports prescribed translations on restrained axes and grounded bilinear stops. A rotational stop requires a single hinge axis with both other rotations fixed. See [mechanical rotation review](ROTATION_REVIEW.md) for endpoint checks and exclusions.

Tees are included. In this mode one flexible member, one run diameter long and centred on the run surface, replaces the zero-length connector and the rigid length of the linear model. It carries the B31J in-plane, out-of-plane and torsional stiffness in axes that turn with the joint, including on branches skewed to the global axes. The first member of each branch must be longer than one run diameter. The B31J factors are linear, so a large rotation *across* the joint remains outside their basis. The review still reports motion only, not joint moments or stresses. Unsupported conditions and failed increments produce no comparison. **E and F still need simultaneous finite rotations, imposed motion, strain and contact history.** Both diagnostics leave the coupled evaluation unchanged.

The synthetic tests exercise signed force and torque reversals with finite and initially fixed K1, residual slip, stop work, the elastic limit, frictional return, movement interpolation and refusal of invalid paths. A two-metre cantilever loaded by an end moment EI/L approaches a circular arc through one radian. Its in-plane tip error decreases over 4, 8, 16 and 32 divisions and is below 1 mm at 16. Gravity acts out of plane. This benchmark does not establish accuracy on a full swivel network.

### Engine limits and integration tests

The following observations apply to the [Stabileo revision pinned by Piping](https://github.com/lambdaclass/stabileo/tree/a0907d2684642a7da5ea5bd40df24c2465477d1c/engine/src). They describe the 3D corotational path only. Check the actual dependency revision when repeating this review.

| Area | Behavior at the pinned revision | Piping behavior and next verification |
|---|---|---|
| [Zero-length connectors](https://github.com/lambdaclass/stabileo/blob/a0907d2684642a7da5ea5bd40df24c2465477d1c/engine/src/element/connector.rs#L508-L532) | The solver assembles stiffness in global axes and accumulates force terms separately. Large opposing penalty forces can lose precision. | Piping replaces tee connectors with a short member in this mode and excludes node links. Tests cover full load at 1–64 increments, independence from the global axes, agreement with the linear connector model and the joint law after a turn above 40°. |
| [Support springs](https://github.com/lambdaclass/stabileo/blob/a0907d2684642a7da5ea5bd40df24c2465477d1c/engine/src/solver/corotational.rs#L2491-L2517) | Each spring contributes stiffness times a scalar DOF. | Piping excludes rotational springs in this mode. Define whether the axes follow equipment or stay fixed to ground. Verify the moments and tangent under successive rotations about different axes. |
| [Mechanical loading](https://github.com/lambdaclass/stabileo/blob/a0907d2684642a7da5ea5bd40df24c2465477d1c/engine/src/solver/corotational.rs#L1690-L1720) | The solver rejects thermal loads and prescribed motion. It scales a reference load vector assembled once. | Piping distributes gravity to mesh nodes and verifies total force and first moment. Check mesh convergence separately from load increments. Test free thermal growth and imposed rigid motion independently before combining them. |
| [Frame end moments](https://github.com/lambdaclass/stabileo/blob/a0907d2684642a7da5ea5bd40df24c2465477d1c/engine/src/known_issues.rs#L533-L539) | NL-3 flags end rotation relative to the element chord above 0.02 rad. | Piping displays the warning. Compare end moments as well as translations across meshes. The warning threshold concerns local deformation, so a large rigid rotation alone does not determine the outcome. |

Two proposed checks for a future engine revision use public, synthetic geometry.

1. Model a cold, unpressurized DN100 Sch 40 header with anchors 8 m apart and a free 2 m DN50 branch at midspan. Under gravity, compare 1, 16 and 64 load increments at a fixed mesh. Record residuals, reactions, branch motion and the final load factor. Repeat after a common translation of both connector ends to isolate cancellation.
2. Apply the same rigid rotation to both sides of an unloaded tee and check for zero relative moment. Then turn the branch through 90° and apply torque about its deformed axis. Compare the response with an independently rotated reference model, transforming the loads, restraints and observations consistently. Test bending separately.

After these checks, repeat the [load and unload cycles](#load-and-unload-cycles) with independent reference histories for E and F. Keep the case definitions, movement inputs and friction law explicit. The current XML comparisons cannot validate the unloading branch.

## Compatibility notes

- A model with bilinear stops can report a lower ratio than the allowable and still require review. The default stiffness model does not establish whether the stops yielded. A false `passed` flag can therefore mean withheld approval. Inspect `verified`, the stress ratios and the warnings separately for occasional loads, spectra and surge histories.
- A movement row with six null entries leaves the nodal default active in the solver, the Eq. (16) screen and CII export. An explicit zero is a prescription. Both static and cyclic bilinear reviews reject motion prescribed along the stop axis before solving.
- Rust callers that reused `CaesarXmlOptions` by value must clone it when needed. The options now own the selected reducer pairs. Use `..Default::default()` for fields not supplied. `ImportWarning` supports `PartialEq` only because reducer candidates carry floating-point dimensions. Existing consumers that require `Eq` should compare stable identifiers instead.

## Reproduction

Run from the repository root. The second command intentionally exits with two failures until the documented differences are resolved.

```sh
cargo test --release --locked -p piping-stress --test caesar_tutorial_a
cargo test --release --locked -p piping-stress --test caesar_tutorial_a -- --include-ignored --nocapture --test-threads=1
```

For the local XML study, point CAESAR_XML_DIR at the root containing the matching exports. For the reducer sensitivity run, point it at the subset containing models A–D. Set `CAESAR_XML_TEE_ENDS=1` for EXP details with tee modeling active. Run the public endpoint regression without local exports using `cargo test --locked -p piping-stress --lib caesar_xml_bench::tee_ends`.

```sh
export CAESAR_XML_DIR=/path/to/paired-exports
cargo test --release --locked -p piping-stress --lib caesar_xml_benchmarks -- --ignored --nocapture
CAESAR_XML_BILINEAR=1 cargo test --release --locked -p piping-stress --lib caesar_xml_benchmarks -- --ignored --nocapture
cargo test --release --locked -p piping-stress --lib backbone_
cargo test --release --locked -p piping-stress --lib path_
cargo test --release --locked -p piping-stress --lib rotation_
export CAESAR_XML_TEE_ENDS=1
CAESAR_XML_MATCH=BM3 cargo test --release --locked -p piping-stress --lib caesar_xml_benchmarks -- --ignored --nocapture
CAESAR_XML_MATCH=BM3 CAESAR_XML_BRANCHES='{"35":"weldingTee","40":"weldingTee"}' cargo test --release --locked -p piping-stress --lib caesar_xml_benchmarks -- --ignored --nocapture
CAESAR_XML_MATCH=BM3 CAESAR_XML_BRANCHES='{"35":"weldedOnFitting","40":"weldedOnFitting"}' cargo test --release --locked -p piping-stress --lib caesar_xml_benchmarks -- --ignored --nocapture
CAESAR_XML_MATCH=BM3 CAESAR_XML_NO_TEE_FITTINGS=1 cargo test --release --locked -p piping-stress --lib caesar_xml_benchmarks -- --ignored --nocapture
CAESAR_XML_INFER_REDUCERS=1 cargo test --release --locked -p piping-stress --lib caesar_xml_benchmarks -- --ignored --nocapture
CAESAR_XML_MATCH='<model D file name>' CAESAR_XML_REDUCER_ELEMENTS='[[20280,20290]]' cargo test --release --locked -p piping-stress --lib caesar_xml_benchmarks -- --ignored --nocapture
(cd web && node --test tests/caesar-review.test.mjs)
```

Next, compare one eccentric reducer and one bilinear swivel against independent reference solutions, including the post-yield branch of the swivel. Compare displacements and end forces before stress factors. Keep a separate list of omitted terms, unmatched nodes and fallback solutions.
