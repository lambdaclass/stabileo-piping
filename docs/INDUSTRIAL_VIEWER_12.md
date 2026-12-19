# Industrial Viewer 12.2 and Workbench 7.1

## Inspect one point in four projections

Select the grid button **Four linked views** next to the projection control. The isometric, plan (XY), front (XZ) and side (YZ) views share a world-space centre and an orthographic scale. Select a pipe or support in any pane to centre the same pick point in all four. The orange ring is a projected location, which may be behind an object in another view. It is a navigation aid, not a measured coordinate.

Drag to pan, use the wheel or ± to zoom and press **Fit all** to reset. **Save PNG** captures the four views with their axes, model name and pick label. Press Escape or **Close** to keep the previous main camera. The button in the corner of each pane opens that orientation in the main viewer using its usual framing and projection.

These are geometry views. Finish a playback, deformation comparison, move or measurement before opening them. The four panes share the current model layers, visibility and cuts. Screen labels, review badges, flow markers, loads and dimensions are outside this sheet. On narrow screens the panes stack vertically.

## Follow the results

- [Experimental bend opening](VIEWER_12_BENDS.md) compares the base pressure cycle with a second contact history using user-supplied opening rates. Inspect both histories on one cursor, jump to changes of state and export a separate comparison CSV.
- [Vertical support seats](VIEWER_12_SUPPORTS.md) compares installed SUS with OPE by node and condition. Select a seat in the report to locate it and inspect the opening.
- [Water hammer history](VIEWER_12_HISTORY.md) shows hydraulic head and the signed X, Y or Z displacement or translation norm of a selected probe alongside the simultaneous network maxima. The CSV keeps missing readings blank.
- [Revision results and quantities](REVISION_RESULTS.md) compares signed global components, changes of direction and bare pipe quantities with an accepted snapshot or saved project. **BOM quantities** compares fittings, valves, pumps, supports and insulation with a filtered CSV export.

Run the web tests after rebuilding WASM and the workbench.

```sh
cd web
npm run build:wasm
npm run build
node --test --test-concurrency=2 tests/four-views.test.mjs tests/revision-*.test.mjs tests/support-seats.test.mjs tests/surge-timeline*.test.mjs
```
