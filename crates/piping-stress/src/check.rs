//! Solver execution (linear 3D with optional interval certification, or 3D
//! nonlinear contact with OPE -> held-SUS sequencing and optional friction envelope)
//! and ASME B31.3 stress, support-reaction, cold-spring, and API 610 post-processing.

use std::collections::{BTreeMap, HashMap};
use std::f64::consts::PI;

use dedaliano_engine::certify::forces::{force_bounds_3d, ForceBound3D};
use dedaliano_engine::certify::{certify_linear_3d, Certificate};
use dedaliano_engine::element::compute_local_axes_3d;
use crate::support_contact::{
    ContactCertificate,
    solve_contact_3d, ContactInput3D, ContactState, GapElement, GapStateEntry,
};
use dedaliano_engine::solver::linear::solve_3d;
use dedaliano_engine::types::{AnalysisResults3D, ElementForces3D, Reaction3D};
use piping_ir::{EdgeId, EdgeKind, NodeId, OperatingCondition, PipingNetwork, SupportKind, Vec3};

use crate::api610::{check_api610, Api610NozzleInput, Api610PumpCheckResult, Load6};
use crate::b31j::{cycle_factor_f, pressure_design_thickness_m};
use crate::compiler::{
    compile_network, CompiledElementMeta, CompiledModel, RIGID_STIFFNESS_FACTOR,
};
use crate::{
    EdgeStressResult, StressCertificate, StressOptions, StressResult, SupportReactionResult,
};

pub(crate) fn solve_and_check_condition(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    opts: &StressOptions,
) -> Result<StressResult, String> {
    let compiled = compile_network(net, cond, opts)?;

    let has_friction = compiled.use_nonlinear_contact
        && compiled
            .gap_elements
            .iter()
            .any(|g| g.friction_coefficient.is_some_and(|mu| mu > 0.0));

    if opts.friction_envelope && has_friction {
        let mut fric_warnings = compiled.warnings.clone();
        let (sus_f, ope_f, conv_f, cert_f, bounds_f) = solve_nonlinear_cases(
            &compiled.sus_input,
            &compiled.ope_input,
            &compiled.gap_elements,
            &mut fric_warnings,
            opts.certify_linear,
        )?;
        let res_fric = evaluate_compiled_results(
            net,
            cond,
            opts,
            &compiled,
            &sus_f,
            &ope_f,
            conv_f,
            cert_f,
            fric_warnings,
            bounds_f.as_ref(),
        )?;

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
        let mut zero_warnings = Vec::new();
        let (sus_z, ope_z, conv_z, cert_z, bounds_z) = solve_nonlinear_cases(
            &compiled.sus_input,
            &compiled.ope_input,
            &zero_gaps,
            &mut zero_warnings,
            opts.certify_linear,
        )?;
        let res_zero = evaluate_compiled_results(
            net,
            cond,
            opts,
            &compiled,
            &sus_z,
            &ope_z,
            conv_z,
            cert_z,
            zero_warnings,
            bounds_z.as_ref(),
        )?;

        return Ok(envelope_stress_results(res_fric, res_zero));
    }

    let mut warnings = compiled.warnings.clone();
    let (sus_results, ope_results, converged, certificate, bounds) = if compiled.use_nonlinear_contact {
        solve_nonlinear_cases(
            &compiled.sus_input,
            &compiled.ope_input,
            &compiled.gap_elements,
            &mut warnings,
            opts.certify_linear,
        )?
    } else {
        solve_linear_cases(&compiled.sus_input, &compiled.ope_input, opts.certify_linear)?
    };

    evaluate_compiled_results(
        net,
        cond,
        opts,
        &compiled,
        &sus_results,
        &ope_results,
        converged,
        certificate,
        warnings,
        bounds.as_ref(),
    )
}

#[allow(clippy::too_many_arguments)]
fn evaluate_compiled_results(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    opts: &StressOptions,
    compiled: &CompiledModel,
    sus_results: &AnalysisResults3D,
    ope_results: &AnalysisResults3D,
    converged: bool,
    mut certificate: StressCertificate,
    mut warnings: Vec<String>,
    bounds: Option<&ForceBounds>,
) -> Result<StressResult, String> {
    let widened = bounds.map(|b| widen_for_recovery(b, compiled, sus_results, ope_results));
    let bounds = widened.as_ref();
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
        let sh = mat.allowable_mpa(edge_meta.temperature_c);
        // Table A-1M only gives allowables between the grade's limits; past them the
        // interpolation clamps, so the ratio would be computed against a value the code
        // does not grant.
        let temperature_within_limits = match mat.temperature_limits_c() {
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
                            "Edge {}: {label} metal temperature {t:.1} °C is below the {t_min:.0} °C minimum of Table A-1M for this material; ASME B31.3 §323.2.2 (impact testing) must be assessed.",
                            edge_meta.edge_id
                        ));
                    }
                }
                ok
            }
        };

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
        let a_nom = edge_meta.dims.area_metal_m2 * casing_factor;
        let z_nom = edge_meta.dims.section_modulus_m3 * casing_factor;

        let t_corr = t_nom - opts.corrosion_allowance_m.max(0.0);
        if !(t_corr > 1e-6 && 2.0 * t_corr < od) {
            return Err(format!(
                "Edge {}: corrosion allowance ({:.4} m) exceeds usable wall thickness ({:.4} m)",
                edge_meta.edge_id, opts.corrosion_allowance_m, t_nom
            ));
        }
        let id_corr = od - 2.0 * t_corr;
        let a_corr = 0.25 * PI * (od * od - id_corr * id_corr) * casing_factor;
        let a_bore_corr = 0.25 * PI * id_corr * id_corr;
        let z_corr = (PI / 32.0) * (od.powi(4) - id_corr.powi(4)) / od * casing_factor;

        let t_req = pressure_design_thickness_m(
            edge_meta.pressure_pa,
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
        let thrust_kn = (edge_meta.pressure_pa.max(0.0) * 1e-3) * a_bore_corr;

        let mut best_sl = 0.0_f64;
        let mut best_sl_ratio = 0.0_f64;
        let mut best_se = 0.0_f64;
        let mut best_sa = f_cycle * (1.25 * sc + 0.25 * sh + sh);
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

            let ends = [
                (
                    (fs.n_start, fs.mx_start, fs.my_start, fs.mz_start),
                    (fo.n_start, fo.mx_start, fo.my_start, fo.mz_start),
                    (em.i_in_start, em.i_out_start, em.i_t_start),
                ),
                (
                    (fs.n_end, fs.mx_end, fs.my_end, fs.mz_end),
                    (fo.n_end, fo.mx_end, fo.my_end, fo.mz_end),
                    (em.i_in_end, em.i_out_end, em.i_t_end),
                ),
            ];

            let element_bounds = bounds.and_then(|b| {
                Some((b.sus.get(&em.solver_element_id)?, b.ope.get(&em.solver_element_id)?))
            });
            if bounds.is_some() && element_bounds.is_none() {
                // A member without a bound leaves the edge without a certified ratio.
                ratio_upper_bound = None;
            }

            for ((n_s, mt_s, my_s, mz_s), (n_o, mt_o, my_o, mz_o), (i_in_e, i_out_e, i_t_e)) in ends
            {
                let i_max = i_in_e.max(i_out_e);
                let i_sus = (0.75 * i_max).max(1.0);
                let i_t_sus = (0.75 * i_t_e).max(1.0);

                // Sustained longitudinal stress SL (ASME B31.3 para. 302.3.5 / 320.2).
                let s_a_sus = (n_s.abs() + thrust_kn) / a_corr / 1000.0;
                let s_b_sus = (i_sus * my_s.hypot(mz_s)) / z_corr / 1000.0;
                let s_t_sus = (i_t_sus * mt_s.abs()) / (2.0 * z_corr) / 1000.0;
                let sl = (s_a_sus + s_b_sus).hypot(2.0 * s_t_sus);
                let sl_r = if sh > 0.0 { sl / sh } else { f64::INFINITY };

                // Expansion stress range SE from (OPE - SUS) using nominal section & B31J SIFs.
                // Per ASME B31.3 §319.5.1, cold spring C does NOT reduce SE.
                let dn = n_o - n_s;
                let dmt = mt_o - mt_s;
                let dmy = my_o - my_s;
                let dmz = mz_o - mz_s;

                let s_a_exp = dn.abs() / a_nom / 1000.0;
                let s_b_exp = (i_max * dmy.hypot(dmz)) / z_nom / 1000.0;
                let s_t_exp = (i_t_e * dmt.abs()) / (2.0 * z_nom) / 1000.0;
                let se = (s_a_exp + s_b_exp).hypot(2.0 * s_t_exp);

                // Liberal allowable stress range SA per ASME B31.3 eq. (1b).
                let sa = f_cycle * (1.25 * sc + 0.25 * sh + (sh - sl).max(0.0));
                let se_r = if sa > 0.0 { se / sa } else { f64::INFINITY };

                // Certified ratio: the same formulas with every force magnitude widened by its
                // bound. SL and SE grow with each magnitude and SA shrinks as SL grows, so this
                // bounds the ratio at the exact solution from above.
                if let (Some(ub), Some((bs, bo))) = (ratio_upper_bound.as_mut(), element_bounds) {
                    let w = |v: f64, b: f64| v.abs() + b;
                    let s_a = (w(n_s, bs.n) + thrust_kn) / a_corr / 1000.0;
                    let s_b = (i_sus * w(my_s, bs.my).hypot(w(mz_s, bs.mz))) / z_corr / 1000.0;
                    let s_t = (i_t_sus * w(mt_s, bs.t)) / (2.0 * z_corr) / 1000.0;
                    let sl_ub = (s_a + s_b).hypot(2.0 * s_t) * (1.0 + FORMULA_ROUNDING);
                    let e_a = w(dn, bs.n + bo.n) / a_nom / 1000.0;
                    let e_b = (i_max * w(dmy, bs.my + bo.my).hypot(w(dmz, bs.mz + bo.mz))) / z_nom / 1000.0;
                    let e_t = (i_t_e * w(dmt, bs.t + bo.t)) / (2.0 * z_nom) / 1000.0;
                    let se_ub = (e_a + e_b).hypot(2.0 * e_t) * (1.0 + FORMULA_ROUNDING);
                    let sa_lb = f_cycle * (1.25 * sc + 0.25 * sh + (sh - sl_ub).max(0.0))
                        * (1.0 - FORMULA_ROUNDING);
                    let sl_r_ub = if sh > 0.0 { sl_ub / sh } else { f64::INFINITY };
                    let se_r_ub = if sa_lb > 0.0 { se_ub / sa_lb } else { f64::INFINITY };
                    *ub = ub.max(sl_r_ub).max(se_r_ub);
                }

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
            temperature_within_limits,
            governing_ratio_upper_bound: ratio_upper_bound.map(|ub| ub.max(governing_ratio)),
        });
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
    compiled.add_spring_preloads(&mut ope_rxn_map);
    let cold_spring = opts.cold_spring_fraction.clamp(0.0, 1.0);
    let hot_cs_scale = 1.0 - (2.0 / 3.0) * cold_spring;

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

        let hot_factor = hot_cs_scale * ratio;
        let ope_f = [
            sus_f[0] + hot_factor * (ope_raw_f[0] - sus_f[0]),
            sus_f[1] + hot_factor * (ope_raw_f[1] - sus_f[1]),
            sus_f[2] + hot_factor * (ope_raw_f[2] - sus_f[2]),
        ];
        let ope_m = [
            sus_m[0] + hot_factor * (ope_raw_m[0] - sus_m[0]),
            sus_m[1] + hot_factor * (ope_raw_m[1] - sus_m[1]),
            sus_m[2] + hot_factor * (ope_raw_m[2] - sus_m[2]),
        ];
        let (cold_force_kn, cold_moment_knm) = if cold_spring > 0.0 {
            (
                Some([
                    sus_f[0] - cold_spring * (ope_raw_f[0] - sus_f[0]),
                    sus_f[1] - cold_spring * (ope_raw_f[1] - sus_f[1]),
                    sus_f[2] - cold_spring * (ope_raw_f[2] - sus_f[2]),
                ]),
                Some([
                    sus_m[0] - cold_spring * (ope_raw_m[0] - sus_m[0]),
                    sus_m[1] - cold_spring * (ope_raw_m[1] - sus_m[1]),
                    sus_m[2] - cold_spring * (ope_raw_m[2] - sus_m[2]),
                ]),
            )
        } else {
            (None, None)
        };

        reactions.push(SupportReactionResult {
            node_id,
            sus_force_kn: sus_f,
            sus_moment_knm: sus_m,
            ope_force_kn: ope_f,
            ope_moment_knm: ope_m,
            reaction_modulus_ratio: ratio,
            cold_force_kn,
            cold_moment_knm,
        });
    }

    // Automatic API 610 Table 5 / Annex F pump nozzle checks.
    let mut pump_checks = if opts.auto_check_api610 {
        evaluate_pump_api610_checks(
            net,
            compiled,
            &elems_by_edge,
            &sus_ef,
            &ope_ef,
            &reactions,
            hot_cs_scale,
            &mut warnings,
        )
    } else {
        Vec::new()
    };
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
            net, cond, opts, p, compiled, &elems_by_edge, &sus_ef, &ope_ef,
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
            .all(|e| e.pressure_thickness_ok && e.temperature_within_limits)
        && pumps_ok;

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
        pump_checks,
        detected_tees: compiled.detected_tees,
        friction_enveloped: false,
        pipeline,
    })
}

#[allow(clippy::too_many_arguments)]
fn evaluate_pump_api610_checks(
    net: &PipingNetwork,
    compiled: &CompiledModel,
    elems_by_edge: &HashMap<EdgeId, Vec<&CompiledElementMeta>>,
    sus_ef: &HashMap<usize, &ElementForces3D>,
    ope_ef: &HashMap<usize, &ElementForces3D>,
    reactions: &[SupportReactionResult],
    hot_cs_scale: f64,
    warnings: &mut Vec<String>,
) -> Vec<Api610PumpCheckResult> {
    let rxn_by_node: HashMap<NodeId, &SupportReactionResult> =
        reactions.iter().map(|r| (r.node_id, r)).collect();
    let edge_meta_by_id: HashMap<EdgeId, &crate::compiler::CompiledEdgeMeta> =
        compiled.edges.iter().map(|e| (e.edge_id, e)).collect();

    let mut checks = Vec::new();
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
        let pump_fs = pump_em.and_then(|em| sus_ef.get(&em.solver_element_id).copied());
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
                .map_or(hot_factor, |ratio| hot_cs_scale * ratio);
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

        let mut res = check_api610(pump_label, centre, shaft, &[suction, discharge]);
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
    checks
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

/// Per edge, the pipeline result with the higher governing ratio.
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
            if eb.governing_ratio > ea.governing_ratio {
                *ea = eb.clone();
            }
        }
    }
    a.max_ratio = a.edges.iter().map(|e| e.governing_ratio).fold(0.0, f64::max);
    a.passed = !a.edges.is_empty() && a.edges.iter().all(|e| e.passed);
    for w in b.warnings {
        if !a.warnings.contains(&w) {
            a.warnings.push(w);
        }
    }
    Some(a)
}

fn envelope_stress_results(a: StressResult, b: StressResult) -> StressResult {
    let b_edges: HashMap<EdgeId, &EdgeStressResult> =
        b.edges.iter().map(|e| (e.edge_id, e)).collect();
    let mut edges = Vec::with_capacity(a.edges.len());
    let mut max_sl_ratio = 0.0_f64;
    let mut max_se_ratio = 0.0_f64;

    for ea in &a.edges {
        let merged = if let Some(eb) = b_edges.get(&ea.edge_id) {
            let (sl_mpa, sl_ratio) = if eb.sl_ratio > ea.sl_ratio {
                (eb.sl_mpa, eb.sl_ratio)
            } else {
                (ea.sl_mpa, ea.sl_ratio)
            };
            let (se_mpa, sa_mpa, se_ratio) = if eb.se_ratio > ea.se_ratio {
                (eb.se_mpa, eb.sa_mpa, eb.se_ratio)
            } else {
                (ea.se_mpa, ea.sa_mpa, ea.se_ratio)
            };
            EdgeStressResult {
                edge_id: ea.edge_id,
                sl_mpa,
                sh_mpa: ea.sh_mpa.min(eb.sh_mpa),
                sl_ratio,
                se_mpa,
                sa_mpa,
                se_ratio,
                pressure_thickness_ok: ea.pressure_thickness_ok && eb.pressure_thickness_ok,
                flexibility_factor_k: ea.flexibility_factor_k.max(eb.flexibility_factor_k),
                sif_in_plane: ea.sif_in_plane.max(eb.sif_in_plane),
                sif_out_plane: ea.sif_out_plane.max(eb.sif_out_plane),
                governing_ratio: sl_ratio.max(se_ratio),
                temperature_within_limits: ea.temperature_within_limits
                    && eb.temperature_within_limits,
                governing_ratio_upper_bound: ea
                    .governing_ratio_upper_bound
                    .zip(eb.governing_ratio_upper_bound)
                    .map(|(x, y)| x.max(y)),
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
            reactions.push(SupportReactionResult {
                node_id: ra.node_id,
                sus_force_kn: envelope_vec3(ra.sus_force_kn, rb.sus_force_kn),
                sus_moment_knm: envelope_vec3(ra.sus_moment_knm, rb.sus_moment_knm),
                ope_force_kn: envelope_vec3(ra.ope_force_kn, rb.ope_force_kn),
                ope_moment_knm: envelope_vec3(ra.ope_moment_knm, rb.ope_moment_knm),
                reaction_modulus_ratio: ra.reaction_modulus_ratio,
                cold_force_kn,
                cold_moment_knm,
            });
        } else {
            reactions.push(ra.clone());
        }
    }

    let mut pump_checks = Vec::with_capacity(a.pump_checks.len());
    for (idx, pa) in a.pump_checks.iter().enumerate() {
        if let Some(pb) = b.pump_checks.get(idx) {
            let b_worse = match (pa.ratio, pb.ratio) {
                (Some(ra), Some(rb)) => rb > ra,
                (None, Some(_)) => true,
                _ => pb.passed == Some(false) && pa.passed != Some(false),
            };
            pump_checks.push(if b_worse { pb.clone() } else { pa.clone() });
        } else {
            pump_checks.push(pa.clone());
        }
    }

    let mut warnings = a.warnings;
    for w in b.warnings {
        if !warnings.contains(&w) {
            warnings.push(w);
        }
    }

    let converged = a.converged && b.converged;
    let max_ratio = max_sl_ratio.max(max_se_ratio);
    let passed = converged
        && max_ratio <= 1.0
        && edges
            .iter()
            .all(|e| e.pressure_thickness_ok && e.temperature_within_limits)
        && pump_checks.iter().all(|p| p.passed == Some(true));

    StressResult {
        converged,
        passed,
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
        pump_checks,
        detected_tees: a.detected_tees.max(b.detected_tees),
        friction_enveloped: true,
        pipeline: envelope_pipeline(a.pipeline, b.pipeline),
    }
}

fn solve_linear_cases(
    sus_input: &dedaliano_engine::types::SolverInput3D,
    ope_input: &dedaliano_engine::types::SolverInput3D,
    certify_linear: bool,
) -> Result<LinearCases, String> {
    if !certify_linear {
        let sus_results = solve_3d(sus_input)?;
        let ope_results = solve_3d(ope_input)?;
        let certificate = StressCertificate {
            linear_certified: false,
            abs_disp_bound_m: None,
            rel_disp_bound: None,
            note: "Linear certification disabled by options".into(),
            max_ratio_upper_bound: None,
        };
        return Ok((sus_results, ope_results, true, certificate, None));
    }
    let (sus_results, sus_cert) = certify_linear_3d(sus_input)?;
    let (ope_results, ope_cert) = certify_linear_3d(ope_input)?;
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
    Ok((sus_results, ope_results, true, certificate, bounds))
}

type LinearCases = (
    AnalysisResults3D,
    AnalysisResults3D,
    bool,
    StressCertificate,
    Option<ForceBounds>,
);

/// Certified bounds on |force(u*) - force(u~)| of every member, per load case, by element id.
struct ForceBounds {
    sus: HashMap<usize, ForceBound3D>,
    ope: HashMap<usize, ForceBound3D>,
}

fn by_element(bounds: Vec<ForceBound3D>) -> HashMap<usize, ForceBound3D> {
    bounds.into_iter().map(|b| (b.element_id, b)).collect()
}

/// Relative widening that covers the rounding of the few floating-point operations of the
/// code-check formulas themselves (the force bounds cover the solver error only).
const FORMULA_ROUNDING: f64 = 1e-12;

/// Rounding of the member force recovery `f = k·T·u − fef` in f64, which the engine's force
/// bounds exclude. A dot product of length n has error ≤ γₙ·Σ|kᵢⱼ||uⱼ| ≤ γₙ·‖kᵢ‖₂·‖u‖₂
/// (γₙ ≈ n·ε); with the 3×3 transforms, the fixed-end forces and the final subtraction the
/// total stays below ~25·ε·(‖kᵢ‖₂·‖uₑ‖₂ + |f|). 64·ε leaves margin. This is the term that
/// matters when large end displacements cancel (e.g. a rigid translation with a tiny
/// stretch): the relative `FORMULA_ROUNDING` cannot recover digits already lost.
const RECOVERY_ROUNDING: f64 = 64.0 * f64::EPSILON;

/// Adds the force-recovery rounding to every member force bound: `γ·(‖row(k)‖₂·‖uₑ‖₂ + |f|)`
/// per component, with `‖row(k)‖₂` from the engine's own bound at unit displacement error.
fn widen_for_recovery(
    bounds: &ForceBounds,
    compiled: &CompiledModel,
    sus: &AnalysisResults3D,
    ope: &AnalysisResults3D,
) -> ForceBounds {
    let widen = |input: &dedaliano_engine::types::SolverInput3D,
                 res: &AnalysisResults3D,
                 b: &HashMap<usize, ForceBound3D>|
     -> HashMap<usize, ForceBound3D> {
        let unit = by_element(force_bounds_3d(input, 1.0));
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
                    return (id, w);
                };
                let ue = nodes.get(&id).map_or(f64::INFINITY, |(i, j)| {
                    let sq = |n: &usize| disp.get(n).map_or(f64::INFINITY, |d| d.iter().map(|x| x * x).sum::<f64>());
                    (sq(i) + sq(j)).sqrt()
                });
                let g = |unit_row: f64, a: f64, b: f64| RECOVERY_ROUNDING * (unit_row * ue + a.abs().max(b.abs()));
                w.n += g(u1.n, f.n_start, f.n_end);
                w.vy += g(u1.vy, f.vy_start, f.vy_end);
                w.vz += g(u1.vz, f.vz_start, f.vz_end);
                w.t += g(u1.t, f.mx_start, f.mx_end);
                w.my += g(u1.my, f.my_start, f.my_end);
                w.mz += g(u1.mz, f.mz_start, f.mz_end);
                (id, w)
            })
            .collect()
    };
    ForceBounds {
        sus: widen(&compiled.sus_input, sus, &bounds.sus),
        ope: widen(&compiled.ope_input, ope, &bounds.ope),
    }
}

fn solve_nonlinear_cases(
    sus_input: &dedaliano_engine::types::SolverInput3D,
    ope_input: &dedaliano_engine::types::SolverInput3D,
    gap_elements: &[GapElement],
    warnings: &mut Vec<String>,
    certify: bool,
) -> Result<LinearCases, String> {
    // Seed vertical bearing gaps closed initially so rest-supported lines are stable at iter 0;
    // freeze_state is false so lift-off gaps still open freely during OPE iteration.
    let initial_vertical_closed = ContactState {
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
        gap_elements: gap_elements.to_vec(),
        max_iter: Some(60),
        tolerance: Some(1e-7),
        max_flips: Some(6),
        initial_state: Some(initial_vertical_closed.clone()),
        freeze_state: false,
        settle_gaps: Vec::new(),
        certify,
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
        gap_elements: gap_elements.to_vec(),
        max_iter: Some(60),
        tolerance: Some(1e-7),
        max_flips: Some(6),
        initial_state: Some(if can_hold_from_ope {
            ope_contact.state.clone()
        } else {
            initial_vertical_closed
        }),
        freeze_state: can_hold_from_ope,
        settle_gaps,
        certify,
    };
    let sus_contact = solve_contact_3d(&sus_in)?;
    push_contact_diagnostics("SUS", &sus_contact.diagnostics, warnings);

    let converged = ope_contact.converged && sus_contact.converged;
    let (certificate, bounds) =
        contact_stress_certificate(ope_contact.certificate.as_ref(), sus_contact.certificate.as_ref());
    Ok((sus_contact.results, ope_contact.results, converged, certificate, bounds))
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
            "Final contact state linear systems certified (OPE {ob:.1e} m, SUS {sb:.1e} m), but the support state of gap(s) {gaps:?} is within the error bound of switching, so the state is not confirmed"
        ));
        cert.abs_disp_bound_m = Some(ob.max(sb));
        return (cert, None);
    }
    let held = ope.held_gaps + sus.held_gaps;
    let held_note = if held > 0 {
        format!("; {held} gap(s) held from the operating state are not checked (see any Held state warnings)")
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
                "Certified final contact state: OPE and SUS linear systems certified (|du| <= {ob:.1e} m, {sb:.1e} m) and every non-held support state confirmed (smallest margin {margin}){sliding_note}{held_note}{ratio_note}"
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
