use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use crate::catalog::MaterialSpec;
use crate::fluids::FluidModel;
use crate::{fittings::Fitting, pumps::TabulatedPumpCurve};
use crate::units::{GRAVITY, WATER_DENSITY_20C, WATER_VAPOR_PRESSURE_20C, WATER_VISCOSITY_20C};

pub type Vec3 = [f64; 3];
pub type NodeId = usize;
pub type EdgeId = usize;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Fluid {
    pub name: String,
    pub density_kg_m3: f64,
    pub dynamic_viscosity_pa_s: f64,
    pub vapor_pressure_pa: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub specific_heat_j_kg_k: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub property_model: Option<FluidModel>,
}

impl Fluid {
    pub fn water_20c() -> Self {
        Self {
            name: "Water 20C".into(),
            density_kg_m3: WATER_DENSITY_20C,
            dynamic_viscosity_pa_s: WATER_VISCOSITY_20C,
            vapor_pressure_pa: WATER_VAPOR_PRESSURE_20C,
            specific_heat_j_kg_k: None,
            property_model: None,
        }
    }

    pub fn hot_water_150c() -> Self {
        Self {
            name: "Water 150C".into(),
            density_kg_m3: 917.0,
            dynamic_viscosity_pa_s: 1.825e-4,
            vapor_pressure_pa: 475_800.0,
            specific_heat_j_kg_k: None,
            property_model: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum HydraulicNodeKind {
    /// Positive demand = outflow leaving the network (m³/s); negative = inflow.
    Junction {
        #[serde(default)]
        demand_m3_s: f64,
    },
    /// Infinite source/sink with fixed total hydraulic head H = z + P/(ρg) (m).
    Reservoir {
        total_head_m: f64,
    },
    /// Tank with fixed water surface elevation = elevation_m + level_m (m).
    Tank {
        level_m: f64,
        diameter_m: f64,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[derive(Default)]
pub enum SupportKind {
    #[default]
    Free,
    Anchor,
    Rest {
        #[serde(default)]
        friction: f64,
    },
    Guide {
        #[serde(default)]
        clearance_m: f64,
        #[serde(default)]
        friction: f64,
    },
    LineStop {
        #[serde(default)]
        clearance_m: f64,
        #[serde(default)]
        friction: f64,
    },
    /// Variable spring hanger acting on the vertical (Z) degree of freedom.
    ///
    /// The force it exerts upward on the pipe is `cold_load_kn - rate_kn_m * uz`, where `uz`
    /// is the vertical displacement (positive upward, m) from the modelled geometry, which is
    /// taken as the installed (cold) position. A spring sized for a hot load `H` with
    /// installed-to-operating travel `Δ` (positive upward) has `cold_load_kn = H + rate_kn_m·Δ`
    /// (MSS SP-58 sign convention, see `piping_stress::springs::size_spring`), so it carries
    /// the cold load at the installed position and about `H` once it has moved `Δ`.
    ///
    /// Without `cold_load_kn` (JSON written before the field existed, or a spring not yet
    /// sized) the hanger is a bare stiffness with no preset: it only picks up `-rate·uz`.
    Spring {
        rate_kn_m: f64,
        /// Preset (installation, cold) load, kN, positive when the hanger pushes the pipe up.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cold_load_kn: Option<f64>,
    },
    Flexible {
        k_trans_kn_m: [f64; 3],
        k_rot_knm_rad: [f64; 3],
    },
}


#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PipingNode {
    pub id: NodeId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Global coordinates [x, y, z] in meters, Z up.
    pub position: Vec3,
    pub hydraulic: HydraulicNodeKind,
    #[serde(default)]
    pub support: SupportKind,
    /// Optional imposed thermal displacement in operating condition, meters.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub imposed_displacement_m: Option<Vec3>,
    /// Optional external nodal load [fx, fy, fz, mx, my, mz] in kN and kN·m.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub external_load_kn: Option<[f64; 6]>,
}

/// Parabolic pump curve: H(Q) = shutoff_head_m - r * Q^2 (m, for Q >= 0).
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PumpCurve {
    pub shutoff_head_m: f64,
    pub design_flow_m3_s: f64,
    pub design_head_m: f64,
    #[serde(default)]
    pub npsh_required_m: f64,
}

impl PumpCurve {
    /// Coefficient r in H(Q) = H0 - r * Q^2, matching (design_flow, design_head).
    pub fn resistance_coeff(&self) -> f64 {
        (self.shutoff_head_m - self.design_head_m) / (self.design_flow_m3_s * self.design_flow_m3_s)
    }

    pub fn head_gain_m(&self, flow_m3_s: f64) -> f64 {
        let q = flow_m3_s.max(0.0);
        self.shutoff_head_m - self.resistance_coeff() * q * q
    }

    pub fn dhead_dq(&self, flow_m3_s: f64) -> f64 {
        let q = flow_m3_s.max(0.0);
        -2.0 * self.resistance_coeff() * q
    }
}

/// Inherent flow characteristic of a valve: the fraction `f(x)` of the rated (fully
/// open) flow coefficient at relative travel `x` in [0, 1]. These are the textbook
/// ideal curves; `x = 0` is shut for all three.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum ValveCharacteristic {
    /// f(x) = x
    #[default]
    Linear,
    /// f(x) = R^(x - 1) for x > 0, with rangeability R (`rangeability`, default 50).
    EqualPercentage,
    /// f(x) = sqrt(x)
    QuickOpening,
}

impl ValveCharacteristic {
    /// Fraction of the rated flow coefficient at `opening` (clamped to [0, 1]).
    pub fn fraction(&self, opening: f64, rangeability: f64) -> f64 {
        let x = opening.clamp(0.0, 1.0);
        if x <= 0.0 {
            return 0.0;
        }
        match self {
            ValveCharacteristic::Linear => x,
            ValveCharacteristic::EqualPercentage => rangeability.max(1.0).powf(x - 1.0),
            ValveCharacteristic::QuickOpening => x.sqrt(),
        }
    }
}

/// Rated flow coefficient of a valve, serialized as `{"cv": ..}` or `{"kv": ..}`.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum ValveFlowCoeff {
    /// US gpm of water at 1 psi pressure drop.
    Cv(f64),
    /// m³/h of water at 1 bar pressure drop.
    Kv(f64),
}

/// 1 US gallon = 3.785411784 L exactly, so 1 gpm = 6.30901964e-5 m³/s.
pub const M3_S_PER_US_GPM: f64 = 3.785_411_784e-3 / 60.0;
/// 1 psi = 6894.757293168 Pa (lbf/in², with g = 9.80665 m/s²).
pub const PA_PER_PSI: f64 = 6_894.757_293_168;
/// 1 bar = 1e5 Pa.
pub const PA_PER_BAR: f64 = 1.0e5;
/// Reference density of the specific gravity `SG = ρ/ρ_ref` in the Cv/Kv relations:
/// water at 15 °C (≈ 60 °F). Taken from the usual statement of ISA-75.01 /
/// IEC 60534-2-1; the standard's text is not in the repository, so this is not
/// verified against it (the choice moves results by ~0.1 %).
pub const VALVE_SG_REFERENCE_DENSITY_KG_M3: f64 = 999.1;

impl ValveFlowCoeff {
    /// The coefficient value, whatever its unit.
    pub fn value(&self) -> f64 {
        match self {
            ValveFlowCoeff::Cv(v) | ValveFlowCoeff::Kv(v) => *v,
        }
    }

    /// `c` in Δp = SG·c·Q² (Δp in Pa, Q in m³/s) for the effective coefficient
    /// `fraction · rated`, from the incompressible, non-choked sizing relation
    /// Q = Cv·sqrt(Δp/SG) [gpm, psi] or Q = Kv·sqrt(Δp/SG) [m³/h, bar].
    /// `None` when the effective coefficient is zero (valve shut).
    pub fn dp_per_q2_pa(&self, fraction: f64) -> Option<f64> {
        let (coeff_m3_s, unit_dp_pa) = match self {
            ValveFlowCoeff::Cv(cv) => (cv * fraction * M3_S_PER_US_GPM, PA_PER_PSI),
            ValveFlowCoeff::Kv(kv) => (kv * fraction / 3600.0, PA_PER_BAR),
        };
        (coeff_m3_s.is_finite() && coeff_m3_s > 0.0)
            .then(|| unit_dp_pa / (coeff_m3_s * coeff_m3_s))
    }

    /// Equivalent US Cv of a valve passing `q_m3_s` with pressure drop `dp_pa` at
    /// specific gravity `sg`.
    pub fn cv_from_flow(q_m3_s: f64, dp_pa: f64, sg: f64) -> f64 {
        (q_m3_s / M3_S_PER_US_GPM) / (dp_pa / PA_PER_PSI / sg).sqrt()
    }
}

/// Kind of valve control.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum ValveType {
    /// Throttling valve at a fixed `opening`: Δp = SG·(Q/Cv_eff)² plus the edge's
    /// `minor_loss_k` in series.
    #[default]
    Throttle,
    /// Pressure reducing valve: holds the pressure of its downstream (`to`) node.
    Prv,
    /// Pressure sustaining valve: holds the pressure of its upstream (`from`) node.
    Psv,
    /// Flow control valve: holds the flow `setpoint_m3_s` in the from → to direction.
    Fcv,
    /// Check valve: passes flow only from `from` to `to`.
    Check,
}

/// Process-plant behaviour of a `Valve` edge. Without it (`control: None`) the edge
/// is the plain open/closed valve with minor loss `minor_loss_k`, as before.
///
/// `open: false` on the edge still fixes the valve CLOSED. Otherwise the steady-state
/// solver sets the ACTIVE/OPEN/CLOSED status of PRV/PSV/FCV and check valves with the
/// EPANET 2.2 rules (`hydstatus.c`), checked during the iterations and again on each
/// converged solution; a throttle valve is open unless `opening` is 0.
///
/// The Cv/Kv relation is the incompressible, non-choked liquid form only (no piping
/// geometry factor F_P, no viscosity correction, no compressible-flow expansion
/// factor). Choked flow is flagged when `fl` is given, never modelled.
///
/// The open (fully open, for control valves) resistance is the edge's `minor_loss_k`
/// plus, when `flow_coeff` is given, the Cv/Kv relation, in series.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ValveControl {
    #[serde(rename = "type")]
    pub valve_type: ValveType,
    /// Rated (fully open) flow coefficient.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flow_coeff: Option<ValveFlowCoeff>,
    /// Relative travel in [0, 1] of a throttle valve (1 = fully open, 0 = shut).
    /// Control and check valves must leave it at 1.
    pub opening: f64,
    /// Inherent characteristic used with `opening` (throttle valves).
    pub characteristic: ValveCharacteristic,
    /// Rangeability R of the equal-percentage characteristic.
    pub rangeability: f64,
    /// PRV (downstream) / PSV (upstream) pressure setpoint, Pa gauge.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub setpoint_pa: Option<f64>,
    /// FCV flow setpoint, m³/s, from → to.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub setpoint_m3_s: Option<f64>,
    /// Liquid pressure recovery factor F_L. When given, the result flags choked flow
    /// where Δp > F_L²·(P1 − F_F·Pv) (P1 absolute upstream pressure, Pv the fluid's
    /// vapour pressure). Without it the check is not made.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fl: Option<f64>,
    /// Liquid critical pressure ratio factor F_F. Default 0.96, its upper limit,
    /// which gives the smallest choking Δp (the conservative flag).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ff: Option<f64>,
}

/// Default F_F when only F_L is given (see [`ValveControl::ff`]).
pub const DEFAULT_LIQUID_FF: f64 = 0.96;

impl Default for ValveControl {
    fn default() -> Self {
        Self {
            valve_type: ValveType::default(),
            flow_coeff: None,
            opening: 1.0,
            characteristic: ValveCharacteristic::default(),
            rangeability: 50.0,
            setpoint_pa: None,
            setpoint_m3_s: None,
            fl: None,
            ff: None,
        }
    }
}

impl ValveControl {
    /// Fraction of the rated flow coefficient the open valve uses: `f(opening)` for a
    /// throttle valve, 1 for control and check valves (their OPEN state is fully open).
    pub fn coeff_fraction(&self) -> f64 {
        match self.valve_type {
            ValveType::Throttle => self.characteristic.fraction(self.opening, self.rangeability),
            _ => 1.0,
        }
    }

    /// Resistance r of the open valve, h = r·Q·|Q| (h in m of fluid, Q in m³/s):
    /// the minor loss K on the bore velocity head plus the Cv/Kv part. `None` when
    /// the valve is shut (throttle at zero opening with a flow coefficient).
    ///
    /// The Cv/Kv part does not depend on the fluid density: h = Δp/(ρg) with
    /// Δp = (ρ/ρ_ref)·c·Q², so h = c·Q²/(ρ_ref·g).
    pub fn open_resistance(&self, minor_loss_k: f64, area_bore_m2: f64) -> Option<f64> {
        let fraction = self.coeff_fraction();
        if fraction <= 0.0 {
            return None;
        }
        let mut r = minor_loss_k / (2.0 * GRAVITY * area_bore_m2 * area_bore_m2);
        if let Some(fc) = &self.flow_coeff {
            r += fc.dp_per_q2_pa(fraction)? / (VALVE_SG_REFERENCE_DENSITY_KG_M3 * GRAVITY);
        }
        Some(r)
    }

    /// Total-head setpoint (m) of a PRV/PSV whose controlled node is at `elevation_m`.
    pub fn setpoint_head_m(&self, elevation_m: f64, rho: f64) -> Option<f64> {
        self.setpoint_pa.map(|p| elevation_m + p / (rho * GRAVITY))
    }

    /// Check the parameters that do not depend on the network; `Err` names the problem.
    pub fn validate(&self) -> Result<(), String> {
        match self.valve_type {
            ValveType::Prv | ValveType::Psv => match self.setpoint_pa {
                Some(p) if p.is_finite() => {}
                _ => return Err("a PRV/PSV needs a finite setpointPa (Pa gauge)".into()),
            },
            ValveType::Fcv => match self.setpoint_m3_s {
                Some(q) if q.is_finite() && q >= 0.0 => {}
                _ => return Err("an FCV needs setpointM3S >= 0 (m³/s, from → to)".into()),
            },
            ValveType::Throttle | ValveType::Check => {}
        }
        if let Some(fc) = &self.flow_coeff {
            if !(fc.value().is_finite() && fc.value() > 0.0) {
                return Err(format!("flow coefficient {} must be positive", fc.value()));
            }
        }
        if !(self.opening.is_finite() && (0.0..=1.0).contains(&self.opening)) {
            return Err(format!("opening {} must be in [0, 1]", self.opening));
        }
        if self.valve_type != ValveType::Throttle && self.opening != 1.0 {
            return Err("opening applies to throttle valves only; control and check valves set their own".into());
        }
        if self.valve_type == ValveType::Throttle && self.opening != 1.0 && self.flow_coeff.is_none() {
            return Err("a throttle valve with opening < 1 needs flowCoeff (Cv or Kv): without it the opening has no effect".into());
        }
        if !(self.rangeability.is_finite() && self.rangeability >= 1.0) {
            return Err(format!("rangeability {} must be >= 1", self.rangeability));
        }
        if let Some(fl) = self.fl {
            if !(fl.is_finite() && fl > 0.0 && fl <= 1.0) {
                return Err(format!("FL {fl} must be in (0, 1]"));
            }
        }
        if let Some(ff) = self.ff {
            if !(ff.is_finite() && ff > 0.0 && ff <= 1.0) {
                return Err(format!("FF {ff} must be in (0, 1]"));
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum EdgeKind {
    Pipe {
        dn: u32,
        schedule: String,
        /// Absolute wall roughness (m), e.g. 4.5e-5 for commercial steel.
        roughness_m: f64,
        /// Sum of minor loss coefficients K along the run.
        #[serde(default)]
        minor_loss_k: f64,
        /// Optional bend radius at the `to` node (m), e.g. 1.5 * OD.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        bend_radius_m: Option<f64>,
        #[serde(default)]
        insulation_thickness_m: f64,
        #[serde(default)]
        insulation_density_kg_m3: f64,
    },
    Pump {
        #[serde(default)]
        curve: PumpCurve,
        /// Nominal DN used for mechanical/velocity reference.
        dn: u32,
        schedule: String,
        /// Suction nozzle flange size (DN) for the API 610 nozzle-load check, when it
        /// differs from `dn`. `None` checks the suction nozzle at `dn`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        suction_dn: Option<u32>,
        /// Discharge nozzle flange size (DN) for the API 610 nozzle-load check, when it
        /// differs from `dn`. `None` checks the discharge nozzle at `dn`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        discharge_dn: Option<u32>,
    },
    Valve {
        dn: u32,
        schedule: String,
        minor_loss_k: f64,
        #[serde(default = "default_true")]
        open: bool,
        #[serde(default)]
        mass_kg: f64,
        /// Optional control behaviour (sized Cv/Kv valve, PRV, PSV, FCV, check
        /// valve). `None` keeps the legacy open/closed valve behaviour.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        control: Option<ValveControl>,
    },
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PipingEdge {
    pub id: EdgeId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub from: NodeId,
    pub to: NodeId,
    pub kind: EdgeKind,
    pub material: String,
    #[serde(default, skip_serializing_if = "EdgeHydraulicData::is_empty")]
    pub hydraulic_data: EdgeHydraulicData,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct EdgeHydraulicData {
    /// Edge bulk fluid temperature, e.g. the mean of thermal inlet and outlet.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub temperature_c: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pressure_abs_pa: Option<f64>,
    /// A fitting at a junction belongs to the incident edge taking its flow path.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub fittings: Vec<Fitting>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pump_curve: Option<TabulatedPumpCurve>,
}

impl EdgeHydraulicData {
    pub fn is_empty(&self) -> bool {
        self.temperature_c.is_none() && self.pressure_abs_pa.is_none()
            && self.fittings.is_empty() && self.pump_curve.is_none()
    }

    pub fn validate(&self, kind: &EdgeKind) -> Result<(), String> {
        if self.temperature_c.is_some_and(|t| !t.is_finite())
            || self.pressure_abs_pa.is_some_and(|p| !p.is_finite() || p <= 0.0)
        {
            return Err("Edge liquid state requires finite temperature and positive absolute pressure".into());
        }
        if let Some(curve) = &self.pump_curve {
            if !matches!(kind, EdgeKind::Pump { .. }) {
                return Err("A tabulated pump curve belongs on a pump edge".into());
            }
            curve.validate()?;
        }
        for fitting in &self.fittings {
            fitting.validate()?;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OperatingCondition {
    pub id: String,
    pub name: String,
    pub temperature_c: f64,
    /// Operating gauge pressure. Fluid-property models receive absolute pressure.
    pub pressure_pa: f64,
    #[serde(default = "default_cycles")]
    pub cycles: u64,
}

fn default_cycles() -> u64 {
    7_000
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ObstacleBox {
    pub id: String,
    pub name: String,
    pub min: Vec3,
    pub max: Vec3,
    #[serde(default)]
    pub margin_m: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PipingNetwork {
    #[serde(default = "default_version")]
    pub version: u32,
    pub name: String,
    pub install_temperature_c: f64,
    pub fluid: Fluid,
    pub materials: BTreeMap<String, MaterialSpec>,
    pub conditions: Vec<OperatingCondition>,
    pub nodes: Vec<PipingNode>,
    pub edges: Vec<PipingEdge>,
    #[serde(default)]
    pub obstacles: Vec<ObstacleBox>,
    #[serde(default, alias = "stress_data", skip_serializing_if = "StressModelData::is_empty")]
    pub stress_data: StressModelData,
}

/// Source data for an imported two-slope stop. The solver still holds the initial
/// restraint. The second slope and threshold are for diagnostic screening only.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BilinearStop {
    /// Global X, Y, Z, RX, RY, RZ (0..5) after conversion to Z up.
    pub dof: usize,
    /// kN for a translation or kN m for a rotation. Absent for unknown thresholds.
    pub yield_load: Option<f64>,
    /// kN/m or kN m/rad, respectively.
    pub second_stiffness: f64,
}

/// A component represented by a pipe beam with a known dry mass instead of pipe steel.
/// Its bore, contents, insulation and stiffness still follow the pipe specification.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InlineComponent {
    pub kind: InlineKind,
    pub mass_kg: f64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum InlineKind {
    Flange,
    Inline,
}

/// Optional structural inputs for exact sections, load cases, and directional restraints.
///
/// Omitted maps are empty, so networks written before these overrides use catalog sections
/// and the standard network conditions.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct StressModelData {
    /// As-entered dimensions, weights and bend geometry keyed by edge ID.
    #[serde(skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "deserialize_id_map")]
    pub sections: BTreeMap<EdgeId, StressSection>,
    /// Dry component masses keyed by straight pipe edge ID.
    #[serde(skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "deserialize_id_map")]
    pub inline_components: BTreeMap<EdgeId, InlineComponent>,
    /// Overrides keyed by operating condition ID.
    #[serde(skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "deserialize_condition_map")]
    pub cases: BTreeMap<String, StressCase>,
    /// Declared branch connection types keyed by junction node ID.
    #[serde(skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "deserialize_id_map")]
    pub branches: BTreeMap<NodeId, BranchType>,
    /// Imported branch declarations without enough connected legs to evaluate a run SIF.
    /// Retain the review hold separately from modeled junctions, including across JSON edits.
    #[serde(skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "deserialize_id_map")]
    pub pending_branch_sifs: BTreeMap<NodeId, BranchType>,
    /// Axial stop clearance (m) at a supported guide.
    #[serde(alias = "guide_stops", skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "deserialize_id_map")]
    pub guide_stops: BTreeMap<NodeId, f64>,
    /// Entered axial stiffness (kN/m) of a `LineStop`, applied to both axial faces in place of
    /// the contact stiffness the stress solver derives from pipe bending and support spacing.
    /// The vertical bearing keeps the derived value. Finite and above zero. Only analyses with
    /// contact supports can apply it; the others reject the model.
    #[serde(skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "deserialize_id_map")]
    pub line_stop_stiffness_kn_m: BTreeMap<NodeId, f64>,
    /// Exactly fixed components of a directional support, in global DOF order.
    #[serde(alias = "fixed_dofs", skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "deserialize_id_map")]
    pub fixed_dofs: BTreeMap<NodeId, [bool; 6]>,
    /// Initial-slope approximations preserved across project save and reload.
    #[serde(skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "deserialize_id_map")]
    pub bilinear_stops: BTreeMap<NodeId, Vec<BilinearStop>>,
    /// Translations of a `Flexible` support that act one way, in global axis order: `1`
    /// holds the pipe against moving toward −axis and leaves it free toward +axis (a rest
    /// under the pipe is `1` on Z), `-1` the reverse, `0` acts both ways. A stress solve with
    /// contact models them as one-way gaps that lift off; a linear solve keeps them two-way.
    #[serde(alias = "one_way_dofs", skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "deserialize_id_map")]
    pub one_way_dofs: BTreeMap<NodeId, [i8; 3]>,
    /// Pipe joints at nodes, whose SIF applies to the pipe ends meeting there.
    #[serde(skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "deserialize_id_map")]
    pub joints: BTreeMap<NodeId, PipeJoint>,
    /// Midpoints introduced when importing neutral-file reducer elements.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub cii_reducer_midpoints: Vec<NodeId>,
    /// Information needed to write physical bend chords as CAESAR II virtual corners.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub cii_bends: Vec<CiiBendGeometry>,
    /// Rigid connections between two pipe nodes in some of their degrees of freedom (a
    /// hinge or swivel between coincident pipe ends: CAESAR II restraints with a connecting
    /// node). The nodes move together in the held DOFs and independently in the others.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub node_links: Vec<NodeLink>,
    /// Pump geometry for the API 610 nozzle-load check, keyed by pump edge ID.
    #[serde(skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "deserialize_id_map")]
    pub pumps: BTreeMap<EdgeId, PumpGeometry>,
    /// Miter bends, keyed by the edge that carries the bend's `bend_radius_m` (the one
    /// entering the corner). The bend is then made of mitered straight pieces, not a smooth
    /// bend: its `bend_radius_m` is the effective radius R1 of ASME B31.3 Figure 304.2.3.
    #[serde(skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "deserialize_id_map")]
    pub miter_bends: BTreeMap<EdgeId, MiterBend>,
    /// Snubbers at pipe nodes, any number per node and in addition to the node's support.
    /// A snubber holds the pipe along its axis under the occasional loads (seismic, wind,
    /// slug, other occasional forces) and in the modal and response spectrum analyses, and
    /// lets it move freely under the slow ones: weight, pressure, thermal expansion and
    /// imposed movements (sustained, operating, expansion and hydrotest cases).
    #[serde(skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "deserialize_id_map")]
    pub snubbers: BTreeMap<NodeId, Vec<Snubber>>,
    /// Wall allowance `c` (m) of the line: corrosion, erosion and mechanical allowances
    /// (ASME B31.3 §304.1.1). It applies to every edge whose section carries no value of its
    /// own, and takes the place of `StressOptions::corrosion_allowance_m`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub corrosion_allowance_m: Option<f64>,
}

/// Where a pump's centre and shaft are (API 610 12th ed. Annex F.3 and Figures 21–25): the
/// centre C is the intersection of the shaft centreline with the vertical plane through the
/// centre of the support pedestals. Without it the API 610 check infers both from the nozzle
/// flanges and the pipe directions, and says so.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct PumpGeometry {
    /// Pump centre C in plant coordinates (m).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub center_m: Option<[f64; 3]>,
    /// Direction of the shaft (any length, horizontal for a horizontal pump); the API 610 X
    /// axis. Its sign does not change the check's verdict.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shaft_axis: Option<[f64; 3]>,
}

/// A miter bend made of `joints` miter joints (ASME B31.3 §304.2.3, Figure 304.2.3). The
/// whole change in direction is shared equally among the joints, so each joint turns the
/// pipe by α = 2θ, θ being the angle of the miter cut. One joint is a single miter bend.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MiterBend {
    pub joints: u32,
}

/// A snubber along `direction` (global axes, any length; its sign does not matter). Without
/// `stiffness_kn_m` it is rigid.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
// A misspelled stiffness silently turns an elastic device into a rigid one.
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Snubber {
    pub direction: [f64; 3],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stiffness_kn_m: Option<f64>,
}

/// A rigid connection between nodes `a` and `b` in the DOFs `dofs` holds, in global order
/// `[X, Y, Z, RX, RY, RZ]`.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NodeLink {
    pub a: NodeId,
    pub b: NodeId,
    pub dofs: [bool; 6],
}

impl StressModelData {
    /// Changing this support kind would orphan an explicit restraint.
    pub fn has_directional_override(&self, id: NodeId) -> bool {
        self.guide_stops.contains_key(&id)
            || self.fixed_dofs.contains_key(&id)
            || self.one_way_dofs.contains_key(&id)
    }

    /// Wall allowance `c` (m) the model gives an edge: its section's value, else the line's.
    /// `None` leaves the analysis option in force.
    pub fn corrosion_allowance_for(&self, edge: EdgeId) -> Option<f64> {
        self.sections
            .get(&edge)
            .and_then(|s| s.corrosion_allowance_m)
            .or(self.corrosion_allowance_m)
    }

    /// Rejects a line or section wall allowance that is negative or not finite, rather than
    /// letting it fall back to zero unseen.
    pub fn validate_corrosion_allowances(&self) -> Result<(), String> {
        let valid = |c: f64| c.is_finite() && c >= 0.0;
        if let Some(c) = self.corrosion_allowance_m.filter(|&c| !valid(c)) {
            return Err(format!("Line corrosion allowance {c} m: enter a finite value of 0 or more"));
        }
        for (edge, section) in &self.sections {
            if let Some(c) = section.corrosion_allowance_m.filter(|&c| !valid(c)) {
                return Err(format!("Run E{edge} corrosion allowance {c} m: enter a finite value of 0 or more"));
            }
        }
        Ok(())
    }

    /// Gives the pieces of `edge`, in order with their share of its length, the edge's section
    /// and case data. A bend sits at the `to` end, so its data and miter joints go to the last
    /// piece. Without this a new piece falls back to the catalogue wall and no allowance.
    pub fn split_edge(&mut self, edge: EdgeId, pieces: &[(EdgeId, f64)]) {
        let Some(&(last, _)) = pieces.last() else { return };
        // A new id may still have data left by an edge that is gone.
        for &(id, _) in pieces.iter().filter(|&&(id, _)| id != edge) {
            self.inline_components.remove(&id);
            self.sections.remove(&id);
            self.miter_bends.remove(&id);
            for case in self.cases.values_mut() {
                case.edges.remove(&id);
            }
        }
        if let Some(component) = self.inline_components.remove(&edge) {
            for &(id, share) in pieces {
                self.inline_components.insert(id, InlineComponent {
                    mass_kg: component.mass_kg * share,
                    ..component
                });
            }
        }
        if let Some(section) = self.sections.remove(&edge) {
            for &(id, share) in pieces {
                let mut own = section;
                own.rigid_mass_kg = section.rigid_mass_kg.map(|m| m * share);
                if id != last {
                    own.bend_flanged_ends = 0;
                    own.bend_flexibility_factor = None;
                }
                self.sections.insert(id, own);
            }
        }
        for case in self.cases.values_mut() {
            if let Some(&values) = case.edges.get(&edge) {
                case.edges.extend(pieces.iter().map(|&(id, _)| (id, values)));
            }
        }
        if let Some(miter) = self.miter_bends.remove(&edge) {
            self.miter_bends.insert(last, miter);
        }
    }

    /// The edge is one chord of an imported bend arc, which must not be split.
    pub fn is_arc_piece(&self, edge: EdgeId) -> bool {
        self.sections.get(&edge).is_some_and(|s| s.bend_arc.is_some())
    }

    /// Nothing set: the network serializes without `stressData`. Compared with the default as
    /// a whole, so a field added later cannot be dropped by forgetting it here.
    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiiBendGeometry {
    /// Chords in order from the near to the far tangent.
    pub chords: Vec<EdgeId>,
    /// Offset from the far tangent to the virtual corner.
    pub vertex_offset_m: Vec3,
    /// Whether the two tangent elements were absorbed during import.
    #[serde(default)]
    pub absorbed_tangents: [bool; 2],
    /// Explicit station node numbers and angles (degrees).
    #[serde(deserialize_with = "deserialize_id_map")]
    pub stations: BTreeMap<NodeId, f64>,
}

/// As-entered pipe dimensions and content density. A rigid mass takes the place of
/// the pipe metal, and zero denotes a weightless construction element.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StressSection {
    /// As-entered outer diameter (m).
    pub od_m: f64,
    /// As-entered wall thickness (m).
    pub wall_m: f64,
    /// As-entered wall allowance `c` (m) of this edge; it takes precedence over the line's
    /// [`StressModelData::corrosion_allowance_m`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub corrosion_allowance_m: Option<f64>,
    /// Density of the contents of this edge (kg/m³), including zero for empty pipe.
    pub fluid_density_kg_m3: f64,
    /// Entered rigid component mass (kg), replacing the pipe metal weight.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rigid_mass_kg: Option<f64>,
    /// Radial insulation thickness (m).
    #[serde(default)]
    pub insulation_thickness_m: f64,
    /// Insulation density (kg/m³).
    #[serde(default)]
    pub insulation_density_kg_m3: f64,
    /// Circular bend geometry for an edge already represented as a chord.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bend_arc: Option<StressBendArc>,
    /// Number of explicit flanged ends on the source bend (0–2).
    #[serde(default)]
    pub bend_flanged_ends: u8,
    /// Flexibility factor k entered on the source bend, used instead of the ASME B31J
    /// value (the SIFs are still computed).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bend_flexibility_factor: Option<f64>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StressBendArc {
    /// Bend centerline radius (m).
    pub radius_m: f64,
    /// Global unit normal oriented by the right-hand rule along the edge
    /// from its start to its end. Reverse the normal when reversing the edge.
    pub normal: Vec3,
    /// Angle of the whole bend this arc belongs to (rad), when the source gives it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub angle_rad: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct StressCase {
    /// Temperature, pressure and thermal strain keyed by edge ID.
    #[serde(skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "deserialize_id_map")]
    pub edges: BTreeMap<EdgeId, StressEdgeCase>,
    /// Prescribed global translation (m) and rotation (rad). None is a free DOF.
    #[serde(skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "deserialize_case_nodes")]
    pub movements: BTreeMap<NodeId, [Option<f64>; 6]>,
    /// Operating-only forces (kN) and moments (kN·m).
    #[serde(skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "deserialize_case_nodes")]
    pub loads: BTreeMap<NodeId, [f64; 6]>,
    /// The operating state is solved with the spring hangers' stiffness only, without their
    /// preset (cold) load, as a CAESAR II operating case without the hanger preload term `H`.
    /// The installed sustained state keeps the preset.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub without_hanger_preset: bool,
    /// Multiplier on every support friction coefficient in this condition's states, as
    /// CAESAR II's per-load-case "Friction Mult." (0 solves the condition frictionless, the
    /// usual companion of a case with friction). None is 1: the coefficients as given.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub friction_multiplier: Option<f64>,
}

impl StressCase {
    /// An all-null row does not replace the node default. An explicit zero
    /// prescribes an axis and therefore does override that default.
    pub fn movement(&self, id: NodeId) -> Option<[Option<f64>; 6]> {
        self.movements.get(&id).filter(|v| v.iter().any(Option::is_some)).copied()
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StressEdgeCase {
    /// Operating temperature (°C).
    pub temperature_c: f64,
    /// Operating pressure (Pa).
    pub pressure_pa: f64,
    /// Dimensionless free expansion strain supplied directly by the source.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thermal_strain: Option<f64>,
}

/// Read pairs before collecting. A BTreeMap would already have discarded
/// repeated property names, even before converting "03" and "3" to one ID.
fn unique_map<'de, D, Raw, K, T>(
    deserializer: D,
    key: fn(Raw) -> Result<K, String>,
    duplicate: fn(&K) -> String,
) -> Result<BTreeMap<K, T>, D::Error>
where
    D: serde::Deserializer<'de>,
    Raw: Deserialize<'de>,
    K: Ord,
    T: Deserialize<'de>,
{
    use serde::de::{Error, MapAccess, Visitor};
    use std::collections::btree_map::Entry;
    use std::marker::PhantomData;

    struct Unique<Raw, K, T> {
        key: fn(Raw) -> Result<K, String>,
        duplicate: fn(&K) -> String,
        value: PhantomData<T>,
    }

    impl<'de, Raw: Deserialize<'de>, K: Ord, T: Deserialize<'de>> Visitor<'de> for Unique<Raw, K, T> {
        type Value = BTreeMap<K, T>;

        fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("one entry per identifier")
        }

        fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Self::Value, M::Error> {
            let mut entries = BTreeMap::new();
            while let Some(raw) = map.next_key::<Raw>()? {
                let key = (self.key)(raw).map_err(M::Error::custom)?;
                match entries.entry(key) {
                    Entry::Vacant(slot) => { slot.insert(map.next_value()?); }
                    Entry::Occupied(slot) => return Err(M::Error::custom((self.duplicate)(slot.key()))),
                }
            }
            Ok(entries)
        }
    }

    deserializer.deserialize_map(Unique { key, duplicate, value: PhantomData })
}

/// Numeric keys or object keys buffered by an internally tagged command.
#[derive(Deserialize)]
#[serde(untagged)]
enum IdKey {
    Number(usize),
    Text(String),
}

impl IdKey {
    fn numeric(self) -> Result<usize, String> {
        match self {
            Self::Number(id) => Ok(id),
            Self::Text(text) => text.parse::<usize>().map_err(|err| err.to_string()),
        }
    }
}

fn deserialize_case_nodes<'de, D, T>(deserializer: D) -> Result<BTreeMap<NodeId, T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    unique_map(deserializer, IdKey::numeric, |id| format!("Duplicate stress case vector for N{id}"))
}

pub fn deserialize_id_map<'de, D, T>(deserializer: D) -> Result<BTreeMap<usize, T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    unique_map(deserializer, IdKey::numeric, |id| format!("Duplicate numeric ID {id}"))
}

/// Operating condition names are exact strings. In this map "01" and "1"
/// are distinct, as are "HOT" and "hot".
pub fn deserialize_condition_map<'de, D, T>(deserializer: D) -> Result<BTreeMap<String, T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    unique_map(deserializer, Ok, |id| format!("Duplicate operating condition key '{id}'"))
}

fn default_version() -> u32 {
    1
}

impl PipingNetwork {
    /// Every entered line-stop stiffness belongs to a line stop and is finite and positive.
    pub fn validate_line_stop_stiffness(&self) -> Result<(), String> {
        for (&id, &k) in &self.stress_data.line_stop_stiffness_kn_m {
            let node = self
                .node(id)
                .ok_or_else(|| format!("lineStopStiffnessKnM references unknown node N{id}"))?;
            if !matches!(node.support, SupportKind::LineStop { .. }) {
                return Err(format!("lineStopStiffnessKnM at N{id}: the node is not a line stop"));
            }
            if !(k.is_finite() && k > 0.0) {
                return Err(format!("lineStopStiffnessKnM at N{id}: {k} kN/m must be finite and greater than 0"));
            }
        }
        Ok(())
    }

    /// For an analysis that cannot apply an entered line-stop stiffness: refuse the model
    /// rather than leave the value out unseen.
    pub fn reject_line_stop_stiffness(&self, analysis: &str) -> Result<(), String> {
        self.validate_line_stop_stiffness()?;
        let nodes: Vec<String> =
            self.stress_data.line_stop_stiffness_kn_m.keys().map(|id| format!("N{id}")).collect();
        if nodes.is_empty() {
            return Ok(());
        }
        Err(format!(
            "{analysis} cannot apply the entered line-stop stiffness (lineStopStiffnessKnM) at {}. No result was computed.",
            nodes.join(", ")
        ))
    }

    pub fn node(&self, id: NodeId) -> Option<&PipingNode> {
        self.nodes.iter().find(|n| n.id == id)
    }

    pub fn edge(&self, id: EdgeId) -> Option<&PipingEdge> {
        self.edges.iter().find(|e| e.id == id)
    }

    pub fn edge_length(&self, edge: &PipingEdge) -> Option<f64> {
        let a = self.node(edge.from)?.position;
        let b = self.node(edge.to)?.position;
        let dx = b[0] - a[0];
        let dy = b[1] - a[1];
        let dz = b[2] - a[2];
        Some((dx * dx + dy * dy + dz * dz).sqrt())
    }
}

/// Joints of ASME B31J-2017 Table 1-1 with a constant SIF (`ii = io = it`).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum PipeJoint {
    /// Item 4.7: double-welded slip-on flange, 1.2.
    DoubleWeldedSlipOnFlange,
    /// Item 4.8: lap joint flange with an ASME B16.9 lap joint stub, 1.6.
    LapJointFlange,
    /// Item 5.1: threaded pipe joint or threaded flange, 2.3.
    Threaded,
}

/// The six branch connection types of ASME B31J-2017 Table 1-1, sketches 2.1 through 2.6.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum BranchType {
    /// Sketch 2.1: ASME B16.9 welding tee.
    WeldingTee,
    /// Sketch 2.2: Reinforced fabricated tee (pad or saddle).
    ReinforcedTee,
    /// Sketch 2.3: Unreinforced fabricated tee (stub-in); Note (7) ceiling.
    FabricatedTee,
    /// Sketch 2.4: Extruded welding tee / extruded outlet.
    ExtrudedOutlet,
    /// Sketch 2.5: Welded-in contour insert (e.g. sweepolet).
    ContourInsert,
    /// Sketch 2.6: Integrally reinforced welded-on fitting (e.g. weldolet).
    WeldedOnFitting,
}
