//! Recognize the three free rotation ties made by compiler::principal_node.
//! Each maps an auxiliary rotation onto the real node's rotations. Neither
//! translations nor prescribed DOFs are eliminated by this transformation.
use dedaliano_engine::solver::dof::DofNumbering;
use dedaliano_engine::types::Constraint;
use std::collections::{BTreeMap, BTreeSet};

pub(super) type Rows = BTreeMap<usize, Vec<(usize, f64)>>;

pub(super) fn principal_rows(
    constraints: &[Constraint],
    dof: &DofNumbering,
    used: &[bool],
) -> Option<Rows> {
    let mut rows = Rows::new();
    let mut pairs = BTreeMap::new();
    let mut masters = BTreeSet::new();
    for c in constraints {
        let Constraint::LinearMPC(eq) = c else {
            continue;
        };
        let (slave, terms) = eq.terms.split_last()?;
        let master = terms.first()?.node_id;
        if slave.coefficient != -1. || !(3..6).contains(&slave.dof) || master == slave.node_id {
            return None;
        }
        let entry = pairs.entry(slave.node_id).or_insert((master, 0));
        if entry.0 != master {
            return None;
        }
        entry.1 += 1;
        masters.insert(master);
        let dependent = *dof.map.get(&(slave.node_id, slave.dof))?;
        if *used.get(dependent)? || rows.contains_key(&dependent) {
            return None;
        }
        let mut weights = Vec::new();
        let mut sq = 0.;
        for t in terms {
            if t.node_id != master
                || !(3..6).contains(&t.dof)
                || !t.coefficient.is_finite()
                || t.coefficient.abs() > 1.
            {
                return None;
            }
            let i = *dof.map.get(&(master, t.dof))?;
            if *used.get(i)? || weights.iter().any(|&(k, _)| k == i) {
                return None;
            }
            weights.push((i, t.coefficient));
            sq += t.coefficient * t.coefficient;
        }
        if (sq - 1.).abs() > 1e-10 {
            return None;
        }
        rows.insert(dependent, weights);
    }
    for (slave, (master, count)) in pairs {
        if count != 3 || masters.contains(&slave) {
            return None;
        }
        for axis in 0..3 {
            if !constraints.iter().any(|c| {
                matches!(c, Constraint::EqualDOF(t) if t.master_node == master
                    && t.slave_node == slave && t.dofs.contains(&axis))
            }) {
                return None;
            }
        }
        // Reject a skew or degenerate basis even if each row is normalized.
        for i in 3..6 {
            let a = rows.get(dof.map.get(&(slave, i))?)?;
            for j in i + 1..6 {
                let b = rows.get(dof.map.get(&(slave, j))?)?;
                let dot: f64 = a
                    .iter()
                    .map(|(k, x)| x * b.iter().find(|(l, _)| k == l).map_or(0., |(_, v)| *v))
                    .sum();
                if dot.abs() > 1e-10 {
                    return None;
                }
            }
        }
    }
    Some(rows)
}
