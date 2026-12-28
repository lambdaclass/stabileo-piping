//! US NRC piping benchmark problems (BNL-NUREG-21241-R2, Brookhaven 1977, public
//! domain) compared against the published results of EPIPE / SPANDLE / PIPDYN /
//! the analytical solutions (BNL) and against CAESAR II (CAESAR II V&V manual
//! (2011), benchmark jobs NRG1 and NRG4; numbers quoted as comparison values only).
//!
//! Problems covered:
//! * NRG1 = BNL Problem 1, "Hovgaard bend": three-arm pipe, both ends fixed,
//!   uniform temperature rise of 850 degF, no internal pressure.
//! * NRG4 = BNL Problem 4, "Spence's pipe work": node 1 fixed, prescribed
//!   displacement at node 19, rigidized elements 2-3 and 10-11.
//! * NRG2 = BNL Problem 2 (dynamic): natural frequencies of the Hovgaard bend.
//!
//! # Why these tests drive `dedaliano_engine` directly instead of `solve_stress`
//!
//! `EdgeKind::Pipe { dn, schedule }` resolves its section only through the
//! ASME B36.10M catalog (`lookup_pipe`), and the NRC problems use non-catalog
//! sections (NRG1: OD 7.288 in x 0.241 in wall; NRG4: OD 12.75 in x ID 7.625 in).
//! The IR therefore cannot express the benchmark sections, so these tests build
//! the `SolverInput3D` that `piping-stress`'s compiler would build, with exact
//! annulus sections, and call the same engine entry point the compiler calls
//! (`dedaliano_engine::solver::linear::solve_3d`). The bend handling replicates
//! `compiler.rs` exactly: tangent trim `R*tan(delta/2)` at the corner, an
//! 8-chord inscribed arc (`BEND_CHORDS = 8`), and the ASME B31J flexibility
//! factor `k = max(1.65/h, 1)` applied to the chord sections as `iy/k, iz/k`
//! only (axial `a` and torsion `j` untouched), via the public
//! `piping_stress::b31j_bend_factors`. Rigid elements use a section scaled by
//! 100x (`a, iy, iz, j`), the same `RIGID_STIFFNESS_FACTOR` the compiler applies
//! to rigidized valves/pumps (BNL stiffens elements 2-3 and 10-11 with ID = 0,
//! i.e. truly rigid; CAESAR II uses wall x10).
//!
//! # Units and conversions
//!
//! Sources are US customary; the solver is SI. Conversions used throughout:
//! 1 in = 0.0254 m exactly; 1 psi = 6894.757293 Pa; 1 lb = 4.4482216152605 N;
//! 1 in-lb = 0.1129848290 N*m; 1 ft-lb = 1.3558179483 N*m;
//! delta T: 1 degF = 5/9 degC; alpha: 1 /degF = 1.8 /degC.
//! BNL tables print forces in lb and moments in in-lb (NRG1 Table 1-1, NRG4
//! Table 4-6); the CAESAR II V&V manual prints the same quantities in lb and
//! ft-lb (NRG1/NRG4 force reports). Both are quoted per source below.
//!
//! # Tolerances
//!
//! * Published values are rounded: BNL tables to ~4-5 significant digits
//!   (<= 0.5%), the CAESAR II V&V manual to 3-4 digits (<= 0.5%).
//! * The published programs disagree among themselves: for NRG1 the analytical
//!   end-A force components differ from EPIPE by up to 2.3% and CAESAR II sits
//!   between them (CAESAR vs analytical ~3% on moments, ~2-3% on forces).
//! * Our bend discretization (8 chords instead of the exact arc) shifts frame
//!   reactions by under 1% (measured: 0.15-0.82% on NRG4 against EPIPE with
//!   8 chords, 0.67% with 32).
//!
//! Hence 3% relative on reactions, member-force resultants and the large
//! displacement components against EPIPE / PIPDYN / CAESAR II, 4% against the
//! analytical solution (which itself sits ~3% from EPIPE), 3% on nodal
//! displacement resultants, and an absolute floor of 0.002 in on displacement
//! components because the sources print translations to 1e-4 in. Stresses
//! carry 3.5% because the sources' "longitudinal stress" convention (resultant
//! moment vs bending-only moment) spreads them by ~2%. Natural frequencies carry
//! 3% because the published lumped-mass solutions themselves spread up to 1.8%
//! (BNL 56.77 Hz vs EPIPE 55.77 Hz on NRG2 mode 2).

use std::collections::HashMap;
use std::f64::consts::PI;

use dedaliano_engine::solver::linear::solve_3d;
use dedaliano_engine::solver::modal::solve_modal_3d;
use dedaliano_engine::types::{
    AnalysisResults3D, MassInput3D, NodalMass3D, SolverElement3D, SolverInput3D,
    SolverLoad3D, SolverMaterial, SolverNode3D, SolverSection3D, SolverSupport3D,
    SolverThermalLoad3D,
};
use piping_stress::b31j_bend_factors;

// --- unit conversions (sources are US customary, solver is SI) ---
const IN_M: f64 = 0.0254; // 1 in, exact
const PSI_MPA: f64 = 6.894_757_293e-3; // 1 psi = 6894.757293 Pa
const LB_KN: f64 = 4.448_221_615_260_5e-3; // 1 lb
const INLB_KNM: f64 = 1.129_848_290_276_167e-4; // 1 in-lb in kN*m
const FTLB_KNM: f64 = 1.355_817_948_331_4e-3; // 1 ft-lb in kN*m
const LB_S2_IN_T: f64 = 0.175_126_8; // 1 lb*s^2/in = 175.1268 kg = 0.1751268 t (BNL Table 2-2 lumped masses, lb-in-s system)

/// Number of chords the piping-stress compiler uses per bend (`BEND_CHORDS`).
const BEND_CHORDS: usize = 8;

const TOL_PROGRAM: f64 = 0.03; // vs EPIPE / PIPDYN / CAESAR II
const TOL_ANALYTICAL: f64 = 0.04; // vs the analytical solution (~3% from EPIPE)
const TOL_DISP_ABS_IN: f64 = 0.002; // translations printed to 1e-4 in
const TOL_DISP_COMP: f64 = 0.05; // individual displacement/rotation components: 8-chord
                                 // bend discretization shifts directions ~1 deg (~2% of the
                                 // node resultant), on top of 3-4 digit printed rounding
const TOL_DISP_RES: f64 = 0.03; // per-node displacement resultant
const TOL_FORCE: f64 = 0.04; // member-force resultants: the published EPIPE vs CAESAR II
                            // spread is up to 1.9% and our 8-chord model is within ~2% of
                            // EPIPE, so up to ~4% against either program
const TOL_STRESS: f64 = 0.03; // vs the published programs, which themselves spread
                                 // 2.3% (EPIPE 15212 / CAESAR II 15425 / analytical 15548 psi)
const TOL_FREQ: f64 = 0.03; // natural frequencies: BNL vs EPIPE spread up to 1.8% on
                            // NRG2 mode 2 (56.77 vs 55.77 Hz); 8-chord bends add < 1%

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

fn sub3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn add3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
fn scale3(a: [f64; 3], s: f64) -> [f64; 3] {
    [a[0] * s, a[1] * s, a[2] * s]
}
fn dot3(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn norm3(a: [f64; 3]) -> f64 {
    dot3(a, a).sqrt()
}
fn norm_dir3(a: [f64; 3]) -> [f64; 3] {
    scale3(a, 1.0 / norm3(a))
}

/// Annulus section properties, exactly as `PipeDimensions::from_od_wall`.
fn annulus(od_m: f64, wall_m: f64) -> (f64, f64, f64, f64) {
    let id_m = od_m - 2.0 * wall_m;
    let a = 0.25 * PI * (od_m * od_m - id_m * id_m);
    let i = PI / 64.0 * (od_m.powi(4) - id_m.powi(4));
    let z = i / (0.5 * od_m);
    (a, i, 2.0 * i, z)
}

// ---------------------------------------------------------------------------
// Engine model builder (mirrors crates/piping-stress/src/compiler.rs)
// ---------------------------------------------------------------------------

struct EdgeSpec {
    from: usize,
    to: usize,
    /// Bend radius at the `to` node, as `EdgeKind::Pipe::bend_radius_m`.
    bend_at_to_m: Option<f64>,
    /// Rigidized element (BNL "ID = 0"): modeled as a solid bar of the OD,
    /// exactly as BNL/EPIPE stiffen elements 2-3 and 10-11. (CAESAR II uses
    /// wall x10; the piping-stress compiler rigidizes valves/pumps with the
    /// section x100. All three were run; the solid bar matches EPIPE best.)
    rigid: bool,
}

/// What the builder produced, for result extraction.
struct BuiltModel {
    input: SolverInput3D,
    /// Solver node id -> position, to locate generated arc (tangent-point) nodes.
    positions: HashMap<usize, [f64; 3]>,
}

fn plain_support(node_id: usize) -> SolverSupport3D {
    SolverSupport3D {
        node_id,
        rx: true,
        ry: true,
        rz: true,
        rrx: true,
        rry: true,
        rrz: true,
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
    }
}

/// Builds the engine input for a polyline of pipes with optional 90-degree-class
/// bends at corner nodes, exactly as the piping-stress compiler discretizes them.
#[allow(clippy::too_many_arguments)]
fn build_model(
    points: &[(usize, [f64; 3])],
    edges: &[EdgeSpec],
    od_m: f64,
    wall_m: f64,
    e_mpa: f64,
    nu: f64,
    anchors: &[usize],
    imposed_m: &[(usize, [f64; 3])],
    thermal: Option<(f64, f64)>, // (alpha per degC, dt_uniform degC) on every element
) -> BuiltModel {
    let pos: HashMap<usize, [f64; 3]> = points.iter().copied().collect();
    let (a, i, j, _z) = annulus(od_m, wall_m);

    // node -> connected edge indices
    let mut node_edges: HashMap<usize, Vec<usize>> = HashMap::new();
    for (idx, e) in edges.iter().enumerate() {
        node_edges.entry(e.from).or_default().push(idx);
        node_edges.entry(e.to).or_default().push(idx);
    }

    let max_node_id = points.iter().map(|(id, _)| *id).max().unwrap_or(0);
    let mut next_node_id = max_node_id + 1;
    let mut trim_from = vec![0.0_f64; edges.len()];
    let mut trim_to = vec![0.0_f64; edges.len()];
    let mut override_from: Vec<Option<usize>> = vec![None; edges.len()];
    let mut override_to: Vec<Option<usize>> = vec![None; edges.len()];
    let mut corner_nodes: Vec<usize> = Vec::new();
    let mut extra_nodes: Vec<(usize, [f64; 3])> = Vec::new();
    // (in_edge_idx, arc node ids 0..=8, k_flex)
    let mut bends: Vec<(usize, Vec<usize>, f64)> = Vec::new();

    for (idx, e) in edges.iter().enumerate() {
        let Some(radius) = e.bend_at_to_m else { continue };
        assert!(radius > 0.0);
        let corner = e.to;
        let connected = &node_edges[&corner];
        assert_eq!(connected.len(), 2, "bend corner {corner} needs exactly 2 edges");
        let out_idx = if connected[0] == idx { connected[1] } else { connected[0] };
        let in_edge = &edges[idx];
        let out_edge = &edges[out_idx];
        let far_in = if in_edge.from == corner { in_edge.to } else { in_edge.from };
        let far_out = if out_edge.from == corner { out_edge.to } else { out_edge.from };
        let p_v = pos[&corner];
        let p_a = pos[&far_in];
        let p_b = pos[&far_out];
        let len1 = norm3(sub3(p_a, p_v));
        let len2 = norm3(sub3(p_b, p_v));
        let u1 = scale3(sub3(p_a, p_v), 1.0 / len1);
        let u2 = scale3(sub3(p_b, p_v), 1.0 / len2);
        let cos_theta = dot3(u1, u2).clamp(-1.0, 1.0);
        let theta = cos_theta.acos();
        let deflection = PI - theta;
        let tangent = radius * (0.5 * deflection).tan();
        assert!(
            tangent + trim_to[idx] < 0.98 * len1 && tangent + trim_from[out_idx] < 0.98 * len2,
            "insufficient tangent length at corner {corner}"
        );
        let t1 = add3(p_v, scale3(u1, tangent));
        let t2 = add3(p_v, scale3(u2, tangent));
        let bisector = norm_dir3(add3(u1, u2));
        let center = add3(p_v, scale3(bisector, radius / (0.5 * theta).sin()));
        let r1 = sub3(t1, center);
        let r2 = sub3(t2, center);
        let e_r = norm_dir3(r1);
        let e_t = norm_dir3(sub3(r2, scale3(e_r, dot3(r2, e_r))));
        let mut arc = Vec::with_capacity(BEND_CHORDS + 1);
        for k in 0..=BEND_CHORDS {
            let p = if k == 0 {
                t1
            } else if k == BEND_CHORDS {
                t2
            } else {
                let phi = deflection * (k as f64 / BEND_CHORDS as f64);
                add3(center, scale3(add3(scale3(e_r, phi.cos()), scale3(e_t, phi.sin())), radius))
            };
            let nid = next_node_id;
            next_node_id += 1;
            extra_nodes.push((nid, p));
            arc.push(nid);
        }
        corner_nodes.push(corner);
        trim_to[idx] = tangent;
        override_to[idx] = Some(arc[0]);
        trim_from[out_idx] = tangent;
        override_from[out_idx] = Some(arc[BEND_CHORDS]);
        let (k_flex, _i_in, _i_out) = b31j_bend_factors(od_m, wall_m, radius, 0.0, e_mpa);
        bends.push((idx, arc, k_flex));
    }

    // Positions of every node (model nodes + generated arc nodes).
    let mut positions: HashMap<usize, [f64; 3]> = pos.clone();
    for &(id, p) in &extra_nodes {
        positions.insert(id, p);
    }

    // When a leg between two bends is exactly as long as the two tangent trims,
    // its straight part vanishes and the two arc end nodes coincide: alias the
    // `from` node onto the `to` arc node so the structure stays connected.
    let mut alias: HashMap<usize, usize> = HashMap::new();
    let resolve = |mut id: usize, alias: &HashMap<usize, usize>| {
        while let Some(&next) = alias.get(&id) {
            id = next;
        }
        id
    };
    for (idx, _e) in edges.iter().enumerate() {
        let ni = override_from[idx].unwrap_or(edges[idx].from);
        let nj = override_to[idx].unwrap_or(edges[idx].to);
        if ni != nj && norm3(sub3(positions[&nj], positions[&ni])) <= 1e-9 {
            alias.insert(ni, nj);
        }
    }

    let mut solver_nodes: HashMap<String, SolverNode3D> = HashMap::new();
    let mut node_map: HashMap<usize, usize> = HashMap::new();
    for &(id, p) in points {
        if corner_nodes.contains(&id) || alias.contains_key(&id) {
            continue;
        }
        let sid = resolve(id, &alias);
        solver_nodes.insert(sid.to_string(), SolverNode3D { id: sid, x: p[0], y: p[1], z: p[2] });
        node_map.insert(id, sid);
    }
    for &(id, p) in &extra_nodes {
        let sid = resolve(id, &alias);
        solver_nodes.entry(sid.to_string()).or_insert(SolverNode3D { id: sid, x: p[0], y: p[1], z: p[2] });
    }

    let mut materials = HashMap::new();
    materials.insert("1".to_string(), SolverMaterial { id: 1, e: e_mpa, nu });
    let mut sections: HashMap<String, SolverSection3D> = HashMap::new();
    sections.insert("1".to_string(), SolverSection3D {
        id: 1,
        name: Some("nrc pipe".into()),
        a,
        iy: i,
        iz: i,
        j,
        cw: None,
        as_y: None,
        as_z: None,
        shear_center_y: None,
        shear_center_z: None,
    });
    // Rigid copy (x100) and per-k flexibility copies (iy/k, iz/k), as in
    // `apply_rigid_elements` / `apply_flexibility_sections` of the compiler.
    // Solid-bar section for rigidized (ID = 0) elements, as BNL/EPIPE do.
    let ra = 0.25 * PI * od_m * od_m;
    let ri = PI / 64.0 * od_m.powi(4);
    let rj = 2.0 * ri;
    sections.insert("2".to_string(), SolverSection3D {
        id: 2,
        name: Some("nrc rigid (ID=0 solid bar)".into()),
        a: ra,
        iy: ri,
        iz: ri,
        j: rj,
        cw: None,
        as_y: None,
        as_z: None,
        shear_center_y: None,
        shear_center_z: None,
    });
    let mut flex_section_ids: HashMap<u64, usize> = HashMap::new();
    let mut next_sec_id = 3usize;

    let mut solver_elements: HashMap<String, SolverElement3D> = HashMap::new();
    let mut next_elem_id = 1usize;
    let mut thermal_elements: Vec<usize> = Vec::new();

    let push_element = |ni: usize, nj: usize, sec_id: usize, elements: &mut HashMap<String, SolverElement3D>, next_id: &mut usize| -> usize {
        let id = *next_id;
        *next_id += 1;
        elements.insert(id.to_string(), SolverElement3D {
            id,
            elem_type: "frame".into(),
            node_i: ni,
            node_j: nj,
            material_id: 1,
            section_id: sec_id,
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
        });
        id
    };

    for (idx, e) in edges.iter().enumerate() {
        let ni = resolve(override_from[idx].unwrap_or(e.from), &alias);
        let nj = resolve(override_to[idx].unwrap_or(e.to), &alias);
        if norm3(sub3(positions[&nj], positions[&ni])) > 1e-9 {
            let sec_id = if e.rigid { 2 } else { 1 };
            let id = push_element(ni, nj, sec_id, &mut solver_elements, &mut next_elem_id);
            thermal_elements.push(id);
        }
    }
    for &(_in_idx, ref arc, k_flex) in &bends {
        let sec_id = if (k_flex - 1.0).abs() > 1e-12 {
            let key = k_flex.to_bits();
            *flex_section_ids.entry(key).or_insert_with(|| {
                let id = next_sec_id;
                next_sec_id += 1;
                sections.insert(id.to_string(), SolverSection3D {
                    id,
                    name: Some(format!("nrc pipe (B31J k={k_flex:.4})")),
                    a,
                    iy: i / k_flex,
                    iz: i / k_flex,
                    j,
                    cw: None,
                    as_y: None,
                    as_z: None,
                    shear_center_y: None,
                    shear_center_z: None,
                });
                id
            })
        } else {
            1
        };
        for k in 0..BEND_CHORDS {
            let id = push_element(resolve(arc[k], &alias), resolve(arc[k + 1], &alias), sec_id, &mut solver_elements, &mut next_elem_id);
            thermal_elements.push(id);
        }
    }

    let mut supports: HashMap<String, SolverSupport3D> = HashMap::new();
    for &id in anchors {
        let sid = node_map.get(&id).copied().unwrap_or(resolve(id, &alias));
        supports.insert(id.to_string(), plain_support(sid));
    }
    for &(id, d) in imposed_m {
        let sid = node_map.get(&id).copied().unwrap_or(resolve(id, &alias));
        let mut sup = plain_support(sid);
        sup.dx = Some(d[0]);
        sup.dy = Some(d[1]);
        sup.dz = Some(d[2]);
        supports.insert(id.to_string(), sup);
    }

    let loads = match thermal {
        Some((alpha, dt)) => thermal_elements
            .iter()
            .map(|&element_id| SolverLoad3D::Thermal(SolverThermalLoad3D {
                element_id,
                dt_uniform: dt,
                dt_gradient_y: 0.0,
                dt_gradient_z: 0.0,
                alpha: Some(alpha),
                depth_y: None,
                depth_z: None,
            }))
            .collect(),
        None => Vec::new(),
    };

    BuiltModel {
        input: SolverInput3D {
            nodes: solver_nodes,
            materials,
            sections,
            elements: solver_elements,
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
        },
        positions,
    }
}

fn solve(model: &BuiltModel) -> AnalysisResults3D {
    solve_3d(&model.input).expect("linear benchmark solve")
}

fn reaction_at(res: &AnalysisResults3D, node_id: usize) -> [f64; 6] {
    let r = res
        .reactions
        .iter()
        .find(|r| r.node_id == node_id)
        .unwrap_or_else(|| panic!("no reaction at node {node_id}"));
    [r.fx, r.fy, r.fz, r.mx, r.my, r.mz]
}

fn displacement_at(res: &AnalysisResults3D, node_id: usize) -> [f64; 6] {
    let d = res
        .displacements
        .iter()
        .find(|d| d.node_id == node_id)
        .unwrap_or_else(|| panic!("no displacement at node {node_id}"));
    [d.ux, d.uy, d.uz, d.rx, d.ry, d.rz]
}

/// Finds the solver node closest to a position (generated arc/tangent nodes).
fn node_at(model: &BuiltModel, p: [f64; 3]) -> usize {
    *model
        .positions
        .iter()
        .min_by(|a, b| {
            norm3(sub3(*a.1, p))
                .partial_cmp(&norm3(sub3(*b.1, p)))
                .unwrap()
        })
        .unwrap()
        .0
}

fn rel_err(actual: f64, expected: f64) -> f64 {
    (actual - expected).abs() / expected.abs().max(1e-30)
}

/// Prints one comparison-table row and asserts the relative error is within `tol`.
fn check(label: &str, actual: f64, expected: f64, tol: f64) {
    let e = rel_err(actual, expected);
    piping_vv::record(env!("CARGO_CRATE_NAME"), label, expected, actual, piping_vv::Tol::Rel(tol), e <= tol);
    println!("  {label:<44} reference {expected:>14.6}  ours {actual:>14.6}  rel {:.3}%  (tol {:.1}%)", e * 100.0, tol * 100.0);
    assert!(
        e <= tol,
        "{label}: ours {actual:.9} vs reference {expected:.9}, rel error {:.3}% > {:.1}%", e * 100.0, tol * 100.0
    );
}

/// Same, with an absolute floor for tiny components (translations printed to 1e-4 in).
fn check_abs(label: &str, actual: f64, expected: f64, tol: f64, abs_floor: f64) {
    let e = (actual - expected).abs() / abs_floor.max(expected.abs());
    piping_vv::record_with(
        env!("CARGO_CRATE_NAME"),
        label,
        expected,
        actual,
        &format!("rel {}% of max(|D|, {abs_floor})", tol * 100.0),
        e <= tol,
    );
    println!("  {label:<44} published {expected:>14.6}  ours {actual:>14.6}  err {:.3}%  (tol {:.1}% of max(|pub|, {abs_floor:.4}))", e * 100.0, tol * 100.0);
    assert!(
        e <= tol,
        "{label}: ours {actual:.9} vs published {expected:.9}, err {:.3}% > {:.1}%", e * 100.0, tol * 100.0
    );
}

// ===========================================================================
// NRG1 - Hovgaard bend, static thermal case (BNL-NUREG-21241-R2 Problem 1)
// ===========================================================================
//
// Source data (BNL Problem 1, PDF p.24; Fig. 1-2 p.25):
//   OD 7.288 in, wall 0.241 in, E = 24.0e6 psi, nu = 0.3, alpha = 7.1e-6 /degF,
//   uniform temperature 850 degF, no internal pressure, both ends fixed.
//   Fig. 1-2 arms (in): 108.9 vertical, then two 90-deg bends of R = 36.3 in,
//   middle leg 35.6 in, end leg 41.0 in. In the solver frame (Z up), mapping
//   BNL (X,Y,Z) -> (X, Z, Y):
//     node 1 (anchor A)  (0, 0, 0)
//     corner A           (0, 0, 145.2 in)   bend R = 36.3 in
//     corner B           (108.2 in, 0, 145.2 in)  bend R = 36.3 in
//     node 6 (anchor B)  (108.2 in, 77.3 in, 145.2 in)
//   BNL node 5 (displacement check point) is the second bend's far tangent
//   point (108.2 in, 36.3 in, 145.2 in).
//
// Published results:
//   End-A reactions, BNL Table 1-1 (in-lb, lb) "acting on the pipe from the
//   restraints":
//     EPIPE      MX -54876.1  MY +14336.0  MZ +130165.2   FX -1711.0  FY -1666.9  FZ -628.2
//     Analytical MX -56040    MY +14400    MZ +133080     FX -1750    FY -1710    FZ -640
//     PIPDYN     MX -55624.8  MY +14494.8  MZ +132303.6   FX -1737.2  FY -1686.3  FZ -636.7
//   CAESAR II V&V manual (2011) NRG1, node 1 (ft-lb, lb):
//     CAESAR     MX -4548     MY +1187     MZ +10777      FX -1700    FY -1658    FZ -625
//     (its EPIPE row: -4573, +1194.66, +10847.1; -1711, -1666.9, -628.2)
//   Node 5 displacements (in, deg), CAESAR II V&V manual NRG1:
//     EPIPE  DX .0611  DY .07641  DZ -.24912   RX .1710  RY -.1283  RZ -.2389
//     CAESAR DX .0607  DY .0760   DZ -.2472    RX .1713  RY -.1275  RZ -.2375
//   Longitudinal stress at node 1 (psi): EPIPE 15212, analytical 15548,
//   CAESAR II 15425.

const NRG1_OD_M: f64 = 7.288 * IN_M; // 0.18513920 m
const NRG1_WALL_M: f64 = 0.241 * IN_M; // 0.00612140 m
const NRG1_E_MPA: f64 = 24.0e6 * PSI_MPA; // 165474.18 MPa
const NRG1_NU: f64 = 0.3;
const NRG1_ALPHA_PER_C: f64 = 7.1e-6 * 1.8; // 1.278e-5 /degC
const NRG1_DT_C: f64 = 850.0 * 5.0 / 9.0; // 472.222 degC
const NRG1_R_M: f64 = 36.3 * IN_M; // 0.92202 m

fn nrg1_model() -> BuiltModel {
    let in3 = |x_in: f64, y_in: f64, z_in: f64| [x_in * IN_M, y_in * IN_M, z_in * IN_M];
    // BNL (X,Y,Z) -> solver (X, Z, Y): vertical BNL +Y becomes solver +Z.
    let bnl = |x: f64, y: f64, z: f64| in3(x, z, y);
    let points = vec![
        (1, bnl(0.0, 0.0, 0.0)),          // BNL node 1, anchor A
        (2, bnl(0.0, 145.2, 0.0)),        // corner A (bend 2 in BNL)
        (3, bnl(108.2, 145.2, 0.0)),      // corner B (bend 4 in BNL)
        (4, bnl(108.2, 145.2, 77.3)),     // BNL node 6, anchor B
    ];
    let edges = vec![
        EdgeSpec { from: 1, to: 2, bend_at_to_m: Some(NRG1_R_M), rigid: false },
        EdgeSpec { from: 2, to: 3, bend_at_to_m: Some(NRG1_R_M), rigid: false },
        EdgeSpec { from: 3, to: 4, bend_at_to_m: None, rigid: false },
    ];
    build_model(
        &points,
        &edges,
        NRG1_OD_M,
        NRG1_WALL_M,
        NRG1_E_MPA,
        NRG1_NU,
        &[1, 4],
        &[],
        Some((NRG1_ALPHA_PER_C, NRG1_DT_C)),
    )
}

#[test]
fn nrg1_hovgaard_bend_thermal_end_reactions() {
    let model = nrg1_model();
    let res = solve(&model);
    // Bend flexibility factor check: h = t R / r_m^2, k = 1.65/h (BNL/NRC use
    // the same 1.65/h; no pressure correction since P = 0).
    let r_m = 0.5 * (NRG1_OD_M - NRG1_WALL_M);
    let h = NRG1_WALL_M * NRG1_R_M / (r_m * r_m);
    let k = (1.65 / h).max(1.0);
    println!("NRG1 bend h = {h:.4}, k = {k:.4}");
    assert!(k > 1.0, "NRC/BNL use k = 1.65/h > 1 here; our bend model must apply it");

    // Axis/sign mapping, verified against the published numbers: the solver frame
    // is BNL (X,Y,Z) -> solver (X, Z, Y). Engine reactions are the forces the
    // supports exert on the pipe; BNL Table 1-1 prints the opposite (pipe on
    // restraint), so forces map as ours = -(Fx, Fz, Fy) and moments, being
    // pseudovectors under the Y/Z reflection, map as ours = (Mx, Mz, My).
    let map_f = |fx: f64, fy: f64, fz: f64| [-fx, -fz, -fy];
    let map_m = |mx: f64, my: f64, mz: f64| [mx, mz, my];

    let ra = reaction_at(&res, 1); // end A
    let rb = reaction_at(&res, 4); // end B
    let lb = |f_kn: f64| f_kn / LB_KN;
    let inlb = |m_knm: f64| m_knm / INLB_KNM;
    println!("NRG1 end A reactions, ours (lb, in-lb):");
    println!("  FX {:.1} FY {:.1} FZ {:.1}  MX {:.1} MY {:.1} MZ {:.1}",
        lb(ra[0]), lb(ra[1]), lb(ra[2]), inlb(ra[3]), inlb(ra[4]), inlb(ra[5]));
    println!("NRG1 end B reactions, ours (lb, in-lb):");
    println!("  FX {:.1} FY {:.1} FZ {:.1}  MX {:.1} MY {:.1} MZ {:.1}",
        lb(rb[0]), lb(rb[1]), lb(rb[2]), inlb(rb[3]), inlb(rb[4]), inlb(rb[5]));

    // End A forces and moments vs BNL Table 1-1 (EPIPE, analytical, PIPDYN) and
    // the CAESAR II V&V manual (2011) NRG1 (ft-lb), all mapped to solver axes.
    let (ep_f, ep_m) = (map_f(-1711.0, -1666.9, -628.2), map_m(-54876.1, 14336.0, 130165.2));
    let (an_f, an_m) = (map_f(-1750.0, -1710.0, -640.0), map_m(-56040.0, 14400.0, 133080.0));
    let (pd_f, pd_m) = (map_f(-1737.2, -1686.3, -636.7), map_m(-55624.8, 14494.8, 132303.6));
    let ca_f = map_f(-1700.0, -1658.0, -625.0);
    let ca_m_ftlb = map_m(-4548.0, 1187.0, 10777.0);
    for (i, name) in ["FX", "FY", "FZ"].iter().enumerate() {
        check(&format!("A {name} vs EPIPE [lb]"), lb(ra[i]), ep_f[i], TOL_PROGRAM);
        check(&format!("A {name} vs analytical [lb]"), lb(ra[i]), an_f[i], TOL_ANALYTICAL);
        check(&format!("A {name} vs PIPDYN [lb]"), lb(ra[i]), pd_f[i], TOL_PROGRAM);
        check(&format!("A {name} vs CAESAR II [lb]"), lb(ra[i]), ca_f[i], TOL_PROGRAM);
    }
    for (i, name) in ["MX", "MY", "MZ"].iter().enumerate() {
        check(&format!("A {name} vs EPIPE [in-lb]"), inlb(ra[3 + i]), ep_m[i], TOL_PROGRAM);
        check(&format!("A {name} vs analytical [in-lb]"), inlb(ra[3 + i]), an_m[i], TOL_ANALYTICAL);
        check(&format!("A {name} vs PIPDYN [in-lb]"), inlb(ra[3 + i]), pd_m[i], TOL_PROGRAM);
        check(&format!("A {name} vs CAESAR II [ft-lb]"), ra[3 + i] / FTLB_KNM, ca_m_ftlb[i], TOL_PROGRAM);
    }
    // Resultants (compared in the VM-9 style: CAESAR 2455 lb, 11757 ft-lb at A).
    let f_res = ra[0..3].iter().map(|v| v * v).sum::<f64>().sqrt();
    let m_res = ra[3..6].iter().map(|v| v * v).sum::<f64>().sqrt();
    check("A force resultant vs EPIPE [lb]", lb(f_res), 2469.9, TOL_PROGRAM);
    check("A moment resultant vs CAESAR II [ft-lb]", m_res / FTLB_KNM, 11757.0, TOL_PROGRAM);
    // Equilibrium: F_B = -F_A and M_A + M_B + r_B x F_B = 0 about the origin
    // (anchor A sits at the origin).
    for i in 0..3 {
        check(&format!("B F{i} vs -A F{i} [lb]"), lb(rb[i]), -lb(ra[i]), 1e-9);
    }
    let pos_b = model.positions[&4];
    let cross = [
        pos_b[1] * rb[2] - pos_b[2] * rb[1],
        pos_b[2] * rb[0] - pos_b[0] * rb[2],
        pos_b[0] * rb[1] - pos_b[1] * rb[0],
    ];
    for i in 0..3 {
        check_abs(&format!("equilibrium M{i} [in-lb]"), inlb(ra[3 + i] + rb[3 + i] + cross[i]), 0.0, 1e-6, 1.0);
    }

    // Node 5 displacements (in, deg). Solver (X,Z,Y) = BNL (X,Y,Z): translations
    // map as (ux, uy, uz) = (DX, DZ, DY); rotations are pseudovectors, so under
    // the Y/Z reflection they pick up a sign: (rx, ry, rz) = -(RX, RZ, RY).
    let n5 = node_at(&model, [108.2 * IN_M, 36.3 * IN_M, 145.2 * IN_M]);
    let d5 = displacement_at(&res, n5);
    let inch = |m: f64| m / IN_M;
    let deg = |rad: f64| rad.to_degrees();
    println!("NRG1 node 5 displacements, ours (in, deg): ({:.5}, {:.5}, {:.5}) ({:.4}, {:.4}, {:.4})",
        inch(d5[0]), inch(d5[1]), inch(d5[2]), deg(d5[3]), deg(d5[4]), deg(d5[5]));
    // EPIPE: DX .0611 DY .07641 DZ -.24912, RX .1710 RY -.1283 RZ -.2389
    // CAESAR II: DX .0607 DY .0760 DZ -.2472, RX .1713 RY -.1275 RZ -.2375
    let ep_t = [0.0611, -0.24912, 0.07641]; // (DX, DZ, DY) in solver axes
    let ca_t = [0.0607, -0.2472, 0.0760];
    let ep_r = [-0.1710, 0.2389, 0.1283]; // -(RX, RZ, RY) in solver axes, deg
    let ca_r = [-0.1713, 0.2375, 0.1275];
    for i in 0..3 {
        check_abs(&format!("node5 T{i} vs EPIPE [in]"), inch(d5[i]), ep_t[i], TOL_DISP_COMP, TOL_DISP_ABS_IN);
        check_abs(&format!("node5 T{i} vs CAESAR II [in]"), inch(d5[i]), ca_t[i], TOL_DISP_COMP, TOL_DISP_ABS_IN);
        check_abs(&format!("node5 R{i} vs EPIPE [deg]"), deg(d5[3 + i]), ep_r[i], TOL_DISP_COMP, 0.005);
        check_abs(&format!("node5 R{i} vs CAESAR II [deg]"), deg(d5[3 + i]), ca_r[i], TOL_DISP_COMP, 0.005);
    }
    let d_res = (d5[0].powi(2) + d5[1].powi(2) + d5[2].powi(2)).sqrt() / IN_M;
    check("node5 displacement resultant vs EPIPE [in]", d_res, 0.26530, TOL_DISP_RES);
    check("node5 displacement resultant vs CAESAR II [in]", d_res, 0.26213, TOL_DISP_RES);

    // Longitudinal stress at node 1 (anchor A), from the anchor reactions as the
    // published tables do: sigma = N/A +- M_perp/Z with the first member along
    // solver Z (N = FZ, compressive here, M_perp = hypot(MX, MY)). BNL Table 1-4a
    // member 1 End-I: EPIPE tension 15212 / comp -15836; analytical 15548 /
    // -16188; CAESAR II V&V manual NRG1: 15425 psi.
    let (a, _i, _j, z) = annulus(NRG1_OD_M, NRG1_WALL_M);
    // The member axial force is the negative of the support reaction (the pipe
    // pushes on the restraint), i.e. compressive here: N = -FZ_reaction.
    let n_kpa = -ra[2] / a; // kN/m^2 = kPa, signed axial (compression negative)
    let m_kpa = ra[3].hypot(ra[4]) / z;
    let to_psi = |kpa: f64| kpa / 6.894_757_293; // 1 psi = 6.894757293 kPa
    let sigma_t = to_psi(m_kpa + n_kpa);
    let sigma_c = to_psi(-m_kpa + n_kpa);
    println!("NRG1 node 1 longitudinal stress, ours: tension {sigma_t:.1} / comp {sigma_c:.1} psi");
    check("node1 sigma_tension vs EPIPE [psi]", sigma_t, 15212.0, TOL_STRESS);
    check("node1 sigma_comp vs EPIPE [psi]", sigma_c, -15836.0, TOL_STRESS);
    check("node1 sigma_tension vs analytical [psi]", sigma_t, 15548.0, TOL_STRESS);
    check("node1 sigma_comp vs analytical [psi]", sigma_c, -16188.0, TOL_STRESS);
    check("node1 sigma_tension vs CAESAR II [psi]", sigma_t, 15425.0, TOL_STRESS);
}

// ===========================================================================
// NRG4 - Spence's pipe work, imposed displacement (BNL-NUREG-21241-R2 Problem 4)
// ===========================================================================
//
// Source data (BNL Problem 4, PDF p.109; Table 4-1 p.112; Fig. 4-1 p.111;
// Table 4-3 p.114): OD 12.75 in, ID 7.625 in (wall 2.5625 in), E = 3.0e7 psi,
// nu = 0.3, mean bend radius 48 in for all bends; elements 2-3 and 10-11
// stiffened with ID = 0 (a solid bar of the OD). Node 1 fixed; node 19
// prescribed displacement, rotations fixed. BNL axes are used directly (in
// Fig. 4-1 Z is up and the first leg runs along +Z).
// h = t R / r_m^2 = 4.74, so k = max(1.65/h, 1) = 1 for every bend (the B31J
// floor; applying the raw 1.65/h = 0.348 was tested and is far off, so EPIPE
// used k = 1 here too).
//
// Node coordinates (Table 4-1, inches):
//   1 (0,0,0)  2 (0,0,90)  3 (0,0,150)  4 (0,0,168)  5 (48,0,216)
//   6 (228,0,216)  7 (274,-49,216)  8 (324,-96,216)  9 (348,-96,216)
//   10 (396,-48,216)  11 (396,24,216)  12 (396,72,264)  13 (396,72,279)
//   14 (444,72,327)  15 (615,72,327)  16 (627,72,327)  17 (798,72,327)
//   18 (846,120,327)  19 (846,242,327)
// (The scan prints node 10 Y as -40.030; the R=48 bend geometry and the
// published results are only consistent with Y = -48, i.e. node 10 at the
// bend tangent point. Both values were run: they change the checked results by
// < 1%, and -48 is used here.)
// BNL nodes sit at bend tangent points; the model inserts the virtual corner
// nodes (0,0,216), (276,0,216), (276,-96,216), (396,-96,216), (396,72,216),
// (396,72,327), (846,72,327) and lets the bend discretization regenerate the
// tangent points. Table 4-3 lists elements 6 and 7 as BEND, so the 6-7-8
// stretch is modeled as two R=48 90-deg bends whose corners are deduced from
// the tangents, (276,0,216) and (276,-96,216), sharing the tangent point
// (276,-48,216) (printed node 7 is (274,-49,216), within 2.3 in). Modeling it
// as a sharp miter at the printed node 7 was also run: displacements then
// deviate up to 8% at node 8, so the two-bend reading is used.
//
// Published results:
//   Nodal translations (in), CAESAR II V&V manual (2011) NRG4 with its EPIPE
//   row, and BNL Tables 4-2 / 4-5 (EPIPE vs Spence):
//     node 2  EPIPE (-.5583, -.1537, -.0004)   CAESAR (-.5507, -.1522, -.0004)
//     node 5  EPIPE (-2.0012, -1.1940, .4536)  CAESAR (-1.9740, -1.1992, .4571)
//     node 6  EPIPE (-2.0041, -3.7232, .99358) Spence (-2.0044, -3.7244, .99407)
//     node 8  EPIPE (-3.1300, -4.7645, .6537)  CAESAR (-3.1101, -4.7568, .6487)
//     node 10 EPIPE (-3.4259, -4.6538, .61294) Spence (-3.4265, -4.6560, .61375)
//     node 12 EPIPE (-5.2599, -4.5554, .3186)  CAESAR (-5.2570, -4.5292, .3257)
//     node 15 EPIPE (-5.6364, -3.2988, -.1556) CAESAR (-5.6300, -3.2926, -.1543)
//     node 18 EPIPE (-6.0825, -1.9598, -2.3845) CAESAR (-6.0866, -1.9598, -2.3866)
//     node 19 EPIPE (-6.85260, -1.96020, -2.64870)  (= the imposed displacement)
//   Element forces (lb, ft-lb) at the end-J node of elements 1, 4, 7, 11, 18
//   (CAESAR II V&V manual NRG4 with its EPIPE row; BNL Table 4-3 is in-lb):
//     node 2  EPIPE axial -10066, bending 197877, torsion -120304
//             CAESAR axial -9947, bending 195504, torsion -119564
//     node 5  EPIPE -39962, 215146, -3955     CAESAR -39414, 211119, -3535
//     node 8  EPIPE -39962, 393410, -84494    CAESAR -39414, 392744, -84105
//     node 12 EPIPE -10066, 68461, -125080    CAESAR -9947, 68457, -122801
//     node 19 EPIPE -7121, 444586, -105187    CAESAR -7026, 441272, -104315
//   Shear is compared against the hypot(Vy,Vz) of BNL Table 4-3 (lb): node 2
//   40593, node 5 12337, node 8 12337, node 12 40593, node 19 41217; the V&V
//   manual's shear column is a different component pair, so it is not used.
//   CAESAR's node-5 torsion differs 10.6% from EPIPE's own, so torsion there is
//   checked against both EPIPE sources. See docs/NRG4_REFERENCES.md.
//   Anchor element 1 end-I (BNL Table 4-6, lb and in-lb), EPIPE vs Spence:
//     EPIPE  FX 10066 FY 39963 FZ 7121  TX 1443657 MY -1490620 MZ 5813935
//     Spence FX 10065 FY 39963 FZ 7123.7 TX 1442200 MY -1490900 MZ 5814300
//   Stresses (psi), CAESAR II V&V manual NRG4 with its EPIPE row (see `nrg4_stresses`: the
//   EPIPE row is the positive longitudinal stress of BNL Table 4-4, not bending alone):
//     node 2: 13221 / 13258; node 6: 2970 / 2628; node 8: 26558 / 26116;
//     node 12: 4629 / 4506.

const NRG4_OD_M: f64 = 12.75 * IN_M; // 0.32385 m
const NRG4_WALL_M: f64 = 0.5 * (12.75 - 7.625) * IN_M; // 0.0650875 m
const NRG4_E_MPA: f64 = 3.0e7 * PSI_MPA; // 206842.72 MPa
const NRG4_NU: f64 = 0.3;
const NRG4_R_M: f64 = 48.0 * IN_M; // 1.2192 m

/// The canonical NRG4 model: BNL Table 4-1 geometry with virtual corner nodes
/// at the bends, elements 2-3 and 10-11 as solid bars (ID = 0), node 1 anchor,
/// node 19 anchor with the imposed displacement (negative of the stated value,
/// which BNL reports as the relative movement of the fixed end: its own output
/// has node 19 at -(6.8526, 1.9602, 2.6487) in).
fn nrg4_model() -> BuiltModel {
    let p = |x: f64, y: f64, z: f64| [x * IN_M, y * IN_M, z * IN_M];
    let points = vec![
        (1, p(0.0, 0.0, 0.0)),        // BNL 1, anchor
        (2, p(0.0, 0.0, 90.0)),       // BNL 2
        (3, p(0.0, 0.0, 150.0)),      // BNL 3
        (4, p(0.0, 0.0, 216.0)),      // corner C1 (bend 4-5)
        (5, p(276.0, 0.0, 216.0)),    // corner Ca (bend 6-7)
        (6, p(276.0, -96.0, 216.0)),  // corner Cb (bend 7-8)
        (7, p(396.0, -96.0, 216.0)),  // corner C2 (bend 9-10)
        (8, p(396.0, 72.0, 216.0)),   // corner C3 (bend 11-12)
        (9, p(396.0, 72.0, 327.0)),   // corner C4 (bend 13-14)
        (10, p(615.0, 72.0, 327.0)),  // BNL 15
        (11, p(627.0, 72.0, 327.0)),  // BNL 16
        (12, p(846.0, 72.0, 327.0)),  // corner C5 (bend 17-18)
        (13, p(846.0, 242.0, 327.0)), // BNL 19, anchor + imposed displacement
    ];
    let edges = vec![
        EdgeSpec { from: 1, to: 2, bend_at_to_m: None, rigid: false },
        EdgeSpec { from: 2, to: 3, bend_at_to_m: None, rigid: true }, // BNL elem 2-3, ID = 0
        EdgeSpec { from: 3, to: 4, bend_at_to_m: Some(NRG4_R_M), rigid: false },
        EdgeSpec { from: 4, to: 5, bend_at_to_m: Some(NRG4_R_M), rigid: false },
        EdgeSpec { from: 5, to: 6, bend_at_to_m: Some(NRG4_R_M), rigid: false },
        EdgeSpec { from: 6, to: 7, bend_at_to_m: Some(NRG4_R_M), rigid: false },
        EdgeSpec { from: 7, to: 8, bend_at_to_m: Some(NRG4_R_M), rigid: true }, // straight T2(C2)->T1(C3) is BNL elem 10-11
        EdgeSpec { from: 8, to: 9, bend_at_to_m: Some(NRG4_R_M), rigid: false },
        EdgeSpec { from: 9, to: 10, bend_at_to_m: None, rigid: false },
        EdgeSpec { from: 10, to: 11, bend_at_to_m: None, rigid: false },
        EdgeSpec { from: 11, to: 12, bend_at_to_m: Some(NRG4_R_M), rigid: false },
        EdgeSpec { from: 12, to: 13, bend_at_to_m: None, rigid: false },
    ];
    let d = [-6.8526 * IN_M, -1.9602 * IN_M, -2.6487 * IN_M];
    build_model(
        &points,
        &edges,
        NRG4_OD_M,
        NRG4_WALL_M,
        NRG4_E_MPA,
        NRG4_NU,
        &[1, 13],
        &[(13, d)],
        None,
    )
}

/// Element end forces at a BNL node position, in the local frame of the element
/// LEAVING the node when there is one (at a bend tangent point the leaving
/// straight's local x is the true tangent, so torsion is not polluted by the
/// last chord's 5.6 deg frame tilt). Returns (axial lb, torsion ft-lb,
/// bending ft-lb, shear lb). Axial is signed, tension positive. The rest are magnitudes.
fn nrg4_forces_at(model: &BuiltModel, res: &AnalysisResults3D, pos_in: [f64; 3]) -> (f64, f64, f64, f64) {
    let target = [pos_in[0] * IN_M, pos_in[1] * IN_M, pos_in[2] * IN_M];
    let elem = model
        .input
        .elements
        .values()
        .find(|e| norm3(sub3(model.positions.get(&e.node_i).copied().unwrap_or([0.0; 3]), target)) < 1e-6)
        .or_else(|| {
            model.input.elements.values().find(|e| {
                norm3(sub3(model.positions.get(&e.node_j).copied().unwrap_or([0.0; 3]), target)) < 1e-6
            })
        })
        .expect("element at node");
    let f = res
        .element_forces
        .iter()
        .find(|f| f.element_id == elem.id)
        .expect("forces");
    let at_end = norm3(sub3(model.positions.get(&elem.node_j).copied().unwrap_or([0.0; 3]), target)) < 1e-6;
    let (n, mx, my, mz, vy, vz) = if at_end {
        (f.n_end, f.mx_end, f.my_end, f.mz_end, f.vy_end, f.vz_end)
    } else {
        (f.n_start, f.mx_start, f.my_start, f.mz_start, f.vy_start, f.vz_start)
    };
    (
        n / LB_KN,
        mx.abs() / FTLB_KNM,
        my.hypot(mz) / FTLB_KNM,
        vy.hypot(vz) / LB_KN,
    )
}

#[test]
fn nrg4_nodal_displacements() {
    let model = nrg4_model();
    let res = solve(&model);
    let inch = |m: f64| m / IN_M;
    // (BNL node, position in inches, EPIPE translations, CAESAR II translations,
    //  Spence translations where published)
    let cases: [(&str, [f64; 3], [f64; 3], [f64; 3], Option<[f64; 3]>); 9] = [
        ("2", [0.0, 0.0, 90.0], [-0.5583, -0.1537, -0.0004], [-0.5507, -0.1522, -0.0004], None),
        ("5", [48.0, 0.0, 216.0], [-2.0012, -1.1940, 0.4536], [-1.9740, -1.1992, 0.4571], None),
        ("6", [228.0, 0.0, 216.0], [-2.0041, -3.7232, 0.99358], [0.0; 3], Some([-2.0044, -3.7244, 0.99407])),
        ("8", [324.0, -96.0, 216.0], [-3.1300, -4.7645, 0.6537], [-3.1101, -4.7568, 0.6487], None),
        ("10", [396.0, -48.0, 216.0], [-3.4259, -4.6538, 0.61294], [0.0; 3], Some([-3.4265, -4.6560, 0.61375])),
        ("12", [396.0, 72.0, 264.0], [-5.2599, -4.5554, 0.3186], [-5.2570, -4.5292, 0.3257], None),
        ("15", [615.0, 72.0, 327.0], [-5.6364, -3.2988, -0.1556], [-5.6300, -3.2926, -0.1543], None),
        ("18", [846.0, 120.0, 327.0], [-6.0825, -1.9598, -2.3845], [-6.0866, -1.9598, -2.3866], None),
        ("19", [846.0, 242.0, 327.0], [-6.85260, -1.96020, -2.64870], [0.0; 3], None),
    ];
    for (name, pos_in, ep, ca, sp) in cases {
        let nid = node_at(&model, [pos_in[0] * IN_M, pos_in[1] * IN_M, pos_in[2] * IN_M]);
        let d = displacement_at(&res, nid);
        let ours = [inch(d[0]), inch(d[1]), inch(d[2])];
        let res_ours = ours.iter().map(|v| v * v).sum::<f64>().sqrt();
        println!("NRG4 node {name}: ours ({:.5}, {:.5}, {:.5}) in", ours[0], ours[1], ours[2]);
        let check_vs = |label: &str, pub_t: [f64; 3]| {
            let res_pub = pub_t.iter().map(|v| v * v).sum::<f64>().sqrt();
            check(&format!("node {name} resultant vs {label} [in]"), res_ours, res_pub, TOL_DISP_RES);
            for i in 0..3 {
                // component-wise absolute error within TOL_DISP_RES of the node
                // resultant: the sources print components to 3-4 digits and the
                // 8-chord bends shift directions slightly, so small components
                // (e.g. DZ at nodes 8/12/15) carry larger relative error.
                let e = (ours[i] - pub_t[i]).abs() / res_pub.max(1e-9);
                // The manual also shows relative error against each component.
                // Acceptance here uses the reference translation vector's norm.
                let axis = ["X", "Y", "Z"][i];
                piping_vv::record_with(
                    env!("CARGO_CRATE_NAME"),
                    &format!("node {name} D{axis} vs {label} [in]"),
                    pub_t[i],
                    ours[i],
                    &format!("{}% of reference vector norm", TOL_DISP_RES * 100.0),
                    e <= TOL_DISP_RES,
                );
                println!("  node {name} comp {i} vs {label}: pub {:.5} ours {:.5} err {:.3}% of resultant", pub_t[i], ours[i], e * 100.0);
                assert!(e <= TOL_DISP_RES, "node {name} comp {i} vs {label}: |{:.5} - {:.5}| = {:.5} in = {:.3}% of resultant {:.5} > {:.1}%", ours[i], pub_t[i], (ours[i] - pub_t[i]).abs(), e * 100.0, res_pub, TOL_DISP_RES * 100.0);
            }
        };
        check_vs(if name == "19" { "prescribed movement" } else { "EPIPE" }, ep);
        if name != "6" && name != "10" && name != "19" {
            check_vs("CAESAR II", ca);
        }
        if let Some(sp) = sp {
            check_vs("Spence", sp);
        }
    }
}

/// Compare the signed anchor components and the norms derived from each Table 4-6 row.
/// Retain the two earlier scalar targets separately pending confirmation of their source.
#[test]
fn nrg4_anchor_reactions() {
    let model = nrg4_model();
    let res = solve(&model);
    let r = reaction_at(&res, 1);
    let lb = |f: f64| f / LB_KN;
    let inlb = |m: f64| m / INLB_KNM;
    // Element 1 runs along +Z, so its local (FX, FY, FZ, TX, MY, MZ) map to the
    // global (FZ, FX, FY, MZ, MX, MY). BNL Table 4-6 reports the anchor element
    // end-I in lb / in-lb; EPIPE and Spence rows:
    //   EPIPE  FX 10066 FY 39963 FZ 7121  TX 1443657 MY -1490620 MZ 5813935
    //   Spence FX 10065 FY 39963 FZ 7123.7 TX 1442200 MY -1490900 MZ 5814300
    let ours_local = [lb(r[2]), lb(r[0]), lb(r[1]), inlb(r[5]), inlb(r[3]), inlb(r[4])];
    let names = ["FX (axial)", "FY (shear)", "FZ (shear)", "TX (torsion)", "MY", "MZ"];
    let ep = [10066.0, 39963.0, 7121.0, 1443657.0, -1490620.0, 5813935.0];
    let sp = [10065.0, 39963.0, 7123.7, 1442200.0, -1490900.0, 5814300.0];
    for i in 0..6 {
        println!("anchor {} ours {:.1}", names[i], ours_local[i]);
        check(&format!("anchor {} vs EPIPE", names[i]), ours_local[i], ep[i], TOL_PROGRAM);
        check(&format!("anchor {} vs Spence", names[i]), ours_local[i], sp[i], TOL_PROGRAM);
    }
    let f_res = ours_local[0..3].iter().map(|v| v * v).sum::<f64>().sqrt();
    let m_res = ours_local[3..6].iter().map(|v| v * v).sum::<f64>().sqrt();
    // Avoid attributing an unexplained scalar to the component row. Reordering
    // the axes cannot change its Euclidean norm. Keep the original two checks.
    check("anchor force vs legacy target (source unconfirmed) [lb]", f_res, 41340.0, TOL_PROGRAM);
    check("anchor moment vs legacy target (source unconfirmed) [in-lb]", m_res, 6190000.0, TOL_PROGRAM);
    for (source, row) in [("EPIPE", ep), ("Spence", sp)] {
        check(
            &format!("anchor force norm from {source} Table 4-6 components [lb]"),
            f_res,
            norm3([row[0], row[1], row[2]]),
            TOL_PROGRAM,
        );
        check(
            &format!("anchor moment norm from {source} Table 4-6 components [in-lb]"),
            m_res,
            norm3([row[3], row[4], row[5]]),
            TOL_PROGRAM,
        );
    }
}

#[test]
fn nrg4_element_forces() {
    let model = nrg4_model();
    let res = solve(&model);
    // (node name, position in, EPIPE (axial, torsion, bending, shear) lb/ft-lb,
    //  CAESAR (axial, torsion, bending))
    let cases: [(&str, [f64; 3], [f64; 4], [f64; 3]); 5] = [
        ("2", [0.0, 0.0, 90.0], [10066.0, 120304.0, 197877.0, 40593.0], [9947.0, 119564.0, 195504.0]),
        ("5", [48.0, 0.0, 216.0], [39962.0, 3955.0, 215146.0, 12337.0], [39414.0, 3535.0, 211119.0]),
        ("8", [324.0, -96.0, 216.0], [39962.0, 84494.0, 393410.0, 12337.0], [39414.0, 84105.0, 392744.0]),
        ("12", [396.0, 72.0, 264.0], [10066.0, 125080.0, 68461.0, 40593.0], [9947.0, 122801.0, 68457.0]),
        ("19", [846.0, 242.0, 327.0], [7121.0, 105187.0, 444586.0, 41217.0], [7026.0, 104315.0, 441272.0]),
    ];
    for (name, pos_in, ep, ca) in cases {
        let (n, tq, bd, sh) = nrg4_forces_at(&model, &res, pos_in);
        let ax = n.abs();
        println!("NRG4 node {name}: ours axial {ax:.0} lb, torsion {tq:.0} ft-lb, bending {bd:.0} ft-lb, shear {sh:.0} lb");
        // axial, bending, shear vs EPIPE and CAESAR II
        check(&format!("node {name} axial vs EPIPE [lb]"), ax, ep[0], TOL_FORCE);
        check(&format!("node {name} axial vs CAESAR II [lb]"), ax, ca[0], TOL_FORCE);
        check(&format!("node {name} bending vs EPIPE [ft-lb]"), bd, ep[2], TOL_FORCE);
        check(&format!("node {name} bending vs CAESAR II [ft-lb]"), bd, ca[2], TOL_FORCE);
        check(&format!("node {name} shear vs EPIPE [lb]"), sh, ep[3], TOL_FORCE);
        // torsion: most chord-sensitive quantity (small at bend ends)
        check(&format!("node {name} torsion vs EPIPE row in CAESAR II V&V [ft-lb]"), tq, ep[1], 0.05);
        if name == "5" {
            // BNL Table 4-3 (p. 100), 4-J and 5-I, both print -47565.59 in-lb.
            // Keep this distinct from the EPIPE row in the CAESAR II manual.
            check("node 5 torsion magnitude vs BNL Table 4-3 4-J [ft-lb]", tq, 47565.59 / 12.0, 0.05);
        } else {
            check(&format!("node {name} torsion vs CAESAR II [ft-lb]"), tq, ca[1], 0.05);
        }
    }
}

#[test]
fn nrg4_stresses() {
    let model = nrg4_model();
    let res = solve(&model);
    // SIF = 1 here since h^(2/3) = 2.83 floors both i_in and i_out at 1.0. The CAESAR II V&V
    // manual lists both programs under "bending stresses", but the rows hold different
    // quantities. Its own are M/Z. EPIPE's are the positive longitudinal stress of BNL Table 4-4,
    // axial included: M/Z + N/A, with N < 0 here. EPIPE's moments and axial forces of Table 4-3
    // reproduce them. (node, position in, CAESAR II M/Z, EPIPE longitudinal +/-), psi.
    let (area, _i, _j, z_m3) = annulus(NRG4_OD_M, NRG4_WALL_M);
    let cases: [(&str, [f64; 3], f64, [f64; 2]); 4] = [
        ("2", [0.0, 0.0, 90.0], 13221.0, [13258.22, -13503.70]),
        ("6", [228.0, 0.0, 216.0], 2970.0, [2628.98, -3603.53]),
        ("8", [324.0, -96.0, 216.0], 26558.0, [26116.12, -27090.67]),
        ("12", [396.0, 72.0, 264.0], 4629.0, [4506.77, -4752.26]),
    ];
    let to_psi = |kpa: f64| kpa / 6.894_757_293;
    for (name, pos_in, caesar, epipe) in cases {
        let (axial_lb, _tq, bd_ftlb, _sh) = nrg4_forces_at(&model, &res, pos_in);
        let bending = to_psi(bd_ftlb * FTLB_KNM / z_m3);
        let axial = to_psi(axial_lb * LB_KN / area);
        println!("NRG4 node {name}: ours bending {bending:.0} psi, axial {axial:.0} psi");
        check(&format!("node {name} bend stress vs CAESAR II [psi]"), bending, caesar, 0.05);
        check(&format!("node {name} longitudinal stress + vs EPIPE [psi]"), axial + bending, epipe[0], 0.05);
        check(&format!("node {name} longitudinal stress - vs EPIPE [psi]"), axial - bending, epipe[1], 0.05);
    }
}

/// Close signed NRG4 torques at parallel cuts with BNL Tables 4-1 and 4-3.
/// Only the last printed digits are uncertain under nearest rounding. No solver is used.
#[test]
fn nrg4_bnl_torsion_transfers() {
    // Table 4-3, pp. 100-101. Keep signed forces in 0.001 lb and moments
    // in 0.01 in-lb. Table 4-1 positions in inches are fixed model inputs.
    let (n1_i, vy1_i, mz1_i) = (-10_066_348_i64, -7_121_233_i64, -149_062_072_i64);
    let (n4_j, n18_j) = (-39_962_731_i64, -7_121_233_i64);
    let (t1_j, t4_j, t7_j, t11_j) = (-144_365_708_i64, -4_756_559_i64, -101_393_498_i64, -150_096_551_i64);
    // Each coefficient maps one printed last digit to 0.001 in-lb. Compare
    // twice the residual with the full combined last-digit width exactly.
    let verify = |label: &str, terms: &[(i64, i64)]| {
        let residual = terms.iter().map(|(v, k)| v * k).sum::<i64>();
        let width = terms.iter().map(|(_, k)| k.abs()).sum::<i64>();
        let pass = 2 * residual.abs() <= width;
        piping_vv::record_with(
            env!("CARGO_CRATE_NAME"),
            label,
            0.0,
            residual as f64 / 1000.0,
            &format!("half last digits combined, ±{} in-lb", width as f64 / 2000.0),
            pass,
        );
        assert!(pass, "{label} outside the printed intervals");
    };
    // Local 1-I Vy is -global Fy. Its Mz is global anchor Mx. At N5,
    // the cut normal is +X and p=(48,0,216) in.
    verify(
        "BNL 1-I to 4-J torsion residual [in-lb]",
        &[(mz1_i, 10), (vy1_i, -216), (t4_j, 10)],
    );
    // Parallel +X cuts. Transverse offset in YZ is (-96, 0) inches.
    verify(
        "BNL 4-J to 7-J torsion residual [in-lb]",
        &[(t7_j, -10), (t4_j, 10), (n1_i, 96)],
    );
    // Parallel +Z cuts. Transverse offset in XY is (396, 72) inches.
    verify(
        "BNL 1-J to 11-J torsion residual [in-lb]",
        &[(t11_j, -10), (t1_j, 10), (n4_j, 72), (n18_j, -396)],
    );
}

/// The published EPIPE and Spence anchor loads, carried by statics along the straight legs to
/// node 6, give the stresses of BNL Table 4-4 there. The check does not use our solver.
#[test]
fn nrg4_node6_published_loads_and_stresses_agree() {
    let (d, bore) = (12.75_f64, 7.625_f64);
    let area = PI / 4.0 * (d.powi(2) - bore.powi(2));
    let z = PI / 32.0 * (d.powi(4) - bore.powi(4)) / d;
    let at = [228.0, 0.0, 216.0];
    // Global anchor force (lb) and moment (in-lb) from Table 4-6, as in `nrg4_anchor_reactions`.
    for (who, r, m) in [
        ("EPIPE", [39963.0, 7121.0, 10066.0], [-1490620.0, 5813935.0, 1443657.0]),
        ("Spence", [39963.0, 7123.7, 10065.0], [-1490900.0, 5814300.0, 1442200.0]),
    ] {
        // The pipe leaves node 6 along X.
        let my = m[1] - (at[2] * r[0] - at[0] * r[2]);
        let mz = m[2] - (at[0] * r[1] - at[1] * r[0]);
        let (bending, axial) = (f64::hypot(my, mz) / z, -r[0] / area);
        check(&format!("node 6 longitudinal stress + from {who} anchor loads [psi]"), axial + bending, 2628.98, 0.005);
        check(&format!("node 6 longitudinal stress - from {who} anchor loads [psi]"), axial - bending, -3603.53, 0.005);
    }
}

// ===========================================================================
// NRG2 - Hovgaard bend, natural frequencies (BNL-NUREG-21241-R2 Problem 2,
// dynamic case A; CAESAR II V&V manual (2011) job NRG2)
// ===========================================================================
//
// Source data: same piping as NRG1 (OD 7.288 in x 0.241 in wall, E = 24.0e6
// psi, nu = 0.3, two 90-deg bends R = 36.3 in), but BNL lumps ALL the mass at
// the nodes: "each member is lumped at three points: one-half of the mass at
// the center point and one-fourth at both ends" (Problem 2 description, PDF
// p.24), so no distributed (line) mass is used here either.
// Table 2-1 (PDF p.26) nodal coordinates, inches, BNL frame (nodes 1 and 11
// fixed):
//   1 (0,0,0)  2 (0,54.450,0)  3 (0,108.900,0)  4 (10.632,134.568,0)
//   5 (36.300,145.200,0)  6 (54.150,145.200,0)  7 (72.000,145.200,0)
//   8 (97.668,145.200,10.632)  9 (108.300,145.200,36.300)
//   10 (108.300,145.200,56.800)  11 (108.300,145.200,77.300)
// Nodes 3/5/7/9 are the bend tangent points and 4/8 the bend arc midpoints, so
// the polyline below inserts the virtual corners (0,145.2,0) and
// (108.3,145.2,0) and lets the bend discretization regenerate the tangent
// points; each arc midpoint is the generated chord node k = 4. The BNL frame
// is used directly as the solver frame (frequencies are invariant under axis
// permutation and the Table 2-2 masses are per-axis in this frame).
// Table 2-2 (PDF p.27) lumped masses, per axis, zero rotary inertia:
//   node 2 (.039880, .050320, .039880); nodes 3..10 equal on all axes:
//   3 .050320, 4 .020880, 5 .016980, 6 .013070, 7 .016980, 8 .010440,
//   9 .017950, 10 .015010.
// The report works in lb and inches (Table 1-1 forces are lb), so the masses
// are read in lb*s^2/in (1 lb*s^2/in = 0.1751268 t). This is the only reading
// that reproduces BNL's own published frequencies: read as kip-weights the
// fundamental comes out 17.8 Hz, 38% below Table 2-5's 28.53 Hz.
//
// Published natural frequencies (Hz):
//   BNL Table 2-5 (PDF p.36): 28.53, 56.77, 81.50, 141.7, 162.8
//   EPIPE (CAESAR II V&V manual (2011) NRG2): 28.53, 55.77, 141.7, 162.8
//   CAESAR II (same manual): 28.539, 55.848, 141.958, 162.994
// (EPIPE/CAESAR II print only 4 modes; BNL's extra 81.50 Hz mode is compared
// against BNL only.)

fn nrg2_model() -> BuiltModel {
    let p = |x: f64, y: f64, z: f64| [x * IN_M, y * IN_M, z * IN_M];
    let points = vec![
        (1, p(0.0, 0.0, 0.0)),          // BNL 1, anchor A
        (2, p(0.0, 54.45, 0.0)),        // BNL 2 (mass)
        (101, p(0.0, 145.2, 0.0)),      // virtual corner C1 (bend 1)
        (6, p(54.15, 145.2, 0.0)),      // BNL 6 (mass)
        (102, p(108.3, 145.2, 0.0)),    // virtual corner C2 (bend 2)
        (10, p(108.3, 145.2, 56.8)),    // BNL 10 (mass)
        (11, p(108.3, 145.2, 77.3)),    // BNL 11, anchor B
    ];
    let edges = vec![
        EdgeSpec { from: 1, to: 2, bend_at_to_m: None, rigid: false },
        EdgeSpec { from: 2, to: 101, bend_at_to_m: Some(NRG1_R_M), rigid: false },
        EdgeSpec { from: 101, to: 6, bend_at_to_m: None, rigid: false },
        EdgeSpec { from: 6, to: 102, bend_at_to_m: Some(NRG1_R_M), rigid: false },
        EdgeSpec { from: 102, to: 10, bend_at_to_m: None, rigid: false },
        EdgeSpec { from: 10, to: 11, bend_at_to_m: None, rigid: false },
    ];
    build_model(
        &points,
        &edges,
        NRG1_OD_M,
        NRG1_WALL_M,
        NRG1_E_MPA,
        NRG1_NU,
        &[1, 11],
        &[],
        None,
    )
}

#[test]
fn nrg2_hovgaard_bend_natural_frequencies() {
    let mut model = nrg2_model();
    // BNL Table 2-2 lumped masses (per axis, in lb*s^2/in -> tonnes), placed at
    // the solver nodes sitting exactly at the Table 2-1 positions (tangent
    // points and arc midpoints are generated bend nodes).
    // (position in inches, (X, Y, Z) in lb*s^2/in)
    let masses: [([f64; 3], [f64; 3]); 9] = [
        ([0.0, 54.45, 0.0], [0.039880, 0.050320, 0.039880]),
        ([0.0, 108.9, 0.0], [0.050320; 3]),
        ([10.632, 134.568, 0.0], [0.020880; 3]),
        ([36.3, 145.2, 0.0], [0.016980; 3]),
        ([54.15, 145.2, 0.0], [0.013070; 3]),
        ([72.0, 145.2, 0.0], [0.016980; 3]),
        ([97.668, 145.2, 10.632], [0.010440; 3]),
        ([108.3, 145.2, 36.3], [0.017950; 3]),
        ([108.3, 145.2, 56.8], [0.015010; 3]),
    ];
    for (pos_in, m_lb_s2_in) in masses {
        let pos_m = [pos_in[0] * IN_M, pos_in[1] * IN_M, pos_in[2] * IN_M];
        let nid = node_at(&model, pos_m);
        // Table 2-1 prints coordinates to 0.001 in, so allow 0.002 in of rounding.
        assert!(
            norm3(sub3(model.positions[&nid], pos_m)) < 0.002 * IN_M,
            "no solver node at BNL position {pos_in:?} in"
        );
        model.input.masses.nodal.push(NodalMass3D {
            node_id: nid,
            mass: 0.0,
            mass_x: Some(m_lb_s2_in[0] * LB_S2_IN_T),
            mass_y: Some(m_lb_s2_in[1] * LB_S2_IN_T),
            mass_z: Some(m_lb_s2_in[2] * LB_S2_IN_T),
            ixx: 0.0,
            iyy: 0.0,
            izz: 0.0,
        });
    }
    // No distributed mass: BNL Problem 2 lumps all mass at the nodes, so the
    // material density map is empty (massless members) and only the nodal
    // masses above enter the mass matrix.
    let densities: HashMap<String, f64> = HashMap::new();
    let modal = solve_modal_3d(&model.input, &densities, 6).expect("modal solve");
    let hz: Vec<f64> = modal.modes.iter().map(|m| m.frequency).collect();
    print!("NRG2 natural frequencies, ours (Hz):");
    for f in &hz {
        print!(" {f:.3}");
    }
    println!();
    // BNL Table 2-5 (its own program, 5 modes) compared by index; EPIPE and
    // CAESAR II (V&V manual) printed 4 modes, compared against our nearest.
    let bnl = [28.53, 56.77, 81.50, 141.7, 162.8];
    let epipe = [28.53, 55.77, 141.7, 162.8];
    let caesar = [28.539, 55.848, 141.958, 162.994];
    for (i, &pub_f) in bnl.iter().enumerate() {
        check(&format!("mode {} vs BNL Table 2-5 [Hz]", i + 1), hz[i], pub_f, TOL_FREQ);
    }
    for &pub_f in epipe.iter() {
        let ours = hz
            .iter()
            .copied()
            .min_by(|a, b| (a - pub_f).abs().partial_cmp(&(b - pub_f).abs()).unwrap())
            .unwrap();
        check(&format!("nearest mode vs EPIPE {pub_f} [Hz]"), ours, pub_f, TOL_FREQ);
    }
    for &pub_f in caesar.iter() {
        let ours = hz
            .iter()
            .copied()
            .min_by(|a, b| (a - pub_f).abs().partial_cmp(&(b - pub_f).abs()).unwrap())
            .unwrap();
        check(&format!("nearest mode vs CAESAR II {pub_f} [Hz]"), ours, pub_f, TOL_FREQ);
    }
}
