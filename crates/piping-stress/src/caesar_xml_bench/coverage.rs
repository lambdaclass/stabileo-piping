//! Compare the identities of printed rows before any aggregation by node or run.
//! A report can be filtered even when its declared row count is correct.
use super::{CaesarCase, CaseReport};
use std::cmp::Reverse;
use std::collections::BTreeMap;

pub(super) fn annotate(cases: &[CaesarCase], reports: &mut [CaseReport]) {
    compare(
        cases,
        reports,
        "DISPLACEMENT_REPORT",
        |c| c.displacements.keys().copied(),
        |node| format!("N{node}"),
    );
    compare(
        cases,
        reports,
        "RESTRAINT_REPORT",
        |c| {
            c.restraints
                .iter()
                .map(|r| (r.node, r.restraint_type.as_str()))
        },
        |(node, kind)| {
            // Keep the full TYPE for matching, but bound text copied into notes.
            let label = match *kind {
                "" => "(untyped)",
                s if s.len() <= 40
                    && !s.contains(['/', '\\'])
                    && !s.chars().any(char::is_control) =>
                {
                    s
                }
                _ => "(type omitted)",
            };
            format!("N{node} {label}")
        },
    );
    let element = |(from, to): &(usize, usize)| format!("N{from}→N{to}");
    compare(
        cases,
        reports,
        "STRESS_REPORT",
        |c| c.stresses.iter().map(|e| (e.from, e.to)),
        element,
    );
    compare(
        cases,
        reports,
        "GLOBAL_FORCE_REPORT",
        |c| {
            let forces = if super::is_alternate(c) {
                &[][..]
            } else {
                &c.forces[..]
            };
            forces.iter().map(|e| (e.from, e.to))
        },
        element,
    );
}

fn counts<K: Ord>(keys: impl Iterator<Item = K>) -> BTreeMap<K, usize> {
    let mut result = BTreeMap::new();
    for key in keys {
        *result.entry(key).or_default() += 1;
    }
    result
}

// Use one real report per family, with the lowest numbered case breaking ties.
// An absent and an empty report both have no keys in CaesarCase. Neither
// provides evidence of which records should have been exported.
fn compare<'a, K: Ord, I: ExactSizeIterator<Item = K>>(
    cases: &'a [CaesarCase],
    reports: &mut [CaseReport],
    family: &str,
    keys: impl Fn(&'a CaesarCase) -> I,
    describe: impl Fn(&K) -> String,
) {
    let Some((index, source)) = cases
        .iter()
        .enumerate()
        .min_by_key(|(_, c)| (Reverse(keys(c).len()), c.number.is_none(), c.number))
    else {
        return;
    };
    let size = keys(source).len();
    if size == 0 {
        return;
    }
    let anchor = source.number.map_or_else(
        || format!("output case #{}", index + 1),
        |n| format!("L{n}"),
    );
    let reference = counts(keys(source));
    for (i, (case, report)) in cases.iter().zip(reports).enumerate() {
        let rows = keys(case);
        let here = rows.len();
        if i == index || here == 0 {
            continue;
        }
        let current = counts(rows);
        let shared: usize = current
            .iter()
            .map(|(key, &n)| n.min(reference.get(key).copied().unwrap_or(0)))
            .sum();
        if shared == here && shared == size {
            continue;
        }
        let mut note =
            format!("Report coverage differs · {family} · Row count {here} vs {size} in {anchor}.");
        // Only scan far enough to show a few examples, even if a single
        // large reference is compared with many one-row reports.
        for (side, delta, a, b) in [
            (anchor.as_str(), size - shared, &reference, &current),
            ("this case", here - shared, &current, &reference),
        ] {
            if delta == 0 {
                continue;
            }
            let examples = a
                .iter()
                .filter_map(|(key, &n)| {
                    let extra = n.saturating_sub(b.get(key).copied().unwrap_or(0));
                    match extra {
                        0 => None,
                        1 => Some(describe(key)),
                        _ => Some(format!("{} ×{extra}", describe(key))),
                    }
                })
                .take(3)
                .collect::<Vec<_>>()
                .join(", ");
            note.push_str(&format!(
                " Only in {side} · {delta} (including {examples})."
            ));
        }
        note.push_str(" Check case scope and export filters.");
        report.notes.push(note);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use piping_interop::caesar_xml::{
        parse_caesar_output_xml, CaesarElementForce, CaesarElementStress, CaesarRestraintLoad,
    };

    fn motions(number: u32, nodes: &[usize]) -> CaesarCase {
        let rows = nodes
            .iter()
            .map(|n| {
                format!(
                    r#"<NODE NUMBER="{n}"><TRANSLATIONS DX="0" DY="1" DZ="0" CNVCON="25.4"/>
            <ROTATIONS RX="0" RY="0" RZ="0" UNITS="deg."/></NODE>"#
                )
            })
            .collect::<String>();
        let xml = format!(
            r#"<CAESARII XML_TYPE="Output"><PIPINGMODEL>
            <DISPLACEMENT_REPORT NUM_NODES="{}" LOADCASE="CASE {number} (OPE) W">{rows}</DISPLACEMENT_REPORT>
            </PIPINGMODEL></CAESARII>"#,
            nodes.len()
        );
        parse_caesar_output_xml(&xml).unwrap().cases.remove(0)
    }

    #[test]
    fn consistent_counts_can_hide_a_subset_or_substitution() {
        let cases = [
            motions(4, &[10, 30]),
            motions(8, &[10, 30, 99]),
            motions(2, &[10, 20, 30]),
            motions(9, &[]),
        ];
        let mut reports: [CaseReport; 4] = Default::default();
        reports[0].notes.push("Existing note".into());
        reports[0].vector("Motion", 10, [1.; 3], [2.; 3], 1.);
        annotate(&cases, &mut reports);
        assert_eq!(reports[0].rows.len(), 1);
        assert_eq!(reports[0].rows[0].reference, [1.; 3]);
        assert_eq!(reports[0].rows[0].calculated, [2.; 3]);
        assert_eq!(reports[0].notes.len(), 2);
        assert_eq!(reports[0].notes[0], "Existing note");
        let short = &reports[0].notes[1];
        assert!(short.contains("DISPLACEMENT_REPORT · Row count 2 vs 3 in L2"));
        assert!(short.contains("Only in L2 · 1 (including N20)"));
        assert!(!short.contains("N99")); // no union of the two larger reports
        let swapped = &reports[1].notes[0];
        assert!(swapped.contains("Row count 3 vs 3 in L2"));
        assert!(swapped.contains("Only in L2 · 1 (including N20)"));
        assert!(swapped.contains("Only in this case · 1 (including N99)"));
        assert!(reports[1].rows.is_empty());
        assert!(reports[2].notes.is_empty());
        assert!(reports[3].notes.is_empty());
    }

    #[test]
    fn restraint_coverage_counts_each_node_and_type_with_multiplicity() {
        let r = |node, kind: &str| CaesarRestraintLoad {
            node,
            restraint_type: kind.into(),
            force_n: [0.; 3],
            moment_nm: [0.; 3],
        };
        let mut cases = [motions(1, &[]), motions(2, &[]), motions(3, &[])];
        cases[0].restraints = vec![r(10, "X"), r(10, "X"), r(10, "X"), r(20, "+Y")];
        cases[1].restraints = vec![r(10, "X"), r(10, "Y"), r(10, "Y"), r(20, "+Y")];
        cases[2].restraints = cases[0].restraints.clone();
        cases[2].restraints.reverse();
        cases[2].restraints[0].force_n = [42.; 3];
        let mut reports: [CaseReport; 3] = Default::default();
        annotate(&cases, &mut reports);
        assert!(reports[0].notes.is_empty());
        assert!(reports[2].notes.is_empty());
        let note = &reports[1].notes[0];
        assert!(note.contains("RESTRAINT_REPORT"));
        assert!(note.contains("Only in L1 · 2 (including N10 X ×2)"));
        assert!(note.contains("Only in this case · 2 (including N10 Y ×2)"));
    }

    #[test]
    fn stress_and_force_coverage_use_independent_directed_references() {
        let stress = |from, to| CaesarElementStress {
            from,
            to,
            axial_pa: [0.; 2],
            bending_pa: [0.; 2],
            torsion_pa: [0.; 2],
            hoop_pa: [0.; 2],
            code_pa: [0.; 2],
            allowable_pa: [0.; 2],
            sif_in: [1.; 2],
            sif_out: [1.; 2],
        };
        let force = |from, to| CaesarElementForce {
            from,
            to,
            force_n: [[0.; 3]; 2],
            moment_nm: [[0.; 3]; 2],
        };
        let mut cases = [motions(1, &[]), motions(2, &[]), motions(3, &[10])];
        cases[0].stresses = vec![stress(10, 20), stress(20, 30)];
        cases[1].stresses = vec![stress(20, 10), stress(20, 30)];
        cases[0].forces = vec![force(20, 10)];
        cases[1].forces = vec![force(10, 20), force(30, 20)];
        let mut reports: [CaseReport; 3] = Default::default();
        annotate(&cases, &mut reports);
        assert!(reports[2].notes.is_empty());
        assert_eq!(reports[0].notes.len(), 1);
        assert_eq!(reports[1].notes.len(), 1);
        let forces = &reports[0].notes[0];
        assert!(forces.contains("GLOBAL_FORCE_REPORT · Row count 1 vs 2 in L2"));
        assert!(forces.contains("Only in L2 · 2 (including N10→N20, N30→N20)"));
        assert!(forces.contains("Only in this case · 1 (including N20→N10)"));
        let stresses = &reports[1].notes[0];
        assert!(stresses.contains("STRESS_REPORT · Row count 2 vs 2 in L1"));
        assert!(stresses.contains("Only in L1 · 1 (including N10→N20)"));
        assert!(stresses.contains("Only in this case · 1 (including N20→N10)"));
    }

    #[test]
    fn examples_are_bounded_and_do_not_include_raw_case_labels() {
        let mut cases = [motions(1, &[50, 40, 30, 20, 10]), motions(2, &[10])];
        cases[0].number = None;
        cases[0].label = "untrusted label".into();
        let mut reports: [CaseReport; 2] = Default::default();
        annotate(&cases, &mut reports);
        let note = &reports[1].notes[0];
        assert!(note.contains("Only in output case #1 · 4 (including N20, N30, N40)"));
        assert!(!note.contains("N50"));
        assert!(!note.contains("untrusted label"));
    }
}
