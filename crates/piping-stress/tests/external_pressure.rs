//! ASME B31.3-2022 §304.1.3 straight pipe under external pressure, by ASME BPVC VIII-1 (2015)
//! UG-28(c) with Section II Part D (2015, metric) Table G and the CS-2 chart.

use std::collections::BTreeMap;

use piping_ir::{
    EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingEdge,
    PipingNetwork, PipingNode, SupportKind,
};
use piping_stress::external_pressure::{
    check, factor_a, factor_b, ExternalPressureChart, ExternalPressureInput,
};
use piping_stress::{solve_stress, StressOptions};

const IN: f64 = 0.0254;
const PSI_KPA: f64 = 6.894_757;

/// PTB-4-2013 Example E4.4.1 (VIII-1 solution): D_o = 92.25 in, t = 1.0 in after corrosion,
/// L = 636 in, CS-2 chart at 300 °F. The example reads A = 0.00019, B = 2700 psi and gives
/// P_a = 39.0 psi; the readings come off the charts, so agreement is to chart precision.
#[test]
fn ptb4_example_e4_4_1_cylinder_under_external_pressure() {
    let r = check(&ExternalPressureInput {
        od_m: 92.25 * IN,
        t_m: 1.0 * IN,
        length_m: 636.0 * IN,
        external_kpa: 0.0,
        chart: ExternalPressureChart::Cs2,
        temp_c: (300.0 - 32.0) / 1.8,
        s_mpa: 138.0,
        sy_mpa: None,
    })
    .unwrap();
    let pa_psi = r.allowable_kpa / PSI_KPA;
    let b_psi = r.factor_b_mpa * 1000.0 / PSI_KPA;
    for (qty, published, computed, tol) in [
        ("PTB-4 E4.4.1 factor A", 0.00019, r.factor_a, 0.05),
        ("PTB-4 E4.4.1 factor B, psi", 2700.0, b_psi, 0.03),
        ("PTB-4 E4.4.1 P_a, psi", 39.0, pa_psi, 0.03),
    ] {
        let pass = (computed - published).abs() <= tol * published;
        piping_vv::record(
            env!("CARGO_CRATE_NAME"),
            qty,
            published,
            computed,
            piping_vv::Tol::Rel(tol),
            pass,
        );
        assert!(pass, "{qty}: computed {computed}, published {published}");
    }
}

/// Points that lie on the tables come back exactly; between them A follows the log-log
/// line of Figure G and B the linear interpolation of UG-28(c) Step 4.
#[test]
fn factors_a_and_b_follow_tables_g_and_cs2() {
    assert_eq!(factor_a(100.0, 2.0), Some(6.41e-4));
    assert_eq!(factor_a(4.0, 50.0), Some(7.20e-2));
    // L/D_o beyond 50 enters at 50; D_o/t outside 4–1000 is not extrapolated.
    assert_eq!(factor_a(100.0, 80.0), factor_a(100.0, 50.0));
    assert_eq!(factor_a(1200.0, 1.0), None);
    // Left of a curve's first point A is past the top of the chart.
    assert_eq!(factor_a(4.0, 1.0), Some(0.1));
    // Between D_o/t = 80 and 100 the value lies between the two curves.
    let (a80, a100, a90) = (
        factor_a(80.0, 2.0).unwrap(),
        factor_a(100.0, 2.0).unwrap(),
        factor_a(90.0, 2.0).unwrap(),
    );
    assert!(a100 < a90 && a90 < a80);

    let cs2 = ExternalPressureChart::Cs2;
    assert_eq!(factor_b(cs2, 150.0, 1.0e-3), Some((84.8, 121.0)));
    // "Up to 150 °C": lower temperatures use the 150 °C line.
    assert_eq!(factor_b(cs2, 20.0, 1.0e-3), factor_b(cs2, 150.0, 1.0e-3));
    // Right of the line, the last tabulated B; left of it, B = A·E/2 with E = 200 GPa.
    assert_eq!(factor_b(cs2, 150.0, 0.5).unwrap().0, 121.0);
    assert_eq!(factor_b(cs2, 150.0, 1.0e-5).unwrap().0, 1.0e-5 * 200.0e3 / 2.0);
    // Between the 425 and 480 °C lines, linear in temperature; above 480 °C no value.
    let b = factor_b(cs2, 452.5, 1.0e-3).unwrap().0;
    assert!((b - (49.0 + 41.4) / 2.0).abs() < 1e-9);
    assert_eq!(factor_b(cs2, 500.0, 1.0e-3), None);
}

/// D_o/t < 10: P_a is the smaller of P_a1 = (2.167/(D_o/t) − 0.0833)·B and
/// P_a2 = 2S/(D_o/t)·(1 − 1/(D_o/t)), S = min(1.5·S, 0.9·S_y) per B31.3 §304.1.3.
#[test]
fn thick_pipe_takes_the_smaller_of_pa1_and_pa2() {
    let input = ExternalPressureInput {
        od_m: 0.1683,
        t_m: 0.1683 / 8.0,
        length_m: 50.0 * 0.1683,
        external_kpa: 1000.0,
        chart: ExternalPressureChart::Cs2,
        temp_c: 100.0,
        s_mpa: 138.0,
        sy_mpa: Some(200.0),
    };
    let r = check(&input).unwrap();
    let a = factor_a(8.0, 50.0).unwrap();
    assert_eq!(r.factor_a, a);
    let b = factor_b(ExternalPressureChart::Cs2, 100.0, a).unwrap().0;
    let pa1 = (2.167 / 8.0 - 0.0833) * b;
    let pa2 = 2.0 * (1.5_f64 * 138.0).min(0.9 * 200.0) / 8.0 * (1.0 - 1.0 / 8.0);
    assert!((r.allowable_kpa - 1000.0 * pa1.min(pa2)).abs() < 1e-9);
    // Without a Table Y-1 value only 1.5·S applies.
    let r = check(&ExternalPressureInput { sy_mpa: None, ..input }).unwrap();
    let pa2 = 2.0 * 1.5 * 138.0 / 8.0 * (1.0 - 1.0 / 8.0);
    assert!((r.allowable_kpa - 1000.0 * pa1.min(pa2)).abs() < 1e-9);
}

fn vacuum_line(dn: u32, schedule: &str, mat: MaterialSpec, pressure_pa: f64) -> PipingNetwork {
    let node = |id, x, support| PipingNode {
        id,
        name: None,
        position: [x, 0.0, 0.0],
        hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
        support,
        imposed_displacement_m: None,
        external_load_kn: None,
    };
    let pipe = |id, from, to| PipingEdge {
        hydraulic_data: Default::default(),
        id,
        name: None,
        from,
        to,
        kind: EdgeKind::Pipe {
            dn,
            schedule: schedule.into(),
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
        name: "vacuum".into(),
        install_temperature_c: 20.0,
        fluid: Fluid::water_20c(),
        materials: BTreeMap::from([("m".to_string(), mat)]),
        conditions: vec![OperatingCondition {
            id: "OPE".into(),
            name: "OPE".into(),
            temperature_c: 120.0,
            pressure_pa,
            cycles: 7000,
        }],
        nodes: vec![
            node(1, 0.0, SupportKind::Anchor),
            node(2, 3.0, SupportKind::Free),
            node(3, 6.0, SupportKind::Anchor),
        ],
        edges: vec![pipe(1, 1, 2), pipe(2, 2, 3)],
        stress_data: Default::default(),
        obstacles: vec![],
    }
}

/// A full-vacuum DN600 Sch 10 line in A106 B is checked by UG-28 instead of failing the
/// pressure check; an unassigned material keeps the edge unverified with a warning.
#[test]
fn vacuum_line_is_checked_by_ug28() {
    let res = solve_stress(
        &vacuum_line(600, "10", MaterialSpec::a106_gr_b(), -101_325.0),
        &StressOptions::default(),
    )
    .unwrap();
    for e in &res.edges {
        let x = e.external_pressure.expect("UG-28 check on a vacuum edge");
        assert_eq!(x.chart, ExternalPressureChart::Cs2);
        assert!((x.external_kpa - 101.325).abs() < 1e-9);
        assert_eq!(x.l_over_do, 50.0);
        assert!((x.do_over_t - 0.6096 / (0.00635 * 0.875)).abs() < 1e-6, "{}", x.do_over_t);
        let b = factor_b(ExternalPressureChart::Cs2, 120.0, x.factor_a).unwrap().0;
        assert!((x.allowable_kpa - 1000.0 * 4.0 * b / (3.0 * x.do_over_t)).abs() < 1e-9);
        assert_eq!(x.pass, x.allowable_kpa >= 101.325);
        assert_eq!(e.pressure_thickness_ok, x.pass);
    }

    let mut custom = MaterialSpec::a106_gr_b();
    custom.grade = piping_ir::MaterialGrade::Custom;
    let res = solve_stress(&vacuum_line(150, "40", custom, -50_000.0), &StressOptions::default())
        .unwrap();
    assert!(res.edges.iter().all(|e| e.external_pressure.is_none() && !e.pressure_thickness_ok));
    assert!(res
        .warnings
        .iter()
        .any(|w| w.contains("no external pressure chart in ASME BPVC II-D Table 1A")));
}
