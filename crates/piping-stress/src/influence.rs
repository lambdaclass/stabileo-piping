//! Sustained-load influence coefficients for exact support layout optimisation.
//!
//! In the linear sustained case (weight and pressure, bilateral supports) every member force
//! and displacement is affine in the reactions of the candidate supports. This module builds
//! that affine map with the same compiled model and solver as the stress check: one solve with
//! every candidate free, then one per candidate with only a unit upward force there. A layout is
//! then "candidate i supported ⇔ u_z(i) = 0 with reaction R_i", and the ASME B31.3 sustained
//! stress SL at each element end is a convex (second-order cone) function of the reactions.

use std::collections::HashMap;
use std::f64::consts::PI;

use dedaliano_engine::solver::linear::{prepare_static_3d, solve_3d};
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
/// SL = √((|N + thrust|/A + i·√(My² + Mz²)/Z)² + (i_t·|Mt|/Z)²), stresses in MPa, with `N`
/// positive in tension (F_a includes the pressure force, ASME B31.3 §320.2).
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
        let s_a = (self.axial_kn.at(reactions) + self.thrust_kn).abs() / self.area_m2 / 1000.0;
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

/// Why the influence of a set of candidates cannot be built.
#[derive(Debug, Clone, PartialEq)]
pub enum InfluenceError {
    /// The candidate is not a node of the network.
    UnknownCandidate(NodeId),
    /// The candidate is not a node of the frame model: a bend corner is replaced by its arc.
    NotAFrameNode(NodeId),
    /// The model could not be compiled or solved.
    Model(String),
}

impl std::fmt::Display for InfluenceError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::UnknownCandidate(id) => write!(f, "Candidate node {id} is not in the network"),
            Self::NotAFrameNode(id) => write!(
                f,
                "Candidate node {id} is not a node of the frame model (a bend corner is replaced by its arc); pick a node on a straight run"
            ),
            Self::Model(msg) => f.write_str(msg),
        }
    }
}

impl std::error::Error for InfluenceError {}

impl From<String> for InfluenceError {
    fn from(msg: String) -> Self {
        Self::Model(msg)
    }
}

/// Influence of the candidate supports on the linear sustained case of `cond`. The candidates
/// are freed; every other support keeps its kind, modelled bilaterally (no lift-off, gaps or
/// friction), as in the linear stress solve.
///
/// The coefficients of candidate j are the response to a unit upward force at j alone (every
/// sustained load cleared), not the difference between a loaded solve with and without it:
/// that difference cancels the base response and loses its digits when the loads are large.
pub fn sustained_influence(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    opts: &StressOptions,
    candidates: &[NodeId],
) -> Result<SustainedInfluence, InfluenceError> {
    net.reject_line_stop_stiffness("The linear support influence study")?;
    piping_ir::validate::validate_support_targets(net)?;
    let mut freed = net.clone();
    for &id in candidates {
        let node = freed.nodes.iter_mut().find(|n| n.id == id).ok_or(InfluenceError::UnknownCandidate(id))?;
        node.support = SupportKind::Free;
        // Only the released copy loses the candidate's directional restraints.
        freed.stress_data.guide_stops.remove(&id);
        freed.stress_data.fixed_dofs.remove(&id);
        freed.stress_data.one_way_dofs.remove(&id);
    }
    let mut linear = opts.clone();
    linear.use_nonlinear_contact = false;
    linear.certify_linear = false;
    linear.friction_envelope = false;
    let compiled = compile_network(&freed, cond, &linear)?;
    for &id in candidates {
        if !compiled.sus_input.nodes.contains_key(&id.to_string()) {
            return Err(InfluenceError::NotAFrameNode(id));
        }
    }
    let base = solve_3d(&compiled.sus_input).map_err(|e| {
        InfluenceError::Model(format!(
            "The sustained model with every candidate free cannot be solved ({e}); keep enough fixed supports (anchors, guides) for stability"
        ))
    })?;
    // The same structure with no load and no prescribed support displacement.
    let mut unloaded = compiled.sus_input.clone();
    unloaded.loads.clear();
    for sup in unloaded.supports.values_mut() {
        (sup.dx, sup.dy, sup.dz, sup.drx, sup.dry, sup.drz) = (None, None, None, None, None, None);
    }
    // One factorization of the stiffness serves every unit load.
    let prepared = prepare_static_3d(&unloaded).map_err(InfluenceError::Model)?;
    let mut unit = Vec::with_capacity(candidates.len());
    for &id in candidates {
        let load = SolverLoad3D::Nodal(SolverNodalLoad3D {
            node_id: id,
            fx: 0.0,
            fy: 0.0,
            fz: 1.0,
            mx: 0.0,
            my: 0.0,
            mz: 0.0,
            bw: None,
        });
        unit.push(prepared.solve_loads(&[load]).map_err(InfluenceError::Model)?);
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
        let coefficients = unit_f.iter().map(|u| u.get(&elem).map(|f| f[k])).collect::<Option<Vec<_>>>()?;
        Some(Affine { base: b, coefficients })
    };

    let mut ends = Vec::new();
    for edge_meta in &compiled.edges {
        let mat = net
            .materials
            .get(&edge_meta.material_key)
            .ok_or_else(|| InfluenceError::Model(format!("Missing material '{}'", edge_meta.material_key)))?;
        let sh = mat.allowable_mpa_for_wall(edge_meta.temperature_c, edge_meta.dims.wall_m);
        let is_rigid_pump = linear.rigidize_valves_and_pumps
            && net.edge(edge_meta.edge_id).is_some_and(|e| matches!(e.kind, EdgeKind::Pump { .. }));
        let casing = if is_rigid_pump { RIGID_STIFFNESS_FACTOR } else { 1.0 };
        let od = edge_meta.dims.od_m;
        let t_corr = edge_meta.dims.wall_m - edge_meta.corrosion_allowance_m;
        if !(t_corr > 1e-6 && 2.0 * t_corr < od) {
            return Err(InfluenceError::Model(format!("Edge {}: corrosion allowance exceeds the wall", edge_meta.edge_id)));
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
                    i_sus: linear.sustained_index(i_in.max(i_out), em.is_bend),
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
        let coefficients = unit_u.iter().map(|u| u.get(&node.id).copied().unwrap_or(0.0)).collect();
        vertical.push((node.id, Affine { base: b, coefficients }));
    }
    // Preloaded spring hangers carry their preset on top of the engine's reaction.
    let total_load_kn = base.reactions.iter().map(|r| r.fz).sum::<f64>()
        + compiled.spring_preloads.values().sum::<f64>();
    Ok(SustainedInfluence { candidates: candidates.to_vec(), ends, vertical_displacements_m: vertical, total_load_kn })
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use piping_ir::{Fluid, HydraulicNodeKind, MaterialSpec, PipingEdge, PipingNode};

    use super::*;

    /// DN50 water line through `points`, anchored at both ends; `bend` sets a bend radius on
    /// the edge into node 2.
    fn line(points: &[[f64; 3]], bend: Option<f64>) -> PipingNetwork {
        let mut materials = BTreeMap::new();
        materials.insert("a106".into(), MaterialSpec::a106_gr_b());
        let n = points.len();
        let nodes = points
            .iter()
            .enumerate()
            .map(|(i, &position)| PipingNode {
                id: i + 1,
                name: None,
                position,
                hydraulic: if i == 0 {
                    piping_ir::HydraulicNodeKind::Reservoir { total_head_m: 60.0 }
                } else {
                    HydraulicNodeKind::Junction { demand_m3_s: if i == n - 1 { 0.001 } else { 0.0 } }
                },
                support: if i == 0 || i == n - 1 { SupportKind::Anchor } else { SupportKind::Free },
                imposed_displacement_m: None,
                external_load_kn: None,
            })
            .collect();
        let edges = (1..n)
            .map(|i| PipingEdge {
                hydraulic_data: Default::default(),
                id: i,
                name: None,
                from: i,
                to: i + 1,
                kind: EdgeKind::Pipe {
                    dn: 50,
                    schedule: "40".into(),
                    roughness_m: 4.5e-5,
                    minor_loss_k: 0.0,
                    bend_radius_m: if i == 1 { bend } else { None },
                    insulation_thickness_m: 0.0,
                    insulation_density_kg_m3: 0.0,
                },
                material: "a106".into(),
            })
            .collect();
        PipingNetwork {
            version: 1,
            name: "influence".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials,
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Ambient".into(),
                temperature_c: 21.0,
                pressure_pa: 0.0,
                cycles: 7_000,
            }],
            nodes,
            edges,
            stress_data: Default::default(),
            obstacles: Vec::new(),
        }
    }

    fn linear() -> StressOptions {
        StressOptions { use_nonlinear_contact: false, certify_linear: false, ..Default::default() }
    }

    #[test]
    fn influence_coefficients_do_not_depend_on_the_base_loads() {
        // The model is linear: the response to a unit force at a candidate is the same with
        // or without the sustained loads. A huge point load elsewhere must not leak into the
        // coefficients through cancellation.
        let points: Vec<[f64; 3]> = (0..=8).map(|i| [1.5 * i as f64, 0.0, 3.0]).collect();
        let plain = line(&points, None);
        let mut loaded = plain.clone();
        loaded.nodes[2].external_load_kn = Some([0.0, 0.0, -1.0e9, 0.0, 0.0, 0.0]);
        let candidates = [4, 6];
        let a = sustained_influence(&plain, &plain.conditions[0], &linear(), &candidates).unwrap();
        let b = sustained_influence(&loaded, &loaded.conditions[0], &linear(), &candidates).unwrap();
        let close = |x: &[f64], y: &[f64]| {
            let scale = x.iter().chain(y).fold(0.0_f64, |m, v| m.max(v.abs()));
            x.iter().zip(y).all(|(p, q)| (p - q).abs() <= 1e-9 * scale)
        };
        for ((na, ua), (nb, ub)) in a.vertical_displacements_m.iter().zip(&b.vertical_displacements_m) {
            assert_eq!(na, nb);
            assert!(close(&ua.coefficients, &ub.coefficients), "node {na}: {:?} vs {:?}", ua.coefficients, ub.coefficients);
        }
        assert_eq!(a.ends.len(), b.ends.len());
        for (ea, eb) in a.ends.iter().zip(&b.ends) {
            for (fa, fb) in [(&ea.axial_kn, &eb.axial_kn), (&ea.moment_y_knm, &eb.moment_y_knm), (&ea.moment_z_knm, &eb.moment_z_knm)] {
                assert!(close(&fa.coefficients, &fb.coefficients), "edge {}: {:?} vs {:?}", ea.edge_id, fa.coefficients, fb.coefficients);
            }
        }
    }

    #[test]
    fn a_bend_corner_candidate_is_reported_as_such() {
        let net = line(&[[0.0, 0.0, 3.0], [4.0, 0.0, 3.0], [4.0, 4.0, 3.0]], Some(0.3));
        let err = sustained_influence(&net, &net.conditions[0], &linear(), &[2]).unwrap_err();
        assert_eq!(err, InfluenceError::NotAFrameNode(2));
        let err = sustained_influence(&net, &net.conditions[0], &linear(), &[9]).unwrap_err();
        assert_eq!(err, InfluenceError::UnknownCandidate(9));
    }
}
