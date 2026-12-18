//! Formal 2.2: the engine's member force recovery, exported for an exact check
//! (`PipingCertRecovery.lean`).
//!
//! For every frame member of a solved load case, this rebuilds the data the engine uses in
//! `compute_internal_forces_3d_with_loads` (standard 12-DOF branch): `K` (local stiffness),
//! `T` (rotation), `ũ` (12 global displacements), each load's fixed-end forces, through the
//! engine's own public element functions. Two checks tie them to the engine:
//!
//! 1. the real `compute_internal_forces_3d_with_loads`, run on the recorded displacements,
//!    returns the recorded forces bit for bit (so the forces Piping used are the engine's
//!    recovery from those displacements);
//! 2. a plain f64 replay `s ⊙ (K·(T·ũ) − Σ fef)` with the rebuilt data, in the engine's
//!    loop order, returns the same forces bit for bit (so the rebuilt data are, as far as an
//!    exact replay can tell, the data the engine used).
//!
//! The Lean checker then measures the recovery error exactly on these data.

use crate::lean_export::dy;
use dedaliano_engine::element::{
    adjust_fef_for_hinges_3d, axial_distributed_fef, compute_local_axes_3d, fef_distributed_3d,
    fef_point_load_with_axial_3d, fef_thermal_3d, frame_local_stiffness_3d, frame_transform_3d, Hinge3D,
};
use dedaliano_engine::solver::dof::DofNumbering;
use dedaliano_engine::solver::linear::compute_internal_forces_3d_with_loads;
use dedaliano_engine::types::*;
use std::collections::HashMap;
use std::fmt::Write;

/// One member in one load case, as the Lean `RecBundle` takes it.
#[derive(Clone, Debug)]
pub struct RecData {
    pub elem: usize,
    pub k: Vec<f64>,
    pub t: Vec<f64>,
    pub u: [f64; 12],
    pub fefs: Vec<[f64; 12]>,
    /// the engine's forces, `ElementForces3D` order: n, vy, vz, mx, my, mz at the start, then the end
    pub f: [f64; 12],
    pub b0: [f64; 6],
    pub w: [f64; 6],
}

/// `ElementForces3D` sign of local row `i` (`n_start = −f₀`, `n_end = f₆`, ...).
pub fn sign(i: usize) -> f64 {
    if i == 0 || i >= 7 {
        -1.0
    } else {
        1.0
    }
}

pub fn forces12(f: &ElementForces3D) -> [f64; 12] {
    [
        f.n_start, f.vy_start, f.vz_start, f.mx_start, f.my_start, f.mz_start, f.n_end, f.vy_end, f.vz_end, f.mx_end,
        f.my_end, f.mz_end,
    ]
}

/// Copy of the engine's `timoshenko_phi_3d` (crate-private there; the replay check covers it).
fn timoshenko_phi_3d(sec: &SolverSection3D, e: f64, g: f64, l: f64) -> (f64, f64) {
    let l2 = l * l;
    (
        sec.as_y.map(|ay| 12.0 * e * sec.iy / (g * ay * l2)).unwrap_or(0.0),
        sec.as_z.map(|az| 12.0 * e * sec.iz / (g * az * l2)).unwrap_or(0.0),
    )
}

/// Why a member was not exported.
#[derive(Debug, Default)]
pub struct Skipped {
    pub not_frame: usize,
    pub partial_or_mapped_load: usize,
    pub rigid: usize,
    pub no_bound: usize,
}

/// The global displacement vector of `input`'s DOF numbering, from per-node values.
pub fn displacement_vector(input: &SolverInput3D, disp: &[(usize, [f64; 6])]) -> (DofNumbering, Vec<f64>) {
    let dof = DofNumbering::build_3d(input);
    assert_eq!(dof.dofs_per_node, 6, "warping models are not covered");
    let mut u = vec![0.0; dof.n_total];
    for (node, d) in disp {
        for (i, v) in d.iter().enumerate() {
            if let Some(g) = dof.global_dof(*node, i) {
                u[g] = *v;
            }
        }
    }
    (dof, u)
}

/// Rebuilds and checks every exportable member. `recorded`: the forces to compare with
/// (by element id); `b0`, `w`: bounds by element id; `rigid`: element ids to leave out.
/// Panics if the engine or the replay disagrees with the recorded forces.
pub fn extract(
    input: &SolverInput3D,
    disp: &[(usize, [f64; 6])],
    recorded: &HashMap<usize, [f64; 12]>,
    b0: &HashMap<usize, [f64; 6]>,
    w: &HashMap<usize, [f64; 6]>,
    rigid: &[usize],
) -> (Vec<RecData>, Skipped) {
    let (dof, u) = displacement_vector(input, disp);
    let engine = compute_internal_forces_3d_with_loads(input, &input.loads, &dof, &u);
    for f in &engine {
        let rec = recorded.get(&f.element_id).unwrap_or_else(|| panic!("element {} not recorded", f.element_id));
        let mine = forces12(f);
        for i in 0..12 {
            assert_eq!(
                mine[i].to_bits(),
                rec[i].to_bits(),
                "element {}: the engine's recovery from the recorded displacements differs from the recorded force {i}",
                f.element_id
            );
        }
    }
    let nodes: HashMap<usize, &SolverNode3D> = input.nodes.values().map(|n| (n.id, n)).collect();
    let mats: HashMap<usize, &SolverMaterial> = input.materials.values().map(|m| (m.id, m)).collect();
    let secs: HashMap<usize, &SolverSection3D> = input.sections.values().map(|s| (s.id, s)).collect();
    let left_hand = input.left_hand.unwrap_or(false);
    let mut out = Vec::new();
    let mut skipped = Skipped::default();
    let mut ids: Vec<usize> = input.elements.values().map(|e| e.id).collect();
    ids.sort();
    for id in ids {
        let elem = input.elements.values().find(|e| e.id == id).unwrap();
        if rigid.contains(&id) {
            skipped.rigid += 1;
            continue;
        }
        let (Some(bb0), Some(ww)) = (b0.get(&id), w.get(&id)) else {
            skipped.no_bound += 1;
            continue;
        };
        let sec = secs[&elem.section_id];
        if elem.elem_type == "truss" || elem.elem_type == "cable" || sec.cw.is_some_and(|cw| cw > 0.0) {
            skipped.not_frame += 1;
            continue;
        }
        let loads: Vec<&SolverLoad3D> = input
            .loads
            .iter()
            .filter(|l| match l {
                SolverLoad3D::Distributed(d) => d.element_id == id,
                SolverLoad3D::PointOnElement(p) => p.element_id == id,
                SolverLoad3D::Thermal(t) => t.element_id == id,
                _ => false,
            })
            .collect();
        // Only full-span distributed loads (`a`, `b` absent), which the engine's canonical
        // load mapping (`member_loads::space`) leaves unchanged.
        if loads.iter().any(|l| matches!(l, SolverLoad3D::Distributed(d) if d.a.is_some() || d.b.is_some())) {
            skipped.partial_or_mapped_load += 1;
            continue;
        }
        let (ni, nj) = (nodes[&elem.node_i], nodes[&elem.node_j]);
        let mat = mats[&elem.material_id];
        let (dx, dy_, dz) = (nj.x - ni.x, nj.y - ni.y, nj.z - ni.z);
        let l = (dx * dx + dy_ * dy_ + dz * dz).sqrt();
        let e = mat.e * 1000.0;
        let g = e / (2.0 * (1.0 + mat.nu));
        let hinge = Hinge3D::from_elem(elem);
        let (ex, ey, ez) = compute_local_axes_3d(
            ni.x,
            ni.y,
            ni.z,
            nj.x,
            nj.y,
            nj.z,
            elem.local_yx,
            elem.local_yy,
            elem.local_yz,
            elem.roll_angle,
            left_hand,
        );
        let (phi_y, phi_z) = timoshenko_phi_3d(sec, e, g, l);
        let t = frame_transform_3d(&ex, &ey, &ez);
        let k = frame_local_stiffness_3d(e, sec.a, sec.iy, sec.iz, sec.j, l, g, hinge, phi_y, phi_z);
        let ug: Vec<f64> = dof.element_dofs(elem.node_i, elem.node_j).iter().map(|&d| u[d]).collect();
        assert_eq!(ug.len(), 12);
        let mut fefs = Vec::new();
        for load in &loads {
            let mut fef = match load {
                SolverLoad3D::Distributed(dl) => {
                    let mut f = fef_distributed_3d(dl.q_yi, dl.q_yj, dl.q_zi, dl.q_zj, l, phi_y, phi_z);
                    let ax = axial_distributed_fef(dl.q_xi, dl.q_xj, 0.0, l, l);
                    f[0] = ax[0];
                    f[6] = ax[1];
                    f
                }
                SolverLoad3D::PointOnElement(pl) => {
                    fef_point_load_with_axial_3d(pl.px, pl.py, pl.pz, pl.a, l, phi_y, phi_z)
                }
                SolverLoad3D::Thermal(tl) => {
                    let hy = tl.depth_y(sec.a, sec.iz);
                    let hz = tl.depth_z(sec.a, sec.iy);
                    fef_thermal_3d(
                        e,
                        sec.a,
                        sec.iy,
                        sec.iz,
                        l,
                        tl.dt_uniform,
                        tl.dt_gradient_y,
                        tl.dt_gradient_z,
                        tl.alpha(),
                        hy,
                        hz,
                    )
                }
                _ => unreachable!(),
            };
            adjust_fef_for_hinges_3d(&mut fef, l, hinge, phi_y, phi_z);
            fefs.push(fef);
        }
        // Plain f64 replay in the engine's order.
        let mut ul = [0.0; 12];
        for i in 0..12 {
            let mut s = 0.0;
            for j in 0..12 {
                s += t[i * 12 + j] * ug[j];
            }
            ul[i] = s;
        }
        let mut fl = [0.0; 12];
        for i in 0..12 {
            for j in 0..12 {
                fl[i] += k[i * 12 + j] * ul[j];
            }
        }
        for fef in &fefs {
            for i in 0..12 {
                fl[i] -= fef[i];
            }
        }
        let rec = recorded[&id];
        for i in 0..12 {
            assert_eq!(
                (sign(i) * fl[i]).to_bits(),
                rec[i].to_bits(),
                "element {id}: the f64 replay with the rebuilt data differs from the engine at row {i}"
            );
        }
        let mut uu = [0.0; 12];
        uu.copy_from_slice(&ug);
        out.push(RecData { elem: id, k, t, u: uu, fefs, f: rec, b0: *bb0, w: *ww });
    }
    (out, skipped)
}

/// Exact recovery error `|f̃ᵢ − sᵢ·(K·T·ũ − Σ fef)ᵢ|` in double-double, per row (for
/// reporting only; Lean decides the inequality exactly).
pub fn dd_errors(r: &RecData) -> [f64; 12] {
    fn two_sum(a: f64, b: f64) -> (f64, f64) {
        let s = a + b;
        let bb = s - a;
        (s, (a - (s - bb)) + (b - bb))
    }
    fn add(x: (f64, f64), y: (f64, f64)) -> (f64, f64) {
        let (s, e) = two_sum(x.0, y.0);
        two_sum(s, e + x.1 + y.1)
    }
    fn prod(a: f64, b: f64) -> (f64, f64) {
        let p = a * b;
        (p, a.mul_add(b, -p))
    }
    fn scale(a: f64, x: (f64, f64)) -> (f64, f64) {
        let (p, e) = prod(a, x.0);
        two_sum(p, e + a * x.1)
    }
    let mut ul = [(0.0, 0.0); 12];
    for (i, v) in ul.iter_mut().enumerate() {
        for j in 0..12 {
            *v = add(*v, prod(r.t[i * 12 + j], r.u[j]));
        }
    }
    let mut out = [0.0; 12];
    for i in 0..12 {
        let mut s = (0.0, 0.0);
        for j in 0..12 {
            s = add(s, scale(r.k[i * 12 + j], ul[j]));
        }
        for fef in &r.fefs {
            s = add(s, (-fef[i], 0.0));
        }
        let ex = (sign(i) * s.0, sign(i) * s.1);
        let d = add(ex, (-r.f[i], 0.0));
        out[i] = (d.0 + d.1).abs();
    }
    out
}

fn q(x: f64) -> String {
    if x == 0.0 {
        "0".into()
    } else {
        format!("({})", dy(x))
    }
}
fn vec_lean(v: &[f64]) -> String {
    format!("![{}]", v.iter().map(|&x| q(x)).collect::<Vec<_>>().join(", "))
}
fn mat_lean(m: &[f64]) -> String {
    let rows: Vec<String> = (0..12).map(|i| vec_lean(&m[i * 12..i * 12 + 12])).collect();
    format!("![\n    {}]", rows.join(",\n    "))
}

/// Writes the matrices once per distinct value (`K` and `T` are shared across load cases).
#[derive(Default)]
pub struct MatPool {
    names: HashMap<Vec<u64>, String>,
    pub defs: String,
}

impl MatPool {
    pub fn name(&mut self, prefix: &str, m: &[f64]) -> String {
        let key: Vec<u64> = m.iter().map(|x| x.to_bits()).collect();
        if let Some(n) = self.names.get(&key) {
            return n.clone();
        }
        let n = format!("{prefix}_m{}", self.names.len());
        writeln!(self.defs, "def {n} : Fin 12 → Fin 12 → ℚ := {}\n", mat_lean(m)).unwrap();
        self.names.insert(key, n.clone());
        n
    }
}

/// A `RecBundle` literal: `⟨elem, K, T, u, fef, f, b0, w⟩`.
pub fn rec_lean(pool: &mut MatPool, prefix: &str, r: &RecData) -> String {
    let kn = pool.name(prefix, &r.k);
    let tn = pool.name(prefix, &r.t);
    let fefs: Vec<String> = r.fefs.iter().map(|f| vec_lean(f)).collect();
    format!(
        "⟨{}, {kn}, {tn},\n    {},\n    [{}],\n    {},\n    {},\n    {}⟩",
        r.elem,
        vec_lean(&r.u),
        fefs.join(",\n      "),
        vec_lean(&r.f),
        vec_lean(&r.b0),
        vec_lean(&r.w)
    )
}
