//! Private, component-local PCF extension. Standard keypoints remain authoritative.
//! A PUMP symbol alone cannot supply a hydraulic curve or identify suction.
use super::{KeyPoint, PcfRecord, SAME_POINT_M};
use crate::{norm3, sub3};
use piping_ir::{lookup_pipe, pumps::TabulatedPumpCurve, EdgeKind, PipingEdge, Vec3};
use serde::{Deserialize, Serialize};

const ATTRIBUTE: &str = "COMPONENT-ATTRIBUTE1";
const VERSION: &str = "STABILEO-PUMP-V1";

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Pump {
    ends_m: [Vec3; 2],
    pub name: Option<String>,
    pub kind: EdgeKind,
    pub table: Option<TabulatedPumpCurve>,
}

impl Pump {
    fn valid_dn(&self) -> Option<u32> {
        let EdgeKind::Pump {
            dn,
            schedule,
            curve,
            suction_dn,
            discharge_dn,
        } = &self.kind
        else {
            return None;
        };
        lookup_pipe(*dn, schedule)?;
        if *suction_dn == Some(0)
            || *discharge_dn == Some(0)
            || !curve.npsh_required_m.is_finite()
            || curve.npsh_required_m < 0.0
            || !curve.shutoff_head_m.is_finite()
            || !curve.design_head_m.is_finite()
            || !curve.design_flow_m3_s.is_finite()
        {
            return None;
        }
        if let Some(table) = &self.table {
            table.validate().ok()?;
        } else if !(curve.shutoff_head_m > curve.design_head_m
            && curve.design_head_m > 0.0
            && curve.design_flow_m3_s > 0.0
            && curve.resistance_coeff().is_normal())
        {
            return None;
        }
        Some(*dn)
    }

    // Keep JSON a single token even for free-form tags and schedules.
    fn payload(&self) -> Option<String> {
        let json = serde_json::to_string(self).ok()?;
        let mut token = String::with_capacity(json.len());
        for c in json.chars() {
            if c.is_whitespace() {
                use std::fmt::Write;
                write!(token, "\\u{:04x}", c as u32).ok()?;
            } else {
                token.push(c);
            }
        }
        Some(token)
    }
}

pub(crate) fn attribute(edge: &PipingEdge, from: Vec3, to: Vec3) -> Result<String, String> {
    let pump = Pump {
        ends_m: [from, to],
        name: edge.name.clone(),
        kind: edge.kind.clone(),
        table: edge.hydraulic_data.pump_curve.clone(),
    };
    if pump.valid_dn().is_none() || norm3(sub3(from, to)) < SAME_POINT_M {
        return Err(format!(
            "Pump E{} has invalid data or endpoints within the PCF merge tolerance",
            edge.id
        ));
    }
    let payload = pump
        .payload()
        .ok_or_else(|| format!("Cannot encode pump E{}", edge.id))?;
    Ok(format!("{ATTRIBUTE} {VERSION} {payload}"))
}

pub(super) fn marked(record: &PcfRecord) -> bool {
    record.attributes.iter().any(|a| {
        a.key == ATTRIBUTE
            && a.values
                .first()
                .is_some_and(|v| v.starts_with("STABILEO-PUMP-"))
    })
}

pub(super) fn decode(record: &PcfRecord, a: &KeyPoint, b: &KeyPoint) -> Option<(u32, Pump)> {
    if record.record_type != "MISC-COMPONENT"
        || record.attributes("SKEY").len() != 1
        || record.skey()? != "PUMP"
        || record.attributes("END-POINT").len() != 2
        || record.has_attribute("CENTRE-POINT")
        || record.has_attribute("BRANCH1-POINT")
        || norm3(sub3(a.at, b.at)) < SAME_POINT_M
    {
        return None;
    }
    let attributes = record.attributes(ATTRIBUTE);
    let [attr] = attributes.as_slice() else {
        return None;
    };
    let [version, token] = attr.values.as_slice() else {
        return None;
    };
    if version != VERSION {
        return None;
    }
    let pump: Pump = serde_json::from_str(token).ok()?;
    let dn = pump.valid_dn()?;
    // Require the full writer representation. Never silently fill missing fields
    // using the IR's backward-compatible serde defaults. Bind suction to point 1.
    if pump.payload()? != *token
        || a.bore_mm? != dn as f64
        || b.bore_mm? != dn as f64
        || norm3(sub3(a.at, pump.ends_m[0])) > 1e-7
        || norm3(sub3(b.at, pump.ends_m[1])) > 1e-7
    {
        return None;
    }
    Some((dn, pump))
}
