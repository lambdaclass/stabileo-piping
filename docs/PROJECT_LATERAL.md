# Lateral study of a project

`projectLateral` solves any supported piping network again under wind and equivalent horizontal inertia. Lift-off, friction and clearances are recalculated in every state. It generalizes the fixed-seat [HX-201 study](STATION_LATERAL_CONTACT.md) and uses no station-specific node, support count or friction value. Every result stays on hold with no verdict.

## Interface

```ts
import { projectLateral } from "./project-lateral.ts";

// Initialize the WASM module first. The call is synchronous.
const report = projectLateral(network, { conditionIndex: 0, windSpeedMS: 30, accelerationG: 0.1 });
```

The eight entries of `cases` are Wind and Inertia along +X, −X, +Y and −Y. Each has `id`, `action`, `direction`, `status: "hold"` and `solved`.

| Field of a solved case | Meaning |
| --- | --- |
| `appliedKn`, `appliedMomentKnm` | Signed resultant applied to the pipe, moment about the plant origin |
| `openNodes` | Supports whose vertical seat is open in this state |
| `lifted`, `reseated` | Seats that opened or closed compared with OPE |
| `largestChange` | `{ node, kn }`, largest support force change from OPE, as a vector magnitude |
| `supports` | `{ node, actionKn, changeKn }`: six signed actions of the pipe on each support, and their change from OPE |
| `equilibrium` | Largest force and moment residuals |

An unsolved case has only `reason`. Its id is also in `unsolved`. The report includes `reference` (OPE), `settings`, `checks`, `warnings` and `limitations`. Show the last two with the results.

The function throws when the inputs, the network or OPE cannot be used. It does not change the network. Each call makes ten nonlinear solves, so run it in a worker: the industrial station took about 11 s and the twin-pump station about 3 s on a laptop.

## Calculation

1. The selected condition is solved as given.
2. Free nodes are added on straight pipe runs, at most 1 m apart. Bend loads go on nodes just beyond the tangent points because the engine drops a bend with a loaded corner. If the engine rejects the added nodes, 2 m and then 4 m are tried, with a warning.
3. Each span load is replaced by forces and moments at its two nodes with the same resultant. These are added to the operating loads already declared for the condition.
4. Weight, temperature, pressure, declared loads and lateral load are solved together. OPE and lateral reactions are never added.

Added pieces inherit the section and the case data of their original run.

## Checks

- The added nodes must not change OPE or any seat state. The limit is 10⁻⁴ kN or kN·m plus 10⁻⁵ of the largest support action.
- The weight used for inertia must match the engine's vertical support reactions within 0.1 %. Declared loads and the branch lengths inside tees are accounted for.
- The change of all support actions must equal the applied force and moment.
- Every contact must be settled, compressive and within its friction limit.

## Examples

Wind is 30 m/s and inertia 0.10 g, both illustrative.

| Model | OPE open seats | State | Applied (kN) | Reseated | Largest change (kN) |
| --- | --- | --- | ---: | --- | ---: |
| `twin-pump-station.json` | N10, N11, N22, N28, N30 | Wind +X | 1.777 | N11 | 0.649 at N5 |
| `twin-pump-station.json` | same | Inertia −X | −2.670 | none | 1.036 at N5 |
| `industrial-station.json` | N10, N30, N48 | Wind +X | 2.769 | N48 | 1.735 at N17 |
| `branch-conditioning.pcf` | none | Wind +Y | 0.035 | none | 0.035 at N10 |

The tests compare four industrial states with the published HX-201 results. They also cover an imported PCF line with an elbow, a flange, a rest and a guide, imported sections, and a hand calculation of wind on a straight pipe.

`transfer-header.pcf` and `overhanging-guides.pcf` are refused because their recorded supports leave a mechanism. No support is added to make them solve.

```sh
cd web
node --test tests/project-lateral.test.mjs
```

## Limits

- Speed and acceleration are entered values, not a site hazard or a code combination. Loads are unfactored.
- Wind uses the ASCE 7-16 exposure C velocity pressure with Kd 0.95, Kzt 1, G 0.85 and Cf 0.7. Grade is taken at plant Z = 0. Check this for imported coordinates. Shielding, uplift and vortex shedding are not included.
- Wind acts across the pipe on its insulated diameter. Valve bodies, pumps, flanges and equipment add no wind area.
- A component without a recorded mass counts as pipe in the inertia load.
- Branch lengths inside the run pipe of a tee are loaded although the engine omits their weight. Loads there are slightly high.
- Supports stay fixed except for movements already in the model. Steel flexibility is not included.
- Each state is one static solve. Load order, repeated sliding and dynamic response are not represented, and other friction states may exist.
- Imported bend arcs, CAESAR II bend geometry and tapered reducers, linked nodes, bilinear restraints and snubbers are refused. A bend must be a free corner between two plain pipes.
- Pipe stress, nozzle loads and support capacity are not checked.
