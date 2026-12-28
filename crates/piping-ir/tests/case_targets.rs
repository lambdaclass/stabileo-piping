use piping_ir::{validate::validate_operating_cases, validate_network, PipingNetwork, ValidationError};

fn line() -> PipingNetwork {
    let request: serde_json::Value =
        serde_json::from_str(include_str!("../../../docs/examples/rotation-bend.json")).unwrap();
    serde_json::from_value(request["network"].clone()).unwrap()
}

fn reject(net: &PipingNetwork, parts: &[&str]) {
    let message = validate_operating_cases(net).unwrap_err();
    assert!(parts.iter().all(|s| message.contains(s)), "{message}");
    assert!(validate_network(net)
        .unwrap_err()
        .contains(&ValidationError::InvalidOperatingCase { message }));
}

#[test]
fn nodal_loads_require_a_real_pipe_node_in_every_case() {
    let mut net = line();
    assert_eq!(net.stress_data.cases["OPE1"].loads[&3][5], 8.);
    validate_network(&net).unwrap();
    let mut next = net.conditions[0].clone();
    next.id = "HOT".into();
    net.conditions.push(next);
    for load in [
        [0., 0., 0., 0., 0., 8.],
        [0., 0., -2., 0., 0., 0.],
        [0.; 6],
    ] {
        net.stress_data.cases.entry("HOT".into()).or_default().loads.insert(4, load);
        reject(&net, &["HOT", "loads", "N4"]);
    }
}

#[test]
fn an_explicit_zero_is_a_prescription_but_all_null_is_not() {
    let mut net = line();
    for (axis, value, label) in [(2, 0., "Z"), (5, 0.001, "RZ")] {
        let mut motion = [None; 6];
        motion[axis] = Some(value);
        net.stress_data.cases.get_mut("OPE1").unwrap().movements.insert(4, motion);
        reject(&net, &[&format!("OPE1 N4 {label}"), "prescribed movements"]);
    }
    let case = net.stress_data.cases.get_mut("OPE1").unwrap();
    case.movements.insert(4, [None; 6]);
    case.movements.insert(1, [Some(0.); 6]);
    validate_network(&net).unwrap();
}

#[test]
fn case_ids_are_exact_and_default_only_exists_without_declared_conditions() {
    let mut net = line();
    let mut case = net.stress_data.cases.remove("OPE1").unwrap();
    case.movements.insert(1, [Some(0.); 6]);
    net.stress_data.cases.insert("ope1".into(), case.clone());
    reject(&net, &["unknown operating condition", "ope1"]);
    net.stress_data.cases = [("DEFAULT".into(), case)].into();
    reject(&net, &["unknown operating condition", "DEFAULT"]);
    net.conditions.clear();
    validate_network(&net).unwrap();
}
