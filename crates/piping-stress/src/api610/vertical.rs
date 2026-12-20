//! Vertical in-line OH3/OH6 load review, API 610 (12th edition).
//! A shaft alone cannot establish the family, restraint or load combination.
use super::{api610_table5, cross, in_axes, Api610Face, Load6, UP};
use piping_ir::{lookup_pipe, Vec3};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub enum Family {
    OH3,
    OH6,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Mounting {
    Anchored,
    Unanchored,
    PipingOnly,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Port {
    pub dn: u32,
    pub force_kn: Vec3,
    pub moment_knm: Vec3,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Input {
    pub family: Family,
    pub mounting: Mounting,
    pub steel_casing: bool,
    /// Azimuth of outward suction (+Y pump), CCW from plant +X toward +Y.
    pub suction_azimuth_deg: f64,
    pub suction: Port,
    pub discharge: Port,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stress {
    pub od_mm: f64,
    pub id_mm: f64,
    pub longitudinal_mpa: f64,
    pub shear_mpa: f64,
    pub principal_mpa: f64,
    pub below_limit: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reading {
    pub dn: u32,
    pub table5_dn: u32,
    /// Six components in pump coordinates, kN and kN m.
    pub pump_load: Load6,
    pub axial_tension_kn: f64,
    pub component_ratios: [f64; 6],
    pub max_table5_ratio: f64,
    pub stress: Option<Stress>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub pump_axes: [Vec3; 3],
    pub suction: Reading,
    pub discharge: Reading,
    pub table_multiplier: f64,
    pub max_component_ratio: f64,
    pub principal_limit_mpa: Option<f64>,
    pub route: &'static str,
}

const LIMIT: f64 = 41.0;

fn stresses(l: Load6, axial: f64, od: f64, id: f64) -> Result<Stress, String> {
    // F.6–F.8 use N, N m and mm. Only the axial force changes sign
    // between nozzles. The other terms are resultant magnitudes.
    let a = od.powi(2) - id.powi(2);
    let b = od.powi(4) - id.powi(4);
    let longitudinal = 1.27 * axial * 1000. / a + 10200. * od * l.mx.hypot(l.mz) * 1000. / b;
    let shear = 1.27 * l.fx.hypot(l.fz) * 1000. / a + 5100. * od * l.my.abs() * 1000. / b;
    let half = longitudinal / 2.;
    let radius = half.hypot(shear);
    // Avoid cancellation when axial compression dominates.
    let principal = if half < 0. {
        shear * (shear / (radius - half))
    } else {
        half + radius
    };
    if ![longitudinal, shear, principal, radius - half]
        .into_iter()
        .all(f64::is_finite)
    {
        return Err("Non-finite nozzle stress".into());
    }
    Ok(Stress {
        od_mm: od,
        id_mm: id,
        longitudinal_mpa: longitudinal,
        shear_mpa: shear,
        principal_mpa: principal,
        below_limit: principal < LIMIT,
    })
}

fn port(p: Port, axes: &[Vec3; 3], sign: f64, piping_only: bool) -> Result<Reading, String> {
    let column = super::api610_column(p.dn)
        .ok_or_else(|| format!("DN {} outside Table 5. Supply vendor allowables.", p.dn))?;
    if !piping_ir::STANDARD_DNS.contains(&p.dn) {
        return Err(format!("DN {} is not a catalog nozzle size", p.dn));
    }
    let table5_dn = super::API610_SIZES[column];
    let table = api610_table5(table5_dn, Api610Face::Side).ok_or("Missing side limits")?;
    let l = Load6::from_vectors(in_axes(p.force_kn, axes), in_axes(p.moment_knm, axes));
    let values = [l.fx, l.fy, l.fz, l.mx, l.my, l.mz];
    let limits = [table.fx, table.fy, table.fz, table.mx, table.my, table.mz];
    let ratios: [f64; 6] = std::array::from_fn(|i| values[i].abs() * 1000. / limits[i]);
    if !ratios.iter().all(|x| x.is_finite()) {
        return Err("Non-finite nozzle load".into());
    }
    let axial = sign * l.fy;
    let stress = if piping_only {
        let dims = lookup_pipe(p.dn, "40")
            .ok_or_else(|| format!("No Schedule 40 section for DN {}", p.dn))?;
        Some(stresses(l, axial, dims.od_m * 1000., dims.id_m * 1000.)?)
    } else {
        None
    };
    Ok(Reading {
        dn: p.dn,
        table5_dn,
        pump_load: l,
        axial_tension_kn: axial,
        component_ratios: ratios,
        max_table5_ratio: ratios.into_iter().fold(0., f64::max),
        stress,
    })
}

/// Side nozzles in line, at opposite ends of the same horizontal diameter.
/// This is a one-pair review with no authority to change a network verdict.
pub fn review(input: &Input) -> Result<Review, String> {
    if !input.steel_casing {
        return Err("Non-steel casings require vendor allowables".into());
    }
    if !(0.0..360.0).contains(&input.suction_azimuth_deg) {
        return Err("Suction azimuth must be in [0, 360) degrees".into());
    }
    let (s, c) = match input.suction_azimuth_deg {
        0. => (0., 1.),
        90. => (1., 0.),
        180. => (0., -1.),
        270. => (-1., 0.),
        a => a.to_radians().sin_cos(),
    };
    let y = [c, s, 0.];
    let axes = [cross(y, UP), y, UP];
    let piping = input.mounting == Mounting::PipingOnly;
    let suction = port(input.suction, &axes, 1., piping)?;
    let discharge = port(input.discharge, &axes, -1., piping)?;
    let multiplier = if input.mounting == Mounting::Anchored {
        1.
    } else {
        2.
    };
    let peak = suction.max_table5_ratio.max(discharge.max_table5_ratio);
    let route = if peak <= 1. {
        "table5"
    } else if peak <= multiplier {
        "doubleTable5"
    } else if !piping {
        "aboveLimit"
    } else if [&suction, &discharge]
        .iter()
        .all(|n| n.stress.as_ref().is_some_and(|s| s.below_limit))
    {
        "purchaserReview"
    } else {
        "abovePrincipalLimit"
    };
    Ok(Review {
        pump_axes: axes,
        suction,
        discharge,
        table_multiplier: multiplier,
        max_component_ratio: peak / multiplier,
        principal_limit_mpa: piping.then_some(LIMIT),
        route,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn annex_f_example_2a_with_the_examples_rounded_sections() {
        let a = stresses(
            Load6::new(-2.224, -5.338, 1.334, 0.136, -2.034, 1.356),
            -5.338,
            114.,
            102.,
        )
        .unwrap();
        let b = stresses(
            Load6::new(1.334, -2.224, 0.445, 2.712, 0.271, 0.136),
            2.224,
            89.,
            78.,
        )
        .unwrap();
        assert!((a.principal_mpa - 35.63).abs() < 0.04, "{a:?}");
        assert!((b.principal_mpa - 97.67).abs() < 0.06, "{b:?}");
        assert!(a.below_limit && !b.below_limit);
    }
}
