# Core 15 · Restrained reducing tee

A second support makes the tee stiffness matter to the load split. In
the [single-anchor example](CORE_15_TRACE.md), equilibrium alone fixes
the anchor reaction. Here a support at branch tip N44 shares the load
with the upstream anchor N33. Its reaction depends on how much the tee
can rotate.

**Directional flexibility can shift the expansion ratio in either direction.** In the DN80 upward case with free tip rotations,
the production WASM gives 1.00354 at a downward incremental load of 19.82 kN.
Using the former all-axis in-plane approximation gives 0.99593. Both
models stay below 1 at 19.70 kN and exceed it at 19.95 kN. The middle
load was deliberately chosen near the crossing. This is a sensitivity
experiment on synthetic fixtures. It does not establish a rate of
incorrect decisions or validate either model against a physical tee.

## Workbench comparison

**Results → Code trace** lists the inclined nodes with directional
stiffness. **Trace JSON** records them in `directionalTeeNodes`. The
[browser test](../experimental/code-trace/restrained-tee-browser.test.mjs)
loads the inclined fixture followed by the aligned control and checks
both the notice and the export.

For the upward DN80 fixture with translational springs, E8 carries
315.920 MPa of expansion stress. With the workbench defaults, this is
**99.8% of the code allowable**. It clears that row's 100% criterion
and exceeds the separate **90% project limit**. The **Fixed head** label at N11
marks a hydraulic boundary of 70 m total head. The tee is structurally
free. The anchor is at N33.

The numerical benchmark uses 1 mm of corrosion allowance and disables
pressure and thermal coupling. With those settings the directional model
reaches 100.354% and the previous model reaches 99.593%.
To compare them with identical inputs, open
[Compare directional flexibility](CORE_15_DIRECTIONAL.md#run-the-comparison),
select **PUSH**, set the fallback allowance to **1 mm** and click **Compare**.

## Reproduce

Use Node 22.18+ and run from the repository root. The first command
builds the WebAssembly module from the current checkout.

```sh
(cd web && npm run build:wasm)
RESTRAINED_TEE_REPORT=/tmp/restrained-tee.json node --test experimental/code-trace/restrained-tee.test.mjs
```

The [test](../experimental/code-trace/restrained-tee.test.mjs) calls
`generateReport` with `recordEndActions` and checks the same
[trace](../web/src/code-trace.ts) used by the workbench. The optional
JSON includes the binary SHA-256, maximum absolute discrepancies and one
record per physical configuration. Each record gives the production and historical baseline N44
operating reaction vectors in global [Fx, Fy, Fz, Mx, My, Mz] order
(kN, kN·m), their force and moment difference norms, the maximum
expansion ratio across the three legs for each model and the
leg-by-leg stresses and governing nodes. Reactions act on the pipe.
The eight member direction permutations count once in the sensitivity
results.

## Cases

The DN150 Sch 40 header runs from the anchor 0.9 m upstream of N11
to a free tip 1.7 m downstream. A 1.2 m Sch 40 branch leaves N11.
The 108 configurations combine three branch sizes (DN65, DN80, DN100),
four directions (+Y, +Z, or ±36.87° from +Y in the YZ plane), three
restraints and three load patterns.

| N44 restraint | Translation per axis | Rotation per axis |
| --- | ---: | ---: |
| anchor | fixed | fixed |
| spring | 1,800 kN/m | 300 kN·m/rad |
| pin | 3,000 kN/m | free |

The `pin` label denotes an elastic translational restraint. All cases
keep the [reducing tee's](../experimental/code-trace/reducing-tee-reference.mjs)
permanent tip loads, gravity and 300 kPa pressure. The normal case
uses the original incremental tip forces and couples at 60 °C. The
combined case multiplies those increments by six at 140 °C. The vertical
case applies only the incremental −19.82 kN in global Z at N22, at
the installation temperature of 20 °C.

## Independent calculation

The [force method](../experimental/code-trace/restrained-tee-reference.mjs)
releases N44, then integrates virtual work for each unit tip force and
couple. Only the feed and branch carry virtual actions. The free run
contributes its actual load to the feed. The integrations include axial
and thermal strain, bending, torsion with GJ = EI/(1 + ν), and distributed
weight. Two Gauss points integrate each polynomial of degree at most
three. The first 84.15 mm of the branch uses the project's 100-fold
mechanical stiffness, thermal strain and zero weight.

At the header surface the translation compliance is 1/(2.5 × 10¹¹)
m/kN. The rotational compliances use the branch mean diameter divided
by EI, multiplied by the relevant flexibility factor, with the project's
small value 10⁻⁴ for a rigid direction. For an inclined connection the
historical baseline uses the in-plane factor for all three axes.
The production model resolves each moment onto the tee plane
normal, header axis and branch axis, using the in-plane, out-of-plane
and torsional factors respectively. Aligned connections use the same
directional law in both calculations.

Six unit-load solutions give the flexibility matrix C and the applied
loads give the free tip motion d. A separate Cholesky solve finds the
support reactions r from (C + S)r = −d, where S is the support
compliance. Fixed axes have zero compliance and free axes are removed.
The test checks reciprocity and compatibility for the sustained and
incremental loads separately. Adding r back to the released tip lets
the [free-body calculation](../experimental/code-trace/reducing-tee-reference.mjs)
recover the root reaction, signed cut actions and stress rows. This
calculation reads no engine output.

### Rotated control

The test also rolls each inclined network, including the applied load
vectors and couples, about the header until the branch points along +Y.
The aligned solver applies the three flexibility factors directly.
Gravity remains vertical. The original directional prediction and the
rolled solver can be compared directly for **OPE minus SUS** reactions
and motions because gravity cancels for these linear supports and
constant modulus. Expansion stress is compared across orientations at
matching cuts. Gravity changes the sustained credit and can change
which cut governs. This happened on E8 in the upward DN65 combined
spring case. Every rolled stress and allowable is also checked against
a fresh calculation with gravity in the rolled frame.

## Evidence

The main sweep ran 864 reports plus 432 rolled controls, covering 7,776
sustained and expansion rows. The following three configurations crossed
the ratio of 1.0. The ratio is the maximum over all three legs, with
each model's own sustained credit and gravity in the original frame.

| Branch | Tip restraint | Load | Governing leg | Former approximation | Production WASM |
| --- | --- | --- | --- | ---: | ---: |
| DN65 up | spring | vertical | feed E8 | 0.99700 | 1.00224 |
| DN80 up | pin | vertical | feed E8 | 0.99593 | 1.00354 |
| DN80 down | anchor | combined | branch E9 | 1.03487 | 0.91185 |

The largest change in operating tip force was 1.401 kN on the downward
DN100 anchored combined case. The largest changes in moment (0.399 kN·m)
and governing leg expansion stress (50.194 MPa) both occurred on the
upward DN80 anchored vertical case. The branch stress there changed from
313.274 to 263.080 MPa. All 54 axis-aligned configurations had identical
analytical predictions with the two laws.

| Maximum absolute error against the directional reference | Measured | Test limit |
| --- | ---: | ---: |
| Reaction or section force component (kN) | 4.41e−7 | 1e−6 |
| Reaction or section moment component (kN·m) | 3.89e−7 | 1e−6 |
| Tip translation (m) | 1.90e−11 | 1e−9 |
| Tip rotation (rad) | 6.16e−11 | 1e−9 |
| Stress or allowable (MPa) | 2.64e−6 | 1e−5 |
| Ratio | 8.75e−9 | 1e−7 |

The sweep used WASM SHA-256
`958b0f85671915ece54f32928e7cf0ab55dfe75311c4d60ecfdae50ef5c7d08b`.
Separate tests bracket the crossing with nearby loads and reject 13
deliberate discrepancies, including incorrect reactions, a changed
spring compliance, swapped joint laws, a wrong cut, a changed decision
and a spurious approximation warning.

The reference shares the project's beam and joint assumptions, section
dimensions, stress indices and allowable conventions. It does not
cover shell deformation, nonlinear restraints, friction, multiple
operating conditions or certification against a piping code.
