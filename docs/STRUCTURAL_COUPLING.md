# Structural Coupling 4.0 | Static equilibrium on a flexible rack

The [review command](../crates/piping-stress/src/rack_coupling.rs) exchanges pipe reactions and rack motion in both directions. By default it solves sustained (SUS) and operating (OPE) equilibrium separately. The optional [friction study](#coulomb-loading-and-unloading) supports [mixed friction and repeated cycles](#mixed-friction-and-repeated-cycles). The optional [member screen](#member-limits-and-rack-load-combinations) checks project limits for additional rack load combinations. Results are diagnostic and leave the design evaluation, model geometry and standard displacement plots unchanged.

## Compare the pipe and seat at one support

1. Load the [braced example](examples/rack-braced.json), select **Deliverables → Support load sheet** and attach [the braced frame](../experimental/structure-exchange/braced.stabileo.txt).
2. In **Rack exchange** leave self-weight off. Choose **Solve coupled rack**, then select **N4 → N104** in **Pipe & seat motion**. For `ope:HOT` the pipe moves up 7.420193 mm and the seat moves up 0.000440 mm. The vertical opening is 7.419753 mm. The 3D relative displacement is 21.288671 mm because the pipe also moves in X and Y.
3. Select `sus:HOT`. The same support is seated. Its horizontal movement still contributes to a relative magnitude of 0.299986 mm. Both cases use a common axis scale for this pair.
4. Drag **Display** or use **Animate** to move the pipe circle and seat square together from the reference origin. **Reset** restores the full displacement. The numbers always refer to the full solution. Each animation scales one static solution for inspection. It cannot predict a contact transition or a time history.

The values are translations at the pipe node, in plant axes. The signed difference is pipe minus seat. The seat includes the rigid arm from the rack station when enabled. Using the raw structural node translation would omit that rotation contribution. A physical shoe sole at a different elevation requires a separate offset calculation. For guides, stops and springs the indicated travel follows each signed restraint axis. Only a vertical rest shows a vertical gap.

**Coupled P-Δ** shows pipe and seat from the same second-order solution and flags a displaced equilibrium warning when applicable. Read the study warnings below the results before interpreting either solution. The one-way return and frozen second-order load check do not supply simultaneous motions. Changing the arm, gravity or permanent load inputs clears the corresponding study. The coupled JSON preserves the full vectors in metres and radians for each condition, case and connection.

The [offset test](../web/tests/coupled-motion-offset.test.mjs) independently reconstructs the seat translation from the beam motion and a 150 mm arm for HOT and COLD. This checks transfer to the display. The examples are synthetic.

## Place supports along rack members

Open the [transfer header](examples/rack-bays.json). Under **Deliverables
→ Support load sheet**, set **Tol (mm)** to 160 and load the [two-bay
rack](examples/rack-bays.stabileo.txt). In **Rack exchange**, review the
matched locations. The pipe supports sit 150 mm above the beam axes.

Select **Use rigid arms** to include these offsets, then **Include rack
self-weight** at 7,850 kg/m³ and **Coupled P-Δ**. Compare the sustained
and operating cases for HOT and COLD. The HOT operating case lifts the
rests at N2 and N4. The JSON includes the four matched stations and both
conditions. Changing the placement or offset option invalidates the study.

The coupled solve splits M5 at 1, 3.5 and 6 m and M6 at 1 m in a temporary
frame. Each segment contributes its own weight once. The original structural
file remains intact. Additional permanent loads must refer to original
nodes. An ambiguous attachment or an offset over 1 µm without explicit
consent stops the calculation.

This workflow accepts a bare 3D frame with fixed bases and declared
sections with equal bending inertias. The nonlinear rack option excludes
friction. Inspect the deformed moment balance warning even when the
force checks and iteration tolerances pass. The [station tests](../web/tests/structure-exchange-seats.test.mjs)
compare these results with an explicitly subdivided frame.

## Optional rack P-Delta feedback

In **Issues → Structural review → Rack coupling · Static 3D**, activate **Rack P-Δ** to update the pipe loads under second-order rack motion. Use [the braced rack](examples/rack-braced.json) for a study with applied frame loads, rotated coordinates and offset attachments. In the API, set `rackSecondOrder` to `true` alongside `study` on `reviewRackCoupling`. The default is false. Uploading a request that explicitly asks for second order requires activating the option in the UI. For a comparison of both solutions with a bare Stabileo frame and optional self-weight, see [Rack exchange](STRUCTURE_2.md).

The [feedback iteration](../crates/piping-stress/src/rack_coupling/second_order.rs) starts with the linear coupled state. For each contact set, it imposes the current rack motion on the linear pipe, transfers the pipe actions back to the frame and solves for the rack motion with geometric stiffness. The motion correction starts from the linear interface stiffness. A Broyden update uses changes in the interface residual. The algorithm checks contact again at equilibrium and repeats when a rest opens or reseats. The exported `stiffness` and `condensedLoad` remain the linear starting data.

Each SUS and OPE result includes `secondOrder` with the final frame iteration count, the total number of frame solves during feedback, B2, relative residual and a separate deformed equilibrium check. The final pipe solve at the returned motion must reproduce the actions within 10⁻⁶ kN and kN·m and the interface motion within 10⁻⁹ m and rad. The rack's relative residual must be at most 10⁻⁶. Instability, failed convergence, excessive force imbalance or ambiguous contact abort the study. A deformed moment imbalance can still trigger a warning. The study labels warnings from each accepted feedback solution with SUS or OPE, including messages shared by both cases. The case also reports `secondOrder.deformedBalance` in rack axes. Its `applied`, `reactions` and signed sum `residual` each contain Fx, Fy, Fz in kN followed by Mx, My, Mz in kN·m about `centreM`, the midpoint of the displaced rack bounds. The scale `diagonalM` uses those same bounds. The maximum imbalance is expressed in equivalent kN, with moments divided by the diagonal of the deformed model's bounding box.

This diagnostic assumes small displacements and a linear pipe. The rack must remain stable on its own under the updated loads at every iteration. A system that relies on the pipe for lateral stability can therefore be rejected. An unstable intermediate Broyden trial also stops the solve, even if the final state could be stable. Of the feedback iterations, only the converged state and its verification contribute warnings to a successful solve. It excludes the friction path (`frictionStepsPerLeg`) and `memberScreen`. Review the assumptions and warnings before using any support action. The option provides no capacity, buckling, travel or piping design verdict. [Planar reference tests](../crates/piping-stress/tests/rack_second_order.rs) separately assemble the frame and pipe equations for a compressed cantilever and a portal tied by the pipe.

### Guides, line stops and springs with rack P-Delta

With `rackSecondOrder`, the supports of [Guides, line stops and springs](#guides-line-stops-and-springs) are also accepted: frictionless rests, guides and line stops with their clearance, and linear spring hangers (`spring`, translational `flexible`). Every law acts on pipe travel relative to the moving rack seat, exactly as in the linear review. Rigid anchors and frictionless rests without any of these keep the path above unchanged.

For a given rack motion q the pipe is released at those attachments and the anchors follow the seats. The pipe's own flexibility at the released attachments, with anchors held, and its free travel relative to the seats give the restraint forces through the same force-space laws as the linear review. For a fixed contact set (released, positive or negative face, always active for zero-gap stops and springs) the pipe actions are affine in q. The fixed point q = q_δ(q) is solved with the Broyden iteration above, seeded with the exact linear part of that map, which is evaluated from unit rack motions without loads, gaps or presets. At convergence the contact set is found again from scratch at that rack motion. If it differs, the iteration restarts from the current motion with the new set. A repeated set stops the study with an explicit error.

The accepted state passes the same second-order checks as rests: rack P-Delta force balance and relative residual, a pipe re-solve at the rack's own P-Delta motion with the same contact set (10⁻⁶ kN, 10⁻⁹ m) and anchor compatibility. Each restraint law is then checked against travel recovered from those frame solves: seated or lifted rest, stop face within the clearance, spring force equal to preset minus rate times travel. Ambiguous contact aborts the study. The linear coupled review provides the starting motion, so a study whose linear review fails also fails here. Each restraint's `relativeM`, `forceKn` and `state` have the linear review's meaning.

Thrust from a line stop or an axial spring changes the rack's axial forces and therefore its geometric stiffness. Rack compression also shortens the rack between an anchor and a stop, which closes the stop clearance even without thermal growth. Both effects are part of the solution. The pipe itself has no geometric stiffness.

[The restraint reference tests](../crates/piping-stress/tests/rack_second_order_restraints.rs) use the two cantilevers of the linear guide tests: an 8 m rack cantilever under end compression up to 0.8 of its Euler load, a pipe anchored at 2 m and restrained at its tip 6 m downstream. Their planar Euler–Bernoulli models with consistent geometric stiffness impose the contact face with a Lagrange multiplier and choose the contact state by hand, without the piping compiler or the engine solvers. The tests cover a guide with 1 mm clearance in both bending planes, where the amplified rack sway closes a gap that the linear review leaves open; a spring hanger with a cold load in SUS and without preset in OPE; and a line stop with zero and 2 mm clearance whose thrust puts the rack span between anchor and stop in tension. Motions agree within 10⁻¹⁰ m and forces within 10⁻⁷ kN. Without rack compression or pipe thrust the result reproduces the linear review, contact states included. Rack compression above the Euler load, friction and `memberScreen` are rejected.

## Try the example

1. Open [rack-coupling.json](examples/rack-coupling.json) in the workbench. Choose **Issues → Structural review → Rack coupling · Static 3D**.
2. Choose the same JSON in the rack file control, then **Solve rack**. The worker reads the study and checks for a requested second-order analysis. The network and condition always come from the current project. The rack study is separate from the visual structure layer and must be selected again after a model reset.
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
- The connection law supports rigid anchors and vertical rests with zero initial gap. Rests with positive friction require `frictionStepsPerLeg`. A [frictionless mixed study](#guides-line-stops-and-springs) adds guides, line stops and translational springs. The command rejects imposed pipe movements, node links and extra restraint data. Rack multipoint constraints, inclined supports, curved elements, shells, connectors and nonzero prescribed rack displacements are outside this version.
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

Here q represents rack attachment motion. T converts it to pipe motion, including θ × offset. The action on the rack is −Tᵀr, including the moment of the force about the rack node. Compute the zero-motion reaction r0 and pipe response Kp from separate loaded and unit-motion solves. In the default frictionless study each seated rest transfers Z only. An anchor transfers all six components. A lifted rest transfers none.

For the anchor and frictionless rest solution, start each case with all rests seated. Release a rest in tension or reseat an open rest in penetration, then solve again. A full uncondensed rack solve checks the interface motion. The command rejects residuals above 10⁻⁶ kN or kN·m and 10⁻⁹ m or rad, ambiguous contact at the switching tolerance, repeated states, non-finite results and iteration exhaustion. Check all solver warnings including small-displacement and stability limits before interpreting results.

The [independent assembly](../crates/piping-stress/tests/rack_coupling.rs) uses a single planar beam system with shared interface DOFs, distributed weight and separate rotations at the rests. It compares translations and rotations for the two known contact sets. Additional tests rotate the frame by 90°, reverse the attachment order, check virtual work at a 250 mm offset and compare thermal load sharing with the analytical two-anchor solution up to a 10,000-fold increase in rack stiffness.

## Independent 3D check on a braced rack

Open [rack-braced.json](examples/rack-braced.json) as both the project and the rack study, following the steps above. This synthetic example has an anchor at N1, three frictionless rests and a rising outlet. The pipe turns at N3 through a rigid corner. Two fixed columns, two diagonal braces and three top members form the rack. The pipe model rotates into rack coordinates by 36.87° about Z (cosine 0.8, sine 0.6). All four seats have offsets along three axes. The attachments in the file deliberately appear out of node order.

The water-filled DN150 line carries weight and pressure elongation at 1 MPa. OPE adds a 60 °C temperature rise, an upward 0.85 kN force at N2, and a three-component force and moment at N4. The rack carries a load at an interior node and a separate −3 kN vertical force at the rack node below N2 in both cases. Rack self-weight is omitted. The second run multiplies the rack section's A, Iy, Iz and J by four while holding all loads constant. This isolates stiffness sensitivity.

| Rack section | Case | N2 | N3 | N4 |
|---|---|---:|---:|---:|
| Original | SUS | +0.98737 kN | +1.33451 kN | +0.66386 kN |
| Original | OPE | 0.04742 mm open | +1.15954 kN | 7.97693 mm open |
| Fourfold | SUS | +1.22440 kN | +1.21478 kN | +0.66985 kN |
| Fourfold | OPE | +0.11033 kN | +1.08852 kN | 7.62018 mm open |

The table reports upward force on the pipe for a seated rest and clearance for a lifted one. The stiffer rack keeps N2 seated in operation. The outlet still lifts. These are separate static equilibria, with no memory between cases.

The [NumPy reference](../crates/piping-stress/tests/data/rack/generate.py) assembles both frames in rack axes. It uses the input coordinates, rack connectivity and loads, with independently specified section, material and placement constants. Each straight pipe span uses one Euler–Bernoulli member. Equal bending inertias allow the stiffness to be written using axial extension, twist, relative bending rotation and average section rotation relative to the chord. Uniform pipe weight includes the end moments. The seat arms come from the differences in positioned coordinates.

The reference fixes the two bases and solves all 54 remaining motion components together with the constraint multipliers. It tries all eight contact sets. The constraint matrix C ties all six anchor components and each seated vertical translation.

```text
K q + Cᵀ λ = f
C q = 0
```

The reference requires exactly one set with positive seated reactions and positive open gaps outside the switching tolerances. It recovers both interface actions separately from each frame's K q − f. The [Rust test](../crates/piping-stress/tests/rack_coupling.rs) reads the [frozen values](../crates/piping-stress/tests/data/rack/reference.json) without running Python. It checks the state and gap of every connection and all six components of pipe, seat and rack motion and both actions. Absolute tolerances are 10⁻¹⁰ m or rad for motions and 10⁻⁸ kN or kN·m for actions.

```sh
cargo run --release --locked -p piping-api --bin piping-cli -- --input docs/examples/rack-braced.json
cargo test --release --locked -p piping-stress --test rack_coupling
# Optional regeneration with Python 3 and NumPy. Review the numerical diff before accepting it.
python3 crates/piping-stress/tests/data/rack/generate.py
```

Both stiffnesses trigger the engine's `LIN-SECOND-ORDER-UNBOUNDED` warning. The comparison checks linear equilibrium only. It cannot establish stability or qualify member capacity. An independently reviewed industrial rack, measured friction, independent comparison of rack load combinations and a second-order assessment remain open.

## Guides, line stops and springs

Open [rack-restraints.json](examples/rack-restraints.json) as the network and again as the rack study. Choose **Solve rack** in **Issues → Structural review → Rack coupling · Static 3D**. Select a node in **Restraints** to locate it. The two dots for a given stop show where the pipe sits between its faces under sustained and operating loads.

| Node | Restraint | Travel SUS → OPE (mm) | Force on pipe in OPE (kN) | Interpretation |
|---|---|---:|---:|---|
| N2 | Line stop along +X | +0.083 → +1.000 | −46.655 | Thermal expansion reaches the positive face. |
| N3 | Spring along +Z | −1.856 → −1.016 | +0.781 | The seat moves with the rack. The spring has a 0.7 kN preset and an 80 kN/m rate. |
| N4 | Guide along −X | −1.292 → −2.000 | +0.516 | The negative face carries load even as the pipe lifts 7.303 mm off its vertical seat. |

A side face extends indefinitely in the model. Check actual guide height and stop overlap before using a side reaction during lift-off. A spring is bilateral and linear. Check hanger tension, travel, stops and capacity separately.

- A guide or line stop takes `clearance_m` **per side**. Zero clearance locks that axis. Horizontal runs also have a unilateral vertical bearing. Risers use two horizontal guide directions or an axial stop without an extra vertical bearing. A guide may include an axial stop through `stressData.guideStops`.
- A vertical spring uses `rate_kn_m` and optional `cold_load_kn`. Force on pipe = preset − rate × (pipe motion − seat motion) along Z. The operating case respects `withoutHangerPreset`. A flexible support can supply nonnegative translational stiffnesses along plant axes with at least one positive value and zero rotational stiffnesses.
- Omit `frictionStepsPerLeg` for this frictionless example. For rough surfaces see [mixed friction and repeated cycles](#mixed-friction-and-repeated-cycles).
- The JSON connection's `state` describes the vertical bearing, anchor, spring, or guided riser. Its `clearanceM` represents vertical opening for seated and lifted bearings. Each `restraints` row records its plant axis, signed relative travel, force on the pipe and face or spring state. The axial sign refers to that axis even if the axis points along negative X. **Export restraints CSV** keeps these quantities in m and kN and includes the rate in kN/m, preset, and bearing state. The full rack result also includes rack-axis actions and offset moments.

### Equilibrium and independent check

The [solver](../crates/piping-stress/src/rack_coupling/restraints.rs) projects the relative flexibility of the released frames onto the restraint axes. With signed reaction F on the pipe, free travel b and compliance C, travel is b + C F. Solve for the minimum of bᵀF + FᵀCF/2 plus gap × |F| at each stop and (F − preset)²/(2k) at each spring. Vertical seat forces must be nonnegative. The solver changes the active faces and checks each law against displacements from separate full frame solves. Ambiguous contact, excessive residuals and nonconvergence return errors.

The [independent NumPy reference](../crates/piping-stress/tests/data/rack/restraints.py) assembles both frames into one system with 54 free degrees of freedom. It enumerates two bearing choices and three face choices at each of N2 and N4, giving 36 configurations per load case. Exactly one is admissible in each case. The Rust test compares 240 motion and action components over four interfaces and two cases. Separate cantilever checks cover rotated axes, both faces, lift-off, two-axis riser guides, spring preload and removal of the operating preset.

```sh
python3 -B crates/piping-stress/tests/data/rack/restraints.py
cargo test --release --locked -p piping-stress --test rack_coupling
cargo run --release --locked -p piping-api --bin piping-cli -- --input docs/examples/rack-restraints.json
```

## Coulomb loading and unloading

Load [rack-friction.json](examples/rack-friction.json) as both the project and the rack study. The braced frame now has μ = 0.25 at three rests. Choose **Solve rack**, then **OPE**. N2 and N4 lift, while N3 keeps carrying load. Advance the slider one step into unloading. The X friction force on the pipe at N3 reverses from −0.0610 kN to +0.2563 kN. **Return SUS** brings all three rests back into contact. Compare the reactions to **Initial SUS** to see the effect of sliding history.

```sh
cargo run --release --locked -p piping-api --bin piping-cli -- --input docs/examples/rack-friction.json
cargo test --release --locked -p piping-stress --test rack_friction
```

Set `study.frictionStepsPerLeg` to an integer from 2 to 32. At least one surface must have positive friction. A single step from the unloaded position establishes SUS. The pipe load vector then changes linearly from SUS to OPE and back to SUS, with fixed rack loads and constant frame stiffness. This specifies one quasi-static path. It assumes no earlier installation history.

The [solver](../crates/piping-stress/src/rack_coupling/friction.rs) releases the rests and applies unit force pairs to the pipe and rack, retaining all anchor constraints and offset moments. The resulting flexibility relates the three forces at every rest to relative translations at all rests. At each step a Newton solve enforces unilateral contact in Z and projects the tangential force onto the Coulomb disk in XY. Friction opposes incremental pipe motion relative to the moving seat and is bounded by μ times the current compressive reaction. Open rests carry zero force. The solver checks contact, friction and slip direction after convergence and recovers both frames at SUS, OPE and RETURN. Indeterminate normal contact or a failed solve stops the review.

For this single cycle the JSON export includes the three endpoint cases and `frictionHistory.steps`. Each sample gives pipe motion minus seat motion in plant axes (`relativeM`, metres), force **on the pipe** (`forceKn`), the friction limit and the contact state. The UI shows motion in mm. At recontact the tangential increment starts at the previous sample, which can include part of the free flight. The solver repeats both legs with twice as many steps. At shared samples, `maxRefinementChangeKn` measures the largest change in a rest force vector, `maxRefinementMotionM` measures the largest change in relative translation and `contactChangedOnRefinement` flags any state change, including stick versus slide. In this example 8 versus 16 steps gives 0.01622 kN at N3 during loading and 0.19460 mm at N4 on return, with unchanged classifications. These differences measure step sensitivity. They cannot bound the error. In the independent calculation N4 returns to −6.32 mm along Y at 8 steps and −6.65 mm at 128 steps. The final position remains sensitive to refinement.

The independent [NumPy calculation](../crates/piping-stress/tests/data/rack/friction.py) enumerates the 27 combinations of open, sticking and sliding rests. It solves for slip directions and checks the result by a second projection method. Run the script to regenerate [the reference](../crates/piping-stress/tests/data/rack/friction.json) from the frictionless braced example with μ added. The regression covers 150 rest samples across the two grids, including reversal, lift-off and recontact. Tolerances are 10⁻⁸ kN for force components and 10⁻¹⁰ m for relative motion. Endpoint checks include both sides of the connection and offset moments. The comparison concerns the same discrete contact law. It does not establish uniqueness for arbitrary networks, bound second-order effects or validate field behavior. The study gives no capacity or design verdict.

## Mixed friction and repeated cycles

Open [rack-cyclic.json](examples/rack-cyclic.json) as the project and again as the study. Choose **Issues → Structural review → Rack coupling · Static 3D → Solve rack**. Use **Expand / split** for the full table. The two cycles repeat the same load vector. The sliding history carries across the return to SUS.

- At the first **OPE**, N4 lifts 4.640 mm off its seat. Its guide still touches the negative face and exerts −0.081 kN of vertical shear on the pipe. Move one step to the right. The shear reverses to +0.038 kN during unloading. Check that the actual guide is tall enough to maintain contact through the lift.
- N2 slides on the base while its axial stop sticks. The two contacts have different normal reactions and friction limits. The spring at N3 responds to pipe motion relative to its moving seat.
- Select **Cycle 2** to keep the same position on the next cycle. **Initial SUS** always returns to the original installation step. **Return SUS** selects the end of the current cycle. The marker on each strip follows the selected step. **Next changed step** jumps between samples whose face or state changes on the finer grid.
- **Export contact history CSV** writes every step and every surface, including the spring. The two-cycle example has 33 samples and 165 data rows. Step zero has cycle number zero. The cumulative work column repeats the total for that step on each row. Sum only the per-surface work column. The JSON includes the study and network fingerprints, complete endpoint actions and all samples.

### Inputs and conventions

| Field | Meaning |
|---|---|
| `study.frictionStepsPerLeg` | 2–32 steps in each direction. Required for positive effective friction. A zero multiplier allows either the original sampling grid or a static study with all friction options omitted. |
| `network.stressData.cases[conditionId].frictionMultiplier` | Finite, nonnegative factor applied once to both support and face coefficients. Defaults to 1. Zero removes shear at every contact. |
| `study.frictionCycles` | 1–4 complete cycles. Default 1. |
| `network.nodes[].support.friction` | Coefficient at the vertical bearing of a horizontal guide, stop or rest. On a riser it acts on the faces, since there is no base. |
| `study.attachments[].faceFriction` | Nonnegative coefficient on the guide or stop faces, including an additional axial stop at the same guide. Horizontal side faces default to smooth. On a riser use either this field or a positive support coefficient. |
| `study.tangentialStiffnessKnM` | Positive pre-slip shear stiffness in kN/m applied to each rough contact. Required when a guide or stop has friction. Plain rests retain rigid sticking if omitted. |

A rough zero-clearance face is labeled `unloaded` when both the absolute normal force and the friction limit are at or below 10⁻⁶ kN. Its shear still has to satisfy the friction limit within that tolerance.

The study uses one effective stiffness for all rough surfaces. Two sticking contacts can constrain the same direction. The elastic law determines how they share shear. The example's 1000 kN/m and friction coefficients are synthetic inputs. Check sensitivity and obtain project values before drawing conclusions.

At every step the solver enforces rigid normal contact and solves the two shear components of every rough face simultaneously. In each tangent plane the elastic trial force is the previous shear minus stiffness times the change in relative displacement. Its radial projection onto the disk of radius μ times the absolute normal force gives the current shear. A change of face clears the previous traction. An open surface carries zero force. Spring preset changes follow the load factor. Sliding work is minus shear dotted with irreversible slip, converted from kN·m to J. It excludes elastic energy released at separation.

If Newton iteration stalls, the solver starts again at the same load with zero forces and increases the friction limits in quarters. These trial solves preserve the previous accepted position and shear. Only the full friction law can advance the history or contribute work. Failure of equilibrium or of a contact check stops the review.

In `frictionHistory.steps[].contacts`, `normalKn` is signed along `axis`, `tangentKn` is a plant XYZ vector and `relativeM` is pipe minus seat translation. The normal component and shear act **on the pipe**. Add the surface vectors at each node to recover the total connection force. The legacy `rests` array includes vertical bearings alone. A lifting seat can therefore coexist with a nonzero connection force. Endpoint cases include the cycle number after installation.

### Independent checks and limits

The [NumPy checker](../crates/piping-stress/tests/data/rack/check_cyclic.py) treats the exported surface reactions as trial loads on a separately assembled 66-DOF model. It recomputes motion, checks the normal constraints and spring law, reconstructs tangential forces from the previous step and checks sliding work. It tests equilibrium and admissibility of the reported trajectory. It does not establish uniqueness or validate the hardware. The [cantilever tests](../crates/piping-stress/tests/rack_coupling.rs) also compare total reactions against closed-form values when the guide changes faces and all three surfaces engage.

```sh
cargo build --locked --release -p piping-api --bin piping-cli
target/release/piping-cli --input docs/examples/rack-cyclic.json | python3 -B crates/piping-stress/tests/data/rack/check_cyclic.py
python3 -B crates/piping-stress/tests/data/rack/check_cyclic.py --sweep target/release/piping-cli
cargo test --locked --release -p piping-stress --test rack_coupling --test rack_friction
```

The optional sweep uses the same geometry and varies the stiffness (100 to 100,000 kN/m), common face coefficient (0 to 0.5) and ramp resolution (4, 8 or 16 steps). All 90 combinations completed, with 3,450 samples checked. The largest absolute discrepancy in reconstructed shear was below 10⁻⁸ kN. This measures agreement for a given discretization.

The original fixture with distinct face coefficients was checked with 8, 16 and 32 steps per leg. At 8 versus 16 steps the largest force difference is 0.0374 kN and the largest relative motion difference is 0.131 mm. N4's guide changes from sliding to sticking at step 3 and from open to sliding at step 18 on refinement. These rows contain `refinedFace` and `refinedState`. At 32 versus 64 steps those maxima fall to 0.00856 kN and 0.0541 mm, but classifications still change. Recontact is sampled, so refine the path and inspect the flagged steps. The small-displacement, continuous-face and constant rack load assumptions remain. This study provides no member capacity, stability or design verdict.

## Member limits and rack load combinations

Open [rack-members.json](examples/rack-members.json) as the pipe model and as the rack study. Choose **Solve rack → Expand / split**. The member selector starts on the highest ratio. Change the combination and endpoint to inspect the local actions at the governing section of each member. The other tables continue to describe the base rack. **Export member CSV** includes all combinations, both fingerprints, the limits, the controlling cut and the review warnings. The JSON preserves the additional loads and group assignments.

The example reuses the braced frame. It adds a horizontal load at rack node 5 of (+6, +4.5, 0) kN or its opposite. The limits are illustrative. Actual limits must come from the project engineer.

| Combination | Highest SUS ratio | Highest OPE ratio | Lifted pipe nodes in OPE |
|---|---:|---:|---|
| Base | 0.61857 | 0.63209 | N2, N4 |
| Lateral positive | 1.05753 | 1.07641 | N2, N4 |
| Lateral negative | 0.94067 | 0.85267 | N4 |

All six peaks occur at the start of rack member 1. In positive lateral OPE the axial force is −2.45902 kN and the bending moments are +10.38634 and −0.08450 kN·m. With compression and bending limits of 80 kN, 10 and 12 kN·m the interaction is 2.45902/80 + 10.38634/10 + 0.08450/12 = 1.07641. Reversing the applied load seats N2, so adding a separate lateral solution to the base reactions would miss the change of support.

### Inputs and recovery

- Optional `study.memberScreen.limits` covers every rack element exactly once. Each group contains `members` (element IDs), `tensionKn`, `compressionKn`, `shearYKn`, `shearZKn`, `torsionKnm`, `bendingYKnm` and `bendingZKnm`. All seven limits must be finite and positive. Use the rack member's local axes and its applicable restraint and unbraced lengths when assigning limits.
- The base case always runs. Up to 12 additional entries in `combinations` each supply a distinct `name` and a nonempty `additionalLoads` array. Every entry supplies `rackNode`, `forceKn` and `momentKnm` in global rack axes. Add only the incremental nodal actions for that combination. Apply any factors before supplying these loads. The pipe condition and base rack loads stay fixed. Each combination starts its own contact solution and repeats the entire path when friction is active.
- The screen uses the accepted uncondensed rack solution with pipe loads applied once, including offset moments. At each cut it evaluates the larger of the axial plus biaxial bending interaction and three separate ratios for shear Y, shear Z and torsion. The interaction is |N|/Nlimit + |My|/Mylimit + |Mz|/Mzlimit. N is positive in tension. Actions are simultaneous and use the engine's local section convention. Stations are metres from node i. Left and right denote the limits immediately before and after a station along the member.
- Point loads and distributed load boundaries split the diagrams. Each open segment has quadratic force diagrams at most and cubic bending diagrams at most. The interaction is the maximum of eight signed polynomials, taking both axial branches and both signs of each bending component. The screen checks their stationary points, shear extrema and the two inside limits of every segment. It evaluates the original six actions together at each candidate.
- [Regressions](../crates/piping-stress/tests/rack_members.rs) check the interior maximum at 1.866667 m on a 4 m beam with simultaneous axial and transverse loads, a triangular load, the shear jump after a point force, repeated cycles, a change in the seated set and invalid limits.

**Scope.** These are project-defined screening ratios. A ratio above one exceeds a supplied limit. A ratio at or below one gives no design approval. Only SUS, OPE and return endpoints are screened. Intermediate friction steps may govern. When the sampled absolute normal force on a contact exceeds the largest endpoint value by more than 10⁻⁶ kN, the review reports the step and both values. This comparison does not cover shear peaks or member forces between endpoints. Stability, second-order effects, local and lateral buckling, section classification, code interaction rules, connections and foundation checks still require separate assessment. The screen uses no inferred steel grade or automatic load factors.

## One-way reference study

Stabileo at the upstream revision `0ca9aff` can condense a linear rack to a full attachment stiffness matrix. The [reproducible Rust test](../crates/piping-stress/tests/rack_condensation.rs) drives the rack with actual operating loads from the piping support sheet. This separate test holds the pipe fixed while measuring rack response.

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
