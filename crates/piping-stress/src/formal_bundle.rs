//! Experimental, opt-in (feature `formal-bundle`): records, for every member end whose
//! certified ratio bound the code check computes, the exact f64 inputs and outputs of that
//! computation, so an external checker (`experimental/formal-verification`) can verify the
//! bound in exact arithmetic. Recording never changes a computed value.
//!
//! Recording is per thread and off until [`start`]; [`take`] returns the records and stops.

use std::cell::RefCell;

use serde::Serialize;

/// One member end of one solved case, as the code check saw it (check.rs, the
/// `ratio_upper_bound` block of `evaluate_compiled_results`).
#[derive(Debug, Clone, Serialize)]
pub struct EndRecord {
    /// Operating condition and friction-envelope case being evaluated.
    pub condition_id: String,
    pub case: usize,
    pub edge: String,
    pub element: usize,
    pub start: bool,
    // Section (EdgeSection) and SIFs (ExpansionSifs), in the code's units.
    pub a_corr: f64,
    pub z_corr: f64,
    pub thrust_kn: f64,
    pub a_nom: f64,
    pub z_nom: f64,
    pub i_a: f64,
    pub i_in: f64,
    pub i_out: f64,
    pub i_t: f64,
    /// The compiler's in-plane direction, before the code check normalizes it.
    pub in_plane: Option<[f64; 2]>,
    pub i_sus: f64,
    pub i_t_sus: f64,
    pub displacement_scale: f64,
    /// Member end forces `[n, mt, my, mz]` (kN, kN·m).
    pub sus: [f64; 4],
    pub ope: [f64; 4],
    pub inst: Option<[f64; 4]>,
    /// Certified bounds `[n, t, my, mz]` after `widen_for_recovery`.
    pub b_sus: [f64; 4],
    pub b_ope: [f64; 4],
    pub b_inst: Option<[f64; 4]>,
    /// Upper bound on the S_L floor of the other conditions, when S_A took one.
    pub floor_ub: Option<f64>,
    pub eq1b: bool,
    pub f: f64,
    pub sc: f64,
    /// S_h of the allowable range and of the S_L ratio.
    pub sh_a: f64,
    pub sh: f64,
    /// What the code computed.
    pub sl_ub: f64,
    pub se_ub: f64,
    pub sa_lb: f64,
    /// This end's contribution `max(sl_ub / sh, se_ub / sa_lb)`, rounded as the code does.
    pub ratio_ub: f64,
}

/// One load case of one solved case: the data of the engine's member force recovery
/// `f = s·(K·T·u − Σ fef)` (`compute_internal_forces_3d_with_loads`) and the force bounds
/// before (`force_bounds_3d`) and after `widen_for_recovery` (check.rs).
#[derive(Debug, Clone, Serialize)]
pub struct RecoveryRecord {
    pub condition_id: String,
    pub case: usize,
    /// `sus`, `ope` or `sus_installed`.
    pub load: String,
    /// The solver input of the case (geometry, sections, loads).
    pub input: dedaliano_engine::types::SolverInput3D,
    /// Node id and `[ux, uy, uz, rx, ry, rz]`, as solved.
    pub displacements: Vec<(usize, [f64; 6])>,
    /// Element id and the engine's forces `[n, vy, vz, mx, my, mz]` at the start then the end,
    /// before the rigid lengths are carried across (`transport_rigid_lengths`).
    pub forces: Vec<(usize, [f64; 12])>,
    /// Element id and `[n, vy, vz, t, my, mz]`: the engine's bound and the widened bound.
    pub b0: Vec<(usize, [f64; 6])>,
    pub w: Vec<(usize, [f64; 6])>,
    /// B31J rigid lengths: their bounds come from the branch (`rigid_length_bounds`).
    pub rigid_ids: Vec<usize>,
    /// `(rigid_id, branch_id, at_start, length_m)` of each B31J rigid length
    /// (`CompiledModel::branch_rigid_lengths`; `transport_rigid_lengths` carries the branch end
    /// forces across it).
    pub rigid_lengths: Vec<(usize, usize, bool, f64)>,
}

/// One member end of one displacement stress range between two operating conditions
/// (check.rs `operating_range`, the certified block), as the code saw it.
#[derive(Debug, Clone, Serialize)]
pub struct RangeRecord {
    pub condition_a: String,
    pub condition_b: String,
    pub case: usize,
    pub edge: String,
    pub element: usize,
    pub start: bool,
    /// `[a_corr, z_corr, thrust_kn]` of each condition's section (S_L).
    pub sec_a: [f64; 3],
    pub sec_b: [f64; 3],
    /// Condition a's nominal section (S_E).
    pub a_nom: f64,
    pub z_nom: f64,
    /// The two conditions' SIFs, enveloped.
    pub i_a: f64,
    pub i_in: f64,
    pub i_out: f64,
    pub i_t: f64,
    pub in_plane: Option<[f64; 2]>,
    pub i_sus: f64,
    pub i_t_sus: f64,
    /// Displacement scales (§319.2.2(b)(4)) of each condition.
    pub ka: f64,
    pub kb: f64,
    /// End forces `[n, mt, my, mz]`: held sustained, operating, installed sustained.
    pub sa: [f64; 4],
    pub oa: [f64; 4],
    pub sb: [f64; 4],
    pub ob: [f64; 4],
    pub ia: Option<[f64; 4]>,
    pub ib: Option<[f64; 4]>,
    /// Their certified bounds `[n, t, my, mz]`.
    pub b_sa: [f64; 4],
    pub b_oa: [f64; 4],
    pub b_sb: [f64; 4],
    pub b_ob: [f64; 4],
    pub b_ia: Option<[f64; 4]>,
    pub b_ib: Option<[f64; 4]>,
    pub floor_ub: Option<f64>,
    pub eq1b: bool,
    pub f: f64,
    pub sc: f64,
    pub sh: f64,
    /// What the code computed (`sl_ub` includes the floor).
    pub sl_ub: f64,
    pub se_ub: f64,
    pub sa_lb: f64,
    pub ratio_ub: f64,
}

/// Eq. (1d): the greatest range of an edge takes `f` from the equivalent cycles; its ratio
/// bound is divided by `scale = f / f_cycle` (check.rs `envelope_conditions`).
#[derive(Debug, Clone, Serialize)]
pub struct ScaleRecord {
    pub edge: String,
    /// `None`: the condition `to` against the installed state.
    pub from: Option<String>,
    pub to: String,
    pub scale: f64,
    pub ratio_upper_bound: Option<f64>,
}

thread_local! {
    static RANGES: RefCell<Option<Vec<RangeRecord>>> = const { RefCell::new(None) };
    static SCALES: RefCell<Option<Vec<ScaleRecord>>> = const { RefCell::new(None) };
    static RECOVERY: RefCell<Option<Vec<RecoveryRecord>>> = const { RefCell::new(None) };
    static SINK: RefCell<Option<Vec<EndRecord>>> = const { RefCell::new(None) };
    static CONTEXT: RefCell<(String, usize)> = const { RefCell::new((String::new(), 0)) };
}

pub fn is_recording() -> bool {
    SINK.with(|s| s.borrow().is_some())
}

/// Starts recording on this thread (discarding anything recorded before).
pub fn start() {
    SINK.with(|s| *s.borrow_mut() = Some(Vec::new()));
    RECOVERY.with(|s| *s.borrow_mut() = Some(Vec::new()));
    RANGES.with(|s| *s.borrow_mut() = Some(Vec::new()));
    SCALES.with(|s| *s.borrow_mut() = Some(Vec::new()));
}

/// Returns the range records and stops recording them.
pub fn take_ranges() -> Vec<RangeRecord> {
    RANGES.with(|s| s.borrow_mut().take().unwrap_or_default())
}

/// Returns the eq. (1d) scale records and stops recording them.
pub fn take_scales() -> Vec<ScaleRecord> {
    SCALES.with(|s| s.borrow_mut().take().unwrap_or_default())
}

pub(crate) fn record_range(r: RangeRecord) {
    RANGES.with(|s| {
        if let Some(v) = s.borrow_mut().as_mut() {
            v.push(r);
        }
    });
}

pub(crate) fn record_scale(r: ScaleRecord) {
    SCALES.with(|s| {
        if let Some(v) = s.borrow_mut().as_mut() {
            v.push(r);
        }
    });
}

/// Returns the recovery records and stops recording them; call before [`take`].
pub fn take_recovery() -> Vec<RecoveryRecord> {
    RECOVERY.with(|s| s.borrow_mut().take().unwrap_or_default())
}

pub(crate) fn record_recovery(r: RecoveryRecord) {
    RECOVERY.with(|s| {
        if let Some(v) = s.borrow_mut().as_mut() {
            v.push(r);
        }
    });
}

/// End this session, returning the member ends. Take any auxiliary records first.
pub fn take() -> Vec<EndRecord> {
    drop(take_ranges());
    drop(take_scales());
    drop(take_recovery());
    CONTEXT.with(|c| *c.borrow_mut() = Default::default());
    SINK.with(|s| s.borrow_mut().take().unwrap_or_default())
}

pub(crate) fn set_context(condition_id: &str, case: usize) {
    CONTEXT.with(|c| *c.borrow_mut() = (condition_id.to_owned(), case));
}

pub(crate) fn context() -> (String, usize) {
    CONTEXT.with(|c| c.borrow().clone())
}

pub(crate) fn record(r: EndRecord) {
    SINK.with(|s| {
        if let Some(v) = s.borrow_mut().as_mut() {
            v.push(r);
        }
    });
}
