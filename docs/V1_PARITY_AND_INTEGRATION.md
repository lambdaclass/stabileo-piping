# Auditoría de Paridad v1 → v2, Recuperación de Corrida e Integración Completa

**Fecha:** 2026-12-08  
**Repositorio:** `stabileo-piping-v2`  
**Rango de commits:** `c9ddbf2..0e0ac78` (+ este documento)

---

## 1. Diagnóstico forense de la corrida interrumpida (12:30–13:02 ART)

Al retomar el repositorio tras el corte de la sesión previa, se inspeccionaron tanto el árbol de trabajo (`git status` / `git diff`) como los transcripts de los 5 subagentes lanzados a las **12:30 ART** del 2026-12-08.

| # | Bloque asignado | Sesión previa | Pasos / Última actividad | Estado exacto al cortarse |
|---|---|---|---|---|
| 1 | Cadena B31.3 / B31J (`piping-stress` + `piping-optimize`) | `7a5ba445-c158-4a3f-ba33-dbd30d54b9e4` | 72 pasos (12:30 → 12:59) | Seguía leyendo `dedaliano-engine/src/solver/assembly.rs`. **No escribió ni modificó ningún archivo.** |
| 2 | Módulos restantes de v1 + Dinámica (`occasional.rs`, `joints.rs`, `dynamics.rs`, `diagnostics.rs`) | `efafa1d6-0ab1-4c84-8e1f-baeed2d9924b` | 58 pasos (12:30 → 13:02) | Completó **`crates/piping-stress/src/occasional.rs`** (+1539 / -246 líneas: sismo ASCE 7-16/7-22 por altura, perfil de viento ASCE 7-16 y slug líquido en codos). Se cortó **antes de crear `joints.rs`, `dynamics.rs` y `diagnostics.rs`**. |
| 3 | Solver térmico 1D (`crates/piping-thermal`) | `212264c1-5ac2-4329-9744-f7f7dbbc19b4` | 31 pasos (12:30 → 12:54) | **Único bloque terminado por completo**: creó `Cargo.toml` y `src/lib.rs` (1795 líneas). Faltaba incorporarlo al `Cargo.toml` del workspace y correr sus tests. |
| 4 | Entregables (`pcf_export.rs`, `isometric.rs`, `bom.rs`) | `5544c5f8-0a8b-4740-957b-fae65c7930ff` | 31 pasos (12:30 → 13:02) | Escribió completos los **3 archivos** (`pcf_export.rs`: 1212 líneas, `isometric.rs`: 2163 líneas, `bom.rs`: 1164 líneas), pero se cortó justo antes de exportarlos en `piping-interop/src/lib.rs`, compilar y testear. |
| 5 | Ruteador 3D multi-terminal con colector (`manifold.rs`) | `a3516ad3-5bde-452d-a9e3-da9eb5557b40` | 30 pasos (12:30 → 13:02) | Seguía leyendo `piping-ir/src/units.rs`. **No llegó a crear `manifold.rs`.** |

### Conclusión del diagnóstico
No se perdió el trabajo ya escrito en disco (~8.635 líneas en `piping-thermal`, `pcf_export.rs`, `isometric.rs`, `bom.rs` y `occasional.rs`), pero faltaba:
1. Integrar, depurar y validar los bloques 3, 4 y la mitad hecha del bloque 2.
2. Implementar los bloques faltantes (Bloque 1 completo, `joints.rs` / `dynamics.rs` / `diagnostics.rs` del Bloque 2, y `manifold.rs` del Bloque 5).
3. Exponer todas las capacidades nuevas en `piping-api` (CLI + servidor MCP JSON-RPC 2.0) y `piping-wasm`.

---

## 2. Trabajo realizado

### A. Recuperación, depuración e integración de bloques existentes

- **`piping-thermal` (commit `967349e`)**
  - Incorporado `crates/piping-thermal` a `[workspace.members]` y `[workspace.dependencies]` en `Cargo.toml`.
  - Corregido el caso de prueba `y_junction_mixing_conserves_enthalpy_and_certifies_global_energy_balance` en `crates/piping-thermal/src/lib.rs`: con un reservorio a 42 m frente a otro a 45 m y baja demanda, la pérdida de carga hidráulica dejaba el nodo de mezcla por encima de 42 m e invertía el flujo hacia el segundo reservorio; se ajustó a `44.8 m` y `0.04 m³/s` para garantizar aporte real de ambos reservorios al nodo en Y.
  - Verificación: **5/5 tests en verde** (solución analítica NTU exacta, mezcla en Y, cañería aislada vs desnuda con screening de contacto ≤ 60 °C, tramo estanco y lazo de recirculación).

- **`piping-interop` — PCF, Isométrico A3 SVG y BOM/MTO (commit `3502951`)**
  - Exportados `pub mod bom; pub mod isometric; pub mod pcf_export;` y re-exports en `crates/piping-interop/src/lib.rs`.
  - Corregidos **19 literales raw string `r#"..."#`** en `crates/piping-interop/src/isometric.rs` que contenían atributos SVG con colores hexadecimales (`fill="#ffffff"`, `stroke="#333333"`, etc.) interpretados como fin de literal; convertidos a `r##"..."##`.
  - Verificación: **26/26 tests en verde** (round-trip `export_pcf` → `import_pcf`, proyección isométrica 30°, motor de anticolisión `Taken`, rótulo y 6 bandas B31.3, y BOM/MTO en JSON/CSV/Markdown).

- **`piping-stress/src/occasional.rs` (incluido en commit `028a6b7`)**
  - Verificados los **7/7 tests** de cargas ocasionales: sismo por altura ASCE 7-16 y ASCE 7-22 Capítulo 13, perfil de viento ASCE 7-16 con diámetro aislado, fuerzas de impacto por slug líquido en codos (`DLF · ρ · A · v² · (û_in - û_out)`) con envolvente secuencial, empuje PSV y prueba hidrostática B31.3 §345.

---

### B. Implementación de los bloques faltantes (3 frentes en paralelo sin solapamiento)

1. **Módulos restantes de v1 + Dinámica 3D (`commit 028a6b7`)**
   - `crates/piping-stress/src/joints.rs`: descomposición vectorial de movimientos de fuelles (axial, lateral, angular excluyendo torsión), utilización respecto a límites del fabricante, empuje de presión EJMA (`F_p = P · A_eff`) y verificación de tensores (`TieRodForce`), portado desde `joint-moves.ts`.
   - `crates/piping-stress/src/dynamics.rs`: análisis modal 3D sobre `dedaliano_engine::solver::modal::solve_modal_3d` con masas de cañería + fluido + aislación + válvulas (verificadas unidades `kg/m³` y `t/m` de `mass_matrix.rs`), verificación de participación de masa modal ≥ 90%, espectro de diseño ASCE 7 Capítulo 11 y combinación modal **CQC (Der Kiureghian 1981)** y **SRSS**. Validado contra frecuencia fundamental analítica Euler–Bernoulli de ménsula (< 2% error) y corte basal `M_eff · Sa(T_1)`.
   - `crates/piping-stress/src/diagnostics.rs`: auditoría de completitud y firmabilidad (`PipingVerdict::{Pass, Fail, Incomplete}`), catálogo de 21 `PipingIssueKind`, lectura y filtrado de contradicciones de contacto (`blocking_contradictions`, `read_contradiction`, `frozen_supports`) y `audit_stress_result`, portado desde `issues.ts`.

2. **Integración completa de la cadena ASME B31.3 / B31J + Acople P/T (`commit 75c1643`)**
   - `crates/piping-stress/src/compiler.rs`:
     - Auto-detección de tees en nodos de 3 ramas y reductores en línea mediante `tees::{pipe_junctions, junction_sifs, tee_branch_fittings, fittings_of}`, aplicando SIFs diferenciados por extremo (`i_in`, `i_out`, `i_t`) y conectores rotacionales de largo cero (`apply_fittings` con `k_trans = 1e12`, `k_rot = E·I / (k·d)` sobre nodos gemelos en `SUS` y `OPE`).
     - Rigidización `100×` (`RIGID_STIFFNESS_FACTOR = 100.0`) de `EdgeKind::Valve` y `EdgeKind::Pump` (`apply_rigid_elements`) manteniendo las dimensiones nominales del caño para el chequeo B31.3.
     - Elongación axial de Bourdon (`ε = P·D_m / (4·t·E) · (1 − 2ν)`) inyectada en deformación térmica de `OPE`.
     - Soporte de presiones y temperaturas tramo por tramo (`edge_pressures_pa`, `edge_temperatures_c`) para rigidez por presión B31J, Bourdon, dilatación térmica, espesor de diseño, empuje axial y `Em / Ea`.
   - `crates/piping-stress/src/check.rs`:
     - Cold spring ASME B31.3 §319.5.1 (`cold_spring_fraction`): mantiene `SE` sin crédito y escala reacciones calientes por `(1 − 2/3·C)·(Em / Ea)`, reportando reacciones frías.
     - Envolvente con/sin fricción (`friction_envelope`): corre el caso con fricción y el caso sin fricción (`μ = 0`) y envuelve tensiones y reacciones por componente conservando signo gobernante.
     - Chequeo **API 610** automático (Tabla 5 + Anexo F) en cada arista `EdgeKind::Pump`, poblado en `StressResult.pump_checks`.
   - `crates/piping-stress/src/hanger_design.rs`:
     - Dimensionamiento automático en **2 corridas** de resortes MSS SP-58 (`design_spring_hangers`, portado desde `hanger-design.ts`): Corrida 1 peso restringido (`hot_load_kn`) + Corrida 2 expansión libre con carga constante ascendente (`travel_m = uz_ope - uz_sus`) + selección automática de catálogo Fig. 82/268/98 o recomendación de esfuerzo constante y retorno de `PipingNetwork` actualizado.
   - `crates/piping-optimize/src/coupled.rs` + `Cargo.toml`:
     - Integración de `piping-thermal` dentro de `evaluate_coupled`: las presiones medias por tramo desde `piping-hydraulics` y las temperaturas medias `T(x)` desde `piping-thermal` alimentan directamente a `piping-stress`.

3. **Ruteador 3D multi-terminal con colector (`commit d45ea9c`)**
   - `crates/piping-optimize/src/manifold.rs` + `lib.rs`:
     - `route_manifold_3d` y `select_dn_for_flow`: conecta automáticamente `N ≥ 2` fuentes o bombas con colector + tees ortogonales de 90° hacia el recipiente destino esquivando obstáculos 3D y cañerías existentes mediante la grilla Hanan + A* de `router.rs`.
     - Dimensiona cada ramal según su caudal y el colector por continuidad (`Q_header = Σ Q_i`, asegurando `DN_header ≥ max(DN_branch)` para validez B31J), inserta bombas y válvulas de aislamiento con pesos de catálogo, agrega soportes por vano máximo y verifica hidráulica + NPSH + clearance + B31.3 con `evaluate_coupled`.

---

### C. Exposición en API, MCP JSON-RPC 2.0 y WASM (`commit 0e0ac78`)

- **`crates/piping-api`** (`Cargo.toml`, `src/commands.rs`, `src/lib.rs`):
  - Ampliado el protocolo tipado de **19 → 32 herramientas** (CLI + MCP `tools/list` y `tools/call`) con `CodeProvenance` normativo explícito.
  - 13 comandos nuevos:
    1. `solveThermal`
    2. `exportPcf`
    3. `renderIsometricSvg` (con coloreo automático por ratio B31.3 opcional)
    4. `generateBom` (JSON + CSV + Markdown)
    5. `routeManifold3d`
    6. `designSpringHangers`
    7. `solveSeismicAsce7`
    8. `solveWindAsce7`
    9. `solveSlugOccasional`
    10. `solveModal`
    11. `solveResponseSpectrum`
    12. `auditStress`
    13. `evaluateExpansionJoints`
- **`crates/piping-wasm`** (`Cargo.toml`, `src/lib.rs`):
  - Expone los 32 comandos vía `execute_command_json` / `describe_tools_json` y suma 7 wrappers directos `#[wasm_bindgen]`: `solve_thermal_json`, `export_pcf_json`, `render_isometric_svg_json`, `generate_bom_json`, `route_manifold_json`, `solve_modal_json` y `design_spring_hangers_json`.

---

## 3. Verificación final

| Crate | Suite | Resultado |
|---|---|---|
| `piping-ir` | unit | 10 passed, 0 failed |
| `piping-hydraulics` | unit + `epanet_benchmarks` | 10 passed, 0 failed (6 + 4) |
| `piping-thermal` | unit | 5 passed, 0 failed |
| `piping-interop` | unit (PCF, CII, PCF export, ISO SVG, BOM) | 26 passed, 0 failed |
| `piping-stress` | unit + `appendix_s` + `nozzles` shell 3D | 75 passed, 0 failed (59 + 6 + 10) |
| `piping-optimize` | unit (clearance, spans, sizing, router, coupled, manifold) | 15 passed, 0 failed |
| `piping-api` | unit (CLI + MCP 32 tools) | 16 passed, 0 failed |
| `piping-wasm` | unit (bindings + envelopes) | 8 passed, 0 failed |
| **Total workspace** | **8 crates** | **165 passed, 0 failed** |
| **Target WASM** | `cargo check -p piping-wasm --target wasm32-unknown-unknown` | **OK (0 errores, 0 warnings en el workspace)** |

---

## 4. Commits aplicados en `main`

1. `967349e` — `Add steady-state 1D cylindrical pipe thermal solver crate (piping-thermal)`
2. `3502951` — `Add PCF exporter, ISO A3 SVG isometric renderer, and BOM/MTO generator in piping-interop`
3. `028a6b7` — `Add ASCE 7 seismic/wind/slug loads, expansion joints, 3D modal/CQC spectrum, and sign-off diagnostics in piping-stress`
4. `75c1643` — `Integrate full ASME B31.3/B31J stress chain, 2-pass MSS SP-58 spring hangers, and coupled P/T feed`
5. `d45ea9c` — `Add 3D multi-terminal manifold router with obstacle avoidance and coupled verification`
6. `0e0ac78` — `Expose thermal, deliverables, dynamics, joints, hangers, audit, and manifold routing across API, MCP (32 tools), and WASM`
