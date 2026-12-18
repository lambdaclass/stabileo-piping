//! Compare the characteristic solver to a staggered, finite-volume reference.
use piping_hydraulics::{
    analyze_surge, solve_hydraulics, HydraulicOptions, SurgeEvent, SurgeOptions, SurgeResult,
};
use piping_ir::PipingNetwork;

#[derive(serde::Deserialize)]
struct Request {
    network: PipingNetwork,
    options: SurgeOptions,
    event: SurgeEvent,
}

const LINE: &str = include_str!("../../../docs/examples/surge-line.json");
const BRANCH: &str = include_str!("../../../docs/examples/surge-branch.json");
const AREA: f64 = std::f64::consts::PI * 0.15408 * 0.15408 / 4.;

fn run(r: &Request) -> SurgeResult {
    let steady = solve_hydraulics(&r.network, &HydraulicOptions::default()).unwrap();
    analyze_surge(&r.network, &steady, &r.event, &r.options).unwrap()
}

#[derive(serde::Deserialize)]
struct Reference {
    // Head and time at maximum and minimum, ordered by probe.
    extrema: Vec<[f64; 4]>,
    // Every 10 ms: valve flow, valve inlet head, then tee and branch heads if present.
    samples: Vec<Vec<f64>>,
}

fn close(label: &str, got: f64, want: f64, tol: f64) {
    assert!(
        (got - want).abs() <= tol,
        "{label}: expected {want}, got {got}, tolerance {tol}"
    );
}

#[test]
fn finite_closure_matches_staggered_balance_with_and_without_a_branch() {
    for (case, data) in [
        (LINE, include_str!("data/surge/line.json")),
        (BRANCH, include_str!("data/surge/branch.json")),
    ] {
        let mut request: Request = serde_json::from_str(case).unwrap();
        let reference: Reference = serde_json::from_str(data).unwrap();
        let fine = request.options.min_reaches;
        request.options.record_leg_forces = true;
        let mut prior_error = f64::INFINITY;
        for ms in [2, 1] {
            request.options.min_reaches = fine / ms;
            let h = run(&request);
            let dt = ms as f64 * 1e-3;
            close("time step", h.time_step_s, dt, 1e-12);
            assert_eq!(h.steps, 3000 / ms);
            assert!(h.column_separation.is_none() && h.cavities.max_cavity.is_none());
            assert!(h.warnings.is_empty(), "{:?}", h.warnings);
            for p in &h.pipes {
                close("integrated wave speed", p.wave_speed_used_m_s, 1000., 1e-9);
            }
            close(
                "return from reservoir",
                h.joukowsky.as_ref().unwrap().critical_time_s.unwrap(),
                1.2,
                1e-10,
            );
            assert_eq!(h.history_times_s.len(), h.steps + 1);
            assert_eq!(h.valve_flow_history_m3_s.len(), h.steps + 1);
            assert_eq!(h.history_times_s, h.leg_force_times_s);
            assert_eq!(h.history.len(), reference.extrema.len());
            assert_eq!(h.legs.len(), h.history.len());
            assert_eq!(reference.samples.len(), 301);
            for (i, [max, tmax, min, tmin]) in reference.extrema.iter().copied().enumerate() {
                let id = [2, 4, 5][i];
                let node = h.nodes.iter().find(|n| n.node_id == id).unwrap();
                let probe = &h.history[i];
                assert_eq!(probe.node_id, id);
                close(
                    "initial head",
                    node.initial_head_m,
                    reference.samples[0][i + 1],
                    1e-7,
                );
                close("crest", node.max_head_m, max, 0.005);
                close("trough", node.min_head_m, min, 0.005);
                close("crest time", node.time_of_max_s, tmax, 1.01 * dt);
                close("trough time", node.time_of_min_s, tmin, 1.01 * dt);
                // The opening first changes one time step after the start. A disturbance
                // cannot reach the tee or demand boundary before it has travelled 200/300 m.
                let arrival = probe
                    .head_m
                    .iter()
                    .position(|v| (v - node.initial_head_m).abs() > 1e-6)
                    .unwrap();
                assert_eq!(arrival, [100, 300, 400][i] / ms + 1);
            }
            let mut head_err = 0.0_f64;
            let mut flow_err = 0.0_f64;
            let mut thrust_err = 0.0_f64;
            for (j, row) in reference.samples.iter().enumerate() {
                let t = j * 10 / ms;
                close(
                    "stored sample",
                    h.history_times_s[t],
                    j as f64 * 0.01,
                    1e-12,
                );
                flow_err = flow_err.max((h.valve_flow_history_m3_s[t] - row[0]).abs());
                for (i, probe) in h.history.iter().enumerate() {
                    head_err = head_err.max((probe.head_m[t] - row[i + 1]).abs());
                }
                let thrust = |node| {
                    if node == 1 {
                        return 0.;
                    }
                    let i = [2, 4, 5].iter().position(|&id| id == node).unwrap() + 1;
                    AREA * 998.2 * 9.80665 * (row[i] - reference.samples[0][i])
                };
                for leg in &h.legs {
                    let [start, end] = leg.end_thrusts_n[t];
                    thrust_err = thrust_err
                        .max((start + thrust(leg.start_node)).abs())
                        .max((end - thrust(leg.end_node)).abs());
                }
            }
            eprintln!(
                "{} {ms} ms: {head_err} m, {flow_err} m³/s, {thrust_err} N",
                request.network.name
            );
            assert!(head_err < 0.005 && head_err < prior_error);
            prior_error = head_err;
            assert!(flow_err < 1e-7 && thrust_err < 1.0);
            // N2's pressure rises as the valve closes. One quarter of the open
            // flow coefficient still carries over half of the steady discharge.
            let q = &h.valve_flow_history_m3_s;
            for (j, &flow) in q.iter().enumerate() {
                let tau = ((0.3 - h.history_times_s[j]) / 0.2).clamp(0., 1.).powi(2);
                let dh = h.history[0].head_m[j] - 240.;
                let expected = AREA * tau * (2. * 9.80665 * dh.abs() / 250.).sqrt().copysign(dh);
                close("valve boundary", flow, expected, 1e-10);
            }
            assert!(q[200 / ms] > 0.5 * q[0]);
            assert!(q[300 / ms - 1] > 0.);
            assert!(q[300 / ms..].iter().all(|v| v.abs() < 1e-12));
        }
    }
}

#[test]
fn valve_history_follows_orientation_and_decimation_including_final_step() {
    let mut r: Request = serde_json::from_str(LINE).unwrap();
    let full = run(&r);
    let valve = r.network.edges.iter_mut().find(|e| e.id == 2).unwrap();
    std::mem::swap(&mut valve.from, &mut valve.to);
    r.options.max_history_points = 53;
    let reversed = run(&r);
    assert_eq!(reversed.history_times_s.last(), full.history_times_s.last());
    assert!(reversed.history_times_s.len() < full.history_times_s.len());
    assert_eq!(
        reversed.history_times_s.len(),
        reversed.valve_flow_history_m3_s.len()
    );
    for (i, &time) in reversed.history_times_s.iter().enumerate() {
        let j = (time / full.time_step_s).round() as usize;
        close(
            "signed discharge",
            reversed.valve_flow_history_m3_s[i],
            -full.valve_flow_history_m3_s[j],
            1e-10,
        );
        close(
            "valve head",
            reversed.history[0].head_m[i],
            full.history[0].head_m[j],
            1e-7,
        );
    }
    let mut json = serde_json::to_value(&reversed).unwrap();
    assert!(json["valveFlowHistoryM3S"][0].as_f64().unwrap() < 0.);
    json.as_object_mut().unwrap().remove("valveFlowHistoryM3S");
    let older: SurgeResult = serde_json::from_value(json).unwrap();
    assert!(older.valve_flow_history_m3_s.is_empty());
}

#[test]
fn wave_profile_follows_the_resolved_front_and_its_reflection_in_either_orientation() {
    let mut r: Request = serde_json::from_str(LINE).unwrap();
    r.options.min_reaches = 120;
    let plain = run(&r);
    assert!(plain.wave_profile.is_none());
    assert!(serde_json::to_value(&plain)
        .unwrap()
        .get("waveProfile")
        .is_none());
    let mut options = serde_json::to_value(&r.options).unwrap();
    assert!(options.get("recordWaveProfile").is_none());
    options["recordWaveProfile"] = true.into();
    r.options = serde_json::from_value(options).unwrap();
    let mut recorded = run(&r);
    let profile = recorded.wave_profile.take().unwrap();
    assert_eq!(recorded, plain);
    assert_eq!(profile.pipes.len(), 1); // The valve is lumped.
    let pipe = &profile.pipes[0];
    assert_eq!(pipe.edge_id, 1);
    assert_eq!(pipe.fractions.len(), 121);
    assert_eq!(pipe.fractions[60], 0.5);
    let rows = &pipe.delta_head_m;
    assert_eq!(rows.len(), recorded.history_times_s.len());
    assert!(rows[0].iter().all(|&v| v == 0.));
    // The valve moves after 0.1 s. In 0.3 s its disturbance travels 300 m
    // to the midpoint. A reflected rarefaction then returns from the reservoir.
    let first = rows.iter().position(|row| row[60].abs() > 1e-6).unwrap();
    close(
        "wave arrival",
        recorded.history_times_s[first],
        0.4 + recorded.time_step_s,
        1e-12,
    );
    assert!(rows[first][60] > 0.);
    assert!(rows.iter().skip(first).any(|row| row[60] < -1.));

    let e = &mut r.network.edges[0];
    std::mem::swap(&mut e.from, &mut e.to);
    r.options.max_history_points = 53;
    let reversed = run(&r);
    assert_eq!(
        reversed.history_times_s.last(),
        plain.history_times_s.last()
    );
    let json = serde_json::to_value(&reversed).unwrap();
    let p = &json["waveProfile"]["pipes"][0];
    assert_eq!(p["edgeId"], 1);
    assert_eq!(p["fractions"][0], 0.);
    let rev = p["deltaHeadM"].as_array().unwrap();
    assert_eq!(rev.len(), reversed.history_times_s.len());
    for (&time, row) in reversed.history_times_s.iter().zip(rev) {
        let j = (time / recorded.time_step_s).round() as usize;
        for (a, b) in row.as_array().unwrap().iter().zip(rows[j].iter().rev()) {
            close("reverse direction", a.as_f64().unwrap(), *b, 1e-7);
        }
    }
}

#[test]
fn wave_profile_bounds_output_and_keeps_both_ends_of_every_branch_at_every_probe_time() {
    let mut r: Request = serde_json::from_str(BRANCH).unwrap();
    r.options.record_wave_profile = true;
    r.options.history_nodes = vec![1, 2, 4, 5];
    let result = run(&r);
    let profiles = &result.wave_profile.as_ref().unwrap().pipes;
    assert_eq!(profiles.len(), 3);
    assert!(result
        .assumptions
        .iter()
        .any(|s| s.contains("Wave profile uses a stride")));
    let mut count = 0;
    for p in profiles {
        let edge = r.network.edges.iter().find(|e| e.id == p.edge_id).unwrap();
        let n = result
            .pipes
            .iter()
            .find(|s| s.edge_id == p.edge_id)
            .unwrap()
            .reaches;
        assert_eq!(p.fractions.first(), Some(&0.));
        assert_eq!(p.fractions.last(), Some(&1.));
        assert!(p.fractions.windows(2).all(|w| w[1] > w[0]));
        for x in &p.fractions {
            let i = x * n as f64;
            close("station lies on MOC grid", i, i.round(), 1e-10);
        }
        let probe = |id| {
            &result
                .history
                .iter()
                .find(|h| h.node_id == id)
                .unwrap()
                .head_m
        };
        let (a, b) = (probe(edge.from), probe(edge.to));
        assert_eq!(p.delta_head_m.len(), result.history_times_s.len());
        for (k, row) in p.delta_head_m.iter().enumerate() {
            count += row.len();
            assert_eq!(row.len(), p.fractions.len());
            assert!(row.iter().all(|v| v.is_finite()));
            assert_eq!(row[0], a[k] - a[0]);
            assert_eq!(row[row.len() - 1], b[k] - b[0]);
        }
    }
    assert!(count <= 1_000_000);
}
