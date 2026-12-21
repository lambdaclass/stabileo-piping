use piping_interop::{cii::parse_cii_raw, export_cii, import_cii, import_pcf};
use piping_ir::{BilinearStop, PipingNetwork, Snubber, SupportKind};

fn line() -> PipingNetwork {
    import_pcf("PIPE\n    END-POINT 0 0 0 100\n    END-POINT 1000 0 0 100\n")
        .unwrap()
        .network
}

#[test]
fn special_restraints_are_native_even_without_private_data() {
    let mut net = line();
    let node = net.nodes[1].id;
    net.nodes[1].support = SupportKind::Flexible {
        k_trans_kn_m: [200.0, 0.0, 0.0],
        k_rot_knm_rad: [0.0, 400.0, 0.0],
    };
    net.stress_data.bilinear_stops.insert(
        node,
        vec![
            BilinearStop {
                dof: 0,
                yield_load: Some(0.5),
                second_stiffness: 10.0,
            },
            BilinearStop {
                dof: 4,
                yield_load: Some(1.2),
                second_stiffness: 22.0,
            },
        ],
    );
    net.stress_data.snubbers.insert(
        node,
        vec![Snubber {
            direction: [3.0, -4.0, 0.0],
            stiffness_kn_m: Some(90.0),
        }],
    );
    let export = export_cii(&net, &Default::default()).unwrap();
    assert!(!export.cii.contains("STABILEO-"));
    let raw = parse_cii_raw(&export.cii);
    let restraint = |code| {
        raw.restraints
            .iter()
            .flatten()
            .find(|r| r.restraint_type == code)
            .unwrap()
    };
    assert_eq!(restraint(36).friction, 500.0);
    assert!((restraint(36).gap - 100.0).abs() < 0.001);
    assert_eq!(restraint(40).friction, 1200.0);
    assert!((restraint(40).gap - 22_000.0_f64.to_radians()).abs() < 0.001);
    assert_eq!(restraint(10).cosines, [0.6, -0.8, 0.0]);
    let back = import_cii(&export.cii).unwrap().network;
    let data = &back.stress_data;
    for (a, b) in net.stress_data.bilinear_stops[&node]
        .iter()
        .zip(&data.bilinear_stops[&node])
    {
        assert_eq!(a.dof, b.dof);
        assert_eq!(a.yield_load, b.yield_load);
        assert!((a.second_stiffness - b.second_stiffness).abs() < 1e-7);
    }
    let snubber = data.snubbers[&node][0];
    assert_eq!(snubber.direction, [0.6, -0.8, 0.0]);
    assert!((snubber.stiffness_kn_m.unwrap() - 90.0).abs() < 1e-7);
    let SupportKind::Flexible {
        k_trans_kn_m,
        k_rot_knm_rad,
    } = back.node(node).unwrap().support
    else {
        panic!("lost flexible support")
    };
    assert!((k_trans_kn_m[0] - 200.0).abs() < 1e-7);
    assert!((k_rot_knm_rad[1] - 400.0).abs() < 1e-7);

    net.stress_data.bilinear_stops.get_mut(&node).unwrap()[0].yield_load = None;
    net.stress_data.bilinear_stops.get_mut(&node).unwrap()[1].second_stiffness = 0.0;
    let export = export_cii(&net, &Default::default()).unwrap();
    assert_eq!(
        export
            .warnings
            .iter()
            .filter(|w| w.contains("omitted bilinear"))
            .count(),
        2
    );
    assert!(import_cii(&export.cii)
        .unwrap()
        .network
        .stress_data
        .bilinear_stops
        .is_empty());
}

fn deck() -> String {
    let exported = export_cii(&line(), &Default::default()).unwrap();
    let mut rows: Vec<_> = exported.cii.lines().map(str::to_owned).collect();
    let section = |name: &str| rows.iter().position(|v| v == name).unwrap();
    let (control, element) = (section("#$ CONTROL"), section("#$ ELEMENTS"));
    for (i, j) in [
        (control + 2, 2),
        (control + 3, 0),
        (element + 13, 2),
        (element + 14, 0),
    ] {
        rows[i].replace_range(2 + j * 13..2 + (j + 1) * 13, "            2");
    }
    let mut vectors = [0.0; 36];
    vectors[4..8].copy_from_slice(&[1.2, -0.25, 0.3, 1.0]);
    vectors[32..36].copy_from_slice(&[1.0, 2.0, -3.5, 0.0]);
    let valid = vectors
        .chunks(6)
        .map(|row| row.iter().map(|v| format!("{v:13}")).collect::<String>())
        .collect::<Vec<_>>()
        .join("\n");
    rows.join("\n")
        .replace("#$ EXPJT\n", "#$ EXPJT\n  1 2 3\n  10 12 20 5 118.5\n")
        .replace(
            "#$ UNIFORM\n",
            &format!("#$ UNIFORM\n{}{valid}\n", "  1 2 3 9 5 6\n".repeat(6)),
        )
}

#[test]
fn raw_auxiliaries_keep_pointer_slots_and_loss_diagnostics() {
    let text = deck();
    let raw = parse_cii_raw(&text);
    assert_eq!(raw.elements[0].aux.expansion_joint, 2);
    assert_eq!(raw.elements[0].aux.uniform, 2);
    assert!(raw.expansion_joints[0].is_none());
    assert!(raw.uniform_blocks[0].is_none());
    let joint = raw.expansion_joints[1].unwrap();
    assert_eq!(joint.axial_stiffness, 10.0);
    assert_eq!(joint.transverse_stiffness, 12.0);
    assert_eq!(joint.bending_stiffness, 20.0);
    assert_eq!(joint.torsional_stiffness, 5.0);
    assert_eq!(joint.effective_bellows_diameter, 118.5);
    let loads = raw.uniform_blocks[1].unwrap();
    assert_eq!(loads[1].components, [1.2, -0.25, 0.3]);
    assert!(loads[1].in_g);
    assert_eq!(loads[8].components, [1.0, 2.0, -3.5]);
    assert!(!loads[8].in_g);
    let result = import_cii(&text).unwrap();
    let evidence = result.source_records.as_ref().unwrap();
    assert_eq!(evidence.assignments[0].uniform, 2);
    assert_eq!(evidence.assignments[0].expansion_joint, 2);
    assert_eq!(evidence.uniform_blocks, raw.uniform_blocks);
    assert_eq!(evidence.expansion_joints, raw.expansion_joints);
    assert_eq!(evidence.units, raw.units);
    for code in [
        "ciiExpansionJointFields",
        "ciiUniformFields",
        "ciiExpansionJointLoss",
        "ciiUniformLoadLoss",
    ] {
        assert!(
            result
                .warnings
                .iter()
                .any(|w| w.code == code && w.line.is_some()),
            "{code}"
        );
    }
    assert!(result
        .warnings
        .iter()
        .any(|w| w.message.contains("U2 g, U9 force/length")));
    assert!(result
        .network
        .stress_data
        .cases
        .values()
        .all(|c| c.loads.is_empty()));
    let returned = parse_cii_raw(
        &export_cii(&result.network, &Default::default())
            .unwrap()
            .cii,
    );
    assert!(returned.expansion_joints.is_empty());
    assert!(returned.uniform_blocks.is_empty());
    assert_eq!(returned.elements[0].aux.expansion_joint, 0);
    assert_eq!(returned.elements[0].aux.uniform, 0);
}

#[test]
fn pcf_bellows_keep_endpoints_and_report_missing_joint_behavior() {
    let input = "PIPE\n    END-POINT 0 0 0 100\n    END-POINT 1000 0 0 100\nEXPANSION-JOINT\n    END-POINT 1000 0 0 100\n    END-POINT 1250 0 0 100\nPIPE\n    END-POINT 1250 0 0 100\n    END-POINT 2500 0 0 100\n";
    let result = import_pcf(input).unwrap();
    assert_eq!(result.summary.edge_count, 3);
    assert_eq!(result.summary.total_length_m, 2.5);
    assert_eq!(
        result.network.edges[1].name.as_deref(),
        Some("EXPANSION-JOINT")
    );
    assert!(result
        .warnings
        .iter()
        .any(|w| w.code == "pcfExpansionJointLoss" && w.line == Some(4)));
}

#[test]
fn y_up_snubber_cosines_follow_the_source_frame() {
    let mut net = line();
    let node = net.nodes[1].id;
    net.stress_data.snubbers.insert(
        node,
        vec![Snubber {
            direction: [0.0, 3.0, 4.0],
            stiffness_kn_m: None,
        }],
    );
    let mut raw = parse_cii_raw(&export_cii(&net, &Default::default()).unwrap().cii);
    raw.z_up = Some(false);
    let result = piping_interop::cii::import_cii_raw(raw).unwrap();
    assert_eq!(
        result.network.stress_data.snubbers[&node][0].direction,
        [0.0, -0.8, 0.6]
    );
}

#[test]
fn load_partition_without_a_pump_is_private_and_optional() {
    let mut net = line();
    let node = net.nodes[1].id;
    let load = [0.03, -1.0, 0.0, 2.1, 0.0, -0.5];
    net.nodes[1].external_load_kn = Some(load);
    let text = export_cii(&net, &Default::default()).unwrap().cii;
    assert!(!text.contains("STABILEO-PUMPS-"));
    assert!(text.contains("STABILEO-LOADS-V1"));
    let result = import_cii(&text).unwrap();
    assert_eq!(
        result.network.node(node).unwrap().external_load_kn,
        Some(load)
    );
    let native = piping_interop::cii::import_cii_raw(parse_cii_raw(&text))
        .unwrap()
        .network;
    assert!(native.node(node).unwrap().external_load_kn.is_none());
    assert_eq!(native.stress_data.cases["OPE1"].loads[&node], load);
}
