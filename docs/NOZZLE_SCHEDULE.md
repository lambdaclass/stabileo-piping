# Nozzle load schedule

Open **Deliverables → Reports → Nozzle load schedule** on a solved line. Pump edges supply suction at the from node and discharge at the to node. To include a vessel, choose an anchor or flexible support, enter an equipment tag and press **Add vessel**. Click a node number to locate it in 3D. The × on a tag removes that assignment.

A boundary condition, node name or drawn vessel cannot identify a mechanical nozzle. Vessel assignments describe this report only. They clear on solving or loading a model. Separate shell studies, including any local flexibility options used there, do not change this schedule. Export the schedule before changing the model.

## Reading a row

- FX, FY, FZ and MX, MY, MZ are simultaneous pipe-on-equipment actions at the nozzle in global plant axes, Z up. SI uses kN and kN·m. English uses lb and ft·lb. The application converts display and CSV together.
- Pump vectors come from the automatic API 610 calculation before rotation into pump axes and selection of the worst check. The solver accounts for the pump element end force so that an anchored flange does not include the pump's own weight. The pump check panel uses different axes and units.
- Vessel vectors are the opposites of the support reactions at the assigned nodes. They include any external load applied directly to the node. The report does not move a moment to the vessel centre or perform a local shell check.
- OPE includes the reporting modulus and cold spring scaling of §319.5.1. SUS is the sustained state. Where contact changes, **held** uses the operating support state and **installed** uses the installed state. Both pumps and vessels show OPE and SUS for each basis. Held SUS preserves the operating contact configuration even if it would change under sustained loads alone. **Model** uses the specified friction. **μ = 0** identifies a separate frictionless repeat, when run.
- The schedule covers static OPE and SUS, without occasional, hydrotest, range or time-history rows. It does not combine component maxima from different conditions. A dash in a vector means the complete row is unavailable. This includes old results without the underlying vectors, missing or ambiguous cases and disabled automatic pump checks. Unconverged and initial-stiffness results are diagnostic only. No row grants equipment approval.

**CSV** saves the selected report. **CSV (all)** and **Print / PDF** include the same rows. Editing a model clears the previous tables and printable content. If the solve fails, exports remain disabled until a successful solve or restoration of a solved model. The network SHA-256 matches the serialized model used by offline review. It identifies the network only. The vessel assignments, solver options and reporting units are outside that hash.

## When a bend was omitted

Check **Review** for the node numbers. If the structural solve replaced
a declared bend with a straight corner, the loads belong to that
simplified model. The change in flexibility can affect equipment away
from the bend. Review the geometry and support location, then solve
again before using these loads.

- The schedule keeps simultaneous vectors. Equipment sheets, their CSV
  and the line package show any exceeded component alongside the warning.
  A comparison below the entered limits remains incomplete.
- Pump routing and seat feedback retain numerical utilization for review.
  Check the operating and frictionless cases separately. Purchaser
  requirements still apply. The vertical pump study requires a fresh
  solve with the bend resolved.
- **Relieve Pump Nozzles** leaves the network unchanged if the original
  solve omitted a bend and skips trial layouts with that problem. The
  workbench keeps an overload visible and withholds **Apply to Network**.
  When no bend was omitted the engineer can still apply a trial rest
  and undo it as one revision.

The browser test uses a shortened public pump-to-vessel line. With a
straight joint at N8 and no radius at N14, the trial adds a rest at
N8. Declaring a radius at the existing rest at N14 leaves the original
loads for review. The first pump exceeds Table 5 and reaches 94.2% on
the Annex F basis. Its row retains the purchaser approval requirement. A hot variant exercises overloads.
The native regression explicitly turns off nonlinear contact. Its
numerical ratios should not be compared with the workbench defaults.

## Regression checks

Run `cargo test --locked -p piping-stress --test api610_nozzle_loads`. A pump with a 3 m cantilever on its discharge has no suction demand. All six discharge components match the opposite signed anchor reactions of the isolated cantilever. A second model compares every condition and friction variant with its own solve.

The lift-off test checks all six vessel components in the four rows with automatic pump checks both enabled and disabled. In this model, the held sustained vertical load exceeds three times its installed value.

From `web/`, run `npm run build:wasm && npm run build && node --test tests/nozzle-schedule.test.mjs` with Playwright Chromium installed. The browser tests cover the four vessel rows and recovery from a failed edit.
