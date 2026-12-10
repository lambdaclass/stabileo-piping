//! Liquid fluid property models with SI output and explicit validity warnings.

use serde::{Deserialize, Serialize};

mod water;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FluidProperties {
    pub density_kg_m3: f64,
    pub dynamic_viscosity_pa_s: f64,
    pub vapor_pressure_pa: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub specific_heat_j_kg_k: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FluidEvaluation {
    pub properties: FluidProperties,
    pub warnings: Vec<String>,
}

/// Evaluate water in the liquid region. Out-of-range requests use the closest
/// liquid-region boundary, with warnings preserving the requested state.
pub fn liquid_water(temperature_c: f64, pressure_abs_pa: f64) -> Result<FluidEvaluation, String> {
    if !temperature_c.is_finite() || !pressure_abs_pa.is_finite() || pressure_abs_pa <= 0.0 {
        return Err(
            "Fluid state requires a finite temperature and positive absolute pressure".into(),
        );
    }
    let mut warnings = Vec::new();
    let t = temperature_c.clamp(0.0, 350.0) + 273.15;
    if !(0.0..=350.0).contains(&temperature_c) {
        warnings.push(format!(
            "Water temperature {temperature_c} °C is outside IF97 Region 1 (0–350 °C): using {} °C",
            t - 273.15
        ));
    }
    let p_sat = water::saturation_pressure(t);
    let p = pressure_abs_pa.clamp(p_sat, 100e6);
    if p != pressure_abs_pa {
        warnings.push(format!("Water absolute pressure {pressure_abs_pa} Pa is outside the IF97 liquid range ({p_sat:.2}–100000000 Pa): using {p:.2} Pa"));
    }
    Ok(FluidEvaluation {
        properties: water::liquid(t, p),
        warnings,
    })
}

mod brine;
mod petroleum;

use crate::model::Fluid;
use crate::units::ATM_PA;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum FluidModel {
    Water,
    /// Pure n-dodecane, also used as a single-component diesel surrogate.
    Dodecane,
    /// Representative No. 2 heating oil/diesel, based on published low-pressure data.
    DieselNo2,
    /// Inhibited Dowtherm SR-1 at 50 volume percent ethylene glycol.
    EthyleneGlycol50,
    /// Reference-composition seawater, useful as a brine approximation.
    Seawater {
        salinity_g_kg: f64,
    },
    /// Stock-tank, gas-free crude. Bubble pressure depends on composition and
    /// must be supplied for the specific oil.
    DeadCrudeOil {
        api_gravity: f64,
        vapor_pressure: Vec<VaporPressurePoint>,
    },
    Table {
        points: Vec<FluidTablePoint>,
    },
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FluidTablePoint {
    pub temperature_c: f64,
    #[serde(flatten)]
    pub properties: FluidProperties,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VaporPressurePoint {
    pub temperature_c: f64,
    pub vapor_pressure_pa: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FluidCatalogEntry {
    pub id: &'static str,
    pub name: &'static str,
    pub model: Option<FluidModel>,
    pub temperature_c: f64,
    pub pressure_abs_pa: f64,
}

pub fn fluid_catalog() -> Vec<FluidCatalogEntry> {
    [
        ("water", "Water (IAPWS-IF97)", Some(FluidModel::Water), 20.0),
        (
            "dodecane",
            "n-Dodecane (diesel surrogate)",
            Some(FluidModel::Dodecane),
            25.0,
        ),
        (
            "dieselNo2",
            "No. 2 diesel (representative)",
            Some(FluidModel::DieselNo2),
            20.0,
        ),
        (
            "ethyleneGlycol50",
            "Ethylene glycol 50 vol% (SR-1)",
            Some(FluidModel::EthyleneGlycol50),
            60.0,
        ),
        (
            "seawater",
            "Seawater / brine",
            Some(FluidModel::Seawater {
                salinity_g_kg: 35.0,
            }),
            20.0,
        ),
        (
            "deadCrudeOil",
            "Dead crude oil (enter API and vapour pressures)",
            None,
            50.0,
        ),
        ("table", "User fluid table", None, 20.0),
    ]
    .into_iter()
    .map(|(id, name, model, temperature_c)| FluidCatalogEntry {
        id,
        name,
        model,
        temperature_c,
        pressure_abs_pa: ATM_PA,
    })
    .collect()
}

impl Fluid {
    pub fn constant_properties(&self) -> FluidProperties {
        FluidProperties {
            density_kg_m3: self.density_kg_m3,
            dynamic_viscosity_pa_s: self.dynamic_viscosity_pa_s,
            vapor_pressure_pa: self.vapor_pressure_pa,
            specific_heat_j_kg_k: self.specific_heat_j_kg_k,
        }
    }
}

impl FluidModel {
    pub fn evaluate(
        &self,
        temperature_c: f64,
        pressure_abs_pa: f64,
    ) -> Result<FluidEvaluation, String> {
        validate_state(temperature_c, pressure_abs_pa)?;
        let mut warnings = Vec::new();
        let t = temperature_c;
        let p = pressure_abs_pa;
        let properties = match self {
            Self::Water => return liquid_water(t, p),
            Self::Dodecane => petroleum::dodecane(t, p, &mut warnings),
            Self::DieselNo2 => petroleum::diesel_no2(t, p, &mut warnings),
            Self::EthyleneGlycol50 => glycol(t, p, &mut warnings),
            Self::Seawater { salinity_g_kg } => {
                if !salinity_g_kg.is_finite() {
                    return Err("Salinity must be finite".into());
                }
                brine::seawater(t, *salinity_g_kg, p, &mut warnings)
            }
            Self::DeadCrudeOil {
                api_gravity,
                vapor_pressure,
            } => petroleum::crude(t, p, *api_gravity, vapor_pressure, &mut warnings)?,
            Self::Table { points } => {
                validate_table(points, |row| {
                    let p = row.properties;
                    (
                        row.temperature_c,
                        p.density_kg_m3.is_finite()
                            && p.density_kg_m3 > 0.0
                            && p.dynamic_viscosity_pa_s.is_finite()
                            && p.dynamic_viscosity_pa_s > 0.0
                            && p.vapor_pressure_pa.is_finite()
                            && p.vapor_pressure_pa >= 0.0
                            && p.specific_heat_j_kg_k
                                .is_some_and(|cp| cp.is_finite() && cp > 0.0),
                    )
                })?;
                let (a, b, x) = bracket(
                    points,
                    |row| row.temperature_c,
                    t,
                    "User fluid temperature",
                    &mut warnings,
                );
                let a = a.properties;
                let b = b.properties;
                FluidProperties {
                    density_kg_m3: lerp(a.density_kg_m3, b.density_kg_m3, x),
                    dynamic_viscosity_pa_s: lerp(
                        a.dynamic_viscosity_pa_s,
                        b.dynamic_viscosity_pa_s,
                        x,
                    ),
                    vapor_pressure_pa: lerp(a.vapor_pressure_pa, b.vapor_pressure_pa, x),
                    specific_heat_j_kg_k: a
                        .specific_heat_j_kg_k
                        .zip(b.specific_heat_j_kg_k)
                        .map(|(a, b)| lerp(a, b, x)),
                }
            }
        };
        if p < properties.vapor_pressure_pa {
            warnings.push(format!("Absolute pressure {p:.2} Pa is below the vapour pressure ({:.2} Pa); liquid properties are an estimate", properties.vapor_pressure_pa));
        }
        Ok(FluidEvaluation {
            properties,
            warnings,
        })
    }
}

fn validate_state(temperature_c: f64, pressure_abs_pa: f64) -> Result<(), String> {
    if !temperature_c.is_finite() || !pressure_abs_pa.is_finite() || pressure_abs_pa <= 0.0 {
        return Err(
            "Fluid state requires a finite temperature and positive absolute pressure".into(),
        );
    }
    Ok(())
}

fn bounded(value: f64, min: f64, max: f64, label: &str, warnings: &mut Vec<String>) -> f64 {
    let used = value.clamp(min, max);
    if value != used {
        warnings.push(format!(
            "{label} {value} is outside [{min}, {max}]; using {used}"
        ));
    }
    used
}

fn validate_table<T>(rows: &[T], check: impl Fn(&T) -> (f64, bool)) -> Result<(), String> {
    if rows.is_empty() {
        return Err("Fluid property table needs at least one row".into());
    }
    let mut previous = f64::NEG_INFINITY;
    for row in rows {
        let (t, valid) = check(row);
        if !t.is_finite() || t <= previous || !valid {
            return Err("Fluid table temperatures must be finite and strictly increasing, with valid properties in SI units".into());
        }
        previous = t;
    }
    Ok(())
}

fn bracket<T: Copy>(
    rows: &[T],
    temperature: impl Fn(&T) -> f64,
    t: f64,
    label: &str,
    warnings: &mut Vec<String>,
) -> (T, T, f64) {
    let t = bounded(
        t,
        temperature(&rows[0]),
        temperature(&rows[rows.len() - 1]),
        label,
        warnings,
    );
    let upper = rows.partition_point(|row| temperature(row) < t);
    let a = rows[upper.saturating_sub(1)];
    let b = rows[upper];
    let x = if upper == 0 {
        0.0
    } else {
        (t - temperature(&a)) / (temperature(&b) - temperature(&a))
    };
    (a, b, x)
}

fn lerp(a: f64, b: f64, x: f64) -> f64 {
    (1.0 - x) * a + x * b
}

/// Dow Chemical, *Engineering & Operating Guide for DOWTHERM SR-1 and
/// DOWTHERM 4000*, 50 vol% SR-1, Tables 11, 15, 23, 27.
/// y(T) = (1-x)y_i + x y_{i+1}, x=(T-T_i)/(T_{i+1}-T_i).
/// Common tabulated subset 50–100 °C, liquid at low pressure.
/// https://petroleumservicecompany.com/content/pdfs/DOWTHERMSR-1ENGINEERINGANDOPERATIONMANUAL.pdf
fn glycol(t: f64, p: f64, warnings: &mut Vec<String>) -> FluidProperties {
    // T (°C), rho (kg/m³), viscosity (mPa·s), vapour pressure (kPa), cp (kJ/kg·K).
    let rows = [
        (50.0, 1059.3, 1.78, 9.2, 3.398),
        (60.0, 1053.2, 1.43, 15.1, 3.437),
        (70.0, 1046.7, 1.17, 23.9, 3.475),
        (80.0, 1039.6, 0.98, 36.6, 3.514),
        (90.0, 1032.1, 0.82, 54.4, 3.553),
        (100.0, 1024.1, 0.70, 79.0, 3.591),
    ];
    low_pressure_warning(p, "Glycol", warnings);
    let (a, b, x) = bracket(&rows, |r| r.0, t, "Glycol temperature (°C)", warnings);
    FluidProperties {
        density_kg_m3: lerp(a.1, b.1, x),
        dynamic_viscosity_pa_s: lerp(a.2, b.2, x) * 1e-3,
        vapor_pressure_pa: lerp(a.3, b.3, x) * 1e3,
        specific_heat_j_kg_k: Some(lerp(a.4, b.4, x) * 1e3),
    }
}

fn low_pressure_warning(p: f64, label: &str, warnings: &mut Vec<String>) {
    // Flag departures from the near-atmospheric use of these liquid fits.
    if p > 0.2e6 {
        warnings.push(format!("{label}: pressure dependence is unavailable above 0.2 MPa absolute; using low-pressure liquid properties"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn glycol_against_dow_tables_between_knots() {
        // 65 °C, 50 vol%. Tables 11, 15, 23 and 27 respectively.
        // Tolerances cover linear interpolation and source rounding.
        let p = glycol(65.0, ATM_PA, &mut Vec::new());
        assert!((p.density_kg_m3 - 1050.0).abs() <= 0.1);
        assert!((p.dynamic_viscosity_pa_s - 1.29e-3).abs() <= 1.1e-5);
        assert!((p.vapor_pressure_pa - 19_100.0).abs() <= 400.0);
        assert!((p.specific_heat_j_kg_k.unwrap() - 3456.0).abs() <= 1.0);
    }
}
