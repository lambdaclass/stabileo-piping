use std::collections::BTreeMap;
use std::fmt::Write as _;

use piping_ir::{
    BranchType, EdgeId, EdgeKind, HydraulicNodeKind, NodeId, PipingNetwork, SupportKind, ValveCharacteristic,
    ValveFlowCoeff, ValveType,
};
use piping_optimize::CoupledEvaluation;
use piping_stress::api610::{Api610Basis, Api610Face};
use piping_stress::nozzles::{LocalStressCategory, VesselNozzleReport};

use crate::clauses::{matched_element_checks, write_clause_section, ReportExtras};

/// Render a deterministic, publication-ready Markdown engineering calculation report
/// from a `PipingNetwork` and its `CoupledEvaluation`.
pub fn render_markdown_report(net: &PipingNetwork, eval: &CoupledEvaluation) -> String {
    render_markdown_report_with(net, eval, &ReportExtras::default())
}

/// [`render_markdown_report`] with occasional and hydrotest results added to the per-element
/// code compliance table.
pub fn render_markdown_report_with(
    net: &PipingNetwork,
    eval: &CoupledEvaluation,
    extras: &ReportExtras,
) -> String {
    let mut out = String::with_capacity(8192);
    let ranges_verified = eval.stress.ranges_verified_for(net);
    // Pairing current loads or dimensions with previous values and certificates
    // would misrepresent the entire coupled evaluation, including clearance.
    if !eval.stress.matches_network(net) {
        let reason = if eval.stress.network_fingerprint.is_none() {
            "The evaluation has no network fingerprint."
        } else {
            "The evaluation belongs to a different network or revision."
        };
        let _ = writeln!(out, "# Piping Engineering Calculation Report\n");
        let _ = writeln!(out, "**Network:** {}  ", net.name);
        let _ = writeln!(out, "**Design Check:** INCOMPLETE  ");
        let _ = writeln!(out, "{reason} Recalculate before using the results.");
        if !eval.feasible && !range_review_only(eval, ranges_verified)
            && !npsh_review_only(eval) && !bend_review_only(eval)
        {
            let _ = writeln!(out, "\n**Previous evaluation:** FAIL");
        }
        return out;
    }

    let node_names: BTreeMap<NodeId, String> = net
        .nodes
        .iter()
        .map(|n| (n.id, n.name.clone().unwrap_or_else(|| format!("N{}", n.id))))
        .collect();
    let edge_names: BTreeMap<EdgeId, String> = net
        .edges
        .iter()
        .map(|e| (e.id, e.name.clone().unwrap_or_else(|| format!("E{}", e.id))))
        .collect();

    let _ = writeln!(out, "# Piping Engineering Calculation Report");
    let _ = writeln!(out);
    let _ = writeln!(out, "**Network:** {}  ", net.name);
    let _ = writeln!(out, "**IR Schema Version:** {}  ", net.version);
    let _ = writeln!(out, "**Design Check:** {}  ", design_check_label(eval, ranges_verified));
    if eval.stress.pump_checks.iter().any(|p| p.passed == Some(true) && p.requires_purchaser_approval) {
        let _ = writeln!(out, "**Pump review:** API 610 Annex F requires purchaser approval. See the pump cases below.  ");
    }
    let ignored = eval.stress.ignored_bends_for_review();
    if !ignored.is_empty() {
        let nodes = ignored.iter().map(|id| format!("N{id}")).collect::<Vec<_>>().join(", ");
        let _ = writeln!(out, "**Ignored bend radii:** {nodes}. Straight corners were solved. Review the geometry and recalculate before sign-off.  ");
    }
    if !eval.stress.unverified_sif_nodes.is_empty() {
        let nodes = eval.stress.unverified_sif_nodes.iter()
            .map(|id| format!("N{id}")).collect::<Vec<_>>().join(", ");
        let _ = writeln!(out, "**Unverified stress intensification factors:** {nodes}. Review junction geometry and factors before sign-off.  ");
    }
    let _ = writeln!(out, "**Certification:** {}  ", certification_label(eval));
    let _ = writeln!(
        out,
        "**Estimated Capital Cost:** ${:.2} USD",
        eval.estimated_cost_usd
    );
    let _ = writeln!(out);

    write_network_summary(&mut out, net, eval);
    write_hydraulic_section(&mut out, net, eval, &node_names, &edge_names);
    write_thermal_section(&mut out, net, eval, &edge_names);
    write_stress_section(&mut out, net, eval, ranges_verified, extras, &node_names, &edge_names);
    write_clearance_section(&mut out, net, eval, &edge_names);
    write_certificate_section(&mut out, eval, ranges_verified);
    write_disclaimer(&mut out);

    out
}

/// One reason the evaluation is not certified: a short label and the solver's own note.
struct CertificationGap {
    reason: String,
    detail: Option<String>,
}

/// Why the evaluation's results are not certified; empty when they are.
///
/// Certified means every solve the verdict rests on carries an a posteriori certificate:
/// the hydraulic mass/energy balance, the thermal energy balance (when the profile was
/// computed, since it sets the stress temperatures), and the stress solve with a certified
/// bound on the stress ratio. That covers floating-point solver error only, never modeling
/// error, and says nothing about whether the design passes: that is the design check.
/// `E13, E14, E15` for the report text.
fn edge_ids(ids: &[piping_ir::EdgeId]) -> String {
    ids.iter().map(|id| format!("E{id}")).collect::<Vec<_>>().join(", ")
}

fn certification_gaps(eval: &CoupledEvaluation) -> Vec<CertificationGap> {
    let mut gaps = Vec::new();
    let mut gap = |reason: &str, detail: Option<String>| {
        gaps.push(CertificationGap {
            reason: reason.to_string(),
            detail,
        })
    };
    let hyd = &eval.hydraulics;
    if !hyd.converged {
        gap("hydraulic solve did not converge", None);
    }
    if !hyd.certificate.certified {
        gap(
            "hydraulic certificate failed",
            Some(format!(
                "max mass residual {:.3e} m³/s, max energy residual {:.3e} m",
                hyd.certificate.max_mass_residual_m3_s, hyd.certificate.max_energy_residual_m
            )),
        );
    }
    if let Some(th) = &eval.thermal {
        if !th.converged {
            gap("thermal solve did not converge", None);
        }
        if !eval.uncertified_thermal_conditions.is_empty() {
            gap(
                "thermal certificate failed",
                Some(format!(
                    "operating conditions {}",
                    eval.uncertified_thermal_conditions.join(", ")
                )),
            );
        } else if !th.certificate.certified {
            gap(
                "thermal certificate failed",
                Some(format!(
                    "global energy balance error {:.3e} W",
                    th.certificate.global_energy_balance_error_w
                )),
            );
        }
    }
    let stress = &eval.stress;
    if !stress.bilinear_screens.is_empty() {
        gap("bilinear restraints held at initial stiffness", Some(piping_stress::BILINEAR_LIMITATION.into()));
    }
    let cert = &stress.certificate;
    if !stress.converged {
        gap("stress solve did not converge", None);
    }
    if !cert.linear_certified {
        gap(
            if stress.used_nonlinear_contact {
                "stress solve not certified (nonlinear contact)"
            } else {
                "stress solve not certified"
            },
            Some(cert.note.clone()),
        );
    } else if cert.max_ratio_upper_bound.is_none() {
        gap(
            "no certified bound on the stress ratio",
            Some(cert.note.clone()),
        );
    }
    gaps
}

// A review hold still blocks optimization. Do not describe it as an overload,
// or let it hide a separate violation (including a stricter project limit).
fn numerical_stress_checks_met(eval: &CoupledEvaluation) -> bool {
    let stress = &eval.stress;
    stress.converged
        && stress.max_ratio <= 1.0
        && stress.bilinear_screens.is_empty()
        && stress.edges.iter().all(|e| e.wall_and_temperature_ok())
        // For a bend hold, a non-enforced API 610 finding has its own row.
        // Require an explicit warning for that pump to treat it as advisory.
        && stress.pump_checks.iter().all(|p| {
            p.passed == Some(true)
                || (!stress.ignored_bend_nodes.is_empty()
                    && p.edge_id.is_some()
                    && eval.issues.iter().any(|issue| {
                        issue.source == "api610"
                            && issue.edge_id == p.edge_id
                            && issue.severity == piping_optimize::IssueSeverity::Warn
                    }))
        })
}

fn range_review_only(eval: &CoupledEvaluation, ranges_verified: bool) -> bool {
    !ranges_verified
        && numerical_stress_checks_met(eval)
        && !eval.violations.is_empty()
        && eval.issues.iter()
            .filter(|i| i.severity == piping_optimize::IssueSeverity::Fail)
            .map(|i| (i.source.as_str(), &i.message))
            .eq(eval.violations.iter().map(|v| ("range", v)))
}

// Missing pump data blocks design review without establishing a negative
// margin. A separate constraint violation must still take precedence.
fn npsh_review_only(eval: &CoupledEvaluation) -> bool {
    review_blockers_only(eval, "npsh")
}

fn bend_review_only(eval: &CoupledEvaluation) -> bool {
    // A legacy evaluation could pass despite the compiler warning.
    if eval.feasible {
        return !eval.stress.ignored_bends_for_review().is_empty();
    }
    review_blockers_only(eval, "ignoredBend") && numerical_stress_checks_met(eval)
}

fn review_blockers_only(eval: &CoupledEvaluation, source: &str) -> bool {
    let mut blockers = eval.issues.iter().filter(|i| i.severity == piping_optimize::IssueSeverity::Fail);
    let mut found = false;
    for message in &eval.violations {
        let Some(issue) = blockers.next() else { return false };
        if &issue.message != message || !matches!(issue.source.as_str(), "range" | "npsh" | "ignoredBend") {
            return false;
        }
        found |= issue.source == source;
    }
    found && blockers.next().is_none()
}

fn stress_status(eval: &CoupledEvaluation, ranges_verified: bool) -> &'static str {
    let stress = &eval.stress;
    if !stress.ignored_bends_for_review().is_empty() && numerical_stress_checks_met(eval) {
        return "INCOMPLETE";
    }
    check_status(stress.converged && stress.passed, eval, ranges_verified)
}

fn check_status(passed: bool, eval: &CoupledEvaluation, ranges_verified: bool) -> &'static str {
    if range_review_only(eval, ranges_verified) || (passed && !ranges_verified) {
        return "INCOMPLETE";
    }
    if !passed {
        "FAIL"
    } else if !eval.stress.unverified_sif_nodes.is_empty() {
        "INCOMPLETE"
    } else {
        "PASS"
    }
}

fn design_check_label(eval: &CoupledEvaluation, ranges_verified: bool) -> String {
    if bend_review_only(eval) {
        return "INCOMPLETE (ignored bend radii require geometry review)".into();
    }
    if npsh_review_only(eval) {
        return "INCOMPLETE (required NPSH margin unavailable, see pump operating points)".into();
    }
    if range_review_only(eval, ranges_verified) || (eval.feasible && !ranges_verified) {
        return "INCOMPLETE (operating range requires independent verification)".into();
    }
    let review = eval
        .issues
        .iter()
        .filter(|i| i.severity == piping_optimize::IssueSeverity::Warn)
        .count();
    if eval.feasible && !eval.stress.unverified_sif_nodes.is_empty() {
        return "INCOMPLETE (numerical constraints met; verify junction SIFs before sign-off)".into();
    }
    if eval.feasible {
        format!(
            "PASS (every constraint of the coupled evaluation is met; {review} engineering review item(s))"
        )
    } else {
        format!(
            "FAIL ({} constraint violation(s))",
            eval.violations.len().max(1)
        )
    }
}

fn certification_label(eval: &CoupledEvaluation) -> String {
    let gaps = certification_gaps(eval);
    if gaps.is_empty() {
        let solves = if eval.thermal.is_some() {
            "hydraulic, thermal and stress solves"
        } else {
            "hydraulic and stress solves"
        };
        format!(
            "CERTIFIED ({solves} certified a posteriori, with a certified stress-ratio bound; covers floating-point solver error only, not modeling error)"
        )
    } else {
        let reasons: Vec<_> = gaps.iter().map(|g| g.reason.as_str()).collect();
        format!("NOT CERTIFIED ({}; see §6)", reasons.join("; "))
    }
}

fn write_network_summary(out: &mut String, net: &PipingNetwork, eval: &CoupledEvaluation) {
    let total_length_m: f64 = net
        .edges
        .iter()
        .filter_map(|e| net.edge_length(e))
        .sum();
    let pump_count = net
        .edges
        .iter()
        .filter(|e| matches!(e.kind, EdgeKind::Pump { .. }))
        .count();
    let valve_count = net
        .edges
        .iter()
        .filter(|e| matches!(e.kind, EdgeKind::Valve { .. }))
        .count();
    let pipe_count = net.edges.len().saturating_sub(pump_count + valve_count);
    let support_count = net
        .nodes
        .iter()
        .filter(|n| !matches!(n.support, SupportKind::Free))
        .count();

    let _ = writeln!(out, "## 1. Network Summary");
    let _ = writeln!(out);
    let _ = writeln!(out, "| Parameter | Value |");
    let _ = writeln!(out, "|---|---|");
    let _ = writeln!(out, "| Nodes | {} |", net.nodes.len());
    let _ = writeln!(
        out,
        "| Edges | {} ({} pipes, {} pumps, {} valves) |",
        net.edges.len(),
        pipe_count,
        pump_count,
        valve_count
    );
    let _ = writeln!(out, "| Total Centerline Length | {:.2} m |", total_length_m);
    let _ = writeln!(out, "| Supported Nodes | {} |", support_count);
    let _ = writeln!(out, "| Defined Obstacles | {} |", net.obstacles.len());
    let _ = writeln!(
        out,
        "| Installation Temperature | {:.1} °C |",
        net.install_temperature_c
    );
    let hyd = &eval.hydraulics;
    let reference = hyd.reference_fluid;
    if reference.is_none() && hyd.edges.iter().any(|e| e.fluid_state.is_some()) {
        let _ = writeln!(out, "| Process Fluid | {} · Hydraulic reference unavailable |", net.fluid.name);
    } else {
        let (basis, liquid) = match reference {
            Some(state) => (
                format!("model at {:.2} °C and {:.3} kPa abs", state.temperature_c, state.pressure_abs_pa / 1000.0),
                state.properties,
            ),
            None => (String::from("constant properties"), net.fluid.constant_properties()),
        };
        let _ = writeln!(
            out,
            "| Process Fluid | {} · Hydraulic reference · {basis} · ρ = {:.3} kg/m³, μ = {:.3e} Pa·s, Pv = {:.3} kPa abs |",
            net.fluid.name, liquid.density_kg_m3, liquid.dynamic_viscosity_pa_s, liquid.vapor_pressure_pa / 1000.0
        );
    }
    if reference.is_some() || net.fluid.property_model.is_some() {
        let _ = writeln!(out, "| Stored fluid density | {:.3} kg/m³ · Default for static contents weight unless the section specifies a density |",
            net.fluid.density_kg_m3);
    }
    let _ = writeln!(
        out,
        "| Peak Pipe Velocity | {:.2} m/s |",
        eval.max_velocity_m_s
    );
    let _ = writeln!(
        out,
        "| Minimum Nodal Pressure | {:.1} kPa ({:.2} bar) |",
        eval.min_pressure_pa / 1000.0,
        eval.min_pressure_pa / 1.0e5
    );
    let _ = writeln!(
        out,
        "| Governing ASME B31.3 Stress Ratio | {:.3} (SL/Sh = {:.3}, SE/SA = {:.3}) |",
        eval.stress.max_ratio, eval.stress.max_sl_ratio, eval.stress.max_se_ratio
    );
    let _ = writeln!(out);

    if !net.conditions.is_empty() {
        let _ = writeln!(out, "### Operating Conditions");
        let _ = writeln!(out);
        let _ = writeln!(
            out,
            "| ID | Name | Temperature (°C) | Pressure (MPa) | Design Cycles |"
        );
        let _ = writeln!(out, "|---|---|---:|---:|---:|");
        for c in &net.conditions {
            let _ = writeln!(
                out,
                "| {} | {} | {:.1} | {:.3} | {} |",
                c.id,
                c.name,
                c.temperature_c,
                c.pressure_pa / 1.0e6,
                c.cycles
            );
        }
        let _ = writeln!(out);
    }

    if !net.materials.is_empty() {
        let _ = writeln!(out, "### Materials");
        let _ = writeln!(out);
        let _ = writeln!(
            out,
            "| Key | Specification | E_ambient (MPa) | Sc (MPa) | Sh @ OPE (MPa) | Density (kg/m³) |"
        );
        let _ = writeln!(out, "|---|---|---:|---:|---:|---:|");
        let ope_temp = net
            .conditions
            .first()
            .map(|c| c.temperature_c)
            .unwrap_or(net.install_temperature_c);
        let mut by_form = Vec::new();
        for (key, mat) in &net.materials {
            // The thickest wall of the material decides whether Table A-1M has a line per
            // product form (A312 TP321 over 10 mm); the check takes it edge by edge.
            let wall = net
                .edges
                .iter()
                .filter(|e| e.material == *key)
                .filter_map(|e| match &e.kind {
                    piping_ir::EdgeKind::Pipe { dn, schedule, .. } => {
                        piping_ir::lookup_pipe(*dn, schedule).map(|d| d.wall_m)
                    }
                    _ => None,
                })
                .fold(0.0_f64, f64::max);
            if mat.allowable_depends_on_product_form(wall) {
                by_form.push(key.as_str());
            }
            let form = match mat.product_form {
                Some(piping_ir::ProductForm::Seamless) => " (seamless)",
                Some(piping_ir::ProductForm::Welded) => " (welded)",
                None => "",
            };
            let _ = writeln!(
                out,
                "| {} | {}{} | {:.0} | {:.1} | {:.1} | {:.0} |",
                key,
                mat.name,
                form,
                mat.e_ambient(),
                mat.allowable_mpa_for_wall(net.install_temperature_c, wall),
                mat.allowable_mpa_for_wall(ope_temp, wall),
                mat.density_kg_m3
            );
        }
        let _ = writeln!(out);
        if !by_form.is_empty() {
            let _ = writeln!(
                out,
                "Table A-1M lists {} on a line per product form; Sc and Sh above are those of the thickest wall (seamless when the form is not recorded), and the check takes the line of each element's wall.",
                by_form.join(", ")
            );
            let _ = writeln!(out);
        }
    }
}

fn write_hydraulic_section(
    out: &mut String,
    net: &PipingNetwork,
    eval: &CoupledEvaluation,
    node_names: &BTreeMap<NodeId, String>,
    edge_names: &BTreeMap<EdgeId, String>,
) {
    let hyd = &eval.hydraulics;
    let cert = &hyd.certificate;

    let _ = writeln!(out, "## 2. Hydraulic Analysis");
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "- **Solver Convergence:** {} in {} iteration(s) (backend: `{}`)",
        if hyd.converged {
            "Converged"
        } else {
            "NOT CONVERGED"
        },
        hyd.iterations,
        cert.solver_backend
    );
    let _ = writeln!(
        out,
        "- **Hydraulic Certificate:** {} (max mass residual: {:.3e} m³/s, global balance error: {:.3e} m³/s, max energy residual: {:.3e} m)",
        if cert.certified { "CERTIFIED" } else { "FAILED" },
        cert.max_mass_residual_m3_s,
        cert.global_mass_balance_error_m3_s,
        cert.max_energy_residual_m
    );
    let _ = writeln!(out);

    // Node pressures & heads
    let _ = writeln!(out, "### Node Heads & Pressures");
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "| Node | Name | Type | Elev (m) | Total Head (m) | Pressure (kPa) | Pressure (bar) | Net Outflow (m³/s) |"
    );
    let _ = writeln!(out, "|---:|---|---|---:|---:|---:|---:|---:|");

    let node_hyd_map: BTreeMap<NodeId, _> = hyd.nodes.iter().map(|n| (n.node_id, n)).collect();
    for node in &net.nodes {
        let name = node_names.get(&node.id).map(String::as_str).unwrap_or("—");
        let kind_label = match node.hydraulic {
            HydraulicNodeKind::Reservoir { .. } => "Reservoir",
            HydraulicNodeKind::Tank { .. } => "Tank",
            HydraulicNodeKind::Junction { .. } => "Junction",
        };
        if let Some(nr) = node_hyd_map.get(&node.id) {
            let _ = writeln!(
                out,
                "| {} | {} | {} | {:.2} | {:.2} | {:.1} | {:.2} | {:.4} |",
                node.id,
                name,
                kind_label,
                nr.elevation_m,
                nr.total_head_m,
                nr.pressure_pa / 1000.0,
                nr.pressure_pa / 1.0e5,
                nr.net_outflow_m3_s
            );
        }
    }
    let _ = writeln!(out);

    let mut local = hyd.edges.iter().filter_map(|e| {
        let state = e.fluid_state?;
        (Some(state) != hyd.reference_fluid).then_some((e.edge_id, state))
    }).peekable();
    if local.peek().is_some() {
        let _ = writeln!(out, "### Local Liquid Properties\n");
        let _ = writeln!(out, "Property evaluation states that differ from the nodal reference. Use the node table for calculated pressures.\n");
        let _ = writeln!(out, "| Edge | T (°C) | Evaluation P (kPa abs) | ρ (kg/m³) | μ (Pa·s) | Pv (kPa abs) |");
        let _ = writeln!(out, "|---:|---:|---:|---:|---:|---:|");
        for (id, state) in local {
            let props = state.properties;
            let _ = writeln!(out, "| {id} | {:.2} | {:.3} | {:.3} | {:.3e} | {:.3} |",
                state.temperature_c, state.pressure_abs_pa / 1000.0, props.density_kg_m3,
                props.dynamic_viscosity_pa_s, props.vapor_pressure_pa / 1000.0);
        }
        let _ = writeln!(out);
    }

    // Pipe & edge flows and velocities
    let _ = writeln!(out, "### Edge Flows & Pipe Velocities\n");
    let _ = writeln!(out, "ΔH follows the edge from inlet node to outlet node on the hydraulic reference basis. It includes the density correction for elevation. See the equipment tables for developed pump head and valve differential.");
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "| Edge | Name | Size | Length (m) | Flow (m³/s) | Flow (m³/h) | Velocity (m/s) | ΔH ref (m) | Re | Friction f |"
    );
    let _ = writeln!(out, "|---:|---|---|---:|---:|---:|---:|---:|---:|---:|");

    let edge_hyd_map: BTreeMap<EdgeId, _> = hyd.edges.iter().map(|e| (e.edge_id, e)).collect();
    for edge in &net.edges {
        let name = edge_names.get(&edge.id).map(String::as_str).unwrap_or("—");
        let size_str = match &edge.kind {
            EdgeKind::Pipe { dn, schedule, .. } => format!("DN{dn} Sch {schedule}"),
            EdgeKind::Pump { dn, schedule, .. } => format!("Pump DN{dn}/{schedule}"),
            EdgeKind::Valve { dn, schedule, .. } => format!("Valve DN{dn}/{schedule}"),
        };
        let len_m = net.edge_length(edge).unwrap_or(0.0);
        if let Some(er) = edge_hyd_map.get(&edge.id) {
            let _ = writeln!(
                out,
                "| {} | {} | {} | {:.2} | {:.4} | {:.1} | {:.2} | {:.3} | {:.2e} | {:.4} |",
                edge.id,
                name,
                size_str,
                len_m,
                er.flow_m3_s,
                er.flow_m3_s * 3600.0,
                er.velocity_m_s,
                er.head_loss_m,
                er.reynolds,
                er.friction_factor
            );
        }
    }
    let _ = writeln!(out);

    // Pump operating points & NPSH margins
    let pump_edges: Vec<_> = net
        .edges
        .iter()
        .filter(|e| matches!(e.kind, EdgeKind::Pump { .. }))
        .collect();
    if !pump_edges.is_empty() {
        let _ = writeln!(out, "### Pump Operating Points & NPSH Margins");
        let _ = writeln!(out);
        let _ = writeln!(
            out,
            "| Edge | Pump | Flow (m³/s) | Head Gain (m) | NPSHa (m) | NPSHr (m) | NPSH Margin (m) | Status |"
        );
        let _ = writeln!(out, "|---:|---|---:|---:|---:|---:|---:|---|");

        for edge in pump_edges {
            let name = edge_names.get(&edge.id).map(String::as_str).unwrap_or("—");
            if let Some(er) = edge_hyd_map.get(&edge.id) {
                let (head, npshr, shut) = match (&er.pump, &er.parabolic_pump) {
                    (Some(point), _) => (point.head_m, point.npsh_required_m, point.closed),
                    (None, Some(point)) => {
                        let EdgeKind::Pump { curve, .. } = edge.kind else { continue };
                        (point.head_m, (!point.closed).then_some(curve.npsh_required_m), point.closed)
                    }
                    (None, None) if hyd.reference_fluid.is_none() && er.fluid_state.is_none()
                        && edge.hydraulic_data.fittings.is_empty() && edge.hydraulic_data.pump_curve.is_none()
                        && er.minor_loss_head_m.is_none() => {
                        // Legacy constant-density solve with no additional losses.
                        let EdgeKind::Pump { curve, .. } = edge.kind else { continue };
                        (Some(-er.head_loss_m), Some(curve.npsh_required_m), false)
                    }
                    (None, None) => (None, None, false),
                };
                let meters = |v: Option<f64>| v.map_or_else(|| "—".into(), |v| format!("{v:.2}"));
                let head_gain = meters(head);
                let npshr = meters(npshr);
                let npsha_str = er
                    .npsh_available_m
                    .map(|v| format!("{v:.2}"))
                    .unwrap_or_else(|| "—".into());
                let margin_str = er
                    .npsh_margin_m.filter(|_| !shut)
                    .map(|v| format!("{v:.2}"))
                    .unwrap_or_else(|| "—".into());
                let status = match er.npsh_margin_m {
                    _ if shut => "SHUT",
                    _ if head.is_none() => "INCOMPLETE",
                    Some(m) if m >= 0.0 => "PASS",
                    Some(_) => "CAVITATION RISK",
                    None if er.pump.is_some() && eval.require_npsh_positive => "INCOMPLETE",
                    None if er.pump.is_some() => "NOT REQUIRED",
                    None => "—",
                };
                let _ = writeln!(
                    out,
                    "| {} | {} | {:.4} | {} | {} | {} | {} | {} |",
                    edge.id, name, er.flow_m3_s, head_gain, npsha_str, npshr, margin_str, status
                );
            }
        }
        let _ = writeln!(out);
        for edge in &hyd.edges {
            if let Some(pump) = &edge.pump {
                if let (Some(eta), Some(bep)) = (pump.efficiency, pump.bep_percent) {
                    let _ = writeln!(out, "- Pump edge {} efficiency {:.1}%, operating at {:.1}% of BEP flow.", edge.edge_id, 100.0 * eta, bep);
                }
            }
        }
    }

    write_valve_table(out, net, &edge_hyd_map, edge_names);

    if !hyd.warnings.is_empty() {
        let _ = writeln!(out, "**Hydraulic Warnings:**");
        for w in &hyd.warnings {
            let _ = writeln!(out, "- {w}");
        }
        let _ = writeln!(out);
    }
}

/// One row per valve edge: its type and rating, the status the solver settled on, the
/// pressure drop across it and, for control valves, the setpoint and how well it is held.
fn write_valve_table(
    out: &mut String,
    net: &PipingNetwork,
    edge_hyd: &BTreeMap<EdgeId, &piping_hydraulics::EdgeHydraulicResult>,
    edge_names: &BTreeMap<EdgeId, String>,
) {
    let valves: Vec<_> = net
        .edges
        .iter()
        .filter_map(|e| match &e.kind {
            EdgeKind::Valve {
                open, control, ..
            } => Some((e, *open, control.as_ref())),
            _ => None,
        })
        .collect();
    if valves.is_empty() {
        return;
    }
    let _ = writeln!(out, "### Valves\n");
    let _ = writeln!(out, "Signed Δp follows the declared from-to direction and excludes the hydrostatic contribution of the local liquid.");
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "| Edge | Name | Type | Rating | Status | Flow (m³/h) | Δp (kPa) | Setpoint | Controlled | Residual | Equivalent Cv | Choked |"
    );
    let _ = writeln!(out, "|---:|---|---|---|---|---:|---:|---:|---:|---:|---:|---|");
    let dash = || "—".to_string();
    for (edge, open, control) in valves {
        let name = edge_names.get(&edge.id).map(String::as_str).unwrap_or("—");
        let Some(er) = edge_hyd.get(&edge.id) else { continue };
        let kind = match control.map(|c| c.valve_type) {
            None => "Isolation (K only)",
            Some(ValveType::Throttle) => "Throttle",
            Some(ValveType::Prv) => "PRV",
            Some(ValveType::Psv) => "PSV",
            Some(ValveType::Fcv) => "FCV",
            Some(ValveType::Check) => "Check",
        };
        let rating = match control {
            Some(c) => {
                let coeff = match c.flow_coeff {
                    Some(ValveFlowCoeff::Cv(v)) => format!("Cv {v}"),
                    Some(ValveFlowCoeff::Kv(v)) => format!("Kv {v}"),
                    None => "K only".to_string(),
                };
                if c.valve_type == ValveType::Throttle && c.flow_coeff.is_some() {
                    let characteristic = match c.characteristic {
                        ValveCharacteristic::Linear => "linear".to_string(),
                        ValveCharacteristic::EqualPercentage => format!("equal % (R = {})", c.rangeability),
                        ValveCharacteristic::QuickOpening => "quick opening".to_string(),
                    };
                    format!("{coeff}, {:.0}% open, {characteristic}", 100.0 * c.opening)
                } else {
                    coeff
                }
            }
            None => "K only".to_string(),
        };
        let v = er.valve.as_ref();
        let status = match v {
            Some(v) => format!("{:?}", v.status).to_uppercase(),
            None if open => "OPEN".into(),
            None => "CLOSED".into(),
        };
        let kpa = |p: f64| format!("{:.1}", p / 1000.0);
        let (setpoint, controlled, residual) = match v {
            Some(v) if v.setpoint_pa.is_some() => (
                v.setpoint_pa.map_or_else(dash, |p| format!("{} kPa", kpa(p))),
                v.controlled_pressure_pa.map_or_else(dash, |p| format!("{} kPa", kpa(p))),
                v.control_residual_pa.map_or_else(dash, |p| format!("{} kPa", kpa(p))),
            ),
            Some(v) if v.setpoint_m3_s.is_some() => (
                v.setpoint_m3_s.map_or_else(dash, |q| format!("{:.2} m³/h", q * 3600.0)),
                format!("{:.2} m³/h", er.flow_m3_s * 3600.0),
                v.control_residual_m3_s.map_or_else(dash, |q| format!("{:.3} m³/h", q * 3600.0)),
            ),
            _ => (dash(), dash(), dash()),
        };
        // Both valve records report signed pressure, with local lift removed.
        let dp = v.map(|v| v.dp_pa).or(er.isolation_dp_pa).or_else(|| {
            // Legacy constant-property result without loss details.
            (control.is_none() && er.fluid_state.is_none() && er.minor_loss_head_m.is_none())
                .then(|| piping_ir::units::head_m_to_pa(er.head_loss_m, net.fluid.density_kg_m3))
        }).map_or_else(dash, kpa);
        let cv = v.and_then(|v| v.equivalent_cv).map_or_else(dash, |c| format!("{c:.1}"));
        let choked = match v.and_then(|v| v.choked) {
            Some(true) => format!(
                "YES (limit {} kPa)",
                v.and_then(|v| v.choked_dp_limit_pa).map_or_else(dash, kpa)
            ),
            Some(false) => "no".into(),
            None => "not checked (no F_L)".into(),
        };
        let _ = writeln!(
            out,
            "| {} | {} | {} | {} | {} | {:.2} | {} | {} | {} | {} | {} | {} |",
            edge.id,
            name,
            kind,
            rating,
            status,
            er.flow_m3_s * 3600.0,
            dp,
            setpoint,
            controlled,
            residual,
            cv,
            choked
        );
    }
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "Δp is ρ·g·(H_from − H_to) across the valve. Residual: controlled value minus setpoint (about zero when ACTIVE). Cv/Kv use the incompressible, non-choked liquid relation; choked flow is only flagged when F_L is given."
    );
    let _ = writeln!(out);
}

fn write_thermal_section(
    out: &mut String,
    net: &PipingNetwork,
    eval: &CoupledEvaluation,
    edge_names: &BTreeMap<EdgeId, String>,
) {
    let _ = writeln!(out, "## 3. Thermal Analysis");
    let _ = writeln!(out);
    let Some(th) = &eval.thermal else {
        let _ = writeln!(
            out,
            "Thermal profile not computed (thermal coupling disabled): the stress analysis uses the operating-condition temperature on every edge, and no heat loss or surface temperature is reported."
        );
        let _ = writeln!(out);
        return;
    };
    let cert = &th.certificate;
    if net.conditions.len() > 1 {
        let _ = writeln!(out, "The thermal profile shown here has the highest outer surface temperature. Stress uses the thermal profile of each operating condition, subject to the stress options.");
        let _ = writeln!(out);
    }

    let _ = writeln!(
        out,
        "- **Solver Convergence:** {} in {} iteration(s) (backend: `{}`)",
        if th.converged {
            "Converged"
        } else {
            "NOT CONVERGED"
        },
        th.iterations,
        cert.solver_backend
    );
    let _ = writeln!(
        out,
        "- **Thermal Certificate:** {} (max nodal enthalpy residual: {:.3e} W, max edge heat-balance residual: {:.3e} W, global energy balance error: {:.3e} W)",
        if cert.certified { "CERTIFIED" } else { "FAILED" },
        cert.max_nodal_enthalpy_residual_w,
        cert.max_edge_heat_balance_residual_w,
        cert.global_energy_balance_error_w
    );
    let _ = writeln!(
        out,
        "- **Total Heat Loss:** {:.1} kW | **Max Outer Surface Temperature:** {:.1} °C | **Above Touch-Temperature Limit:** {}",
        th.total_heat_loss_kw,
        th.max_surface_temp_c,
        if th.burn_hazard_edges.is_empty() {
            "none".to_string()
        } else {
            format!(
                "{} {} ({})",
                th.burn_hazard_edges.len(),
                if th.burn_hazard_edges.len() == 1 { "run" } else { "runs" },
                edge_ids(&th.burn_hazard_edges)
            )
        }
    );
    let _ = writeln!(
        out,
        "- **Coupling:** mean edge temperatures replace the operating-condition temperature in the stress analysis when the network carries flow or source temperatures are given explicitly."
    );
    let _ = writeln!(out);

    let _ = writeln!(out, "### Edge Temperatures & Heat Loss");
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "| Edge | Name | Mass Flow (kg/s) | T in (°C) | T out (°C) | T mean (°C) | Outer Surface (°C) | Heat Loss (kW) | Touch |"
    );
    let _ = writeln!(out, "|---:|---|---:|---:|---:|---:|---:|---:|---|");
    let edge_map: BTreeMap<EdgeId, _> = th.edges.iter().map(|e| (e.edge_id, e)).collect();
    for edge in &net.edges {
        let Some(et) = edge_map.get(&edge.id) else {
            continue;
        };
        let name = edge_names.get(&edge.id).map(String::as_str).unwrap_or("—");
        let _ = writeln!(
            out,
            "| {} | {} | {:.3} | {:.1} | {:.1} | {:.1} | {:.1} | {:.3} | {} |",
            edge.id,
            name,
            et.mass_flow_kg_s,
            et.t_in_c,
            et.t_out_c,
            et.t_mean_c,
            et.outer_surface_temp_c,
            et.heat_loss_w / 1000.0,
            if et.touch_safe { "OK" } else { "HOT" }
        );
    }
    let _ = writeln!(out);

    if !th.warnings.is_empty() {
        let _ = writeln!(out, "**Thermal Warnings:**");
        for w in &th.warnings {
            let _ = writeln!(out, "- {w}");
        }
        let _ = writeln!(out);
    }
}

fn write_api610_section(out: &mut String, eval: &CoupledEvaluation) {
    let pumps = &eval.stress.pump_checks;
    let bend_hold = !eval.stress.ignored_bends_for_review().is_empty();
    if pumps.is_empty() {
        return;
    }
    let ratio = |r: Option<f64>| r.map_or("—".to_string(), |r| format!("{r:.3}"));
    let basis = |b: Api610Basis| match b {
        Api610Basis::Table5 => "Table 5",
        Api610Basis::AnnexF => "Annex F",
    };

    let _ = writeln!(out, "### API 610 Pump Nozzle Loads");
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "| Pump | Edge | Condition | Basis | Table 5 Ratio | Annex F Ratio | Centre F.3 / F.4 / F.5 | Governing Ratio | Status |"
    );
    let _ = writeln!(out, "|---|---:|---|---|---:|---:|---:|---:|---|");
    for p in pumps {
        let status = match p.passed {
            Some(true) if bend_hold => "INCOMPLETE (ignored bend)",
            Some(true) if p.requires_purchaser_approval => "PURCHASER APPROVAL REQUIRED (Annex F)",
            Some(true) => "PASS",
            Some(false) => "FAIL",
            None => "NOT EVALUATED",
        };
        let _ = writeln!(
            out,
            "| {} | {} | {} | {} | {} | {} | {} / {} / {} | {} | {} |",
            p.label,
            p.edge_id.map_or("—".to_string(), |e| e.to_string()),
            p.condition_id.as_deref().unwrap_or("—"),
            basis(p.basis),
            ratio(p.table5),
            ratio(p.annex_f),
            ratio(p.frca),
            ratio(p.myca),
            ratio(p.mrca),
            ratio(p.ratio),
            status
        );
    }
    let _ = writeln!(out);

    if pumps.iter().any(|p| !p.cases.is_empty()) {
        let _ = writeln!(out, "Pump cases (governing case first per pump)\n");
        let _ = writeln!(out, "| Edge | Condition | Load | Support state | Repeat | Table 5 | Annex F | Decision |");
        let _ = writeln!(out, "|---|---|---|---|---|---:|---:|---|");
        for p in pumps {
            for c in &p.cases {
                let decision = match c.passed {
                    Some(true) if bend_hold => "Incomplete (ignored bend)",
                    None => "Not evaluated",
                    Some(false) => "Fail",
                    Some(true) if c.requires_purchaser_approval => "Purchaser approval required",
                    Some(true) => "Within Table 5",
                };
                let _ = writeln!(out, "| {} | {} | {} | {:?} | {} | {} | {} | {} |",
                    p.edge_id.map_or("—".to_string(), |e| e.to_string()),
                    c.condition_id.replace('|', "\\|").replace(['\r', '\n'], " "),
                    if c.operating { "OPE" } else { "SUS" }, c.support_basis,
                    if c.frictionless_repeat { "μ=0" } else { "Base" },
                    ratio(c.table5), ratio(c.annex_f), decision);
            }
        }
        let _ = writeln!(out);
    }

    let _ = writeln!(
        out,
        "| Pump | Nozzle | DN | Face | Applied F_R (N) | Table 5 F_R (N) | Applied M_R (N·m) | Table 5 M_R (N·m) | Max Component Ratio (Table 5) | Annex F 2× Ratio | Annex F Interaction | Status |"
    );
    let _ = writeln!(
        out,
        "|---|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---|"
    );
    for p in pumps {
        for n in &p.nozzles {
            let face = match n.face {
                Api610Face::Unknown => "—",
                Api610Face::Top => "Top",
                Api610Face::Side => "Side",
                Api610Face::End => "End",
            };
            let status = match (n.table5_passed, n.annex_f_passed) {
                (Some(true), _) | (_, Some(true)) if bend_hold => "INCOMPLETE (ignored bend)",
                (Some(true), _) => "PASS (Table 5)",
                (_, Some(true)) => "Annex F only",
                (Some(false), _) | (_, Some(false)) => "FAIL",
                (None, None) => "NOT EVALUATED",
            };
            let _ = writeln!(
                out,
                "| {} | {} | {} | {} | {:.0} | {} | {:.0} | {} | {} | {} | {} | {} |",
                p.label,
                n.name,
                n.dn,
                face,
                n.applied.fr,
                n.table.map_or("—".to_string(), |t| format!("{:.0}", t.fr)),
                n.applied.mr,
                n.table.map_or("—".to_string(), |t| format!("{:.0}", t.mr)),
                ratio(n.table5),
                ratio(n.twice),
                ratio(n.interaction),
                status
            );
        }
    }
    let _ = writeln!(out);

    let notes: Vec<_> = pumps
        .iter()
        .flat_map(|p| {
            p.diagnostics
                .iter()
                .chain(p.nozzles.iter().flat_map(|n| n.diagnostics.iter()))
                .map(move |d| (p.label.as_str(), d))
        })
        .collect();
    if !notes.is_empty() {
        let _ = writeln!(out, "**API 610 Notes:**");
        for (label, d) in notes {
            let _ = writeln!(out, "- {label}: {d}");
        }
        let _ = writeln!(out);
    }
}

/// Inputs of the stress model that are not geometry or sizes: concentrated loads, imposed
/// support movements and declared branch connections. Omitted when there are none.
fn write_applied_loads(out: &mut String, net: &PipingNetwork, node_names: &BTreeMap<NodeId, String>) {
    let name = |id: NodeId| node_names.get(&id).cloned().unwrap_or_else(|| format!("N{id}"));
    let loaded: Vec<_> = net
        .nodes
        .iter()
        .filter(|n| n.external_load_kn.is_some_and(|l| l.iter().any(|v| *v != 0.0)))
        .collect();
    let moved: Vec<_> = net
        .nodes
        .iter()
        .filter(|n| n.imposed_displacement_m.is_some_and(|d| d.iter().any(|v| *v != 0.0)))
        .collect();
    let branches = &net.stress_data.branches;
    if loaded.is_empty() && moved.is_empty() && branches.is_empty() {
        return;
    }
    let _ = writeln!(out, "### Applied Loads, Imposed Movements & Branch Connections");
    let _ = writeln!(out);
    if !loaded.is_empty() {
        let _ = writeln!(out, "Concentrated loads, applied in the sustained and operating cases:");
        let _ = writeln!(out);
        let _ = writeln!(out, "| Node | FX (kN) | FY (kN) | FZ (kN) | MX (kN·m) | MY (kN·m) | MZ (kN·m) |");
        let _ = writeln!(out, "|---|---:|---:|---:|---:|---:|---:|");
        for n in &loaded {
            let l = n.external_load_kn.unwrap_or_default();
            let _ = writeln!(
                out,
                "| {} | {:.2} | {:.2} | {:.2} | {:.2} | {:.2} | {:.2} |",
                name(n.id), l[0], l[1], l[2], l[3], l[4], l[5]
            );
        }
        let _ = writeln!(out);
    }
    if !moved.is_empty() {
        let _ = writeln!(
            out,
            "Imposed movements (e.g. equipment nozzle growth), applied in the operating case on the directions the support restrains:"
        );
        let _ = writeln!(out);
        let _ = writeln!(out, "| Node | Support | DX (mm) | DY (mm) | DZ (mm) |");
        let _ = writeln!(out, "|---|---|---:|---:|---:|");
        for n in &moved {
            let d = n.imposed_displacement_m.unwrap_or_default();
            let support = match n.support {
                SupportKind::Free => "Free (movement not applied)",
                SupportKind::Anchor => "Anchor",
                SupportKind::Rest { .. } => "Rest",
                SupportKind::Guide { .. } => "Guide",
                SupportKind::LineStop { .. } => "Line stop",
                SupportKind::Spring { .. } => "Spring",
                SupportKind::Flexible { .. } => "Flexible",
            };
            let _ = writeln!(
                out,
                "| {} | {} | {:.1} | {:.1} | {:.1} |",
                name(n.id), support, d[0] * 1000.0, d[1] * 1000.0, d[2] * 1000.0
            );
        }
        let _ = writeln!(out);
    }
    if !branches.is_empty() {
        let _ = writeln!(out, "Declared branch connections (ASME B31J-2017 Table 1-1):");
        let _ = writeln!(out);
        for (id, kind) in branches {
            let label = match kind {
                BranchType::WeldingTee => "2.1 Welding tee meeting ASME B16.9",
                BranchType::ReinforcedTee => "2.2 Reinforced fabricated tee",
                BranchType::FabricatedTee => "2.3 Fabricated tee",
                BranchType::ExtrudedOutlet => "2.4 Extruded outlet",
                BranchType::ContourInsert => "2.5 Welded-in contour insert",
                BranchType::WeldedOnFitting => "2.6 Integrally reinforced branch welded-on fitting",
            };
            let _ = writeln!(out, "- {}: {label}", name(*id));
        }
        let _ = writeln!(out);
    }
}

fn write_stress_section(
    out: &mut String,
    net: &PipingNetwork,
    eval: &CoupledEvaluation,
    ranges_verified: bool,
    extras: &ReportExtras,
    node_names: &BTreeMap<NodeId, String>,
    edge_names: &BTreeMap<EdgeId, String>,
) {
    let stress = &eval.stress;
    let cert = &stress.certificate;

    let _ = writeln!(out, "## 4. ASME B31.3 Piping Stress Analysis");
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "- **Solver Status:** {} | **Code Check:** {} | **Contact Mode:** {}",
        if stress.converged {
            "Converged"
        } else {
            "NOT CONVERGED"
        },
        stress_status(eval, ranges_verified),
        if stress.used_nonlinear_contact {
            "Nonlinear gap/friction contact"
        } else {
            "Linear elastic"
        }
    );
    let _ = writeln!(
        out,
        "- **Peak Ratios:** $S_L / S_h$ = {:.3}, $S_E / S_A$ = {:.3}, Governing = {:.3} | **Max Displacement:** {:.2} mm",
        stress.max_sl_ratio,
        stress.max_se_ratio,
        stress.max_ratio,
        stress.max_displacement_m * 1000.0
    );
    let _ = writeln!(
        out,
        "- **Structural Certification:** {} ({})",
        match (cert.linear_certified, stress.used_nonlinear_contact) {
            (true, false) => "Interval-Certified Linear Solve",
            (true, true) => "Interval-Certified Final Contact State",
            (false, true) => "Nonlinear Contact (not certified)",
            (false, false) => "Uncertified Linear Solve",
        },
        cert.note
    );
    if let (Some(abs_b), Some(rel_b)) = (cert.abs_disp_bound_m, cert.rel_disp_bound) {
        let _ = writeln!(
            out,
            "  - Interval displacement error bounds: abs = {:.3e} m, rel = {:.3e}",
            abs_b, rel_b
        );
    }
    if let Some(ub) = cert.max_ratio_upper_bound {
        let _ = writeln!(
            out,
            "  - Certified stress utilization: computed {:.6}, certified upper bound {:.6} (solver floating-point error only; modeling error is not covered)",
            stress.max_ratio, ub
        );
    }
    // The allowance c the check used, read back from the pressure design (tm = t + c).
    let mut allowances: Vec<f64> = stress
        .edges
        .iter()
        .filter_map(|e| e.pressure_design.as_ref().map(|pd| ((pd.tm_m - pd.t_m) * 1e5).round() / 100.0))
        .collect();
    allowances.sort_by(f64::total_cmp);
    allowances.dedup();
    let allowance_text = match allowances.as_slice() {
        [] => None,
        [c] if *c <= 0.0 => Some("none (c = 0): S_L section moduli and the pressure-design thickness use the full nominal wall".to_string()),
        [c] => Some(format!("c = {c} mm on every run with a pressure design, taken off the nominal wall for the S_L section moduli (§320.1) and added to t (§304.1.1)")),
        many => Some(format!(
            "c from {} to {} mm, per run as entered, taken off the nominal wall for the S_L section moduli (§320.1) and added to t (§304.1.1)",
            many[0],
            many[many.len() - 1]
        )),
    };
    if let Some(text) = allowance_text {
        let _ = writeln!(out, "- **Wall Allowance (corrosion, erosion, mechanical):** {text}");
    }
    let _ = writeln!(out);

    write_applied_loads(out, net, node_names);

    // ASME B31.3 SL / SE / SA Stress Table
    let _ = writeln!(out, "### ASME B31.3 Stress Summary ($S_L$, $S_E$, $S_A$)");
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "| Edge | Name | $S_L$ (MPa) | $S_h$ (MPa) | $S_L/S_h$ | $S_E$ (MPa) | $S_A$ (MPa) | $S_E/S_A$ | $k$ | $i_i / i_o$ | Wall | Status |"
    );
    let _ = writeln!(
        out,
        "|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|"
    );

    let ignored = stress.ignored_bends_for_review();
    let stress_edge_map: BTreeMap<EdgeId, _> =
        stress.edges.iter().map(|e| (e.edge_id, e)).collect();
    for edge in &net.edges {
        let name = edge_names.get(&edge.id).map(String::as_str).unwrap_or("—");
        if let Some(es) = stress_edge_map.get(&edge.id) {
            let bend = !ignored.is_empty();
            let wall = if !es.pressure_thickness_ok { "FAIL" } else if bend { "INCOMPLETE" } else { "OK" };
            let passed = es.wall_and_temperature_ok() && es.governing_ratio <= 1.0;
            let status = match stress.sif_check(edge, passed) {
                Some(true) if bend => "INCOMPLETE (ignored bend)",
                None if bend => "INCOMPLETE (ignored bend and SIF)",
                Some(true) if !ranges_verified => "INCOMPLETE (range)",
                Some(true) => "PASS",
                Some(false) => "FAIL",
                None => "INCOMPLETE (SIF)",
            };
            let _ = writeln!(
                out,
                "| {} | {} | {:.2} | {:.1} | {:.3} | {:.2} | {:.1} | {:.3} | {:.2} | {:.2}/{:.2} | {} | {} |",
                edge.id,
                name,
                es.sl_mpa,
                es.sh_mpa,
                es.sl_ratio,
                es.se_mpa,
                es.sa_mpa,
                es.se_ratio,
                es.flexibility_factor_k,
                es.sif_in_plane,
                es.sif_out_plane,
                wall,
                status
            );
        }
    }
    let _ = writeln!(out);

    write_clause_section(out, &matched_element_checks(net, eval, extras), extras);

    // Support Reactions (with Em/Ea scaling per ASME B31.3 §319.5.1)
    let _ = writeln!(
        out,
        "### Support Reactions (Sustained & Operating with $E_m / E_a$ Scaling)"
    );
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "SUS is the installed support state. Where a support changes state between installation and operation, the sustained reaction with the operating support state held follows in parentheses."
    );
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "| Node | Name | Support | SUS Fz (kN) | OPE Fx (kN) | OPE Fy (kN) | OPE Fz (kN) | OPE |F| (kN) | OPE Mx/My/Mz (kN·m) | $E_m/E_a$ |"
    );
    let _ = writeln!(
        out,
        "|---:|---|---|---:|---:|---:|---:|---:|---:|---:|"
    );

    let rxn_map: BTreeMap<NodeId, _> = stress.reactions.iter().map(|r| (r.node_id, r)).collect();
    let mut wrote_support = false;
    for node in &net.nodes {
        if matches!(node.support, SupportKind::Free) {
            continue;
        }
        let Some(r) = rxn_map.get(&node.id) else {
            continue;
        };
        wrote_support = true;
        let name = node_names.get(&node.id).map(String::as_str).unwrap_or("—");
        let f = r.ope_force_kn;
        let m = r.ope_moment_knm;
        let f_mag = (f[0] * f[0] + f[1] * f[1] + f[2] * f[2]).sqrt();
        // SUS is the installed support state; the held operating state only where it differs.
        let sus_fz = match r.sus_held_force_kn {
            Some(held) => format!("{:.2} (held {:.2})", r.sus_force_kn[2], held[2]),
            None => format!("{:.2}", r.sus_force_kn[2]),
        };
        let _ = writeln!(
            out,
            "| {} | {} | {} | {} | {:.2} | {:.2} | {:.2} | {:.2} | {:.2} / {:.2} / {:.2} | {:.4} |",
            node.id,
            name,
            support_kind_label(&node.support),
            sus_fz,
            f[0],
            f[1],
            f[2],
            f_mag,
            m[0],
            m[1],
            m[2],
            r.reaction_modulus_ratio
        );
    }
    if !wrote_support {
        let _ = writeln!(
            out,
            "| — | _No restrained nodes_ | — | — | — | — | — | — | — | — |"
        );
    }
    let _ = writeln!(out);

    write_displacement_table(out, net, stress, node_names);

    write_api610_section(out, eval);

    if !stress.warnings.is_empty() {
        let _ = writeln!(out, "**Stress Warnings:**");
        for w in &stress.warnings {
            let _ = writeln!(out, "- {w}");
        }
        let _ = writeln!(out);
    }
    write_pressure_changes(out, stress);
    write_solver_diagnostics(out, stress);
}

/// List the pressure basis for each affected run, including changes hidden by hydraulic coupling.
fn write_pressure_changes(out: &mut String, stress: &piping_stress::StressResult) {
    let mut header = false;
    for pair in &stress.condition_ranges {
        let clean = |s: &str| s.replace('|', "\\|").replace(['\r', '\n'], " ");
        for edge in &pair.edges {
            let Some(p) = edge.pressure_change else { continue };
            if !header {
                let _ = writeln!(out, "### Pressure changes between operating conditions\n");
                let _ = writeln!(out, "Review the entire range, including unchanged runs. Applied rows show pressures used in the stress solve. Masked rows show input pressures and the shared hydraulic pressure used for both conditions. All pressures are gauge values.\n");
                let _ = writeln!(out, "| From | To | Run | Basis | From (Pa) | To (Pa) | Change (Pa) | Shared (Pa) |");
                let _ = writeln!(out, "|---|---|---|---|---:|---:|---:|---:|");
                header = true;
            }
            let (basis, shared) = match p.shared_hydraulic_pa {
                Some(value) => ("Masked", value.to_string()),
                None => ("Applied", "—".into()),
            };
            let _ = writeln!(out, "| {} | {} | E{} | {basis} | {} | {} | {} | {shared} |",
                clean(&pair.from_condition), clean(&pair.to_condition), edge.edge_id,
                p.from_pa, p.to_pa, p.to_pa - p.from_pa);
        }
    }
    if header {
        let _ = writeln!(out);
    }
}

/// The structural solver's own warnings: first those that put its numbers in doubt, then the
/// notes, one line per kind with how many times it came up.
fn write_solver_diagnostics(out: &mut String, stress: &piping_stress::StressResult) {
    if stress.solver_diagnostics.is_empty() {
        return;
    }
    let _ = writeln!(out, "**Structural Solver Diagnostics:**");
    for d in stress.solver_diagnostics.iter().filter(|d| d.needs_review()) {
        let _ = writeln!(out, "- **Review before sign-off:** {}", d.summary());
    }
    for d in stress.solver_diagnostics.iter().filter(|d| d.is_caution()) {
        let _ = writeln!(out, "- **Caution:** {}", d.summary());
    }
    let mut notes: Vec<(String, usize, &str)> = Vec::new();
    for d in stress.solver_diagnostics.iter().filter(|d| !d.needs_review() && !d.is_caution()) {
        let kind = d.known_issue_id().unwrap_or(&d.code).to_string();
        match notes.iter_mut().find(|n| n.0 == kind) {
            Some(n) => n.1 += 1,
            None => notes.push((kind, 1, &d.message)),
        }
    }
    for (kind, count, first) in notes {
        let more = if count > 1 { format!(" ({count} like this)") } else { String::new() };
        let _ = writeln!(out, "- Note, {kind}{more}: {first}");
    }
    let _ = writeln!(out);
}

/// Nodal displacement table: SUS (installed), OPE and EXP = OPE - SUS translations, and OPE
/// rotations, in global axes. Bend corners appear as their near, mid and far points.
fn write_displacement_table(
    out: &mut String,
    net: &PipingNetwork,
    stress: &piping_stress::StressResult,
    node_names: &BTreeMap<NodeId, String>,
) {
    if stress.displacements.is_empty() {
        return;
    }
    let _ = writeln!(out, "### Nodal Displacements");
    let _ = writeln!(out);
    let scope = match &stress.governing_condition_id {
        Some(id) => format!(" of the governing condition `{id}` (every condition's are in the JSON result, `conditionDisplacements`)"),
        None => String::new(),
    };
    let _ = writeln!(
        out,
        "Displacements{scope} in global axes (Z up): translations in mm, rotations in degrees. SUS is the installed support state; EXP = OPE − SUS is the displacement range. Where a support changes state, the sustained displacement with the operating support state held follows in parentheses. A bend appears at its near tangent point (on the edge carrying the bend radius), arc midpoint and far tangent point instead of its corner node."
    );
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "| Node | Name | Point | SUS dx / dy / dz (mm) | OPE dx / dy / dz (mm) | EXP dx / dy / dz (mm) | OPE rx / ry / rz (°) |"
    );
    let _ = writeln!(out, "|---:|---|---|---:|---:|---:|---:|");
    let mm = |v: [f64; 3]| format!("{:.2} / {:.2} / {:.2}", v[0] * 1e3, v[1] * 1e3, v[2] * 1e3);
    let order: BTreeMap<NodeId, usize> = net.nodes.iter().enumerate().map(|(i, n)| (n.id, i)).collect();
    let mut rows: Vec<_> = stress.displacements.iter().collect();
    rows.sort_by_key(|d| order.get(&d.node_id).copied().unwrap_or(usize::MAX));
    for d in rows {
        let name = node_names.get(&d.node_id).map(String::as_str).unwrap_or("—");
        let point = match d.bend_point {
            None => "node",
            Some(piping_stress::BendPoint::Near) => "bend near",
            Some(piping_stress::BendPoint::Mid) => "bend mid",
            Some(piping_stress::BendPoint::Far) => "bend far",
        };
        let sus = match &d.sus_held {
            Some(h) => format!("{} (held {})", mm(d.sus.translation_m), mm(h.translation_m)),
            None => mm(d.sus.translation_m),
        };
        let r = d.ope.rotation_rad.map(f64::to_degrees);
        let _ = writeln!(
            out,
            "| {} | {} | {} | {} | {} | {} | {:.4} / {:.4} / {:.4} |",
            d.node_id,
            name,
            point,
            sus,
            mm(d.ope.translation_m),
            mm(d.exp.translation_m),
            r[0],
            r[1],
            r[2]
        );
    }
    let _ = writeln!(out);
}

fn write_clearance_section(
    out: &mut String,
    net: &PipingNetwork,
    eval: &CoupledEvaluation,
    edge_names: &BTreeMap<EdgeId, String>,
) {
    let clr = &eval.clearance;

    let _ = writeln!(out, "## 5. Spatial Clearance, Obstacles & Support Spans");
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "- **Clearance Status:** {} ({} collision(s), minimum net clearance: {:.3} m)",
        if clr.collision_count == 0 {
            "CLEAR"
        } else {
            "CLASH DETECTED"
        },
        clr.collision_count,
        clr.min_clearance_m
    );
    let _ = writeln!(
        out,
        "- **Horizontal Support Span Check (ASME B31.1 Table 121.5):** {}",
        if eval.long_span_edges.is_empty() {
            "PASS (all horizontal spans within limits)".into()
        } else {
            format!(
                "FAIL ({} long {}: {})",
                eval.long_span_edges.len(),
                if eval.long_span_edges.len() == 1 { "span" } else { "spans" },
                edge_ids(&eval.long_span_edges)
            )
        }
    );
    let _ = writeln!(out);

    if !net.obstacles.is_empty() {
        let _ = writeln!(out, "### Defined Obstacles");
        let _ = writeln!(out);
        let _ = writeln!(
            out,
            "| ID | Name | Min Corner [x, y, z] (m) | Max Corner [x, y, z] (m) | Margin (m) |"
        );
        let _ = writeln!(out, "|---|---|---|---|---:|");
        for obs in &net.obstacles {
            let _ = writeln!(
                out,
                "| {} | {} | [{:.2}, {:.2}, {:.2}] | [{:.2}, {:.2}, {:.2}] | {:.2} |",
                obs.id,
                obs.name,
                obs.min[0],
                obs.min[1],
                obs.min[2],
                obs.max[0],
                obs.max[1],
                obs.max[2],
                obs.margin_m
            );
        }
        let _ = writeln!(out);
    }

    if !clr.colliding_edges.is_empty() {
        let _ = writeln!(out, "### Detected Clearances Below Threshold");
        let _ = writeln!(out);
        let _ = writeln!(out, "| Edge | Name | Interference Details |");
        let _ = writeln!(out, "|---:|---|---|");
        for (eid, detail) in &clr.colliding_edges {
            let name = edge_names.get(eid).map(String::as_str).unwrap_or("—");
            let _ = writeln!(out, "| {} | {} | {} |", eid, name, detail);
        }
        let _ = writeln!(out);
    }
}

fn write_certificate_section(out: &mut String, eval: &CoupledEvaluation, ranges_verified: bool) {
    let _ = writeln!(out, "## 6. Compliance Summary & Certification");
    let _ = writeln!(out);
    let _ = writeln!(out, "| Check | Status |");
    let _ = writeln!(out, "|---|---|");
    let _ = writeln!(
        out,
        "| Hydraulic Solver & Mass/Energy Certificate | {} |",
        if eval.hydraulics.converged && eval.hydraulics.certificate.certified {
            "PASS"
        } else {
            "FAIL"
        }
    );
    let _ = writeln!(
        out,
        "| ASME B31.3 Stress & Wall Thickness | {} |",
        stress_status(eval, ranges_verified)
    );
    let _ = writeln!(
        out,
        "| 3D Obstacle & Pipe-to-Pipe Clearance | {} |",
        if eval.clearance.collision_count == 0 {
            "PASS"
        } else {
            "FAIL"
        }
    );
    let _ = writeln!(
        out,
        "| ASME B31.1 Horizontal Support Spans | {} |",
        if eval.long_span_edges.is_empty() {
            "PASS"
        } else {
            "FAIL"
        }
    );
    let pumps = &eval.stress.pump_checks;
    let bend_hold = !eval.stress.ignored_bends_for_review().is_empty();
    let api610 = if pumps.is_empty() {
        "N/A (no pumps)"
    } else if pumps.iter().any(|p| p.passed == Some(false)) {
        "FAIL"
    } else if pumps.iter().any(|p| p.passed.is_none()) {
        "NOT EVALUATED"
    } else if bend_hold {
        "INCOMPLETE (ignored bend)"
    } else if pumps.iter().any(|p| p.requires_purchaser_approval) {
        "PURCHASER APPROVAL REQUIRED (Annex F)"
    } else {
        "PASS"
    };
    let _ = writeln!(out, "| API 610 Pump Nozzle Loads | {api610} |");
    let gaps = certification_gaps(eval);
    let _ = writeln!(
        out,
        "| **Overall Coupled Evaluation** | **{}**, {} |",
        if npsh_review_only(eval) || bend_review_only(eval) {
            "INCOMPLETE"
        } else {
            check_status(eval.feasible, eval, ranges_verified)
        },
        if gaps.is_empty() && bend_hold {
            "CERTIFIED (solver error only, geometry review required)"
        } else if gaps.is_empty() {
            "CERTIFIED"
        } else {
            "NOT CERTIFIED"
        }
    );
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "The design check and the certification are separate statements. The design check says whether every constraint of the coupled evaluation is met. Certification says whether the numbers behind it carry an a posteriori bound on the solvers' floating-point error; it never covers modeling error."
    );
    if !gaps.is_empty() {
        let _ = writeln!(out);
        let _ = writeln!(out, "**Not certified because:**");
        for g in &gaps {
            match &g.detail {
                Some(d) => {
                    let _ = writeln!(out, "- {}: {d}", g.reason);
                }
                None => {
                    let _ = writeln!(out, "- {}", g.reason);
                }
            }
        }
    }
    let _ = writeln!(out);

    if eval.violations.is_empty() {
        let _ = writeln!(out, "**Constraint Violations:** None (0).");
    } else {
        let _ = writeln!(out, "**Constraint Violations ({}):**", eval.violations.len());
        for v in &eval.violations {
            let _ = writeln!(out, "- {v}");
        }
    }
    let review: Vec<_> = eval
        .issues
        .iter()
        .filter(|i| i.severity != piping_optimize::IssueSeverity::Fail)
        .collect();
    if !review.is_empty() {
        let _ = writeln!(out);
        let _ = writeln!(out, "**Engineering Review Items ({}):**", review.len());
        for i in review {
            let _ = writeln!(out, "- [{}] {}", i.source, i.message);
        }
    }
    let _ = writeln!(out);
}

fn write_disclaimer(out: &mut String) {
    let _ = writeln!(out, "## 7. Scope & Engineering Assumptions");
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "This report covers the coupled evaluation only. Items listed below as not included are not checked here, and the design check above says nothing about them; the separate commands named for each carry their own verdicts."
    );
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "1. **Hydraulics:** Steady-state, incompressible, single-phase Newtonian flow solved via the Todini-Pilati Global Gradient Algorithm (GGA) with Darcy-Weisbach Colebrook-White friction and lumped minor-loss coefficients ($K$); pumps are checked for static NPSH margin. Not included in this evaluation: hydraulic transients and water hammer (`analyzeSurge`), two-phase flow (`analyzeMultiphase`)."
    );
    let _ = writeln!(
        out,
        "2. **Thermal:** When thermal coupling is enabled, steady-state 1D radial heat transfer and nodal enthalpy mixing (`solveThermal`) set the mean temperature of each edge for the stress analysis; otherwise the operating-condition temperature is used."
    );
    let _ = writeln!(
        out,
        "3. **Stress Analysis (ASME B31.3 / B31J):** 3D beam finite-element analysis (linear elastic, with nonlinear gap/friction contact for rest, guide, and line-stop supports) evaluating sustained stress ($S_L \\le S_h$), thermal expansion displacement stress range ($S_E \\le S_A$), minimum pressure wall thickness, $E_m / E_a$ hot-to-cold modulus scaling on support reactions per ASME B31.3 §319.5.1, and API 610 nozzle loads of the pumps in the network. Occasional load cases and the hydrostatic test enter this report only when `generateReport` is given `occasional` cases or a `hydrotestPressurePa` (rows in the per-element code compliance table). Not included in this evaluation: occasional loads (`solveOccasional`, `solveWindAsce7`, `solveSeismicAsce7`, `solveSlugOccasional`, and surge leg forces through `analyzeSurge`), dynamic response (`solveModal`, `solveResponseSpectrum`), hydrostatic test (`solveHydrotest`), flange leakage (`checkFlangeLeakage`), pump nozzles screened with explicit pump axes and centre (`checkApi610`), pipeline codes B31.4 / B31.8 (`checkPipelineCode`), expansion joints (`evaluateExpansionJoints`), and local vessel-shell stresses at nozzles (`checkVesselNozzles`: ASME VIII-2 Part 5 elastic stress classification on a shell finite-element model of a radial nozzle on a cylinder, $P_L \\le 1.5S$ and $P_L+P_b+Q \\le 3S$; it is not WRC 107/537 or WRC 297). Not available from any command: creep-range design."
    );
    let _ = writeln!(
        out,
        "4. **Engineering Responsibility:** These calculations are intended for automated sizing, coupled optimization, and preliminary engineering verification. Final Issued-for-Construction (IFC) piping designs must be independently reviewed and stamped by a licensed Professional Engineer (PE) in accordance with governing codes and project specifications."
    );
}

/// Render the result of `checkVesselNozzles` as a Markdown section.
pub fn render_vessel_nozzle_markdown(report: &VesselNozzleReport) -> String {
    let mut out = String::with_capacity(2048);
    let verdict = match report.passed {
        Some(true) => "PASS",
        Some(false) => "FAIL",
        None => "INCOMPLETE",
    };
    let _ = writeln!(out, "## Vessel Nozzle Shell Check (ASME VIII-2 Part 5, elastic)");
    let _ = writeln!(out);
    let _ = writeln!(out, "**Verdict:** {verdict}  ");
    if let Some(r) = report.max_ratio {
        let _ = writeln!(out, "**Largest ratio:** {:.3}  ", r);
    }
    let _ = writeln!(
        out,
        "Elastic stress classification on a shell finite-element model (MITC4/DKT) of a radial nozzle on a cylindrical shell, with the nozzle neck rigid at the intersection. Near the nozzle, shell membrane stress is classified $P_L$ and shell bending $Q$ (Table 5.6). $P_L$ is limited to $1.5S$ and the $P_L+P_b+Q$ range to $3S$, the smaller candidates of $S_{{PL}}$ (5.2.2.4, Eq. 5.2) and $S_{{PS}}$ (5.5.6.1). This is not WRC 107/537 or WRC 297, and it does not claim full code compliance."
    );
    let _ = writeln!(out);
    for w in &report.warnings {
        let _ = writeln!(out, "> **Warning:** {w}");
        let _ = writeln!(out);
    }
    for n in &report.nozzles {
        let title = if n.name.is_empty() { format!("Node {}", n.node_id) } else { format!("{} (node {})", n.name, n.node_id) };
        let _ = writeln!(out, "### {title}");
        let _ = writeln!(out);
        let s = &n.spec;
        let _ = writeln!(
            out,
            "Shell OD {:.1} mm × {:.1} mm, nozzle OD {:.1} mm, S = {:.1} MPa{}.",
            s.vessel_od_m * 1000.0,
            s.vessel_wall_m * 1000.0,
            s.nozzle_od_m * 1000.0,
            s.allowable_mpa,
            if n.flexibility_applied { ", shell stiffness applied to the stress model" } else { "" }
        );
        let _ = writeln!(out);
        if let Some(e) = &n.error {
            let _ = writeln!(out, "Not checked: {e}.");
            let _ = writeln!(out);
            continue;
        }
        let _ = writeln!(out, "| Case | Category | P (MPa) | Membrane (MPa) | Membrane + bending (MPa) | Limit (MPa) | Ratio | Check |");
        let _ = writeln!(out, "|---|---|---:|---:|---:|---:|---:|---|");
        for c in &n.cases {
            let cat = match c.category {
                LocalStressCategory::Pl => "PL",
                LocalStressCategory::PlPbQ => "PL+Pb+Q",
            };
            let _ = writeln!(
                out,
                "| {} | {} | {:.3} | {:.1} | {:.1} | {:.1} | {:.3} | {} |",
                c.label,
                cat,
                c.pressure_mpa,
                c.membrane_mpa,
                c.membrane_bending_mpa,
                c.limit_mpa,
                c.ratio,
                if c.passed { "PASS" } else { "FAIL" }
            );
        }
        let _ = writeln!(out);
        if let Some(k) = &n.stiffness {
            let _ = writeln!(
                out,
                "Shell stiffness at the nozzle: radial {:.4e} kN/m, longitudinal shear {:.4e} kN/m, circumferential shear {:.4e} kN/m, torsion {:.4e} kN·m/rad, longitudinal moment {:.4e} kN·m/rad, circumferential moment {:.4e} kN·m/rad.",
                k.radial, k.longitudinal_shear, k.circumferential_shear, k.torsion, k.longitudinal_moment, k.circumferential_moment
            );
            let _ = writeln!(out);
        }
        for note in &n.notes {
            let _ = writeln!(out, "- {note}");
        }
        let _ = writeln!(out);
    }
    out
}

fn support_kind_label(kind: &SupportKind) -> &'static str {
    match kind {
        SupportKind::Free => "Free",
        SupportKind::Anchor => "Anchor",
        SupportKind::Rest { .. } => "Rest",
        SupportKind::Guide { .. } => "Guide",
        SupportKind::LineStop { .. } => "LineStop",
        SupportKind::Spring { .. } => "Spring",
        SupportKind::Flexible { .. } => "Flexible",
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_report_lists_applied_loads_movements_and_branch_types() {
        let mut net = crate::pump_to_vessel_example();
        let anchor = net.nodes.iter().position(|n| n.support == piping_ir::SupportKind::Anchor).unwrap();
        net.nodes[anchor].imposed_displacement_m = Some([0.0, 0.025, 0.0]);
        let free = net.nodes.iter().position(|n| n.support == piping_ir::SupportKind::Free).unwrap();
        net.nodes[free].external_load_kn = Some([0.0, 0.0, -5.5, 0.0, 0.0, 0.0]);
        let free_id = net.nodes[free].id;
        net.stress_data.branches.insert(free_id, piping_ir::BranchType::WeldingTee);
        let cmd = serde_json::json!({ "command": "generateReport", "network": net }).to_string();
        let out: serde_json::Value = serde_json::from_str(&crate::execute_json(&cmd)).unwrap();
        let md = out["data"]["markdown"].as_str().or(out["markdown"].as_str()).unwrap_or_default().to_string();
        let section = &md[md.find("### Applied Loads, Imposed Movements & Branch Connections").expect("section")..];
        assert!(section.contains("-5.50"), "{section}");
        assert!(section.contains("| Anchor | 0.0 | 25.0 | 0.0 |"), "{section}");
        assert!(section.contains("2.1 Welding tee meeting ASME B16.9"), "{section}");
        // The wall allowance the check used is stated, also when there is none.
        assert!(md.contains("**Wall Allowance (corrosion, erosion, mechanical):** none (c = 0)"), "{md}");
        // The solver's own notes are listed, one line per kind, none of them blocking here.
        let solver = &md[md.find("**Structural Solver Diagnostics:**").expect("solver section")..];
        assert!(solver.contains("- Note, SP-17"), "{solver}");
        assert!(!solver.contains("Review before sign-off"), "{solver}");
    }

    use super::*;
    use crate::clauses::element_checks;
    use crate::examples::pump_to_vessel_example;
    use piping_optimize::{evaluate_coupled, CoupledConstraints};

    fn remove_radius(net: &mut PipingNetwork, edge_id: EdgeId) {
        let edge = net.edges.iter_mut().find(|e| e.id == edge_id).unwrap();
        let EdgeKind::Pipe { bend_radius_m, .. } = &mut edge.kind else { panic!("expected a pipe") };
        assert!(bend_radius_m.take().is_some());
    }

    #[test]
    fn ignored_bend_holds_static_signoff_without_changing_results() {
        use piping_stress::diagnostics::{audit_stress_result, PipingIssueKind, PipingVerdict};
        let input: serde_json::Value = serde_json::from_str(
            include_str!("../../../docs/examples/rotation-bend.json")
        ).unwrap();
        let mut net: PipingNetwork = serde_json::from_value(input["network"].clone()).unwrap();
        let opts = piping_stress::StressOptions::default();
        let mut result = piping_stress::solve_stress(&net, &opts).unwrap();
        // The valid bend at N2 remains active. E2 also requests a radius at the free tip N3.
        assert!(result.converged && !result.passed && result.max_ratio < 1.);
        assert_eq!(serde_json::to_value(&result).unwrap()["ignoredBendNodes"], serde_json::json!([3]));
        result.warnings.clear();
        let audit = audit_stress_result(&net, &result, &opts);
        assert_eq!(audit.verdict, PipingVerdict::Incomplete);
        assert!(!audit.signable);
        assert!(audit.issues.iter().any(|i| i.kind == PipingIssueKind::FittingSkipped && i.items == ["3"]));

        let eval = evaluate_coupled(&net, &CoupledConstraints::default()).unwrap();
        assert!(!eval.feasible && !eval.stress.passed);
        let blockers: Vec<_> = eval.issues.iter().filter(|i| i.severity == piping_optimize::IssueSeverity::Fail)
            .map(|i| (i.source.as_str(), i.node_id)).collect();
        assert_eq!(blockers, [("ignoredBend", Some(3))]);
        let md = render_markdown_report(&net, &eval);
        for prefix in ["**Design Check:**", "| **Overall Coupled Evaluation** |",
            "| ASME B31.3 Stress & Wall Thickness |", "- **Solver Status:**"] {
            assert!(line_starting(&md, prefix).contains("INCOMPLETE"), "{prefix}");
        }
        assert!(md.contains("**Ignored bend radii:** N3."));
        assert!(md.contains("INCOMPLETE (ignored bend)"));
        let rows = element_checks(&net, &eval, &ReportExtras::default());
        // E1 is remote from N3 but depends on the same stiffness model.
        assert!(rows.iter().any(|r| r.edge_id == 1 && r.pass.is_none()));
        assert!(rows.iter().all(|r| r.pass != Some(true)));
        assert!(rows.iter().any(|r| r.edge_id == 2));
        assert!(rows.iter().filter(|r| r.edge_id == 2)
            .all(|r| r.pass.is_none() && r.incomplete_reason == Some("ignored bend")));

        // Previous saved results had only the compiler warning and could show a pass.
        let mut legacy = eval.clone();
        legacy.stress.ignored_bend_nodes.clear();
        legacy.stress.passed = true;
        legacy.feasible = true;
        legacy.issues.clear();
        legacy.violations.clear();
        assert!(render_markdown_report(&net, &legacy).contains("**Design Check:** INCOMPLETE"));
        assert!(element_checks(&net, &legacy, &ReportExtras::default()).iter()
            .filter(|r| r.edge_id == 2).all(|r| r.pass.is_none()));

        let strict = evaluate_coupled(&net, &CoupledConstraints {
            max_stress_ratio: 0.5, ..Default::default()
        }).unwrap();
        assert!(strict.violations.len() > 1 && strict.stress.max_ratio < 1.);
        assert!(render_markdown_report(&net, &strict).contains("**Design Check:** FAIL"));

        remove_radius(&mut net, 2);
        let clean = evaluate_coupled(&net, &CoupledConstraints::default()).unwrap();
        assert!(clean.feasible && clean.stress.passed && clean.stress.ignored_bend_nodes.is_empty());
        assert_eq!(clean.stress.max_ratio, eval.stress.max_ratio);
        assert!(render_markdown_report(&net, &clean).contains("**Design Check:** PASS"));
    }

    #[test]
    fn ignored_bend_on_supported_corner_retains_real_failures_and_both_adjacent_spans() {
        let mut net = pump_to_vessel_example();
        net.nodes.iter_mut().find(|n| n.id == 2).unwrap().support = SupportKind::Rest { friction: 0.0 };
        let constraints = CoupledConstraints::default();
        let overloaded = evaluate_coupled(&net, &constraints).unwrap();
        assert!(overloaded.stress.max_ratio > 1.);
        assert!(render_markdown_report(&net, &overloaded).contains("**Design Check:** FAIL"));

        // Cool and shorten both long runs to isolate the ignored radius at N2.
        net.conditions[0].temperature_c = net.install_temperature_c;
        for n in net.nodes.iter_mut().filter(|n| n.id >= 13) {
            n.position[0] -= if n.id == 17 { 4. } else { 2. };
        }
        let mut eval = evaluate_coupled(&net, &constraints).unwrap();
        assert_eq!(eval.stress.ignored_bend_nodes, [2].into_iter().collect());
        assert!(!eval.feasible && !eval.stress.passed);
        assert!(render_markdown_report(&net, &eval).contains("**Design Check:** INCOMPLETE"));
        let report = render_markdown_report(&net, &eval);
        assert!(report.contains("| API 610 Pump Nozzle Loads | INCOMPLETE (ignored bend) |"));
        assert!(!report.contains("PASS (Table 5)"));
        let rows = element_checks(&net, &eval, &ReportExtras::default());
        for id in [1, 2] {
            assert!(rows.iter().any(|r| r.edge_id == id && r.incomplete_reason == Some("ignored bend")));
            assert!(rows.iter().filter(|r| r.edge_id == id).all(|r| r.pass.is_none()));
        }
        eval.stress.unverified_sif_nodes.insert(2);
        eval.stress.edges.iter_mut().find(|e| e.edge_id == 1).unwrap().sl_ratio = 1.2;
        let rows = element_checks(&net, &eval, &ReportExtras::default());
        assert!(rows.iter().any(|r| r.edge_id == 1 && r.pass == Some(false)));
        assert!(rows.iter().any(|r| r.edge_id == 2 && r.incomplete_reason == Some("ignored bend and SIF")));

        let mut multi = net.clone();
        let mut other = multi.conditions[0].clone();
        other.id = "OTHER".into();
        multi.conditions.push(other);
        let result = piping_stress::solve_stress(&multi, &piping_stress::StressOptions {
            friction_envelope: true, ..Default::default()
        }).unwrap();
        assert!(result.friction_enveloped && result.condition_stresses.len() == 2);
        assert_eq!(result.ignored_bend_nodes, [2].into_iter().collect());
        assert!(!result.passed);

        remove_radius(&mut net, 1);
        let clean = evaluate_coupled(&net, &constraints).unwrap();
        assert!(clean.feasible && clean.stress.passed && clean.stress.ignored_bend_nodes.is_empty());
        assert_eq!(clean.stress.max_ratio, eval.stress.max_ratio);
    }

    #[test]
    fn ignored_bend_keeps_advisory_pumps_separate_from_required_failures() {
        let mut net = pump_to_vessel_example();
        net.conditions[0].temperature_c = 110.0;
        for n in net.nodes.iter_mut().filter(|n| n.id == 13 || n.id == 16) {
            n.support = SupportKind::Rest { friction: 0.3 };
        }
        remove_radius(&mut net, 16);
        for (enforce_api610, label) in [(false, "INCOMPLETE"), (true, "FAIL")] {
            let eval = evaluate_coupled(&net, &CoupledConstraints {
                enforce_api610,
                stress_options: Some(piping_stress::StressOptions {
                    use_nonlinear_contact: false, ..Default::default()
                }),
                ..Default::default()
            }).unwrap();
            assert_eq!(eval.stress.ignored_bend_nodes, [13].into_iter().collect());
            assert!(!eval.feasible && eval.stress.pump_checks.iter().any(|p| p.passed == Some(false)));
            let md = render_markdown_report(&net, &eval);
            assert!(md.contains("| API 610 Pump Nozzle Loads | FAIL |"));
            for prefix in ["**Design Check:**", "| **Overall Coupled Evaluation** |"] {
                assert!(line_starting(&md, prefix).contains(label), "{prefix} expected {label}");
            }
            if !enforce_api610 {
                let mut missing = eval.clone();
                missing.issues.retain(|i| i.source != "api610");
                assert!(!bend_review_only(&missing));
            }
        }
    }

    /// Feasible report fixture with cooler operation and linearized rests on the long runs.
    fn feasible_eval() -> (PipingNetwork, CoupledEvaluation) {
        let mut net = pump_to_vessel_example();
        net.conditions[0].temperature_c = 110.0;
        for node in net.nodes.iter_mut().filter(|n| n.id == 13 || n.id == 16) {
            node.support = SupportKind::Rest { friction: 0.3 };
        }
        // Explicitly model the straight corners used by this supported test fixture.
        remove_radius(&mut net, 13);
        remove_radius(&mut net, 16);
        let constraints = CoupledConstraints {
            enforce_api610: false,
            stress_options: Some(piping_stress::StressOptions {
                use_nonlinear_contact: false,
                ..Default::default()
            }),
            ..CoupledConstraints::default()
        };
        let eval = evaluate_coupled(&net, &constraints).expect("coupled evaluation");
        assert!(
            eval.feasible,
            "fixture must be feasible: {:?}",
            eval.violations
        );
        (net, eval)
    }

    fn line_starting<'a>(md: &'a str, prefix: &str) -> &'a str {
        md.lines()
            .find(|l| l.starts_with(prefix))
            .unwrap_or_else(|| panic!("no line starting with {prefix:?} in:\n{md}"))
    }

    fn assert_not_certified(md: &str) {
        assert!(!md.contains("Design Feasible / Certified"), "{md}");
        assert!(!md.contains("CERTIFIED / PASS"), "{md}");
        let header = line_starting(md, "**Certification:**");
        assert!(header.contains("NOT CERTIFIED"), "{header}");
        let overall = line_starting(md, "| **Overall Coupled Evaluation** |");
        assert!(overall.contains("NOT CERTIFIED"), "{overall}");
        assert!(line_starting(md, "**Design Check:**").contains("PASS"));
    }

    #[test]
    fn report_checks_thermal_certificates_beyond_the_displayed_profile() {
        let (net, mut eval) = feasible_eval();
        assert!(eval.thermal.as_ref().unwrap().certificate.certified);
        eval.uncertified_thermal_conditions.push("AMBIENT".into());
        let report = render_markdown_report(&net, &eval);
        assert_not_certified(&report);
        assert!(report.contains("operating conditions AMBIENT"));
    }

    #[test]
    fn feasible_evaluation_with_uncertified_stress_solve_is_not_reported_certified() {
        let (net, mut eval) = feasible_eval();
        eval.stress.certificate.linear_certified = false;
        eval.stress.certificate.max_ratio_upper_bound = None;
        eval.stress.certificate.note = "Uncertified: ill-conditioned".into();
        let md = render_markdown_report(&net, &eval);
        assert_not_certified(&md);
        assert!(line_starting(&md, "**Certification:**").contains("stress solve not certified"));
    }

    #[test]
    fn feasible_evaluation_with_failed_hydraulic_certificate_is_not_reported_certified() {
        let (net, mut eval) = feasible_eval();
        eval.hydraulics.certificate.certified = false;
        let md = render_markdown_report(&net, &eval);
        assert_not_certified(&md);
        assert!(line_starting(&md, "**Certification:**").contains("hydraulic certificate failed"));
    }

    #[test]
    fn certified_stress_solve_without_a_ratio_bound_is_not_reported_certified() {
        // Certified displacements alone do not bound the stress ratio the verdict rests on.
        let (net, mut eval) = feasible_eval();
        eval.stress.certificate.linear_certified = true;
        eval.stress.certificate.max_ratio_upper_bound = None;
        let md = render_markdown_report(&net, &eval);
        assert_not_certified(&md);
        assert!(line_starting(&md, "**Certification:**")
            .contains("no certified bound on the stress ratio"));
    }

    #[test]
    fn feasible_and_fully_certified_evaluation_is_reported_certified() {
        let (net, mut eval) = feasible_eval();
        // Whatever the fixture's own solve gives, state the certified case explicitly.
        eval.hydraulics.converged = true;
        eval.hydraulics.certificate.certified = true;
        eval.stress.certificate.linear_certified = true;
        eval.stress.certificate.max_ratio_upper_bound = Some(eval.stress.max_ratio + 1e-9);
        if let Some(th) = eval.thermal.as_mut() {
            th.converged = true;
            th.certificate.certified = true;
        }
        let md = render_markdown_report(&net, &eval);
        let header = line_starting(&md, "**Certification:**");
        assert!(
            header.contains("CERTIFIED") && !header.contains("NOT CERTIFIED"),
            "{header}"
        );
        let overall = line_starting(&md, "| **Overall Coupled Evaluation** |");
        assert!(
            overall.contains("PASS") && overall.contains("CERTIFIED"),
            "{overall}"
        );
        assert!(!overall.contains("NOT CERTIFIED"), "{overall}");
    }

    fn assert_unmatched_evaluation(net: &PipingNetwork, eval: &CoupledEvaluation) {
        let extras = ReportExtras::default();
        let md = render_markdown_report(net, eval);
        let html = crate::render_html_report(net, eval, &extras);
        for report in [&md, &html] {
            assert!(report.contains("INCOMPLETE") && report.contains("Recalculate"));
            assert!(!report.contains("PASS") && !report.contains("CERTIFIED"));
            assert!(!report.contains("Estimated Capital Cost"));
        }
        assert!(element_checks(net, eval, &extras).is_empty());
    }

    #[test]
    fn reports_require_the_original_network_even_with_identical_ids() {
        let (net, mut eval) = feasible_eval();
        assert!(eval.stress.matches_network(&net));
        assert!(eval.thermal.is_some());
        assert!(!element_checks(&net, &eval, &ReportExtras::default()).is_empty());
        let mut edited = net.clone();
        edited.conditions[0].pressure_pa += 100_000.;
        assert!(eval.stress.ranges_verified_for(&edited));
        assert_unmatched_evaluation(&edited, &eval);
        edited = net.clone();
        edited.obstacles.push(piping_ir::ObstacleBox {
            id: "NEW".into(), name: "New box".into(),
            min: [0.; 3], max: [1.; 3], margin_m: 0.,
        });
        assert_unmatched_evaluation(&edited, &eval);
        eval.stress.network_fingerprint = None;
        assert_unmatched_evaluation(&net, &eval);
        assert!(render_markdown_report(&net, &eval).contains("no network fingerprint"));
        eval.feasible = false;
        assert!(render_markdown_report(&net, &eval).contains("Previous evaluation:** FAIL"));
    }

    #[test]
    fn range_coverage_requires_the_model_conditions_and_runs() {
        let (mut net, _) = feasible_eval();
        let extras = ReportExtras::default();
        let held = |net: &PipingNetwork, eval: &CoupledEvaluation| {
            let md = render_markdown_report(net, eval);
            for prefix in [
                "**Design Check:**", "- **Solver Status:**", "| ASME B31.3 Stress & Wall Thickness |",
                "| **Overall Coupled Evaluation** |",
            ] {
                let line = line_starting(&md, prefix);
                assert!(line.contains("INCOMPLETE"), "{line}");
            }
            assert!(md.contains("INCOMPLETE (range)"));
            let rows = element_checks(net, eval, &extras);
            let mut expansion = rows.iter().filter(|row| row.check == crate::clauses::CheckKind::Expansion);
            assert_eq!(expansion.clone().count(), net.edges.len());
            assert!(expansion.all(|row| row.pass.is_none() && row.incomplete_reason == Some("range")));
        };
        let constraints = CoupledConstraints {
            enforce_api610: false,
            stress_options: Some(piping_stress::StressOptions {
                auto_check_api610: false,
                use_nonlinear_contact: false,
                ..Default::default()
            }),
            ..Default::default()
        };
        net.conditions[0].cycles = 500;
        let single = evaluate_coupled(&net, &constraints).unwrap();
        assert!(single.feasible && single.stress.passed);
        assert!(line_starting(&render_markdown_report(&net, &single), "**Design Check:**").contains("PASS"));
        for id in ["OTHER", "THIRD"] {
            let mut next = net.conditions[0].clone();
            next.id = id.into();
            net.conditions.push(next);
        }
        let complete = evaluate_coupled(&net, &constraints).unwrap();
        assert!(complete.feasible && complete.stress.passed && complete.stress.ranges_verified(), "{:?}", complete.violations);
        assert!(line_starting(&render_markdown_report(&net, &complete), "**Design Check:**").contains("PASS"));

        // A valid single-condition result cannot certify the expanded model.
        assert!(!single.stress.ranges_verified_for(&net));
        assert_unmatched_evaluation(&net, &single);
        let mut stale = complete.clone();
        stale.stress.condition_ranges[0].edges.pop();
        held(&net, &stale);
        stale.stress.condition_ranges[0] = stale.stress.condition_ranges[1].clone();
        held(&net, &stale);
        assert!(crate::render_html_report(&net, &stale, &extras).contains("INCOMPLETE (range)"));
        net.conditions[1].id = "REPLACEMENT".into();
        assert!(!complete.stress.ranges_verified_for(&net));
        assert_unmatched_evaluation(&net, &complete);
    }

    #[test]
    fn unverified_range_blocks_approval_without_hiding_a_failure() {
        let (mut net, _) = feasible_eval();
        let mut second = net.conditions[0].clone();
        second.id = "OTHER".into();
        second.pressure_pa += 100_000.;
        net.conditions.push(second);
        let mut constraints = CoupledConstraints {
            max_stress_ratio: 1.0,
            enforce_api610: false,
            stress_options: Some(piping_stress::StressOptions {
                auto_check_api610: false,
                use_nonlinear_contact: false,
                ..Default::default()
            }),
            ..CoupledConstraints::default()
        };
        let mut eval = evaluate_coupled(&net, &constraints).unwrap();
        assert!(!eval.feasible && !eval.stress.passed);
        assert!(range_review_only(&eval, eval.stress.ranges_verified_for(&net)), "{:?}", eval.violations);
        for (ratio, expected) in [(0.8, "INCOMPLETE"), (1.2, "FAIL")] {
            eval.stress.max_ratio = ratio;
            let md = render_markdown_report(&net, &eval);
            assert!(md.contains("### Pressure changes between operating conditions"));
            assert_eq!(md.matches("| Masked |").count(), net.edges.len());
            for prefix in ["**Design Check:**", "| **Overall Coupled Evaluation** |", "| ASME B31.3 Stress & Wall Thickness |", "- **Solver Status:**"] {
                assert!(line_starting(&md, prefix).contains(expected), "{prefix} expected {expected}");
            }
        }
        let edge = &net.edges[0];
        eval.stress.unverified_sif_nodes.insert(edge.from);
        let es = eval.stress.edges.iter_mut().find(|e| e.edge_id == edge.id).unwrap();
        es.se_ratio = 0.8;
        let extras = ReportExtras::default();
        let expansion = |eval: &CoupledEvaluation| {
            element_checks(&net, eval, &extras).into_iter()
                .find(|r| r.edge_id == edge.id && r.check == crate::clauses::CheckKind::Expansion)
                .unwrap()
        };
        assert_eq!(expansion(&eval).incomplete_reason, Some("range and SIF"));
        eval.stress.edges.iter_mut().find(|e| e.edge_id == edge.id).unwrap().se_ratio = 1.2;
        assert_eq!(expansion(&eval).pass, Some(false));
        constraints.max_stress_ratio = 0.5;
        let strict = evaluate_coupled(&net, &constraints).unwrap();
        assert!(strict.stress.max_ratio < 1. && strict.violations.len() > 1);
        assert!(design_check_label(&strict, strict.stress.ranges_verified_for(&net)).starts_with("FAIL"));
    }

    #[test]
    fn unverified_sif_blocks_design_pass_but_never_hides_failure() {
        let (net, mut eval) = feasible_eval();
        let edge = &net.edges[0];
        eval.stress.unverified_sif_nodes.insert(edge.from);
        eval.stress.passed = true;
        let md = render_markdown_report(&net, &eval);
        for prefix in ["**Design Check:**", "| **Overall Coupled Evaluation** |", "| ASME B31.3 Stress & Wall Thickness |", "- **Solver Status:**"] {
            assert!(line_starting(&md, prefix).contains("INCOMPLETE"), "{prefix}");
        }
        assert!(md.contains(&format!("**Unverified stress intensification factors:** N{}", edge.from)));
        assert!(md.contains("INCOMPLETE (SIF)"));
        assert_eq!(eval.stress.sif_check(edge, false), Some(false));
        assert_eq!(eval.stress.sif_check(edge, true), None);
        eval.feasible = false;
        eval.stress.passed = false;
        let failed = render_markdown_report(&net, &eval);
        assert!(line_starting(&failed, "**Design Check:**").contains("FAIL"));
        assert!(line_starting(&failed, "- **Solver Status:**").contains("FAIL"));
        assert!(failed.contains("**Unverified stress intensification factors:**"));
    }

    #[test]
    fn missing_npsh_blocks_design_review_but_does_not_hide_a_failure() {
        let (net, mut eval) = feasible_eval();
        eval.feasible = false;
        for (source, expected) in [("npsh", "INCOMPLETE"), ("hydraulics", "FAIL")] {
            let issue = piping_optimize::EvaluationIssue {
                severity: piping_optimize::IssueSeverity::Fail,
                source: source.into(),
                message: format!("Missing or failed check for {source}"),
                node_id: None,
                edge_id: None,
                stress_limit_check: None,
                edge_ids: vec![],
            };
            eval.violations.push(issue.message.clone());
            eval.issues.push(issue);
            let report = render_markdown_report(&net, &eval);
            assert!(report.contains(&format!("**Design Check:** {expected}")));
            assert!(report.contains(&format!("| **Overall Coupled Evaluation** | **{expected}**")));
        }
    }

    #[test]
    fn infeasible_evaluation_reports_fail_whatever_the_certificates_say() {
        let (net, mut eval) = feasible_eval();
        eval.feasible = false;
        eval.violations
            .push("stress ratio 1.2 exceeds limit 0.9".into());
        let md = render_markdown_report(&net, &eval);
        assert!(line_starting(&md, "**Design Check:**").contains("FAIL"));
        assert!(line_starting(&md, "| **Overall Coupled Evaluation** |").contains("FAIL"));
    }

    #[test]
    fn thermal_results_are_reported_when_the_profile_was_computed() {
        let (net, eval) = feasible_eval();
        let thermal = eval
            .thermal
            .as_ref()
            .expect("thermal coupling is on by default");
        let md = render_markdown_report(&net, &eval);
        assert!(md.contains("## 3. Thermal Analysis"), "{md}");
        assert!(md.contains("### Edge Temperatures & Heat Loss"), "{md}");
        assert!(
            md.contains(&format!("{:.1} kW", thermal.total_heat_loss_kw)),
            "{md}"
        );
        let first = &thermal.edges[0];
        assert!(
            md.contains(&format!(
                "| {} | {} |",
                first.edge_id,
                edge_label(&net, first.edge_id)
            )),
            "{md}"
        );

        let mut without = eval.clone();
        without.thermal = None;
        let md = render_markdown_report(&net, &without);
        assert!(md.contains("## 3. Thermal Analysis"));
        assert!(md.contains("Thermal profile not computed"), "{md}");
    }

    #[test]
    fn nodal_displacements_are_tabulated() {
        let (net, eval) = feasible_eval();
        let md = render_markdown_report(&net, &eval);
        assert!(md.contains("### Nodal Displacements"), "{md}");
        let first = &eval.stress.displacements[0];
        let row = format!("| {} |", first.node_id);
        let table = &md[md.find("### Nodal Displacements").unwrap()..];
        assert!(table.lines().any(|l| l.starts_with(&row)), "{table}");
        assert_eq!(
            table.lines().skip_while(|l| !l.starts_with("|---")).skip(1).take_while(|l| l.starts_with('|')).count(),
            eval.stress.displacements.len()
        );
    }

    #[test]
    fn api610_is_reported_per_pump_and_per_nozzle() {
        let (net, eval) = feasible_eval();
        let pump = eval
            .stress
            .pump_checks
            .first()
            .expect("pump-to-vessel has a pump");
        let md = render_markdown_report(&net, &eval);
        assert!(md.contains("### API 610 Pump Nozzle Loads"), "{md}");
        for nozzle in &pump.nozzles {
            let row = md
                .lines()
                .find(|l| l.starts_with(&format!("| {} | {} |", pump.label, nozzle.name)))
                .unwrap_or_else(|| panic!("no row for nozzle {} in:\n{md}", nozzle.name));
            if let Some(t) = nozzle.table {
                assert!(row.contains(&format!("{:.0}", t.fr)), "{row}");
            }
            assert!(row.contains(&format!("{:.0}", nozzle.applied.fr)), "{row}");
        }
        assert!(md.contains("Table 5") || md.contains("Annex F"));
    }

    #[test]
    fn scope_names_what_the_coupled_evaluation_leaves_to_other_commands() {
        let (net, eval) = feasible_eval();
        let md = render_markdown_report(&net, &eval);
        let scope = &md[md
            .find("Scope & Engineering Assumptions")
            .expect("scope section")..];
        assert!(!scope.contains("are outside current scope"), "{scope}");
        assert!(!scope.contains("are not modeled."), "{scope}");
        for cmd in [
            "analyzeSurge",
            "analyzeMultiphase",
            "solveOccasional",
            "checkFlangeLeakage",
            "checkApi610",
        ] {
            assert!(scope.contains(cmd), "scope must point to `{cmd}`:\n{scope}");
        }
    }

    fn edge_label(net: &PipingNetwork, id: EdgeId) -> String {
        net.edges
            .iter()
            .find(|e| e.id == id)
            .and_then(|e| e.name.clone())
            .unwrap_or_else(|| format!("E{id}"))
    }

    #[test]
    fn steady_report_uses_solved_liquid_and_separate_equipment_quantities() {
        let input: serde_json::Value = serde_json::from_str(include_str!(
            "../../../docs/examples/cooling-water-straight.json"
        )).unwrap();
        let mut net: PipingNetwork = serde_json::from_value(input["network"].clone()).unwrap();
        net.conditions[0].temperature_c = 120.0;
        for edge in &mut net.edges {
            if edge.id == 2 {
                // This fixture replaces the original elbow and its local loss.
                edge.hydraulic_data.fittings.clear();
                edge.kind = serde_json::from_value(serde_json::json!({
                    "kind":"valve","dn":150,"schedule":"40","minor_loss_k":50.0,"open":true
                })).unwrap();
            }
            if edge.id == 2 || edge.id == 7 {
                edge.hydraulic_data.temperature_c = Some(70.0);
            }
        }
        for model in [false, true] {
            let constraints = CoupledConstraints {
                hydraulic_options: Some(piping_hydraulics::HydraulicOptions {
                    use_fluid_properties: model,
                    ..Default::default()
                }),
                ..Default::default()
            };
            let eval = evaluate_coupled(&net, &constraints).unwrap();
            let md = render_markdown_report(&net, &eval);
            let liquid = line_starting(&md, "| Process Fluid |");
            let local = md.contains("### Local Liquid Properties");
            assert_eq!(local, model);
            if model {
                assert!(liquid.contains("120.00 °C") && liquid.contains("943.207 kg/m³"), "{liquid}");
                assert!(!liquid.contains("995.165 kg/m³"));
                assert!(md.contains("| 2 | 70.00 |") && md.contains("| 7 | 70.00 |"));
            } else {
                assert!(liquid.contains("constant properties") && liquid.contains("995.165 kg/m³"));
            }
            let row = line_starting(&md[md.find("### Valves").unwrap()..], "| 2 |");
            assert!(row.contains(if model { "| 28.1 |" } else { "| 28.6 |" }), "{row}");
            let point = line_starting(&md[md.find("### Pump Operating Points").unwrap()..], "| 7 |");
            assert!(point.contains("| 28.00 |"), "{point}");
        }
    }

    /// The valve table lists each valve with its rating and the status and drop the solver
    /// settled on; the drop of a throttle valve is its Kv relation plus the minor loss.
    #[test]
    fn valve_table_reports_rating_status_and_drop() {
        let (mut net, _) = feasible_eval();
        let plain = render_markdown_report(&net, &evaluate_coupled(&net, &CoupledConstraints::default()).unwrap());
        let valves = |md: &str| md[md.find("### Valves").expect("valve section")..].to_string();
        let row = line_starting(&valves(&plain), "| 11 | CONTROL_VALVE |").to_string();
        assert!(row.contains("Isolation (K only)") && row.contains("OPEN"), "{row}");

        let edge = net.edges.iter_mut().find(|e| e.id == 11).unwrap();
        let EdgeKind::Valve { control, .. } = &mut edge.kind else { unreachable!() };
        *control = Some(piping_ir::ValveControl {
            valve_type: ValveType::Throttle,
            flow_coeff: Some(ValveFlowCoeff::Kv(250.0)),
            opening: 0.7,
            characteristic: ValveCharacteristic::EqualPercentage,
            ..Default::default()
        });
        let eval = evaluate_coupled(&net, &CoupledConstraints::default()).unwrap();
        let md = render_markdown_report(&net, &eval);
        let row = line_starting(&valves(&md), "| 11 | CONTROL_VALVE |").to_string();
        assert!(row.contains("| Throttle | Kv 250, 70% open, equal % (R = 50) | OPEN |"), "{row}");
        assert!(row.contains("not checked (no F_L)"), "{row}");
        let er = eval.hydraulics.edges.iter().find(|e| e.edge_id == 11).unwrap();
        let v = er.valve.as_ref().unwrap();
        assert!(row.contains(&format!("| {:.1} |", v.dp_pa / 1000.0)), "{row}");
        // Kv at 70% equal-percentage opening: Kv·R^(x−1); Δp_Kv (bar) = SG·(Q[m³/h]/Kv_eff)².
        let kv_eff = 250.0 * 50f64.powf(0.7 - 1.0);
        let dp_kv = 1e5 * (er.flow_m3_s * 3600.0 / kv_eff).powi(2) * net.fluid.density_kg_m3 / 1000.0;
        assert!(v.dp_pa > dp_kv, "the minor loss adds to the Kv drop: {} vs {dp_kv}", v.dp_pa);
    }

}
