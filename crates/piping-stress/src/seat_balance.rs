//! Supplemental diagnostic for a refused installed weight case. Seek a
//! virtual rigid displacement on which the applied loads do positive work,
//! bilateral supports do zero work, and every one-way seat moves up or
//! stays put. Then no set of compressive seat reactions can give equilibrium
//! without friction. Failure to find a witness has no acceptance meaning.

use crate::compiler::CompiledModel;
use dedaliano_engine::solver::{assembly::assemble_load_vector_3d_sparse, dof::DofNumbering};
type Row = [f64; 6];

fn dot(a: Row, b: Row) -> f64 {
    (0..6).map(|i| a[i] * b[i]).sum()
}
fn orthogonal(mut v: Row, basis: &[Row]) -> Option<Row> {
    for _ in 0..2 {
        for &q in basis {
            let d = dot(q, v);
            for i in 0..6 {
                v[i] -= d * q[i];
            }
        }
    }
    let length = dot(v, v).sqrt();
    (length > 1e-9 && length.is_finite()).then(|| v.map(|x| x / length))
}

// Extreme directions in six dimensions have five independent equalities.
// Cap enumeration for large models. Check every candidate against the
// original rows, including linearly dependent ones.
fn witness(
    basis: &mut Vec<Row>,
    fixed: &[Row],
    seats: &[(usize, Row)],
    start: usize,
    load: Row,
    budget: &mut usize,
) -> Option<Row> {
    if basis.len() == 5 {
        let q = orthogonal(load, basis)?;
        return (dot(q, load) > 1e-7
            && fixed.iter().all(|&v| dot(v, q).abs() < 1e-11)
            && seats.iter().all(|&(_, v)| dot(v, q) >= -1e-11)
            && seats.iter().any(|&(_, v)| dot(v, q) > 1e-7))
        .then_some(q);
    }
    for (i, &(_, v)) in seats.iter().enumerate().skip(start) {
        *budget = budget.checked_sub(1)?;
        if let Some(b) = orthogonal(v, basis) {
            basis.push(b);
            let found = witness(basis, fixed, seats, i + 1, load, budget);
            basis.pop();
            if found.is_some() {
                return found;
            }
        }
    }
    None
}

pub(crate) fn explain(c: &CompiledModel, error: String) -> String {
    if !error.contains("mechanism") {
        return error;
    }
    let Some(ids) = lift(c) else { return error };
    format!("{error} Independent frictionless SUS check: no compression-only equilibrium. A rigid motion lifts {ids} while the applied loads do positive work. Check restraint directions, missing tie-ins and actual hold-downs.")
}

fn lift(c: &CompiledModel) -> Option<String> {
    let input = &c.sus_input;
    if c.vertical_bearings.is_empty()
        || input
            .supports
            .values()
            .any(|s| s.is_inclined.unwrap_or(false))
    {
        return None;
    }
    let mut nodes: Vec<_> = input.nodes.values().collect();
    nodes.sort_by_key(|n| n.id);
    let origin = nodes.first()?;
    let offset = |n: &dedaliano_engine::types::SolverNode3D| {
        [n.x - origin.x, n.y - origin.y, n.z - origin.z]
    };
    let span = nodes
        .iter()
        .map(|n| {
            let [x, y, z] = offset(n);
            x.hypot(y).hypot(z)
        })
        .fold(0., f64::max);
    if !span.is_finite() || span < 1e-8 {
        return None;
    }
    let row = |id: usize, [a, b, c]: [f64; 3]| {
        let [x, y, z] = offset(input.nodes.get(&id.to_string())?).map(|v| v / span);
        Some([a, b, c, y * c - z * b, z * a - x * c, x * b - y * a])
    };
    let mut fixed = Vec::new();
    let mut seats = Vec::new();
    for s in input.supports.values() {
        if c.ground_to_pipe.contains_key(&s.node_id) {
            continue;
        }
        let held = [s.rx, s.ry, s.rz, s.rrx, s.rry, s.rrz];
        let springs = [s.kx, s.ky, s.kz, s.krx, s.kry, s.krz];
        for i in 0..6 {
            if held[i] || springs[i].is_some_and(|v| v > 0.) {
                let mut axis = [0.; 6];
                axis[i] = 1.;
                fixed.push(if i < 3 {
                    row(s.node_id, [axis[0], axis[1], axis[2]])?
                } else {
                    axis
                });
            }
        }
    }
    for g in &c.gap_elements {
        let normal = g.normal();
        let r = row(g.node_j, normal)?;
        if normal == [0., 0., 1.] && c.vertical_bearings.contains(&g.node_j) {
            seats.push((g.node_j, r));
        } else {
            fixed.push(r);
        } // Relax every other normal to bilateral.
    }
    fixed.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    seats.sort_by_key(|s| s.0);
    let mut basis = Vec::new();
    for &r in &fixed {
        if let Some(q) = orthogonal(r, &basis) {
            basis.push(q);
        }
        if basis.len() == 6 {
            return None;
        }
    }
    let dofs = DofNumbering::build_3d(input);
    let forces = assemble_load_vector_3d_sparse(input, &input.loads, &dofs, &[]);
    let mut load = [0.; 6];
    let mut scale = 0.;
    for n in nodes {
        let f = |i| forces.get(*dofs.map.get(&(n.id, i))?).copied();
        let mut v = row(n.id, [f(0)?, f(1)?, f(2)?])?;
        for i in 3..6 {
            v[i] += f(i)? / span;
        }
        for i in 0..6 {
            load[i] += v[i];
            scale += v[i].abs();
        }
    }
    if !scale.is_finite() || scale < 1e-10 {
        return None;
    }
    let q = witness(
        &mut basis,
        &fixed,
        &seats,
        0,
        load.map(|v| v / scale),
        &mut 4096,
    )?;
    Some(
        seats
            .iter()
            .filter(|(_, r)| dot(*r, q) > 1e-7)
            .map(|(id, _)| format!("N{id}"))
            .collect::<Vec<_>>()
            .join(", "),
    )
}
