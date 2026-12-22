//! Static retry for the large translation penalty on coincident tee nodes.
//!
//! Use d = u_b - u_a as a coordinate. Two auxiliary translations +d and
//! -d coupled by K/4 store exactly (K/4)|2d|²/2 = K|u_b-u_a|²/2. The
//! original rotational spring stays at a,b. This avoids adding and then
//! subtracting K on the common translation, without grounding the joint,
//! changing its flexibility or changing the engine's acceptance thresholds.

use crate::compiler::TEE_TRANSLATION_KN_M as K;
use dedaliano_engine::solver::linear::solve_3d;
use dedaliano_engine::types::{
    AnalysisResults3D, Constraint, EqualDOFConstraint, LinearMPCConstraint, MPCTerm, SolverInput3D,
    SolverNode3D,
};

pub(crate) const NOTE: &str = "The original stiffness matrix was ill-conditioned. Recovered with relative tee translations at unchanged stiffness. No accuracy certificate for this retry.";

pub(crate) fn retry(input: &SolverInput3D, error: String) -> Result<AnalysisResults3D, String> {
    if !error.contains("scaled condition number ") || !input.constraints.is_empty() {
        return Err(error);
    }
    // Keep the original failure if this model is ineligible or the retry
    // also fails. In particular, do not report auxiliary IDs as pipe nodes.
    relative_solve(input).ok_or(error)
}

fn relative_solve(input: &SolverInput3D) -> Option<AnalysisResults3D> {
    let mut joints: Vec<_> = input
        .connectors
        .iter()
        .filter(|(_, c)| c.k_axial == K && c.k_shear == K && c.k_shear_z == K)
        .collect();
    if joints.is_empty() || !input.constraints.is_empty() {
        return None;
    }
    joints.sort_by_key(|(_, c)| c.id);
    let mut model = input.clone();
    let first = input.nodes.values().map(|n| n.id).max()?.checked_add(1)?;
    let mut next = first;
    let mut cid = input
        .connectors
        .values()
        .map(|c| c.id)
        .chain(input.elements.values().map(|e| e.id))
        .max()?;
    let mut pairs = Vec::new();
    for (key, c) in joints {
        let (a, b) = (c.node_i, c.node_j);
        let at = input.nodes.get(&a.to_string())?;
        let end = input.nodes.get(&b.to_string())?;
        if [at.x, at.y, at.z] != [end.x, end.y, end.z] || a == b {
            return None;
        }
        let d = next;
        next = next.checked_add(2)?;
        let opposite = d + 1;
        pairs.push((a, b, d, opposite));
        for id in [d, opposite] {
            model
                .nodes
                .insert(id.to_string(), SolverNode3D { id, ..at.clone() });
            // Remove the auxiliary nodes' unused rotations.
            model
                .constraints
                .push(Constraint::EqualDOF(EqualDOFConstraint {
                    master_node: a,
                    slave_node: id,
                    dofs: vec![3, 4, 5],
                }));
        }
        for dof in 0..3 {
            let term = |node_id, coefficient| MPCTerm {
                node_id,
                dof,
                coefficient,
            };
            for terms in [
                vec![term(d, 1.), term(opposite, 1.)],
                vec![term(a, 1.), term(d, 1.), term(b, -1.)],
            ] {
                model
                    .constraints
                    .push(Constraint::LinearMPC(LinearMPCConstraint { terms }));
            }
        }
        let rot = model.connectors.get_mut(key)?;
        rot.k_axial = 0.;
        rot.k_shear = 0.;
        rot.k_shear_z = 0.;
        cid = cid.checked_add(1)?;
        let mut spring = c.clone();
        spring.id = cid;
        spring.node_i = opposite;
        spring.node_j = d;
        spring.k_axial = K / 4.;
        spring.k_shear = K / 4.;
        spring.k_shear_z = K / 4.;
        spring.k_bend_y = 0.;
        spring.k_bend_z = 0.;
        spring.k_moment = 0.;
        model.connectors.insert(cid.to_string(), spring);
    }
    let mut r = solve_3d(&model).ok()?;
    crate::tee_direction::check_balance(&r).ok()?;
    let at = |id| {
        r.displacements
            .iter()
            .find(|p| p.node_id == id)
            .map(|p| [p.ux, p.uy, p.uz])
    };
    for (a, b, d, opposite) in pairs {
        let (u, v, delta, neg) = (at(a)?, at(b)?, at(d)?, at(opposite)?);
        for i in 0..3 {
            let eps = 16. * f64::EPSILON * u[i].abs().max(v[i].abs()).max(delta[i].abs());
            if !((v[i] - u[i] - delta[i]).abs() <= eps && (neg[i] + delta[i]).abs() <= eps) {
                return None;
            }
        }
    }
    r.displacements.retain(|d| d.node_id < first);
    // The original model had no MPCs. Do not expose internal constraint
    // forces or extrema and run metadata from the auxiliary model.
    r.constraint_forces.clear();
    r.result_summary = None;
    r.solver_run_meta = None;
    Some(r)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{compiler::compile_network, StressOptions};

    #[test]
    fn relative_coordinates_match_direct_displacements_and_keep_only_physical_nodes() {
        let text = include_str!("../../../docs/examples/branch-conditioning.pcf")
            .replace("3000 ", "800 ")
            .replace("4000 ", "1200 ");
        let mut net = piping_interop::import_pcf(&text).unwrap().network;
        net.conditions[0].temperature_c = 90.;
        net.nodes
            .iter_mut()
            .find(|n| n.id == 40)
            .unwrap()
            .external_load_kn = Some([0.1, -0.2, 0.35, 0.12, 0.14, -0.15]);
        let c = compile_network(&net, &net.conditions[0], &StressOptions::default()).unwrap();
        for model in [&c.sus_input, &c.ope_input] {
            let direct = solve_3d(model).unwrap();
            let alt = relative_solve(model).unwrap();
            assert!(alt.constraint_forces.is_empty());
            assert_eq!(direct.displacements.len(), alt.displacements.len());
            for a in direct.displacements {
                let b = alt
                    .displacements
                    .iter()
                    .find(|r| r.node_id == a.node_id)
                    .unwrap();
                let va = [a.ux, a.uy, a.uz, a.rx, a.ry, a.rz];
                let vb = [b.ux, b.uy, b.uz, b.rx, b.ry, b.rz];
                for (x, y) in va.into_iter().zip(vb) {
                    assert!((x - y).abs() < 1e-8 + 1e-5 * x.abs(), "{x} vs {y}");
                }
            }
            assert_eq!(
                retry(model, "unrelated error".into()).unwrap_err(),
                "unrelated error"
            );
        }
    }
}
