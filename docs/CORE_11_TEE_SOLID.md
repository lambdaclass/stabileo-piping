# Flexible equal tee | Wall contact in Rust and WASM

The [horizontal pressure tee](examples/pressure-tee.json) has a 1 m inlet from the
clamp at N1 to N2, a further 1 m along +X to N3 and a 1 m branch along +Y to
N4. On the finest mesh, a uniform 1 MPa pressure increment moves the **free**
N3 ring by +147.55 µm in Y. The [rigid-junction model](CORE_11_VALIDATION.md#rigid-tee-comparison)
gives effectively zero in that direction. This difference exists before
introducing support friction. The [contact comparison](#support-reactions) below finds opposite signs of friction at N4.

## Application model

In **Pressure cycle → 3D wall contact**, branched networks default to
**Flexible tees**. The API uses `reviewPressureCycle` with `wallContact: true`.
Select **Rigid tees** or supply `wallTeeModel: "rigid"` for the earlier
comparison. Both modes retain the original beam history and design checks.

The [solid mesh](../crates/piping-stress/src/pressure_cycle/wall/solid/mod.rs)
follows the actual pipe tree. It joins only ports with the same network node.
The run and branch share all displacement components along the seam. The
angular grid may twist between successive junctions in different planes.
The cross-section uses 28 sectors and two layers through the wall. The
15 graded intervals next to each tee concentrate nodes near the seam. A
straight 1 m arm in the DN150 example has another 16 intervals. The three
arms together use 5,208 bricks. The mesh stops with an explicit error if
there is insufficient straight length or more than 20,000 bricks.

[Twenty-node bricks](../crates/piping-stress/src/pressure_cycle/wall/solid/brick.rs)
use 2 × 2 × 2 volume quadrature and 3 × 3 surface quadrature. Pressure acts
on the actual bore faces with closed-end thrust at the outlets. The anchor
clamps the inlet. No internal caps or rigid junction constraints are present.
The [frontal solver](../crates/piping-stress/src/pressure_cycle/wall/solid/front.rs)
eliminates each displacement after the last incident brick. For load columns
F and stiffness K it forms the work matrix Fᵀ K⁻¹ F by condensation. The
contact solver uses the resulting compliance, gravity and pressure columns.
It never loads reference data. A nonpositive pivot, invalid volume Jacobian
or nonconforming ring stops the calculation.

## Geometry and loading

The [generator](../crates/piping-stress/tests/data/ccx_flexible_tee.py) models
an unreinforced intersection of two cylindrical tubes with a 168.3 mm OD
and 7.11 mm wall. The solid occupies the union of the outer cylinders minus
the union of both bores. All tube sectors share nodes along their interfaces.
There are no rigid links, tie equations or interior caps. For local coordinates
centred at N2 and any radius through the wall, the two cylinder surfaces meet
at y = |x| on the branch side. The rear halves of the two run sectors meet at
x = 0. At each interface all four corner and four midside nodes of each
quadratic face are shared. The generator checks face incidence and boundary
counts. The first half of the axial elements spans the region between the seam
and the section 200 mm from N2, graded towards the seam.

CalculiX 2.24 solves eight independent static load cases on C3D20R bricks.
Only the N1 annulus is clamped. The material is isotropic, with E = 200 GPa
and ν = 0.30. The [stored fields](../crates/piping-stress/tests/data/ccx_flexible_tee.json)
use N3 XYZ followed by N4 XYZ. Each array triple contains the following quantities.

* **H** is the 6 × 6 compliance in m/kN from six +1 kN ring loads. Forces
  are distributed equally over bore and OD ring nodes, with the same weights
  for averaging displacements.
* **g** is the displacement in m under gravity along −Z. As in the other
  wall studies, the steel density includes the straight-tube contents mass
  distributed through the wall. The cut intersection removes some material.
  This effective density approximates the contents distribution at the tee.
* **p** is the free displacement in m/MPa. The bore receives 1,000 kPa and
  each of the three external annuli receives an outward traction of 1,000 kPa
  multiplied by the bore-to-metal area ratio. For a pressure P in MPa and
  forces F in kN, the resulting ring motion is g + P p + H F.

## Mesh checks

| Key | Axial per arm × circumferential × through wall | Bricks | Nodes | N3 Y from 1 MPa (µm) | N4 X from 1 MPa (µm) |
|---|---|---:|---:|---:|---:|
| 16 | 16 × 24 × 1 | 1,152 | 8,241 | +145.370 | −65.277 |
| 24 | 24 × 36 × 2 | 5,184 | 28,939 | +147.630 | −66.463 |
| 32 | 32 × 48 × 2 | 9,216 | 51,259 | +147.550 | −66.421 |
| 24x3 | 24 × 36 × 3 | 7,776 | 39,467 | +147.686 | −66.494 |

For each field, divide its largest absolute entry change by the largest
absolute entry in the second mesh. The two refinements of mesh 24 check
different discretization directions against the 0.2% field criterion used
in the rigid study.

| Mesh comparison | H | g | p |
|---|---:|---:|---:|
| 16 → 32, all directions | 0.33637% | 0.02188% | 1.47722% |
| 24 → 32, axial and circumferential | 0.02277% | 0.00870% | 0.05414% |
| 24 → 24x3, thickness alone | 0.00964% | 0.00506% | 0.03779% |

The one-layer comparison exceeds 0.2% for compliance and pressure. Both
refinements of the two-layer mesh stay below 0.2%. These changes measure
sensitivity of global ring responses. They give no bound on local stress.

The largest reciprocity discrepancy before symmetrization was
8.34 × 10⁻¹² m/kN rounded up. The symmetric matrices were positive definite.
Reflection across Z = 0 decouples in-plane from out-of-plane loading, which
the script checks for H, g and p.

The generator sums clamp forces and moments about N1 against the prescribed
loads. CalculiX reports internal nodal forces, so the check accounts for
traction on the clamped cap and the clamp plane's share of gravity. For a
filled tee with radius r and three 1 m arms the analytic volume is
3πr² · 1 m − 8r³/3. The first moment in Y is πr² · (1 m)²/2 − 3πr⁴/8.
Subtracting bore values from OD values gives the wall volume and first
moment. On mesh 32, every imbalance was below 0.012 N or 0.00081 N·m.
Across all four meshes the corresponding maxima were below 0.183 N and
0.0131 N·m. These residuals include geometric approximation of the section
and rounding in the force tables.

## Support reactions

The [contact replay](../crates/piping-stress/tests/data/validate_flexible_tee.py)
applies the two seat laws to the solid fields outside CalculiX. The inlet clamp,
pressure cycle, friction coefficients (0.30 at N3 and 0.25 at N4), 2 m support
distances and slip convention match the rigid study. Both cycles go from
0.1 to 8 MPa and back. The uniform comparisons use active-set enumeration on
the same output grid. Adaptive results are compared at the requested pressures
against a replay with 4,096 intervals per leg. Of 16,385 densely spaced steps,
the projection solver needed active-set enumeration at 11, 5 and 9 steps on
meshes 24, 24x3 and 32 respectively. Each retry retained the previous slip.

Across all three grids the two flexible mesh refinements preserved every
sampled state. The largest component changes were 0.227 N for 24 to 32 and
0.139 N for 24 to 24x3, rounded up. All seats stayed closed.

**The rigid junction fails the flexible comparison.** The table compares the
explicit rigid option in the web solver with CalculiX mesh 32. Each row covers both seats over two cycles.
The largest discrepancy is always the global Y force on the pipe at N4,
on the first increment. The two rightmost force columns give signed values
at that instant. Neither mesh refinement nor pressure refinement explains
the reversal.

| History | Intervals per leg | Seat samples | Max normal difference (N) | Rigid Fy (N) | Flexible Fy (N) | State mismatches |
|---|---:|---:|---:|---:|---:|---:|
| Uniform | 16 | 130 | 18.19 | −58.63 | +58.56 | 0 |
| Uniform | 32 | 258 | 18.19 | −60.80 | +58.72 | 3 |
| Adaptive | 16 | 130 | 18.19 | −57.76 | +58.09 | 0 |
| Adaptive | 32 | 258 | 18.19 | −60.68 | +58.62 | 3 |

At 32 intervals per leg the first increment ends at 0.346875 MPa. At steps
33, 65 and 97 the rigid model reports sticking at N4 while the flexible
one reports sliding. The criteria from the [rigid comparison](CORE_11_VALIDATION.md#rigid-tee-comparison)
require matching states, at most 5 N per component, at most 0.5 µm opening
difference and less than 1 N normal difference for adaptive results.
The wall diagnostic cannot supply design loads for a flexible tee.

## Comparison of the production wall with CalculiX

The [additional meshes](../crates/piping-stress/tests/data/ccx_flexible_header.py)
turn the branch into the inclined (0, 0.6, 0.8) direction, reverse it and
change the run and branch lengths to 1.25 m and 0.75 m, or join two tees at
an intermediate section. The double tee has 16,512 reference bricks, a free
outlet and two supported branches. Single tees have 9,216 reference bricks.
The separate [contact calculation](../crates/piping-stress/tests/data/validate_flexible_tee.py)
enumerates active sets on the uniform grid and uses 4,096 intervals per leg
for the adaptive comparison. Both use two cycles and compare at 16 and 32
output increments per leg, including the initial state. Each case contributes
388 support samples per method.

The fixed comparison cases were used to study mesh resolution. The first
20-sector grid with nine intervals at the seam missed states and differed by
up to 1.39 µm in opening. A 28-sector trial with 16 intervals at the seam
still differed from the reference at N4 on step 103 of the 8 MPa inclined
case. The difference between the friction limit and the computed shear
magnitude there was 0.053 N. The 15-interval grid reduced the relative
difference in the inclined free pressure response from 0.025% to 0.009%.
Mesh changes need not improve every quantity monotonically.

The fixed comparisons matched all 1,940 support states on each path.
The table gives maxima over both output grids, in global coordinates.

| Case | Peak (MPa) | Uniform component (N) | Adaptive component (N) | Adaptive normal (N) | Max opening difference, either method (µm) |
|---|---:|---:|---:|---:|---:|
| Horizontal | 8 | 0.00964 | 0.36908 | 0.00502 | 0 |
| Unequal arm lengths | 8 | 0.00930 | 0.47816 | 0.00930 | 0 |
| Inclined | 8 | 0.03402 | 0.53042 | 0.53042 | 0.23634 |
| Inclined with lift | 12 | 0.02321 | 0.47996 | 0.47996 | 0.15776 |
| Double tee | 8 | 0.05652 | 0.44118 | 0.05176 | 0 |

**The additional mesh check failed.** After selecting the production grid,
the inclined cases were repeated with a finer independent CalculiX mesh
(40 × 56 × 2, 13,440 bricks). At 8 MPa peak, N4 changes from sliding to
sticking at steps 39 and 103 on the adaptive 32-increment grid. Both
CalculiX meshes disagree at those same samples in the dense replay.
The largest opening difference between the application and the finer
reference is 0.533 µm at 8 MPa and 0.774 µm at 12 MPa, above the 0.5 µm
target. The two CalculiX meshes themselves differ by up to 0.880 µm.
No force component differs from the finer reference by more than 0.435 N.
Agreement with the fixed examples does not establish mesh convergence.
The wall remains a contact diagnostic with no approval or load transfer.

## Reproduction

From the repository root, set `CCX` to the path to CalculiX 2.24 and use
Python 3 with NumPy and SciPy installed.

```sh
export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=2 VECLIB_MAXIMUM_THREADS=1
D=crates/piping-stress/tests/data
OUT=$(mktemp -d)
python3 -B -W error "$D/ccx_flexible_tee.py" "$CCX" "$OUT"
python3 -B -W error "$D/ccx_flexible_header.py" "$CCX" "$OUT"
```

The first script checks the example fingerprint, writes decks, tables and fields
under the specified output directory and compares the results with the
stored fields. The comparison uses an absolute tolerance of 10⁻¹⁰ in each
field's units plus 10⁻⁵ relative. Add `--recheck` to reuse the generated
tables after checking their input decks against the generator.

With the current web engine rebuilt, replay the stored elastic fields
independently of the mesh generation step.

```sh
D=crates/piping-stress/tests/data
OUT=$(mktemp -d)
(cd web && npm run build:wasm)
node experimental/pressure-review/validate_branch.mjs "$OUT"
python3 -B -W error "$D/validate_flexible_tee.py" "$OUT"
```

To replay newly generated fields, add `--fields /path/to/ccx_flexible_tee.json`
and `--header-fields /path/to/ccx_flexible_header.json` using the files
from the mesh generation directory. The script first checks
each field against the stored reference and then uses the new values.

The default command checks the horizontal reference meshes and the flexible
model against the fixed comparison set. It returns 1 if the horizontal
reference check fails and 3 if the production wall fails that set. All
runs report the additional inclined refinement separately in `refined_ok`.
Add `--require-refined` for a strict check including that mesh (exit 4 on
disagreement). Add `--require-rigid` to
require the rigid solver to reproduce the flexible reference as well.
The current case gives `references_ok: true`, `rigid_ok: false` and exit 2
with that option.

## Scope

This is a sharp cylindrical intersection with a continuous elastic wall.
It omits weld geometry, reinforcement, forming thickness, plasticity,
pressure stiffening, local bearing and the geometry of a manufactured tee.
The rigid reference also retains overlapping tube material up to the axis
intersection. The comparison changes both the joint kinematics and the
material distribution. Do not interpret it as an isolated flexibility
factor or use the re-entrant corner stresses for design. No plant data
enter this numerical check.
