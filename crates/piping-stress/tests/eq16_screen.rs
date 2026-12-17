//! ASME B31.3-2022 §319.4.1(c), eq. (16): D·y/(L − U)² ≤ K1 = 208 000·S_A/E_a, with S_A by
//! eq. (1a), for a line of uniform size between two anchors with no intermediate restraints.
//! The expected values are computed here from the printed equation; the material data (S,
//! thermal strain, E_a) come from the catalog.

use std::collections::BTreeMap;
use std::f64::consts::FRAC_PI_2;

use piping_ir::{
    lookup_pipe, EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingEdge, PipingNetwork,
    PipingNode, StressCase, SupportKind,
};
use piping_stress::screening::screen_eq16;
use piping_stress::StressOptions;

const T_OP: f64 = 150.0;
const T_INST: f64 = 21.0;
const CYCLES: u64 = 7_000;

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

fn pipe(id: usize, from: usize, to: usize, bend: Option<f64>) -> PipingEdge {
    PipingEdge {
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
            bend_radius_m: bend,
            insulation_thickness_m: 0.0,
            insulation_density_kg_m3: 0.0,
        },
        material: "a106".into(),
    }
}

/// Anchor (1) at the origin, `a` m along X to the corner (2), `b` m along Y to anchor (3).
/// Edge 2 runs from 3 to 2, against the walk, to check that its growth is oriented.
fn l_line(a: f64, b: f64, bend: Option<f64>) -> PipingNetwork {
    PipingNetwork {
        version: 1,
        name: "L".into(),
        install_temperature_c: T_INST,
        fluid: Fluid::water_20c(),
        materials: BTreeMap::from([("a106".to_string(), MaterialSpec::a106_gr_b())]),
        conditions: vec![OperatingCondition {
            id: "HOT".into(),
            name: "HOT".into(),
            temperature_c: T_OP,
            pressure_pa: 1.0e6,
            cycles: CYCLES,
        }],
        nodes: vec![
            node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
            node(2, [a, 0.0, 0.0], SupportKind::Free),
            node(3, [a, b, 0.0], SupportKind::Anchor),
        ],
        edges: vec![pipe(1, 1, 2, bend), pipe(2, 3, 2, None)],
        obstacles: vec![],
        stress_data: Default::default(),
    }
}

fn record(what: &str, want: f64, got: f64) {
    let ok = (got - want).abs() <= 1e-9 * want.abs();
    piping_vv::record(env!("CARGO_CRATE_NAME"), what, want, got, piping_vv::Tol::Rel(1e-9), ok);
    assert!(ok, "{what}: expected {want}, got {got}");
}

/// K1 = 208 000·S_A/E_a with S_A = f(1.25·S_c + 0.25·S_h), f = 20·N^−0.333 ≤ 1.2 (A106 B,
/// S_u ≤ 517 MPa, T ≤ 371 °C).
fn k1() -> f64 {
    let m = MaterialSpec::a106_gr_b();
    let wall = lookup_pipe(150, "40").unwrap().wall_m;
    let f = (20.0 * (CYCLES as f64).powf(-0.333)).min(1.2);
    let sa = f * (1.25 * m.allowable_mpa_for_wall(T_INST, wall).min(138.0) + 0.25 * m.allowable_mpa_for_wall(T_OP, wall).min(138.0));
    208_000.0 * sa / m.e_ambient()
}

fn by_hand(a: f64, b: f64, l: f64, extra_y: [f64; 3]) -> (f64, f64) {
    let eps = MaterialSpec::a106_gr_b().thermal_strain(T_INST, T_OP);
    let d_mm = lookup_pipe(150, "40").unwrap().od_m * 1000.0;
    let y = [eps * a - extra_y[0], eps * b - extra_y[1], -extra_y[2]];
    let y_mm = (y[0] * y[0] + y[1] * y[1] + y[2] * y[2]).sqrt() * 1000.0;
    let u = (a * a + b * b).sqrt();
    (y_mm, d_mm * y_mm / ((l - u) * (l - u)))
}

#[test]
fn an_l_line_is_screened_by_eq_16() {
    let (a, b) = (6.0, 4.0);
    let r = &screen_eq16(&l_line(a, b, None), &StressOptions::default()).unwrap()[0];
    assert!(r.not_applicable.is_empty(), "{:?}", r.not_applicable);
    let (y, lhs) = by_hand(a, b, a + b, [0.0; 3]);
    record("y of a 6 m × 4 m L at 150 °C (mm)", y, r.y_mm.unwrap());
    record("D·y/(L − U)² of a 6 m × 4 m L, (mm/m)²", lhs, r.lhs.unwrap());
    record("K1 = 208 000·S_A/E_a, (mm/m)²", k1(), r.k1.unwrap());
    assert_eq!(r.pass, Some(lhs <= k1()));

    // A long leg passes, a short one does not.
    let long = &screen_eq16(&l_line(12.0, 8.0, None), &StressOptions::default()).unwrap()[0];
    let short = &screen_eq16(&l_line(2.0, 0.6, None), &StressOptions::default()).unwrap()[0];
    assert_eq!(long.pass, Some(true), "{long:?}");
    assert_eq!(short.pass, Some(false), "{short:?}");
}

/// A bend of radius R at the corner shortens the developed length by 2R − R·π/2.
#[test]
fn a_bend_counts_as_its_arc_in_the_developed_length() {
    let (a, b, r) = (6.0, 4.0, 0.2286);
    let res = &screen_eq16(&l_line(a, b, Some(r)), &StressOptions::default()).unwrap()[0];
    let l = a + b - 2.0 * r + r * FRAC_PI_2;
    record("developed length of the L with a 9 in. bend (m)", l, res.developed_length_m.unwrap());
    let (_, lhs) = by_hand(a, b, l, [0.0; 3]);
    record("D·y/(L − U)² of the L with a bend, (mm/m)²", lhs, res.lhs.unwrap());
}

/// An anchor movement of the far anchor toward the growth reduces y.
#[test]
fn anchor_movements_enter_y() {
    let (a, b) = (6.0, 4.0);
    let mut net = l_line(a, b, None);
    let mv = [0.004, 0.0, 0.002];
    net.stress_data.cases.insert(
        "HOT".into(),
        StressCase {
            movements: BTreeMap::from([(3, [Some(mv[0]), Some(mv[1]), Some(mv[2]), None, None, None])]),
            ..Default::default()
        },
    );
    let r = &screen_eq16(&net, &StressOptions::default()).unwrap()[0];
    let (y, _) = by_hand(a, b, a + b, mv);
    record("y with a moving far anchor (mm)", y, r.y_mm.unwrap());
    net.nodes[2].imposed_displacement_m = Some(mv);
    net.stress_data.cases.get_mut("HOT").unwrap().movements.insert(3, [None; 6]);
    let fallback = screen_eq16(&net, &StressOptions::default()).unwrap();
    assert_eq!(fallback[0].y_mm, r.y_mm);
}

#[test]
fn the_screen_does_not_apply_outside_its_scope() {
    let opts = StressOptions::default();
    let mut rest = l_line(6.0, 4.0, None);
    rest.nodes[1].support = SupportKind::Rest { friction: 0.3 };
    let r = &screen_eq16(&rest, &opts).unwrap()[0];
    assert!(r.pass.is_none() && r.not_applicable.iter().any(|w| w.contains("intermediate restraints")), "{r:?}");

    // A node link restrains a free node.
    let mut net = l_line(6.0, 6.0, None);
    net.stress_data.node_links.push(piping_ir::NodeLink { a: 2, b: 1, dofs: [true, false, false, false, false, false] });
    let r = screen_eq16(&net, &StressOptions::default()).unwrap().remove(0);
    assert!(r.pass.is_none() && r.not_applicable.iter().any(|w| w.contains("intermediate restraints")), "{r:?}");

    let mut three = l_line(6.0, 4.0, None);
    three.nodes[1].support = SupportKind::Anchor;
    let r = &screen_eq16(&three, &opts).unwrap()[0];
    assert!(r.pass.is_none() && r.not_applicable.iter().any(|w| w.contains("3 anchor")), "{r:?}");

    let mut mixed = l_line(6.0, 4.0, None);
    if let EdgeKind::Pipe { dn, .. } = &mut mixed.edges[1].kind {
        *dn = 100;
    }
    let r = &screen_eq16(&mixed, &opts).unwrap()[0];
    assert!(r.pass.is_none() && r.not_applicable.iter().any(|w| w.contains("uniform size")), "{r:?}");
}

/// A straight run between anchors has L = U: no flexibility, so the screen fails.
#[test]
fn a_straight_run_between_anchors_fails() {
    let mut net = l_line(6.0, 4.0, None);
    net.nodes[2].position = [10.0, 0.0, 0.0];
    let r = &screen_eq16(&net, &StressOptions::default()).unwrap()[0];
    assert_eq!(r.pass, Some(false), "{r:?}");
    assert!(r.lhs.is_none() && r.cautions.iter().any(|c| c.contains("L = U")), "{r:?}");
}
