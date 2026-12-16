//! ASME B31.3-2022 §304.1.3 / §304.2.4 straight pipe and bends under external pressure, by the
//! procedure of ASME BPVC Section VIII Division 1 (2015) UG-28(c) with the factor A of
//! Section II Part D (2015, metric) Table G and the factor B of the material's external
//! pressure chart (Tables CS-2, CS-3, HA-1 to HA-4).
//!
//! - UG-28(c)(1), D_o/t ≥ 10: A from Figure G at L/D_o (clamped to 0.05–50) and D_o/t
//!   (interpolated, never extrapolated); B from the material chart at the design
//!   temperature; P_a = 4B/(3·D_o/t). Left of the material line (Step 7),
//!   P_a = 2AE/(3·D_o/t), which is the same expression with B = AE/2.
//! - UG-28(c)(2), D_o/t < 10: A from Figure G, or A = 1.1/(D_o/t)² below D_o/t = 4, never
//!   above 0.10; P_a1 = (2.167/(D_o/t) − 0.0833)·B, P_a2 = 2S/(D_o/t)·(1 − 1/(D_o/t)), with
//!   S the lesser of 1.5 times the Table A-1M stress and 0.9 times the Table Y-1 yield
//!   strength (the B31.3 §304.1.3 exception); P_a is the smaller of the two.
//!
//! Tabular B values are interpolated linearly in A, and between temperature curves linearly
//! in temperature, as UG-28(c) Step 4 permits. Below the lowest curve the lowest one applies
//! (the figures label it "up to"); above the highest the chart gives no value.

use piping_ir::MaterialGrade;
use serde::{Deserialize, Serialize};

struct Curve {
    t_c: f64,
    e_mpa: f64,
    /// (A, B in MPa), A ascending; the last point closes the curve at A = 0.1.
    pts: &'static [(f64, f64)],
}

include!("external_pressure_data.rs");

/// Table CS-3 "S_y = 415 and above" curve, which Figure CS-3 restricts to 150 °C and less.
const CS_3_415: &[Curve] = &[Curve {
    t_c: 150.0,
    e_mpa: 200.0e3,
    pts: &[(4.00e-5, 4.0), (1.00e-3, 100.0), (1.66e-3, 165.0), (1.00e-1, 207.0)],
}];

/// External pressure chart of Section II Part D Subpart 3 assigned to a material by the
/// "External Pressure Chart No." column of Table 1A.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum ExternalPressureChart {
    #[serde(rename = "CS-2")]
    Cs2,
    #[serde(rename = "CS-3")]
    Cs3,
    #[serde(rename = "HA-1")]
    Ha1,
    #[serde(rename = "HA-2")]
    Ha2,
    #[serde(rename = "HA-3")]
    Ha3,
    #[serde(rename = "HA-4")]
    Ha4,
}

impl ExternalPressureChart {
    /// Chart name as Section II Part D prints it.
    pub fn label(self) -> &'static str {
        match self {
            Self::Cs2 => "CS-2",
            Self::Cs3 => "CS-3",
            Self::Ha1 => "HA-1",
            Self::Ha2 => "HA-2",
            Self::Ha3 => "HA-3",
            Self::Ha4 => "HA-4",
        }
    }

    fn curves(self) -> &'static [Curve] {
        match self {
            Self::Cs2 => CS_2,
            Self::Cs3 => CS_3_415,
            Self::Ha1 => HA_1,
            Self::Ha2 => HA_2,
            Self::Ha3 => HA_3,
            Self::Ha4 => HA_4,
        }
    }
}

/// Chart of Table 1A (2015) for a catalog grade at the design temperature: SA-106 B/C,
/// SA-53 B, SA-333 6 and SA-335 P5/P9/P11/P22 take CS-2; SA-335 P91 takes CS-3 up to 150 °C
/// and CS-2 above it (Figure CS-3 General Note (e)); SA-312 TP304 HA-1, TP316/TP321/TP347
/// HA-2, TP304L HA-3 and TP316L HA-4. API 5L is not in Table 1A and Custom has no chart.
pub fn chart_for(grade: MaterialGrade, temp_c: f64) -> Option<ExternalPressureChart> {
    use ExternalPressureChart::*;
    use MaterialGrade as G;
    Some(match grade {
        G::A106GrB | G::A106GrC | G::A53GrB | G::A333Gr6 => Cs2,
        G::A335P5 | G::A335P9 | G::A335P11 | G::A335P22 => Cs2,
        G::A335P91 if temp_c <= 150.0 => Cs3,
        G::A335P91 => Cs2,
        G::A312Tp304 => Ha1,
        G::A312Tp316 | G::A312Tp321 | G::A312Tp347 => Ha2,
        G::A312Tp304L => Ha3,
        G::A312Tp316L => Ha4,
        G::Api5LGrB | G::Api5LX52 | G::Custom => return None,
    })
}

fn lerp(x0: f64, y0: f64, x1: f64, y1: f64, x: f64) -> f64 {
    y0 + (y1 - y0) * (x - x0) / (x1 - x0)
}

/// A of one Figure G curve at `l_do`: capped at 0.10 left of the curve's first point (the
/// curve leaves the chart at the top), `None` right of its last point (below A = 1e-5).
fn curve_a(pts: &[(f64, f64)], l_do: f64) -> Option<f64> {
    let first = pts[0];
    if l_do <= first.0 {
        return Some(if l_do < first.0 { 0.1 } else { first.1 });
    }
    let i = pts.iter().position(|p| p.0 >= l_do)?;
    if pts[i].0 == l_do {
        return Some(pts[i].1);
    }
    let (a, b) = (pts[i - 1], pts[i]);
    Some(lerp(a.0.ln(), a.1.ln(), b.0.ln(), b.1.ln(), l_do.ln()).exp())
}

/// Factor A of Figure G (UG-28(c)(1) Steps 2–3) for D_o/t between 4 and 1000.
pub fn factor_a(do_t: f64, l_do: f64) -> Option<f64> {
    let l_do = l_do.clamp(0.05, 50.0);
    let i = TABLE_G.iter().position(|c| c.0 >= do_t)?;
    let hi = TABLE_G[i];
    if hi.0 == do_t {
        return curve_a(hi.1, l_do);
    }
    if i == 0 {
        return None;
    }
    let lo = TABLE_G[i - 1];
    let (a0, a1) = (curve_a(lo.1, l_do)?, curve_a(hi.1, l_do)?);
    Some(lerp(lo.0.ln(), a0.ln(), hi.0.ln(), a1.ln(), do_t.ln()).exp().min(0.1))
}

/// B of one temperature curve and the B at its right-hand end.
fn curve_b(c: &Curve, a: f64) -> (f64, f64) {
    let last = c.pts[c.pts.len() - 1];
    let b = if a <= c.pts[0].0 {
        a * c.e_mpa / 2.0
    } else if a >= last.0 {
        last.1
    } else {
        let i = c.pts.iter().position(|p| p.0 >= a).unwrap_or(c.pts.len() - 1);
        let (p, q) = (c.pts[i - 1], c.pts[i]);
        lerp(p.0, p.1, q.0, q.1, a)
    };
    (b, last.1)
}

/// Factor B in MPa and the B at the end of the temperature line, or `None` above the
/// chart's highest temperature.
pub fn factor_b(chart: ExternalPressureChart, temp_c: f64, a: f64) -> Option<(f64, f64)> {
    let curves = chart.curves();
    if temp_c <= curves[0].t_c {
        return Some(curve_b(&curves[0], a));
    }
    let i = curves.iter().position(|c| c.t_c >= temp_c)?;
    let (c0, c1) = (&curves[i - 1], &curves[i]);
    let ((b0, e0), (b1, e1)) = (curve_b(c0, a), curve_b(c1, a));
    Some((lerp(c0.t_c, b0, c1.t_c, b1, temp_c), lerp(c0.t_c, e0, c1.t_c, e1, temp_c)))
}

/// Result of the UG-28(c) check of one pipe at one condition.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExternalPressureCheck {
    pub chart: ExternalPressureChart,
    /// External design pressure (the negative gauge pressure, as a positive value), kPa.
    pub external_kpa: f64,
    /// Maximum allowable external working pressure P_a, kPa.
    pub allowable_kpa: f64,
    pub factor_a: f64,
    pub factor_b_mpa: f64,
    pub do_over_t: f64,
    /// L/D_o entered in Figure G (after the 0.05–50 clamp).
    pub l_over_do: f64,
    /// Wall used: nominal less mill tolerance and allowances, m.
    pub t_m: f64,
    pub pass: bool,
}

/// Inputs of [`check`].
#[derive(Debug, Clone, Copy)]
pub struct ExternalPressureInput {
    pub od_m: f64,
    /// Wall available against collapse: nominal less mill tolerance and allowances.
    pub t_m: f64,
    /// Design length between sections stiffened per UG-29.
    pub length_m: f64,
    pub external_kpa: f64,
    pub chart: ExternalPressureChart,
    pub temp_c: f64,
    /// Table A-1M allowable stress at the design temperature.
    pub s_mpa: f64,
    /// Table Y-1 yield strength at the design temperature, when the material is listed.
    pub sy_mpa: Option<f64>,
}

/// Maximum allowable external working pressure of a cylinder per UG-28(c), with the
/// B31.3 §304.1.3 S for D_o/t < 10. `Err` names the chart limit that leaves it undefined.
///
/// The (c)(2) branch follows VIII-1 (2015) p. 20, checked against the printed equations
/// (the text extract drops them): A = 1.1/(D_o/t)² only below D_o/t = 4 and capped at
/// 0.10, P_a1 = (2.167/(D_o/t) − 0.0833)·B and P_a2 = 2S/(D_o/t)·(1 − 1/(D_o/t)).
pub fn check(p: &ExternalPressureInput) -> Result<ExternalPressureCheck, String> {
    if !(p.t_m > 0.0 && p.od_m > p.t_m) {
        return Err("no wall left after mill tolerance and allowances".into());
    }
    let do_t = p.od_m / p.t_m;
    let l_do = (p.length_m / p.od_m).clamp(0.05, 50.0);
    let a = if do_t < 4.0 {
        (1.1 / (do_t * do_t)).min(0.1)
    } else {
        factor_a(do_t, l_do).ok_or_else(|| {
            format!("D_o/t = {do_t:.0} at L/D_o = {l_do:.1} lies outside Figure G (no extrapolation, UG-28(c) Step 3)")
        })?
    };
    let (b, _b_end) = factor_b(p.chart, p.temp_c, a).ok_or_else(|| {
        format!(
            "{:.0} °C is above the highest temperature line of chart {}",
            p.temp_c,
            p.chart.label()
        )
    })?;
    let pa_mpa = if do_t >= 10.0 {
        4.0 * b / (3.0 * do_t)
    } else {
        let pa1 = (2.167 / do_t - 0.0833) * b;
        let s = match p.sy_mpa {
            Some(sy) => (1.5 * p.s_mpa).min(0.9 * sy),
            None => 1.5 * p.s_mpa,
        };
        let pa2 = 2.0 * s / do_t * (1.0 - 1.0 / do_t);
        pa1.min(pa2)
    };
    let allowable_kpa = pa_mpa * 1000.0;
    Ok(ExternalPressureCheck {
        chart: p.chart,
        external_kpa: p.external_kpa,
        allowable_kpa,
        factor_a: a,
        factor_b_mpa: b,
        do_over_t: do_t,
        l_over_do: l_do,
        t_m: p.t_m,
        pass: allowable_kpa >= p.external_kpa,
    })
}
