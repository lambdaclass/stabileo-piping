//! Exercise the same JSON boundaries as the browser, including tagged commands.
use piping_wasm::{evaluate_network_json, execute_command_json, import_text_and_solve_json};
use serde_json::{json, Value};

fn network() -> Value {
    let mut input: Value =
        serde_json::from_str(include_str!("../../../docs/examples/rotation-bend.json")).unwrap();
    // Only E1 owns a bend. Drop the unrelated radius on the free tip.
    input["network"]["edges"][1]["kind"]["bend_radius_m"] = Value::Null;
    input["network"]["stressData"]["cases"]["OPE1"]["loads"]["3"][5] = json!(12);
    input["network"].take()
}

fn decode(response: String, status: &str) -> Value {
    let result: Value = serde_json::from_str(&response).unwrap();
    assert_eq!(result["status"], status, "{}", result["message"]);
    result
}

#[test]
fn commands_accept_an_edge_id_and_solve_with_the_declared_count() {
    let net = network();
    // The coupled and report commands take stress options under constraints.
    for (command, extra) in [
        ("solveStress", json!({})),
        ("auditStress", json!({})),
        ("solveHydrotest", json!({"testPressurePa":1e6})),
        (
            "solveOccasional",
            json!({"loadCase":{"name":"X","accelerationG":[0.3,0,0],"kFactor":1.33}}),
        ),
        ("supportLoadSheet", json!({})),
        ("screenFlexibilityEq16", json!({})),
        ("solveCoupled", json!({})),
        ("generateReport", json!({})),
    ] {
        let mut request = extra;
        request["network"] = net.clone();
        request["command"] = json!(command);
        if command == "screenFlexibilityEq16" {
            // Without two anchors, the screen returns "not applicable" before compiling.
            request["network"]["nodes"][2]["support"] = json!({"kind":"anchor"});
        }
        let run = |n: u8, expected: &str| {
            let mut request = request.clone();
            let opts = json!({"flangedBendEnds":{"1":n}});
            match command {
                "solveCoupled" | "generateReport" => {
                    request["constraints"] = json!({"stressOptions":opts})
                }
                _ => request["options"] = opts,
            }
            decode(execute_command_json(&request.to_string()), expected)
        };
        let r = run(1, "ok");
        let error = run(3, "error");
        assert!(
            error["message"]
                .as_str()
                .unwrap()
                .contains("flangedBendEnds"),
            "{command} {}",
            error["message"]
        );
        let stress = match command {
            "solveStress" => &r["data"],
            "auditStress" | "solveCoupled" => &r["data"]["stress"],
            "generateReport" => &r["data"]["evaluation"]["stress"],
            _ => continue,
        };
        assert_eq!(
            stress["edges"][0]["sifSource"],
            json!({"kind":"bend","flangedEnds":1}),
            "{command}"
        );
    }
}

#[test]
fn duplicate_keys_do_not_select_a_different_count() {
    let net = network().to_string();
    for keys in [r#""1":1,"1":2"#, r#""01":1,"1":2"#] {
        let opts = format!(r#"{{"flangedBendEnds":{{{keys}}}}}"#);
        let cmd = format!(r#"{{"command":"solveStress","network":{net},"options":{opts}}}"#);
        let constraints = format!(r#"{{"stressOptions":{opts}}}"#);
        for response in [
            execute_command_json(&cmd),
            evaluate_network_json(&net, &constraints),
        ] {
            let r = decode(response, "error");
            assert!(
                r["message"]
                    .as_str()
                    .unwrap()
                    .contains("Duplicate numeric ID 1"),
                "{}",
                r["message"]
            );
        }
    }
}

#[test]
fn import_and_coupled_solve_never_clip_or_replace_a_flange_declaration() {
    let mut net = network();
    let eval = |net: &Value, n: u8| {
        let constraints = json!({"stressOptions":{"flangedBendEnds":{"1":n}}});
        evaluate_network_json(&net.to_string(), &constraints.to_string())
    };
    for n in [0, 1, 2] {
        let r = decode(eval(&net, n), "ok");
        assert_eq!(
            r["data"]["evaluation"]["stress"]["edges"][0]["sifSource"]["flangedEnds"],
            n
        );
    }
    decode(eval(&net, 3), "error");
    net["stressData"]["sections"] = json!({"1":{
        "odM":0.1143,"wallM":0.00602,"fluidDensityKgM3":998,"bendFlangedEnds":1
    }});
    let import = |n: &Value| import_text_and_solve_json(&json!({"network":n}).to_string());
    let good = decode(import(&net), "ok");
    assert_eq!(
        good["data"]["evaluation"]["stress"]["edges"][0]["sifSource"]["flangedEnds"],
        1
    );
    decode(eval(&net, 2), "error");
    net["stressData"]["sections"]["1"]["bendFlangedEnds"] = json!(3);
    let bad = decode(import(&net), "error");
    assert_eq!(
        bad["details"]["network"]["stressData"]["sections"]["1"]["bendFlangedEnds"],
        3
    );
    assert!(bad["data"].is_null());
}
