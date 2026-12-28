# Stabileo Piping | Status and next steps

**Engineering snapshot · 22 December 2026 · targeted follow-up on 26 December 2026**

The personal integration branch `wip/support-transfer-review` includes [PR #33](https://github.com/jotabulacios/stabileo-piping-dev/pull/33) at `b4d548f`. The [127-item list](#full-feature-roadmap) keeps the original IDs. Since 20 December, 113, 114 and 119 moved from open to partial. Items 023, 024, 032, 038, 039, 042, 043, 052, 069, 072, 073 and 095 are ready within the scopes below. The [changes under review](RESULT_REVIEW_AND_RECOVERY.md) add cancellable project recovery and protect stress reports from missing evidence. Independent validation of 103 and hardware trials for 108 remain open.

The workbench can solve and review a piping network locally in the browser. It is ready for demonstrations, model review and reproducible engineering comparisons. Project acceptance still requires independent checks of inputs, assumptions and results. A passing test suite does not establish code compliance.

## Where each change lives

The main branch includes [industrial modeling and exchange](https://github.com/lambdaclass/stabileo-piping/pull/88), [Workbench 11](https://github.com/lambdaclass/stabileo-piping/pull/87), [the industrial workbench](https://github.com/lambdaclass/stabileo-piping/pull/86), [Core 9 and Viewer 12](https://github.com/lambdaclass/stabileo-piping/pull/80), [Flange Engineering](https://github.com/lambdaclass/stabileo-piping/pull/81), [web review](https://github.com/lambdaclass/stabileo-piping/pull/82) and [Core 10.1](https://github.com/lambdaclass/stabileo-piping/pull/83). The next work follows the [five product priorities](#product-priorities).

| Scope | State | What is available |
|---|---|---|
| [Support load transfer](STATION_STRUCTURE.md#reconcile-the-line-sheets-with-the-steel-assessment) | In development | Reconcile six-component resultants by load path, locate unassigned supports and review candidate beam moments on screen, in CSV and in the printable line package. Compare [frozen pipe loads and steel weight](STATION_STEEL_SCENARIO.md#load-sensitivity) independently on HX-201. |
| [Project classes](PIPING_CLASSES.md) | In development | Review numbered runs against project sizes, material, fitting rules and operating limits, including solved pump pressures. Compare entered design scenarios separately. |
| [Equipment register](PLANT_EQUIPMENT.md) | In development | Attach a vessel or exchanger to a terminal, inspect the nozzle in 3D and compare signed loads against individually sourced component limits. |
| [Line sheets](LINE_TAKEOFF.md) | In development | Save spool plans and sourced end deductions. Export [3D axes](LINE_DXF.md) for a line or spool. Export drawings, quantities, connection details and class findings as a printable package from the [P-101 review](examples/cooling-water-review.json). |
| [Line schedule](LINE_SCHEDULE.md) | In development | Assign line numbers, services and piping classes, isolate lines in 3D and export the line list or revision-linked run schedules. |
| [Import checks](IMPORT_DIMENSION_CHECKS.md) | In development | Check CAESAR II and PCF dimensions, support assumptions, dry mass replacements and missing weights before using loads. |
| [Friction histories](CONTACT_AMBIGUITY.md) | In development | Retry stalled guide contacts without advancing slip history. Withhold competing equilibria and show both reactions. |
| [Line sketch](DRAW_PIPE.md#sketch-a-new-line) | In development | Sketch a line with support stations, add graded runs, [pick and slide two tie-ins in 3D](DRAW_PIPE.md#tie-into-a-straight-run) or [move individual runs](DRAW_PIPE.md#move-individual-runs-in-3d) with fixed ends. [Install a transfer pump](PUMP_INSTALLATION.md) and compare two support layouts. |
| [Pump routes on rack beams](PUMP_ROUTING.md#require-a-beam-under-each-suction-rest) | In development | Locate candidate rests on placed steel, compare simultaneous loads and screen vertical bending on simply supported spans. An optional [isolated portal solve](PUMP_ROUTING.md#compare-the-beam-with-a-3d-portal) estimates bending and motion with fixed bases. [Seat feedback](PUMP_ROUTING.md#return-portal-movement-to-the-pipe) iterates operating loads and portal movement for one condition. Capacity remains unchecked. |
| [Workbench 8–10](WORKBENCH_8.md) | Merged in [#86](https://github.com/lambdaclass/stabileo-piping/pull/86) | Compare schedules for selected pipes, inspect recorded sections and review cost, design issues and changes in support reactions before editing. |
| [Rack stations](STRUCTURAL_COUPLING.md#place-supports-along-rack-members) | In development | Attach several pipe supports along a rack member, account for rigid offsets and compare SUS and OPE across conditions with optional P-Δ. |
| [Core 15](CORE_15_TRACE.md) | In development | An independent reducing-tee calculation covers 288 inputs and 1,728 stress checks. [Restrained tees](CORE_15_RESTRAINED_TEE.md) show three expansion limit crossings in 108 synthetic configurations under a different flexibility model. The static solver uses directional stiffness for inclined tees with a defined branch plane. Code trace can [compare the two laws](CORE_15_DIRECTIONAL.md) on the selected condition with linear supports. |
| [Core 11 pressure](CORE_11_PRESSURE.md) | Merged in [#85](https://github.com/lambdaclass/stabileo-piping/pull/85) | The [adaptive wall history](CORE_11_VALIDATION.md#adaptive-pressure-increments) matched all 2,134 sampled states on five risers within 1 N of the dense reference for normal forces. The [branched study](CORE_11_VALIDATION.md#rigid-tee-comparison) matched all 1,940 states on five pressure histories with rigid tees. Peak adaptive normal difference stayed below 0.202 N on those branches. The beam failed the original riser comparison on both grids. Branched wall contact now defaults to [flexible solid tees](CORE_11_TEE_SOLID.md#comparison-of-the-production-wall-with-calculix). Both paths matched 1,940 seat samples each on the fixed set. An additional refined inclined reference missed the opening criterion (0.774 µm vs 0.5 µm) and changed two friction states. Five examples and a [WASM scale test](CORE_11_SCALE.md) are available. No pressure sign-off. |
| [Dynamics 11](CORE_11_DYNAMICS.md) | Merged in [#85](https://github.com/lambdaclass/stabileo-piping/pull/85) | Independent integration checked 518,400 signed samples. In the [skew ring](CORE_11_DYNAMICS.md#locked-results) the combined diagnostic caught 56/56 histories above threshold, including both misses of the original estimate. False alarms rose from 6 to 10, with 14 on the second mesh. The [ladder and fork](CORE_11_DYNAMICS.md#results-on-the-two-new-topologies) added 1,036,800 signed checks. The combined diagnostic flagged 82/82 affected histories and raised 22 false alarms. A quiet diagnostic gives no error bound. |
| [Equipment 2.0](EQUIPMENT_2_VERTICAL.md) | Merged in [#85](https://github.com/lambdaclass/stabileo-piping/pull/85) | Manual vertical pump review checked against examples 2A and 2B and 2,048 randomized pairs. No change to network approval. |
| [Nozzle schedule](NOZZLE_SCHEDULE.md) and [transient exports](CORE_5_REACTION_HISTORY.md) | Merged in [#84](https://github.com/lambdaclass/stabileo-piping/pull/84) | Review pump and assigned vessel loads in global axes. Match dynamic CSVs to the same run and model. |
| [Core 10.1 pressure](CORE_10_PRESSURE.md) | Experimental | Compare support histories with CSV readings or the two-elbow wall benchmark. The wall calculation reproduces the lower reaction within 1.61 N of CalculiX on this run. The beam discrepancy and independent physical validation remain open. |
| [Dynamics 10.1](CORE_10_DYNAMICS.md) | Experimental | The estimator flagged all affected histories but missed four individual reaction checks outside calibration and four in a separate loop run. Combining it with the nested check caught those misses at the cost of more false alarms. The production transient is unchanged. |
| [Web review](OFFLINE_REVIEW.md) | Merged in #82 | Annotate a solved model per revision in this browser, exchange JSON and share a standalone viewer. [Change reports](REVISION_RESULTS.md) highlight sign reversals. |
| [Flange Engineering 1.2](FLANGE_ENGINEERING_1.md) | Merged in #81 | Inspect assembled, exploded and section views, locate a joint in the plant and export the static load register. Study stud tension and gasket compression with a separate rigid-face model and a two-grid comparison. Joint stiffnesses and preload require separate inputs. |
| [Core 9.2 pressure](CORE_9_PRESSURE.md) | Open discrepancy | Supplying free rotation from an isolated elbow reproduces the sampled lift and reseat steps for three radii. Normal forces still differ. |
| [Core 9.2 dynamics](CORE_9_DYNAMICS.md) | Benchmark in #80 | Static recovery fails on rapid loads. Dynamic Ritz enrichment and time refinement reduce the differences on one header. Python benchmark only. |
| [Industrial Viewer 12.2](INDUSTRIAL_VIEWER_12.md) | Merged in #80 | Four linked projections, [support seat states](VIEWER_12_SUPPORTS.md), [local probe motion and network maxima](VIEWER_12_HISTORY.md) and [experimental bend rotation](VIEWER_12_BENDS.md). |
| [Workbench 7.1](REVISION_RESULTS.md) | Merged in #80 | Compare global components, vector changes, bare pipe and BOM quantities across revisions. Export filtered rows. |
| [Formal 2.3](../experimental/formal-verification/README.md) | Merged in #76 | Exact checks for recorded models under the stated engine, contact and inventory assumptions. |
| [Core 8](CORE_8_PRESSURE.md) | Merged in #79 | Pressure reversals on two curved elbows with lift-off, reseating and independent comparisons of bend and step sensitivity. |
| [Industrial Viewer 11](INDUSTRIAL_VIEWER_11.md) | Merged in #79 | Operating temperature maps, per-node pressure histories, relative motion and [revision results](REVISION_RESULTS.md). |
| [Workbench 6](WORKBENCH_6.md) | Merged in #79 | Preview group transforms and copies with connection checks and undo. |
| [Viewer 7 · #66](https://github.com/lambdaclass/stabileo-piping/pull/66) · `f3d32f7` | Merged into main | Piping-to-piping and component screening. Claude rechecked the fixes for tee gaps, coincident faces and second handwheel editing. All 100 Viewer 7 web tests passed. |
| Core verification · #67 | Merged into main | Large-rotation review including B31J tees, load cycles, dynamic verification, report verdicts, explicit vertical pump diagnostics and [CAESAR II import review](CAESAR_COMPARISON.md#workbench-review). |
| Engineering review · #68 | Merged into main | NRC NRG4 reference correction, operating-range review, member diagrams, mode shapes and network revision comparison. |
| Core 2.0 · pressure and contact | Merged into main | [Sustained friction and lift-off reference](CORE_2_PRESSURE_CONTACT.md) |
| Core 3.0 · verification | Analytical benchmarks | [Pressure elbow, sliding reversals and transient refinement](CORE_3_VALIDATION.md) |
| Structural Coupling 1.0 | Static diagnostic | [Bidirectional static review](STRUCTURAL_COUPLING.md) with anchor and frictionless rest connections. Independent of design approval. |
| Coupled friction and surge references | Merged into main | [Load reversal on a flexible rack](STRUCTURAL_COUPLING.md#coulomb-loading-and-unloading) and [two valve-closure references](SURGE_REFERENCE.md) with signed flow export. |
| [Core 5.0](CORE_5_REACTION_HISTORY.md) | Merged in [#74](https://github.com/lambdaclass/stabileo-piping/pull/74) | Compare signed reactions at common times under load reversal. Export governing vectors and review flags. |
| [Structural Coupling 2.0](STRUCTURAL_COUPLING.md#guides-line-stops-and-springs) | Merged in #75 | Frictionless guides, axial stops and springs with a moving rack and [mixed example](examples/rack-restraints.json). |
| [Structural Coupling 3.0](STRUCTURAL_COUPLING.md#mixed-friction-and-repeated-cycles) | Merged in #75 | [Two-cycle example](examples/rack-cyclic.json) with simultaneous bearing and face friction, spring motion, step sensitivity and contact history CSV. |
| [Structural Coupling 4.0](STRUCTURAL_COUPLING.md#member-limits-and-rack-load-combinations) | Merged in #75 | [Member limits](examples/rack-members.json) with independent contact solves for each load combination, governing cuts, endpoint actions and CSV. |
| Core 4.0 · welding tees | Diagnostic | [Tutorial A comparison](CORE_4_TEE_COMPARISON.md) with two frames, three stress bases, CSV and JSON. |
| [Industrial Viewer 8 and Workbench 5](INDUSTRIAL_VIEWER_8.md) | Merged into main | Side review, reaction vectors, contact playback, nominal restraints, linked 3D views and point editing. |
| [Core 7](CORE_7_PRESSURE.md) | Merged in #78 | Compare nominal stress tensors at one wall point over all recorded pairs and identify the governing steps per pipe. The pressure-cycle code check remains open. |
| [Industrial Viewer 10](INDUSTRIAL_VIEWER_10.md) | Merged in #78 | Play solved pressure steps in 3D, follow support transitions, inspect pipe stress and motion, jump to a governing pair and export PNG, CSV or JSON. |
| [Core 6.2](CORE_6_PRESSURE.md) | Merged in #78 | Inspect pressure reversal, 3D lift-off and reseating, residuals per cycle, and the first contact that changes state on refinement. Pressure-cycle stress approval remains blocked. |
| [Industrial Viewer 9.2](INDUSTRIAL_VIEWER_9.md) | Merged in #78 | Pick two stations on the 3D model and compare recorded head histories with a shared cursor, signed delay, manual picks and CSV export. |
| Delta 01 and Delta 02 | Standalone demonstrations | Synthetic projects with a guided English interface based on Viewer 7. Their bundled engine predates the experimental core changes. |

No CI configuration was added.

## What works and where to be careful

| Area | Available today | Remaining work |
|---|---|---|
| Model and workbench | 3D navigation, focus, sections, visibility, saved views, dimensions, line and equipment explorer, property editing, keyboard commands, undo, local network comparison and report tools | Full project revision comparison, broader batch editing, detachable workspaces and more direct CAD manipulation |
| Equipment | Pumps, drives, valves, handwheels, instruments, supports, insulation and editable catalog dimensions | Manufacturer geometry, part provenance and controlled imports. A rendered part can have no analysis or clearance geometry. |
| Hydraulics | Network solution, pumps, valves, NPSH, flow and head views, surge events, pressure histories and valve flow CSV | Wider validation of complex transients and large industrial networks |
| Stress and supports | B31.3 sustained, expansion and occasional checks, contact, friction, support reactions, [pressure changes by case and support state](PRESSURE_RANGE_VALIDATION.md#review-a-pressure-change-in-the-workbench), SIF diagnostics and audit tools. Partial B31.4/B31.8 checks | Resolve reference discrepancies and audit changing pressure, contact and code applicability. Preserve explicit limitations when inputs are missing. |
| Dynamics | Modal, response spectrum, load factors, transient response, damping, deformed views and local mode animation | Industrial network comparison, modal truncation, sampling, nonlinear support response, transient hoop stress and fluid–structure feedback |
| Equipment loads | [Pump and vessel load schedule](NOZZLE_SCHEDULE.md), [vertical pump pairs](EQUIPMENT_2_VERTICAL.md#review-simultaneous-model-pairs) and local vessel shell analysis | Validate a complete installation with vendor data. Validate nozzle flexibility against an independent shell model. |
| Rack integration | Structural reference, support load export, displacement comparison, clearance review and two-way static equilibrium in the review tool | Industrial rack comparison, second-order effects, measured friction, independent validation of load combinations, code capacity and joint optimization |
| Clearance | Viewer 6 checks the rack. Viewer 7 checks declared paths, rims, boxes and cylinders against each other, with filters and JSON evidence. | Validate coverage, exclusions, omitted parts and geometry uncertainty. Positive distance still needs comparison with the project minimum. |
| Deliverables | Reports, print, isometrics, material lists, support loads, PCF and CAESAR II exchange | Verify downstream round trips, improve dimensioning, weld and spool schedules, fabrication drawings, revision quantities beyond bare pipe and IFC/DXF workflows |

## Vessel scope

A drawn vessel provides context. A hydraulic boundary supplies head or demand. A mechanical nozzle calculation requires an explicit node, vessel geometry, pressure, shell allowable and nozzle definition. The three roles are independent.

The vessel command uses piping reactions and an elastic shell model for a radial nozzle on a cylinder. It can feed six diagonal stiffnesses back into the stress solve. Review the local membrane and membrane-plus-bending checks for each load case. The neck is rigid. Pressure uses the unpierced shell membrane stress. Reinforcement, opening stress concentration, fatigue, detailed neck stress and whole-vessel qualification remain outside this check. The supplied comparison covers one synthetic connection.

## Engineering review tools

1. **Results → Diagrams.** Select the operating condition, edge and structural member. Read signed axial force, two shears, torsion and two bending moments in local axes. The cursor reads the plotted stations. Each plot includes the ends and any interior quadratic extremum under uniform gravity. Read adjacent members separately at joints and bends. The axes are shown in plant coordinates.
   - The `memberDiagram` command solves the specified condition from its declared inputs with default stress options. The coupled workbench can use different temperatures and pressures. The plot has no code verdict and does not include separate pressure thrust added in the stress check.
   - OPE and installed SUS are available. Held SUS appears when the solver retains both support states. Bilinear stops and unconverged contact are excluded.
2. **Analysis → Modal → Play shape.** The overlay uses solver stations, including internal nodes and bend chords. Peak translation is normalized to one, then scaled to a fraction of the model diagonal. A cycle takes two seconds regardless of the listed natural frequency. The display represents neither a time history nor physical displacement amplitude. The payload is limited to 250,000 station vectors across complete modes. Modes without translation cannot be played.
3. **Model → Compare.** Choose a previous accepted state or saved project. Review the normalized input changes, then [compare recalculated results](REVISION_RESULTS.md) by matching IDs. The table displays at most 500 matches. The pipe quantities view includes counts, nodal length and metal mass. Drawings, fittings and session catalogs remain outside this tool.

## What the demonstrations prove

- **Delta 01** contains 33 nodes and 33 elements, two pumps, two distribution lines, three schematic vessels and a 17-member rack. Follow the pump drive and valve details, inspect flow, then open Clashes. The synthetic actuator and instrument envelopes intersect. The other reported pair has 25.85 mm of insulated clearance at the default settings. Keep the reported stress and equipment issues visible. This is a diagnostic exercise.
- **Delta 02** contains 12 nodes and 11 elements including a thermal expansion loop. The reference model compares V-302 at node 12 with a fixed restraint and shell flexibility. The controlling local ratios are 40.90% and 40.73% respectively. Six pipe runs exceed the suggested support spacing. This comparison does not qualify either vessel or the entire line. The embedded report is a snapshot. Recalculate after editing.

## Verification and open risks

- **Core 9.2, Viewer 12.2 and Workbench 7.1, review fixes (`c6d3882`).** The release workspace passed 800 tests with 6 ignored. Clippy passed with warnings denied. After rebuilding WASM and the workbench, 46 focused tests passed across revision comparisons, linked views, support seats, bend rotation and transient history.
- **Initial local run before review.** The release workspace passed 798 tests with 6 ignored. The two Rust dynamics example tests, eleven Python reference tests and Clippy with warnings denied passed. The optimized WASM build passed 99 focused web tests. The [curved-wall discrepancy](CORE_9_PRESSURE.md) and [simultaneous reaction differences](CORE_9_DYNAMICS.md) remain open.

- **Core 7 and Viewer 10, local run.** The release workspace passed 763 tests with 6 ignored. Clippy passed with warnings denied. The rebuilt WASM and workbench passed 63 focused web tests, including selection of governing steps, playback, exports, invalidation and a rigid-only case. The [pressure review](CORE_6_PRESSURE.md) checks 648 contact samples against a cantilever calculation and 392 on a planar elbow and 392 on a spatial riser, including 90 open contacts. The [wave playback](INDUSTRIAL_VIEWER_9.md) checks arrival, reflection, reversed pipe orientation, signed delays, direct model picks, coincident stations at a junction and CSV export. The [nominal wall check](CORE_7_PRESSURE.md) independently checks 784 pipe peaks and 16 ranges. The [curved riser](CORE_8_PRESSURE.md) exercises lift-off and reseating with bend refinement. The [solid comparison](CORE_9_PRESSURE.md) finds earlier lift-off at N5 for three radii. Two independent solid implementations share a contact law. An [optional rotation study](VIEWER_12_BENDS.md) matches the sampled transitions for this case, with up to 0.225 kN difference in normal reaction. The [wall benchmark](CORE_10_PRESSURE.md#wall-discretization) and [CSV comparison](VIEWER_12_BENDS.md#compare-readings) separate that difference from contact timing. The [local contact study](CORE_11_PRESSURE.md) isolates pressure-step sensitivity. External validation and code acceptance of pressure cycles remain open.
- **Dynamic reactions.** The [unequal-arm check](CORE_3_BRANCHED_TRANSIENT.md#unequal-arms-with-modal-damping) compares signed loads at both the maximum force and maximum moment. The workbench reports sensitivity to mode count independently of stress verification.
- **Rack interaction.** The [3D braced rack](STRUCTURAL_COUPLING.md#independent-3d-check-on-a-braced-rack) checks 480 interface components against an independent linear calculation. Both stiffness variants retain the second-order warning. The [friction study](STRUCTURAL_COUPLING.md#coulomb-loading-and-unloading) checks 150 rest samples on two load grids. These tests do not change the published V&V counts.
- **Water hammer.** [Line and branch closures](SURGE_REFERENCE.md) compare heads, wave timing, flow and end thrust with a separate finite-volume solver. Both examples assume a prescribed wave speed and single-phase flow.

- **Core 4.0 historical comparison.** The release workspace passed 712 tests with 6 ignored. Clippy passed with warnings denied. The initial web suite passed 128 tests. Follow-up tests cover changes in contact between frames, multiple operating conditions, rigid and skewed tee legs, condition selection, MCP and recovery of structural drafts. The historical Tutorial A diagnostic matches one pair of factors repeated on five legs and one run-end stress range within the original tolerances. The unchanged baseline remains at 196 of 207. A fresh B31J comparison in CAESAR II is open.

- **Core 3.0 local verification.** The release workspace passed 699 tests with 6 ignored. Targeted web tests cover rack equilibrium, history, rotations and pressure-sensitive behavior. The [new references](CORE_3_VALIDATION.md) and the [linear rack test](STRUCTURAL_COUPLING.md) bring the local manual run to 1,745 of 1,756 quantities within tolerance across 28 suites. All 200 regular benchmarks passed. The 11 exceptions remain in the two Tutorial A comparisons. See the [generated manual](VV_MANUAL.md) for source identification and comparison records.

- **Core 2.0 verification.** The release-mode Rust workspace passed 680 tests with 6 ignored. Workspace Clippy passed with warnings denied. The new analytical and contact tests cover pressure elongation, sticking, sliding, lift-off and a held bearing in tension.

- **Engineering review (#68).** The browser checks cover signed member stations, mode controls, revision comparison and pressure-cycle status through project save, report and CSV. A separate geometry test checks the normalized mode at survey coordinates. Independent validation of pressure-cycle stress remains open.

- The #67 branch passed 667 Rust tests with 7 ignored and 113 web tests, plus TypeScript, the web build and Clippy on the changed Rust packages. Ignored tests are outside the passing count. The [validation manual](VV_MANUAL.md) describes the comparison basis and tolerances. The regenerated manual after the NRC correction records 1,513 of 1,524 quantities within tolerance across 26 suites.
- [Known issues](KNOWN_ISSUES.md) includes unresolved assumptions and applicability limits. The [CAESAR II rerun](CAESAR_COMPARISON.md) covers Tutorial A and six local XML pairs. Two public benchmark tests remain outside tolerance, both in CAESAR II Tutorial A: expansion stress at node 10 and the tee SIFs. The reference uses the earlier Appendix D tee factors and the solver uses B31J-2017. With the reference factors, our loads give the published stress within 1.6%. The former NRC NRG4 difference at node 6 compared bending with longitudinal stress. Like for like it is 0.7%. Reproduce with the same editions, geometry and restraint states before changing formulas or tolerances.
- **Core verification (#67).** [Structural time history](surge-time-history.md) now retains numerical peaks and blocks edge passes on sustained contact fallback, span refinement limits, detected modal sensitivity or coarse sampling. Missing verification metadata requires recalculation. A clean diagnostic cannot prove convergence.
- **Review fixes merged in #67.** Static and cyclic reviews reject imposed motion along a bilinear stop before solving. Occasional, spectrum and surge stress results retain their ratios and withhold approval when only the initial stop stiffness is represented. The hydraulic verdict remains independent. A condition row with all six entries null preserves the node default in the compiler, the Eq. (16) screen and CII export. Explicit zero still overrides the node default. Rotation review groups the engine’s repeated orientation notes for members near global Y.
- **Operating ranges.** A guard blocks approval if the effective pressure changes, a shared hydraulic default masks a declared pressure change, or two frames cannot be compared. The [Core 2.0 cantilever check](CORE_2_PRESSURE_CONTACT.md) covers pressure, sliding and lift-off. The [pressure-cycle assumption](KNOWN_ISSUES.md) remains open for independent review.
- **CAESAR II models C, E and F.** The [comparison and reproduction notes](CAESAR_COMPARISON.md#model-c-and-tee-sensitivity) separate solver conditioning from tee assumptions. In E and F use **Issues → Run stress only**. Select the [static K1 → K2 review](CAESAR_COMPARISON.md#static-bilinear-review) to inspect post-yield travel, friction and imposed movement assumptions. The [load path](CAESAR_COMPARISON.md#load-and-unload-cycles) now carries stop slip and friction through repeated returns to sustained load. [Large rotations](CAESAR_COMPARISON.md#large-rotations-of-mechanical-frames) are available separately with uniform member heating, prescribed translations, B31J tees and coincident ball joints. Closed-end pressure elongation and static contact are optional. [E and F](CAESAR_MECHANICS.md) still need mixed joints and rotational stops together with larger contact systems, friction history and independent reference cycles. The short branch in F now compiles.
- **Rack and piping review.** Scan the undeformed geometry. Check omitted edges, insulation, joint exclusions, profile shape and catalog coverage before interpreting a row. A faceted CHS cavity may conservatively report overlap at very small positive gaps. The nominal pipe envelope through a tee does not include every reinforcement or fitting protrusion.

## Product priorities

The current modeling and exchange checks cover editing, catalog geometry, segmentation changes and retained source records. The acceptance column identifies the remaining field checks.

| Order | Current work | Next acceptance test |
|---|---|---|
| 1 · Industrial modeling | [Draw and solve a connection in 3D](DRAW_PIPE.md). [Move equipment and reconnect pipes, snap to geometry or paste worksheet changes](WORKBENCH_12.md). [Assign catalog parts](VISUAL_CATALOG.md), [reserve maintenance space](WORKBENCH_11.md) and [review clearances](MOVE_CLEARANCE.md). The drawing tests cover a 3,200-run synthetic plant and a 1,779-run neutral import. | Measure interaction on target hardware with a congested operating plant. Check vendor envelopes, service access and the analytical model after changes. |
| 2 · CAESAR II and PCF | [Compare a received file](INTEROP_3.md#compare-a-supplied-return), [inspect splits and merges](INTEROP_4.md) and [audit pumps, loads and restraints](INTEROP_TRANSFER.md). [Import warnings](INTEROP_IMPORT_CHECKS.md) identify lost restraint properties, assumed friction and missing PCF geometry. Source-only CII joint and distributed load records remain available for inspection. The [C and D checks](INTEROP_3.md) reproduce the observed tee and reducer discrepancies. | [Repeat the XML comparisons](CAESAR_RERUN.md) with confirmed tee and reducer definitions. Validate commercial imports and returned files, including joint mechanics, load cases, pump metadata and segmentation. |
| 3 · Traceable code checks | [Inspect checks and signed local actions](CORE_12_TRACE.md) at the governing end for each sustained and expansion result. Pressure, occasional loads and hydrotest have separate trace rows. [Straight-span and tee references](CORE_13_TRACE.md) check signed actions, governing ends, ratios, projection onto the tee plane and lift-off at a frictionless rest. [A separate friction reference](CORE_14_TRACE.md) covers a moving rest, sticking, sliding and the frictionless repeat. | Extend the comparison to reducing tees, curved members and interacting frictional supports. |
| 4 · Piping and Stabileo | [Solve a bare linear rack](STRUCTURE_2.md) in the browser with optional self-weight, inspect equilibrium and compare returned motions by revision. Coupled static review iterates contact in SUS and OPE and exports seat motion, lift and signed actions. Compare coupled linear motion and pipe reactions against rack P-Delta feedback for anchors, frictionless rests, guides, stops and linear springs. Add permanent nodal actions in rack axes and inspect the signed six-component balance on displaced geometry. The [HX-201 scenario](STATION_STEEL_SCENARIO.md) varies frozen pipe actions and steel self-weight separately across 16 frames. | Check project load combinations, strength and foundations. Compare an installation against independent results. |
| 5 · Route, support and cost optimization | [Move pumps and place suction rests together](PUMP_ROUTING.md#search-pump-positions-and-suction-rests-together). [Compare up to four rests, nominal diameters and schedules](WORKBENCH_9.md) with optional coupled rack limits. Search up to eight stations, require or reserve beams, compare backups and reprice the alternatives. [Two-axis offsets](OPTIMIZER_3.md) add six-elbow routes with obstacle sections. Keep both end sizes with two concentric reducers or reprice external tie-ins. | Verify actual capacities, vendor transition geometry and installed prices. |

## Return to the original list

Three areas are advancing together. Each has an independent acceptance check.

| Area | What to try | What remains open |
|---|---|---|
| Core · 103, 104, 126 | In Water Hammer, inspect [six simultaneous support loads](CORE_SUPPORT_HISTORY.md), [place the load on a structural node](CORE_SUPPORT_HISTORY.md#map-a-support-to-a-structural-node), verify the history against a separately retained record and [compare three grids](CORE_SURGE_GRID.md#workbench). | Check peaks between samples, exercise the receiving application and obtain measured histories. |
| Performance · 23, 25, 108 | Compare [layout refresh times](PLANT_WORKBENCH.md#recalculation-and-review-panels) on a 640-run line. Measure [native structural solves](PLANT_SOLVE.md) separately from [3D navigation](VIEWER_PLANT_TRIAL.md). [Stop an import or a large revision solve](RESULT_REVIEW_AND_RECOVERY.md) without losing the previous save. | Resolve long contact iterations, check total memory on target hardware and measure GPU use. |
| Workbench · 52, 65, 66, 69 | Paste [node and support](NODE_SUPPORT_WORKSHEET.md) or [pipe](PIPE_BLOCK_EDITING.md) edits. [Edit equipment](EQUIPMENT_WORKSHEET.md) across nozzles with one preview. Review the draft across filters, calculate on a copy and recover from [History](EDIT_HISTORY.md). | Verify exchange between separate machines and test large supplier schedules. |

These five P0 items remain partial.

| ID | Current evidence | Next verification |
|---|---|---|
| #101 | [Directed end comparison](COMMERCIAL_BENCHMARK.md) and [sustained stress components](CAESAR_SUSTAINED_EVIDENCE.md) locate all nine E observations over the review screen. The [miscellaneous-data report for D](CAESAR_FITTING_SOURCES.md) supplies four modeled reducer records. | Verify the actual end walls and fitting records. Obtain controlled E and F runs using the capture procedure (historical study) or the offline kit (historical study). |
| #102 | [Design and case verdicts](RESULT_REVIEW_AND_RECOVERY.md#design-verdict-and-individual-cases) are separate on screen, in the summary CSV and in print. [Evidence checks](RESULT_REVIEW_AND_RECOVERY.md) hold base load cases when convergence is missing or failed. The saved evaluation, report and CSV withhold a pass at equal reducer walls and at the 60° default angle limit. A separate in-range fixture passes. | Check the remaining pressure-cycle assumptions against independent measurements. Keep numerical results and verification status together. |
| #103 | [Three time grids](CORE_SURGE_GRID.md) expose changes in sampled peaks. [Fast-load refinement](CORE_FAST_REFINEMENT.md) shows peaks missed on a single grid. The [placement check](CORE_SUPPORT_HISTORY.md#map-a-support-to-a-structural-node) includes the eccentric moment before sampling. The [sampling study](CORE_PEAK_SAMPLING.md) distinguishes discarding rows from evaluating more instants. | Verify device peaks with independent, time-stamped [field data](CORE_FIELD_HISTORY.md). |
| #104 | A stretched HX-201 test copy reaches the span cap. The [reader](CORE_5_REACTION_HISTORY.md#hx-201-station-integration-test) detects a stripped warning even when all three CSVs agree. | Verify industrial frequency refinement against independent measurements. |
| #126 | The exporter checks modal verdicts against the individual support comparisons and the signed samples. A separately retained record detects complete stale sets and missing load families. The HX-201 run carries hydraulic and structural warnings through the [reader](CORE_5_REACTION_HISTORY.md). | The [receiver clock](CORE_RECEIVER_PROBE.md) matches the native input on a synthetic portal. Verify real mappings, load combinations and structural response in the receiving application. |

The 26 December follow-up also ran the line drawing, package, plan, weld, spool, takeoff, reducer and verdict suites. Their synthetic checks support partial status for 113 and 114. They cannot establish fabrication readiness.

## Recommended sequence

| Priority | Next change | Evidence required to close it |
|---|---|---|
| P0 | Check XML import assumptions | Confirm the fitting in A and compare the four recorded D reducers with drawings. Obtain the E reducer table. Confirm the branch types at nodes 35 and 40 in C. Check the imposed movements case by case and obtain independent loading and unloading curves for E and F. Verify the combined finite-rotation formulation before interpreting forces. |
| P0 | Validate the core independently | Retain the API, browser and CSV checks. Compare the [two-device simulation](CORE_3_BRANCHED_TRANSIENT.md#two-viscous-dampers-with-velocity-deadbands) with measured force histories and extend it to industrial networks. |
| P0 | Audit engineering verdicts | Resolve pressure-range assumptions and confirm Tutorial A against a CAESAR II run with B31J tee factors, review unsupported vertical pump cases and document every accepted exception. |
| P1 | Validate equipment and rack interaction | Compare independent shell and industrial pipe/rack models. Extend the synthetic braced rack tests to measured contact changes and friction before automating feedback in design checks. |
| P1 | Validate scale and coverage | Run representative large models. Record solve time, memory, viewport responsiveness, missed components, false negatives and export consistency. |
| P2 | Expand deliverables and authoring | Prioritize traceable dimensions and parts, support and nozzle schedules, revision comparison and downstream file acceptance with real reviewers. |

## Reproducing the checks

Run commands on the intended branch. Rebuild the browser engine after changing branches so the UI and solver agree. Use a Rust toolchain with the WebAssembly target, wasm-pack, Node and Chromium.

```sh
cargo test --workspace --release --locked --no-fail-fast
cargo clippy --release --locked -p piping-stress -p piping-api --tests -- -D warnings
cargo test --release --locked -p piping-stress --test vessel_nozzles
cd web
npm ci
npm run build:wasm
npm run build
npx playwright install chromium
npm test
```

See the [workbench tracker](WORKBENCH_TRACKER.md), [Viewer 6 scope](INDUSTRIAL_VIEWER_6.md) and [validation manual](VV_MANUAL.md) for implementation history and test fixtures.

## Full feature roadmap

The current branch has 76 ready, 50 partial and 1 open items. The 127 entries follow the original list, including repeated review items. Ready means available within the stated scope. Partial marks a narrower workflow. Open marks proposed work. Priorities describe result integrity (P0), validation and integration (P1), productivity and deliverables (P2), and visual detail or dependent work (P3).


### 01 · Workspace and model review

The daily review workflow is in place. Keep project dependencies visible when restoring views or handing files to another engineer.

| ID | Feature | Status | Priority | Scope or next step |
|---|---|---|---|---|
| 001 | Focus mode | Ready | P2 | Press Z to expand the drawing and restore the previous layout. |
| 002 | System and line explorer | Ready | P2 | Group by catalog assignment, with tag prefixes as a fallback. |
| 003 | Tabbed inspector | Ready | P2 | Review properties, geometry, loads and results for a selection. |
| 004 | Camera, view cube and orbit | Ready | P2 | Use faces, edges, corners, pivot controls and camera history. |
| 005 | 3D sections | Ready | P2 | Move, resize and rotate the section box. |
| 006 | Hide, isolate and fade | Ready | P2 | Control individual parts and groups, then restore visibility. |
| 007 | Saved views | Ready | P2 | Restore camera, layers, cuts and colors. Load the catalog and rack separately. |
| 008 | Persistent dimensions | Ready | P2 | Measure in the model and retain dimensions locally. |
| 009 | Pump assemblies | Ready | P2 | Inspect the motor, coupling, pump and baseplate. |
| 010 | Valves and actuators | Ready | P2 | Inspect the body, flanges, drive and handwheel. |
| 011 | Instruments and equipment | Ready | P2 | Attach schematic equipment to declared nodes. |
| 012 | Visual catalog | Ready | P2 | Edit assignments and dimensions and export the catalog. |
| 013 | Support representation | Ready | P2 | Inspect restraint types and support hardware. |
| 014 | Stabileo reference | Ready | P2 | Place the steel structure in the piping coordinate system. |
| 015 | Deformed shapes | Ready | P2 | Overlay two compatible cases in one camera. [Incomplete saved shapes](RESULT_REVIEW_AND_RECOVERY.md#saved-displacements) are withheld. |
| 016 | Nozzle forces and moments | Ready | P1 | Review load components and their governing condition. |
| 017 | Load transfer to steel | Partial | P1 | The [synthetic rack](CORE_STATIC_RECEIVER.md) balances in the native and WASM receiver for five cases. Check real seat placement and case selection in the receiving editor. |
| 018 | Complete clash coverage | Partial | P1 | Add verified solid geometry beyond profiles, paths, rims and envelopes. |
| 019 | Manufacturer dimensions | Partial | P1 | Compare traceable catalog revisions with supplier drawings. |
| 020 | Structural coupling | Partial | P1 | A [braced four-connection reference](STRUCTURAL_COUPLING.md#independent-3d-check-on-a-braced-rack) checks two stiffnesses. Validate industrial cases before automatic feedback. |

### 02 · Rendering and equipment

Keep dimensions and provenance separate from appearance. A detailed model may still use simplified geometry in a calculation.

| ID | Feature | Status | Priority | Scope or next step |
|---|---|---|---|---|
| 021 | Metallic materials | Partial | P3 | Studio varies roughness and reflectivity by material family and component role. Calibrate against physical references. |
| 022 | Steel and painted finishes | Partial | P3 | Studio distinguishes recognized stainless, carbon, Cr-Mo and galvanized pipe surfaces and painted equipment. Unknown pipe materials stay neutral. Line-specific paint remains open. |
| 023 | Shadows and occlusion | Ready | P3 | Optional screen-space ambient occlusion shades nearby opaque parts in one solid or edged Studio model view. Linked views, deformation and result colours retain the original shading. |
| 024 | Studio lighting | Ready | P3 | Adjust key and fill intensities independently and turn the light pair. Reset to defaults or restore a saved view. Technical modes keep their original lighting. |
| 025 | Antialiasing | Partial | P3 | Compare edge quality and GPU cost at different display scales. |
| 026 | Technical outlines | Ready | P3 | Use edge and line modes for a clearer technical view. |
| 027 | Insulation and cladding | Ready | P2 | Display the declared thickness and outer jacket. |
| 028 | Welds and joints | Ready | P2 | Show schematic joints at component connections. |
| 029 | Configurable colors | Partial | P2 | Add fluid and full specification palettes to system and material colors. |
| 030 | White drawing mode | Ready | P3 | Use Paper for a light technical drawing and image export. |
| 031 | Pump orientation | Partial | P1 | The [installation editor](EQUIPMENT_2_VERTICAL.md#edit-a-pump-installation) records shaft, centre, nozzle DNs and vertical review declarations. The review derives suction azimuth from both flanges. Validate against an installation. |
| 032 | Double-suction pumps | Ready | P2 | [Inspect a horizontal split casing](EQUIPMENT_2_VERTICAL.md#inspect-a-horizontal-split-casing) with two opposed side flanges, paired bearings and a guarded drive. Schematic drawing only. |
| 033 | Motors and couplings | Partial | P2 | Ventilated coupling guard, terminal conduit, skid ties and studs. Vendor dimensions remain open. |
| 034 | Compressors | Ready | P3 | [Horizontal compressor layout](PLANT_EQUIPMENT.md#horizontal-compressors) with explicit face, axis, station and direction per nozzle. Schematic equipment only. |
| 035 | Shell-and-tube exchangers | Partial | P2 | Extend the shell and supports with heads, bundles and nozzles. |
| 036 | Horizontal and vertical vessels | Partial | P2 | Add internals and full vessel families to the schematic nozzle view. |
| 037 | Tanks and access | Partial | P3 | Add platforms, stairs, ladders and parametric connections. |
| 038 | Y and basket strainers | Ready | P2 | [Set dimensions, flow and roll, then review the extraction path](STRAINERS.md). Drawing only. Account for loss and weight separately. |
| 039 | Expansion joints and bellows | Ready | P2 | [Inspect single bellows or a tied universal joint](JOINT_TRAVEL.md) in 3D with independent travel limits. Save the drawing separately. Nominal pressure thrust only. Actual motion and tie loads require separate verification. |
| 040 | Safety and relief valves | Ready | P2 | Review the available valve family and its hydraulic function. |
| 041 | STEP or GLB attachments | Ready | P2 | [Local GLB shells](VISUAL_CATALOG.md#carcasas-glb-por-equipo) for tagged vessels and exchangers with a nozzle datum, rotation, offsets and separate catalog export. Static geometry only. STEP and clearance checks are outside this scope. |

### 03 · Supports and CAD editing

Start with support geometry that affects clearance and movement. Editing tools need to preserve connectivity, section properties and load definitions.

| ID | Feature | Status | Priority | Scope or next step |
|---|---|---|---|---|
| 042 | Editable pipe shoes | Ready | P2 | [Sliding shoe](VISUAL_CATALOG.md#patín-deslizante-de-alma-soldada) with editable length, width, height, base, web, saddle and web fillets. Visual on bare horizontal rests. Confirm the pipe attachment separately. |
| 043 | Clamps and U-bolts | Ready | P2 | [Two- and four-bolt split clamps](VISUAL_CATALOG.md#abrazaderas-partidas) for bare horizontal anchors alongside existing U-bolts. Visual only. Confirm mounting hardware and capacity separately. |
| 044 | Baseplates and gussets | Ready | P2 | Inspect schematic plates, stiffeners and gussets. |
| 045 | Lateral guides | Ready | P1 | Nominal guide faces on horizontal runs and risers use the entered gap. Review individual contact faces in load cycles. |
| 046 | Axial stops | Ready | P1 | Nominal stop plates use the entered clearance from the collar. |
| 047 | Variable and constant springs | Partial | P2 | [Review signed travel](HANGER_TRAVEL.md) from installed SUS to OPE by spring and condition. Enter documented up and down limits to report remaining stroke. Constant supports and moving seats remain open. |
| 048 | Articulated hangers | Partial | P2 | Add pins, clevises and articulated rod ends. |
| 049 | Relative support movement | Partial | P1 | Load cycles show relative pipe-to-seat motion on the solver normal. The [pressure cycle](INDUSTRIAL_VIEWER_11.md) shows signed seat-relative motion and a 3D marker. [Coupled motion](STRUCTURAL_COUPLING.md#compare-the-pipe-and-seat-at-one-support) animates the two translations at a single interface on shared axes, with signed components and separate vertical gap. Whole-model animation of the flexible rack remains open. |
| 050 | Parametric support library | Partial | P2 | [Library](VISUAL_CATALOG.md#patín-deslizante-de-alma-soldada) stores and reapplies a dimensioned shoe with source, revision and tags. Complete supporting steel and attachment assemblies remain open. |
| 051 | Support IDs and drawings | Partial | P2 | [A3 SVG](VISUAL_CATALOG.md#hoja-individual-de-revisión) with section, elevation, dimensions, node, tag and revision for each assigned sliding shoe. Fabrication release, materials, pipe attachment, steel details and other support types remain open. |
| 052 | Snapping | Ready | P2 | In Move, pick nodes, midpoints, centres and signed faces of model boxes or intersecting 3D pipe axes. Apply to selected coordinates without changing connectivity. Skew, parallel and disjoint runs have no unique crossing. |
| 053 | XYZ manipulator | Partial | P2 | Move a pipe station along global axes with a draft preview. Equipment transforms remain open. |
| 054 | Direct length editing | Ready | P2 | Edit the straight chord length with one endpoint fixed. Review the other runs connected to the moved point. |
| 055 | Multiple selection | Ready | P2 | Use window selection, groups and selection-based actions. |
| 056 | Assembly transforms | Ready | P2 | [Copy, move, rotate and mirror pipe groups](WORKBENCH_6.md). Copy attaches to a chosen node. Advanced stress data and equipment moves are restricted. |
| 057 | Custom work planes | Ready | P3 | [Work plane for Move](WORKBENCH_12.md#work-plane-for-move) from three nodes with signed local point coordinates, run and group offsets, drag handles and plant XYZ preview. Scoped to the active move. |
| 058 | Four synchronized views | Ready | P3 | [Four orthographic projections](INDUSTRIAL_VIEWER_12.md) with linked pan, zoom, pick and PNG. Deformation comparison stays in the two-pane viewer. |
| 059 | Filled section cuts | Partial | P3 | [Straight pipe sections](SECTION_CUTS.md) show known wall and insulation layers. Curves, fittings and equipment still need cut faces. |
| 060 | Technical annotations | Partial | P2 | Browser comments are linked to a revision and can be exchanged as JSON. Store notes, leaders and markup with the project. |
| 061 | First-person navigation | Ready | P3 | [Walk through the plant](PLANT_WALK.md) with keyboard, drag, elevation and eye height. Visual inspection only. The camera passes through objects. |

### 04 · Workbench productivity

Prioritize changes that speed up repeated engineering work. Existing shortcuts, layouts and context menus provide the baseline.

| ID | Feature | Status | Priority | Scope or next step |
|---|---|---|---|---|
| 062 | Resizable and detachable panels | Partial | P2 | Allow independent panel windows beyond the current resizing and compact overlays. |
| 063 | Custom workspace layouts | Ready | P2 | Save panel arrangements and restore them for different tasks. |
| 064 | Component context menus | Ready | P2 | Use actions specific to the selected pipe, device or support. |
| 065 | Floating property bar | Partial | P2 | Edit node coordinates, run length, guide or stop gap, guide/stop/rest friction and spring rate on the model. Other components remain open. |
| 066 | Spreadsheet-style editing | Partial | P2 | [Node and support](NODE_SUPPORT_WORKSHEET.md) and [pipe](PIPE_BLOCK_EDITING.md) worksheets support rectangular paste, fill, preview across pages, cancellation and one-step undo. The [run inspector and Line grid](PIPE_BLOCK_EDITING.md#editing-one-run) share the inline component size lock. The [single-point editors](NODE_SUPPORT_WORKSHEET.md#editing-one-point) preserve coordinates, spring presets and small movement components across edits. [Pump translations](NODE_SUPPORT_WORKSHEET.md#translating-a-declared-pump) move both faces and the centre together. The [equipment worksheet](EQUIPMENT_WORKSHEET.md) adds multi-nozzle geometry checks, limit review and one-revision changes. Other tables remain open. |
| 067 | Keyboard commands | Ready | P2 | Find actions in the command palette and use the assigned shortcuts. |
| 068 | Hierarchical model tree | Ready | P2 | Navigate equipment, systems, lines, supports and cases. |
| 069 | Model change history | Ready | P2 | [Pipe edits](PIPE_BLOCK_EDITING.md#keep-the-local-liquid-when-changing-a-run) preserve local liquid settings, keep the elbow loss with the bend and hold incompatible joins without an undo step. [Condition edits](EDIT_HISTORY.md#edit-an-operating-condition) refresh reports and support keyboard navigation, undo and redo. [Stop and recover](RESULT_REVIEW_AND_RECOVERY.md) during reload and large undo or redo. [Local change log](EDIT_HISTORY.md) across sessions on the same browser origin. It records up to 100 actions, retains up to 21 revisions in autosave and exports a JSON summary. Opening a different project replaces the local history. |
| 070 | Revision comparison | Ready | P2 | [Compare network inputs, recalculated results, signed vector changes and material quantities](REVISION_RESULTS.md) with history and saved JSON. |
| 071 | Dark theme | Ready | P3 | Use the dark workbench while keeping printed reports independent of the screen theme. |
| 072 | Toolbar customization | Ready | P3 | [Pin and order commands](RESULT_REVIEW_AND_RECOVERY.md#pin-and-order-commands) with a mouse or keyboard. The workspace bar stays accessible with the ribbon collapsed and follows the active project’s result availability. |
| 073 | Multiple monitors | Ready | P3 | Keep the 3D model and editor in the workbench. [Open a linked report](RESULT_REVIEW_AND_RECOVERY.md#follow-a-report-in-a-second-window) in another window with case and unit changes and a hold during edits. |

### 05 · Results and post-processing

Make the governing case, units, sign convention and scale visible wherever an engineer compares two results.

| ID | Feature | Status | Priority | Scope or next step |
|---|---|---|---|---|
| 074 | Thermal deformation animation | Ready | P2 | Play a selected displacement field with automatic or manual scale. |
| 075 | Mode shape animation | Ready | P2 | Select a normalized translation mode, inspect its frequency, scale, pause and clear the overlay. |
| 076 | Water hammer playback | Ready | P2 | Play saved hydraulic profiles in 3D with a synchronized time cursor on station histories. |
| 077 | Pressure wave propagation | Ready | P2 | [Compare sampled fronts and reflections](INDUSTRIAL_VIEWER_9.md) using threshold crossings or manual timing marks. The reviewer must match the same wave front. |
| 078 | Member force diagrams | Partial | P2 | Inspect N, Vy and Vz per member in a standalone stress solve. Coupled plots remain open. |
| 079 | Bending and torsion diagrams | Ready | P2 | Inspect My, Mz and T with extrema, station cursor and separate local frames. |
| 080 | Temperature maps | Ready | P2 | [Mean fluid and outer surface](INDUSTRIAL_VIEWER_11.md) by operating condition with range, units and run isolation. |
| 081 | Velocity and direction | Ready | P2 | Read the velocity legend and follow flow arrows. |
| 082 | Side-by-side cases | Ready | P2 | Compare signed reaction components or show deformed shapes in two synchronized views at one scale. |
| 083 | Scaled support reactions | Ready | P2 | Compare two support force or moment cases at a shared scale on the undeformed model. [Saved reactions](RESULT_REVIEW_AND_RECOVERY.md#saved-support-reactions) require complete vectors and unique support IDs. |
| 084 | Critical regions | Ready | P1 | Navigate ranked issues, highlighted elements and governing cases. |
| 085 | Support lift-off | Ready | P1 | [Vertical bearing states and openings](VIEWER_12_SUPPORTS.md) in the standard sheet and 3D, per condition for installed SUS and OPE. |
| 086 | Gap opening and closing | Ready | P2 | Replay solved contact states and gap openings from load cycles, with a trace for each gap. |
| 087 | Node history plots | Ready | P2 | Surge playback supports 3D selection of saved pipe stations and endpoints. The [cycle viewer](INDUSTRIAL_VIEWER_10.md) synchronizes the contact chart, motion and pipe stress with a selected pressure step. [Node history](INDUSTRIAL_VIEWER_11.md) adds contact force, relative motion, translation and adjacent pipe peaks. [Surge history](VIEWER_12_HISTORY.md) links head and XYZ motion at requested probe nodes to simultaneous network maxima and CSV. Stress utilization is network-wide. |

### 06 · Integration with Stabileo Structure

The critical test is a round trip from reactions to structural response and back to the piping model. Verify units, axes, sign and load case at every transfer.

| ID | Feature | Status | Priority | Scope or next step |
|---|---|---|---|---|
| 088 | Import a reference structure | Ready | P1 | Load a structural model and review its placement. |
| 089 | Steel profiles | Ready | P1 | Inspect supported sections, orientation and member identity. |
| 090 | Piping load export | Partial | P1 | Checked categories, alternatives, signs and offset moments through the receiver parser and beam cuts. [Destination summary](STATION_STRUCTURE.md) flags disconnected nodes. Verify project axes and load combinations. |
| 091 | Node displacement comparison | Ready | P1 | Compare compatible nodes and cases after transforming vectors. [Operating differences](RESULT_REVIEW_AND_RECOVERY.md#saved-displacements) require the same points on both sides. |
| 092 | Pipe-to-rack clashes | Ready | P1 | Review profiles, insulation, approximation bounds and declared envelopes. |
| 093 | Pipe-to-pipe clashes | Ready | P1 | Viewer 7 adds automatic scans, reversible joint exclusions and JSON evidence. |
| 094 | Equipment and accessory clashes | Partial | P1 | Rack envelopes are integrated. Viewer 7 adds component pairs. Verify vendor solid coverage separately. |
| 095 | Automatic support links | Ready | P1 | [Placement checks](STRUCTURE_2.md#elegir-el-destino-de-cada-apoyo) hold the export for multiple eligible nodes or members and warn about isolated nodes. [Save and compare links](STRUCTURE_2.md#comparar-vínculos-entre-revisiones) by condition and support in a separate geometry record. Changes hold placed downloads. |
| 096 | Rack stiffness per support | Partial | P1 | Attachment mappings, motion and equilibrium diagnostics available for linear frames. Extend to constrained interfaces. |
| 097 | Coupled stiffness transfer | Partial | P1 | Full cross terms, frame transforms, offsets and condensed loads in the diagnostic. Constrained axes remain open. |
| 098 | Iterative coupled solution | Partial | P1 | Two-way static solution with contact updates and residuals. Braced rack checked with multiple changes of contact. Mixed friction and up to four cycles are available. Independent checks cover 227 steps on a synthetic rack and 3,450 steps in a 90-case sweep. Field data, stability and industrial validation remain open. |
| 099 | Member verification | Partial | P2 | [Member screening](STRUCTURAL_COUPLING.md#member-limits-and-rack-load-combinations) checks project limits per member and combination at case endpoints. Intermediate friction steps, code resistance, buckling and stability remain open. |
| 100 | Joint optimization | Open | P3 | Compare rack sections and support layouts after validating the coupled solution. |

### 07 · Core reliability and review findings

Treat a failed or inconclusive solve as a review condition. Retain the numerical estimate and record why it cannot support a pass.

| ID | Feature | Status | Priority | Scope or next step |
|---|---|---|---|---|
| 101 | CAESAR II and EPIPE differences | Partial | P0 | [Report coverage](COMMERCIAL_BENCHMARK.md#compare-report-coverage) flags differing locations and separates partial reference allowables from peaks and tolerance checks. [Load vector coverage](COMMERCIAL_BENCHMARK.md#check-the-named-loads) distinguishes missing T/P/D/F terms from explicit zeros and rechecks force and displacement destinations after geometry cleanup. Lost destinations withhold the affected cases and dependent differences. [Reselecting a regenerated export](COMMERCIAL_BENCHMARK.md#reopen-regenerated-exports) withdraws the previous comparison and downloads even at the same path. Rotation replay (historical study) checks equivalent XML section inputs against the WASM importer and rejects ambiguous attributes. [Missing fitting references](CAESAR_IMPORT_REVIEW.md#reopen-unresolved-fittings) block reopening a damaged model. [Physical end review](COMMERCIAL_BENCHMARK.md) distinguishes stress recovery, joint assumptions and unavailable sections. Tutorial A and six paired XML comparisons reproduced. [XML checks](CAESAR_IMPORT_REVIEW.md#numeric-input-and-comparison-checks) reject conflicting report copies, inconsistent row counts, duplicate attributes and ambiguous result components. Stress and geometry comparisons share the checked reference rows. [Offline studies](CAESAR_IMPORT_REVIEW.md#offline-motion-and-restraint-comparisons) count each repeated restraint report once. NRG4 node 6 resolved. Historical tee comparison reproduced. The [tee endpoint review](CAESAR_COMPARISON.md) isolates unit factors at all six ends in model C. Use the [rerun checklist](CAESAR_RERUN.md) to confirm stiffness, B31J and reducer definitions in fresh exports. |
| 102 | Incorrect passing results | Partial | P0 | [Replacing a study at the same path](RESULT_REVIEW_AND_RECOVERY.md#reselect-a-revised-study) withdraws old rack, stiffness and revision results and downloads. [Console review](RESULT_REVIEW_AND_RECOVERY.md#check-a-network-from-the-tool-console) separates command completion from calculation and design status before applying a network. [Older viewer projects](RESULT_REVIEW_AND_RECOVERY.md#check-an-incomplete-project) cannot silently substitute operating temperature, pressure or fluid properties on import. [Operating fluid](RESULT_REVIEW_AND_RECOVERY.md#check-the-operating-fluid) stays consistent through searches, placement, import and undo. [Design inputs](RESULT_REVIEW_AND_RECOVERY.md#edit-design-data) suspend results and exports while an entry is invalid. [Saved calculations](RESULT_REVIEW_AND_RECOVERY.md#reopen-a-saved-calculation) link the report and results to the inputs. Static preview rejects mismatches and labels older readings. [Rust audits](PRESSURE_RANGE_VALIDATION.md#reusing-a-stress-result-after-input-changes) compare the network and stress options with the original solve. Reports withhold stale evaluations and flag incomplete range coverage. A [missing required NPSH margin](PUMP_INSTALLATION.md#required-npsh-evidence) blocks approval of a running tabulated pump, including in saved results. [Pump curve editing](PUMP_INSTALLATION.md#editing-a-pump-curve) rejects blank NPSHr cells and preserves unrelated data. [Run edits](PIPE_BLOCK_EDITING.md#editing-one-run) preserve valve travel and pressure on rename, and reject invalid pump heads. [Point edits](NODE_SUPPORT_WORKSHEET.md#editing-one-point) preserve failed or rejected geometry through tag changes. The [import checks](CAESAR_IMPORT_REVIEW.md#numeric-input-and-comparison-checks) prevent a malformed pressure from silently defaulting to zero. The [case reports](RESULT_REVIEW_AND_RECOVERY.md) and [offline review](OFFLINE_REVIEW.md) distinguish an incomplete solve from a missing linear bound. The [reducer bounds](CAESAR_REDUCER_AUDIT.md) keep unverified factors visible through save and export. Checks block unverified pressure cycles and missing ranges. [Pressure review](PRESSURE_RANGE_REVIEW.md) lists applied and masked changes by run. The [friction-guide benchmark](SUPPORT_CONTACT_VALIDATION.md) checks reversal and contact forces against independent planar solutions. In 5,500 synthetic guide histories the [second-equilibrium search](CONTACT_AMBIGUITY.md) withheld all 83 cases with competing planar solutions at the first ambiguous step. Its finite search cannot prove uniqueness. The [moving-guide reference](CORE_3_VALIDATION.md#moving-guide-on-the-pressure-elbow) checks both contact faces, free travel and the elbow displacement component. The [two-rest example](CORE_3_VALIDATION.md#pressure-elbow-on-two-frictional-rests) checks 30 displacement stress ranges, including lift-off. The [pressure-cycle review](CORE_6_PRESSURE.md) now tracks friction through unloading. Independent two-seat references cover a planar elbow and a [spatial riser with lift-off](CORE_6_PRESSURE.md#spatial-riser-with-lift-off-and-reseating). The [nominal wall check](CORE_7_PRESSURE.md) independently checks 784 pipe peaks and 16 ranges. The [curved riser](CORE_8_PRESSURE.md) exercises lift-off and reseating with bend refinement. The [solid comparison](CORE_9_PRESSURE.md) finds earlier lift-off at N5 for three radii. Two independent solid implementations share a contact law. An [optional rotation study](VIEWER_12_BENDS.md) matches the sampled transitions for this case, with up to 0.225 kN difference in normal reaction. The [wall benchmark](CORE_10_PRESSURE.md#wall-discretization) and [CSV comparison](VIEWER_12_BENDS.md#compare-readings) separate that difference from contact timing. The [local contact study](CORE_11_PRESSURE.md) isolates pressure-step sensitivity. External validation and code acceptance of pressure cycles remain open. |
| 103 | Time-history verification | Partial | P0 | [Water hammer](RESULT_REVIEW_AND_RECOVERY.md#check-the-liquid-before-water-hammer) records the initial liquid and wave input and rejects mixed states. Inspect [midpoint reactions](CORE_SUPPORT_HISTORY.md) by support and load direction. [Combine recorded supports](CORE_SUPPORT_HISTORY.md#combine-recorded-supports) at one instant and verify the resultant at a common reference from the original network and CSVs. [Preview the structural step](CORE_SUPPORT_HISTORY.md#check-the-structural-time-step) and inspect [peaks between samples](CORE_PEAK_SAMPLING.md). Independent checks cover damped reactions, simultaneous vectors during reversal, signed damper forces and energy. The workbench exports both modal bases and independent sensitivity flags for dampers and supports. The [large header sweep](CORE_9_DYNAMICS.md) found sensitivity at 128 modes. A [Rust experiment](../crates/piping-stress/src/dynamics/ritz.rs) compares load-dependent bases on three geometries and rejects histories with different time grids. The [detector study](CORE_10_DYNAMICS.md#combining-the-checks-after-inspecting-the-misses) still shows local misses. A [larger basis](CORE_11_DYNAMICS.md) catches additional discrepancies on selected models. The [measurement reader and viewer](CORE_FIELD_HISTORY.md) share an exact-time comparison for total head and signed motion. The [fast pulse study](CORE_FAST_REFINEMENT.md) and mode comparison expose sampling and basis sensitivity. The [three-grid check](CORE_SURGE_GRID.md#workbench) compares peaks at native sample times and isolates cavity response. Measured device data, independent peak verification and hydraulic feedback remain open. |
| 104 | Dynamic mesh warnings | Partial | P0 | Both caps tested. Unverified modes block spectrum and computed DLF passes. The [HX-201 control](CORE_5_REACTION_HISTORY.md#hx-201-station-integration-test) exercises the mesh warning through export and external review. Verify refinement against industrial measurements. |
| 105 | Vertical pumps under API 610 | Partial | P1 | The [OH3/OH6 review](EQUIPMENT_2_VERTICAL.md) checks manual pairs and simultaneous model loads by condition, support state and friction variant. Independent vendor comparisons remain open. |
| 106 | Independent CalculiX checks | Partial | P1 | Extend component references to support interaction and full dynamic networks. |
| 107 | Industrial model size | Partial | P1 | Six XML inputs displayed through 378 elements. C solves with both tees. E and F have cancellable stress-only review. File imports and the second solve for selected reducers can be stopped. Confirm the missing hydraulic boundaries and repeat on larger networks. |
| 108 | Performance and memory | Partial | P2 | [Targeted layout updates](PLANT_WORKBENCH.md#recalculation-and-review-panels) reduced median repeat Solve from 1.29 s to 1.00 s on the synthetic 640-run case. [Entering Results](PLANT_WORKBENCH.md#entering-results-from-an-input-table) now avoids one layout of the outgoing table. [Navigation](VIEWER_PLANT_TRIAL.md) covers three plants. The [native benchmark](PLANT_SOLVE.md) records elapsed time, peak RSS and timeouts on 20 models. [Parallel contact panels](PLANT_SOLVE.md#parallel-contact-panels) preserved all 20 CLI responses byte for byte. The 1,779-run case took 61–62 s and still lacks a linear certificate. [Large coupled edits](RESULT_REVIEW_AND_RECOVERY.md) can be stopped. The [workbench probe](PLANT_WORKBENCH.md) measures full browser RSS and UI delay. Refreshing a synthetic 640-run line took 1.25 s versus 1.54 s before. Measure target GPU, larger plants and remaining UI stalls. |
| 109 | Result traceability | Partial | P1 | [Signed pipe losses](RESULT_REVIEW_AND_RECOVERY.md#check-a-rising-pipe) retain missing readings as unavailable in saved previews. [Pump route comparisons](PUMP_ROUTING.md#compare-losses-at-different-temperatures) isolate local losses from elevation and export the displayed order and calculation basis. [Steady reports](RESULT_REVIEW_AND_RECOVERY.md#read-a-steady-hydraulic-result) distinguish the reference liquid, local properties, valve differential and developed pump head. [Offline reviews](OFFLINE_REVIEW.md#check-the-file-before-review) check the embedded model and readings before showing a decision. [Grouped findings](RESULT_REVIEW_AND_RECOVERY.md#design-verdict-and-individual-cases) retain the project limit, the numerical basis and navigation by affected run. XML reducer choices retained. Transient load and timeline CSVs share a run ID, revision fingerprint, event and condition. Extend traceability to other deliverables and assumptions. |
| 110 | Reproducible validation manual | Ready | P1 | Regenerate the manual from benchmark tests and preserve exceptions. |

### 08 · Engineering deliverables

Keep a drawing, the material quantities and the calculation report tied to the same model revision. Check downstream files in the receiving tools.

| ID | Feature | Status | Priority | Scope or next step |
|---|---|---|---|---|
| 111 | Automatic isometrics | Partial | P2 | Validate complex multi-sheet fabrication drawings beyond the current SVG output. |
| 112 | Automatic dimensioning | Ready | P2 | Use the dimensions and elevations generated for the isometric. |
| 113 | Weld numbering | Partial | P2 | [Line sheets](LINE_TAKEOFF.md) store shop and field weld IDs, show drawing labels and block stale exports. Confirm ID continuity across revised line geometry and reissued drawings. |
| 114 | Spool breakdown | Partial | P2 | [Spool detail](SPOOL_DETAIL.md) includes selected breaks, assigned welds and holds for missing deductions. Verify shop and field boundaries, revision tracking and the schedule with a fabricator. |
| 115 | Material quantities and weights | Ready | P2 | Export the bill of materials and check the basis of reported weights. |
| 116 | Support schedules | Ready | P1 | Review loads, support types, locations and applicable cases. |
| 117 | Nozzle load schedules | Partial | P1 | [Static schedule](NOZZLE_SCHEDULE.md) combines pump and explicitly assigned vessel ports with signed OPE/SUS vectors in global axes, separated by condition and friction variant. CSV and print carry units and the network fingerprint. Assignments last one solve. Validate the export with equipment reviewers. |
| 118 | Custom calculation reports | Partial | P2 | Expand project headers and case selection into reusable templates. |
| 119 | DXF export | Partial | P2 | [Line and spool axes](LINE_DXF.md) export at 1:1 in mm with six layers and 3D length labels. Independent readback covers four public files. Test target CAD round trips and associative dimensions. |
| 120 | IFC exchange | Partial | P3 | [IFC4 pipe axes](PIPE_IFC.md) by line and spool. Independent readback checks identifiers, placement and system membership. Solids, connections, import and operator BIM checks remain open. |
| 121 | Model views in report PDFs | Partial | P2 | Compose named 3D views directly into engineering reports alongside tables. |
| 122 | Revision quantity changes | Ready | P2 | [Pipe and BOM changes](REVISION_RESULTS.md) include fittings, valves, pumps, insulation and support counts. CSV distinguishes estimates and leaves unknown masses blank. |

### 09 · Follow-up from engineering reviews

Retain these checks as regression targets even where the original defect has been addressed.

| ID | Feature | Status | Priority | Scope or next step |
|---|---|---|---|---|
| 123 | Recover a catalog on undo | Ready | P1 | Restore a compatible catalog in the same history. Loading a replacement catalog starts a new catalog history. |
| 124 | Incomplete rack placement | Ready | P1 | Suspend measurement while placement inputs are incomplete. |
| 125 | Vertical pump warnings | Partial | P1 | Explicit vertical or invalid axes keep plant loads and block horizontal approval. The vertical panel distinguishes displayed loads from a governing check and withholds incomplete batches and offset pumps. |
| 126 | Unverified dynamic results | Partial | P0 | [Run records](CORE_SUPPORT_HISTORY.md#check-the-submitted-event) distinguish submitted settings, resolved steps and selected reaction probes. Incomplete support selections invalidate the full set of receipts. [Peak and vector comparisons](CORE_SUPPORT_HISTORY.md#check-the-modal-and-liquid-evidence) are recomputed before display and export. Inconsistent liquid sources and truncated histories block a clean receipt. [Verification signals](CORE_5_REACTION_HISTORY.md#check-the-intended-solve) reach reports, CSV and transfer checks. Legacy or unverified occasional results cannot feed a load sheet. The reader checks both load families, timeline and optional solve record. [Signed support histories](CORE_SUPPORT_HISTORY.md) can be checked against a retained digest. The [receiver probe](CORE_RECEIVER_PROBE.md) checks 178 native load vectors. A [mapped export](CORE_RECEIVER_PROBE.md#check-the-mapped-browser-export) reproduces 941 and 471 applied vectors on two clocks. Application import, physical mapping and response verification remain open. |
| 127 | Saved view documentation | Ready | P2 | Record the catalog content and rack placement checks used when restoring a view. |
