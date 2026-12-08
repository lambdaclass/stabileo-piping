//! WebAssembly (`wasm-bindgen`) bindings for the Stabileo Piping v2 engineering engine.
//!
//! All JSON-returning exports emit the standard [`piping_api::CommandResponse`] envelope:
//! `{ "status": "ok", "data": ... }` or `{ "status": "error", "message": "...", "details"?: ... }`.

use piping_api::{
    describe_tools, execute_json, load_example, render_markdown_report, CommandResponse,
};
use piping_interop::{detect_and_import, ImportFormat, ImportSummary, ImportWarning};
use piping_ir::{
    validate_network, Fluid, MaterialSpec, ObstacleBox, OperatingCondition, PipingNetwork, Vec3,
};
use piping_optimize::{
    build_routed_network, evaluate_coupled, place_supports_for_spans, route_pipe_3d,
    CoupledConstraints, RouteOptions, RouteRequest,
};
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

/// Execute any JSON command supported by `piping-api` and return the serialized `CommandResponse`.
#[wasm_bindgen]
pub fn execute_command_json(raw_json: &str) -> String {
    execute_json(raw_json)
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

    let constraints = CoupledConstraints::default();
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

    ok_response(json!({
        "network": network,
        "evaluation": evaluation,
        "report": report,
    }))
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
    let trimmed = content.trim();
    if trimmed.is_empty() {
        return err_response("Input content is empty.", None);
    }

    let (format, network, warnings, summary): (
        String,
        PipingNetwork,
        Vec<ImportWarning>,
        Option<ImportSummary>,
    ) = if trimmed.starts_with('{') {
        let parsed: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(err) => return err_response(format!("Invalid JSON input: {err}"), None),
        };
        let net_res = serde_json::from_value::<PipingNetwork>(parsed.clone()).or_else(|direct_err| {
            if let Some(inner) = parsed.get("network") {
                serde_json::from_value::<PipingNetwork>(inner.clone())
            } else if let Some(inner) = parsed.pointer("/data/network") {
                serde_json::from_value::<PipingNetwork>(inner.clone())
            } else {
                Err(direct_err)
            }
        });
        match net_res {
            Ok(net) => ("json".to_string(), net, Vec::new(), None),
            Err(err) => {
                return err_response(format!("Failed to parse PipingNetwork JSON: {err}"), None);
            }
        }
    } else {
        match detect_and_import(content) {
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

    if let Err(errors) = validate_network(&network) {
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

    let evaluation = match evaluate_coupled(&network, &CoupledConstraints::default()) {
        Ok(eval) => eval,
        Err(message) => {
            return err_response(
                message,
                Some(json!({
                    "format": format,
                    "warnings": warnings,
                    "summary": summary,
                    "network": network,
                })),
            );
        }
    };

    let report = render_markdown_report(&network, &evaluation);

    ok_response(json!({
        "format": format,
        "warnings": warnings,
        "summary": summary,
        "network": network,
        "evaluation": evaluation,
        "report": report,
    }))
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
        assert_eq!(tools.len(), 19);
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
    fn evaluate_network_json_handles_default_and_custom_constraints() {
        let net = piping_api::pump_to_vessel_example();
        let net_json = serde_json::to_string(&net).unwrap();

        let default_data = parse_ok(&evaluate_network_json(&net_json, ""));
        assert_eq!(default_data["evaluation"]["feasible"].as_bool(), Some(true));
        assert!(default_data["report"]
            .as_str()
            .unwrap()
            .contains("CERTIFIED / PASS"));

        let empty_obj_data = parse_ok(&evaluate_network_json(&net_json, "{}"));
        assert_eq!(
            empty_obj_data["evaluation"]["feasible"].as_bool(),
            Some(true)
        );

        let tight_constraints = json!({ "maxVelocityMS": 0.01 }).to_string();
        let tight_data = parse_ok(&evaluate_network_json(&net_json, &tight_constraints));
        assert_eq!(tight_data["evaluation"]["feasible"].as_bool(), Some(false));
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
        assert_eq!(direct_data["evaluation"]["feasible"].as_bool(), Some(true));
        assert!(direct_data["report"]
            .as_str()
            .unwrap()
            .contains("# Piping Engineering Calculation Report"));

        // 2. Wrapped { "network": ... } JSON bundle
        let bundle_json = json!({ "network": net, "meta": "browser-drop" }).to_string();
        let bundle_data = parse_ok(&import_text_and_solve_json(&bundle_json));
        assert_eq!(bundle_data["format"].as_str(), Some("json"));
        assert_eq!(bundle_data["evaluation"]["feasible"].as_bool(), Some(true));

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
}
