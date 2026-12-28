# Response spectrum study for project networks

`projectDynamic` runs the [HX-201 response spectrum study](STATION_SEISMIC.md) on any project network, including imported ones. It uses the same illustrative horizontal spectrum, method and response fields. The result stays on hold, gives no verdict and claims no code compliance.

## Interface

```ts
import { projectDynamic, type ProjectDynamic } from "./station-dynamic.ts";

await init(); // WASM, once
const report: ProjectDynamic = projectDynamic(network, { conditionIndex: 0 });
```

The call is synchronous, so run it in a worker. `network` is a normalized `PipingNetwork`, such as `bundle.network` after an import. `conditionIndex` is required. The function does not change the network.

The response has the fields listed in [STATION_SEISMIC.md](STATION_SEISMIC.md#interface), with these differences:

| Field | Difference |
| --- | --- |
| `format` | `project-dynamic/1` |
| `conditionId` | The chosen condition |
| `modal.modeCounts` | Chosen for each network instead of 60, 90 and 130 |
| `cases[].supports[].contact` | Given for rests, and for guides and line stops on runs that are not vertical. `null` at other supports |
| `warnings` | Also lists what the study leaves out of this network |

`networkSha256` covers the whole network, with all its conditions. `stationDynamic` keeps its fixed mode counts, its limits and its numbers.

## Modes and checks

The function requests 12, 24, 40, 60, 90, 130 and 180 modes in turn. It stops when the modes pass 33.3 Hz and hold 90 % of the mass along X and Y. If 180 modes do not pass 33.3 Hz, it tries 260, 380 and 550 for that purpose only. It also stops when the engine reaches its mesh limit, and then keeps the last complete set. Mass below 90 % gives a warning, because the static part still includes all the mass.

`coarse` just passes 33.3 Hz, where the oscillatory demand is zero. `fine` adds half as many modes, and at least four if they exist. `checks.converged` compares the support reactions of both.

| Check | Limit | If it fails |
| --- | ---: | --- |
| Dynamic mass against the weight on the supports in OPE | 1 % | Throws. Skipped with a warning if loads are declared |
| Static reactions against mass × acceleration | 10⁻⁴ kN, or 10⁻⁵ of the force if larger | Throws |
| Signed modal sum against the static displacement | 1 % of maximum | Throws. Void with a warning if no node moves |
| Base shear against modal masses and demand | 0.1 % | Throws |
| Highest `coarse` mode above 33.3 Hz | 33.3 Hz | Throws |
| Reaction change from `coarse` to `fine` | 0.01 kN or kN·m | Sets `checks.converged` to `false` |

If no node moves, `modalStaticMaxM` is 0 and `peakDisplacement` does not show movement between nodes.

## Input

The function refuses:

- a missing or invalid `conditionIndex`, or a repeated condition id
- repeated ids, missing nodes, runs without length or material density, and networks with no runs or supports
- more than 300 runs, or a line so flexible that the available modes stay below 33.3 Hz
- stops with a yield load
- networks that can move freely, or with no settled operating contact state
- a dynamic mass that differs from the OPE weight. The dynamic solves read one fluid density for the whole network and ignore the masses of imported rigid elements

It accepts these with a warning:

- friction and clearance, which act in OPE only
- line stops, springs, flexible supports and snubbers, which are linear in the dynamic solves
- declared loads and support movements, which enter OPE only
- pumps, and valves with no declared mass
- several conditions, of which one is studied

The network does not carry the import warnings. Show them beside this result: an assumed schedule, material or support changes the response.

## Examples

Times are from a development laptop with other tests running.

| Network | Runs | Modes `coarse` / `fine` / `mass` | Base shear ratio X, Y | Time |
| --- | ---: | ---: | ---: | ---: |
| `pressure-guide.json`, last condition | 2 | 4 / 8 / 24 | 1.00, 1.98 | 0.1 s |
| `tee-comparison.json`, imported sections | 18 | 8 / 12 / 24 | 1.63, 1.31 | 0.4 s |
| `cooling-water-p101.json` | 19 | 13 / 20 / 130 | 1.37, 1.54 | 3.7 s |
| `twin-pump-station.json` | 31 | 17 / 26 / 130 | 1.39, 1.35 | 3.2 s |
| `industrial-station.json` | 63 | 42 / 63 / 130 | 1.27, 1.23 | 14.5 s |

**Long flexible lines cost much more.** A synthetic PCF line of DN 100 with 4 m spans, frictionless rests and an anchor every 20 runs gave these results, with four solves running at once:

| Runs | Modes `coarse` / `fine` / `mass` | Time |
| ---: | ---: | ---: |
| 60 | 137 / 180 / 180 | 29 s |
| 100 | 227 / 260 / 260 | 99 s |
| 150 | Not finished | Stopped at 280 s |
| 200 | Refused at 26.6 Hz: too many mode shapes for the engine | 127 s |

Let the user cancel the worker. No network of more than 100 runs has completed the study yet.

The three PCF files in `docs/examples` are refused. The supports of `overhanging-guides.pcf` and `transfer-header.pcf` leave the line free to move. In `branch-conditioning.pcf` the engine rejects the numerical conditioning of the linear solve. The engine's spectrum solve also rejects `pressure-tee-lift.json`.

The tests import two short PCF lines and solve them. One is a cantilever: its first frequency is within 1 % of the beam formula, and its mass within 0.1 % of the hand calculation.

```sh
node --test web/tests/project-dynamic.test.mjs
```

## Limits

The [limits of the HX-201 study](STATION_SEISMIC.md#limits) apply. Vertical excitation is not solved. Pipe stress, nozzles, supports and steel are not checked.

## Reading the solver records

Use the [five basis records](STATION_SEISMIC.md#diagnostics-by-basis)
with the mode counts selected for this project. On the public cooling
water example the retained mass basis uses 130 modes, while each horizontal
refinement uses 13 and 20. The JSON preserves `modal.modalDiagnostics`
and the separate `cases[].modalDiagnostics.coarse` and `.fine` records.
`modal.targetAxes` identifies X and Y. The Z fraction and its numerical
comparison remain available for reference. Missing diagnostics in older
results require review.
