//! Independent operating-load displacement review for mechanical frames.
use crate::{
    bilinear::{
        condition,
        history::{chord_extremes, stations, Chord},
    },
    compiler::{check_review_movements, compile_frame, FrameMode},
    BendPoint, StressOptions,
};
use dedaliano_engine::{
    solver::{linear::solve_3d, solve_corotational_3d},
    types::{DiagnosticCode, Severity, SolverInput3D, SolverLoad3D, SolverNodalLoad3D},
};
use piping_ir::{NodeId, PipingNetwork};
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RotationReview {
    pub condition_id: String,
    pub increments: usize,
    pub iterations: usize,
    pub divisions: usize,
    pub nodes: Vec<Motion>,
    pub geometry: Option<Chord>,
    pub axial: Option<Chord>,
    pub bend_elements: usize,
    pub warnings: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Motion {
    pub node_id: Option<NodeId>,
    pub edge_id: Option<usize>,
    pub bend_point: Option<BendPoint>,
    pub position_m: [f64; 3],
    pub linear_m: [f64; 3],
    pub translation_m: [f64; 3],
    pub rotation_rad: [f64; 3],
    pub difference_m: f64,
}

/// The compiler's only distributed load is uniform gravity, in the
/// undeformed local axes. Transfer each segment's weight to its two nodes
/// so it stays vertical without fixed reference end couples. Both solves
/// use this same quadrature, which converges as the mesh is refined.
pub(crate) fn lump_gravity(frame: &mut SolverInput3D) -> Result<(), String> {
    for load in std::mem::take(&mut frame.loads) {
        let SolverLoad3D::Distributed(q) = &load else {
            frame.loads.push(load);
            continue;
        };
        if q.a.is_some() || q.b.is_some() || [q.q_xi, q.q_yi, q.q_zi] != [q.q_xj, q.q_yj, q.q_zj] {
            return Err("Expected uniform full-span gravity".into());
        }
        let e = &frame.elements[&q.element_id.to_string()];
        let a = &frame.nodes[&e.node_i.to_string()];
        let b = &frame.nodes[&e.node_j.to_string()];
        let length = (b.x - a.x).hypot(b.y - a.y).hypot(b.z - a.z);
        let (x, y, z) = dedaliano_engine::element::compute_local_axes_3d(
            a.x, a.y, a.z, b.x, b.y, b.z, None, None, None, None, false,
        );
        let [fx, fy, fz] =
            std::array::from_fn(|i| 0.5 * length * (x[i] * q.q_xi + y[i] * q.q_yi + z[i] * q.q_zi));
        for node_id in [e.node_i, e.node_j] {
            frame.loads.push(SolverLoad3D::Nodal(SolverNodalLoad3D {
                node_id,
                fx,
                fy,
                fz,
                mx: 0.,
                my: 0.,
                mz: 0.,
                bw: None,
            }));
        }
    }
    Ok(())
}

/// Ramp all OPE forces proportionally from zero. Never replace unsupported
/// strains or support motion with fixed equivalent global forces.
pub fn review_large_rotation(
    net: &PipingNetwork,
    condition_id: &str,
    increments: usize,
    divisions: usize,
) -> Result<RotationReview, String> {
    if !(1..=64).contains(&increments) || !(2..=64).contains(&divisions) {
        return Err("Use 1–64 load increments and 2–64 divisions per straight member".into());
    }
    let cond = condition(net, condition_id)?;
    if net
        .stress_data
        .bilinear_stops
        .values()
        .any(|s| !s.is_empty())
    {
        return Err("3D rotation review excludes bilinear stops. Use the linear-geometry load path to review stop history.".into());
    }
    let mut model = compile_frame(net, cond, &StressOptions::default(), FrameMode::LargeRotation(divisions))?;
    let frame = &model.ope_input;
    let mut excluded = vec![];
    if model
        .edges
        .iter()
        .any(|e| e.pressure_pa != 0. || e.thermal_strain != 0.)
        || frame
            .loads
            .iter()
            .any(|f| matches!(f, SolverLoad3D::Thermal(_)))
    {
        excluded.push("thermal or pressure strain (requires zero gauge pressure on every member)");
    }
    if frame
        .supports
        .values()
        .any(|s| [s.krx, s.kry, s.krz].into_iter().flatten().any(|k| k != 0.))
    {
        excluded.push("rotational springs with fixed axes");
    }
    // A component of a finite rotation vector is not an independent
    // fixed-axis hinge. Only fully fixed or fully free rotations are supported.
    if frame.supports.values().any(|s| s.rrx != s.rry || s.rry != s.rrz) {
        excluded.push("partial rotational restraints");
    }
    if frame.supports.values().any(|s| {
        [s.dx, s.dy, s.dz, s.drx, s.dry, s.drz]
            .into_iter()
            .flatten()
            .any(|v| v != 0.)
    }) {
        excluded.push("prescribed movements");
    }
    if !model.gap_elements.is_empty() {
        excluded.push("gap or friction contact");
    }
    if !excluded.is_empty() {
        return Err(format!(
            "3D rotation review excludes {}. No motion comparison was computed.",
            excluded.join(", ")
        ));
    }
    check_review_movements(net, condition_id, &model)
        .map_err(|why| format!("3D rotation review excludes unrepresented inputs. {why}"))?;
    lump_gravity(&mut model.ope_input)?;
    let points = stations(net, &model);
    let frame = &model.ope_input;
    let result = solve_corotational_3d(frame, 60, 1e-7, increments, false)?;
    if !result.converged || result.load_factor != 1. {
        return Err(format!("Rotation review stopped at {:.2}% load. Partial solution withheld. Check stability, member resolution and load increments.",result.load_factor*100.));
    }
    let linear = solve_3d(frame)?;
    let base: BTreeMap<_, _> = linear
        .displacements
        .iter()
        .map(|d| (d.node_id, [d.ux, d.uy, d.uz]))
        .collect();
    let mut nodes = vec![];
    let mut warnings = model.warnings.clone();
    warnings.push("3D mechanical frame review only. Both meshes use nodal gravity. Refine the mesh and load increments independently before interpreting motion. No code stresses or design approval.".into());
    let mut near_y = false;
    for r in [&result.results, &linear] {
        for d in &r.structured_diagnostics {
            match d.severity {
                Severity::Error => return Err(d.message.clone()),
                Severity::Warning if matches!(d.code, DiagnosticCode::SuspiciousLocalAxis)
                    && d.message.contains("is nearly vertical") => {
                    near_y = true;
                }
                Severity::Warning => warnings.push(d.message.clone()),
                Severity::Info => {}
            }
        }
        warnings.extend(
            r.solver_diagnostics
                .iter()
                .filter(|d| d.severity != "info")
                .map(|d| d.message.clone()),
        );
        warnings.extend(r.diagnostics.iter().map(|d| d.message.clone()));
    }
    if near_y {
        warnings.push("Some members run near global Y. Check local y/z orientation at the default axis transition.".into());
    }
    warnings.sort();
    warnings.dedup();
    for d in &result.results.displacements {
        let point = points
            .get(&d.node_id)
            .ok_or("Unmapped structural station")?;
        let linear_m = *base
            .get(&d.node_id)
            .ok_or("Missing linear comparison displacement")?;
        let difference_m = (d.ux - linear_m[0])
            .hypot(d.uy - linear_m[1])
            .hypot(d.uz - linear_m[2]);
        if !difference_m.is_finite() || ![d.rx, d.ry, d.rz].iter().all(|v| v.is_finite()) {
            return Err("Invalid frame displacement".into());
        }
        nodes.push(Motion {
            node_id: point.node,
            edge_id: point.edge,
            bend_point: point.bend,
            position_m: point.position,
            linear_m,
            translation_m: [d.ux, d.uy, d.uz],
            rotation_rad: [d.rx, d.ry, d.rz],
            difference_m,
        });
    }
    if nodes.is_empty() || nodes.len() != points.len() {
        return Err("Incomplete set of structural stations".into());
    }
    let (geometry, axial) = chord_extremes(&model, &result.results)?;
    nodes.sort_by(|a, b| b.difference_m.total_cmp(&a.difference_m));
    Ok(RotationReview {
        condition_id: condition_id.into(),
        increments,
        iterations: result.iterations,
        divisions,
        nodes,
        geometry,
        axial,
        bend_elements: model.elements.iter().filter(|m| m.is_bend).count(),
        warnings,
    })
}
