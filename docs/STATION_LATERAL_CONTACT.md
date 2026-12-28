# HX-201 lateral loads with contact

This experimental study solves the operating pipe of the [industrial station](INDUSTRIAL_STATION.md) again under wind and equivalent horizontal inertia. Lift-off, friction and the N12 guide clearance are recalculated in every state. It replaces no result: the [steel study](STATION_STEEL_SCENARIO.md#lateral-actions-and-support-details) still withholds its bilateral pipe increments. The station is synthetic, all states remain on hold and no verdict is given.

## Reproduce

Build the web WASM module first. From the repository root:

```sh
node experimental/station-structure/lateral-contact.mjs
node experimental/station-structure/lateral-contact.mjs --json > lateral-contact.json
node --test experimental/station-structure/lateral-contact.test.mjs
```

A full run makes nine nonlinear solves: OPE and eight lateral states.

## Results

Wind is 30 m/s in exposure C. Inertia is 0.10 g on the pipe, contents, insulation and components. Both are the illustrative inputs of `hx201-seats.json`, unfactored. With fixed seats, OPE leaves N10, N30 and N48 open.

| State | Applied along the load (kN) | Open seats | Largest force change (kN) | N12 side stop on steel, Y (kN) | Largest difference from OPE plus bilateral increment (kN) |
| --- | ---: | --- | ---: | ---: | ---: |
| Wind +X | 2.769 | N10, N30 | 1.735 at N17 | 0 | 0.608 at N10 |
| Wind −X | 2.769 | N10, N30 | 1.698 at N17 | −0.123 | 0.608 at N10 |
| Wind +Y | 4.929 | N10, N30 | 0.802 at N1 | 0 | 0.735 at N46 |
| Wind −Y | 4.929 | N10, N30 | 0.719 at N1 | −0.597 | 0.896 at N46 |
| Inertia +X | 5.146 | N10, N30, N48 | 1.437 at N17 | −0.069 | 1.191 at N10 |
| Inertia −X | 5.146 | N10, N30 | 1.387 at N17 | −0.057 | 1.191 at N10 |
| Inertia +Y | 5.146 | N10, N30 | 0.927 at N1 | 0 | 0.709 at N12 |
| Inertia −Y | 5.146 | N10, N30, N48 | 0.895 at N1 | −0.596 | 0.543 at N46 |

Force changes and differences are vector magnitudes at one support. In OPE the side stop carries −0.055 kN. N48 bears again in six states. No seat closed in OPE lifts off. In the lateral states 17 or 18 of the 20 steel seats are at their friction limit, against 16 in OPE. Reversing the load does not reverse the change: the two inertia X changes differ by up to 1.092 kN at N53. A linear increment cannot represent both.

## Calculation

1. Free nodes are added on the straight pipe runs, at most 1 m apart by default. Bend corners are never loaded because the engine replaces a loaded bend with a sharp corner. The nodes nearest the tangent points carry the bend load instead. Without lateral load the added nodes change no OPE action by more than 4 × 10⁻⁸ kN or kN·m. The run stops above 10⁻⁵.
2. Each span load is replaced by forces and moments at its two nodes with the same resultant. Wind uses the ASCE 7-16 velocity pressure with the engine defaults (Kd 0.95, G 0.85, Cf 0.7), on the insulated diameter and across the pipe axis only. On bends this leaves small force components along the other axes.
3. The nodal loads enter the engine as operating loads of OPE1. Weight, temperature, pressure, lateral load and any seat motion act together in one contact solve. Only the raw OPE total is read. OPE and lateral reactions are never added.

## Checks

- The change in total force and moment of the 27 support actions must equal the resultant of the nodal loads actually sent, about the plant origin at undeformed positions. Limits are 10⁻⁵ kN and 10⁻⁴ kN·m. The largest residuals found were 9 × 10⁻⁸ kN and 5 × 10⁻⁷ kN·m.
- No seat may pull the pipe down, carry load while open, carry a moment or exceed μ = 0.3. The frictionless N12 side stop is separated first.
- The load totals agree with the engine's own distributed wind and inertia loads within 0.4 %. This study is slightly higher because the engine omits the lengths inside the N3 and N10 tees.
- With 0.5 m spacing no support force changed by more than 0.003 kN, and with 2 m by more than 0.015 kN. The open seats at 0.5 m were the same.

A state that does not settle or fails a check is listed in `unsolved` with its `reason`. No substitute reactions are given.

## Interface

```js
import { lateralContact, lateralContactStation } from "./lateral-contact.mjs";

const summary = await lateralContact(); // or { motion, spacingM, windSpeedMS, accelerationG }

const station = await lateralContactStation();
const base = station.reference(motion); // OPE with these seat positions
const state = station.solveLateral({ action: "Wind", direction: "+X" }, motion, base);
```

`motion` is `{ [pipe node]: [x, y, z] }` in metres, with all 20 steel seats, as in the [moving support study](STATION_FEEDBACK.md). Only translations are imposed. `state.actions` has the shape accepted by `feedbackStation().steel(actions)`. That default applies no lateral load to the steel. The [coupled study](STATION_OPERATING_STUDIES.md) supplies `feedbackStation({lateral: trial})` to include the distributed steel actions and iterates both models. `lateralContact()` returns JSON-safe data. `solveLateral` throws instead of returning an unsettled state.

Actions are pipe on support, global axes with Z up, in kN and kN·m at the pipe node. `nodalLoads` uses the added node numbers, whose positions are in `loadNodesM`.

## Limits

- Each state is one static solve from the seated condition. Applying OPE first and the lateral load afterwards could leave a different friction state. Load reversal, cyclic sliding and dynamic response are not covered.
- Equilibrium and admissible contact do not prove uniqueness. The engine reports that its search for other support equilibria was cut short in some of the sheet's cases. Those warnings and the two undeclared tee warnings are retained.
- Seats stay fixed unless motion is supplied. N1 and the six equipment connections are rigid, and their capacities are not checked.
- Inertia is horizontal, uniform and without amplification. No site hazard, vertical component, load combination, pipe stress or steel check is included. Nothing here is an approval for design, fabrication or construction.
