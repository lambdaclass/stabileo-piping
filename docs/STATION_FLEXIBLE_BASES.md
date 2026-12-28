# HX-201 assumed base flexibility

This experimental diagnostic asks how the operating (OPE) reactions of the synthetic [industrial station](INDUSTRIAL_STATION.md) redistribute if the pumps, the exchanger and the steel bases are not perfectly rigid. It extends the [moving-support study](STATION_FEEDBACK.md). **The default and the example test pairs are synthetic.** Use the [stiffness evidence workflow](STATION_STIFFNESS.md) to fit documented load tests. The table here uses the default springs. The result stays on hold, has no verdict and approves nothing.

## Reproduce

Build the web WASM module first. Each run solves four cases in parallel threads and takes about a minute.

```sh
node experimental/station-structure/flexible-bases.mjs
node experimental/station-structure/flexible-bases.mjs --json > flexible-bases.json
node experimental/station-structure/flexible-bases.mjs --factor 0.5
node --test experimental/station-structure/flexible-bases.test.mjs
```

`--factor` multiplies all springs together. Progress goes to stderr. From code, call `await flexibleBases({ stiffness, factor, cases, progress })`.

## Assumed springs

| Location | Nodes | Translation, each axis (kN/m) | Rotation, each axis (kN·m/rad) |
| --- | --- | ---: | ---: |
| Pumps | N4, N5, N6, N7 | 50,000 | 5,000 at N5 and N7 only |
| Exchanger | N17, N46 | 20,000 | 5,000 |
| Steel bases | 47 base nodes | 50,000 | 5,000 |

The springs are linear, uncoupled and act both ways. N4 and N6 remain one-way rests with friction 0.3, seated on their spring. N1 stays rigid.

## Results

Vertical actions of the pipe on each support, in kN. Negative is downward. The rigid case keeps the equipment and steel bases fixed, but the steel frame still bends. It reproduces the moving-support study.

| Support | Rigid | Flexible equipment | Flexible steel bases | Both |
| --- | ---: | ---: | ---: | ---: |
| N4, pump A suction | -1.138 | -0.639 | -1.150 | -0.644 |
| N5, pump A discharge | -2.692 | -3.136 | -2.709 | -3.159 |
| N6, pump B suction | -1.138 | -0.613 | -1.150 | -0.616 |
| N7, pump B discharge | -2.600 | -3.069 | -2.611 | -3.087 |
| N17, HX-201 IN | 0.921 | 0.685 | -0.733 | 0.178 |
| N46, HX-201 OUT | -1.097 | -0.997 | -1.070 | -0.980 |
| N1, header | -3.231 | -3.247 | -3.246 | -3.262 |
| 20 steel seats, total | -40.354 | -40.312 | -38.661 | -39.758 |

- Flexible pumps shift load from suction to discharge. The largest moment change is 0.824 kN·m at N7.
- Flexible steel bases alone reverse the vertical action at N17. The largest force change is 1.665 kN at N31.
- The effects do not add. With both, the change at N31 falls to 0.746 kN.
- N10 and N30 are open in every case. No steel base is in uplift.

With both sets of springs, multiplying all stiffnesses by 0.5 or 2 changes N17 to 0.046 or 0.337 kN. The change at N31 becomes 0.880 or 0.587 kN. A factor of 100,000 recovers the rigid actions within 0.001 kN and kN·m. These runs show sensitivity to invented inputs. They do not bound the real response.

## Method and checks

1. The runner rebuilds the steel input with fixed bases and requires the same seat motion as the moving-support study within 10⁻⁹ m. With rigid equipment, the zero-motion pipe must match the support sheet within 10⁻⁹ kN and kN·m.
2. The existing WASM solves the nonlinear pipe with springs at the four equipment anchors. The existing iteration updates the 20 seat translations and two pump-rest translations until pipe and steel agree, then repeats the solve.
3. Total pipe force and moment, bearing direction, opening and friction are checked on every iteration, as in the moving-support study.
4. Steel statics use the pipe actions, a separate weight calculation and base reactions. For spring bases, reactions are recomputed from displacement × stiffness. The limit is 10⁻⁶ kN and kN·m. Moments are checked on the linear solve and forces also on the P-Δ solve.
5. A separate stress command supplies the anchor displacements. Displacement × stiffness must equal the action within 10⁻⁵ kN and kN·m.
6. The final steel solve is repeated with twice the divisions per member. Seat motion must agree within 10⁻⁷ m.

The engine's linear equilibrium summary omits translational spring reactions and therefore reports an imbalance for spring bases. The runner replaces that one flag with check 4 and keeps the engine's residual, stability, diagnostic and P-Δ equilibrium checks.

## JSON schema

`schema` is `hx201-flexible-bases/1`. Units and sign conventions are in `units`.

| Field | Content |
| --- | --- |
| `status`, `verdict`, `synthetic` | Always `"hold"`, `null`, `true` |
| `caseId`, `conditionId`, `engine`, `frameSha256`, `sources` | Operating state and source identifiers |
| `stiffness` | Basis (`assumed`, `synthetic` or `measured`), multiplier, applied springs and model |
| `evidence`, `extrapolations` | Present when fitting load tests. Audit trail and every active spring component outside its group range |
| `limits` | Acceptance limits specific to this runner |
| `groupTotalsKn` | Force by case for pump, exchanger, header and steel |
| `cases[]` | `id`, flexibility flags, `convergence`, `checks`, `supports`, `openNodes`, `steelBases`, `upliftBases`, `b2Factor`, `warnings` |
| `cases[].supports[]` | `node`, `role`, `basis`, `actionKn` (six components), `movementM`, `rotationRad`, `openingM` |
| `cases[].steelBases[]` | `node`, `actionKn` (six components, ground on steel) |
| `comparison[]` | Change from rigid by support and group, largest changes, contacts opened or closed |
| `warnings`, `holds` | Model and solver warnings and unresolved assumptions. The CLI includes the full station assessment holds. The workbench lists its assumed structure and boundaries |

`rotationRad` is null where rotation is not calculated. `openingM` is null at anchors.

## Limits

- The built-in springs have no vendor, anchor, soil or foundation basis. Measured inputs still require independent authentication.
- The pipe model's stiffened pump element links suction to discharge, so their springs interact. Nothing links the two exchanger connections. A shared skid, exchanger shell and equipment body motion need a separate model.
- Steel base springs can pull. Uplift, anchor strength, base plates and soil contact are not modelled.
- Equipment weight and thermal growth, nozzle capacity, deck, live, wind and earthquake loads are excluded. No member, base, seat or buckling screen is run.
- One static operating state is solved. The solver cut short its search for other friction equilibria, and two tee connections remain undeclared. The result does not establish uniqueness, sliding history, sustained behaviour or an expansion range.
