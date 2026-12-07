//! Compiles a `PipingNetwork` into 3D structural models (`SolverInput3D`) for
//! sustained (`SUS`) and operating (`OPE`) load cases, with ASME B31J bend-arc
//! discretization and optional nonlinear contact gap elements.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::f64::consts::PI;

use dedaliano_engine::element::compute_local_axes_3d;
use dedaliano_engine::solver::contact::GapElement;
use dedaliano_engine::types::{
    MassInput3D, SolverDistributedLoad3D, SolverElement3D, SolverInput3D, SolverLoad3D,
    SolverMaterial, SolverNodalLoad3D, SolverNode3D, SolverSection3D, SolverSupport3D,
    SolverThermalLoad3D,
};
use piping_ir::units::GRAVITY;
use piping_ir::{
    lookup_pipe, EdgeId, EdgeKind, MaterialSpec, NodeId, OperatingCondition, PipeDimensions,
    PipingEdge, PipingNetwork, PipingNode, SupportKind, Vec3,
};

use crate::b31j::b31j_bend_factors;
use crate::StressOptions;

const BEND_CHORDS: usize = 8;

/// Metadata linking each generated FEA frame element back to its `PipingEdge`
/// and local B31J stress intensification / flexibility factors.
#[derive(Debug, Clone)]
pub(crate) struct CompiledElementMeta {
    pub solver_element_id: usize,
    pub edge_id: EdgeId,
    pub i_in: f64,
    pub i_out: f64,
}

/// Per-edge mechanical metadata in original `net.edges` order.
#[derive(Debug, Clone)]
pub(crate) struct CompiledEdgeMeta {
    pub edge_id: EdgeId,
    pub dims: PipeDimensions,
    pub material_key: String,
    pub flexibility_factor_k: f64,
    pub sif_in_plane: f64,
    pub sif_out_plane: f64,
}

/// Complete compiled structural problem for one operating condition.
#[derive(Debug, Clone)]
pub(crate) struct CompiledModel {
    pub sus_input: SolverInput3D,
    pub ope_input: SolverInput3D,
    pub gap_elements: Vec<GapElement>,
    pub use_nonlinear_contact: bool,
    /// Maps synthetic fixed ground node IDs back to the pipe `NodeId` they support.
    pub ground_to_pipe: HashMap<usize, NodeId>,
    pub elements: Vec<CompiledElementMeta>,
    pub edges: Vec<CompiledEdgeMeta>,
    /// ASME B31.3 §319.5.1 reaction modulus ratio `Em / Ea` per supported pipe node.
    pub node_modulus_ratio: BTreeMap<NodeId, f64>,
    pub warnings: Vec<String>,
}

struct EdgeResolved<'a> {
    edge: &'a PipingEdge,
    dims: PipeDimensions,
    mat: &'a MaterialSpec,
    mat_id: usize,
    sec_id: usize,
    weight_kn_m: f64,
    bend_radius_m: Option<f64>,
    is_pipe: bool,
    length: f64,
}

struct AcceptedBend {
    incoming_edge_idx: usize,
    arc_node_ids: Vec<usize>,
    k_flex: f64,
    i_in: f64,
    i_out: f64,
}

pub(crate) fn compile_network(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    opts: &StressOptions,
) -> Result<CompiledModel, String> {
    if net.nodes.is_empty() || net.edges.is_empty() {
        return Err("Piping network must contain at least one node and one edge".into());
    }

    let mut node_map: BTreeMap<NodeId, &PipingNode> = BTreeMap::new();
    let mut max_node_id: usize = 0;
    for n in &net.nodes {
        if node_map.insert(n.id, n).is_some() {
            return Err(format!("Duplicate node id {}", n.id));
        }
        max_node_id = max_node_id.max(n.id);
    }

    // Deterministic material and section ID tables.
    let mut mat_ids: BTreeMap<String, usize> = BTreeMap::new();
    let mut solver_materials: HashMap<String, SolverMaterial> = HashMap::new();
    let mut sec_ids: BTreeMap<(u32, String), usize> = BTreeMap::new();
    let mut solver_sections: HashMap<String, SolverSection3D> = HashMap::new();

    let mut resolved_edges: Vec<EdgeResolved<'_>> = Vec::with_capacity(net.edges.len());
    let mut node_edges: BTreeMap<NodeId, Vec<usize>> = BTreeMap::new();

    for (edge_idx, edge) in net.edges.iter().enumerate() {
        let n_from = node_map
            .get(&edge.from)
            .ok_or_else(|| format!("Edge {} references unknown from-node {}", edge.id, edge.from))?;
        let n_to = node_map
            .get(&edge.to)
            .ok_or_else(|| format!("Edge {} references unknown to-node {}", edge.id, edge.to))?;
        let len = dist3(n_from.position, n_to.position);
        if !(len.is_finite() && len > 1e-6) {
            return Err(format!("Edge {} has invalid length {}", edge.id, len));
        }

        let mat = net.materials.get(&edge.material).ok_or_else(|| {
            format!(
                "Edge {} references unknown material '{}'",
                edge.id, edge.material
            )
        })?;
        let mat_id = if let Some(&id) = mat_ids.get(&edge.material) {
            id
        } else {
            let id = mat_ids.len() + 1;
            mat_ids.insert(edge.material.clone(), id);
            solver_materials.insert(
                id.to_string(),
                SolverMaterial {
                    id,
                    e: mat.e_ambient(), // ASME B31.3 §319.3.2: analyze at ambient modulus Ea
                    nu: mat.nu,
                },
            );
            id
        };

        let (dn, schedule, ins_thick, ins_dens, bend_radius_m, valve_mass_kg, is_pipe) =
            match &edge.kind {
                EdgeKind::Pipe {
                    dn,
                    schedule,
                    bend_radius_m,
                    insulation_thickness_m,
                    insulation_density_kg_m3,
                    ..
                } => (
                    *dn,
                    schedule.as_str(),
                    *insulation_thickness_m,
                    *insulation_density_kg_m3,
                    *bend_radius_m,
                    0.0,
                    true,
                ),
                EdgeKind::Pump { dn, schedule, .. } => (*dn, schedule.as_str(), 0.0, 0.0, None, 0.0, false),
                EdgeKind::Valve {
                    dn,
                    schedule,
                    mass_kg,
                    ..
                } => (*dn, schedule.as_str(), 0.0, 0.0, None, *mass_kg, false),
            };

        let dims = lookup_pipe(dn, schedule).ok_or_else(|| {
            format!(
                "Edge {} references unknown pipe size DN{} Sch '{}'",
                edge.id, dn, schedule
            )
        })?;

        let sched_key = schedule.trim().to_ascii_uppercase();
        let sec_key = (dn, sched_key.clone());
        let sec_id = if let Some(&id) = sec_ids.get(&sec_key) {
            id
        } else {
            let id = sec_ids.len() + 1;
            sec_ids.insert(sec_key, id);
            solver_sections.insert(
                id.to_string(),
                SolverSection3D {
                    id,
                    name: Some(format!("DN{} Sch {}", dn, sched_key)),
                    a: dims.area_metal_m2,
                    iy: dims.moment_of_inertia_m4,
                    iz: dims.moment_of_inertia_m4,
                    j: dims.polar_inertia_m4,
                    cw: None,
                    as_y: None,
                    as_z: None,
                    shear_center_y: None,
                    shear_center_z: None,
                    flexibility_applied: None,
                },
            );
            id
        };

        // Distributed weight (kN/m): pipe metal + fluid contents + insulation + valve mass.
        let mass_metal = dims.area_metal_m2 * mat.density_kg_m3;
        let mass_fluid = dims.area_bore_m2 * net.fluid.density_kg_m3.max(0.0);
        let mass_ins = if ins_thick > 0.0 && ins_dens > 0.0 {
            let od_ins = dims.od_m + 2.0 * ins_thick;
            0.25 * PI * (od_ins * od_ins - dims.od_m * dims.od_m) * ins_dens
        } else {
            0.0
        };
        let mass_valve_per_m = if valve_mass_kg > 0.0 {
            valve_mass_kg / len
        } else {
            0.0
        };
        let weight_kn_m = (mass_metal + mass_fluid + mass_ins + mass_valve_per_m) * GRAVITY / 1000.0;

        node_edges.entry(edge.from).or_default().push(edge_idx);
        node_edges.entry(edge.to).or_default().push(edge_idx);

        resolved_edges.push(EdgeResolved {
            edge,
            dims,
            mat,
            mat_id,
            sec_id,
            weight_kn_m,
            bend_radius_m,
            is_pipe,
            length: len,
        });
    }

    let mut warnings = Vec::new();
    let mut next_node_id = max_node_id + 1;

    // Bend corner pre-pass: detect valid corners with bend_radius_m on an incoming pipe.
    let mut trim_from = vec![0.0_f64; resolved_edges.len()];
    let mut trim_to = vec![0.0_f64; resolved_edges.len()];
    let mut override_from: Vec<Option<usize>> = vec![None; resolved_edges.len()];
    let mut override_to: Vec<Option<usize>> = vec![None; resolved_edges.len()];
    let mut trimmed_corners: BTreeSet<NodeId> = BTreeSet::new();
    let mut extra_nodes: Vec<(usize, Vec3)> = Vec::new();
    let mut accepted_bends: Vec<AcceptedBend> = Vec::new();
    let mut edge_bend_factors: Vec<(f64, f64, f64)> = vec![(1.0, 1.0, 1.0); resolved_edges.len()];

    for (&corner_id, connected) in &node_edges {
        // Check whether any incoming pipe at this corner requests a bend radius.
        let mut incoming_candidates: Vec<(usize, f64)> = connected
            .iter()
            .copied()
            .filter_map(|idx| {
                let re = &resolved_edges[idx];
                if re.edge.to == corner_id {
                    re.bend_radius_m.filter(|&r| r > 0.0).map(|r| (idx, r))
                } else {
                    None
                }
            })
            .collect();
        if incoming_candidates.is_empty() {
            continue;
        }
        incoming_candidates.sort_by_key(|&(idx, _)| resolved_edges[idx].edge.id);
        let (in_idx, radius) = incoming_candidates[0];

        if connected.len() != 2 {
            warnings.push(format!(
                "Node {}: bend radius {:.3} m ignored (expected 2 connected pipes, found {}); using straight corner.",
                corner_id,
                radius,
                connected.len()
            ));
            continue;
        }

        let corner_node = node_map[&corner_id];
        if !matches!(corner_node.support, SupportKind::Free)
            || corner_node.external_load_kn.is_some()
            || corner_node.imposed_displacement_m.is_some()
        {
            warnings.push(format!(
                "Node {}: bend radius {:.3} m ignored because corner carries a support or nodal load; using straight corner.",
                corner_id, radius
            ));
            continue;
        }

        let out_idx = if connected[0] == in_idx {
            connected[1]
        } else {
            connected[0]
        };
        if !resolved_edges[in_idx].is_pipe || !resolved_edges[out_idx].is_pipe {
            warnings.push(format!(
                "Node {}: bend radius {:.3} m ignored because adjacent edge is not a pipe; using straight corner.",
                corner_id, radius
            ));
            continue;
        }

        let p_v = corner_node.position;
        let far_in = other_node(resolved_edges[in_idx].edge, corner_id);
        let far_out = other_node(resolved_edges[out_idx].edge, corner_id);
        let p_a = node_map[&far_in].position;
        let p_b = node_map[&far_out].position;

        let len1 = resolved_edges[in_idx].length;
        let len2 = resolved_edges[out_idx].length;
        let u1 = scale3(sub3(p_a, p_v), 1.0 / len1);
        let u2 = scale3(sub3(p_b, p_v), 1.0 / len2);

        let cos_theta = dot3(u1, u2).clamp(-1.0, 1.0);
        let theta = cos_theta.acos();
        let deflection = PI - theta;
        if !(deflection > 1e-3 && theta > 1e-3) {
            warnings.push(format!(
                "Node {}: connected pipes are collinear; bend radius {:.3} m ignored.",
                corner_id, radius
            ));
            continue;
        }

        let tangent = radius * (0.5 * deflection).tan();
        let other_trim_in = if resolved_edges[in_idx].edge.to == corner_id {
            trim_from[in_idx]
        } else {
            trim_to[in_idx]
        };
        let other_trim_out = if resolved_edges[out_idx].edge.to == corner_id {
            trim_from[out_idx]
        } else {
            trim_to[out_idx]
        };

        if !(tangent.is_finite()
            && tangent > 1e-6
            && tangent + other_trim_in < 0.98 * len1
            && tangent + other_trim_out < 0.98 * len2)
        {
            warnings.push(format!(
                "Node {}: insufficient tangent length ({:.3} m needed) for bend radius {:.3} m; falling back to straight corner.",
                corner_id, tangent, radius
            ));
            continue;
        }

        // Build 8-chord circular arc from T1 (on incoming leg) to T2 (on outgoing leg).
        let t1 = add3(p_v, scale3(u1, tangent));
        let t2 = add3(p_v, scale3(u2, tangent));
        let bisector = normalize3(add3(u1, u2));
        let center = add3(p_v, scale3(bisector, radius / (0.5 * theta).sin()));

        let r1 = sub3(t1, center);
        let r2 = sub3(t2, center);
        let e_r = normalize3(r1);
        let e_t_raw = sub3(r2, scale3(e_r, dot3(r2, e_r)));
        let e_t = normalize3(e_t_raw);

        let mut arc_node_ids = Vec::with_capacity(BEND_CHORDS + 1);
        for k in 0..=BEND_CHORDS {
            let pos = if k == 0 {
                t1
            } else if k == BEND_CHORDS {
                t2
            } else {
                let phi = deflection * (k as f64 / BEND_CHORDS as f64);
                add3(
                    center,
                    scale3(
                        add3(scale3(e_r, phi.cos()), scale3(e_t, phi.sin())),
                        radius,
                    ),
                )
            };
            let nid = next_node_id;
            next_node_id += 1;
            extra_nodes.push((nid, pos));
            arc_node_ids.push(nid);
        }

        trimmed_corners.insert(corner_id);
        let t1_id = arc_node_ids[0];
        let t2_id = *arc_node_ids.last().unwrap();

        if resolved_edges[in_idx].edge.to == corner_id {
            trim_to[in_idx] = tangent;
            override_to[in_idx] = Some(t1_id);
        } else {
            trim_from[in_idx] = tangent;
            override_from[in_idx] = Some(t1_id);
        }
        if resolved_edges[out_idx].edge.from == corner_id {
            trim_from[out_idx] = tangent;
            override_from[out_idx] = Some(t2_id);
        } else {
            trim_to[out_idx] = tangent;
            override_to[out_idx] = Some(t2_id);
        }

        let re_in = &resolved_edges[in_idx];
        let (k_flex, i_in, i_out) = b31j_bend_factors(
            re_in.dims.od_m,
            re_in.dims.wall_m,
            radius,
            cond.pressure_pa,
            re_in.mat.e_ambient(),
        );
        edge_bend_factors[in_idx] = (k_flex, i_in, i_out);

        accepted_bends.push(AcceptedBend {
            incoming_edge_idx: in_idx,
            arc_node_ids,
            k_flex,
            i_in,
            i_out,
        });
    }

    // Build solver node map.
    let mut solver_nodes: HashMap<String, SolverNode3D> = HashMap::new();
    let mut node_coords: HashMap<usize, Vec3> = HashMap::new();
    for (&nid, &n) in &node_map {
        if trimmed_corners.contains(&nid) {
            continue;
        }
        solver_nodes.insert(
            nid.to_string(),
            SolverNode3D {
                id: nid,
                x: n.position[0],
                y: n.position[1],
                z: n.position[2],
            },
        );
        node_coords.insert(nid, n.position);
    }
    for &(nid, pos) in &extra_nodes {
        solver_nodes.insert(
            nid.to_string(),
            SolverNode3D {
                id: nid,
                x: pos[0],
                y: pos[1],
                z: pos[2],
            },
        );
        node_coords.insert(nid, pos);
    }

    // Emit solver frame elements and loads.
    let mut solver_elements: HashMap<String, SolverElement3D> = HashMap::new();
    let mut sus_loads: Vec<SolverLoad3D> = Vec::new();
    let mut ope_loads: Vec<SolverLoad3D> = Vec::new();
    let mut compiled_elements: Vec<CompiledElementMeta> = Vec::new();
    let mut next_elem_id: usize = 1;

    let mut push_element = |node_i: usize,
                            node_j: usize,
                            re: &EdgeResolved<'_>,
                            flexibility_factor: Option<f64>,
                            i_in: f64,
                            i_out: f64| {
        let elem_id = next_elem_id;
        next_elem_id += 1;

        solver_elements.insert(
            elem_id.to_string(),
            SolverElement3D {
                id: elem_id,
                elem_type: "frame".into(),
                node_i,
                node_j,
                material_id: re.mat_id,
                section_id: re.sec_id,
                release_my_start: false,
                release_my_end: false,
                release_mz_start: false,
                release_mz_end: false,
                release_t_start: false,
                release_t_end: false,
                local_yx: None,
                local_yy: None,
                local_yz: None,
                roll_angle: None,
                flexibility_factor,
            },
        );

        // Gravity distributed load in global -Z projected into the element's local axes.
        if re.weight_kn_m.abs() > 0.0 {
            let pi = node_coords[&node_i];
            let pj = node_coords[&node_j];
            let (ex, ey, ez) = compute_local_axes_3d(
                pi[0], pi[1], pi[2], pj[0], pj[1], pj[2], None, None, None, None, false,
            );
            let qx = -re.weight_kn_m * ex[2];
            let qy = -re.weight_kn_m * ey[2];
            let qz = -re.weight_kn_m * ez[2];
            let dload = SolverLoad3D::Distributed(SolverDistributedLoad3D {
                element_id: elem_id,
                q_xi: qx,
                q_xj: qx,
                q_yi: qy,
                q_yj: qy,
                q_zi: qz,
                q_zj: qz,
                a: None,
                b: None,
            });
            sus_loads.push(dload.clone());
            ope_loads.push(dload);
        }

        // Thermal load in OPE reproducing exact mat.thermal_strain(install, ope).
        let eps_th = re
            .mat
            .thermal_strain(net.install_temperature_c, cond.temperature_c);
        if eps_th.abs() > 1e-15 {
            let (alpha_ref, dt_uniform) = thermal_alpha_dt(
                eps_th,
                cond.temperature_c - net.install_temperature_c,
            );
            ope_loads.push(SolverLoad3D::Thermal(SolverThermalLoad3D {
                element_id: elem_id,
                dt_uniform,
                dt_gradient_y: 0.0,
                dt_gradient_z: 0.0,
                alpha: Some(alpha_ref),
                depth_y: None,
                depth_z: None,
            }));
        }

        compiled_elements.push(CompiledElementMeta {
            solver_element_id: elem_id,
            edge_id: re.edge.id,
            i_in,
            i_out,
        });
    };

    // Straight segments for each piping edge.
    for (idx, re) in resolved_edges.iter().enumerate() {
        let ni = override_from[idx].unwrap_or(re.edge.from);
        let nj = override_to[idx].unwrap_or(re.edge.to);
        push_element(ni, nj, re, None, 1.0, 1.0);
    }

    // 8-chord bend arcs with B31J flexibility_factor and SIFs.
    for bend in &accepted_bends {
        let re = &resolved_edges[bend.incoming_edge_idx];
        for seg in 0..BEND_CHORDS {
            push_element(
                bend.arc_node_ids[seg],
                bend.arc_node_ids[seg + 1],
                re,
                Some(bend.k_flex),
                bend.i_in,
                bend.i_out,
            );
        }
    }

    // External nodal loads on remaining pipe nodes.
    for (&nid, &n) in &node_map {
        if trimmed_corners.contains(&nid) {
            continue;
        }
        if let Some([fx, fy, fz, mx, my, mz]) = n.external_load_kn {
            if fx != 0.0 || fy != 0.0 || fz != 0.0 || mx != 0.0 || my != 0.0 || mz != 0.0 {
                let nload = SolverLoad3D::Nodal(SolverNodalLoad3D {
                    node_id: nid,
                    fx,
                    fy,
                    fz,
                    mx,
                    my,
                    mz,
                    bw: None,
                });
                sus_loads.push(nload.clone());
                ope_loads.push(nload);
            }
        }
    }

    // Support compilation: linear vs nonlinear contact path.
    let has_contact_support = node_map.values().any(|n| {
        !trimmed_corners.contains(&n.id)
            && matches!(
                n.support,
                SupportKind::Rest { .. } | SupportKind::Guide { .. } | SupportKind::LineStop { .. }
            )
    });
    let use_nonlinear_contact = opts.use_nonlinear_contact && has_contact_support;

    // Precompute reaction modulus ratio Em / Ea for each supported pipe node.
    let mut node_modulus_ratio: BTreeMap<NodeId, f64> = BTreeMap::new();
    let mut supported_pipe_nodes: BTreeSet<NodeId> = BTreeSet::new();
    for (&nid, &n) in &node_map {
        if trimmed_corners.contains(&nid) || matches!(n.support, SupportKind::Free) {
            continue;
        }
        supported_pipe_nodes.insert(nid);
        let ratio = node_edges
            .get(&nid)
            .and_then(|idxs| idxs.first())
            .map(|&idx| {
                let mat = resolved_edges[idx].mat;
                let ea = mat.e_ambient();
                let em = mat.modulus_mpa(cond.temperature_c);
                if ea > 0.0 { em / ea } else { 1.0 }
            })
            .unwrap_or(1.0);
        node_modulus_ratio.insert(nid, ratio);
    }

    // Precompute penalty stiffnesses for contact supports (matching Stabileo supports.ts).
    let penalties = if use_nonlinear_contact {
        compute_support_penalties(
            &supported_pipe_nodes,
            &solver_elements,
            &node_coords,
            &solver_materials,
            &solver_sections,
        )
    } else {
        BTreeMap::new()
    };

    let mut sus_supports: HashMap<String, SolverSupport3D> = HashMap::new();
    let mut ope_supports: HashMap<String, SolverSupport3D> = HashMap::new();
    let mut gap_elements: Vec<GapElement> = Vec::new();
    let mut ground_to_pipe: HashMap<usize, NodeId> = HashMap::new();
    let mut next_support_id: usize = 1;
    let mut next_gap_id: usize = 1;

    for (&nid, &n) in &node_map {
        if trimmed_corners.contains(&nid) {
            continue;
        }
        let imposed = n.imposed_displacement_m;
        match n.support {
            SupportKind::Free => {}
            SupportKind::Anchor => {
                let sid = next_support_id;
                next_support_id += 1;
                let base = plain_support(nid, [true; 6]);
                sus_supports.insert(sid.to_string(), base.clone());
                ope_supports.insert(sid.to_string(), with_imposed_disp(base, imposed));
            }
            SupportKind::Spring { rate_kn_m } => {
                let sid = next_support_id;
                next_support_id += 1;
                let mut sup = plain_support(nid, [false; 6]);
                sup.kz = Some(rate_kn_m.max(1e-6));
                sus_supports.insert(sid.to_string(), sup.clone());
                ope_supports.insert(sid.to_string(), sup);
            }
            SupportKind::Flexible {
                k_trans_kn_m,
                k_rot_knm_rad,
            } => {
                let sid = next_support_id;
                next_support_id += 1;
                let mut sup = plain_support(nid, [false; 6]);
                sup.kx = (k_trans_kn_m[0] > 0.0).then_some(k_trans_kn_m[0]);
                sup.ky = (k_trans_kn_m[1] > 0.0).then_some(k_trans_kn_m[1]);
                sup.kz = (k_trans_kn_m[2] > 0.0).then_some(k_trans_kn_m[2]);
                sup.krx = (k_rot_knm_rad[0] > 0.0).then_some(k_rot_knm_rad[0]);
                sup.kry = (k_rot_knm_rad[1] > 0.0).then_some(k_rot_knm_rad[1]);
                sup.krz = (k_rot_knm_rad[2] > 0.0).then_some(k_rot_knm_rad[2]);
                sus_supports.insert(sid.to_string(), sup.clone());
                ope_supports.insert(sid.to_string(), sup);
            }
            SupportKind::Rest { friction } => {
                if use_nonlinear_contact {
                    let ground_id = next_node_id;
                    next_node_id += 1;
                    solver_nodes.insert(
                        ground_id.to_string(),
                        SolverNode3D {
                            id: ground_id,
                            x: n.position[0],
                            y: n.position[1],
                            z: n.position[2],
                        },
                    );
                    let sid = next_support_id;
                    next_support_id += 1;
                    let g_sup = plain_support(ground_id, [true; 6]);
                    sus_supports.insert(sid.to_string(), g_sup.clone());
                    ope_supports.insert(sid.to_string(), with_imposed_disp(g_sup, imposed));
                    ground_to_pipe.insert(ground_id, nid);

                    let penalty = penalties.get(&nid).copied().unwrap_or(1e6);
                    let mu = (friction > 0.0).then_some(friction);
                    gap_elements.push(GapElement {
                        id: next_gap_id,
                        node_i: ground_id,
                        node_j: nid,
                        direction: 2,
                        initial_gap: 0.0,
                        stiffness: penalty,
                        friction: None,
                        friction_direction: mu.map(|_| 0),
                        friction_direction_2: mu.map(|_| 1),
                        friction_coefficient: mu,
                        frame: None,
                    });
                    next_gap_id += 1;
                } else {
                    let sid = next_support_id;
                    next_support_id += 1;
                    let base = plain_support(nid, [false, false, true, false, false, false]);
                    sus_supports.insert(sid.to_string(), base.clone());
                    ope_supports.insert(sid.to_string(), with_imposed_disp(base, imposed));
                }
            }
            SupportKind::Guide {
                clearance_m,
                friction,
            } => {
                let run = pipe_run_direction(nid, &node_edges, &resolved_edges, &node_map);
                let is_riser = run[2].abs() > 0.95;
                if use_nonlinear_contact {
                    let ground_id = next_node_id;
                    next_node_id += 1;
                    solver_nodes.insert(
                        ground_id.to_string(),
                        SolverNode3D {
                            id: ground_id,
                            x: n.position[0],
                            y: n.position[1],
                            z: n.position[2],
                        },
                    );
                    let sid = next_support_id;
                    next_support_id += 1;
                    let g_sup = plain_support(ground_id, [true; 6]);
                    sus_supports.insert(sid.to_string(), g_sup.clone());
                    ope_supports.insert(sid.to_string(), with_imposed_disp(g_sup, imposed));
                    ground_to_pipe.insert(ground_id, nid);

                    let penalty = penalties.get(&nid).copied().unwrap_or(1e6);
                    let clearance = clearance_m.max(0.0);
                    let mu = (friction > 0.0).then_some(friction);

                    if is_riser {
                        let sides: [([f64; 3], [f64; 3], usize); 4] = [
                            ([1.0, 0.0, 0.0], [0.0, 1.0, 0.0], 0),
                            ([-1.0, 0.0, 0.0], [0.0, 1.0, 0.0], 0),
                            ([0.0, 1.0, 0.0], [1.0, 0.0, 0.0], 1),
                            ([0.0, -1.0, 0.0], [1.0, 0.0, 0.0], 1),
                        ];
                        for (normal, across, dir) in sides {
                            gap_elements.push(GapElement {
                                id: next_gap_id,
                                node_i: ground_id,
                                node_j: nid,
                                direction: dir,
                                initial_gap: clearance,
                                stiffness: penalty,
                                friction: None,
                                friction_direction: None,
                                friction_direction_2: None,
                                friction_coefficient: mu,
                                frame: Some([normal, [0.0, 0.0, 1.0], across]),
                            });
                            next_gap_id += 1;
                        }
                    } else {
                        let (h_run, lat) = horizontal_run_and_lateral(run);
                        let up = [0.0, 0.0, 1.0];
                        let lat_dir = nearest_horizontal_axis(lat);
                        // Vertical rest bearing with 2-way Coulomb friction.
                        gap_elements.push(GapElement {
                            id: next_gap_id,
                            node_i: ground_id,
                            node_j: nid,
                            direction: 2,
                            initial_gap: 0.0,
                            stiffness: penalty,
                            friction: None,
                            friction_direction: None,
                            friction_direction_2: None,
                            friction_coefficient: mu,
                            frame: Some([up, h_run, lat]),
                        });
                        next_gap_id += 1;
                        // Two opposing lateral guide stops with clearance.
                        for side in [lat, neg3(lat)] {
                            gap_elements.push(GapElement {
                                id: next_gap_id,
                                node_i: ground_id,
                                node_j: nid,
                                direction: lat_dir,
                                initial_gap: clearance,
                                stiffness: penalty,
                                friction: None,
                                friction_direction: None,
                                friction_direction_2: None,
                                friction_coefficient: None,
                                frame: Some([side, h_run, up]),
                            });
                            next_gap_id += 1;
                        }
                    }
                } else {
                    let sid = next_support_id;
                    next_support_id += 1;
                    let base = linear_guide_support(nid, run, is_riser);
                    sus_supports.insert(sid.to_string(), base.clone());
                    ope_supports.insert(sid.to_string(), with_imposed_disp(base, imposed));
                }
            }
            SupportKind::LineStop {
                clearance_m,
                friction,
            } => {
                let run = pipe_run_direction(nid, &node_edges, &resolved_edges, &node_map);
                let is_riser = run[2].abs() > 0.95;
                if use_nonlinear_contact {
                    let ground_id = next_node_id;
                    next_node_id += 1;
                    solver_nodes.insert(
                        ground_id.to_string(),
                        SolverNode3D {
                            id: ground_id,
                            x: n.position[0],
                            y: n.position[1],
                            z: n.position[2],
                        },
                    );
                    let sid = next_support_id;
                    next_support_id += 1;
                    let g_sup = plain_support(ground_id, [true; 6]);
                    sus_supports.insert(sid.to_string(), g_sup.clone());
                    ope_supports.insert(sid.to_string(), with_imposed_disp(g_sup, imposed));
                    ground_to_pipe.insert(ground_id, nid);

                    let penalty = penalties.get(&nid).copied().unwrap_or(1e6);
                    let clearance = clearance_m.max(0.0);
                    let mu = (friction > 0.0).then_some(friction);

                    if is_riser {
                        for normal in [[0.0, 0.0, 1.0], [0.0, 0.0, -1.0]] {
                            gap_elements.push(GapElement {
                                id: next_gap_id,
                                node_i: ground_id,
                                node_j: nid,
                                direction: 2,
                                initial_gap: clearance,
                                stiffness: penalty,
                                friction: None,
                                friction_direction: None,
                                friction_direction_2: None,
                                friction_coefficient: None,
                                frame: Some([normal, [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]]),
                            });
                            next_gap_id += 1;
                        }
                    } else {
                        let (h_run, lat) = horizontal_run_and_lateral(run);
                        let up = [0.0, 0.0, 1.0];
                        let run_dir = nearest_horizontal_axis(h_run);
                        // Vertical rest bearing with 2-way Coulomb friction.
                        gap_elements.push(GapElement {
                            id: next_gap_id,
                            node_i: ground_id,
                            node_j: nid,
                            direction: 2,
                            initial_gap: 0.0,
                            stiffness: penalty,
                            friction: None,
                            friction_direction: None,
                            friction_direction_2: None,
                            friction_coefficient: mu,
                            frame: Some([up, h_run, lat]),
                        });
                        next_gap_id += 1;
                        // Two opposing axial stops along the pipe run.
                        for along in [h_run, neg3(h_run)] {
                            gap_elements.push(GapElement {
                                id: next_gap_id,
                                node_i: ground_id,
                                node_j: nid,
                                direction: run_dir,
                                initial_gap: clearance,
                                stiffness: penalty,
                                friction: None,
                                friction_direction: None,
                                friction_direction_2: None,
                                friction_coefficient: None,
                                frame: Some([along, lat, up]),
                            });
                            next_gap_id += 1;
                        }
                    }
                } else {
                    let sid = next_support_id;
                    next_support_id += 1;
                    let base = linear_linestop_support(nid, run, is_riser);
                    sus_supports.insert(sid.to_string(), base.clone());
                    ope_supports.insert(sid.to_string(), with_imposed_disp(base, imposed));
                }
            }
        }
    }

    let sus_input = build_solver_input(
        solver_nodes.clone(),
        solver_materials.clone(),
        solver_sections.clone(),
        solver_elements.clone(),
        sus_supports,
        sus_loads,
    );
    let ope_input = build_solver_input(
        solver_nodes,
        solver_materials,
        solver_sections,
        solver_elements,
        ope_supports,
        ope_loads,
    );

    let edges = resolved_edges
        .iter()
        .enumerate()
        .map(|(idx, re)| {
            let (k_flex, i_in, i_out) = edge_bend_factors[idx];
            CompiledEdgeMeta {
                edge_id: re.edge.id,
                dims: re.dims,
                material_key: re.edge.material.clone(),
                flexibility_factor_k: k_flex,
                sif_in_plane: i_in,
                sif_out_plane: i_out,
            }
        })
        .collect();

    Ok(CompiledModel {
        sus_input,
        ope_input,
        gap_elements,
        use_nonlinear_contact,
        ground_to_pipe,
        elements: compiled_elements,
        edges,
        node_modulus_ratio,
        warnings,
    })
}

fn build_solver_input(
    nodes: HashMap<String, SolverNode3D>,
    materials: HashMap<String, SolverMaterial>,
    sections: HashMap<String, SolverSection3D>,
    elements: HashMap<String, SolverElement3D>,
    supports: HashMap<String, SolverSupport3D>,
    loads: Vec<SolverLoad3D>,
) -> SolverInput3D {
    SolverInput3D {
        nodes,
        materials,
        sections,
        elements,
        supports,
        loads,
        constraints: Vec::new(),
        left_hand: None,
        plates: HashMap::new(),
        quads: HashMap::new(),
        quad9s: HashMap::new(),
        solid_shells: HashMap::new(),
        curved_shells: HashMap::new(),
        curved_beams: Vec::new(),
        connectors: HashMap::new(),
        solver_options: None,
        masses: MassInput3D::default(),
    }
}

fn plain_support(node_id: usize, r: [bool; 6]) -> SolverSupport3D {
    SolverSupport3D {
        node_id,
        rx: r[0],
        ry: r[1],
        rz: r[2],
        rrx: r[3],
        rry: r[4],
        rrz: r[5],
        kx: None,
        ky: None,
        kz: None,
        krx: None,
        kry: None,
        krz: None,
        dx: None,
        dy: None,
        dz: None,
        drx: None,
        dry: None,
        drz: None,
        rw: None,
        kw: None,
        normal_x: None,
        normal_y: None,
        normal_z: None,
        is_inclined: None,
        holds_vertical: None,
    }
}

fn with_imposed_disp(mut sup: SolverSupport3D, imposed: Option<Vec3>) -> SolverSupport3D {
    if let Some([dx, dy, dz]) = imposed {
        if sup.is_inclined.unwrap_or(false) {
            // Engine projects (dx, dy, dz) onto the inclined normal; holds_vertical forbids dz.
            sup.dx = (dx != 0.0).then_some(dx);
            sup.dy = (dy != 0.0).then_some(dy);
            if !sup.holds_vertical.unwrap_or(false) {
                sup.dz = (dz != 0.0).then_some(dz);
            }
        } else {
            if sup.rx && dx != 0.0 {
                sup.dx = Some(dx);
            }
            if sup.ry && dy != 0.0 {
                sup.dy = Some(dy);
            }
            if sup.rz && dz != 0.0 {
                sup.dz = Some(dz);
            }
        }
    }
    sup
}

fn linear_guide_support(nid: usize, run: Vec3, is_riser: bool) -> SolverSupport3D {
    if is_riser {
        return plain_support(nid, [true, true, false, false, false, false]);
    }
    let (h_run, lat) = horizontal_run_and_lateral(run);
    if h_run[0].abs() > 0.999 {
        plain_support(nid, [false, true, true, false, false, false])
    } else if h_run[1].abs() > 0.999 {
        plain_support(nid, [true, false, true, false, false, false])
    } else {
        let mut sup = plain_support(nid, [false; 6]);
        sup.is_inclined = Some(true);
        sup.normal_x = Some(lat[0]);
        sup.normal_y = Some(lat[1]);
        sup.normal_z = Some(0.0);
        sup.holds_vertical = Some(true);
        sup
    }
}

fn linear_linestop_support(nid: usize, run: Vec3, is_riser: bool) -> SolverSupport3D {
    if is_riser {
        return plain_support(nid, [false, false, true, false, false, false]);
    }
    let (h_run, _) = horizontal_run_and_lateral(run);
    if h_run[0].abs() > 0.999 {
        plain_support(nid, [true, false, true, false, false, false])
    } else if h_run[1].abs() > 0.999 {
        plain_support(nid, [false, true, true, false, false, false])
    } else {
        let mut sup = plain_support(nid, [false; 6]);
        sup.is_inclined = Some(true);
        sup.normal_x = Some(h_run[0]);
        sup.normal_y = Some(h_run[1]);
        sup.normal_z = Some(0.0);
        sup.holds_vertical = Some(true);
        sup
    }
}

/// Computes `(alpha_ref, dt_uniform)` such that `alpha_ref * dt_uniform == eps_th`
/// and `|alpha_ref| < 1e-3` (as required by `dedaliano-engine` thermal validation).
fn thermal_alpha_dt(eps_th: f64, dt_raw: f64) -> (f64, f64) {
    if dt_raw.abs() > 1e-9 {
        let alpha_eff = eps_th / dt_raw;
        if alpha_eff.is_finite() && alpha_eff.abs() < 5e-4 && alpha_eff.abs() > 1e-12 {
            return (alpha_eff, dt_raw);
        }
    }
    let alpha_ref = 1.0e-5;
    (alpha_ref, eps_th / alpha_ref)
}

fn pipe_run_direction(
    node_id: NodeId,
    node_edges: &BTreeMap<NodeId, Vec<usize>>,
    resolved_edges: &[EdgeResolved<'_>],
    node_map: &BTreeMap<NodeId, &PipingNode>,
) -> Vec3 {
    let Some(indices) = node_edges.get(&node_id) else {
        return [1.0, 0.0, 0.0];
    };
    let mut sum = [0.0, 0.0, 0.0];
    let mut first_dir: Option<Vec3> = None;
    for &idx in indices {
        let e = resolved_edges[idx].edge;
        let a = node_map[&e.from].position;
        let b = node_map[&e.to].position;
        let dir = normalize3(sub3(b, a));
        if first_dir.is_none() {
            first_dir = Some(dir);
        }
        // Align edge vector consistently with the first connected edge.
        let sign = if let Some(ref f) = first_dir {
            if dot3(dir, *f) < 0.0 { -1.0 } else { 1.0 }
        } else {
            1.0
        };
        sum = add3(sum, scale3(dir, sign));
    }
    if norm3(sum) > 1e-6 {
        normalize3(sum)
    } else {
        first_dir.unwrap_or([1.0, 0.0, 0.0])
    }
}

fn horizontal_run_and_lateral(run: Vec3) -> (Vec3, Vec3) {
    let h_len = run[0].hypot(run[1]);
    let h_run = if h_len > 1e-9 {
        [run[0] / h_len, run[1] / h_len, 0.0]
    } else {
        [1.0, 0.0, 0.0]
    };
    let lat = [-h_run[1], h_run[0], 0.0];
    (h_run, lat)
}

fn nearest_horizontal_axis(v: Vec3) -> usize {
    if v[1].abs() >= v[0].abs() { 1 } else { 0 }
}

/// Computes local penalty stiffnesses (kN/m) per support node based on
/// `10_000 * 3 * E * I / span^3` (matching Stabileo's CAESAR II contact practice).
fn compute_support_penalties(
    supported: &BTreeSet<NodeId>,
    elements: &HashMap<String, SolverElement3D>,
    coords: &HashMap<usize, Vec3>,
    materials: &HashMap<String, SolverMaterial>,
    sections: &HashMap<String, SolverSection3D>,
) -> BTreeMap<NodeId, f64> {
    let mut adj: HashMap<usize, Vec<(usize, f64)>> = HashMap::new();
    let mut best_ei_kn_m2: HashMap<usize, f64> = HashMap::new();

    for elem in elements.values() {
        let Some(&pa) = coords.get(&elem.node_i) else { continue };
        let Some(&pb) = coords.get(&elem.node_j) else { continue };
        let len = dist3(pa, pb);
        if !(len > 0.0) {
            continue;
        }
        adj.entry(elem.node_i).or_default().push((elem.node_j, len));
        adj.entry(elem.node_j).or_default().push((elem.node_i, len));

        let e_mpa = materials
            .get(&elem.material_id.to_string())
            .map(|m| m.e)
            .unwrap_or(200_000.0);
        let i_m4 = sections
            .get(&elem.section_id.to_string())
            .map(|s| s.iy.max(s.iz))
            .unwrap_or(1e-5);
        let ei = e_mpa * 1000.0 * i_m4;
        for nid in [elem.node_i, elem.node_j] {
            let entry = best_ei_kn_m2.entry(nid).or_insert(0.0);
            if ei > *entry {
                *entry = ei;
            }
        }
    }

    let mut out = BTreeMap::new();
    for &start in supported {
        // Dijkstra along frame elements to nearest other supported node.
        let mut dist_map: HashMap<usize, f64> = HashMap::new();
        dist_map.insert(start, 0.0);
        let mut queue: Vec<usize> = vec![start];
        let mut span = 0.0_f64;

        while !queue.is_empty() {
            queue.sort_by(|a, b| {
                dist_map[a]
                    .partial_cmp(&dist_map[b])
                    .unwrap_or(std::cmp::Ordering::Equal)
            });
            let u = queue.remove(0);
            let d_u = dist_map[&u];
            if u != start && supported.contains(&u) {
                span = d_u;
                break;
            }
            if let Some(nbs) = adj.get(&u) {
                for &(v, w) in nbs {
                    let next = d_u + w;
                    if dist_map.get(&v).is_some_and(|&prev| prev <= next) {
                        continue;
                    }
                    dist_map.insert(v, next);
                    queue.push(v);
                }
            }
        }

        if !(span > 0.0) {
            span = adj
                .get(&start)
                .into_iter()
                .flatten()
                .map(|&(_, w)| w)
                .fold(f64::INFINITY, f64::min);
            if !span.is_finite() || span <= 0.0 {
                span = 1.0;
            }
        }
        let span_eff = span.max(0.25);
        let ei = best_ei_kn_m2.get(&start).copied().unwrap_or(2e6);
        let penalty = (10_000.0 * 3.0 * ei / span_eff.powi(3)).clamp(1.0e4, 1.0e10);
        out.insert(start, penalty);
    }
    out
}

fn other_node(edge: &PipingEdge, node: NodeId) -> NodeId {
    if edge.from == node { edge.to } else { edge.from }
}

fn add3(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

fn sub3(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn scale3(a: Vec3, s: f64) -> Vec3 {
    [a[0] * s, a[1] * s, a[2] * s]
}

fn neg3(a: Vec3) -> Vec3 {
    [-a[0], -a[1], -a[2]]
}

fn dot3(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn norm3(a: Vec3) -> f64 {
    (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt()
}

fn dist3(a: Vec3, b: Vec3) -> f64 {
    norm3(sub3(b, a))
}

fn normalize3(a: Vec3) -> Vec3 {
    let n = norm3(a);
    if n > 0.0 {
        [a[0] / n, a[1] / n, a[2] / n]
    } else {
        [1.0, 0.0, 0.0]
    }
}
