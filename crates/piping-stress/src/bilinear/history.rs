//! Quasi-static SUS → OPE → SUS cycles at the compiled condition properties.
use super::{reaction, solve_step, stops, ContactInput3D};
use crate::{
    check::seated_state,
    compiler::{compile_network, CompiledModel},
    support_contact::contact_max_iter,
    StressOptions,
};
use dedaliano_engine::types::{AnalysisResults3D, SolverInput3D, SolverLoad3D};
use piping_ir::{NodeId, PipingNetwork};
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StopPoint {
    pub node_id: NodeId,
    pub dof: usize,
    /// m or rad, in the positive global direction.
    pub travel: f64,
    /// kN or kN m, support acting on the pipe.
    pub reaction: f64,
    pub slip: f64,
    pub branch: i8,
    pub dissipation_kj: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    pub factor: f64,
    pub stops: Vec<StopPoint>,
    pub closed_gaps: usize,
    pub sliding_gaps: usize,
    pub max_shift_m: f64,
    pub shift_node: NodeId,
    pub geometry: Option<Chord>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct History {
    pub condition_id: String,
    pub steps_per_leg: usize,
    pub cycles: usize,
    pub steps: Vec<Step>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Chord {
    pub edge_id: usize,
    pub swing_rad: f64,
    pub length_change_m: f64,
    pub projection_error_m: f64,
}

/// Exact swing between original and displaced straight chords, including
/// rotations past 90°. This does not update the frame equilibrium.
pub(crate) fn largest_swing(
    model: &CompiledModel,
    results: &AnalysisResults3D,
) -> Result<Option<Chord>, String> {
    let disp: BTreeMap<_, _> = results
        .displacements
        .iter()
        .map(|d| (d.node_id, [d.ux, d.uy, d.uz]))
        .collect();
    let frame = &model.ope_input;
    let mut worst: Option<Chord> = None;
    for meta in model.elements.iter().filter(|m| !m.is_bend) {
        let e = &frame.elements[&meta.solver_element_id.to_string()];
        let a = &frame.nodes[&e.node_i.to_string()];
        let b = &frame.nodes[&e.node_j.to_string()];
        let (Some(u), Some(v)) = (disp.get(&a.id), disp.get(&b.id)) else {
            return Err(format!("E{}: missing end displacement", meta.edge_id));
        };
        let [x, y, z] = [b.x - a.x, b.y - a.y, b.z - a.z];
        let [l, m, n] = [x + v[0] - u[0], y + v[1] - u[1], z + v[2] - u[2]];
        let start = x.hypot(y).hypot(z);
        let end = l.hypot(m).hypot(n);
        let dot = x * l + y * m + z * n;
        let cross = (y * n - z * m).hypot(z * l - x * n).hypot(x * m - y * l);
        let swing_rad = cross.atan2(dot);
        if start <= 0.
            || end <= 0.
            || !swing_rad.is_finite()
            || !end.is_finite()
            || !dot.is_finite()
        {
            return Err(format!("E{}: undefined chord rotation", meta.edge_id));
        }
        if worst.as_ref().is_none_or(|c| swing_rad > c.swing_rad) {
            worst = Some(Chord {
                edge_id: meta.edge_id,
                swing_rad,
                length_change_m: end - start,
                projection_error_m: (end - dot / start).max(0.),
            });
        }
    }
    Ok(worst)
}

// Superpose compiled loads, including pressure strain present at BOTH
// endpoints. The compiler gives SUS the same restrained axes at zero travel.
fn interpolate(model: &CompiledModel, factor: f64) -> Result<SolverInput3D, String> {
    if factor == 0. {
        return Ok(model.sus_input.clone());
    }
    let mut out = model.ope_input.clone();
    if factor == 1. {
        return Ok(out);
    }
    for s in out.supports.values_mut() {
        for value in [
            &mut s.dx, &mut s.dy, &mut s.dz, &mut s.drx, &mut s.dry, &mut s.drz,
        ]
        .into_iter()
        .flatten()
        {
            *value *= factor;
        }
    }
    out.loads.clear();
    for (input, weight) in [(&model.sus_input, 1. - factor), (&model.ope_input, factor)] {
        for mut load in input.loads.iter().cloned() {
            match &mut load {
                SolverLoad3D::Nodal(f) => {
                    for v in [
                        &mut f.fx, &mut f.fy, &mut f.fz, &mut f.mx, &mut f.my, &mut f.mz,
                    ] {
                        *v *= weight;
                    }
                    f.bw = f.bw.map(|v| v * weight);
                }
                SolverLoad3D::Thermal(t) => {
                    t.dt_uniform *= weight;
                    t.dt_gradient_y *= weight;
                    t.dt_gradient_z *= weight;
                }
                SolverLoad3D::Distributed(q) => {
                    for v in [
                        &mut q.q_xi,
                        &mut q.q_xj,
                        &mut q.q_yi,
                        &mut q.q_yj,
                        &mut q.q_zi,
                        &mut q.q_zj,
                    ] {
                        *v *= weight;
                    }
                }
                _ => return Err("Unsupported load in structural history".into()),
            }
            out.loads.push(load);
        }
    }
    Ok(out)
}

pub fn review_load_path(
    net: &PipingNetwork,
    condition_id: &str,
    steps_per_leg: usize,
    cycles: usize,
) -> Result<History, String> {
    if !(1..=32).contains(&steps_per_leg) || !(1..=4).contains(&cycles) {
        return Err("Use 1–32 steps per leg and 1–4 cycles".into());
    }
    let condition = super::condition(net, condition_id)?;
    let model = compile_network(net, condition, &StressOptions::default())?;
    let mut input = ContactInput3D {
        solver: model.sus_input.clone(),
        gap_elements: model.gap_elements.clone(),
        max_iter: Some(contact_max_iter(model.gap_elements.len())),
        tolerance: Some(1e-7),
        max_flips: None,
        initial_state: Some(seated_state(&model.gap_elements)),
        freeze_state: false,
        settle_gaps: vec![],
        certify: false,
    };
    let stops = stops(net, &mut input)?;
    let mut prior = vec![0.; stops.len()];
    let mut loss = vec![0.; stops.len()];
    let mut previous = std::collections::HashMap::new();
    let mut baseline = BTreeMap::new();
    let mut steps = vec![];
    let mut warnings = model.warnings.clone();
    warnings.push("Diagnostic cycles only. Linear frame geometry, fixed condition properties, pressure elongation off and kinematic hardening at grounded stops. No design approval.".into());
    if !model.gap_elements.is_empty() {
        warnings.push("Contact depends on step size. Open gaps track the last free tangential position. Refine steps per leg and compare residuals at the same nodes.".into());
    }
    for index in 0..=2 * steps_per_leg * cycles {
        let phase = index % (2 * steps_per_leg);
        let factor = phase.min(2 * steps_per_leg - phase) as f64 / steps_per_leg as f64;
        input.solver = interpolate(&model, factor)?;
        let (mut out, branches) = solve_step(input.clone(), &stops, &prior, Some(&previous))
            .map_err(|err| format!("Load path step {index}, factor {factor:.4}: {err}"))?;
        for warning in out.diagnostics {
            if !warnings.contains(&warning) {
                warnings.push(warning);
            }
        }
        let disp: BTreeMap<_, _> = out
            .results
            .displacements
            .iter()
            .map(|d| (d.node_id, [d.ux, d.uy, d.uz, d.rx, d.ry, d.rz]))
            .collect();
        previous = disp
            .iter()
            .map(|(&id, d)| (id, [d[0], d[1], d[2]]))
            .collect();
        let mut max_shift_m = -1.;
        let mut shift_node = 0;
        for n in &net.nodes {
            let Some(d) = disp.get(&n.id) else { continue };
            let initial = baseline.entry(n.id).or_insert(*d);
            let change = (d[0] - initial[0])
                .hypot(d[1] - initial[1])
                .hypot(d[2] - initial[2]);
            if !change.is_finite() {
                return Err(format!("N{}: invalid motion", n.id));
            }
            if change > max_shift_m {
                max_shift_m = change;
                shift_node = n.id;
            }
        }
        if max_shift_m < 0. {
            return Err("No original node displacements available".into());
        }
        let mut rows = vec![];
        for (i, s) in stops.iter().enumerate() {
            let travel = disp[&s.node][s.dof];
            let r = out
                .results
                .reactions
                .iter_mut()
                .find(|r| r.node_id == s.node)
                .ok_or("Missing stop reaction")?;
            let branch = branches[i];
            if branch != 0 {
                let sign = f64::from(branch);
                let slip = prior[i] + sign * (sign * (travel - prior[i]) - s.knee).max(0.);
                loss[i] += (-s.offset(1)).max(0.) * (slip - prior[i]).abs();
                prior[i] = slip;
            }
            rows.push(StopPoint {
                node_id: s.node,
                dof: s.dof,
                travel,
                reaction: *reaction(r, s.dof),
                slip: prior[i],
                branch,
                dissipation_kj: loss[i],
            });
        }
        steps.push(Step {
            factor,
            stops: rows,
            max_shift_m,
            shift_node,
            geometry: largest_swing(&model, &out.results)?,
            closed_gaps: out.state.gaps.iter().filter(|g| g.closed).count(),
            sliding_gaps: out
                .state
                .gaps
                .iter()
                .filter(|g| g.closed && (g.slip != 0. || g.slip_2 != 0.))
                .count(),
        });
        // Carry converged offsets, test stick again even after sliding.
        for g in &mut out.state.gaps {
            g.slip = 0.;
            g.slip_2 = 0.;
        }
        input.initial_state = Some(out.state);
    }
    Ok(History {
        condition_id: condition_id.into(),
        steps_per_leg,
        cycles,
        steps,
        warnings,
    })
}
