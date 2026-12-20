//! Experimental load-dependent Ritz enrichment for support reaction histories (Dynamics 10).
//!
//! Diagnostic only. Nothing here is called by [`super::transient::solve`], and no default,
//! verification flag or approval depends on it. See docs/CORE_10_DYNAMICS.md.
//!
//! A [`RitzModel`] holds the modal solver input of one condition. From it:
//! - [`RitzModel::ritz`] keeps the production Lanczos modes and appends blocks of
//!   `K⁻¹ B, (K⁻¹ M) K⁻¹ B, …` for the fixed load directions `B`, using only sparse static
//!   solves and mass products. A Rayleigh–Ritz projection then gives decoupled coordinates.
//! - [`RitzModel::complete`] builds an independent dense reference with every free mode, from
//!   the flexibility matrix (one static solve per free DOF) and its own eigensolver.
//!
//! Both feed [`reaction_history`], which integrates each coordinate and recovers the
//! simultaneous support reactions `K_rf Ψ q + M_rf Ψ (p − Ω² q)` at interval midpoints, as the
//! production transient does. Units follow the transient: modes have unit mass in kg, loads
//! are in N, reactions in kN and kN·m.
use super::transient::LoadModeCheck;
use super::*;
use std::sync::Arc;

/// One fixed force direction at a pipe node. Unit vectors are not required.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadChannel {
    pub node_id: NodeId,
    pub axis: [f64; 3],
}

/// Piecewise linear force in N along its channel's axis, constant after the last knot.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadHistory {
    pub knots_s: Vec<f64>,
    pub force_n: Vec<f64>,
}

impl LoadHistory {
    /// Force in N at `t`, held constant outside the knots.
    pub fn at(&self, t: f64) -> f64 {
        let k = &self.knots_s;
        if t <= k[0] {
            return self.force_n[0];
        }
        let i = k.partition_point(|&x| x <= t);
        if i == k.len() {
            return self.force_n[i - 1];
        }
        let r = (t - k[i - 1]) / (k[i] - k[i - 1]);
        self.force_n[i - 1] + r * (self.force_n[i] - self.force_n[i - 1])
    }
}

/// Time integration of each decoupled coordinate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Integration {
    /// Exact response to piecewise linear loads, sampled at interval midpoints.
    Analytical,
    /// Average acceleration Newmark with `substeps` per output interval. One substep
    /// averages adjacent endpoint states, as the production transient does. An even count
    /// samples the midpoint state directly.
    Newmark { substeps: usize },
}

/// Decoupled coordinates with everything needed to recover support reactions.
#[derive(Debug, Clone)]
pub struct ReactionBasis {
    // Two models may share support rows and mode counts while having different
    // stiffness, mass or forcing. Only compare successive bases from one build.
    model_id: Arc<()>,
    /// Circular frequencies in rad/s, ascending.
    pub omega: Vec<f64>,
    /// Per coordinate, ψᵀ along each channel's unit axis.
    participation: Vec<Vec<f64>>,
    /// Per coordinate, K_rf ψ on the reaction rows in kN.
    stiffness_rows: Vec<Vec<f64>>,
    /// Per coordinate, M_rf ψ on the reaction rows (zero on non-restrained rows).
    mass_rows: Vec<Vec<f64>>,
    /// Output support node and component (0..6) for each reaction row.
    rows: Vec<(NodeId, usize)>,
    /// Part of the next Krylov block left outside the space, per coordinate. Only for an
    /// enriched basis with at least one block.
    residual: Option<Residual>,
    /// `[retained modes, Ritz blocks]` of an enriched basis.
    enrichment: Option<[usize; 2]>,
}

/// For each coordinate ψ, the component of `K⁻¹ M ψ` that is M-orthogonal to the space.
/// Only the last accepted block contributes: earlier images lie in the space by construction.
#[derive(Debug, Clone)]
struct Residual {
    /// K_rf (I − P) K⁻¹ M ψ in kN per unit coordinate acceleration.
    rows: Vec<Vec<f64>>,
    /// ω² ‖(I − P) K⁻¹ M ψ‖_M, dimensionless. The out-of-space part of the Ritz pair residual
    /// ‖K⁻¹(K ψ − ω² M ψ)‖_M, hence a lower bound of it.
    pair: Vec<f64>,
}

impl ReactionBasis {
    pub fn len(&self) -> usize {
        self.omega.len()
    }

    pub fn is_empty(&self) -> bool {
        self.omega.is_empty()
    }

    pub fn highest_hz(&self) -> f64 {
        self.omega.last().copied().unwrap_or(0.) / (2. * PI)
    }

    /// Out-of-space Ritz pair residuals `ω² ‖(I − P) K⁻¹ M ψ‖_M`, ascending with the
    /// frequencies. `None` for the complete basis, a truncation, or zero Ritz blocks.
    pub fn pair_residuals(&self) -> Option<&[f64]> {
        self.residual.as_ref().map(|r| r.pair.as_slice())
    }

    /// The lowest `n` coordinates. For a complete basis this is the equal-size modal baseline.
    pub fn truncated(&self, n: usize) -> Self {
        let n = n.min(self.len());
        Self {
            model_id: self.model_id.clone(),
            omega: self.omega[..n].to_vec(),
            participation: self.participation[..n].to_vec(),
            stiffness_rows: self.stiffness_rows[..n].to_vec(),
            mass_rows: self.mass_rows[..n].to_vec(),
            rows: self.rows.clone(),
            residual: None,
            enrichment: None,
        }
    }

    /// Static reactions in kN for 1 kN on each channel, from the coordinates alone.
    fn static_reactions(&self, channels: usize) -> Vec<Vec<f64>> {
        (0..channels)
            .map(|c| {
                let mut r = vec![0.; self.rows.len()];
                for j in 0..self.len() {
                    let q = 1000. * self.participation[j][c] / self.omega[j].powi(2);
                    for (x, k) in r.iter_mut().zip(&self.stiffness_rows[j]) {
                        *x += k * q;
                    }
                }
                r
            })
            .collect()
    }
}

/// Checks made while building an enriched basis.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RitzDiagnostics {
    pub retained_modes: usize,
    pub ritz_vectors: usize,
    /// Largest |1000 xᵢᵀ M xⱼ − δᵢⱼ| over the orthonormalized basis.
    pub orthogonality_error: f64,
    /// Largest asymmetry of the projected stiffness relative to its largest entry.
    pub projection_asymmetry: f64,
    /// Largest |K⁻¹(ω² M φ) − φ| / |φ| over the production modes, in the mass norm.
    pub mode_residual: f64,
    /// Static reaction closure for 1 kN on each channel, relative to the largest static
    /// reaction component. Only zero when the space contains K⁻¹ B.
    pub static_closure_error: f64,
    pub highest_hz: f64,
    /// Largest difference between the cheap next-block residual and a direct static solve of
    /// `K⁻¹ M ψ` for sampled coordinates, relative to the direct image (mass norm and reaction
    /// rows). Measures what neglecting the earlier blocks' images costs. Zero without blocks.
    pub residual_cross_check: f64,
}

/// Checks made while building the dense complete basis.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompleteDiagnostics {
    pub free_dofs: usize,
    pub flexibility_asymmetry: f64,
    pub static_closure_error: f64,
    /// Largest relative difference between the production frequencies and the same
    /// number of lowest complete frequencies.
    pub production_frequency_error: f64,
    pub highest_hz: f64,
}

/// Simultaneous reactions at interval midpoints.
#[derive(Debug, Clone)]
pub struct ReactionHistory {
    pub times_s: Vec<f64>,
    pub nodes: Vec<NodeId>,
    /// `values[sample * nodes.len() + i]` = [Fx, Fy, Fz, Mx, My, Mz] at `nodes[i]`.
    pub values: Vec<[f64; 6]>,
}

/// Largest simultaneous vector difference at one support.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorError {
    /// The reference history's largest norm at this support.
    pub peak: f64,
    pub difference: f64,
    pub percent: f64,
    pub time_s: f64,
    /// Above the larger of 5% of `peak` and 1e-6.
    pub sensitive: bool,
    pub candidate: [f64; 3],
    pub reference: [f64; 3],
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnchorComparison {
    pub node_id: NodeId,
    pub force_kn: VectorError,
    pub moment_knm: VectorError,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReactionComparison {
    pub force_flags: usize,
    pub moment_flags: usize,
    pub max_force_percent: f64,
    pub max_force_node: NodeId,
    pub max_moment_percent: f64,
    pub max_moment_node: NodeId,
    pub check: LoadModeCheck,
    pub anchors: Vec<AnchorComparison>,
}

/// Prepared operators of one condition. Construction runs the production modal solver.
pub struct RitzModel {
    id: Arc<()>,
    prepared: PreparedStatic3D,
    dofs: DofNumbering,
    mass: dedaliano_engine::linalg::sparse::CscMatrix,
    raw: ModalResult3D,
    channels: Vec<LoadChannel>,
    /// Free DOF and unit axis component per channel.
    channel_dofs: Vec<Vec<(usize, f64)>>,
    /// Solver (node, component) of each reaction row.
    solver_rows: Vec<(usize, usize)>,
    rows: Vec<(NodeId, usize)>,
    pub warnings: Vec<String>,
}

/// Relative norm below which a new Krylov direction counts as dependent.
const RANK_TOLERANCE: f64 = 1e-10;
/// Largest free DOF count for the dense complete reference.
pub const MAX_DENSE_DOFS: usize = 4000;

impl RitzModel {
    pub fn build(
        net: &PipingNetwork,
        cond: &OperatingCondition,
        opts: &StressOptions,
        modal: &ModalOptions,
        channels: &[LoadChannel],
    ) -> Result<Self, String> {
        if channels.is_empty() {
            return Err("At least one load channel is required".into());
        }
        let (compiled, input, rho, raw, mut warnings) = run_modal_on(net, cond, opts, modal)?;
        summarize_modal(&raw, modal, compiled.span_mesh_limited, &mut warnings);
        if raw.modes.is_empty() {
            return Err("No modes to enrich".into());
        }
        let dofs = DofNumbering::build_3d(&input);
        let mass = assemble_mass_matrix_3d_sparse_block(&input, &dofs, &rho, dofs.n_total);
        let prepared = prepare_static_3d(&input)?;
        let mut channel_dofs = Vec::new();
        for c in channels {
            let norm = dot3(&c.axis, &c.axis).sqrt();
            if !norm.is_finite() || norm <= 0. {
                return Err(format!("Invalid axis on load channel at N{}", c.node_id));
            }
            let mut entries = Vec::new();
            for k in 0..3 {
                let Some(&idx) = dofs.map.get(&(c.node_id, k)) else {
                    return Err(format!(
                        "Load channel node N{} has no solver translation (unknown node or trimmed bend corner)",
                        c.node_id
                    ));
                };
                if c.axis[k] != 0. {
                    if idx >= dofs.n_free {
                        return Err(format!(
                            "Load channel at N{} acts on a restrained DOF",
                            c.node_id
                        ));
                    }
                    entries.push((idx, c.axis[k] / norm));
                }
            }
            channel_dofs.push(entries);
        }
        let mut model = Self {
            id: Arc::new(()),
            prepared,
            dofs,
            mass,
            raw,
            channels: channels.to_vec(),
            channel_dofs,
            solver_rows: Vec::new(),
            rows: Vec::new(),
            warnings,
        };
        // A unit load fixes the reaction rows reported by the engine.
        let probe = model.channel_load(0);
        let solved = model.prepared.solve_loads(&model.nodal_loads(&probe))?;
        let mut reactions = solved.reactions;
        reactions.sort_by_key(|r| r.node_id);
        for r in &reactions {
            let node = compiled
                .ground_to_pipe
                .get(&r.node_id)
                .copied()
                .unwrap_or(r.node_id);
            for k in 0..6 {
                model.solver_rows.push((r.node_id, k));
                model.rows.push((node, k));
            }
        }
        if model.rows.is_empty() {
            return Err("No support reactions to recover".into());
        }
        Ok(model)
    }

    pub fn free_dofs(&self) -> usize {
        self.dofs.n_free
    }

    pub fn production_modes(&self) -> usize {
        self.raw.modes.len()
    }

    pub fn channels(&self) -> &[LoadChannel] {
        &self.channels
    }

    fn channel_load(&self, c: usize) -> Vec<f64> {
        let mut f = vec![0.; self.dofs.n_total];
        for &(idx, a) in &self.channel_dofs[c] {
            f[idx] = a;
        }
        f
    }

    fn nodal_loads(&self, f: &[f64]) -> Vec<SolverLoad3D> {
        let at = |node, k| {
            self.dofs
                .map
                .get(&(node, k))
                .filter(|&&i| i < self.dofs.n_free)
                .map_or(0., |&i| f[i])
        };
        self.dofs
            .node_order
            .iter()
            .filter_map(|&node| {
                let v: [f64; 6] = std::array::from_fn(|k| at(node, k));
                v.iter()
                    .any(|x| *x != 0.)
                    .then_some(SolverLoad3D::Nodal(SolverNodalLoad3D {
                        node_id: node,
                        fx: v[0],
                        fy: v[1],
                        fz: v[2],
                        mx: v[3],
                        my: v[4],
                        mz: v[5],
                        bw: None,
                    }))
            })
            .collect()
    }

    /// Displacements (all DOFs) and reaction rows for nodal loads `f` in kN on free rows.
    fn static_solve(&self, f: &[f64]) -> Result<(Vec<f64>, Vec<f64>), String> {
        let res = self.prepared.solve_loads(&self.nodal_loads(f))?;
        let mut u = vec![0.; self.dofs.n_total];
        for d in &res.displacements {
            for (k, x) in [d.ux, d.uy, d.uz, d.rx, d.ry, d.rz].into_iter().enumerate() {
                if let Some(&i) = self.dofs.map.get(&(d.node_id, k)) {
                    if i < self.dofs.n_free {
                        u[i] = x;
                    }
                }
            }
        }
        let by_node: HashMap<_, _> = res
            .reactions
            .iter()
            .map(|r| (r.node_id, [r.fx, r.fy, r.fz, r.mx, r.my, r.mz]))
            .collect();
        let r = self
            .solver_rows
            .iter()
            .map(|(node, k)| by_node.get(node).map_or(0., |v| v[*k]))
            .collect();
        if u.iter().chain(&r).any(|x: &f64| !x.is_finite()) {
            return Err("Non-finite static solve".into());
        }
        Ok((u, r))
    }

    fn mass_rows_of(&self, mx: &[f64]) -> Vec<f64> {
        self.solver_rows
            .iter()
            .map(|key| match self.dofs.map.get(key) {
                Some(&i) if i >= self.dofs.n_free => mx[i],
                _ => 0.,
            })
            .collect()
    }

    fn projections(&self, x: &[f64]) -> Vec<f64> {
        self.channel_dofs
            .iter()
            .map(|entries| entries.iter().map(|&(i, a)| a * x[i]).sum())
            .collect()
    }

    /// Production modes followed by `blocks` Krylov blocks of K⁻¹ M on the load directions.
    /// Zero blocks gives the truncated production basis, re-diagonalized.
    pub fn ritz(&self, blocks: usize) -> Result<(ReactionBasis, RitzDiagnostics), String> {
        let nf = self.dofs.n_free;
        let free = |v: &mut Vec<f64>| v[nf..].iter_mut().for_each(|x| *x = 0.);
        let mut basis = Basis::default();
        let mut mode_residual: f64 = 0.;
        for (i, m) in self.raw.modes.iter().enumerate() {
            let mut phi = vec![0.; self.dofs.n_total];
            for d in &m.displacements {
                for (k, x) in [d.ux, d.uy, d.uz, d.rx, d.ry, d.rz].into_iter().enumerate() {
                    if let Some(&j) = self.dofs.map.get(&(d.node_id, k)) {
                        phi[j] = x;
                    }
                }
            }
            free(&mut phi);
            let mut kx = self.mass.sym_mat_vec(&phi);
            free(&mut kx);
            kx.iter_mut().for_each(|x| *x *= m.omega * m.omega);
            // Replace the shape by the exact static response to its own inertia load, so
            // the stiffness pair (x, Kx) holds to solver precision.
            let (x, r) = self.static_solve(&kx)?;
            let delta: Vec<_> = x.iter().zip(&phi).map(|(a, b)| a - b).collect();
            let size = self.mass_norm(&phi);
            if !(size > 0.) {
                return Err(format!("Production mode {} has no free motion", i + 1));
            }
            mode_residual = mode_residual.max(self.mass_norm(&delta) / size);
            basis
                .accept(self, x, kx, r)
                .map_err(|_| format!("Production mode {} duplicates an earlier one", i + 1))?;
        }
        let retained = basis.x.len();
        let statics: Vec<_> = (0..self.channels.len())
            .map(|c| {
                self.static_solve(&self.channel_load(c))
                    .map(|(x, r)| (x, self.channel_load(c), r))
            })
            .collect::<Result<_, _>>()?;
        let mut block: Vec<_> = statics.clone();
        let mut last_start = basis.x.len();
        for b in 0..blocks {
            let start = basis.x.len();
            for (x, kx, r) in block {
                basis.accept(self, x, kx, r).map_err(|_| {
                    format!("Dependent load directions in Ritz block {}: reduce the block count or remove a duplicate channel", b + 1)
                })?;
            }
            if basis.x.len() > nf {
                return Err("Requested space larger than the free model".into());
            }
            last_start = start;
            block = Vec::new();
            for i in start..basis.x.len() {
                let mut f = basis.mx[i].clone();
                free(&mut f);
                let (x, r) = self.static_solve(&f)?;
                block.push((x, f, r));
            }
        }
        // The images of the last block are computed anyway. They give the residual estimate.
        let next = (blocks > 0).then_some((last_start, block));
        let (mut reaction, mut diag) = basis.project(self, next)?;
        reaction.enrichment = Some([retained, blocks]);
        diag.retained_modes = retained;
        diag.ritz_vectors = basis.x.len() - retained;
        diag.mode_residual = mode_residual;
        diag.static_closure_error = closure_error(
            &reaction.static_reactions(self.channels.len()),
            &statics.iter().map(|s| s.2.clone()).collect::<Vec<_>>(),
        );
        Ok((reaction, diag))
    }

    fn mass_norm(&self, x: &[f64]) -> f64 {
        (1000. * dot(x, &self.mass.sym_mat_vec(x))).max(0.).sqrt()
    }

    /// Dense physical operators for small independent integration benchmarks.
    /// Each outer list is a column. Use the sparse mass product and unaveraged
    /// unit responses, without projection or the complete basis eigensolver.
    pub fn validation_operators(&self) -> Result<serde_json::Value, String> {
        let n = self.free_dofs();
        if n > 512 {
            return Err("Export limited to 512 free DOFs".into());
        }
        let mut f = vec![0.; self.dofs.n_total];
        let mut flexibility = Vec::new();
        let mut reactions = Vec::new();
        let mut mass = Vec::new();
        let mut coupling = Vec::new();
        for j in 0..n {
            f[j] = 1.;
            let (u, r) = self.static_solve(&f)?;
            let m = self.mass.sym_mat_vec(&f);
            flexibility.push(u[..n].to_vec());
            reactions.push(r);
            mass.push(m[..n].to_vec());
            coupling.push(self.mass_rows_of(&m));
            f[j] = 0.;
        }
        let channels: Vec<_> = (0..self.channels.len())
            .map(|c| self.channel_load(c)[..n].to_vec())
            .collect();
        Ok(
            serde_json::json!({"flexibility":flexibility,"reaction":reactions,"mass":mass,
            "coupling":coupling,"channels":channels,"rows":self.rows}),
        )
    }

    /// Every free mode from dense flexibility and mass. Costs one static solve per free DOF
    /// and O(n³) work. Independent of the production eigensolver.
    pub fn complete(&self) -> Result<(ReactionBasis, CompleteDiagnostics), String> {
        let n = self.dofs.n_free;
        if n > MAX_DENSE_DOFS {
            return Err(format!(
                "Dense reference limited to {MAX_DENSE_DOFS} free DOFs, model has {n}"
            ));
        }
        let nr = self.rows.len();
        // F = K_ff⁻¹ (m/kN) and R = K_rf K_ff⁻¹ from unit loads, column by column.
        let mut flex = vec![0.; n * n];
        let mut react = vec![0.; nr * n];
        let mut unit = vec![0.; self.dofs.n_total];
        for j in 0..n {
            unit[j] = 1.;
            let (u, r) = self.static_solve(&unit)?;
            unit[j] = 0.;
            for i in 0..n {
                flex[i * n + j] = u[i];
            }
            for i in 0..nr {
                react[i * n + j] = r[i];
            }
        }
        let mut scale: f64 = 0.;
        let mut asym: f64 = 0.;
        for i in 0..n {
            for j in 0..i {
                let (a, b) = (flex[i * n + j], flex[j * n + i]);
                asym = asym.max((a - b).abs());
                flex[i * n + j] = (a + b) / 2.;
                flex[j * n + i] = (a + b) / 2.;
            }
            scale = scale.max(flex[i * n + i].abs());
        }
        // Dense free mass and the restrained-row coupling, from the stored lower triangle.
        let mut mff = vec![0.; n * n];
        let mut mrf = vec![0.; nr * n];
        let row_of: HashMap<usize, usize> = self
            .solver_rows
            .iter()
            .enumerate()
            .filter_map(|(r, key)| self.dofs.map.get(key).filter(|&&i| i >= n).map(|&i| (i, r)))
            .collect();
        let csc = &self.mass;
        for col in 0..csc.n {
            for k in csc.col_ptr[col]..csc.col_ptr[col + 1] {
                let (row, v) = (csc.row_idx[k], csc.values[k]);
                let pairs = if row == col {
                    vec![(row, col)]
                } else {
                    vec![(row, col), (col, row)]
                };
                for (a, b) in pairs {
                    if a < n && b < n {
                        mff[a * n + b] += v;
                    } else if b < n {
                        if let Some(&r) = row_of.get(&a) {
                            mrf[r * n + b] += v;
                        }
                    }
                }
            }
        }
        let g = cholesky(&flex, n)?;
        // T = M G, B = Gᵀ M G with eigenvalues 1/ω² (ω in rad/s for kN, m and t).
        let t = mat_mul(&mff, &g, n, n, n);
        let b = mat_mul_tn(&g, &t, n);
        let (lambda, y) = symmetric_eigen(b, n)?;
        if lambda.iter().any(|l| !(*l > 0.)) {
            return Err("Nonpositive dense eigenvalue".into());
        }
        let rt = mat_mul(&react, &t, nr, n, n);
        let mg = mat_mul(&mrf, &g, nr, n, n);
        let mut out = ReactionBasis {
            model_id: self.id.clone(),
            omega: Vec::with_capacity(n),
            participation: Vec::with_capacity(n),
            stiffness_rows: Vec::with_capacity(n),
            mass_rows: Vec::with_capacity(n),
            rows: self.rows.clone(),
            residual: None,
            enrichment: None,
        };
        for j in (0..n).rev() {
            let yj = &y[j * n..(j + 1) * n];
            let s = 1. / (1000. * lambda[j]).sqrt();
            let w2 = 1. / lambda[j];
            out.omega.push(w2.sqrt());
            out.participation.push(
                self.channel_dofs
                    .iter()
                    .map(|e| {
                        e.iter()
                            .map(|&(i, a)| a * s * dot(&g[i * n..(i + 1) * n], yj))
                            .sum()
                    })
                    .collect(),
            );
            out.stiffness_rows.push(
                (0..nr)
                    .map(|r| w2 * s * dot(&rt[r * n..(r + 1) * n], yj))
                    .collect(),
            );
            out.mass_rows.push(
                (0..nr)
                    .map(|r| s * dot(&mg[r * n..(r + 1) * n], yj))
                    .collect(),
            );
        }
        let statics: Vec<Vec<f64>> = (0..self.channels.len())
            .map(|c| {
                (0..nr)
                    .map(|r| {
                        self.channel_dofs[c]
                            .iter()
                            .map(|&(i, a)| a * react[r * n + i])
                            .sum()
                    })
                    .collect()
            })
            .collect();
        let production_frequency_error = self
            .raw
            .modes
            .iter()
            .zip(&out.omega)
            .map(|(m, w)| (m.omega / w - 1.).abs())
            .fold(0., f64::max);
        let diag = CompleteDiagnostics {
            free_dofs: n,
            flexibility_asymmetry: asym / scale,
            static_closure_error: closure_error(
                &out.static_reactions(self.channels.len()),
                &statics,
            ),
            production_frequency_error,
            highest_hz: out.highest_hz(),
        };
        Ok((out, diag))
    }
}

fn dot(x: &[f64], y: &[f64]) -> f64 {
    x.iter().zip(y).map(|(a, b)| a * b).sum()
}

fn dot3(x: &[f64; 3], y: &[f64; 3]) -> f64 {
    dot(x, y)
}

fn closure_error(modal: &[Vec<f64>], direct: &[Vec<f64>]) -> f64 {
    let scale = direct.iter().flatten().fold(0., |a: f64, b| a.max(b.abs()));
    let err = modal
        .iter()
        .flatten()
        .zip(direct.iter().flatten())
        .fold(0., |a: f64, (x, y)| a.max((x - y).abs()));
    if scale > 0. {
        err / scale
    } else {
        err
    }
}

/// M-orthonormal columns with their stiffness images and static reaction rows.
#[derive(Default)]
struct Basis {
    x: Vec<Vec<f64>>,
    /// M x in tonnes (all DOFs).
    mx: Vec<Vec<f64>>,
    /// K x on free rows in kN.
    kx: Vec<Vec<f64>>,
    /// K_rf x in kN.
    r: Vec<Vec<f64>>,
}

impl Basis {
    /// Two passes of classical Gram–Schmidt in the kg mass inner product.
    fn accept(
        &mut self,
        model: &RitzModel,
        mut x: Vec<f64>,
        mut kx: Vec<f64>,
        mut r: Vec<f64>,
    ) -> Result<(), ()> {
        let before = model.mass_norm(&x);
        if !(before > 0.) {
            return Err(());
        }
        for _ in 0..2 {
            let c: Vec<f64> = self.mx.iter().map(|m| 1000. * dot(m, &x)).collect();
            for (i, ci) in c.iter().enumerate() {
                axpy(&mut x, -ci, &self.x[i]);
                axpy(&mut kx, -ci, &self.kx[i]);
                axpy(&mut r, -ci, &self.r[i]);
            }
        }
        let after = model.mass_norm(&x);
        if !(after > RANK_TOLERANCE * before) {
            return Err(());
        }
        for v in [&mut x, &mut kx, &mut r] {
            v.iter_mut().for_each(|a| *a /= after);
        }
        self.mx.push(model.mass.sym_mat_vec(&x));
        self.x.push(x);
        self.kx.push(kx);
        self.r.push(r);
        Ok(())
    }

    /// Component of `x` (with its reaction rows) M-orthogonal to the space, unnormalized.
    fn outside(&self, mut x: Vec<f64>, mut r: Vec<f64>) -> (Vec<f64>, Vec<f64>) {
        for _ in 0..2 {
            let c: Vec<f64> = self.mx.iter().map(|m| 1000. * dot(m, &x)).collect();
            for (i, ci) in c.iter().enumerate() {
                axpy(&mut x, -ci, &self.x[i]);
                axpy(&mut r, -ci, &self.r[i]);
            }
        }
        (x, r)
    }

    /// `next` holds the start of the last accepted block and the static images
    /// `(K⁻¹ M x, M x, K_rf K⁻¹ M x)` of its columns.
    #[allow(clippy::type_complexity)]
    fn project(
        &self,
        model: &RitzModel,
        next: Option<(usize, Vec<(Vec<f64>, Vec<f64>, Vec<f64>)>)>,
    ) -> Result<(ReactionBasis, RitzDiagnostics), String> {
        let n = self.x.len();
        let mut k = vec![0.; n * n];
        let mut orth: f64 = 0.;
        for i in 0..n {
            for j in 0..n {
                // xᵢᵀ K xⱼ in kN·m per kg-normalized pair; ×1000 gives rad²/s².
                k[i * n + j] = 1000. * dot(&self.x[i], &self.kx[j]);
                let m = 1000. * dot(&self.mx[i], &self.x[j]);
                orth = orth.max((m - if i == j { 1. } else { 0. }).abs());
            }
        }
        let mut asym: f64 = 0.;
        let top = k.iter().fold(0., |a: f64, b| a.max(b.abs()));
        for i in 0..n {
            for j in 0..i {
                let (a, b) = (k[i * n + j], k[j * n + i]);
                asym = asym.max((a - b).abs() / top);
                k[i * n + j] = (a + b) / 2.;
                k[j * n + i] = (a + b) / 2.;
            }
        }
        if orth > 1e-8 {
            return Err(format!("Ritz basis lost mass orthogonality ({orth:.1e})"));
        }
        let (w2, v) = symmetric_eigen(k, n)?;
        if w2.iter().any(|x| !(*x > 0.)) {
            return Err("Nonpositive projected stiffness: the Krylov directions lost accuracy. Use fewer Ritz blocks".into());
        }
        let proj: Vec<_> = self.x.iter().map(|x| model.projections(x)).collect();
        let mrows: Vec<_> = self.mx.iter().map(|m| model.mass_rows_of(m)).collect();
        let combine = |rows: &[Vec<f64>], vj: &[f64]| {
            let mut out = vec![0.; rows[0].len()];
            for (row, c) in rows.iter().zip(vj) {
                axpy(&mut out, *c, row);
            }
            out
        };
        let mut out = ReactionBasis {
            model_id: model.id.clone(),
            omega: Vec::with_capacity(n),
            participation: Vec::with_capacity(n),
            stiffness_rows: Vec::with_capacity(n),
            mass_rows: Vec::with_capacity(n),
            rows: model.rows.clone(),
            residual: None,
            enrichment: None,
        };
        for j in 0..n {
            let vj = &v[j * n..(j + 1) * n];
            out.omega.push(w2[j].sqrt());
            out.participation.push(combine(&proj, vj));
            out.stiffness_rows.push(combine(&self.r, vj));
            out.mass_rows.push(combine(&mrows, vj));
        }
        let mut residual_cross_check: f64 = 0.;
        if let Some((start, images)) = next {
            if images.len() != n - start {
                return Err("Next Krylov block does not match the last block".into());
            }
            let (z, rz): (Vec<_>, Vec<_>) = images
                .into_iter()
                .map(|(x, _, r)| self.outside(x, r))
                .unzip();
            let mut residual = Residual {
                rows: Vec::with_capacity(n),
                pair: Vec::with_capacity(n),
            };
            let mut images = Vec::with_capacity(n);
            for j in 0..n {
                let vj = &v[j * n + start..(j + 1) * n];
                let image = combine(&z, vj);
                residual.pair.push(w2[j] * model.mass_norm(&image));
                residual.rows.push(combine(&rz, vj));
                images.push(image);
            }
            // Direct check on a few coordinates: K⁻¹ M ψ from a static solve, then projected.
            let mut sample: Vec<usize> = vec![0, n / 2, n.saturating_sub(3), n - 2, n - 1];
            sample.retain(|&j| j < n);
            sample.dedup();
            let nf = model.dofs.n_free;
            for j in sample {
                let psi = combine(&self.x, &v[j * n..(j + 1) * n]);
                let mut f = model.mass.sym_mat_vec(&psi);
                f[nf..].iter_mut().for_each(|x| *x = 0.);
                let (y, ry) = model.static_solve(&f)?;
                let size = model.mass_norm(&y);
                let rsize = ry.iter().fold(0., |a: f64, b| a.max(b.abs()));
                let (y, ry) = self.outside(y, ry);
                let dy: Vec<_> = y.iter().zip(&images[j]).map(|(a, b)| a - b).collect();
                let dr = ry
                    .iter()
                    .zip(&residual.rows[j])
                    .fold(0., |a: f64, (x, y)| a.max((x - y).abs()));
                if size > 0. {
                    residual_cross_check = residual_cross_check.max(model.mass_norm(&dy) / size);
                }
                if rsize > 0. {
                    residual_cross_check = residual_cross_check.max(dr / rsize);
                }
            }
            out.residual = Some(residual);
        }
        let diag = RitzDiagnostics {
            retained_modes: 0,
            ritz_vectors: 0,
            orthogonality_error: orth,
            projection_asymmetry: asym,
            mode_residual: 0.,
            static_closure_error: 0.,
            highest_hz: out.highest_hz(),
            residual_cross_check,
        };
        Ok((out, diag))
    }
}

fn summarize(sensitive: impl Iterator<Item = bool>) -> LoadModeCheck {
    let mut status = LoadModeCheck::NotCompared;
    for s in sensitive {
        if s {
            return LoadModeCheck::Review;
        }
        status = LoadModeCheck::WithinThreshold;
    }
    status
}

fn axpy(y: &mut [f64], a: f64, x: &[f64]) {
    for (u, v) in y.iter_mut().zip(x) {
        *u += a * v;
    }
}

/// Row-major `a` (r × m) times `b` (m × c).
fn mat_mul(a: &[f64], b: &[f64], r: usize, m: usize, c: usize) -> Vec<f64> {
    let mut out = vec![0.; r * c];
    for i in 0..r {
        let row = &mut out[i * c..(i + 1) * c];
        for k in 0..m {
            let x = a[i * m + k];
            if x != 0. {
                axpy(row, x, &b[k * c..(k + 1) * c]);
            }
        }
    }
    out
}

/// aᵀ b for square row-major matrices.
fn mat_mul_tn(a: &[f64], b: &[f64], n: usize) -> Vec<f64> {
    let mut out = vec![0.; n * n];
    for k in 0..n {
        for i in 0..n {
            let x = a[k * n + i];
            if x != 0. {
                axpy(&mut out[i * n..(i + 1) * n], x, &b[k * n..(k + 1) * n]);
            }
        }
    }
    out
}

/// Lower Cholesky factor of a symmetric positive definite row-major matrix.
fn cholesky(a: &[f64], n: usize) -> Result<Vec<f64>, String> {
    let mut l = vec![0.; n * n];
    for j in 0..n {
        let d = a[j * n + j] - dot(&l[j * n..j * n + j], &l[j * n..j * n + j]);
        if !(d > 0.) {
            return Err(format!("Flexibility not positive definite at free DOF {j}"));
        }
        let d = d.sqrt();
        l[j * n + j] = d;
        for i in j + 1..n {
            let s = a[i * n + j] - dot(&l[i * n..i * n + j], &l[j * n..j * n + j]);
            l[i * n + j] = s / d;
        }
    }
    Ok(l)
}

/// Eigenvalues ascending and eigenvectors as rows (`vectors[j * n..]` belongs to value j)
/// of a symmetric row-major matrix: Householder tridiagonalization and implicit QL
/// (after the public-domain JAMA routines tred2 and tql2).
fn symmetric_eigen(mut v: Vec<f64>, n: usize) -> Result<(Vec<f64>, Vec<f64>), String> {
    if n == 0 {
        return Ok((vec![], vec![]));
    }
    let mut d = vec![0.; n];
    let mut e = vec![0.; n];
    let at = |i: usize, j: usize| i * n + j;
    // tred2
    for j in 0..n {
        d[j] = v[at(n - 1, j)];
    }
    for i in (1..n).rev() {
        let mut scale = 0.;
        let mut h = 0.;
        for k in 0..i {
            scale += d[k].abs();
        }
        if scale == 0. {
            e[i] = d[i - 1];
            for j in 0..i {
                d[j] = v[at(i - 1, j)];
                v[at(i, j)] = 0.;
                v[at(j, i)] = 0.;
            }
        } else {
            for k in 0..i {
                d[k] /= scale;
                h += d[k] * d[k];
            }
            let mut f = d[i - 1];
            let mut g = h.sqrt();
            if f > 0. {
                g = -g;
            }
            e[i] = scale * g;
            h -= f * g;
            d[i - 1] = f - g;
            for j in 0..i {
                e[j] = 0.;
            }
            for j in 0..i {
                f = d[j];
                v[at(j, i)] = f;
                g = e[j] + v[at(j, j)] * f;
                for k in j + 1..i {
                    g += v[at(k, j)] * d[k];
                    e[k] += v[at(k, j)] * f;
                }
                e[j] = g;
            }
            f = 0.;
            for j in 0..i {
                e[j] /= h;
                f += e[j] * d[j];
            }
            let hh = f / (h + h);
            for j in 0..i {
                e[j] -= hh * d[j];
            }
            for j in 0..i {
                f = d[j];
                g = e[j];
                for k in j..i {
                    v[at(k, j)] -= f * e[k] + g * d[k];
                }
                d[j] = v[at(i - 1, j)];
                v[at(i, j)] = 0.;
            }
        }
        d[i] = h;
    }
    for i in 0..n - 1 {
        v[at(n - 1, i)] = v[at(i, i)];
        v[at(i, i)] = 1.;
        let h = d[i + 1];
        if h != 0. {
            for k in 0..=i {
                d[k] = v[at(k, i + 1)] / h;
            }
            for j in 0..=i {
                let mut g = 0.;
                for k in 0..=i {
                    g += v[at(k, i + 1)] * v[at(k, j)];
                }
                for k in 0..=i {
                    v[at(k, j)] -= g * d[k];
                }
            }
        }
        for k in 0..=i {
            v[at(k, i + 1)] = 0.;
        }
    }
    for j in 0..n {
        d[j] = v[at(n - 1, j)];
        v[at(n - 1, j)] = 0.;
    }
    v[at(n - 1, n - 1)] = 1.;
    e[0] = 0.;
    // Columns become rows so that each rotation touches two contiguous slices.
    let mut z = vec![0.; n * n];
    for i in 0..n {
        for j in 0..n {
            z[j * n + i] = v[at(i, j)];
        }
    }
    drop(v);
    // tql2
    for i in 1..n {
        e[i - 1] = e[i];
    }
    e[n - 1] = 0.;
    let mut f = 0.;
    let mut tst1: f64 = 0.;
    let eps = f64::EPSILON;
    for l in 0..n {
        tst1 = tst1.max(d[l].abs() + e[l].abs());
        let mut m = l;
        while m < n - 1 && e[m].abs() > eps * tst1 {
            m += 1;
        }
        if m > l {
            let mut iter = 0;
            loop {
                iter += 1;
                if iter > 100 {
                    return Err("Dense eigensolver did not converge".into());
                }
                let mut g = d[l];
                let mut p = (d[l + 1] - g) / (2. * e[l]);
                let mut r = p.hypot(1.);
                if p < 0. {
                    r = -r;
                }
                d[l] = e[l] / (p + r);
                d[l + 1] = e[l] * (p + r);
                let dl1 = d[l + 1];
                let mut h = g - d[l];
                for x in &mut d[l + 2..] {
                    *x -= h;
                }
                f += h;
                p = d[m];
                let mut c = 1.;
                let mut c2 = c;
                let mut c3 = c;
                let el1 = e[l + 1];
                let mut s = 0.;
                let mut s2 = 0.;
                for i in (l..m).rev() {
                    c3 = c2;
                    c2 = c;
                    s2 = s;
                    g = c * e[i];
                    h = c * p;
                    r = p.hypot(e[i]);
                    e[i + 1] = s * r;
                    s = e[i] / r;
                    c = p / r;
                    p = c * d[i] - s * g;
                    d[i + 1] = h + s * (c * g + s * d[i]);
                    let (lo, hi) = z.split_at_mut((i + 1) * n);
                    let zi = &mut lo[i * n..];
                    let zi1 = &mut hi[..n];
                    for k in 0..n {
                        let h = zi1[k];
                        zi1[k] = s * zi[k] + c * h;
                        zi[k] = c * zi[k] - s * h;
                    }
                }
                p = -s * s2 * c3 * el1 * e[l] / dl1;
                e[l] = s * p;
                d[l] = c * p;
                if !(e[l].abs() > eps * tst1) {
                    break;
                }
            }
        }
        d[l] += f;
        e[l] = 0.;
    }
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|a, b| d[*a].total_cmp(&d[*b]));
    let values = order.iter().map(|&i| d[i]).collect();
    let mut vectors = Vec::with_capacity(n * n);
    for &i in &order {
        vectors.extend_from_slice(&z[i * n..(i + 1) * n]);
    }
    if !d.iter().chain(&vectors).all(|x| x.is_finite()) {
        return Err("Non-finite dense eigensolution".into());
    }
    Ok((values, vectors))
}

/// Validated load samples on one output grid.
struct Schedule {
    dt: f64,
    times: Vec<f64>,
    knots: Vec<f64>,
    knot_forces: Vec<Vec<f64>>,
    mid_forces: Vec<Vec<f64>>,
    grid_forces: Vec<Vec<f64>>,
}

fn schedule(
    basis: &ReactionBasis,
    damping_ratio: f64,
    loads: &[LoadHistory],
    duration_s: f64,
    steps: usize,
    integration: Integration,
) -> Result<Schedule, String> {
    let channels = basis.participation.first().map_or(0, |p| p.len());
    if basis.is_empty() || loads.len() != channels {
        return Err("One load history per channel is required".into());
    }
    if !(duration_s > 0.) || steps == 0 || !(0. ..1.).contains(&damping_ratio) {
        return Err("Invalid duration, step count or damping ratio".into());
    }
    for l in loads {
        if l.knots_s.is_empty()
            || l.knots_s.len() != l.force_n.len()
            || l.knots_s[0] != 0.
            || l.knots_s.windows(2).any(|w| !(w[1] > w[0]))
            || l.force_n.iter().any(|f| !f.is_finite())
        {
            return Err("Load knots must start at zero and increase, with finite forces".into());
        }
    }
    let dt = duration_s / steps as f64;
    // Union of slope changes inside the record, with the end point.
    let mut knots: Vec<f64> = loads
        .iter()
        .flat_map(|l| l.knots_s.iter().copied())
        .collect();
    knots.push(duration_s);
    knots.retain(|&k| k <= duration_s);
    knots.sort_by(f64::total_cmp);
    knots.dedup();
    if let Integration::Newmark { substeps } = integration {
        if substeps == 0 || (substeps > 1 && substeps % 2 == 1) {
            return Err("Use one substep or an even number of substeps".into());
        }
        if knots
            .iter()
            .any(|k| ((k / dt) - (k / dt).round()).abs() > 1e-9)
        {
            return Err(
                "Every load slope change must lie on the output grid for step integration".into(),
            );
        }
    }
    let times: Vec<f64> = (0..steps).map(|i| (i as f64 + 0.5) * dt).collect();
    let force_at = |t: f64| -> Vec<f64> { loads.iter().map(|l| l.at(t)).collect() };
    let knot_forces = knots.iter().map(|&t| force_at(t)).collect();
    let mid_forces = times.iter().map(|&t| force_at(t)).collect();
    let grid_forces = (0..=steps).map(|i| force_at(i as f64 * dt)).collect();
    Ok(Schedule {
        dt,
        times,
        knots,
        knot_forces,
        mid_forces,
        grid_forces,
    })
}

impl Schedule {
    /// Response `q` and modal load `p` of coordinate `j` at every midpoint.
    fn coordinate(
        &self,
        basis: &ReactionBasis,
        j: usize,
        damping_ratio: f64,
        integration: Integration,
        q: &mut [f64],
        p: &mut [f64],
    ) {
        let w = basis.omega[j];
        let b = &basis.participation[j];
        let modal = |f: &[f64]| dot(b, f);
        match integration {
            Integration::Analytical => {
                let pk: Vec<f64> = self.knot_forces.iter().map(|f| modal(f)).collect();
                analytical(w, damping_ratio, &self.knots, &pk, &self.times, q);
                for (x, f) in p.iter_mut().zip(&self.mid_forces) {
                    *x = modal(f);
                }
            }
            Integration::Newmark { substeps } => {
                let pg: Vec<f64> = self.grid_forces.iter().map(|f| modal(f)).collect();
                newmark(w, damping_ratio, self.dt, substeps, &pg, q);
                for i in 0..q.len() {
                    p[i] = (pg[i] + pg[i + 1]) / 2.;
                }
            }
        }
    }
}

/// Sorted support nodes and the (node slot × 6 + component) of each reaction row.
fn support_slots(rows: &[(NodeId, usize)]) -> (Vec<NodeId>, Vec<usize>) {
    let mut nodes: Vec<NodeId> = rows.iter().map(|r| r.0).collect();
    nodes.sort_unstable();
    nodes.dedup();
    let slot = rows
        .iter()
        .map(|(n, k)| nodes.binary_search(n).unwrap() * 6 + k)
        .collect();
    (nodes, slot)
}

/// Sum reaction rows (`rows[sample * nr + r]`) into physical supports.
fn aggregate(
    basis_rows: &[(NodeId, usize)],
    times: &[f64],
    rows: &[f64],
) -> Result<ReactionHistory, String> {
    let (nodes, slot) = support_slots(basis_rows);
    let nr = basis_rows.len();
    let steps = times.len();
    let mut values = vec![[0.; 6]; steps * nodes.len()];
    for i in 0..steps {
        for r in 0..nr {
            let s = slot[r];
            values[i * nodes.len() + s / 6][s % 6] += rows[i * nr + r];
        }
    }
    if values.iter().flatten().any(|x| !x.is_finite()) {
        return Err("Non-finite reaction history".into());
    }
    Ok(ReactionHistory {
        times_s: times.to_vec(),
        nodes,
        values,
    })
}

/// Integrate every coordinate from rest and recover reactions at the `steps` midpoints of
/// `[0, duration_s]`.
pub fn reaction_history(
    basis: &ReactionBasis,
    damping_ratio: f64,
    loads: &[LoadHistory],
    duration_s: f64,
    steps: usize,
    integration: Integration,
) -> Result<ReactionHistory, String> {
    let sched = schedule(basis, damping_ratio, loads, duration_s, steps, integration)?;
    let nr = basis.rows.len();
    let mut rows = vec![0.; steps * nr];
    let mut q = vec![0.; steps];
    let mut p = vec![0.; steps];
    for j in 0..basis.len() {
        let w = basis.omega[j];
        sched.coordinate(basis, j, damping_ratio, integration, &mut q, &mut p);
        let (k, m) = (&basis.stiffness_rows[j], &basis.mass_rows[j]);
        for i in 0..steps {
            let (a, c) = (q[i], p[i] - w * w * q[i]);
            let out = &mut rows[i * nr..(i + 1) * nr];
            for r in 0..nr {
                out[r] += k[r] * a + m[r] * c;
            }
        }
    }
    aggregate(&basis.rows, &sched.times, &rows)
}

/// Exact response from rest to loads linear between `knots`, sampled at `times`.
fn analytical(w: f64, zeta: f64, knots: &[f64], p: &[f64], times: &[f64], q: &mut [f64]) {
    let decay = zeta * w;
    let wd = w * (1. - zeta * zeta).sqrt();
    let (mut u, mut v) = (0., 0.);
    let mut next = 0;
    for i in 0..knots.len() - 1 {
        let (start, end) = (knots[i], knots[i + 1]);
        let slope = (p[i + 1] - p[i]) / (end - start);
        let vp = slope / (w * w);
        let up = (p[i] - 2. * decay * vp) / (w * w);
        let a = u - up;
        let b = (v - vp + decay * a) / wd;
        while next < times.len() && times[next] < end {
            let tau = times[next] - start;
            let (s, c) = (wd * tau).sin_cos();
            q[next] = up + vp * tau + (-decay * tau).exp() * (a * c + b * s);
            next += 1;
        }
        let dt = end - start;
        let (s, c) = (wd * dt).sin_cos();
        let x = (-decay * dt).exp();
        let (c, s) = (c * x, s * x);
        u = up + vp * dt + a * c + b * s;
        v = vp + wd * (b * c - a * s) - decay * (a * c + b * s);
    }
}

/// Average acceleration with linear forcing between grid values `p`.
fn newmark(w: f64, zeta: f64, dt: f64, substeps: usize, p: &[f64], q: &mut [f64]) {
    let h = dt / substeps as f64;
    let c = 2. * zeta * w;
    let k = w * w;
    let inv = 1. / (1. + 0.5 * h * c + 0.25 * h * h * k);
    let (mut x, mut v, mut a) = (0., 0., p[0]);
    for i in 0..q.len() {
        let before = x;
        let df = (p[i + 1] - p[i]) / substeps as f64;
        for j in 1..=substeps {
            let xp = x + h * v + 0.25 * h * h * a;
            let vp = v + 0.5 * h * a;
            a = inv * (p[i] + j as f64 * df - c * vp - k * xp);
            x = xp + 0.25 * h * h * a;
            v = vp + 0.5 * h * a;
            if 2 * j == substeps {
                q[i] = x;
            }
        }
        if substeps == 1 {
            q[i] = (before + x) / 2.;
        }
    }
}

/// Largest simultaneous vector difference at each support, normalized to the reference
/// history's own peak at that support. Force and moment are screened separately.
pub fn compare(
    candidate: &ReactionHistory,
    reference: &ReactionHistory,
) -> Result<ReactionComparison, String> {
    if candidate.nodes != reference.nodes || candidate.times_s != reference.times_s {
        return Err("Histories must share supports and samples".into());
    }
    let nn = reference.nodes.len();
    if nn == 0
        || reference.times_s.is_empty()
        || reference.times_s.iter().any(|t| !t.is_finite())
        || reference.times_s.windows(2).any(|t| t[1] <= t[0])
        || [candidate, reference].iter().any(|h| {
            nn.checked_mul(h.times_s.len()) != Some(h.values.len())
                || h.values.iter().flatten().any(|x| !x.is_finite())
        })
    {
        return Err("Expected complete finite reactions on an increasing time grid".into());
    }
    let mut anchors = Vec::with_capacity(nn);
    for (s, &node_id) in reference.nodes.iter().enumerate() {
        let part = |o: usize| -> Result<VectorError, String> {
            let vec = |h: &ReactionHistory, i: usize| -> [f64; 3] {
                std::array::from_fn(|k| h.values[i * nn + s][o + k])
            };
            let norm = |v: [f64; 3]| v[0].hypot(v[1]).hypot(v[2]);
            let mut e = VectorError {
                peak: 0.,
                difference: -1.,
                percent: 0.,
                time_s: 0.,
                sensitive: false,
                candidate: [0.; 3],
                reference: [0.; 3],
            };
            for i in 0..reference.times_s.len() {
                let (c, r) = (vec(candidate, i), vec(reference, i));
                e.peak = e.peak.max(norm(r));
                let d = norm(std::array::from_fn(|k| c[k] - r[k]));
                if d > e.difference {
                    e.difference = d;
                    e.time_s = reference.times_s[i];
                    e.candidate = c;
                    e.reference = r;
                }
            }
            if e.peak <= 0. || !e.peak.is_finite() || !e.difference.is_finite() {
                return Err(format!("No reference response at N{node_id}"));
            }
            e.percent = (e.difference / e.peak) * 100.;
            if !e.percent.is_finite() {
                return Err(format!("Unrepresentable reaction difference at N{node_id}"));
            }
            e.sensitive = e.difference > (0.05 * e.peak).max(1e-6);
            Ok(e)
        };
        let force_kn = part(0)?;
        let moment_knm = part(3)?;
        anchors.push(AnchorComparison {
            node_id,
            force_kn,
            moment_knm,
        });
    }
    let worst = |f: fn(&AnchorComparison) -> &VectorError| {
        anchors
            .iter()
            .max_by(|a, b| f(a).percent.total_cmp(&f(b).percent))
            .map(|a| (f(a).percent, a.node_id))
            .unwrap_or((0., 0))
    };
    let (max_force_percent, max_force_node) = worst(|a| &a.force_kn);
    let (max_moment_percent, max_moment_node) = worst(|a| &a.moment_knm);
    let force_flags = anchors.iter().filter(|a| a.force_kn.sensitive).count();
    let moment_flags = anchors.iter().filter(|a| a.moment_knm.sensitive).count();
    let check = summarize(
        anchors
            .iter()
            .map(|a| a.force_kn.sensitive || a.moment_knm.sensitive),
    );
    Ok(ReactionComparison {
        force_flags,
        moment_flags,
        max_force_percent,
        max_force_node,
        max_moment_percent,
        max_moment_node,
        check,
        anchors,
    })
}

/// Reference-free guards for an enriched history. Both compare nested approximations, so a
/// quiet result is necessary but not sufficient for convergence.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvergenceGuard {
    /// `blocks` against `blocks / 2` enrichment, both integrated analytically.
    pub basis: ReactionComparison,
    /// Newmark with `substeps` against twice as many, on the full enrichment.
    pub time: Option<ReactionComparison>,
    /// Fewer than 20 substeps per shortest projected period at `substeps`.
    pub coarse_time_step: bool,
    pub check: LoadModeCheck,
}

pub fn convergence_guard(
    model: &RitzModel,
    blocks: usize,
    damping_ratio: f64,
    loads: &[LoadHistory],
    duration_s: f64,
    steps: usize,
    substeps: Option<usize>,
) -> Result<ConvergenceGuard, String> {
    if blocks < 2 {
        return Err("The nested basis guard needs at least two Ritz blocks".into());
    }
    let (full, _) = model.ritz(blocks)?;
    let (half, _) = model.ritz(blocks / 2)?;
    let run =
        |b: &ReactionBasis, i| reaction_history(b, damping_ratio, loads, duration_s, steps, i);
    let reference = run(&full, Integration::Analytical)?;
    let basis = compare(&run(&half, Integration::Analytical)?, &reference)?;
    let mut coarse_time_step = false;
    let time = match substeps {
        None => None,
        Some(s) => {
            let h = duration_s / (steps * s) as f64;
            coarse_time_step = h * full.omega.last().copied().unwrap_or(0.) > 2. * PI / 20.;
            let a = run(&full, Integration::Newmark { substeps: s })?;
            let b = run(&full, Integration::Newmark { substeps: 2 * s })?;
            Some(compare(&a, &b)?)
        }
    };
    Ok(make_guard(basis, time, coarse_time_step))
}

fn make_guard(
    basis: ReactionComparison,
    time: Option<ReactionComparison>,
    coarse_time_step: bool,
) -> ConvergenceGuard {
    let check = if basis.check == LoadModeCheck::Review
        || time
            .as_ref()
            .is_some_and(|t| t.check == LoadModeCheck::Review)
        || coarse_time_step
    {
        LoadModeCheck::Review
    } else {
        LoadModeCheck::WithinThreshold
    };
    ConvergenceGuard {
        basis,
        time,
        coarse_time_step,
        check,
    }
}

/// Dynamics 11 diagnostic. Compare b blocks to b + ceil(b/4), probing drift
/// beyond a single adjacent block when b > 4.
pub fn forward_blocks(blocks: usize) -> Result<usize, String> {
    if blocks < 2 {
        return Err("The forward comparison needs at least two Ritz blocks".into());
    }
    blocks
        .checked_add(blocks.div_ceil(4))
        .ok_or_else(|| "Too many Ritz blocks".into())
}

/// Compare the actual candidate (analytical or Newmark) against the analytical
/// response of a basis with 25% more Krylov blocks. No complete basis is needed.
/// The denominator is the refined history's peak at the same support. As with
/// [`compare`], `sensitive` is the raw 5% screen. This is not an error bound.
pub fn forward_comparison(
    basis: &ReactionBasis,
    refined: &ReactionBasis,
    damping_ratio: f64,
    loads: &[LoadHistory],
    duration_s: f64,
    steps: usize,
    integration: Integration,
) -> Result<ReactionComparison, String> {
    match (basis.enrichment, refined.enrichment) {
        (Some([r, b]), Some([rr, br]))
            if r == rr
                && br == forward_blocks(b)?
                && Arc::ptr_eq(&basis.model_id, &refined.model_id)
                && basis.rows == refined.rows => {}
        _ => return Err("Expected a forward refinement of the same Ritz model".into()),
    }
    let run =
        |b: &ReactionBasis, i| reaction_history(b, damping_ratio, loads, duration_s, steps, i);
    compare(
        &run(basis, integration)?,
        &run(refined, Integration::Analytical)?,
    )
}

/// Safety factor of [`error_estimate`]: a support is flagged when its estimate exceeds
/// `5% / ESTIMATE_SAFETY` of its own peak. Chosen on the expansion loop only.
pub const ESTIMATE_SAFETY: f64 = 1.5;

/// Reference-free error estimate at one support, in the candidate's own units (kN or kN·m).
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EstimatedError {
    /// The candidate history's largest norm at this support.
    pub peak: f64,
    /// Largest norm over the samples of the quasi-static residual correction
    /// `−K_rf (I − P) K⁻¹ M Ψ q̈`. The modal acceleration here is evaluated
    /// analytically even when the candidate uses Newmark integration.
    pub residual: f64,
    pub residual_time_s: f64,
    /// Largest norm of the difference to the same history with one more Ritz block, both
    /// integrated analytically.
    pub next_block: f64,
    /// Richardson estimate `4/3 |h(s) − h(2s)|` of the Newmark error. Zero when analytical.
    pub time: f64,
    /// Largest norm of the dynamic reaction `K_rf ψ (q − p/ω²) + M_rf ψ (p − ω² q)` of the
    /// coordinates above the Newmark resolution limit, integrated analytically.
    pub unresolved: f64,
    /// `(max(residual, next_block) + time) / peak` in percent.
    pub percent: f64,
    pub residual_percent: f64,
    pub next_block_percent: f64,
    pub time_percent: f64,
    pub unresolved_percent: f64,
    /// `ESTIMATE_SAFETY · percent` or `unresolved_percent` above 5%, with the 1e-6 floor of
    /// the comparison screen.
    pub flagged: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnchorEstimate {
    pub node_id: NodeId,
    pub force_kn: EstimatedError,
    pub moment_knm: EstimatedError,
}

/// A coordinate's share of the residual estimate.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoordinateIndicator {
    pub index: usize,
    pub hz: f64,
    /// Out-of-space residual `ω² ‖(I − P) K⁻¹ M ψ‖_M`.
    pub pair_residual: f64,
    /// Bound `max|q̈| · |residual rows|` at the worst support and component, in percent of
    /// that support's candidate peak.
    pub percent: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReactionErrorEstimate {
    pub integration: Integration,
    pub force_flags: usize,
    pub moment_flags: usize,
    pub max_force_percent: f64,
    pub max_force_node: NodeId,
    pub max_moment_percent: f64,
    pub max_moment_node: NodeId,
    /// Coordinates above 20 substeps per period, for Newmark only.
    pub unresolved_hz: Option<f64>,
    pub unresolved_coordinates: usize,
    pub check: LoadModeCheck,
    pub anchors: Vec<AnchorEstimate>,
    /// The five largest contributors to the residual estimate.
    pub coordinates: Vec<CoordinateIndicator>,
}

/// Experimental a-posteriori estimate of the reaction error of an enriched history, without
/// any reference. `basis` and `next` must be [`RitzModel::ritz`] with `b` and `b + 1` blocks
/// from the same `RitzModel` instance. This is the Core 10.1 baseline. For the three
/// checks together use [`RitzModel::reaction_review_basis`].
///
/// - **Residual.** The Galerkin displacement misses `e ≈ K⁻¹ r(t)` for the dynamic residual
///   `r = B f − M ü − K u`. Its part outside the space only involves the image of the inertia
///   load of the last block, `e⊥ ≈ −Σⱼ q̈ⱼ (I − P) K⁻¹ M ψⱼ`, from the next block that
///   [`RitzModel::ritz`] already computes. A coordinate contributes only if it is both an
///   inexact eigenpair and dynamically excited. The inertia of `e`, damping and `M_rf ë` are
///   neglected, so omitted modes driven near resonance are underestimated.
/// - **Next block.** The change when one block is added, which carries that dynamic part.
/// - **Time** (Newmark only). Richardson extrapolation from `s` and `2s` substeps, and the
///   analytical dynamic response of the coordinates the step cannot resolve, which decides
///   whether the Richardson estimate can be trusted.
///
/// The basis estimate is the larger of the first two. It is multiplied by
/// [`ESTIMATE_SAFETY`] before the 5% screen.
pub fn error_estimate(
    basis: &ReactionBasis,
    next: &ReactionBasis,
    damping_ratio: f64,
    loads: &[LoadHistory],
    duration_s: f64,
    steps: usize,
    integration: Integration,
) -> Result<ReactionErrorEstimate, String> {
    Ok(estimate_run(
        basis,
        next,
        damping_ratio,
        loads,
        duration_s,
        steps,
        integration,
    )?
    .estimate)
}

// Keep each trace available for the nested and forward comparisons. Every
// detector uses the same candidate, including the same Newmark substeps.
struct EstimateRun {
    candidate: ReactionHistory,
    analytical: ReactionHistory,
    fine: Option<ReactionHistory>,
    estimate: ReactionErrorEstimate,
}

fn estimate_run(
    basis: &ReactionBasis,
    next: &ReactionBasis,
    damping_ratio: f64,
    loads: &[LoadHistory],
    duration_s: f64,
    steps: usize,
    integration: Integration,
) -> Result<EstimateRun, String> {
    let residual = basis
        .residual
        .as_ref()
        .ok_or("The error estimate needs a Ritz basis with at least one block")?;
    match (basis.enrichment, next.enrichment) {
        (Some([r, b]), Some([rn, bn]))
            if r == rn
                && bn == b + 1
                && Arc::ptr_eq(&basis.model_id, &next.model_id)
                && basis.rows == next.rows => {}
        _ => return Err("`next` must be the same model enriched with one more block".into()),
    }
    let run =
        |b: &ReactionBasis, i| reaction_history(b, damping_ratio, loads, duration_s, steps, i);
    let candidate = run(basis, integration)?;
    let analytical = match integration {
        Integration::Analytical => candidate.clone(),
        _ => run(basis, Integration::Analytical)?,
    };
    let enriched = run(next, Integration::Analytical)?;
    let fine = match integration {
        Integration::Analytical => None,
        Integration::Newmark { substeps } => Some(run(
            basis,
            Integration::Newmark {
                substeps: 2 * substeps,
            },
        )?),
    };
    let sched = schedule(
        basis,
        damping_ratio,
        loads,
        duration_s,
        steps,
        Integration::Analytical,
    )?;
    let cutoff = match integration {
        Integration::Analytical => None,
        Integration::Newmark { substeps } => {
            Some(2. * PI / (20. * duration_s / (steps * substeps) as f64))
        }
    };
    let nr = basis.rows.len();
    let mut est = vec![0.; steps * nr];
    let mut exposure = vec![0.; steps * nr];
    let mut q = vec![0.; steps];
    let mut p = vec![0.; steps];
    let mut peak_acc = vec![0.; basis.len()];
    let mut unresolved_coordinates = 0;
    for j in 0..basis.len() {
        let w = basis.omega[j];
        sched.coordinate(
            basis,
            j,
            damping_ratio,
            Integration::Analytical,
            &mut q,
            &mut p,
        );
        let s = &residual.rows[j];
        let fast = cutoff.is_some_and(|c| w > c);
        unresolved_coordinates += fast as usize;
        let (k, m) = (&basis.stiffness_rows[j], &basis.mass_rows[j]);
        for i in 0..steps {
            let acc = p[i] - w * w * q[i];
            peak_acc[j] = f64::max(peak_acc[j], acc.abs());
            let out = &mut est[i * nr..(i + 1) * nr];
            for r in 0..nr {
                out[r] -= s[r] * acc;
            }
            if fast {
                let dynamic = q[i] - p[i] / (w * w);
                let out = &mut exposure[i * nr..(i + 1) * nr];
                for r in 0..nr {
                    out[r] += k[r] * dynamic + m[r] * acc;
                }
            }
        }
    }
    let est = aggregate(&basis.rows, &sched.times, &est)?;
    let exposure = aggregate(&basis.rows, &sched.times, &exposure)?;
    let nn = candidate.nodes.len();
    let norm = |v: &[f64]| v.iter().map(|x| x * x).sum::<f64>().sqrt();
    let mut anchors = Vec::with_capacity(nn);
    for (s, &node_id) in candidate.nodes.iter().enumerate() {
        let part = |o: usize| -> Result<EstimatedError, String> {
            let at = |h: &ReactionHistory, i: usize| -> [f64; 3] {
                std::array::from_fn(|k| h.values[i * nn + s][o + k])
            };
            let gap = |a: &ReactionHistory, b: &ReactionHistory, i: usize| {
                let (x, y) = (at(a, i), at(b, i));
                norm(&[x[0] - y[0], x[1] - y[1], x[2] - y[2]])
            };
            let mut e = EstimatedError {
                peak: 0.,
                residual: 0.,
                residual_time_s: 0.,
                next_block: 0.,
                time: 0.,
                unresolved: 0.,
                percent: 0.,
                residual_percent: 0.,
                next_block_percent: 0.,
                time_percent: 0.,
                unresolved_percent: 0.,
                flagged: false,
            };
            for i in 0..steps {
                e.peak = e.peak.max(norm(&at(&candidate, i)));
                let b = norm(&at(&est, i));
                if b > e.residual {
                    e.residual = b;
                    e.residual_time_s = candidate.times_s[i];
                }
                e.next_block = e.next_block.max(gap(&analytical, &enriched, i));
                e.unresolved = e.unresolved.max(norm(&at(&exposure, i)));
                if let Some(fine) = &fine {
                    e.time = e.time.max(gap(&candidate, fine, i) * 4. / 3.);
                }
            }
            if !(e.peak > 0.) || !e.peak.is_finite() {
                return Err(format!("No candidate response at N{node_id}"));
            }
            let total = e.residual.max(e.next_block) + e.time;
            let pc = |x: f64| x / e.peak * 100.;
            e.percent = pc(total);
            e.residual_percent = pc(e.residual);
            e.next_block_percent = pc(e.next_block);
            e.time_percent = pc(e.time);
            e.unresolved_percent = pc(e.unresolved);
            let limit = (0.05 * e.peak).max(1e-6);
            e.flagged = ESTIMATE_SAFETY * total > limit || e.unresolved > limit;
            if ![
                e.percent,
                e.residual_percent,
                e.time_percent,
                e.next_block_percent,
                e.unresolved_percent,
            ]
            .iter()
            .all(|x| x.is_finite())
            {
                return Err(format!("Unrepresentable error estimate at N{node_id}"));
            }
            Ok(e)
        };
        anchors.push(AnchorEstimate {
            node_id,
            force_kn: part(0)?,
            moment_knm: part(3)?,
        });
    }
    // Per coordinate, the triangle-inequality bound of its share at the worst support.
    let (nodes, slot) = support_slots(&basis.rows);
    let peaks: Vec<[f64; 2]> = anchors
        .iter()
        .map(|a| [a.force_kn.peak, a.moment_knm.peak])
        .collect();
    let mut coordinates: Vec<CoordinateIndicator> = (0..basis.len())
        .map(|j| {
            let mut by = vec![[0.; 6]; nodes.len()];
            for (r, x) in residual.rows[j].iter().enumerate() {
                by[slot[r] / 6][slot[r] % 6] += x;
            }
            let share = by
                .iter()
                .zip(&peaks)
                .flat_map(|(v, pk)| [norm(&v[..3]) / pk[0], norm(&v[3..]) / pk[1]])
                .fold(0., f64::max);
            CoordinateIndicator {
                index: j,
                hz: basis.omega[j] / (2. * PI),
                pair_residual: residual.pair[j],
                percent: 100. * peak_acc[j] * share,
            }
        })
        .collect();
    coordinates.sort_by(|a, b| b.percent.total_cmp(&a.percent));
    coordinates.truncate(5);
    let worst = |f: fn(&AnchorEstimate) -> &EstimatedError| {
        anchors
            .iter()
            .max_by(|a, b| f(a).percent.total_cmp(&f(b).percent))
            .map(|a| (f(a).percent, a.node_id))
            .unwrap_or((0., 0))
    };
    let (max_force_percent, max_force_node) = worst(|a| &a.force_kn);
    let (max_moment_percent, max_moment_node) = worst(|a| &a.moment_knm);
    let force_flags = anchors.iter().filter(|a| a.force_kn.flagged).count();
    let moment_flags = anchors.iter().filter(|a| a.moment_knm.flagged).count();
    let check = summarize(
        anchors
            .iter()
            .map(|a| a.force_kn.flagged || a.moment_knm.flagged),
    );
    let estimate = ReactionErrorEstimate {
        integration,
        force_flags,
        moment_flags,
        max_force_percent,
        max_force_node,
        max_moment_percent,
        max_moment_node,
        unresolved_hz: cutoff.map(|c| c / (2. * PI)),
        unresolved_coordinates,
        check,
        anchors,
        coordinates,
    };
    Ok(EstimateRun {
        candidate,
        analytical,
        fine,
        estimate,
    })
}

/// Four reduced bases of one model, reusable across load histories. The
/// complete modal basis is neither built nor accepted by this diagnostic.
pub struct ReactionReviewBasis {
    candidate: ReactionBasis,
    half: ReactionBasis,
    next: ReactionBasis,
    refined: ReactionBasis,
    refined_blocks: usize,
}

impl RitzModel {
    /// Prepare the reference-free Dynamics 11 diagnostic. A failed enrichment
    /// is an error, never a quiet comparison or an automatic fallback.
    pub fn reaction_review_basis(
        &self,
        blocks: usize,
    ) -> Result<(ReactionReviewBasis, RitzDiagnostics), String> {
        let refined_blocks = forward_blocks(blocks)?;
        let (candidate, diag) = self.ritz(blocks)?;
        let half = self.ritz(blocks / 2)?.0;
        let next = self.ritz(blocks + 1)?.0;
        let refined = if refined_blocks == blocks + 1 {
            next.clone()
        } else {
            self.ritz(refined_blocks)?.0
        };
        Ok((
            ReactionReviewBasis {
                candidate,
                half,
                next,
                refined,
                refined_blocks,
            },
            diag,
        ))
    }
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewFlags {
    pub estimate: bool,
    pub nested: bool,
    pub forward: bool,
    pub review: bool,
}

impl ReviewFlags {
    fn new(
        estimate: &EstimatedError,
        nested: &VectorError,
        time: Option<&VectorError>,
        refined: &VectorError,
    ) -> Self {
        let estimate = estimate.flagged;
        let nested = nested.sensitive || time.is_some_and(|v| v.sensitive);
        // Same safety factor as the adjacent-block test. Use the refined
        // support peak here, retaining the absolute floor even near zero.
        let forward = ESTIMATE_SAFETY * refined.difference > (0.05 * refined.peak).max(1e-6);
        Self {
            estimate,
            nested,
            forward,
            review: estimate || nested || forward,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnchorReview {
    pub node_id: NodeId,
    pub force: ReviewFlags,
    pub moment: ReviewFlags,
}

/// Request review when ANY of the three signals fires at the same support
/// and component. A quiet screen supplies no bound or design verdict.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReactionReview {
    pub check: LoadModeCheck,
    pub anchors: Vec<AnchorReview>,
    pub estimate: ReactionErrorEstimate,
    pub old_guard: ConvergenceGuard,
    pub forward: ReactionComparison,
    pub refined_blocks: usize,
}

impl ReactionReviewBasis {
    /// Return the exact candidate used to form the checks, so a benchmark
    /// can score it independently after making the reference-free decision.
    pub fn review(
        &self,
        damping_ratio: f64,
        loads: &[LoadHistory],
        duration_s: f64,
        steps: usize,
        integration: Integration,
    ) -> Result<(ReactionHistory, ReactionReview), String> {
        let EstimateRun {
            candidate,
            analytical,
            fine,
            estimate,
        } = estimate_run(
            &self.candidate,
            &self.next,
            damping_ratio,
            loads,
            duration_s,
            steps,
            integration,
        )?;
        let run = |b: &ReactionBasis| {
            reaction_history(
                b,
                damping_ratio,
                loads,
                duration_s,
                steps,
                Integration::Analytical,
            )
        };
        let nested = compare(&run(&self.half)?, &analytical)?;
        let forward = compare(&candidate, &run(&self.refined)?)?;
        let time = fine.as_ref().map(|f| compare(&candidate, f)).transpose()?;
        let coarse = match integration {
            Integration::Analytical => false,
            Integration::Newmark { substeps } => {
                duration_s / (steps * substeps) as f64 * self.candidate.highest_hz() > 1. / 20.
            }
        };
        let old_guard = make_guard(nested, time, coarse);
        let mut anchors = Vec::with_capacity(estimate.anchors.len());
        // Every comparison above checked the identical support slots and time grid.
        for (i, e) in estimate.anchors.iter().enumerate() {
            let n = &old_guard.basis.anchors[i];
            let t = old_guard.time.as_ref().map(|c| &c.anchors[i]);
            let r = &forward.anchors[i];
            anchors.push(AnchorReview {
                node_id: e.node_id,
                force: ReviewFlags::new(
                    &e.force_kn,
                    &n.force_kn,
                    t.map(|v| &v.force_kn),
                    &r.force_kn,
                ),
                moment: ReviewFlags::new(
                    &e.moment_knm,
                    &n.moment_knm,
                    t.map(|v| &v.moment_knm),
                    &r.moment_knm,
                ),
            });
        }
        let check = summarize(anchors.iter().map(|a| a.force.review || a.moment.review));
        Ok((
            candidate,
            ReactionReview {
                check,
                anchors,
                estimate,
                old_guard,
                forward,
                refined_blocks: self.refined_blocks,
            },
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn comparison_requires_complete_simultaneous_samples() {
        let reference = ReactionHistory {
            nodes: vec![2],
            times_s: vec![0.01, 0.03],
            values: vec![[1.; 6], [-1.; 6]],
        };
        assert_eq!(
            compare(&reference, &reference).unwrap().max_force_percent,
            0.
        );
        let mut shifted = reference.clone();
        shifted.times_s[1] += 0.001;
        assert!(compare(&shifted, &reference).is_err());
        let mut incomplete = reference.clone();
        incomplete.values.pop();
        assert!(compare(&reference, &incomplete).is_err());
        let mut missing = reference.clone();
        missing.values[0][1] = f64::NAN;
        assert!(compare(&missing, &reference).is_err());
        let mut repeated = reference.clone();
        repeated.times_s[1] = repeated.times_s[0];
        assert!(compare(&repeated, &repeated).is_err());
    }

    fn symmetric(n: usize, seed: u64) -> Vec<f64> {
        let mut s = seed;
        let mut next = || {
            s = s
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            ((s >> 11) as f64 / (1u64 << 53) as f64) - 0.5
        };
        let mut a = vec![0.; n * n];
        for i in 0..n {
            for j in 0..=i {
                let x = next();
                a[i * n + j] = x;
                a[j * n + i] = x;
            }
        }
        a
    }

    #[test]
    fn dense_eigensolver_diagonalizes_with_orthonormal_vectors() {
        for (n, seed) in [(1, 1), (2, 2), (7, 3), (40, 4)] {
            let a = symmetric(n, seed);
            let (d, z) = symmetric_eigen(a.clone(), n).unwrap();
            assert!(d.windows(2).all(|w| w[0] <= w[1]));
            for i in 0..n {
                let zi = &z[i * n..(i + 1) * n];
                let az = mat_mul(&a, zi, n, n, 1);
                for k in 0..n {
                    assert!((az[k] - d[i] * zi[k]).abs() < 1e-12, "n={n}");
                }
                for j in 0..n {
                    let e = dot(zi, &z[j * n..(j + 1) * n]) - if i == j { 1. } else { 0. };
                    assert!(e.abs() < 1e-12);
                }
            }
        }
        // Repeated eigenvalues and an already diagonal matrix.
        let (d, _) = symmetric_eigen(vec![2., 0., 0., 0., 2., 0., 0., 0., 1.], 3).unwrap();
        assert_eq!(d, vec![1., 2., 2.]);
    }

    #[test]
    fn cholesky_rejects_indefinite_matrices() {
        let l = cholesky(&[4., 2., 2., 3.], 2).unwrap();
        assert_eq!(l, vec![2., 0., 1., 2_f64.sqrt()]);
        assert!(cholesky(&[1., 2., 2., 1.], 2).is_err());
    }

    #[test]
    fn analytical_and_midpoint_newmark_agree_on_a_ramp_and_release() {
        // One oscillator under a triangular pulse. Knots on the grid.
        let (w, zeta) = (2. * PI * 5., 0.035);
        let knots = [0., 0.02, 0.08, 0.12, 1.];
        let p = [0., 1., -1., 0., 0.];
        let steps = 1000;
        let dt = 1. / steps as f64;
        let times: Vec<_> = (0..steps).map(|i| (i as f64 + 0.5) * dt).collect();
        let mut exact = vec![0.; steps];
        analytical(w, zeta, &knots, &p, &times, &mut exact);
        let history = LoadHistory {
            knots_s: knots.to_vec(),
            force_n: p.to_vec(),
        };
        let grid: Vec<_> = (0..=steps).map(|i| history.at(i as f64 * dt)).collect();
        let error = |s| {
            let mut q = vec![0.; steps];
            newmark(w, zeta, dt, s, &grid, &mut q);
            q.iter()
                .zip(&exact)
                .map(|(a, b)| (a - b).abs())
                .fold(0., f64::max)
        };
        let scale = exact.iter().fold(0., |a: f64, b| a.max(b.abs()));
        let (e2, e4) = (error(2), error(4));
        assert!(e2 < 2e-3 * scale && e4 < e2 / 3.5, "{e2} {e4} {scale}");
        assert!(error(1) < 5e-3 * scale);
        // Static limit: a slow ramp gives p / ω².
        let mut q = vec![0.; 1];
        analytical(w, 0.5, &[0., 1e6], &[0., 1e6], &[999_999.5], &mut q);
        assert!((q[0] * w * w / 999_999.5 - 1.).abs() < 1e-6);
    }

    #[test]
    fn odd_substeps_and_off_grid_knots_are_rejected() {
        let basis = ReactionBasis {
            model_id: Arc::new(()),
            omega: vec![10.],
            participation: vec![vec![1.]],
            stiffness_rows: vec![vec![1.]],
            mass_rows: vec![vec![0.]],
            rows: vec![(1, 0)],
            residual: None,
            enrichment: None,
        };
        let load = [LoadHistory {
            knots_s: vec![0., 0.015],
            force_n: vec![0., 1.],
        }];
        let run = |s| {
            reaction_history(
                &basis,
                0.05,
                &load,
                1.,
                100,
                Integration::Newmark { substeps: s },
            )
        };
        assert!(run(3).is_err());
        assert!(run(2).is_err()); // 15 ms is not a multiple of 10 ms.
        assert!(reaction_history(&basis, 0.05, &load, 1., 100, Integration::Analytical).is_ok());
        assert!(reaction_history(&basis, 0.05, &[], 1., 100, Integration::Analytical).is_err());
    }
}
