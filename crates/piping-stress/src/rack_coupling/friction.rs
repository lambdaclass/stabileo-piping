//! Simultaneous contact on the displaced pipe and rack. Each bearing or
//! opposed pair of faces has one signed normal unknown and, when rough,
//! two shear unknowns. Never apply a Coulomb cap to their resultant.
use super::restraints::{Direction, Law};
use super::*;
use crate::compiler::CompiledModel;
use dedaliano_engine::linalg::lu_solve;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrictionHistory {
    pub steps_per_leg: usize,
    pub cycles: usize,
    pub tangential_stiffness_kn_m: Option<f64>,
    pub steps: Vec<FrictionStep>,
    pub max_refinement_change_kn: f64,
    pub max_refinement_motion_m: f64,
    pub contact_changed_on_refinement: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrictionStep {
    pub factor: f64,
    pub iterations: usize,
    /// Vertical bearings only, excluding forces contributed by side faces.
    pub rests: Vec<FrictionSample>,
    pub contacts: Vec<ContactSample>,
    pub cumulative_sliding_work_j: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrictionSample {
    pub pipe_node: usize,
    pub state: &'static str,
    pub relative_m: [f64; 3],
    pub force_kn: [f64; 3],
    pub limit_kn: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContactSample {
    pub pipe_node: usize,
    pub kind: &'static str,
    pub face: &'static str,
    pub state: &'static str,
    pub axis: [f64; 3],
    pub relative_m: [f64; 3],
    pub normal_kn: f64,
    pub tangent_kn: [f64; 3],
    pub limit_kn: f64,
    pub sliding_work_j: f64,
    /// Populated together only if the doubled grid selects a different state or face.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refined_face: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refined_state: Option<&'static str>,
}

impl ContactSample {
    fn force(&self) -> [f64; 3] {
        std::array::from_fn(|a| self.axis[a] * self.normal_kn + self.tangent_kn[a])
    }
}

fn norm(x: &[f64]) -> f64 {
    x.iter().map(|a| a * a).sum::<f64>().sqrt()
}

struct Contact {
    node: usize,
    row: usize,
    mu: f64,
    dir: Direction,
    hot_preset: f64,
}

struct System {
    contacts: Vec<Contact>,
    // One row per generalized force. A direction and its dual force
    // use the same projection to preserve work, also for oblique runs.
    rows: Vec<Direction>,
    compliance: Vec<f64>,
    shear_compliance: f64,
}

impl System {
    fn new(
        flex: &Flexibility<'_>,
        net: &PipingNetwork,
        model: &CompiledModel,
        study: &RackStudy,
    ) -> Result<Self, String> {
        let mut contacts = Vec::new();
        let mut rows = Vec::new();
        let cold = flex.directions(net, model, false)?;
        let hot = flex.directions(net, model, true)?;
        for (dir, ope) in cold.into_iter().zip(hot) {
            let p = flex.movable[dir.index].1;
            let mu = match dir.law {
                Law::Rest => p.mu,
                Law::Spring { .. } => 0.,
                Law::Stop { .. } if model.vertical_bearings.contains(&p.pipe) => {
                    p.face_mu.unwrap_or_default()
                }
                Law::Stop { .. } => {
                    if p.mu > 0. && p.face_mu.is_some() {
                        return Err(format!("N{}: riser has no base. Specify only one friction coefficient for its faces",p.pipe));
                    }
                    p.face_mu.unwrap_or(p.mu)
                }
            };
            let hot_preset = match ope.law {
                Law::Spring { preset, .. } => preset,
                _ => 0.,
            };
            contacts.push(Contact {
                node: p.pipe,
                row: rows.len(),
                mu,
                dir,
                hot_preset,
            });
            rows.push(dir);
            if mu > 0. {
                // Normals from the compiler are horizontal unit axes or +Z.
                let [x, y, z] = dir.axis;
                let axes = if z == 1. {
                    [[1., 0., 0.], [0., 1., 0.]]
                } else {
                    [[-y, x, 0.], [0., 0., 1.]]
                };
                for axis in axes {
                    rows.push(Direction { axis, ..dir });
                }
            }
        }
        let n = rows.len();
        let mut compliance = vec![0.; n * n];
        for (i, d) in rows.iter().enumerate() {
            for (j, e) in rows.iter().enumerate() {
                for a in 0..3 {
                    let start = (3 * d.index + a) * flex.sus.len();
                    compliance[i * n + j] += d.axis[a] * e.project(&flex.compliance[start..]);
                }
            }
            if !compliance[i * n + i].is_finite() || compliance[i * n + i] <= 0. {
                return Err("Invalid projected rack compliance".into());
            }
        }
        Ok(Self {
            contacts,
            rows,
            compliance,
            shear_compliance: study.tangential_stiffness_kn_m.map_or(0., f64::recip),
        })
    }
}

struct Increment<'a> {
    system: &'a System,
    free: Vec<f64>,
    factor: f64,
    previous: &'a [f64],
    prior_force: &'a [f64],
}

impl Increment<'_> {
    // Shear displacement = elastic travel + irreversible slip. Drop
    // stored traction when a pair changes faces. An open face has T = 0.
    fn slip(&self, c: &Contact, u: &[f64], f: &[f64]) -> [f64; 2] {
        let i = c.row;
        let same =
            f[i].signum() == self.prior_force[i].signum() && self.prior_force[i].abs() > ACTION_TOL;
        [i + 1, i + 2].map(|k| {
            let old = if same { self.prior_force[k] } else { 0. };
            u[k] - self.previous[k] + (f[k] - old) * self.system.shear_compliance
        })
    }

    fn preset(&self, c: &Contact, cold: f64) -> f64 {
        cold + self.factor * (c.hot_preset - cold)
    }

    // Semismooth Newton. The positive scales rn and rt condition the
    // projection equations and do not change the constitutive laws.
    fn residual(&self, f: &[f64], scale: f64) -> (Vec<f64>, Vec<f64>, Vec<f64>) {
        let h = &self.system.compliance;
        let n = f.len();
        let u: Vec<_> = h
            .chunks_exact(n)
            .zip(&self.free)
            .map(|(row, b)| b + row.iter().zip(f).map(|(x, y)| x * y).sum::<f64>())
            .collect();
        let mut g = f.to_vec();
        let mut jac = vec![0.; n * n];
        for c in &self.system.contacts {
            let i = c.row;
            let rn = 1. / h[i * n + i];
            let trial = f[i] - rn * u[i];
            let offset = match c.dir.law {
                Law::Spring { rate, preset } => {
                    let s = 1. / (1. + rate * h[i * n + i]);
                    g[i] = s * (f[i] + rate * u[i] - self.preset(c, preset));
                    for k in 0..n {
                        jac[i * n + k] = s * rate * h[i * n + k];
                    }
                    jac[i * n + i] += s;
                    continue;
                }
                Law::Rest => (trial > 0.).then_some(0.),
                Law::Stop { gap, .. } => {
                    (gap == 0. || trial.abs() > rn * gap).then_some(gap * trial.signum())
                }
            };
            if let Some(offset) = offset {
                g[i] = rn * (u[i] + offset);
                for k in 0..n {
                    jac[i * n + k] = rn * h[i * n + k];
                }
            } else {
                jac[i * n + i] = 1.;
            }
            if c.mu == 0. {
                continue;
            }
            let a = i + 1;
            let b = i + 2;
            let shear = self.system.shear_compliance;
            let rt = 1. / (h[a * n + a].max(h[b * n + b]) + shear);
            let slip = self.slip(c, &u, f);
            let t = [f[a] - rt * slip[0], f[b] - rt * slip[1]];
            let length = norm(&t);
            let normal = if matches!(c.dir.law, Law::Rest) {
                f[i].max(0.)
            } else {
                f[i].abs()
            };
            let limit = scale * c.mu * normal;
            if limit == 0. {
                for j in [a, b] {
                    jac[j * n + j] = 1.;
                }
            } else if length <= limit {
                for j in [a, b] {
                    g[j] = rt * slip[j - a];
                    for k in 0..n {
                        jac[j * n + k] = rt * h[j * n + k];
                    }
                    jac[j * n + j] += rt * shear;
                }
            } else {
                let d = t.map(|x| x / length);
                for j in [a, b] {
                    g[j] -= limit * d[j - a];
                    jac[j * n + j] = 1.;
                    jac[j * n + i] -= scale * c.mu * f[i].signum() * d[j - a];
                    for l in [a, b] {
                        let s = limit / length * (f64::from(j == l) - d[j - a] * d[l - a]);
                        jac[j * n + l] -= s * (1. - rt * shear);
                        for k in 0..n {
                            jac[j * n + k] += s * rt * h[l * n + k];
                        }
                    }
                }
            }
        }
        (g, jac, u)
    }
    fn step(&self, f: &mut Vec<f64>) -> Result<(usize, Vec<f64>), String> {
        let mut iterations = 0;
        match self.newton(f, 1., &mut iterations) {
            Ok(u) => Ok((iterations, u)),
            Err(_) => {
                // For stiff sticking faces a change of contact can leave the
                // previous forces on the wrong branch. Build a new seed by
                // continuing the Coulomb radii at this same load and position.
                // Trial solutions never advance history or accumulate work.
                f.fill(0.);
                for j in 0..4 {
                    self.newton(f, j as f64 / 4., &mut iterations)?;
                }
                let u = self.newton(f, 1., &mut iterations)?;
                Ok((iterations, u))
            }
        }
    }

    fn newton(
        &self,
        f: &mut Vec<f64>,
        scale: f64,
        iterations: &mut usize,
    ) -> Result<Vec<f64>, String> {
        for _ in 0..60 {
            *iterations += 1;
            let (g, mut jac, u) = self.residual(f, scale);
            let error = norm(&g);
            // Keep the projected residual small enough to reconstruct the
            // slip direction when most of the travel is elastic.
            if error < 1e-12 && u.iter().chain(f.iter()).all(|v| v.is_finite()) {
                return Ok(u);
            }
            let mut rhs: Vec<_> = g.iter().map(|x| -x).collect();
            let delta = lu_solve(&mut jac, &mut rhs, f.len()).ok_or("Singular friction tangent")?;
            let mut alpha = 1.;
            loop {
                let next: Vec<_> = f.iter().zip(&delta).map(|(v, d)| v + alpha * d).collect();
                if norm(&self.residual(&next, scale).0) < error {
                    *f = next;
                    break;
                }
                alpha *= 0.5;
                if alpha < 1e-7 {
                    return Err("Friction iteration stalled".into());
                }
            }
        }
        Err("Friction iteration limit".into())
    }

    // Independent postconditions in physical units, including the work
    // of irreversible sliding (elastic shear energy is not dissipation).
    fn sample(
        &self,
        c: &Contact,
        u: &[f64],
        f: &[f64],
        relative_m: [f64; 3],
    ) -> Result<ContactSample, String> {
        let i = c.row;
        let normal = f[i];
        let loaded = normal.abs() > ACTION_TOL;
        let (kind, face) = match c.dir.law {
            Law::Spring { rate, preset } => {
                if (normal + rate * u[i] - self.preset(c, preset)).abs() > ACTION_TOL {
                    return Err("Spring force mismatch".into());
                }
                ("spring", "elastic")
            }
            Law::Rest if normal > ACTION_TOL && u[i].abs() <= MOTION_TOL => ("rest", "seated"),
            Law::Rest if !loaded && u[i] > MOTION_TOL => ("rest", "lifted"),
            Law::Stop { kind, gap: 0. } if u[i].abs() <= MOTION_TOL => (kind, "fixed"),
            Law::Stop { kind, gap } if !loaded && u[i].abs() + MOTION_TOL < gap => (kind, "free"),
            Law::Stop { kind, gap }
                if loaded && (u[i] + gap * normal.signum()).abs() <= MOTION_TOL =>
            {
                (kind, if normal > 0. { "negative" } else { "positive" })
            }
            _ => return Err("Unresolved or indeterminate normal contact".into()),
        };
        let limit = c.mu * normal.abs();
        let mut tangent_kn = [0.; 3];
        let mut work = 0.;
        let mut state = if face == "lifted" || face == "free" {
            "open"
        } else if kind == "spring" {
            "elastic"
        } else {
            "frictionless"
        };
        if c.mu > 0. {
            let t = [f[i + 1], f[i + 2]];
            if !limit.is_finite() || norm(&t) > limit + ACTION_TOL {
                return Err("Coulomb limit exceeded".into());
            }
            for k in [i + 1, i + 2] {
                for (a, v) in tangent_kn.iter_mut().enumerate() {
                    *v += self.system.rows[k].axis[a] * f[k];
                }
            }
            // A fixed face may have negligible normal force but resolvable
            // friction capacity when the coefficient exceeds one.
            if loaded || (face == "fixed" && limit > ACTION_TOL) {
                let slip = self.slip(c, u, f);
                let travel = norm(&slip);
                if travel <= MOTION_TOL {
                    state = "stick";
                } else {
                    if (t[0] + limit * slip[0] / travel).hypot(t[1] + limit * slip[1] / travel)
                        > ACTION_TOL
                    {
                        return Err("Shear does not oppose relative slip".into());
                    }
                    work = -1000. * (t[0] * slip[0] + t[1] * slip[1]);
                    if !work.is_finite() || work < 0. {
                        return Err("Invalid sliding work".into());
                    }
                    state = "slide";
                }
            } else if face == "fixed" {
                state = "unloaded";
            } else if norm(&t) > ACTION_TOL {
                return Err("Shear without normal contact".into());
            }
        }
        Ok(ContactSample {
            pipe_node: c.node,
            kind,
            face,
            state,
            axis: c.dir.axis,
            relative_m,
            normal_kn: normal,
            tangent_kn,
            limit_kn: limit,
            sliding_work_j: work,
            refined_face: None,
            refined_state: None,
        })
    }
}

impl System {
    fn history(
        &self,
        flex: &Flexibility<'_>,
        count: usize,
        cycles: usize,
    ) -> Result<Vec<FrictionStep>, String> {
        let mut previous = vec![0.; self.rows.len()];
        let mut f = previous.clone();
        let mut steps = vec![];
        let mut work = 0.;
        for index in 0..=2 * cycles * count {
            let phase = index % (2 * count);
            let factor = phase.min(2 * count - phase) as f64 / count as f64;
            let mut relative: Vec<_> = flex
                .sus
                .iter()
                .zip(&flex.ope)
                .map(|(a, b)| a + factor * (b - a))
                .collect();
            let prior_force = f.clone();
            let inc = Increment {
                system: self,
                free: self.rows.iter().map(|d| d.project(&relative)).collect(),
                factor,
                previous: &previous,
                prior_force: &prior_force,
            };
            let (iterations, u) = inc
                .step(&mut f)
                .map_err(|e| format!("Rack step {index}/{}: {e}", 2 * count * cycles))?;
            let mut forces = vec![0.; relative.len()];
            for (d, v) in self.rows.iter().zip(&f) {
                for a in 0..3 {
                    forces[3 * d.index + a] += d.axis[a] * v;
                }
            }
            for (v, row) in relative
                .iter_mut()
                .zip(flex.compliance.chunks_exact(forces.len()))
            {
                *v += row.iter().zip(&forces).map(|(a, b)| a * b).sum::<f64>();
                if !v.is_finite() {
                    return Err("Non-finite rack travel".into());
                }
            }
            let mut contacts = vec![];
            let mut rests = vec![];
            for c in &self.contacts {
                let relative_m = std::array::from_fn(|a| relative[3 * c.dir.index + a]);
                let r = inc
                    .sample(c, &u, &f, relative_m)
                    .map_err(|e| format!("Rack N{} step {index}: {e}", c.node))?;
                work += r.sliding_work_j;
                if !work.is_finite() {
                    return Err("Non-finite accumulated sliding work".into());
                }
                if matches!(c.dir.law, Law::Rest) {
                    rests.push(FrictionSample {
                        pipe_node: c.node,
                        state: if r.face == "lifted" {
                            "lifted"
                        } else {
                            r.state
                        },
                        relative_m,
                        force_kn: r.force(),
                        limit_kn: r.limit_kn,
                    });
                }
                contacts.push(r);
            }
            steps.push(FrictionStep {
                factor,
                iterations,
                rests,
                contacts,
                cumulative_sliding_work_j: work,
            });
            previous = u;
        }
        Ok(steps)
    }
}

impl Interface<'_> {
    pub(super) fn path(
        &self,
        net: &PipingNetwork,
        model: &CompiledModel,
        study: &RackStudy,
        count: usize,
        warnings: &mut BTreeSet<String>,
    ) -> Result<(Vec<RackCase>, FrictionHistory), String> {
        let cycles = study.friction_cycles.unwrap_or(1);
        let flex = self.flexibility(&model.sus_input, &model.ope_input)?;
        let system = System::new(&flex, net, model, study)?;
        let mut steps = system.history(&flex, count, cycles)?;
        let fine = system.history(&flex, 2 * count, cycles)?;
        let mut change = 0_f64;
        let mut motion_change = 0_f64;
        let mut changed = false;
        for (a, b) in steps.iter_mut().zip(fine.iter().step_by(2)) {
            for (r, s) in a.contacts.iter_mut().zip(&b.contacts) {
                if r.state != s.state || r.face != s.face {
                    r.refined_face = Some(s.face);
                    r.refined_state = Some(s.state);
                    changed = true;
                }
                let (x, y) = (r.force(), s.force());
                change = change.max(norm(&[0, 1, 2].map(|i| x[i] - y[i])));
                motion_change =
                    motion_change.max(norm(&[0, 1, 2].map(|i| r.relative_m[i] - s.relative_m[i])));
            }
        }
        // Member screens cover endpoints. Distinguish higher intermediate
        // contact loads from a claim about the governing member section.
        for (j, contact) in steps[0].contacts.iter().enumerate() {
            let normal = |s: &FrictionStep| s.contacts[j].normal_kn.abs();
            let endpoints = steps.iter().step_by(count).map(normal).fold(0., f64::max);
            if let Some((i, peak)) = steps
                .iter()
                .map(normal)
                .enumerate()
                .max_by(|a, b| a.1.total_cmp(&b.1))
                .filter(|(_, peak)| *peak > endpoints + ACTION_TOL)
            {
                warnings.insert(format!("N{} {} absolute normal load peaks at {peak:.6} kN at intermediate step {i}, above the endpoint maximum {endpoints:.6} kN. Review the load path before using endpoint actions.", contact.pipe_node, contact.kind));
            }
        }
        // Check intermediate samples too. A seat can separate and return
        // entirely between the two reported leg endpoints.
        for (_, port) in &flex.movable {
            let peak = steps
                .iter()
                .enumerate()
                .filter_map(|(i, step)| {
                    let mut at_node = step.contacts.iter().filter(|r| r.pipe_node == port.pipe);
                    let rest = at_node.find(|r| r.face == "lifted")?;
                    at_node
                        .any(|r| matches!(r.face, "fixed" | "positive" | "negative"))
                        .then_some((i, rest.relative_m[2]))
                })
                .max_by(|a, b| a.1.total_cmp(&b.1));
            if let Some((i, lift)) = peak {
                warnings.insert(format!("N{} lifts up to {:.3} mm at step {i} while a guide or line stop remains engaged. Check guide height and stop overlap. The model assumes continuous faces through lift-off.", port.pipe, lift * 1000.));
            }
        }
        let mut cases = vec![];
        for (leg, step) in steps.iter().step_by(count).enumerate() {
            let hot = leg % 2 == 1;
            let (frame, label) = if hot {
                (&model.ope_input, "OPE")
            } else {
                (&model.sus_input, if leg == 0 { "SUS" } else { "RETURN" })
            };
            let mut actions = vec![[0.; 6]; self.ports.len()];
            for (contact, r) in system.contacts.iter().zip(&step.contacts) {
                let i = flex.movable[contact.dir.index].0;
                for (a, x) in r.force().iter().enumerate() {
                    actions[i][a] += x;
                }
            }
            let mut case =
                self.equilibrium(frame, label, Some((&actions, &flex.stiffness)), warnings)?;
            case.iterations = step.iterations;
            case.cycle = (leg > 0).then_some(leg.div_ceil(2));
            let dirs = flex.directions(net, model, hot)?;
            flex.verify(
                &mut case,
                model,
                &dirs,
                step.contacts.iter().map(|r| r.normal_kn).collect(),
                warnings,
            )?;
            for (d, r) in dirs.iter().zip(&step.contacts) {
                let c = &case.connections[flex.movable[d.index].0];
                for a in 0..3 {
                    let error = (c.pipe_motion[a] - c.seat_motion[a] - r.relative_m[a]).abs();
                    if error > MOTION_TOL {
                        return Err(format!(
                            "{label}: N{} inconsistent recovered contact motion",
                            r.pipe_node
                        ));
                    }
                    case.max_translation_residual_m = case.max_translation_residual_m.max(error);
                }
            }
            cases.push(case);
        }
        warnings.insert("Diagnostic only. Small-motion Coulomb contact. Initial SUS applied from rest, then linear loading and unloading with constant rack loads. No stress or capacity verdict.".into());
        warnings.insert(format!("Friction is path dependent. Recontact uses the previous sample. On doubling {count} steps per leg the largest contact force change was {change:.6} kN and the largest relative motion change was {:.4} mm. Check refinement before using loads.",motion_change*1000.));
        if changed {
            warnings.insert(
                "Contact or slip classification changed on refinement. Review the step history."
                    .into(),
            );
        }
        if let Some(k) = study.tangential_stiffness_kn_m {
            warnings.insert(format!("Elastic shear before sliding uses {k} kN/m per rough contact. Check stiffness and friction against the hardware. Sliding work excludes released elastic energy."));
        }
        Ok((
            cases,
            FrictionHistory {
                steps_per_leg: count,
                cycles,
                tangential_stiffness_kn_m: study.tangential_stiffness_kn_m,
                steps,
                max_refinement_change_kn: change,
                max_refinement_motion_m: motion_change,
                contact_changed_on_refinement: changed,
            },
        ))
    }
}
