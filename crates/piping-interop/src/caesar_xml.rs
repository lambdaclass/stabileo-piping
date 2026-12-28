//! CAESAR II XML exports (`<CAESARII XML_TYPE="Input">` and `XML_TYPE="Output"`).
//!
//! The input export carries the same data as the neutral file (`.cii`): elements in the
//! units of the job's `UNITS` block, with the auxiliary records (bends, rigids, restraints,
//! SIFs, forces, hangers, allowables) nested in the element that owns them. It is mapped onto
//! [`CiiRaw`] and imported with the `.cii` mapping ([`crate::cii::import_cii_raw`]).
//!
//! Differences from the neutral file, read from the exports themselves:
//! * `-1.0101` marks a blank field. A blank dimension, temperature, pressure or material
//!   property repeats the value of the previous element (CAESAR II carries element data
//!   forward; the neutral file of the same job writes the repeated values out). A blank delta,
//!   weight, gap, stiffness or friction is zero. Invalid numeric input must be rejected before
//!   applying these defaults.
//! * Restraint `TYPE` uses its own numbering: 0 ANC, 1 X, 2 Y, 3 Z, 4 RX, 5 RY, 6 RZ, 7 GUI,
//!   10 LIM, 16 +X, 17 +Y, 18 +Z, and also 9 GUI, 12 LIM, 31 RX2, 32 RY2, 33 RZ2. 0–3, 5–7,
//!   9, 10, 12, 17, 18 and 31–33 were matched against the restraint types printed in the output
//!   export of the same jobs; 4 and 16 follow from the contiguous axis groups. Other codes
//!   are skipped with a warning. Guides and limit stops take no skewed direction (the CAESAR II
//!   User's Guide lists ANC, GUIDE and LIM as the exceptions): a GUI acts across the pipe in
//!   the horizontal plane and a LIM along it. Under 9 and 12 the export writes the cosines
//!   (0, 0, 1) on pipes along X and along Z alike, while the output shows the guide's load
//!   across the pipe and the stop's along it, so those cosines are dropped.
//! * Rigid `TYPE` is a name; the neutral file writes 1 for "Valve" and 3 for "Flange Pair".
//! * The `TEMP` unit has a factor and no offset; the offset follows from the label.
//! * The vertical axis is not exported; the importer infers it from the restraint codes.
//!
//! The output export ([`parse_caesar_output_xml`]) gives, per load case, nodal displacements,
//! restraint loads and element stresses in the job's units with a `CNVCON` factor from
//! CAESAR II's internal English units; they are converted to SI here.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::cii::{
    import_cii_raw, CiiAllowable, CiiAuxPointers, CiiBend, CiiBendNode, CiiDisplacement,
    CiiElement, CiiForce, CiiHanger, CiiRaw, CiiReducer, CiiRestraint, CiiRigid, CiiSif, FREE_DOF,
};
use crate::{ImportResult, ImportWarning};

mod intersections;
pub use intersections::fitting_checks;
mod loads;
mod output_units;
mod review;
pub use loads::{Coverage, ReviewLoads};

// ---------------------------------------------------------------------------
// Minimal XML reader: elements and attributes only.
// ---------------------------------------------------------------------------

const MAX_DEPTH: usize = 64;

/// One XML element with its attributes and child elements (text content is dropped).
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct XmlElement {
    pub name: String,
    pub attrs: Vec<(String, String)>,
    pub children: Vec<XmlElement>,
    /// Byte offset of the start tag in the source text.
    pub offset: usize,
}

fn finite_number(value: &str) -> Option<f64> {
    value.trim().parse::<f64>().ok().filter(|v| v.is_finite())
}

impl XmlElement {
    pub fn attr(&self, key: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.as_str())
    }

    pub fn num(&self, key: &str) -> Option<f64> {
        finite_number(self.attr(key)?)
    }

    pub fn children_named<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a XmlElement> {
        self.children.iter().filter(move |c| c.name == name)
    }

    pub fn child(&self, name: &str) -> Option<&XmlElement> {
        self.children.iter().find(|c| c.name == name)
    }
}

fn decode_entities(raw: &str) -> String {
    if !raw.contains('&') {
        return raw.to_string();
    }
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let Some(end) = rest.find(';').filter(|&e| e <= 10) else {
            out.push('&');
            rest = &rest[1..];
            continue;
        };
        let entity = &rest[1..end];
        let decoded = match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            _ => entity
                .strip_prefix("#x")
                .or_else(|| entity.strip_prefix("#X"))
                .map(|hex| u32::from_str_radix(hex, 16))
                .or_else(|| entity.strip_prefix('#').map(str::parse::<u32>))
                .and_then(Result::ok)
                .and_then(char::from_u32),
        };
        match decoded {
            Some(c) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// Parse an XML document into its root element. Text outside the root element (for example
/// a line a browser prepends when the file is saved from its viewer) is ignored, as are
/// processing instructions, comments, CDATA and document type declarations (no entity
/// expansion beyond the five predefined entities and character references).
pub(crate) fn parse_xml(text: &str) -> Result<XmlElement, String> {
    let bytes = text.as_bytes();
    let mut i = 0;
    let mut stack: Vec<XmlElement> = Vec::new();
    let mut root: Option<XmlElement> = None;
    let skip_to = |from: usize, pattern: &str| -> Result<usize, String> {
        text[from..]
            .find(pattern)
            .map(|at| from + at + pattern.len())
            .ok_or_else(|| format!("XML: unterminated markup at byte {from}"))
    };
    while i < bytes.len() {
        if bytes[i] != b'<' {
            i += 1;
            continue;
        }
        let rest = &text[i..];
        if rest.starts_with("<?") {
            i = skip_to(i, "?>")?;
        } else if rest.starts_with("<!--") {
            i = skip_to(i, "-->")?;
        } else if rest.starts_with("<![CDATA[") {
            i = skip_to(i, "]]>")?;
        } else if rest.starts_with("<!") {
            i = skip_to(i, ">")?;
        } else if let Some(close) = rest.strip_prefix("</") {
            let end = close
                .find('>')
                .ok_or_else(|| format!("XML: unterminated closing tag at byte {i}"))?;
            let name = close[..end].trim();
            let element = stack
                .pop()
                .ok_or_else(|| format!("XML: unexpected closing tag </{name}>"))?;
            if element.name != name {
                return Err(format!(
                    "XML: closing tag </{name}> does not match <{}>",
                    element.name
                ));
            }
            match stack.last_mut() {
                Some(parent) => parent.children.push(element),
                None if root.is_none() => root = Some(element),
                None => return Err("XML: more than one root element".into()),
            }
            i += 2 + end + 1;
        } else {
            let start = i;
            let mut j = i + 1;
            while j < bytes.len()
                && !bytes[j].is_ascii_whitespace()
                && bytes[j] != b'>'
                && bytes[j] != b'/'
            {
                j += 1;
            }
            let name = &text[i + 1..j];
            let valid_name = name
                .chars()
                .next()
                .is_some_and(|c| c.is_alphabetic() || c == '_' || c == ':');
            if !valid_name {
                if stack.is_empty() && root.is_none() {
                    // A stray '<' in text before the root element.
                    i += 1;
                    continue;
                }
                return Err(format!("XML: invalid tag at byte {i}"));
            }
            let mut element = XmlElement {
                name: name.to_string(),
                attrs: Vec::new(),
                children: Vec::new(),
                offset: start,
            };
            let self_closing;
            loop {
                while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                    j += 1;
                }
                if j >= bytes.len() {
                    return Err(format!("XML: unterminated tag <{name}>"));
                }
                if bytes[j] == b'>' {
                    self_closing = false;
                    j += 1;
                    break;
                }
                if text[j..].starts_with("/>") {
                    self_closing = true;
                    j += 2;
                    break;
                }
                let key_start = j;
                while j < bytes.len()
                    && !bytes[j].is_ascii_whitespace()
                    && bytes[j] != b'='
                    && bytes[j] != b'>'
                    && bytes[j] != b'/'
                {
                    j += 1;
                }
                let key = &text[key_start..j];
                while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                    j += 1;
                }
                if key.is_empty() || j >= bytes.len() || bytes[j] != b'=' {
                    return Err(format!("XML: malformed attribute in <{name}> at byte {j}"));
                }
                j += 1;
                while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                    j += 1;
                }
                let quote = *bytes
                    .get(j)
                    .filter(|&&q| q == b'"' || q == b'\'')
                    .ok_or_else(|| format!("XML: unquoted attribute {key} in <{name}>"))?;
                let value_start = j + 1;
                let value_len = text[value_start..]
                    .find(quote as char)
                    .ok_or_else(|| format!("XML: unterminated attribute {key} in <{name}>"))?;
                // Attribute lookup returns the first match. Reject ambiguous input
                // and output before either reader can silently use one value.
                if element.attr(key).is_some() {
                    return Err(format!(
                        "CAESAR II XML line {}: duplicate attribute {key} on <{name}>.",
                        line_of(text, key_start)
                    ));
                }
                element.attrs.push((
                    key.to_string(),
                    decode_entities(&text[value_start..value_start + value_len]),
                ));
                j = value_start + value_len + 1;
            }
            i = j;
            if self_closing {
                match stack.last_mut() {
                    Some(parent) => parent.children.push(element),
                    None if root.is_none() => root = Some(element),
                    None => return Err("XML: more than one root element".into()),
                }
            } else {
                if stack.len() >= MAX_DEPTH {
                    return Err("XML: nesting too deep".into());
                }
                stack.push(element);
            }
        }
    }
    if let Some(open) = stack.last() {
        return Err(format!("XML: element <{}> is not closed", open.name));
    }
    root.ok_or_else(|| "XML: no root element".to_string())
}

// ---------------------------------------------------------------------------
// Input export -> CiiRaw
// ---------------------------------------------------------------------------

/// CAESAR II's blank-field marker in XML exports.
const XML_BLANK: f64 = -1.0101;

fn is_blank(v: f64) -> bool {
    (v - XML_BLANK).abs() < 1e-4
}

/// Numeric attribute, `None` when absent, unparsable or blank.
fn given(el: &XmlElement, key: &str) -> Option<f64> {
    el.num(key).filter(|&v| !is_blank(v))
}

fn node_number(el: &XmlElement, key: &str) -> usize {
    given(el, key)
        .filter(|&v| v > 0.0)
        .map_or(0, |v| v.round() as usize)
}

/// Neutral-file restraint code for an XML restraint `TYPE` (see the module docs).
fn restraint_code(xml_type: i32) -> Option<i32> {
    match xml_type {
        0..=7 => Some(xml_type + 1),
        9 => Some(8),
        10 | 12 => Some(9),
        16..=18 => Some(xml_type - 3),
        31..=33 => Some(xml_type + 8),
        _ => None,
    }
}

/// XML restraint `TYPE`s whose direction cosines are a placeholder: guides and limit stops
/// exported with (0, 0, 1) whatever the pipe direction (see the module docs).
fn placeholder_cosines(xml_type: i32) -> bool {
    matches!(xml_type, 9 | 12)
}

fn rigid_code(name: &str) -> f64 {
    match name.trim() {
        "" | "Unspecified" => 0.0,
        "Valve" => 1.0,
        "Flange" => 2.0,
        "Flange Pair" => 3.0,
        _ => 99.0,
    }
}

/// `true` when the document is a CAESAR II XML input export.
pub fn is_caesar_input_xml(content: &str) -> bool {
    let head = &content[..content.len().min(4096)];
    head.contains("<CAESARII") && head.contains("XML_TYPE=\"Input\"")
}

fn line_of(text: &str, offset: usize) -> usize {
    text[..offset.min(text.len())].matches('\n').count() + 1
}

/// A finite decimal can round to an integer in binary64 or underflow to zero.
/// Check the source digits as well as the existing range. The exponent must
/// shift every nonzero digit out of the fractional part.
fn exact_id(text: &str, value: f64) -> bool {
    if value.fract() != 0.0 || value.abs() > u32::MAX as f64 {
        return false;
    }
    let text = text.trim();
    let (mantissa, exponent) = text.split_once(['e', 'E']).unwrap_or((text, "0"));
    let places = mantissa.split_once('.').map_or(0, |(_, s)| s.len());
    let Some(zeros) = mantissa
        .bytes()
        .rev()
        .filter(u8::is_ascii_digit)
        .position(|d| d != b'0')
    else {
        return true; // A zero mantissa remains zero for any exponent.
    };
    exponent
        .parse::<i64>()
        .is_ok_and(|shift| shift >= places as i64 - zeros as i64)
}

/// Check only the numeric attributes used on this record. Missing attributes and the
/// finite XML blank marker retain their normal meaning in `given`. In particular, a
/// corrupt pressure must never inherit the previous pressure or become zero.
fn check_input_numbers(text: &str, row: &XmlElement, keys: &[&str]) -> Result<(), String> {
    for key in keys {
        let Some(value) = row.attr(key) else {
            continue;
        };
        // These keys select a node, restraint, fitting or vector. Rounding a
        // fractional identifier can move a load to the wrong place.
        let discrete = matches!(
            *key,
            "FROM_NODE"
                | "TO_NODE"
                | "NODE"
                | "CNODE"
                | "NODE_NUM"
                | "BRANCHNODE"
                | "NODE1"
                | "NODE2"
                | "NODE3"
                | "NUMBER"
                | "TYPE"
        );
        if finite_number(value).is_some_and(|v| !discrete || is_blank(v) || exact_id(value, v)) {
            continue;
        }
        return Err(format!(
            "CAESAR II XML input line {}: invalid numeric attribute {key} on <{}>.",
            line_of(text, row.offset),
            row.name
        ));
    }
    Ok(())
}

const TEMPERATURE_KEYS: [&str; 9] = [
    "TEMP_EXP_C1",
    "TEMP_EXP_C2",
    "TEMP_EXP_C3",
    "TEMP_EXP_C4",
    "TEMP_EXP_C5",
    "TEMP_EXP_C6",
    "TEMP_EXP_C7",
    "TEMP_EXP_C8",
    "TEMP_EXP_C9",
];
const PRESSURE_KEYS: [&str; 9] = [
    "PRESSURE1",
    "PRESSURE2",
    "PRESSURE3",
    "PRESSURE4",
    "PRESSURE5",
    "PRESSURE6",
    "PRESSURE7",
    "PRESSURE8",
    "PRESSURE9",
];

fn check_element_numbers(text: &str, element: &XmlElement) -> Result<(), String> {
    check_input_numbers(
        text,
        element,
        &[
            "FROM_NODE",
            "TO_NODE",
            "DELTA_X",
            "DELTA_Y",
            "DELTA_Z",
            "DIAMETER",
            "WALL_THICK",
            "INSUL_THICK",
            "CORR_ALLOW",
            "MODULUS",
            "POISSONS",
            "PIPE_DENSITY",
            "INSUL_DENSITY",
            "FLUID_DENSITY",
        ],
    )?;
    check_input_numbers(text, element, &TEMPERATURE_KEYS)?;
    check_input_numbers(text, element, &PRESSURE_KEYS)?;
    for row in &element.children {
        let keys: &[&str] = match row.name.as_str() {
            "RESTRAINT" => &[
                "NODE",
                "TYPE",
                "STIFFNESS",
                "GAP",
                "FRIC_COEF",
                "CNODE",
                "XCOSINE",
                "YCOSINE",
                "ZCOSINE",
            ],
            "SIF" => &[
                "NODE",
                "TYPE",
                "BRANCHNODE",
                "SIF_IN",
                "SIF_OUT",
                "PAD_THK",
                "CROTCH",
            ],
            "FORCESMOMENTS" | "DISPLACEMENTS" => {
                let components = if row.name == "FORCESMOMENTS" {
                    ["NUMBER", "FX", "FY", "FZ", "MX", "MY", "MZ"]
                } else {
                    ["NUMBER", "DX", "DY", "DZ", "RX", "RY", "RZ"]
                };
                let mut seen = [false; 9];
                for vector in row.children_named("VECTOR") {
                    check_input_numbers(text, vector, &components)?;
                    if let Some(number @ 1..=9) = given(vector, "NUMBER").map(|v| v as usize) {
                        if seen[number - 1] {
                            return Err(format!(
                                "CAESAR II XML input line {}: duplicate VECTOR NUMBER {number} on <{}>.",
                                line_of(text, vector.offset),
                                row.name
                            ));
                        }
                        seen[number - 1] = true;
                    }
                }
                &["NODE_NUM"]
            }
            "BEND" => &[
                "RADIUS",
                "TYPE",
                "FITTINGTHICKNESS",
                "KFACTOR",
                "NUM_MITER",
                "NODE1",
                "NODE2",
                "NODE3",
                "ANGLE1",
                "ANGLE2",
                "ANGLE3",
            ],
            "RIGID" => &["WEIGHT"],
            "HANGER" => &["NODE", "COLD_LOAD", "HOT_LOAD", "NUM_HGR", "CNODE"],
            "ALLOWABLESTRESS" => {
                for case in row.children_named("CASE") {
                    check_input_numbers(text, case, &["HOT_ALLOW"])?;
                }
                &["COLD_ALLOW"]
            }
            _ => continue,
        };
        check_input_numbers(text, row, keys)?;
    }
    Ok(())
}

fn units_from_xml(
    text: &str,
    model: &XmlElement,
    warnings: &mut Vec<ImportWarning>,
) -> Result<([f64; 22], Vec<String>), String> {
    let units = model
        .child("UNITS")
        .ok_or("CAESAR II XML input has no UNITS block")?;
    let unit = |names: &[&str]| -> Result<(f64, String), String> {
        let el = names
            .iter()
            .find_map(|n| units.child(n))
            .ok_or_else(|| format!("CAESAR II XML UNITS lacks {}", names[0]))?;
        check_input_numbers(text, el, &["FACTOR"])?;
        let factor = el
            .num("FACTOR")
            .ok_or_else(|| format!("CAESAR II XML UNITS {} has no FACTOR", names[0]))?;
        Ok((factor, el.attr("LABEL").unwrap_or("").trim().to_string()))
    };
    let mut factors = [0.0; 22];
    let mut labels = vec!["XML".to_string(), String::new()];
    let order: [&[&str]; 21] = [
        &["LENGTH"],
        &["FORCE"],
        &["MASS-DYNAMICS", "MASS"],
        &["MOMENT-INPUT", "MOMENT"],
        &["MOMENT-OUTPUT", "MOMENT"],
        &["STRESS"],
        &["TEMP"],
        &["PRESSURE"],
        &["EMOD"],
        &["PDENS"],
        &["IDENS"],
        &["FDENS"],
        &["TRANS_STIFF"],
        &["ROTL_STIFF"],
        &["UNIF_LOAD"],
        &["G_LOAD"],
        &["WIND_LOAD"],
        &["ELEVATION"],
        &["COMPOUND_LENGTH"],
        &["DIAMETER"],
        &["THICKNESS"],
    ];
    let mut slot = 0;
    for names in order {
        let (factor, label) = unit(names)?;
        labels.push(label.clone());
        factors[slot] = factor;
        slot += 1;
        if names[0] == "TEMP" {
            // Neutral-file temperature conversion: user = English * scale + offset.
            let offset = match label.trim_end_matches('.') {
                "C" if (factor - 5.0 / 9.0).abs() < 1e-3 => -160.0 / 9.0,
                "F" if (factor - 1.0).abs() < 1e-6 => 0.0,
                _ => {
                    return Err(format!(
                    "CAESAR II XML temperature unit '{label}' (factor {factor}) is not supported"
                ))
                }
            };
            labels.push(label);
            factors[slot] = offset;
            slot += 1;
        }
    }
    debug_assert_eq!(slot, 22);
    if factors.iter().enumerate().any(|(k, &f)| k != 7 && f <= 0.0) {
        warnings.push(ImportWarning::new(
            "ciiXmlUnits",
            "A UNITS factor is not positive",
            None,
        ));
    }
    Ok((factors, labels))
}

/// An ambiguous size change in source coordinates. Matching the dimensions alone
/// does not establish what fitting the author intended.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReducerCandidate {
    pub from: usize,
    pub to: usize,
    pub inlet_od_mm: f64,
    pub outlet_od_mm: f64,
    pub length_mm: f64,
    pub eccentric: bool,
}

/// Options for reading a CAESAR II XML input export.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CaesarXmlOptions {
    /// Take elements whose length and size pair match ASME B16.9 Table 11 as reducers. The XML
    /// export drops reducer records, so this recovers them, but it also turns a run the modeller
    /// left as plain pipe into a reducer. Off by default: the model is read as entered, and the
    /// candidates are listed in a warning.
    pub infer_b169_reducers: bool,
    /// Only these directed source node pairs. Mutually exclusive with inferring all.
    pub reducer_elements: Vec<[usize; 2]>,
}

/// Map a CAESAR II XML input export onto the neutral-file structure, with the default
/// [`CaesarXmlOptions`].
pub fn parse_caesar_input_xml(text: &str) -> Result<CiiRaw, String> {
    parse_caesar_input_xml_with(text, CaesarXmlOptions::default())
}

/// Map a CAESAR II XML input export onto the neutral-file structure.
pub fn parse_caesar_input_xml_with(
    text: &str,
    options: CaesarXmlOptions,
) -> Result<CiiRaw, String> {
    input_model(text, &parse_xml(text)?, options, false)
}

fn input_model(
    text: &str,
    root: &XmlElement,
    options: CaesarXmlOptions,
    paired_review: bool,
) -> Result<CiiRaw, String> {
    if root.name != "CAESARII" || root.attr("XML_TYPE") != Some("Input") {
        return Err("Not a CAESAR II XML input export".into());
    }
    let model = root
        .child("PIPINGMODEL")
        .ok_or("CAESAR II XML input has no PIPINGMODEL")?;
    let mut warnings = Vec::new();
    check_input_numbers(text, model, &["NUMELT", "NUMISECT"])?;
    let (factors, unit_labels) = units_from_xml(text, model, &mut warnings)?;

    let mut raw = CiiRaw {
        version: root
            .attr("VERSION")
            .and_then(|v| v.trim().parse::<f64>().ok()),
        elements: Vec::new(),
        bends: Vec::new(),
        rigids: Vec::new(),
        restraints: Vec::new(),
        sifs: Vec::new(),
        displacements: Vec::new(),
        forces: Vec::new(),
        expansion_joints: Vec::new(),
        uniform_blocks: Vec::new(),
        uniform_loads: Vec::new(),
        wind_records: Vec::new(),
        allowables: Vec::new(),
        reducers: Vec::new(),
        hangers: Vec::new(),
        z_up: None,
        ambient: None,
        units: Some(factors),
        unit_labels,
        coords: Vec::new(),
        sections: BTreeMap::new(),
        format_warnings: Vec::new(),
    };

    let mut previous: Option<CiiElement> = None;
    let mut extended: BTreeMap<&str, usize> = BTreeMap::new();
    let mut materials: BTreeMap<String, usize> = BTreeMap::new();
    let mut restraint_codes_skipped: Vec<String> = Vec::new();
    for el in model.children_named("PIPINGELEMENT") {
        check_element_numbers(text, el)?;
        let line = line_of(text, el.offset);
        let carry = |key: &str, old: Option<f64>| given(el, key).or(old).unwrap_or(0.0);
        let prev = previous.as_ref();
        let temperatures: [f64; 9] =
            std::array::from_fn(|k| carry(TEMPERATURE_KEYS[k], prev.map(|p| p.temperatures[k])));
        let pressures: [f64; 9] =
            std::array::from_fn(|k| carry(PRESSURE_KEYS[k], prev.map(|p| p.pressures[k])));
        for key in [
            "HYDRO_PRESSURE",
            "REFRACTORY_DENSITY",
            "REFRACTORY_THK",
            "CLADDING_DEN",
            "CLADDING_THK",
            "INSUL_CLAD_UNIT_WEIGHT",
            "MILL_TOL_PLUS",
            "MILL_TOL_MINUS",
            "SEAM_WELD",
        ] {
            if given(el, key).is_some_and(|v| v != 0.0) {
                *extended.entry(key).or_default() += 1;
            }
        }
        if let Some(name) = el.attr("MATERIAL_NAME").filter(|n| !n.trim().is_empty()) {
            *materials.entry(name.trim().to_string()).or_default() += 1;
        }
        let mut element = CiiElement {
            index: raw.elements.len(),
            line,
            from: node_number(el, "FROM_NODE"),
            to: node_number(el, "TO_NODE"),
            delta: ["DELTA_X", "DELTA_Y", "DELTA_Z"].map(|k| given(el, k).unwrap_or(0.0)),
            od: carry("DIAMETER", prev.map(|p| p.od)),
            wall: carry("WALL_THICK", prev.map(|p| p.wall)),
            insulation: carry("INSUL_THICK", prev.map(|p| p.insulation)),
            corrosion: carry("CORR_ALLOW", prev.map(|p| p.corrosion)),
            temperatures,
            pressures,
            modulus: carry("MODULUS", prev.map(|p| p.modulus)),
            poisson: carry("POISSONS", prev.map(|p| p.poisson)),
            pipe_density: carry("PIPE_DENSITY", prev.map(|p| p.pipe_density)),
            insulation_density: carry("INSUL_DENSITY", prev.map(|p| p.insulation_density)),
            fluid_density: carry("FLUID_DENSITY", prev.map(|p| p.fluid_density)),
            aux: CiiAuxPointers::default(),
        };
        if element.from == 0 || element.to == 0 {
            raw.format_warnings.push(ImportWarning::new(
                "ciiElementFields",
                format!(
                    "ELEMENTS record {} has no FROM_NODE/TO_NODE",
                    raw.elements.len() + 1
                ),
                Some(line),
            ));
        }

        let restraints: Vec<_> = el.children_named("RESTRAINT").collect();
        if !restraints.is_empty() {
            let mut block = Vec::new();
            for r in restraints {
                let node = node_number(r, "NODE");
                // Empty slots have neither a node nor a type. A partial
                // declaration cannot establish coverage of a reaction sum.
                let kind = given(r, "TYPE");
                if node == 0 {
                    if let Some(kind) = kind {
                        restraint_codes_skipped.push(format!("missing NODE for TYPE {kind}"));
                    }
                    continue;
                }
                let Some(xml_type) = kind.map(|t| t.round() as i32) else {
                    restraint_codes_skipped.push(format!("{node} TYPE missing"));
                    continue;
                };
                let Some(code) = restraint_code(xml_type) else {
                    restraint_codes_skipped.push(format!("{node} TYPE {xml_type}"));
                    continue;
                };
                block.push(CiiRestraint {
                    node,
                    restraint_type: code,
                    stiffness: given(r, "STIFFNESS").unwrap_or(0.0),
                    gap: given(r, "GAP").unwrap_or(0.0),
                    friction: given(r, "FRIC_COEF").unwrap_or(0.0),
                    connecting_node: node_number(r, "CNODE"),
                    cosines: if placeholder_cosines(xml_type) {
                        [0.0; 3]
                    } else {
                        ["XCOSINE", "YCOSINE", "ZCOSINE"].map(|k| given(r, k).unwrap_or(0.0))
                    },
                    tag: r.attr("TAG").unwrap_or("").to_string(),
                });
            }
            raw.restraints.push(block);
            element.aux.restraint = raw.restraints.len();
        }

        let sifs: Vec<_> = el.children_named("SIF").collect();
        if !sifs.is_empty() {
            let block = sifs
                .iter()
                .filter_map(|s| {
                    let node = node_number(s, "NODE");
                    (node > 0).then(|| CiiSif {
                        node,
                        sif_type: given(s, "TYPE").map_or(0, |t| t.round() as i32),
                        stated: intersections::stated(s),
                    })
                })
                .collect();
            raw.sifs.push(block);
            element.aux.sif = raw.sifs.len();
        }

        let forces: Vec<_> = el.children_named("FORCESMOMENTS").collect();
        if !forces.is_empty() {
            let mut pair: Vec<CiiForce> = forces
                .iter()
                .take(2)
                .map(|f| CiiForce {
                    node: node_number(f, "NODE_NUM"),
                    vectors: (1..=9)
                        .map(|n| {
                            f.children_named("VECTOR")
                                .find(|v| v.num("NUMBER") == Some(n as f64))
                                .map_or([0.0; 6], |v| {
                                    ["FX", "FY", "FZ", "MX", "MY", "MZ"]
                                        .map(|k| given(v, k).unwrap_or(0.0))
                                })
                        })
                        .collect(),
                })
                .collect();
            if forces.len() > 2 {
                raw.format_warnings.push(ImportWarning::new(
                    "ciiXmlForces",
                    "More than two FORCESMOMENTS records on one element; kept the first two",
                    Some(line),
                ));
            }
            while pair.len() < 2 {
                pair.push(CiiForce {
                    node: 0,
                    vectors: vec![[0.0; 6]; 9],
                });
            }
            raw.forces.extend(pair);
            element.aux.force = raw.forces.len() / 2;
        }

        // Imposed displacements, two records per element as in the neutral file: a blank
        // component is free, a given one (zero included) is imposed.
        let displacements: Vec<_> = el.children_named("DISPLACEMENTS").take(2).collect();
        if displacements.iter().any(|d| node_number(d, "NODE_NUM") > 0) {
            // Only vectors mapped into the neutral representation can collide
            // with its free-DOF marker. A supplied XML value would become a
            // held zero. Unmapped records are handled by ReviewLoads.
            for d in displacements.iter().filter(|d| node_number(d, "NODE_NUM") > 0) {
                for vector in d.children_named("VECTOR") {
                    if !given(vector, "NUMBER").is_some_and(|n| (1.0..=9.0).contains(&n)) {
                        continue;
                    }
                    for key in ["DX", "DY", "DZ", "RX", "RY", "RZ"] {
                        if given(vector, key).is_some_and(|v| !crate::cii::displacement_specified(v)) {
                            return Err(format!(
                                "CAESAR II XML input line {}: {key} conflicts with the neutral free-DOF marker. Check displacement units and values.",
                                line_of(text, vector.offset)
                            ));
                        }
                    }
                }
            }
            let mut pair: Vec<CiiDisplacement> = displacements
                .iter()
                .map(|d| {
                    let mut held = [false; 6];
                    let vectors: Vec<[f64; 6]> = (1..=9)
                        .map(|n| {
                            let v = d
                                .children_named("VECTOR")
                                .find(|v| v.num("NUMBER") == Some(n as f64));
                            let mut out = [FREE_DOF; 6];
                            for (k, key) in ["DX", "DY", "DZ", "RX", "RY", "RZ"].iter().enumerate()
                            {
                                if let Some(value) = v.and_then(|v| given(v, key)) {
                                    out[k] = value;
                                    held[k] = true;
                                }
                            }
                            out
                        })
                        .collect();
                    let moved = vectors.iter().flatten().any(|&v| v != 0.0 && v != FREE_DOF);
                    CiiDisplacement {
                        node: node_number(d, "NODE_NUM"),
                        held,
                        moved,
                        vectors,
                    }
                })
                .collect();
            while pair.len() < 2 {
                pair.push(CiiDisplacement {
                    node: 0,
                    held: [false; 6],
                    moved: false,
                    vectors: vec![[FREE_DOF; 6]; 9],
                });
            }
            raw.displacements.extend(pair);
            element.aux.displacement = raw.displacements.len() / 2;
        }

        for child in &el.children {
            match child.name.as_str() {
                "RESTRAINT" | "SIF" | "FORCESMOMENTS" | "DISPLACEMENTS" => {}
                "BEND" => {
                    let nodes = (1..=3)
                        .filter_map(|k| {
                            let node = node_number(child, &format!("NODE{k}"));
                            (node > 0).then(|| CiiBendNode {
                                angle: given(child, &format!("ANGLE{k}")).unwrap_or(0.0),
                                node,
                            })
                        })
                        .collect();
                    raw.bends.push(CiiBend {
                        radius: given(child, "RADIUS").unwrap_or(0.0),
                        bend_type: given(child, "TYPE").unwrap_or(0.0),
                        auxiliary_parameters: given(child, "FITTINGTHICKNESS")
                            .is_some_and(|v| v != 0.0),
                        flexibility_factor: given(child, "KFACTOR").filter(|&k| k > 0.0),
                        miter_joints: given(child, "NUM_MITER")
                            .filter(|&n| n >= 1.0)
                            .map(|n| n.round() as u32),
                        nodes,
                    });
                    element.aux.bend = raw.bends.len();
                }
                "RIGID" => {
                    raw.rigids.push(CiiRigid {
                        weight: given(child, "WEIGHT").unwrap_or(0.0),
                        rigid_type: rigid_code(child.attr("TYPE").unwrap_or("")),
                    });
                    element.aux.rigid = raw.rigids.len();
                }
                "HANGER" => {
                    let node = node_number(child, "NODE");
                    if node > 0 {
                        raw.hangers.push(CiiHanger {
                            node,
                            rate: 0.0,
                            cold_load: given(child, "COLD_LOAD").unwrap_or(0.0),
                            hot_load: given(child, "HOT_LOAD").unwrap_or(0.0),
                            count: given(child, "NUM_HGR")
                                .filter(|&n| n >= 1.0)
                                .map_or(1, |n| n.round() as usize),
                            connecting_node: node_number(child, "CNODE"),
                            tag: child.attr("TAG").unwrap_or("").to_string(),
                        });
                    } else if ["NODE", "COLD_LOAD", "HOT_LOAD", "NUM_HGR"]
                        .iter()
                        .any(|key| given(child, key).is_some())
                        || given(child, "CNODE").is_some_and(|v| v != 0.0)
                        || child.attr("TAG").is_some_and(|tag| !tag.trim().is_empty())
                    {
                        // A zero load is data. CNODE = 0 alone means no link, as in node_number.
                        // A dropped spring changes stiffness even in cases without an H term.
                        let line = line_of(text, child.offset);
                        let reason = "HANGER data requires a positive NODE.";
                        if paired_review {
                            return Err(format!("CAESAR II XML input line {line}: {reason}"));
                        }
                        raw.format_warnings.push(ImportWarning::new(
                            "ciiRestraintSkipped",
                            format!("{reason} Hanger skipped."),
                            Some(line),
                        ));
                    }
                }
                "ALLOWABLESTRESS" => {
                    let hot = child
                        .children_named("CASE")
                        .find_map(|c| given(c, "HOT_ALLOW"))
                        .unwrap_or(0.0);
                    raw.allowables.push(CiiAllowable {
                        sc: given(child, "COLD_ALLOW").unwrap_or(0.0),
                        sh: hot,
                        values: Vec::new(),
                    });
                    element.aux.allowable = raw.allowables.len();
                }
                "FLANGES" => element.aux.flange = 1,
                other => {
                    *raw.sections.entry(other.to_string()).or_default() += 1;
                }
            }
        }
        previous = Some(element.clone());
        raw.elements.push(element);
    }

    if let Some(n) = model.num("NUMELT") {
        if n.round() as usize != raw.elements.len() {
            raw.format_warnings.push(ImportWarning::new(
                "ciiRecordCount",
                format!(
                    "ELEMENTS has {} records; NUMELT says {n}",
                    raw.elements.len()
                ),
                None,
            ));
        }
    }
    if !extended.is_empty() {
        raw.format_warnings.push(ImportWarning::new(
            "ciiElementOptions",
            format!(
                "Element data outside the structural import: {}",
                extended
                    .iter()
                    .map(|(k, n)| format!("{k} ({n})"))
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
            None,
        ));
    }
    if !materials.is_empty() {
        raw.format_warnings.push(ImportWarning::new(
            "ciiXmlMaterial",
            format!(
                "Source materials (the import assigns its default material): {}",
                materials.keys().cloned().collect::<Vec<_>>().join(", ")
            ),
            None,
        ));
    }
    if !restraint_codes_skipped.is_empty() {
        raw.format_warnings.push(ImportWarning::new(
            "ciiRestraintSkipped",
            format!(
                "XML restraint TYPE codes without a verified mapping skipped: {}",
                restraint_codes_skipped.join(", ")
            ),
            None,
        ));
    }
    let sif_records: Vec<&XmlElement> = model
        .children_named("PIPINGELEMENT")
        .flat_map(|el| el.children_named("SIF"))
        .collect();
    intersections::report(&mut raw, &sif_records, model.num("NUMISECT") == Some(0.));
    apply_reducer_choices(&mut raw, &factors, options)?;
    raw.format_warnings.extend(warnings);
    raw.format_warnings.push(ImportWarning::new(
        "ciiXmlInput",
        "Read from a CAESAR II XML input export; blank element fields repeat the previous element",
        None,
    ));
    Ok(raw)
}

/// ASME B16.9-2012 Table 11 (Dimensions of Reducers), NPS 3/4 to 34: outside diameter of the
/// large end, the smallest small-end outside diameter listed with it, and the end-to-end
/// length H, all in mm. The table's larger sizes are not read.
const B169_REDUCERS: [(f64, f64, f64); 25] = [
    (26.7, 17.3, 38.0),
    (33.4, 21.3, 51.0),
    (42.2, 21.3, 51.0),
    (48.3, 21.3, 64.0),
    (60.3, 26.7, 76.0),
    (73.0, 33.4, 89.0),
    (88.9, 42.2, 89.0),
    (101.6, 42.2, 102.0),
    (114.3, 48.3, 102.0),
    (141.3, 60.3, 127.0),
    (168.3, 73.0, 140.0),
    (219.1, 101.6, 152.0),
    (273.0, 114.3, 178.0),
    (323.8, 141.3, 203.0),
    (355.6, 168.3, 330.0),
    (406.4, 219.1, 356.0),
    (457.0, 273.0, 381.0),
    (508.0, 323.8, 508.0),
    (559.0, 355.4, 508.0),
    (610.0, 406.4, 508.0),
    (660.0, 457.0, 610.0),
    (711.0, 457.0, 610.0),
    (762.0, 508.0, 610.0),
    (813.0, 610.0, 610.0),
    (864.0, 610.0, 610.0),
];

/// Same pipe size within the rounding of metric outside diameters: ASME B36.10M (Foreword)
/// rounds those of 16 in. and smaller to the nearest 0.1 mm, larger ones to the millimetre.
fn same_od_mm(a: f64, b: f64) -> bool {
    let rounding = if a.min(b) <= 406.5 { 0.06 } else { 0.6 };
    (a - b).abs() <= rounding
}

/// Nominal length for a size pair in the XML importer. This lookup does not
/// establish that an element is a reducer. The importer also checks connectivity,
/// direction, length and offset before allowing a split.
pub fn reducer_table_length_mm(d1: f64, d2: f64) -> Option<f64> {
    if !d1.is_finite() || !d2.is_finite() || same_od_mm(d1, d2) {
        return None;
    }
    let &(_, smallest, h) = B169_REDUCERS
        .iter()
        .find(|&&(large, _, _)| same_od_mm(d1.max(d2), large))?;
    (d1.min(d2) >= smallest - 0.06).then_some(h)
}

/// The XML export carries no reducer records (no `REDUCER` element and no reducer count in
/// `PIPINGMODEL`), so a reducer arrives as a plain element followed by a smaller pipe. An
/// element is taken for an ASME B16.9 reducer, and given the neutral file's reducer record
/// (far-end diameter and wall of the next element), when
/// * it is straight pipe (no bend, rigid, expansion joint) and the next element, the only one
///   leaving its far node and the only other one meeting there, has another outside diameter,
///   the two being a size pair B16.9 Table 11 lists (either end first: a reducer is laid in
///   either flow direction);
/// * its length along the next element is the table's end-to-end length H (±1 mm), and its
///   offset across it is nil (concentric) or `(D1 − D2)/2` (eccentric, flat side), ±1 mm.
///
/// Reject stale or ambiguous choices rather than silently changing other elements.
fn apply_reducer_choices(
    raw: &mut CiiRaw,
    factors: &[f64; 22],
    options: CaesarXmlOptions,
) -> Result<(), String> {
    let mut selected = std::collections::BTreeSet::new();
    for pair in options.reducer_elements {
        if options.infer_b169_reducers {
            return Err("Choose either inferB169Reducers or reducerElements, not both".into());
        }
        if !selected.insert(pair) {
            return Err(format!("Duplicate reducer element {}-{}", pair[0], pair[1]));
        }
    }
    let mm = |v: f64, slot: usize| v / factors[slot] * 25.4;
    let mut taken = Vec::new();
    let mut kept = Vec::new();
    let mut candidates = Vec::new();
    for k in 0..raw.elements.len() {
        let e = &raw.elements[k];
        let aux = &e.aux;
        if aux.bend != 0 || aux.rigid != 0 || aux.expansion_joint != 0 || aux.reducer != 0 {
            continue;
        }
        let leaving: Vec<_> = raw.elements.iter().filter(|n| n.from == e.to).collect();
        let meeting = raw.elements.iter().filter(|n| n.to == e.to).count();
        let ([next], 1) = (leaving.as_slice(), meeting) else {
            continue;
        };
        let (d1, d2) = (mm(e.od, 20), mm(next.od, 20));
        let (large_od, small_od) = (d1.max(d2), d1.min(d2));
        let Some(h) = reducer_table_length_mm(d1, d2) else {
            continue;
        };
        let delta = e.delta.map(|v| mm(v, 0));
        let axis_len = next.delta.iter().map(|v| v * v).sum::<f64>().sqrt();
        if axis_len == 0.0 {
            continue;
        }
        let axis = next.delta.map(|v| v / axis_len);
        let along: f64 = (0..3).map(|i| delta[i] * axis[i]).sum();
        let across = (0..3)
            .map(|i| delta[i] - along * axis[i])
            .map(|v| v * v)
            .sum::<f64>()
            .sqrt();
        let eccentric = (across - 0.5 * (large_od - small_od)).abs() <= 1.0;
        if (along - h).abs() > 1.0 || !(across <= 1.0 || eccentric) {
            continue;
        }
        let (od, wall) = (next.od, next.wall);
        let label = format!(
            "{}-{} ({:.1} x {:.1} mm{})",
            e.from,
            e.to,
            d1,
            d2,
            if across > 1.0 { ", eccentric" } else { "" }
        );
        if !options.infer_b169_reducers && !selected.remove(&[e.from, e.to]) {
            kept.push(label);
            candidates.push(ReducerCandidate {
                from: e.from,
                to: e.to,
                inlet_od_mm: d1,
                outlet_od_mm: d2,
                length_mm: along,
                eccentric: across > 1.0,
            });
            continue;
        }
        taken.push(label);
        raw.reducers.push(CiiReducer {
            od,
            wall,
            transition_parameters: false,
        });
        raw.elements[k].aux.reducer = raw.reducers.len();
    }
    if let Some([from, to]) = selected.first() {
        return Err(format!(
            "Element {from}-{to} is not a B16.9 reducer candidate in this input"
        ));
    }
    if !kept.is_empty() {
        let mut warning = ImportWarning::new(
            "ciiXmlReducerCandidates",
            format!(
                "XML omits reducer records. B16.9 size changes kept as plain pipe: {}",
                kept.join(", ")
            ),
            None,
        );
        warning.reducer_candidates = candidates;
        raw.format_warnings.push(warning);
    }
    if !taken.is_empty() {
        raw.format_warnings.push(ImportWarning::new(
            "ciiXmlReducerInferred",
            format!(
                "XML omits reducer records. Inferred B16.9 reducers from dimensions: {}",
                taken.join(", ")
            ),
            None,
        ));
    }
    Ok(())
}

/// Import a CAESAR II XML input export into a [`piping_ir::PipingNetwork`].
pub fn import_caesar_input_xml(text: &str) -> Result<ImportResult, String> {
    import_cii_raw(parse_caesar_input_xml(text)?)
}

/// Import a CAESAR II XML input export with explicit [`CaesarXmlOptions`].
pub fn import_caesar_input_xml_with(
    text: &str,
    options: CaesarXmlOptions,
) -> Result<ImportResult, String> {
    import_cii_raw(parse_caesar_input_xml_with(text, options)?)
}

// ---------------------------------------------------------------------------
// Output export
// ---------------------------------------------------------------------------

/// Nodal displacement of one load case, global CAESAR II axes, SI.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CaesarDisplacement {
    pub translation_m: [f64; 3],
    pub rotation_rad: [f64; 3],
}

/// Load on one restraint, global CAESAR II axes, SI, as printed (load on the restraint).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CaesarRestraintLoad {
    pub node: usize,
    pub restraint_type: String,
    pub force_n: [f64; 3],
    pub moment_nm: [f64; 3],
}

/// Stresses at the two ends of one element, Pa (`[from, to]`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CaesarElementStress {
    pub from: usize,
    pub to: usize,
    pub axial_pa: [f64; 2],
    pub bending_pa: [f64; 2],
    pub torsion_pa: [f64; 2],
    pub hoop_pa: [f64; 2],
    pub code_pa: [f64; 2],
    pub allowable_pa: [f64; 2],
    pub sif_in: [f64; 2],
    pub sif_out: [f64; 2],
}

/// Global-axis forces and moments CAESAR II applies to one element at its two ends, N and
/// N m (`[from, to]`), from its GLOBAL_FORCE_REPORT.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CaesarElementForce {
    pub from: usize,
    pub to: usize,
    pub force_n: [[f64; 3]; 2],
    pub moment_nm: [[f64; 3]; 2],
}

/// One load case of a CAESAR II output export.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CaesarCase {
    /// Full label, e.g. `CASE 3 (OPE) W+T1+P1+H`.
    pub label: String,
    pub number: Option<u32>,
    /// Stress type in parentheses: OPE, SUS, EXP, OCC, HYD...
    pub kind: String,
    /// Load components (`W+T1+P1+H`) or combination (`L5=L3-L4`).
    pub definition: String,
    pub displacements: BTreeMap<usize, CaesarDisplacement>,
    pub restraints: Vec<CaesarRestraintLoad>,
    pub stresses: Vec<CaesarElementStress>,
    /// CODE attributes on this stress report and its printed elements.
    #[serde(default, skip_serializing_if = "std::collections::BTreeSet::is_empty")]
    pub stress_codes: std::collections::BTreeSet<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub forces: Vec<CaesarElementForce>,
}

/// Spring hanger selected by CAESAR II's hanger design.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CaesarHanger {
    pub node: usize,
    pub count: usize,
    pub rate_n_m: f64,
    pub hot_load_n: f64,
    pub installed_load_n: f64,
    pub vertical_movement_m: f64,
}

/// Results of a CAESAR II XML output export.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct CaesarOutput {
    pub cases: Vec<CaesarCase>,
    pub hangers: Vec<CaesarHanger>,
    /// Load-case labels whose reports appeared more than once (only the first is kept).
    pub repeated_cases: Vec<String>,
}

// Exact SI value of one CAESAR II internal (English) unit.
const SI_IN: f64 = 0.0254;
const SI_LBF: f64 = 4.448_221_615_260_5;
const SI_IN_LBF: f64 = SI_IN * SI_LBF;
const SI_PSI: f64 = SI_LBF / (SI_IN * SI_IN);

/// SI factor of a printed value: `value / cnvcon` is the English value, times `si_english`.
/// CNVCON is printed rounded (e.g. 4.448 for N per lbf), so a factor within 0.1% of a
/// power of ten is the exact metric unit it stands for.
fn si_factor(cnvcon: f64, si_english: f64) -> f64 {
    let factor = si_english / cnvcon;
    let decade = 10f64.powf(factor.log10().round());
    if ((factor / decade) - 1.0).abs() < 1e-3 {
        decade
    } else {
        factor
    }
}

fn cnvcon(el: &XmlElement, key: &str) -> Result<f64, String> {
    el.num(key)
        .filter(|&c| c > 0.0)
        .ok_or_else(|| format!("CAESAR II XML output: <{}> lacks a positive {key}", el.name))
}

fn parse_case_label(label: &str) -> (Option<u32>, String, String) {
    let number = label
        .strip_prefix("CASE ")
        .and_then(|rest| rest.split_whitespace().next())
        .and_then(|n| n.parse().ok());
    let (kind, definition) = match (label.find('('), label.find(')')) {
        (Some(a), Some(b)) if b > a => (
            label[a + 1..b].trim().to_string(),
            label[b + 1..].trim().to_string(),
        ),
        _ => (String::new(), label.to_string()),
    };
    (number, kind, definition)
}

fn pair(el: &XmlElement, child: &str, factor: f64) -> [f64; 2] {
    el.child(child).map_or([0.0; 2], |c| {
        [
            c.num("FROM").unwrap_or(0.0) * factor,
            c.num("TO").unwrap_or(0.0) * factor,
        ]
    })
}

/// Parse a CAESAR II XML output export (displacements, restraint loads, element stresses
/// per load case and the hanger table), converted to SI.
pub fn parse_caesar_output_xml(text: &str) -> Result<CaesarOutput, String> {
    read_output(&parse_xml(text)?, false)
}

/// The guide replay cannot treat a missing or malformed restraint field as a zero.
/// Verify only the selected groups, before using the ordinary importer's defaults.
/// Explicit CAESAR blank markers are valid zeros for optional fields.
pub fn verify_guide_records(
    input: &str,
    nodes: &std::collections::BTreeSet<usize>,
) -> Result<(), String> {
    let source = parse_xml(input)?;
    let model = source.child("PIPINGMODEL").ok_or("Missing PIPINGMODEL")?;
    let mut counts = std::collections::BTreeMap::<usize, usize>::new();
    for row in model.children_named("PIPINGELEMENT").flat_map(|e| e.children_named("RESTRAINT")) {
        let node = node_number(row, "NODE");
        if !nodes.contains(&node) {
            continue;
        }
        *counts.entry(node).or_default() += 1;
        let valid = |name: &str| row.num(name).is_some()
            && row.attrs.iter().filter(|(k, _)| k == name).count() == 1;
        if !["NODE", "TYPE", "GAP", "FRIC_COEF", "STIFFNESS", "CNODE", "XCOSINE", "YCOSINE", "ZCOSINE"]
            .into_iter().all(valid)
            || row.num("NODE") != Some(node as f64)
            || !matches!(row.num("TYPE"), Some(2.0 | 7.0 | 10.0))
            || given(row,"CNODE").is_some_and(|v| v != 0.0)
            || (row.num("TYPE") == Some(2.0) && given(row, "FRIC_COEF").is_none())
        {
            return Err(format!("Incomplete or ambiguous XML restraint at bilateral guide N{node}."));
        }
    }
    if nodes.iter().any(|n| counts.get(n) != Some(&3)) {
        return Err("Expected exactly three XML restraints per bilateral guide.".into());
    }
    Ok(())
}

/// Check the job identifiers before matching individual result records. File names
/// may carry different CAESAR internal file extensions for input and output.
pub fn parse_review_pair(
    input: &str,
    output: &str,
    options: CaesarXmlOptions,
) -> Result<(CiiRaw, CaesarOutput, bool), String> {
    read_pair(input, output, options, false, None)
}

/// Read the original XML load fields before blank and zero become indistinguishable.
pub fn review_pair_with_loads(
    input: &str,
    output: &str,
    options: CaesarXmlOptions,
) -> Result<(CiiRaw, CaesarOutput, bool, ReviewLoads), String> {
    let mut loads = ReviewLoads::default();
    let (raw, output, zero) = read_pair(input, output, options, false, Some(&mut loads))?;
    Ok((raw, output, zero, loads))
}

/// Geometry replay uses the same checked case records as the stress comparison.
/// It has a narrower unit contract for the printed motions and restraint forces.
pub fn geometry_reference(
    input: &str,
    output: &str,
) -> Result<(CaesarOutput, Vec<ImportWarning>), String> {
    geometry_reference_with_loads(input, output).map(|(out, warnings, _)| (out, warnings))
}

/// Preserve the source fields and check their actual destinations before
/// geometry replay chooses a case. A zero movement can still restrain a DOF.
pub fn geometry_reference_with_loads(
    input: &str,
    output: &str,
) -> Result<(CaesarOutput, Vec<ImportWarning>, ReviewLoads), String> {
    let mut loads = ReviewLoads::default();
    let (raw, mut result, _) =
        read_pair(input, output, CaesarXmlOptions::default(), true, Some(&mut loads))?;
    result
        .cases
        .retain(|case| !case.displacements.is_empty() || !case.restraints.is_empty());
    if result
        .cases
        .iter()
        .any(|case| case.number.is_none() || case.kind.is_empty())
    {
        return Err("Unreadable load case in geometry comparison.".into());
    }
    // Import checks source layout warnings, including missing pipe endpoints.
    // Preserve the original diagnostics for both validation and the geometry reader.
    let mut warnings = raw.format_warnings.clone();
    let imported = loads.import(raw)?;
    warnings.extend(
        imported
            .warnings
            .into_iter()
            .filter(|w| w.code == "ciiBendStationReview"),
    );
    Ok((result, warnings, loads))
}

fn read_pair(
    input: &str,
    output: &str,
    options: CaesarXmlOptions,
    geometry: bool,
    loads: Option<&mut ReviewLoads>,
) -> Result<(CiiRaw, CaesarOutput, bool), String> {
    fn job(root: &XmlElement) -> Option<String> {
        let name = root
            .child("PIPINGMODEL")?
            .attr("JOBNAME")?
            .trim()
            .rsplit(['/', '\\'])
            .next()?;
        let base = name
            .rsplit_once("._")
            .filter(|(_, ext)| ext.len() == 1)
            .map_or(name, |(base, _)| base);
        (!base.is_empty()).then(|| base.to_ascii_lowercase())
    }
    let source = parse_xml(input)?;
    review::check_model(&source)?;
    let mut raw = input_model(input, &source, options, true)?;
    if let Some(loads) = loads {
        *loads = ReviewLoads::read(source.child("PIPINGMODEL").ok_or("Missing PIPINGMODEL")?)?;
    }
    let input_job = job(&source);
    let zero_intersections =
        source.child("PIPINGMODEL").and_then(|m| m.num("NUMISECT")) == Some(0.);
    drop(source);
    let target = parse_xml(output)?;
    review::check_model(&target)?;
    if geometry {
        review::check_geometry_units(target.child("PIPINGMODEL").ok_or("Missing PIPINGMODEL")?)?;
    }
    let out = read_output(&target, true)?;
    let mut numbers = std::collections::BTreeSet::new();
    if out
        .cases
        .iter()
        .filter_map(|c| c.number)
        .any(|n| !numbers.insert(n))
    {
        return Err("The same case number has more than one definition.".into());
    }
    if out.cases.is_empty() || out.cases.len() > 512 {
        return Err("Expected 1 to 512 output cases.".into());
    }
    match (input_job, job(&target)) {
        (Some(a), Some(b)) if a != b => {
            return Err("Input and output JOBNAME differ. Select exports from the same job.".into())
        }
        (Some(_), Some(_)) => (),
        _ => raw.format_warnings.push(ImportWarning::new(
            "ciiXmlJobUnknown",
            "Missing JOBNAME. Confirm that both exports describe the same job and revision.",
            None,
        )),
    }
    Ok((raw, out, zero_intersections))
}

fn read_output(root: &XmlElement, strict: bool) -> Result<CaesarOutput, String> {
    use output_units::Quantity;
    if root.name != "CAESARII" || root.attr("XML_TYPE") != Some("Output") {
        return Err("Not a CAESAR II XML output export".into());
    }
    let model = root
        .child("PIPINGMODEL")
        .ok_or("CAESAR II XML output has no PIPINGMODEL")?;
    if strict {
        review::validate(model)?;
    }
    let mut out = CaesarOutput::default();
    let mut seen: BTreeMap<String, usize> = BTreeMap::new();
    let mut case_index = |label: &str, out: &mut CaesarOutput| -> usize {
        *seen.entry(label.to_string()).or_insert_with(|| {
            let (number, kind, definition) = parse_case_label(label);
            out.cases.push(CaesarCase {
                label: label.to_string(),
                number,
                kind,
                definition,
                displacements: BTreeMap::new(),
                restraints: Vec::new(),
                stresses: Vec::new(),
                stress_codes: Default::default(),
                forces: Vec::new(),
            });
            out.cases.len() - 1
        })
    };
    let mut filled: BTreeMap<(&str, &str), &XmlElement> = BTreeMap::new();
    for report in &model.children {
        let Some(label) = report.attr("LOADCASE") else {
            if report.name == "HANGER_REPORT" {
                for h in report.children_named("HANGER") {
                    let load = Quantity::Force.scale(h, "LOAD_UNITS", "LOAD_CNVCON")?;
                    let length = Quantity::Length.scale(h, "MOVEMENT_UNITS", "MOVEMENT_CNVCON")?;
                    let rate = Quantity::Rate.scale(h, "SPRING_UNITS", "SPRING_CNVCON")?;
                    out.hangers.push(CaesarHanger {
                        node: node_number(h, "NODE"),
                        count: h
                            .num("NUMREQUIRED")
                            .map_or(1, |n| n.round().max(1.0) as usize),
                        rate_n_m: h.num("SPRING_RATE").unwrap_or(0.0) * rate,
                        hot_load_n: h.num("HOT_LOAD").unwrap_or(0.0) * load,
                        installed_load_n: h.num("TH_INSTALL_LOAD").unwrap_or(0.0) * load,
                        vertical_movement_m: h.num("VERT_MOVEMENT").unwrap_or(0.0) * length,
                    });
                }
            }
            continue;
        };
        if strict
            && !matches!(
                report.name.as_str(),
                "DISPLACEMENT_REPORT"
                    | "RESTRAINT_REPORT"
                    | "STRESS_REPORT"
                    | "GLOBAL_FORCE_REPORT"
            )
        {
            continue;
        }
        let label = label.trim();
        let key = (label, report.name.as_str());
        if let Some(first) = filled.get(&key) {
            if strict && !review::same_report(first, report) {
                let case = parse_case_label(label)
                    .0
                    .map(|n| format!(" for case {n}"))
                    .unwrap_or_default();
                return Err(format!(
                    "{}: conflicting copies{case}. Export a single report per load case.",
                    report.name
                ));
            }
            if !out.repeated_cases.iter().any(|s| s == label) {
                out.repeated_cases.push(label.to_string());
            }
            continue;
        }
        let index = case_index(label, &mut out);
        let case = &mut out.cases[index];
        match report.name.as_str() {
            "DISPLACEMENT_REPORT" => {
                for node in report.children_named("NODE") {
                    let id = node_number(node, "NUMBER");
                    let (Some(t), Some(r)) = (node.child("TRANSLATIONS"), node.child("ROTATIONS"))
                    else {
                        continue;
                    };
                    let length = Quantity::Length.scale(t, "UNITS", "CNVCON")?;
                    let degrees = r
                        .attr("UNITS")
                        .is_none_or(|u| u.trim().trim_end_matches('.') == "deg");
                    let angle = if degrees { 1f64.to_radians() } else { 1.0 };
                    case.displacements.insert(
                        id,
                        CaesarDisplacement {
                            translation_m: ["DX", "DY", "DZ"]
                                .map(|k| t.num(k).unwrap_or(0.0) * length),
                            rotation_rad: ["RX", "RY", "RZ"]
                                .map(|k| r.num(k).unwrap_or(0.0) * angle),
                        },
                    );
                }
            }
            "RESTRAINT_REPORT" => {
                for r in report.children_named("RESTRAINT") {
                    let (Some(f), Some(m)) = (r.child("FORCES"), r.child("MOMENTS")) else {
                        continue;
                    };
                    let force = Quantity::Force.scale(f, "UNITS", "CNVCON")?;
                    let moment = Quantity::Moment.scale(m, "UNITS", "CNVCON")?;
                    case.restraints.push(CaesarRestraintLoad {
                        node: node_number(r, "NODE"),
                        restraint_type: r.attr("TYPE").unwrap_or("").trim().to_string(),
                        force_n: ["FX", "FY", "FZ"].map(|k| f.num(k).unwrap_or(0.0) * force),
                        moment_nm: ["MX", "MY", "MZ"].map(|k| m.num(k).unwrap_or(0.0) * moment),
                    });
                }
            }
            "STRESS_REPORT" => {
                for source in std::iter::once(report).chain(report.children_named("ELEMENT")) {
                    if let Some(code) = source.attr("CODE").map(str::trim).filter(|s| !s.is_empty()) {
                        case.stress_codes.insert(code.to_string());
                    }
                }
                for e in report.children_named("ELEMENT") {
                    let stress = Quantity::Stress.scale(e, "STRESS_UNITS", "STRESS_CNVCON")?;
                    case.stresses.push(CaesarElementStress {
                        from: node_number(e, "FROM_NODE"),
                        to: node_number(e, "TO_NODE"),
                        axial_pa: pair(e, "AXIAL_STRESS", stress),
                        bending_pa: pair(e, "BENDING_STRESS", stress),
                        torsion_pa: pair(e, "TORSION_STRESS", stress),
                        hoop_pa: pair(e, "HOOP_STRESS", stress),
                        code_pa: pair(e, "CODE_STRESS", stress),
                        allowable_pa: pair(e, "ALLOWABLE_STRESS", stress),
                        sif_in: pair(e, "SIF_IN_PLANE", 1.0),
                        sif_out: pair(e, "SIF_OUT_PLANE", 1.0),
                    });
                }
            }
            "GLOBAL_FORCE_REPORT" => {
                for e in report.children_named("ELEMENT") {
                    let (Some(f), Some(m), Some(u)) =
                        (e.child("FORCES"), e.child("MOMENTS"), e.child("UNITS"))
                    else {
                        continue;
                    };
                    let force = Quantity::Force.scale(u, "FORCE", "FORCE_CNVCON")?;
                    let moment = Quantity::Moment.scale(u, "MOMENT", "MOMENT_CNVCON")?;
                    let ends = |el: &XmlElement, keys: [&str; 3], factor: f64| {
                        ["FROM", "TO"].map(|end| {
                            el.child(end).map_or([0.0; 3], |c| {
                                keys.map(|k| c.num(k).unwrap_or(0.0) * factor)
                            })
                        })
                    };
                    case.forces.push(CaesarElementForce {
                        from: node_number(e, "FROM_NODE"),
                        to: node_number(e, "TO_NODE"),
                        force_n: ends(f, ["FX", "FY", "FZ"], force),
                        moment_nm: ends(m, ["MX", "MY", "MZ"], moment),
                    });
                }
            }
            _ => continue,
        }
        filled.insert(key, report);
    }
    if out.cases.is_empty() {
        return Err("CAESAR II XML output contains no load-case reports".into());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn xml_reader_handles_prolog_junk_entities_and_nesting() {
        let text = "This XML file does not appear to have any style information.\n\
            <?xml version=\"1.0\"?>\n<!-- c --><A x=\"1 &amp; 2\" y='&#65;'>\
            <B/><C z=\"&lt;\">text</C></A>\n";
        let root = parse_xml(text).unwrap();
        assert_eq!(root.name, "A");
        assert_eq!(root.attr("x"), Some("1 & 2"));
        assert_eq!(root.attr("y"), Some("A"));
        assert_eq!(root.children.len(), 2);
        assert_eq!(root.child("C").unwrap().attr("z"), Some("<"));
        assert!(parse_xml("<A><B></A>").is_err());
        assert!(parse_xml("<A></A><B/>").is_err());
        assert!(parse_xml("<A x=1/>").is_err());
        let deep = "<A>".repeat(MAX_DEPTH + 1) + &"</A>".repeat(MAX_DEPTH + 1);
        assert!(parse_xml(&deep).is_err());
    }

    const UNITS_METRIC: &str = r#"<UNITS>
<LENGTH LABEL="mm." FACTOR="25.400000"/><FORCE LABEL="N." FACTOR="4.448222"/>
<MASS-DYNAMICS LABEL="Kg." FACTOR="0.453592"/><MOMENT-INPUT LABEL="N.m." FACTOR="0.112985"/>
<MOMENT-OUTPUT LABEL="N.m." FACTOR="0.112985"/><STRESS LABEL="KPa" FACTOR="6.894757"/>
<TEMP LABEL="C" FACTOR="0.555556"/><PRESSURE LABEL="KPa" FACTOR="6.894757"/>
<EMOD LABEL="KPa" FACTOR="6.894757"/><PDENS LABEL="kg. / cu.cm." FACTOR="0.027680"/>
<IDENS LABEL="kg. / cu.cm." FACTOR="0.027680"/><FDENS LABEL="kg. / cu.cm." FACTOR="0.027680"/>
<TRANS_STIFF LABEL="N. / cm." FACTOR="1.751269"/><ROTL_STIFF LABEL="N.m. / deg" FACTOR="0.112985"/>
<UNIF_LOAD LABEL="N. / cm." FACTOR="1.751269"/><G_LOAD LABEL="g's" FACTOR="1.000000"/>
<WIND_LOAD LABEL="KPa" FACTOR="6.894757"/><ELEVATION LABEL="m." FACTOR="0.025400"/>
<COMPOUND_LENGTH LABEL="mm." FACTOR="25.400000"/><DIAMETER LABEL="mm." FACTOR="25.400000"/>
<THICKNESS LABEL="mm." FACTOR="25.400000"/></UNITS>"#;

    fn restraint(num: usize, node: &str, ty: &str, cos: [&str; 3]) -> String {
        format!(
            r#"<RESTRAINT NUM="{num}" NODE="{node}" TYPE="{ty}" STIFFNESS="-1.010100" GAP="-1.010100" FRIC_COEF="0.300000" CNODE="-1.010100" XCOSINE="{}" YCOSINE="{}" ZCOSINE="{}" TAG="" GUID=""/>"#,
            cos[0], cos[1], cos[2]
        )
    }

    /// Two 10" elements around a long-radius bend: anchor at 10, +Y with friction at 30, a
    /// flange pair rigid, carried-forward data and a force at 30.
    fn input_xml() -> String {
        let blank_rest: String = (2..=6)
            .map(|n| restraint(n, "-1.010100", "-1.010100", ["-1.010100"; 3]))
            .collect();
        let element = |from: &str,
                       to: &str,
                       dx: &str,
                       dy: &str,
                       od: &str,
                       t1: &str,
                       p1: &str,
                       inner: &str| {
            format!(
                r#"<PIPINGELEMENT FROM_NODE="{from}" TO_NODE="{to}" DELTA_X="{dx}" DELTA_Y="{dy}" DELTA_Z="-1.010100" DIAMETER="{od}" WALL_THICK="{w}" INSUL_THICK="-1.010100" CORR_ALLOW="-1.010100" TEMP_EXP_C1="{t1}" TEMP_EXP_C2="-1.010100" TEMP_EXP_C3="-1.010100" TEMP_EXP_C4="-1.010100" TEMP_EXP_C5="-1.010100" TEMP_EXP_C6="-1.010100" TEMP_EXP_C7="-1.010100" TEMP_EXP_C8="-1.010100" TEMP_EXP_C9="-1.010100" PRESSURE1="{p1}" PRESSURE2="-1.010100" PRESSURE3="-1.010100" PRESSURE4="-1.010100" PRESSURE5="-1.010100" PRESSURE6="-1.010100" PRESSURE7="-1.010100" PRESSURE8="-1.010100" PRESSURE9="-1.010100" MODULUS="{e}" POISSONS="{nu}" PIPE_DENSITY="{rho}" INSUL_DENSITY="-1.010100" FLUID_DENSITY="{fl}" MATERIAL_NAME="A106 Grade B" NAME="">{inner}</PIPINGELEMENT>"#,
                w = if od == "-1.010100" {
                    "-1.010100"
                } else {
                    "9.271000"
                },
                e = if od == "-1.010100" {
                    "-1.010100"
                } else {
                    "203395328.000000"
                },
                nu = if od == "-1.010100" {
                    "-1.010100"
                } else {
                    "0.292000"
                },
                rho = if od == "-1.010100" {
                    "-1.010100"
                } else {
                    "0.007833"
                },
                fl = if od == "-1.010100" {
                    "-1.010100"
                } else {
                    "0.001000"
                },
            )
        };
        let first = element(
            "10.000000",
            "20.000000",
            "3000.000000",
            "-1.010100",
            "273.049988",
            "150.000000",
            "1000.000000",
            &(restraint(1, "10.000000", "0.000000", ["0.000000"; 3])
                + &blank_rest
                + r#"<BEND RADIUS="381.000000" TYPE="-1.010100" ANGLE1="45.000000" NODE1="19.000000" ANGLE2="0.000000" NODE2="18.000000" ANGLE3="-1.010100" NODE3="-1.010100" NUM_MITER="-1.010100" FITTINGTHICKNESS="-1.010100" KFACTOR="-1.010100"/>"#),
        );
        let second = element(
            "20.000000",
            "30.000000",
            "-1.010100",
            "-2000.000000",
            "-1.010100",
            "-1.010100",
            "-1.010100",
            &(restraint(
                1,
                "30.000000",
                "17.000000",
                ["0.000000", "1.000000", "0.000000"],
            ) + &restraint(
                2,
                "30.000000",
                "1.000000",
                ["1.000000", "0.000000", "0.000000"],
            ) + &(3..=6)
                .map(|n| restraint(n, "-1.010100", "-1.010100", ["-1.010100"; 3]))
                .collect::<String>()
                + r#"<RIGID WEIGHT="500.000000" TYPE="Flange Pair"/><FORCESMOMENTS FORCMNT_NUM="1" NODE_NUM="30.000000"><VECTOR NUMBER="1" FX="-1.010100" FY="-4000.000000" FZ="-1.010100" MX="-1.010100" MY="-1.010100" MZ="-1.010100"/></FORCESMOMENTS><FORCESMOMENTS FORCMNT_NUM="2" NODE_NUM="-1.010100"/>"#),
        );
        format!(
            r#"<CAESARII xmlns="COADE" VERSION="14.00" XML_TYPE="Input">
<PIPINGMODEL xmlns="" JOBNAME="TEST" NUMELT="2" NORTH_Z="-1" NORTH_Y="0" NORTH_X="0">
{first}
{second}
{UNITS_METRIC}
</PIPINGMODEL>
</CAESARII>"#
        )
    }

    /// A straight run of elements `(from, to, dx, dy, od, wall)` in mm, anchored at its start.
    fn run_xml(elements: &[(u32, u32, f64, f64, f64, f64)]) -> String {
        let body: String = elements
            .iter()
            .enumerate()
            .map(|(k, &(from, to, dx, dy, od, wall))| {
                let inner = if k == 0 {
                    restraint(1, &format!("{from}.000000"), "0.000000", ["0.000000"; 3])
                } else {
                    String::new()
                };
                format!(
                    r#"<PIPINGELEMENT FROM_NODE="{from}.000000" TO_NODE="{to}.000000" DELTA_X="{dx:.6}" DELTA_Y="{dy:.6}" DELTA_Z="-1.010100" DIAMETER="{od:.6}" WALL_THICK="{wall:.6}" INSUL_THICK="-1.010100" CORR_ALLOW="-1.010100" TEMP_EXP_C1="150.000000" PRESSURE1="1000.000000" MODULUS="203395328.000000" POISSONS="0.292000" PIPE_DENSITY="0.007833" INSUL_DENSITY="-1.010100" FLUID_DENSITY="0.001000" MATERIAL_NAME="A106 Grade B" NAME="">{inner}</PIPINGELEMENT>"#
                )
            })
            .collect();
        format!(
            r#"<CAESARII xmlns="COADE" VERSION="14.00" XML_TYPE="Input">
<PIPINGMODEL xmlns="" JOBNAME="TEST" NUMELT="{}" NORTH_Z="-1" NORTH_Y="0" NORTH_X="0">
{body}
{UNITS_METRIC}
</PIPINGMODEL>
</CAESARII>"#,
            elements.len()
        )
    }

    /// The XML export drops reducer records. A 10 in. element whose length is the ASME B16.9
    /// Table 11 end-to-end length of a 10 in. reducer (178 mm), followed by 8 in. pipe and offset
    /// by half the diameter difference (eccentric), is read back as a reducer to the 8 in. pipe;
    /// a concentric 6 x 3 one too, and one laid as an expander (3 in. element, 6 in. pipe next).
    /// An 8 in. pipe of another length is left alone.
    #[test]
    fn xml_reducers_are_inferred_from_b169_lengths() {
        let half = (273.05 - 219.08) / 2.0;
        let xml = run_xml(&[
            (10, 20, 1000.0, 0.0, 273.05, 9.27),
            (20, 30, 178.0, -half, 273.05, 9.27),
            (30, 40, 1000.0, 0.0, 219.08, 8.18),
            (40, 50, 200.0, 0.0, 219.08, 8.18),
            (50, 60, 1000.0, 0.0, 168.275, 7.11),
            (60, 70, 140.0, 0.0, 168.275, 7.11),
            (70, 80, 1000.0, 0.0, 88.9, 5.49),
            (80, 90, 140.0, 0.0, 88.9, 5.49),
            (90, 100, 1000.0, 0.0, 168.275, 7.11),
        ]);
        // Off by default: every element stays pipe and the candidates are listed.
        let plain = parse_caesar_input_xml(&xml).unwrap();
        assert!(plain.elements.iter().all(|e| e.aux.reducer == 0));
        assert!(plain.reducers.is_empty());
        let listed = plain
            .format_warnings
            .iter()
            .find(|w| w.code == "ciiXmlReducerCandidates")
            .unwrap();
        assert!(listed.message.contains("20-30"), "{}", listed.message);
        assert!(!plain
            .format_warnings
            .iter()
            .any(|w| w.code == "ciiXmlReducerInferred"));

        assert_eq!(listed.reducer_candidates.len(), 3);
        assert!(listed.reducer_candidates[0].eccentric);
        let choose = |pairs| {
            parse_caesar_input_xml_with(
                &xml,
                CaesarXmlOptions {
                    reducer_elements: pairs,
                    ..Default::default()
                },
            )
        };
        let partial = choose(vec![[60, 70]]).unwrap();
        assert_eq!(partial.reducers.len(), 1);
        assert_eq!(partial.elements[5].aux.reducer, 1);
        assert_eq!(partial.elements[1].aux.reducer, 0);
        assert_eq!(partial.elements[7].aux.reducer, 0);
        assert_eq!(
            partial
                .format_warnings
                .iter()
                .map(|w| w.reducer_candidates.len())
                .sum::<usize>(),
            2
        );
        assert!(choose(vec![[70, 60]]).is_err());
        assert!(choose(vec![[60, 70], [60, 70]]).is_err());
        assert!(choose(vec![[40, 50]]).is_err());

        let raw = parse_caesar_input_xml_with(
            &xml,
            CaesarXmlOptions {
                infer_b169_reducers: true,
                ..Default::default()
            },
        )
        .unwrap();
        assert!(!raw
            .format_warnings
            .iter()
            .any(|w| w.code == "ciiXmlReducerCandidates"));
        let reducer_of = |from| {
            raw.elements
                .iter()
                .find(|e| e.from == from)
                .unwrap()
                .aux
                .reducer
        };
        assert_eq!(reducer_of(20), 1);
        assert_eq!(reducer_of(40), 0, "8 in. x 200 mm is no B16.9 reducer");
        assert_eq!(reducer_of(60), 2);
        assert_eq!(reducer_of(80), 3, "an expander, 3 in. to 6 in.");
        assert_eq!(
            raw.elements.iter().filter(|e| e.aux.reducer != 0).count(),
            3
        );
        assert_eq!(raw.reducers.len(), 3);
        assert!((raw.reducers[2].od - 168.275).abs() < 1e-9);
        assert!((raw.reducers[0].od - 219.08).abs() < 1e-9);
        assert!((raw.reducers[0].wall - 8.18).abs() < 1e-9);
        assert!((raw.reducers[1].od - 88.9).abs() < 1e-9);
        let warning = raw
            .format_warnings
            .iter()
            .find(|w| w.code == "ciiXmlReducerInferred")
            .unwrap();
        assert!(warning.message.contains("20-30"), "{}", warning.message);
        assert!(warning.message.contains("eccentric"), "{}", warning.message);
        assert!(!warning.message.contains("40-50"), "{}", warning.message);
    }

    /// A swivel between two pipe segments, as CAESAR II models one: restraints X, Y, Z, RY, RZ
    /// at node 30 with connecting node 40, where the next segment starts, and a bilinear RX2
    /// (XML `TYPE` 31) at 40. The segment starting at 40 is placed on 30, the restraints become
    /// a link free in RX and the RX2 a rigid RX restraint (with its warning). A guide of `TYPE`
    /// 9 is read as a guide; the anchor at 10 tied to off-pipe node 11 takes 11's displacement.
    #[test]
    fn swivel_bilinear_and_anchor_displacement_via_connecting_node() {
        let rest = |n: usize, node: &str, ty: &str, cos: [&str; 3], cnode: &str, extra: &str| {
            restraint(n, node, ty, cos)
                .replacen(r#"CNODE="-1.010100""#, &format!(r#"CNODE="{cnode}""#), 1)
                .replacen(r#"GAP="-1.010100" FRIC_COEF="0.300000""#, extra, 1)
        };
        let blank = r#"GAP="-1.010100" FRIC_COEF="0.300000""#;
        let mut xml = run_xml(&[
            (10, 20, 1000.0, 0.0, 168.275, 7.11),
            (20, 30, 1000.0, 0.0, 168.275, 7.11),
            (40, 50, 1000.0, 0.0, 168.275, 7.11),
        ]);
        // Anchor at 10 tied to 11, which moves 100 mm up (Y) in vector 1.
        xml = xml.replacen(r#"CNODE="-1.010100""#, r#"CNODE="11.000000""#, 1);
        let displacement = r#"<DISPLACEMENTS DISP_NUM="1" NODE_NUM="11.000000"><VECTOR NUMBER="1" DX="0.000000" DY="100.000000" DZ="0.000000" RX="0.000000" RY="0.000000" RZ="0.000000"/></DISPLACEMENTS><DISPLACEMENTS DISP_NUM="2" NODE_NUM="-1.010100"/></PIPINGELEMENT>"#;
        xml = xml.replacen("</PIPINGELEMENT>", displacement, 1);
        let swivel: String = [
            ("1", "1.000000", ["1.000000", "0.000000", "0.000000"]),
            ("2", "2.000000", ["0.000000", "1.000000", "0.000000"]),
            ("3", "3.000000", ["0.000000", "0.000000", "1.000000"]),
            ("4", "5.000000", ["0.000000", "1.000000", "0.000000"]),
            ("5", "6.000000", ["0.000000", "0.000000", "1.000000"]),
        ]
        .iter()
        .map(|(n, ty, cos)| {
            rest(
                n.parse().unwrap(),
                "30.000000",
                ty,
                *cos,
                "40.000000",
                blank,
            )
        })
        .collect();
        let bilinear = rest(
            1,
            "40.000000",
            "31.000000",
            ["1.000000", "0.000000", "0.000000"],
            "-1.010100",
            r#"GAP="1.000000" FRIC_COEF="1000.000000""#,
        );
        let supports = rest(
            2,
            "50.000000",
            "17.000000",
            ["0.000000", "1.000000", "0.000000"],
            "-1.010100",
            blank,
        ) + &rest(
            3,
            "50.000000",
            "9.000000",
            ["0.000000", "0.000000", "1.000000"],
            "-1.010100",
            blank,
        );
        let mut parts = xml
            .splitn(4, "</PIPINGELEMENT>")
            .map(str::to_string)
            .collect::<Vec<_>>();
        parts[1].push_str(&swivel);
        parts[2].push_str(&(bilinear + &supports));
        let xml = parts.join("</PIPINGELEMENT>");

        let result = import_caesar_input_xml(&xml).unwrap();
        let net = &result.network;
        let codes: Vec<_> = result.warnings.iter().map(|w| w.code.as_str()).collect();
        for code in ["ciiNodeLink", "ciiBilinear", "ciiDisplacementVia"] {
            assert!(codes.contains(&code), "{code} missing: {codes:?}");
        }
        assert!(!codes.contains(&"ciiRestraintSkipped"), "{codes:?}");
        // Y up in CAESAR: X, Y, Z, RY, RZ are X, Z, Y, RZ, RY here; RX stays free.
        assert_eq!(
            net.stress_data.node_links,
            [piping_ir::NodeLink {
                a: 30,
                b: 40,
                dofs: [true, true, true, false, true, true]
            }]
        );
        let at = |id| net.nodes.iter().find(|n| n.id == id).unwrap().position;
        let stop = &net.stress_data.bilinear_stops[&40][0];
        assert_eq!(stop.dof, 3);
        assert!((stop.yield_load.unwrap() - 1.0).abs() < 1e-5);
        assert!((stop.second_stiffness - 0.057296).abs() < 1e-5);
        assert_eq!(at(30), at(40));
        assert!(piping_ir::validate_network(net).is_ok());
        let guide = &net.nodes.iter().find(|n| n.id == 50).unwrap().support;
        assert!(
            matches!(guide, piping_ir::SupportKind::Guide { .. }),
            "{guide:?}"
        );
        let lift = net.stress_data.cases["OPE1"].movements[&10];
        assert!((lift[2].unwrap() - 0.1).abs() < 1e-12, "{lift:?}");
    }

    /// A weldolet (CAESAR II SIF type 5) entered at a node with no branch pipe has no d/D to
    /// evaluate the B31J run SIFs with: it is reported, not turned into a branch connection.
    /// With a branch modelled at the node it is one.
    #[test]
    fn weldolet_without_a_branch_pipe_is_reported() {
        let weldolet = r#"<SIF SIF_NUM="1" NODE="20.000000" TYPE="5.000000" SUBTYPE="0.000000" NC="0.000000"/></PIPINGELEMENT>"#;
        let with_sif = |xml: String| xml.replacen("</PIPINGELEMENT>", weldolet, 1);
        let straight = [
            (10, 20, 1000.0, 0.0, 168.275, 7.11),
            (20, 30, 1000.0, 0.0, 168.275, 7.11),
        ];
        let alone = import_caesar_input_xml(&with_sif(run_xml(&straight))).unwrap();
        assert!(alone.network.stress_data.branches.is_empty());
        let saved = serde_json::to_string(&alone.network).unwrap();
        let loaded: piping_ir::PipingNetwork = serde_json::from_str(&saved).unwrap();
        assert_eq!(
            loaded.stress_data.pending_branch_sifs.get(&20),
            Some(&piping_ir::BranchType::WeldedOnFitting)
        );
        let warning = alone
            .warnings
            .iter()
            .find(|w| w.code == "ciiBranchWithoutBranch")
            .expect("reported");
        assert!(
            warning.message.contains("20 (weldedOnFitting)"),
            "{}",
            warning.message
        );

        let mut teed = straight.to_vec();
        teed.push((20, 40, 0.0, 1000.0, 114.3, 6.02));
        let tee = import_caesar_input_xml(&with_sif(run_xml(&teed))).unwrap();
        assert_eq!(tee.network.stress_data.branches.len(), 1);
        assert!(!tee
            .warnings
            .iter()
            .any(|w| w.code == "ciiBranchWithoutBranch"));
    }

    fn review_reports(reports: &str) -> Result<CaesarOutput, String> {
        let xml = format!(
            r#"<CAESARII XML_TYPE="Output"><PIPINGMODEL JOBNAME="TEST">{reports}</PIPINGMODEL></CAESARII>"#
        );
        parse_review_pair(&input_xml(), &xml, CaesarXmlOptions::default()).map(|(_, out, _)| out)
    }

    #[test]
    fn comparison_distinguishes_repeated_reports_from_conflicting_copies() {
        let report = r#"<DISPLACEMENT_REPORT NUM_NODES="1" LOADCASE="CASE 1 (OPE) W">
<NODE NUMBER="10"><TRANSLATIONS DX="0" DY="1" DZ="0" CNVCON="25.4"/>
<ROTATIONS RX="0" RY="0" RZ="0" UNITS="deg."/></NODE></DISPLACEMENT_REPORT>"#;
        let equivalent = report.replace(r#"DX="0" DY="1""#, r#"DY="&#49;" DX="0""#);
        let first = format!("{report} <!-- repeated export --> {equivalent}");
        let out = review_reports(&first).unwrap();
        assert_eq!(out.cases.len(), 1);
        assert_eq!(out.cases[0].displacements.len(), 1);
        assert_eq!(out.repeated_cases, ["CASE 1 (OPE) W"]);
        for conflict in [
            report.replace("25.4", "25.400001"),
            report.replace(r#"DY="1""#, r#"DY="2""#),
            report.replace("deg.", "rad"),
            report.replace("10", "11"),
            r#"<DISPLACEMENT_REPORT NUM_NODES="0" LOADCASE="CASE 1 (OPE) W"/>"#.to_string(),
        ] {
            for pair in [format!("{first}{conflict}"), format!("{conflict}{first}")] {
                let error = review_reports(&pair).unwrap_err();
                assert!(error.contains("DISPLACEMENT_REPORT: conflicting copies for case 1"));
            }
        }
    }

    #[test]
    fn comparison_checks_each_declared_count_including_zero_without_requiring_reports() {
        let empty = r#"<DISPLACEMENT_REPORT LOADCASE="CASE 1 (HYD) WW+HP"/>"#;
        assert!(review_reports(empty).unwrap().cases[0]
            .displacements
            .is_empty());
        for (tag, key) in [
            ("DISPLACEMENT_REPORT", "NUM_NODES"),
            ("RESTRAINT_REPORT", "NUM_RESTRAINTS"),
            ("STRESS_REPORT", "NUM_ELEMENTS"),
            ("GLOBAL_FORCE_REPORT", "NUM_ELEMENTS"),
            ("HANGER_REPORT", "NUM_HANGERS"),
        ] {
            let label = if tag == "HANGER_REPORT" {
                ""
            } else {
                r#"LOADCASE="CASE 2 (SUS) W""#
            };
            let table = |count| format!(r#"{empty}<{tag} {label} {key}="{count}"/>"#);
            assert!(review_reports(&table(" 0 ")).is_ok());
            for count in ["", "-1", "½", "0.1", "NaN", "4294967296", "1"] {
                let error = review_reports(&table(count)).unwrap_err();
                assert!(error.contains(key) && error.contains(tag), "{error}");
            }
        }
        let hanger = r#"<HANGER_REPORT NUM_HANGERS="0"/>"#;
        for invalid in [
            format!("{hanger}{hanger}"),
            hanger.replace("NUM_HANGERS", r#"LOADCASE="L2" NUM_HANGERS"#),
        ] {
            assert!(review_reports(&format!("{empty}{invalid}"))
                .unwrap_err()
                .contains("HANGER_REPORT"));
        }
    }

    #[test]
    fn comparison_never_selects_the_first_of_multiple_models() {
        let source = input_xml();
        let target = r#"<CAESARII XML_TYPE="Output"><PIPINGMODEL JOBNAME="TEST"><DISPLACEMENT_REPORT LOADCASE="CASE 1 (HYD) WW"/></PIPINGMODEL></CAESARII>"#;
        let extra = |s: &str| s.replace("</CAESARII>", "<PIPINGMODEL/></CAESARII>");
        for (a, b) in [
            (extra(&source), target.to_string()),
            (source.clone(), extra(target)),
        ] {
            let error = parse_review_pair(&a, &b, CaesarXmlOptions::default()).unwrap_err();
            assert!(error.contains("Multiple PIPINGMODEL"));
        }
    }

    #[test]
    fn invalid_pressure_is_never_inherited_or_zeroed_in_import_or_review() {
        let output = r#"<CAESARII XML_TYPE="Output"><PIPINGMODEL JOBNAME="TEST">
<DISPLACEMENT_REPORT NUM_NODES="1" LOADCASE="CASE 1 (OPE) W+T1+P1">
<NODE NUMBER="10"><TRANSLATIONS DX="0" DY="0" DZ="0" CNVCON="25.4"/>
<ROTATIONS RX="0" RY="0" RZ="0" UNITS="deg."/></NODE></DISPLACEMENT_REPORT>
</PIPINGMODEL></CAESARII>"#;
        let review = |xml: &str| parse_review_pair(xml, output, CaesarXmlOptions::default());
        let first = r#"PRESSURE1="1000.000000""#;
        let second = r#"PRESSURE1="-1.010100""#;
        let source = input_xml().replace(first, r#"PRESSURE1=" 3.0E+4 ""#);
        let (raw, _, _) = review(&source).unwrap();
        assert_eq!(raw.elements[0].pressures[0], 30_000.);
        assert_eq!(raw.elements[1].pressures[0], 30_000.);
        let imported = import_caesar_input_xml(&source.replace(second, "")).unwrap();
        assert!((imported.network.conditions[0].pressure_pa - 30e6).abs() < 1e-3);

        for (field, line) in [(first, 3), (second, 4)] {
            for bad in ["30,000", "NaN", "-inf", "1e999", "", "not-a-number"] {
                let xml = input_xml().replace(field, &format!(r#"PRESSURE1="{bad}""#));
                let error = import_caesar_input_xml(&xml).unwrap_err();
                assert!(
                    error.contains(&format!("line {line}: invalid numeric attribute PRESSURE1"))
                );
                assert_eq!(review(&xml).unwrap_err(), error);
                assert!(!error.contains("not-a-number"));
            }
        }
        let duplicate = input_xml().replace(first, r#"PRESSURE1="0" PRESSURE1="30000""#);
        let error = import_caesar_input_xml(&duplicate).unwrap_err();
        assert!(error.contains("duplicate attribute PRESSURE1"));
        assert_eq!(review(&duplicate).unwrap_err(), error);
    }

    #[test]
    fn ambiguous_vector_or_fractional_node_cannot_select_a_different_load() {
        for (key, bad) in [
            ("FROM_NODE", "10.1"),
            ("NODE_NUM", "29.999"),
            ("NUMBER", "1.1"),
            ("CNODE", "1e20"),
        ] {
            let xml = input_xml().replacen(
                &format!(r#" {key}=""#),
                &format!(r#" {key}="{bad}" OLD=""#),
                1,
            );
            let error = parse_caesar_input_xml(&xml).unwrap_err();
            assert!(
                error.contains(&format!("invalid numeric attribute {key} ")),
                "{error}"
            );
        }
        let xml = input_xml().replace("<VECTOR ", r#"<VECTOR NUMBER="1.0" FY="0"/><VECTOR "#);
        assert!(parse_caesar_input_xml(&xml)
            .unwrap_err()
            .contains("duplicate VECTOR NUMBER 1"));
    }

    #[test]
    fn xml_displacements_cannot_be_reinterpreted_as_free_components() {
        for key in ["DX", "DY", "DZ", "RX", "RY", "RZ"] {
            let insert = |value: &str| input_xml().replacen(
                "</PIPINGELEMENT>",
                &format!(r#"<DISPLACEMENTS NODE_NUM="20"><VECTOR NUMBER="1" {key}="{value}"/></DISPLACEMENTS></PIPINGELEMENT>"#),
                1,
            );
            for value in ["9999.99", "9999.9900005", "9.9999899995e3"] {
                let error = parse_caesar_input_xml(&insert(value)).unwrap_err();
                assert!(error.contains(&format!("{key} conflicts")), "{error}");
            }
            let collision = insert("9999.99");
            let target = r#"<DISPLACEMENTS NODE_NUM="20"><VECTOR NUMBER="1""#;
            for omitted in [
                r#"<DISPLACEMENTS NODE_NUM="-1.010100"><VECTOR NUMBER="1""#,
                r#"<DISPLACEMENTS NODE_NUM="20"><VECTOR NUMBER="10""#,
                r#"<DISPLACEMENTS/><DISPLACEMENTS/><DISPLACEMENTS NODE_NUM="20"><VECTOR NUMBER="1""#,
            ] {
                parse_caesar_input_xml(&collision.replace(target, omitted)).unwrap();
            }
            for value in ["9999.98", "10000", "-1.010100", "0"] {
                parse_caesar_input_xml(&insert(value)).unwrap();
            }
        }
    }

    #[test]
    fn input_number_checks_are_scoped_to_known_fields_on_each_record() {
        let xml = input_xml().replacen(
            "</PIPINGELEMENT>",
            r#"<DISPLACEMENTS NODE_NUM="20"><VECTOR NUMBER="1" DX="0" NOTE="free"/></DISPLACEMENTS>
<SIF NODE="20" TYPE="3" SIF_OUT="1.2" LABEL="user fitting"/>
<HANGER NODE="20" COLD_LOAD="10" TAG="free"/>
<ALLOWABLESTRESS COLD_ALLOW="200"><CASE HOT_ALLOW="150"/></ALLOWABLESTRESS>
<VENDOR TYPE="custom" PRESSURE1="free"><VECTOR NUMBER="name" FX="free"/></VENDOR>
</PIPINGELEMENT>"#,
            1,
        );
        let xml = xml.replace(r#"NAME="""#, r#"NAME="free" PRESSURE_NOTE="test""#);
        let raw = parse_caesar_input_xml(&xml).unwrap();
        assert_eq!(raw.rigids[0].rigid_type, 3.0);
        assert_eq!(raw.displacements[0].vectors[0][0], 0.);
        assert_eq!(raw.displacements[0].vectors[0][1], FREE_DOF);
        for key in [
            "TEMP_EXP_C9",
            "PRESSURE9",
            "WALL_THICK",
            "MODULUS",
            "DELTA_Y",
            "FROM_NODE",
            "STIFFNESS",
            "FRIC_COEF",
            "GAP",
            "CNODE",
            "SIF_OUT",
            "WEIGHT",
            "RADIUS",
            "COLD_LOAD",
            "HOT_ALLOW",
            "NUMBER",
            "FY",
            "DX",
            "FACTOR",
        ] {
            let bad = xml.replacen(&format!(r#" {key}=""#), &format!(r#" {key}="oops"#), 1);
            let error = parse_caesar_input_xml(&bad).unwrap_err();
            assert!(
                error.contains(&format!("invalid numeric attribute {key} ")),
                "{error}"
            );
        }
    }

    #[test]
    fn input_export_maps_onto_neutral_file_records() {
        let raw = parse_caesar_input_xml(&input_xml()).unwrap();
        assert_eq!(raw.elements.len(), 2);
        let (a, b) = (&raw.elements[0], &raw.elements[1]);
        assert_eq!((a.from, a.to, b.from, b.to), (10, 20, 20, 30));
        assert_eq!(a.delta, [3000.0, 0.0, 0.0]);
        assert_eq!(b.delta, [0.0, -2000.0, 0.0]);
        // Carried forward from the first element.
        assert_eq!(b.od, a.od);
        assert_eq!(b.wall, 9.271);
        assert_eq!(b.temperatures[0], 150.0);
        assert_eq!(b.temperatures[1], 0.0);
        assert_eq!(b.pressures[0], 1000.0);
        assert_eq!(b.modulus, a.modulus);
        assert_eq!(b.fluid_density, 0.001);
        assert_eq!(a.insulation_density, 0.0);
        // Auxiliary pointers and records.
        assert_eq!((a.aux.restraint, a.aux.bend, a.aux.rigid), (1, 1, 0));
        assert_eq!((b.aux.restraint, b.aux.rigid, b.aux.force), (2, 1, 1));
        assert_eq!(raw.restraints[0].len(), 1);
        assert_eq!(raw.restraints[0][0].restraint_type, 1);
        let codes: Vec<_> = raw.restraints[1].iter().map(|r| r.restraint_type).collect();
        assert_eq!(codes, [14, 2]);
        assert_eq!(raw.restraints[1][0].friction, 0.3);
        assert_eq!(raw.bends[0].nodes.len(), 2);
        assert_eq!(raw.rigids[0].rigid_type, 3.0);
        assert_eq!(raw.forces.len(), 2);
        assert_eq!(raw.forces[0].node, 30);
        assert_eq!(raw.forces[0].vectors[0], [0.0, -4000.0, 0.0, 0.0, 0.0, 0.0]);
        let units = raw.units.unwrap();
        assert!((units[7] + 160.0 / 9.0).abs() < 1e-12);
        assert_eq!(units[21], 25.4);
    }

    #[test]
    fn input_export_imports_like_a_neutral_file() {
        let result = import_caesar_input_xml(&input_xml()).unwrap();
        let net = &result.network;
        assert_eq!(net.conditions.len(), 1);
        assert!((net.conditions[0].temperature_c - 150.0).abs() < 1e-9);
        assert!((net.conditions[0].pressure_pa - 1.0e6).abs() < 1e-3);
        let anchor = net.nodes.iter().find(|n| n.id == 10).unwrap();
        assert_eq!(anchor.support, piping_ir::SupportKind::Anchor);
        // Y up in CAESAR -> Z up: 20 -> 30 runs down.
        let p = |id| net.nodes.iter().find(|n| n.id == id).unwrap().position;
        assert!((p(30)[2] - p(20)[2] + 2.0).abs() < 1e-9);
        assert!((p(20)[0] - p(10)[0] - 3.0).abs() < 1e-9);
        let section = &net.stress_data.sections[&1];
        assert!((section.od_m - 0.27305).abs() < 1e-6);
        assert!((section.fluid_density_kg_m3 - 1000.0).abs() < 1.0);
        let load = net.stress_data.cases["OPE1"].loads[&30];
        assert!((load[2] + 4.0).abs() < 1e-9, "{load:?}");
        assert!(result.warnings.iter().any(|w| w.code == "ciiXmlInput"));
    }

    /// A guide whose direction cosines name one horizontal axis restrains only that axis on a
    /// vertical pipe, and a rest at the same node keeps its vertical support (as a bilateral
    /// NUM_MITER becomes the number of miter joints of the edge that carries the bend radius.
    #[test]
    fn bend_miter_points_become_miter_joints() {
        let blank = r#"NUM_MITER="-1.010100""#;
        assert!(input_xml().contains(blank));
        let mitered = input_xml().replace(blank, r#"NUM_MITER="3.000000""#);
        let result = import_caesar_input_xml(&mitered).unwrap();
        let net = &result.network;
        assert_eq!(net.stress_data.miter_bends.len(), 1);
        let (&edge, miter) = net.stress_data.miter_bends.iter().next().unwrap();
        assert_eq!(miter.joints, 3);
        let radius = net
            .edges
            .iter()
            .find(|e| e.id == edge)
            .and_then(|e| match &e.kind {
                piping_ir::EdgeKind::Pipe { bend_radius_m, .. } => *bend_radius_m,
                _ => None,
            });
        assert!(
            radius.is_some_and(|r| (r - 0.381).abs() < 1e-9),
            "{radius:?}"
        );
        assert!(!result.warnings.iter().any(|w| w.message.contains("miter")));
    }

    /// restraint, with a warning). A k-factor entered on a bend is carried to its section.
    #[test]
    fn vertical_guide_direction_rest_and_bend_k_factor() {
        let x_stop = r#"TYPE="1.000000" STIFFNESS="-1.010100" GAP="-1.010100" FRIC_COEF="0.300000" CNODE="-1.010100" XCOSINE="1.000000""#;
        assert!(input_xml().contains(x_stop));
        let guide_x = input_xml()
            .replace(
                x_stop,
                &x_stop.replace(r#"TYPE="1.000000""#, r#"TYPE="7.000000""#),
            )
            .replace(r#"KFACTOR="-1.010100""#, r#"KFACTOR="2.500000""#);
        let result = import_caesar_input_xml(&guide_x).unwrap();
        let support = |net: &piping_ir::PipingNetwork| {
            net.nodes
                .iter()
                .find(|n| n.id == 30)
                .unwrap()
                .support
                .clone()
        };
        let rigid = 1.0e9;
        assert_eq!(
            support(&result.network),
            piping_ir::SupportKind::Flexible {
                k_trans_kn_m: [rigid, 0.0, rigid],
                k_rot_knm_rad: [0.0; 3]
            }
        );
        assert!(result
            .warnings
            .iter()
            .any(|w| w.code == "ciiGuideDirection"));
        assert!(result
            .warnings
            .iter()
            .any(|w| w.code == "ciiSupportApproximation"));
        let ks: Vec<_> = result
            .network
            .stress_data
            .sections
            .values()
            .filter_map(|s| s.bend_flexibility_factor)
            .collect();
        assert!(!ks.is_empty() && ks.iter().all(|&k| k == 2.5), "{ks:?}");
        assert!(!result
            .warnings
            .iter()
            .any(|w| w.message.contains("override data")));

        // Without direction cosines the guide holds both horizontal axes; the rest still stays.
        let guide = guide_x.replace(
            r#"TYPE="7.000000" STIFFNESS="-1.010100" GAP="-1.010100" FRIC_COEF="0.300000" CNODE="-1.010100" XCOSINE="1.000000""#,
            r#"TYPE="7.000000" STIFFNESS="-1.010100" GAP="-1.010100" FRIC_COEF="0.300000" CNODE="-1.010100" XCOSINE="0.000000""#,
        );
        let result = import_caesar_input_xml(&guide).unwrap();
        assert_eq!(
            support(&result.network),
            piping_ir::SupportKind::Flexible {
                k_trans_kn_m: [rigid; 3],
                k_rot_knm_rad: [0.0; 3]
            }
        );
        assert!(!result
            .warnings
            .iter()
            .any(|w| w.code == "ciiGuideDirection"));
    }

    #[test]
    fn output_export_converts_to_si_and_skips_repeated_reports() {
        let report = r#"<DISPLACEMENT_REPORT NUM_NODES="1" LOADCASE="CASE 4 (SUS) W+P1">
<NODE NUMBER="20"><TRANSLATIONS DX="1.0" DY="-2.5" DZ="0.0" UNITS="mm." CNVCON="25.400000"/>
<ROTATIONS RX="0.5" RY="0.0" RZ="0.0" UNITS="deg."/></NODE></DISPLACEMENT_REPORT>
<RESTRAINT_REPORT NUM_RESTRAINTS="1" LOADCASE="CASE 4 (SUS) W+P1">
<RESTRAINT NODE="10" TYPE="Rigid ANC" TAG="" GUID="">
<FORCES FX="100.0" FY="-200.0" FZ="0.0" RESULTANT="1" UNITS="N." CNVCON="4.448000"/>
<MOMENTS MX="10.0" MY="0.0" MZ="0.0" RESULTANT="1" UNITS="N.m." CNVCON="0.112980"/>
</RESTRAINT></RESTRAINT_REPORT>
<STRESS_REPORT NUM_ELEMENTS="1" LOADCASE="CASE 4 (SUS) W+P1" CODE="B31.3">
<ELEMENT NAME="" FROM_NODE="10" TO_NODE="20" STRESS_UNITS=" MPa" STRESS_CNVCON="0.006895">
<CODE_STRESS FROM="50.0" TO="40.0"/><ALLOWABLE_STRESS FROM="137.9" TO="137.9"/>
<SIF_IN_PLANE FROM="1.0" TO="2.5"/><SIF_OUT_PLANE FROM="1.0" TO="2.1"/></ELEMENT>
</STRESS_REPORT>"#;
        let text = format!(
            r#"<CAESARII VERSION="14" XML_TYPE="Output"><PIPINGMODEL JOBNAME="T">{report}{report}
<HANGER_REPORT NUM_HANGERS="1"><HANGER NODE="20" NUMREQUIRED="1" VERT_MOVEMENT="-40.0" HOT_LOAD="7000.0" TH_INSTALL_LOAD="6000.0" SPRING_RATE="250.0" LOAD_CNVCON="4.448000" MOVEMENT_CNVCON="25.400000" SPRING_CNVCON="1.751200"/></HANGER_REPORT>
</PIPINGMODEL></CAESARII>"#
        );
        let out = parse_caesar_output_xml(&text).unwrap();
        assert_eq!(out.cases.len(), 1);
        assert_eq!(out.repeated_cases, ["CASE 4 (SUS) W+P1"]);
        let case = &out.cases[0];
        assert_eq!(
            (case.number, case.kind.as_str(), case.definition.as_str()),
            (Some(4), "SUS", "W+P1")
        );
        let d = case.displacements[&20];
        assert!((d.translation_m[1] + 0.0025).abs() < 1e-15);
        assert!((d.rotation_rad[0] - 0.5f64.to_radians()).abs() < 1e-15);
        assert_eq!(case.restraints[0].force_n, [100.0, -200.0, 0.0]);
        assert_eq!(case.restraints[0].moment_nm, [10.0, 0.0, 0.0]);
        let s = &case.stresses[0];
        assert!((s.code_pa[0] - 50.0e6).abs() < 1e-6);
        assert_eq!(s.sif_in, [1.0, 2.5]);
        let h = &out.hangers[0];
        assert!((h.rate_n_m - 25_000.0).abs() < 1e-9);
        assert!((h.installed_load_n - 6000.0).abs() < 1e-9);
        assert!((h.vertical_movement_m + 0.040).abs() < 1e-15);
    }

    /// A blank SIF of type 11 is a threaded joint (ASME B31J-2017 Table 1-1 item 5.1); the
    /// `+Y` rest (XML type 17) at 30 acts one way, up after the Z-up conversion.
    #[test]
    fn threaded_joint_and_one_way_rest_import() {
        let sif = r#"<SIF SIF_NUM="1" NODE="20.000000" TYPE="11.000000" SIF_IN="-1.010100" SIF_OUT="-1.010100"/><SIF SIF_NUM="2" NODE="-1.010100" TYPE="-1.010100"/>"#;
        let text = input_xml().replacen("<BEND ", &format!("{sif}<BEND "), 1);
        let result = import_caesar_input_xml(&text).unwrap();
        let data = &result.network.stress_data;
        assert_eq!(
            data.joints.get(&20),
            Some(&piping_ir::PipeJoint::Threaded),
            "{:?}",
            data.joints
        );
        assert_eq!(
            data.one_way_dofs.get(&30),
            Some(&[0, 0, 1]),
            "{:?}",
            data.one_way_dofs
        );
    }

    /// A straight element shorter than 1 % of its diameter has its ends joined, and a bend
    /// whose far tangent falls 0.3 mm short of the next node ends at that node: no sub-mm
    /// beam reaches the stress model.
    #[test]
    fn negligible_elements_and_tangent_leftovers_are_absorbed() {
        let mut raw = parse_caesar_input_xml(&input_xml()).unwrap();
        // 90° bend of R = 381 mm at 20: its far tangent is 381 mm down the next element.
        raw.elements[1].delta = [0.0, -381.3, 0.0];
        raw.elements[1].aux.rigid = 0;
        let mut stub = raw.elements[1].clone();
        stub.aux = Default::default();
        stub.from = 30;
        stub.to = 35;
        stub.delta = [0.0, -0.5, 0.0];
        let mut tail = stub.clone();
        tail.from = 35;
        tail.to = 40;
        tail.delta = [0.0, -1000.0, 0.0];
        raw.elements.extend([stub, tail]);
        let result = crate::cii::import_cii_raw(raw).unwrap();
        let net = &result.network;
        assert!(!net.nodes.iter().any(|n| n.id == 35));
        assert!(net.nodes.iter().any(|n| n.id == 40));
        assert!(result.warnings.iter().any(|w| w.code == "ciiShortElement"));
        let at = |id| net.nodes.iter().find(|n| n.id == id).unwrap().position;
        for e in &net.edges {
            let (a, b) = (at(e.from), at(e.to));
            let length =
                ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt();
            assert!(length > 1e-3, "edge {}-{}: {length} m", e.from, e.to);
        }
        assert!(net
            .stress_data
            .sections
            .values()
            .any(|s| s.bend_arc.is_some()));
    }

    #[test]
    fn output_export_reads_element_global_forces() {
        let text = r#"<CAESARII VERSION="14" XML_TYPE="Output"><PIPINGMODEL JOBNAME="T">
<GLOBAL_FORCE_REPORT NUM_ELEMENTS="1" LOADCASE="CASE 8 (EXP) L8=L3-L5">
<ELEMENT NAME="" FROM_NODE="5" TO_NODE="10"><FORCES><FROM FX="0.0" FY="14435.26" FZ="0.0"/>
<TO FX="0.0" FY="-13170.9" FZ="0.0"/></FORCES><MOMENTS><FROM MX="61006.79" MY="0.0" MZ="-18242.25"/>
<TO MX="-54856.66" MY="0.0" MZ="18242.25"/></MOMENTS>
<UNITS FORCE=" N." MOMENT=" N.m. " FORCE_CNVCON="4.448000" MOMENT_CNVCON="0.112980"/></ELEMENT>
</GLOBAL_FORCE_REPORT></PIPINGMODEL></CAESARII>"#;
        let out = parse_caesar_output_xml(text).unwrap();
        let f = &out.cases[0].forces[0];
        assert_eq!((f.from, f.to), (5, 10));
        assert_eq!(f.force_n[0], [0.0, 14435.26, 0.0]);
        assert_eq!(f.moment_nm[1], [-54856.66, 0.0, 18242.25]);
    }

    #[test]
    fn english_cnvcon_is_not_snapped() {
        assert_eq!(si_factor(1.0, SI_IN), SI_IN);
        assert_eq!(si_factor(25.4, SI_IN), 1e-3);
        assert_eq!(si_factor(0.006895, SI_PSI), 1e6);
        assert_eq!(si_factor(4.448, SI_LBF), 1.0);
    }
}
