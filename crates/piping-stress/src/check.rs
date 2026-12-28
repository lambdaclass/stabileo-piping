//! Solver execution (linear 3D with optional interval certification, or 3D
//! nonlinear contact with OPE -> held-SUS sequencing, the installed-support SUS when a support
//! changes state, and optional friction envelope)
//! and ASME B31.3 stress, support-reaction, cold-spring, and API 610 post-processing.

use std::collections::{BTreeMap, HashMap};
use std::f64::consts::PI;

use dedaliano_engine::certify::forces::{force_bounds_3d, ForceBound3D};
use dedaliano_engine::certify::{certify_linear_3d, Certificate};
use dedaliano_engine::element::compute_local_axes_3d;
use crate::support_contact::{
    ContactCertificate,
    solve_contact_step, ContactInput3D, ContactState, GapElement, GapStateEntry,
};
use dedaliano_engine::solver::linear::solve_3d;
use dedaliano_engine::types::{AnalysisResults3D, ElementForces3D, Reaction3D};
use piping_ir::{EdgeId, EdgeKind, MaterialGrade, NodeId, OperatingCondition, PipingNetwork, SupportKind, Vec3};

use crate::{NozzleBasis, NozzleLoad, NozzleLoadSet};
use crate::api610::{check_api610, Api610NozzleInput, Api610PumpCheckResult, Load6};
use crate::b31j::{
    cycle_factor_f, max_stress_range_factor,
};
use crate::external_pressure::{self, ExternalPressureCheck, ExternalPressureInput};
use crate::flanges::{
    miter_pressure_design, pressure_design, MiterPressureDesign, MiterPressureInput, PressureDesign, PressureDesignInput,
};
use crate::compiler::{
    compile_network, CompiledEdgeMeta, CompiledElementMeta, CompiledModel, MiterMeta, RIGID_STIFFNESS_FACTOR,
};
use crate::{
    AllowableSustained, BendPoint, ConditionDisplacements, ConditionRangeStresses, ConditionReactions,
    ConditionStresses, EdgeStressResult, NodalDisplacement, NodeDisplacementResult,
    ExpansionRange, RangeEdgeStress, StressCertificate, StressEnd, StressOptions,
    StressResult, SupportReactionResult, SustainedSupportState,
};

pub(crate) fn solve_and_check_condition(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    opts: &StressOptions,
    backbone: bool,
) -> Result<StressResult, String> {
    let sol = solve_solution(net, cond, opts, backbone)?;
    evaluate_solution(net, opts, &sol, None)
}

/// One solved pair of sustained and operating cases of a condition, with the certified member
/// force bounds (already widened for force recovery) when the solve was certified.
pub(crate) struct SolvedCases {
    pub sus: AnalysisResults3D,
    pub ope: AnalysisResults3D,
    pub bounds: Option<ForceBounds>,
    /// SUS with the installed support state, when a support changes state between the
    /// installed and the operating case (`sus` then holds the operating state).
    pub sus_installed: Option<AnalysisResults3D>,
    /// Contact patterns behind the retained OPE and installed SUS actions.
    pub contacts: Option<(ContactState, ContactState)>,
    stop_reviews: Vec<crate::SolverDiagnostic>,
    /// Whether the contact iteration converged, the certificate and the warnings of the solve,
    /// kept so the check can be evaluated again (`evaluate_solution`).
    pub converged: bool,
    pub certificate: StressCertificate,
    pub warnings: Vec<String>,
}

/// What a condition's check was computed from, kept so that displacement stress ranges between
/// two operating conditions can be evaluated on the same members.
pub(crate) struct ConditionSolution {
    pub cond: OperatingCondition,
    backbone: bool,
    pub compiled: CompiledModel,
    /// One entry, or two under the friction envelope: (with friction, frictionless).
    pub cases: Vec<SolvedCases>,
}

/// Solves and checks one operating condition, returning the check and the solution it used.
pub(crate) fn solve_condition(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    opts: &StressOptions,
) -> Result<(StressResult, ConditionSolution), String> {
    let sol = solve_solution(net, cond, opts, false)?;
    let res = evaluate_solution(net, opts, &sol, None)?;
    Ok((res, sol))
}

/// Solves one operating condition: the sustained and operating cases, twice under the
/// friction envelope (with friction, frictionless). `evaluate_solution` checks it.
pub(crate) fn solve_solution(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    opts: &StressOptions,
    backbone: bool,
) -> Result<ConditionSolution, String> {
    let compiled = compile_network(net, cond, opts)?;
    if backbone {
        crate::compiler::check_review_movements(net, &cond.id, &compiled)?;
    } else {
        crate::compiler::check_operating_movements(net, &cond.id, &compiled)?;
    }

    let has_friction = compiled.use_nonlinear_contact
        && compiled
            .gap_elements
            .iter()
            .any(|g| g.friction_coefficient.is_some_and(|mu| mu > 0.0));

    #[cfg(feature = "formal-bundle")]
    let envelope_case = std::cell::Cell::new(0usize);
    let solve = |gaps: &[GapElement], mut warnings: Vec<String>| -> Result<SolvedCases, String> {
        let mut stop_reviews = Vec::new();
        let mut record_stops = |case: &str, gaps: &[crate::support_contact::GapContactInfo]| {
            for (node, entered) in compiled.loaded_line_stops(gaps) {
                let label = format!("{} {case}", cond.id);
                crate::absorb_solver_diagnostics(
                    &mut stop_reviews,
                    vec![crate::SolverDiagnostic::line_stop(net, node, entered, label)],
                );
            }
        };
        let (sus, ope, converged, certificate, bounds, sus_installed, contacts) = if compiled.use_nonlinear_contact || backbone {
            solve_nonlinear_cases(
                backbone.then_some(net),
                &compiled.sus_input,
                &compiled.ope_input,
                gaps,
                &mut warnings,
                opts.certify_linear,
                &mut record_stops,
            )?
        } else {
            solve_linear_cases(&compiled.sus_input, &compiled.ope_input, opts.certify_linear, &mut warnings)?
        };
        let (mut sus, mut ope, mut sus_installed) = (sus, ope, sus_installed);
        // The engine's own forces, before the rigid lengths are carried across.
        #[cfg(feature = "formal-bundle")]
        let raw = crate::formal_bundle::is_recording().then(|| (sus.clone(), ope.clone(), sus_installed.clone()));
        for r in [Some(&mut sus), Some(&mut ope), sus_installed.as_mut()].into_iter().flatten() {
            transport_rigid_lengths(&compiled, r);
        }
        let bounds = bounds.map(|b| {
            let mut w = widen_for_recovery(&b, &compiled, &sus, &ope, sus_installed.as_ref());
            rigid_length_bounds(&compiled, &mut w, &sus, &ope, sus_installed.as_ref());
            #[cfg(feature = "formal-bundle")]
            if let Some(raw) = raw {
                record_recovery(&cond.id, envelope_case.get(), &compiled, (&raw.0, &raw.1, raw.2.as_ref()), &b, &w);
            }
            w
        });
        #[cfg(feature = "formal-bundle")]
        envelope_case.set(envelope_case.get() + 1);
        Ok(SolvedCases { sus, ope, bounds, sus_installed, contacts, stop_reviews, converged, certificate, warnings })
    };

    let cases = if opts.friction_envelope && has_friction {
        let zero_gaps: Vec<GapElement> = compiled
            .gap_elements
            .iter()
            .map(|g| GapElement {
                friction: None,
                friction_direction: None,
                friction_direction_2: None,
                friction_coefficient: None,
                ..g.clone()
            })
            .collect();
        vec![
            solve(&compiled.gap_elements, compiled.warnings.clone())?,
            solve(&zero_gaps, Vec::new())?,
        ]
    } else {
        vec![solve(&compiled.gap_elements, compiled.warnings.clone())?]
    };
    Ok(ConditionSolution { cond: cond.clone(), compiled, cases, backbone })
}

/// Checks a solved condition: each solved case, enveloped under the friction envelope.
/// `floors`, when given, raises the S_L of the eq. (1b) allowable S_A at each member end to the
/// largest sustained stress of every operating condition (`SustainedFloors`).
pub(crate) fn evaluate_solution(
    net: &PipingNetwork,
    opts: &StressOptions,
    sol: &ConditionSolution,
    floors: Option<&SustainedFloors>,
) -> Result<StressResult, String> {
    let floors = floors.filter(|f| f.applies_to(&sol.compiled));
    let mut out: Option<StressResult> = None;
    for (k, case) in sol.cases.iter().enumerate() {
        #[cfg(feature = "formal-bundle")]
        crate::formal_bundle::set_context(&sol.cond.id, k);
        let mut res = evaluate_compiled_results(
            net,
            &sol.cond,
            opts,
            &sol.compiled,
            sol.backbone,
            k != 0,
            &case.sus,
            &case.ope,
            case.sus_installed.as_ref(),
            case.converged,
            case.certificate.clone(),
            case.warnings.clone(),
            case.bounds.as_ref(),
            floors.map(|f| f.case(k)),
        )?;
        let mut reviews = case.stop_reviews.clone();
        if k != 0 {
            for label in reviews.iter_mut().flat_map(|d| &mut d.cases) {
                label.push_str(" (frictionless repeat)");
            }
        }
        crate::absorb_solver_diagnostics(&mut res.solver_diagnostics, reviews);
        for set in &mut res.nozzle_load_sets {
            set.frictionless_repeat = k != 0;
        }
        out = Some(match out {
            Some(prev) => envelope_stress_results(prev, res)?,
            None => res,
        });
    }
    out.ok_or_else(|| format!("Condition '{}' has no solved case", sol.cond.id))
}

/// Largest sustained stress S_L at each member end, keyed by (solver element id, start end):
/// the S_L with the condition and support state that give it and, when every contributing
/// case has certified member forces, an upper bound on it.
pub(crate) type SustainedFloor = HashMap<(usize, bool), (AllowableSustained, Option<f64>)>;

/// The largest sustained stress S_L at each member end over every operating condition, one map
/// per solved case (with friction, frictionless). ASME B31.3 §302.3.5(d), in the definition of
/// S_L for eq. (1b): "in systems where supports may be active in some conditions and inactive
/// in others, the maximum value of sustained stress, considering all support conditions, shall
/// be used". A support that lifts off in one condition raises S_L there, and so lowers S_A of
/// every range, not only of that condition's.
pub(crate) struct SustainedFloors {
    members: Vec<(usize, EdgeId)>,
    per_case: Vec<SustainedFloor>,
}

impl SustainedFloors {
    /// Collects the sustained stresses of every run whose compiled model has the same members
    /// as the first; a run with other members keeps its own S_L and gets a warning.
    pub(crate) fn collect(
        net: &PipingNetwork,
        opts: &StressOptions,
        sols: &[ConditionSolution],
        warnings: &mut Vec<String>,
    ) -> Result<Self, String> {
        let members = sols.first().map(|s| member_list(&s.compiled)).unwrap_or_default();
        let n_cases = sols.iter().map(|s| s.cases.len()).max().unwrap_or(0);
        let mut per_case: Vec<SustainedFloor> = vec![HashMap::new(); n_cases];
        for sol in sols {
            if member_list(&sol.compiled) != members {
                warnings.push(format!(
                    "Condition '{}' compiles to a different structural model; its sustained stress is not included in the eq. (1b) allowable S_A of the other conditions, nor theirs in its own (ASME B31.3 §302.3.5(d)).",
                    sol.cond.id
                ));
                continue;
            }
            for (k, floor) in per_case.iter_mut().enumerate() {
                let case = &sol.cases[k.min(sol.cases.len() - 1)];
                let ends = case_sustained_stress(
                    net, opts, &sol.cond.id, &sol.compiled, case, case.sus_installed.as_ref(),
                )?;
                for (key, (sl, ub)) in ends {
                    floor
                        .entry(key)
                        .and_modify(|(s, u)| {
                            if sl.sl_mpa > s.sl_mpa {
                                *s = sl.clone();
                            }
                            *u = u.zip(ub).map(|(a, b)| a.max(b));
                        })
                        .or_insert((sl, ub));
                }
            }
        }
        Ok(Self { members, per_case })
    }

    fn applies_to(&self, compiled: &CompiledModel) -> bool {
        !self.per_case.is_empty() && member_list(compiled) == self.members
    }

    /// The floor of case `k`; a condition solved once (no friction envelope) takes the last.
    fn case(&self, k: usize) -> &SustainedFloor {
        &self.per_case[k.min(self.per_case.len() - 1)]
    }
}

/// The members of a compiled model, (solver element id, edge), sorted.
pub(crate) fn member_list(c: &CompiledModel) -> Vec<(usize, EdgeId)> {
    let mut m: Vec<_> = c.elements.iter().map(|e| (e.solver_element_id, e.edge_id)).collect();
    m.sort_unstable();
    m
}

pub(crate) fn end_forces(f: &ElementForces3D, start: bool) -> [f64; 4] {
    if start {
        [f.n_start, f.mx_start, f.my_start, f.mz_start]
    } else {
        [f.n_end, f.mx_end, f.my_end, f.mz_end]
    }
}

/// The larger S_L of the held operating and the installed support states (ASME B31.3
/// §302.3.5(d)), and which of them it is when the case has both.
fn governing_sustained(held: f64, installed: Option<f64>) -> (f64, Option<SustainedSupportState>) {
    match installed {
        Some(si) if si > held => (si, Some(SustainedSupportState::Installed)),
        Some(_) => (held, Some(SustainedSupportState::Operating)),
        None => (held, None),
    }
}

/// S_L at each member end of one solved case. Pass the installed solution for the
/// design envelope, or None to inspect just the operating support state. The upper bound
/// uses certified member forces when the case has them.
fn case_sustained_stress(
    net: &PipingNetwork,
    opts: &StressOptions,
    condition_id: &str,
    compiled: &CompiledModel,
    case: &SolvedCases,
    installed: Option<&AnalysisResults3D>,
) -> Result<SustainedFloor, String> {
    let mut sections = HashMap::with_capacity(compiled.edges.len());
    for e in &compiled.edges {
        let rigid = net
            .stress_data
            .sections
            .get(&e.edge_id)
            .is_some_and(|section| section.rigid_mass_kg.is_some());
        if !rigid {
            sections.insert(e.edge_id, edge_section(net, opts, e)?);
        }
    }
    let by_id = |r: &AnalysisResults3D| -> HashMap<usize, ElementForces3D> {
        r.element_forces.iter().map(|f| (f.element_id, f.clone())).collect()
    };
    let sus = by_id(&case.sus);
    let inst = installed.map(by_id);
    let mut out = HashMap::with_capacity(2 * compiled.elements.len());
    for em in &compiled.elements {
        let id = em.solver_element_id;
        let (Some(sec), Some(fs)) = (sections.get(&em.edge_id), sus.get(&id)) else {
            continue;
        };
        let fi = inst.as_ref().and_then(|m| m.get(&id));
        let bs = case.bounds.as_ref().and_then(|b| b.sus.get(&id));
        let bi = case.bounds.as_ref().and_then(|b| b.sus_installed.get(&id));
        for start in [true, false] {
            let sif = ExpansionSifs::at_end(em, start);
            let i_sus = opts.sustained_index(sif.i_in.max(sif.i_out), sif.is_bend);
            let i_t_sus = (0.75 * sif.i_t).max(1.0);
            let sl_of = |x: [f64; 4]| sec.sustained(x[0], x[1], x[2], x[3], i_sus, i_t_sus);
            let w = |v: f64, b: f64| v.abs() + b;
            let ub_of = |x: [f64; 4], b: &ForceBound3D| {
                sec.sustained(w(x[0], b.n), w(x[1], b.t), w(x[2], b.my), w(x[3], b.mz), i_sus, i_t_sus)
            };
            let held = end_forces(fs, start);
            let installed = fi.map(|f| end_forces(f, start));
            let (sl_mpa, support_state) = governing_sustained(sl_of(held), installed.map(sl_of));
            let sl = AllowableSustained { sl_mpa, condition_id: condition_id.to_owned(), support_state };
            let ub = match (bs, installed, bi) {
                (Some(bs), None, _) => Some(ub_of(held, bs)),
                (Some(bs), Some(x), Some(bi)) => Some(nan_max(ub_of(held, bs), ub_of(x, bi))),
                _ => None,
            };
            out.insert((id, start), (sl, ub.map(formula_ub)));
        }
    }
    Ok(out)
}

/// Diagnostic only. Recover S_L before either the installed-state maximum
/// or the cross-condition envelope. Rigid spans have no pipe stress.
#[cfg(any(test, feature = "commercial-review"))]
pub(crate) fn held_sustained_by_edge(
    net: &PipingNetwork,
    opts: &StressOptions,
    sol: &ConditionSolution,
) -> Result<HashMap<EdgeId, f64>, String> {
    let [case] = sol.cases.as_slice() else {
        return Err("Expected a single friction setting for Alt-SUS".into());
    };
    let ends = case_sustained_stress(net, opts, &sol.cond.id, &sol.compiled, case, None)?;
    let mut peak = HashMap::new();
    for member in &sol.compiled.elements {
        for start in [true, false] {
            if let Some((sl, _)) = ends.get(&(member.solver_element_id, start)) {
                peak.entry(member.edge_id)
                    .and_modify(|v: &mut f64| *v = v.max(sl.sl_mpa))
                    .or_insert(sl.sl_mpa);
            }
        }
    }
    Ok(peak)
}

/// XML EXP = OPE - installed SUS. Subtract the exact signed member actions
/// before taking an end or run maximum. A shared SUS may be attached to a
/// different OPE condition. Never substitute the held-support envelope.
#[cfg(any(test, feature = "commercial-review"))]
pub(crate) fn xml_expansion_by_edge(
    net: &PipingNetwork,
    opts: &StressOptions,
    operating: &ConditionSolution,
    sustained: &ConditionSolution,
) -> Option<HashMap<EdgeId, f64>> {
    let ([a], [b]) = (operating.cases.as_slice(), sustained.cases.as_slice()) else { return None };
    let (ca, cb) = (&operating.compiled, &sustained.compiled);
    if !a.converged || !b.converged || member_list(ca) != member_list(cb) {
        return None;
    }
    let mut sections = HashMap::new();
    let other: HashMap<_, _> = cb.edges.iter().map(|e| (e.edge_id, e)).collect();
    for e in &ca.edges {
        let peer = other.get(&e.edge_id)?;
        if e.pressure_pa != peer.pressure_pa || e.dims.od_m != peer.dims.od_m || e.dims.wall_m != peer.dims.wall_m {
            return None;
        }
        if !net.stress_data.sections.get(&e.edge_id).is_some_and(|s| s.rigid_mass_kg.is_some()) {
            sections.insert(e.edge_id, (edge_section(net, opts, e).ok()?, e.displacement_scale));
        }
    }
    let installed = b.sus_installed.as_ref().unwrap_or(&b.sus);
    let ope: HashMap<_, _> = a.ope.element_forces.iter().map(|f| (f.element_id, f)).collect();
    let sus: HashMap<_, _> = installed.element_forces.iter().map(|f| (f.element_id, f)).collect();
    let mut peak = HashMap::new();
    for member in &ca.elements {
        let Some((sec, scale)) = sections.get(&member.edge_id) else { continue };
        let id = member.solver_element_id;
        for start in [true, false] {
            let u = end_forces(ope.get(&id)?, start);
            let v = end_forces(sus.get(&id)?, start);
            let delta = std::array::from_fn(|i| u[i] - v[i]);
            let sif = ExpansionSifs::at_end(member, start);
            let se = sec.expansion(delta, &sif, [0.; 4]) * scale;
            if !se.is_finite() { return None; }
            peak.entry(member.edge_id).and_modify(|p: &mut f64| *p = p.max(se)).or_insert(se);
        }
    }
    Some(peak)
}

/// Section properties of one edge for the ASME B31.3 stress formulas: nominal for the
/// displacement range S_E, corroded for the sustained S_L, plus the pressure end thrust.
pub(crate) struct EdgeSection {
    a_nom: f64,
    z_nom: f64,
    a_corr: f64,
    z_corr: f64,
    /// Pressure axial end thrust P·A_bore, kN.
    thrust_kn: f64,
}

/// Of two pressure design checks of one edge, the one with the smaller margin
/// `available - tm`, so the reported wall check is the governing one.
fn thinner_margin(a: Option<PressureDesign>, b: Option<PressureDesign>) -> Option<PressureDesign> {
    match (a, b) {
        (Some(x), Some(y)) => Some(if y.available_m - y.tm_m < x.available_m - x.tm_m { y } else { x }),
        (x, y) => x.or(y),
    }
}

fn lower_miter_margin(a: Option<MiterPressureDesign>, b: Option<MiterPressureDesign>) -> Option<MiterPressureDesign> {
    match (a, b) {
        (Some(x), Some(y)) => Some(if y.margin() < x.margin() { y } else { x }),
        (x, y) => x.or(y),
    }
}

/// Limits of ASME B31.3 §306.3 on the change in direction α = 2θ at one miter joint, which
/// depend on the fluid service the model does not record: over 45° the bend is for Category D
/// Fluid Service only (§306.3.2), over 22.5° it may not be used under severe cyclic
/// conditions (§306.3.3).
fn miter_checks(edge_meta: &CompiledEdgeMeta, m: MiterMeta, warnings: &mut Vec<String>) {
    let alpha = 2.0 * m.cut_angle_rad.to_degrees();
    if alpha > 45.0 {
        warnings.push(format!(
            "Edge {}: miter joints turn the pipe by α = {alpha:.1}° each, over 45°: ASME B31.3 §306.3.2 limits such a miter bend to Category D Fluid Service.",
            edge_meta.edge_id
        ));
    } else if alpha > 22.5 {
        warnings.push(format!(
            "Edge {}: miter joints turn the pipe by α = {alpha:.1}° each, over 22.5°: ASME B31.3 §306.3.3 does not allow such a miter bend under severe cyclic conditions.",
            edge_meta.edge_id
        ));
    }
}

fn lower_external_margin(
    a: Option<ExternalPressureCheck>,
    b: Option<ExternalPressureCheck>,
) -> Option<ExternalPressureCheck> {
    match (a, b) {
        (Some(x), Some(y)) => Some(
            if y.allowable_kpa / y.external_kpa < x.allowable_kpa / x.external_kpa { y } else { x },
        ),
        (x, y) => x.or(y),
    }
}

/// ASME B31.3 §304.1.3 / §304.2.4 check of a pipe or bend under negative gauge pressure.
/// The design length is not modelled, so L/D_o is entered at 50, the longest Figure G
/// covers; A falls as L grows, so this is the unstiffened (conservative) case.
fn external_pressure_check(
    opts: &StressOptions,
    edge_meta: &crate::compiler::CompiledEdgeMeta,
    mat: &piping_ir::MaterialSpec,
    sh_mpa: f64,
) -> Result<ExternalPressureCheck, String> {
    let t = edge_meta.temperature_c;
    let chart = external_pressure::chart_for(mat.grade, t).ok_or_else(|| {
        format!(
            "material '{}' has no external pressure chart in ASME BPVC II-D Table 1A",
            edge_meta.material_key
        )
    })?;
    let wall = edge_meta.dims.wall_m;
    external_pressure::check(&ExternalPressureInput {
        od_m: edge_meta.dims.od_m,
        t_m: wall * (1.0 - opts.mill_tolerance) - edge_meta.corrosion_allowance_m,
        length_m: 50.0 * edge_meta.dims.od_m,
        external_kpa: -edge_meta.pressure_pa / 1000.0,
        chart,
        temp_c: t,
        s_mpa: sh_mpa,
        sy_mpa: mat.try_yield_strength_mpa(t, wall),
    })
}

pub(crate) struct ExpansionSifs {
    pub(crate) i_in: f64,
    pub(crate) i_out: f64,
    pub(crate) i_t: f64,
    pub(crate) i_a: f64,
    pub(crate) in_plane: Option<[f64; 2]>,
    pub(crate) is_bend: bool,
}

impl ExpansionSifs {
    pub(crate) fn at_end(element: &CompiledElementMeta, start: bool) -> Self {
        let (i_in, i_out, i_t, in_plane) = if start {
            (
                element.i_in_start,
                element.i_out_start,
                element.i_t_start,
                element.in_plane_start,
            )
        } else {
            (
                element.i_in_end,
                element.i_out_end,
                element.i_t_end,
                element.in_plane_end,
            )
        };
        // Eq. (17): bends use unity for axial stress; other components use their out-of-plane SIF.
        let i_a = if element.is_bend { 1.0 } else { i_out };
        Self {
            i_in,
            i_out,
            i_t,
            i_a,
            in_plane,
            is_bend: element.is_bend,
        }
    }

    pub(crate) fn envelope(&self, other: &Self) -> Self {
        Self {
            i_in: self.i_in.max(other.i_in),
            i_out: self.i_out.max(other.i_out),
            i_t: self.i_t.max(other.i_t),
            i_a: self.i_a.max(other.i_a),
            in_plane: self.in_plane.or(other.in_plane),
            is_bend: self.is_bend || other.is_bend,
        }
    }
}

/// Record the same inputs used by the check, before any rounding or edge envelope.
/// A missing member leaves the trace absent, never an inferred pipe endpoint.
#[allow(clippy::too_many_arguments)]
fn stress_end(
    compiled: &CompiledModel,
    id: usize,
    start: bool,
    condition: (&str, bool),
    subtract: Option<(&str, bool)>,
    [axial_kn, mt, my, mz]: [f64; 4],
    section: &EdgeSection,
    sustained: Option<(f64, f64)>,
    sif: &ExpansionSifs,
    stress_scale: f64,
) -> Option<Box<StressEnd>> {
    let member = compiled.ope_input.elements.get(&id.to_string())?;
    let (area_m2, section_modulus_m3, indices, in_plane_yz) = match sustained {
        Some((i, t)) => (section.a_corr, section.z_corr, [1.0, i, i, t], None),
        None => (section.a_nom, section.z_nom, [sif.i_a, sif.i_in, sif.i_out, sif.i_t], sif.in_plane),
    };
    Some(Box::new(StressEnd {
        element_id: id,
        start,
        solver_node_id: if start { member.node_i } else { member.node_j },
        condition_id: condition.0.to_owned(),
        frictionless_repeat: condition.1,
        subtract_condition_id: subtract.map(|(c, _)| c.to_owned()),
        subtract_frictionless_repeat: subtract.map(|(_, repeat)| repeat),
        axial_kn,
        moments_knm: [mt, my, mz],
        pressure_thrust_kn: sustained.map(|_| section.thrust_kn),
        area_m2,
        section_modulus_m3,
        indices,
        in_plane_yz,
        stress_scale,
    }))
}

impl EdgeSection {
    /// Sustained longitudinal stress S_L (MPa) from member end forces (kN, kN·m; `n` positive
    /// in tension). F_a is the member force plus the pressure force P·A_f, added with their
    /// signs: ASME B31.3 §320.2 says F_a "includes the sustained force due to pressure", so
    /// compression in the member offsets the pressure thrust (as CAESAR II reports it). The
    /// network has no expansion joints, the exception that clause leaves to the designer.
    /// Magnitudes widened by a bound (`|n| + b`) still give an upper bound, since
    /// `|n + P·A_f| <= |n| + P·A_f`.
    pub(crate) fn sustained(&self, n: f64, mt: f64, my: f64, mz: f64, i_sus: f64, i_t_sus: f64) -> f64 {
        self.longitudinal((n + self.thrust_kn).abs(), mt, my, mz, i_sus, i_t_sus)
    }

    /// Longitudinal stress of occasional loads (MPa): eqs. (23a)–(23d) of §320.2, as
    /// §302.3.6(a) allows, on the same corroded section as S_L but without the pressure
    /// thrust, which belongs to S_L.
    pub(crate) fn occasional(&self, n: f64, mt: f64, my: f64, mz: f64, i_sus: f64, i_t_sus: f64) -> f64 {
        self.longitudinal(n.abs(), mt, my, mz, i_sus, i_t_sus)
    }

    /// Eq. (23a) `√((S_a + S_b)² + (2·S_t)²)` with S_a = F_a/A_p (I_a = 1), S_b = I·M_b/Z and
    /// S_t = I_t·M_t/(2·Z), all on the section less allowances (§320.1).
    fn longitudinal(&self, fa_kn: f64, mt: f64, my: f64, mz: f64, i_sus: f64, i_t_sus: f64) -> f64 {
        let s_a = fa_kn / self.a_corr / 1000.0;
        let s_b = (i_sus * my.hypot(mz)) / self.z_corr / 1000.0;
        let s_t = (i_t_sus * mt.abs()) / (2.0 * self.z_corr) / 1000.0;
        (s_a + s_b).hypot(2.0 * s_t)
    }

    /// B31.3 eqs. (17) and (18), MPa. A nonzero `error` encloses each force range.
    pub(crate) fn expansion(&self, [n, mt, my, mz]: [f64; 4], sif: &ExpansionSifs, error: [f64; 4]) -> f64 {
        let (mi, mo) = match sif.in_plane {
            Some([ny, nz]) => {
                let len = ny.hypot(nz);
                if len.is_normal() {
                    let (ny, nz) = (ny / len, nz / len);
                    (ny * my + nz * mz, -nz * my + ny * mz)
                } else {
                    // A degenerate direction (the compiler projects a bend normal that is
                    // perpendicular to the member, so this is not expected) would give NaN,
                    // which `f64::max` drops downstream. Use the bound valid for every unit
                    // direction instead: hypot(i_in·Mi, i_out·Mo) ≤ max(i_in, i_out)·hypot(My, Mz).
                    let m = my.hypot(mz);
                    if sif.i_in >= sif.i_out { (m, 0.0) } else { (0.0, m) }
                }
            }
            // Straight members and concentric reducers have equal bending SIFs.
            None => (my, mz),
        };
        let s_a = sif.i_a * (n.abs() + error[0]) / self.a_nom;
        // The rotation preserves the moment error norm; the largest bending SIF bounds
        // its amplification. Add it to the intensified norm by the triangle inequality.
        let bending_error = sif.i_in.max(sif.i_out) * error[2].hypot(error[3]);
        let s_b = ((sif.i_in * mi).hypot(sif.i_out * mo) + bending_error) / self.z_nom;
        let two_s_t = sif.i_t * (mt.abs() + error[1]) / self.z_nom;
        (s_a + s_b).hypot(two_s_t) / 1000.0
    }
}

pub(crate) fn edge_section(
    net: &PipingNetwork,
    opts: &StressOptions,
    edge_meta: &crate::compiler::CompiledEdgeMeta,
) -> Result<EdgeSection, String> {
    let od = edge_meta.dims.od_m;
    let t_nom = edge_meta.dims.wall_m;
    // Heavy cast/forged pump casings rigidized in FEA are governed by API 610 nozzle
    // loads rather than thin-walled Schedule pipe bending stress; scale casing section
    // area/modulus consistently with its rigidized stiffness while keeping Valve & Pipe
    // edges on their exact nominal pipe sections.
    let is_rigid_pump = opts.rigidize_valves_and_pumps
        && net
            .edge(edge_meta.edge_id)
            .is_some_and(|e| matches!(e.kind, EdgeKind::Pump { .. }));
    let casing_factor = if is_rigid_pump {
        RIGID_STIFFNESS_FACTOR
    } else {
        1.0
    };
    let t_corr = t_nom - edge_meta.corrosion_allowance_m;
    if !(t_corr > 1e-6 && 2.0 * t_corr < od) {
        return Err(format!(
            "Edge {}: corrosion allowance ({:.4} m) exceeds usable wall thickness ({:.4} m)",
            edge_meta.edge_id, edge_meta.corrosion_allowance_m, t_nom
        ));
    }
    let id_corr = od - 2.0 * t_corr;
    let a_bore_corr = 0.25 * PI * id_corr * id_corr;
    Ok(EdgeSection {
        a_nom: edge_meta.dims.area_metal_m2 * casing_factor,
        z_nom: edge_meta.dims.section_modulus_m3 * casing_factor,
        a_corr: 0.25 * PI * (od * od - id_corr * id_corr) * casing_factor,
        z_corr: (PI / 32.0) * (od.powi(4) - id_corr.powi(4)) / od * casing_factor,
        thrust_kn: (edge_meta.pressure_pa.max(0.0) * 1e-3) * a_bore_corr,
    })
}

// Preserve the source order within each edge, including non-contiguous bend
// segments. The range check keeps the last member in a tie.
fn elements_by_edge(compiled: &CompiledModel) -> HashMap<EdgeId, Vec<&CompiledElementMeta>> {
    let mut by_edge = HashMap::with_capacity(compiled.edges.len());
    for em in &compiled.elements {
        by_edge.entry(em.edge_id).or_insert_with(Vec::new).push(em);
    }
    by_edge
}

#[allow(clippy::too_many_arguments)]
fn evaluate_compiled_results(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    opts: &StressOptions,
    compiled: &CompiledModel,
    backbone: bool,
    frictionless_repeat: bool,
    sus_results: &AnalysisResults3D,
    ope_results: &AnalysisResults3D,
    // SUS with the installed support state, when it differs from `sus_results` (held state).
    sus_installed: Option<&AnalysisResults3D>,
    converged: bool,
    mut certificate: StressCertificate,
    mut warnings: Vec<String>,
    // Already widened for force recovery (`widen_for_recovery`).
    bounds: Option<&ForceBounds>,
    // S_L of every operating condition at each member end, for the eq. (1b) S_A.
    floor: Option<&SustainedFloor>,
) -> Result<StressResult, String> {
    let sus_ef: HashMap<usize, &ElementForces3D> = sus_results
        .element_forces
        .iter()
        .map(|ef| (ef.element_id, ef))
        .collect();
    let ope_ef: HashMap<usize, &ElementForces3D> = ope_results
        .element_forces
        .iter()
        .map(|ef| (ef.element_id, ef))
        .collect();
    let inst_ef: Option<HashMap<usize, &ElementForces3D>> = sus_installed
        .map(|r| r.element_forces.iter().map(|ef| (ef.element_id, ef)).collect());

    let elems_by_edge = elements_by_edge(compiled);

    let mut edge_results = Vec::with_capacity(compiled.edges.len());
    let mut max_sl_ratio = 0.0_f64;
    let mut max_se_ratio = 0.0_f64;

    for edge_meta in &compiled.edges {
        if net
            .stress_data
            .sections
            .get(&edge_meta.edge_id)
            .is_some_and(|section| section.rigid_mass_kg.is_some())
        {
            continue;
        }
        let mat = net
            .materials
            .get(&edge_meta.material_key)
            .ok_or_else(|| format!("Missing material '{}'", edge_meta.material_key))?;
        // S_L is limited by S_h at the operating temperature (§302.3.5(c)); S_A takes S_c and
        // S_h at the lowest and highest metal temperatures of the installed–operating cycle
        // (§302.3.5(d)), which for a line operating below its installation temperature are
        // the other way round.
        let wall = edge_meta.dims.wall_m;
        let sh = mat.allowable_mpa_for_wall(edge_meta.temperature_c, wall);
        let t_cycle_lo = net.install_temperature_c.min(edge_meta.temperature_c);
        let t_cycle_hi = net.install_temperature_c.max(edge_meta.temperature_c);
        let sc_cycle = mat.allowable_mpa_for_wall(t_cycle_lo, wall);
        let sh_cycle = mat.allowable_mpa_for_wall(t_cycle_hi, wall);
        if mat.allowable_depends_on_product_form(wall) && mat.product_form.is_none() {
            let msg = format!(
                "Material '{}': Table A-1M lists {} over 10 mm wall on a seamless line (lower allowable) and a welded line; the product form is not recorded, so the seamless line is used.",
                edge_meta.material_key, mat.name
            );
            if !warnings.contains(&msg) {
                warnings.push(msg);
            }
        }
        let f_cycle = cycle_factor_f(cond.cycles, max_stress_range_factor(mat, t_cycle_hi));
        // Table A-1M only gives allowables between the grade's limits; past them the
        // interpolation clamps, so the ratio would be computed against a value the code
        // does not grant.
        let temperature_within_limits = match mat.temperature_limits_c(edge_meta.dims.wall_m) {
            None => true,
            Some((t_min, t_max)) => {
                let mut ok = true;
                for (label, t) in [
                    ("operating", edge_meta.temperature_c),
                    ("installation", net.install_temperature_c),
                ] {
                    if t > t_max {
                        ok = false;
                        warnings.push(format!(
                            "Edge {}: {label} metal temperature {t:.1} °C is above the {t_max:.0} °C maximum of Table A-1M for this material; no allowable stress applies.",
                            edge_meta.edge_id
                        ));
                    } else if t < t_min {
                        ok = false;
                        warnings.push(format!(
                            "Edge {}: {label} metal temperature {t:.1} °C is below the {t_min:.0} °C minimum of Table A-1M for this material at its {:.1} mm nominal wall; ASME B31.3 §323.2.2 (impact testing) must be assessed.",
                            edge_meta.edge_id,
                            edge_meta.dims.wall_m * 1000.0
                        ));
                    }
                }
                ok
            }
        };

        let sec = edge_section(net, opts, edge_meta)?;
        let w_weld = weld_factor(mat, edge_meta.temperature_c, opts, &edge_meta.material_key, &mut warnings);
        // A miter bend is straight pipe between its joints: §304.1.2 for the pipe, §304.2.3
        // for the bend; eq. (3c) of §304.2.1 is for curved pipe only.
        let design = pressure_design(&PressureDesignInput {
            od_m: edge_meta.dims.od_m,
            wall_m: edge_meta.dims.wall_m,
            bend_radius_m: edge_meta.bend_radius_m.filter(|_| edge_meta.miter.is_none()),
            pressure_kpa: edge_meta.pressure_pa / 1000.0,
            s_mpa: sh,
            e_quality: opts.quality_factor_e,
            w_weld,
            y_coeff: match (opts.y_coeff, mat.grade) {
                (-1.0, MaterialGrade::Custom) => 0.4,
                (-1.0, _) => mat.y_coeff(edge_meta.temperature_c),
                (y, _) => y,
            },
            allowance_m: edge_meta.corrosion_allowance_m,
            mill_tolerance: opts.mill_tolerance,
        });
        let external_pressure = if edge_meta.pressure_pa < 0.0 {
            match external_pressure_check(opts, edge_meta, mat, sh) {
                Ok(check) => Some(check),
                Err(reason) => {
                    warnings.push(format!(
                        "Edge {}: negative gauge pressure and no ASME B31.3 §304.1.3 external-pressure check: {reason}.",
                        edge_meta.edge_id
                    ));
                    None
                }
            }
        } else {
            None
        };
        let miter_pressure = edge_meta.miter.and_then(|m| {
            miter_checks(edge_meta, m, &mut warnings);
            if edge_meta.pressure_pa < 0.0 {
                return None;
            }
            miter_pressure_design(&MiterPressureInput {
                od_m: edge_meta.dims.od_m,
                wall_m: edge_meta.dims.wall_m,
                joints: m.joints,
                cut_angle_rad: m.cut_angle_rad,
                effective_radius_m: m.effective_radius_m,
                pressure_kpa: edge_meta.pressure_pa / 1000.0,
                s_mpa: sh,
                e_quality: opts.quality_factor_e,
                w_weld,
                allowance_m: edge_meta.corrosion_allowance_m,
                mill_tolerance: opts.mill_tolerance,
            })
        });
        let pressure_pass = if edge_meta.pressure_pa < 0.0 {
            external_pressure.map(|x| x.pass)
        } else {
            let pass = design.and_then(|d| d.pass);
            if pass.is_none() {
                warnings.push(format!(
                    "Edge {}: input or geometry outside the thin-wall pressure design check (§304.1.2/§304.2.1).",
                    edge_meta.edge_id
                ));
            }
            match (edge_meta.miter, miter_pressure) {
                (Some(m), None) if m.cut_angle_rad.to_degrees() * 2.0 > 3.0 => {
                    warnings.push(format!(
                        "Edge {}: miter bend outside the pressure design equations of §304.2.3; its pressure design is not verified.",
                        edge_meta.edge_id
                    ));
                    None
                }
                (_, Some(mp)) => match mp.pass {
                    None => {
                        warnings.push(format!(
                            "Edge {}: miter bend of {} joints with θ = {:.1}° above 22.5°: eqs. (4a) and (4b) of §304.2.3 do not apply, so its pressure design is not verified.",
                            edge_meta.edge_id, mp.joints, mp.cut_angle_deg
                        ));
                        None
                    }
                    Some(ok) => pass.map(|p| p && ok),
                },
                _ => pass,
            }
        };
        let pressure_thickness_ok = pressure_pass == Some(true);

        let mut sl_end = None;
        let mut se_end = None;
        let mut best_sl = 0.0_f64;
        let mut best_sl_ratio = 0.0_f64;
        let mut best_sl_state = inst_ef.as_ref().map(|_| SustainedSupportState::Operating);
        let mut best_sl_installed: Option<f64> = None;
        let mut best_se = 0.0_f64;
        let mut best_se_state = best_sl_state;
        let mut best_sa = opts.allowable_range(f_cycle, sc_cycle, sh_cycle, 0.0);
        let mut best_sa_sustained: Option<AllowableSustained> = None;
        let mut best_se_ratio = 0.0_f64;
        let mut ratio_upper_bound = bounds.map(|_| 0.0_f64);

        let elem_list = elems_by_edge
            .get(&edge_meta.edge_id)
            .map(Vec::as_slice)
            .unwrap_or(&[]);

        for em in elem_list {
            let Some(fs) = sus_ef.get(&em.solver_element_id) else {
                continue;
            };
            let Some(fo) = ope_ef.get(&em.solver_element_id) else {
                continue;
            };
            let fi = inst_ef.as_ref().and_then(|m| m.get(&em.solver_element_id));
            let inst_end = |start: bool| {
                fi.map(|f| {
                    if start {
                        [f.n_start, f.mx_start, f.my_start, f.mz_start]
                    } else {
                        [f.n_end, f.mx_end, f.my_end, f.mz_end]
                    }
                })
            };

            let ends = [
                (
                    (fs.n_start, fs.mx_start, fs.my_start, fs.mz_start),
                    (fo.n_start, fo.mx_start, fo.my_start, fo.mz_start),
                    ExpansionSifs::at_end(em, true),
                    inst_end(true),
                ),
                (
                    (fs.n_end, fs.mx_end, fs.my_end, fs.mz_end),
                    (fo.n_end, fo.mx_end, fo.my_end, fo.mz_end),
                    ExpansionSifs::at_end(em, false),
                    inst_end(false),
                ),
            ];
            if inst_ef.is_some() && fi.is_none() {
                return Err(format!(
                    "Element {} missing from the installed-support sustained solve",
                    em.solver_element_id
                ));
            }

            let element_bounds = bounds.and_then(|b| {
                let inst = match fi {
                    Some(_) => Some(b.sus_installed.get(&em.solver_element_id)?),
                    None => None,
                };
                Some((b.sus.get(&em.solver_element_id)?, b.ope.get(&em.solver_element_id)?, inst))
            });
            if bounds.is_some() && element_bounds.is_none() {
                // A member without a bound leaves the edge without a certified ratio.
                ratio_upper_bound = None;
            }
            let floor_at = |start: bool| floor.and_then(|f| f.get(&(em.solver_element_id, start)));
            if [true, false].into_iter().any(|start| floor_at(start).is_some_and(|(_, ub)| ub.is_none())) {
                // So does a condition whose S_L enters S_A without a bound.
                ratio_upper_bound = None;
            }

            for (start, ((n_s, mt_s, my_s, mz_s), (n_o, mt_o, my_o, mz_o), sif, inst)) in [true, false].into_iter().zip(ends) {
                let i_max = sif.i_in.max(sif.i_out);
                let i_sus = opts.sustained_index(i_max, sif.is_bend);
                let i_t_sus = (0.75 * sif.i_t).max(1.0);

                // Sustained longitudinal stress SL (ASME B31.3 para. 302.3.5 / 320.2): the
                // larger of the held operating and the installed support states (§302.3.5(d)).
                let sl_held = sec.sustained(n_s, mt_s, my_s, mz_s, i_sus, i_t_sus);
                let sl_inst = inst.map(|[n, mt, my, mz]| sec.sustained(n, mt, my, mz, i_sus, i_t_sus));
                if let Some(si) = sl_inst {
                    best_sl_installed = Some(best_sl_installed.map_or(si, |b| b.max(si)));
                }
                let (sl, sl_state) = governing_sustained(sl_held, sl_inst);
                let sl_r = if sh > 0.0 { sl / sh } else { f64::INFINITY };

                // Expansion stress range SE from (OPE - SUS) using nominal section & B31J SIFs.
                // Per ASME B31.3 §319.5.1, cold spring C does NOT reduce SE. When a support
                // changes state, SE is the larger of the ranges against the installed SUS
                // (CAESAR II's EXP = OPE - SUS) and against the held SUS (the range in the
                // operating support configuration); ties go to the installed state.
                let d = [n_o - n_s, mt_o - mt_s, my_o - my_s, mz_o - mz_s];
                let se_held = sec.expansion(d, &sif, [0.0; 4]);
                let d_inst = inst.map(|[n, mt, my, mz]| [n_o - n, mt_o - mt, my_o - my, mz_o - mz]);
                let se_inst = d_inst.map(|di| sec.expansion(di, &sif, [0.0; 4]));
                let (se, se_state) = match se_inst {
                    Some(si) if si >= se_held => (si, Some(SustainedSupportState::Installed)),
                    Some(_) => (se_held, Some(SustainedSupportState::Operating)),
                    None => (se_held, None),
                };
                // §319.2.2(b)(4): forces solved at E_m, stresses back to E_a (1 otherwise).
                let se = se * edge_meta.displacement_scale;

                // Liberal allowable stress range SA per ASME B31.3 eq. (1b), with S_L the
                // largest sustained stress of any support condition (§302.3.5(d)).
                let floor_end = floor_at(start);
                let floor_sl = floor_end.map(|(f, _)| f).filter(|f| f.sl_mpa > sl);
                let sl_sa = floor_sl.map_or(sl, |f| f.sl_mpa);
                let sa = opts.allowable_range(f_cycle, sc_cycle, sh_cycle, sl_sa);
                let se_r = if sa > 0.0 { se / sa } else { f64::INFINITY };

                // Bound the stresses using the member force errors. SA shrinks as SL grows.
                if let (Some(ub), Some((bs, bo, bi))) = (ratio_upper_bound.as_mut(), element_bounds) {
                    let w = |v: f64, b: f64| v.abs() + b;
                    let sl_inst_ub = match (inst, bi) {
                        (Some([n, mt, my, mz]), Some(bi)) => {
                            sec.sustained(w(n, bi.n), w(mt, bi.t), w(my, bi.my), w(mz, bi.mz), i_sus, i_t_sus)
                        }
                        _ => 0.0,
                    };
                    let sl_ub = formula_ub(nan_max(
                        sec.sustained(w(n_s, bs.n), w(mt_s, bs.t), w(my_s, bs.my), w(mz_s, bs.mz), i_sus, i_t_sus),
                        sl_inst_ub,
                    ));
                    let error = [bs.n + bo.n, bs.t + bo.t, bs.my + bo.my, bs.mz + bo.mz];
                    let se_inst_ub = match (d_inst, bi) {
                        (Some(di), Some(bi)) => {
                            let error = [bi.n + bo.n, bi.t + bo.t, bi.my + bo.my, bi.mz + bo.mz];
                            sec.expansion(di, &sif, error)
                        }
                        _ => 0.0,
                    };
                    let se_ub =
                        formula_ub(nan_max(sec.expansion(d, &sif, error), se_inst_ub) * edge_meta.displacement_scale);
                    let sl_sa_ub = floor_end.and_then(|(_, u)| *u).map_or(sl_ub, |u| nan_max(sl_ub, u));
                    let sa_lb = allowable_lb(opts.allowable_range(f_cycle, sc_cycle, sh_cycle, sl_sa_ub));
                    let sl_r_ub = if sh > 0.0 { ratio_up(sl_ub, sh) } else { f64::INFINITY };
                    let se_r_ub = if sa_lb > 0.0 { ratio_up(se_ub, sa_lb) } else { f64::INFINITY };
                    *ub = ub.max(sl_r_ub).max(se_r_ub);
                    #[cfg(feature = "formal-bundle")]
                    if crate::formal_bundle::is_recording() {
                        let (condition_id, case) = crate::formal_bundle::context();
                        let q = |b: &ForceBound3D| [b.n, b.t, b.my, b.mz];
                        crate::formal_bundle::record(crate::formal_bundle::EndRecord {
                            condition_id,
                            case,
                            edge: format!("{:?}", edge_meta.edge_id),
                            element: em.solver_element_id,
                            start,
                            a_corr: sec.a_corr,
                            z_corr: sec.z_corr,
                            thrust_kn: sec.thrust_kn,
                            a_nom: sec.a_nom,
                            z_nom: sec.z_nom,
                            i_a: sif.i_a,
                            i_in: sif.i_in,
                            i_out: sif.i_out,
                            i_t: sif.i_t,
                            in_plane: sif.in_plane,
                            i_sus,
                            i_t_sus,
                            displacement_scale: edge_meta.displacement_scale,
                            sus: [n_s, mt_s, my_s, mz_s],
                            ope: [n_o, mt_o, my_o, mz_o],
                            inst,
                            b_sus: q(bs),
                            b_ope: q(bo),
                            b_inst: bi.map(q),
                            floor_ub: floor_end.and_then(|(_, u)| *u),
                            eq1b: opts.allowable_range_equation == crate::AllowableRangeEquation::Eq1b,
                            f: f_cycle,
                            sc: sc_cycle,
                            sh_a: sh_cycle,
                            sh,
                            sl_ub,
                            se_ub,
                            sa_lb,
                            ratio_ub: sl_r_ub.max(se_r_ub),
                        });
                    }
                }

                if sl_r >= best_sl_ratio {
                    best_sl = sl;
                    best_sl_ratio = sl_r;
                    best_sl_state = sl_state;
                    if opts.record_end_actions {
                        let q = match (sl_state, inst) {
                            (Some(SustainedSupportState::Installed), Some(q)) => q,
                            _ => [n_s, mt_s, my_s, mz_s],
                        };
                        sl_end = stress_end(
                            compiled, em.solver_element_id, start, (&cond.id, frictionless_repeat),
                            None, q, &sec, Some((i_sus, i_t_sus)), &sif, 1.0,
                        );
                    }
                }
                if se_r >= best_se_ratio {
                    best_se = se;
                    best_sa = sa;
                    best_se_ratio = se_r;
                    best_se_state = se_state;
                    if opts.record_end_actions {
                        let q = match (se_state, d_inst) {
                            (Some(SustainedSupportState::Installed), Some(q)) => q,
                            _ => d,
                        };
                        se_end = stress_end(
                            compiled, em.solver_element_id, start, (&cond.id, frictionless_repeat),
                            None, q, &sec, None, &sif, edge_meta.displacement_scale,
                        );
                    }
                    best_sa_sustained = opts.allowable_credits_sustained().then(|| {
                        floor_sl.cloned().unwrap_or_else(|| AllowableSustained {
                            sl_mpa: sl,
                            condition_id: cond.id.clone(),
                            support_state: sl_state,
                        })
                    });
                }
            }
        }

        let governing_ratio = best_sl_ratio.max(best_se_ratio);
        max_sl_ratio = max_sl_ratio.max(best_sl_ratio);
        max_se_ratio = max_se_ratio.max(best_se_ratio);

        edge_results.push(EdgeStressResult {
            sl_end,
            se_end,
            edge_id: edge_meta.edge_id,
            sl_mpa: best_sl,
            sh_mpa: sh,
            sl_ratio: best_sl_ratio,
            se_mpa: best_se,
            sa_mpa: best_sa,
            se_ratio: best_se_ratio,
            pressure_thickness_ok,
            flexibility_factor_k: edge_meta.flexibility_factor_k,
            sif_in_plane: edge_meta.sif_in_plane,
            sif_out_plane: edge_meta.sif_out_plane,
            sif_source: edge_meta.sif_source,
            pressure_design: design.filter(|d| d.pass.is_some()),
            miter_pressure,
            external_pressure,
            governing_ratio,
            temperature_within_limits,
            governing_ratio_upper_bound: ratio_upper_bound.map(|ub| ub.max(governing_ratio)),
            se_range: None,
            sl_support_state: best_sl_state,
            sl_installed_mpa: best_sl_installed,
            se_support_state: best_se_state,
            se_equivalent_cycles: None,
            sa_sustained: best_sa_sustained,
        });
    }
    if sus_installed.is_some() {
        let installed_governs: Vec<EdgeId> = edge_results
            .iter()
            .filter(|e| e.sl_support_state == Some(SustainedSupportState::Installed))
            .map(|e| e.edge_id)
            .collect();
        let held_range_governs: Vec<EdgeId> = edge_results
            .iter()
            .filter(|e| e.se_support_state == Some(SustainedSupportState::Operating))
            .map(|e| e.edge_id)
            .collect();
        let list = |ids: &[EdgeId]| {
            if ids.is_empty() {
                "none".to_string()
            } else {
                ids.iter().map(|id| format!("E{id}")).collect::<Vec<_>>().join(", ")
            }
        };
        warnings.push(format!(
            "Supports change state between installation and operation. S_L is the larger of the sustained case with the operating support state held and with the installed support state (ASME B31.3 §302.3.5(d)); the installed state governs S_L on {}. S_E is the larger of the ranges from the installed and from the held sustained state; the held state governs S_E on {}. Sustained reactions are those of the installed state, as in CAESAR II's sustained case; the held-state reactions are reported separately where they differ.",
            list(&installed_governs),
            list(&held_range_governs)
        ));
    }
    if bounds.is_some() {
        certificate.max_ratio_upper_bound = edge_results
            .iter()
            .map(|e| e.governing_ratio_upper_bound)
            .try_fold(0.0_f64, |acc, ub| ub.map(|u| acc.max(u)));
    }

    // Aggregate support reactions mapped to original pipe nodes, scaling thermal range by
    // (1 - 2/3 * C) * (Em / Ea) per ASME B31.3 §319.5.1.
    let mut sus_rxn_map = aggregate_reactions(&sus_results.reactions, &compiled.ground_to_pipe);
    let mut ope_rxn_map = aggregate_reactions(&ope_results.reactions, &compiled.ground_to_pipe);
    compiled.add_spring_preloads(&mut sus_rxn_map);
    compiled.add_ope_spring_preloads(&mut ope_rxn_map);
    let inst_rxn_map = sus_installed.map(|r| {
        let mut m = aggregate_reactions(&r.reactions, &compiled.ground_to_pipe);
        compiled.add_spring_preloads(&mut m);
        m
    });
    // Compare actual support resultants before applying the reporting modulus
    // and cold-spring factors. Never treat a missing reaction as zero demand.
    let mut bilinear_screens = Vec::new();
    for (&node_id, stops) in &net.stress_data.bilinear_stops {
        for stop in stops {
            let component = |reaction: &([f64; 3], [f64; 3])| match stop.dof {
                0..=2 => Some(reaction.0[stop.dof].abs()),
                3..=5 => Some(reaction.1[stop.dof - 3].abs()),
                _ => None,
            };
            let yield_load = stop.yield_load.filter(|y| y.is_finite() && *y > 0.0);
            let sustained = inst_rxn_map.as_ref().unwrap_or(&sus_rxn_map).get(&node_id)
                .and_then(component).filter(|x| x.is_finite());
            let operating = ope_rxn_map.get(&node_id).and_then(component).filter(|x| x.is_finite());
            let at_or_above_yield = sustained.zip(operating).zip(yield_load)
                .map(|((sus, ope), fy)| sus.max(ope) >= fy * (1.0 - crate::bilinear::YIELD_TOL));
            let motion = |res: &AnalysisResults3D| {
                let d = res.displacements.iter().find(|d| d.node_id == node_id)
                    .ok_or_else(|| format!("Missing bilinear displacement at N{node_id}"))?;
                Ok::<_, String>([d.ux, d.uy, d.uz, d.rx, d.ry, d.rz][stop.dof])
            };
            bilinear_screens.push(crate::BilinearScreen {
                backbone: if backbone {
                    Some(crate::BackboneMotion {
                        sustained: motion(sus_installed.unwrap_or(sus_results))?,
                        operating: motion(ope_results)?,
                        second_stiffness: stop.second_stiffness,
                    })
                } else { None },
                node_id,
                dof: stop.dof,
                condition_id: cond.id.clone(),
                frictionless_repeat: false,
                yield_load,
                sustained,
                operating,
                at_or_above_yield,
            });
        }
    }
    if backbone {
        warnings.push(crate::bilinear::LIMITATION.into());
        if let Some(note) = crate::bilinear::geometry_note(compiled, ope_results, &cond.id) {
            warnings.push(note);
        }
    } else if !bilinear_screens.is_empty() {
        warnings.push(crate::BILINEAR_LIMITATION.into());
    }
    let cold_spring = opts.cold_spring_fraction.clamp(0.0, 1.0);
    let hot_cs_scale = 1.0 - (2.0 / 3.0) * cold_spring;

    // `reactions`: sustained reactions of the installed state, operating (and cold) reactions
    // scaled from the held state, which has the operating support state, so the scaled range
    // holds no change of support state. `alt_reactions` (only when a support changes state):
    // the operating reactions scaled from the installed state instead, for the API 610
    // envelope below; they coincide with `reactions` when `hot_factor` is 1.
    let mut reactions = Vec::with_capacity(compiled.node_modulus_ratio.len());
    let mut alt_reactions = Vec::new();
    for (&node_id, &ratio) in &compiled.node_modulus_ratio {
        let (sus_f, sus_m) = sus_rxn_map
            .get(&node_id)
            .copied()
            .unwrap_or(([0.0; 3], [0.0; 3]));
        let (ope_raw_f, ope_raw_m) = ope_rxn_map
            .get(&node_id)
            .copied()
            .unwrap_or(([0.0; 3], [0.0; 3]));
        let installed = inst_rxn_map
            .as_ref()
            .map(|m| m.get(&node_id).copied().unwrap_or(([0.0; 3], [0.0; 3])));

        let hot_factor = hot_cs_scale * ratio;
        let scale = |base: [f64; 3], raw: [f64; 3], k: f64| -> [f64; 3] {
            std::array::from_fn(|i| base[i] + k * (raw[i] - base[i]))
        };
        let (cold_force_kn, cold_moment_knm) = if cold_spring > 0.0 {
            (
                Some(scale(sus_f, ope_raw_f, -cold_spring)),
                Some(scale(sus_m, ope_raw_m, -cold_spring)),
            )
        } else {
            (None, None)
        };
        let (prim_f, prim_m) = installed.unwrap_or((sus_f, sus_m));
        let held_differs = installed.is_some_and(|(f, m)| f != sus_f || m != sus_m);

        let result = SupportReactionResult {
            node_id,
            sus_force_kn: prim_f,
            sus_moment_knm: prim_m,
            ope_force_kn: scale(sus_f, ope_raw_f, hot_factor),
            ope_moment_knm: scale(sus_m, ope_raw_m, hot_factor),
            reaction_modulus_ratio: ratio,
            cold_force_kn,
            cold_moment_knm,
            sus_held_force_kn: held_differs.then_some(sus_f),
            sus_held_moment_knm: held_differs.then_some(sus_m),
        };
        if let Some((inst_f, inst_m)) = installed {
            alt_reactions.push(SupportReactionResult {
                ope_force_kn: scale(inst_f, ope_raw_f, hot_factor),
                ope_moment_knm: scale(inst_m, ope_raw_m, hot_factor),
                ..result.clone()
            });
        }
        reactions.push(result);
    }

    // Automatic API 610 Table 5 / Annex F pump nozzle checks. When a support changes state
    // the operating nozzle loads, whose thermal part is scaled like the reactions, are taken
    // from both sustained states and each pump keeps the worse (`ApiBase`). API 610 §6.5 asks
    // for satisfactory performance under the Table 5 loads "in the worst-case combination for
    // the pump in question", and the pump also stands cold under the sustained loads alone:
    // those are checked too, from each sustained state.
    let sustained_only = |held: bool| -> Vec<SupportReactionResult> {
        reactions
            .iter()
            .map(|r| {
                let (f, m) = if held {
                    (
                        r.sus_held_force_kn.unwrap_or(r.sus_force_kn),
                        r.sus_held_moment_knm.unwrap_or(r.sus_moment_knm),
                    )
                } else {
                    (r.sus_force_kn, r.sus_moment_knm)
                };
                SupportReactionResult { ope_force_kn: f, ope_moment_knm: m, ..r.clone() }
            })
            .collect()
    };
    let (held_sus_reactions, inst_sus_reactions) = (sustained_only(true), sustained_only(false));
    // Keep signed simultaneous vectors. Neither the worst pump check nor a
    // component envelope can reconstruct these after the cases are combined.
    let primary = if inst_ef.is_some() { NozzleBasis::Held } else { NozzleBasis::Common };
    let mut bases = vec![
        ApiBase { basis: primary, sus_ef: &sus_ef, reactions: &reactions, hot: true },
        ApiBase { basis: primary, sus_ef: &sus_ef, reactions: &held_sus_reactions, hot: false },
    ];
    if let Some(inst_ef) = inst_ef.as_ref() {
        bases.push(ApiBase { basis: NozzleBasis::Installed, sus_ef: inst_ef, reactions: &alt_reactions, hot: true });
        bases.push(ApiBase { basis: NozzleBasis::Installed, sus_ef: inst_ef, reactions: &inst_sus_reactions, hot: false });
    }
    let (mut pump_checks, mut loads) = if opts.auto_check_api610 {
        evaluate_pump_api610_checks(
            net,
            compiled,
            &elems_by_edge,
            &bases,
            &ope_ef,
            hot_cs_scale,
            (&cond.id, frictionless_repeat),
            &mut warnings,
        )
    } else {
        (Vec::new(), Vec::new())
    };
    let pump_nodes: std::collections::HashSet<_> = net.edges.iter()
        .filter(|e| matches!(e.kind, EdgeKind::Pump { .. }))
        .flat_map(|e| [e.from, e.to])
        .collect();
    let eligible: std::collections::HashSet<_> = net.nodes.iter()
        .filter(|n| matches!(n.support, SupportKind::Anchor | SupportKind::Flexible { .. }))
        .filter(|n| !pump_nodes.contains(&n.id))
        .map(|n| n.id)
        .collect();
    // Keep both sustained bases even when automatic pump checks are disabled.
    // ApiBase stores the simultaneous vector for each case in the ope_* fields.
    for base in &bases {
        for r in base.reactions.iter().filter(|r| eligible.contains(&r.node_id)) {
            loads.push(NozzleLoad {
                node_id: r.node_id,
                pump_edge_id: None,
                operating: base.hot,
                basis: base.basis,
                load: Load6::from_support_reaction(r.ope_force_kn, r.ope_moment_knm),
            });
        }
    }
    // The legacy reaction list zero-fills missing components. A schedule
    // must instead omit any row lacking its required solver resultants.
    loads.retain(|row| {
        if row.pump_edge_id.is_some() && !net.node(row.node_id).is_some_and(|n| {
            matches!(n.support, SupportKind::Anchor | SupportKind::Flexible { .. })
        }) {
            return true;
        }
        let reference = if row.basis == NozzleBasis::Installed {
            inst_rxn_map.as_ref().unwrap_or(&sus_rxn_map)
        } else {
            &sus_rxn_map
        };
        reference.contains_key(&row.node_id) && (!row.operating || ope_rxn_map.contains_key(&row.node_id))
    });
    let nozzle_load_sets = vec![NozzleLoadSet {
        condition_id: cond.id.clone(),
        frictionless_repeat: false,
        converged,
        split_support_state: inst_ef.is_some(),
        initial_stiffness_only: !backbone && !bilinear_screens.is_empty(),
        loads,
    }];
    for check in &mut pump_checks {
        check.condition_id = Some(cond.id.clone());
    }

    let max_displacement_m = ope_results
        .displacements
        .iter()
        .map(|d| (d.ux * d.ux + d.uy * d.uy + d.uz * d.uz).sqrt())
        .fold(0.0_f64, f64::max);

    let pipeline = match &opts.pipeline_code {
        Some(p) => Some(crate::pipeline_codes::evaluate_pipeline_code(
            net, cond, p, compiled, &elems_by_edge, &sus_ef, &ope_ef, inst_ef.as_ref(),
        )?),
        None => None,
    };

    let max_ratio = max_sl_ratio.max(max_se_ratio);
    // API 610 nozzle loads are part of the verdict: a pump that fails, or that cannot be
    // evaluated, does not let the line pass.
    let pumps_ok = pump_checks.iter().all(|p| p.passed == Some(true));
    let passed = converged
        && max_ratio <= 1.0
        && edge_results
            .iter()
            .all(EdgeStressResult::wall_and_temperature_ok)
        && pumps_ok;

    let mut solver_diagnostics = Vec::new();
    for (label, res) in [("SUS", Some(sus_results)), ("OPE", Some(ope_results)), ("SUS installed", sus_installed)] {
        if let Some(res) = res {
            crate::merge_solver_diagnostics(
                &mut solver_diagnostics,
                &format!("{} {label}", cond.id),
                &res.structured_diagnostics,
            );
        }
    }

    Ok(StressResult {
        network_fingerprint: None,
        options_fingerprint: None,
        converged,
        passed: passed && bilinear_screens.is_empty(),
        bilinear_screens,
        max_sl_ratio,
        max_se_ratio,
        max_ratio,
        max_displacement_m,
        edges: edge_results,
        reactions,
        used_nonlinear_contact: compiled.use_nonlinear_contact,
        certificate,
        warnings,
        solver_diagnostics,
        pump_checks,
        nozzle_load_sets,
        detected_tees: compiled.tees.len(),
        directional_tee_nodes: compiled.inclined_fittings.iter().map(|t| t.fitting.node_id)
            .collect::<std::collections::BTreeSet<_>>().into_iter().collect(),
        unverified_sif_nodes: compiled.unverified_sif_nodes.clone(),
        ignored_bend_nodes: compiled.ignored_bend_nodes.clone(),
        friction_enveloped: false,
        pipeline,
        governing_condition_id: None,
        condition_reactions: Vec::new(),
        displacements: nodal_displacements(net, compiled, sus_results, ope_results, sus_installed),
        condition_displacements: Vec::new(),
        condition_stresses: Vec::new(),
        condition_ranges: Vec::new(),
    })
}

/// Displacements of every network node and of each bend's near, mid and far points, mapped
/// from the solver nodes (internal arc chord nodes, branch twin nodes and support ground nodes
/// are left out). `sus` is the held state when `sus_installed` is given.
fn nodal_displacements(
    net: &PipingNetwork,
    compiled: &CompiledModel,
    sus: &AnalysisResults3D,
    ope: &AnalysisResults3D,
    sus_installed: Option<&AnalysisResults3D>,
) -> Vec<NodeDisplacementResult> {
    let index = displacement_index;
    let (sus_held, ope) = (index(sus), index(ope));
    let installed = sus_installed.map(index);
    report_points(net, compiled)
        .into_iter()
        .filter_map(|(solver_id, node_id, bend_point, position_m)| {
            let o = *ope.get(&solver_id)?;
            let held = *sus_held.get(&solver_id)?;
            let sus = match &installed {
                Some(m) => *m.get(&solver_id)?,
                None => held,
            };
            let held = (held != sus).then_some(held);
            Some(NodeDisplacementResult {
                node_id,
                bend_point,
                position_m,
                sus,
                ope: o,
                exp: o.minus(&sus),
                sus_held: held,
                exp_held: held.map(|h| o.minus(&h)),
            })
        })
        .collect()
}

/// The points displacements are reported at: every network node, and in place of a bend
/// corner (which the arc replaces in the frame model) the bend's near, mid and far points.
/// Each is `(solver node, network node, bend point, undeformed position)`, the position in
/// the network's plant coordinates.
pub(crate) fn report_points(
    net: &PipingNetwork,
    compiled: &CompiledModel,
) -> Vec<(usize, NodeId, Option<BendPoint>, [f64; 3])> {
    let [ox, oy] = compiled.plan_offset;
    let bends: HashMap<NodeId, [usize; 3]> = compiled.bend_points.iter().copied().collect();
    let mut out = Vec::with_capacity(net.nodes.len() + 2 * bends.len());
    for node in &net.nodes {
        match bends.get(&node.id) {
            None => out.push((node.id, node.id, None, node.position)),
            Some(ids) => {
                for (&sid, which) in ids.iter().zip([BendPoint::Near, BendPoint::Mid, BendPoint::Far]) {
                    if let Some(n) = compiled.sus_input.nodes.get(&sid.to_string()) {
                        out.push((sid, node.id, Some(which), [n.x + ox, n.y + oy, n.z]));
                    }
                }
            }
        }
    }
    out
}

/// Solver displacements by solver node.
pub(crate) fn displacement_index(r: &AnalysisResults3D) -> HashMap<usize, NodalDisplacement> {
    r.displacements
        .iter()
        .map(|d| {
            (
                d.node_id,
                NodalDisplacement {
                    translation_m: [d.ux, d.uy, d.uz],
                    rotation_rad: [d.rx, d.ry, d.rz],
                },
            )
        })
        .collect()
}

/// A sustained state the API 610 nozzle loads are taken from: its member forces and the
/// support reactions whose `ope_*` part holds the loads to check. With `hot` those are the
/// operating loads scaled from that state; without it, the sustained loads alone.
struct ApiBase<'a> {
    basis: NozzleBasis,
    sus_ef: &'a HashMap<usize, &'a ElementForces3D>,
    reactions: &'a [SupportReactionResult],
    hot: bool,
}

/// API 610 checks of every pump, each with the worse result over `bases`.
#[allow(clippy::too_many_arguments)]
fn evaluate_pump_api610_checks(
    net: &PipingNetwork,
    compiled: &CompiledModel,
    elems_by_edge: &HashMap<EdgeId, Vec<&CompiledElementMeta>>,
    bases: &[ApiBase],
    ope_ef: &HashMap<usize, &ElementForces3D>,
    hot_cs_scale: f64,
    case: (&str, bool),
    warnings: &mut Vec<String>,
) -> (Vec<Api610PumpCheckResult>, Vec<NozzleLoad>) {
    let edge_meta_by_id: HashMap<EdgeId, &crate::compiler::CompiledEdgeMeta> =
        compiled.edges.iter().map(|e| (e.edge_id, e)).collect();

    let mut checks = Vec::new();
    let mut loads = Vec::new();
    for edge in &net.edges {
        let EdgeKind::Pump {
            dn,
            suction_dn,
            discharge_dn,
            ..
        } = &edge.kind
        else {
            continue;
        };
        let (Some(n_from), Some(n_to)) = (net.node(edge.from), net.node(edge.to)) else {
            continue;
        };
        let pf = n_from.position;
        let pt = n_to.position;
        let centre = [
            0.5 * (pf[0] + pt[0]),
            0.5 * (pf[1] + pt[1]),
            0.5 * (pf[2] + pt[2]),
        ];
        let diff = [pt[0] - pf[0], pt[1] - pf[1], pt[2] - pf[2]];
        let shaft = if diff[0].hypot(diff[1]) > 1e-9 {
            [diff[0], diff[1], 0.0]
        } else {
            [1.0, 0.0, 0.0]
        };

        let pump_em = elems_by_edge
            .get(&edge.id)
            .and_then(|list| list.first())
            .copied();
        let pump_fo = pump_em.and_then(|em| ope_ef.get(&em.solver_element_id).copied());
        let pump_mod_ratio = edge_meta_by_id
            .get(&edge.id)
            .and_then(|em| net.materials.get(&em.material_key).map(|m| (m, em.temperature_c)))
            .map(|(m, t)| {
                let ea = m.e_ambient();
                if ea > 0.0 {
                    m.modulus_mpa(t) / ea
                } else {
                    1.0
                }
            })
            .unwrap_or(1.0);
        let hot_factor = hot_cs_scale * pump_mod_ratio;

        let (ex, ey, ez) = compute_local_axes_3d(
            pf[0], pf[1], pf[2], pt[0], pt[1], pt[2], None, None, None, None, false,
        );
        let local_to_global = |v: [f64; 3]| -> Vec3 {
            [
                v[0] * ex[0] + v[1] * ey[0] + v[2] * ez[0],
                v[0] * ex[1] + v[1] * ey[1] + v[2] * ez[1],
                v[0] * ex[2] + v[1] * ey[2] + v[2] * ez[2],
            ]
        };

        let adjacent_pipe_axis = |node_id: NodeId, pos: Vec3| -> Vec3 {
            for other_edge in &net.edges {
                if other_edge.id == edge.id {
                    continue;
                }
                let far_id = if other_edge.from == node_id {
                    Some(other_edge.to)
                } else if other_edge.to == node_id {
                    Some(other_edge.from)
                } else {
                    None
                };
                if let Some(fid) = far_id {
                    if let Some(far_node) = net.node(fid) {
                        let d = [
                            far_node.position[0] - pos[0],
                            far_node.position[1] - pos[1],
                            far_node.position[2] - pos[2],
                        ];
                        let len = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
                        if len > 1e-9 {
                            return [d[0] / len, d[1] / len, d[2] / len];
                        }
                    }
                }
            }
            let len = (diff[0] * diff[0] + diff[1] * diff[1] + diff[2] * diff[2]).sqrt();
            if len > 1e-9 {
                [diff[0] / len, diff[1] / len, diff[2] / len]
            } else {
                shaft
            }
        };

        // API 610 axes (Figures 21–25, Annex F.3): X along the shaft, Z vertical, and the
        // pump centre C on the shaft centreline in the vertical plane through the pedestals.
        // `stress_data.pumps` gives them; otherwise they are inferred. With one nozzle pipe
        // horizontal and the other vertical (end suction, top discharge: OH2) the shaft runs
        // along the horizontal nozzle and C is taken on its centreline below the vertical
        // nozzle, as in Annex F Example 1A; otherwise the shaft is the horizontal flange to
        // flange direction and C the flange midpoint.
        let geometry = net.stress_data.pumps.get(&edge.id).copied().unwrap_or_default();
        let given_shaft = geometry.shaft_axis;
        let (a_from, a_to) = (adjacent_pipe_axis(n_from.id, pf), adjacent_pipe_axis(n_to.id, pt));
        let horizontal = |a: Vec3| a[2].abs() < 0.1;
        let vertical = |a: Vec3| a[2].abs() > 0.99;
        let end_nozzle = if horizontal(a_from) && vertical(a_to) {
            Some((pf, a_from, pt))
        } else if horizontal(a_to) && vertical(a_from) {
            Some((pt, a_to, pf))
        } else {
            None
        };
        let inferred_shaft = end_nozzle.map_or(shaft, |(_, a, _)| [a[0], a[1], 0.0]);
        let shaft_used = given_shaft.unwrap_or(inferred_shaft);
        let centre_used = geometry.center_m.unwrap_or_else(|| match (given_shaft, end_nozzle) {
            (None, Some((p_end, a, p_other))) => {
                let len = a[0].hypot(a[1]);
                let u = [a[0] / len, a[1] / len, 0.0];
                let s = (p_other[0] - p_end[0]) * u[0] + (p_other[1] - p_end[1]) * u[1];
                [p_end[0] + s * u[0], p_end[1] + s * u[1], p_end[2]]
            }
            _ => centre,
        });
        if let Some(reason) = given_shaft.and_then(crate::api610::shaft_issue) {
            warnings.push(format!("Pump edge {}: {reason}", edge.id));
        } else if given_shaft.is_none() || geometry.center_m.is_none() {
            let what = match (given_shaft.is_none(), geometry.center_m.is_none()) {
                (true, true) => "shaft axis and centre are",
                (true, false) => "shaft axis is",
                _ => "centre is",
            };
            let how = if end_nozzle.is_some() && given_shaft.is_none() {
                "from the horizontal (end) nozzle, with the centre on its centreline below the vertical nozzle"
            } else {
                "from the flange positions (horizontal flange-to-flange direction, flange midpoint)"
            };
            warnings.push(format!(
                "Pump edge {}: the API 610 {what} not given (stressData.pumps) and taken {how}. The Table 5 component limits and the Annex F pump-centre loads depend on them; enter the pump centre and shaft for a verified check.",
                edge.id
            ));
        }
        if let Some(g) = given_shaft.filter(|a| crate::api610::shaft_issue(*a).is_none()) {
            let horizontal = g[0].hypot(g[1]);
            if g[2].abs() > 1e-6 * horizontal {
                warnings.push(format!(
                    "Pump edge {}: the given shaft axis has a vertical component ({:.1}° from horizontal); the API 610 check uses its horizontal projection.",
                    edge.id,
                    g[2].abs().atan2(horizontal).to_degrees()
                ));
            }
        }
        let (centre, shaft) = (centre_used, shaft_used);

        // Table 5 allowables depend on the nozzle size, and suction and discharge are
        // often different sizes: each nozzle is checked at its own DN, falling back to
        // the pump's `dn` when the model does not give one.
        let given = (suction_dn.is_some(), discharge_dn.is_some());
        let suction_dn = suction_dn.unwrap_or(*dn);
        let discharge_dn = discharge_dn.unwrap_or(*dn);
        let pump_label = edge.name.clone().unwrap_or_else(|| format!("Pump {}", edge.id));
        for (nozzle, node_id, nozzle_dn, given) in [
            ("suction", n_from.id, suction_dn, given.0),
            ("discharge", n_to.id, discharge_dn, given.1),
        ] {
            if given {
                continue;
            }
            if let Some(pipe_dn) = attached_pipe_dn(net, node_id, edge.id) {
                if pipe_dn != nozzle_dn {
                    warnings.push(format!(
                        "API 610 pump '{pump_label}': {nozzle} nozzle checked at DN {nozzle_dn} (pump size) but the attached pipe is DN {pipe_dn}; set the {nozzle} nozzle size if it differs."
                    ));
                }
            }
        }

        let mut worst: Option<Api610PumpCheckResult> = None;
        for base in bases {
            let hot_scale = if base.hot { 1.0 } else { 0.0 };
            let hot_factor = hot_factor * hot_scale;
            let rxn_by_node: HashMap<NodeId, &SupportReactionResult> =
                base.reactions.iter().map(|r| (r.node_id, r)).collect();
            let pump_fs = pump_em.and_then(|em| base.sus_ef.get(&em.solver_element_id).copied());
            // Load the node transmits into the pump element at this flange, in global axes,
            // with the operating range scaled by `hot_factor` like the support reactions.
            let pump_end_load = |is_start: bool, hot_factor: f64| -> Option<Load6> {
                let (fs, fo) = (pump_fs?, pump_fo?);
                let scaled = |s: f64, o: f64| s + hot_factor * (o - s);
                let (f_loc, m_loc) = if is_start {
                    (
                        [
                            -scaled(fs.n_start, fo.n_start),
                            scaled(fs.vy_start, fo.vy_start),
                            scaled(fs.vz_start, fo.vz_start),
                        ],
                        [
                            scaled(fs.mx_start, fo.mx_start),
                            scaled(fs.my_start, fo.my_start),
                            scaled(fs.mz_start, fo.mz_start),
                        ],
                    )
                } else {
                    (
                        [
                            scaled(fs.n_end, fo.n_end),
                            -scaled(fs.vy_end, fo.vy_end),
                            -scaled(fs.vz_end, fo.vz_end),
                        ],
                        [
                            -scaled(fs.mx_end, fo.mx_end),
                            -scaled(fs.my_end, fo.my_end),
                            -scaled(fs.mz_end, fo.mz_end),
                        ],
                    )
                };
                Some(Load6::from_vectors(local_to_global(f_loc), local_to_global(m_loc)))
            };

            // API 610 Table 5 limits the loads the piping imposes on the nozzle, so the
            // pump body's own weight (the pump element, between the two flanges) must stay
            // out. Equilibrium of the flange node: what the pipe side delivers to it
            // (attached pipe end forces plus any load applied at the flange) equals what
            // the node passes into the pump element minus the support reaction at the
            // node, `L_pump − R`. On a free flange `R = 0` and that is the pump element's
            // end force. On an anchored or flexible flange the support stands for the
            // pump casing, so the reaction alone, `−R`, also carries the share of the pump
            // weight that the pump element hands to that node (≈ W/2 per nozzle); adding
            // `L_pump` removes it. The pump term uses the node's modulus ratio so both
            // terms are scaled the same way.
            let extract_nozzle_load = |node: &piping_ir::PipingNode, is_start: bool| -> Load6 {
                let supported = matches!(
                    node.support,
                    SupportKind::Anchor | SupportKind::Flexible { .. }
                );
                let rxn = rxn_by_node.get(&node.id).filter(|_| supported);
                let node_hot_factor = compiled
                    .node_modulus_ratio
                    .get(&node.id)
                    .map_or(hot_factor, |ratio| hot_cs_scale * ratio * hot_scale);
                match (rxn, pump_end_load(is_start, node_hot_factor)) {
                    (Some(r), Some(l)) => {
                        let minus_r = Load6::from_support_reaction(r.ope_force_kn, r.ope_moment_knm);
                        Load6::new(
                            minus_r.fx + l.fx,
                            minus_r.fy + l.fy,
                            minus_r.fz + l.fz,
                            minus_r.mx + l.mx,
                            minus_r.my + l.my,
                            minus_r.mz + l.mz,
                        )
                    }
                    (Some(r), None) => Load6::from_support_reaction(r.ope_force_kn, r.ope_moment_knm),
                    (None, Some(_)) => pump_end_load(is_start, hot_factor).unwrap_or_else(Load6::zero),
                    (None, None) => rxn_by_node
                        .get(&node.id)
                        .map(|r| Load6::from_support_reaction(r.ope_force_kn, r.ope_moment_knm))
                        .unwrap_or_else(Load6::zero),
                }
            };

            let suction = Api610NozzleInput {
                name: "Suction".into(),
                dn: suction_dn,
                axis: adjacent_pipe_axis(n_from.id, pf),
                at: pf,
                load: extract_nozzle_load(n_from, true),
            };
            let discharge = Api610NozzleInput {
                name: "Discharge".into(),
                dn: discharge_dn,
                axis: adjacent_pipe_axis(n_to.id, pt),
                at: pt,
                load: extract_nozzle_load(n_to, false),
            };
            // The schedule requires the actual pump end forces. Never export
            // the API check's reaction-only / zero fallback as a measured load.
            if pump_fs.is_some() && pump_fo.is_some() {
                for (node, load) in [(n_from, suction.load), (n_to, discharge.load)] {
                    if matches!(node.support, SupportKind::Anchor | SupportKind::Flexible { .. })
                        && !rxn_by_node.contains_key(&node.id)
                    {
                        continue;
                    }
                    loads.push(NozzleLoad {
                        node_id: node.id,
                        pump_edge_id: Some(edge.id),
                        operating: base.hot,
                        basis: base.basis,
                        load,
                    });
                }
            }
            let mut res = check_api610(pump_label.clone(), centre, shaft, &[suction, discharge]);
            res.center_inferred = geometry.center_m.is_none();
            res.shaft_inferred = given_shaft.is_none();
            res.cases.push(crate::api610::PumpCase {
                condition_id: case.0.into(),
                frictionless_repeat: case.1,
                operating: base.hot,
                support_basis: base.basis,
                basis: res.basis,
                table5: res.table5,
                annex_f: res.annex_f,
                passed: res.passed,
                requires_purchaser_approval: res.requires_purchaser_approval,
            });
            match &mut worst {
                Some(w) => w.include(res),
                None => worst = Some(res),
            }
        }
        let Some(mut res) = worst else {
            continue;
        };
        if !res.cases[0].operating {
            res.diagnostics.push(
                "The sustained loads alone (pump cold) govern over the operating loads.".into(),
            );
        }
        res.edge_id = Some(edge.id);
        if res.passed == Some(false) {
            warnings.push(format!(
                "API 610 check failed for pump '{}' (ratio {:.3}, basis {:?}).",
                res.label,
                res.ratio.unwrap_or(f64::INFINITY),
                res.basis
            ));
        } else if res.requires_purchaser_approval {
            warnings.push(format!(
                "API 610 pump '{}' exceeds Table 5; passes under Annex F (ratio {:.3}, purchaser approval required).",
                res.label,
                res.ratio.unwrap_or(0.0)
            ));
        }
        checks.push(res);
    }
    (checks, loads)
}

/// DN of the pipe attached to a pump flange node, if exactly one size meets there.
fn attached_pipe_dn(net: &PipingNetwork, node_id: NodeId, pump_edge: EdgeId) -> Option<u32> {
    let mut sizes = net
        .edges
        .iter()
        .filter(|e| e.id != pump_edge && (e.from == node_id || e.to == node_id))
        .filter_map(|e| match &e.kind {
            EdgeKind::Pipe { dn, .. } => Some(*dn),
            _ => None,
        });
    let first = sizes.next()?;
    sizes.all(|d| d == first).then_some(first)
}

/// Weld joint strength reduction factor W for the pressure design of an edge (ASME B31.3
/// §302.3.5(e), used in §304): 1.0 for seamless pipe, Table 302.3.5 at the edge's metal
/// temperature for welded pipe, and `StressOptions::weld_factor_w` when the product form is
/// not recorded or the table leaves W to the designer (with a warning for welded pipe).
fn weld_factor(
    mat: &piping_ir::MaterialSpec,
    temperature_c: f64,
    opts: &StressOptions,
    material_key: &str,
    warnings: &mut Vec<String>,
) -> f64 {
    match mat.product_form {
        Some(piping_ir::ProductForm::Seamless) => 1.0,
        None => opts.weld_factor_w,
        Some(piping_ir::ProductForm::Welded) => match mat.weld_strength_reduction_factor(temperature_c) {
            Some(w) => w,
            None => {
                let msg = format!(
                    "Material '{material_key}': ASME B31.3 Table 302.3.5 gives no weld joint strength reduction factor W for welded {} at {temperature_c:.0} °C; the pressure design uses W = {} from the options.",
                    mat.name, opts.weld_factor_w
                );
                if !warnings.contains(&msg) {
                    warnings.push(msg);
                }
                opts.weld_factor_w
            }
        },
    }
}

/// Displacement stress range of one edge between two operating conditions.
#[derive(Clone)]
struct OperatingRangeEdge {
    pressure_change: Option<crate::RangePressure>,
    se_end: Option<Box<StressEnd>>,
    se_mpa: f64,
    sa_mpa: f64,
    se_ratio: f64,
    ratio_upper_bound: Option<f64>,
    /// Sustained state of the governing range (see `EdgeStressResult::se_support_state`).
    se_support_state: Option<SustainedSupportState>,
    /// S_L in `sa_mpa` (see `EdgeStressResult::sa_sustained`).
    sa_sustained: Option<AllowableSustained>,
    /// Cycles N the range's f was taken from, and that f with its cap f_m (eq. (1c)), so the
    /// envelope can take f again from the equivalent cycles of eq. (1d).
    cycles: u64,
    f_cycle: f64,
    f_max: f64,
}

/// ASME B31.3 displacement stress range S_E of every edge between operating conditions `a`
/// and `b`: the range of the displacement member forces `(OPE_a − SUS_a) − (OPE_b − SUS_b)`
/// (the sustained part, which pressure changes between conditions, is taken out of each side,
/// as for the range against the installed state). Under the friction envelope the ranges are
/// taken case by case (with friction against with friction, frictionless against frictionless).
///
/// When a support changes state between installation and operation in either condition, the
/// sustained parts are taken out twice and the larger range kept: both held (each condition's
/// sustained case in its own operating support state) and both installed (a condition without
/// a state change has its installed state equal to its held one). The two sides always use the
/// same reference: mixing them, `SUS_a` held and `SUS_b` installed, would turn the difference
/// between the two support states into a displacement range between `a` and `b` that no
/// operating cycle goes through, while each matched pair is a range that does occur against
/// that sustained state (CAESAR II's EXP convention is the installed pair).
///
/// The allowable S_A of the range takes, conservatively: f from the larger cycle count of the
/// two (`envelope_conditions` then lowers f of the greatest range by eq. (1d)), S_c at the lower
/// and S_h at the higher of the two metal temperatures, and S_L as the larger of the two
/// conditions' sustained stresses at that point.
///
/// Returns `None` when the two compiled meshes do not have the same members.
fn operating_range(
    net: &PipingNetwork,
    opts: &StressOptions,
    a: &ConditionSolution,
    b: &ConditionSolution,
    a_elements: &HashMap<EdgeId, Vec<&CompiledElementMeta>>,
    floors: Option<&SustainedFloors>,
) -> Result<Option<HashMap<EdgeId, OperatingRangeEdge>>, String> {
    if member_list(&a.compiled) != member_list(&b.compiled) || a.cases.is_empty() || b.cases.is_empty() {
        return Ok(None);
    }
    let floors = floors.filter(|f| f.applies_to(&a.compiled));
    let b_edges: HashMap<EdgeId, &crate::compiler::CompiledEdgeMeta> =
        b.compiled.edges.iter().map(|e| (e.edge_id, e)).collect();
    let b_elems: HashMap<usize, &CompiledElementMeta> =
        b.compiled.elements.iter().map(|e| (e.solver_element_id, e)).collect();
    fn forces(r: &AnalysisResults3D) -> HashMap<usize, &ElementForces3D> {
        r.element_forces.iter().map(|f| (f.element_id, f)).collect()
    }
    // Pair the cases by index; a condition with fewer cases (no friction envelope) repeats
    // its last one, as `SustainedFloors::case` does, so no case of the other is left out.
    let n_cases = a.cases.len().max(b.cases.len());
    let cases: Vec<_> = (0..n_cases)
        .map(|k| (&a.cases[k.min(a.cases.len() - 1)], &b.cases[k.min(b.cases.len() - 1)]))
        .map(|(ca, cb)| {
            (
                [forces(&ca.sus), forces(&ca.ope), forces(&cb.sus), forces(&cb.ope)],
                [ca.sus_installed.as_ref().map(forces), cb.sus_installed.as_ref().map(forces)],
                ca.bounds.as_ref().zip(cb.bounds.as_ref()),
            )
        })
        .collect();

    let mut out = HashMap::with_capacity(a.compiled.edges.len());
    for meta_a in &a.compiled.edges {
        let Some(meta_b) = b_edges.get(&meta_a.edge_id) else {
            return Ok(None);
        };
        let mat = net
            .materials
            .get(&meta_a.material_key)
            .ok_or_else(|| format!("Missing material '{}'", meta_a.material_key))?;
        let t_lo = meta_a.temperature_c.min(meta_b.temperature_c);
        let t_hi = meta_a.temperature_c.max(meta_b.temperature_c);
        let sc = mat.allowable_mpa_for_wall(t_lo, meta_a.dims.wall_m);
        let sh = mat.allowable_mpa_for_wall(t_hi, meta_a.dims.wall_m);
        let cycles = a.cond.cycles.max(b.cond.cycles);
        let f_max = max_stress_range_factor(mat, t_hi);
        let f_cycle = cycle_factor_f(cycles, f_max);
        let sec_a = edge_section(net, opts, meta_a)?;
        let sec_b = edge_section(net, opts, meta_b)?;

        let mut best = OperatingRangeEdge {
            pressure_change: (meta_a.pressure_pa != meta_b.pressure_pa).then_some(crate::RangePressure {
                from_pa: meta_a.pressure_pa,
                to_pa: meta_b.pressure_pa,
                shared_hydraulic_pa: None,
            }),
            se_end: None,
            se_mpa: 0.0,
            sa_mpa: opts.allowable_range(f_cycle, sc, sh, 0.0),
            se_ratio: 0.0,
            ratio_upper_bound: cases.first().and_then(|c| c.2).map(|_| 0.0),
            se_support_state: None,
            sa_sustained: None,
            cycles,
            f_cycle,
            f_max,
        };
        for &em_a in a_elements.get(&meta_a.edge_id).into_iter().flatten() {
            let id = em_a.solver_element_id;
            let Some(em_b) = b_elems.get(&id) else {
                return Ok(None);
            };
            for (k, ([sus_a, ope_a, sus_b, ope_b], [inst_a, inst_b], bounds)) in cases.iter().enumerate() {
                let floor_at = |start: bool| floors.and_then(|f| f.case(k).get(&(id, start)));
                if [true, false].into_iter().any(|start| floor_at(start).is_some_and(|(_, ub)| ub.is_none())) {
                    best.ratio_upper_bound = None;
                }
                let (Some(fsa), Some(foa), Some(fsb), Some(fob)) =
                    (sus_a.get(&id), ope_a.get(&id), sus_b.get(&id), ope_b.get(&id))
                else {
                    continue;
                };
                // Installed-support sustained forces of each side, when kept (§302.3.5(d)).
                let fia = inst_a.as_ref().and_then(|m| m.get(&id)).copied();
                let fib = inst_b.as_ref().and_then(|m| m.get(&id)).copied();
                let element_bounds = bounds.and_then(|(ba, bb)| {
                    fn inst<'a>(
                        f: Option<&ElementForces3D>,
                        m: &'a HashMap<usize, ForceBound3D>,
                        id: usize,
                    ) -> Option<Option<&'a ForceBound3D>> {
                        match f {
                            Some(_) => m.get(&id).map(Some),
                            None => Some(None),
                        }
                    }
                    Some((
                        [ba.sus.get(&id)?, ba.ope.get(&id)?, bb.sus.get(&id)?, bb.ope.get(&id)?],
                        [inst(fia, &ba.sus_installed, id)?, inst(fib, &bb.sus_installed, id)?],
                    ))
                });
                if element_bounds.is_none() {
                    best.ratio_upper_bound = None;
                }
                let end = |f: &ElementForces3D, start: bool| {
                    if start {
                        [f.n_start, f.mx_start, f.my_start, f.mz_start]
                    } else {
                        [f.n_end, f.mx_end, f.my_end, f.mz_end]
                    }
                };
                for start in [true, false] {
                    let sif = ExpansionSifs::at_end(em_a, start)
                        .envelope(&ExpansionSifs::at_end(em_b, start));
                    let i_max = sif.i_in.max(sif.i_out);
                    let i_sus = opts.sustained_index(i_max, sif.is_bend);
                    let i_t_sus = (0.75 * sif.i_t).max(1.0);
                    let [sa_, oa, sb, ob] = [end(fsa, start), end(foa, start), end(fsb, start), end(fob, start)];
                    let sl_of = |sec: &EdgeSection, held: [f64; 4], inst: Option<&ElementForces3D>| {
                        let s = |x: [f64; 4]| sec.sustained(x[0], x[1], x[2], x[3], i_sus, i_t_sus);
                        governing_sustained(s(held), inst.map(|f| s(end(f, start))))
                    };
                    let (sl_a, sl_b) = (sl_of(&sec_a, sa_, fia), sl_of(&sec_b, sb, fib));
                    let ((sl_ab, sl_state), sl_cond) =
                        if sl_b.0 > sl_a.0 { (sl_b, &b.cond.id) } else { (sl_a, &a.cond.id) };
                    // §302.3.5(d): the largest S_L of any support condition.
                    let floor_sl = floor_at(start).map(|(f, _)| f).filter(|f| f.sl_mpa > sl_ab);
                    let sl = floor_sl.map_or(sl_ab, |f| f.sl_mpa);
                    // §319.2.2(b)(4): each side back to E_a with its own segment modulus.
                    let (ka, kb) = (meta_a.displacement_scale, meta_b.displacement_scale);
                    let range = |sa_: [f64; 4], sb: [f64; 4]| -> [f64; 4] {
                        std::array::from_fn(|k| ka * (oa[k] - sa_[k]) - kb * (ob[k] - sb[k]))
                    };
                    let d = range(sa_, sb);
                    let se_held = sec_a.expansion(d, &sif, [0.0; 4]);
                    let any_inst = fia.is_some() || fib.is_some();
                    let d_inst = any_inst.then(|| {
                        range(fia.map_or(sa_, |f| end(f, start)), fib.map_or(sb, |f| end(f, start)))
                    });
                    let se_inst = d_inst.map(|di| sec_a.expansion(di, &sif, [0.0; 4]));
                    let (se, se_state) = match se_inst {
                        Some(si) if si >= se_held => (si, Some(SustainedSupportState::Installed)),
                        Some(_) => (se_held, Some(SustainedSupportState::Operating)),
                        None => (se_held, None),
                    };
                    let sa = opts.allowable_range(f_cycle, sc, sh, sl);
                    let se_r = if sa > 0.0 { se / sa } else { f64::INFINITY };

                    if let (Some(ub), Some(([bsa, boa, bsb, bob], [bia, bib]))) =
                        (best.ratio_upper_bound.as_mut(), element_bounds)
                    {
                        let w = |v: f64, b: f64| v.abs() + b;
                        let sl_inst_ub = |sec: &EdgeSection, f: Option<&ElementForces3D>, b: Option<&ForceBound3D>| {
                            match (f, b) {
                                (Some(f), Some(b)) => {
                                    let x = end(f, start);
                                    sec.sustained(w(x[0], b.n), w(x[1], b.t), w(x[2], b.my), w(x[3], b.mz), i_sus, i_t_sus)
                                }
                                _ => 0.0,
                            }
                        };
                        let sl_ub = formula_ub(nan_max(
                            nan_max(
                                sec_a.sustained(w(sa_[0], bsa.n), w(sa_[1], bsa.t), w(sa_[2], bsa.my), w(sa_[3], bsa.mz), i_sus, i_t_sus),
                                sec_b.sustained(w(sb[0], bsb.n), w(sb[1], bsb.t), w(sb[2], bsb.my), w(sb[3], bsb.mz), i_sus, i_t_sus),
                            ),
                            nan_max(sl_inst_ub(&sec_a, fia, bia), sl_inst_ub(&sec_b, fib, bib)),
                        ));
                        let sl_ub = nan_max(sl_ub, floor_at(start).and_then(|(_, u)| *u).unwrap_or(0.0));
                        let error = [
                            ka * (bsa.n + boa.n) + kb * (bsb.n + bob.n),
                            ka * (bsa.t + boa.t) + kb * (bsb.t + bob.t),
                            ka * (bsa.my + boa.my) + kb * (bsb.my + bob.my),
                            ka * (bsa.mz + boa.mz) + kb * (bsb.mz + bob.mz),
                        ];
                        let se_inst_ub = d_inst.map_or(0.0, |di| {
                            let (ia, ib) = (bia.unwrap_or(bsa), bib.unwrap_or(bsb));
                            let error = [
                                ka * (ia.n + boa.n) + kb * (ib.n + bob.n),
                                ka * (ia.t + boa.t) + kb * (ib.t + bob.t),
                                ka * (ia.my + boa.my) + kb * (ib.my + bob.my),
                                ka * (ia.mz + boa.mz) + kb * (ib.mz + bob.mz),
                            ];
                            sec_a.expansion(di, &sif, error)
                        });
                        let se_ub = formula_ub(nan_max(sec_a.expansion(d, &sif, error), se_inst_ub));
                        let sa_lb = allowable_lb(opts.allowable_range(f_cycle, sc, sh, sl_ub));
                        *ub = ub.max(if sa_lb > 0.0 { ratio_up(se_ub, sa_lb) } else { f64::INFINITY });
                        #[cfg(feature = "formal-bundle")]
                        if crate::formal_bundle::is_recording() {
                            let q = |b: &ForceBound3D| [b.n, b.t, b.my, b.mz];
                            crate::formal_bundle::record_range(crate::formal_bundle::RangeRecord {
                                condition_a: a.cond.id.clone(),
                                condition_b: b.cond.id.clone(),
                                case: k,
                                edge: format!("{:?}", meta_a.edge_id),
                                element: id,
                                start,
                                sec_a: [sec_a.a_corr, sec_a.z_corr, sec_a.thrust_kn],
                                sec_b: [sec_b.a_corr, sec_b.z_corr, sec_b.thrust_kn],
                                a_nom: sec_a.a_nom,
                                z_nom: sec_a.z_nom,
                                i_a: sif.i_a,
                                i_in: sif.i_in,
                                i_out: sif.i_out,
                                i_t: sif.i_t,
                                in_plane: sif.in_plane,
                                i_sus,
                                i_t_sus,
                                ka,
                                kb,
                                sa: sa_,
                                oa,
                                sb,
                                ob,
                                ia: fia.map(|f| end(f, start)),
                                ib: fib.map(|f| end(f, start)),
                                b_sa: q(bsa),
                                b_oa: q(boa),
                                b_sb: q(bsb),
                                b_ob: q(bob),
                                b_ia: bia.map(q),
                                b_ib: bib.map(q),
                                floor_ub: floor_at(start).and_then(|(_, u)| *u),
                                eq1b: opts.allowable_range_equation == crate::AllowableRangeEquation::Eq1b,
                                f: f_cycle,
                                sc,
                                sh,
                                sl_ub,
                                se_ub,
                                sa_lb,
                                ratio_ub: if sa_lb > 0.0 { ratio_up(se_ub, sa_lb) } else { f64::INFINITY },
                            });
                        }
                    }

                    if se_r >= best.se_ratio {
                        best.se_mpa = se;
                        best.sa_mpa = sa;
                        best.se_ratio = se_r;
                        best.se_support_state = se_state;
                        if opts.record_end_actions {
                            let q = match (se_state, d_inst) {
                                (Some(SustainedSupportState::Installed), Some(q)) => q,
                                _ => d,
                            };
                            best.se_end = stress_end(
                                &a.compiled, id, start, (&a.cond.id, k != 0 && a.cases.len() > 1),
                                Some((&b.cond.id, k != 0 && b.cases.len() > 1)),
                                q, &sec_a, None, &sif, 1.0,
                            );
                        }
                        best.sa_sustained = opts.allowable_credits_sustained().then(|| {
                            floor_sl.cloned().unwrap_or_else(|| AllowableSustained {
                                sl_mpa: sl_ab,
                                condition_id: sl_cond.clone(),
                                support_state: sl_state,
                            })
                        });
                    }
                }
            }
        }
        out.insert(meta_a.edge_id, best);
    }
    Ok(Some(out))
}

/// Envelopes the checks of several operating conditions into one result, starting from the
/// governing condition `governing` (whose reactions, pump checks and certificate it keeps):
/// per edge, the largest S_L of any condition and the largest displacement stress range S_E,
/// either a condition against the installed state or two conditions against each other
/// (`operating_range`), naming in `se_range` the pair that governs. The reactions of every
/// condition are kept in `condition_reactions`.
///
/// When the computed range varies, ASME B31.3 §302.3.5(d) takes S_E as the greatest computed
/// range and its allowable S_A from the equivalent cycles of eq. (1d),
/// `N = N_E + Σ (S_i/S_E)³·N_i`, over every smaller range S_i. Per edge, the greatest range
/// (largest S_E at any end of any element) gets f from that N; every other range keeps the
/// check with its own cycles, and the edge reports the largest ratio. Two simplifications,
/// both conservative: each range enters with its largest S_E over the edge rather than end by
/// end, and every evaluated range enters the sum, the ranges between two conditions (with the
/// larger cycle count of the two) as well as each condition against the installed state, so
/// the same excursion can be counted more than once.
pub(crate) fn envelope_conditions(
    net: &PipingNetwork,
    opts: &StressOptions,
    runs: &[(StressResult, ConditionSolution)],
    governing: usize,
    floors: Option<&SustainedFloors>,
) -> Result<StressResult, String> {
    let mut out = runs[governing].0.clone();
    let mut warnings = out.warnings.clone();
    for (res, _) in runs {
        out.unverified_sif_nodes.extend(&res.unverified_sif_nodes);
        out.ignored_bend_nodes.extend(&res.ignored_bend_nodes);
        crate::absorb_solver_diagnostics(&mut out.solver_diagnostics, res.solver_diagnostics.clone());
        for w in &res.warnings {
            if !warnings.contains(w) {
                warnings.push(w.clone());
            }
        }
    }

    // Every range: (from, to, per-edge results) with `from == None` the installed state.
    let mut ranges: Vec<(Option<&str>, &str, HashMap<EdgeId, OperatingRangeEdge>)> = Vec::new();
    let mut unique_edge_ids = true;
    for (res, sol) in runs {
        let meta: HashMap<EdgeId, &crate::compiler::CompiledEdgeMeta> =
            sol.compiled.edges.iter().map(|e| (e.edge_id, e)).collect();
        let mut per_edge = HashMap::with_capacity(res.edges.len());
        for e in &res.edges {
            // Same f_m as the condition's own check (`check_condition`).
            let f_max = match meta.get(&e.edge_id) {
                Some(m) => {
                    let mat = net
                        .materials
                        .get(&m.material_key)
                        .ok_or_else(|| format!("Missing material '{}'", m.material_key))?;
                    max_stress_range_factor(mat, net.install_temperature_c.max(m.temperature_c))
                }
                None => 1.0,
            };
            per_edge.insert(
                e.edge_id,
                OperatingRangeEdge {
                    pressure_change: None,
                    se_end: e.se_end.clone(),
                    se_mpa: e.se_mpa,
                    sa_mpa: e.sa_mpa,
                    se_ratio: e.se_ratio,
                    ratio_upper_bound: e.governing_ratio_upper_bound,
                    se_support_state: e.se_support_state,
                    sa_sustained: e.sa_sustained.clone(),
                    cycles: sol.cond.cycles,
                    f_cycle: cycle_factor_f(sol.cond.cycles, f_max),
                    f_max,
                },
            );
        }
        // The existing range map also tells us whether positional lookup
        // could change the first match for a duplicated ID.
        unique_edge_ids &= per_edge.len() == res.edges.len();
        ranges.push((None, sol.cond.id.as_str(), per_edge));
    }
    let mut pending = std::collections::BTreeSet::new();
    // Build one index at a time, shared by all pairs with this first condition.
    for i in 0..runs.len().saturating_sub(1) {
        let a = &runs[i].1;
        let a_elements = elements_by_edge(&a.compiled);
        for (_, b) in &runs[i + 1..] {
            let review = match operating_range(net, opts, a, b, &a_elements, floors)? {
                Some(per_edge) => {
                    let mut changed = a.compiled.edges.iter()
                        .filter_map(|e| Some((e.edge_id, per_edge.get(&e.edge_id)?.pressure_change?)));
                    let first = changed.next();
                    let others = changed.count();
                    ranges.push((Some(a.cond.id.as_str()), b.cond.id.as_str(), per_edge));
                    let Some((id, pressure)) = first else { continue };
                    format!(
                        "Pressure differs on E{} ({} to {} Pa) and {} other edges. The displacement range subtracts each sustained state. Verify the pressure cycle and support states before sign-off.",
                        id, pressure.from_pa, pressure.to_pa, others
                    )
                }
                None => "The structural models differ. The displacement stress range could not be evaluated.".into(),
            };
            let diagnostic = crate::SolverDiagnostic {
                cases: vec![a.cond.id.clone(), b.cond.id.clone()],
                code: "UnverifiedOperatingRange".into(),
                severity: "warning".into(),
                message: review,
            };
            warnings.push(diagnostic.summary());
            out.solver_diagnostics.push(diagnostic);
            pending.insert((a.cond.id.as_str(), b.cond.id.as_str()));
        }
    }

    let mut max_sl_ratio = 0.0_f64;
    let mut max_se_ratio = 0.0_f64;
    for (index, edge) in out.edges.iter_mut().enumerate() {
        let id = edge.edge_id;
        // An upper bound on the enveloped ratio needs one on every candidate.
        let mut ub = edge.governing_ratio_upper_bound;
        for (res, _) in runs {
            // Conditions normally share edge order. Keep the ID lookup for
            // mismatched, missing or duplicated rows.
            let Some(e) = res.edges.get(index)
                .filter(|e| unique_edge_ids && e.edge_id == id)
                .or_else(|| res.edges.iter().find(|e| e.edge_id == id))
            else {
                continue;
            };
            if e.sl_ratio > edge.sl_ratio {
                edge.sl_end.clone_from(&e.sl_end);
                edge.sl_mpa = e.sl_mpa;
                edge.sh_mpa = e.sh_mpa;
                edge.sl_ratio = e.sl_ratio;
                edge.sl_support_state = e.sl_support_state;
            }
            if let Some(si) = e.sl_installed_mpa {
                edge.sl_installed_mpa = Some(edge.sl_installed_mpa.map_or(si, |b| b.max(si)));
            }
            edge.pressure_thickness_ok &= e.pressure_thickness_ok;
            edge.pressure_design = thinner_margin(edge.pressure_design, e.pressure_design);
            edge.miter_pressure = lower_miter_margin(edge.miter_pressure, e.miter_pressure);
            edge.external_pressure = lower_external_margin(edge.external_pressure, e.external_pressure);
            edge.temperature_within_limits &= e.temperature_within_limits;
            edge.flexibility_factor_k = edge.flexibility_factor_k.max(e.flexibility_factor_k);
            if e.sif_in_plane.max(e.sif_out_plane) > edge.sif_in_plane.max(edge.sif_out_plane) {
                edge.sif_source = e.sif_source;
            }
            edge.sif_in_plane = edge.sif_in_plane.max(e.sif_in_plane);
            edge.sif_out_plane = edge.sif_out_plane.max(e.sif_out_plane);
            ub = ub.zip(e.governing_ratio_upper_bound).map(|(x, y)| x.max(y));
        }
        let candidates: Vec<(&OperatingRangeEdge, Option<&str>, &str)> = ranges
            .iter()
            .filter_map(|(from, to, per_edge)| per_edge.get(&id).map(|r| (r, *from, *to)))
            .collect();
        if candidates.len() < ranges.len() {
            ub = None;
        }
        // Eq. (1d): the greatest range S_E takes f from N = N_E + Σ (S_i/S_E)³·N_i.
        let greatest = candidates
            .iter()
            .enumerate()
            .max_by(|(_, (a, ..)), (_, (b, ..))| {
                a.se_mpa.total_cmp(&b.se_mpa).then(a.se_ratio.total_cmp(&b.se_ratio))
            })
            .map(|(k, _)| k);
        let equivalent = greatest.and_then(|g| {
            let e = candidates[g].0;
            if e.se_mpa <= 0.0 {
                return None;
            }
            let n: f64 = e.cycles as f64
                + candidates
                    .iter()
                    .enumerate()
                    .filter(|&(k, _)| k != g)
                    .map(|(_, (r, ..))| (r.se_mpa / e.se_mpa).powi(3) * r.cycles as f64)
                    .sum::<f64>();
            let n = n.ceil().min(u64::MAX as f64) as u64;
            let f = cycle_factor_f(n, e.f_max).min(e.f_cycle);
            (n > e.cycles && f < e.f_cycle).then_some((g, n, f / e.f_cycle))
        });
        let mut best: Option<(OperatingRangeEdge, Option<&str>, &str, Option<u64>)> = None;
        for (k, &(r, from, to)) in candidates.iter().enumerate() {
            let mut r = r.clone();
            let mut n_eq = None;
            if let Some((_, n, scale)) = equivalent.filter(|(g, ..)| *g == k) {
                // Keep the nominal scale for design. Bound both divisions, including f/f_cycle.
                let scale_lo = scale.next_down();
                r.ratio_upper_bound =
                    r.ratio_upper_bound.map(|u| if scale_lo > 0.0 { ratio_up(u, scale_lo) } else { f64::INFINITY });
                #[cfg(feature = "formal-bundle")]
                if crate::formal_bundle::is_recording() {
                    crate::formal_bundle::record_scale(crate::formal_bundle::ScaleRecord {
                        edge: format!("{:?}", id),
                        from: from.map(str::to_owned),
                        to: to.to_owned(),
                        scale: scale_lo,
                        ratio_upper_bound: r.ratio_upper_bound,
                    });
                }
                r.sa_mpa *= scale;
                r.se_ratio = if r.sa_mpa > 0.0 { r.se_mpa / r.sa_mpa } else { f64::INFINITY };
                n_eq = Some(n);
            }
            ub = ub.zip(r.ratio_upper_bound).map(|(x, y)| x.max(y));
            if best.as_ref().is_none_or(|(b, ..)| r.se_ratio > b.se_ratio) {
                best = Some((r, from, to, n_eq));
            }
        }
        if let Some((r, from, to, n_eq)) = best {
            edge.se_end = r.se_end;
            edge.se_mpa = r.se_mpa;
            edge.sa_mpa = r.sa_mpa;
            edge.se_ratio = r.se_ratio;
            edge.se_support_state = r.se_support_state;
            edge.sa_sustained = r.sa_sustained;
            edge.se_equivalent_cycles = n_eq;
            edge.se_range = Some(ExpansionRange {
                from_condition: from.map(str::to_owned),
                to_condition: to.to_owned(),
            });
        }
        edge.governing_ratio = edge.sl_ratio.max(edge.se_ratio);
        edge.governing_ratio_upper_bound = ub.map(|u| u.max(edge.governing_ratio));
        max_sl_ratio = max_sl_ratio.max(edge.sl_ratio);
        max_se_ratio = max_se_ratio.max(edge.se_ratio);
    }

    out.converged = runs.iter().all(|(r, _)| r.converged);
    out.max_sl_ratio = max_sl_ratio;
    out.max_se_ratio = max_se_ratio;
    out.max_ratio = max_sl_ratio.max(max_se_ratio);
    out.max_displacement_m = runs.iter().map(|(r, _)| r.max_displacement_m).fold(0.0, f64::max);
    out.passed = out.passed
        && pending.is_empty()
        && runs.iter().all(|(r, _)| r.passed)
        && out.converged
        && out.max_ratio <= 1.0
        && out.edges.iter().all(EdgeStressResult::wall_and_temperature_ok);
    out.certificate.max_ratio_upper_bound = out
        .edges
        .iter()
        .map(|e| e.governing_ratio_upper_bound)
        .try_fold(0.0_f64, |acc, ub| ub.map(|u| acc.max(u)));
    out.warnings = warnings;
    out.governing_condition_id = Some(runs[governing].1.cond.id.clone());
    out.bilinear_screens = runs.iter().flat_map(|(r, _)| r.bilinear_screens.iter().cloned()).collect();
    out.nozzle_load_sets = runs.iter().flat_map(|(r, _)| r.nozzle_load_sets.iter().cloned()).collect();
    out.condition_reactions = runs
        .iter()
        .map(|(r, sol)| ConditionReactions {
            condition_id: sol.cond.id.clone(),
            reactions: r.reactions.clone(),
        })
        .collect();
    out.condition_displacements = runs
        .iter()
        .map(|(r, sol)| ConditionDisplacements {
            condition_id: sol.cond.id.clone(),
            displacements: r.displacements.clone(),
        })
        .collect();
    out.condition_stresses = runs
        .iter()
        .map(|(r, sol)| ConditionStresses {
            condition_id: sol.cond.id.clone(),
            edges: r.edges.clone(),
        })
        .collect();
    out.condition_ranges = ranges
        .iter()
        .filter_map(|(from, to, per_edge)| {
            let from = (*from)?;
            let mut edges: Vec<RangeEdgeStress> = per_edge
                .iter()
                .map(|(&edge_id, r)| RangeEdgeStress {
                    edge_id,
                    pressure_change: r.pressure_change,
                    se_mpa: r.se_mpa,
                    sa_mpa: r.sa_mpa,
                    se_ratio: r.se_ratio,
                    se_support_state: r.se_support_state,
                    sa_sustained: r.sa_sustained.clone(),
                })
                .collect();
            edges.sort_by_key(|e| e.edge_id);
            Some(ConditionRangeStresses {
                verified: !pending.contains(&(from, *to))
                    && runs.iter().all(|(result, sol)| {
                        result.converged || (sol.cond.id != from && sol.cond.id != *to)
                    }),
                from_condition: from.to_owned(),
                to_condition: (*to).to_owned(),
                edges,
            })
        })
        .collect();
    Ok(out)
}

fn envelope_component(a: f64, b: f64) -> f64 {
    if b.abs() > a.abs() { b } else { a }
}

fn envelope_vec3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        envelope_component(a[0], b[0]),
        envelope_component(a[1], b[1]),
        envelope_component(a[2], b[2]),
    ]
}

/// Per edge, envelope each pipeline limit and retain the verification state of both cases.
pub(crate) fn envelope_pipeline(
    a: Option<crate::pipeline_codes::PipelineCodeResult>,
    b: Option<crate::pipeline_codes::PipelineCodeResult>,
) -> Option<crate::pipeline_codes::PipelineCodeResult> {
    let (mut a, b) = match (a, b) {
        (Some(a), Some(b)) => (a, b),
        (a, b) => return a.or(b),
    };
    let b_edges: HashMap<EdgeId, _> = b.edges.into_iter().map(|e| (e.edge_id, e)).collect();
    for ea in &mut a.edges {
        if let Some(eb) = b_edges.get(&ea.edge_id) {
            let previous = if eb.governing_ratio > ea.governing_ratio {
                std::mem::replace(ea, eb.clone())
            } else {
                eb.clone()
            };
            ea.verified &= previous.verified;
            ea.passed &= previous.passed;
            for check in previous.checks {
                match ea.checks.iter_mut().find(|c| c.name == check.name) {
                    Some(current) if check.ratio > current.ratio => {
                        if check.name == crate::pipeline_codes::EXPANSION_CHECK {
                            ea.expansion_range_mpa = check.stress_mpa;
                            ea.expansion_range = previous.expansion_range.clone();
                        }
                        *current = check;
                    }
                    Some(_) => {}
                    None => ea.checks.push(check),
                }
            }
        }
    }
    a.geometry.ignored_bend_nodes.extend(b.geometry.ignored_bend_nodes);
    a.geometry.unverified_sif_nodes.extend(b.geometry.unverified_sif_nodes);
    a.summarize();
    for w in b.warnings {
        if !a.warnings.contains(&w) {
            a.warnings.push(w);
        }
    }
    Some(a)
}

fn envelope_stress_results(a: StressResult, b: StressResult) -> Result<StressResult, String> {
    let b_edges: HashMap<EdgeId, &EdgeStressResult> =
        b.edges.iter().map(|e| (e.edge_id, e)).collect();
    let mut edges = Vec::with_capacity(a.edges.len());
    let mut max_sl_ratio = 0.0_f64;
    let mut max_se_ratio = 0.0_f64;

    for ea in &a.edges {
        let merged = if let Some(eb) = b_edges.get(&ea.edge_id) {
            let sl = if eb.sl_ratio > ea.sl_ratio { *eb } else { ea };
            let (sl_mpa, sl_ratio, sl_support_state) = (sl.sl_mpa, sl.sl_ratio, sl.sl_support_state);
            // N stays with the S_A it produced (eq. (1c)).
            let se = if eb.se_ratio > ea.se_ratio { *eb } else { ea };
            let se_ratio = se.se_ratio;
            EdgeStressResult {
                sl_end: sl.sl_end.clone(),
                se_end: se.se_end.clone(),
                edge_id: ea.edge_id,
                sl_mpa,
                sh_mpa: ea.sh_mpa.min(eb.sh_mpa),
                sl_ratio,
                se_mpa: se.se_mpa,
                sa_mpa: se.sa_mpa,
                se_ratio,
                pressure_thickness_ok: ea.pressure_thickness_ok && eb.pressure_thickness_ok,
                flexibility_factor_k: ea.flexibility_factor_k.max(eb.flexibility_factor_k),
                sif_in_plane: ea.sif_in_plane.max(eb.sif_in_plane),
                sif_out_plane: ea.sif_out_plane.max(eb.sif_out_plane),
                sif_source: if eb.sif_in_plane.max(eb.sif_out_plane) > ea.sif_in_plane.max(ea.sif_out_plane) {
                    eb.sif_source
                } else {
                    ea.sif_source
                },
                pressure_design: thinner_margin(ea.pressure_design, eb.pressure_design),
                miter_pressure: lower_miter_margin(ea.miter_pressure, eb.miter_pressure),
                external_pressure: lower_external_margin(ea.external_pressure, eb.external_pressure),
                governing_ratio: sl_ratio.max(se_ratio),
                temperature_within_limits: ea.temperature_within_limits
                    && eb.temperature_within_limits,
                governing_ratio_upper_bound: ea
                    .governing_ratio_upper_bound
                    .zip(eb.governing_ratio_upper_bound)
                    .map(|(x, y)| x.max(y)),

                se_range: None,
                sl_support_state,
                sl_installed_mpa: match (ea.sl_installed_mpa, eb.sl_installed_mpa) {
                    (Some(x), Some(y)) => Some(x.max(y)),
                    (x, y) => x.or(y),
                },
                se_support_state: se.se_support_state,
                se_equivalent_cycles: se.se_equivalent_cycles,
                sa_sustained: se.sa_sustained.clone(),
            }
        } else {
            ea.clone()
        };
        max_sl_ratio = max_sl_ratio.max(merged.sl_ratio);
        max_se_ratio = max_se_ratio.max(merged.se_ratio);
        edges.push(merged);
    }

    let b_rxns: HashMap<NodeId, &SupportReactionResult> =
        b.reactions.iter().map(|r| (r.node_id, r)).collect();
    let mut reactions = Vec::with_capacity(a.reactions.len());
    for ra in &a.reactions {
        if let Some(rb) = b_rxns.get(&ra.node_id) {
            let cold_force_kn = match (ra.cold_force_kn, rb.cold_force_kn) {
                (Some(ca), Some(cb)) => Some(envelope_vec3(ca, cb)),
                (Some(ca), None) => Some(ca),
                (None, Some(cb)) => Some(cb),
                (None, None) => None,
            };
            let cold_moment_knm = match (ra.cold_moment_knm, rb.cold_moment_knm) {
                (Some(ca), Some(cb)) => Some(envelope_vec3(ca, cb)),
                (Some(ca), None) => Some(ca),
                (None, Some(cb)) => Some(cb),
                (None, None) => None,
            };
            // The held state of a case without one at this node equals its installed state.
            let sus_force_kn = envelope_vec3(ra.sus_force_kn, rb.sus_force_kn);
            let sus_moment_knm = envelope_vec3(ra.sus_moment_knm, rb.sus_moment_knm);
            let held_force = envelope_vec3(
                ra.sus_held_force_kn.unwrap_or(ra.sus_force_kn),
                rb.sus_held_force_kn.unwrap_or(rb.sus_force_kn),
            );
            let held_moment = envelope_vec3(
                ra.sus_held_moment_knm.unwrap_or(ra.sus_moment_knm),
                rb.sus_held_moment_knm.unwrap_or(rb.sus_moment_knm),
            );
            let held_differs = held_force != sus_force_kn || held_moment != sus_moment_knm;
            reactions.push(SupportReactionResult {
                node_id: ra.node_id,
                sus_force_kn,
                sus_moment_knm,
                ope_force_kn: envelope_vec3(ra.ope_force_kn, rb.ope_force_kn),
                ope_moment_knm: envelope_vec3(ra.ope_moment_knm, rb.ope_moment_knm),
                reaction_modulus_ratio: ra.reaction_modulus_ratio,
                cold_force_kn,
                cold_moment_knm,
                sus_held_force_kn: held_differs.then_some(held_force),
                sus_held_moment_knm: held_differs.then_some(held_moment),
            });
        } else {
            reactions.push(ra.clone());
        }
    }

    let pump_checks = crate::api610::paired_checks(a.pump_checks, b.pump_checks)?;

    let mut warnings = a.warnings;
    for w in b.warnings {
        if !warnings.contains(&w) {
            warnings.push(w);
        }
    }
    let mut solver_diagnostics = a.solver_diagnostics;
    crate::absorb_solver_diagnostics(&mut solver_diagnostics, b.solver_diagnostics);

    let converged = a.converged && b.converged;
    let max_ratio = max_sl_ratio.max(max_se_ratio);
    let passed = converged
        && max_ratio <= 1.0
        && edges
            .iter()
            .all(EdgeStressResult::wall_and_temperature_ok)
        && pump_checks.iter().all(|p| p.passed == Some(true));

    let mut bilinear_screens = a.bilinear_screens;
    bilinear_screens.extend(b.bilinear_screens.into_iter().map(|mut row| {
        row.frictionless_repeat = true;
        row
    }));
    Ok(StressResult {
        network_fingerprint: None,
        options_fingerprint: None,
        converged,
        passed: passed && bilinear_screens.is_empty(),
        bilinear_screens,
        max_sl_ratio,
        max_se_ratio,
        max_ratio,
        max_displacement_m: a.max_displacement_m.max(b.max_displacement_m),
        edges,
        reactions,
        used_nonlinear_contact: a.used_nonlinear_contact || b.used_nonlinear_contact,
        certificate: {
            let (ca, cb) = (&a.certificate, &b.certificate);
            let both = ca.linear_certified && cb.linear_certified;
            StressCertificate {
                linear_certified: both,
                abs_disp_bound_m: ca.abs_disp_bound_m.zip(cb.abs_disp_bound_m).map(|(x, y)| x.max(y)),
                rel_disp_bound: None,
                note: format!(
                    "Friction / frictionless envelope. With friction: {}. Frictionless: {}.",
                    ca.note, cb.note
                ),
                max_ratio_upper_bound: ca
                    .max_ratio_upper_bound
                    .zip(cb.max_ratio_upper_bound)
                    .map(|(x, y)| x.max(y)),
            }
        },
        warnings,
        solver_diagnostics,
        pump_checks,
        nozzle_load_sets: a.nozzle_load_sets.into_iter().chain(b.nozzle_load_sets).collect(),
        detected_tees: a.detected_tees.max(b.detected_tees),
        directional_tee_nodes: a.directional_tee_nodes,
        unverified_sif_nodes: &a.unverified_sif_nodes | &b.unverified_sif_nodes,
        ignored_bend_nodes: &a.ignored_bend_nodes | &b.ignored_bend_nodes,
        friction_enveloped: true,
        pipeline: envelope_pipeline(a.pipeline, b.pipeline),
        governing_condition_id: None,
        condition_reactions: Vec::new(),
        displacements: a.displacements,
        condition_displacements: Vec::new(),
        condition_stresses: Vec::new(),
        condition_ranges: Vec::new(),
    })
}

fn solve_linear_cases(
    sus_input: &dedaliano_engine::types::SolverInput3D,
    ope_input: &dedaliano_engine::types::SolverInput3D,
    certify_linear: bool,
    warnings: &mut Vec<String>,
) -> Result<LinearCases, String> {
    let mut recover = |model, error| {
        let result = crate::relative_tee::retry(model, error)?;
        if !warnings.iter().any(|w| w == crate::relative_tee::NOTE) {
            warnings.push(crate::relative_tee::NOTE.into());
        }
        Ok::<_, String>(result)
    };
    if !certify_linear {
        let sus_results = solve_3d(sus_input).or_else(|e| recover(sus_input, e))?;
        let ope_results = solve_3d(ope_input).or_else(|e| recover(ope_input, e))?;
        let certificate = StressCertificate {
            linear_certified: false,
            abs_disp_bound_m: None,
            rel_disp_bound: None,
            note: "Linear certification disabled by options".into(),
            max_ratio_upper_bound: None,
        };
        return Ok((sus_results, ope_results, true, certificate, None, None, None));
    }
    let mut certified = |model| certify_linear_3d(model).or_else(|e| {
        Ok::<_, String>((recover(model, e)?, Certificate::Uncertified { reason: crate::relative_tee::NOTE.into() }))
    });
    let (sus_results, sus_cert) = certified(sus_input)?;
    let (ope_results, ope_cert) = certified(ope_input)?;
    let (certificate, bounds) = match ope_cert {
        Certificate::Certified {
            abs_bound,
            rel_bound,
            sigma,
            residual_norm,
        } => {
            // Member force bounds need both cases: SL comes from SUS, SE from OPE - SUS.
            let bounds = sus_cert.abs_bound().map(|sus_abs| ForceBounds {
                sus: by_element(force_bounds_3d(sus_input, sus_abs)),
                ope: by_element(force_bounds_3d(ope_input, abs_bound)),
                sus_installed: HashMap::new(),
            });
            let sus_note = if bounds.is_some() {
                ""
            } else {
                "; sustained solve not certified, so no stress-ratio bound"
            };
            (
                StressCertificate {
                    linear_certified: true,
                    abs_disp_bound_m: Some(abs_bound),
                    rel_disp_bound: rel_bound.is_finite().then_some(rel_bound),
                    note: format!(
                        "Certified linear 3D operating solve (sigma={sigma:.3e}, residual={residual_norm:.3e}){sus_note}"
                    ),
                    max_ratio_upper_bound: None,
                },
                bounds,
            )
        }
        Certificate::Uncertified { reason } => (
            StressCertificate {
                linear_certified: false,
                abs_disp_bound_m: None,
                rel_disp_bound: None,
                note: format!("Uncertified: {reason}"),
                max_ratio_upper_bound: None,
            },
            None,
        ),
    };
    Ok((sus_results, ope_results, true, certificate, bounds, None, None))
}

/// (SUS, OPE, converged, certificate, force bounds, SUS with the installed support state when
/// it differs from the held one, retained OPE and installed SUS contact states).
type LinearCases = (
    AnalysisResults3D,
    AnalysisResults3D,
    bool,
    StressCertificate,
    Option<ForceBounds>,
    Option<AnalysisResults3D>,
    Option<(ContactState, ContactState)>,
);

/// Certified bounds on |force(u*) - force(u~)| of every member, per load case, by element id.
pub(crate) struct ForceBounds {
    sus: HashMap<usize, ForceBound3D>,
    ope: HashMap<usize, ForceBound3D>,
    /// SUS with the installed support state; empty when that solve is not kept.
    sus_installed: HashMap<usize, ForceBound3D>,
}

fn by_element(bounds: Vec<ForceBound3D>) -> HashMap<usize, ForceBound3D> {
    bounds.into_iter().map(|b| (b.element_id, b)).collect()
}

/// Relative widening that covers the rounding of the few floating-point operations of the
/// code-check formulas themselves (the force bounds cover the solver error only).
const FORMULA_ROUNDING: f64 = 1e-12;

/// Absolute term of every formula upper bound, MPa. The relative `FORMULA_ROUNDING` cannot
/// cover underflow: with forces near the subnormal range a quotient such as `n / A / 1000`
/// loses its value entirely (an axial force of 5e-324 kN gave a bound of 0 for a positive
/// exact stress; `experimental/formal-verification`). 1e-200 MPa exceeds any underflow
/// error of these few operations on a pipe section by far, and changes no ratio that
/// matters.
const FORMULA_ABS_MPA: f64 = 1e-200;

/// An upper bound on a stress the code-check formulas computed in f64: the relative margin
/// plus the absolute term. NaN (a degenerate input) becomes +∞, no certified bound.
fn formula_ub(x: f64) -> f64 {
    let u = x * (1.0 + FORMULA_ROUNDING) + FORMULA_ABS_MPA;
    if u.is_nan() { f64::INFINITY } else { u }
}

fn allowable_lb(raw: f64) -> f64 {
    if raw.is_finite() && raw >= f64::MIN_POSITIVE {
        (raw * (1.0 - FORMULA_ROUNDING)).next_down()
    } else {
        0.0
    }
}

/// `x / y` for `y > 0`, one ulp up: `/` rounds to nearest, so the quotient of two upper
/// bounds can otherwise fall half an ulp below their exact quotient. NaN becomes +∞.
fn ratio_up(x: f64, y: f64) -> f64 {
    let q = x / y;
    if q.is_nan() { f64::INFINITY } else { q.next_up() }
}

/// `max` that keeps a NaN (`f64::max` returns the other operand).
fn nan_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { f64::NAN } else { a.max(b) }
}

/// Rounding of the member force recovery `f = k·T·u − fef` in f64, which the engine's force
/// bounds exclude. A dot product of length n has error ≤ γₙ·Σ|kᵢⱼ||uⱼ| ≤ γₙ·‖kᵢ‖₂·‖u‖₂
/// (γₙ ≈ n·ε); with the 3×3 transforms, the fixed-end forces and the final subtraction the
/// total stays below ~25·ε·(‖kᵢ‖₂·‖uₑ‖₂ + |f| + Σ|fef|). 64·ε leaves margin. This is the term that
/// matters when large end displacements cancel (e.g. a rigid translation with a tiny
/// stretch): the relative `FORMULA_ROUNDING` cannot recover digits already lost.
const RECOVERY_ROUNDING: f64 = 64.0 * f64::EPSILON;

/// Replaces the forces of each B31J rigid length (`CompiledModel::branch_rigid_lengths`) with
/// the branch element's end forces carried across it by statics. The rigid length carries no
/// load (B31J-2017 Figure C-2-3: zero weight), so axial force, shears and torsion are those of
/// the branch end and the bending moments vary with the shear: in the solver's convention
/// `My(x) = My(0) + Vz·x` and `Mz(x) = Mz(0) − Vy·x` along the member axis. The solved forces
/// of a 100× stiffened member are equally exact, but their certified bounds scale with that
/// stiffness; carried from the branch, the bound is the branch's (`rigid_length_bounds`).
pub(crate) fn transport_rigid_lengths(compiled: &CompiledModel, res: &mut AnalysisResults3D) {
    for rl in &compiled.branch_rigid_lengths {
        let Some(b) = res.element_forces.iter().find(|f| f.element_id == rl.branch_id).cloned() else {
            continue;
        };
        let Some(f) = res.element_forces.iter_mut().find(|f| f.element_id == rl.rigid_id) else {
            continue;
        };
        let r = rl.length_m;
        if rl.at_start {
            // Intersection, rigid length, branch start: the rigid end is the branch start.
            (f.n_start, f.n_end) = (b.n_start, b.n_start);
            (f.vy_start, f.vy_end) = (b.vy_start, b.vy_start);
            (f.vz_start, f.vz_end) = (b.vz_start, b.vz_start);
            (f.mx_start, f.mx_end) = (b.mx_start, b.mx_start);
            (f.my_start, f.my_end) = (b.my_start - b.vz_start * r, b.my_start);
            (f.mz_start, f.mz_end) = (b.mz_start + b.vy_start * r, b.mz_start);
        } else {
            // Branch end, rigid length, intersection: the rigid start is the branch end.
            (f.n_start, f.n_end) = (b.n_end, b.n_end);
            (f.vy_start, f.vy_end) = (b.vy_end, b.vy_end);
            (f.vz_start, f.vz_end) = (b.vz_end, b.vz_end);
            (f.mx_start, f.mx_end) = (b.mx_end, b.mx_end);
            (f.my_start, f.my_end) = (b.my_end, b.my_end + b.vz_end * r);
            (f.mz_start, f.mz_end) = (b.mz_end, b.mz_end - b.vy_end * r);
        }
    }
}

/// Rounding of the transport `M ± V·r` in `transport_rigid_lengths` and of the bound sum
/// `b_M + r·b_V`: each is two f64 operations rounded to nearest, so `4ε` relative to
/// `|M| + |V|·r` and to the bound covers both with room (Formal 2.3, PipingCertRange.lean
/// `xOk`, decides the margin exactly on every rigid-length end it is given).
const RIGID_TRANSPORT_ROUNDING: f64 = 4.0 * f64::EPSILON;

/// Bound of a moment `M ± V·r` carried across a rigid length, from the bounds `b_M`, `b_V` of
/// the branch end and its computed `M`, `V`.
fn rigid_moment_bound(bm: f64, bv: f64, m: f64, v: f64, r: f64) -> f64 {
    if !(r >= 0.0 && bm >= 0.0 && bv >= 0.0) {
        return f64::INFINITY;
    }
    let s = bm + r * bv;
    let widened = s + RIGID_TRANSPORT_ROUNDING * (s + m.abs() + v.abs() * r);
    // Cover underflow in the shear products and the addition.
    if widened.is_nan() {
        f64::INFINITY
    } else {
        widened + 4.0 * f64::from_bits(1)
    }
}

/// Bounds of each B31J rigid length from its branch element's (`transport_rigid_lengths`): the
/// moments widen by the shear bound times the rigid length, plus the rounding of the transport
/// at the branch end it carries (`RIGID_TRANSPORT_ROUNDING`). A rigid length whose branch has
/// no bound or no forces gets no bound.
fn rigid_length_bounds(
    compiled: &CompiledModel,
    bounds: &mut ForceBounds,
    sus: &AnalysisResults3D,
    ope: &AnalysisResults3D,
    sus_installed: Option<&AnalysisResults3D>,
) {
    for (map, res) in [(&mut bounds.sus, Some(sus)), (&mut bounds.ope, Some(ope)), (&mut bounds.sus_installed, sus_installed)] {
        for rl in &compiled.branch_rigid_lengths {
            let forces = res.and_then(|res| res.element_forces.iter().find(|f| f.element_id == rl.branch_id));
            let (Some(b), Some(f)) = (map.get(&rl.branch_id).cloned(), forces) else {
                map.remove(&rl.rigid_id);
                continue;
            };
            let r = rl.length_m;
            let (my, mz, vy, vz) = if rl.at_start {
                (f.my_start, f.mz_start, f.vy_start, f.vz_start)
            } else {
                (f.my_end, f.mz_end, f.vy_end, f.vz_end)
            };
            map.insert(
                rl.rigid_id,
                ForceBound3D {
                    element_id: rl.rigid_id,
                    my: rigid_moment_bound(b.my, b.vz, my, vz, r),
                    mz: rigid_moment_bound(b.mz, b.vy, mz, vy, r),
                    ..b
                },
            );
        }
    }
}

/// Adds the force-recovery rounding to every member force bound:
/// `γ·(‖row(k)‖₂·‖uₑ‖₂ + |f| + Σ|fef|)` per component, with `‖row(k)‖₂` from the engine's own
/// bound at unit displacement error and `Σ|fef|` from `recovery_bound` (the engine subtracts
/// each load's fixed-end forces in turn; loads that cancel leave `|f|` small but not the
/// error).
fn widen_for_recovery(
    bounds: &ForceBounds,
    compiled: &CompiledModel,
    sus: &AnalysisResults3D,
    ope: &AnalysisResults3D,
    sus_installed: Option<&AnalysisResults3D>,
) -> ForceBounds {
    let widen = |input: &dedaliano_engine::types::SolverInput3D,
                 res: &AnalysisResults3D,
                 b: &HashMap<usize, ForceBound3D>|
     -> HashMap<usize, ForceBound3D> {
        let unit = by_element(force_bounds_3d(input, 1.0));
        let fef = crate::recovery_bound::fixed_end_force_bounds(input);
        let disp: HashMap<usize, [f64; 6]> = res
            .displacements
            .iter()
            .map(|d| (d.node_id, [d.ux, d.uy, d.uz, d.rx, d.ry, d.rz]))
            .collect();
        let forces: HashMap<usize, &ElementForces3D> = res.element_forces.iter().map(|f| (f.element_id, f)).collect();
        let nodes: HashMap<usize, (usize, usize)> =
            input.elements.values().map(|e| (e.id, (e.node_i, e.node_j))).collect();
        b.iter()
            .map(|(&id, fb)| {
                let mut w = fb.clone();
                let (Some(u1), Some(f)) = (unit.get(&id), forces.get(&id)) else {
                    w.n = f64::INFINITY;
                    w.vy = f64::INFINITY;
                    w.vz = f64::INFINITY;
                    w.t = f64::INFINITY;
                    w.my = f64::INFINITY;
                    w.mz = f64::INFINITY;
                    return (id, w);
                };
                let ue = nodes.get(&id).map_or(f64::INFINITY, |(i, j)| {
                    let norm =
                        |n: &usize| disp.get(n).map_or(f64::INFINITY, |d| d.iter().copied().fold(0.0, f64::hypot));
                    norm(i).hypot(norm(j))
                });
                let q = fef.get(&id).copied().unwrap_or([0.0; 6]);
                let g = |unit_row: f64, a: f64, b: f64, q: f64| {
                    if a.is_nan() || b.is_nan() {
                        return f64::INFINITY;
                    }
                    RECOVERY_ROUNDING * (unit_row * ue + a.abs().max(b.abs()) + q)
                };
                w.n += g(u1.n, f.n_start, f.n_end, q[0]);
                w.vy += g(u1.vy, f.vy_start, f.vy_end, q[1]);
                w.vz += g(u1.vz, f.vz_start, f.vz_end, q[2]);
                w.t += g(u1.t, f.mx_start, f.mx_end, q[3]);
                w.my += g(u1.my, f.my_start, f.my_end, q[4]);
                w.mz += g(u1.mz, f.mz_start, f.mz_end, q[5]);
                (id, w)
            })
            .collect()
    };
    ForceBounds {
        sus: widen(&compiled.sus_input, sus, &bounds.sus),
        ope: widen(&compiled.ope_input, ope, &bounds.ope),
        sus_installed: match sus_installed {
            Some(r) => widen(&compiled.sus_input, r, &bounds.sus_installed),
            None => HashMap::new(),
        },
    }
}

/// Experimental (feature `formal-bundle`): records the data of every member force recovery
/// whose bound `widen_for_recovery` widened, so the recovery rounding can be checked exactly.
#[cfg(feature = "formal-bundle")]
fn record_recovery(
    condition_id: &str,
    case: usize,
    compiled: &CompiledModel,
    (sus, ope, sus_installed): (&AnalysisResults3D, &AnalysisResults3D, Option<&AnalysisResults3D>),
    before: &ForceBounds,
    after: &ForceBounds,
) {
    use crate::formal_bundle::{record_recovery as rec, RecoveryRecord};
    let six = |b: &ForceBound3D| [b.n, b.vy, b.vz, b.t, b.my, b.mz];
    let bounds = |m: &HashMap<usize, ForceBound3D>| {
        let mut v: Vec<(usize, [f64; 6])> = m.iter().map(|(&id, b)| (id, six(b))).collect();
        v.sort_by_key(|e| e.0);
        v
    };
    let rigid: Vec<usize> = compiled.branch_rigid_lengths.iter().map(|r| r.rigid_id).collect();
    let mut cases = vec![
        ("sus", &compiled.sus_input, sus, &before.sus, &after.sus),
        ("ope", &compiled.ope_input, ope, &before.ope, &after.ope),
    ];
    if let Some(r) = sus_installed {
        cases.push(("sus_installed", &compiled.sus_input, r, &before.sus_installed, &after.sus_installed));
    }
    for (load, input, res, b0, w) in cases {
        rec(RecoveryRecord {
            condition_id: condition_id.to_owned(),
            case,
            load: load.to_owned(),
            input: input.clone(),
            displacements: res.displacements.iter().map(|d| (d.node_id, [d.ux, d.uy, d.uz, d.rx, d.ry, d.rz])).collect(),
            forces: res
                .element_forces
                .iter()
                .map(|f| {
                    (
                        f.element_id,
                        [
                            f.n_start, f.vy_start, f.vz_start, f.mx_start, f.my_start, f.mz_start, f.n_end, f.vy_end,
                            f.vz_end, f.mx_end, f.my_end, f.mz_end,
                        ],
                    )
                })
                .collect(),
            b0: bounds(b0),
            w: bounds(w),
            rigid_ids: rigid.clone(),
            rigid_lengths: compiled
                .branch_rigid_lengths
                .iter()
                .map(|r| (r.rigid_id, r.branch_id, r.at_start, r.length_m))
                .collect(),
        });
    }
}

/// Contact state with every vertical bearing without clearance closed and the rest open: the
/// pipe seated on its rests, the starting point of the operating and installed solves.
pub(crate) fn seated_state(gap_elements: &[GapElement]) -> ContactState {
    ContactState {
        gaps: gap_elements
            .iter()
            .map(|g| GapStateEntry {
                id: g.id,
                closed: g.direction == 2 && g.initial_gap == 0.0,
                slip: 0.0,
                slip_offset: 0.0,
                slip_2: 0.0,
                slip_offset_2: 0.0,
            })
            .collect(),
    }
}

fn solve_nonlinear_cases(
    backbone: Option<&PipingNetwork>,
    sus_input: &dedaliano_engine::types::SolverInput3D,
    ope_input: &dedaliano_engine::types::SolverInput3D,
    gap_elements: &[GapElement],
    warnings: &mut Vec<String>,
    certify: bool,
    record_stops: &mut impl FnMut(&str, &[crate::support_contact::GapContactInfo]),
) -> Result<LinearCases, String> {
    // Seed vertical bearing gaps closed initially so rest-supported lines are stable at iter 0;
    // freeze_state is false so lift-off gaps still open freely during OPE iteration.
    let initial_vertical_closed = seated_state(gap_elements);

    let ope_in = ContactInput3D {
        solver: ope_input.clone(),
        gap_elements: gap_elements.to_vec(),
        max_iter: Some(crate::support_contact::contact_max_iter(gap_elements.len())),
        tolerance: Some(1e-7),
        max_flips: Some(6),
        initial_state: Some(initial_vertical_closed.clone()),
        freeze_state: false,
        settle_gaps: Vec::new(),
        certify,
    };
    let solve = |input: ContactInput3D| match backbone {
        Some(net) => crate::bilinear::solve(net, input),
        None => solve_contact_step(&input, None),
    };
    let ope_contact = solve(ope_in)?;
    push_contact_diagnostics("OPE", &ope_contact.diagnostics, warnings);

    record_stops("OPE", &ope_contact.gap_status);
    let ope_has_frozen = ope_contact.gap_status.iter().any(|g| g.frozen);
    let can_hold_from_ope = ope_contact.converged && !ope_has_frozen;
    if !can_hold_from_ope {
        warnings.push(
            "OPE contact state did not settle cleanly; solving SUS without held support state."
                .into(),
        );
    }

    // Mirror Stabileo / CAESAR II practice: hold vertical support status from OPE into SUS
    // while allowing horizontal guide/stop gaps (direction != 2) to settle.
    let settle_gaps: Vec<usize> = if can_hold_from_ope {
        gap_elements
            .iter()
            .filter(|g| g.direction != 2)
            .map(|g| g.id)
            .collect()
    } else {
        Vec::new()
    };

    let sus_in = ContactInput3D {
        solver: sus_input.clone(),
        gap_elements: gap_elements.to_vec(),
        max_iter: Some(crate::support_contact::contact_max_iter(gap_elements.len())),
        tolerance: Some(1e-7),
        max_flips: Some(6),
        initial_state: Some(if can_hold_from_ope {
            held_support_state(&ope_contact.state)
        } else {
            initial_vertical_closed.clone()
        }),
        freeze_state: can_hold_from_ope,
        settle_gaps,
        certify,
    };
    let compare_installed = can_hold_from_ope && !gap_elements.is_empty();
    let (sus_contact, paired) = if compare_installed && backbone.is_none() {
        let (held, installed) = crate::support_contact::solve_sustained_pair(sus_in, initial_vertical_closed.clone())?;
        (held, Some(installed))
    } else {
        (solve(sus_in)?, None)
    };
    record_stops("SUS", &sus_contact.gap_status);
    push_contact_diagnostics("SUS", &sus_contact.diagnostics, warnings);

    // ASME B31.3 §302.3.5(d): S_L is "the maximum value of sustained stress, considering all
    // support conditions". The held solve above is the operating support scenario (Appendix S
    // Table S302.6.2, Sustained Condition 3). The installed scenario (Condition 2) is the
    // same sustained loads with every support free to settle from the seated state. It is
    // solved too. Only a converged installed solve can establish that its
    // support pattern matches the held one. A failed iterate is not evidence.
    let installed = if compare_installed {
        let inst = if let Some(installed) = paired {
            installed
        } else {
            // Bilinear stops can change the stiffness between states.
            solve(ContactInput3D {
                solver: sus_input.clone(),
                gap_elements: gap_elements.to_vec(),
                max_iter: Some(crate::support_contact::contact_max_iter(gap_elements.len())),
                tolerance: Some(1e-7),
                max_flips: Some(6),
                initial_state: Some(initial_vertical_closed),
                freeze_state: false,
                settle_gaps: Vec::new(),
                certify,
            })?
        };
        record_stops("SUS installed", &inst.gap_status);
        let vertical = |st: &ContactState| -> Vec<(usize, bool)> {
            st.gaps
                .iter()
                .filter(|e| gap_elements.iter().any(|g| g.id == e.id && g.direction == 2))
                .map(|e| (e.id, e.closed))
                .collect()
        };
        if !inst.converged || vertical(&inst.state) != vertical(&sus_contact.state) {
            push_contact_diagnostics("SUS (installed supports)", &inst.diagnostics, warnings);
            Some(inst)
        } else {
            None
        }
    } else {
        None
    };

    let converged = ope_contact.converged
        && sus_contact.converged
        && installed.as_ref().is_none_or(|i| i.converged);
    let (mut certificate, mut bounds) =
        contact_stress_certificate(ope_contact.certificate.as_ref(), sus_contact.certificate.as_ref());
    if let Some(inst) = &installed {
        add_installed_certificate(&mut certificate, &mut bounds, inst.certificate.as_ref());
    }
    if !converged {
        bounds = None;
        certificate.linear_certified = false;
        certificate.note = "Contact did not converge in every required solve. No stress ratio bound is available.".into();
    }
    if backbone.is_some() {
        certificate.note = crate::bilinear::LIMITATION.into();
    }
    let (installed_results, installed_state) = match installed {
        Some(i) => (Some(i.results), i.state),
        None => (None, sus_contact.state),
    };
    Ok((
        sus_contact.results,
        ope_contact.results,
        converged,
        certificate,
        bounds,
        installed_results,
        Some((ope_contact.state, installed_state)),
    ))
}

/// The operating support state to hold in the sustained case: each support's contact
/// (closed or lifted off) as in OPE, with friction solved afresh from the installed position. The
/// sliding direction and the stick reference of OPE come from the thermal movement; holding
/// them would carry the operating friction forces into SUS, and ASME B31.3 Appendix S
/// (para. S302.6.3) says the sustained conditions, including the one in the operating
/// support scenario, "exclude thermal effects".
fn held_support_state(ope: &ContactState) -> ContactState {
    ContactState {
        gaps: ope
            .gaps
            .iter()
            .map(|g| GapStateEntry { slip: 0.0, slip_offset: 0.0, slip_2: 0.0, slip_offset_2: 0.0, ..g.clone() })
            .collect(),
    }
}

/// Folds the certificate of the installed-support sustained solve into the condition's: the
/// stress-ratio bound needs its member force bounds too, since S_L takes its forces wherever
/// it governs.
fn add_installed_certificate(
    certificate: &mut StressCertificate,
    bounds: &mut Option<ForceBounds>,
    installed: Option<&ContactCertificate>,
) {
    let Some(c) = installed else {
        // Certification disabled: the condition's certificate already says so.
        return;
    };
    match c.linear.abs_bound() {
        Some(b) if c.state_confirmed => {
            certificate.abs_disp_bound_m = certificate.abs_disp_bound_m.map(|x| x.max(b));
            if c.sliding_residual > 0.0 {
                *bounds = None;
                certificate.note.push_str(
                    "; installed-support SUS certified, but with sliding friction, so no stress ratio bound",
                );
            } else {
                if let Some(fb) = bounds.as_mut() {
                    fb.sus_installed = by_element(c.force_bounds.clone());
                }
                certificate
                    .note
                    .push_str(&format!("; installed-support SUS certified (|du| <= {b:.1e} m)"));
            }
        }
        _ => {
            certificate.linear_certified = false;
            *bounds = None;
            certificate.note.push_str(
                "; installed-support SUS not certified (linear system or support state), so no stress ratio bound",
            );
        }
    }
}

/// Stress certificate of a contact solve: certified when both cases' final linear systems
/// are certified and both support states are confirmed with margin (see
/// [`crate::support_contact::ContactCertificate`]); then member force bounds are available
/// for the stress-ratio bound.
fn contact_stress_certificate(
    ope: Option<&ContactCertificate>,
    sus: Option<&ContactCertificate>,
) -> (StressCertificate, Option<ForceBounds>) {
    let uncertified = |note: String| StressCertificate {
        linear_certified: false,
        abs_disp_bound_m: None,
        rel_disp_bound: None,
        note,
        max_ratio_upper_bound: None,
    };
    let (Some(ope), Some(sus)) = (ope, sus) else {
        return (uncertified("Nonlinear contact solve (certification disabled by options)".into()), None);
    };
    let (Some(ob), Some(sb)) = (ope.linear.abs_bound(), sus.linear.abs_bound()) else {
        let reason = |c: &Certificate| match c {
            Certificate::Uncertified { reason } => reason.clone(),
            Certificate::Certified { .. } => "certified".into(),
        };
        return (
            uncertified(format!(
                "Nonlinear contact solve: final-state linear system not certified (OPE: {}; SUS: {})",
                reason(&ope.linear),
                reason(&sus.linear)
            )),
            None,
        );
    };
    let sliding = ope.sliding_residual.max(sus.sliding_residual);
    let sliding_note = if sliding > 0.0 {
        format!("; sliding friction within {sliding:.2e} kN of mu*N")
    } else {
        String::new()
    };
    if !(ope.state_confirmed && sus.state_confirmed) {
        let mut gaps: Vec<usize> = ope.unconfirmed_gaps.clone();
        gaps.extend(&sus.unconfirmed_gaps);
        gaps.sort_unstable();
        gaps.dedup();
        let mut cert = uncertified(format!(
            "Final contact state linear systems certified (OPE {ob:.1e} m, SUS {sb:.1e} m), but a positive contact margin could not be confirmed for gap(s) {gaps:?}. Check for a change of contact or friction regime within the displacement bound."
        ));
        cert.abs_disp_bound_m = Some(ob.max(sb));
        return (cert, None);
    }
    let held = ope.held_gaps + sus.held_gaps;
    let held_note = if held > 0 {
        format!("; {held} gap normal state(s) prescribed from operation (the certificate does not establish physical seating, see Held state warnings)")
    } else {
        String::new()
    };
    let margin = ope.min_margin.min(sus.min_margin);
    let margin = if margin.is_finite() {
        format!("{margin:.2e}")
    } else {
        "n/a (every gap held)".to_string()
    };
    // The force bounds are those of the final linear system with the sliding loads frozen.
    // A sliding gap's load is μ·N of the previous iterate, so the exact nonlinear forces can
    // differ by more than those bounds: no ratio bound is claimed with sliding gaps.
    let bounds = (sliding == 0.0).then(|| ForceBounds {
        sus: by_element(sus.force_bounds.clone()),
        ope: by_element(ope.force_bounds.clone()),
        sus_installed: HashMap::new(),
    });
    let ratio_note = if bounds.is_none() {
        "; no stress ratio bound: sliding friction loads are not covered by the frozen-load force bounds"
    } else {
        ""
    };
    (
        StressCertificate {
            linear_certified: true,
            abs_disp_bound_m: Some(ob.max(sb)),
            rel_disp_bound: None,
            note: format!(
                "Certified final contact state: OPE and SUS linear systems certified (|du| <= {ob:.1e} m, {sb:.1e} m) and all checked contact and friction states confirmed (smallest margin {margin}){sliding_note}{held_note}{ratio_note}"
            ),
            max_ratio_upper_bound: None,
        },
        bounds,
    )
}

fn push_contact_diagnostics(label: &str, diags: &[String], warnings: &mut Vec<String>) {
    for d in diags {
        if d == "No contact oscillations detected." {
            continue;
        }
        warnings.push(format!("{label}: {d}"));
    }
}

pub(crate) fn aggregate_reactions(
    reactions: &[Reaction3D],
    ground_to_pipe: &HashMap<usize, NodeId>,
) -> BTreeMap<NodeId, ([f64; 3], [f64; 3])> {
    let mut out: BTreeMap<NodeId, ([f64; 3], [f64; 3])> = BTreeMap::new();
    for r in reactions {
        let nid = ground_to_pipe.get(&r.node_id).copied().unwrap_or(r.node_id);
        let entry = out.entry(nid).or_insert(([0.0; 3], [0.0; 3]));
        entry.0[0] += r.fx;
        entry.0[1] += r.fy;
        entry.0[2] += r.fz;
        entry.1[0] += r.mx;
        entry.1[1] += r.my;
        entry.1[2] += r.mz;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `rigid_moment_bound` covers the exact transport `M ± V·r` of the computed branch forces
    /// plus the exact sum `b_M + r·b_V`, whatever the f64 rounding of `transport_rigid_lengths`
    /// (residuals recovered exactly with TwoSum and FMA). Before Formal 2.3 the bound was the
    /// rounded sum alone, and the exact checker rejected the tee model's rigid start.
    #[test]
    fn rigid_moment_bound_covers_the_transport_rounding() {
        assert!(rigid_moment_bound(0., f64::from_bits(1), 0., 0., 0.10955) > 0.);
        assert!(rigid_moment_bound(0., 0., 0., f64::MIN_POSITIVE, 0.10955) > 0.);
        fn two_sum(a: f64, b: f64) -> (f64, f64) {
            let s = a + b;
            let bb = s - a;
            (s, (a - (s - bb)) + (b - bb))
        }
        let mut x: u64 = 0x9e37_79b9_7f4a_7c15;
        let mut next = || {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            (x >> 11) as f64 / (1u64 << 53) as f64
        };
        let mut cases = vec![(-7.334994527003925, 0.5369763141120958, 9.4e-5, 2.9e-5, 0.10955)];
        for _ in 0..100_000 {
            let scale = 10f64.powi((next() * 8.0) as i32 - 2);
            cases.push((
                (next() - 0.5) * scale,
                (next() - 0.5) * scale * 30.0,
                next() * scale * 1e-12,
                next() * scale * 1e-12,
                next() * 0.5,
            ));
        }
        for (m, v, bm, bv, r) in cases {
            for sign in [1.0, -1.0] {
                // what transport_rigid_lengths computes, and its exact residual
                let p = v * r;
                let ep = v.mul_add(r, -p);
                let (mt, et) = two_sum(m, sign * p);
                let transport_err = (et + sign * ep).abs();
                // the exact b_M + r·b_V
                let q = r * bv;
                let eq = r.mul_add(bv, -q);
                let (s, es) = two_sum(bm, q);
                let need = transport_err + (es + eq).abs();
                let got = rigid_moment_bound(bm, bv, m, sign * v, r);
                assert!(mt.is_finite());
                assert!(got - s >= 2.0 * need, "m {m} v {v} bm {bm} bv {bv} r {r}: {got} − {s} < 2·{need}");
            }
        }
    }

    /// ASME B31.3 §320.2: F_a "includes the sustained force due to pressure", so S_a uses
    /// the member force and the pressure force with their signs.
    #[test]
    fn sustained_axial_force_adds_pressure_thrust_with_its_sign() {
        let sec = EdgeSection { a_nom: 0.01, z_nom: 1e-3, a_corr: 0.008, z_corr: 8e-4, thrust_kn: 100.0 };
        let s_a = |n: f64| sec.sustained(n, 0.0, 0.0, 0.0, 1.0, 1.0);
        // Pressure alone: P·A_f / A_p.
        assert!((s_a(0.0) - 100.0 / 0.008 / 1000.0).abs() < 1e-12);
        // Tension adds to the thrust, compression offsets it.
        assert!((s_a(20.0) - 120.0 / 0.008 / 1000.0).abs() < 1e-12);
        assert!((s_a(-20.0) - 80.0 / 0.008 / 1000.0).abs() < 1e-12);
        // A compression larger than the thrust leaves a net compressive F_a.
        assert!((s_a(-150.0) - 50.0 / 0.008 / 1000.0).abs() < 1e-12);
        // A magnitude widened by a bound still bounds every signed force within it.
        for n in [-30.0, -10.0, 0.0, 10.0, 30.0] {
            assert!(s_a(n) <= s_a(f64::abs(n) + 5.0));
        }
    }

    // Regressions for the rounding findings of experimental/formal-verification (Formal 2.0).

    /// A subnormal axial force underflows in `n / A / 1000`: the relative margin alone gave a
    /// bound of 0 for a positive exact stress. The absolute term keeps the bound positive.
    #[test]
    fn formula_bound_survives_underflow() {
        assert_eq!(allowable_lb(f64::from_bits(2)), 0.);
        assert_eq!(allowable_lb(f64::NAN), 0.);
        assert!(crate::b31j::allowable_displacement_range_mpa(1., f64::NAN, 100., 50.).is_nan());
        assert!(ratio_up(0.010309278350515464, (0.003_f64 / 0.291).next_down()) >= 1.);
        let sec = EdgeSection { a_nom: 0.01, z_nom: 1e-3, a_corr: 0.008, z_corr: 8e-4, thrust_kn: 0.0 };
        let n = f64::from_bits(1); // 5e-324 kN
        let raw = sec.sustained(n, 0.0, 0.0, 0.0, 1.0, 1.0);
        assert_eq!(raw * (1.0 + FORMULA_ROUNDING), 0.0, "the old bound");
        let sh = 137.9;
        let ub = ratio_up(formula_ub(raw), sh);
        // Exact ratio n / A / 1000 / S_h < 1e-320, far below the bound.
        assert!(ub >= FORMULA_ABS_MPA / sh);
    }

    /// `x / y` rounds to nearest; `ratio_up` never falls below the exact quotient.
    #[test]
    fn ratio_up_is_an_upper_bound_of_the_exact_quotient() {
        let mut x = 0.123_456_789_f64;
        for k in 0..20_000 {
            let y = 1.0 + (k as f64) * 0.013_7;
            let q = ratio_up(x, y);
            // q·y − x ≥ 0 exactly: the FMA residual of a normal product is exact.
            assert!(q.mul_add(y, -x) >= 0.0, "{x} / {y}");
            x = (x * 7.3).fract() + 1e-3;
        }
        assert_eq!(ratio_up(f64::NAN, 1.0), f64::INFINITY);
        assert_eq!(ratio_up(0.0, 2.0), f64::from_bits(1));
    }

    /// NaN no longer disappears through `f64::max`.
    #[test]
    fn nan_reaches_the_bound_as_infinity() {
        assert!(nan_max(1.0, f64::NAN).is_nan());
        assert!(nan_max(f64::NAN, 1.0).is_nan());
        assert_eq!(nan_max(1.0, 2.0), 2.0);
        assert_eq!(formula_ub(f64::NAN), f64::INFINITY);
        let mut ub = 0.5_f64;
        ub = ub.max(ratio_up(formula_ub(nan_max(1.0, f64::NAN)), 100.0));
        assert_eq!(ub, f64::INFINITY);
    }

    /// A degenerate in-plane direction used to give S_E = NaN, which the ratio and its bound
    /// then dropped. It now gives the bound valid for every unit direction.
    #[test]
    fn degenerate_in_plane_direction_is_bounded_not_nan() {
        let sec = EdgeSection { a_nom: 0.01, z_nom: 1e-3, a_corr: 0.008, z_corr: 8e-4, thrust_kn: 0.0 };
        let sif = |in_plane| ExpansionSifs { i_in: 2.0, i_out: 1.5, i_t: 1.0, i_a: 1.0, in_plane, is_bend: true };
        let d = [1.0, 0.5, 3.0, -4.0];
        let tiny = [f64::from_bits(3), f64::from_bits(2)];
        let upper = sec.expansion([0., 0., 3., 2.], &sif(Some(tiny)), [0.; 4]);
        assert!(upper >= 2.0 * 3f64.hypot(2.));
        let degenerate = sec.expansion(d, &sif(Some([0.0, 0.0])), [0.0; 4]);
        assert!(degenerate.is_finite());
        // Every unit direction gives at most the degenerate value.
        for k in 0..360 {
            let t = (k as f64).to_radians();
            let se = sec.expansion(d, &sif(Some([t.cos(), t.sin()])), [0.0; 4]);
            assert!(se <= degenerate * (1.0 + 1e-14), "angle {k}: {se} > {degenerate}");
        }
        assert!(sec.expansion(d, &sif(Some([f64::NAN, 1.0])), [0.0; 4]).is_finite());
    }
}
