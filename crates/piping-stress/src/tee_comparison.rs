//! A two-solve diagnostic for the welding tees printed in CAESAR II Tutorial A.
//! This is deliberately separate from the stress check and its allowables.
use crate::{
    bilinear::condition,
    check::{solve_condition, solve_solution, SolvedCases},
    compiler::check_review_movements,
    occasional::network_fingerprint,
    tees::Junction,
    StressOptions, SustainedSupportState,
};
use dedaliano_engine::types::AnalysisResults3D;
use piping_ir::{BranchType, PipingNetwork};
use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeeComparison {
    pub network_fingerprint: String,
    pub condition_id: String,
    pub reference_basis: &'static str,
    pub historical_basis: &'static str,
    pub legs: Vec<TeeLeg>,
    pub contacts: Vec<TeeContact>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeeContact {
    pub node_id: usize,
    pub gap_id: usize,
    pub flexible_ope_closed: bool,
    pub rigid_ope_closed: bool,
    pub flexible_sus_closed: bool,
    pub rigid_sus_closed: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeeLeg {
    pub node_id: usize,
    pub edge_id: usize,
    pub side: &'static str,
    pub run_od_m: f64,
    pub run_wall_m: f64,
    pub h: f64,
    pub b31j: Factors,
    pub appendix_d: Factors,
    /// Governing value anywhere on this edge for the selected condition only.
    pub edge_se_mpa: f64,
    pub edge_support_state: Option<SustainedSupportState>,
    /// Local to this end. Reduced branch effective sections are outside this comparison.
    pub historical_run: Option<RunRange>,
    /// Same historical expression and installed support convention on B31J frame actions.
    pub flexible_run: Option<RunRange>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Factors {
    pub in_plane: f64,
    pub out_plane: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunRange {
    /// Signed local end moment changes, OPE minus installed SUS.
    pub delta_mxyz_knm: [f64; 3],
    pub nominal_z_m3: f64,
    pub bending_mpa: f64,
    pub se_mpa: f64,
}

fn run_range(
    case: &SolvedCases,
    id: usize,
    start: bool,
    [ny, nz]: [f64; 2],
    factors: &Factors,
    z: f64,
) -> Result<RunRange, String> {
    let moments = |result: &AnalysisResults3D| {
        let f = result
            .element_forces
            .iter()
            .find(|f| f.element_id == id)
            .ok_or_else(|| format!("Missing end actions for member {id}"))?;
        Ok::<_, String>(if start {
            [f.mx_start, f.my_start, f.mz_start]
        } else {
            [f.mx_end, f.my_end, f.mz_end]
        })
    };
    let ope = moments(&case.ope)?;
    let sus = moments(case.sus_installed.as_ref().unwrap_or(&case.sus))?;
    let [mt, my, mz] = std::array::from_fn(|i| ope[i] - sus[i]);
    // The normal to the tee plane is the axis of in-plane bending.
    // The second run can be slightly skewed. Normalize its transverse
    // projection just as the design solver does.
    let len = ny.hypot(nz);
    if !len.is_finite() || len <= f64::EPSILON {
        return Err(format!("Invalid tee plane for member {id}"));
    }
    let (ny, nz) = (ny / len, nz / len);
    let mi = ny * my + nz * mz;
    let mo = -nz * my + ny * mz;
    let bending = (factors.in_plane * mi).hypot(factors.out_plane * mo);
    let range = RunRange {
        delta_mxyz_knm: [mt, my, mz],
        nominal_z_m3: z,
        bending_mpa: bending / z / 1000.,
        se_mpa: bending.hypot(mt) / z / 1000.,
    };
    if !range.se_mpa.is_finite() {
        return Err(format!("Invalid stress range for member {id}"));
    }
    Ok(range)
}

/// Both solves use the same network, condition and default stress options. The second
/// omits tee flexibility. It never enters the design check or the friction envelope.
pub fn compare(net: &PipingNetwork, condition_id: &str) -> Result<TeeComparison, String> {
    if let Err(errors) = piping_ir::validate_network(net) {
        if let Some(error) = errors
            .iter()
            .find(|e| !matches!(e, piping_ir::ValidationError::NoFixedHeadNode))
        {
            return Err(format!("Invalid pipe network: {error:?}"));
        }
    }
    let cond = condition(net, condition_id)?;
    if !net.stress_data.bilinear_stops.is_empty() {
        return Err("Welding tee comparison excludes bilinear stops.".into());
    }
    let opts = StressOptions::default();
    let (check, standard) = solve_condition(net, cond, &opts)?;
    let model = &standard.compiled;
    check_review_movements(net, condition_id, model)?;
    if !check.converged {
        return Err("B31J support contact did not converge.".into());
    }
    if model.tees.is_empty() {
        return Err("No tee found. This comparison needs explicitly declared welding tees.".into());
    }
    if !model.unverified_sif_nodes.is_empty() {
        return Err(format!(
            "Unverified junction geometry at nodes {:?}.",
            model.unverified_sif_nodes
        ));
    }
    if model.tees.len() != net.stress_data.branches.len() {
        return Err("Each tee must have a matching welding tee declaration.".into());
    }
    let rigid = solve_solution(
        net,
        cond,
        &StressOptions {
            enable_tee_fittings: false,
            ..opts
        },
        false,
    )?;
    let case = &rigid.cases[0];
    if !case.converged {
        return Err("Historical support contact did not converge.".into());
    }
    let mut contacts = vec![];
    for gap in &model.gap_elements {
        let pattern = |solution: &SolvedCases| -> Result<(bool, bool), String> {
            let (ope, sus) = solution
                .contacts
                .as_ref()
                .ok_or("Missing tee contact results")?;
            let closed = |state: &crate::support_contact::ContactState| {
                state
                    .gaps
                    .iter()
                    .find(|g| g.id == gap.id)
                    .map(|g| g.closed)
                    .ok_or_else(|| format!("Missing contact for gap {}", gap.id))
            };
            Ok((closed(ope)?, closed(sus)?))
        };
        let (flexible_ope_closed, flexible_sus_closed) = pattern(&standard.cases[0])?;
        let (rigid_ope_closed, rigid_sus_closed) = pattern(case)?;
        contacts.push(TeeContact {
            node_id: gap.node_j,
            gap_id: gap.id,
            flexible_ope_closed,
            rigid_ope_closed,
            flexible_sus_closed,
            rigid_sus_closed,
        });
    }
    let mut legs = vec![];
    for &junction in &model.tees {
        let Junction::Tee {
            node_id,
            run,
            branch,
            branch_type,
            ..
        } = junction
        else {
            continue;
        };
        if branch_type != Some(BranchType::WeldingTee)
            || net.stress_data.joints.contains_key(&node_id)
        {
            return Err(format!("N{node_id}: comparison requires a declared welding tee without additional joint factors."));
        }
        // Junction ids precede the insertion of flexible connectors. Read the physical
        // endpoint from the unsplit frame, never from the edge's governing SIF.
        let member = |id| {
            model
                .elements
                .iter()
                .find(|e| e.solver_element_id == id)
                .ok_or_else(|| format!("Missing tee member {id}"))
        };
        let dims = |id| {
            let edge = member(id)?.edge_id;
            model
                .edges
                .iter()
                .find(|e| e.edge_id == edge)
                .map(|e| &e.dims)
                .ok_or_else(|| format!("Missing section on E{edge}"))
        };
        let d = dims(run[0])?;
        let other = dims(run[1])?;
        if d.od_m != other.od_m || d.wall_m != other.wall_m {
            return Err(format!(
                "N{node_id}: unequal run sections are outside the comparison."
            ));
        }
        let h = 3.1 * d.wall_m / ((d.od_m - d.wall_m) / 2.);
        let out_plane = (0.9 / h.powf(2. / 3.)).max(1.);
        for id in [run[0], run[1], branch] {
            let meta = member(id)?;
            let edge_id = meta.edge_id;
            if net
                .stress_data
                .sections
                .get(&edge_id)
                .is_some_and(|s| s.rigid_mass_kg.is_some())
            {
                return Err(format!("N{node_id}: rigid leg E{edge_id} has no pipe stress and is outside this comparison."));
            }
            let element = rigid
                .compiled
                .ope_input
                .elements
                .get(&id.to_string())
                .ok_or_else(|| format!("Missing rigid member {id}"))?;
            let start = element.node_i == node_id;
            if (!start && element.node_j != node_id) || meta.is_bend {
                return Err(format!("N{node_id}: E{edge_id} needs a straight tee leg."));
            }
            // For a large branch the compiler transfers the SIF to the end of
            // the rigid length at the intersection. Match the end as well as the
            // member, since either end can carry a different fitting.
            let meta = match model
                .branch_rigid_lengths
                .iter()
                .find(|r| r.branch_id == id && r.at_start == start && r.sif_at_intersection)
            {
                Some(r) => member(r.rigid_id)?,
                None => meta,
            };
            let (in_plane, out, normal) = if start {
                (meta.i_in_start, meta.i_out_start, meta.in_plane_start)
            } else {
                (meta.i_in_end, meta.i_out_end, meta.in_plane_end)
            };
            let appendix_d = Factors {
                in_plane: 0.75 * out_plane + 0.25,
                out_plane,
            };
            let (historical_run, flexible_run) = if id == branch {
                (None, None)
            } else {
                let plane = normal.ok_or_else(|| format!("N{node_id}: missing tee plane"))?;
                let range = |c| run_range(c, id, start, plane, &appendix_d, d.section_modulus_m3);
                (Some(range(case)?), Some(range(&standard.cases[0])?))
            };
            let edge = check
                .edges
                .iter()
                .find(|e| e.edge_id == edge_id)
                .ok_or_else(|| format!("Missing stress on E{edge_id}"))?;
            legs.push(TeeLeg {
                node_id,
                edge_id,
                side: if id == branch { "branch" } else { "run" },
                run_od_m: d.od_m,
                run_wall_m: d.wall_m,
                h,
                b31j: Factors {
                    in_plane,
                    out_plane: out,
                },
                appendix_d,
                edge_se_mpa: edge.se_mpa,
                edge_support_state: edge.se_support_state,
                historical_run,
                flexible_run,
            });
        }
    }
    legs.sort_by_key(|leg| (leg.node_id, leg.edge_id));
    let mut warnings = check.warnings;
    for c in &contacts {
        if c.flexible_ope_closed != c.rigid_ope_closed
            || c.flexible_sus_closed != c.rigid_sus_closed
        {
            warnings.push(format!("N{}: gap {} changes contact between tee models. Differences include support redistribution.", c.node_id, c.gap_id));
        }
    }
    let mut diagnostics = check.solver_diagnostics;
    for (label, result) in [
        ("Rigid SUS", Some(&case.sus)),
        ("Rigid OPE", Some(&case.ope)),
        ("Rigid SUS installed", case.sus_installed.as_ref()),
    ] {
        if let Some(result) = result {
            crate::merge_solver_diagnostics(
                &mut diagnostics,
                label,
                &result.structured_diagnostics,
            );
        }
    }
    warnings.extend(
        diagnostics
            .into_iter()
            .filter(|d| d.needs_review() || d.is_caution())
            .map(|d| format!("{}: {}", d.cases.join(", "), d.message)),
    );
    warnings.extend(
        case.warnings
            .iter()
            .map(|w| format!("Rigid tee model: {w}")),
    );
    Ok(TeeComparison {
        network_fingerprint: network_fingerprint(net), condition_id: condition_id.into(),
        reference_basis: "B31J-2017 · default stress options · governing edge range for this condition",
        historical_basis: "B31.3 Appendix D · Tutorial A welding tees only · rigid tees · run end OPE minus installed SUS · nominal Z · bending and torsion only · diagnostic, no design verdict",
        legs, contacts, warnings,
    })
}
