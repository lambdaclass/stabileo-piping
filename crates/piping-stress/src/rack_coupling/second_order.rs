//! Optional rack P-Delta feedback for anchors and frictionless rests.
//!
//! The pipe stays linear and its actions are affine in the interface motion q
//! for a fixed contact set. The rack is solved with the engine's P-Delta on the
//! updated pipe actions, which gives its motion q_δ at the attachments. The
//! fixed point q = q_δ is reached with the correction
//! Δq = (K_r + K_p)⁻¹ K_r (q_δ − q), the Newton step with the linear rack
//! stiffness in place of the softened one. The contact set is checked only at
//! the converged point and the iteration restarts from there after a change.
use super::{
    add_load, motion, prescribe, reactions, solve, Connection, Interface, RackCase, Six,
    ACTION_TOL, MOTION_TOL,
};
use dedaliano_engine::{
    solver::pdelta::{solve_pdelta_3d, PDeltaResult3D},
    types::{AnalysisResults3D, Severity, SolverInput3D},
};
use serde::Serialize;
use std::collections::BTreeSet;

const PDELTA_MAX_ITER: usize = 100;
const PDELTA_TOL: f64 = 1e-10;
const MAX_COUPLING: usize = 60;
/// Fixed-point targets, one tenth of the acceptance tolerances.
const COUPLING_TOL: f64 = 0.1 * MOTION_TOL;
const COUPLING_ACTION_TOL: f64 = 0.1 * ACTION_TOL;
/// Largest accepted engine relative residual of the deformed rack equations.
const MAX_RELATIVE_RESIDUAL: f64 = 1e-6;

/// Rack P-Delta summary for the accepted case.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecondOrder {
    /// Engine P-Delta iterations of the final rack solve.
    pub iterations: usize,
    pub b2_factor: f64,
    /// Engine relative residual of the deformed rack equations.
    pub relative_residual: f64,
    /// Support force balance on the displaced rack geometry, as the engine reports it.
    pub deformed_equilibrium_ok: bool,
    pub deformed_max_imbalance: f64,
    /// Rack P-Delta solves over all contact sets. The accepted state is the last one.
    pub coupling_iterations: usize,
}

fn pdelta(
    frame: &SolverInput3D,
    label: &str,
    warnings: &mut BTreeSet<String>,
) -> Result<PDeltaResult3D, String> {
    let r = solve_pdelta_3d(frame, PDELTA_MAX_ITER, PDELTA_TOL)
        .map_err(|e| format!("{label}: rack P-Delta failed: {e}"))?;
    if !r.is_stable {
        return Err(format!(
            "{label}: rack P-Delta is unstable (singular or indefinite tangent). No second-order result."
        ));
    }
    if !r.converged {
        return Err(format!(
            "{label}: rack P-Delta did not converge in {PDELTA_MAX_ITER} iterations"
        ));
    }
    if !r.b2_factor.is_finite() || r.b2_factor <= 0. {
        return Err(format!(
            "{label}: rack P-Delta returned an invalid B2 factor"
        ));
    }
    for d in &r.results.structured_diagnostics {
        match d.severity {
            Severity::Error => return Err(d.message.clone()),
            Severity::Warning => {
                warnings.insert(d.message.clone());
            }
            Severity::Info => {}
        }
    }
    warnings.extend(r.results.diagnostics.iter().map(|d| d.message.clone()));
    warnings.extend(
        r.results
            .solver_diagnostics
            .iter()
            .filter(|d| d.severity != "info")
            .map(|d| d.message.clone()),
    );
    Ok(r)
}

fn mat_vec(m: &[f64], v: &[f64], n: usize) -> Vec<f64> {
    (0..n)
        .map(|r| {
            m[r * n..(r + 1) * n]
                .iter()
                .zip(v)
                .map(|(a, b)| a * b)
                .sum()
        })
        .collect()
}

/// Dense Cholesky factor, reused for every column of the Broyden seed.
struct Cholesky {
    l: Vec<f64>,
    n: usize,
}

impl Cholesky {
    fn new(a: &[f64], n: usize) -> Option<Self> {
        let mut l = vec![0.; n * n];
        for i in 0..n {
            for j in 0..=i {
                let sum = a[i * n + j] - (0..j).map(|k| l[i * n + k] * l[j * n + k]).sum::<f64>();
                if i == j {
                    if !(sum > 0.) || !sum.is_finite() {
                        return None;
                    }
                    l[i * n + i] = sum.sqrt();
                } else {
                    l[i * n + j] = sum / l[j * n + j];
                }
            }
        }
        Some(Self { l, n })
    }

    fn solve(&self, mut x: Vec<f64>) -> Vec<f64> {
        let (l, n) = (&self.l, self.n);
        for i in 0..n {
            x[i] = (x[i] - (0..i).map(|k| l[i * n + k] * x[k]).sum::<f64>()) / l[i * n + i];
        }
        for i in (0..n).rev() {
            x[i] = (x[i] - (i + 1..n).map(|k| l[k * n + i] * x[k]).sum::<f64>()) / l[i * n + i];
        }
        x
    }
}

struct Evaluation {
    piping: AnalysisResults3D,
    on_pipe: Vec<Six>,
    rack: PDeltaResult3D,
    /// Rack motion at the attachments, the q_δ of the fixed point.
    motion: Vec<f64>,
}

impl Interface<'_> {
    /// Pipe actions at prescribed interface motion q, then the rack P-Delta on them.
    fn evaluate(
        &self,
        pipe: &SolverInput3D,
        active: &[bool],
        q: &[f64],
        label: &str,
        warnings: &mut BTreeSet<String>,
    ) -> Result<Evaluation, String> {
        let mut pipe = pipe.clone();
        for (i, p) in self.ports.iter().enumerate().filter(|(i, _)| active[*i]) {
            let u: Six = std::array::from_fn(|a| q[6 * i + a]);
            prescribe(&mut pipe, p, p.motion(&u))?;
        }
        let piping = solve(&pipe, warnings)?;
        let on_pipe = reactions(&piping, self.ports, active)?;
        let mut rack = self.frame.clone();
        for (p, r) in self.ports.iter().zip(&on_pipe) {
            add_load(&mut rack, p.rack, p.transfer(r));
        }
        let rack = pdelta(&rack, label, warnings)?;
        let mut q_delta = Vec::with_capacity(q.len());
        for p in self.ports {
            q_delta.extend(motion(&rack.results, p.rack)?);
        }
        if !q_delta.iter().all(|x| x.is_finite()) {
            return Err(format!("{label}: non-finite rack P-Delta motion"));
        }
        Ok(Evaluation {
            piping,
            on_pipe,
            rack,
            motion: q_delta,
        })
    }

    pub(super) fn second_order(
        &self,
        base: &SolverInput3D,
        label: &'static str,
        warnings: &mut BTreeSet<String>,
    ) -> Result<RackCase, String> {
        let ports = self.ports;
        let n = self.f.len();
        // The linear coupled solution seeds the motion and the contact set.
        let mut seed_warnings = BTreeSet::new();
        let seed = self.equilibrium(base, label, None, &mut seed_warnings)?;
        let mut active: Vec<_> = seed
            .connections
            .iter()
            .map(|c| c.state != "lifted")
            .collect();
        let mut q: Vec<f64> = seed
            .connections
            .iter()
            .flat_map(|c| c.rack_motion)
            .collect();
        let mut visited = BTreeSet::new();
        let mut coupling = 0;
        for switches in 0..=4 * ports.len() + 4 {
            if !visited.insert(active.clone()) {
                break;
            }
            let mut pipe = base.clone();
            pipe.supports.retain(|_, s| {
                !ports
                    .iter()
                    .zip(&active)
                    .any(|(p, &on)| !on && p.pipe == s.node_id)
            });
            // K_r + K_p for this contact set. The pipe is linear, so it is exact.
            let coupled = self.stiffness(&pipe, &active)?;
            // Pipe interface stiffness alone. K_p (q_δ − q) is the exact change in
            // the pipe actions between the two motions for this contact set.
            let pipe_k: Vec<f64> = coupled.iter().zip(self.k).map(|(c, r)| c - r).collect();
            let factor = Cholesky::new(&coupled, n)
                .ok_or("Singular or unstable pipe/rack interface in the second-order correction")?;
            // B ≈ −J⁻¹ of G(q) = q_δ(q) − q, seeded with (K_r + K_p)⁻¹ K_r, which is
            // exact when the rack keeps its linear stiffness. Good Broyden updates
            // absorb the P-Delta softening, which the seed alone would amplify by
            // K_r K_s⁻¹ and can diverge when the pipe is much stiffer than the rack.
            let mut b = vec![0.; n * n];
            for col in 0..n {
                let rhs: Vec<f64> = (0..n).map(|j| self.k[j * n + col]).collect();
                for (j, v) in factor.solve(rhs).into_iter().enumerate() {
                    b[j * n + col] = v;
                }
            }
            let max_coupling = MAX_COUPLING.max(2 * n + 10);
            let mut converged = None;
            let mut previous: Option<(Vec<f64>, Vec<f64>)> = None;
            for _ in 0..max_coupling {
                coupling += 1;
                // Only the converged iterate describes the accepted support loads.
                let mut trial = BTreeSet::new();
                let eval = self.evaluate(&pipe, &active, &q, label, &mut trial)?;
                let delta: Vec<f64> = eval.motion.iter().zip(&q).map(|(a, b)| a - b).collect();
                let action = mat_vec(&pipe_k, &delta, n)
                    .into_iter()
                    .fold(0., |m: f64, v| m.max(v.abs()));
                if !action.is_finite() {
                    return Err(format!("{label}: non-finite second-order action change"));
                }
                // Close both the motion and the action tolerance. Stiff pipe anchors
                // turn a motion within tolerance into a large force difference.
                if delta.iter().all(|d| d.abs() <= COUPLING_TOL) && action <= COUPLING_ACTION_TOL {
                    converged = Some((eval, trial));
                    break;
                }
                if let Some((step, last)) = previous.take() {
                    let y: Vec<f64> = delta.iter().zip(&last).map(|(a, b)| a - b).collect();
                    let by = mat_vec(&b, &y, n);
                    let sb: Vec<f64> = (0..n)
                        .map(|c| (0..n).map(|r| step[r] * b[r * n + c]).sum())
                        .collect();
                    let denom: f64 = sb.iter().zip(&y).map(|(a, b)| a * b).sum();
                    let scale = step.iter().map(|v| v * v).sum::<f64>().sqrt()
                        * by.iter().map(|v| v * v).sum::<f64>().sqrt();
                    if denom.is_finite() && denom.abs() > 1e-12 * scale {
                        for r in 0..n {
                            let u = (step[r] + by[r]) / denom;
                            for c in 0..n {
                                b[r * n + c] -= u * sb[c];
                            }
                        }
                    }
                }
                let step = mat_vec(&b, &delta, n);
                for (x, d) in q.iter_mut().zip(&step) {
                    *x += d;
                }
                if !q.iter().all(|x| x.is_finite()) || !b.iter().all(|x| x.is_finite()) {
                    return Err(format!("{label}: second-order interface motion diverged"));
                }
                previous = Some((step, delta));
            }
            let (eval, mut accepted) = converged.ok_or_else(|| {
                format!(
                    "{label}: rack P-Delta feedback did not converge in {max_coupling} coupling iterations"
                )
            })?;
            let case = self.verify(
                &pipe,
                &active,
                &q,
                eval,
                label,
                seed.iterations + switches,
                coupling,
                &mut accepted,
            )?;
            let mut change = None;
            for (i, (p, c)) in ports.iter().zip(&case.connections).enumerate() {
                if !p.anchor
                    && ((active[i] && c.on_pipe[2] < -ACTION_TOL)
                        || (!active[i] && c.clearance_m < -MOTION_TOL))
                {
                    change.get_or_insert(i);
                }
            }
            if let Some(i) = change {
                active[i] = !active[i];
                continue;
            }
            if case.connections.iter().any(|c| {
                c.state != "anchor"
                    && c.on_pipe[2].abs() <= ACTION_TOL
                    && c.clearance_m.abs() <= MOTION_TOL
            }) {
                return Err(format!(
                    "{label}: rest contact is indeterminate within tolerance"
                ));
            }
            warnings.extend(accepted.into_iter().map(|w| format!("{label}: {w}")));
            return Ok(case);
        }
        Err(format!(
            "{label}: rack support contact did not converge with P-Delta feedback"
        ))
    }

    /// Re-solve the pipe at the rack's own P-Delta motion and compare actions and
    /// motions with the converged state. Nothing here reuses the correction matrix.
    #[allow(clippy::too_many_arguments)]
    fn verify(
        &self,
        pipe: &SolverInput3D,
        active: &[bool],
        q: &[f64],
        eval: Evaluation,
        label: &'static str,
        iterations: usize,
        coupling: usize,
        warnings: &mut BTreeSet<String>,
    ) -> Result<RackCase, String> {
        let ports = self.ports;
        let Evaluation {
            piping,
            on_pipe,
            mut rack,
            motion: q_delta,
        } = eval;
        // Same evaluation at the rack's motion. Its pipe actions must agree.
        let mut check = pipe.clone();
        for (i, p) in ports.iter().enumerate().filter(|(i, _)| active[*i]) {
            let u: Six = std::array::from_fn(|a| q_delta[6 * i + a]);
            prescribe(&mut check, p, p.motion(&u))?;
        }
        let mut trial = BTreeSet::new();
        let again = reactions(&solve(&check, &mut trial)?, ports, active)?;
        let eq = rack
            .results
            .equilibrium
            .as_ref()
            .ok_or_else(|| format!("{label}: rack P-Delta returned no equilibrium summary"))?;
        // Forces balance on any geometry. Moments about the undeformed origin carry
        // P·Δ by design and only feed deformedEquilibriumOk and the engine warning.
        if eq.applied_force_sum.len() < 3 || eq.reaction_force_sum.len() < 3 {
            return Err(format!(
                "{label}: rack P-Delta returned no force resultants"
            ));
        }
        let scale = eq.applied_force_sum[..3]
            .iter()
            .fold(1f64, |m, v| m.max(v.abs()));
        if (0..3).any(|i| {
            let net = eq.applied_force_sum[i] + eq.reaction_force_sum[i];
            !net.is_finite() || net.abs() > 1e-6 * scale
        }) {
            return Err(format!("{label}: second-order rack force imbalance"));
        }
        let summary = SecondOrder {
            iterations: rack.iterations,
            b2_factor: rack.b2_factor,
            relative_residual: eq.relative_residual,
            deformed_equilibrium_ok: eq.equilibrium_ok,
            deformed_max_imbalance: eq.max_imbalance,
            coupling_iterations: coupling,
        };
        if !summary.relative_residual.is_finite()
            || summary.relative_residual > MAX_RELATIVE_RESIDUAL
            || !summary.deformed_max_imbalance.is_finite()
        {
            return Err(format!(
                "{label}: rack P-Delta relative residual is not finite or exceeds {MAX_RELATIVE_RESIDUAL:e}"
            ));
        }
        let mut case = RackCase {
            label,
            cycle: None,
            iterations,
            connections: vec![],
            second_order: Some(summary),
            member_forces: std::mem::take(&mut rack.results.element_forces),
            max_force_residual_kn: 0.,
            max_moment_residual_knm: 0.,
            max_translation_residual_m: 0.,
            max_rotation_residual_rad: 0.,
        };
        for (i, p) in ports.iter().enumerate() {
            let rack_motion = motion(&rack.results, p.rack)?;
            let pipe_motion = motion(&piping, p.pipe)?;
            let seat_motion = p.motion(&rack_motion);
            let held = p.transfer(&on_pipe[i]);
            let moved = p.transfer(&again[i]);
            for a in 0..6 {
                let balance = moved[a] - held[a];
                let mut error = (rack_motion[a] - q[6 * i + a]).abs();
                if !balance.is_finite()
                    || !error.is_finite()
                    || !pipe_motion[a].is_finite()
                    || !seat_motion[a].is_finite()
                {
                    return Err("Non-finite rack or pipe response".into());
                }
                if active[i] && (p.anchor || a == 2) {
                    error = error.max((pipe_motion[a] - seat_motion[a]).abs());
                }
                if a < 3 {
                    case.max_force_residual_kn = case.max_force_residual_kn.max(balance.abs());
                    case.max_translation_residual_m = case.max_translation_residual_m.max(error);
                } else {
                    case.max_moment_residual_knm = case.max_moment_residual_knm.max(balance.abs());
                    case.max_rotation_residual_rad = case.max_rotation_residual_rad.max(error);
                }
            }
            let state = if p.anchor {
                "anchor"
            } else if !active[i] {
                "lifted"
            } else {
                "seated"
            };
            case.connections.push(Connection {
                pipe_node: p.pipe,
                rack_node: p.rack,
                state,
                clearance_m: pipe_motion[2] - seat_motion[2],
                restraints: vec![],
                pipe_motion,
                rack_motion,
                seat_motion,
                on_pipe: on_pipe[i],
                on_rack: held,
            });
        }
        if case.max_force_residual_kn.max(case.max_moment_residual_knm) > ACTION_TOL
            || case
                .max_translation_residual_m
                .max(case.max_rotation_residual_rad)
                > MOTION_TOL
        {
            return Err(format!(
                "{label}: second-order pipe/rack action or motion residual exceeded tolerance"
            ));
        }
        warnings.extend(trial);
        Ok(case)
    }
}
