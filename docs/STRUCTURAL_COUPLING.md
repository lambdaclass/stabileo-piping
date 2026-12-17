# Structural Coupling 1.0 | Static equilibrium on a flexible rack

The [review command](../crates/piping-stress/src/rack_coupling.rs) exchanges pipe reactions and rack motion in both directions. It solves sustained (SUS) and operating (OPE) equilibrium separately. Results are diagnostic and leave the design evaluation, model geometry and standard displacement plots unchanged.

## Try the example

1. Open [rack-coupling.json](examples/rack-coupling.json) in the workbench. Choose **Issues → Structural review → Rack coupling · Static 3D**.
2. Choose the same JSON in the rack file control, then **Solve rack**. The worker reads only the study from this file. The network and condition always come from the current project. The rack study is separate from the visual structure layer and must be selected again after a model reset.
3. Choose **Expand / split** to inspect both cases. The circle is pipe Z and the square is seat Z. Left is negative, right is positive, and all rows share one scale. Select a connection or the largest opening to locate the pipe node. Open **Equilibrium** for residuals and reactions.
4. **Export rack results** saves the two cases, the complete interface matrix, loads, warnings and fingerprints. The worker cancels on a project reset or input change.

The example applies a −2 kN rack load to an interior node and a +0.9 kN operating-only pipe load at N3. Compare the signed vertical motion at the attachment with the rack load. A positive clearance is an opening.

| Tip N3 | Pipe Z (mm) | Seat Z (mm) | Gap (mm) | Fz on rack (kN) | State |
|---|---:|---:|---:|---:|---|
| SUS | −1.188 | −1.188 | 0 | −0.536 | Seated |
| OPE | +1.956 | −0.451 | 2.408 | 0 | Lifted |

Values are rounded independently. The demo isolates structural behavior. Its other project issues remain in the normal workbench review.

```sh
cargo run --release --locked -p piping-api --bin piping-cli -- --input docs/examples/rack-coupling.json
cargo test --release --locked -p piping-stress --test rack_coupling
cd web
npm run build:wasm
npm run build
node --test tests/rack-coupling.test.mjs
```

## Interface and limits

The command is `reviewRackCoupling` with `network`, `conditionId` and `study`. The study also works as a standalone rack file in the workbench.

- `frame` is a right-handed Stabileo `SolverInput3D` frame in m, kN, kN·m and MPa. Both cases use the same rack loads. Supply rack self-weight explicitly. Only nodal, distributed, point-on-element and thermal frame loads are supported. Bimoments require a warping degree of freedom and are rejected. **Omit all pipe actions from this input** to avoid counting them twice. A visual Stabileo reference or a list of displacements alone is insufficient.
- `placement` maps pipe points into rack coordinates by translating about `originM`, rotating by `rotationZDeg` and adding `translationM`. Default placement is identity.
- `attachments` supplies one unique `pipeNode` and `rackNode` per pipe support. Optional `offsetM` points from the rack node to the seat in rack axes. Placement must agree within 1 µm per component. Each rack attachment must have six free axes. The current diagnostic accepts 1–32 distinct attachments, at least one anchored. The rack must be stable on its own with a free interior degree of freedom to eliminate.
- `enableBourdon` defaults to false. The compiler uses the declared condition and default stress properties. It uses the reference pipe modulus for both cases, without rescaling reactions for a hot modulus. It subdivides straight members to keep interior pipe stations even on a clamped single span. Tees use the same static connectors and thermal and pressure strains as the standard stress solve. The large-rotation tee approximation and its mesh limit do not apply.
- The connection law supports rigid anchors and frictionless vertical rests with zero initial gap. The command rejects nonzero friction, guides, line stops, springs, imposed pipe movements, node links and extra restraint data. Rack multipoint constraints, inclined supports, curved elements, shells, connectors and nonzero prescribed rack displacements are outside this version.
- `rackNodes` defines the order of the dense row-major `stiffness` and `condensedLoad`. Each block uses X, Y, Z, RX, RY, RZ. Inputs are in m and rad, outputs in kN and kN·m. Each case includes the contact state, pipe and seat motions in plant axes, rack node motion in rack axes, and both actions at their own reference points. Fingerprints identify the network and the study with its selected condition for review.

## Two-way calculation and checks

Eliminate the free interior rack DOFs i while retaining the attachment DOFs b. Use linear solves for the inverse products.

```text
Kr = Kbb − Kbi Kii⁻¹ Kib
fr = fb  − Kbi Kii⁻¹ fi
u  = T q
r  = r0 + Kp u
(Kr + Tᵀ Kp T) q = fr − Tᵀ r0
```

Here q represents rack attachment motion. T converts it to pipe motion, including θ × offset. The action on the rack is −Tᵀr, including the moment of the force about the rack node. Compute the zero-motion reaction r0 and pipe response Kp from separate loaded and unit-motion solves. Each seated rest transfers Z only. An anchor transfers all six components. A lifted rest transfers none.

Start each case with all rests seated. Release a rest in tension or reseat an open rest in penetration, then solve again. A full uncondensed rack solve checks the interface motion. The command rejects residuals above 10⁻⁶ kN or kN·m and 10⁻⁹ m or rad, ambiguous contact at the switching tolerance, repeated states, non-finite results and iteration exhaustion. Check all solver warnings including small-displacement and stability limits before interpreting results.

The [independent assembly](../crates/piping-stress/tests/rack_coupling.rs) uses a single planar beam system with shared interface DOFs, distributed weight and separate rotations at the rests. It compares translations and rotations for the two known contact sets. Additional tests rotate the frame by 90°, reverse the attachment order, check virtual work at a 250 mm offset and compare thermal load sharing with the analytical two-anchor solution up to a 10,000-fold increase in rack stiffness.

The next checks are an independently solved braced industrial rack with multiple interacting contact changes, frictional history, separate rack load combinations and a structural member capacity review. This version does not qualify members, compute a stress verdict on the coupled state or optimize the rack.

## One-way reference study

Stabileo at the pinned revision `a0907d2` can condense a linear rack to a full attachment stiffness matrix. The [reproducible Rust test](../crates/piping-stress/tests/rack_condensation.rs) drives the rack with actual operating loads from the piping support sheet. This separate test holds the pipe fixed while measuring rack response.

### Reproduce the study

```sh
cargo test --release --locked -p piping-stress --test rack_condensation -- --nocapture
```

The test extends the [pressure-contact fixture](examples/pressure-contact.json) to two 3 m spans, keeps only HIGH with pressure elongation enabled, clears condition loads and uses an anchor and two frictionless rests. Z is up. The beam root sits 2 m upstream of the anchor. Rack nodes lie along X at 0, 1, 2, 5 and 8 m from the root. The root is fixed. The 1 m node is internal. E = 200 GPa, ν = 0.3, A = 0.01 m², Iy = Iz = 0.001 m⁴, J = 0.002 m⁴.

| Distance from root | Pipe Fz on rack (kN) | Pipe My (kN·m) | Uz with all actions (mm) | Uz with local actions only (mm) |
|---|---:|---:|---:|---:|
| 2 m | −0.640739 | +0.296282 | −0.119521 | −0.011506 |
| 5 m | −1.575456 | 0 | −0.582369 | −0.328220 |
| 8 m | −0.541978 | 0 | −1.153833 | −0.462488 |

The last column keeps only the diagonal blocks of **flexibility**. Loads are identical in both columns. At 8 m, ignoring neighboring loads loses 0.691345 mm of downward travel. This difference belongs to this cantilever and loading. The pipe still bears on ideal supports in the first solve.

### Independent check

For a unit vertical load at a, vertical motion at x is s²(3 max(x,a) − s)/(6EI) with s = min(x,a). The test also integrates the moment, axial and torsional influence functions. A positive My turns the +X beam toward −Z.

1. Apply the 18 unit forces and moments to the full frame. Check all six response components at all three attachments against the analytical flexibility C.
2. Use `dedaliano_engine::solver::reduction::guyan_reduce_3d` to eliminate six interior degrees of freedom. Supply the three attachment nodes out of order. For this unconstrained interface, map `boundary_dofs` via `DofNumbering::build_3d` and check K C against the 18 by 18 identity. The maximum residual was 2.14 × 10⁻¹⁴ or less in this run.
3. Solve the operating loads on the full and reduced models. Repeat with a −2 kN vertical load at the eliminated node to exercise the condensed load vector. Check vertical displacements against analytical superposition and the root force and moment against statics.

The full and condensed solvers share the same engine. The beam integrals supply a separate reference. A real rack with bracing, offsets, multiple load combinations or support changes needs further comparison.

## Relationship to existing export and motion tools

- [Support sheet](../crates/piping-stress/src/support_loads.rs) stores the **pipe action on the support** in global kN and kN·m. Applying a second sign reversal would reverse gravity. Use actual OPE and SUS totals separately, once per condition. Adding category rows to a reference total would double count loads.
- [Structural export](../crates/piping-stress/src/stabileo_export.rs) places category loads and excludes reference columns. The test reads OPE directly from the sheet. It bypasses file conversion and UI placement.
- [Motion review](../web/src/rack-motion.ts) compares nodal translations in rack XYZ, mm. A manual overlay can omit rows. An equilibrium solve must identify every active attachment, its constraints, coordinate frame, case and model revision.
