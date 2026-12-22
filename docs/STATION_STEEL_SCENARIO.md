# HX-201 synthetic steel scenario

**Status: on hold. This is a demonstration solve, not an approval.** The station file still has no materials, foundations or pipe shoes. This scenario invents them, in a [separate file](../experimental/station-structure/hx201-steel.scenario.json), so that the Stabileo engine can solve all 118 members. The source files and the [baseline assessment](STATION_STRUCTURE.md) do not change, and every baseline hold stays open.

## Run it

From the repository root, with the WASM module built and the web dependencies installed:

```sh
node experimental/station-structure/scenario.mjs
node experimental/station-structure/scenario.mjs --json
node experimental/station-structure/report.mjs > hx201-steel.html
node --test experimental/station-structure/scenario.test.mjs
```

The commands write to standard output. The redirection above saves a standalone report with frame results, excluded loads and assumptions. The scenario requires both named source paths and checks their SHA-256 hashes. The runner generates the assumptions from the actual material, orientation, seat, mesh and solver settings. It accepts a positive P-Δ tolerance up to 10⁻⁸ and an iteration limit from 1 to 1,000.

The HTML, text and JSON results retain the support sheet warnings, including undeclared branch connections, incomplete searches for alternative equilibria and a conflicting held contact state. These warnings remain separate from the nine original holds.

## What is assumed

| Item | Assumed value |
| --- | --- |
| Steel | Linear elastic, E 200,000 MPa, Poisson's ratio 0.3, 7,850 kg/m³. No yield strength |
| Bases | All 40 lowest nodes fully fixed on rigid ground |
| Joints | Frame members rigidly joined. Truss members carry axial force only. X braces do not connect where they cross |
| Orientation | H column depth along plant X, as the viewer draws it. Beam depth vertical |
| Pipe seats | 15 weightless arms, 240 mm high, 100 times as stiff as the H column and rigidly joined to the beam |
| Sections | Gross H, I and RHS properties. No shear deformation, restrained warping, local buckling or imperfections |
| Actions | Steel weight plus the OPE or SUS pipe totals, unfactored. Steel movement does not change the pipe actions |

Each beam is split at its pipe seat. Every frame member is also divided into four equal lengths, and truss members stay whole. The model has 433 steel elements and 15 seat arms.

## Results

OPE and SUS are separate solves. They are never added.

| | OPE | SUS |
| --- | ---: | ---: |
| Pipe force on steel, Fz | −29.352 kN | −40.347 kN |
| Steel weight | 144.427 kN | 144.427 kN |
| Largest movement, linear | 3.787 mm | 3.420 mm |
| Largest movement, P-Δ | 3.806 mm at seat N31 | 3.425 mm at node 46 |
| Lowest elastic buckling factor | 67.0, frame 9 (N51) | 40.6, frame 7 (N31) |
| Lowest brace Euler ratio | 108.8, M16 | 158.1, M14 |
| Bases in uplift | None | None |

- **Movement** is the largest at the source nodes and at the beam axis under each seat. It is not the movement at pipe height.
- **The buckling factor** multiplies pipe actions and steel weight together. It is an ideal elastic value for these loads only. It is not a safety factor.
- **The brace ratio** is separate because the frame model cannot see a pinned brace bow between its ends. It leaves out bending from the brace's own weight.

**Load height matters.** Moving each pipe force and its moment to the beam axis gives the same linear result, but it hides the tipping effect of a load held 240 mm above the beam. That shortcut gives buckling factors of 134.1 and 76.2, about twice the values above. The real shoe and its connection therefore matter to any stability check.

## How it was checked

- **Equilibrium.** A separate calculation takes pipe forces at the pipe, steel weight from the outline dimensions, and the engine's base reactions. All three forces and three moments must balance within 1e-6 kN and kN·m, for the whole station and for each of the 16 frames. The largest residual is about 1e-9.
- **Second order.** The same check covers P-Δ forces. P-Δ moments balance only in the displaced shape, so that check is the engine's own.
- **Hand solutions.** The N51 portal matches a cantilever formula for sway and base moment. A single column matches the Euler load and the closed-form P-Δ sway within 0.01%.
- **Mesh.** Eight divisions per member change the movements by less than 1e-4 mm and the buckling factors by less than 0.1%.
- **Assembly.** Solving the 16 frames one by one gives the same lowest buckling factor as solving them together.

## Pipe actions left out

These 12 supports are not on the modelled steel. Their actions are listed in the output and applied to nothing.

| Share | Nodes | OPE Fx, Fy, Fz (kN) | SUS Fx, Fy, Fz (kN) |
| --- | --- | --- | --- |
| Equipment (6) | N4–N7, N17, N46 | −1.521, 0.286, −7.318 | −0.362, −0.340, 0.198 |
| Ambiguous (6) | N1, N3, N10, N14, N40, N41 | 1.361, −1.342, −14.659 | 0.332, −0.302, −11.179 |

## JSON for the interface

The format is `station-steel-scenario/1`. `status` is always `hold` and `verdict` is always `null`. Values are in kN, kN·m and mm, in plant axes, except member forces, which use member axes.

| Field | Content |
| --- | --- |
| `scenario`, `assumptions` | Synthetic inputs and descriptions generated from them |
| `pipeWarnings` | All warnings from the pipe support sheet |
| `holds`, `assumedForSolve` | The nine baseline holds, unchanged, and the three that the scenario fills in only to run |
| `notApplied` | Equipment and ambiguous loads, each with its own totals |
| `cases[].peak`, `buckling`, `secondOrder` | Headline values |
| `cases[].equilibrium`, `checks` | Residuals, finer mesh and beam-axis comparison |
| `cases[].components` | Movement, buckling factor and base reactions for each frame |
| `cases[].members` | P-Δ force peaks at element ends for each source member. Compression is negative |
| `cases[].displacementsMm` | Linear and P-Δ movement at source nodes and seats |

## What is still missing

There is no strength, drift, connection, base plate or foundation check. Wind, seismic, equipment, tray, deck and live loads are absent, so the small movements and high factors say nothing about the adequacy of this steel. Load combinations, imperfections and the effect of steel flexibility on the pipes are also outside this scenario.
