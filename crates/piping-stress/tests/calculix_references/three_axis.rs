//! Synthetic DN100 beam vs direct integration of the expanded B32R line.
//! Only trace coverage, clock, finiteness and channel signs are asserted.
//! Magnitude differences and the spring residual are diagnostics, not limits.
use super::{
    network, vec3, ModalOptions, StressOptions, SupportKind, Value, PI, POINTS, T_INSTALL,
};
use piping_stress::dynamics::transient::{solve_with_recording, LegHistory};
use serde_json::json;

const DT: f64 = 0.00125;
const COUNT: usize = 256;
const STIFFNESS: [f64; 3] = [30., 40., 50.]; // kN/m
const LOADS: [(usize, f64, usize, usize); 3] = [
    (6, 80., 0, 30),   // +X on N6
    (3, -125., 8, 20), // -Y on N3
    (5, 100., 4, 40),  // +Z on N5
];

fn thrusts(axis: usize, sub: usize, count: usize) -> Vec<[f64; 2]> {
    // Three independent sin² pulses sampled on 5 ms knots, then interpolated.
    let (_, peak_n, start, width) = LOADS[axis];
    let knot = |j: usize| {
        if j <= start || j >= start + width {
            0.
        } else {
            let v = (PI * (j - start) as f64 / width as f64).sin().powi(2);
            format!("{v:.12}").parse::<f64>().unwrap()
        }
    };
    let per = 4 * sub;
    (0..=count * sub)
        .map(|i| {
            let k = i / per;
            let amplitude = knot(k) + (knot(k + 1) - knot(k)) * (i % per) as f64 / per as f64;
            [amplitude * peak_n, 0.]
        })
        .collect()
}

fn norm(v: [f64; 3]) -> f64 {
    v[0].hypot(v[1]).hypot(v[2])
}

#[test]
fn three_axis_pulse_flexible_support() {
    let data: Value =
        serde_json::from_str(include_str!("../data/calculix/pulse/three-axis.json")).unwrap();
    let trace = std::env::var_os("PIPING_PULSE_TRACE").is_some();
    sweep(&data, COUNT, trace);
}

#[test]
fn flexible_support_after_unloading() {
    let data: Value =
        serde_json::from_str(include_str!("../data/calculix/pulse/three-axis-long.json")).unwrap();
    let trace = std::env::var_os("PIPING_LONG_TRACE").is_some();
    sweep(&data, 960, trace);
}

fn sweep(data: &Value, count: usize, trace: bool) {
    for num_modes in [12, 32, 64, 80] {
        for sub in [1, 9, 25] {
            if trace || (num_modes, sub) == (32, 1) {
                run(data, num_modes, sub, count, trace);
            }
        }
    }
}

fn run(data: &Value, num_modes: usize, sub: usize, count: usize, trace: bool) {
    let mut net = network(&POINTS, 100, "40");
    net.conditions[0].temperature_c = T_INSTALL;
    net.nodes[3].support = SupportKind::Flexible {
        k_trans_kn_m: STIFFNESS,
        k_rot_knm_rad: [0.; 3],
    };
    let times: Vec<_> = (0..=count).map(|i| DT * i as f64).collect();
    let mids: Vec<_> = times
        .windows(2)
        .map(|pair| (pair[0] + pair[1]) / 2.)
        .collect();
    let steps = count * sub;
    let fine_times: Vec<_> = (0..=steps).map(|i| DT * i as f64 / sub as f64).collect();
    let input: [_; 3] = std::array::from_fn(|a| thrusts(a, sub, count));
    let legs: [_; 3] = std::array::from_fn(|a| {
        let mut axis = [0.; 3];
        axis[a] = 1.;
        LegHistory {
            nodes: [LOADS[a].0, LOADS[a].0 + 1],
            axis,
            thrusts: &input[a],
        }
    });
    let modal = ModalOptions {
        num_modes,
        damping_ratio: 0.,
        ..Default::default()
    };
    let h = solve_with_recording(
        &net,
        &net.conditions[0],
        &StressOptions::default(),
        &modal,
        &fine_times,
        &legs,
        &[],
        &[3, 4, 5, 6],
        &[1, 4, 8],
    )
    .unwrap();
    assert_eq!(h.times_s, fine_times);
    assert!(h.recording_omissions.is_empty());
    assert_eq!((h.probe_motion.len(), h.support_history.len()), (4, 3));
    assert_eq!(data["series"].as_object().unwrap().len(), 9);
    for (name, clock) in [("midpointS", &mids[..]), ("endS", &times[1..])] {
        let expected = data[name].as_array().unwrap();
        assert_eq!(expected.len(), count);
        for (t, sample) in clock.iter().zip(expected) {
            assert_eq!(*t, sample.as_f64().unwrap());
        }
    }

    let mut metrics = vec![];
    let mut compare = |name: String, actual: &[[f64; 3]], clock: &[f64]| {
        let reference: Vec<_> = data["series"][&name]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| {
                assert_eq!(v.as_array().unwrap().len(), 3);
                vec3(v)
            })
            .collect();
        assert_eq!((reference.len(), actual.len()), (count, count));
        let mut metric = super::pulse::measure_on(&name, &reference, actual, |i| clock[i]);
        if trace {
            metric["samples"] = json!(actual);
        }
        metrics.push(metric);
    };
    let support = |id| h.support_history.iter().find(|s| s.node_id == id).unwrap();
    let motion = |id| h.probe_motion.iter().find(|s| s.node_id == id).unwrap();
    for id in [1, 4, 8] {
        let r = support(id);
        // An odd subdivision has one central reaction interval. Check the
        // raw solver clock before taking that interval. No peak alignment.
        assert_eq!(r.times_s.len(), steps);
        for (i, t) in r.times_s.iter().enumerate() {
            assert_eq!(*t, (fine_times[i] + fine_times[i + 1]) / 2.);
        }
        let at_midpoints = |v: &[[f64; 3]]| {
            assert_eq!(v.len(), steps);
            v.iter()
                .skip(sub / 2)
                .step_by(sub)
                .copied()
                .collect::<Vec<_>>()
        };
        assert_eq!(sub % 2, 1);
        assert_eq!(r.moment_knm.len(), steps);
        compare(format!("N{id}_forceKn"), &at_midpoints(&r.force_kn), &mids);
        if id != 4 {
            compare(
                format!("N{id}_momentKnm"),
                &at_midpoints(&r.moment_knm),
                &mids,
            );
        }
    }
    for id in [3, 4, 5, 6] {
        let u = motion(id);
        assert_eq!(u.point, "node");
        assert_eq!(u.translation_m[0], [0.; 3]);
        assert_eq!(u.translation_m.len(), steps + 1);
        let ends: Vec<_> = u
            .translation_m
            .iter()
            .skip(sub)
            .step_by(sub)
            .copied()
            .collect();
        compare(format!("N{id}_translationM"), &ends, &times[1..]);
    }
    // Use every step for the spring identity, including those between CCX samples.
    let residual = motion(4)
        .translation_m
        .windows(2)
        .zip(&support(4).force_kn)
        .map(|(u, f)| {
            let residual = norm(std::array::from_fn(|k| {
                f[k] + STIFFNESS[k] * (u[0][k] + u[1][k]) / 2.
            }));
            assert!(residual.is_finite());
            residual
        })
        .fold(0.0_f64, f64::max);
    assert!(residual.is_finite());
    let mut row = json!({
        "format":if count == COUNT { "piping-three-axis/1" } else { "piping-three-axis-long/1" }, "stressVerified":h.verified,
        "modes":num_modes,"subdivision":sub,"modalMass":h.modal_mass,"lastHz":h.frequencies_hz.last(),
        "metrics":metrics, "maxSpringLawResidualKn":residual,
        "retained":h.frequencies_hz.len(), "firstHz":h.frequencies_hz[0],
        "supportCheck":h.support_mode_check, "stressIssues":h.verification_issues,
        "warnings":h.warnings, "verdict":null
    });
    if trace {
        row["midpointS"] = json!(mids);
        row["endS"] = json!(&times[1..]);
    }
    println!("{row}");
}
