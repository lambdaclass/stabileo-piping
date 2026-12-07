use piping_hydraulics::{solve_hydraulics, HydraulicOptions, HydraulicResult};
use piping_ir::units::STEEL_DENSITY_KG_M3;
use piping_ir::{lookup_pipe, EdgeId, EdgeKind, PipingNetwork, SupportKind};
use piping_stress::{solve_stress, StressOptions, StressResult};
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
}

impl Default for CoupledConstraints {
    fn default() -> Self {
        Self {
            max_stress_ratio: 0.90,
            max_velocity_m_s: 3.0,
            min_pressure_pa: 0.0,
            min_clearance_m: 0.05,
            require_npsh_positive: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoupledEvaluation {
    pub feasible: bool,
    pub hydraulics: HydraulicResult,
    pub stress: StressResult,
    pub clearance: ClearanceReport,
    pub long_span_edges: Vec<EdgeId>,
    pub max_velocity_m_s: f64,
    pub min_pressure_pa: f64,
    pub estimated_cost_usd: f64,
    pub violations: Vec<String>,
}

/// Runs coupled hydraulic, mechanical stress, 3D clearance, and ASME B31.1 support-span
/// checks on `net`, returning full solver results, estimated capital cost, and all violations.
pub fn evaluate_coupled(
    net: &PipingNetwork,
    constraints: &CoupledConstraints,
) -> Result<CoupledEvaluation, String> {
    let hyd_opts = HydraulicOptions {
        min_pressure_pa: constraints.min_pressure_pa,
        ..HydraulicOptions::default()
    };
    let hydraulics = solve_hydraulics(net, &hyd_opts)?;
    let stress = solve_stress(net, &StressOptions::default())?;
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
