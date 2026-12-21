# Interop 3 · CAESAR II fitting evidence

The [fitting review](../crates/piping-stress/src/caesar_xml_bench.rs) compiles the paired C and D imports and checks expansion stress intensification factors (SIFs) before any structural solve. Only one of D’s four inferred reducers reproduces the exported factors to six decimal places. Keep reducer inference opt-in and request source fitting data before changing the defaults.

## Compare a supplied return

Use **Issues → Import review → Compare file…** to check a file received from a colleague against the open network. Choose a PCF (`.pcf`), CAESAR II neutral text (`.cii`) or CAESAR II input XML (`.xml`) up to 32 MiB, encoded as UTF-8 with an optional BOM. An XML output report cannot supply the model. The XML reader uses default settings and leaves possible reducers as pipes. If the source model includes manually confirmed reducers, check the resulting topology changes and the importer warnings. The worker reads the file locally, without exporting or replacing the open project. **PCF round trip** and **CII round trip** instead test the built-in writer and reader together.

Check the file name, SHA-256 prefix and **Exchange notes** before interpreting differences. Confirm the sender, revision, units, coordinate frame and import defaults separately. Both sides use the same matching rules as the internal review. Nodes must be unique in both directions within 0.01 mm. A run must have a unique endpoint pair in each model. A moved endpoint can leave two unpaired rows even if the run ID stayed the same. Review **Topology** before comparing values on paired runs. Click a source ID to locate it in the open model. An item found only on return has no source link.

**Export all JSON** retains the source network fingerprint and all differences regardless of the active filter. The `receivedFile` section contains the file name, byte count, full SHA-256 of the original bytes (including BOM and line endings), importer command, engine version, warnings, matched IDs, missing obstacle IDs and changes. The raw file is excluded, but the report can contain sensitive model data. Keep both files private. An internal review uses `roundTrip` instead. Choosing another file clears the previous comparison and disables export until the new comparison succeeds.

This review compares imported fields. It does not launch a third-party program, authenticate a file's origin or establish engineering equivalence. A receiver can omit information that neither import records. The synthetic browser check changes one DN and moves a different endpoint, then compares the unchanged original and expects zero differences. The optional local check also re-reads six existing CAESAR II input XML files (948 runs) and checks for paired attribute changes. It uses the same inputs twice and leaves ambiguous geometry unmatched.

### Coordinate origins

For parallel coordinate axes with different origins, choose one uniquely located point in each model under **Compare origins**, then **Align nodes**. Confirm that both IDs refer to the same physical point. Verify another landmark before using the comparison. A single point cannot identify rotation, scaling, mirroring or a wrong site.

The worker adds the current point minus the received point to a copy of the received node positions, pump centres and obstacle corners. It leaves vectors, boundary conditions, elevations encoded in hydraulic head and the original file bytes unchanged. Editing either ID disables report export until the comparison is rerun or **Use file coordinates** restores the original frame. The report records both reference points, the translation and the original pair and change counts under `receivedFile.alignment`. Unpaired return coordinates in the translated comparison are in the current frame.

A local XML and CII pair passed the Rust same-job comparison, which checks relative geometry, connectivity, supports and selected attributes with tolerances. The direct comparison paired zero of 57 runs because the XML used a relative origin. After translation, both directions paired 57 nodes and 57 runs. Chromium reproduced the pairing and the same 75 field differences in both directions, with an unchanged open network. Those 75 rows included 57 recorded sections, eight masses and eight bend radii. Maximum absolute differences were approximately 5 × 10⁻⁹ m in OD, 6 × 10⁻⁹ m in bend radius and 0.000111 kg in mass. The remaining two differences were 3.257 m in hydraulic boundary head and 0.114 °C in installation temperature. Verify the elevation datum, input precision and import assumptions separately. The 0.01 mm tolerance applies only to position matching. It never suppresses a field difference.

To reproduce on a known pair, set `CAESAR_XML_CII_PAIR` to the absolute XML input file and neutral file separated by a colon. From the project root run

```sh
cargo test --release --locked -p piping-stress --lib caesar_xml_input_matches_neutral_file -- --ignored
node --test web/tests/import-audit.test.mjs
```

## Obstacle and maintenance space on PCF and CII exchange

The workbench warns before downloading PCF or CAESAR II neutral files when the project contains obstacle boxes. These writers omit the boxes, including [maintenance space](WORKBENCH_11.md). Keep the project JSON with the exchange file. A network with all its runs paired can still lose the access needed for a motor or valve.

Open **Issues → Import review** and run either round trip. Search for `Obstacle ·` to inspect individual boxes. Each row compares the full source and returned box by ID, including bounds and margin. Reordering alone has no effect. Duplicate IDs stop the comparison. **Export all JSON** includes `roundTrip.missingObstacleIds` and the full details under `roundTrip.changes`. This is an internal round trip. The recipient still needs to confirm the import in the destination system.

## Locate pump and fitting changes

Open **Issues → Import review** and run **PCF round trip** or **CII round trip**. If the exchange changes pump geometry or fitting declarations, choose **Review changes** in the amber notice. Click the source node or edge number to focus the original site in 3D. Search for `Missing` to find absent values. **Export all JSON** retains every change under `roundTrip.changes`, including the `Fittings` group, even with the table filtered.

The comparison uses uniquely paired nodes for branch types, pipe joints and CII reducer midpoint markers. It uses uniquely paired edges for pump centres in plant metres, shaft vectors and miter joint counts. A miter at the opposite end of a reversed edge gets a separate row. The comparison checks recorded values exactly. Equivalent axis representations may differ. Unpaired items require manual inspection under **Topology**. A matching midpoint marker alone gives no assurance about reducer geometry.

In the two-pump browser fixture, the internal PCF exchange pairs all 17 runs and keeps both pump curves. The pump at E6 returns as E9 with its declared centre and shaft axis through the [private V2 attribute](INTEROP_TRANSFER.md). The fixture also loses the branch type at N3, joint at N14 and miter count at E7. A pump curve alone cannot restore the recorded nozzle-load reference frame.

With the six local CAESAR II XML inputs on 20 December 2026, both internal exchanges completed on all six models. The browser engine starts from the XML import, so these counts exclude losses during that first import.

| Exchange | Source nodes paired | Source runs paired | Branch type changes | Pipe joint changes |
|---|---:|---:|---:|---:|
| PCF | 899 / 959 | 854 / 948 | 18 | 4 |
| CII neutral | 941 / 959 | 930 / 948 | 0 | 0 |

These figures cover only paired items. The CII comparison leaves 18 nodes and 18 runs without unique counterparts. Neither exchange runs a receiving application. To repeat the aggregate check, use the local `CAESAR_AUDIT_DIR` command in [Interop 2](INTEROP_2.md#regression-checks). With the application and WASM built, run the synthetic checks from `web/`.

```sh
node --test tests/import-audit*.test.mjs
```

## Reproduce

Run the synthetic tests without local files. The second command also runs the local review with `CAESAR_XML_DIR` set to the paired export root from [the rerun checklist](CAESAR_RERUN.md#xml-input-checks).

```sh
cargo test --locked -p piping-stress --lib caesar_xml_bench::
cargo test --locked -p piping-stress --lib fitting_review -- --include-ignored --nocapture
```

The review expects one input each with 24 and 96 source elements. It checks case numbers and expressions, tee locations, candidate pairs, individual stress rows and positive factors in both planes. Missing or repeated reports, ambiguous direct rows, changed candidate sets and inconsistent reducer halves require review. It accepts reversed element directions. The local check targets the original direct XML rows and rejects a split reference row. The regression pins the original C values at both tee stations in each plane and the original D values at both ends in both planes. It checks the default and inferred D factors against the observations below to six decimal places, including the three discrepancies. A pass reproduces those measurements. It cannot establish equivalence or replace a new run with confirmed fitting definitions. Verify job identities and units separately and keep exports and logs private.

## C · N35 and N40

L8 and L9 each print **1.000000 in both planes on all six tee legs**. The input omits the branch types. The default fabricated tee gives 2.446461 in plane and 1.000000 out of plane on the runs, and 2.238118 and 5.324629 on the branches. The [tee diagnostic](../crates/piping-stress/src/caesar_xml_bench/tee_ends.rs) reads the end at each junction, including the two distinct ends of 35–40. Request the branch declarations and flexibility settings. Unity SIFs alone cannot identify the joint stiffness.

## D · L21 and L40

The XML omits reducer records. All four candidates match eccentric B16.9 dimensions. Each reported value below is the same at both ends, in both planes and in both cases. The default import compiles each as straight pipe. The inferred import splits the element and puts the governing B31J factor at the midpoint. The review requires the two halves to agree on both the factor pair and the governing reducer node. It compares each compiled pair against all four source values per case.

| Source nodes | Axial length, mm | Export SIF | Default SIF | Inferred SIF | Max absolute difference with inference |
|---|---:|---:|---:|---:|---:|
| 20220–20230 | 178 | 1.452221 | 1.000000 | 1.534344 | 0.082123 |
| 20280–20290 | 178 | 1.673871 | 1.000000 | 1.673871 | 0.000000 |
| 22000–22010 | 140 | 1.463127 | 1.000000 | 1.871941 | 0.408814 |
| 22100–22110 | 140 | 1.463127 | 1.000000 | 1.871941 | 0.408814 |

Prioritize 22100–22110 for a source check. It also governs the [previous selective stress comparison](CAESAR_COMPARISON.md#selective-inference-in-model-d). Request actual part type, eccentric orientation, cone angle, knuckle radius, small-end length, factor overrides and signed end actions. The [B31J calculation](../crates/piping-stress/src/tees.rs) uses default transition geometry. A numerical match at 20280–20290 cannot establish that geometry. Stress also depends on the section and the end loads, which may change with the split. These measurements use existing local exports and do not rerun CAESAR II.
