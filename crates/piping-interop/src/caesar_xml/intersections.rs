//! `SIF` records of the CAESAR II XML input export: which attributes are entered stress data,
//! and which intersections the export leaves without a type.

use std::collections::{BTreeMap, BTreeSet};

use super::{given, node_number, XmlElement};
use crate::cii::CiiRaw;
use crate::ImportWarning;

/// `true` when the record enters a stress factor or fitting dimension. `BRANCHNODE` is a node
/// number, so on its own it does not make a record a user-entered SIF.
pub(super) fn stated(sif: &XmlElement) -> bool {
    sif.attrs.iter().any(|(key, _)| {
        !matches!(key.as_str(), "SIF_NUM" | "NODE" | "TYPE" | "BRANCHNODE")
            && given(sif, key).is_some_and(|v| v != 0.0)
    })
}

fn leg_counts(raw: &CiiRaw) -> BTreeMap<usize, usize> {
    let mut meeting = BTreeMap::<usize, usize>::new();
    for e in &raw.elements {
        for node in [e.from, e.to] {
            if node > 0 {
                *meeting.entry(node).or_default() += 1;
            }
        }
    }
    meeting
}

/// Directed input ends to inspect even when calculated stress happens to
/// match. These labels carry no factors and cannot select a fitting.
pub fn fitting_checks(raw: &CiiRaw) -> BTreeMap<[usize; 2], &'static str> {
    use crate::cii::CiiElement;
    let mut legs = BTreeMap::<usize, Vec<&CiiElement>>::new();
    for e in &raw.elements {
        for n in [e.from, e.to] {
            legs.entry(n).or_default().push(e);
        }
    }
    let mut records = BTreeMap::<usize, Vec<_>>::new();
    for s in raw.sifs.iter().flatten() {
        records.entry(s.node).or_default().push(s);
    }
    let mut ends = BTreeMap::new();
    for (&node, at) in &legs {
        let n = at.len();
        let reason = if let Some(items) = records.get(&node) {
            if items.iter().any(|s| s.stated) {
                "enteredSifData"
            } else if items.iter().all(|s| s.sif_type == 0) {
                if n >= 3 {
                    "untypedJunction"
                } else {
                    "blankSif"
                }
            } else if n < 3 && items.iter().any(|s| matches!(s.sif_type, 1..=6)) {
                "missingBranch"
            } else if items.iter().any(|s| !matches!(s.sif_type,0..=6 | 11..=13)) {
                "unknownSif"
            } else {
                continue;
            }
        } else if n >= 3 {
            "untypedJunction"
        } else if let [a, b] = at.as_slice() {
            let Some(u) = raw.units else { continue };
            let (d1, d2) = (a.od * 25.4 / u[20], b.od * 25.4 / u[20]);
            if super::same_od_mm(d1, d2) {
                continue;
            }
            let body = match (a.to == node, b.to == node) {
                (true, false) => Some((*a, *b)),
                (false, true) => Some((*b, *a)),
                _ => None,
            };
            // The preceding pipe may be a transition body. Inspect its other
            // end only if the inlet and outlet are uniquely identifiable.
            let mut label = "sizeChange";
            if let Some((e, next)) = body {
                if e.aux.bend == 0
                    && e.aux.rigid == 0
                    && e.aux.expansion_joint == 0
                    && e.from != next.to
                {
                    let norm = next.delta.iter().map(|x| x * x).sum::<f64>().sqrt();
                    let along = e
                        .delta
                        .iter()
                        .zip(next.delta)
                        .map(|(a, b)| a * b)
                        .sum::<f64>()
                        * 25.4
                        / (norm * u[0]);
                    label = match super::reducer_table_length_mm(d1, d2) {
                        None => "unlistedSize",
                        Some(h) if along.is_finite() && (along - h).abs() > 1. => "offTableLength",
                        _ => "sizeChange",
                    };
                    ends.entry([e.from, node]).or_insert(label);
                }
            }
            label
        } else {
            continue;
        };
        for e in at {
            if e.aux.rigid == 0 {
                ends.insert([node, if e.from == node { e.to } else { e.from }], reason);
            }
        }
    }
    ends
}

fn untyped(meeting: &BTreeMap<usize, usize>, typed: &BTreeSet<usize>) -> BTreeSet<usize> {
    meeting
        .iter()
        .filter_map(|(&n, &k)| (k >= 3 && !typed.contains(&n)).then_some(n))
        .collect()
}

/// Report what the `SIF` records leave open. `sifs` holds every record of the model.
pub(super) fn report(raw: &mut CiiRaw, sifs: &[&XmlElement], no_intersections: bool) {
    let meeting = leg_counts(raw);
    let mut typed = BTreeSet::new();
    let mut empty = BTreeSet::new();
    let mut absent_branches = BTreeSet::new();
    for sif in sifs {
        let node = node_number(sif, "NODE");
        if node == 0 {
            continue;
        }
        if given(sif, "TYPE").is_some_and(|t| t.round() != 0.0) {
            typed.insert(node);
        } else if !stated(sif) {
            empty.insert(node);
        }
        let branch = node_number(sif, "BRANCHNODE");
        if branch > 0 && !meeting.contains_key(&branch) {
            absent_branches.insert((node, branch));
        }
    }

    let untyped: Vec<String> = untyped(&meeting, &typed)
        .iter()
        .map(|n| n.to_string())
        .collect();
    if !untyped.is_empty() {
        let count = if no_intersections {
            "NUMISECT is zero. "
        } else {
            ""
        };
        raw.format_warnings.push(ImportWarning::new(
            "ciiXmlIntersectionUntyped",
            format!(
                "{count}Three or more elements meet with no intersection type in the XML. The import leaves it undeclared; the stress analysis evaluates an undeclared 90° tee as a fabricated tee. Confirm the fitting and set its branch type at: {}",
                untyped.join(", ")
            ),
            None,
        ));
    }

    // Intersections are listed above; these are the remaining records with nothing to transfer.
    let empty: Vec<String> = empty
        .iter()
        .filter(|node| !typed.contains(node) && meeting.get(node).is_none_or(|&n| n < 3))
        .map(|node| node.to_string())
        .collect();
    if !empty.is_empty() {
        raw.format_warnings.push(ImportWarning::new(
            "ciiXmlSifEmpty",
            format!(
                "SIF records with a node but no type or values; no SIF is applied. Check the source input at: {}",
                empty.join(", ")
            ),
            None,
        ));
    }

    if !absent_branches.is_empty() {
        raw.format_warnings.push(ImportWarning::new(
            "ciiXmlBranchNode",
            format!(
                "SIF BRANCHNODE is not an element node and is not used; the branch is taken from the connected elements. Check the branch at: {}",
                absent_branches
                    .iter()
                    .map(|(node, branch)| format!("{node} (BRANCHNODE {branch})"))
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
            None,
        ));
    }
}
