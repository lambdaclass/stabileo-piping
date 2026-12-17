# Core 3.0 | Transient loads on three radial arms

## Why compare reactions separately?

A displacement history can look stable while anchor forces still depend on the retained modes. The [three-arm reference](../crates/piping-stress/tests/response_spectrum.rs) gives almost the same peak travel with seven and sixteen modes. The peak anchor force grows by 19.4% between those runs. Even the direction of the change depends on which modes are retained.

The [transient solver](../crates/piping-stress/src/dynamics/transient.rs) now compares the peak **magnitude of the dynamic force at each support** from the full and reduced histories. For each basis, it first combines reactions belonging to the same pipe node at each midpoint, then takes the maximum Euclidean force norm over time. Both runs use the prescribed loads, the inertial correction at restrained degrees of freedom and their own damper forces.

A warning names the node, both peak forces in kN and both mode counts when their absolute difference exceeds the larger of 5% of the full peak and 0.000001 kN (1 mN). This is a diagnostic threshold. It leaves the stress verification flags and full support results unchanged. The reduced basis uses half the mode count, dropping additional modes to avoid cutting a repeated frequency. If that leaves no comparison basis, there is no sensitivity warning.

The check can miss a reversal at equal magnitude, a shift in peak time or a change in moment alone. Two different mode counts can also retain the same participating modes. A quiet check cannot establish convergence.

## Reference model

Three identical 6 m DN150 Schedule 40 arms meet at a rigid joint in the XY plane, 120° apart. The outer ends are anchored. Each arm has twelve equal spans. A 1 kN upward step acts on the joint from rest, with no damping or internal pressure. The test disables tee factors for this ideal rigid junction. It examines dynamic increments separately from dead weight.

The analytical model uses OD 168.3 mm, wall 7.11 mm, E = 202.28 GPa, steel density 7850 kg/m³ and water density 998.2 kg/m³. Let m be mass per length including water, I the metal second moment of area, Z the section modulus and L the arm length.

Symmetry fixes the joint orientation and splits the load equally. Each arm bends like a beam clamped at x = 0 and guided at x = L. Its unloaded modes have zero slope and zero shear at the joint. With ξ = bx/L, the mode shape and frequency are

```text
tan b = −tanh b
σ = (sinh b + sin b) / (cosh b − cos b)
φ(x) = cosh ξ − cos ξ − σ (sinh ξ − sin ξ)
ω = (b/L)² √(EI/m)
```

The first three roots are 2.3650203724, 5.4978039190 and 8.6393798287. For this normalization the integral of φ² is L. The analytical solution uses roots and material data independently of the solver eigenvectors and frequencies. Per mode, for total applied force F,

```text
q(t) = F φ(L) [1 − cos(ωt)] / (3 m L ω²)
uz(x,t) = φ(x) q(t)
Fz(0,t) = −2 EI σ (b/L)³ q(t)
M(0,t) = 2 EI (b/L)² q(t)
```

Sum the contributions before finding peaks. For an arm pointing outward along (x,y,0), project the anchor reaction moment onto (y,−x,0). The moment in the support result occurs at peak force, while the stress envelope uses the maximum absolute anchor bending moment over the sample grid divided by Z.

## Reproduce

```sh
cargo test --release --locked --offline -p piping-stress --test response_spectrum branched -- --nocapture
cargo test --release --locked --offline -p piping-stress --lib dynamics::transient
```

Run to half the analytical fundamental period, 0.08992633 s. The three symmetric modes appear at positions 1, 7 and 13 of this particular 3D spectrum. The other retained modes have zero projection onto the symmetric load. The sixteen-mode comparison retains eight modes in the reduced basis and therefore captures the effect of adding the third symmetric mode.

| Modes | Steps | Peak motion (mm) | Anchor Fz (kN) | Simultaneous M (kN·m) | Anchor dynamic stress (MPa) |
|---:|---:|---:|---:|---:|---:|
| 1 | 192 | 4.898510 | −0.879548 | 2.271404 | 16.314454 |
| 1 | 1536 | 4.898510 | −0.879578 | 2.271479 | 16.314454 |
| 7 | 192 | 5.001507 | −0.751440 | 1.950295 | 14.567836 |
| 7 | 1536 | 5.001059 | −0.751312 | 1.953419 | 14.581688 |
| 16 | 192 | 5.022744 | −0.891504 | 2.096741 | 15.439136 |
| 16 | 1536 | 5.022715 | −0.897202 | 2.099634 | 15.378318 |

Each solution is compared with its **own retained analytical series**. With 1536 steps and three participating modes, the analytical anchor shear is −0.897780 kN. The test checks all three anchors. To allow for finite-element and midpoint errors, force, moment and stress tolerances are 1% at 192 steps and 0.2% at 1536. The force peak can shift one interval. The maximum error across the displacement history is limited to 0.3% and 0.03% of analytical peak travel respectively and must decrease on refinement. The highest participating frequency is checked to 0.1%.

These tolerances assess the retained linear equations on this fixture. High modes omitted from both solutions can still affect force peaks. This study uses prescribed thrust and an idealized symmetric junction. Actual fluid feedback, fitting flexibility, changing support contact and asymmetric industrial networks require further evidence.
