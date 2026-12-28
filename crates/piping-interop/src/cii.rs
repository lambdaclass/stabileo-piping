//! CAESAR II Neutral File (`.cii`) parser and importer.
//!
//! Parses CAESAR II fixed-layout neutral files (`#$ VERSION`, `#$ CONTROL`, `#$ ELEMENTS`,
//! `#$ AUX_DATA`, `#$ BEND`, `#$ RESTRANT`, `#$ DISPLMNT`, `#$ FORCMNT`, `#$ UNIFORM`, `#$ WIND`,
//! `#$ RIGID`, `#$ SIF&TEES`, `#$ ALLOWBLS`, `#$ REDUCERS`, `#$ MISCEL_1`, `#$ COORDS`, `#$ UNITS`)
//! and converts them into a validated [`piping_ir::PipingNetwork`].

mod auxiliary;
mod support_loss;
pub(crate) mod titles;
pub use auxiliary::{Assignment, CiiExpansionJoint, CiiUniformLoad, SourceRecords};

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

use piping_ir::{
    units::GRAVITY, BranchType, EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, NodeId,
    OperatingCondition, PipingEdge, PipingNetwork, PipingNode, StressBendArc, StressEdgeCase,
    StressModelData, StressSection, SupportKind, Vec3,
};
use piping_ir::model::CiiBendGeometry;
use serde::{Deserialize, Serialize};

use crate::{
    add3, axis_of, build_summary, dot3, finalize_network, mul3, nearest_catalog_pipe, norm3,
    sub3, ImportFormat, ImportResult, ImportWarning,
};

const ELEMENT_LINES: usize = 15;
const DISPLACEMENT_LINES: usize = 10;
const FORCE_LINES: usize = 10;
const PACKED: usize = 6;
const EXECUTION_LINES: usize = 4;
const NOZZLE_LINES: usize = 4;
const HANGER_LINES: usize = 4;

/// Neutral-file marker of a free component in a displacement vector.
pub(crate) const FREE_DOF: f64 = 9999.99;

pub(crate) fn displacement_specified(value: f64) -> bool {
    (value - FREE_DOF).abs() > 1e-6
}
const M_PER_IN: f64 = 0.0254;
const KPA_PER_PSI: f64 = 6.894757;
const KG_M3_PER_LB_IN3: f64 = 27_679.9;
const N_PER_LBF: f64 = 4.448222;
const NM_PER_IN_LB: f64 = 0.1129848;
/// CAESAR II rigid stiffness is 1e12 lb/in or in-lb/deg; values below this are flexible stiffnesses.
const RIGID_ENGLISH: f64 = 1.0e11;
const RIGID_STIFFNESS_KN_M: f64 = 1.0e9;
const DEFAULT_INSULATION_DENSITY: f64 = 130.0;
const DEFAULT_ROUGHNESS_M: f64 = 4.5e-5;
/// Temperatures smaller than this magnitude are CAESAR II direct thermal strains (mm/mm or in/in).
const THERMAL_STRAIN_THRESHOLD: f64 = 0.1;
const CLOSURE_NOTE_M: f64 = 0.001;
/// Largest separation for reading a rigid connecting-node restraint as a node link.
pub(crate) const CNODE_COINCIDENCE_M: f64 = 1e-4;

/// Length, as a fraction of the pipe OD, below which a straight element or a bend's leftover
/// tangent is not modeled as a beam. Its bending stiffness grows as 1/L³: a 0.5 mm element
/// on a DN 250 pipe is about 1e10 times stiffer than a 1 m one, adds nothing to the
/// system's flexibility and takes the stiffness matrix past double-precision conditioning
/// (real CAESAR II models carry such elements from rounding a fitting length to the mm).
const NEGLIGIBLE_LENGTH_OD: f64 = 0.01;

const ENGLISH_UNITS: [f64; 22] = [
    1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 0.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0,
    1.0, 1.0, 1.0,
];

// Indices into the 22-element CAESAR II `UNITS` factor array.
const U_LENGTH: usize = 0;
const U_FORCE: usize = 1;
const U_MOMENT: usize = 3;
const U_TEMP_SCALE: usize = 6;
const U_TEMP_OFFSET: usize = 7;
const U_PRESSURE: usize = 8;
const U_MODULUS: usize = 9;
const U_PIPE_DENSITY: usize = 10;
const U_INS_DENSITY: usize = 11;
const U_FLUID_DENSITY: usize = 12;
const U_STIFFNESS: usize = 13;
const U_ROT_STIFFNESS: usize = 14;
const U_DIAMETER: usize = 20;
const U_WALL: usize = 21;

const LENGTH_M_TABLE: &[(f64, f64)] = &[
    (25.4, 0.001),
    (2.54, 0.01),
    (0.0254, 1.0),
    (1.0, M_PER_IN),
    (1.0 / 12.0, 0.3048),
];
const PRESSURE_KPA_TABLE: &[(f64, f64)] = &[
    (0.0689476, 100.0),
    (6.89476, 1.0),
    (0.00689476, 1000.0),
    (1.0, KPA_PER_PSI),
    (0.0703070, 98.0665),
];
const FORCE_N_TABLE: &[(f64, f64)] = &[
    (4.448222, 1.0),
    (0.004448222, 1000.0),
    (1.0, N_PER_LBF),
    (0.4535924, 9.80665),
];
const MOMENT_NM_TABLE: &[(f64, f64)] = &[
    (0.1129848, 1.0),
    (112.9848, 0.001),
    (1.0, NM_PER_IN_LB),
    (1.0 / 12.0, 1.355818),
];
const DENSITY_KG_M3_TABLE: &[(f64, f64)] = &[
    (0.0276799, 1.0e6),
    (27_679.9, 1.0),
    (27.6799, 1000.0),
    (1.0, KG_M3_PER_LB_IN3),
];

fn near(a: f64, b: f64) -> bool {
    b.abs() > 1e-12 && ((a / b) - 1.0).abs() < 2e-3
}

fn convert_unit(v: f64, factor: f64, table: &[(f64, f64)], si_per_english: f64) -> f64 {
    if let Some(&(_, mult)) = table.iter().find(|&&(k, _)| near(factor, k)) {
        v * mult
    } else if factor.abs() > 1e-12 {
        (v / factor) * si_per_english
    } else {
        v * si_per_english
    }
}

fn round_dec(v: f64, decimals: i32) -> f64 {
    let scale = 10_f64.powi(decimals);
    (v * scale).round() / scale
}

// ---------------------------------------------------------------------------
// Raw CAESAR II Neutral File AST & parser
// ---------------------------------------------------------------------------

/// 1-based auxiliary pointers on a CAESAR II element (`0` means unused).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CiiAuxPointers {
    pub bend: usize,
    pub rigid: usize,
    pub expansion_joint: usize,
    pub restraint: usize,
    pub displacement: usize,
    pub force: usize,
    pub uniform: usize,
    pub wind: usize,
    pub offset: usize,
    pub allowable: usize,
    pub sif: usize,
    pub node_name: usize,
    pub reducer: usize,
    pub flange: usize,
    pub equipment: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiiElement {
    pub index: usize,
    pub line: usize,
    pub from: usize,
    pub to: usize,
    pub delta: [f64; 3],
    pub od: f64,
    pub wall: f64,
    pub insulation: f64,
    pub corrosion: f64,
    pub temperatures: [f64; 9],
    pub pressures: [f64; 9],
    pub modulus: f64,
    pub poisson: f64,
    pub pipe_density: f64,
    pub insulation_density: f64,
    pub fluid_density: f64,
    pub aux: CiiAuxPointers,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiiBendNode {
    pub angle: f64,
    pub node: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiiBend {
    pub radius: f64,
    pub bend_type: f64,
    #[serde(default)]
    pub auxiliary_parameters: bool,
    /// Flexibility factor k entered on the bend (CAESAR II's KFACTOR).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flexibility_factor: Option<f64>,
    /// Number of miter joints (CAESAR II's NUM_MITER), read from the XML input export only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub miter_joints: Option<u32>,
    pub nodes: Vec<CiiBendNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiiRigid {
    pub weight: f64,
    pub rigid_type: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiiRestraint {
    pub node: usize,
    pub restraint_type: i32,
    pub stiffness: f64,
    pub gap: f64,
    pub friction: f64,
    pub connecting_node: usize,
    pub cosines: [f64; 3],
    pub tag: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CiiSif {
    pub node: usize,
    pub sif_type: i32,
    pub stated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiiReducer {
    pub od: f64,
    pub wall: f64,
    #[serde(default)]
    pub transition_parameters: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiiHanger {
    pub node: usize,
    pub rate: f64,
    pub cold_load: f64,
    pub hot_load: f64,
    pub count: usize,
    pub connecting_node: usize,
    pub tag: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiiDisplacement {
    pub node: usize,
    pub held: [bool; 6],
    pub moved: bool,
    pub vectors: Vec<[f64; 6]>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiiForce {
    pub node: usize,
    pub vectors: Vec<[f64; 6]>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiiAllowable {
    pub sc: f64,
    pub sh: f64,
    pub values: Vec<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiiCoord {
    pub node: usize,
    pub at: [f64; 3],
}

/// Raw parsed representation of a CAESAR II neutral file (`.cii`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiiRaw {
    pub version: Option<f64>,
    pub elements: Vec<CiiElement>,
    pub bends: Vec<CiiBend>,
    pub rigids: Vec<CiiRigid>,
    pub restraints: Vec<Vec<CiiRestraint>>,
    pub sifs: Vec<Vec<CiiSif>>,
    pub displacements: Vec<CiiDisplacement>,
    pub forces: Vec<CiiForce>,
    /// Parsed EXPJT records in file units. None reserves an invalid slot.
    #[serde(default)]
    pub expansion_joints: Vec<Option<CiiExpansionJoint>>,
    /// UNIFORM auxiliary blocks in file units and axes, including the G flags.
    #[serde(default)]
    pub uniform_blocks: Vec<Option<[CiiUniformLoad; 9]>>,
    /// Components for older readers. Use uniform_blocks for assignments and units.
    pub uniform_loads: Vec<[f64; 3]>,
    pub wind_records: Vec<Vec<f64>>,
    pub allowables: Vec<CiiAllowable>,
    pub reducers: Vec<CiiReducer>,
    pub hangers: Vec<CiiHanger>,
    pub z_up: Option<bool>,
    pub ambient: Option<f64>,
    pub units: Option<[f64; 22]>,
    pub unit_labels: Vec<String>,
    pub coords: Vec<CiiCoord>,
    pub sections: BTreeMap<String, usize>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub format_warnings: Vec<ImportWarning>,
}

impl CiiRaw {
    /// Axis used by geometry import, including the restraint-code fallback.
    pub fn is_y_up(&self) -> bool {
        if let Some(z_up) = self.z_up {
            return !z_up;
        }
        let mut votes_y = 0usize;
        let mut votes_z = 0usize;
        for r in self.restraints.iter().flatten() {
            if matches!(r.restraint_type, 3 | 14 | 17) {
                votes_y += 1;
            }
            if matches!(r.restraint_type, 4 | 15 | 18) {
                votes_z += 1;
            }
        }
        votes_z <= votes_y
    }
}

/// Zero-dependency scanner matching `[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[EeDd][-+]?\d+)?`.
fn parse_numbers(line: &str) -> Vec<f64> {
    // FORTRAN 2X,6G13.6 fields can touch. A scanner cannot tell e.g. an exponent
    // from an unsigned number that occupies its entire following field.
    let line = line.trim_end_matches(' ');
    if line.starts_with("  ")
        && line.is_ascii()
        && line.len() > 2
        && (line.len() - 2).is_multiple_of(13)
    {
        let fields: Option<Vec<f64>> = line.as_bytes()[2..]
            .as_chunks::<13>()
            .0
            .iter()
            .map(|field| {
                let token = std::str::from_utf8(field).ok()?.trim();
                token
                    .replace(['D', 'd'], "E")
                    .parse::<f64>()
                    .ok()
                    .filter(|v| v.is_finite())
            })
            .collect();
        if let Some(fields) = fields {
            return fields;
        }
    }
    let bytes = line.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;
    let mut out = Vec::new();

    while i < len {
        let b = bytes[i];
        let starts_num = b.is_ascii_digit()
            || (b == b'.' && i + 1 < len && bytes[i + 1].is_ascii_digit())
            || ((b == b'+' || b == b'-')
                && i + 1 < len
                && (bytes[i + 1].is_ascii_digit()
                    || (bytes[i + 1] == b'.' && i + 2 < len && bytes[i + 2].is_ascii_digit())));

        if !starts_num {
            i += 1;
            continue;
        }

        let start = i;
        if bytes[i] == b'+' || bytes[i] == b'-' {
            i += 1;
        }
        while i < len && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if i < len && bytes[i] == b'.' {
            i += 1;
            while i < len && bytes[i].is_ascii_digit() {
                i += 1;
            }
        }
        if i < len && matches!(bytes[i], b'e' | b'E' | b'd' | b'D') {
            let exp_pos = i;
            i += 1;
            if i < len && (bytes[i] == b'+' || bytes[i] == b'-') {
                i += 1;
            }
            let digits_start = i;
            while i < len && bytes[i].is_ascii_digit() {
                i += 1;
            }
            if i == digits_start {
                // Not a real exponent; roll back.
                i = exp_pos;
            }
        }

        let token = &line[start..i];
        let parsed = if token.contains('D') || token.contains('d') {
            token.replace(['D', 'd'], "E").parse::<f64>()
        } else {
            token.parse::<f64>()
        };
        if let Ok(val) = parsed {
            if val.is_finite() {
                out.push(val);
            }
        }
    }

    out
}

fn strip_tag_prefix(line: &str) -> String {
    let trimmed = line.trim_start();
    let digit_end = trimmed
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(trimmed.len());
    if digit_end > 0 {
        let rest = &trimmed[digit_end..];
        let rest = rest.strip_prefix(' ').unwrap_or(rest);
        rest.trim().to_string()
    } else {
        trimmed.trim().to_string()
    }
}

struct RawSection {
    start_line: usize,
    lines: Vec<String>,
}

fn split_sections(input: &str) -> BTreeMap<String, RawSection> {
    let mut sections: BTreeMap<String, RawSection> = BTreeMap::new();
    let mut current_key: Option<String> = None;

    for (k, raw) in input.split('\n').enumerate() {
        let line = raw.trim_end_matches('\r');
        if let Some(rest) = line.strip_prefix("#$ ") {
            let name = rest.trim().to_string();
            sections.insert(
                name.clone(),
                RawSection {
                    start_line: k + 2,
                    lines: Vec::new(),
                },
            );
            current_key = Some(name);
            continue;
        }
        if let Some(ref key) = current_key {
            if let Some(sec) = sections.get_mut(key) {
                sec.lines.push(line.to_string());
            }
        }
    }

    for sec in sections.values_mut() {
        while sec.lines.last().is_some_and(|l| l.trim().is_empty()) {
            sec.lines.pop();
        }
    }
    sections
}

fn parse_hangers(misc: &[String], elements: usize, nozzles: usize, count: usize) -> Vec<CiiHanger> {
    if count == 0 || misc.is_empty() {
        return Vec::new();
    }
    let packed = |n: usize| n.div_ceil(PACKED);
    let Some(mut at) = nozzles
        .checked_mul(NOZZLE_LINES)
        .and_then(|n| n.checked_add(packed(elements) + 2))
    else {
        return Vec::new();
    };
    let Some(hanger_rows) = count
        .checked_mul(HANGER_LINES + 1)
        .and_then(|n| n.checked_add(5 * packed(count)))
    else {
        return Vec::new();
    };
    if at.saturating_add(hanger_rows) > misc.len() {
        return Vec::new();
    }

    let nodes_end = (at + packed(count)).min(misc.len());
    let nodes: Vec<f64> = misc[at..nodes_end]
        .iter()
        .flat_map(|l| parse_numbers(l))
        .collect();
    at += packed(count);

    let mut data = Vec::with_capacity(count);
    for k in 0..count {
        let start = at + k * HANGER_LINES;
        let mut v = Vec::new();
        if let Some(l0) = misc.get(start) {
            v.extend(parse_numbers(l0));
        }
        if let Some(l1) = misc.get(start + 1) {
            v.extend(parse_numbers(l1));
        }
        let tag = misc
            .get(start + 2)
            .map(|l| strip_tag_prefix(l))
            .unwrap_or_default();
        data.push((v, tag));
    }
    at += count * HANGER_LINES + count;

    let read_packed = |slot: usize| -> Vec<f64> {
        let s = at + slot * packed(count);
        let e = (s + packed(count)).min(misc.len());
        if s >= misc.len() {
            return Vec::new();
        }
        misc[s..e].iter().flat_map(|l| parse_numbers(l)).collect()
    };
    let counts = read_packed(0);
    let connecting = read_packed(3);

    data.into_iter()
        .enumerate()
        .map(|(k, (v, tag))| CiiHanger {
            node: nodes.get(k).copied().unwrap_or(0.0).round().max(0.0) as usize,
            rate: v.first().copied().unwrap_or(0.0),
            cold_load: v.get(4).copied().unwrap_or(0.0),
            hot_load: v.get(5).copied().unwrap_or(0.0),
            count: (counts.get(k).copied().unwrap_or(0.0).round().max(1.0)) as usize,
            connecting_node: connecting.get(k).copied().unwrap_or(0.0).round().max(0.0) as usize,
            tag,
        })
        .collect()
}

/// Parse a CAESAR II neutral file (`.cii`) into its raw structured sections.
pub fn parse_cii_raw(input: &str) -> CiiRaw {
    let sec_map = split_sections(input);
    let lines_of =
        |name: &str| -> &[String] { sec_map.get(name).map(|s| s.lines.as_slice()).unwrap_or(&[]) };

    let version = lines_of("VERSION")
        .first()
        .and_then(|l| parse_numbers(l).get(1).copied());
    let control: Vec<Vec<f64>> = lines_of("CONTROL")
        .iter()
        .map(|l| parse_numbers(l))
        .collect();
    let first_control = |i| {
        control
            .first()
            .and_then(|r| r.get(i))
            .copied()
            .unwrap_or(0.0) as usize
    };
    let aux_count = |i: usize| {
        control
            .get(1 + i / PACKED)
            .and_then(|r| r.get(i % PACKED))
            .copied()
            .unwrap_or(0.0) as usize
    };
    let legacy = version.is_some_and(|v| (v - 4.5).abs() < 1e-6);
    let element_lines = if legacy { 9 } else { ELEMENT_LINES };
    let bend_lines_per_block = if legacy { 2 } else { 3 };
    let compact_v12_restraints = version == Some(12.0)
        && aux_count(3) > 0
        && lines_of("RESTRANT").len() == aux_count(3).saturating_mul(12);
    let (restraint_slots, restraint_slot_lines) = if legacy {
        (4, 2)
    } else if compact_v12_restraints {
        (6, 2)
    } else {
        (6, 4)
    };
    let rigid_fields = match version {
        Some(4.5 | 12.0) => 1,
        _ => 2,
    };
    let (allowable_lines, allowable_fields) = if version.is_some_and(|v| v >= 14.0) {
        (28, 168)
    } else {
        (26, 153)
    };
    let sif_slot_lines = if version.is_some_and(|v| v >= 13.0) {
        7
    } else {
        5
    };
    let reducer_lines = if version.is_some_and(|v| v >= 13.0) {
        2
    } else {
        1
    };
    let mut format_warnings = Vec::new();
    if compact_v12_restraints {
        format_warnings.push(ImportWarning::new(
            "ciiCompactRestraints",
            "Used the two-line v12 restraint slots based on the CONTROL count",
            sec_map.get("RESTRANT").map(|section| section.start_line),
        ));
    }
    for (section, width, count) in [
        ("ELEMENTS", element_lines, first_control(0)),
        ("BEND", bend_lines_per_block, aux_count(0)),
        ("RIGID", 1, aux_count(1)),
        ("EXPJT", 1, aux_count(2)),
        ("UNIFORM", 6, aux_count(6)),
        (
            "RESTRANT",
            restraint_slots * restraint_slot_lines,
            aux_count(3),
        ),
        ("DISPLMNT", 2 * DISPLACEMENT_LINES, aux_count(4)),
        ("FORCMNT", 2 * FORCE_LINES, aux_count(5)),
        ("SIF&TEES", 2 * sif_slot_lines, aux_count(10)),
        ("ALLOWBLS", allowable_lines, aux_count(9)),
        ("REDUCERS", reducer_lines, first_control(4)),
    ] {
        let actual = lines_of(section).len();
        if actual % width != 0 || (count > 0 && count.saturating_mul(width) != actual) {
            format_warnings.push(ImportWarning::new("ciiRecordCount",
                format!("{section} has {actual} lines (expected {width} per record, CONTROL count {count})"),
                sec_map.get(section).map(|section| section.start_line)));
        }
    }

    // ELEMENTS
    let mut elements = Vec::new();
    let mut extra_element_inputs = false;
    if let Some(el_sec) = sec_map.get("ELEMENTS") {
        let mut i = 0usize;
        while i + element_lines <= el_sec.lines.len() {
            let b = &el_sec.lines[i..i + element_lines];
            let r0 = parse_numbers(&b[0]);
            let r1 = parse_numbers(&b[1]);
            let r2 = parse_numbers(&b[2]);
            let r3 = parse_numbers(&b[3]);
            let r4 = parse_numbers(&b[4]);
            let r5 = parse_numbers(&b[5]);
            extra_element_inputs |= r5
                .get(2..)
                .is_some_and(|values| values.iter().any(|&v| v != 0.0))
                || (!legacy
                    && b[6..9]
                        .iter()
                        .flat_map(|line| parse_numbers(line))
                        .any(|v| v != 0.0));

            let mut pointers = Vec::with_capacity(15);
            let aux_start = if legacy { 6 } else { 12 };
            for line in &b[aux_start..] {
                pointers.extend(parse_numbers(line));
            }
            if [r0.len(), r1.len(), r2.len(), r3.len(), r4.len(), r5.len()]
                .iter()
                .any(|&width| width != 6)
                || pointers.len() < 13
                || r0.iter().take(2).any(|&id| id <= 0.0 || id.fract() != 0.0)
            {
                format_warnings.push(ImportWarning::new(
                    "ciiElementFields",
                    format!(
                        "ELEMENTS record {} has unexpected numeric field counts",
                        elements.len() + 1
                    ),
                    Some(el_sec.start_line + i),
                ));
            }
            let ptr = |idx: usize| -> usize {
                pointers.get(idx).copied().unwrap_or(0.0).round().max(0.0) as usize
            };

            let temps = std::array::from_fn(|k| {
                if k < 3 { r1.get(3 + k) } else { r2.get(k - 3) }
                    .copied()
                    .unwrap_or(0.0)
            });
            let press = std::array::from_fn(|k| {
                if k < 6 { r3.get(k) } else { r4.get(k - 6) }
                    .copied()
                    .unwrap_or(0.0)
            });

            elements.push(CiiElement {
                index: elements.len(),
                line: el_sec.start_line + i,
                from: r0.first().copied().unwrap_or(0.0).round().max(0.0) as usize,
                to: r0.get(1).copied().unwrap_or(0.0).round().max(0.0) as usize,
                delta: [
                    r0.get(2).copied().unwrap_or(0.0),
                    r0.get(3).copied().unwrap_or(0.0),
                    r0.get(4).copied().unwrap_or(0.0),
                ],
                od: r0.get(5).copied().unwrap_or(0.0),
                wall: r1.first().copied().unwrap_or(0.0),
                insulation: r1.get(1).copied().unwrap_or(0.0),
                corrosion: r1.get(2).copied().unwrap_or(0.0),
                temperatures: temps,
                pressures: press,
                modulus: r4.get(3).copied().unwrap_or(0.0),
                poisson: r4.get(4).copied().unwrap_or(0.0),
                pipe_density: r4.get(5).copied().unwrap_or(0.0),
                insulation_density: r5.first().copied().unwrap_or(0.0),
                fluid_density: r5.get(1).copied().unwrap_or(0.0),
                aux: CiiAuxPointers {
                    bend: ptr(0),
                    rigid: ptr(1),
                    expansion_joint: ptr(2),
                    restraint: ptr(3),
                    displacement: ptr(4),
                    force: ptr(5),
                    uniform: ptr(6),
                    wind: ptr(7),
                    offset: ptr(8),
                    allowable: ptr(9),
                    sif: ptr(10),
                    node_name: ptr(11),
                    reducer: ptr(12),
                    flange: ptr(13),
                    equipment: ptr(14),
                },
            });
            i += element_lines;
        }
    }

    if extra_element_inputs {
        format_warnings.push(ImportWarning::new(
            "ciiElementOptions",
            "ELEMENTS includes mill tolerance, seam weld, hydro pressure, hot modulus or other extended data outside the structural import",
            sec_map.get("ELEMENTS").map(|section| section.start_line),
        ));
    }

    // BEND
    let mut bends = Vec::new();
    let bend_lines = lines_of("BEND");
    let mut i = 0;
    while i + bend_lines_per_block <= bend_lines.len() {
        let v: Vec<f64> = bend_lines[i..i + bend_lines_per_block]
            .iter()
            .flat_map(|l| parse_numbers(l))
            .collect();
        let mut nodes = Vec::new();
        for pair in [(2, 3), (4, 5), (6, 7)] {
            let angle = v.get(pair.0).copied().unwrap_or(0.0);
            let node = v.get(pair.1).copied().unwrap_or(0.0).round().max(0.0) as usize;
            if node > 0 {
                nodes.push(CiiBendNode { angle, node });
            }
        }
        let read_k = version.is_some_and(|v| v >= 14.0);
        bends.push(CiiBend {
            radius: v.first().copied().unwrap_or(0.0),
            bend_type: v.get(1).copied().unwrap_or(0.0),
            auxiliary_parameters: v.iter().enumerate().skip(8)
                .any(|(i, &v)| !(read_k && i == 11) && v != 0.0 && v != 1.0),
            flexibility_factor: read_k.then(|| v.get(11).copied()).flatten()
                .filter(|&k| k > 0.0),
            miter_joints: None,
            nodes,
        });
        i += bend_lines_per_block;
    }

    // RIGID
    let rigids: Vec<CiiRigid> = lines_of("RIGID")
        .iter()
        .enumerate()
        .map(|(idx, line)| {
            let values = parse_numbers(line);
            if values.len() != rigid_fields {
                format_warnings.push(ImportWarning::new(
                    "ciiRigidFields",
                    format!(
                        "RIGID record {} has {} fields; expected {rigid_fields}",
                        idx + 1,
                        values.len()
                    ),
                    sec_map.get("RIGID").map(|section| section.start_line + idx),
                ));
            }
            CiiRigid {
                weight: values.first().copied().unwrap_or(-1.0),
                rigid_type: if rigid_fields == 2 {
                    values.get(1).copied().unwrap_or(0.0)
                } else {
                    0.0
                },
            }
        })
        .collect();

    // RESTRANT
    let mut restraints = Vec::new();
    let rl = lines_of("RESTRANT");
    let block_lines = restraint_slots * restraint_slot_lines;
    let mut i = 0;
    while i + block_lines <= rl.len() {
        let mut block = Vec::new();
        for k in 0..restraint_slots {
            let at = i + k * restraint_slot_lines;
            let row0 = parse_numbers(&rl[at]);
            let node = row0.first().copied().unwrap_or(0.0).round().max(0.0) as usize;
            let rtype = row0.get(1).copied().unwrap_or(0.0).round() as i32;
            if node == 0 || rtype <= 0 {
                continue;
            }
            let c = parse_numbers(&rl[at + 1]);
            block.push(CiiRestraint {
                node,
                restraint_type: rtype,
                stiffness: row0.get(2).copied().unwrap_or(0.0),
                gap: row0.get(3).copied().unwrap_or(0.0),
                friction: row0.get(4).copied().unwrap_or(0.0),
                connecting_node: row0.get(5).copied().unwrap_or(0.0).round().max(0.0) as usize,
                cosines: [
                    c.first().copied().unwrap_or(0.0),
                    c.get(1).copied().unwrap_or(0.0),
                    c.get(2).copied().unwrap_or(0.0),
                ],
                tag: if restraint_slot_lines == 2 {
                    String::new()
                } else {
                    strip_tag_prefix(&rl[at + 2])
                },
            });
        }
        restraints.push(block);
        i += block_lines;
    }

    // SIF&TEES
    let mut sifs = Vec::new();
    let sl = lines_of("SIF&TEES");
    let mut i = 0;
    while i + 2 * sif_slot_lines <= sl.len() {
        let mut slots = Vec::new();
        for at in [i, i + sif_slot_lines] {
            let nums: Vec<_> = sl[at..at + sif_slot_lines]
                .iter()
                .flat_map(|line| parse_numbers(line))
                .collect();
            let node = nums.first().copied().unwrap_or(0.0).round().max(0.0) as usize;
            if node == 0 {
                continue;
            }
            let sif_type = nums.get(1).copied().unwrap_or(0.0).round() as i32;
            let stated = nums
                .iter()
                .skip(2)
                .any(|&v| v != 0.0 && displacement_specified(v));
            slots.push(CiiSif {
                node,
                sif_type,
                stated,
            });
        }
        sifs.push(slots);
        i += 2 * sif_slot_lines;
    }

    // DISPLMNT
    let mut displacements = Vec::new();
    let dl = lines_of("DISPLMNT");
    let mut i = 0;
    while i + DISPLACEMENT_LINES <= dl.len() {
        let node = parse_numbers(&dl[i])
            .first()
            .copied()
            .unwrap_or(0.0)
            .round()
            .max(0.0) as usize;
        let mut vectors = Vec::with_capacity(9);
        let mut held = [false; 6];
        let mut moved = false;
        for row in &dl[i + 1..i + DISPLACEMENT_LINES] {
            let nums = parse_numbers(row);
            let mut vec6 = [FREE_DOF; 6];
            for k in 0..6 {
                if let Some(&val) = nums.get(k) {
                    vec6[k] = val;
                    if displacement_specified(val) {
                        held[k] = true;
                        if val != 0.0 {
                            moved = true;
                        }
                    }
                }
            }
            vectors.push(vec6);
        }
        displacements.push(CiiDisplacement {
            node,
            held,
            moved,
            vectors,
        });
        i += DISPLACEMENT_LINES;
    }

    // v12 and v13 document internal array widths of 38 and 110 respectively.
    // Both specify 55 serialized values per node: one node line and nine vectors.
    let mut forces = Vec::new();
    let fl = lines_of("FORCMNT");
    let mut i = 0;
    while i + FORCE_LINES <= fl.len() {
        let node = parse_numbers(&fl[i])
            .first()
            .copied()
            .unwrap_or(0.0)
            .round()
            .max(0.0) as usize;
        let mut vectors = Vec::with_capacity(9);
        for (slot, row) in fl[i + 1..i + FORCE_LINES].iter().enumerate() {
            let nums = parse_numbers(row);
            if nums.len() != 6 {
                format_warnings.push(ImportWarning::new(
                    "ciiForceFields",
                    format!(
                        "FORCMNT vector {} at node {node} could not be decoded; skipped the vector",
                        slot + 1
                    ),
                    sec_map
                        .get("FORCMNT")
                        .map(|section| section.start_line + i + 1 + slot),
                ));
                vectors.push([0.0; 6]);
            } else {
                vectors.push(std::array::from_fn(|k| nums[k]));
            }
        }
        forces.push(CiiForce { node, vectors });
        i += FORCE_LINES;
    }

    let expansion_joints = auxiliary::joints(&sec_map, &mut format_warnings);
    let uniform_blocks = auxiliary::uniform(&sec_map, &mut format_warnings);
    let mut uniform_loads: Vec<_> = uniform_blocks
        .iter()
        .flatten()
        .flatten()
        .map(|v| v.components)
        .collect();
    // Preserve the old unassigned three-number diagnostic, never an assigned block.
    if let [line] = lines_of("UNIFORM") {
        if let Ok(vector) = <[f64; 3]>::try_from(parse_numbers(line)) {
            uniform_loads.push(vector);
        }
    }

    // WIND
    let wind_records: Vec<Vec<f64>> = lines_of("WIND")
        .iter()
        .map(|l| parse_numbers(l))
        .filter(|v| !v.is_empty())
        .collect();

    // ALLOWBLS is retained for inspection. It does not override the solver's code tables.
    let allowables: Vec<CiiAllowable> = lines_of("ALLOWBLS")
        .chunks_exact(allowable_lines)
        .enumerate()
        .map(|(idx, chunk)| {
            let values: Vec<f64> = chunk.iter().flat_map(|l| parse_numbers(l)).collect();
            if values.len() != allowable_fields {
                format_warnings.push(ImportWarning::new(
                    "ciiAllowableFields",
                    format!(
                        "ALLOWBLS record {} has {} fields; expected {allowable_fields}",
                        idx + 1,
                        values.len()
                    ),
                    sec_map
                        .get("ALLOWBLS")
                        .map(|section| section.start_line + idx * allowable_lines),
                ));
            }
            CiiAllowable {
                sc: values.first().copied().unwrap_or(0.0),
                sh: values.get(1).copied().unwrap_or(0.0),
                values,
            }
        })
        .collect();

    // REDUCERS
    let reducers: Vec<CiiReducer> = lines_of("REDUCERS")
        .chunks_exact(reducer_lines)
        .map(|rows| {
            let v: Vec<_> = rows.iter().flat_map(|line| parse_numbers(line)).collect();
            CiiReducer {
                od: v.first().copied().unwrap_or(0.0),
                wall: v.get(1).copied().unwrap_or(0.0),
                transition_parameters: v.iter().skip(2).any(|&v| v != 0.0),
            }
        })
        .collect();

    // CONTROL & MISCEL_1
    let misc = lines_of("MISCEL_1");
    let hanger_count = first_control(2);
    let hangers = if legacy {
        Vec::new()
    } else {
        parse_hangers(misc, elements.len(), first_control(1), hanger_count)
    };
    if hangers.len() != hanger_count || hangers.iter().any(|h| h.node == 0) {
        format_warnings.push(ImportWarning::new(
            "ciiHangerRecords",
            format!("Could not read one or more of the {hanger_count} hanger records in MISCEL_1"),
            None,
        ));
    }
    if first_control(1) > 0 {
        format_warnings.push(ImportWarning::new(
            "ciiNozzleFlex",
            "Nozzle flexibility records in MISCEL_1 were not applied",
            None,
        ));
    }
    let z_up = control
        .get(2)
        .and_then(|r| r.get(5))
        .map(|&v| v.round() as i32 == 1);
    let ambient = if !legacy && misc.len() >= EXECUTION_LINES {
        parse_numbers(&misc[misc.len() - EXECUTION_LINES + 1])
            .get(2)
            .copied()
    } else {
        None
    };

    // UNITS
    let unit_lines = lines_of("UNITS");
    let factors: Vec<f64> = unit_lines
        .iter()
        .take(4)
        .flat_map(|l| parse_numbers(l))
        .collect();
    let units = if factors.len() >= 22 {
        let mut arr = [0.0; 22];
        arr.copy_from_slice(&factors[..22]);
        Some(arr)
    } else {
        None
    };
    let unit_labels: Vec<String> = unit_lines
        .iter()
        .skip(4)
        .map(|l| l.trim().to_string())
        .collect();

    // COORDS
    let coords: Vec<CiiCoord> = lines_of("COORDS")
        .iter()
        .skip(1)
        .map(|l| parse_numbers(l))
        .filter(|v| v.len() >= 4)
        .map(|v| CiiCoord {
            node: v[0].round().max(0.0) as usize,
            at: [v[1], v[2], v[3]],
        })
        .collect();

    let sections = sec_map
        .into_iter()
        .map(|(k, v)| (k, v.lines.len()))
        .collect();

    CiiRaw {
        version,
        elements,
        bends,
        rigids,
        restraints,
        sifs,
        displacements,
        forces,
        expansion_joints,
        uniform_blocks,
        uniform_loads,
        wind_records,
        allowables,
        reducers,
        hangers,
        z_up,
        ambient,
        units,
        unit_labels,
        coords,
        sections,
        format_warnings,
    }
}

// ---------------------------------------------------------------------------
// Internal conversion structures
// ---------------------------------------------------------------------------

fn restraint_type_name(code: i32) -> String {
    const NAMES: [&str; 62] = [
        "ANC", "X", "Y", "Z", "RX", "RY", "RZ", "GUI", "LIM", "XSNB", "YSNB", "ZSNB", "+X", "+Y",
        "+Z", "-X", "-Y", "-Z", "+RX", "+RY", "+RZ", "-RX", "-RY", "-RZ", "+LIM", "-LIM", "XROD",
        "YROD", "ZROD", "+XROD", "+YROD", "+ZROD", "-XROD", "-YROD", "-ZROD", "X2", "Y2", "Z2",
        "RX2", "RY2", "RZ2", "+X2", "+Y2", "+Z2", "-X2", "-Y2", "-Z2", "+RX2", "+RY2", "+RZ2",
        "-RX2", "-RY2", "-RZ2", "XSPR", "YSPR", "ZSPR", "+XSNB", "+YSNB", "+ZSNB", "-XSNB",
        "-YSNB", "-ZSNB",
    ];
    NAMES
        .get((code as usize).wrapping_sub(1))
        .map_or_else(|| format!("code {code}"), |name| (*name).into())
}

fn sif_type_name(code: i32) -> String {
    const NAMES: [&str; 17] = [
        "reinforced fabricated tee",
        "unreinforced fabricated tee",
        "welding tee",
        "sweepolet",
        "weldolet",
        "extruded tee",
        "butt weld",
        "socket weld without undercut",
        "as-welded socket weld",
        "tapered transition",
        "threaded joint",
        "double-welded slip-on flange",
        "lap joint",
        "BF Sweepolet",
        "BF Latrolet",
        "BF Insert Weldolet",
        "full-encirclement tee",
    ];
    NAMES
        .get((code as usize).wrapping_sub(1))
        .map_or_else(|| format!("code {code}"), |name| (*name).into())
}

/// CAESAR II SIF types that are ASME B31J-2017 Table 1-1 joints with a constant SIF.
fn sif_joint(code: i32) -> Option<piping_ir::PipeJoint> {
    match code {
        11 => Some(piping_ir::PipeJoint::Threaded),
        12 => Some(piping_ir::PipeJoint::DoubleWeldedSlipOnFlange),
        13 => Some(piping_ir::PipeJoint::LapJointFlange),
        _ => None,
    }
}

fn sif_branch_type(code: i32) -> Option<(BranchType, &'static str)> {
    match code {
        1 => Some((BranchType::ReinforcedTee, "reinforcedTee")),
        2 => Some((BranchType::FabricatedTee, "fabricatedTee")),
        3 => Some((BranchType::WeldingTee, "weldingTee")),
        4 => Some((BranchType::ContourInsert, "contourInsert")),
        5 => Some((BranchType::WeldedOnFitting, "weldedOnFitting")),
        6 => Some((BranchType::ExtrudedOutlet, "extrudedOutlet")),
        _ => None,
    }
}

#[derive(Debug, Clone)]
struct CiiSegment {
    source_idx: usize,
    od_m: f64,
    wall_m: f64,
    from: NodeId,
    to: NodeId,
    delta: Vec3,
    dn: u32,
    schedule: String,
    insulation_thickness_m: f64,
    insulation_density_kg_m3: f64,
    bend_radius_m: Option<f64>,
    bend_flanged_ends: u8,
    bend_flexibility_factor: Option<f64>,
    bend_miter_joints: Option<u32>,
    bend_arc: Option<StressBendArc>,
    rigid_mass_kg: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
enum CiiPartKind {
    Anchor,
    Rest,
    Guide,
    LineStop,
    Spring { rate_kn_m: f64, cold_load_kn: f64 },
    Custom([bool; 6]),
}

#[derive(Debug, Clone)]
struct CiiRestraintPart {
    kind: CiiPartKind,
    label: String,
    at: String,
    friction: Option<f64>,
    gap_m: Option<f64>,
    sense: Option<char>,
    /// Optional explicit stiffness (kN/m or kN·m/rad) if user entered a flexible restraint.
    flex_stiffness: Option<f64>,
}

fn combine_parts(
    list: &[CiiRestraintPart],
    pipe_axis: Option<Vec3>,
    warnings: &mut Vec<ImportWarning>,
) -> SupportKind {
    let along = pipe_axis.and_then(axis_of);

    let is_across = |p: &CiiRestraintPart| -> bool {
        if matches!(p.kind, CiiPartKind::Guide) {
            return true;
        }
        if let (Some(al), CiiPartKind::Custom(dofs)) = (along, &p.kind) {
            if al == 0 || al == 1 {
                let target = if al == 0 { 1 } else { 0 };
                return (0..6).all(|k| dofs[k] == (k == target));
            }
        }
        false
    };

    let is_axial = |p: &CiiRestraintPart| -> bool {
        if matches!(p.kind, CiiPartKind::LineStop) {
            return true;
        }
        if let (Some(al), CiiPartKind::Custom(dofs)) = (along, &p.kind) {
            return (0..6).all(|k| dofs[k] == (k == al));
        }
        false
    };

    let max_friction = list
        .iter()
        .filter_map(|p| p.friction)
        .fold(0.0_f64, f64::max);

    // 1. Any anchor dominates.
    if list.iter().any(|p| matches!(p.kind, CiiPartKind::Anchor)) {
        return SupportKind::Anchor;
    }

    // 2. Guide + Rest on a horizontal pipe, or a guide alone on a vertical riser -> Guide
    let guide_part = list
        .iter()
        .find(|p| matches!(p.kind, CiiPartKind::Guide))
        .or_else(|| list.iter().find(|p| is_across(p)));
    let has_rest = list.iter().any(|p| matches!(p.kind, CiiPartKind::Rest));
    let has_spring = list
        .iter()
        .any(|p| matches!(p.kind, CiiPartKind::Spring { .. }));

    if let Some(gp) = guide_part {
        let compatible = list.iter().all(|part| {
            is_across(part) || is_axial(part) || matches!(part.kind, CiiPartKind::Rest)
        });
        // A vertical pipe's guide restrains only the horizontal directions, so a rest on it
        // would be lost: that combination goes to the general case below.
        let guide_fits = if along == Some(2) { !has_rest } else { has_rest };
        if compatible && guide_fits && !has_spring {
            for part in list
                .iter()
                .filter(|part| part.sense.is_some() || part.flex_stiffness.is_some())
            {
                warnings.push(ImportWarning::new("ciiSupportApproximation",
                    format!("Combined guide uses hard, bilateral lateral and axial restraints; review {}", part.at), None));
            }
            let clearance_m = list
                .iter()
                .filter(|p| is_across(p))
                .filter_map(|p| p.gap_m)
                .fold(0.0_f64, f64::max);
            for p in list {
                if p.gap_m.is_some() && matches!(p.kind, CiiPartKind::Rest) {
                    warnings.push(ImportWarning::new(
                        "ciiGap",
                        format!("Rest gap on {} is not modeled separately", p.at),
                        None,
                    ));
                }
            }
            return SupportKind::Guide {
                clearance_m,
                friction: max_friction,
            };
        }
        // Horizontal guide alone (without vertical rest/spring): lateral restraint only.
        if list.len() == 1 && gp.gap_m.is_some() {
            warnings.push(ImportWarning::new(
                "ciiGap",
                format!("Gap on lateral-only guide {} ignored", gp.at),
                None,
            ));
        }
        if let Some(al) = along.filter(|_| list.len() == 1 && gp.sense.is_none()) {
            let mut k_trans = [0.0; 3];
            if al == 0 || al == 1 {
                let lat = if al == 0 { 1 } else { 0 };
                k_trans[lat] = gp.flex_stiffness.unwrap_or(RIGID_STIFFNESS_KN_M);
                return SupportKind::Flexible {
                    k_trans_kn_m: k_trans,
                    k_rot_knm_rad: [0.0; 3],
                };
            }
        }
    }

    // 3. Axial stop (LIM or axial +/- stop) with or without Rest -> SupportKind::LineStop
    let has_axial = list.iter().any(&is_axial);
    let all_rest_or_axial = list
        .iter()
        .all(|p| matches!(p.kind, CiiPartKind::Rest) || is_axial(p));
    if has_axial && has_rest && all_rest_or_axial {
        for part in list
            .iter()
            .filter(|part| part.sense.is_some() || part.flex_stiffness.is_some())
        {
            warnings.push(ImportWarning::new(
                "ciiSupportApproximation",
                format!(
                    "Combined line stop uses a hard, bilateral axial restraint; review {}",
                    part.at
                ),
                None,
            ));
        }
        let clearance_m = list
            .iter()
            .filter(|p| is_axial(p))
            .filter_map(|p| p.gap_m)
            .fold(0.0_f64, f64::max);
        for p in list {
            if p.gap_m.is_some() && matches!(p.kind, CiiPartKind::Rest) {
                warnings.push(ImportWarning::new(
                    "ciiGap",
                    format!("Rest gap on {} is not modeled", p.at),
                    None,
                ));
            }
        }
        return SupportKind::LineStop {
            clearance_m,
            friction: max_friction,
        };
    }

    // 4. Pure Rest(s)
    if list.iter().all(|p| matches!(p.kind, CiiPartKind::Rest)) {
        for p in list {
            if p.gap_m.is_some() {
                warnings.push(ImportWarning::new(
                    "ciiGap",
                    format!("Gap on rest {} is not modeled", p.at),
                    None,
                ));
            }
        }
        return SupportKind::Rest {
            friction: max_friction,
        };
    }

    // 5. Pure Spring hanger(s)
    if list
        .iter()
        .all(|p| matches!(p.kind, CiiPartKind::Spring { .. }))
    {
        let total_rate: f64 = list
            .iter()
            .filter_map(|p| match p.kind {
                CiiPartKind::Spring { rate_kn_m, .. } => Some(rate_kn_m),
                _ => None,
            })
            .sum();
        let preload: f64 = list
            .iter()
            .filter_map(|p| match p.kind {
                CiiPartKind::Spring { cold_load_kn, .. } => Some(cold_load_kn),
                _ => None,
            })
            .sum();
        return SupportKind::Spring {
            rate_kn_m: total_rate,
            cold_load_kn: (preload > 0.0).then_some(preload),
        };
    }

    // 6. General combination of directional / rotational DOFs -> Flexible (or Anchor if all 6 rigid)
    let mut k_trans = [0.0_f64; 3];
    let mut k_rot = [0.0_f64; 3];
    let one_way = one_way_translations(list, pipe_axis);
    for p in list {
        if p.sense.is_some() {
            let message = if one_way_part(p).is_some_and(|(j, _)| one_way[j] != 0) {
                format!(
                    "One-way stop {} acts one way (lifts off) in a solve with support contact and both ways in a linear solve",
                    p.at
                )
            } else {
                format!("One-way stop {} approximated as double-acting restraint", p.at)
            };
            warnings.push(ImportWarning::new("ciiOneWay", message, None));
        }
        if p.gap_m.is_some() {
            warnings.push(ImportWarning::new(
                "ciiGap",
                format!("Gap on {} is not modeled on custom DOF restraint", p.at),
                None,
            ));
        }
        let k_val = p.flex_stiffness.unwrap_or(RIGID_STIFFNESS_KN_M);
        match &p.kind {
            CiiPartKind::Custom(dofs) => {
                for j in 0..3 {
                    if dofs[j] {
                        k_trans[j] = k_trans[j].max(k_val);
                    }
                    if dofs[j + 3] {
                        k_rot[j] = k_rot[j].max(k_val);
                    }
                }
            }
            CiiPartKind::Rest => {
                let message = if one_way[2] == 1 {
                    format!(
                        "Combined rest {} holds the pipe up only (lifts off) in a solve with support contact; a linear solve keeps it two-way",
                        p.at
                    )
                } else {
                    format!("Combined rest {} uses a bilateral vertical restraint", p.at)
                };
                warnings.push(ImportWarning::new("ciiSupportApproximation", message, None));
                k_trans[2] = k_trans[2].max(RIGID_STIFFNESS_KN_M);
            }
            CiiPartKind::Spring {
                rate_kn_m,
                cold_load_kn,
            } => {
                if *cold_load_kn != 0.0 {
                    warnings.push(ImportWarning::new(
                        "ciiSupportApproximation",
                        format!("Cold preload for combined hanger {} is unavailable", p.at),
                        None,
                    ));
                }
                if *rate_kn_m <= 0.0 {
                    warnings.push(ImportWarning::new(
                        "ciiSupportApproximation",
                        format!("Unsized hanger {} combined with other restraints acts as a rigid vertical restraint. Enter the spring rate before analysis.", p.at),
                        None,
                    ));
                }
                k_trans[2] = k_trans[2].max(if *rate_kn_m > 0.0 {
                    *rate_kn_m
                } else {
                    RIGID_STIFFNESS_KN_M
                });
            }
            CiiPartKind::LineStop => {
                if let Some(al) = along {
                    k_trans[al] = k_trans[al].max(k_val);
                }
            }
            CiiPartKind::Guide => {
                if let Some(al) = along {
                    // Across the pipe in the horizontal plane: a guide never holds the vertical.
                    for (j, rate) in k_trans.iter_mut().enumerate().take(2) {
                        if j != al {
                            *rate = rate.max(k_val);
                        }
                    }
                }
            }
            CiiPartKind::Anchor => return SupportKind::Anchor,
        }
    }

    let all_rigid = k_trans.iter().all(|&k| k >= RIGID_STIFFNESS_KN_M * 0.5)
        && k_rot.iter().all(|&k| k >= RIGID_STIFFNESS_KN_M * 0.5);
    if all_rigid {
        SupportKind::Anchor
    } else {
        SupportKind::Flexible {
            k_trans_kn_m: k_trans,
            k_rot_knm_rad: k_rot,
        }
    }
}

/// The translation a part holds one way, as `(axis, sign)`: a rest holds the pipe up
/// (`(2, 1)`), and a rigid one-way stop on one translation without a gap holds it against
/// moving toward −axis (`'+'`, sign 1: free toward +axis) or +axis (`'-'`, sign −1).
fn one_way_part(p: &CiiRestraintPart) -> Option<(usize, i8)> {
    if p.gap_m.is_some() || p.flex_stiffness.is_some() {
        return None;
    }
    match (&p.kind, p.sense) {
        (CiiPartKind::Rest, _) => Some((2, 1)),
        (CiiPartKind::Custom(dofs), Some(sense)) => {
            let mut held = (0..6).filter(|&k| dofs[k]);
            match (held.next(), held.next()) {
                (Some(j), None) if j < 3 => Some((j, if sense == '+' { 1 } else { -1 })),
                _ => None,
            }
        }
        _ => None,
    }
}

/// One-way translations of a general restraint combination ([`StressModelData::one_way_dofs`]
/// order and signs). A translation that another part also holds, or that opposite stops
/// hold both ways, stays two-way.
fn one_way_translations(list: &[CiiRestraintPart], pipe_axis: Option<Vec3>) -> [i8; 3] {
    let mut sign = [0i8; 3];
    let mut both = [false; 3];
    let mut others = Vec::new();
    for p in list {
        match one_way_part(p) {
            Some((j, s)) => {
                both[j] |= sign[j] == -s;
                sign[j] = s;
            }
            None => others.push(p.clone()),
        }
    }
    if others.len() == list.len() {
        return [0; 3];
    }
    if !others.is_empty() {
        // What the other parts hold, without their warnings.
        let held = match combine_parts(&others, pipe_axis, &mut Vec::new()) {
            SupportKind::Free => [false; 3],
            SupportKind::Flexible { k_trans_kn_m, .. } => k_trans_kn_m.map(|k| k > 0.0),
            SupportKind::Rest { .. } => [false, false, true],
            _ => [true; 3],
        };
        for j in 0..3 {
            both[j] |= held[j];
        }
    }
    std::array::from_fn(|j| if both[j] { 0 } else { sign[j] })
}

/// Use the chord builder's existing station resolution when identifying
/// a displacement point. A nearby reporting station can be a distinct node.
pub const BEND_STATION_RAD: f64 = 1e-5;

impl CiiBendNode {
    pub fn automatic_midpoint(&self) -> bool {
        (self.angle + 2.0202).abs() < 1e-6
    }
}

// A paired XML report identifies motions and loads by source node alone.
// Keep the actual tangent decisions even for an unexpanded virtual corner.
struct BendEnds {
    angle: f64,
    fits: bool,
    near: Option<NodeId>,
    far: NodeId,
    next: Option<NodeId>,
}

fn check_station_ids(
    raw: &CiiRaw,
    ids: &HashMap<usize, NodeId>,
    ends: &HashMap<usize, BendEnds>,
    warnings: &mut Vec<ImportWarning>,
) -> Result<(), String> {
    // A tangent absorbed by an earlier or later bend changes every use of
    // its node. Compare final identities in either order. Do not use the
    // station map itself as evidence for the claims being checked.
    let mut welds = HashMap::new();
    for end in ends.values() {
        if let Some(next) = end.next {
            if welds.insert(next, end.far).is_some_and(|old| old != end.far) {
                return Err("Ambiguous BEND station on a shared tangent".into());
            }
        }
    }
    let resolved = |mut node| {
        for _ in 0..welds.len() {
            let Some(&to) = welds.get(&node) else {
                break;
            };
            node = to;
        }
        node
    };
    // Use the same angular resolution and automatic midpoint marker as expand_bend.
    let same_angle = |a: f64, b: f64| (a - b).abs() < BEND_STATION_RAD;
    let mut seen = HashMap::new();
    let mut warned = HashSet::new();
    for e in &raw.elements {
        let Some(bend) = raw.bends.get(e.aux.bend.wrapping_sub(1)) else {
            continue;
        };
        for station in &bend.nodes {
            let node = station.node;
            let mut angle = station.angle.to_radians();
            let mut endpoint = None;
            let mut unplaced = false;
            if let Some(end) = ends.get(&e.index) {
                if station.automatic_midpoint() {
                    angle = end.angle / 2.0;
                }
                if same_angle(angle, 0.0) {
                    endpoint = end.near.map(resolved);
                } else if same_angle(angle, end.angle) {
                    endpoint = Some(resolved(end.far));
                    unplaced = !end.fits;
                } else if angle > end.angle + BEND_STATION_RAD || angle < -BEND_STATION_RAD {
                    // An out-of-arc angle cannot place a second station.
                    // expand_bend skips it. Retain only the existing corner
                    // number, never promote the angle to an exact far point.
                    if node == e.to && angle > end.angle {
                        endpoint = Some(resolved(end.far));
                    }
                    unplaced = true;
                }
            }
            let pipe = ids.get(&node).copied().map(resolved);
            let conflicts = pipe.is_some() && pipe != endpoint;
            // Compare to the first claim, so a series of close angles cannot drift.
            let physical = endpoint.filter(|_| !unplaced);
            let (owner, first, point) = *seen.entry(node).or_insert((e.index, angle, physical));
            let repeated = if owner == e.index {
                same_angle(first, angle)
            } else {
                point.is_some() && point == physical
            };
            if conflicts && !ends.contains_key(&e.index) {
                return Err(format!(
                    "Ambiguous BEND station N{node} at input line {}. Review the tangent geometry before pairing this pipe endpoint.",
                    e.line
                ));
            }
            if conflicts || !repeated {
                return Err(format!(
                    "Ambiguous BEND station N{node} at input line {}. Check pipe endpoints and repeated station numbers.",
                    e.line
                ));
            }
            // A shared tangent may be named by both bends. Count each
            // source number once, after checking every declaration.
            if warned.contains(&node) {
                continue;
            }
            if unplaced && pipe.is_none() {
                warned.insert(node);
                warnings.push(ImportWarning::new(
                    "ciiBendStationReview",
                    format!("Review BEND station N{node}. Its position on the arc could not be confirmed."),
                    Some(e.line),
                ));
            } else if unplaced {
                warned.insert(node);
                warnings.push(ImportWarning::new("ciiBendStationReview",
                    format!("Review BEND station N{node}. Only the original pipe endpoint is identified. The station angle or tangent could not be confirmed."),
                    Some(e.line)));
            } else if let Some(id) = pipe.filter(|&id| id != node) {
                warned.insert(node);
                warnings.push(ImportWarning::new("ciiBendStationReview",
                    format!("Review BEND station N{node}. The shared tangent resolves to N{id}. A separate motion at N{node} may be unmatched."),
                    Some(e.line)));
            }
        }
    }
    Ok(())
}

/// Replace a virtual vertex with the two tangencies and chorded circular arc.
#[allow(clippy::too_many_arguments)]
fn expand_bend(
    incoming: usize,
    bend: &CiiBend,
    attachment: bool,
    ids: &HashMap<usize, NodeId>,
    segments: &mut Vec<CiiSegment>,
    positions: &mut HashMap<NodeId, Vec3>,
    station_ids: &mut HashMap<usize, NodeId>,
    review_ends: Option<&mut HashMap<usize, BendEnds>>,
    allocate: &mut impl FnMut() -> NodeId,
    warnings: &mut Vec<ImportWarning>,
) -> Option<CiiBendGeometry> {
    let before = segments[incoming].clone();
    let corner = before.to;
    let mut adjacent = segments
        .iter()
        .enumerate()
        .filter(|(i, s)| *i != incoming && s.from != s.to && (s.from == corner || s.to == corner));
    let (next, after) = adjacent.next()?;
    if adjacent.next().is_some() || before.rigid_mass_kg.is_some() || after.rigid_mass_kg.is_some()
    {
        return None;
    }
    let radius = before.bend_radius_m?;
    let forward = after.from == corner;
    let out_delta = if forward {
        after.delta
    } else {
        mul3(after.delta, -1.0)
    };
    let len_in = norm3(before.delta);
    let len_out = norm3(out_delta);
    let u = mul3(before.delta, 1.0 / len_in);
    let v = mul3(out_delta, 1.0 / len_out);
    let cos = dot3(u, v).clamp(-1.0, 1.0);
    let angle = cos.acos();
    let tangent = radius * (angle / 2.0).tan();
    // A leftover tangent shorter than this is absorbed in the bend (`NEGLIGIBLE_LENGTH_OD`).
    let tangent_tol_m = (NEGLIGIBLE_LENGTH_OD * before.od_m).max(1e-6);
    if !(angle > 1e-3 && angle < std::f64::consts::PI - 1e-3) {
        return None;
    }
    let fits = tangent <= len_in.min(len_out) + tangent_tol_m;
    let starts_at_from = fits && len_in - tangent <= tangent_tol_m;
    let ends_at_next = fits && len_out - tangent <= tangent_tol_m;
    let next_node = if forward { after.to } else { after.from };
    let paired = review_ends.is_some();
    if let Some(ends) = review_ends {
        ends.insert(
            before.source_idx,
            BendEnds {
                angle,
                fits,
                near: starts_at_from.then_some(before.from),
                far: corner,
                next: ends_at_next.then_some(next_node),
            },
        );
    }
    if !fits || (!attachment && !starts_at_from && !ends_at_next) {
        return None;
    }

    let e_n = mul3(sub3(v, mul3(u, cos)), 1.0 / angle.sin());
    let normal = [
        u[1] * e_n[2] - u[2] * e_n[1],
        u[2] * e_n[0] - u[0] * e_n[2],
        u[0] * e_n[1] - u[1] * e_n[0],
    ];
    let vertex = positions[&corner];
    let start = sub3(vertex, mul3(u, tangent));
    let arc_at = |a: f64| {
        add3(
            start,
            add3(
                mul3(u, radius * a.sin()),
                mul3(e_n, radius * (1.0 - a.cos())),
            ),
        )
    };

    let near = if starts_at_from {
        before.from
    } else {
        let id = allocate();
        positions.insert(id, start);
        id
    };
    let far_position = if ends_at_next {
        positions[&next_node]
    } else {
        add3(vertex, mul3(v, tangent))
    };
    positions.insert(corner, far_position);
    segments[incoming].to = near;
    segments[incoming].delta = mul3(u, (len_in - tangent).max(0.0));
    segments[incoming].bend_radius_m = None;
    segments[incoming].bend_flanged_ends = 0;
    segments[incoming].bend_flexibility_factor = None;
    let after = &mut segments[next];
    after.delta = mul3(after.delta, ((len_out - tangent) / len_out).max(0.0));
    if ends_at_next {
        // The far tangent coincides with the next pipe node. Keep the elbow number
        // and preserve the next node's attachments through its alias.
        for segment in segments.iter_mut() {
            if segment.from == next_node {
                segment.from = corner;
            }
            if segment.to == next_node {
                segment.to = corner;
            }
        }
        for (&source, &id) in ids {
            if id == next_node {
                station_ids.insert(source, corner);
            }
        }
        for id in station_ids.values_mut().filter(|id| **id == next_node) {
            *id = corner;
        }
    }
    // Do not send a zero-length straight beam to the structural compiler.
    for idx in [incoming, next] {
        if segments[idx].from == segments[idx].to {
            segments[idx].delta = [0.0; 3];
        }
    }

    let mut stations = vec![(0.0, near), (angle, corner)];
    let mut explicit_stations = BTreeMap::new();
    for station in &bend.nodes {
        // This sentinel accompanies the automatically generated first station.
        // Its angle is inferred from the default midpoint used by CAESAR.
        let a = if station.automatic_midpoint() {
            warnings.push(ImportWarning::new(
                "ciiBendStationAssumed",
                format!(
                    "Bend station {} uses the negative automatic angle marker; assumed midpoint",
                    station.node
                ),
                None,
            ));
            angle / 2.0
        } else {
            station.angle.to_radians()
        };
        if !(-BEND_STATION_RAD..=angle + BEND_STATION_RAD).contains(&a)
            || ids.get(&station.node).is_some_and(|&id| id != corner)
        {
            // A paired import checks existing endpoints after all aliases
            // have settled. Report only that decision for these endpoints.
            if paired && ids.contains_key(&station.node) {
                continue;
            }
            warnings.push(ImportWarning::new(
                "ciiBendNode",
                format!(
                    "Bend station {} conflicts with the arc or an existing pipe node",
                    station.node
                ),
                None,
            ));
            continue;
        }
        let id = if let Some(&(_, id)) = stations.iter().find(|&&(pos, _)| (pos - a).abs() < BEND_STATION_RAD) {
            id
        } else {
            let id = station.node;
            positions.insert(id, arc_at(a));
            stations.push((a, id));
            id
        };
        station_ids.insert(station.node, id);
        explicit_stations.insert(id, a.to_degrees());
    }
    for k in 1..8 {
        let a = angle * k as f64 / 8.0;
        if stations.iter().all(|&(pos, _)| (pos - a).abs() >= BEND_STATION_RAD) {
            let id = allocate();
            positions.insert(id, arc_at(a));
            stations.push((a, id));
        }
    }
    stations.sort_by(|a, b| a.0.total_cmp(&b.0));
    let first_chord = segments.len() + 1;
    for pair in stations.windows(2) {
        let from = pair[0].1;
        let to = pair[1].1;
        segments.push(CiiSegment {
            from,
            to,
            delta: sub3(positions[&to], positions[&from]),
            bend_radius_m: None,
            bend_arc: Some(StressBendArc {
                radius_m: radius,
                normal,
                angle_rad: Some(angle),
            }),
            ..before.clone()
        });
    }
    warnings.push(ImportWarning::new(
        "ciiBendNode",
        format!("Modeled physical bend stations at node {corner}"),
        None,
    ));
    Some(CiiBendGeometry {
        chords: (first_chord..=segments.len()).collect(),
        vertex_offset_m: sub3(vertex, far_position),
        absorbed_tangents: [starts_at_from, ends_at_next],
        stations: explicit_stations,
    })
}

// ---------------------------------------------------------------------------
// Public CAESAR II importer
// ---------------------------------------------------------------------------

/// Parse a CAESAR II neutral file (`.cii`) and convert it into a validated [`PipingNetwork`].
pub fn import_cii(input: &str) -> Result<ImportResult, String> {
    import_records(parse_cii_raw(input), Some(input), None)
}

/// Convert parsed neutral-file records into a [`PipingNetwork`]. Also used for the CAESAR II
/// XML input export, which carries the same records ([`crate::caesar_xml`]).
pub fn import_cii_raw(raw: CiiRaw) -> Result<ImportResult, String> {
    import_records(raw, None, None)
}

pub(crate) fn import_records(
    raw: CiiRaw,
    input: Option<&str>,
    mut review: Option<&mut crate::caesar_xml::ReviewLoads>,
) -> Result<ImportResult, String> {
    use crate::caesar_xml::Coverage;
    let mut warnings = raw.format_warnings.clone();

    if raw.elements.is_empty() {
        return Err("CAESAR II neutral file contains no ELEMENTS".to_string());
    }

    if warnings.iter().any(|w| {
        w.code == "ciiElementFields"
            || (w.code == "ciiRecordCount" && w.message.starts_with("ELEMENTS "))
    }) {
        return Err(format!(
            "Invalid CAESAR II ELEMENTS layout: {}",
            warnings
                .iter()
                .filter(|w| w.message.starts_with("ELEMENTS "))
                .map(|w| w.message.as_str())
                .collect::<Vec<_>>()
                .join("; ")
        ));
    }
    if !matches!(
        raw.version,
        Some(4.5 | 11.0 | 12.0 | 13.0 | 14.0 | 15.0 | 15.1)
    ) {
        warnings.push(ImportWarning::new(
            "ciiVersion",
            "Unrecognized or absent VERSION; trying the documented standard layout",
            None,
        ));
    }
    let f = raw.units.unwrap_or(ENGLISH_UNITS);
    for index in [
        U_LENGTH,
        U_FORCE,
        U_MOMENT,
        U_TEMP_SCALE,
        U_PRESSURE,
        U_MODULUS,
        U_PIPE_DENSITY,
        U_INS_DENSITY,
        U_FLUID_DENSITY,
        U_STIFFNESS,
        U_ROT_STIFFNESS,
        U_DIAMETER,
        U_WALL,
    ] {
        if f[index] <= 0.0 {
            return Err(format!(
                "Invalid CAESAR II UNITS conversion factor {}",
                index + 1
            ));
        }
    }
    if raw.units.is_none() {
        warnings.push(ImportWarning::new(
            "ciiUnitsAssumed",
            "No complete UNITS table; using English units",
            None,
        ));
    }
    let length_m = |v: f64| convert_unit(v, f[U_LENGTH], LENGTH_M_TABLE, M_PER_IN);
    let diameter_mm = |v: f64| convert_unit(v, f[U_DIAMETER], LENGTH_M_TABLE, M_PER_IN) * 1000.0;
    let wall_mm = |v: f64| convert_unit(v, f[U_WALL], LENGTH_M_TABLE, M_PER_IN) * 1000.0;
    let celsius = |v: f64| {
        if near(f[U_TEMP_SCALE], 5.0 / 9.0) && near(f[U_TEMP_OFFSET], -160.0 / 9.0) {
            v
        } else {
            (((v - f[U_TEMP_OFFSET]) / f[U_TEMP_SCALE]) - 32.0) * (5.0 / 9.0)
        }
    };
    let kpa = |v: f64| convert_unit(v, f[U_PRESSURE], PRESSURE_KPA_TABLE, KPA_PER_PSI);
    let mpa = |v: f64| convert_unit(v, f[U_MODULUS], PRESSURE_KPA_TABLE, KPA_PER_PSI) / 1000.0;
    let density_kg_m3 =
        |v: f64, idx: usize| convert_unit(v, f[idx], DENSITY_KG_M3_TABLE, KG_M3_PER_LB_IN3);
    let force_n = |v: f64| convert_unit(v, f[U_FORCE], FORCE_N_TABLE, N_PER_LBF);
    let moment_nm = |v: f64| convert_unit(v, f[U_MOMENT], MOMENT_NM_TABLE, NM_PER_IN_LB);
    let stiffness_kn_m = |v: f64| (v / f[U_STIFFNESS]) * 0.17512683;
    let rot_stiffness_knm_rad =
        |v: f64| (v / f[U_ROT_STIFFNESS]) * NM_PER_IN_LB * (180.0 / std::f64::consts::PI) / 1000.0;
    let english_stiffness = |v: f64, rotational: bool| {
        v / f[if rotational {
            U_ROT_STIFFNESS
        } else {
            U_STIFFNESS
        }]
    };

    let install_temp_c = raw
        .ambient
        .map(|a| round_dec(celsius(a), 3))
        .unwrap_or_else(|| {
            warnings.push(ImportWarning::new(
                "assumedTemperature",
                "Ambient temperature unavailable; using 21 C",
                None,
            ));
            21.0
        });

    let source_units = if raw.units.is_some() {
        let parts: Vec<&str> = [2usize, 8, 10]
            .iter()
            .filter_map(|&idx| raw.unit_labels.get(idx).map(String::as_str))
            .filter(|s| !s.is_empty())
            .collect();
        if parts.is_empty() {
            "Custom CII Units".to_string()
        } else {
            parts.join(" / ")
        }
    } else {
        "English".to_string()
    };

    for e in &raw.elements {
        for (section, pointer, count) in [
            ("BEND", e.aux.bend, raw.bends.len()),
            ("RIGID", e.aux.rigid, raw.rigids.len()),
            ("EXPJT", e.aux.expansion_joint, raw.expansion_joints.len()),
            ("UNIFORM", e.aux.uniform, raw.uniform_blocks.len()),
            ("RESTRANT", e.aux.restraint, raw.restraints.len()),
            ("DISPLMNT", e.aux.displacement, raw.displacements.len() / 2),
            ("FORCMNT", e.aux.force, raw.forces.len() / 2),
            ("SIF&TEES", e.aux.sif, raw.sifs.len()),
            ("REDUCERS", e.aux.reducer, raw.reducers.len()),
            ("ALLOWBLS", e.aux.allowable, raw.allowables.len()),
        ] {
            if pointer > count {
                warnings.push(ImportWarning::new(
                    "ciiAuxPointer",
                    format!("{section} pointer {pointer} exceeds its {count} records"),
                    Some(e.line),
                ));
            }
        }
    }

    let y_up = raw.is_y_up();
    let to_z_up = |v: Vec3| -> Vec3 {
        if y_up {
            [v[0], -v[2], v[1]]
        } else {
            v
        }
    };
    let axis_map: [usize; 3] = if y_up { [0, 2, 1] } else { [0, 1, 2] };
    warnings.push(ImportWarning::new(
        "ciiVertical",
        format!(
            "CAESAR II vertical axis {} ({}; converted to Z-up)",
            if y_up { "Y" } else { "Z" },
            if raw.z_up.is_some() {
                "CONTROL"
            } else {
                "inferred from restraint codes"
            }
        ),
        None,
    ));

    // Map CAESAR II node numbers -> internal NodeIds, merging CNODE anchor pairs.
    let mut ids: HashMap<usize, NodeId> = HashMap::new();
    for e in &raw.elements {
        ids.entry(e.from).or_insert(e.from);
        ids.entry(e.to).or_insert(e.to);
    }

    // A zero-length node-to-node record has no beam kinematics. Retain its
    // connectivity and its nodal auxiliaries by joining the coincident ends. A straight
    // element shorter than `NEGLIGIBLE_LENGTH_OD` of its diameter is joined the same way
    // (see the constant).
    let mut coincident = 0;
    let mut short_pairs = HashSet::new();
    let mut negligible: Vec<String> = Vec::new();
    for e in &raw.elements {
        if e.from == e.to || e.aux.expansion_joint != 0 || e.aux.offset != 0 {
            continue;
        }
        if e.delta != [0.0; 3] {
            let length = norm3(e.delta.map(length_m));
            let od = diameter_mm(e.od) / 1000.0;
            let plain = e.aux.bend == 0 && e.aux.reducer == 0 && e.aux.rigid == 0;
            if !(plain && od > 0.0 && length < NEGLIGIBLE_LENGTH_OD * od) {
                continue;
            }
            if review.is_some() && length > 0.0 {
                short_pairs.insert((e.from, e.to));
            }
            negligible.push(format!("{}-{} ({:.2} mm)", e.from, e.to, length * 1000.0));
        }
        let (keep, gone) = (ids[&e.from], ids[&e.to]);
        if keep != gone {
            for id in ids.values_mut().filter(|id| **id == gone) {
                *id = keep;
            }
            coincident += 1;
        }
        if e.aux.bend != 0 || e.aux.reducer != 0 || e.aux.rigid != 0 {
            warnings.push(ImportWarning::new(
                "ciiCoincidentAux",
                format!(
                    "Bend, reducer or rigid data on zero-length element {}-{} cannot be modeled",
                    e.from, e.to
                ),
                Some(e.line),
            ));
        }
    }
    if coincident > negligible.len() {
        warnings.push(ImportWarning::new(
            "ciiCoincidentNodes",
            format!(
                "Joined the ends of {} zero-length elements",
                coincident - negligible.len()
            ),
            None,
        ));
    }
    if !negligible.is_empty() {
        warnings.push(ImportWarning::new(
            "ciiShortElement",
            format!(
                "Joined the ends of straight elements shorter than {:.0} % of their diameter (no beam flexibility of their own; the model downstream moves by their length): {}",
                NEGLIGIBLE_LENGTH_OD * 100.0,
                negligible.join(", ")
            ),
            None,
        ));
    }

    let mut joined_restraints: HashSet<(usize, usize)> = HashSet::new();
    for block in &raw.restraints {
        for r in block {
            if r.restraint_type != 1
                || r.connecting_node == 0
                || r.gap != 0.0
                || (r.stiffness != 0.0 && english_stiffness(r.stiffness, false) < RIGID_ENGLISH)
            {
                continue;
            }
            if let (Some(&keep), Some(&gone)) = (ids.get(&r.node), ids.get(&r.connecting_node)) {
                if keep != gone {
                    for val in ids.values_mut() {
                        if *val == gone {
                            *val = keep;
                        }
                    }
                }
                joined_restraints.insert((r.node, r.connecting_node));
            }
        }
    }

    let max_id = ids
        .keys()
        .copied()
        .chain(
            raw.bends
                .iter()
                .flat_map(|b| b.nodes.iter().map(|n| n.node)),
        )
        .max()
        .unwrap_or(0);
    if max_id > NodeId::MAX / 2 {
        return Err("CAESAR II node number exceeds the supported range".into());
    }
    let mut next_new_id = max_id + 10;
    let mut alloc_node_id = || -> NodeId {
        let id = next_new_id;
        next_new_id += 10;
        id
    };

    // Pipe size mapping cache & diagnostics.
    let mut pipe_cache: HashMap<String, (u32, String)> = HashMap::new();
    let mut resolve_pipe = |od_raw: f64,
                            wall_raw: f64,
                            line: usize,
                            warnings: &mut Vec<ImportWarning>|
     -> (u32, String) {
        let od = diameter_mm(od_raw);
        let wall = wall_mm(wall_raw);
        let key = format!("{:.2}x{:.3}", od, wall);
        if let Some(hit) = pipe_cache.get(&key) {
            return hit.clone();
        }
        let pipe = nearest_catalog_pipe(od, wall);
        if !pipe.exact {
            let bore = od - 2.0 * wall;
            let area = if bore > 0.0 && wall > 0.0 {
                let ratio = ((pipe.od_mm - 2.0 * pipe.wall_mm) / bore).powi(2);
                format!(" ({:+.1} % bore area)", (ratio - 1.0) * 100.0)
            } else {
                String::new()
            };
            warnings.push(ImportWarning::new(
                "ciiPipeNotExact",
                format!(
                    "Pipe {:.1}x{:.2} mm shown as DN {} Sch {}, {:.1}x{:.2} mm{area}; stress uses the source dimensions, while flow, heat loss and material lists use the catalog size",
                    od, wall, pipe.dn, pipe.schedule, pipe.od_mm, pipe.wall_mm
                ),
                Some(line),
            ));
        }
        let (dn, sched) = (pipe.dn, pipe.schedule);
        if wall / od < 1e-4 && wall > 0.0 && od > 0.0 {
            warnings.push(ImportWarning::new("ciiThinWall",
                format!("Wall/OD ratio {:.2e} comes from the declared UNITS; verify the unusually thin wall before using the results", wall / od), Some(line)));
        }
        pipe_cache.insert(key, (dn, sched.clone()));
        (dn, sched)
    };

    // Operating conditions (T1..T9, P1..P9).
    let mut thermal_strains: Vec<f64> = Vec::new();
    for e in &raw.elements {
        for &t in &e.temperatures {
            if t != 0.0
                && t.abs() < THERMAL_STRAIN_THRESHOLD
                && !thermal_strains.iter().any(|&x| (x - t).abs() < 1e-12)
            {
                thermal_strains.push(t);
            }
        }
    }
    if !thermal_strains.is_empty() {
        warnings.push(ImportWarning::new(
            "ciiThermalStrain",
            format!(
                "Direct thermal strain value(s) detected: {}",
                thermal_strains
                    .iter()
                    .map(|x| format!("{}", x))
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
            None,
        ));
    }

    let pressure_present: [bool; 9] =
        std::array::from_fn(|slot| raw.elements.iter().any(|e| e.pressures[slot] != 0.0));
    let used_slots: Vec<usize> = (0..9)
        .filter(|&slot| {
            review.as_ref().is_some_and(|r| r.uses(slot))
                || raw.elements.iter().any(|e| e.temperatures[slot] != 0.0)
                || pressure_present[slot]
                || raw.displacements.iter().any(|d| {
                    d.node != 0
                        && d.vectors[slot]
                            .iter()
                            .any(|&v| displacement_specified(v) && v != 0.0)
                })
                || raw
                    .forces
                    .iter()
                    .any(|f| f.node != 0 && f.vectors[slot].iter().any(|&v| v != 0.0))
        })
        .collect();
    let allow_pressure_fallback = review.is_none();
    let pressure_raw = |e: &CiiElement, slot: usize, has_pressure: bool| {
        if allow_pressure_fallback && !has_pressure && e.temperatures[slot] != 0.0 {
            e.pressures[0]
        } else {
            e.pressures[slot]
        }
    };
    // A complete XML vector starts with an explicit value. A literal zero
    // (including an inherited zero) must pass through the job unit conversion.
    let zero_temperature = review.as_ref().map_or([false; 9], |r| {
        r.temperatures.map(|c| c == Coverage::Available)
    });
    let mut stress_data = StressModelData::default();

    let mut borrowed_p1_slots: Vec<String> = Vec::new();
    let conditions: Vec<OperatingCondition> = if used_slots.is_empty() {
        warnings.push(ImportWarning::new(
            "assumedTemperature",
            format!(
                "No operating temperatures in file; defaulted OPE1 to {:.1} C",
                install_temp_c
            ),
            None,
        ));
        vec![OperatingCondition {
            id: "OPE1".to_string(),
            name: "Operating 1".to_string(),
            temperature_c: install_temp_c,
            pressure_pa: 0.0,
            cycles: 7_000,
        }]
    } else {
        used_slots
            .iter()
            .map(|&slot| {
                let max_t = raw
                    .elements
                    .iter()
                    .filter(|e| {
                        let t = e.temperatures[slot];
                        t.abs() >= THERMAL_STRAIN_THRESHOLD || (t == 0.0 && zero_temperature[slot])
                    })
                    .map(|e| celsius(e.temperatures[slot]))
                    .fold(f64::NEG_INFINITY, f64::max);
                let temp_c = if max_t.is_finite() {
                    round_dec(max_t, 3)
                } else {
                    install_temp_c
                };

                let has_pressure = pressure_present[slot];
                if !has_pressure
                    && raw
                        .elements
                        .iter()
                        .any(|e| pressure_raw(e, slot, has_pressure) != 0.0)
                {
                    borrowed_p1_slots.push(format!("T{}", slot + 1));
                }
                let max_p_kpa = raw
                    .elements
                    .iter()
                    .map(|e| kpa(pressure_raw(e, slot, has_pressure)))
                    .fold(f64::NEG_INFINITY, f64::max);
                OperatingCondition {
                    id: format!("OPE{}", slot + 1),
                    name: format!("Operating {}", slot + 1),
                    temperature_c: temp_c,
                    pressure_pa: round_dec(max_p_kpa * 1000.0, 2),
                    cycles: 7_000,
                }
            })
            .collect()
    };

    if !borrowed_p1_slots.is_empty() {
        warnings.push(ImportWarning::new(
            "ciiPressureP1",
            format!(
                "Borrowed P1 pressure for case(s) without own pressure: {}",
                borrowed_p1_slots.join(", ")
            ),
            None,
        ));
    }

    let max_design_pressure_pa = conditions
        .iter()
        .map(|c| c.pressure_pa)
        .fold(0.0_f64, f64::max);

    // Material sanity checks against ASTM A106 Gr. B.
    let base_mat = MaterialSpec::a106_gr_b();
    warnings.push(ImportWarning::new(
        "assumedMaterial",
        format!("Assigned default material {}", base_mat.name),
        None,
    ));
    let mut bad_moduli = Vec::new();
    let mut bad_densities = Vec::new();
    let mut bad_poissons = Vec::new();
    let mut fluid_density_detected: Option<f64> = None;

    for e in &raw.elements {
        if e.modulus > 0.0 {
            let em = round_dec(mpa(e.modulus), 0);
            if (em - base_mat.e_ambient_mpa).abs() > 0.03 * base_mat.e_ambient_mpa
                && !bad_moduli.contains(&(em as i64))
            {
                bad_moduli.push(em as i64);
            }
        }
        if e.pipe_density > 0.0 {
            let rho = round_dec(density_kg_m3(e.pipe_density, U_PIPE_DENSITY), 0);
            if (rho - base_mat.density_kg_m3).abs() > 0.01 * base_mat.density_kg_m3
                && !bad_densities.contains(&(rho as i64))
            {
                bad_densities.push(rho as i64);
            }
        }
        if e.poisson > 0.0 && (e.poisson - base_mat.nu).abs() > 0.02 {
            let nu_r = round_dec(e.poisson, 3);
            if !bad_poissons.iter().any(|&x: &f64| (x - nu_r).abs() < 1e-6) {
                bad_poissons.push(nu_r);
            }
        }
        if fluid_density_detected.is_none() && e.fluid_density > 0.0 {
            let fd = density_kg_m3(e.fluid_density, U_FLUID_DENSITY);
            if fd.is_finite() && fd > 1.0 {
                fluid_density_detected = Some(round_dec(fd, 2));
            }
        }
    }
    if !bad_moduli.is_empty() {
        warnings.push(ImportWarning::new(
            "ciiModulus",
            format!(
                "File Young's modulus differs from A106 Gr. B: {} MPa",
                bad_moduli
                    .iter()
                    .map(|v| v.to_string())
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
            None,
        ));
    }
    if !bad_densities.is_empty() {
        warnings.push(ImportWarning::new(
            "ciiDensity",
            format!(
                "File pipe density differs from A106 Gr. B: {} kg/m^3",
                bad_densities
                    .iter()
                    .map(|v| v.to_string())
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
            None,
        ));
    }
    if !bad_poissons.is_empty() {
        warnings.push(ImportWarning::new(
            "ciiPoisson",
            format!(
                "File Poisson's ratio differs from 0.30: {}",
                bad_poissons
                    .iter()
                    .map(|v| format!("{:.3}", v))
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
            None,
        ));
    }

    // Build initial segments from elements.
    let mut segments: Vec<CiiSegment> = Vec::with_capacity(raw.elements.len());
    // Maps segment index -> 0-based index into `raw.bends`.
    let mut bend_of: BTreeMap<usize, usize> = BTreeMap::new();

    for e in &raw.elements {
        let delta = to_z_up([
            length_m(e.delta[0]),
            length_m(e.delta[1]),
            length_m(e.delta[2]),
        ]);
        let od = diameter_mm(e.od);
        let wall = wall_mm(e.wall);
        // Identify the source endpoints before splitting a reducer or bend.
        // The nearest catalog label must not stand in for missing dimensions.
        if !(wall > 0.0 && od > 2.0 * wall) {
            warnings.push(ImportWarning::new(
                "ciiInvalidDimensions",
                format!("N{} to N{} has OD {od} mm and wall {wall} mm. Check the source dimensions and units before solving.", e.from, e.to),
                Some(e.line),
            ));
        }
        let (dn, schedule) = resolve_pipe(e.od, e.wall, e.line, &mut warnings);
        let ins_thk = if e.insulation > 0.0 {
            length_m(e.insulation)
        } else {
            0.0
        };
        let ins_rho = if ins_thk > 0.0 {
            if e.insulation_density > 0.0 {
                round_dec(density_kg_m3(e.insulation_density, U_INS_DENSITY), 1)
            } else {
                DEFAULT_INSULATION_DENSITY
            }
        } else {
            0.0
        };

        let bend_radius_m = raw.bends.get(e.aux.bend.wrapping_sub(1)).and_then(|bend| {
            if bend.radius > 0.0 {
                bend_of.insert(segments.len(), e.aux.bend - 1);
                Some(length_m(bend.radius))
            } else {
                warnings.push(ImportWarning::new(
                    "ciiBendRadius",
                    "Non-positive bend radius; using a straight corner",
                    Some(e.line),
                ));
                None
            }
        });
        let rigid_mass_kg = raw.rigids.get(e.aux.rigid.wrapping_sub(1)).map(|rigid| {
            if rigid.weight < 0.0 {
                warnings.push(ImportWarning::new(
                    "ciiRigidWeight",
                    "Negative rigid weight; treating as weightless",
                    Some(e.line),
                ));
            }
            force_n(rigid.weight.max(0.0)) / GRAVITY
        });

        segments.push(CiiSegment {
            source_idx: e.index,
            od_m: diameter_mm(e.od) / 1000.0,
            wall_m: wall_mm(e.wall) / 1000.0,
            from: ids[&e.from],
            to: ids[&e.to],
            delta,
            dn,
            schedule,
            insulation_thickness_m: ins_thk,
            insulation_density_kg_m3: ins_rho,
            bend_radius_m,
            bend_flanged_ends: raw.bends.get(e.aux.bend.wrapping_sub(1)).filter(|bend| bend.radius > 0.0).map_or(0, |bend| {
                match bend.bend_type {
                    0.0 => 0,
                    1.0 => 1,
                    2.0 => 2,
                    code => {
                        warnings.push(ImportWarning::new("ciiBendType",
                            format!("Unknown BEND flange code {code}; modeled without flange correction"), Some(e.line)));
                        0
                    }
                }
            }),
            bend_flexibility_factor: raw
                .bends
                .get(e.aux.bend.wrapping_sub(1))
                .filter(|bend| bend.radius > 0.0)
                .and_then(|bend| bend.flexibility_factor),
            bend_miter_joints: raw
                .bends
                .get(e.aux.bend.wrapping_sub(1))
                .filter(|bend| bend.radius > 0.0)
                .and_then(|bend| bend.miter_joints),
            bend_arc: None,
            rigid_mass_kg,
        });
    }

    // Reconstruct 3D node positions via BFS from `#$ COORDS` seeds and element deltas.
    let mut positions: HashMap<NodeId, Vec3> = HashMap::new();
    let mut incident: HashMap<NodeId, Vec<&CiiSegment>> = HashMap::new();
    for segment in &segments {
        incident.entry(segment.from).or_default().push(segment);
        incident.entry(segment.to).or_default().push(segment);
    }
    let walk_from = |start, start_pos, positions: &mut HashMap<NodeId, Vec3>| {
        positions.insert(start, start_pos);
        let mut queue = VecDeque::from([start]);
        while let Some(node) = queue.pop_front() {
            let pos = positions[&node];
            for segment in &incident[&node] {
                let (peer, target) = if segment.from == node {
                    (segment.to, add3(pos, segment.delta))
                } else {
                    (segment.from, sub3(pos, segment.delta))
                };
                if let std::collections::hash_map::Entry::Vacant(entry) = positions.entry(peer) {
                    entry.insert(target);
                    queue.push_back(peer);
                }
            }
        }
    };

    for c in &raw.coords {
        if let Some(&id) = ids.get(&c.node) {
            let seed = to_z_up([length_m(c.at[0]), length_m(c.at[1]), length_m(c.at[2])]);
            match positions.get(&id) {
                None => walk_from(id, seed, &mut positions),
                Some(&pos) if norm3(sub3(pos, seed)) > CLOSURE_NOTE_M => {
                    warnings.push(ImportWarning::new(
                        "ciiCoordinateMismatch",
                        format!(
                            "COORDS for node {} disagrees with the element deltas",
                            c.node
                        ),
                        None,
                    ))
                }
                _ => (),
            }
        }
    }
    // A piping segment reached from nothing placed starts where a restraint with a connecting
    // node ties its first node to a placed node (a hinge or swivel between two pipe ends is
    // modeled that way, on coincident nodes), otherwise at the origin. A connecting-node
    // restraint couples the two nodes' movements wherever they are, so this placement changes
    // no result; it lets the coupling be a zero-length link.
    let mut partners: HashMap<NodeId, Vec<NodeId>> = HashMap::new();
    for r in raw.restraints.iter().flatten() {
        if let (true, Some(&a), Some(&b)) = (
            r.connecting_node > 0,
            ids.get(&r.node),
            ids.get(&r.connecting_node),
        ) {
            partners.entry(a).or_default().push(b);
            partners.entry(b).or_default().push(a);
        }
    }
    loop {
        let tied = segments
            .iter()
            .flat_map(|s| [s.from, s.to])
            .filter(|n| !positions.contains_key(n))
            .find_map(|n| {
                partners
                    .get(&n)
                    .and_then(|p| p.iter().find_map(|b| positions.get(b).copied()))
                    .map(|at| (n, at))
            });
        if let Some((node, at)) = tied {
            walk_from(node, at, &mut positions);
        } else if let Some(s) = segments.iter().find(|s| !positions.contains_key(&s.from)) {
            walk_from(s.from, [0.0, 0.0, 0.0], &mut positions);
        } else {
            break;
        }
    }

    // Check loop closure.
    for s in &mut segments {
        if let (Some(&p_from), Some(&p_to)) = (positions.get(&s.from), positions.get(&s.to)) {
            let closing = sub3(p_to, p_from);
            let miss = norm3(sub3(closing, s.delta));
            if miss > CLOSURE_NOTE_M {
                warnings.push(ImportWarning::new(
                    "ciiLoopClosed",
                    format!(
                        "Closed loop mismatch on {}-{}: {:.1} mm",
                        s.from,
                        s.to,
                        miss * 1000.0
                    ),
                    None,
                ));
            }
            s.delta = closing;
        }
    }

    // Helper to split segment `idx` at distance `from_start` from `segments[idx].from`.
    let split_segment = |idx: usize,
                         from_start: f64,
                         segments: &mut Vec<CiiSegment>,
                         bend_of: &mut BTreeMap<usize, usize>,
                         positions: &mut HashMap<NodeId, Vec3>,
                         alloc: &mut dyn FnMut() -> NodeId|
     -> NodeId {
        let len = norm3(segments[idx].delta);
        if !(from_start > 1e-4 && from_start < len - 1e-4) {
            return if from_start <= 1e-4 {
                segments[idx].from
            } else {
                segments[idx].to
            };
        }
        let new_id = alloc();
        let orig = segments[idx].clone();
        let first_delta = mul3(orig.delta, from_start / len);
        let second_delta = sub3(orig.delta, first_delta);
        let new_pos = add3(positions[&orig.from], first_delta);
        positions.insert(new_id, new_pos);

        let first = CiiSegment {
            to: new_id,
            delta: first_delta,
            bend_radius_m: None,
            rigid_mass_kg: orig.rigid_mass_kg.map(|m| m * from_start / len),
            ..orig.clone()
        };
        let second = CiiSegment {
            from: new_id,
            delta: second_delta,
            rigid_mass_kg: orig.rigid_mass_kg.map(|m| m * (len - from_start) / len),
            ..orig
        };

        segments[idx] = first;
        segments.insert(idx + 1, second);

        // Shift bend indices >= idx up by 1 (the bend stays on the second half!).
        let shifted: Vec<(usize, usize)> = bend_of
            .iter()
            .filter(|(&k, _)| k >= idx)
            .map(|(&k, &b)| (k, b))
            .collect();
        for (k, _) in &shifted {
            bend_of.remove(k);
        }
        for (k, b) in shifted {
            bend_of.insert(k + 1, b);
        }
        new_id
    };

    // Split reducer elements at mid-length.
    let mut reducer_count = 0usize;
    let mut extra_splits = 0usize;
    for e in &raw.elements {
        if e.aux.reducer == 0 {
            continue;
        }
        let Some(red) = raw.reducers.get(e.aux.reducer - 1) else {
            continue;
        };
        if red.od <= 0.0 {
            warnings.push(ImportWarning::new(
                "ciiReducerSkipped",
                "Reducer has no positive far-end diameter",
                Some(e.line),
            ));
            continue;
        }
        let idx = e.index + extra_splits;
        if idx >= segments.len() {
            continue;
        }
        let far_wall = if red.wall > 0.0 { red.wall } else { e.wall };
        let (far_dn, far_sched) = resolve_pipe(red.od, far_wall, e.line, &mut warnings);
        let near_dn = segments[idx].dn;
        if (diameter_mm(red.od) / 1000.0 - segments[idx].od_m).abs() < 1e-9
            && (wall_mm(far_wall) / 1000.0 - segments[idx].wall_m).abs() < 1e-9
        {
            warnings.push(ImportWarning::new(
                "ciiReducerSkipped",
                "Reducer end dimensions match",
                Some(e.line),
            ));
            continue;
        }
        let half = norm3(segments[idx].delta) * 0.5;
        let prev_len = segments.len();
        let midpoint = split_segment(
            idx,
            half,
            &mut segments,
            &mut bend_of,
            &mut positions,
            &mut alloc_node_id,
        );
        if segments.len() > prev_len {
            stress_data.cii_reducer_midpoints.push(midpoint);
            extra_splits += 1;
            reducer_count += 1;
            segments[idx + 1].dn = far_dn;
            segments[idx + 1].schedule = far_sched;
            segments[idx + 1].od_m = diameter_mm(red.od) / 1000.0;
            segments[idx + 1].wall_m = wall_mm(far_wall) / 1000.0;
            warnings.push(ImportWarning::new(
                "ciiReducer",
                format!(
                    "Split reducer {}-{} at midpoint: DN {} -> DN {}",
                    e.from, e.to, near_dn, far_dn
                ),
                Some(e.line),
            ));
        }
    }

    // Expand a bend when a real attachment needs a node on its arc. The regular
    // virtual-corner representation remains suitable for bends without attachments.
    let mentioned: HashSet<_> = raw
        .restraints
        .iter()
        .flatten()
        .map(|r| r.node)
        .chain(raw.hangers.iter().map(|h| h.node))
        .chain(
            raw.displacements
                .iter()
                .filter(|d| d.held.iter().any(|&h| h))
                .map(|d| d.node),
        )
        .chain(
            raw.forces
                .iter()
                .filter(|f| f.vectors.iter().flatten().any(|&v| v != 0.0))
                .map(|f| f.node),
        )
        .collect();
    let mut station_ids = HashMap::new();
    let mut review_ends = review.is_some().then(HashMap::new);
    for (&incoming, &bend_index) in &bend_of {
        let bend = &raw.bends[bend_index];
        let corner_node = raw.elements[segments[incoming].source_idx].to;
        let attachment = mentioned.contains(&corner_node)
            || bend
                .nodes
                .iter()
                .any(|station| mentioned.contains(&station.node));
        let placed = expand_bend(
            incoming,
            bend,
            attachment,
            &ids,
            &mut segments,
            &mut positions,
            &mut station_ids,
            review_ends.as_mut(),
            &mut alloc_node_id,
            &mut warnings,
        );
        if let Some(placed) = placed {
            if bend.miter_joints.is_some() {
                warnings.push(ImportWarning::new("ciiMiterBend",
                    format!("Miter bend at node {corner_node} carries stations or attachments on its arc; modeled as a smooth bend without the miter factors"),
                    None));
            }
            stress_data.cii_bends.push(placed);
        } else if attachment {
            warnings.push(ImportWarning::new("ciiBendNode",
                format!("Bend at node {corner_node} has an ambiguous or short tangent; using the virtual corner where possible"),
                None));
        }
    }
    if let Some(ends) = review_ends {
        check_station_ids(&raw, &ids, &ends, &mut warnings)?;
    }
    let resolve_support_node = |caesar_node| {
        station_ids
            .get(&caesar_node)
            .or_else(|| ids.get(&caesar_node))
            .copied()
    };

    // Collect restraint parts, spring hangers, displacements, and external nodal forces.
    let mut parts_by_node: HashMap<NodeId, Vec<CiiRestraintPart>> = HashMap::new();
    let mut imposed_disp: HashMap<NodeId, Vec3> = HashMap::new();
    let mut branch_labels: HashMap<NodeId, &'static str> = HashMap::new();

    let axis_at = |id: NodeId, segments: &[CiiSegment]| -> Option<Vec3> {
        segments
            .iter()
            .find(|s| s.from == id || s.to == id)
            .map(|s| s.delta)
    };

    // 1. Restraints (`#$ RESTRANT`)
    // A mapped node can still disappear with the last incident segment.
    // Check the resolved destination, since a joined node may have a live alias.
    let mut restraint_targets = Vec::new();
    let mut seen_restraint_blocks = HashSet::new();
    let pipe_nodes: HashSet<NodeId> = segments.iter().flat_map(|s| [s.from, s.to]).collect();
    let mut links: BTreeMap<(NodeId, NodeId), [bool; 6]> = BTreeMap::new();
    let mut link_labels: BTreeMap<(NodeId, NodeId), Vec<String>> = BTreeMap::new();
    let mut bilinear: Vec<String> = Vec::new();
    let mut snubbers: Vec<String> = Vec::new();
    let mut losses = support_loss::SupportLosses::default();
    let mut finite_stiffness: Vec<(String, f64, usize)> = Vec::new();
    for e in &raw.elements {
        if e.aux.restraint == 0 || !seen_restraint_blocks.insert(e.aux.restraint) {
            continue;
        }
        let Some(block) = raw.restraints.get(e.aux.restraint - 1) else {
            continue;
        };
        for r in block {
            if joined_restraints.contains(&(r.node, r.connecting_node)) {
                // Both ends of this rigid anchor resolve to the same input point.
                // The last incident element can still be removed below.
                if let Some(id) = resolve_support_node(r.node) {
                    restraint_targets.push((r.node, id, Some(r.restraint_type), Some(e.line)));
                }
                warnings.push(ImportWarning::new(
                    "ciiJoined",
                    format!(
                        "CNODE rigid anchor joined node {} to {}",
                        r.node, r.connecting_node
                    ),
                    Some(e.line),
                ));
                continue;
            }
            let Some(node_id) = resolve_support_node(r.node) else {
                warnings.push(ImportWarning::new(
                    "ciiRestraintSkipped",
                    format!(
                        "Restraint {} {} could not be placed on a pipe node",
                        r.node,
                        restraint_type_name(r.restraint_type)
                    ),
                    Some(e.line),
                ));
                continue;
            };

            restraint_targets.push((r.node, node_id, Some(r.restraint_type), Some(e.line)));
            let name = restraint_type_name(r.restraint_type);
            let at = format!("{} {}", r.node, name);

            if !matches!(r.restraint_type, 10..=12)
                && r.cosines.iter().any(|&c| c != 0.0)
                && axis_of(to_z_up(r.cosines)).is_none()
            {
                warnings.push(ImportWarning::new(
                    "ciiSkewed",
                    format!("Skewed restraint {} skipped", at),
                    Some(e.line),
                ));
                continue;
            }
            let rotational = matches!(r.restraint_type, 5..=7 | 19..=24 | 39..=41);
            // A rigid double-acting X, Y, Z, RX, RY or RZ restraint between two pipe nodes joins
            // them in that DOF (with all six it is a joint, with fewer a hinge or swivel); it
            // has no support of its own.
            let linked = (r.connecting_node > 0
                && matches!(r.restraint_type, 2..=7)
                && r.gap == 0.0
                && !(r.stiffness > 0.0
                    && english_stiffness(r.stiffness, rotational) < RIGID_ENGLISH))
                .then(|| resolve_support_node(r.connecting_node))
                .flatten()
                .filter(|&other| {
                    other != node_id
                        && pipe_nodes.contains(&other)
                        && pipe_nodes.contains(&node_id)
                        && matches!(
                            (positions.get(&node_id), positions.get(&other)),
                            (Some(&a), Some(&b)) if norm3(sub3(a, b)) <= CNODE_COINCIDENCE_M
                        )
                });
            if let Some(other) = linked {
                let k = ((r.restraint_type - 2) % 3) as usize;
                let dof = if r.restraint_type >= 5 { 3 } else { 0 } + axis_map[k];
                let key = (node_id.min(other), node_id.max(other));
                links.entry(key).or_insert([false; 6])[dof] = true;
                if r.friction > 0.0 {
                    losses.link_friction(&at, r.friction);
                }
                link_labels
                    .entry(key)
                    .or_default()
                    .push(format!("{} {}", r.node, name));
                continue;
            }
            if r.connecting_node > 0 {
                warnings.push(ImportWarning::new(
                    "ciiConnected",
                    format!(
                        "Restraint {} connecting node {} treated as grounded",
                        at, r.connecting_node
                    ),
                    Some(e.line),
                ));
            }
            let flex_stiffness = if r.stiffness > 0.0
                && english_stiffness(r.stiffness, rotational) < RIGID_ENGLISH
            {
                Some(if rotational {
                    rot_stiffness_knm_rad(r.stiffness)
                } else {
                    stiffness_kn_m(r.stiffness)
                })
            } else {
                None
            };

            let friction = if r.friction > 0.0 {
                Some(r.friction)
            } else {
                None
            };
            let gap_m = if r.gap > 0.0 {
                Some(length_m(r.gap))
            } else {
                None
            };

            let axis = axis_at(node_id, &segments);
            let finite_at = flex_stiffness.map(|k| (at.clone(), k));
            let part_opt: Option<CiiRestraintPart> = match r.restraint_type {
                1 => Some(CiiRestraintPart {
                    kind: CiiPartKind::Anchor,
                    label: "anchor".into(),
                    at,
                    friction,
                    gap_m,
                    sense: None,
                    flex_stiffness,
                }),
                8 => {
                    let along = axis.and_then(axis_of);
                    // Direction cosines on a guide of a vertical pipe give the one horizontal
                    // direction it restrains: a CAESAR II output of such a model reports no
                    // load on the other horizontal axis under a large movement along it (the
                    // CAESAR II manual is not at hand to confirm the convention).
                    let guided = r
                        .cosines
                        .iter()
                        .any(|&c| c != 0.0)
                        .then(|| axis_of(to_z_up(r.cosines)))
                        .flatten()
                        .filter(|&d| d != 2);
                    if along.is_none() {
                        warnings.push(ImportWarning::new(
                            "ciiSkewed",
                            format!("Guide {} on skewed pipe skipped", at),
                            Some(e.line),
                        ));
                        None
                    } else if let (Some(2), Some(d)) = (along, guided) {
                        warnings.push(ImportWarning::new(
                            "ciiGuideDirection",
                            format!(
                                "Guide {} on a vertical pipe restrains {} only, as its direction cosines give",
                                at,
                                ["X", "Y", "Z"][d]
                            ),
                            Some(e.line),
                        ));
                        let mut dofs = [false; 6];
                        dofs[d] = true;
                        Some(CiiRestraintPart {
                            kind: CiiPartKind::Custom(dofs),
                            label: format!("guide {}", ["X", "Y", "Z"][d]),
                            at,
                            friction,
                            gap_m,
                            sense: None,
                            flex_stiffness,
                        })
                    } else {
                        Some(CiiRestraintPart {
                            kind: CiiPartKind::Guide,
                            label: "guide".into(),
                            at,
                            friction,
                            gap_m,
                            sense: None,
                            flex_stiffness,
                        })
                    }
                }
                9 | 25 | 26 => {
                    if axis.and_then(axis_of).is_none() {
                        warnings.push(ImportWarning::new(
                            "ciiSkewed",
                            format!("Limit stop {} on skewed pipe skipped", at),
                            Some(e.line),
                        ));
                        None
                    } else {
                        Some(CiiRestraintPart {
                            kind: CiiPartKind::LineStop,
                            label: "lineStop".into(),
                            at,
                            friction,
                            gap_m,
                            sense: match r.restraint_type {
                                25 => Some('+'),
                                26 => Some('-'),
                                _ => None,
                            },
                            flex_stiffness,
                        })
                    }
                }
                2..=4 => {
                    let k = (r.restraint_type - 2) as usize;
                    let mut dofs = [false; 6];
                    dofs[axis_map[k]] = true;
                    Some(CiiRestraintPart {
                        kind: CiiPartKind::Custom(dofs),
                        label: format!("stop {}", ["X", "Y", "Z"][axis_map[k]]),
                        at,
                        friction,
                        gap_m,
                        sense: None,
                        flex_stiffness,
                    })
                }
                5..=7 | 19..=24 => {
                    let (k, sense) = match r.restraint_type {
                        19..=21 => (r.restraint_type - 19, Some('+')),
                        22..=24 => (r.restraint_type - 22, Some('-')),
                        _ => (r.restraint_type - 5, None),
                    };
                    let k = k as usize;
                    let mut dofs = [false; 6];
                    dofs[3 + axis_map[k]] = true;
                    Some(CiiRestraintPart {
                        kind: CiiPartKind::Custom(dofs),
                        label: format!("stop R{}", ["X", "Y", "Z"][axis_map[k]]),
                        at,
                        friction,
                        gap_m,
                        sense,
                        flex_stiffness,
                    })
                }
                13..=18 => {
                    let k = ((r.restraint_type - 13) % 3) as usize;
                    let mapped_axis = axis_map[k];
                    if mapped_axis == 2 && r.restraint_type <= 15 {
                        Some(CiiRestraintPart {
                            kind: CiiPartKind::Rest,
                            label: "rest".into(),
                            at,
                            friction,
                            gap_m,
                            sense: None,
                            flex_stiffness,
                        })
                    } else {
                        let plus = (r.restraint_type <= 15) != (y_up && k == 2);
                        let mut dofs = [false; 6];
                        dofs[mapped_axis] = true;
                        Some(CiiRestraintPart {
                            kind: CiiPartKind::Custom(dofs),
                            label: format!("stop {}", ["X", "Y", "Z"][mapped_axis]),
                            at,
                            friction,
                            gap_m,
                            sense: Some(if plus { '+' } else { '-' }),
                            flex_stiffness,
                        })
                    }
                }
                10..=12 => {
                    // Double-acting snubber: held under the occasional loads and in the modal
                    // and spectrum analyses, free under weight, pressure and thermal growth.
                    let k = axis_map[(r.restraint_type - 10) as usize];
                    let mut direction = [0.0; 3];
                    direction[k] = 1.0;
                    if r.cosines != [0.0; 3] {
                        let length = norm3(r.cosines);
                        if !length.is_finite() || length <= 1e-12 {
                            warnings.push(ImportWarning::new(
                                "ciiRestraintSkipped",
                                format!("Invalid direction for snubber {at}. Snubber skipped."),
                                Some(e.line),
                            ));
                            continue;
                        }
                        direction = mul3(to_z_up(r.cosines), 1.0 / length);
                    }
                    if gap_m.is_some() || friction.is_some() {
                        warnings.push(ImportWarning::new(
                            "ciiSnubber",
                            format!("Snubber {} imported without its gap and friction", at),
                            Some(e.line),
                        ));
                    }
                    stress_data.snubbers.entry(node_id).or_default().push(piping_ir::Snubber {
                        direction,
                        stiffness_kn_m: flex_stiffness,
                    });
                    snubbers.push(at);
                    None
                }
                36..=41 => {
                    // Double-acting bilinear restraint: K1 in the stiffness field, K2 and the
                    // yield load Fy in the gap and friction fields (CAESAR II User's Guide,
                    // restraint types X2 ... RZ2 and the Mu field). Held with K1 throughout:
                    // right while the load stays under Fy.
                    let k = ((r.restraint_type - 36) % 3) as usize;
                    let rot = r.restraint_type >= 39;
                    let mut dofs = [false; 6];
                    let dof = if rot { 3 } else { 0 } + axis_map[k];
                    dofs[dof] = true;
                    let fy = if rot { moment_nm(r.friction) } else { force_n(r.friction) } / 1000.0;
                    stress_data.bilinear_stops.entry(node_id).or_default().push(piping_ir::BilinearStop {
                        dof,
                        yield_load: (fy.is_finite() && fy > 0.0).then_some(fy),
                        second_stiffness: if rot { rot_stiffness_knm_rad(r.gap) } else { stiffness_kn_m(r.gap) },
                    });
                    bilinear.push(format!("{} (Fy {})", at, r.friction));
                    Some(CiiRestraintPart {
                        kind: CiiPartKind::Custom(dofs),
                        label: format!(
                            "stop {}{}",
                            if rot { "R" } else { "" },
                            ["X", "Y", "Z"][axis_map[k]]
                        ),
                        at,
                        friction: None,
                        gap_m: None,
                        sense: None,
                        flex_stiffness,
                    })
                }
                _ => {
                    warnings.push(ImportWarning::new(
                        "ciiRestraintSkipped",
                        format!("Unsupported restraint type {}", at),
                        Some(e.line),
                    ));
                    None
                }
            };

            // A skipped restraint has its own warning and keeps no stiffness.
            if let Some((at, k)) = finite_at
                .filter(|_| part_opt.is_some() || matches!(r.restraint_type, 10..=12))
            {
                finite_stiffness.push((at, k, e.line));
            }
            if let Some(part) = part_opt {
                parts_by_node.entry(node_id).or_default().push(part);
            }
        }
    }
    if !snubbers.is_empty() {
        warnings.push(ImportWarning::new(
            "ciiSnubber",
            format!(
                "Snubbers act in the occasional cases and the modal and spectrum analyses only: {}",
                snubbers.join(", ")
            ),
            None,
        ));
    }
    if !bilinear.is_empty() {
        warnings.push(ImportWarning::new(
            "ciiBilinear",
            format!(
                "Bilinear restraints use initial stiffness K1 by default. Fy and K2 are retained for the optional static review: {}",
                bilinear.join(", ")
            ),
            None,
        ));
    }
    for (&(a, b), &dofs) in &links {
        stress_data
            .node_links
            .push(piping_ir::NodeLink { a, b, dofs });
        warnings.push(ImportWarning::new(
            "ciiNodeLink",
            format!(
                "Nodes {a} and {b} joined in {} by restraints with a connecting node ({})",
                ["X", "Y", "Z", "RX", "RY", "RZ"]
                    .iter()
                    .zip(dofs)
                    .filter(|(_, held)| *held)
                    .map(|(n, _)| *n)
                    .collect::<Vec<_>>()
                    .join(", "),
                link_labels[&(a, b)].join(", ")
            ),
            None,
        ));
    }

    // 2. Spring hangers (`#$ MISCEL_1`)
    for h in &raw.hangers {
        if h.node == 0 {
            continue;
        }
        let Some(node_id) = resolve_support_node(h.node) else {
            warnings.push(ImportWarning::new(
                "ciiRestraintSkipped",
                format!("Hanger at node {} could not be placed", h.node),
                None,
            ));
            continue;
        };
        restraint_targets.push((h.node, node_id, None, None));
        let rate_kn_m = if h.rate > 0.0 {
            round_dec(stiffness_kn_m(h.rate) * h.count as f64, 3)
        } else {
            0.0
        };
        parts_by_node
            .entry(node_id)
            .or_default()
            .push(CiiRestraintPart {
                kind: CiiPartKind::Spring {
                    rate_kn_m,
                    cold_load_kn: force_n(h.cold_load.max(0.0)) * h.count as f64 / 1000.0,
                },
                label: "spring".into(),
                at: format!("{} HANGER", h.node),
                friction: None,
                gap_m: None,
                sense: None,
                flex_stiffness: None,
            });
        if h.connecting_node > 0 {
            warnings.push(ImportWarning::new(
                "ciiConnected",
                format!("Hanger at node {} connecting node ignored", h.node),
                None,
            ));
        }
        let preset = if h.cold_load > 0.0 {
            format!(", {:.2} kN", force_n(h.cold_load) / 1000.0)
        } else {
            String::new()
        };
        if rate_kn_m > 0.0 {
            warnings.push(ImportWarning::new(
                "ciiHanger",
                format!("Spring hanger at {}: {} kN/m{}", h.node, rate_kn_m, preset),
                None,
            ));
        } else {
            warnings.push(ImportWarning::new(
                "ciiHangerToSize",
                format!("Unsized spring hanger at {}{}", h.node, preset),
                None,
            ));
        }
    }

    // 3. Displacements (`#$ DISPLMNT`)
    if raw.displacements.iter().any(|d| d.node > 0 && d.moved) {
        warnings.push(ImportWarning::new("ciiDisplacementUnits",
            "DISPLMNT translations use the UNITS length factor and rotations are interpreted as degrees", None));
    }
    // Keep each explicit destination until degenerate edges and orphan
    // nodes have been removed. Held zeros from other slots are not records.
    let mut movement_targets = Vec::new();
    let mut seen_displacement_blocks = HashSet::new();
    for e in &raw.elements {
        if e.aux.displacement == 0 || !seen_displacement_blocks.insert(e.aux.displacement) {
            continue;
        }
        let start = (e.aux.displacement - 1).saturating_mul(2);
        let Some(block) = raw.displacements.get(start..start.saturating_add(2)) else {
            continue;
        };
        for d in block {
            if d.node == 0 || !d.held.iter().any(|&h| h) {
                continue;
            }
            let on_pipe = ids.contains_key(&d.node)
                || raw
                    .bends
                    .iter()
                    .any(|b| b.nodes.iter().any(|bn| bn.node == d.node));
            // An anchor tying a pipe node to an off-pipe connecting node makes the pipe node
            // follow it in all six DOFs, so a displacement given on that connecting node moves
            // the anchored pipe node.
            let anchored_via = raw
                .restraints
                .iter()
                .flatten()
                .find(|r| {
                    r.restraint_type == 1
                        && r.connecting_node == d.node
                        && r.gap == 0.0
                        && !(r.stiffness > 0.0
                            && english_stiffness(r.stiffness, false) < RIGID_ENGLISH)
                        && ids.contains_key(&r.node)
                })
                .map(|r| r.node);
            let node_id = if on_pipe {
                resolve_support_node(d.node)
            } else if let Some(pipe_node) = anchored_via {
                warnings.push(ImportWarning::new(
                    "ciiDisplacementVia",
                    format!(
                        "Displacement of node {} applied to pipe node {pipe_node}, anchored to it",
                        d.node
                    ),
                    Some(e.line),
                ));
                resolve_support_node(pipe_node)
            } else if raw.sections.get("EQUIPMNT").is_some_and(|&n| n > 0) {
                warnings.push(ImportWarning::new("ciiDisplacementOff",
                    format!("Off-pipe displacement node {} approximated at end {} of its owner element; equipment flexibility is unavailable", d.node, e.to),
                    Some(e.line)));
                ids.get(&e.to).copied()
            } else {
                warnings.push(ImportWarning::new(
                    "ciiDisplacementOff",
                    format!("Off-pipe displacement node {} could not be placed", d.node),
                    Some(e.line),
                ));
                None
            };
            if node_id.is_none() || (!on_pipe && anchored_via.is_none()) {
                if let Some(r) = review.as_deref_mut() {
                    for (state, vector) in r.movements.iter_mut().zip(&d.vectors) {
                        if vector.iter().copied().any(displacement_specified) {
                            *state = Coverage::Incomplete;
                        }
                    }
                }
            }
            let Some(node_id) = node_id else {
                continue;
            };

            let mut dofs = [false; 6];
            for k in 0..6 {
                if d.held[k] {
                    let target = if k < 3 {
                        axis_map[k]
                    } else {
                        3 + axis_map[k - 3]
                    };
                    dofs[target] = true;
                }
            }
            let kind = if dofs.iter().all(|&b| b) {
                CiiPartKind::Anchor
            } else {
                CiiPartKind::Custom(dofs)
            };
            parts_by_node
                .entry(node_id)
                .or_default()
                .push(CiiRestraintPart {
                    kind,
                    label: "displacement".into(),
                    at: format!("{} DISPLMNT", d.node),
                    friction: None,
                    gap_m: None,
                    sense: None,
                    flex_stiffness: None,
                });

            // Held DOFs omitted in a particular vector stay fixed at zero in CAESAR.
            for cond in &conditions {
                let slot = cond.id[3..].parse::<usize>().unwrap() - 1;
                let v = d.vectors[slot];
                let mut movement = [None; 6];
                for (k, &held) in d.held.iter().enumerate() {
                    if held {
                        let factor = if y_up && k % 3 == 2 { -1.0 } else { 1.0 };
                        let value = if displacement_specified(v[k]) {
                            v[k]
                        } else {
                            0.0
                        };
                        let value = if k < 3 {
                            length_m(value)
                        } else {
                            value.to_radians()
                        };
                        movement[3 * (k / 3) + axis_map[k % 3]] = Some(factor * value);
                    }
                }
                let entry = stress_data
                    .cases
                    .entry(cond.id.clone())
                    .or_default()
                    .movements
                    .entry(node_id)
                    .or_insert([None; 6]);
                for (existing, next) in entry.iter_mut().zip(movement) {
                    if let Some(v) = next {
                        if existing.is_some_and(|old| old != v) {
                            if let Some(r) = review.as_deref_mut() {
                                r.movements[slot] = Coverage::Incomplete;
                            }
                            warnings.push(ImportWarning::new(
                                "ciiMovementConflict",
                                format!(
                                    "Conflicting prescribed movement at node {} in {}",
                                    d.node, cond.id
                                ),
                                Some(e.line),
                            ));
                        } else {
                            *existing = Some(v);
                        }
                    }
                }
                let moved = std::array::from_fn(|i| movement[i].unwrap_or(0.0));
                let nonzero = movement.iter().flatten().any(|&x| x != 0.0);
                if nonzero {
                    imposed_disp.entry(node_id).or_insert(moved);
                }
                if v.iter().copied().any(displacement_specified) {
                    movement_targets.push((slot, d.node, node_id, e.line, nonzero));
                }
            }
        }
    }

    // 4. Nodal forces & moments. The neutral file does not define combinations;
    // each active Fn is grouped with the corresponding Tn/Pn/Dn in the synthesized case.
    let mut seen_force_blocks = HashSet::new();
    for e in &raw.elements {
        if e.aux.force == 0 || !seen_force_blocks.insert(e.aux.force) {
            continue;
        }
        let start = (e.aux.force - 1).saturating_mul(2);
        let Some(block) = raw.forces.get(start..start.saturating_add(2)) else {
            continue;
        };
        for fc in block
            .iter()
            .filter(|fc| fc.node != 0 && fc.vectors.iter().flatten().any(|&v| v != 0.0))
        {
            let Some(node_id) = resolve_support_node(fc.node) else {
                if let Some(r) = review.as_deref_mut() {
                    for (state, vector) in r.forces.iter_mut().zip(&fc.vectors) {
                        if vector.iter().any(|&v| v != 0.0) {
                            *state = Coverage::Incomplete;
                        }
                    }
                }
                warnings.push(ImportWarning::new(
                    "ciiForceSkipped",
                    format!("Force node {} could not be placed", fc.node),
                    Some(e.line),
                ));
                continue;
            };
            for (slot, v) in fc
                .vectors
                .iter()
                .enumerate()
                .filter(|(_, v)| v.iter().any(|&x| x != 0.0))
            {
                let f_kn = to_z_up([force_n(v[0]), force_n(v[1]), force_n(v[2])]);
                let m_knm = to_z_up([moment_nm(v[3]), moment_nm(v[4]), moment_nm(v[5])]);
                let load = stress_data
                    .cases
                    .entry(format!("OPE{}", slot + 1))
                    .or_default()
                    .loads
                    .entry(node_id)
                    .or_insert([0.0; 6]);
                for (dst, value) in load.iter_mut().zip(f_kn.into_iter().chain(m_knm)) {
                    *dst += value / 1000.0;
                }
            }
        }
    }

    // 5. SIF & Tees (`#$ SIF&TEES`)
    let mut unread_notes: Vec<String> = Vec::new();
    // Elements meeting at each node: a branch connection needs a third pipe, the branch, whose
    // size enters every B31J Table 1-1 run SIF through d/D.
    let mut meeting: HashMap<usize, usize> = HashMap::new();
    for e in &raw.elements {
        *meeting.entry(e.from).or_default() += 1;
        *meeting.entry(e.to).or_default() += 1;
    }
    let mut branchless: Vec<String> = Vec::new();
    for e in &raw.elements {
        if e.aux.sif == 0 {
            continue;
        }
        if let Some(slots) = raw.sifs.get(e.aux.sif - 1) {
            for x in slots {
                if x.stated {
                    unread_notes.push(format!("SIF {}", x.node));
                }
                if x.sif_type == 0 {
                    continue;
                }
                if let (Some(joint), Some(nid)) = (sif_joint(x.sif_type), resolve_support_node(x.node)) {
                    // Entered SIF values (noted above as not read) replace the table one;
                    // only a blank entry takes the B31J joint SIF.
                    if !x.stated {
                        let held = stress_data.joints.entry(nid).or_insert(joint);
                        if *held != joint {
                            unread_notes.push(format!("conflicting SIF types at {}", x.node));
                        }
                    }
                    continue;
                }
                match (sif_branch_type(x.sif_type), resolve_support_node(x.node)) {
                    (Some((kind, label)), Some(nid))
                        if meeting.get(&x.node).copied().unwrap_or(0) < 3 =>
                    {
                        let pending = stress_data.pending_branch_sifs.entry(nid).or_insert(kind);
                        if *pending != kind {
                            unread_notes.push(format!("conflicting branch types at {}", x.node));
                        }
                        branchless.push(format!("{} ({label})", x.node));
                    }
                    (Some((branch, label)), Some(nid)) => {
                        if let Some(old) = stress_data.branches.get(&nid) {
                            if *old != branch {
                                unread_notes.push(format!("conflicting SIF types at {}", x.node));
                            }
                        } else {
                            branch_labels.insert(nid, label);
                            stress_data.branches.insert(nid, branch);
                        }
                    }
                    _ => {
                        unread_notes.push(format!(
                            "SIF {} at {}",
                            sif_type_name(x.sif_type),
                            x.node
                        ));
                    }
                }
            }
        }
    }

    auxiliary::report_losses(&raw, &mut warnings);

    // Unread sections diagnostics.
    let expjt_runs: Vec<String> = raw
        .elements
        .iter()
        .filter(|e| e.aux.expansion_joint > 0)
        .map(|e| format!("EXPJT {}-{}", e.from, e.to))
        .collect();
    for (sec_name, referenced) in [
        ("EXPJT", !expjt_runs.is_empty()),
        ("UNIFORM", raw.elements.iter().any(|e| e.aux.uniform > 0)),
        ("WIND", raw.elements.iter().any(|e| e.aux.wind > 0)),
        ("OFFSETS", raw.elements.iter().any(|e| e.aux.offset > 0)),
        ("ALLOWBLS", raw.elements.iter().any(|e| e.aux.allowable > 0)),
        ("FLANGES", raw.elements.iter().any(|e| e.aux.flange > 0)),
        ("EQUIPMNT", raw.elements.iter().any(|e| e.aux.equipment > 0)),
        ("NODENAME", raw.elements.iter().any(|e| e.aux.node_name > 0)),
    ] {
        if referenced || raw.sections.get(sec_name).copied().unwrap_or(0) > 0 {
            if sec_name == "EXPJT" && !expjt_runs.is_empty() {
                unread_notes.extend(expjt_runs.clone());
            } else {
                unread_notes.push(sec_name.to_string());
            }
        }
    }
    if raw.bends.iter().any(|b| b.auxiliary_parameters) {
        unread_notes.push("BEND miter/weld/section/override data".to_string());
    }
    if raw.reducers.iter().any(|r| r.transition_parameters) {
        unread_notes.push("REDUCERS transition parameters".to_string());
    }
    if raw.rigids.iter().any(|r| r.rigid_type != 0.0) {
        unread_notes.push("RIGID subtype".to_string());
    }
    for (name, &rows) in &raw.sections {
        if rows > 0
            && !matches!(
                name.as_str(),
                "VERSION"
                    | "CONTROL"
                    | "ELEMENTS"
                    | "AUX_DATA"
                    | "BEND"
                    | "RIGID"
                    | "RESTRANT"
                    | "DISPLMNT"
                    | "FORCMNT"
                    | "SIF&TEES"
                    | "REDUCERS"
                    | "MISCEL_1"
                    | "COORDS"
                    | "UNITS"
                    | "EXPJT"
                    | "UNIFORM"
                    | "WIND"
                    | "OFFSETS"
                    | "ALLOWBLS"
                    | "FLANGES"
                    | "EQUIPMNT"
                    | "NODENAME"
            )
        {
            unread_notes.push(name.clone());
        }
    }
    if !unread_notes.is_empty() {
        warnings.push(ImportWarning::new(
            "ciiNotRead",
            format!("Sections/items not modeled: {}", unread_notes.join(", ")),
            None,
        ));
    }
    if !branchless.is_empty() {
        warnings.push(ImportWarning::new(
            "ciiBranchWithoutBranch",
            format!(
                "Branch connection SIF type at a node without a branch pipe; the run SIFs of ASME B31J Table 1-1 depend on the branch size (d/D), so none is applied there: {}",
                branchless.join(", ")
            ),
            None,
        ));
    }

    // Corrosion allowance note.
    let allowances: Vec<f64> = raw
        .elements
        .iter()
        .filter(|e| e.corrosion > 0.0)
        .map(|e| round_dec(length_m(e.corrosion) * 1000.0, 2))
        .collect();
    if !allowances.is_empty() {
        let max_ca = allowances.iter().copied().fold(0.0_f64, f64::max);
        warnings.push(ImportWarning::new(
            "ciiCorrosion",
            format!("File specifies corrosion allowance up to {:.2} mm", max_ca),
            None,
        ));
    }

    // Collect sorted unique NodeIds referenced by segments.
    let mut node_ids: Vec<NodeId> = segments
        .iter()
        .flat_map(|s| [s.from, s.to])
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    node_ids.sort_unstable();

    let ir_nodes: Vec<PipingNode> = node_ids
        .iter()
        .map(|&id| {
            let pos = positions.get(&id).copied().unwrap_or([0.0, 0.0, 0.0]);
            let support = match parts_by_node.get(&id) {
                Some(list) if !list.is_empty() => {
                    let axis = axis_at(id, &segments);
                    let s = combine_parts(list, axis, &mut warnings);
                    losses.check(list, &s, axis);
                    if matches!(s, SupportKind::Flexible { .. }) {
                        let one_way = one_way_translations(list, axis);
                        if one_way.iter().any(|&d| d != 0) {
                            stress_data.one_way_dofs.insert(id, one_way);
                        }
                    }
                    if let SupportKind::Flexible { k_trans_kn_m, k_rot_knm_rad } = s {
                        let fixed = std::array::from_fn(|k| {
                            let rate = if k < 3 { k_trans_kn_m[k] } else { k_rot_knm_rad[k - 3] };
                            rate == RIGID_STIFFNESS_KN_M
                        });
                        if fixed.iter().any(|&b| b) {
                            stress_data.fixed_dofs.insert(id, fixed);
                        }
                    }
                    if matches!(s, SupportKind::Guide { .. }) {
                        let along = axis.and_then(axis_of);
                        let has_axial = |p: &&CiiRestraintPart| {
                            p.kind == CiiPartKind::LineStop || matches!(&p.kind, CiiPartKind::Custom(dofs)
                                if along.is_some_and(|a| dofs.iter().enumerate().all(|(i, &b)| b == (i == a))))
                        };
                        if let Some(clearance) = list.iter().filter(has_axial)
                            .map(|p| p.gap_m.unwrap_or(0.0)).reduce(f64::min)
                        {
                            stress_data.guide_stops.insert(id, clearance);
                        }
                    }
                    if list.len() > 1 {
                        warnings.push(ImportWarning::new(
                            "supportsMerged",
                            format!(
                                "Merged {} restraints at node {}: {}",
                                list.len(),
                                id,
                                list.iter()
                                    .map(|p| p.label.as_str())
                                    .collect::<Vec<_>>()
                                    .join(" + ")
                            ),
                            None,
                        ));
                    }
                    s
                }
                _ => SupportKind::Free,
            };

            let name = branch_labels
                .get(&id)
                .map(|b| format!("N{} ({})", id, b))
                .or_else(|| Some(format!("N{}", id)));

            PipingNode {
                id,
                name,
                position: [
                    round_dec(pos[0], 6),
                    round_dec(pos[1], 6),
                    round_dec(pos[2], 6),
                ],
                hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                support,
                imposed_displacement_m: imposed_disp.get(&id).copied(),
                external_load_kn: None,
            }
        })
        .collect();

    losses.report(finite_stiffness, &mut warnings);

    let mut extensions = input
        .map(|text| titles::Extensions::read(text, &segments, &mut warnings))
        .unwrap_or_default();
    let pump_count = extensions.pumps.len();
    let rigid_count = segments
        .iter()
        .enumerate()
        .filter(|(i, s)| s.rigid_mass_kg.is_some() && !extensions.pumps.contains_key(&(i + 1)))
        .count();
    if rigid_count > 0 {
        warnings.push(ImportWarning::new(
            "ciiRigidHydraulics",
            format!("{rigid_count} RIGID segment(s) use open valve placeholders (K = 0.5). Equipment identity and pump curves cannot be inferred. Verify before hydraulic analysis."),
            None,
        ));
    }

    let ir_edges: Vec<PipingEdge> = segments
        .iter()
        .enumerate()
        .map(|(idx, s)| {
            if let Some(pump) = extensions.pumps.remove(&(idx + 1)) {
                if let Some(geometry) = pump.geometry {
                    stress_data.pumps.insert(idx + 1, geometry);
                }
                return PipingEdge {
                    id: idx + 1,
                    name: pump.name,
                    from: s.from,
                    to: s.to,
                    kind: pump.kind,
                    material: "a106".to_string(),
                    hydraulic_data: piping_ir::model::EdgeHydraulicData {
                        pump_curve: pump.table,
                        ..Default::default()
                    },
                };
            }
            let kind = if let Some(mass_kg) = s.rigid_mass_kg {
                EdgeKind::Valve {
                    dn: s.dn,
                    schedule: s.schedule.clone(),
                    minor_loss_k: 0.5,
                    open: true,
                    mass_kg,
                    control: None,
                }
            } else {
                EdgeKind::Pipe {
                    dn: s.dn,
                    schedule: s.schedule.clone(),
                    roughness_m: DEFAULT_ROUGHNESS_M,
                    minor_loss_k: 0.0,
                    bend_radius_m: s.bend_radius_m,
                    insulation_thickness_m: s.insulation_thickness_m,
                    insulation_density_kg_m3: s.insulation_density_kg_m3,
                }
            };
            PipingEdge {
                hydraulic_data: Default::default(),
                id: idx + 1,
                name: Some(format!("E{}-{}", s.from, s.to)),
                from: s.from,
                to: s.to,
                kind,
                material: "a106".to_string(),
            }
        })
        .collect();

    let mut fluid = Fluid::water_20c();
    if let Some(fd) = fluid_density_detected {
        fluid.density_kg_m3 = fd;
        if (fd - Fluid::water_20c().density_kg_m3).abs() > 25.0 {
            fluid.name = format!("CII Fluid ({:.0} kg/m3)", fd);
        }
    }

    let mut materials = BTreeMap::new();
    materials.insert("a106".to_string(), base_mat);

    for (i, s) in segments.iter().enumerate() {
        let e = &raw.elements[s.source_idx];
        if let (Some(_), Some(joints)) = (s.bend_radius_m, s.bend_miter_joints) {
            stress_data.miter_bends.insert(i + 1, piping_ir::MiterBend { joints });
        }
        stress_data.sections.insert(
            i + 1,
            StressSection {
                od_m: s.od_m,
                wall_m: s.wall_m,
                corrosion_allowance_m: (e.corrosion > 0.0).then(|| length_m(e.corrosion)),
                fluid_density_kg_m3: density_kg_m3(e.fluid_density, U_FLUID_DENSITY).max(0.0),
                rigid_mass_kg: s.rigid_mass_kg,
                insulation_thickness_m: s.insulation_thickness_m,
                insulation_density_kg_m3: s.insulation_density_kg_m3,
                bend_arc: s.bend_arc,
                bend_flanged_ends: s.bend_flanged_ends,
                bend_flexibility_factor: s.bend_flexibility_factor,
            },
        );
        for cond in &conditions {
            let slot = cond.id[3..].parse::<usize>().unwrap() - 1;
            let t = e.temperatures[slot];
            let direct_strain = t != 0.0 && t.abs() < THERMAL_STRAIN_THRESHOLD;
            stress_data
                .cases
                .entry(cond.id.clone())
                .or_default()
                .edges
                .insert(
                    i + 1,
                    StressEdgeCase {
                        temperature_c: if (t == 0.0 && !zero_temperature[slot]) || direct_strain {
                            install_temp_c
                        } else {
                            celsius(t)
                        },
                        pressure_pa: kpa(pressure_raw(e, slot, pressure_present[slot])) * 1000.0,
                        thermal_strain: direct_strain.then_some(t),
                    },
                );
        }
    }
    warnings.push(ImportWarning::new("ciiLoadCases",
        "Synthesized OPE cases from same-index T/P/D/F fields. Blank temperatures use ambient; flags for source load combinations are unavailable.", None));

    let mut network = PipingNetwork {
        version: 1,
        name: "Imported CAESAR II".to_string(),
        install_temperature_c: install_temp_c,
        fluid,
        materials,
        conditions,
        nodes: ir_nodes,
        edges: ir_edges,
        stress_data,
        obstacles: Vec::new(),
    };

    finalize_network(&mut network, &mut warnings, max_design_pressure_pa, true);
    if pump_count > 0
        && network
            .edges
            .iter()
            .filter(|e| matches!(e.kind, EdgeKind::Pump { .. }))
            .count()
            != pump_count
    {
        return Err("CII topology discarded a defined pump. Check coincident endpoints.".into());
    }
    extensions.restore_loads(&mut network, &mut warnings);
    let live_edges: HashSet<_> = network.edges.iter().map(|e| e.id).collect();
    let live_nodes: HashSet<_> = network.nodes.iter().map(|n| n.id).collect();
    // A partial CNODE link is part of the restraint model. Dropping it
    // would free the surviving end and turn a rejected solve into a result.
    for link in &network.stress_data.node_links {
        for id in [link.a, link.b] {
            if !live_nodes.contains(&id) {
                return Err(format!(
                    "CII CNODE link N{}–N{} lost node N{id} during geometry cleanup. Check coincident endpoints.",
                    link.a, link.b
                ));
            }
        }
    }
    network
        .stress_data
        .sections
        .retain(|id, _| live_edges.contains(id));
    network
        .stress_data
        .miter_bends
        .retain(|id, _| live_edges.contains(id));
    network
        .stress_data
        .branches
        .retain(|id, _| live_nodes.contains(id));
    network
        .stress_data
        .guide_stops
        .retain(|id, _| live_nodes.contains(id));
    network
        .stress_data
        .fixed_dofs
        .retain(|id, _| live_nodes.contains(id));
    network.stress_data.bilinear_stops.retain(|id, _| live_nodes.contains(id));
    network
        .stress_data
        .one_way_dofs
        .retain(|id, _| live_nodes.contains(id));
    network
        .stress_data
        .joints
        .retain(|id, _| live_nodes.contains(id));
    // Only a direct, positive-length plain join can identify the original
    // reaction. Never guess from proximity, zero-length links or bend aliases.
    if let Some(loads) = review.as_deref_mut().filter(|_| !short_pairs.is_empty()) {
        let mut excluded = HashSet::new();
        for e in &raw.elements {
            if e.delta == [0.0; 3] {
                excluded.extend([ids[&e.from], ids[&e.to]]);
            }
        }
        for r in raw
            .restraints
            .iter()
            .flatten()
            .filter(|r| r.connecting_node != 0)
        {
            excluded.extend(
                [r.node, r.connecting_node]
                    .into_iter()
                    .filter_map(resolve_support_node),
            );
        }
        let mut seen = HashSet::new();
        for &(_, target, _, _) in &restraint_targets {
            if !seen.insert(target) {
                excluded.insert(target);
            }
        }
        let rests: HashSet<_> = network
            .nodes
            .iter()
            .filter(|n| matches!(n.support, SupportKind::Rest { .. }))
            .map(|n| n.id)
            .collect();
        for &(source, target, code, _) in &restraint_targets {
            if matches!(code, Some(14 | 15))
                && short_pairs.contains(&(target, source))
                && ids.get(&source) == Some(&target)
                && !station_ids.contains_key(&source)
                && !live_nodes.contains(&source)
                && !excluded.contains(&target)
                && rests.contains(&target)
            {
                loads.short_rest_sources.insert(target, source);
            }
        }
    }
    for (source, target, code, line) in restraint_targets {
        if !live_nodes.contains(&target) {
            let kind = code.map_or_else(|| "HANGER".to_owned(), restraint_type_name);
            warnings.push(ImportWarning::new(
                "ciiRestraintSkipped",
                format!("Restraint N{source} {kind} lost target N{target} during geometry cleanup"),
                line,
            ));
        }
    }
    for (slot, source, target, line, nonzero) in movement_targets {
        if !live_nodes.contains(&target) {
            if let Some(r) = review.as_deref_mut() {
                r.movements[slot] = Coverage::Incomplete;
            }
            warnings.push(ImportWarning::new(
                "ciiDisplacementOff",
                format!("D{} at node {source} lost its target during geometry cleanup", slot + 1),
                Some(line),
            ));
        } else if nonzero {
            warnings.push(ImportWarning::new(
                "ciiMovement",
                format!("Displacement at node {source} applied in OPE{}", slot + 1),
                Some(line),
            ));
        }
    }
    if let Some(r) = review {
        for &(slot, source) in &r.force_targets {
            if !resolve_support_node(source).is_some_and(|id| live_nodes.contains(&id)) {
                r.forces[slot] = Coverage::Incomplete;
            }
        }
    }
    for (condition, case) in &mut network.stress_data.cases {
        case.edges.retain(|id, _| live_edges.contains(id));
        case.movements.retain(|id, _| live_nodes.contains(id));
        case.loads.retain(|id, _| {
            if live_nodes.contains(id) {
                return true;
            }
            warnings.push(ImportWarning::new(
                "ciiForceSkipped",
                format!("Nodal load in {condition} lost target N{id} during geometry cleanup"),
                None,
            ));
            false
        });
    }

    if network.nodes.is_empty() || network.edges.is_empty() {
        return Err("CAESAR II file produced no non-degenerate piping edges".to_string());
    }

    let summary = build_summary(
        &network,
        ImportFormat::Cii,
        source_units,
        Vec::new(),
        raw.elements.len(),
        reducer_count,
        0,
    );

    Ok(ImportResult {
        source_records: SourceRecords::capture(&raw),
        network,
        warnings,
        summary,
    })
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use piping_ir::validate_network;

    fn row(vals: &[f64]) -> String {
        vals.iter()
            .map(|v| {
                let s = if v.abs() >= 1.0e9 || (v.abs() > 0.0 && v.abs() < 1.0e-4) {
                    format!("{:.5e}", v)
                } else {
                    format!("{}", v)
                };
                format!(" {:>12}", s)
            })
            .collect::<Vec<_>>()
            .join("")
    }

    fn metric_units() -> Vec<String> {
        vec![
            row(&[25.4, 4.448, 0.45359, 0.11298, 0.11298, 0.0068946]),
            row(&[0.5556, -17.7778, 0.068946, 0.0068946, 0.02768, 0.02768]),
            row(&[0.02768, 1.7512, 0.11298, 1.7512, 1.0, 6.8946]),
            row(&[0.0254, 25.4, 25.4, 25.4]),
            "  METRIC".into(),
            "  ON".into(),
            "  mm.".into(),
            "  N.".into(),
            "  Kg.".into(),
            "  N.m.".into(),
            "  N.m.".into(),
            "  MPa".into(),
            "  C".into(),
            "  C".into(),
            "  bars".into(),
            "  MPa".into(),
            "  kg./cu.cm.".into(),
            "  kg./cu.cm.".into(),
            "  kg./cu.cm.".into(),
            "  N./cm.".into(),
            "  N.m./deg".into(),
            "  N./cm.".into(),
            "  g's".into(),
            "  KPa".into(),
            "  m.".into(),
            "  mm.".into(),
            "  mm.".into(),
            "  mm.".into(),
        ]
    }

    #[derive(Default)]
    struct TestEl {
        from: usize,
        to: usize,
        d: [f64; 3],
        od: Option<f64>,
        wall: Option<f64>,
        corrosion: f64,
        t: Vec<f64>,
        p: Vec<f64>,
        bend: Option<(f64, usize)>,
        rigid: Option<f64>,
        restraints: Vec<[f64; 9]>,
        displacement: Vec<(usize, Vec<f64>)>,
        force: Vec<(usize, [f64; 6])>,
        sif: Vec<(usize, i32)>,
        reducer: Option<(f64, f64)>,
        expjt: bool,
    }

    struct TestHanger {
        node: usize,
        rate: f64,
        count: usize,
    }

    fn anc(node: usize) -> [f64; 9] {
        [node as f64, 1.0, 1.7512e12, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
    }

    fn build_cii(
        elements: &[TestEl],
        use_metric: bool,
        coords: Option<[f64; 4]>,
        hangers: &[TestHanger],
        z_up: i32,
        ambient: f64,
    ) -> String {
        let mut bends: Vec<String> = Vec::new();
        let mut rigids: Vec<String> = Vec::new();
        let mut restraints: Vec<String> = Vec::new();
        let mut displacements: Vec<String> = Vec::new();
        let mut forces: Vec<String> = Vec::new();
        let mut sifs: Vec<String> = Vec::new();
        let mut reducers: Vec<String> = Vec::new();
        let mut body: Vec<String> = Vec::new();
        let free_row = row(&[9999.99; 6]);
        let zero6 = row(&[0.0; 6]);

        for e in elements {
            let mut t = [0.0; 9];
            for (k, &v) in e.t.iter().take(9).enumerate() {
                t[k] = v;
            }
            let mut p = [0.0; 9];
            for (k, &v) in e.p.iter().take(9).enumerate() {
                p[k] = v;
            }

            let bend_ptr = if let Some((rad, bnode)) = e.bend {
                bends.push(row(&[rad, 0.0, 45.0, bnode as f64, 0.0, 0.0]));
                bends.push(row(&[0.0; 6]));
                bends.push(row(&[0.0, 0.0]));
                bends.len() / 3
            } else {
                0
            };

            let rigid_ptr = if let Some(w) = e.rigid {
                rigids.push(row(&[w, 1.0]));
                rigids.len()
            } else {
                0
            };

            let rest_ptr = if !e.restraints.is_empty() {
                for slot in 0..6 {
                    let r = e.restraints.get(slot).copied().unwrap_or([0.0; 9]);
                    restraints.push(row(&r[0..6]));
                    restraints.push(row(&r[6..9]));
                    restraints.push("           0".into());
                    restraints.push("           0".into());
                }
                restraints.len() / 24
            } else {
                0
            };

            let disp_ptr = if !e.displacement.is_empty() {
                for slot in 0..2 {
                    if let Some((node, vals)) = e.displacement.get(slot) {
                        displacements.push(row(&[*node as f64]));
                        for k in 0..9 {
                            if vals.len() > k * 6 {
                                let end = (k * 6 + 6).min(vals.len());
                                let mut chunk = [9999.99; 6];
                                for (j, &val) in vals[k * 6..end].iter().enumerate() {
                                    chunk[j] = val;
                                }
                                displacements.push(row(&chunk));
                            } else {
                                displacements.push(free_row.clone());
                            }
                        }
                    } else {
                        displacements.push(row(&[0.0]));
                        for _ in 0..9 {
                            displacements.push(free_row.clone());
                        }
                    }
                }
                displacements.len() / 20
            } else {
                0
            };

            let force_ptr = if !e.force.is_empty() {
                for slot in 0..2 {
                    if let Some((node, fvec)) = e.force.get(slot) {
                        forces.push(row(&[*node as f64]));
                        forces.push(row(fvec));
                        for _ in 1..9 {
                            forces.push(zero6.clone());
                        }
                    } else {
                        forces.push(row(&[0.0]));
                        for _ in 0..9 {
                            forces.push(zero6.clone());
                        }
                    }
                }
                forces.len() / 20
            } else {
                0
            };

            let red_ptr = if let Some((od2, w2)) = e.reducer {
                reducers.push(row(&[od2, w2, 0.0, 0.0, 0.0]));
                reducers.len()
            } else {
                0
            };

            let sif_ptr = if !e.sif.is_empty() {
                for slot in 0..2 {
                    let (n, ty) = e.sif.get(slot).copied().unwrap_or((0, 0));
                    sifs.push(row(&[n as f64, ty as f64, 0.0, 0.0, 0.0, 0.0]));
                    for _ in 0..4 {
                        sifs.push(zero6.clone());
                    }
                }
                sifs.len() / 10
            } else {
                0
            };

            body.push(row(&[
                e.from as f64,
                e.to as f64,
                e.d[0],
                e.d[1],
                e.d[2],
                e.od.unwrap_or(114.3),
            ]));
            body.push(row(&[
                e.wall.unwrap_or(6.02),
                0.0,
                e.corrosion,
                t[0],
                t[1],
                t[2],
            ]));
            body.push(row(&t[3..9]));
            body.push(row(&p[0..6]));
            body.push(row(&[p[6], p[7], p[8], 203391.0, 0.292, 0.00783]));
            body.push(row(&[0.0, 0.001, 0.0, 0.0, 0.0, 0.0]));
            body.push(zero6.clone());
            body.push(zero6.clone());
            body.push(row(&[0.0; 5]));
            body.push("           0".into());
            body.push("           0".into());
            body.push(row(&[-1.0, -1.0]));
            body.push(row(&[
                bend_ptr as f64,
                rigid_ptr as f64,
                if e.expjt { 1.0 } else { 0.0 },
                rest_ptr as f64,
                disp_ptr as f64,
                force_ptr as f64,
            ]));
            body.push(row(&[0.0, 0.0, 0.0, 0.0, sif_ptr as f64, 0.0]));
            body.push(row(&[red_ptr as f64, 0.0, 0.0]));
        }

        let packed_rows = |vals: &[f64]| -> Vec<String> { vals.chunks(6).map(row).collect() };

        let mut misc: Vec<String> = Vec::new();
        if !hangers.is_empty() {
            misc.extend(packed_rows(&vec![106.0; elements.len()]));
            misc.push(row(&[1.0, 25.0, 0.0, 9999.99, 1.0, 1.0]));
            misc.push(row(&[1.0, 0.0, 0.0, 0.0, 0.0]));
            let hnodes: Vec<f64> = hangers.iter().map(|h| h.node as f64).collect();
            misc.extend(packed_rows(&hnodes));
            for h in hangers {
                misc.push(row(&[h.rate, 25.0, 0.0, 0.0, 5000.0, 0.0]));
                misc.push(row(&[0.0, 9999.99, 0.0, 0.0, 0.0]));
                misc.push("           0".into());
                misc.push("           0".into());
            }
            for _ in hangers {
                misc.push(row(&[0.0, 0.0, 1.0, 0.0]));
            }
            let hcounts: Vec<f64> = hangers.iter().map(|h| h.count as f64).collect();
            misc.extend(packed_rows(&hcounts));
            misc.extend(packed_rows(&vec![0.0; hangers.len()]));
            misc.extend(packed_rows(&vec![1.0; hangers.len()]));
            misc.extend(packed_rows(&vec![0.0; hangers.len()]));
            misc.push(row(&[1.0, 0.0, 0.0, 2.0, 0.0, 1.0]));
            misc.push(row(&[0.0, 0.0, ambient, 21.6, 0.0, 0.0]));
            misc.push(row(&[0.0, 0.0, 0.0, 0.0, 0.25, 3.0]));
            misc.push(row(&[3.0]));
        }

        let mut out: Vec<String> = Vec::new();
        out.push("#$ VERSION".into());
        out.push(row(&[5.0, 11.0, 1256.0]));
        out.push("#$ CONTROL".into());
        out.push(row(&[
            elements.len() as f64,
            0.0,
            hangers.len() as f64,
            0.0,
            reducers.len() as f64,
            0.0,
        ]));
        out.push(zero6.clone());
        out.push(row(&[0.0, 0.0, 0.0, 0.0, 0.0, z_up as f64]));
        out.push("#$ ELEMENTS".into());
        out.extend(body);
        out.push("#$ AUX_DATA".into());
        out.push("#$ BEND".into());
        out.extend(bends);
        out.push("#$ RIGID".into());
        out.extend(rigids);
        if elements.iter().any(|e| e.expjt) {
            out.push("#$ EXPJT".into());
            out.push(row(&[1000.0, 0.0, 1000.0, 0.0, 0.0]));
        }
        out.push("#$ RESTRANT".into());
        out.extend(restraints);
        out.push("#$ DISPLMNT".into());
        out.extend(displacements);
        out.push("#$ FORCMNT".into());
        out.extend(forces);
        out.push("#$ SIF&TEES".into());
        out.extend(sifs);
        out.push("#$ REDUCERS".into());
        out.extend(reducers);
        out.push("#$ MISCEL_1".into());
        out.extend(misc);
        out.push("#$ UNITS".into());
        if use_metric {
            out.extend(metric_units());
        }
        out.push("#$ COORDS".into());
        if let Some(c) = coords {
            out.push("           1".into());
            out.push(row(&c));
        }
        out.join("\r\n")
    }

    #[test]
    fn import_metric_l_bend_reconstructs_z_up_coordinates_conditions_and_restraints() {
        let text = build_cii(
            &[
                TestEl {
                    from: 10,
                    to: 20,
                    d: [3000.0, 0.0, 0.0],
                    t: vec![230.0, 150.0],
                    p: vec![10.0],
                    restraints: vec![anc(10)],
                    ..Default::default()
                },
                TestEl {
                    from: 20,
                    to: 30,
                    d: [3000.0, 0.0, 0.0],
                    t: vec![230.0, 150.0],
                    p: vec![10.0],
                    restraints: vec![[20.0, 14.0, 1.7512e12, 0.0, 0.3, 0.0, 0.0, 0.0, 0.0]],
                    bend: Some((152.4, 0)),
                    ..Default::default()
                },
                TestEl {
                    from: 30,
                    to: 40,
                    d: [0.0, 0.0, 4000.0],
                    t: vec![230.0, 150.0],
                    p: vec![10.0],
                    restraints: vec![anc(40)],
                    ..Default::default()
                },
            ],
            true,
            Some([10.0, 0.0, 0.0, 0.0]),
            &[],
            0,
            21.0,
        );

        let raw = parse_cii_raw(&text);
        assert_eq!(raw.version, Some(11.0));
        assert_eq!(raw.elements.len(), 3);
        assert_eq!(raw.bends.len(), 1);

        let res = import_cii(&text).expect("metric CII import");
        let topo = validate_network(&res.network).expect("metric CII must validate");
        assert!(topo.connected);
        assert_eq!(res.network.nodes.len(), 4);
        assert_eq!(res.network.edges.len(), 3);

        // Y-up (0, 0, 4000 mm) becomes Z-up (0, -4, 0) m -> node 40 at (6, -4, 0).
        let n40 = res.network.node(40).expect("node 40");
        assert!((n40.position[0] - 6.0).abs() < 1e-6);
        assert!((n40.position[1] - (-4.0)).abs() < 1e-6);
        assert!(n40.position[2].abs() < 1e-6);

        // Two operating conditions, P1 borrowed for OPE2.
        assert_eq!(res.network.conditions.len(), 2);
        assert!((res.network.conditions[0].temperature_c - 230.0).abs() < 1e-2);
        assert!((res.network.conditions[1].temperature_c - 150.0).abs() < 1e-2);
        assert!((res.network.conditions[0].pressure_pa - 1_000_000.0).abs() < 1.0);
        assert!((res.network.conditions[1].pressure_pa - 1_000_000.0).abs() < 1.0);
        assert!(res.warnings.iter().any(|w| w.code == "ciiPressureP1"));

        // Pipe DN 100 Sch 40 and bend radius 0.1524 m.
        assert_eq!(res.summary.dns_used, vec![100]);
        assert_eq!(res.summary.bend_count, 1);

        // Supports: 10 Anchor, 20 Rest(0.3), 40 Anchor.
        assert!(matches!(
            res.network.node(10).unwrap().support,
            SupportKind::Anchor
        ));
        assert!(matches!(
            res.network.node(20).unwrap().support,
            SupportKind::Rest { friction } if (friction - 0.3).abs() < 1e-6
        ));
        assert!(matches!(
            res.network.node(40).unwrap().support,
            SupportKind::Anchor
        ));
    }

    #[test]
    fn import_imperial_units_without_units_section() {
        let text = build_cii(
            &[TestEl {
                from: 10,
                to: 20,
                d: [120.0, 0.0, 0.0],
                od: Some(4.5),
                wall: Some(0.237),
                t: vec![450.0],
                p: vec![150.0],
                restraints: vec![anc(10)],
                ..Default::default()
            }],
            false,
            Some([10.0, 0.0, 0.0, 0.0]),
            &[],
            0,
            70.0,
        );

        let res = import_cii(&text).expect("imperial CII import");
        validate_network(&res.network).expect("imperial CII must validate");
        assert_eq!(res.summary.source_units, "English");
        assert_eq!(res.summary.dns_used, vec![100]);
        assert!((res.summary.total_length_m - 120.0 * 0.0254).abs() < 1e-5);
        assert!((res.network.conditions[0].temperature_c - 232.222).abs() < 0.2);
        assert!((res.network.conditions[0].pressure_pa - 1_034_214.0).abs() < 500.0);
    }

    #[test]
    fn import_reducer_cnode_join_guides_stops_rigids_and_hangers() {
        let text = build_cii(
            &[
                TestEl {
                    from: 10,
                    to: 20,
                    d: [3000.0, 0.0, 0.0],
                    od: Some(219.1),
                    wall: Some(8.18),
                    restraints: vec![anc(10)],
                    ..Default::default()
                },
                TestEl {
                    from: 20,
                    to: 30,
                    d: [400.0, 0.0, 0.0],
                    od: Some(219.1),
                    wall: Some(8.18),
                    reducer: Some((168.3, 7.11)),
                    restraints: vec![
                        [20.0, 8.0, 1.7512e12, 3.0, 0.3, 0.0, 0.0, 0.0, 0.0],
                        [20.0, 14.0, 1.7512e12, 0.0, 0.3, 0.0, 0.0, 0.0, 0.0],
                    ],
                    ..Default::default()
                },
                TestEl {
                    from: 30,
                    to: 40,
                    d: [500.0, 0.0, 0.0],
                    od: Some(168.3),
                    wall: Some(7.11),
                    rigid: Some(1000.0),
                    restraints: vec![
                        [30.0, 9.0, 1.7512e12, 2.0, 0.0, 0.0, 0.0, 0.0, 0.0],
                        [30.0, 14.0, 1.7512e12, 0.0, 0.25, 0.0, 0.0, 0.0, 0.0],
                    ],
                    ..Default::default()
                },
                TestEl {
                    from: 40,
                    to: 50,
                    d: [3000.0, 0.0, 0.0],
                    od: Some(168.3),
                    wall: Some(7.11),
                    restraints: vec![[50.0, 1.0, 1.7512e12, 0.0, 0.0, 110.0, 0.0, 0.0, 0.0]],
                    ..Default::default()
                },
                TestEl {
                    from: 110,
                    to: 120,
                    d: [0.0, 0.0, 2000.0],
                    od: Some(168.3),
                    wall: Some(7.11),
                    restraints: vec![anc(120)],
                    ..Default::default()
                },
            ],
            true,
            Some([10.0, 0.0, 0.0, 0.0]),
            &[TestHanger {
                node: 40,
                rate: 50.0,
                count: 2,
            }],
            0,
            15.0,
        );

        let res = import_cii(&text).expect("complex CII import");
        let topo = validate_network(&res.network).expect("complex CII must validate");
        assert!(topo.connected);
        assert_eq!(res.summary.reducer_count, 1);
        assert_eq!(res.summary.valve_count, 1);
        assert_eq!(res.summary.dns_used, vec![150, 200]);
        assert!((res.network.install_temperature_c - 15.0).abs() < 1e-6);

        // Guide at 20 with clearance 3 mm, friction 0.3
        assert!(matches!(
            res.network.node(20).unwrap().support,
            SupportKind::Guide { clearance_m, friction }
            if (clearance_m - 0.003).abs() < 1e-6 && (friction - 0.3).abs() < 1e-6
        ));
        // LineStop at 30 with clearance 2 mm, friction 0.25
        assert!(matches!(
            res.network.node(30).unwrap().support,
            SupportKind::LineStop { clearance_m, friction }
            if (clearance_m - 0.002).abs() < 1e-6 && (friction - 0.25).abs() < 1e-6
        ));
        // Spring hanger at 40: 2 * (50 / 1.7512 * 0.17512683) ~= 10 kN/m
        assert!(matches!(
            res.network.node(40).unwrap().support,
            SupportKind::Spring { rate_kn_m, .. } if (rate_kn_m - 10.0).abs() < 0.05
        ));
        // CNODE joined 110 into 50
        assert!(res.network.node(110).is_none());
        assert!(res.warnings.iter().any(|w| w.code == "ciiJoined"));
    }

    #[test]
    fn import_displacements_forces_sifs_and_bend_node_support() {
        let text = build_cii(
            &[
                TestEl {
                    from: 10,
                    to: 20,
                    d: [3000.0, 0.0, 0.0],
                    t: vec![150.0],
                    bend: Some((152.4, 0)),
                    displacement: vec![(10, vec![0.0, 0.0, 0.0, 0.0, 0.0, 0.0])],
                    sif: vec![(20, 3)],
                    ..Default::default()
                },
                TestEl {
                    from: 20,
                    to: 30,
                    d: [0.0, 0.0, 3000.0],
                    t: vec![150.0],
                    restraints: vec![[20.0, 14.0, 1.7512e12, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]],
                    displacement: vec![(30, vec![5.0, 4.0, 2.0, 0.0, 0.0, 0.0])],
                    force: vec![(30, [1000.0, 2000.0, 0.0, 0.0, 0.0, 0.0])],
                    ..Default::default()
                },
            ],
            true,
            Some([10.0, 0.0, 0.0, 0.0]),
            &[],
            0,
            21.0,
        );

        let res = import_cii(&text).expect("displacements and forces import");
        validate_network(&res.network).expect("must validate");

        // Node 10 held all 6 DOFs -> Anchor
        assert!(matches!(
            res.network.node(10).unwrap().support,
            SupportKind::Anchor
        ));
        // Node 30 imposed displacement: Y-up (5, 4, 2) mm -> Z-up (0.005, -0.002, 0.004) m
        let d30 = res
            .network
            .node(30)
            .unwrap()
            .imposed_displacement_m
            .expect("imposed displacement at 30");
        assert!((d30[0] - 0.005).abs() < 1e-6);
        assert!((d30[1] - (-0.002)).abs() < 1e-6);
        assert!((d30[2] - 0.004).abs() < 1e-6);

        // External force at 30: Y-up (1000, 2000, 0) N -> Z-up (1.0, 0.0, 2.0) kN
        let f30 = res.network.stress_data.cases["OPE1"].loads[&30];
        assert!((f30[0] - 1.0).abs() < 1e-4);
        assert!(f30[1].abs() < 1e-4);
        assert!((f30[2] - 2.0).abs() < 1e-4);

        // The far node moves to the physical tangency and keeps its support.
        assert!(res.warnings.iter().any(|w| w.code == "ciiBendNode"));
        let far = res.network.node(20).unwrap();
        assert_eq!(far.position, [3.0, -0.1524, 0.0]);
        assert!(matches!(far.support, SupportKind::Rest { .. }));
    }

    #[test]
    fn import_z_up_loop_closure_skewed_restraint_and_aux_sections() {
        let mut text = build_cii(
            &[
                TestEl {
                    from: 10,
                    to: 20,
                    d: [3000.0, 0.0, 0.0],
                    t: vec![0.002],
                    restraints: vec![anc(10)],
                    ..Default::default()
                },
                TestEl {
                    from: 20,
                    to: 30,
                    d: [0.0, 3000.0, 0.0],
                    restraints: vec![[20.0, 2.0, 1.7512e12, 0.0, 0.0, 0.0, 0.7, 0.7, 0.0]],
                    ..Default::default()
                },
                TestEl {
                    from: 30,
                    to: 40,
                    d: [-3000.0, 0.0, 0.0],
                    ..Default::default()
                },
                TestEl {
                    from: 40,
                    to: 10,
                    d: [0.0, -3020.0, 0.0],
                    ..Default::default()
                },
            ],
            true,
            Some([10.0, 0.0, 0.0, 0.0]),
            &[],
            1, // Z-up in CONTROL
            21.0,
        );
        text.push_str("\r\n#$ UNIFORM\r\n");
        text.push_str(&row(&[0.0, 0.0, -1.0]));
        text.push_str("\r\n#$ WIND\r\n");
        text.push_str(&row(&[1.0, 0.0, 0.0, 120.0]));
        text.push_str("\r\n#$ ALLOWBLS\r\n");
        text.push_str(&row(&[138.0, 129.0, 0.0, 0.0, 0.0, 0.0]));
        text.push_str("\r\n");
        for _ in 0..24 {
            text.push_str(&row(&[0.0; 6]));
            text.push_str("\r\n");
        }
        text.push_str(&row(&[0.0; 3]));

        let raw = parse_cii_raw(&text);
        assert_eq!(raw.z_up, Some(true));
        assert_eq!(raw.uniform_loads.len(), 1);
        assert_eq!(raw.wind_records.len(), 1);
        assert_eq!(raw.allowables.len(), 1);
        assert!((raw.allowables[0].sc - 138.0).abs() < 1e-6);

        let res = crate::detect_and_import(&text).expect("detect_and_import CII");
        assert_eq!(res.summary.format, ImportFormat::Cii);
        validate_network(&res.network).expect("must validate");

        // In Z-up mode, node 30 is at (3, 3, 0) rather than rotated.
        let n30 = res.network.node(30).unwrap();
        assert!((n30.position[0] - 3.0).abs() < 1e-6);
        assert!((n30.position[1] - 3.0).abs() < 1e-6);
        assert!(n30.position[2].abs() < 1e-6);

        assert!(res.warnings.iter().any(|w| w.code == "ciiLoopClosed"));
        assert!(res.warnings.iter().any(|w| w.code == "ciiSkewed"));
        assert!(res.warnings.iter().any(|w| w.code == "ciiThermalStrain"));
        assert!(res.warnings.iter().any(|w| w.code == "ciiNotRead"));

        // Verify JSON roundtrip.
        let json = serde_json::to_string(&res).expect("serialize");
        let back: ImportResult = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(res, back);
    }

    #[test]
    fn import_empty_cii_returns_error() {
        assert!(import_cii("#$ VERSION\n     5    11  1256\n").is_err());
    }
    #[test]
    fn regression_fixed_width_adjacent_unsigned_field() {
        // A full-width unsigned field follows a negative exponent field without whitespace.
        let line = format!("  {:>13}{:>13}", "-3.200000E-04", "87654321.4321");
        assert_eq!(parse_numbers(&line), vec![-0.00032, 87654321.4321]);
    }

    #[test]
    fn regression_legacy_records_preserve_elements_and_restraints() {
        let file = build_cii(
            &[
                TestEl {
                    from: 101,
                    to: 203,
                    d: [1200.0, 0.0, 300.0],
                    restraints: vec![anc(101)],
                    rigid: Some(80.0),
                    ..Default::default()
                },
                TestEl {
                    from: 203,
                    to: 509,
                    d: [0.0, 2300.0, 0.0],
                    ..Default::default()
                },
            ],
            true,
            None,
            &[],
            1,
            0.0,
        );
        let file = file.replace(&row(&[5.0, 11.0, 1256.0]), &row(&[4.0, 4.5, 172.0]));
        let (prefix, rest) = file.split_once("#$ ELEMENTS\r\n").unwrap();
        let (elements, rest) = rest.split_once("#$ AUX_DATA\r\n").unwrap();
        let lines: Vec<_> = elements.lines().collect();
        let converted = lines
            .chunks_exact(15)
            .flat_map(|r| r[..6].iter().chain(&r[12..]))
            .copied()
            .collect::<Vec<_>>()
            .join("\r\n");
        let file = format!("{prefix}#$ ELEMENTS\r\n{converted}\r\n#$ AUX_DATA\r\n{rest}");
        let (prefix, rest) = file.split_once("#$ RESTRANT\r\n").unwrap();
        let (supports, rest) = rest.split_once("#$ DISPLMNT\r\n").unwrap();
        let lines: Vec<_> = supports.lines().collect();
        let converted = lines
            .chunks_exact(4)
            .take(4)
            .flat_map(|r| &r[..2])
            .copied()
            .collect::<Vec<_>>()
            .join("\r\n");
        let file = format!("{prefix}#$ RESTRANT\r\n{converted}\r\n#$ DISPLMNT\r\n{rest}")
            .replace(&row(&[80.0, 1.0]), &row(&[80.0]));
        let result = import_cii(&file).unwrap();
        assert_eq!(result.summary.component_count, 2);
        assert_eq!(result.summary.valve_count, 1);
        assert!(matches!(
            result.network.node(101).unwrap().support,
            SupportKind::Anchor
        ));
        assert_eq!(result.network.node(509).unwrap().position, [1.2, 2.3, 0.3]);
    }

    #[test]
    fn regression_extended_sif_and_reducer_records_keep_pointer_alignment() {
        let file = build_cii(
            &[
                TestEl {
                    from: 51,
                    to: 82,
                    d: [1300.0, 0.0, 0.0],
                    reducer: Some((88.9, 5.49)),
                    sif: vec![(51, 3)],
                    ..Default::default()
                },
                TestEl {
                    from: 82,
                    to: 114,
                    d: [0.0, 1000.0, 0.0],
                    reducer: Some((60.3, 3.91)),
                    sif: vec![(82, 5)],
                    ..Default::default()
                },
            ],
            true,
            None,
            &[],
            1,
            0.0,
        );
        let file = file.replace(&row(&[5.0, 11.0, 1256.0]), &row(&[5.0, 14.0, 172.0]));
        let (prefix, rest) = file.split_once("#$ SIF&TEES\r\n").unwrap();
        let (sifs, rest) = rest.split_once("#$ REDUCERS\r\n").unwrap();
        let lines: Vec<_> = sifs.lines().collect();
        let mut sifs = String::new();
        for slot in lines.chunks_exact(5) {
            sifs.push_str(&slot.join("\r\n"));
            sifs.push_str("\r\n");
            sifs.push_str(&row(&[0.0; 6]));
            sifs.push_str("\r\n");
            sifs.push_str(&row(&[0.0; 6]));
            sifs.push_str("\r\n");
        }
        let (reducers, rest) = rest.split_once("#$ MISCEL_1\r\n").unwrap();
        let reducers = reducers
            .lines()
            .map(|r| format!("{r}\r\n{}\r\n", row(&[0.0; 5])))
            .collect::<String>();
        let file =
            format!("{prefix}#$ SIF&TEES\r\n{sifs}#$ REDUCERS\r\n{reducers}#$ MISCEL_1\r\n{rest}");
        let result = import_cii(&file).unwrap();
        assert_eq!(result.summary.reducer_count, 2);
        // The SIF records stay aligned: the weldolet lands on node 82 (two pipes meet there, no
        // branch, so it is reported rather than applied) and the welding tee on 51.
        let warning = result
            .warnings
            .iter()
            .find(|w| w.code == "ciiBranchWithoutBranch")
            .unwrap();
        assert!(
            warning.message.contains("82 (weldedOnFitting)"),
            "{}",
            warning.message
        );
        assert!(
            warning.message.contains("51 (weldingTee)"),
            "{}",
            warning.message
        );
    }

    #[test]
    fn regression_versioned_allowable_rigid_and_force_records() {
        for (version, allowable_fields, rigid) in [
            (12.0, 153, vec![75.0]),
            (13.0, 153, vec![75.0, 2.0]),
            (14.0, 168, vec![75.0, 2.0]),
        ] {
            let mut file = format!(
                "#$ VERSION\n{}\n#$ RIGID\n{}\n",
                row(&[5.0, version, 0.0]),
                row(&rigid)
            );
            file += "#$ ALLOWBLS\n";
            for cold in [120.0, 135.0] {
                let mut allowable = vec![0.0; allowable_fields];
                allowable[..2].copy_from_slice(&[cold, cold - 3.0]);
                for chunk in allowable.chunks(6) {
                    file += &row(chunk);
                    file += "\n";
                }
            }
            file += "#$ FORCMNT\n";
            for node in [39.0, 87.0] {
                file += &format!("{}\n", row(&[node]));
                for i in 0..9 {
                    // The second component fills the fixed-width field, touching the first.
                    let force = if i == 8 {
                        "-1.987654E+031.2345678E+02"
                    } else {
                        " 0.000000E+00 0.000000E+00"
                    };
                    file += &format!("  {force}{}\n", row(&[0.0; 4]));
                }
            }
            let raw = parse_cii_raw(&file);
            assert!(raw.format_warnings.is_empty(), "{:?}", raw.format_warnings);
            assert_eq!(raw.allowables.len(), 2);
            assert_eq!(raw.allowables[0].values.len(), allowable_fields);
            assert_eq!(raw.allowables[1].sc, 135.0);
            assert_eq!(
                raw.rigids[0].rigid_type,
                if version >= 13.0 { 2.0 } else { 0.0 }
            );
            assert_eq!(raw.forces[1].node, 87);
            assert_eq!(raw.forces[0].vectors[8][..2], [-1987.654, 123.45678]);
        }
    }

    #[test]
    fn regression_v12_numeric_restraint_slots_and_documented_names() {
        let mut file = format!(
            "#$ VERSION\n{}\n#$ CONTROL\n{}\n{}\n#$ RESTRANT\n",
            row(&[5.0, 12.0, 0.0]),
            row(&[0.0; 6]),
            row(&[0.0, 0.0, 0.0, 1.0, 0.0, 0.0])
        );
        for code in [19, 25, 27, 48, 54, 62] {
            file += &format!(
                "{}\n{}\n",
                row(&[73.0, code as f64, 0.0, 0.0, 0.0, 0.0]),
                row(&[0.0; 3])
            );
        }
        let raw = parse_cii_raw(&file);
        assert_eq!(
            raw.restraints[0]
                .iter()
                .map(|part| restraint_type_name(part.restraint_type))
                .collect::<Vec<_>>(),
            ["+RX", "+LIM", "XROD", "+RX2", "XSPR", "-ZSNB"]
        );
        assert_eq!(sif_type_name(17), "full-encirclement tee");
    }

    #[test]
    fn regression_bend_can_consume_both_straight_tangents() {
        let file = build_cii(
            &[
                TestEl {
                    from: 12,
                    to: 26,
                    d: [200.0, 0.0, 0.0],
                    bend: Some((200.0, 49)),
                    restraints: vec![anc(12), anc(36)],
                    ..Default::default()
                },
                TestEl {
                    from: 26,
                    to: 36,
                    d: [0.0, 200.0, 0.0],
                    ..Default::default()
                },
            ],
            true,
            None,
            &[],
            1,
            0.0,
        )
        .replace(
            &row(&[200.0, 0.0, 45.0, 49.0, 0.0, 0.0]),
            &row(&[200.0, 1.0, 45.0, 49.0, 0.0, 0.0]),
        );
        let imported = import_cii(&file).unwrap();
        let net = imported.network;
        assert_eq!(net.edges.len(), 8);
        assert_eq!(net.node(26).unwrap().position, [0.2, 0.2, 0.0]);
        assert_eq!(net.node(26).unwrap().support, SupportKind::Anchor);
        assert!(net
            .stress_data
            .sections
            .values()
            .all(|section| section.bend_arc.is_some() && section.bend_flanged_ends == 1));
    }

    #[test]
    fn regression_transverse_and_rotational_restraints_keep_both_dofs() {
        let file = build_cii(
            &[TestEl {
                from: 52,
                to: 85,
                d: [2100.0, 0.0, 0.0],
                restraints: vec![
                    anc(52),
                    [85.0, 3.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
                    [85.0, 5.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
                ],
                ..Default::default()
            }],
            true,
            None,
            &[],
            1,
            0.0,
        );
        let imported = import_cii(&file).unwrap();
        assert_eq!(
            imported.network.stress_data.fixed_dofs[&85],
            [false, true, false, true, false, false]
        );
    }

    #[test]
    fn snubbers_are_imported_along_their_axis_and_leave_the_node_unsupported() {
        let file = build_cii(
            &[TestEl {
                from: 52,
                to: 85,
                d: [2100.0, 0.0, 0.0],
                restraints: vec![
                    anc(52),
                    [85.0, 10.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
                    [85.0, 11.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
                ],
                ..Default::default()
            }],
            true,
            None,
            &[],
            1,
            0.0,
        );
        let imported = import_cii(&file).unwrap();
        let snubbers = &imported.network.stress_data.snubbers[&85];
        // Same axes as the X and Y stops of the test above.
        let axes: Vec<[f64; 3]> = snubbers.iter().map(|s| s.direction).collect();
        assert_eq!(axes, vec![[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]]);
        assert!(snubbers.iter().all(|s| s.stiffness_kn_m.is_none()));
        let node = imported.network.nodes.iter().find(|n| n.id == 85).unwrap();
        assert!(matches!(node.support, SupportKind::Free));
        assert!(imported.warnings.iter().any(|w| w.code == "ciiSnubber"));
    }

    #[test]
    fn regression_temperature_offset_applies_to_zero_ambient() {
        let file = build_cii(
            &[TestEl {
                from: 201,
                to: 212,
                d: [1200.0, 0.0, 0.0],
                t: vec![-20.0],
                ..Default::default()
            }],
            true,
            None,
            &[TestHanger {
                node: 212,
                rate: 240.0,
                count: 1,
            }],
            1,
            0.0,
        );
        let result = import_cii(&file).unwrap();
        assert_eq!(result.network.install_temperature_c, 0.0);
        assert_eq!(result.network.conditions[0].temperature_c, -20.0);
    }

    #[test]
    fn regression_case_9_keeps_local_temperature_pressure_and_prescribed_motion() {
        let mut temps = vec![66.0; 9];
        let mut pressure = vec![0.0; 9];
        let mut movement = vec![9999.99; 54];
        movement[0] = 3.0;
        movement[48 + 2] = 17.0;
        movement[48 + 5] = 2.0;
        temps[8] = 135.0;
        pressure[8] = 4.0;
        let file = build_cii(
            &[
                TestEl {
                    from: 75,
                    to: 86,
                    d: [2000.0, 0.0, 0.0],
                    t: temps,
                    p: pressure,
                    restraints: vec![anc(75)],
                    ..Default::default()
                },
                TestEl {
                    from: 86,
                    to: 111,
                    d: [1800.0, 0.0, 0.0],
                    t: vec![44.0],
                    p: vec![7.0],
                    displacement: vec![(111, movement)],
                    ..Default::default()
                },
            ],
            true,
            None,
            &[],
            0,
            0.0,
        );
        let imported = import_cii(&file).unwrap();
        let data = serde_json::to_value(imported.network).unwrap();
        let ninth = &data["stressData"]["cases"]["OPE9"];
        assert_eq!(ninth["edges"]["1"]["temperatureC"], 135.0);
        assert_eq!(ninth["edges"]["1"]["pressurePa"], 400000.0);
        assert_eq!(ninth["edges"]["2"]["pressurePa"], 0.0);
        assert_eq!(ninth["edges"]["2"]["temperatureC"], 21.0);
        let d = &ninth["movements"]["111"];
        assert_eq!(d[0], 0.0);
        assert_eq!(d[1], -0.017);
        assert_eq!(d[4], -2.0_f64.to_radians());
        assert!(d[2].is_null());
    }

    #[test]
    fn regression_zero_weight_rigid_preserves_rigidity_and_empty_contents() {
        let file = build_cii(
            &[TestEl {
                from: 93,
                to: 127,
                d: [850.0, 0.0, 0.0],
                rigid: Some(0.0),
                ..Default::default()
            }],
            true,
            None,
            &[],
            1,
            0.0,
        );
        let file = file.replace(&row(&[0.0, 0.001, 0.0, 0.0, 0.0, 0.0]), &row(&[0.0; 6]));
        let result = import_cii(&file).unwrap();
        assert!(matches!(
            result.network.edges[0].kind,
            EdgeKind::Valve { mass_kg: 0.0, .. }
        ));
        let data = serde_json::to_value(result.network).unwrap();
        let section = &data["stressData"]["sections"]["1"];
        assert_eq!(section["fluidDensityKgM3"], 0.0);
        assert_eq!(section["rigidMassKg"], 0.0);
    }

    #[test]
    fn regression_bend_attachment_is_at_the_actual_midpoint() {
        let file = build_cii(
            &[
                TestEl {
                    from: 17,
                    to: 29,
                    d: [1700.0, 0.0, 0.0],
                    bend: Some((300.0, 33)),
                    restraints: vec![
                        anc(17),
                        [33.0, 15.0, 1.7512e12, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
                    ],
                    ..Default::default()
                },
                TestEl {
                    from: 40,
                    to: 29,
                    d: [0.0, -2100.0, 0.0],
                    ..Default::default()
                },
            ],
            true,
            None,
            &[],
            1,
            0.0,
        );
        let result = import_cii(&file).unwrap();
        let station = result.network.node(33).unwrap();
        assert!(matches!(station.support, SupportKind::Rest { .. }));
        assert!((station.position[0] - (1.4 + 0.3 * 45_f64.to_radians().sin())).abs() < 1e-6);
        assert!((station.position[1] - (0.3 * (1.0 - 45_f64.to_radians().cos()))).abs() < 1e-6);
    }

    /// A miter bend whose arc carries an attachment is expanded into a smooth arc: it loses
    /// its miter joints, with a warning.
    #[test]
    fn miter_bend_expanded_into_its_arc_warns_and_drops_the_joints() {
        let file = build_cii(
            &[
                TestEl {
                    from: 17,
                    to: 29,
                    d: [1700.0, 0.0, 0.0],
                    bend: Some((300.0, 33)),
                    restraints: vec![
                        anc(17),
                        [33.0, 15.0, 1.7512e12, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
                    ],
                    ..Default::default()
                },
                TestEl {
                    from: 40,
                    to: 29,
                    d: [0.0, -2100.0, 0.0],
                    ..Default::default()
                },
            ],
            true,
            None,
            &[],
            1,
            0.0,
        );
        let mut raw = parse_cii_raw(&file);
        assert_eq!(raw.bends.len(), 1);
        raw.bends[0].miter_joints = Some(2);
        let result = import_cii_raw(raw).unwrap();
        assert!(result.network.stress_data.miter_bends.is_empty());
        assert!(!result.network.stress_data.cii_bends.is_empty());
        assert!(result.warnings.iter().any(|w| w.code == "ciiMiterBend"));
    }

    #[test]
    fn regression_combined_guide_keeps_limit_stop_and_hanger_cold_preload() {
        let file = build_cii(
            &[
                TestEl {
                    from: 10,
                    to: 31,
                    d: [1200.0, 0.0, 0.0],
                    restraints: vec![
                        anc(10),
                        [31.0, 8.0, 1.7512e12, 2.0, 0.0, 0.0, 0.0, 0.0, 0.0],
                        [31.0, 15.0, 1.7512e12, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
                        [31.0, 9.0, 1.7512e12, 7.0, 0.0, 0.0, 0.0, 0.0, 0.0],
                    ],
                    ..Default::default()
                },
                TestEl {
                    from: 31,
                    to: 73,
                    d: [2000.0, 0.0, 0.0],
                    ..Default::default()
                },
            ],
            true,
            None,
            &[TestHanger {
                node: 73,
                rate: 210.0,
                count: 2,
            }],
            1,
            18.0,
        );
        let result = import_cii(&file).unwrap();
        assert!(matches!(
            result.network.node(73).unwrap().support,
            SupportKind::Spring {
                cold_load_kn: Some(10.0),
                ..
            }
        ));
        let data = serde_json::to_value(result.network).unwrap();
        assert_eq!(data["stressData"]["guideStops"]["31"], 0.007);
    }

    #[test]
    fn invalid_reducer_inlet_keeps_original_endpoints_in_diagnostic() {
        let file = build_cii(
            &[TestEl {
                from: 10, to: 30, d: [500., 0., 0.],
                od: Some(0.), wall: Some(4.), reducer: Some((168.3, 7.)),
                ..Default::default()
            }],
            true, None, &[], 1, 0.,
        );
        let imported = import_cii(&file).unwrap();
        let problem = imported.warnings.iter().find(|w| w.code == "ciiInvalidDimensions").unwrap();
        assert!(problem.message.contains("N10 to N30 has OD 0 mm"));
        assert!(problem.line.is_some());
        assert!(imported.network.stress_data.sections.values().any(|s| s.od_m == 0.));
    }

    #[test]
    fn disconnected_straight_run_needs_a_rotation_check_but_stays_separate() {
        for anchored in [false, true] {
            let file = build_cii(
                &[
                    TestEl { from: 10, to: 20, d: [1000., 0., 0.], restraints: vec![anc(10)], ..Default::default() },
                    TestEl {
                        from: 70, to: 80, d: [0., 500., 0.],
                        restraints: vec![if anchored { anc(80) } else {
                            [80., 15., 1.7512e12, 0., 0., 0., 0., 0., 0.]
                        }],
                        ..Default::default()
                    },
                ],
                true, None, &[], 1, 0.,
            );
            let imported = import_cii(&file).unwrap();
            assert_eq!(imported.network.edges.len(), 2);
            let review = imported.warnings.iter().find(|w| w.code == "ciiFreeRotation");
            assert_eq!(review.is_some(), !anchored);
            if let Some(w) = review {
                assert!(w.message.contains("N70, N80"));
            }
        }
    }

    #[test]
    fn regression_zero_length_links_and_independent_components_survive_import() {
        let file = build_cii(
            &[
                TestEl {
                    from: 11,
                    to: 17,
                    d: [1500.0, 0.0, 0.0],
                    restraints: vec![anc(11)],
                    ..Default::default()
                },
                TestEl {
                    from: 17,
                    to: 23,
                    ..Default::default()
                },
                TestEl {
                    from: 23,
                    to: 35,
                    d: [0.0, 1650.0, 0.0],
                    ..Default::default()
                },
                TestEl {
                    from: 100,
                    to: 200,
                    d: [2850.0, 0.0, 0.0],
                    restraints: vec![anc(100)],
                    ..Default::default()
                },
            ],
            true,
            None,
            &[],
            1,
            0.0,
        );
        let result = import_cii(&file).unwrap();
        assert_eq!(result.network.edges.len(), 3);
        assert_eq!(result.network.node(35).unwrap().position, [1.5, 1.65, 0.0]);
        assert!(result.network.node(200).is_some());
        assert!(result
            .warnings
            .iter()
            .any(|w| w.code == "ciiCoincidentNodes"));
    }

    #[test]
    fn regression_out_of_range_aux_pointer_warns_without_guessing_a_bend() {
        let file = build_cii(
            &[TestEl {
                from: 111,
                to: 206,
                d: [1750.0, 0.0, 0.0],
                bend: Some((210.0, 275)),
                ..Default::default()
            }],
            true,
            None,
            &[],
            1,
            0.0,
        );
        let file = file.replace(
            &format!(
                "#$ BEND\r\n{}\r\n",
                row(&[210.0, 0.0, 45.0, 275.0, 0.0, 0.0])
            ),
            "#$ BEND\r\n",
        );
        let result = import_cii(&file).unwrap();
        assert_eq!(result.summary.bend_count, 0);
        assert!(result.warnings.iter().any(|w| w.code == "ciiAuxPointer"));
    }
    #[test]
    fn regression_bilateral_rigid_axes_are_fixed_without_penalty() {
        let file = build_cii(
            &[TestEl {
                from: 87,
                to: 222,
                d: [1800.0, 0.0, 0.0],
                restraints: vec![
                    anc(87),
                    [222.0, 2.0, 1.7512e12, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
                    [222.0, 6.0, 1.7512e12, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
                ],
                ..Default::default()
            }],
            true,
            None,
            &[],
            0,
            0.0,
        );
        let result = import_cii(&file).unwrap();
        let data = serde_json::to_value(result.network).unwrap();
        assert_eq!(
            data["stressData"]["fixedDofs"]["222"],
            serde_json::json!([true, false, false, false, false, true])
        );
    }
}
