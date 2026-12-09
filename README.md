# Stabileo Piping v2

A clean-slate, **pure-piping** coupled engineering platform combining:

1. **Steady-state pipe-network hydraulics** (Kirchhoff mass continuity + Darcy–Weisbach / Colebrook–White energy balance + pump curves & NPSH cavitation margins),
2. **ASME B31.3 structural pipe stress analysis** on Stabileo's 3D FEM kernel **`dedaliano-engine`** (upstream [`lambdaclass/stabileo`](https://github.com/lambdaclass/stabileo), pinned by git revision; the piping-specific pieces — support contact with friction, B31J flexibility, API 610 — live in this repo),
3. **Coupled optimization & routing checks** (3D obstacle & pipe-to-pipe capsule clearance, ASME B31.1 support-span placement, automatic DN upsizing, and thermal expansion-loop sizing),
4. **Formal Lean 4 specifications (`verify/`)** for hydraulic certificates, incidence conservation laws, and linear error bounds (no `sorry` in the sources, but **not machine-checked yet**: `lake build` has not been run in CI), and
5. **A lightweight, pure-piping isometric web viewer (`web/`)** built with Vite 6 + TypeScript — zero building-editor baggage.

---

> **Known issues:** some verdict paths can report a pass that is not there. See [`docs/KNOWN_ISSUES.md`](docs/KNOWN_ISSUES.md) before relying on a `PASS`.

> **Verification and validation:** [`docs/VV_MANUAL.md`](docs/VV_MANUAL.md) collects every benchmark (closed-form solutions, ASME B31.3 Appendix S, CAESAR II Tutorial A, the NRC problems, EPANET 2.2, ...) with its reference, computed value, error and tolerance, following ASME V&V 10 / V&V 20. It is generated from the tests: `cargo run --release -p piping-vv --bin vv-manual`. It is not a certification.

## Architecture Overview

```text
                    ┌────────────────────────────────────────┐
                    │   JSON Network IR  (piping-ir)         │
                    │   Nodes · Pipes · Pumps · Valves ·     │
                    │   Supports · Conditions · Obstacles    │
                    └──────────┬──────────────────┬──────────┘
                               │                  │
              ┌────────────────▼───────┐  ┌───────▼────────────────────────┐
              │   piping-hydraulics    │  │   piping-stress                │
              │   Mass & Energy Solver │  │   ASME B31.3 (SL, SE, SA)      │
              │   Pump Curves & NPSH   │  │   + dedaliano-engine (3D FEM   │
              │   HydraulicCertificate │  │     & Interval Certification)  │
              └────────────────┬───────┘  └───────┬────────────────────────┘
                               │                  │
                               └────────┬─────────┘
                                        ▼
                    ┌────────────────────────────────────────┐
                    │   piping-optimize (Coupled Evaluator)  │
                    │   Clearance · Spans · DN Sizing ·      │
                    │   Thermal Expansion Loops              │
                    └───────────────────┬────────────────────┘
                                        │
                  ┌─────────────────────┼─────────────────────┐
                  ▼                     ▼                     ▼
     ┌─────────────────────┐ ┌─────────────────────┐ ┌────────────────────┐
     │ piping-api / CLI    │ │ verify/ (Lean 4)    │ │ web/ (Vite 6 + TS) │
     │ JSON / AI-Agent I/O │ │ PipingVerify proofs │ │ Isometric 3D SVG   │
     └─────────────────────┘ └─────────────────────┘ └────────────────────┘
```

### Using upstream `dedaliano-engine` without forking it

`Cargo.toml` pins Stabileo's structural FEM and interval-certification engine by revision:

```toml
dedaliano-engine = { git = "https://github.com/lambdaclass/stabileo", rev = "a0907d2684642a7da5ea5bd40df24c2465477d1c", default-features = false }
```

Stiffness assembly, sparse/dense solvers, modal analysis and the a posteriori interval error
bounds (`certify_linear_3d`, `force_bounds_3d`) come from upstream unchanged. What is specific to
piping is built here on the engine's public API, in `crates/piping-stress`:

- **Support contact** (`support_contact.rs`): one-way rest/guide/line-stop gaps with Coulomb
  friction in one or two directions, solved by a semi-smooth Newton method on the model condensed
  onto the gap nodes (exact Coulomb return mapping, exact tangent, line search that stops at the
  kinks of the contact law; load increments as a fallback). The sustained case is solved holding
  the operating support state (vertical supports held, horizontal ones settle), and contradictions
  are reported as `Held state: ...` diagnostics. The reported results come from a full `solve_3d`
  of the final support state, and the solve is converged only if that solution satisfies the
  contact conditions (no penetration of an open gap, no tension in a closed one, stick within
  μN, slip at μN against the slip).
- **B31J flexibility factors**: bends and branch connections get per-element sections with
  `Iy/k`, `Iz/k`.
- **Held vertical restraint** of skewed guides and line stops in the linear path (stiff `kz`).

To move to a newer engine, bump `rev` and re-run the test suite.

---

## Crate Map

| Crate / Directory | Role |
|---|---|
| `crates/piping-ir` | Canonical versioned JSON IR (`PipingNetwork`, `PipingNode`, `PipingEdge`, `Fluid`, `SupportKind`, `ObstacleBox`), ASME B36.10M/B36.19M pipe dimensions (`lookup_pipe`), ASME B31.3 material tables (`A106GrB`, `A53GrB`, `A312Tp304`, `A312Tp316`), and topology validation. |
| `crates/piping-hydraulics` | Directed pipe-network hydraulic solver (head/flow equilibrium, friction & minor losses, parabolic pump curves, NPSHa vs. NPSHr margin checks) emitting a checkable `HydraulicCertificate`, validated against EPANET 2.2 (`tests/epanet_reference.rs`). Steady two-phase gas–liquid pressure drop along a path (`multiphase.rs`, command `analyzeMultiphase`: Beggs & Brill with Payne corrections, or homogeneous), checked against Brill & Mukherjee Example 4.7. Water hammer by the method of characteristics (`surge.rs`, command `analyzeSurge`): thick-wall Korteweg wave speed, valve closure and pump trip (zero inertia, or a run-down on the rotating inertia with first-quadrant homologous laws, checked against the rigid-column ODE), pressure envelopes, Joukowsky reference and critical time, column separation with the discrete vapour cavity model (DVCM), surge protection at junctions (open or throttled surge tanks, polytropic air vessels, free air inlet valves, and air valves with finite inflow/outflow orifices after Wylie & Streeter §3.6, which show how a small outflow orifice cushions the air-pocket slam), and the ASME B31.3 §302.2.4 check against 1.33 × the eq. (3a) rating. It also reports each straight leg's peak unbalanced force A·(Δp_end − Δp_start); with `stress: { dynamicLoadFactor }` those forces run as a B31.3 occasional load case (SUS + OCC ≤ 1.33·Sh). With `computeDlf` each leg gets its own factor: the peak response of a damped one-degree-of-freedom oscillator to that leg's force history at each of the piping's natural frequencies (exact piecewise-linear recurrence, checked against the step, ramp and rectangular pulse closed forms). Validated against the Joukowsky jump (exact), rigid-column theory (2 % on the rise; 0.1 % on surge tank upsurges with friction and orifice loss; 0.04 % on an air vessel's peak gas pressure), time-step convergence and a DVCM valve-closure benchmark. |
| `crates/piping-thermal` | Steady-state 1D heat transfer along each edge (insulation, outer-surface touch temperature), feeding per-edge mean temperatures into the stress check. |
| `crates/piping-stress` | Translates `PipingNetwork` into `dedaliano-engine` 3D frame models (sustained + operating cases), support contact and friction, B31J flexibility and SIFs, ASME B31.3 `SL`, `SE`, `SA`, minimum pressure wall thickness, pipeline code checks on the same FEA (`pipeline_codes.rs`, command `checkPipelineCode`: ASME B31.4-2002 liquids and ASME B31.8-2003 gas with location class F and temperature derating T, restrained or unrestrained, with occasional cases (B31.4 §402.3.3(a), B31.8 §833.4(c) k = 1.0); editions chosen because their text is public, verify against the edition in force), API 610 pump nozzle checks, spring hanger design, occasional / modal / response-spectrum cases, vessel nozzle shell models, the sign-off audit (`audit_stress_result`), and certified bounds: displacement error and an upper bound on the stress ratio (solver error plus the rounding of the force recovery), for linear solves and for contact solves whose final support state is confirmed within the error bound and that have no sliding supports (the frozen sliding loads are not covered by the force bounds). |
| `crates/piping-optimize` | Coupled evaluator (`evaluate_coupled`) with a structured verdict (`issues`: `fail` / `warn` / `info`; `feasible` = no `fail`), 3D AABB + insulated pipe-to-pipe capsule clearance (`check_clearance`), support spans measured between supports (through free intermediate nodes) and their placement, support layout optimization by local search on the exact coupled evaluation (`optimize_supports`: repair, then prune supports that cost money, from the given layout and from the span-minimal rest layout so supports can move; a local optimum, not a MILP), support placement against API 610 pump nozzle loads (`relieve_pump_nozzle_loads`, also run by the manifold router), discrete DN optimization (`optimize_diameters`), U-loop thermal sizing, 3D routing and multi-source manifold routing. |
| `crates/piping-interop` | PCF import/export, isometric SVG and bill of materials. |
| `crates/piping-api` | Binary `piping-cli`, the typed JSON command API (38 commands) and an MCP JSON-RPC 2.0 server for AI agents (deterministic JSON bundles `{ network, evaluation }`). |
| `crates/piping-wasm` | The same API compiled to `wasm32-unknown-unknown` for the browser workbench. |
| `crates/piping-vv` | Records of the benchmark comparisons (JSON lines, written by the tests when `PIPING_VV_OUT` is set) and the `vv-manual` generator of `docs/VV_MANUAL.md`. |
| `verify/` | Formal Lean 4 (`v4.34.1` + `mathlib4`) library `PipingVerify` certifying graph conservation laws, hydraulic certificates, and linear error bounds. |
| `web/` | Zero-bloat Vite 6 + TypeScript interactive isometric SVG 3D viewer for `{ network, evaluation }` JSON bundles. |

---

## Lean 4 Formal Verification Map (`verify/`)

Toolchain: `leanprover/lean4:v4.34.1` with `mathlib4` (`v4.34.1`), `autoImplicit = false`. The sources contain no `sorry`, but they have **not been built with `lake` yet**, so nothing here is machine-checked until that runs.

| Module | Definitions & Proved Theorems | Engineering Guarantee |
|---|---|---|
| `verify/PipingVerify/Incidence.lean` | `PipeGraph n m`, signed incidence matrix `incidence : PipeGraph n m → Matrix (Fin n) (Fin m) ℚ`, `incidence_col_sum_zero`, `nodal_mass_conservation_implies_global_balance`, `nodal_residual_bound` | Every pipe column sums to `0`; exact nodal continuity `A q = d` enforces global balance `∑ d = 0`; per-node residuals `≤ ε` bound global imbalance by `n · ε`. |
| `verify/PipingVerify/HydraulicsCert.lean` | `HydraulicCert`, `HydraulicCert.accepted`, `OrientedEdge`, `ClosedCycle`, `cycle_head_sum_zero`, `cert_sound_mass_and_energy`, `linear_error_bound_scalar`, `linear_error_bound` | An accepted `HydraulicCert` guarantees nodal mass residual `≤ tolMass` at every junction, global imbalance `≤ n · tolMass`, and loop energy closure error `≤ |C| · tolEnergy` around every closed cycle `C`. Also proves the Roadmap §4 linear error-bound lemma: `‖r‖ ≤ ε` and `α · ‖e‖ ≤ ‖r‖` (`α > 0`) `⇒ ‖e‖ ≤ ε / α`, bridging directly to `dedaliano-engine`'s `Certify.certified_error_bound`. |

To typecheck the Lean 4 proofs when `lake` / `elan` is installed:

```bash
cd verify
lake build PipingVerify
```

---

## CLI & AI-Agent Usage

### Run a Built-In Example and Emit a JSON Bundle

```bash
# Run the coupled pump-to-vessel example and save a JSON bundle for the web viewer
cargo run -p piping-api --bin piping-cli -- --example pump-to-vessel > pump-to-vessel.json
# The calculation report, with the per-element ASME B31.3 clause table, as printable HTML
cargo run -p piping-api --bin piping-cli -- --example pump-to-vessel --report-html > report.html
```

The `generateReport` command returns the same report as Markdown and HTML, plus the rows of
the per-element code compliance table (`elementChecks`); given `occasional` load cases and a
`hydrotestPressurePa`, it adds those checks to the table.

`pump-to-vessel` passes ASME B31.3 but **fails API 610**: its 5 m suction header runs straight
between two pumps whose discharges are anchored, so at 150 °C its thermal growth loads both
pump nozzles about 200× over the allowables. It also leaves two runs longer than the ASME B31.1
suggested span between supports (RACK_MID → free corner → EXP_MID, 7.0 m, and EXP_MID → free
riser → SEP_INLET, 6.5 m, against 5.2 m for DN150 water). The evaluation reports it as
infeasible on purpose; fixing it means rerouting the suction with offsets or loops and adding
two rests. `loop-network` is feasible.

### AI-Agent Closed-Loop Design Workflow

Because `piping-ir` and `CoupledEvaluation` serialize deterministically to camelCase JSON, an AI engineering agent can iterate in a tight evaluate → optimize → verify loop:

1. **Generate or edit** a `PipingNetwork` JSON document (nodes, DN/schedules, supports, obstacles, operating conditions).
2. **Evaluate coupled physics** via `piping-cli` — receiving exact hydraulics (`head`, `pressure`, `velocity`, `npshMarginM`), ASME B31.3 stresses (`SL`, `SE`, `SA`, `maxRatio`), 3D obstacle clearance, support span violations, and both verification certificates (`Hydraulics Certified`, `Linear FEM Certified`).
3. **Repair violations automatically** using `piping-optimize` routines (`place_supports_for_spans`, `optimize_diameters`, `size_expansion_loop`) until `evaluation.feasible == true` and both certificates pass. `evaluation.issues` lists every finding with its severity (`fail` blocks feasibility: code-check failures, API 610 nozzle loads, clearance, spans; `warn` needs engineering review: contact held-state contradictions, undeclared tees, touch temperature).
4. **Inspect visually** by dropping the resulting `{ network, evaluation }` JSON bundle into the web viewer.

---

## Pure-Piping Web Viewer (`web/`)

The web frontend is an ultra-lightweight Vite 6 + TypeScript isometric viewer with an embedded `pump-to-vessel` dataset so it works immediately out-of-the-box:

```bash
cd web
npm install
npm run dev
```

Features:
- **Interactive 3D Isometric SVG Projection**: drag to orbit, Shift+drag to pan, scroll to zoom, live X/Y/Z triad gizmo.
- **Color Modes**: toggle between **ASME B31.3 stress ratio** (6 piping bands), **hydraulic velocity (m/s)**, and **total hydraulic head (m)**.
- **Engineering Symbols**: reservoirs/tanks, centrifugal pumps, valves, flow direction chevrons, supports (Anchor, Guide, Rest, LineStop, Spring, Flexible), and semi-transparent 3D obstacle boxes.
- **Inspector & Certificates**: live Verification Certificate badges (`Hydraulics Certified` + `Linear FEM Certified` with Lean 4 theorem references), ASME B31.3 stress table (`SL`, `SE`, `SA`, governing ratio), and Hydraulics / NPSH tables.
- **Instant Bundle Loading**: click **Load JSON Bundle** or drag-and-drop any `piping-cli` JSON output directly onto the browser window.

---

## License

This project is licensed under the **GNU Affero General Public License v3.0 only (`AGPL-3.0-only`)**, matching its structural FEM solver dependency `dedaliano-engine`. See [`LICENSE`](LICENSE) for details.
