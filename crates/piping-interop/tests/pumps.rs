use piping_interop::{export_cii, export_pcf, import_cii, import_pcf};
use piping_ir::{pumps::pump_catalog, validate_network, EdgeKind, PipingNetwork, PumpCurve};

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
fn cii_reports_the_rigid_placeholder_on_both_legs() {
    let export = export_cii(&line(), &Default::default()).unwrap();
    assert!(export
        .warnings
        .iter()
        .any(|w| w.contains("Pump E2 uses a RIGID element")));
    let back = import_cii(&export.cii).unwrap();
    assert!(back.warnings.iter().any(|w| w.code == "ciiRigidHydraulics"));
    assert!(matches!(back.network.edges[1].kind, EdgeKind::Valve { .. }));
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
    assert!(matches!(back.network.edges[1].kind, EdgeKind::Pipe { .. }));
}
