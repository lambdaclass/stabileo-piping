//! Response spectrum as an occasional load case: member forces, support reactions and the
//! ASME B31.3 §302.3.6 check, against the Euler–Bernoulli cantilever in closed form.

use std::collections::BTreeMap;

use piping_ir::units::GRAVITY;
use piping_ir::{
    lookup_pipe, EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition,
    PipingEdge, PipingNetwork, PipingNode, SupportKind,
};
use piping_stress::dynamics::{
    solve_response_spectrum_occasional, ModalCombinationRule, ModalOptions,
    ResponseSpectrumSpec, SpectrumPoint,
};
use piping_stress::StressOptions;

const L: f64 = 6.0;
const SEGMENTS: usize = 24;
const SA_G: f64 = 0.5;

fn cantilever() -> PipingNetwork {
    let node = |i: usize| PipingNode {
        id: i + 1,
        name: None,
        position: [i as f64 * L / SEGMENTS as f64, 0.0, 0.0],
        hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
        support: if i == 0 { SupportKind::Anchor } else { SupportKind::Free },
        imposed_displacement_m: None,
        external_load_kn: None,
    };
    let pipe = |i: usize| PipingEdge {
        hydraulic_data: Default::default(),
        id: i + 1,
        name: None,
        from: i + 1,
        to: i + 2,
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
        name: "spectrum-cantilever".into(),
        install_temperature_c: 21.0,
        fluid: Fluid::water_20c(),
        materials: BTreeMap::from([("m".to_string(), MaterialSpec::a106_gr_b())]),
        conditions: vec![OperatingCondition {
            id: "OPE".into(),
            name: "OPE".into(),
            temperature_c: 21.0,
            pressure_pa: 0.0,
            cycles: 7000,
        }],
        nodes: (0..=SEGMENTS).map(node).collect(),
        edges: (0..SEGMENTS).map(pipe).collect(),
        stress_data: Default::default(),
        obstacles: vec![],
    }
}

/// First-mode integrals of the clamped–free beam, ∫φ, ∫φ², ∫φ·x over [0, L] (Simpson).
fn cantilever_mode_integrals() -> (f64, f64, f64) {
    let bl = 1.875_104_068_711_961;
    let b = bl / L;
    let sigma = (bl.cosh() + bl.cos()) / (bl.sinh() + bl.sin());
    let phi = |x: f64| (b * x).cosh() - (b * x).cos() - sigma * ((b * x).sinh() - (b * x).sin());
    let n = 2000;
    let h = L / n as f64;
    let (mut a, mut b2, mut c) = (0.0, 0.0, 0.0);
    for k in 0..=n {
        let x = k as f64 * h;
        let w = if k == 0 || k == n { 1.0 } else if k % 2 == 1 { 4.0 } else { 2.0 };
        let p = phi(x);
        a += w * p;
        b2 += w * p * p;
        c += w * p * x;
    }
    (a * h / 3.0, b2 * h / 3.0, c * h / 3.0)
}

fn record(qty: &str, reference: f64, computed: f64, tol: f64) {
    let pass = (computed - reference).abs() <= tol * reference.abs();
    piping_vv::record(
        env!("CARGO_CRATE_NAME"),
        qty,
        reference,
        computed,
        piping_vv::Tol::Rel(tol),
        pass,
    );
    assert!(pass, "{qty}: computed {computed}, reference {reference}");
}

/// Flat spectrum S_a = 0.5 g along Y on a water-filled DN150 cantilever. The first bending
/// pair (Y and Z, same frequency) is combined by CQC, which for equal frequencies (ρ = 1)
/// is the single-mode response. Closed form for the first mode of a uniform cantilever:
/// base shear V = m·S_a·(∫φ)²/∫φ² (= 0.6131·m·L·S_a), base moment
/// M = m·S_a·∫φ·∫φx/∫φ²; the anchor end of the first pipe carries S_occ = M/Z.
#[test]
fn cantilever_spectrum_member_forces_and_reactions_match_the_first_mode() {
    let net = cantilever();
    let spectrum = ResponseSpectrumSpec {
        points: vec![
            SpectrumPoint { period_s: 0.0, sa_g: SA_G },
            SpectrumPoint { period_s: 10.0, sa_g: SA_G },
        ],
        direction: [0.0, 1.0, 0.0],
        damping_ratio: 0.05,
        combination_rule: ModalCombinationRule::Cqc,
        scale_factor: 1.0,
    };
    let modal_opts = ModalOptions { num_modes: 2, min_mass_participation: 0.5, ..ModalOptions::default() };
    let r = solve_response_spectrum_occasional(
        &net,
        &net.conditions[0],
        &modal_opts,
        &spectrum,
        &StressOptions::default(),
        1.33,
    )
    .unwrap();

    let m_per_m = r.spectrum.modal.total_mass_kg / 1000.0 / L; // t/m
    let sa = SA_G * GRAVITY;
    let (int_phi, int_phi2, int_phix) = cantilever_mode_integrals();
    let v_ref = m_per_m * sa * int_phi * int_phi / int_phi2;
    let m_ref = m_per_m * sa * int_phi * int_phix / int_phi2;
    assert!((v_ref / (m_per_m * L * sa) - 0.6131).abs() < 1e-3);

    let anchor = r.occasional.reactions.iter().find(|x| x.node_id == 1).unwrap();
    record("cantilever spectrum base shear vs first-mode closed form, kN", v_ref, anchor.occ_force_kn[1], 0.002);
    record("cantilever spectrum base moment vs first-mode closed form, kN·m", m_ref, anchor.occ_moment_knm[2], 0.002);
    // The reaction equals the modal base shear M_eff·S_a of the spectrum summary: the
    // inertia load includes the consistent-mass coupling of the anchored node (M_fr·φ),
    // which goes straight into the support.
    record(
        "spectrum base shear: reaction vs modal M_eff·S_a, kN",
        r.spectrum.base_shear_kn[1],
        anchor.occ_force_kn[1],
        1e-9,
    );
    // The static solve of each mode reproduces Γ·S_a/ω²·φ.
    record(
        "spectrum peak displacement: static modal solve vs Γ·S_a/ω²·φ, m",
        r.spectrum.max_displacement_m,
        r.occasional.max_occ_displacement_m,
        1e-6,
    );

    let dims = lookup_pipe(150, "40").unwrap();
    let (d, di) = (dims.od_m, dims.od_m - 2.0 * dims.wall_m);
    let z = std::f64::consts::PI * (d.powi(4) - di.powi(4)) / (32.0 * d);
    let first = r.occasional.edges.iter().find(|e| e.edge_id == 1).unwrap();
    record(
        "cantilever spectrum S_occ at the anchor vs M/Z, MPa",
        anchor.occ_moment_knm[2] / z / 1000.0,
        first.s_occ_mpa,
        1e-6,
    );
    assert!((first.total_stress_mpa - (first.sl_mpa + first.s_occ_mpa)).abs() < 1e-9);
    assert!(r.occasional.warnings.iter().any(|w| w.contains("no missing-mass term")));
}

/// For a tip step F, the undamped first-mode peak is at half a period.
/// phi(L) = 2. Integrating the modal restoring load gives the base resultants.
#[test]
fn cantilever_transient_tip_step_matches_closed_form() {
    use piping_stress::dynamics::{solve_modal_piping, transient::{solve, LegHistory}};
    let net = cantilever();
    let opts = ModalOptions { num_modes: 2, damping_ratio: 0., ..Default::default() };
    let modal = solve_modal_piping(&net, &opts).unwrap();
    let period = modal.modes[0].period_s;
    let times: Vec<_> = (0..=500).map(|i| i as f64 * period / 1000.).collect();
    let force_n = 1000.;
    let thrusts = vec![[0., force_n]; times.len()];
    let leg = LegHistory { nodes: [1,SEGMENTS+1], axis:[0.,1.,0.], thrusts:&thrusts };
    let h = solve(&net,&net.conditions[0],&StressOptions::default(),&opts,&times,&[leg],&[]).unwrap();
    let (a,b,c) = cantilever_mode_integrals();
    let scale = 4. * force_n / b;
    let support = h.support_peaks.iter().find(|r| r.node_id == 1).unwrap();
    let tol = 0.003;
    record("transient step base shear, kN", -scale*a/1000., support.force_kn[1], tol);
    record("transient step base moment, kN m", -scale*c/1000., support.moment_knm[2], tol);
    let dims = lookup_pipe(150, "40").unwrap();
    let (d,di) = (dims.od_m, dims.od_m-2.*dims.wall_m);
    let z = std::f64::consts::PI*(d.powi(4)-di.powi(4))/(32.*d);
    let edge = h.edge_peaks.iter().find(|e| e.stress.edge_id == 1).unwrap();
    record("transient step root stress, MPa", scale*c/z/1e6, edge.stress.s_occ_mpa, tol);
    record("transient time of peak, s",period/2.,edge.time_s,tol);
    let tip = 2.*scale/(modal.total_mass_kg/L)/modal.modes[0].omega_rad_s.powi(2);
    record("transient step tip, m",tip,*h.max_displacement_m.last().unwrap(),tol);
}

#[test]
fn coarse_time_history_keeps_estimates_without_passing_edges() {
    use piping_stress::dynamics::transient::{solve, LegHistory, VerificationIssue};
    let net = cantilever();
    let opts = ModalOptions { num_modes: 2, ..Default::default() };
    let thrusts = [[0., 0.], [0., 1.]];
    for (step, coarse) in [(0.00001, false), (1., true)] {
        let leg = LegHistory { nodes: [1, SEGMENTS + 1], axis: [0., 1., 0.], thrusts: &thrusts };
        let h = solve(&net, &net.conditions[0], &StressOptions::default(), &opts, &[0., step], &[leg], &[]).unwrap();
        assert_eq!(h.verification_issues.contains(&VerificationIssue::CoarseTimeStep), coarse);
        assert_eq!(h.verified, !coarse);
        assert!(!h.edge_peaks.is_empty());
        assert!(h.edge_peaks.iter().all(|e| e.stress.ratio < 1.0 && e.stress.passed == h.verified));
    }
}
