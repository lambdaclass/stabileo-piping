//! Static, small-displacement rack/pipe equilibrium. Diagnostic only.
//! K_r q + Tᵀ r(T q) = f_r, where r is the support action on the pipe.
//! For a fixed contact set r is affine. Solve the interface system directly,
//! then re-solve both frames independently and check compatibility and balance.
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
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RackStudy {
    pub frame: SolverInput3D,
    pub attachments: Vec<Attachment>,
    #[serde(default)]
    pub placement: StabileoPlacement,
    #[serde(default)]
    pub enable_bourdon: bool,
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
    pub warnings: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RackCase {
    pub label: &'static str,
    pub iterations: usize,
    pub max_force_residual_kn: f64,
    pub max_moment_residual_knm: f64,
    pub max_translation_residual_m: f64,
    pub max_rotation_residual_rad: f64,
    pub connections: Vec<Connection>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub pipe_node: usize,
    pub rack_node: usize,
    pub state: &'static str,
    pub clearance_m: f64,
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
    rest: bool,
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

fn ports(net: &PipingNetwork, study: &RackStudy, id: &str) -> Result<Vec<Port>, String> {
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
        let rest = match n.support {
            SupportKind::Anchor => false,
            SupportKind::Rest { friction: 0. } => true,
            _ => {
                return Err(format!(
                    "N{pipe}: rack review supports anchors and frictionless rests only"
                ))
            }
        };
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
            rest,
            transform,
        });
    }
    if ports.iter().all(|p| p.rest) {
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
    if !port.rest {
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
            Ok(if p.rest {
                [0., 0., f.fz, 0., 0., 0.]
            } else {
                [f.fx, f.fy, f.fz, f.mx, f.my, f.mz]
            })
        })
        .collect()
}

struct Interface<'a> {
    ports: &'a [Port],
    frame: &'a SolverInput3D,
    k: &'a [f64],
    f: &'a [f64],
}

impl Interface<'_> {
    fn equilibrium(
        &self,
        base: &SolverInput3D,
        label: &'static str,
        warnings: &mut BTreeSet<String>,
    ) -> Result<RackCase, String> {
        let ports = self.ports;
        let n = self.f.len();
        let mut active = vec![true; ports.len()];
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
            let r0 = reactions(&solve(&pipe, &mut trial)?, ports, &active)?;
            let mut rhs = self.f.to_vec();
            let mut k = self.k.to_vec();
            for (i, p) in ports.iter().enumerate() {
                let load = p.transfer(&r0[i]);
                for j in 0..6 {
                    rhs[6 * i + j] += load[j];
                }
            }
            // Unit support motions on the unloaded pipe give columns of Kp. Transform
            // both the test and trial DOFs. A free rest contributes no stiffness.
            let mut unit = pipe.clone();
            unit.loads.clear();
            for (i, p) in ports.iter().enumerate().filter(|(i, _)| active[*i]) {
                for axis in 0..6 {
                    if p.rest && axis != 2 {
                        continue;
                    }
                    let mut u = [0.; 6];
                    u[axis] = 1.;
                    prescribe(&mut unit, p, u)?;
                    let column = reactions(&solve(&unit, &mut trial)?, ports, &active)?;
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
            let on_pipe = reactions(&piping, ports, &active)?;
            let mut rack = self.frame.clone();
            let mut loads = vec![];
            for (p, r) in ports.iter().zip(&on_pipe) {
                let load = p.transfer(r);
                let [fx, fy, fz, mx, my, mz] = load;
                rack.loads.push(SolverLoad3D::Nodal(SolverNodalLoad3D {
                    node_id: p.rack,
                    fx,
                    fy,
                    fz,
                    mx,
                    my,
                    mz,
                    bw: None,
                }));
                loads.extend(load);
            }
            let structure = solve(&rack, &mut accepted)?;
            let mut case = RackCase {
                label,
                iterations,
                connections: vec![],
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
                    if active[i] && (!p.rest || a == 2) {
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
                if p.rest
                    && ((active[i] && on_pipe[i][2] < -ACTION_TOL)
                        || (!active[i] && clearance < -MOTION_TOL))
                {
                    change.get_or_insert(i);
                }
                let state = if !p.rest {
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

/// Couple a specified rack load case to SUS and OPE independently. No stress verdict.
pub fn review(
    net: &PipingNetwork,
    condition_id: &str,
    study: &RackStudy,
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
    let ports = ports(net, study, condition_id)?;
    let opts = StressOptions {
        use_nonlinear_contact: false,
        enable_bourdon: study.enable_bourdon,
        ..Default::default()
    };
    let model = compile_frame(net, cond, &opts, FrameMode::StaticRack)?;
    if !model.gap_elements.is_empty() {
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
    let mut warnings: BTreeSet<_> = model.warnings.into_iter().collect();
    warnings.insert("Diagnostic only. Linear frame equilibrium with rigid anchors and frictionless vertical rests. No stress or capacity verdict.".into());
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
    let cases = vec![
        interface.equilibrium(&model.sus_input, "SUS", &mut warnings)?,
        interface.equilibrium(&model.ope_input, "OPE", &mut warnings)?,
    ];
    // Sort the engine hash tables before hashing so a JSON round trip keeps its identity.
    let value = serde_json::to_value((condition_id, study)).map_err(|e| e.to_string())?;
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
        warnings: warnings.into_iter().collect(),
    })
}
