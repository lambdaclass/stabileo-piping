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
3. Extend the [three-arm transient](CORE_3_BRANCHED_TRANSIENT.md) to asymmetric systems. The new diagnostic flags changes in peak support force magnitude separately from stress utilization. Compare loading and unloading with changing contact and independent E/F data.
4. For rack flexibility, see the separate [three-attachment investigation](STRUCTURAL_COUPLING.md).
