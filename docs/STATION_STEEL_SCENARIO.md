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

## Load sensitivity

The optional `loadStudies` array contains pairs of positive multipliers. `pipe` scales all six components of the frozen pipe action at each matched seat. `steel` scales the self-weight load. The source material, the 12 excluded loads and the nine holds stay unchanged. Remove the array to run only the unit-factor baseline. The script rejects duplicate pairs, a repeated baseline, extra fields and more than eight studies.

The example varies one input at a time by 20% to show the effect on this model. These are synthetic trials. They establish no design factors or code combinations.

| Pipe × | Steel × | Case | Pipe Fz on steel (kN) | Steel weight (kN) | Peak P-Δ (mm) | Lowest elastic factor |
| ---: | ---: | --- | ---: | ---: | ---: | ---: |
| 1.2 | 1 | OPE | −35.222 | 144.427 | 4.569 | 55.87 |
| 1.2 | 1 | SUS | −48.417 | 144.427 | 3.419 | 33.82 |
| 1 | 1.2 | OPE | −29.352 | 173.312 | 4.175 | 67.01 |
| 1 | 1.2 | SUS | −40.347 | 173.312 | 4.118 | 40.51 |

Each row reruns linear, second-order and elastic buckling analyses with the seat arms and the same independent equilibrium, mesh and beam-axis checks. A separate test scales both inputs by 1.25. Linear movement scales by 1.25 and the elastic factor by its reciprocal, while the second-order movement changes nonlinearly.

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
| `loadStudies[]` | Input factors and separate OPE and SUS results, including applied forces, residuals, governing frame, movement and uplift |
| `cases[].peak`, `buckling`, `secondOrder` | Headline values |
| `cases[].equilibrium`, `checks` | Residuals, finer mesh and beam-axis comparison |
| `cases[].components` | Movement, buckling factor and base reactions for each frame |
| `cases[].members` | P-Δ force peaks at element ends for each source member. Compression is negative |
| `cases[].displacementsMm` | Linear and P-Δ movement at source nodes and seats |

## What is still missing

There is no strength, drift, connection, base plate or foundation check. Wind, seismic, equipment, tray, deck and live loads are absent, so the small movements and high factors say nothing about the adequacy of this steel. Load combinations, imperfections and the effect of steel flexibility on the pipes are also outside this scenario.

## Proposed seat alternative

The example **HX-201 · proposed seats** keeps the original pipe solution. The [option file](../experimental/station-structure/hx201-seats.json) defines the added base nodes, seat map, strength assumptions and sensitivity factors. The browser and runner use the [same frame builder](../web/src/station-seats.ts) and [added members](examples/industrial-station.seats.txt). The runner checks the assembled frame hash in addition to both original source hashes.

```sh
node experimental/station-structure/scenario.mjs --seats
node experimental/station-structure/scenario.mjs --seats --json > hx201-proposal.json
node experimental/station-structure/report.mjs --seats > hx201-proposal.html
node --test experimental/station-structure/*.test.mjs
```

Three added frames carry the suction tee N3, the expansion leg N14 and the two suction rests N40 and N41. A bridge connects two existing frames below N10. The resulting model has 18 independent frames, 130 members and 47 assumed fixed bases. Beams at 15 original seats and two corner members M9 and M13 change from 240 to 160 mm depth. The five additional seats use the same 160 mm profile. All seats keep the original 240 mm action height. With 50 mm insulation and 168.3 mm pipe OD, the nominal gap at the seats is 240 − 80 − 50 − 84.15 = 25.85 mm. Actual connection geometry is unknown.

| Pipe node | Proposed beam | OPE vertical action (kN) | SUS vertical action (kN) |
| --- | --- | ---: | ---: |
| N3 | M121 | −2.194 | −2.447 |
| N10 | M122 | 0 | 0 |
| N14 | M125 | −5.160 | −2.014 |
| N40 | M129 | −2.038 | −1.443 |
| N41 | M130 | −2.038 | −1.443 |

N1 remains an external header anchor. The report gives its force and moment at the pipe node. The 20 seats transfer 40.782 kN down in OPE and 47.695 kN down in SUS. Including the six equipment actions and N1 recovers the original total in each case. No extra restraint is added to the pipe. The steel self-weight is 151.341 kN.

### Scope of the screen

The proposed option adds a separate assumed yield strength of 250 MPa for screening. The solver retains the original elastic material with no verified grade. Operating and sustained actions are solved separately with pairs of pipe and steel factors (1, 1), (1.2, 1.2) and (1.5, 1.2). These are illustrative variations on two frozen load sets. No project load combinations are available.

The [member screen](../experimental/station-structure/member-screen.mjs) samples concurrent P-Δ actions at each segment end. It evaluates gross extreme normal stress as |N|/A + |My|/Sy + |Mz|/Sz for all 130 members. Segment ends can miss interior extrema. Stabileo's steel checker separately evaluates 90 I/H members and 13 axial braces, with 750 end records per case. It uses local z for strong shear, local y for weak shear, and negative axial force for compression. Each record has its own ID. A peak uses one actual set of actions. The report preserves omissions from every end.

Assumptions include rolled I/H profiles, gross rectangular plate dimensions, full source-member lengths for both axes and lateral buckling, vertical K = 2 and other K = 1, Cb = 1, top-flange load position and unit shear coefficients. Seat locations and mesh divisions provide no assumed lateral bracing. The [square hollow sections](STATION_RHS.md) have a separate interaction check at the same segment ends, including torsion. The study still needs verified lengths, actual material and connection details, foundation data and project load combinations. See the [AISC design aid scope](https://www.aisc.org/aisc/publications/steel-construction-manual/basic-design-values-cards-for-16th-edition/) for distinctions between member families and stability methods.

With unit factors, the peak displacement is 3.805 mm in OPE and 3.498 mm in SUS. The most heavily factored OPE case gives 5.718 mm and 43.26 MPa gross normal stress at M60. The highest engine ratio is 0.079 at M96 for the checks evaluated. The refined mesh retains M96 for OPE and M88 for SUS. All cases remain on hold with no structural approval.


### Platform comparison

The `--seats` report includes 20 structural cases. Six use the two vertical load sets and their sensitivity factors, eight probe lateral actions, and six compare two platforms. All retain the same 20 pipe seats. Only the three platform trials are repeated on the braced frame.

The assumed grating spans in X across four 2.25 m bays. The [platform loader](../experimental/station-structure/platform.mjs) puts the 9 × 1.1 m deck area on brackets M51, M54, M60, M66 and M72. The end brackets take half a bay each. Each trial adds 0.5 kPa deck weight and the stated uniform live load to operating actions. The [seven pin-ended struts](examples/industrial-station.braces.txt) connect the bracket tips to bases 1, 3 and 5. They raise the steel weight from 151.341 to 154.757 kN.

| Live load (kPa) | Added load (kN) | M60 ratio, original | M60 ratio, braced | Original bases in uplift | Braced bases in uplift |
| ---: | ---: | ---: | ---: | --- | --- |
| 0 | 4.95 | 0.285 | 0.037 | None | None |
| 2.5 | 29.70 | 0.971 | 0.136 | None | None |
| 5 | 54.45 | 1.676 | 0.238 | 2, 4, 6 | None |

The original M60 elastic stress estimate reaches 263.6 MPa and 449.0 MPa in the two loaded trials. Both exceed the assumed yield strength of 250 MPa. The corresponding displacements are elastic extrapolations. In the heaviest braced trial, the model still relies on anchors at 24 bases. It assumes ideal strut joints and omits personnel access checks.

### Lateral actions and support details

The [lateral trials](../experimental/station-structure/lateral.mjs) apply wind pressure of 0.5 kPa on the steel silhouette or inertia of 0.10 g on the steel mass in each of ±X and ±Y. The 130-member frame retains its operating pipe actions. The +Y wind case gives uplift at base 22 and the −Y case at base 23. These are independent illustrative inputs. No site hazard or project combination is implied.

A separate pipe solve uses 30 m/s wind in exposure C or 0.10 g inertia. Its bilateral restraints carry increments at N10, N30 and N48 even though these seats are open in operation. The report withholds those pipe increments from the steel until contact is resolved. The JSON retains all 27 incremental and combined pipe actions in each direction, with `transferred: false`.

Each case includes [base reactions and assumed footing contact](STATION_BASES.md), [shoe bearing and weld demand](STATION_SHOES.md) and the [square tube screen](STATION_RHS.md) under `capacity.bases`, `capacity.shoes` and `capacity.rhs`. The JSON separates `lateral`, `platform` and `bracedAlternative.platform`. Every case remains a study with no release for design or construction.

### Moving supports

The [two-way operating study](STATION_FEEDBACK.md) uses these frames and reapplies the motion at each arm tip to the pipe until the contact loads and steel displacements agree. It has a separate report so the frozen-load comparison above stays reproducible.
