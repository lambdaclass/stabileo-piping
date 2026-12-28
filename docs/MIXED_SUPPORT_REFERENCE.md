# Mixed supports on the DN 100 spatial line

Run the three operating states together with the original reference suite.

```sh
cargo test -p piping-stress --test calculix_references -- --nocapture
```

The first test uses **derived references**. They reuse the linear solid fields in
[`reference.json`](../crates/piping-stress/tests/data/calculix/reference.json)
from CalculiX 2.24. The test needs no external solver. Its rows in the V&V
log start with `Derived from linear CalculiX fields`. They inherit the original
model, mesh and loads. They provide no new independent mesh evidence.

## Reconstructing the interface

In each source model, remove just the N7 support and apply its upward reaction
as a nodal load on the pipe. This gives the same linear boundary conditions
at the two ends of each series. For the rest series the
[generator](../crates/piping-stress/tests/data/calculix/generate.py)
uses GAPUNI to choose the closed seats and saves linear solutions with those
seats restrained. N2 and N4 stay closed with positive forces at both ends.
For the spring series the common supports are linear with a fixed preload.

Keep weight constant. Set temperature to 21 + 129 λ °C and impose
λ (10, −5, 50) mm at N8, using the original constant material properties.
The nodal fields and total load R at the cut are affine combinations of
the sustained and operating solutions, with weights 1 − λ and λ. Apply
the new contact law at N7 **after** forming these fields.

* With springs at N2 and N4, apply an external upward load of 1.07247 kN at N7,
  the hot spring force. Solve for zero vertical travel at N7. The rest provides
  R minus the applied load, which must be positive. At full heating the same
  external load sustains the line with N7 clear. This last reference reuses
  the hot field directly and checks the change of support in the engine.
* With N2 and N4 seated, replace N7 by a spring and solve
  R + 50 u_z = 1.5, with R in kN and u_z in m. Check that N2 and N4 remain
  in compression.

## Measured values at N7

Positive force acts upward on the pipe. The small negative travel at the
closed rest is the beam model's contact penetration.

| N7 | λ | Derived Z (mm) | Engine Z (mm) | Derived Fz (kN) | Engine Fz (kN) |
|---|---:|---:|---:|---:|---:|
| Closed rest | 0.618678 | 0 | −0.001529 | 0.427527 | 0.431572 |
| Open rest | 1 | 8.550530 | 8.470751 | 0 | 0 |
| Spring | 0.504354 | 3.015666 | 2.977539 | 1.349217 | 1.351123 |

The 117 derived comparisons cover XYZ travel at eight nodes and XYZ reactions at five
supports in each state. The original absolute limit is 0.5% of the largest
absolute reference component for the quantity and state. The worst errors
on this basis were 0.16112% in travel and 0.18116% in force (rounded up).
Small components can differ by more in relative terms, as the closed rest
force illustrates. Source checks allow for the generator's rounding to
0.01 N and 10⁻⁸ m.

Eight deliberate changes in isolated test copies were detected. They removed
or reversed the load, retained either old support type, blocked lift, removed
N7 restraint, or scaled only one of temperature and anchor travel. The exercise
covers a single changing contact without friction. Independent temperature and
movement histories, simultaneous changes of several contacts and dynamic
networks need separate tests.

## Direct CalculiX runs

A second test, `mixed_supports_from_direct_calculix_decks`, uses
[`mixed.json`](../crates/piping-stress/tests/data/calculix/mixed.json).
It has **234 separate direct comparisons**. The generator fixes the three load
points chosen above, shares the original DN 100 geometry and material definitions,
and solves the mixed boundary conditions afresh. It never reads the stored
spring or rest fields or any piping solver output. The first three conditions repeat the
points of the derived check. Three additional conditions separate heating and
anchor travel. Each uses a spring at N7 and a 500 N upward external force there.
Weight acts throughout. The additional cases start with no heating or travel,
then test full heating alone and full travel alone.

To reproduce, supply the full path to CalculiX CrunchiX 2.24. The optional
`--decks` argument saves every input, including the rejected contact patterns.
Use a fresh directory. This frame-only generator needs Python and ccx.

```sh
cd crates/piping-stress/tests/data/calculix
out=$(mktemp -d)
python3 -B mixed.py /path/to/ccx --decks "$out/decks" > "$out/mixed.json"
diff -u mixed.json "$out/mixed.json"
```

At 4 and 8 quadratic elements per metre, enumerate the two possibilities for
a single rest and the four for two rests. Of 40 linear static solves, exactly
one state per mesh and load point has positive force at each closed seat and
positive clearance with zero reaction at each open seat. Apply these checks
at the stored precision. The generator removes the nodal weight contribution
from RF and subtracts the prescribed upward point load at N7. The cold load
of a spring remains part of its reaction. In each deck, recovered support forces
plus external load must balance the 26 m line weight (6189.14 N) within the
printing and storage precision.

| N7 | Fine Z (mm) | Fine Fz (N) | Mesh change | Worst engine travel error | Worst engine force error |
|---|---:|---:|---:|---:|---:|
| Closed rest | 0 | 427.53 | 0.179% | 0.0610% | 0.1810% |
| Open rest | 8.55048 | 0 | 0.170% | 0.1610% | 0.0710% |
| Spring | 3.01566 | 1349.22 | 0.067% | 0.1155% | 0.0679% |
| Spring + 500 N, no heating or travel | −5.13397 | 1756.70 | 0.049% | 0.1433% | 0.0464% |
| Spring + 500 N, heating only | −2.74322 | 1637.16 | 0.057% | 0.1623% | 0.0570% |
| Spring + 500 N, travel only | 15.68178 | 715.91 | 0.097% | 0.0976% | 0.0978% |

Each percentage uses the largest absolute fine-mesh component of the same
quantity in the state. Mesh change takes the larger of travel and force.
For example, the closed N7 reaction differs from the beam result by roughly
0.95% of that particular component. This is a static code-to-code comparison
on a synthetic frame. The same limitations on friction and dynamics apply.

## A lifted rest under two sustained patterns

The same DN100 line now carries a spring at N2 (50 kN/m, 1.5 kN
preload) and frictionless rests at N4 and N7. In operation the line
heats from 21 to 150 °C and N8 moves by (10, −5, 50) mm. The reference
uses the existing material, gravity, weight recovery and units. It keeps
the preload in all three states.

On each solid mesh, [held.py](../crates/piping-stress/tests/data/calculix/held.py)
runs all four possible contact patterns for installation, then all four
for operation. It requires a unique admissible pattern for each, using
only CalculiX movement and reaction signs. A ninth deck applies cold inputs
with the operating contact pattern frozen. That last case has no spring
or bearing at N7. Its negative displacement is relative to the absent
seat. It cannot describe cooling back onto a physical seat.

Run these commands from the repository root with CalculiX 2.24. The output
directory for decks must be new. Each deck uses its own scratch directory.

```sh
dir=$(mktemp -d)
src=crates/piping-stress/tests/data/calculix
python3 -B "$src/held.py" /path/to/ccx --decks "$dir/decks" > "$dir/held.json"
cmp "$dir/held.json" "$src/held.json"
cargo test --offline -p piping-stress --test calculix_references mixed_rest_lift -- --nocapture
```

The two meshes use 4 and 8 subdivisions per metre. Two runs of the 18 decks
reproduced the same stored reference. The test compares XYZ displacements
at all eight nodes and signed support forces on the pipe at five nodes in
each state, 117 components in total. A held displacement or force equal
to the installed one can be omitted by the engine. The test requires
explicit values for both quantities at N7, where they must differ.

| Case | N7 Z, solid / beam (mm) | N7 Fz, solid / beam (N) | Mesh change | Worst travel error | Worst force error |
|---|---:|---:|---:|---:|---:|
| Installed SUS | 0 / −0.01007 | 2,841.06 / 2,842.45 | 0.054% | 0.129% | 0.049% |
| SUS with operating contacts | −34.91049 / −35.00362 | 0 / 0 | 0.149% | 0.207% | 0.026% |
| OPE | 2.08832 / 1.98454 | 0 / 0 | 0.162% | 0.213% | 0.043% |

The existing 0.5% criterion uses the largest absolute fine-mesh component
of each quantity in each state. For N7 in operation, the opening differs
by 0.104 mm, about 5.0% of the local opening. The installed beam also has
a small displacement into the seat. The rest state agrees in both models.
This synthetic static test does not cover anchor moments, friction,
transients, operator loads or measurements.
