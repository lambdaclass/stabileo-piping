//! Statics bound on the fixed-end forces the engine subtracts when it recovers member forces.
//!
//! The engine recovers `f = k·T·u − Σ fef` and subtracts each element load's fixed-end forces
//! in turn, so its rounding error grows with `Σ|fef|`, not with the final `|f|`: two loads
//! whose fixed-end forces nearly cancel leave a small `f` and an error of the size of the
//! loads. `widen_for_recovery` adds this bound to the magnitude it widens with.

use std::collections::HashMap;

use dedaliano_engine::types::{SolverInput3D, SolverLoad3D};

/// Per solver element, components `[n, vy, vz, t, my, mz]`: an upper bound, valid at either
/// end, on the sum over the element's loads of the magnitude of each load's fixed-end force.
///
/// From statics, independent of the load's position, coordinate system and the member's end
/// releases (which only redistribute a load between its ends):
/// * a distributed load of resultant `W ≤ L·max(‖q_i‖, ‖q_j‖)`, or a point load `W = ‖P‖`,
///   has end forces at most `W` and fixed-end moments at most `W·L/4` (the largest is the
///   point load at a third of a fixed–fixed span, `4/27·W·L`, or `0.19·W·L` propped);
/// * a thermal load has axial force `E·A·α·|ΔT|` and moments `E·I·α·|∇T|/h`; with a released
///   end the opposite moment can rise to 1.5 M, with shear at most `2·M/L`.
///
/// A thermal load whose element, material or section is missing gives `+∞`.
pub fn fixed_end_force_bounds(input: &SolverInput3D) -> HashMap<usize, [f64; 6]> {
    let mut out: HashMap<usize, [f64; 6]> = HashMap::new();
    let nodes: HashMap<usize, [f64; 3]> = input.nodes.values().map(|n| (n.id, [n.x, n.y, n.z])).collect();
    let elems: HashMap<usize, _> = input.elements.values().map(|e| (e.id, e)).collect();
    let length = |id: usize| -> Option<f64> {
        let e = elems.get(&id)?;
        let (a, b) = (nodes.get(&e.node_i)?, nodes.get(&e.node_j)?);
        Some((b[0] - a[0]).hypot(b[1] - a[1]).hypot(b[2] - a[2]))
    };
    let norm = |x: f64, y: f64, z: f64| x.hypot(y).hypot(z);
    for load in &input.loads {
        let (id, add): (usize, [f64; 6]) = match load {
            SolverLoad3D::Distributed(q) => {
                let l = length(q.element_id).unwrap_or(f64::INFINITY);
                let w = l * finite_max(norm(q.q_xi, q.q_yi, q.q_zi), norm(q.q_xj, q.q_yj, q.q_zj));
                (q.element_id, [w, w, w, 0.0, w * l / 4.0, w * l / 4.0])
            }
            SolverLoad3D::PointOnElement(p) => {
                let l = length(p.element_id).unwrap_or(f64::INFINITY);
                let w = norm(p.px, p.py, p.pz);
                (p.element_id, [w, w, w, 0.0, w * l / 4.0, w * l / 4.0])
            }
            SolverLoad3D::Thermal(t) => {
                let bound = (|| {
                    let e = elems.get(&t.element_id)?;
                    let mat = input.materials.values().find(|m| m.id == e.material_id)?;
                    let sec = input.sections.values().find(|s| s.id == e.section_id)?;
                    let l = length(t.element_id)?;
                    let ea = mat.e * 1000.0 * t.alpha().abs();
                    let my = thermal_moment(ea * sec.iy, t.dt_gradient_z, t.depth_z(sec.a, sec.iy));
                    let mz = thermal_moment(ea * sec.iz, t.dt_gradient_y, t.depth_y(sec.a, sec.iz));
                    let v = 2.0 * finite_max(my, mz) / l;
                    Some([ea * sec.a * t.dt_uniform.abs(), v, v, 0.0, 1.5 * my, 1.5 * mz])
                })();
                (t.element_id, bound.unwrap_or([f64::INFINITY; 6]))
            }
            // Nodal, bimoment, pressure and plate loads do not enter a frame member's
            // recovery (the engine indexes only distributed, point and thermal loads).
            _ => continue,
        };
        let acc = out.entry(id).or_insert([0.0; 6]);
        for (a, x) in acc.iter_mut().zip(add) {
            *a += if x.is_nan() || x < 0.0 { f64::INFINITY } else { x };
        }
    }
    out
}

fn finite_max(x: f64, y: f64) -> f64 {
    if x.is_finite() && y.is_finite() {
        x.max(y)
    } else {
        f64::INFINITY
    }
}

fn thermal_moment(eia: f64, dt: f64, depth: f64) -> f64 {
    if !depth.is_finite() || !dt.is_finite() || !eia.is_finite() {
        f64::INFINITY
    } else if depth > 1e-12 {
        (eia * dt / depth).abs()
    } else {
        0.0 // Same depth cutoff as fef_thermal_3d.
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thermal_gradient_release_and_invalid_inputs() {
        assert_eq!(1.5 * thermal_moment(20., -1., 0.2), 150.);
        assert_eq!(thermal_moment(1., 0., 0.), 0.);
        assert_eq!(thermal_moment(1., 1., -1.), 0.);
        assert!(thermal_moment(1., 1., f64::NAN).is_infinite());
        assert!(finite_max(f64::NAN, 10.).is_infinite());
    }
}
