//! Entered axial stiffness of a gapped line stop (`stressData.lineStopStiffnessKnM`) against
//! bar theory. The reference uses only the inputs below and never reads the stiffness the
//! compiler derives. See docs/PRESSURE_STOP_VALIDATION.md.

use piping_ir::PipingNetwork;
use piping_stress::diagnostics::{audit_stress_result, PipingVerdict};
use piping_stress::pressure_cycle::review_pressure_cycle;
use piping_stress::rack_coupling::{review as review_rack, RackStudy};
use piping_stress::support_loads::support_load_sheet;
use piping_stress::{review_load_path, solve_stress, StressOptions, StressResult};
use serde_json::{json, Value};

const E: f64 = 200e9;
const NU: f64 = 0.3;
const ALPHA: f64 = 1.2e-5;
const OD: f64 = 0.1683;
const BORE: f64 = OD - 2.0 * 0.00711;
const INSTALL_C: f64 = 20.0;
const KN: f64 = 1e-6;
const M: f64 = 1e-11;

fn bore_area() -> f64 {
    std::f64::consts::PI * BORE * BORE / 4.0
}
fn metal_area() -> f64 {
    std::f64::consts::PI * OD * OD / 4.0 - bore_area()
}
/// Weight per metre of the water-filled pipe, kN/m.
fn weight() -> f64 {
    9.80665 * (7850.0 * metal_area() + 1000.0 * bore_area()) / 1e3
}
/// Axial stiffness of the run between anchor and stop, kN/m.
fn bar(length: f64) -> f64 {
    E * metal_area() / length / 1e3
}
/// The stiffness documented for a stop without an entered value, kN/m.
fn derived(distance: f64) -> f64 {
    let inertia = std::f64::consts::PI * (OD.powi(4) - BORE.powi(4)) / 64.0;
    1e4 * 3.0 * E * inertia / distance.powi(3) / 1e3
}

/// Stop force on the pipe (kN) and stop motion (m), positive along the run, for a stop of
/// stiffness `k`. `shortening` is the free movement of the stop from other axial loads.
fn reference(length: f64, gap: f64, k: f64, pressure: f64, temperature: f64, shortening: f64) -> (f64, f64) {
    let strain = (1.0 - 2.0 * NU) * pressure * bore_area() / (E * metal_area()) + ALPHA * (temperature - INSTALL_C);
    let free = strain * length - shortening;
    let excess = if free > gap { free - gap } else if free < -gap { free + gap } else { 0.0 };
    let force = -excess / (1.0 / bar(length) + 1.0 / k);
    (force, free + force / bar(length))
}

#[derive(Clone)]
struct Line {
    direction: [f64; 3],
    length: f64,
    gap: f64,
    rest_at: Option<f64>,
    stiffness: Option<f64>,
}

const X: [f64; 3] = [1.0, 0.0, 0.0];

fn line(rest_at: Option<f64>, stiffness: Option<f64>) -> Line {
    Line { direction: X, length: 10.0, gap: 4e-4, rest_at, stiffness }
}

/// Anchor, optional frictionless rest, line stop. Conditions are (id, Pa, °C).
fn network(l: &Line, conditions: &[(&str, f64, f64)]) -> PipingNetwork {
    let mut points = vec![(0.0, json!({"kind": "anchor"}))];
    points.extend(l.rest_at.map(|s| (s, json!({"kind": "rest", "friction": 0}))));
    points.push((l.length, json!({"kind": "lineStop", "clearance_m": l.gap, "friction": 0})));
    let nodes: Vec<Value> = points
        .iter()
        .enumerate()
        .map(|(i, (s, support))| json!({
            "id": i + 1, "position": l.direction.map(|c| c * s), "support": support,
            "hydraulic": {"kind": "junction", "demand_m3_s": 0},
        }))
        .collect();
    let edges: Vec<Value> = (1..points.len())
        .map(|i| json!({
            "id": i, "from": i, "to": i + 1, "material": "steel",
            "kind": {"kind": "pipe", "dn": 150, "schedule": "40", "roughness_m": 4.5e-5, "minor_loss_k": 0,
                "bend_radius_m": null, "insulation_thickness_m": 0, "insulation_density_kg_m3": 0},
        }))
        .collect();
    let mut stress_data = json!({"cases": {}});
    if let Some(k) = l.stiffness {
        stress_data["lineStopStiffnessKnM"] = json!({points.len().to_string(): k});
    }
    serde_json::from_value(json!({
        "version": 1, "name": "Line stop", "installTemperatureC": INSTALL_C,
        "fluid": {"name": "Water", "densityKgM3": 1000, "dynamicViscosityPaS": 0.001, "vaporPressurePa": 0},
        "materials": {"steel": {"name": "Steel", "grade": "custom", "eAmbientMpa": E / 1e6, "nu": NU,
            "densityKgM3": 7850, "alphaPerC": ALPHA, "scMpa": 138, "shMpa": 138, "syMpa": 241}},
        "conditions": conditions.iter().map(|(id, p, t)| json!({
            "id": id, "name": id, "pressurePa": p, "temperatureC": t, "cycles": 1000})).collect::<Vec<_>>(),
        "nodes": nodes, "edges": edges, "obstacles": [], "stressData": stress_data,
    }))
    .unwrap()
}

fn options() -> StressOptions {
    StressOptions { enable_bourdon: true, ..Default::default() }
}

fn solve(net: &PipingNetwork) -> StressResult {
    let result = solve_stress(net, &options()).unwrap();
    assert!(result.converged, "{:?}", result.warnings);
    result
}

/// Operating force on the pipe and motion of the last node (the stop).
fn stop(net: &PipingNetwork, r: &StressResult) -> ([f64; 3], [f64; 3]) {
    let id = net.nodes.last().unwrap().id;
    (
        r.reactions.iter().find(|r| r.node_id == id).unwrap().ope_force_kn,
        r.displacements.iter().find(|d| d.node_id == id).unwrap().ope.translation_m,
    )
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

#[track_caller]
fn near(actual: f64, expected: f64, tolerance: f64) {
    assert!((actual - expected).abs() <= tolerance, "{actual}, expected {expected}");
}

const COOL: (&str, f64, f64) = ("COOL", 1e6, 12.0);
const HOT: (&str, f64, f64) = ("HOT", 8e6, 30.0);

#[test]
fn both_faces_follow_the_bar_reference_with_or_without_an_extra_rest() {
    for direction in [X, [-1.0, 0.0, 0.0], [0.6, 0.8, 0.0]] {
        for k in [500.0, 5e4, 2e6] {
            for (id, pressure, temperature) in [COOL, HOT] {
                let (force, motion) = reference(10.0, 4e-4, k, pressure, temperature, 0.0);
                // COOL loads the near face and HOT the far one.
                assert_eq!(force > 0.0, id == "COOL");
                for rest_at in [None, Some(5.0), Some(9.0)] {
                    let net = network(&Line { direction, ..line(rest_at, Some(k)) }, &[(id, pressure, temperature)]);
                    let (f, u) = stop(&net, &solve(&net));
                    near(dot(f, direction), force, KN);
                    near(dot(u, direction), motion, M);
                }
            }
        }
    }
}

#[test]
fn a_riser_stop_carries_weight_and_expansion_through_the_entered_stiffness() {
    let (length, gap, k) = (6.0, 1e-4, 3e4);
    let up = [0.0, 0.0, 1.0];
    // The hanging weight shortens the free pipe by w·L²/(2EA).
    let shortening = weight() * length / 2.0 / bar(length);
    for (id, pressure, temperature) in [COOL, HOT] {
        let net = network(
            &Line { direction: up, length, gap, rest_at: None, stiffness: Some(k) },
            &[(id, pressure, temperature)],
        );
        let (f, u) = stop(&net, &solve(&net));
        let (force, motion) = reference(length, gap, k, pressure, temperature, shortening);
        assert!(force != 0.0);
        near(f[2], force, KN);
        near(u[2], motion, M);
    }
}

#[test]
fn the_vertical_bearing_and_the_default_stop_keep_the_derived_stiffness() {
    for (rest_at, distance) in [(None, 10.0), (Some(9.0), 1.0)] {
        let default_net = network(&line(rest_at, None), &[COOL]);
        let default = solve(&default_net);
        // Without an entry the axial force still depends on the nearest support.
        let (f, u) = stop(&default_net, &default);
        near(f[0], reference(10.0, 4e-4, derived(distance), COOL.1, COOL.2, 0.0).0, KN);

        let net = network(&line(rest_at, Some(500.0)), &[COOL]);
        let entered = solve(&net);
        let (g, v) = stop(&net, &entered);
        near(g[2], f[2], 1e-9);
        near(v[2], u[2], 1e-13);
        if rest_at.is_none() {
            // Propped cantilever on the derived spring, not on 500 kN/m.
            near(g[2], weight() * 10.0 * 3.0 / 8.0 / (1.0 + 1e-4), KN);
        }
    }
}

#[test]
fn an_empty_map_is_the_omitted_field() {
    let net = network(&line(Some(9.0), None), &[COOL, HOT]);
    let mut value = serde_json::to_value(&net).unwrap();
    assert!(value.get("stressData").and_then(|d| d.get("lineStopStiffnessKnM")).is_none());
    value["stressData"] = json!({"lineStopStiffnessKnM": {}});
    let empty: PipingNetwork = serde_json::from_value(value).unwrap();
    assert_eq!(empty, net);
    // An entry survives save and reload under its public name.
    let entered = network(&line(None, Some(5e4)), &[COOL]);
    let saved = serde_json::to_value(&entered).unwrap();
    assert_eq!(saved["stressData"]["lineStopStiffnessKnM"], json!({"2": 5e4}));
    assert_eq!(serde_json::from_value::<PipingNetwork>(saved).unwrap(), entered);
}

#[test]
fn a_loaded_stop_is_held_for_review_and_names_its_stiffness_source() {
    let codes = |r: &StressResult| -> Vec<String> {
        r.solver_diagnostics.iter().filter(|d| d.code.starts_with("LineStop")).map(|d| d.code.clone()).collect()
    };
    for (stiffness, code) in [(None, "LineStopStiffness"), (Some(5e4), "LineStopStiffnessInput")] {
        let net = network(&line(None, stiffness), &[COOL]);
        let result = solve(&net);
        assert_eq!(codes(&result), [code]);
        let d = result.solver_diagnostics.iter().find(|d| d.code == code).unwrap();
        assert!(d.needs_review() && d.cases.contains(&"COOL OPE".to_string()), "{d:?}");
        let audit = audit_stress_result(&net, &result, &options());
        assert!(!audit.signable && audit.verdict == PipingVerdict::Incomplete, "{audit:?}");
        let entered = |w: &String| w.contains("entered stiffness 50000 kN/m") && w.contains("not verified");
        assert_eq!(d.message.contains("entered stiffness 50000 kN/m"), stiffness.is_some());
        assert_eq!(result.warnings.iter().any(entered), stiffness.is_some());

        let sheet = support_load_sheet(&net, &net.conditions[0], &options(), &Default::default()).unwrap();
        let row = sheet.supports.iter().find(|s| s.node_id == 2).unwrap();
        assert_eq!(row.line_stop_stiffness_kn_m, stiffness);
        assert!(sheet.warnings.iter().any(|w| w.contains("axial line-stop load")));
        assert_eq!(sheet.warnings.iter().any(entered), stiffness.is_some());
    }
    // An open stop raises no load diagnostic, but its entry is still reported.
    let net = network(&line(None, Some(5e4)), &[("LOW", 1e6, INSTALL_C)]);
    let result = solve(&net);
    assert_eq!(codes(&result), [""; 0]);
    assert!(result.warnings.iter().any(|w| w.contains("entered stiffness 50000 kN/m")));
}

#[test]
fn contact_histories_use_the_entered_stiffness() {
    let k = 5e4;
    let net = network(&line(Some(9.0), Some(k)), &[("LOW", 1e6, 30.0), ("HIGH", 8e6, 30.0)]);
    let cycle = review_pressure_cycle(&net, "LOW", "HIGH", 2, 1).unwrap();
    for step in &cycle.steps {
        let force = reference(10.0, 4e-4, k, step.pressure_pa, 30.0, 0.0).0;
        let far = step.contacts.iter().find(|c| c.normal[0] == -1.0).unwrap();
        near(far.normal_kn, -force, KN);
    }
    assert!(cycle.warnings.iter().any(|w| w.contains("entered stiffness 50000 kN/m")));
    let path = review_load_path(&network(&line(None, Some(k)), &[COOL]), "COOL", 2, 1).unwrap();
    assert!(path.warnings.iter().any(|w| w.contains("entered stiffness 50000 kN/m")));
}

#[test]
fn invalid_or_misplaced_entries_are_rejected() {
    let base = network(&line(Some(9.0), None), &[COOL]);
    for (node, k, expected) in [
        (99, 5e4, "unknown node N99"),
        (1, 5e4, "N1: the node is not a line stop"),
        (2, 5e4, "N2: the node is not a line stop"),
        (3, 0.0, "N3: 0 kN/m must be finite"),
        (3, -5.0, "N3: -5 kN/m must be finite"),
        (3, f64::NAN, "N3: NaN kN/m must be finite"),
        (3, f64::INFINITY, "N3: inf kN/m must be finite"),
    ] {
        let mut net = base.clone();
        net.stress_data.line_stop_stiffness_kn_m.insert(node, k);
        let error = solve_stress(&net, &options()).unwrap_err();
        assert!(error.contains("lineStopStiffnessKnM") && error.contains(expected), "{error}");
    }
    for bad in [json!({"3": null}), json!({"3": "50000"}), json!({"stop": 5e4}), json!([5e4])] {
        let mut value = serde_json::to_value(&base).unwrap();
        value["stressData"] = json!({"lineStopStiffnessKnM": bad});
        assert!(serde_json::from_value::<PipingNetwork>(value).is_err(), "{bad}");
    }
}

#[test]
fn extreme_entries_match_the_reference_or_are_not_accepted() {
    for k in [1e-6, 1.0, 1e8, 1e12] {
        let net = network(&line(Some(9.0), Some(k)), &[COOL]);
        let force = reference(10.0, 4e-4, k, COOL.1, COOL.2, 0.0).0;
        near(stop(&net, &solve(&net)).0[0], force, KN);
    }
    // Finite, but far past what double precision can solve.
    let net = network(&line(Some(9.0), Some(1e300)), &[COOL]);
    assert!(solve_stress(&net, &options()).map_or(true, |r| !r.converged && !r.passed));
}

#[test]
fn analyses_that_cannot_apply_the_entry_refuse_the_model() {
    use piping_stress::{dynamics, hanger_design, influence, occasional};
    let net = network(&line(Some(9.0), Some(5e4)), &[COOL]);
    let (cond, opts) = (&net.conditions[0], options());
    let linear = StressOptions { use_nonlinear_contact: false, ..options() };
    let push = occasional::OccasionalLoadCase::seismic("E", [0.1, 0.0, 0.0]);
    let rack: Value = serde_json::from_str(include_str!("../../../docs/examples/rack-coupling.json")).unwrap();
    let study: RackStudy = serde_json::from_value(rack["study"].clone()).unwrap();
    for (name, error) in [
        ("linear stress", solve_stress(&net, &linear).err()),
        ("occasional", occasional::solve_occasional(&net, cond, &push, &opts).err()),
        ("hydrotest", occasional::solve_hydrotest(&net, 1e7, &opts).err()),
        ("modal", dynamics::solve_modal_piping(&net, &Default::default()).err()),
        ("hangers", hanger_design::design_spring_hangers(&net, &[2], &opts, 0.25).err()),
        ("influence", influence::sustained_influence(&net, cond, &opts, &[3]).err().map(|e| e.to_string())),
        ("rack", review_rack(&net, "COOL", &study).err()),
    ] {
        let error = error.unwrap_or_else(|| panic!("{name} ignored the entry"));
        assert!(error.contains("cannot apply the entered line-stop stiffness") && error.contains("N3"), "{name}: {error}");
    }
}

#[test]
fn axial_guide_faces_block_signoff_like_the_equivalent_standalone_stop() {
    for rest in [None, Some(9.0)] {
        let mut net = network(&line(rest, None), &[COOL]);
        let expected = stop(&net, &solve(&net)).0[0];
        let node = net.nodes.last_mut().unwrap();
        node.support = piping_ir::SupportKind::Guide { clearance_m: 0.0, friction: 0.0 };
        net.stress_data.guide_stops.insert(node.id, 4e-4);
        let result = solve(&net);
        near(stop(&net, &result).0[0], expected, KN);
        assert!(expected > 16.0);
        let audit = audit_stress_result(&net, &result, &options());
        assert!(!audit.signable && audit.verdict == PipingVerdict::Incomplete);
        let sheet = support_load_sheet(&net, &net.conditions[0], &options(), &Default::default()).unwrap();
        assert!(sheet.warnings.iter().any(|w| w.contains("axial line-stop load") && w.contains("COOL OPE")));
        net.stress_data.guide_stops.clear();
        assert!(!solve(&net).solver_diagnostics.iter().any(|d| d.code == "LineStopStiffness"));
    }
}

#[test]
fn a_one_way_bearing_is_reviewed_only_if_loaded_along_a_pipe() {
    let mut net = network(&line(None, None), &[COOL]);
    net.nodes[1].support = piping_ir::SupportKind::Flexible {
        k_trans_kn_m: [0.0; 3], k_rot_knm_rad: [0.0; 3],
    };
    // With pressure, SUS seats the opposite face to cold OPE. Set pressure
    // to zero for the open-face control so both cases leave it unloaded.
    for (dofs, pressure, review) in [
        ([1, 0, 0], COOL.1, true),
        ([-1, 0, 0], COOL.1, true),
        ([-1, 0, 0], 0., false),
        ([0, 0, 1], COOL.1, false),
    ] {
        net.conditions[0].pressure_pa = pressure;
        net.stress_data.one_way_dofs.insert(2, dofs);
        let result = solve(&net);
        assert_eq!(result.solver_diagnostics.iter().any(|d| d.message.contains("one-way restraint load")), review);
        if review {
            assert!(!audit_stress_result(&net, &result, &options()).signable);
        }
    }
}

#[test]
fn a_riser_loaded_only_by_test_water_warns_for_dt() {
    for stiffness in [None, Some(50000.0)] {
        let mut net = network(
            &Line { direction: [0., 0., 1.], length: 30., gap: 0.00023, rest_at: None, stiffness },
            &[("GAS", 0., INSTALL_C)],
        );
        net.fluid.density_kg_m3 = 1.0;
        let sheet = support_load_sheet(&net, &net.conditions[0], &options(), &Default::default()).unwrap();
        let row = sheet.supports.iter().find(|s| s.node_id == 2).unwrap();
        let fz = |id| row.loads[sheet.cases.iter().position(|c| c.id == id).unwrap()][2];
        near(fz("SUS"), 0.0, KN);
        near(fz("OPE"), 0.0, KN);
        assert!(fz("Dt").abs() > 0.3);
        let warnings: Vec<_> = sheet.warnings.iter().filter(|s| s.contains("axial line-stop load")).collect();
        assert_eq!(warnings.len(), 1, "{warnings:?}");
        assert!(warnings[0].contains("GAS Dt"));
    }
}

#[test]
fn pressure_history_reports_loaded_automatic_faces_once() {
    let mut net = network(&line(None, None), &[("LOW", 1e6, 20.), ("HIGH", 12e6, 20.)]);
    for guide in [false, true] {
        if guide {
            net.nodes[1].support = piping_ir::SupportKind::Guide { clearance_m: 0., friction: 0. };
            net.stress_data.guide_stops.insert(2, 4e-4);
        }
        let cycle = review_pressure_cycle(&net, "LOW", "HIGH", 4, 2).unwrap();
        assert_eq!(cycle.warnings.iter().filter(|w| w.contains("N2 carries axial line-stop load")).count(), 1);
    }
}
