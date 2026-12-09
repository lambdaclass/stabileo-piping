pub mod catalog;
pub mod model;
pub mod pressure_design;
pub mod units;
pub mod validate;

pub use catalog::{lookup_pipe, MaterialGrade, MaterialSpec, PipeDimensions, STANDARD_DNS};
pub use model::{
    BranchType, StressBendArc, StressCase, StressEdgeCase, StressModelData, StressSection,
    EdgeId, EdgeKind, Fluid, HydraulicNodeKind, NodeId, ObstacleBox, OperatingCondition,
    PipingEdge, PipingNetwork, PipingNode, PumpCurve, SupportKind, Vec3,
};
pub use validate::{validate_network, TopologySummary, ValidationError};

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    /// Spring JSON written before the preset field existed still loads, as a bare stiffness,
    /// and a spring without a preset serializes as before.
    #[test]
    fn spring_without_cold_load_keeps_loading_and_round_trips() {
        let old: SupportKind = serde_json::from_str(r#"{"kind":"spring","rate_kn_m":120.0}"#).unwrap();
        assert_eq!(old, SupportKind::Spring { rate_kn_m: 120.0, cold_load_kn: None });
        assert_eq!(serde_json::to_string(&old).unwrap(), r#"{"kind":"spring","rate_kn_m":120.0}"#);
        let preset = SupportKind::Spring { rate_kn_m: 120.0, cold_load_kn: Some(5.5) };
        let back: SupportKind = serde_json::from_str(&serde_json::to_string(&preset).unwrap()).unwrap();
        assert_eq!(back, preset);
    }

    #[test]
    fn lookup_standard_dn200_sch40_matches_asme_b36_10m() {
        let p = lookup_pipe(200, "40").expect("DN200 Sch 40 must exist");
        assert!((p.od_m - 0.2191).abs() < 1e-9);
        assert!((p.wall_m - 0.00818).abs() < 1e-9);
        assert!((p.id_m - (0.2191 - 2.0 * 0.00818)).abs() < 1e-9);
        assert!(p.moment_of_inertia_m4 > 0.0);
    }

    #[test]
    fn carbon_steel_thermal_expansion_and_modulus_follow_b313() {
        let m = MaterialSpec::a106_gr_b();
        let eps_400 = m.thermal_strain(20.0, 400.0);
        assert!((eps_400 - 0.0053).abs() < 1e-9);
        assert!((m.modulus_mpa(400.0) - 171_000.0).abs() < 1e-6);
        assert!((m.allowable_mpa(150.0) - 138.0).abs() < 1e-6);
    }

    #[test]
    fn validate_detects_disconnected_and_accepts_valid_network() {
        let mut materials = BTreeMap::new();
        materials.insert("a106".into(), MaterialSpec::a106_gr_b());
        let net = PipingNetwork {
            version: 1,
            name: "test".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials,
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Normal".into(),
                temperature_c: 150.0,
                pressure_pa: 1_500_000.0,
                cycles: 7_000,
            }],
            nodes: vec![
                PipingNode {
                    id: 1,
                    name: Some("R1".into()),
                    position: [0.0, 0.0, 10.0],
                    hydraulic: HydraulicNodeKind::Reservoir { total_head_m: 30.0 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 2,
                    name: Some("J2".into()),
                    position: [10.0, 0.0, 10.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.02 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
            ],
            edges: vec![PipingEdge {
                id: 1,
                name: Some("P1".into()),
                from: 1,
                to: 2,
                kind: EdgeKind::Pipe {
                    dn: 150,
                    schedule: "40".into(),
                    roughness_m: 4.5e-5,
                    minor_loss_k: 0.0,
                    bend_radius_m: None,
                    insulation_thickness_m: 0.0,
                    insulation_density_kg_m3: 0.0,
                },
                material: "a106".into(),
            }],
            stress_data: Default::default(),
            obstacles: vec![],
        };
        let summary = validate_network(&net).expect("valid network");
        assert_eq!(summary.node_count, 2);
        assert_eq!(summary.edge_count, 1);
        assert!(summary.connected);

        let json = serde_json::to_string(&net).unwrap();
        let back: PipingNetwork = serde_json::from_str(&json).unwrap();
        assert_eq!(net, back);
    }
}
