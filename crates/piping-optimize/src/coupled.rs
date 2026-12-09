use std::collections::HashMap;

use piping_hydraulics::{solve_hydraulics, HydraulicOptions, HydraulicResult};
use piping_ir::units::STEEL_DENSITY_KG_M3;
use piping_ir::{lookup_pipe, EdgeId, EdgeKind, NodeId, PipingNetwork, SupportKind};
use piping_stress::{solve_stress, StressOptions, StressResult};
use piping_thermal::{solve_thermal, ThermalOptions, ThermalResult};
use serde::{Deserialize, Serialize};

use crate::clearance::{check_clearance, ClearanceReport};
use crate::spans::long_span_edges;

const STEEL_COST_USD_PER_KG: f64 = 4.5;
const BEND_COST_USD: f64 = 150.0;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CoupledConstraints {
    pub max_stress_ratio: f64,
    pub max_velocity_m_s: f64,
    pub min_pressure_pa: f64,
    pub min_clearance_m: f64,
    pub require_npsh_positive: bool,
    /// Feed per-edge mean hydraulic pressures `(P_from + P_to) / 2` into `piping-stress`.
    pub couple_edge_pressures: bool,
    /// Run steady-state 1D heat transfer (`piping-thermal`) and feed per-edge mean temperatures into `piping-stress`.
    pub couple_thermal_profile: bool,
    /// Fail feasibility if any edge outer surface exceeds `ThermalOptions::max_touch_temperature_c`.
    pub enforce_touch_temperature: bool,
    /// Optional overrides for `piping-thermal` heat-transfer analysis.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thermal_options: Option<ThermalOptions>,
    /// Optional overrides for `piping-stress` analysis.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stress_options: Option<StressOptions>,
}

impl Default for CoupledConstraints {
    fn default() -> Self {
        Self {
            max_stress_ratio: 0.90,
            max_velocity_m_s: 3.0,
            min_pressure_pa: 0.0,
            min_clearance_m: 0.05,
            require_npsh_positive: true,
            couple_edge_pressures: true,
            couple_thermal_profile: true,
            enforce_touch_temperature: false,
            thermal_options: None,
            stress_options: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoupledEvaluation {
    pub feasible: bool,
    pub hydraulics: HydraulicResult,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thermal: Option<ThermalResult>,
    pub stress: StressResult,
    pub clearance: ClearanceReport,
    pub long_span_edges: Vec<EdgeId>,
    pub max_velocity_m_s: f64,
    pub min_pressure_pa: f64,
    pub estimated_cost_usd: f64,
    pub violations: Vec<String>,
}

/// Runs coupled hydraulic, optional 1D thermal heat-transfer, mechanical stress,
/// 3D clearance, and ASME B31.1 support-span checks on `net`, returning full solver
/// results, estimated capital cost, and all violations.
pub fn evaluate_coupled(
    net: &PipingNetwork,
    constraints: &CoupledConstraints,
) -> Result<CoupledEvaluation, String> {
    let hyd_opts = HydraulicOptions {
        min_pressure_pa: constraints.min_pressure_pa,
        ..HydraulicOptions::default()
    };
    let hydraulics = solve_hydraulics(net, &hyd_opts)?;

    let thermal = if constraints.couple_thermal_profile {
        let t_opts = constraints.thermal_options.clone().unwrap_or_default();
        Some(solve_thermal(net, &hydraulics, &t_opts)?)
    } else {
        None
    };

    let mut stress_opts = constraints.stress_options.clone().unwrap_or_default();

    if constraints.couple_edge_pressures && hydraulics.converged {
        let node_pressures: HashMap<NodeId, f64> = hydraulics
            .nodes
            .iter()
            .map(|n| (n.node_id, n.pressure_pa))
            .collect();
        for edge in &net.edges {
            if let (Some(&pf), Some(&pt)) =
                (node_pressures.get(&edge.from), node_pressures.get(&edge.to))
            {
                let p_mean = (0.5 * (pf + pt)).max(0.0);
                stress_opts.edge_pressures_pa.entry(edge.id).or_insert(p_mean);
            }
        }
    }

    if let Some(ref th) = thermal {
        let has_active_flow = th.edges.iter().any(|e| e.mass_flow_kg_s.abs() > 0.0);
        let has_explicit_sources = constraints
            .thermal_options
            .as_ref()
            .is_some_and(|o| !o.source_temperatures_c.is_empty());
        if has_active_flow || has_explicit_sources {
            for (eid, t_mean) in th.edge_mean_temperatures_c() {
                stress_opts.edge_temperatures_c.entry(eid).or_insert(t_mean);
            }
        }
    }

    let stress = solve_stress(net, &stress_opts)?;
    let clearance = check_clearance(net, constraints.min_clearance_m);
    let long_spans = long_span_edges(net);

    let max_velocity_m_s = hydraulics
        .edges
        .iter()
        .map(|e| e.velocity_m_s.abs())
        .fold(0.0_f64, f64::max);

    let min_pressure_pa = hydraulics
        .nodes
        .iter()
        .map(|n| n.pressure_pa)
        .fold(f64::INFINITY, f64::min);
    let min_pressure_pa = if min_pressure_pa.is_finite() {
        min_pressure_pa
    } else {
        0.0
    };

    let estimated_cost_usd = estimate_network_cost_usd(net);

    let mut violations = Vec::new();

    if !hydraulics.converged {
        violations.push("hydraulic solver did not converge".to_string());
    }
    if !hydraulics.certificate.certified {
        violations.push(format!(
            "hydraulic certificate failed (mass residual {:.3e} m3/s, energy residual {:.3e} m)",
            hydraulics.certificate.max_mass_residual_m3_s,
            hydraulics.certificate.max_energy_residual_m
        ));
    }
    if let Some(ref th) = thermal {
        if !th.converged {
            violations.push("thermal solver did not converge".to_string());
        }
        if constraints.enforce_touch_temperature && !th.burn_hazard_edges.is_empty() {
            violations.push(format!(
                "{} edge(s) exceed safe outer-surface touch temperature limit: {:?}",
                th.burn_hazard_edges.len(),
                th.burn_hazard_edges
            ));
        }
    }
    if !stress.converged {
        violations.push("stress solver did not converge".to_string());
    }
    if stress.max_ratio > constraints.max_stress_ratio + 1e-9 {
        violations.push(format!(
            "stress ratio {:.3} exceeds limit {:.3}",
            stress.max_ratio, constraints.max_stress_ratio
        ));
    }
    for edge_stress in &stress.edges {
        if !edge_stress.pressure_thickness_ok {
            violations.push(format!(
                "edge {} fails minimum pressure wall thickness check",
                edge_stress.edge_id
            ));
        }
    }
    if max_velocity_m_s > constraints.max_velocity_m_s + 1e-9 {
        violations.push(format!(
            "max velocity {:.2} m/s exceeds limit {:.2} m/s",
            max_velocity_m_s, constraints.max_velocity_m_s
        ));
    }
    if min_pressure_pa + 1e-3 < constraints.min_pressure_pa {
        violations.push(format!(
            "min pressure {:.0} Pa below limit {:.0} Pa",
            min_pressure_pa, constraints.min_pressure_pa
        ));
    }
    if constraints.require_npsh_positive {
        for edge_hyd in &hydraulics.edges {
            if let Some(margin) = edge_hyd.npsh_margin_m {
                if margin < 0.0 {
                    violations.push(format!(
                        "pump edge {} has negative NPSH margin ({:.2} m)",
                        edge_hyd.edge_id, margin
                    ));
                }
            }
        }
    }
    if clearance.collision_count > 0 {
        violations.push(format!(
            "{} clearance collision(s) (min clearance {:.3} m < {:.3} m)",
            clearance.collision_count, clearance.min_clearance_m, constraints.min_clearance_m
        ));
    }
    if !long_spans.is_empty() {
        violations.push(format!(
            "{} edge(s) exceed maximum horizontal support span: {:?}",
            long_spans.len(),
            long_spans
        ));
    }

    let feasible = violations.is_empty();

    Ok(CoupledEvaluation {
        feasible,
        hydraulics,
        thermal,
        stress,
        clearance,
        long_span_edges: long_spans,
        max_velocity_m_s,
        min_pressure_pa,
        estimated_cost_usd,
        violations,
    })
}

fn estimate_network_cost_usd(net: &PipingNetwork) -> f64 {
    let mut steel_mass_kg = 0.0;
    let mut bend_count = 0usize;

    for edge in &net.edges {
        let len = net.edge_length(edge).unwrap_or(0.0);
        let density = net
            .materials
            .get(&edge.material)
            .map(|m| m.density_kg_m3)
            .unwrap_or(STEEL_DENSITY_KG_M3);

        match &edge.kind {
            EdgeKind::Pipe {
                dn,
                schedule,
                bend_radius_m,
                ..
            } => {
                if let Some(dim) = lookup_pipe(*dn, schedule) {
                    steel_mass_kg += dim.area_metal_m2 * density * len;
                }
                if bend_radius_m.is_some() {
                    bend_count += 1;
                }
            }
            EdgeKind::Pump { dn, schedule, .. } => {
                if let Some(dim) = lookup_pipe(*dn, schedule) {
                    steel_mass_kg += dim.area_metal_m2 * density * len;
                }
            }
            EdgeKind::Valve {
                dn,
                schedule,
                mass_kg,
                ..
            } => {
                if *mass_kg > 0.0 {
                    steel_mass_kg += *mass_kg;
                } else if let Some(dim) = lookup_pipe(*dn, schedule) {
                    steel_mass_kg += dim.area_metal_m2 * density * len;
                }
            }
        }
    }

    let mut support_cost_usd = 0.0;
    for node in &net.nodes {
        support_cost_usd += match node.support {
            SupportKind::Free => 0.0,
            SupportKind::Anchor => 450.0,
            SupportKind::Rest { .. } => 120.0,
            SupportKind::Guide { .. } | SupportKind::LineStop { .. } => 200.0,
            SupportKind::Spring { .. } => 850.0,
            SupportKind::Flexible { .. } => 600.0,
        };
    }

    steel_mass_kg * STEEL_COST_USD_PER_KG + (bend_count as f64) * BEND_COST_USD + support_cost_usd
}

#[cfg(test)]
mod tests {
    use super::*;
    use piping_ir::{
        Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingEdge, PipingNode,
    };
    use std::collections::BTreeMap;

    #[test]
    fn evaluate_coupled_feeds_thermal_cooling_and_hydraulic_pressure_into_stress() {
        // Long uninsulated hot water line (2 x 40 m = 80 m) at low flow rate so downstream
        // pipe cools noticeably relative to upstream pipe -> edge 2 has strictly lower SE than edge 1!
        let mut materials = BTreeMap::new();
        materials.insert("a106".into(), MaterialSpec::a106_gr_b());

        let pipe = |id, from, to| PipingEdge {
            id,
            name: Some(format!("P{id}")),
            from,
            to,
            kind: EdgeKind::Pipe {
                dn: 100,
                schedule: "40".into(),
                roughness_m: 4.5e-5,
                minor_loss_k: 0.0,
                bend_radius_m: None,
                insulation_thickness_m: 0.0,
                insulation_density_kg_m3: 0.0,
            },
            material: "a106".into(),
        };

        let net = PipingNetwork {
            version: 1,
            name: "coupled-thermal-stress".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::hot_water_150c(),
            materials,
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Hot 150C".into(),
                temperature_c: 150.0,
                pressure_pa: 2_000_000.0,
                cycles: 7_000,
            }],
            nodes: vec![
                PipingNode {
                    id: 1,
                    name: Some("SRC".into()),
                    position: [0.0, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Reservoir { total_head_m: 80.0 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 2,
                    name: Some("MID".into()),
                    position: [40.0, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 3,
                    name: Some("END".into()),
                    position: [80.0, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Junction {
                        demand_m3_s: 0.001,
                    },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
            ],
            edges: vec![pipe(1, 1, 2), pipe(2, 2, 3)],
            obstacles: vec![],
        };

        let coupled_eval =
            evaluate_coupled(&net, &CoupledConstraints::default()).expect("coupled eval");
        let thermal = coupled_eval
            .thermal
            .as_ref()
            .expect("thermal result should be populated");
        assert!(thermal.converged);
        let t1 = thermal.edges.iter().find(|e| e.edge_id == 1).unwrap().t_mean_c;
        let t2 = thermal.edges.iter().find(|e| e.edge_id == 2).unwrap().t_mean_c;
        assert!(
            t1 > t2 + 5.0,
            "expected substantial cooling along bare 80 m line: t1={t1:.1} C, t2={t2:.1} C"
        );

        let se1 = coupled_eval
            .stress
            .edges
            .iter()
            .find(|e| e.edge_id == 1)
            .unwrap()
            .se_mpa;
        let se2 = coupled_eval
            .stress
            .edges
            .iter()
            .find(|e| e.edge_id == 2)
            .unwrap()
            .se_mpa;
        assert!(
            se1 > se2 + 10.0,
            "cooler downstream segment must have lower coupled thermal expansion stress: se1={se1:.1}, se2={se2:.1}"
        );

        // With touch temperature enforcement enabled, hot bare pipe must report burn-hazard violation.
        let strict_eval = evaluate_coupled(
            &net,
            &CoupledConstraints {
                enforce_touch_temperature: true,
                ..CoupledConstraints::default()
            },
        )
        .expect("strict touch eval");
        assert!(
            strict_eval
                .violations
                .iter()
                .any(|v| v.contains("touch temperature")),
            "expected touch temperature violation: {:?}",
            strict_eval.violations
        );

        // With thermal coupling disabled, thermal is None and both edges see uniform 150 C SE.
        let uncoupled = evaluate_coupled(
            &net,
            &CoupledConstraints {
                couple_thermal_profile: false,
                couple_edge_pressures: false,
                ..CoupledConstraints::default()
            },
        )
        .expect("uncoupled eval");
        assert!(uncoupled.thermal.is_none());
        let u_se1 = uncoupled.stress.edges.iter().find(|e| e.edge_id == 1).unwrap().se_mpa;
        let u_se2 = uncoupled.stress.edges.iter().find(|e| e.edge_id == 2).unwrap().se_mpa;
        assert!((u_se1 - u_se2).abs() < 1e-6);
    }
}
