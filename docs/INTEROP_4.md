# Interop 4 · Review changes in pipe segmentation

In **Issues → Import review**, choose **Compare file…** and supply PCF, CII neutral or CAESAR II input XML. Confirm the file identity, import assumptions and coordinate frame as described in [Interop 3](INTEROP_3.md#compare-a-supplied-return). If the origins differ, apply a translation using known reference nodes and check a second landmark. **PCF round trip** and **CII round trip** also run this review locally.

**Review spans** appears when a straight path between two paired nodes has different cuts. Blue rows show the candidate split, merge or changed cuts, ordered run and node IDs, and path lengths. Select a source ID to locate the original. Searching within **Possible spans** keeps each matching span and all its evidence together. **Show all changes** restores the original comparison. The paired counts and **Topology** rows stay unchanged.

Check each **No paired node** record. An intermediate restraint, load, imposed motion or joint can disappear, be added or move when segments change. The review shows which side contains the record. It cannot establish whether the receiver moved it elsewhere. Compare the listed differences on overlapping runs, including direction, DN, schedule, section, material and case conditions. Verify the actual equipment and design separately. Even a span with no listed differences requires review.

The synthetic Chromium check uses four runs on each side. Only E4 pairs directly. E1 and E2 appear merged over 3 m. The original intermediate node N20 carried a guide with 3 mm clearance and a −8 kN vertical force. Returned N20 is at a different position. E3 appears split into two runs with a DN change on the second. The original network remains unchanged.

## Evidence and limits

**Export all JSON** includes every candidate in `receivedFile.segments` or `roundTrip.segments`, regardless of the filter. Each entry contains `kind` (`split`, `merge` or `resegmented`), `source`, `returned` and `evidence`. Each path lists `nodeIds`, `edgeIds`, `reversedEdgeIds` relative to traversal, `stationsM` projected from the lower source endpoint ID along the source chord, total `lengthM` and maximum perpendicular `maxOffsetM` against both chord axes. Evidence rows use the same field names as the main comparison. Source-only or return-only rows refer to intermediate nodes. Rows with two run IDs compare the overlapping parts. No run is added to `edgePairs` by this process.

- The search stops at the first uniquely paired node. Intermediate nodes must have exactly two incident runs, a unique location and no opposite point within 0.01 mm. A paired tee can bound a span. An intermediate branch, declared tee or reducer midpoint blocks it.
- Both paths must be unique between the endpoints under these traversal rules. Only straight pipes qualify. Pumps, valves, rigid sections, bends and miters block the candidate.
- Both paths must advance more than 0.01 mm per run along the source chord. Every point must be within 0.01 mm of both chord axes. Path lengths may differ by at most 0.02 mm to allow small shifts at both endpoints. The comparison uses exact recorded attribute values.
- Results describe the imported networks. For example, the PCF importer can already combine adjacent bare straight pipes of equal DN. Information lost before comparison cannot be recovered. This check does not establish engineering equivalence or simulate a receiving application.

Run the checks from `web/` after building the application and WASM.

```sh
node --test tests/import-audit-segments.test.mjs
node --test --test-name-pattern='returned PCF keeps' tests/import-audit-ui.test.mjs
```
