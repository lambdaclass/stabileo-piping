//! Wall schedules declared by PCF components.
//!
//! PCF has no standard wall field. Writers put the schedule in the item description, on the
//! component or in its `MATERIALS` entry, or in a private `SCHEDULE` or `WALL-THICKNESS`
//! attribute. A declaration is used only when every one on the component names the same
//! catalog wall. Anything else keeps the default and is reported.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use piping_ir::lookup_pipe;

use super::{PcfRaw, PcfRecord, DEFAULT_SCHEDULE};
use crate::{closest_schedule, ImportWarning, WALL_ROUNDING_MM};

/// Catalog size of one leg of a component.
#[derive(Debug, Clone)]
pub(super) struct PipeSize {
    pub dn: u32,
    pub schedule: String,
    /// The schedule comes from the file, not from the default.
    pub declared: bool,
}

impl PipeSize {
    pub fn assumed(dn: u32) -> Self {
        Self {
            dn,
            schedule: default_schedule(dn).to_string(),
            declared: false,
        }
    }

    pub fn same_pipe(&self, other: &Self) -> bool {
        self.dn == other.dn && self.schedule == other.schedule
    }
}

/// What one component says about its wall, before its bore is known.
#[derive(Debug, Clone, Default, PartialEq)]
pub(super) struct Declared {
    schedules: Vec<&'static str>,
    walls_mm: Vec<f64>,
    /// Text in the place of a schedule or wall that is neither.
    unread: Vec<String>,
}

/// Designations of B36.10M and B36.19M, by the name the catalog lists them under.
fn designation(token: &str) -> Option<&'static str> {
    const NAMES: &[&str] = &[
        "5", "5S", "10", "10S", "20", "30", "40", "60", "80", "100", "120", "140", "160", "STD",
        "XS", "XXS",
    ];
    match token {
        "40S" => Some("STD"),
        "80S" | "XH" => Some("XS"),
        "XXH" => Some("XXS"),
        _ => NAMES.iter().copied().find(|n| *n == token),
    }
}

fn is_schedule_word(token: &str) -> bool {
    matches!(token, "SCH" | "SCHD" | "SCHED" | "SCHEDULE")
}

/// The value written against the keyword, as in `SCH40`, `SCH.40` or `SCH-40`.
fn glued_value(token: &str) -> Option<&str> {
    let rest = token.strip_prefix("SCH")?;
    let value = rest.trim_start_matches(['.', '-', ':']);
    let number = value.starts_with(|c: char| c.is_ascii_digit());
    (number || designation(value).is_some()).then_some(value)
}

/// Separates `40X80`, `10SX40S` and `40XSCH`, where both sides are schedules.
fn split_pair(token: &str) -> Option<[&str; 3]> {
    let start = if token.starts_with("SCH") { 3 } else { 0 };
    let at = start + token[start..].find('X')?;
    let (left, right) = (&token[..at], &token[at + 1..]);
    let left_ok = designation(left).is_some() || glued_value(left).is_some();
    let right_ok = designation(right).is_some() || right.starts_with("SCH");
    (left_ok && right_ok).then_some([left, "X", right])
}

impl Declared {
    fn read_text(&mut self, text: &str) {
        let mut spaced = String::with_capacity(text.len() + 8);
        for c in text.to_uppercase().chars() {
            match c {
                ',' | ';' | '(' | ')' => spaced.push(' '),
                '/' => spaced.push_str(" / "),
                c => spaced.push(c),
            }
        }
        let tokens: Vec<&str> = spaced
            .split_whitespace()
            .map(|t| t.trim_end_matches(['.', ':']))
            .filter(|t| !t.is_empty() && *t != "-")
            .flat_map(|t| match split_pair(t) {
                Some(parts) => parts.to_vec(),
                None => vec![t],
            })
            .collect();

        let mut i = 0;
        while i < tokens.len() {
            let token = tokens[i];
            i += 1;
            let value = if is_schedule_word(token) {
                // `SCHEDULE SCH 40` carries the value after the last keyword.
                if tokens.get(i).is_some_and(|t| is_schedule_word(t) || glued_value(t).is_some()) {
                    continue;
                }
                let Some(&next) = tokens.get(i) else { break };
                i += 1;
                next
            } else if let Some(value) = glued_value(token) {
                value
            } else {
                let named = match token.strip_prefix("S-") {
                    // `S-STD`, also written `S- STD`. `S-40` is left alone: it may be a tag.
                    Some("") => tokens.get(i).copied(),
                    Some(rest) => Some(rest),
                    None if matches!(token, "XS" | "XXS" | "XXH") => Some(token),
                    None if token == "STD"
                        && matches!(tokens.get(i), Some(&("WT" | "WALL" | "WEIGHT"))) =>
                    {
                        Some(token)
                    }
                    None => None,
                }
                .filter(|v| v.starts_with(['S', 'X']))
                .and_then(designation);
                if token == "S-" && named.is_some() {
                    i += 1;
                }
                self.schedules.extend(named);
                continue;
            };
            match designation(value) {
                Some(name) => self.schedules.push(name),
                None => self.unread.push(value.to_string()),
            }
            // `SCH 40/80` and `SCH 40 X 80` name both ends of a reducing fitting.
            while matches!(tokens.get(i), Some(&("/" | "X"))) {
                let Some(name) = tokens.get(i + 1).and_then(|t| designation(t)) else {
                    break;
                };
                self.schedules.push(name);
                i += 2;
            }
        }
    }

    fn read_wall(&mut self, values: &[String], default_to_mm: f64) {
        let text = values.join(" ").to_uppercase();
        let text = text.trim();
        if text.is_empty() {
            return;
        }
        let (number, to_mm) = if let Some(n) = text.strip_suffix("MM") {
            (n, 1.0)
        } else if let Some(n) = ["INCH", "IN", "\""].iter().find_map(|u| text.strip_suffix(u)) {
            (n, 25.4)
        } else {
            (text, default_to_mm)
        };
        match number.trim().parse::<f64>() {
            Ok(v) if v.is_finite() && v > 0.0 => self.walls_mm.push(v * to_mm),
            _ => self.unread.push(text.to_string()),
        }
    }

    fn read_record(&mut self, record: &PcfRecord, wall_to_mm: f64) {
        for a in &record.attributes {
            match a.key.as_str() {
                "ITEM-DESCRIPTION" | "DESCRIPTION" => self.read_text(&a.values.join(" ")),
                "SCHEDULE" if !a.values.is_empty() => {
                    self.read_text(&format!("SCH {}", a.values.join(" ")));
                }
                "WALL-THICKNESS" | "WALLTHICKNESS" => self.read_wall(&a.values, wall_to_mm),
                _ => {}
            }
        }
    }

    fn is_empty(&self) -> bool {
        self.schedules.is_empty() && self.walls_mm.is_empty() && self.unread.is_empty()
    }

    /// The one catalog schedule these declarations agree on, or why there is none.
    fn resolve(&self, dn: u32) -> Result<&'static str, String> {
        let mut found: Vec<(&'static str, f64)> = Vec::new();
        for &name in &self.schedules {
            let dims = lookup_pipe(dn, name)
                .ok_or_else(|| format!("Sch {name} is not in the catalog for DN {dn}"))?;
            found.push((name, dims.wall_m * 1000.0));
        }
        for &wall in &self.walls_mm {
            let hit = closest_schedule(dn, wall)
                .filter(|(_, w)| (w - wall).abs() <= WALL_ROUNDING_MM)
                .ok_or_else(|| format!("wall {wall:.2} mm matches no catalog schedule for DN {dn}"))?;
            found.push(hit);
        }
        // A wall settles text such as `SCH 1.00" WALL`. A second schedule does not.
        if !self.unread.is_empty() && self.walls_mm.is_empty() {
            return Err(format!("'{}' is not a schedule", self.unread.join("', '")));
        }
        let Some(&(name, wall)) = found.first() else {
            return Err("no usable schedule".to_string());
        };
        if found.iter().any(|(_, w)| (w - wall).abs() > WALL_ROUNDING_MM) {
            let walls: BTreeSet<String> = found.iter().map(|(_, w)| format!("{w:.2}")).collect();
            let walls: Vec<String> = walls.into_iter().collect();
            return Err(format!("it declares different walls for DN {dn}: {} mm", walls.join(", ")));
        }
        Ok(name)
    }
}

/// Default for a size. Schedule 40 does not exist for DN 750, where Standard weight stands in.
pub(super) fn default_schedule(dn: u32) -> &'static str {
    if lookup_pipe(dn, DEFAULT_SCHEDULE).is_some() {
        DEFAULT_SCHEDULE
    } else {
        "STD"
    }
}

/// Reads declarations from a component and the `MATERIALS` entry of its item code.
pub(super) struct WallReader<'a> {
    materials: HashMap<String, &'a PcfRecord>,
    wall_to_mm: f64,
}

/// Assigns schedules and keeps the record of where each one came from.
#[derive(Default)]
pub(super) struct Schedules {
    /// Component lines by schedule read from the file.
    read: BTreeMap<&'static str, BTreeSet<usize>>,
    assumed: BTreeMap<&'static str, BTreeSet<usize>>,
    unresolved: BTreeSet<(usize, u32)>,
}

impl<'a> WallReader<'a> {
    pub fn new(pcf: &'a PcfRaw, bore_is_inches: bool) -> Self {
        let mut materials = HashMap::new();
        for r in &pcf.materials {
            if r.record_type == "ITEM-CODE" && !r.values.is_empty() {
                materials.entry(r.values.join(" ")).or_insert(r);
            }
        }
        Self {
            materials,
            wall_to_mm: if bore_is_inches { 25.4 } else { 1.0 },
        }
    }

    pub fn declared(&self, r: &PcfRecord) -> Declared {
        let mut declared = Declared::default();
        declared.read_record(r, self.wall_to_mm);
        let material = r
            .attribute("ITEM-CODE")
            .and_then(|a| self.materials.get(&a.values.join(" ")));
        if let Some(material) = material {
            declared.read_record(material, self.wall_to_mm);
        }
        declared
    }
}

impl Schedules {
    pub fn assign(
        &mut self,
        declared: &Declared,
        dn: u32,
        line: usize,
        warnings: &mut Vec<ImportWarning>,
    ) -> PipeSize {
        let assumed = PipeSize::assumed(dn);
        if declared.is_empty() {
            self.assumed
                .entry(default_schedule(dn))
                .or_default()
                .insert(line);
            return assumed;
        }
        match declared.resolve(dn) {
            Ok(name) => {
                self.read.entry(name).or_default().insert(line);
                PipeSize {
                    dn,
                    schedule: name.to_string(),
                    declared: true,
                }
            }
            Err(reason) => {
                if self.unresolved.insert((line, dn)) {
                    warnings.push(ImportWarning::new(
                        "pcfScheduleUnresolved",
                        format!(
                            "Declared wall not used: {reason}. Sch {} is in the model. Enter the wall from the line specification.",
                            assumed.schedule
                        ),
                        Some(line),
                    ));
                }
                assumed
            }
        }
    }

    pub fn report(self, warnings: &mut Vec<ImportWarning>) {
        if !self.read.is_empty() {
            let list: Vec<String> = self
                .read
                .iter()
                .map(|(name, lines)| format!("Sch {name} ({})", lines.len()))
                .collect();
            warnings.push(ImportWarning::new(
                "pcfScheduleRead",
                format!(
                    "Read schedules from component data, with component counts: {}",
                    list.join(", ")
                ),
                None,
            ));
        }
        for (name, lines) in &self.assumed {
            // Beside declared walls, an assumed one is a change of section the line may not have.
            let which = if self.read.is_empty() {
                String::new()
            } else {
                let shown: Vec<String> = lines.iter().take(8).map(usize::to_string).collect();
                let more = lines.len() - shown.len();
                format!(
                    ". Other components declare theirs. Check source lines {}{}",
                    shown.join(", "),
                    if more > 0 { format!(" and {more} more") } else { String::new() }
                )
            };
            warnings.push(ImportWarning::new(
                "assumedSchedule",
                format!(
                    "Assumed Schedule {name} for {} component(s) that declare no schedule{which}",
                    lines.len()
                ),
                lines.first().copied().filter(|_| lines.len() == 1),
            ));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(s: &str) -> Declared {
        let mut d = Declared::default();
        d.read_text(s);
        d
    }

    #[test]
    fn descriptions_yield_only_explicit_designations() {
        for (s, want) in [
            ("PIPE, SCH 160, SMLS", vec!["160"]),
            ("PIPE SCH40 A106", vec!["40"]),
            ("PIPE SCH.10S", vec!["10S"]),
            ("PIPE, SCHEDULE  80", vec!["80"]),
            ("PIPE, B36.10M, BE, SMLS, S- STD", vec!["STD"]),
            ("ELBOW, S-XS", vec!["XS"]),
            ("PIPE, SMLS, XXS, PE", vec!["XXS"]),
            ("PIPE, Std Wt, BBE", vec!["STD"]),
            ("PIPE SCH 40S/STD", vec!["STD", "STD"]),
            ("REDUCER, SCH 40 X SCH 80", vec!["40", "80"]),
            ("REDUCER, SCH 40/80", vec!["40", "80"]),
            ("REDUCER, SCH 10SX40S", vec!["10S", "STD"]),
            ("REDUCER, SCH40XSCH 80", vec!["40", "80"]),
            ("NIPPLE, SCH 80 X 4 LG", vec!["80"]),
            // Tags, standards, ratings and other languages.
            ("SPEC S-0051, STD B16.5, 40, S-40", vec![]),
            ("SCHRAUBE M20 X 80", vec![]),
            ("ROHR DN80", vec![]),
        ] {
            let d = text(s);
            assert_eq!(d.schedules, want, "{s}");
            assert!(d.unread.is_empty(), "{s}");
        }
        assert_eq!(text("PIPE, SCH SPC1.429").unread, ["SPC1.429"]);
        assert_eq!(text("PIPE, SCH 1.00\" WALL").unread, ["1.00\""]);
    }

    #[test]
    fn every_default_exists_in_the_catalog() {
        for &dn in piping_ir::STANDARD_DNS {
            assert!(lookup_pipe(dn, default_schedule(dn)).is_some(), "DN {dn}");
        }
    }
}
