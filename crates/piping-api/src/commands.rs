use dedaliano_engine::types::{Displacement3D, ElementForces3D};
use piping_hydraulics::{solve_hydraulics, HydraulicOptions};
use piping_interop::{
    export_pcf, generate_bom, import_cii, import_pcf, render_bom_csv, render_bom_markdown,
    render_isometric_svg, IsometricSheetOptions,
};
use piping_ir::{validate_network, EdgeId, NodeId, OperatingCondition, PipingNetwork, Vec3};
use piping_optimize::{
    evaluate_coupled, optimize_diameters, place_supports_for_spans, route_manifold_3d,
    route_pipe_3d, size_expansion_loop, CoupledConstraints, ManifoldRequest, RouteRequest,
};
use piping_stress::api610::{check_api610, Api610NozzleInput};
use piping_stress::diagnostics::audit_stress_result;
use piping_stress::dynamics::{
    solve_modal_piping, solve_response_spectrum, ModalOptions, ResponseSpectrumSpec,
};
use piping_stress::flanges::{
    b165_pressure_rating_kpa, equivalent_pressure_kpa, total_equivalent_pressure_kpa, FlangeClass,
    FlangeMaterialGroup,
};
use piping_stress::joints::{evaluate_expansion_joints, ExpansionJointSpec};
use piping_stress::occasional::{
    recommended_hydrotest_pressure_pa, solve_asce7_seismic, solve_asce7_wind, solve_hydrotest,
    solve_occasional, solve_slug_occasional, Asce7SeismicSpec, Asce7WindSpec, OccasionalLoadCase,
    SlugSpec,
};
use piping_stress::springs::{
    choose_spring, constant_hanger, max_rate_for, size_spring, standard_spring_catalog,
    SpringSizing, MAX_VARIABILITY,
};
use piping_stress::tees::{branch_factors, BranchSpec, PipeDims, TeeLimit};
use piping_stress::{design_spring_hangers, solve_stress, StressOptions};
use piping_thermal::{solve_thermal, ThermalOptions};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::examples::{epanet_loop_example, pump_to_vessel_example};
use crate::report::render_markdown_report;

/// Normative provenance metadata attached to engineering code checks and tool schemas.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CodeProvenance {
    pub standard: String,
    pub edition: String,
    pub clause: String,
    pub scope: String,
    pub exclusions: Vec<String>,
}

/// Deterministic AI-agent typed command protocol.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "command", rename_all = "camelCase")]
pub enum Command {
    /// Return structured MCP-compatible JSON tool definitions for every command.
    DescribeTools,
    /// Load a built-in industrial piping example (`"pump-to-vessel"` or `"loop-network"`).
    LoadExample { name: String },
    /// Validate network topology, pipe catalog sizes, materials, fluid properties, and boundary conditions.
    Validate { network: PipingNetwork },
    /// Run steady-state hydraulic network analysis (heads, pressures, flows, velocities, pump NPSH).
    SolveHydraulics {
        network: PipingNetwork,
        #[serde(default)]
        options: HydraulicOptions,
    },
    /// Run 3D linear-elastic ASME B31.3 piping stress analysis (sustained SL, expansion SE/SA, support reactions).
    SolveStress {
        network: PipingNetwork,
        #[serde(default)]
        options: StressOptions,
    },
    /// Run coupled hydraulic + ASME B31.3 stress + obstacle clearance evaluation and certificate check.
    SolveCoupled {
        network: PipingNetwork,
        #[serde(default)]
        constraints: CoupledConstraints,
    },
    /// Optimize discrete standard pipe diameters under coupled hydraulic, B31.3 stress, and clearance constraints.
    OptimizeDiameters {
        network: PipingNetwork,
        #[serde(default)]
        constraints: CoupledConstraints,
    },
    /// Automatically subdivide unsupported pipe spans and place intermediate rest supports.
    PlaceSupports { network: PipingNetwork },
    /// Insert and size a 3D thermal expansion loop on `edge_id` offset in direction `side`.
    SizeExpansionLoop {
        network: PipingNetwork,
        #[serde(rename = "edgeId", alias = "edge_id")]
        edge_id: EdgeId,
        side: Vec3,
        #[serde(default)]
        constraints: CoupledConstraints,
    },
    /// Run coupled evaluation and generate a complete Markdown engineering calculation report.
    GenerateReport {
        network: PipingNetwork,
        #[serde(default)]
        constraints: CoupledConstraints,
    },
    /// Import an ISOGEN / Plant 3D / SmartPlant Piping Component File (PCF) into `PipingNetwork` IR.
    ImportPcf { content: String },
    /// Import a CAESAR II neutral file (`.cii`) into `PipingNetwork` IR.
    ImportCii { content: String },
    /// Run ASME B31.3 §302.3.6 occasional load-case stress analysis (seismic, wind, relief thrust).
    SolveOccasional {
        network: PipingNetwork,
        #[serde(default, rename = "conditionIndex", alias = "condition_index")]
        condition_index: Option<usize>,
        #[serde(rename = "loadCase", alias = "load_case")]
        load_case: OccasionalLoadCase,
        #[serde(default)]
        options: Option<StressOptions>,
    },
    /// Run ASME B31.3 §302.3.5 / §345 ambient water-filled hydrostatic test verification.
    SolveHydrotest {
        network: PipingNetwork,
        #[serde(default, rename = "testPressurePa", alias = "test_pressure_pa")]
        test_pressure_pa: Option<f64>,
        #[serde(default)]
        options: Option<StressOptions>,
    },
    /// Check ASME B16.5 flange leakage using the Kellogg equivalent pressure method.
    CheckFlangeLeakage {
        #[serde(rename = "flangeClass", alias = "flange_class")]
        flange_class: FlangeClass,
        #[serde(rename = "materialGroup", alias = "material_group")]
        material_group: FlangeMaterialGroup,
        #[serde(rename = "temperatureC", alias = "temperature_c")]
        temperature_c: f64,
        #[serde(rename = "designPressurePa", alias = "design_pressure_pa")]
        design_pressure_pa: f64,
        #[serde(rename = "gasketDiameterM", alias = "gasket_diameter_m")]
        gasket_diameter_m: f64,
        #[serde(rename = "axialForceKn", alias = "axial_force_kn")]
        axial_force_kn: f64,
        #[serde(rename = "bendingMomentKnm", alias = "bending_moment_knm")]
        bending_moment_knm: f64,
    },
    /// Screen centrifugal pump nozzle loads against API 610 Table 5 and Annex F.
    CheckApi610 {
        suction: Api610NozzleInput,
        #[serde(default)]
        discharge: Option<Api610NozzleInput>,
        #[serde(rename = "shaftAxis", alias = "shaft_axis")]
        shaft_axis: Vec3,
        #[serde(rename = "pumpCenter", alias = "pump_center")]
        pump_center: Vec3,
    },
    /// Compute ASME B31J-2017 Table 1-1 branch/tee flexibility and stress intensification factors.
    CheckBranchTee {
        spec: BranchSpec,
        run: PipeDims,
        branch: PipeDims,
        #[serde(default, rename = "flangesOnRun", alias = "flanges_on_run")]
        flanges_on_run: u8,
    },
    /// Size and select a variable spring hanger from the standard MSS SP-58 catalog.
    SizeSpringHanger {
        #[serde(rename = "hotLoadKn", alias = "hot_load_kn")]
        hot_load_kn: f64,
        #[serde(rename = "thermalTravelM", alias = "thermal_travel_m")]
        thermal_travel_m: f64,
        #[serde(default, rename = "maxVariability", alias = "max_variability")]
        max_variability: Option<f64>,
    },
    /// Route a collision-free 3D orthogonal pipe path around obstacle boxes and existing pipes.
    RoutePipe3d { request: RouteRequest },
    /// Solve steady-state 1D cylindrical heat transfer and nodal enthalpy mixing from hydraulic flows.
    SolveThermal {
        network: PipingNetwork,
        #[serde(default)]
        options: ThermalOptions,
    },
    /// Export a `PipingNetwork` to standard ISOGEN metric PCF text.
    ExportPcf { network: PipingNetwork },
    /// Render an ISO A3 annotated engineering isometric drawing in SVG with optional B31.3 stress colors.
    RenderIsometricSvg {
        network: PipingNetwork,
        #[serde(default)]
        options: IsometricSheetOptions,
        #[serde(default, rename = "includeStressRatios", alias = "include_stress_ratios")]
        include_stress_ratios: bool,
    },
    /// Generate a Bill of Materials / Material Take-Off (BOM/MTO) schedule in JSON, CSV, and Markdown.
    GenerateBom { network: PipingNetwork },
    /// Route a multi-terminal 3D manifold connecting N >= 2 pumps/sources via collector + tees to a destination.
    RouteManifold3d { request: ManifoldRequest },
    /// Run 2-pass MSS SP-58 automatic spring hanger sizing (restrained weight + free thermal travel).
    DesignSpringHangers {
        network: PipingNetwork,
        #[serde(default, rename = "hangerNodes", alias = "hanger_nodes")]
        hanger_nodes: Vec<NodeId>,
        #[serde(default)]
        options: Option<StressOptions>,
        #[serde(default, rename = "maxVariability", alias = "max_variability")]
        max_variability: Option<f64>,
    },
    /// Run ASCE 7-16 / 7-22 Chapter 13 elevation-dependent seismic occasional stress analysis.
    SolveSeismicAsce7 {
        network: PipingNetwork,
        #[serde(default, rename = "conditionIndex", alias = "condition_index")]
        condition_index: Option<usize>,
        spec: Asce7SeismicSpec,
        #[serde(default = "default_dir_xy", rename = "directionXy", alias = "direction_xy")]
        direction_xy: [f64; 2],
        #[serde(default)]
        options: Option<StressOptions>,
    },
    /// Run ASCE 7-16 Chapter 26/29 height-profiled wind occasional stress analysis.
    SolveWindAsce7 {
        network: PipingNetwork,
        #[serde(default, rename = "conditionIndex", alias = "condition_index")]
        condition_index: Option<usize>,
        spec: Asce7WindSpec,
        #[serde(default)]
        options: Option<StressOptions>,
    },
    /// Run sequential liquid-slug bend momentum impact occasional envelope analysis.
    SolveSlugOccasional {
        network: PipingNetwork,
        #[serde(default, rename = "conditionIndex", alias = "condition_index")]
        condition_index: Option<usize>,
        spec: SlugSpec,
        #[serde(default)]
        options: Option<StressOptions>,
    },
    /// Run 3D modal vibration analysis (natural frequencies, periods, and directional mass participation).
    SolveModal {
        network: PipingNetwork,
        #[serde(default)]
        options: ModalOptions,
    },
    /// Run 3D seismic response-spectrum analysis with CQC or SRSS modal combination.
    SolveResponseSpectrum {
        network: PipingNetwork,
        #[serde(default, rename = "modalOptions", alias = "modal_options")]
        modal_options: ModalOptions,
        spectrum: ResponseSpectrumSpec,
    },
    /// Run ASME B31.3 stress analysis and produce an engineering sign-off completeness audit (Pass/Fail/Incomplete).
    AuditStress {
        network: PipingNetwork,
        #[serde(default)]
        options: StressOptions,
    },
    /// Evaluate expansion joint bellows movements, EJMA pressure thrust, and tie-rod forces.
    EvaluateExpansionJoints {
        network: PipingNetwork,
        specs: Vec<ExpansionJointSpec>,
        #[serde(default)]
        displacements: Vec<Displacement3D>,
        #[serde(default)]
        forces: Vec<ElementForces3D>,
        #[serde(default, rename = "pressurePa", alias = "pressure_pa")]
        pressure_pa: Option<f64>,
        #[serde(default, rename = "caseId", alias = "case_id")]
        case_id: Option<String>,
    },
}

fn default_dir_xy() -> [f64; 2] {
    [1.0, 0.0]
}

/// Uniform envelope returned by every command execution.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum CommandResponse {
    Ok {
        data: Value,
    },
    Error {
        message: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        details: Option<Value>,
    },
}

/// Load a built-in example network by canonical slug.
pub fn load_example(name: &str) -> Result<PipingNetwork, String> {
    match name.trim() {
        "pump-to-vessel" => Ok(pump_to_vessel_example()),
        "loop-network" => Ok(epanet_loop_example()),
        other => Err(format!(
            "Unknown example '{other}'. Available examples: \"pump-to-vessel\", \"loop-network\"."
        )),
    }
}

fn provenance_occasional() -> CodeProvenance {
    CodeProvenance {
        standard: "ASME B31.3".into(),
        edition: "2022".into(),
        clause: "§302.3.6 (Occasional Loads: S_L + S_occ <= k * S_h)".into(),
        scope: "Linear-elastic 3D beam FEA superposition of sustained mechanical stress S_L and uniform seismic/wind acceleration or discrete nodal thrust occasional stress S_occ with default k = 1.33.".into(),
        exclusions: vec![
            "Response-spectrum modal dynamics, time-history integration, and nonlinear lift-off/friction gap supports under seismic loading are excluded.".into(),
            "User remains responsible for selecting site seismic/wind g-levels and verifying partial code compliance is not a substitute for full B31.3 review.".into(),
        ],
    }
}

fn provenance_hydrotest() -> CodeProvenance {
    CodeProvenance {
        standard: "ASME B31.3".into(),
        edition: "2022".into(),
        clause: "§302.3.5 / §345.2.1(a) / §345.4.2 (Hydrostatic Leak Test)".into(),
        scope: "Ambient water-filled cold sustained longitudinal stress check (S_L_hydro <= 0.90 * Sy) and Barlow circumferential hoop stress check (P_T * D / (2t) <= Sy) on nominal uncorroded pipe wall, with automatic §345.4.2 minimum test pressure P_T = 1.5 * P * clamp(S_c / S_h, 1.0, 6.5) when omitted.".into(),
        exclusions: vec![
            "Pneumatic test rules (§345.5), hydrostatic elevation head variation across tall risers, and spring-hanger travel-stop pinning verification are excluded.".into(),
        ],
    }
}

fn provenance_flange_leakage() -> CodeProvenance {
    CodeProvenance {
        standard: "ASME B16.5 & Kellogg Equivalent Pressure Method".into(),
        edition: "ASME B16.5-2020".into(),
        clause: "Tables 2-1.1, 2-1.9, 2-2.1, 2-2.2, 2-2.3; Kellogg P_eq = P + 4*max(F,0)/(pi*G^2) + 16*|M|/(pi*G^3)".into(),
        scope: "Screening check comparing Kellogg equivalent pressure against linearly interpolated ASME B16.5 pressure-temperature working pressure rating for Classes 150–2500 across Material Groups 1.1, 1.9, 2.1, 2.2, and 2.3.".into(),
        exclusions: vec![
            "ASME BPVC Section VIII Div. 1 Mandatory Appendix 2 flange stress calculations, ASME PCC-1 bolt-up torque/preload, and gasket seating/crushing checks (NC-3658.3 / EN 1591) are excluded.".into(),
        ],
    }
}

fn provenance_api610() -> CodeProvenance {
    CodeProvenance {
        standard: "API 610 / ISO 13709".into(),
        edition: "11th ed. (Table 5) / 12th ed. (Table 4 & Annex F)".into(),
        clause: "Table 5 nozzle load screening and Annex F.1.2 (a)–(c) eqs. (F.1)–(F.5)".into(),
        scope: "Horizontal centrifugal pump suction/discharge nozzle screening in right-handed pump shaft coordinates (DN <= 400), with automatic Annex F interaction and pump-center load transfer when Table 5 is exceeded and two nozzles are supplied.".into(),
        exclusions: vec![
            "Nozzles larger than DN 400 require vendor-specified allowables.".into(),
            "Acceptance under Annex F requires explicit purchaser/manufacturer approval and does not verify baseplate or pedestal grouting stiffness.".into(),
        ],
    }
}

fn provenance_branch_tee() -> CodeProvenance {
    CodeProvenance {
        standard: "ASME B31J".into(),
        edition: "2017".into(),
        clause: "Table 1-1 Sketches 2.1–2.6, Notes (1) & (7), and Table 1-3 (Flanged-Run Stiffening)".into(),
        scope: "Run and branch in-plane, out-of-plane, and torsional flexibility factors (k >= 1.0) and stress intensification factors (i >= 1.0) for welding tees, reinforced/unreinforced fabricated tees, extruded outlets, contour inserts, and welded-on fittings, with explicit geometric validity range checks.".into(),
        exclusions: vec![
            "Geometries outside B31J Table 1-1 validity limits (d/D > 1, R/T > 50, r/t > 50, or t/T > 1.2 for sketches 2.1/2.4/2.5) require FEA per ASME B31J §1-2.".into(),
            "Area-replacement pressure reinforcement checks per ASME B31.3 §304.3 are not evaluated by this command.".into(),
        ],
    }
}

fn provenance_spring_hanger() -> CodeProvenance {
    CodeProvenance {
        standard: "MSS SP-58".into(),
        edition: "2018".into(),
        clause: "Variable Spring Hanger Sizing (<= 25% load variability, Fig. 82 / 268 / 98 travel series)".into(),
        scope: "Cold/installation load calculation, load variability screening, maximum permissible spring rate, and stiffest-fit variable spring selection against a representative MSS SP-58 catalog (0.19–149.96 kN across 32 mm, 64 mm, and 127 mm travel ranges) with 6 mm travel-margin diagnostics.".into(),
        exclusions: vec![
            "Catalog figures are representative MSS SP-58 / Anvil-Grinnell bands; final procurement must confirm exact vendor load tables, hydrotest travel stops, and multi-condition locked-cold checks.".into(),
        ],
    }
}

fn provenance_thermal() -> CodeProvenance {
    CodeProvenance {
        standard: "ISO 13732-1 / OSHA / Incropera-DeWitt 1D Cylindrical Heat Transfer".into(),
        edition: "ISO 13732-1:2006".into(),
        clause: "Cylindrical radial conduction/convection/radiation + NTU axial profile + 60 C contact burn screening".into(),
        scope: "Steady-state single-phase incompressible pipe network temperature profile T(x) coupled to hydraulic mass flows with First-Law enthalpy balance certification.".into(),
        exclusions: vec![
            "Two-phase condensation/flashing, buried soil conduction, and transient cooldown/startup thermal shock are excluded.".into(),
        ],
    }
}

fn provenance_asce7_seismic() -> CodeProvenance {
    CodeProvenance {
        standard: "ASCE/SEI 7 & ASME B31.3".into(),
        edition: "ASCE 7-16 / 7-22 Ch. 13 & B31.3-2022 §302.3.6".into(),
        clause: "ASCE 7 §13.3.1 elevation-dependent Fp/Wp horizontal & vertical seismic acceleration".into(),
        scope: "Element-by-element midpoint elevation seismic inertia loads combined with sustained mechanical stress SL against k * Sh.".into(),
        exclusions: vec![
            "Nonlinear seismic gap impact and piping-structure dynamic soil interaction are excluded.".into(),
        ],
    }
}

fn provenance_asce7_wind() -> CodeProvenance {
    CodeProvenance {
        standard: "ASCE/SEI 7 & ASME B31.3".into(),
        edition: "ASCE 7-16 Ch. 26/29 & B31.3-2022 §302.3.6".into(),
        clause: "Kz(z) exposure profile (B/C/D), qz velocity pressure, and cylindrical drag over insulated OD".into(),
        scope: "Height-profiled transverse wind drag loads projected onto each pipe element axis combined with sustained mechanical stress SL.".into(),
        exclusions: vec![
            "Vortex-induced vibration (VIV) aeroelastic lock-in and shielding between closely spaced rack pipes are excluded.".into(),
        ],
    }
}

fn provenance_dynamics() -> CodeProvenance {
    CodeProvenance {
        standard: "ASCE/SEI 7 & ASME B31.3".into(),
        edition: "ASCE 7-22 Ch. 11/12 & Der Kiureghian (1981) CQC".into(),
        clause: "3D finite-element generalized eigenvalue modal analysis and CQC / SRSS response-spectrum combination".into(),
        scope: "Natural frequencies, periods, directional effective mass participation ratios (90% completeness check), and modal response-spectrum displacements and base shears.".into(),
        exclusions: vec![
            "Multi-support independent seismic anchor motion (SAM) and nonlinear contact friction during dynamic excitation are excluded.".into(),
        ],
    }
}

fn provenance_ejma() -> CodeProvenance {
    CodeProvenance {
        standard: "EJMA Standards & ASME B31.3".into(),
        edition: "EJMA 10th Edition / B31.3 Appendix X".into(),
        clause: "Bellows axial/lateral/angular movement decomposition, pressure thrust Fp = P * A_eff, and tie-rod load screening".into(),
        scope: "Extracts relative bellows movements from 3D nodal displacements, checks manufacturer rated limits, computes unrestrained EJMA pressure thrust, and checks tie-rod tension.".into(),
        exclusions: vec![
            "Detailed bellows convolution meridional/circumferential fatigue life (EJMA C-3) and squirm buckling require manufacturer certification.".into(),
        ],
    }
}

/// Return MCP-compatible tool definitions describing every command in the protocol.
pub fn describe_tools() -> Value {
    let network_schema = json!({
        "type": "object",
        "description": "PipingNetwork IR document (version, name, installTemperatureC, fluid, materials, conditions, nodes, edges, obstacles)."
    });
    let constraints_schema = json!({
        "type": "object",
        "description": "Optional CoupledConstraints (maxStressRatio, maxVelocityMS, minPressurePa, minClearanceM, requireNpshPositive)."
    });
    let stress_options_schema = json!({
        "type": "object",
        "description": "Optional StressOptions (corrosionAllowanceM, millTolerance, qualityFactorE, weldFactorW, yCoeff, certifyLinear, useNonlinearContact)."
    });
    let vec3_schema = json!({
        "type": "array",
        "items": { "type": "number" },
        "minItems": 3,
        "maxItems": 3
    });
    let pipe_dims_schema = json!({
        "type": "object",
        "properties": {
            "od": { "type": "number", "exclusiveMinimum": 0, "description": "Pipe outside diameter (m)." },
            "wall": { "type": "number", "exclusiveMinimum": 0, "description": "Pipe nominal wall thickness (m)." }
        },
        "required": ["od", "wall"],
        "additionalProperties": false
    });
    let api610_nozzle_schema = json!({
        "type": "object",
        "properties": {
            "name": { "type": "string", "description": "Nozzle label (e.g. \"Suction\", \"Discharge\")." },
            "dn": { "type": "integer", "minimum": 1, "description": "Flange nominal size DN (mm); Table 5 covers DN <= 400." },
            "axis": {
                "type": "array",
                "items": { "type": "number" },
                "minItems": 3,
                "maxItems": 3,
                "description": "Nozzle axis direction vector [x, y, z] in global coordinates."
            },
            "at": {
                "type": "array",
                "items": { "type": "number" },
                "minItems": 3,
                "maxItems": 3,
                "description": "Nozzle flange face coordinates [x, y, z] (m) in global coordinates."
            },
            "load": {
                "type": "object",
                "description": "6-component load applied by the piping onto the nozzle in global coordinates (kN and kN*m).",
                "properties": {
                    "fx": { "type": "number" },
                    "fy": { "type": "number" },
                    "fz": { "type": "number" },
                    "mx": { "type": "number" },
                    "my": { "type": "number" },
                    "mz": { "type": "number" }
                },
                "required": ["fx", "fy", "fz", "mx", "my", "mz"],
                "additionalProperties": false
            }
        },
        "required": ["name", "dn", "axis", "at", "load"],
        "additionalProperties": false
    });

    json!({
        "schemaVersion": "1.1",
        "protocol": "mcp-compatible",
        "server": "stabileo-piping-v2",
        "tools": [
            {
                "name": "describeTools",
                "description": "Return structured MCP-compatible JSON tool definitions for every piping engine command.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "describeTools" }
                    },
                    "required": ["command"],
                    "additionalProperties": false
                }
            },
            {
                "name": "loadExample",
                "description": "Load a built-in industrial piping benchmark network (\"pump-to-vessel\" or \"loop-network\").",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "loadExample" },
                        "name": {
                            "type": "string",
                            "enum": ["pump-to-vessel", "loop-network"],
                            "description": "Canonical example network identifier."
                        }
                    },
                    "required": ["command", "name"],
                    "additionalProperties": false
                }
            },
            {
                "name": "validate",
                "description": "Validate piping network topology, ASME pipe sizes, material references, fluid properties, and hydraulic/structural boundary conditions.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "validate" },
                        "network": network_schema
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "solveHydraulics",
                "description": "Solve steady-state incompressible pipe network hydraulics (Todini-Pilati GGA, Darcy-Weisbach Colebrook-White friction, minor losses, pump curves, node heads/pressures, velocities, NPSH margins, and mass/energy certificate).",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "solveHydraulics" },
                        "network": network_schema,
                        "options": {
                            "type": "object",
                            "description": "Optional HydraulicOptions (maxIterations, headToleranceM, flowToleranceM3S, minPressurePa)."
                        }
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "solveStress",
                "description": "Solve 3D linear-elastic beam FEA and ASME B31.3 / B31J piping stress checks (SL sustained, SE thermal expansion vs SA allowable, wall thickness, and support reactions with Em/Ea scaling).",
                "provenance": {
                    "standard": "ASME B31.3 / B31J",
                    "edition": "B31.3-2022 / B31J-2017",
                    "clause": "§302.3.5, §304.1.2, §319.4, §319.5.1, §320.2",
                    "scope": "3D beam FEA sustained (SL), displacement expansion range (SE vs SA), pressure design wall thickness, and support reactions.",
                    "exclusions": ["Creep-regime piping, surge/water-hammer transients, and full B31.3 compliance certification are excluded."]
                },
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "solveStress" },
                        "network": network_schema,
                        "options": stress_options_schema
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "solveCoupled",
                "description": "Run coupled hydraulic, ASME B31.3 stress, 3D obstacle clearance, and ASME B31.1 support-span evaluation and return a design compliance certificate.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "solveCoupled" },
                        "network": network_schema,
                        "constraints": constraints_schema
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "optimizeDiameters",
                "description": "Optimize discrete ASME standard pipe nominal diameters (DN) to minimize capital cost while satisfying coupled hydraulic, B31.3 stress, span, and clearance constraints.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "optimizeDiameters" },
                        "network": network_schema,
                        "constraints": constraints_schema
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "placeSupports",
                "description": "Subdivide long horizontal pipe spans and place intermediate rest supports to satisfy ASME B31.1 Table 121.5 span limits.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "placeSupports" },
                        "network": network_schema
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "sizeExpansionLoop",
                "description": "Insert and size a 4-bend long-radius 3D U-shaped thermal expansion loop on a target pipe edge in the specified perpendicular direction to reduce ASME B31.3 expansion stress.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "sizeExpansionLoop" },
                        "network": network_schema,
                        "edgeId": {
                            "type": "integer",
                            "minimum": 0,
                            "description": "Target pipe edge ID on which to insert the expansion loop."
                        },
                        "side": {
                            "type": "array",
                            "items": { "type": "number" },
                            "minItems": 3,
                            "maxItems": 3,
                            "description": "3D unit/direction vector [x, y, z] perpendicular to the pipe axis indicating which side the loop projects toward."
                        },
                        "constraints": constraints_schema
                    },
                    "required": ["command", "network", "edgeId", "side"],
                    "additionalProperties": false
                }
            },
            {
                "name": "generateReport",
                "description": "Run coupled hydraulic/stress/clearance analysis and render a complete Markdown engineering calculation report alongside the structured evaluation.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "generateReport" },
                        "network": network_schema,
                        "constraints": constraints_schema
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "importPcf",
                "description": "Import an ISOGEN / AutoCAD Plant 3D / SmartPlant Piping Component File (PCF) into a validated PipingNetwork IR document with structured import warnings and summary.",
                "provenance": {
                    "standard": "ISOGEN PCF",
                    "edition": "Neutral Exchange Format",
                    "clause": "PIPE, ELBOW, BEND, TEE, VALVE, REDUCER, FLANGE, SUPPORT records",
                    "scope": "Converts PCF piping geometry, nominal bores, bends, valves, reducers, and supports into PipingNetwork IR in SI units.",
                    "exclusions": ["Custom vendor-proprietary PCF SKEY macros and process P&ID fluid properties not present in PCF require explicit review/override."]
                },
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "importPcf" },
                        "content": {
                            "type": "string",
                            "description": "Raw UTF-8 text content of the PCF file."
                        }
                    },
                    "required": ["command", "content"],
                    "additionalProperties": false
                }
            },
            {
                "name": "importCii",
                "description": "Import a CAESAR II neutral file (.cii) into a validated PipingNetwork IR document with structured import warnings and summary.",
                "provenance": {
                    "standard": "CAESAR II Neutral File (.cii)",
                    "edition": "Hexagon / Intergraph Neutral Format",
                    "clause": "#$ VERSION, CONTROL, ELEMENTS, AUX_DATA, BEND, RESTRANT, COORDS, UNITS",
                    "scope": "Converts CAESAR II element connectivity, pipe diameters/walls, bends, restraints, temperatures, pressures, and unit blocks into PipingNetwork IR in SI units.",
                    "exclusions": ["Dynamic time-history/spectrum cards, nonlinear soil-pipe cards, and custom SIF override tables are not imported automatically."]
                },
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "importCii" },
                        "content": {
                            "type": "string",
                            "description": "Raw UTF-8 text content of the CAESAR II .cii neutral file."
                        }
                    },
                    "required": ["command", "content"],
                    "additionalProperties": false
                }
            },
            {
                "name": "solveOccasional",
                "description": "Evaluate ASME B31.3 §302.3.6 occasional load cases (uniform seismic/wind g-acceleration and/or nodal PSV relief thrust forces) checking S_L + S_occ <= k * S_h across all edges and reporting combined support reactions.",
                "provenance": provenance_occasional(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "solveOccasional" },
                        "network": network_schema,
                        "conditionIndex": {
                            "type": "integer",
                            "minimum": 0,
                            "description": "Optional zero-based operating condition index (defaults to 0)."
                        },
                        "loadCase": {
                            "type": "object",
                            "description": "OccasionalLoadCase specification (name, optional accelerationG [gx,gy,gz], optional nodalForcesN [[nodeId, [fx,fy,fz]]], optional kFactor defaulting to 1.33).",
                            "properties": {
                                "name": { "type": "string" },
                                "accelerationG": vec3_schema,
                                "nodalForcesN": {
                                    "type": "array",
                                    "items": {
                                        "type": "array",
                                        "minItems": 2,
                                        "maxItems": 2
                                    },
                                    "description": "List of [nodeId, [fx_N, fy_N, fz_N]] discrete nodal thrust loads in Newtons."
                                },
                                "kFactor": { "type": "number", "exclusiveMinimum": 0 }
                            },
                            "required": ["name"],
                            "additionalProperties": false
                        },
                        "options": stress_options_schema
                    },
                    "required": ["command", "network", "loadCase"],
                    "additionalProperties": false
                }
            },
            {
                "name": "solveHydrotest",
                "description": "Verify ambient water-filled hydrostatic testing per ASME B31.3 §302.3.5 / §345 (S_L_hydro <= 0.90 * Sy and hoop stress <= Sy). Automatically computes the §345.4.2 recommended test pressure from operating condition 0 when testPressurePa is omitted.",
                "provenance": provenance_hydrotest(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "solveHydrotest" },
                        "network": network_schema,
                        "testPressurePa": {
                            "type": "number",
                            "minimum": 0,
                            "description": "Optional hydrostatic test gage pressure (Pa). If omitted, computed per ASME B31.3 §345.4.2 from condition 0."
                        },
                        "options": stress_options_schema
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "checkFlangeLeakage",
                "description": "Evaluate ASME B16.5 flange leakage using the Kellogg equivalent pressure method against ASME B16.5 pressure-temperature ratings (Classes 150–2500).",
                "provenance": provenance_flange_leakage(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "checkFlangeLeakage" },
                        "flangeClass": {
                            "type": "string",
                            "enum": ["class150", "class300", "class400", "class600", "class900", "class1500", "class2500"],
                            "description": "ASME B16.5 flange pressure class."
                        },
                        "materialGroup": {
                            "type": "string",
                            "enum": ["group1_1", "group1_9", "group2_1", "group2_2", "group2_3"],
                            "description": "ASME B16.5 material group (1.1 Carbon Steel, 1.9 1.25Cr-0.5Mo, 2.1 304, 2.2 316, 2.3 304L/316L)."
                        },
                        "temperatureC": { "type": "number", "description": "Design temperature (deg C)." },
                        "designPressurePa": { "type": "number", "minimum": 0, "description": "Internal design gage pressure (Pa)." },
                        "gasketDiameterM": { "type": "number", "exclusiveMinimum": 0, "description": "Gasket reaction diameter G (m)." },
                        "axialForceKn": { "type": "number", "description": "External axial force F (kN; positive tension increases leakage equivalent pressure)." },
                        "bendingMomentKnm": { "type": "number", "description": "External resultant bending moment M (kN*m)." }
                    },
                    "required": [
                        "command",
                        "flangeClass",
                        "materialGroup",
                        "temperatureC",
                        "designPressurePa",
                        "gasketDiameterM",
                        "axialForceKn",
                        "bendingMomentKnm"
                    ],
                    "additionalProperties": false
                }
            },
            {
                "name": "checkApi610",
                "description": "Screen centrifugal pump suction (and optional discharge) nozzle loads against API 610 Table 5 and Annex F (interaction and pump-center transfer).",
                "provenance": provenance_api610(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "checkApi610" },
                        "suction": api610_nozzle_schema,
                        "discharge": api610_nozzle_schema,
                        "shaftAxis": {
                            "type": "array",
                            "items": { "type": "number" },
                            "minItems": 3,
                            "maxItems": 3,
                            "description": "Horizontal pump shaft axis direction [x, y, z] in global coordinates."
                        },
                        "pumpCenter": {
                            "type": "array",
                            "items": { "type": "number" },
                            "minItems": 3,
                            "maxItems": 3,
                            "description": "Pump centerline intersection coordinates [x, y, z] (m) in global coordinates."
                        }
                    },
                    "required": ["command", "suction", "shaftAxis", "pumpCenter"],
                    "additionalProperties": false
                }
            },
            {
                "name": "checkBranchTee",
                "description": "Calculate ASME B31J-2017 Table 1-1 run and branch flexibility factors (k) and stress intensification factors (i) for branch connections, including geometric range-limit checks and Table 1-3 flanged-run stiffening.",
                "provenance": provenance_branch_tee(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "checkBranchTee" },
                        "spec": {
                            "type": "object",
                            "description": "Declared BranchSpec (nodeId, type, and optional padThickness, crotchRadius, fittingRadius in meters).",
                            "properties": {
                                "nodeId": { "type": "integer", "minimum": 0 },
                                "type": {
                                    "type": "string",
                                    "enum": [
                                        "weldingTee",
                                        "reinforcedTee",
                                        "fabricatedTee",
                                        "extrudedOutlet",
                                        "contourInsert",
                                        "weldedOnFitting"
                                    ]
                                },
                                "padThickness": { "type": "number", "minimum": 0 },
                                "crotchRadius": { "type": "number", "minimum": 0 },
                                "fittingRadius": { "type": "number", "minimum": 0 }
                            },
                            "required": ["nodeId", "type"],
                            "additionalProperties": false
                        },
                        "run": pipe_dims_schema,
                        "branch": pipe_dims_schema,
                        "flangesOnRun": {
                            "type": "integer",
                            "minimum": 0,
                            "maximum": 2,
                            "description": "Number of adjacent rigid/flanged ends on the run pipe (0, 1, or 2; defaults to 0)."
                        }
                    },
                    "required": ["command", "spec", "run", "branch"],
                    "additionalProperties": false
                }
            },
            {
                "name": "sizeSpringHanger",
                "description": "Size a variable spring hanger per MSS SP-58 (cold load, load variability, max permissible spring rate) and select the stiffest fitting catalog spring from the standard Fig. 82 / 268 / 98 series.",
                "provenance": provenance_spring_hanger(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "sizeSpringHanger" },
                        "hotLoadKn": {
                            "type": "number",
                            "description": "Operating (hot) downward load carried by the hanger (kN)."
                        },
                        "thermalTravelM": {
                            "type": "number",
                            "description": "Vertical pipe thermal displacement from cold to hot condition (m; positive upward)."
                        },
                        "maxVariability": {
                            "type": "number",
                            "exclusiveMinimum": 0,
                            "description": "Optional maximum permitted load variability fraction (defaults to 0.25 per MSS SP-58)."
                        }
                    },
                    "required": ["command", "hotLoadKn", "thermalTravelM"],
                    "additionalProperties": false
                }
            },
            {
                "name": "routePipe3d",
                "description": "Compute a collision-free 3D orthogonal pipe route around AABB obstacles and existing pipes using a continuous Hanan coordinate lattice and bend-penalized A* search.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "routePipe3d" },
                        "request": {
                            "type": "object",
                            "description": "RouteRequest (start, end, optional startDirection/endDirection, obstacles, existingPipes, options)."
                        }
                    },
                    "required": ["command", "request"],
                    "additionalProperties": false
                }
            },
            {
                "name": "solveThermal",
                "description": "Solve steady-state 1D cylindrical pipe heat transfer (conduction, internal Dittus-Boelter & external Churchill-Bernstein convection, radiation) and nodal enthalpy mixing from hydraulic flows, with ISO 13732-1 contact burn screening (<= 60 C) and energy conservation certificate.",
                "provenance": provenance_thermal(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "solveThermal" },
                        "network": network_schema,
                        "options": {
                            "type": "object",
                            "description": "Optional ThermalOptions (ambientTemperatureC, windSpeedMS, fluidSpecificHeatJKgK, insulationConductivityWMK, maxTouchTemperatureC, sourceTemperaturesC)."
                        }
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "exportPcf",
                "description": "Export a PipingNetwork IR model to standard ISOGEN metric PCF (Piping Component File) text with pipes, elbows, tees, reducers, valves, supports, and MATERIALS catalog.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "exportPcf" },
                        "network": network_schema
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "renderIsometricSvg",
                "description": "Render an annotated ISO A3 (1189x841 mm) engineering isometric drawing in SVG with 30-degree projection, collision-avoiding labels, dimensions, elevations, support symbols, North arrow, title block, and optional ASME B31.3 6-band stress ratio color coding.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "renderIsometricSvg" },
                        "network": network_schema,
                        "options": {
                            "type": "object",
                            "description": "Optional IsometricSheetOptions (title, project, client, drawingNumber, revision, date, designer, edgeRatios, nodeRatios, embed)."
                        },
                        "includeStressRatios": {
                            "type": "boolean",
                            "description": "When true and options.edgeRatios is empty, automatically solves B31.3 stress to color-code pipes by governing stress ratio."
                        }
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "generateBom",
                "description": "Generate an aggregated Bill of Materials / Material Take-Off (BOM/MTO) schedule covering pipes, butt-weld fittings (elbows, tees, reducers), valves/pumps, structural supports, and thermal insulation in JSON, CSV, and Markdown.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "generateBom" },
                        "network": network_schema
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "routeManifold3d",
                "description": "Automatically route a multi-terminal 3D collector manifold connecting N >= 2 pumps/sources via orthogonal tees and header to a destination vessel around 3D obstacles, sizing branch vs header DNs by continuity and verifying hydraulics, NPSH, clearance, and ASME B31.3 stress.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "routeManifold3d" },
                        "request": {
                            "type": "object",
                            "description": "ManifoldRequest (name, sources (>=2), destination, obstacles, optional fluid/material/options)."
                        }
                    },
                    "required": ["command", "request"],
                    "additionalProperties": false
                }
            },
            {
                "name": "designSpringHangers",
                "description": "Perform 2-pass MSS SP-58 automatic spring hanger sizing (Pass 1 restrained weight hot load + Pass 2 free thermal travel), selecting catalog Fig. 82/268/98 variable springs or constant-force hangers and returning the updated PipingNetwork.",
                "provenance": provenance_spring_hanger(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "designSpringHangers" },
                        "network": network_schema,
                        "hangerNodes": {
                            "type": "array",
                            "items": { "type": "integer", "minimum": 0 },
                            "description": "Optional node IDs to size as spring hangers (if empty, auto-detects all Spring support nodes)."
                        },
                        "options": stress_options_schema,
                        "maxVariability": { "type": "number", "exclusiveMinimum": 0 }
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "solveSeismicAsce7",
                "description": "Evaluate ASCE 7-16 / 7-22 Chapter 13 elevation-dependent nonstructural seismic occasional loads (Fp/Wp varying with height z/h) combined with ASME B31.3 sustained stress SL.",
                "provenance": provenance_asce7_seismic(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "solveSeismicAsce7" },
                        "network": network_schema,
                        "conditionIndex": { "type": "integer", "minimum": 0 },
                        "spec": { "type": "object", "description": "Asce7SeismicSpec (edition, sdsG, ip, ap, rp, buildingHeightM, groundZM, includeVertical, ...)." },
                        "directionXy": {
                            "type": "array",
                            "items": { "type": "number" },
                            "minItems": 2,
                            "maxItems": 2,
                            "description": "Horizontal seismic excitation unit direction [dx, dy] (defaults to [1, 0])."
                        },
                        "options": stress_options_schema
                    },
                    "required": ["command", "network", "spec"],
                    "additionalProperties": false
                }
            },
            {
                "name": "solveWindAsce7",
                "description": "Evaluate ASCE 7-16 height-profiled wind pressure (Kz exposure B/C/D, qz, cylindrical drag over insulated OD) projected transversely onto pipe elements and combined with ASME B31.3 sustained stress SL.",
                "provenance": provenance_asce7_wind(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "solveWindAsce7" },
                        "network": network_schema,
                        "conditionIndex": { "type": "integer", "minimum": 0 },
                        "spec": { "type": "object", "description": "Asce7WindSpec (basicWindSpeedMS, exposure, directionXy, groundZM, gustFactor, forceCoeffCf, ...)." },
                        "options": stress_options_schema
                    },
                    "required": ["command", "network", "spec"],
                    "additionalProperties": false
                }
            },
            {
                "name": "solveSlugOccasional",
                "description": "Evaluate sequential liquid-slug momentum impact forces F = DLF * rho * A * v^2 * (u_in - u_out) at every pipe bend/elbow and return the governing ASME B31.3 occasional stress envelope.",
                "provenance": provenance_occasional(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "solveSlugOccasional" },
                        "network": network_schema,
                        "conditionIndex": { "type": "integer", "minimum": 0 },
                        "spec": { "type": "object", "description": "SlugSpec (uniformVelocityMS or edgeVelocitiesMS, dlf, fluidDensityKgM3, kFactor)." },
                        "options": stress_options_schema
                    },
                    "required": ["command", "network", "spec"],
                    "additionalProperties": false
                }
            },
            {
                "name": "solveModal",
                "description": "Perform 3D finite-element modal vibration analysis of the piping network (including metal, fluid, insulation, and valve masses) returning natural frequencies, periods, and 90% directional mass participation checks.",
                "provenance": provenance_dynamics(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "solveModal" },
                        "network": network_schema,
                        "options": { "type": "object", "description": "Optional ModalOptions (numModes, includeFluidMass, includeInsulationMass, dampingRatio, minMassParticipation)." }
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "solveResponseSpectrum",
                "description": "Perform 3D seismic response-spectrum analysis over extracted piping modes using CQC (Der Kiureghian) or SRSS modal combination, reporting directional base shears and nodal peak displacements.",
                "provenance": provenance_dynamics(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "solveResponseSpectrum" },
                        "network": network_schema,
                        "modalOptions": { "type": "object", "description": "Optional ModalOptions." },
                        "spectrum": { "type": "object", "description": "ResponseSpectrumSpec (points [{periodS, saG}], direction [dx,dy,dz], dampingRatio, combinationRule: cqc|srss, scaleFactor)." }
                    },
                    "required": ["command", "network", "spectrum"],
                    "additionalProperties": false
                }
            },
            {
                "name": "auditStress",
                "description": "Solve ASME B31.3 stress and run a strict engineering sign-off completeness audit returning verdict (pass | fail | incomplete), signable flag, and open issue diagnostics.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "auditStress" },
                        "network": network_schema,
                        "options": stress_options_schema
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "evaluateExpansionJoints",
                "description": "Evaluate expansion joint bellows axial/lateral/angular movements, manufacturer rated movement utilization, EJMA unrestrained pressure thrust Fp = P * A_eff, and tie-rod forces.",
                "provenance": provenance_ejma(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "evaluateExpansionJoints" },
                        "network": network_schema,
                        "specs": { "type": "array", "items": { "type": "object" }, "description": "List of ExpansionJointSpec definitions." },
                        "displacements": { "type": "array", "items": { "type": "object" }, "description": "Optional solved 3D nodal displacements." },
                        "forces": { "type": "array", "items": { "type": "object" }, "description": "Optional solved 3D element forces for tie-rod checks." },
                        "pressurePa": { "type": "number", "minimum": 0 },
                        "caseId": { "type": "string" }
                    },
                    "required": ["command", "network", "specs"],
                    "additionalProperties": false
                }
            }
        ]
    })
}

/// Execute a typed `Command` deterministically and return a `CommandResponse`.
pub fn execute(cmd: Command) -> CommandResponse {
    match cmd {
        Command::DescribeTools => CommandResponse::Ok {
            data: describe_tools(),
        },
        Command::LoadExample { name } => match load_example(&name) {
            Ok(net) => ok_json(&net),
            Err(message) => CommandResponse::Error {
                message,
                details: Some(json!({
                    "availableExamples": ["pump-to-vessel", "loop-network"]
                })),
            },
        },
        Command::Validate { network } => match validate_network(&network) {
            Ok(summary) => ok_json(&summary),
            Err(errors) => CommandResponse::Error {
                message: format!("Network validation failed with {} error(s).", errors.len()),
                details: serde_json::to_value(&errors).ok(),
            },
        },
        Command::SolveHydraulics { network, options } => {
            from_result(solve_hydraulics(&network, &options))
        }
        Command::SolveStress { network, options } => from_result(solve_stress(&network, &options)),
        Command::SolveCoupled {
            network,
            constraints,
        } => from_result(evaluate_coupled(&network, &constraints)),
        Command::OptimizeDiameters {
            network,
            constraints,
        } => from_result(optimize_diameters(&network, &constraints)),
        Command::PlaceSupports { network } => {
            let (updated_network, added_supports) = place_supports_for_spans(&network);
            ok_json(&json!({
                "network": updated_network,
                "addedSupports": added_supports,
            }))
        }
        Command::SizeExpansionLoop {
            network,
            edge_id,
            side,
            constraints,
        } => from_result(size_expansion_loop(&network, edge_id, side, &constraints)),
        Command::GenerateReport {
            network,
            constraints,
        } => match evaluate_coupled(&network, &constraints) {
            Ok(eval) => {
                let markdown = render_markdown_report(&network, &eval);
                match serde_json::to_value(&eval) {
                    Ok(evaluation) => CommandResponse::Ok {
                        data: json!({
                            "markdown": markdown,
                            "evaluation": evaluation,
                        }),
                    },
                    Err(err) => CommandResponse::Error {
                        message: format!("Failed to serialize coupled evaluation: {err}"),
                        details: None,
                    },
                }
            }
            Err(message) => CommandResponse::Error {
                message,
                details: None,
            },
        },
        Command::ImportPcf { content } => from_result(import_pcf(&content)),
        Command::ImportCii { content } => from_result(import_cii(&content)),
        Command::SolveOccasional {
            network,
            condition_index,
            load_case,
            options,
        } => {
            let cond = if network.conditions.is_empty() {
                if let Some(idx) = condition_index {
                    if idx > 0 {
                        return CommandResponse::Error {
                            message: format!(
                                "conditionIndex {idx} out of range (network has 0 operating conditions)."
                            ),
                            details: None,
                        };
                    }
                }
                OperatingCondition {
                    id: "DEFAULT".into(),
                    name: "Ambient".into(),
                    temperature_c: network.install_temperature_c,
                    pressure_pa: 0.0,
                    cycles: 7_000,
                }
            } else {
                let idx = condition_index.unwrap_or(0);
                match network.conditions.get(idx) {
                    Some(c) => c.clone(),
                    None => {
                        return CommandResponse::Error {
                            message: format!(
                                "conditionIndex {idx} out of range (network has {} operating condition(s)).",
                                network.conditions.len()
                            ),
                            details: None,
                        };
                    }
                }
            };
            let opts = options.unwrap_or_default();
            match solve_occasional(&network, &cond, &load_case, &opts) {
                Ok(res) => ok_with_provenance(&res, provenance_occasional()),
                Err(message) => CommandResponse::Error {
                    message,
                    details: None,
                },
            }
        }
        Command::SolveHydrotest {
            network,
            test_pressure_pa,
            options,
        } => {
            let (p_test, recommended_used) = match test_pressure_pa {
                Some(p) => (p, false),
                None => {
                    let Some(cond0) = network.conditions.first() else {
                        return CommandResponse::Error {
                            message: "Cannot compute recommended B31.3 §345.4.2 hydrotest pressure: network has no operating conditions and testPressurePa was omitted.".into(),
                            details: None,
                        };
                    };
                    let mut min_rec: Option<f64> = None;
                    for edge in &network.edges {
                        if let Some(mat) = network.materials.get(&edge.material) {
                            let sc = mat.allowable_mpa(network.install_temperature_c);
                            let sh = mat.allowable_mpa(cond0.temperature_c);
                            let rec = recommended_hydrotest_pressure_pa(cond0.pressure_pa, sc, sh);
                            min_rec = Some(match min_rec {
                                Some(prev) => prev.min(rec),
                                None => rec,
                            });
                        }
                    }
                    let p = min_rec.unwrap_or_else(|| {
                        if let Some(mat) = network.materials.values().next() {
                            let sc = mat.allowable_mpa(network.install_temperature_c);
                            let sh = mat.allowable_mpa(cond0.temperature_c);
                            recommended_hydrotest_pressure_pa(cond0.pressure_pa, sc, sh)
                        } else {
                            1.5 * cond0.pressure_pa.max(0.0)
                        }
                    });
                    (p, true)
                }
            };
            let opts = options.unwrap_or_default();
            match solve_hydrotest(&network, p_test, &opts) {
                Ok(res) => match serde_json::to_value(&res) {
                    Ok(Value::Object(mut map)) => {
                        map.insert("recommendedPressureUsed".into(), json!(recommended_used));
                        map.insert(
                            "provenance".into(),
                            serde_json::to_value(provenance_hydrotest()).unwrap_or(Value::Null),
                        );
                        CommandResponse::Ok {
                            data: Value::Object(map),
                        }
                    }
                    Ok(other) => ok_with_provenance(&other, provenance_hydrotest()),
                    Err(err) => CommandResponse::Error {
                        message: format!("Failed to serialize hydrotest result: {err}"),
                        details: None,
                    },
                },
                Err(message) => CommandResponse::Error {
                    message,
                    details: None,
                },
            }
        }
        Command::CheckFlangeLeakage {
            flange_class,
            material_group,
            temperature_c,
            design_pressure_pa,
            gasket_diameter_m,
            axial_force_kn,
            bending_moment_knm,
        } => {
            if !(gasket_diameter_m > 0.0 && gasket_diameter_m.is_finite()) {
                return CommandResponse::Error {
                    message: format!(
                        "gasketDiameterM must be positive and finite, got {gasket_diameter_m}"
                    ),
                    details: None,
                };
            }
            if !(design_pressure_pa >= 0.0 && design_pressure_pa.is_finite()) {
                return CommandResponse::Error {
                    message: format!(
                        "designPressurePa must be non-negative and finite, got {design_pressure_pa}"
                    ),
                    details: None,
                };
            }
            if !(temperature_c.is_finite()
                && axial_force_kn.is_finite()
                && bending_moment_knm.is_finite())
            {
                return CommandResponse::Error {
                    message: "temperatureC, axialForceKn, and bendingMomentKnm must be finite."
                        .into(),
                    details: None,
                };
            }
            let Some(rating_kpa) =
                b165_pressure_rating_kpa(material_group, flange_class, temperature_c)
            else {
                return CommandResponse::Error {
                    message: format!(
                        "Temperature {temperature_c} C is outside the ASME B16.5 tabulated range for {material_group:?}."
                    ),
                    details: None,
                };
            };
            let design_pressure_kpa = design_pressure_pa * 1e-3;
            let external_eq_kpa =
                equivalent_pressure_kpa(axial_force_kn, bending_moment_knm, gasket_diameter_m);
            let total_eq_kpa = total_equivalent_pressure_kpa(
                design_pressure_kpa,
                axial_force_kn,
                bending_moment_knm,
                gasket_diameter_m,
            );
            let utilization_ratio = total_eq_kpa / rating_kpa;
            let passed = utilization_ratio <= 1.0;

            ok_json(&json!({
                "flangeClass": flange_class,
                "materialGroup": material_group,
                "temperatureC": temperature_c,
                "designPressureKpa": design_pressure_kpa,
                "gasketDiameterM": gasket_diameter_m,
                "axialForceKn": axial_force_kn,
                "bendingMomentKnm": bending_moment_knm,
                "b165RatingKpa": rating_kpa,
                "b165RatingBar": rating_kpa / 100.0,
                "externalEquivalentPressureKpa": external_eq_kpa,
                "totalEquivalentPressureKpa": total_eq_kpa,
                "utilizationRatio": utilization_ratio,
                "passed": passed,
                "provenance": provenance_flange_leakage(),
            }))
        }
        Command::CheckApi610 {
            suction,
            discharge,
            shaft_axis,
            pump_center,
        } => {
            if !shaft_axis.iter().all(|v| v.is_finite())
                || shaft_axis[0].hypot(shaft_axis[1]) == 0.0
            {
                return CommandResponse::Error {
                    message: "shaftAxis must be a finite vector with a non-zero horizontal component."
                        .into(),
                    details: None,
                };
            }
            if !pump_center.iter().all(|v| v.is_finite()) {
                return CommandResponse::Error {
                    message: "pumpCenter must contain finite coordinates.".into(),
                    details: None,
                };
            }
            let mut inputs = Vec::with_capacity(2);
            inputs.push(suction);
            if let Some(d) = discharge {
                inputs.push(d);
            }
            let res = check_api610("Pump Nozzle Check", pump_center, shaft_axis, &inputs);
            ok_with_provenance(&res, provenance_api610())
        }
        Command::CheckBranchTee {
            spec,
            run,
            branch,
            flanges_on_run,
        } => {
            if !(run.od > 0.0
                && run.wall > 0.0
                && 2.0 * run.wall < run.od
                && run.od.is_finite()
                && run.wall.is_finite())
            {
                return CommandResponse::Error {
                    message: "run pipe dimensions must have finite od > 2*wall > 0.".into(),
                    details: None,
                };
            }
            if !(branch.od > 0.0
                && branch.wall > 0.0
                && 2.0 * branch.wall < branch.od
                && branch.od.is_finite()
                && branch.wall.is_finite())
            {
                return CommandResponse::Error {
                    message: "branch pipe dimensions must have finite od > 2*wall > 0.".into(),
                    details: None,
                };
            }
            match branch_factors(spec.branch_type, run, branch, spec.geometry, flanges_on_run) {
                Ok(factors) => ok_json(&json!({
                    "inRange": true,
                    "spec": spec,
                    "run": run,
                    "branch": branch,
                    "flangesOnRun": flanges_on_run,
                    "factors": factors,
                    "outOfRangeLimit": Value::Null,
                    "provenance": provenance_branch_tee(),
                })),
                Err(limit) => {
                    let reason = match limit {
                        TeeLimit::BranchOverRun => {
                            "Branch mean diameter exceeds run mean diameter (d / D > 1.0)."
                        }
                        TeeLimit::RunSlenderness => {
                            "Run pipe radius-to-thickness ratio exceeds ASME B31J limit (R / T > 50)."
                        }
                        TeeLimit::BranchSlenderness => {
                            "Branch pipe radius-to-thickness ratio exceeds ASME B31J limit (r / t > 50)."
                        }
                        TeeLimit::BranchWall => {
                            "Branch-to-run wall thickness ratio exceeds ASME B31J limit (t / T > 1.2) for this sketch."
                        }
                    };
                    ok_json(&json!({
                        "inRange": false,
                        "spec": spec,
                        "run": run,
                        "branch": branch,
                        "flangesOnRun": flanges_on_run,
                        "factors": Value::Null,
                        "outOfRangeLimit": limit,
                        "limitDescription": reason,
                        "provenance": provenance_branch_tee(),
                    }))
                }
            }
        }
        Command::SizeSpringHanger {
            hot_load_kn,
            thermal_travel_m,
            max_variability,
        } => {
            let max_var = max_variability.unwrap_or(MAX_VARIABILITY);
            if !(hot_load_kn.is_finite() && thermal_travel_m.is_finite()) {
                return CommandResponse::Error {
                    message: "hotLoadKn and thermalTravelM must be finite.".into(),
                    details: None,
                };
            }
            if !(max_var.is_finite() && max_var > 0.0) {
                return CommandResponse::Error {
                    message: format!("maxVariability must be positive and finite, got {max_var}"),
                    details: None,
                };
            }

            let catalog = standard_spring_catalog();
            let max_rate = max_rate_for(hot_load_kn, thermal_travel_m, max_var);
            let max_rate_json = if max_rate.is_finite() {
                json!(max_rate)
            } else {
                Value::Null
            };

            if let Some(selection) =
                choose_spring(&catalog, hot_load_kn, thermal_travel_m, max_var)
            {
                let verified_loads = size_spring(
                    &SpringSizing {
                        hot_load_kn,
                        travel_m: thermal_travel_m,
                        rate_kn_m: selection.size.rate_kn_m,
                    },
                    max_var,
                );
                ok_json(&json!({
                    "recommendedType": "variableSpring",
                    "maxVariability": max_var,
                    "maxPermissibleRateKnM": max_rate_json,
                    "selectedSpring": selection,
                    "loads": verified_loads,
                    "constantHangerFallback": Value::Null,
                    "catalogSizeCount": catalog.len(),
                    "notes": Vec::<String>::new(),
                    "provenance": provenance_spring_hanger(),
                }))
            } else if !(hot_load_kn > 0.0) {
                let loads = size_spring(
                    &SpringSizing {
                        hot_load_kn,
                        travel_m: thermal_travel_m,
                        rate_kn_m: 0.0,
                    },
                    max_var,
                );
                ok_json(&json!({
                    "recommendedType": "notHanging",
                    "maxVariability": max_var,
                    "maxPermissibleRateKnM": max_rate_json,
                    "selectedSpring": Value::Null,
                    "loads": loads,
                    "constantHangerFallback": Value::Null,
                    "catalogSizeCount": catalog.len(),
                    "notes": [
                        "Hot load is non-positive (uplift); a spring hanger cannot carry upward pipe load."
                    ],
                    "provenance": provenance_spring_hanger(),
                }))
            } else {
                let fallback = constant_hanger(hot_load_kn, thermal_travel_m);
                ok_json(&json!({
                    "recommendedType": "constantForce",
                    "maxVariability": max_var,
                    "maxPermissibleRateKnM": max_rate_json,
                    "selectedSpring": Value::Null,
                    "loads": fallback,
                    "constantHangerFallback": fallback,
                    "catalogSizeCount": catalog.len(),
                    "notes": [
                        "No variable spring in the standard MSS SP-58 catalog fits both the load band and variability limit; select a constant-force hanger."
                    ],
                    "provenance": provenance_spring_hanger(),
                }))
            }
        }
        Command::RoutePipe3d { request } => from_result(route_pipe_3d(&request)),
        Command::SolveThermal { network, options } => {
            match solve_hydraulics(&network, &HydraulicOptions::default()) {
                Ok(hydraulics) => match solve_thermal(&network, &hydraulics, &options) {
                    Ok(thermal) => {
                        let edge_temps = thermal.edge_mean_temperatures_c();
                        ok_with_provenance(
                            &json!({
                                "thermal": thermal,
                                "hydraulics": hydraulics,
                                "edgeMeanTemperaturesC": edge_temps,
                            }),
                            provenance_thermal(),
                        )
                    }
                    Err(message) => CommandResponse::Error {
                        message,
                        details: None,
                    },
                },
                Err(message) => CommandResponse::Error {
                    message,
                    details: None,
                },
            }
        }
        Command::ExportPcf { network } => match export_pcf(&network) {
            Ok(pcf) => ok_json(&json!({
                "pcf": pcf,
                "lineCount": pcf.lines().count(),
                "byteLength": pcf.len(),
            })),
            Err(message) => CommandResponse::Error {
                message,
                details: None,
            },
        },
        Command::RenderIsometricSvg {
            network,
            mut options,
            include_stress_ratios,
        } => {
            if include_stress_ratios && options.edge_ratios.is_empty() {
                if let Ok(stress) = solve_stress(&network, &StressOptions::default()) {
                    for e in &stress.edges {
                        options.edge_ratios.insert(e.edge_id, e.governing_ratio);
                    }
                }
            }
            let svg = render_isometric_svg(&network, &options);
            ok_json(&json!({
                "svg": svg,
                "sheetWidthMm": piping_interop::isometric::SHEET_WIDTH,
                "sheetHeightMm": piping_interop::isometric::SHEET_HEIGHT,
                "options": options,
            }))
        }
        Command::GenerateBom { network } => {
            let bom = generate_bom(&network);
            let csv = render_bom_csv(&bom);
            let markdown = render_bom_markdown(&bom);
            ok_json(&json!({
                "bom": bom,
                "csv": csv,
                "markdown": markdown,
            }))
        }
        Command::RouteManifold3d { request } => match route_manifold_3d(&request) {
            Ok(res) => {
                let report = render_markdown_report(&res.network, &res.evaluation);
                ok_json(&json!({
                    "result": res,
                    "report": report,
                }))
            }
            Err(message) => CommandResponse::Error {
                message,
                details: None,
            },
        },
        Command::DesignSpringHangers {
            network,
            hanger_nodes,
            options,
            max_variability,
        } => {
            let opts = options.unwrap_or_default();
            let max_var = max_variability.unwrap_or(MAX_VARIABILITY);
            match design_spring_hangers(&network, &hanger_nodes, &opts, max_var) {
                Ok(res) => ok_with_provenance(&res, provenance_spring_hanger()),
                Err(message) => CommandResponse::Error {
                    message,
                    details: None,
                },
            }
        }
        Command::SolveSeismicAsce7 {
            network,
            condition_index,
            spec,
            direction_xy,
            options,
        } => {
            let cond = match resolve_condition(&network, condition_index) {
                Ok(c) => c,
                Err(err) => return err,
            };
            let opts = options.unwrap_or_default();
            match solve_asce7_seismic(&network, &cond, &spec, direction_xy, &opts) {
                Ok(res) => ok_with_provenance(&res, provenance_asce7_seismic()),
                Err(message) => CommandResponse::Error {
                    message,
                    details: None,
                },
            }
        }
        Command::SolveWindAsce7 {
            network,
            condition_index,
            spec,
            options,
        } => {
            let cond = match resolve_condition(&network, condition_index) {
                Ok(c) => c,
                Err(err) => return err,
            };
            let opts = options.unwrap_or_default();
            match solve_asce7_wind(&network, &cond, &spec, &opts) {
                Ok(res) => ok_with_provenance(&res, provenance_asce7_wind()),
                Err(message) => CommandResponse::Error {
                    message,
                    details: None,
                },
            }
        }
        Command::SolveSlugOccasional {
            network,
            condition_index,
            spec,
            options,
        } => {
            let cond = match resolve_condition(&network, condition_index) {
                Ok(c) => c,
                Err(err) => return err,
            };
            let opts = options.unwrap_or_default();
            match solve_slug_occasional(&network, &cond, &spec, &opts) {
                Ok(res) => ok_with_provenance(&res, provenance_occasional()),
                Err(message) => CommandResponse::Error {
                    message,
                    details: None,
                },
            }
        }
        Command::SolveModal { network, options } => match solve_modal_piping(&network, &options) {
            Ok(res) => ok_with_provenance(&res, provenance_dynamics()),
            Err(message) => CommandResponse::Error {
                message,
                details: None,
            },
        },
        Command::SolveResponseSpectrum {
            network,
            modal_options,
            spectrum,
        } => match solve_response_spectrum(&network, &modal_options, &spectrum) {
            Ok(res) => ok_with_provenance(&res, provenance_dynamics()),
            Err(message) => CommandResponse::Error {
                message,
                details: None,
            },
        },
        Command::AuditStress { network, options } => match solve_stress(&network, &options) {
            Ok(stress) => {
                let audit = audit_stress_result(&network, &stress, &options);
                ok_json(&json!({
                    "audit": audit,
                    "stress": stress,
                }))
            }
            Err(message) => CommandResponse::Error {
                message,
                details: None,
            },
        },
        Command::EvaluateExpansionJoints {
            network,
            specs,
            displacements,
            forces,
            pressure_pa,
            case_id,
        } => {
            let p_pa = pressure_pa.unwrap_or_else(|| {
                network
                    .conditions
                    .first()
                    .map(|c| c.pressure_pa)
                    .unwrap_or(0.0)
            });
            let cid = case_id.unwrap_or_else(|| "OPE".to_string());
            let report =
                evaluate_expansion_joints(&network, &specs, &displacements, &forces, p_pa, &cid);
            ok_with_provenance(&report, provenance_ejma())
        }
    }
}

fn resolve_condition(
    network: &PipingNetwork,
    condition_index: Option<usize>,
) -> Result<OperatingCondition, CommandResponse> {
    if network.conditions.is_empty() {
        if let Some(idx) = condition_index {
            if idx > 0 {
                return Err(CommandResponse::Error {
                    message: format!(
                        "conditionIndex {idx} out of range (network has 0 operating conditions)."
                    ),
                    details: None,
                });
            }
        }
        Ok(OperatingCondition {
            id: "DEFAULT".into(),
            name: "Ambient".into(),
            temperature_c: network.install_temperature_c,
            pressure_pa: 0.0,
            cycles: 7_000,
        })
    } else {
        let idx = condition_index.unwrap_or(0);
        network.conditions.get(idx).cloned().ok_or_else(|| CommandResponse::Error {
            message: format!(
                "conditionIndex {idx} out of range (network has {} operating condition(s)).",
                network.conditions.len()
            ),
            details: None,
        })
    }
}

/// Parse a JSON command string, execute it, and return the serialized JSON `CommandResponse`.
pub fn execute_json(raw: &str) -> String {
    let response = match serde_json::from_str::<Command>(raw) {
        Ok(cmd) => execute(cmd),
        Err(err) => CommandResponse::Error {
            message: format!("Invalid command JSON: {err}"),
            details: None,
        },
    };
    serde_json::to_string_pretty(&response).unwrap_or_else(|err| {
        format!(
            "{{\"status\":\"error\",\"message\":\"Failed to serialize response: {}\"}}",
            err
        )
    })
}

fn ok_json<T: Serialize>(value: &T) -> CommandResponse {
    match serde_json::to_value(value) {
        Ok(data) => CommandResponse::Ok { data },
        Err(err) => CommandResponse::Error {
            message: format!("Failed to serialize command result: {err}"),
            details: None,
        },
    }
}

fn ok_with_provenance<T: Serialize>(value: &T, provenance: CodeProvenance) -> CommandResponse {
    match (serde_json::to_value(value), serde_json::to_value(provenance)) {
        (Ok(Value::Object(mut map)), Ok(prov_val)) => {
            map.insert("provenance".into(), prov_val);
            CommandResponse::Ok {
                data: Value::Object(map),
            }
        }
        (Ok(data), Ok(prov_val)) => CommandResponse::Ok {
            data: json!({
                "result": data,
                "provenance": prov_val,
            }),
        },
        (Err(err), _) | (_, Err(err)) => CommandResponse::Error {
            message: format!("Failed to serialize command result: {err}"),
            details: None,
        },
    }
}

fn from_result<T: Serialize>(res: Result<T, String>) -> CommandResponse {
    match res {
        Ok(val) => ok_json(&val),
        Err(message) => CommandResponse::Error {
            message,
            details: None,
        },
    }
}
