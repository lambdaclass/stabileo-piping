//! Piping support contact: one-way gaps with Coulomb friction, solved on top of
//! Stabileo's public linear 3D solver (`dedaliano_engine::solver::linear::solve_3d`).
//!
//! A piping rest, guide or line stop is a set of one-way gaps between a fixed
//! "ground" node and the pipe node. Each gap holds the pipe along its normal once
//! the relative displacement closes its initial clearance, and may carry Coulomb
//! friction along one or two directions in the plane across the normal.
//!
//! The iteration is the classic active-set / fixed-point scheme (the same one
//! the piping fork of the Stabileo engine used, so results agree with it):
//! every pass solves the model in its current contact state and updates each
//! gap's status (open / closed) and slip (stuck / sliding along a direction),
//! until nothing changes. A gap that keeps flipping past `max_flips` is frozen.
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

use dedaliano_engine::certify::forces::{force_bounds_3d, ForceBound3D};
use dedaliano_engine::certify::{certify_linear_3d, Certificate};
use dedaliano_engine::linalg::sparse::CscMatrix;
use dedaliano_engine::linalg::sparse_chol::{numeric_cholesky, sparse_cholesky_solve, symbolic_cholesky, SymbolicCholesky};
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
    fn normal(&self) -> [f64; 3] {
        match self.frame {
            Some(f) => f[0],
            None => axis(self.direction),
        }
    }

    fn friction_axes(&self) -> (Option<[f64; 3]>, Option<[f64; 3]>) {
        match self.frame {
            Some(f) => (Some(f[1]), Some(f[2])),
            None => (
                self.friction_direction.map(axis),
                self.friction_direction_2.map(axis),
            ),
        }
    }

    fn mu(&self) -> Option<f64> {
        self.friction.or(self.friction_coefficient)
    }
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
    /// The status stopped flipping because it hit `max_flips`.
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
/// `μN` at the certified solution. Held gaps (`freeze_state`) are held on purpose and not
/// checked. Nothing here claims the contact solution is unique.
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
    /// Gaps held on purpose (`freeze_state`) and therefore not checked.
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
    Ok((solve_3d(&model)?, spring_nodes))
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
    for l in slides {
        if l.f.iter().all(|c| *c == 0.0) {
            continue;
        }
        model.loads.push(SolverLoad3D::Nodal(SolverNodalLoad3D {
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
    (model, spring_nodes)
}

/// Fast inner solve for the contact iteration. The base model's free stiffness is assembled
/// once; each pass only adds its gap springs (`k·v·vᵀ` on the pipe node's translations) and
/// refactors on the same sparsity pattern. The iteration only needs the pipe translations;
/// the reported results always come from a full `solve_3d` of the final state.
///
/// Built only for models it reproduces exactly: no constraints, no inclined supports, no
/// curved beams. Returns `None` from [`FastBase::solve`] when the factorization fails, and the
/// caller then falls back to the full solve.
struct FastBase {
    nf: usize,
    base_values: Vec<f64>,
    work: CscMatrix,
    sym: Rc<SymbolicCholesky>,
    rhs0: Vec<f64>,
    u_r: Vec<f64>,
    /// Global DOFs of every node's translations.
    node_dofs: Vec<(usize, [usize; 3])>,
    /// Per gap pipe node: its translational DOFs and, for each free lower-triangle pair, the
    /// index of that entry in the CSC values.
    pipe_slots: HashMap<usize, PipeSlots>,
}

/// A pipe node's translational DOFs and the CSC value index of each free lower-triangle pair.
type PipeSlots = ([usize; 3], [[Option<usize>; 3]; 3]);

impl FastBase {
    fn build(prep: &Prepared, gaps: &[GapElement]) -> Option<FastBase> {
        let base = &prep.base;
        if !base.constraints.is_empty()
            || !base.curved_beams.is_empty()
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
        let rhs0: Vec<f64> = (0..nf).map(|i| asm.f[i] - kfr_ur[i]).collect();

        // The free stiffness plus explicit zeros on every gap pipe node's translational block,
        // so all spring states share one sparsity pattern.
        let k = &asm.k_ff;
        let mut rows = Vec::with_capacity(k.values.len());
        let mut cols = Vec::with_capacity(k.values.len());
        let mut vals = Vec::with_capacity(k.values.len());
        for j in 0..k.n {
            for p in k.col_ptr[j]..k.col_ptr[j + 1] {
                rows.push(k.row_idx[p]);
                cols.push(j);
                vals.push(k.values[p]);
            }
        }
        let tdofs = |node: usize| -> Option<[usize; 3]> {
            Some([
                *dof.map.get(&(node, 0))?,
                *dof.map.get(&(node, 1))?,
                *dof.map.get(&(node, 2))?,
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
        let node_dofs = prep
            .pipe_pos
            .keys()
            .map(|&id| tdofs(id).map(|d| (id, d)))
            .collect::<Option<Vec<_>>>()?;
        let sym = Rc::new(symbolic_cholesky(&work));
        Some(FastBase {
            nf,
            base_values: work.values.clone(),
            work,
            sym,
            rhs0,
            u_r,
            node_dofs,
            pipe_slots,
        })
    }

    fn solve(
        &mut self,
        prep: &Prepared,
        gaps: &[GapElement],
        springs: &[Spring],
        slides: &[SlideLoad],
    ) -> Option<HashMap<usize, [f64; 3]>> {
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
        let num = numeric_cholesky(&self.sym, &self.work)?;
        let x = sparse_cholesky_solve(&num, &rhs);
        if x.iter().any(|v| !v.is_finite()) {
            return None;
        }
        let value = |g: usize| if g < nf { x[g] } else { self.u_r[g - nf] };
        Some(
            self.node_dofs
                .iter()
                .map(|(id, d)| (*id, [value(d[0]), value(d[1]), value(d[2])]))
                .collect(),
        )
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

/// Mutable iteration state of every gap.
struct GapIter {
    closed: Vec<bool>,
    flips: Vec<usize>,
    slip: Vec<f64>,
    slip_2: Vec<f64>,
    offset: Vec<f64>,
    offset_2: Vec<f64>,
}

/// Solve a piping model with one-way support gaps and Coulomb friction.
pub fn solve_contact_3d(input: &ContactInput3D) -> Result<ContactResult3D, String> {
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
        });
    }
    let prep = prepare(input)?;
    let max_iter = input.max_iter.unwrap_or(30);
    let max_flips = input.max_flips.unwrap_or(4);
    let tol = input.tolerance.unwrap_or(1e-9);
    let frozen_mode = input.freeze_state;
    let held: Vec<bool> = gaps
        .iter()
        .map(|g| frozen_mode && !input.settle_gaps.contains(&g.id))
        .collect();
    let ng = gaps.len();

    let mut st = GapIter {
        closed: vec![false; ng],
        flips: vec![0; ng],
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
    let mut u: HashMap<usize, [f64; 3]> = HashMap::new();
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

    let build = |st: &GapIter, u: &HashMap<usize, [f64; 3]>| -> (Vec<Spring>, Vec<SlideLoad>) {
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

    let mut fast = FastBase::build(&prep, gaps);
    let mut frozen_gaps = vec![false; ng];
    let mut converged = false;
    let mut iterations = 0;

    for iter in 0..max_iter {
        iterations += 1;
        let (springs, slides) = build(&st, &u);
        let next = match fast.as_mut().and_then(|f| f.solve(&prep, gaps, &springs, &slides)) {
            Some(next) => next,
            None => {
                fast = None;
                read_u(&solve_state(&prep, gaps, &springs, &slides)?.0)
            }
        };
        let u_prev = std::mem::replace(&mut u, next);
        let max_delta = u
            .iter()
            .map(|(id, a)| {
                let b = u_prev.get(id).copied().unwrap_or([0.0; 3]);
                (0..3).map(|k| (a[k] - b[k]).abs()).fold(0.0_f64, f64::max)
            })
            .fold(0.0_f64, f64::max);

        let mut any_change = false;
        let contacts_moving = gaps.iter().enumerate().any(|(gi, g)| {
            !held[gi] && st.flips[gi] <= max_flips && (rel(gi, g.normal(), &u) < -g.initial_gap) != st.closed[gi]
        });
        for (gi, g) in gaps.iter().enumerate() {
            let bore = st.closed[gi] && !contacts_moving;
            let new_closed = rel(gi, g.normal(), &u) < -g.initial_gap;
            if !held[gi] && st.closed[gi] != new_closed {
                st.flips[gi] += 1;
                if st.flips[gi] <= max_flips {
                    any_change = true;
                    st.closed[gi] = new_closed;
                }
            }
            let (first, second) = g.friction_axes();
            let friction = g.mu().zip(first);
            if let (Some((mu, a)), Some(b)) = (friction, second) {
                let (s1, s2) = if st.closed[gi] && bore {
                    slip_return_map_2(
                        mu * g.stiffness * (rel(gi, a, &u) - st.offset[gi]),
                        mu * g.stiffness * (rel(gi, b, &u) - st.offset_2[gi]),
                        mu * normal_force(gi, &u),
                        !(st.slip[gi] == 0.0 && st.slip_2[gi] == 0.0),
                    )
                } else if st.closed[gi] {
                    (st.slip[gi], st.slip_2[gi])
                } else {
                    (0.0, 0.0)
                };
                let was_stuck = st.slip[gi] == 0.0 && st.slip_2[gi] == 0.0;
                let unloading = !was_stuck && s1 * st.slip[gi] + s2 * st.slip_2[gi] < 0.0;
                let (s1, s2) = if unloading { (0.0, 0.0) } else { (s1, s2) };
                let now_stuck = s1 == 0.0 && s2 == 0.0;
                let flipped = was_stuck != now_stuck;
                let turned = (s1 - st.slip[gi]).abs() > SLIP_DIRECTION_TOL
                    || (s2 - st.slip_2[gi]).abs() > SLIP_DIRECTION_TOL;
                if !held[gi] && (flipped || turned) && st.flips[gi] <= max_flips {
                    if flipped {
                        st.flips[gi] += 1;
                    }
                    any_change = true;
                    st.slip[gi] = s1;
                    st.slip_2[gi] = s2;
                }
                // A sliding load is μ·N of the iterate it was built from: while N still
                // moves, the applied friction is not μ·N yet, so the iteration has not
                // converged (same test as the one-direction branch below).
                if !held[gi]
                    && st.closed[gi]
                    && !(st.slip[gi] == 0.0 && st.slip_2[gi] == 0.0)
                    && (normal_force(gi, &u) - normal_force(gi, &u_prev)).abs() > tol * g.stiffness
                {
                    any_change = true;
                }
                continue;
            }
            let slip = match (st.closed[gi], friction) {
                (true, Some((mu, a))) => slip_return_map(
                    mu * g.stiffness * (rel(gi, a, &u) - st.offset[gi]),
                    mu * normal_force(gi, &u),
                    st.slip[gi] != 0.0,
                ),
                _ => 0.0,
            };
            if !held[gi] && slip != st.slip[gi] && st.flips[gi] <= max_flips {
                st.flips[gi] += 1;
                any_change = true;
                st.slip[gi] = slip;
            }
            if !held[gi] && st.slip[gi] != 0.0 {
                if let Some((_, a)) = friction {
                    let normal = normal_force(gi, &u);
                    let moved = rel(gi, a, &u) - st.slip[gi] * normal / g.stiffness;
                    if (normal - normal_force(gi, &u_prev)).abs() > tol * g.stiffness {
                        any_change = true;
                    } else if (moved - st.offset[gi]).abs() > tol {
                        any_change = true;
                        st.offset[gi] = moved;
                    }
                }
            }
        }
        for (was, &f) in frozen_gaps.iter_mut().zip(&st.flips) {
            *was |= f > max_flips;
        }
        if frozen_mode {
            if iter > 0 && max_delta < tol && !any_change {
                converged = true;
                break;
            }
        } else if !any_change && iter > 0 {
            converged = true;
            break;
        }
    }

    // Final solve in the final state.
    let (springs, slides) = build(&st, &u);
    let (model, spring_nodes) = state_model(&prep, gaps, &springs, &slides);
    let (raw, linear_cert) = if input.certify {
        match certify_linear_3d(&model) {
            Ok((raw, cert)) => (raw, Some(cert)),
            Err(e) => (solve_3d(&model)?, Some(Certificate::Uncertified { reason: e })),
        }
    } else {
        (solve_3d(&model)?, None)
    };
    let u_iter = std::mem::replace(&mut u, read_u(&raw));

    // A gap that hit `max_flips` stopped changing because it was frozen, not because the
    // contact state settled. If the final solution disagrees with the status it was frozen
    // in (open/closed, or stuck/sliding), that state was never a solution: not converged.
    let mut frozen_inconsistent = Vec::new();
    for (gi, g) in gaps.iter().enumerate() {
        if !frozen_gaps[gi] || held[gi] {
            continue;
        }
        let would_close = rel(gi, g.normal(), &u) < -g.initial_gap;
        let mut consistent = would_close == st.closed[gi];
        let (first, second) = g.friction_axes();
        if consistent && st.closed[gi] {
            if let (Some(mu), Some(a)) = (g.mu(), first) {
                let stuck = st.slip[gi] == 0.0 && st.slip_2[gi] == 0.0;
                let would_stick = match second {
                    Some(b) => {
                        let (s1, s2) = slip_return_map_2(
                            mu * g.stiffness * (rel(gi, a, &u) - st.offset[gi]),
                            mu * g.stiffness * (rel(gi, b, &u) - st.offset_2[gi]),
                            mu * normal_force(gi, &u),
                            !stuck,
                        );
                        s1 == 0.0 && s2 == 0.0
                    }
                    None => {
                        slip_return_map(
                            mu * g.stiffness * (rel(gi, a, &u) - st.offset[gi]),
                            mu * normal_force(gi, &u),
                            !stuck,
                        ) == 0.0
                    }
                };
                consistent = would_stick == stuck;
            }
        }
        if !consistent {
            frozen_inconsistent.push(g.id);
        }
    }
    if !frozen_inconsistent.is_empty() {
        converged = false;
    }

    let certificate = linear_cert.map(|linear| {
        let Some(b) = linear.abs_bound() else {
            return ContactCertificate {
                linear,
                force_bounds: Vec::new(),
                state_confirmed: false,
                unconfirmed_gaps: gaps.iter().map(|g| g.id).collect(),
                min_margin: f64::NEG_INFINITY,
                sliding_residual: f64::INFINITY,
                held_gaps: held.iter().filter(|h| **h).count(),
            };
        };
        let mut unconfirmed = Vec::new();
        let mut min_margin = f64::INFINITY;
        let mut sliding_residual = 0.0_f64;
        for (gi, g) in gaps.iter().enumerate() {
            if held[gi] {
                continue;
            }
            let k = g.stiffness;
            let penetration = -rel(gi, g.normal(), &u) - g.initial_gap;
            let mut margin = if st.closed[gi] { penetration - b } else { -penetration - b };
            let (first, second) = g.friction_axes();
            if let (true, Some(mu), Some(a)) = (st.closed[gi], g.mu(), first) {
                let n = k * penetration;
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
                    sliding_residual = sliding_residual.max(mu * ((n_used - n).abs() + k * b));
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
            held_gaps: held.iter().filter(|h| **h).count(),
        }
    });

    let mut diagnostics = Vec::new();
    for (gi, g) in gaps.iter().enumerate() {
        let flips = st.flips[gi];
        if flips >= 2 || flips > max_flips {
            diagnostics.push(format!(
                "Gap element {} (nodes {}-{}): {} status oscillations in contact iteration",
                g.id, g.node_i, g.node_j, flips
            ));
            if flips > max_flips {
                diagnostics.push(format!(
                    "  -> Gap {} exceeded max_flips={}, status was frozen. Consider increasing penalty stiffness.",
                    g.id, max_flips
                ));
            }
        }
    }
    if !frozen_inconsistent.is_empty() {
        diagnostics.push(format!(
            "Contact not converged: frozen gap(s) {:?} disagree with the final solution.",
            frozen_inconsistent
        ));
    }
    if diagnostics.is_empty() {
        diagnostics.push("No contact oscillations detected.".into());
    }
    if frozen_mode {
        for (gi, g) in gaps.iter().enumerate() {
            if !held[gi] {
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
            let ff = |axis: Option<[f64; 3]>, slip: f64, offset: f64| match (closed, g.mu(), axis) {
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
                frozen: frozen_gaps[gi],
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
                let (offset, offset_2) = match (first, second) {
                    (Some(a), Some(b)) if sliding => {
                        let normal = normal_force(gi, &u);
                        (
                            rel(gi, a, &u) - st.slip[gi] * normal / g.stiffness,
                            rel(gi, b, &u) - st.slip_2[gi] * normal / g.stiffness,
                        )
                    }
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

    Ok(ContactResult3D {
        results,
        iterations,
        converged,
        gap_status,
        diagnostics,
        state,
        certificate,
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

    /// A gap whose status stops changing because it hit `max_flips` is not a converged
    /// contact state: the solve must say so instead of reporting `converged`.
    #[test]
    fn a_gap_frozen_by_max_flips_is_not_converged() {
        let res = solve_contact_3d(&ContactInput3D {
            solver: cantilever(0.0, 0.0, -10.0),
            gap_elements: vec![rest(None)],
            max_iter: Some(60),
            tolerance: Some(1e-9),
            max_flips: Some(0),
            initial_state: None,
            freeze_state: false,
            settle_gaps: Vec::new(),
            certify: false,
        })
        .expect("contact solve");
        assert!(res.gap_status[0].frozen, "test premise: the gap must freeze");
        assert!(!res.converged, "a frozen gap was reported converged");
        assert!(res.diagnostics.iter().any(|d| d.contains("not converged")));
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
        for d in full.displacements.iter().filter(|d| prep.pipe_pos.contains_key(&d.node_id)) {
            let f = u_fast[&d.node_id];
            for (a, b) in f.iter().zip([d.ux, d.uy, d.uz]) {
                assert!((a - b).abs() <= 1e-9 * b.abs().max(1e-6), "node {}: fast {a} vs full {b}", d.node_id);
            }
        }
    }
}
