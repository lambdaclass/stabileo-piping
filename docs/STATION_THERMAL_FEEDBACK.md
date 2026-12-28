# HX-201 thermal history on moving steel

This study follows the [synthetic twin-pump station](INDUSTRIAL_STATION.md) through installation and thermal cycles while its 20 proposed steel seats deflect. Pipe, steel and friction are in equilibrium at every step, and slip carries into the next one. It combines the [thermal history on fixed seats](STATION_THERMAL_PATH.md) with the [single operating state on moving seats](STATION_FEEDBACK.md). The result is always `status: "hold"` with `verdict: null`.

```sh
node experimental/station-structure/thermal-feedback.mjs
node experimental/station-structure/thermal-feedback.mjs --json --steps 16 --cycles 2
node --test experimental/station-structure/thermal-feedback.test.mjs
```

`--steps` is the number of steps in each direction (2 to 32, default 16). `--cycles` is 1 to 4, default 2. The default run took about 11 s on a laptop. The CLI runs tasks in Node worker threads. The [Moving cycles tab](STATION_OPERATING_STUDIES.md#station-studies-in-the-workbench) uses the same calculation in a browser worker.

## Method

The engine command `reviewRackCoupling` already solves [Coulomb loading and unloading on a flexible rack](STRUCTURAL_COUPLING.md#coulomb-loading-and-unloading). The study gives it the whole station: 27 supports, the proposed steel with its own weight, and 0.3 friction at every rest. One call returns the full history. Independent operating solves are never joined into a path.

The command needs three adaptations:

- Every pipe support needs a free frame node. N1 and the six equipment supports stand on separate near-rigid stubs (3 × 10⁹ kN/m axial).
- It accepts no truss members. The 13 braces become frame members with released end bending and torsion.
- The guide at N12 requires an elastic shear stiffness before sliding. All rough contacts use 10⁵ kN/m, which is an assumption.

## Results at 16 steps per leg

| Quantity | Value |
| --- | ---: |
| Largest seat movement, first hot state | 3.780 mm at N51 |
| Force change from installed to first cold return | 1.725 kN at N31 |
| Heating against cooling at half thermal strain | 2.113 kN at N28 |
| Change between the last two cold states | 0.269 kN |
| Moving against fixed seats, first hot state | 0.596 kN at N31 |

These are changes of the force vector. N10 is open at every step. N30 lifts between 0.6875 and 0.75 of the thermal strain and reseats on cooling between 0.6875 and 0.625, in both cycles. N48 lifts with fixed seats but stays loaded on moving steel. The second cycle does not repeat the first exactly, so two cycles do not establish a steady state.

## Checks

A failed check stops the study. Each step is rebuilt with solves that do not use the coupled result except for its contact forces. The pipe is held only by its anchors and loaded with those forces. The steel, with its original truss braces, takes the opposite forces.

The JSON lists all nine checks. The main ones are:

| Check | Largest value | Limit |
| --- | ---: | ---: |
| Pipe minus seat motion, every step | 4.2 × 10⁻⁹ m | 10⁻⁷ m |
| Shear rebuilt from the previous step | 2.8 × 10⁻¹¹ kN | 10⁻⁶ kN |
| Separate steel against coupled seats, cycle ends | 5.0 × 10⁻¹⁴ m | 10⁻⁹ m |
| Anchor force, cycle ends | 8.6 × 10⁻⁷ kN | 10⁻⁵ kN |
| Total support force, every step | 1.1 × 10⁻⁷ kN | 10⁻⁵ kN |
| Total support moment, every step | 3.7 × 10⁻⁷ kN·m | 10⁻⁴ kN·m |

Two comparisons use other solvers. With all seats fixed, the forces agree with the fixed-seat study within 0.02 kN at the first hot and first cold states. The installed horizontal forces differ by up to 0.24 kN because the two studies assume different shear stiffness. The separate operating-state iteration, which includes P-Delta, moves N51 by 3.817 mm.

## Sensitivity and limits

These differences are not error bounds.

- Doubling the steps changes a contact force by up to 0.018 kN. At 8 steps per leg it is 0.155 kN. Some stick and slide labels still change.
- A shear stiffness ten times lower changes the forces by up to 1.084 kN at N28, in the first step after cooling ends. At the ends of the cycles the change is 0.070 kN. Do not rely on the forces just after a reversal without a measured shoe stiffness.
- The coupled steel is linear. Under the same forces P-Delta changes a seat position by up to 0.023 mm. That change does not feed back.
- The pump connections are sensitive to equipment stiffness. In trials, softer stubs (10⁸ kN/m axial, 10⁶ kN·m/rad in bending) changed N7 by about 0.22 kN. See [equipment and base springs](STATION_FLEXIBLE_BASES.md).
- Thermal strain grows uniformly over the whole line. There is no time, thermal gradient, staged filling or line-by-line start-up. Pressure elongation is off.
- One path was followed. This does not prove that the friction solution is unique.

## JSON record

`thermalFeedback({ stepsPerLeg, cycles })` returns a promise of plain JSON data, schema `hx201-thermal-feedback/1`. Forces are actions of the pipe on the support in kN and kN·m. Motions are in metres. Axes are global with Z up.

| Field | Content |
| --- | --- |
| `summary` | Headline values with node and step |
| `supports[]` | `node`, `type`, `role`, `member`, `mu`, `positionM`, in the order used by every step |
| `steps[]` | `index`, `cycle`, `leg` (`installation`, `heating`, `cooling`), `factor`, `slidingWorkJ`, `maxSeatMotionM`, `openNodes`, `slidingNodes`, `residual`, `supports[]` |
| `steps[].supports[]` | `node`, `state` (`anchor`, `open`, `stick`, `slide`), `actionKn` (six components), `pipeMotionM`, `seatMotionM` (`null` off the steel). Except at anchors: `normalKn`, `frictionKn` (X, Y), `frictionLimitKn`, `openingM`, `relativeM`. N12 adds `guideYKn` |
| `events[]` | Lift and reseat with `node`, `step`, `cycle`, `leg`, `factorFrom`, `factorTo` |
| `memory` | `firstReturn[]`, `halfHeating[]` (`null` for odd steps), `lastCycleKn` (`null` for one cycle) |
| `seatEffect[]` | Fixed and moving seat forces at `installed`, `firstHot` and `firstCold`. Anchors are excluded |
| `checks[]` | `id`, `text`, `value`, `limit`, `unit`, `passed` |
| `sensitivity` | `stepHalving`, `shearStiffnessTenth`, `omittedPDelta` |
| `limitations[]`, `warnings[]` | Text to show with any result |

If only a comparison solve fails, `seatEffect` is `null` with `seatEffectWithheld`, or `shearStiffnessTenth` contains `withheld`. The main history is never replaced. `factor` is the fraction of the full thermal strain. It is not proportional to temperature, because the tabulated expansion is not linear.
