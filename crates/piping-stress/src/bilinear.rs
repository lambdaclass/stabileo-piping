//! Grounded two-slope stops. Static reviews start at zero, load paths carry
//! a slider reference between fully equilibrated steps.
pub mod history;

use crate::support_contact::{solve_contact_step_where, ContactInput3D, ContactResult3D};
use dedaliano_engine::types::{
    AnalysisResults3D, Reaction3D, SolverInput3D, SolverLoad3D, SolverNodalLoad3D, SolverSupport3D,
};
use piping_ir::{NodeId, PipingNetwork, SupportKind};
use std::collections::BTreeSet;

// The same relative band guards both tangent changes and threshold reporting.
pub(crate) const YIELD_TOL: f64 = 1e-8;

pub const LIMITATION: &str = "Bilinear static review only. Each load state uses a symmetric backbone with small displacements. Unloading history and large rotations are excluded. No sign-off.";

#[derive(Clone)]
pub(crate) struct Stop {
    pub(crate) node: NodeId,
    pub(crate) dof: usize,
    fy: f64,
    k1: Option<f64>,
    k2: f64,
    // Zero for a perfectly held axis up to Fy.
    knee: f64,
}

pub(crate) fn axis(s: &mut SolverSupport3D, d: usize) -> (&mut bool, &mut Option<f64>, &mut Option<f64>) {
    match d {
        0 => (&mut s.rx, &mut s.kx, &mut s.dx),
        1 => (&mut s.ry, &mut s.ky, &mut s.dy),
        2 => (&mut s.rz, &mut s.kz, &mut s.dz),
        3 => (&mut s.rrx, &mut s.krx, &mut s.drx),
        4 => (&mut s.rry, &mut s.kry, &mut s.dry),
        5 => (&mut s.rrz, &mut s.krz, &mut s.drz),
        _ => unreachable!("validated DOF"),
    }
}

fn reaction(r: &mut Reaction3D, dof: usize) -> &mut f64 {
    [
        &mut r.fx, &mut r.fy, &mut r.fz, &mut r.mx, &mut r.my, &mut r.mz,
    ][dof]
}

fn stops(net: &PipingNetwork, input: &mut ContactInput3D) -> Result<Vec<Stop>, String> {
    frame_stops(net, &mut input.solver)
}

pub(crate) fn frame_stops(
    net: &PipingNetwork,
    input: &mut SolverInput3D,
) -> Result<Vec<Stop>, String> {
    let mut stops = Vec::new();
    for (&node, specs) in &net.stress_data.bilinear_stops {
        let mut seen = [false; 6];
        for spec in specs {
            let dof = spec.dof;
            let err = |why: &str| format!("Bilinear stop N{node}, DOF {dof}: {why}");
            if dof >= 6 || seen[dof] {
                return Err(err("invalid or duplicate axis"));
            }
            seen[dof] = true;
            let fy = spec
                .yield_load
                .filter(|v| v.is_finite() && *v > 0.0)
                .ok_or_else(|| err("a positive yield load is required"))?;
            let k2 = spec.second_stiffness;
            let n = net
                .nodes
                .iter()
                .find(|n| n.id == node)
                .ok_or_else(|| err("missing node"))?;
            if !matches!(n.support, SupportKind::Flexible { .. })
                || (dof < 3
                    && net
                        .stress_data
                        .one_way_dofs
                        .get(&node)
                        .is_some_and(|a| a[dof] != 0))
            {
                return Err(err("requires a grounded, double-acting flexible support without imposed motion on this axis"));
            }
            let mut supports = input
                .supports
                .values_mut()
                .filter(|s| s.node_id == node);
            let s = supports.next().ok_or_else(|| err("missing support"))?;
            if supports.next().is_some() || s.is_inclined == Some(true) {
                return Err(err("ambiguous support axes"));
            }
            let (fixed, spring, imposed) = axis(s, dof);
            if imposed.is_some() {
                return Err(err("prescribed axis"));
            }
            let k1 = if *fixed
                && net
                    .stress_data
                    .fixed_dofs
                    .get(&node)
                    .is_some_and(|a| a[dof])
            {
                None
            } else {
                let k1 = spring
                    .filter(|v| !*fixed && v.is_finite() && *v > 0.0)
                    .ok_or_else(|| err("missing initial stiffness"))?;
                if k2 > k1 {
                    return Err(err("second stiffness exceeds the initial stiffness"));
                }
                Some(k1)
            };
            let knee = k1.map_or(0., |k| fy / k);
            if (k1.is_some() && knee == 0.) || !knee.is_finite() || !k2.is_finite() || k2 < 0.0 {
                return Err(err("invalid displacement at yield or second stiffness"));
            }
            stops.push(Stop {
                node,
                dof,
                fy,
                k1,
                k2,
                knee,
            });
        }
    }
    Ok(stops)
}

impl Stop {
    // With the K2 tangent assembled, the remaining restoring load is constant.
    fn offset(&self, branch: i8) -> f64 {
        let limit = self.k1.map_or(self.fy, |k| (k - self.k2) * self.knee);
        -f64::from(branch) * limit
    }

    pub(crate) fn assemble(&self, input: &mut SolverInput3D, branch: i8, prior: f64) {
        if branch == 0 && prior == 0.0 {
            return;
        }
        let support = input
            .supports
            .values_mut()
            .find(|s| s.node_id == self.node)
            .unwrap();
        let (fixed, spring, imposed) = axis(support, self.dof);
        let mut load = [0.0; 6];
        load[self.dof] = if branch != 0 {
            *fixed = false;
            *spring = (self.k2 > 0.0).then_some(self.k2);
            self.offset(branch)
        } else if self.knee == 0.0 {
            *imposed = Some(prior);
            return;
        } else {
            (self.k1.unwrap() - self.k2) * prior
        };
        let [fx, fy, fz, mx, my, mz] = load;
        input
            .loads
            .push(SolverLoad3D::Nodal(SolverNodalLoad3D {
                node_id: self.node,
                fx,
                fy,
                fz,
                mx,
                my,
                mz,
                bw: None,
            }));
    }

    // A held axis is admissible by force. A released axis is admissible by
    // signed travel. In particular a solved reversal must be tested again.
    pub(crate) fn check(&self, results: &mut AnalysisResults3D, branch: i8, prior: f64) -> Result<i8, String> {
        let node = self.node;
        let error = || {
            format!(
                "Bilinear stop N{node}: missing or invalid response on DOF {}",
                self.dof
            )
        };
        let d = results
            .displacements
            .iter()
            .find(|d| d.node_id == node)
            .ok_or_else(error)?;
        let u = [d.ux, d.uy, d.uz, d.rx, d.ry, d.rz][self.dof];
        if !u.is_finite() {
            return Err(error());
        }
        let r = results.reactions.iter_mut().find(|r| r.node_id == node);
        // K2 in parallel with a slider of stiffness K1 - K2. The
        // slider alone is bounded by Q = Fy - K2 * knee.
        if branch == 0 && self.knee == 0.0 {
            let demand = -*reaction(r.ok_or_else(error)?, self.dof) - self.k2 * prior;
            if !demand.is_finite() {
                return Err(error());
            }
            return Ok(if demand.abs() > self.fy * (1.0 + YIELD_TOL) {
                demand.signum() as i8
            } else {
                0
            });
        }
        let travel = u - prior;
        let force = if branch == 0 {
            -self.k2 * prior - self.k1.unwrap() * travel
        } else {
            self.offset(branch) - self.k2 * u
        };
        if !force.is_finite() {
            return Err(error());
        }
        // The intercept is a support force, not an external load. Restore
        // the total, including for a zero tangent with no spring reaction.
        let r = match r {
            Some(r) => r,
            None => {
                results.reactions.push(Reaction3D {
                    node_id: node,
                    fx: 0.0,
                    fy: 0.0,
                    fz: 0.0,
                    mx: 0.0,
                    my: 0.0,
                    mz: 0.0,
                    bimoment: None,
                });
                results.reactions.last_mut().unwrap()
            }
        };
        *reaction(r, self.dof) = force;
        // Subtraction loses precision when a stiff slider unloads around
        // a large residual. A relative tolerance on the knee alone can
        // flip a held axis back into a rejected sliding branch forever.
        let roundoff = 64. * f64::EPSILON * (u.abs() + prior.abs());
        let band = self.knee * YIELD_TOL + roundoff;
        Ok(if branch == 0 {
            if travel.abs() > self.knee + band && self.k1 != Some(self.k2) {
                travel.signum() as i8
            } else {
                0
            }
        } else if f64::from(branch) * travel >= self.knee - band.min(self.knee) {
            branch
        } else {
            0
        })
    }
}

pub(crate) fn solve(
    net: &PipingNetwork,
    mut input: ContactInput3D,
) -> Result<ContactResult3D, String> {
    let stops = stops(net, &mut input)?;
    solve_step(input, &stops, &vec![0.0; stops.len()], None).map(|(result, _)| result)
}

fn solve_step(
    mut input: ContactInput3D,
    stops: &[Stop],
    prior: &[f64],
    previous: Option<&std::collections::HashMap<usize, [f64; 3]>>,
) -> Result<(ContactResult3D, Vec<i8>), String> {
    input.certify = false;
    let mut branches = vec![0i8; stops.len()];
    let mut visited = BTreeSet::new();
    for _ in 0..(4 * stops.len() + 8).min(80) {
        visited.insert(branches.clone());
        let mut trial = input.clone();
        for ((stop, &branch), &p) in stops.iter().zip(&branches).zip(prior) {
            stop.assemble(&mut trial.solver, branch, p);
        }
        // A second contact solution must agree with the stops in this branch too.
        let holds = |mut other: AnalysisResults3D| {
            let mut states = stops.iter().zip(&branches).zip(prior);
            states.all(|((stop, &branch), &p)| stop.check(&mut other, branch, p) == Ok(branch))
        };
        let mut out = solve_contact_step_where(&trial, previous, &holds)?;
        // It only matters once the branches settle.
        let ambiguity = out.ambiguity.take();
        if (!out.converged && ambiguity.is_none()) || out.gap_status.iter().any(|g| g.frozen) {
            let reason = out.diagnostics.iter()
                .filter(|d| d.starts_with("Contact not converged:"))
                .map(String::as_str)
                .collect::<Vec<_>>()
                .join(" ");
            return Err(format!(
                "Bilinear review: contact failed to settle at gaps {:?}, results withheld. {reason}",
                out.residual.violating_gaps
            ));
        }
        let next = stops
            .iter()
            .zip(&branches)
            .zip(prior)
            .map(|((stop, &branch), &p)| stop.check(&mut out.results, branch, p))
            .collect::<Result<Vec<_>, _>>()?;
        if next == branches {
            if let Some(found) = ambiguity {
                return Err(format!("Bilinear review: {} Results withheld.", found.message()));
            }
            return Ok((out, branches));
        }
        if !visited.contains(&next) {
            branches = next;
        } else {
            // Coupled releases can undo each other. Try a single pivot before
            // refusing a cycle. Never accept the last unconverged iterate.
            let pivot = next.iter().enumerate().find_map(|(i, &state)| {
                let mut trial = branches.clone();
                trial[i] = state;
                (!visited.contains(&trial)).then_some(trial)
            });
            branches = pivot.ok_or("Bilinear review: branch cycle, results withheld")?;
        }
    }
    Err("Bilinear review: iteration limit reached, results withheld".into())
}

/// For a unit chord the linear change is its axial projection minus one.
/// The exact length of the displaced chord also includes the transverse
/// increment. This is a kinematic diagnostic, not a bound on stress error.
fn chord_difference(chord: [f64; 3], motion: [f64; 3]) -> Option<f64> {
    let length = |v: [f64; 3]| v[0].hypot(v[1]).hypot(v[2]);
    let original = length(chord);
    if original == 0.0 {
        return None;
    }
    let moved = std::array::from_fn(|i| chord[i] + motion[i]);
    let projected = chord.iter().zip(moved).map(|(a, b)| a * b).sum::<f64>() / original;
    Some(((length(moved) - projected) / original).max(0.0))
}

/// Use actual frame ends (including tangent points) instead of virtual bend
/// corners. Report the largest relative discrepancy on a straight member.
pub(crate) fn geometry_note(
    model: &crate::compiler::CompiledModel,
    result: &AnalysisResults3D,
    condition: &str,
) -> Option<String> {
    let displacements: std::collections::HashMap<_, _> = result
        .displacements
        .iter()
        .map(|d| (d.node_id, [d.ux, d.uy, d.uz]))
        .collect();
    let frame = &model.ope_input;
    let mut worst = None;
    for meta in model.elements.iter().filter(|m| !m.is_bend) {
        let member = frame.elements.get(&meta.solver_element_id.to_string())?;
        let a = frame.nodes.get(&member.node_i.to_string())?;
        let b = frame.nodes.get(&member.node_j.to_string())?;
        let di = displacements.get(&member.node_i)?;
        let dj = displacements.get(&member.node_j)?;
        let chord = [b.x - a.x, b.y - a.y, b.z - a.z];
        let motion = std::array::from_fn(|i| dj[i] - di[i]);
        if let Some(delta) = chord_difference(chord, motion) {
            if worst.is_none_or(|(_, prior)| delta > prior) {
                worst = Some((meta.edge_id, delta));
            }
        }
    }
    worst.map(|(edge, delta)| format!(
        "E{edge}: {condition} · Largest difference between displaced and linearly projected chord lengths on straight members is {:.4}% of the original length. This screens for large motion only.",
        delta * 100.0
    ))
}

#[test]
fn chord_diagnostic_distinguishes_finite_rotation_from_axial_extension() {
    // A 90-degree rigid rotation keeps the actual length, while its projection vanishes.
    assert_eq!(chord_difference([2., 0., 0.], [-2., 2., 0.]), Some(1.0));
    assert_eq!(chord_difference([0., 3., 0.], [0., 0.5, 0.]), Some(0.0));
    assert_eq!(chord_difference([0.; 3], [1.; 3]), None);
    // Adding a transverse displacement of 3 to a chord of 4 gives length 5.
    assert_eq!(chord_difference([0., 0., 4.], [0., 3., 0.]), Some(0.25));
}

pub(crate) fn condition<'a>(
    net: &'a PipingNetwork,
    id: &str,
) -> Result<&'a piping_ir::OperatingCondition, String> {
    let mut matches = net.conditions.iter().filter(|c| c.id == id);
    matches
        .next()
        .filter(|_| matches.next().is_none())
        .ok_or_else(|| format!("Expected one operating condition named {id}"))
}
