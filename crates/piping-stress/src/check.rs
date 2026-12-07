//! Solver execution (linear 3D with optional interval certification, or 3D
//! nonlinear contact with OPE -> held-SUS sequencing) and ASME B31.3 stress
//! and support-reaction post-processing.

use std::collections::{BTreeMap, HashMap};
use std::f64::consts::PI;

use dedaliano_engine::certify::{certify_linear_3d, Certificate};
use dedaliano_engine::solver::contact::{
    solve_contact_3d, ContactInput3D, ContactState, GapStateEntry,
};
use dedaliano_engine::solver::linear::solve_3d;
use dedaliano_engine::types::{AnalysisResults3D, ElementForces3D, Reaction3D};
use piping_ir::{EdgeId, NodeId, OperatingCondition, PipingNetwork};

use crate::b31j::{cycle_factor_f, pressure_design_thickness_m};
use crate::compiler::{compile_network, CompiledElementMeta};
use crate::{
    EdgeStressResult, StressCertificate, StressOptions, StressResult, SupportReactionResult,
};

pub(crate) fn solve_and_check_condition(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    opts: &StressOptions,
) -> Result<StressResult, String> {
    let compiled = compile_network(net, cond, opts)?;
    let mut warnings = compiled.warnings.clone();

    let (sus_results, ope_results, converged, certificate) = if compiled.use_nonlinear_contact {
        solve_nonlinear_cases(&compiled.sus_input, &compiled.ope_input, &compiled.gap_elements, &mut warnings)?
    } else {
        solve_linear_cases(&compiled.sus_input, &compiled.ope_input, opts.certify_linear)?
    };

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

    let mut elems_by_edge: HashMap<EdgeId, Vec<&CompiledElementMeta>> = HashMap::new();
    for em in &compiled.elements {
        elems_by_edge.entry(em.edge_id).or_default().push(em);
    }

    let f_cycle = cycle_factor_f(cond.cycles);
    let mut edge_results = Vec::with_capacity(compiled.edges.len());
    let mut max_sl_ratio = 0.0_f64;
    let mut max_se_ratio = 0.0_f64;

    for edge_meta in &compiled.edges {
        let mat = net
            .materials
            .get(&edge_meta.material_key)
            .ok_or_else(|| format!("Missing material '{}'", edge_meta.material_key))?;
        let sc = mat.allowable_mpa(net.install_temperature_c);
        let sh = mat.allowable_mpa(cond.temperature_c);

        let od = edge_meta.dims.od_m;
        let t_nom = edge_meta.dims.wall_m;
        let a_nom = edge_meta.dims.area_metal_m2;
        let z_nom = edge_meta.dims.section_modulus_m3;

        let t_corr = t_nom - opts.corrosion_allowance_m.max(0.0);
        if !(t_corr > 1e-6 && 2.0 * t_corr < od) {
            return Err(format!(
                "Edge {}: corrosion allowance ({:.4} m) exceeds usable wall thickness ({:.4} m)",
                edge_meta.edge_id, opts.corrosion_allowance_m, t_nom
            ));
        }
        let id_corr = od - 2.0 * t_corr;
        let a_corr = 0.25 * PI * (od * od - id_corr * id_corr);
        let a_bore_corr = 0.25 * PI * id_corr * id_corr;
        let z_corr = (PI / 32.0) * (od.powi(4) - id_corr.powi(4)) / od;

        let t_req = pressure_design_thickness_m(
            cond.pressure_pa,
            od,
            sh,
            opts.quality_factor_e,
            opts.weld_factor_w,
            opts.y_coeff,
            opts.corrosion_allowance_m,
            opts.mill_tolerance,
        );
        let pressure_thickness_ok = t_nom >= t_req;

        // Pressure axial end thrust P * A_bore in kN.
        let thrust_kn = (cond.pressure_pa.max(0.0) * 1e-3) * a_bore_corr;

        let mut best_sl = 0.0_f64;
        let mut best_sl_ratio = 0.0_f64;
        let mut best_se = 0.0_f64;
        let mut best_sa = f_cycle * (1.25 * sc + 0.25 * sh + sh);
        let mut best_se_ratio = 0.0_f64;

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

            let i_max = em.i_in.max(em.i_out);
            let i_sus = (0.75 * i_max).max(1.0);

            let ends = [
                (
                    (fs.n_start, fs.mx_start, fs.my_start, fs.mz_start),
                    (fo.n_start, fo.mx_start, fo.my_start, fo.mz_start),
                ),
                (
                    (fs.n_end, fs.mx_end, fs.my_end, fs.mz_end),
                    (fo.n_end, fo.mx_end, fo.my_end, fo.mz_end),
                ),
            ];

            for ((n_s, mt_s, my_s, mz_s), (n_o, mt_o, my_o, mz_o)) in ends {
                // Sustained longitudinal stress SL (ASME B31.3 para. 302.3.5 / 320.2).
                let s_a_sus = (n_s.abs() + thrust_kn) / a_corr / 1000.0;
                let s_b_sus = (i_sus * my_s.hypot(mz_s)) / z_corr / 1000.0;
                let s_t_sus = mt_s.abs() / (2.0 * z_corr) / 1000.0;
                let sl = (s_a_sus + s_b_sus).hypot(2.0 * s_t_sus);
                let sl_r = if sh > 0.0 { sl / sh } else { f64::INFINITY };

                // Expansion stress range SE from (OPE - SUS) using nominal section & B31J SIFs.
                let dn = n_o - n_s;
                let dmt = mt_o - mt_s;
                let dmy = my_o - my_s;
                let dmz = mz_o - mz_s;

                let s_a_exp = dn.abs() / a_nom / 1000.0;
                let s_b_exp = (i_max * dmy.hypot(dmz)) / z_nom / 1000.0;
                let s_t_exp = dmt.abs() / (2.0 * z_nom) / 1000.0;
                let se = (s_a_exp + s_b_exp).hypot(2.0 * s_t_exp);

                // Liberal allowable stress range SA per ASME B31.3 eq. (1b).
                let sa = f_cycle * (1.25 * sc + 0.25 * sh + (sh - sl).max(0.0));
                let se_r = if sa > 0.0 { se / sa } else { f64::INFINITY };

                if sl_r >= best_sl_ratio {
                    best_sl = sl;
                    best_sl_ratio = sl_r;
                }
                if se_r >= best_se_ratio {
                    best_se = se;
                    best_sa = sa;
                    best_se_ratio = se_r;
                }
            }
        }

        let governing_ratio = best_sl_ratio.max(best_se_ratio);
        max_sl_ratio = max_sl_ratio.max(best_sl_ratio);
        max_se_ratio = max_se_ratio.max(best_se_ratio);

        edge_results.push(EdgeStressResult {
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
            governing_ratio,
        });
    }

    // Aggregate support reactions mapped to original pipe nodes, scaling thermal range by Em / Ea.
    let sus_rxn_map = aggregate_reactions(&sus_results.reactions, &compiled.ground_to_pipe);
    let ope_rxn_map = aggregate_reactions(&ope_results.reactions, &compiled.ground_to_pipe);

    let mut reactions = Vec::with_capacity(compiled.node_modulus_ratio.len());
    for (&node_id, &ratio) in &compiled.node_modulus_ratio {
        let (sus_f, sus_m) = sus_rxn_map
            .get(&node_id)
            .copied()
            .unwrap_or(([0.0; 3], [0.0; 3]));
        let (ope_raw_f, ope_raw_m) = ope_rxn_map
            .get(&node_id)
            .copied()
            .unwrap_or(([0.0; 3], [0.0; 3]));

        // ASME B31.3 §319.5.1: scale thermal displacement reaction range (OPE - SUS) by Em / Ea.
        let ope_f = [
            sus_f[0] + ratio * (ope_raw_f[0] - sus_f[0]),
            sus_f[1] + ratio * (ope_raw_f[1] - sus_f[1]),
            sus_f[2] + ratio * (ope_raw_f[2] - sus_f[2]),
        ];
        let ope_m = [
            sus_m[0] + ratio * (ope_raw_m[0] - sus_m[0]),
            sus_m[1] + ratio * (ope_raw_m[1] - sus_m[1]),
            sus_m[2] + ratio * (ope_raw_m[2] - sus_m[2]),
        ];

        reactions.push(SupportReactionResult {
            node_id,
            sus_force_kn: sus_f,
            sus_moment_knm: sus_m,
            ope_force_kn: ope_f,
            ope_moment_knm: ope_m,
            reaction_modulus_ratio: ratio,
        });
    }

    let max_displacement_m = ope_results
        .displacements
        .iter()
        .map(|d| (d.ux * d.ux + d.uy * d.uy + d.uz * d.uz).sqrt())
        .fold(0.0_f64, f64::max);

    let max_ratio = max_sl_ratio.max(max_se_ratio);
    let passed = converged
        && max_ratio <= 1.0
        && edge_results.iter().all(|e| e.pressure_thickness_ok);

    Ok(StressResult {
        converged,
        passed,
        max_sl_ratio,
        max_se_ratio,
        max_ratio,
        max_displacement_m,
        edges: edge_results,
        reactions,
        used_nonlinear_contact: compiled.use_nonlinear_contact,
        certificate,
        warnings,
    })
}

fn solve_linear_cases(
    sus_input: &dedaliano_engine::types::SolverInput3D,
    ope_input: &dedaliano_engine::types::SolverInput3D,
    certify_linear: bool,
) -> Result<(AnalysisResults3D, AnalysisResults3D, bool, StressCertificate), String> {
    let sus_results = solve_3d(sus_input)?;
    if certify_linear {
        let (ope_results, cert) = certify_linear_3d(ope_input)?;
        let certificate = match cert {
            Certificate::Certified {
                abs_bound,
                rel_bound,
                sigma,
                residual_norm,
            } => StressCertificate {
                linear_certified: true,
                abs_disp_bound_m: Some(abs_bound),
                rel_disp_bound: rel_bound.is_finite().then_some(rel_bound),
                note: format!(
                    "Certified linear 3D operating solve (sigma={sigma:.3e}, residual={residual_norm:.3e})"
                ),
            },
            Certificate::Uncertified { reason } => StressCertificate {
                linear_certified: false,
                abs_disp_bound_m: None,
                rel_disp_bound: None,
                note: format!("Uncertified: {reason}"),
            },
        };
        Ok((sus_results, ope_results, true, certificate))
    } else {
        let ope_results = solve_3d(ope_input)?;
        let certificate = StressCertificate {
            linear_certified: false,
            abs_disp_bound_m: None,
            rel_disp_bound: None,
            note: "Linear certification disabled by options".into(),
        };
        Ok((sus_results, ope_results, true, certificate))
    }
}

fn solve_nonlinear_cases(
    sus_input: &dedaliano_engine::types::SolverInput3D,
    ope_input: &dedaliano_engine::types::SolverInput3D,
    gap_elements: &[dedaliano_engine::solver::contact::GapElement],
    warnings: &mut Vec<String>,
) -> Result<(AnalysisResults3D, AnalysisResults3D, bool, StressCertificate), String> {
    // Seed vertical bearing gaps closed initially so rest-supported lines are stable at iter 0;
    // freeze_state is false so lift-off gaps still open freely during OPE iteration.
    let initial_vertical_closed = ContactState {
        elements: Vec::new(),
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
    };

    let ope_in = ContactInput3D {
        solver: ope_input.clone(),
        element_behaviors: HashMap::new(),
        gap_elements: gap_elements.to_vec(),
        uplift_supports: Vec::new(),
        max_iter: Some(60),
        tolerance: Some(1e-7),
        augmented_lagrangian: None,
        max_flips: Some(6),
        damping_coefficient: None,
        al_max_iter: None,
        initial_state: Some(initial_vertical_closed.clone()),
        freeze_state: false,
        settle_gaps: Vec::new(),
        settle_elements: Vec::new(),
    };
    let ope_contact = solve_contact_3d(&ope_in)?;
    push_contact_diagnostics("OPE", &ope_contact.diagnostics, warnings);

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
        element_behaviors: HashMap::new(),
        gap_elements: gap_elements.to_vec(),
        uplift_supports: Vec::new(),
        max_iter: Some(60),
        tolerance: Some(1e-7),
        augmented_lagrangian: None,
        max_flips: Some(6),
        damping_coefficient: None,
        al_max_iter: None,
        initial_state: Some(if can_hold_from_ope {
            ope_contact.state.clone()
        } else {
            initial_vertical_closed
        }),
        freeze_state: can_hold_from_ope,
        settle_gaps,
        settle_elements: Vec::new(),
    };
    let sus_contact = solve_contact_3d(&sus_in)?;
    push_contact_diagnostics("SUS", &sus_contact.diagnostics, warnings);

    let converged = ope_contact.converged && sus_contact.converged;
    let certificate = StressCertificate {
        linear_certified: false,
        abs_disp_bound_m: None,
        rel_disp_bound: None,
        note: "Nonlinear contact solve (interval linear certificate not applicable)".into(),
    };
    Ok((sus_contact.results, ope_contact.results, converged, certificate))
}

fn push_contact_diagnostics(label: &str, diags: &[String], warnings: &mut Vec<String>) {
    for d in diags {
        if d == "No contact oscillations detected." {
            continue;
        }
        warnings.push(format!("{label}: {d}"));
    }
}

fn aggregate_reactions(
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
