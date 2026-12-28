//! The dynamic analyses divide the straight pipes, so their results do not depend on how many
//! nodes a span was drawn with. Referents: the bending frequencies of a uniform beam,
//! f = (βL)²/(2πL²)·√(EI/m) (Blevins, Formulas for Natural Frequency and Mode Shape, Table 8-1).

use std::f64::consts::PI;

use piping_ir::{
    lookup_pipe, EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingEdge, PipingNetwork,
    PipingNode, SupportKind,
};
use piping_stress::dynamics::{
    solve_modal_piping, solve_response_spectrum_occasional, ModalOptions, ResponseSpectrumSpec, SpectrumPoint,
};
use piping_stress::StressOptions;

const LENGTH: f64 = 12.0;

/// A 12 m DN 150 pipe along X drawn with `pipes` equal pipes, anchored at the start.
fn line(pipes: usize, end: SupportKind) -> PipingNetwork {
    PipingNetwork {
        version: 1,
        name: "span mesh".into(),
        install_temperature_c: 21.0,
        fluid: Fluid::water_20c(),
        materials: [("steel".to_string(), MaterialSpec::a106_gr_b())].into(),
        conditions: vec![OperatingCondition {
            id: "COLD".into(),
            name: "Cold".into(),
            temperature_c: 21.0,
            pressure_pa: 1.0e6,
            cycles: 7000,
        }],
        nodes: (0..=pipes)
            .map(|i| PipingNode {
                id: i + 1,
                name: None,
                position: [LENGTH * i as f64 / pipes as f64, 0.0, 0.0],
                hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                support: match i {
                    0 => SupportKind::Anchor,
                    i if i == pipes => end.clone(),
                    _ => SupportKind::Free,
                },
                imposed_displacement_m: None,
                external_load_kn: None,
            })
            .collect(),
        edges: (1..=pipes)
            .map(|id| PipingEdge {
                hydraulic_data: Default::default(),
                id,
                name: None,
                from: id,
                to: id + 1,
                material: "steel".into(),
                kind: EdgeKind::Pipe {
                    dn: 150,
                    schedule: "40".into(),
                    roughness_m: 4.5e-5,
                    minor_loss_k: 0.0,
                    bend_radius_m: None,
                    insulation_thickness_m: 0.0,
                    insulation_density_kg_m3: 0.0,
                },
            })
            .collect(),
        stress_data: Default::default(),
        obstacles: vec![],
    }
}

/// Bending frequencies (Hz) of the uniform beam for the roots βL of its ends.
fn beam_frequencies(roots: &[f64]) -> Vec<f64> {
    let d = lookup_pipe(150, "40").unwrap();
    let id = d.od_m - 2.0 * d.wall_m;
    let ei = MaterialSpec::a106_gr_b().e_ambient() * 1e6 * PI / 64.0 * (d.od_m.powi(4) - id.powi(4));
    let metal = PI / 4.0 * (d.od_m.powi(2) - id.powi(2));
    let m = MaterialSpec::a106_gr_b().density_kg_m3 * metal
        + Fluid::water_20c().density_kg_m3 * PI / 4.0 * id.powi(2);
    roots.iter().map(|r| r * r / (2.0 * PI * LENGTH * LENGTH) * (ei / m).sqrt()).collect()
}

#[test]
fn bending_frequencies_do_not_depend_on_how_the_span_is_drawn() {
    let fixed_free = beam_frequencies(&[1.875_104_07, 4.694_091_13, 7.854_757_44, 10.995_540_73]);
    let fixed_fixed = beam_frequencies(&[4.730_040_74, 7.853_204_62, 10.995_607_8, 14.137_165_5]);
    for (end, exact, name) in
        [(SupportKind::Free, fixed_free, "cantilever"), (SupportKind::Anchor, fixed_fixed, "fixed-fixed")]
    {
        for pipes in [1, 3] {
            let res = solve_modal_piping(&line(pipes, end.clone()), &ModalOptions::default()).expect("modes");
            for (i, f) in exact.iter().enumerate() {
                // Every bending mode comes twice, once in each plane.
                for m in &res.modes[2 * i..2 * i + 2] {
                    let pass = (m.frequency_hz / f - 1.0).abs() < 0.005;
                    piping_vv::record(
                        env!("CARGO_CRATE_NAME"),
                        &format!("{name} drawn with {pipes} pipes, bending frequency {} [Hz]", i + 1),
                        *f,
                        m.frequency_hz,
                        piping_vv::Tol::Rel(0.005),
                        pass,
                    );
                    assert!(pass, "{name}, {pipes} pipes: {} vs {f}", m.frequency_hz);
                }
            }
        }
    }
}

/// The member forces, the sustained stress and the support reactions of a spectrum run come
/// from the divided model and are reported per edge and node of the network.
#[test]
fn spectrum_stresses_do_not_depend_on_how_the_span_is_drawn() {
    let spectrum = ResponseSpectrumSpec {
        points: vec![SpectrumPoint { period_s: 0.01, sa_g: 0.5 }, SpectrumPoint { period_s: 10.0, sa_g: 0.5 }],
        direction: [0.0, 1.0, 0.0],
        ..Default::default()
    };
    let solve = |pipes| {
        let net = line(pipes, SupportKind::Anchor);
        let res = solve_response_spectrum_occasional(
            &net,
            &net.conditions[0],
            &ModalOptions::default(),
            &spectrum,
            &StressOptions::default(),
            1.33,
        )
        .expect("spectrum");
        let edges = &res.occasional.edges;
        assert_eq!(edges.len(), pipes);
        let worst = edges.iter().map(|e| e.total_stress_mpa).fold(0.0, f64::max);
        (worst, res.spectrum.total_base_shear_kn)
    };
    let ((one, shear_one), (many, shear_many)) = (solve(1), solve(12));
    assert!(one > 10.0 && (one / many - 1.0).abs() < 0.01, "{one} vs {many} MPa");
    assert!((shear_one / shear_many - 1.0).abs() < 0.01, "{shear_one} vs {shear_many} kN");
}

/// A short cantilever reaches the frequency cap without needing 64 elements.
/// This exercises the frequency safeguard separately from the long-span limit.
#[test]
fn high_frequency_modes_mark_the_modal_mesh_as_limited() {
    let mut net = line(1, SupportKind::Free);
    let opts = ModalOptions::default();
    assert!(!solve_modal_piping(&net, &opts).unwrap().span_mesh_limited);
    net.nodes[1].position[0] = 0.1;
    let result = solve_modal_piping(&net, &opts).unwrap();
    assert!(result.span_mesh_limited);
    assert!(result.warnings.iter().any(|w| w.contains("capped at 10000 Hz")));
}

#[test]
fn transient_mesh_reports_the_final_target_and_distinguishes_both_limits() {
    use piping_stress::dynamics::transient::{solve, LegHistory, VerificationIssue};

    let check = |net: &PipingNetwork, num_modes, ids: &[usize], frequency_limit| {
        let modal = ModalOptions { num_modes, ..Default::default() };
        let thrusts = [[0., 0.], [0., 1.]];
        let leg = LegHistory { nodes: [1, 2], axis: [0., 1., 0.], thrusts: &thrusts };
        let h = solve(net, &net.conditions[0], &StressOptions::default(), &modal, &[0., 1e-8], &[leg], &[])
            .unwrap();
        let mesh = &h.mesh_refinement;
        assert_eq!(mesh.limited_edge_ids, ids);
        assert_eq!(mesh.highest_hz > mesh.target_hz, frequency_limit);
        assert_eq!(h.verification_issues.contains(&VerificationIssue::SpanMeshLimit),
            !ids.is_empty() || frequency_limit);
        let highest = h.frequencies_hz.iter().copied().fold(0., f64::max);
        assert_eq!(highest, mesh.highest_hz);
        assert_eq!(serde_json::to_value(&h).unwrap()["meshRefinement"], serde_json::json!({
            "limitedEdgeIds": ids, "targetHz": mesh.target_hz, "highestHz": mesh.highest_hz
        }));
        mesh.target_hz
    };
    let mut net = line(1, SupportKind::Free);
    // The default basis needs refinement beyond the first 10 Hz mesh.
    assert!(check(&net, 12, &[], false) > 10.);
    net.nodes[1].position[0] = 0.1;
    assert_eq!(check(&net, 12, &[], true), 10_000.);

    let mut long = line(2, SupportKind::Anchor);
    long.nodes[1].support = SupportKind::Anchor;
    long.nodes[1].position[0] = 250.;
    long.nodes[2].position[0] = 515.;
    long.edges[0].id = 700;
    assert_eq!(check(&long, 4, &[2, 700], false), 10.);
}

#[path = "modal_span_mesh/signed_pulses.rs"]
mod signed_pulses;
