//! Two transverse pulses at midspan of a fixed beam. The continuous
//! reference and the FE calculation retain the same bending pairs.
use super::{line, LENGTH};
use piping_ir::SupportKind;
use piping_stress::dynamics::transient::{
    solve_with_recording, History, LegHistory, LoadModeCheck, VerificationIssue,
};
use piping_stress::{dynamics::ModalOptions, StressOptions};
use std::f64::consts::PI;

const ZETA: f64 = 0.035;
const ALONG: [f64; 3] = [3. / 13., 4. / 13., 12. / 13.];
const U: [f64; 3] = [-4. / 5., 3. / 5., 0.];
const V: [f64; 3] = [-36. / 65., -48. / 65., 25. / 65.]; // ALONG × U
const ROOTS: [f64; 5] = [
    4.730_040_744_862_704,
    7.853_204_624_095_838,
    10.995_607_838_001_67,
    14.137_165_491_257_46,
    17.278_759_657_399_48,
];

// DN150 Sch 40 water-filled steel. No lookup in the FE model.
const OD: f64 = 0.1683;
const ID: f64 = OD - 2. * 0.00711;
const MU: f64 = PI / 4. * (7850. * (OD * OD - ID * ID) + 998.2 * ID * ID);
const EI: f64 = 202.28e9 * PI / 64. * (OD * OD * OD * OD - ID * ID * ID * ID);
fn angular_frequency(root: f64) -> f64 {
    (root / LENGTH).powi(2) * (EI / MU).sqrt()
}

fn pulse(omega: f64, t: f64, d: f64) -> f64 {
    let alpha = ZETA * omega;
    let wd = (omega * omega - alpha * alpha).sqrt();
    // Closed form of q'' + 2α q' + ω² q = sin(νt) from rest. Adding the
    // same response delayed by half a period cancels the input after d.
    let nu = PI / d;
    let delta = omega * omega - nu * nu;
    let c = 2. * alpha * nu;
    let den = delta * delta + c * c;
    let a = delta / den;
    let b = -c / den;
    let g = |s: f64| {
        if s <= 0. {
            return 0.;
        }
        a * (nu * s).sin() + b * (nu * s).cos()
            - (-alpha * s).exp() * (b * (wd * s).cos() + (alpha * b + nu * a) / wd * (wd * s).sin())
    };
    g(t) + g(t - d)
}

// cosh(βL) cos(βL) = 1. Symmetric mode φ = cosh(βx) − cos(βx)
// − σ(sinh(βx) − sin(βx)), with ∫φ² dx = L.
fn reference(t: f64, left: bool, modes: usize) -> [f64; 6] {
    let mut r = [0.; 6];
    // Each frequency appears in both planes. Midspan loading gives zero
    // participation to every other pair (antisymmetric about midspan).
    for &root in ROOTS[..modes / 2].iter().step_by(2) {
        let beta = root / LENGTH;
        let b = beta * LENGTH / 2.;
        let sigma = (b.sinh() + b.sin()) / (b.cosh() - b.cos());
        let mid = b.cosh() - b.cos() - sigma * (b.sinh() - b.sin());
        let omega = angular_frequency(root);
        let qu = mid * 1000. * pulse(omega, t, 0.035) / (MU * LENGTH);
        let qv = -mid * 720. * pulse(omega, t - 0.015, 0.050) / (MU * LENGTH);
        // EI φ′′′(0) gives the same transverse force at both clamps. The
        // left couple is −EI φ′′(0) ALONG × q, with opposite sign at right.
        for j in 0..3 {
            r[j] -= 2. * EI * sigma * beta.powi(3) * (U[j] * qu + V[j] * qv) / 1000.;
            r[j + 3] +=
                (if left { -2. } else { 2. }) * EI * beta.powi(2) * (V[j] * qu - U[j] * qv) / 1000.;
        }
    }
    r
}

fn check_anchor(h: &History, node: usize, times: &[f64], modes: usize, reduced: usize) {
    let steps = times.len() - 1;
    let row = h
        .support_history
        .iter()
        .find(|s| s.node_id == node)
        .unwrap();
    assert_eq!(row.times_s.len(), steps);
    assert_eq!(row.force_kn.len(), steps);
    assert_eq!(row.moment_knm.len(), steps);
    let mut peak = [0.0_f64; 2];
    let mut difference = [0.0_f64; 2];
    let mut low = [0.0_f64; 6];
    let mut high = [0.0_f64; 6];
    let mut error = [0.0_f64; 6];
    for (i, pair) in times.windows(2).enumerate() {
        let t = (pair[0] + pair[1]) / 2.;
        assert_eq!(row.times_s[i], t);
        let exact = reference(t, node == 1, modes);
        let small = reference(t, node == 1, reduced);
        for k in 0..2 {
            let norm = |values: [f64; 6]| {
                values[3 * k..3 * k + 3]
                    .iter()
                    .map(|x| x * x)
                    .sum::<f64>()
                    .sqrt()
            };
            peak[k] = peak[k].max(norm(exact));
            difference[k] = difference[k].max(norm(std::array::from_fn(|j| exact[j] - small[j])));
        }
        for (j, &actual) in row.force_kn[i].iter().chain(&row.moment_knm[i]).enumerate() {
            assert!(actual.is_finite() && exact[j].is_finite());
            low[j] = low[j].min(exact[j]);
            high[j] = high[j].max(exact[j]);
            error[j] = error[j].max((actual - exact[j]).abs());
        }
    }
    // Scale by each component's own analytical peak to include zero crossings.
    let relative: [f64; 6] = std::array::from_fn(|j| error[j] / high[j].max(-low[j]));
    eprintln!("N{node} modes={modes} steps={steps} error/peak={relative:?}, analytical F and M peaks {peak:?}");
    if reduced > 0 {
        eprintln!("N{node} max change from {reduced} modes {difference:?}");
        let pair = h
            .support_sensitivity
            .iter()
            .find(|p| p.node_id == node)
            .unwrap();
        for (k, delta) in [pair.force_difference, pair.moment_difference]
            .iter()
            .enumerate()
        {
            assert!((difference[k] - delta.magnitude).abs() < 0.003 * peak[k]);
            assert_eq!(delta.sensitive, difference[k] > (0.05 * peak[k]).max(1e-6));
        }
    }
    for j in 0..6 {
        assert!(low[j] < 0. && high[j] > 0.);
        assert!(
            relative[j] < 0.003,
            "N{node} component {j} error {}",
            relative[j]
        );
    }
}
#[test]
fn fixed_span_signed_reactions_follow_staggered_half_sines() {
    let pipes = 48;
    let mut net = line(pipes, SupportKind::Anchor);
    for n in &mut net.nodes {
        n.position = ALONG.map(|a| a * n.position[0]);
    }
    let input = |s: f64, d: f64| {
        if s > 0. && s < d {
            (PI * s / d).sin()
        } else {
            0.
        }
    };
    let centre = pipes / 2 + 1;
    // 481 puts the changes of loading between clock ticks.
    for (modes, reduced, steps) in [
        (2, 0, 480),
        (2, 0, 481),
        (2, 0, 1920),
        (4, 2, 1920),
        (6, 2, 1920),
        (10, 4, 1920),
    ] {
        let opts = ModalOptions {
            num_modes: modes,
            damping_ratio: ZETA,
            ..Default::default()
        };
        let times: Vec<_> = (0..=steps)
            .map(|i| 0.24 * i as f64 / steps as f64)
            .collect();
        let first: Vec<_> = times
            .iter()
            .map(|&t| [0., 1000. * input(t, 0.035)])
            .collect();
        let second: Vec<_> = times
            .iter()
            .map(|&t| [-720. * input(t - 0.015, 0.050), 0.])
            .collect();
        let legs = [
            LegHistory {
                nodes: [1, centre],
                axis: U,
                thrusts: &first,
            },
            LegHistory {
                nodes: [centre, pipes + 1],
                axis: V,
                thrusts: &second,
            },
        ];
        let h = solve_with_recording(
            &net,
            &net.conditions[0],
            &StressOptions::default(),
            &opts,
            &times,
            &legs,
            &[],
            &[],
            &[1, pipes + 1],
        )
        .unwrap();
        assert_eq!(h.reduced_modes, reduced);
        assert_eq!(h.frequencies_hz.len(), modes);
        for (k, &f) in h.frequencies_hz.iter().enumerate() {
            assert!((2. * PI * f / angular_frequency(ROOTS[k / 2]) - 1.).abs() < 0.001);
        }
        if modes == 2 {
            assert!(h
                .verification_issues
                .contains(&VerificationIssue::ModeNotCompared));
            assert_eq!(h.support_mode_check, LoadModeCheck::NotCompared);
            assert!(!h.verified);
            assert!(!h.edge_peaks.is_empty() && h.edge_peaks.iter().all(|e| !e.stress.passed));
        }
        assert_eq!(
            h.support_sensitivity.len(),
            if reduced == 0 { 0 } else { 2 }
        );
        assert_eq!(h.support_history.len(), 2);

        if reduced > 0 {
            // The second pair has zero participation. A quiet 4 vs 2
            // comparison therefore cannot establish convergence.
            assert_eq!(
                h.support_mode_check,
                if modes == 4 {
                    LoadModeCheck::WithinThreshold
                } else {
                    LoadModeCheck::Review
                }
            );
        }
        for node in [1, pipes + 1] {
            check_anchor(&h, node, &times, modes, reduced);
        }
    }
}
