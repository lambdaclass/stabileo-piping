use piping_ir::fittings::fitting_catalog;
use piping_ir::fluids::{fluid_catalog, FluidModel};
use piping_ir::pumps::pump_catalog;
use dedaliano_engine::types::{Displacement3D, ElementForces3D};
use piping_hydraulics::{analyze_surge, solve_hydraulics, HydraulicOptions, SurgeEvent, SurgeOptions};
use piping_interop::{
    export_cii, export_pcf, generate_bom, import_cii, import_pcf, render_bom_csv, render_bom_markdown,
    isometric::render_isometric_svg_with_scope, IsometricSheetOptions,
};
use piping_interop::caesar_xml::{import_caesar_input_xml_with, CaesarXmlOptions};
use piping_interop::CiiExportOptions;
use piping_ir::{validate_network, EdgeId, NodeId, OperatingCondition, PipingNetwork, Vec3};
use piping_optimize::{
    evaluate_coupled, optimize_diameters, optimize_supports, optimize_supports_exact, ExactSupportOptions, place_supports_for_spans,
    relieve_pump_nozzle_loads, SupportOptimizationOptions,
    route_manifold_3d, route_pipe_3d, size_expansion_loop, CoupledConstraints, ManifoldRequest,
    RouteRequest,
};
use piping_stress::api610::{check_api610, Api610NozzleInput};
use piping_stress::cirsoc::{
    solve_cirsoc_response_spectrum, solve_cirsoc_response_spectrum_occasional, solve_cirsoc_seismic, solve_cirsoc_wind, CirsocSeismicSite,
    CirsocSeismicSpec, CirsocWindSpec,
};
use piping_stress::diagnostics::audit_stress_result;
use piping_stress::dynamics::{
    solve_modal_piping, solve_response_spectrum, solve_response_spectrum_occasional,
    ModalCombinationRule, ModalOptions,
    ResponseSpectrumSpec,
};
use piping_stress::flange_design::contact::{review_flange_contact, ContactInput};
use piping_stress::flange_design::{check_flange_design, review_flanges, FlangeDesignInput, FlangeLocation, FlangeSpec};
use piping_stress::flanges::{
    b165_pressure_rating_kpa, equivalent_pressure_kpa, total_equivalent_pressure_kpa, FlangeClass,
    FlangeMaterialGroup,
};
use piping_stress::joints::{evaluate_expansion_joints, ExpansionJointSpec};
use piping_stress::nozzles::{check_vessel_nozzles, VesselNozzleSpec};
use piping_stress::occasional::{
    recommended_hydrotest_pressure_pa, solve_asce7_seismic, solve_asce7_wind, solve_hydrotest,
    solve_occasional, solve_slug_occasional, Asce7SeismicSpec, Asce7WindSpec, OccasionalLoadCase,
    SlugSpec,
};
use piping_stress::springs::{
    choose_spring, constant_hanger, max_rate_for, size_spring, standard_spring_catalog,
    SpringSizing, MAX_VARIABILITY,
};
use piping_stress::stabileo_export::{stabileo_export, StabileoExportOptions};
use piping_stress::support_loads::{
    support_load_envelope, support_load_sheet, SupportLoadSheet, SupportLoadSheetOptions,
};
use piping_stress::tees::{branch_factors, BranchSpec, PipeDims, TeeLimit};
use piping_stress::{design_spring_hangers, solve_stress, StressOptions};
use piping_thermal::{solve_thermal, ThermalOptions};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::examples::{epanet_loop_example, pump_to_vessel_example};
use crate::clauses::{element_checks, ReportExtras};
use crate::html::render_html_report;
use crate::report::{render_markdown_report, render_markdown_report_with, render_vessel_nozzle_markdown};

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
    /// Browse fluid models, fittings and illustrative pump curves.
    HydraulicCatalogs,
    /// List the built-in pipe materials with their allowable-stress data.
    MaterialCatalog,
    /// Face-to-face length (ASME B16.10) and tabulated mass of a flanged valve.
    LookupValve {
        #[serde(rename = "valveType")]
        valve_type: piping_ir::catalog::ValveType,
        #[serde(rename = "pressureClass")]
        pressure_class: u16,
        dn: u32,
    },
    /// Evaluate a liquid model at the given temperature and absolute pressure.
    EvaluateFluidProperties {
        model: FluidModel,
        #[serde(rename = "temperatureC")]
        temperature_c: f64,
        #[serde(rename = "pressureAbsPa")]
        pressure_abs_pa: f64,
    },
    /// Run steady-state hydraulic network analysis (heads, pressures, flows, velocities, pump NPSH).
    SolveHydraulics {
        network: PipingNetwork,
        #[serde(default)]
        options: HydraulicOptions,
    },
    /// Water hammer transient (method of characteristics) from the steady hydraulic state.
    AnalyzeSurge {
        network: PipingNetwork,
        event: SurgeEvent,
        #[serde(default)]
        options: SurgeOptions,
        #[serde(rename = "hydraulicOptions", alias = "hydraulic_options", default)]
        hydraulic_options: HydraulicOptions,
        /// When given, the peak leg forces are applied to the pipe as an ASME B31.3
        /// occasional load case.
        #[serde(default)]
        stress: Option<SurgeStressCheck>,
    },
    /// Steady two-phase gas–liquid pressure drop (Beggs & Brill with Payne corrections, or
    /// homogeneous) along explicit segments or along a path of pipe edges of a network.
    AnalyzeMultiphase {
        #[serde(default)]
        network: Option<PipingNetwork>,
        /// Ordered pipe edges in the flow direction (with `network`).
        #[serde(default)]
        path: Vec<EdgeId>,
        /// Explicit segments (without `network`).
        #[serde(default)]
        segments: Vec<piping_hydraulics::multiphase::MultiphaseSegment>,
        fluid: piping_hydraulics::multiphase::TwoPhaseFluid,
        rates: piping_hydraulics::multiphase::PhaseFlowRates,
        #[serde(rename = "inletPressurePa", alias = "inlet_pressure_pa")]
        inlet_pressure_pa: f64,
        #[serde(default)]
        options: piping_hydraulics::multiphase::MultiphaseOptions,
    },
    /// Run 3D linear-elastic ASME B31.3 piping stress analysis (sustained SL, expansion SE/SA, support reactions).
    SolveStress {
        network: PipingNetwork,
        #[serde(default, rename = "bilinearBackbone")]
        bilinear_backbone: bool,
        #[serde(default)]
        options: StressOptions,
    },
    /// Signed local member actions for one edge and operating condition.
    MemberDiagram {
        network: PipingNetwork,
        #[serde(rename = "conditionId")]
        condition_id: String,
        #[serde(rename = "edgeId")]
        edge_id: usize,
    },
    /// Quasi-static SUS to OPE and back, with stop slip and contact history. Linear geometry. No design verdict.
    ReviewLoadPath {
        network: PipingNetwork,
        #[serde(rename = "conditionId")]
        condition_id: String,
        #[serde(rename = "stepsPerLeg")]
        steps_per_leg: usize,
        cycles: usize,
    },
    /// Pressure-only cycle with contact memory and nominal pipe stresses. No design verdict.
    ReviewPressureCycle {
        network: PipingNetwork,
        #[serde(rename = "fromCondition")]
        from_condition: String,
        #[serde(rename = "toCondition")]
        to_condition: String,
        #[serde(rename = "stepsPerLeg")]
        steps_per_leg: usize,
        cycles: usize,
        #[serde(default, rename = "bendOpenings")]
        bend_openings: Vec<piping_stress::pressure_cycle::BendOpening>,
        #[serde(default, rename = "wallContact")]
        wall_contact: bool,
        #[serde(default, rename = "wallTeeModel")]
        wall_tee_model: Option<piping_stress::pressure_cycle::WallTeeModel>,
    },
    /// Structural-only comparison of global and directional tee springs for one condition.
    ReviewTeeDirection {
        network: PipingNetwork,
        #[serde(default, rename = "conditionId")]
        condition_id: Option<String>,
        #[serde(default)]
        options: piping_stress::tee_direction::Options,
    },
    /// Diagnostic only. Compare declared welding tees against the historical Tutorial A convention.
    CompareWeldingTees {
        network: PipingNetwork,
        #[serde(rename = "conditionId")]
        condition_id: String,
    },
    /// Bidirectional pipe/rack equilibrium at anchors, rests, guides, stops and springs with optional Coulomb cycles. Diagnostic only.
    ReviewRackCoupling {
        network: PipingNetwork,
        #[serde(rename = "conditionId")]
        condition_id: String,
        study: Box<piping_stress::rack_coupling::RackStudy>,
        /// Optional rack P-Delta feedback on the linear pipe. Off by default.
        #[serde(rename = "rackSecondOrder", default, skip_serializing_if = "std::ops::Not::not")]
        rack_second_order: bool,
    },
    /// Mechanical 3D frame displacement review. Reject extended options explicitly.
    ReviewLargeRotation {
        network: PipingNetwork,
        #[serde(rename = "conditionId")]
        condition_id: String,
        increments: usize,
        divisions: usize,
        #[serde(default, rename = "enableBourdon")]
        enable_bourdon: bool,
        #[serde(default, rename = "enableContact")]
        enable_contact: bool,
        #[serde(default, rename = "meshOnly")]
        mesh_only: bool,
        #[serde(default, rename = "enableRevolute")]
        enable_revolute: bool,
        #[serde(default, rename = "curvedTrial")]
        curved_trial: bool,
        #[serde(default, rename = "bilateralGuideNodes")]
        bilateral_guide_nodes: Vec<NodeId>,
        #[serde(default, rename = "plainJunctionNode")]
        plain_junction_node: Option<NodeId>,
        #[serde(default, rename = "bendK90degNote3")]
        bend_k_90deg_note3: bool,
        #[serde(default, rename = "rotationVectorStops")]
        rotation_vector_stops: bool,
        #[serde(default, rename = "pinMidpointToleranceMm")]
        pin_midpoint_tolerance_mm: Option<f64>,
    },
    /// Check the line against a pipeline code (ASME B31.4 liquids, ASME B31.8 gas).
    CheckPipelineCode {
        network: PipingNetwork,
        pipeline: piping_stress::pipeline_codes::PipelineCheckOptions,
        #[serde(default)]
        options: StressOptions,
        /// Occasional load cases (wind, earthquake, thrust) checked with the pipeline limits.
        #[serde(default)]
        occasional: Vec<OccasionalLoadCase>,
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
    /// Optimize the support layout: repair failures by adding supports, then remove or
    /// downgrade supports while the coupled evaluation stays as good.
    OptimizeSupports {
        network: PipingNetwork,
        #[serde(default)]
        constraints: CoupledConstraints,
        #[serde(default)]
        options: SupportOptimizationOptions,
    },
    /// Proven-optimal rests for the linear sustained case (mixed-integer SOCP).
    OptimizeSupportsExact {
        network: PipingNetwork,
        #[serde(default)]
        constraints: CoupledConstraints,
        #[serde(default)]
        options: ExactSupportOptions,
    },
    /// Add rest supports next to the pumps until their API 610 nozzle loads pass.
    RelievePumpNozzles {
        network: PipingNetwork,
        #[serde(default)]
        constraints: CoupledConstraints,
        #[serde(rename = "maxRests", alias = "max_rests", default = "default_max_relief_rests")]
        max_rests: usize,
    },
    /// Insert and size a 3D thermal expansion loop on `edge_id` offset in direction `side`.
    SizeExpansionLoop {
        network: PipingNetwork,
        #[serde(rename = "edgeId", alias = "edge_id")]
        edge_id: EdgeId,
        side: Vec3,
        #[serde(default)]
        constraints: CoupledConstraints,
    },
    /// Run coupled evaluation and generate a complete Markdown engineering calculation report
    /// (and the same report as printable HTML), with the per-element code compliance table.
    /// Optional occasional load cases and a hydrotest pressure add their checks to that table.
    GenerateReport {
        network: PipingNetwork,
        #[serde(default)]
        constraints: CoupledConstraints,
        /// ASME B31.3 §302.3.6 occasional load cases to check and report.
        #[serde(default)]
        occasional: Vec<OccasionalLoadCase>,
        /// Operating condition of the occasional cases (zero-based, default 0).
        #[serde(default, rename = "conditionIndex", alias = "condition_index")]
        condition_index: Option<usize>,
        /// Hydrostatic test pressure to check and report (Pa).
        #[serde(default, rename = "hydrotestPressurePa", alias = "hydrotest_pressure_pa")]
        hydrotest_pressure_pa: Option<f64>,
    },
    /// Import an ISOGEN / Plant 3D / SmartPlant Piping Component File (PCF) into `PipingNetwork` IR.
    ImportPcf { content: String },
    /// Import a CAESAR II neutral file (`.cii`) into `PipingNetwork` IR.
    ImportCii { content: String },
    /// Import a CAESAR II XML input export into `PipingNetwork` IR.
    ImportCaesarXml {
        content: String,
        /// Read elements matching ASME B16.9 Table 11 reducer lengths as reducers (off by default).
        #[serde(default, rename = "inferB169Reducers", alias = "infer_b169_reducers")]
        infer_b169_reducers: bool,
        #[serde(default, rename = "reducerElements", alias = "reducer_elements")]
        reducer_elements: Vec<[usize; 2]>,
    },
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
    /// ASME B31.3 §319.4.1(c) empirical flexibility screen, eq. (16), per operating condition.
    ScreenFlexibilityEq16 {
        network: PipingNetwork,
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
    /// Support load sheet by load category (Do, De, Dt, So, Af, Ff, W, E) for the structural
    /// design of pipe racks, with the same loads as a Stabileo model-code fragment.
    SupportLoadSheet {
        network: PipingNetwork,
        #[serde(default, rename = "conditionIndex", alias = "condition_index")]
        condition_index: Option<usize>,
        #[serde(default)]
        options: Option<StressOptions>,
        #[serde(default, rename = "sheetOptions", alias = "sheet_options")]
        sheet_options: SupportLoadSheetOptions,
        /// Subtracted from the support coordinates written to the Stabileo fragment (m): the
        /// same as `stabileoExport.placement.originM`, kept for the first form of the command.
        #[serde(default, rename = "stabileoOriginM", alias = "stabileo_origin_m")]
        stabileo_origin_m: Option<Vec3>,
        /// Placement of the supports in the structural model and, optionally, the structural
        /// model to attach them to. With it the response carries `stabileoExport`.
        #[serde(default, rename = "stabileoExport", alias = "stabileo_export")]
        stabileo_export: Option<StabileoExportOptions>,
    },
    /// Stabileo model code of a support load sheet already computed (`supportLoadSheet`), placed
    /// in the structural model and attached to its nodes and members. No solve.
    ExportStabileoLoads {
        sheet: Box<SupportLoadSheet>,
        #[serde(default)]
        options: StabileoExportOptions,
    },
    /// Support loads enveloped over support load sheets already computed (`supportLoadSheet`),
    /// one per operating condition of the same network. No solve.
    SupportLoadEnvelope { sheets: Vec<SupportLoadSheet> },
    ReviewFlangeContact { input: ContactInput },
    /// Screen declared pipe-end cuts in all operating conditions.
    ReviewFlanges {
        network: PipingNetwork,
        flanges: Vec<FlangeSpec>,
        #[serde(default)]
        options: StressOptions,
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
    /// Check a bolted flange at design pressure and optionally at a solved piping cut.
    CheckFlangeDesign {
        input: FlangeDesignInput,
        network: Option<PipingNetwork>,
        location: Option<FlangeLocation>,
        #[serde(default)]
        options: StressOptions,
    },
    /// Isolated vertical in-line review for a declared pair of side nozzles.
    ReviewVerticalPump { input: piping_stress::api610::vertical::Input },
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
    /// Check the vessel shell around radial nozzles declared at network nodes: ASME VIII-2 Part 5
    /// elastic stress classification on a shell FE model, with the loads from the stress solve.
    CheckVesselNozzles {
        network: PipingNetwork,
        nozzles: Vec<VesselNozzleSpec>,
        #[serde(default)]
        options: StressOptions,
        #[serde(default, rename = "applyFlexibility", alias = "apply_flexibility")]
        apply_flexibility: bool,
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
    /// Export a structural model to CAESAR II neutral text.
    ExportCii {
        network: PipingNetwork,
        #[serde(default)]
        options: CiiExportOptions,
    },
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
    /// Check ductile piping as a Chapter 10 nonstructural component.
    SolveCirsocSeismic {
        network: PipingNetwork,
        #[serde(default, rename = "conditionIndex")]
        condition_index: Option<usize>,
        spec: CirsocSeismicSpec,
        #[serde(default = "default_dir_xy", rename = "directionXy")]
        direction_xy: [f64; 2],
        #[serde(default)]
        options: Option<StressOptions>,
    },
    /// Check exposed circular piping under CIRSOC 102-2025 wind.
    SolveCirsocWind {
        network: PipingNetwork,
        #[serde(default, rename = "conditionIndex")]
        condition_index: Option<usize>,
        spec: CirsocWindSpec,
        #[serde(default)]
        options: Option<StressOptions>,
    },
    /// Run horizontal piping response to the CIRSOC 103-I elastic ground spectrum.
    SolveCirsocResponseSpectrum {
        network: PipingNetwork,
        site: CirsocSeismicSite,
        #[serde(default, rename = "modalOptions")]
        modal_options: ModalOptions,
        #[serde(default = "default_dir_xy", rename = "directionXy")]
        direction_xy: [f64; 2],
        #[serde(default, rename = "combinationRule")]
        combination_rule: ModalCombinationRule,
        /// Also take the spectrum as a B31.3 occasional case (member forces, reactions,
        /// S_L + S_occ check) at `conditionIndex`.
        #[serde(default, rename = "occasionalCheck")]
        occasional_check: bool,
        #[serde(default, rename = "conditionIndex")]
        condition_index: Option<usize>,
        #[serde(default)]
        options: Option<StressOptions>,
        #[serde(default = "default_occasional_k", rename = "kFactor")]
        k_factor: f64,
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
    /// Response spectrum as an occasional load case: member forces, support reactions and the
    /// ASME B31.3 §302.3.6 check of S_L + S_occ.
    SolveResponseSpectrumOccasional {
        network: PipingNetwork,
        #[serde(default, rename = "conditionIndex", alias = "condition_index")]
        condition_index: Option<usize>,
        #[serde(default, rename = "modalOptions", alias = "modal_options")]
        modal_options: ModalOptions,
        spectrum: ResponseSpectrumSpec,
        #[serde(default)]
        options: Option<StressOptions>,
        #[serde(default = "default_occasional_k", rename = "kFactor", alias = "k_factor")]
        k_factor: f64,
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

fn provenance_pipeline(code: piping_stress::pipeline_codes::PipelineCode) -> CodeProvenance {
    use piping_stress::pipeline_codes::PipelineCode;
    match code {
        PipelineCode::B31_4 => CodeProvenance {
            standard: "ASME B31.4".into(),
            edition: "2012".into(),
            clause: "§401.2.1, §401.3, §402.3, §§402.5–402.7, §403.2.1, Table 403.3.1-1, §403.3.2".into(),
            scope: "Onshore liquid pipeline pipe edges. Pressure design uses F·E·SMYS and checks the wall available after corrosion allowance. Restrained longitudinal, thermal expansion and combined stress (including torsion) are limited to 0.90·SMYS. Unrestrained longitudinal stress is limited to 0.75·SMYS, or 0.80·SMYS with occasional loads. Unrestrained expansion checks include ranges between operating conditions and use the cycle factor and sustained longitudinal stress.".into(),
            exclusions: vec![
                "Provide the pipe specification, weld joint factor, design pressure and design temperature. The selected restraint applies to the whole line.".into(),
                "The checks cover straight-pipe pressure containment and beam stresses. Bends and other component pressure design, crossings, external-pressure collapse, buckling, soil interaction, transient overpressure and offshore or slurry rules require separate assessment.".into(),
            ],
        },
        PipelineCode::B31_8 { .. } => CodeProvenance {
            standard: "ASME B31.8".into(),
            edition: "2014".into(),
            clause: "§805.2.3, §§833.1–833.4, §833.6, §833.8, §§841.1.1 and 841.1.6–841.1.8 with their tables".into(),
            scope: "Onshore steel gas pipeline pipe edges. Pressure design uses the nominal wall and F·E·T·SMYS. Restrained longitudinal stress is limited to 0.90·S·T and straight-pipe biaxial stress to k·S·T. Unrestrained longitudinal stress is limited to 0.75·S·T and the flexibility check includes ranges between operating conditions, equivalent cycles, and separate cold and hot temperature factors.".into(),
            exclusions: vec![
                "Select the location class, any lower governing facility factor from Table 841.1.6-2, and the weld joint factor for the specified pipe. The selected restraint applies to the whole line.".into(),
                "Mill test pressure, fracture control, minimum wall for nonpressure loads, strain-based design, buckling, local stresses, and existing corrosion require separate assessment.".into(),
            ],
        },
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

fn provenance_eq16() -> CodeProvenance {
    CodeProvenance {
        standard: "ASME B31.3".into(),
        edition: "2022".into(),
        clause: "§319.4.1(c), eq. (16), footnote 8".into(),
        scope: "Empirical flexibility screen D·y/(L − U)² ≤ K1 = 208 000·S_A/E_a (S_A by eq. (1a)) for a line of uniform size and one material between two anchors with no intermediate restraints, branches or free ends. y is the free thermal growth between the anchors along the line plus their relative movement; L is the centreline developed length with bends as arcs.".into(),
        exclusions: vec![
            "The service-record and comparison exemptions of §319.4.1(a) and (b) are judgements the program cannot make.".into(),
            "Footnote 8: no general proof that eq. (16) is accurate or conservative; not applicable under severe cyclic conditions (the model does not record the service); no assurance on terminal reactions.".into(),
        ],
    }
}

fn provenance_hydrotest() -> CodeProvenance {
    CodeProvenance {
        standard: "ASME B31.3".into(),
        edition: "2022".into(),
        clause: "§302.3.5 / §345.2.1(a) / §345.4.2 (Hydrostatic Leak Test)".into(),
        scope: "Ambient water-filled cold sustained longitudinal stress screen (S_L_hydro <= 0.90 * Sy, a conservative project limit) and Barlow circumferential hoop stress check (P_T * D / (2 t_min) <= Sy, §345.2.1(a)) on the minimum wall of new uncorroded pipe (nominal less mill tolerance), with automatic B31.3-2022 §345.4.2 minimum test pressure P_T = 1.5 * P * max(S_T / S, 1) when omitted.".into(),
        exclusions: vec![
            "An ignored bend holds all longitudinal checks. Unverified junction factors hold the incident runs. The hoop ratio is independent of both.".into(),
            "Pneumatic test rules (§345.5), hydrostatic elevation head variation across tall risers, and spring-hanger travel-stop pinning verification are excluded.".into(),
        ],
    }
}

fn provenance_support_loads() -> CodeProvenance {
    CodeProvenance {
        standard: "Pipe rack load categories in the style of PIP STC01015, as described by Drake & Walter (AISC Engineering Journal, 4th quarter 2010)".into(),
        edition: "Categories only; no PIP clause verified against its text".into(),
        clause: "Do, De, Dt (dead: operating, empty, test), Af (anchor/guide: thermal and pressure), Ff (friction), W, E".into(),
        scope: "Raw support reactions of the 3D piping model by load category, each a solve of the same compiled model with the stress check's contact algorithm in a stated support state (see each case's method). Loads are given as exerted by the pipe on the support, global axes Z up, kN and kN·m. ASME B31.3 §319.5.1 reaction scaling is not applied.".into(),
        exclusions: vec![
            "With one-way or friction supports the categories are not strictly superposable; closureResidual shows where Do + So + Af + Ff differs from the operating solve.".into(),
            "Load combinations and the friction rules of the structural code (e.g. the reduced friction share in pipe rack design) are left to the structural engineer.".into(),
            "Wind and seismic come only from the occasional cases passed in, solved with linear bilateral supports. Spring hangers are not locked for the test case.".into(),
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

fn provenance_flange_contact() -> CodeProvenance {
    CodeProvenance {
        standard: "Rigid flange contact diagnostic".into(),
        edition: "1.2".into(),
        clause: "Discrete axial and bending equilibrium".into(),
        scope: "Identical preloaded studs and elastic gasket sectors under one simultaneous local load. Angles start at +Y towards +Z with a half pitch offset. Pressure thrust acts inside G.".into(),
        exclusions: vec!["No code or leakage verdict. Excludes flange flexibility, torsion, shear, thermal mismatch, nonlinear gasket properties and preload scatter.".into()],
    }
}

fn flange_contact_tool() -> Value {
    let positive = json!({"type":"number","exclusiveMinimum":0});
    json!({
        "name":"reviewFlangeContact",
        "description":"Estimate stud tension and gasket compression for one simultaneous local cut. Enter retained preload per stud, stiffness per stud and gasket stiffness per unit area. Axial kN positive in tension excludes pressure thrust. Supply [My,Mz] from reviewFlanges. Diagnostic only.",
        "provenance":provenance_flange_contact(),
        "inputSchema":{"type":"object","required":["command","input"],"properties":{
            "command":{"type":"string","const":"reviewFlangeContact"},
            "input":{"type":"object","additionalProperties":false,
                "required":["studCount","boltCircleMm","gasketIdMm","gasketOdMm","gasketDiameterMm","preloadKn","studStiffnessKnMm","gasketStiffnessMpaMm","pressureKpa","axialKn","localBendingKnm"],
                "properties":{"studCount":{"type":"integer","minimum":3,"maximum":128},
                    "boltCircleMm":positive,"gasketIdMm":positive,"gasketOdMm":positive,"gasketDiameterMm":positive,
                    "preloadKn":positive,"studStiffnessKnMm":positive,"gasketStiffnessMpaMm":positive,
                    "pressureKpa":{"type":"number","minimum":0},"axialKn":{"type":"number"},
                    "localBendingKnm":{"type":"array","minItems":2,"maxItems":2,"items":{"type":"number"}}}
            }
        }}
    })
}

fn provenance_flange_design() -> CodeProvenance {
    CodeProvenance {
        standard: "ASME BPVC VIII-1 Mandatory Appendix 2 and ASME PCC-1 Appendix O".into(),
        edition: "BPVC 2015 / PCC-1 2010".into(),
        clause: "2-3, 2-5 through 2-8 and 2-14; PCC-1 O-4.2".into(),
        scope: "Circular steel integral weld-neck or loose hub flange with an inside-bolt-circle, non-self-energizing ring gasket. Checks bolt area, flange stresses and rigidity, and optionally the assembly bolt stress. Modeled SUS and OPE section loads use the Kellogg pressure approximation for Appendix 2.".into(),
        exclusions: vec![
            "Geometry classification, weld and lap shear, external pressure, and occasional or dynamic piping loads require separate assessment.".into(),
            "PCC-1 requires joint-specific gasket limits and flange limit and rotation data determined separately. The operating gasket check uses the maximum physical pressure. Appendix O scope assumes controlled assembly, ductile materials and sufficient gasket relaxation.".into(),
        ],
    }
}

fn flange_design_tool(network: &Value, options: &Value) -> Value {
    let positive = json!({"type": "number", "exclusiveMinimum": 0});
    let nonnegative = json!({"type": "number", "minimum": 0});
    let allowables = json!({
        "type": "object",
        "properties": {
            "flangeMpa": positive, "neckMpa": positive, "boltMpa": positive, "modulusMpa": positive
        },
        "required": ["flangeMpa", "neckMpa", "boltMpa", "modulusMpa"],
        "additionalProperties": false
    });
    let pcc1 = json!({
        "type": "object",
        "description": "Optional PCC-1 joint-component inputs. Use full effective gasket area and flange limits for this joint.",
        "properties": {
            "gasketAreaMm2": positive, "gasketIdMm": positive, "gasketTargetMpa": positive,
            "gasketMinSeatingMpa": nonnegative, "gasketMinOperatingMpa": nonnegative,
            "gasketMaxMpa": positive, "gasketMaxRotationDeg": positive,
            "gasketRetainedFraction": {"type": "number", "exclusiveMinimum": 0, "maximum": 1, "default": 0.7},
            "boltMinMpa": nonnegative, "boltMaxMpa": positive, "flangeLimitMpa": positive,
            "flangeRotationAtLimitDeg": positive,
            "flangeYield": {
                "type": "object",
                "properties": {"assemblyMpa": positive, "operatingMpa": positive},
                "required": ["assemblyMpa", "operatingMpa"], "additionalProperties": false
            },
            "nutFactor": positive, "assemblyStressMpa": nonnegative
        },
        "required": ["gasketAreaMm2", "gasketIdMm", "gasketTargetMpa", "gasketMinSeatingMpa",
            "gasketMinOperatingMpa", "gasketMaxMpa", "gasketMaxRotationDeg", "boltMinMpa", "boltMaxMpa",
            "flangeLimitMpa", "flangeRotationAtLimitDeg"],
        "additionalProperties": false
    });

    json!({
        "name": "checkFlangeDesign",
        "description": "Check Appendix 2 bolt loads, flange stresses and rigidity, plus optional PCC-1 Appendix O assembly stress. Supply a network and a node/edge cut to include SUS and OPE piping loads.",
        "provenance": provenance_flange_design(),
        "inputSchema": {
            "type": "object",
            "properties": {
                "command": {"type": "string", "const": "checkFlangeDesign"},
                "network": network,
                "options": options,
                "location": {
                    "type": "object",
                    "properties": {"nodeId": {"type": "integer", "minimum": 0}, "edgeId": {"type": "integer", "minimum": 0}},
                    "required": ["nodeId", "edgeId"], "additionalProperties": false
                },
                "input": {
                    "type": "object",
                    "properties": {
                        "designPressureMpa": nonnegative,
                        "operating": allowables,
                        "seating": allowables,
                        "pcc1": pcc1,
                        "geometry": {
                            "type": "object",
                            "description": "Corroded design dimensions, with facing allowance accounted for in the flange thickness.",
                            "properties": {
                                "flangeType": {"enum": ["integralWeldNeck", "looseHub"]},
                                "outsideDiameterMm": positive, "boreMm": positive, "boltCircleMm": positive,
                                "thicknessMm": positive, "hubSmallMm": positive, "hubLargeMm": positive, "hubLengthMm": positive
                            },
                            "required": ["flangeType", "outsideDiameterMm", "boreMm", "boltCircleMm",
                                "thicknessMm", "hubSmallMm", "hubLargeMm", "hubLengthMm"],
                            "additionalProperties": false
                        },
                        "bolts": {
                            "type": "object",
                            "properties": {
                                "count": {"type": "integer", "minimum": 2},
                                "diameterMm": positive, "holeDiameterMm": positive, "rootAreaPerBoltMm2": positive,
                                "checkSpacing": {"type": "boolean", "default": false}
                            },
                            "required": ["count", "diameterMm", "holeDiameterMm", "rootAreaPerBoltMm2"],
                            "additionalProperties": false
                        },
                        "gasket": {
                            "type": "object",
                            "properties": {
                                "contactIdMm": positive, "contactOdMm": positive,
                                "tableBasis": {"enum": ["si", "usCustomary"], "default": "si"},
                                "factors": {"oneOf": [
                                    {"type": "object", "properties": {
                                        "kind": {"const": "custom"}, "m": nonnegative, "yMpa": nonnegative},
                                     "required": ["kind", "m", "yMpa"], "additionalProperties": false},
                                    {"type": "object", "properties": {"kind": {"enum": ["flatJacketedIronOrSoftSteel",
                                        "spiralWoundCarbonSteelMineralFiber", "spiralWoundStainlessOrNickelAlloyMineralFiber"]}},
                                     "required": ["kind"], "additionalProperties": false}
                                ]},
                                "facing": {"oneOf": [
                                    {"type": "object", "properties": {"kind": {"const": "flat"}},
                                     "required": ["kind"], "additionalProperties": false},
                                    {"type": "object", "properties": {
                                        "kind": {"const": "nubbinColumnIi"}, "nubbinWidthMm": positive},
                                     "required": ["kind", "nubbinWidthMm"], "additionalProperties": false},
                                    {"type": "object", "properties": {
                                        "kind": {"const": "basicWidth"}, "basicWidthMm": positive},
                                     "required": ["kind", "basicWidthMm"], "additionalProperties": false}
                                ]}
                            },
                            "required": ["contactIdMm", "contactOdMm", "factors", "facing"],
                            "additionalProperties": false
                        }
                    },
                    "required": ["designPressureMpa", "operating", "seating", "geometry", "bolts", "gasket"],
                    "additionalProperties": false
                }
            },
            "required": ["command", "input"],
            "dependentRequired": {"network": ["location"], "location": ["network"], "options": ["network"]},
            "additionalProperties": false
        }
    })
}

/// Occasional stress check of the water hammer leg forces.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SurgeStressCheck {
    /// Dynamic load factor on the peak leg forces (2 for a suddenly applied step load).
    #[serde(default = "default_surge_dlf")]
    pub dynamic_load_factor: f64,
    /// Operating condition for the sustained part of SUS + OCC (default 0).
    #[serde(default, alias = "condition_index")]
    pub condition_index: Option<usize>,
    #[serde(default)]
    pub options: Option<StressOptions>,
    /// Compute each leg's load factor from its force history instead of the fixed
    /// `dynamicLoadFactor`: the peak response of a damped oscillator at each of the piping's
    /// natural frequencies, enveloped over the modes and never below 1.
    #[serde(default)]
    pub compute_dlf: bool,
    /// Integrate the piping's modal response to the leg thrusts in time; returned as
    /// `structuralHistory`, apart from the static check.
    #[serde(default)]
    pub time_history: bool,
    /// Return XYZ dynamic translations for the hydraulic history nodes.
    #[serde(default)]
    pub record_probe_motion: bool,
    /// Return midpoint dynamic reactions for explicitly selected support nodes.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub record_support_history: bool,
    /// Viscous dampers of the time history. Model snubbers contribute their specified axial stiffness or the rigid default.
    #[serde(default)]
    pub dampers: Vec<piping_stress::dynamics::transient::Damper>,
    /// Damping ratio of that oscillator (default 0.03).
    #[serde(default = "default_surge_damping")]
    pub damping: f64,
    /// Number of piping modes whose frequencies are used (default 20).
    #[serde(default = "default_surge_modes")]
    pub modes: usize,
}

fn default_surge_dlf() -> f64 {
    2.0
}

fn default_surge_damping() -> f64 {
    0.03
}

fn default_surge_modes() -> usize {
    20
}

/// The operating condition a stress case runs at, or an ambient one when the network has none.
fn select_condition(network: &PipingNetwork, index: Option<usize>) -> Result<OperatingCondition, String> {
    if network.conditions.is_empty() {
        return match index {
            Some(idx) if idx > 0 => Err(format!(
                "conditionIndex {idx} out of range (network has 0 operating conditions)."
            )),
            _ => Ok(OperatingCondition {
                id: "DEFAULT".into(),
                name: "Ambient".into(),
                temperature_c: network.install_temperature_c,
                pressure_pa: 0.0,
                cycles: 7_000,
            }),
        };
    }
    let idx = index.unwrap_or(0);
    network.conditions.get(idx).cloned().ok_or_else(|| {
        format!(
            "conditionIndex {idx} out of range (network has {} operating condition(s)).",
            network.conditions.len()
        )
    })
}

/// Water hammer followed, when asked, by the occasional stress check of its leg forces.
fn surge_with_stress(
    network: &PipingNetwork,
    event: &SurgeEvent,
    options: &SurgeOptions,
    hydraulic_options: &HydraulicOptions,
    stress: Option<&SurgeStressCheck>,
) -> Result<Value, String> {
    let frozen = if options.freeze_liquid {
        if let Some(check) = stress {
            let condition = select_condition(network, check.condition_index)?;
            let initial = hydraulic_options.condition_id.as_deref()
                .or_else(|| network.conditions.first().map(|c| c.id.as_str()))
                .unwrap_or("DEFAULT");
            if initial != condition.id {
                return Err("Select the same operating condition for the frozen liquid and structural loads.".into());
            }
        }
        Some(piping_hydraulics::freeze_surge_liquid(network, hydraulic_options)?)
    } else {
        if network.fluid.property_model.is_some() {
            return Err("Water hammer requires a uniform liquid. Review the operating state and enable options.freezeLiquid and hydraulicOptions.useFluidProperties.".into());
        }
        None
    };
    // All downstream solves must see exactly the same density.
    let network = frozen.as_ref().map_or(network, |(copy, _)| copy);
    if stress.is_some() && frozen.is_some() {
        for edge in &network.edges {
            if network.stress_data.sections.get(&edge.id).is_some_and(|section|
                section.fluid_density_kg_m3 != network.fluid.density_kg_m3)
            {
                return Err(format!("E{} has a different section fluid density. Review the section before requesting structural loads.", edge.id));
            }
        }
    }
    let steady = solve_hydraulics(network, hydraulic_options)?;
    let compute_dlf = stress.is_some_and(|c| c.compute_dlf);
    let mut run_options = options.clone();
    let transient = stress.filter(|c| c.time_history || !c.dampers.is_empty());
    if stress.is_some_and(|c| c.record_probe_motion) && transient.is_none() {
        return Err("recordProbeMotion requires structural time history".into());
    }
    if let Some(check) = stress.filter(|c| c.record_support_history) {
        if !check.time_history {
            return Err("recordSupportHistory requires stress.timeHistory to be true".into());
        }
        if options.history_nodes.is_empty() {
            return Err("recordSupportHistory requires explicit options.historyNodes".into());
        }
    }
    run_options.record_leg_forces |= compute_dlf || transient.is_some();
    let mut surge = if transient.is_some() {
        piping_hydraulics::surge::analyze_structural_surge(network, &steady, event, &run_options)?
    } else {
        analyze_surge(network, &steady, event, &run_options)?
    };
    let mut history = None;
    if let Some(check) = transient {
        use piping_stress::dynamics::{transient, ModalOptions};
        let legs: Vec<_> = surge.legs.iter().map(|l| transient::LegHistory {
            nodes: [l.start_node, l.end_node],
            axis: l.axis,
            thrusts: &l.end_thrusts_n,
        }).collect();
        let modal = ModalOptions {
            num_modes: check.modes,
            damping_ratio: check.damping,
            ..Default::default()
        };
        let probes = if check.record_probe_motion || check.record_support_history {
            // Keep hydraulic history intact, with one structural trace per selected node.
            let mut seen = std::collections::HashSet::new();
            surge.history.iter().map(|probe| probe.node_id).filter(|id| seen.insert(*id)).collect::<Vec<_>>()
        } else {
            Vec::new()
        };
        history = Some(transient::solve_with_recording(
            network, &select_condition(network, check.condition_index)?,
            &check.options.clone().unwrap_or_default(), &modal,
            &surge.leg_force_times_s, &legs, &check.dampers,
            if check.record_probe_motion { &probes } else { &[] },
            if check.record_support_history { &probes } else { &[] },
        )?);
    }
    // Per-leg load factors from the force histories at the piping's natural frequencies.
    struct ComputedDlf {
        factors: Vec<f64>,
        frequencies: Vec<f64>,
        mass: piping_stress::dynamics::transient::ModalMass,
        diagnostics: Option<piping_stress::dynamics::transient::ModalDiagnostics>,
        span_mesh_limited: bool,
        warnings: Vec<String>,
    }
    let mut computed = None;
    if let (true, Some(check)) = (compute_dlf, stress) {
        if !(check.damping.is_finite() && (0.0..1.0).contains(&check.damping)) {
            return Err(format!("damping must be in [0, 1), got {}", check.damping));
        }
        if check.modes == 0 {
            return Err("modes must be at least 1".into());
        }
        // This solve uses the first condition and default stress options,
        // independently of the selected occasional or transient condition.
        let options = piping_stress::dynamics::ModalOptions {
            num_modes: check.modes,
            ..Default::default()
        };
        let modal = piping_stress::dynamics::solve_modal_piping(network, &options)?;
        let freqs: Vec<f64> = modal.modes.iter().map(|m| m.frequency_hz).filter(|f| f.is_finite() && *f > 0.0).collect();
        if freqs.is_empty() {
            return Err("computeDlf: the modal analysis found no natural frequency".into());
        }
        // Modes above the extracted ones follow the force quasi-statically (factor → 1).
        let dlfs = surge
            .legs
            .iter()
            .map(|leg| {
                freqs.iter().fold(1.0_f64, |m, &f| {
                    m.max(piping_hydraulics::surge::sdof_dynamic_load_factor(
                        &surge.leg_force_times_s,
                        &leg.force_history_n,
                        f,
                        check.damping,
                    ))
                })
            })
            .collect();
        computed = Some(ComputedDlf {
            factors: dlfs,
            frequencies: freqs,
            mass: piping_stress::dynamics::transient::ModalMass {
                x: modal.cumulative_mass_ratio_x,
                y: modal.cumulative_mass_ratio_y,
                z: modal.cumulative_mass_ratio_z,
                target: options.min_mass_participation,
            },
            diagnostics: modal.modal_diagnostics,
            span_mesh_limited: modal.span_mesh_limited,
            warnings: modal.warnings,
        });
    }
    if !options.record_leg_forces {
        surge.leg_force_times_s.clear();
        for leg in &mut surge.legs {
            leg.force_history_n.clear();
            leg.end_thrusts_n.clear();
        }
    }
    if frozen.is_some() {
        surge.assumptions.push("Liquid properties stay fixed at the uniform initial state. The bulk modulus or wave speed is an independent input.".into());
    }
    let mut data = serde_json::to_value(&surge).map_err(|e| e.to_string())?;
    data["liquidBasis"] = json!({
        "source": if frozen.is_some() { "uniformOperatingState" } else { "projectConstants" },
        "densityKgM3": network.fluid.density_kg_m3,
        "dynamicViscosityPaS": network.fluid.dynamic_viscosity_pa_s,
        "vaporPressurePa": network.fluid.vapor_pressure_pa,
        "waveSpeedMS": options.wave_speed_m_s,
        "fluidBulkModulusPa": options.wave_speed_m_s.is_none().then_some(options.fluid_bulk_modulus_pa),
    });
    if let Some((_, state)) = &frozen {
        data["frozenLiquid"] = serde_json::to_value(state).map_err(|e| e.to_string())?;
    }
    if let Some(result) = history {
        data["structuralHistory"] = serde_json::to_value(result).map_err(|e| e.to_string())?;
    }
    let Some(check) = stress else {
        return Ok(data);
    };
    let dlf = check.dynamic_load_factor;
    if transient.is_some() && dlf == 0.0 && !compute_dlf {
        return Ok(data);
    }
    // With computed factors the fixed one is not used.
    if !compute_dlf && !(dlf.is_finite() && dlf > 0.0) {
        return Err(format!("dynamicLoadFactor must be positive and finite, got {dlf}"));
    }
    let cond = select_condition(network, check.condition_index)?;
    let load_case = match &computed {
        Some(ComputedDlf { factors: dlfs, .. }) => OccasionalLoadCase {
            name: format!(
                "Water hammer (computed DLF, max {:.2})",
                dlfs.iter().fold(0.0_f64, |m, d| m.max(*d))
            ),
            acceleration_g: None,
            nodal_forces_n: surge.leg_nodal_forces_scaled_n(dlfs),
            k_factor: None,
        },
        None => OccasionalLoadCase {
            name: format!("Water hammer (DLF {dlf})"),
            acceleration_g: None,
            nodal_forces_n: surge.leg_nodal_forces_n(dlf),
            k_factor: None,
        },
    };
    let mut occasional = solve_occasional(network, &cond, &load_case, &check.options.clone().unwrap_or_default())?;
    if computed.as_ref().is_some_and(|d| d.span_mesh_limited) {
        occasional.invalidate_for_mesh_limit();
    }
    if let Value::Object(map) = &mut data {
        map.insert("surgeLoadCase".into(), serde_json::to_value(&load_case).map_err(|e| e.to_string())?);
        if let Some(dlf) = &computed {
            let legs: Vec<Value> = surge
                .legs
                .iter()
                .zip(&dlf.factors)
                .map(|(leg, d)| {
                    serde_json::json!({
                        "startNode": leg.start_node,
                        "endNode": leg.end_node,
                        "peakForceN": leg.peak_force_n,
                        "dynamicLoadFactor": d,
                    })
                })
                .collect();
            map.insert(
                "dynamicLoadFactors".into(),
                serde_json::json!({
                    "legs": legs, "frequenciesHz": dlf.frequencies, "damping": check.damping,
                    "modalMass": dlf.mass,
                    "modalDiagnostics": dlf.diagnostics,
                    "modalConditionId": network.conditions.first().map(|c| &c.id),
                    "stressConditionId": cond.id,
                    "spanMeshLimited": dlf.span_mesh_limited, "warnings": dlf.warnings
                }),
            );
        }
        map.insert("occasionalStress".into(), serde_json::to_value(&occasional).map_err(|e| e.to_string())?);
        map.insert("provenanceOccasional".into(), serde_json::to_value(provenance_occasional()).map_err(|e| e.to_string())?);
    }
    Ok(data)
}

fn provenance_surge() -> CodeProvenance {
    CodeProvenance {
        standard: "ASME B31.3".into(),
        edition: "2022".into(),
        clause: "§302.2.4 (allowances for pressure variations) with the §304.1.2 eq. (3a) internal pressure rating".into(),
        scope: "Water hammer by the method of characteristics (Wylie & Streeter 1993) over the whole network: thick-wall Korteweg wave speed, quasi-steady friction calibrated to the GGA steady state, valve closure tau(t) = (1 - t/Tc)^m and pump trip behind a check valve, with zero inertia or a run-down on the rotating inertia (first-quadrant homologous laws: head α²H₀ − rQ² from the curve, torque linear in v/α between an assumed shutoff torque ratio and the rated point; validated against the rigid-column ODE pair, 0.2 % on the check valve closure time). Peak pipe pressure is compared with 1.33 x the eq. (3a) rating. Column separation is modelled with the discrete vapour cavity model (DVCM, Wylie & Streeter ch. 8; Simpson & Bergant 1994) and reported as a violation.".into(),
        exclusions: vec![
            "Unsteady friction, fluid-structure interaction, gas release (DGCM), four-quadrant pump characteristics (reverse flow and rotation; the check valve keeps the pump in the first quadrant, and the torque curve is a linear assumption, not the pump's Suter data), riser inertia and gas dissolution are not modelled (surge tanks are open standpipes with an optional symmetric orifice loss; air vessels follow p·V^n = constant; air valves admit and expel air freely, or through finite orifices with an isothermal pocket, without float dynamics). DVCM peaks after multiple cavity collapses are grid-sensitive and must be reviewed.".into(),
            "The §302.2.4 allowance also requires the owner's approval and the duration limits of (a)-(c); only the pressure magnitude is checked.".into(),
            "Structural time history projects simultaneous incremental end thrusts onto a truncated linear modal basis. Viscous dampers have a velocity deadband. Model snubbers use their specified axial stiffness or the rigid default. Verify mode count and time step for stresses, reactions and device forces. The stress estimate excludes transient hoop stress, device lock-up and two-way interaction.".into(),
            "The separate static DLF check applies all leg peaks at once. Peak signs and timing can change the governing response. The factor is either fixed (2 by default) or, with computeDlf, each leg's peak response of a damped single-degree-of-freedom oscillator to its own force history (exact piecewise-linear recurrence, Chopra §5.2), enveloped over the piping's natural frequencies and floored at 1; that is a response-spectrum bound per leg, not a coupled time-history analysis, and modal participation, support gaps and friction are not modelled.".into(),
        ],
    }
}

fn provenance_exact_supports() -> CodeProvenance {
    CodeProvenance {
        standard: "ASME B31.3".into(),
        edition: "2022".into(),
        clause: "§320.2 sustained longitudinal stress SL ≤ Sh (as in the stress check), as a second-order cone constraint".into(),
        scope: "Support placement as a mixed-integer second-order cone program over the candidate rests of the linear sustained model (weight and pressure, bilateral supports), solved by depth-first branch and bound with Clarabel relaxations; optimality of the model is proven when the search closes. Validated against exhaustive enumeration with the full linear stress solve (10 candidates, 1024 layouts).".into(),
        exclusions: vec![
            "The model has no thermal expansion, occasional loads, nozzle loads, friction, gaps or lift-off beyond requiring non-negative rest reactions; the chosen layout is checked afterwards by the full coupled evaluation, whose verdict can differ. Only rests are placed; guides, line stops and springs are not chosen.".into(),
        ],
    }
}

fn provenance_multiphase() -> CodeProvenance {
    CodeProvenance {
        standard: "Beggs & Brill (1973) / Payne et al. (1979)".into(),
        edition: "As presented in Brill & Mukherjee, Multiphase Flow in Wells, SPE Monograph 17 (1999), ch. 4".into(),
        clause: "Horizontal flow map (L1–L4), holdup with inclination correction, two-phase friction factor with the S factor; Payne holdup corrections".into(),
        scope: "Steady cocurrent gas–liquid pressure gradient (elevation, friction, acceleration) marched along straight segments; isothermal gas with constant Z or constant density. Validated against Brill & Mukherjee Example 4.7 (gradient 0.2027 vs 0.203 psi/ft).".into(),
        exclusions: vec![
            "Empirical correlation from 1–1.5 in. air/water tests: out-of-range diameter, pressure and liquid rate are flagged per segment. Fittings, changes of section, phase change, slug dynamics and heat transfer are not modelled.".into(),
        ],
    }
}

/// Segments of a path of pipe edges: bore from the catalogue, length and inclination from the
/// node positions in the flow direction (each edge oriented to continue from the previous one).
fn multiphase_segments(
    network: &PipingNetwork,
    path: &[EdgeId],
) -> Result<Vec<piping_hydraulics::multiphase::MultiphaseSegment>, String> {
    if path.is_empty() {
        return Err("analyzeMultiphase: `path` must list at least one pipe edge".into());
    }
    let mut segments = Vec::with_capacity(path.len());
    let mut at: Option<NodeId> = None;
    for (k, &id) in path.iter().enumerate() {
        let edge = network.edge(id).ok_or_else(|| format!("analyzeMultiphase: edge {id} is not in the network"))?;
        let piping_ir::EdgeKind::Pipe { dn, schedule, roughness_m, .. } = &edge.kind else {
            return Err(format!("analyzeMultiphase: edge {id} is not a pipe"));
        };
        let (from, to) = match at {
            None => match path.get(1).and_then(|&next| network.edge(next)) {
                Some(next) if edge.from == next.from || edge.from == next.to => (edge.to, edge.from),
                _ => (edge.from, edge.to),
            },
            Some(n) if n == edge.from => (edge.from, edge.to),
            Some(n) if n == edge.to => (edge.to, edge.from),
            Some(n) => return Err(format!("analyzeMultiphase: path edge {} (index {k}) does not continue from node {n}", id)),
        };
        let (a, b) = (
            network.node(from).ok_or("analyzeMultiphase: missing node")?.position,
            network.node(to).ok_or("analyzeMultiphase: missing node")?.position,
        );
        let d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let length = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
        if length <= 0.0 {
            return Err(format!("analyzeMultiphase: edge {id} has zero length"));
        }
        let dims = piping_ir::lookup_pipe(*dn, schedule)
            .ok_or_else(|| format!("analyzeMultiphase: no catalogue entry for DN{dn} sch {schedule}"))?;
        segments.push(piping_hydraulics::multiphase::MultiphaseSegment {
            diameter_m: dims.id_m,
            length_m: length,
            roughness_m: *roughness_m,
            inclination_rad: (d[2] / length).clamp(-1.0, 1.0).asin(),
        });
        at = Some(to);
    }
    Ok(segments)
}

fn vertical_provenance() -> CodeProvenance {
    CodeProvenance {
        standard: "API 610".into(),
        edition: "12th ed. (January 2021)".into(),
        clause: "§6.5, Table 5 side nozzles, Figure 21, Annex F.2 (F.6–F.8)".into(),
        scope: "One simultaneous pair of global loads on a vertical in-line OH3 or OH6 steel pump. Schedule 40 principal stresses for piping-only support.".into(),
        exclusions: vec![
            "No horizontal Annex F.1, suspended pump or vendor allowables. No network verdict.".into(),
            "Annex F requires purchaser approval. Confirm mounting and all load combinations separately.".into(),
        ],
    }
}

fn vertical_tool() -> Value {
    let vector = json!({"type":"array","minItems":3,"maxItems":3,"items":{"type":"number"}});
    let port = json!({"type":"object","additionalProperties":false,"required":["dn","forceKn","momentKnm"],
        "properties":{"dn":{"type":"integer","enum":piping_ir::STANDARD_DNS.iter().filter(|&&dn| dn<=400).collect::<Vec<_>>()},"forceKn":vector,"momentKnm":vector}});
    json!({
        "name":"reviewVerticalPump",
        "description":"Review two opposing side nozzles of a vertical in-line steel pump. Enter simultaneous global pipe-on-pump loads at the flanges in kN and kN m. Suction points outward at the stated azimuth from plant +X toward +Y. Diagnostic only.",
        "provenance":vertical_provenance(),
        "inputSchema":{"type":"object","additionalProperties":false,"required":["command","input"],
          "properties":{"command":{"type":"string","const":"reviewVerticalPump"},
          "input":{"type":"object","additionalProperties":false,
            "required":["family","mounting","steelCasing","suctionAzimuthDeg","suction","discharge"],
            "properties":{"family":{"type":"string","enum":["OH3","OH6"]},
              "mounting":{"type":"string","enum":["anchored","unanchored","pipingOnly"]},
              "steelCasing":{"type":"boolean","const":true},
              "suctionAzimuthDeg":{"type":"number","minimum":0,"exclusiveMaximum":360},
              "suction":port,"discharge":port}}}}
    })
}

fn provenance_api610() -> CodeProvenance {
    CodeProvenance {
        standard: "API 610 / ISO 13709".into(),
        edition: "12th ed. (January 2021)".into(),
        clause: "§6.5, Table 5 nozzle loads (Figures 21–25 axes) and Annex F.1.2 (a)–(c) eqs. (F.1)–(F.5)".into(),
        scope: "Horizontal centrifugal pump suction/discharge nozzle screening in right-handed pump shaft coordinates (DN <= 400), with automatic Annex F interaction and pump-center load transfer when Table 5 is exceeded and two nozzles are supplied.".into(),
        exclusions: vec![
            "Nozzles larger than DN 400 require vendor-specified allowables.".into(),
            "Acceptance under Annex F requires explicit purchaser/manufacturer approval and does not verify baseplate or pedestal grouting stiffness.".into(),
        ],
    }
}

fn provenance_vessel_nozzles() -> CodeProvenance {
    CodeProvenance {
        standard: "ASME BPVC Section VIII, Division 2".into(),
        edition: "2015".into(),
        clause: "Part 5: 5.2.2.1 (von Mises equivalent stress), 5.2.2.4 with Eq. (5.2) (S_PL), 5.5.6.1 (S_PS) and Table 5.6 (shell near a nozzle: local membrane P_L, bending Q)".into(),
        scope: "Elastic stress classification of the vessel shell around a radial nozzle on a cylinder, on a MITC4/DKT shell finite-element model with the nozzle neck rigid at the intersection. The loads are the support reactions at the nozzle node from the piping stress solve, per operating condition: SUS checks shell membrane P_L <= 1.5 S at the design pressure; OPE checks membrane plus bending P_L+P_b+Q <= 3 S at the operating pressure, as a range from the unloaded state; EXP checks P_L+P_b+Q <= 3 S for the range between SUS and OPE at constant pressure. 1.5 S and 3 S are the smaller candidates of S_PL and S_PS. Also returns the shell stiffness at the nozzle and can apply it to the stress model as a flexible support.".into(),
        exclusions: vec![
            "Not WRC 107/537 or WRC 297: those bulletins are not implemented, and the results are not comparable to them by construction.".into(),
            "Pressure enters as the membrane stress of the unpierced shell; the pressure stress concentration at the opening, reinforcement (4.5), the nozzle neck stresses, peak stresses (F), fatigue (5.5.3) and the S_y alternatives of S_PL and S_PS are not evaluated.".into(),
            "Only radial nozzles on cylindrical shells; no heads, hillside or tangential nozzles, pads or saddles. The stiffness is applied as a diagonal spring in global axes, only for nozzles whose frame is aligned with them, and without the rigid-neck offset.".into(),
        ],
    }
}

fn provenance_branch_tee() -> CodeProvenance {
    CodeProvenance {
        standard: "ASME B31J".into(),
        edition: "2017".into(),
        clause: "Table 1-1 Sketches 2.1–2.6 with General Note (b)(1) and Notes (7), (9) and (10), and Table 1-3 (Flanged-Run Stiffening)".into(),
        scope: "Run and branch in-plane, out-of-plane, and torsional flexibility factors (k >= 1.0) and stress intensification factors (i >= 1.0) for welding tees, reinforced/unreinforced fabricated tees, extruded outlets, contour inserts, and welded-on fittings, with explicit geometric validity range checks.".into(),
        exclusions: vec![
            "Outside the Note (7) limits checked here (d/D > 1, R/T > 50, r/t > 50, or t/T > 1.2 for sketches 2.1/2.4/2.5) Table 1-1 gives no factors; develop them by test or verified numerical analysis (ASME B31J Nonmandatory Appendices A and B, B31.3-2022 §319.3.6).".into(),
            "Note (7) conditions not checked: branch axis normal to within 5 deg of the run surface, run T and D kept for two run diameters each side, and Tc/T > 1.1 for sketches 2.1/2.4/2.5. The optional reductions of Notes (6), (8) and (10) (size-on-size i_ob × 0.75) are not applied.".into(),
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

fn provenance_cirsoc_seismic() -> CodeProvenance {
    CodeProvenance {
        standard: "INPRES-CIRSOC 103 Parte I & ASME B31.3".into(),
        edition: "INPRES-CIRSOC 103-I (2018) & ASME B31.3 (2022)".into(),
        clause: "§§2.2, 2.4, 2.5.2, 3.4, 3.5.2 [3.10], 3.7.4, 6.3 [6.15]–[6.16], 10.1–10.2 [10.1]–[10.4]; Tables 2.2, 3.1, 10.2 item 13; Annex A; B31.3 §302.3.6(a)".into(),
        scope: "Elevation-dependent seismic load on ductile piping. One selected horizontal direction and optional signed vertical case. ASME B31.3 combines sustained and unfactored occasional stresses against k × Sh. The CIRSOC structural combinations [3.16]–[3.18] do not provide B31.3 load factors. Wind and earthquake are separate (§3.7.4).".into(),
        exclusions: vec![
            "Host structure, Chapter 10 eligibility and differential support motion, pump equipment seismic loads, anchorage design, and nonlinear contact response.".into(),
            "SF sites and Zone 0 demands outside the implemented §2.5.2(b) height exemption require separate evaluation.".into(),
        ],
    }
}

fn provenance_cirsoc_wind() -> CodeProvenance {
    CodeProvenance {
        standard: "CIRSOC 102 & ASME B31.3".into(),
        edition: "CIRSOC 102 (2025) & ASME B31.3 (2022)".into(),
        clause: "§§1.5–1.9, 1.12, 1.13, 1.14; Fig. 1.5-1D city table; Tables 1.6-1, 1.9-1, 1.12-1, 1.13-1; (1.13-1); Annex I (I.1), Tables I.1, I.5 and I.6; B31.3 §302.3.6(a)".into(),
        scope: "Wind on exposed circular piping using Kd = 1.00 and Annex I drag at the member centroid. ASME B31.3 combines sustained and unfactored occasional stresses against k × Sh, independently of seismic action. Appendix B building combinations are outside this check.".into(),
        exclusions: vec![
            "Map interpolation, special wind-region velocity studies, span/diameter < 8, rack and equipment drag, shielding, flexible gust analysis, ice and vortex-induced vibrations.".into(),
        ],
    }
}

fn provenance_cirsoc_spectrum() -> CodeProvenance {
    CodeProvenance {
        standard: "INPRES-CIRSOC 103 Parte I".into(),
        edition: "INPRES-CIRSOC 103-I (2018)".into(),
        clause: "§3.5.1 [3.1]–[3.9] and [3.11]–[3.14]; Tables 2.2, 3.1 and 3.2; Annex A".into(),
        scope: "Horizontal elastic ground spectrum directly sampled at pipe modal periods. Reports piping modal accelerations, base shears and displacements with CQC or SRSS. With occasionalCheck, member forces and support reactions combined by the same rule and the ASME B31.3-2022 §302.3.6(a)(1) check S_L + S_occ ≤ k·S_h with the unfactored spectrum.".into(),
        exclusions: vec![
            "Floor response spectra, host-structure γr/R and Chapter 7 design checks, differential support motion and vertical spectra.".into(),
            "The occasional check adds no missing-mass term; the modal mass participation along the excitation must be checked.".into(),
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

fn default_occasional_k() -> f64 {
    1.33
}

fn provenance_spectrum_occasional() -> CodeProvenance {
    CodeProvenance {
        standard: "ASME B31.3 with modal response-spectrum analysis".into(),
        edition: "B31.3-2022; CQC per Der Kiureghian (1981)".into(),
        clause: "§302.3.6(a)(1) S_L + S_occ ≤ 1.33·S_h, S_L per §302.3.5(c)/(d), S_occ by the §320.2 equations".into(),
        scope: "Each mode's peak response is the static solution under its equivalent inertia load Γ·S_a·M·φ; member end forces, support reactions and displacements are combined per component by CQC or SRSS (magnitudes). S_occ uses the combined N, M_t, M_y, M_z at each element end with the B31.3 sustained SIF index; combined reactions add the spectral magnitude in the sense of the sustained reaction.".into(),
        exclusions: vec![
            "No missing-mass (residual rigid) correction: the response of modes not solved is dropped, so the modal mass participation along the excitation must be checked (the 90% check of the modal summary).".into(),
            "One excitation direction per run; combining directions (SRSS or 100/40/40) is the user's. Multi-support anchor motion (SAM) and contact nonlinearity during the excitation are excluded.".into(),
        ],
    }
}

fn provenance_ejma() -> CodeProvenance {
    CodeProvenance {
        standard: "EJMA Standards & ASME B31.3".into(),
        edition: "EJMA 10th Edition / B31.3 Appendix X".into(),
        clause: "Bellows axial/lateral/angular movement decomposition, pressure thrust Fp = P * A_eff, and tie-rod load screening".into(),
        scope: "Extracts relative bellows movements from 3D nodal displacements, checks the combined movement (sum of per-component ratios, EJMA e = e_x + e_y + e_θ) against manufacturer rated limits, warns on torsion about the bellows axis, computes unrestrained EJMA pressure thrust, and checks tie-rod tension.".into(),
        exclusions: vec![
            "Detailed bellows convolution meridional/circumferential fatigue life (EJMA C-3) and squirm buckling require manufacturer certification.".into(),
        ],
    }
}

/// Return MCP-compatible tool definitions describing every command in the protocol.
pub fn describe_tools() -> Value {
    let positive = json!({"type":"number","exclusiveMinimum":0});
    let triple = json!({"type":"array","minItems":3,"maxItems":3,"items":{"type":"number"}});
    let member_screen = json!({
        "type":"object","additionalProperties":false,"required":["limits"],
        "description":"Optional diagnostic at case endpoints. Cover each rack element once. Supply project limits in local axes. No stability or code verdict.",
        "properties":{
            "limits":{"type":"array","minItems":1,"items":{
                "type":"object","additionalProperties":false,
                "required":["members","tensionKn","compressionKn","shearYKn","shearZKn","torsionKnm","bendingYKnm","bendingZKnm"],
                "properties":{
                    "members":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"integer","minimum":0}},
                    "tensionKn":positive,"compressionKn":positive,"shearYKn":positive,"shearZKn":positive,
                    "torsionKnm":positive,"bendingYKnm":positive,"bendingZKnm":positive
                }
            }},
            "combinations":{"type":"array","maxItems":12,"items":{
                "type":"object","additionalProperties":false,"required":["name","additionalLoads"],
                "properties":{
                    "name":{"type":"string","minLength":1},
                    "additionalLoads":{"type":"array","minItems":1,"description":"Already combined nodal loads added to the base frame in rack axes. Each combination re-solves contact independently.",
                        "items":{"type":"object","additionalProperties":false,"required":["rackNode","forceKn","momentKnm"],
                        "properties":{"rackNode":{"type":"integer","minimum":0},"forceKn":triple,"momentKnm":triple}}
                    }
                }
            }}
        }
    });
    let network_schema = json!({
        "type": "object",
        "description": "PipingNetwork IR with legacy fluid constants and optional fluid.propertyModel. Edge hydraulicData can contain temperatureC, pressureAbsPa, fittings and pumpCurve. See hydraulicCatalogs for model and point formats. A tee fitting at a node is attached to the incident edge for the chosen path."
    });
    let constraints_schema = json!({
        "type": "object",
        "description": "Optional CoupledConstraints (maxStressRatio, maxVelocityMS, minPressurePa, minClearanceM, requireNpshPositive, coupleEdgePressures, coupleThermalProfile, enforceTouchTemperature, enforceApi610 [default true: a failing or unevaluable API 610 pump check makes the design infeasible], thermalOptions, stressOptions, hydraulicOptions). Coupled stress defaults to shared hydraulic pressures and a thermal profile per operating condition. In stressOptions, edgePressuresPaByCondition and edgeTemperaturesCByCondition are keyed by condition ID and then edge ID. They take precedence over edgePressuresPa and edgeTemperaturesC, which take precedence over the coupled values. The result's `issues` lists every finding with severity fail | warn | info; `feasible` is true when there is no fail."
    });
    let stabileo_export_schema = json!({
        "type": "object",
        "description": "Stabileo export: placement of the piping supports in the structural model (p' = Rz(rotationZDeg)·(p − originM) + translationM; forces and moments turned by Rz) and, optionally, the structural model to attach them to.",
        "properties": {
            "placement": {
                "type": "object",
                "properties": {
                    "originM": { "type": "array", "items": { "type": "number" }, "minItems": 3, "maxItems": 3, "description": "Plant point (m), pivot of the rotation, subtracted first." },
                    "rotationZDeg": { "type": "number", "description": "Rotation about global Z (up), degrees, counter-clockwise seen from above." },
                    "translationM": { "type": "array", "items": { "type": "number" }, "minItems": 3, "maxItems": 3, "description": "dx, dy, dz (m), added last." }
                },
                "additionalProperties": false
            },
            "structuralModel": { "type": "string", "description": "The structural model as Stabileo model code (`stabileo-model 1`, default axes Z up). Each support within toleranceM of a node loads that node (nodal3d); else within toleranceM of a frame member axis, strictly between its ends, a point load on the member (pointOnElement3d, global components, moments included); else a loose node, with a warning. Returns `mergedModel`: the model's code with the cases and loads appended." },
            "toleranceM": { "type": "number", "minimum": 0, "description": "Attachment distance, m (default 0.005)." }
        },
        "additionalProperties": false
    });
    let stress_options_schema = json!({
        "type": "object",
        "description": "Optional StressOptions (corrosionAllowanceM, millTolerance, qualityFactorE, weldFactorW (used when a material records no productForm), yCoeff, certifyLinear, useNonlinearContact, operatingModuli: B31.3 §319.2.2(b)(4) segment operating moduli with stresses rescaled to E_a). Per-edge edgePressuresPaByCondition and edgeTemperaturesCByCondition overrides are keyed by condition ID and then edge ID, with fallback to edgePressuresPa and edgeTemperaturesC."
    });
    let vec3_schema = json!({
        "type": "array",
        "items": { "type": "number" },
        "minItems": 3,
        "maxItems": 3
    });
    let cirsoc_site_schema = json!({
        "type": "object",
        "properties": {
            "zone": { "type": "integer", "minimum": 0, "maximum": 4 },
            "asG": { "type": "number", "enum": [0.08, 0.15, 0.25, 0.35] },
            "location": {
                "type": "object",
                "description": "Annex A province and department. Split departments require an explicit site zone.",
                "properties": { "province": { "type": "string" }, "department": { "type": "string" } },
                "required": ["province", "department"],
                "additionalProperties": false
            },
            "soil": { "enum": ["SA", "SB", "SC", "SD", "SE"], "description": "Soil SF requires a site-specific study." }
        },
        "required": ["soil"],
        "oneOf": [{ "required": ["zone"] }, { "required": ["asG"] }, { "required": ["location"] }],
        "additionalProperties": false
    });
    let direction_xy_schema = json!({
        "type": "array", "items": { "type": "number" }, "minItems": 2, "maxItems": 2, "default": [1, 0]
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

    let tee_direction = json!({
        "name": "reviewTeeDirection",
        "description": "Compare the former all-axis in-plane approximation and production directional rotational stiffness of one to twelve inclined tee connectors. Linear supports only. Structural SUS/OPE at one operating condition, without hydraulic or thermal coupling. No design verdict.",
        "inputSchema": {
            "type": "object", "additionalProperties": false,
            "properties": {
                "command": { "type": "string", "const": "reviewTeeDirection" },
                "network": network_schema,
                "conditionId": { "type": "string", "description": "Required for multiple conditions." },
                "options": { "type":"object", "additionalProperties": false, "properties": {
                    "corrosionAllowanceM": { "type": "number", "minimum": 0, "default": 0 }
                }}
            },
            "required": ["command", "network"]
        }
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
                "name": "hydraulicCatalogs",
                "description": "List liquid fluid property models, Hooper fitting presets, and illustrative centrifugal pump curves (no vendor data). Includes ready-to-use model objects, fitting objects and pump points in SI units.",
                "inputSchema": {
                    "type": "object",
                    "properties": { "command": { "type": "string", "const": "hydraulicCatalogs" } },
                    "required": ["command"],
                    "additionalProperties": false
                }
            },
            {
                "name": "materialCatalog",
                "description": "List the built-in ASME B31.3 pipe materials (carbon, low-temperature, chrome-moly and austenitic stainless grades). Each entry has a key and a MaterialSpec ready to place in network.materials; allowable stresses at temperature come from the grade.",
                "inputSchema": {
                    "type": "object",
                    "properties": { "command": { "type": "string", "const": "materialCatalog" } },
                    "required": ["command"],
                    "additionalProperties": false
                }
            },
            {
                "name": "lookupValve",
                "description": "Face-to-face length (ASME B16.10; ANSI/ISA-75.08.01 for control valves) and tabulated cast-steel mass of a flanged valve by type, pressure class and DN. Errors when the combination is not tabulated.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "lookupValve" },
                        "valveType": { "type": "string", "enum": ["gate", "globe", "ball", "check", "control"] },
                        "pressureClass": { "type": "integer", "enum": [150, 300, 600] },
                        "dn": { "type": "integer", "minimum": 1 }
                    },
                    "required": ["command", "valveType", "pressureClass", "dn"],
                    "additionalProperties": false
                }
            },
            {
                "name": "evaluateFluidProperties",
                "description": "Evaluate liquid density, dynamic viscosity, saturation pressure and cp. Returns model validity warnings, including when a correlation boundary is used.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "evaluateFluidProperties" },
                        "model": {
                            "type": "object",
                            "description": "Fluid model from hydraulicCatalogs, or {kind: table, points: [{temperatureC, densityKgM3, dynamicViscosityPaS, vaporPressurePa, specificHeatJKgK}]} or {kind: deadCrudeOil, apiGravity, vaporPressure: [{temperatureC, vaporPressurePa}]}."
                        },
                        "temperatureC": { "type": "number" },
                        "pressureAbsPa": { "type": "number", "exclusiveMinimum": 0 }
                    },
                    "required": ["command", "model", "temperatureC", "pressureAbsPa"],
                    "additionalProperties": false
                }
            },
            {
                "name": "solveHydraulics",
                "description": "Solve steady-state incompressible pipe network hydraulics (Todini-Pilati GGA, Darcy-Weisbach Colebrook-White friction, minor losses, pump curves, node heads/pressures, velocities, NPSH margins, and mass/energy certificate). Closed valves carry no flow; a pump never runs backwards (as in EPANET it shuts when the head rise exceeds its shutoff head). A node that reaches every Reservoir/Tank only through closed valves is an error. The certificate also requires zero flow through closed links (maxClosedLinkFlowM3S). A valve edge may carry control: {type: throttle | prv | psv | fcv | check, flowCoeff?: {cv} | {kv}, opening? (0-1, throttle), characteristic? (linear | equalPercentage | quickOpening), rangeability? (50), setpointPa? (PRV downstream / PSV upstream, gauge), setpointM3S? (FCV), fl?, ff? (0.96)}. Cv/Kv use the incompressible, non-choked liquid relation dp = SG (Q/Cv)^2 (choked flow is only flagged, when fl is given); PRV/PSV/FCV/check status (active | open | closed) follows the EPANET 2.2 rules, and each such edge returns valve {status, dpPa, controlResidualPa | controlResidualM3S, equivalentCv, choked}, checked in certificate.valves.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "solveHydraulics" },
                        "network": network_schema,
                        "options": {
                            "type": "object",
                            "description": "Optional HydraulicOptions (maxIterations, headToleranceM, flowToleranceM3S, minPressurePa, useFluidProperties [default false], conditionId, temperatureC, pressureAbsPa, edgeTemperaturesC, includeLossDetails). Edge hydraulicData takes priority over the per-edge temperature map and condition. Point-based pumps return pump with the operating point, efficiency, BEP percent and NPSH quantities."
                        }
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "analyzeMultiphase",
                "description": "Steady two-phase gas–liquid pressure drop: Beggs & Brill (1973) with Payne et al. (1979) holdup corrections (flow pattern, holdup, mixture density, two-phase friction, elevation/friction/acceleration gradients) or the homogeneous no-slip model, marched along explicit segments or along an ordered path of pipe edges of a network.",
                "provenance": provenance_multiphase(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "analyzeMultiphase" },
                        "network": network_schema,
                        "path": { "type": "array", "items": { "type": "integer" }, "description": "Ordered pipe edge ids in the flow direction (with network)." },
                        "segments": { "type": "array", "items": { "type": "object", "properties": { "diameterM": { "type": "number" }, "lengthM": { "type": "number" }, "roughnessM": { "type": "number" }, "inclinationRad": { "type": "number" } }, "required": ["diameterM", "lengthM", "roughnessM", "inclinationRad"] } },
                        "fluid": { "type": "object", "description": "liquidDensityKgM3, liquidViscosityPaS, surfaceTensionNM, gasViscosityPaS, gasDensity: {kind: constant, densityKgM3} | {kind: idealGas, molarMassKgMol, compressibilityFactor, temperatureK}." },
                        "rates": { "type": "object", "description": "{kind: mass, liquidKgS, gasKgS} or {kind: inSitu, liquidM3S, gasM3S} (in-situ at the path inlet)." },
                        "inletPressurePa": { "type": "number", "exclusiveMinimum": 0, "description": "Absolute inlet pressure." },
                        "options": { "type": "object", "description": "model (beggsBrill | homogeneous), substeps (32)." }
                    },
                    "required": ["command", "fluid", "rates", "inletPressurePa"],
                    "additionalProperties": false
                }
            },
            {
                "name": "analyzeSurge",
                "description": "Water hammer transient analysis by the method of characteristics, starting from the steady hydraulic solution. Valves with control: throttle valves keep their Cv/Kv opening, PRV/PSV/FCV are held at their steady-state opening (actuators slower than the wave; listed in assumptions), check valves close on reverse flow and reopen on forward head. Events: valveClosure {edgeId, closureTimeS, exponent?, startTimeS?} and pumpTrip {edgeId, startTimeS?, inertia?} (check valve on reverse flow; without inertia the head drops at once, an upper bound on downsurge; with inertia {inertiaKgM2, speedRpm, efficiency?, shutoffTorqueRatio?} the pump runs down and pumpRundown reports its speed). Returns per-pipe pressure envelopes with location, per-node head extremes, head histories, the Joukowsky reference and critical time 2L/a, column separation with DVCM cavity volumes and collapses, the ASME B31.3 §302.2.4 check against 1.33 x the eq. (3a) rating, and the straight legs with their peak unbalanced force A·(Δp_end − Δp_start). With stress: {dynamicLoadFactor (2), conditionIndex, options} the leg end forces at each leg's peak, times the DLF (fixed, or per leg with computeDlf), are run as an ASME B31.3 §302.3.6 occasional load case (SUS + OCC ≤ 1.33·Sh) and returned as surgeLoadCase and occasionalStress.",
                "provenance": provenance_surge(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "analyzeSurge" },
                        "network": network_schema,
                        "event": {
                            "type": "object",
                            "description": "Transient event, tagged by kind.",
                            "oneOf": [
                                {
                                    "type": "object",
                                    "properties": {
                                        "kind": { "const": "valveClosure" },
                                        "edgeId": { "type": "integer", "minimum": 0 },
                                        "closureTimeS": { "type": "number", "minimum": 0 },
                                        "exponent": { "type": "number", "exclusiveMinimum": 0, "description": "m in tau(t) = (1 - t/Tc)^m (default 1)." },
                                        "startTimeS": { "type": "number", "minimum": 0 }
                                    },
                                    "required": ["kind", "edgeId", "closureTimeS"]
                                },
                                {
                                    "type": "object",
                                    "properties": {
                                        "kind": { "const": "pumpTrip" },
                                        "edgeId": { "type": "integer", "minimum": 0 },
                                        "startTimeS": { "type": "number", "minimum": 0 },
                                        "inertia": {
                                            "type": "object",
                                            "description": "Rotating inertia: the pump runs down by the first-quadrant homologous laws (head α²H₀ − rQ², torque linear in v/α from the shutoff torque ratio to the rated point). Without it the head drops to zero at once.",
                                            "properties": {
                                                "inertiaKgM2": { "type": "number", "exclusiveMinimum": 0, "description": "WR² of pump, coupling and motor, kg·m²." },
                                                "speedRpm": { "type": "number", "exclusiveMinimum": 0 },
                                                "efficiency": { "type": "number", "exclusiveMinimum": 0, "maximum": 1, "description": "At the design point (default 0.75)." },
                                                "shutoffTorqueRatio": { "type": "number", "minimum": 0, "maximum": 1, "description": "Shutoff over rated torque (default 0.5)." }
                                            },
                                            "required": ["inertiaKgM2", "speedRpm"],
                                            "additionalProperties": false
                                        }
                                    },
                                    "required": ["kind", "edgeId"]
                                }
                            ]
                        },
                        "options": {
                            "type": "object",
                            "description": "For a property model, set freezeLiquid and hydraulicOptions.useFluidProperties to true. One uniform state without property warnings is required. The response includes frozenLiquid. Optional SurgeOptions: durationS, fluidBulkModulusPa (2.19e9), restraint (anchoredUpstream | anchoredThroughout | expansionJoints), cavityModel (none | dvcm, default dvcm), cavityWeight (0.5 to 1, default 0.5), waveSpeedMS override, minReaches (4), maxReachSteps (3e7), temperatureC, corrosionAllowanceM, millTolerance (0.125), weldJointFactor (1), occasionalPressureFactor (1.33), historyNodes, maxHistoryPoints, recordWaveProfile (default false, returns per-pipe deltaHeadM at historyTimesS, spatial subsampling or omission above one million samples), surgeTanks ([{nodeId, areaM2, heightM?, orificeAreaM2?, orificeLossK? (2.6)}], open standpipes at junctions, optionally throttled), airValves ([nodeId], vacuum breakers at junctions with free air flow; need dvcm), sizedAirValves ([{nodeId, inflowDiameterM, outflowDiameterM, dischargeCoefficient? (0.6), airTemperatureC? (20)}], air valves with finite orifices: isothermal pocket and subsonic/sonic orifice mass flow, Wylie & Streeter §3.6; a small outflow orifice cushions the slam), airVessels ([{nodeId, gasVolumeM3, totalVolumeM3?, polytropicExponent? (1.2), orificeAreaM2?, orificeLossK?}], hydropneumatic vessels), recordLegForces (false; adds legForceTimesS and per-leg forceHistoryN and endThrustsN). Protections go on junctions without valves or pumps; next to a pump, add a short pipe."
                        },
                        "hydraulicOptions": {
                            "type": "object",
                            "description": "Optional HydraulicOptions for the initial steady state."
                        },
                        "stress": {
                            "type": "object",
                            "description": "Optional occasional stress check of the surge leg forces.",
                            "properties": {
                                "dynamicLoadFactor": { "type": "number", "minimum": 0, "description": "Zero skips the static check with timeHistory. DLF on the peak leg forces (default 2, a suddenly applied step)." },
                                "timeHistory": { "type": "boolean", "description": "Return structuralHistory separately from the static occasional check. Inspect verified and verificationIssues for stress, supportModeCheck for reaction loads and damperModeCheck for viscous devices. Without a smaller modal basis stress stays unverified (modeNotCompared). When a requested trace is omitted, structuralHistory.recordingOmissions lists nodeId, quantity (probeMotion or supportHistory) and reason (sampleLimit, stationUnavailable, nonFiniteMotion, noReaction or incompleteHistory). An omitted trace does not imply zero motion or load." },
                                "recordProbeMotion": { "type": "boolean", "description": "With timeHistory, return dynamic translationM [X,Y,Z] in metres for the hydraulic history nodes on structuralHistory.timesS. A trimmed corner uses its bend midpoint. Omitted with a warning above 250000 node-time samples." },
                                "recordSupportHistory": { "type": "boolean", "default": false, "description": "Requires timeHistory and explicit options.historyNodes. structuralHistory.supportHistory reports the dynamic reaction of each selected support on the pipe in global XYZ, excluding SUS. Each row has nodeId, timesS at structural interval midpoints, simultaneous forceKn and momentKnm. A free probe with a snubber can still report a reaction. Missing reactions have reason noReaction. All histories of this quantity are omitted above 250000 node-time samples." },
                                "dampers": { "type": "array", "description": "Viscous dampers to ground for timeHistory. Model snubbers are always included with their specified axial stiffness or the rigid default.", "items": { "type": "object", "required": ["nodeId","axis","dampingNsM"], "properties": {
                                    "nodeId": {"type":"integer","minimum":0},
                                    "axis": {"type":"array","minItems":3,"maxItems":3,"items":{"type":"number"}},
                                    "dampingNsM": {"type":"number","exclusiveMinimum":0},
                                    "deadbandMS": {"type":"number","minimum":0}
                                } } },
                                "computeDlf": { "type": "boolean", "description": "Compute each leg's DLF from its force history: peak response of a damped one-degree-of-freedom oscillator at each piping natural frequency, enveloped, floored at 1. Returned as dynamicLoadFactors." },
                                "damping": { "type": "number", "minimum": 0, "exclusiveMaximum": 1, "description": "Damping ratio for timeHistory and computeDlf (default 0.03)." },
                                "modes": { "type": "integer", "minimum": 1, "description": "Piping modes for timeHistory and computeDlf (default 20)." },
                                "conditionIndex": { "type": "integer", "minimum": 0 },
                                "options": { "type": "object", "description": "Optional StressOptions." }
                            },
                            "additionalProperties": false
                        }
                    },
                    "required": ["command", "network", "event"],
                    "additionalProperties": false
                }
            },
            {
                "name": "solveStress",
                "description": "Solve 3D linear-elastic beam FEA and ASME B31.3 / B31J piping stress checks (SL sustained, SE thermal expansion vs SA allowable, wall thickness, and support reactions with Em/Ea scaling). Also returns nodal displacements in global axes (`displacements`, and `conditionDisplacements` per operating condition): translations in m and rotations in rad for SUS (installed), OPE and EXP = OPE - SUS, plus `susHeld` / `expHeld` where a support changes state; bend corners are reported at their near, mid and far points.",
                "provenance": {
                    "standard": "ASME B31.3 / B31J",
                    "edition": "B31.3-2022 / B31J-2017",
                    "clause": "§302.3.5, §304.1.2, §319.4, §319.5.1, §320.2",
                    "scope": "3D beam FEA sustained (SL), displacement expansion range (SE vs SA), pressure design wall thickness, and support reactions.",
                    "exclusions": ["Creep-regime piping and full B31.3 compliance certification are excluded; surge/water-hammer pressures come from analyzeSurge, not from this check."]
                },
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "solveStress" },
                        "bilinearBackbone": { "type": "boolean", "default": false, "description": "Static two-slope review of grounded bilinear stops. Small displacements, independent states, no sign-off." },
                        "network": network_schema,
                        "options": stress_options_schema
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "memberDiagram",
                "description": "Signed local section actions for one edge, with default stress options. Diagnostic only.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "memberDiagram" },
                        "network": network_schema,
                        "conditionId": { "type": "string" },
                        "edgeId": { "type": "integer", "minimum": 0 }
                    },
                    "required": ["command", "network", "conditionId", "edgeId"],
                    "additionalProperties": false
                }
            },
            {
                "name": "reviewLoadPath",
                "description": "Quasi-static SUS to OPE and back, with stop slip and contact history. Linear geometry. No design verdict.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "reviewLoadPath" },
                        "network": network_schema,
                        "conditionId": { "type": "string" },
                        "stepsPerLeg": { "type": "integer", "minimum": 1, "maximum": 32 },
                        "cycles": { "type": "integer", "minimum": 1, "maximum": 4 }
                    },
                    "required": ["command", "network", "conditionId", "stepsPerLeg", "cycles"],
                    "additionalProperties": false
                }
            },
            {
                "name": "reviewPressureCycle",
                "description": "Cycle between two operating pressures with Bourdon elongation and contact memory. Use distinct pressures, equal temperatures and matching non-pressure loads. Requires contact supports. Quasi-static diagnostic. Reports nodal motion and, where available, nominal pipe-end von Mises stress and same-point stress tensor ranges. No code or fatigue verdict.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "reviewPressureCycle" },
                        "network": network_schema,
                        "fromCondition": { "type": "string" },
                        "toCondition": { "type": "string" },
                        "stepsPerLeg": { "type": "integer", "minimum": 2, "maximum": 32 },
                        "wallTeeModel": { "type":"string", "enum":["flexible","rigid"], "default":"flexible", "description":"Only with wallContact. Continuous solid intersections by default. Select rigid for a separate tied-ring comparison." },
                        "wallContact": { "type": "boolean", "description": "Compute an independent 3D elastic wall contact history. Uniform bare pipes directed from one end anchor with one to eight vertical rests. Supports smooth bends on a single chain or straight runs with free, equal right-angle tees on a tree. No thermal strain or load overrides. No change to beam results." },
                        "bendOpenings": {
                            "type": "array", "description": "Optional experimental second contact history. Positive free reduction in turn per MPa on each named generated smooth elbow, limited to 0.01 rad at peak pressure. Does not change the base cycle.",
                            "items": { "type": "object", "additionalProperties": false,
                                "required": ["nodeId", "microRadPerMpa"],
                                "properties": { "nodeId": { "type": "integer", "minimum": 0 }, "microRadPerMpa": { "type": "number", "exclusiveMinimum": 0 } }
                            }
                        },
                        "cycles": { "type": "integer", "minimum": 1, "maximum": 4 }
                    },
                    "required": ["command", "network", "fromCondition", "toCondition", "stepsPerLeg", "cycles"],
                    "additionalProperties": false
                }
            },
            tee_direction,
            {
                "name": "compareWeldingTees",
                "description": "Compare B31J-2017 with the historical Appendix D welding tee convention used in Tutorial A for one condition. Diagnostic only. No design verdict.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "compareWeldingTees" },
                        "network": network_schema,
                        "conditionId": { "type": "string" }
                    },
                    "required": ["command", "network", "conditionId"],
                    "additionalProperties": false
                }
            },
            {
                "name": "reviewRackCoupling",
                "description": "Review two-way SUS and OPE equilibrium on a linear Stabileo rack. Anchors, rests, guides, line stops and translational springs. Incremental Coulomb cycles with per-face friction. Supply tangentialStiffnessKnM for friction on guides and stops. No design verdict.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "reviewRackCoupling" },
                        "network": network_schema,
                        "conditionId": { "type": "string" },
                        "rackSecondOrder": { "type": "boolean", "default": false, "description": "Optional diagnostic. Rack P-Delta feedback on the linear pipe. Supports anchors, frictionless rests, guides, line stops and linear springs. Excludes friction and memberScreen. Each case adds secondOrder. Stiffness and condensedLoad stay the linear seed. Rejects instability and nonconvergence. No verdict." },
                        "study": {
                            "type": "object",
                            "properties": {
                                "frame": { "type": "object", "description": "Stabileo SolverInput3D. Right-handed frame, m, kN, MPa. Exclude pipe loads. The same rack loads act in SUS and OPE." },
                                "placement": { "type": "object", "description": "Pipe to rack, originM, rotationZDeg and translationM." },
                                "enableBourdon": { "type": "boolean" },
                                "memberScreen": member_screen,
                                "frictionStepsPerLeg": { "type": "integer", "minimum": 2, "maximum": 32, "description": "Required with positive friction. Initial SUS, load to OPE and unload to SUS." },
                                "frictionCycles": { "type": "integer", "minimum": 1, "maximum": 4 },
                                "tangentialStiffnessKnM": { "type": "number", "exclusiveMinimum": 0, "description": "Elastic shear stiffness per rough contact in kN/m." },
                                "attachments": { "type": "array", "minItems": 1, "maxItems": 32, "items": {
                                    "type": "object",
                                    "properties": {
                                        "pipeNode": { "type": "integer", "minimum": 0 },
                                        "rackNode": { "type": "integer", "minimum": 0 },
                                        "faceFriction": { "type": "number", "minimum": 0, "description": "Coulomb coefficient for guide or line stop faces." },
                                        "offsetM": { "type": "array", "minItems": 3, "maxItems": 3, "items": { "type": "number" } }
                                    },
                                    "required": ["pipeNode", "rackNode"],
                                    "additionalProperties": false
                                }}
                            },
                            "required": ["frame","attachments"],
                            "additionalProperties": false
                        }
                    },
                    "required": ["command","network","conditionId","study"],
                    "additionalProperties": false
                }
            },
            {
                "name": "reviewLargeRotation",
                "description": "3D corotational versus linear OPE motion. Supports uniform thermal strain, B31J tees, prescribed translations, grounded bilinear stops and coincident translational links. Closed-end pressure strain and static contact require explicit selection. Excludes thermal gradients, imposed rotations and unloading history. No design verdict.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "reviewLargeRotation" },
                        "network": network_schema,
                        "conditionId": { "type": "string" },
                        "increments": { "type": "integer", "minimum": 1, "maximum": 64 },
                        "divisions": { "type": "integer", "minimum": 2, "maximum": 64 },
                        "enableBourdon": { "type": "boolean", "default": false, "description": "Closed-end axial elongation for nonnegative gauge pressure." },
                        "rotationVectorStops": { "type": "boolean", "default": false, "description": "Sensitivity only. Assume principal rotation vector components as stop travel beyond 0.2 rad, strictly below pi." },
                        "pinMidpointToleranceMm": { "type": "number", "exclusiveMinimum": 0, "maximum": 0.01, "description": "Sensitivity only. Use the midpoint of offset pin pairs closing a loop in a temporary frame. Requires enableRevolute." },
                        "curvedTrial": { "type": "boolean", "default": false, "description": "Parabolic intermediate contact trials for straight horizontal arms with rough rests and an RZ pivot. Needs static contact and at least two increments." },
                        "enableRevolute": { "type": "boolean", "default": false, "description": "Interpret five-DOF links as revolute joints whose axis turns with the pipe. Independent ball joints allowed. Separate pairs only, up to 1200 nodes. Grounded rotational stops may share joint ends. Contact must act at other nodes." },
                        "bilateralGuideNodes": { "type": "array", "items": { "type": "integer", "minimum": 0 }, "uniqueItems": true, "default": [], "description": "Sensitivity only. Add a second vertical bearing face to selected horizontal guides with lateral and axial clearances. Requires contact for a solve." },
                        "meshOnly": { "type": "boolean", "default": false, "description": "Compile and count mesh nodes, frame members, links and contact axes without solving. No displacement or force results." },
                        "enableContact": { "type": "boolean", "default": false, "description": "Static gap and Coulomb contact at full load, without slip history." }
                    },
                    "required": ["command", "network", "conditionId", "increments", "divisions"],
                    "additionalProperties": false
                }
            },
            {
                "name": "checkPipelineCode",
                "description": "Check a line against a pipeline code on the 3D beam FEA: ASME B31.4-2012 (liquids) or ASME B31.8-2014 (gas). Returns per edge the hoop stress, required wall, allowed design pressure, the restrained or unrestrained longitudinal, combined and expansion checks with clause, stress, allowable and ratio, and the verdict. Unrestrained expansion checks identify the governing range between states. Ignored bend radii withhold verification. Unverified junction factors affect the beam checks except for restrained B31.4 (sifCheckApplies=false). Neither changes the pressure-wall formula.",
                "provenance": provenance_pipeline(piping_stress::pipeline_codes::PipelineCode::B31_4),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "checkPipelineCode" },
                        "network": network_schema,
                        "pipeline": {
                            "type": "object",
                            "properties": {
                                "code": { "type": "string", "enum": ["B31.4", "B31.8"] },
                                "locationClass": { "type": "string", "enum": ["class1Div1", "class1Div2", "class2", "class3", "class4"], "description": "B31.8 only (default class1Div1, F = 0.80)." },
                                "restraint": { "type": "string", "enum": ["restrained", "unrestrained"], "description": "Restrained: soil or rigid supports prevent axial displacement or flexure at bends. Unrestrained (default): free to displace axially or flex at bends." },
                                "designFactor": { "type": "number", "exclusiveMinimum": 0, "maximum": 0.8, "description": "Optional lower F for the whole line. The maximum is 0.72 for B31.4 or the B31.8 basic factor for the selected location class." },
                                "weldJointFactor": { "type": "number", "exclusiveMinimum": 0, "maximum": 1, "description": "E from B31.4 Table 403.2.1-1 or B31.8 Table 841.1.7-1 for the specified pipe. Defaults to 1." },
                                "smysMpa": { "type": "number", "exclusiveMinimum": 0, "description": "Overrides the material SMYS." },
                                "combinedK": { "type": "number", "exclusiveMinimum": 0, "maximum": 0.9 }
                            },
                            "required": ["code"],
                            "additionalProperties": false
                        },
                        "options": stress_options_schema,
                        "occasional": {
                            "type": "array",
                            "description": "Occasional load cases checked with the pipeline limits (B31.4 Table 403.3.1-1; B31.8 §833.3(b), §833.4(c) k = 1.0, §833.6(b)). Each runs on every operating condition, in both senses, with signed section forces combined per element end; rests that lift off leave the case unverified (verified: false).",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "name": { "type": "string" },
                                    "accelerationG": { "type": "array", "items": { "type": "number" }, "minItems": 3, "maxItems": 3 },
                                    "nodalForcesN": { "type": "array", "items": { "type": "array" } }
                                },
                                "required": ["name"]
                            }
                        }
                    },
                    "required": ["command", "network", "pipeline"],
                    "additionalProperties": false
                }
            },
            {
                "name": "solveCoupled",
                "description": "Run coupled hydraulic, thermal, ASME B31.3 stress, API 610 pump nozzle, 3D obstacle clearance, and ASME B31.1 support-span evaluation and return a design compliance verdict with structured issues (fail | warn | info).",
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
                "name": "optimizeSupports",
                "description": "Optimize the support layout by local search on the exact coupled evaluation. Repair phase (only while the design fails): add or upgrade one support at a time (free -> rest/guide, rest -> guide) at the move that most reduces failures and excess over the stress limit, pump allowables and B31.1 spans. Prune phase: remove or downgrade (to free or rest) the support that saves the most money without adding a failure, a new failing check, a review warning or excess; repeat until nothing saves money. Anchors are fixed by default. Both starts preserve protectedNodes and the destination of every pipe declaring a positive bend radius, even if the node already carries a support or the stress model ignores the radius. If a span still lacks eligible nodes, add nodes on straight pipe beside the bend. Standalone placeSupports can insert nodes but does not accept protectedNodes. Returns the network, its evaluation, every change with its cost delta, initial/final cost and the number of evaluations. The result is a local optimum, not a proven global one.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "optimizeSupports" },
                        "network": network_schema,
                        "constraints": constraints_schema,
                        "options": {
                            "type": "object",
                            "description": "Optional SupportOptimizationOptions: maxAdded (6), maxEvaluations (400), allowAnchorChanges (false), protectedNodes ([])."
                        }
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "optimizeSupportsExact",
                "description": "Proven-optimal rest layout for the linear sustained case: a mixed-integer second-order cone program solved by branch and bound (Clarabel relaxations). Member forces and displacements are affine in the candidate reactions (influence coefficients from the stress engine); a rest holds u_z = 0 and only pushes up, with big-M bounds on reactions and displacements that hold in every layout; ASME B31.3 SL ≤ maxStressRatio·Sh at every element end in every operating condition is a cone constraint; optional maxSagM bounds every vertical displacement. Minimizes rest cost. Only exact solver statuses prune or prove infeasibility: optimal is true only when the search closed and no layout solve ended AlmostSolved, AlmostPrimalInfeasible or failed (otherwise lowerBoundUsd also covers those layouts and the notes say so). Returns the chosen rests, cost, lower bound and optimality flag, reactions, the predicted SL ratio, the layout network and its full coupled evaluation (thermal, nozzles, friction and gaps are judged there, not in the model).",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "optimizeSupportsExact" },
                        "network": network_schema,
                        "constraints": constraints_schema,
                        "options": {
                            "type": "object",
                            "description": "Optional ExactSupportOptions: candidates ([] = eligible free or rest nodes away from pumps), protectedNodes ([]). Both candidate modes exclude protected nodes and the destination of every pipe declaring a positive bend radius, even if the stress model ignores it. An explicit conflict returns an error. Other options are maxSagM (0.0025 m; null drops it), maxNodes (2000)."
                        }
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "relievePumpNozzles",
                "description": "Add rest supports one at a time at the free node that most reduces the worst pump's API 610 nozzle-load ratio (Table 5, else Annex F), until every pump passes, nothing improves, or maxRests is reached. Supports that would add any other coupled failure are skipped. Returns the updated network, its coupled evaluation, and the nodes that received a rest.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "relievePumpNozzles" },
                        "network": network_schema,
                        "constraints": constraints_schema,
                        "maxRests": { "type": "integer", "minimum": 0, "description": "Most rest supports to add (default 4)." }
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                },
                "provenance": provenance_api610()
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
                "description": "Run coupled hydraulic/stress/clearance analysis and render a complete Markdown engineering calculation report (`markdown`), the same report as a standalone printable HTML page (`html`, print to PDF from a browser) and the per-element code compliance rows (`elementChecks`: element, check, equation, ASME B31.3-2022 / B31J-2017 clause and whether it was verified against the text, computed, allowable, ratio, governing load case, support state, SIF and its source), alongside the structured evaluation. Optional occasional load cases and a hydrotest pressure add their checks to the table.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "generateReport" },
                        "network": network_schema,
                        "constraints": constraints_schema,
                        "occasional": {
                            "type": "array",
                            "description": "Optional ASME B31.3 §302.3.6 occasional load cases (same shape as solveOccasional's loadCase), run with constraints.stressOptions.",
                            "items": { "type": "object" }
                        },
                        "conditionIndex": {
                            "type": "integer",
                            "minimum": 0,
                            "description": "Operating condition of the occasional cases (zero-based, default 0)."
                        },
                        "hydrotestPressurePa": {
                            "type": "number",
                            "minimum": 0,
                            "description": "Optional hydrostatic test pressure (Pa) to check and report."
                        }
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
                "name": "importCaesarXml",
                "description": "Import a CAESAR II XML input export into a validated PipingNetwork IR document with structured import warnings and summary. The XML carries no reducer records: by default elements are read as entered and B16.9 reducer candidates are listed in a ciiXmlReducerCandidates warning; inferB169Reducers reads them as reducers.",
                "provenance": {
                    "standard": "CAESAR II XML input export",
                    "edition": "CAESAR II 14 and later",
                    "clause": "PIPINGMODEL, PIPINGELEMENT and their restraint, bend, rigid, SIF, displacement and force children; reducer lengths from ASME B16.9 Table 11",
                    "scope": "Maps the XML input onto the neutral-file records and imports them through the .cii path, in SI units.",
                    "exclusions": ["Reducer records are not in the XML; inference is a heuristic on element length and the next pipe size.", "Same exclusions as importCii."]
                },
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "importCaesarXml" },
                        "content": {
                            "type": "string",
                            "description": "Raw UTF-8 text of the CAESAR II XML input export."
                        },
                        "inferB169Reducers": {
                            "type": "boolean",
                            "description": "Read elements whose length and size pair match ASME B16.9 Table 11 as reducers. Default false."
                        },
                        "reducerElements": {
                            "type": "array",
                            "items": {"type": "array", "minItems": 2, "maxItems": 2, "items": {"type": "integer", "minimum": 0}},
                            "description": "Only these candidate [from, to] node pairs from the XML. Leave inferB169Reducers false."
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
                "name": "screenFlexibilityEq16",
                "description": "Screen each operating condition by ASME B31.3 §319.4.1(c) eq. (16), D·y/(L − U)² ≤ 208 000·S_A/E_a, for a line of uniform size between two anchors with no intermediate restraints. Returns the terms, the verdict, why the screen does not apply when it does not, and the footnote 8 cautions. The screen does not replace the formal analysis.",
                "provenance": provenance_eq16(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "screenFlexibilityEq16" },
                        "network": network_schema,
                        "options": stress_options_schema
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "solveHydrotest",
                "description": "Screen ambient water-filled hydrostatic testing (longitudinal project limit 0.90 * Sy and hoop stress <= Sy). Automatically computes the §345.4.2 recommended test pressure from operating condition 0 when testPressurePa is omitted. Check verified and each longitudinalVerified flag. A ratio over 1 still fails when geometry review is pending.",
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
                "name": "supportLoadSheet",
                "description": "Support load sheet for the structural design of pipe racks and supporting steel: per support node (tag, type, plant coordinates) and per load category the force and moment the pipe exerts on the support, in global axes (Z up), kN and kN·m. Categories in the style of PIP STC01015 (Drake & Walter 2010): Do operating dead load, De empty, Dt hydrotest (test medium, water by default), So other sustained loads (only if present), Af anchor/guide loads from thermal and pressure without friction, Ff friction, W/E from the occasional cases given, plus OPE and SUS reference totals. Each case states how it was computed; with one-way or friction supports the categories are not strictly superposable (closureResidual per support). Per-gap normal and friction forces are listed for every one-way support. Raw reactions (no ASME B31.3 §319.5.1 scaling; the factor is listed per support). Only converged sheets without initial-stiffness-only restraints return `stabileoFragment`. Otherwise inspect transferIssue. The fragment contains the loads as Stabileo model code (`stabileo-model 1`: one node per support, one case per category tagged with its ActionCategory, nodal3d loads) to paste into a Stabileo model.",
                "provenance": provenance_support_loads(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "supportLoadSheet" },
                        "network": network_schema,
                        "conditionIndex": { "type": "integer", "minimum": 0, "description": "Operating condition for OPE, Af and Ff (default 0)." },
                        "options": stress_options_schema,
                        "sheetOptions": {
                            "type": "object",
                            "properties": {
                                "testDensityKgM3": { "type": "number", "minimum": 0, "description": "Test medium density for Dt (default water at 20 °C)." },
                                "springsFreeInTest": { "type": "boolean", "description": "Leave spring hangers free (rate and preset) in Dt. Default false: they are locked at their installed position for the test." },
                                "occasional": {
                                    "type": "array",
                                    "description": "Occasional cases, each { kind: wind | seismic | other } with either loadCase: OccasionalLoadCase (name, accelerationG [gx, gy, gz], nodalForcesN, kFactor), solved by the sheet, or result: an OccasionalStressResult with verified=true computed on this same network (solveOccasional, solveWindAsce7, solveCirsocWind, solveSeismicAsce7, solveCirsocSeismic). Give each direction as its own case.",
                                    "items": {
                                        "type": "object",
                                        "properties": {
                                            "kind": { "enum": ["wind", "seismic", "other"] },
                                            "loadCase": { "type": "object" },
                                            "result": { "type": "object" }
                                        },
                                        "oneOf": [
                                            { "required": ["loadCase"] },
                                            { "required": ["result"] }
                                        ]
                                    }
                                }
                            },
                            "additionalProperties": false
                        },
                        "stabileoOriginM": { "type": "array", "items": { "type": "number" }, "minItems": 3, "maxItems": 3, "description": "Subtracted from the support coordinates written to the Stabileo fragment (m); same as stabileoExport.placement.originM." },
                        "stabileoExport": stabileo_export_schema
                    },
                    "required": ["command", "network"],
                    "additionalProperties": false
                }
            },
            {
                "name": "exportStabileoLoads",
                "description": "Stabileo model code of a support load sheet already computed by supportLoadSheet (pass its result as `sheet`; no solve). Places the supports in the structural model (translation and rotation about Z) and, with `options.structuralModel` (Stabileo model code), attaches each support to a node (nodal3d), to a point inside a frame member (pointOnElement3d with global force and moment), or reports it unmatched (loose node + warning). Returns `fragment` (to paste in place; a support inside a member stays a loose node there, since a paste does not split members), `mergedModel` (the structural model's code with the loads appended, to apply in Stabileo's code panel), per-support target and distance, notes and warnings.",
                "provenance": provenance_support_loads(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "exportStabileoLoads" },
                        "sheet": { "type": "object", "description": "A supportLoadSheet result (piping-support-loads/2)." },
                        "options": stabileo_export_schema
                    },
                    "required": ["command", "sheet"],
                    "additionalProperties": false
                }
            },
            {
                "name": "supportLoadEnvelope",
                "description": "Envelope of support load sheets already computed by supportLoadSheet, one per operating condition of the same network (no solve). For each support, case id (Do, De, Dt, So, Af, Ff, W, E, OPE, SUS) and component, the largest and smallest value over the conditions that have the case, and which condition gives each. Cases are enveloped one by one, so maxima of different categories may come from different conditions; OPE is each condition's solved operating total.",
                "provenance": provenance_support_loads(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "supportLoadEnvelope" },
                        "sheets": {
                            "type": "array",
                            "minItems": 1,
                            "items": { "type": "object", "description": "A supportLoadSheet result (piping-support-loads/2)." }
                        }
                    },
                    "required": ["command", "sheets"],
                    "additionalProperties": false
                }
            },
            flange_design_tool(&network_schema, &stress_options_schema),
            flange_contact_tool(),
            vertical_tool(),
            {
                "name": "reviewFlanges",
                "description": "Screen explicit pipe-end cuts using simultaneous static SUS/OPE forces, pressure and temperature in each condition. Supply gasket reaction diameter G in mm. No leak-tightness or design verdict.",
                "provenance": provenance_flange_leakage(),
                "inputSchema": {
                    "type":"object", "required":["command","network","flanges"],
                    "properties":{
                        "command":{"type":"string","const":"reviewFlanges"},
                        "network":network_schema,
                        "options":stress_options_schema,
                        "flanges":{"type":"array","minItems":1,"items":{
                            "type":"object","additionalProperties":false,
                            "required":["location","flangeClass","materialGroup","gasketDiameterMm"],
                            "properties":{
                                "location":{"type":"object","additionalProperties":false,"required":["edgeId","nodeId"],"properties":{
                                    "edgeId":{"type":"integer","minimum":0},"nodeId":{"type":"integer","minimum":0}}},
                                "flangeClass":{"enum":["class150","class300","class400","class600","class900","class1500","class2500"]},
                                "materialGroup":{"enum":["group1_1","group1_9","group2_1","group2_2","group2_3"]},
                                "gasketDiameterMm":{"type":"number","exclusiveMinimum":0}
                            }
                        }}
                    }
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
                "description": "Solve steady-state 1D cylindrical pipe heat transfer (conduction, internal Dittus-Boelter & external Churchill-Bernstein convection, radiation) and nodal enthalpy mixing from hydraulic flows, with ISO 13732-1 contact burn screening (<= 60 C) and energy conservation certificate. The certificate also requires the hydraulic solution it uses to be converged and certified.",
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
                "name": "exportCii",
                "description": "Export a PipingNetwork to CAESAR II v14 neutral file text with structural model inputs and exchange warnings.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "exportCii" },
                        "network": network_schema,
                        "options": {
                            "type": "object",
                            "properties": {
                                "corrosionAllowanceM": { "type": "number", "minimum": 0 },
                                "materialIds": {
                                    "type": "object",
                                    "additionalProperties": { "type": "integer", "minimum": 1, "maximum": 699 }
                                }
                            },
                            "additionalProperties": false
                        }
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
                            "description": "When true and neither edgeRatios nor nodeRatios are supplied, request default B31.3 ratios. Check warnings and the scope printed on the drawing for withheld colors."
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
                "name": "solveCirsocSeismic",
                "description": "Check INPRES-CIRSOC 103-I Chapter 10 ductile piping as an ASME B31.3 occasional load case.",
                "provenance": provenance_cirsoc_seismic(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "const": "solveCirsocSeismic" },
                        "network": network_schema,
                        "conditionIndex": { "type": "integer", "minimum": 0 },
                        "directionXy": direction_xy_schema,
                        "options": stress_options_schema,
                        "spec": {
                            "type": "object",
                            "properties": {
                                "site": cirsoc_site_schema,
                                "group": { "enum": ["Ao", "A", "B"], "description": "Group C is outside Chapter 10." },
                                "structureHeightM": { "type": "number", "exclusiveMinimum": 0, "description": "Total host structure height H above the reference level." },
                                "referenceZM": { "type": "number", "default": 0 },
                                "highImportance": { "type": "boolean", "default": false },
                                "responseModificationRp": { "type": "number", "minimum": 1, "maximum": 6, "default": 6 },
                                "vertical": { "enum": ["none", "permanentUp", "permanentDown", "sensitiveUp", "sensitiveDown"], "default": "none" },
                                "contentsPermanent": { "type": "boolean", "default": false },
                                "kFactor": { "type": "number", "exclusiveMinimum": 0, "default": 1.33 }
                            },
                            "required": ["site", "group", "structureHeightM"],
                            "additionalProperties": false
                        }
                    },
                    "required": ["command", "network", "spec"],
                    "additionalProperties": false
                }
            },
            {
                "name": "solveCirsocWind",
                "description": "Check CIRSOC 102-2025 wind on exposed circular piping as an ASME B31.3 occasional load case.",
                "provenance": provenance_cirsoc_wind(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "const": "solveCirsocWind" },
                        "network": network_schema,
                        "conditionIndex": { "type": "integer", "minimum": 0 },
                        "options": stress_options_schema,
                        "spec": {
                            "type": "object",
                            "properties": {
                                "city": { "type": "string", "description": "City from the Fig. 1.5-1D table." },
                                "speedMS": { "type": "number", "exclusiveMinimum": 0, "description": "Site/category basic 3-second gust (m/s)." },
                                "riskCategory": { "enum": ["I", "II", "III", "IV"] },
                                "exposure": { "enum": ["B", "C", "D"] },
                                "direction": { "enum": ["+X", "-X", "+Y", "-Y"], "default": "+X" },
                                "groundZM": { "type": "number", "default": 0 },
                                "terrainAltitudeM": { "type": "number" },
                                "kzt": { "type": "number", "minimum": 1, "default": 1 },
                                "gustFactorG": { "type": "number", "exclusiveMinimum": 0, "default": 0.85 },
                                "surface": { "enum": ["smooth", "moderatelyRough"], "default": "smooth" },
                                "members": {
                                    "type": "object",
                                    "description": "Physical member geometry keyed by pipe edge ID. Defaults to the edge length and midpoint.",
                                    "additionalProperties": {
                                        "type": "object",
                                        "properties": {
                                            "spanM": { "type": "number", "exclusiveMinimum": 0 },
                                            "centroidZM": { "type": "number" }
                                        },
                                        "required": ["spanM"],
                                        "additionalProperties": false
                                    }
                                },
                                "kFactor": { "type": "number", "exclusiveMinimum": 0, "default": 1.33 }
                            },
                            "required": ["riskCategory", "exposure"],
                            "oneOf": [{ "required": ["city"] }, { "required": ["speedMS"] }],
                            "additionalProperties": false
                        }
                    },
                    "required": ["command", "network", "spec"],
                    "additionalProperties": false
                }
            },
            {
                "name": "solveCirsocResponseSpectrum",
                "description": "Use the INPRES-CIRSOC 103-I horizontal elastic design spectrum in the piping modal solver for Zones 1–4.",
                "provenance": provenance_cirsoc_spectrum(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "const": "solveCirsocResponseSpectrum" },
                        "network": network_schema,
                        "site": cirsoc_site_schema,
                        "directionXy": direction_xy_schema,
                        "combinationRule": { "enum": ["cqc", "srss"], "default": "cqc" },
                        "modalOptions": { "type": "object", "description": "Optional ModalOptions, with dampingRatio from 0 through 0.05 (default 0.05)." },
                        "occasionalCheck": { "type": "boolean", "default": false, "description": "Also take the spectrum as an ASME B31.3 occasional case: member forces and reactions combined by the rule, and S_L + S_occ <= k·S_h per edge (as solveResponseSpectrumOccasional)." },
                        "conditionIndex": { "type": "integer", "minimum": 0, "description": "Operating condition for S_L and S_h when occasionalCheck (default 0)." },
                        "options": { "type": "object", "description": "Optional StressOptions for the occasional check." },
                        "kFactor": { "type": "number", "exclusiveMinimum": 0, "description": "Occasional allowable factor k (default 1.33)." }
                    },
                    "required": ["command", "network", "site"],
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
                "name": "solveResponseSpectrumOccasional",
                "description": "Response spectrum as an ASME B31.3 occasional load case: member forces and support reactions combined by CQC or SRSS, and the §302.3.6 check S_L + S_occ <= k·S_h per edge. Returns the modal/spectrum summary and an occasional stress result like solveOccasional. No missing-mass correction.",
                "provenance": provenance_spectrum_occasional(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "solveResponseSpectrumOccasional" },
                        "network": network_schema,
                        "conditionIndex": { "type": "integer", "minimum": 0, "description": "Operating condition for S_L and S_h (default 0)." },
                        "modalOptions": { "type": "object", "description": "Optional ModalOptions." },
                        "spectrum": { "type": "object", "description": "ResponseSpectrumSpec (points [{periodS, saG}], direction [dx,dy,dz], dampingRatio, combinationRule: cqc|srss, scaleFactor)." },
                        "options": { "type": "object", "description": "Optional StressOptions." },
                        "kFactor": { "type": "number", "exclusiveMinimum": 0, "description": "Occasional allowable factor k (default 1.33, §302.3.6(a)(1))." }
                    },
                    "required": ["command", "network", "spectrum"],
                    "additionalProperties": false
                }
            },
            {
                "name": "checkVesselNozzles",
                "description": "Check the vessel shell around radial nozzles declared at network nodes, with the loads from the piping stress solve (SUS, OPE and EXP per operating condition): ASME VIII-2 Part 5 elastic stress classification on a shell finite-element model (P_L <= 1.5 S, P_L+P_b+Q <= 3 S). Not WRC 107/537 or WRC 297. Returns per-case membrane and membrane-plus-bending stresses, ratios, PASS/FAIL, the shell stiffness at the nozzle, and a Markdown section. The nozzle node must be an anchor or flexible support. Each nozzle solves a shell model, which takes seconds.",
                "provenance": provenance_vessel_nozzles(),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "const": "checkVesselNozzles" },
                        "network": network_schema,
                        "nozzles": {
                            "type": "array",
                            "minItems": 1,
                            "items": {
                                "type": "object",
                                "properties": {
                                    "nodeId": { "type": "integer", "minimum": 0, "description": "Network node where the pipe meets the nozzle (anchor or flexible support)." },
                                    "name": { "type": "string" },
                                    "vesselOdM": { "type": "number", "exclusiveMinimum": 0, "description": "Vessel shell outside diameter (m)." },
                                    "vesselWallM": { "type": "number", "exclusiveMinimum": 0, "description": "Vessel shell wall thickness (m)." },
                                    "vesselAxis": vec3_schema,
                                    "nozzleOdM": { "type": "number", "exclusiveMinimum": 0, "description": "Nozzle outside diameter (m)." },
                                    "nozzleWallM": { "type": "number", "exclusiveMinimum": 0, "description": "Nozzle neck wall (m); recorded only, the neck is modeled rigid." },
                                    "nozzleLengthM": { "type": "number", "minimum": 0, "description": "Distance from the shell outside surface to the node along the nozzle axis (m); default 0." },
                                    "allowableMpa": { "type": "number", "exclusiveMinimum": 0, "description": "Shell material allowable stress S at design temperature (MPa)." },
                                    "designPressurePa": { "type": "number", "description": "Vessel pressure for SUS (Pa); default: each condition's pressure." },
                                    "operatingPressurePa": { "type": "number", "description": "Vessel pressure for OPE (Pa); default: each condition's pressure." },
                                    "eMpa": { "type": "number", "exclusiveMinimum": 0, "description": "Shell Young's modulus (MPa); default 200000. Affects the stiffness only." },
                                    "nu": { "type": "number", "description": "Shell Poisson's ratio; default 0.3." },
                                    "nozzleAxis": vec3_schema,
                                    "mesh": { "type": "object", "description": "Optional NozzleMesh { spokes (>= 64), hMax (m) }." }
                                },
                                "required": ["nodeId", "vesselOdM", "vesselWallM", "vesselAxis", "nozzleOdM", "allowableMpa"],
                                "additionalProperties": false
                            }
                        },
                        "options": stress_options_schema,
                        "applyFlexibility": { "type": "boolean", "default": false, "description": "Replace each nozzle node's support with the shell stiffness (diagonal, global axes) before the stress solve." }
                    },
                    "required": ["command", "network", "nozzles"],
                    "additionalProperties": false
                }
            },
            {
                "name": "auditStress",
                "description": "Solve ASME B31.3 stress and run a strict engineering sign-off completeness audit returning verdict (pass | fail | incomplete), signable flag, and open issue diagnostics. Material temperature violations fail the audit. Sign-off requires a passing solve and a certified stress ratio upper bound at or below 1.0; missing certification or an inconclusive bound alone yields incomplete.",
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
        Command::HydraulicCatalogs => CommandResponse::Ok {
            data: json!({ "fluids": fluid_catalog(), "fittings": fitting_catalog(), "pumps": pump_catalog() }),
        },
        Command::MaterialCatalog => CommandResponse::Ok {
            data: json!({
                "materials": piping_ir::MaterialSpec::all_standard()
                    .into_iter()
                    .map(|spec| json!({ "key": serde_json::to_value(spec.grade).unwrap_or(Value::Null), "spec": spec }))
                    .collect::<Vec<_>>(),
            }),
        },
        Command::LookupValve { valve_type, pressure_class, dn } => {
            match piping_ir::catalog::lookup_valve(valve_type, pressure_class, dn, None) {
                Some(entry) => CommandResponse::Ok { data: json!(entry) },
                None => CommandResponse::Error {
                    message: format!("No {valve_type:?} valve of class {pressure_class} and DN{dn} in the catalog."),
                    details: None,
                },
            }
        }
        Command::EvaluateFluidProperties { model, temperature_c, pressure_abs_pa } =>
            from_result(model.evaluate(temperature_c, pressure_abs_pa)),
        Command::SolveHydraulics { network, options } => {
            from_result(solve_hydraulics(&network, &options))
        }
        Command::AnalyzeMultiphase {
            network,
            path,
            segments,
            fluid,
            rates,
            inlet_pressure_pa,
            options,
        } => {
            let segs = match (&network, segments.is_empty()) {
                (Some(net), true) => match multiphase_segments(net, &path) {
                    Ok(s) => s,
                    Err(message) => return CommandResponse::Error { message, details: None },
                },
                (None, false) => segments,
                _ => {
                    return CommandResponse::Error {
                        message: "analyzeMultiphase: give either `network` with `path`, or `segments`".into(),
                        details: None,
                    }
                }
            };
            match piping_hydraulics::multiphase::solve_multiphase_path(&segs, fluid, rates, inlet_pressure_pa, options) {
                Ok(res) => {
                    let mut data = match serde_json::to_value(&res) {
                        Ok(v) => v,
                        Err(e) => return CommandResponse::Error { message: e.to_string(), details: None },
                    };
                    if let Value::Object(map) = &mut data {
                        map.insert("inputSegments".into(), json!(segs));
                        if !path.is_empty() {
                            map.insert("path".into(), json!(path));
                        }
                        map.insert("pressureDropPa".into(), json!(inlet_pressure_pa - res.outlet_pressure_pa));
                        map.insert("provenance".into(), json!(provenance_multiphase()));
                    }
                    CommandResponse::Ok { data }
                }
                Err(e) => CommandResponse::Error { message: e.to_string(), details: None },
            }
        }
        Command::AnalyzeSurge {
            network,
            event,
            options,
            hydraulic_options,
            stress,
        } => match surge_with_stress(&network, &event, &options, &hydraulic_options, stress.as_ref()) {
            Ok(data) => CommandResponse::Ok { data },
            Err(message) => CommandResponse::Error {
                message,
                details: None,
            },
        },
        Command::SolveStress { network, options, bilinear_backbone } => from_result(if bilinear_backbone {
            piping_stress::solve_bilinear_stress(&network, &options)
        } else {
            solve_stress(&network, &options)
        }),
        Command::MemberDiagram { network, condition_id, edge_id } => {
            from_result(piping_stress::diagrams::member_diagram(&network, &condition_id, edge_id))
        }
        Command::ReviewLoadPath { network, condition_id, steps_per_leg, cycles } => {
            from_result(piping_stress::review_load_path(&network, &condition_id, steps_per_leg, cycles))
        }
        Command::ReviewPressureCycle {
            network,
            from_condition,
            to_condition,
            steps_per_leg,
            cycles,
            bend_openings,
            wall_contact,
            wall_tee_model,
        } => {
            use piping_stress::pressure_cycle::{review_with_bend_openings, review_with_wall_tees};
            if wall_contact {
                from_result(review_with_wall_tees(
                    &network, &from_condition, &to_condition, steps_per_leg, cycles,
                    &bend_openings, wall_tee_model.unwrap_or_default(),
                ))
            } else if wall_tee_model.is_some() {
                from_result::<()>(Err("wallTeeModel requires wallContact".into()))
            } else {
                from_result(review_with_bend_openings(
                    &network, &from_condition, &to_condition, steps_per_leg, cycles, &bend_openings,
                ))
            }
        },
        Command::ReviewTeeDirection { network, condition_id, options } => {
            from_result(piping_stress::tee_direction::review(&network, condition_id.as_deref(), &options))
        }
        Command::CompareWeldingTees { network, condition_id } => {
            from_result(piping_stress::tee_comparison::compare(&network, &condition_id))
        }
        Command::ReviewRackCoupling { network, condition_id, study, rack_second_order } => {
            from_result(piping_stress::rack_coupling::review_with(&network, &condition_id, &study, rack_second_order))
        }
        Command::ReviewLargeRotation { network, condition_id, increments, divisions, enable_bourdon, enable_contact, mesh_only, enable_revolute, curved_trial, rotation_vector_stops, pin_midpoint_tolerance_mm, bend_k_90deg_note3, plain_junction_node, bilateral_guide_nodes } => {
            if enable_bourdon || enable_contact || mesh_only || enable_revolute || curved_trial
                || rotation_vector_stops || pin_midpoint_tolerance_mm.is_some() || bend_k_90deg_note3
                || plain_junction_node.is_some() || !bilateral_guide_nodes.is_empty()
            {
                return from_result::<()>(Err("Extended large-rotation options are unavailable for the mechanical frame review.".into()));
            }
            from_result(piping_stress::rotation::review_large_rotation(&network, &condition_id, increments, divisions))
        }
        Command::CheckPipelineCode {
            network,
            pipeline,
            options,
            occasional,
        } => {
            let code = pipeline.code;
            let pipeline_opts = pipeline.clone();
            let opts = StressOptions {
                pipeline_code: Some(pipeline),
                ..options
            };
            match solve_stress(&network, &opts) {
                Ok(res) => match res.pipeline {
                    Some(mut p) => {
                        let occasional_results = match piping_stress::pipeline_codes::check_pipeline_occasional(
                            &network,
                            &opts,
                            &pipeline_opts,
                            &occasional,
                        ) {
                            Ok(r) => r,
                            Err(message) => return CommandResponse::Error { message, details: None },
                        };
                        // Report the pipeline checks, not the separate B31.3 verdict.
                        // Retain every geometry hold, even outside the governing case.
                        for case in &occasional_results {
                            p.geometry.ignored_bend_nodes.extend(&case.geometry.ignored_bend_nodes);
                            p.geometry.unverified_sif_nodes.extend(&case.geometry.unverified_sif_nodes);
                        }
                        p.verified &= res.converged && occasional_results.iter().all(|r| r.verified);
                        p.passed &= p.verified && occasional_results.iter().all(|r| r.passed);
                        let mut data = match serde_json::to_value(&p) {
                            Ok(v) => v,
                            Err(e) => return CommandResponse::Error { message: e.to_string(), details: None },
                        };
                        if let Value::Object(map) = &mut data {
                            if !occasional_results.is_empty() {
                                let max_ratio = occasional_results
                                    .iter()
                                    .map(|r| r.max_ratio)
                                    .fold(p.max_ratio, f64::max);
                                map.insert("occasional".into(), json!(occasional_results));
                                map.insert("maxRatio".into(), json!(max_ratio));
                                map.insert("steadyMaxRatio".into(), json!(p.max_ratio));
                            }
                            map.insert("converged".into(), json!(res.converged));
                            map.insert("maxDisplacementM".into(), json!(res.max_displacement_m));
                            map.insert("solverWarnings".into(), json!(res.warnings));
                            map.insert("provenance".into(), json!(provenance_pipeline(code)));
                        }
                        CommandResponse::Ok { data }
                    }
                    None => CommandResponse::Error {
                        message: "The stress solve returned no pipeline result.".into(),
                        details: None,
                    },
                },
                Err(message) => CommandResponse::Error { message, details: None },
            }
        }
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
        Command::RelievePumpNozzles {
            network,
            constraints,
            max_rests,
        } => match relieve_pump_nozzle_loads(&network, &constraints, max_rests) {
            Ok(relief) => ok_json(&json!({
                "network": relief.network,
                "evaluation": relief.evaluation,
                "addedRests": relief.added_rests,
            })),
            Err(message) => CommandResponse::Error {
                message,
                details: None,
            },
        },
        Command::OptimizeSupports {
            network,
            constraints,
            options,
        } => from_result(optimize_supports(&network, &constraints, &options)),
        Command::OptimizeSupportsExact {
            network,
            constraints,
            options,
        } => match optimize_supports_exact(&network, &constraints, &options) {
            Ok(out) => {
                let mut data = serde_json::to_value(&out).unwrap_or(Value::Null);
                if let Value::Object(map) = &mut data {
                    map.insert(
                        "provenance".into(),
                        serde_json::to_value(provenance_exact_supports()).unwrap_or(Value::Null),
                    );
                }
                CommandResponse::Ok { data }
            }
            Err(message) => CommandResponse::Error { message, details: None },
        },
        Command::SizeExpansionLoop {
            network,
            edge_id,
            side,
            constraints,
        } => from_result(size_expansion_loop(&network, edge_id, side, &constraints)),
        Command::GenerateReport {
            network,
            constraints,
            occasional,
            condition_index,
            hydrotest_pressure_pa,
        } => match evaluate_coupled(&network, &constraints) {
            Ok(eval) => {
                let opts = constraints.stress_options.clone().unwrap_or_default();
                let mut extras = ReportExtras::default();
                if !occasional.is_empty() {
                    let cond = match select_condition(&network, condition_index) {
                        Ok(c) => c,
                        Err(message) => return CommandResponse::Error { message, details: None },
                    };
                    for case in &occasional {
                        match solve_occasional(&network, &cond, case, &opts) {
                            Ok(r) => extras.occasional.push(r),
                            Err(message) => {
                                return CommandResponse::Error {
                                    message: format!("Occasional case '{}': {message}", case.name),
                                    details: None,
                                }
                            }
                        }
                    }
                }
                if let Some(p) = hydrotest_pressure_pa {
                    match solve_hydrotest(&network, p, &opts) {
                        Ok(r) => extras.hydrotest = Some(r),
                        Err(message) => {
                            return CommandResponse::Error {
                                message: format!("Hydrotest: {message}"),
                                details: None,
                            }
                        }
                    }
                }
                let markdown = render_markdown_report_with(&network, &eval, &extras);
                let html = render_html_report(&network, &eval, &extras);
                let element_checks = element_checks(&network, &eval, &extras);
                match serde_json::to_value(&eval) {
                    Ok(evaluation) => CommandResponse::Ok {
                        data: json!({
                            "markdown": markdown,
                            "html": html,
                            "elementChecks": element_checks,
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
        Command::ImportCaesarXml {
            content,
            infer_b169_reducers,
            reducer_elements,
        } => from_result(import_caesar_input_xml_with(
            &content,
            CaesarXmlOptions {
                infer_b169_reducers,
                reducer_elements,
            },
        )),
        Command::SolveOccasional {
            network,
            condition_index,
            load_case,
            options,
        } => {
            let cond = match select_condition(&network, condition_index) {
                Ok(c) => c,
                Err(message) => return CommandResponse::Error { message, details: None },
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
        Command::SupportLoadSheet {
            network,
            condition_index,
            options,
            sheet_options,
            stabileo_origin_m,
            stabileo_export: export_options,
        } => {
            let mut export_options = export_options.unwrap_or_default();
            if let Some(origin) = stabileo_origin_m {
                if export_options.placement.origin_m != [0.0; 3] && export_options.placement.origin_m != origin {
                    return CommandResponse::Error {
                        message: "give the origin once: stabileoOriginM or stabileoExport.placement.originM".into(),
                        details: None,
                    };
                }
                export_options.placement.origin_m = origin;
            }
            let cond = match select_condition(&network, condition_index) {
                Ok(c) => c,
                Err(message) => return CommandResponse::Error { message, details: None },
            };
            let opts = options.unwrap_or_default();
            match support_load_sheet(&network, &cond, &opts, &sheet_options) {
                Ok(sheet) => match serde_json::to_value(&sheet) {
                    Ok(Value::Object(mut map)) => {
                        if let Some(issue) = sheet.transfer_issue() {
                            map.insert("transferIssue".into(), json!(issue));
                        } else {
                            let export = match stabileo_export(&sheet, &export_options) {
                                Ok(e) => e,
                                Err(message) => return CommandResponse::Error { message, details: None },
                            };
                            map.insert("stabileoFragment".into(), json!(export.fragment));
                            if export_options.structural_model.is_some() || !export_options.placement.is_identity() {
                                map.insert("stabileoExport".into(), serde_json::to_value(&export).unwrap_or(Value::Null));
                            }
                        }
                        map.insert(
                            "provenance".into(),
                            serde_json::to_value(provenance_support_loads()).unwrap_or(Value::Null),
                        );
                        CommandResponse::Ok { data: Value::Object(map) }
                    }
                    Ok(other) => CommandResponse::Ok { data: other },
                    Err(e) => CommandResponse::Error { message: e.to_string(), details: None },
                },
                Err(message) => CommandResponse::Error { message, details: None },
            }
        }
        Command::SupportLoadEnvelope { sheets } => match support_load_envelope(&sheets) {
            Ok(envelope) => match serde_json::to_value(&envelope) {
                Ok(data) => CommandResponse::Ok { data },
                Err(e) => CommandResponse::Error { message: e.to_string(), details: None },
            },
            Err(message) => CommandResponse::Error { message, details: None },
        },
        Command::ExportStabileoLoads { sheet, options } => match stabileo_export(&sheet, &options) {
            Ok(export) => match serde_json::to_value(&export) {
                Ok(data) => CommandResponse::Ok { data },
                Err(e) => CommandResponse::Error { message: e.to_string(), details: None },
            },
            Err(message) => CommandResponse::Error { message, details: None },
        },
        Command::ScreenFlexibilityEq16 { network, options } => {
            match piping_stress::screening::screen_eq16(&network, &options.unwrap_or_default()) {
                Ok(conditions) => CommandResponse::Ok {
                    data: json!({ "conditions": conditions, "provenance": provenance_eq16() }),
                },
                Err(message) => CommandResponse::Error { message, details: None },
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
                            // Seamless A312 TP321 over 10 mm has its own Table A-1M line.
                            let wall = match &edge.kind {
                                piping_ir::EdgeKind::Pipe { dn, schedule, .. } => {
                                    piping_ir::lookup_pipe(*dn, schedule).map_or(0.0, |d| d.wall_m)
                                }
                                _ => 0.0,
                            };
                            let sc = mat.allowable_mpa_for_wall(network.install_temperature_c, wall);
                            let sh = mat.allowable_mpa_for_wall(cond0.temperature_c, wall);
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
        Command::ReviewFlangeContact { input } => {
            match review_flange_contact(input) {
                Ok(result) => ok_with_provenance(&result, provenance_flange_contact()),
                Err(message) => CommandResponse::Error { message, details: None },
            }
        }
        Command::ReviewFlanges { network, flanges, options } => {
            match review_flanges(&network, &flanges, &options) {
                Ok(result) => ok_with_provenance(&result, provenance_flange_leakage()),
                Err(message) => CommandResponse::Error { message, details: None },
            }
        }
        Command::CheckFlangeDesign { input, network, location, options } => {
            let model = match (network.as_ref(), location) {
                (Some(network), Some(location)) => Some((network, location, &options)),
                (None, None) => None,
                _ => return CommandResponse::Error {
                    message: "Supply network and flange location together".into(),
                    details: None,
                },
            };
            match check_flange_design(&input, model) {
                Ok(result) => ok_with_provenance(&result, provenance_flange_design()),
                Err(message) => CommandResponse::Error { message, details: None },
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
        Command::ReviewVerticalPump { input } => match piping_stress::api610::vertical::review(&input) {
            Ok(reading) => ok_with_provenance(&reading, vertical_provenance()),
            Err(message) => CommandResponse::Error { message, details: None },
        },
        Command::CheckApi610 {
            suction,
            discharge,
            shaft_axis,
            pump_center,
        } => {
            if let Some(reason) = piping_stress::api610::shaft_issue(shaft_axis) {
                return CommandResponse::Error {
                    message: format!("shaftAxis: {reason}"),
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
        Command::CheckVesselNozzles {
            network,
            nozzles,
            options,
            apply_flexibility,
        } => match check_vessel_nozzles(&network, &options, &nozzles, apply_flexibility) {
            Ok(report) => {
                let markdown = render_vessel_nozzle_markdown(&report);
                match serde_json::to_value(&report) {
                    Ok(Value::Object(mut map)) => {
                        map.insert("markdown".into(), json!(markdown));
                        map.insert("provenance".into(), json!(provenance_vessel_nozzles()));
                        CommandResponse::Ok { data: Value::Object(map) }
                    }
                    Ok(_) => CommandResponse::Error { message: "unexpected vessel nozzle result shape".into(), details: None },
                    Err(e) => CommandResponse::Error { message: e.to_string(), details: None },
                }
            }
            Err(message) => CommandResponse::Error { message, details: None },
        },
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
            Ok(pcf) => {
                let mut output = json!({
                    "pcf": pcf,
                    "lineCount": pcf.lines().count(),
                    "byteLength": pcf.len(),
                });
                let rates = &network.stress_data.line_stop_stiffness_kn_m;
                let mut warnings: Vec<_> = rates.iter().map(|(id, k)| format!(
                    "PCF omits the entered axial stiffness of line stop N{id} ({k} kN/m). Keep the project JSON and restore this value before comparing reactions."
                )).collect();
                for (id, kind) in &network.stress_data.pending_branch_sifs {
                    warnings.push(format!("PCF omits the unresolved {kind:?} declaration at N{id}. Keep the project JSON and verify the branch SIF."));
                }
                if !warnings.is_empty() {
                    output["warnings"] = json!(warnings);
                }
                ok_json(&output)
            }
            Err(message) => CommandResponse::Error {
                message,
                details: None,
            },
        },
        Command::ExportCii { network, options } => from_result(export_cii(&network, &options)),
        Command::RenderIsometricSvg {
            network,
            mut options,
            include_stress_ratios,
        } => {
            let (scope, warnings) = crate::isometric_review::overlay(
                &network, &mut options, include_stress_ratios,
            );
            let svg = render_isometric_svg_with_scope(&network, &options, scope);
            ok_json(&json!({
                "svg": svg,
                "warnings": warnings,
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
        Command::SolveCirsocSeismic {
            network,
            condition_index,
            spec,
            direction_xy,
            options,
        } => {
            let cond = match resolve_condition(&network, condition_index) {
                Ok(cond) => cond,
                Err(err) => return err,
            };
            match solve_cirsoc_seismic(
                &network,
                &cond,
                &spec,
                direction_xy,
                &options.unwrap_or_default(),
            ) {
                Ok(result) => ok_with_provenance(&result, provenance_cirsoc_seismic()),
                Err(message) => CommandResponse::Error {
                    message,
                    details: None,
                },
            }
        }
        Command::SolveCirsocWind {
            network,
            condition_index,
            spec,
            options,
        } => {
            let cond = match resolve_condition(&network, condition_index) {
                Ok(cond) => cond,
                Err(err) => return err,
            };
            match solve_cirsoc_wind(&network, &cond, &spec, &options.unwrap_or_default()) {
                Ok(result) => ok_with_provenance(&result, provenance_cirsoc_wind()),
                Err(message) => CommandResponse::Error {
                    message,
                    details: None,
                },
            }
        }
        Command::SolveCirsocResponseSpectrum {
            network,
            site,
            modal_options,
            direction_xy,
            combination_rule,
            occasional_check: true,
            condition_index,
            options,
            k_factor,
        } => {
            let cond = match resolve_condition(&network, condition_index) {
                Ok(c) => c,
                Err(err) => return err,
            };
            match solve_cirsoc_response_spectrum_occasional(
                &network,
                &cond,
                &modal_options,
                &site,
                direction_xy,
                combination_rule,
                &options.unwrap_or_default(),
                k_factor,
            ) {
                Ok(result) => ok_with_provenance(&result, provenance_cirsoc_spectrum()),
                Err(message) => CommandResponse::Error {
                    message,
                    details: None,
                },
            }
        }
        Command::SolveCirsocResponseSpectrum {
            network,
            site,
            modal_options,
            direction_xy,
            combination_rule,
            ..
        } => match solve_cirsoc_response_spectrum(
            &network,
            &modal_options,
            &site,
            direction_xy,
            combination_rule,
        ) {
            Ok(result) => ok_with_provenance(&result, provenance_cirsoc_spectrum()),
            Err(message) => CommandResponse::Error {
                message,
                details: None,
            },
        },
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
        Command::SolveResponseSpectrumOccasional {
            network,
            condition_index,
            modal_options,
            spectrum,
            options,
            k_factor,
        } => {
            let cond = match resolve_condition(&network, condition_index) {
                Ok(c) => c,
                Err(err) => return err,
            };
            let opts = options.unwrap_or_default();
            match solve_response_spectrum_occasional(
                &network,
                &cond,
                &modal_options,
                &spectrum,
                &opts,
                k_factor,
            ) {
                Ok(res) => ok_with_provenance(&res, provenance_spectrum_occasional()),
                Err(message) => CommandResponse::Error {
                    message,
                    details: None,
                },
            }
        }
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

fn default_max_relief_rests() -> usize {
    4
}
