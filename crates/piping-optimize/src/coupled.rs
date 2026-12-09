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
    /// Fail feasibility when an API 610 pump nozzle check fails (otherwise it is only a warning).
    pub enforce_api610: bool,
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
            enforce_api610: true,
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
    /// Messages of the `fail` issues, in order. `feasible` is true when it is empty.
    pub violations: Vec<String>,
    /// Every finding of the evaluation, structured: `fail` issues make the design infeasible,
    /// `warn` issues need engineering review but do not block it.
    #[serde(default)]
    pub issues: Vec<EvaluationIssue>,
}

/// How much an [`EvaluationIssue`] weighs on the verdict.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum IssueSeverity {
    /// The design is not acceptable as is.
    Fail,
    /// Needs engineering review; does not block feasibility.
    Warn,
    Info,
}

/// One structured finding of [`evaluate_coupled`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EvaluationIssue {
    pub severity: IssueSeverity,
    /// The check that raised it: `hydraulics`, `thermal`, `stress`, `api610`, `contact`,
    /// `clearance` or `supports`.
    pub source: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<NodeId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edge_id: Option<EdgeId>,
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
    // Enforcing API 610 needs the checks: never let the stress options switch them off.
    if constraints.enforce_api610 {
        stress_opts.auto_check_api610 = true;
    }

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

    let mut issues = Issues::default();

    if !hydraulics.converged {
        issues.fail("hydraulics", "hydraulic solver did not converge".to_string());
    }
    if !hydraulics.certificate.certified {
        issues.fail(
            "hydraulics",
            format!(
                "hydraulic certificate failed (mass residual {:.3e} m3/s, energy residual {:.3e} m)",
                hydraulics.certificate.max_mass_residual_m3_s,
                hydraulics.certificate.max_energy_residual_m
            ),
        );
    }
    for w in &hydraulics.warnings {
        issues.warn("hydraulics", w.clone());
    }
    if let Some(ref th) = thermal {
        if !th.converged {
            issues.fail("thermal", "thermal solver did not converge".to_string());
        }
        // Without enforcement the thermal solver's own warning already reports the hazard.
        if constraints.enforce_touch_temperature && !th.burn_hazard_edges.is_empty() {
            issues.fail(
                "thermal",
                format!(
                    "{} edge(s) exceed safe outer-surface touch temperature limit: {:?}",
                    th.burn_hazard_edges.len(),
                    th.burn_hazard_edges
                ),
            );
        }
        for w in &th.warnings {
            issues.warn("thermal", w.clone());
        }
    }
    if !stress.converged {
        issues.fail("stress", "stress solver did not converge".to_string());
    }
    if stress.max_ratio > constraints.max_stress_ratio + 1e-9 {
        issues.fail(
            "stress",
            format!(
                "stress ratio {:.3} exceeds limit {:.3}",
                stress.max_ratio, constraints.max_stress_ratio
            ),
        );
    }
    if let Some(ub) = stress.certificate.max_ratio_upper_bound {
        if let Some((severity, message)) =
            ratio_bound_issue(stress.max_ratio, ub, constraints.max_stress_ratio)
        {
            issues.push(severity, "stress", message);
        }
    }
    for edge_stress in &stress.edges {
        if !edge_stress.pressure_thickness_ok {
            issues
                .fail(
                    "stress",
                    format!(
                        "edge {} fails minimum pressure wall thickness check",
                        edge_stress.edge_id
                    ),
                )
                .edge_id = Some(edge_stress.edge_id);
        }
        if !edge_stress.temperature_within_limits {
            issues
                .fail(
                    "stress",
                    format!(
                        "edge {} runs outside the Table A-1M temperature limits of its material",
                        edge_stress.edge_id
                    ),
                )
                .edge_id = Some(edge_stress.edge_id);
        }
    }
    for pump in &stress.pump_checks {
        let edge_id = pump.edge_id.or_else(|| pump_edge_id(net, &pump.label));
        let ratio = pump.ratio.map_or("n/a".to_string(), |r| format!("{r:.3}"));
        let issue = match pump.passed {
            Some(false) => {
                let message = format!(
                    "pump '{}' fails API 610 nozzle loads (ratio {ratio}, basis {:?})",
                    pump.label, pump.basis
                );
                if constraints.enforce_api610 {
                    issues.fail("api610", message)
                } else {
                    issues.warn("api610", message)
                }
            }
            None => {
                // An unevaluated check cannot certify the pump: under `enforce_api610` it blocks
                // feasibility too, or a nozzle resized out of Table 5 would dodge the check.
                let why = pump.diagnostics.first().map_or(String::new(), |d| format!(": {d}"));
                let message = format!(
                    "pump '{}': API 610 nozzle loads could not be evaluated{why}",
                    pump.label
                );
                if constraints.enforce_api610 {
                    issues.fail("api610", message)
                } else {
                    issues.warn("api610", message)
                }
            }
            Some(true) if pump.requires_purchaser_approval => issues.warn(
                "api610",
                format!(
                    "pump '{}' exceeds API 610 Table 5 and passes only under Annex F (ratio {ratio}); purchaser approval required",
                    pump.label
                ),
            ),
            Some(true) => continue,
        };
        issue.edge_id = edge_id;
    }
    for w in &stress.warnings {
        let lower = w.to_ascii_lowercase();
        if lower.starts_with("api 610") {
            // Already reported from `pump_checks`.
            continue;
        }
        let source = if lower.contains("held state")
            || lower.contains(" is held ")
            || lower.contains("oscillat")
            || lower.contains("frozen")
            || lower.contains("did not settle")
        {
            "contact"
        } else {
            "stress"
        };
        issues.warn(source, w.clone()).node_id = leading_node_id(w);
    }
    if max_velocity_m_s > constraints.max_velocity_m_s + 1e-9 {
        issues.fail(
            "hydraulics",
            format!(
                "max velocity {:.2} m/s exceeds limit {:.2} m/s",
                max_velocity_m_s, constraints.max_velocity_m_s
            ),
        );
    }
    if min_pressure_pa + 1e-3 < constraints.min_pressure_pa {
        issues.fail(
            "hydraulics",
            format!(
                "min pressure {:.0} Pa below limit {:.0} Pa",
                min_pressure_pa, constraints.min_pressure_pa
            ),
        );
    }
    if constraints.require_npsh_positive {
        for edge_hyd in &hydraulics.edges {
            if let Some(margin) = edge_hyd.npsh_margin_m {
                if margin < 0.0 {
                    issues
                        .fail(
                            "hydraulics",
                            format!(
                                "pump edge {} has negative NPSH margin ({:.2} m)",
                                edge_hyd.edge_id, margin
                            ),
                        )
                        .edge_id = Some(edge_hyd.edge_id);
                }
            }
        }
    }
    if clearance.collision_count > 0 {
        issues.fail(
            "clearance",
            format!(
                "{} clearance collision(s) (min clearance {:.3} m < {:.3} m)",
                clearance.collision_count, clearance.min_clearance_m, constraints.min_clearance_m
            ),
        );
    }
    if !long_spans.is_empty() {
        let issue = issues.fail(
            "supports",
            format!(
                "{} edge(s) exceed maximum horizontal support span: {:?}",
                long_spans.len(),
                long_spans
            ),
        );
        if long_spans.len() == 1 {
            issue.edge_id = Some(long_spans[0]);
        }
    }

    let issues = issues.0;
    let violations: Vec<String> = issues
        .iter()
        .filter(|i| i.severity == IssueSeverity::Fail)
        .map(|i| i.message.clone())
        .collect();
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
        issues,
    })
}

/// What a certified upper bound `ub` on the stress ratio adds to the verdict; `None` when the
/// point estimate `ratio` already exceeds `limit` (that fails on its own).
///
/// A bound above the limit fails the design: the exact ratio may lie anywhere up to `ub`,
/// so compliance is not established, whatever the point estimate says.
fn ratio_bound_issue(ratio: f64, ub: f64, limit: f64) -> Option<(IssueSeverity, String)> {
    if ratio > limit + 1e-9 {
        None
    } else if ub > limit + 1e-9 {
        Some((
            IssueSeverity::Fail,
            format!(
                "stress ratio {ratio:.6} meets the limit {limit:.3} but its certified upper bound {ub:.6} does not, so compliance is not established"
            ),
        ))
    } else {
        Some((
            IssueSeverity::Info,
            format!(
                "certified stress utilization: {ratio:.6} <= {ub:.6} (upper bound) <= limit {limit:.3}"
            ),
        ))
    }
}

#[derive(Default)]
struct Issues(Vec<EvaluationIssue>);

impl Issues {
    fn push(&mut self, severity: IssueSeverity, source: &str, message: String) -> &mut EvaluationIssue {
        self.0.push(EvaluationIssue {
            severity,
            source: source.to_string(),
            message,
            node_id: None,
            edge_id: None,
        });
        self.0.last_mut().expect("just pushed")
    }

    fn fail(&mut self, source: &str, message: String) -> &mut EvaluationIssue {
        self.push(IssueSeverity::Fail, source, message)
    }

    fn warn(&mut self, source: &str, message: String) -> &mut EvaluationIssue {
        self.push(IssueSeverity::Warn, source, message)
    }
}

/// The node a "Node <id>: ..." warning names.
fn leading_node_id(w: &str) -> Option<NodeId> {
    let (id, _) = w.strip_prefix("Node ")?.split_once(':')?;
    id.parse().ok()
}

/// The pump edge an API 610 check belongs to: `piping-stress` labels each check with the
/// edge's name, or "Pump <id>" when it has none.
fn pump_edge_id(net: &PipingNetwork, label: &str) -> Option<EdgeId> {
    net.edges
        .iter()
        .filter(|e| matches!(e.kind, EdgeKind::Pump { .. }))
        .find(|e| match &e.name {
            Some(name) => name == label,
            None => label == format!("Pump {}", e.id),
        })
        .map(|e| e.id)
}

/// Installed cost of one support of this kind, USD (same table as the network estimate).
pub fn support_cost_usd(kind: &SupportKind) -> f64 {
    match kind {
        SupportKind::Free => 0.0,
        SupportKind::Anchor => 450.0,
        SupportKind::Rest { .. } => 120.0,
        SupportKind::Guide { .. } | SupportKind::LineStop { .. } => 200.0,
        SupportKind::Spring { .. } => 850.0,
        SupportKind::Flexible { .. } => 600.0,
    }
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

    let support_cost_usd: f64 = net.nodes.iter().map(|n| support_cost_usd(&n.support)).sum();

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
    fn certified_ratio_bound_above_the_limit_fails_the_design() {
        // The point estimate meets the limit, but the certified bound does not: the exact
        // ratio may exceed the limit, so the evaluation cannot accept it.
        let issue = ratio_bound_issue(0.899_999, 0.900_002, 0.90).expect("an issue");
        assert_eq!(issue.0, IssueSeverity::Fail);
        assert!(issue.1.contains("certified upper bound"), "{}", issue.1);

        let ok = ratio_bound_issue(0.85, 0.850_001, 0.90).expect("an info issue");
        assert_eq!(ok.0, IssueSeverity::Info);

        // A point estimate above the limit already fails on its own: no second issue.
        assert!(ratio_bound_issue(0.95, 0.950_001, 0.90).is_none());
    }

    #[test]
    fn warnings_name_their_node_when_they_lead_with_one() {
        assert_eq!(leading_node_id("Node 12: undeclared tee"), Some(12));
        assert_eq!(leading_node_id("Node x: nope"), None);
        assert_eq!(leading_node_id("OPE: Gap element 1 (nodes 8-2)"), None);
    }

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
            stress_data: Default::default(),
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
