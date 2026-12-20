//! Dynamics 10: load-dependent Ritz enrichment of support reactions, compared against a
//! complete dense modal reference. Diagnostic only. See docs/CORE_10_DYNAMICS.md.
//!
//! core10_dynamics <header|loop|riser|ring|ladder|fork> <divisions> <retained modes> <Ritz blocks> <intervals>
//!                 [--substeps N] [--json PATH]
//! core10_dynamics diagnose <header|loop|riser|ring|ladder|fork> <divisions> <retained modes> <intervals>
//!                 --blocks B1,B2,… [--substeps N] [--forward] [--json PATH]
//! core10_dynamics summarize PATH…
//! core10_dynamics <ring-validation|ladder-validation|fork-validation> PATH
//! See docs/CORE_11_DYNAMICS.md for the three-way diagnostic. --forward is accepted for compatibility.
//!
//! `diagnose` scores reference-free error detectors against the complete modal reference,
//! support by support. `summarize` pools the records of several `diagnose` JSON files.
use std::{collections::BTreeMap, time::Instant};

use piping_ir::{
    EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingEdge,
    PipingNetwork, PipingNode, SupportKind,
};
use piping_stress::{
    dynamics::{
        ritz::{
            self, CompleteDiagnostics, ConvergenceGuard, Integration, LoadChannel, LoadHistory,
            ReactionBasis, ReactionComparison, ReactionReview, RitzDiagnostics, RitzModel,
        },
        ModalOptions,
    },
    StressOptions,
};

#[path = "core10_dynamics/holdout.rs"]
mod holdout;

const DURATION_S: f64 = 1.2;
const DAMPING: f64 = 0.035;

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

/// Stations keep their IDs. Interior nodes are appended run by run.
fn network(
    name: &str,
    mut nodes: Vec<PipingNode>,
    runs: &[(usize, usize, u32)],
    parts: usize,
) -> PipingNetwork {
    let mut edges = Vec::new();
    for &(start, end, dn) in runs {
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
        name: name.into(),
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

/// The Core 9 twelve-branch header, with the same station numbering.
fn header(parts: usize) -> PipingNetwork {
    let mut nodes = Vec::new();
    let mut runs = Vec::new();
    for i in 0..=13 {
        nodes.push(station(i + 1, [5. * i as f64, 0., 4.], i == 0 || i == 13));
        if i != 0 {
            runs.push((i, i + 1, 200));
        }
    }
    for i in 1..=12 {
        let x = 5. * i as f64;
        let y = (3.4 + 0.12 * i as f64) * if i % 2 == 0 { 1. } else { -1. };
        let corner = nodes.len() + 1;
        nodes.push(station(corner, [x, y, 4.], false));
        nodes.push(station(corner + 1, [x, y, 0.25 * (i % 5) as f64], true));
        runs.extend([(i + 1, corner, 100), (corner, corner + 1, 100)]);
    }
    network("Core 9 synthetic header", nodes, &runs, parts)
}

/// A different topology: a DN150 line with a horizontal expansion loop, a tee and a drop,
/// and two DN80 branches. Five anchors.
fn expansion_loop(parts: usize) -> PipingNetwork {
    let at = [
        ([0., 0., 3.], true),
        ([10., 0., 3.], false),
        ([10., 6., 3.], false),
        ([16., 6., 3.], false),
        ([16., 0., 3.], false),
        ([26., 0., 3.], false),
        ([26., 0., 0.5], true),
        ([34., 0., 3.], false),
        ([34., -5., 3.], true),
        ([10., 0., 0.5], true),
        ([16., 6., 6.], true),
    ];
    let nodes = at
        .iter()
        .enumerate()
        .map(|(i, (p, a))| station(i + 1, *p, *a))
        .collect();
    let runs = [
        (1, 2, 150),
        (2, 3, 150),
        (3, 4, 150),
        (4, 5, 150),
        (5, 6, 150),
        (6, 7, 80),
        (6, 8, 150),
        (8, 9, 150),
        (2, 10, 80),
        (4, 11, 80),
    ];
    network("Core 10 expansion loop", nodes, &runs, parts)
}

/// A third topology, added after the detector was designed: a DN200 riser with two offsets,
/// a DN150 arm with a long DN100 drop, a DN200 header and a DN80 branch. Four anchors.
fn riser(parts: usize) -> PipingNetwork {
    let at = [
        ([0., 0., 0.], true),
        ([0., 0., 8.], false),
        ([4., 0., 8.], false),
        ([4., 0., 14.], false),
        ([4., 5., 14.], false),
        ([4., 5., 2.], true),
        ([10., 0., 14.], true),
        ([4., -4., 8.], true),
    ];
    let nodes = at
        .iter()
        .enumerate()
        .map(|(i, (p, a))| station(i + 1, *p, *a))
        .collect();
    let runs = [
        (1, 2, 200),
        (2, 3, 200),
        (3, 4, 200),
        (4, 5, 150),
        (5, 6, 100),
        (4, 7, 200),
        (3, 8, 80),
    ];
    network("Core 10 riser", nodes, &runs, parts)
}

fn history(knots: &[f64], force: &[f64]) -> LoadHistory {
    LoadHistory {
        knots_s: knots.to_vec(),
        force_n: force.to_vec(),
    }
}

fn interp(t: f64, x: &[f64], y: &[f64]) -> f64 {
    history(x, y).at(t)
}

fn zero() -> LoadHistory {
    history(&[0., DURATION_S], &[0., 0.])
}

/// Triangular half waves of alternating sign whose half periods shrink from 10 ms to 1 ms
/// (50 Hz to 500 Hz), starting at 10 ms. Every knot lies on a 0.5 ms grid.
fn sweep(amplitude_n: f64) -> LoadHistory {
    let mut t = vec![0., 0.01];
    let mut f = vec![0., 0.];
    let mut sign = 1.;
    for half_ms in [10., 8., 6., 5., 4., 3., 2., 1.] {
        let start = *t.last().unwrap();
        t.extend([start + half_ms / 2000., start + half_ms / 1000.]);
        f.extend([sign * amplitude_n, 0.]);
        sign = -sign;
    }
    t.push(DURATION_S);
    f.push(0.);
    history(&t, &f)
}

/// A 2 ms triangular impulse peaking at 1 ms, starting at `start_s`.
fn impulse(start_s: f64, amplitude_n: f64) -> LoadHistory {
    history(
        &[0., start_s, start_s + 0.001, start_s + 0.002, DURATION_S],
        &[0., 0., amplitude_n, 0., 0.],
    )
}

/// The estimator's combination rule and safety factor were chosen on the expansion loop with
/// 24 production modes alone. Everything else is scored separately as out-of-sample.
fn held_out(case: &str, retained: usize) -> bool {
    !(case == "loop" && retained == 24)
}

struct Case {
    net: PipingNetwork,
    channels: Vec<LoadChannel>,
    loads: Vec<(&'static str, Vec<LoadHistory>)>,
}

/// The four Core 9.2 load families: N6 Z and N31 Y, both on the same knots.
fn header_case(parts: usize) -> Case {
    let knots = [0., 0.02, 0.03, 0.05, 0.08, 0.11, 0.12, 0.15];
    let shape = ([0., 0.02, 0.08, 0.12], [0., 1., -1., 0.]);
    let a: Vec<_> = knots
        .iter()
        .map(|&t| 2000. * interp(t, &shape.0, &shape.1))
        .collect();
    let b: Vec<_> = knots
        .iter()
        .map(|&t| -1200. * interp(t - 0.03, &shape.0, &shape.1))
        .collect();
    let scaled = |s: f64| {
        let mut k: Vec<_> = knots.iter().map(|t| t * s).collect();
        k.push(DURATION_S);
        let mut fa = a.clone();
        let mut fb = b.clone();
        fa.push(0.);
        fb.push(0.);
        vec![history(&k, &fa), history(&k, &fb)]
    };
    let burst_t: Vec<_> = (0..=40)
        .map(|i| 0.003 * i as f64)
        .chain([DURATION_S])
        .collect();
    let burst_f: Vec<_> = (0..40)
        .map(|i| 1200. * [0., 1., 0., -1.][i % 4])
        .chain([0., 0.])
        .collect();
    Case {
        net: header(parts),
        channels: vec![
            LoadChannel {
                node_id: 6,
                axis: [0., 0., 1.],
            },
            LoadChannel {
                node_id: 31,
                axis: [0., 1., 0.],
            },
        ],
        loads: vec![
            ("original", scaled(1.)),
            ("slow", scaled(4.)),
            ("fast", scaled(0.1)),
            (
                "burst",
                vec![
                    history(&[0., DURATION_S], &[0., 0.]),
                    history(&burst_t, &burst_f),
                ],
            ),
            ("impact", vec![zero(), impulse(0.02, 3000.)]),
            ("sweep", vec![sweep(1000.), zero()]),
        ],
    }
}

/// Three channels, one oblique, on a loop: an X pulse at the loop corner N3, a delayed Y
/// triangle at N5 and a burst at N8 along (1, 0, −1).
fn loop_case(parts: usize) -> Case {
    let pulse = |s: f64| {
        vec![
            history(
                &[0., 0.01 * s, 0.04 * s, 0.05 * s, DURATION_S],
                &[0., 3000., 3000., 0., 0.],
            ),
            history(
                &[0., 0.015 * s, 0.025 * s, 0.045 * s, DURATION_S],
                &[0., 0., -2000., 0., 0.],
            ),
        ]
    };
    let burst_t: Vec<_> = (0..=32)
        .map(|i| 0.05 + 0.002 * i as f64)
        .chain([DURATION_S])
        .collect();
    let burst_f: Vec<_> = std::iter::once(0.)
        .chain((1..=32).map(|i| 1000. * [0., 1., 0., -1.][i % 4]))
        .chain([0.])
        .collect();
    let with = |mut v: Vec<LoadHistory>, third: LoadHistory| {
        v.push(third);
        v
    };
    let zero = history(&[0., DURATION_S], &[0., 0.]);
    let mut t = vec![0.];
    t.extend(&burst_t);
    let mut f = vec![0.];
    f.extend(&burst_f);
    Case {
        net: expansion_loop(parts),
        channels: vec![
            LoadChannel {
                node_id: 3,
                axis: [1., 0., 0.],
            },
            LoadChannel {
                node_id: 5,
                axis: [0., 1., 0.],
            },
            LoadChannel {
                node_id: 8,
                axis: [1., 0., -1.],
            },
        ],
        loads: vec![
            ("original", with(pulse(1.), zero.clone())),
            ("fast", with(pulse(0.1), zero.clone())),
            ("burst", vec![zero.clone(), zero.clone(), history(&t, &f)]),
            (
                "step",
                vec![
                    zero.clone(),
                    history(&[0., 0.02, 0.021, DURATION_S], &[0., 0., -2000., -2000.]),
                    zero.clone(),
                ],
            ),
            ("sweep", vec![sweep(1000.), zero.clone(), zero]),
        ],
    }
}

/// X at the lower offset N2, Y at the upper offset N4, Z at the arm end N5.
fn riser_case(parts: usize) -> Case {
    let pulse = |s: f64| {
        vec![
            history(
                &[0., 0.01 * s, 0.04 * s, 0.05 * s, DURATION_S],
                &[0., 3000., 3000., 0., 0.],
            ),
            history(
                &[0., 0.015 * s, 0.025 * s, 0.045 * s, DURATION_S],
                &[0., 0., -2000., 0., 0.],
            ),
            zero(),
        ]
    };
    // Six cycles at 83 Hz (3 ms quarter period) on the arm, from 20 ms.
    let mut t = vec![0.];
    let mut f = vec![0.];
    for i in 0..=24 {
        t.push(0.02 + 0.003 * i as f64);
        f.push(1000. * [0., 1., 0., -1.][i % 4]);
    }
    t.push(DURATION_S);
    f.push(0.);
    Case {
        net: riser(parts),
        channels: vec![
            LoadChannel {
                node_id: 2,
                axis: [1., 0., 0.],
            },
            LoadChannel {
                node_id: 4,
                axis: [0., 1., 0.],
            },
            LoadChannel {
                node_id: 5,
                axis: [0., 0., 1.],
            },
        ],
        loads: vec![
            ("original", pulse(1.)),
            ("fast", pulse(0.1)),
            ("burst", vec![zero(), zero(), history(&t, &f)]),
            ("impact", vec![zero(), impulse(0.02, 3000.), zero()]),
        ],
    }
}

/// A skew closed loop and three out-of-plane anchor legs. The first closed cycle in
/// this benchmark. The series is locked before scoring any reaction differences.
fn ring_case(parts: usize) -> Case {
    let points = [
        [0., 0., 3.],
        [8., 0., 3.],
        [12., 5., 4.],
        [9., 11., 5.],
        [2., 10., 4.],
        [-3., 4., 3.],
        [0., 0., -1.],
        [16., 5., 1.],
        [2., 14., 8.],
    ];
    let nodes = points
        .into_iter()
        .enumerate()
        .map(|(i, p)| station(i + 1, p, i >= 6))
        .collect();
    let runs = [
        (1, 2, 150),
        (2, 3, 150),
        (3, 4, 150),
        (4, 5, 150),
        (5, 6, 150),
        (6, 1, 150),
        (1, 7, 100),
        (3, 8, 80),
        (5, 9, 150),
    ];
    let channels = vec![
        LoadChannel {
            node_id: 2,
            axis: [1., -2., 3.],
        },
        LoadChannel {
            node_id: 4,
            axis: [2., 1., 0.],
        },
        LoadChannel {
            node_id: 6,
            axis: [-1., 1., 2.],
        },
    ];
    // Fixed LCG, high 32 bits. Signed amplitudes in whole newtons, timing
    // in half-millisecond ticks. The twelve histories vary in bandwidth.
    let mut seed = 11_235_813_u64;
    let mut draw = || {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
        (seed >> 32) as u32
    };
    let mut loads = Vec::new();
    for (i, name) in [
        "r01", "r02", "r03", "r04", "r05", "r06", "r07", "r08", "r09", "r10", "r11", "r12",
    ]
    .into_iter()
    .enumerate()
    {
        let mut histories = Vec::new();
        for _ in &channels {
            let mut tick = 1 + draw() % 60;
            let mut knots = vec![0., tick as f64 / 2000.];
            let mut forces = vec![0., 0.];
            for _ in 0..12 {
                tick += (1 + draw() % 4) * [1, 2, 6, 24][i % 4];
                knots.push(tick as f64 / 2000.);
                forces.push((draw() % 6001) as f64 - 3000.);
            }
            knots.extend([(tick + 1 + draw() % 8) as f64 / 2000., DURATION_S]);
            forces.extend([0., 0.]);
            histories.push(history(&knots, &forces));
        }
        loads.push((name, histories));
    }
    Case {
        net: network("Dynamics 11 skew ring", nodes, &runs, parts),
        channels,
        loads,
    }
}

/// Provide the physical input and complete response for the independent SciPy check.
/// No Rust eigenvectors, mode participation or modal reaction coefficients are used
/// for the other integrator.
fn validation(name: &str, path: &str) -> Result<(), String> {
    let case = case_named(name, 6)?;
    let model = build(&case, 24)?;
    let (complete, _) = model.complete()?;
    let mut histories = Vec::new();
    for (name, loads) in &case.loads {
        let result = ritz::reaction_history(
            &complete,
            DAMPING,
            loads,
            DURATION_S,
            2400,
            Integration::Analytical,
        )?;
        histories.push(serde_json::json!({
            "name":name, "loads":loads, "nodes":result.nodes, "values":result.values
        }));
    }
    let out = serde_json::json!({
        "case":name, "network":case.net, "operators":model.validation_operators()?, "omega":complete.omega,
        "durationS":DURATION_S,"damping":DAMPING,"steps":2400,"histories":histories
    });
    let file = std::fs::File::create(path).map_err(|e| e.to_string())?;
    serde_json::to_writer(std::io::BufWriter::new(file), &out).map_err(|e| e.to_string())
}

fn case_named(name: &str, parts: usize) -> Result<Case, String> {
    Ok(match name {
        "header" => header_case(parts),
        "loop" => loop_case(parts),
        "riser" => riser_case(parts),
        "ring" => ring_case(parts),
        "ladder" => holdout::ladder(parts),
        "fork" => holdout::fork(parts),
        _ => return Err(format!("Unknown case {name}")),
    })
}

fn build(case: &Case, retained: usize) -> Result<RitzModel, String> {
    let stress = StressOptions {
        enable_tee_fittings: false,
        ..Default::default()
    };
    let modal = ModalOptions {
        num_modes: retained,
        damping_ratio: DAMPING,
        ..Default::default()
    };
    RitzModel::build(
        &case.net,
        &case.net.conditions[0],
        &stress,
        &modal,
        &case.channels,
    )
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    history: &'static str,
    basis: String,
    size: usize,
    integration: Integration,
    #[serde(flatten)]
    comparison: ReactionComparison,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Guard {
    history: &'static str,
    /// Largest true force and moment error of the analytically integrated enrichment.
    true_force_percent: f64,
    true_moment_percent: f64,
    #[serde(flatten)]
    guard: ConvergenceGuard,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Output {
    case: String,
    divisions: usize,
    retained: usize,
    blocks: usize,
    steps: usize,
    substeps: usize,
    complete: CompleteDiagnostics,
    retained_basis: RitzDiagnostics,
    ritz: RitzDiagnostics,
    seconds: BTreeMap<&'static str, f64>,
    rows: Vec<Row>,
    guards: Vec<Guard>,
    warnings: Vec<String>,
}

fn study(
    name: &str,
    parts: usize,
    retained: usize,
    blocks: usize,
    steps: usize,
    substeps: usize,
) -> Result<Output, String> {
    let case = case_named(name, parts)?;
    let mut seconds = BTreeMap::new();
    let mut clock = Instant::now();
    let mut lap = |key, seconds: &mut BTreeMap<_, _>| {
        seconds.insert(key, clock.elapsed().as_secs_f64());
        clock = Instant::now();
    };
    let model = build(&case, retained)?;
    lap("productionModes", &mut seconds);
    let (base, retained_basis) = model.ritz(0)?;
    let (enriched, ritz_diag) = model.ritz(blocks)?;
    lap("ritz", &mut seconds);
    let (complete, complete_diag) = model.complete()?;
    lap("completeReference", &mut seconds);
    let equal = complete.truncated(enriched.len());
    let mut rows = Vec::new();
    let mut guards = Vec::new();
    for (label, loads) in &case.loads {
        let go =
            |b: &ReactionBasis, i| ritz::reaction_history(b, DAMPING, loads, DURATION_S, steps, i);
        let reference = go(&complete, Integration::Analytical)?;
        let mut push =
            |basis: String, b: &ReactionBasis, i| -> Result<ReactionComparison, String> {
                let comparison = ritz::compare(&go(b, i)?, &reference)?;
                let summary = comparison.clone();
                rows.push(Row {
                    history: label,
                    basis,
                    size: b.len(),
                    integration: i,
                    comparison,
                });
                Ok(summary)
            };
        push("retained".into(), &base, Integration::Analytical)?;
        push("modal".into(), &equal, Integration::Analytical)?;
        let truth = push("ritz".into(), &enriched, Integration::Analytical)?;
        push(
            "ritz".into(),
            &enriched,
            Integration::Newmark { substeps: 1 },
        )?;
        push("ritz".into(), &enriched, Integration::Newmark { substeps })?;
        let guard = ritz::convergence_guard(
            &model,
            blocks,
            DAMPING,
            loads,
            DURATION_S,
            steps,
            Some(substeps),
        )?;
        guards.push(Guard {
            history: label,
            true_force_percent: truth.max_force_percent,
            true_moment_percent: truth.max_moment_percent,
            guard,
        });
    }
    lap("histories", &mut seconds);
    Ok(Output {
        case: name.into(),
        divisions: parts,
        retained: model.production_modes(),
        blocks,
        steps,
        substeps,
        complete: complete_diag,
        retained_basis,
        ritz: ritz_diag,
        seconds,
        rows,
        guards,
        warnings: model.warnings.clone(),
    })
}

/// One support component of one candidate history, scored by every detector.
#[derive(serde::Serialize, serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(Default))]
struct Record {
    /// Spatial divisions and time intervals are stored once per report.
    #[serde(skip)]
    grid: (usize, usize),
    case: String,
    retained: usize,
    blocks: usize,
    size: usize,
    history: String,
    held_out: bool,
    /// "analytical" or "newmark/<substeps>".
    integration: String,
    node: usize,
    /// "force" or "moment".
    component: String,
    /// Against the complete modal reference: the truth, only available in this bench.
    true_percent: f64,
    true_flag: bool,
    /// New estimate: `max(residual, next block) + time`, flagged with the safety factor or
    /// when the unresolved exposure exceeds 5%.
    estimate_percent: f64,
    estimate_flag: bool,
    /// Its parts. `time` is the Richardson estimate, zero for analytical integration.
    residual_percent: f64,
    time_percent: f64,
    unresolved_percent: f64,
    /// Previous guard: `blocks / 2` against `blocks`, plus `s` against `2s` substeps.
    nested_percent: f64,
    nested_flag: bool,
    /// Previous composite guard, including the highest-frequency coarse-step rule.
    composite_flag: bool,
    /// `blocks` against `blocks + 1`, both analytical.
    next_block_percent: f64,
    /// Dynamics 11. Older reports have no forward comparison, never count them as quiet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    forward: Option<Forward>,
    /// Actual diagnostic decision made before scoring against the reference.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    review_flag: Option<bool>,
}

#[derive(serde::Serialize, serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Forward {
    blocks: usize,
    percent: f64,
    flag: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DiagnoseHistory {
    history: &'static str,
    held_out: bool,
    integration: Integration,
    truth: ReactionComparison,
    #[serde(flatten)]
    review: ReactionReview,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DiagnoseConfig {
    blocks: usize,
    size: usize,
    ritz: RitzDiagnostics,
    histories: Vec<DiagnoseHistory>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Diagnose {
    case: String,
    divisions: usize,
    retained: usize,
    steps: usize,
    substeps: usize,
    complete: CompleteDiagnostics,
    configs: Vec<DiagnoseConfig>,
    records: Vec<Record>,
    summary: Vec<Score>,
    seconds: BTreeMap<&'static str, f64>,
    warnings: Vec<String>,
}

fn integration_tag(i: Integration) -> String {
    match i {
        Integration::Analytical => "analytical".to_string(),
        Integration::Newmark { substeps } => format!("newmark/{substeps}"),
    }
}

fn diagnose(
    name: &str,
    parts: usize,
    retained: usize,
    steps: usize,
    blocks: &[usize],
    substeps: usize,
) -> Result<Diagnose, String> {
    let case = case_named(name, parts)?;
    let mut seconds = BTreeMap::new();
    let mut clock = Instant::now();
    let mut lap = |key, seconds: &mut BTreeMap<_, _>| {
        seconds.insert(key, clock.elapsed().as_secs_f64());
        clock = Instant::now();
    };
    let model = build(&case, retained)?;
    let (complete, complete_diag) = model.complete()?;
    lap("modelAndCompleteReference", &mut seconds);
    let mut configs = Vec::new();
    let mut records = Vec::new();
    for &b in blocks {
        let (probe, ritz_diag) = model.reaction_review_basis(b)?;
        let size = ritz_diag.retained_modes + ritz_diag.ritz_vectors;
        let mut histories = Vec::new();
        for (label, loads) in &case.loads {
            let reference = ritz::reaction_history(
                &complete,
                DAMPING,
                loads,
                DURATION_S,
                steps,
                Integration::Analytical,
            )?;
            for integration in [Integration::Analytical, Integration::Newmark { substeps }] {
                let (candidate, review) =
                    probe.review(DAMPING, loads, DURATION_S, steps, integration)?;
                // No complete solution enters the decision above.
                let truth = ritz::compare(&candidate, &reference)?;
                for (i, t) in truth.anchors.iter().enumerate() {
                    let decision = &review.anchors[i];
                    let e = &review.estimate.anchors[i];
                    let n = &review.old_guard.basis.anchors[i];
                    let tm = review.old_guard.time.as_ref().map(|time| &time.anchors[i]);
                    let f = &review.forward.anchors[i];
                    assert_eq!(decision.node_id, t.node_id);
                    for (component, tv, ev, nv, tmv, fv, flags) in [
                        (
                            "force",
                            &t.force_kn,
                            &e.force_kn,
                            &n.force_kn,
                            tm.map(|m| m.force_kn),
                            &f.force_kn,
                            decision.force,
                        ),
                        (
                            "moment",
                            &t.moment_knm,
                            &e.moment_knm,
                            &n.moment_knm,
                            tm.map(|m| m.moment_knm),
                            &f.moment_knm,
                            decision.moment,
                        ),
                    ] {
                        records.push(Record {
                            grid: (parts, steps),
                            case: name.into(),
                            retained: model.production_modes(),
                            blocks: b,
                            size,
                            history: (*label).into(),
                            held_out: held_out(name, model.production_modes()),
                            integration: integration_tag(integration),
                            node: t.node_id,
                            component: component.into(),
                            true_percent: tv.percent,
                            true_flag: tv.sensitive,
                            estimate_percent: ev.percent,
                            estimate_flag: flags.estimate,
                            residual_percent: ev.residual_percent,
                            time_percent: ev.time_percent,
                            unresolved_percent: ev.unresolved_percent,
                            nested_percent: nv.percent + tmv.map_or(0., |v| v.percent),
                            nested_flag: flags.nested,
                            composite_flag: flags.nested || review.old_guard.coarse_time_step,
                            next_block_percent: ev.next_block_percent,
                            forward: Some(Forward {
                                blocks: review.refined_blocks,
                                percent: fv.percent,
                                flag: flags.forward,
                            }),
                            review_flag: Some(flags.review),
                        });
                    }
                }
                histories.push(DiagnoseHistory {
                    history: label,
                    held_out: held_out(name, model.production_modes()),
                    integration,
                    truth,
                    review,
                });
            }
        }
        configs.push(DiagnoseConfig {
            blocks: b,
            size,
            ritz: ritz_diag,
            histories,
        });
    }
    lap("histories", &mut seconds);
    let summary = score(&records);
    Ok(Diagnose {
        case: name.into(),
        divisions: parts,
        retained: model.production_modes(),
        steps,
        substeps,
        complete: complete_diag,
        configs,
        records,
        summary,
        seconds,
        warnings: model.warnings.clone(),
    })
}

/// Confusion counts of one detector against the complete reference.
#[derive(serde::Serialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
struct Score {
    detector: &'static str,
    /// "support" counts each support component. "history" flags a candidate history when any
    /// of its supports is flagged.
    level: &'static str,
    subset: &'static str,
    caught: usize,
    missed: usize,
    false_alarms: usize,
    quiet: usize,
    /// Estimated over true percent, for support records whose true error is at least 1%.
    ratio_min: Option<f64>,
    ratio_median: Option<f64>,
    ratio_max: Option<f64>,
}

fn score(records: &[Record]) -> Vec<Score> {
    type Get = fn(&Record) -> (bool, Option<f64>);
    // The two parts of the estimate alone, each with the plain 5% screen and no safety factor.
    fn part(r: &Record, basis: f64) -> (bool, Option<f64>) {
        let v = basis + r.time_percent;
        (v > 5. || r.unresolved_percent > 5., Some(v))
    }
    let mut detectors: Vec<(&'static str, Get)> = vec![
        ("estimate", |r| (r.estimate_flag, Some(r.estimate_percent))),
        // Exploratory union after inspecting the original misses. This combines
        // flags, not numerical bounds. It has no role in the production check.
        ("either", |r| (r.estimate_flag || r.nested_flag, None)),
        ("residual", |r| part(r, r.residual_percent)),
        ("nextBlock", |r| part(r, r.next_block_percent)),
        ("nested", |r| (r.nested_flag, Some(r.nested_percent))),
        ("composite", |r| (r.composite_flag, None)),
    ];
    if records.iter().all(|r| r.review_flag.is_some()) {
        detectors.insert(0, ("review", |r| (r.review_flag.unwrap(), None)));
    }
    if records.iter().all(|r| r.forward.is_some()) {
        detectors.push(("forwardOnly", |r| {
            let f = r.forward.as_ref().unwrap();
            (f.flag, Some(f.percent))
        }));
        // Compare both directions of enrichment: a small forward change can coincide
        // with a large change when removing blocks, and vice versa.
        detectors.push(("forward", |r| {
            (r.estimate_flag || r.forward.as_ref().unwrap().flag, None)
        }));
        detectors.push(("threeWay", |r| {
            (
                r.estimate_flag || r.nested_flag || r.forward.as_ref().unwrap().flag,
                None,
            )
        }));
    }
    let subsets: [(&'static str, fn(&Record) -> bool); 3] = [
        ("all", |_| true),
        ("designed", |r| !r.held_out),
        ("heldOut", |r| r.held_out),
    ];
    let tally = |s: &mut Score, truth: bool, flag: bool| match (truth, flag) {
        (true, true) => s.caught += 1,
        (true, false) => s.missed += 1,
        (false, true) => s.false_alarms += 1,
        (false, false) => s.quiet += 1,
    };
    let mut out = Vec::new();
    for (subset, keep) in subsets {
        let chosen: Vec<&Record> = records.iter().filter(|r| keep(r)).collect();
        if chosen.is_empty() {
            continue;
        }
        for &(detector, get) in &detectors {
            let mut s = Score {
                detector,
                level: "support",
                subset,
                ..Default::default()
            };
            let mut ratios = Vec::new();
            for r in &chosen {
                let (flag, est) = get(r);
                tally(&mut s, r.true_flag, flag);
                if let (true, Some(e)) = (r.true_percent >= 1., est) {
                    ratios.push(e / r.true_percent);
                }
            }
            ratios.sort_by(f64::total_cmp);
            if let (Some(lo), Some(hi)) = (ratios.first(), ratios.last()) {
                s.ratio_min = Some(*lo);
                s.ratio_median = Some(ratios[ratios.len() / 2]);
                s.ratio_max = Some(*hi);
            }
            let mut h = Score {
                detector,
                level: "history",
                subset,
                ..Default::default()
            };
            let mut groups: BTreeMap<_, (bool, bool)> = BTreeMap::new();
            for r in &chosen {
                let g = groups
                    .entry((
                        r.grid,
                        &r.case,
                        r.retained,
                        r.blocks,
                        &r.history,
                        &r.integration,
                    ))
                    .or_default();
                g.0 |= r.true_flag;
                g.1 |= get(r).0;
            }
            for &(t, f) in groups.values() {
                tally(&mut h, t, f);
            }
            out.extend([s, h]);
        }
    }
    out
}

fn print_scores(scores: &[Score]) {
    println!(
        "subset    level    detector    caught missed false quiet  est/true min    med    max"
    );
    let f = |x: Option<f64>| x.map_or("-".to_string(), |v| format!("{v:.2}"));
    for s in scores {
        println!(
            "{:<9} {:<8} {:<10} {:>6} {:>6} {:>5} {:>5}  {:>12} {:>6} {:>6}",
            s.subset,
            s.level,
            s.detector,
            s.caught,
            s.missed,
            s.false_alarms,
            s.quiet,
            f(s.ratio_min),
            f(s.ratio_median),
            f(s.ratio_max)
        );
    }
}

fn print_diagnose(d: &Diagnose) {
    println!(
        "{} d={} free DOFs {} | {} production modes | {} steps, Newmark {} substeps",
        d.case, d.divisions, d.complete.free_dofs, d.retained, d.steps, d.substeps
    );
    println!(
        "Percent of each support's peak, worst support. resid/next/time/unres are the estimate's parts (max of force and moment)."
    );
    println!(
        "blocks size history  integration   true F%/M%        estimate F%/M%     resid    next    time   unres  est   nested F%/M%      old   decision   top coordinate"
    );
    let review = |c| c == piping_stress::dynamics::transient::LoadModeCheck::Review;
    for c in &d.configs {
        for h in &c.histories {
            let newmark = matches!(h.integration, Integration::Newmark { .. });
            let t = h.review.old_guard.time.as_ref().filter(|_| newmark);
            let add = |f: fn(&ReactionComparison) -> f64| t.map_or(0., f);
            let most = |f: fn(&ritz::EstimatedError) -> f64| {
                h.review
                    .estimate
                    .anchors
                    .iter()
                    .flat_map(|a| [f(&a.force_kn), f(&a.moment_knm)])
                    .fold(0., f64::max)
            };
            let top = h
                .review
                .estimate
                .coordinates
                .first()
                .map_or(String::new(), |k| {
                    format!(
                        "#{} {:.0} Hz rho={:.1e} {:.2}%",
                        k.index, k.hz, k.pair_residual, k.percent
                    )
                });
            println!(
                "{:>6} {:>4} {:<8} {:<13} {:>7.3}/{:<7.3}  {:>7.3}/{:<7.3}  {:>7.2} {:>7.2} {:>7.2} {:>7.2}  {:<4}  {:>7.3}/{:<7.3}  {:<4}  {:<8}   {}",
                c.blocks,
                c.size,
                h.history,
                integration_tag(h.integration),
                h.truth.max_force_percent,
                h.truth.max_moment_percent,
                h.review.estimate.max_force_percent,
                h.review.estimate.max_moment_percent,
                most(|e| e.residual_percent),
                most(|e| e.next_block_percent),
                most(|e| e.time_percent),
                most(|e| e.unresolved_percent),
                if review(h.review.estimate.check) { "rev" } else { "ok" },
                h.review.old_guard.basis.max_force_percent + add(|c| c.max_force_percent),
                h.review.old_guard.basis.max_moment_percent + add(|c| c.max_moment_percent),
                if review(h.review.old_guard.check) { "rev" } else { "ok" },
                if review(h.review.check) { "review" } else { "quiet" },
                top
            );
        }
    }
    print_scores(&d.summary);
    println!("seconds {:?}", d.seconds);
}

fn summarize(paths: &[String]) -> Result<Vec<Score>, String> {
    #[derive(serde::Deserialize)]
    struct Records {
        divisions: usize,
        steps: usize,
        records: Vec<Record>,
    }
    let mut all = Vec::new();
    for p in paths {
        let text = std::fs::read_to_string(p).map_err(|e| format!("{p}: {e}"))?;
        let mut r: Records = serde_json::from_str(&text).map_err(|e| format!("{p}: {e}"))?;
        for record in &mut r.records {
            record.grid = (r.divisions, r.steps);
            // Early reports also applied Newmark flags to analytical histories.
            if record.integration == "analytical" {
                record.composite_flag = record.nested_flag;
            }
        }
        all.extend(r.records);
    }
    if all.is_empty() {
        return Err("No records".into());
    }
    Ok(score(&all))
}

fn print(o: &Output) {
    println!(
        "{} d={} free DOFs {} | retained {} modes ({:.3} Hz) + {} Ritz vectors ({:.1} Hz) vs {} complete ({:.1} Hz)",
        o.case, o.divisions, o.complete.free_dofs, o.retained, o.retained_basis.highest_hz,
        o.ritz.ritz_vectors, o.ritz.highest_hz, o.complete.free_dofs, o.complete.highest_hz
    );
    println!(
        "checks: production freq {:.2e}, complete closure {:.2e}, retained closure {:.2e}, Ritz closure {:.2e}, orthogonality {:.2e}, mode residual {:.2e}",
        o.complete.production_frequency_error, o.complete.static_closure_error,
        o.retained_basis.static_closure_error, o.ritz.static_closure_error,
        o.ritz.orthogonality_error, o.ritz.mode_residual
    );
    println!("history   basis     size  integration     force %   flags  moment %  flags");
    for r in &o.rows {
        let i = match r.integration {
            Integration::Analytical => "analytical".to_string(),
            Integration::Newmark { substeps } => format!("newmark/{substeps}"),
        };
        println!(
            "{:<9} {:<9} {:>4}  {:<13} {:>8.3} N{:<3} {:>2}  {:>8.3} N{:<3} {:>2}",
            r.history,
            r.basis,
            r.size,
            i,
            r.comparison.max_force_percent,
            r.comparison.max_force_node,
            r.comparison.force_flags,
            r.comparison.max_moment_percent,
            r.comparison.max_moment_node,
            r.comparison.moment_flags
        );
    }
    println!("history   true F%/M%        nested F%/M%      time F%/M%       coarse  guard");
    for g in &o.guards {
        let t = g.guard.time.as_ref().map_or((f64::NAN, f64::NAN), |t| {
            (t.max_force_percent, t.max_moment_percent)
        });
        println!(
            "{:<9} {:>7.3}/{:<7.3}  {:>7.3}/{:<7.3}  {:>7.3}/{:<7.3}  {:<6}  {:?}",
            g.history,
            g.true_force_percent,
            g.true_moment_percent,
            g.guard.basis.max_force_percent,
            g.guard.basis.max_moment_percent,
            t.0,
            t.1,
            g.guard.coarse_time_step,
            g.guard.check
        );
    }
    println!("seconds {:?}", o.seconds);
}

fn main() -> Result<(), String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let [action, path] = args.as_slice() {
        if let Some(name @ ("ring" | "ladder" | "fork")) = action.strip_suffix("-validation") {
            return validation(name, path);
        }
    }
    let mut substeps = 16;
    let mut json = None;
    let mut blocks: Option<String> = None;
    let mut forward = false;
    let mut positional = Vec::new();
    let mut it = args.iter();
    while let Some(a) = it.next() {
        match a.as_str() {
            "--substeps" => {
                substeps = it
                    .next()
                    .and_then(|s| s.parse().ok())
                    .ok_or("--substeps N")?
            }
            "--json" => json = Some(it.next().ok_or("--json PATH")?.clone()),
            "--forward" => forward = true,
            "--blocks" => blocks = Some(it.next().ok_or("--blocks B1,B2,…")?.clone()),
            _ => positional.push(a.clone()),
        }
    }
    if forward && positional.first().map(String::as_str) != Some("diagnose") {
        return Err("--forward is only available with diagnose".into());
    }
    if positional.first().map(String::as_str) == Some("summarize") {
        let scores = summarize(&positional[1..])?;
        print_scores(&scores);
        if let Some(path) = json {
            let file = std::fs::File::create(&path).map_err(|e| e.to_string())?;
            serde_json::to_writer_pretty(std::io::BufWriter::new(file), &scores)
                .map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
    if positional.first().map(String::as_str) == Some("diagnose") {
        let usage = "Expected diagnose <header|loop|riser|ring|ladder|fork> <divisions 1-16> <retained modes 2-256> <intervals 1-9600> --blocks B1,B2,… (each 2-256)";
        let [_, case, numbers @ ..] = positional.as_slice() else {
            return Err(usage.into());
        };
        let n: Vec<usize> = numbers
            .iter()
            .map(|x| x.parse())
            .collect::<Result<_, _>>()
            .map_err(|_| usage)?;
        let &[parts @ 1..=16, retained @ 2..=256, steps @ 1..=9600] = n.as_slice() else {
            return Err(usage.into());
        };
        let list = blocks.as_deref().ok_or(usage)?;
        let blocks: Vec<usize> = list
            .split(',')
            .map(|x| x.parse().ok().filter(|b| (2..=256).contains(b)))
            .collect::<Option<_>>()
            .ok_or(usage)?;
        let out = diagnose(case, parts, retained, steps, &blocks, substeps)?;
        print_diagnose(&out);
        if let Some(path) = json {
            let file = std::fs::File::create(&path).map_err(|e| e.to_string())?;
            serde_json::to_writer(std::io::BufWriter::new(file), &out)
                .map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
    let usage = "Expected <header|loop|riser|ring|ladder|fork> <divisions 1-16> <retained modes 2-256> <Ritz blocks 2-256> <intervals 1-9600>";
    let [case, numbers @ ..] = positional.as_slice() else {
        return Err(usage.into());
    };
    let n: Vec<usize> = numbers
        .iter()
        .map(|x| x.parse())
        .collect::<Result<_, _>>()
        .map_err(|_| usage)?;
    let &[parts @ 1..=16, retained @ 2..=256, blocks @ 2..=256, steps @ 1..=9600] = n.as_slice()
    else {
        return Err(usage.into());
    };
    let out = study(case, parts, retained, blocks, steps, substeps)?;
    print(&out);
    if let Some(path) = json {
        let file = std::fs::File::create(&path).map_err(|e| e.to_string())?;
        serde_json::to_writer(std::io::BufWriter::new(file), &out).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use piping_stress::dynamics::transient::{self, LegHistory};

    #[test]
    fn either_counts_each_check_once_and_separates_meshes_and_time_grids() {
        let a = Record {
            grid: (6, 2400),
            true_flag: true,
            estimate_flag: true,
            ..Default::default()
        };
        let b = Record {
            grid: (8, 2400),
            estimate_flag: false,
            nested_flag: true,
            ..a.clone()
        };
        let c = Record {
            grid: (8, 1200),
            true_flag: false,
            estimate_flag: true,
            ..b.clone()
        };
        let scores = score(&[a, b, c]);
        for level in ["support", "history"] {
            let s = scores
                .iter()
                .find(|s| s.detector == "either" && s.subset == "all" && s.level == level)
                .unwrap();
            assert_eq!((s.caught, s.missed, s.false_alarms, s.quiet), (2, 0, 1, 0));
        }
    }

    #[test]
    fn complete_reference_and_ritz_close_the_static_reactions() {
        for case in [header_case(2), loop_case(2)] {
            let model = build(&case, 12).unwrap();
            let (complete, c) = model.complete().unwrap();
            assert_eq!(complete.len(), model.free_dofs());
            assert!(c.static_closure_error < 1e-8, "{c:?}");
            assert!(c.production_frequency_error < 1e-8, "{c:?}");
            assert!(c.flexibility_asymmetry < 1e-10, "{c:?}");
            let (_, retained) = model.ritz(0).unwrap();
            assert!(retained.static_closure_error > 1e-3, "{retained:?}");
            let (ritz, r) = model.ritz(4).unwrap();
            assert_eq!(ritz.len(), 12 + 4 * case.channels.len());
            assert!(r.static_closure_error < 1e-8, "{r:?}");
            assert!(
                r.orthogonality_error < 1e-10 && r.mode_residual < 1e-6,
                "{r:?}"
            );
            // Enrichment never loses the retained spectrum: Ritz values bound from above.
            for (a, b) in ritz.omega.iter().zip(&complete.omega) {
                assert!(*a >= b * (1. - 1e-9));
            }
            // Every comparison on the full basis against itself is exact.
            let loads = &case.loads[0].1;
            let h = ritz::reaction_history(
                &complete,
                DAMPING,
                loads,
                DURATION_S,
                240,
                Integration::Analytical,
            )
            .unwrap();
            let same = ritz::compare(&h, &h).unwrap();
            assert_eq!(same.force_flags + same.moment_flags, 0);
            let low = ritz::reaction_history(
                &model.ritz(0).unwrap().0,
                DAMPING,
                loads,
                DURATION_S,
                240,
                Integration::Analytical,
            )
            .unwrap();
            let high = ritz::reaction_history(
                &ritz,
                DAMPING,
                loads,
                DURATION_S,
                240,
                Integration::Analytical,
            )
            .unwrap();
            let (a, b) = (
                ritz::compare(&low, &h).unwrap(),
                ritz::compare(&high, &h).unwrap(),
            );
            assert!(
                b.max_force_percent < a.max_force_percent,
                "{} {}",
                a.max_force_percent,
                b.max_force_percent
            );
        }
    }

    #[test]
    fn retained_newmark_reactions_match_the_production_transient() {
        // One substep reproduces the native implicit midpoint scheme with interval averages.
        let case = header_case(2);
        let model = build(&case, 12).unwrap();
        let steps = 600;
        let loads = &case.loads[0].1;
        let h = ritz::reaction_history(
            &model.ritz(0).unwrap().0,
            DAMPING,
            loads,
            DURATION_S,
            steps,
            Integration::Newmark { substeps: 1 },
        )
        .unwrap();
        let times: Vec<_> = (0..=steps)
            .map(|i| DURATION_S * i as f64 / steps as f64)
            .collect();
        let thrust =
            |l: &LoadHistory| -> Vec<[f64; 2]> { times.iter().map(|&t| [l.at(t), 0.]).collect() };
        let (a, b) = (thrust(&loads[0]), thrust(&loads[1]));
        let legs = [
            LegHistory {
                nodes: [6, 7],
                axis: [0., 0., 1.],
                thrusts: &a,
            },
            LegHistory {
                nodes: [31, 32],
                axis: [0., 1., 0.],
                thrusts: &b,
            },
        ];
        let stress = StressOptions {
            enable_tee_fittings: false,
            ..Default::default()
        };
        let modal = ModalOptions {
            num_modes: 12,
            damping_ratio: DAMPING,
            ..Default::default()
        };
        let native = transient::solve(
            &case.net,
            &case.net.conditions[0],
            &stress,
            &modal,
            &times,
            &legs,
            &[],
        )
        .unwrap();
        assert_eq!(native.support_peaks.len(), h.nodes.len());
        let nn = h.nodes.len();
        let mut worst: f64 = 0.;
        for p in &native.support_peaks {
            let s = h.nodes.iter().position(|&n| n == p.node_id).unwrap();
            let norm = |i: usize| (0..3).map(|k| h.values[i * nn + s][k].powi(2)).sum::<f64>();
            let i = (0..steps)
                .max_by(|&x, &y| norm(x).total_cmp(&norm(y)))
                .unwrap();
            assert!((h.times_s[i] - p.time_s).abs() < 1e-12, "N{}", p.node_id);
            for k in 0..3 {
                worst = worst.max((h.values[i * nn + s][k] - p.force_kn[k]).abs());
                worst = worst.max((h.values[i * nn + s][3 + k] - p.moment_knm[k]).abs());
            }
        }
        assert!(worst < 1e-7, "{worst}");
    }

    #[test]
    fn skew_ring_histories_are_reproducible_and_grid_aligned() {
        let case = ring_case(6);
        assert_eq!(case.loads.len(), 12);
        assert_eq!(case.loads, ring_case(6).loads);
        assert_eq!(case.loads[0].1[0].force_n[2], -169.);
        assert_eq!(case.loads[0].1[0].knots_s[2], 0.0295);
        for (_, loads) in &case.loads {
            assert_eq!(loads.len(), 3);
            for load in loads {
                assert_eq!(load.knots_s.last(), Some(&DURATION_S));
                assert!(load.knots_s.windows(2).all(|w| w[1] > w[0]));
                assert!(load
                    .knots_s
                    .iter()
                    .all(|t| (t * 2000. - (t * 2000.).round()).abs() < 1e-9));
            }
        }
        let model = build(&case, 24).unwrap();
        assert_eq!(model.free_dofs(), 306);
        let dense = model.validation_operators().unwrap();
        assert_eq!(dense["reaction"].as_array().unwrap().len(), 306);
        assert_eq!(dense["rows"].as_array().unwrap().len(), 18);
    }

    #[test]
    fn forward_refinement_compares_the_signed_candidate_with_a_larger_analytical_basis() {
        assert_eq!(ritz::forward_blocks(5).unwrap(), 7);
        assert!(ritz::forward_blocks(1).is_err());
        assert!(ritz::forward_blocks(usize::MAX).is_err());
        let case = loop_case(2);
        let model = build(&case, 12).unwrap();
        let loads = &case.loads[2].1;
        let basis = model.ritz(8).unwrap().0;
        let refined = model.ritz(10).unwrap().0;
        let check = |b: &ReactionBasis, i| {
            ritz::forward_comparison(&basis, b, DAMPING, loads, DURATION_S, 600, i)
        };
        let analytical = Integration::Analytical;
        assert!(check(&model.ritz(9).unwrap().0, analytical).is_err());
        assert!(check(&refined.truncated(refined.len()), analytical).is_err());
        let other = build(&case, 12).unwrap();
        assert!(check(&other.ritz(10).unwrap().0, analytical).is_err());
        let history = |b, i| ritz::reaction_history(b, DAMPING, loads, DURATION_S, 600, i).unwrap();
        let reference = history(&refined, analytical);
        for integration in [analytical, Integration::Newmark { substeps: 2 }] {
            let candidate = history(&basis, integration);
            let direct = ritz::compare(&candidate, &reference).unwrap();
            let guard = check(&refined, integration).unwrap();
            assert_eq!(
                serde_json::to_value(guard).unwrap(),
                serde_json::to_value(direct).unwrap()
            );
        }
    }

    #[test]
    fn ring_r07_is_flagged_before_any_complete_reference_is_built() {
        let case = ring_case(6);
        let model = build(&case, 24).unwrap();
        let loads = &case.loads.iter().find(|(id, _)| *id == "r07").unwrap().1;
        assert!(model.reaction_review_basis(1).is_err());
        let (probe, _) = model.reaction_review_basis(32).unwrap();
        for integration in [
            Integration::Analytical,
            Integration::Newmark { substeps: 8 },
        ] {
            let (_, review) = probe
                .review(DAMPING, loads, DURATION_S, 2400, integration)
                .unwrap();
            assert_eq!(review.refined_blocks, 40);
            let n7 = review.anchors.iter().find(|a| a.node_id == 7).unwrap();
            assert!(!n7.force.estimate);
            assert!(n7.force.forward && n7.force.nested && n7.force.review);
            assert_eq!(
                review.estimate.check,
                transient::LoadModeCheck::WithinThreshold
            );
            assert_eq!(review.check, transient::LoadModeCheck::Review);
            let f = &review
                .forward
                .anchors
                .iter()
                .find(|a| a.node_id == 7)
                .unwrap()
                .force_kn;
            assert!(f.percent > 3.8 && f.percent < 3.9 && !f.sensitive);
        }
    }

    #[test]
    fn review_matches_the_separate_detectors_including_newmark_step_doubling() {
        let case = loop_case(2);
        let model = build(&case, 12).unwrap();
        let loads = &case.loads[2].1;
        let (probe, _) = model.reaction_review_basis(8).unwrap();
        let basis = model.ritz(8).unwrap().0;
        let next = model.ritz(9).unwrap().0;
        let refined = model.ritz(10).unwrap().0;
        for integration in [
            Integration::Analytical,
            Integration::Newmark { substeps: 4 },
        ] {
            let (_, review) = probe
                .review(DAMPING, loads, DURATION_S, 600, integration)
                .unwrap();
            let substeps = match integration {
                Integration::Analytical => None,
                Integration::Newmark { substeps } => Some(substeps),
            };
            let old_guard =
                ritz::convergence_guard(&model, 8, DAMPING, loads, DURATION_S, 600, substeps)
                    .unwrap();
            let estimate =
                ritz::error_estimate(&basis, &next, DAMPING, loads, DURATION_S, 600, integration)
                    .unwrap();
            let forward = ritz::forward_comparison(
                &basis,
                &refined,
                DAMPING,
                loads,
                DURATION_S,
                600,
                integration,
            )
            .unwrap();
            assert_eq!(
                serde_json::to_value(review.old_guard).unwrap(),
                serde_json::to_value(old_guard).unwrap()
            );
            assert_eq!(
                serde_json::to_value(review.estimate).unwrap(),
                serde_json::to_value(estimate).unwrap()
            );
            assert_eq!(
                serde_json::to_value(review.forward).unwrap(),
                serde_json::to_value(forward).unwrap()
            );
        }
    }

    #[test]
    fn forward_flags_complement_the_previous_guards_and_do_not_depend_on_reference_values() {
        let mut records = Vec::new();
        for (estimate_flag, nested_flag, flag) in [
            (false, false, true),
            (false, true, false),
            (true, false, false),
            (true, true, true),
        ] {
            records.push(Record {
                node: records.len(),
                estimate_flag,
                nested_flag,
                forward: Some(Forward {
                    blocks: 10,
                    percent: if flag { 7. } else { 0. },
                    flag,
                }),
                true_flag: true,
                ..Default::default()
            });
        }
        let count = |records: &[Record], detector: &str| {
            score(records)
                .into_iter()
                .find(|s| s.detector == detector && s.level == "support" && s.subset == "all")
                .unwrap()
        };
        assert_eq!(count(&records, "either").caught, 3);
        assert_eq!(count(&records, "forward").caught, 3);
        assert_eq!(count(&records, "threeWay").caught, 4);
        for r in &mut records {
            r.true_flag = false;
        }
        assert_eq!(count(&records, "threeWay").false_alarms, 4);
        records[0].forward = None;
        assert!(!score(&records)
            .iter()
            .any(|s| s.detector == "threeWay" || s.detector.starts_with("forward")));
    }

    #[test]
    fn analytical_histories_ignore_newmark_step_warnings() {
        let run = diagnose("loop", 2, 12, 2400, &[8], 2).unwrap();
        let histories = &run.configs[0].histories;
        assert!(histories
            .iter()
            .any(|h| h.review.old_guard.coarse_time_step));
        for h in histories
            .iter()
            .filter(|h| h.integration == Integration::Analytical)
        {
            assert!(h.review.old_guard.time.is_none());
            assert!(!h.review.old_guard.coarse_time_step);
            assert_eq!(h.review.old_guard.check, h.review.old_guard.basis.check);
        }
        let analytical: Vec<_> = run
            .records
            .iter()
            .filter(|r| r.integration == "analytical")
            .collect();
        assert!(analytical.iter().any(|r| !r.nested_flag));
        assert!(analytical.iter().all(|r| r.composite_flag == r.nested_flag));
        assert!(run
            .records
            .iter()
            .any(|r| r.integration == "newmark/2" && !r.nested_flag && r.composite_flag));
    }

    #[test]
    fn residual_estimate_uses_the_next_block_and_flags_an_unresolved_burst() {
        let case = loop_case(2);
        let model = build(&case, 12).unwrap();
        let (basis, diag) = model.ritz(2).unwrap();
        let (next, _) = model.ritz(3).unwrap();
        // The cheap residual agrees with a direct static solve of K⁻¹ M ψ.
        assert!(diag.residual_cross_check < 1e-6, "{diag:?}");
        // Retained modes are nearly exact eigenpairs. The top Krylov coordinate is not.
        let rho = basis.pair_residuals().unwrap();
        assert!(rho[0] < 1e-6 && *rho.last().unwrap() > 1e-2, "{rho:?}");
        assert!(model.ritz(0).unwrap().0.pair_residuals().is_none());
        let loads = &case.loads[2].1; // burst at N8
        let run =
            |i| ritz::error_estimate(&basis, &next, DAMPING, loads, DURATION_S, 600, i).unwrap();
        let reference = ritz::reaction_history(
            &model.complete().unwrap().0,
            DAMPING,
            loads,
            DURATION_S,
            600,
            Integration::Analytical,
        )
        .unwrap();
        let candidate = ritz::reaction_history(
            &basis,
            DAMPING,
            loads,
            DURATION_S,
            600,
            Integration::Analytical,
        )
        .unwrap();
        let truth = ritz::compare(&candidate, &reference).unwrap();
        let estimate = run(Integration::Analytical);
        assert_eq!(truth.check, transient::LoadModeCheck::Review);
        assert_eq!(estimate.check, transient::LoadModeCheck::Review);
        // Every support the reference flags is flagged by the estimate.
        for (t, e) in truth.anchors.iter().zip(&estimate.anchors) {
            assert_eq!(t.node_id, e.node_id);
            assert!(
                !t.force_kn.sensitive || e.force_kn.flagged,
                "N{}",
                t.node_id
            );
            assert!(
                !t.moment_knm.sensitive || e.moment_knm.flagged,
                "N{}",
                t.node_id
            );
            assert_eq!(e.force_kn.time, 0.);
        }
        assert!(estimate.unresolved_hz.is_none());
        // Newmark adds a Richardson term and reports the unresolved coordinates.
        let stepped = run(Integration::Newmark { substeps: 2 });
        assert!(stepped.unresolved_hz.unwrap() > 0.);
        assert!(stepped.anchors.iter().any(|a| a.force_kn.time > 0.));
        // `next` must be the same model with exactly one more block.
        let (far, _) = model.ritz(4).unwrap();
        let wrong = ritz::error_estimate(
            &basis,
            &far,
            DAMPING,
            loads,
            DURATION_S,
            600,
            Integration::Analytical,
        );
        assert!(wrong.is_err());
        let other = build(&case, 12).unwrap().ritz(3).unwrap().0;
        assert!(ritz::error_estimate(
            &basis,
            &other,
            DAMPING,
            loads,
            DURATION_S,
            600,
            Integration::Analytical
        )
        .is_err());
        let (plain, _) = model.ritz(0).unwrap();
        let (one, _) = model.ritz(1).unwrap();
        let none = ritz::error_estimate(
            &plain,
            &one,
            DAMPING,
            loads,
            DURATION_S,
            600,
            Integration::Analytical,
        );
        assert!(none.is_err());
    }

    #[test]
    fn guards_reject_dependent_channels_and_flag_coarse_steps() {
        let mut case = loop_case(2);
        case.channels[2] = case.channels[0];
        let model = build(&case, 6).unwrap();
        let err = model.ritz(1).unwrap_err();
        assert!(err.contains("Dependent load directions"), "{err}");

        let case = header_case(2);
        let model = build(&case, 12).unwrap();
        let loads = &case.loads[3].1;
        let guard =
            ritz::convergence_guard(&model, 4, DAMPING, loads, DURATION_S, 400, Some(1)).unwrap();
        // The enrichment adds very stiff directions. One 3 ms substep cannot resolve them.
        assert!(guard.coarse_time_step);
        assert_eq!(guard.check, transient::LoadModeCheck::Review);
        assert!(ritz::convergence_guard(&model, 1, DAMPING, loads, DURATION_S, 400, None).is_err());
    }
}
