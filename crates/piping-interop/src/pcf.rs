//! PCF (Piping Component File — ISOGEN / AutoCAD Plant 3D / SmartPlant) parser and importer.
//!
//! Converts PCF text into a validated [`piping_ir::PipingNetwork`], handling:
//! - Coordinate, bore, and weight unit conversion (mm, inch, inch-sixteenth, kg, lb)
//! - Header operating metadata (temperature, pressure, insulation thickness)
//! - Coincident endpoint merging (closing weld gaps within 2 mm)
//! - Elbows & bends (including dual `CENTRE-POINT` corner recovery, teed elbows, and trunnions)
//! - Tees, crosses, olets (with surface-to-axis projection), tap connections, and reducers
//! - Straight, angle, and 3-way valves (`EdgeKind::Valve`), flanges, gaskets, caps, and instruments
//! - Supports (anchors, rests, guides, line stops, springs, directional stops, and support merging)
//! - Collinear pipe run simplification and duplicate pipeline deduplication

pub(crate) mod pump;
mod schedule;

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use piping_ir::model::{InlineComponent, InlineKind};
use piping_ir::{
    Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingEdge, PipingNetwork,
    PipingNode, SupportKind, Vec3, EdgeKind,
};
use serde::{Deserialize, Serialize};

use crate::{
    add3, axis_of, build_summary, cross3, dot3, finalize_network, mul3,
    dn_from_bore_inches, dn_from_bore_mm, norm3, sub3, BoreMatch, ImportFormat, ImportResult, ImportWarning,
};
use schedule::{Declared, PipeSize, Schedules, WallReader};

/// Two keypoints closer than this (m) merge into one node (closes 1/16" = 1.6 mm weld gaps).
const SAME_POINT_M: f64 = 0.002;
/// Maximum reach (m) when projecting a surface-mounted olet or tap back onto its header axis.
const HEADER_REACH_M: f64 = 0.7;
/// Default schedule used when PCF does not specify wall thickness.
const DEFAULT_SCHEDULE: &str = "40";
/// Default commercial steel wall roughness (m).
const DEFAULT_ROUGHNESS_M: f64 = 4.5e-5;
/// Default insulation density (kg/m^3) when PCF gives thickness without material.
const DEFAULT_INSULATION_DENSITY: f64 = 130.0;
/// Default installation temperature (deg C).
const DEFAULT_INSTALL_TEMP_C: f64 = 21.0;
/// Rigid stiffness used to encode single-axis directional stops in `SupportKind::Flexible` (kN/m).
const RIGID_STIFFNESS_KN_M: f64 = 1.0e9;

// ---------------------------------------------------------------------------
// Raw PCF AST & parser
// ---------------------------------------------------------------------------

/// A single indented attribute line inside a PCF record.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PcfAttribute {
    pub key: String,
    pub values: Vec<String>,
    /// 1-based line number in the source file.
    pub line: usize,
}

/// A column-1 record in a PCF file (header keyword, piping component, or material entry).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PcfRecord {
    pub record_type: String,
    /// Trailing tokens on the column-1 line itself (e.g. `UNITS-BORE MM`).
    pub values: Vec<String>,
    pub attributes: Vec<PcfAttribute>,
    /// 1-based line number in the source file.
    pub line: usize,
}

impl PcfRecord {
    pub fn attribute(&self, key: &str) -> Option<&PcfAttribute> {
        self.attributes.iter().find(|a| a.key == key)
    }

    pub fn attributes(&self, key: &str) -> Vec<&PcfAttribute> {
        self.attributes.iter().filter(|a| a.key == key).collect()
    }

    pub fn has_attribute(&self, key: &str) -> bool {
        self.attributes.iter().any(|a| a.key == key)
    }

    pub fn skey(&self) -> Option<&str> {
        self.attribute("SKEY")
            .and_then(|a| a.values.first())
            .map(String::as_str)
    }

    pub fn item_code(&self) -> Option<&str> {
        self.attribute("ITEM-CODE")
            .and_then(|a| a.values.first())
            .map(String::as_str)
    }

    pub fn is_fabrication_item(&self) -> bool {
        self.has_attribute("FABRICATION-ITEM")
    }
}

/// Raw parsed representation of a PCF file.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PcfRaw {
    /// Header keywords and pipeline references in file order.
    pub header: Vec<PcfRecord>,
    /// Piping components in file order (before `MATERIALS`).
    pub components: Vec<PcfRecord>,
    /// Material description entries found after `MATERIALS`.
    pub materials: Vec<PcfRecord>,
}

impl PcfRaw {
    pub fn header_value(&self, key: &str) -> Option<String> {
        self.header
            .iter()
            .find(|r| r.record_type == key)
            .map(|r| r.values.join(" "))
    }
}

fn is_header_keyword(kw: &str) -> bool {
    matches!(
        kw,
        "ISOGEN-FILES"
            | "UNITS-BORE"
            | "UNITS-CO-ORDS"
            | "UNITS-WEIGHT"
            | "UNITS-BOLT-DIA"
            | "UNITS-BOLT-LENGTH"
            | "PIPELINE-REFERENCE"
            | "MATERIALS"
    )
}

/// Parse a PCF document into raw header, component, and material records without interpretation.
pub fn parse_pcf_raw(input: &str) -> PcfRaw {
    let mut header = Vec::new();
    let mut components = Vec::new();
    let mut materials = Vec::new();

    #[derive(Clone, Copy)]
    enum Target {
        None,
        Header(usize),
        Component(usize),
        Material(usize),
    }

    let mut current = Target::None;
    let mut in_materials = false;

    for (idx, raw_line) in input.split('\n').enumerate() {
        let line_no = idx + 1;
        let line = raw_line.trim_end_matches('\r').replace('\t', "    ");
        if line.trim().is_empty() {
            continue;
        }
        let indented = line.starts_with(char::is_whitespace);
        let mut parts = line.split_whitespace();
        let Some(key_raw) = parts.next() else {
            continue;
        };
        let key = key_raw.to_ascii_uppercase();
        let values: Vec<String> = parts.map(String::from).collect();

        if !indented {
            if key == "MATERIALS" {
                in_materials = true;
                current = Target::None;
                continue;
            }
            let record = PcfRecord {
                record_type: key.clone(),
                values,
                attributes: Vec::new(),
                line: line_no,
            };
            if in_materials {
                materials.push(record);
                current = Target::Material(materials.len() - 1);
            } else if is_header_keyword(&key) {
                header.push(record);
                current = Target::Header(header.len() - 1);
            } else {
                components.push(record);
                current = Target::Component(components.len() - 1);
            }
        } else {
            let attr = PcfAttribute {
                key,
                values,
                line: line_no,
            };
            match current {
                Target::Header(i) => header[i].attributes.push(attr),
                Target::Component(i) => components[i].attributes.push(attr),
                Target::Material(i) => materials[i].attributes.push(attr),
                Target::None => {}
            }
        }
    }

    PcfRaw {
        header,
        components,
        materials,
    }
}

// ---------------------------------------------------------------------------
// Unit & keyword helpers
// ---------------------------------------------------------------------------

fn coord_scale_to_m(unit: &str) -> Option<f64> {
    Some(match unit {
        "MM" => 1.0e-3,
        "INCH" | "INCHES" | "IN" => 0.0254,
        "MM-HUNDREDTHS" => 1.0e-5,
        "M" | "METRE" | "METRES" | "METER" | "METERS" => 1.0,
        _ => return None,
    })
}

fn bore_scale_to_mm(unit: &str) -> Option<f64> {
    Some(match unit {
        "MM" => 1.0,
        "INCH" | "INCHES" | "IN" => 25.4,
        "INCH-SIXTEENTH" => 25.4 / 16.0,
        _ => return None,
    })
}

/// Bore as written, without the noise of the unit conversion.
fn round_bore(v: f64) -> f64 {
    (v * 1e4).round() / 1e4
}

fn weight_scale_to_kg(unit: &str) -> Option<f64> {
    match unit {
        "KGS" | "KG" | "KILOGRAM" | "KILOGRAMS" => Some(1.0),
        "LBS" | "LB" | "POUND" | "POUNDS" => Some(0.45359237),
        _ => None,
    }
}

// All pipelines in a PCF share the coordinate system and unit conversions. Reject
// conflicting declarations instead of silently applying the first to every line.
fn unit_header(
    pcf: &PcfRaw,
    key: &str,
    scale: fn(&str) -> Option<f64>,
) -> Result<Option<(String, f64)>, String> {
    let mut first = None;
    for header in pcf.header.iter().filter(|r| r.record_type == key) {
        let unit = header.values.join(" ").to_ascii_uppercase();
        let factor = scale(&unit).ok_or_else(|| format!("Unsupported {key} '{unit}' at line {}", header.line))?;
        if let Some((ref previous, old_factor)) = first {
            if old_factor != factor {
                return Err(format!("Conflicting {key} '{previous}' and '{unit}' at line {}", header.line));
            }
        } else {
            first = Some((unit, factor));
        }
    }
    Ok(first)
}

fn component_kg(
    r: &PcfRecord,
    weight_scale: Option<f64>,
    warnings: &mut Vec<ImportWarning>,
) -> Result<f64, String> {
    let kind = &r.record_type;
    let skey = r.skey().unwrap_or(kind);
    let mut weights = r.attributes.iter().filter(|a| a.key == "WEIGHT");
    let mut kg = 0.;
    if let Some(w) = weights.next() {
        let line = w.line;
        if weights.next().is_some() {
            return Err(format!("Multiple WEIGHT values for {kind} at line {}", r.line));
        }
        let invalid = || format!("Invalid WEIGHT for {kind} at line {line}");
        let value = w.values.first().ok_or_else(invalid)?.parse::<f64>().map_err(|_| invalid())?;
        if !value.is_finite() || value < 0. || w.values.len() > 2 {
            return Err(invalid());
        }
        let factor = if let Some(unit) = w.values.get(1) {
            let factor = weight_scale_to_kg(&unit.to_ascii_uppercase())
                .ok_or_else(|| format!("Unsupported WEIGHT unit '{unit}' at line {line}"))?;
            if weight_scale.is_some_and(|declared| declared != factor) {
                return Err(format!("WEIGHT unit '{unit}' conflicts with UNITS-WEIGHT at line {line}"));
            }
            factor
        } else if let Some(factor) = weight_scale {
            factor
        } else {
            if value > 0. {
                warnings.push(ImportWarning::new(
                    "pcfAssumedWeightUnit",
                    format!("UNITS-WEIGHT missing. Read {kind} {skey} WEIGHT as {value} kg."),
                    Some(line),
                ));
            }
            1.
        };
        kg = value * factor;
    }
    if kg == 0. {
        warnings.push(ImportWarning::new(
            "componentNoWeight",
            format!("{kind} {skey} has no positive WEIGHT. No component mass added."),
            Some(r.line),
        ));
    }
    Ok(kg)
}

fn convert_temperature_to_c(val: f64, unit: &str) -> Option<f64> {
    match unit {
        "C" | "CEL" | "CELSIUS" | "DEGC" => Some(val),
        "F" | "DEGF" | "FAHRENHEIT" => Some((val - 32.0) * 5.0 / 9.0),
        "K" | "KELVIN" => Some(val - 273.15),
        _ => None,
    }
}

fn pressure_scale_to_pa(unit: &str) -> Option<f64> {
    match unit {
        "PA" => Some(1.0),
        "KPA" => Some(1_000.0),
        "BAR" | "BARG" | "BARA" => Some(100_000.0),
        "MPA" | "NMM2" => Some(1_000_000.0),
        "PSI" | "PSIG" | "PSIA" => Some(6_894.757_3),
        "KG/CM2" | "KGF/CM2" => Some(98_066.5),
        "ATM" => Some(101_325.0),
        _ => None,
    }
}

fn length_scale_to_m(unit: &str) -> Option<f64> {
    match unit {
        "MM" => Some(1.0e-3),
        "CM" => Some(1.0e-2),
        "M" => Some(1.0),
        "IN" | "INCH" => Some(0.0254),
        _ => None,
    }
}

fn spring_rate_scale_to_kn_m(unit: &str) -> f64 {
    match unit {
        "N/MM" | "KN/M" => 1.0,
        "N/M" => 1.0e-3,
        "KN/MM" => 1_000.0,
        "KG/MM" | "KGF/MM" => 9.80665,
        "KG/CM" => 0.980665,
        "LB/IN" | "LBF/IN" => 0.1751268,
        _ => 1.0,
    }
}

fn clean_unit_token(s: &str) -> String {
    s.to_ascii_uppercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '/')
        .collect()
}

fn is_user_attribute(key: &str) -> bool {
    key.strip_prefix("ATTRIBUTE")
        .is_some_and(|rest| !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()))
}

const TEMPERATURE_KEYS: &[&str] = &[
    "PIPELINE-TEMP",
    "PIPELINE-TEMPERATURE",
    "DESIGN-TEMPERATURE",
    "DESIGN-TEMP",
    "OPERATING-TEMPERATURE",
    "OPERATING-TEMP",
    "TEMPERATURE",
];

const PRESSURE_KEYS: &[&str] = &[
    "DESIGN-PRESSURE",
    "PIPELINE-PRESSURE",
    "OPERATING-PRESSURE",
    "PRESSURE",
];

const INSULATION_KEYS: &[&str] = &["INSULATION-THICKNESS", "INSULATION-THK"];
const RATE_KEYS: &[&str] = &["SPRING-RATE", "SPRING-STIFFNESS", "STIFFNESS", "RATE"];

fn is_header_item_key(key: &str) -> bool {
    TEMPERATURE_KEYS.contains(&key)
        || PRESSURE_KEYS.contains(&key)
        || INSULATION_KEYS.contains(&key)
        || matches!(
            key,
            "INSULATION-SPEC"
                | "PIPING-SPEC"
                | "PAINTING-SPEC"
                | "TRACING-SPEC"
                | "SPOOL-PREFIX"
                | "REVISION"
                | "AREA"
                | "PLANT-AREA"
                | "NOMINAL-CLASS"
                | "DATE-DMY"
                | "PROJECT-IDENTIFIER"
                | "LINE-NUMBER"
                | "ITEM-CODE"
        )
}

fn is_skip_quietly(t: &str) -> bool {
    matches!(
        t,
        "WELD"
            | "GASKET"
            | "BOLT"
            | "BOLT-SET"
            | "END-POSITION-OPEN"
            | "END-POSITION-CLOSED"
            | "END-POSITION-NULL"
            | "END-CONNECTION-PIPELINE"
            | "END-CONNECTION-EQUIPMENT"
            | "END-CONNECTION-NULL"
            | "MESSAGE-SQUARE"
            | "MESSAGE-CIRCLE"
            | "MESSAGE-ROUND"
            | "INSTRUMENT-DIAL"
    )
}

fn is_valve_type(t: &str) -> bool {
    t.starts_with("VALVE")
}

fn is_flange_type(t: &str) -> bool {
    t.starts_with("FLANGE") && !t.starts_with("FLANGE-BLIND")
}

fn is_inline_type(t: &str) -> bool {
    t.starts_with("INSTRUMENT")
        || t.starts_with("FILTER")
        || t.starts_with("STRAINER")
        || t.starts_with("TRAP")
        || t.starts_with("MISC-COMPONENT")
        || t.starts_with("FLOW-METER")
}

fn valve_minor_loss_k(skey: &str) -> f64 {
    let s = skey.to_ascii_uppercase();
    if s.starts_with("VG") {
        0.2 // Gate valve
    } else if s.starts_with("VB") {
        0.1 // Ball valve
    } else if s.starts_with("VGL") || s.starts_with("GL") {
        6.0 // Globe valve
    } else if s.starts_with("VC") {
        2.0 // Check valve
    } else if s.starts_with("VF") || s.starts_with("VBF") {
        0.5 // Butterfly valve
    } else if s.starts_with("VA") {
        3.0 // Angle valve
    } else if s.starts_with("V3") {
        2.5 // 3-way valve
    } else {
        1.0
    }
}

fn flange_joint_from_skey(skey: &str) -> Option<&'static str> {
    let s = skey.to_ascii_uppercase();
    if s.starts_with("FLWN") {
        Some("weldingNeck")
    } else if s.starts_with("FLSO") {
        Some("slipOnSingle")
    } else if s.starts_with("FLSW") {
        Some("socketWelded")
    } else if s.starts_with("FLLJ") {
        Some("lapJoint")
    } else if s.starts_with("FLSC") || s.starts_with("FLTH") {
        Some("threaded")
    } else {
        None
    }
}

fn branch_type_of(t: &str) -> Option<&'static str> {
    if t == "OLET" {
        Some("weldedOnFitting")
    } else if t == "TEE-SET-ON" || t == "TEE-SET-IN" {
        Some("fabricatedTee")
    } else if matches!(
        t,
        "TEE" | "TEE-RED" | "TEE-REDUCING" | "TEE-SWEEP" | "TEE-BARRED"
    ) {
        Some("weldingTee")
    } else {
        None
    }
}

fn direction_of(values: &[String]) -> Option<Vec3> {
    let word: String = values
        .first()
        .map(|s| {
            s.to_ascii_uppercase()
                .chars()
                .filter(|c| c.is_ascii_alphabetic())
                .collect()
        })
        .unwrap_or_default();
    let named = match word.as_str() {
        "UP" | "U" => Some([0.0, 0.0, 1.0]),
        "DOWN" | "DN" | "D" => Some([0.0, 0.0, -1.0]),
        "NORTH" | "N" => Some([0.0, 1.0, 0.0]),
        "SOUTH" | "S" => Some([0.0, -1.0, 0.0]),
        "EAST" | "E" => Some([1.0, 0.0, 0.0]),
        "WEST" | "W" => Some([-1.0, 0.0, 0.0]),
        _ => None,
    };
    if named.is_some() {
        return named;
    }
    if values.len() >= 3 {
        let x = values[0].parse::<f64>().ok()?;
        let y = values[1].parse::<f64>().ok()?;
        let z = values[2].parse::<f64>().ok()?;
        let v = [x, y, z];
        let n = norm3(v);
        if x.is_finite() && y.is_finite() && z.is_finite() && n > 1e-9 {
            return Some(mul3(v, 1.0 / n));
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Internal graph structures for PCF assembly
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
enum InternalRestraint {
    Anchor,
    Rest { friction: f64 },
    Guide { clearance_m: f64, friction: f64 },
    LineStop { clearance_m: f64, friction: f64 },
    Spring { rate_kn_m: f64 },
    Custom([bool; 6]),
}

impl InternalRestraint {
    fn rank(&self) -> u8 {
        match self {
            InternalRestraint::Spring { .. } => 0,
            InternalRestraint::Rest { .. } => 1,
            InternalRestraint::LineStop { .. } => 2,
            InternalRestraint::Custom(_) => 3,
            InternalRestraint::Guide { .. } => 4,
            InternalRestraint::Anchor => 5,
        }
    }

    fn type_label(&self) -> &'static str {
        match self {
            InternalRestraint::Anchor => "anchor",
            InternalRestraint::Rest { .. } => "rest",
            InternalRestraint::Guide { .. } => "guide",
            InternalRestraint::LineStop { .. } => "lineStop",
            InternalRestraint::Spring { .. } => "spring",
            InternalRestraint::Custom(_) => "custom",
        }
    }

    fn to_support_kind(&self) -> SupportKind {
        match *self {
            InternalRestraint::Anchor => SupportKind::Anchor,
            InternalRestraint::Rest { friction } => SupportKind::Rest { friction },
            InternalRestraint::Guide {
                clearance_m,
                friction,
            } => SupportKind::Guide {
                clearance_m,
                friction,
            },
            InternalRestraint::LineStop {
                clearance_m,
                friction,
            } => SupportKind::LineStop {
                clearance_m,
                friction,
            },
            InternalRestraint::Spring { rate_kn_m } => SupportKind::Spring {
                rate_kn_m,
                cold_load_kn: None,
            },
            InternalRestraint::Custom(dofs) => SupportKind::Flexible {
                k_trans_kn_m: [
                    if dofs[0] { RIGID_STIFFNESS_KN_M } else { 0.0 },
                    if dofs[1] { RIGID_STIFFNESS_KN_M } else { 0.0 },
                    if dofs[2] { RIGID_STIFFNESS_KN_M } else { 0.0 },
                ],
                k_rot_knm_rad: [
                    if dofs[3] { RIGID_STIFFNESS_KN_M } else { 0.0 },
                    if dofs[4] { RIGID_STIFFNESS_KN_M } else { 0.0 },
                    if dofs[5] { RIGID_STIFFNESS_KN_M } else { 0.0 },
                ],
            },
        }
    }
}

fn contains_word(haystack: &str, needle: &str) -> bool {
    haystack
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|w| w == needle)
}

const SPRING_AS_REST: &str = "spring-as-rest";

fn classify_support(
    text: &str,
    direction: Option<Vec3>,
    rate: Option<f64>,
    pipe_axis: Option<Vec3>,
) -> (InternalRestraint, String) {
    let t = text.to_ascii_uppercase();
    if t.contains("ANC") || t.contains("ANCHOR") || contains_word(&t, "FIX") || t.contains("FIXED")
    {
        return (InternalRestraint::Anchor, "anchor".to_string());
    }
    if t.contains("SPR")
        || t.contains("SPRING")
        || t.contains("HGR")
        || t.contains("HANGER")
        || t.contains("VARI")
        || t.contains("CONST")
    {
        return match rate {
            Some(r) => (
                InternalRestraint::Spring { rate_kn_m: r },
                format!("spring {:.4} kN/m", r),
            ),
            None => (
                InternalRestraint::Rest { friction: 0.3 },
                SPRING_AS_REST.to_string(),
            ),
        };
    }
    let along = pipe_axis.and_then(axis_of);
    if t.contains("LINE-STOP") || t.contains("LINESTOP") || t.contains("LINE STOP") || t.contains("AXIAL") {
        let label = match along {
            Some(a) => format!("line stop {}", ["X", "Y", "Z"][a]),
            None => "line stop".to_string(),
        };
        return (
            InternalRestraint::LineStop {
                clearance_m: 0.0,
                friction: 0.0,
            },
            label,
        );
    }
    if t.contains("GUI") || t.contains("GUIDE") || contains_word(&t, "GD") {
        return (
            InternalRestraint::Guide {
                clearance_m: 0.0,
                friction: 0.3,
            },
            "guide".to_string(),
        );
    }
    if let Some(held) = direction.and_then(axis_of) {
        if held == 0 || held == 1 {
            if along == Some(held) {
                return (
                    InternalRestraint::LineStop {
                        clearance_m: 0.0,
                        friction: 0.0,
                    },
                    format!("line stop {}", ["X", "Y", "Z"][held]),
                );
            }
            let mut dofs = [false; 6];
            dofs[held] = true;
            return (
                InternalRestraint::Custom(dofs),
                format!("stop {}", ["X", "Y", "Z"][held]),
            );
        }
    }
    (
        InternalRestraint::Rest { friction: 0.3 },
        "rest".to_string(),
    )
}

fn combine_restraints(
    a: InternalRestraint,
    b: InternalRestraint,
    pipe_axis: Option<Vec3>,
) -> InternalRestraint {
    if a == b {
        return a;
    }
    if let (InternalRestraint::Custom(da), InternalRestraint::Custom(db)) = (&a, &b) {
        let mut merged = [false; 6];
        for i in 0..6 {
            merged[i] = da[i] || db[i];
        }
        return InternalRestraint::Custom(merged);
    }
    // Rest + single transverse directional stop => Guide
    let rest_custom = match (&a, &b) {
        (InternalRestraint::Rest { friction }, InternalRestraint::Custom(dofs))
        | (InternalRestraint::Custom(dofs), InternalRestraint::Rest { friction }) => {
            Some((*friction, *dofs))
        }
        _ => None,
    };
    if let Some((friction, dofs)) = rest_custom {
        let held: Vec<usize> = (0..6).filter(|&i| dofs[i]).collect();
        let along = pipe_axis.and_then(axis_of);
        if held.len() == 1
            && (held[0] == 0 || held[0] == 1)
            && along != Some(held[0])
            && along != Some(2)
        {
            return InternalRestraint::Guide {
                clearance_m: 0.0,
                friction,
            };
        }
        let mut with_z = dofs;
        with_z[2] = true;
        return InternalRestraint::Custom(with_z);
    }
    // Rest + LineStop => LineStop carrying rest friction
    match (&a, &b) {
        (
            InternalRestraint::Rest { friction: fr },
            InternalRestraint::LineStop {
                clearance_m,
                friction: fl,
            },
        )
        | (
            InternalRestraint::LineStop {
                clearance_m,
                friction: fl,
            },
            InternalRestraint::Rest { friction: fr },
        ) => {
            return InternalRestraint::LineStop {
                clearance_m: *clearance_m,
                friction: fr.max(*fl),
            };
        }
        _ => {}
    }
    if b.rank() > a.rank() {
        b
    } else {
        a
    }
}

#[derive(Debug, Clone)]
struct GraphNode {
    at: Vec3,
    bend_radius: Option<f64>,
    bend_ends: Option<[usize; 2]>,
    restraint: Option<InternalRestraint>,
    restraint_kind: Option<String>,
    branch: Option<&'static str>,
}

#[derive(Debug, Clone)]
enum EdgeComponent {
    Pump(Box<pump::Pump>),
    Valve {
        name: String,
        skey: String,
        mass_kg: f64,
    },
    Flange {
        name: String,
        mass_kg: f64,
        line: usize,
    },
    Inline {
        name: String,
        mass_kg: f64,
        line: usize,
        minor_loss_k: f64,
    },
}

impl EdgeComponent {
    fn source_line(&self) -> Option<usize> {
        match self {
            Self::Flange { line, .. } | Self::Inline { line, .. } => Some(*line),
            _ => None,
        }
    }

    fn component(&self) -> Option<InlineComponent> {
        let (kind, mass_kg) = match self {
            Self::Flange { mass_kg, .. } => (InlineKind::Flange, *mass_kg),
            Self::Inline { mass_kg, .. } => (InlineKind::Inline, *mass_kg),
            _ => return None,
        };
        (mass_kg > 0.).then_some(InlineComponent { kind, mass_kg })
    }

    fn name(&self) -> &str {
        match self {
            EdgeComponent::Pump(p) => p.name.as_deref().unwrap_or("PUMP"),
            EdgeComponent::Valve { name, .. }
            | EdgeComponent::Flange { name, .. }
            | EdgeComponent::Inline { name, .. } => name,
        }
    }
}

#[derive(Debug, Clone)]
struct GraphEdge {
    a: usize,
    b: usize,
    size: PipeSize,
    component: Option<EdgeComponent>,
}

#[derive(Debug, Clone)]
struct KeyPoint {
    at: Vec3,
    bore_mm: Option<f64>,
}

struct SupportRead {
    at: Vec3,
    text: String,
    line: usize,
    direction: Option<Vec3>,
    rate: Option<f64>,
}

struct TrunnionRead {
    at: Vec3,
    corner: usize,
    detail: String,
    line: usize,
}

struct OletRead {
    centre: Vec3,
    branch: Option<KeyPoint>,
    record_type: String,
    declared: Declared,
    line: usize,
}

struct TapRead {
    at: Vec3,
    line: usize,
}

struct HeaderItem {
    key: String,
    values: Vec<String>,
    line: usize,
}

fn collect_header_items(pcf: &PcfRaw) -> Vec<HeaderItem> {
    let mut items = Vec::new();
    for r in &pcf.header {
        for a in &r.attributes {
            items.push(HeaderItem {
                key: a.key.clone(),
                values: a.values.clone(),
                line: a.line,
            });
        }
    }
    for r in &pcf.components {
        if r.attributes.is_empty() && !r.values.is_empty() {
            items.push(HeaderItem {
                key: r.record_type.clone(),
                values: r.values.clone(),
                line: r.line,
            });
        }
    }
    items
}

// Some writers prefix both endpoint and component sizes with NPS. Only
// interpret that prefix in full inches, never in sixteenths or millimetres.
fn parse_bore_mm(value: &str, to_mm: f64) -> Option<f64> {
    let token = if to_mm == 25.4 && value.get(..3).is_some_and(|s| s.eq_ignore_ascii_case("NPS")) {
        let size = &value[3..];
        if !size.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
            return None;
        }
        size
    } else {
        value
    };
    let mm = token.parse::<f64>().ok()? * to_mm;
    (mm.is_finite() && mm > 0.0).then_some(mm)
}

fn parse_keypoint(r: &PcfRecord, key: &str, index: usize, to_m: f64, to_mm: f64) -> Option<KeyPoint> {
    let attr = *r.attributes(key).get(index)?;
    if attr.values.len() < 3 {
        return None;
    }
    let x = attr.values[0].parse::<f64>().ok()? * to_m;
    let y = attr.values[1].parse::<f64>().ok()? * to_m;
    let z = attr.values[2].parse::<f64>().ok()? * to_m;
    if !(x.is_finite() && y.is_finite() && z.is_finite()) {
        return None;
    }
    let bore_mm = attr.values.get(3).and_then(|v| parse_bore_mm(v, to_mm));
    Some(KeyPoint {
        at: [x, y, z],
        bore_mm,
    })
}

// Some writers put a single bore on a constant-size component.
// Never override explicit or malformed inline bores, reducers or branches.
fn apply_component_bore(
    r: &PcfRecord,
    start: &mut KeyPoint,
    end: &mut KeyPoint,
    has_centre: bool,
    bore_unit: &str,
    to_mm: f64,
    to_m: f64,
) -> Result<bool, String> {
    let t = r.record_type.as_str();
    if !matches!(t, "PIPE" | "ELBOW" | "BEND" | "VALVE")
        || !r.has_attribute("NOMINAL-BORE")
        || !matches!(r.attributes("END-POINT").as_slice(), [a, b] if a.values.len() == 3 && b.values.len() == 3)
    {
        return Ok(false);
    }
    let size = r.attributes("NOMINAL-BORE");
    let bore = match size.as_slice() {
        [attr] => match attr.values.as_slice() {
            [value] => {
                let token = if to_mm == 25.4 {
                    value.strip_suffix('"').unwrap_or(value)
                } else {
                    value
                };
                parse_bore_mm(token, to_mm)
            }
            [value, unit] if bore_unit == "MM" && unit.eq_ignore_ascii_case("MM") => {
                parse_bore_mm(value, to_mm)
            }
            [value, unit] if to_mm == 25.4 && matches!(unit.to_ascii_uppercase().as_str(), "IN" | "INCH") => {
                parse_bore_mm(value, to_mm)
            }
            _ => None,
        },
        _ => None,
    }
    .ok_or_else(|| format!("Invalid or ambiguous NOMINAL-BORE on {t} at line {}", r.line))?;
    if matches!(t, "ELBOW" | "BEND") && !has_centre {
        let mut reason = format!("{t} at line {} needs a CENTRE-POINT", r.line);
        if let Some(radius) = r.attribute("RADIUS")
            .and_then(|attr| attr.values.first()?.parse::<f64>().ok())
            .map(|v| v * to_m)
            .filter(|v| v.is_finite() && *v > 0.0)
        {
            let chord = norm3(sub3(start.at, end.at));
            if chord > 2.0 * radius + SAME_POINT_M {
                reason.push_str(&format!(
                    ". Endpoint distance {chord:.6} m exceeds twice the declared radius {radius:.6} m in coordinate units"
                ));
            }
        }
        return Err(reason);
    }
    start.bore_mm = Some(bore);
    end.bore_mm = Some(bore);
    Ok(true)
}

/// Recover the true elbow tangent intersection corner when an exporter writes two non-corner
/// `CENTRE-POINT`s alongside an `ANGLE` attribute.
fn elbow_corner(r: &PcfRecord, e1: Vec3, e2: Vec3, cp: Vec3, to_m: f64, to_mm: f64) -> (Vec3, bool) {
    let l1 = norm3(sub3(e1, cp));
    let l2 = norm3(sub3(e2, cp));
    if (l1 - l2).abs() <= 0.01 * l1.max(l2) {
        return (cp, false);
    }
    let raw_angle = r
        .attribute("ANGLE")
        .and_then(|a| a.values.first())
        .and_then(|v| v.parse::<f64>().ok())
        .unwrap_or(0.0);
    if !(raw_angle > 0.0) {
        return (cp, false);
    }
    let deg = if raw_angle > 360.0 {
        raw_angle / 100.0
    } else {
        raw_angle
    };
    let deflection = deg.to_radians();
    if !(deflection > 0.0 && deflection < std::f64::consts::PI) {
        return (cp, false);
    }
    let mut written = vec![cp];
    for k in 1..=3 {
        if let Some(p) = parse_keypoint(r, "CENTRE-POINT", k, to_m, to_mm) {
            written.push(p.at);
        }
    }
    let sum = written
        .iter()
        .fold([0.0, 0.0, 0.0], |acc, &p| add3(acc, p));
    let side = mul3(sum, 1.0 / written.len() as f64);
    let mid = mul3(add3(e1, e2), 0.5);
    let chord = sub3(e2, e1);
    let c = norm3(chord);
    if c < 1e-12 {
        return (cp, false);
    }
    let to_side = sub3(side, mid);
    let across = sub3(to_side, mul3(chord, dot3(to_side, chord) / (c * c)));
    let across_n = norm3(across);
    if !(across_n > 0.0) {
        return (cp, false);
    }
    let d = (c / 2.0) / ((std::f64::consts::PI - deflection) / 2.0).tan();
    (add3(mid, mul3(across, d / across_n)), true)
}

// ---------------------------------------------------------------------------
// Public PCF importer
// ---------------------------------------------------------------------------

/// Parse a PCF (Piping Component File) string and convert it into a validated [`PipingNetwork`].
pub fn import_pcf(input: &str) -> Result<ImportResult, String> {
    let pcf = parse_pcf_raw(input);
    let mut warnings: Vec<ImportWarning> = Vec::new();

    let (co_unit, to_m) = unit_header(&pcf, "UNITS-CO-ORDS", coord_scale_to_m)?
        .unwrap_or_else(|| ("MM".into(), 1e-3));
    let (bore_unit, to_mm) = unit_header(&pcf, "UNITS-BORE", bore_scale_to_mm)?
        .unwrap_or_else(|| ("MM".into(), 1.));
    let weight = unit_header(&pcf, "UNITS-WEIGHT", weight_scale_to_kg)?;
    let to_kg = weight.as_ref().map(|(_, factor)| *factor);
    let weight_unit = weight.as_ref().map_or("unspecified", |(unit, _)| unit.as_str());
    let missing_units: Vec<&str> = ["UNITS-CO-ORDS", "UNITS-BORE"]
        .into_iter()
        .filter(|key| pcf.header_value(key).is_none())
        .collect();
    if !missing_units.is_empty() {
        warnings.push(ImportWarning::new(
            "pcfAssumedUnits",
            format!(
                "{} missing. Read as millimetres. Check pipe sizes and lengths against the drawing.",
                missing_units.join(" and ")
            ),
            None,
        ));
    }
    let bore_is_inches = to_mm != 1.0;
    let imperial = to_m == 0.0254 || bore_is_inches;

    let source_units = format!("{} / {} / {}", co_unit, bore_unit, weight_unit);

    let pipeline_references: Vec<String> = pcf
        .header
        .iter()
        .filter(|r| r.record_type == "PIPELINE-REFERENCE")
        .map(|r| r.values.join(" ").trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    // Header operating metadata (temperature, pressure, insulation).
    let header_items = collect_header_items(&pcf);
    let find_numeric_item = |keys: &[&str]| -> Option<(&HeaderItem, f64)> {
        for &k in keys {
            if let Some(hit) = header_items.iter().find(|item| {
                item.key == k
                    && item
                        .values
                        .first()
                        .and_then(|v| v.parse::<f64>().ok())
                        .is_some_and(f64::is_finite)
            }) {
                let val = hit.values[0].parse::<f64>().unwrap();
                return Some((hit, val));
            }
        }
        None
    };

    let design_temp_c: Option<f64> = if let Some((hit, val)) = find_numeric_item(TEMPERATURE_KEYS) {
        let token = hit
            .values
            .get(1)
            .map(|s| clean_unit_token(s))
            .unwrap_or_default();
        let fallback = if imperial { "F" } else { "C" };
        let temp = convert_temperature_to_c(val, &token)
            .or_else(|| convert_temperature_to_c(val, fallback));
        if let Some(t) = temp {
            warnings.push(ImportWarning::new(
                "readTemperature",
                format!(
                    "{} {} {} = {:.1} C",
                    hit.key,
                    hit.values[0],
                    if convert_temperature_to_c(val, &token).is_some() {
                        token
                    } else {
                        format!("[{}]", fallback)
                    },
                    t
                ),
                Some(hit.line),
            ));
        }
        temp
    } else {
        None
    };

    let design_pressure_pa: Option<f64> = if let Some((hit, val)) = find_numeric_item(PRESSURE_KEYS)
    {
        let token = hit
            .values
            .get(1)
            .map(|s| clean_unit_token(s))
            .unwrap_or_default();
        let fallback = if imperial { "PSI" } else { "BAR" };
        let given = pressure_scale_to_pa(&token);
        let scale = given.or_else(|| pressure_scale_to_pa(fallback)).unwrap_or(100_000.0);
        let pa = (val * scale).max(0.0);
        warnings.push(ImportWarning::new(
            "readPressure",
            format!(
                "{} {} {} = {:.1} kPa",
                hit.key,
                hit.values[0],
                if given.is_some() {
                    token
                } else {
                    format!("[{}]", fallback)
                },
                pa / 1_000.0
            ),
            Some(hit.line),
        ));
        Some(pa)
    } else {
        None
    };

    let insulation_thickness_m: f64 = if let Some((hit, val)) = find_numeric_item(INSULATION_KEYS) {
        if val > 0.0 {
            let token = hit
                .values
                .get(1)
                .map(|s| clean_unit_token(s))
                .unwrap_or_default();
            let fallback = if imperial { "INCH" } else { "MM" };
            let given = length_scale_to_m(&token);
            let scale = given.or_else(|| length_scale_to_m(fallback)).unwrap_or(1e-3);
            let thk = val * scale;
            warnings.push(ImportWarning::new(
                "readInsulation",
                format!(
                    "{} {} {} = {:.3} m, {:.0} kg/m^3",
                    hit.key,
                    hit.values[0],
                    if given.is_some() {
                        token
                    } else {
                        format!("[{}]", fallback)
                    },
                    thk,
                    DEFAULT_INSULATION_DENSITY
                ),
                Some(hit.line),
            ));
            thk
        } else {
            0.0
        }
    } else {
        if let Some(spec) = header_items.iter().find(|a| a.key == "INSULATION-SPEC") {
            warnings.push(ImportWarning::new(
                "insulationSpec",
                format!(
                    "INSULATION-SPEC '{}' specified without thickness",
                    spec.values.join(" ")
                ),
                Some(spec.line),
            ));
        }
        0.0
    };
    let insulation_density = if insulation_thickness_m > 0.0 {
        DEFAULT_INSULATION_DENSITY
    } else {
        0.0
    };

    // Graph building state
    let mut nodes: Vec<GraphNode> = Vec::new();
    let mut edges: Vec<GraphEdge> = Vec::new();
    let mut alias: HashMap<usize, usize> = HashMap::new();

    let live = |mut k: usize, alias: &HashMap<usize, usize>| -> usize {
        while let Some(&next) = alias.get(&k) {
            if next == k {
                break;
            }
            k = next;
        }
        k
    };

    let point = |at: Vec3, nodes: &mut Vec<GraphNode>, alias: &HashMap<usize, usize>| -> usize {
        if let Some(idx) = nodes
            .iter()
            .position(|n| norm3(sub3(n.at, at)) < SAME_POINT_M)
        {
            return live(idx, alias);
        }
        nodes.push(GraphNode {
            at,
            bend_radius: None,
            bend_ends: None,
            restraint: None,
            restraint_kind: None,
            branch: None,
        });
        nodes.len() - 1
    };

    let walls = WallReader::new(&pcf, bore_is_inches);
    let mut schedules = Schedules::default();
    let mut bores_reported: HashSet<(usize, u32)> = HashSet::new();
    let mut resolve_size = |bore_mm: Option<f64>,
                            declared: &Declared,
                            line: usize,
                            warnings: &mut Vec<ImportWarning>|
     -> Option<PipeSize> {
        let Some(mm) = bore_mm else {
            // Several legs of one fitting may share the missing bore.
            if !warnings.last().is_some_and(|w| w.code == "pcfMissingBore" && w.line == Some(line)) {
                warnings.push(ImportWarning::new(
                    "pcfMissingBore",
                    "Missing or invalid nominal bore. Segments without a usable bore were omitted.",
                    Some(line),
                ));
            }
            return None;
        };
        let (dn, found) = if bore_is_inches {
            dn_from_bore_inches(mm / 25.4)
        } else {
            dn_from_bore_mm(mm)
        };
        let source = if bore_is_inches {
            format!("Nominal bore {} in", round_bore(mm / 25.4))
        } else {
            format!("Nominal bore {} mm", round_bore(mm))
        };
        let message = match found {
            BoreMatch::Nominal => None,
            BoreMatch::OutsideDiameter => Some(format!(
                "{source} is not a nominal size. It is the outside diameter of DN {dn}, which was used"
            )),
            BoreMatch::Ambiguous(other) => Some(format!(
                "{source} read as DN {dn}. It also matches the outside diameter of DN {other}. Check the line specification."
            )),
            BoreMatch::Nearest => {
                Some(format!("{source} mapped to nearest standard DN {dn}"))
            }
        };
        if let Some(message) = message {
            // The legs of one fitting repeat its bore.
            if bores_reported.insert((line, dn)) {
                warnings.push(ImportWarning::new("approximatedBore", message, Some(line)));
            }
        }
        Some(schedules.assign(declared, dn, line, warnings))
    };

    let add_edge = |a: Vec3,
                        b: Vec3,
                        size: Option<PipeSize>,
                        component: Option<EdgeComponent>,
                        nodes: &mut Vec<GraphNode>,
                        edges: &mut Vec<GraphEdge>,
                        alias: &HashMap<usize, usize>| {
        let ia = point(a, nodes, alias);
        let ib = point(b, nodes, alias);
        if ia != ib {
            if let Some(size) = size {
                edges.push(GraphEdge {
                    a: ia,
                    b: ib,
                    size,
                    component,
                });
            }
        }
    };

    let mut supports: Vec<SupportRead> = Vec::new();
    let mut trunnions: Vec<TrunnionRead> = Vec::new();
    let mut gaskets: Vec<[Vec3; 2]> = Vec::new();
    let mut taps: Vec<TapRead> = Vec::new();
    let mut olets: Vec<OletRead> = Vec::new();
    let mut skipped: BTreeMap<String, usize> = BTreeMap::new();
    let mut joint_skeys: HashSet<String> = HashSet::new();
    let mut reducer_count = 0usize;
    let mut recognized_components = 0usize;
    let mut pump_records = 0usize;
    let mut weighted_arms = 0usize;

    for r in &pcf.components {
        let t = r.record_type.as_str();
        let mut e1 = parse_keypoint(r, "END-POINT", 0, to_m, to_mm);
        let mut e2 = parse_keypoint(r, "END-POINT", 1, to_m, to_mm);
        let cp = parse_keypoint(r, "CENTRE-POINT", 0, to_m, to_mm);
        let declared = walls.declared(r);

        if let (Some(start), Some(end)) = (&mut e1, &mut e2) {
            if apply_component_bore(r, start, end, cp.is_some(), &bore_unit, to_mm, to_m)? {
                warnings.push(ImportWarning::new(
                    "pcfComponentBore",
                    format!("Used component NOMINAL-BORE for both {t} endpoints"),
                    Some(r.line),
                ));
            }
        }

        if matches!(t, "EXPANSION-JOINT" | "BELLOWS" | "EXPANSION-BELLOWS") {
            let ends = e1.as_ref().zip(e2.as_ref()).filter(|(a, b)| {
                r.attributes("END-POINT").len() == 2 && norm3(sub3(a.at, b.at)) >= SAME_POINT_M
            });
            let representation = if let Some((a, b)) = ends {
                let dn = resolve_size(a.bore_mm.or(b.bore_mm), &declared, r.line, &mut warnings);
                let component = EdgeComponent::Inline {
                    line: r.line,
                    name: t.into(),
                    mass_kg: 0.,
                    minor_loss_k: 0.0,
                };
                add_edge(
                    a.at,
                    b.at,
                    dn,
                    Some(component),
                    &mut nodes,
                    &mut edges,
                    &alias,
                );
                recognized_components += 1;
                "approximated by straight pipe with no added loss"
            } else {
                *skipped.entry(t.to_string()).or_insert(0) += 1;
                "skipped due to missing, ambiguous or coincident ends"
            };
            warnings.push(ImportWarning::new("pcfExpansionJointLoss",
                format!("{t} {representation}. Joint stiffness and pressure thrust are absent from analysis and re-export."),
                Some(r.line)));
            continue;
        }

        if pump::marked(r)
            || r.skey().is_some_and(|s| s.eq_ignore_ascii_case("PUMP"))
            || t == "PUMP"
        {
            if let (Some(a), Some(b)) = (&e1, &e2) {
                if let Some((dn, pump)) = pump::decode(r, a, b) {
                    recognized_components += 1;
                    pump_records += 1;
                    let component = Some(EdgeComponent::Pump(Box::new(pump)));
                    add_edge(a.at, b.at, Some(PipeSize::assumed(dn)), component, &mut nodes, &mut edges, &alias);
                    continue;
                }
            }
            warnings.push(ImportWarning::new(
                "pcfPumpUnavailable",
                "Missing, unsupported or inconsistent Stabileo pump data. No hydraulic pump inferred. Check any inline pipe approximation and restore the curve and direction before analysis.",
                Some(r.line),
            ));
        }

        if t == "SUPPORT" {
            recognized_components += 1;
            if let Some(at) = parse_keypoint(r, "CO-ORDS", 0, to_m, to_mm) {
                let text = ["NAME", "SUPPORT-NAME", "SKEY", "ITEM-DESCRIPTION", "SUPPORT-TYPE"]
                    .iter()
                    .filter_map(|k| r.attribute(k).map(|a| a.values.join(" ")))
                    .collect::<Vec<_>>()
                    .join(" ");
                let dir = r
                    .attribute("SUPPORT-DIRECTION")
                    .or_else(|| r.attribute("DIRECTION"))
                    .and_then(|a| direction_of(&a.values));
                let rate = RATE_KEYS.iter().find_map(|k| {
                    let a = r.attribute(k)?;
                    let v = a.values.first()?.parse::<f64>().ok()?;
                    if !v.is_finite() || v <= 0.0 {
                        return None;
                    }
                    let token = a
                        .values
                        .get(1)
                        .map(|s| clean_unit_token(s))
                        .unwrap_or_default();
                    Some(v * spring_rate_scale_to_kn_m(&token))
                });
                supports.push(SupportRead {
                    at: at.at,
                    text: text.trim().to_string(),
                    line: r.line,
                    direction: dir,
                    rate,
                });
            } else {
                warnings.push(ImportWarning::new(
                    "pcfComponentOmitted",
                    "SUPPORT omitted because CO-ORDS is missing or invalid.",
                    Some(r.line),
                ));
            }
            continue;
        }

        if t == "GASKET" {
            if let (Some(p1), Some(p2)) = (&e1, &e2) {
                gaskets.push([p1.at, p2.at]);
            }
            continue;
        }

        if t.starts_with("PIPE")
            || t.starts_with("REDUCER")
            || t.starts_with("FLANGE")
            || t.starts_with("TAP-CONNECTION")
        {
            for k in 0..r.attributes("CO-ORDS").len() {
                if let Some(tap) = parse_keypoint(r, "CO-ORDS", k, to_m, to_mm) {
                    let near_e1 = e1
                        .as_ref()
                        .is_some_and(|e| norm3(sub3(e.at, tap.at)) < SAME_POINT_M);
                    let near_e2 = e2
                        .as_ref()
                        .is_some_and(|e| norm3(sub3(e.at, tap.at)) < SAME_POINT_M);
                    if !near_e1 && !near_e2 {
                        taps.push(TapRead {
                            at: tap.at,
                            line: r.line,
                        });
                    }
                }
            }
        }
        if t == "TAP-CONNECTION" {
            continue;
        }
        if is_skip_quietly(t) || is_header_item_key(t) || is_user_attribute(t) {
            continue;
        }

        if t == "CAP" {
            // End-cap recognized cleanly; we do not emit a dead-end zero-flow stub so
            // any drain olet on the cap projects cleanly onto the pipe end.
            recognized_components += 1;
            continue;
        }

        if matches!(t, "PIPE" | "PIPE-FIXED" | "COUPLING" | "UNION" | "ELBOLET") {
            recognized_components += 1;
            if let (Some(p1), Some(p2)) = (&e1, &e2) {
                let d = resolve_size(p1.bore_mm.or(p2.bore_mm), &declared, r.line, &mut warnings);
                add_edge(p1.at, p2.at, d, None, &mut nodes, &mut edges, &alias);
            } else {
                warnings.push(ImportWarning::new(
                    "pcfComponentOmitted",
                    format!("{t} omitted because two valid END-POINT records are required."),
                    Some(r.line),
                ));
            }
            continue;
        }

        if matches!(t, "ELBOW" | "BEND" | "ELBOW-REDUCING" | "ELBOW-TEED") {
            recognized_components += 1;
            if let (Some(p1), Some(p2), Some(pc)) = (&e1, &e2, &cp) {
                let (corner, adjusted) = elbow_corner(r, p1.at, p2.at, pc.at, to_m, to_mm);
                if adjusted {
                    warnings.push(ImportWarning::new(
                        "elbowCorner",
                        format!(
                            "Reconstructed elbow corner from ANGLE for {} {}",
                            t,
                            r.skey().unwrap_or("")
                        )
                        .trim()
                        .to_string(),
                        Some(r.line),
                    ));
                }
                let c = point(corner, &mut nodes, &alias);
                let u1 = sub3(p1.at, corner);
                let u2 = sub3(p2.at, corner);
                let denom = norm3(u1) * norm3(u2);
                if denom > 1e-12 {
                    let cos_t = (dot3(u1, u2) / denom).clamp(-1.0, 1.0);
                    let theta = cos_t.acos();
                    let deflection = std::f64::consts::PI - theta;
                    if deflection > 1e-3 {
                        nodes[c].bend_radius = Some(norm3(u1) / (deflection / 2.0).tan());
                    }
                }
                let d1 = resolve_size(p1.bore_mm, &declared, r.line, &mut warnings);
                let d2 = resolve_size(p2.bore_mm.or(p1.bore_mm), &declared, r.line, &mut warnings);
                add_edge(p1.at, corner, d1, None, &mut nodes, &mut edges, &alias);
                add_edge(corner, p2.at, d2, None, &mut nodes, &mut edges, &alias);
                let end1 = point(p1.at, &mut nodes, &alias);
                let end2 = point(p2.at, &mut nodes, &alias);
                nodes[c].bend_ends = Some([end1, end2]);

                if t == "ELBOW-TEED" {
                    if let Some(side) = parse_keypoint(r, "BRANCH1-POINT", 0, to_m, to_mm) {
                        gaskets.push([corner, side.at]);
                        nodes[c].bend_radius = None;
                        warnings.push(ImportWarning::new(
                            "branchOnElbow",
                            format!("{} {} converted to tee corner", t, r.skey().unwrap_or(""))
                                .trim()
                                .to_string(),
                            Some(r.line),
                        ));
                        continue;
                    }
                }
                if let Some(leg) = parse_keypoint(r, "CO-ORDS", 0, to_m, to_mm) {
                    trunnions.push(TrunnionRead {
                        at: leg.at,
                        corner: c,
                        detail: format!("{} {}", t, r.skey().unwrap_or(""))
                            .trim()
                            .to_string(),
                        line: r.line,
                    });
                }
            } else {
                let missing = if cp.is_none() { "CENTRE-POINT" } else { "END-POINT" };
                warnings.push(ImportWarning::new(
                    "pcfComponentOmitted",
                    format!("{t} omitted because a required {missing} is missing or invalid."),
                    Some(r.line),
                ));
            }
            continue;
        }

        let is_tee = t == "TEE" || t == "CROSS" || t.starts_with("TEE-");
        if let (true, Some(p1), Some(p2), Some(pc)) = (is_tee, &e1, &e2, &cp) {
            recognized_components += 1;
            let d1 = resolve_size(p1.bore_mm, &declared, r.line, &mut warnings);
            let d2 = resolve_size(p2.bore_mm.or(p1.bore_mm), &declared, r.line, &mut warnings);
            add_edge(p1.at, pc.at, d1, None, &mut nodes, &mut edges, &alias);
            add_edge(pc.at, p2.at, d2, None, &mut nodes, &mut edges, &alias);
            for key in ["BRANCH1-POINT", "BRANCH2-POINT"] {
                if let Some(bp) = parse_keypoint(r, key, 0, to_m, to_mm) {
                    let db = resolve_size(bp.bore_mm.or(p1.bore_mm), &declared, r.line, &mut warnings);
                    add_edge(pc.at, bp.at, db, None, &mut nodes, &mut edges, &alias);
                }
            }
            if t != "CROSS" {
                let c = point(pc.at, &mut nodes, &alias);
                let bt = branch_type_of(t);
                nodes[c].branch = bt;
            }
            continue;
        }

        if let (true, Some(pc)) = (t == "OLET" || t.starts_with("TEE-SET-ON"), &cp) {
            recognized_components += 1;
            olets.push(OletRead {
                centre: pc.at,
                branch: parse_keypoint(r, "BRANCH1-POINT", 0, to_m, to_mm),
                record_type: t.to_string(),
                declared,
                line: r.line,
            });
            continue;
        }

        if t.starts_with("REDUCER") {
            recognized_components += 1;
            if let (Some(p1), Some(p2)) = (&e1, &e2) {
                reducer_count += 1;
                let mid = mul3(add3(p1.at, p2.at), 0.5);
                let d1 = resolve_size(p1.bore_mm, &declared, r.line, &mut warnings);
                let d2 = resolve_size(p2.bore_mm.or(p1.bore_mm), &declared, r.line, &mut warnings);
                add_edge(p1.at, mid, d1, None, &mut nodes, &mut edges, &alias);
                add_edge(mid, p2.at, d2, None, &mut nodes, &mut edges, &alias);
            }
            continue;
        }

        let e3 = parse_keypoint(r, "END-POINT", 2, to_m, to_mm);
        let is_component = is_valve_type(t) || is_inline_type(t);
        if let (true, Some(p1), Some(p2), Some(p3), Some(pc)) = (is_component, &e1, &e2, &e3, &cp) {
            recognized_components += 1;
            let skey = r.skey().unwrap_or(t).to_string();
            let kg = component_kg(r, to_kg, &mut warnings)?;
            let arm_kg = kg / 3.0;
            if !is_valve_type(t) && kg > 0. { weighted_arms += 3; }
            for end in [p1, p2, p3] {
                let d = resolve_size(end.bore_mm, &declared, r.line, &mut warnings);
                let name = format!("{} DN {}", skey, d.as_ref().map_or(0, |s| s.dn));
                let comp = if is_valve_type(t) {
                    EdgeComponent::Valve {
                        name,
                        skey: skey.clone(),
                        mass_kg: arm_kg,
                    }
                } else {
                    EdgeComponent::Inline {
                        line: r.line,
                        name,
                        mass_kg: arm_kg,
                        minor_loss_k: 1.,
                    }
                };
                add_edge(pc.at, end.at, d, Some(comp), &mut nodes, &mut edges, &alias);
            }
            continue;
        }

        if let (true, Some(p1), Some(p2)) = (is_component || is_flange_type(t), &e1, &e2) {
            recognized_components += 1;
            let skey = r.skey().unwrap_or(t).to_string();
            let kg = component_kg(r, to_kg, &mut warnings)?;
            let span = norm3(sub3(p1.at, p2.at));
            if span < SAME_POINT_M {
                if !is_valve_type(t) && kg > 0. { weighted_arms += 1; }
                *skipped.entry(t.to_string()).or_insert(0) += 1;
                continue;
            }
            if is_flange_type(t) && flange_joint_from_skey(&skey).is_some() {
                joint_skeys.insert(skey.to_ascii_uppercase());
            }
            let off_line = cp
                .as_ref()
                .map(|c| norm3(cross3(sub3(c.at, p1.at), sub3(p2.at, p1.at))) / span)
                .unwrap_or(0.0);
            if let (Some(pc), true) = (&cp, off_line > SAME_POINT_M) {
                warnings.push(ImportWarning::new(
                    "angleValve",
                    format!("Angle component {} {} split through CENTRE-POINT", t, skey),
                    Some(r.line),
                ));
                let leg_kg = kg / 2.0;
                if !is_valve_type(t) && kg > 0. { weighted_arms += 2; }
                for end in [&p1, &p2] {
                    let d = resolve_size(end.bore_mm.or(p1.bore_mm), &declared, r.line, &mut warnings);
                    let name = format!("{} DN {}", skey, d.as_ref().map_or(0, |s| s.dn));
                    let comp = if is_valve_type(t) {
                        EdgeComponent::Valve {
                            name,
                            skey: skey.clone(),
                            mass_kg: leg_kg,
                        }
                    } else if is_flange_type(t) {
                        EdgeComponent::Flange { name, line: r.line, mass_kg: leg_kg }
                    } else {
                        EdgeComponent::Inline {
                            line: r.line,
                            name,
                            mass_kg: leg_kg,
                            minor_loss_k: 1.,
                        }
                    };
                    add_edge(pc.at, end.at, d, Some(comp), &mut nodes, &mut edges, &alias);
                }
                continue;
            }

            let d = resolve_size(p1.bore_mm.or(p2.bore_mm), &declared, r.line, &mut warnings);
            let name = format!("{} DN {}", skey, d.as_ref().map_or(0, |s| s.dn));
            if !is_valve_type(t) && kg > 0. { weighted_arms += 1; }
            let comp = if is_valve_type(t) {
                EdgeComponent::Valve {
                    name,
                    skey,
                    mass_kg: kg,
                }
            } else if is_flange_type(t) {
                EdgeComponent::Flange { name, line: r.line, mass_kg: kg }
            } else {
                EdgeComponent::Inline {
                    line: r.line,
                    name,
                    mass_kg: kg,
                    minor_loss_k: 1.,
                }
            };
            add_edge(p1.at, p2.at, d, Some(comp), &mut nodes, &mut edges, &alias);
            continue;
        }

        *skipped.entry(t.to_string()).or_insert(0) += 1;
    }

    // 1. Close gaskets (alias second end onto first end).
    for [g1, g2] in gaskets {
        let a = point(g1, &mut nodes, &alias);
        let b = point(g2, &mut nodes, &alias);
        if a == b {
            continue;
        }
        alias.insert(b, a);
        for e in &mut edges {
            if e.a == b {
                e.a = a;
            }
            if e.b == b {
                e.b = a;
            }
        }
        if nodes[a].bend_radius.is_none() {
            nodes[a].bend_radius = nodes[b].bend_radius;
        }
        if nodes[a].branch.is_none() {
            nodes[a].branch = nodes[b].branch;
        }
    }

    // 2. Deduplicate repeated edges (e.g. pipeline exported twice).
    let mut seen_edges: HashMap<(usize, usize, u32, Option<String>), usize> = HashMap::new();
    let mut kept: Vec<GraphEdge> = Vec::with_capacity(edges.len());
    let mut repeated = 0usize;
    let mut other_walls: BTreeSet<String> = BTreeSet::new();
    for e in edges {
        if e.a == e.b {
            continue;
        }
        // Two explicitly defined pumps may operate in parallel on the same nodes.
        if matches!(e.component, Some(EdgeComponent::Pump(_))) {
            kept.push(e);
            continue;
        }
        let key = (
            e.a.min(e.b),
            e.a.max(e.b),
            e.size.dn,
            e.component.as_ref().map(|c| c.name().to_string()),
        );
        let Some(&first) = seen_edges.get(&key) else {
            seen_edges.insert(key, kept.len());
            kept.push(e);
            continue;
        };
        if e.component.as_ref().and_then(EdgeComponent::component)
            != kept[first].component.as_ref().and_then(EdgeComponent::component)
        {
            return Err("Duplicate PCF components disagree on dry mass or component type".into());
        }
        repeated += 1;
        let size = &mut kept[first].size;
        if e.size.declared && !size.declared {
            *size = e.size;
        } else if e.size.declared && size.schedule != e.size.schedule {
            other_walls.insert(format!(
                "DN {} Sch {} kept over Sch {}",
                size.dn, size.schedule, e.size.schedule
            ));
        }
    }
    let mut edges = kept;
    if !other_walls.is_empty() {
        warnings.push(ImportWarning::new(
            "pcfScheduleUnresolved",
            format!("Duplicate components declare different walls: {}", other_walls.into_iter().collect::<Vec<_>>().join("; ")),
            None,
        ));
    }
    if repeated > 0 {
        warnings.push(ImportWarning::new(
            "duplicate",
            format!("Removed {} duplicate component edge(s)", repeated),
            None,
        ));
    }

    // 3. Re-attach elbow trunnions onto the elbow corner.
    let mut detached: HashSet<usize> = HashSet::new();
    for tr in trunnions {
        let Some(k) = nodes
            .iter()
            .position(|n| norm3(sub3(n.at, tr.at)) < SAME_POINT_M)
        else {
            continue;
        };
        if k == tr.corner {
            continue;
        }
        let has_legs = edges
            .iter()
            .any(|e| (e.a == k || e.b == k) && !(e.a == tr.corner || e.b == tr.corner));
        let has_on_elbow = edges
            .iter()
            .any(|e| (e.a == k || e.b == k) && (e.a == tr.corner || e.b == tr.corner));
        if !has_legs || has_on_elbow {
            continue;
        }
        for e in &mut edges {
            if (e.a == k || e.b == k) && !(e.a == tr.corner || e.b == tr.corner) {
                if e.a == k {
                    e.a = tr.corner;
                } else {
                    e.b = tr.corner;
                }
            }
        }
        nodes[tr.corner].bend_radius = None;
        detached.insert(k);
        warnings.push(ImportWarning::new(
            "trunnionOnElbow",
            format!(
                "Attached trunnion leg at elbow corner ({})",
                tr.detail
            ),
            Some(tr.line),
        ));
    }

    // Helpers for cutting runs and projecting olets/taps onto the header axis.
    let on_run = |at: Vec3, nodes: &[GraphNode], edges: &[GraphEdge]| -> Option<usize> {
        for (k, e) in edges.iter().enumerate() {
            if e.component.is_some() {
                continue;
            }
            let a = nodes[e.a].at;
            let b = nodes[e.b].at;
            let ab = sub3(b, a);
            let ab2 = dot3(ab, ab);
            if ab2 < 1e-12 {
                continue;
            }
            let s = dot3(sub3(at, a), ab) / ab2;
            if s > 1e-6
                && s < 1.0 - 1e-6
                && norm3(sub3(add3(a, mul3(ab, s)), at)) < SAME_POINT_M
                && norm3(sub3(at, a)) >= SAME_POINT_M
                && norm3(sub3(at, b)) >= SAME_POINT_M
            {
                return Some(k);
            }
        }
        None
    };

    let axis_under =
        |centre: Vec3, out: Vec3, nodes: &[GraphNode], edges: &[GraphEdge]| -> Option<Vec3> {
            let out_n = norm3(out);
            if out_n < 1e-12 {
                return None;
            }
            let u = mul3(out, 1.0 / out_n);
            let across = |v: Vec3| sub3(v, mul3(u, dot3(v, u)));
            let mut best: Option<Vec3> = None;
            let mut gap = HEADER_REACH_M;
            for e in edges {
                let a = nodes[e.a].at;
                let b = nodes[e.b].at;
                let ab_across = across(sub3(b, a));
                let ab2 = dot3(ab_across, ab_across);
                let s = if ab2 < 1e-12 {
                    if dot3(sub3(centre, a), u) < dot3(sub3(centre, b), u) {
                        0.0
                    } else {
                        1.0
                    }
                } else {
                    (-dot3(across(sub3(a, centre)), ab_across) / ab2).clamp(0.0, 1.0)
                };
                let foot = add3(a, mul3(sub3(b, a), s));
                let d = dot3(sub3(centre, foot), u);
                if !(d > 0.0 && d < gap && norm3(across(sub3(foot, centre))) < 2.0 * SAME_POINT_M) {
                    continue;
                }
                gap = d;
                best = Some(if e.component.is_none() {
                    foot
                } else if norm3(sub3(foot, a)) <= norm3(sub3(foot, b)) {
                    a
                } else {
                    b
                });
            }
            best
        };

    let cut_at = |at: Vec3,
                  nodes: &mut Vec<GraphNode>,
                  edges: &mut Vec<GraphEdge>,
                  alias: &HashMap<usize, usize>|
     -> usize {
        let hit = on_run(at, nodes, edges);
        let id = point(at, nodes, alias);
        if let Some(k) = hit {
            let e = edges[k].clone();
            if e.a != id && e.b != id {
                edges[k].b = id;
                edges.insert(
                    k + 1,
                    GraphEdge {
                        a: id,
                        b: e.b,
                        size: e.size,
                        component: e.component,
                    },
                );
            }
        }
        id
    };

    // 4. Attach olets and set-on tees.
    for o in olets {
        let at = if let Some(ref br) = o.branch {
            let already_on_node = nodes
                .iter()
                .enumerate()
                .any(|(k, n)| !alias.contains_key(&k) && norm3(sub3(n.at, o.centre)) < SAME_POINT_M);
            if already_on_node || on_run(o.centre, &nodes, &edges).is_some() {
                o.centre
            } else {
                axis_under(o.centre, sub3(br.at, o.centre), &nodes, &edges).unwrap_or(o.centre)
            }
        } else {
            o.centre
        };
        if let Some(ref br) = o.branch {
            let d = resolve_size(br.bore_mm, &o.declared, o.line, &mut warnings);
            add_edge(at, br.at, d, None, &mut nodes, &mut edges, &alias);
        } else {
            warnings.push(ImportWarning::new(
                "pcfBranchOmitted",
                format!("{} has no valid BRANCH1-POINT. No branch pipe was added for this record.", o.record_type),
                Some(o.line),
            ));
        }
        let id = point(at, &mut nodes, &alias);
        nodes[id].branch = branch_type_of(&o.record_type);
    }

    // 5. Connect tap stubs back to header axis.
    for tap in taps {
        let k = nodes
            .iter()
            .enumerate()
            .position(|(i, n)| !alias.contains_key(&i) && norm3(sub3(n.at, tap.at)) < SAME_POINT_M);
        let Some(k) = k else {
            continue;
        };
        let touching: Vec<usize> = edges
            .iter()
            .enumerate()
            .filter(|(_, e)| e.a == k || e.b == k)
            .map(|(i, _)| i)
            .collect();
        if touching.len() != 1 {
            continue;
        }
        let stub = edges[touching[0]].clone();
        let other = if stub.a == k { stub.b } else { stub.a };
        let out = sub3(nodes[other].at, tap.at);
        if let Some(foot) = axis_under(tap.at, out, &nodes, &edges) {
            add_edge(
                foot,
                tap.at,
                Some(stub.size),
                None,
                &mut nodes,
                &mut edges,
                &alias,
            );
            let _ = tap.line;
        }
    }

    // 6. Split runs where isolated nodes or endpoints sit inside another run.
    let node_count_snap = nodes.len();
    for k in 0..node_count_snap {
        if alias.contains_key(&k)
            || detached.contains(&k)
            || edges.iter().any(|e| e.a == k || e.b == k)
        {
            continue;
        }
        let at = nodes[k].at;
        cut_at(at, &mut nodes, &mut edges, &alias);
    }

    let edge_ends: Vec<usize> = edges.iter().flat_map(|e| [e.a, e.b]).collect();
    for end in edge_ends {
        let at = nodes[end].at;
        if let Some(k) = on_run(at, &nodes, &edges) {
            if edges[k].a != end && edges[k].b != end {
                cut_at(at, &mut nodes, &mut edges, &alias);
            }
        }
    }

    // 7. Place supports (cutting runs, shifting bend-corner supports, merging duplicates).
    let mut friction_sources = BTreeMap::new();
    for s in supports {
        let mut id = cut_at(s.at, &mut nodes, &mut edges, &alias);
        if !edges.iter().any(|e| e.a == id || e.b == id) {
            warnings.push(ImportWarning::new(
                "supportOffLine",
                format!(
                    "Support '{}' does not lie on any pipe segment and was ignored",
                    if s.text.is_empty() { "SUPPORT" } else { &s.text }
                ),
                Some(s.line),
            ));
            continue;
        }
        if nodes[id].bend_radius.is_some() {
            if let Some(ends) = nodes[id].bend_ends {
                id = if nodes[ends[0]].at[2] <= nodes[ends[1]].at[2] + SAME_POINT_M {
                    ends[0]
                } else {
                    ends[1]
                };
                warnings.push(ImportWarning::new(
                    "supportOnBend",
                    format!(
                        "Support '{}' at elbow corner moved to lower elbow tangent",
                        if s.text.is_empty() { "SUPPORT" } else { &s.text }
                    ),
                    Some(s.line),
                ));
            }
        }
        let touching_axis = edges
            .iter()
            .find(|e| e.a == id || e.b == id)
            .map(|e| sub3(nodes[e.b].at, nodes[e.a].at));
        let (restraint, kind) = classify_support(&s.text, s.direction, s.rate, touching_axis);
        if kind == SPRING_AS_REST {
            warnings.push(ImportWarning::new(
                "pcfHangerAsRest",
                "Hanger has no usable spring rate. Treated as a rest when combining supports. Check the support type and rate before analysis.",
                Some(s.line),
            ));
        }
        if matches!(restraint, InternalRestraint::Rest { .. } | InternalRestraint::Guide { .. }) {
            friction_sources.entry(id).or_insert(s.line);
        }
        let before = nodes[id].restraint.clone();
        let merged = match before.clone() {
            Some(prev) => combine_restraints(prev, restraint, touching_axis),
            None => restraint,
        };
        if let Some(prev) = before {
            if merged != prev {
                let prev_kind = nodes[id]
                    .restraint_kind
                    .as_deref()
                    .unwrap_or("support");
                warnings.push(ImportWarning::new(
                    "supportsMerged",
                    format!(
                        "Merged supports at node: {} + {} -> {}",
                        prev_kind,
                        kind,
                        merged.type_label()
                    ),
                    Some(s.line),
                ));
            }
        }
        let next_kind = match &nodes[id].restraint_kind {
            Some(prev_k) => format!("{} + {}", prev_k, kind),
            None => kind,
        };
        nodes[id].restraint = Some(merged);
        nodes[id].restraint_kind = Some(next_kind);
    }

    // A merged anchor or directional restraint no longer carries the assumed friction.
    for (id, line) in friction_sources {
        if let Some(InternalRestraint::Rest { friction }
            | InternalRestraint::Guide { friction, .. }
            | InternalRestraint::LineStop { friction, .. }) = &nodes[id].restraint
        {
            warnings.push(ImportWarning::new(
                "pcfAssumedFriction",
                format!("Assumed friction coefficient {friction} at this support. Verify before analysis."),
                Some(line),
            ));
        }
    }

    // 8. Merge collinear bare straight pipe runs of identical DN and schedule.
    loop {
        let mut merged_any = false;
        for k in 0..nodes.len() {
            if nodes[k].restraint.is_some() || nodes[k].bend_radius.is_some() {
                continue;
            }
            let incident: Vec<usize> = edges
                .iter()
                .enumerate()
                .filter(|(_, e)| e.a == k || e.b == k)
                .map(|(i, _)| i)
                .collect();
            if incident.len() != 2 {
                continue;
            }
            let i1 = incident[0];
            let i2 = incident[1];
            let e1 = &edges[i1];
            let e2 = &edges[i2];
            if e1.component.is_some() || e2.component.is_some() || !e1.size.same_pipe(&e2.size) {
                continue;
            }
            let p = if e1.a == k { e1.b } else { e1.a };
            let q = if e2.a == k { e2.b } else { e2.a };
            if p == q {
                continue;
            }
            let u = sub3(nodes[k].at, nodes[p].at);
            let v = sub3(nodes[q].at, nodes[k].at);
            let denom = norm3(u) * norm3(v);
            if denom < 1e-12 || dot3(u, v) / denom < 1.0 - 1e-9 {
                continue;
            }
            let size = e1.size.clone();
            // Remove higher index first so lower index stays valid.
            let (hi, lo) = if i1 > i2 { (i1, i2) } else { (i2, i1) };
            edges.remove(hi);
            edges[lo] = GraphEdge {
                a: p,
                b: q,
                size,
                component: None,
            };
            merged_any = true;
            break;
        }
        if !merged_any {
            break;
        }
    }

    // Report skipped components & flange joints.
    let skipped_components: usize = skipped.values().sum();
    for (comp_type, count) in &skipped {
        warnings.push(ImportWarning::new(
            "skipped",
            format!("Skipped {} unsupported {} component(s)", count, comp_type),
            None,
        ));
    }
    if !joint_skeys.is_empty() {
        let mut skeys: Vec<String> = joint_skeys.into_iter().collect();
        skeys.sort();
        warnings.push(ImportWarning::new(
            "flangeJoint",
            format!("Detected flange SKEY(s): {}", skeys.join(", ")),
            None,
        ));
    }

    if edges.is_empty() {
        let hint = if !pcf.components.iter().any(|r| r.has_attribute("END-POINT")) {
            "No component has END-POINT records."
        } else if pcf.components.iter().any(|r| {
            matches!(r.record_type.as_str(), "ELBOW" | "BEND") && !r.has_attribute("CENTRE-POINT")
        }) {
            "Check for missing elbow CENTRE-POINT records and nominal bore at each END-POINT."
        } else {
            "Check END-POINT coordinates, nominal bores and UNITS-BORE."
        };
        return Err(format!("PCF file contains no valid piping components. {hint}"));
    }

    // 9. Deterministic traversal from degree-1 anchors/endpoints (never starting at a bend corner)
    // so every bend corner receives `bend_radius_m` on its incoming edge (`to == corner`).
    let mut used_edge = vec![false; edges.len()];
    let mut ordered_edges: Vec<(usize, usize, usize)> = Vec::new();
    let mut id_of: HashMap<usize, usize> = HashMap::new();
    let mut next_node_id = 10usize;

    let degree_of = |k: usize, edges: &[GraphEdge]| -> usize {
        edges.iter().filter(|e| e.a == k || e.b == k).count()
    };

    fn dfs_visit(
        k: usize,
        edges: &[GraphEdge],
        used_edge: &mut [bool],
        ordered_edges: &mut Vec<(usize, usize, usize)>,
        id_of: &mut HashMap<usize, usize>,
        next_node_id: &mut usize,
    ) {
        if let std::collections::hash_map::Entry::Vacant(e) = id_of.entry(k) {
            e.insert(*next_node_id);
            *next_node_id += 10;
        }
        for (idx, e) in edges.iter().enumerate() {
            if used_edge[idx] || (e.a != k && e.b != k) {
                continue;
            }
            used_edge[idx] = true;
            let next = if e.a == k { e.b } else { e.a };
            ordered_edges.push((k, next, idx));
            if !id_of.contains_key(&next) {
                dfs_visit(next, edges, used_edge, ordered_edges, id_of, next_node_id);
            }
        }
    }

    loop {
        let mut candidates: Vec<usize> = (0..nodes.len())
            .filter(|&k| {
                nodes[k].bend_radius.is_none()
                    && edges
                        .iter()
                        .enumerate()
                        .any(|(i, e)| !used_edge[i] && (e.a == k || e.b == k))
            })
            .collect();
        if candidates.is_empty() {
            // Fallback in case a cycle consists solely of bend nodes.
            candidates = (0..nodes.len())
                .filter(|&k| {
                    edges
                        .iter()
                        .enumerate()
                        .any(|(i, e)| !used_edge[i] && (e.a == k || e.b == k))
                })
                .collect();
        }
        if candidates.is_empty() {
            break;
        }
        candidates.sort_by_key(|&k| {
            let deg_rank = if degree_of(k, &edges) == 1 { 0 } else { 1 };
            let anc_rank = if matches!(nodes[k].restraint, Some(InternalRestraint::Anchor)) {
                0
            } else {
                1
            };
            (deg_rank, anc_rank, k)
        });
        dfs_visit(
            candidates[0],
            &edges,
            &mut used_edge,
            &mut ordered_edges,
            &mut id_of,
            &mut next_node_id,
        );
    }

    // 10. Assemble `piping_ir::PipingNetwork`.
    let mut node_entries: Vec<(usize, usize)> = id_of.iter().map(|(&k, &id)| (k, id)).collect();
    node_entries.sort_by_key(|&(_, id)| id);

    let ir_nodes: Vec<PipingNode> = node_entries
        .iter()
        .map(|&(k, id)| {
            let n = &nodes[k];
            let support = n
                .restraint
                .as_ref()
                .map(InternalRestraint::to_support_kind)
                .unwrap_or(SupportKind::Free);
            PipingNode {
                id,
                name: n.branch.map(|b| format!("N{} ({})", id, b)),
                position: [
                    (n.at[0] * 1e6).round() / 1e6,
                    (n.at[1] * 1e6).round() / 1e6,
                    (n.at[2] * 1e6).round() / 1e6,
                ],
                hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                support,
                imposed_displacement_m: None,
                external_load_kn: None,
            }
        })
        .collect();

    let mut bend_assigned: HashSet<usize> = HashSet::new();
    let mut stress_data = piping_ir::StressModelData::default();
    let ir_edges: Vec<PipingEdge> = ordered_edges
        .iter()
        .enumerate()
        .map(|(idx, &(from_k, to_k, edge_idx))| {
            let e = &edges[edge_idx];
            let mut from_id = id_of[&from_k];
            let mut to_id = id_of[&to_k];
            let mut hydraulic_data = piping_ir::model::EdgeHydraulicData::default();
            let bend_radius_m = nodes[to_k]
                .bend_radius
                .filter(|_| bend_assigned.insert(to_k))
                .map(|r| (r * 1e6).round() / 1e6);

            let (name, kind) = match &e.component {
                Some(EdgeComponent::Pump(pump)) => {
                    // DFS can walk from discharge to suction. The PCF order governs.
                    from_id = id_of[&e.a];
                    to_id = id_of[&e.b];
                    hydraulic_data.pump_curve = pump.table.clone();
                    if let Some(geometry) = pump.geometry {
                        stress_data.pumps.insert(idx + 1, geometry);
                    }
                    (pump.name.clone(), pump.kind.clone())
                }
                Some(EdgeComponent::Valve {
                    name,
                    skey,
                    mass_kg,
                }) => (
                    Some(name.clone()),
                    EdgeKind::Valve {
                        dn: e.size.dn,
                        schedule: e.size.schedule.clone(),
                        minor_loss_k: valve_minor_loss_k(skey),
                        open: true,
                        mass_kg: *mass_kg,
                        control: None,
                    },
                ),
                Some(EdgeComponent::Flange { name, .. }) => (
                    Some(name.clone()),
                    EdgeKind::Pipe {
                        dn: e.size.dn,
                        schedule: e.size.schedule.clone(),
                        roughness_m: DEFAULT_ROUGHNESS_M,
                        minor_loss_k: 0.0,
                        bend_radius_m: None,
                        insulation_thickness_m,
                        insulation_density_kg_m3: insulation_density,
                    },
                ),
                Some(EdgeComponent::Inline { name, minor_loss_k, .. }) => (
                    Some(name.clone()),
                    EdgeKind::Pipe {
                        dn: e.size.dn,
                        schedule: e.size.schedule.clone(),
                        roughness_m: DEFAULT_ROUGHNESS_M,
                        minor_loss_k: *minor_loss_k,
                        bend_radius_m: None,
                        insulation_thickness_m,
                        insulation_density_kg_m3: insulation_density,
                    },
                ),
                None => (
                    None,
                    EdgeKind::Pipe {
                        dn: e.size.dn,
                        schedule: e.size.schedule.clone(),
                        roughness_m: DEFAULT_ROUGHNESS_M,
                        minor_loss_k: 0.0,
                        bend_radius_m,
                        insulation_thickness_m,
                        insulation_density_kg_m3: insulation_density,
                    },
                ),
            };

            PipingEdge {
                hydraulic_data,
                id: idx + 1,
                name,
                from: from_id,
                to: to_id,
                kind,
                material: "a106".to_string(),
            }
        })
        .collect();

    let mut materials = BTreeMap::new();
    materials.insert("a106".to_string(), MaterialSpec::a106_gr_b());

    let op_temp = design_temp_c.unwrap_or(DEFAULT_INSTALL_TEMP_C);
    let op_pressure = design_pressure_pa.unwrap_or(0.0);

    schedules.report(&mut warnings);
    warnings.push(ImportWarning::new(
        "assumedMaterial",
        "Assumed ASTM A106 Gr. B (PCF does not carry stress properties)",
        None,
    ));
    if design_temp_c.is_none() {
        warnings.push(ImportWarning::new(
            "assumedTemperature",
            format!(
                "No temperature in PCF; defaulted operating temperature to {:.1} C",
                DEFAULT_INSTALL_TEMP_C
            ),
            None,
        ));
    }
    if design_pressure_pa.is_none() {
        warnings.push(ImportWarning::new(
            "noPressure",
            "No pressure in PCF; defaulted operating pressure to 0 Pa",
            None,
        ));
    }

    let network_name = pipeline_references
        .first()
        .cloned()
        .unwrap_or_else(|| "Imported PCF".to_string());

    let mut network = PipingNetwork {
        version: 1,
        name: network_name,
        install_temperature_c: DEFAULT_INSTALL_TEMP_C,
        fluid: Fluid::water_20c(),
        materials,
        conditions: vec![OperatingCondition {
            id: "OPE1".to_string(),
            name: "Operating 1".to_string(),
            temperature_c: op_temp,
            pressure_pa: op_pressure,
            cycles: 7_000,
        }],
        nodes: ir_nodes,
        edges: ir_edges,
        stress_data,
        obstacles: Vec::new(),
    };

    finalize_network(&mut network, &mut warnings, op_pressure, false);

    // Attach after cleanup so a disconnected or degenerate run cannot leave
    // an orphaned mass. Edge IDs still index the original traversal.
    for edge in &network.edges {
        let Some(source) = &edges[ordered_edges[edge.id - 1].2].component else { continue };
        if let Some(component) = source.component() {
            network.stress_data.inline_components.insert(edge.id, component);
            warnings.push(ImportWarning::new(
                "pcfComponentMass",
                format!("E{} {} · {:.4} kg dry mass replaces pipe steel. Check the mass and its uniform distribution.", edge.id, source.name(), component.mass_kg),
                source.source_line(),
            ));
        }
    }
    let assigned = network.stress_data.inline_components.len();
    if assigned < weighted_arms {
        warnings.push(ImportWarning::new(
            "pcfComponentMassOmitted",
            format!("Only {assigned} of {weighted_arms} weighted flange or inline spans retained. Check duplicates, missing bores and disconnected or coincident ends."),
            None,
        ));
    }

    if pump_records > 0 {
        let kept = network.edges.iter().filter(|e| matches!(e.kind, EdgeKind::Pump { .. })).count();
        if kept != pump_records {
            return Err(format!("PCF topology retained only {kept} of {pump_records} defined pumps. Check coincident endpoints and disconnected components."));
        }
        warnings.push(ImportWarning::new(
            "pcfPumpExtension",
            format!("Read {kept} pump(s) from private Stabileo PCF attributes. Other readers may ignore the curves, direction and any centre or shaft data. Verify hydraulic boundaries and nozzle geometry before analysis."),
            None,
        ));
    }

    if network.nodes.is_empty() || network.edges.is_empty() {
        return Err("PCF file produced no non-degenerate piping edges".to_string());
    }

    let summary = build_summary(
        &network,
        ImportFormat::Pcf,
        source_units,
        pipeline_references,
        recognized_components,
        reducer_count,
        skipped_components,
    );

    Ok(ImportResult {
        source_records: None,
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

    const S1_PCF: &str = "\
ISOGEN-FILES ISOGEN.FLS
UNITS-BORE MM
UNITS-CO-ORDS MM
UNITS-WEIGHT KGS
PIPELINE-REFERENCE S1-LOOP
    PIPING-SPEC A1
PIPE
    END-POINT 0.0 0.0 0.0 400 BW
    END-POINT 6100.0 0.0 0.0 400 BW
PIPE
    END-POINT 6100.0 0.0 0.0 400 BW
    END-POINT 12200.0 0.0 0.0 400 BW
WELD
    END-POINT 12200.0 0.0 0.0 400
    END-POINT 12200.0 0.0 0.0 400
PIPE
    END-POINT 12200.0 0.0 0.0 400 BW
    END-POINT 14640.4 0.0 0.0 400 BW
ELBOW
    END-POINT 14640.4 0.0 0.0 400 BW
    END-POINT 15250.0 0.0 609.6 400 BW
    CENTRE-POINT 15250.0 0.0 0.0
    SKEY ELBW
    ANGLE 9000
PIPE
    END-POINT 15250.0 0.0 609.6 400 BW
    END-POINT 15250.0 0.0 5490.4 400 BW
ELBOW
    END-POINT 15250.0 0.0 5490.4 400 BW
    END-POINT 15859.6 0.0 6100.0 400 BW
    CENTRE-POINT 15250.0 0.0 6100.0
    SKEY ELBW
PIPE
    END-POINT 15859.6 0.0 6100.0 400 BW
    END-POINT 24400.0 0.0 6100.0 400 BW
SUPPORT
    CO-ORDS 0.0 0.0 0.0 400
    NAME ANC-01
SUPPORT
    CO-ORDS 12200.0 0.0 0.0 400
    NAME REST-02
SUPPORT
    CO-ORDS 24400.0 0.0 6100.0 400
    SKEY ANCH
MATERIALS
ITEM-CODE P400
    DESCRIPTION PIPE 16\" STD
";

    const NETWORK_PCF: &str = "\
UNITS-BORE INCH
UNITS-CO-ORDS INCH
UNITS-WEIGHT LBS
PIPELINE-REFERENCE NET-1
PIPE
    END-POINT 0 0 100 8 BW
    END-POINT 100 0 100 8 BW
TEE
    END-POINT 100 0 100 8 BW
    END-POINT 120 0 100 8 BW
    CENTRE-POINT 110 0 100
    BRANCH1-POINT 110 20 100 6 BW
PIPE
    END-POINT 110 20 100 6 BW
    END-POINT 110 120 100 6 BW
PIPE
    END-POINT 120 0 100 8 BW
    END-POINT 300 0 100 8 BW
OLET
    CENTRE-POINT 200 0 100
    BRANCH1-POINT 200 0 104 2 SW
PIPE
    END-POINT 200 0 104 2 SW
    END-POINT 200 0 150 2 SW
REDUCER-CONCENTRIC
    END-POINT 300 0 100 8 BW
    END-POINT 310 0 100 6 BW
FLANGE
    END-POINT 310 0 100 6 BW
    END-POINT 314 0 100 6 FL
    SKEY FLWN
    WEIGHT 40
    FABRICATION-ITEM
VALVE
    END-POINT 314 0 100 6 FL
    END-POINT 330 0 100 6 FL
    SKEY VGFL
    WEIGHT 300
    ITEM-CODE V-150-GATE
FLANGE
    END-POINT 330 0 100 6 FL
    END-POINT 334 0 100 6 BW
    SKEY FLWN
    WEIGHT 40
PIPE
    END-POINT 334 0 100 6 BW
    END-POINT 500 0 100 6 BW
WIDGET
    END-POINT 1 2 3 6
SUPPORT
    CO-ORDS 0 0 100 8
    NAME ANCHOR A1
SUPPORT
    CO-ORDS 50 0 100 8
    NAME GUIDE G1
SUPPORT
    CO-ORDS 500 0 100 6
    NAME SH-01
";

    const HEADER_PCF: &str = "\
UNITS-BORE MM
UNITS-CO-ORDS MM
UNITS-WEIGHT KGS
PIPELINE-REFERENCE 150-P-001
    PIPING-SPEC A1
    PIPELINE-TEMP 150.0
    DESIGN-PRESSURE 10 BAR
    INSULATION-THICKNESS 50
PIPE
    END-POINT 0.0 0.0 0.0 150 BW
    END-POINT 12000.0 0.0 0.0 150 BW
SUPPORT
    CO-ORDS 0.0 0.0 0.0 150
    NAME ANC-01
SUPPORT
    CO-ORDS 4000.0 0.0 0.0 150
    SKEY 01HG
    SUPPORT-DIRECTION NORTH
SUPPORT
    CO-ORDS 8000.0 0.0 0.0 150
    SKEY SPRG
    SPRING-RATE 250 N/MM
SUPPORT
    CO-ORDS 12000.0 0.0 0.0 150
    NAME LINE-STOP LS-01
";

    const VALVE_SET_PCF: &str = "\
UNITS-BORE MM
UNITS-CO-ORDS MM
UNITS-WEIGHT KGS
PIPELINE-REFERENCE 150-P-002
PIPE
    END-POINT 0.0 0.0 0.0 150 BW
    END-POINT 2000.0 0.0 0.0 150 BW
FLANGE
    END-POINT 2000.0 0.0 0.0 150 BW
    END-POINT 2100.0 0.0 0.0 150 RF
    SKEY FLWN
    WEIGHT 22
GASKET
    END-POINT 2100.0 0.0 0.0 150 RF
    END-POINT 2103.0 0.0 0.0 150 RF
VALVE
    END-POINT 2103.0 0.0 0.0 150 RF
    END-POINT 2503.0 0.0 0.0 150 RF
    SKEY VGFL
    WEIGHT 110
GASKET
    END-POINT 2503.0 0.0 0.0 150 RF
    END-POINT 2506.0 0.0 0.0 150 RF
FLANGE
    END-POINT 2506.0 0.0 0.0 150 RF
    END-POINT 2606.0 0.0 0.0 150 BW
    SKEY FLWN
    WEIGHT 22
PIPE
    END-POINT 2606.0 0.0 0.0 150 BW
    END-POINT 4000.0 0.0 0.0 150 BW
VALVE-ANGLE
    END-POINT 4000.0 0.0 0.0 150 RF
    END-POINT 4200.0 0.0 200.0 150 RF
    CENTRE-POINT 4200.0 0.0 0.0
    SKEY VAFL
    WEIGHT 60
PIPE
    END-POINT 4200.0 0.0 200.0 150 BW
    END-POINT 4200.0 0.0 2000.0 150 BW
";

    #[test]
    fn parse_pcf_raw_splits_header_components_and_materials() {
        let raw = parse_pcf_raw(S1_PCF);
        let header_types: Vec<&str> = raw.header.iter().map(|r| r.record_type.as_str()).collect();
        assert_eq!(
            header_types,
            vec![
                "ISOGEN-FILES",
                "UNITS-BORE",
                "UNITS-CO-ORDS",
                "UNITS-WEIGHT",
                "PIPELINE-REFERENCE",
            ]
        );
        assert_eq!(
            raw.components
                .iter()
                .filter(|r| r.record_type == "ELBOW")
                .count(),
            2
        );
        assert_eq!(raw.components.last().unwrap().record_type, "SUPPORT");
        assert_eq!(raw.materials.len(), 1);
        assert_eq!(raw.materials[0].record_type, "ITEM-CODE");
        assert_eq!(raw.materials[0].values, vec!["P400"]);
    }

    #[test]
    fn import_s1_loop_merges_runs_extracts_bends_and_supports_and_validates() {
        let res = import_pcf(S1_PCF).expect("S1 PCF import");
        let topo = validate_network(&res.network).expect("S1 network must validate");
        assert!(topo.connected);
        assert_eq!(res.network.edges.len(), 4);
        assert_eq!(res.summary.bend_count, 2);
        assert_eq!(res.summary.support_count, 3);
        assert_eq!(res.summary.dns_used, vec![400]);

        let bend_radii: Vec<f64> = res
            .network
            .edges
            .iter()
            .filter_map(|e| match &e.kind {
                EdgeKind::Pipe { bend_radius_m, .. } => *bend_radius_m,
                _ => None,
            })
            .collect();
        assert_eq!(bend_radii.len(), 2);
        for r in bend_radii {
            assert!((r - 0.6096).abs() < 1e-4, "expected 0.6096, got {}", r);
        }

        let anchors = res
            .network
            .nodes
            .iter()
            .filter(|n| matches!(n.support, SupportKind::Anchor))
            .count();
        let rests = res
            .network
            .nodes
            .iter()
            .filter(|n| matches!(n.support, SupportKind::Rest { .. }))
            .count();
        assert_eq!(anchors, 2);
        assert_eq!(rests, 1);
    }

    #[test]
    fn import_imperial_network_converts_units_branches_valves_and_supports() {
        let raw = parse_pcf_raw(NETWORK_PCF);
        let flange_rec = raw
            .components
            .iter()
            .find(|r| r.record_type == "FLANGE")
            .unwrap();
        assert!(flange_rec.is_fabrication_item());
        let valve_rec = raw
            .components
            .iter()
            .find(|r| r.record_type == "VALVE")
            .unwrap();
        assert_eq!(valve_rec.item_code(), Some("V-150-GATE"));

        let res = import_pcf(NETWORK_PCF).expect("NETWORK PCF import");
        let topo = validate_network(&res.network).expect("NETWORK must validate");
        assert!(topo.connected);
        assert_eq!(res.summary.source_units, "INCH / INCH / LBS");
        assert_eq!(res.summary.dns_used, vec![50, 150, 200]);
        assert_eq!(res.summary.valve_count, 1);
        assert_eq!(res.summary.reducer_count, 1);
        assert_eq!(res.summary.skipped_components, 1);

        let valve = res
            .network
            .edges
            .iter()
            .find_map(|e| match &e.kind {
                EdgeKind::Valve { dn, mass_kg, .. } => Some((*dn, *mass_kg)),
                _ => None,
            })
            .expect("valve edge");
        assert_eq!(valve.0, 150);
        assert!((valve.1 - 300.0 * 0.45359237).abs() < 1e-4);

        // Two degree-3 branch nodes (TEE + OLET).
        let mut deg: HashMap<usize, usize> = HashMap::new();
        for e in &res.network.edges {
            *deg.entry(e.from).or_insert(0) += 1;
            *deg.entry(e.to).or_insert(0) += 1;
        }
        assert_eq!(deg.values().filter(|&&d| d == 3).count(), 2);

        assert!(res
            .network
            .nodes
            .iter()
            .any(|n| matches!(n.support, SupportKind::Guide { .. })));
        assert!(res.warnings.iter().any(|w| w.code == "skipped"));
    }

    #[test]
    fn import_header_operating_conditions_and_directional_supports() {
        let res = import_pcf(HEADER_PCF).expect("HEADER PCF import");
        validate_network(&res.network).expect("HEADER network must validate");

        assert_eq!(res.network.conditions.len(), 1);
        assert!((res.network.conditions[0].temperature_c - 150.0).abs() < 1e-6);
        assert!((res.network.conditions[0].pressure_pa - 1_000_000.0).abs() < 1e-3);

        let first_pipe_ins = match &res.network.edges[0].kind {
            EdgeKind::Pipe {
                insulation_thickness_m,
                insulation_density_kg_m3,
                ..
            } => (*insulation_thickness_m, *insulation_density_kg_m3),
            _ => panic!("expected pipe"),
        };
        assert!((first_pipe_ins.0 - 0.05).abs() < 1e-6);
        assert!((first_pipe_ins.1 - 130.0).abs() < 1e-6);

        assert!(res
            .network
            .nodes
            .iter()
            .any(|n| matches!(n.support, SupportKind::Spring { rate_kn_m, .. } if (rate_kn_m - 250.0).abs() < 1e-6)));
        assert!(res
            .network
            .nodes
            .iter()
            .any(|n| matches!(n.support, SupportKind::LineStop { .. })));
        assert!(res
            .network
            .nodes
            .iter()
            .any(|n| matches!(n.support, SupportKind::Flexible { k_trans_kn_m, .. } if k_trans_kn_m[1] > 0.0 && k_trans_kn_m[0] == 0.0)));
    }

    #[test]
    fn import_valves_gaskets_and_angle_valve_stays_connected() {
        let res = import_pcf(VALVE_SET_PCF).expect("VALVE_SET PCF import");
        let topo = validate_network(&res.network).expect("VALVE_SET must validate");
        assert!(topo.connected);
        // 1 straight gate valve + 2 legs of angle valve = 3 valve edges
        assert_eq!(res.summary.valve_count, 3);
        assert!(res.warnings.iter().any(|w| w.code == "angleValve"));
    }

    #[test]
    fn import_dual_centre_point_elbow_and_duplicate_pipeline() {
        let pcf = "\
ISOGEN-FILES ISOGEN.FLS
UNITS-BORE INCH
UNITS-CO-ORDS INCH
UNITS-WEIGHT LBS
PIPELINE-REFERENCE L-1
PIPE
    END-POINT 0.0 0.0 0.0 4.0000
    END-POINT 60.0 0.0 0.0 4.0000
ELBOW
    END-POINT 60.0 0.0 0.0 4.0000
    END-POINT 66.0 6.0 0.0 4.0000
    CENTRE-POINT 68.4853 0.0 0.0
    CENTRE-POINT 66.0 -2.4853 0.0
    ANGLE 9000
PIPE
    END-POINT 66.0 6.0 0.0 4.0000
    END-POINT 66.0 60.0 0.0 4.0000
PIPELINE-REFERENCE L-2
PIPE
    END-POINT 0.0 0.0 0.0 4.0000
    END-POINT 60.0 0.0 0.0 4.0000
";
        let res = import_pcf(pcf).expect("dual centre elbow import");
        validate_network(&res.network).expect("must validate");
        assert!(res.warnings.iter().any(|w| w.code == "elbowCorner"));
        assert!(res.warnings.iter().any(|w| w.code == "duplicate"));
        let bend_r = res
            .network
            .edges
            .iter()
            .find_map(|e| match &e.kind {
                EdgeKind::Pipe { bend_radius_m, .. } => *bend_radius_m,
                _ => None,
            })
            .expect("bend radius");
        assert!((bend_r - 6.0 * 0.0254).abs() < 1e-4);
    }

    #[test]
    fn import_surface_olet_on_cap_and_merged_supports() {
        let pcf = "\
UNITS-BORE INCH
UNITS-CO-ORDS INCH
UNITS-WEIGHT LBS
PIPELINE-REFERENCE DRAIN-1
PIPE
    END-POINT 0.0 0.0 70.0 8.0000
    END-POINT 0.0 0.0 48.0 8.0000
CAP
    END-POINT 0.0 0.0 48.0 8.0000
    END-POINT 0.0 0.0 44.0 8.0000
OLET
    CENTRE-POINT 0.0 0.0 44.0
    BRANCH1-POINT 0.0 0.0 42.5 2.0000
PIPE
    END-POINT 0.0 0.0 42.5 2.0000
    END-POINT 0.0 0.0 30.0 2.0000
SUPPORT
    CO-ORDS 0.0 0.0 70.0 8.0000
    NAME ANCHOR
";
        let res = import_pcf(pcf).expect("drain olet on cap");
        let topo = validate_network(&res.network).expect("must validate");
        assert!(topo.connected);
        assert_eq!(res.summary.dns_used, vec![50, 200]);

        let merged_supports = "\
UNITS-BORE INCH
UNITS-CO-ORDS INCH
PIPELINE-REFERENCE SUP-1
PIPE
    END-POINT 0.0 0.0 0.0 4.0
    END-POINT 120.0 0.0 0.0 4.0
SUPPORT
    CO-ORDS 60.000 0.0 0.0 4.0
    SKEY 01HG
SUPPORT
    CO-ORDS 60.008 0.0 0.0 4.0
    SKEY 01HG
    SUPPORT-DIRECTION NORTH
";
        let res2 = import_pcf(merged_supports).expect("merged supports");
        validate_network(&res2.network).expect("must validate");
        assert!(res2
            .network
            .nodes
            .iter()
            .any(|n| matches!(n.support, SupportKind::Guide { .. })));
        assert!(res2.warnings.iter().any(|w| w.code == "supportsMerged"));
    }

    #[test]
    fn import_three_way_valve_trunnion_bend_support_and_instrument() {
        let pcf = "\
UNITS-BORE INCH
UNITS-CO-ORDS INCH
UNITS-WEIGHT LBS
PIPELINE-REFERENCE COMP-1
PIPE
    END-POINT 0.0 0.0 0.0 4.0000
    END-POINT 40.0 0.0 0.0 4.0000
VALVE-3WAY
    END-POINT 40.0 0.0 0.0 4.0000
    END-POINT 52.0 0.0 0.0 4.0000
    END-POINT 46.0 0.0 -6.0 4.0000
    CENTRE-POINT 46.0 0.0 0.0
    SKEY V3FL
    WEIGHT 90.0
PIPE
    END-POINT 52.0 0.0 0.0 4.0000
    END-POINT 60.0 0.0 0.0 4.0000
INSTRUMENT
    END-POINT 60.0 0.0 0.0 4.0000
    END-POINT 68.0 0.0 0.0 4.0000
    SKEY INFL
    WEIGHT 20.0
PIPE
    END-POINT 68.0 0.0 0.0 4.0000
    END-POINT 94.0 0.0 0.0 4.0000
ELBOW
    END-POINT 94.0 0.0 0.0 4.0000
    END-POINT 100.0 0.0 6.0 4.0000
    CENTRE-POINT 100.0 0.0 0.0
PIPE
    END-POINT 100.0 0.0 6.0 4.0000
    END-POINT 100.0 0.0 60.0 4.0000
PIPE
    END-POINT 46.0 0.0 -6.0 4.0000
    END-POINT 46.0 0.0 -40.0 4.0000
SUPPORT
    CO-ORDS 100.0 0.0 0.0 4.0000
    SKEY DUCK
SUPPORT
    CO-ORDS 999.0 0.0 0.0 4.0000
    NAME FLOATING
";
        let res = import_pcf(pcf).expect("3-way valve & instrument import");
        let topo = validate_network(&res.network).expect("must validate");
        assert!(topo.connected);
        assert_eq!(res.summary.valve_count, 3);
        let total_valve_mass: f64 = res
            .network
            .edges
            .iter()
            .filter_map(|e| match &e.kind {
                EdgeKind::Valve { mass_kg, .. } => Some(*mass_kg),
                _ => None,
            })
            .sum();
        assert!((total_valve_mass - 90.0 * 0.45359237).abs() < 1e-3);
        assert!(res.warnings.iter().any(|w| w.code == "supportOnBend"));
        assert!(res.warnings.iter().any(|w| w.code == "supportOffLine"));

        // Verify JSON serialization roundtrip of full ImportResult.
        let json = serde_json::to_string(&res).expect("serialize ImportResult");
        let back: ImportResult = serde_json::from_str(&json).expect("deserialize ImportResult");
        assert_eq!(res, back);
    }

    #[test]
    fn import_trunnion_on_elbow_and_tap_connection() {
        let pcf = "\
UNITS-BORE INCH
UNITS-CO-ORDS INCH
UNITS-WEIGHT LBS
PIPELINE-REFERENCE TRUN-1
PIPE
    END-POINT 0.0 0.0 0.0 10.0000
    END-POINT 45.0 0.0 0.0 10.0000
    CO-ORDS 20.0 0.0 5.375 10.0000
ELBOW
    END-POINT 45.0 0.0 0.0 10.0000
    END-POINT 60.0 0.0 15.0 10.0000
    CENTRE-POINT 60.0 0.0 0.0
    CO-ORDS 60.0 0.0 1.8 8.0000
PIPE
    END-POINT 60.0 0.0 15.0 10.0000
    END-POINT 60.0 0.0 120.0 10.0000
PIPE
    END-POINT 60.0 0.0 1.8 8.0000
    END-POINT 60.0 0.0 -36.0 8.0000
PIPE
    END-POINT 20.0 0.0 5.375 2.0000
    END-POINT 20.0 0.0 30.0 2.0000
SUPPORT
    CO-ORDS 60.0 0.0 -36.0 8.0000
    NAME ANCHOR
";
        let res = import_pcf(pcf).expect("trunnion and tap import");
        let topo = validate_network(&res.network).expect("must validate");
        assert!(topo.connected);
        assert_eq!(res.summary.bend_count, 0);
        assert_eq!(res.summary.dns_used, vec![50, 200, 250]);
        assert!(res.warnings.iter().any(|w| w.code == "trunnionOnElbow"));
    }

    #[test]
    fn prefixed_nps_respects_bore_units_and_keeps_metric_coordinates() {
        let source = "UNITS-BORE INCH\nUNITS-CO-ORDS MM\nPIPE\n    END-POINT 0 0 0 NPS2\n    END-POINT 1500 0 0 NPS2\n";
        for (size, dn) in [("NPS2", 50), ("nps1.5", 40), ("2", 50)] {
            let net = import_pcf(&source.replace("NPS2", size)).unwrap().network;
            assert_eq!(net.edges.len(), 1);
            assert!(matches!(net.edges[0].kind, EdgeKind::Pipe { dn: actual, .. } if actual == dn));
            assert_eq!((net.nodes[0].position[0] - net.nodes[1].position[0]).abs(), 1.5);
        }
        for bad in ["NPS", "NPS-2", "NPS2x", "NPS0", "NPS2e3"] {
            assert!(import_pcf(&source.replace("NPS2", bad)).is_err());
        }
        for unit in ["MM", "INCH-SIXTEENTH"] {
            assert!(import_pcf(&source.replace("INCH", unit)).is_err());
        }
    }

    #[test]
    fn component_bore_accepts_matching_units_and_rejects_conflicts() {
        let source = "UNITS-BORE INCH\nUNITS-CO-ORDS MM\nPIPE\n    END-POINT 0 0 0\n    END-POINT 1500 0 0\n    NOMINAL-BORE SIZE\n";
        for (unit, size, dn) in [
            ("INCH", "NPS4", 100),
            ("IN", "nps1.5", 40),
            ("INCH", "4\"", 100),
            ("INCH", "4 in", 100),
            ("MM", "100 MM", 100),
            ("INCH-SIXTEENTH", "64", 100),
        ] {
            let result = import_pcf(&source.replace("INCH", unit).replace("SIZE", size)).unwrap();
            assert_eq!(result.summary.dns_used, [dn]);
            assert!(result.warnings.iter().any(|w| w.code == "pcfComponentBore"));
        }
        for (unit, size) in [
            ("MM", "NPS4"), ("MM", "4\""), ("INCH", "100 mm"), ("MM", "4 IN"),
            ("INCH-SIXTEENTH", "NPS4"), ("INCH-SIXTEENTH", "4\""), ("INCH", "NPS4x"),
        ] {
            let file = source.replace("INCH", unit).replace("SIZE", size);
            assert!(import_pcf(&file).unwrap_err().contains("NOMINAL-BORE"));
        }
    }

    #[test]
    fn component_bore_requires_two_bare_ends_and_consistent_geometry() {
        let pipe = "UNITS-BORE MM\nUNITS-CO-ORDS MM\nPIPE\n    END-POINT 0 0 0\n    END-POINT 1000 0 0\n    NOMINAL-BORE 25\n";
        let result = import_pcf(pipe).unwrap();
        assert_eq!(result.summary.dns_used, [25]);
        assert!(result.warnings.iter().any(|w| w.code == "pcfComponentBore"));
        let inch = pipe.replace("BORE MM", "BORE INCH").replace("BORE 25", "BORE 2");
        assert_eq!(import_pcf(&inch).unwrap().summary.dns_used, [50]);
        let explicit = pipe.replace(" 0 0\n", " 0 0 80\n");
        assert_eq!(import_pcf(&explicit).unwrap().summary.dns_used, [80]);
        for suffix in ["NaN", "-1", "0", "25 50", "25\n    NOMINAL-BORE 50"] {
            assert!(import_pcf(&pipe.replace("25", suffix)).is_err());
        }
        let elbow = "ELBOW\n    END-POINT 1000 0 0\n    END-POINT 1000 1000 0\n    NOMINAL-BORE 25\n    RADIUS 38\n";
        let err = import_pcf(&format!("{pipe}{elbow}")).unwrap_err();
        assert!(err.contains("CENTRE-POINT") && err.contains("exceeds twice"));
    }

    #[test]
    fn import_empty_pcf_returns_error() {
        assert!(import_pcf("UNITS-BORE MM\nUNITS-CO-ORDS MM\n").is_err());
    }
}
