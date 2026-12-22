# Interop 2 · Import review

Open **Issues → Import review** after loading a PCF, CAESAR II neutral file or CAESAR II XML. The review reads the current network directly, including validated geometry for which the coupled solve failed. A saved project may already contain changes since import. Keep the original source file separately. See [pipe sizes on import](IMPORT_DIMENSION_CHECKS.md) for the catalogue matching rules and limits.

## Review a model

1. Read the original import warnings. In a PCF these may include assumed material and schedule, missing pressure or temperature, and automatically assigned restraints. Confirm them against the line list. A later edit preserves the original warnings alongside the current values.
2. Check for circuits missing a pressure reference and recorded sections with no corresponding edge. Structural links do not supply a hydraulic connection.
3. Select **Dimensions differ** and sort by **Largest |Δ area|**. Inspect both dimensions even when the area change is zero. Search by edge, node, tag or material. Click an edge number to close the dialog and locate it in the workbench.
4. Use **Export all JSON** for all rows, independent of filtering and sorting. The report includes current conditions, endpoints, materials, dimensions, warnings, the comparison tolerance and a SHA-256 fingerprint of the current network in the same representation as the workbench. The fingerprint identifies the model being reviewed. It cannot identify or authenticate the original source file. Review the exported contents before sharing.

## Find an omitted record

In **Assumptions and warnings**, choose **Omissions** to see records such as a PCF pipe with a missing endpoint. Search for a source line (for example, `Line 17`), warning code or message. **Supports** includes a hanger converted to a rest, assumed friction and lost CAESAR II restraint properties. **Dimensions** includes assumed schedules and bore approximations. **Mass** lists missing weights, assumed units, applied dry masses and losses during topology cleanup. The original notices keep their source line numbers. Check the [line schedule](LINE_SCHEDULE.md) for the mass used on each run. **Current** identifies issues found in the open network. Filters appear when there are different groups to compare.

The source line points into the original file. It does not track a new edge after an edit. A warning can describe more than one component, so the counts refer to warnings. **Other** includes unclassified codes and older projects with text alone. A missing warning cannot establish a complete import. Check the original drawing and source file.

Saved projects and **Export all JSON** retain the full list in `importWarnings`. When available, `importWarningRecords` also preserves each code, message and optional source line. These fields come from the project and are outside the network fingerprint. Filtering only changes the display.

## Reading the table

The summary counts differences only among recorded sections with a valid catalogue comparison. A dash means no comparison was possible. Check source warnings even when all compared walls agree. A conflicting PCF declaration may have been replaced by a catalogue default before this comparison.

| Row | Interpretation |
|---|---|
| Dimensions differ | At least one recorded dimension differs from the catalogue by more than 0.0000001 mm. This threshold only absorbs numerical roundoff. Differences include ordinary source rounding. |
| Dimensions agree | Both OD and wall agree at this threshold. Material properties, stiffness, loads and code assumptions still require verification. |
| Catalogue only | No separate section dimensions are recorded. The schedule may originate from a PCF import default. |
| Rigid | The model contains a rigid mass, including a possible zero-mass construction element. The row shows kg and omits the annulus comparison. |
| Equipment | A pump or valve without a recorded rigid mass. |
| Weighted span | The declared dry mass replaces the steel shell on a flange or inline component. The catalogue bore still determines the contained fluid. |
| No comparison | The exact catalogue dimensions are unavailable, including when the live engine is disabled. |
| Invalid section | Recorded dimensions or mass are missing or invalid for the section type. |

For a catalogue pipe, the OD comes from the workbench OD table. Rust supplies the exact gross metal area for the DN and schedule. The wall is the smaller root of `A = π t (D − t)`. The review never substitutes another schedule. The percentage is `100 × (recorded area / catalogue area − 1)` before deducting corrosion allowance. A recorded zero allowance overrides a network allowance. The JSON includes recorded allowance in mm when available.

The review compares data that survived import. It cannot reconstruct skipped components, recover unrecorded source attributes, establish source-file equivalence or authorize design. Use the [CAESAR II rerun checklist](CAESAR_RERUN.md) for independent result comparisons.

## Check an exchange before sharing

On a current model, open **Issues → Import review → PCF round trip** or **CII round trip**. The web worker exports the model in the selected format and immediately reads those same bytes through the local WASM importer. CII uses the CAESAR II neutral format. It does not exercise the XML reader or run an external application. For an imported model, this starts **after** any losses at the first import. Retain the source document for that independent check.

The first rows highlight component type changes. In the bundled two-pump example both formats pair all 17 runs and 17 nodes. The internal PCF round trip keeps both pumps and their direction, even though E6 becomes E9. The CII reader also restores E4 and E6 when the private pump records survive. See [transfer limits](INTEROP_TRANSFER.md). The audit leaves the open network unchanged.

- A node pair requires exactly one candidate in both directions within 0.01 mm in global XYZ. An edge pair requires both paired endpoints and exactly one edge between them in each network. Reversed directions are reported. Parallel runs, duplicate positions and changed segmentation can leave unpaired items. Check those manually. Unpaired counts do not measure lost material.
- The table compares paired component attributes in the engine's exchange representation, including schedule, material ID, loss coefficients, recorded sections and hydraulic data. It compares support definitions, boundary conditions, imposed motions, nodal loads and tags. Global rows include conditions, installation temperature, materials, fluid and obstacle data. Expand long values for the full record. A dash denotes an absent value or item.
- Counts are table rows. Object-valued attributes such as a support definition count as one change. Comparison uses exact field values, including rounding and different default representations. Geometry within the pairing tolerance, other stress metadata, formulae, load envelopes and analysis results are outside this comparison. An empty table cannot establish equivalence.
- Filter by category or search by ID, attribute or value. Click a source edge to locate it on the original network. **Save .pcf** or **Save .cii** downloads the exact exchange file. **Export all JSON** includes the section review and the active exchange with paired IDs, all differences, warnings, engine version and SHA-256 of the file, regardless of filters. Save one report per format before switching. Both downloads may contain sensitive model information.

## Pump exchange

**Stabileo PCF** writes a `MISC-COMPONENT` with `SKEY PUMP`. The first endpoint is suction and the second is discharge. A private `COMPONENT-ATTRIBUTE1 STABILEO-PUMP-V1` record holds compact JSON with the ordered endpoints in metres, tag, nominal DN and schedule, optional nozzle DNs, parabolic curve including NPSHr and any tabulated curve with scaling factors. The exporter no longer inserts a fixed 150 kg weight. Tags and curves are readable in the file. Review these data before sharing.

- The importer checks the version, complete writer encoding, component and symbol, both bores, ordered coordinates within 0.0001 mm of the stored endpoints, pipe catalogue entry and active curve. A successful read produces `pcfPumpExtension`. The marker does not authenticate the source. Check the values against the pump datasheet.
- Other applications may ignore, truncate or strip the attribute. An older or external pump symbol alone, duplicate attributes or incompatible data produce `pcfPumpUnavailable` with a source line. A two-ended miscellaneous component can return as an inline pipe under the normal PCF rules. No pump curve is inferred. If merging endpoints or discarding a disconnected circuit would remove a decoded pump, import fails.
- Version 2 adds a declared pump centre and shaft axis when available. Both versions omit recorded stress sections, local liquid state and fittings. Confirm these along with material, loads and hydraulic boundaries separately. The [round-trip audit](INTEROP_3.md) flags changes to the recorded centre and shaft axis.

**CAESAR II neutral** export reports each affected pump by edge ID. A native pump uses a RIGID element with pipe-shell weight. A recorded stress section instead governs its mass and can produce a pipe when it has no rigid mass. Without a valid private pump definition, the reader uses an open valve with K = 0.5 for RIGID segments and reports `ciiRigidHydraulics`. This placeholder cannot establish equipment identity or hydraulic performance. Restore pump curves, direction and nozzle data from the original model before using the transferred network for hydraulics.

## Regression checks

Run `cargo test -p piping-interop` at the repository root for the Rust exchange regressions, including parallel pumps, point curves, inconsistent PCF attributes and CII placeholders.

From `web/`, with the WASM module and Chromium installed, run

```sh
npm run build
node --test tests/import-audit*.test.mjs
```

With an absolute path to a local directory of paired CAESAR input and output XML files, run the optional check

```sh
CAESAR_AUDIT_DIR=/absolute/path/to/private-pairs node --test tests/import-audit.test.mjs
```

The optional test uses the rerun package to discover pairs, imports the inputs with the compiled WASM command, checks row coverage and dimensional retention, and reconstructs catalogue areas. It prints aggregate counts only. In the six local models reviewed on 20 December 2026 the audit covered 948 edges, including 196 rigid elements and 752 pipes with dimensional differences including rounding. Eight hydraulic circuits lacked a reference. No section lacked a matching edge. The section review browser fixture is a synthetic PCF.

For an optional local directory containing PCF files, run

```sh
PCF_AUDIT_DIR=/absolute/path/to/private-pcf node --test tests/import-audit-roundtrip.test.mjs
```

The import accepts prefixed sizes such as `NPS2` and `NPS1.5` in the fourth keypoint field when the file declares the bore in inches (`INCH` or `IN`). Coordinate units are independent. A metric or sixteenth-inch bore header does not enable the prefix.

On 20 December 2026 accepting prefixed sizes raised the local sample from 74 to 75 of 86 PCF files completing both legs of the internal exchange. Nine rejected inputs had no component endpoint records, one had empty endpoint records and one lacked elbow centre points and specified a radius smaller than half the chord. The [component bore check](INTEROP_TRANSFER.md#local-exchange-evidence) handles separate bore fields and rejects this inconsistent geometry. The importer provides a diagnostic when it cannot build any valid pipe components.

Of 2,270 current and 1,927 reimported runs, 1,714 paired uniquely. Manual review remains necessary for 556 source and 213 returned runs. The test checks pair uniqueness and accounting on each side and prints aggregate figures only. No external receiving application was tested.
