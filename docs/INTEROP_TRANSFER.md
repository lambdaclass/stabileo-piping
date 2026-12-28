# PCF and CAESAR II transfer

Use the original project JSON and the original source file for review. An internal round trip checks the Stabileo writer and reader together. A destination application may discard private attributes, reformat text, assign defaults or apply different load combinations. Confirm the imported records in that application before analysis.

## Declare a bend on one incoming pipe

**Bend R** applies at the **to** node. When E1 and E2 both end at N2,
enter the radius on just one of them. Check the miter count, section,
flanged ends and flexibility factor on that same pipe. Equal radii can
still describe different fittings. The editor points to the existing
pipe if a second radius would claim the same bend.

Earlier structural calculations could select the lower pipe ID and omit
the other declaration. The PCF writer could select a different radius
when the order of the two pipes changed. With two positive radii on the
same node, the structural compiler and the PCF and CII writers now stop
and name both pipes. The workbench rejects the ambiguous saved model
even when its historical results are linked. Check the source drawing,
correct the input and solve again before using the results. Previously
issued files and disconnected viewers do not update automatically.

After rebuilding WASM and the web app, run
`node --test tests/bend-owner.test.mjs` from `web/` for the synthetic
three-node corner and the pump-trip example. The test checks both edge
orders and alternative declarations on each pipe. In the earlier build
(`423e980`), E1 at 0.2525 m and E2 at 5 m gave a maximum stress ratio
of 0.06183747 in either order. The distance from the PCF elbow centre
to each endpoint changed from 252.5 to 1,350 mm when E2 came first.
The new check rejects both orders before writing a file.

## Check the number of flanged ends

The section field `bendFlangedEnds` and the stress option
`flangedBendEnds` accept 0, 1 or 2. Key the option by pipe ID, for
example `{"flangedBendEnds":{"1":1}}` for one end on E1. A positive
section count must agree with the option. On a generated bend a section
zero also represents an omitted field, so an explicit option can override
it or the detected count. On an imported arc the section governs, including
zero. The compiler checks that every override and every positive section
count belongs to a bend it actually modelled.

The public `rotation-bend` regression removes the unrelated terminal
radius and sets the N3 moment about Z to 12 kN·m. One flanged end on E1
gives a peak ratio of 0.911765 and two give 0.748735. In this example
the design screen clears only the second. The previous engine also
reported the latter result for three ends. Correct the input against
the drawing before recalculating. The web preview rejects the invalid
count even with an intact historical calculation record.

Run `cargo test -p piping-stress --test flanged_bends` and
`cargo test -p piping-wasm --test flanged_bend_ends`. After rebuilding
WASM and the app, run `node --test tests/bend-end-counts.test.mjs` in
`web/`. The PCF and CII tests check rejection of a bad section count
before writing. They establish no external program's interpretation.

### One physical arc per CII bend

A CII BEND can be stored as several physical chords. Check all its
`bendArc` sections together. One end count applies to the whole fitting,
including when that count is zero. A chord cannot also define a new
positive corner radius. A zero corner radius supplies no extra fitting.
The CII writer rejects negative radii.

In the public cantilever test, the 300 mm elbow becomes E3 through E10
on import. Changing only E10 from one end to two used to export straight
chords with a section warning. Giving E10 an additional 225 mm corner
radius could silently drop that radius. These conflicts now block export,
structural calculation and project preview. Review the source drawing
before correcting any of the records. Standalone chords without CII
group information still need a separate check for a straight export.

Run `cargo test -p piping-interop --test cii_bend_declarations` and the
web test `tests/cii-bend-declarations.test.mjs` after rebuilding WASM.
These tests reimport the actual neutral text with the local reader.

## Check PCF elbow tangents before release

The reader recovers an elbow radius from its centre and endpoints. The
writer now uses the requested tangents and checks the pipe left between
both end fittings. This includes a tee or reducer at the opposite end.
The remaining length and the signed distance along the pipe after PCF
coordinate formatting must both reach the existing 3 mm minimum. This is
an exchange constraint. It does not establish fabrication clearance.

For two 90° bends of radius 252.5 mm on E16 of the modified public pump
example, the two tangents require 505 mm. A 520 mm run leaves 15 mm and
both radii survive reopening. A 400 mm run falls short by 105 mm. Export
stops and identifies the run, its endpoints and both trims. A radius at
a terminal node, as at N3 in [rotation-bend.json](examples/rotation-bend.json),
also stops export because a second tangent cannot be located. Keep the
project JSON and review the routing with the source drawing.

In build `bef9467` the writer limited each tangent to 45% of the shorter
leg. This produced two 180 mm radii on the 400 mm run. After reopening
and repeating the synthetic pump trip, the original ignored-bend warning
disappeared and 17 of 17 peak stress checks passed. Restoring only the two
original radii restored the warning and withheld all 17. The 520 mm case
had also changed, to 234 mm. Recheck earlier files against the source.

After building WASM and the application, run
`node --test tests/pcf-tangent.test.mjs` in `web/`. It compares 73
corner positions and radii in 12 public networks at the written precision
of 0.0001 mm. The previous writer shortened 24 of those radii in eight
networks. The test also reopens the browser download, repeats the pump
trip and checks that an export failure leaves the solved project intact.
This covers local geometry exchange. Loads, case results, CII bend
stations and acceptance by third-party software require separate checks.

## Read the isometric overlay

Under **Deliverables → Isometric**, select **Model** for the schematic
drawing or **B31.3 stress ratio** and **Run** for a new calculation using
the engine's default stress options. The drawing names the source above
the legend. The HTML report includes a model drawing. Dimensions,
elevations, support symbols and the title block remain available when
colors are withheld. Do not measure the drawing to recover an elbow radius.

* **Model only** means no stress colors were applied. If you requested a
  calculation, review the warning in the panel. A failed or unconverged
  solve, ignored bend radius, initial-stiffness screening of a bilinear
  restraint, incomplete range or missing ratio data withholds the overlay.
* **Unverified branch SIF** flags a pending stress intensification check.
  Adjacent ratios at or below 1 are omitted. Ratios above 1 remain visible.
  Grey can mean a withheld result. Review the named nodes in the model.
* **Calculated ratios** are a diagnostic overlay. Check load cases, support
  assumptions, the solver certificate and the full design verdict separately.
* **Supplied ratios** are external annotations. The API accepts edge or
  node values without adding an automatic calculation. It withholds all
  supplied colors for unknown IDs or invalid values. The label does not
  verify the calculation or the identity of the source model.

For a public example, load [rotation-bend.json](examples/rotation-bend.json)
and request stress colors. The tip N3 appears in the warning and the SVG
states **MODEL ONLY · IGNORED BEND RADII**. Run
`node --test tests/isometric-scope.test.mjs` from `web/` after rebuilding
WASM and the application. The tests also offset N3 by 0.35 m in X in the
pump example at 200 °C. E2 loses its favorable color while E3 and E5
retain their overloads. These checks do not qualify fabrication drawings.

## What crosses the file boundary

| Input | Native representation | Stabileo round trip |
| --- | --- | --- |
| Pump in PCF | Two ordered endpoints, `MISC-COMPONENT`, `SKEY PUMP` | Private component attribute carries the hydraulic definition and optional reference frame. |
| Pump in CII | RIGID with shell weight, unless the recorded section governs. A section without rigid mass produces a pipe. | Private title text can restore the hydraulic pump. Stress data retain the native section and weight. |
| Nodal forces and moments in CII | F1–F9 contain permanent plus operating components, in N and N·m in writer output. | Private title text can restore the split at nodes with permanent loads. The native sums are checked first. |
| Double-acting bilinear stop in CII | RESTRANT 36–41 with K1, K2 and Fy | Preserved on a unique flexible axis with positive K1, K2 and Fy. Review `ciiBilinear` for solver assumptions. |
| Double-acting snubber in CII | RESTRANT 10–12. Oblique axes use XSNB with direction cosines. | Preserves the normalized axis and stiffness, including conversion from Y-up coordinates. Axis sign has no effect for double-acting snubbers. |
| Expansion joint in CII | Five EXPJT fields in source units | Available to raw readers. The network omits the joint mechanics and cannot re-export them. |
| Distributed load in CII | Nine UNIFORM vectors with individual G flags | Available to raw readers. The network omits the distributed loads and cannot re-export them. |
| Expansion joint in PCF | Two distinct endpoints of an explicit EXPANSION-JOINT, EXPANSION-BELLOWS or BELLOWS record | Straight pipe approximation with no added loss. Missing, coincident or ambiguous endpoints cause the component to be skipped. |

PCF exports one set of line conditions and simplified supports. Keep nodal loads, imposed movements, load combinations, one-way and bilinear properties, snubbers, support clearances and node links in the project. Neither writer transfers obstacle boxes. Check hydraulic boundaries, material, fitting declarations and nozzle reference data separately.

## Private data and how to recognize loss

**Review readable tags, curves, positions and load data before sharing files.** Extensions are optional information for Stabileo. They do not define hydraulic pumps or sustained load combinations in CAESAR II.

- PCF writes `COMPONENT-ATTRIBUTE1 STABILEO-PUMP-V1` for pumps without a declared frame. V2 adds the declared centre in plant metres and/or shaft vector. The first point is suction. The reader checks the ordered endpoints, bores, version, curve and any geometry before restoring a pump, including parallel pumps. `pcfPumpExtension` confirms recovery. `pcfPumpUnavailable` means the symbol alone could not establish a pump. Other applications can shorten or drop the attribute.
- The CII v14 writer uses the first of 60 title rows for the job name. It leaves the last row blank for the interface. Only the writer's otherwise empty rows 2–59 can contain a marker and 57 × 75 ASCII characters of JSON. The markers are `STABILEO-PUMPS-V1` and `STABILEO-LOADS-V1`. If the combined data exceed capacity, the writer omits the load split first. It omits all remaining pump definitions if those still exceed capacity. Read the export warnings. There is no truncation to a partial definition.
- The reader checks the writer layout, canonical payload and a checksum of the payload and the native body from CONTROL onward. LF and CRLF are equivalent. This detects accidental edits. It cannot establish file origin or protect against deliberate changes. Pump definitions require a unique unsplit source element with the original directed node numbers. Load components must add up to each native operating vector, including exact cancellation to zero.
- `ciiPumpExtension` and `ciiLoadSplitExtension` identify recovered data. A stale or unsupported marker can generate `ciiPumpUnavailable` or `ciiLoadSplitUnavailable`. If the markers disappear entirely, the reader has only the native records. Unknown RIGID elements use open valve placeholders with K = 0.5 and `ciiRigidHydraulics`. A plain pipe remains a pipe. F vectors become operating loads. Check all three cases even when the number of nodes and edges matches.
- `import_cii` processes the original text. `import_cii_raw` accepts native records only, including those from the XML input adapter. Neither adapter infers a pump from RIGID weight or guesses a permanent load from repeated F vectors.

## Structural review

The writer maps up to nine index-matched T/P/D/F slots. Define the destination operating and sustained cases explicitly, including hanger preset and friction multipliers. Recheck the sustained load when permanent and operating components cancel. A zero combined vector carries no information about the cancelled terms.

Bilinear K2 uses the stiffness unit for the corresponding translation or rotation. Fy uses force or moment. The writer warns and omits the second slope and threshold on ambiguous, rigid, prescribed or one-way axes and when K2 or Fy is missing or nonpositive. A zero K2 has a special meaning in CAESAR II. Stabileo normally uses the initial stiffness. Confirm any nonlinear review and snubber activation separately. Directional snubbers, snubber gaps and friction, and restraints between moving nodes require additional review.

Inspect `parse_cii_raw(text).expansion_joints` for axial, transverse, bending and torsional stiffness and effective bellows diameter. Use `uniform_blocks` for the nine XYZ vectors in each six-row block. A true `in_g` indicates acceleration in g, false indicates force per length. These records retain the file axes and units. An invalid record occupies its original slot as `None`, keeping subsequent one-based auxiliary pointers aligned. Check `ciiExpansionJointFields`, `ciiUniformFields`, `ciiRecordCount` and `ciiAuxPointer`.

Treat `ciiExpansionJointLoss`, `pcfExpansionJointLoss` and `ciiUniformLoadLoss` as reasons to check the source before using results. The warnings identify the affected lines and CII endpoint pairs. A retained pipe span cannot model bellows flexibility or pressure thrust. The importer does not invent equivalent nodal loads. These omissions happen at first import, before the [round-trip review](INTEROP_3.md).

## Reproduce

Run from the workspace root. Set `CII_REAL_DIR` to a private corpus directory only when testing local files.

```sh
cargo test --locked -p piping-interop
cargo clippy --locked -p piping-interop --all-targets -- -D warnings
cargo test --locked --release -p piping-api --test cii_round_trip -- --nocapture
```

The synthetic fixtures include parallel pumps with tabulated curves, missing and altered data, title overflow, cancellation between permanent and operating loads, translational and rotational bilinear stops, an oblique snubber, malformed auxiliary records and mixed UNIFORM flags. The optional corpus check compares network and solver results between two internal imports. It does not run CAESAR II or prove that a first import retained every input field.

## Review a file received from another application

Open **Issues → Import review → Compare file…** on the solved project. Choose the CII neutral file and inspect the original element pair and auxiliary record number. The source panel displays joint stiffness and effective diameter, or distributed vectors with their G flags. **Export all JSON** includes the original arrays, unit labels and element assignments under `receivedFile.sourceRecords` when present. Indices start at one, zero means unassigned and a null record reserves an invalid slot. Values retain the source axes, IDs and units even if you align the imported geometry to a landmark. The panel reads the supplied file without applying its data to the open network. Keep that file with the report.

Inspect linked nodes, fixed degrees of freedom, snubbers and case loads separately from the topological count. When the receiver changes intermediate cuts, use [Review spans](INTEROP_4.md) to look for missing or relocated supports and loads. Unpaired points still require manual reconciliation.

## Local exchange evidence

On 20 December 2026 the private inputs produced these observations. Do not distribute source files, logs or derived geometry without permission.

- Of 22 neutral files, 17 reproduced the network and solve outputs across the internal transfer. Four encountered the same conditioning limit on both sides and one had the same invalid section. Only the first 17 yielded a numerical comparison.
- Six XML inputs contained 948 runs. Internal PCF transfer paired 854 and CII paired 930. One independently supplied XML and neutral pair matched all 57 runs in each direction after origin alignment. [Field differences](INTEROP_3.md#coordinate-origins) remain even on that pair.
- Of 86 PCF files, 75 completed the internal exchange. Nine lacked required endpoints, one had empty endpoints and one had no elbow centres and an endpoint distance of 1 m for a declared 38 mm bend radius. A single component `NOMINAL-BORE` can supply the diameter for two coordinate-only ends on a PIPE, VALVE, ELBOW or BEND. The reader flags this with `pcfComponentBore`. With inch bore units it also accepts `NPS4`, `4"` or `4 IN`, and with millimetre units it accepts `100 MM`. A missing or invalid bend centre on this path, or an invalid, conflicting or repeated component diameter, stops the import. Correct the source file before retrying so the imported network retains the connection and its intended diameter. The 75 cases had 2,270 initial and 1,927 returned runs with 1,714 direct pairs. These counts include segmentation changes.

### Independent PCF reader

Build the WASM package, then run the following from the repository root with a local copy of [PCF-viewer's parser at 7a08690](https://github.com/Ivan-Firefly/PCF-viewer/blob/7a08690038e6a6cbf32c2d75efc685ad3ff30eb7/src/parser/PcfParser.js).

```sh
node experimental/interop/pcf-reader.mjs /path/to/PCF-viewer/src/parser/PcfParser.js
```

The unmodified reader recognized the two ordered endpoints, coordinates and bores of 14 pipes, six elbows, one tee and one valve in the public two-pump example. The writer places the two miscellaneous pump records first so that this reader cannot append their endpoints to a preceding pipe. The reader skips the pumps. The check covers the two main endpoints of the tee. It does not validate its branch or any hydraulic definition. Commercial receiver validation remains open.

### Prepare a receiver test

Use Node 24 or later and a new output directory. From the repository root with the WASM built, run

```sh
node experimental/interop/receiver-sample.mjs /tmp/piping-receiver-example
cd web
node --test ../experimental/interop/receiver-sample.test.mjs
```

The generator uses only the public pump example. Keep `project.json`, the two exchange files, both internal comparison reports and the checksums together. The browser regression loads the project and reads both exported files through **Compare file…**. It checks hashes, paired runs and every field difference independently of row order. The example has 70 PCF and 85 CII comparison rows before opening a third-party tool.

Import each file separately into the destination application and record the application version, options, coordinate frame, units and warnings. Check whether the receiver identifies both pumps and retains their direction, reference geometry, curves and restraints. Save the returned files under new names and repeat **Compare file…**. A private attribute can survive as opaque text even if the receiver never modeled the equipment. Preserve the receiving application's own component and load reports alongside the comparisons.
