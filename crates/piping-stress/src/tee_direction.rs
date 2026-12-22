//! Compare the production principal-axis connectors with their former
//! isotropic approximation on one linear structural condition.

use crate::{
    bilinear::condition, check, compiler::CompiledModel, occasional::network_fingerprint,
    tees::cross3, EdgeStressResult, StressOptions, StressResult, SupportReactionResult,
};
use dedaliano_engine::{
    solver::linear::solve_3d,
    types::{AnalysisResults3D, SolverInput3D},
};
use piping_ir::{OperatingCondition, PipingNetwork, SupportKind};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct Options {
    pub corrosion_allowance_m: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Study {
    pub network_fingerprint: String,
    pub condition_id: String,
    pub options: Options,
    pub joints: Vec<Joint>,
    pub edges: Vec<Edge>,
    pub reactions: Vec<Reaction>,
    pub sus_residual_knm: f64,
    pub ope_residual_knm: f64,
    pub warnings: Vec<String>,
    pub scope: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Joint {
    pub node_id: usize,
    pub branch_edge_id: usize,
    pub branch: [f64; 3],
    pub normal: [f64; 3],
    /// Principal rotational stiffnesses in-plane, out-of-plane and torsional.
    pub stiffness_knm_per_rad: [f64; 3],
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Edge {
    pub edge_id: usize,
    pub base: Stress,
    pub directional: Stress,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stress {
    pub sl_mpa: f64,
    pub se_mpa: f64,
    pub sa_mpa: f64,
    pub se_ratio: f64,
}

impl Stress {
    fn read(e: &EdgeStressResult) -> Result<Self, String> {
        if e.sa_mpa <= 0.
            || ![e.sl_mpa, e.se_mpa, e.sa_mpa, e.se_ratio]
                .iter()
                .all(|v| v.is_finite())
        {
            return Err(format!("Invalid range or allowable at E{}", e.edge_id));
        }
        Ok(Self {
            sl_mpa: e.sl_mpa,
            se_mpa: e.se_mpa,
            sa_mpa: e.sa_mpa,
            se_ratio: e.se_ratio,
        })
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reaction {
    pub node_id: usize,
    pub base: SupportReactionResult,
    pub directional: SupportReactionResult,
}

pub(crate) fn check_balance(out: &AnalysisResults3D) -> Result<(), String> {
    let eq = out
        .equilibrium
        .as_ref()
        .ok_or("Missing equilibrium check.")?;
    if !eq.residual_ok || !eq.relative_residual.is_finite() || eq.relative_residual > 1e-6 {
        return Err(format!(
            "Frame residual check failed ({:.3e}).",
            eq.relative_residual
        ));
    }
    // The engine's summary sums the restrained DOFs. Elastic supports
    // instead contribute -k*u at free DOFs in the recovered reactions.
    let [fx, fy, fz, ..] = eq.applied_force_sum.as_slice() else {
        return Err("Incomplete applied force sum.".into());
    };
    let mut balance = [*fx, *fy, *fz];
    let mut scale = balance.map(|v| v.abs());
    for r in &out.reactions {
        for (i, v) in [r.fx, r.fy, r.fz].into_iter().enumerate() {
            balance[i] += v;
            scale[i] += v.abs();
        }
    }
    for (f, s) in balance.into_iter().zip(scale) {
        if !f.is_finite() || !s.is_finite() || f.abs() > 1e-6 * s.max(1.) {
            return Err(format!(
                "Frame force mismatch {f:.3e} kN including spring reactions."
            ));
        }
    }
    Ok(())
}

/// Check both sides of each connector against the physical relative
/// rotation. Constraint forces are the reactions on the dependent nodes.
/// The engine omits components of magnitude at most 1e-15.
fn residual(
    model: &CompiledModel,
    input: &SolverInput3D,
    out: &AnalysisResults3D,
) -> Result<f64, String> {
    check_balance(out)?;
    let at = |id| {
        out.displacements
            .iter()
            .find(|d| d.node_id == id)
            .ok_or_else(|| format!("Missing tee rotation at solver node {id}."))
    };
    let mut worst: f64 = 0.;
    for joint in &model.inclined_fittings {
        let conn = input
            .connectors
            .get(&joint.connector_id.to_string())
            .ok_or("Missing tee connector.")?;
        let f = joint.fitting;
        let frame = f.axes.ok_or("Missing tee plane.")?;
        let (a, b) = (at(joint.run)?, at(joint.branch)?);
        let axes = [
            frame.normal,
            cross3(frame.normal, frame.branch),
            frame.branch,
        ];
        for (([x, y, z], k), dof) in axes
            .into_iter()
            .zip(f.joint_stiffness_knm_per_rad)
            .zip(["rx", "ry", "rz"])
        {
            let moment = k * (x * (b.rx - a.rx) + y * (b.ry - a.ry) + z * (b.rz - a.rz));
            for (node, sign) in [(conn.node_i, -1.), (conn.node_j, 1.)] {
                let reaction = out
                    .constraint_forces
                    .iter()
                    .find(|r| r.node_id == node && r.dof == dof)
                    .map_or(0., |r| r.force);
                let err = (reaction - sign * moment).abs();
                if !err.is_finite() || err > 1e-6 {
                    return Err(format!(
                        "Tee couple mismatch {err:.3e} kN·m exceeds the study tolerance at N{}.",
                        f.node_id
                    ));
                }
                worst = worst.max(err);
            }
        }
    }
    Ok(worst)
}

fn baseline(model: &CompiledModel, input: &SolverInput3D) -> Result<AnalysisResults3D, String> {
    let mut input = input.clone();
    for joint in &model.inclined_fittings {
        let conn = input
            .connectors
            .get_mut(&joint.connector_id.to_string())
            .ok_or("Missing tee connector.")?;
        // Isotropic stiffness is independent of the orientation of the frame.
        let kin = joint.fitting.joint_stiffness_knm_per_rad[0];
        [conn.k_moment, conn.k_bend_z, conn.k_bend_y] = [kin; 3];
    }
    let mut out = solve_3d(&input)?;
    check_balance(&out)?;
    check::transport_rigid_lengths(model, &mut out);
    Ok(out)
}

fn joints(model: &CompiledModel) -> Result<Vec<Joint>, String> {
    let mut joints = vec![];
    if !(1..=12).contains(&model.inclined_fittings.len()) {
        return Err("Expected one to twelve inclined tee connectors.".into());
    }
    for joint in &model.inclined_fittings {
        let f = joint.fitting;
        let frame = f.axes.ok_or("Missing tee plane.")?;
        let edge = model
            .elements
            .iter()
            .find(|e| e.solver_element_id == f.element_id)
            .ok_or("Unknown tee branch.")?;
        joints.push(Joint {
            node_id: f.node_id,
            branch_edge_id: edge.edge_id,
            branch: frame.branch,
            normal: frame.normal,
            stiffness_knm_per_rad: f.joint_stiffness_knm_per_rad,
        });
    }
    Ok(joints)
}

fn diagnostics(result: &StressResult, warnings: &mut Vec<String>) -> Result<(), String> {
    if !result.converged || result.used_nonlinear_contact || !result.unverified_sif_nodes.is_empty()
    {
        return Err("Expected a converged linear model with verified junction geometry.".into());
    }
    for d in &result.solver_diagnostics {
        if d.severity == "error" {
            return Err(d.message.clone());
        }
        if !warnings.contains(&d.message) {
            warnings.push(d.message.clone());
        }
    }
    Ok(())
}

/// One condition only. Never replaces the design model or its envelope.
pub fn review(net: &PipingNetwork, id: Option<&str>, options: &Options) -> Result<Study, String> {
    if let Err(errors) = piping_ir::validate_network(net) {
        if let Some(e) = errors
            .iter()
            .find(|e| !matches!(e, piping_ir::ValidationError::NoFixedHeadNode))
        {
            return Err(format!("Invalid pipe network: {e:?}"));
        }
    }
    if !options.corrosion_allowance_m.is_finite() || options.corrosion_allowance_m < 0. {
        return Err("Use a nonnegative corrosion allowance in metres.".into());
    }
    if !net.stress_data.bilinear_stops.is_empty()
        || !net.stress_data.one_way_dofs.is_empty()
        || net.nodes.iter().any(|n| {
            matches!(
                n.support,
                SupportKind::Rest { .. } | SupportKind::Guide { .. } | SupportKind::LineStop { .. }
            )
        })
    {
        return Err("The directional tee study accepts linear supports only. Contact, friction and bilinear stops are excluded.".into());
    }
    let ambient = OperatingCondition {
        id: "DEFAULT".into(),
        name: "Ambient".into(),
        temperature_c: net.install_temperature_c,
        pressure_pa: 0.,
        cycles: 7000,
    };
    let cond = match (net.conditions.as_slice(), id) {
        ([], None | Some("DEFAULT")) => &ambient,
        ([only], None) => only,
        (_, Some(id)) => condition(net, id)?,
        _ => return Err("Select one operating condition by conditionId.".into()),
    };
    let opts = StressOptions {
        corrosion_allowance_m: options.corrosion_allowance_m,
        certify_linear: false,
        ..Default::default()
    };
    let (updated, mut sol) = check::solve_condition(net, cond, &opts)?;
    let mut warnings = updated.warnings.clone();
    diagnostics(&updated, &mut warnings)?;
    let model = &sol.compiled;
    let joints = joints(model)?;
    let [case] = sol.cases.as_mut_slice() else {
        return Err("Unexpected case envelope.".into());
    };
    let sus_residual_knm =
        residual(model, &model.sus_input, &case.sus).map_err(|e| format!("SUS: {e}"))?;
    let ope_residual_knm =
        residual(model, &model.ope_input, &case.ope).map_err(|e| format!("OPE: {e}"))?;
    case.sus = baseline(model, &model.sus_input).map_err(|e| format!("SUS baseline: {e}"))?;
    case.ope = baseline(model, &model.ope_input).map_err(|e| format!("OPE baseline: {e}"))?;
    let base = check::evaluate_solution(net, &opts, &sol, None)?;
    diagnostics(&base, &mut warnings)?;
    if base.edges.len() != updated.edges.len() || base.reactions.len() != updated.reactions.len() {
        return Err("Incomplete directional results.".into());
    }
    let mut edges = vec![];
    let mut reactions = vec![];
    for e in &base.edges {
        let alt = updated
            .edges
            .iter()
            .find(|r| r.edge_id == e.edge_id)
            .ok_or("Missing directional edge.")?;
        edges.push(Edge {
            edge_id: e.edge_id,
            base: Stress::read(e)?,
            directional: Stress::read(alt)?,
        });
    }
    for r in &base.reactions {
        let alt = updated
            .reactions
            .iter()
            .find(|s| s.node_id == r.node_id)
            .ok_or("Missing directional reaction.")?;
        for s in [r, alt] {
            if !s
                .ope_force_kn
                .into_iter()
                .chain(s.ope_moment_knm)
                .chain(s.sus_force_kn)
                .chain(s.sus_moment_knm)
                .all(f64::is_finite)
            {
                return Err("Nonfinite support reaction.".into());
            }
        }
        reactions.push(Reaction {
            node_id: r.node_id,
            base: r.clone(),
            directional: alt.clone(),
        });
    }
    Ok(Study {
        network_fingerprint: network_fingerprint(net),
        condition_id: cond.id.clone(),
        options: options.clone(),
        joints,
        edges,
        reactions,
        sus_residual_knm,
        ope_residual_knm,
        warnings,
        scope: "Linear structural sensitivity at one condition. Base uses in-plane stiffness on all axes at listed joints. \
                Directional uses the production principal stiffnesses. No hydraulic or thermal coupling, range envelope, \
                certification or design verdict. Support reactions act on the pipe.",
    })
}
