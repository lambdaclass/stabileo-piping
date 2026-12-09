//! CAESAR II Neutral File (`.cii`) parser and importer.
//!
//! Parses CAESAR II v11 fixed-layout neutral files (`#$ VERSION`, `#$ CONTROL`, `#$ ELEMENTS`,
//! `#$ AUX_DATA`, `#$ BEND`, `#$ RESTRANT`, `#$ DISPLMNT`, `#$ FORCMNT`, `#$ UNIFORM`, `#$ WIND`,
//! `#$ RIGID`, `#$ SIF&TEES`, `#$ ALLOWBLS`, `#$ REDUCERS`, `#$ MISCEL_1`, `#$ COORDS`, `#$ UNITS`)
//! and converts them into a validated [`piping_ir::PipingNetwork`].

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

use piping_ir::{
    units::GRAVITY, EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, NodeId, OperatingCondition,
    PipingEdge, PipingNetwork, PipingNode, SupportKind, Vec3,
};
use serde::{Deserialize, Serialize};

use crate::{
    add3, axis_of, build_summary, dot3, finalize_network, mul3, nearest_dn_and_schedule, norm3,
    sub3, ImportFormat, ImportResult, ImportWarning,
};

const ELEMENT_LINES: usize = 15;
const RESTRAINT_SLOTS: usize = 6;
const RESTRAINT_SLOT_LINES: usize = 4;
const SIF_LINES: usize = 10;
const SIF_SLOT_LINES: usize = 5;
const BEND_LINES: usize = 3;
const DISPLACEMENT_LINES: usize = 10;
const FORCE_LINES: usize = 10;
const PACKED: usize = 6;
const EXECUTION_LINES: usize = 4;
const NOZZLE_LINES: usize = 4;
const HANGER_LINES: usize = 4;

const FREE_DOF: f64 = 9999.0;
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
}

/// Zero-dependency scanner matching `[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[EeDd][-+]?\d+)?`.
fn parse_numbers(line: &str) -> Vec<f64> {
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
                    || (bytes[i + 1] == b'.'
                        && i + 2 < len
                        && bytes[i + 2].is_ascii_digit())));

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

fn parse_hangers(
    misc: &[String],
    elements: usize,
    nozzles: usize,
    count: usize,
) -> Vec<CiiHanger> {
    if count == 0 || misc.is_empty() {
        return Vec::new();
    }
    let packed = |n: usize| n.div_ceil(PACKED);
    let mut at = packed(elements) + nozzles * NOZZLE_LINES + 2;
    if at >= misc.len() {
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
    let lines_of = |name: &str| -> &[String] {
        sec_map
            .get(name)
            .map(|s| s.lines.as_slice())
            .unwrap_or(&[])
    };

    // ELEMENTS
    let mut elements = Vec::new();
    if let Some(el_sec) = sec_map.get("ELEMENTS") {
        let mut i = 0usize;
        while i + ELEMENT_LINES <= el_sec.lines.len() {
            let b = &el_sec.lines[i..i + ELEMENT_LINES];
            let r0 = parse_numbers(&b[0]);
            let r1 = parse_numbers(&b[1]);
            let r2 = parse_numbers(&b[2]);
            let r3 = parse_numbers(&b[3]);
            let r4 = parse_numbers(&b[4]);
            let r5 = parse_numbers(&b[5]);

            let mut pointers = Vec::with_capacity(15);
            pointers.extend(parse_numbers(&b[12]));
            pointers.extend(parse_numbers(&b[13]));
            pointers.extend(parse_numbers(&b[14]));
            let ptr = |idx: usize| -> usize {
                pointers
                    .get(idx)
                    .copied()
                    .unwrap_or(0.0)
                    .round()
                    .max(0.0) as usize
            };

            let mut temps = [0.0; 9];
            for k in 0..3 {
                temps[k] = r1.get(3 + k).copied().unwrap_or(0.0);
            }
            for k in 0..6 {
                temps[3 + k] = r2.get(k).copied().unwrap_or(0.0);
            }

            let mut press = [0.0; 9];
            for k in 0..6 {
                press[k] = r3.get(k).copied().unwrap_or(0.0);
            }
            for k in 0..3 {
                press[6 + k] = r4.get(k).copied().unwrap_or(0.0);
            }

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
            i += ELEMENT_LINES;
        }
    }

    // BEND
    let mut bends = Vec::new();
    let bend_lines = lines_of("BEND");
    let mut i = 0;
    while i + BEND_LINES <= bend_lines.len() {
        let v: Vec<f64> = bend_lines[i..i + BEND_LINES]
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
        bends.push(CiiBend {
            radius: v.first().copied().unwrap_or(0.0),
            bend_type: v.get(1).copied().unwrap_or(0.0),
            nodes,
        });
        i += BEND_LINES;
    }

    // RIGID
    let rigids: Vec<CiiRigid> = lines_of("RIGID")
        .iter()
        .map(|l| parse_numbers(l))
        .filter(|v| v.len() >= 2)
        .map(|v| CiiRigid {
            weight: v[0],
            rigid_type: v[1],
        })
        .collect();

    // RESTRANT
    let mut restraints = Vec::new();
    let rl = lines_of("RESTRANT");
    let block_lines = RESTRAINT_SLOTS * RESTRAINT_SLOT_LINES;
    let mut i = 0;
    while i + block_lines <= rl.len() {
        let mut block = Vec::new();
        for k in 0..RESTRAINT_SLOTS {
            let at = i + k * RESTRAINT_SLOT_LINES;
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
                tag: rl
                    .get(at + 2)
                    .map(|l| strip_tag_prefix(l))
                    .unwrap_or_default(),
            });
        }
        restraints.push(block);
        i += block_lines;
    }

    // SIF&TEES
    let mut sifs = Vec::new();
    let sl = lines_of("SIF&TEES");
    let mut i = 0;
    while i + SIF_LINES <= sl.len() {
        let mut slots = Vec::new();
        for at in [i, i + SIF_SLOT_LINES] {
            let nums = parse_numbers(&sl[at]);
            let node = nums.first().copied().unwrap_or(0.0).round().max(0.0) as usize;
            if node == 0 {
                continue;
            }
            let sif_type = nums.get(1).copied().unwrap_or(0.0).round() as i32;
            let stated = nums.iter().skip(2).any(|&v| v != 0.0);
            slots.push(CiiSif {
                node,
                sif_type,
                stated,
            });
        }
        sifs.push(slots);
        i += SIF_LINES;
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
            let mut vec6 = [FREE_DOF + 1.0; 6];
            for k in 0..6 {
                if let Some(&val) = nums.get(k) {
                    vec6[k] = val;
                    if val < FREE_DOF {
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

    // FORCMNT (10-line slots: node line + 9 vectors of 6 force/moment components)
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
        for row in &fl[i + 1..i + FORCE_LINES] {
            let nums = parse_numbers(row);
            let mut vec6 = [0.0; 6];
            for k in 0..6 {
                vec6[k] = nums.get(k).copied().unwrap_or(0.0);
            }
            vectors.push(vec6);
        }
        forces.push(CiiForce { node, vectors });
        i += FORCE_LINES;
    }

    // UNIFORM (each line holds up to 3 vector components; CAESAR writes 3 vectors per block or 1 line per vector)
    let uniform_loads: Vec<[f64; 3]> = lines_of("UNIFORM")
        .iter()
        .map(|l| parse_numbers(l))
        .filter(|v| v.len() >= 3)
        .map(|v| [v[0], v[1], v[2]])
        .collect();

    // WIND
    let wind_records: Vec<Vec<f64>> = lines_of("WIND")
        .iter()
        .map(|l| parse_numbers(l))
        .filter(|v| !v.is_empty())
        .collect();

    // ALLOWBLS
    let allowables: Vec<CiiAllowable> = lines_of("ALLOWBLS")
        .chunks(2)
        .filter_map(|chunk| {
            let vals: Vec<f64> = chunk.iter().flat_map(|l| parse_numbers(l)).collect();
            if vals.is_empty() {
                None
            } else {
                Some(CiiAllowable {
                    sc: vals.first().copied().unwrap_or(0.0),
                    sh: vals.get(1).copied().unwrap_or(0.0),
                    values: vals,
                })
            }
        })
        .collect();

    // REDUCERS
    let reducers: Vec<CiiReducer> = lines_of("REDUCERS")
        .iter()
        .map(|l| parse_numbers(l))
        .filter(|v| v.len() >= 2)
        .map(|v| CiiReducer {
            od: v[0],
            wall: v[1],
        })
        .collect();

    // CONTROL & MISCEL_1
    let control: Vec<Vec<f64>> = lines_of("CONTROL").iter().map(|l| parse_numbers(l)).collect();
    let misc = lines_of("MISCEL_1");
    let nozzles = control
        .first()
        .and_then(|r| r.get(1))
        .copied()
        .unwrap_or(0.0)
        .round()
        .max(0.0) as usize;
    let hanger_count = control
        .first()
        .and_then(|r| r.get(2))
        .copied()
        .unwrap_or(0.0)
        .round()
        .max(0.0) as usize;
    let hangers = parse_hangers(misc, elements.len(), nozzles, hanger_count);
    let z_up = control
        .get(2)
        .and_then(|r| r.get(5))
        .map(|&v| v.round() as i32 == 1);
    let ambient = if misc.len() >= EXECUTION_LINES {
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

    // VERSION
    let version = lines_of("VERSION")
        .first()
        .and_then(|l| parse_numbers(l).get(1).copied());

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
    }
}

// ---------------------------------------------------------------------------
// Internal conversion structures
// ---------------------------------------------------------------------------

fn restraint_type_name(t: i32) -> String {
    match t {
        1 => "ANC".into(),
        2 => "X".into(),
        3 => "Y".into(),
        4 => "Z".into(),
        5 => "RX".into(),
        6 => "RY".into(),
        7 => "RZ".into(),
        8 => "GUI".into(),
        9 => "LIM".into(),
        13 => "+X".into(),
        14 => "+Y".into(),
        15 => "+Z".into(),
        16 => "-X".into(),
        17 => "-Y".into(),
        18 => "-Z".into(),
        other => format!("#{}", other),
    }
}

fn sif_branch_name(t: i32) -> Option<&'static str> {
    match t {
        1 => Some("reinforcedTee"),
        2 => Some("fabricatedTee"),
        3 => Some("weldingTee"),
        4 => Some("contourInsert"),
        5 => Some("weldedOnFitting"),
        6 => Some("extrudedOutlet"),
        _ => None,
    }
}

#[derive(Debug, Clone)]
struct CiiSegment {
    from: NodeId,
    to: NodeId,
    delta: Vec3,
    dn: u32,
    schedule: String,
    insulation_thickness_m: f64,
    insulation_density_kg_m3: f64,
    bend_radius_m: Option<f64>,
    rigid_mass_kg: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
enum CiiPartKind {
    Anchor,
    Rest,
    Guide,
    LineStop,
    Spring { rate_kn_m: f64 },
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

    // 2. Guide + (Rest or Spring or vertical riser) -> SupportKind::Guide
    let guide_part = list
        .iter()
        .find(|p| matches!(p.kind, CiiPartKind::Guide))
        .or_else(|| list.iter().find(|p| is_across(p)));
    let has_rest = list.iter().any(|p| matches!(p.kind, CiiPartKind::Rest));
    let has_spring = list
        .iter()
        .any(|p| matches!(p.kind, CiiPartKind::Spring { .. }));

    if let Some(gp) = guide_part {
        if along == Some(2) || has_rest || has_spring {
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
        if gp.gap_m.is_some() {
            warnings.push(ImportWarning::new(
                "ciiGap",
                format!("Gap on lateral-only guide {} ignored", gp.at),
                None,
            ));
        }
        if let Some(al) = along {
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
    let has_axial = list.iter().any(|p| is_axial(p));
    let all_rest_or_axial = list
        .iter()
        .all(|p| matches!(p.kind, CiiPartKind::Rest) || is_axial(p));
    if has_axial && all_rest_or_axial {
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
                CiiPartKind::Spring { rate_kn_m } => Some(rate_kn_m),
                _ => None,
            })
            .sum();
        return SupportKind::Spring {
            rate_kn_m: total_rate,
            cold_load_kn: None,
        };
    }

    // 6. General combination of directional / rotational DOFs -> Flexible (or Anchor if all 6 rigid)
    let mut k_trans = [0.0_f64; 3];
    let mut k_rot = [0.0_f64; 3];
    for p in list {
        if p.sense.is_some() {
            warnings.push(ImportWarning::new(
                "ciiOneWay",
                format!("One-way stop {} approximated as double-acting restraint", p.at),
                None,
            ));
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
                k_trans[2] = k_trans[2].max(RIGID_STIFFNESS_KN_M);
            }
            CiiPartKind::Spring { rate_kn_m } => {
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
                    for j in 0..3 {
                        if j != al {
                            k_trans[j] = k_trans[j].max(k_val);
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

// ---------------------------------------------------------------------------
// Public CAESAR II importer
// ---------------------------------------------------------------------------

/// Parse a CAESAR II neutral file (`.cii`) and convert it into a validated [`PipingNetwork`].
pub fn import_cii(input: &str) -> Result<ImportResult, String> {
    let raw = parse_cii_raw(input);
    let mut warnings: Vec<ImportWarning> = Vec::new();

    if raw.elements.is_empty() {
        return Err("CAESAR II neutral file contains no ELEMENTS".to_string());
    }

    let f = raw.units.unwrap_or(ENGLISH_UNITS);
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
    let density_kg_m3 = |v: f64, idx: usize| {
        convert_unit(v, f[idx], DENSITY_KG_M3_TABLE, KG_M3_PER_LB_IN3)
    };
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
        .filter(|&a| a.is_finite() && a != 0.0)
        .map(|a| round_dec(celsius(a), 3))
        .unwrap_or(21.0);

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

    // Determine vertical axis (Y-up vs Z-up).
    let mut votes_y = 0usize;
    let mut votes_z = 0usize;
    for block in &raw.restraints {
        for r in block {
            if matches!(r.restraint_type, 3 | 14 | 17) {
                votes_y += 1;
            }
            if matches!(r.restraint_type, 4 | 15 | 18) {
                votes_z += 1;
            }
        }
    }
    let y_up = match raw.z_up {
        Some(z) => !z,
        None => votes_z <= votes_y,
    };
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
            "CAESAR II vertical axis detected as {} (converted to Z-up)",
            if y_up { "Y" } else { "Z" }
        ),
        None,
    ));

    // Map CAESAR II node numbers -> internal NodeIds, merging CNODE anchor pairs.
    let mut ids: HashMap<usize, NodeId> = HashMap::new();
    for e in &raw.elements {
        ids.entry(e.from).or_insert(e.from);
        ids.entry(e.to).or_insert(e.to);
    }

    let mut joined_restraints: HashSet<(usize, usize)> = HashSet::new();
    for block in &raw.restraints {
        for r in block {
            if r.restraint_type != 1 || r.connecting_node == 0 {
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

    let mut next_new_id: NodeId = ids.values().copied().max().unwrap_or(0) + 10;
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
        let key = format!("{:.1}x{:.2}", od, wall);
        if let Some(hit) = pipe_cache.get(&key) {
            return hit.clone();
        }
        let (dn, sched, exact) = nearest_dn_and_schedule(od, wall);
        if !exact {
            warnings.push(ImportWarning::new(
                "ciiPipeNotExact",
                format!(
                    "Pipe {:.1}x{:.2} mm approximated as DN {} Sch {}",
                    od, wall, dn, sched
                ),
                Some(line),
            ));
        }
        pipe_cache.insert(key, (dn, sched.clone()));
        (dn, sched)
    };

    // Operating conditions (T1..T9, P1..P9).
    let mut thermal_strains: Vec<f64> = Vec::new();
    for e in &raw.elements {
        for &t in &e.temperatures {
            if t != 0.0 && t.abs() < THERMAL_STRAIN_THRESHOLD {
                if !thermal_strains.iter().any(|&x| (x - t).abs() < 1e-12) {
                    thermal_strains.push(t);
                }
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

    let used_slots: Vec<usize> = (0..9)
        .filter(|&i| {
            raw.elements
                .iter()
                .any(|e| e.temperatures[i] != 0.0 || e.pressures[i] != 0.0)
        })
        .collect();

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
                        t != 0.0 && t.abs() >= THERMAL_STRAIN_THRESHOLD
                    })
                    .map(|e| celsius(e.temperatures[slot]))
                    .fold(f64::NEG_INFINITY, f64::max);
                let temp_c = if max_t.is_finite() {
                    round_dec(max_t, 3)
                } else {
                    install_temp_c
                };

                let mut max_p_kpa = 0.0_f64;
                let mut borrowed = false;
                for e in &raw.elements {
                    let own = e.pressures[slot];
                    let p_raw = if own == 0.0 && e.temperatures[slot] != 0.0 && e.pressures[0] > 0.0
                    {
                        borrowed = true;
                        e.pressures[0]
                    } else {
                        own
                    };
                    if p_raw > 0.0 {
                        max_p_kpa = max_p_kpa.max(kpa(p_raw));
                    }
                }
                if borrowed {
                    borrowed_p1_slots.push(format!("T{}", slot + 1));
                }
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
        let (dn, schedule) = resolve_pipe(e.od, e.wall, e.line, &mut warnings);
        let ins_thk = if e.insulation > 0.0 {
            round_dec(length_m(e.insulation), 6)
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

        let bend_radius_m = if e.aux.bend > 0 {
            let b_idx = e.aux.bend - 1;
            let r = raw
                .bends
                .get(b_idx)
                .filter(|b| b.radius > 0.0)
                .map(|b| length_m(b.radius))
                .unwrap_or_else(|| 1.5 * dn as f64 / 1000.0);
            bend_of.insert(segments.len(), b_idx);
            Some(round_dec(r, 6))
        } else {
            None
        };

        let rigid_mass_kg = if e.aux.rigid > 0 {
            let w_raw = raw
                .rigids
                .get(e.aux.rigid - 1)
                .map(|r| r.weight)
                .unwrap_or(0.0);
            if w_raw > 0.0 {
                Some(round_dec(force_n(w_raw) / GRAVITY, 4))
            } else {
                None
            }
        } else {
            None
        };

        segments.push(CiiSegment {
            from: ids[&e.from],
            to: ids[&e.to],
            delta,
            dn,
            schedule,
            insulation_thickness_m: ins_thk,
            insulation_density_kg_m3: ins_rho,
            bend_radius_m,
            rigid_mass_kg,
        });
    }

    // Reconstruct 3D node positions via BFS from `#$ COORDS` seeds and element deltas.
    let mut positions: HashMap<NodeId, Vec3> = HashMap::new();
    let walk_from = |start: NodeId,
                     start_pos: Vec3,
                     segments: &[CiiSegment],
                     positions: &mut HashMap<NodeId, Vec3>| {
        positions.insert(start, start_pos);
        let mut queue = VecDeque::new();
        queue.push_back(start);
        while let Some(k) = queue.pop_front() {
            let pk = positions[&k];
            for s in segments {
                if s.from == k && !positions.contains_key(&s.to) {
                    positions.insert(s.to, add3(pk, s.delta));
                    queue.push_back(s.to);
                } else if s.to == k && !positions.contains_key(&s.from) {
                    positions.insert(s.from, sub3(pk, s.delta));
                    queue.push_back(s.from);
                }
            }
        }
    };

    for c in &raw.coords {
        if let Some(&id) = ids.get(&c.node) {
            if !positions.contains_key(&id) {
                let seed = to_z_up([length_m(c.at[0]), length_m(c.at[1]), length_m(c.at[2])]);
                walk_from(id, seed, &segments, &mut positions);
            }
        }
    }
    for i in 0..segments.len() {
        let from_id = segments[i].from;
        if !positions.contains_key(&from_id) {
            walk_from(from_id, [0.0, 0.0, 0.0], &segments, &mut positions);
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
            ..orig.clone()
        };
        let second = CiiSegment {
            from: new_id,
            delta: second_delta,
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
        if !(red.od > 0.0) {
            continue;
        }
        let idx = e.index + extra_splits;
        if idx >= segments.len() {
            continue;
        }
        let far_wall = if red.wall > 0.0 { red.wall } else { e.wall };
        let (far_dn, far_sched) = resolve_pipe(red.od, far_wall, e.line, &mut warnings);
        let near_dn = segments[idx].dn;
        let near_sched = segments[idx].schedule.clone();
        if far_dn == near_dn && far_sched == near_sched {
            continue;
        }
        let half = norm3(segments[idx].delta) * 0.5;
        let prev_len = segments.len();
        split_segment(
            idx,
            half,
            &mut segments,
            &mut bend_of,
            &mut positions,
            &mut alloc_node_id,
        );
        if segments.len() > prev_len {
            extra_splits += 1;
            reducer_count += 1;
            segments[idx + 1].dn = far_dn;
            segments[idx + 1].schedule = far_sched;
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

    // Resolve a CAESAR node to a NodeId, splitting at a bend tangent if it sits on a bend corner/arc.
    let resolve_support_node = |caesar_node: usize,
                                segments: &mut Vec<CiiSegment>,
                                bend_of: &mut BTreeMap<usize, usize>,
                                positions: &mut HashMap<NodeId, Vec3>,
                                warnings: &mut Vec<ImportWarning>,
                                alloc: &mut dyn FnMut() -> NodeId|
     -> Option<NodeId> {
        let mapped = ids.get(&caesar_node).copied();
        let is_bend_to = mapped
            .is_some_and(|mid| bend_of.keys().any(|&i| segments[i].to == mid));

        if let Some(mid) = mapped {
            if !is_bend_to {
                return Some(mid);
            }
        }

        // Check if `caesar_node` is a bend far node or an intermediate node in `raw.bends`.
        let entries: Vec<(usize, usize)> = bend_of.iter().map(|(&k, &b)| (k, b)).collect();
        for (seg_idx, bend_idx) in entries {
            let bend = raw.bends.get(bend_idx);
            let inside = bend
                .and_then(|b| b.nodes.iter().find(|n| n.node == caesar_node))
                .cloned();
            let matches_to = mapped.is_some_and(|mid| segments[seg_idx].to == mid);
            if !matches_to && inside.is_none() {
                continue;
            }
            let next_idx = segments
                .iter()
                .enumerate()
                .position(|(k, x)| k != seg_idx && x.from == segments[seg_idx].to)?;
            let radius = segments[seg_idx].bend_radius_m?;
            let u = mul3(segments[seg_idx].delta, 1.0 / norm3(segments[seg_idx].delta));
            let v = mul3(segments[next_idx].delta, 1.0 / norm3(segments[next_idx].delta));
            let theta = dot3(u, v).clamp(-1.0, 1.0).acos();
            let tangent = radius * (theta / 2.0).tan();
            warnings.push(ImportWarning::new(
                "ciiBendNode",
                format!(
                    "Support at bend node {} shifted to bend tangent point",
                    caesar_node
                ),
                None,
            ));
            let id = if inside.as_ref().is_some_and(|n| n.angle == 0.0) {
                let d = norm3(segments[seg_idx].delta) - tangent;
                split_segment(seg_idx, d, segments, bend_of, positions, alloc)
            } else {
                split_segment(next_idx, tangent, segments, bend_of, positions, alloc)
            };
            return Some(id);
        }

        None
    };

    // Collect restraint parts, spring hangers, displacements, and external nodal forces.
    let mut parts_by_node: HashMap<NodeId, Vec<CiiRestraintPart>> = HashMap::new();
    let mut imposed_disp: HashMap<NodeId, Vec3> = HashMap::new();
    let mut external_loads: HashMap<NodeId, [f64; 6]> = HashMap::new();
    let mut branch_labels: HashMap<NodeId, &'static str> = HashMap::new();

    let axis_at = |id: NodeId, segments: &[CiiSegment]| -> Option<Vec3> {
        segments
            .iter()
            .find(|s| s.from == id || s.to == id)
            .map(|s| s.delta)
    };

    // 1. Restraints (`#$ RESTRANT`)
    for e in &raw.elements {
        if e.aux.restraint == 0 {
            continue;
        }
        let Some(block) = raw.restraints.get(e.aux.restraint - 1) else {
            continue;
        };
        for r in block {
            if joined_restraints.contains(&(r.node, r.connecting_node)) {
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
            let Some(node_id) = resolve_support_node(
                r.node,
                &mut segments,
                &mut bend_of,
                &mut positions,
                &mut warnings,
                &mut alloc_node_id,
            ) else {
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

            let name = restraint_type_name(r.restraint_type);
            let at = format!("{} {}", r.node, name);

            if r.cosines.iter().any(|&c| c != 0.0) && axis_of(to_z_up(r.cosines)).is_none() {
                warnings.push(ImportWarning::new(
                    "ciiSkewed",
                    format!("Skewed restraint {} skipped", at),
                    Some(e.line),
                ));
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
            let rotational = (5..=7).contains(&r.restraint_type);
            let flex_stiffness =
                if r.stiffness > 0.0 && english_stiffness(r.stiffness, rotational) < RIGID_ENGLISH {
                    warnings.push(ImportWarning::new(
                        "ciiStiffness",
                        format!("Flexible restraint stiffness preserved on {}", at),
                        Some(e.line),
                    ));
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
                    if along.is_none() {
                        warnings.push(ImportWarning::new(
                            "ciiSkewed",
                            format!("Guide {} on skewed pipe skipped", at),
                            Some(e.line),
                        ));
                        None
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
                9 => {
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
                            sense: None,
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
                5..=7 => {
                    let k = (r.restraint_type - 5) as usize;
                    let mut dofs = [false; 6];
                    dofs[3 + axis_map[k]] = true;
                    Some(CiiRestraintPart {
                        kind: CiiPartKind::Custom(dofs),
                        label: format!("stop R{}", ["X", "Y", "Z"][axis_map[k]]),
                        at,
                        friction,
                        gap_m,
                        sense: None,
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
                _ => {
                    warnings.push(ImportWarning::new(
                        "ciiRestraintSkipped",
                        format!("Unsupported restraint type {}", at),
                        Some(e.line),
                    ));
                    None
                }
            };

            if let Some(part) = part_opt {
                parts_by_node.entry(node_id).or_default().push(part);
            }
        }
    }

    // 2. Spring hangers (`#$ MISCEL_1`)
    for h in &raw.hangers {
        if h.node == 0 {
            continue;
        }
        let Some(node_id) = resolve_support_node(
            h.node,
            &mut segments,
            &mut bend_of,
            &mut positions,
            &mut warnings,
            &mut alloc_node_id,
        ) else {
            warnings.push(ImportWarning::new(
                "ciiRestraintSkipped",
                format!("Hanger at node {} could not be placed", h.node),
                None,
            ));
            continue;
        };
        let rate_kn_m = if h.rate > 0.0 {
            round_dec(stiffness_kn_m(h.rate) * h.count as f64, 3)
        } else {
            0.0
        };
        parts_by_node
            .entry(node_id)
            .or_default()
            .push(CiiRestraintPart {
                kind: CiiPartKind::Spring { rate_kn_m },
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
    for e in &raw.elements {
        if e.aux.displacement == 0 {
            continue;
        }
        let start = (e.aux.displacement - 1) * 2;
        let end = (start + 2).min(raw.displacements.len());
        if start >= raw.displacements.len() {
            continue;
        }
        for d in &raw.displacements[start..end] {
            if d.node == 0 || !d.held.iter().any(|&h| h) {
                continue;
            }
            let on_pipe = ids.contains_key(&d.node)
                || raw
                    .bends
                    .iter()
                    .any(|b| b.nodes.iter().any(|bn| bn.node == d.node));
            let node_id = if on_pipe {
                resolve_support_node(
                    d.node,
                    &mut segments,
                    &mut bend_of,
                    &mut positions,
                    &mut warnings,
                    &mut alloc_node_id,
                )
            } else {
                warnings.push(ImportWarning::new(
                    "ciiDisplacementOff",
                    format!(
                        "Off-pipe displacement node {} applied to element end {}",
                        d.node, e.to
                    ),
                    Some(e.line),
                ));
                ids.get(&e.to).copied()
            };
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

            // Imposed translational displacement (take first non-zero active vector, prioritizing D1).
            for (k, v) in d.vectors.iter().enumerate() {
                let given = |x: f64| if x < FREE_DOF { x } else { 0.0 };
                let moved = to_z_up([
                    length_m(given(v[0])),
                    length_m(given(v[1])),
                    length_m(given(v[2])),
                ]);
                let turned = (3..6).any(|i| given(v[i]) != 0.0);
                if turned {
                    warnings.push(ImportWarning::new(
                        "ciiRotationMoved",
                        format!("Imposed rotation at {} D{} is not modeled", d.node, k + 1),
                        Some(e.line),
                    ));
                }
                if moved.iter().all(|&x| x == 0.0) {
                    continue;
                }
                let cond_id = format!("OPE{}", k + 1);
                if !conditions.iter().any(|c| c.id == cond_id) {
                    warnings.push(ImportWarning::new(
                        "ciiMovementUnused",
                        format!(
                            "Displacement vector {} D{} has no matching operating condition",
                            d.node,
                            k + 1
                        ),
                        Some(e.line),
                    ));
                    continue;
                }
                imposed_disp.entry(node_id).or_insert([
                    round_dec(moved[0], 9),
                    round_dec(moved[1], 9),
                    round_dec(moved[2], 9),
                ]);
                warnings.push(ImportWarning::new(
                    "ciiMovement",
                    format!(
                        "{} D{} -> {}: {:.2}, {:.2}, {:.2} mm",
                        d.node,
                        k + 1,
                        cond_id,
                        moved[0] * 1000.0,
                        moved[1] * 1000.0,
                        moved[2] * 1000.0
                    ),
                    Some(e.line),
                ));
            }
        }
    }

    // 4. Nodal forces & moments (`#$ FORCMNT`)
    for e in &raw.elements {
        if e.aux.force == 0 {
            continue;
        }
        let start = (e.aux.force - 1) * 2;
        let end = (start + 2).min(raw.forces.len());
        if start >= raw.forces.len() {
            continue;
        }
        for fc in &raw.forces[start..end] {
            if fc.node == 0 {
                continue;
            }
            let Some(&node_id) = ids.get(&fc.node) else {
                continue;
            };
            if let Some(v) = fc.vectors.first() {
                if v.iter().any(|&x| x != 0.0) {
                    let f_kn = to_z_up([
                        force_n(v[0]) / 1000.0,
                        force_n(v[1]) / 1000.0,
                        force_n(v[2]) / 1000.0,
                    ]);
                    let m_knm = to_z_up([
                        moment_nm(v[3]) / 1000.0,
                        moment_nm(v[4]) / 1000.0,
                        moment_nm(v[5]) / 1000.0,
                    ]);
                    external_loads.insert(
                        node_id,
                        [
                            round_dec(f_kn[0], 6),
                            round_dec(f_kn[1], 6),
                            round_dec(f_kn[2], 6),
                            round_dec(m_knm[0], 6),
                            round_dec(m_knm[1], 6),
                            round_dec(m_knm[2], 6),
                        ],
                    );
                }
            }
        }
    }

    // 5. SIF & Tees (`#$ SIF&TEES`)
    let mut unread_notes: Vec<String> = Vec::new();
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
                match (sif_branch_name(x.sif_type), ids.get(&x.node)) {
                    (Some(bt), Some(&nid)) => {
                        branch_labels.insert(nid, bt);
                    }
                    _ => {
                        unread_notes.push(format!("SIF {} {}", x.sif_type, x.node));
                    }
                }
            }
        }
    }

    // Unread sections diagnostics.
    let expjt_runs: Vec<String> = raw
        .elements
        .iter()
        .filter(|e| e.aux.expansion_joint > 0)
        .map(|e| format!("EXPJT {}-{}", e.from, e.to))
        .collect();
    for sec_name in [
        "EXPJT", "UNIFORM", "WIND", "OFFSETS", "ALLOWBLS", "FLANGES", "EQUIPMNT",
    ] {
        if raw.sections.get(sec_name).copied().unwrap_or(0) > 0 {
            if sec_name == "EXPJT" && !expjt_runs.is_empty() {
                unread_notes.extend(expjt_runs.clone());
            } else {
                unread_notes.push(sec_name.to_string());
            }
        }
    }
    if raw.bends.iter().any(|b| b.bend_type != 0.0) {
        unread_notes.push("BEND type".to_string());
    }
    if !unread_notes.is_empty() {
        warnings.push(ImportWarning::new(
            "ciiNotRead",
            format!("Sections/items not modeled: {}", unread_notes.join(", ")),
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
                    let s = combine_parts(list, axis_at(id, &segments), &mut warnings);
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
                external_load_kn: external_loads.get(&id).copied(),
            }
        })
        .collect();

    let ir_edges: Vec<PipingEdge> = segments
        .iter()
        .enumerate()
        .map(|(idx, s)| {
            let kind = if let Some(mass_kg) = s.rigid_mass_kg {
                EdgeKind::Valve {
                    dn: s.dn,
                    schedule: s.schedule.clone(),
                    minor_loss_k: 0.5,
                    open: true,
                    mass_kg,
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

    let mut network = PipingNetwork {
        version: 1,
        name: "Imported CAESAR II".to_string(),
        install_temperature_c: install_temp_c,
        fluid,
        materials,
        conditions,
        nodes: ir_nodes,
        edges: ir_edges,
        obstacles: Vec::new(),
    };

    finalize_network(&mut network, &mut warnings, max_design_pressure_pa);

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

        let packed_rows = |vals: &[f64]| -> Vec<String> {
            vals.chunks(6).map(row).collect()
        };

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
        assert!(matches!(res.network.node(10).unwrap().support, SupportKind::Anchor));
        assert!(matches!(
            res.network.node(20).unwrap().support,
            SupportKind::Rest { friction } if (friction - 0.3).abs() < 1e-6
        ));
        assert!(matches!(res.network.node(40).unwrap().support, SupportKind::Anchor));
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
        assert!(matches!(res.network.node(10).unwrap().support, SupportKind::Anchor));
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
        let f30 = res
            .network
            .node(30)
            .unwrap()
            .external_load_kn
            .expect("external force at 30");
        assert!((f30[0] - 1.0).abs() < 1e-4);
        assert!(f30[1].abs() < 1e-4);
        assert!((f30[2] - 2.0).abs() < 1e-4);

        // Support on bend far node 20 was shifted to a new tangent node.
        assert!(res.warnings.iter().any(|w| w.code == "ciiBendNode"));
        assert!(res
            .network
            .nodes
            .iter()
            .any(|n| n.id != 20 && matches!(n.support, SupportKind::Rest { .. })));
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
        text.push_str(&row(&[241.0, 0.0, 0.0, 0.0, 0.0, 0.0]));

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
}
