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
    use piping_stress::dynamics::transient::{solve, LegHistory};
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
            assert!(h.verified && h.verification_issues.is_empty());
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
