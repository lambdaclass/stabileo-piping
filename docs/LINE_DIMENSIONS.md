# Dimensions on line sheets

`lineDrawing()` adds dimension lines to every line and spool isometric. They are for planning review only. **They are not cut lengths and the sheets are not released for fabrication.**

Open [Twin pumps and exchanger](INDUSTRIAL_STATION.md) and choose **Deliverables → Line sheets → HW-103**. The first sheet shows the 24000 mm header with its three 8000 mm parts between the splits at N61 and N62. Each spool sheet shows its own legs.

## What is dimensioned

- **Straight legs.** Consecutive runs in one straight line, from one change of direction to the next.
- **Parts of a leg.** The distances between manual splits and branches inside a leg. The overall leg goes outside them.

Every figure is the distance between two model nodes at the pipe centreline, in millimetres with at most two decimals, as in the run table. It comes from the coordinates and never from the projection. Bend tangents, fitting takeouts, gaskets and weld gaps are not deducted. See [spool length review](SPOOL_LENGTHS.md) for deductions.

The individual run callouts and the weld callouts are unchanged in content. Their positions can move, and the pipe can be drawn down to 66% of its former size, to make room.

`PART` after a figure means that the straight leg continues on another sheet. The figure covers only the portion on this sheet.

## Placement

Extension lines follow a projected model axis. The nearest clear offset wins. A dimension is drawn only if:

- its text is clear of pipe, node symbols, callouts, leaders and other dimensions
- its lines do not touch pipe, symbols, callouts or other dimension text
- all of it is inside the drawing area.

Dimension and extension lines may cross callout leaders. Extension lines may cross each other. Short spans have arrows from outside and the figure beside them.

## Omitted dimensions

The title block gives the number of dimensions not drawn and names as many as fit. The run table and callouts still list every run. A dimension is omitted if:

- there is no clear position for it
- the leg is seen end-on or is too short on the sheet
- the recorded run lengths are missing or disagree with the coordinates.

Recorded bend chords are not straight pipe. They keep their callout and have no dimension line, and the title block says so.

In the reverse view of HW-103, sheet 1 omits N49–N50 (1500 mm) because the pipe overlaps there. The normal view and the SP-01 sheets show it.

## Limits

- Only branches inside the drawn line or spool divide a leg. A branch that belongs to another line does not.
- Runs count as one leg if their directions differ by less than 0.00001 rad. Slightly misaligned imported runs get separate dimensions.
- If two runs overlap in the same direction from a node, the leg stops there.
- There are no dimensions to equipment faces, supports, structure or grid lines. Supports do not divide a leg.
- Text width is estimated for Arial bold at 14 px. A much wider substitute font can exceed the space reserved.
- The layout has not been checked against a drafting standard.

## Reproduction

Run from the web directory with the WASM engine built.

```sh
npm run typecheck
node --test tests/line-dimensions.test.mjs tests/line-drawing.test.mjs tests/line-weld.test.mjs
```

The tests read the finished SVG and check collisions by sampling points, independently of the placement routine. They cover both views of every sheet in the two example projects and 24 dense generated routes.
