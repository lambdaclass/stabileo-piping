# Stabileo Piping

<p align="center">
  <strong>Pipe stress and process hydraulics on the Stabileo engine.</strong><br>
  Open-source software for piping analysis that runs in the browser, built on the same finite
  element engine as <a href="https://github.com/lambdaclass/stabileo">Stabileo</a>.
</p>

> [!WARNING]
> **Work in progress.** This is an early version under active development. It has not been
> certified, its results have not been checked against a licensed CAESAR II run beyond the public
> examples listed below, and [`docs/KNOWN_ISSUES.md`](docs/KNOWN_ISSUES.md) lists verdicts that can
> report a pass that is not there. Do not use it for design decisions.

<table>
  <tr>
    <td width="50%"><img src="docs/media/viewer-stress.webp" alt="A pump-to-separator line in the 3D viewer, coloured by ASME B31.3 stress ratio" /></td>
    <td width="50%"><img src="docs/media/viewer-pump.webp" alt="Close view of a centrifugal pump with flanged nozzles, an anchor and pipe supports" /></td>
  </tr>
  <tr>
    <td><sub>The built-in pump-to-separator example, coloured by ASME B31.3 stress ratio.</sub></td>
    <td><sub>Components drawn from the model: pump, weld-neck flanges, anchors and supports.</sub></td>
  </tr>
</table>

---

## What it is

Stabileo Piping analyses process piping: flexibility and code stresses under weight, pressure and
temperature, steady and transient hydraulics, and the loads the pipe puts on equipment and
supports. The solver is written in Rust and compiled to WebAssembly, so the browser workbench
runs it on your own computer. The same commands are available from a CLI and from an MCP server
for AI agents.

The stress model is a 3D frame solved by **`dedaliano-engine`**, Stabileo's structural engine,
pinned by git revision. A pipe and a steel beam are the same kind of element for that engine,
which is what makes it possible to pass pipe support loads to a Stabileo structure (see below).

## What works today

See the [engineering status and feature roadmap](docs/STATUS_AND_NEXT_STEPS.md) for the current scope, validation limits and priorities.

| Area | Status | What it does |
|------|--------|--------------|
| **Pipe stress, ASME B31.3** | Available, under audit | Sustained, expansion and occasional stresses (S_L, S_E, S_A), B31J flexibility and SIFs, one-way supports with friction, spring hangers, multiple operating conditions, modal and response-spectrum cases. |
| **Pipelines, B31.4 / B31.8** | Partial | Restrained and unrestrained checks on the same model, using B31.4-2012 and B31.8-2014. |
| **Equipment and components** | Available | API 610 pump nozzle loads, vessel nozzle loads on a shell model with ASME VIII-2 stress limits, flange design (ASME VIII-1 Appendix 2, PCC-1 bolt assembly). |
| **Hydraulics** | Available | Pipe networks with pumps, control and relief valves and NPSH (checked against EPANET 2.2), a fluid library (IAPWS water, seawater, glycols, hydrocarbons), two-K fittings, two-phase pressure drop and water hammer by the method of characteristics. |
| **CAESAR II interoperability** | Available | Import of `.cii` neutral files and CAESAR II XML input exports, and export of `.cii` (v14). Exported files have not been opened in CAESAR II. |
| **Support loads to Stabileo** | Experimental | A support load sheet by category (operating, empty and test weight, anchor, friction, wind, seismic) and an export that Stabileo can paste or merge as load cases. The export has not yet been tried in a running Stabileo. |
| **Web workbench** | In development | 3D viewer with components to scale, load cases, deformed shape, stress and hydraulic colouring, reports and exports. |

<table>
  <tr>
    <td><img src="docs/media/support-load-sheet.webp" alt="Support load sheet with loads by category for each support, and download buttons for CSV, Stabileo and JSON" /></td>
  </tr>
  <tr>
    <td><sub>The support load sheet: the loads each support puts on the structure, by category, ready to send to Stabileo.</sub></td>
  </tr>
</table>

## Checked, in numbers

- The Rust workspace keeps **6** tests outside its default run. Two document differences with
  CAESAR II Tutorial A. Three require local CAESAR II inputs and one regenerates EPANET fixtures.
  A [separate diagnostic](docs/CORE_4_TEE_COMPARISON.md) reproduces one pair of historical tee factors
  on five legs and one run-end stress range within the original tolerances.
  The NRC NRG4 longitudinal stress comparison runs in the default suite. See the
  [validation snapshot](docs/STATUS_AND_NEXT_STEPS.md#verification-and-open-risks) for dated test counts.
- **1,745 of 1,756** quantities fall within tolerance in the [verification manual](docs/VV_MANUAL.md). Its 28 suites cover
  closed-form solutions, ASME B31.3 Appendix S, CAESAR II Tutorial A, the NRC piping benchmark
  problems, EPANET 2.2 and others. Each one lists its reference, computed value, error and
  tolerance. The manual is generated from the tests and is not a certification.
- Public CAESAR II XML exports with full results: on the three smaller models, displacements,
  forces and stresses agree within about 5 %. The larger ones and the open differences are tracked in
  [`docs/KNOWN_ISSUES.md`](docs/KNOWN_ISSUES.md).

## Getting started

Requirements: Rust (stable) and Node.js. For the browser build, also the
`wasm32-unknown-unknown` target and `wasm-bindgen-cli`.

```bash
# Run the test suite and lints locally
cargo test --workspace --release
cargo clippy --workspace --release --all-targets -- -D warnings

# Solve a built-in example and write the calculation report as HTML
cargo run -p piping-api --bin piping-cli -- --example pump-to-vessel --report-html > report.html

# Build the engine for the browser and start the workbench
cargo build --release --target wasm32-unknown-unknown -p piping-wasm
wasm-bindgen --target web --out-dir web/src/wasm target/wasm32-unknown-unknown/release/piping_wasm.wasm
cd web && npm install && npm run dev
```

The built-in examples are `pump-to-vessel` and `loop-network`. `pump-to-vessel` fails its API 610
pump nozzle check on purpose, to show how a failing design is reported.

### Try the workbench

Use **Focus** or **Z** to give the drawing more space. Use **Restore workspace** or **Z** to return to the previous layout. The [Workbench 3.0 roadmap](docs/WORKBENCH_3.md) and [implementation tracker](docs/WORKBENCH_TRACKER.md) cover design goals, completed work and verification (in Spanish).

1. **Model:** select a run in the drawing, model explorer or input grid. Ctrl-click (Command-click on macOS) to group pipes, or use **Select group**. Extend the group to the next tee or equipment, preview a material change and apply it as one undoable edit. Imported stress sections are locked for group edits. Use **Ortho** to switch projection and **Display** to change the background. The support graphics are schematic, not fabrication details.
2. **Analysis:** edit operating conditions and inspect the generated load combinations. **Stress audit** checks whether the analysis is complete enough for the software's sign-off policy; it is not engineering certification.
3. **Results:** in Pump-to-Vessel, compare **L2 SUS** and **L4 EXP** with **Ratio > 100%** selected. **Active case** follows the selected load case; **Envelope** shows the governing sustained and expansion checks across operating conditions. Pump checks are separate: **Pump loads** shows the governing operating condition, nozzle and centre loads in pump axes, not the currently plotted pipe stress case. Ratios use 1.0 as the limit, not 100.
4. **Deliverables:** choose a report, review the title block and export the model view, isometric or tables. To run the browser regressions from `web/`, use `npx playwright install chromium`, `npm run build` and `npm test` after generating the WASM bindings.

To annotate a solved model, open **Results → Comments** and pick a node or run. Notes stay in this browser for the matching revision. Share them as JSON or export a standalone 3D snapshot for reviewers. See the [review guide](docs/OFFLINE_REVIEW.md) and [revision comparisons](docs/REVISION_RESULTS.md).

## Repository layout

| Path | Contents |
|------|----------|
| `crates/piping-ir` | The JSON model: nodes, pipes, pumps, valves, supports, operating conditions; pipe dimensions and materials. |
| `crates/piping-stress` | Stress analysis on `dedaliano-engine`: compiler to a 3D frame, support contact, B31.3, B31.4/B31.8, equipment checks, support load sheet. |
| `crates/piping-hydraulics` | Network hydraulics, fluids and fittings, two-phase flow, water hammer. |
| `crates/piping-thermal` | Heat transfer along each pipe, feeding metal temperatures to the stress check. |
| `crates/piping-optimize` | Coupled evaluation, clearance, support spans and placement, diameter sizing, routing. |
| `crates/piping-interop` | CAESAR II `.cii` and XML, PCF, isometric drawings, bill of materials. |
| `crates/piping-api` | The JSON command API, the `piping-cli` binary and the MCP server. |
| `crates/piping-wasm` | The API compiled to WebAssembly for the browser. |
| `crates/piping-vv` | Benchmark records and the generator of the V&V manual. |
| `web/` | The browser workbench (TypeScript, Vite, Three.js). |
| `docs/` | V&V manual and known issues. |

To move to a newer engine, bump the `dedaliano-engine` revision in `Cargo.toml` and re-run the
tests.

## Contributing

This is early-stage work, so the code and its interfaces still change often. If you find a wrong
result, an issue with the model, the reference and the value you expected is the most useful
report.

## License

[AGPL-3.0-only](LICENSE), the same licence as `dedaliano-engine`.
