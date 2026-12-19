//! `RECOVERY_ROUNDING` experiment against the real engine code.
//!
//! Piping widens every certified member-force bound by
//! `64·ε·(‖row(k)‖·‖u_e‖ + max(|f_start|, |f_end|))` (check.rs `widen_for_recovery`) to cover
//! the f64 rounding of the engine's force recovery `f = k·T·u − Σ fef`. Here the f64 result
//! comes from the real `dedaliano_engine::solver::linear::compute_internal_forces_3d_with_loads`
//! (pinned revision), and the reference is the same expression evaluated in double-double
//! arithmetic (error ≈ 2⁻¹⁰⁶ relative to the sum of |terms|) from the same f64 data `k`, `T`,
//! `u`, `fef`. A plain-f64 replay of the engine's loops must match the engine bit for bit,
//! which checks that the reference evaluates the same expression with the same data.

use dedaliano_engine::certify::forces::force_bounds_3d;
use dedaliano_engine::element::{
    adjust_fef_for_hinges_3d, axial_distributed_fef, compute_local_axes_3d, fef_distributed_3d, fef_thermal_3d,
    frame_local_stiffness_3d, frame_transform_3d, Hinge3D,
};
use dedaliano_engine::solver::dof::DofNumbering;
use dedaliano_engine::solver::linear::compute_internal_forces_3d_with_loads;
use dedaliano_engine::types::*;
use std::collections::HashMap;

// VERBATIM check.rs const RECOVERY_ROUNDING
pub const RECOVERY_ROUNDING: f64 = 64.0 * f64::EPSILON;
// END VERBATIM

/// Double-double: `hi + lo` with `|lo| ≤ ulp(hi)/2`.
#[derive(Clone, Copy, Debug, Default)]
struct DD {
    hi: f64,
    lo: f64,
}
fn two_sum(a: f64, b: f64) -> (f64, f64) {
    let s = a + b;
    let bb = s - a;
    (s, (a - (s - bb)) + (b - bb))
}
fn two_prod(a: f64, b: f64) -> (f64, f64) {
    let p = a * b;
    (p, a.mul_add(b, -p))
}
impl DD {
    fn add_f(self, x: f64) -> DD {
        let (s, e) = two_sum(self.hi, x);
        let (hi, lo) = two_sum(s, e + self.lo);
        DD { hi, lo }
    }
    fn add(self, o: DD) -> DD {
        let (s, e) = two_sum(self.hi, o.hi);
        let (hi, lo) = two_sum(s, e + self.lo + o.lo);
        DD { hi, lo }
    }
    /// `a · self` for an f64 `a`.
    fn scale(self, a: f64) -> DD {
        let (p, e) = two_prod(a, self.hi);
        let (hi, lo) = two_sum(p, e + a * self.lo);
        DD { hi, lo }
    }
    fn prod(a: f64, b: f64) -> DD {
        let (hi, lo) = two_prod(a, b);
        DD { hi, lo }
    }
    fn val(self) -> f64 {
        self.hi + self.lo
    }
}

#[derive(Clone)]
pub struct Elem {
    pub xj: [f64; 3],
    pub e_mpa: f64,
    pub nu: f64,
    pub a: f64,
    pub iy: f64,
    pub iz: f64,
    pub j: f64,
    /// distributed loads `(q_x, q_y, q_z)` local, full span, uniform
    pub dist: Vec<[f64; 3]>,
    /// thermal loads `(alpha, dt_uniform)`
    pub thermal: Vec<(f64, f64)>,
    /// 12 global displacements (node i then node j, 6 each)
    pub u: [f64; 12],
}

pub fn input_of(el: &Elem) -> SolverInput3D {
    let mut nodes = HashMap::new();
    nodes.insert("1".into(), SolverNode3D { id: 1, x: 0.0, y: 0.0, z: 0.0 });
    nodes.insert("2".into(), SolverNode3D { id: 2, x: el.xj[0], y: el.xj[1], z: el.xj[2] });
    let mut materials = HashMap::new();
    materials.insert("1".into(), SolverMaterial { id: 1, e: el.e_mpa, nu: el.nu });
    let mut sections = HashMap::new();
    sections.insert(
        "1".into(),
        SolverSection3D {
            id: 1,
            name: None,
            a: el.a,
            iy: el.iy,
            iz: el.iz,
            j: el.j,
            cw: None,
            as_y: None,
            as_z: None,
            shear_center_y: None,
            shear_center_z: None,
        },
    );
    let mut elements = HashMap::new();
    elements.insert(
        "1".into(),
        SolverElement3D {
            id: 1,
            elem_type: "frame".into(),
            node_i: 1,
            node_j: 2,
            material_id: 1,
            section_id: 1,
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
        },
    );
    let mut loads = Vec::new();
    for q in &el.dist {
        loads.push(SolverLoad3D::Distributed(SolverDistributedLoad3D {
            element_id: 1,
            q_xi: q[0],
            q_xj: q[0],
            q_yi: q[1],
            q_yj: q[1],
            q_zi: q[2],
            q_zj: q[2],
            a: None,
            b: None,
        }));
    }
    for &(alpha, dt) in &el.thermal {
        loads.push(SolverLoad3D::Thermal(SolverThermalLoad3D {
            element_id: 1,
            dt_uniform: dt,
            dt_gradient_y: 0.0,
            dt_gradient_z: 0.0,
            alpha: Some(alpha),
            depth_y: None,
            depth_z: None,
        }));
    }
    SolverInput3D {
        nodes,
        materials,
        sections,
        elements,
        supports: HashMap::new(),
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
        masses: Default::default(),
    }
}

/// Per component (n, vy, vz, t, my, mz) and end: `|f_engine − f_exact| / allowance`.
pub struct RecoveryResult {
    /// worst err / allowance with the pre-2.1 allowance `γ·(‖row‖·‖u‖ + max|f|)`
    pub worst: f64,
    pub worst_component: &'static str,
    pub err: f64,
    pub allowance: f64,
    /// worst err / allowance with the current allowance, which adds the real
    /// `piping_stress::recovery_bound::fixed_end_force_bounds`
    pub worst_new: f64,
    pub allowance_new: f64,
}

pub fn run(el: &Elem) -> RecoveryResult {
    let input = input_of(el);
    let dof = DofNumbering::build_3d(&input);
    assert_eq!(dof.dofs_per_node, 6);
    let mut u = vec![0.0; dof.n_total];
    for (k, node) in [1usize, 2].iter().enumerate() {
        for i in 0..6 {
            if let Some(d) = dof.global_dof(*node, i) {
                u[d] = el.u[6 * k + i];
            }
        }
    }
    let engine = compute_internal_forces_3d_with_loads(&input, &input.loads, &dof, &u);
    let f = &engine[0];

    // Same data as the engine builds.
    let (dx, dy, dz) = (el.xj[0], el.xj[1], el.xj[2]);
    let l = (dx * dx + dy * dy + dz * dz).sqrt();
    let e = el.e_mpa * 1000.0;
    let g = e / (2.0 * (1.0 + el.nu));
    let elem = input.elements.values().next().unwrap();
    let sec = input.sections.values().next().unwrap();
    let hinge = Hinge3D::from_elem(elem);
    let (ex, ey, ez) = compute_local_axes_3d(0.0, 0.0, 0.0, dx, dy, dz, None, None, None, None, false);
    let t = frame_transform_3d(&ex, &ey, &ez);
    let k = frame_local_stiffness_3d(e, el.a, el.iy, el.iz, el.j, l, g, hinge, 0.0, 0.0);
    let ug: Vec<f64> = dof.element_dofs(1, 2).iter().map(|&d| u[d]).collect();
    let mut fefs: Vec<[f64; 12]> = Vec::new();
    for load in &input.loads {
        match load {
            SolverLoad3D::Distributed(dl) => {
                let mut fef = fef_distributed_3d(dl.q_yi, dl.q_yj, dl.q_zi, dl.q_zj, l, 0.0, 0.0);
                let ax = axial_distributed_fef(dl.q_xi, dl.q_xj, 0.0, l, l);
                fef[0] = ax[0];
                fef[6] = ax[1];
                adjust_fef_for_hinges_3d(&mut fef, l, Hinge3D::from_elem(elem), 0.0, 0.0);
                fefs.push(fef);
            }
            SolverLoad3D::Thermal(tl) => {
                let hy = tl.depth_y(sec.a, sec.iz);
                let hz = tl.depth_z(sec.a, sec.iy);
                let mut fef = fef_thermal_3d(e, sec.a, sec.iy, sec.iz, l, tl.dt_uniform, 0.0, 0.0, tl.alpha(), hy, hz);
                adjust_fef_for_hinges_3d(&mut fef, l, Hinge3D::from_elem(elem), 0.0, 0.0);
                fefs.push(fef);
            }
            _ => unreachable!(),
        }
    }

    // Plain f64 replay of the engine's loops (must be bitwise equal to the engine).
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
    // Double-double reference from the same data.
    let mut uld = [DD::default(); 12];
    for i in 0..12 {
        let mut s = DD::default();
        for j in 0..12 {
            s = s.add(DD::prod(t[i * 12 + j], ug[j]));
        }
        uld[i] = s;
    }
    let mut fd = [DD::default(); 12];
    for i in 0..12 {
        let mut s = DD::default();
        for j in 0..12 {
            s = s.add(uld[j].scale(k[i * 12 + j]));
        }
        for fef in &fefs {
            s = s.add_f(-fef[i]);
        }
        fd[i] = s;
    }
    let sign = |i: usize| -> f64 {
        // n_start = −f[0], n_end = f[6]; others: start = f[i], end = −f[i+6]
        match i {
            0 => -1.0,
            6 => 1.0,
            1..=5 => 1.0,
            _ => -1.0,
        }
    };
    let eng = [
        f.n_start, f.vy_start, f.vz_start, f.mx_start, f.my_start, f.mz_start, f.n_end, f.vy_end, f.vz_end, f.mx_end,
        f.my_end, f.mz_end,
    ];
    for i in 0..12 {
        assert_eq!(
            (sign(i) * fl[i]).to_bits(),
            eng[i].to_bits(),
            "f64 replay differs from the engine at dof {i}: the reference would not be the engine's expression"
        );
    }
    let u1 = force_bounds_3d(&input, 1.0).into_iter().next().unwrap();
    let ue = {
        let sq = |s: &[f64]| s.iter().map(|x| x * x).sum::<f64>();
        (sq(&el.u[0..6]) + sq(&el.u[6..12])).sqrt()
    };
    let rows = [("n", u1.n), ("vy", u1.vy), ("vz", u1.vz), ("t", u1.t), ("my", u1.my), ("mz", u1.mz)];
    let mut res = RecoveryResult { worst: 0.0, worst_component: "", err: 0.0, allowance: 0.0, worst_new: 0.0, allowance_new: 0.0 };
    let q = piping_stress::recovery_bound::fixed_end_force_bounds(&input).get(&1).copied().unwrap_or([0.0; 6]);
    for (c, (name, row)) in rows.iter().enumerate() {
        let (s, en) = (eng[c], eng[c + 6]);
        let allowance = RECOVERY_ROUNDING * (row * ue + s.abs().max(en.abs()));
        let allowance_new = RECOVERY_ROUNDING * (row * ue + s.abs().max(en.abs()) + q[c]);
        for (i, val) in [(c, s), (c + 6, en)] {
            let exact = DD { hi: sign(i) * fd[i].hi, lo: sign(i) * fd[i].lo };
            // |val − exact| in double-double, then rounded
            let err = exact.add_f(-val).val().abs();
            let ratio = if allowance > 0.0 { err / allowance } else if err > 0.0 { f64::INFINITY } else { 0.0 };
            let ratio_new =
                if allowance_new > 0.0 { err / allowance_new } else if err > 0.0 { f64::INFINITY } else { 0.0 };
            if ratio > res.worst {
                res = RecoveryResult { worst: ratio, worst_component: name, err, allowance, ..res };
            }
            if ratio_new > res.worst_new {
                res.worst_new = ratio_new;
                res.allowance_new = allowance_new;
            }
        }
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;
    use piping_stress::recovery_bound::fixed_end_force_bounds;

    #[test]
    fn thermal_release_bounds_cover_engine_reactions_in_both_planes() {
        let mut input = input_of(&Elem {
            xj: [2., 0., 0.], e_mpa: 200_000., nu: 0.3, a: 0.01,
            iy: 1e-4, iz: 1e-4, j: 2e-4, dist: vec![], thermal: vec![(1e-5, 0.)], u: [0.; 12],
        });
        let SolverLoad3D::Thermal(t) = &mut input.loads[0] else { unreachable!() };
        t.dt_gradient_y = 100.;
        t.dt_gradient_z = -100.;
        t.depth_y = Some(0.2);
        t.depth_z = Some(0.2);
        for (start, end) in [(false, false), (true, false), (false, true), (true, true)] {
            let elem = input.elements.get_mut("1").unwrap();
            elem.release_my_start = start;
            elem.release_mz_start = start;
            elem.release_my_end = end;
            elem.release_mz_end = end;
            let (dof, u) = crate::recovery_model::displacement_vector(&input, &[(1, [0.; 6]), (2, [0.; 6])]);
            let forces = compute_internal_forces_3d_with_loads(&input, &input.loads, &dof, &u);
            let row = crate::recovery_model::forces12(&forces[0]);
            let bounds = fixed_end_force_bounds(&input)[&1];
            for i in 0..12 {
                assert!(row[i].abs() <= bounds[i % 6] + 1e-12, "{start}/{end} row {i}");
            }
            if start != end {
                for i in [4, 5] {
                    assert!((row[i].abs().max(row[i + 6].abs()) - 150.).abs() < 1e-10);
                }
            }
        }
    }
}
