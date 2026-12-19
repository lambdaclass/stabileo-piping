use piping_api::execute_json;
use serde_json::{json, Value};

fn run(request: &Value) -> Value {
    serde_json::from_str(&execute_json(&request.to_string())).unwrap()
}

fn request() -> Value {
    let example: Value =
        serde_json::from_str(include_str!("../../../docs/examples/pressure-bend.json")).unwrap();
    let cut = |edge, node| json!({"location":{"edgeId":edge,"nodeId":node},"flangeClass":"class300","materialGroup":"group1_1","gasketDiameterMm":210.});
    json!({"command":"reviewFlanges","network":example["network"],"flanges":[cut(1,1),cut(4,5),cut(2,3),cut(1,5)],"options":{"frictionEnvelope":true}})
}

#[test]
fn one_outcome_per_cut_without_design_verdict() {
    let mut req = request();
    let output = run(&req);
    assert_eq!(output["status"], "ok", "{output}");
    let data = &output["data"];
    assert!(data["networkFingerprint"].is_string());
    for k in ["passed", "verified", "feasible", "evaluation"] {
        assert!(data.get(k).is_none());
    }
    let rows = data["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 4);
    for row in &rows[..2] {
        assert!(row["issue"].is_null());
        let cases = row["cases"].as_array().unwrap();
        assert!(cases.iter().any(|v| v["frictionless"] == true));
        for c in cases {
            let expected_y = if row["spec"]["location"]["edgeId"] == 1 {
                [0., 1., 0.]
            } else {
                [-1., 0., 0.]
            };
            assert_eq!(c["localAxesYz"], json!([expected_y, [0., 0., 1.]]));
            let moments = &c["localBendingKnm"];
            let magnitude = moments[0]
                .as_f64()
                .unwrap()
                .hypot(moments[1].as_f64().unwrap());
            assert!((magnitude - c["bendingKnm"].as_f64().unwrap()).abs() < 1e-12);
            let single = run(
                &json!({"command":"checkFlangeLeakage","flangeClass":"class300",
                "materialGroup":"group1_1","temperatureC":c["temperatureC"],
                "designPressurePa":c["pressureKpa"].as_f64().unwrap()*1000.,
                "gasketDiameterM":0.21,"axialForceKn":c["axialKn"],"bendingMomentKnm":c["bendingKnm"]}),
            );
            let ratio = single["data"]["utilizationRatio"].as_f64().unwrap();
            assert!((ratio - c["ratio"].as_f64().unwrap()).abs() < 1e-12);
        }
    }
    for row in &rows[2..] {
        assert!(row["issue"].is_string());
        assert_eq!(row["cases"], json!([]));
    }
    req["flanges"][0]["gasketDiameterMm"] = json!(0);
    assert!(run(&req)["data"]["rows"][0]["issue"].is_string());
}

#[test]
fn ambiguous_input_is_not_a_review() {
    let mut req = request();
    req["flanges"][0]["location"]["side"] = json!("wrong");
    assert_eq!(run(&req)["status"], "error");
    let mut req = request();
    req["flanges"][1] = req["flanges"][0].clone();
    assert_eq!(run(&req)["status"], "error");
    let mut req = request();
    req["network"]["conditions"][1]["id"] = json!("LOW");
    assert_eq!(run(&req)["status"], "error");
    req["network"]["conditions"] = json!([]);
    assert_eq!(run(&req)["status"], "error");
}

#[test]
fn a_single_signed_cut_drives_an_independent_contact_map() {
    let review = run(&request());
    let case = &review["data"]["rows"][0]["cases"][0];
    let input = json!({"studCount":12,"boltCircleMm":270.,"gasketIdMm":170.,"gasketOdMm":228.,
        "gasketDiameterMm":210.,"preloadKn":45.,"studStiffnessKnMm":300.,"gasketStiffnessMpaMm":150.,
        "pressureKpa":case["pressureKpa"],"axialKn":case["axialKn"],"localBendingKnm":case["localBendingKnm"]});
    let mut req = json!({"command":"reviewFlangeContact","input":input});
    let result = run(&req);
    assert_eq!(result["status"], "ok", "{result}");
    let data = &result["data"];
    assert_eq!(data["studLoadsKn"].as_array().unwrap().len(), 12);
    assert_eq!(data["compressionMpa"].as_array().unwrap().len(), 6);
    assert_eq!(data["compressionMpa"][0].as_array().unwrap().len(), 120);
    assert_eq!(data["refinement"]["sectors"], 240);
    assert_eq!(data["refinement"]["bands"], 12);
    assert!(data["provenance"]["scope"].is_string());
    for k in ["passed", "verified", "ratio", "evaluation"] {
        assert!(data.get(k).is_none());
    }
    req["input"]["gasketIdMm"] = json!(211.);
    assert_eq!(run(&req)["status"], "error");
    req["input"] = input;
    req["input"]["equivalentPressure"] = json!(1500.);
    assert_eq!(run(&req)["status"], "error");
}
