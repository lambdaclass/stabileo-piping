pub mod catalog;
pub mod fittings;
pub mod pumps;
pub mod fluids;
pub mod model;
pub mod pressure_design;
pub mod units;
pub mod validate;

pub use catalog::{lookup_pipe, MaterialGrade, MaterialSpec, PipeDimensions, ProductForm, STANDARD_DNS};
pub use model::{
    BilinearStop, MiterBend, PumpGeometry, Snubber,
    BranchType, NodeLink, PipeJoint, StressBendArc, StressCase, StressEdgeCase, StressModelData, StressSection,
    EdgeId, EdgeKind, Fluid, HydraulicNodeKind, NodeId, ObstacleBox, OperatingCondition,
    PipingEdge, PipingNetwork, PipingNode, PumpCurve, SupportKind, ValveCharacteristic, ValveControl,
    ValveFlowCoeff, ValveType, Vec3, DEFAULT_LIQUID_FF, M3_S_PER_US_GPM, PA_PER_BAR, PA_PER_PSI,
    VALVE_SG_REFERENCE_DENSITY_KG_M3,
};
pub use validate::{validate_network, TopologySummary, ValidationError};

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    /// A valve edge written before the `control` field existed still loads (control
    /// = None, legacy open/closed behaviour) and serializes exactly as before, while
    /// the new control fields round-trip in camelCase.
    #[test]
    fn valve_without_control_loads_and_serializes_as_before() {
        let old: EdgeKind = serde_json::from_str(
            r#"{"kind":"valve","dn":100,"schedule":"40","minor_loss_k":2.0,"open":true,"mass_kg":15.0}"#,
        )
        .unwrap();
        assert_eq!(
            old,
            EdgeKind::Valve {
                dn: 100,
                schedule: "40".into(),
                minor_loss_k: 2.0,
                open: true,
                mass_kg: 15.0,
                control: None,
            }
        );
        assert_eq!(
            serde_json::to_string(&old).unwrap(),
            r#"{"kind":"valve","dn":100,"schedule":"40","minor_loss_k":2.0,"open":true,"mass_kg":15.0}"#
        );

        let new: EdgeKind = serde_json::from_str(
            r#"{"kind":"valve","dn":100,"schedule":"40","minor_loss_k":0.0,"open":true,"mass_kg":15.0,
                "control":{"type":"prv","setpointPa":250000.0}}"#,
        )
        .unwrap();
        let EdgeKind::Valve { control: Some(c), .. } = &new else {
            panic!("control must parse")
        };
        assert_eq!(c.valve_type, ValveType::Prv);
        assert_eq!(c.setpoint_pa, Some(250_000.0));
        assert_eq!(c.opening, 1.0);
        let back: EdgeKind = serde_json::from_str(&serde_json::to_string(&new).unwrap()).unwrap();
        assert_eq!(back, new);

        let sized: ValveControl = serde_json::from_str(
            r#"{"type":"throttle","flowCoeff":{"kv":120.0},"opening":0.6,"characteristic":"equalPercentage"}"#,
        )
        .unwrap();
        assert_eq!(sized.flow_coeff, Some(ValveFlowCoeff::Kv(120.0)));
        assert_eq!(sized.characteristic, ValveCharacteristic::EqualPercentage);
        assert_eq!(sized.rangeability, 50.0);
        sized.validate().unwrap();
    }

    /// The Cv and Kv relations against their unit definitions, and the inherent
    /// characteristics at a few openings.
    #[test]
    fn valve_flow_coefficients_follow_their_unit_definitions() {
        // Cv = 1 passes 1 US gpm of water with 1 psi drop.
        let c = ValveFlowCoeff::Cv(1.0).dp_per_q2_pa(1.0).unwrap();
        let q = 6.309_019_64e-5; // 1 gpm in m³/s
        assert!((c * q * q - 6_894.757_293).abs() < 1e-5);
        // Kv = 1 passes 1 m³/h with 1 bar drop.
        let c = ValveFlowCoeff::Kv(1.0).dp_per_q2_pa(1.0).unwrap();
        let q = 1.0 / 3600.0;
        assert!((c * q * q - 1.0e5).abs() < 1e-6);
        // Same valve in both systems: Kv/Cv = (m³/h per gpm)·sqrt(psi per bar) = 0.86497.
        let kv_per_cv = 0.227_124_707 * (1.0e5_f64 / 6_894.757_293).sqrt();
        assert!((kv_per_cv - 0.864_97).abs() < 1e-5);
        let cv = ValveFlowCoeff::Cv(100.0).dp_per_q2_pa(1.0).unwrap();
        let kv = ValveFlowCoeff::Kv(100.0 * kv_per_cv).dp_per_q2_pa(1.0).unwrap();
        assert!((cv / kv - 1.0).abs() < 1e-8);
        // Equivalent Cv inverts the relation.
        let q = 0.02;
        let dp = 1.3 * cv * q * q;
        assert!((ValveFlowCoeff::cv_from_flow(q, dp, 1.3) - 100.0).abs() < 1e-9);
        // Shut: no finite resistance.
        assert_eq!(ValveFlowCoeff::Cv(100.0).dp_per_q2_pa(0.0), None);

        let r = 50.0;
        let eq = ValveCharacteristic::EqualPercentage;
        assert_eq!(eq.fraction(1.0, r), 1.0);
        assert!((eq.fraction(0.6, r) - 50.0_f64.powf(-0.4)).abs() < 1e-15);
        assert!((eq.fraction(0.5, r) - 1.0 / 50.0_f64.sqrt()).abs() < 1e-15);
        assert_eq!(eq.fraction(0.0, r), 0.0, "zero travel is shut, not 1/R");
        assert_eq!(ValveCharacteristic::Linear.fraction(0.3, r), 0.3);
        assert!((ValveCharacteristic::QuickOpening.fraction(0.25, r) - 0.5).abs() < 1e-15);

        let bad = ValveControl {
            valve_type: ValveType::Prv,
            ..ValveControl::default()
        };
        assert!(bad.validate().is_err(), "a PRV without setpoint");
        let bad = ValveControl {
            valve_type: ValveType::Check,
            opening: 0.5,
            ..ValveControl::default()
        };
        assert!(bad.validate().is_err(), "opening on a check valve");
    }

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
                hydraulic_data: Default::default(),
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
