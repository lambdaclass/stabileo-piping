//! Miter bends as elements: ASME B31J-2017 Table 1-1 items 1.2 (closely spaced,
//! s < r2(1 + tan θ)) and 1.3 (widely spaced and single miters, Note (5)), with the Note (4)
//! pressure division, and the ASME B31.3-2022 §304.2.3 pressure design: eqs. (4a), (4b) for
//! multiple miters (θ ≤ 22.5°), (4a) or (4c) for a single miter, and the eq. (5) minimum
//! effective radius. Every expected value is computed here from the printed formulas, not
//! from the library.

use std::collections::BTreeMap;
use std::f64::consts::FRAC_PI_2;

use piping_ir::{
    lookup_pipe, EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, MiterBend, OperatingCondition, PipingEdge,
    PipingNetwork, PipingNode, SupportKind,
};
use piping_stress::flanges::MiterPressureEquation;
use piping_stress::{solve_stress, SifSource, StressOptions, StressResult};

const DN: u32 = 300;
const SCH: &str = "40";
const T_C: f64 = 150.0;
const BEND_EDGE: usize = 1;
const LEG: f64 = 3.0;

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
            dn: DN,
            schedule: SCH.into(),
            roughness_m: 4.5e-5,
            minor_loss_k: 0.0,
            bend_radius_m: bend,
            insulation_thickness_m: 0.0,
            insulation_density_kg_m3: 0.0,
        },
        material: "a106".into(),
    }
}

/// Anchor (1) – 3 m along X – corner (2) – 3 m at `deflection` from X in the XY plane –
/// anchor (3). Edge 1 carries the bend (radius `r1`) and, with `joints`, the miter.
fn corner(deflection: f64, r1: f64, joints: Option<u32>, pressure_pa: f64) -> PipingNetwork {
    let mut net = PipingNetwork {
        version: 1,
        name: "miter corner".into(),
        install_temperature_c: 21.0,
        fluid: Fluid::water_20c(),
        materials: BTreeMap::from([("a106".to_string(), MaterialSpec::a106_gr_b())]),
        conditions: vec![OperatingCondition {
            id: "HOT".into(),
            name: "HOT".into(),
            temperature_c: T_C,
            pressure_pa,
            cycles: 7_000,
        }],
        nodes: vec![
            node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
            node(2, [LEG, 0.0, 0.0], SupportKind::Free),
            node(3, [LEG + LEG * deflection.cos(), LEG * deflection.sin(), 0.0], SupportKind::Anchor),
        ],
        edges: vec![pipe(BEND_EDGE, 1, 2, Some(r1)), pipe(2, 2, 3, None)],
        obstacles: vec![],
        stress_data: Default::default(),
    };
    if let Some(joints) = joints {
        net.stress_data.miter_bends.insert(BEND_EDGE, MiterBend { joints });
    }
    net
}

fn linear() -> StressOptions {
    StressOptions { use_nonlinear_contact: false, ..StressOptions::default() }
}

fn bend_edge(res: &StressResult) -> &piping_stress::EdgeStressResult {
    res.edges.iter().find(|e| e.edge_id == BEND_EDGE).unwrap()
}

fn record(what: &str, want: f64, got: f64, rel: f64) {
    let ok = (got - want).abs() <= rel * want.abs();
    piping_vv::record(env!("CARGO_CRATE_NAME"), what, want, got, piping_vv::Tol::Rel(rel), ok);
    assert!(ok, "{what}: expected {want}, got {got}");
}

struct Pipe {
    d: f64,
    t: f64,
    r2: f64,
}

fn dims() -> Pipe {
    let p = lookup_pipe(DN, SCH).unwrap();
    Pipe { d: p.od_m, t: p.wall_m, r2: 0.5 * (p.od_m - p.wall_m) }
}

/// Note (4) divisors of k and i, with R1 the effective radius.
fn note4(pipe: &Pipe, r1: f64, p_pa: f64) -> (f64, f64) {
    let pe = p_pa / 1e6 / MaterialSpec::a106_gr_b().e_ambient();
    let rt = pipe.r2 / pipe.t;
    let rr = r1 / pipe.r2;
    (
        1.0 + 6.0 * pe * rt.powf(7.0 / 3.0) * rr.powf(1.0 / 3.0),
        1.0 + 3.25 * pe * rt.powf(2.5) * rr.powf(2.0 / 3.0),
    )
}

/// Four joints on a 90° corner, θ = 11.25°, R1 = 0.457 m: s = 2·R1·tan θ = 0.182 m against
/// r2(1 + tan θ) = 0.188 m, so item 1.2 with h = s·T·cot θ/(2·r2²).
#[test]
fn closely_spaced_miter_takes_item_1_2_with_the_pressure_division() {
    let p = dims();
    let r1 = 0.457;
    let pressure = 2.0e6;
    let res = solve_stress(&corner(FRAC_PI_2, r1, Some(4), pressure), &linear()).unwrap();
    let e = bend_edge(&res);
    let theta = FRAC_PI_2 / 8.0;
    let s = 2.0 * r1 * theta.tan();
    assert!(s < p.r2 * (1.0 + theta.tan()));
    let h = s * p.t / theta.tan() / (2.0 * p.r2 * p.r2);
    let (kd, id) = note4(&p, r1, pressure);
    let k = (1.52 / h.powf(5.0 / 6.0) / kd).max(1.0);
    let i = (0.9 / h.powf(2.0 / 3.0) / id).max(1.0);
    assert!(k > 1.0 && i > 1.0, "the case must exercise the formulas: k {k}, i {i}");
    record("k of a closely spaced miter (4 joints, 90°)", k, e.flexibility_factor_k, 1e-9);
    record("i_i of a closely spaced miter (4 joints, 90°)", i, e.sif_in_plane, 1e-9);
    record("i_o of a closely spaced miter (4 joints, 90°)", i, e.sif_out_plane, 1e-9);
    assert_eq!(e.sif_source, SifSource::Miter { joints: 4, closely_spaced: true, flanged_ends: 0 });

    // The same corner as a smooth bend has the item 1.1 factors, which differ.
    let smooth = solve_stress(&corner(FRAC_PI_2, r1, None, pressure), &linear()).unwrap();
    let b = bend_edge(&smooth);
    assert_eq!(b.sif_source, SifSource::Bend { flanged_ends: 0 });
    assert!((b.flexibility_factor_k - e.flexibility_factor_k).abs() > 0.05);
}

/// Two joints on a 90° corner, θ = 22.5°, R1 = 0.457 m: s = 0.379 m is not below
/// r2(1 + tan θ) = 0.222 m, so item 1.3 with h = T(1 + cot θ)/(2·r2), and its own effective
/// radius r2(1 + cot θ)/2 in Note (4). A single joint is item 1.3 too (Note (5)).
#[test]
fn widely_spaced_and_single_miters_take_item_1_3() {
    let p = dims();
    let r1 = 0.457;
    let pressure = 1.0e6;
    for (joints, theta) in [(2_u32, FRAC_PI_2 / 4.0), (1, FRAC_PI_2 / 2.0)] {
        let res = solve_stress(&corner(FRAC_PI_2, r1, Some(joints), pressure), &linear()).unwrap();
        let e = bend_edge(&res);
        let h = p.t * (1.0 + 1.0 / theta.tan()) / (2.0 * p.r2);
        let r1_13 = 0.5 * p.r2 * (1.0 + 1.0 / theta.tan());
        let (kd, id) = note4(&p, r1_13, pressure);
        let k = (1.52 / h.powf(5.0 / 6.0) / kd).max(1.0);
        let i = (0.9 / h.powf(2.0 / 3.0) / id).max(1.0);
        record(&format!("k of a widely spaced miter ({joints} joint(s), 90°)"), k, e.flexibility_factor_k, 1e-9);
        record(&format!("i of a widely spaced miter ({joints} joint(s), 90°)"), i, e.sif_in_plane, 1e-9);
        assert_eq!(e.sif_source, SifSource::Miter { joints, closely_spaced: false, flanged_ends: 0 });
        assert!(
            res.warnings.iter().any(|w| w.contains("widely spaced") && w.contains("effective radius")),
            "{:?}",
            res.warnings
        );
    }
}

/// Eqs. (4a) and (4b) with S at 150 °C, E = W = 1, T = 0.875·T̄ and c = 0. With four joints
/// (θ = 11.25°) and R1 = 0.457 m, eq. (5) asks R1 ≥ 25 mm/tan θ + D/2 = 0.288 m.
#[test]
fn multiple_miter_pressure_is_the_lesser_of_eqs_4a_and_4b() {
    let p = dims();
    let s = MaterialSpec::a106_gr_b().allowable_mpa_for_wall(T_C, p.t);
    let tc = 0.875 * p.t;
    let base = s * tc / p.r2;
    let theta = FRAC_PI_2 / 8.0;
    let p4a = base * tc / (tc + 0.643 * theta.tan() * (p.r2 * tc).sqrt());
    let r1 = 0.457;
    let p4b = base * (r1 - p.r2) / (r1 - 0.5 * p.r2);
    let pm_kpa = p4a.min(p4b) * 1000.0;
    let r1_min = 0.025 / theta.tan() + 0.5 * p.d;

    let res = solve_stress(&corner(FRAC_PI_2, r1, Some(4), 2.0e6), &linear()).unwrap();
    let e = bend_edge(&res);
    let m = e.miter_pressure.expect("miter pressure design");
    record("P_m of a 4-joint miter, lesser of eqs. (4a), (4b) (kPa)", pm_kpa, m.pm_kpa.unwrap(), 1e-9);
    record("eq. (5) minimum R1 of a 4-joint miter (m)", r1_min, m.r1_min_m.unwrap(), 1e-9);
    let eq = if p4a <= p4b { MiterPressureEquation::Eq4a } else { MiterPressureEquation::Eq4b };
    assert_eq!(m.governing_equation, Some(eq));
    assert_eq!(m.pass, Some(true));
    assert!(e.pressure_thickness_ok);

    // Above P_m the miter fails while the straight pipe still passes §304.1.2.
    let over = 1.02 * pm_kpa * 1000.0;
    let res = solve_stress(&corner(FRAC_PI_2, r1, Some(4), over), &linear()).unwrap();
    let e = bend_edge(&res);
    assert_eq!(e.miter_pressure.unwrap().pass, Some(false));
    assert_eq!(e.pressure_design.unwrap().pass, Some(true));
    assert!(!e.pressure_thickness_ok);

    // Below the eq. (5) radius the miter fails at any pressure.
    let res = solve_stress(&corner(FRAC_PI_2, 0.25, Some(4), 0.5e6), &linear()).unwrap();
    let m = bend_edge(&res).miter_pressure.unwrap();
    assert!(0.25 < m.r1_min_m.unwrap());
    assert_eq!(m.pass, Some(false));
}

/// A single miter on a 90° corner has θ = 45°, above 22.5°: eq. (4c). Each joint turns the
/// pipe by 90°, over 45°: §306.3.2 limits it to Category D Fluid Service.
#[test]
fn single_miter_over_22_5_degrees_takes_eq_4c() {
    let p = dims();
    let s = MaterialSpec::a106_gr_b().allowable_mpa_for_wall(T_C, p.t);
    let tc = 0.875 * p.t;
    let theta = FRAC_PI_2 / 2.0;
    let p4c = s * tc / p.r2 * tc / (tc + 1.25 * theta.tan() * (p.r2 * tc).sqrt()) * 1000.0;
    let res = solve_stress(&corner(FRAC_PI_2, 0.457, Some(1), 1.0e6), &linear()).unwrap();
    let m = bend_edge(&res).miter_pressure.unwrap();
    record("P_m of a single 45° miter cut, eq. (4c) (kPa)", p4c, m.pm_kpa.unwrap(), 1e-9);
    assert_eq!(m.governing_equation, Some(MiterPressureEquation::Eq4c));
    assert!(m.r1_min_m.is_none());
    assert!(res.warnings.iter().any(|w| w.contains("§306.3.2")), "{:?}", res.warnings);
}

/// Two joints on a 120° change of direction: θ = 30°, above 22.5°, where eqs. (4a) and (4b)
/// do not apply. The pressure design is then not verified.
#[test]
fn multiple_miter_over_22_5_degrees_is_not_verified() {
    let deflection = 120_f64.to_radians();
    let res = solve_stress(&corner(deflection, 0.457, Some(2), 1.0e6), &linear()).unwrap();
    let e = bend_edge(&res);
    let m = e.miter_pressure.unwrap();
    assert!(m.pm_kpa.is_none() && m.pass.is_none());
    assert!(!e.pressure_thickness_ok);
    assert!(res.warnings.iter().any(|w| w.contains("do not apply")), "{:?}", res.warnings);
}

#[test]
fn a_miter_without_joints_is_refused() {
    let err = solve_stress(&corner(FRAC_PI_2, 0.457, Some(0), 1.0e6), &linear()).unwrap_err();
    assert!(err.contains("at least one miter joint"), "{err}");
}
