//! Piping support contact: one-way gaps with Coulomb friction, solved on top of
//! Stabileo's public linear 3D solver (`dedaliano_engine::solver::linear::solve_3d`).
//!
//! A piping rest, guide or line stop is a set of one-way gaps between a fixed
//! "ground" node and the pipe node. Each gap holds the pipe along its normal once
//! the relative displacement closes its initial clearance, and may carry Coulomb
//! friction along one or two directions in the plane across the normal.
//!
//! The contact problem is solved by a semi-smooth Newton method. The linear model,
//! with every gap replaced by fixed reference springs, is condensed onto the
//! translations of the gap pipe nodes (one factorization plus one solve per
//! translation), which leaves a small nonlinear system in those translations. Its
//! residual uses each gap's exact force at the current displacement: penalty normal
//! force when the gap penetrates, and the Coulomb return mapping (projection of the
//! elastic trial force onto the disc of radius `μN`) for friction. The Newton
//! matrix is the exact (non-symmetric) tangent, solved densely, with a
//! backtracking line search on the residual norm. The status of every gap is a
//! function of the displacement, not a separate iterate, so there is no
//! stuck/lifted cycling to freeze. If the direct solve does not converge, the
//! loads are applied in increments carrying the friction history.
//!
//! The final status is then solved once more as a linear system (below), and the
//! contact conditions are checked on that solution ([`ContactResidual`]); a gap
//! that violates them makes the solve not converged.
//!
//! With friction, several distinct equilibria can satisfy those conditions for the same
//! loads and friction history. After every frictional solve, [`other_starts`] restarts
//! Newton from other displacements and contact states. A second equilibrium that passes the
//! same checks withholds convergence ([`ContactAmbiguity`]). Finding none proves nothing.
//! See docs/CONTACT_AMBIGUITY.md.
//!
//! Nothing here needs engine internals. Each closed gap (and each stuck
//! friction direction) is a penalty spring, assembled as an axial-only
//! [`ConnectorElement`] from the pipe node to a dedicated fully fixed node
//! placed along the spring's direction; the spring's reference offset is that
//! node's imposed displacement. A sliding gap applies its friction force
//! `mu * N` as a nodal load on the pipe node. Results are mapped back to the
//! caller's model: the dedicated nodes are removed and their reactions (plus
//! the sliding friction forces) are reported at the caller's ground node.
//!
//! `initial_state` + `freeze_state` + `settle_gaps` hold the support state of
//! one case (typically OPE) while solving another (SUS), as CAESAR II and
//! Stabileo do for the sustained case; held gaps whose result disagrees with
//! their held status are reported in `diagnostics` as "Held state: ...".

use std::collections::{HashMap, HashSet};
use std::rc::Rc;

mod blocks;
mod factor;
mod probes;
use factor::dense_lu;
mod rotations;

use dedaliano_engine::certify::forces::{force_bounds_3d, ForceBound3D};
use dedaliano_engine::certify::{certify_linear_3d, Certificate};
use dedaliano_engine::linalg::sparse::CscMatrix;
use dedaliano_engine::linalg::sparse_chol::{numeric_cholesky, sparse_cholesky_solve, symbolic_cholesky, SymbolicCholesky};
use dedaliano_engine::load_session::LoadSession3D;
use dedaliano_engine::solver::assembly::assemble_sparse_3d;
use dedaliano_engine::solver::dof::DofNumbering;
use dedaliano_engine::solver::linear::solve_3d;
use dedaliano_engine::types::{
    AnalysisResults3D, ConnectorElement, Displacement3D, Reaction3D, SolverInput3D,
    SolverLoad3D, SolverNodalLoad3D, SolverNode3D, SolverSupport3D,
};
use serde::{Deserialize, Serialize};

/// One-way gap between a fixed ground node (`node_i`) and a pipe node (`node_j`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GapElement {
    pub id: usize,
    /// Ground node (fully fixed in the caller's model, possibly with an imposed displacement).
    pub node_i: usize,
    /// Pipe node.
    pub node_j: usize,
    /// Normal as a global axis (0 = X, 1 = Y, 2 = Z) when `frame` is absent.
    pub direction: usize,
    /// Initial clearance (m). The gap closes when `n·(u_j − u_i) < −initial_gap`.
    pub initial_gap: f64,
    /// Penalty stiffness when closed (kN/m).
    pub stiffness: f64,
    /// Coulomb friction coefficient (alias of `friction_coefficient`).
    #[serde(default)]
    pub friction: Option<f64>,
    /// First friction direction as a global axis (when `frame` is absent).
    #[serde(default)]
    pub friction_direction: Option<usize>,
    /// Second friction direction as a global axis (when `frame` is absent). With both,
    /// Coulomb bounds the resultant in their plane, |Ft| <= mu*N.
    #[serde(default)]
    pub friction_direction_2: Option<usize>,
    /// Coulomb friction coefficient.
    #[serde(default)]
    pub friction_coefficient: Option<f64>,
    /// The gap's own orthonormal axes as rows: the normal it holds, then its two friction
    /// directions. Replaces `direction` and both friction directions.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frame: Option<[[f64; 3]; 3]>,
}

impl GapElement {
    pub(crate) fn carries_translation(&self, axis: usize) -> bool {
        let (a, b) = self.friction_axes();
        self.normal()[axis] != 0.
            || (self.mu().is_some_and(|mu| mu > 0.)
                && [a, b].into_iter().flatten().any(|v| v[axis] != 0.))
    }

    pub(crate) fn normal(&self) -> [f64; 3] {
        match self.frame {
            Some(f) => f[0],
            None => axis(self.direction),
        }
    }

    pub(crate) fn friction_axes(&self) -> (Option<[f64; 3]>, Option<[f64; 3]>) {
        match self.frame {
            Some(f) => (Some(f[1]), Some(f[2])),
            None => (
                self.friction_direction.map(axis),
                self.friction_direction_2.map(axis),
            ),
        }
    }

    pub(crate) fn mu(&self) -> Option<f64> {
        self.friction.or(self.friction_coefficient)
    }
}

/// Newton iterations per contact solve (and per load increment) in the stress checks for a
/// model with `gaps` gaps: one per gap, at least 60. A line with many rests can take about
/// one iteration per rest that starts sliding.
pub(crate) fn contact_max_iter(gaps: usize) -> usize {
    gaps.max(60)
}

fn axis(d: usize) -> [f64; 3] {
    let mut v = [0.0; 3];
    v[d.min(2)] = 1.0;
    v
}

/// Status of one gap carried between solves.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GapStateEntry {
    pub id: usize,
    pub closed: bool,
    /// 0 = stuck; ±1 (one friction direction) or a unit vector component (two directions).
    pub slip: f64,
    pub slip_offset: f64,
    pub slip_2: f64,
    pub slip_offset_2: f64,
}

/// Contact state of every gap, as returned by one solve and accepted by the next.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ContactState {
    pub gaps: Vec<GapStateEntry>,
}

/// Input of [`solve_contact_3d`].
#[derive(Debug, Clone)]
pub struct ContactInput3D {
    /// The linear model. Ground nodes (`node_i` of every gap) must be fully fixed there and
    /// connected to nothing but gaps.
    pub solver: SolverInput3D,
    pub gap_elements: Vec<GapElement>,
    pub max_iter: Option<usize>,
    pub tolerance: Option<f64>,
    /// Ignored: kept for input compatibility with the earlier active-set iteration.
    pub max_flips: Option<usize>,
    pub initial_state: Option<ContactState>,
    /// Hold every gap's status from `initial_state`, except those in `settle_gaps`.
    pub freeze_state: bool,
    pub settle_gaps: Vec<usize>,
    /// Certify the final state: interval-certify its linear system and check, with that
    /// error bound, that every gap's reported state actually holds (see [`ContactCertificate`]).
    pub certify: bool,
}

/// Result of one gap.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GapContactInfo {
    pub id: usize,
    /// "open" or "closed".
    pub status: String,
    /// Relative displacement along the normal, `n·(u_j − u_i)`.
    pub displacement: f64,
    /// Normal spring force (negative in compression, the sign the engine reports).
    pub force: f64,
    pub penetration: f64,
    pub friction_force: f64,
    pub friction_force_2: f64,
    /// The solve did not settle this gap: its final state violates the contact conditions
    /// (see [`ContactResidual`]). The name is kept from the earlier `max_flips` freeze.
    pub frozen: bool,
}

/// Result of [`solve_contact_3d`].
#[derive(Debug, Clone)]
pub struct ContactResult3D {
    pub results: AnalysisResults3D,
    pub iterations: usize,
    pub converged: bool,
    pub gap_status: Vec<GapContactInfo>,
    pub diagnostics: Vec<String>,
    pub state: ContactState,
    /// Present when `certify` was asked.
    pub certificate: Option<ContactCertificate>,
    /// Contact conditions checked on the final solution; `converged` requires every
    /// solved-for gap within both bounds described by [`ContactResidual`], and no second
    /// equilibrium in `ambiguity`.
    pub residual: ContactResidual,
    /// A second equilibrium for the same loads and history. `None` does not prove uniqueness.
    pub ambiguity: Option<ContactAmbiguity>,
}

impl ContactResult3D {
    /// Why a result with `converged == false` cannot be used, to follow "the contact solve".
    pub(crate) fn refusal(&self) -> &'static str {
        if self.ambiguity.is_some() {
            "found more than one equilibrium"
        } else {
            "did not converge"
        }
    }
}

/// Two distinct solutions of one contact problem, compared at the pipe node whose total
/// support force differs most. Both satisfy equilibrium, contact and Coulomb friction with
/// the same loads, support movements, friction origins and held states.
#[derive(Debug, Clone)]
pub struct ContactAmbiguity {
    pub node_id: usize,
    /// Total force of the node's gaps on the pipe (kN) in the returned results.
    pub force_kn: [f64; 3],
    /// The same force in the other equilibrium.
    pub other_force_kn: [f64; 3],
}

impl ContactAmbiguity {
    /// The finding and what to do, for the errors and warnings users read.
    pub(crate) fn message(&self) -> String {
        let v = |f: [f64; 3]| {
            // Adding zero turns a rounded -0.0000 into 0.0000.
            let [x, y, z] = f.map(|c| (c * 1e4).round() / 1e4 + 0.0);
            format!("({x:.4}, {y:.4}, {z:.4})")
        };
        format!(
            "More than one support equilibrium satisfies these loads and friction history. At N{} the support force on the pipe can be {} or {} kN (X, Y, Z). The model does not determine which one occurs, so neither can be used for design. Review friction, clearances and the loading sequence at the supports.",
            self.node_id,
            v(self.force_kn),
            v(self.other_force_kn),
        )
    }
}

/// A posteriori certificate of a contact solution.
///
/// The final support state turns the problem into one linear system (the model plus one
/// penalty spring per closed gap or stuck friction direction, plus the sliding friction
/// loads). `linear` certifies that system: `‖u* − ũ‖₂ ≤ abs_bound`, so every relative
/// displacement along a unit direction is off by at most `abs_bound`. With that bound each
/// gap's state is checked to hold with margin:
/// - closed: penetration `−n·Δu − gap > abs_bound` (compression certain);
/// - open: clearance `n·Δu + gap > abs_bound`;
/// - stuck friction: `|F_t| + μ·k·abs_bound·√d < μ·(N − k·abs_bound)` (d friction directions).
///
/// Sliding friction cannot be confirmed that way (its trial force equals `μN` by
/// construction); instead `sliding_residual` bounds how far the applied friction is from
/// `μN` at the certified solution. Fully frozen gaps are excluded. A sustained
/// solve with prescribed normal status checks which side of zero the normal
/// force occupies. In tension it must stay strictly negative within the bound,
/// with no friction springs or sliding loads. This certifies the prescribed
/// model only. It does not establish physical seating or uniqueness.
#[derive(Debug, Clone)]
pub struct ContactCertificate {
    pub linear: Certificate,
    /// Bounds on member force errors of the final linear system (caller's elements only).
    pub force_bounds: Vec<ForceBound3D>,
    /// Every checked gap's state holds with positive margin.
    pub state_confirmed: bool,
    /// Gaps whose state could not be confirmed (margin not above the error bound).
    pub unconfirmed_gaps: Vec<usize>,
    /// Smallest margin over the checked conditions (m for status, kN for stuck friction);
    /// +∞ when no gap needed checking (all held).
    pub min_margin: f64,
    /// Largest `|applied friction − μN|` bound over sliding gaps (kN); 0 without sliding gaps.
    pub sliding_residual: f64,
    /// Gaps whose open/closed status is prescribed.
    pub held_gaps: usize,
}

/// Distance from the pipe node at which a gap spring's fixed node is placed (m).
/// An axial-only connector's stiffness does not depend on its length.
const SPRING_ARM_M: f64 = 1.0;
/// How far a sliding gap's unit slip direction may move between iterations and still count as the same.
const SLIP_DIRECTION_TOL: f64 = 1e-6;

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn slip_return_map(trial: f64, limit: f64, sliding: bool) -> f64 {
    if trial.abs() > limit * if sliding { 1.0 - 1e-9 } else { 1.0 + 1e-9 } {
        trial.signum()
    } else {
        0.0
    }
}

fn slip_return_map_2(t1: f64, t2: f64, limit: f64, sliding: bool) -> (f64, f64) {
    let m = t1.hypot(t2);
    if m > limit * if sliding { 1.0 - 1e-9 } else { 1.0 + 1e-9 } && m > 0.0 {
        (t1 / m, t2 / m)
    } else {
        (0.0, 0.0)
    }
}

fn slip_word(slip: f64) -> &'static str {
    if slip == 0.0 {
        "stuck"
    } else {
        "sliding"
    }
}

/// A penalty spring of the current contact state: force on the pipe node
/// `−k·(v·(u_pipe − u_ground) − offset)·v`.
struct Spring {
    gap_index: usize,
    pipe: usize,
    v: [f64; 3],
    k: f64,
    offset: f64,
}

/// A constant force on the pipe node from a sliding gap.
struct SlideLoad {
    gap_index: usize,
    pipe: usize,
    f: [f64; 3],
}

/// The caller's model with the ground nodes removed, ready to receive gap springs.
struct Prepared {
    base: SolverInput3D,
    /// Imposed displacement of every ground node (translations), from its support.
    ground_disp: HashMap<usize, [f64; 3]>,
    pipe_pos: HashMap<usize, [f64; 3]>,
    next_node: usize,
    next_connector: usize,
}

fn prepare(input: &ContactInput3D) -> Result<Prepared, String> {
    let grounds: HashSet<usize> = input.gap_elements.iter().map(|g| g.node_i).collect();
    let mut base = input.solver.clone();

    for e in base.elements.values() {
        if grounds.contains(&e.node_i) || grounds.contains(&e.node_j) {
            return Err(format!(
                "Support contact: ground node of a gap is connected to element {}; a gap's ground node must carry nothing but gaps.",
                e.id
            ));
        }
    }
    for c in base.connectors.values() {
        if grounds.contains(&c.node_i) || grounds.contains(&c.node_j) {
            return Err(format!(
                "Support contact: ground node of a gap is connected to connector {}.",
                c.id
            ));
        }
    }

    let mut ground_disp: HashMap<usize, [f64; 3]> = grounds.iter().map(|&g| (g, [0.0; 3])).collect();
    base.supports.retain(|_, s| {
        if let Some(d) = ground_disp.get_mut(&s.node_id) {
            *d = [s.dx.unwrap_or(0.0), s.dy.unwrap_or(0.0), s.dz.unwrap_or(0.0)];
            false
        } else {
            true
        }
    });
    base.nodes.retain(|_, n| !grounds.contains(&n.id));

    let pipe_pos: HashMap<usize, [f64; 3]> = base.nodes.values().map(|n| (n.id, [n.x, n.y, n.z])).collect();
    for g in &input.gap_elements {
        if !pipe_pos.contains_key(&g.node_j) {
            return Err(format!("Support contact: gap {} names pipe node {}, which is not in the model.", g.id, g.node_j));
        }
        if g.node_i == g.node_j {
            return Err(format!("Support contact: gap {} joins node {} to itself.", g.id, g.node_i));
        }
        if !(g.stiffness.is_finite() && g.stiffness > 0.0) {
            return Err(format!("Support contact: gap {} needs a positive stiffness.", g.id));
        }
        if let Some(f) = g.frame {
            if g.friction_direction.is_some() || g.friction_direction_2.is_some() {
                return Err(format!(
                    "Support contact: gap {} gives both a frame and friction directions; the frame's rows are its friction directions.",
                    g.id
                ));
            }
            for a in 0..3 {
                for b in 0..3 {
                    let want = if a == b { 1.0 } else { 0.0 };
                    if (dot(f[a], f[b]) - want).abs() > 1e-9 {
                        return Err(format!("Support contact: gap {}: the rows of its frame must be orthonormal.", g.id));
                    }
                }
            }
        }
    }

    let max_node = input.solver.nodes.values().map(|n| n.id).max().unwrap_or(0);
    let max_member = input
        .solver
        .elements
        .values()
        .map(|e| e.id)
        .chain(input.solver.connectors.values().map(|c| c.id))
        .max()
        .unwrap_or(0);
    Ok(Prepared {
        base,
        ground_disp,
        pipe_pos,
        next_node: max_node + 1,
        next_connector: max_member + 1,
    })
}

/// Solve the prepared model with the given springs and sliding loads. Returns the raw results
/// and, per spring, the id of the fixed node it was attached to.
fn solve_state(
    prep: &Prepared,
    gaps: &[GapElement],
    springs: &[Spring],
    slides: &[SlideLoad],
) -> Result<(AnalysisResults3D, Vec<usize>), String> {
    let (model, spring_nodes) = state_model(prep, gaps, springs, slides);
    let result = solve_3d(&model).or_else(|e| crate::relative_tee::retry(&model, e))?;
    Ok((result, spring_nodes))
}

/// Full solves of one spring state under different sliding loads, as the condensation probes
/// need: the structure is the same in every one and only the loads differ.
///
/// A tied model without curved beams goes through the engine's load session, which builds the
/// constrained structure (assembly, reduced stiffness, stability classification and
/// factorization) once and repeats only the load-dependent part of `solve_3d`, with the same
/// arithmetic for each solve. Any other model, and any solve the session refuses, takes
/// [`solve_state`], so errors and the tee retry are exactly those of a separate solve.
struct ProbeSolves<'a> {
    prep: &'a Prepared,
    gaps: &'a [GapElement],
    springs: &'a [Spring],
    session: Option<LoadSession3D>,
}

impl<'a> ProbeSolves<'a> {
    fn new(prep: &'a Prepared, gaps: &'a [GapElement], springs: &'a [Spring]) -> Self {
        let shares = !prep.base.constraints.is_empty() && prep.base.curved_beams.is_empty();
        #[cfg(test)]
        let shares = shares && !tests::NO_PROBE_SESSION.get();
        let session = shares
            .then(|| LoadSession3D::from_input(state_model(prep, gaps, springs, &[]).0).ok())
            .flatten();
        ProbeSolves { prep, gaps, springs, session }
    }

    fn solve(&self, slides: &[SlideLoad]) -> Result<AnalysisResults3D, String> {
        if let Some(session) = &self.session {
            // The loads of this state alone: the springs add none.
            let loads = state_model_loads(self.prep, slides);
            #[cfg(test)]
            tests::SHARED_PROBES.set(tests::SHARED_PROBES.get() + 1);
            if let Ok(result) = session.solve_loads(&loads) {
                return Ok(result);
            }
        }
        #[cfg(test)]
        tests::SEPARATE_PROBES.set(tests::SEPARATE_PROBES.get() + 1);
        Ok(solve_state(self.prep, self.gaps, self.springs, slides)?.0)
    }
}

/// The loads of [`state_model`]: the base model's, then every nonzero sliding load.
fn state_model_loads(prep: &Prepared, slides: &[SlideLoad]) -> Vec<SolverLoad3D> {
    let mut loads = prep.base.loads.clone();
    push_slide_loads(&mut loads, slides);
    loads
}

fn push_slide_loads(loads: &mut Vec<SolverLoad3D>, slides: &[SlideLoad]) {
    for l in slides {
        if l.f.iter().all(|c| *c == 0.0) {
            continue;
        }
        loads.push(SolverLoad3D::Nodal(SolverNodalLoad3D {
            node_id: l.pipe,
            fx: l.f[0],
            fy: l.f[1],
            fz: l.f[2],
            mx: 0.0,
            my: 0.0,
            mz: 0.0,
            bw: None,
        }));
    }
}

/// The prepared model in one contact state: a fixed node, a support with the spring's
/// reference offset and an axial connector per spring, plus the sliding loads. Returns the
/// model and, per spring, its fixed node.
fn state_model(
    prep: &Prepared,
    gaps: &[GapElement],
    springs: &[Spring],
    slides: &[SlideLoad],
) -> (SolverInput3D, Vec<usize>) {
    let mut model = prep.base.clone();
    let mut spring_nodes = Vec::with_capacity(springs.len());
    for (si, s) in springs.iter().enumerate() {
        let p = prep.pipe_pos[&s.pipe];
        let ground = prep.ground_disp[&gaps[s.gap_index].node_i];
        let fixed = prep.next_node + si;
        let conn_id = prep.next_connector + si;
        model.nodes.insert(
            format!("gap-spring-node-{fixed}"),
            SolverNode3D {
                id: fixed,
                x: p[0] - SPRING_ARM_M * s.v[0],
                y: p[1] - SPRING_ARM_M * s.v[1],
                z: p[2] - SPRING_ARM_M * s.v[2],
            },
        );
        let d = [
            ground[0] + s.offset * s.v[0],
            ground[1] + s.offset * s.v[1],
            ground[2] + s.offset * s.v[2],
        ];
        model.supports.insert(
            format!("gap-spring-support-{si}"),
            fixed_support(fixed, d),
        );
        model.connectors.insert(
            format!("gap-spring-{conn_id}"),
            ConnectorElement {
                c_axial: 0.0,
                c_shear: 0.0,
                c_moment: 0.0,
                c_shear_z: 0.0,
                c_bend_y: 0.0,
                c_bend_z: 0.0,
                id: conn_id,
                node_i: fixed,
                node_j: s.pipe,
                k_axial: s.k,
                k_shear: 0.0,
                k_moment: 0.0,
                k_shear_z: 0.0,
                k_bend_y: 0.0,
                k_bend_z: 0.0,
            },
        );
        spring_nodes.push(fixed);
    }
    push_slide_loads(&mut model.loads, slides);
    (model, spring_nodes)
}

/// Fast inner solve for the contact iteration. The base model's free stiffness is assembled
/// once; each pass only adds its gap springs (`k·v·vᵀ` on the pipe node's translations) and
/// refactors on the same sparsity pattern. The iteration only needs the pipe translations;
/// the reported results always come from a full `solve_3d` of the final state.
///
/// Handles disjoint free EqualDOF pairs and complete principal-axis rotation ties.
/// Inclined supports, curved beams, unrecognized constraints and factorization failures
/// take the full solve path. The projection can change the last bits of a probe.
struct FastBase {
    nf: usize,
    base_values: Vec<f64>,
    work: CscMatrix,
    sym: Rc<SymbolicCholesky>,
    rhs0: Vec<f64>,
    u_r: Vec<f64>,
    /// Per gap pipe node: its translational DOFs and, for each free lower-triangle pair, the
    /// index of that entry in the CSC values.
    pipe_slots: HashMap<usize, PipeSlots>,
}

/// A pipe node's translational DOFs and the CSC value index of each free lower-triangle pair.
type PipeSlots = ([usize; 3], [[Option<usize>; 3]; 3]);

impl FastBase {
    fn build(prep: &Prepared, gaps: &[GapElement]) -> Option<FastBase> {
        let base = &prep.base;
        if !base.curved_beams.is_empty()
            || base.supports.values().any(|s| s.is_inclined.unwrap_or(false))
        {
            return None;
        }
        let dof = DofNumbering::build_3d(base);
        if dof.dofs_per_node < 6 {
            return None;
        }
        let nf = dof.n_free;
        let n = dof.n_total;
        if nf == 0 {
            return None;
        }
        let asm = assemble_sparse_3d(base, &dof, true);
        let k_full = asm.k_full.as_ref()?;

        let mut u_r = vec![0.0; n - nf];
        for sup in base.supports.values() {
            for (i, pd) in [sup.dx, sup.dy, sup.dz, sup.drx, sup.dry, sup.drz].iter().enumerate() {
                if let Some(val) = pd {
                    if *val != 0.0 {
                        if let Some(&d) = dof.map.get(&(sup.node_id, i)) {
                            if d >= nf {
                                u_r[d - nf] = *val;
                            }
                        }
                    }
                }
            }
        }
        let kfr_ur = if u_r.iter().any(|v| *v != 0.0) {
            k_full.sparse_cross_block_matvec(&u_r, nf)
        } else {
            vec![0.0; nf]
        };
        // First merge equal free DOFs. Project auxiliary rotations separately
        // below and keep prescribed components in their original order after
        // the reduced free block.
        let mut master: Vec<usize> = (0..nf).collect();
        let mut used = vec![false; nf];
        for constraint in &base.constraints {
            if matches!(constraint, dedaliano_engine::types::Constraint::LinearMPC(_)) { continue; }
            let dedaliano_engine::types::Constraint::EqualDOF(tie) = constraint else { return None };
            if tie.dofs.is_empty() { return None; }
            for &axis in &tie.dofs {
                let i = *dof.map.get(&(tie.master_node, axis))?;
                let j = *dof.map.get(&(tie.slave_node, axis))?;
                if axis >= 6 || i == j || i >= nf || j >= nf || used[i] || used[j] {
                    return None;
                }
                used[i] = true;
                used[j] = true;
                master[j] = i;
            }
        }
        let mut rotated = rotations::principal_rows(&base.constraints, &dof, &used)?;
        let mut independent = 0;
        let slots: Vec<_> = master.iter().enumerate().map(|(i, &m)| {
            let slot = independent;
            independent += usize::from(i == m && !rotated.contains_key(&i));
            slot
        }).collect();
        let index = |i: usize| if i < nf { slots[master[i]] } else { independent + (i - nf) };
        // Form Pᵀ(f − Kfr·ur) and PᵀKffP. Only the auxiliary rotations can
        // expand into several independent variables. Pipe translations still
        // have one index for every spring, sliding load and flexibility probe.
        for weights in rotated.values_mut() {
            for (i, _) in weights { *i = index(*i); }
        }
        let mut rhs0 = vec![0.; independent];
        for i in 0..nf {
            let load = asm.f[i] - kfr_ur[i];
            if let Some(weights) = rotated.get(&i) {
                for &(k, w) in weights { rhs0[k] += w * load; }
            } else {
                rhs0[index(i)] += load;
            }
        }
        let nf = independent;

        // Explicit zeros on the gap blocks keep the sparsity pattern fixed.
        let k = &asm.k_ff;
        let mut rows = Vec::with_capacity(k.values.len());
        let mut cols = Vec::with_capacity(k.values.len());
        let mut vals = Vec::with_capacity(k.values.len());
        for j in 0..k.n {
            for p in k.col_ptr[j]..k.col_ptr[j + 1] {
                let i = k.row_idx[p];
                if !rotated.is_empty() && (rotated.contains_key(&i) || rotated.contains_key(&j)) {
                    let one_i = [(index(i), 1.)];
                    let one_j = [(index(j), 1.)];
                    let ri = rotated.get(&i).map_or(one_i.as_slice(), Vec::as_slice);
                    let rj = rotated.get(&j).map_or(one_j.as_slice(), Vec::as_slice);
                    for &(r, x) in ri {
                        for &(c, y) in rj {
                            // A diagonal contributes one triangle of an outer
                            // product. Off-diagonal entries have a symmetric
                            // counterpart, counted twice on a reduced diagonal.
                            if i == j && r < c { continue; }
                            rows.push(r);
                            cols.push(c);
                            let v = x * k.values[p] * y;
                            vals.push(if i != j && r == c { 2. * v } else { v });
                        }
                    }
                    continue;
                }
                let (r, c) = (index(i), index(j));
                rows.push(r);
                cols.push(c);
                // Both symmetric entries contribute to a collapsed diagonal.
                vals.push(if i != j && r == c { 2. * k.values[p] } else { k.values[p] });
            }
        }
        let tdofs = |node: usize| -> Option<[usize; 3]> {
            Some([
                index(*dof.map.get(&(node, 0))?),
                index(*dof.map.get(&(node, 1))?),
                index(*dof.map.get(&(node, 2))?),
            ])
        };
        let mut pipes: Vec<usize> = gaps.iter().map(|g| g.node_j).collect();
        pipes.sort_unstable();
        pipes.dedup();
        for &p in &pipes {
            let d = tdofs(p)?;
            for a in 0..3 {
                for b in 0..3 {
                    if d[a] < nf && d[b] < nf && d[a] >= d[b] {
                        rows.push(d[a]);
                        cols.push(d[b]);
                        vals.push(0.0);
                    }
                }
            }
        }
        let work = CscMatrix::from_triplets(nf, &rows, &cols, &vals);
        let find = |r: usize, c: usize| -> Option<usize> {
            (work.col_ptr[c]..work.col_ptr[c + 1]).find(|&q| work.row_idx[q] == r)
        };
        let mut pipe_slots = HashMap::new();
        for &p in &pipes {
            let d = tdofs(p)?;
            let mut slots = [[None; 3]; 3];
            for a in 0..3 {
                for b in 0..3 {
                    if d[a] < nf && d[b] < nf && d[a] >= d[b] {
                        slots[a][b] = Some(find(d[a], d[b])?);
                    }
                }
            }
            pipe_slots.insert(p, (d, slots));
        }
        let sym = Rc::new(symbolic_cholesky(&work));
        Some(FastBase {
            nf,
            base_values: work.values.clone(),
            work,
            sym,
            rhs0,
            u_r,
            pipe_slots,
        })
    }

    /// Loads the free stiffness plus the given springs into `work` and returns the matching
    /// right-hand side (base loads, imposed displacements, spring offsets and sliding loads).
    fn assemble(
        &mut self,
        prep: &Prepared,
        gaps: &[GapElement],
        springs: &[Spring],
        slides: &[SlideLoad],
    ) -> Option<Vec<f64>> {
        let nf = self.nf;
        self.work.values.copy_from_slice(&self.base_values);
        let mut rhs = self.rhs0.clone();
        for s in springs {
            let (d, slots) = self.pipe_slots.get(&s.pipe)?;
            let ground = prep.ground_disp[&gaps[s.gap_index].node_i];
            let fixed = [0, 1, 2].map(|k| ground[k] + s.offset * s.v[k]);
            let c = s.k * dot(s.v, fixed);
            for a in 0..3 {
                if d[a] >= nf {
                    continue;
                }
                rhs[d[a]] += c * s.v[a];
                for b in 0..3 {
                    let kab = s.k * s.v[a] * s.v[b];
                    if kab == 0.0 {
                        continue;
                    }
                    if d[b] >= nf {
                        rhs[d[a]] -= kab * self.u_r[d[b] - nf];
                    } else if let Some(q) = slots[a][b] {
                        self.work.values[q] += kab;
                    }
                }
            }
        }
        for l in slides {
            let (d, _) = self.pipe_slots.get(&l.pipe)?;
            for a in 0..3 {
                if d[a] < nf {
                    rhs[d[a]] += l.f[a];
                }
            }
        }
        Some(rhs)
    }

    fn value(&self, x: &[f64], g: usize) -> f64 {
        if g < self.nf {
            x[g]
        } else {
            self.u_r[g - self.nf]
        }
    }

    /// Translations of every gap pipe node in one spring state (test helper for the fast path).
    #[cfg(test)]
    fn solve(
        &mut self,
        prep: &Prepared,
        gaps: &[GapElement],
        springs: &[Spring],
        slides: &[SlideLoad],
    ) -> Option<HashMap<usize, [f64; 3]>> {
        let rhs = self.assemble(prep, gaps, springs, slides)?;
        let num = numeric_cholesky(&self.sym, &self.work)?;
        let x = sparse_cholesky_solve(&num, &rhs);
        if x.iter().any(|v| !v.is_finite()) {
            return None;
        }
        Some(
            self.pipe_slots
                .iter()
                .map(|(id, (d, _))| (*id, [self.value(&x, d[0]), self.value(&x, d[1]), self.value(&x, d[2])]))
                .collect(),
        )
    }

    /// The model with the reference springs, condensed onto the translations of `nodes`:
    /// their displacement under the model's loads (`u0`) and their flexibility `C`
    /// (row-major, `3·nodes.len()` square). A restrained translation keeps its imposed value
    /// in `u0` and a zero row and column in `C`.
    fn condense(
        &mut self,
        prep: &Prepared,
        gaps: &[GapElement],
        springs: &[Spring],
        nodes: &[usize],
    ) -> Option<(Vec<f64>, Vec<f64>)> {
        let rhs = self.assemble(prep, gaps, springs, &[])?;
        let num = numeric_cholesky(&self.sym, &self.work)?;
        let x = sparse_cholesky_solve(&num, &rhs);
        let dofs: Vec<usize> = nodes
            .iter()
            .map(|p| self.pipe_slots.get(p).map(|(d, _)| *d))
            .collect::<Option<Vec<_>>>()?
            .into_iter()
            .flatten()
            .collect();
        let n = dofs.len();
        let u0: Vec<f64> = dofs.iter().map(|&g| self.value(&x, g)).collect();
        let mut c = vec![0.0; n * n];
        if n >= 96 {
            probes::fill(&num, &dofs, &mut c);
        } else {
            let mut e = vec![0.0; self.nf];
            for (col, &g) in dofs.iter().enumerate() {
                if g >= self.nf {
                    continue;
                }
                e[g] = 1.0;
                let y = sparse_cholesky_solve(&num, &e);
                e[g] = 0.0;
                for (row, &h) in dofs.iter().enumerate() {
                    if h < self.nf {
                        c[row * n + col] = y[h];
                    }
                }
            }
        }
        if u0.iter().chain(&c).any(|v| !v.is_finite()) {
            return None;
        }
        Some((u0, c))
    }
}

fn fixed_support(node_id: usize, d: [f64; 3]) -> SolverSupport3D {
    SolverSupport3D {
        node_id,
        rx: true,
        ry: true,
        rz: true,
        rrx: true,
        rry: true,
        rrz: true,
        kx: None,
        ky: None,
        kz: None,
        krx: None,
        kry: None,
        krz: None,
        dx: (d[0] != 0.0).then_some(d[0]),
        dy: (d[1] != 0.0).then_some(d[1]),
        dz: (d[2] != 0.0).then_some(d[2]),
        drx: None,
        dry: None,
        drz: None,
        rw: None,
        kw: None,
        normal_x: None,
        normal_y: None,
        normal_z: None,
        is_inclined: None,
    }
}

/// Contact status of every gap: the state that defines the final linear system.
struct GapIter {
    closed: Vec<bool>,
    slip: Vec<f64>,
    slip_2: Vec<f64>,
    offset: Vec<f64>,
    offset_2: Vec<f64>,
}

/// A gap's status: closed or open and, when closed with friction, stuck (`slip = (0, 0)`)
/// or sliding along the unit direction `slip` of its friction axes.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Status {
    closed: bool,
    slip: (f64, f64),
}

/// A sustained case can retain the operating lift-off pattern without
/// prescribing the friction forces generated by a different load case.
#[derive(Clone, Copy)]
enum Hold {
    Free,
    Normal(bool),
    Frozen(Status),
}

type Mat3 = [[f64; 3]; 3];

fn add_scaled(f: &mut [f64; 3], v: [f64; 3], s: f64) {
    for k in 0..3 {
        f[k] += s * v[k];
    }
}

fn add_outer(t: &mut Mat3, a: [f64; 3], b: [f64; 3], s: f64) {
    for (r, ar) in t.iter_mut().zip(a) {
        for (x, bc) in r.iter_mut().zip(b) {
            *x += s * ar * bc;
        }
    }
}

/// Force of one gap on its pipe node and its tangent stiffness `T = −∂f/∂Δu`, at relative
/// displacement `du` (pipe minus ground) with friction reference `off`.
///
/// Free (`Hold::Free`), the status follows from `du`: the gap is closed when it penetrates,
/// and the friction force is the exact Coulomb projection of the elastic trial force
/// `μk·w` (w = tangential displacement from `off`) onto the disc of radius `μN`. The tangent
/// is exact wherever the force is differentiable, including the non-symmetric `μ·dN`
/// coupling of a sliding gap.
///
/// A held normal prescribes only the open/closed choice. Friction still follows
/// the return map above, with no capacity in tension. With a fully frozen status,
/// a closed gap is a linear spring (it may pull), a sliding one applies `μ·max(N, 0)` along
/// its held direction, with the across-slip spring `min(μN/|w|, μk)` of a two-direction gap.
fn gap_force(g: &GapElement, du: [f64; 3], off: (f64, f64), held: Hold) -> ([f64; 3], Mat3, Status) {
    let n = g.normal();
    let k = g.stiffness;
    let pen = -dot(n, du) - g.initial_gap;
    let mut f = [0.0; 3];
    let mut t = [[0.0; 3]; 3];
    let closed = match held {
        Hold::Free => pen > 0.0,
        Hold::Normal(closed) => closed,
        Hold::Frozen(status) => status.closed,
    };
    if !closed {
        return (f, t, Status { closed: false, slip: (0.0, 0.0) });
    }
    let n_lin = k * pen;
    add_scaled(&mut f, n, n_lin);
    add_outer(&mut t, n, n, k);
    let (first, second) = g.friction_axes();
    let (Some(mu), Some(a)) = (g.mu(), first) else {
        return (f, t, Status { closed: true, slip: (0.0, 0.0) });
    };
    // A prescribed closed bearing can pull, but then it has no friction
    // capacity, including at zero tangential travel (no stick stiffness).
    if matches!(held, Hold::Normal(true)) && n_lin <= 0.0 {
        return (f, t, Status { closed: true, slip: (0.0, 0.0) });
    }
    let normal = n_lin.max(0.0);
    let w1 = dot(a, du) - off.0;
    let w2 = second.map_or(0.0, |b| dot(b, du) - off.1);
    let wm = w1.hypot(w2);
    let slip = match held {
        Hold::Frozen(h) => h.slip,
        _ if mu * k * wm > mu * normal && wm > 0.0 => (w1 / wm, w2 / wm),
        _ => (0.0, 0.0),
    };
    if slip == (0.0, 0.0) {
        add_scaled(&mut f, a, -mu * k * w1);
        add_outer(&mut t, a, a, mu * k);
        if let Some(b) = second {
            add_scaled(&mut f, b, -mu * k * w2);
            add_outer(&mut t, b, b, mu * k);
        }
        return (f, t, Status { closed: true, slip });
    }
    let b = second.unwrap_or([0.0; 3]);
    let s = [0, 1, 2].map(|c| slip.0 * a[c] + slip.1 * b[c]);
    add_scaled(&mut f, s, -mu * normal);
    if n_lin > 0.0 {
        add_outer(&mut t, s, n, -mu * k);
    }
    if second.is_some() {
        // Across the slip direction, in the friction plane.
        let p = [0, 1, 2].map(|c| -slip.1 * a[c] + slip.0 * b[c]);
        if !matches!(held, Hold::Frozen(_)) {
            // d(w/|w|)/dw = (I − ŝŝᵀ)/|w|, which in the friction plane is p·pᵀ/|w|.
            add_outer(&mut t, p, p, mu * normal / wm);
        } else {
            let across = if wm > 0.0 { (mu * normal / wm).min(mu * k) } else { mu * k };
            add_scaled(&mut f, p, -across * (-slip.1 * w1 + slip.0 * w2));
            add_outer(&mut t, p, p, across);
        }
    }
    (f, t, Status { closed: true, slip })
}

/// Dense LU solve with partial pivoting of the `n×n` row-major `a` (destroyed). `None` when
/// a pivot vanishes relative to the matrix scale.
pub(crate) fn lu_solve(a: &mut [f64], b: &mut [f64], n: usize) -> Option<()> {
    let scale = a.iter().fold(0.0_f64, |m, v| m.max(v.abs()));
    if !(scale.is_finite() && scale > 0.0) {
        return None;
    }
    dense_lu(a, b, n, scale)
}

/// Multiply the row-major compliance by the current contact forces. Interleave independent
/// rows so the processor can overlap additions. Each row retains the scalar sum's initial
/// signed zero and column order, including products with zero forces.
fn compliance_product(c: &[f64], h: &[f64]) -> Vec<f64> {
    const ROWS: usize = 6;
    let n = h.len();
    let mut result = vec![0.0; n];
    let (blocks, tail) = result.as_chunks_mut::<ROWS>();
    for (k, block) in blocks.iter_mut().enumerate() {
        let rows = &c[k * ROWS * n..(k + 1) * ROWS * n];
        let mut sums = [std::iter::empty::<f64>().sum::<f64>(); ROWS];
        for (col, &force) in h.iter().enumerate() {
            for i in 0..ROWS {
                sums[i] += rows[i * n + col] * force;
            }
        }
        *block = sums;
    }
    for (row, value) in (blocks.len() * ROWS..n).zip(tail) {
        *value = (0..n).map(|col| c[row * n + col] * h[col]).sum();
    }
    result
}

/// The contact problem condensed onto the translations of the gap pipe nodes.
///
/// With every gap replaced by its reference springs `K_g` (normal `k`, friction axes `μk`),
/// the linear model gives the pipe translations `u = u0 + C·h`, `h` the extra nodal forces.
/// The gap forces are `f_g(u) = −K_g·Δu_g + (f_g(u) + K_g·Δu_g)`, so the contact problem is
/// the small nonlinear system `R(u) = u − λ·u0 − C·Σ_g (f_g(u) + K_g·Δu_g) = 0`
/// (`λ` scales every load and imposed displacement for load stepping).
#[derive(Clone)]
struct Condensed {
    blocks: blocks::Blocks,
    // A large independent component can have hundreds of contact transitions
    // before a useful step. Compare the admissible step lengths in that case.
    compare_steps: bool,
    n: usize,
    u0: Vec<f64>,
    c: Vec<f64>,
    /// Per gap: index of its pipe node, its ground displacement and its reference stiffness.
    node: Vec<usize>,
    ground: Vec<[f64; 3]>,
    kref: Vec<Mat3>,
}

impl Condensed {
    fn du(&self, gi: usize, u: &[f64], lambda: f64) -> [f64; 3] {
        let i = 3 * self.node[gi];
        [0, 1, 2].map(|c| u[i + c] - lambda * self.ground[gi][c])
    }

    /// Residual, Newton matrix `J = I + C·Σ(T_g − K_g)` (row-major) and each gap's status.
    fn eval(
        &self,
        gaps: &[GapElement],
        u: &[f64],
        lambda: f64,
        offsets: &[(f64, f64)],
        held: &[Hold],
        with_jacobian: bool,
    ) -> (Vec<f64>, Vec<f64>, Vec<Status>) {
        let n = self.n;
        let mut h = vec![0.0; n];
        let mut d = vec![[[0.0; 3]; 3]; n / 3];
        let mut status = Vec::with_capacity(gaps.len());
        for (gi, g) in gaps.iter().enumerate() {
            let du = self.du(gi, u, lambda);
            let (f, t, s) = gap_force(g, du, offsets[gi], held[gi]);
            status.push(s);
            let i = self.node[gi];
            let kr = &self.kref[gi];
            for a in 0..3 {
                h[3 * i + a] += f[a] + (0..3).map(|b| kr[a][b] * du[b]).sum::<f64>();
                for b in 0..3 {
                    d[i][a][b] += t[a][b] - kr[a][b];
                }
            }
        }
        let mut r = compliance_product(&self.c, &h);
        for row in 0..n {
            r[row] = u[row] - lambda * self.u0[row] - r[row];
        }
        let mut j = Vec::new();
        if with_jacobian {
            j = vec![0.0; n * n];
            for row in 0..n {
                j[row * n + row] = 1.0;
                for (i, di) in d.iter().enumerate() {
                    if di.iter().flatten().all(|v| *v == 0.0) {
                        continue;
                    }
                    for c in 0..3 {
                        j[row * n + 3 * i + c] += (0..3).map(|b| self.c[row * n + 3 * i + b] * di[b][c]).sum::<f64>();
                    }
                }
            }
        }
        (r, j, status)
    }
}

/// Largest number of displacement corrections after a refused final check.
const MAX_CORRECTIONS: usize = 3;
/// A correction must keep the motion of the converged iterate within this fraction of its
/// largest translation. A larger change is not rounding. This guards the correction only.
/// Acceptance is always the unchanged contact check.
const CORRECTION_DRIFT: f64 = 1e-5;

/// Change to `u0` that makes the condensed equations of one replayed contact state agree with
/// its full solve. `e` is the full displacement minus the condensed iterate. The sliding loads
/// are fixed in the replay, so they cancel and only its springs remain:
/// `δu0 = e − C·Σ_g (K_g − T_g)·e`, with `T_g` the springs of the replay.
fn condensed_defect(sys: &Condensed, springs: &[Spring], e: &[f64]) -> Vec<f64> {
    let mut h = vec![0.0; sys.n];
    for (gi, kr) in sys.kref.iter().enumerate() {
        let i = 3 * sys.node[gi];
        for a in 0..3 {
            h[i + a] += (0..3).map(|b| kr[a][b] * e[i + b]).sum::<f64>();
        }
    }
    for s in springs {
        let i = 3 * sys.node[s.gap_index];
        let f = s.k * dot(s.v, [e[i], e[i + 1], e[i + 2]]);
        for a in 0..3 {
            h[i + a] -= f * s.v[a];
        }
    }
    (0..sys.n)
        .map(|row| e[row] - (0..sys.n).map(|col| sys.c[row * sys.n + col] * h[col]).sum::<f64>())
        .collect()
}

fn norm_inf(v: &[f64]) -> f64 {
    v.iter().fold(0.0_f64, |m, x| m.max(x.abs()))
}

fn norm_2(v: &[f64]) -> f64 {
    v.iter().map(|x| x * x).sum::<f64>().sqrt()
}

/// Step lengths `α ∈ (0, 1)`, sorted, at which a free gap changes piece along `u + α·d`: its
/// penetration changes sign, or its tangential displacement crosses the stick zone
/// `|w| = N/k` (both are exact: Δu is linear in α, so the first is a linear root and the
/// second a quadratic one).
fn breakpoints(
    sys: &Condensed,
    gaps: &[GapElement],
    u: &[f64],
    d: &[f64],
    lambda: f64,
    offsets: &[(f64, f64)],
    held: &[Hold],
) -> Vec<f64> {
    let mut out = Vec::new();
    let inside = |a: f64| a > 0.0 && a < 1.0;
    for (gi, g) in gaps.iter().enumerate() {
        if matches!(held[gi], Hold::Frozen(_) | Hold::Normal(false)) {
            continue;
        }
        let du = sys.du(gi, u, lambda);
        let i = 3 * sys.node[gi];
        let dd = [d[i], d[i + 1], d[i + 2]];
        let n = g.normal();
        let pen = -dot(n, du) - g.initial_gap;
        let dpen = -dot(n, dd);
        if dpen != 0.0 && inside(-pen / dpen) {
            out.push(-pen / dpen);
        }
        let (first, second) = g.friction_axes();
        let (Some(_), Some(a)) = (g.mu(), first) else { continue };
        let w = (dot(a, du) - offsets[gi].0, second.map_or(0.0, |b| dot(b, du) - offsets[gi].1));
        let dw = (dot(a, dd), second.map_or(0.0, |b| dot(b, dd)));
        // |w + α·dw|² − (pen + α·dpen)² = qa·α² + qb·α + qc.
        let qa = dw.0 * dw.0 + dw.1 * dw.1 - dpen * dpen;
        let qb = 2.0 * (w.0 * dw.0 + w.1 * dw.1 - pen * dpen);
        let qc = w.0 * w.0 + w.1 * w.1 - pen * pen;
        let roots: Vec<f64> = if qa.abs() <= 1e-300 {
            if qb != 0.0 { vec![-qc / qb] } else { Vec::new() }
        } else {
            let disc = qb * qb - 4.0 * qa * qc;
            if disc < 0.0 {
                Vec::new()
            } else {
                let q = -0.5 * (qb + qb.signum() * disc.sqrt());
                let mut r = vec![q / qa];
                if q != 0.0 {
                    r.push(qc / q);
                }
                r
            }
        };
        for alpha in roots {
            if inside(alpha) && pen + alpha * dpen > 0.0 {
                out.push(alpha);
            }
        }
    }
    out.sort_by(f64::total_cmp);
    out
}

/// A few more Newton steps after convergence, each kept only while it lowers ‖R‖: near the
/// solution the convergence is quadratic, so this takes the iterate to rounding level and the
/// result no longer depends on where the tolerance cut the iteration (two equivalent models,
/// e.g. the same plant in other coordinates, then give the same answer to rounding).
#[allow(clippy::too_many_arguments)]
fn polish(
    sys: &Condensed,
    gaps: &[GapElement],
    u: &mut Vec<f64>,
    lambda: f64,
    offsets: &[(f64, f64)],
    held: &[Hold],
    mut r: Vec<f64>,
    mut j: Vec<f64>,
) {
    for _ in 0..4 {
        let mut step: Vec<f64> = r.iter().map(|x| -x).collect();
        if sys.blocks.solve(&mut j, &mut step).is_none() {
            return;
        }
        let trial: Vec<f64> = u.iter().zip(&step).map(|(x, s)| x + s).collect();
        let (rt, jt, _) = sys.eval(gaps, &trial, lambda, offsets, held, true);
        if norm_2(&rt) >= norm_2(&r) {
            return;
        }
        *u = trial;
        r = rt;
        j = jt;
    }
}

/// Semi-smooth Newton on the condensed contact problem. A step is accepted when it lowers
/// `‖R‖₂` (Armijo): the full step, else the middle of the next piece of the contact law along
/// it, else a backtracked one; when none does, the candidate with the least `‖R‖₂` is taken
/// anyway (watchdog).
/// `seed`, when given, is the status the first step is linearized in (the initial state), as
/// the first pass of an active-set iteration would. Returns whether `‖R‖∞ ≤ tol` was reached
/// and the number of iterations taken; when it was not, `u` is the best iterate seen.
#[allow(clippy::too_many_arguments)]
fn newton(
    sys: &Condensed,
    gaps: &[GapElement],
    u: &mut Vec<f64>,
    lambda: f64,
    offsets: &[(f64, f64)],
    held: &[Hold],
    seed: Option<&[Hold]>,
    max_iter: usize,
    tol: f64,
) -> (bool, usize) {
    let mut iters = 0;
    if let Some(seed) = seed {
        let (r, mut j, _) = sys.eval(gaps, u, lambda, offsets, seed, true);
        let mut step: Vec<f64> = r.iter().map(|x| -x).collect();
        if sys.blocks.solve(&mut j, &mut step).is_some() {
            for (x, s) in u.iter_mut().zip(&step) {
                *x += s;
            }
        }
        iters += 1;
    }
    let mut best: Option<(f64, Vec<f64>)> = None;
    while iters < max_iter {
        let (r, mut j, _) = sys.eval(gaps, u, lambda, offsets, held, true);
        if norm_inf(&r) <= tol {
            polish(sys, gaps, u, lambda, offsets, held, r, j);
            return (true, iters);
        }
        let phi = norm_2(&r);
        if best.as_ref().is_none_or(|b| phi < b.0) {
            best = Some((phi, u.clone()));
        }
        iters += 1;
        let mut step: Vec<f64> = r.iter().map(|x| -x).collect();
        if sys.blocks.solve(&mut j, &mut step).is_none() {
            // A status with a mechanism: step with the reference springs instead (J = I).
            step = r.iter().map(|x| -x).collect();
        }
        let at = |alpha: f64| -> (f64, Vec<f64>) {
            let trial: Vec<f64> = u.iter().zip(&step).map(|(x, s)| x + alpha * s).collect();
            let (rt, _, _) = sys.eval(gaps, &trial, lambda, offsets, held, false);
            (norm_2(&rt), trial)
        };
        let full = at(1.0);
        if full.0 <= (1.0 - 1e-4) * phi {
            *u = full.1;
            continue;
        }
        // The full step left the piece the Newton matrix belongs to (a gap opened or closed,
        // or a friction gap crossed its stick zone) and did not pay off. Try the middle of the
        // next piece along the step: there the next Newton matrix is the right one. A sliding
        // gap whose structure is soft along its slip otherwise jumps across a stick zone only
        // N/k wide, from one slip direction to the opposite one, and back.
        let mut candidates = Vec::new();
        let bp = breakpoints(sys, gaps, u, &step, lambda, offsets, held);
        if let Some(&first) = bp.first() {
            let next = bp.iter().copied().find(|&b| b > first * (1.0 + 1e-12)).unwrap_or(1.0);
            candidates.push(0.5 * (first + next));
        }
        candidates.extend((1..=12).map(|i| 0.5_f64.powi(i)));
        let mut least = full;
        let mut accepted = None;
        for alpha in candidates {
            let (p, trial) = at(alpha);
            if p <= (1.0 - 1e-4 * alpha) * phi {
                if !sys.compare_steps || p <= 0.9 * phi {
                    accepted = Some(trial);
                    break;
                }
                // A first breakpoint close to zero can satisfy Armijo while
                // barely reducing the residual. Keep looking for a better step.
                if p < least.0 {
                    least = (p, trial);
                }
                continue;
            }
            if p < least.0 {
                least = (p, trial);
            }
        }
        // Nothing reduces ‖R‖ enough: take the candidate that raises it least (a watchdog
        // step) rather than stall next to a kink of the residual. Not the full step: when the
        // structure is close to a mechanism in the current status (runs on sliding rests), the
        // Newton matrix is nearly singular and the full step can be metres long, after which
        // the iteration cycles between far-off statuses.
        *u = accepted.unwrap_or(least.1);
    }
    let (r, _, _) = sys.eval(gaps, u, lambda, offsets, held, false);
    if norm_inf(&r) <= tol {
        return (true, iters);
    }
    if let Some((phi, b)) = best {
        if phi < norm_2(&r) {
            *u = b;
        }
    }
    (false, iters)
}

/// New friction reference of each sliding gap after a converged step: the tangential
/// displacement less its elastic part, so the next step starts on the Coulomb limit.
fn slid_offsets(
    sys: &Condensed,
    gaps: &[GapElement],
    u: &[f64],
    lambda: f64,
    offsets: &[(f64, f64)],
    status: &[Status],
    held: &[Hold],
) -> Vec<(f64, f64)> {
    gaps.iter()
        .enumerate()
        .map(|(gi, g)| {
            let s = status[gi];
            let (first, second) = g.friction_axes();
            match (!matches!(held[gi], Hold::Frozen(_)) && s.closed && s.slip != (0.0, 0.0), first) {
                (true, Some(a)) => {
                    let du = sys.du(gi, u, lambda);
                    let normal = (g.stiffness * (-dot(g.normal(), du) - g.initial_gap)).max(0.0);
                    let e = normal / g.stiffness;
                    (
                        dot(a, du) - s.slip.0 * e,
                        second.map_or(offsets[gi].1, |b| dot(b, du) - s.slip.1 * e),
                    )
                }
                _ => offsets[gi],
            }
        })
        .collect()
}

/// Largest violation of the contact conditions by a gap of the final linear system, in kN:
/// normal (an open gap that penetrates, a closed one in tension) and tangential (the applied
/// friction minus the exact Coulomb force `−proj_{|f|≤μN}(μk·w)` at the final displacement,
/// which covers stick within `μN` and slip at `μN` opposite to the slip).
fn gap_violation(
    g: &GapElement,
    closed: bool,
    slip: (f64, f64),
    off: (f64, f64),
    du: [f64; 3],
    du_iter: [f64; 3],
    no_capacity: bool,
) -> (f64, f64) {
    let k = g.stiffness;
    let pen = -dot(g.normal(), du) - g.initial_gap;
    let normal_violation = if closed { (-k * pen).max(0.0) } else { (k * pen).max(0.0) };
    let (first, second) = g.friction_axes();
    let (true, Some(mu), Some(a)) = (closed, g.mu(), first) else {
        return (normal_violation, 0.0);
    };
    let b = second.unwrap_or([0.0; 3]);
    let w = (dot(a, du) - off.0, second.map_or(0.0, |b| dot(b, du) - off.1));
    // Applied tangential force (components along a, b), as the final model applies it.
    let applied = if no_capacity {
        (0.0, 0.0)
    } else if slip == (0.0, 0.0) {
        (-mu * k * w.0, -mu * k * w.1)
    } else {
        let n_used = (k * (-dot(g.normal(), du_iter) - g.initial_gap)).max(0.0);
        let mut f = (-slip.0 * mu * n_used, -slip.1 * mu * n_used);
        if second.is_some() {
            let wi = (dot(a, du_iter) - off.0).hypot(dot(b, du_iter) - off.1);
            let across = if wi > 0.0 { (mu * n_used / wi).min(mu * k) } else { mu * k };
            let pw = -slip.1 * w.0 + slip.0 * w.1;
            f.0 -= across * pw * -slip.1;
            f.1 -= across * pw * slip.0;
        }
        f
    };
    let limit = mu * (k * pen).max(0.0);
    let trial = (mu * k * w.0, mu * k * w.1);
    let tm = trial.0.hypot(trial.1);
    let exact = if tm > limit { (-trial.0 * limit / tm, -trial.1 * limit / tm) } else { (-trial.0, -trial.1) };
    (normal_violation, (applied.0 - exact.0).hypot(applied.1 - exact.1))
}

/// Newton iterations allowed from each of the other starts.
const SEARCH_ITER: usize = 30;
/// Work limit of the search for other equilibria, in Newton iterations times the cube of the
/// number of condensed translations (the cost of a dense factorization).
const SEARCH_WORK: f64 = 1e9;
/// Two equilibria are distinct when a support force differs by more than this, relative to
/// the larger of 1 kN and the force. Ten times the limit of the contact check.
const DISTINCT_FORCE: f64 = 1e-5;

/// A gap whose friction force follows from the solution, not from a held state.
fn solves_friction(g: &GapElement, hold: &Hold) -> bool {
    matches!(hold, Hold::Free | Hold::Normal(true))
        && g.mu().is_some_and(|mu| mu > 0.)
        && g.friction_axes().0.is_some()
}

/// One start of the search: a displacement and the contact state its first step is
/// linearized in. `None` uses the state that follows from the displacement.
struct Start {
    from: usize,
    state: Option<(usize, Option<(usize, Status)>)>,
}

impl Start {
    /// Only the initial tangent changes. Keep prescribed contacts in their given state.
    fn seed(&self, states: &[Vec<Status>; 2], held: &[Hold]) -> Option<Vec<Hold>> {
        let (base, change) = self.state?;
        let mut state = states[base].clone();
        if let Some((gi, status)) = change {
            state[gi] = status;
        }
        Some(state.into_iter().zip(held).map(|(s, h)| match *h {
            Hold::Frozen(_) => *h,
            Hold::Normal(closed) => Hold::Frozen(Status { closed, ..s }),
            Hold::Free => Hold::Frozen(s),
        }).collect())
    }
}

/// Starts for other equilibria, none of which depends on how the accepted one was reached:
/// each displacement in `points`, every support open, then every gap in turn moved to each
/// of its other states (open, stuck, sliding both ways along each friction axis) from the
/// accepted state (`states[0]`) and from every gap open (`states[1]`). Closed gaps go first,
/// since the work limit can cut the list short on large models.
fn other_starts(gaps: &[GapElement], held: &[Hold], points: usize, states: &[Vec<Status>; 2]) -> Vec<Start> {
    let mut starts: Vec<Start> = (1..points).map(|from| Start { from, state: None }).collect();
    starts.push(Start { from: 1, state: Some((1, None)) });
    let mut order: Vec<usize> = (0..gaps.len()).collect();
    order.sort_by_key(|&gi| !states[0][gi].closed);
    for gi in order {
        let closures: &[bool] = match held[gi] {
            Hold::Free => &[true, false],
            Hold::Normal(true) => &[true],
            _ => continue,
        };
        for &closed in closures {
            let mut slips = vec![(0., 0.)];
            if closed && solves_friction(&gaps[gi], &held[gi]) {
                slips.extend([(1., 0.), (-1., 0.)]);
                if gaps[gi].friction_axes().1.is_some() {
                    slips.extend([(0., 1.), (0., -1.)]);
                }
            }
            for slip in slips {
                let status = Status { closed, slip };
                for (base, state) in states.iter().enumerate() {
                    if state[gi] != status {
                        starts.push(Start { from: base, state: Some((base, Some((gi, status)))) });
                    }
                }
            }
        }
    }
    starts
}

/// Largest violation of the contact conditions by the final solution, over the gaps whose
/// status was solved for. Prescribed normal states do not exempt free friction.
#[derive(Debug, Clone, Default)]
pub struct ContactResidual {
    /// Largest normal violation (kN): force an open gap would carry at its penetration, or
    /// tension in a closed gap.
    pub normal_kn: f64,
    /// Largest `|applied friction − exact Coulomb force|` (kN) at the final displacement.
    pub friction_kn: f64,
    /// Gaps where either violation exceeds `min(tolerance · stiffness, 1e-6 · max(1 kN, N))`.
    pub violating_gaps: Vec<usize>,
}

/// Solve a piping model with one-way support gaps and Coulomb friction.
pub fn solve_contact_3d(input: &ContactInput3D) -> Result<ContactResult3D, String> {
    solve_with_holds(input, None, false, &|_| true, f64::INFINITY, Reference::Fresh)
}

/// [`solve_contact_3d`] with every gap's force error also bounded by `force_kn`. It can only
/// tighten the usual limits: a solution that cannot meet the bound is reported unconverged.
#[cfg(test)]
pub(crate) fn solve_contact_within(input: &ContactInput3D, force_kn: f64) -> Result<ContactResult3D, String> {
    solve_with_holds(input, None, false, &|_| true, force_kn, Reference::Fresh)
}

/// With an explicit previous step, numerical retries must not introduce a
/// second, artificial friction history by loading again from the origin.
pub(crate) fn solve_contact_step(
    input: &ContactInput3D,
    previous: Option<&HashMap<usize, [f64; 3]>>,
) -> Result<ContactResult3D, String> {
    solve_contact_step_where(input, previous, &|_| true)
}

/// For models with conditions of their own beyond contact: a second contact solution only
/// counts as an equilibrium when `admissible` accepts its results.
pub(crate) fn solve_contact_step_where(
    input: &ContactInput3D,
    previous: Option<&HashMap<usize, [f64; 3]>>,
    admissible: &dyn Fn(AnalysisResults3D) -> bool,
) -> Result<ContactResult3D, String> {
    // Stress and bilinear solves inherit only the normal contact pattern.
    solve_with_holds(input, previous, true, admissible, f64::INFINITY, Reference::Fresh)
}

// Only the uncorrected linear reference may cross from the held to the
// installed solve. The dense matrix moves once, never into a persistent cache.
struct FastReference {
    u0: Vec<f64>,
    c: Vec<f64>,
}

enum Reference<'a> {
    Fresh,
    Keep(&'a mut Option<FastReference>),
    FromHeld(FastReference),
}

/// Two independent equilibria for the same sustained loads and gaps. Own the
/// input here so the caller cannot change anything affecting condensation
/// between solves. No bilinear backbone, previous step or probe reuse.
pub(crate) fn solve_sustained_pair(
    mut input: ContactInput3D,
    seated: ContactState,
) -> Result<(ContactResult3D, ContactResult3D), String> {
    let mut reference = None;
    let held = solve_with_holds(&input, None, true, &|_| true, f64::INFINITY, Reference::Keep(&mut reference))?;
    input.initial_state = Some(seated);
    input.freeze_state = false;
    input.settle_gaps.clear();
    let plan = reference.map_or(Reference::Fresh, Reference::FromHeld);
    let installed = solve_with_holds(&input, None, true, &|_| true, f64::INFINITY, plan)?;
    Ok((held, installed))
}

fn solve_with_holds(
    input: &ContactInput3D,
    previous: Option<&HashMap<usize, [f64; 3]>>,
    settle_held_friction: bool,
    admissible: &dyn Fn(AnalysisResults3D) -> bool,
    force_kn: f64,
    reference: Reference<'_>,
) -> Result<ContactResult3D, String> {
    let gaps = &input.gap_elements;
    if gaps.is_empty() {
        let results = solve_3d(&input.solver)?;
        return Ok(ContactResult3D {
            results,
            iterations: 1,
            converged: true,
            gap_status: Vec::new(),
            diagnostics: Vec::new(),
            state: ContactState::default(),
            certificate: None,
            residual: ContactResidual::default(),
            ambiguity: None,
        });
    }
    let prep = prepare(input)?;
    let max_iter = input.max_iter.unwrap_or(30);
    let tol = input.tolerance.unwrap_or(1e-9);
    let frozen_mode = input.freeze_state;
    let held_flag: Vec<bool> = gaps
        .iter()
        .map(|g| frozen_mode && !input.settle_gaps.contains(&g.id))
        .collect();
    let ng = gaps.len();

    let mut st = GapIter {
        closed: vec![false; ng],
        slip: vec![0.0; ng],
        slip_2: vec![0.0; ng],
        offset: vec![0.0; ng],
        offset_2: vec![0.0; ng],
    };
    let index: HashMap<usize, usize> = gaps.iter().enumerate().map(|(i, g)| (g.id, i)).collect();
    if let Some(state) = &input.initial_state {
        for g in &state.gaps {
            let gi = *index
                .get(&g.id)
                .ok_or_else(|| format!("Support contact: initial state names gap {}, which is not in this model.", g.id))?;
            let two = gaps[gi].friction_axes().1.is_some();
            let m = g.slip.hypot(g.slip_2);
            let valid = if two {
                m == 0.0 || (m - 1.0).abs() < 1e-6
            } else {
                g.slip_2 == 0.0 && (g.slip == 0.0 || g.slip == 1.0 || g.slip == -1.0)
            };
            if !valid {
                return Err(format!(
                    "Support contact: gap {} has slip ({}, {}) in the initial state (expected stuck, or a unit slip direction).",
                    g.id, g.slip, g.slip_2
                ));
            }
            st.closed[gi] = g.closed;
            st.slip[gi] = g.slip;
            st.slip_2[gi] = g.slip_2;
            st.offset[gi] = g.slip_offset;
            st.offset_2[gi] = g.slip_offset_2;
        }
    } else if frozen_mode {
        return Err("Support contact: freezeState needs an initialState to hold.".into());
    }

    // Translations of every pipe node after the last solve.
    let rel = |gi: usize, v: [f64; 3], u: &HashMap<usize, [f64; 3]>| -> f64 {
        let g = &gaps[gi];
        let uj = u.get(&g.node_j).copied().unwrap_or([0.0; 3]);
        let ui = prep.ground_disp[&g.node_i];
        dot(v, [uj[0] - ui[0], uj[1] - ui[1], uj[2] - ui[2]])
    };
    let normal_force = |gi: usize, u: &HashMap<usize, [f64; 3]>| -> f64 {
        let g = &gaps[gi];
        (g.stiffness * (-rel(gi, g.normal(), u) - g.initial_gap)).max(0.0)
    };
    let du_of = |gi: usize, u: &HashMap<usize, [f64; 3]>| -> [f64; 3] {
        let g = &gaps[gi];
        let uj = u.get(&g.node_j).copied().unwrap_or([0.0; 3]);
        let ui = prep.ground_disp[&g.node_i];
        [uj[0] - ui[0], uj[1] - ui[1], uj[2] - ui[2]]
    };

    let build = |st: &GapIter, u: &HashMap<usize, [f64; 3]>, no_capacity: &[bool]| {
        let mut springs = Vec::new();
        let mut slides = Vec::new();
        for (gi, g) in gaps.iter().enumerate() {
            if !st.closed[gi] {
                continue;
            }
            springs.push(Spring {
                gap_index: gi,
                pipe: g.node_j,
                v: g.normal(),
                k: g.stiffness,
                offset: -g.initial_gap,
            });
            if no_capacity[gi] {
                continue;
            }
            let (first, second) = g.friction_axes();
            let (Some(mu), Some(a)) = (g.mu(), first) else { continue };
            let stuck = st.slip[gi] == 0.0 && st.slip_2[gi] == 0.0;
            if let (false, Some(b)) = (stuck, second) {
                let normal = normal_force(gi, u);
                let (s1, s2) = (st.slip[gi], st.slip_2[gi]);
                let trial = (rel(gi, a, u) - st.offset[gi]).hypot(rel(gi, b, u) - st.offset_2[gi]);
                let across = if trial > 0.0 {
                    (mu * normal / trial).min(mu * g.stiffness)
                } else {
                    mu * g.stiffness
                };
                let f = [0, 1, 2].map(|k| -(s1 * a[k] + s2 * b[k]) * mu * normal);
                slides.push(SlideLoad { gap_index: gi, pipe: g.node_j, f });
                let p = [0, 1, 2].map(|k| -s2 * a[k] + s1 * b[k]);
                if across > 0.0 {
                    springs.push(Spring {
                        gap_index: gi,
                        pipe: g.node_j,
                        v: p,
                        k: across,
                        offset: -s2 * st.offset[gi] + s1 * st.offset_2[gi],
                    });
                }
                continue;
            }
            for (d, slip, offset) in [(Some(a), st.slip[gi], st.offset[gi]), (second, st.slip_2[gi], st.offset_2[gi])] {
                let Some(d) = d else { continue };
                if stuck {
                    springs.push(Spring { gap_index: gi, pipe: g.node_j, v: d, k: mu * g.stiffness, offset });
                } else {
                    let n = normal_force(gi, u);
                    slides.push(SlideLoad { gap_index: gi, pipe: g.node_j, f: d.map(|c| -slip * mu * n * c) });
                }
            }
        }
        (springs, slides)
    };

    let read_u = |res: &AnalysisResults3D| -> HashMap<usize, [f64; 3]> {
        res.displacements
            .iter()
            .filter(|d| prep.pipe_pos.contains_key(&d.node_id))
            .map(|d| (d.node_id, [d.ux, d.uy, d.uz]))
            .collect()
    };

    // Condense the model, with every gap's reference springs, onto the gap pipe nodes.
    let mut nodes: Vec<usize> = gaps.iter().map(|g| g.node_j).collect();
    nodes.sort_unstable();
    nodes.dedup();
    let node_index: HashMap<usize, usize> = nodes.iter().enumerate().map(|(i, &p)| (p, i)).collect();
    let mut ref_springs = Vec::new();
    let mut kref = Vec::with_capacity(ng);
    for (gi, g) in gaps.iter().enumerate() {
        let mut kg = [[0.0; 3]; 3];
        let n = g.normal();
        add_outer(&mut kg, n, n, g.stiffness);
        ref_springs.push(Spring { gap_index: gi, pipe: g.node_j, v: n, k: g.stiffness, offset: 0.0 });
        if let (Some(mu), (Some(a), second)) = (g.mu(), g.friction_axes()) {
            for d in std::iter::once(a).chain(second) {
                add_outer(&mut kg, d, d, mu * g.stiffness);
                ref_springs.push(Spring { gap_index: gi, pipe: g.node_j, v: d, k: mu * g.stiffness, offset: 0.0 });
            }
        }
        kref.push(kg);
    }
    let (cached, keep) = match reference {
        Reference::Fresh => (None, None),
        Reference::Keep(slot) => (None, Some(slot)),
        Reference::FromHeld(r) => {
            #[cfg(test)]
            tests::REUSED_REFERENCES.set(tests::REUSED_REFERENCES.get() + 1);
            (Some((r.u0, r.c)), None)
        }
    };
    let fast = cached.or_else(|| {
        FastBase::build(&prep, gaps).and_then(|mut f| f.condense(&prep, gaps, &ref_springs, &nodes))
    });
    let keep = keep.filter(|_| fast.is_some());
    let (u0, c) = match fast {
        Some(x) => x,
        None => {
            // Models the fast path does not reproduce: one full solve per pipe translation.
            const PROBE_KN: f64 = 1e3;
            let flat = |m: &HashMap<usize, [f64; 3]>| -> Vec<f64> {
                nodes.iter().flat_map(|p| m.get(p).copied().unwrap_or([0.0; 3])).collect()
            };
            let probes = ProbeSolves::new(&prep, gaps, &ref_springs);
            let u0 = flat(&read_u(&probes.solve(&[])?));
            let n = u0.len();
            let mut c = vec![0.0; n * n];
            for col in 0..n {
                let mut f = [0.0; 3];
                f[col % 3] = PROBE_KN;
                let probe = [SlideLoad { gap_index: 0, pipe: nodes[col / 3], f }];
                let up = flat(&read_u(&probes.solve(&probe)?));
                for row in 0..n {
                    c[row * n + col] = (up[row] - u0[row]) / PROBE_KN;
                }
            }
            (u0, c)
        }
    };
    let mut sys = Condensed {
        compare_steps: false,
        blocks: blocks::Blocks::from_compliance(&c, u0.len()),
        n: u0.len(),
        u0,
        c,
        node: gaps.iter().map(|g| node_index[&g.node_j]).collect(),
        ground: gaps.iter().map(|g| prep.ground_disp[&g.node_i]).collect(),
        kref,
    };

    #[cfg(test)]
    for x in &mut sys.u0 {
        *x += tests::U0_DEFECT.get();
    }

    let initial: Vec<Hold> = (0..ng)
        .map(|gi| Hold::Frozen(Status { closed: st.closed[gi], slip: (st.slip[gi], st.slip_2[gi]) }))
        .collect();
    let held: Vec<Hold> = (0..ng)
        .map(|gi| {
            if !held_flag[gi] {
                Hold::Free
            } else if settle_held_friction
                && gaps[gi].mu().is_some_and(|mu| mu > 0.)
                && gaps[gi].friction_axes().0.is_some()
            {
                Hold::Normal(st.closed[gi])
            } else {
                initial[gi]
            }
        })
        .collect();
    let offsets0: Vec<(f64, f64)> = (0..ng).map(|gi| (st.offset[gi], st.offset_2[gi])).collect();
    // A tiny displacement error can imply substantial slip-force error on stiff
    // gaps. Resolve the condensed equations to at most 1e-12 m before replay.
    let newton_tol = (0.01 * tol).min(1e-12);

    // Direct solve: the whole load at once, friction measured from the initial reference.
    let mut u = sys.u0.clone();
    let isolated = if previous.is_none() && max_iter > 1 {
        sys.independent_start(gaps, &offsets0, &held, &initial, max_iter, newton_tol)
    } else {
        None
    };
    let (mut solved, mut iterations) = if let Some((start, it)) = isolated {
        u = start;
        (true, it)
    } else {
        newton(&sys, gaps, &mut u, 1.0, &offsets0, &held, Some(&initial), max_iter, newton_tol)
    };
    let mut offsets = offsets0.clone();
    let mut steps_used = 1;
    if let Some(previous) = previous.filter(|_| !solved) {
        // Start at the previous equilibrium and remove its residual against
        // the new loads in stages. Only the last stage is a physical solve.
        // Keep the slider offsets, ground motion and trial stop state fixed.
        let start: Vec<_> = nodes.iter().flat_map(|id| previous.get(id).copied().unwrap_or_default()).collect();
        let (residual, _, _) = sys.eval(gaps, &start, 1., &offsets0, &held, false);
        let target = sys.u0.clone();
        for count in [1usize, 4, 16, 64] {
            let mut candidate = start.clone();
            for k in 1..=count {
                let scale = 1. - k as f64 / count as f64;
                for ((load, end), r) in sys.u0.iter_mut().zip(&target).zip(&residual) {
                    *load = end + scale * r;
                }
                let (ok, it) = newton(&sys, gaps, &mut candidate, 1., &offsets0, &held, None, max_iter, newton_tol);
                iterations += it;
                if !ok { break; }
                if k == count {
                    solved = true;
                    u = candidate;
                    break;
                }
            }
            if solved { break; }
        }
        sys.u0 = target;
    }
    // A stuck seed can cycle between opposite slip directions. Restart from
    // zero friction at the target load, first trying the full coefficient,
    // then continuing in smaller increments. These trials never advance the
    // physical slider origins or relax any prescribed friction forces.
    let frictional = gaps.iter().zip(&held).any(|(g, h)| solves_friction(g, h));
    let frictionless = || {
        let mut trial = gaps.to_vec();
        for (g, hold) in trial.iter_mut().zip(&held) {
            if solves_friction(g, hold) {
                g.friction = None;
                g.friction_coefficient = None;
            }
        }
        trial
    };
    let mut friction_retry = false;
    if !solved && frictional {
        let mut trial = frictionless();
        let mut start = sys.u0.clone();
        let (ok, it) = newton(&sys, &trial, &mut start, 1., &offsets0, &held, Some(&initial), max_iter, newton_tol);
        iterations += it;
        if ok {
            'retry: for count in [1, 4, 16] {
                let mut candidate = start.clone();
                for k in 1..=count {
                    let current = if k == count {
                        gaps
                    } else {
                        for ((g, base), hold) in trial.iter_mut().zip(gaps).zip(&held) {
                            if solves_friction(base, hold) {
                                g.friction = base.mu().map(|mu| mu * (k as f64 / count as f64));
                            }
                        }
                        &trial
                    };
                    let (ok, it) = newton(&sys, current, &mut candidate, 1., &offsets0, &held, None, max_iter, newton_tol);
                    iterations += it;
                    if !ok {
                        continue 'retry;
                    }
                }
                u = candidate;
                solved = true;
                friction_retry = true;
                break;
            }
        }
    }
    // In a history the previous slider origins are prescribed. If the residual and
    // friction ramps stalled, try other contact tangents at the same physical step.
    // A recovered iterate still needs the full replay and the separate ambiguity search.
    let mut tangent_retry = false;
    if !solved && frictional && previous.is_some() && max_iter > 1 {
        let states = [
            sys.eval(gaps, &u, 1., &offsets0, &held, false).2,
            vec![Status { closed: false, slip: (0., 0.) }; ng],
        ];
        let mut budget = (SEARCH_WORK / (sys.n as f64).powi(3)) as usize;
        for start in other_starts(gaps, &held, 2, &states) {
            if budget == 0 { break; }
            let mut candidate = if start.from == 0 { u.clone() } else { sys.u0.clone() };
            let limit = max_iter.min(SEARCH_ITER).min(budget);
            let seed = start.seed(&states, &held);
            let (ok, it) = newton(&sys, gaps, &mut candidate, 1., &offsets0, &held, seed.as_deref(), limit, newton_tol);
            budget = budget.saturating_sub(it);
            iterations += it;
            if ok {
                u = candidate;
                solved = true;
                tangent_retry = true;
                break;
            }
        }
    }
    // Fallback: apply the loads in increments, carrying the friction history from step to
    // step (a proportional load path). Each step starts close to its solution.
    for steps in [4usize, 16] {
        if solved || previous.is_some() {
            break;
        }
        let mut uk = vec![0.0; sys.n];
        let mut off = offsets0.clone();
        let mut ok = true;
        for step in 1..=steps {
            let lambda = step as f64 / steps as f64;
            off = if step == 1 {
                offsets0.clone()
            } else {
                let prev = (step - 1) as f64 / steps as f64;
                let (_, _, status) = sys.eval(gaps, &uk, prev, &off, &held, false);
                slid_offsets(&sys, gaps, &uk, prev, &off, &status, &held)
            };
            let seed = (step == 1).then_some(initial.as_slice());
            let (conv, it) = newton(&sys, gaps, &mut uk, lambda, &off, &held, seed, max_iter, newton_tol);
            iterations += it;
            if !conv {
                ok = false;
                break;
            }
        }
        if ok {
            solved = true;
            u = uk;
            offsets = off;
            steps_used = steps;
        }
    }

    // The status the final linear system is built in.
    let original = sys;
    let sys = &original;
    let classify = |u: &[f64]| -> GapIter {
        let (_, _, status) = sys.eval(gaps, u, 1.0, &offsets, &held, false);
        let mut st = GapIter {
            closed: status.iter().map(|s| s.closed).collect(),
            slip: vec![0.; ng],
            slip_2: vec![0.; ng],
            offset: offsets.iter().map(|o| o.0).collect(),
            offset_2: offsets.iter().map(|o| o.1).collect(),
        };
        for (gi, s) in status.iter().enumerate() {
            // At the stick/slide boundary both laws give the same force. Subtracting a
            // large slip origin can lose the last bits of the small elastic travel.
            // Prefer the sticking tangent in that roundoff band for the linear replay.
            // The independent force check below still uses the exact Coulomb projection.
            let mut slip = s.slip;
            if slip != (0., 0.) && !matches!(held[gi], Hold::Frozen(_)) {
                let g = &gaps[gi];
                let du = sys.du(gi, u, 1.);
                let pen = -dot(g.normal(), du) - g.initial_gap;
                if let (Some(a), b) = g.friction_axes() {
                    let (x, y) = offsets[gi];
                    let travel = (dot(a, du) - x).hypot(b.map_or(0., |b| dot(b, du) - y));
                    let roundoff = 16. * f64::EPSILON * (norm_inf(&du) + g.initial_gap + x.abs() + y.abs());
                    if pen > 0. && (travel - pen).abs() <= roundoff.min(1e-9 * pen) {
                        slip = (0., 0.);
                    }
                }
            }
            st.slip[gi] = slip.0;
            st.slip_2[gi] = slip.1;
        }
        st
    };
    let pipe_motion = |u: &[f64]| -> HashMap<usize, [f64; 3]> {
        nodes.iter().enumerate().map(|(i, &p)| (p, [u[3 * i], u[3 * i + 1], u[3 * i + 2]])).collect()
    };
    let without_capacity = |st: &GapIter, u: &HashMap<usize, [f64; 3]>| -> Vec<bool> {
        (0..ng)
            .map(|gi| settle_held_friction && held_flag[gi] && st.closed[gi] && normal_force(gi, u) == 0.)
            .collect()
    };
    // Independent check of the final solution: every solved-for gap must satisfy the contact
    // conditions at the displacements of the final linear system, not just at the iterate.
    let check = |st: &GapIter,
                 u: &HashMap<usize, [f64; 3]>,
                 u_iter: &HashMap<usize, [f64; 3]>,
                 no_capacity: &[bool]| {
        let mut residual = ContactResidual::default();
        let mut unsettled = vec![false; ng];
        for (gi, g) in gaps.iter().enumerate() {
            if matches!(held[gi], Hold::Frozen(_) | Hold::Normal(false)) {
                continue;
            }
            let (normal_v, friction_v) = gap_violation(
                g,
                st.closed[gi],
                (st.slip[gi], st.slip_2[gi]),
                (st.offset[gi], st.offset_2[gi]),
                du_of(gi, u),
                du_of(gi, u_iter),
                no_capacity[gi],
            );
            // A held bearing may pull by design, but its friction must still satisfy μ max(N, 0).
            let normal_v = if held_flag[gi] { 0.0 } else { normal_v };
            residual.normal_kn = residual.normal_kn.max(normal_v);
            residual.friction_kn = residual.friction_kn.max(friction_v);
            // A displacement tolerance alone can allow kN of spurious friction on
            // a stiff guide. Also bound the error relative to the contact reaction,
            // with a 1e-6 kN absolute tolerance close to lift-off.
            let limit = (tol * g.stiffness).min(1e-6 * normal_force(gi, u).max(1.)).min(force_kn);
            if !(normal_v <= limit && friction_v <= limit) {
                unsettled[gi] = true;
                residual.violating_gaps.push(g.id);
            }
        }
        (residual, unsettled)
    };
    let mut u_accepted = u;
    let mut u_iter = pipe_motion(&u_accepted);
    // Keep the exact branch used for the independent residual, reported forces
    // and certificate together, even if the full solve changes the tangent.
    struct Replay {
        st: GapIter,
        no_capacity: Vec<bool>,
        springs: Vec<Spring>,
        slides: Vec<SlideLoad>,
        model: SolverInput3D,
        spring_nodes: Vec<usize>,
        raw: AnalysisResults3D,
        linear_cert: Option<Certificate>,
        u: HashMap<usize, [f64; 3]>,
        residual: ContactResidual,
        unsettled: Vec<bool>,
    }
    let relative_retry = std::cell::Cell::new(false);
    let replay = |st: GapIter, u_iter: &HashMap<usize, [f64; 3]>| -> Result<Replay, String> {
        let no_capacity = without_capacity(&st, u_iter);
        let (springs, slides) = build(&st, u_iter, &no_capacity);
        let (model, spring_nodes) = state_model(&prep, gaps, &springs, &slides);
        let linear = || solve_3d(&model).or_else(|e| {
            let result = crate::relative_tee::retry(&model, e)?;
            relative_retry.set(true);
            Ok::<_, String>(result)
        });
        let (raw, linear_cert) = if input.certify {
            match certify_linear_3d(&model) {
                Ok((raw, cert)) => (raw, Some(cert)),
                Err(e) => (linear()?, Some(Certificate::Uncertified { reason: e })),
            }
        } else {
            (linear()?, None)
        };
        let u = read_u(&raw);
        let (residual, unsettled) = check(&st, &u, u_iter, &no_capacity);
        Ok(Replay { st, no_capacity, springs, slides, model, spring_nodes, raw, linear_cert, u, residual, unsettled })
    };
    let mut result = replay(classify(&u_accepted), &u_iter)?;
    let mut stick_retry = false;
    if solved && previous.is_some() && frictional && !result.residual.violating_gaps.is_empty() {
        // At a reversal the condensed and full solutions can straddle the slip
        // limit. Only retry a sliding contact whose full motion predicts stick.
        // Keep all origins and loads fixed and recheck every contact as usual.
        let mut retry = classify(&u_accepted);
        let mut changed = false;
        for (gi, g) in gaps.iter().enumerate() {
            if result.unsettled[gi] && solves_friction(g, &held[gi]) && retry.closed[gi]
                && (retry.slip[gi], retry.slip_2[gi]) != (0., 0.)
            {
                let exact = gap_force(g, du_of(gi, &result.u), offsets[gi], held[gi]).2;
                if exact.closed && exact.slip == (0., 0.) {
                    retry.slip[gi] = 0.;
                    retry.slip_2[gi] = 0.;
                    changed = true;
                }
            }
        }
        if changed {
            iterations += 1;
            if let Ok(candidate) = replay(retry, &u_iter) {
                if candidate.residual.violating_gaps.is_empty() {
                    result = candidate;
                    stick_retry = true;
                }
            }
        }
    }
    // The iterate solves the condensed equations, but the full solve can differ from it by
    // rounding that a stiff support turns into a friction error. Move the condensed equations
    // by that difference and solve them again. The loads, slip origins, held states and limits
    // stay the same, and a corrected state counts only if the full check accepts it.
    let mut corrected: Option<Condensed> = None;
    let mut corrections = 0;
    if solved && frictional && !result.residual.violating_gaps.is_empty() {
        let mut trial_sys = sys.clone();
        let mut trial_u = u_accepted.clone();
        let mut defect = None;
        let drift = tol.max(CORRECTION_DRIFT * norm_inf(&u_accepted));
        for count in 1..=MAX_CORRECTIONS {
            let last: &Replay = defect.as_ref().unwrap_or(&result);
            let e: Vec<f64> = nodes
                .iter()
                .zip(trial_u.chunks_exact(3))
                .flat_map(|(id, x)| [0, 1, 2].map(|k| last.u[id][k] - x[k]))
                .collect();
            let shift = condensed_defect(&trial_sys, &last.springs, &e);
            // The equations themselves must agree within the solve tolerance. A soft direction
            // can amplify that small defect in the motion, so the motion has its own bound.
            if !(norm_inf(&shift) <= tol && norm_inf(&e) <= drift) {
                break;
            }
            for (x, d) in trial_sys.u0.iter_mut().zip(&shift) {
                *x += d;
            }
            let (ok, it) = newton(&trial_sys, gaps, &mut trial_u, 1., &offsets, &held, None, max_iter, newton_tol);
            iterations += it.max(1);
            // Stay at the equilibrium the iteration found.
            if !ok || trial_u.iter().zip(&u_accepted).any(|(a, b)| (a - b).abs() > drift) {
                break;
            }
            let motion = pipe_motion(&trial_u);
            let Ok(candidate) = replay(classify(&trial_u), &motion) else { break };
            if candidate.residual.violating_gaps.is_empty() {
                // The iterate, its replay and the equations go together from here on.
                result = candidate;
                u_accepted = trial_u;
                u_iter = motion;
                corrected = Some(trial_sys);
                corrections = count;
                break;
            }
            defect = Some(candidate);
        }
    }
    let sys = corrected.as_ref().unwrap_or(sys);
    let Replay { st, no_capacity, springs, slides, model, spring_nodes, raw, linear_cert, u, residual, unsettled } = result;
    // Converged means the final solution satisfies the contact conditions. The linear solve
    // guarantees equilibrium, so a state that passes this check is a solution even when the
    // Newton iteration stopped short of its own tolerance.
    let settled = residual.violating_gaps.is_empty();

    // Without friction to solve, the contact problem of a stable structure is convex and has
    // one solution. With it, look for a second one of exactly the same problem: same loads,
    // support movements, friction origins and held states.
    let node_forces = |u: &[f64]| -> Vec<[f64; 3]> {
        let mut out = vec![[0.; 3]; nodes.len()];
        for (gi, g) in gaps.iter().enumerate() {
            add_scaled(&mut out[sys.node[gi]], gap_force(g, sys.du(gi, u, 1.), offsets[gi], held[gi]).0, 1.);
        }
        out
    };
    // Estimated error of the support forces of an iterate: its Newton correction, times the
    // stiffest gap. Infinite where the tangent is singular, which demonstrates nothing.
    let stiffest = gaps.iter().map(|g| g.stiffness * (1. + g.mu().unwrap_or(0.))).fold(0., f64::max);
    let force_error = |u: &[f64]| -> f64 {
        let (mut r, mut j, _) = sys.eval(gaps, u, 1., &offsets, &held, true);
        sys.blocks.solve(&mut j, &mut r).map_or(f64::INFINITY, |()| stiffest * norm_inf(&r))
    };
    let widest = |a: &[[f64; 3]], b: &[[f64; 3]]| -> (usize, f64, f64) {
        let mut out = (0, 0., 1.);
        for (i, (x, y)) in a.iter().zip(b).enumerate() {
            let d = norm_2(&[x[0] - y[0], x[1] - y[1], x[2] - y[2]]);
            if d > out.1 {
                out = (i, d, norm_2(x).max(norm_2(y)).max(1.));
            }
        }
        out
    };
    let distinct = |a: &[[f64; 3]], b: &[[f64; 3]], error: f64| {
        let (_, d, scale) = widest(a, b);
        d > (DISTINCT_FORCE * scale).max(1e3 * error)
    };
    let mut ambiguity = None;
    let mut ruled_out: Vec<Vec<[f64; 3]>> = Vec::new();
    let mut searched = true;
    let mut unverified = false;
    if settled && frictional {
        let forces = node_forces(&u_accepted);
        let error = force_error(&u_accepted);
        searched = error.is_finite();
        let open = Status { closed: false, slip: (0., 0.) };
        let accepted = sys.eval(gaps, &u_accepted, 1., &offsets, &held, false).2;
        let states = [accepted, vec![open; ng]];
        // The accepted motion, the one on reference springs, the last equilibrium (or the
        // installed position) and the equilibrium without friction.
        let mut points = vec![
            u_accepted.clone(),
            sys.u0.clone(),
            nodes.iter().flat_map(|id| previous.and_then(|p| p.get(id)).copied().unwrap_or_default()).collect(),
        ];
        let mut budget = (SEARCH_WORK / (sys.n as f64).powi(3)) as usize;
        let mut u = sys.u0.clone();
        let limit = SEARCH_ITER.min(budget);
        let (ok, it) = newton(sys, &frictionless(), &mut u, 1., &offsets, &held, Some(&initial), limit, newton_tol);
        budget -= it.min(budget);
        if ok {
            points.push(u);
        }
        for start in other_starts(gaps, &held, points.len(), &states) {
            if budget == 0 || !searched {
                searched = false;
                break;
            }
            let seed = start.seed(&states, &held);
            let mut u = points[start.from].clone();
            let limit = SEARCH_ITER.min(budget);
            let (ok, it) = newton(sys, gaps, &mut u, 1., &offsets, &held, seed.as_deref(), limit, newton_tol);
            budget -= it.min(budget);
            if !ok {
                continue;
            }
            let candidate = node_forces(&u);
            if !distinct(&forces, &candidate, 0.)
                || !distinct(&forces, &candidate, error + force_error(&u))
                || ruled_out.iter().any(|known| !distinct(known, &candidate, 0.))
            {
                continue;
            }
            // Hold it to the standard of the accepted solution: the full linear solve in its
            // own contact state, then the independent check. It must stay distinct there too.
            let st = classify(&u);
            let iterate = pipe_motion(&u);
            let no_capacity = without_capacity(&st, &iterate);
            let (springs, slides) = build(&st, &iterate, &no_capacity);
            let Ok((raw, spring_nodes)) = solve_state(&prep, gaps, &springs, &slides) else { continue };
            let replayed = read_u(&raw);
            let motion: Vec<f64> = nodes.iter().flat_map(|id| replayed[id]).collect();
            let other = node_forces(&motion);
            if !distinct(&forces, &other, error) {
                continue;
            }
            if !check(&st, &replayed, &iterate, &no_capacity).0.violating_gaps.is_empty() {
                // Where the accepted state needed a correction, rounding may also be what
                // refuses this one. Do not report the search as complete.
                unverified |= corrections > 0;
                continue;
            }
            if !admissible(map_results(&prep, gaps, raw, &springs, &spring_nodes, &slides)) {
                ruled_out.push(candidate);
                continue;
            }
            let (i, _, _) = widest(&forces, &other);
            ambiguity = Some(ContactAmbiguity {
                node_id: nodes[i],
                force_kn: forces[i],
                other_force_kn: other[i],
            });
            break;
        }
    }
    // Neither equilibrium is the answer to a problem that has both.
    let converged = settled && ambiguity.is_none();

    let certificate = linear_cert.map(|linear| {
        let Some(b) = linear.abs_bound() else {
            return ContactCertificate {
                linear,
                force_bounds: Vec::new(),
                state_confirmed: false,
                unconfirmed_gaps: gaps.iter().map(|g| g.id).collect(),
                min_margin: f64::NEG_INFINITY,
                sliding_residual: f64::INFINITY,
                held_gaps: held_flag.iter().filter(|h| **h).count(),
            };
        };
        let mut unconfirmed = Vec::new();
        let mut min_margin = f64::INFINITY;
        let mut sliding_residual = 0.0_f64;
        for (gi, g) in gaps.iter().enumerate() {
            // The public fully frozen solve still exempts prescribed gaps.
            if held_flag[gi] && (!settle_held_friction || !st.closed[gi]) {
                continue;
            }
            let k = g.stiffness;
            let penetration = -rel(gi, g.normal(), &u) - g.initial_gap;
            let compressive = st.closed[gi] && !no_capacity[gi];
            let mut margin = if compressive { penetration - b } else { -penetration - b };
            let (first, second) = g.friction_axes();
            if let (true, Some(mu), Some(a)) = (compressive, g.mu().filter(|m| *m > 0.), first) {
                let n = (k * penetration).max(0.);
                let stuck = st.slip[gi] == 0.0 && st.slip_2[gi] == 0.0;
                let dirs = if second.is_some() { 2.0_f64 } else { 1.0 };
                if stuck {
                    let t1 = mu * k * (rel(gi, a, &u) - st.offset[gi]);
                    let t2 = second.map_or(0.0, |d| mu * k * (rel(gi, d, &u) - st.offset_2[gi]));
                    let f_margin = mu * (n - k * b) - (t1.hypot(t2) + mu * k * b * dirs.sqrt());
                    margin = margin.min(f_margin);
                } else {
                    // The sliding load used the normal force of the last iterate.
                    let n_used = normal_force(gi, &u_iter);
                    // Keep k*b explicit in compression, even when adding b
                    // to penetration would round back to the same number.
                    let error = if penetration >= 0. {
                        (n_used - n).abs() + k * b
                    } else {
                        let high = k * (penetration + b).max(0.);
                        n_used.max((high - n_used).abs())
                    };
                    sliding_residual = sliding_residual.max(mu * error);
                }
            }
            min_margin = min_margin.min(margin);
            if margin.is_nan() || margin <= 0.0 {
                unconfirmed.push(g.id);
            }
        }
        let force_bounds = force_bounds_3d(&model, b)
            .into_iter()
            .filter(|f| f.element_id < prep.next_connector)
            .collect();
        ContactCertificate {
            linear,
            force_bounds,
            state_confirmed: unconfirmed.is_empty(),
            unconfirmed_gaps: unconfirmed,
            min_margin,
            sliding_residual,
            held_gaps: held_flag.iter().filter(|h| **h).count(),
        }
    });

    let mut diagnostics = Vec::new();
    if relative_retry.get() {
        diagnostics.push(crate::relative_tee::NOTE.into());
    }
    if let Some(found) = &ambiguity {
        diagnostics.push(found.message());
    } else if tangent_retry {
        diagnostics.push("Contact converged after retrying other contact states at the same load and slip history. Check sensitivity to the load path. Convergence does not establish uniqueness.".into());
    } else if friction_retry {
        diagnostics.push("Contact solved at full friction after restarting from a frictionless estimate. Check sensitivity to the load path. Convergence does not establish uniqueness.".into());
    }
    if stick_retry {
        diagnostics.push("Contact rechecked with sticking at a friction boundary. The full solution satisfies the contact and friction checks.".into());
    }
    if corrections > 0 {
        diagnostics.push(format!(
            "Contact rechecked after {corrections} displacement correction(s) between the condensed and full solutions. The full solution satisfies the contact and friction checks at their usual limits."
        ));
    }
    if ambiguity.is_none() && !ruled_out.is_empty() {
        diagnostics.push("A second contact state was found that does not agree with the bilinear stops in their present state. Other stop states were not searched for it. This does not establish a unique equilibrium.".into());
    }
    if !searched || unverified {
        diagnostics.push("The check for other support equilibria was cut short. Compare results with other friction coefficients before using support loads.".into());
    }
    if steps_used > 1 {
        diagnostics.push(format!(
            "Contact solved in {steps_used} load increments (the direct solve did not converge); friction follows a proportional load path."
        ));
    }
    if !solved && !settled {
        diagnostics.push(format!(
            "Contact not converged: the contact solve did not reach tolerance {tol:.1e} m in {iterations} iterations."
        ));
    }
    if !residual.violating_gaps.is_empty() {
        diagnostics.push(format!(
            "Contact not converged: gap(s) {:?} violate the contact conditions on the final solution (normal {:.2e} kN, friction {:.2e} kN).",
            residual.violating_gaps, residual.normal_kn, residual.friction_kn
        ));
    }
    if diagnostics.is_empty() {
        diagnostics.push("No contact oscillations detected.".into());
    }
    if frozen_mode {
        for (gi, g) in gaps.iter().enumerate() {
            if !held_flag[gi] {
                continue;
            }
            let would_close = rel(gi, g.normal(), &u) < -g.initial_gap;
            if would_close != st.closed[gi] {
                diagnostics.push(format!(
                    "Held state: gap {} is held {} but the result says {}.",
                    g.id,
                    if st.closed[gi] { "closed" } else { "open" },
                    if would_close { "closed" } else { "open" },
                ));
            }
            if matches!(held[gi], Hold::Normal(_)) {
                continue;
            }
            let (first, second) = g.friction_axes();
            if let (true, Some(mu), Some(a), Some(b)) = (st.closed[gi], g.mu(), first, second) {
                let (s1, s2) = slip_return_map_2(
                    mu * g.stiffness * (rel(gi, a, &u) - st.offset[gi]),
                    mu * g.stiffness * (rel(gi, b, &u) - st.offset_2[gi]),
                    mu * normal_force(gi, &u),
                    !(st.slip[gi] == 0.0 && st.slip_2[gi] == 0.0),
                );
                let held_stuck = st.slip[gi] == 0.0 && st.slip_2[gi] == 0.0;
                if held_stuck != (s1 == 0.0 && s2 == 0.0) {
                    diagnostics.push(format!(
                        "Held state: gap {} is held {} but the result says {}.",
                        g.id,
                        if held_stuck { "stuck" } else { "sliding" },
                        if held_stuck { "sliding" } else { "stuck" },
                    ));
                } else if !held_stuck
                    && ((s1 - st.slip[gi]).abs() > SLIP_DIRECTION_TOL
                        || (s2 - st.slip_2[gi]).abs() > SLIP_DIRECTION_TOL)
                {
                    // Same sliding status but another direction: the held friction no longer
                    // opposes the motion (it may even aid it after a reversal).
                    diagnostics.push(format!(
                        "Held state: gap {} is held sliding along ({:.3}, {:.3}) but the result slides along ({:.3}, {:.3}).",
                        g.id, st.slip[gi], st.slip_2[gi], s1, s2,
                    ));
                }
                continue;
            }
            let would_slip = match (st.closed[gi], g.mu(), first) {
                (true, Some(mu), Some(a)) => slip_return_map(
                    mu * g.stiffness * (rel(gi, a, &u) - st.offset[gi]),
                    mu * normal_force(gi, &u),
                    st.slip[gi] != 0.0,
                ),
                _ => 0.0,
            };
            if would_slip != st.slip[gi] {
                diagnostics.push(format!(
                    "Held state: gap {} is held {} but the result says {}.",
                    g.id,
                    slip_word(st.slip[gi]),
                    slip_word(would_slip),
                ));
            }
        }
    }

    let results = map_results(&prep, gaps, raw, &springs, &spring_nodes, &slides);

    let gap_status = gaps
        .iter()
        .enumerate()
        .map(|(gi, g)| {
            let relative = rel(gi, g.normal(), &u);
            let closed = st.closed[gi];
            let force = if closed { g.stiffness * (relative + g.initial_gap) } else { 0.0 };
            let penetration = if closed { (-relative - g.initial_gap).max(0.0) } else { 0.0 };
            let stuck = st.slip[gi] == 0.0 && st.slip_2[gi] == 0.0;
            let (first, second) = g.friction_axes();
            let ff = |axis: Option<[f64; 3]>, slip: f64, offset: f64| match (closed && !no_capacity[gi], g.mu(), axis) {
                (true, Some(mu), Some(d)) if stuck => mu * g.stiffness * (rel(gi, d, &u) - offset),
                (true, Some(mu), Some(_)) => slip * mu * normal_force(gi, &u_iter),
                _ => 0.0,
            };
            GapContactInfo {
                id: g.id,
                status: if closed { "closed".into() } else { "open".into() },
                displacement: relative,
                force,
                penetration,
                friction_force: ff(first, st.slip[gi], st.offset[gi]),
                friction_force_2: ff(second, st.slip_2[gi], st.offset_2[gi]),
                frozen: unsettled[gi],
            }
        })
        .collect();

    let state = ContactState {
        gaps: gaps
            .iter()
            .enumerate()
            .map(|(gi, g)| {
                let (first, second) = g.friction_axes();
                let sliding = st.slip[gi] != 0.0 || st.slip_2[gi] != 0.0;
                // A sliding gap's reference moves with it, to where the next solve starts on
                // the Coulomb limit. Fully frozen gaps keep their prescribed reference.
                let (offset, offset_2) = match (first, sliding && st.closed[gi] && !matches!(held[gi], Hold::Frozen(_))) {
                    (Some(a), true) => {
                        let e = normal_force(gi, &u) / g.stiffness;
                        (
                            rel(gi, a, &u) - st.slip[gi] * e,
                            second.map_or(st.offset_2[gi], |b| rel(gi, b, &u) - st.slip_2[gi] * e),
                        )
                    }
                    // A detached pipe is free to travel along both tangents.
                    // Start the next history step at its last open position,
                    // including ground motion. Independent static solves keep
                    // their existing contact-state convention.
                    (Some(a), false) if previous.is_some() && !st.closed[gi] && !held_flag[gi] => (
                        rel(gi, a, &u),
                        second.map_or(st.offset_2[gi], |b| rel(gi, b, &u)),
                    ),
                    _ => (st.offset[gi], st.offset_2[gi]),
                };
                GapStateEntry {
                    id: g.id,
                    closed: st.closed[gi],
                    slip: st.slip[gi],
                    slip_offset: offset,
                    slip_2: st.slip_2[gi],
                    slip_offset_2: offset_2,
                }
            })
            .collect(),
    };

    // Defect correction may have selected a shifted trial system. Transfer
    // only the original reference. A test-only injected shift must stay local.
    #[cfg(test)]
    let keep = keep.filter(|_| tests::U0_DEFECT.get() == 0.);
    if let Some(slot) = keep {
        debug_assert!(previous.is_none());
        *slot = Some(FastReference { u0: original.u0, c: original.c });
    }
    Ok(ContactResult3D {
        results,
        iterations,
        converged,
        gap_status,
        diagnostics,
        state,
        certificate,
        residual,
        ambiguity,
    })
}

/// Map the internal solve back onto the caller's model: drop the spring nodes and connectors,
/// report each ground node's displacement (its imposed one) and its reaction (its springs'
/// reactions plus the sliding friction forces on the pipe).
fn map_results(
    prep: &Prepared,
    gaps: &[GapElement],
    mut raw: AnalysisResults3D,
    springs: &[Spring],
    spring_nodes: &[usize],
    slides: &[SlideLoad],
) -> AnalysisResults3D {
    let internal: HashSet<usize> = spring_nodes.iter().copied().collect();
    let node_ground: HashMap<usize, usize> = springs
        .iter()
        .zip(spring_nodes)
        .map(|(s, &n)| (n, gaps[s.gap_index].node_i))
        .collect();

    let mut ground_r: HashMap<usize, [f64; 3]> = prep.ground_disp.keys().map(|&g| (g, [0.0; 3])).collect();
    for r in &raw.reactions {
        if let Some(g) = node_ground.get(&r.node_id) {
            let acc = ground_r.get_mut(g).expect("ground node");
            acc[0] += r.fx;
            acc[1] += r.fy;
            acc[2] += r.fz;
        }
    }
    for l in slides {
        let g = gaps[l.gap_index].node_i;
        let acc = ground_r.get_mut(&g).expect("ground node");
        for (a, f) in acc.iter_mut().zip(l.f) {
            *a += f;
        }
    }

    raw.reactions.retain(|r| !internal.contains(&r.node_id));
    let mut grounds: Vec<usize> = ground_r.keys().copied().collect();
    grounds.sort_unstable();
    for g in &grounds {
        let f = ground_r[g];
        raw.reactions.push(Reaction3D {
            node_id: *g,
            fx: f[0],
            fy: f[1],
            fz: f[2],
            mx: 0.0,
            my: 0.0,
            mz: 0.0,
            bimoment: None,
        });
    }
    raw.reactions.sort_by_key(|r| r.node_id);

    raw.displacements.retain(|d| !internal.contains(&d.node_id));
    for g in &grounds {
        let d = prep.ground_disp[g];
        raw.displacements.push(Displacement3D {
            node_id: *g,
            ux: d[0],
            uy: d[1],
            uz: d[2],
            rx: 0.0,
            ry: 0.0,
            rz: 0.0,
            warping: None,
        });
    }
    raw.displacements.sort_by_key(|d| d.node_id);
    raw.element_forces.retain(|ef| ef.element_id < prep.next_connector);
    raw
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const K_GAP: f64 = 1.0e6;

    thread_local! {
        /// Error (m) added to the condensed equations of this thread's solves. It stands in for
        /// the rounding between the condensed and full solves, which no small model reproduces.
        pub(super) static U0_DEFECT: std::cell::Cell<f64> = const { std::cell::Cell::new(0.0) };
        pub(super) static REUSED_REFERENCES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
        /// Condensation probes this thread solved through a load session, and separately.
        pub(super) static SHARED_PROBES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
        pub(super) static SEPARATE_PROBES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
        /// Makes this thread's probes separate full solves, as a reference for the session.
        pub(super) static NO_PROBE_SESSION: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    }

    fn solve_with_defect(input: &ContactInput3D, defect: f64) -> ContactResult3D {
        U0_DEFECT.set(defect);
        let out = solve_contact_3d(input);
        U0_DEFECT.set(0.0);
        out.expect("contact solve")
    }

    /// A 2 m cantilever along X (DN150-like section), anchored at node 1, tip node 2, with a
    /// fully fixed ground node 100 at the tip for the gap. Optional extra loads at the tip.
    fn cantilever(fx: f64, fy: f64, fz: f64) -> SolverInput3D {
        let fixed = |id: usize| {
            json!({ "nodeId": id, "rx": true, "ry": true, "rz": true, "rrx": true, "rry": true, "rrz": true })
        };
        serde_json::from_value(json!({
            "nodes": {
                "1": { "id": 1, "x": 0.0, "y": 0.0, "z": 0.0 },
                "2": { "id": 2, "x": 2.0, "y": 0.0, "z": 0.0 },
                "100": { "id": 100, "x": 2.0, "y": 0.0, "z": 0.0 }
            },
            "materials": { "1": { "id": 1, "e": 200000.0, "nu": 0.3 } },
            "sections": { "1": { "id": 1, "a": 5.4e-3, "iy": 1.17e-5, "iz": 1.17e-5, "j": 2.34e-5 } },
            "elements": { "1": { "id": 1, "type": "frame", "nodeI": 1, "nodeJ": 2, "materialId": 1, "sectionId": 1 } },
            "supports": { "1": fixed(1), "100": fixed(100) },
            "loads": [ { "type": "nodal", "data": { "nodeId": 2, "fx": fx, "fy": fy, "fz": fz, "mx": 0.0, "my": 0.0, "mz": 0.0 } } ]
        }))
        .expect("valid test model")
    }

    /// Lateral bending stiffness of the cantilever tip, 3EI/L³ (kN/m).
    fn tip_stiffness() -> f64 {
        3.0 * 200000.0 * 1000.0 * 1.17e-5 / 8.0
    }

    fn rest(friction: Option<f64>) -> GapElement {
        GapElement {
            id: 7,
            node_i: 100,
            node_j: 2,
            direction: 2,
            initial_gap: 0.0,
            stiffness: K_GAP,
            friction,
            friction_direction: friction.map(|_| 1),
            friction_direction_2: None,
            friction_coefficient: None,
            frame: None,
        }
    }

    fn solve(solver: SolverInput3D, gap: GapElement) -> ContactResult3D {
        solve_contact_3d(&ContactInput3D {
            solver,
            gap_elements: vec![gap],
            max_iter: Some(60),
            tolerance: Some(1e-9),
            max_flips: Some(6),
            initial_state: None,
            freeze_state: false,
            settle_gaps: Vec::new(),
            certify: true,
        })
        .expect("contact solve")
    }

    fn reaction(res: &ContactResult3D, node: usize) -> [f64; 3] {
        let r = res.results.reactions.iter().find(|r| r.node_id == node).expect("reaction");
        [r.fx, r.fy, r.fz]
    }

    fn tip(res: &ContactResult3D) -> [f64; 3] {
        let d = res.results.displacements.iter().find(|d| d.node_id == 2).expect("tip");
        [d.ux, d.uy, d.uz]
    }

    /// A contact face tilted 10° from the cantilever's axis: its normal points mostly along
    /// the stiff direction, so friction on it can jam the soft one.
    fn tilted(mu: f64, load: [f64; 2], origin: f64) -> ContactInput3D {
        let (s, c) = 10_f64.to_radians().sin_cos();
        let mut gap = rest(None);
        gap.friction = Some(mu);
        gap.frame = Some([[c, 0., s], [-s, 0., c], [0., 1., 0.]]);
        ContactInput3D {
            solver: cantilever(load[0], 0., load[1]),
            gap_elements: vec![gap],
            max_iter: Some(60),
            tolerance: Some(1e-9),
            max_flips: None,
            initial_state: Some(ContactState {
                gaps: vec![GapStateEntry { id: 7, slip_offset: origin, ..Default::default() }],
            }),
            freeze_state: false,
            settle_gaps: Vec::new(),
            certify: false,
        }
    }

    /// Every equilibrium of [`tilted`] by hand: open, stuck and sliding either way on the
    /// closed-form tip flexibility L/EA and L³/3EI. Forces on the pipe along X and Z.
    fn tilted_equilibria(mu: f64, load: [f64; 2], origin: f64) -> Vec<[f64; 2]> {
        let (s, c) = 10_f64.to_radians().sin_cos();
        let (ax, az) = (2. / (2e8 * 5.4e-3), 1. / tip_stiffness());
        let (cnn, ctt, cnt) = (c * c * ax + s * s * az, s * s * ax + c * c * az, s * c * (az - ax));
        let (n0, t0) = (c * load[0] * ax + s * load[1] * az, -s * load[0] * ax + c * load[1] * az);
        let global = |n: f64, t: f64| [c * n - s * t, s * n + c * t];
        let mut out = Vec::new();
        if n0 >= 0. {
            out.push([0., 0.]);
        }
        // Normal: n0 + cnn·N + cnt·T = −N/k. Stuck: t0 + cnt·N + ctt·T − origin = −T/(μk).
        let (a, b, d) = (cnn + 1. / K_GAP, cnt, ctt + 1. / (mu * K_GAP));
        let det = a * d - b * b;
        let (n, t) = ((-n0 * d + (t0 - origin) * b) / det, (-(t0 - origin) * a + n0 * b) / det);
        if n > 0. && t.abs() <= mu * n {
            out.push(global(n, t));
        }
        for sign in [1., -1.] {
            let n = -n0 / (a - sign * mu * b);
            let t = -sign * mu * n;
            let slip = t0 + cnt * n + ctt * t - origin;
            if n > 0. && sign * slip * mu * K_GAP > mu * n {
                out.push(global(n, t));
            }
        }
        out
    }

    /// Hand enumeration decides which loads, friction coefficients and slip origins have one
    /// equilibrium and which have three. The solver must agree on every one it settles.
    #[test]
    fn a_second_equilibrium_is_found_exactly_where_enumeration_has_one() {
        let (mut unique, mut several, mut stalled) = (0, 0, 0);
        for mu in [0.1, 0.2, 0.3, 0.5, 0.8] {
            for fx in [-400., -134., -50., 40.] {
                for fz in [-1.5, 0.4, 1.74, 6.] {
                    for origin in [0., 5e-4, -2e-3] {
                        let known = tilted_equilibria(mu, [fx, fz], origin);
                        let r = solve_contact_3d(&tilted(mu, [fx, fz], origin)).unwrap();
                        let case = format!("mu {mu}, load ({fx}, {fz}), origin {origin}: {known:?}");
                        let listed = |f: [f64; 3]| {
                            f[1].abs() < 1e-6
                                && known.iter().any(|k| (k[0] - f[0]).hypot(k[1] - f[2]) < 1e-6 * k[0].hypot(k[1]).max(1.))
                        };
                        if !r.residual.violating_gaps.is_empty() {
                            // Newton stalled. The result is refused, which is a separate limit.
                            assert!(!r.converged && r.ambiguity.is_none(), "{case}");
                            stalled += 1;
                            continue;
                        }
                        assert_eq!(r.converged, known.len() == 1, "{case}");
                        if let Some(found) = &r.ambiguity {
                            several += 1;
                            assert!(listed(found.force_kn) && listed(found.other_force_kn), "{case} {found:?}");
                            let reported = reaction(&r, 100);
                            assert!((0..3).all(|i| (reported[i] - found.force_kn[i]).abs() < 1e-6), "{case}");
                            assert!(r.diagnostics.iter().any(|d| d.contains("More than one support equilibrium")));
                        } else {
                            unique += 1;
                            assert!(listed(reaction(&r, 100)), "{case}");
                        }
                    }
                }
            }
        }
        println!("{unique} unique, {several} with several equilibria, {stalled} refused without converging");
        assert_eq!(unique + several + stalled, 240);
        assert!(unique > 150 && several > 40, "{unique} unique, {several} several, {stalled} stalled");
    }

    /// Held states are part of the problem. A search must not release them to find a
    /// second equilibrium.
    #[test]
    fn the_search_for_other_equilibria_respects_held_states() {
        let (mu, load) = (0.5, [-134., 1.74]);
        assert_eq!(tilted_equilibria(mu, load, 0.).len(), 3);
        let held = |closed: bool, slip: f64, normal_only: bool| {
            let mut input = tilted(mu, load, 0.);
            input.initial_state =
                Some(ContactState { gaps: vec![GapStateEntry { id: 7, closed, slip, ..Default::default() }] });
            input.freeze_state = true;
            if normal_only { solve_contact_step(&input, None) } else { solve_contact_3d(&input) }.unwrap()
        };
        for r in [held(false, 0., false), held(false, 0., true), held(true, 0., false), held(true, 1., false)] {
            assert!(r.converged && r.ambiguity.is_none(), "{:?}", r.diagnostics);
        }
        // With only the bearing held closed, friction still has two answers. Neither opens it.
        let found = held(true, 0., true).ambiguity.expect("two frictional equilibria");
        assert!(norm_2(&found.force_kn) > 0.1 && norm_2(&found.other_force_kn) > 0.1, "{found:?}");
    }

    /// A solve cut short (here by `max_iter`) is reported as not converged, with the gap
    /// whose final state violates the contact conditions. (This replaces the test of the
    /// `max_flips` freeze, which the Newton solve no longer has.)
    #[test]
    fn a_solve_cut_short_is_not_converged() {
        // The planar case now recovers with one iteration per attempt.
        let mut input = l_frame_input(0.02, 5.0, 0.0, 0.3);
        input.max_iter = Some(1);
        let recovered = solve_contact_3d(&input).unwrap();
        assert!(recovered.converged);
        for (ground, pipe) in [(103, 3), (104, 4)] {
            rest_conditions(&recovered, ground, pipe, 0.3).unwrap();
        }
        // A transverse load also requires resolving the slip direction.
        let SolverLoad3D::Nodal(tip) = &mut input.solver.loads[1] else { panic!("expected tip load") };
        tip.fy = 2.;
        let res = solve_contact_3d(&input).unwrap();
        assert!(!res.converged, "a solve cut short was reported converged");
        assert!(!res.residual.violating_gaps.is_empty(), "{:?}", res.residual);
        for g in &res.gap_status {
            assert_eq!(g.frozen, res.residual.violating_gaps.contains(&g.id), "gap {} flag", g.id);
        }
        assert!(res.residual.normal_kn.max(res.residual.friction_kn) > 1e-3, "{:?}", res.residual);
        assert!(res.diagnostics.iter().any(|d| d.contains("not converged")));
        // The same case, given its iterations, converges.
        input.max_iter = Some(60);
        assert!(solve_contact_3d(&input).unwrap().converged);
    }

    #[test]
    fn rest_closes_under_weight_and_carries_it() {
        let res = solve(cantilever(0.0, 0.0, -10.0), rest(None));
        assert!(res.converged);
        assert_eq!(res.gap_status[0].status, "closed");
        // The rest and the cantilever share the load in proportion to their stiffness.
        let share = K_GAP / (K_GAP + tip_stiffness());
        let rz = reaction(&res, 100)[2];
        assert!((rz - 10.0 * share).abs() < 1e-6 * 10.0, "rest reaction {rz}");
        // Only the caller's nodes are reported: the internal spring node is gone.
        assert!(res.results.displacements.iter().all(|d| [1, 2, 100].contains(&d.node_id)));
        assert!(res.results.element_forces.iter().all(|e| e.element_id == 1));
        // Certified: the closed state holds with a margin far above the error bound.
        let c = res.certificate.as_ref().expect("certificate");
        assert!(c.state_confirmed && c.min_margin > 0.0, "{c:?}");
        assert_eq!(c.force_bounds.len(), 1, "bounds for the caller's element only");
    }

    #[test]
    fn rest_lifts_off_under_uplift() {
        let res = solve(cantilever(0.0, 0.0, 10.0), rest(None));
        assert!(res.converged);
        assert_eq!(res.gap_status[0].status, "open");
        assert_eq!(reaction(&res, 100), [0.0; 3]);
        let uz = tip(&res)[2];
        assert!((uz - 10.0 / tip_stiffness()).abs() < 1e-9, "free tip deflection {uz}");
    }

    #[test]
    fn coulomb_friction_sticks_below_mu_n_and_slides_above() {
        let mu = 0.3;
        // Lateral push of 1 kN against mu*N ~ 3 kN: stuck, the support takes almost all of it.
        let stuck = solve(cantilever(0.0, 1.0, -10.0), rest(Some(mu)));
        assert!(stuck.converged);
        assert_eq!(stuck.state.gaps[0].slip, 0.0, "stuck");
        let fy = reaction(&stuck, 100)[1];
        assert!(fy.abs() < 1.0 && fy.abs() > 0.99, "stuck friction {fy}");

        // 5 kN against ~3 kN: sliding, friction is exactly mu*N and the rest goes to the beam.
        let sliding = solve(cantilever(0.0, 5.0, -10.0), rest(Some(mu)));
        assert!(sliding.converged);
        assert_eq!(sliding.state.gaps[0].slip, 1.0, "sliding along +Y");
        let n = reaction(&sliding, 100)[2];
        let fy = reaction(&sliding, 100)[1];
        assert!((fy.abs() - mu * n).abs() < 1e-6, "friction {fy} vs mu*N {}", mu * n);
        let uy = tip(&sliding)[1];
        assert!((uy - (5.0 - fy.abs()) / tip_stiffness()).abs() < 1e-6, "tip slides by {uy}");
        let c = sliding.certificate.as_ref().expect("certificate");
        assert!(c.state_confirmed, "{c:?}");
        assert!(c.sliding_residual < 1e-6, "applied friction matches mu*N: {}", c.sliding_residual);
    }

    #[test]
    fn two_direction_sliding_converges_on_the_coulomb_limit() {
        // Review case: an inclined cantilever couples the normal force to the sliding motion,
        // so N keeps changing after the slip direction settles. The iteration must not stop
        // there: at convergence the friction force equals μ·N.
        let mu = 0.3;
        let mut solver = cantilever(100.0, 0.0, -10.0);
        for id in [2usize, 100] {
            solver.nodes.get_mut(&id.to_string()).unwrap().z = 1.0;
        }
        let mut gap = rest(Some(mu));
        gap.friction_direction = Some(0);
        gap.friction_direction_2 = Some(1);
        let res = solve(solver, gap);
        assert!(res.converged);
        let r = reaction(&res, 100);
        let friction = r[0].hypot(r[1]);
        assert!(r[2] > 0.0, "the rest bears load: {r:?}");
        assert!(
            friction <= mu * r[2] * (1.0 + 1e-6) + 1e-6,
            "friction {friction} kN exceeds μ·N = {} kN",
            mu * r[2]
        );
        assert!((friction - mu * r[2]).abs() < 1e-3, "sliding: friction {friction} vs μ·N {}", mu * r[2]);
    }

    #[test]
    fn held_bearing_settles_both_friction_axes_and_cannot_drag_in_tension() {
        let mut gap = rest(Some(0.3));
        gap.friction_direction = Some(0);
        gap.friction_direction_2 = Some(1);
        let mut input = ContactInput3D {
            solver: cantilever(100., 20., -10.),
            initial_state: Some(crate::check::seated_state(std::slice::from_ref(&gap))),
            gap_elements: vec![gap],
            max_iter: Some(60),
            tolerance: Some(1e-9),
            max_flips: Some(6),
            freeze_state: true,
            settle_gaps: Vec::new(),
            certify: true,
        };
        let sliding = solve_contact_step(&input, None).unwrap();
        let [x, y, z] = reaction(&sliding, 100);
        assert!(sliding.converged && z > 0. && x < 0. && y < 0.);
        assert!((x.hypot(y) - 0.3 * z).abs() < 1e-5);
        assert!(sliding.certificate.unwrap().sliding_residual > 0.);

        // Positive Z pulls away. The held spring can pull back, but this
        // artificial normal tension cannot supply any Coulomb capacity.
        input.solver = cantilever(100., 20., 10.);
        let pulled = solve_contact_step(&input, None).unwrap();
        let [x, y, z] = reaction(&pulled, 100);
        assert!(pulled.converged && z < 0. && x.hypot(y) < 1e-8);
        assert!(pulled.diagnostics.iter().any(|d| d.contains("held closed")));
        let cert = pulled.certificate.unwrap();
        assert!(cert.state_confirmed && cert.min_margin > 0.);
        assert_eq!(cert.sliding_residual, 0.);
        assert_eq!(pulled.gap_status[0].friction_force, 0.);
        assert_eq!(pulled.gap_status[0].friction_force_2, 0.);

        // No tangential displacement: a zero force alone would not detect
        // a fictitious sticking spring in the Newton or final linear model.
        input.solver = cantilever(0., 0., 10.);
        let gap = &input.gap_elements[0];
        let (_, tangent, _) = gap_force(gap, [0., 0., 1e-5], (0., 0.), Hold::Normal(true));
        assert_eq!((tangent[0][0], tangent[1][1]), (0., 0.));
        let vertical = solve_contact_step(&input, None).unwrap().certificate.unwrap();
        input.gap_elements[0].friction = None;
        let smooth = solve_contact_step(&input, None).unwrap();
        assert!(smooth.converged && reaction(&smooth, 100)[2] < 0.);
        let smooth = smooth.certificate.unwrap();
        assert!(smooth.state_confirmed && vertical.state_confirmed);
        assert_eq!(vertical.linear.abs_bound(), smooth.linear.abs_bound());
    }

    #[test]
    fn held_two_direction_sliding_that_reverses_is_reported() {
        // Review case: hold a +X slip, then push the tip toward −X. The held friction no
        // longer opposes the motion, and that must be reported.
        let mut gap = rest(Some(0.3));
        gap.friction_direction = Some(0);
        gap.friction_direction_2 = Some(1);
        let res = solve_contact_3d(&ContactInput3D {
            solver: cantilever(-100.0, 0.0, -10.0),
            gap_elements: vec![gap],
            max_iter: Some(60),
            tolerance: Some(1e-9),
            max_flips: Some(6),
            initial_state: Some(ContactState {
                gaps: vec![GapStateEntry { id: 7, closed: true, slip: 1.0, slip_offset: 0.0, slip_2: 0.0, slip_offset_2: 0.0 }],
            }),
            freeze_state: true,
            settle_gaps: Vec::new(),
            certify: false,
        })
        .expect("contact solve");
        assert!(tip(&res)[0] < 0.0, "the tip moves toward −X");
        assert!(
            res.diagnostics.iter().any(|d| d.contains("Held state: gap 7") && d.contains("slides along")),
            "{:?}",
            res.diagnostics
        );
    }

    fn principal_constraints(a: usize, b: usize) -> Vec<dedaliano_engine::types::Constraint> {
        use dedaliano_engine::types::{Constraint, EqualDOFConstraint, LinearMPCConstraint, MPCTerm};
        let mut links = vec![Constraint::EqualDOF(EqualDOFConstraint {
            master_node: a, slave_node: b, dofs: vec![0, 1, 2],
        })];
        for (i, row) in [[0.6, 0.8, 0.], [-0.48, 0.36, 0.8], [0.64, -0.48, 0.6]].into_iter().enumerate() {
            let mut terms = Vec::new();
            for (j, x) in row.into_iter().enumerate() {
                if x != 0. {
                    terms.push(MPCTerm { node_id: a, dof: j + 3, coefficient: x });
                }
            }
            terms.push(MPCTerm { node_id: b, dof: i + 3, coefficient: -1. });
            links.push(Constraint::LinearMPC(LinearMPCConstraint { terms }));
        }
        links
    }

    #[test]
    fn principal_rotation_condensation_matches_full_constrained_loads() {
        for (a, b) in [(3, 4), (4, 3), (2, 3), (3, 2)] {
            let mut input = l_frame_input(0.003, 5., -2., 0.3);
            input.solver.constraints = principal_constraints(a, b);
            let prep = prepare(&input).unwrap();
            let gaps = &input.gap_elements;
            let springs = [
                Spring { gap_index: 0, pipe: 3, v: [0., 0.6, 0.8], k: K_GAP, offset: -0.001 },
                Spring { gap_index: 1, pipe: 4, v: [0., 0., 1.], k: K_GAP, offset: 0. },
            ];
            let mut fast = FastBase::build(&prep, gaps).unwrap();
            let (u, c) = fast.condense(&prep, gaps, &springs, &[3, 4]).unwrap();
            for col in 0..=6 {
                let mut f = [0.; 3];
                if col < 6 { f[col % 3] = 100.; }
                let idx = usize::from((3..6).contains(&col));
                let load = SlideLoad { gap_index: idx, pipe: 3 + idx, f };
                let (full, _) = solve_state(&prep, gaps, &springs, &[load]).unwrap();
                for id in [3, 4] {
                    let d = full.displacements.iter().find(|d| d.node_id == id).unwrap();
                    for (axis, value) in [d.ux, d.uy, d.uz].into_iter().enumerate() {
                        let row = 3 * (id - 3) + axis;
                        let predicted = u[row] + if col < 6 { 100. * c[row * 6 + col] } else { 0. };
                        assert!((predicted - value).abs() < 1e-10, "{a} {b} {row} {col}: {predicted} vs {value}");
                    }
                }
            }
        }
    }

    #[test]
    fn incomplete_or_nonorthogonal_rotation_rows_stay_on_full_probes() {
        use dedaliano_engine::types::Constraint;
        for edit in 0..5 {
            let mut input = l_frame_input(0., 5., -2., 0.3);
            let mut ties = principal_constraints(3, 4);
            let Constraint::LinearMPC(eq) = &mut ties[1] else { unreachable!() };
            match edit {
                0 => { ties.pop(); }
                1 => { ties.remove(0); }
                2 => eq.terms[0].coefficient = -0.6,
                3 => eq.terms[0].dof = 0,
                _ => eq.terms[0].coefficient = 0.51,
            }
            input.solver.constraints = ties;
            let prep = prepare(&input).unwrap();
            assert!(FastBase::build(&prep, &input.gap_elements).is_none());
        }
    }

    #[test]
    fn joint_condensation_matches_full_probes() {
        use dedaliano_engine::types::{Constraint, EqualDOFConstraint};
        let pair = |master_node, slave_node, dofs| {
            Constraint::EqualDOF(EqualDOFConstraint {
                master_node,
                slave_node,
                dofs,
            })
        };
        for (a, b) in [(2, 3), (3, 2), (4, 3), (3, 4)] {
            let mut input = l_frame_input(0.003, 5., -2., 0.3);
            input
                .solver
                .constraints
                .push(pair(a, b, vec![0, 1, 2, 4, 5]));
            let prep = prepare(&input).unwrap();
            let gaps = &input.gap_elements;
            let springs = [
                Spring {
                    gap_index: 0,
                    pipe: 3,
                    v: [0., 0.6, 0.8],
                    k: K_GAP,
                    offset: -0.001,
                },
                Spring {
                    gap_index: 1,
                    pipe: 4,
                    v: [0., 0., 1.],
                    k: K_GAP,
                    offset: 0.,
                },
            ];
            let mut fast = FastBase::build(&prep, gaps).unwrap();
            let (u, c) = fast.condense(&prep, gaps, &springs, &[3, 4]).unwrap();
            for col in 0..=6 {
                let mut f = [0.; 3];
                if col < 6 {
                    f[col % 3] = 100.;
                }
                let idx = usize::from((3..6).contains(&col));
                let load = SlideLoad {
                    gap_index: idx,
                    pipe: 3 + idx,
                    f,
                };
                let (full, _) = solve_state(&prep, gaps, &springs, &[load]).unwrap();
                for d in full
                    .displacements
                    .iter()
                    .filter(|d| [3, 4].contains(&d.node_id))
                {
                    for (axis, value) in [d.ux, d.uy, d.uz].into_iter().enumerate() {
                        let row = 3 * (d.node_id - 3) + axis;
                        let predicted = u[row] + if col < 6 { 100. * c[row * 6 + col] } else { 0. };
                        assert!(
                            (predicted - value).abs() < 1e-10,
                            "{a} {b} {row} {col}: {predicted} vs {value}"
                        );
                    }
                }
            }
        }
        for pairings in [vec![(1, 2)], vec![(2, 3), (3, 4)], vec![(2, 2)]] {
            let mut input = l_frame_input(0., 5., -2., 0.3);
            input.solver.constraints = pairings
                .into_iter()
                .map(|(a, b)| pair(a, b, vec![0, 1, 2]))
                .collect();
            let prep = prepare(&input).unwrap();
            assert!(FastBase::build(&prep, &input.gap_elements).is_none());
        }
    }

    #[test]
    fn a_force_bound_only_tightens_the_contact_check() {
        for dx in [0., 0.003, 0.02] {
            let input = l_frame_input(dx, 5., -2., 0.3);
            let plain = solve_contact_3d(&input).unwrap();
            assert!(plain.converged);
            for bound in [1e-3, 2.5e-7, 0.] {
                let r = solve_contact_within(&input, bound).unwrap();
                let error = r.residual.normal_kn.max(r.residual.friction_kn);
                assert!(!r.converged || error <= bound, "{dx} {bound}: {error}");
                if bound == 2.5e-7 {
                    assert!(r.converged, "{dx}");
                    for (a, b) in reaction(&plain, 103).iter().zip(reaction(&r, 103)) {
                        assert!((a - b).abs() < 1e-5, "{dx}: {a} vs {b}");
                    }
                }
            }
        }
    }

    #[test]
    fn fast_inner_solve_matches_a_full_solve() {
        let input = ContactInput3D {
            solver: cantilever(0.5, 2.0, -10.0),
            gap_elements: vec![rest(Some(0.3))],
            max_iter: None,
            tolerance: None,
            max_flips: None,
            initial_state: None,
            freeze_state: false,
            settle_gaps: Vec::new(),
            certify: false,
        };
        let prep = prepare(&input).unwrap();
        let gaps = &input.gap_elements;
        let mut fast = FastBase::build(&prep, gaps).expect("fast path applies");
        let springs = vec![
            Spring { gap_index: 0, pipe: 2, v: [0.0, 0.0, 1.0], k: K_GAP, offset: -0.001 },
            Spring { gap_index: 0, pipe: 2, v: [0.0, 0.6, 0.8], k: 0.3 * K_GAP, offset: 0.0005 },
        ];
        let slides = vec![SlideLoad { gap_index: 0, pipe: 2, f: [0.4, -0.2, 0.0] }];
        let u_fast = fast.solve(&prep, gaps, &springs, &slides).expect("fast solve");
        let (full, _) = solve_state(&prep, gaps, &springs, &slides).unwrap();
        for d in full.displacements.iter().filter(|d| u_fast.contains_key(&d.node_id)) {
            let f = u_fast[&d.node_id];
            for (a, b) in f.iter().zip([d.ux, d.uy, d.uz]) {
                assert!((a - b).abs() <= 1e-9 * b.abs().max(1e-6), "node {}: fast {a} vs full {b}", d.node_id);
            }
        }
    }

    /// A tie the fast path does not take sends the condensation to full probes. They share one
    /// constrained structure, and the result keeps every bit of separate solves.
    fn compare_sustained_pair(mut input: ContactInput3D, reuse: usize) -> (ContactResult3D, ContactResult3D) {
        input.freeze_state = true;
        input.certify = true;
        let seated = crate::check::seated_state(&input.gap_elements);
        REUSED_REFERENCES.set(0);
        let (held, installed) = solve_sustained_pair(input.clone(), seated.clone()).unwrap();
        assert_eq!(REUSED_REFERENCES.get(), reuse);
        let a = solve_contact_step(&input, None).unwrap();
        input.initial_state = Some(seated);
        input.freeze_state = false;
        input.settle_gaps.clear();
        let b = solve_contact_step(&input, None).unwrap();
        // Complete results including trial counts, certificates, residuals and warnings.
        assert_eq!(format!("{held:?}"), format!("{a:?}"));
        assert_eq!(format!("{installed:?}"), format!("{b:?}"));
        (held, installed)
    }

    #[test]
    fn sustained_pair_preserves_distinct_contact_states_and_certificates() {
        let mut input = l_frame_input(0.004, 12., 3., 0.3);
        input.initial_state.as_mut().unwrap().gaps[0].closed = false;
        input.settle_gaps.push(2);
        let (a, b) = compare_sustained_pair(input, 1);
        assert!(a.converged && b.converged);
        assert!(!a.state.gaps[0].closed && b.state.gaps[0].closed);
        assert!(a.certificate.is_some() && b.certificate.is_some());
        for dx in [0., 0.003, 0.02] {
            let mut line = l_frame_input(dx, 5., -2., 0.3);
            compare_sustained_pair(line.clone(), 1);
            line.max_iter = Some(1);
            compare_sustained_pair(line, 1);
        }
    }

    #[test]
    fn sustained_pair_rebuilds_probe_reference_for_tied_frame() {
        let mut input = l_frame_input(0.004, 12., 3., 0.3);
        let term = |node_id, coefficient| dedaliano_engine::types::MPCTerm { node_id, dof: 4, coefficient };
        input.solver.constraints.push(dedaliano_engine::types::Constraint::LinearMPC(
            dedaliano_engine::types::LinearMPCConstraint { terms: vec![term(3, 1.), term(4, -1.)] },
        ));
        compare_sustained_pair(input, 0);
    }

    #[test]
    fn tied_condensation_probes_share_one_structure_and_keep_every_bit() {
        let mut input = l_frame_input(0.004, 12.0, 3.0, 0.3);
        let term = |node_id, coefficient| dedaliano_engine::types::MPCTerm { node_id, dof: 4, coefficient };
        input.solver.constraints.push(dedaliano_engine::types::Constraint::LinearMPC(
            dedaliano_engine::types::LinearMPCConstraint { terms: vec![term(3, 1.), term(4, -1.)] },
        ));
        input.certify = true;
        let prep = prepare(&input).unwrap();
        assert!(FastBase::build(&prep, &input.gap_elements).is_none(), "the tie must reach the probes");

        let run = |separate: bool| {
            NO_PROBE_SESSION.set(separate);
            SHARED_PROBES.set(0);
            SEPARATE_PROBES.set(0);
            let out = solve_contact_3d(&input);
            NO_PROBE_SESSION.set(false);
            let out = out.expect("contact solve");
            assert!(out.converged, "{:?}", out.diagnostics);
            // Debug prints every float to its shortest exact form.
            (format!("{out:?}"), SHARED_PROBES.get(), SEPARATE_PROBES.get())
        };
        let (reference, shared, separate) = run(true);
        // Two pipe nodes: the loaded solve and one probe per translation.
        assert_eq!((shared, separate), (0, 7));
        let (session, shared, separate) = run(false);
        assert_eq!((shared, separate), (7, 0));
        assert_eq!(session, reference);
    }

    /// An L-shaped line: anchor 1 at the origin, a 3 m riser to node 2, then a 6 m run along
    /// +X over two friction rests at nodes 3 (x = 3 m) and 4 (x = 6 m), with ground nodes 103
    /// and 104. The anchor is displaced `dx` along X (as thermal growth of the riser's
    /// support would), the rests carry `w` kN each and node 4 takes `fx` kN along X.
    fn l_frame(dx: f64, w: f64, fx: f64) -> SolverInput3D {
        let fixed = |id: usize, dx: f64| {
            json!({ "nodeId": id, "rx": true, "ry": true, "rz": true, "rrx": true, "rry": true, "rrz": true, "dx": dx })
        };
        let load = |id: usize, fx: f64| {
            json!({ "type": "nodal", "data": { "nodeId": id, "fx": fx, "fy": 0.0, "fz": -w, "mx": 0.0, "my": 0.0, "mz": 0.0 } })
        };
        serde_json::from_value(json!({
            "nodes": {
                "1": { "id": 1, "x": 0.0, "y": 0.0, "z": 0.0 },
                "2": { "id": 2, "x": 0.0, "y": 0.0, "z": 3.0 },
                "3": { "id": 3, "x": 3.0, "y": 0.0, "z": 3.0 },
                "4": { "id": 4, "x": 6.0, "y": 0.0, "z": 3.0 },
                "103": { "id": 103, "x": 3.0, "y": 0.0, "z": 3.0 },
                "104": { "id": 104, "x": 6.0, "y": 0.0, "z": 3.0 }
            },
            "materials": { "1": { "id": 1, "e": 200000.0, "nu": 0.3 } },
            "sections": { "1": { "id": 1, "a": 5.4e-3, "iy": 1.17e-5, "iz": 1.17e-5, "j": 2.34e-5 } },
            "elements": {
                "1": { "id": 1, "type": "frame", "nodeI": 1, "nodeJ": 2, "materialId": 1, "sectionId": 1 },
                "2": { "id": 2, "type": "frame", "nodeI": 2, "nodeJ": 3, "materialId": 1, "sectionId": 1 },
                "3": { "id": 3, "type": "frame", "nodeI": 3, "nodeJ": 4, "materialId": 1, "sectionId": 1 }
            },
            "supports": { "1": fixed(1, dx), "103": fixed(103, 0.0), "104": fixed(104, 0.0) },
            "loads": [load(3, 0.0), load(4, fx)]
        }))
        .expect("valid test model")
    }

    /// A rest as the compiler builds it: vertical bearing with two-direction friction.
    fn friction_rest(id: usize, ground: usize, pipe: usize, mu: f64) -> GapElement {
        GapElement {
            id,
            node_i: ground,
            node_j: pipe,
            direction: 2,
            initial_gap: 0.0,
            stiffness: K_GAP,
            friction: None,
            friction_direction: None,
            friction_direction_2: None,
            friction_coefficient: Some(mu),
            frame: Some([[0.0, 0.0, 1.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]]),
        }
    }

    /// Solves the L-frame on its two rests from the state `check.rs` seeds (rests closed and
    /// stuck at the undeformed position).
    fn solve_l_frame(dx: f64, w: f64, fx: f64, mu: f64) -> ContactResult3D {
        solve_contact_3d(&l_frame_input(dx, w, fx, mu)).expect("contact solve")
    }

    fn l_frame_input(dx: f64, w: f64, fx: f64, mu: f64) -> ContactInput3D {
        ContactInput3D {
            solver: l_frame(dx, w, fx),
            gap_elements: vec![friction_rest(1, 103, 3, mu), friction_rest(2, 104, 4, mu)],
            max_iter: Some(60),
            tolerance: Some(1e-7),
            max_flips: Some(6),
            initial_state: Some(ContactState {
                gaps: [1, 2].map(|id| GapStateEntry { id, closed: true, ..Default::default() }).to_vec(),
            }),
            freeze_state: false,
            settle_gaps: Vec::new(),
            certify: false,
        }
    }

    /// Checks a rest's contact conditions from the reported results alone (reaction at its
    /// ground node = force of the support on the pipe; pipe displacement), independently of
    /// the solver's own status and residual. Returns a description of the first violation.
    fn rest_conditions(res: &ContactResult3D, ground: usize, pipe: usize, mu: f64) -> Result<(), String> {
        let r = reaction(res, ground);
        let d = res.results.displacements.iter().find(|d| d.node_id == pipe).expect("pipe node");
        let pen = -d.uz;
        let tol = 1e-6;
        if pen <= 0.0 {
            // Open: no force at all.
            return if r.iter().all(|c| c.abs() <= tol) { Ok(()) } else { Err(format!("open rest carries {r:?}")) };
        }
        let n = r[2];
        if (n - K_GAP * pen).abs() > tol * K_GAP * pen.max(1e-6) || n < 0.0 {
            return Err(format!("normal {n} vs penalty force {}", K_GAP * pen));
        }
        let ft = r[0].hypot(r[1]);
        if ft > mu * n * (1.0 + 1e-9) + tol {
            return Err(format!("friction {ft} above mu*N {}", mu * n));
        }
        let (ux, uy) = (d.ux, d.uy);
        let elastic = (-mu * K_GAP * ux, -mu * K_GAP * uy);
        if elastic.0.hypot(elastic.1) <= mu * n {
            // Stick: the friction is the elastic tangential spring force.
            if (r[0] - elastic.0).hypot(r[1] - elastic.1) > tol * mu * n.max(1.0) {
                return Err(format!("stuck friction {:?} vs elastic {elastic:?}", (r[0], r[1])));
            }
        } else {
            // Slip: |f_t| = mu*N, opposite to the slip.
            if (ft - mu * n).abs() > tol * mu * n.max(1.0) {
                return Err(format!("sliding friction {ft} vs mu*N {}", mu * n));
            }
            let cos = (r[0] * ux + r[1] * uy) / (ft * ux.hypot(uy));
            if cos > -1.0 + 1e-9 {
                return Err(format!("sliding friction not opposite to the slip (cos {cos})"));
            }
        }
        Ok(())
    }

    /// Reproduces the stuck/lifted cycle of the old active-set iteration (seen at the tee
    /// rests of manifold router designs): with two friction rests on the run of an L, the
    /// riser's growth pushes the run along X, the stuck rests resist it and bend the riser
    /// head, which lifts a rest; lifted, the run falls back and closes it stuck again. The old
    /// solver froze rest 1 after `max_flips` and reported not converged in these cases.
    #[test]
    fn two_friction_rests_settle_where_the_active_set_cycled() {
        for (dx, w, fx) in [(0.005, 1.0, 0.0), (0.02, 1.0, 5.0), (0.02, 5.0, 0.0), (0.05, 5.0, 5.0)] {
            let res = solve_l_frame(dx, w, fx, 0.3);
            let case = format!("dx {dx} m, w {w} kN, fx {fx} kN");
            assert!(res.converged, "{case}: not converged: {:?}", res.diagnostics);
            assert!(res.gap_status.iter().all(|g| !g.frozen), "{case}");
            for (ground, pipe) in [(103, 3), (104, 4)] {
                rest_conditions(&res, ground, pipe, 0.3).unwrap_or_else(|e| panic!("{case}, rest at node {pipe}: {e}"));
            }
        }
    }

    /// Over a sweep of the L-frame (lift-off, stick, slip, mixed), the final solution satisfies
    /// the contact conditions, checked both by the solver's residual and independently from
    /// the reported reactions and displacements.
    #[test]
    fn final_state_satisfies_the_contact_conditions_over_a_sweep() {
        for dx in [0.0, 0.001, 0.005, 0.02, 0.05] {
            for w in [1.0, 5.0, 20.0] {
                for fx in [0.0, 5.0, -20.0] {
                    for mu in [0.1, 0.3, 0.6] {
                        let res = solve_l_frame(dx, w, fx, mu);
                        let case = format!("dx {dx} m, w {w} kN, fx {fx} kN, mu {mu}");
                        assert!(res.converged, "{case}: {:?}", res.diagnostics);
                        assert!(res.iterations <= 20, "{case}: {} iterations", res.iterations);
                        assert!(res.residual.violating_gaps.is_empty(), "{case}");
                        assert!(res.residual.normal_kn <= 1e-6 && res.residual.friction_kn <= 1e-6, "{case}: {:?}", res.residual);
                        for (ground, pipe) in [(103, 3), (104, 4)] {
                            rest_conditions(&res, ground, pipe, mu).unwrap_or_else(|e| panic!("{case}, rest at node {pipe}: {e}"));
                        }
                    }
                }
            }
        }
    }

    /// A rest that is the only restraint of a soft direction, started sliding against a load
    /// it can hold: a plain Newton step jumps across the stick zone (only N/k wide) to the
    /// opposite slip and back. The solve must find the stuck solution.
    #[test]
    fn a_soft_line_started_sliding_finds_its_stuck_solution() {
        // A 10 m cantilever: lateral tip stiffness 3EI/L³ ≈ 7 kN/m against μk = 3e5 kN/m.
        let mut solver = cantilever(0.0, 2.0, -10.0);
        for id in [2usize, 100] {
            solver.nodes.get_mut(&id.to_string()).unwrap().x = 10.0;
        }
        let mut gap = rest(Some(0.3));
        gap.friction_direction = Some(0);
        gap.friction_direction_2 = Some(1);
        let res = solve_contact_3d(&ContactInput3D {
            solver,
            gap_elements: vec![gap],
            max_iter: Some(60),
            tolerance: Some(1e-9),
            max_flips: None,
            initial_state: Some(ContactState {
                gaps: vec![GapStateEntry { id: 7, closed: true, slip: 0.0, slip_offset: 0.0, slip_2: 1.0, slip_offset_2: 0.0 }],
            }),
            freeze_state: false,
            settle_gaps: Vec::new(),
            certify: false,
        })
        .expect("contact solve");
        assert!(res.converged, "{:?}", res.diagnostics);
        assert_eq!((res.state.gaps[0].slip, res.state.gaps[0].slip_2), (0.0, 0.0), "stuck");
        let r = reaction(&res, 100);
        // μN ≈ 3 kN holds the 2 kN push; the beam takes only its tiny share.
        assert!((r[1] + 2.0).abs() < 1e-3, "friction {r:?}");
        assert!(r[1].abs() < 0.3 * r[2], "{r:?}");
    }

    /// Minimal deterministic generator for the random sweep below.
    struct Lcg(u64);
    impl Lcg {
        fn next(&mut self) -> f64 {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            ((self.0 >> 11) as f64) / ((1u64 << 53) as f64)
        }
    }

    /// 400 random lines (a riser from a displaced anchor, then a run that turns, on 2–6
    /// friction rests with random μ, loads and, at some rests, lateral guide stops with
    /// clearance; the end anchored and displaced or free), solved from the state `check.rs`
    /// seeds. Every one must end in a state that satisfies the contact conditions. (With the
    /// old active-set iteration 72 of these 400 did not converge; now 396 converge directly
    /// and 4 through load increments.)
    #[test]
    fn random_lines_on_friction_rests_and_guides_all_converge() {
        let mut rng = Lcg(12345);
        let mut stepped = 0;
        for case in 0..400 {
            let m = 2 + (rng.next() * 5.0) as usize;
            let mut nodes = serde_json::Map::new();
            let mut elements = serde_json::Map::new();
            let mut supports = serde_json::Map::new();
            let mut loads = Vec::new();
            let mut gaps = Vec::new();
            let fixed = |id: usize, d: [f64; 3]| {
                json!({ "nodeId": id, "rx": true, "ry": true, "rz": true, "rrx": true, "rry": true, "rrz": true, "dx": d[0], "dy": d[1], "dz": d[2] })
            };
            let frame = |id: usize, i: usize, j: usize| {
                json!({ "id": id, "type": "frame", "nodeI": i, "nodeJ": j, "materialId": 1, "sectionId": 1 })
            };
            let h = 1.0 + 3.0 * rng.next();
            nodes.insert("1".into(), json!({ "id": 1, "x": 0.0, "y": 0.0, "z": 0.0 }));
            nodes.insert("2".into(), json!({ "id": 2, "x": 0.0, "y": 0.0, "z": h }));
            let anchor = [0.05 * (rng.next() - 0.5), 0.05 * (rng.next() - 0.5), 0.02 * (rng.next() - 0.5)];
            supports.insert("1".into(), fixed(1, anchor));
            elements.insert("1".into(), frame(1, 1, 2));
            let (mut prev, mut x, mut y) = (2, 0.0, 0.0);
            for k in 0..m {
                let id = 3 + k;
                let along_x = k < m / 2 + 1;
                let step = 2.0 + 4.0 * rng.next();
                if along_x { x += step } else { y += step }
                nodes.insert(id.to_string(), json!({ "id": id, "x": x, "y": y, "z": h }));
                elements.insert(id.to_string(), frame(id, prev, id));
                let ground = 1000 + id;
                nodes.insert(ground.to_string(), json!({ "id": ground, "x": x, "y": y, "z": h }));
                supports.insert(ground.to_string(), fixed(ground, [0.0; 3]));
                let w = 0.5 + 10.0 * rng.next();
                let (fx, fy) = (4.0 * (rng.next() - 0.5), 4.0 * (rng.next() - 0.5));
                loads.push(json!({ "type": "nodal", "data": { "nodeId": id, "fx": fx, "fy": fy, "fz": -w, "mx": 0.0, "my": 0.0, "mz": 0.0 } }));
                let (run, lat) = if along_x { ([1.0, 0.0, 0.0], [0.0, 1.0, 0.0]) } else { ([0.0, 1.0, 0.0], [1.0, 0.0, 0.0]) };
                let mut rest = friction_rest(gaps.len() + 1, ground, id, 0.1 + 0.5 * rng.next());
                rest.frame = Some([[0.0, 0.0, 1.0], run, lat]);
                gaps.push(rest);
                if rng.next() < 0.4 {
                    let clearance = 0.01 * rng.next();
                    for side in [lat, lat.map(|c: f64| -c)] {
                        gaps.push(GapElement {
                            id: gaps.len() + 1,
                            node_i: ground,
                            node_j: id,
                            direction: if along_x { 1 } else { 0 },
                            initial_gap: clearance,
                            stiffness: K_GAP,
                            friction: None,
                            friction_direction: None,
                            friction_direction_2: None,
                            friction_coefficient: None,
                            frame: Some([side, run, [0.0, 0.0, 1.0]]),
                        });
                    }
                }
                prev = id;
            }
            if rng.next() < 0.5 {
                let d = [0.03 * (rng.next() - 0.5), 0.03 * (rng.next() - 0.5), 0.0];
                supports.insert(prev.to_string(), fixed(prev, d));
            }
            let solver: SolverInput3D = serde_json::from_value(json!({
                "nodes": nodes,
                "materials": { "1": { "id": 1, "e": 200000.0, "nu": 0.3 } },
                "sections": { "1": { "id": 1, "a": 5.4e-3, "iy": 1.17e-5, "iz": 1.17e-5, "j": 2.34e-5 } },
                "elements": elements,
                "supports": supports,
                "loads": loads
            }))
            .expect("valid test model");
            let initial_state = ContactState {
                gaps: gaps
                    .iter()
                    .map(|g| GapStateEntry { id: g.id, closed: g.direction == 2 && g.initial_gap == 0.0, ..Default::default() })
                    .collect(),
            };
            let res = solve_contact_3d(&ContactInput3D {
                solver,
                gap_elements: gaps,
                max_iter: Some(60),
                tolerance: Some(1e-7),
                max_flips: None,
                initial_state: Some(initial_state),
                freeze_state: false,
                settle_gaps: Vec::new(),
                certify: false,
            })
            .expect("contact solve");
            assert!(res.converged, "case {case}: {:?}", res.diagnostics);
            stepped += res.diagnostics.iter().any(|d| d.contains("load increments")) as usize;
        }
        assert!(stepped <= 8, "{stepped} cases needed load increments");
    }

    /// Long horizontal lines (40 to 120 spans) on friction rests with μ = 0.6 and no guides,
    /// turning every few spans between two anchors, cooled by up to 40 °C or heated by up to 20 °C: most
    /// rests slide, and the runs between them are close to a mechanism. (With a watchdog that
    /// took the full Newton step, 9 of these 80 did not converge; with 60 iterations, 13.)
    #[test]
    fn long_lines_on_many_sliding_rests_converge() {
        let mut rng = Lcg(2024);
        let mut failed = Vec::new();
        for case in 0..80 {
            let m = 40 + (rng.next() * 80.0) as usize;
            let dt = -40.0 + 60.0 * rng.next();
            let mut nodes = serde_json::Map::new();
            let mut elements = serde_json::Map::new();
            let mut supports = serde_json::Map::new();
            let mut loads = Vec::new();
            let mut gaps = Vec::new();
            let fixed = |id: usize, d: [f64; 3]| {
                json!({ "nodeId": id, "rx": true, "ry": true, "rz": true, "rrx": true, "rry": true, "rrz": true, "dx": d[0], "dy": d[1], "dz": d[2] })
            };
            nodes.insert("1".into(), json!({ "id": 1, "x": 0.0, "y": 0.0, "z": 0.0 }));
            supports.insert("1".into(), fixed(1, [0.0; 3]));
            let (mut prev, mut x, mut y, mut along_x, mut left) = (1, 0.0, 0.0, true, 0);
            for k in 0..m {
                let id = 2 + k;
                if left == 0 {
                    along_x = !along_x;
                    left = 3 + (rng.next() * 8.0) as usize;
                }
                left -= 1;
                let step = 3.0 + 3.0 * rng.next();
                let sign = if rng.next() < 0.8 { 1.0 } else { -1.0 };
                if along_x { x += sign * step } else { y += sign * step }
                nodes.insert(id.to_string(), json!({ "id": id, "x": x, "y": y, "z": 0.0 }));
                elements.insert(id.to_string(), json!({ "id": id, "type": "frame", "nodeI": prev, "nodeJ": id, "materialId": 1, "sectionId": 1 }));
                loads.push(json!({ "type": "thermal", "data": { "elementId": id, "dtUniform": dt, "dtGradientY": 0.0, "dtGradientZ": 0.0, "alpha": 1.2e-5 } }));
                prev = id;
                if k + 1 == m {
                    break;
                }
                let ground = 1000 + id;
                nodes.insert(ground.to_string(), json!({ "id": ground, "x": x, "y": y, "z": 0.0 }));
                supports.insert(ground.to_string(), fixed(ground, [0.0; 3]));
                loads.push(json!({ "type": "nodal", "data": { "nodeId": id, "fx": 0.0, "fy": 0.0, "fz": -(2.0 + 4.0 * rng.next()), "mx": 0.0, "my": 0.0, "mz": 0.0 } }));
                gaps.push(friction_rest(gaps.len() + 1, ground, id, 0.6));
            }
            supports.insert(prev.to_string(), fixed(prev, [0.0; 3]));
            let solver: SolverInput3D = serde_json::from_value(json!({
                "nodes": nodes,
                "materials": { "1": { "id": 1, "e": 200000.0, "nu": 0.3 } },
                "sections": { "1": { "id": 1, "a": 5.4e-3, "iy": 1.17e-5, "iz": 1.17e-5, "j": 2.34e-5 } },
                "elements": elements,
                "supports": supports,
                "loads": loads
            }))
            .expect("valid test model");
            let initial_state = ContactState {
                gaps: gaps.iter().map(|g| GapStateEntry { id: g.id, closed: true, ..Default::default() }).collect(),
            };
            let max_iter = contact_max_iter(gaps.len());
            let res = solve_contact_3d(&ContactInput3D {
                solver,
                gap_elements: gaps,
                max_iter: Some(max_iter),
                tolerance: Some(1e-7),
                max_flips: None,
                initial_state: Some(initial_state),
                freeze_state: false,
                settle_gaps: Vec::new(),
                certify: false,
            })
            .expect("contact solve");
            if !res.converged {
                failed.push((case, m));
            }
        }
        assert!(failed.is_empty(), "not converged (case, spans): {failed:?}");
    }

    fn scalar_product(c: &[f64], h: &[f64]) -> Vec<f64> {
        let n = h.len();
        (0..n)
            .map(|row| (0..n).map(|col| c[row * n + col] * h[col]).sum())
            .collect()
    }

    #[test]
    fn compliance_product_keeps_every_bit_of_each_row() {
        let mut rng = Lcg(12345);
        for n in [0, 3, 6, 9, 24, 81, 603] {
            let mut c: Vec<_> = (0..n * n).map(|_| rng.next() - 0.5).collect();
            let h: Vec<_> = (0..n).map(|_| rng.next() - 0.5).collect();
            // All negative zero products in the first row exercise the sum's sign.
            for (v, &force) in c.iter_mut().zip(&h) {
                *v = 0.0_f64.copysign(-force);
            }
            let got = compliance_product(&c, &h);
            let expected = scalar_product(&c, &h);
            assert_eq!(got.len(), n);
            for (x, y) in got.iter().zip(expected) {
                assert_eq!(x.to_bits(), y.to_bits(), "n = {n}");
            }
        }
    }

    #[test]
    #[ignore = "release microbenchmark"]
    fn time_compliance_product() {
        use std::{hint::black_box, time::Instant};
        let mut rng = Lcg(12345);
        for n in [546, 1182, 1350] {
            let c: Vec<_> = (0..n * n).map(|_| rng.next() - 0.5).collect();
            let h: Vec<_> = (0..n).map(|_| rng.next() - 0.5).collect();
            let time = |product: fn(&[f64], &[f64]) -> Vec<f64>| {
                let start = Instant::now();
                for _ in 0..100 {
                    black_box(product(black_box(&c), black_box(&h)));
                }
                start.elapsed() / 100
            };
            assert_eq!(scalar_product(&c, &h), compliance_product(&c, &h));
            eprintln!("n={n} scalar {:?}, batched {:?}", time(scalar_product), time(compliance_product));
        }
    }

    /// By hand for one sliding rest with a diagonal flexibility: the replay keeps the normal
    /// spring, so only the friction reference springs separate `e` from the shift.
    #[test]
    fn condensed_defect_removes_only_the_springs_the_replay_lacks() {
        let (mu, c) = (0.3, 2e-7);
        let sys = Condensed {
            compare_steps: false,
            blocks: blocks::Blocks::default(),
            n: 3,
            u0: vec![0.0; 3],
            c: vec![c, 0.0, 0.0, 0.0, c, 0.0, 0.0, 0.0, c],
            node: vec![0],
            ground: vec![[0.0; 3]],
            kref: vec![[[mu * K_GAP, 0.0, 0.0], [0.0, mu * K_GAP, 0.0], [0.0, 0.0, K_GAP]]],
        };
        let springs = [Spring { gap_index: 0, pipe: 2, v: [0.0, 0.0, 1.0], k: K_GAP, offset: 0.0 }];
        let e = [3e-9, -2e-9, 5e-10];
        let shift = condensed_defect(&sys, &springs, &e);
        let slide = 1.0 - c * mu * K_GAP;
        for (got, want) in shift.iter().zip([slide * e[0], slide * e[1], e[2]]) {
            assert!((got - want).abs() <= 1e-22, "{got} vs {want}");
        }
    }

    /// With an error in the condensed equations the first full check refuses the state. The
    /// correction must recover the solution, forces and slip history of the clean solve.
    #[test]
    fn a_small_condensed_error_is_corrected_to_the_same_solution_and_history() {
        for (dx, w, fx) in [(0.05, 5.0, 5.0), (0.1, 5.0, 0.0), (0.1, 1.0, 0.0)] {
            let input = l_frame_input(dx, w, fx, 0.3);
            let clean = solve_contact_3d(&input).expect("contact solve");
            assert!(clean.converged && !clean.diagnostics.iter().any(|d| d.contains("displacement correction")));
            assert!(clean.state.gaps.iter().any(|g| g.slip != 0.0), "the case must slide");
            let fixed = solve_with_defect(&input, 3e-11);
            let case = format!("dx {dx}, w {w}, fx {fx}: {:?}", fixed.diagnostics);
            assert!(fixed.converged, "{case}");
            assert!(fixed.diagnostics.iter().any(|d| d.contains("displacement correction")), "{case}");
            assert!(fixed.residual.normal_kn <= 1e-6 && fixed.residual.friction_kn <= 1e-6, "{case}");
            for (gi, (ground, pipe)) in [(103, 3), (104, 4)].into_iter().enumerate() {
                rest_conditions(&fixed, ground, pipe, 0.3).unwrap_or_else(|e| panic!("{case}: {e}"));
                let (a, b) = (reaction(&clean, ground), reaction(&fixed, ground));
                assert!(a.iter().zip(b).all(|(a, b)| (a - b).abs() <= 1e-6), "{case}: {a:?} vs {b:?}");
                // The reported friction is the reaction, not a leftover of the refused state.
                let info = &fixed.gap_status[gi];
                assert!((info.friction_force.hypot(info.friction_force_2) - b[0].hypot(b[1])).abs() <= 1e-9, "{case}");
                let (a, b) = (&clean.state.gaps[gi], &fixed.state.gaps[gi]);
                assert_eq!(a.closed, b.closed, "{case}");
                for (a, b) in [(a.slip, b.slip), (a.slip_2, b.slip_2), (a.slip_offset, b.slip_offset), (a.slip_offset_2, b.slip_offset_2)] {
                    assert!((a - b).abs() <= 1e-9, "{case}: {a} vs {b}");
                }
            }
        }
    }

    /// The refusal must stand when the equations differ by more than the solve tolerance, and
    /// when a soft direction amplifies a smaller error past the allowed change in motion.
    #[test]
    fn a_large_condensed_error_is_still_refused() {
        for defect in [1e-5, 1e-9] {
            let res = solve_with_defect(&l_frame_input(0.05, 5.0, 5.0, 0.3), defect);
            assert!(!res.converged && !res.residual.violating_gaps.is_empty(), "{:?}", res.diagnostics);
            assert!(!res.diagnostics.iter().any(|d| d.contains("displacement correction")), "{:?}", res.diagnostics);
        }
    }
}
