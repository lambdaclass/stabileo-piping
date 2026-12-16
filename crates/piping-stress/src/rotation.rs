//! Independent operating-load displacement review for mechanical frames.
use crate::{
    bilinear::{
        condition,
        history::{largest_swing, Chord},
    },
    compiler::{compile_network, refine_frame},
    StressOptions,
};
use dedaliano_engine::{
    solver::{linear::solve_3d, solve_corotational_3d},
    types::{Severity, SolverLoad3D},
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
    pub warnings: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Motion {
    pub node_id: NodeId,
    pub linear_m: [f64; 3],
    pub translation_m: [f64; 3],
    pub rotation_rad: [f64; 3],
    pub difference_m: f64,
}

/// Ramp all OPE forces proportionally from zero. Never replace unsupported
/// strains or support motion with fixed equivalent global forces.
pub fn review_large_rotation(
    net: &PipingNetwork,
    condition_id: &str,
    increments: usize,
    divisions: usize,
) -> Result<RotationReview, String> {
    if !(1..=64).contains(&increments) || !(1..=64).contains(&divisions) {
        return Err("Use 1–64 load increments and 1–64 divisions per straight member".into());
    }
    let mut model = compile_network(
        net,
        condition(net, condition_id)?,
        // Compile pressure strain for the capability check, even though
        // conventional stress runs leave Bourdon elongation off by default.
        &StressOptions {
            enable_bourdon: true,
            ..StressOptions::default()
        },
    )?;
    let frame = &model.ope_input;
    let mut excluded = vec![];
    if frame
        .loads
        .iter()
        .chain(&model.sus_input.loads)
        .any(|f| matches!(f, SolverLoad3D::Thermal(_)))
    {
        excluded.push("thermal or pressure strain");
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
    if net
        .stress_data
        .bilinear_stops
        .values()
        .any(|s| !s.is_empty())
    {
        excluded.push("bilinear stops");
    }
    if !excluded.is_empty() {
        return Err(format!("3D rotation review excludes {}. No loads removed. Use the linear-geometry load path for this condition.",excluded.join(", ")));
    }
    // The engine assembles a dense reference stiffness before sparse iterations.
    let refined =
        frame.nodes.len() + model.elements.iter().filter(|m| !m.is_bend).count() * (divisions - 1);
    if refined > 600 {
        return Err(format!("Rotation review needs up to {refined} nodes. Reduce divisions or use a smaller frame (600 node limit)."));
    }
    refine_frame(&mut model, divisions);
    let frame = &model.ope_input;
    let result = solve_corotational_3d(frame, 60, 1e-7, increments, false)?;
    if !result.converged || result.load_factor != 1. {
        return Err(format!("Rotation review stopped at {:.2}% load. Partial solution withheld. Increase increments or inspect stability.",result.load_factor*100.));
    }
    let linear = solve_3d(frame)?;
    let base: BTreeMap<_, _> = linear
        .displacements
        .iter()
        .map(|d| (d.node_id, [d.ux, d.uy, d.uz]))
        .collect();
    let mut nodes = vec![];
    let mut warnings = model.warnings.clone();
    warnings.push("3D mechanical frame review only. Compare mesh and load increments before interpreting motion. No code stresses or design approval.".into());
    for r in [&result.results, &linear] {
        for d in &r.structured_diagnostics {
            match d.severity {
                Severity::Error => return Err(d.message.clone()),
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
    warnings.sort();
    warnings.dedup();
    let original: std::collections::BTreeSet<_> = net.nodes.iter().map(|n| n.id).collect();
    for d in &result.results.displacements {
        if !original.contains(&d.node_id) {
            continue;
        }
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
            node_id: d.node_id,
            linear_m,
            translation_m: [d.ux, d.uy, d.uz],
            rotation_rad: [d.rx, d.ry, d.rz],
            difference_m,
        });
    }
    nodes.sort_by(|a, b| b.difference_m.total_cmp(&a.difference_m));
    Ok(RotationReview {
        condition_id: condition_id.into(),
        increments,
        iterations: result.iterations,
        divisions,
        nodes,
        geometry: largest_swing(&model, &result.results)?,
        warnings,
    })
}
