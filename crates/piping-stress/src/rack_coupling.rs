//! Static, small-displacement rack/pipe equilibrium. Diagnostic only.
//! K_r q + Tᵀ r(T q) = f_r, where r is the support action on the pipe.
//! For a fixed contact set r is affine. Solve the interface system directly,
//! then re-solve both frames independently and check compatibility and balance.
mod friction;
mod members;
pub use members::{MemberScreen, MemberScreenResult};
mod restraints;
mod second_order;
pub use second_order::SecondOrder;
pub use friction::{ContactSample, FrictionHistory, FrictionSample, FrictionStep};
pub use restraints::Restraint;

use crate::{
    bilinear::condition,
    compiler::{compile_frame, FrameMode},
    occasional::network_fingerprint,
    stabileo_export::StabileoPlacement,
    tees::cross3,
    StressOptions,
};
use dedaliano_engine::{
    linalg::cholesky_solve,
    solver::{
        dof::DofNumbering,
        linear::solve_3d,
        reduction::{guyan_reduce_3d, GuyanInput3D},
    },
    types::{AnalysisResults3D, Severity, SolverInput3D, SolverLoad3D, SolverNodalLoad3D},
};
use piping_ir::{PipingNetwork, SupportKind};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

type Six = [f64; 6];
const MAX_PORTS: usize = 32;
const MOTION_TOL: f64 = 1e-9;
const ACTION_TOL: f64 = 1e-6;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Attachment {
    pub pipe_node: usize,
    pub rack_node: usize,
    /// From rack node to attachment in rack XYZ. Never infer an arm from a mismatch.
    #[serde(default)]
    pub offset_m: [f64; 3],
    /// Optional Coulomb coefficient on the side faces, separate from the seat.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub face_friction: Option<f64>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RackStudy {
    pub frame: SolverInput3D,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub member_screen: Option<MemberScreen>,
    pub attachments: Vec<Attachment>,
    #[serde(default)]
    pub placement: StabileoPlacement,
    #[serde(default)]
    pub enable_bourdon: bool,
    /// Explicitly request the incremental Coulomb path for rough bearings and faces.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub friction_steps_per_leg: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub friction_cycles: Option<usize>,
    /// Elastic shear stiffness before slip, kN/m per contact.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tangential_stiffness_kn_m: Option<f64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RackReview {
    pub condition_id: String,
    pub network_fingerprint: String,
    pub study_fingerprint: String,
    /// Row-major, six DOFs per rack node in this order.
    pub rack_nodes: Vec<usize>,
    pub stiffness: Vec<f64>,
    pub condensed_load: Vec<f64>,
    pub cases: Vec<RackCase>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub member_screen: Option<MemberScreenResult>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub friction_history: Option<FrictionHistory>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RackCase {
    pub label: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cycle: Option<usize>,
    pub iterations: usize,
    pub max_force_residual_kn: f64,
    pub max_moment_residual_knm: f64,
    pub max_translation_residual_m: f64,
    pub max_rotation_residual_rad: f64,
    pub connections: Vec<Connection>,
    /// Present only with the optional rack P-Delta feedback.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub second_order: Option<SecondOrder>,
    // Retain only for the optional member screen, after contact acceptance.
    #[serde(skip)]
    member_forces: Vec<dedaliano_engine::types::ElementForces3D>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub pipe_node: usize,
    pub rack_node: usize,
    pub state: &'static str,
    /// Vertical opening for seated/lifted bearings. Other restraints report their own travel.
    pub clearance_m: f64,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub restraints: Vec<Restraint>,
    /// Pipe axes at the pipe node. Translations in m, rotations in rad.
    pub pipe_motion: Six,
    /// Rack axes at the rack node.
    pub rack_motion: Six,
    /// Rack motion at the attachment, resolved in pipe axes.
    pub seat_motion: Six,
    /// Reaction on pipe and opposite action at the rack node in their respective axes.
    pub on_pipe: Six,
    pub on_rack: Six,
}

struct Port {
    pipe: usize,
    rack: usize,
    anchor: bool,
    mu: f64,
    face_mu: Option<f64>,
    // Row i of T is the rack wrench produced by unit pipe action i.
    transform: [Six; 6],
}

fn dot(a: &Six, b: &Six) -> f64 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

impl Port {
    fn motion(&self, u: &Six) -> Six {
        self.transform.map(|row| dot(&row, u))
    }

    fn transfer(&self, reaction: &Six) -> Six {
        std::array::from_fn(|j| {
            -(0..6)
                .map(|i| self.transform[i][j] * reaction[i])
                .sum::<f64>()
        })
    }
}

fn ports(
    net: &PipingNetwork,
    study: &RackStudy,
    id: &str,
    scale: f64,
) -> Result<Vec<Port>, String> {
    let rack = &study.frame;
    if !(1..=MAX_PORTS).contains(&study.attachments.len()) {
        return Err(format!("Expected 1–{MAX_PORTS} attachments"));
    }
    if !rack.constraints.is_empty()
        || rack.left_hand == Some(true)
        || !rack.connectors.is_empty()
        || !rack.plates.is_empty()
        || !rack.quads.is_empty()
        || !rack.quad9s.is_empty()
        || !rack.curved_beams.is_empty()
        || !rack.solid_shells.is_empty()
        || !rack.curved_shells.is_empty()
        || rack.elements.values().any(|e| e.elem_type != "frame")
        || rack.supports.values().any(|s| s.is_inclined == Some(true))
    {
        return Err("Use a right-handed straight frame rack without multipoint constraints or inclined supports".into());
    }
    for load in &rack.loads {
        match load {
            SolverLoad3D::Nodal(n) if n.bw.unwrap_or_default() == 0. => {}
            SolverLoad3D::Distributed(_)
            | SolverLoad3D::PointOnElement(_)
            | SolverLoad3D::Thermal(_) => {}
            SolverLoad3D::Bimoment(_) | SolverLoad3D::Nodal(_) => {
                return Err("Rack coupling excludes bimoments (six DOFs per node)".into());
            }
            _ => return Err("Rack coupling accepts only frame loads".into()),
        }
    }
    // Rack restraints hold a closed stop exactly at its gap.
    net.reject_line_stop_stiffness("Rack review")?;
    if !net.stress_data.bilinear_stops.is_empty()
        || !net.stress_data.one_way_dofs.is_empty()
        || !net.stress_data.fixed_dofs.is_empty()
        || !net.stress_data.node_links.is_empty()
        || net.nodes.iter().any(|n| n.imposed_displacement_m.is_some())
        || net
            .stress_data
            .cases
            .get(id)
            .is_some_and(|c| !c.movements.is_empty())
    {
        return Err("Rack review excludes prescribed movements, additional restraints, node links and bilinear stops".into());
    }
    let mut pipes = BTreeSet::new();
    let mut targets = BTreeSet::new();
    let mut ports = vec![];
    for a in &study.attachments {
        let (pipe, rack_id) = (a.pipe_node, a.rack_node);
        if !pipes.insert(pipe) || !targets.insert(rack_id) {
            return Err("Duplicate pipe or rack attachment".into());
        }
        let n = net
            .node(pipe)
            .ok_or_else(|| format!("Missing pipe node N{pipe}"))?;
        let (anchor, mu) = match n.support {
            SupportKind::Anchor => (true, 0.),
            SupportKind::Rest { friction } if friction.is_finite() && friction >= 0. => {
                (false, friction)
            }
            SupportKind::Guide {
                clearance_m,
                friction,
            }
            | SupportKind::LineStop {
                clearance_m,
                friction,
            } => {
                if !friction.is_finite()
                    || friction < 0.
                    || !clearance_m.is_finite()
                    || clearance_m < 0.
                {
                    return Err(format!("N{pipe}: rack guides and line stops require finite nonnegative friction and clearance"));
                }
                (false, friction)
            }
            SupportKind::Flexible {
                k_trans_kn_m: k,
                k_rot_knm_rad,
            } => {
                if k_rot_knm_rad != [0.; 3]
                    || k == [0.; 3]
                    || k.iter().any(|x| !x.is_finite() || *x < 0.)
                {
                    return Err(format!("N{pipe}: expected translational springs only with at least one positive stiffness"));
                }
                (false, 0.)
            }
            SupportKind::Spring {
                rate_kn_m,
                cold_load_kn,
            } => {
                if !(rate_kn_m > 0.
                    && rate_kn_m.is_finite()
                    && cold_load_kn.unwrap_or_default().is_finite())
                {
                    return Err(format!(
                        "N{pipe}: expected a positive spring rate and a finite cold load"
                    ));
                }
                (false, 0.)
            }
            _ => {
                return Err(format!(
                "N{pipe}: expected an anchor, rest, guide or line stop, or translational springs"
            ))
            }
        };
        if let Some(coef) = a.face_friction {
            if !matches!(
                n.support,
                SupportKind::Guide { .. } | SupportKind::LineStop { .. }
            ) || !coef.is_finite()
                || coef < 0.
            {
                return Err(format!("N{pipe}: faceFriction requires a guide or line stop and a finite nonnegative coefficient"));
            }
        }
        if scale > 0. && (mu > 0. || a.face_friction.unwrap_or_default() > 0.) {
            if study.friction_steps_per_leg.is_none() {
                return Err(format!("N{pipe}: set study.frictionStepsPerLeg (2–32) for friction. The default study is frictionless."));
            }
            if !matches!(n.support, SupportKind::Rest { .. })
                && study.tangential_stiffness_kn_m.is_none()
            {
                return Err(format!("N{pipe}: specify study.tangentialStiffnessKnM for friction on a guide or line stop to resolve shared sticking directions"));
            }
        }
        let r = rack
            .nodes
            .get(&rack_id.to_string())
            .filter(|n| n.id == rack_id)
            .ok_or_else(|| format!("Missing rack node {rack_id}"))?;
        if rack.supports.values().any(|s| s.node_id == rack_id) {
            return Err(format!("Rack attachment {rack_id} must have six free axes"));
        }
        let p = study.placement.point(n.position);
        let xyz = [r.x, r.y, r.z];
        if (0..3).any(|i| {
            let e = p[i] - xyz[i] - a.offset_m[i];
            !e.is_finite() || e.abs() > 1e-6
        }) {
            return Err(format!(
                "N{pipe}: placement and explicit offset do not match rack node {rack_id}"
            ));
        }
        let transform = std::array::from_fn(|i| {
            let mut axis = [0.; 6];
            axis[i] = 1.;
            let mut t = study.placement.load(axis);
            let arm = cross3(a.offset_m, [t[0], t[1], t[2]]);
            for j in 0..3 {
                t[j + 3] += arm[j];
            }
            t
        });
        ports.push(Port {
            pipe,
            rack: rack_id,
            anchor,
            mu,
            face_mu: a.face_friction,
            transform,
        });
    }
    if ports.iter().all(|p| !p.anchor) {
        return Err("Rack review needs a pipe anchor".into());
    }
    for n in &net.nodes {
        if !matches!(n.support, SupportKind::Free) && !pipes.contains(&n.id) {
            return Err(format!("Missing rack attachment for N{}", n.id));
        }
    }
    Ok(ports)
}

fn motion(result: &AnalysisResults3D, node: usize) -> Result<Six, String> {
    let d = result
        .displacements
        .iter()
        .find(|d| d.node_id == node)
        .ok_or_else(|| format!("No displacement for node {node}"))?;
    Ok([d.ux, d.uy, d.uz, d.rx, d.ry, d.rz])
}

fn solve(
    frame: &SolverInput3D,
    warnings: &mut BTreeSet<String>,
) -> Result<AnalysisResults3D, String> {
    let r = solve_3d(frame)?;
    for d in &r.structured_diagnostics {
        match d.severity {
            Severity::Error => return Err(d.message.clone()),
            Severity::Warning => {
                warnings.insert(d.message.clone());
            }
            Severity::Info => {}
        }
    }
    warnings.extend(r.diagnostics.iter().map(|d| d.message.clone()));
    warnings.extend(
        r.solver_diagnostics
            .iter()
            .filter(|d| d.severity != "info")
            .map(|d| d.message.clone()),
    );
    Ok(r)
}

fn prescribe(pipe: &mut SolverInput3D, port: &Port, u: Six) -> Result<(), String> {
    let s = pipe
        .supports
        .values_mut()
        .find(|s| s.node_id == port.pipe)
        .ok_or_else(|| format!("Missing compiled support N{}", port.pipe))?;
    s.dz = Some(u[2]);
    if port.anchor {
        s.dx = Some(u[0]);
        s.dy = Some(u[1]);
        s.drx = Some(u[3]);
        s.dry = Some(u[4]);
        s.drz = Some(u[5]);
    }
    Ok(())
}

fn reactions(r: &AnalysisResults3D, ports: &[Port], active: &[bool]) -> Result<Vec<Six>, String> {
    ports
        .iter()
        .zip(active)
        .map(|(p, &closed)| {
            if !closed {
                return Ok([0.; 6]);
            }
            let f = r
                .reactions
                .iter()
                .find(|f| f.node_id == p.pipe)
                .ok_or_else(|| format!("No reaction at N{}", p.pipe))?;
            Ok(if !p.anchor {
                [0., 0., f.fz, 0., 0., 0.]
            } else {
                [f.fx, f.fy, f.fz, f.mx, f.my, f.mz]
            })
        })
        .collect()
}

fn add_load(frame: &mut SolverInput3D, node_id: usize, [fx, fy, fz, mx, my, mz]: Six) {
    frame.loads.push(SolverLoad3D::Nodal(SolverNodalLoad3D {
        node_id,
        fx,
        fy,
        fz,
        mx,
        my,
        mz,
        bw: None,
    }));
}

struct Interface<'a> {
    ports: &'a [Port],
    frame: &'a SolverInput3D,
    k: &'a [f64],
    f: &'a [f64],
}

impl Interface<'_> {
    // Stiffness is independent of the applied loads. The incremental solve keeps
    // only anchors constrained and reuses this matrix for all influence columns.
    fn stiffness(&self, pipe: &SolverInput3D, active: &[bool]) -> Result<Vec<f64>, String> {
        let ports = self.ports;
        let n = self.f.len();
        let mut k = self.k.to_vec();
        let mut trial = BTreeSet::new();
        // Unit support motions on the unloaded pipe give columns of Kp. Transform
        // both the test and trial DOFs. A free rest contributes no stiffness.
        let mut unit = pipe.clone();
        unit.loads.clear();
        for (i, p) in ports.iter().enumerate().filter(|(i, _)| active[*i]) {
            for axis in 0..6 {
                if !p.anchor && axis != 2 {
                    continue;
                }
                let mut u = [0.; 6];
                u[axis] = 1.;
                prescribe(&mut unit, p, u)?;
                let column = reactions(&solve(&unit, &mut trial)?, ports, active)?;
                prescribe(&mut unit, p, [0.; 6])?;
                for (j, other) in ports.iter().enumerate() {
                    let neg = other.transfer(&column[j]);
                    for a in 0..6 {
                        for b in 0..6 {
                            k[(6 * j + a) * n + 6 * i + b] -= neg[a] * p.transform[axis][b];
                        }
                    }
                }
            }
        }
        Ok(k)
    }

    fn equilibrium(
        &self,
        base: &SolverInput3D,
        label: &'static str,
        // External rest actions on the released frame and its cached stiffness.
        applied: Option<(&[Six], &[f64])>,
        warnings: &mut BTreeSet<String>,
    ) -> Result<RackCase, String> {
        let ports = self.ports;
        let n = self.f.len();
        let mut active: Vec<_> = ports
            .iter()
            .map(|p| applied.is_none() || p.anchor)
            .collect();
        let mut visited = BTreeSet::new();
        for iterations in 1..=4 * ports.len() + 4 {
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
            // Warnings from unit motions or rejected contact sets do not describe
            // the physical solution. Hard errors still abort the calculation.
            let mut trial = BTreeSet::new();
            let mut k = if let Some((actions, cached)) = applied {
                for (p, &force) in ports.iter().zip(actions).filter(|(p, _)| !p.anchor) {
                    add_load(&mut pipe, p.pipe, force);
                }
                cached.to_vec()
            } else {
                self.stiffness(&pipe, &active)?
            };
            let recover = |result: &AnalysisResults3D| -> Result<Vec<Six>, String> {
                let mut values = reactions(result, ports, &active)?;
                if let Some((actions, _)) = applied {
                    for (i, _) in ports.iter().enumerate().filter(|(_, p)| !p.anchor) {
                        values[i] = actions[i];
                    }
                }
                Ok(values)
            };
            let r0 = recover(&solve(&pipe, &mut trial)?)?;
            let mut rhs = self.f.to_vec();
            for (i, p) in ports.iter().enumerate() {
                let load = p.transfer(&r0[i]);
                for j in 0..6 {
                    rhs[6 * i + j] += load[j];
                }
            }
            let q = cholesky_solve(&mut k, &rhs, n)
                .ok_or("Singular or unstable pipe/rack interface")?;
            if !q.iter().all(|x| x.is_finite()) {
                return Err("Non-finite interface motion".into());
            }
            for (i, p) in ports.iter().enumerate().filter(|(i, _)| active[*i]) {
                let u = std::array::from_fn(|a| q[6 * i + a]);
                prescribe(&mut pipe, p, p.motion(&u))?;
            }
            let mut accepted = BTreeSet::new();
            let piping = solve(&pipe, &mut accepted)?;
            let on_pipe = recover(&piping)?;
            let mut rack = self.frame.clone();
            let mut loads = vec![];
            for (p, r) in ports.iter().zip(&on_pipe) {
                let load = p.transfer(r);
                add_load(&mut rack, p.rack, load);
                loads.extend(load);
            }
            let mut structure = solve(&rack, &mut accepted)?;
            let mut case = RackCase {
                label,
                cycle: None,
                iterations,
                connections: vec![],
                second_order: None,
                member_forces: std::mem::take(&mut structure.element_forces),
                max_force_residual_kn: 0.,
                max_moment_residual_knm: 0.,
                max_rotation_residual_rad: 0.,
                max_translation_residual_m: 0.,
            };
            let mut change = None;
            for (i, p) in ports.iter().enumerate() {
                let rack_motion = motion(&structure, p.rack)?;
                let pipe_motion = motion(&piping, p.pipe)?;
                let seat_motion = p.motion(&rack_motion);
                let clearance = pipe_motion[2] - seat_motion[2];
                for a in 0..6 {
                    let j = 6 * i + a;
                    let balance = self.k[j * n..(j + 1) * n]
                        .iter()
                        .zip(&q)
                        .map(|(v, u)| v * u)
                        .sum::<f64>()
                        - self.f[j]
                        - loads[j];
                    let mut error = (rack_motion[a] - q[j]).abs();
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
                        case.max_translation_residual_m =
                            case.max_translation_residual_m.max(error);
                    } else {
                        case.max_moment_residual_knm =
                            case.max_moment_residual_knm.max(balance.abs());
                        case.max_rotation_residual_rad = case.max_rotation_residual_rad.max(error);
                    }
                }
                if !p.anchor
                    && ((active[i] && on_pipe[i][2] < -ACTION_TOL)
                        || (!active[i] && clearance < -MOTION_TOL))
                {
                    change.get_or_insert(i);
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
                    clearance_m: clearance,
                    restraints: vec![],
                    pipe_motion,
                    rack_motion,
                    seat_motion,
                    on_pipe: on_pipe[i],
                    on_rack: p.transfer(&on_pipe[i]),
                });
            }
            if case.max_force_residual_kn.max(case.max_moment_residual_knm) > ACTION_TOL
                || case
                    .max_translation_residual_m
                    .max(case.max_rotation_residual_rad)
                    > MOTION_TOL
            {
                return Err(format!(
                    "{label}: pipe/rack equilibrium or motion residual exceeded tolerance"
                ));
            }
            if applied.is_some() {
                // The contact law is checked by the incremental solver. Influence
                // columns are allowed to penetrate or carry arbitrary forces.
                warnings.extend(accepted);
                return Ok(case);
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
            warnings.extend(accepted);
            return Ok(case);
        }
        Err(format!("{label}: rack support contact did not converge"))
    }
}

struct Flexibility<'a> {
    movable: Vec<(usize, &'a Port)>,
    stiffness: Vec<f64>,
    /// Relative motion per unit force on the pipe and opposite wrench on the rack.
    compliance: Vec<f64>,
    sus: Vec<f64>,
    ope: Vec<f64>,
}

fn relative(case: &RackCase) -> Vec<f64> {
    case.connections
        .iter()
        .filter(|c| c.state != "anchor")
        .flat_map(|c| (0..3).map(|i| c.pipe_motion[i] - c.seat_motion[i]))
        .collect()
}

impl Interface<'_> {
    // Release all non-anchor attachments. Apply unit force pairs in the
    // three plant directions, including the equal and opposite rack wrench.
    fn flexibility(
        &self,
        sus: &SolverInput3D,
        ope: &SolverInput3D,
    ) -> Result<Flexibility<'_>, String> {
        let movable: Vec<_> = self
            .ports
            .iter()
            .enumerate()
            .filter(|(_, p)| !p.anchor)
            .collect();
        let mut released = sus.clone();
        released
            .supports
            .retain(|_, s| !movable.iter().any(|(_, p)| p.pipe == s.node_id));
        let fixed: Vec<_> = self.ports.iter().map(|p| p.anchor).collect();
        let k = self.stiffness(&released, &fixed)?;
        let mut actions = vec![[0.; 6]; self.ports.len()];
        let mut trial = BTreeSet::new();
        let free_sus = relative(&self.equilibrium(sus, "SUS", Some((&actions, &k)), &mut trial)?);
        let free_ope = relative(&self.equilibrium(ope, "OPE", Some((&actions, &k)), &mut trial)?);
        // The two cases share their stiffness. Unit columns are unloaded on both sides.
        released.loads.clear();
        let mut bare = self.frame.clone();
        bare.loads.clear();
        let zero = vec![0.; self.f.len()];
        let unloaded = Interface {
            frame: &bare,
            f: &zero,
            ..*self
        };
        let n = 3 * movable.len();
        let mut compliance = vec![0.; n * n];
        for col in 0..n {
            let port = movable[col / 3].0;
            actions[port][col % 3] = 1.;
            let unit = unloaded.equilibrium(&released, "Unit", Some((&actions, &k)), &mut trial)?;
            actions[port][col % 3] = 0.;
            for (row, v) in relative(&unit).into_iter().enumerate() {
                compliance[row * n + col] = v;
            }
        }
        for i in 0..n {
            if compliance[i * n + i] <= 0.
                || (0..n).any(|j| {
                    !compliance[i * n + j].is_finite()
                        || (compliance[i * n + j] - compliance[j * n + i]).abs() > MOTION_TOL
                })
            {
                return Err("Invalid or nonreciprocal rack contact flexibility".into());
            }
        }
        Ok(Flexibility {
            movable,
            stiffness: k,
            compliance,
            sus: free_sus,
            ope: free_ope,
        })
    }
}

/// Couple a specified rack load case to SUS and OPE. No stress verdict.
pub fn review(
    net: &PipingNetwork,
    condition_id: &str,
    study: &RackStudy,
) -> Result<RackReview, String> {
    review_with(net, condition_id, study, false)
}

/// Optional diagnostic: the same coupling with rack P-Delta feedback.
/// The pipe stays linear. Anchors and frictionless rests, guides, line stops
/// (with clearance relative to the moving seat) and linear springs. No friction,
/// no member screen. No verdict.
pub fn review_second_order(
    net: &PipingNetwork,
    condition_id: &str,
    study: &RackStudy,
) -> Result<RackReview, String> {
    review_with(net, condition_id, study, true)
}

/// `second_order` selects the rack P-Delta feedback. False keeps the linear path.
pub fn review_with(
    net: &PipingNetwork,
    condition_id: &str,
    study: &RackStudy,
    second_order: bool,
) -> Result<RackReview, String> {
    if second_order && study.member_screen.is_some() {
        return Err("rackSecondOrder excludes memberScreen. Its limits screen linear member forces.".into());
    }
    if let Some(screen) = &study.member_screen {
        screen.validate(&study.frame)?;
    }
    let mut result = solve_study(net, condition_id, study, second_order)?;
    if let Some(screen) = &study.member_screen {
        result.member_screen = Some(screen.run(net, study, &result)?);
        result.warnings.push("Member limits are project inputs. Screening covers case endpoints only. Intermediate friction steps, code interaction, stability and connections are outside this check.".into());
    }
    for case in &mut result.cases {
        case.member_forces = Vec::new();
    }
    Ok(result)
}

fn solve_study(
    net: &PipingNetwork,
    condition_id: &str,
    study: &RackStudy,
    second_order: bool,
) -> Result<RackReview, String> {
    if let Err(errors) = piping_ir::validate_network(net) {
        // A stand-alone stress review does not need a hydraulic boundary.
        if let Some(error) = errors
            .iter()
            .find(|e| !matches!(e, piping_ir::ValidationError::NoFixedHeadNode))
        {
            return Err(format!("Invalid pipe network: {error:?}"));
        }
    }
    let cond = condition(net, condition_id)?;
    let scale = net
        .stress_data
        .cases
        .get(condition_id)
        .and_then(|case| case.friction_multiplier)
        .unwrap_or(1.);
    if !scale.is_finite() || scale < 0. {
        return Err(format!(
            "Condition {condition_id}: frictionMultiplier must be finite and nonnegative"
        ));
    }
    let mut ports = ports(net, study, condition_id, scale)?;
    // Check the nominal coefficients first. A zero-multiplier companion case can
    // reuse the same study and sampling grid as the rough case.
    if let Some(steps) = study.friction_steps_per_leg {
        if !(2..=32).contains(&steps)
            || !ports
                .iter()
                .any(|p| p.mu > 0. || p.face_mu.unwrap_or_default() > 0.)
        {
            return Err("frictionStepsPerLeg requires 2–32 steps and at least one contact with positive friction".into());
        }
    }
    // Rack contact uses the compiler's axes but its own Coulomb equations.
    // Scale each surface exactly once, including explicitly specified faces.
    for port in &mut ports {
        port.mu *= scale;
        port.face_mu = port.face_mu.map(|v| v * scale);
        if !port.mu.is_finite() || port.face_mu.is_some_and(|v| !v.is_finite()) {
            return Err(format!(
                "N{}: frictionMultiplier overflows the contact coefficient",
                port.pipe
            ));
        }
    }
    for (&node, &gap) in &net.stress_data.guide_stops {
        if !(gap.is_finite()
            && gap >= 0.
            && net
                .node(node)
                .is_some_and(|n| matches!(n.support, SupportKind::Guide { .. })))
        {
            return Err(format!(
                "N{node}: expected a guide with finite nonnegative axial stop clearance"
            ));
        }
    }
    let mixed = net.nodes.iter().any(|n| {
        matches!(
            n.support,
            SupportKind::Guide { .. }
                | SupportKind::LineStop { .. }
                | SupportKind::Spring { .. }
                | SupportKind::Flexible { .. }
        )
    });
    if study.friction_steps_per_leg.is_none()
        && (study.friction_cycles.is_some() || study.tangential_stiffness_kn_m.is_some())
    {
        return Err("Friction options require frictionStepsPerLeg".into());
    }
    if !(1..=4).contains(&study.friction_cycles.unwrap_or(1)) {
        return Err("frictionCycles must be between 1 and 4".into());
    }
    if study
        .tangential_stiffness_kn_m
        .is_some_and(|k| !k.is_finite() || k <= 0. || !(1. / k).is_finite())
    {
        return Err("tangentialStiffnessKnM must be finite and positive".into());
    }
    if second_order && study.friction_steps_per_leg.is_some() {
        return Err("rackSecondOrder is frictionless. Friction (frictionStepsPerLeg) is not supported with rack P-Delta feedback.".into());
    }
    let mixed = mixed || study.friction_steps_per_leg.is_some();
    let opts = StressOptions {
        // Use the compiler's gap axes even for oblique runs and risers.
        use_nonlinear_contact: mixed,
        enable_bourdon: study.enable_bourdon,
        ..Default::default()
    };
    let mut model = if mixed {
        // The spring law below applies the preset between the frames. Omit the
        // compiler's ground-based nodal preload so it is never counted twice.
        let mut released = net.clone();
        for n in &mut released.nodes {
            if let SupportKind::Spring { cold_load_kn, .. } = &mut n.support {
                *cold_load_kn = None;
            }
        }
        compile_frame(&released, cond, &opts, FrameMode::StaticRack)?
    } else {
        compile_frame(net, cond, &opts, FrameMode::StaticRack)?
    };
    if mixed {
        for frame in [&mut model.sus_input, &mut model.ope_input] {
            frame
                .nodes
                .retain(|_, n| !model.ground_to_pipe.contains_key(&n.id));
            frame
                .supports
                .retain(|_, s| !model.ground_to_pipe.contains_key(&s.node_id));
        }
    } else if !model.gap_elements.is_empty() {
        return Err("Unexpected pipe restraint in rack review".into());
    }
    let rack_nodes: Vec<_> = ports.iter().map(|p| p.rack).collect();
    let reduced = guyan_reduce_3d(&GuyanInput3D {
        solver: study.frame.clone(),
        boundary_nodes: rack_nodes.clone(),
    })?;
    let numbering = DofNumbering::build_3d(&study.frame);
    let n = 6 * ports.len();
    if reduced.n_boundary != n
        || reduced.k_condensed.len() != n * n
        || reduced.f_condensed.len() != n
    {
        return Err("Expected six independent degrees of freedom at each rack node".into());
    }
    let mut order = vec![];
    for &node in &rack_nodes {
        for a in 0..6 {
            let index = numbering
                .global_dof(node, a)
                .and_then(|d| reduced.boundary_dofs.iter().position(|&b| b == d))
                .ok_or("Unmapped rack degree of freedom")?;
            order.push(index);
        }
    }
    let stiffness: Vec<_> = order
        .iter()
        .flat_map(|&i| order.iter().map(move |&j| i * n + j))
        .map(|ij| reduced.k_condensed[ij])
        .collect();
    let condensed_load: Vec<_> = order.iter().map(|&i| reduced.f_condensed[i]).collect();
    let mut warnings: BTreeSet<_> = std::mem::take(&mut model.warnings).into_iter().collect();
    if scale != 1. {
        warnings.insert(format!(
            "Condition {condition_id} scales bearing and face friction by {scale}."
        ));
    }

    warnings.insert("Pipe stiffness and reactions use the reference modulus without hot modulus scaling. Include rack self-weight explicitly in the frame loads.".into());
    for d in reduced.structured_diagnostics {
        if d.severity == Severity::Error {
            return Err(d.message);
        }
        if d.severity == Severity::Warning {
            warnings.insert(d.message);
        }
    }
    let interface = Interface {
        ports: &ports,
        frame: &study.frame,
        k: &stiffness,
        f: &condensed_load,
    };
    let (cases, friction_history) = if let Some(steps) = study.friction_steps_per_leg {
        let (cases, path) = interface.path(net, &model, study, steps, &mut warnings)?;
        (cases, Some(path))
    } else if mixed && second_order {
        warnings.insert("Diagnostic only. Rack P-Delta (small displacement, consistent geometric stiffness) coupled to a linear pipe with rigid anchors, frictionless rests, guides and line stops with their clearance, and linear spring hangers, all acting on pipe travel relative to the moving rack seat. The condensed stiffness and load are the linear seed. No stability, stress, travel or capacity verdict.".into());
        (
            interface.second_order_restrained(net, &model, &mut warnings)?,
            None,
        )
    } else if mixed {
        warnings.insert("Diagnostic only. Frictionless rigid contacts and linear spring hangers act on pipe motion relative to the moving rack seat. No stress, travel or capacity verdict.".into());
        (interface.restrained(net, &model, &mut warnings)?, None)
    } else if second_order {
        warnings.insert("Diagnostic only. Rack P-Delta (small displacement, consistent geometric stiffness) coupled to a linear pipe with rigid anchors and frictionless vertical rests. The condensed stiffness and load are the linear seed. No stability, stress or capacity verdict.".into());
        let mut cases = vec![];
        for (frame, label) in [(&model.sus_input, "SUS"), (&model.ope_input, "OPE")] {
            cases.push(interface.second_order(frame, label, &mut warnings)?);
        }
        (cases, None)
    } else {
        warnings.insert("Diagnostic only. Linear frame equilibrium with rigid anchors and frictionless vertical rests. No stress or capacity verdict.".into());
        (
            vec![
                interface.equilibrium(&model.sus_input, "SUS", None, &mut warnings)?,
                interface.equilibrium(&model.ope_input, "OPE", None, &mut warnings)?,
            ],
            None,
        )
    };
    // Sort the engine hash tables before hashing so a JSON round trip keeps its identity.
    // The linear identity is unchanged. The feedback option is part of the second-order identity.
    let value = if second_order {
        serde_json::to_value((condition_id, study, "rackSecondOrder"))
    } else {
        serde_json::to_value((condition_id, study))
    }
    .map_err(|e| e.to_string())?;
    let hash = serde_json::to_vec(&value)
        .map_err(|e| e.to_string())?
        .into_iter()
        .fold(0xcbf2_9ce4_8422_2325_u64, |h, b| {
            (h ^ u64::from(b)).wrapping_mul(0x0000_0100_0000_01b3)
        });
    Ok(RackReview {
        condition_id: condition_id.into(),
        network_fingerprint: network_fingerprint(net),
        study_fingerprint: format!("{hash:016x}"),
        rack_nodes,
        stiffness,
        condensed_load,
        cases,
        member_screen: None,
        friction_history,
        warnings: warnings.into_iter().collect(),
    })
}
