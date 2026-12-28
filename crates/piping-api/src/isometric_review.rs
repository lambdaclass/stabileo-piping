//! Keep the geometry drawing available when a stress overlay would be misleading.

use piping_interop::IsometricSheetOptions;
use piping_ir::PipingNetwork;
use piping_stress::{solve_stress, StressOptions, StressResult};
use std::collections::{BTreeMap, BTreeSet};

pub(crate) fn overlay(
    net: &PipingNetwork,
    options: &mut IsometricSheetOptions,
    automatic: bool,
) -> (&'static str, Vec<String>) {
    if !options.edge_ratios.is_empty() || !options.node_ratios.is_empty() {
        let edges: BTreeSet<_> = net.edges.iter().map(|e| e.id).collect();
        let nodes: BTreeSet<_> = net.nodes.iter().map(|n| n.id).collect();
        if options
            .edge_ratios
            .iter()
            .any(|(id, &r)| !edges.contains(id) || !r.is_finite() || r < 0.0)
            || options
                .node_ratios
                .iter()
                .any(|(id, &r)| !nodes.contains(id) || !r.is_finite() || r < 0.0)
        {
            options.edge_ratios.clear();
            options.node_ratios.clear();
            return ("MODEL ONLY · INVALID SUPPLIED RATIOS", vec![
                "No stress colors. Check the supplied node and pipe IDs and provide finite non-negative ratios.".into(),
            ]);
        }
        return (
            "SUPPLIED RATIOS · UNVERIFIED",
            vec![
                "The caller supplied these ratios. Their calculation has not been verified.".into(),
            ],
        );
    }
    if !automatic {
        return ("MODEL ONLY · NO STRESS RATIOS", vec![]);
    }
    match solve_stress(net, &StressOptions::default()) {
        Ok(stress) => calculated(net, options, &stress),
        Err(error) => (
            "MODEL ONLY · STRESS SOLVE FAILED",
            vec![format!(
                "No stress colors. The stress solve failed. {error}"
            )],
        ),
    }
}

fn calculated(
    net: &PipingNetwork,
    options: &mut IsometricSheetOptions,
    stress: &StressResult,
) -> (&'static str, Vec<String>) {
    let mut warnings = Vec::new();
    let ignored = stress.ignored_bends_for_review();
    if !ignored.is_empty() {
        let nodes = ignored
            .iter()
            .map(|n| format!("N{n}"))
            .collect::<Vec<_>>()
            .join(", ");
        warnings.push(format!("No stress colors. The analysis ignored bend radii at {nodes}. Review the geometry before using any ratios."));
    }
    if !stress.converged {
        warnings.push("No stress colors. The stress solve did not converge.".into());
    }
    if !stress.bilinear_screens.is_empty() {
        warnings.push(format!(
            "No stress colors. {}",
            piping_stress::BILINEAR_LIMITATION
        ));
    }
    if !stress.ranges_verified_for(net) {
        warnings.push("No stress colors. Check the expansion ranges between conditions.".into());
    }
    if !warnings.is_empty() {
        let caption = if !ignored.is_empty() {
            "MODEL ONLY · IGNORED BEND RADII"
        } else {
            "MODEL ONLY · STRESS RESULTS INCOMPLETE"
        };
        return (caption, warnings);
    }

    let ratios: BTreeMap<_, _> = stress
        .edges
        .iter()
        .map(|e| (e.edge_id, e.governing_ratio))
        .collect();
    if ratios.len() != stress.edges.len()
        || ratios.len() != net.edges.len()
        || !net.edges.iter().all(|e| {
            ratios
                .get(&e.id)
                .is_some_and(|r| r.is_finite() && *r >= 0.0)
        })
    {
        return (
            "MODEL ONLY · INCOMPLETE RATIOS",
            vec!["No stress colors. Expected a finite non-negative ratio for every run.".into()],
        );
    }
    for edge in &net.edges {
        let ratio = ratios[&edge.id];
        // Keep an overload visible even at a junction pending SIF review.
        if stress.sif_check(edge, ratio <= 1.0).is_some() {
            options.edge_ratios.insert(edge.id, ratio);
        }
    }
    if !stress.unverified_sif_nodes.is_empty() {
        let nodes = stress
            .unverified_sif_nodes
            .iter()
            .map(|n| format!("N{n}"))
            .collect::<Vec<_>>()
            .join(", ");
        warnings.push(format!("Unverified stress intensification at {nodes}. Adjacent ratios at or below 1 are omitted. Overloads remain visible."));
        return ("REVIEW · UNVERIFIED BRANCH SIF", warnings);
    }
    ("CALCULATED RATIOS · DEFAULT STRESS OPTIONS", warnings)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn untrusted_solve_cannot_leave_any_partial_stress_palette() {
        let net = crate::pump_to_vessel_example();
        let stress = solve_stress(&net, &StressOptions::default()).unwrap();
        let check = |result: &StressResult| {
            let mut options = IsometricSheetOptions::default();
            let (scope, warnings) = calculated(&net, &mut options, result);
            assert!(options.edge_ratios.is_empty() && options.node_ratios.is_empty());
            assert!(scope.starts_with("MODEL ONLY") && !warnings.is_empty());
            warnings.join(" ")
        };
        let mut invalid = stress.clone();
        invalid.converged = false;
        assert!(check(&invalid).contains("did not converge"));
        let mut missing = stress.clone();
        missing.edges.pop();
        check(&missing);
        let mut duplicate = stress.clone();
        duplicate.edges[1].edge_id = duplicate.edges[0].edge_id;
        check(&duplicate);
        for ratio in [f64::NAN, f64::INFINITY, -0.1] {
            let mut invalid = stress.clone();
            invalid.edges[1].governing_ratio = ratio;
            check(&invalid);
        }
    }
}
