//! ASME B31.3-2022 §319.4.1(c): the empirical flexibility screen of eq. (16), under which no
//! formal analysis of adequate flexibility is required for a piping system that "is of uniform
//! size, has no more than two points of fixation, no intermediate restraints, and falls within
//! the limitations of empirical eq. (16)":
//!
//! `D·y / (L − U)² ≤ K1`, `K1 = 208 000·S_A / E_a` (mm/m)²,
//!
//! with D the outside diameter (mm), y the resultant of the total displacement strains to be
//! absorbed (mm), L the developed length between anchors (m), U the straight-line anchor
//! distance (m) and S_A the allowable displacement stress range by eq. (1a) (MPa).
//!
//! Footnote 8 warns that no general proof can be offered that the equation yields accurate or
//! consistently conservative results, that it is not applicable under severe cyclic conditions,
//! and that it says nothing about terminal reactions. The screen does not replace the formal
//! analysis this program performs; it reports whether §319.4.1(c) would exempt the line.

use std::collections::BTreeMap;

use piping_ir::{EdgeKind, NodeId, OperatingCondition, PipingNetwork, SupportKind};
use serde::{Deserialize, Serialize};

use crate::b31j::{allowable_displacement_range_mpa, cycle_factor_f, max_stress_range_factor};
use crate::compiler::compile_network;
use crate::tees::bend_factors;
use crate::StressOptions;

/// Footnote 8 cautions printed with every screen.
const FOOTNOTE_8: &str = "B31.3 footnote 8: no general proof can be offered that eq. (16) yields accurate or consistently conservative results; it is not applicable under severe cyclic conditions and gives no assurance that terminal reactions are acceptably low.";

/// The eq. (16) screen of one operating condition.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Eq16Screen {
    pub condition_id: String,
    /// Why §319.4.1(c) does not cover the system (empty when it does).
    pub not_applicable: Vec<String>,
    /// Outside diameter D (mm).
    pub d_mm: Option<f64>,
    /// Resultant y of the displacement strains to be absorbed (mm): the free thermal growth
    /// between the anchors along the line plus their relative movement.
    pub y_mm: Option<f64>,
    /// Developed length L between the anchors along the centreline, bends as arcs (m).
    pub developed_length_m: Option<f64>,
    /// Straight-line anchor distance U (m).
    pub anchor_distance_m: Option<f64>,
    /// Allowable displacement stress range S_A by eq. (1a) (MPa).
    pub sa_mpa: Option<f64>,
    /// Reference modulus E_a at 21 °C (MPa).
    pub ea_mpa: Option<f64>,
    /// K1 = 208 000·S_A/E_a, (mm/m)².
    pub k1: Option<f64>,
    /// D·y/(L − U)², (mm/m)²; `None` for a straight run between the anchors (L = U).
    pub lhs: Option<f64>,
    /// `Some(lhs ≤ K1)` when the screen applies.
    pub pass: Option<bool>,
    /// Footnote 8 and the cautions it names that this system triggers.
    pub cautions: Vec<String>,
}

/// Runs the eq. (16) screen for every operating condition of `net`.
pub fn screen_eq16(net: &PipingNetwork, opts: &StressOptions) -> Result<Vec<Eq16Screen>, String> {
    if net.conditions.is_empty() {
        return Err("Eq. (16) screen: the network has no operating conditions".into());
    }
    net.conditions.iter().map(|cond| screen_condition(net, cond, opts)).collect()
}

fn screen_condition(net: &PipingNetwork, cond: &OperatingCondition, opts: &StressOptions) -> Result<Eq16Screen, String> {
    let mut out = Eq16Screen {
        condition_id: cond.id.clone(),
        not_applicable: Vec::new(),
        d_mm: None,
        y_mm: None,
        developed_length_m: None,
        anchor_distance_m: None,
        sa_mpa: None,
        ea_mpa: None,
        k1: None,
        lhs: None,
        pass: None,
        cautions: vec![FOOTNOTE_8.into()],
    };
    let anchors: Vec<NodeId> = net.nodes.iter().filter(|n| matches!(n.support, SupportKind::Anchor)).map(|n| n.id).collect();
    let restraints: Vec<NodeId> = net
        .nodes
        .iter()
        .filter(|n| {
            let data = &net.stress_data;
            !matches!(n.support, SupportKind::Free | SupportKind::Anchor)
                || (matches!(n.support, SupportKind::Free)
                    && (data.fixed_dofs.get(&n.id).is_some_and(|d| d.contains(&true))
                        || data.one_way_dofs.get(&n.id).is_some_and(|d| d.iter().any(|&s| s != 0))))
                || data.node_links.iter().any(|l| l.a == n.id || l.b == n.id)
        })
        .map(|n| n.id)
        .collect();
    if anchors.len() != 2 {
        out.not_applicable.push(format!(
            "§319.4.1(c) is for a line between two points of fixation; the model has {} anchor(s)",
            anchors.len()
        ));
    }
    if !restraints.is_empty() {
        out.not_applicable.push(format!("intermediate restraints at node(s) {restraints:?}"));
    }
    if let Some(e) = net.edges.iter().find(|e| !matches!(e.kind, EdgeKind::Pipe { .. })) {
        out.not_applicable.push(format!("edge {} is not pipe", e.id));
    }
    let mut degree: BTreeMap<NodeId, usize> = BTreeMap::new();
    for e in &net.edges {
        *degree.entry(e.from).or_default() += 1;
        *degree.entry(e.to).or_default() += 1;
    }
    let branch_nodes: Vec<NodeId> = degree.iter().filter(|(_, &d)| d > 2).map(|(&n, _)| n).collect();
    if !branch_nodes.is_empty() {
        out.not_applicable.push(format!("branch connection(s) at node(s) {branch_nodes:?}"));
    }
    let free_ends: Vec<NodeId> =
        degree.iter().filter(|(n, &d)| d == 1 && !anchors.contains(n)).map(|(&n, _)| n).collect();
    if !free_ends.is_empty() {
        out.not_applicable.push(format!("free end(s) at node(s) {free_ends:?}"));
    }
    if net.edges.len() + 1 != degree.len() {
        out.not_applicable.push("the line is not a single run between its ends".into());
    }
    if !out.not_applicable.is_empty() {
        return Ok(out);
    }

    let mut linear = opts.clone();
    linear.use_nonlinear_contact = false;
    let compiled = compile_network(net, cond, &linear)?;
    let first = &compiled.edges[0];
    if compiled
        .edges
        .iter()
        .any(|e| (e.dims.od_m - first.dims.od_m).abs() > 1e-9 || (e.dims.wall_m - first.dims.wall_m).abs() > 1e-9)
    {
        out.not_applicable.push("the line is not of uniform size".into());
    }
    if net.edges.iter().any(|e| e.material != net.edges[0].material) {
        out.not_applicable.push("the line is not of one material".into());
    }
    if !out.not_applicable.is_empty() {
        return Ok(out);
    }
    let mat = net
        .materials
        .get(&net.edges[0].material)
        .ok_or_else(|| format!("Material '{}' not found", net.edges[0].material))?;
    let pos = |id: NodeId| net.nodes.iter().find(|n| n.id == id).map(|n| n.position).unwrap();
    let sub = |a: [f64; 3], b: [f64; 3]| [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    let norm = |a: [f64; 3]| (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt();

    // Free thermal growth from anchor A to anchor B: each edge's strain times its chord
    // walked from A. With the anchors' relative movement it is what the line must absorb.
    let (a, b) = (anchors[0], anchors[1]);
    let mut growth = [0.0; 3];
    let mut current = a;
    let mut used = vec![false; net.edges.len()];
    for _ in 0..net.edges.len() {
        let Some(idx) = (0..net.edges.len()).find(|&i| !used[i] && (net.edges[i].from == current || net.edges[i].to == current))
        else {
            return Err("Eq. (16) screen: the line between the anchors is not connected".into());
        };
        used[idx] = true;
        let e = &net.edges[idx];
        let next = if e.from == current { e.to } else { e.from };
        let chord = sub(pos(next), pos(current));
        for k in 0..3 {
            growth[k] += compiled.edges[idx].thermal_strain * chord[k];
        }
        current = next;
    }
    if current != b {
        return Err("Eq. (16) screen: the line does not run from one anchor to the other".into());
    }
    let case = net.stress_data.cases.get(&cond.id);
    let movement = |id: NodeId| -> [f64; 3] {
        if let Some(m) = case.and_then(|c| c.movements.get(&id)) {
            [m[0].unwrap_or(0.0), m[1].unwrap_or(0.0), m[2].unwrap_or(0.0)]
        } else {
            net.nodes.iter().find(|n| n.id == id).and_then(|n| n.imposed_displacement_m).unwrap_or([0.0; 3])
        }
    };
    let (ma, mb) = (movement(a), movement(b));
    let y_vec = [
        growth[0] - (mb[0] - ma[0]),
        growth[1] - (mb[1] - ma[1]),
        growth[2] - (mb[2] - ma[2]),
    ];
    let y_m = norm(y_vec);

    let u = norm(sub(pos(b), pos(a)));
    let mut l: f64 = net.edges.iter().map(|e| norm(sub(pos(e.to), pos(e.from)))).sum();
    let mut max_bend_sif: f64 = 1.0;
    for (edge, meta) in net.edges.iter().zip(&compiled.edges) {
        let Some(r) = meta.bend_radius_m else { continue };
        let corner = edge.to;
        let Some(next) = net.edges.iter().find(|e| e.id != edge.id && (e.from == corner || e.to == corner)) else {
            continue;
        };
        let other = if next.from == corner { next.to } else { next.from };
        let u1 = sub(pos(edge.from), pos(corner));
        let u2 = sub(pos(other), pos(corner));
        let cos = (u1[0] * u2[0] + u1[1] * u2[1] + u1[2] * u2[2]) / (norm(u1) * norm(u2));
        let deflection = std::f64::consts::PI - cos.clamp(-1.0, 1.0).acos();
        l += r * deflection - 2.0 * r * (0.5 * deflection).tan();
        let i = meta.sif_in_plane.max(meta.sif_out_plane);
        max_bend_sif = max_bend_sif.max(i);
        if meta.miter.is_none() {
            if let Some(bf) = bend_factors(meta.dims.od_m, meta.dims.wall_m, r, 0.0, mat.e_ambient(), 0) {
                max_bend_sif = max_bend_sif.max(bf.i_in);
            }
        }
    }

    let t_lo = net.install_temperature_c.min(cond.temperature_c);
    let t_hi = net.install_temperature_c.max(cond.temperature_c);
    let wall = first.dims.wall_m;
    let f = cycle_factor_f(cond.cycles, max_stress_range_factor(mat, t_hi));
    let sa = allowable_displacement_range_mpa(f, mat.allowable_mpa_for_wall(t_lo, wall), mat.allowable_mpa_for_wall(t_hi, wall), f64::INFINITY);
    let ea = mat.e_ambient();
    let k1 = 208_000.0 * sa / ea;
    let d_mm = first.dims.od_m * 1000.0;
    let y_mm = y_m * 1000.0;
    let slack = l - u;
    let lhs = (slack > 1e-9).then(|| d_mm * y_mm / (slack * slack));
    if lhs.is_none() {
        out.cautions.push("L = U: a straight run between the anchors has no flexibility to absorb y.".into());
    }
    if max_bend_sif >= 5.0 {
        out.cautions.push(format!(
            "Footnote 8: large thin-wall pipe, a bend SIF of {max_bend_sif:.2} is 5 or more; use eq. (16) with caution."
        ));
    }
    let along = sub(pos(b), pos(a));
    let along_n = norm(along);
    if along_n > 0.0 && y_m > 0.0 {
        let axial = (y_vec[0] * along[0] + y_vec[1] * along[1] + y_vec[2] * along[2]).abs() / along_n;
        let transverse = (y_m * y_m - axial * axial).max(0.0).sqrt();
        if transverse > 0.5 * y_m {
            out.cautions.push(format!(
                "Footnote 8: displacements not in the direction connecting the anchors are a large part of y ({:.0} %); use eq. (16) with caution.",
                100.0 * transverse / y_m
            ));
        }
    }
    out.d_mm = Some(d_mm);
    out.y_mm = Some(y_mm);
    out.developed_length_m = Some(l);
    out.anchor_distance_m = Some(u);
    out.sa_mpa = Some(sa);
    out.ea_mpa = Some(ea);
    out.k1 = Some(k1);
    out.lhs = lhs;
    out.pass = Some(lhs.is_some_and(|lhs| lhs <= k1));
    Ok(out)
}
