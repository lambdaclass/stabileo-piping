# HX-201 installation and thermal cycling

This experimental study follows the synthetic [industrial station](INDUSTRIAL_STATION.md) from its installed state through two heating and cooling cycles. Slip and contact carry over from one step to the next. All results remain on hold.

## Reproduce

Build the web WASM module first. From the repository root:

```sh
node experimental/station-structure/thermal-path.mjs
node experimental/station-structure/thermal-path.mjs --json --steps 16 --cycles 2 > thermal-path.json
node --test experimental/station-structure/thermal-path.test.mjs
```

`--steps` takes an even number of steps per leg from 4 to 32 (default 8). `--cycles` takes 2 to 4 (default 2). The default run took about 10 s on a development laptop and uses up to three threads. `thermalPath({ stepsPerLeg, cycles })` returns the same record as `--json`.

## Results

Factor 0 is the installed line with its contents. Factor 1 is the full thermal strain from 21 °C to 150 °C. Forces act on the support, with Z up.

| Quantity (kN) | 8 steps | 16 steps | 32 steps |
| --- | ---: | ---: | ---: |
| N31, first cold return minus installed | 3.964 | 3.961 | 3.963 |
| N17, first cold return minus installed | 3.655 | 3.653 | 3.655 |
| N31, half cooling minus half heating | 3.649 | 3.622 | 3.605 |
| N28, first hot state minus independent OPE | 0.386 | 0.430 | 0.456 |
| Largest change over the second cycle | 0.380 | 0.392 | 0.395 |

Each value is the norm of the force vector difference at one support.

**Friction memory.** The line does not return to its installed state. At 32 steps N31 starts with 8.849 kN downward and returns cold with 10.797 kN downward plus 3.225 kN along X. HX-201 inlet N17 goes from (−0.003, −0.303, 5.624) to (−3.075, 0.244, 7.527) kN. The largest residual movement of the line is 5.8 mm. With all friction set to zero the same path returns to its start.

**Further cycles.** Two cycles are not enough to settle. A run with 8 steps and 4 cycles gives cold-state changes of 3.964, 0.380, 0.185 and 0.091 kN from one cycle to the next.

**Lift and reseat.** N10 is open at every step, including installation. N30 lifts between factors 0.719 and 0.750 and reseats between 0.688 and 0.656 in both cycles. N48 lifts only at the end of the first heating, between 0.969 and 1, and reseats in the next step. It stays seated in the second cycle.

**Independent endpoints.** Installation matches the separate sustained solve to 10⁻⁷ kN. The first hot state differs from the separate operating solve because friction depends on how the load arrived. Neither one is a bound on the other. The operating solve has no cold return state at all.

## Method and checks

1. The engine command `reviewLoadPath` solves each step from the previous contact state. It returns contact status, opening and normal motion, but no reactions at rests or anchors.
2. Sensors are added to a copy of the network. Each anchor becomes a six-axis rigid stop that cannot yield, so the engine reports its reaction. Each rest gets a coincident linked node with 10⁻⁶ kN/m springs, which reports its horizontal travel.
3. Normal force is contact stiffness times penetration. A separate cold pressure cycle, with a temporary load that closes every seat, reports both force and motion and gives the stiffness. Friction follows from the travel with the engine's Coulomb rule and its reported stick or slide status.
4. The study stops if any check fails. Limits are absolute.

| Check | Limit | Worst result at 32 steps |
| --- | ---: | ---: |
| Total force against the independent operating sheet, every step | 10⁻⁴ kN | 4.1 × 10⁻⁶ kN |
| Total moment about the plant origin, every step | 10⁻³ kN·m | 3.7 × 10⁻⁵ kN·m |
| Friction beyond the Coulomb limit | 10⁻⁶ kN | 0 |
| Normal force change caused by the sensors | 10⁻³ kN | 2.6 × 10⁻⁶ kN |
| Contact or slip states changed by the sensors | 0 | 0 |

The balance is a real test of the rebuilt forces, because anchor reactions come directly from the engine and rest forces do not. It tests the 27 forces together and cannot validate the assumed friction coefficient of 0.3 or the contact stiffness.

Every run repeats the path with half the steps. From 16 to 32 steps the first cold return changes by at most 0.018 kN and the first hot state by 0.027 kN. The largest difference at any step is 0.251 kN, and from 8 to 16 steps it is 0.413 kN. Intermediate states near a contact change are therefore less certain than the end states.

## Result record

Schema `hx201-thermal-path/1`:

| Field | Content |
| --- | --- |
| `status`, `synthetic`, `limitations`, `warnings` | Always `hold` and `true`, followed by study limits and engine warnings |
| `condition`, `path`, `convention` | Operating condition, step counts, signs and units |
| `supports[]` | `node`, `type`, `mu`, `positionM` for the 27 supports |
| `steps[]` | `index`, `cycle`, `leg` (`installation`, `heating`, `cooling`), `factor`, `maxShiftM`, `residual` (six closure components) and `supports` |
| `steps[].supports[]` | `node`, `state` (`anchor`, `open`, `stick`, `slide`) and `actionKn`. Rests add `frictionKn`, `openingM` and `travelM`. The N12 guide adds `guideYKn` |
| `events[]` | `lift` or `reseat` with the factors on either side |
| `memory` | `firstReturn`, `halfHeating` (sorted by support), `lastCycleKn`, `residualShiftM` |
| `comparison` | Differences from the independent SUS and OPE solves |
| `refinement`, `checks` | Half-step comparison, limits, sensor effect and closure |

`actionKn` has six components, in kN and kN·m, at the support node.

## Not supported

- **Installation sequence.** Weight and contents arrive in one step from an unstressed line. Lifting, fit-up, welding, filling, hydrotest and temporary supports are not modelled.
- **Real start-up.** Thermal strain grows uniformly over the whole line. Time, gradients, stratification and separate heating of each branch are absent. The factor is a fraction of thermal strain, not of temperature.
- **Pressure and material changes.** Pressure is not ramped and its elongation is off. Elastic properties stay constant along the path.
- **Moving steel.** Seats are fixed. The [moving-support study](STATION_FEEDBACK.md) covers one operating state and is not coupled to this history.
- **Friction while open.** The friction reference follows an open pipe, so forces after reseating depend on the step size.
- **Uniqueness.** The engine warns that its search for other friction equilibria was cut short.
- **Verdicts.** The study does not check stress ranges, fatigue, nozzles, supports or steel. It gives no design, fabrication or construction approval.
