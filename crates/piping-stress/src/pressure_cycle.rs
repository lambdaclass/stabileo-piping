//! Pressure-only OPE → OPE → OPE diagnostic. Each step recompiles the frame
//! at its actual pressure and advances only the contact memory of the last
//! equilibrated state. Nominal wall stresses do not give a code verdict.
mod opening;
pub use opening::{BendOpening, BendOpeningStudy, OpeningStep};
mod sensitivity;
mod stress;
mod wall;
use crate::{
    bilinear::condition,
    check::seated_state,
    compiler::{check_review_movements, compile_frame, FrameMode},
    support_contact::{
        contact_max_iter, solve_contact_step, ContactInput3D, GapContactInfo, GapElement,
        GapStateEntry,
    },
    StressOptions,
};
use dedaliano_engine::types::Severity;
use piping_ir::{NodeId, OperatingCondition, PipingNetwork, SupportKind};
pub use sensitivity::{BendSensitivity, BendStateChange, StateChange, StepSensitivity};
use serde::Serialize;
use std::collections::{BTreeSet, HashMap};
pub use stress::{Location, PipeStress, StressRange};
pub use wall::{AdaptiveHistory, SolidMesh, WallContactStudy, WallRefinement};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WallTeeModel {
    #[default]
    Flexible,
    Rigid,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PressureCycle {
    pub from_condition: String,
    pub to_condition: String,
    pub steps_per_leg: usize,
    pub cycles: usize,
    pub steps: Vec<PressureStep>,
    pub stress_ranges: Vec<StressRange>,
    pub cycle_summaries: Vec<CycleSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step_sensitivity: Option<StepSensitivity>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bend_sensitivity: Option<BendSensitivity>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bend_opening_study: Option<BendOpeningStudy>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wall_contact_study: Option<WallContactStudy>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CycleSummary {
    /// One-based excursion number.
    pub cycle: usize,
    pub contacts: Vec<ContactChange>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContactChange {
    pub gap_id: usize,
    pub node_id: NodeId,
    /// Seat-relative motion at return minus motion at this cycle's start.
    pub residual_m: [f64; 3],
    /// Signed change of tangential force on the pipe over the same interval.
    pub friction_change_kn: [f64; 3],
}

fn difference(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    std::array::from_fn(|i| a[i] - b[i])
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PressureStep {
    /// Zero at the first condition, one at the other end of the excursion.
    pub factor: f64,
    pub pressure_pa: f64,
    pub motions: Vec<PressureMotion>,
    pub stresses: Vec<PipeStress>,
    pub contacts: Vec<PressureContact>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PressureMotion {
    /// One per network node. A trimmed corner follows the bend midpoint.
    pub node_id: NodeId,
    pub displacement_m: [f64; 3],
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PressureContact {
    pub gap_id: usize,
    pub node_id: NodeId,
    pub state: &'static str,
    /// Unit normal pointing away from the contact face, in global coordinates.
    pub normal: [f64; 3],
    /// Compressive force on the pipe along the unit normal, in kN.
    pub normal_kn: f64,
    /// Tangential force exerted by this face on the pipe, in global axes.
    pub friction_kn: [f64; 3],
    /// Pipe displacement minus support displacement, in global axes.
    pub relative_m: [f64; 3],
    pub opening_m: f64,
    pub limit_kn: f64,
}

fn validate_pair(
    net: &PipingNetwork,
    a: &OperatingCondition,
    b: &OperatingCondition,
) -> Result<(), String> {
    if let Err(errors) = piping_ir::validate_network(net) {
        if let Some(error) = errors
            .iter()
            .find(|e| !matches!(e, piping_ir::ValidationError::NoFixedHeadNode))
        {
            return Err(format!("Invalid pipe network: {error:?}"));
        }
    }
    if a.pressure_pa == b.pressure_pa
        || [a, b]
            .iter()
            .any(|c| !(c.pressure_pa >= 0. && c.pressure_pa.is_finite()))
    {
        return Err(
            "Pressure cycle requires two different finite, nonnegative gauge pressures".into(),
        );
    }
    if a.temperature_c != b.temperature_c || !a.temperature_c.is_finite() {
        return Err(
            "Pressure cycle requires the same finite temperature in both conditions".into(),
        );
    }
    let empty = Default::default();
    let case = |id: &str| net.stress_data.cases.get(id).unwrap_or(&empty);
    let (ca, cb) = (case(&a.id), case(&b.id));
    if !ca.edges.is_empty() || !cb.edges.is_empty() {
        return Err("Pressure cycle requires uniform conditions without per-edge overrides".into());
    }
    if ca != cb {
        return Err("Pressure cycle requires matching loads, movements, hanger settings and friction multipliers".into());
    }
    if net
        .stress_data
        .bilinear_stops
        .values()
        .any(|s| !s.is_empty())
    {
        return Err("Pressure cycle excludes bilinear stops".into());
    }
    for (&id, load) in &ca.loads {
        if net.node(id).is_none() || !load.iter().all(|v| v.is_finite()) {
            return Err(format!("Invalid load at N{id} in pressure cycle"));
        }
    }
    for (&id, &gap) in &net.stress_data.guide_stops {
        if !gap.is_finite()
            || gap < 0.
            || !net
                .node(id)
                .is_some_and(|n| matches!(n.support, SupportKind::Guide { .. }))
        {
            return Err(format!(
                "N{id}: expected a guide with nonnegative axial stop clearance"
            ));
        }
    }
    for n in &net.nodes {
        if let SupportKind::Guide { clearance_m, .. } | SupportKind::LineStop { clearance_m, .. } =
            n.support
        {
            if !clearance_m.is_finite() || clearance_m < 0. {
                return Err(format!("N{}: invalid clearance in pressure cycle", n.id));
            }
        }
        if let SupportKind::Rest { friction }
        | SupportKind::Guide { friction, .. }
        | SupportKind::LineStop { friction, .. } = n.support
        {
            let mu = friction * ca.friction_multiplier.unwrap_or(1.);
            if !mu.is_finite() || mu < 0. || friction < 0. {
                return Err(format!("N{}: invalid friction in pressure cycle", n.id));
            }
        }
    }

    Ok(())
}

fn sample(
    index: usize,
    gap: &GapElement,
    status: &GapContactInfo,
    entry: &GapStateEntry,
    motion: &HashMap<NodeId, [f64; 3]>,
) -> Result<PressureContact, String> {
    let (pipe, seat) = motion
        .get(&gap.node_j)
        .zip(motion.get(&gap.node_i))
        .ok_or_else(|| format!("Pressure step {index}: missing motion for gap {}", gap.id))?;
    let relative_m = std::array::from_fn(|j| pipe[j] - seat[j]);
    let mu = gap.mu().unwrap_or_default();
    let normal_kn = (-status.force).max(0.);
    let limit_kn = mu * normal_kn;
    let (p, q) = gap.friction_axes();
    let (p, q) = (p.unwrap_or_default(), q.unwrap_or_default());
    // Gap status reports resisting spring components. Negate them for
    // the force on the pipe and rotate to the global frame.
    let friction_kn =
        std::array::from_fn(|j| -status.friction_force * p[j] - status.friction_force_2 * q[j]);
    let opening_m = if entry.closed {
        0.
    } else {
        (gap.initial_gap + status.displacement).max(0.)
    };
    if ![status.force, status.displacement, opening_m, limit_kn]
        .iter()
        .chain(&relative_m)
        .chain(&friction_kn)
        .all(|v| v.is_finite())
    {
        return Err(format!(
            "Pressure step {index}: invalid result for gap {}",
            gap.id
        ));
    }
    let state = if !entry.closed {
        "open"
    } else if mu == 0. {
        "frictionless"
    } else if entry.slip == 0. && entry.slip_2 == 0. {
        "stick"
    } else {
        "slide"
    };
    Ok(PressureContact {
        gap_id: gap.id,
        node_id: gap.node_j,
        state,
        normal: gap.normal(),
        normal_kn,
        friction_kn,
        relative_m,
        opening_m,
        limit_kn,
    })
}

/// Start with zero friction offsets, apply the first operating load in one
/// step and cycle uniform gauge pressure at fixed temperature. No inferred
/// ramp of weights, temperatures, presets, movements or other actions.
pub fn review_pressure_cycle(
    net: &PipingNetwork,
    from_condition: &str,
    to_condition: &str,
    steps_per_leg: usize,
    cycles: usize,
) -> Result<PressureCycle, String> {
    review_with_bend_openings(
        net,
        from_condition,
        to_condition,
        steps_per_leg,
        cycles,
        &[],
    )
}

/// Add an independent wall history only on explicit request. A rejected
/// wall model never silently falls back to the beam under the same label.
pub fn review_with_wall_contact(
    net: &PipingNetwork,
    from_condition: &str,
    to_condition: &str,
    steps_per_leg: usize,
    cycles: usize,
    openings: &[BendOpening],
) -> Result<PressureCycle, String> {
    review_with_wall_tees(
        net,
        from_condition,
        to_condition,
        steps_per_leg,
        cycles,
        openings,
        WallTeeModel::Flexible,
    )
}

/// The rigid-ring model is available for explicit sensitivity comparisons.
pub fn review_with_wall_tees(
    net: &PipingNetwork,
    from_condition: &str,
    to_condition: &str,
    steps_per_leg: usize,
    cycles: usize,
    openings: &[BendOpening],
    tee_model: WallTeeModel,
) -> Result<PressureCycle, String> {
    let mut base = review_with_bend_openings(
        net,
        from_condition,
        to_condition,
        steps_per_leg,
        cycles,
        openings,
    )?;
    let wall = wall::solve(net, &base, tee_model)?;
    if !wall.flexible_tee_nodes.is_empty() {
        base.warnings.push("Flexible tees use continuous intersecting walls with equal diameters and a sharp seam. Welds, reinforcement, forming and local fitting stresses are excluded. Do not transfer these reactions as design loads.".into());
    }
    if !wall.rigid_tee_nodes.is_empty() {
        base.warnings.push("The wall model ties the three end rings at each tee to one rigid motion. Local tee flexibility, intersections, added fitting mass and weld stresses are excluded. A flexible junction can change friction direction and contact state. Do not transfer these reactions as design loads.".into());
    }
    base.wall_contact_study = Some(wall);
    base.warnings.push("Wall contact is a separate linear elastic, closed-end ring-load calculation. Base stresses, motion and playback use the beam. Compare both contact paths and refine pressure increments.".into());
    Ok(base)
}

/// Keep the ordinary cycle intact and optionally run a second contact history
/// for externally supplied free rotations. Never used by the design check.
pub fn review_with_bend_openings(
    net: &PipingNetwork,
    from_condition: &str,
    to_condition: &str,
    steps_per_leg: usize,
    cycles: usize,
    openings: &[BendOpening],
) -> Result<PressureCycle, String> {
    if !(2..=32).contains(&steps_per_leg) || !(1..=4).contains(&cycles) {
        return Err("Use 2–32 pressure steps per leg and 1–4 cycles".into());
    }
    let a = condition(net, from_condition)?;
    let b = condition(net, to_condition)?;
    validate_pair(net, a, b)?;
    opening::validate(openings, a.pressure_pa.max(b.pressure_pa))?;

    let mut stress = stress::StressHistory::default();
    let run = |count, mode, history: Option<&mut stress::StressHistory>| {
        solve_history(net, (a, b), count, cycles, mode, history, &[])
    };
    let mut base = run(steps_per_leg, FrameMode::Standard, Some(&mut stress))?;
    let stress_ranges = stress.finish(&mut base.steps);
    let bend_sensitivity = if base.bend_nodes.is_empty() {
        None
    } else {
        base.warnings.insert(
            "Bend refinement checks beam discretization only. Pressure on a curved wall can change lift-off and reseating compared with the axial-strain model. Independently check critical contacts.".into(),
        );
        let mut compare = || {
            base.check_refinement_cost()?;
            let mut stress = stress::StressHistory::default();
            let mut refined = run(steps_per_leg, FrameMode::RefinedBends, Some(&mut stress))?;
            let ranges = stress.finish(&mut refined.steps);
            for warning in &refined.warnings {
                if !base.warnings.contains(warning) {
                    base.warnings
                        .insert(format!("Refined bend mesh: {warning}"));
                }
            }
            base.compare_bends(&refined, &stress_ranges, &ranges)
        };
        match compare() {
            Ok(result) => {
                if result.max_stress_difference_mpa.is_none()
                    || result.max_range_difference_mpa.is_none()
                {
                    base.warnings.insert("Bend sensitivity lacks nominal stress or range comparisons. Both meshes must provide matching pipe results.".into());
                }
                Some(result)
            }
            Err(reason) => {
                base.warnings
                    .insert(format!("Bend sensitivity unavailable. {reason}"));
                None
            }
        }
    };
    // Replay the same physical inputs from zero slip on the coarser grid.
    // In particular, the base comparison says nothing about the rotated path.
    let compare_steps = |requested: &mut History, rotations: &[BendOpening], label: &str| {
        if steps_per_leg < 4 || !steps_per_leg.is_multiple_of(2) {
            requested.warnings.insert("Use an even number of steps per leg (4 or more) to compare against a coarser pressure path.".into());
            return None;
        }
        let half = steps_per_leg / 2;
        let coarse = solve_history(
            net,
            (a, b),
            half,
            cycles,
            FrameMode::Standard,
            None,
            rotations,
        );
        match coarse.and_then(|path| {
            for warning in path.warnings {
                if !requested.warnings.contains(&warning) {
                    requested
                        .warnings
                        .insert(format!("Coarser {label} path: {warning}"));
                }
            }
            sensitivity::pressure_steps(&requested.steps, &path.steps, half)
        }) {
            Ok(result) => Some(result),
            Err(reason) => {
                requested.warnings.insert(format!(
                    "Pressure step sensitivity unavailable at {half} steps per leg. {reason}"
                ));
                None
            }
        }
    };
    let step_sensitivity = compare_steps(&mut base, &[], "base");
    let bend_opening_study = if openings.is_empty() {
        None
    } else {
        let mut alt = solve_history(
            net,
            (a, b),
            steps_per_leg,
            cycles,
            FrameMode::Standard,
            None,
            openings,
        )
        .map_err(|e| format!("Bend opening study: {e}"))?;
        let rotated_sensitivity = compare_steps(&mut alt, openings, "rotated");
        for warning in alt.warnings {
            if !base.warnings.contains(&warning) {
                base.warnings
                    .insert(format!("Bend opening study: {warning}"));
            }
        }
        base.warnings.insert("Experimental bend opening uses supplied free rotations. Only the alternate contact history includes them. All stresses, ranges and motion plots use the base model.".into());
        Some(opening::study(
            openings,
            &base.steps,
            alt.steps,
            rotated_sensitivity,
        )?)
    };
    let History {
        steps, warnings, ..
    } = base;
    let cycle_summaries = (1..=cycles)
        .map(|cycle| {
            let end = 2 * steps_per_leg * cycle;
            let start = end - 2 * steps_per_leg;
            let contacts = steps[end]
                .contacts
                .iter()
                .zip(&steps[start].contacts)
                .map(|(last, first)| ContactChange {
                    gap_id: last.gap_id,
                    node_id: last.node_id,
                    residual_m: difference(last.relative_m, first.relative_m),
                    friction_change_kn: difference(last.friction_kn, first.friction_kn),
                })
                .collect();
            CycleSummary { cycle, contacts }
        })
        .collect();
    Ok(PressureCycle {
        from_condition: from_condition.into(),
        to_condition: to_condition.into(),
        steps_per_leg,
        cycles,
        steps,
        stress_ranges,
        cycle_summaries,
        step_sensitivity,
        bend_sensitivity,
        bend_opening_study,
        wall_contact_study: None,
        warnings: warnings.into_iter().collect(),
    })
}

struct History {
    steps: Vec<PressureStep>,
    warnings: BTreeSet<String>,
    bend_nodes: Vec<NodeId>,
    elements: usize,
}

fn solve_history(
    net: &PipingNetwork,
    (a, b): (&OperatingCondition, &OperatingCondition),
    steps_per_leg: usize,
    cycles: usize,
    mode: FrameMode,
    mut stress: Option<&mut stress::StressHistory>,
    openings: &[BendOpening],
) -> Result<History, String> {
    let opts = StressOptions {
        enable_bourdon: true,
        ..Default::default()
    };
    let mut warnings = BTreeSet::from([
        "Diagnostic only. Fixed temperature, small displacements and closed-end pressure elongation. Nominal von Mises stresses at pipe element ends only. No code range, fatigue or design verdict.".to_string(),
        "Stress ranges use same-point tensor differences across saved steps. Nominal wall, no SIF or transverse shear. Rigid items, valves and pumps are excluded.".to_string(),
        "The first operating load starts from zero slip. Recontact uses the previous free position. Refine pressure steps before interpreting a reversal.".to_string(),
    ]);
    let mut steps = Vec::with_capacity(2 * steps_per_leg * cycles + 1);
    let mut previous = HashMap::new();
    let mut memory = None;
    let mut initial_faces = None;
    let mut bend_nodes = Vec::new();
    let mut elements = 0;
    for index in 0..=2 * steps_per_leg * cycles {
        let phase = index % (2 * steps_per_leg);
        let factor = phase.min(2 * steps_per_leg - phase) as f64 / steps_per_leg as f64;
        let mut current = if factor == 1. { b.clone() } else { a.clone() };
        if factor > 0. && factor < 1. {
            current.pressure_pa += factor * (b.pressure_pa - a.pressure_pa);
        }
        let mut model = compile_frame(net, &current, &opts, mode)?;
        if !openings.is_empty() {
            opening::apply(&mut model, openings, current.pressure_pa)?;
        }
        if index == 0 {
            bend_nodes = model.bend_points.iter().map(|&(node, _)| node).collect();
            elements = model.ope_input.elements.len();
            check_review_movements(net, &a.id, &model)?;
            if model
                .edges
                .iter()
                .any(|edge| edge.corrosion_allowance_m > 0.)
            {
                warnings.insert("Nominal wall stresses and ranges ignore the specified corrosion allowance. Review the reduced wall separately.".into());
            }
            if model.gap_elements.is_empty() {
                return Err("Pressure cycle needs at least one contact gap".into());
            }
        }
        // Gap IDs alone cannot identify a tangential reference. The endpoint,
        // direction and local basis must still represent the original surface.
        let faces: Vec<_> = model
            .gap_elements
            .iter()
            .map(|g| {
                (
                    g.id,
                    g.node_i,
                    g.node_j,
                    g.normal(),
                    g.friction_axes(),
                    g.initial_gap,
                )
            })
            .collect();
        if let Some(initial) = &initial_faces {
            if initial != &faces {
                return Err(format!("Pressure step {index}: contact geometry changed"));
            }
        } else {
            initial_faces = Some(faces);
        }
        if let Some(history) = stress.as_mut() {
            history.capture_layout(net, &model, 2 * steps_per_leg * cycles + 1, &mut warnings);
        }
        warnings.extend(model.warnings);
        let input = ContactInput3D {
            solver: model.ope_input,
            initial_state: Some(
                memory
                    .take()
                    .unwrap_or_else(|| seated_state(&model.gap_elements)),
            ),
            max_iter: Some(contact_max_iter(model.gap_elements.len())),
            gap_elements: model.gap_elements,
            tolerance: Some(1e-9),
            max_flips: None,
            freeze_state: false,
            settle_gaps: vec![],
            certify: false,
        };
        // Some(empty) at step zero also prevents numerical retries from
        // manufacturing an earlier physical loading history.
        let mut out = solve_contact_step(&input, Some(&previous))
            .map_err(|e| format!("Pressure step {index}: {e}"))?;
        if let Some(found) = &out.ambiguity {
            return Err(format!(
                "Pressure step {index} at {} Pa: {}",
                current.pressure_pa,
                found.message()
            ));
        }
        if !out.converged || out.gap_status.iter().any(|g| g.frozen) {
            return Err(format!(
                "Pressure step {index} at {} Pa: contact did not converge. Gaps {:?}",
                current.pressure_pa, out.residual.violating_gaps
            ));
        }
        warnings.extend(out.diagnostics);
        for d in out.results.structured_diagnostics {
            match d.severity {
                Severity::Error => return Err(format!("Pressure step {index}: {}", d.message)),
                Severity::Warning => {
                    warnings.insert(d.message);
                }
                Severity::Info => {}
            }
        }
        previous = out
            .results
            .displacements
            .iter()
            .map(|d| (d.node_id, [d.ux, d.uy, d.uz]))
            .collect();
        let mut contacts = Vec::with_capacity(input.gap_elements.len());
        for (i, gap) in input.gap_elements.iter().enumerate() {
            let Some((status, entry)) = out
                .gap_status
                .get(i)
                .zip(out.state.gaps.get_mut(i))
                .filter(|(s, e)| s.id == gap.id && e.id == gap.id)
            else {
                return Err(format!(
                    "Pressure step {index}: missing contact for gap {}",
                    gap.id
                ));
            };
            if status.force != 0.0 {
                if let Some(&node) = model.axial_stop_faces.get(&gap.id) {
                    let entered = net.stress_data.line_stop_stiffness_kn_m.get(&node).copied();
                    warnings.insert(crate::SolverDiagnostic::line_stop(net, node, entered, "pressure cycle".into()).summary());
                }
            }
            contacts.push(sample(index, gap, status, entry, &previous)?);
            // Keep the converged offsets. Retest sticking on every reversal.
            entry.slip = 0.;
            entry.slip_2 = 0.;
        }
        let mut motions = Vec::new();
        let mut stresses = Vec::new();
        if let Some(history) = stress.as_mut() {
            let bends: HashMap<_, _> = model
                .bend_points
                .iter()
                .map(|(node, ids)| (*node, ids[1]))
                .collect();
            for n in &net.nodes {
                let id = bends.get(&n.id).copied().unwrap_or(n.id);
                let displacement_m = *previous
                    .get(&id)
                    .filter(|d| d.iter().all(|v| v.is_finite()))
                    .ok_or_else(|| {
                        format!(
                            "Pressure step {index}: missing or invalid motion at N{}",
                            n.id
                        )
                    })?;
                motions.push(PressureMotion {
                    node_id: n.id,
                    displacement_m,
                });
            }
            stresses = history.record(
                current.pressure_pa,
                &out.results.element_forces,
                &mut warnings,
            );
        }
        memory = Some(out.state);
        steps.push(PressureStep {
            factor,
            pressure_pa: current.pressure_pa,
            motions,
            stresses,
            contacts,
        });
    }
    Ok(History {
        steps,
        warnings,
        bend_nodes,
        elements,
    })
}
