//! Signed transient measurement on the same DN 100 spatial frame as the
//! static checks. A passing test covers trace integrity and sign only.
//! This experiment sets no accuracy or convergence threshold.
use super::{network, vec3, ModalOptions, StressOptions, Value, PI, POINTS, T_INSTALL};
use piping_stress::dynamics::transient::{solve_with_recording, LegHistory};
use serde_json::json;

const DT: f64 = 0.00125;
const COUNT: usize = 1280;

// CCX has 41 rounded dimensionless amplitude knots and a constant zero tail.
// Use integer subdivision so every fourth original endpoint falls exactly on a knot.
fn pulse(sub: usize) -> Vec<[f64; 2]> {
    let per = 4 * sub;
    let steps = COUNT * sub;
    let a: [f64; 41] = std::array::from_fn(|i| {
        format!("{:.12}", (PI * i as f64 / 40.).sin().powi(2))
            .parse()
            .unwrap()
    });
    (0..=steps)
        .map(|i| {
            let (k, r) = (i / per, i % per);
            let y = if k >= 40 {
                0.
            } else {
                a[k] + (a[k + 1] - a[k]) * r as f64 / per as f64
            };
            [100. * y, 0.]
        })
        .collect()
}

fn norm(x: [f64; 3]) -> f64 {
    x[0].hypot(x[1]).hypot(x[2])
}

fn measure(name: &str, reference: &[[f64; 3]], actual: &[[f64; 3]]) -> Value {
    measure_on(name, reference, actual, midpoint)
}

pub(super) fn measure_on(
    name: &str,
    reference: &[[f64; 3]],
    actual: &[[f64; 3]],
    at: impl Fn(usize) -> f64,
) -> Value {
    assert_eq!(reference.len(), actual.len());
    let mut peak = 0.0_f64;
    let mut computed_peak = 0.0_f64;
    let mut largest = -1.0;
    let mut index = 0;
    let mut component_peak = [0.0_f64; 3];
    let mut component_delta = [0.0_f64; 3];
    let mut product = [0.; 3];
    for (i, (x, y)) in reference.iter().zip(actual).enumerate() {
        let difference = norm(std::array::from_fn(|k| y[k] - x[k]));
        assert!(difference.is_finite());
        for k in 0..3 {
            component_peak[k] = component_peak[k].max(x[k].abs());
            component_delta[k] = component_delta[k].max((y[k] - x[k]).abs());
            product[k] += x[k] * y[k];
        }
        peak = peak.max(norm(*x));
        computed_peak = computed_peak.max(norm(*y));
        if difference > largest {
            largest = difference;
            index = i;
        }
    }
    // Every component is excited here. A missing or sign-reversed channel
    // cannot be rescued by matching peak magnitudes on another axis.
    assert!(
        product.iter().all(|p| p.is_finite() && *p > 0.),
        "{name} signed products {product:?}"
    );
    let component_relative: [f64; 3] =
        std::array::from_fn(|k| component_delta[k] / component_peak[k]);
    json!({
        "signedProducts":product, "componentPeak":component_peak, "componentMaxDifference":component_delta,
        "componentRelative":component_relative,
        "quantity":name, "referencePeak":peak, "computedPeak":computed_peak,
        "maxDifference":largest, "relativeToReferencePeak":largest/peak,
        "timeS":at(index), "reference":reference[index], "computed":actual[index]
    })
}

fn midpoint(i: usize) -> f64 {
    (i as f64 * DT + (i + 1) as f64 * DT) / 2.
}

#[test]
fn spatial_pulse_signed_samples() {
    let mut net = network(&POINTS, 100, "40");
    net.conditions[0].temperature_c = T_INSTALL;
    let source: Vec<Value> =
        serde_json::from_str(include_str!("../data/calculix/pulse/supports.json")).unwrap();
    assert_eq!(source.len(), 2);
    let trace = std::env::var_os("PIPING_PULSE_TRACE").is_some();
    // Odd subdivision leaves one central interval aligned with each original
    // midpoint. Use integer indices, never interpolate a reaction.
    for sub in [1_usize, 9] {
        if !trace && sub != 1 {
            continue;
        }
        let steps = COUNT * sub;
        let times: Vec<_> = (0..=steps).map(|i| DT * i as f64 / sub as f64).collect();
        let thrusts = pulse(sub);
        let leg = LegHistory {
            nodes: [5, 6],
            axis: [0., 0., 1.],
            thrusts: &thrusts,
        };
        for num_modes in [12, 18, 32, 40, 64] {
            if !trace && num_modes != 32 {
                continue;
            }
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
                &times,
                std::slice::from_ref(&leg),
                &[],
                &[],
                &[1, 8],
            )
            .unwrap();
            assert_eq!(h.support_history.len(), 2);
            let mut metrics = vec![];
            for (slot, id) in [1, 8].into_iter().enumerate() {
                let row = &source[slot];
                assert_eq!(row["nodeId"], id);
                let clock = row["timesS"].as_array().unwrap();
                assert_eq!(clock.len(), COUNT);
                let s = h.support_history.iter().find(|r| r.node_id == id).unwrap();
                assert_eq!(s.times_s.len(), steps);
                for (i, t) in s.times_s.iter().enumerate() {
                    assert_eq!(*t, (times[i] + times[i + 1]) / 2.);
                }
                for (i, time) in clock.iter().enumerate() {
                    assert_eq!(time.as_f64().unwrap(), midpoint(i));
                    let j = i * sub + sub / 2;
                    assert_eq!(2 * j + 1, sub * (2 * i + 1));
                }
                for (key, series) in [("forceKn", &s.force_kn), ("momentKnm", &s.moment_knm)] {
                    assert_eq!(series.len(), steps);
                    let reference: Vec<_> = row[key]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|v| {
                            assert_eq!(v.as_array().unwrap().len(), 3);
                            vec3(v)
                        })
                        .collect();
                    let actual: Vec<_> =
                        series.iter().skip(sub / 2).step_by(sub).copied().collect();
                    assert_eq!((reference.len(), actual.len()), (COUNT, COUNT));
                    let mut metric = measure(key, &reference, &actual);
                    metric["first400ms"] = measure(key, &reference[..320], &actual[..320]);
                    metric["nodeId"] = json!(id);
                    if trace {
                        metric["samples"] = json!(actual);
                    }
                    metrics.push(metric);
                }
            }
            println!(
                "{}",
                json!({"firstHz":h.frequencies_hz[0], "modes":num_modes,"retained":h.frequencies_hz.len(),"reduced":h.reduced_modes,
                "subdivision":sub,"supportCheck":h.support_mode_check,"stressIssues":h.verification_issues,
                "warnings":h.warnings,"metrics":metrics,"verdict":null})
            );
        }
    }
}
