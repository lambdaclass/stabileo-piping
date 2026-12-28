# Review a model in the workbench or share a snapshot

## Start on the web

Solve the network, open **Results → Comments** and select a node or run in the 3D view or the model explorer. Choose an operating condition, enter an optional reviewer name and write your observation. The first text you enter pins the item and camera. Clear the text to switch the draft to another selection. **Add comment** saves the note in this browser. **Show in 3D** returns to the item and the saved camera. The operating condition on a note is independent of the workbench load case.

Comments belong to the exact network revision. They survive a reload in this browser profile and reappear when the same model is reopened. They are separate from the model file, undo history and design results. Clearing site data removes them. Anyone using this browser profile can read them. **Delete** removes a local copy after confirmation.

Use **Export JSON** to send the notes to another reviewer. **Open JSON…** previews the file. **Save matching comments** copies matching notes into this browser, preserving existing ones and skipping duplicates. A conflicting ID stops the import. A version mismatch leaves notes visible for reference only. There is no server-side account, live synchronization or public link.

## Optional standalone viewer

**Export → Offline review .html** writes one HTML file from a solved model. A reviewer opens it in a browser without a network connection, a server or an installation. The file holds a frozen snapshot of the results and a bundled 3D viewer. It never recalculates and cannot edit the model.

## Check the file before review

The viewer checks the embedded data before it draws the model, decision or reactions. If **Offline review unavailable** appears or the file stops at **Checking offline review data**, request a new export from the solved project. A partial download can stop before the viewer itself loads.

New exports carry a SHA-256 checksum of the exact embedded JSON, including the recorded results. The separate network fingerprint still links comments to a revision. The viewer requires one data block and one matching checksum. This detects accidental edits and truncation of the data. It cannot establish authorship or detect someone replacing the viewer or rewriting both data and checksum.

Existing HTML files contain their original viewer. Export again to include this check. The snapshot format stays at version 1.

## Export

The button is enabled after a successful solve. The file contains:

- the project name, the title block fields that are filled in, the history label of the current state and the SHA-256 fingerprint of the solved network;
- node coordinates, node and run names, pipe DN, schedule and outside diameter, support types and declared bend radii;
- operating case IDs, names, temperatures and pressures;
- the design verdict of the whole network, solver convergence, certificate status, the maximum stress ratio of all cases and any certified upper bound, unverified SIF nodes, operating range coverage, violations, warnings and issues;
- per case operating and sustained support reactions in global axes, as reaction of the support on the pipe.

The standalone file restricts resource loading with a Content Security Policy and works without network access. The snapshot is embedded as inert JSON and every model string reaches the page as text.

Absent data stays absent. A case without per-case reactions, a support without a reaction or a non-finite component shows a dash or a notice, never zero. A case reported more than once is left out. Several cases never fall back to the governing reactions. A DN outside the ASME B36.10 table keeps no outside diameter. The run is drawn with the typical diameter and listed under **Drawn without OD**.

## Read the snapshot

- **Find** accepts `N12`, `E3`, a bare number or part of a node or run name. Exact IDs come first. Enter selects the first match.
- **Iso, Top, Front, Side and Fit** reset the camera. Drag to orbit, scroll to zoom and right-drag to pan.
- Selecting an item frames it with its connected runs. A support shows signed OPE and SUS forces and moments for the chosen case.
- **Isolate** keeps the selection, its runs and their end nodes. Other items fade and cannot be picked. **Show all** or Esc restores them.
- **Measure** takes two nodes from the model or from Find. It reports the straight distance and ΔX, ΔY and ΔZ in metres between node coordinates. This is not the length along the route and is not reduced by the outside diameter or the bend radius.
- Labels never overlap. A label that does not fit is hidden, and the item stays reachable through Find or the support list.
- Bends are drawn as sharp corners at their nodes. The legend counts them and the selection panel shows the declared radius. The snapshot does not record whether the analysis used the radius.
- Reactions belong to the chosen case. The verdict and the maximum stress ratio cover the whole network and all cases. The verdict is the workbench's, unchanged.

## Review the evidence

**Design verdict** shows the workbench result. Use the links under **Unverified SIFs** to locate flagged junctions. Selecting the junction or an adjoining run also shows the warning. Review the geometry and the stress intensification factors before sign-off.

With several cases, **Operating ranges** counts the verified pairs. Each pair needs one record in input order, explicit verification and a result for every run. Pressure changes, incomplete run data, duplicates and unverified pairs are listed. The viewer also counts missing pairs and unexpected records. For example, [the pressure and support contact model](examples/pressure-contact.json) has three pairs. Only HIGH to LIFT is verified. LOW to HIGH and LOW to LIFT require review even with a low numerical ratio.

**Numerical evidence** separates convergence from the hydraulic balance and structural certificate. The latter applies to a linear solve or the final contact state. A certified stress ratio bound requires a separate value and covers solver round-off only. The snapshot retains the full bound and the viewer rounds its percentage up for display. Engineering assumptions still need review.

The viewer distinguishes missing convergence from a failed solve. If stress convergence is missing or false, it withholds the stress ratio and reactions. The current viewer labels missing checks in older version 1 snapshots as unreported. Previously downloaded HTML files keep their original viewer.

## Comments

1. The reviewer selects a node or run, optionally enters a name and writes a comment. **Add comment** stores the item, the case, the camera and whether the view was isolated.
2. **Export comments** downloads `review-comments-<fingerprint>.json`. Comments live only in the open tab until exported. The browser warns before closing the tab with unexported comments.
3. The author opens that file:
   - in the same offline HTML with **Open comments…**. **Show** restores the item, the case, the isolation and the camera;
   - or in the workbench with **Export → Open comments…**. **Show in 3D** selects the item and applies the camera. Reviewer cases are operating conditions. The workbench load case selector is not changed.

A comment is located only when the file's fingerprint matches the open model and its item keeps the same ID, name and coordinates, or the same ID, name and end nodes for a run. Otherwise it is listed with the reason and attached to nothing. An edited, renumbered or different model therefore never receives a comment meant for another item. Malformed or oversized files are rejected whole.

The camera is stored as eye point and target in plant coordinates. Both viewers use the same 24° perspective field of view. A viewport with another aspect ratio shows more or less around the same centre.

## Privacy

The **Privacy** panel lists what the file contains. Anyone holding the file can read all of it. Share it only with people allowed to see the project. A comment file contains the comment text, the name entered, the item, the case and the camera.

## Limitations

- Bend arcs, fittings, insulation, equipment geometry, the rack and catalog parts are not drawn.
- Load cases such as L3 EXP and envelopes per support are not included. Only operating cases are listed.
- Measurement is between nodes only.
- Large models have not been timed.

## Verification

Run these tests from `web/` after `npm run build:wasm`, `npm run build` and `npx playwright install chromium`.

```sh
node --test tests/web-review.test.mjs
node --test tests/offline-snapshot.test.mjs
node --test tests/offline-review-browser.test.mjs
```

The unit tests cover missing and non-finite results, repeated cases, escaping of embedded JSON and the page shell, the SHA-256 fallback and comment location against revision and item changes. The browser tests export from the example, open the file with networking disabled and fail on any request. They cover read-only controls, find, isolation, measurement, label overlap, bend notices and the comment round trip in the offline file and the workbench, including a different revision and a moved node.
