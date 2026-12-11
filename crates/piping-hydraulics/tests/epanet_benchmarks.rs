//! Industry verification benchmark suite for `piping-hydraulics` against classic
//! EPANET / water-distribution reference problems:
//! 1. Alperovits & Shamir (1977) / Todini–Pilati (1988) 2-loop gravity network.
//! 2. EPANET-style three-reservoir junction benchmark (both supplying and receiving regimes).
//! 3. Parallel identical centrifugal pumps feeding a branched manifold with NPSHa verification.

use std::collections::{BTreeMap, HashMap};

use piping_hydraulics::{darcy_friction_factor, solve_hydraulics, HydraulicOptions};
use piping_ir::units::{ATM_PA, GRAVITY};
use piping_ir::{
    lookup_pipe, EdgeId, EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, NodeId, PipingEdge,
    PipingNetwork, PipingNode, PumpCurve, SupportKind,
};

/// Records `computed` against `reference` with the absolute band `|computed − reference| < tol`
/// that the assert next to each call checks.
fn record_abs(quantity: &str, reference: f64, computed: f64, tol: f64) {
    piping_vv::record(
        env!("CARGO_CRATE_NAME"),
        quantity,
        reference,
        computed,
        piping_vv::Tol::Abs(tol),
        (computed - reference).abs() < tol,
    );
}

fn tight_options() -> HydraulicOptions {
    HydraulicOptions {
        max_iterations: 100,
        head_tolerance_m: 2e-13,
        flow_tolerance_m3_s: 1e-13,
        min_pressure_pa: 0.0,
        ..HydraulicOptions::default()
    }
}

fn make_node(id: NodeId, pos: [f64; 3], hydraulic: HydraulicNodeKind) -> PipingNode {
    PipingNode {
        id,
        name: Some(format!("N{id}")),
        position: pos,
        hydraulic,
        support: SupportKind::Anchor,
        imposed_displacement_m: None,
        external_load_kn: None,
    }
}

fn make_pipe(
    id: EdgeId,
    from: NodeId,
    to: NodeId,
    dn: u32,
    roughness_m: f64,
    minor_loss_k: f64,
) -> PipingEdge {
    PipingEdge {
        hydraulic_data: Default::default(),
        id,
        name: Some(format!("P{id}")),
        from,
        to,
        kind: EdgeKind::Pipe {
            dn,
            schedule: "40".into(),
            roughness_m,
            minor_loss_k,
            bend_radius_m: None,
            insulation_thickness_m: 0.0,
            insulation_density_kg_m3: 0.0,
        },
        material: "a106".into(),
    }
}

fn make_network(
    name: &str,
    fluid: Fluid,
    nodes: Vec<PipingNode>,
    edges: Vec<PipingEdge>,
) -> PipingNetwork {
    let mut materials = BTreeMap::new();
    materials.insert("a106".into(), MaterialSpec::a106_gr_b());
    PipingNetwork {
        version: 1,
        name: name.into(),
        install_temperature_c: 20.0,
        fluid,
        materials,
        conditions: Vec::new(),
        nodes,
        edges,
        stress_data: Default::default(),
        obstacles: Vec::new(),
    }
}

/// Independently computes Darcy–Weisbach + minor-loss head drop `h_f(Q)` (m) for a pipe.
fn exact_pipe_head_loss_m(
    q: f64,
    length_m: f64,
    id_m: f64,
    area_m2: f64,
    roughness_m: f64,
    minor_loss_k: f64,
    fluid: &Fluid,
) -> (f64, f64, f64) {
    let v = q / area_m2;
    let re = (fluid.density_kg_m3 * v.abs() * id_m) / fluid.dynamic_viscosity_pa_s;
    let f = darcy_friction_factor(re, roughness_m / id_m);
    let r = (f * (length_m / id_m) + minor_loss_k) / (2.0 * GRAVITY * area_m2 * area_m2);
    let hf = r * q.abs() * q;
    (hf, re, f)
}

/// Builds the classic Alperovits & Shamir (1977) / Todini–Pilati (1988) 7-node, 8-pipe,
/// 2-loop gravity water distribution network with configurable DN for pipe 2 (`2 -> 3`).
fn build_two_loop_network(pipe2_dn: u32) -> PipingNetwork {
    // Standard Alperovits & Shamir demands (m3/h converted to m3/s): total = 1120 m3/h.
    let m3h = |v: f64| v / 3600.0;
    let eps = 4.5e-5;

    make_network(
        "Alperovits-Shamir / Todini-Pilati 2-Loop",
        Fluid::water_20c(),
        vec![
            make_node(
                1,
                [-1000.0, 1000.0, 150.0],
                HydraulicNodeKind::Reservoir { total_head_m: 210.0 },
            ),
            make_node(2, [0.0, 1000.0, 150.0], HydraulicNodeKind::Junction { demand_m3_s: m3h(100.0) }),
            make_node(3, [1000.0, 1000.0, 160.0], HydraulicNodeKind::Junction { demand_m3_s: m3h(100.0) }),
            make_node(4, [0.0, 0.0, 155.0], HydraulicNodeKind::Junction { demand_m3_s: m3h(120.0) }),
            make_node(5, [1000.0, 0.0, 150.0], HydraulicNodeKind::Junction { demand_m3_s: m3h(270.0) }),
            make_node(6, [0.0, -1000.0, 165.0], HydraulicNodeKind::Junction { demand_m3_s: m3h(330.0) }),
            make_node(7, [1000.0, -1000.0, 160.0], HydraulicNodeKind::Junction { demand_m3_s: m3h(200.0) }),
        ],
        vec![
            make_pipe(1, 1, 2, 500, eps, 0.0),      // Supply main
            make_pipe(2, 2, 3, pipe2_dn, eps, 0.0), // Loop 1 top
            make_pipe(3, 2, 4, 400, eps, 0.0),      // Loop 1 left
            make_pipe(4, 4, 5, 250, eps, 0.0),      // Shared Loop 1 / Loop 2 interior chord
            make_pipe(5, 4, 6, 350, eps, 0.0),      // Loop 2 left
            make_pipe(6, 6, 7, 250, eps, 0.0),      // Loop 2 bottom
            make_pipe(7, 3, 5, 300, eps, 0.0),      // Loop 1 right
            make_pipe(8, 5, 7, 250, eps, 0.0),      // Loop 2 right
        ],
    )
}

#[test]
fn todini_pilati_alperovits_shamir_two_loop_gravity_network() {
    let opts = tight_options();
    let net_base = build_two_loop_network(350);
    let res = solve_hydraulics(&net_base, &opts).expect("2-loop GGA solve must succeed");

    assert!(res.converged);
    assert!(res.certificate.certified);
    assert!(res.certificate.max_mass_residual_m3_s < 1e-12);
    assert!(res.certificate.max_energy_residual_m < 1e-12);
    assert!(res.certificate.global_mass_balance_error_m3_s < 1e-12);

    let head_of: HashMap<NodeId, f64> =
        res.nodes.iter().map(|n| (n.node_id, n.total_head_m)).collect();
    let edge_res: HashMap<EdgeId, &_> = res.edges.iter().map(|e| (e.edge_id, e)).collect();

    // 1. Exact mass conservation at every junction and reservoir supply == total demand.
    let mut net_inflow: HashMap<NodeId, f64> = net_base.nodes.iter().map(|n| (n.id, 0.0)).collect();
    for edge in &net_base.edges {
        let q = edge_res[&edge.id].flow_m3_s;
        *net_inflow.get_mut(&edge.from).unwrap() -= q;
        *net_inflow.get_mut(&edge.to).unwrap() += q;
    }
    let total_demand = 1120.0 / 3600.0;
    record_abs("2-loop reservoir supply vs total demand 1120 m³/h, m³/s", total_demand, -net_inflow[&1], 1e-12);
    record_abs("2-loop P1 flow vs total demand 1120 m³/h, m³/s", total_demand, edge_res[&1].flow_m3_s, 1e-12);
    assert!((-net_inflow[&1] - total_demand).abs() < 1e-12);
    assert!((edge_res[&1].flow_m3_s - total_demand).abs() < 1e-12);
    for node in &net_base.nodes {
        if let HydraulicNodeKind::Junction { demand_m3_s } = node.hydraulic {
            record_abs(
                &format!("2-loop node {} net inflow vs demand, m³/s", node.id),
                demand_m3_s,
                net_inflow[&node.id],
                1e-12,
            );
            assert!(
                (net_inflow[&node.id] - demand_m3_s).abs() < 1e-12,
                "Mass imbalance at node {}: {} vs {}",
                node.id,
                net_inflow[&node.id],
                demand_m3_s
            );
        }
    }

    // 2. Kirchhoff loop head-loss sum = 0 to < 1e-12 m around Loop 1, Loop 2, and Outer Loop.
    let hf = |id: EdgeId| edge_res[&id].head_loss_m;
    let loop1_sum = hf(2) + hf(7) - hf(4) - hf(3);
    let loop2_sum = hf(4) + hf(8) - hf(6) - hf(5);
    let outer_sum = hf(2) + hf(7) + hf(8) - hf(6) - hf(5) - hf(3);
    record_abs("2-loop Loop 1 head-loss sum vs 0 (Kirchhoff), m", 0.0, loop1_sum, 1e-12);
    record_abs("2-loop Loop 2 head-loss sum vs 0 (Kirchhoff), m", 0.0, loop2_sum, 1e-12);
    record_abs("2-loop outer loop head-loss sum vs 0 (Kirchhoff), m", 0.0, outer_sum, 1e-12);
    assert!(loop1_sum.abs() < 1e-12, "Loop 1 Kirchhoff residual: {loop1_sum:.3e} m");
    assert!(loop2_sum.abs() < 1e-12, "Loop 2 Kirchhoff residual: {loop2_sum:.3e} m");
    assert!(outer_sum.abs() < 1e-12, "Outer loop Kirchhoff residual: {outer_sum:.3e} m");

    // 3. Independent Darcy–Weisbach + Colebrook–White verification on every pipe.
    for edge in &net_base.edges {
        let EdgeKind::Pipe {
            dn,
            ref schedule,
            roughness_m,
            minor_loss_k,
            ..
        } = edge.kind
        else {
            unreachable!();
        };
        let dims = lookup_pipe(dn, schedule).unwrap();
        let len = net_base.edge_length(edge).unwrap();
        let er = edge_res[&edge.id];
        let (hf_indep, re_indep, f_indep) = exact_pipe_head_loss_m(
            er.flow_m3_s,
            len,
            dims.id_m,
            dims.area_bore_m2,
            roughness_m,
            minor_loss_k,
            &net_base.fluid,
        );
        let dh = head_of[&edge.from] - head_of[&edge.to];
        record_abs(&format!("2-loop P{} Reynolds number vs independent Darcy–Weisbach, -", edge.id), re_indep, er.reynolds, 1e-7);
        record_abs(&format!("2-loop P{} friction factor vs independent Colebrook–White, -", edge.id), f_indep, er.friction_factor, 1e-12);
        record_abs(&format!("2-loop P{} head loss vs independent Darcy–Weisbach, m", edge.id), hf_indep, er.head_loss_m, 1e-12);
        record_abs(&format!("2-loop P{} nodal head drop vs independent Darcy–Weisbach, m", edge.id), hf_indep, dh, 1e-12);
        assert!((er.reynolds - re_indep).abs() < 1e-7);
        assert!((er.friction_factor - f_indep).abs() < 1e-12);
        assert!((er.head_loss_m - hf_indep).abs() < 1e-12);
        assert!(
            (dh - hf_indep).abs() < 1e-12,
            "Pipe {} energy mismatch: dH={} vs hf={}",
            edge.id,
            dh,
            hf_indep
        );
        if er.reynolds > 4000.0 {
            let eps_d = roughness_m / dims.id_m;
            let cw_res = (1.0 / er.friction_factor.sqrt()
                + 2.0 * (eps_d / 3.7 + 2.51 / (er.reynolds * er.friction_factor.sqrt())).log10())
            .abs();
            record_abs(&format!("2-loop P{} Colebrook–White residual vs 0, -", edge.id), 0.0, cw_res, 1e-12);
            assert!(cw_res < 1e-12, "Colebrook-White residual on P{}: {cw_res:.3e}", edge.id);
        }
    }

    // All junctions remain well pressurized under gravity supply.
    for n in &res.nodes[1..] {
        assert!(
            n.pressure_head_m > 20.0 && n.pressure_pa > 0.0,
            "Node {} under-pressurized: pressure_head={} m",
            n.node_id,
            n.pressure_head_m
        );
    }

    // 4. Monotonic flow redistribution on upsizing Pipe 2 (DN 350 -> DN 450).
    let net_upsized = build_two_loop_network(450);
    let res_up = solve_hydraulics(&net_upsized, &opts).expect("upsized 2-loop solve must succeed");
    assert!(res_up.converged && res_up.certificate.certified);

    let edge_up: HashMap<EdgeId, &_> = res_up.edges.iter().map(|e| (e.edge_id, e)).collect();
    let head_up: HashMap<NodeId, f64> =
        res_up.nodes.iter().map(|n| (n.node_id, n.total_head_m)).collect();

    assert!(
        edge_up[&2].flow_m3_s > edge_res[&2].flow_m3_s,
        "Upsizing P2 must increase Q2 ({} vs {})",
        edge_up[&2].flow_m3_s,
        edge_res[&2].flow_m3_s
    );
    assert!(
        edge_up[&3].flow_m3_s < edge_res[&3].flow_m3_s,
        "Upsizing P2 must reduce parallel Q3 ({} vs {})",
        edge_up[&3].flow_m3_s,
        edge_res[&3].flow_m3_s
    );
    assert!((edge_up[&1].flow_m3_s - edge_res[&1].flow_m3_s).abs() < 1e-12);
    assert!(head_up[&3] > head_of[&3], "Upsizing P2 must raise downstream head at Node 3");

    let loop1_up = edge_up[&2].head_loss_m + edge_up[&7].head_loss_m
        - edge_up[&4].head_loss_m
        - edge_up[&3].head_loss_m;
    record_abs("2-loop (P2 upsized) Loop 1 head-loss sum vs 0 (Kirchhoff), m", 0.0, loop1_up, 1e-12);
    assert!(loop1_up.abs() < 1e-12);
}

/// Independent scalar oracle: inverts Darcy–Weisbach `h_f(Q) = delta_h` to machine precision.
fn invert_pipe_flow(
    delta_h: f64,
    length_m: f64,
    id_m: f64,
    area_m2: f64,
    roughness_m: f64,
    fluid: &Fluid,
) -> f64 {
    if delta_h.abs() < 1e-16 {
        return 0.0;
    }
    let sign = delta_h.signum();
    let target = delta_h.abs();
    let mut lo = 0.0_f64;
    let mut hi = 1.0_f64;
    while exact_pipe_head_loss_m(hi, length_m, id_m, area_m2, roughness_m, 0.0, fluid).0 < target {
        hi *= 2.0;
    }
    for _ in 0..100 {
        let mid = 0.5 * (lo + hi);
        let hf = exact_pipe_head_loss_m(mid, length_m, id_m, area_m2, roughness_m, 0.0, fluid).0;
        if hf < target {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    sign * 0.5 * (lo + hi)
}

#[test]
fn epanet_three_reservoir_junction_both_flow_regimes_machine_precision() {
    let fluid = Fluid::water_20c();
    let eps = 4.5e-5;
    let d1 = lookup_pipe(300, "40").unwrap();
    let d2 = lookup_pipe(250, "40").unwrap();
    let d3 = lookup_pipe(250, "40").unwrap();
    let length_m = 1000.0;
    let h_a = 100.0;
    let h_c = 50.0;

    // Test both regimes:
    // - H_B = 90.0 m -> Reservoir B supplies Junction 4 (Q2 > 0)
    // - H_B = 65.0 m -> Reservoir B receives flow from Junction 4 (Q2 < 0)
    for &(h_b, expect_b_supplying) in &[(90.0, true), (65.0, false)] {
        let net = make_network(
            "Three-Reservoir Benchmark",
            fluid.clone(),
            vec![
                make_node(1, [0.0, 0.0, 0.0], HydraulicNodeKind::Reservoir { total_head_m: h_a }),
                make_node(2, [1000.0, 1000.0, 0.0], HydraulicNodeKind::Reservoir { total_head_m: h_b }),
                make_node(3, [2000.0, 0.0, 0.0], HydraulicNodeKind::Reservoir { total_head_m: h_c }),
                make_node(4, [1000.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
            ],
            vec![
                make_pipe(1, 1, 4, 300, eps, 0.0),
                make_pipe(2, 2, 4, 250, eps, 0.0),
                make_pipe(3, 4, 3, 250, eps, 0.0),
            ],
        );

        let res = solve_hydraulics(&net, &tight_options()).expect("3-reservoir solve must succeed");
        assert!(res.converged && res.certificate.certified);

        // Independent exact 1D scalar root-finding on H_J in [h_c, h_a]:
        // F(H_J) = Q_1(H_A - H_J) + Q_2(H_B - H_J) - Q_3(H_J - H_C) = 0 (strictly decreasing).
        let mut lo = h_c;
        let mut hi = h_a;
        for _ in 0..100 {
            let mid = 0.5 * (lo + hi);
            let q1 = invert_pipe_flow(h_a - mid, length_m, d1.id_m, d1.area_bore_m2, eps, &fluid);
            let q2 = invert_pipe_flow(h_b - mid, length_m, d2.id_m, d2.area_bore_m2, eps, &fluid);
            let q3 = invert_pipe_flow(mid - h_c, length_m, d3.id_m, d3.area_bore_m2, eps, &fluid);
            if q1 + q2 - q3 > 0.0 {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let hj_exact = 0.5 * (lo + hi);
        let q1_exact = invert_pipe_flow(h_a - hj_exact, length_m, d1.id_m, d1.area_bore_m2, eps, &fluid);
        let q2_exact = invert_pipe_flow(h_b - hj_exact, length_m, d2.id_m, d2.area_bore_m2, eps, &fluid);
        let q3_exact = invert_pipe_flow(hj_exact - h_c, length_m, d3.id_m, d3.area_bore_m2, eps, &fluid);

        let hj_solved = res.nodes.iter().find(|n| n.node_id == 4).unwrap().total_head_m;
        let q1_solved = res.edges[0].flow_m3_s;
        let q2_solved = res.edges[1].flow_m3_s;
        let q3_solved = res.edges[2].flow_m3_s;

        if expect_b_supplying {
            assert!(q2_solved > 0.0 && hj_solved < h_b);
        } else {
            assert!(q2_solved < 0.0 && hj_solved > h_b);
        }

        record_abs(&format!("3-reservoir H_B = {h_b} m: junction head vs scalar root, m"), hj_exact, hj_solved, 1e-11);
        record_abs(&format!("3-reservoir H_B = {h_b} m: Q1 vs scalar root, m³/s"), q1_exact, q1_solved, 1e-12);
        record_abs(&format!("3-reservoir H_B = {h_b} m: Q2 vs scalar root, m³/s"), q2_exact, q2_solved, 1e-12);
        record_abs(&format!("3-reservoir H_B = {h_b} m: Q3 vs scalar root, m³/s"), q3_exact, q3_solved, 1e-12);
        record_abs(
            &format!("3-reservoir H_B = {h_b} m: junction continuity Q1 + Q2 − Q3 vs 0, m³/s"),
            0.0,
            q1_solved + q2_solved - q3_solved,
            1e-13,
        );
        assert!(
            (hj_solved - hj_exact).abs() < 1e-11,
            "H_B={h_b}: H_J solved {hj_solved} vs exact {hj_exact}"
        );
        assert!((q1_solved - q1_exact).abs() < 1e-12);
        assert!((q2_solved - q2_exact).abs() < 1e-12);
        assert!((q3_solved - q3_exact).abs() < 1e-12);
        assert!((q1_solved + q2_solved - q3_solved).abs() < 1e-13);
    }
}

/// Builds a symmetric parallel-pump station feeding a branched delivery manifold
/// with an elevated storage tank and downstream demand junctions.
fn build_parallel_pump_manifold(fluid: Fluid, suction_head_m: f64, curve: PumpCurve) -> PipingNetwork {
    let eps = 4.5e-5;
    make_network(
        "Parallel Pumps Branched Manifold",
        fluid,
        vec![
            make_node(
                1,
                [0.0, 0.0, 0.0],
                HydraulicNodeKind::Reservoir {
                    total_head_m: suction_head_m,
                },
            ),
            make_node(2, [10.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
            make_node(3, [15.0, 5.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
            make_node(4, [17.0, 5.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
            make_node(5, [15.0, -5.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
            make_node(6, [17.0, -5.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
            make_node(7, [22.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
            make_node(8, [72.0, 0.0, 15.0], HydraulicNodeKind::Junction { demand_m3_s: 0.015 }),
            make_node(
                9,
                [122.0, 20.0, 25.0],
                HydraulicNodeKind::Tank {
                    level_m: 5.0,
                    diameter_m: 6.0,
                },
            ),
            make_node(10, [122.0, -20.0, 20.0], HydraulicNodeKind::Junction { demand_m3_s: 0.035 }),
        ],
        vec![
            make_pipe(1, 1, 2, 250, eps, 0.5),  // Suction header
            make_pipe(2, 2, 3, 150, eps, 0.5),  // Pump A suction branch
            PipingEdge {
                hydraulic_data: Default::default(),
                id: 3,
                name: Some("PUMP_A".into()),
                from: 3,
                to: 4,
                kind: EdgeKind::Pump {
                    curve,
                    dn: 150,
                    schedule: "40".into(),
                    suction_dn: None,
                    discharge_dn: None,
                },
                material: "a106".into(),
            },
            make_pipe(4, 4, 7, 150, eps, 1.0),  // Pump A discharge branch
            make_pipe(5, 2, 5, 150, eps, 0.5),  // Pump B suction branch (mirror)
            PipingEdge {
                hydraulic_data: Default::default(),
                id: 6,
                name: Some("PUMP_B".into()),
                from: 5,
                to: 6,
                kind: EdgeKind::Pump {
                    curve,
                    dn: 150,
                    schedule: "40".into(),
                    suction_dn: None,
                    discharge_dn: None,
                },
                material: "a106".into(),
            },
            make_pipe(7, 6, 7, 150, eps, 1.0),  // Pump B discharge branch (mirror)
            make_pipe(8, 7, 8, 200, eps, 1.0),  // Discharge main header
            make_pipe(9, 8, 9, 150, eps, 1.5),  // Branch 1 to elevated tank (H = 30 m)
            make_pipe(10, 8, 10, 150, eps, 1.5), // Branch 2 to demand junction 10
        ],
    )
}

#[test]
fn parallel_identical_pumps_branched_manifold_symmetry_curve_and_npsh() {
    let curve = PumpCurve {
        shutoff_head_m: 45.0,
        design_flow_m3_s: 0.04,
        design_head_m: 35.0,
        npsh_required_m: 4.0,
    };
    let fluid = Fluid::water_20c();
    let net = build_parallel_pump_manifold(fluid.clone(), 8.0, curve);

    let res = solve_hydraulics(&net, &tight_options()).expect("parallel pump solve must succeed");
    assert!(res.converged);
    assert!(res.certificate.certified);
    assert!(res.certificate.max_mass_residual_m3_s < 1e-12);
    assert!(res.certificate.max_energy_residual_m < 1e-11);

    let node_by: HashMap<NodeId, &_> = res.nodes.iter().map(|n| (n.node_id, n)).collect();
    let edge_by: HashMap<EdgeId, &_> = res.edges.iter().map(|e| (e.edge_id, e)).collect();

    let e_suct_hdr = edge_by[&1];
    let e_pump_a = edge_by[&3];
    let e_pump_b = edge_by[&6];
    let e_disch_hdr = edge_by[&8];

    // 1. Exact 50/50 parallel flow symmetry and manifold continuity.
    let qa = e_pump_a.flow_m3_s;
    let qb = e_pump_b.flow_m3_s;
    assert!(qa > 0.02 && qb > 0.02, "Both pumps must deliver forward flow: qa={qa}, qb={qb}");
    assert!((qa - qb).abs() < 1e-12, "Parallel pumps must split flow 50/50: qa={qa}, qb={qb}");
    assert!((qa + qb - e_suct_hdr.flow_m3_s).abs() < 1e-12);
    assert!((qa + qb - e_disch_hdr.flow_m3_s).abs() < 1e-12);
    assert!((edge_by[&2].flow_m3_s - qa).abs() < 1e-12);
    assert!((edge_by[&4].flow_m3_s - qa).abs() < 1e-12);
    assert!((edge_by[&5].flow_m3_s - qb).abs() < 1e-12);
    assert!((edge_by[&7].flow_m3_s - qb).abs() < 1e-12);

    // Mirror nodes must have identical heads.
    assert!((node_by[&3].total_head_m - node_by[&5].total_head_m).abs() < 1e-12);
    assert!((node_by[&4].total_head_m - node_by[&6].total_head_m).abs() < 1e-12);

    // 2. Exact parabolic pump curve match on both pumps.
    for (pump_edge, suct_id, disch_id) in [(e_pump_a, 3, 4), (e_pump_b, 5, 6)] {
        let hp_curve = curve.head_gain_m(pump_edge.flow_m3_s);
        let hp_edge = -pump_edge.head_loss_m;
        let hp_nodes = node_by[&disch_id].total_head_m - node_by[&suct_id].total_head_m;
        let pump = if suct_id == 3 { "A" } else { "B" };
        record_abs(&format!("pump {pump} edge head gain vs curve at its flow, m"), hp_curve, hp_edge, 1e-12);
        record_abs(&format!("pump {pump} nodal head rise vs curve at its flow, m"), hp_curve, hp_nodes, 1e-11);
        assert!((hp_edge - hp_curve).abs() < 1e-12);
        assert!((hp_nodes - hp_curve).abs() < 1e-11);

        // 3. Exact analytical NPSHa & NPSH margin verification.
        let p_suction_pa = node_by[&suct_id].pressure_pa;
        let expected_npsha =
            (p_suction_pa + ATM_PA - fluid.vapor_pressure_pa) / (fluid.density_kg_m3 * GRAVITY);
        let expected_margin = expected_npsha - curve.npsh_required_m;
        record_abs(
            &format!("pump {pump} NPSHa vs (p_s + p_atm − p_v)/(ρg), m"),
            expected_npsha,
            pump_edge.npsh_available_m.unwrap(),
            1e-12,
        );
        record_abs(
            &format!("pump {pump} NPSH margin vs NPSHa − NPSHr, m"),
            expected_margin,
            pump_edge.npsh_margin_m.unwrap(),
            1e-12,
        );
        assert!((pump_edge.npsh_available_m.unwrap() - expected_npsha).abs() < 1e-12);
        assert!((pump_edge.npsh_margin_m.unwrap() - expected_margin).abs() < 1e-12);
        assert!(expected_margin > 10.0, "Flooded cold-water suction must have healthy NPSH margin");
    }
    assert!(
        (e_pump_a.npsh_available_m.unwrap() - e_pump_b.npsh_available_m.unwrap()).abs() < 1e-12
    );

    // Non-pump edges carry no NPSH values and satisfy exact Darcy–Weisbach + minor-loss energy balance.
    for edge in &net.edges {
        if let EdgeKind::Pipe {
            dn,
            ref schedule,
            roughness_m,
            minor_loss_k,
            ..
        } = edge.kind
        {
            let er = edge_by[&edge.id];
            assert!(er.npsh_available_m.is_none());
            assert!(er.npsh_margin_m.is_none());
            let dims = lookup_pipe(dn, schedule).unwrap();
            let len = net.edge_length(edge).unwrap();
            let (hf_expected, _, _) = exact_pipe_head_loss_m(
                er.flow_m3_s,
                len,
                dims.id_m,
                dims.area_bore_m2,
                roughness_m,
                minor_loss_k,
                &fluid,
            );
            let dh = node_by[&edge.from].total_head_m - node_by[&edge.to].total_head_m;
            record_abs(&format!("manifold P{} head loss vs independent Darcy–Weisbach + K, m", edge.id), hf_expected, er.head_loss_m, 1e-11);
            record_abs(&format!("manifold P{} nodal head drop vs independent Darcy–Weisbach + K, m", edge.id), hf_expected, dh, 1e-11);
            assert!((er.head_loss_m - hf_expected).abs() < 1e-11);
            assert!((dh - hf_expected).abs() < 1e-11);
        }
    }
}

#[test]
fn parallel_pumps_hot_water_detects_negative_npsh_margin_and_warns() {
    let curve = PumpCurve {
        shutoff_head_m: 45.0,
        design_flow_m3_s: 0.04,
        design_head_m: 35.0,
        npsh_required_m: 4.0,
    };
    // 150 C water has Pv = 475.8 kPa, so 8 m open suction head cannot prevent cavitation.
    let hot = Fluid::hot_water_150c();
    let net = build_parallel_pump_manifold(hot.clone(), 8.0, curve);

    let res = solve_hydraulics(&net, &tight_options()).expect("hot water parallel pump solve");
    assert!(res.converged && res.certificate.certified);

    let e_pump_a = res.edges.iter().find(|e| e.edge_id == 3).unwrap();
    let e_pump_b = res.edges.iter().find(|e| e.edge_id == 6).unwrap();
    assert!(e_pump_a.npsh_margin_m.unwrap() < 0.0);
    assert!(e_pump_b.npsh_margin_m.unwrap() < 0.0);
    let cavitation_warnings = res
        .warnings
        .iter()
        .filter(|w| w.contains("cavitation risk"))
        .count();
    assert_eq!(
        cavitation_warnings, 2,
        "Both parallel pumps must report cavitation risk warnings: {:?}",
        res.warnings
    );
}
