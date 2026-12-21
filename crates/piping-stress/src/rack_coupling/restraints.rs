//! Frictionless contact in force space. For signed pipe force F the
//! corresponding pipe-to-seat travel is b + C F. Minimise complementary
//! energy b·F + FᵀCF/2 plus gap·|F| (stop) or (F − preset)²/(2k) (spring).
//! Vertical rests instead impose F ≥ 0. No contact penalty is used.
use super::*;
use crate::compiler::CompiledModel;

type Axis = [f64; 3];
const Z: Axis = [0., 0., 1.];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Restraint {
    pub kind: &'static str,
    /// Plant unit axis. Both signed quantities use the same axis.
    pub axis: Axis,
    pub relative_m: f64,
    pub force_kn: f64,
    /// For stops, positive/negative identify the side reached by the pipe.
    pub state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clearance_m: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rate_kn_m: Option<f64>,
    /// Preset actually applied in this case.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cold_load_kn: Option<f64>,
}

#[derive(Clone, Copy)]
pub(super) enum Law {
    Rest,
    Stop { kind: &'static str, gap: f64 },
    Spring { rate: f64, preset: f64 },
}

#[derive(Clone, Copy)]
pub(super) struct Direction {
    /// Index in the released flexibility matrix, independent of anchor order.
    pub(super) index: usize,
    pub(super) axis: Axis,
    pub(super) law: Law,
}

/// Contact set of a force solution: +1/−1 for a loaded face or an always
/// active law, 0 for a released face.
pub(super) fn contact_set(dirs: &[Direction], forces: &[f64]) -> Vec<f64> {
    dirs.iter()
        .zip(forces)
        .map(|(d, &f)| {
            if d.always_active() {
                1.
            } else if f != 0. {
                f.signum()
            } else {
                0.
            }
        })
        .collect()
}

impl Direction {
    pub(super) fn project(&self, v: &[f64]) -> f64 {
        (0..3).map(|i| self.axis[i] * v[3 * self.index + i]).sum()
    }

    fn always_active(&self) -> bool {
        matches!(self.law, Law::Spring { .. } | Law::Stop { gap: 0., .. })
    }

    // Piecewise affine equation on a loaded face. Sign refers to the
    // reaction, so positive sign means the pipe reached the negative face.
    fn offset(&self, sign: f64) -> f64 {
        match self.law {
            Law::Rest => 0.,
            Law::Stop { gap, .. } => gap * sign,
            Law::Spring { rate, preset } => -preset / rate,
        }
    }
}

impl Flexibility<'_> {
    pub(super) fn directions(
        &self,
        net: &PipingNetwork,
        model: &CompiledModel,
        operating: bool,
    ) -> Result<Vec<Direction>, String> {
        let mut directions = vec![];
        for (index, (_, p)) in self.movable.iter().enumerate() {
            let mut push = |axis, law| directions.push(Direction { index, axis, law });
            let support = &net.node(p.pipe).ok_or("Missing support")?.support;
            match *support {
                SupportKind::Spring {
                    rate_kn_m: rate,
                    cold_load_kn,
                } => {
                    let preset = if operating && model.ope_without_preset {
                        0.
                    } else {
                        cold_load_kn.unwrap_or_default()
                    };
                    push(Z, Law::Spring { rate, preset });
                }
                SupportKind::Flexible { k_trans_kn_m, .. } => {
                    for (i, rate) in k_trans_kn_m
                        .into_iter()
                        .enumerate()
                        .filter(|(_, k)| *k > 0.)
                    {
                        let mut axis = [0.; 3];
                        axis[i] = 1.;
                        push(axis, Law::Spring { rate, preset: 0. });
                    }
                }
                SupportKind::Rest { .. }
                | SupportKind::Guide { .. }
                | SupportKind::LineStop { .. } => {
                    // Use the original compiler's axes without rounding oblique
                    // supports to the nearest plant direction. A horizontal
                    // guide/stop has a separate vertical bearing. A riser has none.
                    let mut gaps = model.gap_elements.iter().filter(|g| g.node_j == p.pipe);
                    let bearing = model.vertical_bearings.contains(&p.pipe);
                    if bearing {
                        let rest = gaps.next().ok_or("Missing vertical bearing")?;
                        if rest.normal() != Z || rest.initial_gap != 0. {
                            return Err(format!("N{}: invalid vertical bearing", p.pipe));
                        }
                        push(Z, Law::Rest);
                    }
                    let guides = match support {
                        SupportKind::Guide { .. } if bearing => 1,
                        SupportKind::Guide { .. } => 2,
                        _ => 0,
                    };
                    let axial = matches!(support, SupportKind::LineStop { .. })
                        || net.stress_data.guide_stops.contains_key(&p.pipe);
                    for i in 0..guides + usize::from(axial) {
                        let a = gaps.next().ok_or("Missing stop face")?;
                        let b = gaps.next().ok_or("Missing opposing face")?;
                        let axis = a.normal();
                        if axis.map(|x| -x) != b.normal() || a.initial_gap != b.initial_gap {
                            return Err(format!("N{}: inconsistent stop pair", p.pipe));
                        }
                        let kind = if i < guides { "guide" } else { "lineStop" };
                        push(
                            axis,
                            Law::Stop {
                                kind,
                                gap: a.initial_gap,
                            },
                        );
                    }
                    if gaps.next().is_some() {
                        return Err(format!("N{}: unexpected contact face", p.pipe));
                    }
                }
                _ => return Err(format!("N{}: unsupported restraint", p.pipe)),
            }
        }
        Ok(directions)
    }

    /// Relative flexibility on the restraint axes, spring flexibility included.
    fn matrix(&self, dirs: &[Direction], len: usize) -> Vec<f64> {
        let n = dirs.len();
        let mut c = vec![0.; n * n];
        for (i, d) in dirs.iter().enumerate() {
            for (j, e) in dirs.iter().enumerate() {
                for a in 0..3 {
                    let start = (3 * d.index + a) * len;
                    c[i * n + j] += d.axis[a] * e.project(&self.compliance[start..]);
                }
            }
            if let Law::Spring { rate, .. } = d.law {
                c[i * n + i] += 1. / rate;
            }
        }
        c
    }

    /// Forces for a fixed contact set `signs` (as in `solve_directions`). The
    /// law is not checked here. `homogeneous` drops gaps and spring presets,
    /// which leaves the linear part of the force map.
    pub(super) fn solve_fixed(
        &self,
        dirs: &[Direction],
        free: &[f64],
        signs: &[f64],
        homogeneous: bool,
    ) -> Result<Vec<f64>, String> {
        let n = dirs.len();
        let c = self.matrix(dirs, free.len());
        let active: Vec<_> = (0..n).filter(|&i| signs[i] != 0.).collect();
        let mut f = vec![0.; n];
        if active.is_empty() {
            return Ok(f);
        }
        let mut a = vec![];
        let mut rhs = vec![];
        for &i in &active {
            let offset = if homogeneous {
                0.
            } else {
                dirs[i].offset(signs[i])
            };
            rhs.push(-dirs[i].project(free) - offset);
            a.extend(active.iter().map(|&j| c[i * n + j]));
        }
        let trial = cholesky_solve(&mut a, &rhs, active.len())
            .ok_or("Unstable or redundant rack restraints")?;
        for (&i, v) in active.iter().zip(trial) {
            if !v.is_finite() {
                return Err("Non-finite rack restraint force".into());
            }
            f[i] = v;
        }
        Ok(f)
    }

    pub(super) fn solve_directions(
        &self,
        dirs: &[Direction],
        free: &[f64],
    ) -> Result<(usize, Vec<f64>), String> {
        let n = dirs.len();
        let b: Vec<_> = dirs.iter().map(|d| d.project(free)).collect();
        let c = self.matrix(dirs, free.len());
        let mut f = vec![0.; n];
        // Active signs +1 and −1 allow reactions in that direction. Fixed
        // axes and springs have unrestricted sign. Zero denotes a free axis.
        let mut signs: Vec<_> = dirs.iter().map(|d| f64::from(d.always_active())).collect();
        for iteration in 1..=8 * n + 4 {
            let active: Vec<_> = (0..n).filter(|&i| signs[i] != 0.).collect();
            if !active.is_empty() {
                let mut a = vec![];
                let mut rhs = vec![];
                for &i in &active {
                    rhs.push(-b[i] - dirs[i].offset(signs[i]));
                    a.extend(active.iter().map(|&j| c[i * n + j]));
                }
                let trial = cholesky_solve(&mut a, &rhs, active.len())
                    .ok_or("Unstable or redundant rack restraints")?;
                // Follow the trial forces only until the first unilateral
                // reaction reaches zero. Release that face and solve again.
                let mut fraction = 1.;
                let mut release = None;
                for (&i, &next) in active.iter().zip(&trial) {
                    if !next.is_finite() {
                        return Err("Non-finite rack restraint force".into());
                    }
                    if !dirs[i].always_active() && next * signs[i] < 0. {
                        let alpha = f[i] / (f[i] - next);
                        if alpha <= fraction {
                            fraction = alpha;
                            release = Some(i);
                        }
                    }
                }
                for (&i, &next) in active.iter().zip(&trial) {
                    f[i] += fraction * (next - f[i]);
                }
                if let Some(i) = release {
                    signs[i] = 0.;
                    f[i] = 0.;
                    continue;
                }
            }
            let mut changed = false;
            for i in 0..n {
                if signs[i] != 0. {
                    continue;
                }
                let travel = b[i] + (0..n).map(|j| c[i * n + j] * f[j]).sum::<f64>();
                if travel < -dirs[i].offset(1.)
                    || (matches!(dirs[i].law, Law::Stop { .. }) && travel > dirs[i].offset(1.))
                {
                    signs[i] = -travel.signum();
                    changed = true;
                    break;
                }
            }
            if !changed {
                return Ok((iteration, f));
            }
        }
        Err("Rack restraint active set did not converge".into())
    }
}

impl Interface<'_> {
    pub(super) fn restrained(
        &self,
        net: &PipingNetwork,
        model: &CompiledModel,
        warnings: &mut BTreeSet<String>,
    ) -> Result<Vec<RackCase>, String> {
        let flex = self.flexibility(&model.sus_input, &model.ope_input)?;
        let mut cases = vec![];
        for (label, frame, free) in [
            ("SUS", &model.sus_input, &flex.sus),
            ("OPE", &model.ope_input, &flex.ope),
        ] {
            let dirs = flex.directions(net, model, label == "OPE")?;
            let (iterations, forces) = flex.solve_directions(&dirs, free)?;
            let mut actions = vec![[0.; 6]; self.ports.len()];
            for (d, &f) in dirs.iter().zip(&forces) {
                let port = flex.movable[d.index].0;
                for a in 0..3 {
                    actions[port][a] += d.axis[a] * f;
                }
            }
            let mut case =
                self.equilibrium(frame, label, Some((&actions, &flex.stiffness)), warnings)?;
            case.iterations = iterations;
            flex.verify(&mut case, model, &dirs, forces, warnings)?;
            cases.push(case);
        }
        Ok(cases)
    }
}

impl Flexibility<'_> {
    pub(super) fn verify(
        &self,
        case: &mut RackCase,
        model: &CompiledModel,
        dirs: &[Direction],
        forces: Vec<f64>,
        warnings: &mut BTreeSet<String>,
    ) -> Result<(), String> {
        let label = case.label;
        let travel = relative(case);
        // Validate each law against displacements recovered by independent
        // frame solves, not just the reduced flexibility equations.
        for (d, force_kn) in dirs.iter().zip(forces) {
            let relative_m = d.project(&travel);
            let c = &mut case.connections[self.movable[d.index].0];
            let failure = || {
                format!(
                    "{label}: N{} unresolved or indeterminate rack restraint",
                    c.pipe_node
                )
            };
            let mut result = Restraint {
                axis: d.axis,
                relative_m,
                force_kn,
                kind: "",
                state: "",
                clearance_m: None,
                rate_kn_m: None,
                cold_load_kn: None,
            };
            if !relative_m.is_finite() || !force_kn.is_finite() {
                return Err(failure());
            }
            match d.law {
                Law::Rest => {
                    if force_kn > ACTION_TOL && relative_m.abs() <= MOTION_TOL {
                        c.state = "seated";
                        case.max_translation_residual_m =
                            case.max_translation_residual_m.max(relative_m.abs());
                    } else if force_kn.abs() <= ACTION_TOL && relative_m > MOTION_TOL {
                        c.state = "lifted";
                    } else {
                        return Err(failure());
                    }
                    continue;
                }
                Law::Spring { rate, preset } => {
                    let error = (force_kn - (preset - rate * relative_m)).abs();
                    if !error.is_finite() || error > ACTION_TOL {
                        return Err(failure());
                    }
                    case.max_force_residual_kn = case.max_force_residual_kn.max(error);
                    c.state = "spring";
                    c.clearance_m = 0.;
                    result.kind = "spring";
                    result.state = "spring";
                    result.rate_kn_m = Some(rate);
                    result.cold_load_kn = Some(preset);
                }
                Law::Stop { kind, gap } => {
                    if !model.vertical_bearings.contains(&c.pipe_node) {
                        c.state = "guided";
                        c.clearance_m = 0.;
                    }
                    result.kind = kind;
                    result.clearance_m = Some(gap);
                    let (state, error) = if gap == 0. {
                        ("fixed", relative_m.abs())
                    } else if force_kn.abs() > ACTION_TOL {
                        let side = if force_kn < 0. {
                            "positive"
                        } else {
                            "negative"
                        };
                        (side, (relative_m + force_kn.signum() * gap).abs())
                    } else if relative_m.abs() < gap - MOTION_TOL {
                        ("free", 0.)
                    } else {
                        return Err(failure());
                    };
                    result.state = state;
                    if error > MOTION_TOL {
                        return Err(failure());
                    }
                    case.max_translation_residual_m = case.max_translation_residual_m.max(error);
                }
            }
            if case.cycle.is_none() && c.state == "lifted" && result.state != "free" {
                warnings.insert(format!("{label}: N{} lifts {:.3} mm while a guide or line stop remains engaged. Check guide height and stop overlap. The model assumes continuous faces through lift-off.", c.pipe_node, c.clearance_m * 1000.));
            }
            c.restraints.push(result);
        }

        Ok(())
    }
}
