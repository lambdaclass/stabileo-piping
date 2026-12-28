//! Steady-state pipe network hydraulics solver (`piping-hydraulics`).
//!
//! Implements C1-continuous Darcy–Weisbach friction (laminar, Hermite transition,
//! and exact Colebrook–White turbulent), the Todini–Pilati Global Gradient
//! Algorithm (GGA) backed by `dedaliano_engine::linalg`, and independent
//! post-solve mass and energy balance certification, plus water hammer transients by
//! the method of characteristics (`surge`).

pub mod certificate;
pub mod friction;
mod process;
pub mod gga;
pub mod multiphase;
pub mod surge;

pub use certificate::HydraulicCertificate;
pub use friction::darcy_friction_factor;
pub use surge::{
    analyze_surge, korteweg_wave_speed, CavityModel, CavitySummary, DemandModel, PipeRestraint, PumpInertia, PumpRundownResult, SizedAirValve, SizedAirValveResult, SurgeEvent, SurgeOptions, SurgeResult,
};
pub use gga::{
    solve_hydraulics, EdgeHydraulicResult, HydraulicOptions, HydraulicResult, NodeHydraulicResult,
    ParabolicPumpPoint, PumpOperatingPoint, ValveEdgeResult, ValveStatus,
};
pub use process::{freeze_surge_liquid, EdgeFluidState};



#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::f64::consts::PI;

    use piping_ir::units::{ATM_PA, GRAVITY};
    use piping_ir::{
        lookup_pipe, EdgeId, EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, NodeId,
        PipingEdge, PipingNetwork, PipingNode, PumpCurve, SupportKind,
    };

    use super::*;

    fn make_node(id: NodeId, pos: [f64; 3], hydraulic: HydraulicNodeKind) -> PipingNode {
        PipingNode {
            id,
            name: Some(format!("N{}", id)),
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
            name: Some(format!("P{}", id)),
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

    fn make_network(name: &str, nodes: Vec<PipingNode>, edges: Vec<PipingEdge>) -> PipingNetwork {
        let mut materials = BTreeMap::new();
        materials.insert("a106".into(), MaterialSpec::a106_gr_b());
        PipingNetwork {
            version: 1,
            name: name.into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials,
            conditions: Vec::new(),
            nodes,
            edges,
            stress_data: Default::default(),
            obstacles: Vec::new(),
        }
    }

    #[test]
    fn darcy_friction_laminar_transition_and_colebrook_white() {
        // Laminar exact 64 / Re and clamp at Re = 1
        assert!((darcy_friction_factor(500.0, 1e-4) - 64.0 / 500.0).abs() < 1e-14);
        assert!((darcy_friction_factor(1500.0, 1e-3) - 64.0 / 1500.0).abs() < 1e-14);
        assert!((darcy_friction_factor(0.25, 1e-4) - 64.0).abs() < 1e-14);

        // Turbulent Colebrook–White residual < 1e-12 across smooth and rough pipes
        for &re in &[4_001.0, 1.0e4, 1.0e5, 1.0e6, 1.0e7] {
            for &eps_d in &[0.0, 1.0e-5, 1.0e-4, 1.0e-3, 1.0e-2] {
                let f = darcy_friction_factor(re, eps_d);
                assert!(f > 0.0 && f.is_finite());
                let lhs = 1.0 / f.sqrt();
                let rhs = -2.0 * (eps_d / 3.7 + 2.51 / (re * f.sqrt())).log10();
                assert!(
                    (lhs - rhs).abs() < 1e-12,
                    "Colebrook residual too large for Re={}, eps/D={}: |{} - {}|",
                    re,
                    eps_d,
                    lhs,
                    rhs
                );
            }
        }

        // C1 continuity across transition boundaries Re = 2100 and Re = 4000
        let eps_d = 3.0e-4;
        let h = 1e-3;
        for &re_b in &[2100.0, 4000.0] {
            let f_minus = darcy_friction_factor(re_b - h, eps_d);
            let f_at = darcy_friction_factor(re_b, eps_d);
            let f_plus = darcy_friction_factor(re_b + h, eps_d);
            let slope_left = (f_at - f_minus) / h;
            let slope_right = (f_plus - f_at) / h;
            assert!(
                (f_plus - f_minus).abs() < 1e-6,
                "C0 discontinuity at Re={}",
                re_b
            );
            assert!(
                (slope_left - slope_right).abs() < 1e-7,
                "C1 discontinuity at Re={}: left={} right={}",
                re_b,
                slope_left,
                slope_right
            );
        }
    }

    #[test]
    fn analytical_single_pipe_laminar_and_turbulent() {
        let opts = HydraulicOptions::default();

        // 1) Laminar pipe: DN100 Sch 40, L = 100 m, Q = 1e-4 m3/s (Re ~ 1240 < 2100)
        let q_lam = 1.0e-4;
        let h_res_lam = 10.0;
        let net_lam = make_network(
            "single-laminar",
            vec![
                make_node(1, [0.0, 0.0, 0.0], HydraulicNodeKind::Reservoir { total_head_m: h_res_lam }),
                make_node(2, [100.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: q_lam }),
            ],
            vec![make_pipe(1, 1, 2, 100, 4.5e-5, 0.0)],
        );

        let res_lam = solve_hydraulics(&net_lam, &opts).expect("laminar solve must succeed");
        assert!(res_lam.converged);
        assert!(res_lam.certificate.certified);

        let dims_lam = lookup_pipe(100, "40").unwrap();
        let rho = net_lam.fluid.density_kg_m3;
        let mu = net_lam.fluid.dynamic_viscosity_pa_s;
        let hf_hagen_poiseuille =
            (128.0 * mu * 100.0 * q_lam) / (PI * rho * GRAVITY * dims_lam.id_m.powi(4));

        let e_lam = &res_lam.edges[0];
        let n2_lam = &res_lam.nodes[1];
        assert!(e_lam.reynolds < 2100.0);
        assert!((e_lam.flow_m3_s - q_lam).abs() < 1e-12);
        assert!((e_lam.friction_factor - 64.0 / e_lam.reynolds).abs() < 1e-12);
        assert!((e_lam.head_loss_m - hf_hagen_poiseuille).abs() < 1e-10);
        assert!((n2_lam.total_head_m - (h_res_lam - hf_hagen_poiseuille)).abs() < 1e-10);

        // 2) Turbulent pipe: DN150 Sch 40, L = 100 m, K = 1.5, Q = 0.04 m3/s (Re > 3e5)
        let q_turb = 0.04;
        let h_res_turb = 50.0;
        let k_minor = 1.5;
        let roughness = 4.5e-5;
        let net_turb = make_network(
            "single-turbulent",
            vec![
                make_node(1, [0.0, 0.0, 0.0], HydraulicNodeKind::Reservoir { total_head_m: h_res_turb }),
                make_node(2, [100.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: q_turb }),
            ],
            vec![make_pipe(1, 1, 2, 150, roughness, k_minor)],
        );

        let res_turb = solve_hydraulics(&net_turb, &opts).expect("turbulent solve must succeed");
        assert!(res_turb.converged);
        assert!(res_turb.certificate.certified);

        let dims_turb = lookup_pipe(150, "40").unwrap();
        let e_turb = &res_turb.edges[0];
        let n2_turb = &res_turb.nodes[1];
        assert!(e_turb.reynolds > 4000.0);
        assert!((e_turb.flow_m3_s - q_turb).abs() < 1e-12);

        // Independently check Colebrook–White equation on solved friction factor
        let f = e_turb.friction_factor;
        let eps_d = roughness / dims_turb.id_m;
        let cw_res = (1.0 / f.sqrt()
            + 2.0 * (eps_d / 3.7 + 2.51 / (e_turb.reynolds * f.sqrt())).log10())
        .abs();
        assert!(cw_res < 1e-12, "Colebrook–White residual = {}", cw_res);

        let v = q_turb / dims_turb.area_bore_m2;
        let hf_expected = (f * (100.0 / dims_turb.id_m) + k_minor) * (v * v) / (2.0 * GRAVITY);
        assert!((e_turb.head_loss_m - hf_expected).abs() < 1e-10);
        assert!((n2_turb.total_head_m - (h_res_turb - hf_expected)).abs() < 1e-10);
    }

    #[test]
    fn symmetric_two_branch_parallel_loop_splits_flow_fifty_fifty() {
        let total_demand = 0.04;
        let net = make_network(
            "symmetric-parallel-loop",
            vec![
                make_node(1, [0.0, 0.0, 0.0], HydraulicNodeKind::Reservoir { total_head_m: 40.0 }),
                make_node(2, [20.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                make_node(3, [50.0, 10.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                make_node(4, [50.0, -10.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                make_node(5, [80.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: total_demand }),
            ],
            vec![
                make_pipe(1, 1, 2, 150, 4.5e-5, 0.0),
                make_pipe(2, 2, 3, 100, 4.5e-5, 0.5),
                make_pipe(3, 3, 5, 100, 4.5e-5, 0.5),
                make_pipe(4, 2, 4, 100, 4.5e-5, 0.5),
                make_pipe(5, 4, 5, 100, 4.5e-5, 0.5),
            ],
        );

        let opts = HydraulicOptions {
            head_tolerance_m: 1e-11,
            flow_tolerance_m3_s: 1e-12,
            ..HydraulicOptions::default()
        };
        let res = solve_hydraulics(&net, &opts).expect("parallel loop solve must succeed");

        assert!(res.converged);
        assert!(res.certificate.certified);
        assert!(res.certificate.max_mass_residual_m3_s < 1e-10);
        assert!(res.certificate.max_energy_residual_m < 1e-10);
        assert!(res.certificate.global_mass_balance_error_m3_s < 1e-10);

        let q1 = res.edges[0].flow_m3_s;
        let q2 = res.edges[1].flow_m3_s;
        let q3 = res.edges[2].flow_m3_s;
        let q4 = res.edges[3].flow_m3_s;
        let q5 = res.edges[4].flow_m3_s;
        assert!((q1 - total_demand).abs() < 1e-10);
        assert!((q2 - 0.5 * total_demand).abs() < 1e-10);
        assert!((q3 - 0.5 * total_demand).abs() < 1e-10);
        assert!((q4 - 0.5 * total_demand).abs() < 1e-10);
        assert!((q5 - 0.5 * total_demand).abs() < 1e-10);

        let h3 = res.nodes[2].total_head_m;
        let h4 = res.nodes[3].total_head_m;
        assert!((h3 - h4).abs() < 1e-10);
    }

    #[test]
    fn multi_loop_six_node_seven_pipe_epanet_network() {
        let demands = [0.015, 0.010, 0.012, 0.020, 0.018];
        let total_demand: f64 = demands.iter().sum();

        let net = make_network(
            "epanet-6node-7pipe",
            vec![
                make_node(1, [0.0, 0.0, 0.0], HydraulicNodeKind::Reservoir { total_head_m: 60.0 }),
                make_node(2, [100.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: demands[0] }),
                make_node(3, [200.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: demands[1] }),
                make_node(4, [0.0, 100.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: demands[2] }),
                make_node(5, [100.0, 100.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: demands[3] }),
                make_node(6, [200.0, 100.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: demands[4] }),
            ],
            vec![
                make_pipe(1, 1, 2, 200, 4.5e-5, 0.0),
                make_pipe(2, 2, 3, 150, 4.5e-5, 0.0),
                make_pipe(3, 1, 4, 200, 4.5e-5, 0.0),
                make_pipe(4, 2, 5, 150, 4.5e-5, 0.0),
                make_pipe(5, 3, 6, 100, 4.5e-5, 0.0),
                make_pipe(6, 4, 5, 150, 4.5e-5, 0.0),
                make_pipe(7, 5, 6, 100, 4.5e-5, 0.0),
            ],
        );

        let res = solve_hydraulics(&net, &HydraulicOptions::default())
            .expect("multi-loop solve must succeed");

        assert!(res.converged);
        assert!(res.certificate.certified);
        assert_eq!(
            res.certificate.solver_backend,
            "dedaliano_engine::linalg::sparse_cholesky"
        );
        assert!(res.certificate.max_mass_residual_m3_s < 1e-9);
        assert!(res.certificate.global_mass_balance_error_m3_s < 1e-9);
        assert!(res.certificate.max_energy_residual_m < 1e-7);

        // Reservoir net outflow is negative (inflow into network equals sum of demands)
        assert!((-res.nodes[0].net_outflow_m3_s - total_demand).abs() < 1e-9);
        // All junctions should remain pressurized below reservoir head
        for n in &res.nodes[1..] {
            assert!(n.total_head_m < 60.0 && n.pressure_pa > 0.0);
        }
    }

    #[test]
    fn pump_reservoir_elevated_tank_operating_point_and_npsh() {
        let curve = PumpCurve {
            shutoff_head_m: 36.0,
            design_flow_m3_s: 0.03,
            design_head_m: 27.0,
            npsh_required_m: 3.5,
        };
        let h_res = 5.0;
        let tank_elev = 20.0;
        let tank_level = 5.0;
        let h_tank = tank_elev + tank_level; // 25.0 m -> static lift = 20.0 m

        let net = make_network(
            "pump-reservoir-tank",
            vec![
                make_node(1, [0.0, 0.0, 0.0], HydraulicNodeKind::Reservoir { total_head_m: h_res }),
                make_node(2, [10.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                make_node(3, [12.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                make_node(
                    4,
                    [112.0, 0.0, tank_elev],
                    HydraulicNodeKind::Tank {
                        level_m: tank_level,
                        diameter_m: 4.0,
                    },
                ),
            ],
            vec![
                make_pipe(1, 1, 2, 150, 4.5e-5, 0.5),
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 2,
                    name: Some("PUMP1".into()),
                    from: 2,
                    to: 3,
                    kind: EdgeKind::Pump {
                        curve,
                        dn: 150,
                        schedule: "40".into(),
                        suction_dn: None,
                        discharge_dn: None,
                    },
                    material: "a106".into(),
                },
                make_pipe(3, 3, 4, 150, 4.5e-5, 1.5),
            ],
        );

        let res = solve_hydraulics(&net, &HydraulicOptions::default())
            .expect("pump system solve must succeed");

        assert!(res.converged);
        assert!(res.certificate.certified);
        assert!(res.certificate.max_mass_residual_m3_s < 1e-10);
        assert!(res.certificate.max_energy_residual_m < 1e-8);

        let e_suction = &res.edges[0];
        let e_pump = &res.edges[1];
        let e_discharge = &res.edges[2];

        // Series flow continuity
        let q = e_pump.flow_m3_s;
        assert!(q > 0.0);
        assert!((e_suction.flow_m3_s - q).abs() < 1e-10);
        assert!((e_discharge.flow_m3_s - q).abs() < 1e-10);

        // Operating point: H_p(Q) = (H_tank - H_res) + hf_suction(Q) + hf_discharge(Q)
        let hp_solved = -e_pump.head_loss_m;
        let hp_curve = curve.head_gain_m(q);
        let static_plus_losses = (h_tank - h_res) + e_suction.head_loss_m + e_discharge.head_loss_m;
        assert!((hp_solved - hp_curve).abs() < 1e-10);
        assert!((hp_solved - static_plus_losses).abs() < 1e-9);

        // NPSH verification on pump edge, None on pipes
        let suction_node = &res.nodes[1];
        let expected_npsha = (suction_node.pressure_pa + ATM_PA - net.fluid.vapor_pressure_pa)
            / (net.fluid.density_kg_m3 * GRAVITY);
        let expected_margin = expected_npsha - curve.npsh_required_m;
        assert!((e_pump.npsh_available_m.unwrap() - expected_npsha).abs() < 1e-10);
        assert!((e_pump.npsh_margin_m.unwrap() - expected_margin).abs() < 1e-10);
        assert!(e_pump.npsh_margin_m.unwrap() > 0.0);
        assert!(e_suction.npsh_available_m.is_none());
        assert!(e_suction.npsh_margin_m.is_none());
        assert!(e_discharge.npsh_available_m.is_none());
        assert!(e_discharge.npsh_margin_m.is_none());
    }

    #[test]
    fn closed_valve_blocks_branch_flow_and_certifies() {
        let demand = 0.03;
        let net = make_network(
            "valve-closed-branch",
            vec![
                make_node(1, [0.0, 0.0, 0.0], HydraulicNodeKind::Reservoir { total_head_m: 35.0 }),
                make_node(2, [20.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                make_node(3, [40.0, 5.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                make_node(4, [40.0, -5.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                make_node(5, [60.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: demand }),
            ],
            vec![
                make_pipe(1, 1, 2, 150, 4.5e-5, 0.0),
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 2,
                    name: Some("V_OPEN".into()),
                    from: 2,
                    to: 3,
                    kind: EdgeKind::Valve {
                        dn: 100,
                        schedule: "40".into(),
                        minor_loss_k: 2.0,
                        open: true,
                        mass_kg: 15.0,
                        control: None,
                    },
                    material: "a106".into(),
                },
                make_pipe(3, 3, 5, 100, 4.5e-5, 0.0),
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 4,
                    name: Some("V_CLOSED".into()),
                    from: 2,
                    to: 4,
                    kind: EdgeKind::Valve {
                        dn: 100,
                        schedule: "40".into(),
                        minor_loss_k: 2.0,
                        open: false,
                        mass_kg: 15.0,
                        control: None,
                    },
                    material: "a106".into(),
                },
                make_pipe(5, 4, 5, 100, 4.5e-5, 0.0),
            ],
        );

        let res = solve_hydraulics(&net, &HydraulicOptions::default())
            .expect("valve network solve must succeed");
        assert!(res.converged);
        assert!(res.certificate.certified);
        assert!((res.edges[1].flow_m3_s - demand).abs() < 1e-8);
        assert!(res.edges[3].flow_m3_s.abs() < 1e-8);
    }

    fn make_valve(id: EdgeId, from: NodeId, to: NodeId, dn: u32, open: bool) -> PipingEdge {
        PipingEdge {
            hydraulic_data: Default::default(),
            id,
            name: Some(format!("V{}", id)),
            from,
            to,
            kind: EdgeKind::Valve {
                dn,
                schedule: "40".into(),
                minor_loss_k: 2.0,
                open,
                mass_kg: 15.0,
                control: None,
            },
            material: "a106".into(),
        }
    }

    fn make_pump(id: EdgeId, from: NodeId, to: NodeId, curve: PumpCurve) -> PipingEdge {
        PipingEdge {
            hydraulic_data: Default::default(),
            id,
            name: Some(format!("PUMP{}", id)),
            from,
            to,
            kind: EdgeKind::Pump {
                curve,
                dn: 150,
                schedule: "40".into(),
                suction_dn: None,
                discharge_dn: None,
            },
            material: "a106".into(),
        }
    }

    /// Reservoir -> pipe -> closed valve -> junction with a demand. No steady state
    /// exists: the only way to feed the demand is through the closed valve. It used to
    /// converge with 0.01 m3/s through the valve, p ~ -9e13 Pa and `certified: true`.
    #[test]
    fn demand_isolated_behind_closed_valve_is_rejected() {
        let net = make_network(
            "stranded-demand",
            vec![
                make_node(1, [0.0, 0.0, 0.0], HydraulicNodeKind::Reservoir { total_head_m: 30.0 }),
                make_node(2, [50.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                make_node(3, [51.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.01 }),
            ],
            vec![make_pipe(1, 1, 2, 100, 4.5e-5, 0.0), make_valve(2, 2, 3, 100, false)],
        );

        match solve_hydraulics(&net, &HydraulicOptions::default()) {
            Ok(res) => panic!(
                "stranded demand must be rejected; got converged={} certified={} valve q={}",
                res.converged, res.certificate.certified, res.edges[1].flow_m3_s
            ),
            Err(msg) => {
                assert!(msg.contains("closed"), "error should name the cause: {msg}");
                assert!(msg.contains('3'), "error should name the stranded node: {msg}");
            }
        }
    }

    /// A section cut off by closed valves with no demand has no determined head (the
    /// trapped pressure is unknown). It used to fail with an opaque "Singular hydraulic
    /// Schur complement" error; it is now rejected up front, naming the nodes and valves.
    #[test]
    fn zero_demand_section_isolated_by_closed_valve_is_a_clear_error() {
        let net = make_network(
            "isolated-idle-branch",
            vec![
                make_node(1, [0.0, 0.0, 0.0], HydraulicNodeKind::Reservoir { total_head_m: 30.0 }),
                make_node(2, [50.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.02 }),
                make_node(3, [51.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                make_node(4, [90.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
            ],
            vec![
                make_pipe(1, 1, 2, 100, 4.5e-5, 0.0),
                make_valve(2, 2, 3, 100, false),
                make_pipe(3, 3, 4, 100, 4.5e-5, 0.0),
            ],
        );

        let msg = solve_hydraulics(&net, &HydraulicOptions::default())
            .expect_err("an isolated section has no determined head");
        assert!(msg.contains("closed valve"), "{msg}");
        assert!(msg.contains("3, 4"), "error should list the isolated nodes: {msg}");
        assert!(!msg.contains("Singular"), "{msg}");
    }

    /// The certificate must not accept flow through a closed valve, whatever the solver
    /// reports: closed links are checked for |q| ~ 0 instead of being skipped.
    #[test]
    fn certificate_rejects_flow_through_closed_valve() {
        let net = make_network(
            "closed-valve-flow",
            vec![
                make_node(1, [0.0, 0.0, 0.0], HydraulicNodeKind::Reservoir { total_head_m: 30.0 }),
                make_node(2, [1.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.01 }),
            ],
            vec![make_valve(1, 1, 2, 100, false)],
        );
        let nodes = vec![
            NodeHydraulicResult {
                node_id: 1,
                total_head_m: 30.0,
                elevation_m: 0.0,
                pressure_head_m: 30.0,
                pressure_pa: 294_000.0,
                net_outflow_m3_s: -0.01,
            },
            NodeHydraulicResult {
                node_id: 2,
                total_head_m: 30.0 - 1e10,
                elevation_m: 0.0,
                pressure_head_m: 30.0 - 1e10,
                pressure_pa: -9.8e13,
                net_outflow_m3_s: 0.01,
            },
        ];
        let edges = vec![EdgeHydraulicResult {
            edge_id: 1,
            flow_m3_s: 0.01,
            velocity_m_s: 1.2,
            reynolds: 1.0e5,
            friction_factor: 0.0,
            head_loss_m: 1e10,
            npsh_available_m: None,
            npsh_margin_m: None,
            valve: None,
            fluid_state: None,
            isolation_dp_pa: None,
            parabolic_pump: None,
            minor_loss_head_m: None,
            minor_loss_k: None,
            pump: None,
        }];
        let cert = crate::certificate::verify_hydraulics(&net, &nodes, &edges, net.fluid.constant_properties(), true, "test".into());
        assert!(!cert.certified, "flow through a closed valve must not certify");
        assert!((cert.max_closed_link_flow_m3_s - 0.01).abs() < 1e-15);
    }

    /// The certificate checks a valve with control against the status the solver
    /// reports: relabelling an ACTIVE PRV as OPEN (its throttling loss is not the
    /// open-valve loss) or CLOSED (it carries flow) must not certify.
    #[test]
    fn certificate_rejects_a_valve_status_that_does_not_match_the_solution() {
        let prv = piping_ir::ValveControl {
            valve_type: piping_ir::ValveType::Prv,
            setpoint_pa: Some(2.0e5),
            ..Default::default()
        };
        let mut edges = vec![make_valve(1, 1, 2, 100, true), make_valve(2, 2, 3, 100, true)];
        if let EdgeKind::Valve { control, .. } = &mut edges[1].kind {
            *control = Some(prv);
        }
        let net = make_network(
            "prv-status",
            vec![
                make_node(1, [0.0, 0.0, 0.0], HydraulicNodeKind::Reservoir { total_head_m: 60.0 }),
                make_node(2, [1.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                make_node(3, [2.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.01 }),
            ],
            edges,
        );
        let res = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap();
        assert!(res.certificate.certified);
        assert_eq!(res.edges[1].valve.as_ref().unwrap().status, ValveStatus::Active);
        for wrong in [ValveStatus::Open, ValveStatus::Closed] {
            let mut edges = res.edges.clone();
            edges[1].valve.as_mut().unwrap().status = wrong;
            let cert = crate::certificate::verify_hydraulics(&net, &res.nodes, &edges, net.fluid.constant_properties(), true, "test".into());
            assert!(!cert.certified, "{wrong:?} must not certify");
            assert!(!cert.valves[0].passed);
        }
        let mut edges = res.edges.clone();
        edges[1].valve = None;
        let cert = crate::certificate::verify_hydraulics(&net, &res.nodes, &edges, net.fluid.constant_properties(), true, "test".into());
        assert!(!cert.certified, "a control valve without a reported status must not certify");
    }

    /// Reservoir at 5 m -> pump (shutoff 36 m) -> tank at 60 m. The pump cannot lift
    /// 55 m, so as in EPANET it closes (its built-in check valve holds) and carries no
    /// flow. It used to run backwards with a head gain of H0 + r q^2 and certify.
    #[test]
    fn pump_against_head_above_shutoff_closes_like_epanet() {
        let curve = PumpCurve {
            shutoff_head_m: 36.0,
            design_flow_m3_s: 0.03,
            design_head_m: 27.0,
            npsh_required_m: 3.5,
        };
        let net = make_network(
            "pump-xhead",
            vec![
                make_node(1, [0.0, 0.0, 0.0], HydraulicNodeKind::Reservoir { total_head_m: 5.0 }),
                make_node(2, [10.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                make_node(3, [12.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                make_node(
                    4,
                    [112.0, 0.0, 55.0],
                    HydraulicNodeKind::Tank { level_m: 5.0, diameter_m: 4.0 },
                ),
            ],
            vec![
                make_pipe(1, 1, 2, 150, 4.5e-5, 0.5),
                make_pump(2, 2, 3, curve),
                make_pipe(3, 3, 4, 150, 4.5e-5, 1.5),
            ],
        );

        let res = solve_hydraulics(&net, &HydraulicOptions::default()).expect("solve");
        let q = res.edges[1].flow_m3_s;
        assert!(res.converged);
        assert!(q.abs() < 1e-8, "a pump that cannot deliver the head must carry no flow, got {q}");
        assert!(res.certificate.certified);
        let point = res.edges[1].parabolic_pump.as_ref().unwrap();
        assert!(point.closed);
        assert_eq!(point.head_m, None);
        // Heads on both sides are the fixed heads they are connected to.
        assert!((res.nodes[1].total_head_m - 5.0).abs() < 1e-6);
        assert!((res.nodes[2].total_head_m - 60.0).abs() < 1e-6);
        assert!(
            res.warnings.iter().any(|w| w.contains("Pump edge 2") && w.contains("closed")),
            "missing closed-pump warning: {:?}",
            res.warnings
        );
    }

    /// The closed pump must reopen once the downstream head drops below shutoff, so a
    /// pump that is needed is not left shut. Same network, tank at 25 m.
    #[test]
    fn pump_with_reachable_head_stays_open() {
        let curve = PumpCurve {
            shutoff_head_m: 36.0,
            design_flow_m3_s: 0.03,
            design_head_m: 27.0,
            npsh_required_m: 3.5,
        };
        let net = make_network(
            "pump-open",
            vec![
                make_node(1, [0.0, 0.0, 0.0], HydraulicNodeKind::Reservoir { total_head_m: 5.0 }),
                make_node(2, [10.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                make_node(3, [12.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                make_node(
                    4,
                    [112.0, 0.0, 20.0],
                    HydraulicNodeKind::Tank { level_m: 5.0, diameter_m: 4.0 },
                ),
            ],
            vec![
                make_pipe(1, 1, 2, 150, 4.5e-5, 0.5),
                make_pump(2, 2, 3, curve),
                make_pipe(3, 3, 4, 150, 4.5e-5, 1.5),
            ],
        );
        let res = solve_hydraulics(&net, &HydraulicOptions::default()).expect("solve");
        assert!(res.converged && res.certificate.certified);
        assert!(res.edges[1].flow_m3_s > 0.0);
        assert!(!res.warnings.iter().any(|w| w.contains("closed")));
    }

    /// When a higher fixed head takes over the pump discharge, the pump must shut
    /// (EPANET XHEAD) instead of running backwards, and reopen when it is needed again.
    #[test]
    fn pump_shuts_when_a_higher_head_takes_over_its_discharge() {
        let curve = PumpCurve {
            shutoff_head_m: 36.0,
            design_flow_m3_s: 0.03,
            design_head_m: 27.0,
            npsh_required_m: 3.5,
        };
        let build = |tank_valve_open: bool| {
            make_network(
                "pump-takeover",
                vec![
                    make_node(1, [0.0, 0.0, 0.0], HydraulicNodeKind::Reservoir { total_head_m: 5.0 }),
                    make_node(2, [10.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                    make_node(3, [12.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                    make_node(
                        4,
                        [13.0, 0.0, 55.0],
                        HydraulicNodeKind::Tank { level_m: 5.0, diameter_m: 4.0 },
                    ),
                    make_node(6, [12.0, 50.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.01 }),
                ],
                vec![
                    make_pipe(1, 1, 2, 150, 4.5e-5, 0.5),
                    make_pump(2, 2, 3, curve),
                    make_valve(3, 3, 4, 100, tank_valve_open),
                    make_pipe(4, 3, 6, 100, 4.5e-5, 0.0),
                ],
            )
        };

        // Tank valved off: the pump is the only feed and delivers the demand.
        let res = solve_hydraulics(&build(false), &HydraulicOptions::default()).expect("solve");
        assert!(res.converged && res.certificate.certified);
        assert!((res.edges[1].flow_m3_s - 0.01).abs() < 1e-8);

        // Tank valve open: the 60 m tank sets the discharge head, above shutoff, so the
        // pump shuts and the demand is fed back from the tank through the valve.
        let res = solve_hydraulics(&build(true), &HydraulicOptions::default()).expect("solve");
        assert!(res.converged && res.certificate.certified);
        assert!(
            res.edges[1].flow_m3_s.abs() < 1e-8,
            "pump must shut, got q = {}",
            res.edges[1].flow_m3_s
        );
        assert!((res.edges[2].flow_m3_s + 0.01).abs() < 1e-8);
    }

    /// The certificate checks the pump's check-valve law independently: reverse flow
    /// through a pump is never a valid steady state.
    #[test]
    fn certificate_rejects_reverse_flow_through_pump() {
        let curve = PumpCurve {
            shutoff_head_m: 36.0,
            design_flow_m3_s: 0.03,
            design_head_m: 27.0,
            npsh_required_m: 3.5,
        };
        let net = make_network(
            "pump-reverse",
            vec![
                make_node(1, [0.0, 0.0, 0.0], HydraulicNodeKind::Reservoir { total_head_m: 5.0 }),
                make_node(2, [1.0, 0.0, 0.0], HydraulicNodeKind::Reservoir { total_head_m: 60.0 }),
            ],
            vec![make_pump(1, 1, 2, curve)],
        );
        // Old solver answer: r|q|q - H0 = h_from - h_to = -55 m -> q = -sqrt(19/r) < 0.
        let r = curve.resistance_coeff();
        let q = -(19.0_f64 / r).sqrt();
        let nodes = vec![
            NodeHydraulicResult {
                node_id: 1,
                total_head_m: 5.0,
                elevation_m: 0.0,
                pressure_head_m: 5.0,
                pressure_pa: 49_000.0,
                net_outflow_m3_s: -q,
            },
            NodeHydraulicResult {
                node_id: 2,
                total_head_m: 60.0,
                elevation_m: 0.0,
                pressure_head_m: 60.0,
                pressure_pa: 588_000.0,
                net_outflow_m3_s: q,
            },
        ];
        let edges = vec![EdgeHydraulicResult {
            edge_id: 1,
            flow_m3_s: q,
            velocity_m_s: 0.0,
            reynolds: 0.0,
            friction_factor: 0.0,
            head_loss_m: -55.0,
            npsh_available_m: None,
            npsh_margin_m: None,
            valve: None,
            fluid_state: None,
            isolation_dp_pa: None,
            parabolic_pump: None,
            minor_loss_head_m: None,
            minor_loss_k: None,
            pump: None,
        }];
        let cert = crate::certificate::verify_hydraulics(&net, &nodes, &edges, net.fluid.constant_properties(), true, "test".into());
        assert!(!cert.certified, "reverse flow through a pump must not certify");
        assert!((cert.max_closed_link_flow_m3_s + q).abs() < 1e-12);
    }
}
