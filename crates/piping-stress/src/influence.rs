//! Sustained-load influence coefficients for exact support layout optimisation.
//!
//! In the linear sustained case (weight and pressure, bilateral supports) every member force
//! and displacement is affine in the reactions of the candidate supports. This module builds
//! that affine map with the same compiled model and solver as the stress check: one solve with
//! every candidate free, then one per candidate with a unit upward force there. A layout is
//! then "candidate i supported ⇔ u_z(i) = 0 with reaction R_i", and the ASME B31.3 sustained
//! stress SL at each element end is a convex (second-order cone) function of the reactions.

use std::collections::HashMap;
use std::f64::consts::PI;

use dedaliano_engine::solver::linear::solve_3d;
use dedaliano_engine::types::{AnalysisResults3D, SolverLoad3D, SolverNodalLoad3D};
use piping_ir::{EdgeId, EdgeKind, NodeId, OperatingCondition, PipingNetwork, SupportKind};
use serde::{Deserialize, Serialize};

use crate::compiler::{compile_network, RIGID_STIFFNESS_FACTOR};
use crate::StressOptions;

/// An affine function `value = base + Σ_j coefficients[j]·R_j` of the candidate reactions
/// (kN, upward positive).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Affine {
    pub base: f64,
    pub coefficients: Vec<f64>,
}

impl Affine {
    pub fn at(&self, reactions: &[f64]) -> f64 {
        self.base + self.coefficients.iter().zip(reactions).map(|(c, r)| c * r).sum::<f64>()
    }
}

/// One element end with what ASME B31.3 SL needs:
/// SL = √((|N| + thrust)/A + i·√(My² + Mz²)/Z)² + (i_t·|Mt|/Z)²), stresses in MPa.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SustainedEnd {
    pub edge_id: EdgeId,
    /// Axial force, torsion and the two bending moments, kN and kN·m.
    pub axial_kn: Affine,
    pub torsion_knm: Affine,
    pub moment_y_knm: Affine,
    pub moment_z_knm: Affine,
    /// Sustained SIFs 0.75·i ≥ 1 (bending and torsion).
    pub i_sus: f64,
    pub i_t_sus: f64,
    /// Corroded metal area and section modulus, m² and m³.
    pub area_m2: f64,
    pub modulus_m3: f64,
    /// Pressure end thrust P·A_bore, kN.
    pub thrust_kn: f64,
    /// Hot allowable Sh, MPa.
    pub sh_mpa: f64,
}

impl SustainedEnd {
    /// SL in MPa at the given candidate reactions.
    pub fn sl_mpa(&self, reactions: &[f64]) -> f64 {
        let s_a = (self.axial_kn.at(reactions).abs() + self.thrust_kn) / self.area_m2 / 1000.0;
        let s_b = self.i_sus * self.moment_y_knm.at(reactions).hypot(self.moment_z_knm.at(reactions))
            / self.modulus_m3
            / 1000.0;
        let s_t = self.i_t_sus * self.torsion_knm.at(reactions).abs() / self.modulus_m3 / 1000.0;
        (s_a + s_b).hypot(s_t)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SustainedInfluence {
    pub candidates: Vec<NodeId>,
    pub ends: Vec<SustainedEnd>,
    /// Vertical displacement of every pipe node in the frame model, m.
    pub vertical_displacements_m: Vec<(NodeId, Affine)>,
    /// Total downward sustained load carried by the supports, kN.
    pub total_load_kn: f64,
}

/// Influence of the candidate supports on the linear sustained case of `cond`. The candidates
/// are freed; every other support keeps its kind, modelled bilaterally (no lift-off, gaps or
/// friction), as in the linear stress solve.
pub fn sustained_influence(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    opts: &StressOptions,
    candidates: &[NodeId],
) -> Result<SustainedInfluence, String> {
    let mut freed = net.clone();
    for &id in candidates {
        let node = freed
            .nodes
            .iter_mut()
            .find(|n| n.id == id)
            .ok_or_else(|| format!("Candidate node {id} is not in the network"))?;
        node.support = SupportKind::Free;
    }
    let mut linear = opts.clone();
    linear.use_nonlinear_contact = false;
    linear.certify_linear = false;
    linear.friction_envelope = false;
    let compiled = compile_network(&freed, cond, &linear)?;
    for &id in candidates {
        if !compiled.sus_input.nodes.contains_key(&id.to_string()) {
            return Err(format!(
                "Candidate node {id} is not a node of the frame model (a bend corner is replaced by its arc); pick a node on a straight run"
            ));
        }
    }
    let base = solve_3d(&compiled.sus_input).map_err(|e| {
        format!("The sustained model with every candidate free cannot be solved ({e}); keep enough fixed supports (anchors, guides) for stability")
    })?;
    let mut unit = Vec::with_capacity(candidates.len());
    for &id in candidates {
        let mut input = compiled.sus_input.clone();
        input.loads.push(SolverLoad3D::Nodal(SolverNodalLoad3D {
            node_id: id,
            fx: 0.0,
            fy: 0.0,
            fz: 1.0,
            mx: 0.0,
            my: 0.0,
            mz: 0.0,
            bw: None,
        }));
        unit.push(solve_3d(&input)?);
    }

    let forces = |r: &AnalysisResults3D| -> HashMap<usize, [f64; 8]> {
        r.element_forces
            .iter()
            .map(|f| {
                (f.element_id, [f.n_start, f.mx_start, f.my_start, f.mz_start, f.n_end, f.mx_end, f.my_end, f.mz_end])
            })
            .collect()
    };
    let base_f = forces(&base);
    let unit_f: Vec<_> = unit.iter().map(forces).collect();
    let affine = |elem: usize, k: usize| -> Option<Affine> {
        let b = base_f.get(&elem)?[k];
        let coefficients = unit_f.iter().map(|u| u.get(&elem).map(|f| f[k] - b)).collect::<Option<Vec<_>>>()?;
        Some(Affine { base: b, coefficients })
    };

    let mut ends = Vec::new();
    for edge_meta in &compiled.edges {
        let mat = net
            .materials
            .get(&edge_meta.material_key)
            .ok_or_else(|| format!("Missing material '{}'", edge_meta.material_key))?;
        let sh = mat.allowable_mpa(edge_meta.temperature_c);
        let is_rigid_pump = linear.rigidize_valves_and_pumps
            && net.edge(edge_meta.edge_id).is_some_and(|e| matches!(e.kind, EdgeKind::Pump { .. }));
        let casing = if is_rigid_pump { RIGID_STIFFNESS_FACTOR } else { 1.0 };
        let od = edge_meta.dims.od_m;
        let t_corr = edge_meta.dims.wall_m - linear.corrosion_allowance_m.max(0.0);
        if !(t_corr > 1e-6 && 2.0 * t_corr < od) {
            return Err(format!("Edge {}: corrosion allowance exceeds the wall", edge_meta.edge_id));
        }
        let id_corr = od - 2.0 * t_corr;
        let area = 0.25 * PI * (od * od - id_corr * id_corr) * casing;
        let modulus = (PI / 32.0) * (od.powi(4) - id_corr.powi(4)) / od * casing;
        let thrust = edge_meta.pressure_pa.max(0.0) * 1e-3 * 0.25 * PI * id_corr * id_corr;
        for em in compiled.elements.iter().filter(|em| em.edge_id == edge_meta.edge_id) {
            let sides = [(0, em.i_in_start, em.i_out_start, em.i_t_start), (4, em.i_in_end, em.i_out_end, em.i_t_end)];
            for (k, i_in, i_out, i_t) in sides {
                let e = em.solver_element_id;
                let (Some(n), Some(t), Some(my), Some(mz)) = (affine(e, k), affine(e, k + 1), affine(e, k + 2), affine(e, k + 3)) else {
                    continue;
                };
                ends.push(SustainedEnd {
                    edge_id: edge_meta.edge_id,
                    axial_kn: n,
                    torsion_knm: t,
                    moment_y_knm: my,
                    moment_z_knm: mz,
                    i_sus: (0.75 * i_in.max(i_out)).max(1.0),
                    i_t_sus: (0.75 * i_t).max(1.0),
                    area_m2: area,
                    modulus_m3: modulus,
                    thrust_kn: thrust,
                    sh_mpa: sh,
                });
            }
        }
    }

    let uz = |r: &AnalysisResults3D| -> HashMap<usize, f64> { r.displacements.iter().map(|d| (d.node_id, d.uz)).collect() };
    let base_u = uz(&base);
    let unit_u: Vec<_> = unit.iter().map(uz).collect();
    let mut vertical = Vec::new();
    for node in &net.nodes {
        let Some(&b) = base_u.get(&node.id) else { continue };
        let coefficients = unit_u.iter().map(|u| u.get(&node.id).map_or(0.0, |v| v - b)).collect();
        vertical.push((node.id, Affine { base: b, coefficients }));
    }
    let total_load_kn = base.reactions.iter().map(|r| r.fz).sum::<f64>();
    Ok(SustainedInfluence { candidates: candidates.to_vec(), ends, vertical_displacements_m: vertical, total_load_kn })
}
