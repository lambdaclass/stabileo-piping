use piping_interop::{export_cii, export_pcf, import_cii, import_pcf};
use piping_ir::{
    pumps::pump_catalog, validate_network, EdgeKind, PipingNetwork, PumpCurve, PumpGeometry,
};

// DFS starts on the pipe and encounters the pump from its discharge side.
fn line() -> PipingNetwork {
    let mut net = import_pcf(
        "PIPE\n    END-POINT 0 0 0 100\n    END-POINT 1000 0 0 100\nPIPE\n    END-POINT 1000 0 0 100\n    END-POINT 1000 1000 0 100\n",
    ).unwrap().network;
    let edge = &mut net.edges[1];
    std::mem::swap(&mut edge.from, &mut edge.to);
    edge.name = Some("P 101 – A\nPIPE".into());
    edge.kind = EdgeKind::Pump {
        dn: 100,
        schedule: "SCH 80".into(),
        suction_dn: Some(150),
        discharge_dn: Some(80),
        curve: PumpCurve {
            shutoff_head_m: 64.0,
            design_flow_m3_s: 0.0123456789012,
            design_head_m: 45.0,
            npsh_required_m: 1.9,
        },
    };
    net
}

#[test]
fn pcf_preserves_suction_and_parallel_pumps_with_and_without_table() {
    let mut net = line();
    let mut parallel = net.edges[1].clone();
    parallel.id = 3;
    let mut table = pump_catalog().remove(0).curve;
    table.speed_ratio = 0.91;
    table.impeller_diameter_ratio = 0.93;
    table.npsh_required_factor = Some(1.01);
    parallel.hydraulic_data.pump_curve = Some(table);
    net.edges.push(parallel);

    let text = export_pcf(&net).unwrap();
    assert!(!text.contains("WEIGHT 150.0"));
    let result = import_pcf(&text).unwrap();
    assert!(result.warnings.iter().any(|w| w.code == "pcfPumpExtension"));
    let back = result.network;
    validate_network(&back).unwrap();
    assert_eq!(back.edges.len(), 3);
    for (a, b) in net.edges.iter().zip(&back.edges).skip(1) {
        assert_eq!(a.kind, b.kind);
        assert_eq!(a.name, b.name);
        assert_eq!(a.hydraulic_data, b.hydraulic_data);
        assert_eq!(
            net.node(a.from).unwrap().position,
            back.node(b.from).unwrap().position
        );
        assert_eq!(
            net.node(a.to).unwrap().position,
            back.node(b.to).unwrap().position
        );
    }
}

#[test]
fn pcf_unknown_or_damaged_pump_never_invents_a_curve() {
    let text = export_pcf(&line()).unwrap();
    let attr = text
        .lines()
        .find(|s| s.contains("STABILEO-PUMP-V1"))
        .unwrap();
    for input in [
        text.replace(attr, ""),
        text.replace(attr, &format!("{attr}\n{attr}")),
        text.replace("STABILEO-PUMP-V1", "STABILEO-PUMP-V2"),
        text.replace("SKEY PUMP", "SKEY OTHER"),
        text.replace("64.0", "1.0"),
        text.replace(",\"npshRequiredM\":1.9", ""),
        text.replace("1000.0 1000.0 0.0 100", "1000.0 1000.0 0.0 80"),
        text.replace("1000.0 1000.0 0.0 100", "1000.0 1100.0 0.0 100"),
    ] {
        assert_ne!(input, text);
        let result = import_pcf(&input).unwrap();
        assert!(result
            .warnings
            .iter()
            .any(|w| w.code == "pcfPumpUnavailable" && w.line.is_some()));
        assert!(result
            .network
            .edges
            .iter()
            .all(|e| matches!(e.kind, EdgeKind::Pipe { .. })));
    }
    let mut invalid = line();
    if let EdgeKind::Pump { curve, .. } = &mut invalid.edges[1].kind {
        curve.design_flow_m3_s = 0.0;
    }
    assert!(export_pcf(&invalid).unwrap_err().contains("Pump E2"));
}

#[test]
fn cii_keeps_native_rigid_and_reports_private_pump() {
    let export = export_cii(&line(), &Default::default()).unwrap();
    assert!(export
        .warnings
        .iter()
        .any(|w| w.contains("Pump E2 uses a RIGID element")));
    let back = import_cii(&export.cii).unwrap();
    assert!(back.warnings.iter().any(|w| w.code == "ciiPumpExtension"));
    assert!(!back.warnings.iter().any(|w| w.code == "ciiRigidHydraulics"));
    assert_eq!(back.network.edges[1].kind, line().edges[1].kind);
    assert_eq!(back.network.edges[1].name, line().edges[1].name);
    let raw = piping_interop::cii::parse_cii_raw(&export.cii);
    assert_ne!(raw.elements[1].aux.rigid, 0);
    assert!(back.network.stress_data.sections[&2]
        .rigid_mass_kg
        .is_some());
    let native = piping_interop::cii::import_cii_raw(raw).unwrap();
    assert!(native
        .warnings
        .iter()
        .any(|w| w.code == "ciiRigidHydraulics"));
    assert!(matches!(
        native.network.edges[1].kind,
        EdgeKind::Valve { .. }
    ));
}

#[test]
fn pcf_cannot_silently_drop_a_pump_with_a_disconnected_circuit() {
    let text = export_pcf(&line()).unwrap();
    let extra = "PIPE
    END-POINT 8000 0 0 100
    END-POINT 9000 0 0 100
PIPE
    END-POINT 9000 0 0 100
    END-POINT 9000 1000 0 100
PIPE
    END-POINT 9000 1000 0 100
    END-POINT 9000 1000 1000 100
";
    let input = text.replace("MATERIALS", &format!("{extra}MATERIALS"));
    assert!(import_pcf(&input)
        .unwrap_err()
        .contains("0 of 1 defined pumps"));
}

#[test]
fn cii_reports_nonrigid_override_when_section_governs() {
    let mut net = line();
    let export = export_cii(&net, &Default::default()).unwrap();
    let mut section = import_cii(&export.cii)
        .unwrap()
        .network
        .stress_data
        .sections[&2];
    section.rigid_mass_kg = None;
    net.stress_data.sections.insert(2, section);
    let export = export_cii(&net, &Default::default()).unwrap();
    assert!(export
        .warnings
        .iter()
        .any(|w| w.contains("Pump E2 uses a pipe section")));
    let back = import_cii(&export.cii).unwrap();
    assert!(!back.warnings.iter().any(|w| w.code == "ciiRigidHydraulics"));
    assert_eq!(back.network.edges[1].kind, line().edges[1].kind);
    let native = import_cii(&export.cii.replace("STABILEO-PUMPS-V1", "STABILEO-PUMPS-V2")).unwrap();
    assert!(matches!(
        native.network.edges[1].kind,
        EdgeKind::Pipe { .. }
    ));
    assert!(native
        .warnings
        .iter()
        .any(|w| w.code == "ciiPumpUnavailable"));
}

#[test]
fn pump_frames_follow_remapped_edges_and_parallel_pumps_in_both_formats() {
    let mut net = line();
    net.edges[1].id = 17;
    let mut parallel = net.edges[1].clone();
    parallel.name = Some("P 202 № 🚰".into());
    parallel.id = 106;
    parallel.hydraulic_data.pump_curve = Some(pump_catalog().remove(0).curve);
    net.edges.push(parallel);
    for id in [17, 106] {
        net.stress_data.pumps.insert(
            id,
            PumpGeometry {
                center_m: Some([id as f64, 2.2, 10.0]),
                shaft_axis: Some([1.0, -2.0, 0.0]),
            },
        );
    }
    let pcf = export_pcf(&net).unwrap();
    assert_eq!(pcf.matches("STABILEO-PUMP-V2").count(), 2);
    let export = export_cii(&net, &Default::default()).unwrap();
    assert!(export.cii.is_ascii());
    assert!(export.cii.contains("STABILEO-PUMPS-V1"));
    assert!(export.cii.lines().skip(2).take(60).all(|r| r.len() == 77));
    assert_eq!(export.cii.lines().nth(62).unwrap(), "#$ CONTROL");
    assert_eq!(export.cii.lines().nth(2).unwrap().trim(), net.name);
    for imported in [
        import_pcf(&pcf).unwrap(),
        import_cii(&export.cii.replace("\r\n", "\n")).unwrap(),
    ] {
        let back = imported.network;
        validate_network(&back).unwrap();
        for (before, after) in net.edges.iter().zip(&back.edges).skip(1) {
            assert_eq!(before.kind, after.kind);
            assert_eq!(before.name, after.name);
            assert_eq!(before.hydraulic_data, after.hydraulic_data);
            assert_eq!(
                net.stress_data.pumps[&before.id],
                back.stress_data.pumps[&after.id]
            );
            assert_eq!(
                net.node(before.from).unwrap().position,
                back.node(after.from).unwrap().position
            );
        }
    }
    let broken = import_pcf(&pcf.replace("STABILEO-PUMP-V2", "STABILEO-PUMP-V1")).unwrap();
    assert!(broken.network.stress_data.pumps.is_empty());
    assert!(broken
        .warnings
        .iter()
        .any(|w| w.code == "pcfPumpUnavailable"));
}

#[test]
fn altered_or_oversized_cii_titles_never_guess_pumps() {
    let mut net = line();
    let text = export_cii(&net, &Default::default()).unwrap().cii;
    for broken in [
        text.replace("STABILEO-PUMPS-V1", "STABILEO-PUMPS-V8"),
        text.replace("64.0", "65.0"),
        text.replacen("1.000000E+03", "1.010000E+03", 1),
        text.replace("1.751270E+00", "1.751271E+00"),
    ] {
        assert_ne!(text, broken);
        let result = import_cii(&broken).unwrap();
        assert!(result
            .warnings
            .iter()
            .any(|w| w.code == "ciiPumpUnavailable"));
        assert!(result
            .warnings
            .iter()
            .any(|w| w.code == "ciiRigidHydraulics"));
        assert!(matches!(
            result.network.edges[1].kind,
            EdgeKind::Valve { .. }
        ));
    }
    net.edges[1].name = Some("x".repeat(4800));
    let export = export_cii(&net, &Default::default()).unwrap();
    assert!(!export.cii.contains("STABILEO-PUMPS"));
    assert!(export.warnings.iter().any(|w| w.contains("title capacity")));
    assert!(matches!(
        import_cii(&export.cii).unwrap().network.edges[1].kind,
        EdgeKind::Valve { .. }
    ));
}

#[test]
fn private_cii_load_partition_checks_native_totals_and_cancellation() {
    let mut net = line();
    let id = net.nodes[1].id;
    let permanent = [1.2, 0.0, 0.0, 0.0, -0.3, 0.25];
    let operating = permanent.map(|v| -v);
    net.nodes[1].external_load_kn = Some(permanent);
    let mut ninth = net.conditions[0].clone();
    ninth.id = "OPE9".into();
    net.conditions.push(ninth);
    net.stress_data
        .cases
        .entry("OPE9".into())
        .or_default()
        .loads
        .insert(id, operating);
    let text = export_cii(&net, &Default::default()).unwrap().cii;
    assert!(text.contains("STABILEO-PUMPS-V1 STABILEO-LOADS-V1"));
    let raw = piping_interop::cii::parse_cii_raw(&text);
    let forces = raw.forces.iter().find(|f| f.node == id).unwrap();
    assert_eq!(forces.vectors[0], [1200.0, 0.0, 0.0, 0.0, -300.0, 250.0]);
    assert_eq!(forces.vectors[8], [0.0; 6]);
    let back = import_cii(&text).unwrap();
    assert_eq!(
        back.network.node(id).unwrap().external_load_kn,
        Some(permanent)
    );
    assert!(!back.network.stress_data.cases["OPE1"]
        .loads
        .contains_key(&id));
    assert_eq!(back.network.stress_data.cases["OPE9"].loads[&id], operating);
    assert!(back
        .warnings
        .iter()
        .any(|w| w.code == "ciiLoadSplitExtension"));
    let broken = text.replace("1.200000E+03", "1.400000E+03");
    assert_ne!(text, broken);
    let result = import_cii(&broken).unwrap();
    assert_eq!(result.network.node(id).unwrap().external_load_kn, None);
    assert_eq!(result.network.stress_data.cases["OPE1"].loads[&id][0], 1.4);
    assert!(result
        .warnings
        .iter()
        .any(|w| w.code == "ciiLoadSplitUnavailable"));
}
