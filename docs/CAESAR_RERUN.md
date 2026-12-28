# CAESAR II rerun package

For existing XML pairs, open [Commercial benchmark](COMMERCIAL_BENCHMARK.md) in Analysis to inspect signed differences, skipped cases and the source fingerprints. The December 23 refusal in E was resolved by [contact refinement](CONTACT_REFINEMENT.md). Large rotation still prevents acceptance.

Use this checklist for item 101. Keep the published **Tutorial A** and the unrelated XML **model A** in separate folders. The [comparison record](CAESAR_COMPARISON.md) contains the historical differences, input assumptions and sensitivity commands. A rerun of the local harness uses previously exported data. Only a new export from the source application can confirm the outstanding modeling choices.

## Prepare the export

Keep input and output XML from the same job together in a directory per revision. When several jobs share a directory, use matching `<job>_INPUT.XML` and `<job>_OUTPUT.XML` names. Keep old and new runs under separate roots. Record the application build, code edition, unit settings, coordinate convention, model revision, support and friction options, temperature and pressure sets, hanger preload, SIF basis and flexibility settings. Retain the original input and export the most precise numerical reports available. Keep source files, names, paths and local logs private.

Collect nodal translations and rotations, signed restraint forces and moments, member end loads and sustained and expansion stresses by case. Include both ends, the tee leg and plane, the actual SIF and flexibility factors used, and load combinations including imposed movements and hanger terms. Distinguish a missing result from a reported zero. Archive solver warnings, convergence information and all skipped comparisons.

## Tutorial A with the same tee basis

Reproduce the [existing fixture](../crates/piping-stress/tests/caesar_tutorial_a.rs) first. Keep the 600 °F operating and 70 °F installation temperatures, 30 psi pressure, installed spring at 28, one-way support at 35 and imposed movements at 5 and 40. Request two runs with the same geometry, restraints and loading. Record the historical tee factors for the first and select the B31J-2017 model used by the fixture for the second. If the source version cannot match it, record the difference explicitly.

| Source case | Action | Comparison |
| --- | --- | --- |
| 3 OPE | W+D1+T1+P1+H | Operating motion and signed loads |
| 4 SUS | W+P1+H | Installed sustained state and support at 35 |
| 5 EXP | L3−L4 | Expansion stress at 10 and in-plane and out-of-plane factors at 10 and 25 |

Map source vectors (X, Y, Z) to plant (X, −Z, Y), including moments. Preserve raw source units. Use the fixture's absolute and relative tolerances for each quantity. Compare each range with the same sustained state before looking at the envelope.

```sh
cargo test --release --locked -p piping-stress --test caesar_tutorial_a
cargo test --release --locked -p piping-stress --test caesar_tutorial_a -- --include-ignored --nocapture
```

The default suite has 12 tests. The second command deliberately includes two known disagreements against the historical data. Ten tee factors and one expansion stress fall outside tolerance across 207 comparisons. Keep this baseline intact. Record new B31J values separately with the settings and investigate each remaining difference.

## XML input checks

Run from the repository root with Python 3.8 or later. Use a root containing only the intended export set.

```sh
export CAESAR_XML_DIR=/path/to/paired-exports
python3 -B experimental/caesar-rerun/check_rerun_inputs.py list --root "$CAESAR_XML_DIR"
python3 -B experimental/caesar-rerun/check_rerun_inputs.py check --root "$CAESAR_XML_DIR" --models A,C,D,E,F --verbose --json /tmp/rerun-inputs.json
python3 -B experimental/caesar-rerun/test_check_rerun_inputs.py
```

The checker matches candidates by the unique input element count in this inventory. It rejects missing or ambiguous candidates, unexpected input stress units, missing case kinds and changes to selected case expressions. The local JSON logs SHA-256 digests, byte counts and case labels. Check the job identity and source settings manually. The scanner reads metadata in the existing export format. It cannot establish numerical agreement, complete report coverage, job identity or an unchanged geometry. A changed case label or count calls for review before comparing the new run.

| Model | Input elements | Imported edges | Input stress unit | Cases to check and evidence needed |
| --- | ---: | ---: | --- | --- |
| A | 15 | 15 | KPa | L5 = L3−L4. Confirm whether 20–30 is a pipe or reducer. |
| C | 24 | 48 | N. / sq.mm. | L3 and L8 = L3−L5. Confirm tee types and stiffness at 35 and 40. All six EXP end factors in the original export are unity. |
| D | 96 | 185 | KPa | L21 = L20−L19 and L40 = L2−L17. Record cone angle, eccentricity and orientation at 20280–20290. Compare the default, selective and inferred reducer runs separately. |
| E | 287 | 378 | KPa | L2 includes D1. L10 = L2−L8. Check the 2.2 m imposed lift and unloading at bilinear stops. Exclude this large-rotation comparison from acceptance. |
| F | 244 | 265 | KPa | L2 omits D1. L9 = L2−L8. Preserve that distinction and report restraint histories. |

B is optional because its recorded export lacks EXP. Input element counts and imported edge counts differ when an element is split. E and F lack hydraulic boundary information, so keep those comparisons stress-only.

## Run the numerical comparison

```sh
cargo test --release --locked -p piping-stress --lib caesar_xml_benchmarks -- --ignored --nocapture
CAESAR_XML_TEE_ENDS=1 CAESAR_XML_MATCH=BM3 cargo test --release --locked -p piping-stress --lib caesar_xml_benchmarks -- --ignored --nocapture
CAESAR_XML_MATCH=BM4 CAESAR_XML_REDUCER_ELEMENTS='[[20280,20290]]' cargo test --release --locked -p piping-stress --lib caesar_xml_benchmarks -- --ignored --nocapture
```

Replace BM3 and BM4 with the matching directory or job substrings shown by `list`. Check that the intended model and cases actually contributed data. Follow the [additional sensitivity runs](CAESAR_COMPARISON.md#reproduction) for branch types, reducers, bilinear behavior and range definitions. Save the per-case log and the settings beside the metadata report. Flag unmatched restraints, unsupported combinations, changes of axes or units and missing stress views. A successful harness exit alone does not establish agreement.
