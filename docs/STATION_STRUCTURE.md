# HX-201 station steel against the structural engine

**Status: on hold. No capacity, drift or stability verdict.** The steel file describes geometry only. It has no materials and no supports, so the engine cannot solve it at first or second order. The checks below use only what the [network](examples/industrial-station.json) and the [steel reference](examples/industrial-station.frame.txt) declare. Both files are synthetic.

## Run it

From the repository root, with the WASM module built and the web dependencies installed:

```sh
node experimental/station-structure/assess.mjs --density 7850
node experimental/station-structure/assess.mjs --json
node --test experimental/station-structure/assess.test.mjs
```

The [assessment](../experimental/station-structure/assess.mjs) uses the engine and the workbench's own load sheet, Stabileo export, seat splitter and self-weight helpers. It writes no files. `--density` is a value you enter, because the file has no steel density. Without it, the report gives steel volume and leaves out self-weight.

## Where each pipe support lands

The search radius is 250 mm. The exporter's 5 mm default matches nothing. All 15 matched seats sit exactly 240 mm above the axis of a beam, at midspan.

| Role | Pipe nodes | Basis |
| --- | --- | --- |
| Steel (15) | N11, N12, N22, N28, N30, N31, N48, N51–N56, N58, N59 | One beam under each seat |
| Equipment (6) | N4–N7, N17, N46 | Pump suction and discharge ends, HX-201 nozzles |
| Ambiguous (6) | N1, N3, N10, N14, N40, N41 | No steel, equipment or foundation record |

- **N14** is the main gap: 5.16 kN downward in operation, with the nearest steel axis 1.52 m away.
- **N10** falls in the opening between two portals, 0.72 m from the nearest axis. It carries no load in either case.
- **N1** is an anchor above the open centre of the frame at the origin. The nearest axis is 1.01 m away.
- **N3, N40 and N41** are 1 m above grade. Pedestals are plausible, but none is declared.
- **N4 and N6** are rests at pump suction ends. The files do not say whether a separate pipe support or the pump carries them.

No node is recorded as a foundation. The report lists the 40 steel nodes at base level as candidates only.

## Check the destination before downloading

In the support load report, check the condition count and the totals on nodes, members and unmatched seats. The counts include each condition separately. A nearby member can be ineligible for the load. An unmatched support remains a disconnected node in the merged file. Resolve its physical destination before using the model. For loads on members, use the merged file so the receiver can split the member and apply the offset moment.

**Plant JSON** keeps the original plant coordinates and actions and omits the cached, unplaced Stabileo fragment. Without a destination, the Stabileo download provides a fragment requiring placement. An empty selected file, failed placement or pending export blocks the structural download. Clear the file to deliberately return to fragment export. Files for multiple conditions include a sequence number even when condition names would produce the same filename.

A [separate receiver check](CORE_STATIC_RECEIVER.md) exercises real Stabileo web assembly and both engines on a synthetic rack with known destinations. The HX-201 seats above still need independent confirmation.

## Actions and equilibrium

Forces are those of the pipe on its supports, in kN. Each case is a separate total.

| Share | OPE Fx, Fy, Fz | SUS Fx, Fy, Fz |
| --- | --- | --- |
| On steel | 0.160, 1.055, −29.352 | 0.030, 0.642, −40.347 |
| At equipment | −1.521, 0.286, −7.318 | −0.362, −0.340, 0.198 |
| Ambiguous | 1.361, −1.342, −14.659 | 0.332, −0.302, −11.179 |
| All | 0, 0, −51.329 | 0, 0, −51.329 |

The horizontal forces and the moment about Z sum to zero. The vertical force and the moments about X and Y are the same in both cases, as they must be for the same weight. In operation, 43% of the vertical load does not reach the modelled steel. The report keeps that share visible.

## Reconcile the line sheets with the steel assessment

Open **Twin pumps & exchanger → Deliverables → Line sheets → All runs → Supports → Path totals**. In OPE the six unassigned points carry 14.659 kN downward. Choose **Unassigned** to inspect them. The assessment calls these six points ambiguous because their physical load paths are unknown. The workbench reserves **Ambiguous** for multiple geometric candidates.

The [workbench test](../web/tests/line-supports.test.mjs) compares signed forces and moments for each group and the whole station against this assessment. It also checks all 30 candidate beam actions across SUS and OPE against the independently located seat offsets. Agreement applies to this geometry. The 250 mm search in the workbench considers beams below the node, while the export searches nodes and members around it.

## Saved load sheets

Both `exportStabileoLoads` and `supportLoadEnvelope` now reject inconsistent axes, units, load signs, case identities, reference flags, action categories, duplicate support nodes, nonfinite values and mismatched load counts. Use the unedited `piping-support-loads/2` result from `supportLoadSheet`, including its original `signConvention` text. A reference total cannot be relabelled as a category to add to the steel. Envelopes also require distinct condition IDs and matching support positions, types and entered line-stop stiffnesses. Recalculate legacy or edited sheets. These checks establish consistency of the recorded fields. They cannot detect every change to the underlying pipe model.

## What the engine confirms

- **Connectivity.** The 118 members form 16 separate frames. With no supports, the engine finds 96 zero-stiffness modes: six rigid motions for each frame and no internal mechanism. This probe sets E to 1 MPa only to scale the matrix. The count is the same at 200,000 MPa.
- **Sections.** The engine computes area, inertias and torsion constant from the exact dimensions in the file.
- **Self-weight.** Steel volume is 1.876 m³, or 144.4 kN at an entered 7,850 kg/m³.
- **Refusals.** The file as declared fails on its missing material. The linear and P-Δ probes both stop on a mechanism. The workbench bare-frame solvers refuse the first section record, and the seat splitter refuses N1.

## Seat eccentricity

The 240 mm offset contributes up to 0.29 kN·m at N51 in OPE. For each load category, the export now transfers the moment about the matched node or member axis as M + (pipe position − target position) × F in structural axes. Both export headers identify the included moment and reproduce the pipe support sheet warnings. The assessment checks every exported member load against that independent calculation. Neither the geometric match nor the moment transfer establishes the presence or capacity of a physical shoe. Rerun older exports that moved forces off their original line of action.

## Base demand from statics

For each frame, the report gives the total force and moment that all its bases must supply together. This needs no assumption about fixity. The split between bases does.

Thirteen frames are portals with only two bases. Forces at two points cannot resist a moment about the line joining them, so the base connections or bracing not in the file must supply it. The largest demands are:

| Portal under | Case | Moment about the base line |
| --- | --- | ---: |
| N51 | OPE | 6.46 kN·m |
| N31 | OPE | 5.37 kN·m |
| N54 | OPE | 3.06 kN·m |
| N53 | OPE | 3.01 kN·m |

For N51 this is 1.174 kN along X at 5.5 m. These are demands to design for, not checks passed.

## Holds

| Hold | What would clear it |
| --- | --- |
| Material | Material and grade for all 118 members |
| Restraints | Base fixity and foundations for each frame |
| Ambiguous supports | A supporting structure for N1, N3, N10, N14, N40 and N41 |
| Equipment path | Pump and exchanger weights, attachments and foundations |
| Unloaded steel | Purpose and loads of frames 2 and 3. They stand under N1 and HX-201 but nothing links them |
| Seat hardware | Shoes or rigid arms. Bare pipe clears the steel by 36 mm, and the 50 mm insulation overlaps it by 14 mm |
| Actions | Wind, seismic, tray, deck and live loads |
| Friction equilibrium | A review of other friction coefficients. The engine cut short its search for other equilibria |
| Bare-frame scope (tool) | The workbench solver takes only frame members with declared equal bending inertias. This file has H and I sections and truss braces |

Adding materials and supports is therefore not enough to run the workbench solver on this file. The bare-frame solver still needs support for the member types and section properties in this file.

## Scope

One operating condition, OPE and SUS totals only. The pipe solve treats every support as rigid ground, so its loads do not include steel flexibility. Matching is geometric and does not prove a connection. The [tests](../experimental/station-structure/assess.test.mjs) check roles, load balance, hand statics, rank and refusals. They also remove a beam to confirm that its load moves to the ambiguous share. They do not validate the steel.
