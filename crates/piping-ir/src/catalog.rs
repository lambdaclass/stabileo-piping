use serde::{Deserialize, Serialize};
use std::f64::consts::PI;

use crate::units::{REFERENCE_TEMP_C, STEEL_DENSITY_KG_M3};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PipeDimensions {
    pub dn: u32,
    pub od_m: f64,
    pub wall_m: f64,
    pub id_m: f64,
    pub area_metal_m2: f64,
    pub area_bore_m2: f64,
    pub moment_of_inertia_m4: f64,
    pub polar_inertia_m4: f64,
    pub section_modulus_m3: f64,
    pub metal_mass_kg_per_m: f64,
}

impl PipeDimensions {
    pub fn from_od_wall(dn: u32, od_m: f64, wall_m: f64, density_kg_m3: f64) -> Option<Self> {
        if !(od_m > 0.0 && wall_m > 0.0 && 2.0 * wall_m < od_m) {
            return None;
        }
        let id_m = od_m - 2.0 * wall_m;
        let area_bore_m2 = 0.25 * PI * id_m * id_m;
        let area_metal_m2 = 0.25 * PI * (od_m * od_m - id_m * id_m);
        let moment_of_inertia_m4 = (PI / 64.0) * (od_m.powi(4) - id_m.powi(4));
        let polar_inertia_m4 = 2.0 * moment_of_inertia_m4;
        let section_modulus_m3 = moment_of_inertia_m4 / (0.5 * od_m);
        let metal_mass_kg_per_m = area_metal_m2 * density_kg_m3;
        Some(Self {
            dn,
            od_m,
            wall_m,
            id_m,
            area_metal_m2,
            area_bore_m2,
            moment_of_inertia_m4,
            polar_inertia_m4,
            section_modulus_m3,
            metal_mass_kg_per_m,
        })
    }

    pub fn long_radius_m(&self) -> f64 {
        1.5 * self.od_m
    }
}

/// Standard ASME B36.10M / B36.19M nominal sizes (OD mm, Sch 40/STD mm, Sch 80/XS mm, Sch 10S mm, Sch 30 mm).
const PIPE_TABLE_MM: &[(u32, f64, f64, f64, f64, f64)] = &[
    (25, 33.4, 3.38, 4.55, 2.77, 2.90),
    (40, 48.3, 3.68, 5.08, 2.77, 3.18),
    (50, 60.3, 3.91, 5.54, 2.77, 3.18),
    (65, 73.0, 5.16, 7.01, 3.05, 4.78),
    (80, 88.9, 5.49, 7.62, 3.05, 4.78),
    (100, 114.3, 6.02, 8.56, 3.05, 4.78),
    (125, 141.3, 6.55, 9.53, 3.40, 5.56),
    (150, 168.3, 7.11, 10.97, 3.40, 6.35),
    (200, 219.1, 8.18, 12.70, 3.76, 7.04),
    (250, 273.1, 9.27, 15.09, 4.19, 7.80),
    (300, 323.9, 10.31, 17.48, 4.57, 8.38),
    (350, 355.6, 11.13, 19.05, 4.78, 9.53),
    (400, 406.4, 12.70, 21.44, 4.78, 9.53),
    (450, 457.2, 14.27, 23.83, 4.78, 11.13),
    (500, 508.0, 15.09, 26.19, 5.54, 12.70),
    (600, 609.6, 17.48, 30.96, 6.35, 14.27),
];

pub const STANDARD_DNS: &[u32] = &[
    25, 40, 50, 65, 80, 100, 125, 150, 200, 250, 300, 350, 400, 450, 500, 600,
];

pub fn lookup_pipe(dn: u32, schedule: &str) -> Option<PipeDimensions> {
    let row = PIPE_TABLE_MM.iter().find(|r| r.0 == dn)?;
    let sched = schedule.trim().to_ascii_uppercase();
    let wall_mm = match sched.as_str() {
        "40" | "40S" | "STD" => row.2,
        "80" | "80S" | "XS" => row.3,
        "10" | "10S" => row.4,
        "30" => row.5,
        _ => return None,
    };
    PipeDimensions::from_od_wall(dn, row.1 / 1000.0, wall_mm / 1000.0, STEEL_DENSITY_KG_M3)
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MaterialGrade {
    A106GrB,
    A53GrB,
    A312Tp304,
    A312Tp316,
    Custom,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MaterialSpec {
    pub name: String,
    pub grade: MaterialGrade,
    /// Young's modulus at ambient reference (21 C), MPa.
    pub e_ambient_mpa: f64,
    pub nu: f64,
    pub density_kg_m3: f64,
    /// Fallback linear thermal expansion coefficient (1/C) for Custom grade.
    pub alpha_per_c: f64,
    /// Ambient allowable Sc, MPa (used for Custom grade).
    pub sc_mpa: f64,
    /// Operating allowable Sh, MPa (used for Custom grade).
    pub sh_mpa: f64,
    pub sy_mpa: f64,
}

impl MaterialSpec {
    pub fn a106_gr_b() -> Self {
        Self {
            name: "ASTM A106 Gr. B".into(),
            grade: MaterialGrade::A106GrB,
            e_ambient_mpa: 202_300.0,
            nu: 0.3,
            density_kg_m3: 7_850.0,
            alpha_per_c: 1.21e-5,
            sc_mpa: 138.0,
            sh_mpa: 138.0,
            sy_mpa: 241.0,
        }
    }

    pub fn a312_tp316() -> Self {
        Self {
            name: "ASTM A312 TP316".into(),
            grade: MaterialGrade::A312Tp316,
            e_ambient_mpa: 195_000.0,
            nu: 0.3,
            density_kg_m3: 8_000.0,
            alpha_per_c: 1.65e-5,
            sc_mpa: 138.0,
            sh_mpa: 138.0,
            sy_mpa: 207.0,
        }
    }

    /// Mean thermal expansion strain from 20 C to `temp_c` (mm/mm), ASME B31.3 Table C-1M.
    pub fn expansion_from_20c(&self, temp_c: f64) -> f64 {
        const EXP_T: &[f64] = &[-100.0, -50.0, 20.0, 100.0, 150.0, 200.0, 250.0, 300.0, 350.0, 400.0, 450.0, 500.0];
        const CARBON_MEAN: &[f64] = &[10.7, 11.1, 11.5, 12.1, 12.4, 12.7, 13.0, 13.3, 13.6, 13.8, 14.1, 14.4];
        const AUSTENITIC_MEAN: &[f64] = &[14.3, 14.7, 15.3, 16.2, 16.6, 17.0, 17.4, 17.7, 17.9, 18.1, 18.3, 18.4];
        match self.grade {
            MaterialGrade::Custom => self.alpha_per_c * (temp_c - 20.0),
            MaterialGrade::A106GrB | MaterialGrade::A53GrB => {
                interp(EXP_T, CARBON_MEAN, temp_c) * 1e-6 * (temp_c - 20.0)
            }
            MaterialGrade::A312Tp304 | MaterialGrade::A312Tp316 => {
                interp(EXP_T, AUSTENITIC_MEAN, temp_c) * 1e-6 * (temp_c - 20.0)
            }
        }
    }

    /// Thermal strain between `from_c` and `to_c` (m/m).
    pub fn thermal_strain(&self, from_c: f64, to_c: f64) -> f64 {
        self.expansion_from_20c(to_c) - self.expansion_from_20c(from_c)
    }

    /// Modulus of elasticity at `temp_c`, MPa (ASME B31.3 Table C-6M).
    pub fn modulus_mpa(&self, temp_c: f64) -> f64 {
        const MOD_T: &[f64] = &[-200.0, -75.0, 25.0, 100.0, 150.0, 200.0, 250.0, 300.0, 350.0, 400.0, 450.0, 500.0];
        const CARBON_GPA: &[f64] = &[216.0, 209.0, 202.0, 198.0, 195.0, 192.0, 189.0, 185.0, 179.0, 171.0, 162.0, 151.0];
        const AUSTENITIC_GPA: &[f64] = &[209.0, 201.0, 195.0, 189.0, 186.0, 183.0, 179.0, 176.0, 172.0, 169.0, 165.0, 160.0];
        match self.grade {
            MaterialGrade::Custom => self.e_ambient_mpa,
            MaterialGrade::A106GrB | MaterialGrade::A53GrB => interp(MOD_T, CARBON_GPA, temp_c) * 1000.0,
            MaterialGrade::A312Tp304 | MaterialGrade::A312Tp316 => interp(MOD_T, AUSTENITIC_GPA, temp_c) * 1000.0,
        }
    }

    pub fn e_ambient(&self) -> f64 {
        match self.grade {
            MaterialGrade::Custom => self.e_ambient_mpa,
            _ => self.modulus_mpa(REFERENCE_TEMP_C),
        }
    }

    /// Basic allowable stress S at `temp_c`, MPa (ASME B31.3 Table A-1M representative values).
    pub fn allowable_mpa(&self, temp_c: f64) -> f64 {
        const ALLOW_T: &[f64] = &[-29.0, 40.0, 100.0, 150.0, 200.0, 250.0, 300.0, 350.0, 400.0, 425.0];
        const A106B_MPA: &[f64] = &[138.0, 138.0, 138.0, 138.0, 138.0, 138.0, 129.0, 118.0, 102.0, 89.6];
        const A53B_MPA: &[f64] = &[138.0, 138.0, 138.0, 138.0, 138.0, 138.0, 129.0, 118.0, 102.0, 89.6];
        const TP304_MPA: &[f64] = &[138.0, 138.0, 138.0, 138.0, 129.0, 121.0, 114.0, 109.0, 105.0, 103.0];
        const TP316_MPA: &[f64] = &[138.0, 138.0, 138.0, 138.0, 133.0, 124.0, 117.0, 112.0, 108.0, 106.0];
        match self.grade {
            MaterialGrade::Custom => {
                if temp_c <= REFERENCE_TEMP_C {
                    self.sc_mpa
                } else {
                    self.sh_mpa
                }
            }
            MaterialGrade::A106GrB => interp(ALLOW_T, A106B_MPA, temp_c),
            MaterialGrade::A53GrB => interp(ALLOW_T, A53B_MPA, temp_c),
            MaterialGrade::A312Tp304 => interp(ALLOW_T, TP304_MPA, temp_c),
            MaterialGrade::A312Tp316 => interp(ALLOW_T, TP316_MPA, temp_c),
        }
    }
}

fn interp(xs: &[f64], ys: &[f64], x: f64) -> f64 {
    if x <= xs[0] {
        return ys[0];
    }
    let last = xs.len() - 1;
    if x >= xs[last] {
        return ys[last];
    }
    for i in 1..xs.len() {
        if x <= xs[i] {
            let t = (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
            return ys[i - 1] + t * (ys[i] - ys[i - 1]);
        }
    }
    ys[last]
}
