# Flange Engineering 1.0 | Static screening register

Use **Analysis → More → Flange Engineering** at desktop width (at least 1000 CSS pixels). Open a solved model or a validated structural draft. The register works independently of the design verdict for the network.

## Review a line

1. Select a pipe, node or piece of equipment in the scene. Choose the **pipe end** carrying the load. **Locate** focuses that node. Two pipes ending at the same valve can have different section forces. Confirm the side using the edge and node IDs.
2. Confirm the pressure class, B16.5 material group of the actual flange and **G** in mm from the joint data. G is the effective gasket reaction diameter. Substituting the nominal bore or the gasket outside diameter changes both load terms. No automatic dimensional lookup is performed.
3. **Assign cut** adds or replaces one record. Review the list before pressing **Screen all**. Pending connections have no numerical result. Pumps, valves and declared lap-joint or double-welded slip-on joints suggest candidates. The visual catalog suppresses suggestions for welded or union valves. A suggestion does not establish the presence of a flange. Explicitly add any other pipe ends required by the project.
4. Read the governing percentage and expand the cases for pressure, external contribution, axial force, bending moment and temperature. Inspect solver warnings. Multiple cuts at a node share a single marker. The selected cut takes precedence, otherwise the highest available ratio is displayed. The register lists each individually.
5. **Pin peaks** keeps a reference in this session. After a change, reopen and screen the assignments again. Δ is the difference in percentage points between independent maxima for the same edge and node. Check the old and new case and specification before attributing a change to the support layout. A pin is a numerical reference, not a model backup.
6. **Bolt design** opens the separate [Appendix 2 and optional PCC-1 calculation](../crates/piping-stress/src/flange_design/mod.rs) with only the cut carried over. Enter the actual pressure, net dimensions, gasket, bolt and allowable data. The freely rotatable exploded assembly is schematic. Its bolt pattern, gap, colors and ring dimensions do not represent a calculated gasket compression field.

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

Run the [API tests](../crates/piping-api/tests/flange_review.rs) and [cantilever comparison](../crates/piping-stress/tests/flange_design.rs) with `cargo test --release -p piping-api --test flange_review -p piping-stress --test flange_design`. The cantilever uses known end actions, checks both sides against the individual calculation, and exercises a temperature outside one material table. The [browser tests](../web/tests/flange-engineering.test.mjs) use the actual WASM worker. From `web`, run `npm run build:wasm && npm run build && node --test tests/flange-engineering.test.mjs`.
