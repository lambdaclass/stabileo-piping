//! Reproducible one-way mechanical transient. See docs/CORE_9_DYNAMICS.md.
use std::{collections::BTreeMap, time::Instant};

use piping_ir::{
    EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingEdge,
    PipingNetwork, PipingNode, SupportKind,
};
use piping_stress::{
    dynamics::{
        transient::{self, History, LegHistory},
        ModalOptions,
    },
    StressOptions,
};

const BRANCHES: usize = 12;
const RUNS: usize = 3 * BRANCHES + 1;
const DURATION_S: f64 = 1.2;

fn station(id: usize, position: [f64; 3], anchor: bool) -> PipingNode {
    PipingNode {
        id,
        position,
        name: None,
        support: if anchor {
            SupportKind::Anchor
        } else {
            SupportKind::Free
        },
        hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0. },
        imposed_displacement_m: None,
        external_load_kn: None,
    }
}

fn header(parts: usize) -> PipingNetwork {
    // Create physical stations first. N1..14 along the header, then a turn
    // and an anchor per branch. Increasing parts never renumbers them.
    let mut nodes = Vec::new();
    let mut runs = Vec::new();
    for i in 0..=BRANCHES + 1 {
        nodes.push(station(
            i + 1,
            [5. * i as f64, 0., 4.],
            i == 0 || i == BRANCHES + 1,
        ));
        if i != 0 {
            runs.push((i, i + 1, 200));
        }
    }
    for i in 1..=BRANCHES {
        let x = 5. * i as f64;
        let y = (3.4 + 0.12 * i as f64) * if i % 2 == 0 { 1. } else { -1. };
        let corner = nodes.len() + 1;
        nodes.push(station(corner, [x, y, 4.], false));
        nodes.push(station(corner + 1, [x, y, 0.25 * (i % 5) as f64], true));
        runs.extend([(i + 1, corner, 100), (corner, corner + 1, 100)]);
    }
    let mut edges = Vec::new();
    for (start, end, dn) in runs {
        let a = nodes[start - 1].position;
        let b = nodes[end - 1].position;
        let mut from = start;
        for k in 1..=parts {
            let to = if k == parts {
                end
            } else {
                let at = std::array::from_fn(|j| a[j] + (b[j] - a[j]) * k as f64 / parts as f64);
                nodes.push(station(nodes.len() + 1, at, false));
                nodes.len()
            };
            edges.push(PipingEdge {
                id: edges.len() + 1,
                name: None,
                from,
                to,
                material: "steel".into(),
                hydraulic_data: Default::default(),
                kind: EdgeKind::Pipe {
                    dn,
                    schedule: "40".into(),
                    roughness_m: 4.5e-5,
                    minor_loss_k: 0.,
                    bend_radius_m: None,
                    insulation_thickness_m: 0.,
                    insulation_density_kg_m3: 0.,
                },
            });
            from = to;
        }
    }
    PipingNetwork {
        name: "Core 9 synthetic header".into(),
        version: 1,
        install_temperature_c: 21.,
        fluid: Fluid::water_20c(),
        materials: BTreeMap::from([("steel".into(), MaterialSpec::a106_gr_b())]),
        conditions: vec![OperatingCondition {
            id: "OPE".into(),
            name: "OPE".into(),
            temperature_c: 21.,
            pressure_pa: 0.,
            cycles: 7000,
        }],
        nodes,
        edges,
        stress_data: Default::default(),
        obstacles: vec![],
    }
}

fn pulse(t: f64) -> f64 {
    if !(0.0..0.12).contains(&t) {
        0.
    } else if t < 0.02 {
        t / 0.02
    } else if t < 0.08 {
        1. - 2. * (t - 0.02) / 0.06
    } else {
        (t - 0.12) / 0.04
    }
}

fn run(parts: usize, modes: usize, steps: usize) -> Result<(History, f64), String> {
    let net = header(parts);
    let times: Vec<_> = (0..=steps)
        .map(|i| DURATION_S * i as f64 / steps as f64)
        .collect();
    let thrusts: Vec<_> = times.iter().map(|&t| [2000. * pulse(t), 0.]).collect();
    let delayed: Vec<_> = times
        .iter()
        .map(|&t| [-1200. * pulse(t - 0.03), 0.])
        .collect();
    let loads = [
        LegHistory {
            nodes: [6, 7],
            axis: [0., 0., 1.],
            thrusts: &thrusts,
        },
        LegHistory {
            nodes: [31, 32],
            axis: [0., 1., 0.],
            thrusts: &delayed,
        },
    ];
    let stress = StressOptions {
        enable_tee_fittings: false,
        ..Default::default()
    };
    let modal = ModalOptions {
        num_modes: modes,
        damping_ratio: 0.035,
        ..Default::default()
    };
    let now = Instant::now();
    let history = transient::solve(
        &net,
        &net.conditions[0],
        &stress,
        &modal,
        &times,
        &loads,
        &[],
    )?;
    let elapsed = now.elapsed().as_secs_f64();
    if history.frequencies_hz.len() != modes
        || history.support_peaks.len() != BRANCHES + 2
        || history.support_moment_peaks.len() != BRANCHES + 2
        || history.edge_peaks.len() != RUNS * parts
    {
        return Err("Incomplete transient result".into());
    }
    Ok((history, elapsed))
}

fn main() -> Result<(), String> {
    let values = std::env::args()
        .skip(1)
        .map(|x| x.parse::<usize>())
        .collect::<Result<Vec<_>, _>>()
        .unwrap_or_default();
    let &[parts @ 1..=32, modes @ 2..=128, steps @ 1..=4800] = values.as_slice() else {
        return Err("Expected divisions per run (1–32), modes (2–128), intervals (1–4800)".into());
    };
    let (history, elapsed) = run(parts, modes, steps)?;
    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Output {
        divisions: usize,
        input_edges: usize,
        modes: usize,
        steps: usize,
        solve_seconds: f64,
        history: History,
    }
    let output = Output {
        divisions: parts,
        input_edges: RUNS * parts,
        modes,
        steps,
        solve_seconds: elapsed,
        history,
    };
    serde_json::to_writer(std::io::stdout().lock(), &output).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use transient::{LoadModeCheck, VerificationIssue};

    #[test]
    fn subdivision_preserves_station_ids_and_run_endpoints() {
        let base = header(1);
        for d in [4, 8, 16, 32] {
            let mesh = header(d);
            assert_eq!(mesh.nodes[..base.nodes.len()], base.nodes);
            assert_eq!(mesh.edges.len(), RUNS * d);
            for (run, edges) in base.edges.iter().zip(mesh.edges.chunks_exact(d)) {
                assert_eq!(edges[0].from, run.from);
                assert_eq!(edges[d - 1].to, run.to);
                assert!(edges.windows(2).all(|w| w[0].to == w[1].from));
                for edge in edges {
                    assert_eq!(1 + (edge.id - 1) / d, run.id);
                    assert_eq!(edge.kind, run.kind);
                }
            }
        }
    }

    #[test]
    fn reduced_reactions_match_an_independent_extraction_and_stay_under_review() {
        let (low, _) = run(4, 12, 240).unwrap();
        let (high, _) = run(4, 24, 240).unwrap();
        assert_eq!(high.reduced_modes, low.frequencies_hz.len());
        assert!(high.verified);
        assert_eq!(high.support_mode_check, LoadModeCheck::Review);
        assert!(high
            .edge_peaks
            .iter()
            .any(|p| !p.stress.passed && p.stress.ratio > 1.));
        assert_eq!(high.support_sensitivity.len(), low.support_peaks.len());
        for row in &high.support_sensitivity {
            let f = low
                .support_peaks
                .iter()
                .find(|r| r.node_id == row.node_id)
                .unwrap();
            let m = low
                .support_moment_peaks
                .iter()
                .find(|r| r.node_id == row.node_id)
                .unwrap();
            assert_eq!(row.reduced_force_peak.time_s, f.time_s);
            assert_eq!(row.reduced_moment_peak.time_s, m.time_s);
            for i in 0..3 {
                assert!((row.reduced_force_peak.force_kn[i] - f.force_kn[i]).abs() < 1e-6);
                assert!((row.reduced_moment_peak.moment_knm[i] - m.moment_knm[i]).abs() < 1e-6);
            }
        }
        let peak = low.governing_ratio.iter().copied().fold(0., f64::max);
        assert!((high.reduced_peak_ratio.unwrap() - peak).abs() < 1e-6);

        let (coarse, _) = run(4, 24, 120).unwrap();
        assert!(coarse
            .verification_issues
            .contains(&VerificationIssue::CoarseTimeStep));
        assert!(!coarse.verified);
        assert!(coarse.edge_peaks.iter().all(|p| !p.stress.passed));
    }
}
