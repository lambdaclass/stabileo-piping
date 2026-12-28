# Edit equipment and nozzle rows together

Open **Model → Equipment → Register → Batch edit**. Finish the current row edit or repair unresolved entries first. The worksheet lists registered nozzles in their existing order, then unused pipe terminals. Each row stays attached to its terminal. The pipe sets the face, orientation and DN. The detail strip shows the selected face and any resolved shell centre in plant metres.

## Paste from a spreadsheet

Select the first destination cell. Paste a rectangle of tab-separated values without headings or terminal IDs. The columns in order are Tag, Nozzle, Type, Diameter, Length, Projection, Source, FX, FY, FZ, MX, MY, MZ, Axis, Station and Direction. Enter dimensions in mm, forces in kN and moments in kN·m. Use decimal points and omit unit suffixes. Use `exchanger`, `vessel` or `compressor` for Type. Leave unused terminal rows empty. New nozzles need the first six columns.

Only a [horizontal compressor](PLANT_EQUIPMENT.md#horizontal-compressors) requires the last three columns. Enter the horizontal axis in degrees, the signed station in mm (0 for an axial end) and one of `axial+`, `axial-`, `left`, `right`, `top` or `bottom`. Clear all three fields for other equipment. **Clear limits** keeps those geometry fields.

To try this on [P-101](examples/cooling-water-p101.json), start in the Tag cell at N1 and paste these two rows. Check that the second row is on N18.

```text
V-101	OUT	vessel	1400	1400	350
HX-201	IN	exchanger	900	3200	350
```

Limits are optional absolute values per component in global plant axes, Z up. Record their source and revision. A blank component has no limit. A zero is invalid. If changing the tag, nozzle, type or compressor layout, check any retained limits explicitly or use **Clear N… limits** for that row. Further edits reset the confirmation.

## Fix a shared shell

In [HX-201](examples/industrial-station.json), edit both nozzles together. At N17, start in Length and paste the following block.

```text
3100	450
3100	500
```

The second face misses by 50 mm. Follow the error in **Change preview** to N46 and set Projection to 450 mm. The original faces and shell centre are retained. The preview identifies each changed value. A shell has one type, length and diameter. Check projections separately for each nozzle.

- Tab moves across cells. Enter moves down. Shift reverses both. Use the arrow keys to move between rows or across unedited cells.
- Ctrl or Command + Z undoes a local edit. Add Shift to redo. The worksheet retains up to 40 prior drafts. A rejected paste cannot partially overwrite the sheet. Use **Keep prior draft** to dismiss the error after checking the destination.
- **Update register** stages the batch. Escape or Cancel before staging discards only the worksheet edits. Closing the register before **Apply** leaves the model unchanged.
- **Apply** commits the register in one revision. Use project Undo and Redo for the entire change. A project change during worksheet editing blocks staging. Reopen the register against the current project.
- Use the individual register form for reconnections or removal. Clearing a row in the worksheet does not delete a nozzle.

The [equipment register](PLANT_EQUIPMENT.md) is a layout and load review tool. Sharing a shell does not hydraulically or structurally connect its terminals. In the HX-201 test the unchanged pipe model gives identical hydraulic edge results and support reactions after the correction. The example limits are illustrative.

Run the browser checks from the built web directory.

```sh
node --test tests/equipment-sheet.test.mjs tests/equipment-sheet-ui.test.mjs
```
