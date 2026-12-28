# Mechanical rotation review with moving supports

`reviewLargeRotation` compares **two static operating endpoints** on the same mesh, one with linear geometry and one with corotational geometry. Both include the same nodal gravity and the same symmetric two-slope support laws. This diagnostic returns motion and selected support reactions. It gives no code stresses or design approval.

## Scope

- Prescribe global translations on restrained pipe axes with case movements or the existing node displacement field. A case movement overrides the node default, and an explicit zero retains the restraint.
- Grounded double-acting stops can act in translation or as a **single-axis hinge**. The hinge requires both perpendicular rotations fixed to zero. This leaves a single physical angle about a fixed ground axis. Each support permits at most one rotational stop. A stop can start with a finite stiffness or an initially held axis.
- The review rejects motion imposed directly on a stop axis, nonzero prescribed rotations, other partial rotational restraints, other rotational springs, node links, gap and friction contact, thermal strain and nonzero gauge pressure. The commercial models discussed in [CAESAR mechanics](CAESAR_MECHANICS.md) still require additional mechanics.

## Endpoint checks

The pinned 3D engine accepts applied forces and support springs. For a prescribed nonzero translation `d`, the review solves for the unknown reaction by an augmented Lagrangian iteration. A trial frees that axis and applies a spring of stiffness `k` and the nodal force `λ + k d`. After a full corotational solve at translation `u`, the reaction estimate becomes `λ + k (d − u)`. This includes the spring force. The linear solution supplies the initial estimate. The auxiliary stiffness can grow if compatibility converges slowly. Every controlled axis must satisfy `|u − d| ≤ 1e−10 m + 1e−9 |d|`. The returned displacement is the actual solution, with the residual retained.

Both geometries use the [same stop implementation](../crates/piping-stress/src/bilinear.rs). On a released branch the tangent is K2 and the constant restoring load is `−sign(u) (Fy − K2 u_y)`, with `u_y = Fy / K1` or zero for an initially held axis. The reaction includes the tangent contribution `−K2 u`. Each geometry independently checks signed travel or initial holding force. Geometric shortening can cause the two geometries to select different branches.

The engine ramps the trial forces, including the stop intercepts and auxiliary forces, from zero. Only the final state is checked against the requested movements and stop laws. These increments cannot be interpreted as a displacement history. The review does not establish stability or uniqueness, track unloading or assess residual slip. Failed engine increments, failed compatibility after 32 trials on a branch, branch cycles and branch iteration limits withhold the comparison. Refine the mesh and load increments independently.

## Reading the result

- `translations` contains each nonzero target, identified by `nodeId` and `dof`, with `targetM`, signed `residualM` (actual minus target) and `reactionKn`.
- `stops` gives `nodeId`, `dof`, corotational `travel` and `reaction`, and the two signed branch codes `branch` and `linearBranch`. Zero denotes the initial branch, ±1 the corresponding released branch.
- DOFs 0–5 mean X, Y, Z, RX, RY, RZ. Travel is in m or rad. Reactions act on the pipe in kN or kN m. `iterations` sums the corotational iterations across trials.

## Regression checks

Run `cargo test -p piping-stress --lib rotation::tests`. The [synthetic cases](../crates/piping-stress/src/rotation/tests.rs) cover signed torque, initially held and finite K1, rigid translation under gravity, independent stop branches and rejected constraints. A two-metre pipe with imposed lateral travel checks moment balance using its deformed horizontal lever arm. As the resisting moment tends to zero, the base angle approaches `asin(d / L)`. With 1.2 m of travel and a plateau of 0.001 kN m the angular error is under 3 µrad.
