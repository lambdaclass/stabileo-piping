# Spool length review

Open the [P-101 project](examples/cooling-water-review.json) and choose **Deliverables → Line sheets → CW-102 → Lengths**. The screen shows millimetres. The CSV also identifies the route, material, pipe size, schedule and model revision.

1. Choose E8, from N8 to N9. Its centreline measures 900 mm. The bend at N9 uses 229 mm, leaving 671 mm between tangents.
2. Enter 10 mm at **From**, 5 mm at **To** and a demonstration source such as “Demo detail D-01”. Choose **Set deductions**. E8 now shows 656 mm. The direction follows the stored run endpoints even if the route traverses the run backwards.
3. Choose **Apply plan**. Open the same line again to export its saved [review package](LINE_TAKEOFF.md). Choose **Remove** on a run to clear its deductions or **Reset plan** to clear the whole line. Apply the edit to save it.

These example deductions are illustrative. Confirm all fitting faces, tee and reducer takeouts, flange allowances, gaps, welds and end preparation separately. **Do not use these dimensions as fabrication cut lengths.**

## Calculation and limits

The line schedule computes the distance between nodes and the bend tangent at each end using R × tan(θ/2), where θ is the change in direction. Each run keeps those values when the schedule is split, including at a line or spool boundary. The straight length is the distance between nodes less both tangents. Overlapping or unresolved tangents leave the straight length unknown.

The workbench accepts two finite, nonnegative deductions per straight run with a source. Enter zero explicitly when appropriate. The net uses the unrounded straight length less both deductions. The editor blocks a zero or negative net and rejects duplicate entries on project import.

Recorded bend arcs use chord lengths and show the bend radius in the notes. Their straight lengths and those of inline components are marked n/a. Hydraulic loss entries alone cannot establish an installed fitting. The centreline totals used for material planning remain unchanged.

## Reproduction

Run these commands from the web directory with the WASM engine built.

```sh
npm run build
node --test tests/spool-lengths.test.mjs tests/line-plan.test.mjs tests/detail-review-ui.test.mjs
```
