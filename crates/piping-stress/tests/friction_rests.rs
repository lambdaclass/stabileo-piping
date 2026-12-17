//! Coulomb friction on a straight heated line, against its exact solution.
//!
//! A line along X, free to grow from x = 0, rests on `n` friction supports. A rest that slides
//! pushes back with μN, so the compression in the pipe steps up by μN at each rest counted from
//! a free end. Where that sum would exceed the fully restrained force EA·α·ΔT the pipe no longer
//! moves: the next rest sticks and carries only what is left (the "virtual anchor" of long
//! lines, Peng & Peng, Pipe Stress Engineering, ch. 10). Displacements follow from
//! du/dx = α·ΔT − F/(EA). The normal loads N are those of a continuous beam on rigid supports
//! under its weight, from Clapeyron's three-moment equation.

use piping_ir::{
    lookup_pipe, EdgeKind, Fluid, HydraulicNodeKind, MaterialGrade, MaterialSpec, OperatingCondition, PipingEdge,
    PipingNetwork, PipingNode, SupportKind,
};
use piping_stress::{solve_stress, StressOptions, StressResult};

const SPAN: f64 = 5.0;
const MU: f64 = 0.3;
const E_MPA: f64 = 200_000.0;
const ALPHA: f64 = 1.2e-5;
const T_INSTALL: f64 = 21.0;

/// `supports[i]` is the support at x = i·SPAN.
fn line(supports: &[SupportKind], rise_c: f64) -> PipingNetwork {
    let last = supports.len();
    PipingNetwork {
        version: 1,
        name: "friction".into(),
        install_temperature_c: T_INSTALL,
        fluid: Fluid::water_20c(),
        materials: [(
            "steel".to_string(),
            MaterialSpec {
                grade: MaterialGrade::Custom,
                e_ambient_mpa: E_MPA,
                alpha_per_c: ALPHA,
                ..MaterialSpec::a106_gr_b()
            },
        )]
        .into(),
        conditions: vec![OperatingCondition {
            id: "HOT".into(),
            name: "Hot".into(),
            temperature_c: T_INSTALL + rise_c,
            pressure_pa: 0.0,
            cycles: 7000,
        }],
        nodes: supports
            .iter()
            .enumerate()
            .map(|(i, support)| PipingNode {
                id: i + 1,
                name: None,
                position: [SPAN * i as f64, 0.0, 0.0],
                hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                support: support.clone(),
                imposed_displacement_m: None,
                external_load_kn: None,
            })
            .collect(),
        edges: (1..last)
            .map(|id| PipingEdge {
                hydraulic_data: Default::default(),
                id,
                name: None,
                from: id,
                to: id + 1,
                material: "steel".into(),
                kind: EdgeKind::Pipe {
                    dn: 150,
                    schedule: "40".into(),
                    roughness_m: 4.5e-5,
                    minor_loss_k: 0.0,
                    bend_radius_m: None,
                    insulation_thickness_m: 0.0,
                    insulation_density_kg_m3: 0.0,
                },
            })
            .collect(),
        stress_data: Default::default(),
        obstacles: vec![],
    }
}

/// EA in kN and the weight per metre in kN/m.
fn section() -> (f64, f64) {
    let d = lookup_pipe(150, "40").unwrap();
    let weight = (7850.0 * d.area_metal_m2 + 998.2 * d.area_bore_m2) * 9.80665 / 1000.0;
    (E_MPA * 1000.0 * d.area_metal_m2, weight)
}

/// Support loads (kN) of `spans` equal spans under `w` kN/m, the first end fixed and the last
/// one free to rotate: M(i−1) + 4·M(i) + M(i+1) = −w·L²/2 at the inner supports, 2·M(0) + M(1) =
/// −w·L²/4 at the fixed end and M = 0 at the last.
fn support_loads(spans: usize, w: f64) -> Vec<f64> {
    let wl2 = w * SPAN * SPAN;
    // Forward elimination and back substitution of the tridiagonal system.
    let (mut c, mut d) = (vec![0.5], vec![-wl2 / 8.0]);
    for i in 1..spans {
        let pivot = 4.0 - c[i - 1];
        c.push(1.0 / pivot);
        d.push((-wl2 / 2.0 - d[i - 1]) / pivot);
    }
    let mut m = vec![0.0; spans + 1];
    for i in (0..spans).rev() {
        m[i] = d[i] - c[i] * m[i + 1];
    }
    let mut loads = vec![0.0; spans + 1];
    for i in 0..spans {
        let shear = (m[i + 1] - m[i]) / SPAN;
        loads[i] += w * SPAN / 2.0 + shear;
        loads[i + 1] += w * SPAN / 2.0 - shear;
    }
    loads
}

/// Operating force of the support at node `id`, kN.
fn reaction(res: &StressResult, id: usize) -> [f64; 3] {
    res.reactions.iter().find(|r| r.node_id == id).expect("support").ope_force_kn
}

fn dx_mm(res: &StressResult, id: usize) -> f64 {
    res.displacements.iter().find(|d| d.node_id == id).unwrap().ope.translation_m[0] * 1e3
}

fn check(quantity: &str, reference: f64, computed: f64, tol: piping_vv::Tol) {
    let pass = tol.accepts(reference, computed);
    println!("{quantity}: exact {reference:.6}, engine {computed:.6}");
    piping_vv::record(env!("CARGO_CRATE_NAME"), quantity, reference, computed, tol, pass);
    assert!(pass, "{quantity}: exact {reference}, engine {computed}");
}

fn solve(net: &PipingNetwork) -> StressResult {
    let res = solve_stress(net, &StressOptions::default()).expect("solves");
    assert!(res.converged, "{:?}", res.warnings);
    res
}

/// Anchored at x = 0 and hot enough for every rest to slide: the anchor takes μ times the weight
/// on the rests.
#[test]
fn every_rest_slides_away_from_the_anchor() {
    let (ea, weight) = section();
    let mut supports = vec![SupportKind::Rest { friction: MU }; 9];
    supports[0] = SupportKind::Anchor;
    let rise = 120.0;
    let res = solve(&line(&supports, rise));
    let normal = support_loads(8, weight);
    for id in 1..=9 {
        check(&format!("weight on node {id} [kN]"), normal[id - 1], reaction(&res, id)[2], piping_vv::Tol::Rel(0.001));
    }

    let friction = |id: usize| MU * normal[id - 1];
    for id in 2..=9 {
        check(
            &format!("friction at node {id}, all sliding [kN]"),
            -friction(id),
            reaction(&res, id)[0],
            piping_vv::Tol::Rel(0.001),
        );
    }
    check("anchor Fx, all sliding [kN]", (2..=9).map(friction).sum(), reaction(&res, 1)[0], piping_vv::Tol::Rel(0.001));
    let mut dx = 0.0;
    for id in 2..=9 {
        let compression: f64 = (id..=9).map(friction).sum();
        dx += (ALPHA * rise - compression / ea) * SPAN * 1e3;
        check(&format!("dx at node {id}, all sliding [mm]"), dx, dx_mm(&res, id), piping_vv::Tol::Rel(0.001));
    }
}

/// Free at both ends with a small temperature rise: the ends slide and the middle is locked at
/// the fully restrained force. A rest that sticks is a stiff spring in the engine, not a rigid
/// point, so the rests next to the sliding zone share what is left of that force: their sum is
/// compared, and that the pipe moves only a few micrometres there.
#[test]
fn the_middle_of_a_long_line_locks() {
    let (ea, weight) = section();
    let n = 31;
    let middle = n / 2 + 1;
    let mut supports = vec![SupportKind::Rest { friction: MU }; n];
    // The middle holds the line sideways; by symmetry it takes no axial force.
    supports[middle - 1] = SupportKind::Anchor;
    let rise = 0.5;
    let res = solve(&line(&supports, rise));
    // Each half hangs from the anchor in the middle.
    let mut normal = support_loads(middle - 1, weight);
    normal.reverse();

    let locked = ea * ALPHA * rise;
    let mut left = locked;
    let mut id = 1;
    while MU * normal[id - 1] < left {
        check(
            &format!("friction at sliding node {id}, long line [kN]"),
            MU * normal[id - 1],
            reaction(&res, id)[0],
            piping_vv::Tol::Rel(0.001),
        );
        left -= MU * normal[id - 1];
        id += 1;
    }
    assert_eq!(id, 7, "six rests slide at each end");
    let stuck: f64 = (id..middle).map(|i| reaction(&res, i)[0]).sum();
    check("force on the stuck rests, long line [kN]", left, stuck, piping_vv::Tol::Rel(0.01));
    for i in id..middle {
        assert!(reaction(&res, i)[0].abs() <= MU * normal[i - 1] && dx_mm(&res, i).abs() < 5e-3, "node {i}");
    }
}
/// Cantilever under weight with one unilateral prop. Three independent OPE states
/// exercise axial pressure strain, friction below and at its limit, and lift-off.
/// The closed form uses the documented contact springs, not a rigid prop.
#[test]
fn pressure_contact_reference() {
    let (ea, w) = section();
    let pipe = lookup_pipe(150, "40").unwrap();
    let ka = ea / SPAN;
    let kb = 3. * E_MPA * 1000. * pipe.moment_of_inertia_m4 / SPAN.powi(3);
    let kn = 10_000. * kb;
    let kt = MU * kn;
    // The tip displacement wL^4/(8EI) is equivalent to a tip load 3wL/8.
    let seat = 3. * w * SPAN / 8.;
    let mut net = line(&[SupportKind::Anchor, SupportKind::Rest { friction: MU }], 0.);
    let condition = |id: &str, pressure_pa| OperatingCondition {
        id: id.into(),
        name: id.into(),
        temperature_c: T_INSTALL,
        pressure_pa,
        cycles: 7000,
    };
    net.conditions = vec![
        condition("LOW", 10_000.),
        condition("HIGH", 1_000_000.),
        condition("LIFT", 1_000_000.),
    ];
    net.stress_data
        .cases
        .entry("LIFT".into())
        .or_default()
        .loads
        .insert(2, [0., 0., 2. * seat, 0., 0., 0.]);

    for enable_bourdon in [false, true] {
        for _ in 0..2 {
            net.conditions.reverse();
            let opts = StressOptions {
                enable_bourdon,
                ..Default::default()
            };
            let result = solve_stress(&net, &opts).unwrap();
            assert!(result.converged && !result.passed && !result.ranges_verified());
            assert_eq!(result.condition_ranges.len(), 3);
            for pair in &result.condition_ranges {
                // At fixed contact the sustained and operating loads are identical.
                // With lift-off the held SUS is a free cantilever. Only the upward
                // tip force remains in the difference, giving M = 2·seat·L.
                let lifts = pair.from_condition == "LIFT" || pair.to_condition == "LIFT";
                let expected = if lifts {
                    2. * seat * SPAN / pipe.section_modulus_m3 / 1000.
                } else {
                    0.
                };
                let actual = pair.edges[0].se_mpa;
                assert!(
                    (actual - expected).abs() < 1e-7,
                    "{} to {}: {actual} vs {expected} MPa",
                    pair.from_condition,
                    pair.to_condition
                );
                let changes_pressure = pair.from_condition == "LOW" || pair.to_condition == "LOW";
                assert_eq!(pair.verified, !changes_pressure);
            }
            for c in &net.conditions {
                let lifted = c.id == "LIFT";
                let applied = if lifted { 2. * seat } else { 0. };
                let z = (applied - seat) / (kb + if lifted { 0. } else { kn });
                let normal = (-kn * z).max(0.);
                // Restrained closed-end force (1 - 2ν) p A_bore, ν = 0.3.
                let pressure = if enable_bourdon {
                    0.4 * c.pressure_pa * pipe.area_bore_m2 / 1000.
                } else {
                    0.
                };
                let trial = pressure * kt / (ka + kt);
                let friction = trial.min(MU * normal);
                let x = (pressure - friction) / ka;
                if enable_bourdon && !lifted {
                    assert_eq!(trial > MU * normal, c.id == "HIGH");
                }
                let rx = &result
                    .condition_reactions
                    .iter()
                    .find(|r| r.condition_id == c.id)
                    .unwrap()
                    .reactions;
                let rest = rx.iter().find(|r| r.node_id == 2).unwrap();
                // The installed SUS has the prop seated even when OPE lifts it.
                let seated_normal = seat * kn / (kn + kb);
                let sustained = trial.min(MU * seated_normal);
                let held = rest.sus_held_force_kn.unwrap_or(rest.sus_force_kn);
                let force = |node| rx.iter().find(|r| r.node_id == node).unwrap().ope_force_kn;
                let tip = result
                    .condition_displacements
                    .iter()
                    .find(|r| r.condition_id == c.id)
                    .unwrap()
                    .displacements
                    .iter()
                    .find(|d| d.node_id == 2)
                    .unwrap()
                    .ope
                    .translation_m;
                for (label, expected, actual) in [
                    ("installed SUS Fx (kN)", -sustained, rest.sus_force_kn[0]),
                    ("installed SUS Fz (kN)", seated_normal, rest.sus_force_kn[2]),
                    ("held SUS Fx (kN)", -friction, held[0]),
                    ("held SUS Fz (kN)", normal, held[2]),
                    ("support Fz (kN)", normal, force(2)[2]),
                    ("support Fx (kN)", -friction, force(2)[0]),
                    ("anchor Fx (kN)", friction, force(1)[0]),
                    ("anchor Fz (kN)", w * SPAN - applied - normal, force(1)[2]),
                    ("tip X (mm)", x * 1000., tip[0] * 1000.),
                    ("tip Z (mm)", z * 1000., tip[2] * 1000.),
                ] {
                    assert!(
                        (expected - actual).abs() < 1e-7,
                        "{} {enable_bourdon} {label}: {expected} vs {actual}",
                        c.id
                    );
                }
            }
        }
    }
}

/// A stuck starting state cycles for this sustained load, even in 16 increments.
/// Check the sliding solution at the requested friction, including equilibrium.
#[test]
fn three_bearings_slide_under_transverse_sustained_loads() {
    let mut net = line(&[
        SupportKind::Anchor,
        SupportKind::Rest { friction: 0.3 },
        SupportKind::Rest { friction: 0.3 },
        SupportKind::Rest { friction: 0.1 },
    ], 129.);
    net.nodes[3].position[0] = 13.;
    net.conditions[0].pressure_pa = 10_000.;
    for (node, (x, y)) in net.nodes[1..].iter_mut().zip([(-0.5, -1.), (2., 0.), (-2., 2.)]) {
        node.external_load_kn = Some([x, y, 0., 0., 0., 0.]);
    }
    let opts = StressOptions { enable_bourdon: true, ..Default::default() };
    let r = solve_stress(&net, &opts).unwrap();
    assert!(r.converged, "{:?}", r.warnings);
    let force = |id| r.reactions.iter().find(|a| a.node_id == id).unwrap().sus_force_kn;
    let [mut sum_x, mut sum_y, _] = force(1);
    for (id, mu, expected_y) in [(2, 0.3, -0.708), (3, 0.3, -0.616), (4, 0.1, -0.043)] {
        let [x, y, z] = force(id);
        assert!(z > 0. && (x.hypot(y) - mu * z).abs() < 1e-6);
        assert!((y - expected_y).abs() < 0.001);
        sum_x += x;
        sum_y += y;
    }
    assert!((sum_x - 0.5).abs() < 1e-7 && (sum_y + 1.).abs() < 1e-7);
    assert!(r.certificate.max_ratio_upper_bound.is_none());
}

#[test]
fn held_tension_certifies_only_the_prescribed_model_and_warns_with_or_without_friction() {
    for friction in [0., 0.3] {
        let mut net = line(&[SupportKind::Anchor, SupportKind::Rest { friction }], 0.);
        net.conditions[0].pressure_pa = 1e6;
        net.nodes[1].external_load_kn = Some([2., 1.5, 2., 0., 0., 0.]);
        net.stress_data.cases.entry("HOT".into()).or_default().loads.insert(2, [0., 0., -5., 0., 0., 0.]);
        let opts = StressOptions { enable_bourdon: true, ..Default::default() };
        let result = solve_stress(&net, &opts).unwrap();
        let tip = result.reactions.iter().find(|r| r.node_id == 2).unwrap();
        let [x, y, z] = tip.sus_held_force_kn.unwrap();
        assert!(result.converged && z < -1. && x.hypot(y) < 1e-8);
        assert!(result.warnings.iter().any(|w| w.contains("held closed")));
        assert!(result.certificate.linear_certified, "{:?}", result.certificate);
    }
}

/// The last bearing seats under an operating-only force. In sustained
/// service the drop leg lifts off, so changing its friction cannot affect
/// the installed solution. A failed iterate used to conceal this lift-off.
#[test]
fn free_sustained_solve_retains_lift_off_after_friction_restart() {
    let mut net = line(&[
        SupportKind::Anchor,
        SupportKind::Rest { friction: 0.1 },
        SupportKind::Free,
        SupportKind::Rest { friction: 0.6 },
    ], 0.);
    net.nodes[1].position[0] = 5.8756636411842855;
    net.nodes[2].position[0] = 8.798246911589596;
    net.nodes[3].position = [8.798246911589596, 0., -5.413155691495777];
    net.conditions[0].pressure_pa = 1e6;
    net.nodes[3].external_load_kn = Some([2.5296371215182303, 0.43710218289926717, 0.3816129706955391, 0., 0., 0.]);
    net.stress_data.cases.entry("HOT".into()).or_default().loads.insert(
        4, [-2.4502510337628096, -1.1230039887091905, -2.4882925134524747, 0., 0., 0.],
    );
    let opts = StressOptions { enable_bourdon: true, ..Default::default() };
    let result = solve_stress(&net, &opts).unwrap();
    assert!(result.converged, "{:?}", result.warnings);
    let tip = result.reactions.iter().find(|r| r.node_id == 4).unwrap();
    assert!(tip.ope_force_kn[2] > 0. && tip.sus_held_force_kn.unwrap()[2] < -3.);
    assert!(tip.sus_force_kn.iter().all(|f| f.abs() < 1e-7));
    let anchor = result.reactions.iter().find(|r| r.node_id == 1).unwrap();
    assert!((anchor.sus_force_kn[2] - 3.111).abs() < 0.001);
    assert!((result.edges[0].sl_mpa - 49.93).abs() < 0.01);
    assert_eq!(result.edges[0].se_support_state, Some(piping_stress::SustainedSupportState::Installed));
    // Removing friction at N4 is equivalent only in the lifted state.
    // N4 carries load in OPE, so changing mu there also changes the range.
    assert!((result.edges[0].se_mpa - 51.614).abs() < 0.001);
    net.nodes[3].support = SupportKind::Rest { friction: 0. };
    let smooth = solve_stress(&net, &opts).unwrap();
    assert!((smooth.edges[0].sl_mpa - result.edges[0].sl_mpa).abs() < 1e-6);
    assert!((smooth.edges[0].se_mpa - 69.365).abs() < 0.001);

    net.stress_data.cases.clear();
    for friction in [0.6, 0.] {
        net.nodes[3].support = SupportKind::Rest { friction };
        let free = solve_stress(&net, &opts).unwrap();
        assert!(free.converged, "{:?}", free.warnings);
        for r in &result.reactions {
            let other = free.reactions.iter().find(|a| a.node_id == r.node_id).unwrap();
            for (a, b) in r.sus_force_kn.iter().zip(other.ope_force_kn) {
                assert!((a - b).abs() < 1e-6);
            }
        }
    }
}

/// Heating and cooling over two loaded rests, twice. The smallest temperature increment
/// moves both rests through the entire stick band, including on reversal. Integrating the
/// two axial forces gives the tip travel and the offset left after cooling. Use the same
/// 0.1% tolerance as the monotone reference for the finite normal penalty.
#[test]
fn two_rests_reverse_and_leave_a_residual_after_cooling() {
    let rise = 60.;
    let rest = SupportKind::Rest { friction: MU };
    let net = line(&[SupportKind::Anchor, rest.clone(), rest], rise);
    let (ea, weight) = section();
    let normal = support_loads(2, weight);
    let drag = MU * SPAN * (normal[1] + 2. * normal[2]) / ea;
    let growth = 2. * SPAN * ALPHA * rise;
    for n in [4, 16] {
        let path = piping_stress::review_load_path(&net, "HOT", n, 2).unwrap();
        assert_eq!(path.steps.len(), 4 * n + 1);
        assert_eq!(path.steps[0].max_shift_m, 0.);
        assert_eq!(path.steps[0].sliding_gaps, 0);
        for (index, step) in path.steps.iter().enumerate().skip(1) {
            let phase = (index - 1) % (2 * n) + 1;
            let heating = phase <= n;
            let fraction = phase.min(2 * n - phase) as f64 / n as f64;
            assert_eq!(step.factor, fraction);
            assert_eq!((step.closed_gaps, step.sliding_gaps), (2, 2));
            assert_eq!(step.shift_node, Some(3));
            let expected = fraction * growth + if heating { -drag } else { drag };
            check(
                &format!("two rests, {n} steps per leg, step {index} tip shift [mm]"),
                1000. * expected,
                1000. * step.max_shift_m,
                piping_vv::Tol::Rel(0.001),
            );
        }
    }
}
