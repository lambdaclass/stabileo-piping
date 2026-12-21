//! Source-unit records with no solver equivalent. Keep an empty slot on
//! malformed data so 1-based pointers never shift to a different element.
use super::{parse_numbers, CiiRaw, ImportWarning, RawSection};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiiExpansionJoint {
    pub axial_stiffness: f64,
    pub transverse_stiffness: f64,
    pub bending_stiffness: f64,
    pub torsional_stiffness: f64,
    pub effective_bellows_diameter: f64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiiUniformLoad {
    /// Global components in the source frame. No conversion to nodal loads.
    pub components: [f64; 3],
    /// True for accelerations in g, false for force per length.
    pub in_g: bool,
}

pub(super) fn joints(
    sections: &BTreeMap<String, RawSection>,
    warnings: &mut Vec<ImportWarning>,
) -> Vec<Option<CiiExpansionJoint>> {
    let Some(section) = sections.get("EXPJT") else {
        return Vec::new();
    };
    section.lines.iter().enumerate().map(|(i, line)| {
        let values = parse_numbers(line);
        if let &[axial_stiffness, transverse_stiffness, bending_stiffness,
            torsional_stiffness, effective_bellows_diameter] = values.as_slice() {
            Some(CiiExpansionJoint { axial_stiffness, transverse_stiffness, bending_stiffness,
                torsional_stiffness, effective_bellows_diameter })
        } else {
            warnings.push(ImportWarning::new("ciiExpansionJointFields",
                format!("EXPJT record {} needs five numeric fields. Record ignored.", i + 1),
                Some(section.start_line + i)));
            None
        }
    }).collect()
}

pub(super) fn uniform(
    sections: &BTreeMap<String, RawSection>,
    warnings: &mut Vec<ImportWarning>,
) -> Vec<Option<[CiiUniformLoad; 9]>> {
    let Some(section) = sections.get("UNIFORM") else {
        return Vec::new();
    };
    section.lines.chunks(6).enumerate().map(|(i, lines)| {
        // Each group of four can straddle two 6G13.6 lines.
        let rows = lines.iter().map(|line| parse_numbers(line)).collect::<Vec<_>>();
        let data = rows.iter().flatten().copied().collect::<Vec<_>>();
        if rows.len() != 6 || rows.iter().any(|r| r.len() != 6)
            || data.chunks_exact(4).any(|v| !matches!(v[3], 0.0 | 1.0))
        {
            warnings.push(ImportWarning::new("ciiUniformFields",
                format!("UNIFORM block {} requires nine XYZ vectors with 0/1 G flags in six rows. Block ignored.", i + 1),
                Some(section.start_line + 6 * i)));
            return None;
        }
        Some(std::array::from_fn(|j| {
            let k = j * 4;
            CiiUniformLoad { components: [data[k], data[k + 1], data[k + 2]], in_g: data[k + 3] == 1.0 }
        }))
    }).collect()
}

pub(super) fn report_losses(raw: &CiiRaw, warnings: &mut Vec<ImportWarning>) {
    for e in &raw.elements {
        let (from, to) = (e.from, e.to);
        let joint = e.aux.expansion_joint;
        if joint != 0 {
            let status = if raw
                .expansion_joints
                .get(joint - 1)
                .is_some_and(Option::is_some)
            {
                "raw record only"
            } else {
                "missing or invalid record"
            };
            warnings.push(ImportWarning::new("ciiExpansionJointLoss",
                format!("EXPJT {joint} on {from}-{to} ({status}). Expansion joint stiffness, bellows area and pressure thrust are absent from analysis and re-export. Verify the structural model before use."),
                Some(e.line)));
        }
        let block = e.aux.uniform;
        if block != 0 {
            let status = match raw.uniform_blocks.get(block - 1).and_then(Option::as_ref) {
                None => "missing or invalid record".into(),
                Some(vectors) => {
                    let active = vectors
                        .iter()
                        .enumerate()
                        .filter(|(_, v)| v.components != [0.0; 3])
                        .map(|(j, v)| {
                            format!("U{} {}", j + 1, if v.in_g { "g" } else { "force/length" })
                        })
                        .collect::<Vec<_>>();
                    if active.is_empty() {
                        "zero vectors".into()
                    } else {
                        active.join(", ")
                    }
                }
            };
            warnings.push(ImportWarning::new("ciiUniformLoadLoss",
                format!("UNIFORM {block} on {from}-{to} ({status}). Distributed loads are absent from analysis and re-export. No equivalent nodal forces were assumed."),
                Some(e.line)));
        }
    }
}

/// Source-only evidence. Slots and element references stay in the original
/// file frame even if the reviewer aligns the imported network by translation.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SourceRecords {
    pub z_up: Option<bool>,
    pub units: Option<[f64; 22]>,
    pub unit_labels: Vec<String>,
    pub expansion_joints: Vec<Option<CiiExpansionJoint>>,
    pub uniform_blocks: Vec<Option<[CiiUniformLoad; 9]>>,
    pub assignments: Vec<Assignment>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Assignment {
    pub line: usize,
    pub from: usize,
    pub to: usize,
    pub expansion_joint: usize,
    pub uniform: usize,
}

impl SourceRecords {
    pub(super) fn capture(raw: &CiiRaw) -> Option<Self> {
        let assignments: Vec<_> = raw
            .elements
            .iter()
            .filter(|e| e.aux.expansion_joint != 0 || e.aux.uniform != 0)
            .map(|e| Assignment {
                line: e.line,
                from: e.from,
                to: e.to,
                expansion_joint: e.aux.expansion_joint,
                uniform: e.aux.uniform,
            })
            .collect();
        if assignments.is_empty()
            && raw.expansion_joints.is_empty()
            && raw.uniform_blocks.is_empty()
        {
            return None;
        }
        Some(Self {
            z_up: raw.z_up,
            units: raw.units,
            unit_labels: raw.unit_labels.clone(),
            expansion_joints: raw.expansion_joints.clone(),
            uniform_blocks: raw.uniform_blocks.clone(),
            assignments,
        })
    }
}
