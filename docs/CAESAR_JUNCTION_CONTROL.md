# CAESAR II junction control: the untyped junction of model E

**26 December 2026 · Diagnostic only**

The five expansion cases of model E support a plain-junction hypothesis. The three original ends carry unit bending factors with no generated offset. The measurable rotations show no detectable added flexibility in the loaded directions. One case lacks a reliable flexibility control. The [paired solve](CAESAR_PEAK_GROUP.md#isolating-the-remaining-32-expansion-differences) tests this reading of the export. The physical branch type remains unconfirmed.

## Method

[junction-control.mjs](../experimental/caesar-mechanics/junction-control.mjs) reads only the CAESAR II input and output. No Stabileo result enters, so the comparison error cannot choose the hypothesis. It builds on [tee-evidence](CAESAR_TEE_EVIDENCE.md), which could not classify this model: its expansion cases print stresses only, and its global control band was unusable.

- **Expansion states.** Each expansion label names two cases. Their printed end actions and rotations are subtracted, and nested labels are resolved. All five expansion cases resolve.
- **Target.** A 90° junction of three elements whose `SIF` record names the node but leaves the type, the factors and the branch node blank. Model E has one. Its other eight junctions are typed.
- **Null controls.** Plain pipes with no junction at either end and only plain neighbours of the same section. The input alone selects them: 44 pipes.
- **Positive controls.** The eight typed junctions of the same export, in the same states.

## Result for the target

| Question | Test | Target, 5 expansion cases | Controls |
|---|---|---|---|
| Unit bending factors? | Printed bending stress over the stress from the differenced end moments | 15 of 15 leg ends within 2 × 10⁻⁶ of one. Printed columns are 1 and 1. Bare stress 3 to 88 MPa. | Null: 1.0000 at 287 pipe ends over the five states. Typed: 64 of 73 leg ends above 1.002, up to 1.677. |
| Unit torsion factor? | Printed torsion stress over Mt/2Z | 4 leg ends measurable, within 3 × 10⁻⁶ of one | — |
| Added flexibility? | Relative end rotation of each leg minus the beam rotation from its end moments | 12 of 12 measurable closures inside the band. Residual 0.33% to 0.34% of the pipe rotation. | Null median 0.11% to 0.34%, worst 0.6% to 1.3% in the four usable states. Two typed branches leave 12% and 21% in every state. |
| Generated offset? | Output node beside the junction that the input lacks | None in any state | Present at six typed junctions, unresolved at two |
| Hidden link or load? | Sum of the three printed end actions at the node | Balanced to 1 × 10⁻⁷ in force and moment | Cannot be formed at typed junctions: the branch record starts at the generated node |

The residual of about 0.34% appears equally on the target, on the plain controls and on typed legs. It is a uniform scale effect, of the size of the modulus ratio measured in ROTATION_E2 (historical study), not local flexibility. Written as a flexibility factor it gives at most 0.024 on the target. The two typed branches that open give about 1.3 to 1.5.

## What the evidence allows

- The reference stresses at the three leg ends of this junction were built with factors of one in all five expansion cases. This is measured, not inferred from the blank record.
- The reference adds no joint rotation there along the loaded directions and generates no surface node.
- A comparison run that models this junction as plain is therefore supported by reference evidence alone. It should be a labelled second run, as recommended for model C. The default assumption and its differences stay visible.

## Limits

- **One state has no flexibility verdict.** In the third expansion case the control band is unusable (95th percentile 12%), so its three closures are withheld. The factor, offset and balance tests still hold there.
- **Flexibility is excluded only where moment acts.** A direction with no moment on a leg stays untested. All three legs are plain and none is shared with another junction.
- **The band is coarse.** It is twice the worst ordinary pipe, about 1% to 3%. Flexibility below roughly k = 0.2 on the branch would pass unnoticed.
- **Axial and pressure factors are not tested.** Only bending and, where torsion acts, torsion.
- **Stress factors, not allowables or the code equation.** The export states B31.3 Chapter IX. The test checks the printed bending and torsion components, not how they combine.
- **Positive controls are imperfect.** One typed junction prints unit factors and its implied factor drifts 0.7% to 1.3% in two states. This is unexplained and does not involve the target.
- **Scope.** Expansion cases of this one pair. Sustained and operating cases, skewed junctions and `CNODE` links are outside it. The generated node is an observation from these exports, not documented CAESAR II behavior.
- Stabileo differences at this junction were not read. Whether a plain junction removes them is a separate, later measurement.

## Run it

```sh
node experimental/caesar-mechanics/junction-control.mjs INPUT.XML OUTPUT.XML
node --test experimental/caesar-mechanics/junction-control.test.mjs
```

The output holds aggregates and ordinal target numbers only: no names, paths, node numbers or dimensions. The ten tests use an invented, statically determinate tee. They cover a plain junction, the label difference, a factor hidden behind a printed one, a torsion factor, joint flexibility with unit factors, unbalanced end actions, a typed junction as control, input-only control selection, an unusable band and the command's output.
