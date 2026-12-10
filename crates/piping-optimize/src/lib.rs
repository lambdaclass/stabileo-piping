pub mod clearance;
pub mod coupled;
pub mod manifold;
pub mod nozzle_relief;
pub mod router;
pub mod sizing;
pub mod spans;
pub mod support_milp;
pub mod support_opt;

pub use clearance::{check_clearance, ClearanceReport};
pub use coupled::{
    evaluate_coupled, support_cost_usd, CoupledConstraints, CoupledEvaluation, EvaluationIssue, IssueSeverity,
};
pub use manifold::{
    route_manifold_3d, select_dn_for_flow, BranchSizingSummary, HeaderSegmentSummary,
    ManifoldDestination, ManifoldOptions, ManifoldRequest, ManifoldResult, ManifoldSource,
};
pub use nozzle_relief::{relieve_pump_nozzle_loads, NozzleRelief};
pub use router::{build_routed_network, route_pipe_3d, RouteOptions, RouteRequest, RouteResult};
pub use sizing::{optimize_diameters, size_expansion_loop, OptimizationOutcome};
pub use spans::{long_span_edges, place_supports_for_spans, span_excess, suggested_max_span_m};
pub use support_milp::{optimize_supports_exact, ExactSupportOptions, ExactSupportResult};
pub use support_opt::{
    optimize_supports, SupportChange, SupportOptimization, SupportOptimizationOptions,
};

#[cfg(test)]
mod tests {
    use super::*;
    use piping_ir::{
        validate_network, EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, ObstacleBox,
        OperatingCondition, PipingEdge, PipingNetwork, PipingNode, SupportKind,
    };
    use std::collections::BTreeMap;

    fn base_materials() -> BTreeMap<String, MaterialSpec> {
        let mut materials = BTreeMap::new();
        materials.insert("a106".into(), MaterialSpec::a106_gr_b());
        materials
    }

    fn pipe_edge(id: usize, from: usize, to: usize, dn: u32, insulation_m: f64) -> PipingEdge {
        PipingEdge {
            hydraulic_data: Default::default(),
            id,
            name: Some(format!("P{}", id)),
            from,
            to,
            kind: EdgeKind::Pipe {
                dn,
                schedule: "40".into(),
                roughness_m: 4.5e-5,
                minor_loss_k: 0.0,
                bend_radius_m: None,
                insulation_thickness_m: insulation_m,
                insulation_density_kg_m3: if insulation_m > 0.0 { 120.0 } else { 0.0 },
            },
            material: "a106".into(),
        }
    }

    #[test]
    fn clearance_detects_aabb_margin_insulation_and_pipe_to_pipe() {
        // DN100 Sch 40: OD = 0.1143 m -> radius = 0.05715 m.
        // With 0.025 m insulation -> outer radius = 0.08215 m.
        let mut net = PipingNetwork {
            version: 1,
            name: "clearance-test".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials: base_materials(),
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Ambient".into(),
                temperature_c: 21.0,
                pressure_pa: 300_000.0,
                cycles: 7_000,
            }],
            nodes: vec![
                PipingNode {
                    id: 1,
                    name: Some("R1".into()),
                    position: [0.0, 0.0, 5.0],
                    hydraulic: HydraulicNodeKind::Reservoir { total_head_m: 30.0 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 2,
                    name: Some("J2".into()),
                    position: [10.0, 0.0, 5.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.01 },
                    support: SupportKind::Rest { friction: 0.3 },
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
            ],
            edges: vec![pipe_edge(1, 1, 2, 100, 0.025)],
            stress_data: Default::default(),
            obstacles: vec![ObstacleBox {
                id: "OBS1".into(),
                name: "Column".into(),
                min: [4.0, 0.20, 4.0],
                max: [6.0, 1.0, 6.0],
                margin_m: 0.02,
            }],
        };

        // Expected clearance = 0.20 - 0.08215 - 0.02 = 0.09785 m.
        let rep_ok = check_clearance(&net, 0.05);
        assert_eq!(rep_ok.collision_count, 0);
        assert!(rep_ok.colliding_edges.is_empty());
        assert!((rep_ok.min_clearance_m - 0.09785).abs() < 1e-6);

        let rep_tight = check_clearance(&net, 0.15);
        assert_eq!(rep_tight.collision_count, 1);
        assert_eq!(rep_tight.colliding_edges.len(), 1);
        assert_eq!(rep_tight.colliding_edges[0].0, 1);

        // Move obstacle so pipe pierces it -> negative clearance.
        net.obstacles[0].min = [4.0, -0.5, 4.0];
        let rep_hit = check_clearance(&net, 0.05);
        assert_eq!(rep_hit.collision_count, 1);
        assert!((rep_hit.min_clearance_m - (-0.10215)).abs() < 1e-6);

        // Non-adjacent pipe-to-pipe capsule clearance check:
        // Add a U-return running parallel at y = 0.15 m (uninsulated DN100, r = 0.05715 m).
        // Edge 1 (y=0, r=0.08215) and Edge 3 (y=0.15, r=0.05715) are non-adjacent ->
        // clearance = 0.15 - 0.08215 - 0.05715 = 0.01070 m.
        net.obstacles.clear();
        net.nodes.push(PipingNode {
            id: 3,
            name: Some("J3".into()),
            position: [10.0, 0.15, 5.0],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support: SupportKind::Free,
            imposed_displacement_m: None,
            external_load_kn: None,
        });
        net.nodes.push(PipingNode {
            id: 4,
            name: Some("J4".into()),
            position: [0.0, 0.15, 5.0],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support: SupportKind::Free,
            imposed_displacement_m: None,
            external_load_kn: None,
        });
        net.edges.push(pipe_edge(2, 2, 3, 100, 0.0));
        net.edges.push(pipe_edge(3, 3, 4, 100, 0.0));

        let rep_pipes = check_clearance(&net, 0.05);
        assert_eq!(rep_pipes.collision_count, 1);
        assert!((rep_pipes.min_clearance_m - 0.01070).abs() < 1e-6);
    }

    #[test]
    fn place_supports_splits_long_horizontal_span_and_clears_violations() {
        let net = PipingNetwork {
            version: 1,
            name: "long-span-18m".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials: base_materials(),
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Normal".into(),
                temperature_c: 25.0,
                pressure_pa: 500_000.0,
                cycles: 7_000,
            }],
            nodes: vec![
                PipingNode {
                    id: 1,
                    name: Some("R1".into()),
                    position: [0.0, 0.0, 5.0],
                    hydraulic: HydraulicNodeKind::Reservoir { total_head_m: 35.0 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 2,
                    name: Some("J2".into()),
                    position: [18.0, 0.0, 5.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.015 },
                    support: SupportKind::Rest { friction: 0.3 },
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                // Vertical riser should NOT be flagged as a horizontal span violation.
                PipingNode {
                    id: 3,
                    name: Some("J3".into()),
                    position: [18.0, 0.0, 20.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Guide {
                        clearance_m: 0.005,
                        friction: 0.3,
                    },
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
            ],
            edges: vec![pipe_edge(1, 1, 2, 100, 0.0), pipe_edge(2, 2, 3, 100, 0.0)],
            stress_data: Default::default(),
            obstacles: vec![],
        };

        assert_eq!(long_span_edges(&net), vec![1]);

        let (updated, added) = place_supports_for_spans(&net);
        // DN100 water max span = 4.3 m -> ceil(18.0 / 4.3) = 5 sub-edges -> 4 added Rest supports.
        assert_eq!(added, 4);
        assert_eq!(updated.edges.len(), 6);
        assert_eq!(updated.nodes.len(), 7);
        assert!(long_span_edges(&updated).is_empty());
        assert!(validate_network(&updated).is_ok());

        let added_rest_nodes = updated
            .nodes
            .iter()
            .filter(|n| n.id > 3)
            .collect::<Vec<_>>();
        assert_eq!(added_rest_nodes.len(), 4);
        for n in added_rest_nodes {
            assert_eq!(n.hydraulic, HydraulicNodeKind::Junction { demand_m3_s: 0.0 });
            assert_eq!(n.support, SupportKind::Rest { friction: 0.3 });
        }
    }

    #[test]
    fn optimize_diameters_upsizes_undersized_high_velocity_pipe_to_feasible_dn() {
        // Two 4.0 m spans carrying 0.025 m3/s water:
        // At DN50: velocity ~11.6 m/s (>> 3.0 m/s), high head loss, and 4.0 m > 3.0 m max span.
        // At DN125: velocity ~1.94 m/s (<= 3.0 m/s), low head loss, and 4.0 m <= 4.9 m max span.
        let net = PipingNetwork {
            version: 1,
            name: "undersized-dn50".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials: base_materials(),
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Normal".into(),
                temperature_c: 25.0,
                pressure_pa: 400_000.0,
                cycles: 7_000,
            }],
            nodes: vec![
                PipingNode {
                    id: 1,
                    name: Some("R1".into()),
                    position: [0.0, 0.0, 5.0],
                    hydraulic: HydraulicNodeKind::Reservoir { total_head_m: 45.0 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 2,
                    name: Some("S2".into()),
                    position: [4.0, 0.0, 5.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Rest { friction: 0.3 },
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 3,
                    name: Some("J3".into()),
                    position: [8.0, 0.0, 5.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.025 },
                    support: SupportKind::Rest { friction: 0.3 },
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
            ],
            edges: vec![pipe_edge(1, 1, 2, 50, 0.0), pipe_edge(2, 2, 3, 50, 0.0)],
            stress_data: Default::default(),
            obstacles: vec![],
        };

        let constraints = CoupledConstraints::default();
        let base_eval = evaluate_coupled(&net, &constraints).expect("baseline evaluation");
        assert!(!base_eval.feasible);
        assert!(base_eval.max_velocity_m_s > 10.0);

        let outcome = optimize_diameters(&net, &constraints).expect("diameter optimization");
        assert!(outcome.improved);
        assert!(
            outcome.evaluation.feasible,
            "expected feasible solution, got violations: {:?}",
            outcome.evaluation.violations
        );
        assert!(outcome.evaluation.max_velocity_m_s <= constraints.max_velocity_m_s);
        assert!(outcome.evaluation.stress.max_ratio <= constraints.max_stress_ratio);
        assert!(outcome.evaluation.long_span_edges.is_empty());

        for e in &outcome.network.edges {
            if let EdgeKind::Pipe { dn, .. } = e.kind {
                assert!(dn >= 125, "expected DN >= 125 for 0.025 m3/s, got DN{}", dn);
            }
        }
    }

    #[test]
    fn size_expansion_loop_reduces_hot_anchored_thermal_stress_below_limit() {
        // Hot 12 m anchored straight DN100 run at 250 C -> high restrained thermal stress (SE > 1.0).
        let net = PipingNetwork {
            version: 1,
            name: "hot-anchored-run".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::hot_water_150c(),
            materials: base_materials(),
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Hot".into(),
                temperature_c: 250.0,
                pressure_pa: 1_000_000.0,
                cycles: 7_000,
            }],
            nodes: vec![
                PipingNode {
                    id: 1,
                    name: Some("ANC1".into()),
                    position: [0.0, 0.0, 5.0],
                    hydraulic: HydraulicNodeKind::Reservoir { total_head_m: 120.0 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 2,
                    name: Some("ANC2".into()),
                    position: [12.0, 0.0, 5.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.01 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
            ],
            edges: vec![pipe_edge(1, 1, 2, 100, 0.0)],
            stress_data: Default::default(),
            obstacles: vec![],
        };

        let constraints = CoupledConstraints::default();

        // Non-perpendicular side vector must be rejected.
        assert!(size_expansion_loop(&net, 1, [1.0, 0.0, 0.0], &constraints).is_err());

        let base_eval = evaluate_coupled(&net, &constraints).expect("baseline evaluation");
        assert!(
            base_eval.stress.max_se_ratio > 1.0,
            "expected hot anchored straight run to exceed SE=1.0, got {:.3}",
            base_eval.stress.max_se_ratio
        );

        let outcome =
            size_expansion_loop(&net, 1, [0.0, 1.0, 0.0], &constraints).expect("loop sizing");
        assert!(outcome.improved);
        assert!(
            outcome.evaluation.stress.max_se_ratio <= 0.90,
            "expected max_se_ratio <= 0.90, got {:.3}",
            outcome.evaluation.stress.max_se_ratio
        );
        assert!(
            outcome.evaluation.stress.max_ratio <= 0.90,
            "expected max_ratio <= 0.90, got {:.3}",
            outcome.evaluation.stress.max_ratio
        );
        assert_eq!(outcome.evaluation.clearance.collision_count, 0);
        assert_eq!(outcome.network.nodes.len(), net.nodes.len() + 4);
        assert_eq!(outcome.network.edges.len(), net.edges.len() + 4);
        assert!(validate_network(&outcome.network).is_ok());

        // Verify 4 long-radius (B16.9, 1.5 * NPS) elbows were inserted at the loop corners.
        let bend_count = outcome
            .network
            .edges
            .iter()
            .filter(|e| matches!(e.kind, EdgeKind::Pipe { bend_radius_m: Some(_), .. }))
            .count();
        assert_eq!(bend_count, 4);
    }
}
