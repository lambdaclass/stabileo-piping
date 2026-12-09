use std::collections::BTreeMap;
use std::fmt::Write as _;

use piping_ir::{EdgeId, EdgeKind, HydraulicNodeKind, NodeId, PipingNetwork, SupportKind};
use piping_optimize::CoupledEvaluation;

/// Render a deterministic, publication-ready Markdown engineering calculation report
/// from a `PipingNetwork` and its `CoupledEvaluation`.
pub fn render_markdown_report(net: &PipingNetwork, eval: &CoupledEvaluation) -> String {
    let mut out = String::with_capacity(8192);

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

    let status_label = if eval.feasible {
        "PASS (Design Feasible / Certified)"
    } else {
        "FAIL (One or More Constraints Violated)"
    };

    let _ = writeln!(out, "# Piping Engineering Calculation Report");
    let _ = writeln!(out);
    let _ = writeln!(out, "**Network:** {}  ", net.name);
    let _ = writeln!(out, "**IR Schema Version:** {}  ", net.version);
    let _ = writeln!(out, "**Certificate Status:** {status_label}  ");
    let _ = writeln!(
        out,
        "**Estimated Capital Cost:** ${:.2} USD",
        eval.estimated_cost_usd
    );
    let _ = writeln!(out);

    write_network_summary(&mut out, net, eval);
    write_hydraulic_section(&mut out, net, eval, &node_names, &edge_names);
    write_stress_section(&mut out, net, eval, &node_names, &edge_names);
    write_clearance_section(&mut out, net, eval, &edge_names);
    write_certificate_section(&mut out, eval);
    write_disclaimer(&mut out);

    out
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
    let _ = writeln!(
        out,
        "| Process Fluid | {} (ρ = {:.1} kg/m³, μ = {:.3e} Pa·s, Pv = {:.1} kPa) |",
        net.fluid.name,
        net.fluid.density_kg_m3,
        net.fluid.dynamic_viscosity_pa_s,
        net.fluid.vapor_pressure_pa / 1000.0
    );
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
        for (key, mat) in &net.materials {
            let _ = writeln!(
                out,
                "| {} | {} | {:.0} | {:.1} | {:.1} | {:.0} |",
                key,
                mat.name,
                mat.e_ambient(),
                mat.allowable_mpa(net.install_temperature_c),
                mat.allowable_mpa(ope_temp),
                mat.density_kg_m3
            );
        }
        let _ = writeln!(out);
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

    // Pipe & edge flows and velocities
    let _ = writeln!(out, "### Edge Flows & Pipe Velocities");
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "| Edge | Name | Size | Length (m) | Flow (m³/s) | Flow (m³/h) | Velocity (m/s) | Head Loss (m) | Re | Friction f |"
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
            let npshr = match edge.kind {
                EdgeKind::Pump { curve, .. } => curve.npsh_required_m,
                _ => 0.0,
            };
            if let Some(er) = edge_hyd_map.get(&edge.id) {
                let head_gain_m = -er.head_loss_m;
                let npsha_str = er
                    .npsh_available_m
                    .map(|v| format!("{v:.2}"))
                    .unwrap_or_else(|| "—".into());
                let margin_str = er
                    .npsh_margin_m
                    .map(|v| format!("{v:.2}"))
                    .unwrap_or_else(|| "—".into());
                let status = match er.npsh_margin_m {
                    Some(m) if m >= 0.0 => "PASS",
                    Some(_) => "CAVITATION RISK",
                    None => "—",
                };
                let _ = writeln!(
                    out,
                    "| {} | {} | {:.4} | {:.2} | {} | {:.2} | {} | {} |",
                    edge.id, name, er.flow_m3_s, head_gain_m, npsha_str, npshr, margin_str, status
                );
            }
        }
        let _ = writeln!(out);
    }

    if !hyd.warnings.is_empty() {
        let _ = writeln!(out, "**Hydraulic Warnings:**");
        for w in &hyd.warnings {
            let _ = writeln!(out, "- {w}");
        }
        let _ = writeln!(out);
    }
}

fn write_stress_section(
    out: &mut String,
    net: &PipingNetwork,
    eval: &CoupledEvaluation,
    node_names: &BTreeMap<NodeId, String>,
    edge_names: &BTreeMap<EdgeId, String>,
) {
    let stress = &eval.stress;
    let cert = &stress.certificate;

    let _ = writeln!(out, "## 3. ASME B31.3 Piping Stress Analysis");
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "- **Solver Status:** {} | **Code Check:** {} | **Contact Mode:** {}",
        if stress.converged {
            "Converged"
        } else {
            "NOT CONVERGED"
        },
        if stress.passed { "PASS" } else { "FAIL" },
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
    let _ = writeln!(out);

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

    let stress_edge_map: BTreeMap<EdgeId, _> =
        stress.edges.iter().map(|e| (e.edge_id, e)).collect();
    for edge in &net.edges {
        let name = edge_names.get(&edge.id).map(String::as_str).unwrap_or("—");
        if let Some(es) = stress_edge_map.get(&edge.id) {
            let wall = if es.pressure_thickness_ok { "OK" } else { "FAIL" };
            let status = if es.pressure_thickness_ok && es.governing_ratio <= 1.0 {
                "PASS"
            } else {
                "FAIL"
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

    // Support Reactions (with Em/Ea scaling per ASME B31.3 §319.5.1)
    let _ = writeln!(
        out,
        "### Support Reactions (Sustained & Operating with $E_m / E_a$ Scaling)"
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
        let _ = writeln!(
            out,
            "| {} | {} | {} | {:.2} | {:.2} | {:.2} | {:.2} | {:.2} | {:.2} / {:.2} / {:.2} | {:.4} |",
            node.id,
            name,
            support_kind_label(&node.support),
            r.sus_force_kn[2],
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

    if !stress.warnings.is_empty() {
        let _ = writeln!(out, "**Stress Warnings:**");
        for w in &stress.warnings {
            let _ = writeln!(out, "- {w}");
        }
        let _ = writeln!(out);
    }
}

fn write_clearance_section(
    out: &mut String,
    net: &PipingNetwork,
    eval: &CoupledEvaluation,
    edge_names: &BTreeMap<EdgeId, String>,
) {
    let clr = &eval.clearance;

    let _ = writeln!(out, "## 4. Spatial Clearance, Obstacles & Support Spans");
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
                "FAIL ({} long-span edge(s): {:?})",
                eval.long_span_edges.len(),
                eval.long_span_edges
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

fn write_certificate_section(out: &mut String, eval: &CoupledEvaluation) {
    let _ = writeln!(out, "## 5. Design Certificate & Compliance Summary");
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
        if eval.stress.converged && eval.stress.passed {
            "PASS"
        } else {
            "FAIL"
        }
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
    let api610 = if pumps.is_empty() {
        "N/A (no pumps)"
    } else if pumps.iter().any(|p| p.passed == Some(false)) {
        "FAIL"
    } else if pumps.iter().any(|p| p.passed.is_none()) {
        "NOT EVALUATED"
    } else if pumps.iter().any(|p| p.requires_purchaser_approval) {
        "PASS (Annex F, purchaser approval)"
    } else {
        "PASS"
    };
    let _ = writeln!(out, "| API 610 Pump Nozzle Loads | {api610} |");
    let _ = writeln!(
        out,
        "| **Overall Coupled Design Certificate** | **{}** |",
        if eval.feasible { "CERTIFIED / PASS" } else { "FAIL" }
    );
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
    let _ = writeln!(out, "## 6. Scope & Engineering Assumptions");
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "1. **Hydraulics:** Steady-state, incompressible, single-phase Newtonian flow solved via the Todini-Pilati Global Gradient Algorithm (GGA) with Darcy-Weisbach Colebrook-White friction and lumped minor-loss coefficients ($K$). Hydraulic transients (water hammer), two-phase flashing, and pump dynamics beyond static NPSH margin are not modeled."
    );
    let _ = writeln!(
        out,
        "2. **Stress Analysis (ASME B31.3 / B31J):** Linear-elastic 3D beam finite-element analysis (with nonlinear gap/friction contact for rest, guide, and line-stop supports) evaluating sustained stress ($S_L \\le S_h$), thermal expansion displacement stress range ($S_E \\le S_A$), minimum pressure wall thickness, and $E_m / E_a$ hot-to-cold modulus scaling on support reactions per ASME B31.3 §319.5.1. Occasional loads (wind, seismic, relief thrust), creep/fatigue beyond ASME B31.3 cycle factor $f$, local shell/nozzle WRC-107/537 flexibility, and bolted flange leakage checks are outside current scope."
    );
    let _ = writeln!(
        out,
        "3. **Engineering Responsibility:** These calculations are intended for automated sizing, coupled optimization, and preliminary engineering verification. Final Issued-for-Construction (IFC) piping designs must be independently reviewed and stamped by a licensed Professional Engineer (PE) in accordance with governing codes and project specifications."
    );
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
