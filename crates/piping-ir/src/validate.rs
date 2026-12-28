use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};

use crate::catalog::lookup_pipe;
use crate::model::{EdgeId, EdgeKind, HydraulicNodeKind, NodeId, PipingNetwork, SupportKind};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ValidationError {
    InvalidOperatingCase { message: String },
    InvalidSupportOverride { message: String },
    DuplicateNodeId { node_id: NodeId },
    DuplicateEdgeId { edge_id: EdgeId },
    NonFiniteNodePosition { node_id: NodeId },
    UnknownNodeRef { edge_id: EdgeId, node_id: NodeId },
    SelfLoopEdge { edge_id: EdgeId, node_id: NodeId },
    ZeroLengthEdge { edge_id: EdgeId },
    UnknownPipeSize { edge_id: EdgeId, dn: u32, schedule: String },
    UnknownMaterial { edge_id: EdgeId, material: String },
    InvalidFluidProperty { field: String },
    InvalidRoughness { edge_id: EdgeId },
    InvalidPumpCurve { edge_id: EdgeId },
    InvalidEdgeHydraulicData { edge_id: EdgeId, message: String },
    NoFixedHeadNode,
    NoStructuralSupport,
    DisconnectedGraph { unreachable_nodes: Vec<NodeId> },
    EmptyNetwork,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TopologySummary {
    pub node_count: usize,
    pub edge_count: usize,
    pub fixed_head_nodes: usize,
    pub support_nodes: usize,
    pub connected: bool,
}

/// A bend is defined by one incoming pipe. Equal radii alone do not
/// identify the same bend because miter, section and flange inputs belong
/// to an edge. A solver or writer must not choose an owner by edge order.
pub fn validate_bend_owners(net: &PipingNetwork) -> Result<(), String> {
    // The writers can run without a stress solve. Reject impossible section
    // counts here and leave actual radius acceptance to the compiler.
    let by_id = std::cell::OnceCell::new();
    for (&id, section) in &net.stress_data.sections {
        let n = section.bend_flanged_ends;
        if n == 0 {
            continue;
        }
        if n > 2 {
            return Err(format!("E{id}: section bendFlangedEnds must be 0, 1 or 2 (got {n})"));
        }
        let edges = by_id.get_or_init(|| net.edges.iter().map(|e| (e.id, &e.kind)).collect::<HashMap<_, _>>());
        if !matches!(edges.get(&id), Some(EdgeKind::Pipe { bend_radius_m, .. })
            if section.bend_arc.is_some() || bend_radius_m.is_some_and(|r| r > 0.0))
        {
            return Err(format!("E{id}: section bendFlangedEnds requires a modeled bend on this edge"));
        }
    }
    // CII has one flanged-end count per bend. A conflict requires at least
    // one positive declaration, so the edge index is already available.
    if let Some(edges) = by_id.get() {
        for bend in &net.stress_data.cii_bends {
            let mut counts = bend.chords.iter().filter_map(|&id| {
                edges.get(&id)?;
                let section = net.stress_data.sections.get(&id)?;
                section.bend_arc.map(|_| (id, section.bend_flanged_ends))
            });
            let Some((first, n)) = counts.next() else { continue };
            if let Some((other, m)) = counts.find(|&(_, m)| m != n) {
                return Err(format!(
                    "CII bend chords E{first} and E{other} have conflicting bendFlangedEnds ({n} and {m})."
                ));
            }
        }
    }
    let mut owners = HashMap::new();
    for edge in &net.edges {
        if matches!(edge.kind, EdgeKind::Pipe { bend_radius_m: Some(r), .. } if r > 0.0) {
            if net.stress_data.is_arc_piece(edge.id) {
                return Err(format!(
                    "E{} declares both a bendArc chord and a positive bend_radius_m. Keep only one bend geometry.",
                    edge.id
                ));
            }
            if let Some(other) = owners.insert(edge.to, edge.id) {
                let (a, b) = (edge.id.min(other), edge.id.max(other));
                return Err(format!(
                    "N{}: E{a} and E{b} both declare a bend. Keep the radius and bend properties on one incoming pipe only.",
                    edge.to
                ));
            }
        }
    }
    Ok(())
}

/// Check input node IDs before any internal contact or mesh nodes are generated.
/// A zero gap and a prescribed mask of all false values are still declarations.
pub fn validate_support_targets(net: &PipingNetwork) -> Result<(), String> {
    let s = &net.stress_data;
    if s.guide_stops.is_empty() && s.fixed_dofs.is_empty() && s.one_way_dofs.is_empty()
        && s.snubbers.is_empty()
    {
        return Ok(());
    }
    let mut supports = HashMap::new();
    for n in &net.nodes {
        if (s.has_directional_override(n.id) || s.snubbers.contains_key(&n.id))
            && supports.insert(n.id, &n.support).is_some()
        {
            return Err(format!("Ambiguous support override at duplicate node N{}", n.id));
        }
    }
    let target = |field: &str, id| {
        supports.get(&id).copied().ok_or_else(|| {
            format!("stressData.{field} references unknown node N{id}")
        })
    };
    // A dynamic restraint may be on a statically free pipe node. Generated
    // mesh stations can have the same ID as an invalid project target.
    for (&id, devices) in &s.snubbers {
        if !supports.contains_key(&id) {
            return Err(format!("Snubber at node {id}: stressData.snubbers references unknown node N{id}"));
        }
        for device in devices {
            let [x, y, z] = device.direction;
            let squared = x * x + y * y + z * z;
            if !squared.is_finite() || squared <= 0.0 {
                return Err(format!("Snubber at node {id}: give a nonzero, finite direction"));
            }
            if let Some(k) = device.stiffness_kn_m {
                if !k.is_finite() || k <= 0.0 {
                    return Err(format!("Snubber at node {id}: stiffness {k} kN/m must be positive and finite"));
                }
            }
        }
    }
    for (&id, &gap) in &s.guide_stops {
        if !matches!(target("guideStops", id)?, SupportKind::Guide { .. }) {
            return Err(format!("stressData.guideStops at N{id} requires a guide"));
        }
        if !gap.is_finite() || gap < 0.0 {
            return Err(format!("stressData.guideStops at N{id} requires a finite nonnegative gap in metres"));
        }
    }
    for (field, &id) in s.fixed_dofs.keys().map(|id| ("fixedDofs", id))
        .chain(s.one_way_dofs.keys().map(|id| ("oneWayDofs", id)))
    {
        if !matches!(target(field, id)?, SupportKind::Flexible { .. }) {
            return Err(format!("stressData.{field} at N{id} requires a flexible support"));
        }
    }
    for (&id, signs) in &s.one_way_dofs {
        if signs.iter().any(|d| !(-1..=1).contains(d)) {
            return Err(format!("stressData.oneWayDofs at N{id} requires -1, 0 or 1 on each axis"));
        }
    }
    Ok(())
}

/// Condition IDs are exact, case-sensitive lookup keys. Structural solves may
/// omit hydraulic boundaries, so this check is also usable without full validation.
pub fn validate_operating_cases(net: &PipingNetwork) -> Result<(), String> {
    let mut ids = HashSet::new();
    if net.conditions.is_empty() {
        ids.insert("DEFAULT");
    }
    for condition in &net.conditions {
        if !ids.insert(condition.id.as_str()) {
            return Err(format!("Duplicate operating condition id '{}'", condition.id));
        }
    }
    if !net.stress_data.inline_components.is_empty() {
        let mut seen = HashSet::new();
        for edge in &net.edges {
            let Some(component) = net.stress_data.inline_components.get(&edge.id) else { continue };
            if !seen.insert(edge.id) || !matches!(edge.kind, EdgeKind::Pipe { bend_radius_m: None, .. })
                || net.stress_data.sections.contains_key(&edge.id)
                || !component.mass_kg.is_finite() || component.mass_kg <= 0.0
            {
                return Err(format!("E{}: inline mass requires a unique straight pipe, positive kg and no section override", edge.id));
            }
        }
        if let Some(id) = net.stress_data.inline_components.keys().find(|id| !seen.contains(*id)) {
            return Err(format!("Inline mass references unknown edge E{id}"));
        }
    }
    if net.stress_data.cases.is_empty() {
        return Ok(());
    }
    let edges: HashSet<_> = net.edges.iter().map(|e| e.id).collect();
    for (id, case) in &net.stress_data.cases {
        if !ids.contains(id.as_str()) {
            return Err(format!("stressData.cases references unknown operating condition '{id}'"));
        }
        if let Some(edge) = case.edges.keys().find(|edge| !edges.contains(*edge)) {
            return Err(format!("stressData.cases '{id}' references unknown edge E{edge}"));
        }
    }
    validate_case_nodes(net)
}

/// Operating vectors must target input nodes, never internal bend stations or
/// contact grounds which may later acquire the same number during compilation.
pub fn validate_case_nodes(net: &PipingNetwork) -> Result<(), String> {
    let nodes = std::cell::OnceCell::new();
    let exists = |id: &NodeId| {
        nodes.get_or_init(|| net.nodes.iter().map(|n| n.id).collect::<HashSet<_>>()).contains(id)
    };
    for (condition, case) in &net.stress_data.cases {
        if let Some(id) = case.loads.keys().find(|id| !exists(id)) {
            return Err(format!("stressData.cases '{condition}' loads reference unknown node N{id}"));
        }
        for (id, motion) in &case.movements {
            // None on every axis is an inert placeholder. Some(0) prescribes a DOF.
            if let Some(axis) = motion.iter().position(Option::is_some) {
                if !exists(id) {
                    let axis = ["X", "Y", "Z", "RX", "RY", "RZ"][axis];
                    return Err(format!("{condition} N{id} {axis}: prescribed movements reference an unknown pipe node."));
                }
            }
        }
    }
    Ok(())
}

pub fn validate_network(net: &PipingNetwork) -> Result<TopologySummary, Vec<ValidationError>> {
    let mut errors = Vec::new();

    if net.nodes.is_empty() || net.edges.is_empty() {
        errors.push(ValidationError::EmptyNetwork);
        return Err(errors);
    }

    if !(net.fluid.density_kg_m3.is_finite() && net.fluid.density_kg_m3 > 0.0) {
        errors.push(ValidationError::InvalidFluidProperty { field: "densityKgM3".into() });
    }
    if !(net.fluid.dynamic_viscosity_pa_s.is_finite() && net.fluid.dynamic_viscosity_pa_s > 0.0) {
        errors.push(ValidationError::InvalidFluidProperty { field: "dynamicViscosityPaS".into() });
    }

    if net.fluid.specific_heat_j_kg_k.is_some_and(|cp| !cp.is_finite() || cp <= 0.0) {
        errors.push(ValidationError::InvalidFluidProperty { field: "specificHeatJKgK".into() });
    }
    if net.fluid.property_model.as_ref().is_some_and(|model|
        model.evaluate(net.install_temperature_c, crate::units::ATM_PA).is_err())
    {
        errors.push(ValidationError::InvalidFluidProperty { field: "propertyModel".into() });
    }

    if let Err(message) = validate_support_targets(net) {
        errors.push(ValidationError::InvalidSupportOverride { message });
    }
    if let Err(message) = validate_operating_cases(net) {
        errors.push(ValidationError::InvalidOperatingCase { message });
    }

    let mut node_map = HashMap::new();
    let mut fixed_head_nodes = 0usize;
    let mut support_nodes = 0usize;
    for n in &net.nodes {
        if node_map.insert(n.id, n).is_some() {
            errors.push(ValidationError::DuplicateNodeId { node_id: n.id });
        }
        if !n.position.iter().all(|v| v.is_finite()) {
            errors.push(ValidationError::NonFiniteNodePosition { node_id: n.id });
        }
        if matches!(n.hydraulic, HydraulicNodeKind::Reservoir { .. } | HydraulicNodeKind::Tank { .. }) {
            fixed_head_nodes += 1;
        }
        if !matches!(n.support, SupportKind::Free) {
            support_nodes += 1;
        }
    }

    let mut edge_ids = HashSet::new();
    let mut adj: HashMap<NodeId, Vec<NodeId>> = HashMap::new();
    for e in &net.edges {
        if !edge_ids.insert(e.id) {
            errors.push(ValidationError::DuplicateEdgeId { edge_id: e.id });
        }
        if e.from == e.to {
            errors.push(ValidationError::SelfLoopEdge { edge_id: e.id, node_id: e.from });
        }
        let from_ok = node_map.contains_key(&e.from);
        let to_ok = node_map.contains_key(&e.to);
        if !from_ok {
            errors.push(ValidationError::UnknownNodeRef { edge_id: e.id, node_id: e.from });
        }
        if !to_ok {
            errors.push(ValidationError::UnknownNodeRef { edge_id: e.id, node_id: e.to });
        }
        if from_ok && to_ok {
            adj.entry(e.from).or_default().push(e.to);
            adj.entry(e.to).or_default().push(e.from);
            if let Some(len) = net.edge_length(e) {
                if !(len > 1e-6) {
                    errors.push(ValidationError::ZeroLengthEdge { edge_id: e.id });
                }
            }
        }
        if !net.materials.contains_key(&e.material) {
            errors.push(ValidationError::UnknownMaterial {
                edge_id: e.id,
                material: e.material.clone(),
            });
        }
        if let Err(message) = e.hydraulic_data.validate(&e.kind) {
            errors.push(ValidationError::InvalidEdgeHydraulicData { edge_id: e.id, message });
        }
        match &e.kind {
            EdgeKind::Pipe { dn, schedule, roughness_m, .. } => {
                if lookup_pipe(*dn, schedule).is_none() {
                    errors.push(ValidationError::UnknownPipeSize {
                        edge_id: e.id,
                        dn: *dn,
                        schedule: schedule.clone(),
                    });
                }
                if !(roughness_m.is_finite() && *roughness_m >= 0.0) {
                    errors.push(ValidationError::InvalidRoughness { edge_id: e.id });
                }
            }
            EdgeKind::Pump { curve, dn, schedule, .. } => {
                if lookup_pipe(*dn, schedule).is_none() {
                    errors.push(ValidationError::UnknownPipeSize {
                        edge_id: e.id,
                        dn: *dn,
                        schedule: schedule.clone(),
                    });
                }
                if e.hydraulic_data.pump_curve.is_none() && !(curve.shutoff_head_m > curve.design_head_m
                    && curve.design_head_m > 0.0
                    && curve.design_flow_m3_s > 0.0)
                {
                    errors.push(ValidationError::InvalidPumpCurve { edge_id: e.id });
                }
            }
            EdgeKind::Valve { dn, schedule, .. } => {
                if lookup_pipe(*dn, schedule).is_none() {
                    errors.push(ValidationError::UnknownPipeSize {
                        edge_id: e.id,
                        dn: *dn,
                        schedule: schedule.clone(),
                    });
                }
            }
        }
    }

    if fixed_head_nodes == 0 {
        errors.push(ValidationError::NoFixedHeadNode);
    }
    if support_nodes == 0 {
        errors.push(ValidationError::NoStructuralSupport);
    }

    // A rigid node link joins two pipe ends structurally (a hinge between coincident nodes).
    for link in &net.stress_data.node_links {
        adj.entry(link.a).or_default().push(link.b);
        adj.entry(link.b).or_default().push(link.a);
    }

    let mut visited = HashSet::new();
    if let Some(first) = net.nodes.first() {
        let mut q = VecDeque::new();
        visited.insert(first.id);
        q.push_back(first.id);
        while let Some(u) = q.pop_front() {
            if let Some(nbs) = adj.get(&u) {
                for &v in nbs {
                    if visited.insert(v) {
                        q.push_back(v);
                    }
                }
            }
        }
    }
    let mut unreachable: Vec<NodeId> = net
        .nodes
        .iter()
        .map(|n| n.id)
        .filter(|id| !visited.contains(id))
        .collect();
    unreachable.sort_unstable();
    let connected = unreachable.is_empty();
    if !connected {
        errors.push(ValidationError::DisconnectedGraph { unreachable_nodes: unreachable });
    }

    if !errors.is_empty() {
        return Err(errors);
    }

    Ok(TopologySummary {
        node_count: net.nodes.len(),
        edge_count: net.edges.len(),
        fixed_head_nodes,
        support_nodes,
        connected,
    })
}
