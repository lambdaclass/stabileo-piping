use std::collections::BTreeMap;

use piping_ir::{
    EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, ObstacleBox, OperatingCondition, PipingEdge,
    PipingNetwork, PipingNode, PumpCurve, SupportKind,
};

const STEEL_ROUGHNESS_M: f64 = 4.5e-5;
const DN150_LR_BEND_M: f64 = 0.2525; // 1.5 * 0.1683 m (DN150 long-radius elbow)

/// Realistic 2-pump hot-water transfer line from a pressurized deaerator to an
/// elevated separator (DN150 Sch 40 A106 Gr. B, 150 °C, 1.5 MPa).
///
/// Demonstrates coupled hydraulic behavior (parallel pump curves, elevation rise,
/// NPSH margin, valve/elbow minor losses) alongside ASME B31.3 thermal expansion
/// across 90° B31J long-radius bends, anchors/rests/guides, and an obstacle box.
pub fn pump_to_vessel_example() -> PipingNetwork {
    let mut materials = BTreeMap::new();
    materials.insert("a106".into(), MaterialSpec::a106_gr_b());

    let pump_curve = PumpCurve {
        shutoff_head_m: 110.0,
        design_flow_m3_s: 0.025,
        design_head_m: 85.0,
        npsh_required_m: 4.5,
    };

    let pipe = |dn: u32, minor_loss_k: f64, bend_radius_m: Option<f64>| EdgeKind::Pipe {
        dn,
        schedule: "40".into(),
        roughness_m: STEEL_ROUGHNESS_M,
        minor_loss_k,
        bend_radius_m,
        insulation_thickness_m: 0.05,
        insulation_density_kg_m3: 120.0,
    };

    let nodes = vec![
        // Pressurized deaerator feed nozzle (~7.0 barg + 4.0 m elevation => 82.0 m total head).
        PipingNode {
            id: 1,
            name: Some("DEAERATOR_OUT".into()),
            position: [0.0, 0.0, 4.0],
            hydraulic: HydraulicNodeKind::Reservoir { total_head_m: 82.0 },
            support: SupportKind::Anchor,
            imposed_displacement_m: None,
            external_load_kn: None,
        },
        // Free 90° long-radius elbow at base of suction drop
        PipingNode {
            id: 2,
            name: Some("SUCT_DROP".into()),
            position: [0.0, 0.0, 1.0],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support: SupportKind::Free,
            imposed_displacement_m: None,
            external_load_kn: None,
        },
        PipingNode {
            id: 3,
            name: Some("SUCT_HDR".into()),
            position: [3.5, 0.0, 1.0],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support: SupportKind::Rest { friction: 0.3 },
            imposed_displacement_m: None,
            external_load_kn: None,
        },
        // Parallel Pump A branch
        PipingNode {
            id: 4,
            name: Some("PUMP_A_SUC".into()),
            position: [3.5, -2.5, 1.0],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support: SupportKind::Rest { friction: 0.3 },
            imposed_displacement_m: None,
            external_load_kn: None,
        },
        PipingNode {
            id: 5,
            name: Some("PUMP_A_DIS".into()),
            position: [5.0, -2.5, 1.0],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support: SupportKind::Anchor,
            imposed_displacement_m: None,
            external_load_kn: None,
        },
        // Parallel Pump B branch
        PipingNode {
            id: 6,
            name: Some("PUMP_B_SUC".into()),
            position: [3.5, 2.5, 1.0],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support: SupportKind::Rest { friction: 0.3 },
            imposed_displacement_m: None,
            external_load_kn: None,
        },
        PipingNode {
            id: 7,
            name: Some("PUMP_B_DIS".into()),
            position: [5.0, 2.5, 1.0],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support: SupportKind::Anchor,
            imposed_displacement_m: None,
            external_load_kn: None,
        },
        // Free 90° discharge elbows into pipe-rack elevation (z = 3.2 m)
        PipingNode {
            id: 8,
            name: Some("DIS_A_ELBOW".into()),
            position: [5.0, -2.5, 3.2],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support: SupportKind::Free,
            imposed_displacement_m: None,
            external_load_kn: None,
        },
        PipingNode {
            id: 9,
            name: Some("DIS_B_ELBOW".into()),
            position: [5.0, 2.5, 3.2],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support: SupportKind::Free,
            imposed_displacement_m: None,
            external_load_kn: None,
        },
        PipingNode {
            id: 10,
            name: Some("DIS_HDR".into()),
            position: [5.0, 0.0, 3.2],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support: SupportKind::Rest { friction: 0.3 },
            imposed_displacement_m: None,
            external_load_kn: None,
        },
        PipingNode {
            id: 11,
            name: Some("VALVE_OUT".into()),
            position: [7.0, 0.0, 3.2],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support: SupportKind::Rest { friction: 0.3 },
            imposed_displacement_m: None,
            external_load_kn: None,
        },
        PipingNode {
            id: 12,
            name: Some("RACK_MID".into()),
            position: [11.5, 0.0, 3.2],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support: SupportKind::Guide {
                clearance_m: 0.005,
                friction: 0.3,
            },
            imposed_displacement_m: None,
            external_load_kn: None,
        },
        // Free 90° elbow turning onto lateral thermal expansion leg
        PipingNode {
            id: 13,
            name: Some("RACK_TURN".into()),
            position: [16.0, 0.0, 3.2],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support: SupportKind::Free,
            imposed_displacement_m: None,
            external_load_kn: None,
        },
        // Intermediate rest support along lateral expansion leg (2.5 m spans)
        PipingNode {
            id: 14,
            name: Some("EXP_MID".into()),
            position: [16.0, 2.5, 3.2],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support: SupportKind::Rest { friction: 0.3 },
            imposed_displacement_m: None,
            external_load_kn: None,
        },
        // Free 90° elbow at bottom of vertical separator riser
        PipingNode {
            id: 15,
            name: Some("RISER_BOT".into()),
            position: [16.0, 5.0, 3.2],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support: SupportKind::Free,
            imposed_displacement_m: None,
            external_load_kn: None,
        },
        // Free 90° elbow at top of vertical separator riser (z = 7.0 m)
        PipingNode {
            id: 16,
            name: Some("RISER_TOP".into()),
            position: [16.0, 5.0, 7.0],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support: SupportKind::Free,
            imposed_displacement_m: None,
            external_load_kn: None,
        },
        // Elevated separator inlet nozzle
        PipingNode {
            id: 17,
            name: Some("SEP_INLET".into()),
            position: [20.0, 5.0, 7.0],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.044 },
            support: SupportKind::Anchor,
            imposed_displacement_m: None,
            external_load_kn: None,
        },
    ];

    let edges = vec![
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 1,
            name: Some("SUCT_VERTICAL".into()),
            from: 1,
            to: 2,
            kind: pipe(150, 0.5, Some(DN150_LR_BEND_M)),
            material: "a106".into(),
        },
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 2,
            name: Some("SUCT_MAIN".into()),
            from: 2,
            to: 3,
            kind: pipe(150, 0.3, None),
            material: "a106".into(),
        },
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 3,
            name: Some("SUCT_BRANCH_A".into()),
            from: 3,
            to: 4,
            kind: pipe(150, 0.4, None),
            material: "a106".into(),
        },
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 4,
            name: Some("PUMP_A".into()),
            from: 4,
            to: 5,
            kind: EdgeKind::Pump {
                curve: pump_curve,
                dn: 150,
                schedule: "40".into(),
                suction_dn: None,
                discharge_dn: None,
            },
            material: "a106".into(),
        },
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 5,
            name: Some("SUCT_BRANCH_B".into()),
            from: 3,
            to: 6,
            kind: pipe(150, 0.4, None),
            material: "a106".into(),
        },
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 6,
            name: Some("PUMP_B".into()),
            from: 6,
            to: 7,
            kind: EdgeKind::Pump {
                curve: pump_curve,
                dn: 150,
                schedule: "40".into(),
                suction_dn: None,
                discharge_dn: None,
            },
            material: "a106".into(),
        },
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 7,
            name: Some("DIS_RISER_A".into()),
            from: 5,
            to: 8,
            kind: pipe(150, 0.3, Some(DN150_LR_BEND_M)),
            material: "a106".into(),
        },
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 8,
            name: Some("DIS_HDR_A".into()),
            from: 8,
            to: 10,
            kind: pipe(150, 0.4, None),
            material: "a106".into(),
        },
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 9,
            name: Some("DIS_RISER_B".into()),
            from: 7,
            to: 9,
            kind: pipe(150, 0.3, Some(DN150_LR_BEND_M)),
            material: "a106".into(),
        },
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 10,
            name: Some("DIS_HDR_B".into()),
            from: 9,
            to: 10,
            kind: pipe(150, 0.4, None),
            material: "a106".into(),
        },
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 11,
            name: Some("CONTROL_VALVE".into()),
            from: 10,
            to: 11,
            kind: EdgeKind::Valve {
                dn: 150,
                schedule: "40".into(),
                minor_loss_k: 3.5,
                open: true,
                mass_kg: 120.0,
                control: None,
            },
            material: "a106".into(),
        },
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 12,
            name: Some("RACK_RUN_1".into()),
            from: 11,
            to: 12,
            kind: pipe(150, 0.0, None),
            material: "a106".into(),
        },
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 13,
            name: Some("RACK_RUN_2".into()),
            from: 12,
            to: 13,
            kind: pipe(150, 0.3, Some(DN150_LR_BEND_M)),
            material: "a106".into(),
        },
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 14,
            name: Some("EXPANSION_LEG_1".into()),
            from: 13,
            to: 14,
            kind: pipe(150, 0.0, None),
            material: "a106".into(),
        },
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 15,
            name: Some("EXPANSION_LEG_2".into()),
            from: 14,
            to: 15,
            kind: pipe(150, 0.3, Some(DN150_LR_BEND_M)),
            material: "a106".into(),
        },
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 16,
            name: Some("SEP_RISER".into()),
            from: 15,
            to: 16,
            kind: pipe(150, 0.3, Some(DN150_LR_BEND_M)),
            material: "a106".into(),
        },
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 17,
            name: Some("SEP_APPROACH".into()),
            from: 16,
            to: 17,
            kind: pipe(150, 0.5, None),
            material: "a106".into(),
        },
    ];

    let obstacles = vec![ObstacleBox {
        id: "OBS-BAY-1".into(),
        name: "Pipe Rack Column & Exchanger Bay".into(),
        min: [9.0, 1.5, 0.0],
        max: [13.0, 4.0, 5.5],
        margin_m: 0.25,
    }];

    PipingNetwork {
        version: 1,
        name: "Pump-to-Separator Hot Water Line (2-Pump DN150)".into(),
        install_temperature_c: 21.0,
        fluid: Fluid::hot_water_150c(),
        materials,
        conditions: vec![OperatingCondition {
            id: "OPE1".into(),
            name: "Normal Hot Water Transfer (150 C, 1.5 MPa)".into(),
            temperature_c: 150.0,
            pressure_pa: 1_500_000.0,
            cycles: 7_000,
        }],
        nodes,
        edges,
        stress_data: Default::default(),
        obstacles,
    }
}

/// Classic 2-loop water distribution network with an elevated supply reservoir
/// and six demand junctions connected across two closed hydraulic loops.
pub fn epanet_loop_example() -> PipingNetwork {
    let mut materials = BTreeMap::new();
    materials.insert("a106".into(), MaterialSpec::a106_gr_b());

    let pipe = |dn: u32, minor_loss_k: f64| EdgeKind::Pipe {
        dn,
        schedule: "40".into(),
        roughness_m: STEEL_ROUGHNESS_M,
        minor_loss_k,
        bend_radius_m: None,
        insulation_thickness_m: 0.0,
        insulation_density_kg_m3: 0.0,
    };

    let nodes = vec![
        PipingNode {
            id: 1,
            name: Some("RES_SUPPLY".into()),
            position: [0.0, 0.0, 2.0],
            hydraulic: HydraulicNodeKind::Reservoir { total_head_m: 65.0 },
            support: SupportKind::Anchor,
            imposed_displacement_m: None,
            external_load_kn: None,
        },
        PipingNode {
            id: 2,
            name: Some("J_NW".into()),
            position: [0.0, 0.0, 0.0],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support: SupportKind::Rest { friction: 0.3 },
            imposed_displacement_m: None,
            external_load_kn: None,
        },
        PipingNode {
            id: 3,
            name: Some("J_N1".into()),
            position: [5.0, 0.0, 0.0],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.015 },
            support: SupportKind::Rest { friction: 0.3 },
            imposed_displacement_m: None,
            external_load_kn: None,
        },
        PipingNode {
            id: 4,
            name: Some("J_N2".into()),
            position: [10.0, 0.0, 0.0],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.020 },
            support: SupportKind::Rest { friction: 0.3 },
            imposed_displacement_m: None,
            external_load_kn: None,
        },
        PipingNode {
            id: 5,
            name: Some("J_SW".into()),
            position: [0.0, 5.0, 0.0],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.010 },
            support: SupportKind::Rest { friction: 0.3 },
            imposed_displacement_m: None,
            external_load_kn: None,
        },
        PipingNode {
            id: 6,
            name: Some("J_S1".into()),
            position: [5.0, 5.0, 0.0],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.025 },
            support: SupportKind::Rest { friction: 0.3 },
            imposed_displacement_m: None,
            external_load_kn: None,
        },
        PipingNode {
            id: 7,
            name: Some("J_S2".into()),
            position: [10.0, 5.0, 0.0],
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.020 },
            support: SupportKind::Anchor,
            imposed_displacement_m: None,
            external_load_kn: None,
        },
    ];

    let edges = vec![
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 1,
            name: Some("SUPPLY_RISER".into()),
            from: 1,
            to: 2,
            kind: pipe(250, 0.5),
            material: "a106".into(),
        },
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 2,
            name: Some("LOOP1_NORTH".into()),
            from: 2,
            to: 3,
            kind: pipe(200, 0.2),
            material: "a106".into(),
        },
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 3,
            name: Some("LOOP2_NORTH".into()),
            from: 3,
            to: 4,
            kind: pipe(150, 0.2),
            material: "a106".into(),
        },
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 4,
            name: Some("LOOP1_WEST".into()),
            from: 2,
            to: 5,
            kind: pipe(200, 0.2),
            material: "a106".into(),
        },
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 5,
            name: Some("LOOP_BRIDGE".into()),
            from: 3,
            to: 6,
            kind: pipe(150, 0.3),
            material: "a106".into(),
        },
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 6,
            name: Some("LOOP2_EAST".into()),
            from: 4,
            to: 7,
            kind: pipe(150, 0.2),
            material: "a106".into(),
        },
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 7,
            name: Some("LOOP1_SOUTH".into()),
            from: 5,
            to: 6,
            kind: pipe(150, 0.2),
            material: "a106".into(),
        },
        PipingEdge {
            hydraulic_data: Default::default(),
            id: 8,
            name: Some("LOOP2_SOUTH".into()),
            from: 6,
            to: 7,
            kind: pipe(150, 0.2),
            material: "a106".into(),
        },
    ];

    PipingNetwork {
        version: 1,
        name: "Two-Loop Water Distribution Network".into(),
        install_temperature_c: 21.0,
        fluid: Fluid::water_20c(),
        materials,
        conditions: vec![OperatingCondition {
            id: "OPE1".into(),
            name: "Ambient Distribution (25 C, 0.6 MPa)".into(),
            temperature_c: 25.0,
            pressure_pa: 600_000.0,
            cycles: 7_000,
        }],
        nodes,
        edges,
        stress_data: Default::default(),
        obstacles: vec![],
    }
}
