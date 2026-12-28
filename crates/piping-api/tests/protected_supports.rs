//! Regression for a protected free corner that received a rest on the second start.
use piping_api::execute_json;
use serde_json::{json, Value};

fn call(req: Value) -> Value {
    serde_json::from_str(&execute_json(&req.to_string())).unwrap()
}

fn line(elbow: bool) -> Value {
    let base = call(json!({"command": "loadExample", "name": "pump-to-vessel"}));
    let mut net = base["data"].clone();
    net.as_object_mut().unwrap().retain(|k, _| {
        matches!(
            k.as_str(),
            "version" | "fluid" | "materials" | "installTemperatureC" | "conditions"
        )
    });
    net["name"] = json!("protected-supports");
    net["conditions"][0]["temperatureC"] = json!(if elbow { 100.050138147886 } else { 21.0 });
    net["conditions"][0]["pressurePa"] = json!(if elbow { 966773.9630293052 } else { 0.0 });
    let mut nodes = vec![];
    let mut edges = vec![];
    for id in 1..=9_i32 {
        let pos = if elbow {
            [
                f64::from((id - 1).min(4)) * 2.1651887455708194,
                f64::from((id - 5).max(0)) * 2.2086350581797607,
                0.,
            ]
        } else {
            [f64::from(id - 1) * 2.18, 0., 0.]
        };
        let hydraulic = match id {
            1 => json!({"kind":"reservoir","total_head_m":125}),
            9 => json!({"kind":"junction","demand_m3_s":0.00279963646413863}),
            _ => json!({"kind":"junction","demand_m3_s":0}),
        };
        let support = match id {
            1 | 9 => json!({"kind":"anchor"}),
            3 if elbow => json!({"kind":"guide","friction":0.3,"clearance_m":0.003}),
            _ => json!({"kind":"free"}),
        };
        let load = match id {
            3 if elbow => json!([0, 10.405364144239183, -0.05421243633962791, 0, 0, 0]),
            4 if elbow => json!([0, 9.502537027362262, -1.3016613437947948, 0, 0, 0]),
            _ => Value::Null,
        };
        nodes.push(json!({"id":id,"position":pos,"hydraulic":hydraulic,"support":support,"externalLoadKn":load}));
        if id > 1 {
            let mut pipe = json!({"kind":"pipe","dn":150,"schedule":"40","roughness_m":4.5e-5});
            if elbow && id == 5 {
                pipe["bend_radius_m"] = json!(0.25245);
            }
            edges.push(json!({"id":id-1,"from":id-1,"to":id,"kind":pipe,"material":"a106"}));
        }
    }
    net["nodes"] = Value::Array(nodes);
    net["edges"] = Value::Array(edges);
    // Compare against the same explicit defaults as the API response.
    let network: piping_ir::PipingNetwork = serde_json::from_value(net).unwrap();
    serde_json::to_value(network).unwrap()
}

#[test]
fn keep_the_elbow_in_both_starts_even_without_an_explicit_lock() {
    let net = line(true);
    for protected in [vec![5], vec![]] {
        let result = call(
            json!({"command":"optimizeSupports", "network":net, "options":{"protectedNodes":protected}}),
        );
        assert_eq!(result["status"], "ok", "{}", result["message"]);
        let out = &result["data"];
        assert_eq!(out["network"]["nodes"][4]["support"]["kind"], "free");
        assert!(!out["method"].as_str().unwrap().contains("placeSupports"));
        assert_eq!(out["network"]["edges"], net["edges"]);
        assert!(out["changes"]
            .as_array()
            .unwrap()
            .iter()
            .all(|c| c["nodeId"] != 5));
        assert!(!out["evaluation"]["stress"]["warnings"]
            .to_string()
            .contains("bend radius"));
        assert_eq!(
            out["evaluation"]["feasible"], true,
            "{}",
            out["evaluation"]["violations"]
        );
    }
}

#[test]
fn no_eligible_node_leaves_the_span_violation_visible() {
    let net = line(false);
    let result = call(
        json!({"command":"optimizeSupports", "network":net, "options":{"protectedNodes": [1,2,3,4,5,6,7,8,9],"allowAnchorChanges":true}}),
    );
    assert_eq!(result["status"], "ok", "{}", result["message"]);
    let out = &result["data"];
    assert_eq!(out["changes"], json!([]));
    assert_eq!(out["evaluations"], 1);
    let method = out["method"].as_str().unwrap();
    assert!(method.contains("same protectedNodes") && !method.contains("try placeSupports"));
    assert_eq!(out["evaluation"]["feasible"], false);
    assert!(!out["evaluation"]["longSpanEdges"]
        .as_array()
        .unwrap()
        .is_empty());
}

#[test]
fn explicit_exact_candidates_cannot_override_protection() {
    let net = line(false);
    let result = call(
        json!({"command":"optimizeSupportsExact", "network":net, "options":{"protectedNodes":[5],"candidates":[3,5,7]}}),
    );
    assert_eq!(result["status"], "error");
    let message = result["message"].as_str().unwrap();
    assert!(
        message.contains("N5") && message.contains("protectedNodes") && !message.contains("bend"),
        "{message}"
    );
    let automatic = call(
        json!({"command":"optimizeSupportsExact", "network":net, "options":{"protectedNodes":[5]}}),
    );
    assert_eq!(automatic["status"], "ok", "{}", automatic["message"]);
    assert_eq!(
        automatic["data"]["network"]["nodes"][4]["support"]["kind"],
        "free"
    );
    assert!(!automatic["data"]["candidates"]
        .as_array()
        .unwrap()
        .contains(&json!(5)));
}

#[test]
fn explicit_exact_candidates_cannot_suppress_a_declared_bend() {
    let result = call(
        json!({"command":"optimizeSupportsExact","network":line(true),"options":{"candidates":[5]}}),
    );
    assert_eq!(result["status"], "error");
    let message = result["message"].as_str().unwrap();
    assert!(
        message.contains("N5") && message.contains("bend") && !message.contains("protectedNodes"),
        "{message}"
    );
}

#[test]
fn remaining_spans_without_explicit_locks_suggest_straight_pipe_placement() {
    let result = call(
        json!({"command":"optimizeSupports", "network":line(true), "options":{"maxEvaluations":1}}),
    );
    assert_eq!(result["status"], "ok", "{}", result["message"]);
    let out = &result["data"];
    assert!(!out["evaluation"]["longSpanEdges"]
        .as_array()
        .unwrap()
        .is_empty());
    assert!(out["method"]
        .as_str()
        .unwrap()
        .contains("try placeSupports"));
}

#[test]
fn relayout_continues_after_a_locked_gap_without_hiding_it() {
    let mut net = line(false);
    net["nodes"][1]["support"] = json!({"kind":"rest","friction":0.41});
    // No repair moves. Only the span restart can add supports. Even with
    // rests at N3 and N6, the locked gap is 6.54 m against a 5.2 m limit.
    let result = call(json!({"command":"optimizeSupports", "network":net,
        "options":{"maxAdded":0,"protectedNodes":[2,4,5]}}));
    assert_eq!(result["status"], "ok", "{}", result["message"]);
    let out = &result["data"];
    assert_eq!(out["evaluation"]["feasible"], false);
    assert_eq!(out["evaluation"]["longSpanEdges"], json!([3, 4, 5]));
    for i in [1, 3, 4] {
        assert_eq!(
            out["network"]["nodes"][i]["support"],
            net["nodes"][i]["support"]
        );
    }
    let changes = out["changes"].as_array().unwrap();
    assert!(changes.iter().all(
        |c| c["phase"] == "relayout" && ![json!(2), json!(4), json!(5)].contains(&c["nodeId"])
    ));
    assert!(changes.iter().any(|c| c["nodeId"] == 6));
    assert!(changes.iter().any(|c| c["nodeId"] == 7 || c["nodeId"] == 8));
}

#[test]
fn automatic_exact_candidates_skip_the_declared_elbow() {
    let result = call(json!({"command":"optimizeSupportsExact","network":line(true)}));
    assert_eq!(result["status"], "ok", "{}", result["message"]);
    let out = &result["data"];
    assert!(!out["candidates"].as_array().unwrap().contains(&json!(5)));
    assert_eq!(out["network"]["nodes"][4]["support"]["kind"], "free");
}

#[test]
fn exact_layout_preserves_existing_protected_rest_in_both_candidate_modes() {
    let mut net = line(false);
    net["nodes"][4]["support"] = json!({"kind":"rest","friction":0.41});
    for candidates in [vec![], vec![3, 7]] {
        let result = call(json!({"command":"optimizeSupportsExact", "network":net,
            "options":{"protectedNodes":[5], "candidates":candidates}}));
        assert_eq!(result["status"], "ok", "{}", result["message"]);
        let out = &result["data"];
        assert!(!out["candidates"].as_array().unwrap().contains(&json!(5)));
        assert_eq!(
            out["network"]["nodes"][4]["support"],
            net["nodes"][4]["support"]
        );
    }
}

#[test]
fn a_guide_with_an_axial_stop_is_not_a_removable_rest() {
    let mut net = line(false);
    net["nodes"][4]["support"] = json!({"kind":"guide","clearance_m":0.003,"friction":0.0});
    net["stressData"]["guideStops"] = json!({"5":0.0});
    let result = call(json!({"command":"optimizeSupports","network":net}));
    assert_eq!(result["status"], "ok", "{}", result["message"]);
    let updated = &result["data"]["network"];
    assert_eq!(updated["nodes"][4]["support"], net["nodes"][4]["support"]);
    assert_eq!(updated["stressData"]["guideStops"], net["stressData"]["guideStops"]);
    let exact = call(json!({"command":"optimizeSupportsExact","network":net,"options":{"candidates":[5]}}));
    let message = exact["message"].as_str().unwrap();
    assert!(message.contains("N5") && message.contains("directional restraint"), "{message}");
}

#[test]
fn releasing_a_candidate_is_local_and_invalid_targets_block_analysis_and_exchange() {
    use piping_stress::{design_spring_hangers, influence::sustained_influence, solve_stress, StressOptions};
    let mut net: piping_ir::PipingNetwork = serde_json::from_value(line(false)).unwrap();
    net.nodes[4].support = piping_ir::SupportKind::Guide { clearance_m: 0.003, friction: 0.0 };
    net.stress_data.guide_stops.insert(5, 0.0);
    let opts = StressOptions::default();
    let original = net.clone();
    sustained_influence(&net, &net.conditions[0], &opts, &[5]).unwrap();
    let err = design_spring_hangers(&net, &[5], &opts, 0.25).unwrap_err();
    assert!(err.contains("N5") && err.contains("directional restraint"), "{err}");
    assert_eq!(net, original);

    // The next internal contact node can have this number. It is never a user point.
    net.stress_data.guide_stops.insert(10, 0.0);
    for err in [
        solve_stress(&net, &opts).unwrap_err(),
        piping_interop::export_cii(&net, &Default::default()).unwrap_err(),
        piping_interop::export_pcf(&net).unwrap_err(),
    ] {
        assert!(err.contains("guideStops") && err.contains("N10"), "{err}");
    }
}
