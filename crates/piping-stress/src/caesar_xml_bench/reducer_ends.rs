//! Separate post-processing of an inferred fitting. Calculations use
//! signed global end actions and nominal sections, never printed SIFs as inputs.
use super::{cross, dot, unit, CaesarCase, CaseReport, CiiRaw, Source};
use crate::tees::{
    reducer_factors, xml_thick_end_sensitivity, xml_wall_sensitivity, PipeDims, ReducerFactors,
    ReducerLimit,
};

#[derive(Clone, Copy, serde::Serialize)]
#[serde(rename_all = "camelCase")]
enum Basis {
    InRange,
    WallRatio,
    SmallEndSlenderness,
    UnconfirmedLength,
}

pub(super) struct Candidate {
    split_trial: bool,
    nodes: [usize; 2],
    basis: Basis,
    eccentric: bool,
    sections: [PipeDims; 2],
    axis: [f64; 3],
    factors: ReducerFactors,
    ratio: f64,
    length_ratio: Option<f64>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct End {
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    split_trial: bool,
    basis: Basis,
    eccentric: bool,
    node: usize,
    toward: usize,
    side: &'static str,
    wall_ratio: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    length_ratio: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    small_end_slenderness: Option<f64>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    section_conflict: bool,
    reported_sif: [f64; 2],
    bending_sif: f64,
    torsion_sif: f64,
    reference_mpa: f64,
    reference_actions_mpa: f64,
    trial_actions_mpa: f64,
}

/// Warn on the same directed end only. The EXP evidence does not supply
/// a SUS section, a factor, or any part of the calculated stress.
pub(super) fn flag_sustained_sections(cases: &mut [CaseReport]) {
    let conflicts: std::collections::BTreeSet<_> = cases
        .iter()
        .flat_map(|case| &case.reducer_ends)
        .filter(|end| end.section_conflict)
        .map(|end| (end.node, end.toward))
        .collect();
    if conflicts.is_empty() {
        return;
    }
    for case in cases {
        case.expansion_section_conflicts = case
            .rows
            .iter()
            .filter(|row| row.quantity == "End S_L")
            .filter_map(|row| Some((row.node, row.to?)))
            .filter(|pair| conflicts.contains(pair))
            .collect();
    }
}

pub(super) fn candidates(
    raw: &CiiRaw,
    split_short: bool,
    limits: &mut std::collections::BTreeMap<[usize; 2], ReducerLimit>,
    notes: &mut Vec<String>,
) -> Vec<Candidate> {
    let Some(units) = raw.units else {
        return vec![];
    };
    let section = |od, wall| PipeDims {
        od: od * 0.0254 / units[20],
        wall: wall * 0.0254 / units[21],
    };
    let mut out = vec![];
    let mut outgoing = std::collections::HashMap::new();
    let mut incoming = std::collections::HashSet::new();
    let mut multiple = std::collections::HashSet::new();
    for e in &raw.elements {
        outgoing
            .entry(e.from)
            .and_modify(|x| *x = None)
            .or_insert(Some(e));
        if !incoming.insert(e.to) {
            multiple.insert(e.to);
        }
    }
    // The importer is the only authority for splitting a body. A length
    // mismatch can be probed on the original actions, never imported here.
    for e in &raw.elements {
        if e.aux.bend != 0 || e.aux.rigid != 0 || e.aux.expansion_joint != 0 {
            continue;
        }
        let Some(axis) = unit(e.delta) else { continue };
        let Some(&Some(next_element)) = outgoing.get(&e.to) else {
            if e.aux.reducer != 0 {
                notes.push(format!(
                    "Reducer N{}–N{} · end sensitivity withheld without a unique outlet direction.",
                    e.from, e.to
                ));
            }
            continue;
        };
        let Some(next) = unit(next_element.delta) else {
            continue;
        };
        let near = section(e.od, e.wall);
        let (far, length_ratio) = if e.aux.reducer != 0 {
            let far = &raw.reducers[e.aux.reducer - 1];
            (section(far.od, far.wall), None)
        } else {
            let far = section(next_element.od, next_element.wall);
            let Some(h) = piping_interop::caesar_xml::reducer_table_length_mm(
                near.od * 1000.,
                far.od * 1000.,
            ) else {
                continue;
            };
            let along = dot(e.delta, next) * 25.4 / units[0];
            if !along.is_finite()
                || along <= 0.
                || (along - h).abs() <= 1.
                || multiple.contains(&e.to)
                || e.from == next_element.to
            {
                continue;
            }
            (far, Some(along / h))
        };
        let sections = [near, far];
        if sections.iter().any(|s| {
            !s.od.is_finite() || !s.wall.is_finite() || s.wall <= 0. || s.od <= 2. * s.wall
        }) {
            continue;
        }
        let [large, small] = if sections[0].od > sections[1].od {
            sections
        } else {
            [sections[1], sections[0]]
        };
        // An inferred reducer may be split even though its SIF is outside
        // the equation limits. Carry the first failed check to both source
        // ends in every stress case, including SUS without an EXP report.
        let equation = reducer_factors(large, small, Default::default());
        let short = dot(e.delta, e.delta).sqrt() * 0.0254 / units[0] <= 2. * large.od;
        if let Err(limit) = equation {
            if length_ratio.is_none() || (split_short && short) {
                limits.insert([e.from, e.to], limit);
                limits.insert([e.to, e.from], limit);
            }
        }
        let (basis, factors) = match equation {
            Ok(factors) if length_ratio.is_some() => (Basis::UnconfirmedLength, factors),
            Ok(factors) => (Basis::InRange, factors),
            Err(_) if length_ratio.is_some() => continue,
            Err(ReducerLimit::SmallEndSlenderness) if small.od / small.wall <= 5. => {
                let Some(factors) = xml_thick_end_sensitivity(large, small) else {
                    notes.push(format!(
                        "Reducer N{}–N{} · multiple equation limits. End sensitivity withheld.",
                        e.from, e.to
                    ));
                    continue;
                };
                (Basis::SmallEndSlenderness, factors)
            }
            Err(ReducerLimit::WallRatio) if large.wall < small.wall => {
                let Some(factors) = xml_wall_sensitivity(large, small) else {
                    continue;
                };
                (Basis::WallRatio, factors)
            }
            Err(limit) => {
                notes.push(format!("Reducer N{}–N{} · end sensitivity withheld. Inferred geometry outside the equation limits ({limit:?}). Verify both end sections.",e.from,e.to));
                continue;
            }
        };
        // Both comparison rows use the XML axes. Project each moment at its own
        // section onto the body's chord, never the downstream pipe's axis. The
        // actual element already carries the offset, so do not add a lever arm.
        // Reject oblique offsets unless the input supports a complete
        // one-sided transition within the importer's offset tolerance.
        let lateral = cross(e.delta, next);
        let offset = dot(lateral, lateral).sqrt() * 0.0254 / units[0];
        // For an inferred thick body the importer has already checked the
        // table length and outlet offset. Use its concentric offset test,
        // keeping the actual chord for the stress projection. A genuine
        // eccentric body cannot also use the thick-wall extrapolation.
        let concentric_thick = matches!(basis, Basis::SmallEndSlenderness)
            && dot(axis, next) > 0.
            && offset.is_finite()
            && offset <= 0.001;
        let eccentric = dot(axis, next) <= 1. - 1e-10 && !concentric_thick;
        if eccentric {
            let expected = (large.od - small.od) / 2.;
            if !matches!(basis, Basis::InRange | Basis::UnconfirmedLength)
                || dot(axis, next) <= 0.
                || !offset.is_finite()
                || offset <= 0.001
                || (offset - expected).abs() > 0.001
            {
                notes.push(format!("Reducer N{}–N{} · end sensitivity withheld for offset or combined extrapolation.",e.from,e.to));
                continue;
            }
            notes.push(format!("Reducer N{}–N{} · inferred eccentric transition. Sensitivity uses the body axis and default factors. Verify the taper geometry.",e.from,e.to));
        }
        // This predeclared size screen is the one used in the two-leg
        // transition audit. It is neither a table match nor a design rule.
        // Selection must not depend on anything in the output XML.
        let split_trial = split_short && length_ratio.is_some() && short;
        let ratio = large.wall / small.wall;
        match basis {
            Basis::UnconfirmedLength if split_trial => notes.push(format!("Size change N{}–N{} · off-table length. Trial split into two sections at mid-length. Wall from the adjoining element. Confirm actual fitting and wall.", e.from, e.to)),
            Basis::UnconfirmedLength => notes.push(format!("Size change N{}–N{} · length does not match the catalogue. Unconfirmed reducer hypothesis using unchanged end actions. No split or stiffness change.",e.from,e.to)),
            Basis::SmallEndSlenderness => notes.push(format!("Reducer N{}–N{} · small-end diameter/wall at or below 5. End sensitivity extrapolates the equation outside its range. Excluded from design and run results.",e.from,e.to)),
            Basis::InRange => notes.push(format!("Reducer N{}–N{} · in-range equation applied to both nominal sections in a separate end sensitivity. Geometry inferred. Confirm both walls.", e.from,e.to)),
            Basis::WallRatio => notes.push(format!("Reducer N{}–N{} · large/small wall ratio {ratio:.6} below 1. End sensitivity extrapolates the default equation using the adjoining wall. Outside range, excluded from all design and run results.",e.from,e.to)),
        }
        out.push(Candidate {
            split_trial,
            nodes: [e.from, e.to],
            basis,
            eccentric,
            sections,
            axis,
            factors,
            ratio,
            length_ratio,
        });
    }
    out
}

/// Only the optional benchmark re-solve takes this path. Keep the
/// ordinary importer's catalogue threshold and the fixed-action probe intact.
pub(super) fn split_hypotheses(
    raw: &mut CiiRaw,
    candidates: &[Candidate],
    notes: &mut Vec<String>,
) -> Result<Vec<[usize; 2]>, String> {
    let mut pairs = Vec::new();
    let mut adjacent = std::collections::BTreeSet::new();
    for c in candidates.iter().filter(|c| c.split_trial) {
        let [a, b] = c.nodes;
        // A chain of speculative bodies cannot establish its own outlet walls.
        if a == b || !adjacent.insert(a) || !adjacent.insert(b) {
            return Err(
                "Ambiguous adjoining short transitions. Confirm the individual fitting records."
                    .into(),
            );
        }
        let mut hits = raw
            .elements
            .iter()
            .enumerate()
            .filter(|(_, e)| e.from == a && e.to == b);
        let (index, e) = hits.next().ok_or("Missing short transition")?;
        if hits.next().is_some()
            || e.aux.reducer != 0
            || raw.elements.iter().any(|e| e.from == b && e.to == a)
        {
            return Err("Ambiguous short transition in the input.".into());
        }
        // candidates() already required exactly one incoming and one outgoing
        // element at b. Preserve the original export units without conversion.
        let next = raw
            .elements
            .iter()
            .find(|e| e.from == b)
            .ok_or("Missing outlet section")?;
        raw.reducers.push(piping_interop::cii::CiiReducer {
            od: next.od,
            wall: next.wall,
            transition_parameters: false,
        });
        raw.elements[index].aux.reducer = raw.reducers.len();
        pairs.push(c.nodes);
    }
    if pairs.is_empty() {
        return Err("No eligible short transitions outside the catalogue length. Use the ordinary inferred reducer trial.".into());
    }
    notes.push(format!("Unconfirmed short transitions · {} off-table bodies split and re-solved. Length ≤ 2 large diameters is a diagnostic filter. Verify geometry before use.",pairs.len()));
    Ok(pairs)
}

pub(super) fn verify_splits(
    net: &piping_ir::PipingNetwork,
    pairs: &[[usize; 2]],
) -> Result<(), String> {
    if pairs.is_empty() {
        return Ok(());
    }
    let edges: std::collections::BTreeSet<_> = net.edges.iter().map(|e| (e.from, e.to)).collect();
    for &[a, b] in pairs {
        let count = net
            .stress_data
            .cii_reducer_midpoints
            .iter()
            .filter(|&&mid| edges.contains(&(a, mid)) && edges.contains(&(mid, b)))
            .count();
        if count != 1 {
            return Err(
                "Short transition trial withheld. Could not verify both split halves.".into(),
            );
        }
    }
    Ok(())
}

fn stress(
    section: PipeDims,
    axis: [f64; 3],
    factors: ReducerFactors,
    force: [f64; 3],
    moment: [f64; 3],
) -> f64 {
    let d = section.od - 2. * section.wall;
    let area = std::f64::consts::PI / 4. * (section.od.powi(2) - d.powi(2));
    let z = std::f64::consts::PI / 32. * (section.od.powi(4) - d.powi(4)) / section.od;
    let bending = cross(axis, moment);
    let axial = dot(force, axis).abs() / area;
    let bend = dot(bending, bending).sqrt() / z;
    (factors.i_in * (axial + bend)).hypot(factors.i_t * dot(moment, axis) / z) / 1000.
}

// Reference-only warning. Two printed components must imply the same
// section modulus, distinct from BOTH available sections. Neither inferred
// modulus is allowed into the stress calculation or candidate selection.
fn section_conflict(
    sections: [PipeDims; 2],
    axis: [f64; 3],
    moment: [f64; 3],
    [i, o]: [f64; 2],
    bending_pa: f64,
    torsion_pa: f64,
) -> bool {
    if i != o || i < 1. || bending_pa <= 0. || torsion_pa.abs() <= 1e5 {
        return false;
    }
    let moduli = sections.map(|s| {
        let bore = s.od - 2. * s.wall;
        std::f64::consts::PI / 32. * (s.od.powi(4) - bore.powi(4)) / s.od
    });
    let b = cross(axis, moment);
    let mb = 1000. * dot(b, b).sqrt();
    let zb = i * mb / bending_pa;
    let zt = 1000. * dot(axis, moment).abs() / (2. * torsion_pa.abs());
    mb > 1e6 * moduli[0].max(moduli[1])
        && zb.is_finite()
        && zb > 0.
        && (zt - zb).abs() <= 0.005 * zb
        && moduli
            .into_iter()
            .all(|z| (z - zb).abs() > 0.005 * z && (z - zt).abs() > 0.005 * z)
}

impl Candidate {
    fn pair(&self, case: &CaesarCase, report: &CaseReport) -> Option<[End; 2]> {
        let [a, b] = self.nodes;
        let mut printed = case.stresses.iter().filter(|s| s.from == a && s.to == b);
        let s = printed.next()?;
        if printed.next().is_some() || case.stresses.iter().any(|s| s.from == b && s.to == a) {
            return None;
        }
        let end = |k: usize| {
            let node = self.nodes[k];
            let toward = self.nodes[1 - k];
            let row = |quantity| {
                let mut hits = report
                    .rows
                    .iter()
                    .filter(|r| r.node == node && r.to == Some(toward) && r.quantity == quantity);
                let one = hits.next()?;
                hits.next().is_none().then_some(one)
            };
            // Require an independently matched section as well as both loads.
            // Withheld, unprinted and ambiguous stations cannot enter the trial.
            row("End S_E")?;
            let f = row("End force")?;
            let m = row("End moment")?;
            let section = self.sections[k];
            let compute = |force: &[f64], moment: &[f64]| {
                let x = stress(
                    section,
                    self.axis,
                    self.factors,
                    force.try_into().ok()?,
                    moment.try_into().ok()?,
                );
                x.is_finite().then_some(x)
            };
            Some(End {
                split_trial: self.split_trial,
                basis: self.basis,
                eccentric: self.eccentric,
                node,
                toward,
                side: if section.od > self.sections[1 - k].od {
                    "large"
                } else {
                    "small"
                },
                wall_ratio: self.ratio,
                length_ratio: self.length_ratio,
                small_end_slenderness: matches!(self.basis, Basis::SmallEndSlenderness).then(
                    || {
                        let [a, b] = self.sections;
                        let small = if a.od < b.od { a } else { b };
                        small.od / small.wall
                    },
                ),
                section_conflict: section_conflict(
                    self.sections,
                    self.axis,
                    m.reference.as_slice().try_into().ok()?,
                    [s.sif_in[k], s.sif_out[k]],
                    s.bending_pa[k],
                    s.torsion_pa[k],
                ),
                reported_sif: [s.sif_in[k], s.sif_out[k]],
                bending_sif: self.factors.i_in,
                torsion_sif: self.factors.i_t,
                reference_mpa: s.code_pa[k] / 1e6,
                reference_actions_mpa: compute(&f.reference, &m.reference)?,
                trial_actions_mpa: compute(&f.calculated, &m.calculated)?,
            })
        };
        Some([end(0)?, end(1)?])
    }
}

pub(super) fn inspect(
    candidates: &[Candidate],
    case: &CaesarCase,
    src: &Source,
    report: &mut CaseReport,
) {
    // Only inspect signed differences for which End S_E, End force and
    // End moment have all been paired independently at both ends. The
    // diagnostic uses the signed global loads, before any modulus scaling.
    if case.kind != "EXP"
        || !matches!(src, Source::Diff(..))
        || !report.rows.iter().any(|r| r.quantity == "End S_E")
    {
        return;
    }
    for c in candidates {
        if let Some(ends) = c.pair(case, report) {
            report.reducer_ends.extend(ends);
        } else {
            report.notes.push(format!("Reducer N{}–N{} · end sensitivity withheld. Need a unique directed stress record and both signed end actions.",c.nodes[0],c.nodes[1]));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn new_section_requires_two_independent_components_and_is_only_a_warning() {
        let sections = [
            PipeDims {
                od: 0.2,
                wall: 0.010,
            },
            PipeDims {
                od: 0.15,
                wall: 0.008,
            },
        ];
        let check = |z: f64, t: f64, f: [f64; 2]| {
            section_conflict(sections, [1., 0., 0.], [0.6, 0.3, 0.4], f, 750. / z, t)
        };
        let z = 0.0005;
        let f = [1.5; 2];
        assert!(check(z, 300. / z, f));
        assert!(!check(z, 298. / z, f));
        assert!(!check(z, 0., f));
        assert!(!check(z, 300. / z, [1.5, 1.4]));
        for s in sections {
            let z =
                std::f64::consts::PI / 32. * (s.od.powi(4) - (s.od - 2. * s.wall).powi(4)) / s.od;
            assert!(!check(z, 300. / z, f));
        }
    }
}
