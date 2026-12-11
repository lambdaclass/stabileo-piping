//! API 610 nozzle loads must be the loads the piping imposes on each nozzle.

use std::collections::BTreeMap;

use piping_ir::{
    EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingEdge,
    PipingNetwork, PipingNode, PumpCurve, SupportKind,
};
use piping_stress::{solve_stress, StressOptions};

fn node(id: usize, pos: [f64; 3], support: SupportKind) -> PipingNode {
    PipingNode {
        id,
        name: Some(format!("N{id}")),
        position: pos,
        hydraulic: if id == 1 {
            HydraulicNodeKind::Reservoir { total_head_m: 30.0 }
        } else {
            HydraulicNodeKind::Junction { demand_m3_s: 0.0 }
        },
        support,
        imposed_displacement_m: None,
        external_load_kn: None,
    }
}

fn pipe(id: usize, from: usize, to: usize, dn: u32) -> PipingEdge {
    PipingEdge {
        hydraulic_data: Default::default(),
        id,
        name: Some(format!("P{id}")),
        from,
        to,
        kind: EdgeKind::Pipe {
            dn,
            schedule: "40".into(),
            roughness_m: 4.5e-5,
            minor_loss_k: 0.0,
            bend_radius_m: None,
            insulation_thickness_m: 0.0,
            insulation_density_kg_m3: 0.0,
        },
        material: "a106".into(),
    }
}

fn pump(id: usize, from: usize, to: usize, dn: u32) -> PipingEdge {
    PipingEdge {
        hydraulic_data: Default::default(),
        id,
        name: Some("P-101".into()),
        from,
        to,
        kind: EdgeKind::Pump {
            curve: PumpCurve {
                shutoff_head_m: 60.0,
                design_flow_m3_s: 0.02,
                design_head_m: 45.0,
                npsh_required_m: 3.0,
            },
            dn,
            schedule: "40".into(),
            suction_dn: None,
            discharge_dn: None,
        },
        material: "a106".into(),
    }
}

fn network(nodes: Vec<PipingNode>, edges: Vec<PipingEdge>) -> PipingNetwork {
    let mut materials = BTreeMap::new();
    materials.insert("a106".into(), MaterialSpec::a106_gr_b());
    PipingNetwork {
        version: 1,
        name: "api610-nozzle-loads".into(),
        install_temperature_c: 21.0,
        fluid: Fluid::water_20c(),
        materials,
        // Ambient, unpressurised: the only load is weight.
        conditions: vec![OperatingCondition {
            id: "OPE1".into(),
            name: "Ambient".into(),
            temperature_c: 21.0,
            pressure_pa: 0.0,
            cycles: 7_000,
        }],
        nodes,
        edges,
        stress_data: Default::default(),
        obstacles: vec![],
    }
}

fn norm(v: [f64; 3]) -> f64 {
    (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt()
}

/// Pump between two anchored nozzles; the discharge carries a 3 m horizontal
/// cantilever and the suction carries nothing. The pump body's own weight is
/// carried by its anchors and must not appear in either nozzle load: the suction
/// load is zero and the discharge load equals the anchor reaction of the same
/// cantilever without the pump.
#[test]
fn nozzle_loads_exclude_pump_side_weight() {
    let with_pump = network(
        vec![
            node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
            node(2, [1.0, 0.0, 0.0], SupportKind::Anchor),
            node(3, [1.0, 3.0, 0.0], SupportKind::Free),
        ],
        vec![pump(1, 1, 2, 150), pipe(2, 2, 3, 150)],
    );
    let res = solve_stress(&with_pump, &StressOptions::default()).expect("pump solve");
    let check = &res.pump_checks[0];
    let suction = &check.nozzles[0];
    let discharge = &check.nozzles[1];

    let cantilever = network(
        vec![
            node(1, [1.0, 0.0, 0.0], SupportKind::Anchor),
            node(3, [1.0, 3.0, 0.0], SupportKind::Free),
        ],
        vec![pipe(2, 1, 3, 150)],
    );
    let reference = solve_stress(&cantilever, &StressOptions::default()).expect("cantilever");
    let r = reference
        .reactions
        .iter()
        .find(|r| r.node_id == 1)
        .expect("anchor reaction");
    let f_ref_n = norm(r.ope_force_kn) * 1000.0;
    let m_ref_nm = norm(r.ope_moment_knm) * 1000.0;
    assert!(f_ref_n > 100.0, "test premise: the cantilever has weight ({f_ref_n} N)");

    // The suction carries no piping: reference zero, band 1e-6 of the discharge reference.
    piping_vv::record_with(
        env!("CARGO_CRATE_NAME"),
        "suction nozzle resultant force, no piping attached, N",
        0.0,
        suction.applied.fr,
        "abs 1e-6·F_ref (discharge reference)",
        suction.applied.fr < 1e-6 * f_ref_n,
    );
    piping_vv::record_with(
        env!("CARGO_CRATE_NAME"),
        "suction nozzle resultant moment, no piping attached, N·m",
        0.0,
        suction.applied.mr,
        "abs 1e-6·M_ref (discharge reference)",
        suction.applied.mr < 1e-6 * m_ref_nm,
    );
    piping_vv::record(
        env!("CARGO_CRATE_NAME"),
        "discharge nozzle resultant force vs anchored-cantilever reaction, N",
        f_ref_n,
        discharge.applied.fr,
        piping_vv::Tol::Rel(1e-6),
        (discharge.applied.fr - f_ref_n).abs() < 1e-6 * f_ref_n,
    );
    piping_vv::record(
        env!("CARGO_CRATE_NAME"),
        "discharge nozzle resultant moment vs anchored-cantilever reaction, N·m",
        m_ref_nm,
        discharge.applied.mr,
        piping_vv::Tol::Rel(1e-6),
        (discharge.applied.mr - m_ref_nm).abs() < 1e-6 * m_ref_nm,
    );

    assert!(
        suction.applied.fr < 1e-6 * f_ref_n && suction.applied.mr < 1e-6 * m_ref_nm,
        "suction carries no piping but reports F = {} N, M = {} N·m",
        suction.applied.fr,
        suction.applied.mr
    );
    assert!(
        (discharge.applied.fr - f_ref_n).abs() < 1e-6 * f_ref_n,
        "discharge F = {} N, piping-side reference {f_ref_n} N",
        discharge.applied.fr
    );
    assert!(
        (discharge.applied.mr - m_ref_nm).abs() < 1e-6 * m_ref_nm,
        "discharge M = {} N·m, piping-side reference {m_ref_nm} N·m",
        discharge.applied.mr
    );
}

/// Suction and discharge can be different sizes and Table 5 depends on size: each
/// nozzle is checked at its own DN. A model that omits the nozzle sizes keeps the
/// pump's `dn` for both.
#[test]
fn each_nozzle_is_checked_at_its_own_dn() {
    let kind: EdgeKind = serde_json::from_value(serde_json::json!({
        "kind": "pump",
        "curve": {
            "shutoffHeadM": 60.0,
            "designFlowM3S": 0.02,
            "designHeadM": 45.0,
            "npshRequiredM": 3.0
        },
        "dn": 150,
        "schedule": "40",
        "suction_dn": 200,
        "discharge_dn": 100
    }))
    .expect("pump with nozzle sizes");
    let mut pump_edge = pump(1, 1, 2, 150);
    pump_edge.kind = kind;
    let net = network(
        vec![
            node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
            node(2, [1.0, 0.0, 0.0], SupportKind::Anchor),
            node(3, [1.0, 3.0, 0.0], SupportKind::Free),
        ],
        vec![pump_edge, pipe(2, 2, 3, 100)],
    );
    let res = solve_stress(&net, &StressOptions::default()).expect("pump solve");
    let check = &res.pump_checks[0];
    assert_eq!(check.nozzles[0].dn, 200, "suction DN");
    assert_eq!(check.nozzles[1].dn, 100, "discharge DN");

    // Backward compatible: without nozzle sizes both nozzles use the pump's `dn`.
    let net = network(
        vec![
            node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
            node(2, [1.0, 0.0, 0.0], SupportKind::Anchor),
        ],
        vec![pump(1, 1, 2, 150)],
    );
    let res = solve_stress(&net, &StressOptions::default()).expect("pump solve");
    let check = &res.pump_checks[0];
    assert_eq!(check.nozzles[0].dn, 150);
    assert_eq!(check.nozzles[1].dn, 150);
    assert!(!res.warnings.iter().any(|w| w.contains("API 610 pump")));

    // Without nozzle sizes, a pipe of another size at a flange is flagged.
    let net = network(
        vec![
            node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
            node(2, [1.0, 0.0, 0.0], SupportKind::Anchor),
            node(3, [1.0, 3.0, 0.0], SupportKind::Free),
        ],
        vec![pump(1, 1, 2, 150), pipe(2, 2, 3, 100)],
    );
    let res = solve_stress(&net, &StressOptions::default()).expect("pump solve");
    assert!(
        res.warnings
            .iter()
            .any(|w| w.contains("discharge nozzle checked at DN 150") && w.contains("DN 100")),
        "warnings: {:?}",
        res.warnings
    );
}
