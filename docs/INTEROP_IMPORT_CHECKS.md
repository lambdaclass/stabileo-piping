# Restraint conditions on import

A CAESAR II node can carry several restraints. The importer combines them into one support. This page describes what that support keeps, what the import reports, and which losses remain. It applies to the neutral file (CII) and to the CAESAR II input XML, which share the same mapping.

## CAESAR II supports

**A guide no longer holds a horizontal pipe up.** When a guide shared a node with a limit stop, a hanger or another directional restraint, and the node had no plain rest, the importer also fixed the vertical direction. A guide beside a spring hanger replaced the hanger rate with a rigid support. The guide now acts only across the pipe in the horizontal plane, as it already did when alone. On a vertical pipe it still holds both horizontal directions.

**Conditions the support cannot carry are reported.** These reports do not change the network. Review each approximation before using the model.

| Warning | Meaning |
| --- | --- |
| `ciiFrictionLoss` | The combined support has no friction, or uses a larger coefficient from another restraint at the node. Lists each restraint and its coefficient. Friction on a link between two pipe nodes is listed too. |
| `ciiStiffnessLoss` | A finite stiffness is not in the combined support. Previously `ciiStiffness` could say it was preserved, for example on a one-way rest or an anchor. |
| `ciiStiffness` | The stiffness is in the network. |
| `ciiGap` | Now also lists gaps on anchors, which are imported as fully fixed. |

Friction is kept on rests, guides combined with a rest, and limit stops combined with a rest. A double-acting vertical restraint has no such support type, so its friction is reported. Turning it into a rest would keep the friction but let the pipe lift. That choice belongs to the engineer.

## Before using the results

1. Read `ciiFrictionLoss`. Without friction, thermal movement at those nodes meets no sliding resistance, so anchor and nozzle loads can be too low. Decide for each node whether a rest with friction represents the actual support.
2. Read `ciiStiffnessLoss` and enter the support stiffness by hand where it matters.
3. Reimport and solve any model imported earlier that has a guide with a hanger, or with a limit stop and no rest. The earlier import had a vertical support that the source file does not contain.

## Evidence

The [regression tests](../crates/piping-interop/tests/restraint_conditions.rs) use synthetic models only. They cover both axes, a riser, a hanger, unequal friction, finite stiffness, a skipped restraint, anchor gaps, the XML path and a PCF to CII transfer.

On 21 December 2026 the importers before and after the CAESAR II change were compared on a private local set of 22 CII, 18 XML and 86 PCF files. Of these, 104 import. The other 22 are rejected with the same message by both versions, including XML files that are not input exports. All imported networks were identical. The new report listed 139 restraints in six CAESAR II files whose friction had been dropped without notice. No file in the set had finite restraint stiffness, or the guide arrangement corrected here. Only synthetic cases show those two.

No CAESAR II process was available. The guide direction follows the [XML importer notes](../crates/piping-interop/src/caesar_xml.rs), which were matched against exported CAESAR II output. Solver results were not compared for this change.

```sh
cargo test --locked --offline -j 2 -p piping-interop
```

## Losses that remain

CAESAR II input

- Friction, finite one-way stiffness and anchor gaps are reported and stay outside the model.
- A combined hanger loses its cold load, with `ciiSupportApproximation`. An unsized hanger combined with other directional restraints also reports the rigid vertical assumption in `ciiSupportApproximation`.
- A rest with a guide on a vertical pipe is two-way, with `ciiSupportApproximation`.
- Two restraints across the pipe with different gaps use the larger gap. Only the general `supportsMerged` note appears.

## PCF assumptions and omissions

When an import yields a usable network, review the source line in each warning. An omitted segment can separate a line from its equipment. Check connectivity and support counts against the original drawing before solving.

| Warning | What to check |
| --- | --- |
| `pcfComponentOmitted` | A pipe or bend lacks usable endpoints, a bend lacks its centre, or a support lacks coordinates. Restore the missing geometry in the PCF. |
| `pcfMissingBore` | A segment has no usable bore and is absent. A straight pipe can still use a single endpoint bore or a supported [component bore](INTEROP_TRANSFER.md#local-exchange-evidence). |
| `pcfBranchOmitted` | An olet has a centre but no usable branch point. A header marking does not create the branch pipe. |
| `pcfHangerAsRest` | A hanger without a positive rate enters the support combination as a rest. Check the spring rate and cold load. |
| `pcfAssumedFriction` | The final support uses an assumed friction coefficient of 0.3. A merged anchor carries no such assumption. |

The [PCF tests](../crates/piping-interop/tests/pcf_assumptions.rs) cover partial geometry, missing rates, explicit springs and merged anchors. The [workbench test](../web/tests/imports.test.mjs) checks that the source warnings survive edits, undo, reload and a saved copy.

Replaying 86 private PCF files through the previous and rebuilt WebAssembly importers produced 75 identical networks and 11 identical rejections. The new warnings identified 191 assumed friction coefficients across 50 files and one hanger without a usable rate. The geometry omission checks use synthetic cases. This comparison checks import behaviour only.
