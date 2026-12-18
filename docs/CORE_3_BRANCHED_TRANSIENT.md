# Core 3.0 | Transient loads on three radial arms

## Why compare reactions separately?

A displacement history can look stable while anchor forces still depend on the retained modes. The [three-arm reference](../crates/piping-stress/tests/response_spectrum.rs) gives almost the same peak travel with seven and sixteen modes. The peak anchor force grows by 19.4% between those runs. Even the direction of the change depends on which modes are retained.

The [transient solver](../crates/piping-stress/src/dynamics/transient.rs) combines reactions belonging to each pipe node at every interval midpoint. It retains two simultaneous sets of signed components per support. One occurs at the largest force norm and the other at the largest moment norm. Both include the inertial correction at restrained degrees of freedom, prescribed loads and the device forces from that basis. Neither includes sustained loads.

The smaller basis uses half the retained modes, dropping additional modes to avoid splitting a repeated frequency. Both integrations use the same spatial mesh. A separate run with fewer requested modes may generate a different mesh.

A support gets a warning when either absolute change in peak magnitude exceeds 5% of its full peak and the corresponding floor of 0.000001 kN or 0.000001 kN·m. The [API](surge-time-history.md) reports both flags separately from stress verification. No comparison is possible if the reduced basis is empty. Equal magnitudes can hide changes in direction or peak time. The [Core 5.0 check](CORE_5_REACTION_HISTORY.md) also flags differences in signed vectors at the same time. A quiet comparison cannot establish convergence.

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

These tolerances assess the retained linear equations on this fixture. High modes omitted from both solutions can still affect force peaks. This study uses prescribed thrust and an idealized symmetric junction. Fluid feedback, fitting flexibility and changing support contact require separate checks.

## Unequal arms with modal damping

The [independent reference](../crates/piping-stress/tests/data/asymmetric_arms.py) keeps the same steel, water, arm directions and rigid junction. The lengths are 4.5, 6 and 7.5 m. The step is +1 kN along Z at the junction for 0.24 s. Each mode has 3.5% viscous damping. There are no discrete dampers in this reference.

The NumPy model retains only vertical translation and both horizontal rotations. Each arm uses cubic Hermite bending, linear twist, consistent mass and four-point Gauss integration. The torsional inertia per length is m × 2I/A. A dense symmetric eigenproblem gives unit-mass modes. For each retained mode with frequency ω, modal load P and damping ratio ζ, the step solution from rest is

```text
ωd = ω √(1 − ζ²)
q  = P/ω² [1 − exp(−ζωt) (cos ωdt + ζω/ωd sin ωdt)]
R  = (K Φ)r q + (M Φ)r (P − ω²q)
```

The subscript r selects restrained rows. The reaction expression includes the continuation of modal damping to the restrained equations through the mass matrix. Sum signed modal contributions first. Search for the two peaks separately. The in-plane modes of the 3D model have zero projection on this load. The first 8 and 16 modes therefore correspond to 4 and 9 out-of-plane modes in the reference.

The generator compares 24 and 48 elements per arm before emitting the finer [reference values](../crates/piping-stress/tests/data/asymmetric_arms.json). The time grid for the exact solution has 9,600 intervals. Each row below uses nine participating modes. Components refer to the force and moment exerted on the pipe.

| Anchor | Peak | Time (s) | Fz (kN) | Mx (kN·m) | My (kN·m) |
|---|---|---:|---:|---:|---:|
| N13 | Force | 0.069275 | −0.932162 | +0.132985 | −2.161892 |
| N13 | Moment | 0.077100 | −0.866417 | +0.159497 | −2.187675 |
| N25 | Force | 0.097400 | −0.796924 | +1.704045 | +0.766292 |
| N25 | Moment | 0.097300 | −0.796892 | +1.704196 | +0.766057 |
| N37 | Force | 0.092575 | −0.635423 | −1.560033 | +0.805757 |
| N37 | Moment | 0.091175 | −0.628534 | −1.564591 | +0.809112 |

The Rust test uses 12 spans per arm and 1,200 and 4,800 integration steps for each mode count. It checks participating frequencies within 0.1%, Fz and the horizontal moment vector within 1% and 0.5% respectively on the coarse and fine grids, and peak times within one interval plus 50 µs. The maximum travel error at 25 common times must stay below 0.01% of peak reference travel and decrease on refinement. A separate +5 kN step directly at anchor N13 changes the baseline reaction without exciting the frame. Only the moment exceeds the sensitivity threshold there. A one-mode control requires an empty comparison.

```sh
cargo test --release --locked -p piping-stress --test response_spectrum asymmetric_damped_arms
python3 crates/piping-stress/tests/data/asymmetric_arms.py > /tmp/asymmetric_arms.json
diff -u crates/piping-stress/tests/data/asymmetric_arms.json /tmp/asymmetric_arms.json
```

Python and NumPy are needed only for regeneration. Numerical libraries can differ in their last digits. These regression checks are separate from the frozen V&V totals. They test a single linear network under prescribed mechanical loading. Hydraulic feedback, independent device damping data and industrial models remain open.

## Two viscous dampers with velocity deadbands

The [device reference](../crates/piping-stress/tests/data/damper_arms.py) adds two grounded dampers to the unequal arms above. N1 acts along +Z with c = 5,000 N·s/m and a 6 mm/s deadband. N31, halfway along the third arm, acts along −Z with c = 12,000 N·s/m and a 2 mm/s deadband. Both respond to the same vertical step. Each axis is normalized before projecting velocity or applying force.

The independent calculation uses the NumPy frame above and integrates displacement, velocity and dissipated energy with explicit fourth-order Runge–Kutta. At each stage it projects velocity along the device axis, subtracts the part inside the deadband and applies the opposing force. Dissipated power is −Fv. A separate balance requires applied work to equal the sum of kinetic energy, strain energy, modal losses and device losses within 10⁻⁸ J. The generator checks 24 spans per arm and 14,400 time intervals against 48 spans and 28,800 intervals. It requires agreement within 0.01 N for force, 20 µs for peak time and 10⁻⁵ J for work. [Stored values](../crates/piping-stress/tests/data/damper_arms.json) use the finer calculation.

| 3D modes | Node | Signed force at largest magnitude (N) | Time (s) | Dissipated energy (J) |
|---:|---|---:|---:|---:|
| 8 | N1 | −212.7763 | 0.025592 | 0.447833 |
| 16 | N1 | −224.3742 | 0.030417 | 0.452459 |
| 8 | N31 | +332.4953 | 0.049525 | 0.494308 |
| 16 | N31 | +348.5942 | 0.045217 | 0.493517 |

At N1 the magnitude changes by 5.17% of the 16-mode peak, triggering a review. At N31 the change is 4.62%. This distinction is independent of the stress verdict. Both peak times shift.

The Rust test checks 48 aligned midpoint forces for each device and each basis. Maximum absolute trace error divided by the reference peak must decrease from 1,200 to 3,600 intervals and stay below 0.1% and 0.05% respectively. Peak magnitude and work must agree within 0.05% and 0.01% respectively. Peak times must agree within one integration interval plus 50 µs. A separate 8-mode run checks the reduced solution. One mode alone cannot provide a comparison.

```sh
cargo test --release --locked -p piping-stress --test response_spectrum asymmetric_device -- --nocapture
python3 -B crates/piping-stress/tests/data/damper_arms.py > /tmp/damper_arms.json
diff -u crates/piping-stress/tests/data/damper_arms.json /tmp/damper_arms.json
```

These synthetic forces test the specified constitutive law and the retained modes. They provide no measured device calibration, qualification under cyclic heating, or two-way hydraulic feedback. The reference is separate from the published V&V totals.
