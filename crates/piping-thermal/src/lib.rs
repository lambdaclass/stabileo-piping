//! Steady-state 1D cylindrical heat-transfer & network temperature-profile solver (`piping-thermal`).
//!
//! Combines radial conduction/convection/radiation resistances per pipe run
//! (internal Dittus–Boelter / laminar convection, steel wall conduction, optional
//! cylindrical insulation conduction, and external Churchill–Bernstein crossflow
//! convection with natural-convection floor plus linearized Stefan–Boltzmann radiation)
//! with exact axial NTU exponential profiles, flow-oriented nodal mixing (topological
//! pass on DAGs plus Gauss–Seidel / M-matrix resolution on recirculating loops),
//! ISO 13732-1 / OSHA outer-surface burn-hazard screening, and independent First-Law
//! enthalpy conservation certification.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::f64::consts::PI;

use piping_hydraulics::HydraulicResult;
use piping_ir::{
    lookup_pipe, EdgeId, EdgeKind, HydraulicNodeKind, MaterialGrade, MaterialSpec, NodeId,
    OperatingCondition, PipingEdge, PipingNetwork,
};
use serde::{Deserialize, Serialize};

/// Stefan–Boltzmann constant $\sigma$ in $\text{W}/(\text{m}^2\cdot\text{K}^4)$.
pub const STEFAN_BOLTZMANN_W_M2_K4: f64 = 5.670_374_419e-8;

/// Celsius-to-Kelvin offset (K).
const KELVIN_OFFSET: f64 = 273.15;

/// Fully developed laminar Nusselt number floor in circular pipes (constant wall temperature).
pub const LAMINAR_NUSSELT_FLOOR: f64 = 3.66;

/// Reynolds number threshold for turbulent Dittus–Boelter internal convection.
pub const TURBULENT_REYNOLDS_THRESHOLD: f64 = 2_300.0;

/// Calm-air natural-convection floor on horizontal/vertical exterior pipe surfaces ($\text{W}/(\text{m}^2\cdot\text{K})$).
pub const NATURAL_CONVECTION_FLOOR_W_M2_K: f64 = 4.5;

/// Default thermal conductivity of carbon and low-alloy steel pipe walls ($\text{W}/(\text{m}\cdot\text{K})$).
pub const CARBON_STEEL_CONDUCTIVITY_W_M_K: f64 = 45.0;

/// Default thermal conductivity of austenitic stainless steel (`A312*`) pipe walls ($\text{W}/(\text{m}\cdot\text{K})$).
pub const STAINLESS_STEEL_CONDUCTIVITY_W_M_K: f64 = 16.0;

/// Volumetric flow threshold ($\text{m}^3/\text{s}$) below which an edge is treated as stagnant.
const STAGNANT_FLOW_M3_S: f64 = 1.0e-12;

/// Maximum Gauss–Seidel fixed-point iterations for recirculating thermal loops before direct linear fallback.
const MAX_GAUSS_SEIDEL_ITERS: usize = 200;

/// Nodal temperature convergence tolerance (°C) for Gauss–Seidel loop iterations.
const LOOP_TEMP_TOL_C: f64 = 1.0e-11;

const BACKEND_TOPOLOGICAL_DAG: &str = "topological_dag_ntu";
const BACKEND_GAUSS_SEIDEL: &str = "gauss_seidel_ntu";
const BACKEND_LINEAR_SCC: &str = "dense_lu_recirculation_ntu";

/// Configuration options for steady-state 1D pipe network heat-transfer analysis.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct ThermalOptions {
    /// Ambient air temperature $T_\infty$ (°C). Default: `20.0`.
    pub ambient_temperature_c: f64,
    /// External crossflow wind speed (m/s). Default: `2.0`.
    pub wind_speed_m_s: f64,
    /// Fluid isobaric specific heat capacity $c_p$ ($\text{J}/(\text{kg}\cdot\text{K})$). Default: `4184.0` (water).
    pub fluid_specific_heat_j_kg_k: f64,
    /// Fluid thermal conductivity $k_f$ ($\text{W}/(\text{m}\cdot\text{K})$). Default: `0.60` (water).
    pub fluid_thermal_conductivity_w_m_k: f64,
    /// Pipe wall thermal conductivity $k_{\text{wall}}$ ($\text{W}/(\text{m}\cdot\text{K})$).
    /// Default: `45.0` for carbon steel (automatically selects `16.0` for `A312*` austenitic stainless
    /// grades when left at the default `45.0`).
    pub pipe_wall_conductivity_w_m_k: f64,
    /// Pipe insulation thermal conductivity $k_{\text{ins}}$ ($\text{W}/(\text{m}\cdot\text{K})$).
    /// Default: `0.042` (mineral wool / calcium silicate).
    pub insulation_conductivity_w_m_k: f64,
    /// Outer surface hemispherical emissivity $\varepsilon \in [0, 1]$. Default: `0.80`.
    pub surface_emissivity: f64,
    /// Maximum safe bare-hand touch surface temperature (°C) per ISO 13732-1 / OSHA. Default: `60.0`.
    pub max_touch_temperature_c: f64,
    /// Optional per-source node inlet temperatures (°C), overriding `OperatingCondition::temperature_c`
    /// at reservoirs, tanks, and negative-demand inflow junctions.
    pub source_temperatures_c: BTreeMap<NodeId, f64>,
}

impl Default for ThermalOptions {
    fn default() -> Self {
        Self {
            ambient_temperature_c: 20.0,
            wind_speed_m_s: 2.0,
            fluid_specific_heat_j_kg_k: 4_184.0,
            fluid_thermal_conductivity_w_m_k: 0.60,
            pipe_wall_conductivity_w_m_k: CARBON_STEEL_CONDUCTIVITY_W_M_K,
            insulation_conductivity_w_m_k: 0.042,
            surface_emissivity: 0.80,
            max_touch_temperature_c: 60.0,
            source_temperatures_c: BTreeMap::new(),
        }
    }
}

/// Radial 1D cylindrical thermal resistances per unit pipe length ($\text{K}\cdot\text{m}/\text{W}$).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EdgeResistanceBreakdown {
    pub r_internal_m_k_w: f64,
    pub r_wall_m_k_w: f64,
    pub r_insulation_m_k_w: f64,
    pub r_external_m_k_w: f64,
    pub r_total_m_k_w: f64,
}

/// Steady-state thermal state at a `PipingNode`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NodeThermalResult {
    pub node_id: NodeId,
    /// Mixed fluid temperature at the node (°C).
    pub temperature_c: f64,
    /// External mass inflow entering the network at this node (kg/s, $\ge 0$).
    pub external_inflow_kg_s: f64,
    /// External mass outflow leaving the network at this node (kg/s, $\ge 0$).
    pub external_outflow_kg_s: f64,
}

/// Steady-state 1D axial and radial heat-transfer results for a `PipingEdge`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EdgeThermalResult {
    pub edge_id: EdgeId,
    /// Signed mass flow rate along `from -> to` (kg/s).
    pub mass_flow_kg_s: f64,
    /// Fluid temperature at the actual flow inlet of the edge (°C).
    pub t_in_c: f64,
    /// Fluid temperature at the actual flow outlet of the edge (°C).
    pub t_out_c: f64,
    /// Exact spatial integral / log-mean fluid temperature along the edge (°C), for thermal expansion.
    pub t_mean_c: f64,
    /// Mean exterior surface (jacket or bare steel) touch temperature (°C).
    pub outer_surface_temp_c: f64,
    /// Net radial heat loss from fluid to ambient along the edge (W; negative indicates heat gain).
    pub heat_loss_w: f64,
    /// Overall thermal conductance per unit pipe length $(UA)' = 1 / R'_{\text{tot}}$ ($\text{W}/(\text{m}\cdot\text{K})$).
    pub u_a_per_m_w_m_k: f64,
    /// `true` when `outer_surface_temp_c <= opts.max_touch_temperature_c`.
    pub touch_safe: bool,
}

/// Independent post-solve First-Law enthalpy conservation and heat-transfer certificate.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ThermalCertificate {
    pub certified: bool,
    /// Maximum nodal enthalpy conservation residual across all interior junctions (W).
    pub max_nodal_enthalpy_residual_w: f64,
    /// Maximum per-edge heat-transfer consistency residual $|\dot{m} c_p (T_{\text{in}} - T_{\text{out}}) - q_{\text{loss}}|$ (W).
    pub max_edge_heat_balance_residual_w: f64,
    /// Global First-Law energy balance error $|\sum \dot{Q}_{\text{in}} - \sum \dot{Q}_{\text{out}} - \sum q_{\text{loss}}|$ (W).
    pub global_energy_balance_error_w: f64,
    /// Total thermal power entering the network from external inflows relative to $T_\infty$ (W).
    pub total_enthalpy_in_w: f64,
    /// Total thermal power leaving the network via external outflows relative to $T_\infty$ (W).
    pub total_enthalpy_out_w: f64,
    /// Total radial heat loss across all edges to ambient (W).
    pub total_heat_loss_w: f64,
    pub solver_backend: String,
}

/// Complete steady-state thermal analysis output for a `PipingNetwork`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ThermalResult {
    pub converged: bool,
    pub iterations: usize,
    pub nodes: Vec<NodeThermalResult>,
    pub edges: Vec<EdgeThermalResult>,
    /// Total heat loss summed over all edges in kilowatts (kW).
    pub total_heat_loss_kw: f64,
    /// Maximum outer surface touch temperature across all edges (°C).
    pub max_surface_temp_c: f64,
    /// IDs of edges whose outer surface exceeds `opts.max_touch_temperature_c`.
    pub burn_hazard_edges: Vec<EdgeId>,
    pub certificate: ThermalCertificate,
    pub warnings: Vec<String>,
}

impl ThermalResult {
    /// Returns per-edge integral mean temperatures (°C) keyed by `EdgeId`,
    /// ready to plug directly into `piping-stress` for non-uniform thermal expansion.
    pub fn edge_mean_temperatures_c(&self) -> BTreeMap<EdgeId, f64> {
        self.edges.iter().map(|e| (e.edge_id, e.t_mean_c)).collect()
    }
}

/// Internal pipe Nusselt number using the Dittus–Boelter turbulent correlation
/// ($Nu = 0.023 Re^{0.8} Pr^{0.35}$ for $Re \ge 2300$) with a fully developed laminar floor ($Nu = 3.66$).
pub fn internal_nusselt_dittus_boelter(reynolds: f64, prandtl: f64) -> f64 {
    let re = reynolds.abs();
    let pr = prandtl.max(0.0);
    if re >= TURBULENT_REYNOLDS_THRESHOLD {
        (0.023 * re.powf(0.8) * pr.powf(0.35)).max(LAMINAR_NUSSELT_FLOOR)
    } else {
        LAMINAR_NUSSELT_FLOOR
    }
}

/// External cylinder-in-crossflow Nusselt number per Churchill & Bernstein (1977):
/// $$Nu = 0.3 + \frac{0.62 Re_D^{1/2} Pr^{1/3}}{[1 + (0.4/Pr)^{2/3}]^{1/4}} \left[1 + \left(\frac{Re_D}{282000}\right)^{5/8}\right]^{4/5}$$
pub fn external_nusselt_churchill_bernstein(reynolds: f64, prandtl: f64) -> f64 {
    let re = reynolds.max(0.0);
    let pr = prandtl.max(1.0e-6);
    if re <= 0.0 {
        return 0.3;
    }
    let num = 0.62 * re.sqrt() * pr.cbrt();
    let den = (1.0 + (0.4 / pr).powf(2.0 / 3.0)).powf(0.25);
    let high_re = (1.0 + (re / 282_000.0).powf(5.0 / 8.0)).powf(0.8);
    0.3 + (num / den) * high_re
}

/// Linearized Stefan–Boltzmann radiative heat-transfer coefficient
/// $h_{\text{rad}} = 4 \varepsilon \sigma T_{\infty,\text{K}}^3$ ($\text{W}/(\text{m}^2\cdot\text{K})$).
pub fn linearized_radiation_coeff_w_m2_k(emissivity: f64, ambient_temperature_c: f64) -> f64 {
    let eps = emissivity.clamp(0.0, 1.0);
    let t_k = (ambient_temperature_c + KELVIN_OFFSET).max(1.0);
    4.0 * eps * STEFAN_BOLTZMANN_W_M2_K4 * t_k.powi(3)
}

/// Dry-air `(thermal_conductivity_w_m_k, kinematic_viscosity_m2_s, prandtl)` at 1 atm
/// anchored at 20 °C ($k = 0.0257\ \text{W}/(\text{m}\cdot\text{K})$, $\nu = 1.516\times 10^{-5}\ \text{m}^2/\text{s}$, $Pr = 0.713$).
pub fn dry_air_properties(ambient_temperature_c: f64) -> (f64, f64, f64) {
    let t_k = (ambient_temperature_c + KELVIN_OFFSET).clamp(200.0, 600.0);
    let ratio = t_k / 293.15;
    let k_air = 0.0257 * ratio.powf(0.81);
    let nu_air = 1.516e-5 * ratio.powf(1.72);
    let pr_air = 0.713;
    (k_air, nu_air, pr_air)
}

fn is_austenitic_stainless_grade(grade: MaterialGrade) -> bool {
    matches!(
        grade,
        MaterialGrade::A312Tp304
            | MaterialGrade::A312Tp304L
            | MaterialGrade::A312Tp316
            | MaterialGrade::A312Tp316L
            | MaterialGrade::A312Tp321
            | MaterialGrade::A312Tp347
    )
}

/// Resolves the pipe wall thermal conductivity $k_{\text{wall}}$ ($\text{W}/(\text{m}\cdot\text{K})$) for `edge`.
///
/// When `opts.pipe_wall_conductivity_w_m_k` is left at the carbon-steel default (`45.0`),
/// austenitic stainless grades (`A312*`) automatically use `16.0` $\text{W}/(\text{m}\cdot\text{K})$.
pub fn pipe_wall_conductivity_for_edge(
    net: &PipingNetwork,
    edge: &PipingEdge,
    opts: &ThermalOptions,
) -> f64 {
    if (opts.pipe_wall_conductivity_w_m_k - CARBON_STEEL_CONDUCTIVITY_W_M_K).abs() > 1.0e-12 {
        return opts.pipe_wall_conductivity_w_m_k;
    }

    let is_stainless = if let Some(mat) = net.materials.get(&edge.material) {
        is_austenitic_stainless_grade(mat.grade)
            || (mat.grade == MaterialGrade::Custom
                && mat.name.to_ascii_uppercase().contains("A312"))
    } else if let Some(mat) = MaterialSpec::from_name(&edge.material) {
        is_austenitic_stainless_grade(mat.grade)
    } else {
        edge.material.to_ascii_uppercase().contains("A312")
    };

    if is_stainless {
        STAINLESS_STEEL_CONDUCTIVITY_W_M_K
    } else {
        opts.pipe_wall_conductivity_w_m_k
    }
}

/// Computes the 1D cylindrical thermal resistance breakdown ($\text{K}\cdot\text{m}/\text{W}$) for a single edge.
pub fn edge_thermal_resistances(
    net: &PipingNetwork,
    edge: &PipingEdge,
    flow_m3_s: f64,
    opts: &ThermalOptions,
) -> Result<EdgeResistanceBreakdown, String> {
    let (dn, schedule, insulation_thickness_m) = match &edge.kind {
        EdgeKind::Pipe {
            dn,
            schedule,
            insulation_thickness_m,
            ..
        } => {
            if !insulation_thickness_m.is_finite() || *insulation_thickness_m < 0.0 {
                return Err(format!(
                    "Invalid insulation_thickness_m on pipe edge {}",
                    edge.id
                ));
            }
            (*dn, schedule.as_str(), *insulation_thickness_m)
        }
        EdgeKind::Pump { dn, schedule, .. } | EdgeKind::Valve { dn, schedule, .. } => {
            (*dn, schedule.as_str(), 0.0)
        }
    };

    let dims = lookup_pipe(dn, schedule).ok_or_else(|| {
        format!(
            "Unknown pipe size DN{} schedule '{}' on edge {}",
            dn, schedule, edge.id
        )
    })?;

    let d_i = dims.id_m;
    let d_o = dims.od_m;
    let d_ext = d_o + 2.0 * insulation_thickness_m;

    let rho = net.fluid.density_kg_m3;
    let mu = net.fluid.dynamic_viscosity_pa_s;
    let cp = opts.fluid_specific_heat_j_kg_k;
    let k_f = opts.fluid_thermal_conductivity_w_m_k;

    let q_eff = if flow_m3_s.abs() <= STAGNANT_FLOW_M3_S {
        0.0
    } else {
        flow_m3_s.abs()
    };
    let velocity = q_eff / dims.area_bore_m2;
    let re_i = (rho * velocity * d_i) / mu;
    let pr_i = (cp * mu) / k_f;
    let nu_i = internal_nusselt_dittus_boelter(re_i, pr_i);
    let h_i = (nu_i * k_f) / d_i;
    let r_internal_m_k_w = 1.0 / (PI * d_i * h_i);

    let k_wall = pipe_wall_conductivity_for_edge(net, edge, opts);
    let r_wall_m_k_w = (d_o / d_i).ln() / (2.0 * PI * k_wall);

    let r_insulation_m_k_w = if insulation_thickness_m > 0.0 {
        (d_ext / d_o).ln() / (2.0 * PI * opts.insulation_conductivity_w_m_k)
    } else {
        0.0
    };

    let (k_air, nu_air, pr_air) = dry_air_properties(opts.ambient_temperature_c);
    let re_ext = (opts.wind_speed_m_s * d_ext) / nu_air;
    let nu_ext = external_nusselt_churchill_bernstein(re_ext, pr_air);
    let h_conv = ((nu_ext * k_air) / d_ext).max(NATURAL_CONVECTION_FLOOR_W_M2_K);
    let h_rad = linearized_radiation_coeff_w_m2_k(
        opts.surface_emissivity,
        opts.ambient_temperature_c,
    );
    let r_external_m_k_w = 1.0 / (PI * d_ext * (h_conv + h_rad));

    let r_total_m_k_w = r_internal_m_k_w + r_wall_m_k_w + r_insulation_m_k_w + r_external_m_k_w;

    Ok(EdgeResistanceBreakdown {
        r_internal_m_k_w,
        r_wall_m_k_w,
        r_insulation_m_k_w,
        r_external_m_k_w,
        r_total_m_k_w,
    })
}

/// Evaluates $\phi(\eta) = (1 - e^{-\eta}) / \eta$ without catastrophic cancellation near $\eta = 0$.
fn mean_decay_factor(ntu: f64) -> f64 {
    if ntu <= 0.0 {
        1.0
    } else if ntu < 1.0e-7 {
        1.0 - 0.5 * ntu + (ntu * ntu) / 6.0 - (ntu * ntu * ntu) / 24.0
    } else if !ntu.is_finite() {
        0.0
    } else {
        -(-ntu).exp_m1() / ntu
    }
}

/// Evaluates `(t_out_c, t_mean_c, heat_loss_w, outer_surface_temp_c)` along an active edge.
fn eval_active_edge_profile(
    t_in_c: f64,
    t_amb_c: f64,
    m_dot_abs: f64,
    cp: f64,
    length_m: f64,
    res: &EdgeResistanceBreakdown,
) -> (f64, f64, f64, f64) {
    let dt_in = t_in_c - t_amb_c;
    let m_cp = m_dot_abs * cp;
    let ntu = length_m / (m_cp * res.r_total_m_k_w);

    let (t_out_c, one_minus_exp) = if ntu <= 1.0 {
        let ome = -(-ntu).exp_m1();
        (t_in_c - dt_in * ome, ome)
    } else {
        let exp_neg = (-ntu).exp();
        (t_amb_c + dt_in * exp_neg, 1.0 - exp_neg)
    };

    let phi = mean_decay_factor(ntu);
    let t_mean_c = t_amb_c + dt_in * phi;
    let heat_loss_w = m_cp * dt_in * one_minus_exp;
    let outer_surface_temp_c =
        t_amb_c + ((t_mean_c - t_amb_c) / res.r_total_m_k_w) * res.r_external_m_k_w;

    (t_out_c, t_mean_c, heat_loss_w, outer_surface_temp_c)
}

fn validate_options_and_fluid(net: &PipingNetwork, opts: &ThermalOptions) -> Result<(), String> {
    if !opts.ambient_temperature_c.is_finite() || opts.ambient_temperature_c <= -KELVIN_OFFSET {
        return Err("ThermalOptions.ambient_temperature_c must be finite and above -273.15 C".into());
    }
    if !(opts.wind_speed_m_s.is_finite() && opts.wind_speed_m_s >= 0.0) {
        return Err("ThermalOptions.wind_speed_m_s must be non-negative and finite".into());
    }
    if !(opts.fluid_specific_heat_j_kg_k.is_finite() && opts.fluid_specific_heat_j_kg_k > 0.0) {
        return Err("ThermalOptions.fluid_specific_heat_j_kg_k must be positive and finite".into());
    }
    if !(opts.fluid_thermal_conductivity_w_m_k.is_finite()
        && opts.fluid_thermal_conductivity_w_m_k > 0.0)
    {
        return Err(
            "ThermalOptions.fluid_thermal_conductivity_w_m_k must be positive and finite".into(),
        );
    }
    if !(opts.pipe_wall_conductivity_w_m_k.is_finite() && opts.pipe_wall_conductivity_w_m_k > 0.0) {
        return Err(
            "ThermalOptions.pipe_wall_conductivity_w_m_k must be positive and finite".into(),
        );
    }
    if !(opts.insulation_conductivity_w_m_k.is_finite()
        && opts.insulation_conductivity_w_m_k > 0.0)
    {
        return Err(
            "ThermalOptions.insulation_conductivity_w_m_k must be positive and finite".into(),
        );
    }
    if !(opts.surface_emissivity.is_finite() && (0.0..=1.0).contains(&opts.surface_emissivity)) {
        return Err("ThermalOptions.surface_emissivity must be in [0.0, 1.0]".into());
    }
    if !opts.max_touch_temperature_c.is_finite() {
        return Err("ThermalOptions.max_touch_temperature_c must be finite".into());
    }
    for (&nid, &temp) in &opts.source_temperatures_c {
        if !temp.is_finite() || temp <= -KELVIN_OFFSET {
            return Err(format!(
                "Invalid source temperature {} C at node {}",
                temp, nid
            ));
        }
    }
    if net.nodes.is_empty() || net.edges.is_empty() {
        return Err("Network must contain at least one node and one edge".into());
    }
    if !(net.fluid.density_kg_m3.is_finite() && net.fluid.density_kg_m3 > 0.0) {
        return Err("Fluid density_kg_m3 must be positive and finite".into());
    }
    if !(net.fluid.dynamic_viscosity_pa_s.is_finite() && net.fluid.dynamic_viscosity_pa_s > 0.0) {
        return Err("Fluid dynamic_viscosity_pa_s must be positive and finite".into());
    }
    Ok(())
}

/// Solves a dense $n \times n$ linear system $A x = b$ via Gaussian elimination with partial pivoting.
fn dense_lu_solve(mut a: Vec<f64>, mut b: Vec<f64>, n: usize) -> Option<Vec<f64>> {
    for k in 0..n {
        let mut pivot_row = k;
        let mut pivot_val = a[k * n + k].abs();
        for i in (k + 1)..n {
            let v = a[i * n + k].abs();
            if v > pivot_val {
                pivot_val = v;
                pivot_row = i;
            }
        }
        if !pivot_val.is_finite() || pivot_val < 1.0e-15 {
            return None;
        }
        if pivot_row != k {
            for j in k..n {
                a.swap(k * n + j, pivot_row * n + j);
            }
            b.swap(k, pivot_row);
        }
        let diag = a[k * n + k];
        for i in (k + 1)..n {
            let factor = a[i * n + k] / diag;
            a[i * n + k] = 0.0;
            for j in (k + 1)..n {
                a[i * n + j] -= factor * a[k * n + j];
            }
            b[i] -= factor * b[k];
        }
    }

    let mut x = vec![0.0; n];
    for i in (0..n).rev() {
        let mut sum = b[i];
        for j in (i + 1)..n {
            sum -= a[i * n + j] * x[j];
        }
        let val = sum / a[i * n + i];
        if !val.is_finite() {
            return None;
        }
        x[i] = val;
    }
    Some(x)
}

struct CompiledThermalEdge {
    id: EdgeId,
    from_idx: usize,
    to_idx: usize,
    length_m: f64,
    signed_flow_m3_s: f64,
    active: bool,
    up_idx: usize,
    down_idx: usize,
    m_dot_abs: f64,
    resistances: EdgeResistanceBreakdown,
}

/// Solves steady-state 1D heat transfer and nodal mixing temperatures for a specific
/// `OperatingCondition` and pre-solved `HydraulicResult`.
pub fn solve_thermal_condition(
    net: &PipingNetwork,
    hydraulics: &HydraulicResult,
    cond: &OperatingCondition,
    opts: &ThermalOptions,
) -> Result<ThermalResult, String> {
    if !cond.temperature_c.is_finite() || cond.temperature_c <= -KELVIN_OFFSET {
        return Err(format!(
            "OperatingCondition '{}' has invalid temperature_c {}",
            cond.id, cond.temperature_c
        ));
    }
    solve_thermal_with_default_source(net, hydraulics, cond.temperature_c, opts, Vec::new())
}

/// Solves steady-state 1D heat transfer and nodal mixing temperatures for a `PipingNetwork`
/// and pre-solved `HydraulicResult`.
///
/// Source inlet temperatures default to `OperatingCondition::temperature_c` (or
/// `install_temperature_c` if `net.conditions` is empty), overridden per node by
/// `opts.source_temperatures_c`. When multiple operating conditions exist, returns
/// the governing condition with the highest maximum outer surface temperature.
pub fn solve_thermal(
    net: &PipingNetwork,
    hydraulics: &HydraulicResult,
    opts: &ThermalOptions,
) -> Result<ThermalResult, String> {
    if net.conditions.is_empty() {
        if !net.install_temperature_c.is_finite() || net.install_temperature_c <= -KELVIN_OFFSET {
            return Err("Network install_temperature_c must be finite and above -273.15 C".into());
        }
        let warn = if opts.source_temperatures_c.is_empty() {
            vec![
                "No operating conditions defined; defaulted unpinned source temperatures to install_temperature_c."
                    .into(),
            ]
        } else {
            Vec::new()
        };
        return solve_thermal_with_default_source(
            net,
            hydraulics,
            net.install_temperature_c,
            opts,
            warn,
        );
    }

    if net.conditions.len() == 1 {
        return solve_thermal_condition(net, hydraulics, &net.conditions[0], opts);
    }

    let mut governing: Option<ThermalResult> = None;
    for cond in &net.conditions {
        let res = solve_thermal_condition(net, hydraulics, cond, opts)?;
        let replace = match &governing {
            None => true,
            Some(prev) => {
                (!res.burn_hazard_edges.is_empty() && prev.burn_hazard_edges.is_empty())
                    || (res.burn_hazard_edges.is_empty() == prev.burn_hazard_edges.is_empty()
                        && res.max_surface_temp_c > prev.max_surface_temp_c)
            }
        };
        if replace {
            governing = Some(res);
        }
    }
    Ok(governing.expect("net.conditions is non-empty"))
}

fn solve_thermal_with_default_source(
    net: &PipingNetwork,
    hydraulics: &HydraulicResult,
    default_source_temp_c: f64,
    opts: &ThermalOptions,
    mut warnings: Vec<String>,
) -> Result<ThermalResult, String> {
    validate_options_and_fluid(net, opts)?;

    // The thermal solution is built on the hydraulic flows: it cannot be certified
    // when they are not (see `verify_thermal`).
    if !(hydraulics.converged && hydraulics.certificate.certified) {
        let cause = if hydraulics.converged {
            "is not certified"
        } else {
            "did not converge"
        };
        warnings.push(format!(
            "Thermal result not certified: the hydraulic solution it uses {cause} \
             (max energy residual {:.3e} m, max mass residual {:.3e} m3/s).",
            hydraulics.certificate.max_energy_residual_m,
            hydraulics.certificate.max_mass_residual_m3_s
        ));
    }

    let n_nodes = net.nodes.len();
    let mut node_index: HashMap<NodeId, usize> = HashMap::with_capacity(n_nodes);
    for (idx, node) in net.nodes.iter().enumerate() {
        if node_index.insert(node.id, idx).is_some() {
            return Err(format!("Duplicate node id {}", node.id));
        }
        if !node.position.iter().all(|v| v.is_finite()) {
            return Err(format!("Non-finite position at node {}", node.id));
        }
        if let HydraulicNodeKind::Junction { demand_m3_s } = node.hydraulic {
            if !demand_m3_s.is_finite() {
                return Err(format!("Non-finite demand_m3_s at junction {}", node.id));
            }
        }
    }

    let mut hyd_flows: HashMap<EdgeId, f64> = HashMap::with_capacity(hydraulics.edges.len());
    for he in &hydraulics.edges {
        if !he.flow_m3_s.is_finite() {
            return Err(format!(
                "Non-finite hydraulic flow_m3_s on edge {}",
                he.edge_id
            ));
        }
        hyd_flows.insert(he.edge_id, he.flow_m3_s);
    }

    let rho = net.fluid.density_kg_m3;
    let cp = opts.fluid_specific_heat_j_kg_k;
    let t_amb = opts.ambient_temperature_c;

    let mut edge_ids_seen: HashMap<EdgeId, ()> = HashMap::with_capacity(net.edges.len());
    let mut compiled_edges: Vec<CompiledThermalEdge> = Vec::with_capacity(net.edges.len());
    let mut net_pipe_outflow_m3_s = vec![0.0_f64; n_nodes];
    let mut incoming_active: Vec<Vec<usize>> = vec![Vec::new(); n_nodes];
    let mut outgoing_active: Vec<Vec<usize>> = vec![Vec::new(); n_nodes];

    for (e_idx, edge) in net.edges.iter().enumerate() {
        if edge_ids_seen.insert(edge.id, ()).is_some() {
            return Err(format!("Duplicate edge id {}", edge.id));
        }
        let &from_idx = node_index.get(&edge.from).ok_or_else(|| {
            format!(
                "Edge {} references unknown from-node {}",
                edge.id, edge.from
            )
        })?;
        let &to_idx = node_index.get(&edge.to).ok_or_else(|| {
            format!("Edge {} references unknown to-node {}", edge.id, edge.to)
        })?;
        if from_idx == to_idx {
            return Err(format!(
                "Edge {} is a self-loop on node {}",
                edge.id, edge.from
            ));
        }

        let length_m = net
            .edge_length(edge)
            .ok_or_else(|| format!("Cannot compute length for edge {}", edge.id))?;
        let is_pipe = matches!(edge.kind, EdgeKind::Pipe { .. });
        if !length_m.is_finite() || (is_pipe && length_m <= 1.0e-9) || length_m < 0.0 {
            return Err(format!("Edge {} has invalid length {}", edge.id, length_m));
        }

        let raw_q = *hyd_flows.get(&edge.id).ok_or_else(|| {
            format!(
                "HydraulicResult is missing flow entry for edge {}",
                edge.id
            )
        })?;

        let resistances = edge_thermal_resistances(net, edge, raw_q, opts)?;

        let (signed_flow_m3_s, active, up_idx, down_idx, m_dot_abs) =
            if raw_q.abs() <= STAGNANT_FLOW_M3_S {
                (0.0, false, from_idx, to_idx, 0.0)
            } else if raw_q > 0.0 {
                (raw_q, true, from_idx, to_idx, rho * raw_q)
            } else {
                (raw_q, true, to_idx, from_idx, rho * (-raw_q))
            };

        if active {
            net_pipe_outflow_m3_s[from_idx] -= signed_flow_m3_s;
            net_pipe_outflow_m3_s[to_idx] += signed_flow_m3_s;
            outgoing_active[up_idx].push(e_idx);
            incoming_active[down_idx].push(e_idx);
        }

        compiled_edges.push(CompiledThermalEdge {
            id: edge.id,
            from_idx,
            to_idx,
            length_m,
            signed_flow_m3_s,
            active,
            up_idx,
            down_idx,
            m_dot_abs,
            resistances,
        });
    }

    // Determine external mass inflows, external mass outflows, and source temperatures per node.
    let mut ext_in_kg_s = vec![0.0_f64; n_nodes];
    let mut ext_out_kg_s = vec![0.0_f64; n_nodes];
    let mut src_temp_c = vec![default_source_temp_c; n_nodes];

    for (idx, node) in net.nodes.iter().enumerate() {
        if let Some(&t_override) = opts.source_temperatures_c.get(&node.id) {
            src_temp_c[idx] = t_override;
        }
        match node.hydraulic {
            HydraulicNodeKind::Junction { demand_m3_s } => {
                if demand_m3_s < 0.0 {
                    ext_in_kg_s[idx] = rho * (-demand_m3_s);
                } else if demand_m3_s > 0.0 {
                    ext_out_kg_s[idx] = rho * demand_m3_s;
                }
            }
            HydraulicNodeKind::Reservoir { .. } | HydraulicNodeKind::Tank { .. } => {
                let q_net = net_pipe_outflow_m3_s[idx];
                if q_net < 0.0 {
                    ext_in_kg_s[idx] = rho * (-q_net);
                } else if q_net > 0.0 {
                    ext_out_kg_s[idx] = rho * q_net;
                }
            }
        }
    }

    let mut total_m_in = vec![0.0_f64; n_nodes];
    for idx in 0..n_nodes {
        let pipe_in: f64 = incoming_active[idx]
            .iter()
            .map(|&ei| compiled_edges[ei].m_dot_abs)
            .sum();
        total_m_in[idx] = pipe_in + ext_in_kg_s[idx];
    }

    // 1) Topological Kahn pass over the active directed flow graph.
    let mut in_deg: Vec<usize> = incoming_active.iter().map(Vec::len).collect();
    let mut queue: VecDeque<usize> = VecDeque::new();
    for (idx, &deg) in in_deg.iter().enumerate() {
        if deg == 0 {
            queue.push_back(idx);
        }
    }

    let mut node_temps = vec![t_amb; n_nodes];
    let mut edge_t_out = vec![t_amb; compiled_edges.len()];
    let mut visited_topo = vec![false; n_nodes];
    let mut visited_count = 0usize;

    while let Some(u) = queue.pop_front() {
        visited_topo[u] = true;
        visited_count += 1;

        let m_in = total_m_in[u];
        node_temps[u] = if m_in > 0.0 {
            let mut num = ext_in_kg_s[u] * src_temp_c[u];
            for &ei in &incoming_active[u] {
                num += compiled_edges[ei].m_dot_abs * edge_t_out[ei];
            }
            num / m_in
        } else if let Some(&t_pin) = opts.source_temperatures_c.get(&net.nodes[u].id) {
            t_pin
        } else {
            t_amb
        };

        for &ei in &outgoing_active[u] {
            let ce = &compiled_edges[ei];
            let (t_out, _, _, _) = eval_active_edge_profile(
                node_temps[u],
                t_amb,
                ce.m_dot_abs,
                cp,
                ce.length_m,
                &ce.resistances,
            );
            edge_t_out[ei] = t_out;

            let v = ce.down_idx;
            in_deg[v] -= 1;
            if in_deg[v] == 0 {
                queue.push_back(v);
            }
        }
    }

    let mut solver_backend = BACKEND_TOPOLOGICAL_DAG.to_string();
    let mut iterations = 1usize;
    let mut converged = true;

    // 2) If recirculating cycles remain, solve via Gauss–Seidel fixed-point iteration
    //    with exact M-matrix linear fallback for near-adiabatic closed loops.
    if visited_count < n_nodes {
        solver_backend = BACKEND_GAUSS_SEIDEL.to_string();
        let cyclic_nodes: Vec<usize> = (0..n_nodes).filter(|&i| !visited_topo[i]).collect();

        for &u in &cyclic_nodes {
            node_temps[u] = if let Some(&t_pin) = opts.source_temperatures_c.get(&net.nodes[u].id) {
                t_pin
            } else if ext_in_kg_s[u] > 0.0 {
                src_temp_c[u]
            } else {
                default_source_temp_c
            };
        }
        for (ei, ce) in compiled_edges.iter().enumerate() {
            if ce.active && !visited_topo[ce.up_idx] {
                let (t_out, _, _, _) = eval_active_edge_profile(
                    node_temps[ce.up_idx],
                    t_amb,
                    ce.m_dot_abs,
                    cp,
                    ce.length_m,
                    &ce.resistances,
                );
                edge_t_out[ei] = t_out;
            }
        }

        let mut gs_converged = false;
        for iter in 1..=MAX_GAUSS_SEIDEL_ITERS {
            let mut max_dt = 0.0_f64;
            for &u in &cyclic_nodes {
                for &ei in &incoming_active[u] {
                    let ce = &compiled_edges[ei];
                    let (t_out, _, _, _) = eval_active_edge_profile(
                        node_temps[ce.up_idx],
                        t_amb,
                        ce.m_dot_abs,
                        cp,
                        ce.length_m,
                        &ce.resistances,
                    );
                    edge_t_out[ei] = t_out;
                }

                let m_in = total_m_in[u];
                let t_new = if m_in > 0.0 {
                    let mut num = ext_in_kg_s[u] * src_temp_c[u];
                    for &ei in &incoming_active[u] {
                        num += compiled_edges[ei].m_dot_abs * edge_t_out[ei];
                    }
                    num / m_in
                } else if let Some(&t_pin) = opts.source_temperatures_c.get(&net.nodes[u].id) {
                    t_pin
                } else {
                    t_amb
                };

                max_dt = max_dt.max((t_new - node_temps[u]).abs());
                node_temps[u] = t_new;
            }

            iterations = iter;
            if max_dt <= LOOP_TEMP_TOL_C {
                gs_converged = true;
                break;
            }
        }

        if !gs_converged {
            // Assemble exact linear M-matrix system on cyclic_nodes for stiff recirculation loops.
            let m = cyclic_nodes.len();
            let mut global_to_local = vec![None; n_nodes];
            for (loc, &u) in cyclic_nodes.iter().enumerate() {
                global_to_local[u] = Some(loc);
            }
            let mut mat = vec![0.0_f64; m * m];
            let mut rhs = vec![0.0_f64; m];

            for (loc, &u) in cyclic_nodes.iter().enumerate() {
                let m_in = total_m_in[u];
                if m_in <= 0.0 {
                    mat[loc * m + loc] = 1.0;
                    rhs[loc] = opts
                        .source_temperatures_c
                        .get(&net.nodes[u].id)
                        .copied()
                        .unwrap_or(t_amb);
                    continue;
                }

                mat[loc * m + loc] = m_in;
                rhs[loc] = ext_in_kg_s[u] * src_temp_c[u];

                for &ei in &incoming_active[u] {
                    let ce = &compiled_edges[ei];
                    let ntu = ce.length_m / (ce.m_dot_abs * cp * ce.resistances.r_total_m_k_w);
                    let alpha = (-ntu).exp();
                    let one_minus_alpha = -(-ntu).exp_m1();
                    rhs[loc] += ce.m_dot_abs * one_minus_alpha * t_amb;

                    if let Some(up_loc) = global_to_local[ce.up_idx] {
                        mat[loc * m + up_loc] -= ce.m_dot_abs * alpha;
                    } else {
                        rhs[loc] += ce.m_dot_abs * alpha * node_temps[ce.up_idx];
                    }
                }
            }

            if let Some(sol) = dense_lu_solve(mat, rhs, m) {
                for (loc, &u) in cyclic_nodes.iter().enumerate() {
                    node_temps[u] = sol[loc];
                }
                solver_backend = BACKEND_LINEAR_SCC.to_string();
                iterations = MAX_GAUSS_SEIDEL_ITERS + 1;
                converged = true;
            } else {
                converged = false;
                warnings.push(
                    "Recirculating thermal loop did not reach tolerance and linear system was singular."
                        .into(),
                );
            }
        }
    }

    // 3) Finalize node and edge thermal results.
    let mut node_results: Vec<NodeThermalResult> = Vec::with_capacity(n_nodes);
    for (idx, node) in net.nodes.iter().enumerate() {
        node_results.push(NodeThermalResult {
            node_id: node.id,
            temperature_c: node_temps[idx],
            external_inflow_kg_s: ext_in_kg_s[idx],
            external_outflow_kg_s: ext_out_kg_s[idx],
        });
    }

    let mut edge_results: Vec<EdgeThermalResult> = Vec::with_capacity(compiled_edges.len());
    let mut total_heat_loss_w = 0.0_f64;
    let mut max_surface_temp_c = f64::NEG_INFINITY;
    let mut burn_hazard_edges: Vec<EdgeId> = Vec::new();

    for ce in &compiled_edges {
        let u_a_per_m_w_m_k = 1.0 / ce.resistances.r_total_m_k_w;
        let mass_flow_kg_s = rho * ce.signed_flow_m3_s;

        let (t_in_c, t_out_c, t_mean_c, heat_loss_w, outer_surface_temp_c) = if ce.active {
            let t_in = node_temps[ce.up_idx];
            let (t_out, t_mean, q_w, t_surf) = eval_active_edge_profile(
                t_in,
                t_amb,
                ce.m_dot_abs,
                cp,
                ce.length_m,
                &ce.resistances,
            );
            (t_in, t_out, t_mean, q_w, t_surf)
        } else {
            // Stagnant dead-leg limit: m_dot -> 0 implies T_out -> T_amb, T_mean -> T_amb,
            // T_surf -> T_amb, and q_loss -> 0.
            let t_in = if total_m_in[ce.from_idx] > 0.0 && total_m_in[ce.to_idx] == 0.0 {
                node_temps[ce.from_idx]
            } else if total_m_in[ce.to_idx] > 0.0 && total_m_in[ce.from_idx] == 0.0 {
                node_temps[ce.to_idx]
            } else {
                node_temps[ce.from_idx]
            };
            (t_in, t_amb, t_amb, 0.0, t_amb)
        };

        let touch_safe = outer_surface_temp_c <= opts.max_touch_temperature_c;
        if !touch_safe {
            burn_hazard_edges.push(ce.id);
        }
        if outer_surface_temp_c > max_surface_temp_c {
            max_surface_temp_c = outer_surface_temp_c;
        }
        total_heat_loss_w += heat_loss_w;

        edge_results.push(EdgeThermalResult {
            edge_id: ce.id,
            mass_flow_kg_s,
            t_in_c,
            t_out_c,
            t_mean_c,
            outer_surface_temp_c,
            heat_loss_w,
            u_a_per_m_w_m_k,
            touch_safe,
        });
    }

    if !burn_hazard_edges.is_empty() {
        warnings.push(format!(
            "{} {} the {:.0} °C touch-temperature limit (hottest outer surface {:.1} °C): {}.",
            burn_hazard_edges.len(),
            if burn_hazard_edges.len() == 1 { "run exceeds" } else { "runs exceed" },
            opts.max_touch_temperature_c,
            max_surface_temp_c,
            burn_hazard_edges
                .iter()
                .map(|id| format!("E{id}"))
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }

    let certificate = verify_thermal(
        net,
        hydraulics,
        default_source_temp_c,
        opts,
        &node_results,
        &edge_results,
        converged,
        solver_backend,
    );

    Ok(ThermalResult {
        converged,
        iterations,
        nodes: node_results,
        edges: edge_results,
        total_heat_loss_kw: total_heat_loss_w / 1_000.0,
        max_surface_temp_c,
        burn_hazard_edges,
        certificate,
        warnings,
    })
}

/// Independently verifies per-edge NTU heat transfer, interior-junction enthalpy conservation,
/// and global First-Law energy balance ($\sum \dot{Q}_{\text{in}} - \sum \dot{Q}_{\text{out}} - \sum q_{\text{loss}} = 0$)
/// directly against raw `PipingNetwork`, `HydraulicResult`, and `ThermalOptions`.
#[allow(clippy::too_many_arguments)]
fn verify_thermal(
    net: &PipingNetwork,
    hydraulics: &HydraulicResult,
    default_source_temp_c: f64,
    opts: &ThermalOptions,
    nodes: &[NodeThermalResult],
    edges: &[EdgeThermalResult],
    converged: bool,
    solver_backend: String,
) -> ThermalCertificate {
    let rho = net.fluid.density_kg_m3;
    let cp = opts.fluid_specific_heat_j_kg_k;
    let t_amb = opts.ambient_temperature_c;

    let node_temps: HashMap<NodeId, f64> =
        nodes.iter().map(|n| (n.node_id, n.temperature_c)).collect();
    let edge_res_map: HashMap<EdgeId, &EdgeThermalResult> =
        edges.iter().map(|e| (e.edge_id, e)).collect();
    let hyd_flows: HashMap<EdgeId, f64> = hydraulics
        .edges
        .iter()
        .map(|e| (e.edge_id, e.flow_m3_s))
        .collect();

    // Independently accumulate nodal pipe enthalpy inflows/outflows (relative to T_amb) and net volumetric outflows.
    let mut nodal_pipe_h_in_w: HashMap<NodeId, f64> =
        net.nodes.iter().map(|n| (n.id, 0.0)).collect();
    let mut nodal_pipe_h_out_w: HashMap<NodeId, f64> =
        net.nodes.iter().map(|n| (n.id, 0.0)).collect();
    let mut nodal_net_q_m3_s: HashMap<NodeId, f64> =
        net.nodes.iter().map(|n| (n.id, 0.0)).collect();

    let mut max_edge_heat_balance_residual_w = 0.0_f64;
    let mut total_heat_loss_w = 0.0_f64;

    for edge in &net.edges {
        let Some(&er) = edge_res_map.get(&edge.id) else {
            max_edge_heat_balance_residual_w = f64::NAN;
            continue;
        };
        let raw_q = hyd_flows.get(&edge.id).copied().unwrap_or(f64::NAN);
        let Ok(res_break) = edge_thermal_resistances(net, edge, raw_q, opts) else {
            max_edge_heat_balance_residual_w = f64::NAN;
            continue;
        };
        let Some(length_m) = net.edge_length(edge) else {
            max_edge_heat_balance_residual_w = f64::NAN;
            continue;
        };

        let ua_expected = 1.0 / res_break.r_total_m_k_w;
        let ua_err_w = (ua_expected - er.u_a_per_m_w_m_k).abs() * length_m.max(1.0);

        total_heat_loss_w += er.heat_loss_w;

        if raw_q.abs() <= STAGNANT_FLOW_M3_S {
            let stag_err = er
                .heat_loss_w
                .abs()
                .max((er.t_out_c - t_amb).abs())
                .max((er.t_mean_c - t_amb).abs())
                .max((er.outer_surface_temp_c - t_amb).abs())
                .max(ua_err_w);
            if stag_err.is_nan() || stag_err > max_edge_heat_balance_residual_w {
                max_edge_heat_balance_residual_w = stag_err;
            }
            continue;
        }

        let (up_id, down_id, m_dot) = if raw_q > 0.0 {
            (edge.from, edge.to, rho * raw_q)
        } else {
            (edge.to, edge.from, rho * (-raw_q))
        };

        if let Some(slot) = nodal_net_q_m3_s.get_mut(&edge.from) {
            *slot -= raw_q;
        }
        if let Some(slot) = nodal_net_q_m3_s.get_mut(&edge.to) {
            *slot += raw_q;
        }

        let t_up_node = node_temps.get(&up_id).copied().unwrap_or(f64::NAN);
        let ntu = length_m / (m_dot * cp * res_break.r_total_m_k_w);
        let t_out_analytical = t_amb + (t_up_node - t_amb) * (-ntu).exp();

        // Check both m_dot * c_p * (T_in - T_out) == q_loss and UA * (T_mean - T_amb) == q_loss
        // and T_in == T_node[up] and T_out == analytical NTU exponential decay.
        let q_conv_w = m_dot * cp * (er.t_in_c - er.t_out_c);
        let q_cond_w = ua_expected * length_m * (er.t_mean_c - t_amb);
        let inlet_err_w = m_dot * cp * (er.t_in_c - t_up_node).abs();
        let outlet_err_w = m_dot * cp * (er.t_out_c - t_out_analytical).abs();

        let edge_res_w = (q_conv_w - er.heat_loss_w)
            .abs()
            .max((q_cond_w - er.heat_loss_w).abs())
            .max(inlet_err_w)
            .max(outlet_err_w)
            .max(ua_err_w);

        if edge_res_w.is_nan() || edge_res_w > max_edge_heat_balance_residual_w {
            max_edge_heat_balance_residual_w = edge_res_w;
        }

        if let Some(slot) = nodal_pipe_h_out_w.get_mut(&up_id) {
            *slot += m_dot * cp * (t_up_node - t_amb);
        }
        if let Some(slot) = nodal_pipe_h_in_w.get_mut(&down_id) {
            *slot += m_dot * cp * (er.t_out_c - t_amb);
        }
    }

    let mut max_nodal_enthalpy_residual_w = 0.0_f64;
    let mut total_enthalpy_in_w = 0.0_f64;
    let mut total_enthalpy_out_w = 0.0_f64;

    for node in &net.nodes {
        let t_node = node_temps.get(&node.id).copied().unwrap_or(f64::NAN);
        let t_src = opts
            .source_temperatures_c
            .get(&node.id)
            .copied()
            .unwrap_or(default_source_temp_c);
        let h_pipe_in = nodal_pipe_h_in_w.get(&node.id).copied().unwrap_or(f64::NAN);
        let h_pipe_out = nodal_pipe_h_out_w
            .get(&node.id)
            .copied()
            .unwrap_or(f64::NAN);
        let q_net = nodal_net_q_m3_s.get(&node.id).copied().unwrap_or(f64::NAN);

        match node.hydraulic {
            HydraulicNodeKind::Junction { demand_m3_s } => {
                let (h_ext_in, h_ext_out) = if demand_m3_s < 0.0 {
                    (rho * (-demand_m3_s) * cp * (t_src - t_amb), 0.0)
                } else if demand_m3_s > 0.0 {
                    (0.0, rho * demand_m3_s * cp * (t_node - t_amb))
                } else {
                    (0.0, 0.0)
                };

                total_enthalpy_in_w += h_ext_in;
                total_enthalpy_out_w += h_ext_out;

                let nodal_res_w = ((h_pipe_in + h_ext_in) - (h_pipe_out + h_ext_out)).abs();
                if nodal_res_w.is_nan() || nodal_res_w > max_nodal_enthalpy_residual_w {
                    max_nodal_enthalpy_residual_w = nodal_res_w;
                }
            }
            HydraulicNodeKind::Reservoir { .. } | HydraulicNodeKind::Tank { .. } => {
                if q_net < 0.0 {
                    let h_ext_in = rho * (-q_net) * cp * (t_src - t_amb);
                    total_enthalpy_in_w += h_ext_in;
                } else if q_net > 0.0 {
                    let h_ext_out = rho * q_net * cp * (t_node - t_amb);
                    total_enthalpy_out_w += h_ext_out;
                }
            }
        }
    }

    let global_energy_balance_error_w =
        (total_enthalpy_in_w - total_enthalpy_out_w - total_heat_loss_w).abs();

    let all_finite = max_nodal_enthalpy_residual_w.is_finite()
        && max_edge_heat_balance_residual_w.is_finite()
        && global_energy_balance_error_w.is_finite()
        && total_enthalpy_in_w.is_finite()
        && total_enthalpy_out_w.is_finite()
        && total_heat_loss_w.is_finite()
        && nodes.iter().all(|n| {
            n.temperature_c.is_finite()
                && n.external_inflow_kg_s.is_finite()
                && n.external_outflow_kg_s.is_finite()
        })
        && edges.iter().all(|e| {
            e.mass_flow_kg_s.is_finite()
                && e.t_in_c.is_finite()
                && e.t_out_c.is_finite()
                && e.t_mean_c.is_finite()
                && e.outer_surface_temp_c.is_finite()
                && e.heat_loss_w.is_finite()
                && e.u_a_per_m_w_m_k.is_finite()
        });

    let scale_w = total_enthalpy_in_w
        .abs()
        .max(total_enthalpy_out_w.abs())
        .max(total_heat_loss_w.abs())
        .max(1.0);
    let cert_tol_w = 1.0e-2_f64.max(1.0e-6 * scale_w);

    // A thermal result is only as good as the flows it was computed from: its own
    // balances can close exactly on an unconverged or uncertified hydraulic solution.
    let hydraulics_certified = hydraulics.converged && hydraulics.certificate.certified;

    let certified = converged
        && hydraulics_certified
        && all_finite
        && max_nodal_enthalpy_residual_w <= cert_tol_w
        && max_edge_heat_balance_residual_w <= cert_tol_w
        && global_energy_balance_error_w <= cert_tol_w;

    ThermalCertificate {
        certified,
        max_nodal_enthalpy_residual_w,
        max_edge_heat_balance_residual_w,
        global_energy_balance_error_w,
        total_enthalpy_in_w,
        total_enthalpy_out_w,
        total_heat_loss_w,
        solver_backend,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use piping_hydraulics::{
        solve_hydraulics, EdgeHydraulicResult, HydraulicCertificate, HydraulicOptions,
        NodeHydraulicResult,
    };
    use piping_ir::{Fluid, PipingNode, SupportKind};

    fn make_node(id: NodeId, pos: [f64; 3], hydraulic: HydraulicNodeKind) -> PipingNode {
        PipingNode {
            id,
            name: Some(format!("N{id}")),
            position: pos,
            hydraulic,
            support: SupportKind::Anchor,
            imposed_displacement_m: None,
            external_load_kn: None,
        }
    }

    fn make_pipe_edge(
        id: EdgeId,
        from: NodeId,
        to: NodeId,
        dn: u32,
        insulation_thickness_m: f64,
        material: &str,
    ) -> PipingEdge {
        PipingEdge {
            hydraulic_data: Default::default(),
            id,
            name: Some(format!("P{id}")),
            from,
            to,
            kind: EdgeKind::Pipe {
                dn,
                schedule: "40".into(),
                roughness_m: 4.5e-5,
                minor_loss_k: 0.0,
                bend_radius_m: None,
                insulation_thickness_m,
                insulation_density_kg_m3: if insulation_thickness_m > 0.0 {
                    130.0
                } else {
                    0.0
                },
            },
            material: material.into(),
        }
    }

    fn make_network(
        name: &str,
        fluid: Fluid,
        op_temp_c: f64,
        nodes: Vec<PipingNode>,
        edges: Vec<PipingEdge>,
    ) -> PipingNetwork {
        let mut materials = BTreeMap::new();
        materials.insert("a106".into(), MaterialSpec::a106_gr_b());
        materials.insert("tp316".into(), MaterialSpec::a312_tp316());
        PipingNetwork {
            version: 1,
            name: name.into(),
            install_temperature_c: 21.0,
            fluid,
            materials,
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Normal Operating".into(),
                temperature_c: op_temp_c,
                pressure_pa: 1_000_000.0,
                cycles: 7_000,
            }],
            nodes,
            edges,
            stress_data: Default::default(),
            obstacles: Vec::new(),
        }
    }

    #[test]
    fn insulated_vs_bare_pipe_heat_loss_and_surface_touch_safety() {
        let q_flow = 0.02;
        let nodes = vec![
            make_node(
                1,
                [0.0, 0.0, 0.0],
                HydraulicNodeKind::Reservoir { total_head_m: 40.0 },
            ),
            make_node(
                2,
                [60.0, 0.0, 0.0],
                HydraulicNodeKind::Junction {
                    demand_m3_s: q_flow,
                },
            ),
        ];

        let net_bare = make_network(
            "bare-dn150-hot-water",
            Fluid::hot_water_150c(),
            150.0,
            nodes.clone(),
            vec![make_pipe_edge(1, 1, 2, 150, 0.0, "a106")],
        );
        let net_ins = make_network(
            "insulated-dn150-hot-water",
            Fluid::hot_water_150c(),
            150.0,
            nodes,
            vec![make_pipe_edge(1, 1, 2, 150, 0.050, "a106")],
        );

        let hyd_bare = solve_hydraulics(&net_bare, &HydraulicOptions::default())
            .expect("bare hydraulics must succeed");
        let hyd_ins = solve_hydraulics(&net_ins, &HydraulicOptions::default())
            .expect("insulated hydraulics must succeed");

        let opts = ThermalOptions::default();
        let res_bare = solve_thermal(&net_bare, &hyd_bare, &opts).expect("bare thermal solve");
        let res_ins = solve_thermal(&net_ins, &hyd_ins, &opts).expect("insulated thermal solve");

        assert!(res_bare.converged && res_bare.certificate.certified);
        assert!(res_ins.converged && res_ins.certificate.certified);

        // Bare 150 C pipe is a severe burn hazard (> 60 C OSHA / ISO 13732-1 threshold)
        let e_bare = &res_bare.edges[0];
        assert!(!e_bare.touch_safe);
        assert!(e_bare.outer_surface_temp_c > 120.0);
        assert_eq!(res_bare.burn_hazard_edges, vec![1]);

        // 50 mm mineral wool slashes heat loss by > 80% and brings touch temperature safely < 60 C
        let e_ins = &res_ins.edges[0];
        assert!(e_ins.touch_safe);
        assert!(
            e_ins.outer_surface_temp_c < 60.0,
            "expected insulated surface < 60 C, got {}",
            e_ins.outer_surface_temp_c
        );
        assert!(res_ins.burn_hazard_edges.is_empty());
        assert!(
            res_ins.total_heat_loss_kw < 0.20 * res_bare.total_heat_loss_kw,
            "expected >80% heat loss reduction: bare={} kW, insulated={} kW",
            res_bare.total_heat_loss_kw,
            res_ins.total_heat_loss_kw
        );

        // Verify austenitic stainless A312* automatic 16 W/(m·K) wall conductivity vs 45 W/(m·K)
        let ss_edge = make_pipe_edge(2, 1, 2, 150, 0.0, "tp316");
        assert!((pipe_wall_conductivity_for_edge(&net_bare, &net_bare.edges[0], &opts) - 45.0).abs() < 1e-12);
        assert!((pipe_wall_conductivity_for_edge(&net_bare, &ss_edge, &opts) - 16.0).abs() < 1e-12);

        // JSON round-trip check
        let json = serde_json::to_string(&res_ins).expect("serialize ThermalResult");
        let decoded: ThermalResult = serde_json::from_str(&json).expect("deserialize ThermalResult");
        assert_eq!(res_ins, decoded);
    }

    #[test]
    fn single_pipe_matches_exact_analytical_ntu_exponential_decay() {
        let length_m = 200.0;
        let q_flow = 0.004;
        let t_src = 135.0;
        let t_amb = 15.0;
        let wind_m_s = 3.0;
        let t_ins = 0.030;

        let net = make_network(
            "analytical-single-pipe",
            Fluid::hot_water_150c(),
            t_src,
            vec![
                make_node(
                    1,
                    [0.0, 0.0, 0.0],
                    HydraulicNodeKind::Reservoir { total_head_m: 35.0 },
                ),
                make_node(
                    2,
                    [length_m, 0.0, 0.0],
                    HydraulicNodeKind::Junction {
                        demand_m3_s: q_flow,
                    },
                ),
            ],
            vec![make_pipe_edge(1, 1, 2, 100, t_ins, "a106")],
        );

        let hyd =
            solve_hydraulics(&net, &HydraulicOptions::default()).expect("hydraulics must succeed");
        let opts = ThermalOptions {
            ambient_temperature_c: t_amb,
            wind_speed_m_s: wind_m_s,
            ..ThermalOptions::default()
        };

        let res = solve_thermal(&net, &hyd, &opts).expect("thermal solve must succeed");
        assert!(res.converged);
        assert_eq!(res.iterations, 1);
        assert!(res.certificate.certified);

        // Independent textbook calculation from first principles
        let dims = lookup_pipe(100, "40").unwrap();
        let d_i = dims.id_m;
        let d_o = dims.od_m;
        let d_ext = d_o + 2.0 * t_ins;
        let rho = net.fluid.density_kg_m3;
        let mu = net.fluid.dynamic_viscosity_pa_s;
        let cp = opts.fluid_specific_heat_j_kg_k;
        let k_f = opts.fluid_thermal_conductivity_w_m_k;

        let q_solved = hyd.edges[0].flow_m3_s;
        let m_dot = rho * q_solved;
        let v = q_solved / dims.area_bore_m2;
        let re_i = rho * v * d_i / mu;
        let pr_i = cp * mu / k_f;
        let nu_i = 0.023 * re_i.powf(0.8) * pr_i.powf(0.35);
        let h_i = nu_i * k_f / d_i;
        let r_i = 1.0 / (PI * d_i * h_i);
        let r_wall = (d_o / d_i).ln() / (2.0 * PI * opts.pipe_wall_conductivity_w_m_k);
        let r_ins = (d_ext / d_o).ln() / (2.0 * PI * opts.insulation_conductivity_w_m_k);

        let (k_air, nu_air, pr_air) = dry_air_properties(t_amb);
        let re_ext = wind_m_s * d_ext / nu_air;
        let nu_ext = external_nusselt_churchill_bernstein(re_ext, pr_air);
        let h_conv = (nu_ext * k_air / d_ext).max(NATURAL_CONVECTION_FLOOR_W_M2_K);
        let h_rad = 4.0
            * opts.surface_emissivity
            * STEFAN_BOLTZMANN_W_M2_K4
            * (t_amb + KELVIN_OFFSET).powi(3);
        let r_ext = 1.0 / (PI * d_ext * (h_conv + h_rad));
        let r_tot = r_i + r_wall + r_ins + r_ext;
        let ua_per_m = 1.0 / r_tot;

        let ntu = length_m / (m_dot * cp * r_tot);
        let t_out_exact = t_amb + (t_src - t_amb) * (-ntu).exp();
        let lmtd = ((t_src - t_amb) - (t_out_exact - t_amb))
            / ((t_src - t_amb) / (t_out_exact - t_amb)).ln();
        let t_mean_exact = t_amb + lmtd;
        let q_loss_exact = m_dot * cp * (t_src - t_out_exact);
        let t_surf_exact = t_amb + ((t_mean_exact - t_amb) / r_tot) * r_ext;

        let e = &res.edges[0];
        assert!((e.u_a_per_m_w_m_k - ua_per_m).abs() < 1e-12);
        assert!((e.t_in_c - t_src).abs() < 1e-12);
        assert!((e.t_out_c - t_out_exact).abs() < 1e-11);
        assert!((e.t_mean_c - t_mean_exact).abs() < 1e-11);
        assert!((e.heat_loss_w - q_loss_exact).abs() < 1e-9);
        assert!((e.outer_surface_temp_c - t_surf_exact).abs() < 1e-11);
        assert!((res.nodes[1].temperature_c - t_out_exact).abs() < 1e-11);

        let mean_map = res.edge_mean_temperatures_c();
        assert_eq!(mean_map.get(&1).copied(), Some(e.t_mean_c));
    }

    #[test]
    fn y_junction_mixing_conserves_enthalpy_and_certifies_global_energy_balance() {
        // Reservoir 1 (hot, 140 C) and Reservoir 2 (warm, 45 C, with reverse-defined edge 3 -> 2
        // to also exercise negative flow orientation to -> from!) merge at interior Junction 3
        // and discharge through trunk pipe 3 -> 4 to consumer Junction 4.
        let net = make_network(
            "y-junction-mixing",
            Fluid::water_20c(),
            140.0,
            vec![
                make_node(
                    1,
                    [0.0, 20.0, 0.0],
                    HydraulicNodeKind::Reservoir { total_head_m: 45.0 },
                ),
                make_node(
                    2,
                    [0.0, -20.0, 0.0],
                    HydraulicNodeKind::Reservoir { total_head_m: 44.8 },
                ),
                make_node(
                    3,
                    [40.0, 0.0, 0.0],
                    HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                ),
                make_node(
                    4,
                    [120.0, 0.0, 0.0],
                    HydraulicNodeKind::Junction { demand_m3_s: 0.04 },
                ),
            ],
            vec![
                make_pipe_edge(1, 1, 3, 150, 0.025, "a106"),
                // Defined 3 -> 2 so flow from Reservoir 2 to Junction 3 has flow_m3_s < 0!
                make_pipe_edge(2, 3, 2, 150, 0.025, "a106"),
                make_pipe_edge(3, 3, 4, 200, 0.040, "a106"),
            ],
        );

        let hyd =
            solve_hydraulics(&net, &HydraulicOptions::default()).expect("hydraulics must succeed");
        assert!(hyd.edges[0].flow_m3_s > 0.0);
        assert!(hyd.edges[1].flow_m3_s < 0.0); // fluid flows 2 -> 3!
        assert!(hyd.edges[2].flow_m3_s > 0.0);

        let mut source_temperatures_c = BTreeMap::new();
        source_temperatures_c.insert(1, 140.0);
        source_temperatures_c.insert(2, 45.0);
        let opts = ThermalOptions {
            source_temperatures_c,
            ..ThermalOptions::default()
        };

        let res = solve_thermal(&net, &hyd, &opts).expect("Y-junction thermal solve");
        assert!(res.converged);
        assert!(res.certificate.certified);
        assert!(res.certificate.max_nodal_enthalpy_residual_w < 1e-6);
        assert!(res.certificate.max_edge_heat_balance_residual_w < 1e-6);
        assert!(res.certificate.global_energy_balance_error_w < 1e-6);

        // Verify exact enthalpy-weighted mixing at interior Junction 3
        let m1 = res.edges[0].mass_flow_kg_s.abs();
        let m2 = res.edges[1].mass_flow_kg_s.abs();
        let expected_t3 = (m1 * res.edges[0].t_out_c + m2 * res.edges[1].t_out_c) / (m1 + m2);
        let solved_t3 = res.nodes[2].temperature_c;
        assert!((solved_t3 - expected_t3).abs() < 1e-11);
        assert!(solved_t3 > 45.0 && solved_t3 < 140.0);

        // Edge 2 (defined 3 -> 2 with negative flow) must have t_in_c = 45 C (Node 2)
        assert!((res.edges[1].t_in_c - 45.0).abs() < 1e-12);
        // Trunk edge 3 -> 4 starts at mixed Junction 3 temperature and ends at Node 4 temperature
        assert!((res.edges[2].t_in_c - solved_t3).abs() < 1e-12);
        assert!((res.edges[2].t_out_c - res.nodes[3].temperature_c).abs() < 1e-12);

        // Independent global First-Law check in absolute Celsius enthalpy: sum(m_in cp T_src) - m_out cp T_4 == sum(q_loss)
        let cp = opts.fluid_specific_heat_j_kg_k;
        let m_out = res.nodes[3].external_outflow_kg_s;
        let q_in_abs = m1 * cp * 140.0 + m2 * cp * 45.0;
        let q_out_abs = m_out * cp * res.nodes[3].temperature_c;
        let q_loss_sum: f64 = res.edges.iter().map(|e| e.heat_loss_w).sum();
        assert!((q_in_abs - q_out_abs - q_loss_sum).abs() < 1e-5);
    }

    #[test]
    fn stagnant_dead_leg_equilibrates_to_ambient_without_nan() {
        let t_amb = 18.0;
        let net = make_network(
            "stagnant-dead-leg",
            Fluid::hot_water_150c(),
            160.0,
            vec![
                make_node(
                    1,
                    [0.0, 0.0, 0.0],
                    HydraulicNodeKind::Reservoir { total_head_m: 30.0 },
                ),
                make_node(
                    2,
                    [25.0, 0.0, 0.0],
                    HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                ),
                make_node(
                    3,
                    [60.0, 0.0, 0.0],
                    HydraulicNodeKind::Junction { demand_m3_s: 0.025 },
                ),
                // Dead-leg branch stub ending at zero-demand Junction 4
                make_node(
                    4,
                    [25.0, 15.0, 0.0],
                    HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                ),
            ],
            vec![
                make_pipe_edge(1, 1, 2, 150, 0.040, "a106"),
                make_pipe_edge(2, 2, 3, 150, 0.040, "a106"),
                make_pipe_edge(3, 2, 4, 80, 0.0, "a106"),
            ],
        );

        let hyd =
            solve_hydraulics(&net, &HydraulicOptions::default()).expect("hydraulics must succeed");
        let opts = ThermalOptions {
            ambient_temperature_c: t_amb,
            ..ThermalOptions::default()
        };

        let res = solve_thermal(&net, &hyd, &opts).expect("dead-leg thermal solve");
        assert!(res.converged);
        assert!(res.certificate.certified);

        // Ensure zero NaNs across all nodes and edges
        for n in &res.nodes {
            assert!(n.temperature_c.is_finite());
        }
        for e in &res.edges {
            assert!(e.t_in_c.is_finite());
            assert!(e.t_out_c.is_finite());
            assert!(e.t_mean_c.is_finite());
            assert!(e.outer_surface_temp_c.is_finite());
            assert!(e.heat_loss_w.is_finite());
            assert!(e.u_a_per_m_w_m_k.is_finite() && e.u_a_per_m_w_m_k > 0.0);
        }

        // Dead-leg edge 3 and dead-end Node 4 equilibrate to ambient temperature
        let dead_edge = &res.edges[2];
        let dead_node = &res.nodes[3];
        assert_eq!(dead_edge.mass_flow_kg_s, 0.0);
        assert!((dead_edge.t_out_c - t_amb).abs() < 1e-12);
        assert!((dead_edge.t_mean_c - t_amb).abs() < 1e-12);
        assert!((dead_edge.outer_surface_temp_c - t_amb).abs() < 1e-12);
        assert_eq!(dead_edge.heat_loss_w, 0.0);
        assert!(dead_edge.touch_safe);
        assert!((dead_node.temperature_c - t_amb).abs() < 1e-12);
    }

    #[test]
    fn recirculating_loop_converges_and_certifies_energy_balance() {
        // Reservoir 1 feeds 0.01 m3/s into Node 2; a recirculation loop 2 -> 3 -> 2
        // carries 0.03 m3/s forward (2 -> 3) and 0.02 m3/s recycle (3 -> 2), while
        // 0.01 m3/s leaves at Node 3 -> Node 4 (consumer demand = 0.01 m3/s).
        let net = make_network(
            "recirculating-loop",
            Fluid::water_20c(),
            110.0,
            vec![
                make_node(
                    1,
                    [0.0, 0.0, 0.0],
                    HydraulicNodeKind::Reservoir { total_head_m: 30.0 },
                ),
                make_node(
                    2,
                    [10.0, 0.0, 0.0],
                    HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                ),
                make_node(
                    3,
                    [50.0, 0.0, 0.0],
                    HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                ),
                make_node(
                    4,
                    [70.0, 0.0, 0.0],
                    HydraulicNodeKind::Junction { demand_m3_s: 0.01 },
                ),
            ],
            vec![
                make_pipe_edge(1, 1, 2, 100, 0.025, "a106"),
                make_pipe_edge(2, 2, 3, 150, 0.025, "a106"),
                make_pipe_edge(3, 3, 2, 100, 0.025, "a106"),
                make_pipe_edge(4, 3, 4, 100, 0.025, "a106"),
            ],
        );

        let hyd = HydraulicResult {
            reference_fluid: None,
            converged: true,
            iterations: 5,
            nodes: vec![
                NodeHydraulicResult {
                    node_id: 1,
                    total_head_m: 30.0,
                    elevation_m: 0.0,
                    pressure_head_m: 30.0,
                    pressure_pa: 293_000.0,
                    net_outflow_m3_s: -0.01,
                },
                NodeHydraulicResult {
                    node_id: 2,
                    total_head_m: 29.0,
                    elevation_m: 0.0,
                    pressure_head_m: 29.0,
                    pressure_pa: 283_000.0,
                    net_outflow_m3_s: 0.0,
                },
                NodeHydraulicResult {
                    node_id: 3,
                    total_head_m: 28.0,
                    elevation_m: 0.0,
                    pressure_head_m: 28.0,
                    pressure_pa: 273_000.0,
                    net_outflow_m3_s: 0.0,
                },
                NodeHydraulicResult {
                    node_id: 4,
                    total_head_m: 27.0,
                    elevation_m: 0.0,
                    pressure_head_m: 27.0,
                    pressure_pa: 263_000.0,
                    net_outflow_m3_s: 0.01,
                },
            ],
            edges: vec![
                EdgeHydraulicResult {
                    edge_id: 1,
                    flow_m3_s: 0.01,
                    velocity_m_s: 1.2,
                    reynolds: 1.2e5,
                    friction_factor: 0.018,
                    head_loss_m: 1.0,
                    npsh_available_m: None,
                    npsh_margin_m: None,
                    valve: None,
                    fluid_state: None,
                    isolation_dp_pa: None,
                    parabolic_pump: None,
                    minor_loss_head_m: None,
                    minor_loss_k: None,
                    pump: None,
                },
                EdgeHydraulicResult {
                    edge_id: 2,
                    flow_m3_s: 0.03,
                    velocity_m_s: 1.6,
                    reynolds: 2.4e5,
                    friction_factor: 0.017,
                    head_loss_m: 1.0,
                    npsh_available_m: None,
                    npsh_margin_m: None,
                    valve: None,
                    fluid_state: None,
                    isolation_dp_pa: None,
                    parabolic_pump: None,
                    minor_loss_head_m: None,
                    minor_loss_k: None,
                    pump: None,
                },
                EdgeHydraulicResult {
                    edge_id: 3,
                    flow_m3_s: 0.02,
                    velocity_m_s: 2.4,
                    reynolds: 2.4e5,
                    friction_factor: 0.018,
                    head_loss_m: -1.0,
                    npsh_available_m: None,
                    npsh_margin_m: None,
                    valve: None,
                    fluid_state: None,
                    isolation_dp_pa: None,
                    parabolic_pump: None,
                    minor_loss_head_m: None,
                    minor_loss_k: None,
                    pump: None,
                },
                EdgeHydraulicResult {
                    edge_id: 4,
                    flow_m3_s: 0.01,
                    velocity_m_s: 1.2,
                    reynolds: 1.2e5,
                    friction_factor: 0.018,
                    head_loss_m: 1.0,
                    npsh_available_m: None,
                    npsh_margin_m: None,
                    valve: None,
                    fluid_state: None,
                    isolation_dp_pa: None,
                    parabolic_pump: None,
                    minor_loss_head_m: None,
                    minor_loss_k: None,
                    pump: None,
                },
            ],
            certificate: HydraulicCertificate {
                certified: true,
                max_mass_residual_m3_s: 0.0,
                max_energy_residual_m: 0.0,
                global_mass_balance_error_m3_s: 0.0,
                max_closed_link_flow_m3_s: 0.0,
                solver_backend: "synthetic_recirc".into(),
                valves: Vec::new(),
            },
            warnings: Vec::new(),
        };

        let res = solve_thermal(&net, &hyd, &ThermalOptions::default())
            .expect("recirculating thermal solve");
        assert!(res.converged);
        assert!(res.certificate.certified);
        assert!(res.certificate.max_nodal_enthalpy_residual_w < 1e-6);
        assert!(res.certificate.global_energy_balance_error_w < 1e-6);
        // Node 2 mixes fresh hot feed (~110 C) with cooled recycle (< Node 2 temp)
        assert!(res.nodes[1].temperature_c < res.edges[0].t_out_c);
        assert!(res.nodes[1].temperature_c > 20.0);
    }

    /// Thermal results are computed from the hydraulic flows, so they cannot be
    /// certified on top of hydraulics that did not converge or did not certify. A
    /// one-iteration hydraulic solve (energy residual of metres) used to give
    /// `converged: true, certified: true` here with only a warning.
    #[test]
    fn thermal_is_not_certified_on_unconverged_hydraulics() {
        let net = make_network(
            "unconverged-hydraulics",
            Fluid::hot_water_150c(),
            120.0,
            vec![
                make_node(1, [0.0, 0.0, 0.0], HydraulicNodeKind::Reservoir { total_head_m: 40.0 }),
                make_node(2, [100.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                make_node(3, [200.0, 30.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                make_node(4, [200.0, -30.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.0 }),
                make_node(5, [300.0, 0.0, 0.0], HydraulicNodeKind::Junction { demand_m3_s: 0.02 }),
            ],
            vec![
                make_pipe_edge(1, 1, 2, 150, 0.03, "a106"),
                make_pipe_edge(2, 2, 3, 100, 0.03, "a106"),
                make_pipe_edge(3, 3, 5, 100, 0.03, "a106"),
                make_pipe_edge(4, 2, 4, 80, 0.03, "a106"),
                make_pipe_edge(5, 4, 5, 80, 0.03, "a106"),
            ],
        );

        let hyd = solve_hydraulics(
            &net,
            &HydraulicOptions {
                max_iterations: 1,
                ..HydraulicOptions::default()
            },
        )
        .expect("one-iteration hydraulics");
        assert!(!hyd.converged);
        assert!(!hyd.certificate.certified);

        let res = solve_thermal(&net, &hyd, &ThermalOptions::default()).expect("thermal solve");
        // The thermal solver itself converges on the flows it was given ...
        assert!(res.converged);
        // ... but the result rests on an unconverged hydraulic solution.
        assert!(
            !res.certificate.certified,
            "thermal must not certify on unconverged hydraulics"
        );
        assert!(
            res.warnings.iter().any(|w| w.contains("not certified")),
            "missing warning: {:?}",
            res.warnings
        );

        // With converged, certified hydraulics the same network certifies.
        let hyd = solve_hydraulics(&net, &HydraulicOptions::default()).expect("hydraulics");
        assert!(hyd.converged && hyd.certificate.certified);
        let res = solve_thermal(&net, &hyd, &ThermalOptions::default()).expect("thermal solve");
        assert!(res.converged && res.certificate.certified);
    }
}
