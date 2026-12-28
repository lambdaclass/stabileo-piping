//! Validate source fields before the comparison reader can fill absent numbers with zero.
use super::XmlElement;
use std::collections::BTreeSet;

fn require(e: &XmlElement, names: &[&str]) -> Result<(), String> {
    for key in names {
        let id = matches!(*key, "NUMBER" | "NODE" | "FROM_NODE" | "TO_NODE");
        if e.num(key)
            .is_none_or(|n| id && (n < 1. || n.fract() != 0. || n > u32::MAX as f64))
        {
            return Err(format!(
                "{}: missing or invalid {key}. Export complete numeric reports.",
                e.name
            ));
        }
    }
    Ok(())
}

fn child<'a>(e: &'a XmlElement, key: &str) -> Result<&'a XmlElement, String> {
    e.child(key)
        .ok_or_else(|| format!("{}: missing {key}", e.name))
}
pub(super) fn validate(model: &XmlElement) -> Result<(), String> {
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
                for r in report.children_named("RESTRAINT") {
                    require(r, &["NODE"])?;
                    require(child(r, "FORCES")?, &["FX", "FY", "FZ"])?;
                    require(child(r, "MOMENTS")?, &["MX", "MY", "MZ"])?;
                }
            }
            "STRESS_REPORT" => {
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
