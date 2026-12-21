# Core 15 · Governing cuts on a reducing tee

A DN150 header splits at N11. On the DN65 branch the expansion check
governs at the outside of the header, 84.15 mm from the intersection.
Change the branch to DN80 and it governs at the intersection. Apply a
counteracting end couple and the plain tip governs instead. The feed can
also have different governing ends for sustained and expansion stress.

The [free-body calculation](../experimental/code-trace/reducing-tee-reference.mjs)
extends the [equal tee](CORE_13_TRACE.md) and [moving rest](CORE_14_TRACE.md)
checks. Here the only anchor is upstream of the tee. It takes the loads of
both free tips. Each leg has its own sustained and expansion predictions.
The calculation reads no results, axes, section tables or stiffnesses from
the solver.

## Reproduce

Use Node 22.18+ and the WASM built from the checkout under test. From the
repository root run

```sh
(cd web && npm run build:wasm)
node --test experimental/code-trace/{governing,friction,reducing-tee}.test.mjs
```

To write one record per leg with the reference and measured stresses,
selected nodes, expansion decision, error maxima and WASM hash, run

```sh
REDUCING_TEE_REPORT=/tmp/reducing-tee.json node --test experimental/code-trace/reducing-tee.test.mjs
```

The [test](../experimental/code-trace/reducing-tee.test.mjs) calls WASM
`generateReport` with `recordEndActions` and consumes the resulting
[web trace](../web/src/code-trace.ts). It covers three branch sizes, four
orientations (+Y, +Z and ±36.87° from +Y in the YZ plane), three tip load
patterns and all eight combinations of member direction. The 288 reports
represent 36 physical configurations. Reversing a member tests the local
frame and face conventions without changing the installation.

## Results

For the upward inclined branch at the normal load, the branch results are

| Sch 40 branch | Expansion cut | Sustained (MPa) | Expansion (MPa) | Allowable (MPa) | Expansion ratio |
| --- | --- | ---: | ---: | ---: | ---: |
| DN65 | Surface | 70.056 | 223.536 | 274.944 | 0.8130 |
| DN80 | Intersection | 46.780 | 150.867 | 298.220 | 0.5059 |
| DN100 | Intersection | 26.998 | 91.040 | 318.002 | 0.2863 |

All **1,728 stress rows** on 864 legs matched the reference, including
**56 expansion rows above their allowable**. The branch expansion cut was
at the surface in 64 reports, at the intersection in 128 and at the tip
in 96. The test also rejects 16 deliberate corruptions, including wrong
signs, wrong cuts, a missing pressure thrust, the wrong local sustained
credit, a changed verdict and a missing directional tee node.

| Maximum absolute component difference | Measured | Test limit |
| --- | ---: | ---: |
| Reaction or section force (kN) | 9.33e−8 | 1e−6 |
| Reaction or section moment (kN·m) | 8.43e−8 | 1e−6 |
| Relative branch rotation (rad) | 1.72e−14 | 1e−9 |
| Stress or allowable (MPa) | 3.70e−7 | 1e−5 |
| Stress ratio | 1.19e−9 | 1e−7 |

These are numerical reproduction tolerances for this fixture. The sample
WASM SHA-256 was `958b0f85671915ece54f32928e7cf0ab55dfe75311c4d60ecfdae50ef5c7d08b`.

## Free bodies and stress selection

N33 is fixed 0.9 m upstream of N11. The two free tips are N22 at 1.7 m
along +X from N11 and N44 at 1.2 m along the branch unit vector b. The
material has E = 200 GPa and Poisson ratio 0.3. The single condition
`PUSH` has pressure 0.3 MPa, 60 °C operating temperature, 20 °C installed
temperature and 7,000 cycles. The temperature change is free to expand.
Permanent forces and couples act on both tips. The operating increments
include a branch force and couple, twice that load, or a couple selected
to nearly cancel the root moment.

For each cut at p, sum outboard forces F and transport each couple C
from its application point a as C + (a − p) × F. Include nominal steel
and water weight at the centroid of each remaining span in SUS. The
short rigid branch offset is weightless. Both tips contribute to each
feed cut. The reaction at N33 is the opposite wrench. The displacement
range OPE − SUS contains just the operating increments. Project the
wrench into the member frame only to check the signed trace entries.
The stress calculation uses the physical tangent, the tee plane normal
(+X × b) and its perpendicular in the section.

For these Schedule 40 pairs use outside diameter and thickness in mm of
168.3 × 7.11, 73 × 5.16, 88.9 × 5.49 and 114.3 × 6.02 respectively for
DN150, 65, 80 and 100. The reference specializes the welding tee factors
from B31J sketch 2.1 to these dimensions. The intensification factors
use mean diameter and wall ratios. The cut location instead uses **outside
diameter**. The intensified branch cut lies at the run surface when the
branch OD is at most half the run OD. Above that threshold include the
intensified intersection and a plain cut at the surface. Check the outer
tip independently.

Use a 1 mm loss for the sustained area, section modulus and pressure
thrust. For expansion use the nominal section and omit thrust. The normal
stress adds indexed absolute axial force over area to the resultant
indexed bending moment over section modulus. Combine it in quadrature
with the indexed torque over section modulus. The sustained check uses
the project's common bending index in both planes. For expansion the
in-plane and out-of-plane factors act separately. Compare sustained
stress to 138 MPa and expansion stress to 207 + max(138 − S_L, 0) MPa
using the sustained stress **at that same cut**. Select each maximum
ratio independently. For example, on the DN65 upward configuration E8
governs at N33 in SUS and at N11 in expansion.

## Rotation and limits

To check flexibility, integrate the quadratic moment field on each side
of the run surface. Use EI for bending and GJ for twist, both multiplied
by 100 on the rigid offset. Add the connector rotation using compliance
k times mean branch diameter divided by EI. A unit factor represents
the project's near-rigid connector with effective k = 0.0001. Compare
the three components of the N44 minus N11 rotation under sustained and
incremental load. This removes the header rotation.

The linear solver uses directional flexibility for aligned and inclined
branches. The test checks the computed rotation against directional
compliance, then compares it with the former approximation that used
the in-plane factor about every axis. The largest
difference is **4.653 mrad** on the downward DN65 branch with doubled
load. The incremental X rotation is 30.990 mrad with the approximation
and 35.643 mrad with directional compliance. In this statically
determinate tree, changing rotational compliance leaves the cut actions
unchanged. The [restrained branch study](CORE_15_RESTRAINED_TEE.md) measures the
redistribution when another support shares the loads.

These checks cover the implemented linear model and reporting conventions.
They do not establish code compliance, validate the common sustained
index against a standard, or quantify local shell stresses in a tee.
