# Core 3.0 | Pressure, friction and transient references

These tests exercise the existing solver. They leave the pressure-cycle review gate, default allowable equation and design verdicts unchanged. The references use the equations below and the declared section and material properties. No CAESAR II executable or measured plant data was used.

## Restrained quarter bend

Run the [request](examples/pressure-elbow.json) with the CLI. The file includes the command and its options. Loading only the network omits those options.

```sh
cargo run --release --locked -p piping-api --bin piping-cli -- --input docs/examples/pressure-elbow.json
cargo test --release --locked -p piping-stress --test pressure_elbow
node --test web/tests/pressure-contact.test.mjs
```

The last command uses the local web engine. Build it first with `npm run build:wasm` in `web` if needed.

A horizontal DN150 line runs from an anchor at (0,0) to a nominal corner at (3,0), then to (3,2) m. Only X is restrained at the outlet. The bend radius R is 0.2286 m. Gravity bends the line out of plane and decouples from the in-plane solution in this linear model.

Use OD 0.1683 m, wall t = 0.00711 m, E = 200 GPa, ν = 0.3 and α = 12 × 10⁻⁶ /°C. A and I are the nominal metal area and second moment, Z = 2I/OD. With mean radius r, h = tR/r² and p and E in the same units, the two factors used here are

```text
k   = (1.65/h)     / (1 + 6    (p/E) (r/t)^(7/3) (R/r)^(1/3))
i_i = (0.9/h^(2/3)) / (1 + 3.25 (p/E) (r/t)^(5/2) (R/r)^(2/3))
```

The [force-method test](../crates/piping-stress/tests/pressure_elbow.rs) tabulates these values separately from the compiler. A unit outlet force along X creates moment −(2−y), a unit force along Y creates 3−x. Integrate the axial and bending terms on the two tangents and bend.

```text
Cij = ∫ (ti tj / EA + k Mi Mj / EI) ds       k = 1 on tangents
ε   = α (T−21) + (1−2ν) p A_bore / (E A)
Fx  = −3 ε / Cxx
Uy  =  2 ε + Fx Cxy
```

Here tᵢ denotes a unit tangent component. Sustained loading omits the thermal term. Disabling Bourdon removes the pressure strain while retaining the bend's pressure dependence.

| Condition | °C | MPa | k | In-plane i | Circular arc Fx (kN) | Eight chords Fx (kN) |
|---|---:|---:|---:|---:|---:|---:|
| COLD_LOW | 21 | 0.1 | 6.58601 | 2.26331 | −0.00033631 | −0.00033659 |
| COLD_HIGH | 21 | 8 | 6.00521 | 2.03696 | −0.027893 | −0.027916 |
| HOT_LOW | 81 | 0.1 | 6.58601 | 2.26331 | −0.234120 | −0.234318 |
| HOT_HIGH | 81 | 8 | 6.00521 | 2.03696 | −0.270269 | −0.270484 |

The exact arc comparison allows 0.1% for chord discretization. The independent integral over the same eight chords uses absolute tolerances of 10⁻⁸ kN and 10⁻⁷ mm for numerical roundoff. These limits apply to this geometry.

### What the range means

For each of the six pairs, subtract SUS from OPE in each condition, then difference those increments. For the absolute reaction difference ΔF, the peak elbow displacement stress is ΔF [cos(π/32)/A + 2 max(i₁,i₂)/Z] in kN/m². The outlet tangent gives ΔF (2−R)/Z. The test uses Eq. (1a) so the allowable is uniform and peak stress governs. The default Eq. (1b) can select a different end because the solver reports the largest utilization.

At 81 °C the two pressures give a **0.281557 MPa** elbow displacement component. At 21 °C the corresponding value is zero. Both pairs still require pressure-cycle review. The tests check both input orders, Bourdon on and off and all six pairs to 10⁻⁷ MPa. Only the two equal-pressure pairs are verified. An external reference for the full pressure-cycle stress is still required.

## Moving guide on the pressure elbow

The [moving-guide request](examples/pressure-guide.json) replaces the X restraint at N3 with a frictionless guide. Each side has 0.15 mm clearance. The guide moves 2.2 mm along +X in operation and remains at its original position under sustained loading. The vertical seat carries gravity independently of the horizontal contact.

```sh
cargo run --release --locked -p piping-api --bin piping-cli -- --input docs/examples/pressure-guide.json
cargo test --release --locked -p piping-stress --test pressure_elbow --test friction_rests
node --test web/tests/pressure-contact.test.mjs
```

Use the eight-chord compliance above. The free pipe travel relative to the guide determines which face engages. On contact the pipe flexibility and the guide penalty compliance add in series. For movement g, half-gap c and lengths in metres,

```text
L  = 5 − 2R + 16R sin(π/32)
Kn = 10⁴ × 3EI/L³
d  = 3ε − g
Fx = −sign(d) max(|d| − c, 0) / (Cxx + 1/Kn)
Ux = 3ε + Fx Cxx
Uy = 2ε + Fx Cxy
```

Fx is the force of the guide on the pipe. The anchor must carry −Fx and a moment of 2 Fx about Z. With pressure elongation enabled, the signed reference values are

| Condition | SUS Fx (kN) | OPE Fx (kN) | OPE pipe Ux (mm) | OPE contact relative to guide |
|---|---:|---:|---:|---|
| COLD_LOW | 0 | +0.22168910 | 2.049629 | −X face |
| COLD_HIGH | −0.01106848 | +0.20226210 | 2.049661 | −X face |
| HOT_LOW | 0 | 0 | 2.163107 | Free between faces |
| HOT_HIGH | −0.01106848 | −0.00657731 | 2.350011 | +X face |

The Rust regression switches guide movement and Bourdon strain independently. Each of the four combinations checks both load states in all four conditions, then the displacement component on both edges for all six pairs. The hot pair gives 0.147257 MPa on E1 with both effects enabled. All four unequal-pressure pairs remain unverified in every combination.

This is a check of the contact solution using the same geometry, penalty law and bend factors. It covers independent static states. It does not validate a frictional loading path or establish a full pressure-cycle stress. The regression runs separately from the recorded V&V totals.

## Pressure elbow on two frictional rests

The [two-rest example](examples/pressure-rests.json) adds a rest at (1.5, 0) m with μ = 0.30 and replaces the guide at (3, 2) m with a rest with μ = 0.25. The outlet seat still moves 2.2 mm along +X in operation. A fifth condition, HOT_LIFT, adds a 1.1 kN upward point force at the outlet at 81 °C and 8 MPa. The pipe and fluid weigh 0.459695 kN/m together.

The [independent NumPy calculation](../crates/piping-stress/tests/data/pressure_rests.py) cuts the cantilever at each section and integrates unit-load products over the two inlet segments, eight chords and outlet. The vertical problem includes bending, torsion and distributed gravity. The horizontal problem includes bending and axial extension. Two-point Gauss integration is exact for the products used here. The vertical solution gives the normal forces N before the horizontal problem is solved, because the line is planar and the theory is linear in the free pipe.

For tangential force vector F = (Fx₂, Fy₂, Fx₄, Fy₄), horizontal compliance C and free travel d relative to the seats, the reference minimizes

```text
½ Fᵀ [C + diag(1/(μ Kn))] F + dᵀ F      subject to ‖Fᵢ‖ ≤ μᵢ Nᵢ at each rest
```

The diagonal contains two entries per rest. Kn uses the shortest length along the pipe to another support. The reference alternates two-dimensional constrained minima, solving each active disc by scalar bisection. It checks the resulting forces against the friction law and the normal displacements against seating or lift-off. Under sustained loading both installed seats stick at 0.1 MPa and slide at 8 MPa. The operating results at N4 are

| Condition | Fx (kN) | Fy (kN) | Fz (kN) | Contact |
|---|---:|---:|---:|---|
| COLD_LOW | +0.124342 | +0.017061 | 0.502027 | Sliding |
| COLD_HIGH | +0.125243 | +0.011209 | 0.502973 | Sliding |
| HOT_LOW | −0.021396 | −0.123670 | 0.502027 | Sliding |
| HOT_HIGH | −0.032187 | −0.121554 | 0.502973 | Sliding |
| HOT_LIFT | 0 | 0 | 0 | Lifted by 5.879608 mm |

For each pair, the reference recovers the axial force and all three moments from the changes in downstream loads, including uplift, at both ends of every segment. It takes the larger bend factors across the pair and applies the same displacement stress equation as Piping. It evaluates the installed and operating-held sustained patterns separately. For HOT_HIGH to HOT_LIFT the E2 range is **13.240481 MPa** with installed supports and **24.293408 MPa** with the operating pattern held. The latter governs. The held calculation deliberately keeps the lifted seat inactive in SUS even when the pipe would settle back onto it.

The [regression](../crates/piping-stress/tests/pressure_rests.rs) checks all five conditions in both input orders against the [saved reference](../crates/piping-stress/tests/data/pressure_rests.json). It compares reactions to 10⁻⁸ kN, translations to 10⁻¹⁰ m and 30 edge ranges to 10⁻⁷ MPa. All six unequal-pressure pairs remain unverified even with every ratio below one. A separate control removes uplift and contrasts an equal-pressure pair with a pressure change.

These are independent static equilibria. They do not establish the friction history between conditions, a complete pressure-cycle stress or the applicability of the code equations. The test is outside the recorded V&V totals.

```sh
cargo run --release --locked -p piping-api --bin piping-cli -- --input docs/examples/pressure-rests.json
cargo test --locked -p piping-stress --test pressure_rests
python3 crates/piping-stress/tests/data/pressure_rests.py > /tmp/pressure_rests.json
diff -u crates/piping-stress/tests/data/pressure_rests.json /tmp/pressure_rests.json
```

## Two sliding rests over two heating and cooling cycles

The [friction test](../crates/piping-stress/tests/friction_rests.rs) uses two 5 m spans, a fixed end, μ = 0.3 and ΔT = 60 °C. Both rests slide on every nonzero increment. The normal reactions N₁ and N₂ come from the continuous beam under self-weight. The first span carries μ(N₁ + N₂) and the second carries μN₂. With span length L the offset from free thermal travel is μL(N₁ + 2N₂)/EA. Subtract it on heating and add it on cooling.

The tip reaches 7.19077 mm and retains 0.009233 mm on return. Runs with 4 and 16 steps per leg check each increment, both reversals, the peak node and contact counts. The rigid-support reference allows 0.1% for normal penalty compliance. Lift-off, partial stick and combined large rotations require separate cases.

## Transient motion

The [transient comparison](../crates/piping-stress/tests/response_spectrum.rs) applies a 1 kN tip step to an undamped 6 m water-filled cantilever. The analytical mass per length m includes fluid and metal. Over half the first period, compare each sample with the bending series for the retained pairs. Each frequency occurs in two transverse planes.

```text
cosh(b) cos(b) = −1
ω = b² √(EI/m) / L²
u_tip(t) / u_static = Σ 12 [1 − cos(ωt)] / b⁴
u_static = F L³ / (3 EI)
```

| Bending pairs | Max error, 64 steps | Max error, 512 steps | Upper bound on omitted tip response |
|---|---:|---:|---:|
| 1 | 0.03544% | 0.00054% | 5.8624% |
| 2 | 0.31242% | 0.00494% | 0.9192% |

All percentages use static tip travel. The first two columns include time integration and spatial discretization relative to the retained modes. The checks require error below 1% and 0.1% respectively, with improvement on refinement. The last column follows from 0 ≤ 1−cos ≤ 2 and the remaining static flexibility. It bounds omitted tip displacement for this step only. It does not bound local stress, reactions or general surge histories.

```sh
cargo test --release --locked -p piping-stress --test friction_rests --test response_spectrum
cargo run --release --locked -p piping-vv --bin vv-manual -- --out target/core3-vv.md --records target/core3-records
```

## Next comparisons

1. Match the two outstanding [CAESAR II Tutorial A](CAESAR_COMPARISON.md) comparisons using identical tee assumptions, load combinations and support states. Keep the original published comparison intact.
2. Obtain a pressure-cycle reference that separates pressure stress, pressure elongation and pressure-dependent bend flexibility. Retain the approval block until the full range is reviewed.
3. The [unequal-arm transient](CORE_3_BRANCHED_TRANSIENT.md#unequal-arms-with-modal-damping) covers both force and moment sensitivity with damping. Compare loading and unloading with changing contact and independent E/F data.
4. For rack flexibility, see the separate [braced rack investigation](STRUCTURAL_COUPLING.md#independent-3d-check-on-a-braced-rack).
