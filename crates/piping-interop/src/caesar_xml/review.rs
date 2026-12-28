//! Validate source fields before the comparison reader can fill absent numbers with zero.
use super::XmlElement;
use std::collections::BTreeSet;

fn require(e: &XmlElement, names: &[&str]) -> Result<(), String> {
    for key in names {
        let id = matches!(*key, "NUMBER" | "NODE" | "FROM_NODE" | "TO_NODE");
        if !e.attr(key).is_some_and(|text| {
            super::finite_number(text).is_some_and(|n| !id || (n >= 1. && super::exact_id(text, n)))
        }) {
            return Err(format!(
                "{}: missing or invalid {key}. Export complete numeric reports.",
                e.name
            ));
        }
    }
    Ok(())
}

fn child<'a>(e: &'a XmlElement, key: &str) -> Result<&'a XmlElement, String> {
    let mut rows = e.children.iter().filter(|row| row.name == key);
    let row = rows
        .next()
        .ok_or_else(|| format!("{}: missing {key}", e.name))?;
    if rows.next().is_some() {
        return Err(format!(
            "{}: duplicate {key}. Export a single component group.",
            e.name
        ));
    }
    Ok(row)
}

/// Both readers select the first model. Never let the comparison choose between two.
pub(super) fn check_model(root: &XmlElement) -> Result<(), String> {
    if root.children_named("PIPINGMODEL").nth(1).is_some() {
        return Err("Multiple PIPINGMODEL blocks. Select one job per XML export.".into());
    }
    Ok(())
}

/// CAESAR can repeat complete report sets. Compare parsed attributes (unique
/// keys, independent of order) and ordered children. Source offsets differ.
/// No numeric tolerance or row selection is appropriate for resolving a conflict.
pub(super) fn same_report(a: &XmlElement, b: &XmlElement) -> bool {
    a.name == b.name
        && a.attrs.len() == b.attrs.len()
        && a.attrs
            .iter()
            .all(|(key, value)| b.attr(key) == Some(value.as_str()))
        && a.children.len() == b.children.len()
        && a.children
            .iter()
            .zip(&b.children)
            .all(|(x, y)| same_report(x, y))
}

fn check_count(report: &XmlElement, key: &str, row: &str) -> Result<(), String> {
    // Some exports omit an entire report or the count on an empty report.
    let Some(value) = report.attr(key) else {
        return Ok(());
    };
    let count = value.trim().parse::<usize>().map_err(|_| {
        format!(
            "{}: invalid {key}. Expected a nonnegative integer.",
            report.name
        )
    })?;
    let actual = report.children_named(row).count();
    if count != actual {
        return Err(format!(
            "{}: {key} declares {count} but found {actual} {row} rows. Export the complete report.",
            report.name
        ));
    }
    Ok(())
}

/// Keep the replay's original metric-only contract and verify that the printed
/// units agree with the scale used by the SI reader.
pub(super) fn check_geometry_units(model: &XmlElement) -> Result<(), String> {
    use super::{cnvcon, si_factor, SI_IN, SI_LBF};
    for report in model.children_named("DISPLACEMENT_REPORT") {
        for node in report.children_named("NODE") {
            let t = child(node, "TRANSLATIONS")?;
            if t.attr("UNITS").map(str::trim) != Some("mm.")
                || child(node, "ROTATIONS")?.attr("UNITS").map(str::trim) != Some("deg.")
                || si_factor(cnvcon(t, "CNVCON")?, SI_IN) != 1e-3
            {
                return Err(
                    "Geometry comparison requires mm and degrees with matching conversion factors."
                        .into(),
                );
            }
        }
    }
    for report in model.children_named("RESTRAINT_REPORT") {
        for row in report.children_named("RESTRAINT") {
            let f = child(row, "FORCES")?;
            if f.attr("UNITS").map(str::trim) != Some("N.")
                || si_factor(cnvcon(f, "CNVCON")?, SI_LBF) != 1.
            {
                return Err("Geometry comparison requires restraint forces in N with matching conversion factors.".into());
            }
        }
    }
    Ok(())
}

pub(super) fn validate(model: &XmlElement) -> Result<(), String> {
    let mut hangers_seen = false;
    for report in &model.children {
        if matches!(
            report.name.as_str(),
            "DISPLACEMENT_REPORT" | "RESTRAINT_REPORT" | "STRESS_REPORT" | "GLOBAL_FORCE_REPORT"
        ) && report.attr("LOADCASE").is_none_or(|s| s.trim().is_empty())
        {
            return Err(format!("{}: missing LOADCASE", report.name));
        }
        match report.name.as_str() {
            "DISPLACEMENT_REPORT" => {
                check_count(report, "NUM_NODES", "NODE")?;
                let mut seen = BTreeSet::new();
                for n in report.children_named("NODE") {
                    require(n, &["NUMBER"])?;
                    let id = super::node_number(n, "NUMBER");
                    if id == 0 || !seen.insert(id) {
                        return Err(format!("Missing or duplicate displacement node N{id}"));
                    }
                    require(child(n, "TRANSLATIONS")?, &["DX", "DY", "DZ"])?;
                    let r = child(n, "ROTATIONS")?;
                    require(r, &["RX", "RY", "RZ"])?;
                    match r.attr("UNITS").unwrap_or("").trim().trim_end_matches('.') {
                        "deg" | "rad" => (),
                        _ => return Err(format!("N{id}: expected rotations in deg or rad.")),
                    }
                }
            }
            "RESTRAINT_REPORT" => {
                check_count(report, "NUM_RESTRAINTS", "RESTRAINT")?;
                for r in report.children_named("RESTRAINT") {
                    require(r, &["NODE"])?;
                    require(child(r, "FORCES")?, &["FX", "FY", "FZ"])?;
                    require(child(r, "MOMENTS")?, &["MX", "MY", "MZ"])?;
                }
            }
            "STRESS_REPORT" => {
                check_count(report, "NUM_ELEMENTS", "ELEMENT")?;
                for e in report.children_named("ELEMENT") {
                    require(e, &["FROM_NODE", "TO_NODE"])?;
                    for k in [
                        "CODE_STRESS",
                        "ALLOWABLE_STRESS",
                        "SIF_IN_PLANE",
                        "SIF_OUT_PLANE",
                        "BENDING_STRESS",
                        "TORSION_STRESS",
                        "AXIAL_STRESS",
                        "HOOP_STRESS",
                    ] {
                        require(child(e, k)?, &["FROM", "TO"])?;
                    }
                }
            }
            "GLOBAL_FORCE_REPORT" => {
                check_count(report, "NUM_ELEMENTS", "ELEMENT")?;
                for e in report.children_named("ELEMENT") {
                    require(e, &["FROM_NODE", "TO_NODE"])?;
                    child(e, "UNITS")?;
                    for end in ["FROM", "TO"] {
                        require(child(child(e, "FORCES")?, end)?, &["FX", "FY", "FZ"])?;
                        require(child(child(e, "MOMENTS")?, end)?, &["MX", "MY", "MZ"])?;
                    }
                }
            }
            "HANGER_REPORT" => {
                if hangers_seen || report.attr("LOADCASE").is_some() {
                    return Err("Expected a single HANGER_REPORT without LOADCASE.".into());
                }
                hangers_seen = true;
                check_count(report, "NUM_HANGERS", "HANGER")?;
                for h in report.children_named("HANGER") {
                    require(
                        h,
                        &[
                            "NODE",
                            "NUMREQUIRED",
                            "SPRING_RATE",
                            "HOT_LOAD",
                            "TH_INSTALL_LOAD",
                            "VERT_MOVEMENT",
                        ],
                    )?;
                }
            }
            _ => {}
        }
    }
    Ok(())
}
