//! Audit trail of the output evidence used to configure the diagnostic solve.
use super::{
    dot, guide_gaps, inference_terms, plan_cases, reducer_ends, unit, CaesarOutput, CasePlan,
    CiiRaw, ReviewLoads, Trial,
};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ReplayBasis {
    pub gravity_convention: GravityConvention,
    pub gravity: Vec<GravityCase>,
    pub pressure_stretch: PressureStretch,
    pub bourdon_enabled: bool,
    pub bends: BendBasis,
}

#[derive(Serialize)]
pub(super) struct GravityConvention {
    axes: &'static str,
    side: &'static str,
    unit: &'static str,
}

pub(super) const GRAVITY_CONVENTION: GravityConvention = GravityConvention {
    axes: "caesarGlobalXYZ",
    side: "onRestraint",
    unit: "N",
};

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
    #[serde(skip_serializing_if = "Option::is_none")]
    diagnostics: Option<GravityDiagnostics>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct GravityDiagnostics {
    positive_vertical: bool,
    transverse_axes: Vec<Axis>,
    tied_axes: Vec<Axis>,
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
    #[serde(skip_serializing_if = "BTreeSet::is_empty")]
    pub mechanical_only_codes: BTreeSet<&'static str>,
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
    net: &piping_ir::PipingNetwork,
    notes: &mut Vec<String>,
) -> Result<PressureStretch, String> {
    let mut evidence = PressureStretch::default();
    let Some(units) = raw.units else {
        return Ok(evidence);
    };
    let metre = 0.0254 / units[0];
    let surviving: BTreeSet<_> = net.nodes.iter().map(|n| n.id).collect();
    let mut ratios = Vec::new();
    for case in &out.cases {
        let Some(number) = case.number.filter(|n| plan.sources.contains_key(n)) else {
            continue;
        };
        let Some(slot) = inference_terms(case, loads).and_then(|t| t.pressure) else {
            continue;
        };
        let first = ratios.len();
        let mut missing = 0;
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
            // A welded tangent can absorb a source node. Its printed
            // displacement cannot configure a solve that has no such node.
            if !surviving.contains(&e.from) || !surviving.contains(&e.to) {
                missing += 1;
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
        if missing > 0 {
            notes.push(format!(
                "Pressure stretch L{number}: excluded {missing} span(s) with an endpoint missing after import."
            ));
        }
        let sample = &mut ratios[first..];
        if !sample.is_empty() {
            sample.sort_by(f64::total_cmp);
            evidence.cases.push(StretchCase {
                case_number: number,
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
        const AXES: [Axis; 3] = [Axis::X, Axis::Y, Axis::Z];
        let components = (0..3).filter(|&i| sum[i].abs() > 1e-8);
        let axis = components
            .clone()
            .max_by(|&a, &b| sum[a].abs().total_cmp(&sum[b].abs()));
        // Describe the selector's inputs without rounding or a second cutoff.
        // The sign is the pipe load on the restraint, in the export axes.
        let diagnostics = axis.map(|vertical| {
            let mut transverse_axes = Vec::new();
            let mut tied_axes = Vec::new();
            for i in components {
                if i != vertical {
                    transverse_axes.push(AXES[i]);
                }
                if sum[i].abs() == sum[vertical].abs() {
                    tied_axes.push(AXES[i]);
                }
            }
            if tied_axes.len() == 1 {
                tied_axes.clear();
            }
            GravityDiagnostics {
                positive_vertical: sum[vertical] > 0.0,
                transverse_axes,
                tied_axes,
            }
        });
        evidence.push(GravityCase {
            case_number: case.number.expect("numbered inference case"),
            restraints: case.restraints.len(),
            resultant_n: sum,
            axis: axis.map(|i| AXES[i]),
            diagnostics,
        });
    }
    Ok(evidence)
}

#[derive(Default)]
struct RestraintRoles {
    connected: bool,
    required: Vec<&'static str>,
    rotations: Vec<&'static str>,
}

// Ground reactions at a single node may be printed in separate rows.
// Stiffness changes the load, not how many components need accounting.
// Use the input codes, independent of the provisional axis, cosines or gap.
// XML 7/9 both become GUI (8), and XML 10/12 both become LIM (9).
fn restraint_roles(raw: &CiiRaw) -> BTreeMap<usize, RestraintRoles> {
    let mut groups = BTreeMap::new();
    for r in raw.restraints.iter().flatten() {
        groups.entry(r.node).or_insert_with(Vec::new).push(r);
    }
    groups
        .into_iter()
        .filter_map(|(node, rs)| {
            let mut roles = RestraintRoles::default();
            for r in rs {
                roles.connected |= r.connecting_node != 0;
                let role = match r.restraint_type {
                    1 => "ANC",
                    2 => "X",
                    3 => "Y",
                    4 => "Z",
                    5..=7 => {
                        roles
                            .rotations
                            .push(["RX", "RY", "RZ"][(r.restraint_type - 5) as usize]);
                        continue;
                    }
                    39..=41 => {
                        roles
                            .rotations
                            .push(["RX2", "RY2", "RZ2"][(r.restraint_type - 39) as usize]);
                        continue;
                    }
                    8 => "GUI",
                    9 => "LIM",
                    13 => "+X",
                    14 => "+Y",
                    15 => "+Z",
                    _ => return None,
                };
                roles.required.push(role);
            }
            (!roles.required.is_empty()).then_some((node, roles))
        })
        .collect()
}

fn incomplete_components(
    rows: &[piping_interop::caesar_xml::CaesarRestraintLoad],
    roles: &BTreeMap<usize, RestraintRoles>,
) -> Option<usize> {
    let mut groups = BTreeMap::new();
    for r in rows.iter().filter(|r| roles.contains_key(&r.node)) {
        groups.entry(r.node).or_insert_with(Vec::new).push(r);
    }
    groups.into_iter().find_map(|(node, rows)| {
        // A single input restraint can supply one row, regardless of how the
        // exporter labels it. Counting it twice can rotate the gravity axis.
        if roles[&node].required.len() + roles[&node].rotations.len() == 1 {
            return (rows.len() > 1).then_some(node);
        }
        // A connecting-node action can be internal. Even a total cannot
        // distinguish a ground reaction from that internal load.
        if roles[&node].connected {
            return Some(node);
        }
        // One untyped resultant does not claim to identify a component.
        if rows.len() == 1 && rows[0].restraint_type.is_empty() {
            return None;
        }
        let mut pending = roles[&node].required.clone();
        let mut rotations = roles[&node].rotations.clone();
        for r in rows {
            let kind = r.restraint_type.to_ascii_uppercase();
            let kind = kind.strip_suffix(" W/GAP").unwrap_or(&kind);
            let kind = kind.strip_prefix("RIGID ").unwrap_or(kind);
            // Consume each role once. A rotational row is optional and
            // cannot supply a force or replace a missing translation.
            if let Some(i) = pending.iter().position(|&role| role == kind) {
                pending.swap_remove(i);
            } else if let Some(i) = rotations.iter().position(|&role| role == kind) {
                if r.force_n != [0.0; 3] {
                    return Some(node);
                }
                rotations.swap_remove(i);
            } else {
                return Some(node);
            }
        }
        (!pending.is_empty()).then_some(node)
    })
}

// Static reactions are compared by surviving node number. A displacement
// alias or a free node cannot supply a reaction for the gravity sum.
fn supported_gravity(
    out: &CaesarOutput,
    net: &piping_ir::PipingNetwork,
    loads: &ReviewLoads,
    candidates: &[GravityCase],
    roles: &BTreeMap<usize, RestraintRoles>,
    notes: &mut Vec<String>,
) -> Vec<GravityCase> {
    let supports: BTreeSet<_> = net
        .nodes
        .iter()
        .filter(|n| !matches!(n.support, piping_ir::SupportKind::Free))
        .map(|n| loads.rest_source(n.id))
        .collect();
    // Even a lateral restraint can cancel a component of another support.
    // A rotation-only restraint has a reaction record, but no translation.
    // The CII importer also retains fixed and one-way translations in k_trans.
    let required: BTreeSet<_> = net
        .nodes
        .iter()
        .filter(|node| match &node.support {
            piping_ir::SupportKind::Free => false,
            piping_ir::SupportKind::Flexible { k_trans_kn_m, .. } => {
                k_trans_kn_m.iter().any(|&k| k > 0.0)
            }
            _ => true,
        })
        .map(|node| loads.rest_source(node.id))
        .collect();
    let cases: BTreeMap<_, _> = out
        .cases
        .iter()
        .filter_map(|c| Some((c.number?, c)))
        .collect();
    let merged_sources: BTreeSet<_> = loads.short_rest_sources.values().copied().collect();
    let mut eligible = Vec::new();
    for row in candidates {
        let n = row.case_number;
        // Withhold the whole sum. Adding only the rows that pair would
        // silently change its direction. Keep the tables for comparison.
        let rows = &cases[&n].restraints;
        if let Some(r) = rows.iter().find(|r| {
            merged_sources.contains(&r.node)
                && !roles.get(&r.node).is_some_and(|role| {
                    role.required.len() == 1
                        && r.restraint_type.strip_prefix("Rigid ") == Some(role.required[0])
                        && r.moment_nm == [0.; 3]
                })
        }) {
            notes.push(format!("Gravity inference withheld for L{n}. Reaction at N{} does not match the merged ground rest.", r.node));
            continue;
        }
        if let Some(r) = rows.iter().find(|r| !supports.contains(&r.node)) {
            notes.push(format!(
                "Gravity inference withheld for L{n}. Restraint N{} has no matching static support. The entire restraint table is excluded from the gravity sum.",
                r.node
            ));
            continue;
        }
        if let Some(r) = rows
            .iter()
            .find(|r| !required.contains(&r.node) && r.force_n != [0.0; 3])
        {
            notes.push(format!(
                "Gravity inference withheld for L{n}. A force is reported at N{} but the imported support has no translational stiffness. Check rotations and the restraint direction.",
                r.node
            ));
            continue;
        }
        // No printed rows still means no axis. A partial report must not
        // establish one, even if every output case uses the same filter.
        if !rows.is_empty() {
            let seen: BTreeSet<_> = rows.iter().map(|r| r.node).collect();
            if let Some(node) = required.difference(&seen).next() {
                notes.push(format!(
                    "Gravity inference withheld for L{n}. Missing reaction at translational support N{node}. Check the restraint report coverage."
                ));
                continue;
            }
        }
        if let Some(node) = incomplete_components(rows, roles) {
            let explanation = if roles[&node].connected {
                "Cannot separate CNODE actions from ground reactions.".to_owned()
            } else {
                format!(
                    "Expected force components {}. Check missing, repeated or unrecognized rows.",
                    roles[&node].required.join(", ")
                )
            };
            notes.push(format!("Gravity inference withheld for L{n}. Check the restraint components at N{node}. {explanation}"));
            continue;
        }
        eligible.push(row.clone());
    }
    eligible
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
    let candidates = gravity(out, loads)?;
    // A dropped XML declaration can hide a second component at a known
    // support, or an entire support. Every sustained sum uses that input.
    let unmapped = raw
        .format_warnings
        .iter()
        .any(|w| w.code == "ciiRestraintSkipped");
    let roles = restraint_roles(&raw);
    let mut vertical = if unmapped {
        None
    } else {
        vertical_axis(&candidates).ok().flatten()
    };
    let mut first_import = true;
    let mut withheld = BTreeMap::new();
    // A provisional conflict can require a neutral ownership check,
    // one oriented plan, then a final fallback with rejected sources held.
    let mut oriented = false;
    let (imported, plan, gravity, y_up, bilateral_guides, split_transitions) = loop {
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
        for (target, source) in &coverage.short_rest_sources {
            attempt.push(format!("Short element · Rest N{source} retained at N{target}. Reaction comparisons and gravity and friction checks use the original ID. Check the merged geometry."));
        }
        for guide in &guides {
            guide.install(&mut imported.network, &mut attempt)?;
        }
        // Also check losses during placement, after translation to CII.
        let missing = [
            ("ciiRestraintSkipped", unmapped),
            ("ciiSkewed", false),
            ("ciiConnected", false),
        ]
        .into_iter()
        .filter_map(|(code, present)| {
            (present || imported.warnings.iter().any(|w| w.code == code)).then_some(code)
        })
        .collect::<Vec<_>>();
        let evidence = if !missing.is_empty() {
            if trial.bilateral_guides {
                return Err(
                    "The bilateral guide trial cannot verify skipped restraint types or directions, or a grounded connecting node."
                        .into(),
                );
            }
            let reason = if unmapped {
                "An input XML restraint NODE or TYPE is missing or unmapped."
            } else if missing.contains(&"ciiConnected") {
                "Cannot separate CNODE actions from ground reactions. An input connection was grounded or ignored during placement."
            } else {
                "An input restraint was skipped during placement."
            };
            let codes = missing.join(" and ");
            // Keep contradictory or unsupported directions visible without
            // allowing excluded rows to select or veto the orientation.
            let diagnostic = vertical_axis(&candidates).err().unwrap_or_default();
            for row in &candidates {
                let mut note = format!(
                    "Gravity inference withheld for L{}. {reason} Cannot confirm reaction coverage. Check {codes}.",
                    row.case_number
                );
                if !diagnostic.is_empty() {
                    note.push_str(&format!(" Excluded sums only. {diagnostic}"));
                }
                attempt.push(note);
            }
            Vec::new()
        } else {
            supported_gravity(
                out,
                &imported.network,
                &coverage,
                &candidates,
                &roles,
                &mut attempt,
            )
        };
        if first_import {
            first_import = false;
            // Preserve the original provisional orientation for axis-sensitive
            // restraints. Restart before planning if unsupported rows picked it
            // or caused a conflict. Recheck support IDs after each import.
            let supported = vertical_axis(&evidence).ok().flatten();
            if supported != vertical {
                vertical = supported;
                continue;
            }
        }
        oriented |= vertical.is_some();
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
        notes.push(
            "No sustained gravity resultant is usable. Check the assumed vertical axis.".into(),
        );
    }
    // Use the original straight spans, before optional reducer splits.
    let pressure_stretch = pressure_stretch(&raw, out, loads, &plan, &imported.network, notes)?;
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

#[derive(Debug, PartialEq)]
enum Code {
    Undated,
    Supported(u16),
    MechanicalOnly(&'static str),
}

// Match the complete printed label. A comma can introduce the CAESAR
// publication date, but must never hide another code or an unknown suffix.
fn edition(code: &str) -> Result<Code, String> {
    let label = code.trim().to_ascii_uppercase();
    let standard = label.strip_prefix("ASME ").unwrap_or(&label).trim_start();
    let Some(tail) = standard.strip_prefix("B31.3") else {
        return Err("Unsupported stress CODE. Only B31.3 can be replayed.".into());
    };
    if tail.is_empty() {
        return Ok(Code::Undated);
    }
    let (chapter_ix, tail) = match tail.trim_start().strip_prefix("CHAPTER IX") {
        Some(rest) if tail.starts_with(char::is_whitespace) => (true, rest),
        _ => (false, tail),
    };
    let year = tail.trim_start().strip_prefix('-').map(str::trim_start);
    match (chapter_ix, year) {
        (false, Some("2018" | "2018, AUG 30, 2019")) => Ok(Code::Supported(2018)),
        (false, Some("2022" | "2022, JANUARY 31, 2023")) => Ok(Code::Supported(2022)),
        (false, Some("2020" | "2020, JUNE 18, 2021")) => Ok(Code::MechanicalOnly("B31.3-2020")),
        (true, Some("2018" | "2018, AUG 30, 2019")) => Ok(Code::MechanicalOnly("B31.3 Chapter IX-2018")),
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
            let year = match edition(code).map_err(|e| format!("Case {n}. {e}"))? {
                Code::Undated => {
                    undated = true;
                    continue;
                }
                Code::MechanicalOnly(label) => {
                    basis.mechanical_only_codes.insert(label);
                    continue;
                }
                Code::Supported(year) => year,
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
    // No global edition can describe a mixed model. Do not apply one
    // member's code to bends on another part of the network.
    if !basis.mechanical_only_codes.is_empty() {
        basis.edition = None;
        basis.declared_cases.clear();
    }
    Ok(basis)
}

#[cfg(test)]
mod tests {
    use super::{edition, Code};

    #[test]
    fn bend_code_requires_a_supported_standard_and_unambiguous_year() {
        assert_eq!(edition("B31.3").unwrap(), Code::Undated);
        for label in ["B31.3 -2022", "B31.3-2022", " ASME B31.3 - 2022 "] {
            assert_eq!(edition(label).unwrap(), Code::Supported(2022));
        }
        assert_eq!(edition("B31.3-2018").unwrap(), Code::Supported(2018));
        for (label, code) in [
            ("B31.3 -2018, Aug 30, 2019", Code::Supported(2018)),
            ("B31.3 -2022, January 31, 2023", Code::Supported(2022)),
            ("B31.3 -2020, June 18, 2021", Code::MechanicalOnly("B31.3-2020")),
            ("B31.3 Chapter IX -2018, Aug 30, 2019", Code::MechanicalOnly("B31.3 Chapter IX-2018")),
        ] {
            assert_eq!(edition(label).unwrap(), code);
        }
        for label in [
            "B31.1",
            "EN-13480",
            "B31.3 -2014",
            "B31.3 -2024",
            "B31.3 -2022-2018",
            "B31.3 -2022, 2018",
            "B31.3 -2022, January 31, 2023 B31.1",
            "B31.3 -2018, June 18, 2021",
            "B31.3 Chapter IX -2022",
            "B31.30",
            "B31.3 -",
        ] {
            assert!(edition(label).is_err(), "{label}");
        }
    }
}
