use piping_api::execute_json;
use serde_json::{json, Value};

fn pair() -> Value {
    let port = json!({"dn":100,"forceKn":[0.,0.,0.],"momentKnm":[0.,0.,0.]});
    json!({"command":"reviewVerticalPump","input":{"family":"OH3","mounting":"anchored",
        "steelCasing":true,"suctionAzimuthDeg":90,"suction":port,"discharge":port}})
}
fn run(x: &Value) -> Value {
    serde_json::from_str(&execute_json(&x.to_string())).unwrap()
}
fn data(x: &Value) -> Value {
    let r = run(x);
    assert_eq!(r["status"], "ok", "{r}");
    for key in ["passed", "verified", "evaluation"] {
        assert!(r["data"].get(key).is_none());
    }
    r["data"].clone()
}
#[test]
fn only_piping_only_pairs_can_reach_f2_and_both_nozzles_matter() {
    let mut x = pair();
    x["input"]["suction"]["forceKn"][1] = json!(1.78);
    assert_eq!(data(&x)["route"], "table5");
    x["input"]["suction"]["forceKn"][1] = json!(3.56);
    assert_eq!(data(&x)["route"], "aboveLimit");
    x["input"]["mounting"] = json!("unanchored");
    assert_eq!(data(&x)["route"], "doubleTable5");
    x["input"]["suction"]["forceKn"][1] = json!(3.57);
    let a = data(&x);
    assert_eq!(a["route"], "aboveLimit");
    assert!(a["suction"]["stress"].is_null());
    x["input"]["mounting"] = json!("pipingOnly");
    assert_eq!(data(&x)["route"], "purchaserReview");
    x["input"]["discharge"]["momentKnm"][0] = json!(10.);
    assert_eq!(data(&x)["route"], "abovePrincipalLimit");
}
#[test]
fn rotation_preserves_components_and_opposite_axial_signs() {
    let mut x = pair();
    x["input"]["mounting"] = json!("pipingOnly");
    for port in ["suction", "discharge"] {
        x["input"][port]["forceKn"] = json!([1., -2., 3.]);
        x["input"][port]["momentKnm"] = json!([4., 5., -6.]);
    }
    let a = data(&x);
    assert_eq!(a["suction"]["axialTensionKn"], -2.);
    assert_eq!(a["discharge"]["axialTensionKn"], 2.);
    x["input"]["suctionAzimuthDeg"] = json!(180.);
    for port in ["suction", "discharge"] {
        x["input"][port]["forceKn"] = json!([2., 1., 3.]);
        x["input"][port]["momentKnm"] = json!([-5., 4., -6.]);
    }
    let b = data(&x);
    for port in ["suction", "discharge"] {
        assert_eq!(a[port], b[port]);
    }
}
#[test]
fn invalid_assumptions_and_unavailable_sections_are_errors() {
    for (key, v) in [
        ("steelCasing", json!(false)),
        ("mounting", json!("unknown")),
        ("family", json!("VS1")),
        ("suctionAzimuthDeg", json!(360.)),
        ("extra", json!(1)),
    ] {
        let mut x = pair();
        x["input"][key] = v;
        assert_eq!(run(&x)["status"], "error");
    }
    for dn in [0, 77, 450] {
        let mut x = pair();
        x["input"]["mounting"] = json!("pipingOnly");
        x["input"]["discharge"]["dn"] = json!(dn);
        assert_eq!(run(&x)["status"], "error");
    }
    let mut x = pair();
    x["input"]["discharge"]["forceKn"][1] = json!(1e307);
    assert_eq!(run(&x)["status"], "error");
}

#[test]
fn table_column_is_explicit_and_independent_of_the_actual_section() {
    let mut x = pair();
    for mounting in ["anchored", "unanchored", "pipingOnly"] {
        x["input"]["mounting"] = json!(mounting);
        x["input"]["suction"]["dn"] = json!(77);
        assert_eq!(run(&x)["status"], "error");
        x["input"]["suction"]["dn"] = json!(65);
        let r = data(&x);
        assert_eq!(r["suction"]["dn"], 65);
        assert_eq!(r["suction"]["table5Dn"], 50);
        if mounting == "pipingOnly" {
            assert_eq!(r["suction"]["stress"]["odMm"], 73.);
        }
    }
}

#[test]
fn oblique_oh6_rotations_preserve_nozzle_stresses_and_pump_axis_loads() {
    let mut x = pair();
    x["input"]["family"] = json!("OH6");
    x["input"]["mounting"] = json!("pipingOnly");
    let forces = [2.1, -4.2, 1.3];
    let moments = [1.2, 0.3, -0.4];
    for side in ["suction", "discharge"] {
        x["input"][side]["forceKn"] = json!(forces);
        x["input"][side]["momentKnm"] = json!(moments);
    }
    let reference = data(&x);
    for azimuth in [17.25_f64, 118., 203.75, 359.99] {
        let (s, c) = (azimuth - 90.).to_radians().sin_cos();
        let rotate = |[a, b, z]: [f64; 3]| [a * c - b * s, a * s + b * c, z];
        x["input"]["suctionAzimuthDeg"] = json!(azimuth);
        for side in ["suction", "discharge"] {
            x["input"][side]["forceKn"] = json!(rotate(forces));
            x["input"][side]["momentKnm"] = json!(rotate(moments));
        }
        let rotated = data(&x);
        assert_eq!(rotated["route"], reference["route"]);
        for side in ["suction", "discharge"] {
            for key in ["fx", "fy", "fz", "mx", "my", "mz"] {
                let value = |r: &Value| r[side]["pumpLoad"][key].as_f64().unwrap();
                assert!((value(&rotated) - value(&reference)).abs() < 1e-12);
            }
            let stress = |r: &Value| r[side]["stress"]["principalMpa"].as_f64().unwrap();
            assert!((stress(&rotated) - stress(&reference)).abs() < 1e-10);
        }
    }
}

#[test]
fn a_compressive_axial_load_and_a_tensile_one_are_distinct_near_the_limit() {
    let mut x = pair();
    x["input"]["mounting"] = json!("pipingOnly");
    // DN 100, Schedule 40. F.7 with axial force only, solved for the 41 MPa boundary.
    let boundary = 41. * (114.3_f64.powi(2) - 102.26_f64.powi(2)) / 1270.;
    for (scale, expected) in [
        (1. - 1e-8, "purchaserReview"),
        (1. + 1e-8, "abovePrincipalLimit"),
    ] {
        for side in ["suction", "discharge"] {
            x["input"][side]["forceKn"][1] = json!(scale * boundary);
        }
        let result = data(&x);
        assert_eq!(result["route"], expected);
        assert_eq!(result["discharge"]["stress"]["principalMpa"], 0.);
        assert!(
            (result["suction"]["stress"]["principalMpa"]
                .as_f64()
                .unwrap()
                - 41. * scale)
                .abs()
                < 1e-10
        );
    }
}
