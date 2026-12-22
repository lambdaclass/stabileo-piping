# Pipe sizes on import

A network stores each pipe as a DN and a schedule. CAESAR II files give an outside diameter and a wall. PCF files give a nominal bore and, at best, a schedule inside a description. This page describes how the importers translate one into the other, what they report, and what remains open.

Reimport any model that came from a PCF, or from a CAESAR II file with walls other than Schedule 10, 30, 40 or 80. Saved projects keep the sizes they were imported with.

## CAESAR II

Stress uses the diameter and wall in the file. Flow, heat loss, surge, clearance, material lists and PCF export use the catalog pipe. The two must agree, or the import must say so.

- **All catalog schedules are tried.** Before, only 10, 30, 40 and 80 were. A DN 15 XXS pipe became Sch 80, whose bore area is almost five times as large, and hydraulics used that bore.
- **NPS 30 maps to DN 750.** It became DN 600, because the search skipped sizes that have no Schedule 40.
- **`ciiPipeNotExact` is stricter and gives the consequence.** It appears when the wall differs by more than 0.08 mm or the diameter by more than 0.15 % (0.06 mm at least). The earlier limits were 5 % and 1 %. The message now gives the catalog dimensions and the change in bore area.

The CAESAR II input XML follows the same path.

## PCF

**A declared schedule is used.** The importer gave Schedule 40 to every component, even when its description said Sch 160. It now reads, from the component and from the `MATERIALS` entry of its `ITEM-CODE`:

- `ITEM-DESCRIPTION` and `DESCRIPTION`: `SCH 80`, `SCH40`, `SCHEDULE 10S`, `S-STD`, `XXS`, `STD WT` and similar.
- `SCHEDULE`.
- `WALL-THICKNESS` or `WALLTHICKNESS`, in the unit written there or in the bore unit. It must match a catalog wall within 0.08 mm.

All declarations on a component must name the same wall at its DN. Otherwise the default stays and the import reports the line. Runs with different walls are no longer merged into one pipe, so a network can have more elements than before.

**Other corrections**

- NPS 30 has no Schedule 40. The default produced a network that failed validation. It is now Standard weight, and the import says so.
- NPS 1/2, 3/4, 1 1/4, 30 and 36, and bores such as 12.7 mm, are exact. They used to raise `approximatedBore`.
- A bore equal to an outside diameter is read as that pipe, with a warning. 48.3 mm used to become DN 50 without one.
- `INCHES` is accepted. Any other unknown bore or coordinate unit stops the import. It used to be read as millimetres.

| Warning | Meaning |
| --- | --- |
| `pcfScheduleRead` (new) | Schedules taken from the file, with the number of components for each. |
| `pcfScheduleUnresolved` (new) | A wall is declared but was not used: it is not a schedule, it is not in the catalog for that DN, or two declarations disagree. Gives the reason and the schedule in the model. |
| `pcfAssumedUnits` (new) | `UNITS-BORE` or `UNITS-CO-ORDS` is missing and was read as millimetres. |
| `assumedSchedule` | Now counts the components that declare nothing, and lists their lines when others in the file declare a wall. |
| `approximatedBore` | The bore is outside the nominal sizes or also matches the OD of another DN. The importer keeps the nominal interpretation for 88.9 mm (DN 90) and 101.6 mm (DN 100) and names the alternative OD in the warning. |

## Before using the results

1. Enter the wall for each `pcfScheduleUnresolved` line.
2. Read `assumedSchedule` when it lists lines. Tees, flanges and valves often declare no wall. They stay at Schedule 40 between heavier pipes, which adds a change of section that the line may not have.
3. For `ciiPipeNotExact`, check whether the bore area change matters for flow and heat loss.

## Evidence

The [regression tests](../crates/piping-interop/tests/import_dimensions.rs) use synthetic models. One imports every catalog pipe through a CII file and checks that its wall survives.

On 22 December 2026 the importers before and after this change were compared on a private set of 23 CII, 13 XML and 82 PCF files without duplicates. The same 101 files import and the same 17 are rejected, with the same messages.

| | Before | After |
| --- | --- | --- |
| CII and XML elements whose catalog bore area is off by more than 5 % | 1,287 of 4,900 | 0 |
| Largest difference | 383 % | 2.3 % |
| `ciiPipeNotExact` warnings | 66 | 27 |
| PCF components with a schedule read from the file | 0 | 1,153 |
| PCF components on an assumed schedule because they declare none | all | 1,047 |
| `approximatedBore` warnings | 774 | 30 |
| PCF networks that fail validation | 1 | 0 |

The warning counts predate the added check for nominal bores that match the OD of a different DN, including 101.6 mm. That check keeps the same size selection.

The 4,900 elements leave out 1,185 whose wall is about 0.01 mm. Those files already raise `ciiThinWall`, and no catalog pipe represents them. In the PCF files, 39 % of the pipe length now has a wall other than Schedule 40, across 52 of 71 networks. Another 46 `pcfScheduleUnresolved` warnings, in 12 files, are left for review. Pipe length per DN and supports did not change, except in one file where a 1.3125 in bore now reads as DN 25 instead of DN 32.

No CAESAR II process was available. The private corpus comparison covers imports only.

Two [browser scenarios](../web/tests/import-warning-review.test.mjs) check the worksheet and CSV after import. In CW-205 the first pipe declares Schedule 160, the second declares an 8.56 mm wall and the third declares both Schedule 80 and a 6.02 mm wall. The third retains Schedule 40 and the review shows the conflict and bore ambiguity at line 13.

A separate [hydraulic regression](../web/tests/import-audit.test.mjs) uses three DN 100 pipes in series with a fixed demand of 10 L/s. The 13.49, 8.56 and 6.02 mm walls give velocities of 1.670, 1.348 and 1.218 m/s. Each is checked against flow divided by bore area to 10⁻⁸ m/s. This checks the transfer of sizes into hydraulics, without validating head losses or the catalog dimensions themselves.

```sh
cargo test --locked --offline -j 2 -p piping-interop
```

## What remains

**Catalog.** It was compared with the text of ASME B36.10M-2004, the only edition available locally. No value was changed.

- Walls differ from that edition by at most 0.03 mm and diameters by at most 0.4 mm, from rounding.
- DN 100 Sch 60, DN 125 Sch 30 and DN 150 Sch 30 are walls that edition lists without a schedule number. DN 90 XXS is not in it. Check these against the current edition.
- That edition has schedules the catalog lacks: 30 for DN 15, 20, 32 and 90, XXS for DN 250 and 300, 5 for DN 350 to 600 and 750, and 20 for DN 900.
- DN 550, 650, 700, 800 and 850 are missing. A PCF or CII file with these sizes gets a neighbouring DN, with a warning.
- The stainless schedules (B36.19M) were not compared.

**Importers**

- A PCF network cannot store a wall outside the catalog. Special walls stay at the default with `pcfScheduleUnresolved`.
- A reducer that names two schedules stays unresolved. The order of the two is not defined.
- The wall on `WELD` records (`THICKNESS/RATING`) is not read.
- Components without a declared wall do not take the wall of the pipe beside them.
- A bore far outside the catalog, such as 89 in, still maps to the nearest DN with `approximatedBore`. Without `UNITS-BORE`, a 4 becomes DN 15.

## Component masses on PCF import

The importer checks every header for coordinates, bores and weight. Equivalent repeated units are allowed. An unsupported unit or a change of scale stops the import at the source line. For valves, flanges and inline equipment, an explicit unit on `WEIGHT` must agree with the header. A duplicated, negative, non-finite or malformed weight stops the import. A value with neither header nor suffix uses kilograms with a `pcfAssumedWeightUnit` warning.

- The static model adds the valve mass once. Angle and three-way valves split it evenly among modelled arms.
- A missing or zero value adds no component mass and raises `componentNoWeight`. Review the equipment list before transferring reactions.
- A positive weight on a supported flange or inline part replaces the steel shell on the face-to-face span. The original pipe bore, insulation, beam stiffness and hydraulic loss model stay in use. The importer treats the stated value as dry mass spread uniformly over that span. Confirm this interpretation, particularly on insulated or eccentric equipment. Angle and three-port components divide the dry mass equally among the arms. The schedule and BOM count spans, so one assembly can occupy multiple rows.
- `pcfComponentMass` identifies the original record and receiving edge. `pcfComponentMassOmitted` flags a discrepancy in the count of weighted spans after topology cleanup. Duplicate spans with conflicting masses stop import. No component mass is transferred to another edge when a disconnected span is removed.
- The model stores each positive replacement in `stressData.inlineComponents` by edge ID. Stale keys, nonpositive values, overlaps with recorded sections and incompatible edge types are errors. The beam compiler stops if a bend trim or branch offset would shorten the weighted span. Insert a separate straight stub in the source model.
- The worksheet locks these spans and excludes them from the pipe stock total. PCF export writes `FLANGE` or `MISC-COMPONENT` with the mass in kg. This preserves the category and weight, without reconstructing the original equipment designation. CII export warns that these masses are lost. Reimport the original PCF to update a previously saved project.

### Verification

The [anchor regression](../web/tests/import-audit.test.mjs) imports a horizontal cantilever with a component centred 2.25 m from its only anchor. Relative to the same valve at zero added mass, both 100 lb and 45.359237 kg change the downward load by 0.444822 kN and the Y moment by 1.000850 kN·m. For a flange or instrument the test deducts the displaced 300 mm of DN 100 Sch 40 steel, calculated from OD, wall and density. It checks all six components. The [browser test](../web/tests/import-warning-review.test.mjs) follows the converted mass through the schedule, CSV and project reload.

The [modal test](../crates/piping-stress/src/dynamics.rs) uses different masses on two spans sharing a material and checks the total with and without water. The [seismic test](../crates/piping-stress/src/occasional.rs) checks vertical weight, lateral shear and base moment under 0.5 g. The [interop tests](../crates/piping-interop/tests/import_dimensions.rs) cover splits, lost spans, duplicate records, mass accounting and round trips.

Of 86 local PCFs, 75 imported and 11 were rejected in both builds. All other network fields matched after removing the new span map. The 135 positive flange and inline weights in 24 files matched the original source lines after unit conversion. All 24 files retained the list of component categories and masses on internal PCF reimport. The 419 records with missing or zero weights still require review. These are record counts. No external receiver or manufacturer mass data were available for this check.

Replay the local files with `PCF_AUDIT_DIR=/absolute/path/to/files node --test web/tests/import-audit.test.mjs web/tests/import-audit-roundtrip.test.mjs` after rebuilding WebAssembly. The optional anchor test takes each weighted span in its original orientation, fixes one end, and compares its six reaction components with and without the replacement. All 135 isolated spans agreed with the gravity and moment differences to within 10⁻⁸ kN and kN·m. This does not test the full plant supports.

Across the same 75 imports, internal PCF exchange returned 2,558 runs for 2,636 source runs. The geometry matcher paired 2,261 one-to-one. Splits, merges, missing geometry and ambiguous matches require a separate review in [Import review](INTEROP_2.md). Matching the list of dry masses alone cannot establish full model equivalence.

### Complete networks and support reactions

The [station fixture](../web/tests/mass-station.mjs) starts with the [twin pump station](examples/twin-pump-station-table5.json). It places a 25 kg and a 38 kg flange on the two discharge branches and instruments of 84 kg on the rack and 47 kg on the riser. These are synthetic dry masses. The control has the same 45 runs, 17 supports, thermal inputs, insulation, fluid and valves. Replacing 49.74 kg of steel with 194 kg of components adds 1.41467 kN of downward load.

The [network checks](../web/tests/mass-station.test.mjs) cover operating weight, empty weight, test fill, installed sustained and operating totals (Do, De, Dt, SUS, OPE). Each check runs on the station and again on its internal PCF reimport. Component categories, endpoints and masses must survive exchange. Each network has its own control because PCF can change other inputs.

- **Global balance.** Sum the change in pipe-on-structure forces and moments about the first node, including each support's lever arm. Compare against gravity at each component midpoint after subtracting metal from the original span. The station uses a separately specified 168.3 mm OD, 7.11 mm wall and the model's steel density. The maximum discrepancies across both station variants were below 1.1 × 10⁻⁸ kN and 3.7 × 10⁻⁸ kN·m.
- **Support distribution.** Replace each net gravity vector F with F/2 at each end and opposite end moments ±(end − start) × F/12. Solve the control with these nodal actions. The dead-only columns exclude nodal actions, so the comparison uses installed sustained solves with the corresponding fluid densities and friction settings. All six components at every support agreed within 10⁻⁷ kN or kN·m. This checks load assembly while sharing the beam and contact solver. A negative control retaining the steel under the components changes both pump ratios.
- **Workbench.** The [browser check](../web/tests/mass-station-ui.test.mjs) saves the model, checks all four weights and compares the downloaded sheet with a direct WASM call. N10 is open in both states. N30 lifts off from the seated sustained state, with a hot opening of 1.259 mm against 0.981 mm in the control.

With modelled friction, the two pump Table 5 ratios move from 90.43% and 79.23% to 92.70% and 82.48%. Peak expansion utilization moves from 25.29% to 26.66%. Keep the solver warnings with the example, including assumed connections at N3 and N10, the held contact warning at gap 12 and nine hot surfaces. The frame in the screenshots is a visual reference. This check covers pipe loads on the supports and does not establish rack capacity, field restraint conditions or commercial solver agreement.

In the local corpus, seven of the 24 weighted imports (19 spans) returned support load sheets as imported. Four had source anchors and three used [importer defaults](INTEROP_IMPORT_CHECKS.md#local-pcf-replay). The other 17 (116 spans) have no anchors and the solver reported a mechanism. A separate sensitivity run anchored only free terminal nodes on copies of those networks. All 17 then balanced. Their original boundary conditions remain unresolved. No source file was changed.

After building the WASM and web app, run from the repository root. The environment variables are optional. Use a fresh output directory for screenshots and the saved example.

```sh
node --test web/tests/mass-station.test.mjs
PCF_AUDIT_DIR=/absolute/path/to/files PCF_FIXED_ENDS=1 node --test web/tests/mass-station.test.mjs
cd web
shots=$(mktemp -d)
STATION_SHOTS="$shots" node --test tests/mass-station-ui.test.mjs
```
