//! Todini–Pilati Global Gradient Algorithm (GGA) for steady-state pipe network
//! hydraulics using sparse Cholesky factorization from `dedaliano_engine::linalg`
//! with dense LU fallback.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::rc::Rc;

use dedaliano_engine::linalg::{
    lu_solve, numeric_cholesky, sparse_cholesky_solve, symbolic_cholesky, CscMatrix,
    SymbolicCholesky,
};
use piping_ir::pumps::TabulatedPumpCurve;
use piping_ir::units::{head_m_to_pa, ATM_PA, GRAVITY};
use piping_ir::{
    lookup_pipe, EdgeId, EdgeKind, HydraulicNodeKind, NodeId, PipingNetwork, PumpCurve,
    ValveControl, ValveFlowCoeff, ValveType, DEFAULT_LIQUID_FF, VALVE_SG_REFERENCE_DENSITY_KG_M3,
};
use serde::{Deserialize, Serialize};

use crate::certificate::{verify_hydraulics, HydraulicCertificate};
use crate::friction::darcy_friction_and_deriv;
use crate::process::{EdgeFluidState, EdgeProcess, FluidField};

const PIPE_DERIV_FLOOR: f64 = 1e-9;
const PUMP_DERIV_FLOOR: f64 = 1e-6;
/// Linear resistance (m per m3/s) of a closed link: closed valves and shut pumps.
/// It keeps the link in the Schur complement with a negligible conductance, as
/// EPANET does with `CBIG`; the certificate then requires |q| ~ 0 on every one.
const CLOSED_LINK_RESISTANCE: f64 = 1e12;
/// Weight of the head constraint an ACTIVE PRV (PSV) puts on its downstream (upstream)
/// node, relative to that node's own diagonal in the Schur complement: EPANET's `CBIG`
/// trick (`prvcoeff`), scaled so it dominates whatever the conductances are.
const HEAD_CONSTRAINT_WEIGHT: f64 = 1e8;
/// Status changes one control or check valve may make before its status is frozen.
/// A frozen valve whose rule still wants a change at the final solution makes the
/// result non-converged (status cycling), never silently accepted.
const MAX_VALVE_STATUS_CHANGES: u32 = 8;
/// Floors of the head and flow tolerances of the valve status rules. EPANET uses
/// Htol = 0.0005 ft and Qtol = 0.0001 cfs; these are tighter so that a status the
/// solver accepts also passes the certificate (1e-6 m, 1e-8 m3/s).
const STATUS_HEAD_TOL_FLOOR_M: f64 = 1e-7;
/// Status checks before convergence follow EPANET's schedule (`hydsolver.c`): PRVs and
/// PSVs every iteration (`valvestatus`), check valves and FCVs every
/// `VALVE_CHECK_FREQ` iterations up to iteration `VALVE_MAX_CHECK` (EPANET's
/// `CheckFreq`/`MaxCheck` defaults), all of them again on each converged solution.
/// Unlike EPANET's default (DampLimit = 0) the mid-iteration checks wait until the
/// relative flow change sum|dq|/sum|q| is at most `VALVE_STATUS_RELERR`, as EPANET does
/// when DampLimit is set: on the first, far-from-converged Newton iterates the rules
/// made a PSV flip eight times in the EPANET comparison network.
const VALVE_CHECK_FREQ: usize = 2;
const VALVE_MAX_CHECK: usize = 10;
const VALVE_STATUS_RELERR: f64 = 0.1;
const STATUS_FLOW_TOL_FLOOR_M3_S: f64 = 1e-9;
const BACKEND_SPARSE_CHOL: &str = "dedaliano_engine::linalg::sparse_cholesky";
const BACKEND_DENSE_LU: &str = "dense_lu";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct HydraulicOptions {
    pub max_iterations: usize,
    pub head_tolerance_m: f64,
    pub flow_tolerance_m3_s: f64,
    pub min_pressure_pa: f64,
    /// Evaluate the fluid model with a fixed liquid state per edge.
    pub use_fluid_properties: bool,
    /// Operating condition ID. Defaults to the first condition when available.
    pub condition_id: Option<String>,
    /// Overrides the condition's temperature for edges without their own value.
    pub temperature_c: Option<f64>,
    /// Overrides the condition's gauge pressure plus atmosphere.
    pub pressure_abs_pa: Option<f64>,
    /// Bulk temperatures from a thermal solution, keyed by edge ID.
    /// An explicit edge hydraulic temperature takes precedence.
    #[serde(skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "piping_ir::model::deserialize_id_map")]
    pub edge_temperatures_c: BTreeMap<EdgeId, f64>,
    /// Return the minor-loss breakdown even for models using only a numeric K.
    pub include_loss_details: bool,
}

impl Default for HydraulicOptions {
    fn default() -> Self {
        Self {
            max_iterations: 100,
            head_tolerance_m: 1e-8,
            flow_tolerance_m3_s: 1e-10,
            min_pressure_pa: 0.0,
            use_fluid_properties: false,
            condition_id: None,
            temperature_c: None,
            pressure_abs_pa: None,
            edge_temperatures_c: BTreeMap::new(),
            include_loss_details: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NodeHydraulicResult {
    pub node_id: NodeId,
    pub total_head_m: f64,
    pub elevation_m: f64,
    pub pressure_head_m: f64,
    pub pressure_pa: f64,
    pub net_outflow_m3_s: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EdgeHydraulicResult {
    pub edge_id: EdgeId,
    pub flow_m3_s: f64,
    pub velocity_m_s: f64,
    pub reynolds: f64,
    pub friction_factor: f64,
    /// Signed head drop on the nodal reference basis, including the elevation
    /// correction for edges with a different liquid density.
    pub head_loss_m: f64,
    /// From-to differential excluding hydrostatic lift. Control valves carry
    /// the same quantity in ValveEdgeResult instead.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub isolation_dp_pa: Option<f64>,
    /// Parabolic pump head before fitting losses and density conversion.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parabolic_pump: Option<ParabolicPumpPoint>,
    pub npsh_available_m: Option<f64>,
    pub npsh_margin_m: Option<f64>,
    /// Status and control quantities of a valve edge with `control`; absent for
    /// pipes, pumps and plain open/closed valves.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub valve: Option<ValveEdgeResult>,
    /// Signed losses in metres of the local liquid, including a legacy K if present.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub minor_loss_head_m: Option<f64>,
    /// Effective K on the edge velocity basis. Undefined at zero flow.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub minor_loss_k: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fluid_state: Option<EdgeFluidState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pump: Option<PumpOperatingPoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ParabolicPumpPoint {
    pub closed: bool,
    /// No delivered head for a shut pump. Signed for operation beyond runout.
    pub head_m: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PumpOperatingPoint {
    pub flow_m3_s: f64,
    /// Developed pump head (excludes fittings on the link).
    pub head_m: Option<f64>,
    pub efficiency: Option<f64>,
    pub bep_flow_m3_s: f64,
    pub bep_percent: Option<f64>,
    pub npsh_required_m: Option<f64>,
    pub npsh_available_m: f64,
    pub npsh_margin_m: Option<f64>,
    pub closed: bool,
    pub outside_rated_flow: bool,
}

/// Status of a valve with control, as in EPANET: ACTIVE means the valve is throttling
/// to hold its setpoint (PRV, PSV, FCV); OPEN is fully open (its open resistance);
/// CLOSED carries no flow.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ValveStatus {
    Open,
    Active,
    Closed,
}

/// Per-valve result of a valve edge with `control`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ValveEdgeResult {
    pub valve_type: ValveType,
    pub status: ValveStatus,
    /// Signed from-to pressure drop after subtracting the hydrostatic
    /// contribution of the local liquid. Equals p_from − p_to at equal elevations.
    pub dp_pa: f64,
    /// PRV/PSV pressure setpoint (Pa gauge).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub setpoint_pa: Option<f64>,
    /// Pressure of the node a PRV (downstream) or PSV (upstream) controls, Pa gauge.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub controlled_pressure_pa: Option<f64>,
    /// `controlled_pressure_pa − setpoint_pa`: ~0 when ACTIVE; for an OPEN PRV the
    /// (negative) shortfall, for an OPEN PSV the (positive) margin.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub control_residual_pa: Option<f64>,
    /// FCV flow setpoint (m3/s, from → to).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub setpoint_m3_s: Option<f64>,
    /// FCV `flow − setpoint` (m3/s): ~0 when ACTIVE, negative when the valve is OPEN
    /// because the available head cannot pass the setpoint.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub control_residual_m3_s: Option<f64>,
    /// US Cv a valve would need to pass this flow with this pressure drop
    /// (incompressible, non-choked relation); absent without flow or drop.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub equivalent_cv: Option<f64>,
    /// Choked-flow flag: Δp > F_L²·(P1 − F_F·Pv), P1 the absolute pressure upstream
    /// in the flow direction. Absent when F_L is not given (the check is not made).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub choked: Option<bool>,
    /// The choking pressure drop F_L²·(P1 − F_F·Pv), Pa, when F_L is given.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub choked_dp_limit_pa: Option<f64>,
    /// Status changes the solver made on this valve.
    pub status_changes: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HydraulicResult {
    /// State used for nodal pressure conversions when modelling fluid properties.
    /// Local overrides, including thermal temperatures, remain on the edges.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reference_fluid: Option<EdgeFluidState>,
    pub converged: bool,
    pub iterations: usize,
    pub nodes: Vec<NodeHydraulicResult>,
    pub edges: Vec<EdgeHydraulicResult>,
    pub certificate: HydraulicCertificate,
    pub warnings: Vec<String>,
}

enum CompiledEdgeKind {
    Pipe {
        length_m: f64,
        roughness_m: f64,
        minor_loss_k: f64,
    },
    Pump {
        curve: PumpCurve,
        table: Option<TabulatedPumpCurve>,
        suction_area_m2: f64,
        /// Shut because the head across it exceeds its shutoff head: like EPANET
        /// (`XHEAD`), a pump never runs backwards, its check valve holds instead.
        closed: bool,
    },
    Valve {
        minor_loss_k: f64,
        open: bool,
    },
    /// A valve edge with `control`. Plain valves keep `Valve`, so their arithmetic
    /// is untouched.
    ControlValve(ControlValveState),
}

struct ControlValveState {
    control: ValveControl,
    /// Open resistance r, h = r·Q·|Q| (K on the bore velocity head plus Cv/Kv).
    r_open: f64,
    status: ValveStatus,
    /// The status never changes: `open: false`, or a throttle valve.
    fixed: bool,
    /// PRV: downstream, PSV: upstream total-head setpoint (m).
    head_setpoint_m: f64,
    /// FCV flow setpoint (m3/s).
    flow_setpoint_m3_s: f64,
    status_changes: u32,
}

struct CompiledEdge {
    id: EdgeId,
    from_idx: usize,
    to_idx: usize,
    id_m: f64,
    area_bore_m2: f64,
    process: EdgeProcess,
    kind: CompiledEdgeKind,
}

struct EdgeEval {
    head_loss_m: f64,
    dh_dq: f64,
    velocity_m_s: f64,
    reynolds: f64,
    friction_factor: f64,
}

fn eval_edge(edge: &CompiledEdge, q: f64) -> EdgeEval {
    let mut ev = eval_base_edge(edge, q);
    if !is_closed_link(&edge.kind) && active_valve(&edge.kind).is_none() {
        ev.head_loss_m = edge.process.apply(q, ev.head_loss_m);
        let (_, fitting_slope) = edge.process.fitting_head(q);
        if fitting_slope != 0.0 {
            ev.dh_dq += fitting_slope;
        }
        ev.dh_dq *= edge.process.scale;
    }
    ev
}

fn eval_base_edge(edge: &CompiledEdge, q: f64) -> EdgeEval {
    let rho = edge.process.properties.density_kg_m3;
    let mu = edge.process.properties.dynamic_viscosity_pa_s;
    let area = edge.area_bore_m2;
    let d = edge.id_m;
    let velocity_m_s = q / area;
    let reynolds = (rho * velocity_m_s.abs() * d) / mu;

    match edge.kind {
        CompiledEdgeKind::Pipe {
            length_m,
            roughness_m,
            minor_loss_k,
        } => {
            let (f, df_dre) = darcy_friction_and_deriv(reynolds, roughness_m / d);
            let inv_2ga2 = 1.0 / (2.0 * GRAVITY * area * area);
            let l_over_d = length_m / d;
            let resistance = (f * l_over_d + minor_loss_k) * inv_2ga2;
            let head_loss_m = resistance * q.abs() * q;

            // Exact derivative d/dQ[(f(Re) L/D + K) |Q| Q / (2 g A^2)]
            let slope_f = (2.0 * f + reynolds * df_dre).max(0.5 * f);
            let dh_dq = ((slope_f * l_over_d + 2.0 * minor_loss_k) * inv_2ga2 * q.abs())
                .max(PIPE_DERIV_FLOOR);

            EdgeEval {
                head_loss_m,
                dh_dq,
                velocity_m_s,
                reynolds,
                friction_factor: f,
            }
        }
        CompiledEdgeKind::Valve { minor_loss_k, open } => {
            if open {
                let resistance = minor_loss_k / (2.0 * GRAVITY * area * area);
                let head_loss_m = resistance * q.abs() * q;
                let dh_dq = (2.0 * resistance * q.abs()).max(PIPE_DERIV_FLOOR);
                EdgeEval {
                    head_loss_m,
                    dh_dq,
                    velocity_m_s,
                    reynolds,
                    friction_factor: 0.0,
                }
            } else {
                closed_link_eval(q, velocity_m_s, reynolds)
            }
        }
        CompiledEdgeKind::ControlValve(ref cv) => match cv.status {
            ValveStatus::Closed => closed_link_eval(q, velocity_m_s, reynolds),
            ValveStatus::Open => {
                let head_loss_m = cv.r_open * q.abs() * q;
                let dh_dq = (2.0 * cv.r_open * q.abs()).max(PIPE_DERIV_FLOOR);
                EdgeEval {
                    head_loss_m,
                    dh_dq,
                    velocity_m_s,
                    reynolds,
                    friction_factor: 0.0,
                }
            }
            // An ACTIVE valve has no head-flow relation: its head loss is whatever
            // the heads give (see `edge_residual`). The linear resistance keeps the
            // link in the Schur complement with a negligible conductance, like
            // EPANET's 1/CBIG.
            ValveStatus::Active => EdgeEval {
                head_loss_m: 0.0,
                dh_dq: CLOSED_LINK_RESISTANCE,
                velocity_m_s,
                reynolds,
                friction_factor: 0.0,
            },
        },
        CompiledEdgeKind::Pump { closed: true, .. } => closed_link_eval(q, velocity_m_s, reynolds),
        CompiledEdgeKind::Pump {
            table: Some(ref table),
            closed: false, ..
        } => {
            let p = table.performance(q);
            let head_loss_m = if q >= 0.0 {
                -p.head_m
            } else {
                p.head_m - 2.0 * table.shutoff_head_m()
            };
            EdgeEval { head_loss_m, dh_dq: -p.head_slope, velocity_m_s, reynolds, friction_factor: 0.0 }
        }
        CompiledEdgeKind::Pump {
            curve, closed: false, ..
        } => {
            let r = curve.resistance_coeff();
            // Head gain H_p(Q) = H0 - r Q^2 for Q >= 0; smooth odd extension for Q < 0
            // so h_e(Q) = r |Q| Q - H0 is C1-monotone with dh_e/dQ = 2 r |Q| + floor > 0.
            // The extension only keeps Newton smooth while iterating: a pump that ends up
            // with Q < 0 is shut by `update_pump_status`, so no result runs one backwards.
            let head_loss_m = r * q.abs() * q - curve.shutoff_head_m;
            let dh_dq = 2.0 * r * q.abs() + PUMP_DERIV_FLOOR;
            EdgeEval {
                head_loss_m,
                dh_dq,
                velocity_m_s,
                reynolds,
                friction_factor: 0.0,
            }
        }
    }
}

fn closed_link_eval(q: f64, velocity_m_s: f64, reynolds: f64) -> EdgeEval {
    EdgeEval {
        head_loss_m: CLOSED_LINK_RESISTANCE * q,
        dh_dq: CLOSED_LINK_RESISTANCE,
        velocity_m_s,
        reynolds,
        friction_factor: 0.0,
    }
}

fn is_closed_link(kind: &CompiledEdgeKind) -> bool {
    matches!(
        kind,
        CompiledEdgeKind::Valve { open: false, .. } | CompiledEdgeKind::Pump { closed: true, .. }
    ) || matches!(kind, CompiledEdgeKind::ControlValve(cv) if cv.status == ValveStatus::Closed)
}

fn active_valve(kind: &CompiledEdgeKind) -> Option<&ControlValveState> {
    match kind {
        CompiledEdgeKind::ControlValve(cv) if cv.status == ValveStatus::Active => Some(cv),
        _ => None,
    }
}

/// Residual of an edge's governing equation at (q, H) and its derivative in q.
/// Ordinarily f = h_e(q) + H_to − H_from. An ACTIVE PRV (PSV) replaces it by the head
/// constraint on its downstream (upstream) node, f = H − H_set, and an ACTIVE FCV by
/// its flow setpoint, which the solver imposes exactly (f = 0).
fn edge_residual(edge: &CompiledEdge, ev: &EdgeEval, heads: &[f64]) -> f64 {
    match active_valve(&edge.kind) {
        Some(cv) => match cv.control.valve_type {
            ValveType::Prv => heads[edge.to_idx] - cv.head_setpoint_m,
            ValveType::Psv => heads[edge.from_idx] - cv.head_setpoint_m,
            _ => 0.0,
        },
        None => ev.head_loss_m + heads[edge.to_idx] - heads[edge.from_idx],
    }
}

/// EPANET 2.2 status rules (`hydstatus.c`: `prvstatus`, `psvstatus`, `fcvstatus`,
/// `cvstatus`) for one valve at heads `h1` (from) and `h2` (to) and flow `q`.
/// `hml` is the head loss of the fully open valve at `q`.
///
/// One deliberate difference: an ACTIVE FCV also goes OPEN when the available head
/// is below the open-valve loss at the setpoint (it cannot pass the setpoint fully
/// open), as an ACTIVE PRV does in EPANET; EPANET's FCV only checks h1 < h2.
fn next_valve_status(cv: &ControlValveState, process: EdgeProcess, h1: f64, h2: f64, q: f64, htol: f64, qtol: f64) -> ValveStatus {
    use ValveStatus::{Active, Closed, Open};
    let s = cv.status;
    let hset = cv.head_setpoint_m;
    let hml = process.scale * (cv.r_open * q * q + process.fitting_head(q).0.abs());
    let (h1, h2) = status_heads(cv.control.valve_type, process, h1, h2);
    match cv.control.valve_type {
        ValveType::Throttle => s,
        ValveType::Prv => match s {
            Active if q < -qtol => Closed,
            Active if h1 - hml < hset - htol => Open,
            Open if q < -qtol => Closed,
            Open if h2 >= hset + htol => Active,
            Closed if h1 >= hset + htol && h2 < hset - htol => Active,
            Closed if h1 < hset - htol && h1 > h2 + htol => Open,
            _ => s,
        },
        ValveType::Psv => match s {
            Active if q < -qtol => Closed,
            Active if h2 + hml > hset + htol => Open,
            Open if q < -qtol => Closed,
            Open if h1 < hset - htol => Active,
            Closed if h2 > hset + htol && h1 > h2 + htol => Open,
            Closed if h1 >= hset + htol && h1 > h2 + htol => Active,
            _ => s,
        },
        ValveType::Fcv => {
            let qset = cv.flow_setpoint_m3_s;
            if h1 - h2 < -htol || q < -qtol {
                Open
            } else {
                match s {
                    Active if h1 - h2 < process.scale * (cv.r_open * qset * qset + process.fitting_head(qset).0) - htol => Open,
                    Open if q >= qset + qtol => Active,
                    _ => s,
                }
            }
        }
        ValveType::Check => {
            let dh = h1 - h2;
            if dh.abs() > htol {
                if dh < -htol || q < -qtol {
                    Closed
                } else {
                    Open
                }
            } else if q < -qtol {
                Closed
            } else {
                s
            }
        }
    }
}

pub(crate) fn status_heads(kind: ValveType, process: EdgeProcess, h1: f64, h2: f64) -> (f64, f64) {
    if process.scale == 1.0 {
        (h1, h2)
    } else if kind == ValveType::Psv {
        (h1, h2 + process.elevation_head_m)
    } else {
        (h1 - process.elevation_head_m, h2)
    }
}

/// Re-evaluate the status of the control and check valves of the types `which`
/// selects that are not fixed. Returns whether any status changed. A valve that
/// reaches `MAX_VALVE_STATUS_CHANGES` keeps its status from then on.
fn update_valve_status(
    edges: &mut [CompiledEdge],
    heads: &[f64],
    flows: &mut [f64],
    htol: f64,
    qtol: f64,
    which: fn(ValveType) -> bool,
) -> bool {
    let mut changed = false;
    for (e_idx, edge) in edges.iter_mut().enumerate() {
        let CompiledEdgeKind::ControlValve(cv) = &mut edge.kind else {
            continue;
        };
        if cv.fixed || cv.status_changes >= MAX_VALVE_STATUS_CHANGES || !which(cv.control.valve_type) {
            continue;
        }
        let (h1, h2) = (heads[edge.from_idx], heads[edge.to_idx]);
        let new = next_valve_status(cv, edge.process, h1, h2, flows[e_idx], htol, qtol);
        if new == cv.status {
            continue;
        }
        // Start the new status from a flow it can use: a valve opening from CLOSED
        // takes the open-valve flow at the current heads (a zero flow would give the
        // Newton step an enormous conductance); an FCV going ACTIVE takes its setpoint.
        match (cv.status, new) {
            (ValveStatus::Closed, ValveStatus::Open) if cv.r_open > 0.0 => {
                let dh = h1 - h2 - edge.process.elevation_head_m;
                flows[e_idx] = dh.signum() * (dh.abs() / (edge.process.scale * cv.r_open)).sqrt();
            }
            (ValveStatus::Closed, ValveStatus::Open) => flows[e_idx] = 0.1 * edge.area_bore_m2,
            (_, ValveStatus::Active) if cv.control.valve_type == ValveType::Fcv => {
                flows[e_idx] = cv.flow_setpoint_m3_s;
            }
            _ => {}
        }
        cv.status = new;
        cv.status_changes += 1;
        changed = true;
    }
    changed
}

/// EPANET's pump status rule: a pump shuts when the head rise across it exceeds its
/// shutoff head (it could only deliver that head running backwards), and reopens when
/// the head rise drops back below shutoff. Returns whether any status changed.
fn update_pump_status(edges: &mut [CompiledEdge], heads: &[f64], head_tol_m: f64) -> bool {
    let mut changed = false;
    for edge in edges.iter_mut() {
        if let CompiledEdgeKind::Pump { curve, table, closed, .. } = &mut edge.kind {
            let shutoff = table.as_ref().map_or(curve.shutoff_head_m, TabulatedPumpCurve::shutoff_head_m);
            let shutoff = -edge.process.on_reference_basis(-shutoff);
            let head_rise = heads[edge.to_idx] - heads[edge.from_idx];
            let should_close = if *closed {
                head_rise >= shutoff - head_tol_m
            } else {
                head_rise > shutoff + head_tol_m
            };
            if should_close != *closed {
                *closed = should_close;
                changed = true;
            }
        }
    }
    changed
}

fn eval_residuals(
    edges: &[CompiledEdge],
    node_to_u: &[Option<usize>],
    demands_u: &[f64],
    heads: &[f64],
    flows: &[f64],
 ) -> (f64, f64, f64) {
    let mut net_outflow_u = vec![0.0_f64; demands_u.len()];
    let mut energy_norm2_sq = 0.0_f64;
    let mut max_open_energy_res = 0.0_f64;

    for (e_idx, edge) in edges.iter().enumerate() {
        let q = flows[e_idx];
        if let Some(iu) = node_to_u[edge.from_idx] {
            net_outflow_u[iu] -= q;
        }
        if let Some(iv) = node_to_u[edge.to_idx] {
            net_outflow_u[iv] += q;
        }
        let ev = eval_edge(edge, q);
        let f1 = edge_residual(edge, &ev, heads);
        energy_norm2_sq += f1 * f1;
        if !is_closed_link(&edge.kind) {
            let abs_f1 = f1.abs();
            if abs_f1.is_nan() || abs_f1 > max_open_energy_res {
                max_open_energy_res = abs_f1;
            }
        }
    }

    let mut max_mass_res = 0.0_f64;
    for (iu, &d) in demands_u.iter().enumerate() {
        let res = (net_outflow_u[iu] - d).abs();
        if res.is_nan() || res > max_mass_res {
            max_mass_res = res;
        }
    }

    (max_mass_res, max_open_energy_res, energy_norm2_sq.sqrt())
}

/// Flow steps of ACTIVE valves, replacing the (negligible) Newton step of their
/// near-zero conductance. An FCV steps to its setpoint. A PRV (PSV) steps to the flow
/// that balances its downstream (upstream) node, whose head it holds, given the new
/// flows of the other edges there; other ACTIVE PRVs/PSVs on that node keep their
/// current flow for this step (EPANET forbids the connections where that would not
/// settle, see `check_control_valve_connections`).
fn active_valve_flow_steps(
    edges: &[CompiledEdge],
    incident: &[Vec<usize>],
    node_to_u: &[Option<usize>],
    demands_u: &[f64],
    flows: &[f64],
    dq: &mut [f64],
) {
    let is_pressure_active = |k: usize| {
        active_valve(&edges[k].kind)
            .is_some_and(|cv| matches!(cv.control.valve_type, ValveType::Prv | ValveType::Psv))
    };
    for (e_idx, edge) in edges.iter().enumerate() {
        let Some(cv) = active_valve(&edge.kind) else {
            continue;
        };
        if cv.control.valve_type == ValveType::Fcv {
            dq[e_idx] = cv.flow_setpoint_m3_s - flows[e_idx];
        }
    }
    let mut steps: Vec<(usize, f64)> = Vec::new();
    for (e_idx, edge) in edges.iter().enumerate() {
        if !is_pressure_active(e_idx) {
            continue;
        }
        let Some(cv) = active_valve(&edge.kind) else {
            continue;
        };
        let node_idx = if cv.control.valve_type == ValveType::Prv {
            edge.to_idx
        } else {
            edge.from_idx
        };
        let Some(iu) = node_to_u[node_idx] else {
            continue;
        };
        // Net inflow into the node from every other edge after this step.
        let mut others_in = 0.0_f64;
        for &k in &incident[node_idx] {
            if k == e_idx {
                continue;
            }
            let qk = flows[k] + if is_pressure_active(k) { 0.0 } else { dq[k] };
            if edges[k].to_idx == node_idx {
                others_in += qk;
            } else {
                others_in -= qk;
            }
        }
        // Mass balance at the node: inflow − outflow = demand.
        let q_new = if cv.control.valve_type == ValveType::Prv {
            demands_u[iu] - others_in
        } else {
            others_in - demands_u[iu]
        };
        steps.push((e_idx, q_new - flows[e_idx]));
    }
    for (e_idx, step) in steps {
        dq[e_idx] = step;
    }
}

fn valve_drop_pa(head_drop_m: f64, rho: f64, process: EdgeProcess) -> f64 {
    let loss_on_reference_basis = if process.scale == 1.0 {
        head_drop_m
    } else {
        head_drop_m - process.elevation_head_m
    };
    rho * GRAVITY * loss_on_reference_basis
}

fn valve_edge_result(
    cv: &ControlValveState,
    q: f64,
    head_drop_m: f64,
    from: &NodeHydraulicResult,
    to: &NodeHydraulicResult,
    rho: f64,
    process: EdgeProcess,
) -> ValveEdgeResult {
    let ctrl = &cv.control;
    let dp_pa = valve_drop_pa(head_drop_m, rho, process);
    let controlled_pressure_pa = match ctrl.valve_type {
        ValveType::Prv => Some(to.pressure_pa),
        ValveType::Psv => Some(from.pressure_pa),
        _ => None,
    };
    let setpoint_pa = controlled_pressure_pa.and(ctrl.setpoint_pa);
    let setpoint_m3_s = (ctrl.valve_type == ValveType::Fcv)
        .then_some(ctrl.setpoint_m3_s)
        .flatten();
    let passing = cv.status != ValveStatus::Closed;
    // Drop in the flow direction, for the Cv equivalence and the choking check.
    let drop_along_flow = dp_pa * q.signum();
    let equivalent_cv = (passing && q.abs() > 0.0 && drop_along_flow > 0.0).then(|| {
        ValveFlowCoeff::cv_from_flow(q.abs(), drop_along_flow, process.properties.density_kg_m3 / VALVE_SG_REFERENCE_DENSITY_KG_M3)
    });
    let choked_dp_limit_pa = ctrl.fl.map(|fl| {
        let upstream = if q >= 0.0 { from } else { to };
        let p1_abs = upstream.pressure_pa + ATM_PA;
        fl * fl * (p1_abs - ctrl.ff.unwrap_or(DEFAULT_LIQUID_FF) * process.properties.vapor_pressure_pa)
    });
    ValveEdgeResult {
        valve_type: ctrl.valve_type,
        status: cv.status,
        dp_pa,
        setpoint_pa,
        controlled_pressure_pa,
        control_residual_pa: controlled_pressure_pa.zip(setpoint_pa).map(|(p, s)| p - s),
        setpoint_m3_s,
        control_residual_m3_s: setpoint_m3_s.map(|s| q - s),
        equivalent_cv,
        choked: choked_dp_limit_pa.map(|limit| passing && drop_along_flow > limit),
        choked_dp_limit_pa,
        status_changes: cv.status_changes,
    }
}

fn valve_warnings(id: EdgeId, cv: &ControlValveState, vr: &ValveEdgeResult, warnings: &mut Vec<String>) {
    if vr.choked == Some(true) {
        warnings.push(format!(
            "Valve edge {id}: choked flow flagged (Δp {:.0} Pa > F_L²(P1 − F_F·Pv) = {:.0} Pa); the incompressible non-choked Cv/Kv relation does not hold there",
            vr.dp_pa.abs(),
            vr.choked_dp_limit_pa.unwrap_or(f64::NAN)
        ));
    }
    if cv.fixed {
        return;
    }
    match (cv.control.valve_type, cv.status) {
        (ValveType::Prv, ValveStatus::Open) => warnings.push(format!(
            "PRV edge {id} is OPEN: the upstream head cannot hold the downstream setpoint ({:.0} Pa short)",
            -vr.control_residual_pa.unwrap_or(0.0)
        )),
        (ValveType::Psv, ValveStatus::Open) => {} // upstream above setpoint: normal
        (ValveType::Prv | ValveType::Psv, ValveStatus::Closed) => warnings.push(format!(
            "Valve edge {id} ({:?}) is CLOSED: flow would reverse or the setpoint cannot be held",
            cv.control.valve_type
        )),
        (ValveType::Fcv, ValveStatus::Open) => warnings.push(format!(
            "FCV edge {id} is OPEN: the available head cannot pass the flow setpoint (flow − setpoint = {:.3e} m3/s)",
            vr.control_residual_m3_s.unwrap_or(0.0)
        )),
        _ => {}
    }
}

/// A valve that can never pass flow in this solve: `open: false`, or a throttle valve
/// at zero opening.
fn valve_statically_closed(kind: &EdgeKind) -> bool {
    match kind {
        EdgeKind::Valve { open: false, .. } => true,
        EdgeKind::Valve {
            control: Some(c), ..
        } => c.valve_type == ValveType::Throttle && c.coeff_fraction() <= 0.0,
        _ => false,
    }
}

fn cv_minor_loss_k(kind: &EdgeKind) -> f64 {
    match kind {
        EdgeKind::Valve { minor_loss_k, .. } => *minor_loss_k,
        _ => 0.0,
    }
}

/// EPANET's `valvecheck` (project.c): a PRV, PSV or FCV may not touch a fixed-head
/// node, two PRVs may not share a downstream node or sit in series, two PSVs may not
/// share an upstream node or sit in series, and a PSV may not start where a PRV ends,
/// nor next to an FCV the way that would leave a node with two flow-setting valves.
/// These are the connections where an ACTIVE valve's flow or head would be
/// undetermined.
fn check_control_valve_connections(
    edges: &[CompiledEdge],
    node_to_u: &[Option<usize>],
    net: &PipingNetwork,
) -> Result<(), String> {
    let controlled: Vec<(EdgeId, ValveType, usize, usize)> = edges
        .iter()
        .filter_map(|e| match &e.kind {
            CompiledEdgeKind::ControlValve(cv)
                if matches!(cv.control.valve_type, ValveType::Prv | ValveType::Psv | ValveType::Fcv) =>
            {
                Some((e.id, cv.control.valve_type, e.from_idx, e.to_idx))
            }
            _ => None,
        })
        .collect();
    for (i, &(id, t, j1, j2)) in controlled.iter().enumerate() {
        if node_to_u[j1].is_none() || node_to_u[j2].is_none() {
            return Err(format!(
                "Valve edge {id}: a PRV, PSV or FCV cannot be connected to a fixed-head Reservoir or Tank (node {}); put a short pipe between them",
                if node_to_u[j1].is_none() { net.nodes[j1].id } else { net.nodes[j2].id }
            ));
        }
        for &(other, vt, v1, v2) in &controlled[..i] {
            use ValveType::{Fcv, Prv, Psv};
            let illegal = match (vt, t) {
                (Prv, Prv) => v2 == j2 || v2 == j1 || v1 == j2,
                (Psv, Psv) => v1 == j1 || v1 == j2 || v2 == j1,
                (Psv, Prv) => v1 == j2,
                (Prv, Psv) => v2 == j1,
                (Fcv, Psv) => v2 == j1,
                (Fcv, Prv) => v1 == j2,
                (Psv, Fcv) => v1 == j2,
                (Prv, Fcv) => v2 == j1,
                _ => false,
            };
            if illegal {
                return Err(format!(
                    "Valve edges {other} and {id}: illegal connection between control valves (EPANET error 220: shared controlled node, valves in series, or a PSV/FCV on the node a PRV controls)"
                ));
            }
        }
    }
    Ok(())
}

fn reachable_from(sources: &[usize], adj: &[Vec<usize>]) -> Vec<bool> {
    let mut reachable = vec![false; adj.len()];
    let mut queue = VecDeque::new();
    for &idx in sources {
        reachable[idx] = true;
        queue.push_back(idx);
    }
    while let Some(u) = queue.pop_front() {
        for &v in &adj[u] {
            if !reachable[v] {
                reachable[v] = true;
                queue.push_back(v);
            }
        }
    }
    reachable
}

/// Solve steady-state hydraulics of a `PipingNetwork` using the Todini–Pilati
/// Global Gradient Algorithm (GGA) and independently certify the result.
pub fn solve_hydraulics(
    net: &PipingNetwork,
    opts: &HydraulicOptions,
) -> Result<HydraulicResult, String> {
    if opts.max_iterations == 0 {
        return Err("HydraulicOptions.max_iterations must be at least 1".into());
    }
    if !(opts.head_tolerance_m.is_finite() && opts.head_tolerance_m > 0.0) {
        return Err("HydraulicOptions.head_tolerance_m must be positive and finite".into());
    }
    if !(opts.flow_tolerance_m3_s.is_finite() && opts.flow_tolerance_m3_s > 0.0) {
        return Err("HydraulicOptions.flow_tolerance_m3_s must be positive and finite".into());
    }
    if net.nodes.is_empty() || net.edges.is_empty() {
        return Err("Network must contain at least one node and one edge".into());
    }

    let mut warnings = Vec::new();
    let fluid = FluidField::new(net, opts, &mut warnings)?;
    let rho = fluid.reference.density_kg_m3;
    let mu = fluid.reference.dynamic_viscosity_pa_s;
    if !(rho.is_finite() && rho > 0.0) {
        return Err("Fluid density_kg_m3 must be positive and finite".into());
    }
    if !(mu.is_finite() && mu > 0.0) {
        return Err("Fluid dynamic_viscosity_pa_s must be positive and finite".into());
    }
    if !fluid.reference.vapor_pressure_pa.is_finite() {
        return Err("Fluid vapor_pressure_pa must be finite".into());
    }

    // Index nodes and partition into unknown-head junctions vs fixed-head nodes.
    let n_nodes = net.nodes.len();
    let mut node_index: HashMap<NodeId, usize> = HashMap::with_capacity(n_nodes);
    let mut node_to_u: Vec<Option<usize>> = vec![None; n_nodes];
    let mut u_to_node: Vec<usize> = Vec::new();
    let mut demands_u: Vec<f64> = Vec::new();
    let mut heads: Vec<f64> = vec![0.0; n_nodes];
    let mut fixed_head_indices: Vec<usize> = Vec::new();
    let mut fixed_head_sum = 0.0_f64;

    for (idx, node) in net.nodes.iter().enumerate() {
        if node_index.insert(node.id, idx).is_some() {
            return Err(format!("Duplicate node id {}", node.id));
        }
        if !node.position.iter().all(|v| v.is_finite()) {
            return Err(format!("Non-finite position at node {}", node.id));
        }
        match node.hydraulic {
            HydraulicNodeKind::Junction { demand_m3_s } => {
                if !demand_m3_s.is_finite() {
                    return Err(format!("Non-finite demand at junction {}", node.id));
                }
                let iu = u_to_node.len();
                node_to_u[idx] = Some(iu);
                u_to_node.push(idx);
                demands_u.push(demand_m3_s);
            }
            HydraulicNodeKind::Reservoir { total_head_m } => {
                if !total_head_m.is_finite() {
                    return Err(format!("Non-finite total_head_m at reservoir {}", node.id));
                }
                heads[idx] = total_head_m;
                fixed_head_indices.push(idx);
                fixed_head_sum += total_head_m;
            }
            HydraulicNodeKind::Tank { level_m, .. } => {
                if !level_m.is_finite() {
                    return Err(format!("Non-finite level_m at tank {}", node.id));
                }
                let h = node.position[2] + level_m;
                heads[idx] = h;
                fixed_head_indices.push(idx);
                fixed_head_sum += h;
            }
        }
    }

    if fixed_head_indices.is_empty() {
        return Err("Network must contain at least one fixed-head Reservoir or Tank".into());
    }

    let mean_fixed_head = fixed_head_sum / (fixed_head_indices.len() as f64);
    for &idx in &u_to_node {
        heads[idx] = mean_fixed_head;
    }

    // Compile edges and build undirected adjacency for fixed-head reachability checks:
    // `adj` over every edge, `open_adj` without closed valves.
    let mut edge_ids_seen: HashMap<EdgeId, ()> = HashMap::with_capacity(net.edges.len());
    let mut adj: Vec<Vec<usize>> = vec![Vec::new(); n_nodes];
    let mut open_adj: Vec<Vec<usize>> = vec![Vec::new(); n_nodes];
    let mut compiled_edges: Vec<CompiledEdge> = Vec::with_capacity(net.edges.len());

    for edge in &net.edges {
        edge.hydraulic_data.validate(&edge.kind).map_err(|e| format!("Edge {}: {e}", edge.id))?;
        if edge_ids_seen.insert(edge.id, ()).is_some() {
            return Err(format!("Duplicate edge id {}", edge.id));
        }
        let &from_idx = node_index
            .get(&edge.from)
            .ok_or_else(|| format!("Edge {} references unknown from-node {}", edge.id, edge.from))?;
        let &to_idx = node_index
            .get(&edge.to)
            .ok_or_else(|| format!("Edge {} references unknown to-node {}", edge.id, edge.to))?;
        if from_idx == to_idx {
            return Err(format!("Edge {} is a self-loop on node {}", edge.id, edge.from));
        }

        adj[from_idx].push(to_idx);
        adj[to_idx].push(from_idx);
        if !valve_statically_closed(&edge.kind) {
            open_adj[from_idx].push(to_idx);
            open_adj[to_idx].push(from_idx);
        }

        let (dn, schedule, kind) = match &edge.kind {
            EdgeKind::Pipe {
                dn,
                schedule,
                roughness_m,
                minor_loss_k,
                ..
            } => {
                if !(roughness_m.is_finite() && *roughness_m >= 0.0) {
                    return Err(format!("Invalid roughness_m on pipe edge {}", edge.id));
                }
                if !(minor_loss_k.is_finite() && *minor_loss_k >= 0.0) {
                    return Err(format!("Invalid minor_loss_k on pipe edge {}", edge.id));
                }
                let length_m = net
                    .edge_length(edge)
                    .ok_or_else(|| format!("Cannot compute length for pipe edge {}", edge.id))?;
                if !(length_m.is_finite() && length_m > 1e-9) {
                    return Err(format!("Pipe edge {} has zero or invalid length", edge.id));
                }
                (
                    *dn,
                    schedule.as_str(),
                    CompiledEdgeKind::Pipe {
                        length_m,
                        roughness_m: *roughness_m,
                        minor_loss_k: *minor_loss_k,
                    },
                )
            }
            EdgeKind::Pump {
                curve, dn, schedule, suction_dn, ..
            } => {
                let table = edge.hydraulic_data.pump_curve.clone();
                if table.is_none() && !(curve.shutoff_head_m.is_finite()
                    && curve.design_head_m.is_finite()
                    && curve.design_flow_m3_s.is_finite()
                    && curve.npsh_required_m.is_finite()
                    && curve.shutoff_head_m > curve.design_head_m
                    && curve.design_head_m > 0.0
                    && curve.design_flow_m3_s > 0.0)
                {
                    return Err(format!("Invalid pump curve on edge {}", edge.id));
                }
                let suction_area_m2 = if table.is_some() || opts.use_fluid_properties {
                    let suction_dn = suction_dn.unwrap_or(*dn);
                    lookup_pipe(suction_dn, schedule)
                        .ok_or_else(|| format!("Unknown suction nozzle DN{suction_dn} schedule '{schedule}' on pump edge {}", edge.id))?
                        .area_bore_m2
                } else {
                    0.0
                };
                (*dn, schedule.as_str(), CompiledEdgeKind::Pump { curve: *curve, table, closed: false, suction_area_m2 })
            }
            EdgeKind::Valve {
                dn,
                schedule,
                minor_loss_k,
                open,
                control,
                ..
            } => {
                if !(minor_loss_k.is_finite() && *minor_loss_k >= 0.0) {
                    return Err(format!("Invalid minor_loss_k on valve edge {}", edge.id));
                }
                let kind = match control {
                    None => CompiledEdgeKind::Valve {
                        minor_loss_k: *minor_loss_k,
                        open: *open,
                    },
                    Some(ctrl) => {
                        ctrl.validate()
                            .map_err(|e| format!("Valve edge {}: {e}", edge.id))?;
                        let controlled = match ctrl.valve_type {
                            ValveType::Prv => Some(to_idx),
                            ValveType::Psv => Some(from_idx),
                            _ => None,
                        };
                        let head_setpoint_m = controlled
                            .and_then(|i| ctrl.setpoint_head_m(net.nodes[i].position[2], rho))
                            .unwrap_or(f64::NAN);
                        let (status, fixed) = match ctrl.valve_type {
                            _ if !*open => (ValveStatus::Closed, true),
                            // Open or shut set below, once the bore area is known.
                            ValveType::Throttle => (ValveStatus::Open, true),
                            ValveType::Check => (ValveStatus::Open, false),
                            ValveType::Prv | ValveType::Psv | ValveType::Fcv => {
                                (ValveStatus::Active, false)
                            }
                        };
                        CompiledEdgeKind::ControlValve(ControlValveState {
                            control: ctrl.clone(),
                            r_open: 0.0,
                            status,
                            fixed,
                            head_setpoint_m,
                            flow_setpoint_m3_s: ctrl.setpoint_m3_s.unwrap_or(0.0),
                            status_changes: 0,
                        })
                    }
                };
                (*dn, schedule.as_str(), kind)
            }
        };

        let dims = lookup_pipe(dn, schedule).ok_or_else(|| {
            format!(
                "Unknown pipe size DN{} schedule '{}' on edge {}",
                dn, schedule, edge.id
            )
        })?;

        let mut kind = kind;
        if let CompiledEdgeKind::ControlValve(cv) = &mut kind {
            match cv.control.open_resistance(cv_minor_loss_k(&edge.kind), dims.area_bore_m2) {
                Some(r) => cv.r_open = r,
                None => {
                    cv.status = ValveStatus::Closed;
                    cv.fixed = true;
                }
            }
        }

        let process = EdgeProcess::new(edge, fluid.at_edge(edge, opts.edge_temperatures_c.get(&edge.id).copied(), &mut warnings)?, fluid.reference,
            dims.area_bore_m2, dims.id_m, net.nodes[to_idx].position[2] - net.nodes[from_idx].position[2])?;
        compiled_edges.push(CompiledEdge {
            id: edge.id,
            from_idx,
            to_idx,
            id_m: dims.id_m,
            area_bore_m2: dims.area_bore_m2,
            process,
            kind,
        });
    }

    check_control_valve_connections(&compiled_edges, &node_to_u, net)?;

    // Verify every node is reachable from at least one fixed-head node so the
    // Schur complement matrix A D^(-1) A^T is nonsingular and SPD.
    let reachable = reachable_from(&fixed_head_indices, &adj);
    for (idx, &ok) in reachable.iter().enumerate() {
        if !ok {
            return Err(format!(
                "Node {} is not connected to any fixed-head Reservoir or Tank",
                net.nodes[idx].id
            ));
        }
    }

    // A node that reaches a fixed head only through closed valves has no steady state:
    // a demand there could only be fed through a closed valve, and with no demand its
    // trapped head is undetermined. Solving anyway used to push the demand through the
    // valve (|p| ~ 1e14 Pa, certified) or hit a singular Schur complement.
    let open_reachable = reachable_from(&fixed_head_indices, &open_adj);
    if open_reachable.iter().any(|&ok| !ok) {
        let isolated: Vec<usize> = (0..n_nodes).filter(|&i| !open_reachable[i]).collect();
        let node_list = isolated
            .iter()
            .map(|&i| net.nodes[i].id.to_string())
            .collect::<Vec<_>>()
            .join(", ");
        let valve_list = compiled_edges
            .iter()
            .filter(|e| {
                (matches!(e.kind, CompiledEdgeKind::Valve { open: false, .. })
                    || matches!(&e.kind, CompiledEdgeKind::ControlValve(cv) if cv.fixed && cv.status == ValveStatus::Closed))
                    && open_reachable[e.from_idx] != open_reachable[e.to_idx]
            })
            .map(|e| e.id.to_string())
            .collect::<Vec<_>>()
            .join(", ");
        let stranded_demand: f64 = isolated
            .iter()
            .filter_map(|&i| node_to_u[i].map(|iu| demands_u[iu]))
            .sum();
        let consequence = if isolated
            .iter()
            .any(|&i| node_to_u[i].is_some_and(|iu| demands_u[iu] != 0.0))
        {
            format!(
                "their demand ({stranded_demand:.6} m3/s in total) could only be supplied through a closed valve"
            )
        } else {
            "their head is undetermined (trapped pressure)".to_string()
        };
        return Err(format!(
            "Node(s) {node_list} reach a fixed-head Reservoir or Tank only through closed valve(s) {valve_list}: \
             {consequence}. Open a valve or remove the isolated section from the hydraulic model."
        ));
    }

    // Initialize flows to non-zero physical values for nonsingular initial Jacobian.
    let n_edges = compiled_edges.len();
    let n_u = u_to_node.len();
    let mut flows: Vec<f64> = compiled_edges
        .iter()
        .map(|e| match &e.kind {
            CompiledEdgeKind::Pump { curve, table, .. } =>
                0.5 * table.as_ref().map_or(curve.design_flow_m3_s, TabulatedPumpCurve::bep_flow_m3_s),
            CompiledEdgeKind::Valve { open: false, .. } => 0.0,
            CompiledEdgeKind::Pipe { .. } | CompiledEdgeKind::Valve { open: true, .. } => {
                0.1 * e.area_bore_m2
            }
            CompiledEdgeKind::ControlValve(cv) => match (cv.status, cv.control.valve_type) {
                (ValveStatus::Closed, _) => 0.0,
                (ValveStatus::Active, ValveType::Fcv) => cv.flow_setpoint_m3_s,
                _ => 0.1 * e.area_bore_m2,
            },
        })
        .collect();

    // Edges incident to each node, for the flow of ACTIVE PRVs/PSVs from mass balance.
    let mut incident: Vec<Vec<usize>> = vec![Vec::new(); n_nodes];
    for (e_idx, e) in compiled_edges.iter().enumerate() {
        incident[e.from_idx].push(e_idx);
        incident[e.to_idx].push(e_idx);
    }
    let has_dynamic_valves = compiled_edges
        .iter()
        .any(|e| matches!(&e.kind, CompiledEdgeKind::ControlValve(cv) if !cv.fixed));
    let status_htol = opts.head_tolerance_m.max(STATUS_HEAD_TOL_FLOOR_M);
    let status_qtol = opts.flow_tolerance_m3_s.max(STATUS_FLOW_TOL_FLOOR_M3_S);
    let mut diag_u = vec![0.0_f64; n_u];

    let mut cached_sym: Option<Rc<SymbolicCholesky>> = None;
    let mut solver_backend = BACKEND_SPARSE_CHOL.to_string();
    let mut converged = false;
    let mut iterations = opts.max_iterations;

    let mut rows: Vec<usize> = Vec::with_capacity(3 * n_edges);
    let mut cols: Vec<usize> = Vec::with_capacity(3 * n_edges);
    let mut vals: Vec<f64> = Vec::with_capacity(3 * n_edges);
    let mut f1_vec = vec![0.0_f64; n_edges];
    let mut d_vec = vec![0.0_f64; n_edges];
    let mut rhs = vec![0.0_f64; n_u];
    let mut dq = vec![0.0_f64; n_edges];
    let mut curr_net_outflow_u = vec![0.0_f64; n_u];
    let mut trial_heads = vec![0.0_f64; n_nodes];
    let mut trial_flows = vec![0.0_f64; n_edges];

    for iter in 1..=opts.max_iterations {
        rows.clear();
        cols.clear();
        vals.clear();
        for iu in 0..n_u {
            rhs[iu] = -demands_u[iu];
            curr_net_outflow_u[iu] = 0.0;
            diag_u[iu] = 0.0;
        }

        let mut curr_energy_norm2_sq = 0.0_f64;

        // Assemble Schur complement M = B_u D^(-1) B_u^T and RHS r = B_u (q - D^(-1) f1) - d.
        for (e_idx, edge) in compiled_edges.iter().enumerate() {
            let q = flows[e_idx];
            let ev = eval_edge(edge, q);
            let f1 = edge_residual(edge, &ev, &heads);
            let d_e = ev.dh_dq;
            let w = 1.0 / d_e;
            // An ACTIVE valve passes its current flow as a fixed outflow/inflow of its
            // end nodes; its new flow comes from its setpoint or a mass balance below.
            let q_star = if active_valve(&edge.kind).is_some() { q } else { q - f1 * w };

            f1_vec[e_idx] = f1;
            d_vec[e_idx] = d_e;
            curr_energy_norm2_sq += f1 * f1;

            let u_opt = node_to_u[edge.from_idx];
            let v_opt = node_to_u[edge.to_idx];

            if let Some(iu) = u_opt {
                curr_net_outflow_u[iu] -= q;
                rhs[iu] -= q_star;
                diag_u[iu] += w;
            }
            if let Some(iv) = v_opt {
                curr_net_outflow_u[iv] += q;
                rhs[iv] += q_star;
                diag_u[iv] += w;
            }

            match (u_opt, v_opt) {
                (Some(iu), Some(iv)) => {
                    rows.push(iu);
                    cols.push(iu);
                    vals.push(w);
                    rows.push(iv);
                    cols.push(iv);
                    vals.push(w);
                    let (r_idx, c_idx) = if iu >= iv { (iu, iv) } else { (iv, iu) };
                    rows.push(r_idx);
                    cols.push(c_idx);
                    vals.push(-w);
                }
                (Some(iu), None) => {
                    rows.push(iu);
                    cols.push(iu);
                    vals.push(w);
                }
                (None, Some(iv)) => {
                    rows.push(iv);
                    cols.push(iv);
                    vals.push(w);
                }
                (None, None) => {}
            }
        }

        // ACTIVE PRV (PSV): force the head of its downstream (upstream) node to the
        // setpoint with a dominant diagonal weight, as EPANET's `prvcoeff` does with
        // CBIG. The diagonal entry already exists, so the sparsity pattern is unchanged.
        for edge in &compiled_edges {
            let Some(cv) = active_valve(&edge.kind) else {
                continue;
            };
            let node_idx = match cv.control.valve_type {
                ValveType::Prv => edge.to_idx,
                ValveType::Psv => edge.from_idx,
                _ => continue,
            };
            let iu = node_to_u[node_idx].expect("checked: control valves end at junctions");
            let weight = HEAD_CONSTRAINT_WEIGHT * diag_u[iu].max(1e-6);
            rows.push(iu);
            cols.push(iu);
            vals.push(weight);
            rhs[iu] += weight * (cv.head_setpoint_m - heads[node_idx]);
        }

        let mut curr_max_mass_res = 0.0_f64;
        for iu in 0..n_u {
            curr_max_mass_res = curr_max_mass_res.max((curr_net_outflow_u[iu] - demands_u[iu]).abs());
        }
        let curr_energy_norm2 = curr_energy_norm2_sq.sqrt();

        // Solve M * dh_u = rhs via sparse Cholesky (caching symbolic pattern), falling back to dense LU.
        let dh_u: Vec<f64> = if n_u == 0 {
            Vec::new()
        } else {
            let m_csc = CscMatrix::from_triplets(n_u, &rows, &cols, &vals);
            if cached_sym.is_none() {
                cached_sym = Some(Rc::new(symbolic_cholesky(&m_csc)));
            }
            let sym = cached_sym.as_ref().unwrap();
            let chol_sol = numeric_cholesky(sym, &m_csc)
                .map(|num| sparse_cholesky_solve(&num, &rhs))
                .filter(|sol| sol.iter().all(|v| v.is_finite()));

            match chol_sol {
                Some(sol) => sol,
                None => {
                    let mut dense = m_csc.to_dense_symmetric();
                    let mut rhs_copy = rhs.clone();
                    let sol = lu_solve(&mut dense, &mut rhs_copy, n_u).ok_or_else(|| {
                        format!(
                            "Singular hydraulic Schur complement matrix at iteration {}",
                            iter
                        )
                    })?;
                    solver_backend = BACKEND_DENSE_LU.to_string();
                    sol
                }
            }
        };

        // Back-substitute flow increments: dq_e = -(f1_e + dH_to - dH_from) / D_e.
        for (e_idx, edge) in compiled_edges.iter().enumerate() {
            let dh_from = node_to_u[edge.from_idx].map_or(0.0, |iu| dh_u[iu]);
            let dh_to = node_to_u[edge.to_idx].map_or(0.0, |iv| dh_u[iv]);
            dq[e_idx] = -(f1_vec[e_idx] + dh_to - dh_from) / d_vec[e_idx];
        }
        active_valve_flow_steps(
            &compiled_edges,
            &incident,
            &node_to_u,
            &demands_u,
            &flows,
            &mut dq,
        );

        // Line search: take full Newton step (alpha = 1) when projecting onto mass balance
        // or whenever energy norm decreases; otherwise backtrack to ensure descent.
        let mut chosen_alpha = 1.0_f64;
        let mut best_alpha = 1.0_f64;
        let mut best_energy_norm2 = f64::INFINITY;
        let mut final_mass_res = f64::INFINITY;
        let mut final_energy_res = f64::INFINITY;

        let alphas: &[f64] = if curr_max_mass_res > 1e-9 {
            &[1.0]
        } else {
            &[1.0, 0.5, 0.25, 0.125, 0.0625, 0.03125]
        };

        for &alpha in alphas {
            trial_heads.copy_from_slice(&heads);
            for (iu, &node_idx) in u_to_node.iter().enumerate() {
                trial_heads[node_idx] += alpha * dh_u[iu];
            }
            for e_idx in 0..n_edges {
                trial_flows[e_idx] = flows[e_idx] + alpha * dq[e_idx];
            }

            let (mass_res, energy_res, energy_norm2) = eval_residuals(
                &compiled_edges,
                &node_to_u,
                &demands_u,
                &trial_heads,
                &trial_flows,
            );

            if energy_norm2.is_finite() && energy_norm2 < best_energy_norm2 {
                best_energy_norm2 = energy_norm2;
                best_alpha = alpha;
                final_mass_res = mass_res;
                final_energy_res = energy_res;
            }

            if alphas.len() == 1
                || (energy_norm2.is_finite() && energy_norm2 <= curr_energy_norm2)
                || (energy_res.is_finite() && energy_res <= opts.head_tolerance_m)
            {
                chosen_alpha = alpha;
                final_mass_res = mass_res;
                final_energy_res = energy_res;
                break;
            }
            chosen_alpha = best_alpha;
        }

        // Apply chosen step.
        let mut max_dh = 0.0_f64;
        for (iu, &node_idx) in u_to_node.iter().enumerate() {
            let step = chosen_alpha * dh_u[iu];
            heads[node_idx] += step;
            max_dh = max_dh.max(step.abs());
        }
        let mut max_dq = 0.0_f64;
        let mut sum_abs_dq = 0.0_f64;
        let mut sum_abs_q = 0.0_f64;
        for e_idx in 0..n_edges {
            let step = chosen_alpha * dq[e_idx];
            flows[e_idx] += step;
            max_dq = max_dq.max(step.abs());
            sum_abs_dq += step.abs();
            sum_abs_q += flows[e_idx].abs();
        }
        // EPANET's relative flow change, sum|dq| / sum|q| (`newflows`).
        let relerr = if sum_abs_q > 0.0 { sum_abs_dq / sum_abs_q } else { sum_abs_dq };

        // Status checks before convergence (see `VALVE_STATUS_RELERR`). A change
        // forbids declaring convergence on this iterate.
        let mut valves_changed_mid = false;
        if has_dynamic_valves && relerr <= VALVE_STATUS_RELERR {
            valves_changed_mid = update_valve_status(
                &mut compiled_edges,
                &heads,
                &mut flows,
                status_htol,
                status_qtol,
                |t| matches!(t, ValveType::Prv | ValveType::Psv),
            );
            if iter % VALVE_CHECK_FREQ == 0 && iter <= VALVE_MAX_CHECK {
                valves_changed_mid |= update_valve_status(
                    &mut compiled_edges,
                    &heads,
                    &mut flows,
                    status_htol,
                    status_qtol,
                    |t| matches!(t, ValveType::Check | ValveType::Fcv),
                );
            }
        }

        if !valves_changed_mid
            && max_dh <= opts.head_tolerance_m
            && max_dq <= opts.flow_tolerance_m3_s
            && final_mass_res <= opts.flow_tolerance_m3_s
            && final_energy_res <= opts.head_tolerance_m
        {
            // Like EPANET, re-check pump and valve status on a converged solution and
            // keep iterating if any pump or valve has to change.
            let pumps_changed =
                update_pump_status(&mut compiled_edges, &heads, opts.head_tolerance_m);
            let valves_changed = update_valve_status(
                &mut compiled_edges,
                &heads,
                &mut flows,
                status_htol,
                status_qtol,
                |_| true,
            );
            if pumps_changed || valves_changed {
                continue;
            }
            converged = true;
            iterations = iter;
            break;
        }
    }

    // Compute nodal net outflows and pressures.
    let mut nodal_outflow = vec![0.0_f64; n_nodes];
    for (e_idx, edge) in compiled_edges.iter().enumerate() {
        let q = flows[e_idx];
        nodal_outflow[edge.from_idx] -= q;
        nodal_outflow[edge.to_idx] += q;
    }

    // A valve whose status was frozen after too many changes and whose rule still
    // wants another one: the solution does not satisfy its control logic.
    for (e_idx, edge) in compiled_edges.iter().enumerate() {
        if let CompiledEdgeKind::ControlValve(cv) = &edge.kind {
            if cv.fixed || cv.status_changes < MAX_VALVE_STATUS_CHANGES {
                continue;
            }
            let wanted = next_valve_status(
                cv,
                edge.process,
                heads[edge.from_idx],
                heads[edge.to_idx],
                flows[e_idx],
                status_htol,
                status_qtol,
            );
            if wanted != cv.status {
                converged = false;
                warnings.push(format!(
                    "Valve edge {} status cycling: frozen {:?} after {} changes while its rule asks for {:?}; the solution does not satisfy its control logic",
                    edge.id, cv.status, cv.status_changes, wanted
                ));
            }
        }
    }
    if !converged {
        warnings.push(format!(
            "Hydraulic solver did not converge within {} iterations",
            opts.max_iterations
        ));
    }

    let mut node_results: Vec<NodeHydraulicResult> = Vec::with_capacity(n_nodes);
    for (idx, node) in net.nodes.iter().enumerate() {
        let elevation_m = node.position[2];
        let total_head_m = heads[idx];
        let pressure_head_m = total_head_m - elevation_m;
        let pressure_pa = head_m_to_pa(pressure_head_m, rho);
        if pressure_pa < opts.min_pressure_pa {
            warnings.push(format!(
                "Node {} pressure ({:.1} Pa) below minimum ({:.1} Pa)",
                node.id, pressure_pa, opts.min_pressure_pa
            ));
        }
        node_results.push(NodeHydraulicResult {
            node_id: node.id,
            total_head_m,
            elevation_m,
            pressure_head_m,
            pressure_pa,
            net_outflow_m3_s: nodal_outflow[idx],
        });
    }

    let mut edge_results: Vec<EdgeHydraulicResult> = Vec::with_capacity(n_edges);
    for (e_idx, edge) in compiled_edges.iter().enumerate() {
        let q = flows[e_idx];
        let ev = eval_edge(edge, q);

        let raw = &net.edges[e_idx];
        let (npsh_available_m, npsh_margin_m, pump) = pump_result(
            edge, q, node_results[edge.from_idx].pressure_pa,
            heads[edge.to_idx] - heads[edge.from_idx], ev.head_loss_m, &mut warnings,
        );
        if raw.hydraulic_data.fittings.iter().any(|f| f.transition_inlet_re(ev.reynolds, edge.id_m, q < 0.0)
            .is_some_and(|re| re > 0.0 && re < 4000.0)) {
            warnings.push(format!("Edge {}: reducer/expander uses a turbulent K below inlet Re = 4000", edge.id));
        }
        let show_minor = opts.include_loss_details || !raw.hydraulic_data.fittings.is_empty() || edge.process.fluid_state.is_some();
        let manual_k = match &raw.kind {
            EdgeKind::Pipe { minor_loss_k, .. } | EdgeKind::Valve { minor_loss_k, .. } => *minor_loss_k,
            EdgeKind::Pump { .. } => 0.0,
        };
        let velocity_head = ev.velocity_m_s.abs() * ev.velocity_m_s / (2.0 * GRAVITY);
        let minor_loss_head_m = show_minor.then(|| {
            if is_closed_link(&edge.kind) { 0.0 } else { manual_k * velocity_head + edge.process.fitting_head(q).0 }
        });
        let minor_loss_k = minor_loss_head_m.filter(|_| velocity_head != 0.0 && !is_closed_link(&edge.kind))
            .map(|h| h / velocity_head);

        let (head_loss_m, valve) = match &edge.kind {
            CompiledEdgeKind::ControlValve(cv) => {
                let head_loss_m = if cv.status == ValveStatus::Active {
                    heads[edge.from_idx] - heads[edge.to_idx]
                } else {
                    ev.head_loss_m
                };
                let vr = valve_edge_result(
                    cv,
                    q,
                    heads[edge.from_idx] - heads[edge.to_idx],
                    &node_results[edge.from_idx],
                    &node_results[edge.to_idx],
                    rho,
                    edge.process,
                );
                valve_warnings(edge.id, cv, &vr, &mut warnings);
                (head_loss_m, Some(vr))
            }
            _ => (ev.head_loss_m, None),
        };

        // Keep the original constant-property response byte-for-byte when
        // loss details are off. There is no density conversion in that case.
        let isolation_dp_pa = match edge.kind {
            CompiledEdgeKind::Valve { open, .. } if show_minor => {
                // A shut link has a numerical resistance, not a physical loss law.
                let drop = if open { head_loss_m } else { heads[edge.from_idx] - heads[edge.to_idx] };
                Some(valve_drop_pa(drop, rho, edge.process))
            }
            _ => None,
        };
        let parabolic_pump = match edge.kind {
            CompiledEdgeKind::Pump { curve, table: None, closed, .. } if show_minor || closed => {
                Some(ParabolicPumpPoint {
                    closed,
                    head_m: (!closed && q >= 0.0).then(|| curve.head_gain_m(q)),
                })
            }
            _ => None,
        };
        edge_results.push(EdgeHydraulicResult {
            edge_id: edge.id,
            isolation_dp_pa,
            parabolic_pump,
            flow_m3_s: q,
            velocity_m_s: ev.velocity_m_s,
            reynolds: ev.reynolds,
            friction_factor: ev.friction_factor,
            head_loss_m,
            npsh_available_m,
            npsh_margin_m,
            valve,
            minor_loss_head_m,
            minor_loss_k,
            fluid_state: edge.process.fluid_state,
            pump,
        });
    }

    let certificate =
        verify_hydraulics(net, &node_results, &edge_results, fluid.reference, converged, solver_backend);

    Ok(HydraulicResult {
        reference_fluid: fluid.reference_state,
        converged,
        iterations,
        nodes: node_results,
        edges: edge_results,
        certificate,
        warnings,
    })
}

fn pump_result(
    edge: &CompiledEdge, q: f64, suction_pressure_pa: f64, head_rise_m: f64,
    solved_loss_m: f64, warnings: &mut Vec<String>,
) -> (Option<f64>, Option<f64>, Option<PumpOperatingPoint>) {
    let CompiledEdgeKind::Pump { curve, table, closed, suction_area_m2 } = &edge.kind else {
        return (None, None, None);
    };
    let liquid = edge.process.properties;
    let mut available = (suction_pressure_pa + ATM_PA - liquid.vapor_pressure_pa)
        / (liquid.density_kg_m3 * GRAVITY);
    if *suction_area_m2 > 0.0 && !closed {
        available += (q / suction_area_m2).powi(2) / (2.0 * GRAVITY);
    }
    let point = table.as_ref().map(|curve| curve.performance(q));
    let required = match point {
        None => Some(curve.npsh_required_m),
        Some(p) if !closed => p.npsh_required_m,
        _ => None,
    };
    let margin = required.map(|r| available - r);
    if let Some(r) = required.filter(|_| margin.is_some_and(|m| m < 0.0)) {
        warnings.push(format!("Pump edge {} cavitation risk: NPSHa ({available:.2} m) < NPSHr ({r:.2} m)", edge.id));
    }
    let shutoff = table.as_ref().map_or(curve.shutoff_head_m, TabulatedPumpCurve::shutoff_head_m);
    if *closed {
        warnings.push(format!(
            "Pump edge {} is shut: the head rise across it ({:.2} m) exceeds its shutoff head ({:.2} m), so it delivers no flow (check valve closed)",
            edge.id, (head_rise_m + edge.process.elevation_head_m) / edge.process.scale, shutoff
        ));
    } else if q < 0.0 {
        warnings.push(format!("Pump edge {} operating in reverse flow ({q:.6} m3/s)", edge.id));
    } else {
        let gain = point.map_or_else(
            || {
                if edge.process.scale == 1.0 && edge.process.fitting_head(q).0 == 0.0 {
                    -solved_loss_m
                } else {
                    curve.head_gain_m(q)
                }
            },
            |p| p.head_m,
        );
        if gain < 0.0 {
            warnings.push(format!("Pump edge {} operating beyond runout (head gain {gain:.2} m < 0)", edge.id));
        }
    }
    let operating = table.as_ref().zip(point).map(|(table, p)| {
        if !closed && p.outside_rated_flow {
            warnings.push(format!("Pump edge {} is outside its tabulated flow range; pump head is extrapolated and efficiency and NPSHr are unavailable", edge.id));
        } else if !closed && required.is_none() {
            warnings.push(format!("Pump edge {} needs NPSHr data at the scaled speed/diameter to calculate cavitation margin", edge.id));
        }
        let bep = table.bep_flow_m3_s();
        PumpOperatingPoint {
            flow_m3_s: if *closed { 0.0 } else { q },
            head_m: (!closed).then_some(p.head_m),
            efficiency: if *closed { None } else { p.efficiency },
            bep_flow_m3_s: bep,
            bep_percent: (!closed).then_some(100.0 * q / bep),
            npsh_required_m: required,
            npsh_available_m: available,
            npsh_margin_m: margin,
            closed: *closed,
            outside_rated_flow: !closed && p.outside_rated_flow,
        }
    });
    (Some(available), margin, operating)
}
