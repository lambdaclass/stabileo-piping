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
