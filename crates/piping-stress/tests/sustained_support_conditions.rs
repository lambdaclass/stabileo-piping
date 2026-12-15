//! ASME B31.3-2022 §302.3.5(d), definition of S_L: "in systems where supports may be active in
//! some conditions and inactive in others, the maximum value of sustained stress, considering
//! all support conditions, shall be used". §320.1 points to Appendix S, Example 2 for the
//! support scenarios: Table S302.6.2 lists the installed (ambient) support scenario
//! (Sustained Condition 2) and the operating one (Sustained Condition 3).

use std::collections::BTreeMap;

use piping_ir::{
    EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingEdge,
    PipingNetwork, PipingNode, SupportKind,
};
use piping_stress::{solve_stress, StressOptions};

const REST_NODE: usize = 10;
/// The contact solve holds a seated rest with a penalty spring, the linear reference with a
/// rigid restraint: their sustained stresses differ by about 0.25%.
const TOL: f64 = 0.01;

fn node(id: usize, p: [f64; 3], support: SupportKind) -> PipingNode {
    PipingNode {
        id,
        name: None,
        position: p,
        hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
        support,
        imposed_displacement_m: None,
        external_load_kn: None,
    }
}

/// DN150 Sch 40 line: anchor at the origin, 12 m horizontal along X in 1 m pieces, then a
/// 4 m riser down to a second anchor. A rest at x = 9 m. Hot, the riser grows upward from its
/// anchor and lifts the horizontal run off the rest.
fn riser_line(rest: SupportKind) -> PipingNetwork {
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
    let mut nodes = Vec::new();
    for i in 0..=12 {
        let support = match i {
            0 => SupportKind::Anchor,
            9 => rest.clone(),
            _ => SupportKind::Free,
        };
        nodes.push(node(i + 1, [i as f64, 0.0, 0.0], support));
    }
    nodes.push(node(14, [12.0, 0.0, -2.0], SupportKind::Free));
    nodes.push(node(15, [12.0, 0.0, -4.0], SupportKind::Anchor));
    let edges = (1..=14).map(|i| pipe(i, i, i + 1)).collect();
    PipingNetwork {
        version: 1,
        name: "riser lifting a rest".into(),
        install_temperature_c: 21.0,
        fluid: Fluid::water_20c(),
        materials,
        conditions: vec![OperatingCondition {
            id: "HOT".into(),
            name: "HOT".into(),
            temperature_c: 250.0,
            pressure_pa: 1_000_000.0,
            cycles: 7_000,
        }],
        nodes,
        edges,
        obstacles: vec![],
        stress_data: Default::default(),
    }
}

fn contact() -> StressOptions {
    StressOptions { use_nonlinear_contact: true, ..StressOptions::default() }
}

/// The installed support state, all supports bilateral. Valid as a reference here because the
/// rest bears down under the sustained loads alone (checked below).
fn installed_reference() -> piping_stress::StressResult {
    let linear = StressOptions { use_nonlinear_contact: false, ..StressOptions::default() };
    solve_stress(&riser_line(SupportKind::Rest { friction: 0.0 }), &linear).unwrap()
}

fn rest_reaction(res: &piping_stress::StressResult) -> &piping_stress::SupportReactionResult {
    res.reactions.iter().find(|r| r.node_id == REST_NODE).unwrap()
}

/// The rest lifts off in operation. Holding that state into the sustained case gives the
/// higher S_L near the anchors, while over the rest itself the installed state, with the rest
/// seated, gives the higher S_L (22.2 against 16.8 MPa on edge 10). The reported S_L must be
/// the larger of the two on every edge.
#[test]
fn sustained_stress_is_the_maximum_over_installed_and_operating_support_states() {
    let res = solve_stress(&riser_line(SupportKind::Rest { friction: 0.0 }), &contact()).unwrap();
    assert!(res.converged, "{:?}", res.warnings);
    let installed = installed_reference();
    assert!(rest_reaction(&installed).sus_force_kn[2] > 1.0, "the rest bears when installed");
    assert_eq!(rest_reaction(&res).ope_force_kn[2], 0.0, "the rest lifts off in operation");

    for (e, i) in res.edges.iter().zip(&installed.edges) {
        assert_eq!(e.edge_id, i.edge_id);
        assert!(
            e.sl_mpa >= i.sl_mpa * (1.0 - TOL),
            "edge {}: S_L {:.3} MPa below the installed-state {:.3} MPa",
            e.edge_id,
            e.sl_mpa,
            i.sl_mpa
        );
        assert!((e.sl_ratio - e.sl_mpa / e.sh_mpa).abs() < 1e-12);
    }
    // Over the rest the installed state governs, at the anchor the held operating state.
    let edge = |id: usize| res.edges.iter().find(|e| e.edge_id == id).unwrap();
    let inst = |id: usize| installed.edges.iter().find(|e| e.edge_id == id).unwrap();
    piping_vv::record(
        env!("CARGO_CRATE_NAME"),
        "edge 10 (over the rest) S_L vs installed-state linear solve, MPa",
        inst(10).sl_mpa,
        edge(10).sl_mpa,
        piping_vv::Tol::Rel(TOL),
        (edge(10).sl_mpa - inst(10).sl_mpa).abs() < TOL * inst(10).sl_mpa,
    );
    assert!((edge(10).sl_mpa - inst(10).sl_mpa).abs() < TOL * inst(10).sl_mpa);
    assert!(edge(1).sl_mpa > 1.5 * inst(1).sl_mpa, "held state at the anchor");
    // A certified ratio bound, when given, covers the enveloped ratio.
    let ub = res.certificate.max_ratio_upper_bound.expect("certified contact solves");
    assert!(ub >= res.max_ratio, "{ub} < {}", res.max_ratio);
}

/// The governing support state is named per edge, and the sustained reactions of the held
/// operating state are reported next to the primary ones, of the installed state.
#[test]
fn governing_support_state_and_held_reactions_are_reported() {
    use piping_stress::SustainedSupportState::{Installed, Operating};
    let res = solve_stress(&riser_line(SupportKind::Rest { friction: 0.0 }), &contact()).unwrap();
    let state = |id: usize| res.edges.iter().find(|e| e.edge_id == id).unwrap().sl_support_state;
    assert_eq!(state(10), Some(Installed));
    assert_eq!(state(1), Some(Operating));

    let installed = installed_reference();
    let r = rest_reaction(&res);
    let held = r.sus_held_force_kn.expect("held reactions");
    assert_eq!(held[2], 0.0, "held operating state: the rest is inactive");
    let fz = r.sus_force_kn[2];
    let fz_ref = rest_reaction(&installed).sus_force_kn[2];
    piping_vv::record(
        env!("CARGO_CRATE_NAME"),
        "rest sustained F_z vs installed-state linear solve, kN",
        fz_ref,
        fz,
        piping_vv::Tol::Rel(TOL),
        (fz - fz_ref).abs() < TOL * fz_ref,
    );
    assert!((fz - fz_ref).abs() < TOL * fz_ref, "{fz} vs {fz_ref}");
    // The held reactions carry the whole weight, as the installed ones do.
    let held_of = |r: &piping_stress::SupportReactionResult| r.sus_held_force_kn.unwrap_or(r.sus_force_kn);
    let held_sum: f64 = res.reactions.iter().map(|r| held_of(r)[2]).sum();
    let inst_sum: f64 = res.reactions.iter().map(|r| r.sus_force_kn[2]).sum();
    assert!((held_sum - inst_sum).abs() < 1e-6 * held_sum, "{held_sum} vs {inst_sum}");
    assert!(res.warnings.iter().any(|w| w.contains("§302.3.5(d)")), "{:?}", res.warnings);
}

/// Without a support changing state (here the line stays at its installation temperature)
/// nothing changes: no second sustained state, no new fields.
#[test]
fn without_a_state_change_there_is_one_sustained_state() {
    let mut net = riser_line(SupportKind::Rest { friction: 0.0 });
    net.conditions[0].temperature_c = net.install_temperature_c;
    let res = solve_stress(&net, &contact()).unwrap();
    assert!(res.edges.iter().all(|e| e.sl_support_state.is_none()));
    assert!(res.reactions.iter().all(|r| r.sus_held_force_kn.is_none()));
    assert!(res.displacements.iter().all(|d| d.sus_held.is_none() && d.exp_held.is_none()));
    assert!(res.edges.iter().all(|e| e.se_support_state.is_none()));
    assert!(!res.warnings.iter().any(|w| w.contains("§302.3.5(d)")));
    let installed = installed_reference();
    for (e, i) in res.edges.iter().zip(&installed.edges) {
        piping_vv::record(
            env!("CARGO_CRATE_NAME"),
            &format!("edge {} S_L at install temperature vs installed-state linear solve, MPa", e.edge_id),
            i.sl_mpa,
            e.sl_mpa,
            piping_vv::Tol::Rel(TOL),
            (e.sl_mpa - i.sl_mpa).abs() < TOL * i.sl_mpa,
        );
        assert!((e.sl_mpa - i.sl_mpa).abs() < TOL * i.sl_mpa, "edge {}", e.edge_id);
    }
}

/// The envelope over several operating conditions and the friction envelope keep the
/// installed-state S_L.
#[test]
fn condition_and_friction_envelopes_keep_the_installed_state() {
    use piping_stress::SustainedSupportState::Installed;
    let installed = installed_reference();
    let inst10 = installed.edges.iter().find(|e| e.edge_id == 10).unwrap().sl_mpa;
    let edge10 = |res: &piping_stress::StressResult| {
        res.edges.iter().find(|e| e.edge_id == 10).unwrap().clone()
    };

    let mut two = riser_line(SupportKind::Rest { friction: 0.0 });
    let mut warm = two.conditions[0].clone();
    warm.id = "WARM".into();
    warm.name = "WARM".into();
    warm.temperature_c = 150.0;
    two.conditions.push(warm);
    let res = solve_stress(&two, &contact()).unwrap();
    assert_eq!(res.condition_reactions.len(), 2);
    let e = edge10(&res);
    assert!(e.sl_mpa >= inst10 * (1.0 - TOL), "{} < {inst10}", e.sl_mpa);
    assert_eq!(e.sl_support_state, Some(Installed));

    let opts = StressOptions { friction_envelope: true, ..contact() };
    let res = solve_stress(&riser_line(SupportKind::Rest { friction: 0.3 }), &opts).unwrap();
    assert!(res.friction_enveloped);
    let e = edge10(&res);
    assert!(e.sl_mpa >= inst10 * (1.0 - TOL), "{} < {inst10}", e.sl_mpa);
    assert_eq!(e.sl_support_state, Some(Installed));
    assert!(rest_reaction(&res).sus_held_force_kn.is_some());
    assert!(rest_reaction(&res).sus_force_kn[2] > 1.0, "installed state: the rest bears");
}

/// The primary sustained reactions are those of the installed state, as CAESAR II's sustained
/// case (Applications Guide, Tutorial A: "Installed (Sustained) Case"): the rest that lifts off
/// in operation carries its installed load. The held operating state is reported apart.
#[test]
fn primary_sustained_reactions_are_the_installed_state() {
    let res = solve_stress(&riser_line(SupportKind::Rest { friction: 0.0 }), &contact()).unwrap();
    let installed = installed_reference();
    for (r, i) in res.reactions.iter().zip(&installed.reactions) {
        assert_eq!(r.node_id, i.node_id);
        for k in 0..3 {
            let tol = TOL * i.sus_force_kn.iter().map(|v| v.abs()).fold(1.0, f64::max);
            piping_vv::record_with(
                env!("CARGO_CRATE_NAME"),
                &format!("node {} sustained F{k} vs installed-state linear solve, kN", r.node_id),
                i.sus_force_kn[k],
                r.sus_force_kn[k],
                "abs 1%·max(|F_installed|, 1 kN)",
                (r.sus_force_kn[k] - i.sus_force_kn[k]).abs() < tol,
            );
            assert!(
                (r.sus_force_kn[k] - i.sus_force_kn[k]).abs() < tol,
                "node {} F{k}: {} vs installed {}",
                r.node_id,
                r.sus_force_kn[k],
                i.sus_force_kn[k]
            );
        }
    }
    assert!(rest_reaction(&res).sus_force_kn[2] > 1.0, "the rest bears in the installed state");
}

/// Displacement stress range S_E of one straight edge at an anchor, from the anchor reactions:
/// eq. (17) with unit SIFs on the nominal section, `axis` the pipe axis (0 = X, 2 = Z).
fn anchor_se_mpa(ope: ([f64; 3], [f64; 3]), sus: ([f64; 3], [f64; 3]), axis: usize) -> f64 {
    let d = piping_ir::lookup_pipe(150, "40").unwrap();
    let df: Vec<f64> = (0..3).map(|i| ope.0[i] - sus.0[i]).collect();
    let dm: Vec<f64> = (0..3).map(|i| ope.1[i] - sus.1[i]).collect();
    let (b1, b2) = match axis {
        0 => (1, 2),
        _ => (0, 1),
    };
    let s_a = df[axis].abs() / d.area_metal_m2;
    let s_b = dm[b1].hypot(dm[b2]) / d.section_modulus_m3;
    let two_s_t = dm[axis].abs() / d.section_modulus_m3;
    (s_a + s_b).hypot(two_s_t) / 1000.0
}

/// S_E is the larger of the ranges against the installed and the held sustained states (the
/// first is CAESAR's EXP = OPE − SUS with SUS installed, the second the range in the operating
/// support configuration). At the riser anchor, where the rest that the installed state seats
/// carries part of the weight, the range against the installed state is the larger one.
#[test]
fn displacement_range_is_the_maximum_over_both_sustained_references() {
    let res = solve_stress(&riser_line(SupportKind::Rest { friction: 0.0 }), &contact()).unwrap();
    let installed = installed_reference();
    let node = |r: &piping_stress::StressResult, id: usize| {
        r.reactions.iter().find(|x| x.node_id == id).unwrap().clone()
    };
    let edge = |id: usize| res.edges.iter().find(|e| e.edge_id == id).unwrap();
    for (anchor, edge_id, axis) in [(1, 1, 0), (15, 14, 2)] {
        let r = node(&res, anchor);
        let i = node(&installed, anchor);
        let ope = (r.ope_force_kn, r.ope_moment_knm);
        let se_inst = anchor_se_mpa(ope, (i.sus_force_kn, i.sus_moment_knm), axis);
        let e = edge(edge_id);
        let held = (r.sus_held_force_kn.unwrap(), r.sus_held_moment_knm.unwrap());
        let se_held = anchor_se_mpa(ope, held, axis);
        println!(
            "anchor {anchor}: S_E edge {edge_id} = {:.3} MPa ({:?}); at the anchor vs installed {se_inst:.3}, vs held {se_held:.3}",
            e.se_mpa, e.se_support_state
        );
        assert!(e.se_mpa >= se_held * (1.0 - 1e-9), "edge {edge_id}: below the held range");
        assert!(
            e.se_mpa >= se_inst * (1.0 - TOL),
            "edge {edge_id}: S_E {:.3} MPa below the range against the installed state {se_inst:.3}",
            e.se_mpa
        );
    }
}

/// Every edge names the sustained state of its governing range, and where the range against
/// the installed state governs it is the larger: at the riser anchor (edge 14).
#[test]
fn governing_range_reference_is_reported() {
    use piping_stress::SustainedSupportState::Installed;
    let res = solve_stress(&riser_line(SupportKind::Rest { friction: 0.0 }), &contact()).unwrap();
    assert!(res.edges.iter().all(|e| e.se_support_state.is_some()));
    let e14 = res.edges.iter().find(|e| e.edge_id == 14).unwrap();
    assert_eq!(e14.se_support_state, Some(Installed));
    // The certified bound covers the range against either state.
    let ub = res.certificate.max_ratio_upper_bound.expect("certified contact solves");
    assert!(ub >= res.max_ratio, "{ub} < {}", res.max_ratio);
}

/// Between two operating conditions the range is taken with both sides held and with both
/// installed, and the larger kept: it is never below either matched pair, and with a support
/// changing state the envelope names the reference that governs.
#[test]
fn ranges_between_conditions_consider_both_sustained_references() {
    let mut two = riser_line(SupportKind::Rest { friction: 0.0 });
    let mut cold = two.conditions[0].clone();
    cold.id = "COLD".into();
    cold.name = "COLD".into();
    cold.temperature_c = -20.0;
    two.conditions.push(cold);
    let res = solve_stress(&two, &contact()).unwrap();
    let single = |id: &str| {
        let mut n = two.clone();
        n.conditions.retain(|c| c.id == id);
        solve_stress(&n, &contact()).unwrap()
    };
    let (hot, cold) = (single("HOT"), single("COLD"));
    for e in &res.edges {
        let h = hot.edges.iter().find(|x| x.edge_id == e.edge_id).unwrap();
        let c = cold.edges.iter().find(|x| x.edge_id == e.edge_id).unwrap();
        assert!(e.se_mpa >= h.se_mpa.max(c.se_mpa) * (1.0 - 1e-12), "edge {}", e.edge_id);
        assert!(e.se_support_state.is_some(), "edge {}", e.edge_id);
    }
    // At the riser anchor the HOT–COLD range with both sustained states installed governs
    // (the rest lifts off only in HOT, so COLD's installed state is its held one). Rebuilt
    // from the anchor reactions of each condition, both matched pairs stay below the edge.
    let e14 = res.edges.iter().find(|e| e.edge_id == 14).unwrap();
    let range = e14.se_range.as_ref().unwrap();
    assert_eq!((range.from_condition.as_deref(), range.to_condition.as_str()), (Some("HOT"), "COLD"));
    assert_eq!(e14.se_support_state, Some(piping_stress::SustainedSupportState::Installed));
    let at = |cond: &str| {
        let c = res.condition_reactions.iter().find(|c| c.condition_id == cond).unwrap();
        c.reactions.iter().find(|r| r.node_id == 15).unwrap().clone()
    };
    let (h, c) = (at("HOT"), at("COLD"));
    let pair = |sh: ([f64; 3], [f64; 3]), sc: ([f64; 3], [f64; 3])| {
        let dh = |i: usize, o: [f64; 3], s: [f64; 3]| o[i] - s[i];
        let f: [f64; 3] = std::array::from_fn(|i| dh(i, h.ope_force_kn, sh.0) - dh(i, c.ope_force_kn, sc.0));
        let m: [f64; 3] = std::array::from_fn(|i| dh(i, h.ope_moment_knm, sh.1) - dh(i, c.ope_moment_knm, sc.1));
        anchor_se_mpa((f, m), ([0.0; 3], [0.0; 3]), 2)
    };
    let held = |r: &piping_stress::SupportReactionResult| {
        (r.sus_held_force_kn.unwrap_or(r.sus_force_kn), r.sus_held_moment_knm.unwrap_or(r.sus_moment_knm))
    };
    let se_installed = pair((h.sus_force_kn, h.sus_moment_knm), (c.sus_force_kn, c.sus_moment_knm));
    let se_held = pair(held(&h), held(&c));
    println!("edge 14: S_E {:.3} MPa; at the anchor, installed pair {se_installed:.3}, held pair {se_held:.3}", e14.se_mpa);
    assert!(se_installed > se_held, "{se_installed} vs {se_held}");
    assert!(e14.se_mpa >= se_installed * (1.0 - TOL), "{} < {se_installed}", e14.se_mpa);
}

/// Nodal displacements of both sustained states: the installed one (rest seated) in `sus`,
/// the held operating one (rest inactive) in `sus_held`, with the range from each.
#[test]
fn displacements_of_both_sustained_states_are_reported() {
    let res = solve_stress(&riser_line(SupportKind::Rest { friction: 0.0 }), &contact()).unwrap();
    let installed = installed_reference();
    let at = |r: &piping_stress::StressResult, id: usize| {
        r.displacements.iter().find(|d| d.node_id == id).cloned().unwrap()
    };
    let d = at(&res, REST_NODE);
    let held = d.sus_held.expect("held sustained displacement at the rest");
    let ope = d.ope.translation_m[2];
    // Seated when installed (the contact penalty lets it settle by well under a millimetre,
    // as the bilateral reference does not), sagging below the rest with it inactive, lifted
    // off in operation.
    let inst_ref = at(&installed, REST_NODE).sus.translation_m[2];
    piping_vv::record(
        env!("CARGO_CRATE_NAME"),
        "rest node sustained u_z vs installed-state linear solve, m",
        inst_ref,
        d.sus.translation_m[2],
        piping_vv::Tol::Abs(1e-4),
        (d.sus.translation_m[2] - inst_ref).abs() < 1e-4,
    );
    assert!((d.sus.translation_m[2] - inst_ref).abs() < 1e-4, "{} vs {inst_ref}", d.sus.translation_m[2]);
    assert!(held.translation_m[2] < d.sus.translation_m[2] - 1e-4, "{held:?} vs {:?}", d.sus);
    assert!(ope > 0.0, "the rest lifts off: uz {ope}");
    let exp_held = d.exp_held.expect("range from the held state");
    for k in 0..3 {
        assert!((d.exp.translation_m[k] - (d.ope.translation_m[k] - d.sus.translation_m[k])).abs() < 1e-15);
        assert!((exp_held.translation_m[k] - (d.ope.translation_m[k] - held.translation_m[k])).abs() < 1e-15);
    }
    // Anchors do not move in any state.
    let anchor = at(&res, 1);
    assert_eq!(anchor.ope.translation_m, [0.0; 3]);
}

/// §302.3.6(a) adds S_L to the occasional stress, and §302.3.5(d) defines S_L as the maximum
/// over all support conditions. The occasional check takes it the same way: with a zero
/// occasional load its S_L equals the sustained check's on every edge, held operating state
/// included (edge 1, at the anchor), while a linear-only run keeps the installed state.
#[test]
fn occasional_check_takes_sustained_stress_over_both_support_states() {
    use piping_stress::occasional::{solve_occasional, OccasionalLoadCase, OccasionalStressResult};
    let net = riser_line(SupportKind::Rest { friction: 0.0 });
    let cond = net.conditions[0].clone();
    let zero = OccasionalLoadCase::seismic("zero", [0.0; 3]);
    let res = solve_stress(&net, &contact()).unwrap();
    let occ = solve_occasional(&net, &cond, &zero, &contact()).unwrap();
    for e in &res.edges {
        let o = occ.edges.iter().find(|o| o.edge_id == e.edge_id).unwrap();
        assert!(o.s_occ_mpa.abs() < 1e-9, "edge {}: S_occ {}", e.edge_id, o.s_occ_mpa);
        let ok = (o.sl_mpa - e.sl_mpa).abs() <= TOL * e.sl_mpa;
        if e.edge_id == 1 {
            piping_vv::record(
                env!("CARGO_CRATE_NAME"),
                "edge 1 occasional S_L (zero load) vs B31.3 sustained S_L over both support states, MPa",
                e.sl_mpa,
                o.sl_mpa,
                piping_vv::Tol::Rel(TOL),
                ok,
            );
        }
        assert!(ok, "edge {}: occasional S_L {:.3} vs sustained {:.3}", e.edge_id, o.sl_mpa, e.sl_mpa);
    }

    let linear = StressOptions { use_nonlinear_contact: false, ..StressOptions::default() };
    let occ_lin = solve_occasional(&net, &cond, &zero, &linear).unwrap();
    let installed = installed_reference();
    let sl = |r: &OccasionalStressResult, id: usize| {
        r.edges.iter().find(|o| o.edge_id == id).unwrap().sl_mpa
    };
    let inst1 = installed.edges.iter().find(|e| e.edge_id == 1).unwrap().sl_mpa;
    assert!((sl(&occ_lin, 1) - inst1).abs() < 1e-9 * inst1);
    assert!(sl(&occ, 1) > 1.5 * sl(&occ_lin, 1), "held state at the anchor");
}

/// §302.3.5(d), S_L of eq. (1b): "the maximum value of sustained stress, considering all support
/// conditions". A hot condition lifts the run off the rest and raises S_L; the allowable S_A of
/// the warm conditions, and of the range between them, takes that S_L too, while each
/// condition's own S_L check (§302.3.5(c), against its S_h) stays its own.
#[test]
fn allowable_range_takes_the_sustained_stress_of_every_support_condition() {
    let cond = |id: &str, t: f64| OperatingCondition {
        id: id.into(),
        name: id.into(),
        temperature_c: t,
        pressure_pa: 1_000_000.0,
        cycles: 7_000,
    };
    let solve = |conds: Vec<OperatingCondition>| {
        let mut net = riser_line(SupportKind::Rest { friction: 0.0 });
        net.conditions = conds;
        solve_stress(&net, &contact()).unwrap()
    };
    let w1 = solve(vec![cond("W1", 40.0)]);
    let warm = solve(vec![cond("W1", 40.0), cond("W2", 60.0)]);
    let all = solve(vec![cond("W1", 40.0), cond("W2", 60.0), cond("HOT", 250.0)]);

    let in_cond = |r: &piping_stress::StressResult, c: &str, e: usize| {
        let cs = r.condition_stresses.iter().find(|cs| cs.condition_id == c).unwrap();
        let e = cs.edges.iter().find(|x| x.edge_id == e).unwrap();
        (e.sl_mpa, e.sa_mpa)
    };
    let in_range = |r: &piping_stress::StressResult, from: &str, to: &str, e: usize| {
        let cr = r
            .condition_ranges
            .iter()
            .find(|cr| cr.from_condition == from && cr.to_condition == to)
            .unwrap();
        cr.edges.iter().find(|x| x.edge_id == e).unwrap().sa_mpa
    };

    // Hot, the run next to the first anchor carries the span the rest no longer holds.
    assert!(in_cond(&all, "HOT", 1).0 > 1.5 * in_cond(&all, "W1", 1).0);
    for edge in w1.edges.iter().map(|e| e.edge_id) {
        // Without a support changing state, the warm conditions share one S_L.
        let sa_single = w1.edges.iter().find(|e| e.edge_id == edge).unwrap().sa_mpa;
        assert!((in_cond(&warm, "W1", edge).1 - sa_single).abs() < 1e-6 * sa_single, "E{edge}");
        // A further condition never raises an allowable, and the S_L check stays per condition.
        for c in ["W1", "W2"] {
            let (sl_warm, sa_warm) = in_cond(&warm, c, edge);
            let (sl_all, sa_all) = in_cond(&all, c, edge);
            assert!(sa_all <= sa_warm + 1e-9, "{c} E{edge}: {sa_all} > {sa_warm}");
            assert!((sl_all - sl_warm).abs() < 1e-9 * sl_warm.max(1.0), "{c} E{edge}");
        }
        assert!(in_range(&all, "W1", "W2", edge) <= in_range(&warm, "W1", "W2", edge) + 1e-9);
    }
    // On the run next to the anchor the warm allowables lose about 20 MPa.
    assert!(in_cond(&warm, "W1", 1).1 - in_cond(&all, "W1", 1).1 > 15.0);
    assert!(in_range(&warm, "W1", "W2", 1) - in_range(&all, "W1", "W2", 1) > 15.0);
    // The result names the S_L behind each S_A: the hot condition's, with the supports held
    // where they are in operation, on the run next to the anchor.
    let warm_edge = |r: &piping_stress::StressResult| {
        let cs = r.condition_stresses.iter().find(|cs| cs.condition_id == "W1").unwrap();
        cs.edges.iter().find(|x| x.edge_id == 1).unwrap().clone()
    };
    let (own, shared) = (warm_edge(&warm), warm_edge(&all));
    let (own_sl, shared_sl) = (own.sa_sustained.unwrap(), shared.sa_sustained.unwrap());
    assert_eq!(shared_sl.condition_id, "HOT");
    assert_eq!(shared_sl.support_state, Some(piping_stress::SustainedSupportState::Operating));
    assert_ne!(own_sl.condition_id, "HOT");
    // Eq. (1b): S_A = f (1.25 (S_c + S_h) - S_L), here with the same S_c and S_h, and f of
    // eq. (1c) at 7000 cycles.
    let f = 20.0 * 7_000.0_f64.powf(-0.333);
    let dsa = own.sa_mpa - shared.sa_mpa;
    let dsl = shared_sl.sl_mpa - own_sl.sl_mpa;
    assert!((dsa - f * dsl).abs() < 1e-6 * dsl, "S_A drops {dsa}, f S_L rises {}", f * dsl);
    for cr in &all.condition_ranges {
        let e = cr.edges.iter().find(|x| x.edge_id == 1).unwrap();
        assert_eq!(e.sa_sustained.as_ref().unwrap().condition_id, "HOT");
    }
    // Eq. (1a) takes no credit.
    let mut net = riser_line(SupportKind::Rest { friction: 0.0 });
    net.conditions = vec![cond("W1", 40.0)];
    let eq1a = StressOptions { allowable_range_equation: piping_stress::AllowableRangeEquation::Eq1a, ..contact() };
    assert!(solve_stress(&net, &eq1a).unwrap().edges.iter().all(|e| e.sa_sustained.is_none()));
    // The certified ratio bound still covers the ratio with the lower allowables.
    for e in &all.edges {
        let ub = e.governing_ratio_upper_bound.expect("certified bound");
        assert!(ub >= e.governing_ratio, "E{}: {ub} < {}", e.edge_id, e.governing_ratio);
    }
}

/// §319.2.3(b): the displacement stress range is between two positions of the line, each with
/// its sustained loads. When a support lifts off in one condition and not in the other, the
/// range between them must keep the movement of the lift-off: the B31J S_E of eq. (17) is a norm
/// of the force range, so at every end the range between W1 and HOT is at least HOT's range
/// from the installed state less W1's, and so per edge.
#[test]
fn range_between_conditions_keeps_the_movement_of_a_lift_off() {
    let cond = |id: &str, t: f64| OperatingCondition {
        id: id.into(),
        name: id.into(),
        temperature_c: t,
        pressure_pa: 1_000_000.0,
        cycles: 7_000,
    };
    let mut net = riser_line(SupportKind::Rest { friction: 0.0 });
    net.conditions = vec![cond("W1", 40.0), cond("HOT", 250.0)];
    let r = solve_stress(&net, &contact()).unwrap();

    let se = |c: &str, e: usize| {
        let cs = r.condition_stresses.iter().find(|cs| cs.condition_id == c).unwrap();
        cs.edges.iter().find(|x| x.edge_id == e).unwrap().se_mpa
    };
    let range = r
        .condition_ranges
        .iter()
        .find(|cr| cr.from_condition == "W1" && cr.to_condition == "HOT")
        .unwrap();
    // The rest lifts off in HOT only.
    let hot = r.condition_stresses.iter().find(|cs| cs.condition_id == "HOT").unwrap();
    assert!(hot.edges.iter().any(|e| e.sl_support_state.is_some()));
    for e in &range.edges {
        let floor = se("HOT", e.edge_id) - se("W1", e.edge_id);
        assert!(
            e.se_mpa >= floor - 1e-9 * se("HOT", e.edge_id),
            "E{}: range {} below HOT {} less W1 {}",
            e.edge_id,
            e.se_mpa,
            se("HOT", e.edge_id),
            se("W1", e.edge_id)
        );
    }
    // Where the riser takes the growth, the range is most of HOT's own.
    assert!(range.edges.iter().find(|e| e.edge_id == 14).unwrap().se_mpa > 0.8 * se("HOT", 14));
}

/// ASME B31.4-2012 §401.3: "the most critical combination of sustained, occasional,
/// construction, and transient loads that can be expected to occur shall be considered". Over
/// the rest the installed state governs the sustained longitudinal stress (the B31.3 S_L of
/// edge 10 above), at the anchor the held state. The B31.4 check takes both; B31.8-2014 §833
/// has no such clause for onshore piping and keeps the held state.
#[test]
fn b31_4_sustained_stress_takes_both_support_states() {
    use piping_stress::pipeline_codes::{PipelineCheckOptions, PipelineCode};
    let with_code = |opts: StressOptions, code: PipelineCode| StressOptions {
        pipeline_code: Some(PipelineCheckOptions::new(code)),
        ..opts
    };
    let sustained = |res: &piping_stress::StressResult, id: usize| {
        res.pipeline
            .as_ref()
            .expect("pipeline result")
            .edges
            .iter()
            .find(|e| e.edge_id == id)
            .expect("edge")
            .sustained_longitudinal_mpa
    };
    let net = riser_line(SupportKind::Rest { friction: 0.0 });
    let linear = StressOptions { use_nonlinear_contact: false, ..StressOptions::default() };
    let b31_4 = solve_stress(&net, &with_code(contact(), PipelineCode::B31_4)).unwrap();
    let installed = solve_stress(&net, &with_code(linear, PipelineCode::B31_4)).unwrap();
    let held = solve_stress(
        &riser_line(SupportKind::Free),
        &with_code(StressOptions { use_nonlinear_contact: false, ..StressOptions::default() }, PipelineCode::B31_4),
    )
    .unwrap();
    assert!(
        sustained(&installed, 10) > 1.2 * sustained(&held, 10),
        "test premise: over the rest the installed state governs ({} vs {})",
        sustained(&installed, 10),
        sustained(&held, 10)
    );
    let (got, want) = (sustained(&b31_4, 10), sustained(&installed, 10));
    assert!((got - want).abs() < TOL * want, "B31.4 edge 10: {got} MPa, installed state {want}");
    let (got, want) = (sustained(&b31_4, 1), sustained(&held, 1));
    assert!((got - want).abs() < TOL * want, "B31.4 edge 1: {got} MPa, held state {want}");

    let b31_8 = solve_stress(
        &net,
        &with_code(contact(), PipelineCode::B31_8 { location_class: Default::default() }),
    )
    .unwrap();
    let b31_8_held = solve_stress(
        &riser_line(SupportKind::Free),
        &with_code(
            StressOptions { use_nonlinear_contact: false, ..StressOptions::default() },
            PipelineCode::B31_8 { location_class: Default::default() },
        ),
    )
    .unwrap();
    let (got, want) = (sustained(&b31_8, 10), sustained(&b31_8_held, 10));
    assert!((got - want).abs() < TOL * want, "B31.8 keeps the held state: {got} MPa against {want}");
}
