use std::f64::consts::PI;

pub const GRAVITY: f64 = 9.80665;
pub const ATM_PA: f64 = 101_325.0;
pub const WATER_DENSITY_20C: f64 = 998.2;
pub const WATER_VISCOSITY_20C: f64 = 1.002e-3;
pub const WATER_VAPOR_PRESSURE_20C: f64 = 2_338.8;
pub const STEEL_DENSITY_KG_M3: f64 = 7_850.0;
pub const REFERENCE_TEMP_C: f64 = 21.0;

pub fn pa_to_head_m(pressure_pa: f64, density_kg_m3: f64) -> f64 {
    pressure_pa / (density_kg_m3 * GRAVITY)
}

pub fn head_m_to_pa(head_m: f64, density_kg_m3: f64) -> f64 {
    head_m * density_kg_m3 * GRAVITY
}

pub fn circular_area(diameter_m: f64) -> f64 {
    0.25 * PI * diameter_m * diameter_m
}
