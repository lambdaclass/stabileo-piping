# Core 14 · Friction at a moving pipe rest

Which load goes to the rack, and which run governs the pipe check? In the
`DRAG` example the frictionless repeat gives the largest sustained stress,
**7.644804 MPa**. The expansion check comes from the run with friction. Its
allowable uses **5.854028 MPa** at that cut in that run. Substituting the
envelope maximum changes the allowable even though both numbers belong to
the same pipe, support and operating condition.

The [reference](../experimental/code-trace/friction-reference.mjs) extends
[Core 13](CORE_13_TRACE.md) with a frictional rest. It uses beam compliance,
static equilibrium and a scalar root search. It reads geometry, loads and
material data from the fixture. It takes no displacements, support reactions,
section properties or winning ends from the solver.

## Reproduce

Use Node 22.18+ and the WebAssembly package from the checkout under test.
From the repository root run

```sh
(cd web && npm run build:wasm)
node --test experimental/code-trace/{governing,friction}.test.mjs
```

The [test](../experimental/code-trace/friction.test.mjs) runs 11 load scenarios in
both directions of E7 with the friction envelope off and on. Each of the 44
reports comes from WASM `generateReport` and passes through the web
[code trace](../web/src/code-trace.ts). For the 22 single-run reports the
test also calls `supportLoadSheet`. An envelope can take different components
from different runs, so the equilibrium comparisons use simultaneous actions
from a single run.

## Independent calculation

Use the 3 m horizontal DN150 Schedule 40 span and material in Core 13 with
N11 fixed and a rest at N22. Take +X along the span and +Z upwards. The
installed temperature is 20 °C, pressure is 0.3 MPa and the coefficient of
friction μ is 0.35. Forces are in kN, lengths in m and moments in kN·m.
For tip force F, tip couple M and positive distributed weight w, the free
translation of the tip is

```text
Cx = L/(EA)                        Cy = L³/(3EI)
x = Cx Fx + α ΔT L
y = Cy (Fy + 3 Mz/(2L))
z = Cy (Fz − 3 My/(2L) − 3 w L/8)
```

The contact idealization uses normal stiffness kn = 10000/Cy and tangential
stiffness kt = μ kn. The moving base has translation b in operation and
zero translation in the installed case. The normal reaction on the pipe is
R = (bz − z)/(Cy + 1/kn). Every case here has R > 0.

Write p = (x − bx, y − by). The horizontal load f **on the base** and the
relative tip motion satisfy p − diag(Cx,Cy) f = d f. In stick, d = 1/kt.
If the resulting force magnitude exceeds μR, increase d until

```text
(px/(Cx+d))² + (py/(Cy+d))² = (μR)².
```

The left side decreases monotonically. Bisect between 1/kt and |p|/(μR).
This accounts for the different axial and bending compliances even when
sliding is oblique. Set f to zero for the frictionless repeat.

The rest acts on the pipe with (−fx, −fy, R). The support load sheet carries
the opposite force. The anchor follows from force and moment balance. The
test also checks the sheet's friction increment `Ff` at both supports by
subtracting the frictionless operating load from the operating load with
friction. Reversing E7 exchanges the start and end flags and reverses local
Mz. The physical forces remain in global axes.

For each end, use the [Core 13 straight-pipe equations](CORE_13_TRACE.md)
with a 1 mm corrosion allowance for sustained stress and nominal dimensions
for expansion. Include pressure thrust once in sustained stress. Take the
signed operating minus sustained actions for expansion. Compare the two
ends and then the two friction variants independently for each ratio.

The project uses the sustained stress at the same cut and in the same
friction variant to calculate each expansion allowable. This is a modeling
choice. The reference checks that the implementation follows that choice.
It does not establish whether the choice complies with the applicable code.

## Results

The table gives operating drag **on the base** with friction enabled. The last
two columns identify the envelope winners. μ denotes the friction run and 0
denotes the frictionless repeat. Stick and slide are classifications of the
reference solution. The sheet reports contact closure and force components.

| Scenario | State | fx (kN) | fy (kN) | Sustained | Expansion |
|---|---|---:|---:|:---:|:---:|
| STICK | Stick | 0.291209 | 0.388278 | 0 | 0 |
| BELOW | Stick | 0.720741 | 0.960988 | 0 | 0 |
| ABOVE | Slide | 0.714948 | 0.980364 | 0 | 0 |
| HEAT | Slide | 0.580697 | 1.065390 | 0 | 0 |
| COOL | Slide | −0.291177 | 1.177914 | 0 | 0 |
| BASE | Slide | −0.933124 | 1.037781 | 0 | 0 |
| REVERSE | Slide | 0.582656 | 1.064320 | 0 | 0 |
| OVERLOAD | Slide | 0.023943 | −1.213133 | 0 | 0 |
| DRAG | Slide | 1.117462 | −0.472804 | 0 | μ |
| COMPRESSION | Slide | 0.580697 | 1.065390 | μ | 0 |
| BOTH | Slide | 1.066550 | −0.578565 | μ | μ |

The first three fixtures set the *trial* sticking force to 40%, 99% and
101% of the friction limit along a 3:4 direction. `BASE` moves the rest by
(3, 1, 2) mm. `REVERSE` reverses transverse drag between installed and
operating states. `OVERLOAD` reaches an expansion ratio of 1.202020 in the
friction run and must return a failed expansion row.

The local run used Node 26.13.1 and a rebuilt WASM binary with SHA-256
`e27f5dbf333b713f65886c64d6a07ca6e23a6a77b47cd1778a2c155087103184`.
All 44 comparisons, one coverage check and 10 negative controls passed.
Both movement regressions below also passed. Together with Core 13 this
gives 137 passing tests.

| Quantity | Largest absolute difference | Absolute tolerance |
|---|---:|---:|
| Force (kN) | 1.60 × 10⁻¹² | 10⁻⁹ |
| Moment (kN·m) | 4.36 × 10⁻¹³ | 10⁻⁹ |
| Tip translation (m) | 5.49 × 10⁻¹⁶ | 10⁻¹² |
| Stress or allowable (MPa) | 2.61 × 10⁻¹² | 10⁻⁹ |
| Ratio | 7.70 × 10⁻¹⁵ | 10⁻⁹ |

The negative controls change copies of calculated results. They cover signs
of axial force and bending moment, end selection, friction variant, sustained
credit, swapped drag components, tip motion, anchor reaction, load on the
rest and friction increment. They test the independent comparison itself.

## Prescribed pipe travel and seat translation

The moving rest uses `node.imposedDisplacementM` for base translation.
The separate `stressData.cases.HEAT.movements[22]` field prescribes pipe
degrees of freedom. A nonlinear rest cannot impose those displacements.

Before the fix, setting the latter field to
`[0.003, 0.001, 0.002, null, null, null]` silently left the operating
reaction at (−0.580697, −1.065390, 3.466769) kN. The regression now
requires `solveStress`, `supportLoadSheet` and `generateReport` to reject
this case with the condition, node and unsupported axis. An explicit zero
is a constraint as well. The tests retain valid movement of the rest base.

A second regression checks both a legacy 20 mm translation on a free pipe
node and a zero movement targeting a deleted node. An internal contact
ground may have the deleted ID. It cannot represent an actual pipe node.
The three static commands above and `designSpringHangers` now reject both
inputs. Hanger sizing checks its released operating model. Existing
models relying on silently ignored translations will need to correct the
support or remove the unintended movement before solving.

The [browser regression](../web/tests/caesar-review.test.mjs) prescribes
100 mm along the Y axis of a yielding spring at N1. The ordinary JSON
import reports the unsupported movement in OPE1 and leaves the previous
model open. A stress-only draft retains the 100 mm input for inspection
with coupled reports disabled. Both the backbone and cycle reviews reject
the prescribed stop movement before reporting travel.

The comparison shares the solver's penalty law, small-displacement beam
assumptions and stress conventions. It covers one seated rest under two
static load states. It does not establish friction history across a cycle,
lift-off, several interacting contacts, frame feedback, fitting stresses,
or agreement with physical test data.
