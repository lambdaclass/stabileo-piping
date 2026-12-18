# Core 6.2 | Pressure reversal and support friction

`reviewPressureCycle` follows contact from one operating pressure to another and back. In the [horizontal example](examples/pressure-contact.json), the first excursion reverses the support shear by **0.517106 kN**. The static check gives zero for the displacement component of the LOW–HIGH range because it subtracts the sustained response at each pressure. That subtraction does not describe a physical unloading path.

**The pressure-cycle verification item remains open.** The [Core 7 extension](CORE_7_PRESSURE.md) reports nominal pipe-wall stresses alongside the contact history. It gives no code pressure range, fatigue life, certificate or design verdict. For the LOW/HIGH pair with Bourdon enabled, the [regression](../crates/piping-stress/tests/pressure_cycle.rs) checks that the static solve converges with ratio below one, the pair remains unverified, the design does not pass and the sliding example has no ratio upper bound.

## Reproduce

In the workbench, import [pressure-contact.json](examples/pressure-contact.json). Open **Issues → Structural review → Pressure cycle · Stress and contact**. Select LOW and HIGH, then run the cycle. Choose a contact and a friction component. The solid line follows the outbound leg and the dashed line follows the return. Compare **Outbound end** with **Return** to see the shear change sign. CSV and JSON export all steps and faces, including the initial state. Changing either condition clears the previous result.

Run from the repository root. The example file itself requests a static check. Use its network for the history request.

```sh
python3 - <<'PY'
import json
from pathlib import Path
net = json.loads(Path("docs/examples/pressure-contact.json").read_text())["network"]
req = dict(command="reviewPressureCycle", network=net,
           fromCondition="LOW", toCondition="HIGH", stepsPerLeg=8, cycles=2)
Path("/tmp/pressure-cycle.json").write_text(json.dumps(req))
PY
cargo run --locked -p piping-api --bin piping-cli -- --input /tmp/pressure-cycle.json
cargo test --locked -p piping-stress --test pressure_cycle
```

Select two distinct nonnegative gauge pressures at the same temperature. The selected stress case records must match exactly, including nodal loads, prescribed movements, hanger settings and friction multipliers. An absent record counts as empty. Per-edge overrides and bilinear stops are excluded. The line needs at least one contact gap. The command accepts 2–32 increments per leg and 1–4 excursions in either starting order. These counts control sampling and have no relation to the fatigue cycles in the model.

The first sample applies the entire first operating load with zero slip offsets. Each increment recompiles the small-displacement frame at the interpolated pressure with closed-end elongation enabled and the remaining stress options at their defaults. This updates pressure-dependent bend flexibility. Each solve carries the preceding contact offsets and retests sticking. An open contact tracks the previous free position for reclosure. A failed step in the requested history aborts the request.

The output has `1 + 2 × cycles × stepsPerLeg` samples. `factor` goes from zero to one and back. For each face, `normalKn × normal + frictionKn` is the force **on the pipe** in global axes. `limitKn` is the friction capacity. `relativeM` gives pipe motion minus seat motion and `openingM` includes the initial clearance.

## Cycle residuals and sensitivity to the increment count

For each excursion, `cycleSummaries` gives signed changes at each contact. Subtract the start of **that excursion** from its return, both at the starting pressure. `residualM` uses pipe motion relative to its seat, and `frictionChangeKn` uses the tangential force on the pipe. Both vectors use global XYZ axes. The start of the second excursion is the end of the first. A residual can reflect frictional memory despite elastic pipe behavior.

With an even number of increments per leg from 4 to 32, the diagnostic runs a separate history from zero slip with half as many increments. This adds about half as many solves. The optional `stepSensitivity` compares each coarse sample with every other requested sample in path order, including the initial sample and all returns. `comparedSteps` counts common steps. `stateChanges` counts face and step pairs with a different classification on the two grids. When classifications differ, `firstStateChange` identifies the first affected face, its node, the step index in the requested path and the two states in coarse-to-requested order. The three maxima are over all faces and common steps. Motion and friction differences use the Euclidean norm of the vector difference. The normal difference uses the absolute force difference. They measure sensitivity to step size and provide no assurance of convergence.

For two increments, odd counts, or a failed coarse comparison, a warning explains the absence of `stepSensitivity`. The requested history and cycle summaries are retained.

## Independent cantilever reference

The test reduces a DN150 pipe to two end coordinates in the XZ plane. It computes the reference directly from beam compliance and the friction inequalities. It calls neither the frame compiler nor the contact solver for the expected values.

Use length L = 5 m, OD = 0.1683 m, wall = 0.00711 m, E = 200 × 10⁶ kN/m², ν = 0.3 and μ = 0.3. With metal area A, bore area B and second moment I, set W = 9.80665 L (7850 A + 998.2 B) / 1000 kN. The pipe points along (c, 0, s). F is a constant upward force at the free end and p is pressure in kN/m². Here the normal and tangential penalties match the compiled model.

```text
ka = EA/L                  kb = 3EI/L³          kn = 10⁴ kb        kt = μ kn
u  = ((1−2ν) p B + s (F−W/2)) / ka              v  = c (F−3W/8) / kb
dx = c u − s v                                    dz = s u + c v
Cxx = c²/ka + s²/kb        Cxz = cs (1/ka−1/kb)   Czz = s²/ka + c²/kb
```

Start with tangential reference h = 0. When dz > 0, the tip is free, both forces vanish and h becomes dx. Otherwise eliminate the normal spring to obtain N = n₀ + n₁ T. Solving |T| ≤ μN for T gives the admissible interval below. Both denominators are positive for the two orientations tested.

```text
n₀ = −dz / (Czz + 1/kn)                     n₁ = −Cxz / (Czz + 1/kn)
trial = (h − dx − Cxz n₀) / (Cxx + Cxz n₁ + 1/kt)
T = clamp(trial, −μ n₀ / (1 + μ n₁), μ n₀ / (1 − μ n₁))
N = n₀ + n₁ T                               x = dx + Cxx T + Cxz N
z = −N / kn
```

On sliding, update h to x + T/kt and check T Δh < 0. On sticking, h stays fixed. The table gives selected samples from the first excursion with eight increments per leg. The horizontal line has F = 0. The inclined variant moves N2 to (4, 0, 3) m, applies F = 0.85 kN there throughout and raises HIGH to 8 MPa.

| Line | Step | Pressure (MPa) | State | N (kN) | T (kN) | x (mm) | Opening (mm) |
|---|---:|---:|---|---:|---:|---:|---:|
| Horizontal | 0 | 0.01000 | stick | 0.861843 | −0.040237 | 0.000238 | 0 |
| Horizontal | 8 | 1.00000 | slide | 0.861843 | −0.258553 | 0.049992 | 0 |
| Horizontal | 9 | 0.87625 | stick | 0.861843 | +0.239374 | 0.047041 | 0 |
| Horizontal | 16 | 0.01000 | slide | 0.861843 | +0.258553 | 0.002313 | 0 |
| Inclined | 4 | 4.00500 | slide | 0.000865 | −0.000259 | 0.257707 | 0 |
| Inclined | 5 | 5.00375 | open | 0 | 0 | 0.308122 | 0.018979 |
| Inclined | 8 | 8.00000 | open | 0 | 0 | 0.432257 | 0.112080 |
| Inclined | 12 | 4.00500 | slide | 0.001366 | +0.000410 | 0.257715 | 0 |

The test checks 648 samples across both orientations, both starting directions and two cycles at 8 and 32 increments per leg. It compares each sample to the reference on the same grid within 10⁻⁸ kN and 10⁻¹⁰ m. The inclined line recontacts twice per two-cycle run. Contact transitions can occur between samples. Refine the grid before interpreting a reversal or a residual displacement.

## Two interacting frictional supports

Import the [two-rest elbow](examples/pressure-rests.json) and choose COLD_LOW to COLD_HIGH, two cycles and 16 increments per leg. The check runs both starting orders. N2 and N4 slide in the XY plane. N4 has a prescribed 2.2 mm X seat movement throughout. The beam flexibility couples the two friction vectors. In this horizontal geometry vertical response decouples from in-plane motion, and both normal reactions remain positive.

The [independent reference](../crates/piping-stress/tests/data/pressure_cycle.py) uses the [unit-load integrals](../crates/piping-stress/tests/data/pressure_rests.py) of the two-rest elastic frame. It evaluates bend flexibility at each pressure by linear interpolation of the reciprocal flexibility between the two tabulated endpoints. The pressure correction is affine in that reciprocal over this interval, with no clipping. Vertical equilibrium gives the two contact forces N. Let C be the four-by-four in-plane compliance, d the free expansion minus the seat motion, h the previous friction offsets, and Kt the diagonal tangential stiffness. At each pressure the reference minimizes

```text
½ Tᵀ (C + Kt⁻¹) T + (d − h)ᵀ T      subject to ‖Tᵢ‖ ≤ μᵢ Nᵢ for each seat i
```

It alternates exact two-component disc minimizations, checks the resulting forces against the friction law, and updates each sliding offset to `d + C T + Kt⁻¹ T` at that seat. A sticking offset stays unchanged. The generator checks that sliding dissipates energy. It reads no production solver results.

Regenerate the [fixture](../crates/piping-stress/tests/data/pressure_cycle.json) with Python and NumPy from the repository root.

```sh
cd crates/piping-stress/tests/data
python3 -B pressure_cycle.py > pressure_cycle.json
```

The regression compares 392 contact samples across two starting orders, two cycles, and grids of 8 and 16 increments per leg. At matched resolution it checks the contact state and all signed components within 10⁻⁸ kN and 10⁻¹⁰ m. A separate test also compares the initial state and normal reactions at reversals against the earlier static reference.

| Initial pressure | N4 X residual, cycle 1 (mm) | N4 X residual, cycle 2 (mm) | Max motion difference (mm) | Max friction difference (kN) | Different states |
|---|---:|---:|---:|---:|---:|
| 0.1 MPa | −0.133399 | −0.072745 | 0.002911 | 0.011239 | 1 |
| 8 MPa | −0.369264 | −0.087290 | 0.005177 | 0.011380 | 0 |

In the workbench, import [pressure-rests.json](examples/pressure-rests.json), open the pressure-cycle review and select COLD_LOW to COLD_HIGH, 16 steps per leg and two cycles. Click **First difference** to select N4 at step 10. Choose Friction X. The return table reports changes relative to the start of each individual cycle. Click a cycle number to inspect that return. The sensitivity panel always covers all faces and all shared samples, regardless of the selected axis or step.

Residuals are from the finer grid. Differences cover all 33 common samples at both seats. At 5.0375 MPa on the first rising leg, N4 sticks at step 5 of the coarse record and slides at step 10 of the fine record. The difference persists in the independent reference. The normal forces agree to the test tolerance on both grids.

## Spatial riser with lift-off and reseating

Import the [3D example](examples/pressure-3d.json). In **Issues → Structural review → Pressure cycle**, choose LOW to HIGH, 16 steps per leg and two cycles. Select N5 and Friction Y. The lower rest N2 slides throughout. N5 leaves its seat, returns with reversed drag and briefly sticks on the next excursion. The table gives the first recorded samples of interest. Exact transition pressures can fall between samples.

| Step | Pressure (MPa) | N5 state | Opening (mm) | Normal (kN) | Y friction on pipe (kN) |
|---:|---:|---|---:|---:|---:|
| 8 | 4.05 | Slide, rising | 0 | 0.010946 | −0.002418 |
| 9 | 4.54375 | Open | 0.002100 | 0 | 0 |
| 16 | 8 | Open | 0.055797 | 0 | 0 |
| 24 | 4.05 | Slide, falling | 0 | 0.029554 | +0.006704 |
| 32 | 0.1 | Slide, first return | 0 | 0.357573 | +0.082308 |
| 33 | 0.59375 | Stick | 0 | 0.259706 | +0.044135 |
| 35 | 1.58125 | Slide | 0 | 0.085055 | −0.021099 |

The DN150 line runs 1 m in X, rises 1.5 m in Z and turns 0.5 m in Y. The two changes of direction are ideal rigid corners without bend radii. Both seats are fixed to ground. The only loads are weight and closed-end pressure elongation at 21 °C. The upper seat's horizontal force changes vertical motion at both seats. This coupling makes the normal force sensitive to the history of tangential slip.

The [independent calculation](../crates/piping-stress/tests/data/pressure_3d.py) uses six unit loads on the unrestrained cantilever to integrate axial, bending and torsional compliance and weight deflection. The anchor remains fixed. Free pressure expansion adds the uniform strain times each seat's position relative to the anchor. The calculation uses the same normal and tangential penalty laws as the diagnostic, with distances to the nearest other support of 0.5 m and 2.5 m.

At each sample it enumerates the nine open, stick and slide combinations. For a sliding seat it writes the shear as μN times a unit vector, solves linear equilibrium and adjusts the vector angle until the slip is parallel to the shear. It requires negative shear work on sliding offsets, checks both contact laws and rejects missing or conflicting solutions. A free seat tracks the last free position before it reseats. The angular search uses eight initial directions per sliding seat. Agreement across the admissible solutions found by this search does not prove uniqueness.

Regenerate the [fixture](../crates/piping-stress/tests/data/pressure_3d.json) with Python and NumPy from the repository root.

```sh
cd crates/piping-stress/tests/data
python3 -B pressure_3d.py > pressure_3d.json
```

The [regression](../crates/piping-stress/tests/pressure_cycle.rs) checks 392 additional contact samples, including 90 open samples, across both starting orders, two cycles and 8 or 16 steps per leg. At matched resolution the tests require identical contact states, signed force components within 10⁻⁸ kN and signed displacements and opening within 10⁻¹⁰ m. Every open seat must carry exactly zero normal force and shear.

The two grids agree on contact classification at all shared samples, yet the force history still changes. These maxima include both seats.

| Initial pressure | Max motion difference (mm) | Max friction difference (kN) | Max normal difference (kN) |
|---|---:|---:|---:|
| 0.1 MPa | 0.004646 | 0.018157 | 0.025528 |
| 8 MPa | 0.001326 | 0.004788 | 0.006249 |

The spatial comparison covers one small-displacement geometry. Curved fittings with lift-off, the full code stress check for pressure cycles, and comparisons with plant measurements or external software remain open.
