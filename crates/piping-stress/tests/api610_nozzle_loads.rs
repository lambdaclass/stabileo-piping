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
    // Compare all six signed global components, before the API frame rotation.
    let sets = &res.nozzle_load_sets;
    assert_eq!(sets.len(), 1);
    assert_eq!(sets[0].loads.len(), 4);
    assert!(r.ope_force_kn[2] > 0.0 && r.ope_moment_knm[0] > 0.0);
    for row in &sets[0].loads {
        assert_eq!(row.pump_edge_id, Some(1));
        let (f, m) = if row.operating {
            (r.ope_force_kn, r.ope_moment_knm)
        } else {
            (r.sus_force_kn, r.sus_moment_knm)
        };
        let l = row.load;
        for (actual, rxn) in [l.fx, l.fy, l.fz, l.mx, l.my, l.mz].into_iter().zip(f.into_iter().chain(m)) {
            let expected = if row.node_id == 1 { 0.0 } else { -rxn };
            assert!((actual - expected).abs() < 1e-7, "{row:?} vs {expected}");
        }
    }
    assert_eq!(reference.nozzle_load_sets[0].loads.len(), 2);
    let vessel = &reference.nozzle_load_sets[0].loads[0];
    assert_eq!(vessel.pump_edge_id, None);
    assert!(vessel.operating);
    assert_eq!(vessel.load.fz, -r.ope_force_kn[2]);
    assert_eq!(vessel.load.mx, -r.ope_moment_knm[0]);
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

/// API 610 12th ed. Annex F Example 1A geometry (Table F.1): an OH2 pump with a DN 250 end
/// suction at x = +267 mm and a DN 200 top discharge at (0, −311, +381) mm from the pump
/// centre C. Without `stressData.pumps` the check infers the shaft from the horizontal
/// suction pipe and C on its centreline below the discharge, which reproduces Table F.1 and
/// the faces of F.4.1.2.1 (end suction, top discharge), with a warning. With the pump
/// geometry given, the flange positions are measured from the given centre.
#[test]
fn pump_centre_and_shaft_follow_annex_f_example_1a() {
    use piping_ir::PumpGeometry;
    use piping_stress::api610::Api610Face;
    // Plant coordinates: C at (5, 2, 1), shaft along +X.
    let c = [5.0, 2.0, 1.0];
    let at = |d: [f64; 3]| [c[0] + d[0], c[1] + d[1], c[2] + d[2]];
    let suction = at([0.267, 0.0, 0.0]);
    let discharge = at([0.0, -0.311, 0.381]);
    let mut pump_edge = pump(1, 1, 2, 250);
    if let EdgeKind::Pump { suction_dn, discharge_dn, .. } = &mut pump_edge.kind {
        *suction_dn = Some(250);
        *discharge_dn = Some(200);
    }
    let build = || {
        network(
            vec![
                node(1, suction, SupportKind::Anchor),
                node(2, discharge, SupportKind::Anchor),
                node(3, [suction[0] + 2.0, suction[1], suction[2]], SupportKind::Anchor),
                node(4, [discharge[0], discharge[1], discharge[2] + 2.0], SupportKind::Anchor),
            ],
            vec![pump_edge.clone(), pipe(2, 1, 3, 250), pipe(3, 2, 4, 200)],
        )
    };

    let close = |a: [f64; 3], b: [f64; 3]| (0..3).all(|k| (a[k] - b[k]).abs() < 1e-9);
    let res = solve_stress(&build(), &StressOptions::default()).expect("pump solve");
    let check = &res.pump_checks[0];
    assert_eq!(check.nozzles[0].face, Api610Face::End);
    assert_eq!(check.nozzles[1].face, Api610Face::Top);
    let (ps, pd) = (check.nozzles[0].position, check.nozzles[1].position);
    let ok = close(ps, [0.267, 0.0, 0.0]) && close(pd, [0.0, -0.311, 0.381]);
    piping_vv::record_with(
        env!("CARGO_CRATE_NAME"),
        "inferred pump centre: flange positions vs API 610 Table F.1 (Example 1A), m",
        0.381,
        pd[2],
        "suction (0.267, 0, 0) and discharge (0, −0.311, 0.381) within 1e-9 m",
        ok,
    );
    assert!(ok, "suction {ps:?}, discharge {pd:?}");
    assert!(res.warnings.iter().any(|w| w.contains("shaft axis and centre are not given")), "{:?}", res.warnings);

    // Given geometry: C moved 0.1 m along the shaft, no inference warning.
    let mut net = build();
    net.stress_data.pumps.insert(
        1,
        PumpGeometry { center_m: Some([c[0] + 0.1, c[1], c[2]]), shaft_axis: Some([1.0, 0.0, 0.0]) },
    );
    let res = solve_stress(&net, &StressOptions::default()).expect("pump solve");
    let check = &res.pump_checks[0];
    assert!(close(check.nozzles[0].position, [0.167, 0.0, 0.0]), "{:?}", check.nozzles[0].position);
    assert!(close(check.nozzles[1].position, [-0.1, -0.311, 0.381]), "{:?}", check.nozzles[1].position);
    assert!(!res.warnings.iter().any(|w| w.contains("are not given") || w.contains("is not given")));
}

/// The pump also stands cold under the sustained loads alone (API 610 §6.5, "in the
/// worst-case combination"). The discharge runs 3 m along Y and rises 2 m to an anchor; at
/// 16 °C against 21 °C installed the riser contracts and lifts the elbow against the sag of
/// the weight, so the operating nozzle moment is below the sustained one. The check must
/// then report the sustained loads, which are those of the same line at ambient.
#[test]
fn sustained_nozzle_loads_govern_when_the_thermal_load_relieves_the_weight() {
    let layout = |temperature_c: f64| {
        let mut net = network(
            vec![
                node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
                node(2, [1.0, 0.0, 0.0], SupportKind::Anchor),
                node(3, [1.0, 3.0, 0.0], SupportKind::Free),
                node(4, [1.0, 3.0, 2.0], SupportKind::Anchor),
            ],
            vec![pump(1, 1, 2, 150), pipe(2, 2, 3, 150), pipe(3, 3, 4, 150)],
        );
        net.conditions[0].temperature_c = temperature_c;
        net
    };
    let cold = solve_stress(&layout(16.0), &StressOptions::default()).expect("cold service");
    let ambient = solve_stress(&layout(21.0), &StressOptions::default()).expect("ambient");

    let at_nozzle = cold.reactions.iter().find(|r| r.node_id == 2).expect("nozzle anchor");
    assert!(
        at_nozzle.ope_moment_knm[0].abs() < at_nozzle.sus_moment_knm[0].abs(),
        "test premise: the thermal load relieves the weight moment at the nozzle ({:?} vs {:?})",
        at_nozzle.ope_moment_knm,
        at_nozzle.sus_moment_knm
    );
    let (c, a) = (&cold.pump_checks[0], &ambient.pump_checks[0]);
    let (rc, ra) = (c.ratio.expect("cold ratio"), a.ratio.expect("ambient ratio"));
    assert!((rc - ra).abs() <= 1e-9 * ra, "cold service {rc} against the sustained loads {ra}");
    assert!(
        c.diagnostics.iter().any(|d| d.contains("sustained loads alone")),
        "{:?}",
        c.diagnostics
    );
}

#[test]
fn nozzle_sets_preserve_simultaneous_vectors_before_friction_and_condition_envelopes() {
    let mut net = network(
        vec![
            node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
            node(2, [1.0, 0.0, 0.0], SupportKind::Anchor),
            node(3, [1.0, 3.0, 0.0], SupportKind::Rest { friction: 0.3 }),
            node(4, [1.0, 6.0, 0.0], SupportKind::Anchor),
        ],
        vec![pump(1, 1, 2, 150), pipe(2, 2, 3, 150), pipe(3, 3, 4, 150)],
    );
    let mut hot = net.conditions[0].clone();
    hot.temperature_c = 175.0;
    hot.id = "HOT".into();
    net.conditions.push(hot);
    let opts = StressOptions { friction_envelope: true, ..Default::default() };
    let result = solve_stress(&net, &opts).unwrap();
    assert_eq!(result.nozzle_load_sets.len(), 4);
    let pump = &result.pump_checks[0];
    assert_eq!(pump.cases.len(), result.nozzle_load_sets.iter().map(|s| if s.split_support_state { 4 } else { 2 }).sum::<usize>());
    assert_eq!(pump.cases[0].table5, pump.table5);
    assert_eq!(pump.cases[0].condition_id, pump.condition_id.as_deref().unwrap());
    for (i, case) in result.nozzle_load_sets.iter().enumerate() {
        assert_eq!(case.condition_id, net.conditions[i / 2].id);
        assert_eq!(case.frictionless_repeat, i % 2 == 1);
        let mut single = net.clone();
        single.conditions = vec![net.conditions[i / 2].clone()];
        if case.frictionless_repeat {
            single.nodes[2].support = SupportKind::Rest { friction: 0.0 };
        }
        let single = solve_stress(&single, &StressOptions { friction_envelope: false, ..opts.clone() }).unwrap();
        assert_eq!(case.loads, single.nozzle_load_sets[0].loads);
        for mut expected in single.pump_checks[0].cases.clone() {
            expected.frictionless_repeat = case.frictionless_repeat;
            assert!(pump.cases.contains(&expected), "lost case {expected:?}");
        }
        assert!(case.loads.iter().any(|l| l.node_id == 4 && l.pump_edge_id.is_none()));
        assert!(case.loads.iter().any(|l| l.node_id == 2 && l.pump_edge_id == Some(1)));
    }
}

#[test]
fn vessel_keeps_both_sustained_and_operating_bases_when_a_rest_lifts() {
    use piping_stress::NozzleBasis::{Held, Installed};

    let mut net = network(
        vec![
            node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
            node(2, [1.0, 0.0, 0.0], SupportKind::Anchor),
            node(3, [1.0, 4.0, 0.0], SupportKind::Rest { friction: 0.0 }),
            node(5, [1.0, 4.0, -4.0], SupportKind::Free),
            node(4, [1.0, 4.5, -4.0], SupportKind::Anchor),
        ],
        vec![pump(1, 1, 2, 150), pipe(2, 2, 3, 150), pipe(3, 3, 5, 150), pipe(4, 5, 4, 150)],
    );
    net.conditions[0].temperature_c = 300.0;
    for auto_check_api610 in [true, false] {
        let opts = StressOptions { auto_check_api610, cold_spring_fraction: 0.0, ..Default::default() };
        let res = solve_stress(&net, &opts).unwrap();
        let set = &res.nozzle_load_sets[0];
        assert!(set.split_support_state);
        let rows: Vec<_> = set.loads.iter().filter(|l| l.node_id == 4).collect();
        assert_eq!(rows.len(), 4);
        let load = |operating, basis| {
            let l = rows.iter().find(|l| l.operating == operating && l.basis == basis).unwrap();
            assert_eq!(l.pump_edge_id, None);
            [l.load.fx, l.load.fy, l.load.fz, l.load.mx, l.load.my, l.load.mz]
        };
        let r = res.reactions.iter().find(|r| r.node_id == 4).unwrap();
        let opposite = |f: [f64; 3], m: [f64; 3]| [-f[0], -f[1], -f[2], -m[0], -m[1], -m[2]];
        let held = load(false, Held);
        let installed = load(false, Installed);
        assert_eq!(held, opposite(r.sus_held_force_kn.unwrap(), r.sus_held_moment_knm.unwrap()));
        assert_eq!(installed, opposite(r.sus_force_kn, r.sus_moment_knm));
        assert!(held[2].abs() > 3.0 * installed[2].abs());
        assert!(held[3].abs() > 5.0 * installed[3].abs());
        let ope = load(true, Held);
        assert_eq!(ope, opposite(r.ope_force_kn, r.ope_moment_knm));
        // The raw hot reaction is shared. Only the base used to scale the range changes.
        let alt = load(true, Installed);
        for i in 0..6 {
            let shift = (1.0 - r.reaction_modulus_ratio) * (installed[i] - held[i]);
            assert!((alt[i] - ope[i] - shift).abs() < 1e-9);
        }
    }
}
