use piping_hydraulics::{solve_hydraulics, HydraulicOptions};
use piping_ir::fittings::Fitting;
use piping_ir::fluids::{FluidModel, FluidProperties, FluidTablePoint};
use piping_ir::pumps::pump_catalog;
use piping_ir::units::{ATM_PA, GRAVITY};
use piping_ir::{lookup_pipe, PipingNetwork};
use serde_json::{json, Value};

fn network(edge: Value, outlet: Value, rise: f64) -> PipingNetwork {
    serde_json::from_value(json!({
        "name": "Process hydraulic test",
        "installTemperatureC": 20.0,
        "fluid": { "name": "Water", "densityKgM3": 998.2, "dynamicViscosityPaS": 0.001002, "vaporPressurePa": 2338.0 },
        "materials": {},
        "conditions": [
            { "id": "cold", "name": "Cold", "temperatureC": 20.0, "pressurePa": 2e6 },
            { "id": "hot", "name": "Hot", "temperatureC": 150.0, "pressurePa": 2e6 }
        ],
        "nodes": [
            { "id": 1, "position": [0,0,0], "hydraulic": { "kind": "reservoir", "total_head_m": 20.0 } },
            { "id": 2, "position": [20,0,rise], "hydraulic": outlet }
        ],
        "edges": [{
            "id": 1, "from": 1, "to": 2, "material": "a106", "kind": edge
        }]
    })).unwrap()
}

#[test]
fn fluid_opt_in_uses_condition_and_thermal_override_in_pressure_balance() {
    let mut net = network(
        json!({ "kind": "pipe", "dn": 100, "schedule": "40", "roughness_m": 0.0, "minor_loss_k": 1.25 }),
        json!({ "kind": "junction", "demand_m3_s": 0.02 }),
        8.0,
    );
    let legacy = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap();
    net.fluid.property_model = Some(FluidModel::Water);
    assert_eq!(
        serde_json::to_vec(&legacy).unwrap(),
        serde_json::to_vec(&solve_hydraulics(&net, &HydraulicOptions::default()).unwrap()).unwrap()
    );
    net.edges[0]
        .hydraulic_data
        .fittings
        .push(Fitting::Elbow90 { radius_ratio: 1.5 });
    let mut opts = HydraulicOptions {
        use_fluid_properties: true,
        condition_id: Some("hot".into()),
        edge_temperatures_c: [(1, 50.0)].into(),
        ..HydraulicOptions::default()
    };
    let result = solve_hydraulics(&net, &opts).unwrap();
    assert!(result.converged && result.certificate.certified);
    let edge = &result.edges[0];
    let state = edge.fluid_state.unwrap();
    assert_eq!(state.temperature_c, 50.0);
    assert_eq!(state.pressure_abs_pa, 2e6 + ATM_PA);
    assert!(state.properties.specific_heat_j_kg_k.is_some());
    let dims = lookup_pipe(100, "40").unwrap();
    let velocity = 0.02 / dims.area_bore_m2;
    let re = state.properties.density_kg_m3 * velocity * dims.id_m
        / state.properties.dynamic_viscosity_pa_s;
    let expected_k = 1.25 + 800.0 / re + 0.20 * (1.0 + 0.0254 / dims.id_m);
    assert!((edge.reynolds / re - 1.0).abs() < 1e-12);
    assert!((edge.minor_loss_k.unwrap() - expected_k).abs() < 1e-12);
    let head = (edge.friction_factor * 20_f64.hypot(8.0) / dims.id_m + expected_k)
        * velocity.powi(2)
        / (2.0 * GRAVITY);
    let dp = state.properties.density_kg_m3 * GRAVITY * (head + 8.0);
    assert!((result.nodes[0].pressure_pa - result.nodes[1].pressure_pa - dp).abs() < 1e-5);

    net.edges[0].hydraulic_data.temperature_c = Some(90.0);
    opts.temperature_c = Some(200.0);
    let result = solve_hydraulics(&net, &opts).unwrap();
    assert_eq!(result.edges[0].fluid_state.unwrap().temperature_c, 90.0);
}

#[test]
fn curve_affinity_operating_point_and_npsh_use_suction_total_pressure() {
    let mut net = network(
        json!({ "kind": "pump", "dn": 100, "schedule": "40" }),
        json!({ "kind": "junction", "demand_m3_s": 0.024 }),
        0.0,
    );
    let mut curve = pump_catalog()
        .into_iter()
        .find(|p| p.id == "process")
        .unwrap()
        .curve;
    curve.speed_ratio = 0.8;
    curve.impeller_diameter_ratio = 0.9;
    curve.npsh_required_factor = Some(0.75);
    // Force Q exactly at the scaled best-efficiency point.
    let bep = 0.03 * 0.8 * 0.9;
    net.nodes[1].hydraulic = piping_ir::HydraulicNodeKind::Junction { demand_m3_s: bep };
    net.edges[0].hydraulic_data.pump_curve = Some(curve.clone());
    let result = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap();
    assert!(
        result.converged && result.certificate.certified,
        "{:?}",
        result.warnings
    );
    let pump = result.edges[0].pump.as_ref().unwrap();
    assert!((pump.flow_m3_s - bep).abs() < 1e-12);
    assert!((pump.head_m.unwrap() - 40.0 * (0.8_f64 * 0.9).powi(2)).abs() < 1e-10);
    assert!((pump.efficiency.unwrap() - 0.78).abs() < 1e-12);
    assert!((pump.bep_percent.unwrap() - 100.0).abs() < 1e-10);
    let npshr = 3.3 * 0.75;
    assert!((pump.npsh_required_m.unwrap() - npshr).abs() < 1e-12);
    let suction_v = result.edges[0].velocity_m_s;
    let expected_available = 20.0
        + (ATM_PA - net.fluid.vapor_pressure_pa) / (net.fluid.density_kg_m3 * GRAVITY)
        + suction_v.powi(2) / (2.0 * GRAVITY);
    assert!((pump.npsh_available_m - expected_available).abs() < 1e-12);
    assert!((pump.npsh_margin_m.unwrap() - (expected_available - npshr)).abs() < 1e-12);

    curve.npsh_required_factor = None;
    net.edges[0].hydraulic_data.pump_curve = Some(curve);
    let scaled = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap();
    assert_eq!(scaled.edges[0].npsh_margin_m, None);
    assert!(scaled
        .warnings
        .iter()
        .any(|w| w.contains("scaled speed/diameter")));
}

#[test]
fn user_table_interpolates_and_clamps_with_warning() {
    let row = |temperature_c, density_kg_m3, dynamic_viscosity_pa_s| FluidTablePoint {
        temperature_c,
        properties: FluidProperties {
            density_kg_m3,
            dynamic_viscosity_pa_s,
            vapor_pressure_pa: 2_000.0,
            specific_heat_j_kg_k: Some(3000.0),
        },
    };
    let model = FluidModel::Table {
        points: vec![row(20.0, 900.0, 0.1), row(40.0, 890.0, 0.05)],
    };
    let state = model.evaluate(30.0, ATM_PA).unwrap();
    assert_eq!(state.properties.density_kg_m3, 895.0);
    assert!((state.properties.dynamic_viscosity_pa_s - 0.075).abs() < 1e-15);
    assert!(state.warnings.is_empty());
    let state = model.evaluate(45.0, 1_000.0).unwrap();
    assert_eq!(state.properties.density_kg_m3, 890.0);
    assert_eq!(state.warnings.len(), 2);
}

#[test]
fn valve_differential_excludes_local_lift_in_both_directions() {
    let opts = HydraulicOptions {
        use_fluid_properties: true,
        condition_id: Some("hot".into()),
        ..Default::default()
    };
    for reverse in [false, true] {
        for k in [0.0, 3.5] {
            let mut net = network(
                json!({"kind":"valve","dn":100,"schedule":"40","minor_loss_k":k,"open":true}),
                json!({"kind":"junction","demand_m3_s":0.02}),
                8.0,
            );
            net.fluid.property_model = Some(FluidModel::Water);
            let edge = &mut net.edges[0];
            if reverse {
                std::mem::swap(&mut edge.from, &mut edge.to);
            }
            edge.hydraulic_data.temperature_c = Some(70.0);
            let hyd = solve_hydraulics(&net, &opts).unwrap();
            assert!(hyd.converged && hyd.certificate.certified);
            let er = &hyd.edges[0];
            let rho = er.fluid_state.unwrap().properties.density_kg_m3;
            let reference = hyd.reference_fluid.unwrap();
            assert_eq!(reference.temperature_c, 150.0);
            assert_eq!(reference.pressure_abs_pa, 2e6 + ATM_PA);
            assert_ne!(reference.properties.density_kg_m3, rho);
            let sign = if reverse { -1.0 } else { 1.0 };
            let speed = 0.02 / lookup_pipe(100, "40").unwrap().area_bore_m2;
            let dp = er.isolation_dp_pa.unwrap();
            assert!((dp - sign * k * rho * speed.powi(2) / 2.0).abs() < 1e-4);
            let drop = hyd.nodes[0].pressure_pa - hyd.nodes[1].pressure_pa - rho * GRAVITY * 8.0;
            assert!((dp - sign * drop).abs() < 1e-4);
            assert!(er.valve.is_none());
        }
    }
}

#[test]
fn developed_parabolic_head_excludes_fittings_and_density_conversion() {
    let mut net = network(
        json!({"kind":"pump","dn":100,"schedule":"40","curve":{
            "shutoffHeadM":34.0,"designFlowM3S":0.02,"designHeadM":28.0,"npshRequiredM":2.8
        }}),
        json!({"kind":"junction","demand_m3_s":0.02}),
        8.0,
    );
    net.fluid.property_model = Some(FluidModel::Water);
    net.edges[0].hydraulic_data.temperature_c = Some(70.0);
    net.edges[0].hydraulic_data.fittings.push(Fitting::Elbow90 { radius_ratio: 1.5 });
    let opts = HydraulicOptions {
        use_fluid_properties: true,
        temperature_c: Some(120.0),
        pressure_abs_pa: Some(510_000.0),
        ..Default::default()
    };
    let hyd = solve_hydraulics(&net, &opts).unwrap();
    assert!(hyd.converged && hyd.certificate.certified);
    let state = hyd.reference_fluid.unwrap();
    assert_eq!((state.temperature_c, state.pressure_abs_pa), (120.0, 510_000.0));
    let edge = &hyd.edges[0];
    let pump = edge.parabolic_pump.as_ref().unwrap();
    assert!(!pump.closed);
    assert!((pump.head_m.unwrap() - 28.0).abs() < 1e-8);
    assert!((edge.head_loss_m + 28.0).abs() > 0.1);
    let rho = edge.fluid_state.unwrap().properties.density_kg_m3;
    let net_rise = (hyd.nodes[1].pressure_pa - hyd.nodes[0].pressure_pa) / (rho * GRAVITY) + 8.0;
    assert!(edge.minor_loss_head_m.unwrap() > 0.0);
    assert!((net_rise + edge.minor_loss_head_m.unwrap() - 28.0).abs() < 1e-7);
}
