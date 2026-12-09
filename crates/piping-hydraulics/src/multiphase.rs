//! Steady cocurrent gas–liquid flow in straight pipe segments, in SI units.
//!
//! Beggs & Brill (1973, SPE-4007-PA), with the revised flow map and Payne et al.
//! (1979, SPE-6874-PA) corrections as presented in Brill & Mukherjee,
//! *Multiphase Flow in Wells*, SPE Monograph 17 (1999), Ch. 4.
//! Liquid properties, gas viscosity, gas temperature and Z are constant within
//! the calculation. Each phase conserves its own mass along the pipe.

use std::f64::consts::{FRAC_PI_2, PI};
use std::fmt;

use piping_ir::units::GRAVITY;
use serde::{Deserialize, Serialize};

use crate::friction::darcy_friction_factor;

const GAS_CONSTANT_J_MOL_K: f64 = 8.314_462_618_153_24;
const PA_PER_PSI: f64 = 6_894.757_293_168;
const US_GPM_TO_M3_S: f64 = 0.003_785_411_784 / 60.0;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MultiphaseSegment {
    pub diameter_m: f64,
    pub length_m: f64,
    pub roughness_m: f64,
    /// Angle from horizontal in radians, positive uphill in the flow direction.
    pub inclination_rad: f64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum GasDensity {
    /// Fixed density throughout the calculation, with zero expansion acceleration.
    Constant { density_kg_m3: f64 },
    /// Isothermal gas with constant Z, using `rho = p M / (Z R T)`.
    IdealGas {
        molar_mass_kg_mol: f64,
        compressibility_factor: f64,
        temperature_k: f64,
    },
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TwoPhaseFluid {
    pub liquid_density_kg_m3: f64,
    pub liquid_viscosity_pa_s: f64,
    pub surface_tension_n_m: f64,
    pub gas_density: GasDensity,
    pub gas_viscosity_pa_s: f64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PhaseFlowRates {
    Mass {
        liquid_kg_s: f64,
        gas_kg_s: f64,
    },
    /// Actual volumetric rates at the inlet of the segment or the entire path.
    InSitu {
        liquid_m3_s: f64,
        gas_m3_s: f64,
    },
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MultiphaseModel {
    BeggsBrill,
    Homogeneous,
}

/// Regime on the Beggs & Brill horizontal map. Used as a correlating parameter
/// for inclined flow.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FlowPattern {
    Segregated,
    Intermittent,
    Distributed,
    Transition,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct MultiphaseOptions {
    pub model: MultiphaseModel,
    /// Number of equal-length explicit midpoint steps per segment.
    pub substeps: usize,
}

impl Default for MultiphaseOptions {
    fn default() -> Self {
        Self {
            model: MultiphaseModel::BeggsBrill,
            substeps: 32,
        }
    }
}

/// Pressure loss per unit pipe length. Positive total means pressure decreases
/// along the flow direction. Elevation and acceleration can be signed.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PressureGradient {
    pub elevation_pa_m: f64,
    pub friction_pa_m: f64,
    pub acceleration_pa_m: f64,
    pub total_pa_m: f64,
}

/// Local state at the specified absolute pressure.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MultiphaseState {
    pub pressure_pa: f64,
    /// Absent for homogeneous and single-phase flow.
    pub flow_pattern: Option<FlowPattern>,
    /// Local in-situ liquid volume fraction, lambda_L.
    pub no_slip_liquid_holdup: f64,
    /// Beggs & Brill holdup before inclination and Payne corrections.
    pub horizontal_liquid_holdup: f64,
    /// Inclination- and Payne-corrected holdup for Beggs & Brill.
    pub liquid_holdup: f64,
    /// Density based on the corrected holdup.
    pub mixture_density_kg_m3: f64,
    pub gas_density_kg_m3: f64,
    /// Darcy friction factor, including the Beggs & Brill exponential multiplier.
    pub friction_factor: f64,
    pub gradient: PressureGradient,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MultiphaseWarning {
    /// Outside the 1–1.5 in. diameter span of the original acrylic air/water tests.
    DiameterOutsideBeggsBrillData,
    /// Outside the original 35–95 psia average test pressure range.
    PressureOutsideBeggsBrillData,
    /// Above the original 30 US gal/min liquid throughput.
    LiquidRateOutsideBeggsBrillData,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MultiphaseSegmentResult {
    pub inlet: MultiphaseState,
    pub outlet: MultiphaseState,
    pub mean_gradient: PressureGradient,
    pub warnings: Vec<MultiphaseWarning>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MultiphasePathResult {
    pub segments: Vec<MultiphaseSegmentResult>,
    pub outlet_pressure_pa: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub enum MultiphaseError {
    InvalidInput(&'static str),
    NonPositivePressure {
        pressure_pa: f64,
        distance_m: f64,
    },
    AccelerationLimit {
        pressure_pa: f64,
        kinetic_factor: f64,
    },
    NumericalFailure(&'static str),
    PathSegment {
        index: usize,
        cause: Box<Self>,
    },
}

impl fmt::Display for MultiphaseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidInput(requirement) => f.write_str(requirement),
            Self::NonPositivePressure { pressure_pa, distance_m } => write!(
                f,
                "pressure march reached nonpositive absolute pressure ({pressure_pa} Pa at {distance_m} m)"
            ),
            Self::AccelerationLimit { pressure_pa, kinetic_factor } => write!(
                f,
                "kinetic factor {kinetic_factor} reaches the model's acceleration limit at {pressure_pa} Pa"
            ),
            Self::NumericalFailure(reason) => f.write_str(reason),
            Self::PathSegment { index, cause } => write!(f, "path segment {index}: {cause}"),
        }
    }
}

impl std::error::Error for MultiphaseError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::PathSegment { cause, .. } => Some(cause),
            _ => None,
        }
    }
}

struct Flow {
    fluid: TwoPhaseFluid,
    liquid_m3_s: f64,
    gas_kg_s: f64,
}

impl GasDensity {
    fn at_pressure(self, pressure_pa: f64) -> Result<f64, MultiphaseError> {
        let density = match self {
            Self::Constant { density_kg_m3 } => density_kg_m3,
            Self::IdealGas {
                molar_mass_kg_mol,
                compressibility_factor,
                temperature_k,
            } => {
                for (value, requirement) in [
                    (
                        molar_mass_kg_mol,
                        "gas molar mass must be finite and positive",
                    ),
                    (
                        compressibility_factor,
                        "gas Z factor must be finite and positive",
                    ),
                    (temperature_k, "gas temperature must be finite and positive"),
                ] {
                    check(positive(value), requirement)?;
                }
                pressure_pa * (molar_mass_kg_mol / GAS_CONSTANT_J_MOL_K)
                    / compressibility_factor
                    / temperature_k
            }
        };
        check(positive(density), "gas density must be finite and positive")?;
        Ok(density)
    }
}

impl Flow {
    fn new(
        fluid: TwoPhaseFluid,
        rates: PhaseFlowRates,
        pressure_pa: f64,
    ) -> Result<Self, MultiphaseError> {
        for (value, requirement) in [
            (
                pressure_pa,
                "inlet absolute pressure must be finite and positive",
            ),
            (
                fluid.liquid_density_kg_m3,
                "liquid density must be finite and positive",
            ),
            (
                fluid.liquid_viscosity_pa_s,
                "liquid viscosity must be finite and positive",
            ),
            (
                fluid.surface_tension_n_m,
                "surface tension must be finite and positive",
            ),
            (
                fluid.gas_viscosity_pa_s,
                "gas viscosity must be finite and positive",
            ),
        ] {
            check(positive(value), requirement)?;
        }
        let gas_density = fluid.gas_density.at_pressure(pressure_pa)?;
        let (liquid_m3_s, gas_kg_s) = match rates {
            PhaseFlowRates::Mass {
                liquid_kg_s,
                gas_kg_s,
            } => (liquid_kg_s / fluid.liquid_density_kg_m3, gas_kg_s),
            PhaseFlowRates::InSitu {
                liquid_m3_s,
                gas_m3_s,
            } => (liquid_m3_s, gas_m3_s * gas_density),
        };
        check(
            liquid_m3_s.is_finite()
                && liquid_m3_s >= 0.0
                && gas_kg_s.is_finite()
                && gas_kg_s >= 0.0,
            "phase flow rates must be finite and nonnegative",
        )?;
        check(
            liquid_m3_s > 0.0 || gas_kg_s > 0.0,
            "at least one phase must flow",
        )?;
        Ok(Self {
            fluid,
            liquid_m3_s,
            gas_kg_s,
        })
    }
}

impl MultiphaseSegment {
    fn area(self) -> Result<f64, MultiphaseError> {
        check(
            positive(self.diameter_m),
            "diameter must be finite and positive",
        )?;
        check(
            positive(self.length_m),
            "length must be finite and positive",
        )?;
        check(
            (0.0..self.diameter_m).contains(&self.roughness_m),
            "roughness must be finite, nonnegative and smaller than the diameter",
        )?;
        check(
            (-FRAC_PI_2..=FRAC_PI_2).contains(&self.inclination_rad),
            "inclination must lie in [-pi/2, pi/2] radians",
        )?;
        let area = (PI / 4.0) * self.diameter_m.powi(2);
        check(positive(area), "pipe flow area must be finite and positive")?;
        Ok(area)
    }
}

fn positive(value: f64) -> bool {
    value.is_finite() && value > 0.0
}

fn check(valid: bool, requirement: &'static str) -> Result<(), MultiphaseError> {
    if valid {
        Ok(())
    } else {
        Err(MultiphaseError::InvalidInput(requirement))
    }
}

/// Evaluate a local pressure gradient. In-situ rates refer to this pressure.
/// The segment and path solvers also report extrapolation warnings.
pub fn multiphase_gradient(
    segment: MultiphaseSegment,
    fluid: TwoPhaseFluid,
    rates: PhaseFlowRates,
    pressure_pa: f64,
    model: MultiphaseModel,
) -> Result<MultiphaseState, MultiphaseError> {
    let flow = Flow::new(fluid, rates, pressure_pa)?;
    evaluate(segment, segment.area()?, &flow, pressure_pa, model)
}

/// March an absolute inlet pressure along a constant-geometry pipe segment.
pub fn solve_multiphase_segment(
    segment: MultiphaseSegment,
    fluid: TwoPhaseFluid,
    rates: PhaseFlowRates,
    inlet_pressure_pa: f64,
    options: MultiphaseOptions,
) -> Result<MultiphaseSegmentResult, MultiphaseError> {
    let flow = Flow::new(fluid, rates, inlet_pressure_pa)?;
    march(segment, &flow, inlet_pressure_pa, options)
}

/// March through consecutive segments with shared phase properties and conserved
/// mass rates. Convert any in-situ volumetric rates at the path inlet only.
/// The geometry of each segment sets its own bore, length and inclination.
/// Local losses at fittings and changes of cross section are outside this model.
pub fn solve_multiphase_path(
    segments: &[MultiphaseSegment],
    fluid: TwoPhaseFluid,
    rates: PhaseFlowRates,
    inlet_pressure_pa: f64,
    options: MultiphaseOptions,
) -> Result<MultiphasePathResult, MultiphaseError> {
    check(
        !segments.is_empty(),
        "path must contain at least one segment",
    )?;
    let flow = Flow::new(fluid, rates, inlet_pressure_pa)?;
    let mut pressure = inlet_pressure_pa;
    let mut results = Vec::with_capacity(segments.len());
    for (index, &segment) in segments.iter().enumerate() {
        let result = march(segment, &flow, pressure, options).map_err(|cause| {
            MultiphaseError::PathSegment {
                index,
                cause: Box::new(cause),
            }
        })?;
        pressure = result.outlet.pressure_pa;
        results.push(result);
    }
    Ok(MultiphasePathResult {
        segments: results,
        outlet_pressure_pa: pressure,
    })
}

fn march(
    segment: MultiphaseSegment,
    flow: &Flow,
    inlet_pressure_pa: f64,
    options: MultiphaseOptions,
) -> Result<MultiphaseSegmentResult, MultiphaseError> {
    check(options.substeps > 0, "substeps must be positive")?;
    let steps = options.substeps as f64;
    let dx = segment.length_m / steps;
    let area = segment.area()?;
    check(positive(dx), "substep length must be finite and positive")?;

    let state_at = |pressure| evaluate(segment, area, flow, pressure, options.model);
    let inlet = state_at(inlet_pressure_pa)?;
    let mut outlet = inlet;
    let mut mean = PressureGradient::default();
    let mut pressure_outside_data = outside_pressure_data(inlet_pressure_pa);
    for step in 0..options.substeps {
        let x = step as f64 * dx;
        let midpoint_pressure = outlet.pressure_pa - 0.5 * dx * outlet.gradient.total_pa_m;
        validate_marched_pressure(midpoint_pressure, x + 0.5 * dx)?;
        let gradient = state_at(midpoint_pressure)?.gradient;

        let next_pressure = outlet.pressure_pa - dx * gradient.total_pa_m;
        validate_marched_pressure(next_pressure, x + dx)?;
        outlet = state_at(next_pressure)?;

        pressure_outside_data |=
            outside_pressure_data(midpoint_pressure) || outside_pressure_data(next_pressure);
        mean.elevation_pa_m += gradient.elevation_pa_m / steps;
        mean.friction_pa_m += gradient.friction_pa_m / steps;
        mean.acceleration_pa_m += gradient.acceleration_pa_m / steps;
    }
    mean.total_pa_m = mean.elevation_pa_m + mean.friction_pa_m + mean.acceleration_pa_m;

    let mut warnings = Vec::new();
    if inlet.flow_pattern.is_some() {
        if !(0.0254..=0.0381).contains(&segment.diameter_m) {
            warnings.push(MultiphaseWarning::DiameterOutsideBeggsBrillData);
        }
        if pressure_outside_data {
            warnings.push(MultiphaseWarning::PressureOutsideBeggsBrillData);
        }
        if flow.liquid_m3_s > 30.0 * US_GPM_TO_M3_S {
            warnings.push(MultiphaseWarning::LiquidRateOutsideBeggsBrillData);
        }
    }
    Ok(MultiphaseSegmentResult {
        inlet,
        outlet,
        mean_gradient: mean,
        warnings,
    })
}

fn validate_marched_pressure(pressure_pa: f64, distance_m: f64) -> Result<(), MultiphaseError> {
    if !pressure_pa.is_finite() {
        return Err(MultiphaseError::NumericalFailure(
            "nonfinite pressure during march",
        ));
    }
    if pressure_pa <= 0.0 {
        return Err(MultiphaseError::NonPositivePressure {
            pressure_pa,
            distance_m,
        });
    }
    Ok(())
}

fn outside_pressure_data(pressure_pa: f64) -> bool {
    !(35.0 * PA_PER_PSI..=95.0 * PA_PER_PSI).contains(&pressure_pa)
}

fn evaluate(
    segment: MultiphaseSegment,
    area: f64,
    flow: &Flow,
    pressure_pa: f64,
    model: MultiphaseModel,
) -> Result<MultiphaseState, MultiphaseError> {
    let fluid = flow.fluid;
    let rho_gas = fluid.gas_density.at_pressure(pressure_pa)?;
    let v_sl = flow.liquid_m3_s / area;
    let v_sg = (flow.gas_kg_s / rho_gas) / area;
    let v_m = v_sl + v_sg;
    let lambda = v_sl / v_m;

    // Eqs. 3.21–3.23 and 4.121. Volume-weight the no-slip viscosity and density.
    let rho_ns = lambda * fluid.liquid_density_kg_m3 + (1.0 - lambda) * rho_gas;
    let mu_ns = lambda * fluid.liquid_viscosity_pa_s + (1.0 - lambda) * fluid.gas_viscosity_pa_s;
    let reynolds = rho_ns * v_m * segment.diameter_m / mu_ns;
    if !positive(reynolds) {
        return Err(MultiphaseError::NumericalFailure(
            "nonfinite or zero Reynolds number",
        ));
    }
    // Payne's rough-pipe modification uses the actual relative roughness.
    let mut friction_factor =
        darcy_friction_factor(reynolds, segment.roughness_m / segment.diameter_m);
    let (pattern, horizontal, holdup) =
        if model == MultiphaseModel::BeggsBrill && lambda > 0.0 && lambda < 1.0 {
            let froude = v_m.powi(2) / (GRAVITY * segment.diameter_m);
            let liquid_velocity_number = v_sl
                * (fluid.liquid_density_kg_m3 / (GRAVITY * fluid.surface_tension_n_m))
                    .sqrt()
                    .sqrt();
            if !positive(froude) || !positive(liquid_velocity_number) {
                return Err(MultiphaseError::NumericalFailure(
                    "invalid Beggs & Brill velocity groups",
                ));
            }
            let (pattern, horizontal, corrected) = beggs_brill_holdup(
                lambda,
                froude,
                liquid_velocity_number,
                segment.inclination_rad,
            );
            if !positive(corrected) {
                return Err(MultiphaseError::NumericalFailure(
                    "Beggs & Brill predicted nonpositive or nonfinite liquid holdup",
                ));
            }
            friction_factor *= friction_exponent(lambda, corrected).exp();
            (Some(pattern), horizontal, corrected)
        } else {
            (None, lambda, lambda)
        };
    if !positive(friction_factor) {
        return Err(MultiphaseError::NumericalFailure(
            "invalid friction factor near a Beggs & Brill correlation limit",
        ));
    }
    let mixture_density = holdup * fluid.liquid_density_kg_m3 + (1.0 - holdup) * rho_gas;

    // Eq. 4.107 with E_k from Eq. 4.53 for gas expansion. This E_k also
    // follows from the momentum flux derivative for homogeneous isothermal
    // flow at conserved mass flux. Fixed densities give zero expansion.
    let kinetic = match fluid.gas_density {
        GasDensity::Constant { .. } => 0.0,
        GasDensity::IdealGas { .. } => (rho_ns * v_m) * v_sg / pressure_pa,
    };
    if kinetic >= 1.0 {
        return Err(MultiphaseError::AccelerationLimit {
            pressure_pa,
            kinetic_factor: kinetic,
        });
    }
    let elevation = mixture_density * GRAVITY * segment.inclination_rad.sin();
    let friction = friction_factor * rho_ns * v_m.powi(2) / (2.0 * segment.diameter_m);
    let total = (elevation + friction) / (1.0 - kinetic);
    if !total.is_finite() {
        return Err(MultiphaseError::NumericalFailure(
            "nonfinite pressure gradient",
        ));
    }

    Ok(MultiphaseState {
        pressure_pa,
        flow_pattern: pattern,
        no_slip_liquid_holdup: lambda,
        horizontal_liquid_holdup: horizontal,
        liquid_holdup: holdup,
        mixture_density_kg_m3: mixture_density,
        gas_density_kg_m3: rho_gas,
        friction_factor,
        gradient: PressureGradient {
            elevation_pa_m: elevation,
            friction_pa_m: friction,
            acceleration_pa_m: kinetic * total,
            total_pa_m: total,
        },
    })
}

/// Eqs. 4.109–4.119 and 4.126–4.127, using full-precision map coefficients.
fn beggs_brill_holdup(
    lambda: f64,
    froude: f64,
    liquid_velocity_number: f64,
    angle: f64,
) -> (FlowPattern, f64, f64) {
    use FlowPattern::*;
    let l1 = 316.0 * lambda.powf(0.302);
    let l2 = 0.000_925_2 * lambda.powf(-2.4684);
    let l3 = 0.1 * lambda.powf(-1.4516);
    let l4 = 0.5 * lambda.powf(-6.738);
    let pattern = if lambda < 0.01 {
        if froude < l1 {
            Segregated
        } else {
            Distributed
        }
    } else if froude < l2 {
        Segregated
    } else if froude <= l3 {
        Transition
    } else if (lambda < 0.4 && froude < l1) || (lambda >= 0.4 && froude <= l4) {
        Intermittent
    } else {
        Distributed
    };

    let holdups = |pattern| {
        let (a, b, c) = match pattern {
            Segregated => (0.98, 0.4846, 0.0868),
            Intermittent => (0.845, 0.5351, 0.0173),
            Distributed => (1.065, 0.5824, 0.0609),
            Transition => unreachable!(),
        };
        let horizontal = (a * lambda.powf(b) / froude.powf(c)).max(lambda);
        let coefficients: Option<(f64, f64, f64, f64)> = if angle < 0.0 {
            Some((4.7, -0.3692, 0.1244, -0.5056))
        } else if angle > 0.0 {
            match pattern {
                Segregated => Some((0.011, -3.768, 3.539, -1.614)),
                Intermittent => Some((2.96, 0.305, -0.4473, 0.0978)),
                Distributed => None,
                Transition => unreachable!(),
            }
        } else {
            None
        };
        let inclined = coefficients.map_or(horizontal, |(d, e, f, g)| {
            let log_term =
                d.ln() + e * lambda.ln() + f * liquid_velocity_number.ln() + g * froude.ln();
            let c = ((1.0 - lambda) * log_term).max(0.0);
            let sine = (1.8 * angle).sin();
            horizontal * (1.0 + c * (sine - 0.333 * sine.powi(3)))
        });
        (horizontal, inclined)
    };
    let (horizontal, inclined) = if pattern == Transition {
        let a = (l3 - froude) / (l3 - l2);
        let (h_seg, h_seg_inc) = holdups(Segregated);
        let (h_int, h_int_inc) = holdups(Intermittent);
        (
            a * h_seg + (1.0 - a) * h_int,
            a * h_seg_inc + (1.0 - a) * h_int_inc,
        )
    } else {
        holdups(pattern)
    };

    let corrected = if angle > 0.0 {
        (0.924 * inclined).max(lambda)
    } else if angle < 0.0 {
        0.685 * inclined
    } else {
        horizontal
    };
    (pattern, horizontal.min(1.0), corrected.min(1.0))
}

/// Eqs. 4.122–4.125, evaluated in log space for small holdups.
fn friction_exponent(lambda: f64, holdup: f64) -> f64 {
    let log_y = lambda.ln() - 2.0 * holdup.ln();
    if log_y > 0.0 && log_y < 1.2_f64.ln() {
        (2.2 * log_y.exp_m1()).ln_1p()
    } else {
        let log_y2 = log_y * log_y;
        log_y / (-0.0523 + 3.182 * log_y - 0.8725 * log_y2 + 0.01853 * log_y2 * log_y2)
    }
}
