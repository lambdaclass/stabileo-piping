# HX-201 response spectrum study

This experimental study calculates the vibration modes of the synthetic [industrial station](INDUSTRIAL_STATION.md) piping and its response to a horizontal spectrum. It then compares support forces with those of a static 0.10 g load. The spectrum is illustrative. The result stays on hold, gives no verdict and claims no code compliance.

## Reproduce

Build the web WASM module first. From the repository root:

```sh
node experimental/station-structure/seismic.mjs
node experimental/station-structure/seismic.mjs --json > seismic.json
node --test experimental/station-structure/seismic.test.mjs
```

A run took about 19 s on a development laptop.

## Results

The model has 5,234 kg of pipe, contents, insulation and components. Its first mode is at 0.900 Hz.

| Quantity | X | Y |
| --- | ---: | ---: |
| Modal mass, 130 modes up to 193 Hz | 90.4 % | 91.6 % |
| Base shear, static 0.10 g (kN) | 5.133 | 5.133 |
| Base shear, dynamic amplitude (kN) | 6.531 | 6.326 |
| Ratio | 1.27 | 1.23 |
| Largest movement, static (mm) | 16.6 | 37.6 |
| Largest movement, dynamic amplitude (mm) | 25.8 at N62 | 42.4 at N53 |

Some supports change far more than the base shear:

| Support and component | Static (kN) | Dynamic amplitude (kN) |
| --- | ---: | ---: |
| N31 vertical, X | 1.052 | 2.834 |
| N31 vertical, Y | 0.660 | 3.174 |
| HX-201 inlet N17 vertical, X | 1.087 | 2.784 |
| HX-201 inlet N17 vertical, Y | 0.529 | 2.792 |
| N46 horizontal X, X | 1.385 | 2.209 |

**The linear supports are in doubt at four seats.** N10, N30 and N48 are already open in the operating state, but the modal model holds them. At N31 the vertical amplitude exceeds the 2.557 kN operating bearing force in both directions, so that seat may lift.

Vertical modal mass reaches only 61.5 %. Vertical excitation is not solved.

## Method

1. The demand is 0.10 g up to 0.03 s, rises linearly to 0.25 g at 0.1 s, stays there to 0.5 s and then falls as 0.125/T. Damping is 5 %. The 0.10 g value matches the [static inertia study](STATION_LATERAL_CONTACT.md).
2. Each mode takes the oscillatory demand √(Sa² − 0.10²). The engine combines the modes by CQC.
3. A linear static solve applies 0.10 g to all the mass. This includes the mass that the modes leave out.
4. The amplitude of each component is the square root of the sum of the squares of parts 2 and 3.

The split is a modelling choice, not a quoted code procedure. A direct CQC solve of the full demand along X, with 130 modes and no static part, gives a base shear of 4.623 kN. That is below the static value, because it combines rigid modes as if they were unrelated and omits 9.6 % of the mass. The largest support force difference between the two methods is 0.377 kN, at N5. At some supports the direct solve is higher: 2.873 kN against 2.834 kN at N31. Neither method is a bound on the other.

## Checks

The study throws if a check marked "stops" fails.

| Check | Limit | Found |
| --- | ---: | ---: |
| Static reactions against mass × acceleration, stops | 10⁻⁴ kN | 2 × 10⁻⁷ kN |
| Signed sum of 130 modes against the static displacement, stops | 1 % of maximum | 0.001 % |
| Base shear recalculated from modal masses and demand, stops | 0.1 % | 0.0006 % |
| Highest mode above 33.3 Hz, where the oscillatory demand is zero, stops | 33.3 Hz | 58 Hz |
| Largest reaction change from 60 to 90 modes, reported | 0.01 kN or kN·m | 2 × 10⁻⁵ |
| Modal mass along X and Y, reported | 90 % | 90.4 %, 91.6 % |

The engine warns that its modal solver can return duplicate or non-orthogonal modes. The displacement check would expose an error of that kind in the modes that matter here. It compares 44 nodes and does not prove the basis correct in general. The warning is kept in the record.

## Interface

```ts
import { stationDynamic, type StationDynamic } from "./station-dynamic.ts";

await init(); // WASM, once
const report: StationDynamic = stationDynamic(network); // synchronous, use a worker
```

The function throws on unsupported input or a failed check. It accepts one operating condition, up to 120 runs, and anchors, rests, guides and free nodes. It refuses declared loads or movements, snubbers and stops with declared stiffness.

| Field | Content |
| --- | --- |
| `format`, `status`, `verdict`, `synthetic` | `station-dynamic/1`, `hold`, `null`, `true` |
| `demand` | Damping, spectrum points and `rigidHz` |
| `modal` | `totalMassKg`, `fundamentalHz`, `highestHz`, `cumulativeMass`, `adequate` and `modes[]` with `hz`, `saG` and `mass` per axis |
| `supports[]` | `node`, `tag`, `type`, `positionM` and `opeKn` from the nonlinear operating solve |
| `cases[]` | One per `axis`: `baseShearKn`, `peakDisplacement`, `linearContactQuestioned`, `checks` and `supports[]` |
| `cases[].supports[]` | `amplitude`, `oscillatory` and `static` as [Fx, Fy, Fz, Mx, My, Mz], `forceRatio` and `contact` |
| `limitations`, `warnings` | Study limits and engine warnings |

`amplitude` and `oscillatory` have no sign. `static` is pipe on support for inertia along the positive axis. `forceRatio` is `null` where the static force is 0.05 kN or less. `contact` is `open in OPE`, `may lift`, `stays loaded`, or `null` at anchors.

## Limits

- Supports are linear. Rests hold the pipe in both vertical directions without friction, the N12 guide has no clearance and anchors are rigid. Lift-off, impact and sliding are missing. Without friction, horizontal force goes only to the anchors and the guide.
- Amplitudes do not occur together and have no sign. Do not add them to operating loads as if they were an equilibrium state or send them to the steel model.
- X and Y are separate. Directions are not combined.
- Steel, equipment and foundations do not move. Floor amplification and relative support motion are missing.
- The engine omits bending rotary inertia, which can overestimate bending frequencies.
- Pipe stress, nozzles, supports and steel are not checked. Nothing here approves design, fabrication or construction.

## Diagnostics by basis

The station panel, JSON, command line and operating report identify five
extractions. The 130-mode run supplies the cumulative mass. The 60- and
90-mode runs for X and for Y supply the two horizontal refinement checks.
Each row has its own solver record. The 90% target applies to X and Y.
The reported 61.5% in Z is informational for this horizontal study. There
is no vertical excitation.

An excluded zero-frequency mode, a solver error or an unavailable record
flags the affected basis for review. Solver warning codes and the finite
spectrum notice remain visible even when the refinement columns say
*Converged*. A code such as `KnownIssue` can cover several warnings. Read
the detailed warnings before interpreting the amplitudes. The whole
study stays on hold, including when both horizontal masses meet the target.
