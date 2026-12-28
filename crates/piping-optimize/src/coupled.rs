use std::collections::{HashMap, HashSet};

use piping_hydraulics::{solve_hydraulics, HydraulicOptions, HydraulicResult};
use piping_ir::units::STEEL_DENSITY_KG_M3;
use piping_ir::{lookup_pipe, EdgeId, EdgeKind, NodeId, PipingNetwork, SupportKind};
use piping_stress::{solve_stress, StressOptions, StressResult};
use piping_thermal::{solve_thermal, solve_thermal_condition, ThermalOptions, ThermalResult};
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
    /// Require a nonnegative NPSH margin, including evidence at the operating
    /// point of each running tabulated pump.
    pub require_npsh_positive: bool,
    /// Use per-edge mean hydraulic pressures `(P_from + P_to) / 2` as shared stress defaults.
    /// Explicit stress pressure overrides take precedence. When disabled, stress uses its
    /// own pressure inputs, including the nominal pressure of each operating condition.
    pub couple_edge_pressures: bool,
    /// Run steady-state 1D heat transfer for each operating condition and use its per-edge
    /// mean temperatures for stress analysis unless explicitly overridden in `stress_options`.
    pub couple_thermal_profile: bool,
    /// Fail feasibility if any edge outer surface exceeds `ThermalOptions::max_touch_temperature_c`.
    pub enforce_touch_temperature: bool,
    /// Fail feasibility when an API 610 pump nozzle check fails (otherwise it is only a warning).
    pub enforce_api610: bool,
    /// Optional overrides for the steady hydraulic solve.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hydraulic_options: Option<HydraulicOptions>,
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
            hydraulic_options: None,
            thermal_options: None,
            stress_options: None,
        }
    }
}

/// Heat-transfer results before any mechanical temperature overrides.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemperatureMap {
    pub condition_id: String,
    pub converged: bool,
    pub certified: bool,
    /// One row per run, keyed by ID rather than network order.
    pub edges: Vec<RunTemperature>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunTemperature {
    pub edge_id: EdgeId,
    pub mean_fluid_c: f64,
    /// Operating input selected by the stress compiler, including explicit overrides.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stress_temperature_c: Option<f64>,
    pub outer_surface_c: f64,
    pub stagnant: bool,
}

fn default_npsh_requirement() -> bool {
    CoupledConstraints::default().require_npsh_positive
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoupledEvaluation {
    pub feasible: bool,
    /// Saved reviews need to distinguish a deliberate waiver from missing evidence.
    #[serde(default = "default_npsh_requirement")]
    pub require_npsh_positive: bool,
    pub hydraulics: HydraulicResult,
    /// Thermal profile of the condition with the highest outer surface temperature.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thermal: Option<ThermalResult>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub temperature_maps: Vec<TemperatureMap>,
    /// With several operating conditions: IDs of any thermal solves that did not certify.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub uncertified_thermal_conditions: Vec<String>,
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

/// The project limit actually used by the coupled check. The upper bound
/// applies to the whole stress envelope, never to a particular run.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(tag = "basis", content = "limit", rename_all = "camelCase")]
pub enum StressLimitCheck {
    Estimate(f64),
    UpperBound(f64),
}

/// One structured finding of [`evaluate_coupled`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EvaluationIssue {
    pub severity: IssueSeverity,
    /// The check that raised it: `hydraulics`, `npsh` (missing evidence), `thermal`, `stress`, `range`, `api610`, `contact`,
    /// `clearance`, `ignoredBend` (geometry review) or `supports`.
    pub source: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<NodeId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edge_id: Option<EdgeId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stress_limit_check: Option<StressLimitCheck>,
    /// Runs in the order listed by a grouped check, without parsing display text.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub edge_ids: Vec<EdgeId>,
}

/// `E13, E14, E15` for an issue message.
fn edge_list(ids: &[piping_ir::EdgeId]) -> String {
    ids.iter().map(|id| format!("E{id}")).collect::<Vec<_>>().join(", ")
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
        ..constraints.hydraulic_options.clone().unwrap_or_default()
    };
    let hydraulics = solve_hydraulics(net, &hyd_opts)?;

    let mut stress_opts = constraints.stress_options.clone().unwrap_or_default();
    // Enforcing API 610 needs the checks: never let the stress options switch them off.
    if constraints.enforce_api610 {
        stress_opts.auto_check_api610 = true;
    }

    let mut hydraulic_defaults = Vec::new();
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
                stress_opts.edge_pressures_pa.entry(edge.id).or_insert_with(|| {
                    hydraulic_defaults.push(edge.id);
                    p_mean
                });
            }
        }
    }

    let mut issues = Issues::default();

    if !hydraulics.converged {
        issues.fail("hydraulics", "The hydraulic solution did not converge.".to_string());
    }
    if !hydraulics.certificate.certified {
        issues.fail(
            "hydraulics",
            format!(
                "The hydraulic balance is not certified: mass residual {:.3e} m³/s, energy residual {:.3e} m.",
                hydraulics.certificate.max_mass_residual_m3_s,
                hydraulics.certificate.max_energy_residual_m
            ),
        );
    }
    for w in &hydraulics.warnings {
        issues.warn("hydraulics", w.clone());
    }
    let thermal = evaluate_thermal(net, &hydraulics, constraints, &mut stress_opts, &mut issues)?;
    let mut stress = solve_stress(net, &stress_opts)?;
    review_shared_pressures(net, &stress_opts, &hydraulic_defaults, &mut stress);

    if !stress.converged {
        issues.fail("stress", "The stress solution did not converge.".to_string());
    }
    if !stress.bilinear_screens.is_empty() {
        issues.fail("stress", piping_stress::BILINEAR_LIMITATION.into());
    }
    for &node in &stress.ignored_bend_nodes {
        issues.fail(
            "ignoredBend",
            format!("N{node} was solved as a straight corner. Review the ignored bend radius and recalculate."),
        ).node_id = Some(node);
    }
    if stress.max_ratio > constraints.max_stress_ratio + 1e-9 {
        let governing = stress
            .edges
            .iter()
            // The first of equal ratios, as the stress summary reports it.
            .min_by(|a, b| b.governing_ratio.total_cmp(&a.governing_ratio))
            .map(|e| e.edge_id);
        let at = governing.map_or(String::new(), |id| format!(" at E{id}"));
        let issue = issues.fail(
            "stress",
            format!(
                "Code stress utilization of {:.1}%{at} exceeds the {:.0}% design limit.",
                stress.max_ratio * 100.0,
                constraints.max_stress_ratio * 100.0
            ),
        );
        issue.edge_id = governing;
        issue.stress_limit_check = Some(StressLimitCheck::Estimate(constraints.max_stress_ratio));
    }
    if let Some(ub) = stress.certificate.max_ratio_upper_bound {
        if let Some((severity, message)) =
            ratio_bound_issue(stress.max_ratio, ub, constraints.max_stress_ratio)
        {
            issues.push(severity, "stress", message).stress_limit_check =
                Some(StressLimitCheck::UpperBound(constraints.max_stress_ratio));
        }
    }
    for edge_stress in &stress.edges {
        if !edge_stress.pressure_thickness_ok {
            issues
                .fail(
                    "stress",
                    format!(
                        "E{}: the wall is thinner than the B31.3 §304 pressure design thickness.",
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
                        "E{}: the design temperature is outside the B31.3 Table A-1M limits of its material.",
                        edge_stress.edge_id
                    ),
                )
                .edge_id = Some(edge_stress.edge_id);
        }
    }
    for pump in &stress.pump_checks {
        let edge_id = pump.edge_id.or_else(|| pump_edge_id(net, &pump.label));
        let ratio = pump.ratio.map_or("not evaluated".to_string(), |r| format!("{:.0}%", r * 100.0));
        let basis = match pump.basis {
            piping_stress::api610::Api610Basis::Table5 => "Table 5",
            piping_stress::api610::Api610Basis::AnnexF => "Annex F",
        };
        let issue = match pump.passed {
            Some(false) => {
                let message = format!(
                    "{}: API 610 nozzle loads at {ratio} of the {basis} allowables.",
                    pump.label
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
                    "{}: the API 610 nozzle loads could not be evaluated{why}.",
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
                    "{}: exceeds API 610 Table 5 and passes only under Annex F ({ratio}); purchaser approval is required.",
                    pump.label
                ),
            ),
            Some(true) => continue,
        };
        issue.edge_id = edge_id;
    }
    for w in &stress.warnings {
        let lower = w.to_ascii_lowercase();
        if lower.starts_with("api 610") || w == piping_stress::BILINEAR_LIMITATION
            || piping_stress::diagnostics::ignored_bend_warning_node(w)
                .is_some_and(|node| stress.ignored_bend_nodes.contains(&node))
            || stress.solver_diagnostics.iter().any(|d| d.is_unverified_range() && d.summary() == *w)
        {
            // Already reported from structured checks.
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
    // The structural solver's own diagnostics: those that put its numbers in doubt need a
    // review; the rest are notes, one line per kind.
    let mut notes: Vec<(String, usize, String)> = Vec::new();
    for d in &stress.solver_diagnostics {
        if d.is_unverified_range() {
            // Still blocks sizing and approval. Keep this distinct from a numerical failure.
            issues.fail("range", d.summary());
            continue;
        }
        if d.needs_review() || d.is_caution() {
            issues.warn("solver", d.summary());
            continue;
        }
        let kind = d.known_issue_id().unwrap_or(&d.code).to_string();
        match notes.iter_mut().find(|n| n.0 == kind) {
            Some(n) => n.1 += 1,
            None => notes.push((kind, 1, d.message.clone())),
        }
    }
    for (_, count, first) in notes {
        let message = match count {
            1 => first,
            n => format!("{first} (and {} more like it)", n - 1),
        };
        issues.push(IssueSeverity::Info, "solver", message);
    }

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
    if max_velocity_m_s > constraints.max_velocity_m_s + 1e-9 {
        issues.fail(
            "hydraulics",
            format!(
                "The peak velocity of {:.2} m/s exceeds the {:.2} m/s limit.",
                max_velocity_m_s, constraints.max_velocity_m_s
            ),
        );
    }
    if min_pressure_pa + 1e-3 < constraints.min_pressure_pa {
        issues.fail(
            "hydraulics",
            format!(
                "The minimum pressure of {:.1} kPa is below the {:.1} kPa limit.",
                min_pressure_pa / 1000.0,
                constraints.min_pressure_pa / 1000.0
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
                                "E{}: the NPSH margin is negative ({:.2} m).",
                                edge_hyd.edge_id, margin
                            ),
                        )
                        .edge_id = Some(edge_hyd.edge_id);
                }
            } else if edge_hyd.pump.as_ref().is_some_and(|point| !point.closed) {
                // Extrapolation and scaling can leave an operating pump without
                // NPSHr. A closed pump has no operating point to check.
                let id = edge_hyd.edge_id;
                issues
                    .fail(
                        "npsh",
                        format!("E{id}: the NPSH margin cannot be verified without NPSHr at the operating point."),
                    )
                    .edge_id = Some(id);
            }
        }
    }
    let clearance = check_clearance(net, constraints.min_clearance_m);
    if clearance.collision_count > 0 {
        issues.fail(
            "clearance",
            format!(
                "{} clearance {}: the minimum clearance of {:.0} mm is below {:.0} mm.",
                clearance.collision_count,
                if clearance.collision_count == 1 { "clash" } else { "clashes" },
                clearance.min_clearance_m * 1000.0,
                constraints.min_clearance_m * 1000.0
            ),
        );
    }
    let long_spans = long_span_edges(net);
    if !long_spans.is_empty() {
        let issue = issues.fail(
            "supports",
            format!(
                "{} {} the suggested maximum horizontal support span: {}.",
                long_spans.len(),
                if long_spans.len() == 1 { "run exceeds" } else { "runs exceed" },
                edge_list(&long_spans)
            ),
        );
        if long_spans.len() == 1 {
            issue.edge_id = Some(long_spans[0]);
        } else {
            issue.edge_ids.clone_from(&long_spans);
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
        require_npsh_positive: constraints.require_npsh_positive,
        hydraulics,
        thermal: thermal.hottest_profile,
        temperature_maps: thermal.maps,
        uncertified_thermal_conditions: thermal.uncertified_conditions,
        stress,
        clearance,
        long_span_edges: long_spans,
        max_velocity_m_s,
        min_pressure_pa,
        estimated_cost_usd: estimate_network_cost_usd(net),
        violations,
        issues,
    })
}

#[derive(Default)]
struct ThermalEvaluation {
    maps: Vec<TemperatureMap>,
    hottest_profile: Option<ThermalResult>,
    uncertified_conditions: Vec<String>,
}

// A single steady hydraulic field can mask different declared pressures. Keep
// the actual solve unchanged and identify which operating cycle it cannot prove.
fn review_shared_pressures(net: &PipingNetwork, opts: &StressOptions, defaults: &[EdgeId], stress: &mut StressResult) {
    if defaults.is_empty() || stress.condition_ranges.is_empty() {
        return;
    }
    let conditions: HashMap<_, _> = net.conditions.iter().map(|c| (c.id.as_str(), c)).collect();
    let defaults: HashSet<_> = defaults.iter().copied().collect();
    for pair in &mut stress.condition_ranges {
        let a = conditions[pair.from_condition.as_str()];
        let b = conditions[pair.to_condition.as_str()];
        let declared = |id: &str, nominal: f64, edge: EdgeId| {
            opts.edge_pressures_pa_by_condition.get(id).and_then(|m| m.get(&edge)).copied()
                .or_else(|| net.stress_data.cases.get(id)?.edges.get(&edge).map(|e| e.pressure_pa))
                .unwrap_or(nominal)
        };
        // Even a pair already held for effective changes can hide additional
        // differences on other runs. Preserve both kinds without double counting.
        let mut first = None;
        for row in &mut pair.edges {
            let edge = row.edge_id;
            if !defaults.contains(&edge) || row.pressure_change.is_some() {
                continue;
            }
            let pa = declared(&a.id, a.pressure_pa, edge);
            let pb = declared(&b.id, b.pressure_pa, edge);
            if pa == pb {
                continue;
            }
            row.pressure_change = Some(piping_stress::RangePressure {
                from_pa: pa,
                to_pa: pb,
                shared_hydraulic_pa: Some(opts.edge_pressures_pa[&edge]),
            });
            first.get_or_insert((edge, pa, pb));
        }
        if let Some((edge, pa, pb)) = first.filter(|_| pair.verified) {
            let diagnostic = piping_stress::SolverDiagnostic {
                code: "UnverifiedOperatingRange".into(),
                cases: vec![a.id.clone(), b.id.clone()],
                severity: "warning".into(),
                message: format!(
                    "Pressure differs on E{edge} in the inputs ({pa} to {pb} Pa). Shared hydraulic pressure ({:.1} Pa) masks this cycle. Check the actual pressures and support states independently. Different condition-specific pressures also require review.",
                    opts.edge_pressures_pa[&edge]
                ),
            };
            pair.verified = false;
            stress.passed = false;
            stress.warnings.push(diagnostic.summary());
            stress.solver_diagnostics.push(diagnostic);
        }
    }
}

fn evaluate_thermal(
    net: &PipingNetwork,
    hydraulics: &HydraulicResult,
    constraints: &CoupledConstraints,
    stress_opts: &mut StressOptions,
    issues: &mut Issues,
) -> Result<ThermalEvaluation, String> {
    let mut evaluation = ThermalEvaluation::default();
    if !constraints.couple_thermal_profile {
        return Ok(evaluation);
    }
    let opts = constraints.thermal_options.clone().unwrap_or_default();
    let mut profile_ids = HashSet::with_capacity(net.conditions.len());
    let conditions = net
        .conditions
        .iter()
        .map(Some)
        .chain(net.conditions.is_empty().then_some(None));
    for condition in conditions {
        let th = match condition {
            Some(cond) => solve_thermal_condition(net, hydraulics, cond, &opts)?,
            None => solve_thermal(net, hydraulics, &opts)?,
        };
        if !opts.source_temperatures_c.is_empty()
            || th.edges.iter().any(|e| e.mass_flow_kg_s.abs() > 0.0)
        {
            if let Some(cond) = condition {
                if !profile_ids.insert(&cond.id) {
                    return Err(format!("Duplicate operating condition id '{}'", cond.id));
                }
                let overrides = stress_opts
                    .edge_temperatures_c_by_condition
                    .entry(cond.id.clone())
                    .or_default();
                for edge in &th.edges {
                    // Generated profiles fill in only edges without a caller override.
                    if !stress_opts.edge_temperatures_c.contains_key(&edge.edge_id) {
                        overrides.entry(edge.edge_id).or_insert(edge.t_mean_c);
                    }
                }
            } else {
                for edge in &th.edges {
                    stress_opts
                        .edge_temperatures_c
                        .entry(edge.edge_id)
                        .or_insert(edge.t_mean_c);
                }
            }
        }

        if let Some(cond) = condition {
            let by_condition = stress_opts.edge_temperatures_c_by_condition.get(&cond.id);
            let case = net.stress_data.cases.get(&cond.id);
            evaluation.maps.push(TemperatureMap {
                condition_id: cond.id.clone(),
                converged: th.converged,
                certified: th.certificate.certified,
                edges: th.edges.iter().map(|e| RunTemperature {
                    edge_id: e.edge_id,
                    mean_fluid_c: e.t_mean_c,
                    stress_temperature_c: Some(
                        by_condition.and_then(|m| m.get(&e.edge_id))
                            .or_else(|| stress_opts.edge_temperatures_c.get(&e.edge_id))
                            .copied()
                            .or_else(|| case?.edges.get(&e.edge_id).map(|run| run.temperature_c))
                            .unwrap_or(cond.temperature_c),
                    ),
                    outer_surface_c: e.outer_surface_temp_c,
                    stagnant: e.mass_flow_kg_s == 0.,
                }).collect(),
            });
        }
        let reported_condition = condition.filter(|_| net.conditions.len() > 1);
        if let Some(cond) = reported_condition.filter(|_| !th.certificate.certified) {
            evaluation.uncertified_conditions.push(cond.id.clone());
        }
        let message = |message: String| match reported_condition {
            // The name the user gave, with the id when they differ: "Condition Upset (OPE2): …".
            Some(cond) if !cond.name.trim().is_empty() && cond.name != cond.id => {
                format!("Condition {} ({}): {message}", cond.name, cond.id)
            }
            Some(cond) => format!("Condition {}: {message}", cond.id),
            None => message,
        };
        if !th.converged {
            issues.fail(
                "thermal",
                message("The thermal solution did not converge.".to_string()),
            );
        }
        // Without enforcement the thermal solver's own warning already reports the hazard.
        if constraints.enforce_touch_temperature && !th.burn_hazard_edges.is_empty() {
            let issue = issues.fail(
                "thermal",
                message(format!(
                    "{} {} the safe outer-surface touch temperature: {}.",
                    th.burn_hazard_edges.len(),
                    if th.burn_hazard_edges.len() == 1 { "run exceeds" } else { "runs exceed" },
                    edge_list(&th.burn_hazard_edges)
                )),
            );
            if th.burn_hazard_edges.len() > 1 {
                issue.edge_ids.clone_from(&th.burn_hazard_edges);
            }
        }
        for warning in &th.warnings {
            issues.warn("thermal", message(warning.clone()));
        }
        if evaluation
            .hottest_profile
            .as_ref()
            .is_none_or(|prev| th.max_surface_temp_c > prev.max_surface_temp_c)
        {
            evaluation.hottest_profile = Some(th);
        }
    }
    Ok(evaluation)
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
            stress_limit_check: None,
            edge_ids: Vec::new(),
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
        Fluid, HydraulicNodeKind, MaterialGrade, MaterialSpec, OperatingCondition, PipingEdge,
        PipingNode,
    };
    use piping_stress::b31j::{
        allowable_displacement_range_mpa, cycle_factor_f, max_stress_range_factor,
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
    fn issue_metadata_tracks_the_evaluated_limit_and_runs() {
        let net = anchored_hot_water_line(40.);
        let constraints = CoupledConstraints {
            max_stress_ratio: 0.012345,
            ..Default::default()
        };
        let result = evaluate_coupled(&net, &constraints).unwrap();
        let estimate = result
            .issues
            .iter()
            .find(|i| i.stress_limit_check.is_some())
            .unwrap();
        assert_eq!(estimate.severity, IssueSeverity::Fail);
        assert_eq!(
            estimate.stress_limit_check,
            Some(StressLimitCheck::Estimate(0.012345))
        );
        assert!(estimate.edge_id.is_some());
        let spans = result
            .issues
            .iter()
            .find(|i| i.source == "supports")
            .unwrap();
        assert_eq!(spans.edge_ids, result.long_span_edges);
        assert_eq!(spans.edge_ids.len(), 2);
        assert!(spans.stress_limit_check.is_none());
        assert!(result.violations.contains(&spans.message));
    }

    #[test]
    fn warnings_name_their_node_when_they_lead_with_one() {
        assert_eq!(leading_node_id("Node 12: undeclared tee"), Some(12));
        assert_eq!(leading_node_id("Node x: nope"), None);
        assert_eq!(leading_node_id("OPE: Gap element 1 (nodes 8-2)"), None);
    }

    fn anchored_hot_water_line(span_m: f64) -> PipingNetwork {
        let mut materials = BTreeMap::new();
        materials.insert("a106".into(), MaterialSpec::a106_gr_b());

        let pipe = |id, from, to| PipingEdge {
            hydraulic_data: Default::default(),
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

        PipingNetwork {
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
                    position: [span_m, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 3,
                    name: Some("END".into()),
                    position: [2.0 * span_m, 0.0, 0.0],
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
        }
    }

    #[test]
    fn shared_hydraulic_pressure_cannot_hide_a_declared_cycle() {
        let mut net = anchored_hot_water_line(2.0);
        net.conditions[0].temperature_c = net.install_temperature_c;
        net.conditions.push(OperatingCondition {
            id: "OTHER".into(), pressure_pa: 1_000_000., ..net.conditions[0].clone()
        });
        let mut constraints = CoupledConstraints::default();
        let masked = evaluate_coupled(&net, &constraints).unwrap();
        assert!(!masked.feasible && !masked.stress.passed && !masked.stress.ranges_verified());
        assert_eq!(masked.violations.len(), 1);
        assert!(masked.issues.iter().any(|i| i.source == "range" && i.severity == IssueSeverity::Fail));
        assert!(masked.violations[0].contains("Shared hydraulic pressure"));
        for row in &masked.stress.condition_ranges[0].edges {
            let p = row.pressure_change.unwrap();
            assert_eq!((p.from_pa, p.to_pa), (2e6, 1e6));
            assert!(p.shared_hydraulic_pa.is_some());
        }
        // E1 has explicit pressures, E2 still inherits the common hydraulic field.
        constraints.stress_options = Some(StressOptions {
            edge_pressures_pa_by_condition: [
                ("OPE1".into(), [(1, 3e5)].into_iter().collect()),
                ("OTHER".into(), [(1, 6e5)].into_iter().collect()),
            ].into_iter().collect(),
            ..Default::default()
        });
        let mixed = evaluate_coupled(&net, &constraints).unwrap();
        let rows = &mixed.stress.condition_ranges[0].edges;
        let p = rows[0].pressure_change.unwrap();
        assert_eq!((p.from_pa, p.to_pa, p.shared_hydraulic_pa), (3e5, 6e5, None));
        assert_eq!(rows[1].pressure_change, masked.stress.condition_ranges[0].edges[1].pressure_change);
        assert_eq!(mixed.issues.iter().filter(|i| i.source == "range").count(), 1);
        constraints.stress_options = None;
        constraints.couple_edge_pressures = false;
        let explicit = evaluate_coupled(&net, &constraints).unwrap();
        assert!(!explicit.feasible && !explicit.stress.ranges_verified());
        assert!(!explicit.violations[0].contains("Shared hydraulic pressure"));
        constraints.couple_edge_pressures = true;
        constraints.stress_options = Some(StressOptions {
            edge_pressures_pa: [(1, 1e6), (2, 1e6)].into_iter().collect(),
            ..Default::default()
        });
        let fixed = evaluate_coupled(&net, &constraints).unwrap();
        assert!(fixed.feasible && fixed.stress.ranges_verified());
    }

    fn tabulated_pump_line() -> PipingNetwork {
        let mut net = anchored_hot_water_line(2.0);
        net.fluid = Fluid::water_20c();
        net.install_temperature_c = 20.0;
        net.conditions[0].temperature_c = net.install_temperature_c;
        let pump = &mut net.edges[1];
        pump.kind = EdgeKind::Pump {
            dn: 100,
            schedule: "40".into(),
            curve: Default::default(),
            suction_dn: None,
            discharge_dn: None,
        };
        let transfer = piping_ir::pumps::pump_catalog()
            .into_iter()
            .find(|entry| entry.id == "transfer")
            .unwrap();
        pump.hydraulic_data.pump_curve = Some(transfer.curve);
        net
    }

    #[test]
    fn active_pump_needs_npsh_at_its_operating_point() {
        let constraints = CoupledConstraints::default();
        let mut net = tabulated_pump_line();
        let baseline = evaluate_coupled(&net, &constraints).unwrap();
        assert!(baseline.feasible, "{:?}", baseline.violations);
        assert!(baseline.hydraulics.edges[1].npsh_margin_m.unwrap() > 0.0);

        net.edges[1].hydraulic_data.pump_curve.as_mut().unwrap().speed_ratio = 0.9;
        let scaled = evaluate_coupled(&net, &constraints).unwrap();
        assert_eq!(scaled.hydraulics.edges[1].npsh_margin_m, None);
        assert!(!scaled.feasible);
        let issue = scaled
            .issues
            .iter()
            .find(|i| i.severity == IssueSeverity::Fail)
            .unwrap();
        assert_eq!(issue.source, "npsh");
        assert_eq!(issue.edge_id, Some(2));
        assert!(issue.message.contains("NPSH margin"));
        assert_eq!(scaled.violations, std::slice::from_ref(&issue.message));

        let relaxed = CoupledConstraints {
            require_npsh_positive: false,
            ..constraints.clone()
        };
        let unchecked = evaluate_coupled(&net, &relaxed).unwrap();
        assert!(unchecked.feasible, "{:?}", unchecked.violations);
        assert_eq!(unchecked.hydraulics.edges, scaled.hydraulics.edges);
        assert!(!unchecked.require_npsh_positive);
        assert!(scaled.require_npsh_positive);

        net.edges[1].hydraulic_data.pump_curve.as_mut().unwrap().npsh_required_factor = Some(1.0);
        let checked = evaluate_coupled(&net, &constraints).unwrap();
        assert!(checked.feasible, "{:?}", checked.violations);
        assert!(checked.hydraulics.edges[1].npsh_margin_m.unwrap() > 0.0);

        net.edges[1].hydraulic_data.pump_curve.as_mut().unwrap().npsh_required_factor = Some(100.0);
        let negative = evaluate_coupled(&net, &constraints).unwrap();
        assert!(negative.hydraulics.edges[1].npsh_margin_m.unwrap() < 0.0);
        assert!(!negative.feasible);
        assert!(negative.violations[0].contains("NPSH margin is negative"));
        let waived = evaluate_coupled(&net, &relaxed).unwrap();
        assert!(waived.feasible, "{:?}", waived.violations);
        assert_eq!(waived.hydraulics.edges, negative.hydraulics.edges);
    }

    #[test]
    fn extrapolated_pump_cannot_pass_npsh_or_diameter_sizing() {
        let constraints = CoupledConstraints::default();
        let mut net = tabulated_pump_line();
        // The transfer curve ends at 12 L/s. Fixed demand keeps all trials beyond it.
        net.nodes[2].hydraulic = HydraulicNodeKind::Junction { demand_m3_s: 0.013 };
        let result = evaluate_coupled(&net, &constraints).unwrap();
        let point = result.hydraulics.edges[1].pump.as_ref().unwrap();
        assert!(point.outside_rated_flow && !point.closed);
        assert_eq!(point.npsh_margin_m, None);
        assert!(!result.feasible);
        assert_eq!(result.violations.len(), 1, "{:?}", result.violations);
        assert!(result.violations[0].contains("NPSH margin"));

        let sized = crate::optimize_diameters(&net, &constraints).unwrap();
        assert!(!sized.evaluation.feasible);
        assert!(sized.evaluation.violations.iter().any(|v| v.contains("NPSH margin")));
    }

    #[test]
    fn closed_pump_does_not_require_an_operating_npsh_margin() {
        let mut net = tabulated_pump_line();
        // Back pressure exceeds the pump's shutoff head.
        net.nodes[2].hydraulic = HydraulicNodeKind::Reservoir { total_head_m: 120.0 };
        let result = evaluate_coupled(&net, &CoupledConstraints::default()).unwrap();
        let point = result.hydraulics.edges[1].pump.as_ref().unwrap();
        assert!(point.closed);
        assert_eq!(point.npsh_margin_m, None);
        assert!(result.feasible, "{:?}", result.violations);
    }

    #[test]
    fn coupled_design_cannot_pass_with_an_initial_slope_only() {
        let mut net = anchored_hot_water_line(2.0);
        net.conditions[0].temperature_c = net.install_temperature_c;
        let constraints = CoupledConstraints::default();
        let baseline = evaluate_coupled(&net, &constraints).unwrap();
        assert!(baseline.feasible, "{:?}", baseline.violations);
        net.stress_data.bilinear_stops.insert(1, vec![piping_ir::BilinearStop {
            dof: 4,
            yield_load: Some(1000.0),
            second_stiffness: 1.0,
        }]);
        let review = evaluate_coupled(&net, &constraints).unwrap();
        assert!(!review.feasible);
        assert_eq!(review.violations, [piping_stress::BILINEAR_LIMITATION]);
    }

    fn hot_and_ambient_line() -> PipingNetwork {
        let mut net = anchored_hot_water_line(2.0);
        // Installation is between the operating temperatures, so neither individual
        // installation-to-operation range bounds the full operating cycle.
        net.install_temperature_c = 110.0;
        net.conditions[0].temperature_c = 200.0;
        net.conditions[0].name = "Hot 200C".into();
        net.conditions.push(OperatingCondition {
            id: "AMBIENT".into(),
            name: "Ambient".into(),
            temperature_c: 20.0,
            ..net.conditions[0].clone()
        });
        net
    }

    #[test]
    fn thermal_maps_keep_conditions_separate_and_follow_edge_ids() {
        let mut net = hot_and_ambient_line();
        net.edges.reverse();
        let eval = evaluate_coupled(&net, &CoupledConstraints::default()).unwrap();
        assert_eq!(eval.temperature_maps.len(), 2);
        for (map, condition) in eval.temperature_maps.iter().zip(&net.conditions) {
            let th = solve_thermal_condition(&net, &eval.hydraulics, condition, &ThermalOptions::default()).unwrap();
            assert_eq!(map.condition_id, condition.id);
            assert_eq!(map.certified, th.certificate.certified);
            assert_eq!(map.converged, th.converged);
            assert_eq!(map.edges.len(), th.edges.len());
            for edge in &map.edges {
                let expected = th.edges.iter().find(|e| e.edge_id == edge.edge_id).unwrap();
                assert_eq!(edge.mean_fluid_c, expected.t_mean_c);
                assert_eq!(edge.outer_surface_c, expected.outer_surface_temp_c);
            }
        }
        assert!(eval.temperature_maps[0].edges[0].mean_fluid_c > eval.temperature_maps[1].edges[0].mean_fluid_c);
        let off = CoupledConstraints { couple_thermal_profile: false, ..Default::default() };
        assert!(evaluate_coupled(&net, &off).unwrap().temperature_maps.is_empty());
    }

    #[test]
    fn stagnant_maps_distinguish_heat_transfer_from_stress_inputs() {
        let mut net = anchored_hot_water_line(2.);
        net.nodes.last_mut().unwrap().hydraulic = HydraulicNodeKind::Junction { demand_m3_s: 0. };
        net.conditions[0].temperature_c = 150.;
        let mut opts = StressOptions::default();
        opts.edge_temperatures_c.insert(1, 110.);
        opts.edge_temperatures_c_by_condition.insert(net.conditions[0].id.clone(), [(1, 125.)].into());
        let cfg = CoupledConstraints { stress_options: Some(opts), ..Default::default() };
        let eval = evaluate_coupled(&net, &cfg).unwrap();
        for row in &eval.temperature_maps[0].edges {
            assert!(row.stagnant);
            assert_eq!(row.stress_temperature_c, Some(if row.edge_id == 1 { 125. } else { 150. }));
            assert_ne!(Some(row.mean_fluid_c), row.stress_temperature_c);
        }
    }

    #[test]
    fn coupled_expansion_range_uses_hot_and_ambient_allowables() {
        let mut net = hot_and_ambient_line();
        let material = net.materials.get_mut("a106").unwrap();
        material.grade = MaterialGrade::Custom;
        material.sc_mpa = 138.0;
        material.sh_mpa = 100.0;
        let eval = evaluate_coupled(&net, &CoupledConstraints::default()).unwrap();

        let edge = &eval.stress.edges[0];
        let range = edge.se_range.as_ref().unwrap();
        assert_eq!(range.from_condition.as_deref(), Some("OPE1"));
        assert_eq!(range.to_condition, "AMBIENT");
        assert!(edge.se_mpa > 300.0, "S_E = {:.2} MPa", edge.se_mpa);
        let material = &net.materials["a106"];
        // Eq. (1d): the two ranges against the installed state, each about half the
        // OPE1–AMBIENT range, raise N to about 7000·(1 + 2·0.5³) = 8750.
        let n = edge.se_equivalent_cycles.expect("the smaller ranges raise N");
        assert!((8_000..9_500).contains(&n), "N = {n}");
        let f = cycle_factor_f(n, max_stress_range_factor(material, 200.0));
        let sa = allowable_displacement_range_mpa(f, 138.0, 100.0, edge.sl_mpa);
        assert!(
            (edge.sa_mpa - sa).abs() < 1e-8,
            "S_A = {:.2} MPa, expected {sa:.2}",
            edge.sa_mpa
        );
    }

    #[test]
    fn coupled_verdict_fails_when_only_the_hot_to_ambient_range_exceeds_the_limit() {
        let net = hot_and_ambient_line();
        let constraints = CoupledConstraints::default();
        for condition in &net.conditions {
            let mut single = net.clone();
            single.conditions = vec![condition.clone()];
            let eval = evaluate_coupled(&single, &constraints).unwrap();
            assert!(eval.feasible, "{}: {:?}", condition.id, eval.violations);
        }

        let eval = evaluate_coupled(&net, &constraints).unwrap();
        assert!(
            !eval.feasible,
            "coupled evaluation passed with S_E ratio {:.4}",
            eval.stress.max_se_ratio
        );
        assert!(eval.stress.max_se_ratio > constraints.max_stress_ratio);
        assert!(eval
            .violations
            .iter()
            .any(|v| v.starts_with("Code stress utilization")));
    }

    #[test]
    fn evaluate_coupled_feeds_thermal_cooling_and_hydraulic_pressure_into_stress() {
        // Long uninsulated hot water line (2 x 40 m = 80 m) at low flow rate so downstream
        // pipe cools noticeably relative to upstream pipe -> edge 2 has strictly lower SE than edge 1!
        let net = anchored_hot_water_line(40.0);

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
