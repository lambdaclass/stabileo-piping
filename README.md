# Stabileo Piping v2

A clean-slate, **pure-piping** coupled engineering platform combining:

1. **Steady-state pipe-network hydraulics** (Kirchhoff mass continuity + Darcy–Weisbach / Colebrook–White energy balance + pump curves & NPSH cavitation margins),
2. **ASME B31.3 structural pipe stress analysis** powered directly by Stabileo's verified 3D FEM kernel **`dedaliano-engine`** (imported via path/submodule dependency, zero duplicated FEM code),
3. **Coupled optimization & routing checks** (3D obstacle & pipe-to-pipe capsule clearance, ASME B31.1 support-span placement, automatic DN upsizing, and thermal expansion-loop sizing),
4. **Formal Lean 4 verification (`verify/`)** proving soundness of hydraulic certificates, incidence conservation laws, and coercivity error bounds (zero `sorry`s), and
5. **A lightweight, pure-piping isometric web viewer (`web/`)** built with Vite 6 + TypeScript — zero building-editor baggage.

---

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

### Reusing `dedaliano-engine` Without Forking

`Cargo.toml` pulls Stabileo's structural FEM and interval-certification engine directly as a workspace dependency:

```toml
dedaliano-engine = { path = "../stabileo-piping/engine", default-features = false }
```

This keeps the structural stiffness assembly, elbow flexibility factors, sparse/dense solvers, and a posteriori interval error bounds (`certify_linear_3d`) single-sourced from `dedaliano-engine` (which can be pointed to a git submodule or registry release when packaging standalone).

---

## Crate Map

| Crate / Directory | Role |
|---|---|
| `crates/piping-ir` | Canonical versioned JSON IR (`PipingNetwork`, `PipingNode`, `PipingEdge`, `Fluid`, `SupportKind`, `ObstacleBox`), ASME B36.10M/B36.19M pipe dimensions (`lookup_pipe`), ASME B31.3 material tables (`A106GrB`, `A53GrB`, `A312Tp304`, `A312Tp316`), and topology validation. |
| `crates/piping-hydraulics` | Directed pipe-network hydraulic solver (head/flow equilibrium, friction & minor losses, parabolic pump curves, NPSHa vs. NPSHr margin checks) emitting a checkable `HydraulicCertificate`. |
| `crates/piping-stress` | Translates `PipingNetwork` into `dedaliano-engine` 3D frame models (sustained + thermal expansion cases), computes ASME B31.3 `SL`, `SE`, `SA`, minimum pressure wall thickness, and attaches linear FEM certification bounds. |
| `crates/piping-optimize` | Coupled evaluator (`evaluate_coupled`), 3D AABB + insulated pipe-to-pipe capsule clearance (`check_clearance`), horizontal support-span placement (`place_supports_for_spans`), discrete DN optimization (`optimize_diameters`), and U-loop thermal sizing (`size_expansion_loop`). |
| `crates/piping-api` | Binary `piping-cli` and structured JSON API designed for both engineers and autonomous AI agents (deterministic JSON bundles `{ network, evaluation }`). |
| `verify/` | Formal Lean 4 (`v4.34.1` + `mathlib4`) library `PipingVerify` certifying graph conservation laws, hydraulic certificates, and linear error bounds. |
| `web/` | Zero-bloat Vite 6 + TypeScript interactive isometric SVG 3D viewer for `{ network, evaluation }` JSON bundles. |

---

## Lean 4 Formal Verification Map (`verify/`)

Toolchain: `leanprover/lean4:v4.34.1` with `mathlib4` (`v4.34.1`), `autoImplicit = false`, **zero `sorry`s**.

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
```

### AI-Agent Closed-Loop Design Workflow

Because `piping-ir` and `CoupledEvaluation` serialize deterministically to camelCase JSON, an AI engineering agent can iterate in a tight evaluate → optimize → verify loop:

1. **Generate or edit** a `PipingNetwork` JSON document (nodes, DN/schedules, supports, obstacles, operating conditions).
2. **Evaluate coupled physics** via `piping-cli` — receiving exact hydraulics (`head`, `pressure`, `velocity`, `npshMarginM`), ASME B31.3 stresses (`SL`, `SE`, `SA`, `maxRatio`), 3D obstacle clearance, support span violations, and both verification certificates (`Hydraulics Certified`, `Linear FEM Certified`).
3. **Repair violations automatically** using `piping-optimize` routines (`place_supports_for_spans`, `optimize_diameters`, `size_expansion_loop`) until `evaluation.feasible == true` and both certificates pass.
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
