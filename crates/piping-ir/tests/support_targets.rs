use piping_ir::{
    validate::validate_support_targets, validate_network, PipingNetwork, ValidationError,
};
use serde_json::{json, Value};

fn project() -> Value {
    let mut input: Value =
        serde_json::from_str(include_str!("../../../docs/examples/rotation-bend.json")).unwrap();
    let mut net = input["network"].take();
    net.as_object_mut().unwrap().remove("stressData");
    net
}

fn reject(net: &PipingNetwork, field: &str, id: usize) {
    let message = validate_support_targets(net).unwrap_err();
    assert!(
        message.contains(field) && message.contains(&format!("N{id}")),
        "{message}"
    );
    assert!(validate_network(net)
        .unwrap_err()
        .contains(&ValidationError::InvalidSupportOverride { message }));
}

#[test]
fn directional_inputs_require_a_unique_original_node_and_the_right_support() {
    let flex = json!({"kind":"flexible","k_trans_kn_m":[0,0,0],"k_rot_knm_rad":[0,0,0]});
    for (field, alias, kind, value) in [
        (
            "guideStops",
            "guide_stops",
            json!({"kind":"guide"}),
            json!(0),
        ),
        (
            "fixedDofs",
            "fixed_dofs",
            flex.clone(),
            json!([false, false, false, false, false, false]),
        ),
        ("oneWayDofs", "one_way_dofs", flex, json!([-1, 0, 1])),
    ] {
        let mut input = project();
        input["nodes"][2]["support"] = kind;
        input["stressData"] = json!({(field):{"03":value}});
        let mut net: PipingNetwork = serde_json::from_value(input.clone()).unwrap();
        validate_support_targets(&net).unwrap();
        let mut old = project();
        old["nodes"][2]["support"] = input["nodes"][2]["support"].clone();
        old["stress_data"] = json!({(alias):{"3":value}});
        let decoded: PipingNetwork = serde_json::from_value(old.clone()).unwrap();
        assert_eq!(decoded, net);
        let stored = serde_json::to_value(&decoded).unwrap();
        assert_eq!(
            stored["stressData"][field]["3"],
            if field == "guideStops" {
                json!(0.0)
            } else {
                value.clone()
            }
        );
        old["stressData"] = json!({});
        assert!(serde_json::from_value::<PipingNetwork>(old).is_err());
        input["stressData"][alias] = json!({"3":value});
        assert!(serde_json::from_value::<PipingNetwork>(input.clone()).is_err());
        input["stressData"] = json!({(field):{"4":value}});
        reject(&serde_json::from_value(input).unwrap(), field, 4);
        net.nodes.push(net.nodes[2].clone());
        reject(&net, "duplicate", 3);
        net.nodes.pop();
        net.nodes[2].support = piping_ir::SupportKind::Free;
        reject(&net, field, 3);
    }
}

#[test]
fn invalid_signs_and_negative_or_nonfinite_gaps_cannot_change_the_contact_law() {
    let mut input = project();
    input["nodes"][2]["support"] = json!({"kind":"guide"});
    let mut net: PipingNetwork = serde_json::from_value(input).unwrap();
    for gap in [f64::NAN, -0.001, f64::INFINITY] {
        net.stress_data.guide_stops.insert(3, gap);
        reject(&net, "guideStops", 3);
    }
    net.stress_data.guide_stops.clear();
    net.nodes[2].support = piping_ir::SupportKind::Flexible {
        k_trans_kn_m: [0.; 3],
        k_rot_knm_rad: [0.; 3],
    };
    for sign in [2, -2, i8::MIN] {
        net.stress_data.one_way_dofs.insert(3, [0, sign, 0]);
        reject(&net, "oneWayDofs", 3);
    }
}

#[test]
fn snubbers_belong_to_input_nodes_even_if_static_support_is_free() {
    let mut input = project();
    let rigid = json!({"direction": [-1, -0.00004, 0]});
    let elastic = json!({"direction": [1, 0, 0], "stiffnessKnM": 10});
    input["stressData"] = json!({"snubbers":{"3":[rigid, elastic]}});
    let mut net: PipingNetwork = serde_json::from_value(input.clone()).unwrap();
    validate_support_targets(&net).unwrap();
    assert_eq!(net.stress_data.snubbers[&3][1].stiffness_kn_m, Some(10.0));
    assert_eq!(net.stress_data.snubbers[&3][0].direction[1], -0.00004);
    net.nodes.push(net.nodes[2].clone());
    reject(&net, "duplicate", 3);
    for id in [5, 997] {
        input["stressData"] = json!({"snubbers":{id.to_string():[rigid]}});
        reject(&serde_json::from_value(input.clone()).unwrap(), "snubbers", id);
    }
}

#[test]
fn misspelling_a_snubber_rate_cannot_default_to_rigid() {
    for key in ["stiffness_kn_m", "stiffnessKNm"] {
        let mut device = json!({"direction":[1, 0, 0], (key):10});
        for _ in 0..2 {
            let error = serde_json::from_value::<piping_ir::Snubber>(device.clone()).unwrap_err();
            assert!(error.to_string().contains(key));
            device["stiffnessKnM"] = json!(100);
        }
    }
}
