# Project thermal history

`projectThermal` follows a piping project through installation, heating and cooling. It works on
any normalized `PipingNetwork`, drawn or imported, and has no station-specific data. It reports
which supports open, reseat and slide, how far the line moves, and what remains after cooling.

The result is a diagnostic. It always has `status: "hold"` and `verdict: null`.

## Use

```ts
import init from "./wasm/piping_wasm.js";
import { projectThermal } from "./project-thermal.ts";

await init(); // Once, before the first call.
const report = projectThermal(network, { stepsPerLeg: 8, cycles: 2, conditionIndex: 0 });
```

The call is synchronous and does not change the network. Run it in a worker. `stepsPerLeg` is 1 to 32
and `cycles` is 1 to 4. `conditionIndex` is the position in `network.conditions`.

## Result

| Field | Content |
| --- | --- |
| `contacts` | One row per bearing face: node, support kind, normal and initial gap. A guide has several |
| `steps` | Leg, cycle, factor, largest travel and its location, and the state of every contact |
| `steps[].contacts` | `open`, `stick` or `slide`, opening and signed travel along the normal, in the order of `contacts` |
| `steps[].stops` | Travel, slip and engine reaction of yielding stops, only if the project defines them |
| `events` | Every `lift` and `reseat`, with the two factors that bracket it |
| `initiallyOpenGapIds` | Faces already open at installation. They have no `lift` event |
| `memory.coldReturns` | Residual travel after each cycle and the faces that differ from installation |
| `memory.pathDependent` | Faces with a different state at the same factor while heating and cooling |
| `warnings`, `limitations` | Show both with any result |

Lengths are in metres, forces in kN and axes are global with Z up. Factor 0 is the installed line and
1 is the full operating condition. A face without friction reports `stick` while closed. Events
include guide and line stop faces, so `lift` there means that the side clearance opened. Use the
`normal` to tell them apart.

## Method

The engine command `reviewLoadPath` solves one step from the previous one. Contact state and the
friction reference carry over, so cooling does not have to retrace heating. This module only
labels and compares the engine values.

## Rejected input

The call throws an error that says what to correct when:

- the WASM module is not initialized
- the options are out of range or the condition does not exist
- there is no piping or no condition, or the condition ID is repeated
- no line changes temperature from installation, which is common just after a PCF import
- the project has a non-finite number
- the engine refuses the model. Its message is kept. Imported lines without enough restraint fail here as a mechanism

A model without contact supports is accepted with a warning.

## Limits

- Contact forces are not reported. The engine does not return them for this command.
- Horizontal travel at each support is not returned either. Only the line maximum is.
- Supports are fixed to ground. Steel, foundations and equipment do not move with the load.
- Prescribed operating movements grow and return with the temperature. A warning names their nodes.
- There is no time, thermal gradient or line-by-line start-up.
- Lift and slip depend on the step size. Repeat with more steps per leg and compare.
- Convergence does not prove that the friction equilibrium is unique.

## Checks

`node --test web/tests/project-thermal.test.mjs` compares every state, opening and travel with the
raw engine response. It covers three public stations, four rack lines, the tee comparison model, a
guide model, a line without contacts and a small PCF import. The public
`branch-conditioning.pcf` is refused as a mechanism.
