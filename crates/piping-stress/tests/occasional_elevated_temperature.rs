//! ASME B31.3-2022 §302.3.6(a)(2): for Elevated Temperature Fluid Service of ductile
//! materials, as an alternative to 1.33·S, the occasional allowable for loads of short duration
//! may be the lowest of (-a) the strength reduction factor (1.0 for austenitic stainless, 0.8
//! for other materials) times 90 % of the yield strength at temperature, (-b) four times the
//! basic allowable, and (-c) a creep usage limit for loads over 10 h (not evaluated). Elevated
//! Temperature Fluid Service starts at T_cr, 25 °C below the onset of time-dependent
//! properties in BPVC II-D Table 1A (Table 302.3.5 General Note (b)).

use std::collections::BTreeMap;

use piping_ir::{
    lookup_pipe, EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingEdge, PipingNetwork,
    PipingNode, SupportKind,
};
use piping_stress::occasional::{solve_occasional, OccasionalLoadCase};
use piping_stress::StressOptions;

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

/// A 6 m span between anchors, DN 150 Sch 40, at `t_c`.
fn span(mat: MaterialSpec, t_c: f64) -> PipingNetwork {
    let pipe = |id: usize, from: usize, to: usize| PipingEdge {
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
        material: "m".into(),
    };
    PipingNetwork {
        version: 1,
        name: "span".into(),
        install_temperature_c: 21.0,
        fluid: Fluid::water_20c(),
        materials: BTreeMap::from([("m".to_string(), mat)]),
        conditions: vec![OperatingCondition {
            id: "HOT".into(),
            name: "HOT".into(),
            temperature_c: t_c,
            pressure_pa: 1.0e6,
            cycles: 7_000,
        }],
        nodes: vec![node(1, 0.0, SupportKind::Anchor), node(2, 3.0, SupportKind::Free), node(3, 6.0, SupportKind::Anchor)],
        edges: vec![pipe(1, 1, 2), pipe(2, 2, 3)],
        obstacles: vec![],
        stress_data: Default::default(),
    }
}

fn allowable(mat: MaterialSpec, t_c: f64, elevated: bool) -> (f64, Vec<String>) {
    let net = span(mat, t_c);
    let opts = StressOptions {
        use_nonlinear_contact: false,
        occasional_elevated_temperature_service: elevated,
        ..StressOptions::default()
    };
    let r = solve_occasional(&net, &net.conditions[0], &OccasionalLoadCase::seismic("EQ", [0.0, 0.3, 0.0]), &opts).unwrap();
    (r.edges[0].allowable_mpa, r.warnings)
}

/// S_h after §302.3.6(a)(3)(-a): reduced to two-thirds of S_y where it exceeds it.
fn sh(mat: &MaterialSpec, t_c: f64) -> f64 {
    let wall = lookup_pipe(150, "40").unwrap().wall_m;
    let s = mat.allowable_mpa_for_wall(t_c, wall);
    mat.try_yield_strength_mpa(t_c, wall).map_or(s, |sy| s.min(2.0 / 3.0 * sy))
}

fn sy(mat: &MaterialSpec, t_c: f64) -> f64 {
    mat.try_yield_strength_mpa(t_c, lookup_pipe(150, "40").unwrap().wall_m).unwrap()
}

fn record(what: &str, want: f64, got: f64) {
    let ok = (got - want).abs() <= 1e-9 * want.abs();
    piping_vv::record(env!("CARGO_CRATE_NAME"), what, want, got, piping_vv::Tol::Rel(1e-9), ok);
    assert!(ok, "{what}: expected {want}, got {got}");
}

/// A106 B: Table 1A Note T1, time-dependent from 370 °C, so T_cr = 345 °C.
#[test]
fn carbon_steel_above_t_cr_takes_the_lower_of_0_72_sy_and_4_sh() {
    let m = MaterialSpec::a106_gr_b();
    assert_eq!(m.creep_onset_tcr_c(), Some(345.0));
    let t = 400.0;
    let want = (0.8 * 0.9 * sy(&m, t)).min(4.0 * sh(&m, t));
    let (got, warnings) = allowable(m.clone(), t, true);
    record("A106 B occasional allowable at 400 °C, §302.3.6(a)(2) (MPa)", want, got);
    assert!(warnings.iter().any(|w| w.contains("§302.3.6(a)(2)") && w.contains("10 h")), "{warnings:?}");
    // Without the option, k·S_h.
    let (basic, _) = allowable(m.clone(), t, false);
    record("A106 B occasional allowable at 400 °C, 1.33·S_h (MPa)", 1.33 * sh(&m, t), basic);
}

#[test]
fn below_t_cr_the_allowable_stays_k_sh() {
    let m = MaterialSpec::a106_gr_b();
    let (got, warnings) = allowable(m.clone(), 300.0, true);
    record("A106 B occasional allowable at 300 °C, below T_cr (MPa)", 1.33 * sh(&m, 300.0), got);
    assert!(warnings.iter().any(|w| w.contains("below T_cr")), "{warnings:?}");
}

/// TP304L: Notes T4/T5, the higher onset 510 °C, so T_cr = 485 °C; austenitic, SRF = 1.0.
#[test]
fn austenitic_stainless_takes_a_strength_reduction_factor_of_one() {
    let m = MaterialSpec::a312_tp304l();
    assert_eq!(m.creep_onset_tcr_c(), Some(485.0));
    let t = 500.0;
    let want = (0.9 * sy(&m, t)).min(4.0 * sh(&m, t));
    let (got, _) = allowable(m, t, true);
    record("A312 TP304L occasional allowable at 500 °C, §302.3.6(a)(2) (MPa)", want, got);
}

/// TP304: Notes T7/T8, T_cr = 570 °C, above the last Table Y-1 column (525 °C, 2015 edition):
/// no S_y, so the alternative cannot be evaluated and k·S_h stays, with a warning.
#[test]
fn without_a_yield_strength_the_alternative_is_not_used() {
    let m = MaterialSpec::a312_tp304();
    assert_eq!(m.creep_onset_tcr_c(), Some(570.0));
    let (got, warnings) = allowable(m.clone(), 600.0, true);
    let s = m.allowable_mpa_for_wall(600.0, lookup_pipe(150, "40").unwrap().wall_m);
    record("A312 TP304 occasional allowable at 600 °C, no S_y (MPa)", 1.33 * s, got);
    assert!(warnings.iter().any(|w| w.contains("Table Y-1 gives no yield strength") && w.contains("(a)(2)")), "{warnings:?}");
}
