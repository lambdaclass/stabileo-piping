#![recursion_limit = "256"]

pub mod commands;
pub mod examples;
pub mod mcp;
pub mod report;

pub use commands::{
    describe_tools, execute, execute_json, load_example, CodeProvenance, Command, CommandResponse,
};
pub use examples::{epanet_loop_example, pump_to_vessel_example};
pub use report::render_markdown_report;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::io::Cursor;

    fn parse_ok_response(raw_json: &str) -> Value {
        let parsed: Value = serde_json::from_str(raw_json).expect("response must be valid JSON");
        assert_eq!(
            parsed.get("status").and_then(Value::as_str),
            Some("ok"),
            "expected status == \"ok\", got: {parsed}"
        );
        parsed.get("data").cloned().expect("ok response must include data")
    }

    fn minimal_cii_sample() -> String {
        let mut lines: Vec<String> = Vec::new();
        lines.push("#$ VERSION".into());
        lines.push("     5.0     11.0   1256.0".into());
        lines.push("#$ CONTROL".into());
        lines.push("     2.0      0.0      0.0      0.0      0.0      0.0".into());
        lines.push("     0.0      0.0      0.0      0.0      0.0      0.0".into());
        lines.push("     0.0      0.0      0.0      0.0      0.0      1.0".into());
        lines.push("#$ ELEMENTS".into());
        // Element 1: node 10 -> 20, dx = 120 in (English default when UNITS omitted), OD = 6.625 in, wall = 0.28 in
        lines.push("    10.0     20.0    120.0      0.0      0.0    6.625".into());
        lines.push("    0.28      0.0      0.0    250.0      0.0      0.0".into());
        lines.push("     0.0      0.0      0.0      0.0      0.0      0.0".into());
        lines.push("   150.0      0.0      0.0      0.0      0.0      0.0".into());
        lines.push("     0.0      0.0      0.0  29500000.0   0.292  0.283".into());
        lines.push("     0.0   0.0361      0.0      0.0      0.0      0.0".into());
        lines.push("     0.0      0.0      0.0      0.0      0.0      0.0".into());
        lines.push("     0.0      0.0      0.0      0.0      0.0      0.0".into());
        lines.push("     0.0      0.0      0.0      0.0      0.0".into());
        lines.push("           0".into());
        lines.push("           0".into());
        lines.push("    -1.0     -1.0".into());
        lines.push("     0.0      0.0      0.0      1.0      0.0      0.0".into());
        lines.push("     0.0      0.0      0.0      0.0      0.0      0.0".into());
        lines.push("     0.0      0.0      0.0".into());
        // Element 2: node 20 -> 30, dy = 120 in
        lines.push("    20.0     30.0      0.0    120.0      0.0    6.625".into());
        lines.push("    0.28      0.0      0.0    250.0      0.0      0.0".into());
        lines.push("     0.0      0.0      0.0      0.0      0.0      0.0".into());
        lines.push("   150.0      0.0      0.0      0.0      0.0      0.0".into());
        lines.push("     0.0      0.0      0.0  29500000.0   0.292  0.283".into());
        lines.push("     0.0   0.0361      0.0      0.0      0.0      0.0".into());
        lines.push("     0.0      0.0      0.0      0.0      0.0      0.0".into());
        lines.push("     0.0      0.0      0.0      0.0      0.0      0.0".into());
        lines.push("     0.0      0.0      0.0      0.0      0.0".into());
        lines.push("           0".into());
        lines.push("           0".into());
        lines.push("    -1.0     -1.0".into());
        lines.push("     0.0      0.0      0.0      0.0      0.0      0.0".into());
        lines.push("     0.0      0.0      0.0      0.0      0.0      0.0".into());
        lines.push("     0.0      0.0      0.0".into());
        lines.push("#$ AUX_DATA".into());
        lines.push("#$ RESTRANT".into());
        // 1 restraint block = 6 slots * 2 lines = 12 lines (slot 0: node 10 ANC = type 1)
        lines.push("    10.0      1.0   1.0e12      0.0      0.0      0.0".into());
        lines.push("     0.0      0.0      0.0".into());
        for _ in 1..6 {
            lines.push("     0.0      0.0      0.0      0.0      0.0      0.0".into());
            lines.push("     0.0      0.0      0.0".into());
        }
        lines.push("#$ COORDS".into());
        lines.push("           1".into());
        lines.push("    10.0      0.0      0.0      0.0".into());
        lines.join("\n")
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
        assert_eq!(tools.len(), 32);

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
            "importPcf",
            "importCii",
            "solveOccasional",
            "solveHydrotest",
            "checkFlangeLeakage",
            "checkApi610",
            "checkBranchTee",
            "sizeSpringHanger",
            "routePipe3d",
            "solveThermal",
            "exportPcf",
            "renderIsometricSvg",
            "generateBom",
            "routeManifold3d",
            "designSpringHangers",
            "solveSeismicAsce7",
            "solveWindAsce7",
            "solveSlugOccasional",
            "solveModal",
            "solveResponseSpectrum",
            "auditStress",
            "evaluateExpansionJoints",
        ] {
            assert!(
                names.contains(&expected),
                "missing tool definition for {expected}"
            );
        }

        // Verify provenance metadata is present on code-check tools
        for code_tool in [
            "solveOccasional",
            "solveHydrotest",
            "checkFlangeLeakage",
            "checkApi610",
            "checkBranchTee",
            "sizeSpringHanger",
        ] {
            let entry = tools
                .iter()
                .find(|t| t.get("name").and_then(Value::as_str) == Some(code_tool))
                .expect("tool exists");
            assert!(
                entry.pointer("/provenance/standard").is_some(),
                "tool {code_tool} must expose provenance.standard"
            );
            assert!(
                entry.pointer("/provenance/exclusions").is_some(),
                "tool {code_tool} must expose provenance.exclusions"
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

    #[test]
    fn import_pcf_and_import_cii_commands_produce_valid_networks() {
        let pcf = "\
ISOGEN-FILES ISOGEN.FLS
UNITS-BORE MM
UNITS-CO-ORDS MM
PIPELINE-REFERENCE P-1001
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
        let pcf_cmd = json!({ "command": "importPcf", "content": pcf }).to_string();
        let pcf_data = parse_ok_response(&execute_json(&pcf_cmd));
        assert_eq!(pcf_data.pointer("/summary/format").and_then(Value::as_str), Some("pcf"));
        assert_eq!(pcf_data.pointer("/summary/edgeCount").and_then(Value::as_u64), Some(2));
        let val_cmd = json!({ "command": "validate", "network": pcf_data["network"] }).to_string();
        let val_data = parse_ok_response(&execute_json(&val_cmd));
        assert_eq!(val_data.get("connected").and_then(Value::as_bool), Some(true));

        let cii = minimal_cii_sample();
        let cii_cmd = json!({ "command": "importCii", "content": cii }).to_string();
        let cii_data = parse_ok_response(&execute_json(&cii_cmd));
        assert_eq!(cii_data.pointer("/summary/format").and_then(Value::as_str), Some("cii"));
        assert_eq!(cii_data.pointer("/summary/edgeCount").and_then(Value::as_u64), Some(2));
        let val_cii = json!({ "command": "validate", "network": cii_data["network"] }).to_string();
        let val_cii_data = parse_ok_response(&execute_json(&val_cii));
        assert_eq!(val_cii_data.get("connected").and_then(Value::as_bool), Some(true));
    }

    #[test]
    fn solve_occasional_evaluates_seismic_load_with_provenance() {
        let net = pump_to_vessel_example();
        let cmd = json!({
            "command": "solveOccasional",
            "network": net,
            "conditionIndex": 0,
            "loadCase": {
                "name": "Seismic 0.3g +X",
                "accelerationG": [0.3, 0.0, 0.0],
                "kFactor": 1.33
            }
        })
        .to_string();
        let data = parse_ok_response(&execute_json(&cmd));

        assert_eq!(data.get("caseName").and_then(Value::as_str), Some("Seismic 0.3g +X"));
        assert_eq!(data.get("kFactor").and_then(Value::as_f64), Some(1.33));
        assert!(data.get("governingRatio").and_then(Value::as_f64).unwrap_or(0.0) > 0.0);
        assert!(data.get("edges").and_then(Value::as_array).map(|a| !a.is_empty()).unwrap_or(false));
        assert!(data.get("reactions").and_then(Value::as_array).map(|a| !a.is_empty()).unwrap_or(false));
        assert_eq!(
            data.pointer("/provenance/standard").and_then(Value::as_str),
            Some("ASME B31.3")
        );
    }

    #[test]
    fn solve_hydrotest_computes_recommended_pressure_when_omitted_and_respects_explicit() {
        let net = pump_to_vessel_example();

        // 1. Omitted testPressurePa -> computes B31.3 §345.4.2 pressure from condition 0.
        let auto_cmd = json!({
            "command": "solveHydrotest",
            "network": net
        })
        .to_string();
        let auto_data = parse_ok_response(&execute_json(&auto_cmd));
        assert_eq!(
            auto_data.get("recommendedPressureUsed").and_then(Value::as_bool),
            Some(true)
        );
        assert_eq!(auto_data.get("passed").and_then(Value::as_bool), Some(true));
        let p_test = auto_data
            .get("testPressurePa")
            .and_then(Value::as_f64)
            .expect("testPressurePa present");
        let cond0_p = net.conditions[0].pressure_pa;
        assert!(
            p_test >= 1.5 * cond0_p - 1e-6,
            "recommended hydrotest pressure {p_test} must be >= 1.5 * design pressure {}",
            1.5 * cond0_p
        );
        assert_eq!(
            auto_data.pointer("/provenance/standard").and_then(Value::as_str),
            Some("ASME B31.3")
        );

        // 2. Explicit testPressurePa.
        let explicit_cmd = json!({
            "command": "solveHydrotest",
            "network": net,
            "testPressurePa": 3_000_000.0
        })
        .to_string();
        let explicit_data = parse_ok_response(&execute_json(&explicit_cmd));
        assert_eq!(
            explicit_data.get("recommendedPressureUsed").and_then(Value::as_bool),
            Some(false)
        );
        assert_eq!(
            explicit_data.get("testPressurePa").and_then(Value::as_f64),
            Some(3_000_000.0)
        );
    }

    #[test]
    fn check_flange_leakage_evaluates_b165_rating_and_kellogg_pressure() {
        let pass_cmd = json!({
            "command": "checkFlangeLeakage",
            "flangeClass": "class300",
            "materialGroup": "group1_1",
            "temperatureC": 200.0,
            "designPressurePa": 1_500_000.0,
            "gasketDiameterM": 0.21,
            "axialForceKn": 10.0,
            "bendingMomentKnm": 2.0
        })
        .to_string();
        let data = parse_ok_response(&execute_json(&pass_cmd));
        // Class 300 Group 1.1 at 200 C = 43.8 bar = 4380 kPa
        assert!((data["b165RatingKpa"].as_f64().unwrap() - 4380.0).abs() < 1e-6);
        assert!(data["totalEquivalentPressureKpa"].as_f64().unwrap() > 1500.0);
        assert_eq!(data["passed"].as_bool(), Some(true));
        assert!(data["utilizationRatio"].as_f64().unwrap() < 1.0);
        assert!(data.pointer("/provenance/clause").is_some());

        // Huge bending moment must fail Class 150 flange
        let fail_cmd = json!({
            "command": "checkFlangeLeakage",
            "flangeClass": "class150",
            "materialGroup": "group1_1",
            "temperatureC": 200.0,
            "designPressurePa": 1_000_000.0,
            "gasketDiameterM": 0.18,
            "axialForceKn": 25.0,
            "bendingMomentKnm": 15.0
        })
        .to_string();
        let fail_data = parse_ok_response(&execute_json(&fail_cmd));
        assert_eq!(fail_data["passed"].as_bool(), Some(false));
        assert!(fail_data["utilizationRatio"].as_f64().unwrap() > 1.0);
    }

    #[test]
    fn check_api610_evaluates_two_nozzle_annex_f_and_single_nozzle_table5() {
        // API 610 Annex F Example 1A
        let cmd = json!({
            "command": "checkApi610",
            "pumpCenter": [0.0, 0.0, 0.0],
            "shaftAxis": [1.0, 0.0, 0.0],
            "suction": {
                "name": "S",
                "dn": 250,
                "axis": [1.0, 0.0, 0.0],
                "at": [0.267, 0.0, 0.0],
                "load": { "fx": 12.9, "fy": 0.0, "fz": -8.852, "mx": -1.356, "my": -4.879, "mz": -7.458 }
            },
            "discharge": {
                "name": "D",
                "dn": 200,
                "axis": [0.0, 0.0, 1.0],
                "at": [0.0, -0.311, 0.381],
                "load": { "fx": 7.117, "fy": -0.445, "fz": 8.674, "mx": 0.678, "my": -3.39, "mz": -4.882 }
            }
        })
        .to_string();
        let data = parse_ok_response(&execute_json(&cmd));
        assert_eq!(data["basis"].as_str(), Some("annexF"));
        assert_eq!(data["passed"].as_bool(), Some(true));
        assert_eq!(data["requiresPurchaserApproval"].as_bool(), Some(true));
        assert_eq!(
            data.pointer("/provenance/standard").and_then(Value::as_str),
            Some("API 610 / ISO 13709")
        );

        // Single lightly loaded suction nozzle passes Table 5 directly
        let single_cmd = json!({
            "command": "checkApi610",
            "pumpCenter": [0.0, 0.0, 0.0],
            "shaftAxis": [1.0, 0.0, 0.0],
            "suction": {
                "name": "S",
                "dn": 150,
                "axis": [1.0, 0.0, 0.0],
                "at": [0.25, 0.0, 0.0],
                "load": { "fx": 0.5, "fy": 0.3, "fz": -0.4, "mx": 0.2, "my": 0.2, "mz": 0.2 }
            }
        })
        .to_string();
        let single_data = parse_ok_response(&execute_json(&single_cmd));
        assert_eq!(single_data["basis"].as_str(), Some("table5"));
        assert_eq!(single_data["passed"].as_bool(), Some(true));
        assert_eq!(single_data["requiresPurchaserApproval"].as_bool(), Some(false));
    }

    #[test]
    fn check_branch_tee_returns_b31j_factors_and_reports_out_of_range_limits() {
        let ok_cmd = json!({
            "command": "checkBranchTee",
            "spec": { "nodeId": 10, "type": "weldingTee" },
            "run": { "od": 0.2191, "wall": 0.00818 },
            "branch": { "od": 0.1683, "wall": 0.00711 },
            "flangesOnRun": 1
        })
        .to_string();
        let ok_data = parse_ok_response(&execute_json(&ok_cmd));
        assert_eq!(ok_data["inRange"].as_bool(), Some(true));
        assert!(ok_data["outOfRangeLimit"].is_null());
        assert!(ok_data.pointer("/factors/branch/iOut").and_then(Value::as_f64).unwrap_or(0.0) >= 1.0);
        assert!(ok_data.pointer("/factors/run/iIn").and_then(Value::as_f64).unwrap_or(0.0) >= 1.0);
        assert_eq!(
            ok_data.pointer("/provenance/standard").and_then(Value::as_str),
            Some("ASME B31J")
        );

        // Out-of-range: branch OD > run OD
        let oor_cmd = json!({
            "command": "checkBranchTee",
            "spec": { "nodeId": 11, "type": "fabricatedTee" },
            "run": { "od": 0.1143, "wall": 0.00602 },
            "branch": { "od": 0.2191, "wall": 0.00818 }
        })
        .to_string();
        let oor_data = parse_ok_response(&execute_json(&oor_cmd));
        assert_eq!(oor_data["inRange"].as_bool(), Some(false));
        assert_eq!(oor_data["outOfRangeLimit"].as_str(), Some("branchOverRun"));
        assert!(oor_data["factors"].is_null());
    }

    #[test]
    fn size_spring_hanger_selects_catalog_spring_or_constant_fallback() {
        let var_cmd = json!({
            "command": "sizeSpringHanger",
            "hotLoadKn": 15.0,
            "thermalTravelM": 0.015
        })
        .to_string();
        let var_data = parse_ok_response(&execute_json(&var_cmd));
        assert_eq!(var_data["recommendedType"].as_str(), Some("variableSpring"));
        assert_eq!(var_data.pointer("/loads/withinLimit").and_then(Value::as_bool), Some(true));
        assert!(var_data.pointer("/selectedSpring/size/name").and_then(Value::as_str).is_some());
        assert_eq!(
            var_data.pointer("/provenance/standard").and_then(Value::as_str),
            Some("MSS SP-58")
        );

        // Excessive travel -> recommends constant-force hanger
        let const_cmd = json!({
            "command": "sizeSpringHanger",
            "hotLoadKn": 15.0,
            "thermalTravelM": 0.18
        })
        .to_string();
        let const_data = parse_ok_response(&execute_json(&const_cmd));
        assert_eq!(const_data["recommendedType"].as_str(), Some("constantForce"));
        assert!(const_data["selectedSpring"].is_null());
        assert_eq!(
            const_data.pointer("/constantHangerFallback/variability").and_then(Value::as_f64),
            Some(0.0)
        );
    }

    #[test]
    fn mcp_jsonrpc_lifecycle_initialize_list_call_and_errors() {
        // 1. initialize
        let init_reply = mcp::handle_jsonrpc_line(
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test","version":"1.0"}}}"#,
        )
        .expect("initialize must respond");
        let init_val: Value = serde_json::from_str(&init_reply).unwrap();
        assert_eq!(init_val["jsonrpc"], "2.0");
        assert_eq!(init_val["id"], 1);
        assert_eq!(init_val["result"]["protocolVersion"], "2024-11-05");
        assert_eq!(init_val["result"]["serverInfo"]["name"], "stabileo-piping-v2");
        assert!(init_val["result"]["capabilities"]["tools"].is_object());

        // 2. notifications/initialized -> no response
        assert!(mcp::handle_jsonrpc_line(
            r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#
        )
        .is_none());

        // 3. ping -> {}
        let ping_reply =
            mcp::handle_jsonrpc_line(r#"{"jsonrpc":"2.0","id":"p1","method":"ping"}"#)
                .expect("ping must respond");
        let ping_val: Value = serde_json::from_str(&ping_reply).unwrap();
        assert_eq!(ping_val["id"], "p1");
        assert_eq!(ping_val["result"], json!({}));

        // 4. tools/list -> strips outer `command` discriminator from inputSchema
        let list_reply =
            mcp::handle_jsonrpc_line(r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#)
                .expect("tools/list must respond");
        let list_val: Value = serde_json::from_str(&list_reply).unwrap();
        let tools = list_val["result"]["tools"].as_array().expect("tools array");
        assert_eq!(tools.len(), 32);
        for tool in tools {
            let props = tool["inputSchema"]["properties"].as_object().unwrap();
            assert!(
                !props.contains_key("command"),
                "MCP tool '{}' must strip 'command' from inputSchema.properties",
                tool["name"]
            );
            if let Some(req) = tool["inputSchema"].get("required").and_then(Value::as_array) {
                assert!(
                    !req.iter().any(|r| r.as_str() == Some("command")),
                    "MCP tool '{}' must strip 'command' from inputSchema.required",
                    tool["name"]
                );
            }
        }

        // 5. tools/call -> re-injects `command` and executes tool
        let call_req = json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "sizeSpringHanger",
                "arguments": {
                    "hotLoadKn": 15.0,
                    "thermalTravelM": 0.015
                }
            }
        })
        .to_string();
        let call_reply = mcp::handle_jsonrpc_line(&call_req).expect("tools/call must respond");
        let call_val: Value = serde_json::from_str(&call_reply).unwrap();
        assert_eq!(call_val["id"], 3);
        assert_eq!(call_val["result"]["isError"], false);
        let text = call_val["result"]["content"][0]["text"]
            .as_str()
            .expect("content text");
        let inner = parse_ok_response(text);
        assert_eq!(inner["recommendedType"].as_str(), Some("variableSpring"));

        // 6. tools/call with bad tool arguments -> isError: true
        let bad_args_req = json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {
                "name": "loadExample",
                "arguments": { "name": "does-not-exist" }
            }
        })
        .to_string();
        let bad_args_reply = mcp::handle_jsonrpc_line(&bad_args_req).unwrap();
        let bad_args_val: Value = serde_json::from_str(&bad_args_reply).unwrap();
        assert_eq!(bad_args_val["result"]["isError"], true);

        // 7. JSON-RPC error codes: -32700 parse error, -32601 method not found, -32602 invalid params
        let parse_err: Value =
            serde_json::from_str(&mcp::handle_jsonrpc_line("{broken").unwrap()).unwrap();
        assert_eq!(parse_err["error"]["code"], -32700);

        let method_err: Value = serde_json::from_str(
            &mcp::handle_jsonrpc_line(r#"{"jsonrpc":"2.0","id":5,"method":"nope/unknown"}"#)
                .unwrap(),
        )
        .unwrap();
        assert_eq!(method_err["error"]["code"], -32601);

        let params_err: Value = serde_json::from_str(
            &mcp::handle_jsonrpc_line(
                r#"{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"unknownTool","arguments":{}}}"#,
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(params_err["error"]["code"], -32602);

        // 8. End-to-end buffered stream round-trip via serve_io
        let input_stream = concat!(
            "{\"jsonrpc\":\"2.0\",\"id\":10,\"method\":\"initialize\",\"params\":{}}\n",
            "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":11,\"method\":\"tools/call\",\"params\":{\"name\":\"describeTools\",\"arguments\":{}}}\n"
        );
        let mut out_buf: Vec<u8> = Vec::new();
        mcp::serve_io(Cursor::new(input_stream.as_bytes()), &mut out_buf)
            .expect("serve_io succeeds");
        let out_str = String::from_utf8(out_buf).unwrap();
        let reply_lines: Vec<&str> = out_str.lines().collect();
        assert_eq!(reply_lines.len(), 2, "notification must not emit a line");
        let r0: Value = serde_json::from_str(reply_lines[0]).unwrap();
        let r1: Value = serde_json::from_str(reply_lines[1]).unwrap();
        assert_eq!(r0["id"], 10);
        assert_eq!(r1["id"], 11);
        assert_eq!(r1["result"]["isError"], false);
    }

    #[test]
    fn route_pipe_3d_command_avoids_obstacle() {
        let cmd = json!({
            "command": "routePipe3d",
            "request": {
                "start": [0.0, 0.0, 2.0],
                "end": [10.0, 0.0, 2.0],
                "obstacles": [
                    {
                        "id": "OBS-1",
                        "name": "Vessel Bay",
                        "min": [4.0, -1.5, 0.0],
                        "max": [6.0, 1.5, 4.0],
                        "marginM": 0.25
                    }
                ],
                "existingPipes": [],
                "options": {
                    "dn": 150,
                    "schedule": "40",
                    "minClearanceM": 0.15,
                    "bendPenaltyM": 1.5
                }
            }
        })
        .to_string();
        let data = parse_ok_response(&execute_json(&cmd));
        assert!(data["waypoints"].as_array().unwrap().len() >= 4);
        assert!(data["bendCount"].as_u64().unwrap() >= 2);
        assert!(data["minClearanceM"].as_f64().unwrap() >= 0.15 - 1e-4);
    }

    #[test]
    fn thermal_pcf_isometric_bom_modal_audit_and_manifold_commands_execute_cleanly() {
        let net = pump_to_vessel_example();

        // 1. solveThermal
        let th_cmd = json!({ "command": "solveThermal", "network": net }).to_string();
        let th_data = parse_ok_response(&execute_json(&th_cmd));
        assert_eq!(
            th_data.pointer("/thermal/certificate/certified").and_then(Value::as_bool),
            Some(true)
        );
        assert!(th_data["edgeMeanTemperaturesC"].is_object());

        // 2. exportPcf
        let pcf_cmd = json!({ "command": "exportPcf", "network": net }).to_string();
        let pcf_data = parse_ok_response(&execute_json(&pcf_cmd));
        assert!(pcf_data["pcf"].as_str().unwrap().contains("UNITS-CO-ORDS MM"));

        // 3. renderIsometricSvg (with automatic stress ratio coloring)
        let iso_cmd = json!({
            "command": "renderIsometricSvg",
            "network": net,
            "includeStressRatios": true
        })
        .to_string();
        let iso_data = parse_ok_response(&execute_json(&iso_cmd));
        let svg = iso_data["svg"].as_str().unwrap();
        assert!(svg.contains("<svg "));
        assert!(svg.contains("viewBox=\"0 0 1189 841\""));

        // 4. generateBom
        let bom_cmd = json!({ "command": "generateBom", "network": net }).to_string();
        let bom_data = parse_ok_response(&execute_json(&bom_cmd));
        assert!(bom_data["csv"].as_str().unwrap().contains("Section,Description"));
        assert!(bom_data["markdown"].as_str().unwrap().contains("# Bill of Materials"));

        // 5. solveModal
        let modal_cmd = json!({
            "command": "solveModal",
            "network": net,
            "options": { "numModes": 6 }
        })
        .to_string();
        let modal_data = parse_ok_response(&execute_json(&modal_cmd));
        assert!(modal_data["fundamentalFrequencyHz"].as_f64().unwrap() > 0.0);

        // 6. auditStress
        let audit_cmd = json!({ "command": "auditStress", "network": net }).to_string();
        let audit_data = parse_ok_response(&execute_json(&audit_cmd));
        assert!(audit_data.pointer("/audit/verdict").and_then(Value::as_str).is_some());

        // 7. routeManifold3d
        let man_cmd = json!({
            "command": "routeManifold3d",
            "request": {
                "name": "Dual-Source Collector",
                "sources": [
                    { "id": "S1", "position": [0.0, 0.0, 1.0], "flowM3S": 0.015, "reservoirHeadM": 35.0 },
                    { "id": "S2", "position": [4.0, 0.0, 1.0], "flowM3S": 0.015, "reservoirHeadM": 35.0 }
                ],
                "destination": { "name": "VESSEL", "position": [6.0, 8.0, 4.0] },
                "obstacles": []
            }
        })
        .to_string();
        let man_data = parse_ok_response(&execute_json(&man_cmd));
        assert_eq!(man_data.pointer("/result/teeNodeIds").and_then(Value::as_array).map(|a| a.len()), Some(2));
        assert!(man_data["report"].as_str().unwrap().contains("# Piping Engineering Calculation Report"));
    }
}
