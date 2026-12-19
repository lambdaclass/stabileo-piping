//! Opt-in review only. The payload and units must survive JSON serialization.
use piping_api::execute_json;
use serde_json::{json, Value};

fn run(request: &Value) -> Value {
    serde_json::from_str(&execute_json(&request.to_string())).unwrap()
}

#[test]
fn alternate_contacts_require_explicit_openings_and_do_not_replace_base_stress() {
    let example: Value =
        serde_json::from_str(include_str!("../../../docs/examples/pressure-bend.json")).unwrap();
    let mut request = json!({
        "command":"reviewPressureCycle", "network":example["network"],
        "fromCondition":"LOW", "toCondition":"HIGH", "stepsPerLeg":4, "cycles":1
    });
    let plain = run(&request);
    assert_eq!(plain["status"], "ok");
    assert!(plain["data"].get("bendOpeningStudy").is_none());
    request["bendOpenings"] = json!([
        {"nodeId":3, "microRadPerMpa":46.677356},
        {"nodeId":4, "microRadPerMpa":46.677356}
    ]);
    let compared = run(&request);
    let study = &compared["data"]["bendOpeningStudy"];
    assert_eq!(study["bendOpenings"], request["bendOpenings"]);
    assert_eq!(study["steps"].as_array().unwrap().len(), 9);
    assert_eq!(study["stepSensitivity"]["coarserStepsPerLeg"], 2);
    assert_eq!(study["stepSensitivity"]["comparedSteps"], 5);
    assert_eq!(study["steps"][4]["pressurePa"], 8e6);
    assert_eq!(study["steps"][2]["contacts"][1]["state"], "open");
    assert_ne!(plain["data"]["steps"][2]["contacts"][1]["state"], "open");
    for key in [
        "steps",
        "stressRanges",
        "cycleSummaries",
        "stepSensitivity",
        "bendSensitivity",
    ] {
        assert_eq!(plain["data"][key], compared["data"][key], "{key}");
    }
    for key in ["passed", "verified", "evaluation"] {
        assert!(compared["data"].get(key).is_none() && study.get(key).is_none());
    }
    assert!(study["steps"][4].get("stresses").is_none());
    request["bendOpenings"][0]["angleDeg"] = json!(1.);
    let invalid = run(&request);
    assert_eq!(invalid["status"], "error");
    assert!(invalid.get("data").is_none());
}
