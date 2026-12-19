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

// Gravity on a cantilever puts the top fibre at the anchor in tension. The
// signed cut, its plant axes and the contact map must place the most loaded
// stud on top whichever way the members run and whichever end is cut.
#[test]
fn cantilever_tension_side_stays_on_top_for_reversed_and_rotated_cuts() {
    let example: Value =
        serde_json::from_str(include_str!("../../../docs/examples/pressure-bend.json")).unwrap();
    let node = |id: u64, p: [f64; 3], support: &str| {
        json!({"id":id,"name":format!("N{id}"),"position":p,"support":{"kind":support},
            "hydraulic": if id == 1 {json!({"kind":"reservoir","total_head_m":80})} else {json!({"kind":"junction","demand_m3_s":0})}})
    };
    let pipe = |id: u64, from: u64, to: u64| {
        let mut e = example["network"]["edges"][0].clone();
        e["id"] = json!(id);
        e["from"] = json!(from);
        e["to"] = json!(to);
        e
    };
    let cut = |edge: u64, node: u64| json!({"location":{"edgeId":edge,"nodeId":node},"flangeClass":"class300","materialGroup":"group1_1","gasketDiameterMm":210.});
    for (dir, reversed) in [
        ([1., 0., 0.], false),
        ([1., 0., 0.], true),
        ([0., -1., 0.], false),
        ([0.6, 0.8, 0.], true),
    ] {
        let at = |s: f64| [dir[0] * s, dir[1] * s, dir[2] * s];
        let mut network = example["network"].clone();
        network["nodes"] = json!([
            node(1, at(0.), "anchor"),
            node(2, at(3.), "free"),
            node(3, at(6.), "free")
        ]);
        let (first, second) = if reversed {
            (pipe(1, 2, 1), pipe(2, 3, 2))
        } else {
            (pipe(1, 1, 2), pipe(2, 2, 3))
        };
        network["edges"] = json!([first, second]);
        let req = json!({"command":"reviewFlanges","network":network,"flanges":[cut(1,1),cut(1,2),cut(2,2)]});
        let output = run(&req);
        assert_eq!(output["status"], "ok", "{output}");
        let rows = output["data"]["rows"].as_array().unwrap();
        let mut seen = Vec::new();
        for row in rows {
            assert!(row["issue"].is_null(), "{row}");
            let c = row["cases"]
                .as_array()
                .unwrap()
                .iter()
                .find(|c| c["loadState"] == "sustained")
                .unwrap();
            let axes: [[f64; 3]; 2] = serde_json::from_value(c["localAxesYz"].clone()).unwrap();
            let input = json!({"studCount":12,"boltCircleMm":270.,"gasketIdMm":170.,"gasketOdMm":228.,
                "gasketDiameterMm":210.,"preloadKn":200.,"studStiffnessKnMm":300.,"gasketStiffnessMpaMm":150.,
                "pressureKpa":0.,"axialKn":0.,"localBendingKnm":c["localBendingKnm"]});
            let result = run(&json!({"command":"reviewFlangeContact","input":input}));
            assert_eq!(result["status"], "ok", "{result}");
            let studs: Vec<f64> =
                serde_json::from_value(result["data"]["studLoadsKn"].clone()).unwrap();
            let (j, _) =
                studs
                    .iter()
                    .enumerate()
                    .fold((0, f64::MIN), |m, (j, &f)| if f > m.1 { (j, f) } else { m });
            let a = std::f64::consts::TAU * (j as f64 + 0.5) / 12.;
            // Plant direction of the stud, clocked from +Y toward +Z.
            let up = a.cos() * axes[0][2] + a.sin() * axes[1][2];
            assert!(
                up > 0.95,
                "{dir:?} reversed={reversed} {row}: stud {j} up={up}"
            );
            seen.push(studs);
        }
        // Both cuts at the shared node see the same section, whatever end of its member each is.
        let spread = |s: &[f64]| {
            s.iter().cloned().fold(f64::MIN, f64::max) - s.iter().cloned().fold(f64::MAX, f64::min)
        };
        for (a, b) in seen[1].iter().zip(&seen[2]) {
            assert!((a - b).abs() < 1e-6 * spread(&seen[1]));
        }
        assert!(spread(&seen[0]) > 1.5 * spread(&seen[1]));
    }
}
