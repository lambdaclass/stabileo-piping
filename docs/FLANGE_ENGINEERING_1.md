# Flange Engineering 1.2 | Joint inspection and static screening

Use **Analysis → More → Flange Engineering** at desktop width (at least 1000 CSS pixels). Open a solved model or a validated structural draft. The register works independently of the design verdict for the network.

## Review a line

1. Select a pipe, node or piece of equipment in the scene. Choose the **pipe end** carrying the load. **Locate** frames the selected equipment flange when available and falls back to the node. It clears an existing isolation. **Overview** fits the line. Two pipes ending at the same valve can have different section forces. Confirm the side using the edge and node IDs.
2. Confirm the pressure class, B16.5 material group of the actual flange and **G** in mm from the joint data. G is the effective gasket reaction diameter. Substituting the nominal bore or the gasket outside diameter changes both load terms. The graphic does not supply G or any design inputs.
3. **Assign cut** adds or replaces one record. Review the list before pressing **Screen all**. Pending connections have no numerical result. Pumps, valves and declared lap-joint or double-welded slip-on joints suggest candidates. The register skips rigid links and valves with welded or union connections. A suggestion does not establish the presence of a flange. Explicitly add any other pipe ends required by the project.
4. Read the governing percentage and expand the cases for pressure, external contribution, axial force, bending moment and temperature. Inspect solver warnings. Multiple cuts at a node share a single marker. The selected cut takes precedence, otherwise the highest available ratio is displayed. When there is no ratio, **Check data** takes precedence over pending cuts. The register lists each individually.
5. **Pin peaks** keeps a reference in this session. After a change, reopen and screen the assignments again. Δ is the difference in percentage points between independent maxima for the same edge and node. Check the old and new case and specification before attributing a change to the support layout. A pin is a numerical reference, not a model backup.
6. **Bolt design** opens the separate [Appendix 2 and optional PCC-1 calculation](../crates/piping-stress/src/flange_design/mod.rs) with only the cut carried over. Enter the actual pressure, net dimensions, gasket, bolt and allowable data. The visualization does not provide dimensions to this check.

## Inspect the joint

Choose **Assembled** to see the installed arrangement, **Exploded** to separate the faces and gasket, or **Section** to inspect the bore and cut metal. Expand the drawing to select components from a list. The front-on section shows the reference outside diameter and plate thickness in mm. Rotating the assembly or activating load arrows hides the dimensions. Turn off the arrows and press **Fit** to restore them. Click the model or a component a second time to release its highlight. Escape returns to the register. Selecting the gasket in the exploded view identifies the effective reaction circle when G falls within the illustrated annulus. The graphic does not validate G.

The **WN reference** view uses selected raised-face weld-neck dimensions for DN 50, 80, 100, 150 and 200 in classes 150, 300 and 600 from the [LFP dimensional catalogue, pages 1, 2 and 4](https://www.lfpco.com/wp-content/uploads/2017/08/Dimensions-of-weld-neck-flanges-ASME-B16.5.pdf). Check the supplier drawing for the actual assembly. Bore, gasket, weld and fastener details are illustrative. Unlisted combinations and declared slip-on or lap joints use a generic weld-neck illustration marked **Schematic WN**. The plant view previews the selected pattern on matching equipment ends while the register is open. It preserves the nozzle and pipe endpoints. Unmatched nozzle diameters keep the normal equipment drawing. Neither view alters the model or the load cut.

After **Screen all**, **Peak loads** displays the governing case at the selected cut. Axial arrows point out for tension and in for compression. The curved arrow on the −X face follows the right-hand rule about the local bending vector [0, My, Mz]. The JSON case exposes the signed components as `localBendingKnm`. Arrow lengths are symbolic. The corner axes rotate with the joint. A dot means the axis points toward the viewer and a cross means it points away. The arrows show the section actions. The separate contact study below estimates the internal load distribution. Changing the inputs clears these arrows until the register is screened again.

## Contact map (1.2)

After **Screen all**, select a complete cut and open **Contact map** next to **Peak loads**. If the 3D inspector cannot initialize, the map remains available below the cut results. Start with the case governing the equivalent pressure screen or select another simultaneous reading. The screen peak need not govern joint contact. **Preload only** removes the pressure and all pipe actions.

1. Confirm the stud count and pitch circle from the actual joint drawing. Where available, the inspector offers the WN reference values. Enter the inner and outer diameters of the load-bearing sealing annulus in mm. Require ID < G < OD < pitch circle.
2. Enter retained preload per stud in kN, effective axial stiffness of one stud in kN/mm and the slope of gasket stress against compression in MPa/mm. Obtain these independently. **Use example** supplies arbitrary demonstration values. The sample seal OD is limited to half the space between G and the bolt circle when necessary. The reference example is unavailable when G reaches or exceeds that circle. The example flag stays on for all subsequent edits until the dialog is reopened.
3. Choose **Calculate distribution**. Hover or tap a stud or cell for its value and local angle. **Show grid** outlines the 720 sampling cells. Stud tension and gasket pressure use independent scales that update with the case. Pink denotes zero load. The open-area estimate counts samples with zero pressure, including the boundary at first unloading.
4. Export **CSV** for stud and gasket cell data, or **Save JSON** for inputs, case identity, force balance, refinement differences and exclusions. The screen and contact dialog display gauge pressure in bar. Contact CSV and JSON inputs use kPa, and gasket compression is in MPa. Editing an input clears the old results. Closing the dialog discards this trial. The contact study leaves the rating, bolting check, model and register untouched.

### Model and limits

The command `reviewFlangeContact` accepts an `input` object. The [implementation](../crates/piping-stress/src/flange_design/contact.rs) assumes an initially balanced, uniformly preloaded joint with two rigid faces. It solves three equilibrium equations for normal translation and two relative tilts. The pressure thrust uses the area inside the specified G as a fixed modeling assumption, even after separation. Use physical gauge pressure and the simultaneous axial section force excluding end thrust. Using equivalent pressure here would count the external actions twice.

With local coordinates y, z in mm, separation u in mm, uniform retained preload F₀ in kN, total sealing area A in mm² and pressure P in kPa,

```text
u(y,z) = u₀ − z·a + y·b
Tᵢ = max(0, F₀ + k_stud·uᵢ)                        kN
pⱼ = max(0, 1000·n·F₀/A − k_gasket·uⱼ)             MPa
Σ Tᵢ − Σ pⱼ·Aⱼ/1000 = N + P·π·G²/(4·10⁶)          kN
```

Weight the same signed forces by −z/1000 and y/1000 for the solver's local My and Mz in kN·m. The contact map and its exports give the local +Y and +Z unit vectors in plant XYZ coordinates (`localAxesYz` in JSON). The map is viewed from +X, so local +X points toward the reader and the angle runs counterclockwise from +Y. The joint section view instead looks along −Z. The studs and angular cells both start half a pitch from +Y toward +Z. Stud 1 is an assumed clocking reference. Match that orientation to the installation before comparing numbered studs. The map uses six equal-area bands, each with 120 sectors. Sampling uses midpoints in squared radius and angle.
A damped Newton iteration seeks equilibrium by reducing the convex potential energy of the springs and loads. The line search also accepts a step that reduces the residual norm by a factor of 100, since rounding can obscure a small energy decrease. When too few springs remain engaged to fix the joint, the trial step uses an additional 0.1% of the fully engaged stiffness. The final balance uses only the actual spring forces. The converged state must have a nonsingular engaged stiffness. Unresolved equilibrium returns an error. Extreme stiffness contrasts can prevent convergence. Randomized tests found such failures near a stiffness ratio of 10⁹.

Each study also solves a 12 × 240 grid. The footer reports absolute differences in the largest per-stud change, sampled peak compression and unloaded area in percentage points. The displayed minimum and peak refer to samples within the annulus. Neither is an extremum evaluated at the gasket rim. Sampling farther toward the outer edge can change the peak even under full contact. This comparison only tests spatial sampling of the assumed annulus. There are no 3D solid elements, flange flexure, bolt-hole stresses, friction, temperature-dependent joint materials, hysteresis or leak prediction. [Novak et al., SAE 970524](https://saemobilus.sae.org/papers/effect-flange-flexibility-response-gasketed-bolted-joints-subjected-external-forces-970524) discuss why flexibility can change bolt response substantially. A comparison against a flexible 3D joint or measurements remains open.

## Records and scope

- **Save register** writes a separate `piping-flange-register/1` JSON file. Normal model save, undo and autosave do not include it. A new model resets assignments and the pin. The register checks both pipe endpoints, DN and equipment identity on load. Confirm physical identity when IDs may have been reused. Import replaces the complete list only after validation and never restores results.
- **CSV** contains each load case, units, the model fingerprint, notes, and a row for each incomplete or pending candidate. **Report HTML** is a printable calculation summary with a peak table and case register. **JSON** contains the returned rows, provenance, solver notes and optional pinned review. Keep the input model and register with the report.
- The structural solve uses the supplied network conditions and stress options. The panel uses default stress options and does not replay coupled hydraulic or thermal overrides. The rating temperature is the compiled pipe temperature for that condition. Independently establish that this is appropriate for the actual flange. The screening uses operating pressure for each condition, not a separate design-pressure envelope.
- The [ASME B16.5 scope](https://www.asme.org/codes-standards/find-codes-standards/b16-5-pipe-flanges-flanged-fittings-nps-1-2-nps-24-metric-inch-standard) informs the nominal size bounds. The existing lookup uses the project's B16.5-2020 tables for groups 1.1, 1.9, 2.1, 2.2 and 2.3. Range checks do not establish availability of a specific size, facing, class or material. Confirm the project edition, grade, pressure-temperature rating and gasket data independently.
- The method combines simultaneous local axial tension and resultant bending with internal pressure. Compression adds zero equivalent pressure. Torsion, transverse shear, dynamic and occasional cases, gasket relaxation and bolt tightening are outside this screen. A ratio below one does not establish leak tightness. A ratio above one calls for further assessment. No approval is emitted.

## API, CLI and WASM

`reviewFlanges` takes `network`, a nonempty `flanges` list and optional `options` matching the structural solver. Each entry supplies `location.edgeId`, `location.nodeId`, `flangeClass`, `materialGroup` and `gasketDiameterMm`. The tool manifest enumerates classes and material groups. The engine solves once per condition and reads the same local cuts used for the single bolted flange check. SUS, installed SUS when present, OPE and optional frictionless repeats stay separate.

For pressure in kPa, positive tensile force in kN, resultant bending in kN·m and G converted to metres,

```text
P_eq = P + 4 max(F,0)/(π G²) + 16 |M|/(π G³)
ratio = P_eq / rating(T)
```

Duplicate cuts, ambiguous condition IDs, bilinear stops or a failed structural solve stop the review. If a cut is unavailable, the gasket diameter is invalid, or one condition lacks a rating, that row returns an issue and zero cases. A partial envelope could hide the governing load.

## Reproduce

Run the [API tests](../crates/piping-api/tests/flange_review.rs) and [cantilever comparison](../crates/piping-stress/tests/flange_design.rs) with `cargo test --release -p piping-api --test flange_review -p piping-stress --test flange_design --test flange_contact`. The cantilever uses known end actions, checks both sides against the individual calculation, and exercises a temperature outside one material table. The [WASM equilibrium tests](../web/tests/flange-equilibrium.test.mjs) compare 1,000 open or compressed joints against closed forms and reintegrate 1,000 maps under combined loads. The [browser tests](../web/tests/flange-engineering.test.mjs) use the actual WASM worker. From `web`, run `npm run build:wasm && npm run build && node --test tests/flange-engineering.test.mjs tests/flange-equilibrium.test.mjs`.
