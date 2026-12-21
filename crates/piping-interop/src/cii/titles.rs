//! Private data in the writer's otherwise blank VERSION title rows 2–59.
//! Keep row 1 for the job name and row 60 for the CAESAR interface.
//! Native RIGID, pipe and FORCMNT records remain the inputs to CAESAR.
use super::CiiSegment;
use crate::{pcf::pump::Pump, ImportWarning};
use piping_ir::{NodeId, PipingNetwork};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fmt::Write,
};

const PUMPS: &str = "STABILEO-PUMPS-V1";
const LOADS: &str = "STABILEO-LOADS-V1";
const ROWS: usize = 57;
const WIDTH: usize = 75;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PumpRecord {
    pub index: usize,
    pub from: NodeId,
    pub to: NodeId,
    pub pump: Pump,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct LoadRecord {
    pub node: NodeId,
    pub permanent: [f64; 6],
    pub operating: [Option<[f64; 6]>; 9],
}

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Titles {
    pub pumps: Vec<PumpRecord>,
    pub loads: Vec<LoadRecord>,
}

// FNV-1a for accidental edits, not authentication. Include native data from
// CONTROL to EOF, allowing CRLF/LF conversions but no changes to field values.
fn checksum(payload: &str, body: &str) -> u64 {
    payload
        .bytes()
        .chain(body.lines().flat_map(|line| line.bytes().chain(*b"\n")))
        .fold(0xcbf29ce484222325, |h, b| {
            (h ^ u64::from(b)).wrapping_mul(0x100000001b3)
        })
}

impl Titles {
    fn encode(&self) -> Option<String> {
        if self.pumps.is_empty() && self.loads.is_empty() {
            return None;
        }
        let mut ascii = String::new();
        for c in serde_json::to_string(self).ok()?.chars() {
            if c.is_ascii_graphic() {
                ascii.push(c);
            } else {
                for word in c.encode_utf16(&mut [0; 2]) {
                    write!(ascii, "\\u{word:04x}").ok()?;
                }
            }
            if ascii.len() > WIDTH * ROWS {
                return None;
            }
        }
        Some(ascii)
    }

    fn header(&self, sum: u64) -> String {
        let mut parts = Vec::new();
        if !self.pumps.is_empty() {
            parts.push(PUMPS);
        }
        if !self.loads.is_empty() {
            parts.push(LOADS);
        }
        format!("{} {sum:016x}", parts.join(" "))
    }

    pub(crate) fn write(mut self, text: &mut String, body: &str, warnings: &mut BTreeSet<String>) {
        let mut rows = Vec::new();
        let mut payload = self.encode();
        // Give pumps priority. Losing load partition still leaves the summed native F vectors.
        if payload.is_none() && !self.loads.is_empty() {
            warnings.insert("Private load data exceeds the CII title capacity. Permanent and operating loads return combined in the F vectors. Keep the project JSON.".into());
            self.loads.clear();
            payload = self.encode();
        }
        if let Some(payload) = payload {
            rows.push(self.header(checksum(&payload, body)));
            for chunk in payload.as_bytes().chunks(WIDTH) {
                rows.push(std::str::from_utf8(chunk).unwrap().to_owned());
            }
            if !self.pumps.is_empty() {
                warnings.insert("Private Stabileo title text exposes readable pump tags, curves, flow direction, nozzle sizes and any centre or shaft data. CAESAR sees structural elements only. Changing the file may discard pump data.".into());
            }
            if !self.loads.is_empty() {
                warnings.insert("Private Stabileo title text includes the permanent and operating portions of nodal loads. CAESAR sees the combined F vectors. Editing the file may discard the split.".into());
            }
        } else if !self.pumps.is_empty() {
            warnings.insert(format!("Private pump data exceeds the CII title capacity. All {} pump definitions omitted. Keep the project JSON.", self.pumps.len()));
        }
        for i in 0..59 {
            let row = rows.get(i).map_or("", String::as_str);
            writeln!(text, "  {row:<WIDTH$}\r").unwrap();
        }
    }

    fn decode(input: &str) -> Option<Self> {
        let mut lines = input.lines();
        if lines.next()?.trim_start_matches('\u{feff}') != "#$ VERSION" {
            return None;
        }
        if lines.next()? != "   5.000000E+00 1.400000E+01    1252" {
            return None;
        }
        lines.next()?.strip_prefix("  ")?;
        let header = lines.next()?.strip_prefix("  ")?.trim_end();
        let mut payload = String::new();
        for _ in 0..ROWS {
            let row = lines.next()?.strip_prefix("  ")?;
            if !row.is_ascii() || row.len() != WIDTH {
                return None;
            }
            payload.push_str(row.trim_end());
        }
        if !lines.next()?.trim().is_empty() || lines.next()? != "#$ CONTROL" {
            return None;
        }
        let body = &input[input.find("\n#$ CONTROL")? + 1..];
        let result: Self = serde_json::from_str(&payload).ok()?;
        if result.encode()? != payload || header != result.header(checksum(&payload, body)) {
            return None;
        }
        Some(result)
    }
}

#[derive(Default)]
pub(super) struct Extensions {
    pub pumps: BTreeMap<usize, Pump>,
    pub loads: Vec<LoadRecord>,
}

impl Extensions {
    fn validated(input: &str, segments: &[CiiSegment]) -> Option<Self> {
        let records = Titles::decode(input)?;
        let mut pumps = BTreeMap::new();
        for r in records.pumps {
            r.pump.valid_dn()?;
            let mut matches = segments
                .iter()
                .enumerate()
                .filter(|(_, s)| s.source_idx == r.index);
            let (i, s) = matches.next()?;
            if matches.next().is_some()
                || (r.from, r.to) != (s.from, s.to)
                || pumps.insert(i + 1, r.pump).is_some()
            {
                return None;
            }
        }
        let mut nodes = BTreeSet::new();
        if records.loads.iter().any(|l| !nodes.insert(l.node)) {
            return None;
        }
        Some(Self {
            pumps,
            loads: records.loads,
        })
    }

    pub fn read(input: &str, segments: &[CiiSegment], warnings: &mut Vec<ImportWarning>) -> Self {
        let header = input.lines().nth(3).unwrap_or_default().trim_start();
        if !header.starts_with("STABILEO-PUMPS-") && !header.starts_with("STABILEO-LOADS-") {
            return Self::default();
        }
        if let Some(data) = Self::validated(input, segments) {
            if !data.pumps.is_empty() {
                warnings.push(ImportWarning::new("ciiPumpExtension",
                    format!("Read {} pump(s) from private Stabileo title text. CAESAR II uses only the structural records. Check flow direction, boundaries and nozzle geometry.", data.pumps.len()), Some(4)));
            }
            data
        } else {
            if header.contains("STABILEO-PUMPS-") {
                warnings.push(ImportWarning::new("ciiPumpUnavailable",
                    "The private Stabileo pump extension is invalid, unsupported or stale. Used native structural records only. Restore pump data before hydraulic analysis.", Some(4)));
            }
            if header.contains("STABILEO-LOADS-") {
                warnings.push(ImportWarning::new("ciiLoadSplitUnavailable",
                    "The private Stabileo load extension is invalid, unsupported or stale. F vectors remain operating loads. Review sustained loads.", Some(4)));
            }
            Self::default()
        }
    }

    // Reject the entire split if the native sums or node assignments disagree.
    // Restore the actual source operands, including exact cancellation to zero.
    pub fn restore_loads(self, net: &mut PipingNetwork, warnings: &mut Vec<ImportWarning>) {
        if self.loads.is_empty() {
            return;
        }
        let cases = &mut net.stress_data.cases;
        for l in &self.loads {
            let consistent = net.nodes.iter().any(|n| n.id == l.node)
                && l.operating.iter().enumerate().all(|(i, op)| {
                    let Some(case) = cases.get(&format!("OPE{}", i + 1)) else {
                        return op.is_none();
                    };
                    let native = case.loads.get(&l.node).copied().unwrap_or_default();
                    let operating = op.unwrap_or_default();
                    (0..6).all(|j| {
                        let sum = l.permanent[j] + operating[j];
                        sum.is_finite() && (sum - native[j]).abs() <= 1e-11 + 1e-6 * sum.abs()
                    })
                });
            if !consistent {
                warnings.push(ImportWarning::new("ciiLoadSplitUnavailable",
                    format!("Private load data at node {} disagrees with the native records. All F vectors remain operating loads.", l.node), Some(4)));
                return;
            }
        }
        warnings.push(ImportWarning::new("ciiLoadSplitExtension",
            format!("Restored permanent and operating loads at {} node(s) from private Stabileo title text. Verify sustained combinations in CAESAR.", self.loads.len()), Some(4)));
        for l in self.loads {
            net.nodes
                .iter_mut()
                .find(|n| n.id == l.node)
                .unwrap()
                .external_load_kn = Some(l.permanent);
            for (i, op) in l.operating.into_iter().enumerate() {
                if let Some(case) = cases.get_mut(&format!("OPE{}", i + 1)) {
                    if let Some(load) = op {
                        case.loads.insert(l.node, load);
                    } else {
                        case.loads.remove(&l.node);
                    }
                }
            }
        }
    }
}
