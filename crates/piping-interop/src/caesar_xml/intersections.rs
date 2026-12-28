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

/// Report what the `SIF` records leave open. `sifs` holds every record of the model.
pub(super) fn report(raw: &mut CiiRaw, sifs: &[&XmlElement], no_intersections: bool) {
    let mut meeting: BTreeMap<usize, usize> = BTreeMap::new();
    for e in &raw.elements {
        for node in [e.from, e.to] {
            if node > 0 {
                *meeting.entry(node).or_default() += 1;
            }
        }
    }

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

    let untyped: Vec<String> = meeting
        .iter()
        .filter(|&(node, &count)| count >= 3 && !typed.contains(node))
        .map(|(node, _)| node.to_string())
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
