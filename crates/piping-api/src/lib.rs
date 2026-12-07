pub mod commands;
pub mod examples;
pub mod report;

pub use commands::{
    describe_tools, execute, execute_json, load_example, Command, CommandResponse,
};
pub use examples::{epanet_loop_example, pump_to_vessel_example};
pub use report::render_markdown_report;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn parse_ok_response(raw_json: &str) -> Value {
        let parsed: Value = serde_json::from_str(raw_json).expect("response must be valid JSON");
        assert_eq!(
            parsed.get("status").and_then(Value::as_str),
            Some("ok"),
            "expected status == \"ok\", got: {parsed}"
        );
        parsed.get("data").cloned().expect("ok response must include data")
    }

    #[test]
    fn describe_tools_returns_mcp_manifest_for_all_commands() {
        let out = execute_json(r#"{"command":"describeTools"}"#);
        let data = parse_ok_response(&out);
        assert_eq!(
            data.get("protocol").and_then(Value::as_str),
            Some("mcp-compatible")
        );
        let tools = data
            .get("tools")
            .and_then(Value::as_array)
            .expect("tools must be an array");
        assert_eq!(tools.len(), 10);

        let names: Vec<&str> = tools
            .iter()
            .filter_map(|t| t.get("name").and_then(Value::as_str))
            .collect();
        for expected in [
            "describeTools",
            "loadExample",
            "validate",
            "solveHydraulics",
            "solveStress",
            "solveCoupled",
            "optimizeDiameters",
            "placeSupports",
            "sizeExpansionLoop",
            "generateReport",
        ] {
            assert!(
                names.contains(&expected),
                "missing tool definition for {expected}"
            );
        }
    }

    #[test]
    fn load_example_and_validate_both_built_in_networks() {
        for slug in ["pump-to-vessel", "loop-network"] {
            let load_cmd = json!({ "command": "loadExample", "name": slug }).to_string();
            let net_json = parse_ok_response(&execute_json(&load_cmd));

            let validate_cmd = json!({ "command": "validate", "network": net_json }).to_string();
            let summary = parse_ok_response(&execute_json(&validate_cmd));
            assert_eq!(summary.get("connected").and_then(Value::as_bool), Some(true));
            assert!(
                summary.get("nodeCount").and_then(Value::as_u64).unwrap_or(0) >= 7,
                "example {slug} should have >= 7 nodes"
            );
            assert!(
                summary.get("edgeCount").and_then(Value::as_u64).unwrap_or(0) >= 8,
                "example {slug} should have >= 8 edges"
            );
        }

        let err_out = execute_json(r#"{"command":"loadExample","name":"nonexistent"}"#);
        let parsed: Value = serde_json::from_str(&err_out).expect("valid JSON error");
        assert_eq!(parsed.get("status").and_then(Value::as_str), Some("error"));
    }

    #[test]
    fn solve_coupled_pump_to_vessel_passes_with_valid_certificate() {
        let net = pump_to_vessel_example();
        let cmd = json!({ "command": "solveCoupled", "network": net }).to_string();
        let data = parse_ok_response(&execute_json(&cmd));

        assert_eq!(
            data.get("feasible").and_then(Value::as_bool),
            Some(true),
            "pump-to-vessel example should be feasible, violations: {:?}",
            data.get("violations")
        );
        assert_eq!(
            data.pointer("/hydraulics/certificate/certified")
                .and_then(Value::as_bool),
            Some(true),
            "hydraulic certificate must pass"
        );
        assert_eq!(
            data.pointer("/stress/passed").and_then(Value::as_bool),
            Some(true),
            "ASME B31.3 stress check must pass"
        );
        assert_eq!(
            data.pointer("/clearance/collisionCount")
                .and_then(Value::as_u64),
            Some(0),
            "obstacle clearance check must have zero collisions"
        );
        assert!(
            data.get("maxVelocityMS")
                .and_then(Value::as_f64)
                .unwrap_or(99.0)
                <= 3.0
        );
    }

    #[test]
    fn optimize_diameters_on_loop_network_returns_feasible_outcome() {
        let net = epanet_loop_example();
        let cmd = json!({ "command": "optimizeDiameters", "network": net }).to_string();
        let data = parse_ok_response(&execute_json(&cmd));

        assert_eq!(
            data.pointer("/evaluation/feasible")
                .and_then(Value::as_bool),
            Some(true),
            "optimized loop network should be feasible: {data}"
        );
        assert!(
            data.get("trials").and_then(Value::as_u64).unwrap_or(0) >= 1,
            "optimizer must record trials"
        );
        assert!(
            data.get("summary")
                .and_then(Value::as_str)
                .map(|s| !s.is_empty())
                .unwrap_or(false),
            "optimizer must return a non-empty summary"
        );
    }

    #[test]
    fn generate_report_produces_non_empty_engineering_markdown() {
        let net = pump_to_vessel_example();
        let cmd = json!({ "command": "generateReport", "network": net }).to_string();
        let data = parse_ok_response(&execute_json(&cmd));

        let md = data
            .get("markdown")
            .and_then(Value::as_str)
            .expect("generateReport must include markdown string");
        assert!(!md.trim().is_empty());
        assert!(md.contains("# Piping Engineering Calculation Report"));
        assert!(md.contains("## 1. Network Summary"));
        assert!(md.contains("## 2. Hydraulic Analysis"));
        assert!(md.contains("### Pump Operating Points & NPSH Margins"));
        assert!(md.contains("## 3. ASME B31.3 Piping Stress Analysis"));
        assert!(md.contains("### Support Reactions"));
        assert!(md.contains("## 4. Spatial Clearance, Obstacles & Support Spans"));
        assert!(md.contains("## 5. Design Certificate & Compliance Summary"));
        assert!(md.contains("## 6. Scope & Engineering Assumptions"));
        assert!(md.contains("CERTIFIED / PASS"));
    }

    #[test]
    fn invalid_json_returns_structured_error_response() {
        let out = execute_json("{ not valid json");
        let parsed: Value = serde_json::from_str(&out).expect("must return valid JSON");
        assert_eq!(parsed.get("status").and_then(Value::as_str), Some("error"));
        assert!(parsed
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("")
            .contains("Invalid command JSON"));
    }
}
