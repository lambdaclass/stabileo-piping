# Stabileo Piping

Model a piping installation in 3D, solve its hydraulics and pipe stresses, and see how a layout change affects pumps, supports and steelwork. The workbench runs locally in your browser. It uses Rust compiled to WebAssembly and the same finite element engine as [Stabileo](https://github.com/lambdaclass/stabileo).

[Run locally](#run-locally) · [Try the example](#why-are-two-pipes-red) · [Exchange files](#exchange-files) · [Validation and limits](#validation-and-limits)

[![Full hot water installation with two vessels, two parallel pumps, a control valve and a steel pipe rack](docs/media/hot-water-installation.webp)](docs/media/hot-water-installation.webp)

*Follow the yellow arrows from the deaerator on the left, through two pumps and a control valve, across the rack and up to the separator on the right. [Recreate this view](#recreate-the-installation).*

> [!WARNING]
> **Under development and uncertified.** Some checks can report a pass with incomplete or incorrect assumptions. Review the [known issues](docs/KNOWN_ISSUES.md) and verify models and results independently. Do not use this software for design decisions.

## Run locally

Install stable Rust with `rustup`, Node.js 24 or later, npm and `wasm-pack`. From the repository root, build the solver and start the workbench.

```sh
rustup target add wasm32-unknown-unknown
cd web
npm ci
npm run build:wasm
npm run dev
```

Open the local URL printed by Vite. The two-pump example loads automatically. Press **Z** to focus the drawing and **Z** again to restore the workspace.

## Recreate the installation

Start with **Examples → Pump-to-Vessel**. Save the two example files below using **Download raw file** on GitHub.

1. In **Views → Visual catalog → Load JSON**, open the [equipment catalog](docs/examples/hot-water.catalog.json). It places the deaerator at N1 and the separator at N17, plus the control valve, gauge and U-bolt.
2. In **Structure → Open Stabileo…**, open the [steel frame](docs/examples/hot-water-frame.txt). Choose **Fit all**, then **Plant**.
3. In **Display**, choose **CAD** and turn on **Flow direction on model**. Hide equipment names, node numbers, obstacles and schematic support posts. Orbit and zoom to frame both vessels.

The vessel dimensions and 50 steel members are illustrative. Loading them changes the drawing only. Use [coupled analysis](docs/STRUCTURAL_COUPLING.md) with a separate structural study to calculate rack movement.

## Why are two pipes red?

![Two pumps feeding a hot water line. E3 and E5 are red at 109.8% of the allowable expansion stress.](docs/media/stress-overview.webp)

*The built-in pump-to-separator model under expansion load case L4. The dashed box reserves space for a rack column and heat exchanger.*

1. In the default **Pump-to-Vessel** view, select **B31.3** and **L4 EXP**. Runs **E3** and **E5** reach 109.8% of the allowable expansion stress. Switch to **L2 SUS** to see the effect of weight and pressure alone.
2. Open [**Results → Code trace → Peak stress**](docs/CORE_12_TRACE.md). The trace shows which end of the member governs, the local forces and moments, the equation and the allowable stress. In this example, it also flags an undeclared tee type.
3. Choose **Locate** to find the run in the drawing. Export **Trace JSON** to keep the checks and model fingerprint together. The API 610 pump nozzle check is separate and also fails in this example.

[![Code trace for E3 with the expansion check, governing member, signed actions and tee assumption](docs/media/stress-trace.webp)](docs/media/stress-trace.webp)

## Change the layout

Select pump **E4** and choose **Move equipment…**. Enter **1050 mm** for ΔX. The preview moves both ports and proposes two bends on each connecting pipe. Check the new runs, clearances and supports before **Apply & solve**. One **Undo** restores the original network.

| [Reconnect the pump](docs/WORKBENCH_12.md) | [Check motor removal](docs/WORKBENCH_11.md) |
| --- | --- |
| [![Teal preview of a translated pump and both new pipe connections](docs/media/pump-move.webp)](docs/media/pump-move.webp) | [![A motor withdrawal envelope extending past the installed pump](docs/media/motor-pull.webp)](docs/media/motor-pull.webp) |
| Snap a port or midpoint to a chosen axis, crossing or box face. Review hydraulic losses for the added bends. | Compare withdrawal along six directions. A reserved access volume stays fixed when the equipment moves. |

Use the [visual catalog](docs/VISUAL_CATALOG.md) to place instruments, U-bolts, trunnions or a local STL mesh. Catalog dimensions contribute to clearance checks. Define the analytical supports and stiffness separately.

## Exchange files

Import PCF, CAESAR II neutral `.cii` or CAESAR II input XML. Export PCF or CII v14. Keep the project JSON and original source files so you can inspect what changed at each transfer.

| [Edit a set of runs](docs/WORKBENCH_12.md#paste-pipe-properties) | [Review a returned file](docs/INTEROP_4.md) |
| --- | --- |
| [![Pipe worksheet with edited tags, schedules and loss coefficients](docs/media/sheet.webp)](docs/media/sheet.webp) | [![Import review showing a possible merge, a split and a missing intermediate restraint](docs/media/segments.webp)](docs/media/segments.webp) |
| Paste spreadsheet cells into **Runs → Worksheet…**. The workbench validates every edited row before applying the group. Recorded sections stay locked. | Open **Issues → Import review → Compare file…**. Inspect possible splits and merges, then check the loads and restraints at intermediate nodes. |

PCF and CII exports can include readable pump tags, curves and coordinates in Stabileo extensions. Review these before sharing a file. A receiving application can discard those extensions. The CII review can display original expansion-joint and distributed-load records that the solver omits. See [transfer limits and the receiver test](docs/INTEROP_TRANSFER.md) before exchanging a model.

## Compare routes and rack response

| [Route around an obstruction](docs/WORKBENCH_9.md) | [Account for rack movement](docs/STRUCTURAL_COUPLING.md) |
| --- | --- |
| [![Detour around an obstacle with two reducers and four required rack seats](docs/media/route-study.webp)](docs/media/route-study.webp) | [![Comparison of linear and second-order rack response highlighting a change of contact at N4](docs/media/rack-contact.webp)](docs/media/rack-contact.webp) |
| In [Corridor 17](docs/examples/blocked-corridor.json), compare pipe sizes, bends, reducers, support positions and estimated costs while keeping the tie-ins fixed. | In the [near-lift example](docs/examples/rack-near-lift.json), linear coupling leaves a 39.8 µm gap at N4. With rack P-Δ feedback the support seats and carries 1.25 N. |

The [coupled review](docs/STRUCTURE_2.md) iterates pipe reactions and rack movement for sustained and operating loads. The optional second-order calculation applies to the rack. The pipe remains linear and this mode excludes friction.

## Inspect a flange joint

In **Analysis → More → Flange Engineering**, select the pipe end that carries the load. Inspect the connection in 3D, review the governing case and open the contact map to see how bending redistributes stud tension and gasket compression.

| [Flange at E7 / N5](docs/FLANGE_ENGINEERING_1.md) | [Contact map with illustrative preload](docs/media/flange-contact.webp) |
| --- | --- |
| ![Pump discharge flange in the plant alongside an exploded view and load screening](docs/media/flange-inspector.webp) | ![Stud loads and sampled gasket compression around a partially open joint](docs/media/flange-contact.webp) |

The contact map uses rigid rings and unilateral springs. For a separate Appendix 2 calculation and optional PCC-1 assembly check, choose **Bolt design** and supply the actual dimensions, gasket and bolt data.

## More analyses and deliverables

- **Hydraulics and temperature.** Review flow, head, pump operating points, NPSH and [temperature maps](docs/INDUSTRIAL_VIEWER_11.md). Inspect pressure waves and support response in a [surge study](docs/SURGE_REFERENCE.md).
- **Stress and dynamics.** Review B31.3 sustained, expansion, occasional and hydrotest checks, B31J fitting factors, modal response and [pressure cycles](docs/CORE_11_PRESSURE.md). B31.4 and B31.8 coverage is partial.
- **Equipment and supports.** Inspect [nozzle loads](docs/NOZZLE_SCHEDULE.md), [vertical pump pairs](docs/EQUIPMENT_2_VERTICAL.md) and the [support load sheet](docs/media/support-load-sheet.webp). Check the coordinate frame and signs before transferring loads.
- **Design reviews.** [Compare revisions](docs/REVISION_RESULTS.md), find reaction sign reversals, attach comments to a view and [share a standalone 3D snapshot](docs/OFFLINE_REVIEW.md). The recipient can review the snapshot without installing the solver.

## Validation and limits

The [verification manual](docs/VV_MANUAL.md) records the reference, computed value, error and tolerance for each comparison. In the published snapshot at `8addfa5`, **1,745 of 1,756** quantities met their tolerances. The manual covers closed-form solutions, ASME B31.3 Appendix S, CAESAR II Tutorial A, NRC piping benchmarks and EPANET, among others.

The [CAESAR II comparison](docs/CAESAR_COMPARISON.md) uses existing exports. [Tee and reducer discrepancies](docs/INTEROP_3.md) remain open. Commercial import of the exported models still needs independent validation. See the [engineering status](docs/STATUS_AND_NEXT_STEPS.md) for current evidence, scope and priorities.

## Command line and development

With Rust alone, generate a standalone HTML report from either `pump-to-vessel` or `loop-network`. The [CLI](crates/piping-api/src/main.rs) also accepts JSON commands and provides an MCP server over stdio.

```sh
cargo run --locked --release -p piping-api --bin piping-cli -- --example pump-to-vessel --report-html > report.html
cargo run --locked --release -p piping-api --bin piping-cli -- --mcp
```

<details>
<summary>Run the Rust and browser checks</summary>

From the repository root, after installing the dependencies above, run

```sh
cargo test --workspace --release --locked
cargo clippy --workspace --release --locked --all-targets -- -D warnings
cd web
npm run build:wasm
npm run build
npx playwright install chromium
npm test
```

Some comparisons require [local CAESAR II exports](docs/CAESAR_RERUN.md). Keep private project files out of the repository.

</details>

<details>
<summary>Repository layout</summary>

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

The structural engine revision is pinned in [Cargo.toml](Cargo.toml). Run the checks again whenever that revision changes.

</details>

## Contributing

For a numerical discrepancy, include a minimal shareable model, the load case, reference, expected result and actual result. Remove confidential plant and vendor data before filing an issue.

## License

[AGPL-3.0-only](LICENSE), the same licence as the Stabileo engine.
