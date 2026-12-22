//! ASME B36.10M / B36.19M pipe schedule catalog, ASME B16.5 flange and ASME B16.10 /
//! ISA-75.08.01 valve catalog, standard insulation material densities, and ASME B31.3-2022
//! piping materials database (Tables A-1M, C-1M, C-6M, and 304.1.1).

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;

use crate::units::{REFERENCE_TEMP_C, STEEL_DENSITY_KG_M3};

// ============================================================================
// ASME B36.10M / B36.19M Pipe Schedule Catalog
// ============================================================================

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

    /// Long-radius elbow bend radius: the 90° centre-to-end dimension A of ASME B16.9-2012
    /// Table 1 (1.5·NPS, with NPS ½ and ¾ at 38 mm). Sizes outside the table fall back
    /// to 1.5·OD.
    pub fn long_radius_m(&self) -> f64 {
        nps_from_dn(self.dn)
            .and_then(b16_9_long_radius_mm)
            .map_or(1.5 * self.od_m, |a_mm| a_mm / 1000.0)
    }
}

struct PipeSizeRow {
    dn: u32,
    nps: f64,
    /// Published ASME B36.10M metric nominal OD (mm).
    od_mm: f64,
    /// `(canonical_schedule, wall_mm)` entries in increasing wall order.
    /// Canonical schedule keys: `"5S"`, `"5"`, `"10S"`, `"10"`, `"20"`, `"30"`,
    /// `"STD"` (also 40S), `"40"`, `"60"`, `"XS"` (also 80S/XH), `"80"`,
    /// `"100"`, `"120"`, `"140"`, `"160"`, `"XXS"` (also XXH/DBL/XXH).
    walls_mm: &'static [(&'static str, f64)],
}

/// Complete ASME B36.10M / B36.19M wrought steel & stainless steel pipe schedule table
/// covering DN 15 (NPS 1/2) through DN 900 (NPS 36).
const PIPE_SCHEDULE_TABLE: &[PipeSizeRow] = &[
    PipeSizeRow {
        dn: 15,
        nps: 0.5,
        od_mm: 21.3,
        walls_mm: &[
            ("5S", 1.65),
            ("5", 1.65),
            ("10S", 2.11),
            ("10", 2.11),
            ("STD", 2.77),
            ("40", 2.77),
            ("XS", 3.73),
            ("80", 3.73),
            ("160", 4.75),
            ("XXS", 7.47),
        ],
    },
    PipeSizeRow {
        dn: 20,
        nps: 0.75,
        od_mm: 26.7,
        walls_mm: &[
            ("5S", 1.65),
            ("5", 1.65),
            ("10S", 2.11),
            ("10", 2.11),
            ("STD", 2.87),
            ("40", 2.87),
            ("XS", 3.91),
            ("80", 3.91),
            ("160", 5.54),
            ("XXS", 7.82),
        ],
    },
    PipeSizeRow {
        dn: 25,
        nps: 1.0,
        od_mm: 33.4,
        walls_mm: &[
            ("5S", 1.65),
            ("5", 1.65),
            ("10S", 2.77),
            ("10", 2.77),
            ("30", 2.90),
            ("STD", 3.38),
            ("40", 3.38),
            ("XS", 4.55),
            ("80", 4.55),
            ("160", 6.35),
            ("XXS", 9.09),
        ],
    },
    PipeSizeRow {
        dn: 32,
        nps: 1.25,
        od_mm: 42.2,
        walls_mm: &[
            ("5S", 1.65),
            ("5", 1.65),
            ("10S", 2.77),
            ("10", 2.77),
            ("STD", 3.56),
            ("40", 3.56),
            ("XS", 4.85),
            ("80", 4.85),
            ("160", 6.35),
            ("XXS", 9.70),
        ],
    },
    PipeSizeRow {
        dn: 40,
        nps: 1.5,
        od_mm: 48.3,
        walls_mm: &[
            ("5S", 1.65),
            ("5", 1.65),
            ("10S", 2.77),
            ("10", 2.77),
            ("30", 3.18),
            ("STD", 3.68),
            ("40", 3.68),
            ("XS", 5.08),
            ("80", 5.08),
            ("160", 7.14),
            ("XXS", 10.16),
        ],
    },
    PipeSizeRow {
        dn: 50,
        nps: 2.0,
        od_mm: 60.3,
        walls_mm: &[
            ("5S", 1.65),
            ("5", 1.65),
            ("10S", 2.77),
            ("10", 2.77),
            ("30", 3.18),
            ("STD", 3.91),
            ("40", 3.91),
            ("XS", 5.54),
            ("80", 5.54),
            ("160", 8.71),
            ("XXS", 11.07),
        ],
    },
    PipeSizeRow {
        dn: 65,
        nps: 2.5,
        od_mm: 73.0,
        walls_mm: &[
            ("5S", 2.11),
            ("5", 2.11),
            ("10S", 3.05),
            ("10", 3.05),
            ("30", 4.78),
            ("STD", 5.16),
            ("40", 5.16),
            ("XS", 7.01),
            ("80", 7.01),
            ("160", 9.53),
            ("XXS", 14.02),
        ],
    },
    PipeSizeRow {
        dn: 80,
        nps: 3.0,
        od_mm: 88.9,
        walls_mm: &[
            ("5S", 2.11),
            ("5", 2.11),
            ("10S", 3.05),
            ("10", 3.05),
            ("30", 4.78),
            ("STD", 5.49),
            ("40", 5.49),
            ("XS", 7.62),
            ("80", 7.62),
            ("160", 11.10),
            ("XXS", 15.24),
        ],
    },
    PipeSizeRow {
        dn: 90,
        nps: 3.5,
        od_mm: 101.6,
        walls_mm: &[
            ("5S", 2.11),
            ("5", 2.11),
            ("10S", 3.05),
            ("10", 3.05),
            ("STD", 5.74),
            ("40", 5.74),
            ("XS", 8.08),
            ("80", 8.08),
            ("XXS", 16.15),
        ],
    },
    PipeSizeRow {
        dn: 100,
        nps: 4.0,
        od_mm: 114.3,
        walls_mm: &[
            ("5S", 2.11),
            ("5", 2.11),
            ("10S", 3.05),
            ("10", 3.05),
            ("30", 4.78),
            ("STD", 6.02),
            ("40", 6.02),
            ("60", 7.14),
            ("XS", 8.56),
            ("80", 8.56),
            ("120", 11.10),
            ("160", 13.49),
            ("XXS", 17.12),
        ],
    },
    PipeSizeRow {
        dn: 125,
        nps: 5.0,
        od_mm: 141.3,
        walls_mm: &[
            ("5S", 2.77),
            ("5", 2.77),
            ("10S", 3.40),
            ("10", 3.40),
            ("30", 5.56),
            ("STD", 6.55),
            ("40", 6.55),
            ("XS", 9.53),
            ("80", 9.53),
            ("120", 12.70),
            ("160", 15.88),
            ("XXS", 19.05),
        ],
    },
    PipeSizeRow {
        dn: 150,
        nps: 6.0,
        od_mm: 168.3,
        walls_mm: &[
            ("5S", 2.77),
            ("5", 2.77),
            ("10S", 3.40),
            ("10", 3.40),
            ("30", 6.35),
            ("STD", 7.11),
            ("40", 7.11),
            ("XS", 10.97),
            ("80", 10.97),
            ("120", 14.27),
            ("160", 18.24),
            ("XXS", 21.95),
        ],
    },
    PipeSizeRow {
        dn: 200,
        nps: 8.0,
        od_mm: 219.1,
        walls_mm: &[
            ("5S", 2.77),
            ("5", 2.77),
            ("10S", 3.76),
            ("10", 3.76),
            ("20", 6.35),
            ("30", 7.04),
            ("STD", 8.18),
            ("40", 8.18),
            ("60", 10.31),
            ("XS", 12.70),
            ("80", 12.70),
            ("100", 15.06),
            ("120", 18.24),
            ("140", 20.62),
            ("XXS", 22.23),
            ("160", 23.01),
        ],
    },
    PipeSizeRow {
        dn: 250,
        nps: 10.0,
        od_mm: 273.1,
        walls_mm: &[
            ("5S", 3.40),
            ("5", 3.40),
            ("10S", 4.19),
            ("10", 4.19),
            ("20", 6.35),
            ("30", 7.80),
            ("STD", 9.27),
            ("40", 9.27),
            ("60", 12.70),
            ("XS", 12.70),
            ("80", 15.06),
            ("100", 18.24),
            ("120", 21.41),
            ("140", 25.40),
            ("160", 28.58),
        ],
    },
    PipeSizeRow {
        dn: 300,
        nps: 12.0,
        od_mm: 323.9,
        walls_mm: &[
            ("5S", 3.96),
            ("5", 3.96),
            ("10S", 4.57),
            ("10", 4.57),
            ("20", 6.35),
            ("30", 8.38),
            ("STD", 9.53),
            ("40", 10.31),
            ("XS", 12.70),
            ("60", 14.27),
            ("80", 17.45),
            ("100", 21.41),
            ("120", 25.40),
            ("140", 28.58),
            ("160", 33.32),
        ],
    },
    PipeSizeRow {
        dn: 350,
        nps: 14.0,
        od_mm: 355.6,
        walls_mm: &[
            ("5S", 3.96),
            ("10S", 4.78),
            ("10", 6.35),
            ("20", 7.92),
            ("30", 9.53),
            ("STD", 9.53),
            ("40", 11.10),
            ("XS", 12.70),
            ("60", 15.06),
            ("80", 19.05),
            ("100", 23.80),
            ("120", 27.76),
            ("140", 31.75),
            ("160", 35.71),
        ],
    },
    PipeSizeRow {
        dn: 400,
        nps: 16.0,
        od_mm: 406.4,
        walls_mm: &[
            ("5S", 4.19),
            ("10S", 4.78),
            ("10", 6.35),
            ("20", 7.92),
            ("30", 9.53),
            ("STD", 9.53),
            ("40", 12.70),
            ("XS", 12.70),
            ("60", 16.66),
            ("80", 21.41),
            ("100", 26.19),
            ("120", 30.94),
            ("140", 36.50),
            ("160", 40.46),
        ],
    },
    PipeSizeRow {
        dn: 450,
        nps: 18.0,
        od_mm: 457.2,
        walls_mm: &[
            ("5S", 4.19),
            ("10S", 4.78),
            ("10", 6.35),
            ("20", 7.92),
            ("STD", 9.53),
            ("30", 11.10),
            ("XS", 12.70),
            ("40", 14.27),
            ("60", 19.05),
            ("80", 23.80),
            ("100", 29.36),
            ("120", 34.93),
            ("140", 39.67),
            ("160", 45.24),
        ],
    },
    PipeSizeRow {
        dn: 500,
        nps: 20.0,
        od_mm: 508.0,
        walls_mm: &[
            ("5S", 4.78),
            ("10S", 5.54),
            ("10", 6.35),
            ("20", 9.53),
            ("STD", 9.53),
            ("30", 12.70),
            ("XS", 12.70),
            ("40", 15.06),
            ("60", 20.62),
            ("80", 26.19),
            ("100", 32.51),
            ("120", 38.10),
            ("140", 44.45),
            ("160", 49.99),
        ],
    },
    PipeSizeRow {
        dn: 600,
        nps: 24.0,
        od_mm: 609.6,
        walls_mm: &[
            ("5S", 5.54),
            ("10S", 6.35),
            ("10", 6.35),
            ("20", 9.53),
            ("STD", 9.53),
            ("XS", 12.70),
            ("30", 14.27),
            ("40", 17.45),
            ("60", 24.59),
            ("80", 30.94),
            ("100", 38.89),
            ("120", 46.02),
            ("140", 52.37),
            ("160", 59.51),
        ],
    },
    PipeSizeRow {
        dn: 750,
        nps: 30.0,
        od_mm: 762.0,
        walls_mm: &[
            ("5S", 6.35),
            ("10S", 7.92),
            ("10", 7.92),
            ("STD", 9.53),
            ("20", 12.70),
            ("XS", 12.70),
            ("30", 15.88),
        ],
    },
    PipeSizeRow {
        dn: 900,
        nps: 36.0,
        od_mm: 914.4,
        walls_mm: &[
            ("10", 7.92),
            ("STD", 9.53),
            ("XS", 12.70),
            ("30", 15.88),
            ("40", 19.05),
        ],
    },
];

pub const STANDARD_DNS: &[u32] = &[
    15, 20, 25, 32, 40, 50, 65, 80, 90, 100, 125, 150, 200, 250, 300, 350, 400, 450, 500, 600,
    750, 900,
];

fn canonical_schedule(schedule: &str) -> Option<&'static str> {
    let trimmed = schedule.trim().to_ascii_uppercase();
    let s = trimmed
        .strip_prefix("SCHEDULE")
        .or_else(|| trimmed.strip_prefix("SCH."))
        .or_else(|| trimmed.strip_prefix("SCH"))
        .unwrap_or(&trimmed)
        .trim();
    match s {
        "5S" => Some("5S"),
        "5" => Some("5"),
        "10S" => Some("10S"),
        "10" => Some("10"),
        "20" => Some("20"),
        "30" => Some("30"),
        "STD" | "40S" | "40S/STD" | "STD/40S" | "S" => Some("STD"),
        "40" => Some("40"),
        "60" => Some("60"),
        "XS" | "XH" | "80S" | "80S/XS" | "80S/XH" | "XS/80S" => Some("XS"),
        "80" => Some("80"),
        "100" => Some("100"),
        "120" => Some("120"),
        "140" => Some("140"),
        "160" => Some("160"),
        "XXS" | "XXH" | "DBL/XXH" | "XX" => Some("XXS"),
        _ => None,
    }
}

/// Converts an imperial NPS size (inches) to its ISO 6708 metric DN designation.
pub fn dn_from_nps(nps: f64) -> Option<u32> {
    if !nps.is_finite() || nps <= 0.0 {
        return None;
    }
    PIPE_SCHEDULE_TABLE
        .iter()
        .find(|row| (row.nps - nps).abs() < 1e-3)
        .map(|row| row.dn)
}

/// Converts an ISO 6708 metric DN designation to its imperial NPS size (inches).
/// ASME B16.9-2012 Table 1, 90° long-radius elbow centre-to-end A (mm), by NPS.
const B16_9_LONG_RADIUS_MM: &[(f64, f64)] = &[
    (0.5, 38.0), (0.75, 38.0), (1.0, 38.0), (1.25, 48.0), (1.5, 57.0),
    (2.0, 76.0), (2.5, 95.0), (3.0, 114.0), (3.5, 133.0), (4.0, 152.0),
    (5.0, 190.0), (6.0, 229.0), (8.0, 305.0), (10.0, 381.0), (12.0, 457.0),
    (14.0, 533.0), (16.0, 610.0), (18.0, 686.0), (20.0, 762.0), (22.0, 838.0),
    (24.0, 914.0), (26.0, 991.0), (28.0, 1067.0), (30.0, 1143.0), (32.0, 1219.0),
    (34.0, 1295.0), (36.0, 1372.0), (38.0, 1448.0), (40.0, 1524.0), (42.0, 1600.0),
    (44.0, 1676.0), (46.0, 1753.0), (48.0, 1829.0),
];

fn b16_9_long_radius_mm(nps: f64) -> Option<f64> {
    B16_9_LONG_RADIUS_MM
        .iter()
        .find(|(n, _)| (n - nps).abs() < 1e-3)
        .map(|&(_, a)| a)
}

pub fn nps_from_dn(dn: u32) -> Option<f64> {
    PIPE_SCHEDULE_TABLE
        .iter()
        .find(|row| row.dn == dn)
        .map(|row| row.nps)
}

/// Lists the canonical schedules defined for a given DN in increasing wall-thickness order.
pub fn available_schedules(dn: u32) -> Vec<&'static str> {
    PIPE_SCHEDULE_TABLE
        .iter()
        .find(|row| row.dn == dn)
        .map(|row| row.walls_mm.iter().map(|&(s, _)| s).collect())
        .unwrap_or_default()
}

/// Looks up ASME B36.10M / B36.19M pipe dimensions by metric DN and schedule name.
///
/// Accepts standard schedule designations such as `"5S"`, `"10"`, `"10S"`, `"20"`, `"30"`,
/// `"40"`, `"40S"`, `"STD"`, `"40S/STD"`, `"60"`, `"80"`, `"80S"`, `"XS"`, `"XH"`, `"80S/XH"`,
/// `"100"`, `"120"`, `"140"`, `"160"`, `"XXS"`, `"XXH"`, `"DBL/XXH"`, with optional `"Sch "` prefix.
pub fn lookup_pipe(dn: u32, schedule: &str) -> Option<PipeDimensions> {
    let row = PIPE_SCHEDULE_TABLE.iter().find(|r| r.dn == dn)?;
    let canon = canonical_schedule(schedule)?;
    let wall_mm = row.walls_mm.iter().find(|&&(s, _)| s == canon)?.1;
    PipeDimensions::from_od_wall(dn, row.od_mm / 1000.0, wall_mm / 1000.0, STEEL_DENSITY_KG_M3)
}

/// Looks up ASME B36.10M / B36.19M pipe dimensions by imperial NPS size (inches) and schedule.
pub fn lookup_pipe_by_nps(nps: f64, schedule: &str) -> Option<PipeDimensions> {
    let dn = dn_from_nps(nps)?;
    lookup_pipe(dn, schedule)
}

// ============================================================================
// ASME B16.5 Flanges & ASME B16.10 / ISA-75.08.01 Valves Catalog
// ============================================================================

/// Standard DN sizes tabulated in the ASME B16.5 / B16.10 flange & valve catalog.
pub const COMPONENT_CATALOG_DNS: &[u32] =
    &[50, 80, 100, 150, 200, 250, 300, 350, 400, 450, 500, 600];

/// Standard ASME pressure classes tabulated in the flange & valve catalog.
pub const CATALOG_PRESSURE_CLASSES: &[u16] = &[150, 300, 600];

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FlangeType {
    WeldNeck,
    SlipOn,
    Blind,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlangeCatalogEntry {
    pub flange_type: FlangeType,
    pub pressure_class: u16,
    pub dn: u32,
    /// Mass of a single flange, kg (ASME B16.5).
    pub mass_kg: f64,
    /// Length through hub Y of a single flange, m (without raised face; `None` for Blind).
    pub hub_length_m: Option<f64>,
}

impl FlangeCatalogEntry {
    /// Combined mass of a mated flange pair (two flanges), kg.
    pub fn pair_mass_kg(&self) -> f64 {
        2.0 * self.mass_kg
    }

    /// Rigid length of a mated flange pair (`2 * Y`), m, omitting raised faces and gasket.
    pub fn pair_length_m(&self) -> Option<f64> {
        self.hub_length_m.map(|y| 2.0 * y)
    }
}

/// ASME B16.5 single-flange weights (kg) indexed by `COMPONENT_CATALOG_DNS`.
const FLANGE_WN_150_KG: [f64; 12] = [2.7, 5.2, 7.4, 11.7, 18.9, 24.3, 39.6, 51.3, 63.0, 74.3, 88.7, 120.6];
const FLANGE_SO_150_KG: [f64; 12] = [2.3, 4.1, 5.9, 8.6, 13.5, 19.4, 28.8, 40.5, 47.7, 58.5, 74.3, 99.0];
const FLANGE_BL_150_KG: [f64; 12] = [2.3, 4.1, 7.7, 12.2, 21.2, 31.5, 55.4, 63.0, 81.0, 99.0, 128.3, 193.5];

const FLANGE_WN_300_KG: [f64; 12] = [4.1, 8.1, 11.9, 20.3, 31.1, 45.0, 63.9, 92.7, 112.5, 144.0, 180.0, 261.0];
const FLANGE_SO_300_KG: [f64; 12] = [3.2, 5.9, 10.6, 17.6, 26.1, 36.5, 51.8, 74.3, 94.5, 113.9, 141.8, 220.5];
const FLANGE_BL_300_KG: [f64; 12] = [3.6, 7.2, 12.6, 22.5, 36.5, 55.8, 83.3, 112.5, 141.8, 186.3, 231.8, 360.0];

const FLANGE_WN_600_KG: [f64; 12] = [5.4, 10.4, 18.9, 36.5, 54.0, 85.5, 101.7, 156.2, 216.5, 249.8, 310.5, 439.7];
const FLANGE_SO_600_KG: [f64; 12] = [4.1, 7.2, 16.7, 36.0, 51.8, 79.7, 96.8, 116.6, 164.7, 214.2, 275.4, 394.2];
const FLANGE_BL_600_KG: [f64; 12] = [4.5, 9.0, 18.5, 38.7, 63.0, 103.0, 132.8, 170.1, 237.2, 299.3, 384.8, 562.5];

/// ASME B16.5 flange length through hub Y (mm, excluding raised face) indexed by `COMPONENT_CATALOG_DNS`.
const FLANGE_WN_150_Y_MM: [f64; 12] = [62.0, 68.0, 75.0, 87.0, 100.0, 100.0, 113.0, 125.0, 125.0, 138.0, 143.0, 151.0];
const FLANGE_WN_300_Y_MM: [f64; 12] = [68.0, 78.0, 84.0, 97.0, 110.0, 116.0, 129.0, 141.0, 144.0, 157.0, 160.0, 167.0];
const FLANGE_WN_600_Y_MM: [f64; 12] = [73.0, 83.0, 102.0, 117.0, 133.0, 152.0, 156.0, 165.0, 178.0, 184.0, 190.0, 203.0];

const FLANGE_SO_150_Y_MM: [f64; 12] = [24.0, 29.0, 32.0, 38.0, 43.0, 48.0, 54.0, 56.0, 62.0, 67.0, 71.0, 81.0];
const FLANGE_SO_300_Y_MM: [f64; 12] = [32.0, 41.0, 46.0, 51.0, 60.0, 65.0, 71.0, 75.0, 81.0, 87.0, 94.0, 105.0];
const FLANGE_SO_600_Y_MM: [f64; 12] = [37.0, 46.0, 54.0, 67.0, 76.0, 86.0, 92.0, 94.0, 106.0, 117.0, 127.0, 140.0];

fn component_dn_index(dn: u32) -> Option<usize> {
    COMPONENT_CATALOG_DNS.iter().position(|&d| d == dn)
}

/// Looks up an ASME B16.5 flange's mass (kg) and hub length Y (m) by type, pressure class
/// (`150`, `300`, or `600`), and metric DN (`50..=600`).
pub fn lookup_flange(
    flange_type: FlangeType,
    pressure_class: u16,
    dn: u32,
) -> Option<FlangeCatalogEntry> {
    let idx = component_dn_index(dn)?;
    let (mass_kg, hub_mm) = match (flange_type, pressure_class) {
        (FlangeType::WeldNeck, 150) => (FLANGE_WN_150_KG[idx], Some(FLANGE_WN_150_Y_MM[idx])),
        (FlangeType::WeldNeck, 300) => (FLANGE_WN_300_KG[idx], Some(FLANGE_WN_300_Y_MM[idx])),
        (FlangeType::WeldNeck, 600) => (FLANGE_WN_600_KG[idx], Some(FLANGE_WN_600_Y_MM[idx])),
        (FlangeType::SlipOn, 150) => (FLANGE_SO_150_KG[idx], Some(FLANGE_SO_150_Y_MM[idx])),
        (FlangeType::SlipOn, 300) => (FLANGE_SO_300_KG[idx], Some(FLANGE_SO_300_Y_MM[idx])),
        (FlangeType::SlipOn, 600) => (FLANGE_SO_600_KG[idx], Some(FLANGE_SO_600_Y_MM[idx])),
        (FlangeType::Blind, 150) => (FLANGE_BL_150_KG[idx], None),
        (FlangeType::Blind, 300) => (FLANGE_BL_300_KG[idx], None),
        (FlangeType::Blind, 600) => (FLANGE_BL_600_KG[idx], None),
        _ => return None,
    };
    Some(FlangeCatalogEntry {
        flange_type,
        pressure_class,
        dn,
        mass_kg,
        hub_length_m: hub_mm.map(|mm| mm / 1000.0),
    })
}

/// Convenience helper for ASME B16.5 weld-neck flanges.
pub fn lookup_weld_neck_flange(pressure_class: u16, dn: u32) -> Option<FlangeCatalogEntry> {
    lookup_flange(FlangeType::WeldNeck, pressure_class, dn)
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ValveType {
    Gate,
    Globe,
    Ball,
    Check,
    Control,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ValveCatalogEntry {
    pub valve_type: ValveType,
    pub pressure_class: u16,
    pub dn: u32,
    /// Pattern designation (e.g. `"solid wedge"`, `"long"`, `"short"`, `""`).
    pub pattern: &'static str,
    /// Face-to-face length per ASME B16.10 (or ANSI/ISA-75.08.01 for control valves), m.
    pub length_m: f64,
    /// Tabulated cast-steel valve mass, kg (`None` when not listed in the source catalog).
    pub mass_kg: Option<f64>,
}

/// ASME B16.10 face-to-face lengths (mm) indexed by `COMPONENT_CATALOG_DNS`.
const VALVE_GATE_150_MM: [f64; 12] = [178.0, 203.0, 229.0, 267.0, 292.0, 330.0, 356.0, 381.0, 406.0, 432.0, 457.0, 508.0];
const VALVE_GATE_300_MM: [f64; 12] = [216.0, 282.0, 305.0, 403.0, 419.0, 457.0, 502.0, 762.0, 838.0, 914.0, 991.0, 1143.0];
const VALVE_GATE_600_MM: [f64; 12] = [292.0, 356.0, 432.0, 559.0, 660.0, 787.0, 838.0, 889.0, 991.0, 1092.0, 1194.0, 1397.0];

const VALVE_GLOBE_150_MM: [Option<f64>; 12] = [
    Some(203.0), Some(241.0), Some(292.0), Some(406.0), Some(495.0), Some(622.0), Some(698.0),
    Some(787.0), Some(914.0), None, None, None,
];
const VALVE_GLOBE_300_MM: [Option<f64>; 12] = [
    Some(267.0), Some(318.0), Some(356.0), Some(444.0), Some(559.0), Some(622.0), Some(711.0),
    None, None, None, None, None,
];
const VALVE_GLOBE_600_MM: [Option<f64>; 12] = [
    Some(292.0), Some(356.0), Some(432.0), Some(559.0), Some(660.0), Some(787.0), Some(838.0),
    None, None, None, None, None,
];

const VALVE_CHECK_150_MM: [f64; 12] = [203.0, 241.0, 292.0, 356.0, 495.0, 622.0, 698.0, 787.0, 864.0, 978.0, 978.0, 1295.0];
const VALVE_CHECK_300_MM: [f64; 12] = [267.0, 318.0, 356.0, 444.0, 533.0, 622.0, 711.0, 838.0, 864.0, 978.0, 1016.0, 1346.0];
const VALVE_CHECK_600_MM: [f64; 12] = [292.0, 356.0, 432.0, 559.0, 660.0, 787.0, 838.0, 889.0, 991.0, 1092.0, 1194.0, 1397.0];

const VALVE_BALL_LONG_150_MM: [f64; 12] = [178.0, 203.0, 229.0, 394.0, 457.0, 533.0, 610.0, 686.0, 762.0, 864.0, 914.0, 1067.0];
const VALVE_BALL_SHORT_150_MM: [Option<f64>; 12] = [
    Some(178.0), Some(203.0), Some(229.0), Some(267.0), Some(292.0), Some(330.0), Some(356.0),
    Some(381.0), Some(406.0), None, None, None,
];
const VALVE_BALL_LONG_300_MM: [f64; 12] = [216.0, 282.0, 305.0, 403.0, 502.0, 568.0, 648.0, 762.0, 838.0, 914.0, 991.0, 1143.0];
const VALVE_BALL_SHORT_300_MM: [f64; 12] = [216.0, 282.0, 305.0, 403.0, 419.0, 457.0, 502.0, 572.0, 610.0, 660.0, 711.0, 813.0];
const VALVE_BALL_LONG_600_MM: [f64; 12] = [292.0, 356.0, 432.0, 559.0, 660.0, 787.0, 838.0, 889.0, 991.0, 1092.0, 1194.0, 1397.0];

/// ANSI/ISA-75.08.01 flanged globe-style control valve face-to-face lengths (mm).
const VALVE_CONTROL_150_MM: [Option<f64>; 12] = [
    Some(254.0), Some(298.0), Some(352.0), Some(451.0), Some(543.0), Some(673.0), Some(737.0),
    Some(889.0), Some(1016.0), None, None, None,
];
const VALVE_CONTROL_300_MM: [Option<f64>; 12] = [
    Some(267.0), Some(318.0), Some(368.0), Some(473.0), Some(568.0), Some(708.0), Some(775.0),
    Some(927.0), Some(1057.0), None, None, None,
];
const VALVE_CONTROL_600_MM: [Option<f64>; 12] = [
    Some(286.0), Some(337.0), Some(394.0), Some(508.0), Some(610.0), Some(752.0), Some(819.0),
    Some(972.0), Some(1108.0), None, None, None,
];

/// Cast steel valve weights (kg) from Williams Valve catalog, indexed by `COMPONENT_CATALOG_DNS`.
const VALVE_GATE_150_KG: [f64; 12] = [14.0, 21.0, 32.0, 60.0, 103.0, 140.0, 250.0, 320.0, 426.0, 506.0, 624.0, 1016.0];
const VALVE_GATE_300_KG: [f64; 12] = [20.0, 36.0, 58.0, 107.0, 173.0, 258.0, 440.0, 546.4, 802.0, 1216.0, 1535.0, 2281.0];
const VALVE_GATE_600_KG: [f64; 12] = [28.0, 54.0, 110.0, 216.0, 332.0, 557.0, 761.0, 1000.0, 1348.0, 1650.0, 2400.0, 2950.0];

const VALVE_CHECK_150_KG: [f64; 12] = [11.5, 22.0, 48.0, 60.0, 114.0, 166.0, 216.0, 282.0, 430.0, 482.0, 595.0, 984.0];
const VALVE_CHECK_300_KG: [f64; 12] = [15.0, 33.0, 52.0, 107.0, 171.0, 239.0, 372.0, 515.0, 667.0, 790.0, 1014.0, 1350.0];
const VALVE_CHECK_600_KG: [f64; 12] = [30.0, 55.0, 88.0, 183.0, 367.0, 547.0, 766.0, 885.0, 1220.0, 1620.0, 2080.0, 3100.0];

/// Looks up a standard valve's face-to-face length (m) and tabulated cast-steel mass (kg).
///
/// `pattern` may be `None` to select the default pattern (e.g. `"long"` for ball valves,
/// `"solid wedge"` for gate valves), or `Some("short")` / `Some("long")` for ball valves.
pub fn lookup_valve(
    valve_type: ValveType,
    pressure_class: u16,
    dn: u32,
    pattern: Option<&str>,
) -> Option<ValveCatalogEntry> {
    let idx = component_dn_index(dn)?;
    let pat_norm = pattern.map(|p| p.trim().to_ascii_lowercase());

    let (pat_str, mm, mass_kg) = match (valve_type, pressure_class) {
        (ValveType::Gate, 150) => {
            if let Some(ref p) = pat_norm {
                if !p.is_empty() && p != "solid wedge" {
                    return None;
                }
            }
            ("solid wedge", VALVE_GATE_150_MM[idx], Some(VALVE_GATE_150_KG[idx]))
        }
        (ValveType::Gate, 300) => {
            if let Some(ref p) = pat_norm {
                if !p.is_empty() && p != "solid wedge" {
                    return None;
                }
            }
            ("solid wedge", VALVE_GATE_300_MM[idx], Some(VALVE_GATE_300_KG[idx]))
        }
        (ValveType::Gate, 600) => {
            if let Some(ref p) = pat_norm {
                if !p.is_empty() && p != "solid wedge" {
                    return None;
                }
            }
            ("solid wedge", VALVE_GATE_600_MM[idx], Some(VALVE_GATE_600_KG[idx]))
        }
        (ValveType::Globe, 150) => ("", VALVE_GLOBE_150_MM[idx]?, None),
        (ValveType::Globe, 300) => ("", VALVE_GLOBE_300_MM[idx]?, None),
        (ValveType::Globe, 600) => ("", VALVE_GLOBE_600_MM[idx]?, None),
        (ValveType::Check, 150) => ("", VALVE_CHECK_150_MM[idx], Some(VALVE_CHECK_150_KG[idx])),
        (ValveType::Check, 300) => ("", VALVE_CHECK_300_MM[idx], Some(VALVE_CHECK_300_KG[idx])),
        (ValveType::Check, 600) => ("long", VALVE_CHECK_600_MM[idx], Some(VALVE_CHECK_600_KG[idx])),
        (ValveType::Ball, 150) => match pat_norm.as_deref() {
            None | Some("") | Some("long") => ("long", VALVE_BALL_LONG_150_MM[idx], None),
            Some("short") => ("short", VALVE_BALL_SHORT_150_MM[idx]?, None),
            _ => return None,
        },
        (ValveType::Ball, 300) => match pat_norm.as_deref() {
            None | Some("") | Some("long") => ("long", VALVE_BALL_LONG_300_MM[idx], None),
            Some("short") => ("short", VALVE_BALL_SHORT_300_MM[idx], None),
            _ => return None,
        },
        (ValveType::Ball, 600) => match pat_norm.as_deref() {
            None | Some("") | Some("long") => ("long", VALVE_BALL_LONG_600_MM[idx], None),
            _ => return None,
        },
        (ValveType::Control, 150) => ("isa-75.08.01", VALVE_CONTROL_150_MM[idx]?, None),
        (ValveType::Control, 300) => ("isa-75.08.01", VALVE_CONTROL_300_MM[idx]?, None),
        (ValveType::Control, 600) => ("isa-75.08.01", VALVE_CONTROL_600_MM[idx]?, None),
        _ => return None,
    };

    Some(ValveCatalogEntry {
        valve_type,
        pressure_class,
        dn,
        pattern: pat_str,
        length_m: mm / 1000.0,
        mass_kg,
    })
}

/// Returns the catalog valve mass (kg) when tabulated (gate, check), or a preliminary
/// engineering mass estimate scaled from the same-class gate valve for globe, ball, and
/// actuated control valves.
pub fn estimate_valve_mass_kg(
    valve_type: ValveType,
    pressure_class: u16,
    dn: u32,
) -> Option<f64> {
    if let Some(entry) = lookup_valve(valve_type, pressure_class, dn, None) {
        if let Some(kg) = entry.mass_kg {
            return Some(kg);
        }
    }
    let gate = lookup_valve(ValveType::Gate, pressure_class, dn, None)?;
    let gate_kg = gate.mass_kg?;
    let factor = match valve_type {
        ValveType::Gate | ValveType::Check => 1.0,
        ValveType::Globe => 1.15,
        ValveType::Ball => 0.85,
        ValveType::Control => 1.60,
    };
    Some(gate_kg * factor)
}

// ============================================================================
// Standard Pipe Insulation Materials & Mass Helper
// ============================================================================

/// Default bulk insulation multiplier on valves and flange pairs relative to bare pipe.
pub const DEFAULT_INSULATION_FACTOR: f64 = 1.75;

/// Typical calcium silicate pipe insulation density (ASTM C533 Type I), kg/m³.
pub const INSULATION_DENSITY_CALCIUM_SILICATE_KG_M3: f64 = 240.0;
/// Typical mineral / rock wool pipe insulation density (ASTM C547), kg/m³.
pub const INSULATION_DENSITY_MINERAL_WOOL_KG_M3: f64 = 130.0;
/// Typical cellular glass pipe insulation density (ASTM C552), kg/m³.
pub const INSULATION_DENSITY_CELLULAR_GLASS_KG_M3: f64 = 120.0;
/// Typical expanded perlite pipe insulation density (ASTM C610), kg/m³.
pub const INSULATION_DENSITY_PERLITE_KG_M3: f64 = 210.0;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum InsulationMaterial {
    CalciumSilicate,
    MineralWool,
    CellularGlass,
    Perlite,
}

impl InsulationMaterial {
    /// Typical dry density of the insulation material, kg/m³.
    pub fn density_kg_m3(self) -> f64 {
        match self {
            Self::CalciumSilicate => INSULATION_DENSITY_CALCIUM_SILICATE_KG_M3,
            Self::MineralWool => INSULATION_DENSITY_MINERAL_WOOL_KG_M3,
            Self::CellularGlass => INSULATION_DENSITY_CELLULAR_GLASS_KG_M3,
            Self::Perlite => INSULATION_DENSITY_PERLITE_KG_M3,
        }
    }
}

/// Computes annular pipe insulation mass per unit length, kg/m:
/// `m = (π / 4) * ((OD + 2 t_ins)^2 - OD^2) * ρ_ins`.
///
/// Returns `0.0` if any input is non-positive or non-finite.
pub fn insulation_mass_per_m(od_m: f64, thickness_m: f64, density_kg_m3: f64) -> f64 {
    if !(od_m.is_finite()
        && thickness_m.is_finite()
        && density_kg_m3.is_finite()
        && od_m > 0.0
        && thickness_m > 0.0
        && density_kg_m3 > 0.0)
    {
        return 0.0;
    }
    let od_ins = od_m + 2.0 * thickness_m;
    0.25 * PI * (od_ins * od_ins - od_m * od_m) * density_kg_m3
}

// ============================================================================
// ASME B31.3-2022 Materials Database (Tables A-1M, C-1M, C-6M, 304.1.1)
// ============================================================================

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MaterialGrade {
    A106GrB,
    A53GrB,
    A312Tp304,
    A312Tp316,
    Custom,
    A106GrC,
    A333Gr6,
    A335P11,
    A335P22,
    A335P5,
    A335P9,
    A335P91,
    A312Tp304L,
    A312Tp316L,
    A312Tp321,
    A312Tp347,
    Api5LGrB,
    Api5LX52,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ExpansionGroup {
    Carbon,
    Cr5,
    Cr9,
    Austenitic,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ModulusGroup {
    Carbon,
    CarbonHigh,
    Cr2,
    Cr3,
    Cr9,
    Austenitic,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AlloyFamily {
    Ferritic,
    Austenitic,
}

/// Table C-1M temperatures (°C) and linear expansion from 20 °C (row B, mm/m).
const EXPANSION_T: &[f64] = &[
    -200.0, -100.0, -50.0, 20.0, 50.0, 75.0, 100.0, 125.0, 150.0, 175.0, 200.0, 225.0, 250.0,
    275.0, 300.0, 325.0, 350.0, 375.0, 400.0, 425.0, 450.0, 475.0, 500.0, 525.0, 550.0, 575.0,
    600.0, 625.0, 650.0, 675.0, 700.0, 725.0, 750.0, 775.0, 800.0,
];
const EXP_CARBON: &[f64] = &[
    -2.2, -1.3, -0.8, 0.0, 0.4, 0.7, 1.0, 1.3, 1.6, 2.0, 2.3, 2.6, 3.0, 3.4, 3.7,
    4.1, 4.5, 4.9, 5.3, 5.7, 6.1, 6.5, 6.9, 7.3, 7.7, 8.2, 8.6, 9.0, 9.4, 9.9,
    10.3, 10.7, 11.1, 11.6, 12.0,
];
const EXP_CR5: &[f64] = &[
    -2.2, -1.3, -0.8, 0.0, 0.4, 0.7, 1.0, 1.3, 1.6, 1.9, 2.3, 2.6, 2.9, 3.3, 3.6,
    3.9, 4.3, 4.6, 5.0, 5.3, 5.7, 6.1, 6.4, 6.8, 7.2, 7.5, 7.9, 8.3, 8.7, 9.0,
    9.4, 9.8, 10.2, 10.6, 11.0,
];
const EXP_CR9: &[f64] = &[
    -2.0, -1.2, -0.7, 0.0, 0.3, 0.6, 0.9, 1.2, 1.4, 1.7, 2.0, 2.3, 2.6, 3.0, 3.3,
    3.6, 3.9, 4.2, 4.6, 4.9, 5.2, 5.6, 5.9, 6.3, 6.6, 7.0, 7.3, 7.7, 8.1, 8.5,
    8.9, 9.3, 9.7, 10.1, 10.6,
];
const EXP_AUSTENITIC: &[f64] = &[
    -3.0, -1.7, -1.0, 0.0, 0.5, 0.9, 1.3, 1.7, 2.2, 2.6, 3.1, 3.5, 4.0, 4.5, 4.9,
    5.4, 5.9, 6.4, 6.9, 7.4, 7.9, 8.3, 8.9, 9.4, 9.9, 10.4, 10.9, 11.4, 12.0, 12.5,
    13.1, 13.6, 14.1, 14.7, 15.2,
];

/// Table C-6M modulus of elasticity temperatures (°C) and values (GPa).
const MODULUS_T_FULL: &[f64] = &[
    -255.0, -200.0, -125.0, -75.0, 25.0, 100.0, 150.0, 200.0, 250.0, 300.0, 350.0, 400.0, 450.0,
    500.0, 550.0, 600.0, 650.0, 700.0, 750.0, 800.0,
];
const MOD_CARBON_GPA: &[f64] = &[
    220.0, 216.0, 212.0, 209.0, 202.0, 198.0, 195.0, 192.0, 189.0, 185.0, 179.0, 171.0, 162.0,
    151.0, 137.0, 122.0, 107.0,
];
const MOD_CARBON_HIGH_GPA: &[f64] = &[
    218.0, 215.0, 211.0, 207.0, 201.0, 197.0, 194.0, 191.0, 188.0, 183.0, 178.0, 170.0, 161.0,
    149.0, 136.0, 121.0, 106.0,
];
const MOD_CR2_GPA: &[f64] = &[
    221.0, 218.0, 213.0, 210.0, 204.0, 200.0, 197.0, 193.0, 190.0, 186.0, 183.0, 179.0, 174.0,
    169.0, 164.0, 157.0, 150.0, 142.0,
];
const MOD_CR3_GPA: &[f64] = &[
    228.0, 225.0, 220.0, 217.0, 210.0, 206.0, 202.0, 199.0, 196.0, 192.0, 188.0, 184.0, 180.0,
    175.0, 169.0, 162.0, 155.0, 146.0,
];
const MOD_CR9_GPA: &[f64] = &[
    230.0, 228.0, 223.0, 220.0, 213.0, 208.0, 205.0, 201.0, 198.0, 195.0, 191.0, 187.0, 183.0,
    179.0, 174.0, 168.0, 161.0, 153.0,
];
const MOD_AUSTENITIC_GPA: &[f64] = &[
    212.0, 209.0, 204.0, 201.0, 195.0, 189.0, 186.0, 183.0, 179.0, 176.0, 172.0, 169.0, 165.0,
    160.0, 156.0, 151.0, 146.0, 140.0, 134.0, 127.0,
];

/// Table A-1M basic allowable stress temperature grids (°C) and allowables (MPa).
/// Top of the ambient column of ASME B31.3-2022 Table A-1M, "Min. Temp. to 40" °C.
const TABLE_A_1M_AMBIENT_MAX_C: f64 = 40.0;

const CARBON_T: &[f64] = &[
    40.0, 65.0, 100.0, 150.0, 200.0, 250.0, 300.0, 325.0, 350.0, 375.0, 400.0, 425.0, 450.0, 475.0,
    500.0, 525.0, 550.0, 575.0, 600.0,
];
const CARBON_60KSI_MPA: &[f64] = &[
    138.0, 138.0, 138.0, 138.0, 138.0, 132.0, 126.0, 122.0, 118.0, 113.0, 95.1, 79.5, 62.6, 45.0,
    31.7, 21.4, 14.2, 9.40, 6.89,
];
const A106C_MPA: &[f64] = &[
    161.0, 161.0, 161.0, 161.0, 158.0, 151.0, 144.0, 139.0, 135.0, 122.0, 101.0, 83.8, 82.7,
];
/// API 5L L360 (X52) PSL 1, Table A-1M line 57 of the carbon steel pipe: tabulated to the
/// 300 °C column, maximum temperature 260 °C.
const API5LX52_MPA: &[f64] = &[153.0, 153.0, 153.0, 153.0, 153.0, 153.0, 153.0];

/// Table 323.2.2A: nominal thickness (mm) and lowest exemption temperature (°C) of curves A
/// and B of Figure 323.2.2A, for the letter entries of the Min. Temp. column of Table A-1M.
const CURVE_T_MM: &[f64] = &[
    6.4, 7.9, 9.5, 10.0, 11.1, 12.7, 14.3, 15.9, 17.5, 19.1, 20.6, 22.2, 23.8, 25.4, 27.0, 28.6,
    30.2, 31.8, 33.3, 34.9, 36.5, 38.1, 39.7, 41.3, 42.9, 44.5, 46.0, 47.6, 49.2, 50.8, 52.4, 54.0,
    55.6, 57.2, 58.7, 60.3, 61.9, 63.5, 65.1, 66.7, 68.3, 69.9, 71.4, 73.0, 74.6, 76.2,
];
const CURVE_A_C: &[f64] = &[
    -8.0, -8.0, -8.0, -8.0, -4.0, 0.0, 3.0, 6.0, 9.0, 12.0, 14.0, 16.0, 18.0, 20.0, 22.0, 24.0,
    25.0, 27.0, 28.0, 29.0, 30.0, 31.0, 32.0, 33.0, 34.0, 34.0, 36.0, 36.0, 37.0, 37.0, 38.0, 38.0,
    39.0, 39.0, 39.0, 40.0, 41.0, 41.0, 41.0, 42.0, 42.0, 42.0, 42.0, 43.0, 43.0, 43.0,
];
const CURVE_B_C: &[f64] = &[
    -29.0, -29.0, -29.0, -29.0, -29.0, -29.0, -22.0, -17.0, -13.0, -9.0, -7.0, -4.0, -2.0, 1.0,
    2.0, 4.0, 6.0, 7.0, 8.0, 9.0, 9.0, 11.0, 12.0, 13.0, 14.0, 14.0, 15.0, 16.0, 17.0, 17.0, 18.0,
    18.0, 19.0, 19.0, 20.0, 21.0, 21.0, 22.0, 22.0, 23.0, 23.0, 23.0, 24.0, 24.0, 25.0, 25.0,
];

/// Entry of the Min. Temp. column of Table A-1M.
#[derive(Debug, Clone, Copy, PartialEq)]
enum MinTemp {
    /// A temperature, °C.
    Fixed(f64),
    /// Curve A of Figure 323.2.2A.
    CurveA,
    /// Curve B of Figure 323.2.2A.
    CurveB,
}

impl MinTemp {
    /// Minimum temperature (°C) at a nominal thickness. The curves are interpolated linearly
    /// in Table 323.2.2A and held flat outside it (below 6.4 mm and above 76.2 mm, where the
    /// table gives no value).
    fn at(self, nominal_wall_m: f64) -> f64 {
        match self {
            MinTemp::Fixed(t) => t,
            MinTemp::CurveA => interp(CURVE_T_MM, CURVE_A_C, nominal_wall_m * 1000.0),
            MinTemp::CurveB => interp(CURVE_T_MM, CURVE_B_C, nominal_wall_m * 1000.0),
        }
    }
}

const ALLOY_T: &[f64] = &[
    40.0, 65.0, 100.0, 125.0, 150.0, 175.0, 200.0, 225.0, 250.0, 275.0, 300.0, 325.0, 350.0, 375.0,
    400.0, 425.0, 450.0, 475.0, 500.0, 525.0, 550.0, 575.0, 600.0, 625.0, 650.0,
];
const A335_P11_MPA: &[f64] = &[
    138.0, 131.0, 126.0, 124.0, 121.0, 119.0, 116.0, 115.0, 113.0, 111.0, 109.0, 107.0, 106.0,
    104.0, 102.0, 99.6, 97.2, 94.5, 73.7, 52.0, 36.3, 25.2, 17.6, 12.3, 8.27,
];
const A335_P22_MPA: &[f64] = &[
    138.0, 132.0, 128.0, 126.0, 125.0, 124.0, 124.0, 124.0, 124.0, 124.0, 124.0, 124.0, 124.0,
    124.0, 123.0, 122.0, 121.0, 99.6, 80.9, 63.3, 47.5, 34.2, 23.5, 15.3, 9.65,
];
const A335_P5_MPA: &[f64] = &[
    138.0, 129.0, 124.0, 122.0, 120.0, 119.0, 119.0, 118.0, 118.0, 117.0, 117.0, 116.0, 114.0,
    112.0, 110.0, 106.0, 103.0, 80.6, 61.7, 46.4, 34.7, 25.5, 17.8, 11.4, 6.89,
];
const A335_P9_MPA: &[f64] = &[
    138.0, 129.0, 124.0, 122.0, 120.0, 119.0, 119.0, 118.0, 118.0, 117.0, 117.0, 116.0, 114.0,
    112.0, 110.0, 106.0, 103.0, 98.3, 83.2, 60.2, 42.9, 29.9, 20.6, 14.4, 10.3,
];
const A335_P91_MPA: &[f64] = &[
    195.0, 195.0, 195.0, 195.0, 195.0, 195.0, 195.0, 195.0, 194.0, 193.0, 192.0, 190.0, 187.0,
    183.0, 178.0, 172.0, 165.0, 156.0, 147.0, 137.0, 115.0, 87.0, 64.7, 45.1, 29.6,
];

const STAINLESS_T: &[f64] = &[
    40.0, 65.0, 100.0, 125.0, 150.0, 175.0, 200.0, 225.0, 250.0, 275.0, 300.0, 325.0, 350.0, 375.0,
    400.0, 425.0, 450.0, 475.0, 500.0, 525.0, 550.0, 575.0, 600.0, 625.0, 650.0, 675.0, 700.0,
    725.0, 750.0, 775.0, 800.0, 825.0,
];
const TP304_MPA: &[f64] = &[
    138.0, 138.0, 138.0, 138.0, 138.0, 134.0, 129.0, 125.0, 122.0, 119.0, 116.0, 113.0, 111.0,
    109.0, 107.0, 105.0, 103.0, 101.0, 99.1, 97.3, 95.5, 78.9, 63.8, 51.6, 41.6, 32.9, 26.5, 21.3,
    17.2, 14.1, 11.2, 9.65,
];
const TP304L_MPA: &[f64] = &[
    115.0, 115.0, 115.0, 115.0, 115.0, 114.0, 110.0, 106.0, 103.0, 99.9, 97.7, 95.7, 94.1, 92.6,
    91.3, 90.0, 88.7, 87.3, 85.6, 83.7, 81.4, 40.4, 33.2, 26.7, 21.9, 18.2, 15.0, 12.4, 8.87, 7.20,
    6.58, 6.21,
];
const TP316_MPA: &[f64] = &[
    138.0, 138.0, 138.0, 138.0, 138.0, 138.0, 134.0, 129.0, 125.0, 122.0, 119.0, 116.0, 114.0,
    112.0, 111.0, 110.0, 109.0, 108.0, 107.0, 106.0, 105.0, 97.8, 80.8, 65.0, 50.4, 38.6, 29.6,
    23.0, 17.4, 13.3, 10.4, 8.96,
];
const TP316L_MPA: &[f64] = &[
    115.0, 115.0, 115.0, 115.0, 115.0, 113.0, 109.0, 106.0, 103.0, 100.0, 98.1, 96.1, 94.3, 92.6,
    90.9, 89.3, 87.6, 85.9, 84.2, 82.5, 80.8, 79.3, 77.9, 58.0, 43.6, 33.0, 25.3, 18.8, 14.0, 10.4,
    7.99, 6.89,
];
const TP321_MPA: &[f64] = &[
    138.0, 138.0, 138.0, 138.0, 138.0, 138.0, 138.0, 138.0, 135.0, 131.0, 128.0, 125.0, 122.0,
    120.0, 119.0, 117.0, 115.0, 114.0, 113.0, 112.0, 88.7, 59.2, 44.0, 32.9, 24.5, 18.3, 12.5,
    8.49, 6.19, 4.28, 2.75, 1.74,
];
const TP347_MPA: &[f64] = &[
    138.0, 138.0, 138.0, 138.0, 138.0, 138.0, 138.0, 138.0, 138.0, 137.0, 135.0, 132.0, 130.0,
    128.0, 127.0, 126.0, 126.0, 125.0, 125.0, 125.0, 97.6, 75.9, 57.2, 40.2, 30.3, 23.2, 16.2,
    11.4, 8.97, 7.08, 5.89, 5.52,
];

/// Table A-1M line 1: A312 TP321 seamless pipe over 10 mm (Su 485, Sy 170 MPa), on
/// `STAINLESS_T`. From 550 °C it equals lines 30/31.
const TP321_SMLS_THICK_MPA: &[f64] = &[
    115.0, 115.0, 115.0, 115.0, 115.0, 115.0, 115.0, 115.0, 112.0, 109.0, 106.0, 104.0, 102.0,
    100.0, 99.0, 97.0, 96.3, 95.3, 94.4, 93.6, 88.7, 59.2, 44.0, 32.9, 24.5, 18.3, 12.5, 8.49,
    6.19, 4.28, 2.75, 1.74,
];
/// Wall above which Table A-1M lists A312 TP321 seamless pipe on line 1 (">10" mm).
const TP321_THICK_WALL_M: f64 = 0.010;

/// ASME B31.3-2022 Table 302.3.5 component temperatures (°C) and W per steel group.
const W_T: &[f64] = &[
    427.0, 454.0, 482.0, 510.0, 538.0, 566.0, 593.0, 621.0, 649.0, 677.0, 704.0, 732.0, 760.0,
    788.0, 816.0,
];
/// CrMo [Notes (1)–(3)]: tabulated from 427 to 649 °C.
const W_CRMO: &[f64] = &[1.0, 0.95, 0.91, 0.86, 0.82, 0.77, 0.73, 0.68, 0.64];
/// CSEF with subcritical PWHT [Notes (3), (4)]: tabulated from 482 to 649 °C.
const W_CSEF_SUBCRITICAL: &[f64] = &[1.0, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5];
/// Austenitic stainless grade 3xx [Notes (7), (8)]: tabulated from 510 to 816 °C.
const W_AUSTENITIC: &[f64] = &[1.0, 0.95, 0.91, 0.86, 0.82, 0.77, 0.73, 0.68, 0.64, 0.59, 0.55, 0.5];

/// ASME BPVC Section II Part D (2015, metric) Table Y-1 temperature columns (°C). Y-1 has no
/// column above 525 °C.
const SY_T_GRID: &[f64] = &[
    40.0, 65.0, 100.0, 125.0, 150.0, 175.0, 200.0, 225.0, 250.0, 275.0, 300.0, 325.0, 350.0, 375.0,
    400.0, 425.0, 450.0, 475.0, 500.0, 525.0,
];
// Table Y-1 rows (2015 metric), values copied from the text: SA-53 B / SA-106 B / SA-333 6
// (rows 1–3, 6, identical), SA-106 C (35), SA-335 P11 (36), P22 (11), P5 and P9 (21, 39,
// identical), P91 (4), SA-312 TP304 (26), TP304L (36), TP316 (18), TP316L (37), TP321 ≤ 10 mm
// and welded (22), TP321 > 10 mm (9), TP347 (36).
const SY_CARBON_35KSI: &[f64] = &[
    241.0, 227.0, 220.0, 217.0, 214.0, 210.0, 207.0, 203.0, 198.0, 194.0, 188.0, 183.0, 177.0, 172.0, 167.0, 162.0, 158.0, 154.0, 150.0, 146.0,
];
const SY_A106C: &[f64] = &[
    276.0, 259.0, 251.0, 248.0, 244.0, 240.0, 237.0, 232.0, 227.0, 221.0, 216.0, 209.0, 202.0, 196.0, 191.0, 185.0, 180.0, 176.0, 171.0, 167.0,
];
const SY_P11: &[f64] = &[
    207.0, 197.0, 190.0, 185.0, 181.0, 178.0, 175.0, 172.0, 169.0, 166.0, 164.0, 161.0, 158.0, 155.0, 153.0, 149.0, 145.0, 142.0, 137.0, 132.0,
];
const SY_P22: &[f64] = &[
    207.0, 197.0, 192.0, 190.0, 187.0, 186.0, 185.0, 185.0, 185.0, 185.0, 185.0, 185.0, 185.0, 185.0, 185.0, 184.0, 181.0, 178.0, 173.0, 167.0,
];
const SY_P5_P9: &[f64] = &[
    207.0, 193.0, 186.0, 182.0, 180.0, 179.0, 178.0, 177.0, 177.0, 176.0, 175.0, 173.0, 171.0, 168.0, 165.0, 160.0, 154.0, 148.0, 140.0, 132.0,
];
const SY_P91: &[f64] = &[
    414.0, 394.0, 384.0, 380.0, 378.0, 378.0, 377.0, 377.0, 377.0, 377.0, 377.0, 375.0, 371.0, 366.0, 358.0, 348.0, 337.0, 322.0, 306.0, 288.0,
];
const SY_TP304: &[f64] = &[
    207.0, 184.0, 170.0, 161.0, 154.0, 148.0, 144.0, 139.0, 135.0, 132.0, 129.0, 126.0, 123.0, 121.0, 118.0, 117.0, 114.0, 112.0, 110.0, 108.0,
];
const SY_TP304L: &[f64] = &[
    172.0, 157.0, 146.0, 138.0, 132.0, 126.0, 121.0, 117.0, 114.0, 111.0, 108.0, 106.0, 104.0, 103.0, 101.0, 100.0, 98.9, 97.1, 95.2, 93.0,
];
const SY_TP316: &[f64] = &[
    207.0, 189.0, 176.0, 168.0, 161.0, 154.0, 148.0, 144.0, 139.0, 136.0, 132.0, 129.0, 127.0, 125.0, 123.0, 122.0, 121.0, 120.0, 118.0, 117.0,
];
const SY_TP316L: &[f64] = &[
    172.0, 157.0, 145.0, 137.0, 131.0, 125.0, 121.0, 118.0, 114.0, 111.0, 109.0, 107.0, 105.0, 103.0, 101.0, 99.4, 97.5, 95.7, 93.8, 92.0,
];
const SY_TP321: &[f64] = &[
    207.0, 194.0, 184.0, 177.0, 171.0, 165.0, 160.0, 154.0, 150.0, 146.0, 142.0, 139.0, 136.0, 133.0, 132.0, 130.0, 128.0, 127.0, 126.0, 125.0,
];
const SY_TP321_THICK: &[f64] = &[
    172.0, 162.0, 154.0, 147.0, 143.0, 138.0, 133.0, 129.0, 125.0, 121.0, 118.0, 116.0, 113.0, 111.0, 110.0, 108.0, 107.0, 106.0, 105.0, 104.0,
];
const SY_TP347: &[f64] = &[
    207.0, 197.0, 189.0, 182.0, 177.0, 172.0, 166.0, 162.0, 157.0, 154.0, 150.0, 147.0, 145.0, 142.0, 141.0, 140.0, 139.0, 139.0, 139.0, 139.0,
];
/// API 5L X52 is not in Table Y-1 (API 5L is not an ASME specification): representative
/// values, not checked against any source; [`MaterialSpec::try_yield_strength_mpa`] gives none.
const SY_API5LX52: &[f64] = &[
    359.0, 345.7, 327.0, 320.5, 314.0, 308.5, 303.0, 296.0, 289.0, 281.5, 274.0, 268.0, 262.0, 256.5, 251.0,
];

struct GradeMeta {
    expansion: ExpansionGroup,
    modulus: ModulusGroup,
    family: AlloyFamily,
    min_temp: MinTemp,
    max_temp_c: f64,
    su_mpa: f64,
    allow_t: &'static [f64],
    allow_mpa: &'static [f64],
    sy_mpa: &'static [f64],
}

fn grade_meta(grade: MaterialGrade) -> Option<GradeMeta> {
    match grade {
        MaterialGrade::Custom => None,
        // Table A-1M lines 30 (A53 B), 31 (A106 B) and 37 (API 5L B, Su 415 MPa): min. temp. "B".
        MaterialGrade::A106GrB | MaterialGrade::A53GrB | MaterialGrade::Api5LGrB => Some(GradeMeta {
            expansion: ExpansionGroup::Carbon,
            modulus: ModulusGroup::Carbon,
            family: AlloyFamily::Ferritic,
            min_temp: MinTemp::CurveB,
            max_temp_c: 593.0,
            su_mpa: if grade == MaterialGrade::Api5LGrB { 415.0 } else { 414.0 },
            allow_t: CARBON_T,
            allow_mpa: CARBON_60KSI_MPA,
            sy_mpa: SY_CARBON_35KSI,
        }),
        MaterialGrade::A333Gr6 => Some(GradeMeta {
            expansion: ExpansionGroup::Carbon,
            modulus: ModulusGroup::Carbon,
            family: AlloyFamily::Ferritic,
            min_temp: MinTemp::Fixed(-46.0),
            max_temp_c: 593.0,
            su_mpa: 414.0,
            allow_t: CARBON_T,
            allow_mpa: CARBON_60KSI_MPA,
            sy_mpa: SY_CARBON_35KSI,
        }),
        MaterialGrade::A106GrC => Some(GradeMeta {
            expansion: ExpansionGroup::Carbon,
            modulus: ModulusGroup::CarbonHigh,
            family: AlloyFamily::Ferritic,
            min_temp: MinTemp::CurveB,
            max_temp_c: 427.0,
            su_mpa: 483.0,
            allow_t: &CARBON_T[..A106C_MPA.len()],
            allow_mpa: A106C_MPA,
            sy_mpa: SY_A106C,
        }),
        // L360 PSL 1 (Table A-1M line 57, Note (63)): min. temp. "A", Su 460 MPa, max. 260 °C.
        MaterialGrade::Api5LX52 => Some(GradeMeta {
            expansion: ExpansionGroup::Carbon,
            modulus: ModulusGroup::Carbon,
            family: AlloyFamily::Ferritic,
            min_temp: MinTemp::CurveA,
            max_temp_c: 260.0,
            su_mpa: 460.0,
            allow_t: &CARBON_T[..API5LX52_MPA.len()],
            allow_mpa: API5LX52_MPA,
            sy_mpa: SY_API5LX52,
        }),
        MaterialGrade::A335P11 => Some(GradeMeta {
            expansion: ExpansionGroup::Carbon,
            modulus: ModulusGroup::Cr2,
            family: AlloyFamily::Ferritic,
            min_temp: MinTemp::Fixed(-29.0),
            max_temp_c: 649.0,
            su_mpa: 414.0,
            allow_t: ALLOY_T,
            allow_mpa: A335_P11_MPA,
            sy_mpa: SY_P11,
        }),
        MaterialGrade::A335P22 => Some(GradeMeta {
            expansion: ExpansionGroup::Carbon,
            modulus: ModulusGroup::Cr3,
            family: AlloyFamily::Ferritic,
            min_temp: MinTemp::Fixed(-29.0),
            max_temp_c: 649.0,
            su_mpa: 414.0,
            allow_t: ALLOY_T,
            allow_mpa: A335_P22_MPA,
            sy_mpa: SY_P22,
        }),
        MaterialGrade::A335P5 => Some(GradeMeta {
            expansion: ExpansionGroup::Cr5,
            modulus: ModulusGroup::Cr9,
            family: AlloyFamily::Ferritic,
            min_temp: MinTemp::Fixed(-29.0),
            max_temp_c: 649.0,
            su_mpa: 414.0,
            allow_t: ALLOY_T,
            allow_mpa: A335_P5_MPA,
            sy_mpa: SY_P5_P9,
        }),
        MaterialGrade::A335P9 => Some(GradeMeta {
            expansion: ExpansionGroup::Cr9,
            modulus: ModulusGroup::Cr9,
            family: AlloyFamily::Ferritic,
            min_temp: MinTemp::Fixed(-29.0),
            max_temp_c: 649.0,
            su_mpa: 414.0,
            allow_t: ALLOY_T,
            allow_mpa: A335_P9_MPA,
            sy_mpa: SY_P5_P9,
        }),
        MaterialGrade::A335P91 => Some(GradeMeta {
            expansion: ExpansionGroup::Cr9,
            modulus: ModulusGroup::Cr9,
            family: AlloyFamily::Ferritic,
            min_temp: MinTemp::Fixed(-29.0),
            max_temp_c: 649.0,
            su_mpa: 586.0,
            allow_t: ALLOY_T,
            allow_mpa: A335_P91_MPA,
            sy_mpa: SY_P91,
        }),
        MaterialGrade::A312Tp304 => Some(GradeMeta {
            expansion: ExpansionGroup::Austenitic,
            modulus: ModulusGroup::Austenitic,
            family: AlloyFamily::Austenitic,
            min_temp: MinTemp::Fixed(-254.0),
            max_temp_c: 816.0,
            su_mpa: 517.0,
            allow_t: STAINLESS_T,
            allow_mpa: TP304_MPA,
            sy_mpa: SY_TP304,
        }),
        MaterialGrade::A312Tp304L => Some(GradeMeta {
            expansion: ExpansionGroup::Austenitic,
            modulus: ModulusGroup::Austenitic,
            family: AlloyFamily::Austenitic,
            min_temp: MinTemp::Fixed(-254.0),
            max_temp_c: 816.0,
            su_mpa: 483.0,
            allow_t: STAINLESS_T,
            allow_mpa: TP304L_MPA,
            sy_mpa: SY_TP304L,
        }),
        MaterialGrade::A312Tp316 => Some(GradeMeta {
            expansion: ExpansionGroup::Austenitic,
            modulus: ModulusGroup::Austenitic,
            family: AlloyFamily::Austenitic,
            min_temp: MinTemp::Fixed(-254.0),
            max_temp_c: 816.0,
            su_mpa: 517.0,
            allow_t: STAINLESS_T,
            allow_mpa: TP316_MPA,
            sy_mpa: SY_TP316,
        }),
        MaterialGrade::A312Tp316L => Some(GradeMeta {
            expansion: ExpansionGroup::Austenitic,
            modulus: ModulusGroup::Austenitic,
            family: AlloyFamily::Austenitic,
            min_temp: MinTemp::Fixed(-254.0),
            max_temp_c: 816.0,
            su_mpa: 483.0,
            allow_t: STAINLESS_T,
            allow_mpa: TP316L_MPA,
            sy_mpa: SY_TP316L,
        }),
        MaterialGrade::A312Tp321 => Some(GradeMeta {
            expansion: ExpansionGroup::Austenitic,
            modulus: ModulusGroup::Austenitic,
            family: AlloyFamily::Austenitic,
            min_temp: MinTemp::Fixed(-254.0),
            max_temp_c: 816.0,
            su_mpa: 515.0,
            allow_t: STAINLESS_T,
            allow_mpa: TP321_MPA,
            sy_mpa: SY_TP321,
        }),
        MaterialGrade::A312Tp347 => Some(GradeMeta {
            expansion: ExpansionGroup::Austenitic,
            modulus: ModulusGroup::Austenitic,
            family: AlloyFamily::Austenitic,
            min_temp: MinTemp::Fixed(-254.0),
            max_temp_c: 816.0,
            su_mpa: 517.0,
            allow_t: STAINLESS_T,
            allow_mpa: TP347_MPA,
            sy_mpa: SY_TP347,
        }),
    }
}

fn expansion_table(group: ExpansionGroup) -> &'static [f64] {
    match group {
        ExpansionGroup::Carbon => EXP_CARBON,
        ExpansionGroup::Cr5 => EXP_CR5,
        ExpansionGroup::Cr9 => EXP_CR9,
        ExpansionGroup::Austenitic => EXP_AUSTENITIC,
    }
}

fn modulus_table(group: ModulusGroup) -> (&'static [f64], &'static [f64]) {
    let vals = match group {
        ModulusGroup::Carbon => MOD_CARBON_GPA,
        ModulusGroup::CarbonHigh => MOD_CARBON_HIGH_GPA,
        ModulusGroup::Cr2 => MOD_CR2_GPA,
        ModulusGroup::Cr3 => MOD_CR3_GPA,
        ModulusGroup::Cr9 => MOD_CR9_GPA,
        ModulusGroup::Austenitic => MOD_AUSTENITIC_GPA,
    };
    (&MODULUS_T_FULL[..vals.len()], vals)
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
    /// Ambient allowable Sc, MPa (used for Custom grade, up to 40 °C: see
    /// [`MaterialSpec::allowable_mpa`]).
    pub sc_mpa: f64,
    /// Operating allowable Sh, MPa (used for Custom grade above 40 °C).
    pub sh_mpa: f64,
    pub sy_mpa: f64,
    /// Seamless or welded (longitudinal or spiral seam) pipe. It selects the ASME B31.3
    /// Table A-1M line where the grade has one per product form (A312 TP321 over 10 mm), and
    /// the weld joint strength reduction factor W of Table 302.3.5 (welded pipe only). `None`
    /// when not recorded: the conservative line is taken, and W is the caller's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub product_form: Option<ProductForm>,
}

/// Product form of a pipe material (ASME B31.3 Table A-1M "Product Form" column).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ProductForm {
    /// Seamless pipe.
    Seamless,
    /// Pipe with a longitudinal or spiral (helical) seam weld.
    Welded,
}

impl MaterialSpec {
    pub fn a106_gr_b() -> Self {
        Self {
            name: "ASTM A106 Gr. B".into(),
            grade: MaterialGrade::A106GrB,
            e_ambient_mpa: 202_280.0,
            nu: 0.3,
            density_kg_m3: 7_850.0,
            alpha_per_c: 1.21e-5,
            sc_mpa: 138.0,
            sh_mpa: 138.0,
            sy_mpa: 241.0,
            product_form: None,
        }
    }

    pub fn a106_gr_c() -> Self {
        Self {
            name: "ASTM A106 Gr. C".into(),
            grade: MaterialGrade::A106GrC,
            e_ambient_mpa: 201_240.0,
            nu: 0.3,
            density_kg_m3: 7_850.0,
            alpha_per_c: 1.21e-5,
            sc_mpa: 161.0,
            sh_mpa: 161.0,
            sy_mpa: 276.0,
            product_form: None,
        }
    }

    pub fn a53_gr_b() -> Self {
        Self {
            name: "ASTM A53 Gr. B".into(),
            grade: MaterialGrade::A53GrB,
            e_ambient_mpa: 202_280.0,
            nu: 0.3,
            density_kg_m3: 7_850.0,
            alpha_per_c: 1.21e-5,
            sc_mpa: 138.0,
            sh_mpa: 138.0,
            sy_mpa: 241.0,
            product_form: None,
        }
    }

    pub fn a333_gr_6() -> Self {
        Self {
            name: "ASTM A333 Gr. 6".into(),
            grade: MaterialGrade::A333Gr6,
            e_ambient_mpa: 202_280.0,
            nu: 0.3,
            density_kg_m3: 7_850.0,
            alpha_per_c: 1.21e-5,
            sc_mpa: 138.0,
            sh_mpa: 138.0,
            sy_mpa: 241.0,
            product_form: None,
        }
    }

    pub fn api5l_gr_b() -> Self {
        Self {
            name: "API 5L Gr. B".into(),
            grade: MaterialGrade::Api5LGrB,
            e_ambient_mpa: 202_280.0,
            nu: 0.3,
            density_kg_m3: 7_850.0,
            alpha_per_c: 1.21e-5,
            sc_mpa: 138.0,
            sh_mpa: 138.0,
            sy_mpa: 241.0,
            product_form: None,
        }
    }

    pub fn api5l_x52() -> Self {
        Self {
            name: "API 5L X52".into(),
            grade: MaterialGrade::Api5LX52,
            e_ambient_mpa: 202_280.0,
            nu: 0.3,
            density_kg_m3: 7_850.0,
            alpha_per_c: 1.21e-5,
            sc_mpa: 153.0,
            sh_mpa: 153.0,
            sy_mpa: 359.0,
            product_form: None,
        }
    }

    pub fn a335_p11() -> Self {
        Self {
            name: "ASTM A335 P11".into(),
            grade: MaterialGrade::A335P11,
            e_ambient_mpa: 204_240.0,
            nu: 0.3,
            density_kg_m3: 7_850.0,
            alpha_per_c: 1.21e-5,
            sc_mpa: 138.0,
            sh_mpa: 138.0,
            sy_mpa: 207.0,
            product_form: None,
        }
    }

    pub fn a335_p22() -> Self {
        Self {
            name: "ASTM A335 P22".into(),
            grade: MaterialGrade::A335P22,
            e_ambient_mpa: 210_280.0,
            nu: 0.3,
            density_kg_m3: 7_850.0,
            alpha_per_c: 1.21e-5,
            sc_mpa: 138.0,
            sh_mpa: 138.0,
            sy_mpa: 207.0,
            product_form: None,
        }
    }

    pub fn a335_p5() -> Self {
        Self {
            name: "ASTM A335 P5".into(),
            grade: MaterialGrade::A335P5,
            e_ambient_mpa: 213_280.0,
            nu: 0.3,
            density_kg_m3: 7_850.0,
            alpha_per_c: 1.21e-5,
            sc_mpa: 138.0,
            sh_mpa: 138.0,
            sy_mpa: 207.0,
            product_form: None,
        }
    }

    pub fn a335_p9() -> Self {
        Self {
            name: "ASTM A335 P9".into(),
            grade: MaterialGrade::A335P9,
            e_ambient_mpa: 213_280.0,
            nu: 0.3,
            density_kg_m3: 7_850.0,
            alpha_per_c: 1.09e-5,
            sc_mpa: 138.0,
            sh_mpa: 138.0,
            sy_mpa: 207.0,
            product_form: None,
        }
    }

    pub fn a335_p91() -> Self {
        Self {
            name: "ASTM A335 P91".into(),
            grade: MaterialGrade::A335P91,
            e_ambient_mpa: 213_280.0,
            nu: 0.3,
            density_kg_m3: 7_850.0,
            alpha_per_c: 1.09e-5,
            sc_mpa: 195.0,
            sh_mpa: 195.0,
            sy_mpa: 414.0,
            product_form: None,
        }
    }

    pub fn a312_tp304() -> Self {
        Self {
            name: "ASTM A312 TP304".into(),
            grade: MaterialGrade::A312Tp304,
            e_ambient_mpa: 195_240.0,
            nu: 0.3,
            density_kg_m3: 8_000.0,
            alpha_per_c: 1.65e-5,
            sc_mpa: 138.0,
            sh_mpa: 138.0,
            sy_mpa: 207.0,
            product_form: None,
        }
    }

    pub fn a312_tp304l() -> Self {
        Self {
            name: "ASTM A312 TP304L".into(),
            grade: MaterialGrade::A312Tp304L,
            e_ambient_mpa: 195_240.0,
            nu: 0.3,
            density_kg_m3: 8_000.0,
            alpha_per_c: 1.65e-5,
            sc_mpa: 115.0,
            sh_mpa: 115.0,
            sy_mpa: 172.0,
            product_form: None,
        }
    }

    pub fn a312_tp316() -> Self {
        Self {
            name: "ASTM A312 TP316".into(),
            grade: MaterialGrade::A312Tp316,
            e_ambient_mpa: 195_240.0,
            nu: 0.3,
            density_kg_m3: 8_000.0,
            alpha_per_c: 1.65e-5,
            sc_mpa: 138.0,
            sh_mpa: 138.0,
            sy_mpa: 207.0,
            product_form: None,
        }
    }

    pub fn a312_tp316l() -> Self {
        Self {
            name: "ASTM A312 TP316L".into(),
            grade: MaterialGrade::A312Tp316L,
            e_ambient_mpa: 195_240.0,
            nu: 0.3,
            density_kg_m3: 8_000.0,
            alpha_per_c: 1.65e-5,
            sc_mpa: 115.0,
            sh_mpa: 115.0,
            sy_mpa: 172.0,
            product_form: None,
        }
    }

    pub fn a312_tp321() -> Self {
        Self {
            name: "ASTM A312 TP321".into(),
            grade: MaterialGrade::A312Tp321,
            e_ambient_mpa: 195_240.0,
            nu: 0.3,
            density_kg_m3: 8_000.0,
            alpha_per_c: 1.65e-5,
            sc_mpa: 138.0,
            sh_mpa: 138.0,
            sy_mpa: 207.0, // Table Y-1 row 22 at 40 °C (Table A-1M prints 205)
            product_form: None,
        }
    }

    pub fn a312_tp347() -> Self {
        Self {
            name: "ASTM A312 TP347".into(),
            grade: MaterialGrade::A312Tp347,
            e_ambient_mpa: 195_240.0,
            nu: 0.3,
            density_kg_m3: 8_000.0,
            alpha_per_c: 1.65e-5,
            sc_mpa: 138.0,
            sh_mpa: 138.0,
            sy_mpa: 207.0,
            product_form: None,
        }
    }

    /// Constructs the standard `MaterialSpec` for a built-in `MaterialGrade` (`None` for `Custom`).
    pub fn from_grade(grade: MaterialGrade) -> Option<Self> {
        match grade {
            MaterialGrade::A106GrB => Some(Self::a106_gr_b()),
            MaterialGrade::A106GrC => Some(Self::a106_gr_c()),
            MaterialGrade::A53GrB => Some(Self::a53_gr_b()),
            MaterialGrade::A333Gr6 => Some(Self::a333_gr_6()),
            MaterialGrade::Api5LGrB => Some(Self::api5l_gr_b()),
            MaterialGrade::Api5LX52 => Some(Self::api5l_x52()),
            MaterialGrade::A335P11 => Some(Self::a335_p11()),
            MaterialGrade::A335P22 => Some(Self::a335_p22()),
            MaterialGrade::A335P5 => Some(Self::a335_p5()),
            MaterialGrade::A335P9 => Some(Self::a335_p9()),
            MaterialGrade::A335P91 => Some(Self::a335_p91()),
            MaterialGrade::A312Tp304 => Some(Self::a312_tp304()),
            MaterialGrade::A312Tp304L => Some(Self::a312_tp304l()),
            MaterialGrade::A312Tp316 => Some(Self::a312_tp316()),
            MaterialGrade::A312Tp316L => Some(Self::a312_tp316l()),
            MaterialGrade::A312Tp321 => Some(Self::a312_tp321()),
            MaterialGrade::A312Tp347 => Some(Self::a312_tp347()),
            MaterialGrade::Custom => None,
        }
    }

    /// Returns all built-in ASME B31.3 pipe material specifications.
    pub fn all_standard() -> Vec<Self> {
        vec![
            Self::a106_gr_b(),
            Self::a53_gr_b(),
            Self::a333_gr_6(),
            Self::a106_gr_c(),
            Self::api5l_gr_b(),
            Self::api5l_x52(),
            Self::a335_p11(),
            Self::a335_p22(),
            Self::a335_p5(),
            Self::a335_p9(),
            Self::a335_p91(),
            Self::a312_tp304(),
            Self::a312_tp304l(),
            Self::a312_tp316(),
            Self::a312_tp316l(),
            Self::a312_tp321(),
            Self::a312_tp347(),
        ]
    }

    /// Fuzzy lookup by material designation (ASTM/ASME/API code, short ID, or PCF/CII string).
    ///
    /// Examples: `"A106-B"`, `"ASTM A106 Gr. B"`, `"SA-106 Grade C"`, `"A335 P11"`, `"P91"`,
    /// `"TP316L"`, `"304L"`, `"API 5L X52"`, `"A333-6"`.
    pub fn from_name(name: &str) -> Option<Self> {
        let norm: String = name
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .map(|c| c.to_ascii_uppercase())
            .collect();
        if norm.is_empty() {
            return None;
        }
        // Strip common specification prefixes (`ASTM`, `ASME`, `SA` when followed by a digit).
        let core = norm
            .strip_prefix("ASTM")
            .or_else(|| norm.strip_prefix("ASME"))
            .unwrap_or(&norm);
        let core = if let Some(rest) = core.strip_prefix("SA") {
            if rest.chars().next().is_some_and(|c| c.is_ascii_digit()) {
                rest
            } else {
                core
            }
        } else {
            core
        };
        // Also allow matching without leading "A" on ASTM numbers (e.g. "SA106B" -> "106B").
        let s = core;

        // Exact & canonical normalized aliases first.
        match s {
            "A106C" | "A106GRC" | "A106GRADEC" | "106C" | "106GRC" | "106GRADEC" => {
                return Some(Self::a106_gr_c());
            }
            "A106B" | "A106GRB" | "A106GRADEB" | "A106" | "106B" | "106GRB" | "106GRADEB"
            | "CARBONSTEEL" | "CS" => {
                return Some(Self::a106_gr_b());
            }
            "A53B" | "A53GRB" | "A53GRADEB" | "A53" | "53B" | "53GRB" | "53GRADEB" => {
                return Some(Self::a53_gr_b());
            }
            "A3336" | "A333GR6" | "A333GRADE6" | "3336" | "333GR6" | "333GRADE6" | "LTCS" => {
                return Some(Self::a333_gr_6());
            }
            "API5LX52" | "5LX52" | "X52" => {
                return Some(Self::api5l_x52());
            }
            "API5LB" | "API5LGRB" | "API5LGRADEB" | "5LB" | "5LGRB" | "5LGRADEB" => {
                return Some(Self::api5l_gr_b());
            }
            "A335P11" | "335P11" | "P11" => return Some(Self::a335_p11()),
            "A335P22" | "335P22" | "P22" => return Some(Self::a335_p22()),
            "A335P91" | "335P91" | "P91" => return Some(Self::a335_p91()),
            "A335P5" | "335P5" | "P5" => return Some(Self::a335_p5()),
            "A335P9" | "335P9" | "P9" => return Some(Self::a335_p9()),
            "A312TP304L" | "A312304L" | "312TP304L" | "TP304L" | "SS304L" | "304L" => {
                return Some(Self::a312_tp304l());
            }
            "A312TP304" | "A312304" | "312TP304" | "TP304" | "SS304" | "304" => {
                return Some(Self::a312_tp304());
            }
            "A312TP316L" | "A312316L" | "312TP316L" | "TP316L" | "SS316L" | "316L" => {
                return Some(Self::a312_tp316l());
            }
            "A312TP316" | "A312316" | "312TP316" | "TP316" | "SS316" | "316" => {
                return Some(Self::a312_tp316());
            }
            "A312TP321" | "A312321" | "312TP321" | "TP321" | "SS321" | "321" => {
                return Some(Self::a312_tp321());
            }
            "A312TP347" | "A312347" | "312TP347" | "TP347" | "SS347" | "347" => {
                return Some(Self::a312_tp347());
            }
            _ => {}
        }

        // Substring fallback for verbose catalog labels (e.g. "ASTM A53 Gr. B (smls. & ERW)",
        // "ASTM A335 P91 (<= 75 mm)", "ASTM A312 TP321 (wld., or smls. <= 10 mm)").
        // More specific patterns are tested before shorter prefixes.
        if s.contains("304L") {
            Some(Self::a312_tp304l())
        } else if s.contains("TP304") || s.contains("A312304") || s.contains("SS304") {
            Some(Self::a312_tp304())
        } else if s.contains("316L") {
            Some(Self::a312_tp316l())
        } else if s.contains("TP316") || s.contains("A312316") || s.contains("SS316") {
            Some(Self::a312_tp316())
        } else if s.contains("TP321") || s.contains("A312321") || s.contains("SS321") {
            Some(Self::a312_tp321())
        } else if s.contains("TP347") || s.contains("A312347") || s.contains("SS347") {
            Some(Self::a312_tp347())
        } else if s.contains("P91") {
            Some(Self::a335_p91())
        } else if s.contains("P11") {
            Some(Self::a335_p11())
        } else if s.contains("P22") {
            Some(Self::a335_p22())
        } else if s.contains("335P5") {
            Some(Self::a335_p5())
        } else if s.contains("335P9") {
            Some(Self::a335_p9())
        } else if s.contains("106GRC") || s.contains("106GRADEC") || s.contains("106C") {
            Some(Self::a106_gr_c())
        } else if s.contains("106") {
            Some(Self::a106_gr_b())
        } else if s.contains("53GRB") || s.contains("53GRADEB") || s.contains("A53B") {
            Some(Self::a53_gr_b())
        } else if s.contains("333GR6") || s.contains("333GRADE6") || s.contains("3336") {
            Some(Self::a333_gr_6())
        } else if s.contains("5LX52") {
            Some(Self::api5l_x52())
        } else if s.contains("5LGRB") || s.contains("5LGRADEB") || s.contains("5LB") {
            Some(Self::api5l_gr_b())
        } else {
            None
        }
    }

    /// Linear expansion from 20 °C to `temp_c` (m/m), ASME B31.3 Table C-1M row B.
    /// Outside the table, extrapolate using the mean coefficient at the nearest endpoint.
    pub fn expansion_from_20c(&self, temp_c: f64) -> f64 {
        match grade_meta(self.grade) {
            None => self.alpha_per_c * (temp_c - 20.0),
            Some(meta) => {
                let tabulated_c = temp_c.clamp(EXPANSION_T[0], EXPANSION_T[EXPANSION_T.len() - 1]);
                let strain = interp(EXPANSION_T, expansion_table(meta.expansion), tabulated_c) * 1e-3;
                if temp_c == tabulated_c {
                    strain
                } else {
                    strain * (temp_c - 20.0) / (tabulated_c - 20.0)
                }
            }
        }
    }

    /// Thermal strain between `from_c` and `to_c` (m/m).
    pub fn thermal_strain(&self, from_c: f64, to_c: f64) -> f64 {
        self.expansion_from_20c(to_c) - self.expansion_from_20c(from_c)
    }

    /// Backward-compatible alias for [`Self::thermal_strain`].
    pub fn thermal_strain_from_install(&self, install_c: f64, op_c: f64) -> f64 {
        self.thermal_strain(install_c, op_c)
    }

    /// Equivalent secant coefficient of thermal expansion (1/°C) reproducing Table C-1M
    /// expansion between `from_c` and `to_c`. For equal temperatures, use the local
    /// slope over a one-degree interval centered on that temperature.
    pub fn equivalent_alpha(&self, from_c: f64, to_c: f64) -> f64 {
        let dt = to_c - from_c;
        if dt.abs() < 1e-9 {
            return self.thermal_strain(to_c - 0.5, to_c + 0.5);
        }
        self.thermal_strain(from_c, to_c) / dt
    }

    /// Modulus of elasticity at `temp_c`, MPa (ASME B31.3 Table C-6M).
    pub fn modulus_mpa(&self, temp_c: f64) -> f64 {
        match grade_meta(self.grade) {
            None => self.e_ambient_mpa,
            Some(meta) => {
                let (ts, gpas) = modulus_table(meta.modulus);
                interp(ts, gpas, temp_c) * 1000.0
            }
        }
    }

    /// Backward-compatible alias for [`Self::modulus_mpa`].
    pub fn youngs_modulus_mpa(&self, temp_c: f64) -> f64 {
        self.modulus_mpa(temp_c)
    }

    /// Strict ASME B31.3 Table C-6M modulus lookup (MPa), returning `None` above the
    /// highest tabulated temperature for the grade's alloy group.
    pub fn try_modulus_mpa(&self, temp_c: f64) -> Option<f64> {
        match grade_meta(self.grade) {
            None => Some(self.e_ambient_mpa),
            Some(meta) => {
                let (ts, gpas) = modulus_table(meta.modulus);
                if temp_c > *ts.last()? {
                    return None;
                }
                Some(interp(ts, gpas, temp_c) * 1000.0)
            }
        }
    }

    pub fn e_ambient(&self) -> f64 {
        match self.grade {
            MaterialGrade::Custom => self.e_ambient_mpa,
            _ => self.modulus_mpa(REFERENCE_TEMP_C),
        }
    }

    /// Basic allowable stress S at `temp_c`, MPa (ASME B31.3-2022 Table A-1M).
    ///
    /// A `Custom` grade has two values: `sc_mpa` over the ambient band of Table A-1M, whose
    /// first column is "Min. Temp. to 40" °C (table grades also keep that value up to 40 °C),
    /// and `sh_mpa` above it.
    pub fn allowable_mpa(&self, temp_c: f64) -> f64 {
        match grade_meta(self.grade) {
            None => {
                if temp_c <= TABLE_A_1M_AMBIENT_MAX_C {
                    self.sc_mpa
                } else {
                    self.sh_mpa
                }
            }
            Some(meta) => interp(meta.allow_t, meta.allow_mpa, temp_c),
        }
    }

    /// Backward-compatible alias for [`Self::allowable_mpa`].
    pub fn allowable_stress_mpa(&self, temp_c: f64) -> f64 {
        self.allowable_mpa(temp_c)
    }

    /// Strict ASME B31.3-2022 Table A-1M allowable stress (MPa), returning `None` above the
    /// grade's maximum permitted metal temperature.
    pub fn try_allowable_mpa(&self, temp_c: f64) -> Option<f64> {
        match grade_meta(self.grade) {
            None => Some(self.allowable_mpa(temp_c)),
            Some(meta) => {
                if temp_c > meta.max_temp_c {
                    return None;
                }
                Some(interp(meta.allow_t, meta.allow_mpa, temp_c))
            }
        }
    }

    /// Basic allowable stress at ambient reference temperature (21 °C), MPa (`Sc`).
    pub fn sc_ambient_mpa(&self) -> f64 {
        self.allowable_mpa(REFERENCE_TEMP_C)
    }

    /// Minimum yield strength `Sy(T)` at `temp_c`, MPa (ASME BPVC II-D Table Y-1, 2015). Past
    /// the last tabulated temperature the last value is kept, which overstates S_y; use
    /// [`Self::try_yield_strength_mpa`] where that matters.
    pub fn yield_strength_mpa(&self, temp_c: f64) -> f64 {
        match grade_meta(self.grade) {
            None => self.sy_mpa,
            Some(meta) => interp(&SY_T_GRID[..meta.sy_mpa.len()], meta.sy_mpa, temp_c),
        }
    }

    /// `Sy(T)` from ASME BPVC II-D (2015, metric) Table Y-1 for a component of nominal wall
    /// `nominal_wall_m`, interpolated between its columns. `None` above the last tabulated
    /// temperature (525 °C; 500 °C for SA-106 C has a value at 525), for `Custom` grades and
    /// for API 5L X52, which Y-1 does not list. A312 TP321 over 10 mm takes the Y-1 row of
    /// seamless pipe over 10 mm (170 MPa) unless the material is recorded as welded, as
    /// [`Self::allowable_mpa_for_wall`] does with Table A-1M.
    pub fn try_yield_strength_mpa(&self, temp_c: f64, nominal_wall_m: f64) -> Option<f64> {
        if self.grade == MaterialGrade::Api5LX52 {
            return None;
        }
        let meta = grade_meta(self.grade)?;
        let row = if self.allowable_depends_on_product_form(nominal_wall_m)
            && self.product_form != Some(ProductForm::Welded)
        {
            SY_TP321_THICK
        } else {
            meta.sy_mpa
        };
        let grid = &SY_T_GRID[..row.len()];
        (temp_c <= grid[grid.len() - 1]).then(|| interp(grid, row, temp_c))
    }

    /// Specified minimum tensile strength `Su` at room temperature, MPa (Table A-1M).
    pub fn tensile_strength_mpa(&self) -> Option<f64> {
        grade_meta(self.grade).map(|m| m.su_mpa)
    }

    /// Table A-1M minimum and maximum metal temperature limits `(min_c, max_c)` for a component
    /// of the given nominal wall thickness (m). A letter in the Min. Temp. column is a curve of
    /// Figure 323.2.2A, read in Table 323.2.2A at that thickness (e.g. curve B: −29 °C up to
    /// 12.7 mm, −13 °C at 17.5 mm). Below the minimum the material needs impact testing or one
    /// of the exemptions of §323.2.2.
    pub fn temperature_limits_c(&self, nominal_wall_m: f64) -> Option<(f64, f64)> {
        grade_meta(self.grade).map(|m| (m.min_temp.at(nominal_wall_m), m.max_temp_c))
    }

    /// Whether ASME B31.3 Table A-1M puts this grade, at `nominal_wall_m`, on a different line
    /// for seamless and welded pipe: A312 TP321 over 10 mm (line 1 seamless, 115 MPa at
    /// 40 °C; line 31 welded, 138 MPa).
    pub fn allowable_depends_on_product_form(&self, nominal_wall_m: f64) -> bool {
        self.grade == MaterialGrade::A312Tp321 && nominal_wall_m > TP321_THICK_WALL_M
    }

    /// Basic allowable stress (MPa) of a component of nominal wall `nominal_wall_m`: as
    /// [`Self::allowable_mpa`], except where Table A-1M has a line per product form
    /// ([`Self::allowable_depends_on_product_form`]). There, welded pipe takes the welded
    /// line and seamless pipe, or pipe of unrecorded product form, the seamless one, which is
    /// lower.
    pub fn allowable_mpa_for_wall(&self, temp_c: f64, nominal_wall_m: f64) -> f64 {
        if self.allowable_depends_on_product_form(nominal_wall_m)
            && self.product_form != Some(ProductForm::Welded)
        {
            return interp(STAINLESS_T, TP321_SMLS_THICK_MPA, temp_c);
        }
        self.allowable_mpa(temp_c)
    }

    /// T_cr of ASME B31.3-2022 Table 302.3.5 General Note (b), °C: 25 °C below the temperature
    /// at which BPVC II-D Table 1A takes the allowable stresses from time-dependent properties
    /// (its Notes T1–T9, 2015 edition). A grade with several Table 1A lines takes the highest
    /// such temperature, so that fewer temperatures count as elevated:
    /// carbon steels T1 (370 °C); A335 P22 and P5 T4 (480 °C); P11 and P9 T5 (510 °C); P91 T7
    /// (565 °C); TP304 T7/T8 (595 °C); TP304L T4/T5 (510 °C); TP316 T7–T9 (620 °C); TP321 T7
    /// (565 °C); TP347 T6/T7 (565 °C). `None` for TP316L (no T note up to its 454 °C limit),
    /// API 5L grades (not in II-D) and `Custom` grades.
    pub fn creep_onset_tcr_c(&self) -> Option<f64> {
        use MaterialGrade as G;
        let txx = match self.grade {
            G::A106GrB | G::A106GrC | G::A53GrB | G::A333Gr6 => 370.0,
            G::A335P22 | G::A335P5 => 480.0,
            G::A335P11 | G::A335P9 | G::A312Tp304L => 510.0,
            G::A335P91 | G::A312Tp321 | G::A312Tp347 => 565.0,
            G::A312Tp304 => 595.0,
            G::A312Tp316 => 620.0,
            G::A312Tp316L | G::Api5LGrB | G::Api5LX52 | G::Custom => return None,
        };
        Some(txx - 25.0)
    }

    /// Whether the grade is an austenitic stainless steel.
    pub fn is_austenitic(&self) -> bool {
        grade_meta(self.grade).is_some_and(|m| matches!(m.family, AlloyFamily::Austenitic))
    }

    /// Weld joint strength reduction factor W of ASME B31.3-2022 Table 302.3.5 for a
    /// longitudinal or spiral seam at component temperature `temp_c`, interpolated linearly
    /// (General Note (e)) and 1.0 below the tabulated range (General Note (a)). `None` where
    /// the table leaves W to the designer: above its range for the group (carbon steel above
    /// 593 °C, CrMo above 649 °C, ...) and for `Custom` grades (Note (9) needs T_cr from
    /// BPVC II-D). A335 P91 (CSEF) takes the subcritical-PWHT row, the lower one; with
    /// normalizing and tempering after welding W is higher, and the caller can supply it.
    pub fn weld_strength_reduction_factor(&self, temp_c: f64) -> Option<f64> {
        use MaterialGrade as G;
        let (t0, w): (usize, &[f64]) = match self.grade {
            G::Custom => return None,
            G::A106GrB | G::A106GrC | G::A53GrB | G::A333Gr6 | G::Api5LGrB | G::Api5LX52 => {
                return (temp_c <= 593.0).then_some(1.0);
            }
            G::A335P11 | G::A335P22 | G::A335P5 | G::A335P9 => (0, W_CRMO),
            G::A335P91 => (2, W_CSEF_SUBCRITICAL),
            G::A312Tp304
            | G::A312Tp304L
            | G::A312Tp316
            | G::A312Tp316L
            | G::A312Tp321
            | G::A312Tp347 => (3, W_AUSTENITIC),
        };
        let t = &W_T[t0..t0 + w.len()];
        if temp_c <= t[0] {
            Some(1.0)
        } else if temp_c > t[t.len() - 1] {
            None
        } else {
            Some(interp(t, w, temp_c))
        }
    }

    /// Temperature coefficient `Y` for `t < D/6` per ASME B31.3 Table 304.1.1,
    /// linearly interpolated between tabulated temperatures.
    pub fn y_coeff(&self, temp_c: f64) -> f64 {
        const FERRITIC_T: &[f64] = &[482.0, 510.0, 538.0];
        const FERRITIC_Y: &[f64] = &[0.4, 0.5, 0.7];
        const AUSTENITIC_T: &[f64] = &[566.0, 593.0, 621.0];
        const AUSTENITIC_Y: &[f64] = &[0.4, 0.5, 0.7];

        let family = grade_meta(self.grade)
            .map(|m| m.family)
            .unwrap_or(AlloyFamily::Ferritic);
        match family {
            AlloyFamily::Ferritic => interp(FERRITIC_T, FERRITIC_Y, temp_c),
            AlloyFamily::Austenitic => interp(AUSTENITIC_T, AUSTENITIC_Y, temp_c),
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

#[cfg(test)]
mod tests {
    /// ASME B16.9-2012 Table 1: the 90° long-radius elbow centre-to-end A is 1.5·NPS
    /// (e.g. NPS 6 → 229 mm), not 1.5·OD (252 mm); NPS ½ and ¾ share NPS 1's 38 mm.
    #[test]
    fn long_radius_follows_b16_9_table_1() {
        for (dn, a_mm) in [(15, 38.0), (20, 38.0), (25, 38.0), (50, 76.0), (150, 229.0), (200, 305.0), (300, 457.0), (400, 610.0), (600, 914.0), (900, 1372.0)] {
            let r = lookup_pipe(dn, "STD").or_else(|| lookup_pipe(dn, "40")).unwrap().long_radius_m();
            assert!((r - a_mm / 1000.0).abs() < 1e-9, "DN{dn}: {r} m vs {a_mm} mm");
        }
    }

    use super::*;

    #[test]
    fn pipe_schedule_table_covers_full_asme_b36_10m_and_b36_19m() {
        // Small bore DN 15..32 and large bore DN 750..900
        let dn15_40 = lookup_pipe(15, "40").expect("DN 15 Sch 40");
        assert!((dn15_40.od_m - 0.0213).abs() < 1e-9);
        assert!((dn15_40.wall_m - 0.00277).abs() < 1e-9);

        let dn15_xxs = lookup_pipe(15, "XXS").expect("DN 15 XXS");
        assert!((dn15_xxs.wall_m - 0.00747).abs() < 1e-9);

        let dn20_160 = lookup_pipe(20, "160").expect("DN 20 Sch 160");
        assert!((dn20_160.wall_m - 0.00554).abs() < 1e-9);

        let dn32_5s = lookup_pipe(32, "5S").expect("DN 32 Sch 5S");
        assert!((dn32_5s.wall_m - 0.00165).abs() < 1e-9);

        // DN 300+ distinguishes STD/40S (9.53 mm) from Sch 40 and XS/80S (12.70 mm) from Sch 80
        // ASME B36.10-2022 Table 2-1, NPS 12 Schedule 5.
        let sch5 = lookup_pipe(300, "5").unwrap();
        assert!((sch5.wall_m - 0.00396).abs() < 1e-9);
        assert!((sch5.id_m - (sch5.od_m - 2.0 * 0.00396)).abs() < 1e-9);
        let dn300_std = lookup_pipe(300, "STD").expect("DN 300 STD");
        let dn300_40s = lookup_pipe(300, "40S").expect("DN 300 40S");
        let dn300_40 = lookup_pipe(300, "40").expect("DN 300 40");
        assert!((dn300_std.wall_m - 0.00953).abs() < 1e-9);
        assert_eq!(dn300_std, dn300_40s);
        assert!((dn300_40.wall_m - 0.01031).abs() < 1e-9);

        let dn400_xs = lookup_pipe(400, "XS").expect("DN 400 XS");
        let dn400_80 = lookup_pipe(400, "Sch 80").expect("DN 400 Sch 80");
        assert!((dn400_xs.wall_m - 0.01270).abs() < 1e-9);
        assert!((dn400_80.wall_m - 0.02141).abs() < 1e-9);

        // DN 750 and DN 900
        let dn750_20 = lookup_pipe(750, "20").expect("DN 750 Sch 20");
        assert!((dn750_20.od_m - 0.762).abs() < 1e-9);
        assert!((dn750_20.wall_m - 0.01270).abs() < 1e-9);

        let dn900_40 = lookup_pipe(900, "40").expect("DN 900 Sch 40");
        assert!((dn900_40.od_m - 0.9144).abs() < 1e-9);
        assert!((dn900_40.wall_m - 0.01905).abs() < 1e-9);

        // Missing schedule in a size returns None
        assert!(lookup_pipe(50, "120").is_none());
        assert!(lookup_pipe(999, "40").is_none());

        // Every DN in STANDARD_DNS has at least STD and XS
        for &dn in STANDARD_DNS {
            assert!(lookup_pipe(dn, "STD").is_some(), "DN {dn} missing STD");
            assert!(lookup_pipe(dn, "XS").is_some(), "DN {dn} missing XS");
            assert!(!available_schedules(dn).is_empty());
        }
    }

    #[test]
    fn nps_dn_conversion_and_lookup_by_nps_round_trip() {
        assert_eq!(dn_from_nps(0.5), Some(15));
        assert_eq!(dn_from_nps(0.75), Some(20));
        assert_eq!(dn_from_nps(1.25), Some(32));
        assert_eq!(dn_from_nps(1.5), Some(40));
        assert_eq!(dn_from_nps(2.5), Some(65));
        assert_eq!(dn_from_nps(8.0), Some(200));
        assert_eq!(dn_from_nps(24.0), Some(600));
        assert_eq!(dn_from_nps(36.0), Some(900));
        assert_eq!(dn_from_nps(0.0), None);
        assert_eq!(dn_from_nps(-2.0), None);

        for &dn in STANDARD_DNS {
            let nps = nps_from_dn(dn).expect("every standard DN has an NPS");
            assert_eq!(dn_from_nps(nps), Some(dn));
        }

        let by_nps = lookup_pipe_by_nps(8.0, "40").expect("NPS 8 Sch 40");
        let by_dn = lookup_pipe(200, "40").expect("DN 200 Sch 40");
        assert_eq!(by_nps, by_dn);
    }

    #[test]
    fn flange_and_valve_catalog_matches_asme_b16_5_and_b16_10() {
        let wn150 = lookup_weld_neck_flange(150, 150).expect("WN #150 DN150");
        assert!((wn150.mass_kg - 11.7).abs() < 1e-12);
        assert!((wn150.hub_length_m.unwrap() - 0.087).abs() < 1e-12);

        let wn300 = lookup_flange(FlangeType::WeldNeck, 300, 250).expect("WN #300 DN250");
        assert!((wn300.mass_kg - 45.0).abs() < 1e-12);
        assert!((wn300.hub_length_m.unwrap() - 0.116).abs() < 1e-12);
        assert!((wn300.pair_mass_kg() - 90.0).abs() < 1e-12);
        assert!((wn300.pair_length_m().unwrap() - 0.232).abs() < 1e-12);

        let so150 = lookup_flange(FlangeType::SlipOn, 150, 100).expect("SO #150 DN100");
        assert!((so150.mass_kg - 5.9).abs() < 1e-12);
        assert!((so150.hub_length_m.unwrap() - 0.032).abs() < 1e-12);

        let bl600 = lookup_flange(FlangeType::Blind, 600, 600).expect("BL #600 DN600");
        assert!((bl600.mass_kg - 562.5).abs() < 1e-12);
        assert!(bl600.hub_length_m.is_none());

        // Valves
        let gate300 = lookup_valve(ValveType::Gate, 300, 200, None).expect("Gate #300 DN200");
        assert!((gate300.length_m - 0.419).abs() < 1e-12);
        assert_eq!(gate300.mass_kg, Some(173.0));

        let gate300_400 = lookup_valve(ValveType::Gate, 300, 400, None).expect("Gate #300 DN400");
        assert!((gate300_400.length_m - 0.838).abs() < 1e-12);
        assert_eq!(gate300_400.mass_kg, Some(802.0));

        let check300 = lookup_valve(ValveType::Check, 300, 200, None).expect("Check #300 DN200");
        assert!((check300.length_m - 0.533).abs() < 1e-12);
        assert_eq!(check300.mass_kg, Some(171.0));

        let globe300 = lookup_valve(ValveType::Globe, 300, 200, None).expect("Globe #300 DN200");
        assert!((globe300.length_m - 0.559).abs() < 1e-12);
        assert!(globe300.mass_kg.is_none());
        assert!(lookup_valve(ValveType::Globe, 300, 400, None).is_none());

        let ball_long = lookup_valve(ValveType::Ball, 300, 600, Some("long")).expect("Ball long");
        let ball_short =
            lookup_valve(ValveType::Ball, 300, 600, Some("short")).expect("Ball short");
        assert!((ball_long.length_m - 1.143).abs() < 1e-12);
        assert!((ball_short.length_m - 0.813).abs() < 1e-12);

        let ctrl150 = lookup_valve(ValveType::Control, 150, 100, None).expect("Control #150 DN100");
        assert!((ctrl150.length_m - 0.352).abs() < 1e-12);

        // Mass estimates
        assert_eq!(estimate_valve_mass_kg(ValveType::Gate, 150, 50), Some(14.0));
        assert!((estimate_valve_mass_kg(ValveType::Globe, 300, 200).unwrap() - 173.0 * 1.15).abs() < 1e-9);
        assert!((estimate_valve_mass_kg(ValveType::Ball, 150, 100).unwrap() - 32.0 * 0.85).abs() < 1e-9);
        assert!((estimate_valve_mass_kg(ValveType::Control, 300, 150).unwrap() - 107.0 * 1.60).abs() < 1e-9);
    }

    #[test]
    fn insulation_densities_and_mass_per_m() {
        assert_eq!(InsulationMaterial::CalciumSilicate.density_kg_m3(), 240.0);
        assert_eq!(InsulationMaterial::MineralWool.density_kg_m3(), 130.0);
        assert_eq!(InsulationMaterial::CellularGlass.density_kg_m3(), 120.0);
        assert_eq!(InsulationMaterial::Perlite.density_kg_m3(), 210.0);

        // DN 150 (OD = 0.1683 m), 50 mm mineral wool (130 kg/m³)
        let od: f64 = 0.1683;
        let t: f64 = 0.050;
        let rho = InsulationMaterial::MineralWool.density_kg_m3();
        let expected = 0.25 * PI * ((od + 2.0 * t).powi(2) - od.powi(2)) * rho;
        assert!((insulation_mass_per_m(od, t, rho) - expected).abs() < 1e-12);

        assert_eq!(insulation_mass_per_m(od, 0.0, rho), 0.0);
        assert_eq!(insulation_mass_per_m(od, -0.02, rho), 0.0);
        assert_eq!(insulation_mass_per_m(0.0, t, rho), 0.0);
    }

    #[test]
    fn b313_materials_tables_interpolation_and_backward_compatibility() {
        // Verify A106-B Table A-1M exact points and linear interpolation
        let a106 = MaterialSpec::a106_gr_b();
        assert_eq!(a106.allowable_mpa(-29.0), 138.0);
        assert_eq!(a106.allowable_mpa(250.0), 132.0);
        assert!((a106.allowable_mpa(282.0) - (132.0 - 6.0 * 32.0 / 50.0)).abs() < 1e-12);
        assert!((a106.allowable_mpa(400.0) - 95.1).abs() < 1e-12);
        assert!(a106.try_allowable_mpa(593.0).is_some());
        assert!(a106.try_allowable_mpa(600.0).is_none());
        assert_eq!(a106.sc_ambient_mpa(), 138.0);
        assert_eq!(a106.allowable_stress_mpa(282.0), a106.allowable_mpa(282.0));
        assert_eq!(a106.youngs_modulus_mpa(200.0), a106.modulus_mpa(200.0));
        assert_eq!(
            a106.thermal_strain_from_install(21.0, 282.0),
            a106.thermal_strain(21.0, 282.0)
        );

        // Verify Ea at 21 C matches B31.3 Table C-6M (202.28 GPa carbon, 195.24 GPa austenitic)
        assert!((a106.e_ambient() - (209.0 + (202.0 - 209.0) * 96.0 / 100.0) * 1000.0).abs() < 1e-6);
        let tp304 = MaterialSpec::a312_tp304();
        assert!((tp304.e_ambient() - (201.0 + (195.0 - 201.0) * 96.0 / 100.0) * 1000.0).abs() < 1e-6);
        assert!(a106.try_modulus_mpa(750.0).is_none());

        // Verify Table A-1M across all ported grades (matching materials.test.ts)
        assert_eq!(tp304.allowable_mpa(175.0), 134.0);
        assert!((tp304.allowable_mpa(187.5) - 131.5).abs() < 1e-12);
        assert!((tp304.allowable_mpa(550.0) - 95.5).abs() < 1e-12);

        assert_eq!(MaterialSpec::a106_gr_c().allowable_mpa(40.0), 161.0);
        assert!((MaterialSpec::a106_gr_c().allowable_mpa(425.0) - 83.8).abs() < 1e-12);
        assert!(MaterialSpec::a106_gr_c().try_allowable_mpa(430.0).is_none());
        assert!((MaterialSpec::a335_p11().allowable_mpa(500.0) - 73.7).abs() < 1e-12);
        assert!((MaterialSpec::a335_p22().allowable_mpa(500.0) - 80.9).abs() < 1e-12);
        assert!((MaterialSpec::a335_p5().allowable_mpa(450.0) - 103.0).abs() < 1e-12);
        assert!((MaterialSpec::a335_p9().allowable_mpa(475.0) - 98.3).abs() < 1e-12);
        assert_eq!(MaterialSpec::a335_p91().allowable_mpa(40.0), 195.0);
        assert!(MaterialSpec::a335_p91().try_allowable_mpa(650.0).is_none());
        assert!((MaterialSpec::a312_tp321().allowable_mpa(525.0) - 112.0).abs() < 1e-12);
        assert!((MaterialSpec::a312_tp347().allowable_mpa(550.0) - 97.6).abs() < 1e-12);
        assert_eq!(MaterialSpec::a312_tp304l().allowable_mpa(40.0), 115.0);
        assert_eq!(MaterialSpec::a312_tp316l().allowable_mpa(40.0), 115.0);

        // Verify chromium steel expansion & modulus groups
        assert!((MaterialSpec::a335_p5().equivalent_alpha(20.0, 300.0) - 0.0036 / 280.0).abs() < 1e-15);
        assert!((MaterialSpec::a335_p91().equivalent_alpha(20.0, 300.0) - 0.0033 / 280.0).abs() < 1e-15);
        assert_eq!(MaterialSpec::a335_p11().modulus_mpa(25.0), 204_000.0);
        assert_eq!(MaterialSpec::a335_p22().modulus_mpa(25.0), 210_000.0);
        assert_eq!(MaterialSpec::a335_p91().modulus_mpa(25.0), 213_000.0);
        assert_eq!(MaterialSpec::a106_gr_c().modulus_mpa(25.0), 201_000.0);
        assert_eq!(MaterialSpec::a335_p9().modulus_mpa(700.0), 153_000.0);

        // Yield strength Sy(T) decreases with temperature and matches ambient sy_mpa at 20 C
        for mat in MaterialSpec::all_standard() {
            assert!((mat.yield_strength_mpa(20.0) - mat.sy_mpa).abs() < 1e-9);
            assert!(mat.yield_strength_mpa(400.0) < mat.yield_strength_mpa(20.0));
        }

        // Custom material fallback preserved
        let custom = MaterialSpec {
            name: "Custom Alloy".into(),
            grade: MaterialGrade::Custom,
            e_ambient_mpa: 190_000.0,
            nu: 0.31,
            density_kg_m3: 8_200.0,
            alpha_per_c: 1.5e-5,
            sc_mpa: 150.0,
            sh_mpa: 120.0,
            sy_mpa: 250.0,
            product_form: None,
        };
        assert_eq!(custom.modulus_mpa(300.0), 190_000.0);
        assert_eq!(custom.allowable_mpa(20.0), 150.0);
        assert_eq!(custom.allowable_mpa(200.0), 120.0);
        assert_eq!(custom.yield_strength_mpa(300.0), 250.0);
        assert!((custom.thermal_strain(20.0, 120.0) - 1.5e-3).abs() < 1e-12);
    }

    /// ASME B31.3-2022 Table 302.3.5, read at tabulated columns and interpolated between them
    /// (General Note (e)); 1.0 below the tabulated range (General Note (a)).
    #[test]
    fn weld_strength_reduction_factor_follows_table_302_3_5() {
        let w = |m: MaterialSpec, t: f64| m.weld_strength_reduction_factor(t);
        assert_eq!(w(MaterialSpec::a106_gr_b(), 400.0), Some(1.0));
        assert_eq!(w(MaterialSpec::a106_gr_b(), 593.0), Some(1.0));
        assert_eq!(w(MaterialSpec::a106_gr_b(), 600.0), None);
        assert_eq!(w(MaterialSpec::a335_p11(), 427.0), Some(1.0));
        assert_eq!(w(MaterialSpec::a335_p22(), 566.0), Some(0.77));
        assert_eq!(w(MaterialSpec::a335_p5(), 649.0), Some(0.64));
        assert_eq!(w(MaterialSpec::a335_p9(), 650.0), None);
        let mid = w(MaterialSpec::a335_p22(), 496.0).unwrap();
        assert!((mid - (0.91 + 0.86) / 2.0).abs() < 1e-12, "{mid}");
        assert_eq!(w(MaterialSpec::a335_p91(), 482.0), Some(1.0));
        assert_eq!(w(MaterialSpec::a335_p91(), 538.0), Some(0.5));
        assert_eq!(w(MaterialSpec::a312_tp316(), 500.0), Some(1.0));
        assert_eq!(w(MaterialSpec::a312_tp304(), 816.0), Some(0.5));
        assert_eq!(w(MaterialSpec::a312_tp347(), 677.0), Some(0.73));
        let custom = MaterialSpec { grade: MaterialGrade::Custom, ..MaterialSpec::a106_gr_b() };
        assert_eq!(w(custom, 300.0), None);
    }

    /// B31.3-2022 Table A-1M tabulates one ambient allowable for "Min. Temp. to 40" °C, and a
    /// table grade keeps that value up to 40 °C. A `Custom` grade's S_c must hold over the
    /// same band: an installation at 70 °F (21.11 °C) is ambient, and S_c is the allowable at
    /// the minimum metal temperature of the cycle (§302.3.5(d)).
    #[test]
    fn custom_ambient_allowable_holds_up_to_40_c_like_table_a_1m() {
        let custom = MaterialSpec {
            name: "Custom".into(),
            grade: MaterialGrade::Custom,
            e_ambient_mpa: 203_395.0,
            nu: 0.292,
            density_kg_m3: 7_833.4,
            alpha_per_c: 1.3014e-5,
            sc_mpa: 137.90,
            sh_mpa: 119.28,
            sy_mpa: 241.0,
            product_form: None,
        };
        for t in [-29.0, 21.0, 21.11, 25.0, 40.0] {
            assert_eq!(custom.allowable_mpa(t), 137.90, "{t} C");
        }
        for t in [40.01, 65.0, 315.56] {
            assert_eq!(custom.allowable_mpa(t), 119.28, "{t} C");
        }
        // Table grades: the first tabulated temperature is the top of that band.
        let a106 = MaterialSpec::a106_gr_b();
        assert_eq!(a106.allowable_mpa(21.11), a106.allowable_mpa(40.0));
        assert_eq!(a106.allowable_mpa(-29.0), a106.allowable_mpa(40.0));
    }

    #[test]
    fn appendix_c_thermal_strain_uses_the_tabulated_linear_expansion() {
        // Table C-1M row B in mm/m, on opposite sides of the reference temperature.
        for (mat, cold, hot) in [
            (MaterialSpec::a106_gr_b(), -0.8, 5.3),
            (MaterialSpec::a335_p11(), -0.8, 5.3),
            (MaterialSpec::a335_p22(), -0.8, 5.3),
            (MaterialSpec::a335_p5(), -0.8, 5.0),
            (MaterialSpec::a335_p9(), -0.7, 4.6),
            (MaterialSpec::a312_tp316(), -1.0, 6.9),
        ] {
            assert!((mat.expansion_from_20c(-50.0) * 1000.0 - cold).abs() < 1e-12, "{}", mat.name);
            assert!((mat.thermal_strain(-50.0, 400.0) * 1000.0 - (hot - cold)).abs() < 1e-12, "{}", mat.name);
            assert!((mat.thermal_strain(400.0, -50.0) * 1000.0 + (hot - cold)).abs() < 1e-12, "{}", mat.name);
        }
        let carbon = MaterialSpec::a106_gr_b();
        assert!((carbon.expansion_from_20c(262.5) - 0.0032).abs() < 1e-12);
    }

    #[test]
    fn appendix_c_catalog_ambient_modulus_matches_the_21c_lookup() {
        for mat in MaterialSpec::all_standard() {
            assert!((mat.e_ambient_mpa - mat.modulus_mpa(21.0)).abs() < 1e-9, "{}", mat.name);
        }
    }

    #[test]
    fn table_304_1_1_y_coefficient_ferritic_and_austenitic() {
        let cs = MaterialSpec::a106_gr_b();
        assert_eq!(cs.y_coeff(20.0), 0.4);
        assert_eq!(cs.y_coeff(482.0), 0.4);
        assert!((cs.y_coeff(496.0) - 0.45).abs() < 1e-12);
        assert_eq!(cs.y_coeff(510.0), 0.5);
        assert!((cs.y_coeff(524.0) - 0.6).abs() < 1e-12);
        assert_eq!(cs.y_coeff(538.0), 0.7);
        assert_eq!(cs.y_coeff(600.0), 0.7);

        let ss = MaterialSpec::a312_tp316();
        assert_eq!(ss.y_coeff(20.0), 0.4);
        assert_eq!(ss.y_coeff(538.0), 0.4);
        assert_eq!(ss.y_coeff(566.0), 0.4);
        assert_eq!(ss.y_coeff(593.0), 0.5);
        assert!((ss.y_coeff(607.0) - 0.6).abs() < 1e-12);
        assert_eq!(ss.y_coeff(621.0), 0.7);
        assert_eq!(ss.y_coeff(750.0), 0.7);
    }

    #[test]
    fn fuzzy_from_name_resolves_standard_designations() {
        assert_eq!(MaterialSpec::from_name("A106-B").unwrap().grade, MaterialGrade::A106GrB);
        assert_eq!(MaterialSpec::from_name("ASTM A106 Gr. B").unwrap().grade, MaterialGrade::A106GrB);
        assert_eq!(MaterialSpec::from_name("SA-106 Grade C").unwrap().grade, MaterialGrade::A106GrC);
        assert_eq!(MaterialSpec::from_name("ASTM A53 Gr. B (smls. & ERW)").unwrap().grade, MaterialGrade::A53GrB);
        assert_eq!(MaterialSpec::from_name("A333-6").unwrap().grade, MaterialGrade::A333Gr6);
        assert_eq!(MaterialSpec::from_name("A335-P11").unwrap().grade, MaterialGrade::A335P11);
        assert_eq!(MaterialSpec::from_name("SA335 P22").unwrap().grade, MaterialGrade::A335P22);
        assert_eq!(MaterialSpec::from_name("P5").unwrap().grade, MaterialGrade::A335P5);
        assert_eq!(MaterialSpec::from_name("P9").unwrap().grade, MaterialGrade::A335P9);
        assert_eq!(MaterialSpec::from_name("ASTM A335 P91 (<= 75 mm)").unwrap().grade, MaterialGrade::A335P91);
        assert_eq!(MaterialSpec::from_name("TP304").unwrap().grade, MaterialGrade::A312Tp304);
        assert_eq!(MaterialSpec::from_name("304L").unwrap().grade, MaterialGrade::A312Tp304L);
        assert_eq!(MaterialSpec::from_name("ASTM A312 TP316").unwrap().grade, MaterialGrade::A312Tp316);
        assert_eq!(MaterialSpec::from_name("A312-TP316L").unwrap().grade, MaterialGrade::A312Tp316L);
        assert_eq!(MaterialSpec::from_name("ASTM A312 TP321 (wld., or smls. <= 10 mm)").unwrap().grade, MaterialGrade::A312Tp321);
        assert_eq!(MaterialSpec::from_name("A312-TP347").unwrap().grade, MaterialGrade::A312Tp347);
        assert_eq!(MaterialSpec::from_name("API 5L Gr. B").unwrap().grade, MaterialGrade::Api5LGrB);
        assert_eq!(MaterialSpec::from_name("API 5L X52").unwrap().grade, MaterialGrade::Api5LX52);
        assert!(MaterialSpec::from_name("Unobtainium-99").is_none());
        assert!(MaterialSpec::from_name("   ").is_none());

        // Round-trip every built-in material's own name
        for mat in MaterialSpec::all_standard() {
            let parsed = MaterialSpec::from_name(&mat.name)
                .unwrap_or_else(|| panic!("failed to parse '{}'", mat.name));
            assert_eq!(parsed.grade, mat.grade);
        }
    }

    /// API 5L X52 is grade L360 (Table A-1M Note (63)); PSL 1 is line 57 of the carbon steel
    /// pipe: Su 460 MPa, S = 153 MPa to the 300 °C column, maximum 260 °C, minimum curve A.
    #[test]
    fn api5l_x52_follows_table_a1m_l360_psl1() {
        let x52 = MaterialSpec::api5l_x52();
        for t in [40.0, 100.0, 200.0, 250.0, 260.0] {
            assert_eq!(x52.allowable_mpa(t), 153.0, "{t} °C");
        }
        assert!(x52.try_allowable_mpa(260.0).is_some());
        assert!(x52.try_allowable_mpa(261.0).is_none());
        assert_eq!(x52.tensile_strength_mpa(), Some(460.0));
        assert_eq!(x52.temperature_limits_c(0.010), Some((-8.0, 260.0)));
        assert_eq!(MaterialSpec::api5l_gr_b().tensile_strength_mpa(), Some(415.0));
    }

    /// Minimum temperatures of Table A-1M: a letter is a curve of Table 323.2.2A, read at the
    /// nominal wall; a number is used as is.
    #[test]
    fn minimum_temperatures_follow_table_323_2_2a_curves() {
        let a106 = MaterialSpec::a106_gr_b();
        assert_eq!(a106.temperature_limits_c(0.00711), Some((-29.0, 593.0)));
        assert_eq!(a106.temperature_limits_c(0.0127), Some((-29.0, 593.0)));
        let (t_min, _) = a106.temperature_limits_c(0.01748).unwrap();
        assert!((t_min - (-17.0 + 4.0 * (17.48 - 15.9) / 1.6)).abs() < 1e-9, "{t_min}");
        let t_min = |m: MaterialSpec, wall_m: f64| m.temperature_limits_c(wall_m).unwrap().0;
        assert!((t_min(a106.clone(), 0.0254) - 1.0).abs() < 1e-9);
        assert!((t_min(MaterialSpec::a106_gr_c(), 0.0254) - 1.0).abs() < 1e-9);
        assert!((t_min(MaterialSpec::a53_gr_b(), 0.0191) - (-9.0)).abs() < 1e-9);
        assert!((t_min(MaterialSpec::api5l_x52(), 0.0127) - 0.0).abs() < 1e-9);
        // Numeric minimums do not depend on the wall.
        assert_eq!(MaterialSpec::a333_gr_6().temperature_limits_c(0.03), Some((-46.0, 593.0)));
        assert_eq!(MaterialSpec::a335_p91().temperature_limits_c(0.03), Some((-29.0, 649.0)));
        assert_eq!(MaterialSpec::a312_tp316l().temperature_limits_c(0.03), Some((-254.0, 816.0)));
    }
}
