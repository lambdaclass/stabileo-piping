//! Coulomb friction on a straight heated line, against its exact solution.
//!
//! A line along X, free to grow from x = 0, rests on `n` friction supports. A rest that slides
//! pushes back with μN, so the compression in the pipe steps up by μN at each rest counted from
//! a free end. Where that sum would exceed the fully restrained force EA·α·ΔT the pipe no longer
//! moves: the next rest sticks and carries only what is left (the "virtual anchor" of long
//! lines, Peng & Peng, Pipe Stress Engineering, ch. 10). Displacements follow from
//! du/dx = α·ΔT − F/(EA). The normal loads N are those of the solution itself, checked against
//! the weight of the line.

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
    let normal: Vec<f64> = (1..=9).map(|id| reaction(&res, id)[2]).collect();
    check("weight on the supports [kN]", weight * 8.0 * SPAN, normal.iter().sum(), piping_vv::Tol::Rel(1e-6));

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
    let normal: Vec<f64> = (1..=n).map(|id| reaction(&res, id)[2]).collect();
    check("weight on the supports, long line [kN]", weight * (n - 1) as f64 * SPAN, normal.iter().sum(), piping_vv::Tol::Rel(1e-6));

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
