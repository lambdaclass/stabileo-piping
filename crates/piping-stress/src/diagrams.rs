//! Section actions on a single piping edge, kept separate at every local-axis change.
use crate::{check::solve_solution, StressOptions};
use dedaliano_engine::postprocess::diagrams_3d::{checked_diagram_value_3d, DIAGRAM_KINDS_3D};
use piping_ir::PipingNetwork;
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberDiagram {
    pub cases: Vec<DiagramCase>,
    pub warnings: Vec<String>,
}

#[derive(Serialize)]
pub struct DiagramCase {
    pub label: &'static str,
    pub members: Vec<MemberActions>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberActions {
    pub member_id: usize,
    pub length_m: f64,
    pub start_m: [f64; 3],
    pub end_m: [f64; 3],
    pub bend: bool,
    /// Member x, y, z unit vectors in plant coordinates.
    pub local_axes: [[f64; 3]; 3],
    /// [distance from member i in metres, signed action in kN or kN m].
    pub cuts: BTreeMap<&'static str, Vec<[f64; 2]>>,
}

pub fn member_diagram(
    net: &PipingNetwork,
    condition: &str,
    edge: usize,
) -> Result<MemberDiagram, String> {
    let cond = net
        .conditions
        .iter()
        .find(|c| c.id == condition)
        .ok_or("Unknown operating condition")?;
    if !net.edges.iter().any(|e| e.id == edge) {
        return Err(format!("Unknown edge E{edge}"));
    }
    if !net.stress_data.bilinear_stops.is_empty() {
        return Err("Member diagrams do not support bilinear stops.".into());
    }
    let solution = solve_solution(net, cond, &StressOptions::default(), false)?;
    let model = &solution.compiled;
    let frame = &model.ope_input;
    let case = solution.cases.first().ok_or("No stress solution")?;
    if !case.converged {
        return Err("Support contact did not converge. Member actions are unavailable.".into());
    }
    let mut states = vec![
        ("OPE", &case.ope),
        (
            "SUS · installed",
            case.sus_installed.as_ref().unwrap_or(&case.sus),
        ),
    ];
    if case.sus_installed.is_some() {
        states.push(("SUS · held", &case.sus));
    }
    let mut cases = Vec::new();
    for (label, result) in states {
        let mut members = vec![];
        for meta in model.elements.iter().filter(|m| m.edge_id == edge) {
            let id = meta.solver_element_id;
            let ef = result
                .element_forces
                .iter()
                .find(|f| f.element_id == id)
                .ok_or_else(|| format!("Missing actions for member {id}"))?;
            let member = &frame.elements[&id.to_string()];
            let position = |node: usize| {
                let n = &frame.nodes[&node.to_string()];
                [n.x + model.plan_offset[0], n.y + model.plan_offset[1], n.z]
            };
            let a = &frame.nodes[&member.node_i.to_string()];
            let b = &frame.nodes[&member.node_j.to_string()];
            let (x, y, z) = dedaliano_engine::element::compute_local_axes_3d(
                a.x,
                a.y,
                a.z,
                b.x,
                b.y,
                b.z,
                member.local_yx,
                member.local_yy,
                member.local_yz,
                member.roll_angle,
                false,
            );
            let mut cuts = BTreeMap::new();
            for kind in DIAGRAM_KINDS_3D {
                let value = |t| checked_diagram_value_3d(ef, kind, t);
                // Piping compiles nodal actions and full-span uniform weight only.
                // Each curve is at most quadratic. Include its exact interior extremum.
                let (a, b, c) = (value(0.)?, value(0.5)?, value(1.)?);
                let curvature = 2. * (a + c - 2. * b);
                let mut ts: Vec<_> = (0..=20).map(|i| i as f64 / 20.).collect();
                if curvature != 0. {
                    let t = 0.5 + (a - c) / (2. * curvature);
                    if t > 0. && t < 1. {
                        ts.push(t);
                        ts.sort_by(f64::total_cmp);
                        ts.dedup();
                    }
                }
                let samples = ts
                    .into_iter()
                    .map(|t| Ok([ef.length * t, value(t)?]))
                    .collect::<Result<Vec<_>, String>>()?;
                cuts.insert(kind, samples);
            }
            members.push(MemberActions {
                member_id: id,
                length_m: ef.length,
                start_m: position(member.node_i),
                end_m: position(member.node_j),
                bend: meta.is_bend,
                local_axes: [x, y, z],
                cuts,
            });
        }
        if members.is_empty() {
            return Err(format!("E{edge} has no structural members"));
        }
        cases.push(DiagramCase { label, members });
    }
    Ok(MemberDiagram {
        cases,
        warnings: case.warnings.clone(),
    })
}
