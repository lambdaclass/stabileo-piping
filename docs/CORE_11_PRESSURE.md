# Core 11 | Local wall refinement and pressure increments

On the [two-elbow riser](examples/pressure-bend.json), the peak absolute difference in lower-seat reaction between two wall meshes on the same pressure grid can be far smaller than the difference from changing the grid itself. The comparison below separates these effects. It uses two pressure excursions from 0.1 to 8 MPa and back. Both start from the same 0.1 MPa load level, with friction memory carried through the reversal and between excursions.

**3D wall contact** adds a separate history in the [pressure review](CORE_11_VALIDATION.md#wall-contact-in-the-application). The beam calculation, design checks and load transfer criteria remain unchanged. No measured seat loads were available. The [CalculiX comparison](CORE_11_VALIDATION.md) found that the beam misses both force targets even with the prescribed turn at the nominal radius.

[Study](../crates/piping-stress/tests/data/riser_contact.py) · [Controls](../crates/piping-stress/tests/data/test_riser_contact.py) · [Previous wall comparison](CORE_10_PRESSURE.md#wall-discretization)

## Running 3D wall contact

For a guided run open **Model → Examples → Pressure cycles · 3D wall**.
The five examples load model inputs and run the current browser solver from
LOW to HIGH and back twice at 16 increments per leg. The cursor opens on N3
at peak pressure for the inclined tee, N4 at step 1 for the horizontal tee,
N6 at step 18 for the double tee,
N2 at step 1 for the two-elbow riser and N5 at step 29 for the three-rest riser.
The last two examples illustrate the lower reaction and reseating respectively.

In Structural review, select **Pressure cycle**, enable **3D wall contact** and run the cycle. Alternatively send `wallContact: true` with `reviewPressureCycle`. Choose the support and force or opening. **Largest difference** locates the largest absolute difference at a shared sample over the full history. The wall and beam plots share the same step. **Export wall CSV** uses kN, m and Pa and includes the friction vector. JSON keeps the wall history in `wallContactStudy`. The base CSV, beam stresses, motion and playback retain their original meaning. Any supplied bend rotation belongs to a third, independent calculation.

The [Rust model](../crates/piping-stress/src/pressure_cycle/wall/mod.rs) accepts a directed tree of bare catalog pipes of the same section and material, clamped at the inlet, with one to eight vertical rests and all other nodes free. A single chain may have generated smooth elbows with positive tangent lengths. Branched trees require straight runs and unsupported right-angle tees with a collinear pair of arms. All outlets carry closed-end pressure thrust. Both temperatures must equal installation temperature. Density is constant. Nodal loads, prescribed motion, stress overrides, equipment and insulation are excluded. A request outside the domain, a nonpositive stiffness pivot, failed physical spring check or failed convergence returns an error. No wall result is inferred from the beam.

Select **Adaptive vs uniform** to isolate pressure stepping, **Adaptive vs beam** to compare contact models, or **Wall vs beam** for the original uniform comparison. The first curve is solid and the second dashed. The signed difference always subtracts the second reading from the first. Click a contact band to select that support and jump to the first saved step in the band. The stripes mark sampled open states. The actual instant of opening can fall between samples.

The [three-rest example](examples/pressure-three-rests.json) places N6 halfway up the vertical leg. Try LOW to HIGH with 16 increments per leg and two cycles. N2 first opens at sample 27 and N5 regains contact at sample 29. Compare N6 at steps 1 and 33 to see the effect of friction history. The adaptive CSV exports the displayed wall samples with a separate filename and scope. The full JSON includes solver counts per output interval under `wallContactStudy.adaptive`.

### Branched lines

Open the [horizontal tee](examples/pressure-tee.json), [inclined tee](examples/pressure-tee-lift.json) or [two-tee header](examples/pressure-double-tee.json). Select LOW to HIGH and two cycles at 16 increments per leg. Select **Adaptive vs beam**. Each support card shows the simultaneous wall reaction in newtons. The arrow represents friction on the pipe in global XY relative to the current friction limit at that support. The dashed circle represents the limit. Click a card to follow that support without changing the pressure step.

**Flexible tees** is the default for branched wall studies. The [solid solver](../crates/piping-stress/src/pressure_cycle/wall/solid/mod.rs) builds a continuous elastic wall on the incoming network. The three arms share displacement degrees of freedom at the intersection. There are no interior caps. The solver computes the response to load at each rest, gravity and closed-end pressure, then runs the uniform and adaptive friction histories. It does not read the CalculiX comparison files.

On the inclined tee the flexible wall shows N3 open at steps 5–28 on the first cycle. At 12 MPa (step 16) it predicts a 0.899 mm gap at N3 while N4 carries 340.29 N. Select **Rigid tees** and rerun to see N4 open instead. On the horizontal tee the adaptive Y friction at N4 at step 1 changes from −57.76 N with the rigid connection to +58.11 N with the flexible one. Changing the selector clears the previous result. The API option is `wallTeeModel: "flexible"` or `wallTeeModel: "rigid"`, only with `wallContact: true`. A failed solid calculation returns an error. Both wall CSV exports identify the model and junctions. JSON lists their IDs under `wallContactStudy.flexibleTeeNodes` and `rigidTeeNodes`. The solid path reports the brick count as `elements` and includes `solidMesh`. Harmonic paths report their axial count and `harmonicOrder`.

At a [rigid tee](../crates/piping-stress/src/pressure_cycle/wall/branch.rs) the three end rings share the translation and infinitesimal rotation of the centreline intersection. Each ring displacement is t + θ × r. Each outgoing tube contributes its clamped elastic response. Descendant weight and unit support loads transfer to the parent with their moments about the joint. The inlet and outlet thrusts balance each straight tube’s internal pressure. The contact penalty uses the shortest distance along the tree to another support or the clamp.

The [rigid control](CORE_11_VALIDATION.md#rigid-tee-comparison) uses the same three-ring constraint. The tubes extend to the intersection without cutback or extra fitting mass. The model excludes local branch flexibility, welds, reinforcement and fitting stresses. In the [continuous solid tee](CORE_11_TEE_SOLID.md#support-reactions), N4 friction reverses direction relative to the rigid prediction and the sampled states differ three times on the 32-increment grid. Use this diagnostic only for comparing contact histories. The panel, JSON warnings and both wall CSV files flag the limitation.

### Wall mesh and contact integration

On flexible tees the solver meshes the whole tree with 20-node bricks, 28 sectors and two radial layers. At each incident end 15 graded intervals extend up to 2.4 outer radii along the tube, limited to the space available. The remaining intervals are at most 0.6 outer radii long. Two adjacent tees split the available length if their graded zones would overlap. Each zone must extend beyond 1.01 outer radii. The 24-edge limit still applies. The solid assembly has its own budget of 20,000 bricks. The [comparison with independently meshed tees](CORE_11_TEE_SOLID.md) covers the sign of friction, normal force, opening and contact states. The sharp intersection omits welds, reinforcement and manufacturing details. Local fitting stresses are outside the model.

For a single chain or the explicit rigid comparison, the geometry follows tangents and circular arcs with transported cross-section axes. Quadratic axial and thickness shape functions and six circumferential harmonics per Cartesian component resolve the three-dimensional elastic wall. Straight elements start at a maximum length of one quarter of the OD, with three bisections next to clamps and rests. Elbows use a maximum angular increment of π/32. The budget is 24 edges and 192 axial elements. A vertical reaction on a sloped or vertical tangent also loads the pipe axially. When the absolute vertical component of a supported unit tangent exceeds 1e−9, the entire line uses OD/16 and π/64 with a limit of 320 elements. This mesh rule was selected during the [three-rest study](CORE_11_VALIDATION.md#adaptive-pressure-increments).

The solver integrates pressure over the bore and outlet annulus, distributes wall and content weight through the section and condenses each prefix to its last ring. It retains the work of three unit ring loads per support plus gravity and pressure. Ring loads act on the average of the bore and outer ring. The penalty uses the distance to the nearest support along the pipe, counting the anchor and circular arc lengths. Repeated bend elements rotate elastic blocks and pressure tractions, with gravity fixed in plant axes.

A semismooth Newton solve enforces each Coulomb disk and unilateral spring law. A stalled iteration can restart with a zero reaction guess while preserving all slip origins. If both damped attempts fail, a full Newton step sequence from the last accepted reaction can cross a change of contact state. All attempts use the same pressure and slip origins. The [seven-tee regression](CORE_11_SCALE.md) exercises this path. Each accepted step must satisfy both the projection residual and physical spring checks. The solver also checks friction work. The requested uniform history remains in `wallContactStudy.steps`. Its refinement check starts from zero slip and doubles the pressure increments. On the nominal riser, 16 vs 32 increments changed a normal force by 9.598 N.

The [adaptive replay](../crates/piping-stress/src/pressure_cycle/wall/adaptive.rs) independently starts from zero slip. It compares a full step with two half steps from a copy of the accepted state. It accepts the half-step path if all support classifications agree and each normal and tangential component differs by at most 0.01 N. Otherwise it bisects recursively. Rejected trials leave no friction history. The second subinterval starts at the accepted endpoint of the first. Failure to meet the criterion within 14 subdivisions in depth or 50,000 contact solves returns an error. Only the requested output pressures are saved. The local criterion gives no global error bound.

## Separate Python contact implementation for two rests

The elastic model uses the quadratic wall elements, pressure tractions and Fourier basis of Core 10.1. Order six retains 13 real angular terms, three radial stations and three Cartesian components. Each axial station therefore has 117 coefficients. A new sequential condensation eliminates each assembled prefix by Cholesky factorization, retaining only the right end section and the work of eight load vectors. The first six are unit ring loads in global X, Y, Z at N2 and N5. The other two are gravity and pressure per MPa.

For each pressure sample, let `u = g + p d + H F` be the seat motions in metres with forces in kN. Let `N` be the positive compressive force on the pipe and `T` the two tangential components. At each seat solve for a fixed point of two projections.

```
N' = max(0, N − ρn (uz + N/kn))
T' = project_to_disk(T − ρt (ut − origin + T/kt), radius = μ N')
```

The positive scales ρ come from the corresponding diagonal elastic-plus-penalty compliances, with a single tangential scale per disk. A six-component root solve replaces enumeration of the open, sticking and sliding combinations. The result requires an infinity-norm residual at most 1e−10 kN. The code then checks the normal and tangential spring laws to 1e−7 kN and rejects positive friction work above 1e−14 kN·m. A sticking seat retains its origin. An open or sliding seat updates it to `ut + T/kt`.

This provides a second numerical implementation of the same idealization. Both implementations use ring-average seat motion, unilateral penalty stiffness, Coulomb friction and the last sampled free position at recontact. The independent implementation does not establish uniqueness of the contact path. On the locally refined mesh, with 16 and 32 increments per leg and identical wall fields, the two algorithms agreed on every sampled state. The largest observed difference was below 6e−12 kN in force and 6e−13 m in motion, including rounding of the enumerator's output.

## Where spatial refinement matters

Keep 16 increments per leg. Compare with the [4,608-element CalculiX response](../crates/piping-stress/tests/data/ccx_cycle.json) at the same 65 samples. CalculiX supplied the elastic response used by the earlier contact enumerator. The two right-hand columns are maximum absolute differences across matching samples. All seven meshes match all 130 sampled contact states.

The uniform rows use the axial subdivisions of Core 10.1. Each local operation bisects a straight element four times, always splitting the half adjacent to the target. At N2 both adjoining elements are refined. The bends keep their original discretization. No reaction or reference displacement enters the local refinement rule.

| Elements per bend | Local operations | Total elements | N2 at first 8 MPa, kN | N2 difference, N | N5 opening difference, µm |
| ---: | --- | ---: | ---: | ---: | ---: |
| 12 | None | 72 | 2.335196 | 6.441 | 0.174 |
| 24 | None | 144 | 2.330989 | 1.603 | 0.034 |
| 24 | Clamp | 148 | 2.330475 | 1.075 | 0.030 |
| 24 | N2 | 152 | 2.329827 | 0.266 | 0.080 |
| 24 | N5 | 148 | 2.330989 | 1.603 | 0.034 |
| 24 | All three | 160 | 2.329315 | 0.356 | 0.084 |
| 48 | All three | 304 | 2.329295 | 0.364 | 0.072 |

At 8 MPa N5 is open. The lower seat then follows the [vertical balance](CORE_10_PRESSURE.md#core-101--why-the-lower-reaction-changes) to within 1e−5 kN. Refining only the clamp changes the lower gravity motion from −49.41791 to −49.50617 µm and compliance from 21.19863 to 21.24118 µm/kN. Refining only N2 leaves gravity nearly unchanged at −49.41791 µm and raises compliance to 21.20920 µm/kN. Refining only N5 changes the lower reaction by less than 0.001 N at peak pressure.

The 160- and 304-element peak-pressure reactions differ by about 0.021 N. The finite CalculiX reference is itself discretized. Picking the mesh with the smallest difference against that one reference could conceal the change in gravity response or worsen agreement for opening.

## Pressure resolution and friction memory

Fix the 160-element model. Compare each replay to a fresh 4,096-increment-per-leg replay of that same model, at the 65 pressures and traversal positions of the original 16-increment grid. Only the grid varies. A solve in this table means one call to the contact root solver, including failed refinement trials. It excludes the one-time elastic condensation. The reference takes 16,385 such calls.

| Uniform increments per leg | Solves | Maximum absolute N2 difference, N | First sampled N5 lift interval, MPa |
| ---: | ---: | ---: | --- |
| 16 | 65 | 23.838 | 3.06250 – 3.55625 |
| 32 | 129 | 14.241 | 3.06250 – 3.30938 |
| 64 | 257 | 7.887 | 3.06250 – 3.18594 |
| 128 | 513 | 4.132 | 3.06250 – 3.12422 |
| 256 | 1,025 | 2.069 | 3.09336 – 3.12422 |
| 512 | 2,049 | 0.983 | 3.10879 – 3.12422 |
| 1,024 | 4,097 | 0.425 | 3.10879 – 3.11650 |

In every uniform row the largest discrepancy occurs at the first shared increment, 0.59375 MPa, before N5 lifts. The coarser replay underestimates the N2 normal force there. For these samples N5 reseats in the same interval traversed in reverse. Neither the equality of those brackets nor the numerical reference establishes the physical transition pressure.

### Adaptive trial on the 160-element Python model

Starting from 16 output increments per leg, solve one full step and two half steps from independent copies of the same accepted friction state. Compare the endpoints in all six force components and require agreement of both contact classifications. Accept the two-half-step history if the maximum component difference is within the local threshold. Otherwise bisect recursively, beginning the second interval with the accepted result from the first. The initial application of gravity and minimum pressure is identical in all histories. Exhausting the recursion limit raises an error.

| Local threshold, N | Solves | Maximum absolute N2 difference, N |
| ---: | ---: | ---: |
| 1 | 273 | 2.419 |
| 0.1 | 783 | 0.542 |
| 0.01 | 2,163 | 0.195 |

The local threshold does not bound accumulated path error. For example, 0.1 N locally leaves 0.542 N at a shared output point. The observed trade-off is specific to this loading path. Validation on other geometries, constitutive models and measured loads remains open.

## Reproduce

Run from the repository root with Python 3, NumPy and SciPy. The JSON contains the mesh comparison, the 65 output samples for the locally refined 160-element model and CalculiX, both excursions' transition brackets and the grid comparison. The spatial comparison uses the frozen CalculiX history. The pressure-grid comparison uses only the locally refined harmonic model.

```sh
export OPENBLAS_NUM_THREADS=1 VECLIB_MAXIMUM_THREADS=1 OMP_NUM_THREADS=1
python3 -B crates/piping-stress/tests/data/test_riser_contact.py -v
python3 -B crates/piping-stress/tests/data/riser_contact.py > /tmp/core11-pressure-summary.json
```

The affected matrix products now use SciPy BLAS after warnings in NumPy 2.0.2 on macOS. The [cross-check](CORE_11_VALIDATION.md#numerical-controls) compares the results on three radii. Finite response, reciprocity, positive definiteness and agreement with the banded solve remain required.

## Appendix — Randomized contact holdout

This check isolates the two-seat contact update from the riser geometry. The projection in `riser_contact.py` and the independent state enumerator in `pressure_3d.py` each advance their own tangential origins from zero. They receive the same coupled compliance, free motion, penalty stiffness and friction coefficients (0.30 and 0.25). The enumerator considers all nine pairs of open, stick and slide states and solves for sliding directions. The projection starts each step from its own previous force.

The protocol fixed NumPy PCG64 seed 20261220, 48 histories and 33 samples per history before the first run. Each history uses a new symmetric positive definite 6 × 6 compliance in m/kN. Its diagonal spans 8–50 µm/kN for the first seat and 40–300 µm/kN for the second. A normalized random Gram matrix mixed with the identity couples the directions and seats. Two periodic excursions apply independent shear phases and vertical unloading at the first seat, the second seat or both (16 histories each). The driver converts equivalent force amplitudes to free displacements by multiplying by the compliance diagonal. It supplies those motions directly, with no extra pressure load.

Acceptance requires every history to finish without retries, identical classifications at every sampled seat and coverage of stick, slide, opening, lift-off and reseating at each seat. Maximum absolute component differences must stay within 1e−7 kN for reaction, 1e−10 m for motion and 1e−10 m for the tangential origin. A cold retry after a failed projection is diagnostic only and fails the original gate.

All 48 histories completed on the first attempt. All 3,168 classifications matched. Each transition count compares consecutive samples within one history.

| Seat | Stick | Slide | Open | Lift-offs | Reseatings |
| --- | ---: | ---: | ---: | ---: | ---: |
| First | 284 | 648 | 652 | 66 | 66 |
| Second | 247 | 725 | 612 | 64 | 64 |

Maximum differences were 6.56e−12 kN in reaction, 5.00e−13 m in motion and 6.66e−17 m in tangential origin. The enumerator rounds output forces to 11 and motions to 12 decimal places. The origin comparison uses the internal values at full precision.

These synthetic matrices exercise the two implementations of the same incremental law. They establish neither the physical accuracy of the contact model nor the timing of transitions between samples. This check does not exercise the production solver or validate adaptive pressure stepping.

Run from the repository root. The report uses zero-based indices for history, step, seat and component.

```sh
export OPENBLAS_NUM_THREADS=1 VECLIB_MAXIMUM_THREADS=1 OMP_NUM_THREADS=1
python3 -B crates/piping-stress/tests/data/test_contact_holdout.py --json /tmp/core11-contact-holdout.json
```
