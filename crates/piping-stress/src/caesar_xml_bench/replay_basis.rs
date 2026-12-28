//! Audit trail of the output evidence used to configure the diagnostic solve.
use super::{
    dot, guide_gaps, inference_terms, plan_cases, reducer_ends, unit, CaesarOutput, CasePlan,
    CiiRaw, ReviewLoads, Trial,
};
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ReplayBasis {
    pub gravity: Vec<GravityCase>,
    pub pressure_stretch: PressureStretch,
    pub bourdon_enabled: bool,
    pub bends: BendBasis,
}

#[derive(Clone, Copy, Serialize)]
enum Axis {
    X,
    Y,
    Z,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct GravityCase {
    case_number: u32,
    restraints: usize,
    resultant_n: [f64; 3],
    axis: Option<Axis>,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct PressureStretch {
    cases: Vec<StretchCase>,
    pub pooled_ratio: Option<f64>,
    pub conflicting: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StretchCase {
    case_number: u32,
    pressure_slot: usize,
    samples: usize,
    median_ratio: f64,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct BendBasis {
    pub edition: Option<u16>,
    declared_cases: Vec<u32>,
    undated_cases: Vec<u32>,
}

/// How much CAESAR II's straight pipe stretches in its cases of weight and pressure alone
/// (sustained, or operating without `T`), in units of the
/// closed-cylinder pressure strain `(1 − 2ν)·P·d²/((D² − d²)·E)`
/// ([`crate::compiler::bourdon_axial_strain`]): the median over pressurized straight elements
/// (no bend, rigid, reducer or expansion joint) of their axial elongation over length.
/// Each case also retains its own sample count and upper median. The pooled
/// decision is a diagnostic inference, never a reported CAESAR II setting.
fn pressure_stretch(
    raw: &CiiRaw,
    out: &CaesarOutput,
    loads: &ReviewLoads,
    plan: &CasePlan,
) -> Result<PressureStretch, String> {
    let mut evidence = PressureStretch::default();
    let Some(units) = raw.units else {
        return Ok(evidence);
    };
    let metre = 0.0254 / units[0];
    let mut ratios = Vec::new();
    for case in &out.cases {
        if !case.number.is_some_and(|n| plan.sources.contains_key(&n)) {
            continue;
        }
        let Some(slot) = inference_terms(case, loads).and_then(|t| t.pressure) else {
            continue;
        };
        let first = ratios.len();
        for e in &raw.elements {
            let aux = &e.aux;
            if aux.bend != 0 || aux.rigid != 0 || aux.reducer != 0 || aux.expansion_joint != 0 {
                continue;
            }
            let (Some(a), Some(b)) = (
                case.displacements.get(&e.from),
                case.displacements.get(&e.to),
            ) else {
                continue;
            };
            let length = dot(e.delta, e.delta).sqrt() * metre;
            let Some(along) = unit(e.delta) else { continue };
            // English units (psi) for P and E; D and t in inches.
            let pressure_psi = e.pressures[slot - 1] / units[8];
            let modulus_psi = e.modulus / units[9];
            let (od, wall) = (e.od / units[20], e.wall / units[21]);
            if !(length > 10.0 * od * 0.0254 && pressure_psi > 0.0 && modulus_psi > 0.0) {
                continue;
            }
            // The function takes Pa and MPa; only the ratio P/E matters.
            let strain = crate::compiler::bourdon_axial_strain(
                pressure_psi,
                od,
                wall,
                modulus_psi * 1e-6,
                e.poisson,
            );
            if strain <= 0.0 {
                continue;
            }
            let stretch: [f64; 3] =
                std::array::from_fn(|i| b.translation_m[i] - a.translation_m[i]);
            let ratio = dot(stretch, along) / length / strain;
            if !ratio.is_finite() {
                return Err("Non-finite pressure stretch in the reference displacements.".into());
            }
            ratios.push(ratio);
        }
        let sample = &mut ratios[first..];
        if !sample.is_empty() {
            sample.sort_by(f64::total_cmp);
            evidence.cases.push(StretchCase {
                case_number: case.number.expect("numbered inference case"),
                pressure_slot: slot,
                samples: sample.len(),
                median_ratio: sample[sample.len() / 2],
            });
        }
    }
    if !ratios.is_empty() {
        ratios.sort_by(f64::total_cmp);
        let median = ratios[ratios.len() / 2];
        evidence.pooled_ratio = Some(median);
        evidence.conflicting = evidence
            .cases
            .iter()
            .any(|row| (row.median_ratio > 0.5) != (median > 0.5));
    }
    Ok(evidence)
}

fn gravity(out: &CaesarOutput, loads: &ReviewLoads) -> Result<Vec<GravityCase>, String> {
    let mut evidence = Vec::new();
    for case in &out.cases {
        if case.kind != "SUS" || inference_terms(case, loads).is_none() {
            continue;
        }
        let mut sum = [0.0f64; 3];
        for r in &case.restraints {
            for (s, f) in sum.iter_mut().zip(r.force_n) {
                *s += f;
            }
        }
        if sum.iter().any(|s| !s.is_finite()) {
            return Err("Non-finite sustained restraint resultant.".into());
        }
        let axis = (0..3)
            .filter(|&i| sum[i].abs() > 1e-8)
            .max_by(|&a, &b| sum[a].abs().total_cmp(&sum[b].abs()));
        evidence.push(GravityCase {
            case_number: case.number.expect("numbered inference case"),
            restraints: case.restraints.len(),
            resultant_n: sum,
            axis: axis.map(|i| [Axis::X, Axis::Y, Axis::Z][i]),
        });
    }
    Ok(evidence)
}

fn vertical_axis(cases: &[GravityCase]) -> Result<Option<usize>, String> {
    let mut vertical = None;
    for axis in cases
        .iter()
        .filter_map(|row| row.axis.map(|axis| axis as usize))
    {
        if vertical.is_some_and(|prior| prior != axis) {
            return Err("Conflicting sustained gravity directions. Check the export axes and restraint report coverage.".into());
        }
        vertical = Some(axis);
    }
    if vertical == Some(0) {
        return Err("The load resultant suggests X-up. Confirm the export axes.".into());
    }
    Ok(vertical)
}

pub(super) struct Prepared {
    pub imported: piping_interop::ImportResult,
    pub plan: CasePlan,
    pub gravity: Vec<GravityCase>,
    pub vertical: Option<usize>,
    pub y_up: bool,
    pub pressure_stretch: PressureStretch,
    pub bilateral_guides: Vec<guide_gaps::Guide>,
    pub split_transitions: Vec<[usize; 2]>,
}

pub(super) fn prepare(
    input: &str,
    raw: CiiRaw,
    out: &CaesarOutput,
    loads: &ReviewLoads,
    trial: &Trial,
    reducers: &[reducer_ends::Candidate],
    notes: &mut Vec<String>,
) -> Result<Prepared, String> {
    // Gravity orients the import and the friction check. In turn, pressure
    // ownership and friction can exclude a sustained case. Only use an axis
    // supported by the resulting plan. A conflict or X-up in the unfiltered
    // reports is provisional too: first check ownership without an override.
    let evidence = gravity(out, loads)?;
    let mut vertical = vertical_axis(&evidence).ok().flatten();
    let mut withheld = BTreeMap::new();
    // A provisional conflict can require a neutral ownership check,
    // one oriented plan, then a final fallback with rejected sources held.
    let mut oriented = false;
    let (imported, plan, gravity, y_up, bilateral_guides, split_transitions) = loop {
        oriented |= vertical.is_some();
        let mut attempt = Vec::new();
        let mut model = raw.clone();
        let mut coverage = loads.clone();
        model.z_up = vertical.map(|axis| axis == 2);
        let y_up = model.is_y_up();
        let split_transitions = if trial.split_short_transitions {
            reducer_ends::split_hypotheses(&mut model, reducers, &mut attempt)?
        } else {
            Vec::new()
        };
        let guides = if trial.bilateral_guides && vertical == Some(1) {
            let guides = guide_gaps::read(&model)?;
            piping_interop::caesar_xml::verify_guide_records(
                input,
                &guides.iter().map(|g| g.node).collect(),
            )?;
            guides
        } else {
            Vec::new()
        };
        let mut imported = coverage.import(model)?;
        for guide in &guides {
            guide.install(&mut imported.network, &mut attempt)?;
        }
        let plan = plan_cases(
            &imported.network,
            out,
            &coverage,
            vertical,
            trial.frictionless,
            &withheld,
        );
        let gravity = evidence
            .iter()
            .filter(|row| plan.sources.contains_key(&row.case_number))
            .cloned()
            .collect::<Vec<_>>();
        let active = vertical_axis(&gravity)?;
        if vertical == active {
            if trial.bilateral_guides && vertical != Some(1) {
                return Err("The bilateral guide trial requires a confirmed Y-up export.".into());
            }
            notes.extend(attempt);
            break (imported, plan, gravity, y_up, guides, split_transitions);
        }
        if oriented && active.is_some() {
            return Err("Cannot establish a consistent gravity direction from the compared cases. Check pressure, friction and restraint reports.".into());
        }
        // Losing the only gravity evidence disables friction inference. Do
        // not silently re-admit a mismatched SUS when both friction keys
        // revert to their defaults. Only freeze rejected axis sources.
        // A case without a sum must be evaluated again with input friction.
        if let Some(axis) = vertical {
            for row in &evidence {
                if row.axis.map(|a| a as usize) == Some(axis) {
                    if let Some(reason) = plan.skipped.get(&row.case_number) {
                        withheld.insert(row.case_number, reason.clone());
                    }
                }
            }
        }
        vertical = active;
    };
    if vertical.is_none() {
        notes.push("No sustained gravity resultant. Check the assumed vertical axis.".into());
    }
    // Use the original straight spans, before optional reducer splits.
    let pressure_stretch = pressure_stretch(&raw, out, loads, &plan)?;
    Ok(Prepared {
        imported,
        plan,
        gravity,
        vertical,
        y_up,
        pressure_stretch,
        bilateral_guides,
        split_transitions,
    })
}

// Retain the distinction between an undated table and an explicit 2018
// table even though both would select the same default bend options.
fn edition(code: &str) -> Result<Option<u16>, String> {
    let label = code.trim().to_ascii_uppercase();
    let standard = label.strip_prefix("ASME ").unwrap_or(&label).trim_start();
    let Some(tail) = standard.strip_prefix("B31.3") else {
        return Err("Unsupported stress CODE. Only B31.3 can be replayed.".into());
    };
    if tail.is_empty() {
        return Ok(None);
    }
    let year = tail.trim_start().strip_prefix('-').map(str::trim_start);
    match year {
        Some("2018") => Ok(Some(2018)),
        Some("2022") => Ok(Some(2022)),
        _ => Err("Unsupported B31.3 stress CODE or edition. Check the 2018 or 2022 label.".into()),
    }
}

pub(super) fn bend_basis(out: &CaesarOutput, plan: &CasePlan) -> Result<BendBasis, String> {
    // Conflicting or unsupported codes still veto a replay, even when
    // only motion is comparable. Only a stress source can select a year.
    let mut printed = None;
    let mut basis = BendBasis::default();
    for case in &out.cases {
        let Some(n) = case.number else { continue };
        if case.stresses.is_empty()
            || !(plan.sources.contains_key(&n) || plan.alternate.contains_key(&n))
        {
            continue;
        }
        let contributes = plan.has_stress_source(case, n);
        let mut dated = false;
        let mut undated = case.stress_codes.is_empty();
        for code in &case.stress_codes {
            let Some(year) = edition(code).map_err(|e| format!("Case {n}. {e}"))? else {
                undated = true;
                continue;
            };
            if printed.is_some_and(|prior| prior != year) {
                return Err(
                    "Conflicting B31.3 editions in compared stress reports. Check CODE.".into(),
                );
            }
            printed = Some(year);
            dated = true;
        }
        if !contributes {
            continue;
        }
        if dated {
            basis.edition = printed;
            basis.declared_cases.push(n);
        }
        if undated {
            basis.undated_cases.push(n);
        }
    }
    Ok(basis)
}

#[cfg(test)]
mod tests {
    use super::edition;

    #[test]
    fn bend_code_requires_a_supported_standard_and_unambiguous_year() {
        assert_eq!(edition("B31.3").unwrap(), None);
        for label in ["B31.3 -2022", "B31.3-2022", " ASME B31.3 - 2022 "] {
            assert_eq!(edition(label).unwrap(), Some(2022));
        }
        assert_eq!(edition("B31.3-2018").unwrap(), Some(2018));
        for label in [
            "B31.1",
            "EN-13480",
            "B31.3 -2014",
            "B31.3 -2024",
            "B31.3 -2022-2018",
            "B31.30",
            "B31.3 -",
        ] {
            assert!(edition(label).is_err(), "{label}");
        }
    }
}
