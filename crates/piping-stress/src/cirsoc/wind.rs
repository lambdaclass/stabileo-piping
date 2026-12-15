//! CIRSOC 102 (2025) velocity pressure and circular pipe drag.

use std::collections::BTreeMap;

use dedaliano_engine::solver::linear::solve_3d;
use piping_ir::{EdgeId, EdgeKind, OperatingCondition, PipingNetwork};
use serde::{Deserialize, Serialize};

use super::{linear_options, positive, tables::city_speeds};
use crate::compiler::compile_network;
use crate::occasional::{
    contact_sustained_cases, evaluate_occasional_with_sus, transverse_wind_load, OccasionalStressResult, WindDirection,
    WindExposure, DEFAULT_OCCASIONAL_K_FACTOR,
};
use crate::StressOptions;

/// §1.14, Table 1.14-1 and the Fig. 1.5-1D city table.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum CirsocWindRisk {
    I,
    II,
    III,
    IV,
}

impl CirsocWindRisk {
    /// Fig. 1.5-1D city table (basic 3-second gust, in m/s).
    pub fn city_speed_m_s(self, city: &str) -> Result<f64, String> {
        let speeds = city_speeds(city).ok_or_else(|| {
            format!("City {city:?} is unavailable in CIRSOC 102 Fig. 1.5-1D; enter speedMS")
        })?;
        let column = match self {
            Self::I => 0,
            Self::II => 1,
            Self::III | Self::IV => 2,
        };
        Ok(speeds[column])
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum CirsocPipeSurface {
    #[default]
    Smooth,
    ModeratelyRough,
}

/// Override the physical exposed member geometry when a network edge represents
/// only a portion of a continuous wind member.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CirsocWindMember {
    pub span_m: f64,
    /// Global Z of the centroid of projected area (m). Defaults to edge midpoint.
    pub centroid_z_m: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CirsocWindSpec {
    /// Supply exactly one of a Fig. 1.5-1D city or a site/category-specific V.
    pub city: Option<String>,
    #[serde(rename = "speedMS")]
    pub speed_m_s: Option<f64>,
    pub risk_category: CirsocWindRisk,
    pub exposure: WindExposure,
    #[serde(default)]
    pub direction: WindDirection,
    #[serde(default)]
    pub ground_z_m: f64,
    /// Site altitude above mean sea level (m). Omit to use Ke = 1 (§1.12).
    pub terrain_altitude_m: Option<f64>,
    /// Project topographic factor from Fig. 1.8-1 and (1.8-1), default 1.
    pub kzt: Option<f64>,
    /// Project gust-effect factor from §1.9, default 0.85 for rigid members.
    pub gust_factor_g: Option<f64>,
    #[serde(default)]
    pub surface: CirsocPipeSurface,
    #[serde(default)]
    pub members: BTreeMap<EdgeId, CirsocWindMember>,
    pub k_factor: Option<f64>,
}

impl CirsocWindSpec {
    pub fn basic_speed_m_s(&self) -> Result<f64, String> {
        match (&self.city, self.speed_m_s) {
            (Some(city), None) => self.risk_category.city_speed_m_s(city),
            (None, Some(speed)) => {
                positive(speed, "CIRSOC speedMS")?;
                Ok(speed)
            }
            _ => Err("Supply exactly one wind speed input: city or speedMS".into()),
        }
    }
}

/// CIRSOC 102 (2025), Table 1.9-1. These parameters serve both Kz (§1.13)
/// and the 3-second gust exponent in Annex I.2.
fn exposure_parameters(exposure: WindExposure) -> (f64, f64) {
    match exposure {
        WindExposure::B => (7.5, 1000.0),
        WindExposure::C => (9.8, 750.0),
        WindExposure::D => (11.5, 590.0),
    }
}

/// Table 1.13-1 note 1, including the 5 m floor and gradient-height cap.
pub fn cirsoc_wind_kz(exposure: WindExposure, height_m: f64) -> Result<f64, String> {
    if !(0.0..=1000.0).contains(&height_m) {
        return Err(
            "CIRSOC 102 Table 1.13-1 wind height must be in [0, 1000] m above ground".into(),
        );
    }
    let (alpha, zg) = exposure_parameters(exposure);
    Ok(2.41 * (height_m.clamp(5.0, zg) / zg).powf(2.0 / alpha))
}

/// CIRSOC 102 (2025), Table 1.12-1, note 2. Separate from Annex I's
/// identically named slenderness factor.
pub fn cirsoc_wind_altitude_factor(altitude_m: f64) -> Result<f64, String> {
    if !altitude_m.is_finite() {
        return Err("CIRSOC terrainAltitudeM must be finite".into());
    }
    let ke = (-0.000_119 * altitude_m).exp();
    positive(ke, "CIRSOC altitude factor Ke")?;
    Ok(ke)
}

/// CIRSOC 102 (2025), §1.8.2, (1.8-1), using factors from Figure 1.8-1.
pub fn cirsoc_wind_topographic_factor(k1: f64, k2: f64, k3: f64) -> Result<f64, String> {
    if [k1, k2, k3].iter().any(|k| !k.is_finite() || *k < 0.0) {
        return Err(
            "CIRSOC topographic factors K1, K2 and K3 must be finite and nonnegative".into(),
        );
    }
    let kzt = (1.0 + k1 * k2 * k3).powi(2);
    positive(kzt, "CIRSOC topographic factor Kzt")?;
    Ok(kzt)
}

// Table 1.6-1 gives Kd = 1.00 for round members. §1.6 ties the
// directionality reduction to Appendix B, so use the full load for B31.3.
const PIPE_KD: f64 = 1.0;

/// CIRSOC 102 (2025) (1.13-1), pressure in Pa for the B31.3 pipe check.
pub fn cirsoc_wind_velocity_pressure_pa(
    exposure: WindExposure,
    height_m: f64,
    speed_m_s: f64,
    kzt: f64,
    altitude_factor: f64,
) -> Result<f64, String> {
    positive(speed_m_s, "CIRSOC speedMS")?;
    positive(altitude_factor, "CIRSOC altitude factor Ke")?;
    if !kzt.is_finite() || kzt < 1.0 {
        return Err("CIRSOC topographic factor Kzt must be finite and at least 1".into());
    }
    let kz = cirsoc_wind_kz(exposure, height_m)?;
    let pressure = 0.613 * kz * kzt * PIPE_KD * altitude_factor * speed_m_s.powi(2);
    positive(pressure, "CIRSOC velocity pressure qz")?;
    Ok(pressure)
}

/// CIRSOC 102 (2025), Tables I.1, I.5 and I.6. Inputs are Vz × b (m²/s)
/// and λ/b, with b equal to the exposed outer diameter for a circular pipe.
/// Returns (Cf, slenderness Ke). Annex I.1 starts at λ/b = 8. At λ/b ≥ 40,
/// use the infinitely slender pipe coefficients of §I.6 with Ke = 1.
pub fn cirsoc_pipe_wind_coefficients(
    surface: CirsocPipeSurface,
    vz_b_m2_s: f64,
    slenderness: f64,
) -> Result<(f64, f64), String> {
    if !vz_b_m2_s.is_finite() || vz_b_m2_s < 0.0 {
        return Err("CIRSOC Vz times diameter must be finite and nonnegative".into());
    }
    if !slenderness.is_finite() || slenderness < 8.0 {
        return Err("CIRSOC 102 Annex I pipe wind method requires finite span/diameter ≥ 8".into());
    }
    if slenderness >= 40.0 {
        let cf = match (vz_b_m2_s < 0.6, surface) {
            (true, _) => 1.2,
            (false, CirsocPipeSurface::Smooth) => 0.5,
            (false, CirsocPipeSurface::ModeratelyRough) => 0.7,
        };
        return Ok((cf, 1.0));
    }
    let cf = match surface {
        CirsocPipeSurface::Smooth => 1.2 - 0.6 * ((vz_b_m2_s - 4.0) / 6.0).clamp(0.0, 1.0),
        CirsocPipeSurface::ModeratelyRough => 1.2,
    };
    let slenderness_factor = if slenderness <= 14.0 {
        0.7 + 0.1 * (slenderness - 8.0) / 6.0
    } else if slenderness <= 30.0 {
        0.8 + 0.1 * (slenderness - 14.0) / 16.0
    } else {
        0.9 + 0.1 * (slenderness - 30.0) / 10.0
    };
    Ok((cf, slenderness_factor))
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CirsocPipeWindLoad {
    pub height_m: f64,
    pub diameter_m: f64,
    pub span_m: f64,
    pub qz_pa: f64,
    #[serde(rename = "vzMS")]
    pub vz_m_s: f64,
    pub cf: f64,
    pub slenderness_factor: f64,
    pub line_load_n_m: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CirsocWindResult {
    #[serde(flatten)]
    pub stress: OccasionalStressResult,
    #[serde(rename = "speedMS")]
    pub speed_m_s: f64,
    pub risk_category: CirsocWindRisk,
    pub kd: f64,
    pub altitude_factor: f64,
    pub kzt: f64,
    pub gust_factor_g: f64,
    pub pipe_loads: BTreeMap<EdgeId, CirsocPipeWindLoad>,
}

/// CIRSOC 102 (2025), (1.13-1) and (I.1) with projected area Af = D × λ.
/// For each pipe edge apply cross-flow drag on the insulated diameter, with
/// dynamic pressure and Cf evaluated at the member centroid (§I.1 and §I.2).
/// The result checks linear B31.3 occasional stress using the full pipe wind action.
pub fn solve_cirsoc_wind(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    spec: &CirsocWindSpec,
    opts: &StressOptions,
) -> Result<CirsocWindResult, String> {
    let speed_m_s = spec.basic_speed_m_s()?;
    let altitude_factor = spec
        .terrain_altitude_m
        .map(cirsoc_wind_altitude_factor)
        .transpose()?
        .unwrap_or(1.0);
    let kzt = spec.kzt.unwrap_or(1.0);
    let gust_factor_g = spec.gust_factor_g.unwrap_or(0.85);
    let k_factor = spec.k_factor.unwrap_or(DEFAULT_OCCASIONAL_K_FACTOR);
    positive(gust_factor_g, "CIRSOC gustFactorG")?;
    positive(k_factor, "B31.3 occasional kFactor")?;
    if !spec.ground_z_m.is_finite() {
        return Err("CIRSOC groundZM must be finite".into());
    }
    for &id in spec.members.keys() {
        if !net
            .edge(id)
            .is_some_and(|edge| matches!(edge.kind, EdgeKind::Pipe { .. }))
        {
            return Err(format!("CIRSOC wind member {id} must refer to a pipe edge"));
        }
    }

    let compiled = compile_network(net, cond, &linear_options(opts))?;
    let mut pipe_loads = BTreeMap::new();
    let (alpha, _) = exposure_parameters(spec.exposure);
    for edge in &compiled.edges {
        let pipe = net
            .edge(edge.edge_id)
            .ok_or_else(|| format!("Missing edge {}", edge.edge_id))?;
        let EdgeKind::Pipe {
            insulation_thickness_m,
            ..
        } = pipe.kind
        else {
            continue;
        };

        let insulation = net
            .stress_data
            .sections
            .get(&edge.edge_id)
            .map_or(insulation_thickness_m, |section| {
                section.insulation_thickness_m
            });
        let diameter_m = edge.dims.od_m + 2.0 * insulation.max(0.0);
        let from = net
            .node(pipe.from)
            .ok_or_else(|| format!("Missing node {}", pipe.from))?
            .position;
        let to = net
            .node(pipe.to)
            .ok_or_else(|| format!("Missing node {}", pipe.to))?
            .position;
        let member = spec.members.get(&edge.edge_id);
        let span_m = member.map_or_else(
            || {
                (to[0] - from[0])
                    .hypot(to[1] - from[1])
                    .hypot(to[2] - from[2])
            },
            |member| member.span_m,
        );
        let centroid_z_m = member
            .and_then(|member| member.centroid_z_m)
            .unwrap_or((from[2] + to[2]) / 2.0);
        let height_m = centroid_z_m - spec.ground_z_m;
        let qz_pa = cirsoc_wind_velocity_pressure_pa(
            spec.exposure,
            height_m,
            speed_m_s,
            kzt,
            altitude_factor,
        )
        .map_err(|error| format!("Pipe edge {}: {error}", edge.edge_id))?;
        let vz_m_s = (height_m / 10.0).powf(1.0 / alpha) * speed_m_s;
        let (cf, slenderness_factor) =
            cirsoc_pipe_wind_coefficients(spec.surface, vz_m_s * diameter_m, span_m / diameter_m)
                .map_err(|error| format!("Pipe edge {}: {error}", edge.edge_id))?;
        let line_load_n_m = qz_pa * gust_factor_g * cf * slenderness_factor * diameter_m;
        positive(line_load_n_m, "CIRSOC pipe wind line load")?;
        pipe_loads.insert(
            edge.edge_id,
            CirsocPipeWindLoad {
                height_m,
                diameter_m,
                span_m,
                qz_pa,
                vz_m_s,
                cf,
                slenderness_factor,
                line_load_n_m,
            },
        );
    }
    if pipe_loads.is_empty() {
        return Err("CIRSOC wind requires at least one circular pipe edge".into());
    }

    let wind_dir = spec.direction.unit_vector();
    let loads = compiled
        .elements
        .iter()
        .filter(|meta| !compiled.is_rigid_length(meta.solver_element_id))
        .filter_map(|meta| {
            let pipe = pipe_loads.get(&meta.edge_id)?;
            let element = compiled
                .sus_input
                .elements
                .get(&meta.solver_element_id.to_string())?;
            let ni = compiled.sus_input.nodes.get(&element.node_i.to_string())?;
            let nj = compiled.sus_input.nodes.get(&element.node_j.to_string())?;
            transverse_wind_load(
                meta.solver_element_id,
                [ni.x, ni.y, ni.z],
                [nj.x, nj.y, nj.z],
                wind_dir,
                pipe.line_load_n_m * 1e-3,
            )
        })
        .collect();
    let sus = solve_3d(&compiled.sus_input)?;
    let mut warnings = compiled.warnings.clone();
    let contact_sus = contact_sustained_cases(net, cond, opts, &compiled, &mut warnings)?;
    let contact = crate::occasional::ContactOccasional::prepare(net, cond, opts, &compiled, &mut warnings)?;
    let stress = evaluate_occasional_with_sus(
        &compiled,
        contact.as_ref(),
        &sus,
        &contact_sus,
        net,
        opts,
        format!(
            "CIRSOC 102-2025 wind {} ({speed_m_s:.1} m/s, Exp {:?})",
            spec.direction.as_str(),
            spec.exposure
        ),
        k_factor,
        loads,
        warnings,
    )?;
    Ok(CirsocWindResult {
        stress,
        speed_m_s,
        risk_category: spec.risk_category,
        kd: PIPE_KD,
        altitude_factor,
        kzt,
        gust_factor_g,
        pipe_loads,
    })
}
