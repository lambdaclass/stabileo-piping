# Attach a model view to a calculation report

1. Open the two-pump hot water example or another solved project. Switch the
   drawing to **Model**. Choose a camera and a finish. **Paper** gives a white
   background. Check the visible supports, insulation, hidden runs and cuts.
2. Open **Views**, type a name and select **Save view**. To use a saved
   camera, select the name and choose **Open**. Select **Attach view to
   Print / PDF** while the drawing matches that camera.
3. Repeat for other views. Open **Deliverables** and inspect the thumbnails
   above the report. Use **Remove** to leave out a view. To replace an image
   under the same name, remove it, open its saved camera and attach it again.
4. Select **Print / PDF** and save from the browser print dialog. Check the
   print preview in A4 landscape. The default report includes all tables and cases,
   followed by one sheet per view in attachment order. The browser shortcut
   for printing the screen does not assemble this report.

The first page and the view sheets share the model name, units, UTC time and,
when entered in **Title block**, project, document number and revision.
A view identifies the projection, style, cuts and visibility choices. Check
any selection highlights and clearance rings. The image is for orientation
only. Do not scale it or use it to establish code compliance.

## When a view needs another capture

The image is a static capture from the current solution. Finish edits, camera
motion and measurement first. Turn off split views, animation, deformation,
flow arrows and nozzle arrows. Result colours cannot be attached.

A new solve, an edit (including undo), or a change of project, units, title
block or catalog clears the attachments. A changed visible structural reference
also invalidates the set at print time. After a change, attach views again
or choose **Tables only**. Printing waits for every requested view to be
available. Remove any failed image and retry. Deleting a saved view also
removes its attachment.

Only the named cameras reuse the existing local view storage. Images stay in
memory for this session and do not travel with a saved project. They are
excluded from the separate report window and the HTML, Markdown and CSV
exports.

## Reuse a print template

1. In **Deliverables**, choose **Print setup**. To print only the sustained
   stresses, start with **Summary only**, select **Element stresses**, then
   keep **SUS** as the only case type. Check the count before you apply.
2. Pick any global tables separately. Their conditions do not follow the
   detail filter. To add client, date and sign-off entries, select the
   title-block option. The fields come from the current project. Their
   contents do not verify signatures or approval.
3. Enter a template name, choose **Save as**, then **Apply**. Use **Apply**
   alone for a temporary selection. **Print / PDF** uses the active options.
   CSV exports keep their original scope.
4. Each new project starts with the complete report. Reopen **Print setup**
   and select a saved template. The current cases are matched by type.
   Case numbers can change between projects. If there are no matches, the
   printout explains the omission and retains the global tables.
5. Choose **Restore all tables** and **Apply** to return to the default.
   To edit a saved template, select it first, then use **Update**. **Delete**
   removes the saved options. Saving and deletion take effect locally even
   if you subsequently cancel the dialog.

The browser stores names and selections only. Avoid project details in the
name on shared computers. If local storage is blocked, temporary selections
still work. A concurrent edit in another window requires reopening setup.

The report always includes the design verdict, all cases in the stress
summary, available warnings, pressure changes when present and attached
views. A filtered report lists omissions and carries forward failed or
unverified stress cases, nozzle review notes and applied spring stroke
warnings from omitted detail. A spring can exceed its limit independently of
the design verdict. Excluding support sheets skips their calculation and
their load and transfer warnings. Print the complete report to review these.

## Check the support loads before issue

**Print / PDF** and the complete CSV prepare the support sheets even when you
have never opened the support report. Check the sheet for each operating
condition and the envelope across multiple conditions. A model with no
declared conditions uses one ambient sheet. An unverified occasional case is
omitted and listed in the sheet warnings.

For an export starting without sheets on a model with at least 200 elements,
**Stop export** interrupts preparation and cancels the entire output. Retry
to start again. A change of project or calculation during preparation
discards that request. Wait for a structural destination change to finish
before exporting. Other individual tables can still be downloaded separately.

A static preview cannot compute new loads. If the sheet or envelope is
unavailable, look for its reason in the corresponding table in the PDF and
CSV. A missing table of values cannot establish zero load or authorize
transfer. Resolve the cause and repeat the export.

## Reproduce the browser checks

With the release WASM installed in `web/src/wasm`, run from `web`:

```sh
npm run build
node --test tests/report-views.test.mjs tests/report-loads.test.mjs tests/print-template.test.mjs
```

Set `MODEL_REPORT_PDF` to an output filename for the public two-pump example
and `MODEL_REPORT_SHOTS` to a directory for a screenshot. Chromium checks the
extra page count against the tables-only PDF, unchanged tables and model,
distinct captured images, delayed image creation and decoding, failed
encoding, revision changes and recovery after undo.
