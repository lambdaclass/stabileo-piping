use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};

use crate::catalog::lookup_pipe;
use crate::model::{EdgeId, EdgeKind, HydraulicNodeKind, NodeId, PipingNetwork, SupportKind};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ValidationError {
    InvalidOperatingCase { message: String },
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
