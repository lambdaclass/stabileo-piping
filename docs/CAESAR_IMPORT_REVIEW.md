# CAESAR II XML import review: intersections

The XML input export nests `SIF` records in the elements. The importer reads their node and type, and maps types 1–6 to a branch type and 11–13 to a joint SIF. This review covers what those records leave open. It uses input exports only; no assumption is taken from CAESAR II output.

## What changed

| Input | Before | Now |
| --- | --- | --- |
| `BRANCHNODE` on a typed record | Reported in `ciiNotRead` as an entered SIF. On joint types 11–13 the B31J joint SIF was also discarded. | Treated as a node number. The type is applied as usual. |
| `BRANCHNODE` that is not an element node | No specific message | `ciiXmlBranchNode` lists the node pair. |
| Three or more elements meeting with no typed `SIF` record | No import warning; the stress analysis reported undeclared tees | `ciiXmlIntersectionUntyped` lists the nodes. |
| `SIF` record with a node but no type or values, elsewhere | Silent | `ciiXmlSifEmpty` lists the nodes. |

Entered factors and fitting dimensions (`SIF_IN`, `PAD_THK`, `CROTCH` and the rest) are still not transferred and still appear in `ciiNotRead`.

## What to do with the warnings

- **`ciiXmlIntersectionUntyped`**: confirm the fitting and set its branch type. The import leaves the node undeclared. The stress analysis evaluates an undeclared 90° tee as a fabricated tee and reports it, which can differ from the CAESAR II calculation.
- **`ciiXmlSifEmpty`**: check whether a type or value was meant in the source input. No SIF is applied.
- **`ciiXmlBranchNode`**: check that the connected branch is the intended one. The importer takes the branch from the connected elements.

## Limitations

- The meaning of a `BRANCHNODE` that matches no element node has not been checked against CAESAR II documentation. The value is reported and not used.
- The intersection check counts elements by source node number. It does not detect branches joined through a connecting node (`CNODE`) or by coincident coordinates.
- The three new warnings apply to the XML input export, not to the neutral file (`.cii`).

The synthetic cases are in [caesar_xml_intersections.rs](../crates/piping-interop/tests/caesar_xml_intersections.rs).

## Reopen unresolved fittings

The workbench checks each pending branch factor against the project nodes before removing obsolete drawing records. A missing node, malformed map or unknown fitting type stops the import and leaves the current project and autosave intact. Check the node and branch declaration in the original model. A valid unresolved fitting remains visible for review after a solve, save and reload. Static preview rejects a linked result that lacks the corresponding warning in its stress data.

A browser regression adds a pending fitting to the public braced rack. N999 is absent. Previously its declaration disappeared on opening the structural draft and a reload could show a pass. The control at N2 retains the declaration and stays incomplete. This test exercises project handling. It supplies no factor for the fitting. A project already saved after the declaration was discarded needs to be recovered from its original source.

Run `node --test tests/pending-branch*.test.mjs` in the built web project.

## Numeric input and comparison checks

When an import fails, look for the record name, line and attribute in the error message. Check the number and units at the source and export again. The import leaves the open project in place. A rejected comparison clears the old result and its download.

The reader validates numeric fields before applying carry-forward rules. This covers element geometry and wall data, nine temperature and pressure slots, material properties used by the model, unit factors, restraints, load and displacement vectors, bends, fittings, weights, hangers and allowable stress inputs. Omitted optional attributes and the existing blank marker `-1.010100` retain their record-specific meaning. An explicit zero remains zero. Scientific notation is accepted. An empty string, comma-formatted number, nonfinite value or overflow stops the import and the comparison. Fractional node or vector identifiers and repeated active vector numbers in one record are rejected too.

Both XML readers reject repeated attributes, even if the first value was valid. In a paired comparison each required component group must occur once in its parent. For example, two `FROM` groups under one `FORCES` element are ambiguous. This check allows multiple restraint rows at one node, multiple elements per report and cases without a particular report. The separate permissive output reader remains available for partial diagnostic fixtures.

### Conflicting reports and missing rows

**Compare XML** checks both files before offering a result. This applies to stress and load comparisons, fitting trials and geometry replay.

- Select one `PIPINGMODEL` per file. If a count is present, it must be a nonnegative integer matching the number of direct records. The reader checks `NUM_NODES`, `NUM_RESTRAINTS`, `NUM_ELEMENTS` for both stress and global force tables, and `NUM_HANGERS`. It counts restraint records individually, including multiple rows at the same node. A report can be absent or empty. The comparison accepts one hanger table without a load case.
- An export can include repeated sets of results. An identical copy of a case report is counted once and flagged. Parsed attributes can appear in any order. The reader compares their decoded values exactly and keeps child order. A changed component, unit, code, row or metadata value blocks the comparison. Different numeric spellings can therefore require a new export. A missing count cannot establish that every row was printed.
- A report with a consistent count can still have an ambiguous element. Affected end actions remain unmatched. Independent stress rows remain available.
- For geometry, the browser takes the checked motions and restraint loads from the same reader. It checks the existing metric convention of mm, degrees and N against the conversion factors before using metres, radians and kN. Only aggregates reach the geometry download. The separate experimental scripts can still read their own XML fixtures directly.
- On error, check the indicated table in the source, regenerate the export and select it again. Confirm the job and revision before retrying. The [browser test](../web/tests/commercial-conflicts.test.mjs) replaces a file under the same name and verifies that the restored downloads carry the corrected file fingerprint.

The [input regression](../web/tests/commercial-input-numbers.test.mjs) shortens the public demonstration runs to isolate pressure. With zero pressure the computed maximum ratio is 24.36%. With `PRESSURE1="30000"` the input converts to 30 MPa, the maximum ratio is 113.66% and all seven walls fail the thickness check. The earlier reader accepted `30,000` as a blank value and returned the zero-pressure result. The [output regression](../web/tests/commercial-output-numbers.test.mjs) checks nonzero end force, translation, sustained stress and restraint force. Inserting a duplicate zero first or last now blocks the comparison.

These checks address representation and ambiguity. A syntactically valid number may still be physically wrong. Confirm units, boundary conditions and case definitions with the model owner. The historical pairs remain diagnostic examples.

### Offline motion and restraint comparisons

The standalone metric reader used by the offline studies also checks displacement and restraint report copies and declared counts. It counts an identical report once and keeps separate restraint rows at the same node within that report. A conflicting copy stops the comparison. An empty self-closing report cannot take rows from the following case. Comments and CDATA contribute no results.

On a synthetic reaction of 1 kN, repeating the report previously doubled the vertical total. The load comparison regression (historical study) now retains 1 kN and rejects a conflicting sign or wrong count. On six historical pairs the standalone and checked WASM readers agreed on 8,366 motion and restraint records across 34 cases. This checks the readers against each other. Both use the same source exports.

The offline reader accepts legacy metric fragments without moment groups or conversion factors. It does not evaluate the moments or validate the stress, hanger and global force tables. Use **Compare XML** for the full paired review.

## Recheck imported bend stations on CII export

In **Deliverables → CAESAR II (.cii)**, read any *Imported bend* warning before using the file. It identifies the chord group and the reason a neutral BEND could not be reconstructed. Straight chords preserve the physical points in these cases, but the receiver loses the original bend radius, flanged ends, flexibility factor and station angles. Reconcile the model and recheck stress results before relying on the exchange.

- Tangent contractions retain physical nodes needed by supports, loads, movements, branches, both sides of a node link and explicit near stations. A far tangent with multiple continuations gets a separate connecting element.
- The oriented arc, station positions, order and stored angles are checked against the physical geometry. A supported point is never silently projected onto the arc when it lies outside the existing reconstruction tolerance.
- An intermediate branch or more than three required intermediate stations keeps that group as straight chords. An unrelated adjacent elbow can still be reconstructed. Review individual warnings for ungrouped chords.

Run `cargo test -p piping-api --test cii_round_trip -- --skip local_real_corpus_round_trip` with synthetic and built-in examples. The tests inspect the actual neutral records before reimport, including a pair of elbows sharing a straight run. With the matching WASM and web build, run `cd web && node --test tests/imported-bend-editor.test.mjs` for the two downloads. One file has a 45° station. The other declares 30° at that same physical point. Both retain the two supports, only the consistent case reconstructs the bend.

These checks exercise Stabileo's writer and reader. Separate licensed CAESAR II tests are needed to confirm interpretation and results in the receiving application. They do not recover original external numbers already mapped to aliases on first import.

### Review the two pipes meeting a reconstructed bend

A project changed outside the worksheet may retain a circular arc with a
kink where an adjacent pipe meets it. In the CII preview, a **not tangent**
warning names the pipe and physical station. Review the route in the source
model before using the file. The exporter still writes the BEND and the
direction change. The separate **not reconstructed** warning above means
the group could not be written as a BEND.

The diagnostic examines an end with one other pipe, using the existing
parallel-direction test for contracting tangents. It requires a positive
dot product and a cross-product norm at most 0.001 times the product of the
two lengths. For the synthetic example with 1.7 m straights, a transverse
offset of 1.8 mm triggers the warning and 1.6 mm remains inside that
criterion. Reversal triggers it even with a zero cross product. A branch,
an absorbed tangent or an adjacent arc does not identify a unique straight
approach for this check. Silence cannot certify tangency. The
[point editors](NODE_SUPPORT_WORKSHEET.md#keep-the-direction-of-a-bend-approach)
preserve the original direction even for smaller edits.

The browser test imports a synthetic 15 mm outlet offset and downloads
the neutral file. Local reimport checks the offset, the BEND and the
supported station at 45°. Reception by CAESAR II remains a separate test.
