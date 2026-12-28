# HX-201 moving supports

This experimental study solves one static operating state of the [industrial station](INDUSTRIAL_STATION.md). It asks how the pipe reactions change when the steel bends. The fixed-seat solution is the starting point. The coupled state uses the actual translations of the 20 steel seats in the model. All results remain on hold.

See [operating studies](STATION_OPERATING_STUDIES.md) for the workbench dialog and separate thermal, lateral and flexibility studies.

## Reproduce

Build the web WASM module first. From the repository root, run any of these commands. Each writes a standalone HTML report and a JSON record using the supplied output prefix. Progress goes to stderr.

```sh
node experimental/station-structure/feedback.mjs hx201-feedback
node experimental/station-structure/feedback.mjs hx201-fine --refined
node experimental/station-structure/feedback.mjs hx201-braced --braced
node --test experimental/station-structure/*.test.mjs
```

The [original steel study](STATION_STEEL_SCENARIO.md#proposed-seat-alternative) and the workbench load sheets still use their original pipe loads. This separate runner does not change the piping project, the support sheet, pump checks or their verdicts.

## What moved

The proposed frame has 130 members on 47 assumed fixed bases. The braced variant adds seven pin-ended struts. Both include steel self-weight and exclude deck, live, wind, seismic and other equipment loads. Temperatures and pressures remain those of OPE1. Neither trial combines these reactions with the platform load study.

| Quantity | Fixed pipe seats | Coupled proposed frame |
| --- | ---: | ---: |
| Downward pipe force on steel (kN) | 40.782 | 40.354 |
| Downward force at N31 (kN) | 2.557 | 2.124 |
| Downward force at N48 (kN) | 0 | 0.070 |
| Open vertical seats | N10, N30, N48 | N10, N30 |

At N31, applying the original reactions to the steel gives 4.399 mm of travel at the pipe centre. Recomputing the pipe and steel together brings it to 1.112 mm. The largest final seat movement is 3.817 mm at N51. The beam-axis movement is a different quantity. Each action is applied at the top of a 240 mm arm, and the translation there includes its rotation-induced displacement.

The external header and six equipment connections retain their original boundary conditions. They exchange load with the pipe as the steel moves. For example, the inlet to HX-201 (N17) takes an additional 0.459 kN downward. The seven external actions appear separately in the report and never enter the steel solve. They are support reactions, with no nozzle capacity verdict.

## Calculation and checks

1. Check the two source hashes, the assembled frame hash, seat locations and the steel assumptions. Establish the reference with all seat motions zero. Require agreement with all 27 raw operating actions to 10⁻⁹ kN or kN·m.
2. The [pipe calculation](../experimental/station-structure/moving-pipe.mjs) imposes all 60 seat translation components simultaneously. It runs the nonlinear support sheet and takes only the raw OPE total. It rebuilds each bearing force from its normal and tangential components and separates the two lateral faces of the N12 guide. Positive global Z points up. Reported actions act on the support.
3. The [independent checks](../experimental/station-structure/feedback-check.mjs) compare force and moment totals at the original pipe nodes, using the same small-displacement convention as the pipe solver. Limits are 10⁻⁵ kN and 10⁻⁴ kN·m. Check for tension, open bearings under load, unintended moments and friction above the assumed limit.
4. The steel solve applies the 20 new reactions at the arm tops with self-weight once. It requires a stable, converged P-Δ solution. The residual is the calculated seat displacement minus the displacement imposed on the pipe. [The iteration](../experimental/station-structure/feedback-iteration.mjs) damps coordinates that reverse direction, then uses a multisecant update. Trial iterations are numerical steps, not a loading history.
5. When the maximum translation residual reaches 10⁻¹¹ m, impose the full calculated movement again and repeat both solves. Across the replay require force changes ≤10⁻⁶ kN, moment changes ≤10⁻⁶ kN·m and movement changes ≤10⁻⁹ m. Failure to meet all three within 80 iterations stops the study. The final actions drive a fresh structural check including mesh refinement, independent equilibrium, stability and the partial member, seat and base screens.
6. The optional refined run repeats the entire iteration with eight divisions per frame member instead of four. For the proposed geometry the largest change at a seat was below 5 × 10⁻⁸ kN and 3 × 10⁻¹⁰ m per component. Both meshes and the braced alternative found N10 and N30 open.

The JSON keeps the motion imposed on the pipe, the returned steel motion, contact forces, gaps, initial and final reactions, external actions, replay residuals, warnings, solver version and source identifiers. The replay tests compatibility for this computed state. It does not establish uniqueness. The solver can truncate its search for other friction equilibria. The two undeclared tee connections and the held frictionless sustained case also require review.

## Limits

The model uses the steel and support assumptions of the synthetic station. Pipe-support translations are relative to the original geometry. No seat slope, local shoe rotation, bolt slip or foundation flexibility is imposed. The operating solve does not establish the installed state on deflected steel, an expansion range, cyclic friction history or contact under lateral loads. A new coupled case is required for those conditions. No project design, fabrication or construction approval is provided.
