# Workbench 11 · Maintenance access

Select a pump or valve in a solved network and open **Properties → Reserve access…**. The preview uses the current plant axes, including for equipment installed on a diagonal. Choose the removal direction, the distance from the midpoint of the ports to the first face, the travel and the two transverse spans. All four dimensions are in millimetres. **Iso**, **Top** and **Front** change the camera without changing the draft.

When the catalog has volumes attached to this equipment edge, **Start at catalog face** rounds their farthest extent in the chosen direction up to the next whole millimetre. The projected extent includes all declared parts. Check the completeness of the catalog and use the manufacturer's drawing for removal dimensions. The detailed pump and valve drawings in the viewport may be schematic. The initial field values are examples.

## Withdraw a catalog part

Load the built-in two-pump network and use the [illustrative visual catalog](examples/pump-removal.catalog.json). Choose **E4 → Reserve access… → Motor · Catalog**. The yellow outline locates the installed envelope. The dashed outline shows its translated position. The filled box reserves the additional space beyond the leading face, leaving the installed footprint untouched.

For each plant direction, the preview transforms the part's local offset and rotation, projects its bounds onto the two transverse axes and adds **Extra per side** on both sides. Cylinders include a chord allowance. Set 1,400 mm travel and 50 mm per side. Compare all directions. Toward −Y the requested travel is clear in the checked geometry. Toward +Y the coupling blocks travel within the first 50 mm. This check includes other declared parts on the same equipment. It cannot establish whether a component can be detached, rotated or lifted out of the installed assembly. Verify the installed footprint, vendor dimensions, required side access and lifting gear separately.

**Reserve space** saves one fixed obstacle. The additional volume persists in project JSON even without the catalog. A PCF or neutral transfer omits it.

## Compare removal directions

In manual mode, choose **Compare all six directions** to check the requested travel along each signed plant axis with the same start offset and span values. The width goes on the first remaining axis in XYZ order and height on the other. Check the axis labels after changing direction. A catalog face offset chosen for one direction stays fixed across the comparison. Recheck it on the new side.

Each bar covers the available travel up to the requested distance. For a blocked path the search shortens the box from its far end in whole millimetres, keeping the start face fixed. It reports the largest clear whole millimetre and the first obstruction at the next tested length. **<50** means the minimum 50 mm box already conflicts. **Full travel** only applies to the geometry included in this preview.

Selecting a row previews the full requested volume. It keeps the original dimensions and clears any prior approval of a conflict. Editing a dimension discards all six rows. A short clear interval does not establish that the equipment fits.

## Try the two-pump example

1. Select E4, open **Reserve access…**, choose −Y and set the start to 900 mm. With 1400 mm travel, 950 mm across X and 850 mm across Z, the nearest checked run is E3. The preview rounds the free gap down to 806 mm.
2. Change the direction to +X and the start to 300 mm. The box intersects E7. The preview lists conflicts and requires explicit confirmation to reserve this space. Editing the dimensions or direction clears that confirmation.
3. Cancel to leave the model alone, or return to the first setup and choose **Reserve space**. The network gets one named obstacle with a unique ID, starting at `ACCESS-E4-1`. A fresh solve follows. Use **Undo** to remove it. The [move check](MOVE_CLEARANCE.md) and [rerouting study](OPTIMIZER_3.md) use these boxes as obstacles.

## Scope

- An access reservation is fixed in plant coordinates. If the equipment moves or changes, review and edit its obstacle. No automatic association survives a move.
- The pipe check uses the nominal or recorded outside diameter, insulation, rounded pipe bends with a chord error allowance, and the workbench's 50 mm minimum separation. The gap is the minimum over checked pipes. A pipe inside the volume is shown as an overlap.
- Project obstacles include their individual margins. Visible structural profiles and catalog parts use conservative axis-aligned bounding boxes. A box intersection may require checking the exact shape. Contact at the selected equipment's own starting face is allowed.
- Missing equipment volumes, omitted profiles, axes without known section dimensions and special imported bends require separate review. A clear preview covers only the geometry checked. The operator must still check the actual removal trajectory, tools, personnel and lifting space.

With the web application built and Playwright Chromium available, run from `web/`

```sh
node --test tests/equipment-access.test.mjs tests/equipment-access-ui.test.mjs tests/move-clearance.test.mjs
```
