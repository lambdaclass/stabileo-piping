//! WebAssembly (`wasm-bindgen`) bindings for the Stabileo Piping v2 engineering engine.
//!
//! All JSON-returning exports emit the standard [`piping_api::CommandResponse`] envelope:
//! `{ "status": "ok", "data": ... }` or `{ "status": "error", "message": "...", "details"?: ... }`.

use piping_api::{
    describe_tools, execute, execute_json, load_example, render_markdown_report, Command,
    CommandResponse,
};
use piping_hydraulics::{solve_hydraulics, HydraulicOptions};
use piping_interop::{
    detect_and_import, export_pcf, generate_bom, render_bom_csv, render_bom_markdown,
    ImportFormat, ImportSummary, ImportWarning, IsometricSheetOptions,
};
use piping_ir::{
    validate_network, Fluid, MaterialSpec, NodeId, ObstacleBox, OperatingCondition, PipingNetwork,
    Vec3,
};
use piping_optimize::{
    build_routed_network, evaluate_coupled, place_supports_for_spans, route_manifold_3d,
    route_pipe_3d, CoupledConstraints, ManifoldRequest, RouteOptions, RouteRequest,
};
use piping_stress::dynamics::{solve_modal_piping, ModalOptions};
use piping_stress::nozzles::VesselNozzleSpec;
use piping_stress::springs::MAX_VARIABILITY;
use piping_stress::{design_spring_hangers, StressOptions};
use piping_thermal::{solve_thermal, ThermalOptions};
use serde::Deserialize;
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;

fn serialize_response(resp: CommandResponse) -> String {
    serde_json::to_string(&resp).unwrap_or_else(|err| {
        format!(
            "{{\"status\":\"error\",\"message\":\"Failed to serialize response: {}\"}}",
            err
        )
    })
}

fn ok_response(data: Value) -> String {
    serialize_response(CommandResponse::Ok { data })
}

fn err_response(message: impl Into<String>, details: Option<Value>) -> String {
    serialize_response(CommandResponse::Error {
        message: message.into(),
        details,
    })
}

/// Exact catalog lookup for quantity comparisons. Never substitute another schedule.
#[wasm_bindgen]
pub fn pipe_metal_area_m2(dn: u32, schedule: &str) -> Option<f64> {
    piping_ir::catalog::lookup_pipe(dn, schedule).map(|dims| dims.area_metal_m2)
}

/// Return the `piping-wasm` crate version string.
#[wasm_bindgen]
pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// Return MCP-compatible tool definitions for every engine command in a `CommandResponse` envelope.
#[wasm_bindgen]
pub fn describe_tools_json() -> String {
    ok_response(describe_tools())
}

/// The Markdown calculation report as one standalone printable HTML page (the CLI's
/// `--report-html`): no scripts, no external resources; print it to PDF from a browser.
#[wasm_bindgen]
pub fn report_markdown_to_html(title: &str, markdown: &str) -> String {
    piping_api::html::markdown_to_html(title, markdown)
}

/// Execute any JSON command supported by `piping-api` and return the serialized `CommandResponse`.
#[wasm_bindgen]
pub fn execute_command_json(raw_json: &str) -> String {
    execute_json(raw_json)
}

/// Run the flange design command from a JSON object with input and optional network/location.
#[wasm_bindgen]
pub fn check_flange_design_json(request_json: &str) -> String {
    let mut request: serde_json::Map<String, Value> = match serde_json::from_str(request_json) {
        Ok(request) => request,
        Err(err) => return err_response(format!("Invalid flange design request: {err}"), None),
    };
    request.insert("command".into(), json!("checkFlangeDesign"));
    execute_json(&Value::Object(request).to_string())
}

/// Load a built-in example network (`"pump-to-vessel"` or `"loop-network"`), run coupled
/// hydraulic + ASME B31.3 stress + clearance evaluation, and render the Markdown report.
#[wasm_bindgen]
pub fn load_example_bundle_json(name: &str) -> String {
    let network = match load_example(name) {
        Ok(net) => net,
        Err(message) => {
            return err_response(
                message,
                Some(json!({
                    "availableExamples": ["pump-to-vessel", "loop-network"]
                })),
            );
        }
    };

    // Return the same component readings as a subsequent workbench solve.
    let constraints = CoupledConstraints {
        hydraulic_options: Some(HydraulicOptions {
            include_loss_details: true,
            ..HydraulicOptions::default()
        }),
        ..CoupledConstraints::default()
    };
    let evaluation = match evaluate_coupled(&network, &constraints) {
        Ok(eval) => eval,
        Err(message) => return err_response(message, None),
    };
    let report = render_markdown_report(&network, &evaluation);

    ok_response(json!({
        "network": network,
        "evaluation": evaluation,
        "report": report,
    }))
}

// Keep the workbench's network JSON stable for comparisons and fingerprints.
// Object keys inside evaluation follow the result structs' declaration order.
// Serialize the tables and Markdown directly, without building a second copy
// of all results in serde_json::Value.
fn evaluation_response(
    network: &PipingNetwork,
    evaluation: &piping_optimize::CoupledEvaluation,
    report: &str,
) -> String {
    #[derive(serde::Serialize)]
    struct Bundle<'a> {
        evaluation: &'a piping_optimize::CoupledEvaluation,
        network: Value,
        report: &'a str,
    }

    #[derive(serde::Serialize)]
    struct Success<'a> {
        status: &'static str,
        data: Bundle<'a>,
    }

    serde_json::to_value(network)
        .and_then(|network| {
            serde_json::to_string(&Success {
                status: "ok",
                data: Bundle {
                    evaluation,
                    network,
                    report,
                },
            })
        })
        .unwrap_or_else(|err| err_response(format!("Failed to serialize response: {err}"), None))
}

/// Validate a `PipingNetwork` JSON document, run coupled evaluation with optional
/// `CoupledConstraints` JSON (defaulting when empty or `"{}"`), and render the Markdown report.
#[wasm_bindgen]
pub fn evaluate_network_json(network_json: &str, constraints_json: &str) -> String {
    let network: PipingNetwork = match serde_json::from_str(network_json) {
        Ok(net) => net,
        Err(err) => return err_response(format!("Invalid network JSON: {err}"), None),
    };

    let constraints_trimmed = constraints_json.trim();
    let constraints: CoupledConstraints =
        if constraints_trimmed.is_empty() || constraints_trimmed == "{}" {
            CoupledConstraints::default()
        } else {
            match serde_json::from_str(constraints_trimmed) {
                Ok(c) => c,
                Err(err) => return err_response(format!("Invalid constraints JSON: {err}"), None),
            }
        };

    if let Err(errors) = validate_network(&network) {
        return err_response(
            format!("Network validation failed with {} error(s).", errors.len()),
            serde_json::to_value(&errors).ok(),
        );
    }

    let evaluation = match evaluate_coupled(&network, &constraints) {
        Ok(eval) => eval,
        Err(message) => return err_response(message, None),
    };
    let report = render_markdown_report(&network, &evaluation);

    evaluation_response(&network, &evaluation, &report)
}

/// Auto-detect and import a piping file dropped in the browser (JSON `PipingNetwork`,
/// JSON bundle containing `network`, ISOGEN PCF, or CAESAR II `.cii`), validate it,
/// run coupled analysis, and render the Markdown report.
///
/// If validation or coupled evaluation fails on an imported topology, returns an error
/// envelope whose `details` still carries the imported `network`, `format`, `warnings`,
/// and `summary` for inspection.
#[wasm_bindgen]
pub fn import_text_and_solve_json(content: &str) -> String {
    import_text_and_solve_with_options_json(content, "{}")
}

/// Import options for [`import_text_and_solve_with_options_json`].
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct ImportTextOptions {
    /// CAESAR II XML input: read B16.9 Table 11 reducer lengths as reducers.
    infer_b169_reducers: bool,
    reducer_elements: Vec<[usize; 2]>,
    /// Display name for an otherwise anonymous CAESAR II import.
    cii_name: Option<String>,
    /// Use the project's fluid model and retain calculated loss details in the web editor.
    workbench_hydraulics: bool,
}

// Flatten keeps pairs until StressCase can reject duplicate node keys. A
// serde_json::Value would silently keep only the last vector for that node.
// Keep each parse error with its candidate: only an absent "network" allows
// falling back to "data.network", and a valid direct network wins over both.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct JsonImport {
    #[serde(default)]
    command: Value,
    #[serde(default)]
    import_format: Value,
    #[serde(flatten, deserialize_with = "read_network")]
    direct: Result<PipingNetwork, String>,
    #[serde(flatten)]
    bundle: NetworkBundle,
    #[serde(flatten)]
    response: Option<NetworkResponse>,
}

#[derive(Deserialize)]
struct NetworkBundle {
    #[serde(default, deserialize_with = "read_present_network")]
    network: Option<Result<PipingNetwork, String>>,
}

#[derive(Deserialize)]
struct NetworkResponse {
    data: NetworkData,
}

// Require an object here: the old /data/network lookup never followed arrays.
#[derive(Deserialize)]
struct NetworkData {
    #[serde(flatten)]
    bundle: NetworkBundle,
}

fn read_network<'de, D: serde::Deserializer<'de>>(
    de: D,
) -> Result<Result<PipingNetwork, String>, D::Error> {
    Ok(PipingNetwork::deserialize(de).map_err(|err| err.to_string()))
}

fn read_present_network<'de, D: serde::Deserializer<'de>>(
    de: D,
) -> Result<Option<Result<PipingNetwork, String>>, D::Error> {
    read_network(de).map(Some)
}

/// [`import_text_and_solve_json`] with options as JSON (`{"inferB169Reducers": bool}`).
#[wasm_bindgen]
pub fn import_text_and_solve_with_options_json(content: &str, options_json: &str) -> String {
    let options: ImportTextOptions = match serde_json::from_str(options_json) {
        Ok(o) => o,
        Err(err) => return err_response(format!("Invalid import options: {err}"), None),
    };
    let trimmed = content.trim();
    if trimmed.is_empty() {
        return err_response("Input content is empty.", None);
    }

    let mut stress_review = false;
    let (format, mut network, warnings, summary): (
        String,
        PipingNetwork,
        Vec<ImportWarning>,
        Option<ImportSummary>,
    ) = if trimmed.starts_with('{') {
        let parsed: JsonImport = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(err) => return err_response(format!("Invalid JSON input: {err}"), None),
        };
        stress_review = parsed.command.as_str() == Some("compareWeldingTees")
            || parsed.import_format.as_str() == Some("stress");
        let net_res = parsed.direct.or_else(|direct_err| {
            parsed
                .bundle
                .network
                .or_else(|| parsed.response.and_then(|response| response.data.bundle.network))
                .unwrap_or(Err(direct_err))
        });
        match net_res {
            Ok(net) => ("json".to_string(), net, Vec::new(), None),
            Err(err) => {
                return err_response(format!("Failed to parse PipingNetwork JSON: {err}"), None);
            }
        }
    } else {
        let imported = if (options.infer_b169_reducers || !options.reducer_elements.is_empty())
            && piping_interop::caesar_xml::is_caesar_input_xml(content)
        {
            piping_interop::caesar_xml::import_caesar_input_xml_with(
                content,
                piping_interop::caesar_xml::CaesarXmlOptions {
                    infer_b169_reducers: options.infer_b169_reducers,
                    reducer_elements: options.reducer_elements,
                },
            )
        } else {
            detect_and_import(content)
        };
        match imported {
            Ok(res) => {
                let fmt = match res.summary.format {
                    ImportFormat::Pcf => "pcf",
                    ImportFormat::Cii => "cii",
                }
                .to_string();
                (fmt, res.network, res.warnings, Some(res.summary))
            }
            Err(message) => return err_response(message, None),
        }
    };

    if format == "cii" && network.name == "Imported CAESAR II" {
        if let Some(name) = options.cii_name.filter(|s| !s.trim().is_empty()) {
            network.name = name;
        }
    }
    if let Err(errors) = validate_network(&network) {
        // Explicit structural requests may lack a hydraulic reference. Never
        // promote another validation failure or an embedded evaluation.
        if stress_review && matches!(errors.as_slice(), [piping_ir::ValidationError::NoFixedHeadNode]) {
            return err_response(
                "Stress-only model. No hydraulic pressure reference was specified.",
                Some(json!({
                    "validatedGeometry": true,
                    "format": "stress",
                    "network": network,
                    "warnings": [{"code": "stressOnly", "message": "Structural review only. No hydraulic results or design approval."}],
                })),
            );
        }
        return err_response(
            format!(
                "Imported network validation failed with {} error(s).",
                errors.len()
            ),
            Some(json!({
                "format": format,
                "warnings": warnings,
                "summary": summary,
                "network": network,
                "validationErrors": errors,
            })),
        );
    }

    // Choose from the validated network, never from an old evaluation or the
    // constraints recorded in a saved project. Other clients retain their defaults.
    let mut constraints = CoupledConstraints::default();
    if options.workbench_hydraulics {
        constraints.hydraulic_options = Some(HydraulicOptions {
            use_fluid_properties: network.fluid.property_model.is_some(),
            include_loss_details: true,
            ..HydraulicOptions::default()
        });
    }
    let evaluation = match evaluate_coupled(&network, &constraints) {
        Ok(eval) => eval,
        Err(message) => {
            return err_response(
                message,
                Some(json!({
                    "validatedGeometry": true,
                    "format": if stress_review { "stress" } else { format.as_str() },
                    "warnings": warnings,
                    "summary": summary,
                    "network": network,
                })),
            );
        }
    };

    let report = render_markdown_report(&network, &evaluation);

    let mut result = json!({
        "format": format,
        "warnings": warnings,
        "summary": summary,
        "network": network,
        "evaluation": evaluation,
        "report": report,
    });
    if let Some(hydraulics) = constraints.hydraulic_options {
        result["workbenchHydraulics"] = json!({
            "useFluidProperties": hydraulics.use_fluid_properties,
            "includeLossDetails": hydraulics.include_loss_details,
        });
    }
    ok_response(result)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RouteAndBuildRequest {
    #[serde(default)]
    name: Option<String>,
    start: Vec3,
    end: Vec3,
    #[serde(default)]
    start_direction: Option<Vec3>,
    #[serde(default)]
    end_direction: Option<Vec3>,
    #[serde(default)]
    dn: Option<u32>,
    #[serde(default)]
    schedule: Option<String>,
    #[serde(default)]
    preferred_elevation_z: Option<f64>,
    #[serde(default)]
    min_clearance_m: Option<f64>,
    #[serde(default)]
    bend_penalty_m: Option<f64>,
    #[serde(default)]
    obstacles: Vec<ObstacleBox>,
    #[serde(default)]
    existing_pipes: Vec<(Vec3, Vec3, f64)>,
    #[serde(default)]
    temperature_c: Option<f64>,
    #[serde(default)]
    pressure_pa: Option<f64>,
    #[serde(default)]
    reservoir_head_m: Option<f64>,
    #[serde(default)]
    demand_m3_s: Option<f64>,
    #[serde(default)]
    auto_place_supports: Option<bool>,
}

/// Route a collision-free 3D orthogonal pipe path, build a validated `PipingNetwork`,
/// optionally insert ASME B31.1 intermediate span supports, run coupled hydraulic + stress
/// + clearance evaluation, and render the Markdown report.
#[wasm_bindgen]
pub fn route_and_build_network_json(req_json: &str) -> String {
    let req: RouteAndBuildRequest = match serde_json::from_str(req_json) {
        Ok(r) => r,
        Err(err) => return err_response(format!("Invalid route request JSON: {err}"), None),
    };

    let name = req
        .name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Auto-Routed 3D Pipe".to_string());
    let dn = req.dn.unwrap_or(150);
    let schedule = req.schedule.unwrap_or_else(|| "40".to_string());
    let min_clearance_m = req.min_clearance_m.unwrap_or(0.15);
    let bend_penalty_m = req.bend_penalty_m.unwrap_or(1.5);
    let temperature_c = req.temperature_c.unwrap_or(120.0);
    let pressure_pa = req.pressure_pa.unwrap_or(1_000_000.0);
    let reservoir_head_m = req.reservoir_head_m.unwrap_or(110.0);
    let demand_m3_s = req.demand_m3_s.unwrap_or(0.025);
    let auto_place_supports = req.auto_place_supports.unwrap_or(true);

    let route_request = RouteRequest {
        start: req.start,
        end: req.end,
        start_direction: req.start_direction,
        end_direction: req.end_direction,
        obstacles: req.obstacles.clone(),
        existing_pipes: req.existing_pipes,
        options: RouteOptions {
            dn,
            schedule: schedule.clone(),
            min_clearance_m,
            bend_penalty_m,
            preferred_elevation_z: req.preferred_elevation_z,
            ..RouteOptions::default()
        },
    };

    let route = match route_pipe_3d(&route_request) {
        Ok(r) => r,
        Err(message) => return err_response(message, None),
    };

    let fluid = if temperature_c >= 100.0 {
        Fluid::hot_water_150c()
    } else {
        Fluid::water_20c()
    };

    let condition = OperatingCondition {
        id: "OPE1".to_string(),
        name: "Operating".to_string(),
        temperature_c,
        pressure_pa,
        cycles: 7_000,
    };

    let built_network = match build_routed_network(
        name,
        &route,
        dn,
        &schedule,
        fluid,
        MaterialSpec::a106_gr_b(),
        condition,
        reservoir_head_m,
        demand_m3_s,
        req.obstacles,
    ) {
        Ok(net) => net,
        Err(message) => return err_response(message, None),
    };

    let (network, added_supports) = if auto_place_supports {
        place_supports_for_spans(&built_network)
    } else {
        (built_network, 0)
    };

    let constraints = CoupledConstraints {
        min_clearance_m,
        ..CoupledConstraints::default()
    };

    let evaluation = match evaluate_coupled(&network, &constraints) {
        Ok(eval) => eval,
        Err(message) => {
            return err_response(
                message,
                Some(json!({
                    "route": route,
                    "network": network,
                    "addedSupports": added_supports,
                })),
            );
        }
    };

    let report = render_markdown_report(&network, &evaluation);

    ok_response(json!({
        "route": route,
        "network": network,
        "addedSupports": added_supports,
        "evaluation": evaluation,
        "report": report,
    }))
}

/// Solve steady-state 1D cylindrical pipe heat transfer & nodal mixing from hydraulic flows.
#[wasm_bindgen]
pub fn solve_thermal_json(network_json: &str, options_json: &str) -> String {
    let network: PipingNetwork = match serde_json::from_str(network_json) {
        Ok(net) => net,
        Err(err) => return err_response(format!("Invalid network JSON: {err}"), None),
    };
    let trimmed = options_json.trim();
    let options: ThermalOptions = if trimmed.is_empty() || trimmed == "{}" {
        ThermalOptions::default()
    } else {
        match serde_json::from_str(trimmed) {
            Ok(o) => o,
            Err(err) => return err_response(format!("Invalid thermal options JSON: {err}"), None),
        }
    };
    let hydraulics = match solve_hydraulics(&network, &HydraulicOptions::default()) {
        Ok(h) => h,
        Err(msg) => return err_response(msg, None),
    };
    let thermal = match solve_thermal(&network, &hydraulics, &options) {
        Ok(t) => t,
        Err(msg) => return err_response(msg, None),
    };
    let edge_temps = thermal.edge_mean_temperatures_c();
    ok_response(json!({
        "thermal": thermal,
        "hydraulics": hydraulics,
        "edgeMeanTemperaturesC": edge_temps,
    }))
}

/// Export a `PipingNetwork` JSON document to standard ISOGEN metric PCF text.
#[wasm_bindgen]
pub fn export_pcf_json(network_json: &str) -> String {
    let network: PipingNetwork = match serde_json::from_str(network_json) {
        Ok(net) => net,
        Err(err) => return err_response(format!("Invalid network JSON: {err}"), None),
    };
    match export_pcf(&network) {
        Ok(pcf) => ok_response(json!({
            "pcf": pcf,
            "lineCount": pcf.lines().count(),
            "byteLength": pcf.len(),
        })),
        Err(msg) => err_response(msg, None),
    }
}

/// Export a network to CAESAR II neutral text, with optional export options.
#[wasm_bindgen]
pub fn export_cii_json(network_json: &str, options_json: &str) -> String {
    let network = match serde_json::from_str(network_json) {
        Ok(network) => network,
        Err(err) => return err_response(format!("Invalid network JSON: {err}"), None),
    };
    let options = if options_json.trim().is_empty() {
        Default::default()
    } else {
        match serde_json::from_str(options_json) {
            Ok(options) => options,
            Err(err) => return err_response(format!("Invalid CII export options JSON: {err}"), None),
        }
    };
    match piping_interop::export_cii(&network, &options) {
        Ok(export) => ok_response(json!(export)),
        Err(msg) => err_response(msg, None),
    }
}

/// Render an annotated ISO A3 isometric engineering drawing SVG for a `PipingNetwork`.
#[wasm_bindgen]
pub fn render_isometric_svg_json(network_json: &str, options_json: &str) -> String {
    let network: PipingNetwork = match serde_json::from_str(network_json) {
        Ok(net) => net,
        Err(err) => return err_response(format!("Invalid network JSON: {err}"), None),
    };
    let trimmed = options_json.trim();
    let options: IsometricSheetOptions = if trimmed.is_empty() || trimmed == "{}" {
        IsometricSheetOptions::default()
    } else {
        match serde_json::from_str(trimmed) {
            Ok(o) => o,
            Err(err) => return err_response(format!("Invalid isometric options JSON: {err}"), None),
        }
    };
    serialize_response(execute(Command::RenderIsometricSvg {
        network,
        options,
        include_stress_ratios: true,
    }))
}

/// Generate a BOM / Material Take-Off schedule (JSON, CSV, and Markdown) from a `PipingNetwork`.
#[wasm_bindgen]
pub fn generate_bom_json(network_json: &str) -> String {
    let network: PipingNetwork = match serde_json::from_str(network_json) {
        Ok(net) => net,
        Err(err) => return err_response(format!("Invalid network JSON: {err}"), None),
    };
    let bom = generate_bom(&network);
    let csv = render_bom_csv(&bom);
    let markdown = render_bom_markdown(&bom);
    ok_response(json!({
        "bom": bom,
        "csv": csv,
        "markdown": markdown,
    }))
}

/// Route a multi-terminal 3D collector manifold connecting N >= 2 pumps/sources to a destination.
#[wasm_bindgen]
pub fn route_manifold_json(request_json: &str) -> String {
    let request: ManifoldRequest = match serde_json::from_str(request_json) {
        Ok(r) => r,
        Err(err) => return err_response(format!("Invalid manifold request JSON: {err}"), None),
    };
    match route_manifold_3d(&request) {
        Ok(res) => {
            let report = render_markdown_report(&res.network, &res.evaluation);
            ok_response(json!({
                "result": res,
                "report": report,
            }))
        }
        Err(msg) => err_response(msg, None),
    }
}

/// Run 3D modal vibration analysis on a `PipingNetwork`.
#[wasm_bindgen]
pub fn solve_modal_json(network_json: &str, options_json: &str) -> String {
    let network: PipingNetwork = match serde_json::from_str(network_json) {
        Ok(net) => net,
        Err(err) => return err_response(format!("Invalid network JSON: {err}"), None),
    };
    let trimmed = options_json.trim();
    let options: ModalOptions = if trimmed.is_empty() || trimmed == "{}" {
        ModalOptions::default()
    } else {
        match serde_json::from_str(trimmed) {
            Ok(o) => o,
            Err(err) => return err_response(format!("Invalid modal options JSON: {err}"), None),
        }
    };
    match solve_modal_piping(&network, &options) {
        Ok(res) => ok_response(serde_json::to_value(&res).unwrap_or(Value::Null)),
        Err(msg) => err_response(msg, None),
    }
}

/// Run 2-pass MSS SP-58 spring hanger sizing on a `PipingNetwork`.
#[wasm_bindgen]
pub fn design_spring_hangers_json(network_json: &str, hanger_nodes_json: &str) -> String {
    let network: PipingNetwork = match serde_json::from_str(network_json) {
        Ok(net) => net,
        Err(err) => return err_response(format!("Invalid network JSON: {err}"), None),
    };
    let trimmed = hanger_nodes_json.trim();
    let hanger_nodes: Vec<NodeId> = if trimmed.is_empty() || trimmed == "[]" {
        Vec::new()
    } else {
        match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(err) => return err_response(format!("Invalid hangerNodes JSON: {err}"), None),
        }
    };
    match design_spring_hangers(&network, &hanger_nodes, &StressOptions::default(), MAX_VARIABILITY)
    {
        Ok(res) => ok_response(serde_json::to_value(&res).unwrap_or(Value::Null)),
        Err(msg) => err_response(msg, None),
    }
}

/// Check the vessel shell around radial nozzles (the `checkVesselNozzles` command): ASME VIII-2
/// Part 5 elastic stress classification on a shell FE model, with the loads from the stress solve.
/// `nozzles_json` is an array of `VesselNozzleSpec`; `options_json` optional `StressOptions`.
#[wasm_bindgen]
pub fn check_vessel_nozzles_json(
    network_json: &str,
    nozzles_json: &str,
    options_json: &str,
    apply_flexibility: bool,
) -> String {
    let network: PipingNetwork = match serde_json::from_str(network_json) {
        Ok(net) => net,
        Err(err) => return err_response(format!("Invalid network JSON: {err}"), None),
    };
    let nozzles: Vec<VesselNozzleSpec> = match serde_json::from_str(nozzles_json) {
        Ok(v) => v,
        Err(err) => return err_response(format!("Invalid nozzles JSON: {err}"), None),
    };
    let trimmed = options_json.trim();
    let options: StressOptions = if trimmed.is_empty() {
        StressOptions::default()
    } else {
        match serde_json::from_str(trimmed) {
            Ok(o) => o,
            Err(err) => return err_response(format!("Invalid stress options JSON: {err}"), None),
        }
    };
    serialize_response(execute(Command::CheckVesselNozzles {
        network,
        nozzles,
        options,
        apply_flexibility,
    }))
}

/// Read structural reference geometry without modifying the piping network.
#[wasm_bindgen]
pub fn structural_preview_json(model: &str) -> String {
    match piping_stress::stabileo_export::structural_preview(model) {
        Ok(data) => ok_response(data),
        Err(message) => err_response(message, None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse_ok(raw: &str) -> Value {
        let v: Value = serde_json::from_str(raw).expect("valid JSON response");
        assert_eq!(
            v.get("status").and_then(Value::as_str),
            Some("ok"),
            "expected status == \"ok\", got: {v}"
        );
        v.get("data").cloned().expect("ok response must carry data")
    }

    #[test]
    fn version_returns_crate_version() {
        let ver = version();
        assert!(!ver.is_empty());
        assert_eq!(ver, env!("CARGO_PKG_VERSION"));
    }

    #[test]
    fn describe_tools_json_returns_standard_envelope() {
        let data = parse_ok(&describe_tools_json());
        assert_eq!(
            data.get("protocol").and_then(Value::as_str),
            Some("mcp-compatible")
        );
        let tools = data
            .get("tools")
            .and_then(Value::as_array)
            .expect("tools array");
        let manifest = describe_tools();
        assert_eq!(tools, manifest["tools"].as_array().unwrap());
    }

    #[test]
    fn load_example_bundle_json_solves_both_examples_and_rejects_unknown() {
        for slug in ["pump-to-vessel", "loop-network"] {
            let data = parse_ok(&load_example_bundle_json(slug));
            assert!(data["network"]["nodes"].as_array().unwrap().len() >= 7);
            assert!(data["evaluation"]["hydraulics"]["converged"]
                .as_bool()
                .unwrap_or(false));
            assert!(data["evaluation"]["stress"]["converged"]
                .as_bool()
                .unwrap_or(false));
            let report = data["report"].as_str().expect("markdown report");
            assert!(report.contains("# Piping Engineering Calculation Report"));
        }

        let err: Value =
            serde_json::from_str(&load_example_bundle_json("no-such-example")).unwrap();
        assert_eq!(err["status"].as_str(), Some("error"));
    }

    #[test]
    fn evaluation_wire_matches_the_complete_value_envelope() {
        let mut net = piping_api::pump_to_vessel_example();
        let mut eval = evaluate_coupled(&net, &CoupledConstraints::default()).unwrap();
        let report = render_markdown_report(&net, &eval);
        let compare = |network: &PipingNetwork,
                       evaluation: &piping_optimize::CoupledEvaluation,
                       report: &str| {
            let previous = ok_response(json!({
                "network": network, "evaluation": evaluation, "report": report,
            }));
            let actual = evaluation_response(network, evaluation, report);
            // Parsing compares all fields and preserves array order. Comparing
            // lengths too catches an extra repeated key masked by JSON parsing.
            assert_eq!(actual.len(), previous.len());
            let suffix = r#","network":"#;
            assert_eq!(
                &actual[actual.rfind(suffix).unwrap()..],
                &previous[previous.rfind(suffix).unwrap()..]
            );
            let parsed = parse_ok(&actual);
            assert_eq!(parsed, parse_ok(&previous));
            parsed
        };
        compare(&net, &eval, &report);

        // Exercise the serializer in isolation, without solving a nonfinite model.
        net.fluid.property_model = Some(
            serde_json::from_value(json!({
                "kind": "table", "points": [{"temperatureC": 20.0, "densityKgM3": 998.2,
                    "dynamicViscosityPaS": 0.001, "vaporPressurePa": 2338.0,
                    "specificHeatJKgK": 4180.0}]
            }))
            .unwrap(),
        );
        eval.thermal = None;
        eval.temperature_maps.clear();
        eval.max_velocity_m_s = f64::NAN;
        eval.min_pressure_pa = f64::NEG_INFINITY;
        eval.estimated_cost_usd = f64::INFINITY;
        eval.stress.max_ratio = -0.0;
        eval.stress.max_sl_ratio = f64::from_bits(1);
        let data = compare(&net, &eval, "Escaped \"Δ\"\n\\");
        let e = &data["evaluation"];
        assert!(e.get("thermal").is_none() && e.get("temperatureMaps").is_none());
        for field in ["maxVelocityMS", "minPressurePa", "estimatedCostUsd"] {
            assert_eq!(e.get(field), Some(&Value::Null));
        }
        assert_eq!(
            e["stress"]["maxRatio"].as_f64().unwrap().to_bits(),
            (-0.0_f64).to_bits()
        );
        assert_eq!(e["stress"]["maxSlRatio"].as_f64().unwrap().to_bits(), 1);
        let point = &data["network"]["fluid"]["propertyModel"]["points"][0];
        assert_eq!(point["densityKgM3"], 998.2);
        assert_eq!(point["specificHeatJKgK"], 4180.0);
    }

    #[test]
    fn evaluation_wire_rejects_duplicate_input_fields_before_solving() {
        let net = serde_json::to_string(&piping_api::pump_to_vessel_example()).unwrap();
        let duplicate = net.replacen('{', r#"{"name":"second","#, 1);
        let raw = evaluate_network_json(&duplicate, "{}");
        let response: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(response["status"], "error");
        assert!(response["message"]
            .as_str()
            .unwrap()
            .contains("duplicate field"));
        assert!(response.get("data").is_none());
    }

    #[test]
    fn evaluate_network_json_handles_default_and_custom_constraints() {
        let net = piping_api::pump_to_vessel_example();
        let net_json = serde_json::to_string(&net).unwrap();

        // The default report includes the API 610 nozzle-load failures.
        let default_data = parse_ok(&evaluate_network_json(&net_json, ""));
        assert_eq!(default_data["evaluation"]["feasible"].as_bool(), Some(false));
        assert!(default_data["evaluation"]["issues"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["severity"] == "fail" && i["source"] == "api610"));
        assert!(default_data["report"]
            .as_str()
            .unwrap()
            .contains("| API 610 Pump Nozzle Loads | FAIL |"));

        let empty_obj_data = parse_ok(&evaluate_network_json(&net_json, "{}"));
        assert_eq!(
            empty_obj_data["evaluation"]["feasible"].as_bool(),
            Some(false)
        );

        // Lower the operating temperature to bring pipe stress within the limit and
        // add rests for the two long runs. API 610 remains a review item.
        let lenient = json!({
            "enforceApi610": false,
            "stressOptions": { "useNonlinearContact": false, "certifyLinear": false }
        }).to_string();
        let mut supported = net.clone();
        supported.conditions[0].temperature_c = 110.0;
        for node in supported.nodes.iter_mut().filter(|n| n.id == 13 || n.id == 16) {
            node.support = piping_ir::SupportKind::Rest { friction: 0.3 };
        }
        // Both added rests suppress the declared bends. Require geometry review until
        // this synthetic fixture explicitly declares its two straight corners.
        let held = parse_ok(&evaluate_network_json(&serde_json::to_string(&supported).unwrap(), &lenient));
        assert_eq!(held["evaluation"]["feasible"], false);
        assert_eq!(held["evaluation"]["stress"]["ignoredBendNodes"], json!([13, 16]));
        for edge in supported.edges.iter_mut().filter(|e| e.id == 13 || e.id == 16) {
            if let piping_ir::EdgeKind::Pipe { bend_radius_m, .. } = &mut edge.kind {
                *bend_radius_m = None;
            }
        }
        let supported_json = serde_json::to_string(&supported).unwrap();
        let lenient_data = parse_ok(&evaluate_network_json(&supported_json, &lenient));
        assert_eq!(lenient_data["evaluation"]["feasible"].as_bool(), Some(true));
        // Feasible is a design-check pass; certification is reported separately.
        let lenient_report = lenient_data["report"].as_str().unwrap();
        assert!(lenient_report.contains("**Design Check:** PASS"));
        assert!(lenient_report.contains("**Certification:**"));
        assert!(!lenient_report.contains("CERTIFIED / PASS"));

        let tight_constraints = json!({ "maxVelocityMS": 0.01 }).to_string();
        let tight_data = parse_ok(&evaluate_network_json(&net_json, &tight_constraints));
        assert_eq!(tight_data["evaluation"]["feasible"].as_bool(), Some(false));
    }

    #[test]
    fn tee_comparison_only_allows_a_missing_hydraulic_reference() {
        let mut input: Value = serde_json::from_str(include_str!("../../../docs/examples/tee-comparison.json")).unwrap();
        input["evaluation"] = json!({"feasible": true});
        let import = |x: &Value| serde_json::from_str::<Value>(&import_text_and_solve_json(&x.to_string())).unwrap();
        let out = import(&input);
        assert_eq!(out["status"], "error");
        assert_eq!(out["details"]["validatedGeometry"], true);
        assert_eq!(out["details"]["format"], "stress");
        assert!(out["details"].get("evaluation").is_none());
        assert!(import(&input["network"])["details"].get("validatedGeometry").is_none());
        input["network"]["edges"][0]["to"] = json!(99999);
        assert!(import(&input)["details"].get("validatedGeometry").is_none());
    }

    #[test]
    fn validated_stress_draft_retains_its_kind_after_a_coupled_failure() {
        let mut input: Value = serde_json::from_str(include_str!("../../../docs/examples/tee-comparison.json")).unwrap();
        let net = &mut input["network"];
        net["nodes"][0]["hydraulic"] = json!({"kind":"reservoir", "total_head_m":20.});
        for edge in net["edges"].as_array_mut().unwrap() {
            if edge["kind"]["kind"] == "valve" {
                edge["kind"]["open"] = json!(false);
            }
        }
        let draft = json!({"network":net,"importFormat":"stress"});
        for file in [input, draft] {
            let out: Value = serde_json::from_str(&import_text_and_solve_json(&file.to_string())).unwrap();
            assert_eq!(out["status"], "error");
            assert_eq!(out["details"]["validatedGeometry"], true);
            assert_eq!(out["details"]["format"], "stress");
            assert!(out["details"].get("evaluation").is_none());
        }
    }

    #[test]
    fn json_import_rejects_duplicate_case_vectors_before_solving() {
        let mut net = serde_json::to_value(piping_api::pump_to_vessel_example()).unwrap();
        let case = net["conditions"][0]["id"].as_str().unwrap().to_string();
        for field in ["loads", "movements"] {
            net["stressData"]["cases"][&case] = json!({(field): "VECTORS"});
            for other in ["3", "03", r"\u0033"] {
                let raw = net.to_string().replace(
                    r#""VECTORS""#,
                    &format!(r#"{{"3":[1,0,0,0,0,0],"{other}":[0,0,0,0,0,0]}}"#),
                );
                for file in [
                    raw.clone(),
                    format!(r#"{{"network":{raw}}}"#),
                    format!(r#"{{"data":{{"network":{raw}}}}}"#),
                ] {
                    let out: Value =
                        serde_json::from_str(&import_text_and_solve_with_options_json(&file, "{}"))
                            .unwrap();
                    assert_eq!(out["status"], "error", "{field} / {other}");
                    let why = out["message"].as_str().unwrap();
                    assert!(
                        why.contains("Duplicate stress case vector for N3"),
                        "{field} / {other} / {why}"
                    );
                    assert!(out.get("details").is_none());
                }
            }
        }
    }

    #[test]
    fn json_import_preserves_network_precedence_and_errors() {
        let mut direct = serde_json::to_value(piping_api::pump_to_vessel_example()).unwrap();
        let case = direct["conditions"][0]["id"].as_str().unwrap().to_string();
        direct["stressData"]["cases"][&case] = json!({
            "loads": {"3": [1, 0, 0, 0, 0, 0]},
            "movements": {"3": [null, null, null, null, null, null]}
        });
        let mut nested = direct.clone();
        direct["name"] = json!("direct");
        nested["name"] = json!("bundle");
        let import = |file: &Value| parse_ok(&import_text_and_solve_json(&file.to_string()));
        let mut file = json!({"data":{"network":direct}});
        let selected = import(&file);
        assert_eq!(selected["network"]["name"], "direct");
        assert_eq!(
            selected["network"]["stressData"]["cases"][&case]["loads"]["3"][0],
            1.0
        );
        file["network"] = nested.clone();
        assert_eq!(import(&file)["network"]["name"], "bundle");
        direct["network"] = nested;
        assert_eq!(import(&direct)["network"]["name"], "direct");
        file["network"] = Value::Null;
        for invalid in [file, json!({"data":[direct]})] {
            let out: Value =
                serde_json::from_str(&import_text_and_solve_json(&invalid.to_string())).unwrap();
            assert!(out["message"]
                .as_str()
                .unwrap()
                .starts_with("Failed to parse PipingNetwork JSON:"));
        }
        let repeated = format!(r#"{{"network":null,"network":null,"data":{{"network":{direct}}}}}"#);
        let out: Value = serde_json::from_str(&import_text_and_solve_json(&repeated)).unwrap();
        assert_eq!(out["status"], "error");
        let out: Value = serde_json::from_str(&import_text_and_solve_json("{")).unwrap();
        assert!(out["message"]
            .as_str()
            .unwrap()
            .starts_with("Invalid JSON input:"));
    }

    #[test]
    fn workbench_import_uses_the_selected_fluid_in_the_first_solve() {
        let mut project: Value = serde_json::from_str(include_str!(
            "../../../docs/examples/cooling-water-p101.json"
        ))
        .unwrap();
        project["network"]["conditions"][0]["temperatureC"] = json!(140.0);
        project["solvedBy"] = json!({"constraints": {"requireNpshPositive": false}});
        let text = project.to_string();
        let legacy = parse_ok(&import_text_and_solve_json(&text));
        assert!(legacy.get("workbenchHydraulics").is_none());
        let web = parse_ok(&import_text_and_solve_with_options_json(
            &text,
            r#"{"workbenchHydraulics":true}"#,
        ));
        let options = json!({"useFluidProperties":true, "includeLossDetails":true});
        assert_eq!(web["workbenchHydraulics"], options);
        let direct = parse_ok(&evaluate_network_json(
            &project["network"].to_string(),
            &json!({"hydraulicOptions":options}).to_string(),
        ));
        assert_eq!(web["evaluation"]["feasible"], false);
        assert_eq!(
            web["evaluation"]["hydraulics"],
            direct["evaluation"]["hydraulics"]
        );
        assert_ne!(
            web["evaluation"]["hydraulics"],
            legacy["evaluation"]["hydraulics"]
        );
    }

    #[test]
    fn import_text_and_solve_json_supports_json_bundle_and_pcf() {
        // 1. Direct PipingNetwork JSON
        let net = piping_api::pump_to_vessel_example();
        let net_json = serde_json::to_string(&net).unwrap();
        let direct_data = parse_ok(&import_text_and_solve_json(&net_json));
        assert_eq!(direct_data["format"].as_str(), Some("json"));
        assert!(direct_data["warnings"].as_array().unwrap().is_empty());
        assert!(direct_data["summary"].is_null());
        assert_eq!(direct_data["evaluation"]["feasible"].as_bool(), Some(false));
        assert!(direct_data["report"]
            .as_str()
            .unwrap()
            .contains("# Piping Engineering Calculation Report"));

        // 2. Wrapped { "network": ... } JSON bundle
        let bundle_json = json!({ "network": net, "meta": "browser-drop" }).to_string();
        let bundle_data = parse_ok(&import_text_and_solve_json(&bundle_json));
        assert_eq!(bundle_data["format"].as_str(), Some("json"));
        assert_eq!(bundle_data["evaluation"]["feasible"].as_bool(), Some(false));

        // 3. ISOGEN PCF text
        let pcf = "\
ISOGEN-FILES ISOGEN.FLS
UNITS-BORE MM
UNITS-CO-ORDS MM
PIPELINE-REFERENCE P-2001
PIPE
    END-POINT 0 0 0 150
    END-POINT 4000 0 0 150
PIPE
    END-POINT 4000 0 0 150
    END-POINT 4000 3000 0 150
SUPPORT
    CO-ORDS 0 0 0 150
    NAME ANC-1
";
        let pcf_data = parse_ok(&import_text_and_solve_json(pcf));
        assert_eq!(pcf_data["format"].as_str(), Some("pcf"));
        assert_eq!(pcf_data["summary"]["edgeCount"].as_u64(), Some(2));
        assert!(pcf_data["evaluation"]["stress"]["converged"]
            .as_bool()
            .unwrap_or(false));
        assert!(pcf_data["report"]
            .as_str()
            .unwrap()
            .contains("# Piping Engineering Calculation Report"));
    }

    #[test]
    fn route_and_build_network_json_avoids_obstacle_and_solves() {
        let req = json!({
            "name": "WASM Routed Line",
            "start": [0.0, 0.0, 3.0],
            "end": [12.0, 0.0, 3.0],
            "dn": 150,
            "schedule": "40",
            "minClearanceM": 0.15,
            "bendPenaltyM": 1.5,
            "temperatureC": 45.0,
            "pressurePa": 600_000.0,
            "reservoirHeadM": 65.0,
            "obstacles": [
                {
                    "id": "OBS-1",
                    "name": "Separator Vessel",
                    "min": [4.5, -1.5, 0.0],
                    "max": [7.5, 1.5, 5.5],
                    "marginM": 0.10
                }
            ],
            "autoPlaceSupports": true
        })
        .to_string();

        let data = parse_ok(&route_and_build_network_json(&req));
        assert!(data["route"]["bendCount"].as_u64().unwrap() >= 2);
        assert!(data["route"]["minClearanceM"].as_f64().unwrap() >= 0.15 - 1e-6);
        assert_eq!(data["network"]["name"].as_str(), Some("WASM Routed Line"));
        assert_eq!(
            data["evaluation"]["clearance"]["collisionCount"].as_u64(),
            Some(0)
        );
        assert!(data["evaluation"]["hydraulics"]["converged"]
            .as_bool()
            .unwrap_or(false));
        assert!(data["evaluation"]["stress"]["converged"]
            .as_bool()
            .unwrap_or(false));
        assert!(data["evaluation"]["feasible"].as_bool().unwrap_or(false));
        assert!(data["report"]
            .as_str()
            .unwrap()
            .contains("# Piping Engineering Calculation Report"));

        // Exercise all default request fields on an L-shaped hot route.
        let default_req = json!({
            "start": [0.0, 0.0, 3.0],
            "end": [10.0, 6.0, 3.0]
        })
        .to_string();
        let default_data = parse_ok(&route_and_build_network_json(&default_req));
        assert_eq!(
            default_data["network"]["name"].as_str(),
            Some("Auto-Routed 3D Pipe")
        );
        assert!(default_data["evaluation"]["feasible"]
            .as_bool()
            .unwrap_or(false));
    }

    #[test]
    fn execute_command_json_forwards_commands() {
        let cmd = json!({
            "command": "sizeSpringHanger",
            "hotLoadKn": 15.0,
            "thermalTravelM": 0.015
        })
        .to_string();
        let data = parse_ok(&execute_command_json(&cmd));
        assert_eq!(data["recommendedType"].as_str(), Some("variableSpring"));

        let err: Value = serde_json::from_str(&execute_command_json("{not json")).unwrap();
        assert_eq!(err["status"].as_str(), Some("error"));
    }

    #[test]
    fn wasm_exports_thermal_pcf_cii_isometric_bom_modal_and_manifold() {
        let net = piping_api::pump_to_vessel_example();
        let net_json = serde_json::to_string(&net).unwrap();

        let th = parse_ok(&solve_thermal_json(&net_json, ""));
        assert_eq!(th["thermal"]["certificate"]["certified"].as_bool(), Some(true));

        let pcf = parse_ok(&export_pcf_json(&net_json));
        assert!(pcf["pcf"].as_str().unwrap().contains("UNITS-BORE MM"));

        let cii = parse_ok(&export_cii_json(&net_json, r#"{"corrosionAllowanceM":0.001}"#));
        let raw = piping_interop::cii::parse_cii_raw(cii["cii"].as_str().unwrap());
        assert_eq!(raw.version, Some(14.0));
        assert_eq!(raw.elements[0].corrosion, 1.0);

        let iso = parse_ok(&render_isometric_svg_json(&net_json, "{}"));
        assert!(iso["svg"].as_str().unwrap().contains("viewBox=\"0 0 1189 841\""));

        let bom = parse_ok(&generate_bom_json(&net_json));
        assert!(bom["csv"].as_str().unwrap().contains("TOTAL,Total Pipe Length"));

        let modal = parse_ok(&solve_modal_json(&net_json, r#"{"numModes":4}"#));
        assert!(modal["fundamentalFrequencyHz"].as_f64().unwrap() > 0.0);

        let man_req = json!({
            "name": "WASM Manifold",
            "sources": [
                { "id": "A", "position": [0.0, 0.0, 1.0], "flowM3S": 0.015, "reservoirHeadM": 35.0 },
                { "id": "B", "position": [4.0, 0.0, 1.0], "flowM3S": 0.015, "reservoirHeadM": 35.0 }
            ],
            "destination": { "name": "DEST", "position": [6.0, 7.0, 3.0] },
            "obstacles": []
        })
        .to_string();
        let man = parse_ok(&route_manifold_json(&man_req));
        assert_eq!(man["result"]["teeNodeIds"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn check_vessel_nozzles_export_matches_the_command() {
        let net_json = serde_json::to_string(&piping_api::pump_to_vessel_example()).unwrap();
        let nozzles = json!([{
            "nodeId": 17, "vesselOdM": 1.5, "vesselWallM": 0.012, "vesselAxis": [0.0, 0.0, 1.0],
            "nozzleOdM": 0.1683, "allowableMpa": 138.0
        }]);
        let direct = parse_ok(&check_vessel_nozzles_json(&net_json, &nozzles.to_string(), "", false));
        let via_command = parse_ok(&execute_command_json(
            &json!({
                "command": "checkVesselNozzles",
                "network": serde_json::from_str::<Value>(&net_json).unwrap(),
                "nozzles": nozzles
            })
            .to_string(),
        ));
        assert_eq!(direct, via_command);
        assert_eq!(direct["nozzles"][0]["cases"].as_array().map(Vec::len), Some(3));
        let bad: Value = serde_json::from_str(&check_vessel_nozzles_json(&net_json, "{}", "", false)).unwrap();
        assert_eq!(bad["status"], "error");
    }
}

/// Validated reference rows for the geometry worker. Only the aggregate review
/// leaves that worker. A repeated restraint table must never double its loads.
#[wasm_bindgen]
pub fn caesar_geometry_reference(input: &str, output: &str) -> String {
    let (result, warnings, loads) =
        match piping_interop::caesar_xml::geometry_reference_with_loads(input, output) {
            Ok(result) => result,
            Err(message) => return err_response(message, None),
        };
    let mut cases = Vec::new();
    for case in result.cases {
        let mut motion = Vec::new();
        for (node, d) in case.displacements {
            if d.translation_m
                .iter()
                .chain(&d.rotation_rad)
                .any(|x| !x.is_finite())
            {
                return err_response("Invalid converted movement.", None);
            }
            motion
                .push(json!([node, {"translation": d.translation_m, "rotation": d.rotation_rad}]));
        }
        let mut restraints = Vec::new();
        for r in case.restraints {
            if !r.force_n.iter().all(|x| x.is_finite()) {
                return err_response("Invalid converted restraint force.", None);
            }
            restraints.push(json!({
                "node": r.node, "type": r.restraint_type, "force": r.force_n.map(|x| x * 1e-3)
            }));
        }
        cases.push(json!({
            "number": case.number, "kind": case.kind, "definition": case.definition,
            "motion": motion, "restraints": restraints
        }));
    }
    ok_response(json!({
        "cases": cases,
        "repeatedCases": result.repeated_cases.len(),
        "loadCoverage": {
            "T": loads.temperatures, "P": loads.pressures, "D": loads.movements, "F": loads.forces
        },
        "bendStationReviewCount": warnings.iter().filter(|w| w.code == "ciiBendStationReview").count(),
        "jobUnknown": warnings.iter().any(|w| w.code == "ciiXmlJobUnknown")
    }))
}

/// Local diagnostic for a matched pair of CAESAR II XML exports.
#[wasm_bindgen]
pub fn compare_caesar_exports(input: &str, output: &str, bilinear: bool) -> String {
    match piping_stress::compare_caesar_exports(input, output, bilinear) {
        Ok(report) => format!(r#"{{"status":"ok","data":{report}}}"#),
        Err(message) => json!({"status":"error","message":message}).to_string(),
    }
}

/// Run an explicitly requested model sensitivity on a fresh pair of XML exports.
#[wasm_bindgen]
pub fn compare_caesar_trial(input: &str, output: &str, settings: &str) -> String {
    match piping_stress::compare_caesar_trial(input, output, settings) {
        Ok(report) => format!(r#"{{"status":"ok","data":{report}}}"#),
        Err(message) => json!({"status":"error","message":message}).to_string(),
    }
}
