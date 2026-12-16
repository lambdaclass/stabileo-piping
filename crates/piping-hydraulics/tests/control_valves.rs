//! Valves with `control` in the steady-state solver, against closed-form results.
//!
//! The networks connect the valve under test to fixed heads through plain valves
//! (minor loss K only), so every head and flow follows from h = r·Q² with
//! r = K/(2gA²): no friction factor is involved. The Cv/Kv tests write the unit
//! definitions out here (1 US gal = 3.785411784 L, 1 psi = 6894.757293168 Pa,
//! Kv in m³/h at 1 bar) instead of importing the solver's constants.

use std::collections::BTreeMap;

use piping_hydraulics::{
    analyze_surge, solve_hydraulics, HydraulicOptions, HydraulicResult, SurgeEvent, SurgeOptions,
    ValveStatus,
};
use piping_ir::units::GRAVITY;
use piping_ir::{
    lookup_pipe, EdgeId, EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, NodeId, PipingEdge,
    PipingNetwork, PipingNode, SupportKind, ValveCharacteristic, ValveControl, ValveFlowCoeff,
    ValveType,
};

const HEAD_TOL_M: f64 = 1e-8;
const FLOW_TOL_M3_S: f64 = 1e-10;

fn node(id: NodeId, z: f64, hydraulic: HydraulicNodeKind) -> PipingNode {
    PipingNode {
        id,
        name: None,
        position: [id as f64, 0.0, z],
        hydraulic,
        support: SupportKind::Anchor,
        imposed_displacement_m: None,
        external_load_kn: None,
    }
}

fn reservoir(id: NodeId, total_head_m: f64) -> PipingNode {
    node(id, 0.0, HydraulicNodeKind::Reservoir { total_head_m })
}

fn junction(id: NodeId, z: f64, demand_m3_s: f64) -> PipingNode {
    node(id, z, HydraulicNodeKind::Junction { demand_m3_s })
}

fn valve(id: EdgeId, from: NodeId, to: NodeId, k: f64, control: Option<ValveControl>) -> PipingEdge {
    PipingEdge {
        hydraulic_data: Default::default(),
        id,
        name: None,
        from,
        to,
        kind: EdgeKind::Valve {
            dn: 100,
            schedule: "40".into(),
            minor_loss_k: k,
            open: true,
            mass_kg: 0.0,
            control,
        },
        material: "a106".into(),
    }
}

fn controlled(valve_type: ValveType) -> ValveControl {
    ValveControl {
        valve_type,
        ..ValveControl::default()
    }
}

fn network(nodes: Vec<PipingNode>, edges: Vec<PipingEdge>) -> PipingNetwork {
    PipingNetwork {
        version: 1,
        name: "control-valves".into(),
        install_temperature_c: 20.0,
        fluid: Fluid::water_20c(),
        materials: BTreeMap::from([("a106".into(), MaterialSpec::a106_gr_b())]),
        conditions: Vec::new(),
        nodes,
        edges,
        stress_data: Default::default(),
        obstacles: Vec::new(),
    }
}

/// r = K/(2gA²) of a DN100 schedule 40 valve.
fn r_k(k: f64) -> f64 {
    let a = lookup_pipe(100, "40").unwrap().area_bore_m2;
    k / (2.0 * GRAVITY * a * a)
}

fn solve(net: &PipingNetwork) -> HydraulicResult {
    let res = solve_hydraulics(net, &HydraulicOptions::default()).unwrap();
    assert!(res.converged, "{:?}", res.warnings);
    assert!(res.certificate.certified, "{:?}", res.certificate);
    assert!(res.certificate.valves.iter().all(|v| v.passed && v.status_consistent));
    res
}

fn head(res: &HydraulicResult, id: NodeId) -> f64 {
    res.nodes.iter().find(|n| n.node_id == id).unwrap().total_head_m
}

fn flow(res: &HydraulicResult, id: EdgeId) -> f64 {
    res.edges.iter().find(|e| e.edge_id == id).unwrap().flow_m3_s
}

fn valve_result(res: &HydraulicResult, id: EdgeId) -> &piping_hydraulics::ValveEdgeResult {
    res.edges
        .iter()
        .find(|e| e.edge_id == id)
        .unwrap()
        .valve
        .as_ref()
        .unwrap()
}

fn close(a: f64, b: f64, tol: f64, what: &str) {
    assert!((a - b).abs() <= tol, "{what}: {a} vs {b} (|Δ| = {:.3e} > {tol:.1e})", (a - b).abs());
}

/// Reservoir → plain valve → J2 → PRV → J3 (demand). ACTIVE: H3 = z3 + p_set/(ρg),
/// the valve passes the demand, and H2 = H1 − r·Q².
#[test]
fn prv_holds_the_downstream_pressure_at_its_setpoint() {
    let (h1, q, z3, p_set) = (60.0, 0.01, 1.0, 2.0e5);
    let net = network(
        vec![reservoir(1, h1), junction(2, 0.0, 0.0), junction(3, z3, q)],
        vec![
            valve(1, 1, 2, 4.0, None),
            valve(2, 2, 3, 3.0, Some(ValveControl { setpoint_pa: Some(p_set), ..controlled(ValveType::Prv) })),
        ],
    );
    let res = solve(&net);
    let rho_g = net.fluid.density_kg_m3 * GRAVITY;
    let v = valve_result(&res, 2);
    assert_eq!(v.status, ValveStatus::Active);
    close(head(&res, 3), z3 + p_set / rho_g, HEAD_TOL_M, "H3 = setpoint head");
    close(flow(&res, 2), q, FLOW_TOL_M3_S, "PRV flow = demand");
    close(head(&res, 2), h1 - r_k(4.0) * q * q, HEAD_TOL_M, "H2");
    close(v.dp_pa, rho_g * (head(&res, 2) - head(&res, 3)), 1e-6, "Δp");
    close(v.control_residual_pa.unwrap(), 0.0, rho_g * HEAD_TOL_M, "control residual");
}

/// Same network with the reservoir below the setpoint head: the PRV goes OPEN and is
/// just its open loss, H3 = H1 − (r_valve + r_PRV)·Q².
#[test]
fn prv_goes_open_when_the_upstream_head_is_below_its_setpoint() {
    let (h1, q, z3, p_set) = (15.0, 0.01, 1.0, 2.0e5);
    let net = network(
        vec![reservoir(1, h1), junction(2, 0.0, 0.0), junction(3, z3, q)],
        vec![
            valve(1, 1, 2, 4.0, None),
            valve(2, 2, 3, 3.0, Some(ValveControl { setpoint_pa: Some(p_set), ..controlled(ValveType::Prv) })),
        ],
    );
    let res = solve(&net);
    let rho_g = net.fluid.density_kg_m3 * GRAVITY;
    let v = valve_result(&res, 2);
    assert_eq!(v.status, ValveStatus::Open);
    close(head(&res, 3), h1 - (r_k(4.0) + r_k(3.0)) * q * q, HEAD_TOL_M, "H3");
    close(
        v.control_residual_pa.unwrap(),
        (head(&res, 3) - z3) * rho_g - p_set,
        1e-6,
        "shortfall below the setpoint",
    );
    assert!(v.control_residual_pa.unwrap() < 0.0);
    assert!(res.warnings.iter().any(|w| w.contains("PRV edge 2 is OPEN")));
}

/// Reservoir (60 m) → valve → J2 → PSV → J3 → valve → reservoir (10 m). Fully open,
/// the PSV would leave H2 = 60 − 50·4/11 = 41.8 m upstream; a 5 bar (51.1 m) setpoint
/// makes it ACTIVE: H2 = p_set/(ρg), Q = sqrt((60 − H2)/r), H3 = 10 + r·Q².
#[test]
fn psv_holds_the_upstream_pressure_at_its_setpoint() {
    let p_set = 5.0e5;
    let net = psv_network(p_set);
    let res = solve(&net);
    let rho_g = net.fluid.density_kg_m3 * GRAVITY;
    let h2 = p_set / rho_g;
    let q = ((60.0 - h2) / r_k(4.0)).sqrt();
    let v = valve_result(&res, 2);
    assert_eq!(v.status, ValveStatus::Active);
    close(head(&res, 2), h2, HEAD_TOL_M, "H2 = setpoint head");
    close(flow(&res, 2), q, FLOW_TOL_M3_S, "PSV flow");
    close(head(&res, 3), 10.0 + r_k(4.0) * q * q, HEAD_TOL_M, "H3");
}

/// With a setpoint below what the fully open valve leaves upstream the PSV is OPEN:
/// three resistances in series, Q = sqrt(50/(r4 + r3 + r4)).
#[test]
fn psv_goes_open_when_the_upstream_pressure_stays_above_its_setpoint() {
    let net = psv_network(1.0e5);
    let res = solve(&net);
    let q = (50.0 / (2.0 * r_k(4.0) + r_k(3.0))).sqrt();
    assert_eq!(valve_result(&res, 2).status, ValveStatus::Open);
    close(flow(&res, 2), q, FLOW_TOL_M3_S, "series flow");
    close(head(&res, 2), 60.0 - r_k(4.0) * q * q, HEAD_TOL_M, "H2");
    assert!(valve_result(&res, 2).control_residual_pa.unwrap() > 0.0);
}

fn psv_network(p_set: f64) -> PipingNetwork {
    network(
        vec![reservoir(1, 60.0), junction(2, 0.0, 0.0), junction(3, 0.0, 0.0), reservoir(4, 10.0)],
        vec![
            valve(1, 1, 2, 4.0, None),
            valve(2, 2, 3, 3.0, Some(ValveControl { setpoint_pa: Some(p_set), ..controlled(ValveType::Psv) })),
            valve(3, 3, 4, 4.0, None),
        ],
    )
}

fn fcv_network(q_set: f64) -> PipingNetwork {
    network(
        vec![reservoir(1, 60.0), junction(2, 0.0, 0.0), junction(3, 0.0, 0.0), reservoir(4, 10.0)],
        vec![
            valve(1, 1, 2, 4.0, None),
            valve(2, 2, 3, 3.0, Some(ValveControl { setpoint_m3_s: Some(q_set), ..controlled(ValveType::Fcv) })),
            valve(3, 3, 4, 4.0, None),
        ],
    )
}

/// ACTIVE FCV: Q = setpoint exactly, H2 = 60 − r·Q², H3 = 10 + r·Q².
#[test]
fn fcv_holds_its_flow_setpoint() {
    let q = 0.01;
    let res = solve(&fcv_network(q));
    let v = valve_result(&res, 2);
    assert_eq!(v.status, ValveStatus::Active);
    close(flow(&res, 2), q, FLOW_TOL_M3_S, "FCV flow = setpoint");
    close(head(&res, 2), 60.0 - r_k(4.0) * q * q, HEAD_TOL_M, "H2");
    close(head(&res, 3), 10.0 + r_k(4.0) * q * q, HEAD_TOL_M, "H3");
    close(v.control_residual_m3_s.unwrap(), 0.0, FLOW_TOL_M3_S, "control residual");
}

/// A setpoint the 50 m drop cannot pass even fully open: the FCV is OPEN and the
/// flow is that of the three resistances in series.
#[test]
fn fcv_goes_open_when_the_head_cannot_pass_its_setpoint() {
    let res = solve(&fcv_network(1.0));
    let q = (50.0 / (2.0 * r_k(4.0) + r_k(3.0))).sqrt();
    let v = valve_result(&res, 2);
    assert_eq!(v.status, ValveStatus::Open);
    close(flow(&res, 2), q, FLOW_TOL_M3_S, "series flow");
    close(v.control_residual_m3_s.unwrap(), q - 1.0, FLOW_TOL_M3_S, "flow − setpoint");
    assert!(res.warnings.iter().any(|w| w.contains("FCV edge 2 is OPEN")));
}

fn check_network(h_from: f64, h_to: f64) -> PipingNetwork {
    network(
        vec![reservoir(1, h_from), junction(2, 0.0, 0.0), junction(3, 0.0, 0.0), reservoir(4, h_to)],
        vec![
            valve(1, 1, 2, 4.0, None),
            valve(2, 2, 3, 3.0, Some(controlled(ValveType::Check))),
            valve(3, 3, 4, 4.0, None),
        ],
    )
}

/// The head rises along the check valve: it closes, no flow, each junction takes the
/// head of its reservoir.
#[test]
fn check_valve_against_a_reverse_gradient_passes_no_flow() {
    let res = solve(&check_network(10.0, 50.0));
    assert_eq!(valve_result(&res, 2).status, ValveStatus::Closed);
    assert!(flow(&res, 2).abs() <= 1e-8, "flow {}", flow(&res, 2));
    close(head(&res, 2), 10.0, 1e-6, "H2");
    close(head(&res, 3), 50.0, 1e-6, "H3");
    assert!(res.certificate.max_closed_link_flow_m3_s <= 1e-8);
}

/// Forward gradient: the check valve is OPEN and is its K loss.
#[test]
fn check_valve_with_a_forward_gradient_is_open() {
    let res = solve(&check_network(50.0, 10.0));
    let q = (40.0 / (2.0 * r_k(4.0) + r_k(3.0))).sqrt();
    assert_eq!(valve_result(&res, 2).status, ValveStatus::Open);
    close(flow(&res, 2), q, FLOW_TOL_M3_S, "series flow");
}

const M3_S_PER_GPM: f64 = 3.785_411_784e-3 / 60.0;
const PA_PER_PSI: f64 = 6_894.757_293_168;

fn throttle_network(rho: f64, h1: f64, q: f64, control: ValveControl) -> PipingNetwork {
    let mut net = network(
        vec![reservoir(1, h1), junction(2, 0.0, q)],
        vec![valve(1, 1, 2, 0.0, Some(control))],
    );
    net.fluid = Fluid {
        property_model: None,
        specific_heat_j_kg_k: None,
        name: "light oil".into(),
        density_kg_m3: rho,
        dynamic_viscosity_pa_s: 2e-3,
        vapor_pressure_pa: 2_339.0,
    };
    net
}

/// Cv valve at 60 % travel, equal percentage with R = 50: Cv_eff = Cv·50^(−0.4) and
/// Δp = SG·(Q/Cv_eff)² in gpm and psi, SG = ρ/999.1.
#[test]
fn cv_valve_pressure_drop_follows_the_isa_relation() {
    let (rho, q, cv) = (850.0, 0.004, 40.0);
    let control = ValveControl {
        flow_coeff: Some(ValveFlowCoeff::Cv(cv)),
        opening: 0.6,
        characteristic: ValveCharacteristic::EqualPercentage,
        rangeability: 50.0,
        ..controlled(ValveType::Throttle)
    };
    let res = solve(&throttle_network(rho, 80.0, q, control));
    let fraction = 0.209_127_910_518_254_6; // 50^(-0.4)
    let sg = rho / 999.1;
    let q_gpm = q / M3_S_PER_GPM;
    let dp = sg * (q_gpm / (cv * fraction)).powi(2) * PA_PER_PSI;
    let v = valve_result(&res, 1);
    assert_eq!(v.status, ValveStatus::Open);
    close(v.dp_pa, dp, 1e-6 * dp, "Δp = SG (Q/Cv)²");
    close(head(&res, 2), 80.0 - dp / (rho * GRAVITY), HEAD_TOL_M, "H2");
    close(v.equivalent_cv.unwrap(), cv * fraction, 1e-9 * cv, "equivalent Cv");
    assert_eq!(v.choked, None, "no F_L, no choking check");
}

/// Kv valve, linear characteristic at half travel: Δp = SG·(Q/Kv_eff)² in m³/h and bar.
#[test]
fn kv_valve_pressure_drop_follows_the_iec_relation() {
    let (rho, q, kv) = (850.0, 0.004, 30.0);
    let control = ValveControl {
        flow_coeff: Some(ValveFlowCoeff::Kv(kv)),
        opening: 0.5,
        characteristic: ValveCharacteristic::Linear,
        fl: Some(0.9),
        ..controlled(ValveType::Throttle)
    };
    let res = solve(&throttle_network(rho, 80.0, q, control));
    let dp = rho / 999.1 * (q * 3600.0 / (kv * 0.5)).powi(2) * 1.0e5;
    let v = valve_result(&res, 1);
    close(v.dp_pa, dp, 1e-6 * dp, "Δp = SG (Q/Kv)²");
    // P1 = 80 m of oil gauge; Δp ≈ 78 kPa is far below F_L²·(P1 − 0.96·Pv).
    let p1_abs = rho * GRAVITY * 80.0 + 101_325.0;
    let limit = 0.81 * (p1_abs - 0.96 * 2_339.0);
    close(v.choked_dp_limit_pa.unwrap(), limit, 1e-6, "choking Δp");
    assert_eq!(v.choked, Some(false));
}

/// Δp above F_L²·(P1 − F_F·Pv) is flagged as choked (the relation itself is still the
/// non-choked one, so the result warns rather than limits the flow).
#[test]
fn kv_valve_beyond_the_choking_pressure_drop_is_flagged() {
    let (rho, kv): (f64, f64) = (850.0, 10.0);
    let dp_target: f64 = 1.6e6;
    let q = kv / 3600.0 * (dp_target / (rho / 999.1 * 1.0e5)).sqrt();
    let control = ValveControl {
        flow_coeff: Some(ValveFlowCoeff::Kv(kv)),
        fl: Some(0.9),
        ..controlled(ValveType::Throttle)
    };
    let res = solve(&throttle_network(rho, 200.0, q, control));
    let v = valve_result(&res, 1);
    close(v.dp_pa, dp_target, 1e-6 * dp_target, "Δp");
    let limit = 0.81 * (rho * GRAVITY * 200.0 + 101_325.0 - 0.96 * 2_339.0);
    assert!(dp_target > limit);
    assert_eq!(v.choked, Some(true));
    assert!(res.warnings.iter().any(|w| w.contains("choked flow flagged")));
}

/// A throttle valve with only K and full opening is the plain open valve.
#[test]
fn throttle_valve_without_coefficient_matches_the_plain_valve() {
    let plain = solve(&check_network(50.0, 10.0).tap(|n| {
        n.edges[1] = valve(2, 2, 3, 3.0, None);
    }));
    let throttle = solve(&check_network(50.0, 10.0).tap(|n| {
        n.edges[1] = valve(2, 2, 3, 3.0, Some(controlled(ValveType::Throttle)));
    }));
    for (a, b) in plain.edges.iter().zip(&throttle.edges) {
        assert_eq!(a.flow_m3_s, b.flow_m3_s);
    }
    for (a, b) in plain.nodes.iter().zip(&throttle.nodes) {
        assert_eq!(a.total_head_m, b.total_head_m);
    }
}

trait Tap: Sized {
    fn tap(mut self, f: impl FnOnce(&mut Self)) -> Self {
        f(&mut self);
        self
    }
}
impl Tap for PipingNetwork {}

/// The connections EPANET's `valvecheck` forbids, and parameters without meaning.
#[test]
fn illegal_valve_connections_and_parameters_are_errors() {
    let prv = |p| Some(ValveControl { setpoint_pa: Some(p), ..controlled(ValveType::Prv) });
    // PRV touching a reservoir.
    let net = network(
        vec![reservoir(1, 60.0), junction(2, 0.0, 0.01)],
        vec![valve(1, 1, 2, 3.0, prv(2.0e5))],
    );
    let err = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap_err();
    assert!(err.contains("fixed-head"), "{err}");
    // Two PRVs in series.
    let net = network(
        vec![reservoir(1, 60.0), junction(2, 0.0, 0.0), junction(3, 0.0, 0.0), junction(4, 0.0, 0.01)],
        vec![valve(1, 1, 2, 3.0, None), valve(2, 2, 3, 3.0, prv(3.0e5)), valve(3, 3, 4, 3.0, prv(2.0e5))],
    );
    let err = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap_err();
    assert!(err.contains("220"), "{err}");
    // PRV without setpoint.
    let net = network(
        vec![reservoir(1, 60.0), junction(2, 0.0, 0.0), junction(3, 0.0, 0.01)],
        vec![valve(1, 1, 2, 3.0, None), valve(2, 2, 3, 3.0, Some(controlled(ValveType::Prv)))],
    );
    let err = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap_err();
    assert!(err.contains("setpointPa"), "{err}");
}

/// Surge analysis takes a valve with control: a check valve can itself be the closing
/// valve, and the result says how check valves are modelled.
#[test]
fn surge_accepts_valves_with_control_and_states_the_model() {
    // The check network with its two end valves replaced by 200 m pipes.
    let mut net = check_network(50.0, 10.0);
    for (n, x) in net.nodes.iter_mut().zip([0.0, 200.0, 200.5, 400.5]) {
        n.position[0] = x;
    }
    for e in net.edges.iter_mut().filter(|e| e.id != 2) {
        e.kind = EdgeKind::Pipe {
            dn: 100,
            schedule: "40".into(),
            roughness_m: 4.5e-5,
            minor_loss_k: 0.0,
            bend_radius_m: None,
            insulation_thickness_m: 0.0,
            insulation_density_kg_m3: 0.0,
        };
    }
    let steady = solve(&net);
    assert_eq!(valve_result(&steady, 2).status, ValveStatus::Open);
    let event = SurgeEvent::ValveClosure {
        edge_id: 2,
        closure_time_s: 1.0,
        exponent: 1.0,
        start_time_s: 0.0,
    };
    let res = analyze_surge(&net, &steady, &event, &SurgeOptions::default()).unwrap();
    assert!(
        res.assumptions.iter().any(|a| a.contains("[2]") && a.contains("flow reverses")),
        "{:?}",
        res.assumptions
    );
    assert!(res.max_pressure_pa.is_finite());
}

/// A looped network where a PRV zone is also fed through a check valve from a second
/// source and an FCV branch: it converges with few status changes and certifies.
#[test]
fn looped_network_with_several_valves_converges_without_cycling() {
    let prv = Some(ValveControl { setpoint_pa: Some(2.5e5), ..controlled(ValveType::Prv) });
    let fcv = Some(ValveControl { setpoint_m3_s: Some(0.004), ..controlled(ValveType::Fcv) });
    let net = network(
        vec![
            reservoir(1, 70.0),
            junction(2, 0.0, 0.0),
            junction(3, 0.0, 0.006),
            junction(4, 0.0, 0.0),
            junction(5, 0.0, 0.003),
            reservoir(6, 22.0),
            junction(7, 0.0, 0.0),
        ],
        vec![
            valve(1, 1, 2, 2.0, None),
            valve(2, 2, 3, 3.0, prv),
            valve(3, 3, 5, 2.0, None),
            valve(4, 2, 4, 2.0, None),
            valve(5, 4, 7, 3.0, fcv),
            valve(6, 7, 5, 2.0, None),
            valve(7, 6, 5, 3.0, Some(controlled(ValveType::Check))),
        ],
    );
    let res = solve(&net);
    let rho_g = net.fluid.density_kg_m3 * GRAVITY;
    assert_eq!(valve_result(&res, 2).status, ValveStatus::Active);
    assert_eq!(valve_result(&res, 5).status, ValveStatus::Active);
    // The PRV zone sits at 25.5 m, above the 22 m reservoir: its check valve is shut.
    assert_eq!(valve_result(&res, 7).status, ValveStatus::Closed);
    close(head(&res, 3), 2.5e5 / rho_g, HEAD_TOL_M, "PRV setpoint");
    close(flow(&res, 5), 0.004, FLOW_TOL_M3_S, "FCV setpoint");
    close(flow(&res, 2) + flow(&res, 5), 0.009, 1e-9, "total demand");
    for id in [2, 5, 7] {
        assert!(valve_result(&res, id).status_changes <= 3, "valve {id} cycled");
    }
}
