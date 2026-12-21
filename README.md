<h1 align="center">
  <img src="docs/brand/piping-mark.svg" width="36" height="36" align="absmiddle" alt="Pipe elbow mark" />
  Stabileo Piping
</h1>

<p align="center">
  <strong>Open-source piping analysis, in a browser tab.</strong><br>
  Move a pump or reroute a line in 3D. See how the change affects pressure drop, pipe stress
  and the loads on equipment and supports.
</p>

<p align="center">
  <a href="#what-it-is"><strong>What it is</strong></a> ·
  <a href="#a-tour-of-the-workbench"><strong>Take a tour</strong></a> ·
  <a href="#run-it-locally"><strong>Run it locally</strong></a> ·
  <a href="docs/VV_MANUAL.md">Verification manual</a> ·
  <a href="docs/STATUS_AND_NEXT_STEPS.md">Roadmap</a> ·
  <a href="#contributing">Contributing</a>
</p>

[![Two pump suction branches exceed the expansion stress limit. Moving both pumps 2 m along the X axis adds bends to their connections and brings peak expansion stress down from 109.8% to 27.3% of the allowable.](docs/media/hot-water-stress-trace.gif)](docs/media/hot-water-stress-trace.gif)

<p align="center"><sub>
  At 150 °C, moving both pumps 2 m and rerouting their connections reduces peak expansion
  stress from <strong>109.8% to 27.3%</strong> of the allowable.<br>
  <a href="docs/media/hot-water-installation.webp">View the full installation</a> ·
  <a href="#recreate-the-installation">Recreate the installation</a> ·
  <a href="#follow-the-tour-yourself">Reproduce the change</a>
</sub></p>

> [!WARNING]
> **In development and uncertified.** Some checks can report a pass on incomplete or incorrect
> assumptions. Read the [known issues](docs/KNOWN_ISSUES.md), verify models and results
> independently, and do not use this software for design decisions.

---

## What it is

Stabileo Piping is a free, open-source workbench for engineers who design and review industrial piping systems.
It combines hydraulics, heat transfer and pipe stress analysis in one 3D model. The solver runs
locally in your browser, so you can analyse a plant without uploading its model to a server.

It is part of [Stabileo](https://github.com/lambdaclass/stabileo), the open-source structural
analysis project. Both use the same finite element engine. Stabileo Piping adds the fluid network,
operating conditions and piping code checks needed to study how a line behaves in service.

A layout designer can move a pump and check that there is room to remove its motor. A piping
engineer can inspect the loads on its nozzles and trace a stress check back to the forces,
moments and code equation behind it. A structural engineer can take the support reactions
into Stabileo and check how far the rack moves.

The solver, interface and benchmark tests are open source. Engineers, students and researchers
can follow a calculation from the model to the source code, reproduce it against a published
example and contribute a test for a case that disagrees.

## Why Stabileo Piping exists

Moving a pump changes the length and shape of the pipes connected to it. If the hydraulic model,
stress model and support load sheet are separate, each person reviewing the change has to check
that all three still describe the same installation. Stabileo Piping keeps the geometry and
operating conditions together so the team can review the consequences of one edit.

Take the hot water line above. What changes when you move both pumps 2 m along the X axis?

1. **Hydraulics.** The new route changes the pipe length and may add bends. Enter the losses
   for the new fittings and solve again to see where the pumps operate on their curves.
2. **Temperature.** The flow rate affects how much heat the water loses on the way to the
   separator. The thermal calculation supplies a mean fluid temperature for each run. You can
   inspect [which temperature the stress analysis used](docs/INDUSTRIAL_VIEWER_11.md), including overrides.
3. **Stress.** As the pipe heats up, its anchors, guides and nozzles restrain its growth.
   Check the sustained and expansion stresses against ASME B31.3 and the forces and moments
   on the pump nozzles against API 610.
4. **Structure.** The support loads deflect the rack. A moving support can lose contact with
   the pipe. In a separate [coupled study](docs/STRUCTURAL_COUPLING.md), the solver updates
   pipe reactions and rack movements together. The steelwork in the picture is a visual reference.

In the original layout, the two straight suction branches **E3** and **E5** reach 109.8% of the
allowable expansion stress. Moving the pumps adds bends that let the pipes flex as they heat up.
The highest expansion stress ratio then occurs on **E1**, at 27.3% of its allowable. Both layouts
use the same operating conditions of 150 °C and 1.5 MPa.

## A tour of the workbench

### Why are two pipes red?

![Two pumps feeding a hot water line. Runs E3 and E5 are red at 109.8% of the allowable expansion stress.](docs/media/stress-overview.webp)

<sub>The built-in Pump-to-Vessel model under expansion load case L4. The dashed box reserves space
for a rack column and a heat exchanger.</sub>

The [code trace](docs/CORE_12_TRACE.md) shows which end of the pipe governs the expansion check,
the local forces and moments there, the equation used and the allowable stress. In this example
it also flags a tee whose type was never declared.

[![Code trace for E3 with the expansion check, governing member end, signed actions and tee assumption](docs/media/stress-trace.webp)](docs/media/stress-trace.webp)

### Change the layout and see what follows

| [Move a pump and reconnect it](docs/WORKBENCH_12.md) | [Keep room to pull the motor](docs/WORKBENCH_11.md) |
| --- | --- |
| [![Teal preview of a translated pump and both new pipe connections](docs/media/pump-move.webp)](docs/media/pump-move.webp) | [![A motor withdrawal envelope extending past the installed pump](docs/media/motor-pull.webp)](docs/media/motor-pull.webp) |
| Moving equipment previews the new ports and proposes bends on each connecting pipe. Review the new bends and enter any additional hydraulic losses. | Check the space needed to withdraw a motor before accepting a new route. |

| [Route around an obstruction](docs/WORKBENCH_9.md) | [Let the rack respond](docs/STRUCTURAL_COUPLING.md) |
| --- | --- |
| [![Detour around an obstacle with two reducers and four required rack seats](docs/media/route-study.webp)](docs/media/route-study.webp) | [![Linear and second-order rack response compared, with a change of contact at N4](docs/media/rack-contact.webp)](docs/media/rack-contact.webp) |
| Compare pipe sizes, bends, reducers, support positions and estimated cost with the tie-ins held fixed. | In the near-lift example, a linear rack leaves a 39.8 µm gap at N4. With rack P-Δ feedback the support seats and carries 1.25 N. |

### Exchange and review

| [Edit many runs at once](docs/WORKBENCH_12.md#paste-pipe-properties) | [Review a returned file](docs/INTEROP_4.md) |
| --- | --- |
| [![Pipe worksheet with edited tags, schedules and loss coefficients](docs/media/sheet.webp)](docs/media/sheet.webp) | [![Import review showing a possible merge, a split and a missing intermediate restraint](docs/media/segments.webp)](docs/media/segments.webp) |
| Paste spreadsheet cells into the run worksheet. Every edited row is validated before the group is applied. | Import PCF, CAESAR II neutral `.cii` or CAESAR II input XML, then inspect splits, merges, loads and restraints that changed in transit. |

### Look inside a flange

| [Flange at E7 / N5](docs/FLANGE_ENGINEERING_1.md) | Stud and gasket contact |
| --- | --- |
| ![Pump discharge flange in the plant alongside an exploded view and load screening](docs/media/flange-inspector.webp) | ![Stud loads and sampled gasket compression around a partially open joint](docs/media/flange-contact.webp) |

Select the pipe end that carries the load, inspect the joint in 3D and see how bending redistributes
stud tension and gasket compression. The contact map uses rigid rings and unilateral springs with an
illustrative preload. A separate bolt design check takes the real dimensions, gasket and bolt data.

### Other analyses and deliverables

- **Hydraulics and temperature.** Network flow and head, pump operating points, NPSH,
  [temperature maps](docs/INDUSTRIAL_VIEWER_11.md) and [water hammer](docs/SURGE_REFERENCE.md)
  with the resulting support loads.
- **Stress and dynamics.** B31.3 sustained, expansion, occasional and hydrotest checks, B31J
  fitting factors, modal and response spectrum analysis and
  [pressure cycles](docs/CORE_11_PRESSURE.md). B31.4 and B31.8 coverage is partial.
- **Equipment and supports.** [Pump and vessel nozzle loads](docs/NOZZLE_SCHEDULE.md),
  [vertical in-line pumps](docs/EQUIPMENT_2_VERTICAL.md), a [visual catalog](docs/VISUAL_CATALOG.md)
  of instruments and supports, and a [support load sheet](docs/media/support-load-sheet.webp).
- **Deliverables and reviews.** Reports, isometrics and material lists,
  [revision comparison](docs/REVISION_RESULTS.md) with reaction sign reversals, comments pinned to
  a view, and a [standalone 3D snapshot](docs/OFFLINE_REVIEW.md) a reviewer can open without
  installing anything.

## Where it stands

The workbench is in active development. You can run examples, review models and reproduce
engineering comparisons locally. Independent validation is still in progress.

The [roadmap](docs/STATUS_AND_NEXT_STEPS.md#product-priorities) tracks five priorities and the
evidence still needed for each one. They cover industrial modelling, CAESAR II and PCF exchange,
traceable code checks, structural coupling, and optimisation of routes, supports and costs.

## Checked, in numbers

The [verification and validation manual](docs/VV_MANUAL.md) is generated from the repository's own
tests. For each comparison it records the reference, the computed value, the error and the
tolerance. In the published snapshot at `8addfa5`, **1,745 of 1,756** quantities met their
tolerances, across closed-form solutions, ASME B31.3 Appendix S, CAESAR II Tutorial A, NRC piping
benchmarks and EPANET, among others. All 11 differences outside tolerance are in the
[CAESAR II Tutorial A comparisons](docs/VV_MANUAL.md#caesar-tutorial-a).

These results describe the cases tested at that revision. The [CAESAR II comparison](docs/CAESAR_COMPARISON.md)
uses existing exports. Differences at [tees and reducers](docs/INTEROP_3.md) remain open, and
files exported by Stabileo Piping still need independent checks in the receiving software.
The [known issues](docs/KNOWN_ISSUES.md) document the assumptions and limits of each check.

## Run it locally

Install stable Rust with `rustup`, Node.js 24 or later, npm and `wasm-pack`. Run these commands from the
repository root.

```sh
rustup target add wasm32-unknown-unknown
cd web
npm ci
npm run build:wasm
npm run dev
```

Open the local URL printed by Vite. The two-pump example loads automatically. Press **Z** to focus
the drawing and **Z** again to restore the workspace.

### Recreate the installation

Start with **Examples → Pump-to-Vessel**. Save the two example files below using **Download raw
file** on GitHub.

1. In **Views → Visual catalog → Load JSON**, open the
   [equipment catalog](docs/examples/hot-water.catalog.json). It places the deaerator at N1 and the
   separator at N17, plus the control valve, gauge and U-bolt.
2. In **Structure → Open Stabileo…**, open the [steel frame](docs/examples/hot-water-frame.txt).
   Choose **Fit all**, then **Plant**.
3. In **Display**, choose **CAD** and turn on **Flow direction on model**. Hide equipment names,
   node numbers, obstacles and schematic support posts. Orbit and zoom to frame both vessels.

The vessel dimensions and the 50 steel members are illustrative. Loading them changes the drawing
only. Use [coupled analysis](docs/STRUCTURAL_COUPLING.md) with a separate structural study to
calculate rack movement.

### Follow the tour yourself

1. **Find the red runs.** In the default **Pump-to-Vessel** view, select **B31.3** and **L4 EXP**.
   Runs **E3** and **E5** reach 109.8% of the allowable expansion stress. Switch to **L2 SUS** to
   see weight and pressure alone.
2. **Trace the verdict.** Open **Results → Code trace → Peak stress**, choose **Locate** to find the
   run in the drawing and export **Trace JSON** to keep the checks and the model fingerprint
   together. The API 610 pump nozzle check is separate and also fails in this example.
3. **Move both pumps.** Select **E4 → Move equipment…**. Set ΔX to **2000 mm**, leave ΔY and ΔZ
   at zero and keep the **225 mm** bend radius. Review the new connections, supports and clearances,
   then choose **Apply & solve**. Repeat for **E6**. Each move adds two bends on the suction side
   and two on the discharge side. Each **Undo** reverses one move.
4. **Compare the same load case.** Select **B31.3** and look for **EXP · L1−L2**. The expansion
   case changes from L4 to L3 because the revised model no longer needs a separate held support
   case. The peak falls to **27.3%** on E1. **L2 SUS** now governs at **29.6%** on E10. Five spans
   still exceed the suggested maximum. The pump check uses inferred shaft and centre positions
   and requires purchaser approval under API 610 Annex F. Review the tee assumptions and enter
   losses for the added bends before relying on the hydraulic results.
5. **Try the studies.** Open [Corridor 17](docs/examples/blocked-corridor.json) for the route study
   and load the [near-lift example](docs/examples/rack-near-lift.json) with its
   [matching frame](experimental/structure-exchange/near-lift.stabileo.txt) for rack feedback. The
   [coupled review](docs/STRUCTURE_2.md) iterates pipe reactions and rack movement for sustained and
   operating loads. The optional second-order calculation applies to the rack. The pipe stays
   linear and friction is excluded in that mode.
6. **Open a flange.** In **Analysis → More → Flange Engineering**, select the loaded pipe end and
   open the contact map. For an Appendix 2 calculation and an optional PCC-1 assembly check, choose
   **Bolt design**.

### Exchange files carefully

Import PCF, CAESAR II neutral `.cii` or CAESAR II input XML. Export PCF or CII v14. Keep the project
JSON and the original source files so you can see what changed at each transfer. PCF and CII
exports can carry readable pump tags, curves and coordinates in Stabileo extensions, which a
receiving application may discard. Review them before sharing a file. See
[transfer limits and the receiver test](docs/INTEROP_TRANSFER.md) before exchanging a model.

## Privacy

The workbench solves models locally without an account. It can store an autosaved model, saved
views and review comments in your browser profile. Anyone using that profile may be able to
read them. Undo history lasts for the current session. Save a project file before clearing site
data and check exports and offline snapshots for plant or vendor information before sharing them.

## Under the hood

The [workbench](web) uses TypeScript and Three.js. The engineering libraries are written in Rust
and compiled to WebAssembly for the browser. The command line runs the same libraries natively.

### Command line and MCP

With Rust alone you can generate a standalone HTML report from the `pump-to-vessel` or
`loop-network` example. The [CLI](crates/piping-api/src/main.rs) also accepts JSON commands and
provides an MCP server over stdio, so an assistant can drive the same command API the workbench
uses.

```sh
cargo run --locked --release -p piping-api --bin piping-cli -- --example pump-to-vessel --report-html > report.html
cargo run --locked --release -p piping-api --bin piping-cli -- --mcp
```

### Tests

After installing the dependencies above, run these checks from the repository root.

```sh
cargo test --workspace --release --locked
cargo clippy --workspace --release --locked --all-targets -- -D warnings
cd web
npm run build:wasm
npm run build
npx playwright install chromium
npm test
```

Some comparisons require [local CAESAR II exports](docs/CAESAR_RERUN.md). Keep private project
files out of the repository.

### Repository layout

| Path | Responsibility |
| --- | --- |
| [web](web) | TypeScript, Vite and Three.js workbench |
| [piping-ir](crates/piping-ir) | Network model, dimensions and materials |
| [piping-stress](crates/piping-stress) | Frame model, support contact, code and equipment checks |
| [piping-hydraulics](crates/piping-hydraulics) · [piping-thermal](crates/piping-thermal) | Network flow, surge and heat transfer |
| [piping-optimize](crates/piping-optimize) | Coupled evaluation, sizing, support placement and routing |
| [piping-interop](crates/piping-interop) | Exchange formats, isometrics and bills of materials |
| [piping-api](crates/piping-api) · [piping-wasm](crates/piping-wasm) | Command API, CLI, MCP and browser bindings |
| [piping-vv](crates/piping-vv) · [docs](docs) | Benchmarks, generated manual and engineering guides |

The Stabileo structural engine revision is pinned in [Cargo.toml](Cargo.toml). Run the checks again
whenever that revision changes.

## Contributing

A small model with a known answer makes a particularly useful contribution.

- **Report a numerical discrepancy.** Include a minimal shareable model, the load case, the
  reference, the expected result and the actual result.
- **Check an assumption.** The [known issues](docs/KNOWN_ISSUES.md) and the open acceptance tests in
  the [engineering status](docs/STATUS_AND_NEXT_STEPS.md) say exactly which comparisons are missing.
- **Contribute code.** Include a regression test and run the relevant checks above.

Remove confidential plant and vendor data before filing an issue or attaching a model.

## License

[AGPL-3.0-only](LICENSE), the same license as the Stabileo engine.
