//! Interoperability importers for piping CAD and stress neutral formats:
//! - PCF (Piping Component File — ISOGEN / AutoCAD Plant 3D / SmartPlant)
//! - CAESAR II Neutral File (`.cii`) and CAESAR II XML input export
//!
//! Both importers convert into a validated [`piping_ir::PipingNetwork`] alongside
//! structured [`ImportWarning`] diagnostics and an [`ImportSummary`].

pub mod bom;
pub mod caesar_xml;
pub mod cii;
pub mod cii_export;
pub mod isometric;
pub mod pcf;
pub mod pcf_export;

pub use bom::{generate_bom, render_bom_csv, render_bom_markdown, BomReport};
pub use caesar_xml::{import_caesar_input_xml, parse_caesar_output_xml};
pub use cii::import_cii;
pub use cii_export::{export_cii, CiiExport, CiiExportOptions};
pub use isometric::{render_isometric_svg, IsometricSheetOptions};
pub use pcf::import_pcf;
pub use pcf_export::export_pcf;

use piping_ir::{
    catalog::{available_schedules, nps_from_dn},
    lookup_pipe, units::pa_to_head_m, EdgeKind, HydraulicNodeKind, NodeId, PipingNetwork,
    SupportKind, Vec3, STANDARD_DNS,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap, HashSet, VecDeque};

/// Supported piping neutral exchange formats.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ImportFormat {
    Pcf,
    Cii,
}

/// Structured warning or assumption recorded during import.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImportWarning {
    pub code: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<usize>,
    /// Source element identifiers, before the importer splits and renumbers pipes.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reducer_candidates: Vec<caesar_xml::ReducerCandidate>,
}

impl ImportWarning {
    pub fn new(code: impl Into<String>, message: impl Into<String>, line: Option<usize>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            line,
            reducer_candidates: Vec::new(),
        }
    }
}

/// High-level summary of an imported piping network.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub format: ImportFormat,
    pub source_units: String,
    pub pipeline_references: Vec<String>,
    pub component_count: usize,
    pub node_count: usize,
    pub edge_count: usize,
    pub support_count: usize,
    pub bend_count: usize,
    pub valve_count: usize,
    pub reducer_count: usize,
    pub skipped_components: usize,
    pub total_length_m: f64,
    pub dns_used: Vec<u32>,
}

/// Output returned by [`import_pcf`], [`import_cii`], and [`detect_and_import`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub network: PipingNetwork,
    pub warnings: Vec<ImportWarning>,
    pub summary: ImportSummary,
    /// CII records for independent review, outside the analysis network.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_records: Option<cii::SourceRecords>,
}

/// Inspect file text and infer whether it is a CAESAR II neutral file (`.cii`) or a PCF file.
pub fn detect_format(content: &str) -> Option<ImportFormat> {
    let mut has_cii_section = false;
    let mut has_pcf_marker = false;

    for raw in content.lines() {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(section) = raw.strip_prefix("#$ ").map(str::trim) {
            if matches!(
                section,
                "VERSION"
                    | "CONTROL"
                    | "ELEMENTS"
                    | "AUX_DATA"
                    | "UNITS"
                    | "COORDS"
                    | "BEND"
                    | "RESTRANT"
            ) {
                return Some(ImportFormat::Cii);
            }
            has_cii_section = true;
        }
        let first_word = trimmed.split_whitespace().next().unwrap_or("");
        let upper = first_word.to_ascii_uppercase();
        if matches!(
            upper.as_str(),
            "ISOGEN-FILES"
                | "UNITS-BORE"
                | "UNITS-CO-ORDS"
                | "UNITS-WEIGHT"
                | "PIPELINE-REFERENCE"
                | "END-POINT"
                | "CENTRE-POINT"
                | "BRANCH1-POINT"
        ) {
            has_pcf_marker = true;
        }
    }

    if has_cii_section {
        Some(ImportFormat::Cii)
    } else if has_pcf_marker {
        Some(ImportFormat::Pcf)
    } else {
        None
    }
}

/// Automatically detect whether `content` is a PCF file, a CAESAR II `.cii` file or a CAESAR II
/// XML input export, and import it.
pub fn detect_and_import(content: &str) -> Result<ImportResult, String> {
    if caesar_xml::is_caesar_input_xml(content) {
        return import_caesar_input_xml(content);
    }
    match detect_format(content) {
        Some(ImportFormat::Cii) => import_cii(content),
        Some(ImportFormat::Pcf) => import_pcf(content),
        None => Err(
            "Unable to detect piping file format: expected PCF keywords or CAESAR II '#$ ' sections"
                .to_string(),
        ),
    }
}

// ---------------------------------------------------------------------------
// Internal geometry, pipe catalog, and network finalization helpers
// ---------------------------------------------------------------------------

pub(crate) fn sub3(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

pub(crate) fn add3(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

pub(crate) fn mul3(a: Vec3, k: f64) -> Vec3 {
    [a[0] * k, a[1] * k, a[2] * k]
}

pub(crate) fn dot3(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

pub(crate) fn norm3(a: Vec3) -> f64 {
    (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt()
}

pub(crate) fn cross3(a: Vec3, b: Vec3) -> Vec3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

/// Returns the global axis index (`0` = X, `1` = Y, `2` = Z) if `v` lies along a principal axis.
pub(crate) fn axis_of(v: Vec3) -> Option<usize> {
    let n = norm3(v);
    if n < 1e-12 {
        return None;
    }
    (0..3).find(|&k| v[k].abs() >= n * (1.0 - 1e-6))
}

/// How a file's nominal bore was matched to a catalog size.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BoreMatch {
    /// The value is the DN or NPS of a catalog size.
    Nominal,
    /// The value is no nominal size, but it is the outside diameter of this one.
    OutsideDiameter,
    /// Read as nominal. The same value matches the outside diameter of another DN.
    Ambiguous(u32),
    /// No catalog size has this value. The closest DN was taken.
    Nearest,
}

/// Outside diameter (mm) of a catalog size. Not every size has a Schedule 40.
fn catalog_od_mm(dn: u32) -> Option<f64> {
    let schedule = *available_schedules(dn).first()?;
    Some(lookup_pipe(dn, schedule)?.od_m * 1000.0)
}

fn closest_dn(target: f64, size_of: impl Fn(u32) -> Option<f64>) -> u32 {
    let mut best = (STANDARD_DNS[0], f64::INFINITY);
    for &dn in STANDARD_DNS {
        if let Some(size) = size_of(dn) {
            let err = (size - target).abs();
            if err < best.1 {
                best = (dn, err);
            }
        }
    }
    best.0
}

fn dn_from_od_mm(od_mm: f64) -> Option<u32> {
    STANDARD_DNS
        .iter()
        .copied()
        .find(|&dn| catalog_od_mm(dn).is_some_and(|od| (od - od_mm).abs() < 0.35))
}

/// `dn_scale` is the bore on the DN scale, where one inch counts as 25.
fn match_bore(bore_mm: f64, dn_scale: f64, nominal: Option<u32>) -> (u32, BoreMatch) {
    let as_od = dn_from_od_mm(bore_mm);
    match (nominal, as_od) {
        (Some(dn), Some(other)) if dn != other => (dn, BoreMatch::Ambiguous(other)),
        (Some(dn), _) => (dn, BoreMatch::Nominal),
        (None, Some(dn)) => (dn, BoreMatch::OutsideDiameter),
        (None, None) => (closest_dn(dn_scale, |dn| Some(f64::from(dn))), BoreMatch::Nearest),
    }
}

/// Map a nominal bore in inches (NPS) to a catalog DN.
pub(crate) fn dn_from_bore_inches(nps: f64) -> (u32, BoreMatch) {
    let nominal = STANDARD_DNS
        .iter()
        .copied()
        .find(|&dn| nps_from_dn(dn).is_some_and(|n| (n - nps).abs() < 0.01));
    match_bore(nps * 25.4, nps * 25.0, nominal)
}

/// Map a nominal bore in millimetres to a catalog DN. Files write either the DN or the
/// NPS converted at 25.4 mm/in, the latter sometimes rounded to a whole millimetre.
pub(crate) fn dn_from_bore_mm(bore_mm: f64) -> (u32, BoreMatch) {
    let tol = if bore_mm.fract() == 0.0 { 0.5 } else { 0.06 };
    let nominal = STANDARD_DNS
        .iter()
        .copied()
        .find(|&dn| (f64::from(dn) - bore_mm).abs() < 0.06)
        .or_else(|| {
            STANDARD_DNS
                .iter()
                .copied()
                .find(|&dn| nps_from_dn(dn).is_some_and(|n| (n * 25.4 - bore_mm).abs() < tol))
        });
    match_bore(bore_mm, bore_mm, nominal)
}

/// Catalog schedules in order of preference when several have the same wall.
const SCHEDULES: &[&str] = &[
    "40", "80", "STD", "XS", "10", "20", "30", "60", "100", "120", "140", "160", "XXS", "10S",
    "5S", "5",
];

/// Closest catalog wall of a size, as `(schedule, wall_mm)`.
pub(crate) fn closest_schedule(dn: u32, wall_mm: f64) -> Option<(&'static str, f64)> {
    let mut best: Option<(&'static str, f64)> = None;
    for &schedule in SCHEDULES {
        let Some(dim) = lookup_pipe(dn, schedule) else {
            continue;
        };
        let wall = dim.wall_m * 1000.0;
        if best.is_none_or(|(_, b)| (wall - wall_mm).abs() < (b - wall_mm).abs() - 1e-9) {
            best = Some((schedule, wall));
        }
    }
    best
}

/// Files round walls to 0.1 mm, and editions of B36.10M differ by up to 0.03 mm.
pub(crate) const WALL_ROUNDING_MM: f64 = 0.08;

/// Catalog pipe that stands in for a source section.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct CatalogMatch {
    pub dn: u32,
    pub schedule: String,
    pub od_mm: f64,
    pub wall_mm: f64,
    /// OD and wall agree with the source within rounding.
    pub exact: bool,
}

/// Map a source outside diameter and wall (mm) to the closest catalog pipe: OD first, then wall.
pub(crate) fn nearest_catalog_pipe(od_mm: f64, wall_mm: f64) -> CatalogMatch {
    let dn = closest_dn(od_mm, catalog_od_mm);
    let cat_od = catalog_od_mm(dn).unwrap_or(0.0);
    let (schedule, cat_wall) = closest_schedule(dn, wall_mm).unwrap_or(("STD", 0.0));
    // The catalog rounds large sizes to 0.1 mm where the standard rounds to 1 mm.
    let od_ok = (cat_od - od_mm).abs() <= (0.0015 * od_mm).max(0.06);
    CatalogMatch {
        dn,
        schedule: schedule.to_string(),
        od_mm: cat_od,
        wall_mm: cat_wall,
        exact: od_ok && wall_mm > 0.0 && (cat_wall - wall_mm).abs() <= WALL_ROUNDING_MM,
    }
}

/// Ensure the network is connected (retaining the largest component if multiple exist),
/// has at least one fixed-head hydraulic boundary (`Reservoir`), and has at least one
/// structural support so that `piping_ir::validate_network` passes cleanly.
pub(crate) fn finalize_network(
    net: &mut PipingNetwork,
    warnings: &mut Vec<ImportWarning>,
    design_pressure_pa: f64,
    keep_disconnected: bool,
) {
    // 1. Remove any degenerate zero-length or self-loop edges, and orphan nodes.
    let node_pos: HashMap<NodeId, Vec3> = net.nodes.iter().map(|n| (n.id, n.position)).collect();
    let before_edges = net.edges.len();
    net.edges.retain(|e| {
        if e.from == e.to {
            return false;
        }
        match (node_pos.get(&e.from), node_pos.get(&e.to)) {
            (Some(&a), Some(&b)) => norm3(sub3(b, a)) > 1e-5,
            _ => false,
        }
    });
    if net.edges.len() < before_edges {
        warnings.push(ImportWarning::new(
            "degenerateEdge",
            format!(
                "Removed {} zero-length or self-loop edge(s)",
                before_edges - net.edges.len()
            ),
            None,
        ));
    }

    let mut referenced: HashSet<NodeId> = HashSet::new();
    for e in &net.edges {
        referenced.insert(e.from);
        referenced.insert(e.to);
    }
    net.nodes.retain(|n| referenced.contains(&n.id));

    if net.nodes.is_empty() || net.edges.is_empty() {
        return;
    }

    // 2. Check connectivity; if multiple components exist, keep the largest connected component.
    let mut adj: HashMap<NodeId, Vec<NodeId>> = HashMap::new();
    for e in &net.edges {
        adj.entry(e.from).or_default().push(e.to);
        adj.entry(e.to).or_default().push(e.from);
    }

    let mut visited: HashSet<NodeId> = HashSet::new();
    let mut components: Vec<HashSet<NodeId>> = Vec::new();
    for n in &net.nodes {
        if !visited.insert(n.id) {
            continue;
        }
        let mut comp = HashSet::new();
        let mut queue = VecDeque::new();
        comp.insert(n.id);
        queue.push_back(n.id);
        while let Some(u) = queue.pop_front() {
            if let Some(nbs) = adj.get(&u) {
                for &v in nbs {
                    if visited.insert(v) {
                        comp.insert(v);
                        queue.push_back(v);
                    }
                }
            }
        }
        components.push(comp);
    }

    if components.len() > 1 && keep_disconnected {
        warnings.push(ImportWarning::new(
            "disconnectedComponents",
            format!("Preserved {} independent structural components; hydraulics requires a connected network", components.len()),
            None,
        ));
        for component in &components {
            let nodes: Vec<_> = net.nodes.iter().filter(|n| component.contains(&n.id)).collect();
            if nodes.iter().all(|n| n.support == SupportKind::Free) {
                warnings.push(ImportWarning::new(
                    "ciiUnrestrainedComponent",
                    format!(
                        "A disconnected component ({} nodes) has no structural supports",
                        component.len()
                    ),
                    None,
                ));
                continue;
            }
            // Collinear translations alone cannot prevent spin about the run.
            // A CNODE may tie this group to another component, so do not infer
            // a free rotation from pipe connectivity alone in that case.
            let linked = net.stress_data.node_links.iter()
                .any(|l| component.contains(&l.a) || component.contains(&l.b));
            if linked || nodes.iter().any(|n| {
                matches!(n.support, SupportKind::Anchor)
                    || matches!(n.support, SupportKind::Flexible { k_rot_knm_rad, .. }
                        if k_rot_knm_rad.iter().any(|&k| k != 0.0))
                    || net.stress_data.fixed_dofs.get(&n.id).is_some_and(|d| d[3..].contains(&true))
            }) {
                continue;
            }
            let origin = nodes[0].position;
            let Some(axis) = nodes.iter().map(|n| sub3(n.position, origin))
                .find(|&v| norm3(v) > 1e-9) else { continue };
            if nodes.iter().all(|n| norm3(cross3(axis, sub3(n.position, origin))) <= 1e-9 * norm3(axis)) {
                let mut ids: Vec<_> = component.iter().copied().collect();
                ids.sort_unstable();
                let mut names = ids.iter().take(8).map(|id| format!("N{id}")).collect::<Vec<_>>().join(", ");
                if ids.len() > 8 {
                    names.push_str(", …");
                }
                warnings.push(ImportWarning::new(
                    "ciiFreeRotation",
                    format!("Separate straight run ({names}) has no rotational restraint. Check its connections and rotation about the pipe axis in the source model."),
                    None,
                ));
            }
        }
    } else if components.len() > 1 {
        let best_idx = components
            .iter()
            .enumerate()
            .max_by_key(|(_, c)| c.len())
            .map(|(i, _)| i)
            .unwrap_or(0);
        let keep = &components[best_idx];
        let dropped_nodes = net.nodes.len() - keep.len();
        net.nodes.retain(|n| keep.contains(&n.id));
        net.edges
            .retain(|e| keep.contains(&e.from) && keep.contains(&e.to));
        warnings.push(ImportWarning::new(
            "disconnectedComponents",
            format!(
                "Kept largest connected component ({} nodes); dropped {} disconnected component(s) ({} nodes)",
                keep.len(),
                components.len() - 1,
                dropped_nodes
            ),
            None,
        ));
    }

    // Compute node degrees for choosing boundary nodes.
    let mut degree: HashMap<NodeId, usize> = HashMap::new();
    for e in &net.edges {
        *degree.entry(e.from).or_insert(0) += 1;
        *degree.entry(e.to).or_insert(0) += 1;
    }

    // 3. Ensure at least one structural support.
    let has_support = net
        .nodes
        .iter()
        .any(|n| !matches!(n.support, SupportKind::Free));
    if !has_support {
        let pick_idx = net
            .nodes
            .iter()
            .position(|n| degree.get(&n.id).copied().unwrap_or(0) == 1)
            .unwrap_or(0);
        let node_id = net.nodes[pick_idx].id;
        net.nodes[pick_idx].support = SupportKind::Anchor;
        warnings.push(ImportWarning::new(
            "assumedSupport",
            format!(
                "No structural supports found in file; assigned default Anchor at node {}",
                node_id
            ),
            None,
        ));
    }

    // 4. Ensure at least one fixed-head hydraulic boundary (Reservoir or Tank).
    let has_fixed_head = net.nodes.iter().any(|n| {
        matches!(
            n.hydraulic,
            HydraulicNodeKind::Reservoir { .. } | HydraulicNodeKind::Tank { .. }
        )
    });
    if !has_fixed_head {
        // Prefer a degree-1 anchored endpoint, then any degree-1 endpoint, then first node.
        let pick_idx = net
            .nodes
            .iter()
            .position(|n| {
                degree.get(&n.id).copied().unwrap_or(0) == 1
                    && matches!(n.support, SupportKind::Anchor)
            })
            .or_else(|| {
                net.nodes
                    .iter()
                    .position(|n| degree.get(&n.id).copied().unwrap_or(0) == 1)
            })
            .unwrap_or(0);
        let z = net.nodes[pick_idx].position[2];
        let pressure_head = if design_pressure_pa > 0.0 {
            pa_to_head_m(design_pressure_pa, net.fluid.density_kg_m3)
        } else {
            30.0
        };
        let total_head_m = ((z + pressure_head) * 1000.0).round() / 1000.0;
        let node_id = net.nodes[pick_idx].id;
        net.nodes[pick_idx].hydraulic = HydraulicNodeKind::Reservoir { total_head_m };
        warnings.push(ImportWarning::new(
            "assumedHydraulicBoundary",
            format!(
                "Assigned default Reservoir boundary (total head {:.2} m) at node {}",
                total_head_m, node_id
            ),
            None,
        ));
    }
}

/// Build an [`ImportSummary`] from a finalized [`PipingNetwork`] and parser metadata.
pub(crate) fn build_summary(
    net: &PipingNetwork,
    format: ImportFormat,
    source_units: String,
    pipeline_references: Vec<String>,
    component_count: usize,
    reducer_count: usize,
    skipped_components: usize,
) -> ImportSummary {
    let mut bend_count = 0usize;
    let mut valve_count = 0usize;
    let mut total_length_m = 0.0_f64;
    let mut dns = BTreeSet::new();

    for e in &net.edges {
        if let Some(len) = net.edge_length(e) {
            total_length_m += len;
        }
        match &e.kind {
            EdgeKind::Pipe {
                dn, bend_radius_m, ..
            } => {
                dns.insert(*dn);
                if bend_radius_m.is_some() {
                    bend_count += 1;
                }
            }
            EdgeKind::Valve { dn, .. } => {
                dns.insert(*dn);
                valve_count += 1;
            }
            EdgeKind::Pump { dn, .. } => {
                dns.insert(*dn);
            }
        }
    }

    let support_count = net
        .nodes
        .iter()
        .filter(|n| !matches!(n.support, SupportKind::Free))
        .count();

    ImportSummary {
        format,
        source_units,
        pipeline_references,
        component_count,
        node_count: net.nodes.len(),
        edge_count: net.edges.len(),
        support_count,
        bend_count,
        valve_count,
        reducer_count,
        skipped_components,
        total_length_m: (total_length_m * 1e6).round() / 1e6,
        dns_used: dns.into_iter().collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use piping_ir::validate_network;

    #[test]
    fn detect_format_distinguishes_pcf_and_cii() {
        let pcf = "ISOGEN-FILES ISOGEN.FLS\nUNITS-BORE MM\nUNITS-CO-ORDS MM\nPIPE\n    END-POINT 0 0 0 100\n    END-POINT 1000 0 0 100\n";
        assert_eq!(detect_format(pcf), Some(ImportFormat::Pcf));

        let cii = "#$ VERSION\n     5    11  1256\n#$ ELEMENTS\n";
        assert_eq!(detect_format(cii), Some(ImportFormat::Cii));

        assert_eq!(detect_format("hello world\nnothing here\n"), None);
    }

    #[test]
    fn detect_and_import_dispatches_cleanly() {
        let pcf = "UNITS-BORE MM\nUNITS-CO-ORDS MM\nPIPELINE-REFERENCE LINE-1\nPIPE\n    END-POINT 0 0 0 100\n    END-POINT 5000 0 0 100\nSUPPORT\n    CO-ORDS 0 0 0 100\n    NAME ANC-1\n";
        let res = detect_and_import(pcf).expect("auto-detect PCF");
        assert_eq!(res.summary.format, ImportFormat::Pcf);
        assert!(validate_network(&res.network).is_ok());

        assert!(detect_and_import("not a valid file").is_err());
    }
}
