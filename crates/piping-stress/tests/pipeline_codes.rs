//! ASME B31.4 / B31.8 pipeline checks on a straight line anchored at both ends, against
//! closed-form values: hoop stress P·D/(2t), design pressure (B31.8 §841.1.1(a)), restrained
//! thermal stress E·α·ΔT and the fixed–fixed beam end moment w·L²/12.

use std::f64::consts::PI;

use piping_ir::{
    lookup_pipe, units::GRAVITY, EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec,
    OperatingCondition, PipingEdge, PipingNetwork, PipingNode, SupportKind,
};
use piping_stress::occasional::{solve_occasional, OccasionalLoadCase};
use piping_stress::pipeline_codes::{
    check_pipeline_occasional, AxialRestraint, LocationClass, PipelineCheckOptions, PipelineCode,
    PipelineCodeResult,
};
use piping_stress::{solve_stress, StressOptions};

const DN: u32 = 300;
const SCHEDULE: &str = "40";
const LENGTH: f64 = 10.0;
const SEGMENTS: usize = 10;
const INSTALL_C: f64 = 15.0;
const HOT_C: f64 = 60.0;
const PRESSURE_PA: f64 = 7.0e6;

fn line() -> PipingNetwork {
    let nodes = (0..=SEGMENTS)
        .map(|i| PipingNode {
            id: i + 1,
            name: None,
            position: [LENGTH * i as f64 / SEGMENTS as f64, 0.0, 0.0],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support: if i == 0 || i == SEGMENTS {
                SupportKind::Anchor
            } else {
                SupportKind::Free
            },
            imposed_displacement_m: None,
            external_load_kn: None,
        })
        .collect();
    let edges = (1..=SEGMENTS)
        .map(|id| PipingEdge {
            hydraulic_data: Default::default(),
            id,
            name: None,
            from: id,
            to: id + 1,
            material: "x52".into(),
            kind: EdgeKind::Pipe {
                dn: DN,
                schedule: SCHEDULE.into(),
                roughness_m: 4.5e-5,
                minor_loss_k: 0.0,
                bend_radius_m: None,
                insulation_thickness_m: 0.0,
                insulation_density_kg_m3: 0.0,
            },
        })
        .collect();
    PipingNetwork {
        version: 1,
        name: "x52 line".into(),
        install_temperature_c: INSTALL_C,
        fluid: Fluid::water_20c(),
        materials: [("x52".into(), MaterialSpec::api5l_x52())].into(),
        conditions: vec![OperatingCondition {
            id: "OPE".into(),
            name: "Operating".into(),
            temperature_c: HOT_C,
            pressure_pa: PRESSURE_PA,
            cycles: 7000,
        }],
        nodes,
        edges,
        stress_data: Default::default(),
        obstacles: vec![],
    }
}

fn run(net: &PipingNetwork, code: PipelineCode, restraint: AxialRestraint) -> PipelineCodeResult {
    let opts = StressOptions {
        pipeline_code: Some(PipelineCheckOptions {
            restraint,
            ..PipelineCheckOptions::new(code)
        }),
        // Linear, frictionless: the closed forms below assume it.
        use_nonlinear_contact: false,
        ..Default::default()
    };
    solve_stress(net, &opts)
        .expect("stress")
        .pipeline
        .expect("pipeline result")
}

struct Expected {
    od: f64,
    t: f64,
    hoop: f64,
    thermal: f64,
    end_bending: f64,
    smys: f64,
}

fn expected(net: &PipingNetwork) -> Expected {
    let dims = lookup_pipe(DN, SCHEDULE).unwrap();
    let (od, t) = (dims.od_m, dims.wall_m);
    let id = od - 2.0 * t;
    let mat = &net.materials["x52"];
    let area = PI / 4.0 * (od * od - id * id);
    let bore = PI / 4.0 * id * id;
    let z = PI / 32.0 * (od.powi(4) - id.powi(4)) / od;
    let w = (mat.density_kg_m3 * area + net.fluid.density_kg_m3 * bore) * GRAVITY; // N/m
    Expected {
        od,
        t,
        hoop: PRESSURE_PA * 1e-6 * od / (2.0 * t),
        thermal: mat.e_ambient() * mat.equivalent_alpha(INSTALL_C, HOT_C) * (HOT_C - INSTALL_C),
        // Fixed–fixed beam under uniform load: end moment w·L²/12 (Roark, Table 8.1 case 2e).
        end_bending: w * LENGTH * LENGTH / 12.0 / z * 1e-6,
        smys: mat.sy_mpa,
    }
}

fn rel(a: f64, b: f64) -> f64 {
    (a - b).abs() / b.abs().max(1e-12)
}

#[test]
fn b31_8_restrained_matches_closed_form() {
    let net = line();
    let e = expected(&net);
    let class = LocationClass::Class1Div2;
    let res = run(
        &net,
        PipelineCode::B31_8 {
            location_class: class,
        },
        AxialRestraint::Restrained,
    );
    assert_eq!(res.code, "ASME B31.8");
    assert_eq!(res.design_factor, 0.72);
    let max_bending = res
        .edges
        .iter()
        .map(|r| r.operating_bending_mpa)
        .fold(0.0, f64::max);
    let vv = |what: &str, d: f64, s: f64, tol: f64| {
        piping_vv::record(env!("CARGO_CRATE_NAME"), what, d, s, piping_vv::Tol::Rel(tol), rel(s, d) < tol)
    };
    vv("B31.8 end bending S_B = w·L²/12/Z, MPa", e.end_bending, max_bending, 1e-6);
    assert!(
        rel(max_bending, e.end_bending) < 1e-6,
        "SB {max_bending} vs w·L²/12/Z {}",
        e.end_bending
    );
    for r in &res.edges {
        let p = 2.0 * e.smys * e.t / e.od * 0.72 * 1e6;
        vv(&format!("edge {} B31.8 hoop P·D/(2t), MPa", r.edge_id), e.hoop, r.hoop_stress_mpa, 1e-12);
        vv(&format!("edge {} B31.8 §841.1.1(a) design pressure, Pa", r.edge_id), p, r.design_pressure_pa, 1e-12);
        vv(&format!("edge {} restrained thermal E·α·ΔT, MPa", r.edge_id), e.thermal, r.thermal_stress_mpa, 1e-12);
        assert!(rel(r.hoop_stress_mpa, e.hoop) < 1e-12);
        assert_eq!(r.temperature_factor, 1.0);
        // §841.1.1(a): P = 2·S·t/D·F·E·T.
        assert!(rel(r.design_pressure_pa, p) < 1e-12);
        assert!(rel(r.thermal_stress_mpa, e.thermal) < 1e-12);
        // §833.2–833.4 with both signs of SB.
        let base = 0.3 * e.hoop - e.thermal;
        let sb = r.operating_bending_mpa;
        let sl = (base + sb).abs().max((base - sb).abs());
        let combined = (e.hoop - (base + sb))
            .abs()
            .max((e.hoop - (base - sb)).abs());
        let long = r
            .checks
            .iter()
            .find(|c| c.clause.contains("833.3"))
            .unwrap();
        assert!(rel(long.stress_mpa, sl) < 1e-12);
        assert!(rel(long.allowable_mpa, 0.9 * e.smys) < 1e-12);
        let comb = r
            .checks
            .iter()
            .find(|c| c.clause.contains("833.4"))
            .unwrap();
        // A straight anchored line has no torsion.
        assert!(r.operating_torsion_mpa < 1e-9);
        assert!(rel(comb.stress_mpa, combined) < 1e-9);
        assert!(rel(comb.allowable_mpa, 0.90 * e.smys) < 1e-12);
    }
}

#[test]
fn b31_4_restrained_and_unrestrained_match_closed_form() {
    let net = line();
    let e = expected(&net);
    let res = run(&net, PipelineCode::B31_4, AxialRestraint::Restrained);
    assert_eq!(res.design_factor, 0.72);
    for r in &res.edges {
        // §403.2.1: t = P·D/(2·0.72·E·SMYS).
        assert!(
            rel(
                r.required_wall_m,
                PRESSURE_PA * 1e-6 * e.od / (2.0 * 0.72 * e.smys)
            ) < 1e-12
        );
        let hoop = &r.checks[0];
        assert!(rel(hoop.allowable_mpa, 0.72 * e.smys) < 1e-12);
        // §402.6.1: tension-positive
        // ν·SH − E·α·ΔT ± SB; equivalent (maximum shear) ≤ 0.90·SMYS.
        let base = 0.3 * e.hoop - e.thermal;
        let sb = r.operating_bending_mpa;
        let tresca = |sl: f64| (e.hoop - sl).abs().max(e.hoop.abs()).max(sl.abs());
        let eq = tresca(base + sb).max(tresca(base - sb));
        let check = &r.checks[1];
        assert!(
            rel(check.stress_mpa, eq) < 1e-12,
            "{} vs {eq}",
            check.stress_mpa
        );
        assert!(rel(check.allowable_mpa, 0.90 * e.smys) < 1e-12);
    }

    let res = run(&net, PipelineCode::B31_4, AxialRestraint::Unrestrained);
    let max_sus = res
        .edges
        .iter()
        .map(|r| r.sustained_longitudinal_mpa)
        .fold(0.0, f64::max);
    // Sustained = weight bending (plus a negligible axial term in this line).
    assert!(
        max_sus >= e.end_bending * (1.0 - 1e-6),
        "{max_sus} vs {}",
        e.end_bending
    );
    for r in &res.edges {
        let additive = r
            .checks
            .iter()
            .find(|c| c.name == "Additive longitudinal stress")
            .unwrap();
        let pd4t = PRESSURE_PA * 1e-6 * e.od / (4.0 * e.t);
        assert!(rel(additive.stress_mpa, pd4t + r.sustained_longitudinal_mpa) < 1e-12);
        assert!(rel(additive.allowable_mpa, 0.75 * e.smys) < 1e-12);
        let expansion = stress_check(r, "Expansion stress range");
        let f = (6.0 * 7000_f64.powf(-0.2)).min(1.2);
        assert!(
            rel(
                expansion.allowable_mpa,
                f * (5.0 * e.smys / 3.0 - additive.stress_mpa)
            ) < 1e-12
        );
    }
    assert!(
        res.passed,
        "{:?}",
        res.edges
            .iter()
            .map(|e| e.governing_ratio)
            .collect::<Vec<_>>()
    );
}

#[test]
fn b31_8_location_class_and_temperature_lower_the_design_pressure() {
    let mut net = line();
    net.conditions[0].temperature_c = (350.0 - 32.0) * 5.0 / 9.0; // 350 °F → T = 0.933
    net.conditions[0].pressure_pa = 9.0e6;
    let e = expected(&net);
    let res = run(
        &net,
        PipelineCode::B31_8 {
            location_class: LocationClass::Class4,
        },
        AxialRestraint::Unrestrained,
    );
    assert_eq!(res.design_factor, 0.40);
    for r in &res.edges {
        assert!((r.temperature_factor - 0.933).abs() < 1e-12);
        let p = 2.0 * e.smys * e.t / e.od * 0.40 * 0.933 * 1e6;
        assert!(rel(r.design_pressure_pa, p) < 1e-12);
        // 9 MPa gives SH = 141 MPa, above 0.40·0.933·359 = 134 MPa (class 4, 177 °C).
        assert!(r.checks[0].ratio > 1.0);
    }
    assert!(!res.passed);
}

fn linear() -> StressOptions {
    StressOptions {
        use_nonlinear_contact: false,
        ..Default::default()
    }
}

#[test]
fn occasional_lateral_load_uses_the_pipeline_limits() {
    // A lateral 0.5 g on the fixed–fixed line: horizontal end moment 0.5·w·L²/12, orthogonal
    // to the weight moment w·L²/12, so |M_SUS ± M_OCC| = w·L²/12·√1.25 at the anchors.
    let net = line();
    let e = expected(&net);
    let case = OccasionalLoadCase::seismic("Seismic +Y", [0.0, 0.5, 0.0]);
    let occ = solve_occasional(&net, &net.conditions[0], &case, &linear()).unwrap();
    let max_occ = occ.edges.iter().map(|r| r.s_occ_mpa).fold(0.0, f64::max);
    assert!(
        rel(max_occ, 0.5 * e.end_bending) < 1e-6,
        "{max_occ} vs {}",
        0.5 * e.end_bending
    );
    let combined = e.end_bending * 1.25_f64.sqrt();

    // B31.4 Table 403.3.1-1: S_L(SUS + OCC) ≤ 0.80·SMYS for unrestrained pipe.
    let opts = PipelineCheckOptions {
        restraint: AxialRestraint::Unrestrained,
        ..PipelineCheckOptions::new(PipelineCode::B31_4)
    };
    let res =
        &check_pipeline_occasional(&net, &linear(), &opts, std::slice::from_ref(&case)).unwrap()[0];
    assert!(res.verified && res.passed);
    // The same linear solve as the B31.3 occasional case, so the same displacements.
    assert_eq!(res.condition_displacements.len(), 1);
    assert_eq!(res.condition_displacements[0].condition_id, "OPE");
    assert!(!occ.displacements.is_empty());
    assert_eq!(res.condition_displacements[0].displacements, occ.displacements);
    let worst = res
        .edges
        .iter()
        .max_by(|a, b| a.governing_ratio.total_cmp(&b.governing_ratio))
        .unwrap();
    let c = &worst.checks[0];
    assert!(c.clause.contains("403.3.1-1"));
    assert!(
        rel(c.stress_mpa, 0.5 * e.hoop + combined) < 1e-6,
        "{} vs {}",
        c.stress_mpa,
        0.5 * e.hoop + combined
    );
    assert!(rel(c.allowable_mpa, 0.80 * e.smys) < 1e-12);
    assert!(rel(worst.occasional_mpa, 0.5 * e.end_bending) < 1e-6);
    assert_eq!(worst.condition_id, "OPE");

    // B31.8 restrained: SL = 0.3·SH − E·α·ΔT ± S_B(OPE ± OCC); Tresca ≤ 1.0·S·T (§833.4(c)).
    let code = PipelineCode::B31_8 {
        location_class: LocationClass::Class1Div2,
    };
    let opts = PipelineCheckOptions {
        restraint: AxialRestraint::Restrained,
        ..PipelineCheckOptions::new(code)
    };
    let res =
        &check_pipeline_occasional(&net, &linear(), &opts, std::slice::from_ref(&case)).unwrap()[0];
    let worst = res
        .edges
        .iter()
        .max_by(|a, b| a.governing_ratio.total_cmp(&b.governing_ratio))
        .unwrap();
    let comb = worst
        .checks
        .iter()
        .find(|c| c.clause.contains("833.4(c)"))
        .unwrap();
    assert!(rel(comb.allowable_mpa, e.smys) < 1e-12);
    let base = 0.3 * e.hoop - e.thermal;
    let tresca = (e.hoop - (base + combined))
        .abs()
        .max((e.hoop - (base - combined)).abs());
    assert!(
        rel(comb.stress_mpa, tresca) < 1e-6,
        "{} vs {tresca}",
        comb.stress_mpa
    );

    // A large enough lateral load fails the line.
    let big = OccasionalLoadCase::seismic("Seismic 20 g", [0.0, 20.0, 0.0]);
    assert!(!check_pipeline_occasional(&net, &linear(), &opts, &[big]).unwrap()[0].passed);
}

#[test]
fn occasional_check_takes_the_worst_operating_condition() {
    // Review case: a cold pressurised condition governs the steady check, but a hot
    // unpressurised one governs the restrained occasional check.
    let mut net = line();
    net.conditions = vec![
        OperatingCondition {
            id: "COLD".into(),
            name: "Cold".into(),
            temperature_c: INSTALL_C,
            pressure_pa: 12.0e6,
            cycles: 7000,
        },
        OperatingCondition {
            id: "HOT".into(),
            name: "Hot".into(),
            temperature_c: 120.0,
            pressure_pa: 0.0,
            cycles: 7000,
        },
    ];
    let code = PipelineCode::B31_8 {
        location_class: LocationClass::Class1Div1,
    };
    let opts = PipelineCheckOptions {
        restraint: AxialRestraint::Restrained,
        ..PipelineCheckOptions::new(code)
    };
    let case = OccasionalLoadCase::seismic("Seismic +Y", [0.0, 0.5, 0.0]);
    let ratio_of = |conds: Vec<OperatingCondition>| {
        let mut n = net.clone();
        n.conditions = conds;
        check_pipeline_occasional(&n, &linear(), &opts, std::slice::from_ref(&case)).unwrap()[0]
            .max_ratio
    };
    let cold = ratio_of(vec![net.conditions[0].clone()]);
    let hot = ratio_of(vec![net.conditions[1].clone()]);
    let both =
        &check_pipeline_occasional(&net, &linear(), &opts, std::slice::from_ref(&case)).unwrap()[0];
    assert!(hot > cold, "hot {hot} cold {cold}");
    assert!(rel(both.max_ratio, hot) < 1e-12);
    assert!(both.edges.iter().any(|e| e.condition_id == "HOT"));
}

#[test]
fn restrained_b31_8_counts_the_sustained_axial_stress() {
    // A riser hanging 10 m from a top anchor: tension w·L at the top (§833.2(f) SX = R/A),
    // no bending, ΔT = 0, P = 0.
    let mut net = line();
    for (i, n) in net.nodes.iter_mut().enumerate() {
        n.position = [0.0, 0.0, LENGTH * (1.0 - i as f64 / SEGMENTS as f64)];
        n.support = if i == 0 {
            SupportKind::Anchor
        } else {
            SupportKind::Free
        };
    }
    net.conditions[0].temperature_c = INSTALL_C;
    net.conditions[0].pressure_pa = 0.0;
    let code = PipelineCode::B31_8 {
        location_class: LocationClass::Class1Div1,
    };
    let res = run(&net, code, AxialRestraint::Restrained);
    let dims = lookup_pipe(DN, SCHEDULE).unwrap();
    let (od, t) = (dims.od_m, dims.wall_m);
    let id = od - 2.0 * t;
    let mat = &net.materials["x52"];
    let area = PI / 4.0 * (od * od - id * id);
    let w = (mat.density_kg_m3 * area + net.fluid.density_kg_m3 * PI / 4.0 * id * id) * GRAVITY;
    let sx_top = w * LENGTH / area * 1e-6;
    let top = res.edges.iter().find(|e| e.edge_id == 1).unwrap();
    let long = top
        .checks
        .iter()
        .find(|c| c.clause.contains("833.3"))
        .unwrap();
    assert!(
        rel(long.stress_mpa, sx_top) < 1e-6,
        "{} vs {sx_top}",
        long.stress_mpa
    );
}

#[test]
fn a_rest_that_lifts_off_leaves_the_occasional_case_unverified() {
    // Review case: a 10 m cantilever with a rest at the tip and a 30 kN upward tip load.
    let mut net = line();
    for (i, n) in net.nodes.iter_mut().enumerate() {
        n.support = match i {
            0 => SupportKind::Anchor,
            i if i == SEGMENTS => SupportKind::Rest { friction: 0.0 },
            _ => SupportKind::Free,
        };
    }
    let tip = net.nodes[SEGMENTS].id;
    let case = OccasionalLoadCase::nodal_thrust("Uplift", tip, [0.0, 0.0, 30_000.0]);
    let opts = PipelineCheckOptions::new(PipelineCode::B31_4);
    let res = &check_pipeline_occasional(&net, &linear(), &opts, &[case]).unwrap()[0];
    assert_eq!(res.lifted_rests, vec![tip]);
    assert!(!res.verified && !res.passed);
    assert!(res.warnings.iter().any(|w| w.contains("lift off")));
    // Occasional loads act in both senses, so a load below the sustained rest reaction
    // (3/8·w·L ≈ 5 kN here) keeps the rest seated either way.
    let down = OccasionalLoadCase::nodal_thrust("Small", tip, [0.0, 0.0, -2_000.0]);
    let res = &check_pipeline_occasional(&net, &linear(), &opts, &[down]).unwrap()[0];
    assert!(res.verified && res.lifted_rests.is_empty());
}

/// With the one-way supports modelled (the default), the case is solved again with the rest
/// free to lift: SUS + OCC is then the bare cantilever, so the occasional part at the anchor
/// is the cantilever's w·L²/2 − P·L less the propped cantilever's w·L²/8, which the linear
/// solve (the rest takes all of P) puts at zero.
#[test]
fn a_rest_that_lifts_off_is_solved_free_to_lift_when_contact_is_on() {
    let mut net = line();
    for (i, n) in net.nodes.iter_mut().enumerate() {
        n.support = match i {
            0 => SupportKind::Anchor,
            i if i == SEGMENTS => SupportKind::Rest { friction: 0.0 },
            _ => SupportKind::Free,
        };
    }
    let tip = net.nodes[SEGMENTS].id;
    let p = 30.0;
    let case = OccasionalLoadCase::nodal_thrust("Uplift", tip, [0.0, 0.0, p * 1000.0]);
    let opts = PipelineCheckOptions::new(PipelineCode::B31_4);
    let res = &check_pipeline_occasional(&net, &StressOptions::default(), &opts, &[case]).unwrap()[0];
    assert!(res.verified && res.lifted_rests.is_empty(), "{res:?}");
    assert!(res.warnings.iter().any(|w| w.contains("lift off")), "{:?}", res.warnings);

    let dims = lookup_pipe(DN, SCHEDULE).unwrap();
    let (od, t) = (dims.od_m, dims.wall_m);
    let id = od - 2.0 * t;
    let mat = &net.materials["x52"];
    let area = PI / 4.0 * (od * od - id * id);
    let w = (mat.density_kg_m3 * area + net.fluid.density_kg_m3 * PI / 4.0 * id * id) * GRAVITY / 1000.0;
    let z = PI * (od.powi(4) - id.powi(4)) / (32.0 * od);
    let m_occ = p * LENGTH - 3.0 / 8.0 * w * LENGTH * LENGTH;
    let want = m_occ / z / 1000.0;
    let anchor = res.edges.iter().find(|e| e.edge_id == 1).unwrap();
    // The contact solve holds the anchor and the seated rest by penalty springs: 1e-4.
    assert!(rel(anchor.occasional_mpa, want) < 1e-4, "{} vs {want}", anchor.occasional_mpa);
}

/// Guides and line stops on a horizontal run bear on the steel from above like a rest, so
/// an occasional load that lifts the pipe off them must leave the case unverified too.
#[test]
fn a_guide_or_line_stop_that_lifts_off_leaves_the_occasional_case_unverified() {
    for kind in [
        SupportKind::Guide {
            clearance_m: 0.0,
            friction: 0.0,
        },
        SupportKind::LineStop {
            clearance_m: 0.0,
            friction: 0.0,
        },
    ] {
        let mut net = line();
        for (i, n) in net.nodes.iter_mut().enumerate() {
            n.support = match i {
                0 => SupportKind::Anchor,
                i if i == SEGMENTS => kind.clone(),
                _ => SupportKind::Free,
            };
        }
        let tip = net.nodes[SEGMENTS].id;
        let case = OccasionalLoadCase::nodal_thrust("Uplift", tip, [0.0, 0.0, 30_000.0]);
        let opts = PipelineCheckOptions::new(PipelineCode::B31_4);
        let res = &check_pipeline_occasional(&net, &linear(), &opts, &[case]).unwrap()[0];
        assert_eq!(res.lifted_rests, vec![tip], "{kind:?}");
        assert!(!res.verified && !res.passed, "{kind:?}");
    }
}

/// The occasional load also acts on the operating state. Here a 6 m riser grows upward and
/// unloads the rest at the end of the 4 m horizontal leg, so a load the sustained reaction
/// would hold still lifts the pipe off once hot.
#[test]
fn a_rest_unloaded_by_thermal_growth_lifts_off_under_ope_plus_occ() {
    let mut net = line();
    for (i, n) in net.nodes.iter_mut().enumerate() {
        n.position = if i <= 6 {
            [0.0, 0.0, i as f64]
        } else {
            [(i - 6) as f64, 0.0, 6.0]
        };
        n.support = match i {
            0 => SupportKind::Anchor,
            i if i == SEGMENTS => SupportKind::Rest { friction: 0.0 },
            _ => SupportKind::Free,
        };
    }
    net.conditions[0].temperature_c = 120.0;
    let tip = net.nodes[SEGMENTS].id;
    let case = OccasionalLoadCase::nodal_thrust("Small", tip, [0.0, 0.0, 2_000.0]);
    let base = solve_stress(&net, &linear()).unwrap();
    let r = base.reactions.iter().find(|r| r.node_id == tip).unwrap();
    let (sus, ope) = (r.sus_force_kn[2], r.ope_force_kn[2]);
    assert!(
        sus > 2.0 && ope < 2.0,
        "premise: SUS {sus} kN holds 2 kN, OPE {ope} kN does not"
    );
    let opts = PipelineCheckOptions::new(PipelineCode::B31_4);
    let res = &check_pipeline_occasional(&net, &linear(), &opts, &[case]).unwrap()[0];
    assert_eq!(res.lifted_rests, vec![tip]);
    assert!(!res.verified && !res.passed);
}

/// B31.8 §833.8 needs Su; without it the expansion range is not checked, and an incomplete
/// check must not pass.
#[test]
fn a_skipped_expansion_check_does_not_pass() {
    let mut net = line();
    let mut custom = MaterialSpec::api5l_x52();
    custom.grade = piping_ir::MaterialGrade::Custom;
    assert!(
        custom.tensile_strength_mpa().is_none(),
        "test premise: no Su"
    );
    net.materials.insert("x52".into(), custom);
    let res = run(
        &net,
        PipelineCode::B31_8 {
            location_class: LocationClass::Class1Div2,
        },
        AxialRestraint::Unrestrained,
    );
    assert!(
        res.max_ratio <= 1.0,
        "test premise: the checks that ran pass ({})",
        res.max_ratio
    );
    assert!(res.warnings.iter().any(|w| w.contains("§833.8")));
    assert!(!res.passed, "B31.8 passed without its expansion check");
}

/// With no pipe to check there is nothing that passes.
#[test]
fn a_check_with_no_pipe_edges_does_not_pass() {
    let mut net = line();
    for e in &mut net.edges {
        e.kind = EdgeKind::Valve {
            dn: DN,
            schedule: SCHEDULE.into(),
            minor_loss_k: 0.2,
            open: true,
            mass_kg: 0.0,
            control: None,
        };
    }
    let res = run(&net, PipelineCode::B31_4, AxialRestraint::Restrained);
    assert!(res.edges.is_empty(), "test premise: no pipe edges");
    assert!(!res.passed, "an empty pipeline check passed");
}

fn stress_check<'a>(
    edge: &'a piping_stress::pipeline_codes::PipelineEdgeResult,
    name: &str,
) -> &'a piping_stress::pipeline_codes::PipelineStressCheck {
    edge.checks.iter().find(|c| c.name == name).unwrap()
}

fn gas_code() -> PipelineCode {
    PipelineCode::B31_8 {
        location_class: LocationClass::Class1Div2,
    }
}

#[test]
fn b31_4_restrained_reports_longitudinal_and_combines_torsion() {
    let mut net = line();
    let tip = net.nodes.last_mut().unwrap();
    tip.support = SupportKind::Free;
    tip.external_load_kn = Some([0.0, 0.0, 0.0, 100.0, 0.0, 0.0]);
    let res = run(&net, PipelineCode::B31_4, AxialRestraint::Restrained);
    let edge = &res.edges[0];
    let base = 0.3 * edge.hoop_stress_mpa - edge.thermal_stress_mpa;
    let sb = edge.operating_bending_mpa;
    let tau = edge.operating_torsion_mpa;
    assert!(tau > 10.0, "test premise: torsion {tau} MPa");
    let eq = ((edge.hoop_stress_mpa - base).abs() + sb).hypot(2.0 * tau);
    let combined = stress_check(edge, "Equivalent tensile stress (restrained)");
    assert!(
        rel(combined.stress_mpa, eq) < 1e-10,
        "{} vs {eq}",
        combined.stress_mpa
    );
    let longitudinal = stress_check(edge, "Longitudinal stress |SL|");
    assert!(rel(longitudinal.stress_mpa, base.abs() + sb) < 1e-10);
    assert!(rel(longitudinal.allowable_mpa, 0.90 * edge.smys_mpa) < 1e-12);
}

#[test]
fn b31_8_combination_is_biaxial_and_includes_individual_stresses() {
    let mut net = line();
    net.conditions[0].temperature_c = INSTALL_C;
    let tip = net.nodes.last_mut().unwrap();
    tip.support = SupportKind::Free;
    tip.external_load_kn = Some([700.0, 0.0, 0.0, 100.0, 0.0, 0.0]);
    let res = run(&net, gas_code(), AxialRestraint::Restrained);
    let edge = res.edges.last().unwrap();
    let hoop = edge.hoop_stress_mpa;
    let sl = stress_check(edge, "Longitudinal stress |SL|").stress_mpa;
    assert!(sl > 0.5 * hoop && sl < hoop && edge.operating_torsion_mpa > 10.0);
    let combined = stress_check(edge, "Combined biaxial stress (Tresca)");
    assert!(
        rel(combined.stress_mpa, hoop) < 1e-12,
        "{} vs {hoop}",
        combined.stress_mpa
    );
}

#[test]
fn b31_8_unrestrained_preserves_the_axial_force_sign() {
    let mut net = line();
    net.conditions[0].temperature_c = INSTALL_C;
    let tip = net.nodes.last_mut().unwrap();
    tip.support = SupportKind::Free;
    tip.external_load_kn = Some([-300.0, 0.0, 0.0, 0.0, 0.0, 0.0]);
    let res = run(&net, gas_code(), AxialRestraint::Unrestrained);
    let e = res.edges.last().unwrap();
    let dims = lookup_pipe(DN, SCHEDULE).unwrap();
    let expected = 0.5 * e.hoop_stress_mpa - 0.3 / dims.area_metal_m2 + e.operating_bending_mpa;
    assert!(rel(stress_check(e, "Longitudinal stress").stress_mpa, expected) < 1e-10);
}

#[test]
fn b31_8_uses_nominal_wall_and_separate_cold_hot_derating() {
    let mut net = line();
    net.conditions[0].temperature_c = 204.44;
    let p = net.conditions[0].pressure_pa;
    let dims = lookup_pipe(DN, SCHEDULE).unwrap();
    let opts = StressOptions {
        pipeline_code: Some(PipelineCheckOptions::new(gas_code())),
        corrosion_allowance_m: 0.001,
        ..linear()
    };
    let res = solve_stress(&net, &opts).unwrap().pipeline.unwrap();
    let edge = &res.edges[0];
    let hoop = p * dims.od_m / (2.0 * dims.wall_m) * 1e-6;
    assert!(rel(edge.hoop_stress_mpa, hoop) < 1e-12);
    assert!(
        rel(
            edge.design_pressure_pa,
            p * 0.72 * edge.smys_mpa * edge.temperature_factor / hoop
        ) < 1e-12
    );
    let su = net.materials["x52"].tensile_strength_mpa().unwrap();
    let sl = stress_check(edge, "Longitudinal stress").stress_mpa;
    let f = (6.0 * 7000_f64.powf(-0.2)).min(1.0);
    let sa = f * (1.25 * 0.33 * su * (1.0 + edge.temperature_factor) - sl);
    assert!(
        rel(
            stress_check(edge, "Expansion stress range").allowable_mpa,
            sa
        ) < 1e-12
    );
}

#[test]
fn b31_8_expansion_derates_only_the_hot_endpoint_of_a_single_condition() {
    let mut net = line();
    net.conditions[0].temperature_c = 204.44;
    let res = run(&net, gas_code(), AxialRestraint::Unrestrained);
    let edge = &res.edges[0];
    let su = net.materials["x52"].tensile_strength_mpa().unwrap();
    let sl = stress_check(edge, "Longitudinal stress").stress_mpa;
    let f = (6.0 * 7000_f64.powf(-0.2)).min(1.0);
    let sa = f * (1.25 * 0.33 * su * (1.0 + edge.temperature_factor) - sl);
    assert!(
        rel(
            stress_check(edge, "Expansion stress range").allowable_mpa,
            sa
        ) < 1e-12
    );
}

#[test]
fn b31_4_uses_nominal_section_for_flexibility_and_keeps_pressure_allowance() {
    let mut net = line();
    for (i, node) in net.nodes.iter_mut().enumerate().skip(5) {
        node.position = [5.0, (i - 5) as f64, 0.0];
    }
    let base = run(&net, PipelineCode::B31_4, AxialRestraint::Unrestrained);
    let opts = StressOptions {
        pipeline_code: Some(PipelineCheckOptions::new(PipelineCode::B31_4)),
        corrosion_allowance_m: 0.001,
        ..linear()
    };
    let res = solve_stress(&net, &opts).unwrap().pipeline.unwrap();
    assert!(base.edges[0].expansion_range_mpa > 0.1);
    assert!(
        rel(
            res.edges[0].expansion_range_mpa,
            base.edges[0].expansion_range_mpa
        ) < 1e-12
    );
    assert!(res.edges[0].design_pressure_pa < base.edges[0].design_pressure_pa);
}

#[test]
fn pipeline_checks_do_not_pass_outside_the_temperature_scope() {
    let mut net = line();
    for (code, temp) in [(PipelineCode::B31_4, -31.0), (gas_code(), 233.0)] {
        net.conditions[0].temperature_c = temp;
        let res = run(&net, code, AxialRestraint::Unrestrained);
        assert!(!res.passed, "{code:?} passed at {temp} °C");
    }
}

#[test]
fn b31_4_restrained_occasional_uses_its_own_limit_and_combination() {
    let net = line();
    let e = expected(&net);
    let opts = PipelineCheckOptions {
        restraint: AxialRestraint::Restrained,
        ..PipelineCheckOptions::new(PipelineCode::B31_4)
    };
    let case = OccasionalLoadCase::seismic("Seismic +Y", [0.0, 0.5, 0.0]);
    let result = &check_pipeline_occasional(&net, &linear(), &opts, &[case]).unwrap()[0];
    let worst = result
        .edges
        .iter()
        .max_by(|a, b| a.governing_ratio.total_cmp(&b.governing_ratio))
        .unwrap();
    let sb = e.end_bending * 1.25_f64.sqrt();
    let base = 0.3 * e.hoop - e.thermal;
    assert!(rel(worst.checks[0].allowable_mpa, 0.90 * e.smys) < 1e-12);
    assert!(rel(worst.checks[0].stress_mpa, base.abs() + sb) < 1e-6);
    assert!(rel(worst.checks[1].stress_mpa, (e.hoop - base).abs() + sb) < 1e-6);
    assert!(rel(worst.checks[1].allowable_mpa, 0.90 * e.smys) < 1e-12);
}

#[test]
fn b31_4_expansion_uses_the_cyclic_allowable_and_its_1_2_cap() {
    let mut net = line();
    net.conditions[0].cycles = 100;
    let result = run(&net, PipelineCode::B31_4, AxialRestraint::Unrestrained);
    let edge = &result.edges[0];
    let sl = stress_check(edge, "Additive longitudinal stress").stress_mpa;
    let sa = 1.2 * (5.0 * edge.smys_mpa / 3.0 - sl);
    assert!(
        rel(
            stress_check(edge, "Expansion stress range").allowable_mpa,
            sa
        ) < 1e-12
    );
}

#[test]
fn pressure_design_accepts_a_lower_factor_and_keeps_weld_factor_separate() {
    let net = line();
    for (code, class) in [("B31.4", "class1Div2"), ("B31.8", "class1Div2")] {
        let pipeline = serde_json::from_value(serde_json::json!({
            "code": code, "locationClass": class, "designFactor": 0.5, "weldJointFactor": 0.8
        }))
        .unwrap();
        let opts = StressOptions {
            pipeline_code: Some(pipeline),
            ..linear()
        };
        let result = solve_stress(&net, &opts).unwrap().pipeline.unwrap();
        let edge = &result.edges[0];
        assert_eq!(result.design_factor, 0.5);
        assert!(rel(edge.checks[0].allowable_mpa, 0.5 * 0.8 * edge.smys_mpa) < 1e-12);
        let code_limit = if code == "B31.4" {
            "Additive longitudinal stress"
        } else {
            "Longitudinal stress"
        };
        assert!(
            rel(
                stress_check(edge, code_limit).allowable_mpa,
                0.75 * edge.smys_mpa
            ) < 1e-12
        );
    }
}

#[test]
fn unrestrained_pipeline_ranges_include_hot_to_cold_and_equivalent_cycles() {
    let mut net = line();
    for (i, node) in net.nodes.iter_mut().enumerate().skip(5) {
        node.position = [5.0, (i - 5) as f64, 0.0];
    }
    net.conditions[0].id = "HOT".into();
    net.conditions[0].cycles = 20_000;
    net.conditions[0].pressure_pa = 0.0;
    net.conditions[0].temperature_c = INSTALL_C + 35.0;
    let mut cold = net.clone();
    cold.conditions[0].id = "COLD".into();
    cold.conditions[0].temperature_c = INSTALL_C - 35.0;
    let mut both = net.clone();
    both.conditions.push(cold.conditions[0].clone());
    for code in [gas_code(), PipelineCode::B31_4] {
        let a = run(&net, code, AxialRestraint::Unrestrained);
        let b = run(&cold, code, AxialRestraint::Unrestrained);
        let res = run(&both, code, AxialRestraint::Unrestrained);
        let edge = &res.edges[0];
        let se = edge.expansion_range_mpa;
        let mat = &net.materials["x52"];
        let ratio = mat.modulus_mpa(INSTALL_C - 35.0) / mat.modulus_mpa(INSTALL_C);
        let hot = a.edges[0].expansion_range_mpa * if code == gas_code() { ratio } else { 1.0 };
        let cold = b.edges[0].expansion_range_mpa;
        assert!(
            se > 1.0 && rel(se, hot + cold) < 1e-9,
            "{code:?}: {se} vs {hot} + {cold}"
        );
        let states = edge.expansion_range.as_ref().unwrap();
        assert_eq!(states.from_condition.as_deref(), Some("HOT"));
        assert_eq!(states.to_condition, "COLD");
        if code == gas_code() {
            let n = net.conditions[0].cycles as f64 * (1.0 + (hot / se).powi(5) + (cold / se).powi(5));
            let f = (6.0 * n.powf(-0.2)).min(1.0);
            let su = net.materials["x52"].tensile_strength_mpa().unwrap();
            let sl = stress_check(edge, "Longitudinal stress").stress_mpa;
            assert!(
                rel(
                    stress_check(edge, "Expansion stress range").allowable_mpa,
                    f * (2.5 * 0.33 * su - sl)
                ) < 1e-9
            );
        }
    }
}

#[test]
fn b31_4_restrained_has_a_separate_thermal_expansion_limit() {
    let net = line();
    let e = expected(&net);
    let res = run(&net, PipelineCode::B31_4, AxialRestraint::Restrained);
    let thermal = stress_check(&res.edges[0], "Restrained thermal expansion stress");
    assert!(rel(thermal.stress_mpa, e.thermal) < 1e-12);
    assert!(rel(thermal.allowable_mpa, 0.90 * e.smys) < 1e-12);
}

#[test]
fn pipeline_geometry_survives_condition_ranges_and_is_scoped_to_the_beam_checks() {
    let mut net = line();
    let mut cold = net.conditions[0].clone();
    cold.id = "COLD".into();
    cold.temperature_c = INSTALL_C;
    net.conditions.push(cold);
    // E4 ends at collinear N5, while N7 has a separate pending junction factor.
    let EdgeKind::Pipe { bend_radius_m, .. } = &mut net.edges[3].kind else {
        unreachable!()
    };
    *bend_radius_m = Some(0.45);
    net.stress_data.pending_branch_sifs.insert(7, piping_ir::BranchType::WeldingTee);
    let case = OccasionalLoadCase::seismic("Y", [0.0, 0.1, 0.0]);
    for code in [PipelineCode::B31_4, gas_code()] {
        for restraint in [AxialRestraint::Restrained, AxialRestraint::Unrestrained] {
            let checks_sif = code != PipelineCode::B31_4 || restraint != AxialRestraint::Restrained;
            let opts = PipelineCheckOptions { restraint, ..PipelineCheckOptions::new(code) };
            let solve = |n: &PipingNetwork| {
                let steady = run(n, code, restraint);
                let mut cases = check_pipeline_occasional(n, &linear(), &opts, std::slice::from_ref(&case)).unwrap();
                (steady, cases.pop().unwrap())
            };
            let (steady, occ) = solve(&net);
            assert!(!steady.verified && !steady.passed && steady.max_ratio < 1.0);
            assert!(!occ.verified && !occ.passed && occ.max_ratio < 1.0);
            assert_eq!(steady.geometry, occ.geometry);
            assert_eq!(steady.geometry.ignored_bend_nodes, [5].into_iter().collect());
            assert_eq!(steady.geometry.unverified_sif_nodes, [7].into_iter().collect());
            assert_eq!(steady.geometry.sif_check_applies, checks_sif);
            for edge in &steady.edges {
                let id = edge.edge_id;
                assert!(!edge.verified && !edge.passed, "E{id}");
                assert!(!occ.edges.iter().find(|e| e.edge_id == id).unwrap().passed);
            }
            let mut straight = net.clone();
            if let EdgeKind::Pipe { bend_radius_m, .. } = &mut straight.edges[3].kind {
                *bend_radius_m = None;
            }
            let (sif, sif_occ) = solve(&straight);
            assert_eq!(sif.verified, !checks_sif);
            assert_eq!(sif.passed, !checks_sif);
            assert_eq!(sif_occ.verified, !checks_sif);
            assert_eq!(sif_occ.passed, !checks_sif);
            assert_eq!(sif.max_ratio, steady.max_ratio);
            assert_eq!(sif_occ.max_ratio, occ.max_ratio);
            for (a, b) in steady.edges.iter().zip(&sif.edges) {
                let held = checks_sif && matches!(b.edge_id, 6 | 7);
                assert_eq!(b.verified, !held, "E{}", b.edge_id);
                assert_eq!(b.passed, !held);
                assert_eq!(sif_occ.edges.iter().find(|e| e.edge_id == b.edge_id).unwrap().passed, !held);
                assert_eq!(a.checks, b.checks);
                assert_eq!(a.required_wall_m, b.required_wall_m);
            }
        }
    }
}
