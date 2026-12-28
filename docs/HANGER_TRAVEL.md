# Vertical spring travel by condition

Open **Deliverables → Hanger table**. Each line pairs the installed sustained case (SUS)
and the operating case (OPE) for one spring and one condition. Follow the condition ID
and both load case numbers when checking the displacement and restraint reports. The
same values and warnings appear in the printable table and CSV.

**Positive travel means the pipe moves up relative to the fixed spring seat.** Both DZ
columns use the undeformed model geometry as zero. Travel uses the installed, loaded
position as zero for that condition.

$$
t_i = u_{z,\mathrm{OPE},i} - u_{z,\mathrm{SUS\ installed},i}
$$

The difference is taken in metres before display conversion to mm or inches. A spring
can move upward while remaining below its modelled position.

## Read a real row

Load the public [rack example](examples/rack-restraints.json) as a piping network.
The ordinary piping solution for N3, **Corner hanger**, gives the following values
in condition HOT. This example uses the piping solution with a fixed spring seat.
The separate coupled rack study has its own support motions.

| Quantity | Value |
| --- | ---: |
| Input rate | 80 kN/m |
| Input preset at zero DZ | 0.700000 kN |
| Installed SUS, L2 | −1.266434 mm |
| OPE, L1 | −0.688592 mm |
| Signed travel | **+0.577841 mm** |
| Held SUS, L3 | −3.391629 mm |
| Installed SUS FZ | +0.801315 kN |
| Reported OPE FZ | +0.755087 kN |

The retained support state in L3 would give +2.703036 mm. It answers a different
question. The table always uses the installed state in L2. The tabulated values above
were rounded separately after subtraction.

## What the model represents

- [Spring assembly](../crates/piping-stress/src/compiler.rs) places a vertical spring
  at the node. The preset is an upward force at zero geometric displacement.
  At the solved displacement, the raw spring force on the pipe is the active preset
  minus the rate times DZ. A dash indicates a missing preset input. A recorded zero is displayed numerically.
- [Operating case settings](../crates/piping-ir/src/model.rs) can remove the preset
  in OPE alone through `withoutHangerPreset`. SUS retains it. The table identifies
  that condition. [Reaction reporting](../crates/piping-stress/src/check.rs) can
  scale the operating reaction range for modulus and cold spring and use held
  support reactions as its base. The table preserves the reported FZ on the pipe.
  Dividing the difference in reported forces by the rate can give an incorrect travel.
- An imposed motion at a restrained anchor can move the pipe at a nearby spring.
  The current static spring model has no moving seat input. Rust rejects a nonzero
  node displacement at the spring or a condition movement prescribing a spring DOF,
  including an explicit zero. All-null case movements leave the node default in
  effect. A zero in the legacy node displacement vector is inert. A model with a
  moving spring seat would need solved seat and pipe positions in both states.
- [Design Spring Hangers](../crates/piping-stress/src/hanger_design.rs) releases the
  spring in its second sizing pass and replaces it with an upward force. The table
  describes the actual model after solving with its installed stiffness. A catalog
  recommendation, a drawing of a constant hanger or a hydrotest with locked springs
  cannot establish its operating stroke.

## Missing evidence and travel limits

A warning in place of travel means that the input or the paired solution needs
review. Recalculate before using that row. The table rejects missing, duplicated,
unverified or mismatched cases, ambiguous nodal readings, invalid rates, unsupported
motion and non-finite vertical displacements. It checks the signed displacement
against the same condition's EXP result when supplied. Bend points, held SUS and
differences between operating conditions cannot replace a missing node reading.
A missing reaction table leaves FZ unavailable, even when both displacements exist.

There is a separate check for damaged saved readings. The legacy reader can fill a
missing component with zero. If an existing spring row has an incomplete SUS or
OPE force vector or an incomplete SUS, OPE or EXP motion record, the reader marks
the calculation evidence incomplete before those defaults can become verified
readings. This applies to both the primary results and per-condition arrays.
Other result tables retain their diagnostic rows with an unverified warning.
The original report is withheld, and reopening the normalized file keeps the hold
until a new calculation supplies the missing evidence.

For a directional stroke review, verify the hanger tag, model and revision, the
manufacturer or field record, units and the installed reference position. Obtain
separate available upward and downward distances from that position. Confirm that
the installed SUS position used for each condition corresponds to the recorded
reference. If the record instead uses the geometric zero, convert it to the matching
reference before comparing. Splitting a nominal total travel in half or deriving
limits from the rate and preset has no basis in these inputs.

For confirmed distances U and D from the applicable installed position, remaining
travel is U − t upward and D + t downward. A negative value identifies the side
exceeded. A zero is at the stated limit. Retain the sign and full precision before
rounding. Missing data leaves the corresponding check open. Static endpoints do
not establish extrema along an operating cycle or a transient.

### Review the remaining stroke

1. In **Deliverables → Hanger table**, pick a spring and condition. Check the SUS and OPE case numbers and the two DZ readings.
2. Enter the confirmed **Up** and **Down** distances for that installed position, in the units shown, and a source or revision. Both fields are required. An explicit zero means a known stop. A blank leaves the preview incomplete.
3. Read the preview and use **Apply limits** or Enter. Reports, CSV and Print use the applied values only. The review uses unrounded travel in metres before display conversion. Values at either stop get a warning. Negative remaining travel identifies the exceeded side. **Clear** removes the selected pair. **Undo limits** and **Redo limits** reverse the last change, including a file load.
4. Use **Save limits** before changing projects or model geometry. The separate review file stores distances in metres with the spring ID, condition, source and network fingerprint. **Load limits** replaces all applied limits together and requires the same serialized network. A failed load leaves the existing review untouched. The limits remain outside the solver inputs and project file.

For an exercise on N3 in the public rack example, enter **1 mm** up and **2.5 mm** down. Travel is +0.577841 mm. About 0.422159 mm remains upward and 3.077841 mm downward. Reduce the up value to 0.5 mm to exercise the overtravel warning. These example distances are invented. The workbench does not verify the source document or the installed position. This review concerns variable vertical springs with fixed seats. Constant supports, end stops that modify the load path and motion during a transient need additional modeling.

## Independent check

Run from the repository root with the existing web WASM module.

~~~sh
cd web
node --test tests/hanger-travel.test.mjs tests/hanger-stroke.test.mjs
~~~

The test turns the public [two-node example](examples/pressure-contact.json) into
a vertical 5 m DN150 Sch 40 bar at installation temperature with zero flow and
pressure input. The lower node is an anchor and the upper node has a 120 kN/m
spring with a 3 kN preset. The reference uses axial equilibrium with E = 200 GPa,
OD = 168.3 mm, wall = 7.11 mm and the specified steel and water densities. It uses
no solver reactions or displacements to obtain the expected values.

For axial stiffness K = EA/L, spring rate k, total distributed weight W, imposed
anchor shift a, and preset change ΔP between SUS and OPE, the reference is

$$
u_{z,\mathrm{SUS}} = \frac{P-W/2}{K+k},
\qquad t = \frac{Ka+\Delta P}{K+k}.
$$

| Condition | Anchor shift (mm) | ΔP (kN) | Expected travel (mm) |
| --- | ---: | ---: | ---: |
| UP | +4 | 0 | +3.996670 |
| DOWN | −2 | 0 | −1.998335 |
| NO-H | 0 | −3 | −0.020813 |
| STILL | 0 | 0 | 0 |

The test also checks the independent SUS and OPE forces for this unit-modulus-ratio
example, reverses the order of the case list, exercises both unit systems and
checks the warnings in HTML and CSV. Negative controls move the spring itself,
remove the installed case while retaining held SUS, and corrupt individual
positions, condition IDs and verification flags.
