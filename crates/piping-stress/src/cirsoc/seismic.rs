//! INPRES-CIRSOC 103, Parte I (2018), seismic loads and elastic spectrum.

use std::collections::{HashMap, HashSet};

use dedaliano_engine::solver::linear::solve_3d;
use piping_ir::{EdgeKind, OperatingCondition, PipingNetwork};
use serde::{Deserialize, Serialize};

pub use super::tables::seismic_zone;
use super::{linear_options, positive};
use crate::compiler::compile_network;
use crate::dynamics::{
    solve_response_spectrum_with, ModalCombinationRule, ModalOptions, ResponseSpectrumResult,
    ResponseSpectrumSpec,
};
use crate::occasional::{
    element_midpoint_z, contact_sustained_cases, evaluate_occasional_with_sus, global_element_distributed_load,
    OccasionalStressResult, DEFAULT_OCCASIONAL_K_FACTOR,
};
use crate::StressOptions;

const ZONE_AS_G: [f64; 4] = [0.08, 0.15, 0.25, 0.35];
const DUCTILE_PIPE_AP: f64 = 2.5;
const DUCTILE_PIPE_RP: f64 = 6.0;

/// INPRES-CIRSOC 103-I (2018), Table 2.2.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum CirsocSoil {
    SA,
    SB,
    SC,
    SD,
    SE,
    SF,
}

/// INPRES-CIRSOC 103-I (2018), §2.4.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum CirsocSeismicGroup {
    Ao,
    A,
    B,
    C,
}

impl CirsocSeismicGroup {
    /// Structural risk factor from §§2.4.1–2.4.4.
    pub fn gamma_r(self) -> f64 {
        match self {
            Self::Ao => 1.5,
            Self::A => 1.3,
            Self::B => 1.0,
            Self::C => 0.8,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CirsocSeismicLocation {
    pub province: String,
    pub department: String,
}

/// Supply exactly one hazard source. The optional acceleration selects an
/// exact Table 3.1 zone, and the location selects an unambiguous Annex A department.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CirsocSeismicSite {
    pub zone: Option<u8>,
    pub as_g: Option<f64>,
    pub location: Option<CirsocSeismicLocation>,
    pub soil: CirsocSoil,
}

impl CirsocSeismicSite {
    pub fn resolve_zone(&self) -> Result<u8, String> {
        if self.soil == CirsocSoil::SF {
            return Err(
                "INPRES-CIRSOC 103-I Table 2.2: soil SF requires a site-specific study".into(),
            );
        }
        match (self.zone, self.as_g, &self.location) {
            (Some(zone @ 0..=4), None, None) => Ok(zone),
            (Some(zone), None, None) => Err(format!("CIRSOC seismic zone must be 0–4, got {zone}")),
            (None, Some(as_g), None) => ZONE_AS_G
                .iter()
                .zip(1..=4)
                .find(|(value, _)| (*value - as_g).abs() <= 1e-9)
                .map(|(_, zone)| zone)
                .ok_or_else(|| "asG must be a Table 3.1 value (0.08, 0.15, 0.25 or 0.35 g)".into()),
            (None, None, Some(location)) => seismic_zone(&location.province, &location.department),
            _ => Err("Supply exactly one seismic site input: zone, asG or location".into()),
        }
    }

    /// Table 3.1 and Table 3.2, with [3.11]–[3.14]. Zone 0 has no tabulated spectrum.
    pub fn design_coefficients(&self) -> Result<CirsocSeismicCoefficients, String> {
        let zone = self.resolve_zone()?;
        self.coefficients_for_zone(zone)
    }

    fn coefficients_for_zone(&self, zone: u8) -> Result<CirsocSeismicCoefficients, String> {
        // Table 3.1 rows are spectral types 1, 2 and 3, in increasing zone order.
        const CA_CV: [[(f64, f64); 4]; 3] = [
            [(0.09, 0.13), (0.18, 0.25), (0.29, 0.39), (0.37, 0.51)],
            [(0.12, 0.18), (0.22, 0.32), (0.32, 0.47), (0.40, 0.59)],
            [(0.19, 0.26), (0.30, 0.50), (0.35, 0.74), (0.36, 0.90)],
        ];
        let spectral_type = match self.soil {
            CirsocSoil::SA | CirsocSoil::SB | CirsocSoil::SC => 1,
            CirsocSoil::SD => 2,
            CirsocSoil::SE => 3,
            CirsocSoil::SF => {
                return Err(
                    "INPRES-CIRSOC 103-I Table 2.2: soil SF requires a site-specific study".into(),
                )
            }
        };
        if zone == 0 {
            return Err(
                "INPRES-CIRSOC 103-I Tables 3.1 and 3.2 give no coefficients for Zone 0".into(),
            );
        }

        let index = usize::from(zone - 1);
        let (ca, cv_table) = CA_CV[usize::from(spectral_type - 1)][index];
        // Zones 3 and 4 explicitly carry Na = 1 and Nv = 1.2 in Table 3.1.
        let cv = if zone >= 3 { cv_table * 1.2 } else { cv_table };
        let t2_s = cv / (2.5 * ca);
        Ok(CirsocSeismicCoefficients {
            zone,
            spectral_type,
            as_g: ZONE_AS_G[index],
            ca,
            cv,
            t1_s: 0.2 * t2_s,
            t2_s,
            t3_s: [3.0, 5.0, 8.0, 13.0][index],
        })
    }
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CirsocSeismicCoefficients {
    pub zone: u8,
    pub spectral_type: u8,
    pub as_g: f64,
    pub ca: f64,
    pub cv: f64,
    pub t1_s: f64,
    pub t2_s: f64,
    pub t3_s: f64,
}

impl CirsocSeismicCoefficients {
    /// Horizontal elastic design spectrum §3.5.1 [3.1]–[3.4], or [3.5]–[3.9]
    /// for damping below 5%. Damping is entered as a ratio, ξ in [3.9] is in percent.
    pub fn spectral_acceleration_g(self, period_s: f64, damping_ratio: f64) -> Result<f64, String> {
        if !period_s.is_finite() || period_s < 0.0 {
            return Err("Spectrum period must be finite and nonnegative".into());
        }
        Ok(self.spectral_ordinate(period_s, damping_factor(damping_ratio)?))
    }

    fn spectral_ordinate(self, period_s: f64, fa: f64) -> f64 {
        if period_s <= self.t1_s {
            self.ca * (1.0 + (2.5 * fa - 1.0) * period_s / self.t1_s)
        } else if period_s <= self.t2_s {
            2.5 * fa * self.ca
        } else if period_s <= self.t3_s {
            fa * self.cv / period_s
        } else {
            fa * self.cv * self.t3_s / period_s.powi(2)
        }
    }
}

fn damping_factor(damping_ratio: f64) -> Result<f64, String> {
    if !(0.0..=0.05).contains(&damping_ratio) {
        return Err(
            "INPRES-CIRSOC 103-I §3.5.1 supports damping ratios from 0 to 0.05 here".into(),
        );
    }
    Ok((7.0 / (2.0 + 100.0 * damping_ratio)).sqrt())
}

/// One vertical load sense. §6.3 [6.15]/[6.16] are alternatives to the
/// permanent-weight vertical action of §3.5.2 [3.10] for a sensitive component.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum CirsocVerticalSeismic {
    #[default]
    None,
    PermanentUp,
    PermanentDown,
    SensitiveUp,
    SensitiveDown,
}

impl CirsocVerticalSeismic {
    /// Signed vertical line load in global Z (positive up).
    fn line_load(self, ca: f64, gamma_r: f64, d: f64, wi: f64) -> f64 {
        match self {
            Self::None => 0.0,
            Self::PermanentUp => ca * gamma_r * d / 2.0,
            Self::PermanentDown => -ca * gamma_r * d / 2.0,
            Self::SensitiveUp => ca * wi,
            Self::SensitiveDown => -ca * gamma_r * wi,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CirsocSeismicSpec {
    pub site: CirsocSeismicSite,
    pub group: CirsocSeismicGroup,
    /// Height H above the §3.4 reference level (m).
    pub structure_height_m: f64,
    /// Global Z of the §3.4 reference level (m).
    #[serde(default)]
    pub reference_z_m: f64,
    /// Life safety or hazardous contents per §10.2.1(a)/(b). Group Ao always uses Ip = 1.5.
    #[serde(default)]
    pub high_importance: bool,
    /// Table 10.2 item 13 defaults to Rp = 6. A lower value is allowed under §10.2.3.
    pub response_modification_rp: Option<f64>,
    #[serde(default)]
    pub vertical: CirsocVerticalSeismic,
    /// Include modeled contents in permanent weight D for [3.10].
    #[serde(default)]
    pub contents_permanent: bool,
    pub k_factor: Option<f64>,
}

/// INPRES-CIRSOC 103-I (2018) §10.2 and Table 10.2 item 13, for ductile piping.
#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CirsocPipeFactors {
    pub ap: f64,
    pub rp: f64,
    pub ip: f64,
}

impl CirsocPipeFactors {
    /// §§10.2.1–10.2.3, Table 10.2 item 13.
    pub fn ductile(spec: &CirsocSeismicSpec) -> Result<Self, String> {
        if spec.group == CirsocSeismicGroup::C {
            return Err(
                "INPRES-CIRSOC 103-I §10.1 excludes Group C from the component procedure".into(),
            );
        }
        let rp = spec.response_modification_rp.unwrap_or(DUCTILE_PIPE_RP);
        if !(1.0..=DUCTILE_PIPE_RP).contains(&rp) {
            return Err("Ductile pipe responseModificationRp must be in [1, 6]".into());
        }
        Ok(Self {
            ap: DUCTILE_PIPE_AP,
            rp,
            ip: if spec.high_importance || spec.group == CirsocSeismicGroup::Ao {
                1.5
            } else {
                1.0
            },
        })
    }

    /// Fp/Wp from [10.1]–[10.4]. Height ratio is z/H above the reference level.
    pub fn horizontal_fp_wp(self, ca: f64, height_ratio: f64) -> Result<f64, String> {
        let height_ratio = validate_height_ratio(height_ratio)?;
        let ca_ip = ca * self.ip;
        positive(4.0 * ca_ip, "CIRSOC upper Cpk limit")?;
        let fhk = 1.0 + 2.0 * height_ratio;
        Ok((ca_ip * self.ap * fhk / self.rp).clamp(0.75 * ca_ip, 4.0 * ca_ip))
    }
}

fn validate_height_ratio(ratio: f64) -> Result<f64, String> {
    // Allow roundoff at the reference and roof levels.
    if !(-1e-9..=1.0 + 1e-9).contains(&ratio) {
        return Err(format!(
            "CIRSOC piping must lie between the reference level and H; z/H = {ratio}"
        ));
    }
    Ok(ratio.clamp(0.0, 1.0))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CirsocSeismicResult {
    #[serde(flatten)]
    pub stress: OccasionalStressResult,
    pub zone: u8,
    pub zone0_exempt: bool,
    pub coefficients: Option<CirsocSeismicCoefficients>,
    pub gamma_r: f64,
    pub component_factors: CirsocPipeFactors,
    pub direction_xy: [f64; 2],
    pub vertical: CirsocVerticalSeismic,
}

/// Check one seismic direction under B31.3 §302.3.6. Chapter 10 horizontal
/// inertia uses the modeled working weight Wp of the pipe and its inline valves.
/// Pump equipment falls under a separate row of Table 10.2. [3.10] uses D.
/// For §6.3 the modeled working weight represents Wi, with all modeled contents
/// participating. The structural load factors [3.16]/[3.17] are kept out of
/// the piping check, and the wind load case is separate (§3.7.4).
pub fn solve_cirsoc_seismic(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    spec: &CirsocSeismicSpec,
    direction_xy: [f64; 2],
    opts: &StressOptions,
) -> Result<CirsocSeismicResult, String> {
    if !net
        .edges
        .iter()
        .any(|edge| matches!(edge.kind, EdgeKind::Pipe { .. }))
    {
        return Err("CIRSOC seismic requires at least one ductile pipe edge".into());
    }
    let zone = spec.site.resolve_zone()?;
    let factors = CirsocPipeFactors::ductile(spec)?;
    positive(spec.structure_height_m, "CIRSOC structureHeightM")?;
    if !spec.reference_z_m.is_finite() {
        return Err("CIRSOC referenceZM elevation must be finite".into());
    }
    let k_factor = spec.k_factor.unwrap_or(DEFAULT_OCCASIONAL_K_FACTOR);
    positive(k_factor, "B31.3 occasional kFactor")?;
    let norm = direction_xy[0].hypot(direction_xy[1]);
    positive(norm, "CIRSOC seismic direction norm")?;
    let direction_xy = direction_xy.map(|component| component / norm);

    let coefficients = if zone == 0 {
        // §2.5.2(b) height criterion. The other exemptions depend on the host
        // building's storeys or wind verification, and Ao needs a site demand.
        if spec.group == CirsocSeismicGroup::Ao || spec.structure_height_m > 12.0 {
            return Err("Zone 0 seismic demand is unverified: INPRES-CIRSOC 103-I §2.5.2 requires a host-structure assessment for Group Ao or H > 12 m".into());
        }
        None
    } else {
        Some(spec.site.coefficients_for_zone(zone)?)
    };

    let gamma_r = spec.group.gamma_r();
    let compiled = compile_network(net, cond, &linear_options(opts))?;
    let mut warnings = compiled.warnings.clone();
    let pumps: HashSet<_> = net
        .edges
        .iter()
        .filter_map(|edge| matches!(edge.kind, EdgeKind::Pump { .. }).then_some(edge.id))
        .collect();
    if coefficients.is_some() && !pumps.is_empty() {
        warnings.push("Pump seismic loads require a separate check under INPRES-CIRSOC 103-I Table 10.2 item 3.".into());
    }
    let mut loads = Vec::new();
    let edges: HashMap<_, _> = compiled
        .edges
        .iter()
        .map(|edge| (edge.edge_id, edge))
        .collect();
    for element in &compiled.elements {
        if pumps.contains(&element.edge_id) || compiled.is_rigid_length(element.solver_element_id) {
            continue;
        }
        let edge = edges[&element.edge_id];
        let z_mid = element_midpoint_z(&compiled, element.solver_element_id)
            .ok_or_else(|| format!("Missing elevation of element {}", element.solver_element_id))?;
        let ratio = (z_mid - spec.reference_z_m) / spec.structure_height_m;
        if let Some(coefficients) = coefficients {
            let horizontal = factors.horizontal_fp_wp(coefficients.ca, ratio)? * edge.weight_kn_m;
            let permanent = if spec.contents_permanent {
                edge.weight_kn_m
            } else {
                edge.permanent_weight_kn_m
            };
            let vertical =
                spec.vertical
                    .line_load(coefficients.ca, gamma_r, permanent, edge.weight_kn_m);
            if let Some(load) = global_element_distributed_load(
                &compiled,
                element.solver_element_id,
                [
                    direction_xy[0] * horizontal,
                    direction_xy[1] * horizontal,
                    vertical,
                ],
            ) {
                loads.push(load);
            }
        } else {
            validate_height_ratio(ratio)?;
        }
    }
    if coefficients.is_none() {
        warnings.push("Zone 0 seismic exemption used under INPRES-CIRSOC 103-I §2.5.2(b) (H ≤ 12 m, outside Group Ao).".into());
    }
    let sus = solve_3d(&compiled.sus_input)?;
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
            "INPRES-CIRSOC 103-I seismic (Zone {zone}, dir={direction_xy:?}, {:?})",
            spec.vertical
        ),
        k_factor,
        loads,
        warnings,
    )?;
    Ok(CirsocSeismicResult {
        stress,
        zone,
        zone0_exempt: coefficients.is_none(),
        coefficients,
        gamma_r,
        component_factors: factors,
        direction_xy,
        vertical: spec.vertical,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CirsocSpectrumResult {
    #[serde(flatten)]
    pub response: ResponseSpectrumResult,
    pub coefficients: CirsocSeismicCoefficients,
    pub damping_ratio: f64,
}

/// Use the §3.5.1 horizontal elastic ground spectrum with the existing CQC/SRSS
/// piping solver. Chapter 7 structural reductions and base shear checks require
/// a model of the host structure.
/// CIRSOC 103 elastic ground spectrum taken as an ASME B31.3 occasional load case.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CirsocSpectrumOccasionalResult {
    pub response: crate::dynamics::SpectrumOccasionalResult,
    pub coefficients: CirsocSeismicCoefficients,
    pub damping_ratio: f64,
}

/// The spectrum of [`solve_cirsoc_response_spectrum`] with member forces, support reactions
/// and the B31.3 §302.3.6 check of S_L + S_occ at `cond` (see
/// [`crate::dynamics::solve_response_spectrum_occasional`]).
#[allow(clippy::too_many_arguments)]
pub fn solve_cirsoc_response_spectrum_occasional(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    options: &ModalOptions,
    site: &CirsocSeismicSite,
    direction_xy: [f64; 2],
    combination_rule: ModalCombinationRule,
    stress_opts: &StressOptions,
    k_factor: f64,
) -> Result<CirsocSpectrumOccasionalResult, String> {
    let coefficients = site.design_coefficients()?;
    let damping_ratio = options.damping_ratio;
    let fa = damping_factor(damping_ratio)?;
    let spectrum = ResponseSpectrumSpec {
        points: Vec::new(),
        direction: [direction_xy[0], direction_xy[1], 0.0],
        combination_rule,
        damping_ratio,
        scale_factor: 1.0,
    };
    let response = crate::dynamics::solve_response_spectrum_occasional_with(
        net,
        cond,
        options,
        &spectrum,
        stress_opts,
        k_factor,
        |period| coefficients.spectral_ordinate(period, fa),
    )?;
    Ok(CirsocSpectrumOccasionalResult { response, coefficients, damping_ratio })
}

pub fn solve_cirsoc_response_spectrum(
    net: &PipingNetwork,
    options: &ModalOptions,
    site: &CirsocSeismicSite,
    direction_xy: [f64; 2],
    combination_rule: ModalCombinationRule,
) -> Result<CirsocSpectrumResult, String> {
    let coefficients = site.design_coefficients()?;
    let damping_ratio = options.damping_ratio;
    let fa = damping_factor(damping_ratio)?;
    let spectrum = ResponseSpectrumSpec {
        points: Vec::new(),
        direction: [direction_xy[0], direction_xy[1], 0.0],
        combination_rule,
        damping_ratio,
        scale_factor: 1.0,
    };
    let response = solve_response_spectrum_with(net, options, &spectrum, |period| {
        coefficients.spectral_ordinate(period, fa)
    })?;
    Ok(CirsocSpectrumResult {
        response,
        coefficients,
        damping_ratio,
    })
}
