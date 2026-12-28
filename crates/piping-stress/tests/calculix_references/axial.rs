//! Independent continuum and finite-element controls for one longitudinal pulse.
//! Only the same discrete problem has a numerical regression check. The
//! continuum differences are diagnostics without an acceptance band.
use super::{network, ModalOptions, StressOptions, SupportKind, PI, T_INSTALL};
use piping_stress::dynamics::transient::{solve_with_recording, LegHistory, LoadModeCheck};
use serde_json::json;

const N: usize = 80;
const SOURCE: usize = 31; // x = 1.5 m
const L: f64 = 4.;
const A: f64 = 3. / 8.; // fractional offset from the left
const OD: f64 = 0.1143;
const ID: f64 = OD - 2. * 0.00602;
const EA: f64 = 200e9 * (PI / 4. * OD * OD - PI / 4. * ID * ID);
const MU: f64 = 7850. * (PI / 4. * OD * OD - PI / 4. * ID * ID) + 998.2 * PI / 4. * ID * ID;

// T = t / (L/c). Linear from 0 to +80 N, then 0, -40 N, 0, at half-transits.
// A slope jump of g at T0 contributes g*(T-T0) for T >= T0.
const RAMPS: [(f64, f64); 5] = [(0., 160.), (0.5, -320.), (1., 80.), (1.5, 160.), (2., -80.)];

fn force(t: f64) -> f64 {
    RAMPS.iter().map(|&(t0, g)| g * (t - t0).max(0.)).sum()
}

fn primitive(t: f64) -> f64 {
    RAMPS
        .iter()
        .map(|&(t0, g)| g * (t - t0).max(0.).powi(2) / 2.)
        .sum()
}

// Fixed ends reverse the displacement wave. The direct front has negative
// support-on-pipe force at either end for a positive interior thrust.
// The series below covers every arrival up to T = 4.
fn reaction(t: f64, d: f64) -> f64 {
    (0..=2)
        .map(|j| {
            let s = t - 2. * j as f64;
            force(s - 2. + d) - force(s - d)
        })
        .sum()
}

fn travel(t: f64) -> f64 {
    let sum: f64 = (-2..=2)
        .map(|j| {
            let d = 2. * j as f64;
            primitive(t - d.abs()) - primitive(t - (d - 2. * A).abs())
        })
        .sum();
    sum * L / (2. * EA)
}

// Separate diagnostic. The uniform consistent-mass bar has exact sine
// eigenvectors. Trapezoidal integration advances a homogeneous oscillator
// by 2 atan(Omega*dt/2). A linear particular solution is integrated exactly.
// Scaled coordinate U=(EA/L)u and dimensionless time T, both as in verify_axial.py.
fn discrete(i: usize, ticks: usize, modes: usize) -> [f64; 3] {
    let n = N as f64;
    let rate = ticks as f64;
    let t0 = i as f64 / rate;
    let t1 = (i + 1) as f64 / rate;
    let mut y = [0.; 3];
    for j in 1..=modes {
        let phase = PI * j as f64 / n;
        let s = (PI * j as f64 * A).sin();
        let w = n * (6. * (1. - phase.cos()) / (2. + phase.cos())).sqrt();
        let gain = 6. * s / (2. + phase.cos());
        let angle = 2. * rate * (w / (2. * rate)).atan();
        let q = |t: f64| {
            let wave: f64 = RAMPS
                .iter()
                .map(|&(k, g)| g * (angle * (t - k).max(0.)).sin() / w)
                .sum();
            gain * (force(t) - wave) / (w * w)
        };
        let end = q(t1);
        let mid = (q(t0) + end) / 2.;
        let accel = gain * (force(t0) + force(t1)) / 2. - w * w * mid;
        // Boundary rows of K u + M u'' include mu*h/6 times adjacent acceleration.
        let left = phase.sin() * (-n * mid + accel / (6. * n));
        y[0] += left;
        y[1] += if j % 2 == 1 { left } else { -left };
        y[2] += s * end * L / EA;
    }
    y
}

#[test]
fn axial_pulse_at_interior_station() {
    let sweep = std::env::var_os("PIPING_AXIAL_TRACE").is_some();
    for ticks in [64, 256] {
        for modes in [4, 8, 16] {
            if sweep || (ticks, modes) == (64, 8) {
                run(ticks, modes, sweep);
            }
        }
    }
}

fn run(ticks: usize, modes: usize, sweep: bool) {
    let points: Vec<_> = (0..=N).map(|j| [L * j as f64 / N as f64, 0., 0.]).collect();
    assert_eq!(points[SOURCE - 1][0], L * A);
    let mut net = network(&points, 100, "40");
    net.conditions[0].temperature_c = T_INSTALL;
    // Suppress bending doublets and torsion, leave every interior X free.
    for j in 2..=N {
        net.nodes[j - 1].support = SupportKind::Flexible {
            k_trans_kn_m: [0.; 3],
            k_rot_knm_rad: [0.; 3],
        };
        net.stress_data
            .fixed_dofs
            .insert(j, [false, true, true, true, true, true]);
    }
    let transit = L * (MU / EA).sqrt();
    let steps = 4 * ticks;
    let times: Vec<_> = (0..=steps)
        .map(|i| transit * i as f64 / ticks as f64)
        .collect();
    let input: Vec<_> = (0..=steps)
        .map(|i| [force(i as f64 / ticks as f64), 0.])
        .collect();
    let leg = LegHistory {
        nodes: [SOURCE, SOURCE + 1],
        axis: [1., 0., 0.],
        thrusts: &input,
    };
    let modal = ModalOptions {
        num_modes: modes,
        damping_ratio: 0.,
        ..Default::default()
    };
    let h = solve_with_recording(
        &net,
        &net.conditions[0],
        &StressOptions::default(),
        &modal,
        &times,
        &[leg],
        &[],
        &[SOURCE],
        &[1, N + 1],
    )
    .unwrap();
    assert_eq!(h.times_s, times);
    assert!(h.recording_omissions.is_empty());
    assert_eq!(h.frequencies_hz.len(), modes);
    for (j, &f) in h.frequencies_hz.iter().enumerate() {
        // Count each longitudinal order only once. No transverse pairs.
        let phase = (2. * (PI * f * transit / (N as f64)).powi(2)) / 3.;
        let order = (N as f64 / PI) * ((1. - 2. * phase) / (1. + phase)).acos();
        assert_eq!(order.round(), (j + 1) as f64, "mode {f} Hz");
    }
    assert_eq!(h.support_history.len(), 2);
    let ends = [1, N + 1].map(|id| {
        let row = h.support_history.iter().find(|s| s.node_id == id).unwrap();
        assert_eq!(row.times_s.len(), steps);
        assert_eq!(row.force_kn.len(), steps);
        assert_eq!(row.moment_knm.len(), steps);
        row
    });
    assert_eq!(h.probe_motion.len(), 1);
    let probe = &h.probe_motion[0];
    assert_eq!((probe.node_id, probe.point), (SOURCE, "node"));
    assert_eq!(probe.translation_m.len(), steps + 1);
    assert_eq!(probe.translation_m[0], [0.; 3]);
    assert_eq!(h.support_mode_check, LoadModeCheck::Review);
    let mut trace = Vec::new();
    let mut metrics = vec![];
    let mut errors = [0.0_f64; 3];
    let mut model_error = [0.0_f64; 3];
    let mut reference_peak = [0.0_f64; 3];
    let mut product = [0.0_f64; 3];
    let mut before = [0.0_f64; 2];
    let mut worst = [0; 3];
    let mut samples = [[0.; 3]; 3];
    for i in 0..steps {
        let mid = (i as f64 + 0.5) / ticks as f64;
        let end = (i + 1) as f64 / ticks as f64;
        for row in ends {
            assert_eq!(row.times_s[i], (times[i] + times[i + 1]) / 2.);
        }
        // Every corner of every reflected pulse lies on a clock tick.
        // Midpoint force equals the exact interval mean in this experiment.
        let exact = [reaction(mid, A), reaction(mid, 1. - A), travel(end)];
        let predicted = discrete(i, ticks, modes);
        let observed = [
            1000. * ends[0].force_kn[i][0],
            1000. * ends[1].force_kn[i][0],
            probe.translation_m[i + 1][0],
        ];
        if sweep {
            trace.push(observed);
        }
        for k in 0..3 {
            assert!(exact[k].is_finite() && predicted[k].is_finite() && observed[k].is_finite());
            product[k] += observed[k] * exact[k];
            let error = (observed[k] - exact[k]).abs();
            if error > errors[k] {
                errors[k] = error;
                worst[k] = i;
                samples[k] = [exact[k], predicted[k], observed[k]];
            }
            reference_peak[k] = reference_peak[k].max(exact[k].abs());
            model_error[k] = model_error[k].max((observed[k] - predicted[k]).abs());
            if k < 2 && mid < [A, 1. - A][k] {
                assert_eq!(exact[k], 0.);
                before[k] = before[k].max(observed[k].abs());
            }
        }
    }
    for (k, key) in ["leftN", "rightN", "travelM"].iter().enumerate() {
        assert!(
            product[k].is_finite() && product[k] > 0.,
            "signed product {key}: {}",
            product[k]
        );
        // Two evaluations of the same discretized system must agree to
        // half the floating-point precision relative to the channel peak.
        // Never apply this numerical regression test to the continuum.
        assert!(
            model_error[k] <= f64::EPSILON.sqrt() * reference_peak[k],
            "{key} differs from the discrete solution by {}",
            model_error[k]
        );
        let i = worst[k];
        metrics.push(json!({
            "channel":key, "referencePeak":reference_peak[k],
            "vsContinuum":errors[k]/reference_peak[k], "vsDiscrete":model_error[k]/reference_peak[k],
            "timeS":if k<2 {ends[k].times_s[i]} else {times[i+1]},
            "continuum":samples[k][0], "discrete":samples[k][1], "engine":samples[k][2]
        }));
    }
    if !sweep {
        return;
    }
    println!(
        "{}",
        json!({
            "format":"piping-axial/1","midpointS":ends[0].times_s,"endS":&times[1..],
            "leftNRightNTravelM":trace,"stressVerified":h.verified,"reducedModes":h.reduced_modes,
            "ticksPerTransit":ticks,"dtS":times[1],"modes":modes,"frequenciesHz":h.frequencies_hz,
            "firstArrivalS":[A*transit,(1.-A)*transit],"maxBeforeArrivalN":before,"metrics":metrics,
            "modalMass":h.modal_mass,"supportCheck":h.support_mode_check,"stressIssues":h.verification_issues,
            "warnings":h.warnings,"verdict":null
        })
    );
}
