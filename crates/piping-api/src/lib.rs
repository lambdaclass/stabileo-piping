#![recursion_limit = "256"]

pub mod clauses;
pub mod commands;
pub mod examples;
pub mod html;
mod isometric_review;
pub mod mcp;
pub mod report;

pub use commands::{
    describe_tools, execute, execute_json, load_example, CodeProvenance, Command, CommandResponse,
};
pub use examples::{epanet_loop_example, pump_to_vessel_example};
pub use clauses::{element_checks, ElementCheck, ReportExtras};
pub use html::render_html_report;
pub use report::{render_markdown_report, render_markdown_report_with};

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

    #[test]
    fn free_axial_rotation_is_visible_in_modal_and_spectrum_results() {
        // A straight span with free torsion can translate the imposed
        // spectrum into positive-frequency modes while excluding a null one.
        let mut network = pump_to_vessel_example();
        network.nodes.truncate(2);
        network.edges.retain(|edge| edge.from == 1 && edge.to == 2);
        network.nodes[0].position = [0., 0., 0.];
        network.nodes[1].position = [6., 0., 0.];
        network.nodes[0].support = piping_ir::SupportKind::Flexible {
            k_trans_kn_m: [1e7; 3],
            k_rot_knm_rad: [0., 1e5, 1e5],
        };
        network.nodes[1].support = piping_ir::SupportKind::Free;
        for mut command in [
            json!({"command":"solveModal", "options":{"numModes":2}}),
            json!({"command":"solveResponseSpectrum", "spectrum":{}, "modalOptions":{"numModes":2}}),
            json!({"command":"solveCirsocResponseSpectrum", "site":{"asG":0.35,"soil":"SC"},
                "modalOptions":{"numModes":2}}),
        ] {
            command["network"] = json!(network);
            let data = parse_ok_response(&execute_json(&command.to_string()));
            let modal = data.get("modal").unwrap_or(&data);
            assert_eq!(modal["modalDiagnostics"]["nullModeCount"], 1);
            assert_eq!(modal["modes"].as_array().unwrap().len(), 2);
            assert!(modal["warnings"].as_array().unwrap().iter().any(|warning|
                warning.as_str().unwrap().contains("1 zero-frequency mode")));
        }
    }

    #[test]
    fn spectrum_commands_retain_diagnostics_of_their_own_modal_solution() {
        let network = pump_to_vessel_example();
        let options = json!({"numModes": 2});
        let run = |mut request: Value| {
            request["network"] = json!(network);
            request["modalOptions"] = options.clone();
            parse_ok_response(&execute_json(&request.to_string()))
        };
        let modal = parse_ok_response(&execute_json(&json!({
            "command": "solveModal", "network": network, "options": options
        }).to_string()));
        let expected = &modal["modalDiagnostics"];
        assert_eq!(expected["nullModeCount"], 0);
        assert!(expected["finiteSpectrumReported"].is_boolean());
        assert!(expected["solver"].is_array());
        for (request, path) in [
            (json!({"command":"solveResponseSpectrum","spectrum":{}}), "/modal"),
            (json!({"command":"solveResponseSpectrumOccasional","spectrum":{}}), "/spectrum/modal"),
            (json!({"command":"solveCirsocResponseSpectrum","site":{"asG":0.35,"soil":"SC"}}), "/modal"),
            (json!({"command":"solveCirsocResponseSpectrum","site":{"asG":0.35,"soil":"SC"},
                    "occasionalCheck":true}), "/response/spectrum/modal"),
        ] {
            let response = run(request);
            let summary = response.pointer(path).unwrap();
            assert_eq!(summary["modalDiagnostics"], *expected, "{path}");
            assert_eq!(summary["modes"], modal["modes"], "{path}");
        }
    }

    #[test]
    fn cirsoc_commands_run_through_json_with_provenance() {
        let mut network = pump_to_vessel_example();
        network.nodes.truncate(2);
        network.nodes[0].position = [0.0, 0.0, 10.0];
        network.nodes[1].position = [6.0, 0.0, 10.0];
        network.edges.retain(|edge| edge.from == 1 && edge.to == 2);
        assert_eq!(network.edges.len(), 1);

        let seismic = json!({
            "command": "solveCirsocSeismic", "network": network, "conditionIndex": 0,
            "directionXy": [0, 1],
            "spec": {
                "site": { "location": { "province": "Mendoza", "department": "Maipú" }, "soil": "SC" },
                "group": "A", "structureHeightM": 18, "referenceZM": 1, "vertical": "permanentDown"
            }
        });
        let data = parse_ok_response(&execute_json(&seismic.to_string()));
        assert_eq!(data["coefficients"]["ca"], 0.37);
        assert_eq!(data["gammaR"], 1.3);
        assert_eq!(data["componentFactors"]["rp"], 6.0);
        assert_eq!(data["vertical"], "permanentDown");
        assert_eq!(data["kFactor"], 1.33);
        assert!(data["reactions"][0]["occForceKn"][2].as_f64().unwrap() > 0.0);
        assert!(data["provenance"]["clause"].as_str().unwrap().contains("[10.4]"));

        let wind = json!({
            "command": "solveCirsocWind", "network": network,
            "spec": { "city": "Comodoro Rivadavia", "riskCategory": "II", "exposure": "C", "direction": "+Y" }
        });
        let data = parse_ok_response(&execute_json(&wind.to_string()));
        assert_eq!(data["speedMS"], 82.7);
        assert_eq!(data["kd"], 1.0);
        let pipe_id = network.edges[0].id.to_string();
        let qz = data["pipeLoads"][&pipe_id]["qzPa"].as_f64().unwrap();
        assert!((qz - 4_186.228_906_531).abs() < 1e-6);
        assert!(data["provenance"]["clause"].as_str().unwrap().contains("(I.1)"));

        let spectrum = json!({
            "command": "solveCirsocResponseSpectrum", "network": network,
            "site": { "asG": 0.35, "soil": "SC" }, "directionXy": [0, 1],
            "combinationRule": "srss", "modalOptions": { "dampingRatio": 0.02 }
        });
        let data = parse_ok_response(&execute_json(&spectrum.to_string()));
        assert_eq!(data["combinationRule"], "srss");
        assert_eq!(data["dampingRatio"], 0.02);
        assert_eq!(data["coefficients"]["t3S"], 13.0);
        assert!(data["modalSaG"].as_array().is_some_and(|modes| !modes.is_empty()));
        assert!(data["provenance"]["edition"].as_str().unwrap().contains("2018"));

        let mut invalid = seismic;
        invalid["spec"]["site"]["soil"] = json!("SF");
        let data: Value = serde_json::from_str(&execute_json(&invalid.to_string())).unwrap();
        assert_eq!(data["status"], "error");
        assert!(data["message"].as_str().unwrap().contains("site-specific"));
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
    fn tee_comparison_is_a_diagnostic_for_one_condition_only() {
        let request = include_str!("../../../docs/examples/tee-comparison.json");
        let result = parse_ok_response(&execute_json(request));
        assert!(result.get("passed").is_none() && result.get("evaluation").is_none());
        assert_eq!(result["legs"].as_array().unwrap().len(), 6);
        assert_eq!(result["conditionId"], "T1P1");
        assert!(result["legs"][2]["historicalRun"].is_null());
        let error: Value = serde_json::from_str(&execute_json(&request.replacen("T1P1", "UNKNOWN", 1))).unwrap();
        assert_eq!(error["status"], "error");
        assert!(error.get("data").is_none());
    }

    #[test]
    fn pressure_cycle_exports_a_diagnostic_and_rejects_incompatible_loads() {
        let input: Value =
            serde_json::from_str(include_str!("../../../docs/examples/pressure-contact.json"))
                .unwrap();
        let mut req = serde_json::json!({
            "command": "reviewPressureCycle", "network": input["network"],
            "fromCondition": "LOW", "toCondition": "HIGH", "stepsPerLeg": 8, "cycles": 2
        });
        let data = parse_ok_response(&execute_json(&req.to_string()));
        assert!(data.get("passed").is_none() && data.get("evaluation").is_none());
        let steps = data["steps"].as_array().unwrap();
        assert_eq!(steps.len(), 33);
        assert_eq!(steps[8]["pressurePa"].as_f64(), Some(1e6));
        for step in steps {
            let motions = step["motions"].as_array().unwrap();
            assert_eq!(
                motions.len(),
                input["network"]["nodes"].as_array().unwrap().len()
            );
            assert_eq!(motions[0]["displacementM"].as_array().unwrap().len(), 3);
            assert!(step["stresses"][0]["vonMisesMpa"].as_f64().unwrap() > 0.);
        }
        let range = &data["stressRanges"][0];
        assert_eq!(range["edgeId"], steps[0]["stresses"][0]["edgeId"]);
        assert!(range["rangeMpa"].as_f64().unwrap() > 0.);
        assert!(range["fromStep"].as_u64().unwrap() < range["toStep"].as_u64().unwrap());
        assert!(range["angleDeg"].is_number());
        assert_eq!(steps[32]["pressurePa"].as_f64(), Some(1e4));
        let shear = |i: usize| steps[i]["contacts"][0]["frictionKn"][0].as_f64().unwrap();
        assert!(shear(8) * shear(16) < 0.);
        for (field, value) in [
            ("stepsPerLeg", serde_json::json!(1)),
            ("cycles", serde_json::json!(5)),
            ("toCondition", serde_json::json!("LIFT")),
            ("toCondition", serde_json::json!("LOW")),
        ] {
            let saved = req[field].take();
            req[field] = value;
            let error: Value = serde_json::from_str(&execute_json(&req.to_string())).unwrap();
            assert_eq!(error["status"], "error");
            assert!(error.get("data").is_none());
            req[field] = saved;
        }
    }

    #[test]
    fn rack_review_keeps_two_cases_and_never_signs_off_a_design() {
        let request = include_str!("../../../docs/examples/rack-coupling.json");
        let a = parse_ok_response(&execute_json(request));
        let b = parse_ok_response(&execute_json(request));
        assert_eq!(a["studyFingerprint"], b["studyFingerprint"]);
        assert_eq!(a["rackNodes"], serde_json::json!([3, 4, 5]));
        assert_eq!(a["stiffness"].as_array().unwrap().len(), 18 * 18);
        assert_eq!(a["cases"][0]["connections"][2]["state"], "seated");
        assert_eq!(a["cases"][1]["connections"][2]["state"], "lifted");
        assert!(a.get("passed").is_none() && a.get("evaluation").is_none());
        let mut changed: Value = serde_json::from_str(request).unwrap();
        changed["study"]["frame"]["loads"][0]["data"]["fz"] = serde_json::json!(-1.);
        let c = parse_ok_response(&execute_json(&changed.to_string()));
        assert_ne!(a["studyFingerprint"], c["studyFingerprint"]);
        assert_eq!(a["networkFingerprint"], c["networkFingerprint"]);
        changed["study"]["attachments"][0]["rackNode"] = serde_json::json!(4);
        let error: Value = serde_json::from_str(&execute_json(&changed.to_string())).unwrap();
        assert_eq!(error["status"], "error");
        assert!(error.get("data").is_none());
    }

    #[test]
    fn rack_second_order_is_an_explicit_top_level_option() {
        let request = include_str!("../../../docs/examples/rack-coupling.json");
        let linear = parse_ok_response(&execute_json(request));
        let mut req: Value = serde_json::from_str(request).unwrap();
        req["rackSecondOrder"] = serde_json::json!(false);
        assert_eq!(parse_ok_response(&execute_json(&req.to_string())), linear);
        assert!(linear["cases"].as_array().unwrap().iter().all(|c| c.get("secondOrder").is_none()));
        req["rackSecondOrder"] = serde_json::json!(true);
        let second = parse_ok_response(&execute_json(&req.to_string()));
        assert_ne!(second["studyFingerprint"], linear["studyFingerprint"]);
        assert_eq!(second["stiffness"], linear["stiffness"]);
        for case in second["cases"].as_array().unwrap() {
            let s = &case["secondOrder"];
            assert!(s["iterations"].is_u64() && s["couplingIterations"].is_u64());
            assert!(s["b2Factor"].as_f64().unwrap() >= 1.);
            assert!(s["relativeResidual"].as_f64().unwrap() <= 1e-6);
            assert!(s["deformedEquilibriumOk"].is_boolean() && s["deformedMaxImbalance"].is_number());
        }
        assert!(second.get("passed").is_none());
        // The option belongs to the command, never to the study.
        let mut nested: Value = serde_json::from_str(request).unwrap();
        nested["study"]["rackSecondOrder"] = serde_json::json!(true);
        let error: Value = serde_json::from_str(&execute_json(&nested.to_string())).unwrap();
        assert_eq!(error["status"], "error");
        req["study"]["memberScreen"] = serde_json::json!({"limits":[{"members":[1,2,3,4],"tensionKn":120,"compressionKn":10,
            "shearYKn":20,"shearZKn":20,"torsionKnm":6,"bendingYKnm":4,"bendingZKnm":12}]});
        let error: Value = serde_json::from_str(&execute_json(&req.to_string())).unwrap();
        assert_eq!(error["status"], "error");
        let tools = parse_ok_response(&execute_json(r#"{"command":"describeTools"}"#));
        let rack = tools["tools"].as_array().unwrap().iter().find(|t| t["name"] == "reviewRackCoupling").unwrap();
        assert_eq!(rack["inputSchema"]["properties"]["rackSecondOrder"]["type"], "boolean");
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
        assert_eq!(tools.len(), 64);

        let names: Vec<&str> = tools
            .iter()
            .filter_map(|t| t.get("name").and_then(Value::as_str))
            .collect();
        assert_eq!(names.iter().collect::<std::collections::HashSet<_>>().len(), tools.len());
        for expected in [
            "describeTools",
            "loadExample",
            "validate",
            "solveHydraulics",
            "hydraulicCatalogs",
            "materialCatalog",
            "lookupValve",
            "evaluateFluidProperties",
            "analyzeMultiphase",
            "solveStress",
            "memberDiagram",
            "reviewLoadPath",
            "reviewPressureCycle",
            "reviewLargeRotation",
            "compareWeldingTees",
            "reviewTeeDirection",
            "reviewRackCoupling",
            "solveCoupled",
            "optimizeDiameters",
            "placeSupports",
            "relievePumpNozzles",
            "optimizeSupportsExact",
            "sizeExpansionLoop",
            "generateReport",
            "importPcf",
            "importCii",
            "importCaesarXml",
            "solveOccasional",
            "screenFlexibilityEq16",
            "solveHydrotest",
            "supportLoadSheet",
            "exportStabileoLoads",
            "supportLoadEnvelope",
            "checkFlangeLeakage",
            "reviewFlanges",
            "reviewFlangeContact",
            "checkFlangeDesign",
            "checkApi610",
            "reviewVerticalPump",
            "checkBranchTee",
            "sizeSpringHanger",
            "routePipe3d",
            "solveThermal",
            "exportPcf",
            "exportCii",
            "renderIsometricSvg",
            "generateBom",
            "routeManifold3d",
            "designSpringHangers",
            "solveSeismicAsce7",
            "solveWindAsce7",
            "solveCirsocSeismic",
            "solveCirsocWind",
            "solveCirsocResponseSpectrum",
            "solveSlugOccasional",
            "solveModal",
            "solveResponseSpectrum",
            "solveResponseSpectrumOccasional",
            "auditStress",
            "evaluateExpansionJoints",
            "checkVesselNozzles",
        ] {
            assert!(
                names.iter().filter(|&&name| name == expected).count() == 1,
                "expected exactly one tool definition for {expected}"
            );
        }

        // Verify provenance metadata is present on code-check tools
        for code_tool in [
            "solveOccasional",
            "solveCirsocSeismic",
            "solveCirsocWind",
            "solveCirsocResponseSpectrum",
            "solveResponseSpectrumOccasional",
            "screenFlexibilityEq16",
            "solveHydrotest",
            "supportLoadSheet",
            "exportStabileoLoads",
            "supportLoadEnvelope",
            "checkFlangeLeakage",
            "reviewFlanges",
            "reviewFlangeContact",
            "checkFlangeDesign",
            "checkApi610",
            "reviewVerticalPump",
            "checkBranchTee",
            "sizeSpringHanger",
            "checkVesselNozzles",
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

    /// Valve control round-trips through the model JSON and solveHydraulics reports
    /// the valve status and its certificate check; without control the output keeps
    /// its old shape (no `valve` per edge, no `valves` in the certificate).
    #[test]
    fn material_catalog_lists_every_standard_grade_with_a_key() {
        let catalog = parse_ok_response(&execute_json(r#"{"command":"materialCatalog"}"#));
        let materials = catalog["materials"].as_array().unwrap();
        assert_eq!(materials.len(), piping_ir::MaterialSpec::all_standard().len());
        assert_eq!(materials[0]["key"], "a106GrB");
        assert_eq!(materials[0]["spec"]["name"], "ASTM A106 Gr. B");
        let spec: piping_ir::MaterialSpec = serde_json::from_value(materials[0]["spec"].clone()).unwrap();
        assert_eq!(spec, piping_ir::MaterialSpec::a106_gr_b());
    }

    #[test]
    fn lookup_valve_returns_b16_10_length_and_mass() {
        let gate = parse_ok_response(&execute_json(
            r#"{"command":"lookupValve","valveType":"gate","pressureClass":150,"dn":150}"#,
        ));
        let expected = piping_ir::catalog::lookup_valve(piping_ir::catalog::ValveType::Gate, 150, 150, None).unwrap();
        assert_eq!(gate["lengthM"].as_f64().unwrap(), expected.length_m);
        assert_eq!(gate["massKg"].as_f64(), expected.mass_kg);
        let missing: Value = serde_json::from_str(&execute_json(
            r#"{"command":"lookupValve","valveType":"gate","pressureClass":150,"dn":15}"#,
        ))
        .unwrap();
        assert_eq!(missing["status"], "error");
    }

    #[test]
    fn hydraulic_catalog_models_round_trip_through_api() {
        let catalog = parse_ok_response(&execute_json(r#"{"command":"hydraulicCatalogs"}"#));
        assert_eq!(catalog["pumps"].as_array().unwrap().len(), 3);
        let water = &catalog["fluids"][0];
        let result = parse_ok_response(&execute_json(&serde_json::json!({
            "command": "evaluateFluidProperties",
            "model": water["model"],
            "temperatureC": 200.0,
            "pressureAbsPa": 3e6,
        }).to_string()));
        assert!(result["warnings"].as_array().unwrap().is_empty());
        assert!(result["properties"]["specificHeatJKgK"].as_f64().unwrap() > 4000.0);
        let table = parse_ok_response(&execute_json(r#"{"command":"evaluateFluidProperties",
            "temperatureC":20,"pressureAbsPa":101325,"model":{"kind":"table","points":[{
            "temperatureC":20,"densityKgM3":900,"dynamicViscosityPaS":0.1,
            "vaporPressurePa":1234,"specificHeatJKgK":2400}]}}"#));
        assert_eq!(table["properties"]["vaporPressurePa"], 1234.0);
    }

    #[test]
    fn solve_hydraulics_reports_valve_control() {
        let mut net = parse_ok_response(&execute_json(
            &json!({ "command": "loadExample", "name": "pump-to-vessel" }).to_string(),
        ));
        let plain = parse_ok_response(&execute_json(
            &json!({ "command": "solveHydraulics", "network": net }).to_string(),
        ));
        assert!(plain["edges"].as_array().unwrap().iter().all(|e| e.get("valve").is_none()));
        assert!(plain["certificate"].get("valves").is_none());

        let edge = net["edges"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|e| e["id"] == 11)
            .unwrap();
        assert_eq!(edge["kind"]["kind"], "valve");
        edge["kind"]["control"] = json!({
            "type": "throttle",
            "flowCoeff": { "cv": 400.0 },
            "opening": 0.8,
            "characteristic": "equalPercentage",
            "fl": 0.9
        });
        let res = parse_ok_response(&execute_json(
            &json!({ "command": "solveHydraulics", "network": net }).to_string(),
        ));
        let valve = res["edges"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["edgeId"] == 11)
            .unwrap()["valve"]
            .clone();
        assert_eq!(valve["valveType"], "throttle");
        assert_eq!(valve["status"], "open");
        assert!(valve["dpPa"].as_f64().unwrap() > 0.0);
        assert!(valve["equivalentCv"].as_f64().unwrap() > 0.0);
        assert!(valve["choked"].is_boolean());
        let checks = res["certificate"]["valves"].as_array().unwrap();
        assert_eq!(checks.len(), 1);
        assert_eq!(checks[0]["edgeId"], 11);
        assert_eq!(checks[0]["passed"], true);
        assert_eq!(res["certificate"]["certified"], true);
    }

    #[test]
    fn surge_property_models_require_one_reviewed_state_for_every_solve() {
        let mut req = json!({
            "command":"analyzeSurge", "network":pump_to_vessel_example(),
            "event":{"kind":"pumpTrip","edgeId":4}, "options":{"durationS":0.06},
        });
        req["network"]["fluid"]["propertyModel"] = json!({"kind":"water"});
        req["network"]["conditions"][0]["temperatureC"] = json!(160);
        let submit = |request: &Value| execute_json(&request.to_string());
        assert!(submit(&req).contains("freezeLiquid"));
        req["options"]["freezeLiquid"] = json!(true);
        assert!(submit(&req).contains("useFluidProperties"));
        req["hydraulicOptions"] = json!({"useFluidProperties":true});
        let good = parse_ok_response(&submit(&req));
        let state = &good["frozenLiquid"];
        assert_eq!(state["temperatureC"], 160.0);
        assert_eq!(good["columnSeparation"]["absolutePressurePa"], state["properties"]["vaporPressurePa"]);
        assert_eq!(good["pass"], false);

        let mut bad = req.clone();
        bad["hydraulicOptions"]["edgeTemperaturesC"] = json!({"1":130});
        assert!(submit(&bad).contains("uniform liquid"));
        bad["network"]["edges"][0]["hydraulicData"] = json!({"temperatureC":160});
        assert_eq!(parse_ok_response(&submit(&bad))["frozenLiquid"], *state);
        bad["hydraulicOptions"]["pressureAbsPa"] = json!(100000);
        assert!(submit(&bad).contains("property warnings"));

        req["hydraulicOptions"]["conditionId"] = json!("missing");
        req["stress"] = json!({"timeHistory":true,"dynamicLoadFactor":0});
        assert!(submit(&req).contains("same operating condition"));
    }

    #[test]
    fn analyze_surge_on_pump_to_vessel_valve_closure_and_pump_trip() {
        let net = parse_ok_response(&execute_json(
            &json!({ "command": "loadExample", "name": "pump-to-vessel" }).to_string(),
        ));
        let close = parse_ok_response(&execute_json(
            &json!({
                "command": "analyzeSurge",
                "network": net,
                "event": { "kind": "valveClosure", "edgeId": 11, "closureTimeS": 0.05 }
            })
            .to_string(),
        ));
        let pipes = close["pipes"].as_array().expect("pipes");
        assert!(!pipes.is_empty());
        let j = &close["joukowsky"];
        assert_eq!(j["edgeId"], 11);
        assert!(j["headChangeM"].as_f64().unwrap() > 0.0);
        assert!(close["maxPressurePa"].as_f64().unwrap() > 0.0);
        // The separator inlet is a demand junction: closing the valve isolates it, and at
        // 150 °C (vapour pressure 4.76 bar abs) the drawn-down branch flashes.
        assert!(close["warnings"].to_string().contains("isolates junction(s) [17]"));
        assert!(!close["columnSeparation"].is_null());
        assert_eq!(close["pass"], false);

        let trip = parse_ok_response(&execute_json(
            &json!({
                "command": "analyzeSurge",
                "network": net,
                "event": { "kind": "pumpTrip", "edgeId": 4 }
            })
            .to_string(),
        ));
        assert!(trip["minPressurePa"].as_f64().unwrap() < close["maxPressurePa"].as_f64().unwrap());

        // A pipe edge is not a valve.
        let bad = execute_json(
            &json!({
                "command": "analyzeSurge",
                "network": net,
                "event": { "kind": "valveClosure", "edgeId": 1, "closureTimeS": 1.0 }
            })
            .to_string(),
        );
        assert!(bad.contains("is not a valve"), "{bad}");
    }

    #[test]
    fn api610_is_enveloped_over_conditions_and_cannot_be_switched_off_when_enforced() {
        use piping_stress::{solve_stress, StressOptions};
        let mut net = crate::examples::pump_to_vessel_example();
        let mut cold = net.conditions[0].clone();
        cold.id = "COLD".into();
        cold.temperature_c = net.install_temperature_c;
        cold.pressure_pa = 3.0e6;
        net.conditions.push(cold);
        let opts = StressOptions::default();
        let both = solve_stress(&net, &opts).unwrap();
        // Each pump's check is the worst of the two conditions run alone.
        for (i, cond) in net.conditions.iter().enumerate() {
            let mut single = net.clone();
            single.conditions = vec![net.conditions[i].clone()];
            let alone = solve_stress(&single, &opts).unwrap();
            for p in &alone.pump_checks {
                let enveloped = both.pump_checks.iter().find(|q| q.edge_id == p.edge_id).unwrap();
                assert!(p.edge_id.is_some());
                assert!(
                    enveloped.ratio.unwrap() >= p.ratio.unwrap() - 1e-12,
                    "pump {:?} in {}: {:?} < {:?}",
                    p.edge_id,
                    cond.id,
                    enveloped.ratio,
                    p.ratio
                );
            }
        }
        assert!(both.pump_checks.iter().all(|p| p.condition_id.is_some()));

        // `enforceApi610` with the checks switched off in the stress options still checks.
        let out = parse_ok_response(&execute_json(
            &json!({
                "command": "solveCoupled",
                "network": crate::examples::pump_to_vessel_example(),
                "constraints": { "stressOptions": { "autoCheckApi610": false } }
            })
            .to_string(),
        ));
        assert_eq!(out["feasible"], false);
        assert!(out["issues"].to_string().contains("api610"));
    }

    #[test]
    fn pipeline_geometry_blocks_signoff_without_masking_occasional_overloads() {
        let input: Value = serde_json::from_str(
            include_str!("../../../docs/examples/rotation-bend.json")
        ).unwrap();
        let mut net = input["network"].clone();
        // D/t above 20 isolates geometry from the separate B31.4 wall screen.
        for edge in net["edges"].as_array_mut().unwrap() {
            edge["kind"]["dn"] = json!(150);
        }
        let mut clear = net.clone();
        clear["edges"][1]["kind"]["bend_radius_m"] = Value::Null;
        for code in ["B31.4", "B31.8"] {
            let run = |network: &Value, cases: Value| {
                parse_ok_response(&execute_json(&json!({
                    "command": "checkPipelineCode",
                    "network": network,
                    "pipeline": {"code": code, "restraint": "unrestrained"},
                    "occasional": cases,
                }).to_string()))
            };
            let steady = run(&net, json!([]));
            assert_eq!(steady["ignoredBendNodes"], json!([3]));
            assert_eq!(steady["converged"], true);
            assert_eq!(steady["verified"], false);
            assert_eq!(steady["passed"], false);
            assert!(steady["maxRatio"].as_f64().unwrap() < 1.0);

            for acceleration in [0.1, 200.0] {
                let cases = json!([{"name": "Y", "accelerationG": [0.0, acceleration, 0.0]}]);
                let held = run(&net, cases.clone());
                let control = run(&clear, cases);
                assert_eq!(held["steadyMaxRatio"], steady["maxRatio"]);
                for (result, reference) in [
                    (&held, &control),
                    (&held["occasional"][0], &control["occasional"][0]),
                ] {
                    assert_eq!(result["ignoredBendNodes"], json!([3]));
                    assert!(result.get("unverifiedSifNodes").is_none());
                    assert_eq!(result["verified"], false);
                    assert_eq!(result["passed"], false);
                    assert_eq!(result["edges"][1]["passed"], false);
                    assert_eq!(result["maxRatio"], reference["maxRatio"]);
                    assert_eq!(result["maxRatio"].as_f64().unwrap() > 1.0, acceleration > 1.0);
                    assert!(reference.get("ignoredBendNodes").is_none());
                    assert_eq!(reference["verified"], true);
                    assert_eq!(reference["passed"], acceleration < 1.0);
                }
            }
        }
    }

    #[test]
    fn check_pipeline_code_b31_4_and_b31_8_on_pump_to_vessel() {
        let net = parse_ok_response(&execute_json(
            &json!({ "command": "loadExample", "name": "pump-to-vessel" }).to_string(),
        ));
        let gas = parse_ok_response(&execute_json(
            &json!({
                "command": "checkPipelineCode",
                "network": net,
                "pipeline": { "code": "B31.8", "locationClass": "class3" }
            })
            .to_string(),
        ));
        assert_eq!(gas["code"], "ASME B31.8");
        assert_eq!(gas["designFactor"].as_f64(), Some(0.5));
        let edges = gas["edges"].as_array().expect("edges");
        assert!(!edges.is_empty());
        // 150 °C = 302 °F: Table 841.1.8-1 interpolates 0.967 → 0.933.
        let t = edges[0]["temperatureFactor"].as_f64().unwrap();
        assert!((t - (0.967 - 0.034 * 2.0 / 50.0)).abs() < 1e-9, "{t}");
        assert_eq!(gas["edition"], "2014");
        assert_eq!(gas["provenance"]["edition"], "2014");
        assert!(gas.get("occasional").is_none());

        let windy = parse_ok_response(&execute_json(
            &json!({
                "command": "checkPipelineCode",
                "network": net,
                "pipeline": { "code": "B31.4" },
                "occasional": [
                    { "name": "Wind +X", "accelerationG": [0.3, 0.0, 0.0] },
                    { "name": "Seismic +Y", "accelerationG": [0.0, 0.5, 0.0] }
                ]
            })
            .to_string(),
        ));
        let occ = windy["occasional"].as_array().expect("occasional");
        assert_eq!(occ.len(), 2);
        assert_eq!(occ[1]["caseName"], "Seismic +Y");
        let check = &occ[0]["edges"][0]["checks"][0];
        assert_eq!(windy["edition"], "2012");
        assert_eq!(windy["provenance"]["edition"], "2012");
        assert!(check["clause"].as_str().unwrap().contains("403.3.1-1"));
        assert!(occ[0]["notes"].to_string().contains("§401.3"));
        assert!(occ.iter().all(|c| c["maxRatio"].as_f64().unwrap() > 0.0));
        let all = windy["edges"].as_array().unwrap().iter().all(|e| e["passed"] == true)
            && occ.iter().all(|c| c["passed"] == true);
        assert_eq!(windy["passed"], json!(all));
        // The headline ratio covers the occasional cases too.
        let worst_occ = occ.iter().map(|c| c["maxRatio"].as_f64().unwrap()).fold(0.0, f64::max);
        let steady = windy["steadyMaxRatio"].as_f64().unwrap();
        assert_eq!(windy["maxRatio"].as_f64().unwrap(), worst_occ.max(steady));
        assert!(occ.iter().all(|c| c["verified"].is_boolean()));

        let liquid = parse_ok_response(&execute_json(
            &json!({
                "command": "checkPipelineCode",
                "network": net,
                "pipeline": { "code": "B31.4", "restraint": "restrained" }
            })
            .to_string(),
        ));
        assert_eq!(liquid["designFactor"].as_f64(), Some(0.72));
        // The example runs at 150 °C, beyond the 120 °C scope of B31.4.
        assert!(liquid["warnings"].to_string().contains("120 °C"));

        let bad = execute_json(
            &json!({
                "command": "checkPipelineCode",
                "network": net,
                "pipeline": { "code": "B31.8", "weldJointFactor": 1.5 }
            })
            .to_string(),
        );
        assert!(bad.contains("weldJointFactor"), "{bad}");
    }

    #[test]
    fn analyze_surge_with_stress_runs_the_leg_forces_as_an_occasional_case() {
        let net = parse_ok_response(&execute_json(
            &json!({ "command": "loadExample", "name": "pump-to-vessel" }).to_string(),
        ));
        let run = |dlf: f64| {
            parse_ok_response(&execute_json(
                &json!({
                    "command": "analyzeSurge",
                    "network": net,
                    "event": { "kind": "valveClosure", "edgeId": 11, "closureTimeS": 0.05 },
                    "stress": { "dynamicLoadFactor": dlf }
                })
                .to_string(),
            ))
        };
        let out = run(2.0);
        let legs = out["legs"].as_array().expect("legs");
        assert!(!legs.is_empty());
        assert!(legs.iter().any(|l| l["peakForceN"].as_f64().unwrap().abs() > 0.0));
        let forces = out["surgeLoadCase"]["nodalForcesN"].as_array().expect("forces");
        assert!(!forces.is_empty());
        let occ = &out["occasionalStress"];
        assert_eq!(occ["kFactor"].as_f64(), Some(1.33));
        assert!(occ["governingRatio"].as_f64().unwrap() > 0.0);
        assert!(out["provenanceOccasional"]["clause"].is_string());

        // The forces scale with the DLF.
        let half = run(1.0);
        let f2 = forces[0][1][0].as_f64().unwrap();
        let f1 = half["surgeLoadCase"]["nodalForcesN"][0][1][0].as_f64().unwrap();
        assert!((f2 - 2.0 * f1).abs() <= 1e-9 * f2.abs().max(1.0), "{f2} vs 2 x {f1}");

        let bad = execute_json(
            &json!({
                "command": "analyzeSurge",
                "network": net,
                "event": { "kind": "valveClosure", "edgeId": 11, "closureTimeS": 0.05 },
                "stress": { "dynamicLoadFactor": 0.0 }
            })
            .to_string(),
        );
        assert!(bad.contains("dynamicLoadFactor"), "{bad}");
    }

    #[test]
    fn surge_history_retains_unverified_branch_factors_in_the_verdict() {
        let mut request = json!({
            "command":"analyzeSurge", "network":crate::examples::pump_to_vessel_example(),
            "event":{"kind":"pumpTrip","edgeId":4,"inertia":{"inertiaKgM2":1,"speedRpm":1480}},
            "options":{"durationS":0.001,"minReaches":4,"historyNodes":[5,7,13],
                       "demandModel":"orifice","fluidBulkModulusPa":2.19e9},
            "stress":{"timeHistory":true,"modes":2,"dynamicLoadFactor":0,
                      "recordSupportHistory":true,"recordProbeMotion":true}
        });
        let original = request["network"].clone();
        for variant in ["original", "lateral", "oversize"] {
            request["network"] = original.clone();
            let net = &mut request["network"];
            match variant {
                "lateral" => {
                    let n = net["nodes"].as_array_mut().unwrap().iter_mut().find(|n| n["id"] == 3).unwrap();
                    n["position"][0] = json!(n["position"][0].as_f64().unwrap() + 0.35);
                }
                "oversize" => {
                    let e = net["edges"].as_array_mut().unwrap().iter_mut().find(|e| e["id"] == 2).unwrap();
                    e["kind"]["dn"] = json!(300);
                }
                _ => {}
            }
            let out = parse_ok_response(&execute_json(&request.to_string()));
            let h = &out["structuralHistory"];
            let valid = variant == "original";
            assert_eq!(out["pass"], true);
            assert_eq!(h["supportModeCheck"], "withinThreshold");
            assert_eq!(h["verified"], valid, "{variant}");
            assert!(!h["supportHistory"].as_array().unwrap().is_empty());
            let edges = h["edgePeaks"].as_array().unwrap();
            assert!(!edges.is_empty());
            for edge in edges {
                assert!(edge["ratio"].as_f64().unwrap() < 1.);
                assert_eq!(edge["passed"], valid, "{variant}");
            }
            if valid {
                assert_eq!(h["verificationIssues"], json!([]));
                assert!(h.get("unverifiedSifNodes").is_none());
            } else {
                assert_eq!(h["verificationIssues"], json!(["unverifiedSif"]));
                assert_eq!(h["unverifiedSifNodes"], json!([3]));
            }
        }
    }

    #[test]
    fn ignored_bends_hold_both_surge_checks_without_changing_the_solved_geometry() {
        let mut request = json!({
            "command":"analyzeSurge", "network":pump_to_vessel_example(),
            "event":{"kind":"pumpTrip","edgeId":4,"inertia":{"inertiaKgM2":1,"speedRpm":1480}},
            "options":{"durationS":0.001,"minReaches":4,"historyNodes":[5,7,13],
                       "demandModel":"orifice","fluidBulkModulusPa":2.19e9},
            "stress":{"timeHistory":true,"modes":2,"dynamicLoadFactor":2,
                      "recordSupportHistory":true,"recordProbeMotion":true}
        });
        // One existing bend at a new rest, a tee, a pump connection, a
        // collinear pair and an oversized radius. Other arcs remain valid.
        let net = &mut request["network"];
        for (id, kind) in [(2, "rest"), (4, "free"), (12, "free")] {
            let n = net["nodes"].as_array_mut().unwrap().iter_mut().find(|n| n["id"] == id).unwrap();
            n["support"] = json!({"kind":kind});
        }
        for (id, radius) in [(2, 0.25), (3, 0.25), (12, 0.25), (15, 20.0)] {
            let e = net["edges"].as_array_mut().unwrap().iter_mut().find(|e| e["id"] == id).unwrap();
            e["kind"]["bend_radius_m"] = json!(radius);
        }
        let data = parse_ok_response(&execute_json(&request.to_string()));
        for e in request["network"]["edges"].as_array_mut().unwrap() {
            if [1, 2, 3, 12, 15].iter().any(|id| e["id"] == *id) {
                e["kind"].as_object_mut().unwrap().remove("bend_radius_m");
            }
        }
        let control = parse_ok_response(&execute_json(&request.to_string()));
        assert_eq!(data["pass"], true);
        let history = &data["structuralHistory"];
        assert_eq!(history["verificationIssues"], json!(["ignoredBend"]));
        assert_eq!(history["supportModeCheck"], "withinThreshold");
        assert!(!history["supportHistory"].as_array().unwrap().is_empty());
        assert_eq!(data["occasionalStress"]["passed"], false);
        for (key, rows) in [("structuralHistory", "edgePeaks"), ("occasionalStress", "edges")] {
            let (held, clear) = (&data[key], &control[key]);
            assert_eq!(held["verified"], false);
            assert_eq!(held["ignoredBendNodes"], json!([2, 3, 4, 12, 15]));
            assert!(held.get("unverifiedSifNodes").is_none());
            assert_eq!(clear["verified"], true);
            assert!(clear.get("ignoredBendNodes").is_none());
            let edges = held[rows].as_array().unwrap();
            let reference = clear[rows].as_array().unwrap();
            assert!(!edges.is_empty() && edges.len() == reference.len());
            for edge in edges {
                let other = reference.iter().find(|e| e["edgeId"] == edge["edgeId"]).unwrap();
                assert_eq!(edge["passed"], false);
                assert_eq!(other["passed"], true);
                assert!((edge["ratio"].as_f64().unwrap() - other["ratio"].as_f64().unwrap()).abs() < 1e-8);
            }
        }
    }

    #[test]
    fn ignored_bend_blocks_precomputed_loads_including_an_older_result_without_the_field() {
        let mut net = pump_to_vessel_example();
        net.nodes.iter_mut().find(|n| n.id == 2).unwrap().support = piping_ir::SupportKind::Rest { friction: 0. };
        let spectrum = parse_ok_response(&execute_json(&json!({
            "command":"solveResponseSpectrumOccasional", "network":net,
            "modalOptions":{"numModes":2}, "spectrum":{}
        }).to_string()));
        let mut result = spectrum["occasional"].clone();
        assert_eq!(result["ignoredBendNodes"], json!([2]));
        assert_eq!(result["verified"], false);
        assert_eq!(result["passed"], false);
        let transfer = |r: &Value| {
            let out: Value = serde_json::from_str(&execute_json(&json!({
                "command":"supportLoadSheet", "network":net,
                "sheetOptions":{"occasional":[{"kind":"other","result":r}]}
            }).to_string())).unwrap();
            assert_eq!(out["status"], "error");
            assert!(out.get("data").is_none());
            out["message"].as_str().unwrap().to_string()
        };
        assert!(transfer(&result).contains("Unverified occasional result"));
        result["verified"] = json!(true);
        assert!(transfer(&result).contains("Unverified occasional result"));
        result.as_object_mut().unwrap().remove("ignoredBendNodes");
        assert!(transfer(&result).contains("ignored bend radii at N2"));
    }

    #[test]
    fn surge_history_without_static_check_validates_devices_and_preserves_end_forces() {
        let mut request = json!({
            "command":"analyzeSurge", "network":crate::examples::pump_to_vessel_example(),
            "event":{"kind":"valveClosure","edgeId":11,"closureTimeS":0.05},
            "options":{"durationS":0.1,"recordLegForces":true,"maxHistoryPoints":5},
            "stress":{"timeHistory":true,"modes":8,"dynamicLoadFactor":0}
        });
        let out = parse_ok_response(&execute_json(&request.to_string()));
        assert!(out.get("occasionalStress").is_none());
        let h = &out["structuralHistory"];
        assert_eq!(h["timesS"], out["legForceTimesS"]);
        let diagnostics = &h["modalDiagnostics"];
        assert_eq!(diagnostics["nullModeCount"], 0);
        assert!(diagnostics["finiteSpectrumReported"].is_boolean());
        let codes: Vec<_> = diagnostics["solver"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| {
                let code = entry["code"].as_str().unwrap();
                let severity = entry["severity"].as_str().unwrap();
                assert!(!code.is_empty() && matches!(severity, "warning" | "error"));
                (code, severity)
            })
            .collect();
        assert!(codes.windows(2).all(|pair| pair[0] < pair[1]));
        let mass = &h["modalMass"];
        assert_eq!(mass["target"], 0.9);
        for axis in ["x", "y", "z"] {
            let fraction = mass[axis].as_f64().unwrap();
            assert!((0.0..0.9).contains(&fraction));
            let prefix = format!("Cumulative modal mass participation along {} ", axis.to_uppercase());
            assert!(h["warnings"].as_array().unwrap().iter().any(|w| w.as_str().unwrap().starts_with(&prefix)));
        }
        assert!(h["reducedPeakRatio"].is_number());
        assert!(h["damperForcesN"].as_array().unwrap().is_empty());
        for leg in out["legs"].as_array().unwrap() {
            let ends = leg["endThrustsN"].as_array().unwrap();
            assert_eq!(ends.len(), h["timesS"].as_array().unwrap().len());
            for (pair,f) in ends.iter().zip(leg["forceHistoryN"].as_array().unwrap()) {
                assert_eq!(pair[0].as_f64().unwrap()+pair[1].as_f64().unwrap(), f.as_f64().unwrap());
            }
        }
        for (node,axis,c,deadband,msg) in [
            (13,[0,0,0],1,0,"axis"),(999,[1,0,0],1,0,"Unknown transient node"),
            (13,[1,0,0],0,0,"coefficient"),(13,[1,0,0],1,-1,"deadband"),
        ] {
            request["stress"]["dampers"] = json!([{"nodeId":node,"axis":axis,"dampingNsM":c,"deadbandMS":deadband}]);
            let response = execute_json(&request.to_string());
            assert!(response.contains(msg),"{response}");
        }
    }

    #[test]
    fn surge_support_history_uses_selected_reactions_and_the_full_structural_clock() {
        let mut request = json!({
            "command": "analyzeSurge", "network": pump_to_vessel_example(),
            "event": {"kind": "valveClosure", "edgeId": 11, "closureTimeS": 0.05},
            "options": {"durationS": 0.1, "historyNodes": [17, 13, 1, 17], "maxHistoryPoints": 5},
            "stress": {"timeHistory": true, "modes": 8, "dynamicLoadFactor": 0,
                "dampers": [{"nodeId": 13, "axis": [1, 0, 1], "dampingNsM": 10000}]}
        });
        let run = |req: &Value| parse_ok_response(&execute_json(&req.to_string()));
        let baseline = run(&request);
        assert!(baseline["structuralHistory"].get("supportHistory").is_none());
        request["stress"]["recordSupportHistory"] = json!(true);
        let mut result = run(&request);
        assert!(result["structuralHistory"].get("probeMotion").is_none());
        let structural = result["structuralHistory"].as_object_mut().unwrap();
        let rows = structural.remove("supportHistory").unwrap();
        let omissions = structural.remove("recordingOmissions").unwrap();
        assert_eq!(omissions, json!([
            {"nodeId": 13, "quantity": "supportHistory", "reason": "noReaction"}
        ]));
        assert_eq!(result, baseline);
        let h = &result["structuralHistory"];
        assert!(h["reducedModes"].as_u64().unwrap() > 0);
        let times = h["timesS"].as_array().unwrap();
        assert!(times.len() > result["historyTimesS"].as_array().unwrap().len());
        let midpoints: Vec<_> = times.windows(2)
            .map(|t| (t[0].as_f64().unwrap() + t[1].as_f64().unwrap()) / 2.)
            .collect();
        // N13 is free, N17 is repeated and other supports were not requested.
        let traces = rows.as_array().unwrap();
        assert_eq!(traces.len(), 2);
        assert_eq!(traces[0]["nodeId"], 1);
        assert_eq!(traces[1]["nodeId"], 17);
        let mut distinct_peaks = false;
        for row in traces {
            assert_eq!(row["timesS"], json!(midpoints));
            let mut indices = Vec::new();
            for (key, field) in [("supportPeaks", "forceKn"), ("supportMomentPeaks", "momentKnm")] {
                let peak = h[key].as_array().unwrap().iter()
                    .find(|p| p["nodeId"] == row["nodeId"]).unwrap();
                let samples: Vec<[f64; 3]> = serde_json::from_value(row[field].clone()).unwrap();
                assert_eq!(samples.len(), midpoints.len());
                let norm2 = |v: [f64; 3]| v.iter().map(|x| x * x).sum::<f64>();
                let i = (1..samples.len()).fold(0, |best, i| {
                    if norm2(samples[i]) > norm2(samples[best]) { i } else { best }
                });
                indices.push(i);
                assert_eq!(peak["timeS"], row["timesS"][i]);
                assert_eq!(peak["forceKn"], row["forceKn"][i]);
                assert_eq!(peak["momentKnm"], row["momentKnm"][i]);
            }
            distinct_peaks |= indices[0] != indices[1];
        }
        assert!(distinct_peaks);
        request["stress"]["recordProbeMotion"] = json!(true);
        let both = run(&request);
        assert_eq!(both["structuralHistory"]["supportHistory"], rows);
        assert_eq!(both["structuralHistory"]["recordingOmissions"], omissions);
        assert_eq!(both["structuralHistory"]["probeMotion"].as_array().unwrap().len(), 3);
    }

    #[test]
    fn surge_support_history_requires_explicit_probes_and_time_history() {
        let mut request = json!({
            "command": "analyzeSurge", "network": pump_to_vessel_example(),
            "event": {"kind": "valveClosure", "edgeId": 11, "closureTimeS": 0.05},
            "stress": {"recordSupportHistory": true}
        });
        let check = |req: &Value, message: &str| {
            let response: Value = serde_json::from_str(&execute_json(&req.to_string())).unwrap();
            assert_eq!(response["status"], "error");
            assert!(response["message"].as_str().unwrap().contains(message), "{response}");
        };
        check(&request, "timeHistory");
        request["stress"]["timeHistory"] = json!(true);
        check(&request, "historyNodes");
        request["options"] = json!({"historyNodes": []});
        check(&request, "historyNodes");
        request["options"]["historyNodes"] = json!([999]);
        check(&request, "History node 999");
    }

    #[test]
    fn bilinear_stops_withhold_occasional_and_history_passes() {
        let mut net = pump_to_vessel_example();
        net.nodes[0].support = piping_ir::SupportKind::Flexible {
            k_trans_kn_m: [0.; 3], k_rot_knm_rad: [1e5, 0., 0.],
        };
        net.stress_data.fixed_dofs.insert(1, [true, true, true, false, true, true]);
        let run = |model: &piping_ir::PipingNetwork, mut request: Value| {
            request["network"] = json!(model);
            parse_ok_response(&execute_json(&request.to_string()))
        };
        let seismic = json!({
            "command":"solveOccasional", "conditionIndex":0,
            "loadCase":{"name":"Small earthquake","accelerationG":[0.01,0.,0.],"kFactor":1.33}
        });
        let linear = run(&net, seismic.clone());
        assert_eq!(linear["passed"], true);
        net.stress_data.bilinear_stops.insert(1, vec![piping_ir::BilinearStop {
            dof: 3, yield_load: Some(100.), second_stiffness: 10.,
        }]);
        let check = |case: &Value, key: &str| {
            assert_eq!(case["verified"], false);
            let edges = case[key].as_array().unwrap();
            assert!(edges.iter().any(|e| e["ratio"].as_f64().unwrap() <= 1.));
            assert!(edges.iter().all(|e| e["passed"] == false));
            assert!(case["warnings"].as_array().unwrap().iter().any(|w| w == piping_stress::BILINEAR_LIMITATION));
        };
        let sheet = run(&net, json!({"command":"supportLoadSheet"}));
        assert_eq!(sheet["initialStiffnessOnly"], true);
        assert_eq!(sheet["transferIssue"], piping_stress::BILINEAR_LIMITATION);
        assert!(sheet.get("stabileoFragment").is_none());
        assert!(!sheet["supports"].as_array().unwrap().is_empty());
        let static_case = run(&net, seismic);
        assert_eq!(static_case["governingRatio"], linear["governingRatio"]);
        assert_eq!(static_case["passed"], false);
        check(&static_case, "edges");
        let spectrum = run(&net, json!({
            "command":"solveResponseSpectrumOccasional","modalOptions":{"numModes":2},"spectrum":{}
        }));
        assert_eq!(spectrum["occasional"]["passed"], false);
        check(&spectrum["occasional"], "edges");
        let surge = run(&net, json!({
            "command":"analyzeSurge",
            "event":{"kind":"valveClosure","edgeId":11,"closureTimeS":0.05},
            "options":{"durationS":0.2,"minReaches":4},
            "stress":{"dynamicLoadFactor":2.0,"timeHistory":true,"modes":2}
        }));
        assert_eq!(surge["occasionalStress"]["passed"], false);
        check(&surge["occasionalStress"], "edges");
        check(&surge["structuralHistory"], "edgePeaks");
        assert!(surge["structuralHistory"]["verificationIssues"].as_array().unwrap()
            .contains(&json!("bilinearInitialStiffness")));
    }

    #[test]
    fn dynamic_mesh_limit_blocks_only_checks_using_the_limited_modes() {
        let mut net = parse_ok_response(&execute_json(
            &json!({ "command": "loadExample", "name": "pump-to-vessel" }).to_string(),
        ));
        // Force the last span past the 64-element cap at the initial mesh frequency.
        net["nodes"][16]["position"][0] = json!(420.0);
        let run = |stress: Value| {
            parse_ok_response(&execute_json(&json!({
                "command": "analyzeSurge", "network": net,
                "event": { "kind": "valveClosure", "edgeId": 11, "closureTimeS": 0.05 },
                "options": { "durationS": 0.2, "minReaches": 4 },
                "stress": stress
            }).to_string()))
        };
        let check_unverified = |case: &Value, key: &str| {
            assert_eq!(case["verified"], false);
            let edges = case[key].as_array().unwrap();
            assert!(edges.iter().any(|e| e["ratio"].as_f64().unwrap() <= 1.0));
            assert!(edges.iter().all(|e| e["passed"] == false));
        };
        let dynamic = run(json!({"computeDlf": true, "timeHistory": true, "modes": 2}));
        let history = &dynamic["structuralHistory"];
        assert!(history["verificationIssues"].as_array().unwrap().contains(&json!("spanMeshLimit")));
        check_unverified(history, "edgePeaks");
        assert_eq!(dynamic["dynamicLoadFactors"]["spanMeshLimited"], true);
        assert_eq!(dynamic["occasionalStress"]["passed"], false);
        check_unverified(&dynamic["occasionalStress"], "edges");

        // Fixed DLF does not depend on the modal solve, even if requested alongside it.
        let fixed = run(json!({"dynamicLoadFactor": 2.0, "timeHistory": true, "modes": 2}));
        check_unverified(&fixed["structuralHistory"], "edgePeaks");
        assert_eq!(fixed["occasionalStress"]["verified"], true);
        assert_eq!(fixed["pass"], dynamic["pass"]);

        let spectrum = parse_ok_response(&execute_json(&json!({
            "command": "solveResponseSpectrumOccasional", "network": net,
            "modalOptions": {"numModes":2}, "spectrum": {}
        }).to_string()));
        assert_eq!(spectrum["spectrum"]["modal"]["spanMeshLimited"], true);
        assert_eq!(spectrum["occasional"]["passed"], false);
        check_unverified(&spectrum["occasional"], "edges");

        // The sheet also emits a structural fragment without case verdicts.
        // Do not convert a diagnostic result into transferable loads.
        let transfer = |result: &Value| -> Value {
            serde_json::from_str(&execute_json(&json!({
                "command": "supportLoadSheet", "network": net,
                "sheetOptions": {"occasional": [{"kind": "other", "result": result}]}
            }).to_string())).unwrap()
        };
        let mut legacy = fixed["occasionalStress"].clone();
        legacy.as_object_mut().unwrap().remove("verified");
        for result in [&dynamic["occasionalStress"], &spectrum["occasional"], &legacy] {
            let error = transfer(result);
            assert_eq!(error["status"], "error");
            assert!(error["message"].as_str().unwrap().contains("Unverified occasional result"));
            assert!(error.get("data").is_none());
        }
        let fixed_sheet = transfer(&fixed["occasionalStress"]);
        assert_eq!(fixed_sheet["status"], "ok", "{fixed_sheet}");
        assert!(fixed_sheet["data"]["stabileoFragment"].is_string());
    }

    #[test]
    fn dynamic_history_recovers_the_high_friction_examples() {
        let mut net = parse_ok_response(&execute_json(
            &json!({ "command": "loadExample", "name": "pump-to-vessel" }).to_string(),
        ));
        // Both synthetic cases used to trigger contact fallback. Modal sensitivity
        // is a separate check and may still keep a two-mode history unverified.
        for mu in [10., 50.] {
            for node in net["nodes"].as_array_mut().unwrap() {
                if let Some(friction) = node["support"].get_mut("friction") {
                    *friction = json!(mu);
                }
            }
            let data = parse_ok_response(&execute_json(&json!({
                "command": "analyzeSurge", "network": net,
                "event": { "kind": "valveClosure", "edgeId": 11, "closureTimeS": 0.05 },
                "options": { "durationS": 0.1, "minReaches": 4 },
                "stress": { "timeHistory": true, "modes": 2, "dynamicLoadFactor": 0,
                            "options": { "useNonlinearContact": true } }
            }).to_string()));
            let issues = data["structuralHistory"]["verificationIssues"].as_array().unwrap();
            assert!(!issues.contains(&json!("sustainedContactFallback")), "mu={mu}: {issues:?}");
        }
    }

    #[test]
    fn dynamic_history_reports_contact_fallback_separately_from_linear_by_choice() {
        // Seed 283 in contact_ambiguity.rs has multiple equilibria at the first load.
        // Add the closing valve upstream of the anchor so it cannot stiffen the riser.
        let mut input: Value = serde_json::from_str(include_str!(
            "../../../docs/examples/guide-friction-ambiguity.json"
        )).unwrap();
        let net = &mut input["network"];
        net["conditions"].as_array_mut().unwrap().truncate(1);
        let nodes = net["nodes"].as_array_mut().unwrap();
        nodes[0]["hydraulic"] = json!({"kind":"junction","demand_m3_s":0});
        nodes.push(json!({
            "id":6, "name":"Inlet", "position":[-0.4,0,0], "support":{"kind":"free"},
            "hydraulic":{"kind":"reservoir","total_head_m":80}
        }));
        net["edges"].as_array_mut().unwrap().push(json!({
            "id":11, "name":"Valve", "from":6, "to":1, "material":"steel",
            "kind":{"kind":"valve","dn":150,"schedule":"40","open":true,"mass_kg":1,"minor_loss_k":3.5}
        }));
        for (mu, nonlinear, fallback) in [(0.4, true, false), (0.5, true, true), (0.5, false, false)] {
            net["nodes"][3]["support"]["friction"] = json!(mu);
            let data = parse_ok_response(&execute_json(&json!({
                "command": "analyzeSurge", "network": net,
                "event": { "kind": "valveClosure", "edgeId": 11, "closureTimeS": 0.05 },
                "options": { "durationS": 0.1, "minReaches": 4 },
                "stress": { "timeHistory": true, "modes": 8, "dynamicLoadFactor": 0,
                            "options": { "enableBourdon": true, "useNonlinearContact": nonlinear } }
            }).to_string()));
            let history = &data["structuralHistory"];
            let expected = if fallback { json!(["sustainedContactFallback"]) } else { json!([]) };
            assert_eq!(history["verificationIssues"], expected, "mu={mu}, nonlinear={nonlinear}");
            assert_eq!(history["verified"], !fallback);
            let edges = history["edgePeaks"].as_array().unwrap();
            assert!(edges.iter().any(|e| e["ratio"].as_f64().unwrap() < 1.0));
            for e in edges {
                assert_eq!(e["passed"], !fallback && e["ratio"].as_f64().unwrap() <= 1.0);
            }
        }
    }

    #[test]
    fn analyze_surge_computes_a_load_factor_per_leg_from_the_modes() {
        let net = parse_ok_response(&execute_json(
            &json!({ "command": "loadExample", "name": "pump-to-vessel" }).to_string(),
        ));
        let out = parse_ok_response(&execute_json(
            &json!({
                "command": "analyzeSurge",
                "network": net,
                "event": { "kind": "valveClosure", "edgeId": 11, "closureTimeS": 0.05 },
                "stress": { "computeDlf": true, "dynamicLoadFactor": 0, "modes": 8, "timeHistory": true,
                    "dampers": [{"nodeId":13,"axis":[1,0,1], "dampingNsM":10000, "deadbandMS":0}] }
            })
            .to_string(),
        ));
        let history = &out["structuralHistory"];
        let points = history["maxDisplacementM"].as_array().unwrap();
        assert_eq!(points.len(), history["timesS"].as_array().unwrap().len());
        assert!(points.iter().any(|x| x.as_f64().unwrap() > 0.0));
        assert_eq!(points.len(), out["steps"].as_u64().unwrap() as usize + 1);
        let ratios = history["governingRatio"].as_array().unwrap();
        assert_eq!(ratios.len(), points.len());
        let edges = history["edgePeaks"].as_array().unwrap();
        assert!(edges.iter().any(|e| e["sOccMpa"].as_f64().unwrap() > 0.0));
        let max_ratio = |xs: Vec<f64>| xs.into_iter().fold(0.0, f64::max);
        assert_eq!(max_ratio(edges.iter().map(|e| e["ratio"].as_f64().unwrap()).collect()),
                   max_ratio(ratios.iter().map(|r| r.as_f64().unwrap()).collect()));
        assert!(history["supportPeaks"].as_array().unwrap().iter().any(|s|
            s["forceKn"].as_array().unwrap().iter().any(|f| f.as_f64().unwrap().abs() > 0.)));
        let forces = history["damperForcesN"][0].as_array().unwrap();
        assert_eq!(forces.len() + 1, points.len());
        assert!(forces.iter().any(|x| x.as_f64().unwrap().abs() > 0.0));
        let dl = &out["dynamicLoadFactors"];
        let reference = parse_ok_response(&execute_json(&json!({
            "command": "solveModal", "network": net, "options": { "numModes": 8 }
        }).to_string()));
        assert!(reference["modalDiagnostics"].is_object());
        assert_eq!(dl["modalDiagnostics"], reference["modalDiagnostics"]);
        let dlf_only = parse_ok_response(&execute_json(&json!({
            "command": "analyzeSurge", "network": net,
            "event": {"kind": "valveClosure", "edgeId": 11, "closureTimeS": 0.05},
            "options": {"durationS": 0.2, "minReaches": 4},
            "stress": {"computeDlf": true, "modes": 8}
        }).to_string()));
        assert!(dlf_only.get("structuralHistory").is_none());
        assert_eq!(dlf_only["dynamicLoadFactors"]["modalDiagnostics"], reference["modalDiagnostics"]);
        assert_eq!(dl["modalConditionId"], net["conditions"][0]["id"]);
        assert_eq!(dl["stressConditionId"], net["conditions"][0]["id"]);
        assert_eq!(reference["minMassParticipation"], 0.9);
        let mass = &dl["modalMass"];
        assert_eq!(mass["target"], reference["minMassParticipation"]);
        for axis in ["x", "y", "z"] {
            let key = format!("cumulativeMassRatio{}", axis.to_uppercase());
            assert!(mass[axis].is_number());
            assert_eq!(mass[axis], reference[key]);
        }
        let legs = dl["legs"].as_array().expect("per-leg factors");
        assert_eq!(legs.len(), out["legs"].as_array().unwrap().len());
        assert!(!dl["frequenciesHz"].as_array().unwrap().is_empty());
        for leg in legs {
            let d = leg["dynamicLoadFactor"].as_f64().unwrap();
            assert!(d.is_finite() && d >= 1.0, "{d}");
        }
        assert!(out["surgeLoadCase"]["name"].as_str().unwrap().contains("computed DLF"));
        // The histories are only an internal input unless asked for.
        assert!(out.get("legForceTimesS").is_none());
        assert!(out["legs"].as_array().unwrap().iter().all(|l| l.get("forceHistoryN").is_none()));
        // Leg end forces are the peak force times that leg's factor (one leg ⇒ exact match).
        let fixed = parse_ok_response(&execute_json(
            &json!({
                "command": "analyzeSurge",
                "network": net,
                "event": { "kind": "valveClosure", "edgeId": 11, "closureTimeS": 0.05 },
                "stress": { "dynamicLoadFactor": 1.0 }
            })
            .to_string(),
        ));
        assert!(fixed.get("dynamicLoadFactors").is_none());
        let total = |v: &serde_json::Value| -> f64 {
            v["surgeLoadCase"]["nodalForcesN"].as_array().unwrap().iter()
                .map(|f| f[1].as_array().unwrap().iter().map(|c| c.as_f64().unwrap().abs()).sum::<f64>())
                .sum()
        };
        let max_dlf = legs.iter().map(|l| l["dynamicLoadFactor"].as_f64().unwrap()).fold(0.0, f64::max);
        let min_dlf = legs.iter().map(|l| l["dynamicLoadFactor"].as_f64().unwrap()).fold(f64::INFINITY, f64::min);
        assert!(total(&out) <= max_dlf * total(&fixed) * (1.0 + 1e-9));
        assert!(total(&out) >= min_dlf * total(&fixed) * (1.0 - 1e-9));
        // And the histories come back when they are asked for.
        let rec = parse_ok_response(&execute_json(
            &json!({
                "command": "analyzeSurge",
                "network": net,
                "event": { "kind": "valveClosure", "edgeId": 11, "closureTimeS": 0.05 },
                "options": { "recordLegForces": true }
            })
            .to_string(),
        ));
        assert!(rec["legForceTimesS"].as_array().unwrap().len() > 2);
    }

    #[test]
    fn optimize_supports_exact_proves_the_rest_layout_of_the_loop_network() {
        let net = parse_ok_response(&execute_json(
            &json!({ "command": "loadExample", "name": "loop-network" }).to_string(),
        ));
        let out = parse_ok_response(&execute_json(
            &json!({ "command": "optimizeSupportsExact", "network": net }).to_string(),
        ));
        // Observed: candidates 2–6, rests at 3, 4, 5, 6 ($480), closed in 8 nodes, and the
        // layout passes the full coupled evaluation.
        assert_eq!(out["optimal"], json!(true));
        let supported = out["supported"].as_array().unwrap();
        assert!(!supported.is_empty() && supported.len() <= 5);
        assert_eq!(out["supportCostUsd"].as_f64().unwrap(), 120.0 * supported.len() as f64);
        assert!(out["predictedMaxSlRatio"].as_f64().unwrap() <= 1.0 + 1e-9);
        assert_eq!(out["evaluation"]["feasible"], json!(true), "{}", out["evaluation"]["violations"]);
        assert!(out["provenance"]["exclusions"][0].as_str().unwrap().contains("thermal"));
    }

    #[test]
    fn analyze_multiphase_along_a_network_path_and_on_segments() {
        let net = parse_ok_response(&execute_json(
            &json!({ "command": "loadExample", "name": "pump-to-vessel" }).to_string(),
        ));
        let fluid = json!({
            "liquidDensityKgM3": 998.0, "liquidViscosityPaS": 1.0e-3, "surfaceTensionNM": 0.072,
            "gasViscosityPaS": 1.8e-5,
            "gasDensity": { "kind": "idealGas", "molarMassKgMol": 0.029, "compressibilityFactor": 1.0, "temperatureK": 293.15 }
        });
        let rates = json!({ "kind": "mass", "liquidKgS": 10.0, "gasKgS": 0.05 });
        // Rack → riser → top run: edges 13..17 of the example.
        let out = parse_ok_response(&execute_json(
            &json!({
                "command": "analyzeMultiphase", "network": net, "path": [13, 14, 15, 16, 17],
                "fluid": fluid, "rates": rates, "inletPressurePa": 6.0e5
            })
            .to_string(),
        ));
        let segs = out["inputSegments"].as_array().unwrap();
        assert_eq!(segs.len(), 5);
        assert_eq!(out["segments"].as_array().unwrap().len(), 5);
        // The riser edge climbs: positive inclination, and the pressure falls along the path.
        assert!(segs.iter().any(|s| s["inclinationRad"].as_f64().unwrap() > 1.0));
        let drop = out["pressureDropPa"].as_f64().unwrap();
        assert!(drop > 0.0 && drop < 6.0e5, "{drop}");
        assert!(out["provenance"]["standard"].as_str().unwrap().contains("Beggs"));
        let pattern = &out["segments"][0]["inlet"]["flowPattern"];
        assert!(pattern.is_string(), "{pattern}");

        // Explicit segments give the same result for the same geometry.
        let same = parse_ok_response(&execute_json(
            &json!({
                "command": "analyzeMultiphase", "segments": segs,
                "fluid": fluid, "rates": rates, "inletPressurePa": 6.0e5
            })
            .to_string(),
        ));
        assert_eq!(same["outletPressurePa"], out["outletPressurePa"]);

        // A path that jumps between disconnected edges is refused.
        let bad = execute_json(
            &json!({
                "command": "analyzeMultiphase", "network": net, "path": [1, 17],
                "fluid": fluid, "rates": rates, "inletPressurePa": 6.0e5
            })
            .to_string(),
        );
        assert!(bad.contains("does not continue"), "{bad}");
    }

    #[test]
    fn plant_coordinates_give_the_same_stress_as_local_ones() {
        // A UTM-like plan offset (northing 6.1e6 m, easting 4.9e5 m) must not change the
        // frame results: the compiler builds the model about the plan centre.
        for example in ["loop-network", "pump-to-vessel"] {
            let net = parse_ok_response(&execute_json(
                &json!({ "command": "loadExample", "name": example }).to_string(),
            ));
            let mut far = net.clone();
            for n in far["nodes"].as_array_mut().unwrap() {
                let p = n["position"].as_array_mut().unwrap();
                p[0] = json!(p[0].as_f64().unwrap() + 490_000.0);
                p[1] = json!(p[1].as_f64().unwrap() + 6_100_000.0);
            }
            let solve = |n: &Value| {
                parse_ok_response(&execute_json(
                    &json!({ "command": "solveStress", "network": n }).to_string(),
                ))
            };
            let (a, b) = (solve(&net), solve(&far));
            let ratio = |r: &Value| r["maxRatio"].as_f64().unwrap();
            let rel = (ratio(&a) - ratio(&b)).abs() / ratio(&a);
            // The displacement check below is what proves translation invariance: centred,
            // the two solves agree to ~4e-11 (without centring, 4.9e-10). The ratio is looser
            // because pump-to-vessel governs next to its rigidized pump and nozzles (100x
            // stiffness): member forces there are K·u, so the ~4e-11 displacement noise of
            // the contact solve shows up amplified (1.5e-8 measured) in S_E/S_A.
            assert!(rel < 1e-7, "{example}: {} vs {}", ratio(&a), ratio(&b));
            let disp = |r: &Value| r["maxDisplacementM"].as_f64().unwrap();
            assert!((disp(&a) - disp(&b)).abs() <= 5e-11 * disp(&a), "{example}");
            // Nodal displacements are serialised and their positions come back in the input
            // (plant) frame, the translations unchanged to the contact solve's noise: 2.2e-10 m
            // worst component measured on pump-to-vessel's 16 mm peak (the same 1.5e-8 order as
            // the ratio above), 3e-20 m on loop-network.
            let (da, db) = (a["displacements"].as_array().unwrap(), b["displacements"].as_array().unwrap());
            assert!(!da.is_empty() && da.len() == db.len(), "{example}");
            let mut worst = 0.0_f64;
            for (pa, pb) in da.iter().zip(db) {
                assert_eq!(pa["nodeId"], pb["nodeId"]);
                assert_eq!(pa["bendPoint"], pb["bendPoint"]);
                let p = |v: &Value, k: usize| v["positionM"][k].as_f64().unwrap();
                assert!((p(pb, 0) - p(pa, 0) - 490_000.0).abs() < 1e-6, "{example}");
                assert!((p(pb, 1) - p(pa, 1) - 6_100_000.0).abs() < 1e-6, "{example}");
                for case in ["sus", "ope", "exp"] {
                    for k in 0..3 {
                        let t = |v: &Value| v[case]["translationM"][k].as_f64().unwrap();
                        worst = worst.max((t(pa) - t(pb)).abs());
                        assert!(pa[case]["rotationRad"][k].is_f64());
                    }
                }
            }
            assert!(worst <= 1e-7 * disp(&a), "{example}: {worst:e} of {:e}", disp(&a));
        }
    }

    #[test]
    fn mechanical_frame_rejects_extended_rotation_options() {
        let network = parse_ok_response(&execute_json(r#"{"command":"loadExample","name":"pump-to-vessel"}"#));
        for option in ["enableBourdon", "enableContact", "meshOnly", "enableRevolute",
                       "curvedTrial", "rotationVectorStops", "bendK90degNote3", "pinMidpointToleranceMm", "bilateralGuideNodes", "plainJunctionNode"] {
            let mut cmd = json!({"command":"reviewLargeRotation", "network":network,
                                 "conditionId":"OPE1", "increments":8, "divisions":4});
            cmd[option] = match option {
                "pinMidpointToleranceMm" => json!(0.01),
                "bilateralGuideNodes" => json!([1]),
                "plainJunctionNode" => json!(1),
                _ => json!(true),
            };
            let response = execute_json(&cmd.to_string());
            assert!(response.contains("Extended large-rotation options are unavailable"), "{option}: {response}");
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
    fn solve_coupled_accepts_condition_stress_overrides_and_global_fallback() {
        let mut net = epanet_loop_example();
        let mut ambient = net.conditions[0].clone();
        ambient.id = "AMBIENT".into();
        ambient.name = "Ambient".into();
        ambient.temperature_c = 20.0;
        net.conditions.push(ambient);

        let mut cmd = json!({
            "command": "solveCoupled",
            "network": net,
            "constraints": { "stressOptions": {
                "edgePressuresPa": { "1": 1_000_000.0 },
                "edgeTemperaturesC": { "1": 400.0, "2": 400.0 }
            } }
        });
        let old_options = parse_ok_response(&execute_json(&cmd.to_string()));
        assert_eq!(old_options["stress"]["edges"][0]["shMpa"], 95.1);
        assert_eq!(old_options["stress"]["edges"][0]["pressureThicknessOk"], true);

        let opts = &mut cmd["constraints"]["stressOptions"];
        opts["edgeTemperaturesCByCondition"] = json!({ "AMBIENT": { "1": 20.0 } });
        opts["edgePressuresPaByCondition"] = json!({ "AMBIENT": { "1": 45_000_000.0 } });
        let out = parse_ok_response(&execute_json(&cmd.to_string()));
        let edges = &out["stress"]["edges"];
        assert_eq!(edges[0]["shMpa"], 138.0);
        assert_eq!(edges[0]["pressureThicknessOk"], false);
        assert_eq!(edges[1]["shMpa"], 95.1);
        assert_eq!(out["hydraulics"], old_options["hydraulics"]);
    }

    #[test]
    fn solve_coupled_pump_to_vessel_reports_stress_nozzle_and_span_failures() {
        let net = pump_to_vessel_example();
        let cmd = json!({ "command": "solveCoupled", "network": net }).to_string();
        let data = parse_ok_response(&execute_json(&cmd));

        // The suction header runs straight between two pumps tied to anchored discharges,
        // so its thermal growth exceeds both the pump nozzle and piping stress allowables.
        assert_eq!(
            data.get("feasible").and_then(Value::as_bool),
            Some(false),
            "pump-to-vessel must be infeasible on API 610, violations: {:?}",
            data.get("violations")
        );
        let issues = data.get("issues").and_then(Value::as_array).expect("issues");
        let api610: Vec<_> = issues
            .iter()
            .filter(|i| i["severity"] == "fail" && i["source"] == "api610")
            .collect();
        assert_eq!(api610.len(), 2, "both pumps fail API 610: {issues:?}");
        assert!(api610.iter().all(|i| i["edgeId"].is_u64()));
        // The B31.1 span check also fails. RACK_MID → RACK_TURN (free
        // corner) → EXP_MID is 7.0 m and EXP_MID → riser (free) → SEP_INLET is 6.5 m of
        // horizontal pipe, against 5.2 m suggested for DN150 water.
        let others: Vec<_> = issues
            .iter()
            .filter(|i| i["severity"] == "fail" && i["source"] != "api610")
            .collect();
        assert_eq!(others.len(), 2, "{issues:?}");
        assert!(others.iter().any(|i| i["source"] == "stress"));
        assert!(others.iter().any(|i| i["source"] == "supports"));
        assert_eq!(data["longSpanEdges"], json!([13, 14, 15, 16, 17]));
        assert_eq!(
            data.pointer("/hydraulics/certificate/certified")
                .and_then(Value::as_bool),
            Some(true),
            "hydraulic certificate must pass"
        );
        assert!(
            data.pointer("/stress/maxRatio").and_then(Value::as_f64).unwrap() > 1.0,
            "the B31.3 displacement stress range exceeds its allowable"
        );
        assert_eq!(
            data.pointer("/stress/passed").and_then(Value::as_bool),
            Some(false),
            "the stress verdict must not pass with both pumps failing API 610"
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
        assert!(md.contains("## 3. Thermal Analysis"));
        assert!(md.contains("## 4. ASME B31.3 Piping Stress Analysis"));
        assert!(md.contains("### Support Reactions"));
        assert!(md.contains("### API 610 Pump Nozzle Loads"));
        assert!(md.contains("## 5. Spatial Clearance, Obstacles & Support Spans"));
        assert!(md.contains("## 6. Compliance Summary & Certification"));
        assert!(md.contains("## 7. Scope & Engineering Assumptions"));
        assert!(md.contains("| API 610 Pump Nozzle Loads | FAIL |"));
        assert!(md.contains("| **Overall Coupled Evaluation** | **FAIL**"));
        assert!(md.contains("Engineering Review Items"));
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
    fn screen_flexibility_eq16_reports_each_condition() {
        let net = pump_to_vessel_example();
        let cmd = json!({ "command": "screenFlexibilityEq16", "network": net }).to_string();
        let data = parse_ok_response(&execute_json(&cmd));
        let conditions = data["conditions"].as_array().unwrap();
        assert_eq!(conditions.len(), net.conditions.len());
        for c in conditions {
            assert!(c["cautions"].as_array().is_some_and(|a| !a.is_empty()));
            // Either the screen applies and has a verdict, or it says why it does not.
            let not_applicable = c["notApplicable"].as_array().unwrap();
            assert_eq!(not_applicable.is_empty(), c.get("pass").is_some_and(|p| !p.is_null()));
        }
        assert_eq!(data.pointer("/provenance/clause").and_then(Value::as_str), Some("§319.4.1(c), eq. (16), footnote 8"));
    }

    #[test]
    fn hydrotest_geometry_hold_survives_automatic_and_explicit_pressure() {
        let mut net = pump_to_vessel_example();
        net.nodes.iter_mut().find(|n| n.id == 2).unwrap().support = piping_ir::SupportKind::Rest { friction: 0. };
        let solve = |model: &piping_ir::PipingNetwork, pressure: Option<f64>| {
            let mut request = json!({ "command": "solveHydrotest", "network": model });
            if let Some(p) = pressure {
                request["testPressurePa"] = json!(p);
            }
            parse_ok_response(&execute_json(&request.to_string()))
        };
        let auto = solve(&net, None);
        let chosen = solve(&net, Some(2e6));
        for result in [&auto, &chosen] {
            assert_eq!(result["verified"], false);
            assert_eq!(result["passed"], false);
            assert_eq!(result["ignoredBendNodes"], json!([2]));
            assert!(result.get("unverifiedSifNodes").is_none());
            assert!(result["governingRatio"].as_f64().unwrap() < 1.);
            assert!(result["edges"].as_array().unwrap().iter()
                .all(|e| e["longitudinalVerified"] == false && e["passed"] == false));
        }
        assert_eq!(auto["recommendedPressureUsed"], true);
        assert_eq!(chosen["recommendedPressureUsed"], false);
        assert_eq!(chosen["testPressurePa"], 2e6);
        let edge = net.edges.iter_mut().find(|e| e.id == 1).unwrap();
        let piping_ir::EdgeKind::Pipe { bend_radius_m, .. } = &mut edge.kind else { panic!("expected a pipe") };
        assert!(bend_radius_m.take().is_some());
        let control = solve(&net, Some(2e6));
        assert_eq!(control["verified"], true);
        assert_eq!(control["passed"], true);
        assert!(control.get("ignoredBendNodes").is_none());
        for key in ["maxSlRatio", "maxHoopRatio", "governingRatio", "reactions", "displacements"] {
            assert_eq!(control[key], chosen[key], "{key}");
        }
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
    fn support_sheet_rechecks_a_legacy_occasional_result_on_a_lateral() {
        let mut net = crate::examples::pump_to_vessel_example();
        net.nodes.iter_mut().find(|n| n.id == 3).unwrap().position[0] += 0.35;
        let mut result = parse_ok_response(&execute_json(&json!({
            "command": "solveOccasional", "network": net,
            "loadCase": {"name":"Lateral","accelerationG":[0.01,0.,0.]}
        }).to_string()));
        let transfer = |r: &Value| {
            let out: Value = serde_json::from_str(&execute_json(&json!({
                "command": "supportLoadSheet", "network": net,
                "sheetOptions": {"occasional":[{"kind":"other","result":r}]}
            }).to_string())).unwrap();
            assert_eq!(out["status"], "error");
            assert!(out["message"].as_str().unwrap().contains("Unverified occasional result"));
            assert!(out.get("data").is_none());
        };
        assert_eq!(result["unverifiedSifNodes"], json!([3]));
        transfer(&result);
        result["verified"] = json!(true);
        transfer(&result);
        result.as_object_mut().unwrap().remove("unverifiedSifNodes");
        transfer(&result);
    }

    #[test]
    fn support_load_sheet_runs_through_json_with_a_stabileo_fragment() {
        let net = pump_to_vessel_example();
        let cmd = json!({
            "command": "supportLoadSheet",
            "network": net,
            "sheetOptions": {
                "occasional": [
                    { "kind": "wind", "loadCase": { "name": "Wind +X", "accelerationG": [0.1, 0.0, 0.0] } },
                    { "kind": "seismic", "loadCase": { "name": "Seismic +Y", "accelerationG": [0.0, 0.2, 0.0] } }
                ]
            }
        })
        .to_string();
        let data = parse_ok_response(&execute_json(&cmd));
        assert_eq!(data.get("schema").and_then(Value::as_str), Some("piping-support-loads/2"));
        assert_eq!(data.pointer("/axes/verticalAxis").and_then(Value::as_str), Some("Z"));
        let ids: Vec<&str> = data["cases"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|c| c.get("id").and_then(Value::as_str))
            .collect();
        for id in ["Do", "De", "Dt", "Af", "Ff", "W1", "E1", "OPE", "SUS"] {
            assert!(ids.contains(&id), "missing case {id} in {ids:?}");
        }
        let supports = data["supports"].as_array().unwrap();
        assert!(!supports.is_empty());
        for s in supports {
            assert_eq!(s["loads"].as_array().unwrap().len(), ids.len());
        }
        // Every support's total dead load is down: their sum is the weight, a load on the steel.
        let col = ids.iter().position(|&id| id == "Do").unwrap();
        let sum_fz: f64 = supports.iter().map(|s| s["loads"][col][2].as_f64().unwrap()).sum();
        assert!(sum_fz < 0.0, "sum of Do Fz = {sum_fz}");
        let fragment = data.get("stabileoFragment").and_then(Value::as_str).unwrap();
        assert!(fragment.starts_with("stabileo-model 1\n"));
        assert!(fragment.contains("category=\"wind\"") && fragment.contains("category=\"seismic\""));
        assert!(data.pointer("/provenance/standard").is_some());
    }

    #[test]
    fn saved_support_loads_require_explicit_transfer_evidence() {
        let request = json!({"command":"supportLoadSheet", "network":pump_to_vessel_example()});
        let sheet = parse_ok_response(&execute_json(&request.to_string()));
        assert_eq!(sheet["initialStiffnessOnly"], false);
        let check = |candidate: &Value, expected: &str| {
            for cmd in [
                json!({"command":"exportStabileoLoads", "sheet":candidate}),
                json!({"command":"supportLoadEnvelope", "sheets":[sheet, candidate]}),
            ] {
                let reply: Value = serde_json::from_str(&execute_json(&cmd.to_string())).unwrap();
                assert_eq!(reply["status"], expected, "{}", reply["message"]);
                if expected == "error" {
                    assert!(reply.get("data").is_none());
                }
            }
        };
        let mut second = sheet.clone();
        second["conditionId"] = json!("SECOND");
        check(&second, "ok");
        let duplicate = json!({"command":"supportLoadEnvelope", "sheets":[sheet, sheet]});
        let reply: Value = serde_json::from_str(&execute_json(&duplicate.to_string())).unwrap();
        assert_eq!(reply["status"], "error");
        assert!(reply["message"].as_str().unwrap().contains("Duplicate"));
        let mut edited = second.clone();
        edited["cases"][0]["reference"] = json!(true);
        check(&edited, "error");
        edited = second.clone();
        edited["supports"][0]["loads"] = json!([]);
        check(&edited, "error");
        let mut legacy = second;
        legacy["schema"] = json!("piping-support-loads/1");
        check(&legacy, "error");
        legacy.as_object_mut().unwrap().remove("initialStiffnessOnly");
        check(&legacy, "error");
        legacy["schema"] = sheet["schema"].clone();
        check(&legacy, "error");
    }

    #[test]
    fn stabileo_export_places_and_attaches_the_sheet_supports() {
        let net = pump_to_vessel_example();
        let base = json!({ "command": "supportLoadSheet", "network": net }).to_string();
        let sheet = parse_ok_response(&execute_json(&base));
        // No export options: the first form of the response, with no `stabileoExport`.
        assert!(sheet.get("stabileoExport").is_none());
        let supports = sheet["supports"].as_array().unwrap();
        let p0: Vec<f64> = supports[0]["positionM"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_f64().unwrap())
            .collect();
        // A structural model with one node exactly where the first support lands after the
        // placement (translation 10, 20, 0), and nothing else.
        let model = format!(
            "stabileo-model 1\nnode 5 {} {} {}\ncase 4 D \"Dead\"\n",
            p0[0] + 10.0,
            p0[1] + 20.0,
            p0[2]
        );
        let options = json!({
            "placement": { "translationM": [10.0, 20.0, 0.0] },
            "structuralModel": model,
        });
        let cmd = json!({ "command": "exportStabileoLoads", "sheet": sheet, "options": options }).to_string();
        let export = parse_ok_response(&execute_json(&cmd));
        let targets = export["supports"].as_array().unwrap();
        assert_eq!(targets.len(), supports.len());
        assert_eq!(targets[0]["target"]["kind"], "node");
        assert_eq!(targets[0]["target"]["modelNodeId"], 5);
        if targets.len() > 1 {
            assert_eq!(targets[1]["target"]["kind"], "unmatched");
            assert!(!export["warnings"].as_array().unwrap().is_empty());
        }
        let merged = export["mergedModel"].as_str().unwrap();
        assert!(merged.contains("\ncase 5 D \"Do: "), "{merged}");
        assert!(merged.contains(" nodeId=5 "), "{merged}");
        assert!(export["fragment"].as_str().unwrap().starts_with("stabileo-model 1\n"));

        // The same through supportLoadSheet itself.
        let cmd = json!({ "command": "supportLoadSheet", "network": net, "stabileoExport": options }).to_string();
        let data = parse_ok_response(&execute_json(&cmd));
        assert_eq!(data["stabileoExport"]["supports"][0]["target"]["modelNodeId"], 5);
        assert_eq!(data["stabileoFragment"], data["stabileoExport"]["fragment"]);

        // A model in another frame is refused with the reason.
        let bad = json!({
            "command": "exportStabileoLoads",
            "sheet": sheet,
            "options": { "structuralModel": "stabileo-model 1\nframe up=\"+Y\" right=\"+X\" hand=\"right\"\n" }
        })
        .to_string();
        let reply: Value = serde_json::from_str(&execute_json(&bad)).unwrap();
        assert!(reply.to_string().contains("another frame"), "{reply}");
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

    fn vessel_nozzles_cmd(apply_flexibility: bool) -> Value {
        json!({
            "command": "checkVesselNozzles",
            "network": pump_to_vessel_example(),
            "applyFlexibility": apply_flexibility,
            "nozzles": [
                {
                    "nodeId": 17, "name": "SEP N1",
                    "vesselOdM": 1.5, "vesselWallM": 0.012, "vesselAxis": [0.0, 0.0, 1.0],
                    "nozzleOdM": 0.1683, "nozzleWallM": 0.00711, "nozzleLengthM": 0.2,
                    "allowableMpa": 138.0
                },
                {
                    "nodeId": 1, "name": "DEA N2",
                    "vesselOdM": 2.0, "vesselWallM": 0.014, "vesselAxis": [1.0, 0.0, 0.0],
                    "nozzleOdM": 0.1683, "allowableMpa": 138.0, "designPressurePa": 1.8e6
                },
                {
                    "nodeId": 16, "name": "not a nozzle",
                    "vesselOdM": 1.5, "vesselWallM": 0.012, "vesselAxis": [0.0, 0.0, 1.0],
                    "nozzleOdM": 0.1683, "allowableMpa": 138.0
                }
            ]
        })
    }

    #[test]
    fn check_vessel_nozzles_round_trips_through_json_with_stress_solve_loads() {
        use piping_stress::nozzles::VesselNozzleReport;

        let data = parse_ok_response(&execute_json(&vessel_nozzles_cmd(false).to_string()));
        assert_eq!(
            data.pointer("/provenance/standard").and_then(Value::as_str),
            Some("ASME BPVC Section VIII, Division 2")
        );
        let markdown = data["markdown"].as_str().expect("markdown section");
        assert!(markdown.contains("Vessel Nozzle Shell Check") && markdown.contains("not WRC 107/537"));

        // The JSON is the serialized engine type: it reads back and writes out unchanged.
        let report: VesselNozzleReport = serde_json::from_value(data.clone()).expect("report deserializes");
        let mut again = serde_json::to_value(&report).unwrap();
        let mut expected = data.clone();
        for v in [&mut again, &mut expected] {
            let map = v.as_object_mut().unwrap();
            map.remove("markdown");
            map.remove("provenance");
        }
        assert_eq!(again, expected);

        assert!(report.stress_converged);
        assert_eq!(report.nozzles.len(), 3);
        let sep = &report.nozzles[0];
        let dea = &report.nozzles[1];
        let bad = &report.nozzles[2];

        // Node 16 has two pipe members: no nozzle axis, so it is reported unchecked.
        assert!(bad.error.as_deref().unwrap().contains("nozzleAxis"), "{bad:?}");
        assert_eq!(bad.passed, None);
        // An unchecked nozzle leaves the verdict open unless another one fails.
        let any_fail = report.nozzles.iter().any(|n| n.passed == Some(false));
        assert_eq!(report.passed, if any_fail { Some(false) } else { None });

        // Axes come from the single pipe at each node, pointing away from the vessel.
        assert_eq!(sep.frame.unwrap().n, [-1.0, 0.0, 0.0]);
        assert_eq!(dea.frame.unwrap().n, [0.0, 0.0, -1.0]);

        // Loads are the negated support reactions of a plain stress solve.
        let stress = parse_ok_response(&execute_json(
            &json!({ "command": "solveStress", "network": pump_to_vessel_example() }).to_string(),
        ));
        let reaction = stress["reactions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["nodeId"] == 17)
            .unwrap()
            .clone();
        let labels: Vec<&str> = sep.cases.iter().map(|c| c.label.as_str()).collect();
        assert_eq!(labels, ["SUS", "OPE", "EXP"]);
        let f = |key: &str, i: usize| reaction[key][i].as_f64().unwrap();
        let (sus, ope, exp) = (&sep.cases[0], &sep.cases[1], &sep.cases[2]);
        assert!((sus.load.fx + f("susForceKn", 0)).abs() < 1e-9);
        assert!((ope.load.mz + f("opeMomentKnm", 2)).abs() < 1e-9);
        assert!((exp.load.fy - (ope.load.fy - sus.load.fy)).abs() < 1e-9);

        // Pressures: the condition's 1.5 MPa for SUS and OPE unless overridden, none for EXP.
        assert!((sus.pressure_mpa - 1.5).abs() < 1e-12);
        assert!((ope.pressure_mpa - 1.5).abs() < 1e-12);
        assert_eq!(exp.pressure_mpa, 0.0);
        assert!((dea.cases[0].pressure_mpa - 1.8).abs() < 1e-12);
        assert!((dea.cases[1].pressure_mpa - 1.5).abs() < 1e-12);

        // Categories and limits per VIII-2 Part 5 (1.5 S and 3 S).
        assert!((sus.limit_mpa - 207.0).abs() < 1e-9 && (ope.limit_mpa - 414.0).abs() < 1e-9);
        assert_eq!(sus.stress_mpa, sus.membrane_mpa);
        assert_eq!(ope.stress_mpa, ope.membrane_bending_mpa);
        for c in &sep.cases {
            assert!((c.ratio - c.stress_mpa / c.limit_mpa).abs() < 1e-12);
            assert_eq!(c.passed, c.ratio <= 1.0);
        }
        // The rigid neck carries the flange shear into a shell moment.
        // M_shell = M_node + d (n × F) with d = L + t/2; (-X) × (Fz Z) = Fz Y, and c = -Y.
        let d = 0.2 + 0.012 / 2.0;
        let expected = -(ope.load.my + d * ope.load.fz);
        assert!((ope.local_load.longitudinal_moment - expected).abs() < 1e-9, "{:?}", ope.local_load);
        assert!(sep.stiffness.unwrap().radial > 0.0);
        assert!(!sep.flexibility_applied);
    }

    #[test]
    fn check_vessel_nozzles_feeds_shell_stiffness_back_as_flexible_support() {
        let rigid = parse_ok_response(&execute_json(&vessel_nozzles_cmd(false).to_string()));
        let flexible = parse_ok_response(&execute_json(&vessel_nozzles_cmd(true).to_string()));
        let ope_moment = |data: &Value| {
            let case = &data["nozzles"][0]["cases"][1];
            let l = &case["load"];
            (l["mx"].as_f64().unwrap().powi(2) + l["my"].as_f64().unwrap().powi(2) + l["mz"].as_f64().unwrap().powi(2)).sqrt()
        };
        assert_eq!(flexible["nozzles"][0]["flexibilityApplied"], true);
        assert_eq!(flexible["nozzles"][1]["flexibilityApplied"], true);
        assert_eq!(flexible["nozzles"][2]["flexibilityApplied"], false);
        // A softer end restraint takes less of the thermal moment.
        let (m_rigid, m_flex) = (ope_moment(&rigid), ope_moment(&flexible));
        assert!(m_flex < m_rigid, "rigid {m_rigid} flexible {m_flex}");
        // The stiffness is the same either way: it depends on the shell only.
        assert_eq!(rigid["nozzles"][0]["stiffness"], flexible["nozzles"][0]["stiffness"]);

        // A node that is not in the network is a command error.
        let mut bad = vessel_nozzles_cmd(false);
        bad["nozzles"][0]["nodeId"] = json!(999);
        let raw: Value = serde_json::from_str(&execute_json(&bad.to_string())).unwrap();
        assert_eq!(raw["status"], "error");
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
    fn mcp_flange_design_with_a_modeled_node_and_edge() {
        let network = load_example("pump-to-vessel").unwrap();
        let edge = &network.edges[0];
        let allowables = json!({"flangeMpa": 140, "neckMpa": 140, "boltMpa": 172, "modulusMpa": 200000});
        let args = json!({
            "input": {
                "designPressureMpa": 1.5,
                "geometry": {"flangeType": "looseHub", "outsideDiameterMm": 775, "boreMm": 513.1,
                    "boltCircleMm": 685.8, "thicknessMm": 62, "hubSmallMm": 37, "hubLargeMm": 37, "hubLengthMm": 32},
                "bolts": {"count": 24, "diameterMm": 31.75, "holeDiameterMm": 34.925, "rootAreaPerBoltMm2": 599},
                "gasket": {"contactIdMm": 530, "contactOdMm": 581,
                    "factors": {"kind": "custom", "m": 2, "yMpa": 17.24}, "facing": {"kind": "flat"}},
                "operating": allowables, "seating": allowables
            },
            "network": network,
            "location": {"nodeId": edge.from, "edgeId": edge.id}
        });
        let request = json!({
            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": {"name": "checkFlangeDesign", "arguments": args}
        });
        let reply = mcp::handle_jsonrpc_line(&request.to_string()).unwrap();
        let reply: Value = serde_json::from_str(&reply).unwrap();
        let result = parse_ok_response(reply["result"]["content"][0]["text"].as_str().unwrap());
        assert_eq!(result["location"], args["location"]);
        assert_eq!(result["operatingCases"][0]["loadState"], "design");
        let cases = result["operatingCases"].as_array().unwrap();
        for state in ["sustained", "sustainedInstalled", "operating"] {
            let case = cases.iter().find(|case| case["loadState"] == state).unwrap();
            assert!(case["checks"]["stMpa"]["value"].is_number());
        }

        let missing_location = json!({"command": "checkFlangeDesign", "input": args["input"], "network": args["network"]});
        let error: Value = serde_json::from_str(&execute_json(&missing_location.to_string())).unwrap();
        assert_eq!(error["status"], "error");
        assert_eq!(error["message"], "Supply network and flange location together");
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
        let manifest = describe_tools();
        assert_eq!(tools.len(), manifest["tools"].as_array().unwrap().len());
        assert_eq!(tools.iter().filter(|tool| tool["name"] == "exportCii").count(), 1);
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
    fn pcf_reports_each_omitted_stop_rate_without_changing_the_file() {
        let mut req = json!({ "command": "exportPcf", "network": pump_to_vessel_example() });
        let id = req["network"]["nodes"][0]["id"].as_u64().unwrap();
        req["network"]["nodes"][0]["support"] = json!({
            "kind": "lineStop", "clearance_m": 0.0004, "friction": 0.0
        });
        let plain = parse_ok_response(&execute_json(&req.to_string()));
        assert!(plain.get("warnings").is_none());
        req["network"]["stressData"]["lineStopStiffnessKnM"] = json!({(id.to_string()): 250000});
        let rated = parse_ok_response(&execute_json(&req.to_string()));
        assert_eq!(rated["pcf"], plain["pcf"]);
        let warnings = rated["warnings"].as_array().unwrap();
        assert_eq!(warnings.len(), 1);
        assert!(warnings[0].as_str().unwrap().contains(&format!("N{id} (250000 kN/m)")));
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

    #[test]
    fn audit_signoff_respects_material_limits_even_at_low_utilization() {
        // A free cantilever lets the line expand without a large thermal stress.
        let mut net = pump_to_vessel_example();
        net.obstacles.clear();
        net.stress_data = Default::default();
        net.nodes.truncate(2);
        net.edges.truncate(1);
        if let piping_ir::EdgeKind::Pipe { bend_radius_m, .. } = &mut net.edges[0].kind {
            *bend_radius_m = None;
        }
        net.nodes[0].position = [0.0, 0.0, 0.0];
        net.nodes[1].position = [2.0, 0.0, 0.0];
        net.conditions[0].pressure_pa = 1_000_000.0;
        for (install, operating, allowed) in [(21.0, 60.0, true), (21.0, -100.0, false), (-100.0, 60.0, false)] {
            net.install_temperature_c = install;
            net.conditions[0].temperature_c = operating;
            let cmd = json!({ "command": "auditStress", "network": net }).to_string();
            let data = parse_ok_response(&execute_json(&cmd));
            let stress = &data["stress"];
            let audit = &data["audit"];
            assert!(stress["maxRatio"].as_f64().unwrap() < 0.1);
            assert_eq!(stress["edges"][0]["temperatureWithinLimits"], allowed);
            assert_eq!(stress["passed"], allowed);
            assert_eq!(audit["signable"], allowed, "{audit}");
            assert_eq!(audit["verdict"], if allowed { "pass" } else { "fail" });
            if !allowed {
                assert!(audit["issues"].as_array().unwrap().iter().any(|issue| {
                    issue["kind"] == "temperatureOutOfRange" && issue["items"] == json!(["1"])
                }));
            }
        }

        // One invalid condition must block the whole envelope, regardless of its input order.
        net.install_temperature_c = 21.0;
        let mut cold = net.conditions[0].clone();
        cold.id = "COLD".into();
        cold.temperature_c = -100.0;
        net.conditions.push(cold);
        for _ in 0..2 {
            let cmd = json!({ "command": "auditStress", "network": net }).to_string();
            let data = parse_ok_response(&execute_json(&cmd));
            assert_eq!(data["audit"]["verdict"], "fail");
            assert_eq!(data["audit"]["signable"], false);
            net.conditions.reverse();
        }
    }

    #[test]
    fn audit_distinguishes_a_declared_vertical_shaft_from_missing_geometry() {
        let mut net = pump_to_vessel_example();
        for id in [4, 6] {
            net.stress_data.pumps.insert(id, piping_ir::PumpGeometry {
                shaft_axis: Some([0., 0., 1.]),
                center_m: None,
            });
        }
        let data = parse_ok_response(&execute_json(&json!({
            "command": "auditStress", "network": net
        }).to_string()));
        assert_eq!(data["audit"]["signable"], false);
        let issues = data["audit"]["issues"].as_array().unwrap();
        let issue = issues.iter().find(|i| i["kind"] == "api610Unevaluated").unwrap();
        assert_eq!(issue["items"].as_array().unwrap().len(), 2);
        let stress = piping_stress::solve_stress(&net, &Default::default()).unwrap();
        assert!(stress.pump_checks.iter().all(|p| p.passed.is_none() && !p.shaft_inferred));
        assert!(stress.warnings.iter().any(|w| w.contains("shaft axis is vertical")));
        assert!(!stress.warnings.iter().any(|w| w.contains("shaft axis and centre are not given")));
    }

    #[test]
    fn audit_fails_sign_off_when_a_pump_fails_api610() {
        let net = pump_to_vessel_example();
        let cmd = json!({ "command": "auditStress", "network": net }).to_string();
        let data = parse_ok_response(&execute_json(&cmd));
        assert_eq!(data.pointer("/audit/verdict").and_then(Value::as_str), Some("fail"));
        assert_eq!(data.pointer("/audit/signable").and_then(Value::as_bool), Some(false));
        let issues = data.pointer("/audit/issues").and_then(Value::as_array).expect("issues");
        let api610 = issues
            .iter()
            .find(|i| i["kind"] == "api610Failed")
            .expect("an api610Failed issue");
        assert_eq!(api610["items"].as_array().map(Vec::len), Some(2));
    }

    #[test]
    fn ignored_bend_is_not_a_ratio_failure_or_a_diameter_improvement() {
        let raw: Value = serde_json::from_str(include_str!("../../../docs/examples/rotation-bend.json")).unwrap();
        let mut net: piping_ir::PipingNetwork = serde_json::from_value(raw["network"].clone()).unwrap();
        let constraints = piping_optimize::CoupledConstraints::default();
        let result = piping_optimize::size_expansion_loop(&net, 1, [0., 1., 0.], &constraints).unwrap();
        assert!(result.evaluation.stress.max_ratio < constraints.max_stress_ratio);
        assert!(!result.improved && result.network == net && result.trials == 1);
        assert!(result.summary.contains("ignored bend radii at N3"));
        let resized = piping_optimize::optimize_diameters(&net, &constraints).unwrap();
        assert!(!resized.improved && resized.network == net);

        let piping_ir::EdgeKind::Pipe { bend_radius_m, .. } = &mut net.edges[1].kind else { panic!() };
        *bend_radius_m = None;
        let clean = piping_optimize::size_expansion_loop(&net, 1, [0., 1., 0.], &constraints).unwrap();
        assert!(clean.summary.contains("no expansion loop needed"));

        // The last loop leg would have to share a short tangent with the
        // valid N2 bend. A lower ratio with N7 suppressed is not a fallback.
        net.nodes[1].position[0] = 0.8;
        net.nodes[2].position[0] = 0.8;
        let strict = piping_optimize::CoupledConstraints { max_stress_ratio: 0.01, ..constraints };
        let short = piping_optimize::size_expansion_loop(&net, 1, [0., 0., 1.], &strict).unwrap();
        assert!(short.trials > 1 && !short.improved && short.network == net);
        assert!(short.evaluation.stress.ignored_bend_nodes.is_empty());
    }

    #[test]
    fn nozzle_relief_does_not_trade_span_and_pump_failures_for_an_ignored_bend() {
        let mut net = pump_to_vessel_example();
        net.conditions[0].temperature_c = net.install_temperature_c;
        for n in net.nodes.iter_mut().filter(|n| n.id >= 13) {
            n.position[0] -= if n.id == 17 { 4. } else { 2. };
        }
        net.nodes.iter_mut().find(|n| n.id == 8).unwrap().position[0] = 8.;
        let relieve = |net: &piping_ir::PipingNetwork| parse_ok_response(&execute_json(&json!({
            "command": "relievePumpNozzles", "network": net, "maxRests": 1,
            "constraints": {"stressOptions": {"useNonlinearContact": false}}
        }).to_string()));
        let held = relieve(&net);
        assert_eq!(held["addedRests"], json!([]));
        assert_eq!(held["evaluation"]["longSpanEdges"], json!([7, 8]));
        assert!(held["evaluation"]["stress"]["pumpChecks"].as_array().unwrap().iter()
            .any(|p| p["passed"] == false));
        // Explicitly changing the same corner to a straight joint permits a rest.
        let e = net.edges.iter_mut().find(|e| e.id == 7).unwrap();
        let piping_ir::EdgeKind::Pipe { bend_radius_m, .. } = &mut e.kind else { panic!() };
        assert!(bend_radius_m.take().is_some());
        let fixed = relieve(&net);
        assert_eq!(fixed["addedRests"], json!([8]));
        assert_eq!(fixed["evaluation"]["feasible"], true);

        // An unrelated existing rest at N14 suppresses the requested E14
        // bend. N8 is still free, but that trial must not hide the overload.
        let e = net.edges.iter_mut().find(|e| e.id == 14).unwrap();
        let piping_ir::EdgeKind::Pipe { bend_radius_m, .. } = &mut e.kind else { panic!() };
        *bend_radius_m = Some(0.22);
        let blocked = relieve(&net);
        assert_eq!(blocked["addedRests"], json!([]));
        assert_eq!(blocked["network"], json!(net));
        let stress = &blocked["evaluation"]["stress"];
        assert_eq!(stress["ignoredBendNodes"], json!([14]));
        assert!(stress["pumpChecks"].as_array().unwrap().iter().any(|p|
            p["edgeId"] == 4 && p["passed"] == false && p["ratio"].as_f64().unwrap() > 1.
        ));
    }

    #[test]
    fn relieve_pump_nozzles_adds_no_support_that_cannot_help() {
        // pump-to-vessel's nozzle loads are axial thermal thrust between anchored pumps:
        // rests cannot relieve them, so the command must leave the network alone.
        let net = pump_to_vessel_example();
        let cmd = json!({ "command": "relievePumpNozzles", "network": net }).to_string();
        let data = parse_ok_response(&execute_json(&cmd));
        assert_eq!(data["addedRests"].as_array().map(Vec::len), Some(0));
        assert_eq!(data.pointer("/evaluation/feasible").and_then(Value::as_bool), Some(false));
    }
}
