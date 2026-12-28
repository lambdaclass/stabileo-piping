# Signed axial reactions at two fixed ends

A uniform bar isolates wave travel, modal truncation, the spatial mesh, time integration and load sampling. The short test shares the DN 100 input builder with the CalculiX tests. Its references are analytical and use no CalculiX output. This test does not enter the industrial validation count.

## Reproduce from the repository root

```sh
python3 -B experimental/transient-review/verify_axial.py
cargo test --offline -p piping-stress --test calculix_references axial_pulse
PIPING_AXIAL_TRACE=1 cargo test --offline --release -p piping-stress --test calculix_references axial_pulse -- --nocapture > /tmp/axial.log
python3 -B experimental/transient-review/verify_axial.py --trace /tmp/axial.log --html /tmp/axial.html
```

The first command computes the references independently. The short Rust test runs 8 modes at 64 steps per transit. The trace covers all six combinations. The last command checks both clocks, frequencies and each signed sample against the independent recurrence before writing an offline chart. Select either support or N31. **Before arrival** locates the largest absolute reaction strictly before arrival. **Max |Δ|** finds the largest absolute simultaneous difference. The cursor and arrow keys read both values at the same time.

## Physical model

A 4 m uniform fixed–fixed rod has OD 114.3 mm and wall thickness 6.02 mm. E = 200 GPa, steel density 7850 kg/m³, liquid density 998.2 kg/m³, with no relative motion of the contained mass. No pressure, thermal action, damping or support motion enters the dynamic contrast. The line is drawn with 80 equal pipes along global X. Each interior node is restrained only in the five nonaxial DOFs. This removes bending doublets and torsion while leaving the longitudinal initial-boundary value problem unchanged. The nominal modal sweep then contains 4, 8 or 16 distinct axial modes. Y and Z mass participation warnings are expected with both directions locked. One computes dynamic increments only.

Let μ denote total mass per length and A the metal area. The axial wave speed c = √(EA/μ) is 4107.6582 m/s. The end-to-end transit τ = L/c is 0.97379085 ms. At α = 3/8 of the length from the left, N31 sees +X force F piecewise linear through 0, +80, 0, −40, 0 N at dimensionless times T=t/τ of 0, 0.5, 1, 1.5, 2. The load stays zero through T = 4. Reactions act on the pipe, positive in +X. First arrivals are at 0.36517157 and 0.60861928 ms respectively. With either 64 or 256 steps per transit every change of slope of a reflected force is on a step edge. Its midpoint is exactly the interval mean. Translation is measured at step ends.

## Two independent continuum solutions

With X=x/L and U=EA·u/L, the dimensionless equation is U_TT−U_XX = F(T) δ(X−α). Both ends and both initial fields are zero. Define J as the primitive of F starting at zero, with F and J vanishing for negative arguments. The odd-extension solution at the source and the two support reactions are

```
U(α,T) = ½ Σ[j in Z] (J(T−|2j|) − J(T−|2j−2α|))
R(d,T) = Σ[j≥0] (F(T−2j−2+d) − F(T−2j−d))
d = α for the left end and 1−α for the right end.
```

The signs follow from −U_X(0,T) at the left and +U_X(1,T) at the right. The independent sine expansion at k = nπ gives

```
q_n(T) = 2 sin(kα)/k² [ F(T) − Σ[j≤T] Δs_j sin(k(T−j))/k ]
```

where j denotes a knot and Δs_j its slope jump. Subtracting the instantaneous triangular static solution leaves only sums of cos(nπx)/(nπ)² and sin(nπx)/(nπ)³. On 0≤x<2 these equal 1/6−x/2+x²/4 and x/6−x²/4+x³/12, repeated every two units. The Python checker uses those polynomials and exact fractions. It found equality across all 2,049 clock edges and midpoints with no truncation or numerical tolerances.

## Discrete diagnostic

For N = 80 linear uniform elements and consistent mass, the sine eigenvector has phase θ=nπ/N. Its squared dimensionless frequency is 6N²(1−cos θ)/(2+cos θ) and load coefficient 6 sin(nπα)/(2+cos θ). The closed response of a trapezoidal step under a ramp follows by replacing the homogeneous phase increment with 2 atan(ΩΔT/2) and keeping the continuous particular ramp. For the boundary reaction one must include the inertia row. Left force per mode is sin θ times (−N q + q″/(6N)). The right force equals this times (−1)^(n+1). Both q and q″ use the interval endpoint average.

The Python calculation compares successive representations. First truncate the exact sine expansion and observe the forces at the interval midpoint. Then average the endpoint forces of that truncated expansion. Next substitute the finite element eigenpairs with continuous time. Finally apply the trapezoidal step. The maxima of these differences can occur at different times. They do not add. Every eighth mode has a node at the load, so modes 8 and 16 are retained but receive zero exact forcing.

## Recorded results

Each error is the largest simultaneous absolute engine difference divided by the sampled continuum peak of that channel. Reaction peaks were 99.375 N and 99.84375 N on the coarse and fine clocks. The N31 peak was 0.2581 µm. The last two columns are the largest absolute engine reactions before arrival, when the continuum value is zero.

| Steps per transit | Modes | Error N1 | Error N81 | Error Ux N31 | Early N1 (N) | Early N81 (N) |
|---:|---:|---:|---:|---:|---:|---:|
|64|4|7.09%|8.07%|6.25%|3.098|8.015|
|64|8|5.15%|3.37%|3.80%|4.846|3.146|
|64|16|3.40%|3.90%|1.85%|1.631|1.085|
|256|4|7.85%|8.38%|6.26%|3.138|8.367|
|256|8|5.35%|4.08%|3.80%|5.297|3.416|
|256|16|2.46%|2.75%|1.86%|2.017|1.287|

On the fine clock with four modes, N81 read −8.367 N at 0.606717 ms before the first front at 0.608619 ms. X mass participation was already 90.06%. Every support comparison required review. The coarse clock also produced a stress time-step warning for 8 and 16 modes. The complete engine warnings are available in each chart view.

At 16 modes the N81 time integration difference fell from 4.13% to 0.52% when the time step decreased fourfold. The mesh difference at those same modes reached 2.44% on the fine clock. Smaller steps alone cannot address all sources of error.

For the *same discrete problem*, the largest engine difference from the Python recurrence was below 1.2 × 10⁻¹² of the continuum channel peak. The numerical regression check uses the square root of binary64 machine epsilon for equivalent calculations only. It supplies no accuracy criterion for physical loads. Swapping supports, reversing the N1 sign, scaling N1 or the displacement by 1000, and averaging successive N1 samples to introduce a half-step shift each broke the recurrence check on all six traces. These mutations act on copies of the readings.

The fixture excludes bending, torsion, unrestrained lateral motion, damping, fluid transients and support flexibility. It cannot bound the errors in the [spatial pulse](SPATIAL_PULSE.md) or authorize load transfer.
