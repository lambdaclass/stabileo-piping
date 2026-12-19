//! Optional sensitivity to a supplied free rotation of a generated elbow.
//! The extra strain field is confined to a fresh contact history.
use super::{PressureContact, PressureStep, StepSensitivity};
use crate::compiler::CompiledModel;
use dedaliano_engine::types::{SolverLoad3D, SolverThermalLoad3D};
use piping_ir::NodeId;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BendOpening {
    pub node_id: NodeId,
    /// Free reduction in total turn per MPa of internal gauge pressure.
    #[serde(rename = "microRadPerMpa")]
    pub micro_rad_per_mpa: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BendOpeningStudy {
    pub bend_openings: Vec<BendOpening>,
    pub steps: Vec<OpeningStep>,
    /// Independent coarse replay of the supplied rotations, across all faces.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step_sensitivity: Option<StepSensitivity>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpeningStep {
    pub pressure_pa: f64,
    pub contacts: Vec<PressureContact>,
}

pub(super) fn validate(inputs: &[BendOpening], max_pa: f64) -> Result<(), String> {
    let mut seen = HashSet::new();
    for &BendOpening {
        node_id,
        micro_rad_per_mpa: rate,
    } in inputs
    {
        if !seen.insert(node_id) {
            return Err(format!("Duplicate bend opening at N{node_id}"));
        }
        let angle = rate * 1e-6 * (max_pa / 1e6);
        if !(rate.is_finite() && angle > 0. && angle <= 0.01) {
            return Err(format!("N{node_id}: use a positive bend opening in µrad/MPa with at most 0.01 rad at peak pressure"));
        }
    }
    Ok(())
}

pub(super) fn apply(
    model: &mut CompiledModel,
    inputs: &[BendOpening],
    pa: f64,
) -> Result<(), String> {
    let solver = &mut model.ope_input;
    let bends: HashMap<_, _> = model.bend_points.iter().copied().collect();
    let edges: HashMap<_, _> = model.edges.iter().map(|e| (e.edge_id, e)).collect();
    let mut by_start = HashMap::new();
    for meta in model.elements.iter().filter(|m| m.is_bend) {
        let elem = solver
            .elements
            .get(&meta.solver_element_id.to_string())
            .ok_or_else(|| format!("Missing arc element {}", meta.solver_element_id))?;
        by_start.insert(elem.node_i, (elem, meta));
    }
    for input in inputs {
        let node = input.node_id;
        let invalid =
            || format!("N{node}: opening requires a generated smooth elbow with its own arc");
        let &[mut start, _, end] = bends.get(&node).ok_or_else(invalid)?;
        let mut chords = Vec::new();
        let mut length = 0.;
        let mut turn = 0.;
        // Follow the compiler's directed tangent-to-tangent chain. Imported
        // chords and neighbouring straight elements are not part of it.
        while start != end {
            let &(elem, meta) = by_start.get(&start).ok_or_else(invalid)?;
            let edge = edges.get(&meta.edge_id).ok_or_else(invalid)?;
            if edge.miter.is_some() || chords.len() >= by_start.len() {
                return Err(invalid());
            }
            let radius = edge.bend_radius_m.ok_or_else(invalid)?;
            let a = solver.nodes.get(&start.to_string()).ok_or_else(invalid)?;
            let b = solver
                .nodes
                .get(&elem.node_j.to_string())
                .ok_or_else(invalid)?;
            let l = (b.x - a.x).hypot(b.y - a.y).hypot(b.z - a.z);
            let [ny, nz] = meta.in_plane_start.ok_or_else(invalid)?;
            let norm = ny.hypot(nz);
            if !(l > 0. && norm > 0. && norm.is_finite()) {
                return Err(invalid());
            }
            length += l;
            turn += 2. * (l / (2. * radius)).asin();
            chords.push((elem.id, ny / norm, nz / norm, edge.dims.od_m));
            start = elem.node_j;
        }
        let angle = input.micro_rad_per_mpa * 1e-6 * (pa / 1e6);
        if !(angle < turn && length.is_finite() && (angle / length).is_finite()) {
            return Err(format!(
                "N{node}: pressure opening must be smaller than the bend turn"
            ));
        }
        // FEF gradients produce +My from gradient Z and +Mz from gradient Y.
        // Encode curvature as alpha * gradient / depth (rad/m).
        // Integrating over *all* chords gives -angle about the bend normal.
        // No thermal or axial pressure strain is added a second time.
        let curvature = -angle / length;
        const ALPHA: f64 = 1e-5;
        for (element_id, ny, nz, od) in chords {
            solver
                .loads
                .push(SolverLoad3D::Thermal(SolverThermalLoad3D {
                    element_id,
                    dt_uniform: 0.,
                    dt_gradient_y: curvature * nz * od / ALPHA,
                    dt_gradient_z: curvature * ny * od / ALPHA,
                    alpha: Some(ALPHA),
                    depth_y: Some(od),
                    depth_z: Some(od),
                }));
        }
    }
    Ok(())
}

pub(super) fn study(
    inputs: &[BendOpening],
    base: &[PressureStep],
    alt: Vec<PressureStep>,
    step_sensitivity: Option<StepSensitivity>,
) -> Result<BendOpeningStudy, String> {
    if base.len() != alt.len()
        || base.iter().zip(&alt).any(|(a, b)| {
            a.pressure_pa != b.pressure_pa
                || a.contacts.len() != b.contacts.len()
                || a.contacts.iter().zip(&b.contacts).any(|(x, y)| {
                    x.gap_id != y.gap_id || x.node_id != y.node_id || x.normal != y.normal
                })
        })
    {
        return Err("Bend opening study changed the pressure grid or contact layout".into());
    }
    Ok(BendOpeningStudy {
        bend_openings: inputs.to_vec(),
        step_sensitivity,
        steps: alt
            .into_iter()
            .map(|s| OpeningStep {
                pressure_pa: s.pressure_pa,
                contacts: s.contacts,
            })
            .collect(),
    })
}
