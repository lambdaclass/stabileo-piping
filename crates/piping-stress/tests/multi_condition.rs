//! Several operating conditions on one line: the displacement stress range between two
//! operating states, against the closed form for a straight line held between two anchors,
//! where S_E = Ea·|ε_i − ε_j| exactly.

use std::collections::BTreeMap;

use piping_ir::{
    EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingEdge,
    PipingNetwork, PipingNode, SupportKind,
};
use piping_stress::{solve_stress, StressOptions};

const INSTALL_C: f64 = 21.0;
const HOT_C: f64 = 200.0;
const COLD_C: f64 = -20.0;

fn condition(id: &str, temperature_c: f64) -> OperatingCondition {
    OperatingCondition {
        id: id.into(),
        name: id.into(),
        temperature_c,
        pressure_pa: 1_000_000.0,
        cycles: 7_000,
    }
}

fn node(id: usize, x: f64, support: SupportKind) -> PipingNode {
    PipingNode {
        id,
        name: None,
        position: [x, 0.0, 0.0],
        hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
        support,
        imposed_displacement_m: None,
        external_load_kn: None,
    }
}

/// DN150 line between two anchors, 10 m, with a free node at mid-span.
fn anchored_line(conditions: Vec<OperatingCondition>) -> PipingNetwork {
    let mut materials = BTreeMap::new();
    materials.insert("a106".into(), MaterialSpec::a106_gr_b());
    let pipe = |id, from, to| PipingEdge {
        hydraulic_data: Default::default(),
        id,
        name: None,
        from,
        to,
        kind: EdgeKind::Pipe {
            dn: 150,
            schedule: "40".into(),
            roughness_m: 4.5e-5,
            minor_loss_k: 0.0,
            bend_radius_m: None,
            insulation_thickness_m: 0.0,
            insulation_density_kg_m3: 0.0,
        },
        material: "a106".into(),
    };
    PipingNetwork {
        version: 1,
        name: "two-conditions".into(),
        install_temperature_c: INSTALL_C,
        fluid: Fluid::water_20c(),
        materials,
        conditions,
        nodes: vec![
            node(1, 0.0, SupportKind::Anchor),
            node(2, 5.0, SupportKind::Free),
            node(3, 10.0, SupportKind::Anchor),
        ],
        edges: vec![pipe(1, 1, 2), pipe(2, 2, 3)],
        stress_data: Default::default(),
        obstacles: vec![],
    }
}

/// With a hot and a cold operating condition the governing expansion range is the one between
/// the two operating states, not either of them against the installed state.
#[test]
fn expansion_range_between_hot_and_cold_operating_conditions_governs() {
    let mat = MaterialSpec::a106_gr_b();
    let ea = mat.e_ambient();
    let opts = StressOptions::default();

    let hot_only = solve_stress(&anchored_line(vec![condition("HOT", HOT_C)]), &opts).unwrap();
    let se_hot = hot_only.edges[0].se_mpa;
    let expected_hot = ea * mat.thermal_strain(INSTALL_C, HOT_C);
    piping_vv::record(
        env!("CARGO_CRATE_NAME"),
        "S_E HOT vs installed = Ea·|ε(HOT)|, MPa",
        expected_hot,
        se_hot,
        piping_vv::Tol::Rel(1e-5),
        (se_hot - expected_hot).abs() < 1e-5 * expected_hot,
    );
    assert!((se_hot - expected_hot).abs() < 1e-5 * expected_hot, "{se_hot} vs {expected_hot}");

    let both = anchored_line(vec![condition("HOT", HOT_C), condition("COLD", COLD_C)]);
    let res = solve_stress(&both, &opts).unwrap();
    let expected_range = ea * mat.thermal_strain(COLD_C, HOT_C);
    assert!(expected_range > 1.2 * expected_hot);
    for e in &res.edges {
        piping_vv::record(
            env!("CARGO_CRATE_NAME"),
            &format!("edge {} S_E HOT–COLD = Ea·|ε(HOT) − ε(COLD)|, MPa", e.edge_id),
            expected_range,
            e.se_mpa,
            piping_vv::Tol::Rel(1e-5),
            (e.se_mpa - expected_range).abs() < 1e-5 * expected_range,
        );
        assert!(
            (e.se_mpa - expected_range).abs() < 1e-5 * expected_range,
            "edge {}: S_E {:.2} MPa, expected the HOT–COLD range {:.2} MPa (HOT vs installed alone is {:.2})",
            e.edge_id,
            e.se_mpa,
            expected_range,
            expected_hot
        );
    }
    assert!(res.max_se_ratio > hot_only.max_se_ratio * 1.2);
    for e in &res.edges {
        let range = e.se_range.as_ref().expect("the governing range is named");
        assert_eq!(range.from_condition.as_deref(), Some("HOT"));
        assert_eq!(range.to_condition, "COLD");
    }
    // The certified bound covers the enveloped ratio, ranges between conditions included.
    let ub = res.certificate.max_ratio_upper_bound.expect("certified linear solves");
    assert!(ub >= res.max_ratio, "{ub} < {}", res.max_ratio);

    // A single condition reports no range and no per-condition reactions, as before.
    assert!(hot_only.edges.iter().all(|e| e.se_range.is_none()));
    assert!(hot_only.condition_reactions.is_empty());
}

/// The reactions of a condition that does not govern the stress are kept: the anchors push
/// the line one way when hot and the other way when cold.
#[test]
fn reactions_of_every_condition_are_kept() {
    let opts = StressOptions::default();
    let both = anchored_line(vec![condition("HOT", HOT_C), condition("COLD", COLD_C)]);
    let res = solve_stress(&both, &opts).unwrap();
    assert_eq!(res.governing_condition_id.as_deref(), Some("HOT"));
    let ids: Vec<_> = res.condition_reactions.iter().map(|c| c.condition_id.as_str()).collect();
    assert_eq!(ids, ["HOT", "COLD"]);

    for c in &res.condition_reactions {
        let alone = solve_stress(
            &anchored_line(vec![both.conditions.iter().find(|k| k.id == c.condition_id).unwrap().clone()]),
            &opts,
        )
        .unwrap();
        assert_eq!(c.reactions, alone.reactions, "condition {}", c.condition_id);
    }
    let fx = |id: &str| {
        let c = res.condition_reactions.iter().find(|c| c.condition_id == id).unwrap();
        c.reactions.iter().find(|r| r.node_id == 1).unwrap().ope_force_kn[0]
    };
    assert!(fx("HOT") > 0.0 && fx("COLD") < 0.0, "HOT {} kN, COLD {} kN", fx("HOT"), fx("COLD"));
    // The top-level reactions stay those of the governing condition.
    assert_eq!(res.reactions, res.condition_reactions[0].reactions);
}

/// Under the friction envelope each condition is solved twice; the range between conditions
/// is taken case by case and still covers each condition against the installed state.
#[test]
fn operating_range_under_friction_envelope() {
    let mut net = anchored_line(vec![condition("HOT", HOT_C), condition("COLD", COLD_C)]);
    net.nodes[1].support = SupportKind::Rest { friction: 0.3 };
    let opts = StressOptions {
        friction_envelope: true,
        ..StressOptions::default()
    };
    let res = solve_stress(&net, &opts).unwrap();
    assert!(res.friction_enveloped);
    let mat = MaterialSpec::a106_gr_b();
    let expected_range = mat.e_ambient() * mat.thermal_strain(COLD_C, HOT_C);
    for e in &res.edges {
        assert!(e.se_mpa >= 0.99 * expected_range, "edge {}: {} MPa", e.edge_id, e.se_mpa);
        assert!(e.se_range.as_ref().unwrap().from_condition.is_some());
    }
}

/// Each condition's own edge stresses and the range between the two conditions are kept
/// next to the envelope: the per-condition ones equal solving that condition alone, and the
/// range between them is the closed form Ea·|ε_hot − ε_cold|.
#[test]
fn per_condition_stresses_and_ranges_are_kept() {
    let opts = StressOptions::default();
    let both = anchored_line(vec![condition("HOT", HOT_C), condition("COLD", COLD_C)]);
    let res = solve_stress(&both, &opts).unwrap();

    let ids: Vec<_> = res.condition_stresses.iter().map(|c| c.condition_id.as_str()).collect();
    assert_eq!(ids, ["HOT", "COLD"]);
    for c in &res.condition_stresses {
        let cond = both.conditions.iter().find(|k| k.id == c.condition_id).unwrap().clone();
        let alone = solve_stress(&anchored_line(vec![cond]), &opts).unwrap();
        assert_eq!(c.edges, alone.edges, "condition {}", c.condition_id);
    }

    assert_eq!(res.condition_ranges.len(), 1);
    let range = &res.condition_ranges[0];
    assert_eq!((range.from_condition.as_str(), range.to_condition.as_str()), ("HOT", "COLD"));
    let mat = MaterialSpec::a106_gr_b();
    let expected = mat.e_ambient() * mat.thermal_strain(COLD_C, HOT_C);
    let edge_ids: Vec<_> = range.edges.iter().map(|e| e.edge_id).collect();
    assert_eq!(edge_ids, [1, 2]);
    for e in &range.edges {
        assert!((e.se_mpa - expected).abs() < 1e-5 * expected, "edge {}: {} vs {expected}", e.edge_id, e.se_mpa);
        assert!((e.se_ratio - e.se_mpa / e.sa_mpa).abs() < 1e-12);
        // The envelope takes this range, the largest one.
        let env = res.edges.iter().find(|x| x.edge_id == e.edge_id).unwrap();
        assert_eq!(env.se_mpa, e.se_mpa);
    }

    // A single condition reports neither.
    let hot_only = solve_stress(&anchored_line(vec![condition("HOT", HOT_C)]), &opts).unwrap();
    assert!(hot_only.condition_stresses.is_empty() && hot_only.condition_ranges.is_empty());
}

/// ASME B31.3 §302.3.5(d), eq. (1d): when the range varies, S_E is the greatest range (here
/// HOT–COLD) and its allowable takes f from N = N_E + Σ (S_i/S_E)³·N_i over the smaller
/// ranges (HOT and COLD against the installed state). On the line between anchors every range
/// is Ea·|Δε|, so r_i is the ratio of the thermal strains.
#[test]
fn greatest_range_takes_f_from_the_equivalent_cycles_of_eq_1d() {
    use piping_stress::b31j::cycle_factor_f;
    let opts = StressOptions::default();
    let mat = MaterialSpec::a106_gr_b();
    let res = solve_stress(&anchored_line(vec![condition("HOT", HOT_C), condition("COLD", COLD_C)]), &opts)
        .unwrap();

    let s_e = mat.thermal_strain(COLD_C, HOT_C).abs();
    let r_hot = mat.thermal_strain(INSTALL_C, HOT_C).abs() / s_e;
    let r_cold = mat.thermal_strain(INSTALL_C, COLD_C).abs() / s_e;
    let n_eq = 7_000.0 * (1.0 + r_hot.powi(3) + r_cold.powi(3));
    // A106 Gr. B (S_u 415 MPa) up to 200 °C: f_m = 1.2.
    let scale = cycle_factor_f(n_eq.ceil() as u64, 1.2) / cycle_factor_f(7_000, 1.2);
    assert!(scale < 0.95, "the smaller ranges must lower f: {scale}");

    let range = &res.condition_ranges[0];
    for e in &res.edges {
        let n = e.se_equivalent_cycles.expect("the smaller ranges raise N above N_E") as f64;
        let n_ok = (n - n_eq).abs() <= 1.0;
        piping_vv::record(
            env!("CARGO_CRATE_NAME"),
            &format!("edge {} N eq. (1d) = N_E + Σ r_i³·N_i, cycles", e.edge_id),
            n_eq,
            n,
            piping_vv::Tol::Abs(1.0),
            n_ok,
        );
        assert!(n_ok, "edge {}: N {n} vs {n_eq}", e.edge_id);

        let own = range.edges.iter().find(|x| x.edge_id == e.edge_id).unwrap();
        let expected_sa = own.sa_mpa * scale;
        let sa_ok = (e.sa_mpa - expected_sa).abs() < 1e-9 * expected_sa;
        piping_vv::record(
            env!("CARGO_CRATE_NAME"),
            &format!("edge {} S_A HOT–COLD with f(N eq. (1d)), MPa", e.edge_id),
            expected_sa,
            e.sa_mpa,
            piping_vv::Tol::Rel(1e-9),
            sa_ok,
        );
        assert!(sa_ok, "edge {}: S_A {} vs {expected_sa}", e.edge_id, e.sa_mpa);
        assert!((e.se_ratio - e.se_mpa / e.sa_mpa).abs() < 1e-12);
        assert_eq!(e.se_range.as_ref().unwrap().from_condition.as_deref(), Some("HOT"));
    }
    let ub = res.certificate.max_ratio_upper_bound.expect("certified linear solves");
    assert!(ub >= res.max_ratio, "{ub} < {}", res.max_ratio);

    // Few cycles: f stays at f_m for N_E and for N, so nothing changes.
    let few = |id: &str, t| OperatingCondition { cycles: 1_000, ..condition(id, t) };
    let res = solve_stress(&anchored_line(vec![few("HOT", HOT_C), few("COLD", COLD_C)]), &opts).unwrap();
    for e in &res.edges {
        assert_eq!(e.se_equivalent_cycles, None);
        let own = res.condition_ranges[0].edges.iter().find(|x| x.edge_id == e.edge_id).unwrap();
        assert_eq!(e.sa_mpa, own.sa_mpa);
    }
    // A single condition has a single range: N = N_E.
    let hot_only = solve_stress(&anchored_line(vec![condition("HOT", HOT_C)]), &opts).unwrap();
    assert!(hot_only.edges.iter().all(|e| e.se_equivalent_cycles.is_none()));
}

#[test]
fn range_coverage_requires_unique_pairs_and_every_run() {
    for cases in [vec![], vec![condition("ONE", 21.)]] {
        let net = anchored_line(cases);
        let single = solve_stress(&net, &StressOptions::default()).unwrap();
        assert!(single.ranges_verified() && single.ranges_verified_for(&net));
    }
    let net = anchored_line(vec![condition("A", 21.), condition("B", 22.), condition("C", 23.)]);
    let mut full = solve_stress(&net, &StressOptions::default()).unwrap();
    assert!(full.passed && full.ranges_verified());
    full.condition_ranges.reverse();
    full.condition_ranges[0].edges.reverse();
    assert!(full.ranges_verified());

    let mut other = net.clone();
    other.edges[0].id = 999;
    assert!(!full.ranges_verified_for(&other));
    other.edges[0].id = other.edges[1].id;
    assert!(!full.ranges_verified_for(&other));
    other = net.clone();
    other.edges.reverse();
    assert!(full.ranges_verified_for(&other));

    let broken = |edit: fn(&mut piping_stress::StressResult)| {
        let mut copy = full.clone();
        edit(&mut copy);
        assert!(!copy.ranges_verified());
    };
    broken(|r| r.condition_ranges[0].edges[0].sa_mpa = 0.);
    broken(|r| r.condition_ranges[0].edges[0].se_mpa = f64::NAN);
    broken(|r| r.condition_stresses[1].edges[0].sl_ratio = r.max_ratio + 0.1);
    broken(|r| {
        let edge = &mut r.condition_ranges[0].edges[0];
        edge.se_mpa = edge.sa_mpa * 2.;
        edge.se_ratio = 2.;
    });
    broken(|r| r.condition_ranges[0] = r.condition_ranges[1].clone());
    broken(|r| r.condition_ranges[0].from_condition = "UNKNOWN".into());
    broken(|r| {
        let pair = &mut r.condition_ranges[0];
        std::mem::swap(&mut pair.from_condition, &mut pair.to_condition);
    });
    broken(|r| { r.condition_ranges[0].edges.pop(); });
    broken(|r| {
        let rows = &mut r.condition_ranges[0].edges;
        rows[0].edge_id = rows[1].edge_id;
    });
    broken(|r| r.condition_ranges[0].edges[0].edge_id = 999);
    broken(|r| r.condition_stresses[0] = r.condition_stresses[1].clone());
    broken(|r| { r.condition_stresses[0].edges.pop(); });
    broken(|r| r.edges[0].edge_id = r.edges[1].edge_id);
    broken(|r| {
        r.condition_stresses.clear();
        r.condition_ranges.clear();
    });
}

#[test]
fn pressure_cycle_retains_the_numbers_but_requires_review() {
    let mut net = anchored_line(vec![condition("LOW", INSTALL_C), condition("HIGH", INSTALL_C)]);
    net.conditions[1].pressure_pa = 2_000_000.;
    let mut opts = StressOptions { enable_bourdon: true, ..Default::default() };
    let r = solve_stress(&net, &opts).unwrap();
    assert!(r.converged && r.max_ratio < 1. && !r.passed && !r.ranges_verified());
    assert!(r.condition_ranges[0].edges.iter().all(|e| e.se_mpa.abs() < 1e-8));

    // The two OPE axial reactions differ even though each OPE minus SUS is zero.
    // Restrained closed-end section, 1 MPa step, nu = 0.3.
    let pipe = piping_ir::lookup_pipe(150, "40").unwrap();
    let bore = pipe.od_m - 2. * pipe.wall_m;
    let expected_kn = 1000. * (1. - 2. * 0.3) * std::f64::consts::PI * bore.powi(2) / 4.;
    let rx = |i: usize| r.condition_reactions[i].reactions.iter()
        .find(|r| r.node_id == 1).unwrap().ope_force_kn[0];
    assert!(((rx(1) - rx(0)).abs() - expected_kn).abs() < 1e-7);
    opts.edge_pressures_pa = [(1, 1e6), (2, 1e6)].into_iter().collect();
    let matched = solve_stress(&net, &opts).unwrap();
    assert!(matched.passed && matched.ranges_verified());
    assert!(matched.condition_ranges[0].edges.iter().all(|e| e.pressure_change.is_none()));
    let mut saved = serde_json::to_value(&matched.condition_ranges[0]).unwrap();
    saved.as_object_mut().unwrap().remove("verified");
    let old: piping_stress::ConditionRangeStresses = serde_json::from_value(saved).unwrap();
    assert!(!old.verified);
    let mut incomplete = matched.clone();
    incomplete.condition_ranges.clear();
    assert!(!incomplete.ranges_verified());
    opts.edge_pressures_pa_by_condition.insert("LOW".into(), [(2, 0.)].into_iter().collect());
    let changed = solve_stress(&net, &opts).unwrap();
    assert!(!changed.passed && changed.warnings.iter().any(|w| w.contains("Pressure differs on E2")));
    let rows = &changed.condition_ranges[0].edges;
    assert!(rows[0].pressure_change.is_none());
    let p = rows[1].pressure_change.unwrap();
    assert_eq!((p.from_pa, p.to_pa, p.shared_hydraulic_pa), (0., 1e6, None));
}

#[test]
fn pressure_review_survives_friction_envelopes_and_lift_off() {
    let mut net = anchored_line(vec![condition("SEATED", INSTALL_C), condition("LIFT", INSTALL_C)]);
    net.nodes[1].support = SupportKind::Rest { friction: 0.3 };
    net.stress_data.cases.entry("LIFT".into()).or_default().loads.insert(2, [0., 0., 6., 0., 0., 0.]);
    net.conditions[1].pressure_pa = 1.2e6;
    let opts = StressOptions { friction_envelope: true, ..Default::default() };
    for _ in 0..2 {
        let r = solve_stress(&net, &opts).unwrap();
        assert!(r.converged && r.friction_enveloped && !r.passed && !r.ranges_verified());
        assert!(r.condition_ranges[0].edges.iter().any(|e| e.se_support_state.is_some()));
        net.conditions.reverse();
    }
}

#[test]
fn member_actions_keep_applied_torque_and_distributed_gravity_separate() {
    use piping_stress::diagrams::member_diagram;
    let mut line = anchored_line(vec![condition("REF", INSTALL_C)]);
    line.nodes.pop();
    line.edges.pop();
    line.nodes[1].external_load_kn = Some([0., 0., 0., 3., 0., 0.]);
    let diagram = member_diagram(&line, "REF", 1).unwrap();
    assert_eq!(diagram.cases.len(), 2);
    let member = &diagram.cases[0].members[0];
    assert_eq!(member.length_m, 5.);
    assert_eq!(member.cuts.len(), 6);
    let torque = &member.cuts["torsion"];
    assert!((torque[0][1].abs() - 3.).abs() < 1e-8);
    assert!(torque.iter().all(|p| (p[1] - torque[0][1]).abs() < 1e-8));
    let moment = &member.cuts["momentY"];
    assert!(moment[0][1].abs() > 0.1);
    assert!(moment.last().unwrap()[1].abs() < 1e-8);
    assert!((moment[10][1] - moment[0][1] / 4.).abs() < 1e-8);
    assert!(member_diagram(&line, "REF", 99).is_err());
    assert!(member_diagram(&line, "UNKNOWN", 1).is_err());
}

#[test]
fn modal_display_keeps_interior_stations_and_normalizes_translations() {
    use piping_stress::dynamics::{solve_modal_piping, ModalOptions};
    let line = anchored_line(vec![condition("REF", INSTALL_C)]);
    let result = solve_modal_piping(&line, &ModalOptions { num_modes: 3, ..Default::default() }).unwrap();
    let mesh = result.shape_mesh.unwrap();
    assert!(mesh.members.len() > line.edges.len());
    assert_eq!(mesh.shapes.len(), 3);
    for shape in mesh.shapes {
        assert_eq!(shape.len(), mesh.positions_m.len());
        let peak = shape.iter().map(|v| v[0].hypot(v[1]).hypot(v[2])).fold(0_f64, f64::max);
        assert!((peak - 1.).abs() < 1e-9);
        for (i, p) in mesh.positions_m.iter().enumerate() {
            if p[0] == 0. || p[0] == 10. {
                assert_eq!(shape[i], [0.; 3]);
            }
        }
    }
}

#[test]
fn stale_pressure_keys_cannot_silently_fall_back_to_nominal_pressure() {
    let mut net = anchored_line(vec![condition("HOT", HOT_C), condition("HOT", COLD_C)]);
    let mut opts = StressOptions::default();
    assert!(solve_stress(&net, &opts).unwrap_err().contains("Duplicate operating condition"));
    net.conditions[1].id = "COLD".into();
    opts.edge_pressures_pa_by_condition.insert("Cold".into(), [(1, 0.)].into());
    assert!(solve_stress(&net, &opts).unwrap_err().contains("unknown operating condition 'Cold'"));
    opts.edge_pressures_pa_by_condition.clear();
    opts.edge_pressures_pa.insert(99, 1e6);
    assert!(solve_stress(&net, &opts).unwrap_err().contains("unknown edge E99"));
    // The ambient condition is synthesized only for a model without explicit conditions.
    opts.edge_pressures_pa.clear();
    opts.edge_pressures_pa_by_condition.insert("DEFAULT".into(), [(1, 0.)].into());
    assert!(solve_stress(&net, &opts).is_err());
    net.conditions.clear();
    solve_stress(&net, &opts).unwrap();
}
