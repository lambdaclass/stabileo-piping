# Spool detail sheets

`spoolDetailSheets()` in `web/src/spool-detail.ts` lists one planned spool run by run, as one SVG per page. It accompanies the [spool isometric](LINE_DIMENSIONS.md) and does not replace it. **The sheets are for review only. They are not a cut list and are not released for fabrication.**

```ts
spoolDetailSheets(net, scope, info, allowances): string[]
```

- `scope` is the schedule of one spool from `planSpools()`.
- `info` is the `SheetInfo` used for the isometric. `spool` is required. `welds` can be the full line register. Only welds at nodes of the spool are listed.
- `allowances` are the end deductions of the line plan. Entries for other runs are ignored.

The function throws if the spool has no name or runs, a deduction for one of its runs is invalid, or the schedule no longer matches the network.

## Workbench

Choose **Deliverables → Line sheets → Drawing**, select a spool in **Scope** and click **Spool detail**. Use the sheet arrows to review the remaining pages. **Save SVG** downloads the current page. **Isometric** returns to the dimensioned view. Edit deductions under **Lengths**, enter welds under **Welds**, then **Apply plan** before exporting the full line package. The package includes every detail page for every spool.

In [HX-201](INDUSTRIAL_STATION.md), select HW-103 and SP-03. The example includes two weld records at nodes on this spool. End deductions are missing, so review lengths stay on hold.

## Contents

1. **Straight runs.** Run and tag, both nodes, size, material, centreline length, both bend tangents, straight length, both entered end deductions, their source and the net review length. From and To follow the stored run.
2. **Other items.** Recorded bend chords and any component in the scope. They have no straight or net length. This section is left out if there are none.
3. **Entered welds.** Detail, source and connected runs. Model nodes and spool splits never create a weld.
4. **Holds and missing data.** Every open item in one list. The count is at the top of each page.

A last section prints any header text that did not fit in full.

Lengths come from `spoolLengths()`, as in the Lengths tab and its CSV. See [spool length review](SPOOL_LENGTHS.md) for the calculation.

## Missing data and holds

A value that the model or plan does not supply reads `MISSING`. The net reads `HOLD` if:

- the end deductions and their source have not been entered, even if zero is intended
- the straight length is unknown
- the deductions leave zero or less.

A net shown in orange has a figure, but its run has another open item. Holds also cover schedule data gaps, missing size, material, tag or revision, miter segments, import warnings, an unsaved plan and nodes without an entered weld. A node without a weld may not be a joint, so the sheet asks for confirmation.

An empty hold list does not release the spool.

## Printing

Each page is 1240 × 800, like the line sheets. Print at A3 landscape. The smallest text is 12 px, about 11 pt at that size. Long text wraps inside its column. A row taller than a page continues on the next one with its run number repeated.

## Limits

- There is no drawing, support, elevation, equipment nozzle or total length on these sheets. Use the isometric and registers.
- Fitting, flange and gasket takeouts, weld gaps, shrinkage and end preparation are included only if the reviewer put them in an entered deduction. The sheet cannot tell which ones were.
- Text width is estimated for Arial. A much wider substitute font can exceed its column.
- Control characters and text direction controls are replaced with `�`.
- The layout has not been checked against a drafting or fabrication standard.

## Reproduction

Run from the web directory. The rendering test needs Playwright Chromium. The WASM engine is not needed.

```sh
npm run typecheck
node --test tests/spool-detail.test.mjs
```

The tests check the figures against hand-calculated runs, withheld nets, missing data, welds, escaping and paging. Chromium then renders the HW-103 spools and a set of long and hostile inputs, and every page is checked for invalid XML, clipped text and overlapping text.
