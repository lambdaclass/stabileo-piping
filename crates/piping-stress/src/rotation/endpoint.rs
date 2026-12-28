//! Full-load support compatibility for the 3D mechanical review.
use crate::bilinear::{axis, Stop};
use dedaliano_engine::{
    solver::{linear::solve_3d, solve_corotational_3d},
    types::{
        AnalysisResults3D, CorotationalResult3D, SolverInput3D, SolverLoad3D, SolverNodalLoad3D,
    },
};
use piping_ir::NodeId;
use serde::Serialize;
use std::collections::BTreeSet;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrescribedTranslation {
    pub node_id: NodeId,
    pub dof: usize,
    pub target_m: f64,
    pub residual_m: f64,
    /// Reaction on the pipe, including the auxiliary spring.
    pub reaction_kn: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StopResponse {
    pub node_id: NodeId,
    pub dof: usize,
    /// m or rad
    pub travel: f64,
    /// kN or kN m, support acting on the pipe.
    pub reaction: f64,
    pub branch: i8,
    pub linear_branch: i8,
}

pub(super) struct Comparison {
    pub result: CorotationalResult3D,
    pub linear: AnalysisResults3D,
    pub translations: Vec<PrescribedTranslation>,
    pub stops: Vec<StopResponse>,
}

fn check_hinges(frame: &SolverInput3D, stops: &[Stop]) -> Result<(), String> {
    for s in frame.supports.values() {
        // Only one free rotation makes its scalar component a physical
        // rotation about the fixed ground axis, including after release.
        let mut hinges = stops.iter().filter(|t| t.node == s.node_id && t.dof >= 3);
        let hinge = hinges.next().map(|t| t.dof - 3);
        let fixed = [s.rrx, s.rry, s.rrz];
        if hinges.next().is_some() || hinge.is_some_and(|i| (0..3).any(|j| i != j && !fixed[j])) {
            return Err(format!("N{}: a bilinear hinge requires both other rotations fixed and only one rotational stop.", s.node_id));
        }
        if [s.krx, s.kry, s.krz]
            .iter()
            .enumerate()
            .any(|(i, k)| Some(i) != hinge && k.is_some_and(|k| k != 0.))
        {
            return Err(
                "3D rotation review excludes rotational springs outside a grounded bilinear hinge."
                    .into(),
            );
        }
        if hinge.is_none() && (s.rrx != s.rry || s.rry != s.rrz) {
            return Err("3D rotation review excludes partial rotational restraints outside a grounded bilinear hinge.".into());
        }
    }
    Ok(())
}

fn reaction(result: &AnalysisResults3D, node: usize, dof: usize) -> Result<f64, String> {
    result
        .reactions
        .iter()
        .find(|r| r.node_id == node)
        .map(|r| [r.fx, r.fy, r.fz, r.mx, r.my, r.mz][dof])
        .filter(|v| v.is_finite())
        .ok_or_else(|| format!("N{node}: missing or invalid support reaction on DOF {dof}"))
}

fn travel(result: &AnalysisResults3D, node: usize, dof: usize) -> Result<f64, String> {
    result
        .displacements
        .iter()
        .find(|d| d.node_id == node)
        .map(|d| [d.ux, d.uy, d.uz, d.rx, d.ry, d.rz][dof])
        .filter(|v| v.is_finite())
        .ok_or_else(|| format!("N{node}: missing or invalid travel on DOF {dof}"))
}

struct Control {
    row: PrescribedTranslation,
    stiffness: f64,
}

impl Control {
    fn prepare(frame: &SolverInput3D, linear: &AnalysisResults3D) -> Result<Vec<Self>, String> {
        let mut controls = vec![];
        for s in frame.supports.values() {
            for (dof, value) in [s.dx, s.dy, s.dz].into_iter().enumerate() {
                let Some(target_m) = value.filter(|v| *v != 0.) else {
                    continue;
                };
                if s.is_inclined == Some(true)
                    || ![s.rx, s.ry, s.rz][dof]
                    || [s.kx, s.ky, s.kz][dof].is_some()
                {
                    return Err(
                        "Prescribed translations require fixed, global support axes.".into(),
                    );
                }
                let node_id = s.node_id;
                let reaction_kn = reaction(linear, node_id, dof)?;
                controls.push(Self {
                    row: PrescribedTranslation {
                        node_id,
                        dof,
                        target_m,
                        residual_m: 0.,
                        reaction_kn,
                    },
                    // Approximate a useful force scale from the linear solution.
                    // The accepted travel is checked independently below.
                    stiffness: (reaction_kn / target_m).abs().clamp(1e3, 1e7),
                });
            }
        }
        controls.sort_by_key(|c| (c.row.node_id, c.row.dof));
        Ok(controls)
    }

    // Augmented Lagrangian. The total force at this DOF is lambda + k(d-u),
    // so even a mechanism under force control can have a well-defined solution.
    fn apply(&self, frame: &mut SolverInput3D) -> Result<f64, String> {
        let row = &self.row;
        let s = frame
            .supports
            .values_mut()
            .find(|s| s.node_id == row.node_id)
            .ok_or("Missing movement support")?;
        let (held, spring, imposed) = axis(s, row.dof);
        *held = false;
        *spring = Some(self.stiffness);
        *imposed = None;
        let mut f = [0.; 3];
        let force = self.stiffness * row.target_m + row.reaction_kn;
        if !force.is_finite() {
            return Err("Invalid translation control force".into());
        }
        f[row.dof] = force;
        frame.loads.push(SolverLoad3D::Nodal(SolverNodalLoad3D {
            node_id: row.node_id,
            fx: f[0],
            fy: f[1],
            fz: f[2],
            mx: 0.,
            my: 0.,
            mz: 0.,
            bw: None,
        }));
        Ok(force)
    }

    fn update(&mut self, result: &AnalysisResults3D) -> Result<bool, String> {
        let row = &mut self.row;
        let old = row.residual_m.abs();
        row.residual_m = travel(result, row.node_id, row.dof)? - row.target_m;
        row.reaction_kn -= self.stiffness * row.residual_m;
        if !row.reaction_kn.is_finite() {
            return Err("Invalid translation reaction".into());
        }
        let settled = row.residual_m.abs() <= 1e-10 + 1e-9 * row.target_m.abs();
        // Grow the auxiliary stiffness only for slowly contracting constraints.
        if !settled && old > 0. && row.residual_m.abs() > 0.5 * old {
            self.stiffness = (self.stiffness * 4.).min(1e7);
        }
        Ok(settled)
    }
}

fn controlled_solve(
    frame: &SolverInput3D,
    controls: &mut [Control],
    increments: usize,
    iterations: &mut usize,
) -> Result<CorotationalResult3D, String> {
    for _ in 0..32 {
        let mut trial = frame.clone();
        let mut control_norm = 0_f64;
        for control in controls.iter() {
            control_norm = control_norm.hypot(control.apply(&mut trial)?);
        }
        // Keep the auxiliary loads from diluting the equilibrium test.
        let tolerance = 1e-7 / control_norm.max(1.);
        let result = solve_corotational_3d(&trial, 60, tolerance, increments, false)?;
        *iterations += result.iterations;
        if !result.converged || result.load_factor != 1. {
            return Err(format!("Rotation review stopped at {:.2}% load. Partial solution withheld. Check stability, member resolution and load increments.",result.load_factor*100.));
        }
        let mut settled = true;
        for control in controls.iter_mut() {
            settled &= control.update(&result.results)?;
        }
        if settled {
            return Ok(result);
        }
    }
    Err("Rotation review could not satisfy prescribed translations. Results withheld.".into())
}

// Each geometry must pass its own signed branch checks on its own full-load
// solution. The linear model supplies an initial guess for the second solve.
fn settle<T>(
    frame: &SolverInput3D,
    stops: &[Stop],
    mut branches: Vec<i8>,
    mut solve: impl FnMut(&SolverInput3D) -> Result<T, String>,
    results: impl Fn(&mut T) -> &mut AnalysisResults3D,
) -> Result<(T, Vec<i8>), String> {
    let mut seen = BTreeSet::new();
    for _ in 0..(4 * stops.len() + 8).min(80) {
        if !seen.insert(branches.clone()) {
            return Err("Rotation review: bilinear branch cycle, results withheld.".into());
        }
        let mut trial = frame.clone();
        for (s, &branch) in stops.iter().zip(&branches) {
            s.assemble(&mut trial, branch, 0.);
        }
        let mut out = solve(&trial)?;
        let next = stops
            .iter()
            .zip(&branches)
            .map(|(s, &branch)| s.check(results(&mut out), branch, 0.))
            .collect::<Result<Vec<_>, _>>()?;
        if next == branches {
            return Ok((out, branches));
        }
        branches = next;
    }
    Err("Rotation review: bilinear branch limit, results withheld.".into())
}

pub(super) fn compare(
    frame: &SolverInput3D,
    stops: &[Stop],
    increments: usize,
) -> Result<Comparison, String> {
    check_hinges(frame, stops)?;
    let (linear, initial) = settle(frame, stops, vec![0; stops.len()], solve_3d, |r| r)?;
    let mut controls = Control::prepare(frame, &linear)?;
    let mut iterations = 0;
    let (mut result, branches) = settle(
        frame,
        stops,
        initial.clone(),
        |trial| controlled_solve(trial, &mut controls, increments, &mut iterations),
        |r| &mut r.results,
    )?;
    result.iterations = iterations;
    let mut responses = vec![];
    for ((s, branch), linear_branch) in stops.iter().zip(branches).zip(initial) {
        responses.push(StopResponse {
            node_id: s.node,
            dof: s.dof,
            branch,
            linear_branch,
            travel: travel(&result.results, s.node, s.dof)?,
            reaction: reaction(&result.results, s.node, s.dof)?,
        });
    }
    responses.sort_by_key(|r| (r.node_id, r.dof));
    Ok(Comparison {
        result,
        linear,
        stops: responses,
        translations: controls.into_iter().map(|c| c.row).collect(),
    })
}
