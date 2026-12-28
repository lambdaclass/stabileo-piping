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

    assert_eq!(r.spectrum.modal.min_mass_participation, Some(modal_opts.min_mass_participation));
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
    use piping_stress::dynamics::{solve_modal_piping, transient::{solve_with_recording, LegHistory}};
    let net = cantilever();
    let opts = ModalOptions { num_modes: 2, damping_ratio: 0., ..Default::default() };
    let modal = solve_modal_piping(&net, &opts).unwrap();
    let period = modal.modes[0].period_s;
    let times: Vec<_> = (0..=500).map(|i| i as f64 * period / 1000.).collect();
    let force_n = 1000.;
    let thrusts = vec![[0., force_n]; times.len()];
    let leg = LegHistory { nodes: [1,SEGMENTS+1], axis:[0.,1.,0.], thrusts:&thrusts };
    let h = solve_with_recording(
        &net, &net.conditions[0], &StressOptions::default(), &opts, &times, &[leg], &[], &[], &[1],
    ).unwrap();
    assert_eq!(h.modal_mass.target, opts.min_mass_participation);
    assert_eq!(h.modal_mass.x, modal.cumulative_mass_ratio_x);
    assert_eq!(h.modal_mass.y, modal.cumulative_mass_ratio_y);
    assert_eq!(h.modal_mass.z, modal.cumulative_mass_ratio_z);
    let (a,b,c) = cantilever_mode_integrals();
    let scale = 4. * force_n / b;
    let support = h.support_peaks.iter().find(|r| r.node_id == 1).unwrap();
    let tol = 0.003;
    record("transient step base shear, kN", -scale*a/1000., support.force_kn[1], tol);
    record("transient step base moment, kN m", -scale*c/1000., support.moment_knm[2], tol);
    // Check the signed reaction throughout the rise independently of the
    // recovered peaks. The first-mode step response is proportional to 1−cos(ωt).
    let root = &h.support_history[0];
    for (i, &t) in root.times_s.iter().enumerate() {
        let fraction = (1. - (std::f64::consts::TAU * t / period).cos()) / 2.;
        assert!((root.force_kn[i][1] / (-scale * a / 1000.) - fraction).abs() < tol);
        assert!((root.moment_knm[i][2] / (-scale * c / 1000.) - fraction).abs() < tol);
    }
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
    let opts = ModalOptions { num_modes: 2, min_mass_participation: 0.5, ..Default::default() };
    let thrusts = [[0., 0.], [0., 1.]];
    for (step, coarse) in [(0.00001, false), (1., true)] {
        let leg = LegHistory { nodes: [1, SEGMENTS + 1], axis: [0., 1., 0.], thrusts: &thrusts };
        let h = solve(&net, &net.conditions[0], &StressOptions::default(), &opts, &[0., step], &[leg], &[]).unwrap();
        assert_eq!(h.modal_mass.target, 0.5);
        assert_eq!(h.verification_issues.contains(&VerificationIssue::CoarseTimeStep), coarse);
        // The cantilever's first bending pair is degenerate. Even a fine
        // time grid cannot supply a smaller basis without splitting it.
        assert_eq!(h.reduced_modes, 0);
        assert!(h.reduced_peak_ratio.is_none());
        assert!(h.verification_issues.contains(&VerificationIssue::ModeNotCompared));
        assert!(!h.verified);
        assert!(!h.edge_peaks.is_empty());
        assert!(h.edge_peaks.iter().all(|e| e.stress.ratio < 1.0 && e.stress.passed == h.verified));
    }
}

/// Undamped tip step over half the analytical fundamental period. Compare every time
/// sample against the retained Euler-Bernoulli modes, then bound the omitted tip motion
/// separately by twice the omitted static flexibility. See docs/CORE_3_VALIDATION.md.
#[test]
fn transient_tip_history_separates_time_error_and_modal_truncation() {
    use piping_stress::dynamics::transient::{solve, LegHistory};
    use std::f64::consts::PI;

    let net = cantilever();
    let od: f64 = 0.1683;
    let id = od - 2. * 0.00711;
    let line_mass = PI / 4. * (7850. * (od * od - id * id) + 998.2 * id * id);
    let ei = 202.28e9 * PI / 64. * (od.powi(4) - id.powi(4));
    let force = 1000.;
    let static_tip = force * L.powi(3) / (3. * ei);
    // Roots of cosh(b) cos(b) = -1. Each bending frequency occurs in Y and Z.
    let roots = [1.875_104_068_711_961_f64, 4.694_091_132_974_174];
    let omega = |b: f64| b * b * (ei / line_mass).sqrt() / (L * L);
    let mut previous_tail = 1.;
    for pairs in [1, 2] {
        let opts = ModalOptions {
            num_modes: 2 * pairs,
            damping_ratio: 0.,
            ..Default::default()
        };
        let retained = &roots[..pairs];
        let tail = 2. * (1. - retained.iter().map(|b| 12. / b.powi(4)).sum::<f64>());
        assert!(tail > 0. && tail < previous_tail);
        previous_tail = tail;
        let mut coarse_error = 0.;
        for steps in [64, 512] {
            let times: Vec<_> = (0..=steps)
                .map(|i| PI * i as f64 / (steps as f64 * omega(roots[0])))
                .collect();
            let thrusts = vec![[0., force]; times.len()];
            let leg = LegHistory {
                nodes: [1, SEGMENTS + 1],
                axis: [0., 1., 0.],
                thrusts: &thrusts,
            };
            let h = solve(
                &net,
                &net.conditions[0],
                &StressOptions::default(),
                &opts,
                &times,
                &[leg],
                &[],
            )
            .unwrap();
            assert_eq!(h.frequencies_hz.len(), 2 * pairs);
            assert_eq!(h.max_displacement_m.len(), times.len());
            let mut error = 0_f64;
            for (time, displacement) in times.iter().zip(&h.max_displacement_m) {
                let exact = retained
                    .iter()
                    .map(|&b| 12. * (1. - (omega(b) * time).cos()) / b.powi(4))
                    .sum::<f64>();
                assert!(displacement.is_finite());
                error = error.max((displacement / static_tip - exact).abs());
            }
            println!("{pairs} pairs, {steps} steps: max error / static = {error}, omitted bound = {tail}");
            let tol = piping_vv::Tol::Abs(if steps == 64 { 0.01 } else { 0.001 });
            let pass = tol.accepts(0., error);
            let label = format!(
                "{pairs} bending pair(s), {steps} steps, max retained response error / static tip"
            );
            piping_vv::record(env!("CARGO_CRATE_NAME"), &label, 0., error, tol, pass);
            assert!(pass, "{label}: {error}");
            if steps == 64 {
                coarse_error = error;
            } else {
                assert!(
                    error < coarse_error,
                    "refining time did not reduce the error"
                );
            }
        }
    }
}

const ARMS: [[f64; 2]; 3] = [
    [1., 0.],
    [-0.5, 0.866_025_403_784_438_6],
    [-0.5, -0.866_025_403_784_438_6],
];
const ARM_SPANS: usize = 12;

fn three_arms() -> PipingNetwork {
    let mut net = cantilever();
    net.name = "Three radial arms".into();
    net.nodes.truncate(1);
    net.nodes[0].support = SupportKind::Free;
    let template = net.edges[0].clone();
    net.edges.clear();
    for [x, y] in ARMS {
        let mut from = 1;
        for j in 1..=ARM_SPANS {
            let len = L * j as f64 / ARM_SPANS as f64;
            let id = net.nodes.len() + 1;
            net.nodes.push(PipingNode {
                id,
                position: [len * x, len * y, 0.],
                support: if j == ARM_SPANS {
                    SupportKind::Anchor
                } else {
                    SupportKind::Free
                },
                ..net.nodes[0].clone()
            });
            net.edges.push(PipingEdge {
                id: net.edges.len() + 1,
                from,
                to: id,
                ..template.clone()
            });
            from = id;
        }
    }
    net
}

/// At a rigid three-way junction, symmetry divides a vertical step equally and prevents
/// junction rotation. Each arm is a clamped-guided beam. Compare all samples and the
/// simultaneous anchor shear and moment at the shear peak, with one to three participating
/// modes. See docs/CORE_3_BRANCHED_TRANSIENT.md for the derivation and tolerances.
#[test]
fn branched_transient_reference() {
    use piping_stress::dynamics::transient::{solve, LegHistory, VerificationIssue};
    use std::f64::consts::PI;

    let net = three_arms();
    let stress = StressOptions {
        enable_tee_fittings: false,
        ..Default::default()
    };
    let od: f64 = 0.1683;
    let id = od - 2. * 0.00711;
    let line_mass = PI / 4. * (7850. * (od * od - id * id) + 998.2 * id * id);
    let inertia = PI * (od.powi(4) - id.powi(4)) / 64.;
    let z = 2. * inertia / od;
    let ei = 202.28e9 * inertia;
    let force = 1000.;
    let arm_force = force / 3.;
    // Dimensionless roots of tan(b) = -tanh(b). The coordinate runs from anchor to junction.
    let roots = [
        2.365_020_372_431_352_f64,
        5.497_803_919_000_835,
        8.639_379_828_699_742,
    ];
    let omega = |b: f64| b * b * (ei / line_mass).sqrt() / (L * L);
    let duration = PI / omega(roots[0]);
    let modes = roots.map(|b| {
        let sigma = (b.sinh() + b.sin()) / (b.cosh() - b.cos());
        let phi: [f64; ARM_SPANS + 1] = std::array::from_fn(|j| {
            let x = b * j as f64 / ARM_SPANS as f64;
            x.cosh() - x.cos() - sigma * (x.sinh() - x.sin())
        });
        // Integral of phi squared over the arm is L. Coefficients at the anchor are
        // EI times the third derivative (Z force) and second derivative (bending moment).
        let amplitude = arm_force * phi[ARM_SPANS] / (line_mass * L * omega(b).powi(2));
        let shear = -2. * ei * sigma * (b / L).powi(3);
        let bending = 2. * ei * (b / L).powi(2);
        (omega(b), phi, amplitude, shear, bending)
    });

    // The other modes are orthogonal to the symmetric junction thrust. Both grids
    // end at the analytical half-period and resolve the highest retained frequency.
    for (num_modes, active) in [(1, 1), (7, 2), (16, 3)] {
        let opts = ModalOptions {
            num_modes,
            damping_ratio: 0.,
            ..Default::default()
        };
        let response = |t: f64| {
            let mut motion = [0.; ARM_SPANS + 1];
            let (mut shear, mut moment) = (0., 0.);
            for (w, phi, amplitude, v, m) in &modes[..active] {
                let q = amplitude * (1. - (w * t).cos());
                for (uz, p) in motion.iter_mut().zip(phi) {
                    *uz += q * p;
                }
                shear += q * v;
                moment += q * m;
            }
            let max = motion.iter().map(|u| u.abs()).fold(0., f64::max);
            (max, shear, moment)
        };
        let mut prior_error = f64::INFINITY;
        for steps in [192, 1536] {
            let times: Vec<_> = (0..=steps)
                .map(|i| duration * i as f64 / steps as f64)
                .collect();
            let thrusts = vec![[force, 0.]; times.len()];
            let leg = LegHistory {
                nodes: [1, 2],
                axis: [0., 0., 1.],
                thrusts: &thrusts,
            };
            let h = solve(
                &net,
                &net.conditions[0],
                &stress,
                &opts,
                &times,
                &[leg],
                &[],
            )
            .unwrap();
            let label = format!("Modes {num_modes}, {steps} steps");
            let tol = if steps == 192 { 0.01 } else { 0.002 };
            assert_eq!(h.frequencies_hz.len(), num_modes);
            assert_eq!(h.max_displacement_m.len(), times.len());
            assert_eq!(h.support_peaks.len(), 3);
            record(
                &format!("{label} highest symmetric frequency [Hz]"),
                omega(roots[active - 1]) / (2. * PI),
                h.frequencies_hz[[0, 6, 12][active - 1]],
                0.001,
            );
            let load_warnings = h
                .warnings
                .iter()
                .filter(|w| w.starts_with("Mode-sensitive support load"))
                .collect::<Vec<_>>();
            assert_eq!(load_warnings.len(), if active == 1 { 0 } else { 3 });
            if num_modes == 1 {
                assert_eq!(h.reduced_modes, 0);
                assert_eq!(h.reduced_peak_ratio, None);
                assert!(!h.verified);
                assert_eq!(h.verification_issues, [VerificationIssue::ModeNotCompared]);
                assert!(!h.edge_peaks.is_empty());
                assert!(h.edge_peaks.iter().all(|p| !p.stress.passed));
            } else {
                assert!(h.reduced_modes > 0 && h.reduced_peak_ratio.is_some());
                assert!(h.verified && h.verification_issues.is_empty());
            }
            let mut error = 0_f64;
            let mut peak = 0_f64;
            let mut peak_moment = 0_f64;
            for (&t, &computed) in times.iter().zip(&h.max_displacement_m) {
                let (expected, _, m) = response(t);
                peak_moment = peak_moment.max(m.abs());
                assert!(computed.is_finite());
                error = error.max((computed - expected).abs());
                peak = peak.max(expected);
            }
            let motion_tol = piping_vv::Tol::Abs(if steps == 192 { 0.003 } else { 0.0003 });
            let pass = motion_tol.accepts(0., error / peak);
            piping_vv::record(
                env!("CARGO_CRATE_NAME"),
                &format!("{label} max history error / peak travel"),
                0.,
                error / peak,
                motion_tol,
                pass,
            );
            assert!(pass, "{label} relative history error {}", error / peak);

            assert!(error < prior_error, "{label} did not improve on refinement");
            prior_error = error;

            // Support reactions are sampled at midpoints. Moments are simultaneous with
            // peak force, not independently enveloped. Project onto each local bending axis.
            let (t_peak, shear, moment) = times
                .windows(2)
                .map(|pair| {
                    let t = (pair[0] + pair[1]) / 2.;
                    let (_, v, m) = response(t);
                    (t, v, m)
                })
                .max_by(|a, b| a.1.abs().total_cmp(&b.1.abs()))
                .unwrap();
            for (arm, [x, y]) in ARMS.into_iter().enumerate() {
                let node_id = 1 + (arm + 1) * ARM_SPANS;
                if num_modes == 16 {
                    assert_eq!(h.reduced_modes, 8);
                    assert!(load_warnings
                        .iter()
                        .any(|warning| warning.contains(&format!("at N{node_id}:"))
                            && warning.contains("with 8 modes")
                            && warning.contains("with 16 modes")));
                }
                let r = h
                    .support_peaks
                    .iter()
                    .find(|r| r.node_id == node_id)
                    .unwrap();
                record(
                    &format!("{label} N{node_id} Fz [kN]"),
                    shear / 1000.,
                    r.force_kn[2],
                    tol,
                );
                record(
                    &format!("{label} N{node_id} bending [kN m]"),
                    moment / 1000.,
                    y * r.moment_knm[0] - x * r.moment_knm[1],
                    tol,
                );
                assert!((r.time_s - t_peak).abs() <= 1.01 * duration / steps as f64);
                assert!(r.force_kn[0].hypot(r.force_kn[1]) < 1e-8);
                assert!((x * r.moment_knm[0] + y * r.moment_knm[1]).abs() < 1e-8);
                assert!(r.moment_knm[2].abs() < 1e-8);
                // For this loading, the anchor end governs its adjacent span.
                // The stress envelope uses all sample times, unlike the support peak.
                let edge_id = node_id - 1;
                let root = h
                    .edge_peaks
                    .iter()
                    .find(|e| e.stress.edge_id == edge_id)
                    .unwrap();
                record(
                    &format!("{label} E{edge_id} anchor stress [MPa]"),
                    peak_moment / z / 1e6,
                    root.stress.s_occ_mpa,
                    tol,
                );
                if arm == 0 {
                    let travel_mm = 1000. * h.max_displacement_m.iter().copied().fold(0., f64::max);
                    println!(
                        "{label}, peak {travel_mm:.6} mm, Fz {:.6} kN, bending {:.6} kN m, stress {:.6} MPa",
                        r.force_kn[2], -r.moment_knm[1], root.stress.s_occ_mpa
                    );
                }
            }
        }
    }
}

/// The reduced history must use its own device forces. Compare its warning against a
/// separate solve with the smaller basis and a load applied directly to one restraint.
#[test]
fn branched_damper_warning_matches_an_independent_smaller_run() {
    use piping_stress::dynamics::transient::{solve, Damper, LegHistory};
    let net = three_arms();
    let times: Vec<_> = (0..=512).map(|i| i as f64 * 0.09 / 512.).collect();
    let thrusts = vec![[1000., 30.]; times.len()];
    let axis = [0., 0., 1.];
    let run = |num_modes| {
        let stress = StressOptions {
            enable_tee_fittings: false,
            ..Default::default()
        };
        let modal = ModalOptions {
            num_modes,
            damping_ratio: 0.,
            ..Default::default()
        };
        let leg = LegHistory { nodes: [1, ARM_SPANS + 1], axis, thrusts: &thrusts };
        let damper = Damper { node_id: 1, axis, damping_ns_m: 5000., deadband_m_s: 0.001 };
        solve(&net, &net.conditions[0], &stress, &modal, &times, &[leg], &[damper]).unwrap()
    };
    let full = run(16);
    let reduced = run(full.reduced_modes);
    assert_eq!(full.damper_forces_n[0].len(), times.len() - 1);
    assert_ne!(full.damper_forces_n, reduced.damper_forces_n);
    let force = |h: &piping_stress::dynamics::transient::History| {
        h.support_peaks.iter().find(|p| p.node_id == ARM_SPANS + 1).unwrap().force_kn[2].abs()
    };
    let (a, b) = (force(&reduced), force(&full));
    let expected = format!("{a:.6} kN with 8 modes and {b:.6} kN with 16 modes");
    assert!(full.warnings.iter().any(|w| w.contains("at N13:") && w.contains(&expected)), "{expected}, {:?}",full.warnings);
}

fn unequal_arms() -> PipingNetwork {
    let mut net = three_arms();
    for (arm, length) in [4.5, 6., 7.5].into_iter().enumerate() {
        for node in &mut net.nodes[1 + arm * ARM_SPANS..=(arm + 1) * ARM_SPANS] {
            node.position = node.position.map(|x| x * length / L);
        }
    }
    net
}

#[test]
fn asymmetric_damped_arms() {
    use piping_stress::dynamics::transient::{solve, LegHistory};

    #[derive(serde::Deserialize)]
    struct Reference {
        hz: Vec<f64>,
        travel: [f64; 25],
        // Time, Fz, Mx and My, all simultaneous at the indicated peak.
        force: [[f64; 4]; 3],
        moment: [[f64; 4]; 3],
    }
    let reference: [Reference; 2] =
        serde_json::from_str(include_str!("data/asymmetric_arms.json")).unwrap();
    let net = unequal_arms();
    let stress = StressOptions {
        enable_tee_fittings: false,
        ..Default::default()
    };
    let run = |num_modes, steps, anchor_load| {
        let times: Vec<_> = (0..=steps)
            .map(|i| 0.24 * i as f64 / steps as f64)
            .collect();
        let thrusts = vec![[1000., anchor_load]; times.len()];
        let leg = LegHistory {
            nodes: [1, ARM_SPANS + 1],
            axis: [0., 0., 1.],
            thrusts: &thrusts,
        };
        let modal = ModalOptions {
            num_modes,
            damping_ratio: 0.035,
            ..Default::default()
        };
        solve(
            &net,
            &net.conditions[0],
            &stress,
            &modal,
            &times,
            &[leg],
            &[],
        )
        .unwrap()
    };
    // Vertical forcing excites only out-of-plane modes. The independent reference
    // has no in-plane DOFs, so compare against these positions in the 3D spectrum.
    let indices = [0, 2, 4, 5, 8, 10, 12, 13, 15];
    for (num_modes, expected) in [8, 16].into_iter().zip(reference) {
        let mut prior_error = f64::INFINITY;
        for steps in [1200, 4800] {
            let h = run(num_modes, steps, 0.);
            let label = format!("{num_modes} modes, {steps} steps");
            assert_eq!(h.frequencies_hz.len(), num_modes);
            for (&index, &hz) in indices.iter().zip(&expected.hz) {
                assert!(
                    (h.frequencies_hz[index] / hz - 1.).abs() < 0.001,
                    "{label} mode {index}"
                );
            }
            let peak = expected.travel.into_iter().fold(0., f64::max);
            let error = expected
                .travel
                .iter()
                .enumerate()
                .map(|(i, u)| (h.max_displacement_m[i * steps / 24] - u).abs() / peak)
                .fold(0., f64::max);
            eprintln!("{label} motion error {error}");
            assert!(
                error < 0.0001 && error < prior_error,
                "{label} travel {error}"
            );
            prior_error = error;
            for (peaks, rows) in [
                (&h.support_peaks, expected.force),
                (&h.support_moment_peaks, expected.moment),
            ] {
                assert_eq!(peaks.len(), 3);
                for (arm, [time, fz, mx, my]) in rows.into_iter().enumerate() {
                    let id = 1 + (arm + 1) * ARM_SPANS;
                    let r = peaks.iter().find(|p| p.node_id == id).unwrap();
                    let tol = if steps == 1200 { 0.01 } else { 0.005 };
                    let force_error = (r.force_kn[2] / fz - 1.).abs();
                    let moment_error =
                        (r.moment_knm[0] - mx).hypot(r.moment_knm[1] - my) / mx.hypot(my);
                    assert!(
                        force_error < tol && moment_error < tol,
                        "{label} N{id} force {force_error}, moment {moment_error}"
                    );
                    assert!(
                        (r.time_s - time).abs() < 0.24 / steps as f64 + 0.00005,
                        "{label} N{id} time {} vs {time}",
                        r.time_s
                    );
                    assert!(r.force_kn[0].hypot(r.force_kn[1]) < 1e-8);
                    assert!(r.moment_knm[2].abs() < 1e-8);
                }
            }
            assert_eq!(h.support_sensitivity.len(), 3);
            for row in h.support_sensitivity {
                assert!(row.force_sensitive);
                assert_eq!(
                    row.moment_sensitive,
                    row.node_id == 13 || (num_modes == 8 && row.node_id == 37)
                );
            }
        }
    }
    // An additional load applied directly at the fixed anchor changes its force
    // baseline without exciting modes or adding a moment. Only the moment now trips.
    let h = run(16, 1200, 5000.);
    let row = h
        .support_sensitivity
        .iter()
        .find(|r| r.node_id == 13)
        .unwrap();
    assert!(row.moment_sensitive && !row.force_sensitive);
    assert!(h
        .warnings
        .iter()
        .any(|w| w.contains("at N13: peak moment magnitude")));
    let single = run(1, 1200, 0.);
    assert!(single.support_sensitivity.is_empty());
    assert_eq!(single.support_moment_peaks.len(), 3);
}

/// The anchor and the moving tip both have zero damper force. Only the
/// tip can move along the device axis in either retained bending pair.
#[test]
fn damper_modal_motion_distinguishes_an_anchor_from_a_deadband() {
    use piping_stress::dynamics::transient::{solve_with_probes, Damper, LegHistory, LoadModeCheck};
    let net = cantilever();
    let tip = SEGMENTS + 1;
    let axis = [0., 1., 0.];
    let times: Vec<_> = (0..=32).map(|i| i as f64 * 0.0002).collect();
    let thrusts = vec![[0., 1000.]; times.len()];
    let leg = LegHistory { nodes: [1, tip], axis, thrusts: &thrusts };
    let devices = [1, tip].map(|node_id| Damper {
        node_id,
        axis,
        damping_ns_m: 10000.,
        deadband_m_s: if node_id == tip { 1e6 } else { 0. },
    });
    let modal = ModalOptions { num_modes: 4, ..Default::default() };
    let h = solve_with_probes(
        &net, &net.conditions[0], &StressOptions::default(), &modal, &times, &[leg], &devices, &[tip],
    ).unwrap();
    assert_eq!(h.reduced_modes, 2);
    assert!(h.probe_motion[0].translation_m.iter().any(|u| u[1] != 0.));
    assert_eq!(h.damper_mode_check, LoadModeCheck::WithinThreshold);
    assert_eq!(h.damper_summaries.len(), devices.len());
    for (i, summary) in h.damper_summaries.iter().enumerate() {
        assert_eq!(summary.device, devices[i]);
        assert_eq!(summary.full.peak_force_n, 0.);
        assert_eq!(summary.reduced.unwrap().peak_force_n, 0.);
        assert_eq!(summary.force_sensitive, Some(false));
        assert!(!summary.force_difference.unwrap().sensitive);
        let json = serde_json::to_value(summary).unwrap();
        assert_eq!(json["modalMotion"], i == 1);
        assert_eq!(json["reducedModalMotion"], i == 1);
    }
    assert!(h.warnings.iter().any(|w| w.contains("Damper at node 1 has no motion")));
}

/// Independent RK4 integration on a denser spatial mesh. Both devices
/// participate in the same modes and cross their velocity deadbands.
#[test]
fn asymmetric_device_forces_and_work() {
    use piping_stress::dynamics::transient::{solve, Damper, LegHistory};

    #[derive(serde::Deserialize)]
    struct Reference {
        force_n: f64,
        time_s: f64,
        energy_j: f64,
        samples_n: Vec<f64>,
    }
    let reference: [[Reference; 2]; 2] =
        serde_json::from_str(include_str!("data/damper_arms.json")).unwrap();
    let net = unequal_arms();
    let stress = StressOptions {
        enable_tee_fittings: false,
        ..Default::default()
    };
    let devices = [
        Damper {
            node_id: 1,
            axis: [0., 0., 1.],
            damping_ns_m: 5000.,
            deadband_m_s: 0.006,
        },
        Damper {
            node_id: 31,
            axis: [0., 0., -2.],
            damping_ns_m: 12000.,
            deadband_m_s: 0.002,
        },
    ];
    let run = |num_modes, steps| {
        let times: Vec<_> = (0..=steps)
            .map(|i| 0.24 * i as f64 / steps as f64)
            .collect();
        let thrusts = vec![[1000., 0.]; times.len()];
        let leg = LegHistory {
            nodes: [1, ARM_SPANS + 1],
            axis: [0., 0., 1.],
            thrusts: &thrusts,
        };
        let modal = ModalOptions {
            num_modes,
            damping_ratio: 0.035,
            ..Default::default()
        };
        solve(
            &net,
            &net.conditions[0],
            &stress,
            &modal,
            &times,
            &[leg],
            &devices,
        )
        .unwrap()
    };
    let mut errors = [[f64::INFINITY; 2]; 2];
    for steps in [1200, 3600] {
        let h = run(16, steps);
        assert_eq!(h.reduced_modes, 8);
        let smaller = run(8, steps);
        assert_eq!(h.damper_summaries.len(), 2);
        for (i, summary) in h.damper_summaries.iter().enumerate() {
            assert_eq!(summary.device, devices[i]);
            let reduced = summary.reduced.unwrap();
            let separate = smaller.damper_summaries[i].full;
            assert!((reduced.peak_force_n - separate.peak_force_n).abs() < 1e-5);
            assert!((reduced.dissipated_energy_j - separate.dissipated_energy_j).abs() < 1e-7);
            assert_eq!(summary.force_sensitive, Some(i == 0));
            let delta = summary.force_difference.unwrap();
            let (step, max_delta) = smaller.damper_forces_n[i].iter()
                .zip(&h.damper_forces_n[i])
                .enumerate()
                .map(|(j, (a, b))| (j, (a - b).abs()))
                .max_by(|a, b| a.1.total_cmp(&b.1))
                .unwrap();
            assert!((delta.magnitude_n - max_delta).abs() < 1e-5);
            assert!((delta.time_s - (h.times_s[step] + h.times_s[step + 1]) / 2.).abs() < 1e-12);
            assert!((delta.reduced_n - smaller.damper_forces_n[i][step]).abs() < 1e-5);
            assert_eq!(delta.full_n, h.damper_forces_n[i][step]);
            assert_eq!(delta.sensitive, max_delta > (0.05 * summary.full.peak_force_n.abs()).max(0.001));
            for (basis, (response, history)) in [(reduced, &smaller), (summary.full, &h)]
                .into_iter()
                .enumerate()
            {
                let r = &reference[basis][i];
                let forces = &history.damper_forces_n[i];
                assert_eq!(forces.len(), steps);
                assert!(
                    forces.contains(&0.)
                        && forces.iter().any(|&x| x > 0.)
                        && forces.iter().any(|&x| x < 0.)
                );
                assert_eq!(r.samples_n.len(), 48);
                let error = r
                    .samples_n
                    .iter()
                    .enumerate()
                    .map(|(j, f)| {
                        let k = ((2 * j + 1) * (steps / 48) - 1) / 2;
                        (forces[k] - f).abs() / r.force_n.abs()
                    })
                    .fold(0., f64::max);
                let peak = (response.peak_force_n / r.force_n - 1.).abs();
                let energy = (response.dissipated_energy_j / r.energy_j - 1.).abs();
                let time = (response.peak_time_s - r.time_s).abs();
                eprintln!("{steps} basis {basis} device {i}: trace={error}, peak={peak}, work={energy}, time={time}");
                assert!(
                    error < errors[basis][i] && error < if steps == 1200 { 0.001 } else { 0.0005 }
                );
                errors[basis][i] = error;
                assert!(peak < 0.0005 && energy < 0.0001 && time < 0.24 / steps as f64 + 0.00005);
            }
        }
    }
    let single = run(1, 1200);
    use piping_stress::dynamics::transient::LoadModeCheck;
    assert_eq!(single.damper_mode_check, LoadModeCheck::NotCompared);
    assert_eq!(single.support_mode_check, LoadModeCheck::NotCompared);
    for d in single.damper_summaries {
        assert!(d.reduced.is_none() && d.force_sensitive.is_none());
        assert!(d.force_difference.is_none());
        assert_eq!(d.reduced_modal_motion, None);
        let json = serde_json::to_value(&d).unwrap();
        assert_eq!(json.get("reducedModalMotion"), Some(&serde_json::Value::Null));
    }
}

/// A reversing load can leave the two largest magnitudes almost unchanged
/// while the same-time reaction vectors disagree along the way.
#[test]
fn reversing_arms_resolve_synchronous_support_differences() {
    use piping_stress::dynamics::transient::{solve, LegHistory, LoadModeCheck};

    #[derive(serde::Deserialize)]
    struct Reference {
        times: [f64; 5],
        loads: [f64; 5],
        // Per arm: Fz, then (Mx,My). Each row gives time, norm of difference,
        // reduced and full peak norms, then the two vectors at that time.
        same_mesh: [f64; 6],
        comparisons: [Vec<f64>; 6],
    }
    let reference: Reference =
        serde_json::from_str(include_str!("data/reversing_arms.json")).unwrap();
    let net = unequal_arms();
    let stress = StressOptions {
        enable_tee_fittings: false,
        ..Default::default()
    };
    let modal = ModalOptions {
        num_modes: 16,
        damping_ratio: 0.035,
        ..Default::default()
    };
    let mut previous = f64::INFINITY;
    for steps in [1200, 4800] {
        let dt = 0.24 / steps as f64;
        let times: Vec<_> = (0..=steps).map(|i| i as f64 * dt).collect();
        let thrusts: Vec<_> = times
            .iter()
            .map(|&t| {
                let i = reference.times[1..4].partition_point(|&knot| knot < t);
                let fraction =
                    (t - reference.times[i]) / (reference.times[i + 1] - reference.times[i]);
                [
                    reference.loads[i] + fraction * (reference.loads[i + 1] - reference.loads[i]),
                    0.,
                ]
            })
            .collect();
        let leg = LegHistory {
            nodes: [1, 2],
            axis: [0., 0., 1.],
            thrusts: &thrusts,
        };
        let h = solve(
            &net,
            &net.conditions[0],
            &stress,
            &modal,
            &times,
            &[leg],
            &[],
        )
        .unwrap();
        assert_eq!(h.reduced_modes, 8);
        assert_eq!(h.support_sensitivity.len(), 3);
        assert_eq!(h.support_mode_check, LoadModeCheck::Review);
        assert_eq!(h.damper_mode_check, LoadModeCheck::NotCompared);
        let mut error = 0_f64;
        for (arm, s) in h.support_sensitivity.iter().enumerate() {
            assert_eq!(s.node_id, 1 + (arm + 1) * ARM_SPANS);
            assert!(!s.force_sensitive && !s.moment_sensitive);
            let norm = |v: [f64; 3]| v[0].hypot(v[1]).hypot(v[2]);
            for (j, (d, reduced, full)) in [
                (
                    s.force_difference,
                    s.reduced_force_peak.force_kn,
                    h.support_peaks[arm].force_kn,
                ),
                (
                    s.moment_difference,
                    s.reduced_moment_peak.moment_knm,
                    h.support_moment_peaks[arm].moment_knm,
                ),
            ]
            .into_iter()
            .enumerate()
            {
                let r = &reference.comparisons[2 * arm + j];
                let axes: &[usize] = if j == 0 { &[2] } else { &[0, 1] };
                let label = format!("steps {steps} N{} field {j}", s.node_id);
                let time_error = (d.time_s - r[0]).abs();
                let diff_error = (d.magnitude - r[1]).abs() / r[3];
                eprintln!("{label} dt {time_error:.7} norm error {diff_error:.7}");
                assert_eq!(d.sensitive, r[1] > 0.05 * r[3], "{label}");
                assert!(time_error < dt + 0.000025, "{label}");
                assert!(diff_error < 0.002, "{label}");
                let temporal_error = (d.magnitude - reference.same_mesh[2 * arm + j]).abs() / r[3];
                error = error.max(temporal_error);
                for (actual, expected) in [(norm(reduced), r[2]), (norm(full), r[3])] {
                    assert!((actual - expected).abs() / r[3] < 0.005, "{label}");
                }
                for (i, &axis) in axes.iter().enumerate() {
                    for (v, expected) in [(d.reduced, r[4 + i]), (d.full, r[4 + axes.len() + i])] {
                        assert!(
                            (v[axis] - expected).abs() / r[3] < 0.015,
                            "{label} axis {axis} {} vs {expected}",
                            v[axis]
                        );
                    }
                }
            }
        }
        eprintln!("steps {steps} maximum same-mesh error {error}");
        assert!(error < previous && error < 0.001, "{steps} error {error}");
        previous = error;
    }
}

#[test]
fn transient_rejects_overflowing_anchor_reaction_norm_with_or_without_history() {
    use piping_stress::dynamics::transient::{solve_with_recording, LegHistory};
    let net = cantilever();
    let opts = StressOptions::default();
    let modal = ModalOptions { num_modes: 2, ..Default::default() };
    // N1 is fully restrained. The modal excitation vanishes, but the direct
    // reaction is -1e157 kN and its squared norm is not representable.
    let legs = [LegHistory {
        nodes: [1, SEGMENTS + 1],
        axis: [0., 1., 0.],
        thrusts: &[[1e160, 0.]; 2],
    }];
    for ids in [&[][..], &[1][..]] {
        let result = solve_with_recording(
            &net, &net.conditions[0], &opts, &modal, &[0., 0.0002], &legs, &[], &[], ids,
        );
        let err = result.err().expect("invalid support norm accepted");
        assert!(
            err.contains("Non-finite transient support reaction") && err.contains("N1"),
            "{err}"
        );
    }
}

#[test]
fn transient_support_history_reverses_an_applied_anchor_load_at_each_midpoint() {
    use piping_stress::dynamics::transient::{solve_with_recording, LegHistory, MAX_PROBE_SAMPLES};
    let net = cantilever();
    let opts = StressOptions::default();
    let modal = ModalOptions { num_modes: 2, ..Default::default() };
    let times = [0., 0.0002, 0.00056, 0.0011, 0.0012];
    let tip = SEGMENTS + 1;
    // Direct loading of the restrained end excites no motion. Equilibrium
    // gives the opposite of the average applied force, including reversals.
    let legs = [LegHistory {
        nodes: [1, tip],
        axis: [0., -3., 4.],
        thrusts: &[[0., 0.], [2000., 0.], [-3000., 0.], [7000., 0.], [-9000., 0.]],
    }];
    let record = |ids: &[usize]| {
        solve_with_recording(&net, &net.conditions[0], &opts, &modal, &times, &legs, &[], &[tip], ids)
    };
    let h = record(&[tip, 1]).unwrap();
    let [root] = &h.support_history[..] else { panic!("Expected only the anchor") };
    assert_eq!(root.node_id, 1);
    assert_eq!(root.times_s.len(), times.len() - 1);
    assert_eq!(root.force_kn.len(), root.times_s.len());
    assert_eq!(root.moment_knm, [[0.; 3]; 4]);
    for (i, load_kn) in [1., -0.5, 2., -1.].into_iter().enumerate() {
        assert_eq!(root.times_s[i], (times[i] + times[i + 1]) / 2.);
        let [x, y, z] = root.force_kn[i];
        assert_eq!(x, 0.);
        assert!((y - 0.6 * load_kn).abs() < 1e-12);
        assert!((z + 0.8 * load_kn).abs() < 1e-12);
    }
    let mut json = serde_json::to_value(&h).unwrap();
    json.as_object_mut().unwrap().remove("supportHistory").unwrap();
    // Even when no support trace survives, a missing reaction is distinct from
    // no request. A free tip still has its independent motion trace.
    assert_eq!(json["recordingOmissions"], serde_json::json!([
        {"nodeId": tip, "quantity": "supportHistory", "reason": "noReaction"}
    ]));
    assert_eq!(json, serde_json::to_value(record(&[tip]).unwrap()).unwrap());
    json.as_object_mut().unwrap().remove("recordingOmissions").unwrap();
    assert_eq!(json, serde_json::to_value(record(&[]).unwrap()).unwrap());
    assert!(record(&[1, 1]).is_err());
    let large = record(&(1..=MAX_PROBE_SAMPLES / 4 + 1).collect::<Vec<_>>()).unwrap();
    assert!(large.support_history.is_empty());
    assert_eq!(large.recording_omissions.len(), MAX_PROBE_SAMPLES / 4 + 1);
    assert!(large.recording_omissions.iter().enumerate().all(|(i, entry)| {
        use piping_stress::dynamics::transient::{RecordingOmissionReason, RecordingQuantity};
        entry.node_id == i + 1 && entry.quantity == RecordingQuantity::SupportHistory
            && entry.reason == RecordingOmissionReason::SampleLimit
    }));
    assert!(large.warnings.iter().any(|w| w.contains("Support history omitted")));
    assert_eq!(large.probe_motion[0].translation_m, h.probe_motion[0].translation_m);
    assert_eq!(large.governing_ratio, h.governing_ratio);
}

#[test]
fn transient_probes_keep_signed_plant_motion_on_the_full_clock() {
    use piping_stress::dynamics::transient::{solve, solve_with_probes, LegHistory, MAX_PROBE_SAMPLES};
    let net = cantilever();
    let cond = &net.conditions[0];
    let opts = StressOptions::default();
    let modal = ModalOptions { num_modes: 2, damping_ratio: 0., ..Default::default() };
    let times = [0., 0.0002, 0.00056, 0.0011, 0.0012];
    let tip = SEGMENTS + 1;
    let legs = [LegHistory {
        nodes: [1, tip],
        axis: [0., -3., 4.],
        thrusts: &[[0., 1000.]; 5],
    }];
    let record = |ids: &[usize]| solve_with_probes(&net, cond, &opts, &modal, &times, &legs, &[], ids);
    let h = record(&[tip, 1]).unwrap();
    assert_eq!(h.times_s, times);
    let [root, end] = &h.probe_motion[..] else { panic!("Expected both probes") };
    assert_eq!((root.node_id, end.node_id, end.point), (1, tip, "node"));
    assert_eq!(root.translation_m, [[0.; 3]; 5]);
    assert_eq!(end.translation_m.len(), times.len());
    assert_eq!(end.translation_m[0], [0.; 3]);
    for (i, &[x, y, z]) in end.translation_m.iter().enumerate().skip(1) {
        assert!(y < 0. && z > 0. && x.abs() < 1e-12);
        assert!((y / z + 0.75).abs() < 1e-6);
        assert!((x.hypot(y).hypot(z) - h.max_displacement_m[i]).abs() < 1e-12);
    }
    let original = solve(&net, cond, &opts, &modal, &times, &legs, &[]).unwrap();
    let mut json = serde_json::to_value(&h).unwrap();
    json.as_object_mut().unwrap().remove("probeMotion").unwrap();
    assert_eq!(json, serde_json::to_value(&original).unwrap());

    assert!(record(&[tip, tip]).is_err());
    let missing = record(&[tip, 999]).unwrap();
    assert_eq!(missing.probe_motion.len(), 1);
    assert_eq!(missing.probe_motion[0].node_id, tip);
    assert_eq!(serde_json::to_value(&missing.recording_omissions).unwrap(), serde_json::json!([
        {"nodeId": 999, "quantity": "probeMotion", "reason": "stationUnavailable"}
    ]));
    assert!(missing.warnings.iter().any(|w| w.contains("unavailable at N999")));
    let large = record(&(1..=MAX_PROBE_SAMPLES / times.len() + 1).collect::<Vec<_>>()).unwrap();
    assert!(large.probe_motion.is_empty());
    assert_eq!(large.recording_omissions.len(), MAX_PROBE_SAMPLES / times.len() + 1);
    assert!(large.recording_omissions.iter().enumerate().all(|(i, entry)| {
        use piping_stress::dynamics::transient::{RecordingOmissionReason, RecordingQuantity};
        entry.node_id == i + 1 && entry.quantity == RecordingQuantity::ProbeMotion
            && entry.reason == RecordingOmissionReason::SampleLimit
    }));
    assert!(large.warnings.iter().any(|w| w.contains("Probe motion omitted")));
    assert_eq!(large.max_displacement_m, original.max_displacement_m);
    assert_eq!(large.governing_ratio, original.governing_ratio);
}

#[test]
fn spectral_amplitudes_cannot_be_transferred_as_a_signed_support_case() {
    use piping_stress::support_loads::{
        support_load_sheet, OccasionalKind, SheetOccasionalCase, SupportLoadSheetOptions,
    };
    let net = cantilever();
    let opts = StressOptions::default();
    for combination_rule in [ModalCombinationRule::Cqc, ModalCombinationRule::Srss] {
        let spec = ResponseSpectrumSpec {
            points: vec![
                SpectrumPoint { period_s: 0.0, sa_g: SA_G },
                SpectrumPoint { period_s: 10.0, sa_g: SA_G },
            ],
            direction: [0.0, 1.0, 0.0],
            damping_ratio: 0.05,
            combination_rule,
            scale_factor: 1.0,
        };
        let result = solve_response_spectrum_occasional(
            &net, &net.conditions[0],
            &ModalOptions { num_modes: 2, ..Default::default() },
            &spec, &opts, 1.33,
        ).unwrap().occasional;
        assert!(result.verified);
        let sheet = SupportLoadSheetOptions {
            occasional: vec![SheetOccasionalCase::from_result(OccasionalKind::Seismic, result)],
            ..Default::default()
        };
        let error = support_load_sheet(&net, &net.conditions[0], &opts, &sheet).err();
        assert!(error.as_deref().is_some_and(|e| e.contains("signed reactions")), "{error:?}");
    }
}
