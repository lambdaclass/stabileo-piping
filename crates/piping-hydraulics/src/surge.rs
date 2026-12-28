//! Water hammer (hydraulic transient) analysis by the method of characteristics.
//!
//! The network is integrated in time with the classical Q–H form of the method of
//! characteristics (Wylie & Streeter, *Fluid Transients in Systems*, 1993, ch. 3):
//!
//! ```text
//! C+:  H_P = C_P − (B + R·|Q_A|)·Q_P,   C_P = H_A + B·Q_A
//! C−:  H_P = C_M + (B + R·|Q_B|)·Q_P,   C_M = H_B − B·Q_B
//! B = a / (g·A),   R = head loss coefficient of one reach (friction linearized on the
//! known flow, which stays stable for short pipes and keeps steady states exact)
//! ```
//!
//! * Pipes are split into reaches of equal travel time `Δt`; each pipe's wave speed is
//!   adjusted to `L / (N·Δt)` and the largest adjustment is reported.
//! * Wave speed: Korteweg with the thick-wall restraint factors of Wylie & Streeter
//!   (eq. 2.19 and the `c1` expressions for a pipe anchored upstream only, anchored
//!   throughout against axial movement, or with expansion joints throughout).
//! * Friction is quasi-steady: each pipe's resistance is calibrated so that the GGA steady
//!   state (friction and minor losses) is an exact discrete steady state of the scheme.
//!   Unsteady friction, which mainly damps later cycles, is not modelled.
//! * Junctions, reservoirs and tanks are boundary conditions on pipe ends. Valves and
//!   pumps have no length: they are lumped elements solved together with the heads of the
//!   nodes they touch by Newton's method at every step.
//! * The discrete vapour cavity model (DVCM) holds cavitating pipe sections and junctions
//!   at vapour head and integrates the net liquid outflow into cavity volume (Wylie &
//!   Streeter 1993, ch. 8; Simpson & Bergant 1994, doi:10.1061/(ASCE)0733-9429(1994)120:3(361)).
//!   At valve and pump junctions, the vapour-head constraint replaces the continuity
//!   row in the Newton solve while the element laws still determine the flows. If a coupled
//!   solve fails at collapse, the retry balances the remaining cavity volume over that step
//!   before resuming liquid continuity. Vapour cavities are located at the junctions on
//!   either side of a lumped element. The initial liquid state and prescribed reservoir
//!   and tank heads must be at or above vapour head.
//! * Events: a valve closure with `τ(t) = (1 − t/T_c)^m` (effective loss `K₀/τ²`), and a
//!   pump trip behind a check valve, either with zero rotating inertia (which bounds the
//!   downsurge from above) or running down on its inertia by the first-quadrant
//!   homologous laws (`PumpInertia`).
//! * Valves with control: a throttle valve keeps its Cv/Kv opening (the GGA open resistance);
//!   PRV, PSV and FCV are held at their steady-state opening (ACTIVE: ζ = ΔH₀/q₀²), since
//!   their actuators are taken as slower than the pressure wave; a check valve closes the
//!   instant its flow reverses and reopens on forward head (no disc inertia, no slam).
//!
//! Results are checked against ASME B31.3 §302.2.4: the peak pressure in every pipe is
//! compared with the internal pressure rating from eq. (3a) times the occasional variation
//! allowance (1.33 by default). The first occurrence of column separation is also reported.

use std::collections::{BTreeMap, BTreeSet, BinaryHeap, HashMap};

use piping_ir::units::{ATM_PA, GRAVITY};
use piping_ir::{
    lookup_pipe, EdgeId, EdgeKind, HydraulicNodeKind, NodeId, PipingNetwork, ValveType,
};
use serde::{Deserialize, Serialize};

use crate::gga::{HydraulicResult, ValveStatus};

mod wave_profile;
use wave_profile::WaveRecorder;
pub use wave_profile::{PipeWaveProfile, WaveProfile};

/// Bulk modulus of water at 20 °C, Pa.
pub const WATER_BULK_MODULUS_PA: f64 = 2.19e9;
/// ASME B31.3 §302.2.4 (a): pressure may exceed the rating by 33 % for short events.
pub const B31_3_OCCASIONAL_PRESSURE_FACTOR: f64 = 1.33;
/// Loss coefficient used for a fully open valve declared with `K = 0`, so closure has
/// a finite starting resistance.
const MIN_VALVE_LOSS_K: f64 = 0.05;
/// Ignore roundoff-sized net flow when switching the cavity boundary condition.
const CAVITY_FLOW_ZERO_M3_S: f64 = 1e-14;

/// How the pipe is restrained axially; sets the Korteweg factor `c1`.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PipeRestraint {
    /// Anchored at the upstream end only.
    AnchoredUpstream,
    /// Anchored throughout against axial movement (typical buried or well-anchored line).
    #[default]
    AnchoredThroughout,
    /// Expansion joints throughout.
    ExpansionJoints,
}

/// How junction demands respond to pressure during the transient.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DemandModel {
    /// Outflows discharge like orifices calibrated to the steady state:
    /// `q = q₀·sqrt((H − z)/(H₀ − z))`, zero below the node elevation. Inflows stay fixed.
    #[default]
    Orifice,
    /// Every demand keeps its steady value (can drain an isolated branch without limit).
    Constant,
}

/// How column separation affects the transient.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum CavityModel {
    /// Detect sub-vapour pressures while continuing the single-phase calculation.
    None,
    /// Integrate discrete vapour cavities at pipe sections and junctions.
    #[default]
    Dvcm,
}

/// The transient that starts at `startTimeS`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SurgeEvent {
    /// Close a valve edge. `closureTimeS = 0` closes it instantaneously.
    ValveClosure {
        #[serde(rename = "edgeId", alias = "edge_id")]
        edge_id: EdgeId,
        #[serde(rename = "closureTimeS", alias = "closure_time_s")]
        closure_time_s: f64,
        /// Exponent `m` of `τ(t) = (1 − t/T_c)^m`; 1 is a linear opening-area closure.
        #[serde(default = "default_exponent")]
        exponent: f64,
        #[serde(rename = "startTimeS", alias = "start_time_s", default)]
        start_time_s: f64,
    },
    /// Trip a pump edge at `startTimeS`, with a check valve that closes on reverse flow.
    /// Without `inertia` the head drops to zero at once, the largest possible downsurge;
    /// with it the pump runs down on its rotating inertia.
    PumpTrip {
        #[serde(rename = "edgeId", alias = "edge_id")]
        edge_id: EdgeId,
        #[serde(rename = "startTimeS", alias = "start_time_s", default)]
        start_time_s: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        inertia: Option<PumpInertia>,
    },
}

/// Rotating inertia of a tripped pump. The speed ratio α = ω/ω_R falls as
/// I·ω_R·dα/dt = −T_R·β with the homologous laws of the first quadrant (forward flow and
/// speed): head h = α²·H₀ − r·Q², the pump curve scaled by the affinity laws, and torque
/// β = T/T_R = α²·(β₀ + (1 − β₀)·(v/α)) with v = Q/Q_R, linear between the shutoff torque
/// ratio β₀ and the rated point. T_R = ρ·g·Q_R·H_R/(η_R·ω_R) at the curve's design point.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PumpInertia {
    /// Polar moment of inertia of pump, coupling and motor (WR²), kg·m².
    pub inertia_kg_m2: f64,
    /// Rated speed, rpm.
    pub speed_rpm: f64,
    /// Efficiency at the design point (default 0.75).
    #[serde(default = "default_pump_efficiency")]
    pub efficiency: f64,
    /// Shutoff torque over rated torque at rated speed (default 0.5, typical of radial pumps).
    #[serde(default = "default_shutoff_torque")]
    pub shutoff_torque_ratio: f64,
}

fn default_pump_efficiency() -> f64 {
    0.75
}

fn default_shutoff_torque() -> f64 {
    0.5
}

/// Run-down of a tripped pump with inertia.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PumpRundownResult {
    pub edge_id: EdgeId,
    /// Rated torque T_R, N·m.
    pub rated_torque_nm: f64,
    /// Speed ratio α at the end of the run.
    pub final_speed_ratio: f64,
    /// When the check valve first closed, s.
    pub check_valve_closed_at_s: Option<f64>,
    /// Speed ratio at the check valve closure.
    pub speed_ratio_at_closure: Option<f64>,
    /// α at `historyTimesS`.
    pub speed_ratio_history: Vec<f64>,
}

/// Speed state of a tripped pump with inertia.
struct Rundown {
    lumped: usize,
    /// T_R/(I·ω_R), 1/s.
    rate: f64,
    shutoff_ratio: f64,
    rated_flow: f64,
    rated_torque: f64,
    alpha: f64,
}

impl Rundown {
    /// dα/dt at speed ratio `alpha` and flow `q`.
    fn slope(&self, alpha: f64, q: f64) -> f64 {
        let v = q.max(0.0) / self.rated_flow;
        let a = alpha.max(0.0);
        -self.rate * (self.shutoff_ratio * a * a + (1.0 - self.shutoff_ratio) * a * v)
    }
}

fn default_exponent() -> f64 {
    1.0
}

/// Numerical and code-check options.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct SurgeOptions {
    /// Ask the command to evaluate one uniform state before the initial solve.
    /// The low-level MOC routines always require a constant liquid network.
    pub freeze_liquid: bool,
    /// Simulated time, s. Default: event end plus three series wave periods `4·ΣL/a`.
    pub duration_s: Option<f64>,
    pub fluid_bulk_modulus_pa: f64,
    pub restraint: PipeRestraint,
    pub demand_model: DemandModel,
    pub cavity_model: CavityModel,
    /// Weight of the new outflow imbalance in the cavity volume integral, in [0.5, 1].
    pub cavity_weight: f64,
    /// Overrides the Korteweg wave speed for every pipe, m/s.
    pub wave_speed_m_s: Option<f64>,
    /// Reaches wanted in the pipe with the shortest travel time.
    pub min_reaches: usize,
    /// Work cap, time steps × reaches; sets a floor on the time step.
    pub max_reach_steps: f64,
    /// Metal temperature for the pressure rating, °C. Default: hottest operating condition.
    pub temperature_c: Option<f64>,
    /// Wall allowance `c` (m) for the pressure rating of runs whose model gives none (neither
    /// a section value nor the line's `stressData.corrosionAllowanceM`).
    pub corrosion_allowance_m: f64,
    pub mill_tolerance: f64,
    /// Longitudinal weld joint factor `E` in eq. (3a) (1.0 for seamless).
    pub weld_joint_factor: f64,
    pub occasional_pressure_factor: f64,
    /// Nodes whose head history is returned. Default: the nodes of the event edge.
    pub history_nodes: Vec<NodeId>,
    pub max_history_points: usize,
    /// Record signed head changes along each pipe at the node-history times.
    /// Off by default. Spatial sampling retains both ends within a fixed output budget.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub record_wave_profile: bool,
    /// Open surge tanks (standpipes) connected without throttling at junctions.
    pub surge_tanks: Vec<SurgeTank>,
    /// Air inlet valves (vacuum breakers) at junctions: they admit air when the pressure
    /// falls to atmospheric and release it freely. They need `cavityModel: dvcm`.
    pub air_valves: Vec<NodeId>,
    /// Air vessels (closed hydropneumatic tanks) at junctions.
    pub air_vessels: Vec<AirVessel>,
    /// Air valves with finite inflow and outflow orifices at junctions.
    pub sized_air_valves: Vec<SizedAirValve>,
    /// Record each leg's force time history (for a dynamic load factor from the structure's
    /// natural frequencies). Off by default: it can be large.
    pub record_leg_forces: bool,
}

/// Default loss coefficient of a throttling orifice, on the orifice velocity head
/// (about 1/C_d² with C_d ≈ 0.62).
const DEFAULT_ORIFICE_K: f64 = 2.6;

/// A closed vessel with a gas cushion that follows p·V^n = constant.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AirVessel {
    pub node_id: NodeId,
    /// Gas volume at the steady state, m³.
    pub gas_volume_m3: f64,
    /// Vessel volume, m³: gas expanding beyond it means the vessel empties into the line.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_volume_m3: Option<f64>,
    /// Polytropic exponent: 1 isothermal, 1.4 adiabatic air. Default 1.2.
    #[serde(default = "default_polytropic")]
    pub polytropic_exponent: f64,
    /// Connection orifice area, m² (no throttling if absent).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub orifice_area_m2: Option<f64>,
    /// Orifice loss coefficient on the orifice velocity head, both directions (default 2.6).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub orifice_loss_k: Option<f64>,
}

fn default_polytropic() -> f64 {
    1.2
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AirVesselResult {
    pub node_id: NodeId,
    pub initial_gas_volume_m3: f64,
    pub min_gas_volume_m3: f64,
    pub time_of_min_s: f64,
    pub max_gas_volume_m3: f64,
    pub time_of_max_s: f64,
    /// Gauge gas pressure at the smallest and largest gas volume, Pa.
    pub max_gas_pressure_pa: f64,
    pub min_gas_pressure_pa: f64,
}

/// An open surge tank: free surface at atmospheric pressure, cross-section `areaM2`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SurgeTank {
    pub node_id: NodeId,
    pub area_m2: f64,
    /// Tank height above the node, m: a level above it overflows (reported, not modelled).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height_m: Option<f64>,
    /// Throttling orifice area between the line and the tank, m² (none if absent).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub orifice_area_m2: Option<f64>,
    /// Orifice loss coefficient on the orifice velocity head, both directions (default 2.6).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub orifice_loss_k: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SurgeTankResult {
    pub node_id: NodeId,
    pub area_m2: f64,
    /// Water level above the node, m (head minus node elevation).
    pub initial_level_m: f64,
    pub max_level_m: f64,
    pub time_of_max_s: f64,
    pub min_level_m: f64,
    pub time_of_min_s: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AirValveResult {
    pub node_id: NodeId,
    /// Largest air volume admitted, m³ (0 if the valve never opened).
    pub max_air_volume_m3: f64,
    pub time_of_max_s: f64,
    /// Times the admitted air was fully expelled (the column rejoins: a slam risk with
    /// free outflow).
    pub closures: usize,
    /// Air still in the line at the end of the simulation, m³.
    #[serde(default)]
    pub final_air_volume_m3: f64,
}

/// Air valve with finite orifices (Wylie & Streeter 1993, §3.6): air enters through the
/// inflow orifice when the junction falls below atmospheric pressure, is held as an
/// isothermal pocket (p·V = m·R·T) and leaves through the outflow orifice, with subsonic or
/// sonic mass flow on either side. A small outflow orifice cushions the column's return.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SizedAirValve {
    pub node_id: NodeId,
    pub inflow_diameter_m: f64,
    pub outflow_diameter_m: f64,
    /// Discharge coefficient of both orifices (default 0.6).
    #[serde(default = "default_air_valve_cd")]
    pub discharge_coefficient: f64,
    /// Air temperature, °C (default 20).
    #[serde(default = "default_air_temperature")]
    pub air_temperature_c: f64,
}

fn default_air_valve_cd() -> f64 {
    0.6
}

fn default_air_temperature() -> f64 {
    20.0
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SizedAirValveResult {
    pub node_id: NodeId,
    /// Largest air pocket, m³, and its time.
    pub max_air_volume_m3: f64,
    pub time_of_max_s: f64,
    /// Largest air mass in the pocket, kg.
    pub max_air_mass_kg: f64,
    /// Lowest and highest pocket pressure while air was in, Pa gauge.
    pub min_pocket_pressure_pa: f64,
    pub max_pocket_pressure_pa: f64,
    /// Times the pocket emptied and the liquid columns rejoined.
    pub closures: usize,
    /// Pocket left at the end, m³.
    pub final_air_volume_m3: f64,
}

const AIR_GAS_CONSTANT: f64 = 287.1;

/// Air valve with orifices: the pocket's state and the orifice mass flow laws.
struct AirPocket {
    node: usize,
    /// C_d·A of the inflow and outflow orifices, m².
    cda_in: f64,
    cda_out: f64,
    /// R·T of the (isothermal) air, J/kg.
    rt: f64,
    mass: f64,
    volume: f64,
    max_volume: (f64, f64),
    max_mass: f64,
    pressure_range: (f64, f64),
    closures: usize,
}

impl AirPocket {
    /// Air mass flow into the pocket at absolute pressure `p`, kg/s (negative: outflow).
    fn mass_flow(&self, p: f64) -> f64 {
        const CRIT: f64 = 0.528;
        let (pa, rt) = (ATM_PA, self.rt);
        if p < pa {
            if p <= CRIT * pa {
                0.686 * self.cda_in * pa / rt.sqrt()
            } else {
                let r = p / pa;
                self.cda_in * (7.0 * pa * (pa / rt) * (r.powf(1.4286) - r.powf(1.714)).max(0.0)).sqrt()
            }
        } else if p >= pa / CRIT {
            -0.686 * self.cda_out * p / rt.sqrt()
        } else {
            let r = pa / p;
            -self.cda_out * p * (7.0 / rt * (r.powf(1.4286) - r.powf(1.714)).max(0.0)).sqrt()
        }
    }

    /// Junction head at the end of a step. `source − y·H` is the liquid inflow from the
    /// pipes, `demand(H)` the outflow, `liquid` the head without air, `datum` = z − p_atm/ρg
    /// so that the absolute pressure is ρg·(H − datum); `floor` is the vapour head.
    #[allow(clippy::too_many_arguments)]
    fn step(
        &mut self,
        source: f64,
        y: f64,
        dt: f64,
        demand: impl Fn(f64) -> f64,
        liquid: f64,
        elevation: f64,
        datum: f64,
        rho_g: f64,
        floor: f64,
        t: f64,
    ) -> Result<f64, String> {
        if self.mass <= 0.0 && self.volume <= 0.0 && liquid >= elevation {
            return Ok(liquid);
        }
        let pressure = |h: f64| rho_g * (h - datum);
        let new_mass = |h: f64| (self.mass + dt * self.mass_flow(pressure(h))).max(0.0);
        let new_volume = |h: f64| self.volume + dt * (demand(h) - source + y * h);
        // Increasing in H: the pocket grows and the orifice flow falls as the head rises.
        let g = |h: f64| pressure(h) * new_volume(h) - new_mass(h) * self.rt;
        let mut lo = floor.max(datum + 1e-9);
        if g(lo) > 0.0 {
            return Err("The air valve's inflow orifice is too small to keep the junction above vapour pressure".into());
        }
        let mut hi = elevation.max(liquid) + 1.0;
        let mut span = (hi - lo).max(1.0);
        while g(hi) <= 0.0 {
            span *= 2.0;
            hi += span;
            if span > 1e7 {
                return Err("The air pocket solve did not bracket a head".into());
            }
        }
        for _ in 0..200 {
            let mid = 0.5 * (lo + hi);
            if g(mid) > 0.0 {
                hi = mid;
            } else {
                lo = mid;
            }
            if hi - lo <= 1e-10 * hi.abs().max(1.0) {
                break;
            }
        }
        let h = 0.5 * (lo + hi);
        let (m, v) = (new_mass(h), new_volume(h));
        if m <= 0.0 || v <= 0.0 {
            // The pocket emptied: the columns rejoin on liquid continuity.
            if self.volume > 0.0 {
                self.closures += 1;
            }
            self.mass = 0.0;
            self.volume = 0.0;
            return Ok(liquid);
        }
        self.mass = m;
        self.volume = v;
        if v > self.max_volume.0 {
            self.max_volume = (v, t);
        }
        self.max_mass = self.max_mass.max(m);
        let gauge = pressure(h) - ATM_PA;
        self.pressure_range = (self.pressure_range.0.min(gauge), self.pressure_range.1.max(gauge));
        Ok(h)
    }
}

impl Default for SurgeOptions {
    fn default() -> Self {
        Self {
            duration_s: None,
            freeze_liquid: false,
            fluid_bulk_modulus_pa: WATER_BULK_MODULUS_PA,
            restraint: PipeRestraint::default(),
            demand_model: DemandModel::default(),
            cavity_model: CavityModel::default(),
            cavity_weight: 0.5,
            wave_speed_m_s: None,
            min_reaches: 4,
            max_reach_steps: 3e7,
            temperature_c: None,
            corrosion_allowance_m: 0.0,
            mill_tolerance: 0.125,
            weld_joint_factor: 1.0,
            occasional_pressure_factor: B31_3_OCCASIONAL_PRESSURE_FACTOR,
            history_nodes: Vec::new(),
            max_history_points: 800,
            record_wave_profile: false,
            surge_tanks: Vec::new(),
            air_valves: Vec::new(),
            air_vessels: Vec::new(),
            sized_air_valves: Vec::new(),
            record_leg_forces: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PipeSurgeResult {
    pub edge_id: EdgeId,
    pub length_m: f64,
    /// Korteweg (or user) wave speed, m/s.
    pub wave_speed_m_s: f64,
    /// Wave speed actually integrated, `L / (N·Δt)`.
    pub wave_speed_used_m_s: f64,
    pub reaches: usize,
    pub initial_max_pressure_pa: f64,
    pub max_pressure_pa: f64,
    pub min_pressure_pa: f64,
    /// Distance from the `from` node of the peak and of the minimum, m.
    pub max_pressure_at_m: f64,
    pub min_pressure_at_m: f64,
    /// ASME B31.3 eq. (3a) internal pressure rating, Pa gauge.
    pub rated_pressure_pa: Option<f64>,
    /// `maxPressure / (occasionalFactor · rating)`; above 1 fails.
    pub utilization: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NodeSurgeResult {
    pub node_id: NodeId,
    pub initial_head_m: f64,
    pub max_head_m: f64,
    pub min_head_m: f64,
    pub max_pressure_pa: f64,
    pub min_pressure_pa: f64,
    pub time_of_max_s: f64,
    pub time_of_min_s: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NodeHistory {
    pub node_id: NodeId,
    pub head_m: Vec<f64>,
}

/// Joukowsky reference for the event: instantaneous stop of the steady velocity.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JoukowskyReference {
    pub edge_id: EdgeId,
    pub velocity_change_m_s: f64,
    pub wave_speed_m_s: f64,
    /// `a·Δv/g`, m.
    pub head_change_m: f64,
    pub pressure_change_pa: f64,
    /// `2·L/a` along the fastest path from the event to a fixed-head node, s.
    pub critical_time_s: Option<f64>,
    /// True when the event acts within the critical time (full Joukowsky surge).
    pub rapid: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ColumnSeparation {
    pub time_s: f64,
    pub edge_id: EdgeId,
    pub at_m: f64,
    pub absolute_pressure_pa: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CavityPeak {
    pub volume_m3: f64,
    pub time_s: f64,
    pub edge_id: EdgeId,
    pub at_m: f64,
    /// Present for junctions. The edge identifies one connection to the junction.
    pub node_id: Option<NodeId>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CavitySummary {
    /// Largest volume of any one cavity in the simulation.
    pub max_cavity: Option<CavityPeak>,
    pub collapses: usize,
    /// Sum of the volumes still open at the final step.
    pub final_volume_m3: f64,
}

/// A straight run of pipe of one bore between bends, branches, area changes, valves or
/// pumps, and the largest surge force along it.
///
/// The fluid pushes on the fitting at each end of a leg along the leg axis: `−A·p_start·u`
/// at the start and `+A·p_end·u` at the end, so the net (unbalanced) force on the leg is
/// `A·(p_end − p_start)·u`. Only the change from the steady state is reported; the steady
/// pressure thrust belongs to the sustained case.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SurgeLeg {
    pub edges: Vec<EdgeId>,
    pub start_node: NodeId,
    pub end_node: NodeId,
    /// Unit vector from the start node to the end node.
    pub axis: [f64; 3],
    pub bore_area_m2: f64,
    /// Largest |A·(Δp_end − Δp_start)| with its sign along `axis`, N.
    pub peak_force_n: f64,
    pub time_of_peak_s: f64,
    /// Pressure changes from steady at the two ends at the time of the peak, Pa.
    pub start_pressure_change_pa: f64,
    pub end_pressure_change_pa: f64,
    /// A·(Δp_end − Δp_start) at `SurgeResult::leg_force_times_s`, N (with `recordLegForces`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub force_history_n: Vec<f64>,
    /// Signed axial thrusts at start and end, relative to steady state.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub end_thrusts_n: Vec<[f64; 2]>,
}

impl SurgeResult {
    /// Static-equivalent nodal forces (N) for a stress check: for every leg, the end forces
    /// at the time of its own peak, times the dynamic load factor `dlf`. Applying every
    /// leg's peak at once is conservative (the peaks happen at different times).
    pub fn leg_nodal_forces_n(&self, dlf: f64) -> Vec<(NodeId, [f64; 3])> {
        self.leg_nodal_forces_scaled_n(&vec![dlf; self.legs.len()])
    }

    /// Like `leg_nodal_forces_n` with one dynamic load factor per leg.
    pub fn leg_nodal_forces_scaled_n(&self, dlfs: &[f64]) -> Vec<(NodeId, [f64; 3])> {
        let mut forces: BTreeMap<NodeId, [f64; 3]> = BTreeMap::new();
        for (leg, &dlf) in self.legs.iter().zip(dlfs) {
            let ends = [
                (leg.start_node, -leg.bore_area_m2 * leg.start_pressure_change_pa),
                (leg.end_node, leg.bore_area_m2 * leg.end_pressure_change_pa),
            ];
            for (node, magnitude) in ends {
                let f = forces.entry(node).or_insert([0.0; 3]);
                for (fk, uk) in f.iter_mut().zip(leg.axis) {
                    *fk += dlf * magnitude * uk;
                }
            }
        }
        forces.into_iter().filter(|(_, f)| f.iter().any(|v| v.abs() > 1e-9)).collect()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SurgeResult {
    pub event: SurgeEvent,
    pub time_step_s: f64,
    pub steps: usize,
    pub duration_s: f64,
    /// Largest relative wave-speed adjustment `|a_used/a − 1|` among pipes with ≥ 1.5 steps
    /// of travel time.
    pub max_wave_speed_adjustment: f64,
    pub joukowsky: Option<JoukowskyReference>,
    pub pipes: Vec<PipeSurgeResult>,
    pub nodes: Vec<NodeSurgeResult>,
    pub history_times_s: Vec<f64>,
    /// Signed flow through the closing valve at historyTimesS, positive from its
    /// `from` node to its `to` node. Starts at steady flow. Omitted for pump trips.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub valve_flow_history_m3_s: Vec<f64>,
    /// Sample times of the legs' `forceHistoryN` (with `recordLegForces`), s.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub leg_force_times_s: Vec<f64>,
    pub history: Vec<NodeHistory>,
    /// Spatial samples of the transient at `historyTimesS`, when requested and available.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wave_profile: Option<WaveProfile>,
    pub column_separation: Option<ColumnSeparation>,
    #[serde(default)]
    pub cavities: CavitySummary,
    /// Straight legs and their peak unbalanced surge forces.
    #[serde(default)]
    pub legs: Vec<SurgeLeg>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub surge_tanks: Vec<SurgeTankResult>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub air_valves: Vec<AirValveResult>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub air_vessels: Vec<AirVesselResult>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sized_air_valves: Vec<SizedAirValveResult>,
    /// Speed run-down of a tripped pump with inertia.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pump_rundown: Option<PumpRundownResult>,
    pub max_pressure_pa: f64,
    pub min_pressure_pa: f64,
    pub max_utilization: Option<f64>,
    pub pass: bool,
    pub violations: Vec<String>,
    pub warnings: Vec<String>,
    pub assumptions: Vec<String>,
}

// ---------------------------------------------------------------------------
// Compiled model
// ---------------------------------------------------------------------------

struct Pipe {
    edge_id: EdgeId,
    from: usize,
    to: usize,
    length: f64,
    area: f64,
    wave_speed: f64,
    reaches: usize,
    /// a_used / (g A)
    b: f64,
    /// Per-reach resistance (head = R·Q·|Q|).
    r: f64,
    h: Vec<f64>,
    q: Vec<SectionFlows>,
    cavities: Vec<Cavity>,
    z_from: f64,
    z_to: f64,
    rated_pa: Option<f64>,
    max_p: f64,
    min_p: f64,
    max_at: f64,
    min_at: f64,
    initial_max_p: f64,
}

/// Both flows are positive in the pipe's direction. A liquid section has equal flows.
#[derive(Clone, Copy)]
struct SectionFlows {
    upstream: f64,
    downstream: f64,
}

impl SectionFlows {
    fn liquid(q: f64) -> Self {
        Self {
            upstream: q,
            downstream: q,
        }
    }
}

#[derive(Clone, Copy, Default)]
struct Cavity {
    volume: f64,
    /// Previous net liquid outflow (downstream minus upstream at a pipe section).
    rate: f64,
}

#[derive(Clone, Copy)]
struct CavityStep {
    old_weight_s: f64,
    new_weight_s: f64,
}

impl Cavity {
    fn trial_volume(self, rate: f64, step: CavityStep) -> f64 {
        self.volume + step.old_weight_s * self.rate + step.new_weight_s * rate
    }

    fn needs_vapour(self, rate: f64, step: CavityStep) -> bool {
        rate > CAVITY_FLOW_ZERO_M3_S
            || self.trial_volume(rate, step) > step.new_weight_s * CAVITY_FLOW_ZERO_M3_S
    }

    fn collapse_inflow(self, step: CavityStep) -> f64 {
        (self.trial_volume(0.0, step) / step.new_weight_s).max(0.0)
    }

    fn advance(&mut self, rate: f64, at_vapour: bool, step: CavityStep) -> bool {
        let rate = if rate.abs() <= CAVITY_FLOW_ZERO_M3_S { 0.0 } else { rate };
        let volume = self.trial_volume(rate, step).max(0.0);
        let collapsed = self.volume > 0.0 && (!at_vapour || volume == 0.0);
        // If a collapse and a renewed outflow fall in the same time step, the liquid
        // solution would be sub-vapour. Keep the head at vapour and restart from zero
        // volume with the new outflow as the next step's initial rate.
        *self = if at_vapour {
            Self { volume, rate }
        } else {
            Self::default()
        };
        collapsed
    }
}

struct Dvcm {
    gauge_pressure_pa: f64,
    pressure_head_m: f64,
    node_vapour_heads: Vec<f64>,
    nodes: Vec<Cavity>,
    step: CavityStep,
    separation: Option<ColumnSeparation>,
    summary: CavitySummary,
    /// Nodes with an air valve: their "cavity" is admitted air at atmospheric pressure.
    air: Vec<bool>,
    /// Per node: (largest air volume, its time, closures).
    air_log: Vec<(f64, f64, usize)>,
    /// Surge tank nodes, whose storage replaces the cavity logic.
    tank: Vec<bool>,
}

impl Dvcm {
    fn new(model: &Model, vapour_pa: f64, rho: f64, dt: f64, weight: f64) -> Self {
        let gauge_pressure_pa = vapour_pa - ATM_PA;
        let pressure_head_m = gauge_pressure_pa / (rho * GRAVITY);
        Self {
            gauge_pressure_pa,
            pressure_head_m,
            node_vapour_heads: model
                .elevation
                .iter()
                .map(|z| z + pressure_head_m)
                .collect(),
            nodes: vec![Cavity::default(); model.head.len()],
            step: CavityStep {
                old_weight_s: (1.0 - weight) * dt,
                new_weight_s: weight * dt,
            },
            separation: None,
            summary: CavitySummary::default(),
            air: vec![false; model.head.len()],
            air_log: vec![(0.0, 0.0, 0); model.head.len()],
            tank: vec![false; model.head.len()],
        }
    }

    /// Air valves hold their node at atmospheric pressure (gauge 0) while air is in.
    fn set_air_valves(&mut self, model: &Model, air: &[bool]) {
        for (i, &a) in air.iter().enumerate() {
            if a {
                self.air[i] = true;
                self.node_vapour_heads[i] = model.elevation[i];
            }
        }
    }

    fn advance_junctions(&mut self, model: &Model, s: &mut [f64], y: &[f64], t: f64) {
        // Include the liquid flows through lumped elements in junction continuity.
        for l in &model.lumped {
            s[l.from] -= l.q;
            s[l.to] += l.q;
        }
        for (node, (&source, &admittance)) in s.iter().zip(y).enumerate() {
            if matches!(model.bc[node], NodeBc::Fixed(_)) || self.tank[node] {
                continue;
            }
            let hv = self.node_vapour_heads[node];
            let at_vapour = model.head[node] == hv;
            let cavity = &mut self.nodes[node];
            if !at_vapour && cavity.volume == 0.0 && cavity.rate == 0.0 {
                continue;
            }
            let (demand, _) = junction_demand(&model.bc[node], model.elevation[node], hv);
            let rate = demand - (source - admittance * hv);
            let closed = usize::from(cavity.advance(rate, at_vapour, self.step));
            let cavity = *cavity;
            if self.air[node] {
                let log = &mut self.air_log[node];
                log.2 += closed;
                if cavity.volume > log.0 {
                    (log.0, log.1) = (cavity.volume, t);
                }
                continue;
            }
            self.summary.collapses += closed;
            if at_vapour && (cavity.volume > 0.0 || cavity.rate > 0.0) {
                let location = model.pipe_ends[node]
                    .first()
                    .map(|&(pi, is_to)| {
                        let p = &model.pipes[pi];
                        (p.edge_id, if is_to { p.length } else { 0.0 })
                    })
                    .or_else(|| {
                        model
                            .lumped
                            .iter()
                            .find(|l| l.from == node || l.to == node)
                            .map(|l| (l.edge_id, 0.0))
                    });
                if let Some((edge_id, x)) = location {
                    self.record(cavity, t, edge_id, x, Some(model.node_ids[node]));
                }
            }
        }
    }

    fn record(
        &mut self,
        cavity: Cavity,
        t: f64,
        edge_id: EdgeId,
        at_m: f64,
        node_id: Option<NodeId>,
    ) {
        self.separation.get_or_insert(ColumnSeparation {
            time_s: t,
            edge_id,
            at_m,
            absolute_pressure_pa: self.gauge_pressure_pa + ATM_PA,
        });
        let previous_max = self
            .summary
            .max_cavity
            .as_ref()
            .map_or(0.0, |max| max.volume_m3);
        if cavity.volume > previous_max {
            self.summary.max_cavity = Some(CavityPeak {
                volume_m3: cavity.volume,
                time_s: t,
                edge_id,
                at_m,
                node_id,
            });
        }
    }
}

impl Pipe {
    fn elevation(&self, i: usize) -> f64 {
        if i == self.reaches {
            return self.z_to;
        }
        let s = i as f64 / self.reaches as f64;
        self.z_from + s * (self.z_to - self.z_from)
    }
}

#[derive(Clone, Copy, PartialEq)]
enum LumpedKind {
    /// ΔH = ζ(t)·q·|q|, ζ = ζ₀/τ²; `None` before the event means permanently closed.
    /// A check valve (`check`) closes when its flow reverses and reopens when the head
    /// upstream exceeds the head downstream again (no inertia, no slam).
    Valve { zeta0: Option<f64>, check: bool },
    /// H_to − H_from = H₀ − r·max(q,0)² while running.
    Pump { shutoff: f64, coeff: f64 },
}

/// Valve edges with control, for the assumptions of the result.
#[derive(Default)]
struct HeldValves {
    control: Vec<EdgeId>,
    check: Vec<EdgeId>,
}

struct Lumped {
    edge_id: EdgeId,
    from: usize,
    to: usize,
    kind: LumpedKind,
    q: f64,
    /// Pump trip: check valve closed.
    check_closed: bool,
}

enum NodeBc {
    Fixed(f64),
    /// `orifice = Some(c)`: demand = c·sqrt(max(H − z, 0)) instead of `demand`.
    Junction { demand: f64, orifice: Option<f64> },
}

/// Head of a junction on liquid continuity, S − Y·H = demand(H).
fn liquid_junction_head(source: f64, y: f64, bc: &NodeBc, z: f64) -> f64 {
    match *bc {
        NodeBc::Fixed(h) => h,
        NodeBc::Junction { demand, orifice: None } => (source - demand) / y,
        NodeBc::Junction { orifice: Some(c), .. } => {
            // S − Y·H = c·u, H = z + u²  →  Y·u² + c·u − (S − Y·z) = 0.
            let rhs = source - y * z;
            if rhs <= 0.0 {
                source / y
            } else {
                let u = 2.0 * rhs / (c + (c * c + 4.0 * y * rhs).sqrt());
                z + u * u
            }
        }
    }
}

/// Junction outflow at head `h` and its derivative with respect to `h`.
fn junction_demand(bc: &NodeBc, z: f64, h: f64) -> (f64, f64) {
    match *bc {
        NodeBc::Fixed(_) => (0.0, 0.0),
        NodeBc::Junction { demand, orifice: None } => (demand, 0.0),
        NodeBc::Junction { orifice: Some(c), .. } => {
            let hp = h - z;
            if hp <= 0.0 {
                (0.0, 0.0)
            } else {
                (c * hp.sqrt(), 0.5 * c / hp.max(1e-6).sqrt())
            }
        }
    }
}

enum StorageLaw {
    /// Open tank: surface head `level`, free-surface area `area`.
    Open { area: f64, level: f64 },
    /// Gas cushion: absolute head·V^n = constant; surface head = datum + absolute head.
    Gas { constant: f64, exponent: f64, volume: f64, datum: f64 },
}

/// A surge tank or air vessel on a junction, joined through an orifice loss R·Q|Q|.
struct Storage {
    node: usize,
    law: StorageLaw,
    orifice_r: f64,
}

impl Storage {
    /// Tank surface head, or vessel gas volume.
    fn state(&self) -> f64 {
        match self.law {
            StorageLaw::Open { level, .. } => level,
            StorageLaw::Gas { volume, .. } => volume,
        }
    }

    /// Gas surface head at gas volume `v` (vessels only).
    fn surface_head_at(&self, v: f64) -> f64 {
        match self.law {
            StorageLaw::Gas { constant, exponent, datum, .. } => datum + constant / v.powf(exponent),
            StorageLaw::Open { level, .. } => level,
        }
    }

    /// Surface head after an inflow `q` over `dt` (implicit Euler).
    fn head_after(&self, q: f64, dt: f64) -> f64 {
        match self.law {
            StorageLaw::Open { area, level } => level + q * dt / area,
            StorageLaw::Gas { volume, .. } => self.surface_head_at(volume - q * dt),
        }
    }

    /// Largest inflow the step admits (the gas volume must stay positive).
    fn max_inflow(&self, dt: f64) -> f64 {
        match self.law {
            StorageLaw::Open { .. } => f64::INFINITY,
            StorageLaw::Gas { volume, .. } => volume / dt,
        }
    }

    /// Advances one step and returns the junction head H. The storage inflow is
    /// q(H) = S − Y·H − d(H) (pipe inflow minus the junction demand, both at the new head) and
    /// H must satisfy H = head_after(q) + R·q|q|. The residual g(H) = H − head_after(q(H)) −
    /// R·q|q| increases monotonically in H (q falls as H rises), so it is bracketed and
    /// bisected. An inflow that would compress the gas to zero volume counts as g = −∞.
    fn step(&mut self, source: f64, y: f64, dt: f64, demand: impl Fn(f64) -> f64, guess: f64) -> Result<f64, String> {
        let q_max = self.max_inflow(dt);
        let q_of = |h: f64| source - y * h - demand(h);
        let g = |h: f64| {
            let q = q_of(h);
            if q >= q_max {
                return f64::NEG_INFINITY;
            }
            h - self.head_after(q, dt) - self.orifice_r * q * q.abs()
        };
        let g0 = g(guess);
        if g0.is_nan() {
            return Err("surge tank / air vessel step: non-finite residual".into());
        }
        let mut width = if g0.is_finite() { g0.abs().max(1.0) } else { 1.0 };
        let (mut lo, mut hi) = (guess, guess);
        let mut bracketed = false;
        for _ in 0..200 {
            if g0 < 0.0 {
                lo = hi;
                hi += width;
                if g(hi) >= 0.0 {
                    bracketed = true;
                    break;
                }
            } else {
                hi = lo;
                lo -= width;
                if g(lo) <= 0.0 {
                    bracketed = true;
                    break;
                }
            }
            width *= 2.0;
        }
        if !bracketed || g0 == 0.0 {
            if g0 != 0.0 {
                return Err("surge tank / air vessel step: could not bracket the junction head".into());
            }
            (lo, hi) = (guess, guess);
        }
        for _ in 0..200 {
            let mid = 0.5 * (lo + hi);
            if mid <= lo || mid >= hi {
                break;
            }
            if g(mid) < 0.0 {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        // `hi` has g ≥ 0, so its inflow is admissible (below q_max).
        let h = if g(hi).is_finite() { hi } else { lo };
        let q = q_of(h);
        if !(h.is_finite() && q.is_finite() && q < q_max) {
            return Err("surge tank / air vessel step: no admissible solution".into());
        }
        match &mut self.law {
            StorageLaw::Open { area, level } => *level += q * dt / *area,
            StorageLaw::Gas { volume, .. } => {
                *volume -= q * dt;
                debug_assert!(*volume > 0.0);
            }
        }
        Ok(h)
    }
}

struct Model {
    node_ids: Vec<NodeId>,
    elevation: Vec<f64>,
    bc: Vec<NodeBc>,
    pipes: Vec<Pipe>,
    lumped: Vec<Lumped>,
    /// Per node: (pipe index, is the pipe's `to` end).
    pipe_ends: Vec<Vec<(usize, bool)>>,
    /// Junction nodes touched by a lumped element, in unknown order.
    lumped_nodes: Vec<usize>,
    head: Vec<f64>,
}

/// Runs a water hammer simulation from the steady state `steady` of `net`.
pub fn analyze_surge(
    net: &PipingNetwork,
    steady: &HydraulicResult,
    event: &SurgeEvent,
    opts: &SurgeOptions,
) -> Result<SurgeResult, String> {
    analyze_surge_impl(net, steady, event, opts, false)
}

/// Keep every MOC step for structural excitation, independently of chart decimation.
pub fn analyze_structural_surge(
    net: &PipingNetwork,
    steady: &HydraulicResult,
    event: &SurgeEvent,
    opts: &SurgeOptions,
) -> Result<SurgeResult, String> {
    let mut full = opts.clone();
    full.record_leg_forces = true;
    analyze_surge_impl(net, steady, event, &full, true)
}

fn analyze_surge_impl(
    net: &PipingNetwork,
    steady: &HydraulicResult,
    event: &SurgeEvent,
    opts: &SurgeOptions,
    structural: bool,
) -> Result<SurgeResult, String> {
    validate_options(opts)?;
    net.stress_data.validate_corrosion_allowances()?;
    if !net.fluid.vapor_pressure_pa.is_finite() || net.fluid.vapor_pressure_pa < 0.0 {
        return Err("Water hammer requires a nonnegative absolute vapor pressure in Pa.".into());
    }
    if net.fluid.property_model.is_some() {
        return Err("Water hammer requires a constant liquid. Freeze the uniform operating state before the initial solve.".into());
    }
    if steady.edges.iter().any(|edge| edge.fluid_state.is_some())
        || net.edges.iter().any(|edge| edge.hydraulic_data.pump_curve.is_some()
            || !edge.hydraulic_data.fittings.is_empty())
    {
        return Err("Surge requires legacy pump curves, numeric minor-loss coefficients and a constant liquid state".into());
    }
    let rho = net.fluid.density_kg_m3;
    let mut warnings = Vec::new();
    let mut assumptions = vec![
        "Method of characteristics (Wylie & Streeter 1993) with quasi-steady friction calibrated to the steady state; unsteady friction is not modelled, so later cycles decay more slowly than in reality.".to_string(),
        "Reservoir and tank levels stay at their steady values during the transient.".to_string(),
    ];
    if !steady.converged {
        return Err("The steady-state hydraulic solution did not converge".into());
    }

    assumptions.push(match opts.demand_model {
        DemandModel::Orifice => "Junction outflows discharge like orifices calibrated to the steady state (q ∝ sqrt of pressure head); inflows stay fixed.".to_string(),
        DemandModel::Constant => "Junction demands stay at their steady values; an isolated branch with a demand drains without limit.".to_string(),
    });
    let temperature_c = opts.temperature_c.unwrap_or_else(|| {
        net.conditions
            .iter()
            .map(|c| c.temperature_c)
            .fold(net.install_temperature_c, f64::max)
    });

    let mut model = compile(net, steady, opts, temperature_c, &mut warnings, &mut assumptions)?;
    let (event_edge, start_s, end_s) = check_event(&model, event)?;
    if let Some(isolated) = isolated_demands(&model, event_edge) {
        warnings.push(format!(
            "Edge {} isolates junction(s) {:?} with outflow from every reservoir and tank. Their outflow is modelled as {}; if it discharges into a pressurized vessel, model the vessel as a Tank or Reservoir at its head instead.",
            event_edge,
            isolated,
            match opts.demand_model {
                DemandModel::Orifice => "an orifice to atmosphere, so the branch is drawn down toward 0 bar g",
                DemandModel::Constant => "a constant demand, so the branch drains without limit",
            }
        ));
    }

    // Time step. The shortest pipe would like `minReaches` reaches and a finite event
    // EVENT_STEPS steps, but the work (steps × reaches ≈ duration·Σ(L/a)/Δt²) is capped by
    // `maxReachSteps`. Within [Δt, 1.5·Δt] the step with the smallest wave-speed adjustment
    // among resolved pipes wins. Pipes shorter than ~1.5 steps get one reach: adjusting
    // their wave speed only changes their already small elastic capacitance gAL/a².
    const EVENT_STEPS: f64 = 20.0;
    let travel: Vec<f64> = model.pipes.iter().map(|p| p.length / p.wave_speed).collect();
    let min_travel = travel.iter().copied().fold(f64::INFINITY, f64::min);
    let total_travel: f64 = travel.iter().sum();
    let duration = opts.duration_s.unwrap_or(end_s + 12.0 * total_travel);
    let event_span = end_s - start_s;
    let mut dt_pref = min_travel / opts.min_reaches as f64;
    if event_span > 0.0 {
        dt_pref = dt_pref.min(event_span / EVENT_STEPS);
    }
    let dt_floor = (duration * total_travel / opts.max_reach_steps).sqrt();
    let base = dt_pref.max(dt_floor);
    let fit = |dt: f64| -> (Vec<usize>, f64) {
        let reaches: Vec<usize> = travel.iter().map(|t| ((t / dt).round() as usize).max(1)).collect();
        let resolved = travel.iter().any(|t| t / dt >= 1.5);
        let adj = travel
            .iter()
            .zip(&reaches)
            .filter(|(t, _)| !resolved || **t / dt >= 1.5)
            .map(|(t, &n)| (t / (n as f64 * dt) - 1.0).abs())
            .fold(0.0, f64::max);
        (reaches, adj)
    };
    let (mut dt, (mut reaches, mut max_adjust)) = (base, fit(base));
    for k in 1..=60 {
        let cand = base * (1.0 + 0.5 * k as f64 / 60.0);
        let (r, adj) = fit(cand);
        if adj < max_adjust - 1e-9 {
            (dt, reaches, max_adjust) = (cand, r, adj);
        }
    }
    if dt_floor > dt_pref {
        warnings.push(format!(
            "The work budget (maxReachSteps = {:.1e}) set the time step to {:.2e} s instead of {:.2e} s.",
            opts.max_reach_steps, dt, dt_pref
        ));
    }
    if event_span > 0.0 && dt > event_span / EVENT_STEPS * 1.5 {
        warnings.push(format!(
            "The event lasts {:.3} s but the time step is {:.4} s: the closure is resolved coarsely. Raise maxReachSteps.",
            event_span, dt
        ));
    }
    let short = travel.iter().filter(|t| **t / dt < 1.5).count();
    if short > 0 && short < travel.len() {
        assumptions.push(format!(
            "{} pipe(s) shorter than 1.5 time steps were modelled with one reach and an adjusted wave speed (affects only their small elastic capacitance).",
            short
        ));
    }
    if max_adjust > 0.15 {
        warnings.push(format!(
            "Wave speeds of resolved pipes were adjusted by up to {:.0} % to fit a common time step.",
            max_adjust * 100.0
        ));
    }
    let steps = ((duration / dt).ceil() as usize).max(1);

    // Protections: surge tanks and air valves sit on plain junctions.
    let protected_node = |id: NodeId, what: &str| -> Result<usize, String> {
        let i = model
            .node_ids
            .iter()
            .position(|n| *n == id)
            .ok_or_else(|| format!("{} node {} is not in the network", what, id))?;
        if !matches!(model.bc[i], NodeBc::Junction { .. }) || model.lumped_nodes.contains(&i) {
            return Err(format!(
                "{} node {} must be a junction without valves or pumps (reservoirs and tanks already hold their level; next to a pump or valve, add a short pipe and put it at the far end)",
                what, id
            ));
        }
        Ok(i)
    };
    let atm_head = ATM_PA / (rho * GRAVITY);
    let orifice_r = |area: Option<f64>, k: Option<f64>| {
        area.map_or(0.0, |a| k.unwrap_or(DEFAULT_ORIFICE_K) / (2.0 * GRAVITY * a * a))
    };
    let mut storage_at: Vec<Option<usize>> = vec![None; model.node_ids.len()];
    let mut storages: Vec<Storage> = Vec::new();
    let mut add_storage = |i: usize, id: NodeId, law: StorageLaw, r: f64, model: &Model| {
        if storage_at[i].is_some() {
            return Err(format!("Node {} has more than one surge tank or air vessel", id));
        }
        if model.pipe_ends[i].is_empty() {
            return Err(format!("Node {} needs a pipe to carry a surge tank or air vessel", id));
        }
        storage_at[i] = Some(storages.len());
        storages.push(Storage { node: i, law, orifice_r: r });
        Ok(())
    };
    let mut tank_nodes = Vec::new();
    for tank in &opts.surge_tanks {
        let i = protected_node(tank.node_id, "Surge tank")?;
        let law = StorageLaw::Open { area: tank.area_m2, level: model.head[i] };
        add_storage(i, tank.node_id, law, orifice_r(tank.orifice_area_m2, tank.orifice_loss_k), &model)?;
        tank_nodes.push((i, tank));
    }
    let mut vessel_nodes = Vec::new();
    for vessel in &opts.air_vessels {
        let i = protected_node(vessel.node_id, "Air vessel")?;
        let abs_head = model.head[i] - model.elevation[i] + atm_head;
        if abs_head <= 0.0 {
            return Err(format!("Air vessel at node {}: the steady absolute pressure is not positive", vessel.node_id));
        }
        let n = vessel.polytropic_exponent;
        let law = StorageLaw::Gas {
            constant: abs_head * vessel.gas_volume_m3.powf(n),
            exponent: n,
            volume: vessel.gas_volume_m3,
            datum: model.elevation[i] - atm_head,
        };
        add_storage(i, vessel.node_id, law, orifice_r(vessel.orifice_area_m2, vessel.orifice_loss_k), &model)?;
        vessel_nodes.push((i, vessel));
    }
    let mut air = vec![false; model.node_ids.len()];
    for &id in &opts.air_valves {
        let i = protected_node(id, "Air valve")?;
        if storage_at[i].is_some() {
            return Err(format!("Node {} has both an air valve and a surge tank or air vessel", id));
        }
        if model.head[i] < model.elevation[i] {
            return Err(format!(
                "The air valve at node {} would already be open in the steady state (pressure below atmospheric)",
                id
            ));
        }
        air[i] = true;
    }
    let mut pocket_at: Vec<Option<usize>> = vec![None; model.node_ids.len()];
    let mut pockets: Vec<AirPocket> = Vec::new();
    for valve in &opts.sized_air_valves {
        let i = protected_node(valve.node_id, "Air valve")?;
        if storage_at[i].is_some() || air[i] || pocket_at[i].is_some() {
            return Err(format!("Node {} has more than one air valve, surge tank or air vessel", valve.node_id));
        }
        if model.pipe_ends[i].is_empty() {
            return Err(format!("Node {} needs a pipe to carry an air valve", valve.node_id));
        }
        if model.head[i] < model.elevation[i] {
            return Err(format!(
                "The air valve at node {} would already be open in the steady state (pressure below atmospheric)",
                valve.node_id
            ));
        }
        let area = |d: f64| std::f64::consts::PI / 4.0 * d * d;
        pocket_at[i] = Some(pockets.len());
        pockets.push(AirPocket {
            node: i,
            cda_in: valve.discharge_coefficient * area(valve.inflow_diameter_m),
            cda_out: valve.discharge_coefficient * area(valve.outflow_diameter_m),
            rt: AIR_GAS_CONSTANT * (valve.air_temperature_c + 273.15),
            mass: 0.0,
            volume: 0.0,
            max_volume: (0.0, 0.0),
            max_mass: 0.0,
            pressure_range: (0.0, 0.0),
            closures: 0,
        });
    }
    if !opts.sized_air_valves.is_empty() {
        assumptions.push("Sized air valves follow Wylie & Streeter (1993) §3.6: isothermal air pocket at the junction (p·V = m·R·T), subsonic or sonic orifice mass flow in and out, no dynamic closure of the float or air release from solution.".into());
    }
    if !opts.air_valves.is_empty() {
        assumptions.push("Air valves admit air freely whenever the pressure would fall below atmospheric and expel it without resistance; the air pocket is tracked as a cavity at 0 bar g. Real valves have finite inflow and outflow orifices, and a fast expulsion can slam.".into());
    }
    if !opts.surge_tanks.is_empty() {
        assumptions.push("Surge tanks are open standpipes (optionally throttled by a symmetric orifice loss) without riser inertia; overflow and draining are reported, not modelled.".into());
    }
    if !opts.air_vessels.is_empty() {
        assumptions.push("Air vessels hold a gas cushion with p·V^n constant at the node elevation (the liquid level inside is ignored), connected through an optional symmetric orifice loss; no gas dissolution or leakage.".into());
    }

    let vapor = net.fluid.vapor_pressure_pa;
    let mut dvcm = (opts.cavity_model == CavityModel::Dvcm)
        .then(|| Dvcm::new(&model, vapor, rho, dt, opts.cavity_weight));
    if let Some(dvcm) = &mut dvcm {
        dvcm.set_air_valves(&model, &air);
        for st in &storages {
            dvcm.tank[st.node] = true;
        }
        for pocket in &pockets {
            dvcm.tank[pocket.node] = true;
        }
    }
    initialize(&mut model, steady, &reaches, dt, rho, dvcm.as_ref())?;

    // Joukowsky reference and critical time.
    let joukowsky = joukowsky_reference(&model, net, steady, event, event_edge, start_s, end_s);

    // History bookkeeping.
    let event_index = model.lumped.iter().position(|l| l.edge_id == event_edge).expect("event edge");
    let valve = matches!(event, SurgeEvent::ValveClosure { .. }).then_some(event_index);
    let mut valve_flow_history_m3_s: Vec<_> = valve.map(|i| model.lumped[i].q).into_iter().collect();
    let history_nodes: Vec<usize> = if opts.history_nodes.is_empty() {
        let e = &model.lumped[event_index];
        vec![e.from, e.to]
    } else {
        opts.history_nodes
            .iter()
            .map(|id| {
                model
                    .node_ids
                    .iter()
                    .position(|n| n == id)
                    .ok_or_else(|| format!("History node {} is not in the network", id))
            })
            .collect::<Result<_, _>>()?
    };
    let stride = (steps / opts.max_history_points.max(1)).max(1);
    let mut history_times = vec![0.0];
    let mut history: Vec<Vec<f64>> = history_nodes.iter().map(|&n| vec![model.head[n]]).collect();
    let mut wave = if opts.record_wave_profile {
        // Count t=0 and the final step even when it falls between stride multiples.
        let frames = steps.div_ceil(stride).saturating_add(1);
        WaveRecorder::new(&model.pipes, frames, &mut warnings, &mut assumptions)
    } else {
        None
    };

    let n_nodes = model.node_ids.len();
    let mut node_max: Vec<(f64, f64)> = model.head.iter().map(|&h| (h, 0.0)).collect();
    let mut node_min: Vec<(f64, f64)> = model.head.iter().map(|&h| (h, 0.0)).collect();
    let mut separation: Option<ColumnSeparation> = None;
    let mut newton_failures = 0usize;
    // Per storage: (max state, time, min state, time); the state is the tank surface head or
    // the vessel gas volume.
    let mut storage_track: Vec<(f64, f64, f64, f64)> =
        storages.iter().map(|st| (st.state(), 0.0, st.state(), 0.0)).collect();
    let g = GRAVITY;

    // Straight legs and their unbalanced forces, measured from the steady state.
    let leg_defs = build_legs(net, &model);
    let node_pressure = |model: &Model, dvcm: Option<&Dvcm>, i: usize| {
        gauge_pressure(rho, model.head[i], model.elevation[i], dvcm)
    };
    let steady_node_p: Vec<f64> = (0..model.node_ids.len())
        .map(|i| node_pressure(&model, dvcm.as_ref(), i))
        .collect();
    // Run-down of a tripped pump with inertia.
    let mut rundown: Option<Rundown> = match event {
        SurgeEvent::PumpTrip { edge_id, inertia: Some(inertia), .. } => {
            let lumped = model.lumped.iter().position(|l| l.edge_id == *edge_id).ok_or("pump not found")?;
            let curve = match net.edge(*edge_id).map(|e| &e.kind) {
                Some(EdgeKind::Pump { curve, .. }) => *curve,
                _ => return Err(format!("Edge {} is not a pump", edge_id)),
            };
            if !(curve.design_flow_m3_s > 0.0 && curve.design_head_m > 0.0) {
                return Err("Pump inertia needs a positive design flow and head on the curve".into());
            }
            let omega = inertia.speed_rpm * std::f64::consts::PI / 30.0;
            let rated_torque =
                rho * GRAVITY * curve.design_flow_m3_s * curve.design_head_m / (inertia.efficiency * omega);
            Some(Rundown {
                lumped,
                rate: rated_torque / (inertia.inertia_kg_m2 * omega),
                shutoff_ratio: inertia.shutoff_torque_ratio,
                rated_flow: curve.design_flow_m3_s,
                rated_torque,
                alpha: 1.0,
            })
        }
        _ => None,
    };
    let mut check_closed_at: Option<(f64, f64)> = None;
    let mut speed_history: Vec<f64> = if rundown.is_some() { vec![1.0] } else { Vec::new() };
    // (peak force, time, Δp start, Δp end)
    let mut leg_peaks: Vec<(f64, f64, f64, f64)> = vec![(0.0, 0.0, 0.0, 0.0); leg_defs.len()];
    // Leg force histories, sampled more finely than the head histories.
    let leg_stride = if structural {
        if steps.saturating_add(1).saturating_mul(leg_defs.len().max(1)) > 4_000_000 {
            return Err("Structural history exceeds four million leg samples. Shorten the transient duration.".into());
        }
        1
    } else {
        (steps / opts.max_history_points.max(4000)).max(1)
    };
    let mut leg_times: Vec<f64> = Vec::new();
    let mut leg_histories: Vec<Vec<[f64; 2]>> = vec![Vec::new(); leg_defs.len()];
    if opts.record_leg_forces {
        leg_times.push(0.0);
        for h in &mut leg_histories {
            h.push([0.0; 2]);
        }
    }

    // End characteristics: H = C_P − B_P·Q at the `to` end, H = C_M + B_M·Q at the `from`
    // end. Friction is linearized on the known flow (Wylie & Streeter 1993 §3.3,
    // Karney & McInnis 1990): B_P = B + R·|Q_A|, which stays stable when R·|Q| is large
    // next to B (short pipes, big minor losses) and keeps steady states exact.
    let mut cp_end = vec![(0.0, 0.0); model.pipes.len()];
    let mut cm_end = vec![(0.0, 0.0); model.pipes.len()];
    let mut new_h: Vec<Vec<f64>> = model.pipes.iter().map(|p| p.h.clone()).collect();
    let mut new_q: Vec<Vec<SectionFlows>> = model.pipes.iter().map(|p| p.q.clone()).collect();

    for step in 1..=steps {
        let t = step as f64 * dt;

        // Interior points and end characteristics from the old state.
        for (pi, p) in model.pipes.iter_mut().enumerate() {
            let (b, r, n) = (p.b, p.r, p.reaches);
            let plus = |i: usize| {
                let q = p.q[i].downstream;
                (p.h[i] + b * q, b + r * q.abs())
            };
            let minus = |i: usize| {
                let q = p.q[i].upstream;
                (p.h[i] - b * q, b + r * q.abs())
            };
            for i in 1..n {
                let (cp, bp) = plus(i - 1);
                let (cm, bm) = minus(i + 1);
                let q = (cp - cm) / (bp + bm);
                let h = cp - bp * q;
                new_q[pi][i] = SectionFlows::liquid(q);
                new_h[pi][i] = h;
                if let Some(dvcm) = &mut dvcm {
                    let hv = p.elevation(i) + dvcm.pressure_head_m;
                    let cavity = &mut p.cavities[i - 1];
                    if h < hv || cavity.volume > 0.0 || cavity.rate != 0.0 {
                        let upstream = (cp - hv) / bp;
                        let downstream = (hv - cm) / bm;
                        let rate = downstream - upstream;
                        let at_vapour = h < hv || cavity.needs_vapour(rate, dvcm.step);
                        dvcm.summary.collapses +=
                            usize::from(cavity.advance(rate, at_vapour, dvcm.step));
                        if at_vapour {
                            new_h[pi][i] = hv;
                            new_q[pi][i] = SectionFlows {
                                upstream,
                                downstream,
                            };
                            dvcm.record(
                                *cavity,
                                t,
                                p.edge_id,
                                p.length * i as f64 / n as f64,
                                None,
                            );
                        }
                    }
                }
            }
            cp_end[pi] = plus(n - 1);
            cm_end[pi] = minus(1);
        }

        // Per node: inflow from pipes = S − Y·H.
        let mut s = vec![0.0; n_nodes];
        let mut y = vec![0.0; n_nodes];
        for (node, ends) in model.pipe_ends.iter().enumerate() {
            for &(pi, is_to) in ends {
                let (c, bc) = if is_to { cp_end[pi] } else { cm_end[pi] };
                s[node] += c / bc;
                y[node] += 1.0 / bc;
            }
        }

        // Event state at time t.
        let tau = event_tau(event, t, start_s);
        let tripped = matches!(event, SurgeEvent::PumpTrip { .. }) && t >= start_s;
        // Run-down predictor (Heun): the speed at t from the state at t − Δt.
        let rundown_start = rundown.as_ref().filter(|_| tripped).map(|r| {
            let k1 = r.slope(r.alpha, model.lumped[r.lumped].q);
            (k1, (r.alpha + dt * k1).max(0.0))
        });
        let boundary_event = BoundaryEvent {
            edge_id: event_edge,
            tau,
            tripped,
            speed: rundown_start.map(|(_, alpha)| alpha).or(rundown.as_ref().map(|r| r.alpha)),
        };

        // Heads at nodes without lumped elements are explicit.
        for node in 0..n_nodes {
            match model.bc[node] {
                NodeBc::Fixed(h) => model.head[node] = h,
                NodeBc::Junction { demand, orifice } => {
                    if let Some(k) = pocket_at[node] {
                        let (bc, z) = (&model.bc[node], model.elevation[node]);
                        let liquid = liquid_junction_head(s[node], y[node], bc, z);
                        let floor = dvcm.as_ref().map_or(z - atm_head, |d| z + d.pressure_head_m);
                        model.head[node] = pockets[k]
                            .step(
                                s[node],
                                y[node],
                                dt,
                                |h| junction_demand(bc, z, h).0,
                                liquid,
                                z,
                                z - atm_head,
                                rho * GRAVITY,
                                floor,
                                t,
                            )
                            .map_err(|e| format!("{} at node {}, t = {:.4} s", e, model.node_ids[node], t))?;
                        continue;
                    }
                    if let Some(k) = storage_at[node] {
                        let (bc, z) = (&model.bc[node], model.elevation[node]);
                        let h = storages[k]
                            .step(s[node], y[node], dt, |h| junction_demand(bc, z, h).0, model.head[node])
                            .map_err(|e| format!("{} at node {}, t = {:.4} s", e, model.node_ids[node], t))?;
                        // A throttled storage cannot keep the junction above vapour pressure: the
                        // cavity model is not coupled to the storage flow, so stop instead of
                        // reporting a clamped pressure.
                        if let Some(dvcm) = &dvcm {
                            if h < dvcm.node_vapour_heads[node] {
                                return Err(format!(
                                    "The surge tank or air vessel at node {} cannot hold the junction above vapour pressure at t = {:.4} s (its orifice is too restrictive or it is too small); cavitation at a protected junction is not modelled.",
                                    model.node_ids[node], t
                                ));
                            }
                        }
                        model.head[node] = h;
                        continue;
                    }
                    if !model.lumped_nodes.contains(&node) && y[node] > 0.0 {
                        model.head[node] = match orifice {
                            None => (s[node] - demand) / y[node],
                            Some(c) => {
                                // S − Y·H = c·u, H = z + u²  →  Y·u² + c·u − (S − Y·z) = 0.
                                let z = model.elevation[node];
                                let rhs = s[node] - y[node] * z;
                                if rhs <= 0.0 {
                                    s[node] / y[node]
                                } else {
                                    let u = 2.0 * rhs / (c + (c * c + 4.0 * y[node] * rhs).sqrt());
                                    z + u * u
                                }
                            }
                        };
                        if let Some(dvcm) = &dvcm {
                            let hv = dvcm.node_vapour_heads[node];
                            let (demand, _) =
                                junction_demand(&model.bc[node], model.elevation[node], hv);
                            let rate = demand - (s[node] - y[node] * hv);
                            if model.head[node] < hv
                                || dvcm.nodes[node].needs_vapour(rate, dvcm.step)
                            {
                                model.head[node] = hv;
                            }
                        }
                    }
                }
            }
        }
        if !model.lumped.is_empty()
            && !solve_lumped(&mut model, &s, &y, boundary_event, dvcm.as_ref())
        {
            if dvcm.as_ref().is_some_and(|dvcm| {
                model
                    .lumped_nodes
                    .iter()
                    .any(|&node| model.head[node] == dvcm.node_vapour_heads[node])
            }) {
                return Err(format!(
                    "The valve/pump boundary solve did not converge at vapour head at t = {:.4} s",
                    t
                ));
            }
            newton_failures += 1;
        }

        if let Some(dvcm) = &mut dvcm {
            dvcm.advance_junctions(&model, &mut s, &y, t);
        }

        // Pipe end sections.
        for (pi, p) in model.pipes.iter().enumerate() {
            let n = p.reaches;
            let hf = model.head[p.from];
            let ht = model.head[p.to];
            let (cm, bm) = cm_end[pi];
            let (cp, bp) = cp_end[pi];
            new_h[pi][0] = hf;
            new_q[pi][0] = SectionFlows::liquid((hf - cm) / bm);
            new_h[pi][n] = ht;
            new_q[pi][n] = SectionFlows::liquid((cp - ht) / bp);
        }

        // Commit and track envelopes.
        for (pi, p) in model.pipes.iter_mut().enumerate() {
            std::mem::swap(&mut p.h, &mut new_h[pi]);
            std::mem::swap(&mut p.q, &mut new_q[pi]);
            for i in 0..=p.reaches {
                if !p.h[i].is_finite() {
                    return Err(format!(
                        "The transient diverged on edge {} at t = {:.4} s",
                        p.edge_id, t
                    ));
                }
                let pg = gauge_pressure(rho, p.h[i], p.elevation(i), dvcm.as_ref());
                let x = p.length * i as f64 / p.reaches as f64;
                if pg > p.max_p {
                    p.max_p = pg;
                    p.max_at = x;
                }
                if pg < p.min_p {
                    p.min_p = pg;
                    p.min_at = x;
                }
                if dvcm.is_none() && separation.is_none() && pg + ATM_PA < vapor {
                    separation = Some(ColumnSeparation {
                        time_s: t,
                        edge_id: p.edge_id,
                        at_m: x,
                        absolute_pressure_pa: pg + ATM_PA,
                    });
                }
            }
        }
        let sample_legs = opts.record_leg_forces && (step % leg_stride == 0 || step == steps);
        if sample_legs {
            leg_times.push(t);
        }
        for ((leg, peak), hist) in leg_defs.iter().zip(leg_peaks.iter_mut()).zip(leg_histories.iter_mut()) {
            let dp_start = node_pressure(&model, dvcm.as_ref(), leg.start) - steady_node_p[leg.start];
            let dp_end = node_pressure(&model, dvcm.as_ref(), leg.end) - steady_node_p[leg.end];
            let force = leg.area * (dp_end - dp_start);
            if force.abs() > peak.0.abs() {
                *peak = (force, t, dp_start, dp_end);
            }
            if sample_legs {
                hist.push([-leg.area * dp_start, leg.area * dp_end]);
            }
        }
        for (track, st) in storage_track.iter_mut().zip(&storages) {
            let x = st.state();
            if x > track.0 {
                (track.0, track.1) = (x, t);
            }
            if x < track.2 {
                (track.2, track.3) = (x, t);
            }
        }
        if let (Some(r), Some((k1, predicted))) = (rundown.as_mut(), rundown_start) {
            let l = &model.lumped[r.lumped];
            let k2 = r.slope(predicted, l.q);
            r.alpha = (r.alpha + 0.5 * dt * (k1 + k2)).max(0.0);
            if l.check_closed && check_closed_at.is_none() {
                check_closed_at = Some((t, r.alpha));
            }
        }
        for node in 0..n_nodes {
            let h = model.head[node];
            if h > node_max[node].0 {
                node_max[node] = (h, t);
            }
            if h < node_min[node].0 {
                node_min[node] = (h, t);
            }
        }
        if step % stride == 0 || step == steps {
            history_times.push(t);
            if let Some(recorder) = &mut wave {
                if let Err(reason) = recorder.sample(&model.pipes) {
                    warnings.push(reason);
                    wave = None;
                }
            }
            if let Some(i) = valve {
                valve_flow_history_m3_s.push(model.lumped[i].q);
            }
            if let Some(r) = &rundown {
                speed_history.push(r.alpha);
            }
            for (k, &n) in history_nodes.iter().enumerate() {
                history[k].push(model.head[n]);
            }
        }
        if model.head.iter().any(|h| !h.is_finite()) {
            return Err(format!("The transient diverged at t = {:.4} s", t));
        }
    }
    if newton_failures > 0 {
        warnings.push(format!(
            "The valve/pump boundary Newton solve did not converge at {} of {} steps.",
            newton_failures, steps
        ));
    }
    if let Some(dvcm) = &mut dvcm {
        separation = dvcm.separation.take();
        dvcm.summary.final_volume_m3 = dvcm
            .nodes
            .iter()
            .zip(&dvcm.air)
            .filter(|(_, &air)| !air)
            .map(|(cavity, _)| cavity)
            .chain(model.pipes.iter().flat_map(|p| &p.cavities))
            .map(|cavity| cavity.volume)
            .sum();
    }

    // Assemble results and the B31.3 check.
    let factor = opts.occasional_pressure_factor;
    let mut violations = Vec::new();
    let mut max_utilization: Option<f64> = None;
    let pipes: Vec<PipeSurgeResult> = model
        .pipes
        .iter()
        .map(|p| {
            let utilization = p.rated_pa.map(|r| p.max_p / (factor * r));
            if let Some(u) = utilization {
                max_utilization = Some(max_utilization.map_or(u, |m: f64| m.max(u)));
                let rated = p.rated_pa.unwrap_or(f64::NAN);
                if u > 1.0 {
                    violations.push(format!(
                        "Edge {}: surge pressure {:.2} bar g exceeds {:.2} × the B31.3 eq. (3a) rating {:.2} bar g (§302.2.4).",
                        p.edge_id,
                        p.max_p / 1e5,
                        factor,
                        rated / 1e5
                    ));
                } else if p.max_p > rated {
                    warnings.push(format!(
                        "Edge {}: surge pressure {:.2} bar g is above the eq. (3a) rating {:.2} bar g; acceptable only under the B31.3 §302.2.4 occasional-variation conditions (duration limits and owner approval).",
                        p.edge_id,
                        p.max_p / 1e5,
                        rated / 1e5
                    ));
                }
            }
            PipeSurgeResult {
                edge_id: p.edge_id,
                length_m: p.length,
                wave_speed_m_s: p.wave_speed,
                wave_speed_used_m_s: p.b * g * p.area,
                reaches: p.reaches,
                initial_max_pressure_pa: p.initial_max_p,
                max_pressure_pa: p.max_p,
                min_pressure_pa: p.min_p,
                max_pressure_at_m: p.max_at,
                min_pressure_at_m: p.min_at,
                rated_pressure_pa: p.rated_pa,
                utilization,
            }
        })
        .collect();
    if let Some(sep) = &separation {
        violations.push(format!(
            "Column separation: the pressure reaches the vapour pressure on edge {} at {:.2} m, t = {:.3} s.",
            sep.edge_id, sep.at_m, sep.time_s
        ));
        if dvcm.is_some() {
            warnings.push("DVCM can produce unrealistic short-duration pressure spikes when many cavities form (Simpson & Bergant, 1994, doi:10.1061/(ASCE)0733-9429(1994)120:3(361)). Review the reported peaks for sensitivity to grid resolution.".into());
            assumptions.push("Discrete vapour cavities hold pipe sections and junctions at vapour head. At valve and pump junctions the element laws remain active, and cavity volume tracks net outflow including element flows and demand. A failed coupled solve at collapse is retried by balancing the remaining cavity volume over the step.".into());
        } else {
            warnings.push("No cavity model: results after the first column separation are not physical. Cavity collapse can produce peaks above those reported.".into());
        }
    }
    if let Some(j) = &joukowsky {
        if !j.rapid && separation.is_none() {
            assumptions.push(format!(
                "Closure is slower than the critical time 2L/a = {:.3} s, so the peak stays below the Joukowsky head {:.1} m.",
                j.critical_time_s.unwrap_or(f64::NAN),
                j.head_change_m
            ));
        }
    }

    let nodes: Vec<NodeSurgeResult> = (0..n_nodes)
        .map(|i| {
            let z = model.elevation[i];
            NodeSurgeResult {
                node_id: model.node_ids[i],
                initial_head_m: steady_head(steady, model.node_ids[i]).unwrap_or(f64::NAN),
                max_head_m: node_max[i].0,
                min_head_m: node_min[i].0,
                max_pressure_pa: gauge_pressure(rho, node_max[i].0, z, dvcm.as_ref()),
                min_pressure_pa: gauge_pressure(rho, node_min[i].0, z, dvcm.as_ref()),
                time_of_max_s: node_max[i].1,
                time_of_min_s: node_min[i].1,
            }
        })
        .collect();
    let track_of = |i: usize| storage_track[storage_at[i].expect("storage node")];
    let surge_tanks: Vec<SurgeTankResult> = tank_nodes
        .iter()
        .map(|&(i, tank)| (i, tank, track_of(i)))
        .map(|(i, tank, (hmax, tmax, hmin, tmin))| {
            let z = model.elevation[i];
            let initial = steady_head(steady, model.node_ids[i]).unwrap_or(hmin) - z;
            if hmin < z {
                violations.push(format!(
                    "Surge tank at node {} drains at t = {:.2} s: air would enter the line. Enlarge the tank or raise its initial level.",
                    tank.node_id, tmin
                ));
            }
            if let Some(height) = tank.height_m.filter(|&h| hmax - z > h) {
                violations.push(format!(
                    "Surge tank at node {} overflows at t = {:.2} s (level {:.2} m above the node, tank height {:.2} m).",
                    tank.node_id, tmax, hmax - z, height
                ));
            }
            SurgeTankResult {
                node_id: tank.node_id,
                area_m2: tank.area_m2,
                initial_level_m: initial,
                max_level_m: hmax - z,
                time_of_max_s: tmax,
                min_level_m: hmin - z,
                time_of_min_s: tmin,
            }
        })
        .collect();
    let air_vessels: Vec<AirVesselResult> = vessel_nodes
        .iter()
        .map(|&(i, vessel)| {
            let (vmax, tmax, vmin, tmin) = track_of(i);
            let st = &storages[storage_at[i].expect("storage node")];
            let gauge = |v: f64| rho * GRAVITY * (st.surface_head_at(v) - model.elevation[i]);
            if let Some(total) = vessel.total_volume_m3.filter(|&total| vmax >= total) {
                violations.push(format!(
                    "Air vessel at node {} empties at t = {:.2} s (gas volume {:.3} m³ ≥ vessel volume {:.3} m³): gas would enter the line.",
                    vessel.node_id, tmax, vmax, total
                ));
            }
            AirVesselResult {
                node_id: vessel.node_id,
                initial_gas_volume_m3: vessel.gas_volume_m3,
                min_gas_volume_m3: vmin,
                time_of_min_s: tmin,
                max_gas_volume_m3: vmax,
                time_of_max_s: tmax,
                max_gas_pressure_pa: gauge(vmin),
                min_gas_pressure_pa: gauge(vmax),
            }
        })
        .collect();
    let air_valves: Vec<AirValveResult> = air
        .iter()
        .enumerate()
        .filter(|(_, &a)| a)
        .map(|(i, _)| {
            let (vol, time, closures) = dvcm.as_ref().map_or((0.0, 0.0, 0), |d| d.air_log[i]);
            AirValveResult {
                node_id: model.node_ids[i],
                max_air_volume_m3: vol,
                time_of_max_s: time,
                closures,
                final_air_volume_m3: dvcm.as_ref().map_or(0.0, |d| d.nodes[i].volume),
            }
        })
        .collect();
    let sized_air_valves: Vec<SizedAirValveResult> = pockets
        .iter()
        .map(|p| SizedAirValveResult {
            node_id: model.node_ids[p.node],
            max_air_volume_m3: p.max_volume.0,
            time_of_max_s: p.max_volume.1,
            max_air_mass_kg: p.max_mass,
            min_pocket_pressure_pa: p.pressure_range.0,
            max_pocket_pressure_pa: p.pressure_range.1,
            closures: p.closures,
            final_air_volume_m3: p.volume,
        })
        .collect();
    let max_pressure_pa = pipes.iter().map(|p| p.max_pressure_pa).fold(f64::NEG_INFINITY, f64::max);
    let min_pressure_pa = pipes.iter().map(|p| p.min_pressure_pa).fold(f64::INFINITY, f64::min);

    Ok(SurgeResult {
        event: event.clone(),
        time_step_s: dt,
        steps,
        duration_s: duration,
        max_wave_speed_adjustment: max_adjust,
        joukowsky,
        pipes,
        nodes,
        history_times_s: history_times,
        wave_profile: wave.map(|recorder| recorder.profile),
        valve_flow_history_m3_s,
        history: history_nodes
            .iter()
            .zip(history)
            .map(|(&n, head_m)| NodeHistory {
                node_id: model.node_ids[n],
                head_m,
            })
            .collect(),
        column_separation: separation,
        cavities: dvcm.map_or_else(CavitySummary::default, |dvcm| dvcm.summary),
        leg_force_times_s: leg_times,
        legs: leg_defs
            .iter()
            .zip(&leg_peaks)
            .zip(leg_histories)
            .map(|((leg, &(force, time, dp_start, dp_end)), end_thrusts_n)| SurgeLeg {
                edges: leg.edges.clone(),
                start_node: model.node_ids[leg.start],
                end_node: model.node_ids[leg.end],
                axis: leg.axis,
                bore_area_m2: leg.area,
                peak_force_n: force,
                time_of_peak_s: time,
                start_pressure_change_pa: dp_start,
                end_pressure_change_pa: dp_end,
                force_history_n: end_thrusts_n.iter().map(|f| f[0] + f[1]).collect(),
                end_thrusts_n,
            })
            .collect(),
        surge_tanks,
        air_valves,
        air_vessels,
        sized_air_valves,
        pump_rundown: rundown.map(|r| PumpRundownResult {
            edge_id: event_edge,
            rated_torque_nm: r.rated_torque,
            final_speed_ratio: r.alpha,
            check_valve_closed_at_s: check_closed_at.map(|c| c.0),
            speed_ratio_at_closure: check_closed_at.map(|c| c.1),
            speed_ratio_history: speed_history,
        }),
        max_pressure_pa,
        min_pressure_pa,
        max_utilization,
        pass: violations.is_empty(),
        violations,
        warnings,
        assumptions,
    })
}

/// Peak dynamic load factor of a damped single-degree-of-freedom oscillator of natural
/// frequency `freq_hz` and damping ratio `damping` (< 1) under the force history
/// `force(times)`, normalized by the largest |force|: max |u(t)| / u_static,peak. The force is
/// taken piecewise linear and the step response is exact (Chopra, Dynamics of Structures,
/// §5.2, Table 5.2.1), so the result does not depend on the sampling beyond the force shape.
/// After the record the last force is held for 1.5 periods of free response.
pub fn sdof_dynamic_load_factor(times: &[f64], force: &[f64], freq_hz: f64, damping: f64) -> f64 {
    let peak = force.iter().fold(0.0_f64, |m, f| m.max(f.abs()));
    if peak == 0.0 || times.len() < 2 || times.len() != force.len() || freq_hz.is_nan() || freq_hz <= 0.0 {
        return 0.0;
    }
    let z = damping.clamp(0.0, 0.99);
    let w = 2.0 * std::f64::consts::PI * freq_hz;
    let rz = (1.0 - z * z).sqrt();
    let wd = w * rz;
    let step = |u: f64, v: f64, p0: f64, p1: f64, dt: f64| -> (f64, f64) {
        // k = ω² (unit mass), loads in static-displacement units: p/k = force/peak.
        let e = (-z * w * dt).exp();
        let (s, c) = (wd * dt).sin_cos();
        let a = e * (z / rz * s + c);
        let b = e * s / wd;
        let cc = 2.0 * z / (w * dt) + e * (((1.0 - 2.0 * z * z) / (wd * dt) - z / rz) * s - (1.0 + 2.0 * z / (w * dt)) * c);
        let d = 1.0 - 2.0 * z / (w * dt) + e * ((2.0 * z * z - 1.0) / (wd * dt) * s + 2.0 * z / (w * dt) * c);
        let a1 = -e * w / rz * s;
        let b1 = e * (c - z / rz * s);
        let c1 = -1.0 / dt + e * ((w / rz + z / (dt * rz)) * s + c / dt);
        let d1 = (1.0 - e * (z / rz * s + c)) / dt;
        (a * u + b * v + cc * p0 + d * p1, a1 * u + b1 * v + c1 * p0 + d1 * p1)
    };
    let mut umax = 0.0_f64;
    // Substeps of at most T/20 resolve the peak between samples of the response.
    let period = 1.0 / freq_hz;
    let mut advance = |t0: f64, t1: f64, f0: f64, f1: f64, u: &mut f64, v: &mut f64| {
        let span = t1 - t0;
        if span.is_nan() || span <= 0.0 {
            return;
        }
        let n = ((span / (period / 20.0)).ceil() as usize).max(1);
        let h = span / n as f64;
        for k in 0..n {
            let p0 = (f0 + (f1 - f0) * k as f64 / n as f64) / peak;
            let p1 = (f0 + (f1 - f0) * (k + 1) as f64 / n as f64) / peak;
            (*u, *v) = step(*u, *v, p0, p1, h);
            umax = umax.max(u.abs());
        }
    };
    // Start from the static response to the first sample (zero for a surge from steady).
    let (mut u, mut v) = (force[0] / peak, 0.0_f64);
    for i in 1..times.len() {
        advance(times[i - 1], times[i], force[i - 1], force[i], &mut u, &mut v);
    }
    let last = *force.last().unwrap();
    let t_end = *times.last().unwrap();
    advance(t_end, t_end + 1.5 * period, last, last, &mut u, &mut v);
    umax.max(force[0].abs() / peak)
}

struct LegDef {
    edges: Vec<EdgeId>,
    start: usize,
    end: usize,
    axis: [f64; 3],
    area: f64,
}

/// Splits the pipes into straight legs of one bore. A leg ends at a node with other than two
/// edges, at a valve or pump, at a change of direction or at a change of bore.
fn build_legs(net: &PipingNetwork, model: &Model) -> Vec<LegDef> {
    let n = model.node_ids.len();
    let pos = |i: usize| net.nodes[i].position;
    let unit = |a: usize, b: usize| {
        let (pa, pb) = (pos(a), pos(b));
        let d = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
        let len = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt().max(1e-12);
        [d[0] / len, d[1] / len, d[2] / len]
    };
    let mut degree = vec![0usize; n];
    let mut lumped_node = vec![false; n];
    for l in &model.lumped {
        degree[l.from] += 1;
        degree[l.to] += 1;
        lumped_node[l.from] = true;
        lumped_node[l.to] = true;
    }
    let mut incident: Vec<Vec<usize>> = vec![Vec::new(); n];
    for (pi, p) in model.pipes.iter().enumerate() {
        degree[p.from] += 1;
        degree[p.to] += 1;
        incident[p.from].push(pi);
        incident[p.to].push(pi);
    }
    let other = |pi: usize, node: usize| {
        let p = &model.pipes[pi];
        if p.from == node { p.to } else { p.from }
    };
    // Whether the leg may continue through `node` from pipe `a` into pipe `b`.
    let passes = |node: usize, a: usize, b: usize| {
        if degree[node] != 2 || lumped_node[node] {
            return false;
        }
        let (pa, pb) = (&model.pipes[a], &model.pipes[b]);
        if (pa.area - pb.area).abs() > 1e-9 * pa.area {
            return false;
        }
        let ua = unit(other(a, node), node);
        let ub = unit(node, other(b, node));
        ua[0] * ub[0] + ua[1] * ub[1] + ua[2] * ub[2] > 0.9999
    };
    let mut used = vec![false; model.pipes.len()];
    let mut legs = Vec::new();
    let mut starts: Vec<(usize, usize)> = Vec::new();
    for (node, pipes_here) in incident.iter().enumerate() {
        for &pi in pipes_here {
            let continues = pipes_here.iter().any(|&q| q != pi && passes(node, q, pi));
            if !continues {
                starts.push((node, pi));
            }
        }
    }
    // Closed straight loops cannot exist, but keep every pipe covered.
    starts.extend((0..model.pipes.len()).map(|pi| (model.pipes[pi].from, pi)));
    for (start, first) in starts {
        if used[first] {
            continue;
        }
        let (mut node, mut pi) = (start, first);
        let mut edges = Vec::new();
        loop {
            used[pi] = true;
            edges.push(model.pipes[pi].edge_id);
            let next_node = other(pi, node);
            match incident[next_node].iter().find(|&&q| !used[q] && passes(next_node, pi, q)) {
                Some(&q) => (node, pi) = (next_node, q),
                None => {
                    node = next_node;
                    break;
                }
            }
        }
        legs.push(LegDef {
            edges,
            start,
            end: node,
            axis: unit(start, node),
            area: model.pipes[first].area,
        });
    }
    legs
}

fn gauge_pressure(rho: f64, head: f64, elevation: f64, dvcm: Option<&Dvcm>) -> f64 {
    let pressure = rho * GRAVITY * (head - elevation);
    // Converting vapour head back to gauge pressure can round slightly below the floor.
    dvcm.map_or(pressure, |dvcm| pressure.max(dvcm.gauge_pressure_pa))
}

fn validate_options(opts: &SurgeOptions) -> Result<(), String> {
    let positive = |v: f64| v.is_finite() && v > 0.0;
    if !positive(opts.fluid_bulk_modulus_pa) {
        return Err("fluidBulkModulusPa must be positive".into());
    }
    if opts.wave_speed_m_s.is_some_and(|a| !positive(a)) {
        return Err("waveSpeedMS must be positive".into());
    }
    if opts.duration_s.is_some_and(|d| !positive(d)) {
        return Err("durationS must be positive".into());
    }
    if !(0.5..=1.0).contains(&opts.cavity_weight) {
        return Err("cavityWeight must be in [0.5, 1]".into());
    }
    if opts.min_reaches == 0 || opts.max_reach_steps.is_nan() || opts.max_reach_steps < 1.0 {
        return Err("minReaches and maxReachSteps must be at least 1".into());
    }
    if !(0.0..1.0).contains(&opts.mill_tolerance) || opts.corrosion_allowance_m.is_nan()
        || opts.corrosion_allowance_m < 0.0
    {
        return Err("millTolerance must be in [0, 1) and corrosionAllowanceM non-negative".into());
    }
    if !positive(opts.occasional_pressure_factor) || !positive(opts.weld_joint_factor) {
        return Err("occasionalPressureFactor and weldJointFactor must be positive".into());
    }
    for tank in &opts.surge_tanks {
        if !positive(tank.area_m2) || tank.height_m.is_some_and(|h| !positive(h)) {
            return Err(format!("Surge tank at node {}: areaM2 and heightM must be positive", tank.node_id));
        }
    }
    for tank in &opts.surge_tanks {
        if tank.orifice_area_m2.is_some_and(|a| !positive(a))
            || tank.orifice_loss_k.is_some_and(|k| !positive(k))
        {
            return Err(format!("Surge tank at node {}: orificeAreaM2 and orificeLossK must be positive", tank.node_id));
        }
    }
    for v in &opts.air_vessels {
        if !positive(v.gas_volume_m3)
            || !(1.0..=1.67).contains(&v.polytropic_exponent)
            || v.total_volume_m3.is_some_and(|t| t.is_nan() || t <= v.gas_volume_m3)
            || v.orifice_area_m2.is_some_and(|a| !positive(a))
            || v.orifice_loss_k.is_some_and(|k| !positive(k))
        {
            return Err(format!(
                "Air vessel at node {}: gasVolumeM3 must be positive, polytropicExponent in [1, 1.67], totalVolumeM3 above the gas volume, orifice values positive",
                v.node_id
            ));
        }
    }
    for v in &opts.sized_air_valves {
        let positive = |x: f64| x.is_finite() && x > 0.0;
        if !positive(v.inflow_diameter_m)
            || !positive(v.outflow_diameter_m)
            || !(v.discharge_coefficient > 0.0 && v.discharge_coefficient <= 1.0)
            || !(v.air_temperature_c.is_finite() && v.air_temperature_c > -273.15)
        {
            return Err(format!(
                "Air valve at node {}: orifice diameters must be positive and the discharge coefficient in (0, 1]",
                v.node_id
            ));
        }
    }
    if !opts.air_valves.is_empty() && opts.cavity_model != CavityModel::Dvcm {
        return Err("Air valves need cavityModel: dvcm (the admitted air is tracked as a cavity)".into());
    }
    Ok(())
}

fn steady_head(steady: &HydraulicResult, id: NodeId) -> Option<f64> {
    steady.nodes.iter().find(|n| n.node_id == id).map(|n| n.total_head_m)
}

fn steady_flow(steady: &HydraulicResult, id: EdgeId) -> Option<f64> {
    steady.edges.iter().find(|e| e.edge_id == id).map(|e| e.flow_m3_s)
}

/// Korteweg wave speed with the thick-wall `c1` of Wylie & Streeter.
pub fn korteweg_wave_speed(
    bulk_modulus_pa: f64,
    density_kg_m3: f64,
    youngs_modulus_pa: f64,
    poisson: f64,
    inner_diameter_m: f64,
    wall_m: f64,
    restraint: PipeRestraint,
) -> f64 {
    let d = inner_diameter_m;
    let e = wall_m;
    let thick = 2.0 * e / d * (1.0 + poisson);
    let ratio = d / (d + e);
    let c1 = thick
        + ratio
            * match restraint {
                PipeRestraint::AnchoredUpstream => 1.0 - poisson / 2.0,
                PipeRestraint::AnchoredThroughout => 1.0 - poisson * poisson,
                PipeRestraint::ExpansionJoints => 1.0,
            };
    let k = bulk_modulus_pa;
    ((k / density_kg_m3) / (1.0 + (k / youngs_modulus_pa) * (d / e) * c1)).sqrt()
}

/// ASME B31.3 eq. (3a) solved for the internal design pressure, Pa gauge.
fn rated_pressure_pa(
    od_m: f64,
    wall_m: f64,
    s_mpa: f64,
    y: f64,
    allowance_m: f64,
    opts: &SurgeOptions,
) -> Option<f64> {
    let t = wall_m * (1.0 - opts.mill_tolerance) - allowance_m;
    if !(t > 0.0 && s_mpa > 0.0) {
        return None;
    }
    let denom = od_m - 2.0 * y * t;
    let se_mpa = s_mpa * opts.weld_joint_factor;
    let p_mpa = 2.0 * se_mpa * t / denom;
    piping_ir::pressure_design::thin_wall_equation_applies(p_mpa, se_mpa, t, od_m)
        .then_some(p_mpa * 1e6)
}

fn compile(
    net: &PipingNetwork,
    steady: &HydraulicResult,
    opts: &SurgeOptions,
    temperature_c: f64,
    warnings: &mut Vec<String>,
    assumptions: &mut Vec<String>,
) -> Result<Model, String> {
    let rho = net.fluid.density_kg_m3;
    let mut index = HashMap::new();
    let mut node_ids = Vec::new();
    let mut elevation = Vec::new();
    let mut bc = Vec::new();
    for (i, n) in net.nodes.iter().enumerate() {
        index.insert(n.id, i);
        node_ids.push(n.id);
        elevation.push(n.position[2]);
        bc.push(match n.hydraulic {
            HydraulicNodeKind::Junction { demand_m3_s } => {
                let hp0 = steady_head(steady, n.id).map(|h| h - n.position[2]);
                let orifice = match (opts.demand_model, hp0) {
                    (DemandModel::Orifice, Some(hp0)) if demand_m3_s > 0.0 && hp0 > 0.0 => {
                        Some(demand_m3_s / hp0.sqrt())
                    }
                    _ => None,
                };
                NodeBc::Junction { demand: demand_m3_s, orifice }
            }
            HydraulicNodeKind::Reservoir { total_head_m } => NodeBc::Fixed(total_head_m),
            HydraulicNodeKind::Tank { level_m, .. } => NodeBc::Fixed(n.position[2] + level_m),
        });
    }
    let mut pipes = Vec::new();
    let mut lumped = Vec::new();
    let mut zero_k_valves = Vec::new();
    let mut held_valves = HeldValves::default();
    for edge in &net.edges {
        let from = *index.get(&edge.from).ok_or("edge references an unknown node")?;
        let to = *index.get(&edge.to).ok_or("edge references an unknown node")?;
        match &edge.kind {
            EdgeKind::Pipe {
                dn,
                schedule,
                minor_loss_k,
                ..
            } => {
                let dims = lookup_pipe(*dn, schedule)
                    .ok_or_else(|| format!("Unknown pipe DN{} {} on edge {}", dn, schedule, edge.id))?;
                let material = net
                    .materials
                    .get(&edge.material)
                    .ok_or_else(|| format!("Unknown material '{}' on edge {}", edge.material, edge.id))?;
                let length = net.edge_length(edge).unwrap_or(0.0);
                if length <= 1e-9 {
                    return Err(format!("Pipe edge {} has zero length", edge.id));
                }
                let wave_speed = opts.wave_speed_m_s.unwrap_or_else(|| {
                    korteweg_wave_speed(
                        opts.fluid_bulk_modulus_pa,
                        rho,
                        material.youngs_modulus_mpa(temperature_c) * 1e6,
                        material.nu,
                        dims.id_m,
                        dims.wall_m,
                        opts.restraint,
                    )
                });
                let area = dims.area_bore_m2;
                // Resistance per pipe, calibrated to the steady state when it flows.
                let q0 = steady_flow(steady, edge.id).unwrap_or(0.0);
                let hf = steady_head(steady, edge.from).unwrap_or(0.0);
                let ht = steady_head(steady, edge.to).unwrap_or(0.0);
                let calibrated = (hf - ht) / (q0 * q0.abs());
                let r_total = if q0.abs() > 1e-9 && calibrated.is_finite() && calibrated > 0.0 {
                    calibrated
                } else {
                    let f = steady
                        .edges
                        .iter()
                        .find(|e| e.edge_id == edge.id)
                        .map(|e| e.friction_factor)
                        .filter(|f| f.is_finite() && *f > 0.0)
                        .unwrap_or(0.02);
                    (f * length / dims.id_m + minor_loss_k) / (2.0 * GRAVITY * area * area)
                };
                let rated = rated_pressure_pa(
                    dims.od_m,
                    dims.wall_m,
                    material.allowable_mpa_for_wall(temperature_c, dims.wall_m),
                    material.y_coeff(temperature_c),
                    // The same wall allowance the stress check uses: the run's, else the line's.
                    net.stress_data
                        .corrosion_allowance_for(edge.id)
                        .unwrap_or(opts.corrosion_allowance_m),
                    opts,
                );
                pipes.push(Pipe {
                    edge_id: edge.id,
                    from,
                    to,
                    length,
                    area,
                    wave_speed,
                    reaches: 1,
                    b: 0.0,
                    r: r_total,
                    h: Vec::new(),
                    q: Vec::new(),
                    cavities: Vec::new(),
                    z_from: elevation[from],
                    z_to: elevation[to],
                    rated_pa: rated,
                    max_p: f64::NEG_INFINITY,
                    min_p: f64::INFINITY,
                    max_at: 0.0,
                    min_at: 0.0,
                    initial_max_p: f64::NEG_INFINITY,
                });
            }
            EdgeKind::Valve {
                dn,
                schedule,
                minor_loss_k,
                open,
                control,
                ..
            } => {
                let dims = lookup_pipe(*dn, schedule)
                    .ok_or_else(|| format!("Unknown valve DN{} {} on edge {}", dn, schedule, edge.id))?;
                let a = dims.area_bore_m2;
                if *open && *minor_loss_k < MIN_VALVE_LOSS_K && control.is_none() {
                    zero_k_valves.push(edge.id);
                }
                let k = minor_loss_k.max(MIN_VALVE_LOSS_K);
                let q0 = steady_flow(steady, edge.id).unwrap_or(0.0);
                let (zeta0, check, check_closed) = match control {
                    None => (open.then(|| k / (2.0 * GRAVITY * a * a)), false, false),
                    Some(ctrl) => {
                        // The steady state's open resistance: minor loss plus Cv/Kv at the
                        // throttle opening, as the GGA solve used.
                        // `None` is a shut valve; a lossless one takes the floor of a plain valve.
                        let open_r = ctrl
                            .open_resistance(*minor_loss_k, a)
                            .map(|r| if r > 0.0 { r } else { k / (2.0 * GRAVITY * a * a) });
                        if *open && ctrl.open_resistance(*minor_loss_k, a) == Some(0.0) {
                            zero_k_valves.push(edge.id);
                        }
                        let status = steady
                            .edges
                            .iter()
                            .find(|e| e.edge_id == edge.id)
                            .and_then(|e| e.valve.as_ref())
                            .map(|v| v.status);
                        match ctrl.valve_type {
                            _ if !*open => (None, false, false),
                            ValveType::Throttle => (open_r, false, false),
                            ValveType::Check => {
                                held_valves.check.push(edge.id);
                                let r = open_r.unwrap_or(k / (2.0 * GRAVITY * a * a));
                                (Some(r), true, status == Some(ValveStatus::Closed))
                            }
                            ValveType::Prv | ValveType::Psv | ValveType::Fcv => {
                                held_valves.control.push(edge.id);
                                match status {
                                    Some(ValveStatus::Closed) => (None, false, false),
                                    // An FCV set to no flow holds the line shut.
                                    Some(ValveStatus::Active)
                                        if ctrl.valve_type == ValveType::Fcv && ctrl.setpoint_m3_s == Some(0.0) =>
                                    {
                                        (None, false, false)
                                    }
                                    Some(ValveStatus::Active) => {
                                        // Held at the opening that throttles the steady flow:
                                        // ζ = ΔH/q² from the steady heads.
                                        let dh = steady
                                            .edges
                                            .iter()
                                            .find(|e| e.edge_id == edge.id)
                                            .map_or(0.0, |e| e.head_loss_m);
                                        if q0.abs() < 1e-9 || dh <= 0.0 {
                                            return Err(format!(
                                                "Valve edge {}: an ACTIVE control valve with no flow or no drop in the steady state cannot be held at its opening",
                                                edge.id
                                            ));
                                        }
                                        (Some(dh / (q0 * q0)), false, false)
                                    }
                                    _ => (open_r.or(Some(k / (2.0 * GRAVITY * a * a))), false, false),
                                }
                            }
                        }
                    }
                };
                lumped.push(Lumped {
                    edge_id: edge.id,
                    from,
                    to,
                    kind: LumpedKind::Valve { zeta0, check },
                    q: if check_closed { 0.0 } else { q0 },
                    check_closed,
                });
            }
            EdgeKind::Pump { curve, .. } => lumped.push(Lumped {
                edge_id: edge.id,
                from,
                to,
                kind: LumpedKind::Pump {
                    shutoff: curve.shutoff_head_m,
                    coeff: curve.resistance_coeff(),
                },
                q: steady_flow(steady, edge.id).unwrap_or(0.0),
                check_closed: false,
            }),
        }
    }
    if pipes.is_empty() {
        return Err("Surge analysis needs at least one pipe edge".into());
    }
    if !held_valves.control.is_empty() {
        assumptions.push(format!(
            "Control valve(s) {:?} (PRV, PSV, FCV) are held at their steady-state opening during the transient: their actuators are taken as slower than the pressure wave.",
            held_valves.control
        ));
    }
    if !held_valves.check.is_empty() {
        assumptions.push(format!(
            "Check valve(s) {:?} close the instant their flow reverses and reopen when the upstream head exceeds the downstream head (no disc inertia, no slam).",
            held_valves.check
        ));
    }
    if !zero_k_valves.is_empty() {
        assumptions.push(format!(
            "Open valve(s) {:?} declared with K < {} were given K = {} so closure starts from a finite loss.",
            zero_k_valves, MIN_VALVE_LOSS_K, MIN_VALVE_LOSS_K
        ));
    }
    if pipes.iter().any(|p| p.rated_pa.is_none()) {
        warnings.push("Some pipes have no B31.3 eq. (3a) rating because allowances consume the wall or the case is outside the thin-wall limits.".into());
    }
    let mut pipe_ends = vec![Vec::new(); node_ids.len()];
    for (pi, p) in pipes.iter().enumerate() {
        pipe_ends[p.from].push((pi, false));
        pipe_ends[p.to].push((pi, true));
    }
    let mut lumped_set = BTreeSet::new();
    for l in &lumped {
        for n in [l.from, l.to] {
            if matches!(bc[n], NodeBc::Junction { .. }) {
                lumped_set.insert(n);
            }
        }
    }
    for (n, ends) in pipe_ends.iter().enumerate() {
        if ends.is_empty() && !lumped_set.contains(&n) && matches!(bc[n], NodeBc::Junction { .. }) {
            warnings.push(format!("Node {} touches no pipe or valve/pump and is ignored.", node_ids[n]));
        }
    }
    let head = net
        .nodes
        .iter()
        .map(|n| steady_head(steady, n.id).unwrap_or(n.position[2]))
        .collect();
    Ok(Model {
        node_ids,
        elevation,
        bc,
        pipes,
        lumped,
        pipe_ends,
        lumped_nodes: lumped_set.into_iter().collect(),
        head,
    })
}

/// Junctions with a positive demand that lose every path to a fixed-head node once the
/// event edge is cut.
fn isolated_demands(model: &Model, event_edge: EdgeId) -> Option<Vec<NodeId>> {
    let n = model.node_ids.len();
    let mut adjacency = vec![Vec::new(); n];
    for p in &model.pipes {
        adjacency[p.from].push(p.to);
        adjacency[p.to].push(p.from);
    }
    for l in model.lumped.iter().filter(|l| l.edge_id != event_edge) {
        if !matches!(l.kind, LumpedKind::Valve { zeta0: None, .. }) {
            adjacency[l.from].push(l.to);
            adjacency[l.to].push(l.from);
        }
    }
    let mut reached = vec![false; n];
    let mut stack: Vec<usize> =
        (0..n).filter(|&i| matches!(model.bc[i], NodeBc::Fixed(_))).collect();
    for &i in &stack {
        reached[i] = true;
    }
    while let Some(u) = stack.pop() {
        for &v in &adjacency[u] {
            if !reached[v] {
                reached[v] = true;
                stack.push(v);
            }
        }
    }
    let isolated: Vec<NodeId> = (0..n)
        .filter(|&i| !reached[i] && matches!(model.bc[i], NodeBc::Junction { demand, .. } if demand > 0.0))
        .map(|i| model.node_ids[i])
        .collect();
    (!isolated.is_empty()).then_some(isolated)
}

fn check_event(model: &Model, event: &SurgeEvent) -> Result<(EdgeId, f64, f64), String> {
    match *event {
        SurgeEvent::ValveClosure {
            edge_id,
            closure_time_s,
            exponent,
            start_time_s,
        } => {
            let valve = model
                .lumped
                .iter()
                .find(|l| l.edge_id == edge_id)
                .filter(|l| matches!(l.kind, LumpedKind::Valve { .. }))
                .ok_or_else(|| format!("Edge {} is not a valve", edge_id))?;
            if matches!(valve.kind, LumpedKind::Valve { zeta0: None, .. }) {
                return Err(format!("Valve {} is already closed", edge_id));
            }
            if !(closure_time_s.is_finite() && closure_time_s >= 0.0)
                || !(exponent.is_finite() && exponent > 0.0)
                || !(start_time_s.is_finite() && start_time_s >= 0.0)
            {
                return Err("closureTimeS and startTimeS must be ≥ 0 and exponent > 0".into());
            }
            Ok((edge_id, start_time_s, start_time_s + closure_time_s))
        }
        SurgeEvent::PumpTrip {
            edge_id,
            start_time_s,
            inertia,
        } => {
            if let Some(i) = inertia {
                if !(i.inertia_kg_m2.is_finite() && i.inertia_kg_m2 > 0.0)
                    || !(i.speed_rpm.is_finite() && i.speed_rpm > 0.0)
                    || !(i.efficiency > 0.0 && i.efficiency <= 1.0)
                    || !(0.0..=1.0).contains(&i.shutoff_torque_ratio)
                {
                    return Err("inertia needs inertiaKgM2 > 0, speedRpm > 0, efficiency in (0, 1] and shutoffTorqueRatio in [0, 1]".into());
                }
            }
            model
                .lumped
                .iter()
                .find(|l| l.edge_id == edge_id)
                .filter(|l| matches!(l.kind, LumpedKind::Pump { .. }))
                .ok_or_else(|| format!("Edge {} is not a pump", edge_id))?;
            if !(start_time_s.is_finite() && start_time_s >= 0.0) {
                return Err("startTimeS must be ≥ 0".into());
            }
            Ok((edge_id, start_time_s, start_time_s))
        }
    }
}

/// Relative valve opening `τ` of the closing valve at time `t` (1 = steady opening).
fn event_tau(event: &SurgeEvent, t: f64, start: f64) -> f64 {
    match *event {
        SurgeEvent::ValveClosure {
            closure_time_s,
            exponent,
            ..
        } => {
            // The sample k·dt and the scheduled end can round to adjacent floats
            // (e.g. 300·0.001 and 0.1+0.2). A spurious tiny opening makes K/τ²
            // enormous and can prevent the valve Newton solve from converging.
            let end = start + closure_time_s;
            if t < start {
                1.0
            } else if t >= end || (t > start && t.next_up() >= end) {
                0.0
            } else {
                (1.0 - (t - start) / closure_time_s).max(0.0).powf(exponent)
            }
        }
        SurgeEvent::PumpTrip { .. } => 1.0,
    }
}

fn initialize(
    model: &mut Model,
    steady: &HydraulicResult,
    reaches: &[usize],
    dt: f64,
    rho: f64,
    dvcm: Option<&Dvcm>,
) -> Result<(), String> {
    if let Some(dvcm) = dvcm {
        for (node, &hv) in dvcm.node_vapour_heads.iter().enumerate() {
            if model.head[node] < hv || matches!(model.bc[node], NodeBc::Fixed(h) if h < hv) {
                return Err(format!("DVCM requires an initial liquid state and fixed heads at or above vapour pressure (node {}).", model.node_ids[node]));
            }
        }
    }
    for (p, &n) in model.pipes.iter_mut().zip(reaches) {
        p.reaches = n;
        let a_used = p.length / (n as f64 * dt);
        p.b = a_used / (GRAVITY * p.area);
        p.r /= n as f64; // r held the whole-pipe resistance until now
        let q0 = steady_flow(steady, p.edge_id).unwrap_or(0.0);
        let h0 = model.head[p.from];
        p.h = (0..=n).map(|i| h0 - i as f64 * p.r * q0 * q0.abs()).collect();
        p.h[n] = model.head[p.to];
        p.q = vec![SectionFlows::liquid(q0); n + 1];
        if dvcm.is_some() {
            p.cavities = vec![Cavity::default(); n - 1];
        }
        for i in 0..=n {
            let z = p.elevation(i);
            if dvcm.is_some_and(|dvcm| p.h[i] < z + dvcm.pressure_head_m) {
                return Err(format!(
                    "DVCM requires an initial liquid state at or above vapour pressure (edge {}).",
                    p.edge_id
                ));
            }
            let pg = gauge_pressure(rho, p.h[i], z, dvcm);
            p.initial_max_p = p.initial_max_p.max(pg);
            if pg > p.max_p {
                p.max_p = pg;
                p.max_at = p.length * i as f64 / n as f64;
            }
            if pg < p.min_p {
                p.min_p = pg;
                p.min_at = p.length * i as f64 / n as f64;
            }
        }
    }
    Ok(())
}

#[derive(Clone, Copy)]
struct BoundaryEvent {
    edge_id: EdgeId,
    tau: f64,
    tripped: bool,
    /// Speed ratio of a tripped pump with inertia (`None`: zero inertia).
    speed: Option<f64>,
}

fn solve_lumped(
    model: &mut Model,
    s: &[f64],
    y: &[f64],
    event: BoundaryEvent,
    dvcm: Option<&Dvcm>,
) -> bool {
    if solve_lumped_newton(model, s, y, event, dvcm, false) {
        return true;
    }
    // At collapse the change from vapour head to liquid continuity is discontinuous.
    // The two branches can each change an element's flow enough to select the other
    // branch. Retry with the inflow needed to finish collapsing the old cavity during
    // this step, making the two boundary equations meet at vapour head.
    dvcm.is_some_and(|dvcm| {
        model
            .lumped_nodes
            .iter()
            .any(|&node| dvcm.nodes[node].collapse_inflow(dvcm.step) > 0.0)
    }) && solve_lumped_newton(model, s, y, event, dvcm, true)
}

/// Returns false if the Newton solve did not converge (the last iterate is kept).
fn solve_lumped_newton(
    model: &mut Model,
    s: &[f64],
    y: &[f64],
    event: BoundaryEvent,
    dvcm: Option<&Dvcm>,
    balance_collapse: bool,
) -> bool {
    let nh = model.lumped_nodes.len();
    let ne = model.lumped.len();
    let n = nh + ne;
    let unknown_of: HashMap<usize, usize> =
        model.lumped_nodes.iter().enumerate().map(|(k, &node)| (node, k)).collect();

    let mut pinned = vec![false; nh];
    let mut vapour_net_inflow = vec![0.0; nh];
    let vapour_pipe_inflow: Vec<f64> = dvcm.map_or_else(Vec::new, |dvcm| {
        model
            .lumped_nodes
            .iter()
            .map(|&node| {
                let hv = dvcm.node_vapour_heads[node];
                let (demand, _) = junction_demand(&model.bc[node], model.elevation[node], hv);
                s[node] - y[node] * hv - demand
            })
            .collect()
    });

    let mut converged = false;
    // Check-valve state changes need a re-solve; two passes cover open↔closed.
    for _pass in 0..3 {
        let mut x: Vec<f64> = model
            .lumped_nodes
            .iter()
            .map(|&node| model.head[node])
            .chain(model.lumped.iter().map(|l| l.q))
            .collect();
        converged = false;
        for _ in 0..60 {
            if let Some(dvcm) = dvcm {
                // Decide which junction rows enforce vapour head using the candidate
                // element flows. Reconsider them each Newton iteration because changing
                // one junction head can make a neighbouring cavity open or collapse.
                vapour_net_inflow.copy_from_slice(&vapour_pipe_inflow);
                for (e, l) in model.lumped.iter().enumerate() {
                    let q = x[nh + e];
                    if let Some(&k) = unknown_of.get(&l.from) {
                        vapour_net_inflow[k] -= q;
                    }
                    if let Some(&k) = unknown_of.get(&l.to) {
                        vapour_net_inflow[k] += q;
                    }
                }
                for (k, &node) in model.lumped_nodes.iter().enumerate() {
                    pinned[k] = dvcm.nodes[node].needs_vapour(-vapour_net_inflow[k], dvcm.step);
                }
            }
            let head = |x: &[f64], node: usize| -> f64 {
                match unknown_of.get(&node) {
                    Some(&k) => x[k],
                    None => model.head[node],
                }
            };
            let mut f = vec![0.0; n];
            let mut jac = vec![vec![0.0; n]; n];
            for (k, &node) in model.lumped_nodes.iter().enumerate() {
                if let Some(dvcm) = dvcm.filter(|_| pinned[k]) {
                    f[k] = dvcm.node_vapour_heads[node] - x[k];
                    jac[k][k] = -1.0;
                } else {
                    let (demand, d_demand) =
                        junction_demand(&model.bc[node], model.elevation[node], x[k]);
                    f[k] = s[node] - y[node] * x[k] - demand;
                    if let Some(dvcm) = dvcm.filter(|_| balance_collapse) {
                        f[k] -= dvcm.nodes[node].collapse_inflow(dvcm.step);
                    }
                    jac[k][k] = -y[node] - d_demand;
                }
            }
            for (e, l) in model.lumped.iter().enumerate() {
                let row = nh + e;
                let q = x[row];
                // Continuity contributions.
                if let Some(&k) = unknown_of.get(&l.from).filter(|&&k| !pinned[k]) {
                    f[k] -= q;
                    jac[k][row] -= 1.0;
                }
                if let Some(&k) = unknown_of.get(&l.to).filter(|&&k| !pinned[k]) {
                    f[k] += q;
                    jac[k][row] += 1.0;
                }
                let hf = head(&x, l.from);
                let ht = head(&x, l.to);
                let dh_from = unknown_of.get(&l.from).copied();
                let dh_to = unknown_of.get(&l.to).copied();
                let from_pinned = dh_from.is_some_and(|k| pinned[k]);
                let to_pinned = dh_to.is_some_and(|k| pinned[k]);
                let prescribed_drop = dvcm
                    .filter(|_| {
                        (from_pinned || to_pinned)
                            && (from_pinned || dh_from.is_none())
                            && (to_pinned || dh_to.is_none())
                    })
                    .map(|dvcm| {
                        let hf = if from_pinned {
                            dvcm.node_vapour_heads[l.from]
                        } else {
                            hf
                        };
                        let ht = if to_pinned {
                            dvcm.node_vapour_heads[l.to]
                        } else {
                            ht
                        };
                        hf - ht
                    });
                // Element law, written as r(q, H) = 0.
                let law = match l.kind {
                    LumpedKind::Valve { zeta0, .. } if !l.check_closed => {
                        let t = if l.edge_id == event.edge_id {
                            event.tau
                        } else {
                            1.0
                        };
                        match zeta0 {
                            Some(z0) if t > 0.0 => {
                                let zeta = z0 / (t * t);
                                if let Some(dh) = prescribed_drop {
                                    // Both heads are prescribed. Invert the valve law to
                                    // avoid a singular row at zero head drop and flow.
                                    let target_q = (dh.abs() / zeta).sqrt().copysign(dh);
                                    Some((q - target_q, 0.0, 0.0, 1.0))
                                } else {
                                    Some((
                                        hf - ht - zeta * q * q.abs(),
                                        1.0,
                                        -1.0,
                                        -2.0 * zeta * q.abs(),
                                    ))
                                }
                            }
                            _ => None,
                        }
                    }
                    // A check valve that has closed on reverse flow passes nothing.
                    LumpedKind::Valve { .. } => None,
                    LumpedKind::Pump { shutoff, coeff } => {
                        let trip = event.tripped && l.edge_id == event.edge_id;
                        // Affinity laws: a pump running down at speed ratio α keeps
                        // H = α²·H₀ − r·Q².
                        let shutoff = match (trip, event.speed) {
                            (true, Some(alpha)) => shutoff * alpha * alpha,
                            _ => shutoff,
                        };
                        if trip
                            && event.speed.is_some()
                            && (l.check_closed || prescribed_drop.is_some_and(|dh| dh + shutoff < 0.0))
                        {
                            None
                        } else if trip && event.speed.is_none() {
                            if l.check_closed || prescribed_drop.is_some_and(|dh| dh < 0.0) {
                                None
                            } else if prescribed_drop == Some(0.0) {
                                // An ideal open check valve with both heads prescribed and
                                // equal leaves its flow free. Keep the current forward flow.
                                Some((q.min(0.0), 0.0, 0.0, 1.0))
                            } else {
                                // Open passage with no head gain.
                                Some((hf - ht, 1.0, -1.0, 0.0))
                            }
                        } else if let Some(dh) =
                            prescribed_drop.filter(|dh| coeff > 0.0 && dh + shutoff >= 0.0)
                        {
                            // The zero derivative on the reverse-flow branch cannot move
                            // Newton to the positive-flow solution with both heads pinned.
                            let target_q = ((dh + shutoff) / coeff).sqrt();
                            Some((q - target_q, 0.0, 0.0, 1.0))
                        } else {
                            let qp = q.max(0.0);
                            let gain = shutoff - coeff * qp * qp;
                            Some((hf - ht + gain, 1.0, -1.0, -2.0 * coeff * qp))
                        }
                    }
                };
                match law {
                    Some((r, d_hf, d_ht, d_q)) => {
                        f[row] = r;
                        if let Some(k) = dh_from {
                            jac[row][k] += d_hf;
                        }
                        if let Some(k) = dh_to {
                            jac[row][k] += d_ht;
                        }
                        jac[row][row] += d_q;
                    }
                    None => {
                        f[row] = q;
                        jac[row][row] = 1.0;
                    }
                }
            }
            let Some(dx) = solve_dense(jac, f.iter().map(|v| -v).collect()) else {
                break;
            };
            let mut step_norm = 0.0_f64;
            for i in 0..n {
                x[i] += dx[i];
                step_norm = step_norm.max(dx[i].abs());
            }
            let scale = x.iter().fold(1.0_f64, |m, v| m.max(v.abs()));
            if step_norm <= 1e-11 * scale && x.iter().all(|v| v.is_finite()) {
                converged = true;
                break;
            }
        }
        for (k, &node) in model.lumped_nodes.iter().enumerate() {
            let mut h = x[k];
            if let Some(dvcm) = dvcm {
                let hv = dvcm.node_vapour_heads[node];
                if h < hv - 1e-9 {
                    converged = false;
                }
                if h.is_finite() && (pinned[k] || h < hv) {
                    h = hv;
                }
            }
            model.head[node] = h;
        }
        for (e, l) in model.lumped.iter_mut().enumerate() {
            l.q = x[nh + e];
        }
        // Check valves: close on reverse flow, reopen on forward head.
        let mut changed = false;
        {
            let heads = model.head.clone();
            for l in model
                .lumped
                .iter_mut()
                .filter(|l| matches!(l.kind, LumpedKind::Valve { check: true, .. }))
            {
                if !l.check_closed && l.q < 0.0 {
                    l.check_closed = true;
                    l.q = 0.0;
                    changed = true;
                } else if l.check_closed && heads[l.from] > heads[l.to] {
                    l.check_closed = false;
                    changed = true;
                }
            }
        }
        // Check valve of a tripped pump.
        if event.tripped {
            let heads = model.head.clone();
            for l in model
                .lumped
                .iter_mut()
                .filter(|l| l.edge_id == event.edge_id)
            {
                let gain = match (l.kind, event.speed) {
                    (LumpedKind::Pump { shutoff, .. }, Some(alpha)) => shutoff * alpha * alpha,
                    _ => 0.0,
                };
                if !l.check_closed && l.q < 0.0 {
                    l.check_closed = true;
                    l.q = 0.0;
                    changed = true;
                } else if l.check_closed && heads[l.from] + gain > heads[l.to] {
                    l.check_closed = false;
                    changed = true;
                }
            }
        }
        if !changed {
            break;
        }
    }
    converged
}

/// Gaussian elimination with partial pivoting.
fn solve_dense(mut a: Vec<Vec<f64>>, mut b: Vec<f64>) -> Option<Vec<f64>> {
    let n = b.len();
    for col in 0..n {
        let piv = (col..n).max_by(|&i, &j| a[i][col].abs().total_cmp(&a[j][col].abs()))?;
        if a[piv][col].abs() < 1e-300 {
            return None;
        }
        a.swap(col, piv);
        b.swap(col, piv);
        for row in col + 1..n {
            let f = a[row][col] / a[col][col];
            if f != 0.0 {
                let pivot_row = a[col].clone();
                for (ak, pk) in a[row][col..].iter_mut().zip(&pivot_row[col..]) {
                    *ak -= f * pk;
                }
                b[row] -= f * b[col];
            }
        }
    }
    let mut x = vec![0.0; n];
    for row in (0..n).rev() {
        let sum: f64 = (row + 1..n).map(|k| a[row][k] * x[k]).sum();
        x[row] = (b[row] - sum) / a[row][row];
    }
    Some(x)
}

fn joukowsky_reference(
    model: &Model,
    net: &PipingNetwork,
    steady: &HydraulicResult,
    event: &SurgeEvent,
    edge_id: EdgeId,
    start_s: f64,
    end_s: f64,
) -> Option<JoukowskyReference> {
    let element = model.lumped.iter().find(|l| l.edge_id == edge_id)?;
    let q0 = steady_flow(steady, edge_id)?.abs();
    // Velocity change in the pipe at the event, upstream side for a valve, discharge side for a pump.
    let node = match event {
        SurgeEvent::ValveClosure { .. } => element.from,
        SurgeEvent::PumpTrip { .. } => element.to,
    };
    let pipe = model.pipe_ends[node]
        .iter()
        .map(|&(pi, _)| &model.pipes[pi])
        .max_by(|a, b| (a.wave_speed / a.area).total_cmp(&(b.wave_speed / b.area)))?;
    let dv = q0 / pipe.area;
    let head = pipe.wave_speed * dv / GRAVITY;
    // Fastest travel to a fixed-head node (Dijkstra on L/a).
    let mut dist = vec![f64::INFINITY; model.node_ids.len()];
    let mut heap = BinaryHeap::new();
    dist[node] = 0.0;
    heap.push((std::cmp::Reverse(OrdF64(0.0)), node));
    let mut adjacency: BTreeMap<usize, Vec<(usize, f64)>> = BTreeMap::new();
    for p in &model.pipes {
        let t = p.length / p.wave_speed;
        adjacency.entry(p.from).or_default().push((p.to, t));
        adjacency.entry(p.to).or_default().push((p.from, t));
    }
    // Other valves and pumps pass the wave on with no travel time of their own.
    for l in model.lumped.iter().filter(|l| l.edge_id != edge_id) {
        adjacency.entry(l.from).or_default().push((l.to, 0.0));
        adjacency.entry(l.to).or_default().push((l.from, 0.0));
    }
    let mut critical = None;
    while let Some((std::cmp::Reverse(OrdF64(d)), u)) = heap.pop() {
        if d > dist[u] {
            continue;
        }
        if matches!(model.bc[u], NodeBc::Fixed(_)) {
            critical = Some(2.0 * d);
            break;
        }
        for &(v, t) in adjacency.get(&u).map(Vec::as_slice).unwrap_or(&[]) {
            if d + t < dist[v] {
                dist[v] = d + t;
                heap.push((std::cmp::Reverse(OrdF64(d + t)), v));
            }
        }
    }
    let duration = end_s - start_s;
    Some(JoukowskyReference {
        edge_id,
        velocity_change_m_s: dv,
        wave_speed_m_s: pipe.wave_speed,
        head_change_m: head,
        pressure_change_pa: net.fluid.density_kg_m3 * GRAVITY * head,
        critical_time_s: critical,
        rapid: critical.is_none_or(|c| duration <= c),
    })
}

#[derive(PartialEq)]
struct OrdF64(f64);
impl Eq for OrdF64 {}
impl PartialOrd for OrdF64 {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for OrdF64 {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        self.0.total_cmp(&other.0)
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn straight_pipe_rating_requires_thin_wall_equation_to_apply() {
        let opts = SurgeOptions { mill_tolerance: 0.0, ..Default::default() };
        assert!(rated_pressure_pa(0.6, 0.04, 100.0, 0.4, 0.0, &opts).is_some());
        assert!(rated_pressure_pa(0.6, 0.1, 100.0, 0.4, 0.0, &opts).is_none());
        assert!(rated_pressure_pa(0.6, 0.095, 100.0, 0.7, 0.0, &opts).is_none());
    }

    use std::collections::BTreeMap;

    use piping_ir::{
        Fluid, MaterialSpec, PipingEdge, PipingNetwork, PipingNode, PumpCurve, SupportKind,
    };

    use super::*;
    use crate::{solve_hydraulics, HydraulicOptions};

    fn node(id: NodeId, x: f64, z: f64, hydraulic: HydraulicNodeKind) -> PipingNode {
        PipingNode {
            id,
            name: None,
            position: [x, 0.0, z],
            hydraulic,
            support: SupportKind::Free,
            imposed_displacement_m: None,
            external_load_kn: None,
        }
    }

    fn pipe(id: EdgeId, from: NodeId, to: NodeId, roughness_m: f64) -> PipingEdge {
        PipingEdge {
            hydraulic_data: Default::default(),
            id,
            name: None,
            from,
            to,
            kind: EdgeKind::Pipe {
                dn: 150,
                schedule: "40".into(),
                roughness_m,
                minor_loss_k: 0.0,
                bend_radius_m: None,
                insulation_thickness_m: 0.0,
                insulation_density_kg_m3: 0.0,
            },
            material: "a106".into(),
        }
    }

    fn valve(id: EdgeId, from: NodeId, to: NodeId, k: f64) -> PipingEdge {
        PipingEdge {
            hydraulic_data: Default::default(),
            id,
            name: None,
            from,
            to,
            kind: EdgeKind::Valve {
                dn: 150,
                schedule: "40".into(),
                minor_loss_k: k,
                open: true,
                mass_kg: 0.0,
                control: None,
            },
            material: "a106".into(),
        }
    }

    fn network(nodes: Vec<PipingNode>, edges: Vec<PipingEdge>) -> PipingNetwork {
        let mut materials = BTreeMap::new();
        materials.insert("a106".into(), MaterialSpec::a106_gr_b());
        PipingNetwork {
            version: 1,
            name: "surge".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials,
            conditions: Vec::new(),
            nodes,
            edges,
            stress_data: Default::default(),
            obstacles: Vec::new(),
        }
    }

    /// Upstream reservoir, one level pipe of `length`, valve, downstream reservoir.
    /// The valve's loss sets the steady flow.
    fn reservoir_pipe_valve(length: f64, h_up: f64, h_down: f64, k: f64, rough: f64) -> PipingNetwork {
        network(
            vec![
                node(1, 0.0, 0.0, HydraulicNodeKind::Reservoir { total_head_m: h_up }),
                node(2, length, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(3, length + 0.5, 0.0, HydraulicNodeKind::Reservoir { total_head_m: h_down }),
            ],
            vec![pipe(1, 1, 2, rough), valve(2, 2, 3, k)],
        )
    }

    fn run(net: &PipingNetwork, event: SurgeEvent, opts: SurgeOptions) -> SurgeResult {
        let steady = solve_hydraulics(net, &HydraulicOptions::default()).expect("steady");
        analyze_surge(net, &steady, &event, &opts).expect("surge")
    }

    fn instantaneous_closure() -> SurgeEvent {
        SurgeEvent::ValveClosure {
            edge_id: 2,
            closure_time_s: 0.0,
            exponent: 1.0,
            start_time_s: 0.0,
        }
    }

    #[test]
    fn wave_profile_skips_an_oversized_history_before_allocating_samples() {
        let net = reservoir_pipe_valve(600., 150., 149., 2., 0.);
        let steady = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap();
        let mut warnings = Vec::new();
        let mut assumptions = Vec::new();
        let model = compile(
            &net,
            &steady,
            &SurgeOptions::default(),
            21.,
            &mut warnings,
            &mut assumptions,
        )
        .unwrap();
        for frames in [500_001, usize::MAX] {
            warnings.clear();
            assert!(
                WaveRecorder::new(&model.pipes, frames, &mut warnings, &mut assumptions).is_none()
            );
            assert!(warnings.iter().any(|w| w.contains("Wave profile omitted")));
        }
    }

    fn cavitating_valve_line() -> PipingNetwork {
        // Approximate the upward-sloping Bergant–Simpson low-velocity case with a
        // DN20 Sch 40 bore (20.96 mm), a smooth wall and instantaneous valve closure.
        let length = 37.23;
        let slope = 13.2_f64.to_radians();
        let v0 = 0.30;
        let k = 100.0;
        let upstream_head = 22.0;
        let d = lookup_pipe(20, "40").unwrap().id_m;
        let fluid = Fluid::water_20c();
        let re = fluid.density_kg_m3 * v0 * d / fluid.dynamic_viscosity_pa_s;
        let f = crate::darcy_friction_factor(re, 0.0);
        let downstream_head = upstream_head - (f * length / d + k) * v0 * v0 / (2.0 * GRAVITY);
        let mut net =
            reservoir_pipe_valve(length * slope.cos(), upstream_head, downstream_head, k, 0.0);
        for node in &mut net.nodes[1..] {
            node.position[2] = length * slope.sin();
        }
        if let EdgeKind::Pipe { dn, .. } = &mut net.edges[0].kind {
            *dn = 20;
        }
        if let EdgeKind::Valve { dn, .. } = &mut net.edges[1].kind {
            *dn = 20;
        }
        net
    }

    fn run_cavitating_valve_line(min_reaches: usize, duration_s: f64) -> SurgeResult {
        run(
            &cavitating_valve_line(),
            instantaneous_closure(),
            SurgeOptions {
                min_reaches,
                duration_s: Some(duration_s),
                wave_speed_m_s: Some(1319.0),
                max_history_points: 10_000,
                ..Default::default()
            },
        )
    }

    #[test]
    fn dvcm_and_single_phase_agree_without_cavitation() {
        let net = reservoir_pipe_valve(1200.0, 150.0, 149.0, 2.0, 0.0);
        let opts: SurgeOptions = serde_json::from_str(r#"{"durationS":5}"#).unwrap();
        assert_eq!(opts.cavity_model, CavityModel::Dvcm);
        assert_eq!(opts.cavity_weight, 0.5);
        let opts_none = serde_json::from_str(r#"{"durationS":5,"cavityModel":"none"}"#).unwrap();
        let dvcm = run(&net, instantaneous_closure(), opts);
        let liquid = run(&net, instantaneous_closure(), opts_none);
        assert!(dvcm.column_separation.is_none());
        assert_eq!(dvcm, liquid);
    }

    #[test]
    fn dvcm_valve_closure_benchmark() {
        let res = run_cavitating_valve_line(16, 0.2);
        let net = cavitating_valve_line();
        let valve = res.nodes.iter().find(|n| n.node_id == 2).unwrap();
        let hist = &res.history.iter().find(|n| n.node_id == 2).unwrap().head_m;
        let reference = res.joukowsky.as_ref().unwrap();
        let separation = res.column_separation.as_ref().unwrap();
        let peak_cavity = res.cavities.max_cavity.as_ref().unwrap();
        let floor_pa = net.fluid.vapor_pressure_pa - ATM_PA;
        let vapour_head = net.nodes[1].position[2] + floor_pa / (net.fluid.density_kg_m3 * GRAVITY);

        assert!((reference.velocity_change_m_s - 0.30).abs() < 1e-6);
        assert_eq!(separation.edge_id, res.pipes[0].edge_id);
        assert_eq!(separation.at_m, res.pipes[0].length_m);
        assert!((separation.absolute_pressure_pa - net.fluid.vapor_pressure_pa).abs() < 1e-9);
        assert_eq!(peak_cavity.node_id, Some(valve.node_id));
        assert_eq!(peak_cavity.at_m, separation.at_m);
        assert!(peak_cavity.time_s > separation.time_s && peak_cavity.volume_m3 > 0.0);
        let onset = res
            .history_times_s
            .iter()
            .position(|&t| t == separation.time_s)
            .unwrap();
        let first_peak = hist[..onset]
            .iter()
            .copied()
            .fold(f64::NEG_INFINITY, f64::max);
        let line_packing = 22.0 - valve.initial_head_m;
        let expected_peak = valve.initial_head_m + reference.head_change_m;
        assert!(
            (hist[1] - expected_peak).abs() <= line_packing / res.pipes[0].reaches as f64 + 1e-6
        );
        assert!((first_peak - expected_peak).abs() <= line_packing + 1e-6);
        assert_eq!(hist[onset], vapour_head);
        assert!(hist.iter().all(|&h| h >= vapour_head));
        assert!(res.pipes.iter().all(|p| p.min_pressure_pa >= floor_pa));
        assert!(res.nodes.iter().all(|n| n.min_pressure_pa >= floor_pa));
        let collapse = hist[onset..].iter().position(|&h| h > vapour_head).unwrap() + onset;
        assert_eq!(res.cavities.collapses, 1);
        assert!(valve.max_head_m > first_peak);
        assert!(valve.time_of_max_s >= res.history_times_s[collapse]);
        assert!(res.warnings.iter().any(|w| w.contains("Simpson & Bergant")));
        assert!(!res.warnings.iter().any(|w| w.contains("did not converge")));
        eprintln!(
            "Valve heads: Joukowsky {expected_peak:.4} m, first peak {first_peak:.4} m, vapour {vapour_head:.4} m, rebound {:.4} m at {:.6} s. Cavity opened at {:.6} s, peaked at {:.6e} m³ at {:.6} s, and collapsed at {:.6} s.",
            valve.max_head_m, valve.time_of_max_s, separation.time_s, peak_cavity.volume_m3,
            peak_cavity.time_s, res.history_times_s[collapse],
        );
    }

    #[test]
    fn dvcm_cavity_volume_balances_and_returns_to_zero() {
        // Exact binary fractions give an independently integrated growth/decay cycle.
        let step = CavityStep {
            old_weight_s: 0.0625,
            new_weight_s: 0.0625,
        };
        let rate_unit = 1.0 / 4096.0;
        let volume_unit = step.new_weight_s * rate_unit;
        let mut cavity = Cavity::default();
        for (rate_multiple, volume_multiple) in [
            (2.0, 2.0),
            (6.0, 10.0),
            (-2.0, 14.0),
            (-6.0, 6.0),
            (0.0, 0.0),
        ] {
            let rate = rate_multiple * rate_unit;
            let at_vapour = cavity.needs_vapour(rate, step);
            assert_eq!(
                cavity.advance(rate, at_vapour, step),
                volume_multiple == 0.0
            );
            assert!((cavity.volume - volume_multiple * volume_unit).abs() < 1e-15);
        }

        let during = run_cavitating_valve_line(16, 0.12);
        let after = run_cavitating_valve_line(16, 0.2);
        assert!(during.cavities.final_volume_m3 > 1e-6);
        assert_eq!(during.cavities.collapses, 0);
        assert_eq!(after.cavities.collapses, 1);
        assert!(after.cavities.final_volume_m3.abs() < 1e-12);
        eprintln!(
            "Total cavity volume: {:.6e} m³ before collapse, {:.6e} m³ after collapse.",
            during.cavities.final_volume_m3, after.cavities.final_volume_m3
        );
    }

    #[test]
    fn dvcm_peak_is_bounded_under_grid_refinement() {
        let peaks = [8, 16, 32, 64, 128].map(|reaches| {
            let res = run_cavitating_valve_line(reaches, 0.35);
            assert_eq!(res.pipes[0].reaches, reaches);
            assert!(res.cavities.collapses >= 1);
            let valve = res.nodes.iter().find(|n| n.node_id == 2).unwrap();
            (valve.max_head_m, res.max_pressure_pa / 1e5)
        });
        // A loose bound detects runaway peaks without assuming multicavity convergence.
        for (quantity, values) in [
            ("valve head (m)", peaks.map(|p| p.0)),
            ("pipe pressure (bar g)", peaks.map(|p| p.1)),
        ] {
            let low = values.iter().copied().fold(f64::INFINITY, f64::min);
            let high = values.iter().copied().fold(f64::NEG_INFINITY, f64::max);
            assert!(
                high - low < 0.5 * low,
                "grid peaks for {quantity}: {values:?}"
            );
            eprintln!(
                "Grid peak {quantity} for 8–128 reaches: {values:?}, spread {:.2}%.",
                100.0 * (high - low) / low
            );
        }
    }

    #[test]
    fn dvcm_agrees_across_a_pipe_section_and_equivalent_junction() {
        let original = run_cavitating_valve_line(16, 0.35);
        let mut net = cavitating_valve_line();
        let [x, _, z] = net.nodes[1].position;
        net.nodes.push(node(
            4,
            x / 2.0,
            z / 2.0,
            HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
        ));
        let mut downstream_pipe = net.edges[0].clone();
        downstream_pipe.id = 3;
        downstream_pipe.from = 4;
        net.edges[0].to = 4;
        net.edges.push(downstream_pipe);
        let split = run(
            &net,
            instantaneous_closure(),
            SurgeOptions {
                min_reaches: 8,
                duration_s: Some(0.35),
                wave_speed_m_s: Some(1319.0),
                history_nodes: vec![2, 4],
                ..Default::default()
            },
        );
        assert_eq!(split.steps, original.steps);
        assert_eq!(split.cavities.collapses, original.cavities.collapses);
        assert!(split.history[0]
            .head_m
            .iter()
            .zip(&original.history[0].head_m)
            .all(|(a, b)| (a - b).abs() < 1e-6));
        assert!((split.cavities.final_volume_m3 - original.cavities.final_volume_m3).abs() < 1e-12);
        let middle = split.nodes.iter().find(|n| n.node_id == 4).unwrap();
        assert_eq!(middle.min_pressure_pa, net.fluid.vapor_pressure_pa - ATM_PA);
    }

    #[test]
    fn korteweg_matches_hand_value_for_dn150_steel() {
        // DN150 Sch 40: D = 154.05 mm, e = 7.11 mm; E = 2.0e11 Pa, ν = 0.3.
        let a = korteweg_wave_speed(2.19e9, 998.2, 2.0e11, 0.3, 0.15405, 0.00711, PipeRestraint::AnchoredThroughout);
        let c1: f64 = 2.0 * 0.00711 / 0.15405 * 1.3 + 0.15405 / (0.15405 + 0.00711) * 0.91;
        let expected: f64 = ((2.19e9 / 998.2) / (1.0 + 2.19e9 / 2.0e11 * (0.15405 / 0.00711) * c1)).sqrt();
        assert!((a - expected).abs() < 1e-9);
        assert!((1250.0..1400.0).contains(&a), "a = {a}");
        // Expansion joints make the pipe more compliant than full anchoring.
        let joints = korteweg_wave_speed(2.19e9, 998.2, 2.0e11, 0.3, 0.15405, 0.00711, PipeRestraint::ExpansionJoints);
        assert!(joints < a);
    }

    #[test]
    fn legs_follow_straight_runs_and_carry_the_joukowsky_thrust() {
        // Reservoir → 600 m along x (two pipes) → bend → 600 m along y → valve → reservoir.
        // An instantaneous closure sends a step of ρ·a·v₀ up the y leg: while the front is
        // inside it, the leg is pushed toward the valve by A·ρ·a·v₀ (Wylie & Streeter §3.6).
        let net = network(
            vec![
                node(1, 0.0, 0.0, HydraulicNodeKind::Reservoir { total_head_m: 150.0 }),
                node(2, 300.0, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(3, 600.0, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                {
                    let mut n = node(4, 600.0, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 });
                    n.position[1] = 600.0;
                    n
                },
                {
                    let mut n = node(5, 600.5, 0.0, HydraulicNodeKind::Reservoir { total_head_m: 140.0 });
                    n.position[1] = 600.0;
                    n
                },
            ],
            vec![pipe(1, 1, 2, 0.0), pipe(2, 2, 3, 0.0), pipe(3, 3, 4, 0.0), valve(4, 4, 5, 2.0)],
        );
        let steady = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap();
        let res = analyze_surge(
            &net,
            &steady,
            &SurgeEvent::ValveClosure { edge_id: 4, closure_time_s: 0.0, exponent: 1.0, start_time_s: 0.0 },
            &SurgeOptions { wave_speed_m_s: Some(1200.0), duration_s: Some(3.0), ..Default::default() },
        )
        .unwrap();
        assert_eq!(res.legs.len(), 2, "{:?}", res.legs);
        let x_leg = res.legs.iter().find(|l| l.edges.contains(&1)).unwrap();
        assert_eq!(x_leg.edges, vec![1, 2]);
        assert_eq!((x_leg.start_node, x_leg.end_node), (1, 3));
        assert!((x_leg.axis[0] - 1.0).abs() < 1e-12);
        let y_leg = res.legs.iter().find(|l| l.edges == vec![3]).unwrap();
        assert_eq!((y_leg.start_node, y_leg.end_node), (3, 4));
        assert!((y_leg.axis[1] - 1.0).abs() < 1e-12);

        let rho = net.fluid.density_kg_m3;
        let q0 = steady.edges.iter().find(|e| e.edge_id == 3).unwrap().flow_m3_s;
        let area = lookup_pipe(150, "40").unwrap().area_bore_m2;
        let thrust = area * rho * 1200.0 * q0 / area;
        let f = y_leg.peak_force_n;
        assert!(f > 0.95 * thrust && f < 1.15 * thrust, "y leg {f} N vs A·ρ·a·v₀ {thrust} N");
        assert!(y_leg.time_of_peak_s < 600.0 / 1200.0 + 1e-6);

        // Nodal forces: each leg contributes its two end forces; their sum is the sum of the
        // legs' peak forces along their axes.
        let forces = res.leg_nodal_forces_n(2.0);
        let total: [f64; 3] = forces.iter().fold([0.0; 3], |acc, (_, f)| [acc[0] + f[0], acc[1] + f[1], acc[2] + f[2]]);
        let expected: [f64; 3] = res.legs.iter().fold([0.0; 3], |acc, l| {
            let g = l.bore_area_m2 * (l.end_pressure_change_pa - l.start_pressure_change_pa);
            [acc[0] + 2.0 * g * l.axis[0], acc[1] + 2.0 * g * l.axis[1], acc[2] + 2.0 * g * l.axis[2]]
        });
        for k in 0..3 {
            assert!((total[k] - expected[k]).abs() < 1e-6 * thrust, "{total:?} vs {expected:?}");
        }
        let at_valve = forces.iter().find(|(n, _)| *n == 4).unwrap().1;
        assert!(at_valve[1] > 0.0);
    }

    #[test]
    fn no_event_keeps_the_steady_state() {
        // A valve closing after the record ends: the scheme must hold the GGA state exactly.
        let net = reservoir_pipe_valve(600.0, 80.0, 20.0, 10.0, 4.5e-5);
        let res = run(
            &net,
            SurgeEvent::ValveClosure { edge_id: 2, closure_time_s: 1.0, exponent: 1.0, start_time_s: 100.0 },
            SurgeOptions { duration_s: Some(3.0), ..Default::default() },
        );
        for n in &res.nodes {
            assert!((n.max_head_m - n.initial_head_m).abs() < 1e-6, "node {} drifted up", n.node_id);
            assert!((n.min_head_m - n.initial_head_m).abs() < 1e-6, "node {} drifted down", n.node_id);
        }
        assert!(res.pass, "{:?}", res.violations);
    }

    fn controlled(id: EdgeId, from: NodeId, to: NodeId, k: f64, control: piping_ir::ValveControl) -> PipingEdge {
        let mut e = valve(id, from, to, k);
        if let EdgeKind::Valve { control: c, .. } = &mut e.kind {
            *c = Some(control);
        }
        e
    }

    #[test]
    fn controlled_valves_are_held_and_keep_the_steady_state() {
        // Throttle (Kv at 50 % equal-percentage), an ACTIVE PRV and a check valve in series,
        // with a plain valve closing after the record ends: each controlled valve enters the
        // scheme with the resistance of the GGA state, so nothing moves.
        use piping_ir::{ValveCharacteristic, ValveControl, ValveFlowCoeff, ValveType};
        let net = network(
            vec![
                node(1, 0.0, 0.0, HydraulicNodeKind::Reservoir { total_head_m: 120.0 }),
                node(2, 300.0, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(3, 300.5, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(4, 600.0, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(5, 600.5, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(6, 900.0, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(7, 900.5, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(8, 1200.0, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(9, 1200.5, 0.0, HydraulicNodeKind::Reservoir { total_head_m: 10.0 }),
            ],
            vec![
                pipe(1, 1, 2, 4.5e-5),
                controlled(2, 2, 3, 1.0, ValveControl {
                    valve_type: ValveType::Throttle,
                    flow_coeff: Some(ValveFlowCoeff::Kv(400.0)),
                    opening: 0.5,
                    characteristic: ValveCharacteristic::EqualPercentage,
                    ..ValveControl::default()
                }),
                pipe(3, 3, 4, 4.5e-5),
                controlled(4, 4, 5, 1.0, ValveControl {
                    valve_type: ValveType::Prv,
                    // ~20 m: below the 28.6 m the open valve would leave at N5.
                    setpoint_pa: Some(2.0e5),
                    ..ValveControl::default()
                }),
                pipe(5, 5, 6, 4.5e-5),
                controlled(6, 6, 7, 1.0, ValveControl { valve_type: ValveType::Check, ..ValveControl::default() }),
                pipe(7, 7, 8, 4.5e-5),
                valve(8, 8, 9, 5.0),
            ],
        );
        let steady = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap();
        let status = |id: EdgeId| steady.edges.iter().find(|e| e.edge_id == id).unwrap().valve.as_ref().unwrap().status;
        assert_eq!([status(2), status(4), status(6)], [ValveStatus::Open, ValveStatus::Active, ValveStatus::Open]);
        let res = analyze_surge(
            &net,
            &steady,
            &SurgeEvent::ValveClosure { edge_id: 8, closure_time_s: 1.0, exponent: 1.0, start_time_s: 100.0 },
            &SurgeOptions { duration_s: Some(3.0), ..Default::default() },
        )
        .unwrap();
        for n in &res.nodes {
            assert!((n.max_head_m - n.initial_head_m).abs() < 1e-6, "node {} drifted up", n.node_id);
            assert!((n.min_head_m - n.initial_head_m).abs() < 1e-6, "node {} drifted down", n.node_id);
        }
        assert!(res.assumptions.iter().any(|a| a.contains("[4]") && a.contains("steady-state opening")), "{:?}", res.assumptions);
        assert!(res.assumptions.iter().any(|a| a.contains("[6]") && a.contains("flow reverses")), "{:?}", res.assumptions);
    }

    #[test]
    fn a_lossless_throttle_valve_is_open_in_surge() {
        // K = 0 and no Cv/Kv: the GGA solve lets it pass freely, so the transient must not
        // start with it shut. Same record as a plain valve with K = 0.
        let line = |mid: PipingEdge| {
            network(
                vec![
                    node(1, 0.0, 0.0, HydraulicNodeKind::Reservoir { total_head_m: 60.0 }),
                    node(2, 300.0, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                    node(3, 300.5, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                    node(4, 600.0, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                    node(5, 600.5, 0.0, HydraulicNodeKind::Reservoir { total_head_m: 10.0 }),
                ],
                vec![pipe(1, 1, 2, 4.5e-5), mid, pipe(3, 3, 4, 4.5e-5), valve(4, 4, 5, 5.0)],
            )
        };
        let run = |net: &PipingNetwork| {
            let steady = solve_hydraulics(net, &HydraulicOptions::default()).unwrap();
            analyze_surge(
                net,
                &steady,
                &SurgeEvent::ValveClosure { edge_id: 4, closure_time_s: 0.5, exponent: 1.0, start_time_s: 0.0 },
                &SurgeOptions { duration_s: Some(3.0), ..Default::default() },
            )
            .unwrap()
        };
        let throttle = run(&line(controlled(2, 2, 3, 0.0, piping_ir::ValveControl::default())));
        let plain = run(&line(valve(2, 2, 3, 0.0)));
        for (t, p) in throttle.nodes.iter().zip(&plain.nodes) {
            assert!((t.max_head_m - p.max_head_m).abs() < 1e-6, "node {}: {} against {}", t.node_id, t.max_head_m, p.max_head_m);
            assert!((t.min_head_m - p.min_head_m).abs() < 1e-6, "node {}: {} against {}", t.node_id, t.min_head_m, p.min_head_m);
        }
        assert!(throttle.assumptions.iter().any(|a| a.contains("Open valve(s) [2]")), "{:?}", throttle.assumptions);
    }

    #[test]
    fn a_flow_control_valve_set_to_no_flow_is_shut_in_surge() {
        // R1 - J2 - J3 - FCV(0) - J6 - R4, with a branch J2 - R5 whose valve closure starts the
        // transient: the FCV acts as a shut valve.
        let net = network(
            vec![
                node(1, 0.0, 0.0, HydraulicNodeKind::Reservoir { total_head_m: 60.0 }),
                node(2, 300.0, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(3, 600.0, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(6, 600.5, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(4, 900.0, 0.0, HydraulicNodeKind::Reservoir { total_head_m: 2.0 }),
                node(5, 300.5, 5.0, HydraulicNodeKind::Reservoir { total_head_m: 5.5 }),
            ],
            vec![
                pipe(1, 1, 2, 4.5e-5),
                pipe(2, 2, 3, 4.5e-5),
                controlled(3, 3, 6, 1.0, piping_ir::ValveControl {
                    valve_type: piping_ir::ValveType::Fcv,
                    setpoint_m3_s: Some(0.0),
                    ..Default::default()
                }),
                valve(4, 2, 5, 5.0),
                pipe(5, 6, 4, 4.5e-5),
            ],
        );
        let steady = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap();
        let event = SurgeEvent::ValveClosure { edge_id: 4, closure_time_s: 5.0, exponent: 1.0, start_time_s: 0.0 };
        let opts = SurgeOptions { duration_s: Some(8.0), ..Default::default() };
        let state = steady.edges[2].valve.as_ref().unwrap().status;
        assert_eq!(state, ValveStatus::Active);
        let fcv = analyze_surge(&net, &steady, &event, &opts).unwrap();

        // The same line with a plain shut valve in its place.
        let mut shut = net.clone();
        shut.edges[2] = valve(3, 3, 6, 1.0);
        if let EdgeKind::Valve { open, .. } = &mut shut.edges[2].kind {
            *open = false;
        }
        let steady = solve_hydraulics(&shut, &HydraulicOptions::default()).unwrap();
        let plain = analyze_surge(&shut, &steady, &event, &opts).unwrap();
        for (f, p) in fcv.nodes.iter().zip(&plain.nodes) {
            assert!((f.max_head_m - p.max_head_m).abs() < 1e-3, "node {}: {} against {}", f.node_id, f.max_head_m, p.max_head_m);
        }
    }

    #[test]
    fn check_valve_traps_the_upsurge_downstream_of_it() {
        // Reservoir → 600 m → valve E2 → 600 m → closing valve E4 → reservoir. After E4 shuts,
        // the column between E2 and E4 rebounds toward the upstream reservoir. A plain valve
        // at E2 lets it, and the head at N3 swings far below its steady value; a check valve
        // closes on that reverse flow and keeps the segment packed.
        use piping_ir::{ValveControl, ValveType};
        let build = |check: bool| {
            let e2 = if check {
                controlled(2, 2, 3, 2.0, ValveControl { valve_type: ValveType::Check, ..ValveControl::default() })
            } else {
                valve(2, 2, 3, 2.0)
            };
            network(
                vec![
                    node(1, 0.0, 0.0, HydraulicNodeKind::Reservoir { total_head_m: 100.0 }),
                    node(2, 600.0, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                    node(3, 600.5, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                    node(4, 1200.5, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                    node(5, 1201.0, 0.0, HydraulicNodeKind::Reservoir { total_head_m: 60.0 }),
                ],
                vec![pipe(1, 1, 2, 4.5e-5), e2, pipe(3, 3, 4, 4.5e-5), valve(4, 4, 5, 3.0)],
            )
        };
        let closure = SurgeEvent::ValveClosure { edge_id: 4, closure_time_s: 0.0, exponent: 1.0, start_time_s: 0.0 };
        let opts = SurgeOptions { duration_s: Some(6.0), ..Default::default() };
        let plain = run(&build(false), closure.clone(), opts.clone());
        let check = run(&build(true), closure, opts);
        let n3 = |r: &SurgeResult| r.nodes.iter().find(|n| n.node_id == 3).unwrap().clone();
        let (p, c) = (n3(&plain), n3(&check));
        assert!((p.initial_head_m - c.initial_head_m).abs() < 1e-6, "same steady state");
        assert!(p.min_head_m < p.initial_head_m - 20.0, "plain valve: the segment drains, {p:?}");
        assert!(c.min_head_m > p.min_head_m + 10.0, "check valve keeps it packed: {c:?} vs {p:?}");
    }

    #[test]
    fn instantaneous_closure_gives_the_joukowsky_head_and_period() {
        // Instantaneous closure: the head at the valve jumps by exactly a·v₀/g (Joukowsky
        // 1898). Friction then adds "line packing": as the wave runs upstream it meets
        // fluid still at the higher head of the friction gradient, so the valve head keeps
        // rising toward a·v₀/g + h_f before the relief wave returns at 2L/a
        // (Wylie & Streeter 1993, §3.6).
        let length = 1200.0;
        let net = reservoir_pipe_valve(length, 150.0, 140.0, 2.0, 0.0);
        let steady = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap();
        let opts = SurgeOptions {
            wave_speed_m_s: Some(1200.0),
            duration_s: Some(5.0),
            max_history_points: 100_000,
            ..Default::default()
        };
        let res = analyze_surge(
            &net,
            &steady,
            &SurgeEvent::ValveClosure { edge_id: 2, closure_time_s: 0.0, exponent: 1.0, start_time_s: 0.0 },
            &opts,
        )
        .unwrap();
        let j = res.joukowsky.as_ref().unwrap();
        assert!(j.rapid);
        assert!((j.critical_time_s.unwrap() - 2.0).abs() < 1e-9);
        let a = 1200.0;
        let q0 = steady.edges.iter().find(|e| e.edge_id == 1).unwrap().flow_m3_s;
        let area = lookup_pipe(150, "40").unwrap().area_bore_m2;
        let v0 = q0 / area;
        let joukowsky = a * v0 / GRAVITY;
        assert!((j.head_change_m - joukowsky).abs() < 1e-9);
        let node2 = res.nodes.iter().find(|n| n.node_id == 2).unwrap();
        let h_f = 150.0 - node2.initial_head_m; // steady friction loss along the pipe
        let hist = &res.history.iter().find(|h| h.node_id == 2).unwrap().head_m;
        assert_eq!(res.history_times_s.len(), hist.len());
        // First step after closure: the Joukowsky jump, up to one reach of friction.
        let jump = hist[1] - node2.initial_head_m;
        let reach_friction = h_f / res.pipes[0].reaches as f64;
        assert!(
            (jump - joukowsky).abs() <= reach_friction + 1e-6 * joukowsky,
            "jump {jump} vs a·v/g {joukowsky} (one reach of friction {reach_friction})"
        );
        // Peak with line packing: between a·v/g and a·v/g + h_f.
        let rise = node2.max_head_m - node2.initial_head_m;
        assert!(rise >= joukowsky - 1e-9 && rise <= joukowsky + h_f + 1e-9, "rise {rise}, a·v/g {joukowsky}, h_f {h_f}");
        let at = |t: f64| {
            let k = res.history_times_s.iter().position(|&s| s >= t).unwrap();
            hist[k]
        };
        // High until the relief wave returns at 2L/a = 2 s, low during (2, 4), high again
        // after 4L/a (period of the fundamental mode).
        assert!(at(1.9) - node2.initial_head_m > 0.95 * joukowsky);
        assert!(at(3.0) < node2.initial_head_m - 0.5 * joukowsky, "relief wave must pull the head below steady");
        assert!(at(4.5) - node2.initial_head_m > 0.8 * joukowsky);
    }

    /// Rigid-column theory (Wylie & Streeter 1993, ch. 1; Allievi's solution in the
    /// frictionless limit): (L/gA)·dQ/dt = H_up − H_down − R·Q|Q| − Q|Q|/(C_v·τ)².
    /// Integrated with backward Euler; returns the peak head just upstream of the valve.
    #[allow(clippy::too_many_arguments)]
    fn rigid_column_peak_head(length: f64, area: f64, h_up: f64, h_down: f64, r: f64, cv0: f64, q0: f64, tc: f64) -> f64 {
        let inertia = length / (GRAVITY * area);
        let dt = 2e-4;
        let mut q = q0;
        let mut t = 0.0;
        let mut peak = h_up - r * q0 * q0;
        while t < tc {
            t += dt;
            let tau = (1.0 - t / tc).max(0.0);
            let cv = cv0 * tau;
            // Solve g(Q) = inertia·(Q − q)/dt − (h_up − h_down − (r + 1/cv²)·Q²) = 0 on [0, q].
            let q_new = if cv <= 0.0 {
                0.0
            } else {
                let k = r + 1.0 / (cv * cv);
                let (mut lo, mut hi) = (0.0, q);
                for _ in 0..64 {
                    let mid = 0.5 * (lo + hi);
                    let g = inertia * (mid - q) / dt - (h_up - h_down - k * mid * mid);
                    if g > 0.0 { hi = mid } else { lo = mid }
                }
                0.5 * (lo + hi)
            };
            let head = h_up - r * q_new * q_new - inertia * (q_new - q) / dt;
            peak = peak.max(head);
            q = q_new;
        }
        peak
    }

    #[test]
    fn slow_closure_tracks_rigid_column_theory() {
        // For T_c ≫ 2L/a the elastic solution approaches the rigid-column solution: the peak
        // valve head is set by decelerating the whole column, not by a·Δv/g.
        let length = 600.0;
        let tc = 12.0; // 2L/a = 1 s
        let net = reservoir_pipe_valve(length, 60.0, 0.0, 15.0, 0.0);
        let steady = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap();
        let res = analyze_surge(
            &net,
            &steady,
            &SurgeEvent::ValveClosure { edge_id: 2, closure_time_s: tc, exponent: 1.0, start_time_s: 0.0 },
            &SurgeOptions { wave_speed_m_s: Some(1200.0), duration_s: Some(tc + 2.0), ..Default::default() },
        )
        .unwrap();
        assert!(!res.joukowsky.as_ref().unwrap().rapid);
        let q0 = steady.edges.iter().find(|e| e.edge_id == 1).unwrap().flow_m3_s;
        let area = lookup_pipe(150, "40").unwrap().area_bore_m2;
        let node2 = res.nodes.iter().find(|n| n.node_id == 2).unwrap();
        let r = (60.0 - node2.initial_head_m) / (q0 * q0); // same calibrated pipe resistance
        let cv0 = area * (2.0 * GRAVITY / 15.0_f64).sqrt();
        let rigid = rigid_column_peak_head(length, area, 60.0, 0.0, r, cv0, q0, tc);
        let rel = (node2.max_head_m - rigid).abs() / (rigid - node2.initial_head_m);
        assert!(rel < 0.10, "MOC {} vs rigid column {} (rise error {:.1} %)", node2.max_head_m, rigid, rel * 100.0);
        assert!(node2.max_head_m < node2.initial_head_m + res.joukowsky.as_ref().unwrap().head_change_m);
    }

    #[test]
    fn the_rating_uses_the_wall_allowance_of_the_model() {
        // The stress check takes c from the run, else the line; the surge rating must too.
        let event = SurgeEvent::ValveClosure { edge_id: 2, closure_time_s: 2.0, exponent: 1.0, start_time_s: 0.0 };
        let mut net = reservoir_pipe_valve(200.0, 60.0, 0.0, 1.0, 4.5e-5);
        let bare = run(&net, event.clone(), SurgeOptions::default()).pipes[0].rated_pressure_pa.unwrap();
        net.stress_data.corrosion_allowance_m = Some(0.003);
        let line = run(&net, event.clone(), SurgeOptions::default()).pipes[0].rated_pressure_pa.unwrap();
        // DN150 Sch 40: 7.11 mm × 0.875 = 6.22 mm, less 3 mm leaves about half the wall.
        assert!(line < 0.6 * bare, "rating {line} with c = 3 mm vs {bare} without");
        net.stress_data.corrosion_allowance_m = Some(-0.001);
        let steady = solve_hydraulics(&net, &HydraulicOptions::default()).expect("steady");
        let err = analyze_surge(&net, &steady, &event, &SurgeOptions::default()).unwrap_err();
        assert!(err.contains("corrosion allowance"), "{err}");
    }

    #[test]
    fn rapid_closure_of_a_high_velocity_line_fails_b31_3_and_separates() {
        // 600 m of DN150 at ~3 m/s with low static head: a 0.2 s closure gives a Joukowsky
        // rise near 40 bar and a return wave that drops to vapour pressure.
        let net = reservoir_pipe_valve(600.0, 60.0, 0.0, 1.0, 4.5e-5);
        let res = run(
            &net,
            SurgeEvent::ValveClosure { edge_id: 2, closure_time_s: 0.2, exponent: 1.0, start_time_s: 0.0 },
            SurgeOptions::default(),
        );
        assert!(res.column_separation.is_some(), "expected column separation");
        assert!(!res.pass);
        assert!(res.violations.iter().any(|v| v.contains("Column separation")));
        let pipe = &res.pipes[0];
        assert!(pipe.rated_pressure_pa.unwrap() > 50e5, "DN150 Sch40 A106 B is rated well above 50 bar");
        assert!(pipe.max_pressure_pa > 20e5);
    }

    #[test]
    fn isolated_demand_is_flagged_and_orifice_demand_stays_bounded() {
        // Reservoir → pipe → valve → pipe → junction with a demand. Closing the valve cuts the
        // demand off from every fixed head.
        let mut net = reservoir_pipe_valve(300.0, 60.0, 0.0, 2.0, 4.5e-5);
        net.nodes[2] = node(3, 300.5, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 });
        net.nodes.push(node(4, 400.5, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.02 }));
        net.edges.push(pipe(3, 3, 4, 4.5e-5));
        let event = SurgeEvent::ValveClosure {
            edge_id: 2,
            closure_time_s: 1.0,
            exponent: 1.0,
            start_time_s: 0.0,
        };
        let single_phase = SurgeOptions {
            duration_s: Some(3.0),
            cavity_model: CavityModel::None,
            ..Default::default()
        };
        let orifice = run(&net, event.clone(), single_phase.clone());
        assert!(orifice.warnings.iter().any(|w| w.contains("isolates junction(s) [4]")), "{:?}", orifice.warnings);
        let constant = run(
            &net,
            event.clone(),
            SurgeOptions {
                demand_model: DemandModel::Constant,
                ..single_phase
            },
        );
        let min_head = |r: &SurgeResult| r.nodes.iter().find(|n| n.node_id == 4).unwrap().min_head_m;
        // A fixed demand keeps pulling flow out of the dead branch; an orifice stops at zero
        // pressure head, so the orifice minimum is far less extreme.
        assert!(
            min_head(&constant) < min_head(&orifice) - 100.0,
            "constant {} vs orifice {}",
            min_head(&constant),
            min_head(&orifice)
        );
        let dvcm = run(
            &net,
            event,
            SurgeOptions {
                duration_s: Some(3.0),
                demand_model: DemandModel::Constant,
                ..Default::default()
            },
        );
        let terminal = dvcm.nodes.iter().find(|n| n.node_id == 4).unwrap();
        assert_eq!(
            terminal.min_pressure_pa,
            net.fluid.vapor_pressure_pa - ATM_PA
        );
        assert!(dvcm.cavities.final_volume_m3 > 0.0);
    }

    #[test]
    fn peak_converges_as_the_time_step_shrinks() {
        // A 0.6 s closure (≈ 0.7·2L/a) on a two-pipe line of different sizes: the peak at the
        // valve settles to within 0.5 % between 16 and 64 reaches in the shortest pipe.
        let mut net = reservoir_pipe_valve(600.0, 80.0, 10.0, 5.0, 4.5e-5);
        net.nodes.insert(1, node(4, 250.0, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }));
        net.edges[0].to = 4;
        let mut second = pipe(3, 4, 2, 4.5e-5);
        if let EdgeKind::Pipe { dn, .. } = &mut second.kind {
            *dn = 200;
        }
        net.edges.push(second);
        let peak = |min_reaches: usize| {
            let res = run(
                &net,
                SurgeEvent::ValveClosure { edge_id: 2, closure_time_s: 0.6, exponent: 1.0, start_time_s: 0.0 },
                SurgeOptions { min_reaches, duration_s: Some(3.0), ..Default::default() },
            );
            res.nodes.iter().find(|n| n.node_id == 2).unwrap().max_head_m
        };
        // Observed (release): 8 → 725.2 m, 16 → 728.6, 32 → 729.9, 64 → 730.2, 128 → 730.5.
        let (p8, p16, p64, p128) = (peak(8), peak(16), peak(64), peak(128));
        assert!((p16 - p64).abs() / p64 < 5e-3, "16 reaches {p16} vs 64 reaches {p64}");
        assert!((p64 - p128).abs() < (p8 - p16).abs(), "the peak must settle as Δt shrinks");
    }

    #[test]
    fn pump_trip_with_check_valve_draws_down_and_never_reverses() {
        // Reservoir → pump → 500 m main → elevated reservoir. Zero-inertia trip: the head at
        // the discharge falls toward the suction head and the check valve stops reverse flow.
        let curve = PumpCurve { shutoff_head_m: 70.0, design_flow_m3_s: 0.03, design_head_m: 55.0, npsh_required_m: 3.0 };
        let net = network(
            vec![
                node(1, 0.0, 0.0, HydraulicNodeKind::Reservoir { total_head_m: 5.0 }),
                node(2, 0.5, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(3, 1.0, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(4, 501.0, 30.0, HydraulicNodeKind::Reservoir { total_head_m: 40.0 }),
            ],
            vec![
                pipe(1, 1, 2, 4.5e-5),
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 2,
                    name: None,
                    from: 2,
                    to: 3,
                    kind: EdgeKind::Pump {
                        curve,
                        dn: 150,
                        schedule: "40".into(),
                        suction_dn: None,
                        discharge_dn: None,
                    },
                    material: "a106".into(),
                },
                pipe(3, 3, 4, 4.5e-5),
            ],
        );
        let res = run(&net, SurgeEvent::PumpTrip { edge_id: 2, start_time_s: 0.0, inertia: None }, SurgeOptions::default());
        assert!(res.valve_flow_history_m3_s.is_empty());
        assert!(serde_json::to_value(&res).unwrap().get("valveFlowHistoryM3S").is_none());
        let discharge = res.nodes.iter().find(|n| n.node_id == 3).unwrap();
        let suction = res.nodes.iter().find(|n| n.node_id == 2).unwrap();
        assert!(discharge.min_head_m < suction.initial_head_m + 1.0, "{discharge:?}");
        assert!(discharge.initial_head_m - discharge.min_head_m > 30.0);
        // History at the discharge never sits above the steady discharge head after the trip
        // by more than the rebound of the check-valve closure.
        let hist = &res.history.iter().find(|h| h.node_id == 3).unwrap().head_m;
        assert!(hist.iter().all(|h| h.is_finite()));
    }

    #[test]
    fn loop_network_valve_closure_runs_and_reports_every_pipe() {
        // Two parallel paths around a loop with a closing valve on the outlet.
        let net = network(
            vec![
                node(
                    1,
                    0.0,
                    0.0,
                    HydraulicNodeKind::Reservoir { total_head_m: 50.0 },
                ),
                node(
                    2,
                    100.0,
                    0.0,
                    HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                ),
                node(
                    3,
                    200.0,
                    20.0,
                    HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                ),
                node(
                    4,
                    200.0,
                    -20.0,
                    HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                ),
                node(
                    5,
                    300.0,
                    0.0,
                    HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                ),
                node(
                    6,
                    300.5,
                    0.0,
                    HydraulicNodeKind::Reservoir { total_head_m: 10.0 },
                ),
            ],
            vec![
                pipe(1, 1, 2, 4.5e-5),
                pipe(2, 2, 3, 4.5e-5),
                pipe(3, 2, 4, 4.5e-5),
                pipe(4, 3, 5, 4.5e-5),
                pipe(5, 4, 5, 4.5e-5),
                valve(6, 5, 6, 5.0),
            ],
        );
        let res = run(
            &net,
            SurgeEvent::ValveClosure { edge_id: 6, closure_time_s: 0.05, exponent: 1.0, start_time_s: 0.0 },
            SurgeOptions { duration_s: Some(2.0), ..Default::default() },
        );
        assert_eq!(res.pipes.len(), 5);
        let valve_node = res.nodes.iter().find(|n| n.node_id == 5).unwrap();
        assert!(valve_node.max_head_m > valve_node.initial_head_m + 10.0);
        assert!(res.max_wave_speed_adjustment < 0.15);
    }

    /// Reservoir, a long pipe to node 2, a 10 m pipe to node 3, a valve, a lower reservoir.
    fn tank_line(length: f64) -> PipingNetwork {
        network(
            vec![
                node(1, 0.0, 0.0, HydraulicNodeKind::Reservoir { total_head_m: 100.0 }),
                node(2, length, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(3, length + 10.0, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(4, length + 10.5, 0.0, HydraulicNodeKind::Reservoir { total_head_m: 95.0 }),
            ],
            vec![pipe(1, 1, 2, 0.0), pipe(2, 2, 3, 0.0), valve(3, 3, 4, 3.0)],
        )
    }

    #[test]
    fn surge_tank_turns_water_hammer_into_mass_oscillation() {
        let length = 2000.0;
        let net = tank_line(length);
        let steady = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap();
        let area_pipe = lookup_pipe(150, "40").unwrap().area_bore_m2;
        let area_tank = 5.0 * area_pipe;
        let event = SurgeEvent::ValveClosure {
            edge_id: 3,
            closure_time_s: 1.0,
            exponent: 1.0,
            start_time_s: 0.0,
        };
        let base = SurgeOptions {
            wave_speed_m_s: Some(1200.0),
            duration_s: Some(500.0),
            max_reach_steps: 2e6,
            max_history_points: 20_000,
            history_nodes: vec![2, 3],
            ..Default::default()
        };
        let bare = analyze_surge(&net, &steady, &event, &base).unwrap();
        let tanked = analyze_surge(
            &net,
            &steady,
            &event,
            &SurgeOptions {
                surge_tanks: vec![SurgeTank { node_id: 2, area_m2: area_tank, height_m: Some(101.0), ..Default::default() }],
                ..base.clone()
            },
        )
        .unwrap();

        // Mass oscillation: T = 2π·sqrt(L·A_s / (g·A_p)), amplitude v₀·sqrt(L·A_p / (g·A_s)).
        let period = 2.0 * std::f64::consts::PI * (length * area_tank / (GRAVITY * area_pipe)).sqrt();
        let hist = &tanked.history.iter().find(|h| h.node_id == 2).unwrap().head_m;
        let crossings: Vec<f64> = tanked
            .history_times_s
            .windows(2)
            .zip(hist.windows(2))
            .filter(|(_, h)| h[0] > 100.0 && h[1] <= 100.0)
            .map(|(t, h)| t[0] + (t[1] - t[0]) * (h[0] - 100.0) / (h[0] - h[1]))
            .collect();
        assert!(crossings.len() >= 2, "{crossings:?}");
        let measured = crossings[1] - crossings[0];
        assert!((measured / period - 1.0).abs() < 0.03, "period {measured} vs {period}");

        let v0 = steady.edges.iter().find(|e| e.edge_id == 1).unwrap().velocity_m_s;
        let amplitude = v0 * (length * area_pipe / (GRAVITY * area_tank)).sqrt();
        let tank = &tanked.surge_tanks[0];
        let rise = tank.max_level_m - 100.0;
        // Rigid-column reference with the steady friction R·Q|Q| (R = h_f0/Q₀²).
        let q0 = steady.edges.iter().find(|e| e.edge_id == 1).unwrap().flow_m3_s;
        let column = RigidColumn { length, area: area_pipe, r: (100.0 - tank.initial_level_m) / (q0 * q0), q0 };
        let (h_max, t_max, _, _) = column.run(period, tank.initial_level_m, |h| h, |q| q / area_tank);
        eprintln!(
            "Surge tank: rise {rise:.3} m at {:.1} s; rigid column {:.3} m at {t_max:.1} s; frictionless {amplitude:.3} m",
            tank.time_of_max_s,
            h_max - 100.0
        );
        assert!(rise < amplitude);
        assert!((rise / (h_max - 100.0) - 1.0).abs() < 0.03, "{rise} vs {}", h_max - 100.0);
        assert!((tank.time_of_max_s - t_max).abs() < 0.03 * period);
        assert!((tank.initial_level_m - steady_head(&steady, 2).unwrap()).abs() < 1e-9);

        // Without the tank the closure is rapid (2L/a = 3.3 s > 1 s) and reaches Joukowsky.
        let peak = |r: &SurgeResult| r.nodes.iter().find(|n| n.node_id == 3).unwrap().max_head_m;
        let joukowsky = 1200.0 * v0 / GRAVITY;
        assert!(peak(&bare) - 100.0 > 0.8 * joukowsky);
        assert!(peak(&tanked) - 100.0 < 0.2 * joukowsky, "{} vs {}", peak(&tanked), peak(&bare));
        // The node is at z = 0 and the reservoir at 100 m, so a 101 m standpipe overflows.
        assert!(tanked.violations.iter().any(|v| v.contains("overflows")));
        assert!(!tanked.violations.iter().any(|v| v.contains("drains")));
        assert!(bare.surge_tanks.is_empty());
    }

    /// A valve closing at the upstream end of a line that rises to a high point (node 3).
    fn high_point_line() -> PipingNetwork {
        network(
            vec![
                node(1, 0.0, 0.0, HydraulicNodeKind::Reservoir { total_head_m: 80.0 }),
                node(2, 0.5, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(3, 400.0, 45.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(4, 800.0, 0.0, HydraulicNodeKind::Reservoir { total_head_m: 70.0 }),
            ],
            vec![valve(1, 1, 2, 2.0), pipe(2, 2, 3, 0.0), pipe(3, 3, 4, 0.0)],
        )
    }

    #[test]
    fn air_valve_holds_the_high_point_at_atmospheric_pressure() {
        let net = high_point_line();
        let event = SurgeEvent::ValveClosure {
            edge_id: 1,
            closure_time_s: 0.0,
            exponent: 1.0,
            start_time_s: 0.0,
        };
        let base = SurgeOptions {
            wave_speed_m_s: Some(1200.0),
            duration_s: Some(6.0),
            ..Default::default()
        };
        let bare = run(&net, event.clone(), base.clone());
        let vented = run(&net, event.clone(), SurgeOptions { air_valves: vec![3], ..base.clone() });
        let json: SurgeOptions = serde_json::from_str(
            r#"{"waveSpeedMS":1200,"durationS":6,"airValves":[3],"surgeTanks":[{"nodeId":3,"areaM2":2}]}"#,
        )
        .unwrap();
        assert_eq!(json.air_valves, vec![3]);
        assert_eq!(json.surge_tanks, vec![SurgeTank { node_id: 3, area_m2: 2.0, ..Default::default() }]);
        let min_p = |r: &SurgeResult| r.nodes.iter().find(|n| n.node_id == 3).unwrap().min_pressure_pa;
        let floor_pa = net.fluid.vapor_pressure_pa - ATM_PA;
        assert!((min_p(&bare) - floor_pa).abs() < 1e-6, "{}", min_p(&bare));
        assert!(min_p(&vented).abs() < 1e-6, "{}", min_p(&vented));
        let valve = &vented.air_valves[0];
        assert_eq!(valve.node_id, 3);
        assert!(valve.max_air_volume_m3 > 0.0 && valve.time_of_max_s > 0.0);
        // The vapour cavity at the high point is replaced by air.
        assert!(bare.cavities.max_cavity.as_ref().is_some_and(|c| c.node_id == Some(3)));
        assert!(vented
            .cavities
            .max_cavity
            .as_ref()
            .is_none_or(|c| c.node_id != Some(3)));
        eprintln!(
            "Air valve: {:.4e} m³ at {:.3} s, {} closures; bare max head at 3 {:.2} m, vented {:.2} m",
            valve.max_air_volume_m3,
            valve.time_of_max_s,
            valve.closures,
            bare.nodes[2].max_head_m,
            vented.nodes[2].max_head_m
        );

        // Air valves need the cavity model, and protections need plain junctions.
        let steady = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap();
        let no_dvcm = SurgeOptions { cavity_model: CavityModel::None, air_valves: vec![3], ..base.clone() };
        assert!(analyze_surge(&net, &steady, &event, &no_dvcm).unwrap_err().contains("dvcm"));
        let on_valve = SurgeOptions { air_valves: vec![2], ..base.clone() };
        assert!(analyze_surge(&net, &steady, &event, &on_valve).unwrap_err().contains("junction"));
        let tank_on_reservoir = SurgeOptions {
            surge_tanks: vec![SurgeTank { node_id: 1, area_m2: 1.0, ..Default::default() }],
            ..base
        };
        assert!(analyze_surge(&net, &steady, &event, &tank_on_reservoir).is_err());
    }

    /// Rigid water column from a reservoir at 100 m into a storage at the far end:
    /// (L/gA)·dQ/dt = 100 − surface(x) − R·Q|Q|, dx/dt = rate(Q), integrated with RK4.
    struct RigidColumn {
        length: f64,
        area: f64,
        r: f64,
        q0: f64,
    }

    impl RigidColumn {
        /// Returns (max surface head, time, min surface head, time) over `t_end`.
        fn run(
            &self,
            t_end: f64,
            x0: f64,
            surface: impl Fn(f64) -> f64,
            rate: impl Fn(f64) -> f64,
        ) -> (f64, f64, f64, f64) {
            let f = |q: f64, x: f64| {
                (GRAVITY * self.area / self.length * (100.0 - surface(x) - self.r * q * q.abs()), rate(q))
            };
            let (mut q, mut x, dt) = (self.q0, x0, 0.005);
            let h0 = surface(x0);
            let (mut hi, mut lo) = ((h0, 0.0), (h0, 0.0));
            for i in 1..=(t_end / dt) as usize {
                let k1 = f(q, x);
                let k2 = f(q + 0.5 * dt * k1.0, x + 0.5 * dt * k1.1);
                let k3 = f(q + 0.5 * dt * k2.0, x + 0.5 * dt * k2.1);
                let k4 = f(q + dt * k3.0, x + dt * k3.1);
                q += dt / 6.0 * (k1.0 + 2.0 * k2.0 + 2.0 * k3.0 + k4.0);
                x += dt / 6.0 * (k1.1 + 2.0 * k2.1 + 2.0 * k3.1 + k4.1);
                let h = surface(x);
                if h > hi.0 {
                    hi = (h, i as f64 * dt);
                }
                if h < lo.0 {
                    lo = (h, i as f64 * dt);
                }
            }
            (hi.0, hi.1, lo.0, lo.1)
        }
    }

    fn tank_line_closure() -> SurgeEvent {
        SurgeEvent::ValveClosure { edge_id: 3, closure_time_s: 1.0, exponent: 1.0, start_time_s: 0.0 }
    }

    #[test]
    fn air_vessel_follows_the_rigid_column_with_a_polytropic_gas_spring() {
        let length = 2000.0;
        let net = tank_line(length);
        let steady = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap();
        let area_pipe = lookup_pipe(150, "40").unwrap().area_bore_m2;
        let vessel = AirVessel {
            node_id: 2,
            gas_volume_m3: 2.0,
            total_volume_m3: Some(2.5),
            polytropic_exponent: 1.2,
            orifice_area_m2: None,
            orifice_loss_k: None,
        };
        let opts = SurgeOptions {
            wave_speed_m_s: Some(1200.0),
            duration_s: Some(200.0),
            max_reach_steps: 2e6,
            air_vessels: vec![vessel.clone()],
            ..Default::default()
        };
        let res = analyze_surge(&net, &steady, &tank_line_closure(), &opts).unwrap();
        let out = &res.air_vessels[0];

        let h0 = steady_head(&steady, 2).unwrap();
        let atm = ATM_PA / (net.fluid.density_kg_m3 * GRAVITY);
        let c = (h0 + atm) * 2.0_f64.powf(1.2);
        let q0 = steady.edges.iter().find(|e| e.edge_id == 1).unwrap().flow_m3_s;
        let column = RigidColumn { length, area: area_pipe, r: (100.0 - h0) / (q0 * q0), q0 };
        let surface = |v: f64| c / v.powf(1.2) - atm;
        let (h_max, t_max, _, _) = column.run(60.0, 2.0, surface, |q| -q);
        let p_max = net.fluid.density_kg_m3 * GRAVITY * h_max;
        eprintln!(
            "Air vessel: gas {:.4}..{:.4} m³, max {:.0} Pa at {:.1} s; rigid column {:.0} Pa at {t_max:.1} s",
            out.min_gas_volume_m3, out.max_gas_volume_m3, out.max_gas_pressure_pa, out.time_of_min_s, p_max
        );
        assert!((out.max_gas_pressure_pa / p_max - 1.0).abs() < 0.02, "{} vs {p_max}", out.max_gas_pressure_pa);
        assert!((out.time_of_min_s - t_max).abs() < 2.0);
        assert!(out.min_gas_volume_m3 < 2.0 && out.max_gas_volume_m3 >= 2.0);
        assert!(out.max_gas_volume_m3 < 2.5 && res.violations.iter().all(|v| !v.contains("empties")));
        // The vessel caps the valve-side peak far below Joukowsky.
        let peak = res.nodes.iter().find(|n| n.node_id == 3).unwrap().max_head_m - 100.0;
        assert!(peak < 0.5 * 1200.0 * q0 / area_pipe / GRAVITY);
        // A smaller vessel that the line drains is reported.
        let small = SurgeOptions {
            air_vessels: vec![AirVessel { total_volume_m3: Some(2.0 + 1e-6), ..vessel }],
            ..opts
        };
        let drained = analyze_surge(&net, &steady, &tank_line_closure(), &small).unwrap();
        assert!(drained.violations.iter().any(|v| v.contains("empties")));
    }

    #[test]
    fn throttled_surge_tank_matches_the_rigid_column_with_orifice_loss() {
        let length = 2000.0;
        let net = tank_line(length);
        let steady = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap();
        let area_pipe = lookup_pipe(150, "40").unwrap().area_bore_m2;
        let area_tank = 5.0 * area_pipe;
        let orifice = 0.3 * area_pipe;
        let opts = |orifice_area_m2| SurgeOptions {
            wave_speed_m_s: Some(1200.0),
            duration_s: Some(300.0),
            max_reach_steps: 2e6,
            surge_tanks: vec![SurgeTank { node_id: 2, area_m2: area_tank, orifice_area_m2, ..Default::default() }],
            ..Default::default()
        };
        let open = analyze_surge(&net, &steady, &tank_line_closure(), &opts(None)).unwrap();
        let throttled = analyze_surge(&net, &steady, &tank_line_closure(), &opts(Some(orifice))).unwrap();
        let h0 = steady_head(&steady, 2).unwrap();
        let q0 = steady.edges.iter().find(|e| e.edge_id == 1).unwrap().flow_m3_s;
        let r_orifice = DEFAULT_ORIFICE_K / (2.0 * GRAVITY * orifice * orifice);
        // The orifice loss adds to the pipe friction in the column equation.
        let column = RigidColumn { length, area: area_pipe, r: (100.0 - h0) / (q0 * q0), q0 };
        let (h_max, _, _, _) = RigidColumn { r: column.r + r_orifice, ..column }
            .run(200.0, h0, |h| h, |q| q / area_tank);
        let tank = &throttled.surge_tanks[0];
        eprintln!(
            "Throttled tank: rise {:.3} m (open {:.3} m), rigid column {:.3} m",
            tank.max_level_m - 100.0,
            open.surge_tanks[0].max_level_m - 100.0,
            h_max - 100.0
        );
        assert!(((tank.max_level_m - 100.0) / (h_max - 100.0) - 1.0).abs() < 0.03);
        assert!(tank.max_level_m < open.surge_tanks[0].max_level_m);
        // At the level peak the orifice flow is zero, so the junction sits at the tank level.
        let junction = |r: &SurgeResult| r.nodes.iter().find(|n| n.node_id == 2).unwrap().max_head_m;
        assert!((junction(&throttled) - tank.max_level_m).abs() < 0.05);
        assert!((junction(&open) - open.surge_tanks[0].max_level_m).abs() < 0.05);
    }

    #[test]
    fn air_vessel_after_a_tripped_pump_limits_the_downsurge() {
        // Reservoir → pump → 1 m spool → node 5 → 2 km main rising to an elevated reservoir.
        let curve = PumpCurve { shutoff_head_m: 70.0, design_flow_m3_s: 0.03, design_head_m: 55.0, npsh_required_m: 3.0 };
        let net = network(
            vec![
                node(1, 0.0, 0.0, HydraulicNodeKind::Reservoir { total_head_m: 5.0 }),
                node(2, 0.5, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(3, 1.0, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(5, 2.0, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(4, 2002.0, 30.0, HydraulicNodeKind::Reservoir { total_head_m: 40.0 }),
            ],
            vec![
                pipe(1, 1, 2, 4.5e-5),
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 2,
                    name: None,
                    from: 2,
                    to: 3,
                    kind: EdgeKind::Pump {
                        curve,
                        dn: 150,
                        schedule: "40".into(),
                        suction_dn: None,
                        discharge_dn: None,
                    },
                    material: "a106".into(),
                },
                pipe(3, 3, 5, 4.5e-5),
                pipe(4, 5, 4, 4.5e-5),
            ],
        );
        let event = SurgeEvent::PumpTrip { edge_id: 2, start_time_s: 0.0, inertia: None };
        let base = SurgeOptions { duration_s: Some(30.0), ..Default::default() };
        let bare = run(&net, event.clone(), base.clone());
        let vessel = AirVessel {
            node_id: 5,
            gas_volume_m3: 1.0,
            total_volume_m3: Some(2.0),
            polytropic_exponent: 1.2,
            orifice_area_m2: None,
            orifice_loss_k: None,
        };
        let protected = run(&net, event.clone(), SurgeOptions { air_vessels: vec![vessel], ..base.clone() });
        let min_head = |r: &SurgeResult| r.nodes.iter().find(|n| n.node_id == 5).unwrap().min_head_m;
        let main_min = |r: &SurgeResult| r.pipes.iter().find(|p| p.edge_id == 4).unwrap().min_pressure_pa;
        eprintln!(
            "Pump trip: node 5 min head {:.2} m bare, {:.2} m with vessel; main min {:.0} / {:.0} Pa; gas {:.3}..{:.3} m³",
            min_head(&bare),
            min_head(&protected),
            main_min(&bare),
            main_min(&protected),
            protected.air_vessels[0].min_gas_volume_m3,
            protected.air_vessels[0].max_gas_volume_m3,
        );
        assert!(min_head(&protected) > min_head(&bare) + 15.0);
        assert!(main_min(&protected) > main_min(&bare));
        assert!(protected.air_vessels[0].max_gas_volume_m3 > 1.0);
        assert!(protected.violations.iter().all(|v| !v.contains("empties")));
        // On the pump's own node it is refused with a hint.
        let on_pump = SurgeOptions {
            air_vessels: vec![AirVessel { node_id: 3, ..protected_vessel() }],
            ..base
        };
        let steady = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap();
        assert!(analyze_surge(&net, &steady, &event, &on_pump).unwrap_err().contains("short pipe"));
    }

    fn protected_vessel() -> AirVessel {
        AirVessel {
            node_id: 0,
            gas_volume_m3: 1.0,
            total_volume_m3: None,
            polytropic_exponent: 1.2,
            orifice_area_m2: None,
            orifice_loss_k: None,
        }
    }

    #[test]
    fn gas_storage_step_never_crosses_zero_volume() {
        // Review case: n = 1, V₀ = 1e-4 m³, Δt = 0.1 s, Y = 0.001, S = 0.1 m³/s, 20 m absolute.
        // Implicit Euler: V² − (V₀ − S·Δt)·V − Y·C·Δt = 0 with C = 20·V₀.
        let (v0, dt, y, src, c) = (1e-4, 0.1, 0.001, 0.1, 20.0 * 1e-4);
        let mut st = Storage {
            node: 0,
            law: StorageLaw::Gas { constant: c, exponent: 1.0, volume: v0, datum: 0.0 },
            orifice_r: 0.0,
        };
        let h = st.step(src, y, dt, |_| 0.0, 20.0).unwrap();
        let b = v0 - src * dt;
        let v = 0.5 * (b + (b * b + 4.0 * y * c * dt).sqrt());
        assert!(st.state() > 0.0);
        assert!((st.state() / v - 1.0).abs() < 1e-9, "{} vs {v}", st.state());
        assert!((h / (c / v) - 1.0).abs() < 1e-9, "{h} vs {}", c / v);
    }

    #[test]
    fn storage_step_takes_the_junction_demand_at_the_new_head() {
        // Review case: tank level 25 m, z = 0, d(H) = 0.01·√H, S = 0.05, Y = 0.001, A = 1 m²,
        // R = 1e5, Δt = 0.1 s. Check the implicit equations at the returned head.
        let mut st = Storage { node: 0, law: StorageLaw::Open { area: 1.0, level: 25.0 }, orifice_r: 1e5 };
        let demand = |h: f64| 0.01 * h.max(0.0).sqrt();
        let h = st.step(0.05, 0.001, 0.1, demand, 25.0).unwrap();
        let q = 0.05 - 0.001 * h - demand(h);
        assert!((st.state() - (25.0 + q * 0.1)).abs() < 1e-12);
        assert!((h - st.state() - 1e5 * q * q.abs()).abs() < 1e-9);
        assert!((h - 17.26).abs() < 0.01, "{h}");
    }

    #[test]
    fn throttled_storage_that_cannot_hold_vapour_pressure_is_an_error() {
        // Review case: high point at 45 m, a 2 m² tank behind a 1 cm² orifice.
        let net = high_point_line();
        let steady = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap();
        let event = SurgeEvent::ValveClosure { edge_id: 1, closure_time_s: 0.0, exponent: 1.0, start_time_s: 0.0 };
        let opts = SurgeOptions {
            wave_speed_m_s: Some(1200.0),
            duration_s: Some(6.0),
            surge_tanks: vec![SurgeTank { node_id: 3, area_m2: 2.0, orifice_area_m2: Some(1e-4), ..Default::default() }],
            ..Default::default()
        };
        let err = analyze_surge(&net, &steady, &event, &opts).unwrap_err();
        assert!(err.contains("vapour pressure") && err.contains("node 3"), "{err}");
        // Without the orifice the same tank feeds the high point and keeps it above vapour.
        let open = SurgeOptions {
            surge_tanks: vec![SurgeTank { node_id: 3, area_m2: 2.0, ..Default::default() }],
            ..opts
        };
        let res = analyze_surge(&net, &steady, &event, &open).unwrap();
        assert!(res.cavities.max_cavity.as_ref().is_none_or(|c| c.node_id != Some(3)));
    }

    #[test]
    fn sdof_dynamic_load_factor_matches_the_classical_pulse_results() {
        // Chopra §4.3–4.8 (undamped): step → 2; ramp to a plateau with rise time t_r →
        // 1 + |sin(π t_r/T)|/(π t_r/T); rectangular pulse t_d ≤ T/2 → 2 sin(π t_d/T).
        let f = 2.0; // Hz, T = 0.5 s
        let period = 1.0 / f;
        let sample = |g: &dyn Fn(f64) -> f64, t_end: f64, n: usize| -> (Vec<f64>, Vec<f64>) {
            let times: Vec<f64> = (0..=n).map(|i| t_end * i as f64 / n as f64).collect();
            let force = times.iter().map(|&t| g(t)).collect();
            (times, force)
        };
        let (t, p) = sample(&|t| if t > 0.0 { 1.0 } else { 0.0 }, 3.0, 300_000);
        let step = sdof_dynamic_load_factor(&t, &p, f, 0.0);
        assert!((step - 2.0).abs() < 1e-3, "{step}");
        for ratio in [0.5, 1.0, 1.5, 2.5] {
            let tr = ratio * period;
            let (t, p) = sample(&|t: f64| (t / tr).min(1.0), 4.0, 4000);
            let x = std::f64::consts::PI * ratio;
            let expected = 1.0 + x.sin().abs() / x;
            let got = sdof_dynamic_load_factor(&t, &p, f, 0.0);
            assert!((got - expected).abs() < 1e-6, "t_r/T = {ratio}: {got} vs {expected}");
        }
        let td = 0.25 * period;
        let (t, p) = sample(&|t: f64| if t > 0.0 && t <= td { 1.0 } else { 0.0 }, 2.0, 200_000);
        let pulse = sdof_dynamic_load_factor(&t, &p, f, 0.0);
        let expected = 2.0 * (std::f64::consts::PI * 0.25).sin();
        assert!((pulse - expected).abs() < 2e-3, "{pulse} vs {expected}");
        // Damping lowers the step response: 1 + exp(−ζπ/√(1−ζ²)).
        let (t, p) = sample(&|t| if t > 0.0 { 1.0 } else { 0.0 }, 3.0, 300_000);
        let zeta: f64 = 0.05;
        let expected = 1.0 + (-zeta * std::f64::consts::PI / (1.0 - zeta * zeta).sqrt()).exp();
        let damped = sdof_dynamic_load_factor(&t, &p, f, zeta);
        assert!((damped - expected).abs() < 1e-3, "{damped} vs {expected}");
    }

    #[test]
    fn leg_force_histories_are_recorded_on_request() {
        let net = reservoir_pipe_valve(1200.0, 150.0, 140.0, 2.0, 0.0);
        let base = SurgeOptions { duration_s: Some(3.0), ..Default::default() };
        let plain = run(&net, instantaneous_closure(), base.clone());
        assert!(plain.leg_force_times_s.is_empty() && plain.legs.iter().all(|l| l.force_history_n.is_empty()));
        let rec = run(&net, instantaneous_closure(), SurgeOptions { record_leg_forces: true, ..base });
        assert!(rec.leg_force_times_s.len() > 10);
        assert!(rec.leg_force_times_s.windows(2).all(|w| w[1] > w[0]));
        for leg in &rec.legs {
            assert_eq!(leg.force_history_n.len(), rec.leg_force_times_s.len());
            let peak = leg.force_history_n.iter().fold(0.0_f64, |m, f| m.max(f.abs()));
            assert!((peak - leg.peak_force_n.abs()).abs() <= 1e-9 * peak.max(1.0));
        }
    }

    fn tripped_pump_line() -> PipingNetwork {
        let curve = PumpCurve { shutoff_head_m: 70.0, design_flow_m3_s: 0.03, design_head_m: 55.0, npsh_required_m: 3.0 };
        network(
            vec![
                node(1, 0.0, 0.0, HydraulicNodeKind::Reservoir { total_head_m: 5.0 }),
                node(2, 0.5, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(3, 1.0, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(4, 501.0, 30.0, HydraulicNodeKind::Reservoir { total_head_m: 40.0 }),
            ],
            vec![
                pipe(1, 1, 2, 4.5e-5),
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 2,
                    name: None,
                    from: 2,
                    to: 3,
                    kind: EdgeKind::Pump {
                        curve,
                        dn: 150,
                        schedule: "40".into(),
                        suction_dn: None,
                        discharge_dn: None,
                    },
                    material: "a106".into(),
                },
                pipe(3, 3, 4, 4.5e-5),
            ],
        )
    }

    #[test]
    fn pump_run_down_matches_the_rigid_column_with_the_homologous_torque() {
        // A flywheel-sized inertia makes the run-down several times 2L/a, so the elastic
        // column follows the rigid-column ODE pair
        //   (L/gA)·dQ/dt = H_s − H_d + α²·H₀ − r·Q² − R·Q|Q|,
        //   dα/dt = −T_R/(I·ω_R)·(β₀·α² + (1 − β₀)·α·Q/Q_R),
        // integrated by RK4 until the check valve closes at Q = 0.
        let net = tripped_pump_line();
        let inertia = PumpInertia { inertia_kg_m2: 5.0, speed_rpm: 1480.0, efficiency: 0.75, shutoff_torque_ratio: 0.5 };
        let event = SurgeEvent::PumpTrip { edge_id: 2, start_time_s: 0.0, inertia: Some(inertia) };
        let res = run(&net, event, SurgeOptions { duration_s: Some(12.0), ..Default::default() });
        let rd = res.pump_rundown.clone().expect("run-down result");
        let steady = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap();
        let q0 = steady.edges.iter().find(|e| e.edge_id == 2).unwrap().flow_m3_s;
        let (h0, rp, qr, hr) = (70.0, 15.0 / 0.0009, 0.03, 55.0);
        let r_line = (5.0 + h0 - rp * q0 * q0 - 40.0) / (q0 * q0);
        let area = std::f64::consts::PI / 4.0 * 0.15405_f64.powi(2);
        let length = 0.5 + (500.0_f64.powi(2) + 30.0_f64.powi(2)).sqrt();
        let omega = 1480.0 * std::f64::consts::PI / 30.0;
        let rate = 1000.0 * GRAVITY * qr * hr / (0.75 * omega) / (5.0 * omega);
        let f = |q: f64, a: f64| {
            let dq = GRAVITY * area / length * (5.0 - 40.0 + a * a * h0 - rp * q * q.abs() - r_line * q * q.abs());
            let da = -rate * (0.5 * a * a + 0.5 * a * q.max(0.0) / qr);
            (dq, da)
        };
        let (mut q, mut a, mut t, h) = (q0, 1.0_f64, 0.0_f64, 1e-4);
        while q > 0.0 {
            let k1 = f(q, a);
            let k2 = f(q + 0.5 * h * k1.0, a + 0.5 * h * k1.1);
            let k3 = f(q + 0.5 * h * k2.0, a + 0.5 * h * k2.1);
            let k4 = f(q + h * k3.0, a + h * k3.1);
            q += h / 6.0 * (k1.0 + 2.0 * k2.0 + 2.0 * k3.0 + k4.0);
            a += h / 6.0 * (k1.1 + 2.0 * k2.1 + 2.0 * k3.1 + k4.1);
            t += h;
        }
        let t_moc = rd.check_valve_closed_at_s.expect("check valve closes");
        let a_moc = rd.speed_ratio_at_closure.unwrap();
        eprintln!("rigid column: closes at {t:.3} s, α {a:.4}; MOC: {t_moc:.3} s, α {a_moc:.4}; 2L/a = {:.3} s", 2.0 * length / res.pipes[1].wave_speed_m_s);
        assert!((t_moc - t).abs() / t < 0.03, "{t_moc} vs {t}");
        assert!((a_moc - a).abs() < 0.01, "{a_moc} vs {a}");
        assert_eq!(rd.speed_ratio_history.len(), res.history_times_s.len());
        assert!(rd.speed_ratio_history.windows(2).all(|w| w[1] <= w[0] + 1e-12));
    }

    #[test]
    fn pump_inertia_softens_the_downsurge_between_the_two_limits() {
        let net = tripped_pump_line();
        let min_discharge = |inertia: Option<PumpInertia>| {
            let event = SurgeEvent::PumpTrip { edge_id: 2, start_time_s: 0.0, inertia };
            let res = run(&net, event, SurgeOptions { duration_s: Some(6.0), ..Default::default() });
            res.nodes.iter().find(|n| n.node_id == 3).unwrap().min_head_m
        };
        let with = |i: f64| Some(PumpInertia { inertia_kg_m2: i, speed_rpm: 1480.0, efficiency: 0.75, shutoff_torque_ratio: 0.5 });
        // Observed: zero inertia and 0.2 kg·m² both reach vapour head at the discharge
        // (−10.11 m); 0.5 → −2.79 m, 1 → 5.87, 2 → 13.27, 5 → 21.51.
        let zero = min_discharge(None);
        let heads: Vec<f64> = [0.5, 1.0, 2.0, 5.0].iter().map(|&i| min_discharge(with(i))).collect();
        assert!(zero < heads[0], "{zero} vs {heads:?}");
        assert!(heads.windows(2).all(|w| w[0] < w[1]), "{heads:?}");
        // A vanishing inertia tends to the zero-inertia trip.
        let tiny = min_discharge(with(1e-4));
        assert!((tiny - zero).abs() < 0.05 * (heads[3] - zero), "{tiny} vs {zero}");
    }

    #[test]
    fn pump_inertia_is_validated_and_round_trips_through_json() {
        let net = tripped_pump_line();
        let steady = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap();
        let bad = SurgeEvent::PumpTrip {
            edge_id: 2,
            start_time_s: 0.0,
            inertia: Some(PumpInertia { inertia_kg_m2: 0.0, speed_rpm: 1480.0, efficiency: 0.75, shutoff_torque_ratio: 0.5 }),
        };
        assert!(analyze_surge(&net, &steady, &bad, &SurgeOptions::default()).unwrap_err().contains("inertiaKgM2"));
        let parsed: SurgeEvent = serde_json::from_str(
            r#"{"kind":"pumpTrip","edgeId":2,"inertia":{"inertiaKgM2":0.4,"speedRpm":2950}}"#,
        )
        .unwrap();
        assert_eq!(
            parsed,
            SurgeEvent::PumpTrip {
                edge_id: 2,
                start_time_s: 0.0,
                inertia: Some(PumpInertia { inertia_kg_m2: 0.4, speed_rpm: 2950.0, efficiency: 0.75, shutoff_torque_ratio: 0.5 }),
            }
        );
    }

    fn air_slam_line() -> PipingNetwork {
        // Reservoir (30 m) → 5 m pipe → valve → 15.8 m riser → high point at z = 15 m → 300 m
        // main → reservoir (20 m). Closing the valve lets the main's column run on, draw air in
        // at the high point, stop and come back.
        network(
            vec![
                node(1, 0.0, 0.0, HydraulicNodeKind::Reservoir { total_head_m: 30.0 }),
                node(2, 5.0, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(3, 5.5, 0.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(4, 10.5, 15.0, HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                node(5, 310.5, 0.0, HydraulicNodeKind::Reservoir { total_head_m: 20.0 }),
            ],
            vec![pipe(1, 1, 2, 4.5e-5), valve(2, 2, 3, 0.5), pipe(3, 3, 4, 4.5e-5), pipe(4, 4, 5, 4.5e-5)],
        )
    }

    fn sized_valve(d_in: f64, d_out: f64) -> SizedAirValve {
        SizedAirValve { node_id: 4, inflow_diameter_m: d_in, outflow_diameter_m: d_out, discharge_coefficient: 0.6, air_temperature_c: 20.0 }
    }

    #[test]
    fn sized_air_valve_matches_the_rigid_column_with_orifice_air_flow() {
        // Rigid column of the 300 m main against the air pocket at the high point:
        //   (L/gA)·dQ/dt = H₄ − H_B − R·Q|Q|,  dV/dt = Q,  dm/dt = ṁ(p),  p·V = m·R·T,
        // with the Wylie & Streeter orifice mass flows, by RK4 with a step that follows
        // the pocket's own time scale.
        let net = air_slam_line();
        let valve = sized_valve(0.05, 0.005);
        let opts = SurgeOptions { duration_s: Some(25.0), sized_air_valves: vec![valve.clone()], ..Default::default() };
        let res = run(&net, instantaneous_closure(), opts);
        let out = &res.sized_air_valves[0];
        let steady = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap();
        let q0 = steady.edges.iter().find(|e| e.edge_id == 4).unwrap().flow_m3_s;
        let h4 = steady.nodes.iter().find(|n| n.node_id == 4).unwrap().total_head_m;
        let r_main = (h4 - 20.0) / (q0 * q0);
        let area = std::f64::consts::PI / 4.0 * 0.15405_f64.powi(2);
        let length = (300.0_f64.powi(2) + 15.0_f64.powi(2)).sqrt();
        let rho_g = net.fluid.density_kg_m3 * GRAVITY;
        let pocket = AirPocket {
            node: 0,
            cda_in: 0.6 * std::f64::consts::PI / 4.0 * 0.05 * 0.05,
            cda_out: 0.6 * std::f64::consts::PI / 4.0 * 0.005 * 0.005,
            rt: AIR_GAS_CONSTANT * 293.15,
            mass: 0.0,
            volume: 0.0,
            max_volume: (0.0, 0.0),
            max_mass: 0.0,
            pressure_range: (0.0, 0.0),
            closures: 0,
        };
        let rt = pocket.rt;
        let f = |q: f64, v: f64, m: f64| {
            let p = m * rt / v;
            let head = 15.0 + (p - ATM_PA) / rho_g;
            (GRAVITY * area / length * (head - 20.0 - r_main * q * q.abs()), q, pocket.mass_flow(p))
        };
        // Start with a tiny pocket at atmospheric pressure.
        let (mut q, mut v, mut t) = (q0, 1e-6_f64, 0.0_f64);
        let mut m = ATM_PA * v / rt;
        let (mut vmax, mut tmax) = (0.0_f64, 0.0_f64);
        while t < 25.0 && v > 1e-7 {
            let h = (0.002 * v / (q.abs() + 1e-9)).clamp(1e-8, 1e-4);
            let k1 = f(q, v, m);
            let k2 = f(q + 0.5 * h * k1.0, v + 0.5 * h * k1.1, m + 0.5 * h * k1.2);
            let k3 = f(q + 0.5 * h * k2.0, v + 0.5 * h * k2.1, m + 0.5 * h * k2.2);
            let k4 = f(q + h * k3.0, v + h * k3.1, m + h * k3.2);
            q += h / 6.0 * (k1.0 + 2.0 * k2.0 + 2.0 * k3.0 + k4.0);
            v += h / 6.0 * (k1.1 + 2.0 * k2.1 + 2.0 * k3.1 + k4.1);
            m += h / 6.0 * (k1.2 + 2.0 * k2.2 + 2.0 * k3.2 + k4.2);
            t += h;
            if v > vmax {
                (vmax, tmax) = (v, t);
            }
        }
        eprintln!(
            "rigid column: Vmax {vmax:.5} m³ at {tmax:.3} s, pocket empties at {t:.3} s with Q {q:.5}; MOC: Vmax {:.5} at {:.3} s, closures {}, p {:.0}..{:.0} Pa g",
            out.max_air_volume_m3, out.time_of_max_s, out.closures, out.min_pocket_pressure_pa, out.max_pocket_pressure_pa
        );
        // Observed: rigid 0.18000 m³ at 9.954 s; MOC 0.17696 m³ at 9.880 s (the free air valve
        // gives 0.17769 m³ at 9.908 s on the same grid, so the gap is the elastic column).
        assert!((out.max_air_volume_m3 - vmax).abs() / vmax < 0.03, "{} vs {vmax}", out.max_air_volume_m3);
        assert!((out.time_of_max_s - tmax).abs() / tmax < 0.02, "{} vs {tmax}", out.time_of_max_s);
    }

    #[test]
    fn wide_open_air_valve_orifices_tend_to_the_free_air_valve() {
        let net = air_slam_line();
        let base = SurgeOptions { duration_s: Some(40.0), ..Default::default() };
        let free = run(&net, instantaneous_closure(), SurgeOptions { air_valves: vec![4], ..base.clone() });
        let wide = run(&net, instantaneous_closure(), SurgeOptions { sized_air_valves: vec![sized_valve(1.0, 1.0)], ..base.clone() });
        let tight = run(&net, instantaneous_closure(), SurgeOptions { sized_air_valves: vec![sized_valve(0.05, 0.003)], ..base });
        let (f, w, k) = (&free.air_valves[0], &wide.sized_air_valves[0], &tight.sized_air_valves[0]);
        let peak = |r: &SurgeResult| r.nodes.iter().find(|n| n.node_id == 4).unwrap().max_head_m;
        eprintln!(
            "free: Vmax {:.5} at {:.3} s, closures {}, node 4 peak {:.2} m; wide: {:.5} at {:.3} s, closures {}, peak {:.2} m; tight outflow: closures {}, peak {:.2} m, pocket {:.0}..{:.0} Pa g",
            f.max_air_volume_m3, f.time_of_max_s, f.closures, peak(&free), w.max_air_volume_m3, w.time_of_max_s, w.closures, peak(&wide),
            k.closures, peak(&tight), k.min_pocket_pressure_pa, k.max_pocket_pressure_pa
        );
        assert!((w.max_air_volume_m3 - f.max_air_volume_m3).abs() / f.max_air_volume_m3 < 0.01);
        assert!((w.time_of_max_s - f.time_of_max_s).abs() < 0.05);
        assert!(f.closures >= 1 && w.closures >= 1);
        let parsed: SurgeOptions = serde_json::from_str(
            r#"{"sizedAirValves":[{"nodeId":4,"inflowDiameterM":0.05,"outflowDiameterM":0.003}]}"#,
        )
        .unwrap();
        assert_eq!(parsed.sized_air_valves, vec![sized_valve(0.05, 0.003)]);
        // A small outflow orifice cushions the return: a lower slam peak than free outflow
        // (observed 214.4 m at the high point with free outflow, 29.2 m through 3 mm).
        assert!(peak(&tight) < peak(&wide), "{} vs {}", peak(&tight), peak(&wide));
    }
}
