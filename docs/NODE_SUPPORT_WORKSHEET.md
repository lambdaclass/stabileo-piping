# Edit nodes and supports in a worksheet

Open **Supports → Node & support worksheet** on a solved model. Every existing node appears in network order, including free points. The first column holds the permanent node ID. Filter by the original tag, support type or an exact ID such as **N12**. Changing the filter clears the selection and keeps all draft edits.

## Try it on the public pump example

Filter by **RACK** and select **N12 Support**. Copy these two tab-separated rows. The two tabs after `Rest` leave its gap blank.

```text
Guide	6.5	0.22
Rest		0.2
```

Check **Draft preview**. N12 remains a guide with a 6.5 mm gap and friction 0.22. N13 changes from a free point to a rest with friction 0.2. A negative friction in either row blocks both edits. Review the support location and resulting loads before using any revised layout.

## Paste, fill and review

- Select the first destination cell and paste a rectangle without headers or IDs. Pasting into a multi-cell selection requires an exact size match. Use decimal points without suffixes or grouping separators. Ragged, quoted and oversized blocks leave the draft unchanged.
- Move with Tab, Shift+Tab, Enter, Shift+Enter or the arrows. Shift+click or Shift+arrows extends the selection. **Fill range** copies its top row down. **Fill column down** copies a single cell through the last filtered node, including later pages. Each page holds up to 60 nodes.
- Use **Draft preview** to review every edited row, including changes to support parameters caused by a type change. Errors appear first. Click a preview row to reveal the node and jump to the first error or change.
- **Undo edit** reverses one paste, fill or cell editing session, up to 40 draft steps. **Cancel** or Escape discards the draft.
- **Apply & solve** checks the complete draft, including lengths of connected runs after all moves. The workbench solves a separate copy. A failed solve leaves the worksheet open with the error and preserves the original model. A successful solve creates one **History** entry. **Undo** and **Redo** act on the whole batch.

## Stop and retry

**Apply & solve** evaluates a copy in a separate worker. The window shows the elapsed time. **Stop calculation** or Escape terminates that attempt and returns to the draft with the filter and edit history intact. A rejected solve also leaves the original model unchanged. Correct the draft and try again. Once a solve succeeds, review the results and warnings. The entire batch is one workbench **Undo**.

## Fields and limits

Use the units in the headings regardless of the drawing display.

| Field | Input |
| --- | --- |
| Tag | Text on one line. An empty value clears the tag. |
| X, Y, Z | Absolute global coordinates in metres, Z positive upwards. |
| Support | Free, Anchor, Rest, Guide, Line stop or Spring. Use Free to remove an ordinary restraint. |
| Gap | Nonnegative clearance in mm for Guide and Line stop. |
| Friction μ | Nonnegative coefficient for Rest, Guide and Line stop. |
| Spring | Positive spring rate in kN/m. |

Leave inapplicable parameters blank. Changing only the support type keeps compatible parameters, clears those that no longer apply and supplies missing defaults. A new guide gap defaults to 3 mm, a line stop gap to 0 mm, friction to 0.3 and a spring rate to 100 kN/m. Explicit pasted values override defaults. An explicit blank in a required field needs correction.

The worksheet leaves hydraulics, applied loads, imposed movements, case data and other model fields unchanged. It locks type changes on flexible supports, preset springs, custom axial stops, combined guide stops, linked or directional restraints, snubbers and nodes with specified movements. Select a locked type to see why. A preset spring still allows a rate change while keeping its cold load. The Spring column does not edit axial stop stiffness.

## Editing one point

**Line → Points** and **Properties** edit the same node. Moving or renaming a selected point in the table updates its inspector immediately. Changing one field in the inspector leaves the other coordinates, load components, movements, snubbers and support parameters alone. A point with invalid geometry remains unsolved through a label change. Correct the coordinate or undo the edit before exporting results.

The individual editors preserve compatible values when changing a support. A spring rate in kN/m never becomes a friction coefficient. Preset springs keep their cold load, including when editing a rate below 1 kN/m. The support type locks above also apply to the individual editors, with the existing exception for a custom axial stop. Explicitly replacing that stop removes its dedicated rate. The worksheet continues to block this conversion.

Keep an explicit zero when you intend to remove an offset. A blank, malformed or underflowed run offset leaves the previous geometry intact. A merge or terminal deletion stops when it would discard a load, movement or another point reference. Removing an operating condition also clears its case data so a later condition with the same ID starts clean. Undo restores the original condition and case together.

To reproduce the regression check, open the public rack-restraints example. Select N3 in Points, change X from 15 to 35 m and then change its tag in Properties. The evaluation must still show the failing design with a maximum stress ratio of about 1.576 and an operating vertical reaction of about 8.542 kN. The position, ratio and all reactions must survive the rename. A separate check moves N3 to 12.5 m, coincident with N2. A tag change must leave the solve rejected and the reports unavailable.

## Translating a declared pump

If a pump has a declared centre, shaft or vertical installation, edit **both flange nodes by the same displacement** in the worksheet. The draft checks the whole network, including filtered rows. It shows the original and proposed centre on the suction row. The translation keeps the shaft direction and any eccentricity. The worksheet rejects an unequal shift and keeps the draft for correction. The individual point grid and inspector restore the original coordinate when only one face would move.

**Line → Runs** also moves the pump centre when changing an upstream length translates both faces. Changing only the downstream pipe leaves the centre in place. A change that would stretch the pump is rejected before any coordinates are written. Use **Move equipment** to plan new connections. These checks preserve the recorded geometry. They do not verify nozzle alignment or actual equipment clearances.

In the public cooling-water example, increasing E7 ΔX from 1.05 to 1.65 m moves the centre from X = 4.5 to 5.1 m. The same translation in the worksheet sets N19 to X = 4.65 m and N20 to X = 5.55 m. **Undo** restores both faces and the centre. See the [position tests](../web/tests/pump-position.test.mjs) and [Chromium regressions](../web/tests/pump-offset-ui.test.mjs).

## Verification

After building the web app, run from `web/`.

```sh
node --test tests/worksheet-solve.test.mjs tests/node-sheet.test.mjs tests/node-sheet-ui.test.mjs tests/node-editor-integrity.test.mjs tests/pipe-block.test.mjs tests/pipe-block-ui.test.mjs tests/pipe-sheet-ui.test.mjs
```

Set `NODE_SHEET_SHOTS` to a directory to capture the public example with valid and invalid drafts.
