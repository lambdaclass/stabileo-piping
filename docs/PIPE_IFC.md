# Pipe axes for IFC4 coordination

Open **Deliverables → Line sheets → Drawing**, select the line or spool and
choose **IFC4 axes**. Enter a stable project key, then **Review axes**.
Check the run IDs under each system, unassigned runs, omitted runs and the
draft and import notices before **Save IFC4**. An entirely omitted selection
has no file. Editing the key or changing the drawing scope clears the review.
A project change requires reopening the sheets.

The key stays in this dialog and is used to derive identifiers. Use the same
key while run IDs continue to name the same objects. Assign a new key after
renumbering or reusing IDs for different objects. Line numbers are exact,
case-sensitive system names. A missing line assignment leaves the pipe outside
any system. A spool contains only the selected members of its line. Open
overlapping exports separately to avoid duplicate objects.

## Contents and limits

- Each exported pipe is an IfcPipeSegment with an Axis representation.
  Its local placement starts at the from node. The polyline goes to the to node
  in plant metres, Z up. DN, schedule, service when present, node IDs and bend
  vertex notices are in the segment descriptions.
- A radius at the end of a straight run leaves the adjoining axes extended
  to their common vertex. There are no tangent deductions, swept bends,
  solids, connection ports or fabrication lengths. Some viewers hide axes.
- Pumps, valves, inline components, rigid links, imported bend chords,
  mitres, reducer halves and runs bearing a strainer are omitted and listed
  in the file header. A visible gap can be intentional.
- Project metadata records the scope, revision, unsaved draft status, import
  warning count and network digest. The digest identifies the saved inputs
  for comparison. It does not certify the export or the design.
- Pipe GlobalIds depend on the project key and run ID. System GlobalIds
  depend on the key and line number. Membership and containment IDs also
  depend on the exact exported member set. STEP record numbers are file-local.

## Independent check on the public example

From the repository root with the web dependencies and Chromium available,
use a temporary directory for the independent reader. The application and
its test suite have no dependency on this reader.

```sh
out=$(mktemp -d)
(cd web && npm run build && IFC_BROWSER_EXPORTS="$out" node --test --test-concurrency=1 tests/pipe-ifc-ui.test.mjs)
npm install --prefix "$out" --ignore-scripts web-ifc@0.0.78
node experimental/pipe-ifc/verify_axes.mjs "$out/node_modules/web-ifc/web-ifc-api-node.js" "$out"
```

Chromium opens `cooling-water-review.json`, exports CW-102 twice with
opposite drawing views, breaks the line at N13 and downloads both spools
and the whole model. The independent reader recovers 18 axes on two systems
with pump E18 omitted, 11 discharge axes and a 6 + 5 split. It checks both
endpoints against the public node coordinates, including vertical runs, and
checks identifiers, relationship membership and notices. Twenty mutations
exercise the checks, including a 1 mm shift. This covers one reader and one
public model. IFC import, receiver-specific display, geometry round trips
and validation against an operator's BIM model remain open.
