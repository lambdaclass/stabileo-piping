//! Member limits are external project inputs. Check local actions and contact
//! redistribution independently of the example's illustrative ratings.
use piping_ir::PipingNetwork;
use piping_stress::rack_coupling::{review, RackStudy};
use serde_json::{json, Value};

fn example() -> Value {
    serde_json::from_str(include_str!("../../../docs/examples/rack-members.json")).unwrap()
}

fn inputs(v: &Value) -> (PipingNetwork, RackStudy) {
    (
        serde_json::from_value(v["network"].clone()).unwrap(),
        serde_json::from_value(v["study"].clone()).unwrap(),
    )
}

fn near(a: f64, b: f64) {
    assert!((a - b).abs() < 1e-8, "{a} vs {b}");
}

#[test]
fn independent_combinations_reseat_a_rest_and_do_not_change_base_results() {
    let (net, mut study) = inputs(&example());
    let result = review(&net, "HOT", &study).unwrap();
    let screen = result.member_screen.as_ref().unwrap();
    assert_eq!(screen.cases.len(), 6);
    for c in &screen.cases {
        assert_eq!(c.members.len(), 8);
        for p in &c.members {
            let [n, y, z, t, my, mz] = p.actions;
            near(
                p.ratio,
                (n.abs() / if n >= 0. { 120. } else { 80. } + my.abs() / 10. + mz.abs() / 12.)
                    .max(y.abs() / 20.)
                    .max(z.abs() / 20.)
                    .max(t.abs() / 6.),
            );
        }
    }
    assert!(screen.cases[1].lifted_pipe_nodes.contains(&2));
    assert!(!screen.cases[5].lifted_pipe_nodes.contains(&2));
    assert_eq!(screen.cases[3].members[0].member, 1);
    near(screen.cases[3].members[0].ratio, 1.07641359205);
    let before = serde_json::to_value(&result).unwrap();
    assert!(before.get("passed").is_none());
    assert!(before["cases"][0].get("memberForces").is_none());
    study.member_screen = None;
    let plain = review(&net, "HOT", &study).unwrap();
    assert_ne!(result.study_fingerprint, plain.study_fingerprint);
    let after = serde_json::to_value(plain).unwrap();
    assert_eq!(before["cases"], after["cases"]);
    assert!(after.get("memberScreen").is_none());
}

fn beam(load: Value) -> Value {
    // A separate 4 m span off the fixed base, simply supported in local Z.
    let mut v: Value =
        serde_json::from_str(include_str!("../../../docs/examples/rack-coupling.json")).unwrap();
    let f = &mut v["study"]["frame"];
    f["nodes"]["6"] = json!({"id":6,"x":-4,"y":0,"z":0});
    f["elements"]["5"] = json!({"id":5,"type":"frame","nodeI":1,"nodeJ":6,
        "materialId":1,"sectionId":1,"releaseMyStart":true});
    f["supports"]["6"] =
        json!({"nodeId":6,"rx":false,"ry":false,"rz":true,"rrx":false,"rry":false,"rrz":false});
    f["loads"].as_array_mut().unwrap().push(load);
    v["study"]["memberScreen"] = json!({"limits":[{"members":[1,2,3,4,5],"tensionKn":120,"compressionKn":10,
        "shearYKn":20,"shearZKn":20,"torsionKnm":6,"bendingYKnm":4,"bendingZKnm":12}]});
    v
}

#[test]
fn combined_peak_is_neither_a_component_peak_nor_a_grid_point() {
    let v = beam(
        json!({"type":"distributed","data":{"elementId":5,"qXI":-1,"qXJ":-1,
        "qYI":0,"qYJ":0,"qZI":-3,"qZJ":-3}}),
    );
    let (net, study) = inputs(&v);
    // |N| = 4-x, My = 6x - 1.5x². Set d(|N|/10 + My/4)/dx = 0.
    let x = (6. - 0.4) / 3.;
    for case in review(&net, "HOT", &study)
        .unwrap()
        .member_screen
        .unwrap()
        .cases
    {
        let p = case.members.iter().find(|p| p.member == 5).unwrap();
        assert_eq!(p.criterion, "axialBending");
        assert_eq!(p.side, "interior");
        near(p.station_m, x);
        near(p.actions[0], x - 4.);
        near(p.actions[4], 6. * x - 1.5 * x * x);
        near(p.ratio, (4. - x) / 10. + (6. * x - 1.5 * x * x) / 4.);
    }
}

#[test]
fn triangular_load_and_point_discontinuity() {
    let v =
        beam(json!({"type":"distributed","data":{"elementId":5,"qYI":0,"qYJ":0,"qZI":0,"qZJ":-6}}));
    let (net, study) = inputs(&v);
    let cases = review(&net, "HOT", &study)
        .unwrap()
        .member_screen
        .unwrap()
        .cases;
    let p = cases[0].members.iter().find(|p| p.member == 5).unwrap();
    // V = 4 - 0.75 x²
    let x = 4. / 3_f64.sqrt();
    near(p.station_m, x);
    near(p.actions[4], 4. * x - 0.25 * x.powi(3));
    let mut v =
        beam(json!({"type":"pointOnElement","data":{"elementId":5,"a":3.1,"py":0,"pz":-8}}));
    v["study"]["memberScreen"]["limits"][0]["shearZKn"] = json!(1);
    let (net, study) = inputs(&v);
    let cases = review(&net, "HOT", &study)
        .unwrap()
        .member_screen
        .unwrap()
        .cases;
    let p = cases[0].members.iter().find(|p| p.member == 5).unwrap();
    near(p.station_m, 3.1);
    assert_eq!(p.side, "right");
    assert_eq!(p.criterion, "shearZ");
    near(p.actions[2], -6.2);
    near(p.ratio, 6.2);
}

#[test]
fn reject_missing_duplicate_or_invalid_limits_and_loads() {
    for (key, value) in [
        ("/limits/0/members", json!([1, 2])),
        ("/limits/0/members/0", json!(2)),
        ("/limits/0/members/0", json!(999)),
        ("/limits/0/compressionKn", json!(0)),
        ("/limits/0/bendingYKnm", json!(-1)),
        ("/combinations/0/name", json!("Base")),
        ("/combinations/0/additionalLoads", json!([])),
        ("/combinations/0/additionalLoads/0/rackNode", json!(999)),
    ] {
        let mut v = example();
        *v["study"]["memberScreen"].pointer_mut(key).unwrap() = value;
        let (net, study) = inputs(&v);
        assert!(review(&net, "HOT", &study).is_err(), "accepted {key}");
    }
}

#[test]
fn repeated_cycles_keep_their_own_endpoint_forces() {
    let mut v: Value =
        serde_json::from_str(include_str!("../../../docs/examples/rack-cyclic.json")).unwrap();
    v["study"]["memberScreen"] = example()["study"]["memberScreen"].clone();
    v["study"]["memberScreen"]["combinations"] = json!([]);
    let (net, study) = inputs(&v);
    let r = review(&net, "HOT", &study).unwrap();
    let screen = r.member_screen.unwrap();
    assert_eq!(screen.cases.len(), 5);
    for (s, c) in screen.cases.iter().zip(&r.cases) {
        assert_eq!((s.label, s.cycle), (c.label, c.cycle));
        assert_eq!(s.members.len(), 8);
    }
    assert_eq!(screen.cases[4].cycle, Some(2));
    let column = |i: usize| {
        screen.cases[i]
            .members
            .iter()
            .find(|m| m.member == 1)
            .unwrap()
            .actions
    };
    assert!(column(0)
        .iter()
        .zip(column(4))
        .any(|(a, b)| (a - b).abs() > 1e-4));
}
