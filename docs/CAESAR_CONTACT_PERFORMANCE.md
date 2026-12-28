# Contact solve performance on large imports

These timings come from native release tests on one shared machine. Each process imports
one neutral CII file and exercises the existing real-file solve test. The six historical
XML comparisons are a separate population. A completed solve does not establish agreement
with a commercial result.

## Probe reuse and principal-axis constraints

Condensation needs the response to a unit load along every contact translation. For a
large model with 858 such translations, the previous implementation performed 859 full
structural solves for a single contact solve. The model had linear constraints on
auxiliary rotations at tees. They disabled the fast factorization used for independent
equal-displacement ties.

| Measurement | Separate probes | Shared load session | Principal-axis projection |
| --- | ---: | ---: | ---: |
| Mean probe time, 40 probes | 403 ms | 81 ms | — |
| One condensation | ~346 s, estimated | 69 s | — |
| Entire file with all conditions | >130 s, stopped | >400 s, stopped | 40.36 s |

The fast path now accepts three complete orthonormal rotation equations from one master
to one auxiliary node with all three translations tied. The rotations must be free, with
no chained dependencies or overlapping ties. For the transformation P from independent
to full free displacements, the projected stiffness is PᵀKffP and the right-hand side is
Pᵀ(f − Kfr ur). Contact translations each retain a single index. The solver factors
the projected stiffness once per condensation. Comparisons with full constrained solves
exercise both node orders, imposed movement, inclined spring forces and all six probes
on a two-contact example. The displacement differences must stay below 1e−10 m.

Other tied models without curved beams can reuse assembly, stability analysis and
factorization through the engine's LoadSession3D. If the session cannot be built or
rejects a load, the original separate solve handles that probe. A regression compares
the complete session and separate results bit for bit. Validation and recovery of the
entire structure for each load remain expensive on this fallback.

Projection can change the last digits of the compliance matrix and the selected branch
near a contact limit. Full structural replay and the contact acceptance tests remain
mandatory. The previous whole-file run timed out, so an end-to-end numerical comparison
with that version is unavailable.

## Independent parts of a large contact system

The Newton matrix has the form I + C D. The contact derivative D is local to each node.
For at least 600 translations the solver groups all three components of a contact node,
then connects two groups whenever any entry of the compliance C is nonzero in either
direction. No small value is dropped. If any component contains more than 90% of the
translations, the solver keeps the original dense factorization.

The coupled Newton solve preserves the original row order and global pivot threshold
inside each block. Tests exercise interleaved components, pivot ties, small pivots
and a coupling of 1e−30. At this stage of the optimization, reaching iteration 70
on one 3,078-translation problem took 18.75 s with three blocks, down from 42.00 s
with one dense factorization. The logged residuals matched. The full file still
exceeded a 260 s budget.

### Independent initial solve

For an initial solve with more than one iteration available, the partitioned
system first tries a full-load Newton solve per component. A contact change on one line can otherwise
force short steps on the other lines. If the full step fails and a reduced step
improves the residual by less than 10%, the local search can compare additional
candidates. The reported count is the maximum local iteration count. The original native run below used up to three groups at once. Current native
builds handle one group at a time and [parallelize independent LU rows](PLANT_SOLVE.md#parallel-contact-panels)
within a group. WebAssembly remains serial.

Any local failure or failed residual check on the reassembled system discards that
attempt and restores the coupled solve. The full structural replay and acceptance
checks still apply. A test inserts a coupling after partitioning and checks that
the full residual rejects the candidate. The iteration path can affect the selected
equilibrium. The search for alternative friction states remains bounded.

From 96 translations the sparse solve processes eight right-hand sides per batch. Dense LU processes
48-column panels while preserving pivot and subtraction order. Separate tests compare
these kernels to their scalar versions bit for bit.

### Whole-file replay

The previously timed-out input splits into groups of 1,350, 1,182 and 546 translations.
A single native release run completed all six conditions in 75.9 s. The two identical
files took 86.7 s and 87.3 s in a separate concurrent corpus run. Both reported finite
reactions and vertical imbalance of 0.000000% at print precision. The maximum reported
stress ratio was **3.835087**, above 1. This model requires engineering review.

As a numerical control, we repeated the component solve with the usual first
acceptable step and with the extra search enabled. Across 14,196 node-condition
records and 6,168 support-condition records the largest differences were below
2e−12 m, 1.4e−13 rad, 1.8e−10 kN and 3.4e−12 kN·m. These two runs share the same
mechanics. Neither the timed-out version nor the commercial solver supplied a
comparison solution for this input.

The final corpus run used 260 s per process. The table counts files and distinct
inputs separately because two pairs of files have identical contents.

| Outcome | Previous files | Current files | Previous distinct | Current distinct |
| --- | ---: | ---: | ---: | ---: |
| Completed the import and solve checks | 18 | 20 | 17 | 18 |
| Mechanism or stability unresolved at double precision | 1 | 1 | 1 | 1 |
| Invalid pipe dimensions | 1 | 1 | 1 | 1 |
| Timed out after 260 s | 2 | 0 | 1 | 0 |

Successful runs require convergence, finite reactions, displacement and stress
ratio, and vertical load balance within 0.1%. The two rejected inputs also failed
before this optimization.

The real cases require a private corpus. Set `CII_REAL_DIR` to its directory and
`CII_REAL_MATCH` to a unique file name. Keep the raw test log private.

```sh
cargo test --release -p piping-stress --lib real_cii::real_cii_import_and_solve -- --ignored --exact
cargo test --release -p piping-stress --lib support_contact
```
