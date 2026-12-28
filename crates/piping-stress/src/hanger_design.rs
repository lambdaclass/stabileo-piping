//! Two-pass automatic MSS SP-58 variable/constant spring hanger sizing.
//!
//! Mirrors CAESAR II / Stabileo v1 (`hanger-design.ts`) hanger sizing practice:
//! 1. **Pass 1 (Restrained weight run)**: every hanger node is held rigidly in the
//!    vertical (`Z`) direction under sustained weight (`SUS`) to obtain the true
//!    operating hot load carried by each hanger.
//! 2. **Pass 2 (Free thermal travel run)**: every hanger restraint is released and
//!    replaced by a constant upward nodal force equal to its Pass 1 hot load; both
//!    `SUS` and `OPE` are solved to measure the unrestrained vertical thermal travel
//!    `travel_m = uz_ope - uz_sus`.
//! 3. **Catalog selection**: each hanger is sized against the MSS SP-58 standard
//!    variable spring catalog (Fig. 82 / Fig. 268 / Fig. 98) within `max_variability`
//!    (typically 25%), recommending a constant-force hanger when no variable spring fits
//!    or emitting an uplift warning when `hot_load_kn <= 0`.

use std::collections::{BTreeMap, BTreeSet};

use dedaliano_engine::solver::linear::solve_3d;
use dedaliano_engine::types::Displacement3D;
use piping_ir::{NodeId, OperatingCondition, PipingNetwork, SupportKind};
use serde::{Deserialize, Serialize};

use crate::compiler::{check_operating_movements, compile_network};
use crate::springs::{
    choose_spring, hanger_in_condition, hanger_schedule, standard_spring_catalog, HangerKind,
    HangerRow, HangerSpec, SpringSelection,
};
use crate::StressOptions;

/// Sized hanger schedule entry for a single hanger node.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SizedHangerEntry {
    pub node_id: NodeId,
    pub row: HangerRow,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_spring: Option<SpringSelection>,
    pub recommended_kind: HangerKind,
}

/// Complete output of 2-pass automatic MSS SP-58 spring hanger sizing.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HangerDesignResult {
    pub hangers: Vec<SizedHangerEntry>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unsolved_nodes: Vec<NodeId>,
    pub updated_network: PipingNetwork,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

fn vertical_disp(displacements: &[Displacement3D], node_id: NodeId) -> Option<f64> {
    displacements.iter().find(|d| d.node_id == node_id).map(|d| d.uz)
}

/// Runs 2-pass automatic MSS SP-58 spring hanger sizing for `hanger_nodes`
/// (or automatically detects all `SupportKind::Spring` nodes in `net` when
/// `hanger_nodes` is empty).
pub fn design_spring_hangers(
    net: &PipingNetwork,
    hanger_nodes: &[NodeId],
    opts: &StressOptions,
    max_variability: f64,
) -> Result<HangerDesignResult, String> {
    if !(max_variability.is_finite() && max_variability > 0.0) {
        return Err(format!(
            "max_variability must be positive and finite, got {max_variability}"
        ));
    }

    let mut targets: Vec<NodeId> = Vec::new();
    let mut target_set: BTreeSet<NodeId> = BTreeSet::new();
    if hanger_nodes.is_empty() {
        for n in &net.nodes {
            if matches!(n.support, SupportKind::Spring { .. }) && target_set.insert(n.id) {
                targets.push(n.id);
            }
        }
    } else {
        for &nid in hanger_nodes {
            if net.node(nid).is_none() {
                return Err(format!("Hanger node id {nid} not found in network"));
            }
            if target_set.insert(nid) {
                targets.push(nid);
            }
        }
    }

    if targets.is_empty() {
        return Ok(HangerDesignResult {
            hangers: Vec::new(),
            unsolved_nodes: Vec::new(),
            updated_network: net.clone(),
            warnings: Vec::new(),
        });
    }

    let mut warnings = Vec::new();
    let fallback_conditions: Vec<OperatingCondition>;
    let conditions: &[OperatingCondition] = if net.conditions.is_empty() {
        warnings.push(
            "No operating conditions defined; sizing hangers at install temperature with zero pressure."
                .into(),
        );
        fallback_conditions = vec![OperatingCondition {
            id: "DEFAULT".into(),
            name: "Ambient".into(),
            temperature_c: net.install_temperature_c,
            pressure_pa: 0.0,
            cycles: 7_000,
        }];
        &fallback_conditions
    } else {
        &net.conditions
    };

    let pass_opts = StressOptions {
        use_nonlinear_contact: false,
        certify_linear: false,
        auto_check_api610: false,
        friction_envelope: false,
        ..opts.clone()
    };

    net.reject_line_stop_stiffness("Spring hanger sizing with linear supports")?;
    if let Some(id) = targets.iter().find(|&&id| net.stress_data.has_directional_override(id)) {
        return Err(format!("Hanger sizing at N{id} would replace an explicit directional restraint. Review the support first."));
    }

    // Pass 1: Restrained weight run (rigid vertical restraint at every hanger node under SUS).
    let mut restrained_net = net.clone();
    for n in &mut restrained_net.nodes {
        if target_set.contains(&n.id) {
            n.support = SupportKind::Rest { friction: 0.0 };
        }
    }
    let compiled_pass1 = compile_network(&restrained_net, &conditions[0], &pass_opts)?;
    let sus_pass1 = solve_3d(&compiled_pass1.sus_input)
        .map_err(|e| format!("Hanger Pass 1 (restrained weight) solve failed: {e}"))?;

    let mut hot_loads: BTreeMap<NodeId, f64> = BTreeMap::new();
    for r in &sus_pass1.reactions {
        let nid = compiled_pass1
            .ground_to_pipe
            .get(&r.node_id)
            .copied()
            .unwrap_or(r.node_id);
        if target_set.contains(&nid) {
            *hot_loads.entry(nid).or_insert(0.0) += r.fz;
        }
    }

    // Pass 2: Free thermal travel run (remove hanger restraint, apply constant upward +hot_load_kn).
    let mut free_net = net.clone();
    for n in &mut free_net.nodes {
        if target_set.contains(&n.id) {
            n.support = SupportKind::Free;
            if let Some(&hot_kn) = hot_loads.get(&n.id) {
                if hot_kn > 0.0 {
                    let mut ext = n.external_load_kn.unwrap_or([0.0; 6]);
                    ext[2] += hot_kn;
                    n.external_load_kn = Some(ext);
                }
            }
        }
    }

    let mut travels_by_cond: Vec<BTreeMap<NodeId, f64>> = Vec::with_capacity(conditions.len());
    for cond in conditions {
        let compiled_pass2 = compile_network(&free_net, cond, &pass_opts)?;
        // The released model must still represent every imposed movement
        // before its hot travel can be used to select a hanger.
        check_operating_movements(&free_net, &cond.id, &compiled_pass2)?;
        let sus_pass2 = solve_3d(&compiled_pass2.sus_input).map_err(|e| {
            format!(
                "Hanger Pass 2 (free SUS) solve failed (ensure non-hanger restraints exist): {e}"
            )
        })?;
        let ope_pass2 = solve_3d(&compiled_pass2.ope_input).map_err(|e| {
            format!(
                "Hanger Pass 2 (free OPE) solve failed (ensure non-hanger restraints exist): {e}"
            )
        })?;

        let mut cond_travels = BTreeMap::new();
        for &nid in &targets {
            if let (Some(uz_ope), Some(uz_sus)) = (
                vertical_disp(&ope_pass2.displacements, nid),
                vertical_disp(&sus_pass2.displacements, nid),
            ) {
                cond_travels.insert(nid, uz_ope - uz_sus);
            }
        }
        travels_by_cond.push(cond_travels);
    }

    let catalog = standard_spring_catalog();
    let mut updated_network = net.clone();
    let mut hangers = Vec::with_capacity(targets.len());
    let mut unsolved_nodes = Vec::new();

    for &nid in &targets {
        let Some(&hot_load_kn) = hot_loads.get(&nid) else {
            unsolved_nodes.push(nid);
            warnings.push(format!(
                "Node {nid}: no vertical reaction obtained in Pass 1 restrained weight solve."
            ));
            continue;
        };
        let Some(&primary_travel_m) = travels_by_cond[0].get(&nid) else {
            unsolved_nodes.push(nid);
            warnings.push(format!(
                "Node {nid}: vertical thermal displacement missing in Pass 2 free thermal solve."
            ));
            continue;
        };

        let (selected_spring, recommended_kind, spec) = if hot_load_kn <= 0.0 {
            warnings.push(format!(
                "Node {nid}: non-positive restrained hot load ({hot_load_kn:.2} kN); uplift detected, variable spring hanger cannot be sized."
            ));
            (
                None,
                HangerKind::Constant,
                HangerSpec {
                    node_id: nid,
                    kind: HangerKind::Constant,
                    rate_kn_m: None,
                },
            )
        } else if let Some(sel) =
            choose_spring(&catalog, hot_load_kn, primary_travel_m, max_variability)
        {
            if let Some(node_mut) = updated_network.nodes.iter_mut().find(|n| n.id == nid) {
                // The preset makes the re-solved model carry the sized loads: the cold load
                // at the installed position and about the hot load after the travel.
                node_mut.support = SupportKind::Spring {
                    rate_kn_m: sel.size.rate_kn_m,
                    cold_load_kn: Some(sel.loads.cold_load_kn),
                };
            }
            for w in &sel.warnings {
                warnings.push(format!("Node {nid}: {w}"));
            }
            let rate = sel.size.rate_kn_m;
            (
                Some(sel),
                HangerKind::Spring,
                HangerSpec {
                    node_id: nid,
                    kind: HangerKind::Spring,
                    rate_kn_m: Some(rate),
                },
            )
        } else {
            warnings.push(format!(
                "Node {nid}: no standard MSS SP-58 variable spring fits hot load {hot_load_kn:.2} kN and travel {:.1} mm within {:.1}% variability; constant-force hanger recommended.",
                primary_travel_m * 1000.0,
                max_variability * 100.0
            ));
            (
                None,
                HangerKind::Constant,
                HangerSpec {
                    node_id: nid,
                    kind: HangerKind::Constant,
                    rate_kn_m: None,
                },
            )
        };

        let mut rows = hanger_schedule(
            &[spec],
            |id| (id == nid).then_some(hot_load_kn),
            |id| (id == nid).then_some(primary_travel_m),
            max_variability,
        );
        let Some(mut row) = rows.pop() else {
            unsolved_nodes.push(nid);
            continue;
        };

        if let Some(ref sel) = selected_spring {
            row.warnings.extend(sel.warnings.iter().cloned());
        }

        if conditions.len() > 1 {
            for (cond_idx, cond_travels) in travels_by_cond.iter().enumerate() {
                if let Some(&tr) = cond_travels.get(&nid) {
                    row.conditions.push(hanger_in_condition(
                        row.kind,
                        row.rate_kn_m,
                        row.cold_load_kn,
                        cond_idx,
                        tr,
                        max_variability,
                    ));
                }
            }
        }

        hangers.push(SizedHangerEntry {
            node_id: nid,
            row,
            selected_spring,
            recommended_kind,
        });
    }

    Ok(HangerDesignResult {
        hangers,
        unsolved_nodes,
        updated_network,
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::springs::MAX_VARIABILITY;
    use piping_ir::{
        EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, PipingEdge, PipingNode,
    };

    fn riser_plus_horizontal_network(ope_temp_c: f64, riser_height_m: f64) -> PipingNetwork {
        let mut materials = BTreeMap::new();
        materials.insert("a106".into(), MaterialSpec::a106_gr_b());

        let pipe = |id, from, to| PipingEdge {
            hydraulic_data: Default::default(),
            id,
            name: Some(format!("P{id}")),
            from,
            to,
            kind: EdgeKind::Pipe {
                dn: 200,
                schedule: "40".into(),
                roughness_m: 4.5e-5,
                minor_loss_k: 0.0,
                bend_radius_m: None,
                insulation_thickness_m: 0.05,
                insulation_density_kg_m3: 120.0,
            },
            material: "a106".into(),
        };

        // Anchored at base of vertical riser (node 1), rises to node 2 (hanger),
        // continues horizontally to node 3 (hanger) and node 4 (far anchor).
        PipingNetwork {
            version: 1,
            name: "riser-hanger-system".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials,
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Hot".into(),
                temperature_c: ope_temp_c,
                pressure_pa: 1_000_000.0,
                cycles: 7_000,
            }],
            nodes: vec![
                PipingNode {
                    id: 1,
                    name: Some("BASE_ANC".into()),
                    position: [0.0, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Reservoir { total_head_m: 30.0 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 2,
                    name: Some("RISER_TOP_HGR".into()),
                    position: [0.0, 0.0, riser_height_m],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Spring { rate_kn_m: 100.0, cold_load_kn: None },
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 3,
                    name: Some("HORIZ_HGR".into()),
                    position: [6.0, 0.0, riser_height_m],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Spring { rate_kn_m: 100.0, cold_load_kn: None },
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 4,
                    name: Some("FAR_ANC".into()),
                    position: [12.0, 0.0, riser_height_m],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
            ],
            edges: vec![pipe(1, 1, 2), pipe(2, 2, 3), pipe(3, 3, 4)],
            stress_data: Default::default(),
            obstacles: vec![],
        }
    }

    #[test]
    fn two_pass_hanger_sizing_computes_hot_load_upward_travel_and_selects_catalog_spring() {
        let net = riser_plus_horizontal_network(250.0, 6.0);
        let opts = StressOptions::default();

        // Empty `hanger_nodes` auto-detects both SupportKind::Spring nodes (2 and 3).
        let design =
            design_spring_hangers(&net, &[], &opts, MAX_VARIABILITY).expect("hanger design");

        assert!(design.unsolved_nodes.is_empty());
        assert_eq!(design.hangers.len(), 2);

        let h2 = design.hangers.iter().find(|h| h.node_id == 2).unwrap();
        let h3 = design.hangers.iter().find(|h| h.node_id == 3).unwrap();

        // Both hangers must carry positive gravity hot load (~2-8 kN for DN200 water-filled spans).
        assert!(
            h2.row.hot_load_kn > 1.0 && h2.row.hot_load_kn < 15.0,
            "unexpected hot load at riser top: {} kN",
            h2.row.hot_load_kn
        );
        assert!(
            h3.row.hot_load_kn > 2.0 && h3.row.hot_load_kn < 15.0,
            "unexpected hot load at horizontal span: {} kN",
            h3.row.hot_load_kn
        );

        // 6 m vertical riser heated from 21 C to 250 C expands upward by ~17 mm at node 2!
        assert!(
            h2.row.travel_m > 0.010 && h2.row.travel_m < 0.025,
            "expected ~17 mm upward thermal travel at riser top, got {:.2} mm",
            h2.row.travel_m * 1000.0
        );
        assert!(
            h3.row.travel_m > 0.002,
            "expected positive upward travel at horizontal hanger, got {:.2} mm",
            h3.row.travel_m * 1000.0
        );

        // Both hangers must be sized with valid catalog variable springs within 25% variability.
        for h in [h2, h3] {
            assert_eq!(h.recommended_kind, HangerKind::Spring);
            let sel = h.selected_spring.as_ref().expect("catalog spring selected");
            assert!(sel.loads.within_limit);
            assert!(sel.loads.variability <= MAX_VARIABILITY + 1e-12);
            assert!(h.row.within_limit);
            let updated_node = design.updated_network.node(h.node_id).unwrap();
            assert_eq!(
                updated_node.support,
                SupportKind::Spring {
                    rate_kn_m: sel.size.rate_kn_m,
                    cold_load_kn: Some(sel.loads.cold_load_kn),
                }
            );
        }
    }

    #[test]
    fn operating_movements_are_checked_on_the_released_hanger_model_in_every_condition() {
        let mut net = riser_plus_horizontal_network(250., 6.);
        net.nodes[2].support = SupportKind::Free;
        let mut second = net.conditions[0].clone();
        second.id = "OPE2".into();
        net.conditions.push(second);
        let design = |n: &PipingNetwork| design_spring_hangers(n, &[2], &StressOptions::default(), MAX_VARIABILITY);
        let original = design(&net).unwrap();
        for (node, value) in [(3, -0.02), (2, 0.)] {
            let case = net.stress_data.cases.entry("OPE2".into()).or_default();
            case.movements.clear();
            case.movements.insert(node, [None, None, Some(value), None, None, None]);
            let err = design(&net).unwrap_err();
            assert!(err.contains(&format!("OPE2 N{node} Z")), "{err}");
        }
        net.stress_data.cases.clear();
        net.nodes[2].imposed_displacement_m = Some([0., 0., -0.02]);
        assert!(design(&net).unwrap_err().contains("OPE1 N3 Z"));
        net.nodes[2].imposed_displacement_m = None;
        net.nodes[0].imposed_displacement_m = Some([0., 0., 0.01]);
        let moved = design(&net).unwrap();
        assert!(moved.hangers[0].row.travel_m > original.hangers[0].row.travel_m + 0.009);
    }

    #[test]
    fn huge_vertical_travel_recommends_constant_force_hanger_with_warning() {
        // 60 m hot riser at 450 C -> > 300 mm upward travel, far exceeding Fig. 98 (127 mm).
        let net = riser_plus_horizontal_network(450.0, 60.0);
        let design = design_spring_hangers(&net, &[2], &StressOptions::default(), MAX_VARIABILITY)
            .expect("constant hanger fallback");

        assert_eq!(design.hangers.len(), 1);
        let h2 = &design.hangers[0];
        assert!(h2.row.travel_m > 0.20, "expected > 200 mm travel, got {}", h2.row.travel_m);
        assert_eq!(h2.recommended_kind, HangerKind::Constant);
        assert!(h2.selected_spring.is_none());
        assert!(
            design.warnings.iter().any(|w| w.contains("constant-force")),
            "expected constant-force recommendation warning: {:?}",
            design.warnings
        );
    }
}

#[cfg(test)]
mod preload_tests {
    use super::*;
    use crate::springs::MAX_VARIABILITY;
    use crate::solve_stress;
    use piping_ir::{EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, PipingEdge, PipingNode};

    fn node(id: NodeId, position: [f64; 3], support: SupportKind) -> PipingNode {
        PipingNode {
            id,
            name: None,
            position,
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support,
            imposed_displacement_m: None,
            external_load_kn: None,
        }
    }

    fn network(nodes: Vec<PipingNode>, temperature_c: f64) -> PipingNetwork {
        let mut materials = BTreeMap::new();
        materials.insert("a106".into(), MaterialSpec::a106_gr_b());
        let edges = nodes
            .windows(2)
            .enumerate()
            .map(|(i, w)| PipingEdge {
                hydraulic_data: Default::default(),
                id: i + 1,
                name: None,
                from: w[0].id,
                to: w[1].id,
                kind: EdgeKind::Pipe {
                    dn: 200,
                    schedule: "40".into(),
                    roughness_m: 4.5e-5,
                    minor_loss_k: 0.0,
                    bend_radius_m: None,
                    insulation_thickness_m: 0.05,
                    insulation_density_kg_m3: 120.0,
                },
                material: "a106".into(),
            })
            .collect();
        PipingNetwork {
            version: 1,
            name: "spring-preload".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials,
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Hot".into(),
                temperature_c,
                pressure_pa: 1_000_000.0,
                cycles: 7_000,
            }],
            nodes,
            edges,
            stress_data: Default::default(),
            obstacles: vec![],
        }
    }

    fn spring_fz(res: &crate::StressResult, nid: NodeId) -> (f64, f64) {
        let r = res.reactions.iter().find(|r| r.node_id == nid).expect("spring reaction");
        (r.sus_force_kn[2], r.ope_force_kn[2])
    }

    /// A sized spring re-solved in the model must carry the load it was sized for, not the
    /// few percent its stiffness alone picks up from the sag.
    #[test]
    fn sized_spring_on_horizontal_span_carries_its_hot_load_after_resolve() {
        let net = network(
            vec![
                node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
                node(2, [6.0, 0.0, 0.0], SupportKind::Spring { rate_kn_m: 100.0, cold_load_kn: None }),
                node(3, [12.0, 0.0, 0.0], SupportKind::Anchor),
            ],
            200.0,
        );
        let opts = StressOptions::default();
        let design = design_spring_hangers(&net, &[], &opts, MAX_VARIABILITY).expect("design");
        let h = &design.hangers[0];
        assert_eq!(h.recommended_kind, HangerKind::Spring);
        let hot = h.row.hot_load_kn;
        let cold = h.row.cold_load_kn;
        assert!(hot > 2.0, "hot load {hot}");
        // Straight anchored line: no vertical travel, so cold = hot.
        assert!((cold - hot).abs() < 0.01 * hot, "cold {cold} hot {hot}");

        let res = solve_stress(&design.updated_network, &opts).expect("re-solve");
        let (sus, ope) = spring_fz(&res, 2);
        assert!((sus - cold).abs() < 0.02 * cold, "SUS spring force {sus} kN vs cold load {cold} kN");
        assert!((ope - hot).abs() < 0.02 * hot, "OPE spring force {ope} kN vs hot load {hot} kN");
    }

    /// With vertical travel the cold load differs from the hot load by k·travel; the re-solved
    /// model must reproduce both ends: the cold load in SUS and the hot load in OPE, up to the
    /// spring's own stiffness against the rest of the system.
    #[test]
    fn sized_spring_with_travel_carries_cold_load_in_sus_and_hot_load_in_ope() {
        let net = network(
            vec![
                node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
                node(2, [0.0, 0.0, 6.0], SupportKind::Spring { rate_kn_m: 100.0, cold_load_kn: None }),
                node(3, [6.0, 0.0, 6.0], SupportKind::Spring { rate_kn_m: 100.0, cold_load_kn: None }),
                node(4, [12.0, 0.0, 6.0], SupportKind::Anchor),
            ],
            250.0,
        );
        let opts = StressOptions::default();
        let design = design_spring_hangers(&net, &[], &opts, MAX_VARIABILITY).expect("design");
        let res = solve_stress(&design.updated_network, &opts).expect("re-solve");
        for h in &design.hangers {
            assert_eq!(h.recommended_kind, HangerKind::Spring);
            let (hot, cold) = (h.row.hot_load_kn, h.row.cold_load_kn);
            assert!(cold > hot, "upward travel must give cold > hot ({cold} vs {hot})");
            let (sus, ope) = spring_fz(&res, h.node_id);
            assert!(
                (sus - cold).abs() < 0.03 * cold,
                "node {}: SUS spring force {sus:.3} kN vs cold load {cold:.3} kN",
                h.node_id
            );
            assert!(
                (ope - hot).abs() < 0.03 * hot,
                "node {}: OPE spring force {ope:.3} kN vs hot load {hot:.3} kN",
                h.node_id
            );
        }
    }
}
