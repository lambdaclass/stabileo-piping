//! Audit trail of the output evidence used to configure the diagnostic solve.
use super::{dot, inference_terms, unit, CaesarOutput, CasePlan, CiiRaw, ReviewLoads};
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ReplayBasis {
    pub gravity: Vec<GravityCase>,
    pub pressure_stretch: PressureStretch,
    pub bourdon_enabled: bool,
    pub bends: BendBasis,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct GravityCase {
    case_number: u32,
    restraints: usize,
    resultant_n: [f64; 3],
    axis: Option<&'static str>,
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
pub(super) fn pressure_stretch(
    raw: &CiiRaw,
    out: &CaesarOutput,
    loads: &ReviewLoads,
) -> Result<PressureStretch, String> {
    let mut evidence = PressureStretch::default();
    let Some(units) = raw.units else {
        return Ok(evidence);
    };
    let metre = 0.0254 / units[0];
    let mut ratios = Vec::new();
    for case in &out.cases {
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

pub(super) fn gravity(
    out: &CaesarOutput,
    loads: &ReviewLoads,
) -> Result<(Option<usize>, Vec<GravityCase>), String> {
    let mut vertical = None;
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
            axis: axis.map(|i| ["X", "Y", "Z"][i]),
        });
        let Some(axis) = axis else { continue };
        if vertical.is_some_and(|prior| prior != axis) {
            return Err("Conflicting sustained gravity directions. Check the export axes and restraint report coverage.".into());
        }
        vertical = Some(axis);
    }
    Ok((vertical, evidence))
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
    let mut basis = BendBasis::default();
    for case in &out.cases {
        let Some(n) = case.number else { continue };
        if case.stresses.is_empty()
            || !(plan.sources.contains_key(&n) || plan.alternate.contains_key(&n))
        {
            continue;
        }
        let mut dated = false;
        let mut undated = case.stress_codes.is_empty();
        for code in &case.stress_codes {
            let Some(year) = edition(code).map_err(|e| format!("Case {n}. {e}"))? else {
                undated = true;
                continue;
            };
            if basis.edition.is_some_and(|prior| prior != year) {
                return Err(
                    "Conflicting B31.3 editions in compared stress reports. Check CODE.".into(),
                );
            }
            basis.edition = Some(year);
            dated = true;
        }
        if dated {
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
