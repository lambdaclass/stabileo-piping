# Auditoría del Roadmap, Paridad v1 → v2, Recuperación de Corrida e Integración Completa

**Fecha:** 2026-12-08  
**Repositorio:** `stabileo-piping-v2`  
**Documento fuente de visión/ideas:** `stabileo_piping_roadmap.md` (*Plataforma de ingeniería AI-native: Stabileo y piping industrial*) + investigación de ruteo automático (TU Delft / `LaurensOTU/Pipe_routing_tool_software`)  
**Rango de commits de esta entrega:** `967349e..0e0ac78` (+ este documento)

> Este archivo sirve tanto de registro de auditoría como de **guía de handoff** para que otro agente o vos desde otra PC puedan retomar exactamente desde el estado actual sin perder contexto.

---

## 1. Análisis del documento de ideas (`stabileo_piping_roadmap.md`) y la investigación de ruteo

### 1.1 Ideas clave adoptadas en la arquitectura de `stabileo-piping-v2`

1. **Arquitectura AI-native con núcleos deterministas separados** (Secciones 1–2 del roadmap):
   - La IA traduce requisitos de ingeniería a un IR tipado (`piping-ir`), sin sustituir a los solvers.
   - Separación estricta en 8 crates Rust compilables a native y `wasm32-unknown-unknown`: `dedaliano-engine` (Stabileo upstream, fijado por revisión) → `piping-ir` → `piping-hydraulics` / `piping-thermal` / `piping-stress` → `piping-optimize` → `piping-interop` → `piping-api` (CLI + MCP JSON-RPC 2.0) / `piping-wasm` → `web/`.
2. **Separación de niveles para ruteo + normas (idea de la tesis de TU Delft / `LaurensOTU/Pipe_routing_tool_software`)**:
   - **No meter ASME B31.3 dentro de A\***: las reglas espaciales/de seguridad (obstáculos AABB, holgura mínima, elevación de racks, separación caño-caño, penalidad por codos) son locales $O(1)$ y las resuelve A\* sobre una **grilla continua de Hanan 3D** (`router.rs` / `manifold.rs`) sin discretización tosca en vóxeles.
   - Las normas mecánicas/hidráulicas (ASME B31.3 $S_L/S_E/S_O$, API 610, B16.5, NPSH, luces B31.1, temperatura superficial) son globales y no aditivas: se evalúan en un **bucle externo acoplado** (`evaluate_coupled`, `optimize_diameters`, `size_expansion_loop`, `design_spring_hangers`).
3. **Caso insignia del roadmap (Sección 5)**:
   - *"Conectar dos bombas a un recipiente separador, minimizando el costo de construcción, manteniendo el caudal requerido, contemplando la expansión térmica, respetando las distancias libres y verificando los requisitos aplicables de ASME B31.3."*
   - Ahora cubierto de punta a punta por `route_manifold_3d` (`manifold.rs`) + `evaluate_coupled` + `optimize_diameters` + `size_expansion_loop`.
4. **Provenance normativo explícito y certificados verificables** (Secciones 3–4 del roadmap):
   - Cada herramienta normativa en `piping-api` adjunta `CodeProvenance` (norma, edición, cláusula, alcance y exclusiones explícitas).
   - Certificados independientes a posteriori en hidráulica (`HydraulicCertificate`), térmica (`ThermalCertificate`), estructural lineal (`certify_linear_3d` por intervalos) y auditoría de firmabilidad (`audit_stress_result` → `Pass / Fail / Incomplete`).

---

### 1.2 Contraste paso a paso contra la Sección 9 del roadmap ("Primeros pasos prácticos")

| Paso del `.md` | Estado antes de esta tanda | Estado actual (`main`) | Realidad verificada en el repositorio |
|---|---|---|---|
| **1. Auditar Stabileo y reutilizar sin asumir API** | ✅ Hecho (sin `.md` formal) | ✅ **Hecho** | Reutilización directa de `dedaliano-engine` (`sparse_cholesky`, `solve_3d`, `solve_contact_3d`, `certify_linear_3d`, `solve_modal_3d`, `LoadSession3D` de cáscaras, `ConnectorElement`). *(Aún conviene agregar una nota formal de licencias AGPL/dependencias en `docs/` antes de una estrategia comercial).* |
| **2. Modelo de red en unidades SI** | ✅ Hecho | ✅ **Hecho** | `crates/piping-ir/src/{model.rs, units.rs, validate.rs, catalog.rs}`: SI estrictas, 22 DN B36.10M/19M, 17 materiales B31.3-2022, bridas B16.5, válvulas B16.10. *(Detalle: `f64` con sufijo `_m`/`_pa`, no newtypes dimensionales en tiempo de compilación).* |
| **3. Red hidráulica incompresible Darcy–Weisbach** | ✅ Hecho | ✅ **Hecho** | `crates/piping-hydraulics`: Todini–Pilati GGA, Colebrook–White $C^1$, curvas de bombas, NPSH y `HydraulicCertificate`. |
| **4. Validar con soluciones conocidas y EPANET** | 🟡 Parcial | 🟡 **Parcial** | 4 benchmarks analíticos/literatura en `epanet_benchmarks.rs` + 6 en `appendix_s.rs` (ASME B31.3 App. S1) + analíticos Euler–Bernoulli (modal), NTU (térmica) y API 610 Anexo F Ej. 1A. Comparación contra el binario real de **EPANET 2.2.0** (compilado desde fuente, commit 4d8d82dd) en `crates/piping-hydraulics/tests/epanet_reference.rs`: dos redes (`two_loop_gravity`, `pump_to_tank`), cargas dentro de 7,3 mm y caudales dentro de 0,13 %; la regeneración de referencias es un test `#[ignore]`. Benchmarks analíticos de tensión en `crates/piping-stress/tests/analytical_benchmarks.rs` (tubo empotrado calentado, voladizo con peso y carga, L de esquina viva y L con codo de radio largo por el método de flexibilidad, término de presión de SL y hoop de prueba hidráulica): errores ≤ 3e-13 en los casos de vigas rectas y 0,28 % en el codo contra el arco circular con k de B31J (el motor usa cuerdas). Golpe de ariete validado contra Joukowsky (exacto), columna rígida (2,2 %) y convergencia en Δt. **Pendiente:** casos externos de CAESAR II/AutoPIPE. |
| **5. Lean 4: matriz de incidencia y certificados** | ⏸️ Pausado | ⏸️ **Pausado** | Esqueleto y teoremas iniciales en `verify/PipingVerify/{Incidence.lean, HydraulicsCert.lean}` (pausado por decisión previa; aún sin compilar con `lake` ni checker ejecutable conectado al output JSON de Rust). |
| **6. Interfaz web sencilla + API de comandos tipados** | ✅ Hecho (19 tools) | ✅ **Ampliado (32 tools)** | 32 comandos tipados en `piping-api`, servidor MCP JSON-RPC 2.0 (`mcp.rs`), `piping-wasm` con 7 exports dedicados extra, y workbench `web/` con visor Three.js 3D (`viewer3d.ts`). *(Pendiente: agregar botones/paneles en `web/` para los 13 comandos nuevos y previsualización del isométrico SVG/BOM).* |
| **7. Separar núcleo matemático, modelo físico, UI y agente** | ✅ Hecho | ✅ **Hecho** | 8 crates independientes y testeables + `verify/` + `web/`. |

---

### 1.3 Contraste contra Secciones 2, 3 y 6 del roadmap (Módulos técnicos)

| Módulo del `.md` | Estado antes de esta tanda | Estado actual (`main`) | Implementación y pruebas |
|---|---|---|---|
| Geometría, catálogos, PCF / CAESAR II import | ✅ Hecho | ✅ **Hecho** | `piping-ir`, `piping-interop/src/{pcf.rs, cii.rs}` |
| Stress lineal + codos B31J + expansión térmica + contacto/fricción | ✅ Hecho | ✅ **Hecho** | `piping-stress/src/{compiler.rs, check.rs, b31j.rs}` |
| Tees/ramales B31J + conectores rotacionales (`apply_fittings`) | 🟠 Portado pero **desconectado** | ✅ **Integrado** | `tees.rs` enchufado a `compiler.rs` / `check.rs` con SIFs por extremo y conectores cero-largo |
| Rigidización 100× válvulas/bombas + Bourdon + cold spring §319.5.1 + envolvente fricción | 🟠 Portado parcial / **desconectado** | ✅ **Integrado** | `compiler.rs` + `check.rs` + `StressOptions` |
| Resortes MSS SP-58 en 2 corridas (`hanger-design.ts`) | 🟠 Solo catálogo aislado | ✅ **Integrado** | `crates/piping-stress/src/hanger_design.rs` (`design_spring_hangers`) |
| Bombas API 610 automático + boquillas cáscara 3D FEA | 🟠 Aislado | ✅ **API 610 automático** | `StressResult.pump_checks` automático en cada `EdgeKind::Pump`; `nozzles.rs` (10 tests shell 3D) disponible |
| Acople hidráulica + térmica → stress tramo a tramo | ❌ Desacoplado (P y T uniformes) | ✅ **Integrado** | `evaluate_coupled` pasa presiones medias hidráulicas y $T(x)$ térmico tramo por tramo a `solve_stress` |
| Solver térmico 1D estacionario $T(x)$ | ❌ No implementado | ✅ **Implementado** | `crates/piping-thermal` (NTU, Dittus–Boelter, Churchill–Bernstein, mezcla entálpica, tacto ≤ 60 °C, certificado) |
| Cargas ocasionales ASCE 7 (sismo altura, viento) + slug en codos | 🟠 Solo uniforme / PSV / hydro | ✅ **Implementado** | `crates/piping-stress/src/occasional.rs` (ASCE 7-16/7-22, viento $K_z$, slug $\rho A v^2(\hat u_{\text{in}} - \hat u_{\text{out}})$) |
| Juntas de expansión / fuelles EJMA y tensores | ❌ No implementado | ✅ **Implementado** | `crates/piping-stress/src/joints.rs` (`joint-moves.ts` + empuje $P \cdot A_{\text{eff}}$) |
| Vibraciones: Modal 3D + Espectro sísmico CQC / SRSS | ❌ No expuesto | ✅ **Implementado** | `crates/piping-stress/src/dynamics.rs` sobre `dedaliano-engine::solver::modal::solve_modal_3d` |
| Auditoría de firma / completitud (`Pass / Fail / Incomplete`) | ❌ No implementado | ✅ **Implementado** | `crates/piping-stress/src/diagnostics.rs` (`issues.ts` + `audit_stress_result`) |
| Entregables: Export PCF + Isométrico A3 SVG + BOM/MTO | ❌ No implementado | ✅ **Implementado** | `crates/piping-interop/src/{pcf_export.rs, isometric.rs, bom.rs}` |
| Ruteo 3D multi-terminal con colector + tees (caso Sección 5) | ❌ Solo punto-a-punto A→B | ✅ **Implementado** | `crates/piping-optimize/src/manifold.rs` (`route_manifold_3d`) |
| Optimización de tipos/posiciones de soportes | ❌ No implementado | 🟡 **Parcial (búsqueda local, no MILP)** | `crates/piping-optimize/src/support_opt.rs` (`optimizeSupports`): reparación (agrega o mejora un soporte por vez mientras haya fallas) y poda por mejor mejora (saca o degrada el soporte que más ahorra sin agregar fallas, avisos ni exceso), cada candidato juzgado con `evaluate_coupled`. Segundo arranque desde la disposición mínima por vanos (se liberan los rests editables y se ponen los menos rests que cumplen B31.1, óptimo en cantidad por corrida) con la misma reparación y poda; se queda el mejor. Así los soportes pueden moverse: en la línea de prueba encuentra el óptimo de 2 rests ($1170 → $690; la poda sola paraba en 3, $810). Sigue siendo óptimo local para tensiones y toberas: no formula un MILP. `spans.rs` ahora mide la luz entre soportes a través de nodos libres (antes era por arista y no veía corridas largas de aristas cortas) |
| Certificación por intervalos con contacto no lineal | ❌ Solo vía lineal | 🟡 **Parcial (estado final)** | `support_contact.rs` certifica el sistema lineal del estado final de apoyos (`certify_linear_3d`) y confirma con esa cota, con margen, cada estado no retenido (cerrado/abierto, fricción adherida); la fricción deslizante reporta un residuo contra μN. Con eso, `force_bounds_3d` más el redondeo de la recuperación de fuerzas (γ·(‖fila de k‖·‖uₑ‖ + |f|), γ = 64ε) da una cota superior certificada del ratio de tensión, **salvo con apoyos deslizantes**: sus cargas μN congeladas no las cubren las cotas de fuerza, así que ahí no se emite cota (revisión independiente del 09/12; antes se emitía). No prueba unicidad; los gaps retenidos OPE→SUS no se chequean. En `pump-to-vessel` no se confirma (gaps a menos de la cota de error de cambiar de estado) |
| Golpe de ariete (EDP hiperbólicas) | ❌ Horizonte 12–24 m | 🟡 **Implementado (con DVCM y acople a tensiones)** | `crates/piping-hydraulics/src/surge.rs` (`analyzeSurge`): método de las características en toda la red, celeridad de Korteweg de pared gruesa, fricción cuasi-estacionaria linealizada, cierre de válvula $\tau(t) = (1 - t/T_c)^m$ y disparo de bomba con retención, sin inercia o con desaceleración por inercia rotante (leyes homólogas del primer cuadrante; contra la columna rígida, cierre de la retención a 0,2 %), demandas como orificio, chequeo B31.3 §302.2.4 contra 1,33 × la Ec. (3a). Separación de columna con el modelo de cavidad discreta (DVCM, ψ = 0,5; volumen de cavidades, colapsos). Fuerzas desbalanceadas por tramo recto, A·(Δp_fin − Δp_inicio), aplicadas con un DLF como caso ocasional B31.3 (`stress` en `analyzeSurge`; todos los picos a la vez, conservador). El DLF es fijo (2 por defecto) o, con `computeDlf`, se calcula por tramo como la respuesta pico de un oscilador de un grado de libertad amortiguado (3 %) a la historia de fuerza del tramo, con la recurrencia lineal por tramos exacta de Chopra §5.2, en cada frecuencia natural de la tubería (envolvente, piso 1). Está validado contra escalón (2), rampa (1 + |sin x|/x), pulso rectangular (2·sin(π t_d/T)) y escalón amortiguado. Protecciones: tanque de alivio abierto o con orificio (`surgeTanks`, validado contra columna rígida al 0,1 %), cámara de aire politrópica (`airVessels`, 0,04 % en la presión pico del gas) y válvula de aire de entrada libre (`airValves`, sobre DVCM) o con orificios de entrada y salida finitos (`sizedAirValves`: bolsón isotérmico, flujo másico subsónico/sónico de Wylie & Streeter §3.6; contra la columna rígida, 1,7 % en el volumen máximo de aire; con salida de 3 mm el pico por cierre del bolsón baja de 214 m a 29 m en el caso de prueba). Falta: DGCM, fricción no estacionaria, curvas de Suter en cuatro cuadrantes, dinámica del flotante de la válvula de aire, inercia del montante y respuesta estructural acoplada en el tiempo (el DLF calculado es una cota por tramo, sin participación modal) |
| Flujo multifásico | ❌ Horizonte 12–24 m | 🟡 **Parcial (gradiente estacionario)** | `crates/piping-hydraulics/src/multiphase.rs` (`analyzeMultiphase`): Beggs & Brill (1973) con correcciones de Payne et al. (1979) según Brill & Mukherjee (SPE Monograph 17, cap. 4), y modelo homogéneo; patrón de flujo, holdup con corrección por inclinación, fricción bifásica, gradientes de elevación, fricción y aceleración, marcha a lo largo de un camino de aristas de la red. Validado contra el Ejemplo 4.7 de Brill & Mukherjee (0,2027 vs 0,203 psi/ft; holdup 0,530; f 0,0228). Falta: acople a la red (GGA bifásico), accesorios, transitorios y slugging, transferencia de calor y cambio de fase |
| Normas adicionales ASME B31.4 y B31.8 | ❌ Horizonte 12–24 m | 🟡 **Parcial** | `crates/piping-stress/src/pipeline_codes.rs` (`checkPipelineCode`, opción `pipelineCode` de `solveStress`). Ediciones B31.4-2002 y B31.8-2003, porque su texto es público (49 CFR 195/192): espesor y presión de diseño (§404.1.2; §841.11 con F de clase de trazado y T de temperatura), hoop; tubería restringida (B31.4 §419.6.4(b), equivalente ≤ 0,90·SMYS; B31.8 §833.3–833.4, \|SL\| ≤ 0,9·S·T y \|SH − SL\| ≤ k·S·T) y no restringida (B31.4 SE ≤ 0,72·SMYS y longitudinal aditiva ≤ 0,75·SA; B31.8 §833.6 ≤ 0,75·S·T y §833.8). Cargas ocasionales (`occasional` en `checkPipelineCode`, cada caso en todas las condiciones): B31.4 §402.3.3(a) ≤ 0,80·SMYS; B31.8 §833.3(b) y §833.4(c) con k = 1,0; en B31.8 no restringida §833.6 no da margen ocasional y se aplica 0,75·S·T (lectura conservadora). Tests contra fórmulas cerradas (wL²/12 a 1e-6; 0,5 g lateral = 0,5·wL²/12). Falta: ediciones vigentes, cruces (API RP 1102, Tabla 841.114B), pandeo, interacción con el suelo y offshore. Además cubierto: ASME B31.3-2022, B31J-2017, B16.5-2020, API 610, MSS SP-58, ASCE 7-16/7-22, EJMA, ISO 13732-1 |

---

## 2. Diagnóstico forense de la corrida interrumpida (2026-12-08, 12:30–13:02 ART)

Al retomar el repositorio tras el corte de la sesión previa (`4f1dc52e-a392-4b09-a064-1546475a6d38`), se inspeccionaron el árbol de trabajo y los transcripts de los 5 subagentes lanzados a las **12:30 ART**:

| # | Bloque asignado | Subagente previo | Pasos / Última actividad | Estado exacto al cortarse |
|---|---|---|---|---|
| 1 | Cadena B31.3 / B31J (`piping-stress` + `piping-optimize`) | `7a5ba445-c158-4a3f-ba33-dbd30d54b9e4` | 72 pasos (12:30 → 12:59) | Seguía leyendo `dedaliano-engine/src/solver/assembly.rs`. **No escribió ni modificó ningún archivo.** |
| 2 | Módulos v1 restantes + Dinámica (`occasional.rs`, `joints.rs`, `dynamics.rs`, `diagnostics.rs`) | `efafa1d6-0ab1-4c84-8e1f-baeed2d9924b` | 58 pasos (12:30 → 13:02) | Completó **`occasional.rs`** (+1539 / -246 líneas). Se cortó **antes de crear `joints.rs`, `dynamics.rs` y `diagnostics.rs`**. |
| 3 | Solver térmico 1D (`crates/piping-thermal`) | `212264c1-5ac2-4329-9744-f7f7dbbc19b4` | 31 pasos (12:30 → 12:54) | **Único bloque terminado por completo**: creó `Cargo.toml` y `src/lib.rs` (1795 líneas). Faltaba incorporarlo al workspace y testearlo. |
| 4 | Entregables (`pcf_export.rs`, `isometric.rs`, `bom.rs`) | `5544c5f8-0a8b-4740-957b-fae65c7930ff` | 31 pasos (12:30 → 13:02) | Escribió completos los **3 archivos** (4539 líneas totales), pero se cortó justo antes de exportarlos en `lib.rs` y testear. |
| 5 | Ruteador 3D multi-terminal con colector (`manifold.rs`) | `a3516ad3-5bde-452d-a9e3-da9eb5557b40` | 30 pasos (12:30 → 13:02) | Seguía leyendo `piping-ir/src/units.rs`. **No llegó a crear `manifold.rs`.** |

---

## 3. Trabajo ejecutado en esta sesión

### A. Recuperación y corrección de lo ya escrito en disco
- **`piping-thermal` (`967349e`)**: sumado al workspace `Cargo.toml`; ajustada la altura del reservorio 2 (`42.0 m → 44.8 m`, demanda `0.04 m³/s`) en el test `y_junction_mixing_conserves_enthalpy_and_certifies_global_energy_balance` para que ambos reservorios aporten caudal al nodo en Y sin reflujo; **5/5 tests OK**.
- **`piping-interop` (`3502951`)**: exportados `bom`, `isometric` y `pcf_export` en `lib.rs`; corregidos **19 literales `r#"..."#`** con colores hexadecimales `"#..."` en `isometric.rs` a `r##"..."##`; **26/26 tests OK**.
- **`occasional.rs` (`028a6b7`)**: validados los **7/7 tests** de ASCE 7-16/7-22 sismo por altura, viento ASCE 7-16, slug líquido en codos, empuje PSV e hydrotest.

### B. Implementación nueva (3 subagentes en paralelo sin solapamiento de archivos)
- **`joints.rs`, `dynamics.rs`, `diagnostics.rs` (`028a6b7`)**: movimientos/empuje EJMA y tensores, modal 3D + espectro ASCE 7 CQC/SRSS sobre `dedaliano-engine` (verificadas unidades de masa `kg/m³` y `t/m`), y auditoría `Pass / Fail / Incomplete`.
- **Integración B31.3 / B31J + `hanger_design.rs` + acople P/T (`75c1643`)**: auto-detección de tees/reductores con conectores rotacionales cero-largo, rigidización 100× de válvulas/bombas, Bourdon axial, cold spring §319.5.1, envolvente con/sin fricción, API 610 automático en bombas, dimensionamiento de resortes MSS SP-58 en 2 corridas y acople hidráulico + térmico `T(x)` en `evaluate_coupled`.
- **`manifold.rs` (`d45ea9c`)**: ruteador 3D multi-terminal de colectores para $N \ge 2$ bombas/fuentes hacia recipiente evitando obstáculos y cañerías existentes, dimensionamiento por continuidad, tees ortogonales y verificación acoplada.

### C. Exposición API, MCP y WASM (`0e0ac78`)
- **`piping-api`**: ampliado de **19 → 32 comandos/herramientas MCP JSON-RPC 2.0** con provenance normativo (`solveThermal`, `exportPcf`, `renderIsometricSvg`, `generateBom`, `routeManifold3d`, `designSpringHangers`, `solveSeismicAsce7`, `solveWindAsce7`, `solveSlugOccasional`, `solveModal`, `solveResponseSpectrum`, `auditStress`, `evaluateExpansionJoints`).
- **`piping-wasm`**: añadidos 7 exports `#[wasm_bindgen]` directos (`solve_thermal_json`, `export_pcf_json`, `render_isometric_svg_json`, `generate_bom_json`, `route_manifold_json`, `solve_modal_json`, `design_spring_hangers_json`), manteniendo `execute_command_json` y `describe_tools_json` para las 32 herramientas.

---

## 4. Verificación final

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
| **Total workspace** | **8 crates** | **165 passed, 0 failed** (167 tras migrar a Stabileo upstream) |
| **Target WASM** | `cargo check -p piping-wasm --target wasm32-unknown-unknown` | **OK (0 errores, 0 warnings en el workspace)** |

---

## 5. Handoff: cómo seguir desde otra PC u otro agente

### Motor estructural
`Cargo.toml` fija el motor de Stabileo upstream por revisión (ya no depende de un checkout de v1):
```toml
dedaliano-engine = { git = "https://github.com/lambdaclass/stabileo", rev = "a0907d2684642a7da5ea5bd40df24c2465477d1c", default-features = false }
```
Lo que el fork del motor en v1 agregaba para piping (contacto de apoyos con fricción y estado
retenido OPE→SUS, factores de flexibilidad B31J por elemento, restricción vertical de guías
esviadas) ahora está en `crates/piping-stress` (`support_contact.rs`, `compiler.rs`), escrito
sobre la API pública del motor. Para actualizar el motor: subir `rev` y correr la suite.

### Comandos rápidos de verificación
```bash
# Suite rápida (~2s, omite los 10 tests lentos de shell 3D FEA en debug)
cargo test --workspace -- --skip nozzles::tests

# Suite completa incluyendo shell 3D FEA (más rápido en --release)
cargo test --workspace --release

# Verificación WASM
cargo check -p piping-wasm --target wasm32-unknown-unknown
```

### Próximos frentes de mayor impacto pendientes del roadmap
1. **Conectar las nuevas capacidades a `web/`**: reconstruir el paquete `wasm-pack` y exponer en la UI Three.js los nuevos flujos (ruteador de colector multi-bomba, visor/descarga de isométrico A3 SVG, tabla/CSV de BOM, exportación PCF, perfil térmico $T(x)$, modos propios 3D, auditoría `Pass/Fail/Incomplete` y resortes en 2 corridas).
2. **Validación externa automatizada**: correr casos `Net1`/`Net3` contra el binario real de **EPANET** y benchmarks publicados de **CAESAR II / AutoPIPE** (incluyendo tees B31J, Bourdon, cold spring y resortes).
3. **Verificación formal Lean 4 (`verify/`)**: retomar `HydraulicsCert.lean` e `Incidence.lean`, compilar con `lake` y conectar un verificador ejecutable sobre certificados JSON emitidos por `piping-hydraulics` y `piping-stress`.
4. **Optimización avanzada de soportes y heurísticas de instalabilidad**: incorporar penalización difusa de instalabilidad/zonas prohibidas (estilo TU Delft) en `router.rs`/`manifold.rs` y optimización combinatoria de tipos/posiciones de soportes (guías, topes, resortes) contra B31.3 + API 610 + bridas B16.5.
5. **Horizonte extendido**: historia temporal estructural acoplada (modal) para el golpe de ariete, red multifásica (hoy solo gradiente por camino), ediciones vigentes de B31.4 / B31.8, y auditoría formal de licencias.

---

## 6. Historial de commits en `main`

1. `967349e` — `Add steady-state 1D cylindrical pipe thermal solver crate (piping-thermal)`
2. `3502951` — `Add PCF exporter, ISO A3 SVG isometric renderer, and BOM/MTO generator in piping-interop`
3. `028a6b7` — `Add ASCE 7 seismic/wind/slug loads, expansion joints, 3D modal/CQC spectrum, and sign-off diagnostics in piping-stress`
4. `75c1643` — `Integrate full ASME B31.3/B31J stress chain, 2-pass MSS SP-58 spring hangers, and coupled P/T feed`
5. `d45ea9c` — `Add 3D multi-terminal manifold router with obstacle avoidance and coupled verification`
6. `0e0ac78` — `Expose thermal, deliverables, dynamics, joints, hangers, audit, and manifold routing across API, MCP (32 tools), and WASM`
7. `8d447cc` — versión inicial de este documento (actualizado en el commit siguiente con el análisis completo del roadmap y handoff).
