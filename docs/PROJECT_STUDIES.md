# Project studies

Open a model and choose **Analysis → Project studies** after the current model solves. Each tab runs a separate diagnostic on a copy of the open network. Select the operating condition by ID and check any import warnings before interpreting results. The results stay on hold. No study approves the design.

The [HX-201 station studies](STATION_OPERATING_STUDIES.md) use a specific example with separate controls and source checks. Project studies never substitute that station for the open model.

## Try a complete project

1. Open [P-101](examples/cooling-water-p101.json). In the project explorer expand **Structure → Open Stabileo…** and load [the matching steel geometry](examples/cooling-water-p101.frame.txt). Keep the steel visible and the placement at zero.
2. In **Thermal cycles** select one cycle and eight steps per leg. The peak travel from installation is about 0.839 mm. About 0.286 mm remains after return. These are maxima over the line and may occur at different points. The horizontal scale follows load steps, without physical time.
3. In **Moving seats** review the fourteen proposed fixed bases of seven illustrative portals. Use two cycles and 16 steps per leg. At step 48 the state at N17 changes from sliding to sticking when the solver halves the step size. The seat stays in contact. Run again with 32 steps per leg and inspect the comparison against 64. Agreement at sampled steps does not establish a unique friction history.
4. In **Anchor stiffness** try replacing N1 on a copy. Give a source for the rates or retain the synthetic label. Check where the forces move, including other anchors. The comparison uses separate operating and sustained totals.
5. Choose **Report HTML** to keep a printable offline summary or **Export JSON** for numerical results. Both carry the study options, warnings and model fingerprint. The JSON includes the original import warning records when available. Keep the source model alongside these reports. Changing inputs clears the result, and changing the network or steel blocks further downloads from the old dialog.

## Imported projects

[CW-204](examples/transfer-header.pcf) opens as geometry only. The file supplies one rest and no anchor. For a reproducible **synthetic trial**, locate N10 in the import boundary review, set its support to Anchor and let the workbench solve. In **Wind & inertia**, use 30 m/s and 0.10 g. The eight static cases solve with these assumptions. N20 sees about 1.021 kN peak force change. Keep the original import warnings with the result. This trial gives no evidence of an actual anchor at N10. The original installation and operating temperatures coincide, so a thermal history needs an explicit temperature change.

The browser test also exports P-101 to CII, opens that file in the workbench and runs a two-cycle history. This checks the local file round trip. No external CAESAR II result was used.

## Scope

- [Thermal cycles](PROJECT_THERMAL.md) use the fixed-seat load path. The engine reports face states and displacement maxima. The study does not infer missing reactions.
- **Moving seats** uses the coupled friction path on linear steel. The steel must be a geometry-only reference in plant coordinates. The [seat selection and steel assumptions](STATION_OPERATING_STUDIES.md#try-the-moving-supports-in-the-workbench) apply. Check matches within 250 mm, material, weight, shear stiffness and fixed node IDs. Only rests or guides over a clear beam interior can become moving seats. Separate supports use individual near-rigid, 1 m stubs with axial stiffness 3 × 10⁹ kN/m. Braces use frame members with bending releases at both ends and torsion released at one end. No second-order or strength check is included. Friction uses a different formulation from the fixed-seat thermal tab.
- [Wind and inertia](PROJECT_LATERAL.md) use separate static cases on fixed supports. Check the imported elevation datum. The wind model assumes ground at Z = 0. A withheld case has a reason and no invented reactions.
- **Anchor stiffness** uses one uncoupled isotropic spring set in plant axes. Translation uses kN/m and rotation uses kN·m/rad. The trial preserves the other supports, verifies both load resultants about the original plant origin, and recovers spring motion from raw pipe actions. There is no verification of the stated source, joint interaction or foundation capacity.
- [Seismic spectrum](PROJECT_DYNAMIC.md) uses an illustrative horizontal spectrum with linearized supports. Review modal mass, refinement, warnings and potential lift-off. The unsigned amplitudes cannot be transferred as simultaneous loads. Large lines can be slow. Use **Cancel** to terminate the worker.

All five calculations are independent. Changing the trial anchor or frame does not alter the spectrum, the wind model or the saved project.

## Reproduction

From the web directory with the WASM module and Chromium available, run

```sh
npm run build
node --test tests/project-*.test.mjs
```
