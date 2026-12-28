# Y and basket strainer layouts

Open [the straight cooling water line](examples/cooling-water-straight.json) in the live workbench. Solve the network, select E1 and choose **Add strainer** in Properties. The strainer sits at the midpoint of the pipe. To place it at another station, split the pipe before inserting the strainer.

1. Choose **Y** or **Basket**. Check the arrow against the intended direction and the current steady flow. The declared arrow stays fixed if the flow reverses.
2. Replace the illustrative dimensions with supplier dimensions in mm. Enter face-to-face length, outside diameters of body and cover, distance along the branch from the centre to the cover face, and required travel beyond that face. The body must clear the insulated pipe and the installed assembly must fit between bend tangencies or pipe ends.
3. Inspect **Iso**, **Profile** and **Cap**. Roll follows the right-hand rule around the declared flow. At zero roll a horizontal basket opens up and the Y leg points downstream and down at 45°. A vertical pipe uses plant +Y as its radial reference.
4. Check the highlighted extraction path and expand **Scope and exclusions**. A possible obstruction or a reversed arrow requires explicit acknowledgement to retain the layout for review. Changing dimensions clears that acknowledgement. Escape cancels the preview.
5. Select the body or cap to return to the pipe. Zoom to selection frames the component. Reopen Properties to edit or remove it. Undo, redo, project save and automatic recovery preserve the dimensions.

## Limits of the review

The access check sweeps the cover diameter along the declared travel. It considers obstacle boxes with their margins, straight and bent pipe spans with insulation, and other installed strainers. The round envelopes can flag close approaches at their ends. The check assumes no additional design clearance. Verify installed body clearance, tool and lifting space, support hardware, equipment shells, other fitting bodies, omitted geometry and external structures separately. Review access again after moving piping or obstacles.

The project stores one drawing per eligible pipe. Resizing or splitting the host, mirroring or rotating the group, and automatic proposals that lose the directed run identity require removing the strainer first. If later edits leave insufficient space, Issues identifies the hidden strainer and the declaration remains editable.

The drawing adds no hydraulic resistance, weight, stiffness or material quantity. Specify loss K separately using project data and account for weight and support loads independently. The workbench strips drawing fields from the calculation input. Supplier dimensions, actual access and plant performance require separate confirmation.

## Reproducible checks

From `web/`, run `npm run build` followed by `node --test --test-concurrency=1 tests/strainer*.test.mjs`. The browser cases use the public line, including a synthetic obstacle over the basket. They exercise cancellation, warning acknowledgement, roll, save and reopen, undo and redo, removal, diameter locks and picking the installed cover. Project tests compare solver inputs and calculated results before and after adding the drawing.
