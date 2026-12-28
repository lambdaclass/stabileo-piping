//! Incremental, one-way hydraulic forcing. SI, unit modal masses in kg.
use super::*;
use crate::occasional::{self, OccasionalEdgeResult, DEFAULT_OCCASIONAL_K_FACTOR};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgePeak {
    pub time_s: f64,
    #[serde(flatten)]
    pub stress: OccasionalEdgeResult,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SupportPeak {
    pub node_id: NodeId,
    pub time_s: f64,
    pub force_kn: [f64; 3],
    pub moment_knm: [f64; 3],
}

/// Largest Euclidean difference between vectors sampled at the same midpoint.
/// Units match the enclosing quantity (kN for force and kN·m for moment).
#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorDifference {
    pub time_s: f64,
    pub reduced: [f64; 3],
    pub full: [f64; 3],
    pub magnitude: f64,
    pub sensitive: bool,
}

impl VectorDifference {
    fn sample(time_s: f64, reduced: [f64; 3], full: [f64; 3]) -> Self {
        let delta: [f64; 3] = std::array::from_fn(|i| full[i] - reduced[i]);
        Self {
            time_s,
            reduced,
            full,
            magnitude: dot(&delta, &delta).sqrt(),
            sensitive: false,
        }
    }
}

/// Peak and synchronized comparisons concern dynamic reactions only.
/// A quiet comparison cannot establish convergence.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SupportSensitivity {
    pub node_id: NodeId,
    pub force_sensitive: bool,
    pub moment_sensitive: bool,
    pub force_difference: VectorDifference,
    pub moment_difference: VectorDifference,
    pub reduced_force_peak: SupportPeak,
    pub reduced_moment_peak: SupportPeak,
}

struct PairedEnvelope {
    peaks: Envelope,
    force: VectorDifference,
    moment: VectorDifference,
}

impl PairedEnvelope {
    fn include(map: &mut BTreeMap<NodeId, Self>, small: SupportPeak, full: SupportPeak) {
        let force = VectorDifference::sample(full.time_s, small.force_kn, full.force_kn);
        let moment = VectorDifference::sample(full.time_s, small.moment_knm, full.moment_knm);
        map.entry(full.node_id)
            .and_modify(|pair| {
                pair.peaks.include(small);
                if force.magnitude > pair.force.magnitude {
                    pair.force = force;
                }
                if moment.magnitude > pair.moment.magnitude {
                    pair.moment = moment;
                }
            })
            .or_insert(Self {
                peaks: Envelope {
                    force: small,
                    moment: small,
                },
                force,
                moment,
            });
    }
}

struct Envelope {
    force: SupportPeak,
    moment: SupportPeak,
}

impl Envelope {
    fn include(&mut self, r: SupportPeak) {
        // Strict comparisons preserve the first occurrence of a tied peak.
        if dot(&r.force_kn, &r.force_kn) > dot(&self.force.force_kn, &self.force.force_kn) {
            self.force = r;
        }
        if dot(&r.moment_knm, &r.moment_knm) > dot(&self.moment.moment_knm, &self.moment.moment_knm)
        {
            self.moment = r;
        }
    }

    fn compare(
        &self,
        pair: &PairedEnvelope,
        reduced: usize,
        n: usize,
        warnings: &mut Vec<String>,
    ) -> SupportSensitivity {
        let small = &pair.peaks;
        let node = self.force.node_id;
        let norm = |v: [f64; 3]| dot(&v, &v).sqrt();
        let mut changes = Vec::new();
        let mut check = |quantity, unit, a, b| {
            let (low, full) = (norm(a), norm(b));
            if sensitive(low, full) {
                let suffix = if reduced == 1 { "" } else { "s" };
                changes.push(format!("peak {quantity} magnitude {low:.6} {unit} with {reduced} mode{suffix} and {full:.6} {unit} with {n} modes"));
                true
            } else {
                false
            }
        };
        let force_sensitive = check("force", "kN", small.force.force_kn, self.force.force_kn);
        let moment_sensitive = check(
            "moment",
            "kN·m",
            small.moment.moment_knm,
            self.moment.moment_knm,
        );
        let mut difference = |quantity: &str, unit: &str, mut d: VectorDifference, peak| {
            d.sensitive = d.magnitude > review_threshold(norm(peak));
            if d.sensitive {
                changes.push(format!(
                    "{quantity} vector difference {:.6} {unit} at {:.6} s",
                    d.magnitude, d.time_s
                ));
            }
            d
        };
        let force_difference = difference("force", "kN", pair.force, self.force.force_kn);
        let moment_difference = difference("moment", "kN·m", pair.moment, self.moment.moment_knm);
        if !changes.is_empty() {
            warnings.push(format!("Mode-sensitive support load at N{node}: {}. Increase the mode count and refine the time grid before using this support load.", changes.join(", ")));
        }
        SupportSensitivity {
            node_id: node,
            force_sensitive,
            moment_sensitive,
            force_difference,
            moment_difference,
            reduced_force_peak: small.force,
            reduced_moment_peak: small.moment,
        }
    }
}

/// A viscous device between a pipe node and ground: force −c·sign(v)·max(|v| − v₀, 0) along
/// `axis`. Not the model's snubbers ([`piping_ir::Snubber`]), which lock rigidly and are part
/// of the modal stiffness here too.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Damper {
    pub node_id: NodeId,
    pub axis: [f64; 3],
    pub damping_ns_m: f64,
    #[serde(default)]
    pub deadband_m_s: f64,
}

/// Signed force on the pipe along the normalized input axis. The first
/// absolute maximum and the energy use the same midpoint samples.
#[derive(Clone, Copy, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DamperResponse {
    pub peak_force_n: f64,
    pub peak_time_s: f64,
    pub dissipated_energy_j: f64,
}

impl DamperResponse {
    fn include(&mut self, force: f64, speed: f64, time: f64, h: f64) -> Result<(), String> {
        if self.peak_time_s == 0. || force.abs() > self.peak_force_n.abs() {
            self.peak_force_n = force;
            self.peak_time_s = time;
        }
        self.dissipated_energy_j -= h * force * speed;
        if !self.dissipated_energy_j.is_finite() || force * speed > 0. {
            return Err(
                "Invalid viscous damper work. Check the device solve and time step.".into(),
            );
        }
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DamperSummary {
    pub device: Damper,
    pub full: DamperResponse,
    pub reduced: Option<DamperResponse>,
    /// Magnitude comparison only. None when a smaller basis is unavailable.
    pub force_sensitive: Option<bool>,
    /// Largest signed-force disagreement at a common integration midpoint.
    pub force_difference: Option<DamperDifference>,
}

#[derive(Clone, Copy, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DamperDifference {
    pub time_s: f64,
    pub reduced_n: f64,
    pub full_n: f64,
    pub magnitude_n: f64,
    pub sensitive: bool,
}

impl DamperDifference {
    fn include(&mut self, time_s: f64, reduced_n: f64, full_n: f64) {
        let magnitude_n = (full_n - reduced_n).abs();
        if self.time_s == 0. || magnitude_n > self.magnitude_n {
            self.time_s = time_s;
            self.reduced_n = reduced_n;
            self.full_n = full_n;
            self.magnitude_n = magnitude_n;
        }
    }
}

/// An aggregate comparison of two modal bases, independent of stress verification.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum LoadModeCheck {
    NotCompared,
    Review,
    WithinThreshold,
}

impl LoadModeCheck {
    fn summarize(comparisons: impl Iterator<Item = bool>) -> Self {
        let mut status = Self::NotCompared;
        for sensitive in comparisons {
            if sensitive {
                return Self::Review;
            }
            status = Self::WithinThreshold;
        }
        status
    }
}

pub struct LegHistory<'a> {
    pub nodes: [NodeId; 2],
    pub axis: [f64; 3],
    pub thrusts: &'a [[f64; 2]],
}

/// Optional output cap in node-time samples per quantity. Keep the structural
/// clock intact even when the probe set is too large to record.
pub const MAX_PROBE_SAMPLES: usize = 250_000;

fn probe_slots<T>(
    nodes: &[NodeId],
    samples: usize,
    quantity: &str,
    warnings: &mut Vec<String>,
    init: impl Fn(NodeId) -> T,
) -> Result<BTreeMap<NodeId, T>, String> {
    let mut slots = BTreeMap::new();
    if nodes.len().saturating_mul(samples) > MAX_PROBE_SAMPLES {
        warnings.push(format!(
            "{quantity} omitted above {MAX_PROBE_SAMPLES} node-time samples. Choose fewer probes or a shorter simulation."
        ));
    } else {
        for &id in nodes {
            if slots.insert(id, init(id)).is_some() {
                return Err(format!("Duplicate transient probe N{id}"));
            }
        }
    }
    Ok(slots)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeMotion {
    pub node_id: NodeId,
    /// Either the actual node or the arc midpoint replacing a trimmed bend.
    pub point: &'static str,
    /// Incremental translations [X,Y,Z] in plant axes, one per History::times_s.
    pub translation_m: Vec<[f64; 3]>,
}

/// Dynamic reaction of the support on the pipe in plant axes, excluding SUS.
/// Both vectors are simultaneous and use all retained modes, as in SupportPeak.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SupportHistory {
    pub node_id: NodeId,
    /// One sample at the midpoint of each interval in History::times_s.
    pub times_s: Vec<f64>,
    pub force_kn: Vec<[f64; 3]>,
    pub moment_knm: Vec<[f64; 3]>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct History {
    /// Stress only. This does not validate reaction or damper loads.
    pub verified: bool,
    pub verification_issues: Vec<VerificationIssue>,
    pub support_mode_check: LoadModeCheck,
    pub damper_mode_check: LoadModeCheck,
    pub edge_peaks: Vec<EdgePeak>,
    pub governing_ratio: Vec<f64>,
    /// Diagnostic only. A smaller basis cannot prove convergence of the larger one.
    pub reduced_modes: usize,
    pub reduced_peak_ratio: Option<f64>,
    /// Simultaneous dynamic force and moment at peak force norm, excluding SUS.
    pub support_peaks: Vec<SupportPeak>,
    /// Simultaneous dynamic force and moment at peak moment norm, excluding SUS.
    pub support_moment_peaks: Vec<SupportPeak>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub support_history: Vec<SupportHistory>,
    /// One row per support when a reduced basis exists. Empty means no comparison.
    pub support_sensitivity: Vec<SupportSensitivity>,
    pub frequencies_hz: Vec<f64>,
    pub times_s: Vec<f64>,
    pub max_displacement_m: Vec<f64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub probe_motion: Vec<ProbeMotion>,
    /// Signed force on the pipe, in input order, sampled at step midpoints.
    pub damper_forces_n: Vec<Vec<f64>>,
    pub damper_summaries: Vec<DamperSummary>,
    pub warnings: Vec<String>,
}
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum VerificationIssue {
    BilinearInitialStiffness,
    SustainedContactFallback,
    SpanMeshLimit,
    ModeSensitive,
    CoarseTimeStep,
}

// Retain all estimates for diagnosis. Never let a sub-limit ratio stand
// on its own as a passing edge when the history needs review.
fn verify_peaks(peaks: &mut [EdgePeak], issues: &[VerificationIssue]) -> bool {
    let verified = issues.is_empty();
    for peak in peaks {
        peak.stress.passed = verified && peak.stress.ratio <= 1.0;
    }
    verified
}

fn dot(x: &[f64], y: &[f64]) -> f64 {
    x.iter().zip(y).map(|(a, b)| a * b).sum()
}

struct Device {
    b: Vec<f64>,
    c: f64,
    threshold: f64,
}

// Implicit midpoint. Eliminate displacement, then solve each device's
// monotone force law exactly with the other forces held fixed.
fn advance(
    q: &mut [f64],
    v: &mut [f64],
    w: &[f64],
    xi: f64,
    h: f64,
    p: &[f64],
    devices: &[Device],
) -> Result<(Vec<f64>, Vec<f64>), String> {
    let inv: Vec<_> = w
        .iter()
        .map(|o| 1. / (2. / h + 2. * xi * o + h * o * o / 2.))
        .collect();
    let mut mid: Vec<_> = (0..w.len())
        .map(|i| inv[i] * (2. * v[i] / h + p[i] - w[i] * w[i] * q[i]))
        .collect();
    let mut forces = vec![0.; devices.len()];
    for _ in 0..100 {
        let mut converged = true;
        for (j, d) in devices.iter().enumerate() {
            let compliance: f64 = d.b.iter().zip(&inv).map(|(b, r)| b * b * r).sum();
            let free = dot(&d.b, &mid) - compliance * forces[j];
            let f = -free.signum() * (free.abs() - d.threshold).max(0.) / (1. / d.c + compliance);
            let delta = f - forces[j];
            converged &= delta.abs() <= 1e-8 * (1. + f.abs());
            for i in 0..w.len() {
                mid[i] += inv[i] * d.b[i] * delta;
            }
            forces[j] = f;
        }
        // Another device in this sweep can reverse a near-zero velocity.
        // Give the coupled iteration a chance to correct the force sign.
        if converged
            && devices
                .iter()
                .zip(&forces)
                .all(|(d, f)| *f * dot(&d.b, &mid) <= 0.)
        {
            for i in 0..w.len() {
                q[i] += h * mid[i];
                v[i] = 2. * mid[i] - v[i];
            }
            if q.iter().chain(v.iter()).all(|x| x.is_finite()) {
                return Ok((forces, mid));
            }
            break;
        }
    }
    Err("Transient damper solve failed; reduce the time step or check device coefficients".into())
}

// Absolute floor of 1 mN for force and 1 mN·m for moment.
fn review_threshold(full: f64) -> f64 {
    (0.05 * full).max(1e-6)
}

fn sensitive(small: f64, full: f64) -> bool {
    (full - small).abs() > review_threshold(full)
}

/// Largest φᵢᵀMφⱼ between two unit-mass modes accepted as orthogonal.
const MAX_MODE_COUPLING: f64 = 1e-3;

pub fn solve(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    opts: &StressOptions,
    modal: &ModalOptions,
    t: &[f64],
    legs: &[LegHistory],
    dampers: &[Damper],
) -> Result<History, String> {
    solve_with_probes(net, cond, opts, modal, t, legs, dampers, &[])
}

/// Solve the same system and retain the motion at selected network nodes.
/// An unavailable probe must not change the global solve or imply zero motion.
pub fn solve_with_probes(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    opts: &StressOptions,
    modal: &ModalOptions,
    t: &[f64],
    legs: &[LegHistory],
    dampers: &[Damper],
    probe_nodes: &[NodeId],
) -> Result<History, String> {
    solve_with_recording(net, cond, opts, modal, t, legs, dampers, probe_nodes, &[])
}

/// Select the motion and reaction probes independently. An empty selection
/// disables that recording. Only physical reaction rows can supply a trace.
pub fn solve_with_recording(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    opts: &StressOptions,
    modal: &ModalOptions,
    t: &[f64],
    legs: &[LegHistory],
    dampers: &[Damper],
    motion_nodes: &[NodeId],
    support_nodes: &[NodeId],
) -> Result<History, String> {
    if t.len() < 2
        || t[0] != 0.
        || t.windows(2).any(|a| !a[1].is_finite() || a[1] <= a[0])
        || legs.is_empty()
        || legs.iter().any(|l| {
            l.thrusts.len() != t.len() || l.thrusts.iter().flatten().any(|x| !x.is_finite())
        })
    {
        return Err("Invalid transient samples".into());
    }
    let (compiled, input, rho, raw, mut warnings) = run_modal_on(net, cond, opts, modal)?;
    summarize_modal(&raw, modal, compiled.span_mesh_limited, &mut warnings);
    let dofs = DofNumbering::build_3d(&input);
    let mass = assemble_mass_matrix_3d_sparse_block(&input, &dofs, &rho, dofs.n_total);
    let prepared = prepare_static_3d(&input)?;
    let n = raw.modes.len();
    if n == 0 {
        return Err("No transient modes".into());
    }
    // Each slot records the next expected mode. A structural station missing
    // from any mode must not inherit the zero-filled projection used elsewhere.
    let mut recorded = probe_slots(motion_nodes, t.len(), "Probe motion", &mut warnings, |_| 0usize)?;
    let mut support_history = probe_slots(
        support_nodes,
        t.len() - 1,
        "Support history",
        &mut warnings,
        |node_id| SupportHistory {
            node_id,
            times_s: Vec::new(),
            force_kn: Vec::new(),
            moment_knm: Vec::new(),
        },
    )?;
    let mut shapes: BTreeMap<_, _> = net
        .nodes
        .iter()
        .map(|node| (node.id, (vec![[0.; 3]; n], None)))
        .collect();
    // A trimmed elbow's original corner no longer has solver DOFs.
    // Use the same physical arc midpoint for loads, motion and devices.
    let corners: BTreeMap<_, _> = compiled
        .bend_points
        .iter()
        .map(|(corner, points)| (points[1], *corner))
        .collect();
    let mut w = Vec::new();
    let mut basis = Vec::new();
    let mut mass_shapes = Vec::new();
    let mut phis: Vec<Vec<f64>> = Vec::new();
    for (i, m) in raw.modes.iter().enumerate() {
        let mut phi = vec![0.; dofs.n_total];
        for d in &m.displacements {
            for (k, x) in [d.ux, d.uy, d.uz, d.rx, d.ry, d.rz].into_iter().enumerate() {
                if let Some(&j) = dofs.map.get(&(d.node_id, k)) {
                    phi[j] = x;
                }
            }
        }
        let mut m_phi = mass.sym_mat_vec(&phi);
        let scale = (1000. * dot(&phi, &m_phi)).sqrt();
        if !scale.is_finite() || scale <= 0. || !m.omega.is_finite() || m.omega <= 0. {
            return Err("Invalid transient mode".into());
        }
        // K phi = omega² M phi on the free equations. The engine uses tonnes and kN.
        for x in &mut m_phi {
            *x /= scale;
        }
        basis.push(modal_static_response(
            &prepared,
            &dofs,
            &m_phi,
            m.omega.powi(2),
        )?);
        for x in &mut phi {
            *x /= scale;
        }
        // Superposition needs M-orthogonal modes; a duplicate would count twice. `scale` sets
        // φᵀMφ to 1/1000 in tonnes.
        for (j, other) in phis.iter().enumerate() {
            let coupling = 1000. * dot(other, &m_phi).abs();
            if coupling > MAX_MODE_COUPLING {
                return Err(format!(
                    "Transient modes {} and {} are not orthogonal (normalized mass product {coupling:.1e}); their superposition would be wrong",
                    j + 1,
                    i + 1
                ));
            }
        }
        phis.push(phi);
        mass_shapes.push(m_phi);
        w.push(m.omega);
        for d in &m.displacements {
            let id = corners.get(&d.node_id).unwrap_or(&d.node_id);
            if let Some((row, _)) = shapes.get_mut(id) {
                if let Some(count) = recorded.get_mut(id) {
                    *count = if *count == i { i + 1 } else { usize::MAX };
                }
                row[i] = [d.ux / scale, d.uy / scale, d.uz / scale];
            }
        }
    }
    let mut probe_motion = Vec::with_capacity(recorded.len());
    for (id, count) in recorded {
        let Some((_, slot)) = shapes.get_mut(&id).filter(|_| count == n) else {
            warnings.push(format!(
                "Probe motion unavailable at N{id}: no unique station in every retained mode."
            ));
            continue;
        };
        *slot = Some(probe_motion.len());
        let mut translation_m = Vec::with_capacity(t.len());
        translation_m.push([0.; 3]); // The integration starts from rest.
        let point = if corners.values().any(|&node| node == id) {
            "bendMidpoint"
        } else {
            "node"
        };
        probe_motion.push(ProbeMotion { node_id: id, point, translation_m });
    }
    let project = |id, axis: [f64; 3]| -> Result<Vec<f64>, String> {
        let norm = dot(&axis, &axis).sqrt();
        if !norm.is_finite() || norm <= 0. {
            return Err("Invalid transient axis".into());
        }
        Ok(shapes
            .get(&id)
            .ok_or_else(|| format!("Unknown transient node {id}"))?
            .0
            .iter()
            .map(|x| dot(x, &axis) / norm)
            .collect())
    };
    let mut devices = vec![];
    for s in dampers {
        if !s.damping_ns_m.is_finite()
            || s.damping_ns_m <= 0.
            || !s.deadband_m_s.is_finite()
            || s.deadband_m_s < 0.
        {
            return Err("Invalid damper coefficient or deadband".into());
        }
        let b = project(s.node_id, s.axis)?;
        if b.iter().all(|x| *x == 0.) {
            warnings.push(format!("Damper at node {} has no motion along its axis in the retained modes. Check constraints and mode count.", s.node_id));
        }
        devices.push(Device {
            b,
            c: s.damping_ns_m,
            threshold: s.deadband_m_s,
        });
    }
    let mut loads = vec![];
    for l in legs {
        for k in 0..2 {
            loads.push((project(l.nodes[k], l.axis)?, l.thrusts, k));
        }
    }
    let sus = solve_3d(&compiled.sus_input)?;
    let mut verification_issues = Vec::new();
    if occasional::uses_initial_stop_stiffness(net) {
        verification_issues.push(VerificationIssue::BilinearInitialStiffness);
        warnings.push(crate::BILINEAR_LIMITATION.into());
    }
    if compiled.span_mesh_limited {
        verification_issues.push(VerificationIssue::SpanMeshLimit);
    }
    let contact = occasional::sustained_contact_outcome(net, cond, opts, &compiled, &mut warnings)?
        .unwrap_or_else(|| {
            verification_issues.push(VerificationIssue::SustainedContactFallback);
            Vec::new()
        });
    let mut state = basis[0].clone();
    for mode in &basis {
        if !mode
            .element_forces
            .iter()
            .map(|e| e.element_id)
            .eq(state.element_forces.iter().map(|e| e.element_id))
            || !mode
                .reactions
                .iter()
                .map(|r| r.node_id)
                .eq(state.reactions.iter().map(|r| r.node_id))
        {
            return Err("Inconsistent modal recovery topology".into());
        }
    }
    let mut edge_peaks = Vec::new();
    let mut ratios = Vec::new();
    let mut supports = BTreeMap::<NodeId, Envelope>::new();
    // Reintegrate a smaller basis, including its own device forces. Do not
    // split a repeated eigenfrequency when choosing the comparison set.
    let mut reduced = n / 2;
    while reduced > 0 && (w[reduced] - w[reduced - 1]).abs() < 1e-5 * w[reduced] {
        reduced -= 1;
    }
    let mut small_q = vec![0.; reduced];
    let mut small_v = small_q.clone();
    let mut paired = BTreeMap::new();
    let mut reduced_peak = None::<f64>;
    let mut sample = |q: &[f64], time: f64, state: &mut AnalysisResults3D| -> Result<(), String> {
        for (i, f) in state.element_forces.iter_mut().enumerate() {
            macro_rules! sum_fields { ($($key:ident),*) => { $(f.$key=basis.iter().zip(q).map(|(m,x)|m.element_forces[i].$key*x).sum();)* }; }
            sum_fields!(n_start, n_end, mx_start, mx_end, my_start, my_end, mz_start, mz_end);
        }
        let (edges, ratio) = occasional::occasional_edges(
            &compiled,
            &sus,
            &contact,
            std::slice::from_ref(state),
            net,
            opts,
            DEFAULT_OCCASIONAL_K_FACTOR,
            &mut warnings,
        )?;
        if q.len() < n {
            reduced_peak = Some(reduced_peak.unwrap_or(0.).max(ratio));
            return Ok(());
        }
        ratios.push(ratio);
        for (i, e) in edges.into_iter().enumerate() {
            if !e.ratio.is_finite() || !e.total_stress_mpa.is_finite() {
                return Err("Non-finite transient stress".into());
            }
            let peak = EdgePeak {
                time_s: time,
                stress: e,
            };
            if i == edge_peaks.len() {
                edge_peaks.push(peak)
            } else if peak.stress.ratio > edge_peaks[i].stress.ratio {
                edge_peaks[i] = peak
            }
        }
        Ok(())
    };
    let mut q = vec![0.; n];
    sample(&q, 0., &mut state)?;
    if reduced > 0 {
        sample(&small_q, 0., &mut state)?;
    }
    let mut v = q.clone();
    let mut peaks = vec![0.];
    let mut reactions = vec![vec![]; devices.len()];
    let mut device_full = vec![DamperResponse::default(); devices.len()];
    let mut device_small = device_full.clone();
    let mut differences = vec![DamperDifference::default(); devices.len()];
    let mut max_step: f64 = 0.;
    for (j, pair) in t.windows(2).enumerate() {
        let h = pair[1] - pair[0];
        max_step = max_step.max(h);
        let mut p = vec![0.; n];
        for (b, f, k) in &loads {
            let avg = (f[j][*k] + f[j + 1][*k]) / 2.;
            for i in 0..n {
                p[i] += b[i] * avg;
            }
        }
        // Recover both peak sets identically. The smaller basis has its own damper
        // forces, so its projected loads must stay separate from the full solve.
        let mut small_step = None;
        let mut small_forces = None;
        for (q, v, mut p) in [
            (&mut small_q, &mut small_v, p[..reduced].to_vec()),
            (&mut q, &mut v, p),
        ] {
            if q.is_empty() {
                continue;
            }
            let mut mid = q.clone();
            let (forces, velocity) =
                advance(q, v, &w[..p.len()], modal.damping_ratio, h, &p, &devices)?;
            let responses = if q.len() == n {
                &mut device_full
            } else {
                &mut device_small
            };
            for ((response, device), &force) in responses.iter_mut().zip(&devices).zip(&forces) {
                response.include(force, dot(&device.b, &velocity), pair[0] + h / 2., h)?;
            }
            sample(q, pair[1], &mut state)?;
            // R_mode already subtracts omega² M_r phi. Restore the projected
            // excitation on restrained DOFs and subtract the actual nodal load.
            for (x, after) in mid.iter_mut().zip(q.iter()) {
                *x = (*x + after) / 2.;
            }
            let mut applied = HashMap::<NodeId, [f64; 3]>::new();
            let mut add = |id, axis: [f64; 3], force: f64| {
                let entry = applied.entry(id).or_default();
                let norm = dot(&axis, &axis).sqrt();
                for k in 0..3 {
                    entry[k] += force * axis[k] / norm / 1000.;
                }
            };
            for l in legs {
                for k in 0..2 {
                    add(
                        l.nodes[k],
                        l.axis,
                        (l.thrusts[j][k] + l.thrusts[j + 1][k]) / 2.,
                    );
                }
            }
            for ((s, d), f) in dampers.iter().zip(&devices).zip(&forces) {
                add(s.node_id, s.axis, *f);
                for (load, projection) in p.iter_mut().zip(&d.b) {
                    *load += projection * f;
                }
            }
            for (i, r) in state.reactions.iter_mut().enumerate() {
                let id = r.node_id;
                let correction = |k| {
                    let Some(&idx) = dofs.map.get(&(id, k)) else {
                        return 0.;
                    };
                    if idx < dofs.n_free {
                        return 0.;
                    }
                    mass_shapes
                        .iter()
                        .zip(&p)
                        .map(|(m, x)| m[idx] * x)
                        .sum::<f64>()
                        - applied
                            .get(&id)
                            .and_then(|a| a.get(k))
                            .copied()
                            .unwrap_or(0.)
                };
                macro_rules! reaction {
                    ($key:ident,$k:expr) => {
                        r.$key = basis
                            .iter()
                            .zip(&mid)
                            .map(|(m, x)| m.reactions[i].$key * x)
                            .sum::<f64>()
                            + correction($k);
                    };
                }
                reaction!(fx, 0);
                reaction!(fy, 1);
                reaction!(fz, 2);
                reaction!(mx, 3);
                reaction!(my, 4);
                reaction!(mz, 5);
            }
            let current =
                occasional::aggregate_reactions(&state.reactions, &compiled.ground_to_pipe);
            // Pair only reactions from this interval and the same physical support.
            // The reduced basis needs just this interval, even when recording.
            if q.len() != n {
                small_step = Some(current);
                small_forces = Some(forces);
                continue;
            }
            if let Some(smaller) = small_forces.take() {
                for ((delta, low), &full) in differences.iter_mut().zip(smaller).zip(&forces) {
                    delta.include(pair[0] + h / 2., low, full);
                }
            }
            for (node_id, (force_kn, moment_knm)) in current {
                let r = SupportPeak {
                    node_id,
                    time_s: (pair[0] + pair[1]) / 2.,
                    force_kn,
                    moment_knm,
                };
                if let Some(row) = support_history.get_mut(&node_id) {
                    row.times_s.push(r.time_s);
                    row.force_kn.push(r.force_kn);
                    row.moment_knm.push(r.moment_knm);
                }
                if let Some(step) = &small_step {
                    let &(force_kn, moment_knm) = step
                        .get(&node_id)
                        .ok_or("Inconsistent support topology in reduced history")?;
                    PairedEnvelope::include(
                        &mut paired,
                        SupportPeak {
                            force_kn,
                            moment_knm,
                            ..r
                        },
                        r,
                    );
                }
                supports
                    .entry(node_id)
                    .and_modify(|peaks| peaks.include(r))
                    .or_insert(Envelope {
                        force: r,
                        moment: r,
                    });
            }
            for (row, f) in reactions.iter_mut().zip(forces) {
                row.push(f);
            }
        }
        let mut peak: f64 = 0.;
        for (row, slot) in shapes.values() {
            let mut u = [0.; 3];
            for (x, a) in row.iter().zip(&q) {
                for k in 0..3 {
                    u[k] += x[k] * a;
                }
            }
            if let Some(index) = slot {
                probe_motion[*index].translation_m.push(u);
            }
            peak = peak.max(dot(&u, &u).sqrt());
        }
        peaks.push(peak);
    }
    probe_motion.retain(|probe| {
        if probe.translation_m.iter().flatten().all(|v| v.is_finite()) {
            return true;
        }
        warnings.push(format!("Non-finite probe motion at N{} omitted.", probe.node_id));
        false
    });
    support_history.retain(|id, row| {
        if row.times_s.is_empty() {
            return false; // A motion probe may be a free node.
        }
        if row.times_s.len() == t.len() - 1
            && row.times_s.iter().all(|v| v.is_finite())
            && row.force_kn.iter().chain(&row.moment_knm).flatten().all(|v| v.is_finite())
        {
            return true;
        }
        warnings.push(format!("Incomplete or non-finite support history at N{id} omitted."));
        false
    });
    let peak_ratio = ratios.iter().copied().fold(0., f64::max);
    if let Some(low) = reduced_peak {
        if (peak_ratio - low).abs() > 0.05 * peak_ratio || (low <= 1.) != (peak_ratio <= 1.) {
            verification_issues.push(VerificationIssue::ModeSensitive);
            warnings.push(format!("Mode-sensitive stress: peak utilization {:.2}% with {reduced} modes and {:.2}% with {n}. Increase mode count and refine the time grid before using these results.",100.*low,100.*peak_ratio));
        }
    }
    let damper_summaries: Vec<_> = dampers
        .iter()
        .cloned()
        .zip(device_full)
        .zip(device_small)
        .zip(differences)
        .enumerate()
        .map(|(i, (((device, full), small), mut delta))| {
            let reduced = (reduced > 0).then_some(small);
            // The existing sensitivity threshold uses kN. Devices report N.
            let force_sensitive = reduced.map(|r| {
                sensitive(r.peak_force_n.abs() / 1000., full.peak_force_n.abs() / 1000.)
            });
            let force_difference = reduced.map(|_| {
                delta.sensitive = delta.magnitude_n / 1000. > review_threshold(full.peak_force_n.abs() / 1000.);
                delta
            });
            if force_sensitive == Some(true) || delta.sensitive {
                warnings.push(format!("Mode-sensitive damper {} at N{}. Refine the mode count and time grid before using this force.", i + 1, device.node_id));
            }
            DamperSummary { device, full, reduced, force_sensitive, force_difference }
        }).collect();
    let support_sensitivity: Vec<_> = paired
        .iter()
        .map(|(node, small)| supports[node].compare(small, reduced, n, &mut warnings))
        .collect();
    warnings.push("Modal truncation excludes residual flexibility and missing mass. Verify stress and device force convergence independently. Hydraulic feedback and transient wall pressure stresses are excluded.".into());
    if max_step * w.iter().copied().fold(0., f64::max) > 2. * PI / 20. {
        verification_issues.push(VerificationIssue::CoarseTimeStep);
        warnings.push("Fewer than 20 samples per shortest retained period. Refine the hydraulic time grid and check convergence.".into());
    }
    warnings.push("Linear supports, viscous dampers with velocity deadband. Forces sampled at interval midpoints. Static occasional stresses exclude transient response.".into());
    Ok(History {
        verified: verify_peaks(&mut edge_peaks, &verification_issues),
        verification_issues,
        support_mode_check: LoadModeCheck::summarize(support_sensitivity.iter().map(|row| {
            row.force_sensitive
                || row.moment_sensitive
                || row.force_difference.sensitive
                || row.moment_difference.sensitive
        })),
        damper_mode_check: LoadModeCheck::summarize(
            damper_summaries
                .iter()
                .filter_map(|row| Some(row.force_sensitive? || row.force_difference?.sensitive)),
        ),
        edge_peaks,
        governing_ratio: ratios,
        reduced_modes: reduced,
        reduced_peak_ratio: reduced_peak,
        support_sensitivity,
        support_peaks: supports.values().map(|r| r.force).collect(),
        support_moment_peaks: supports.into_values().map(|r| r.moment).collect(),
        support_history: support_history.into_values().collect(),
        frequencies_hz: w.iter().map(|o| o / (2. * PI)).collect(),
        times_s: t.to_vec(),
        max_displacement_m: peaks,
        probe_motion,
        damper_forces_n: reactions,
        damper_summaries,
        warnings,
    })
}

#[test]
fn sensitivity_uses_the_full_peak_and_a_noise_floor() {
    assert!(!sensitive(96., 100.));
    assert!(!sensitive(105., 100.));
    assert!(sensitive(106., 100.));
    assert!(sensitive(94., 100.));
    assert!(!sensitive(1e-8, 0.));
    assert!(sensitive(1., 0.));
}

#[test]
fn moment_alone_can_require_review_at_a_different_time() {
    let a = SupportPeak {
        node_id: 2,
        time_s: 0.1,
        force_kn: [3., -4., 0.],
        moment_knm: [0.; 3],
    };
    let b = SupportPeak {
        time_s: 0.2,
        force_kn: [-1., 0., 0.],
        moment_knm: [0., 0., -2.],
        ..a
    };
    let mut paired = BTreeMap::new();
    PairedEnvelope::include(&mut paired, a, a);
    PairedEnvelope::include(
        &mut paired,
        SupportPeak {
            moment_knm: [0.; 3],
            ..b
        },
        b,
    );
    let mut full = Envelope {
        force: a,
        moment: a,
    };
    full.include(b);
    full.include(SupportPeak { time_s: 0.3, ..b });
    let mut warnings = vec![];
    let result = full.compare(&paired[&2], 1, 3, &mut warnings);
    assert!(!result.force_sensitive && result.moment_sensitive);
    assert_eq!(full.force.time_s, a.time_s);
    assert_eq!(full.moment.time_s, b.time_s);
    assert_eq!(full.moment.force_kn, b.force_kn);
    assert_eq!(full.moment.moment_knm, b.moment_knm);
    assert_eq!(warnings.len(), 1);
    assert!(warnings[0].contains("peak moment magnitude"));
}

#[test]
fn equal_peak_norms_can_hide_reversal_and_rotated_moments() {
    let a = SupportPeak {
        node_id: 1,
        time_s: 0.12,
        force_kn: [1., 0., 0.],
        moment_knm: [0., 2., 0.],
    };
    let b = SupportPeak {
        force_kn: [-1., 0., 0.],
        moment_knm: [2., 0., 0.],
        ..a
    };
    let mut paired = BTreeMap::new();
    PairedEnvelope::include(&mut paired, a, b);
    PairedEnvelope::include(
        &mut paired,
        SupportPeak { time_s: 0.2, ..a },
        SupportPeak { time_s: 0.2, ..b },
    );
    let mut warnings = Vec::new();
    let result = Envelope {
        force: b,
        moment: b,
    }
    .compare(&paired[&1], 2, 4, &mut warnings);
    assert!(!result.force_sensitive && !result.moment_sensitive);
    assert!(result.force_difference.sensitive && result.moment_difference.sensitive);
    assert_eq!(result.force_difference.time_s, a.time_s);
    assert_eq!(result.force_difference.magnitude, 2.);
    assert_eq!(result.moment_difference.magnitude, 8_f64.sqrt());
    assert_eq!(warnings.len(), 1);
}

#[test]
fn step_response_and_deadband() {
    let mut q = [0.];
    let mut v = [0.];
    for _ in 0..1000 {
        advance(&mut q, &mut v, &[2.], 0., PI / 2000., &[4.], &[]).unwrap();
    }
    assert!((q[0] - 2.).abs() < 1e-9);
    for (threshold, expected) in [(0., -1.), (0.5, -0.5), (2., 0.)] {
        let d = Device {
            b: vec![1.],
            c: 2.,
            threshold,
        };
        let (f, _) = advance(&mut [0.], &mut [1.], &[0.], 0., 1., &[0.], &[d]).unwrap();
        assert!((f[0] - expected).abs() < 1e-12);
    }
}

#[test]
fn coupled_devices_dissipate_energy_and_converge_in_time() {
    // Two identical oscillators. Along the diagonal the added damping is 0.8,
    // orthogonal to it the response remains an undamped cosine.
    let root = 0.5_f64.sqrt();
    let device = Device {
        b: vec![root, root],
        c: 0.8,
        threshold: 0.,
    };
    let run = |steps: usize| {
        let mut q = [1., 0.];
        let mut v = [0., 0.];
        let h = 1. / steps as f64;
        let mut energy = 2.;
        for _ in 0..steps {
            let (forces, _) = advance(
                &mut q,
                &mut v,
                &[2., 2.],
                0.,
                h,
                &[0., 0.],
                std::slice::from_ref(&device),
            )
            .unwrap();
            let next = 0.5 * dot(&v, &v) + 2. * dot(&q, &q);
            assert!((energy - next - h * forces[0].powi(2) / device.c).abs() < 1e-12);
            energy = next;
        }
        let wd = (4.0_f64 - 0.16).sqrt();
        let damped = (-0.4_f64).exp() * (wd.cos() + 0.4 / wd * wd.sin());
        (q[0] - (damped + 2.0_f64.cos()) / 2.).abs()
    };
    let coarse = run(50);
    let fine = run(100);
    assert!(fine < coarse / 3.9 && fine < 0.0001);
}

#[test]
fn unverified_history_preserves_stresses_but_never_returns_passing_edges() {
    let peak = |ratio| EdgePeak {
        time_s: 1.0,
        stress: OccasionalEdgeResult {
            edge_id: 1,
            sl_mpa: 25.0,
            s_occ_mpa: ratio * 100.0 - 25.0,
            total_stress_mpa: ratio * 100.0,
            allowable_mpa: 100.0,
            ratio,
            passed: ratio <= 1.0,
        },
    };
    let mut edges = [peak(0.5), peak(1.0), peak(1.1)];
    assert!(verify_peaks(&mut edges, &[]));
    assert!(edges[0].stress.passed && edges[1].stress.passed && !edges[2].stress.passed);
    for issue in [
        VerificationIssue::BilinearInitialStiffness,
        VerificationIssue::SustainedContactFallback,
        VerificationIssue::SpanMeshLimit,
        VerificationIssue::ModeSensitive,
        VerificationIssue::CoarseTimeStep,
    ] {
        let mut edges = [peak(0.5), peak(1.0), peak(1.1)];
        assert!(!verify_peaks(&mut edges, &[issue]));
        assert!(edges.iter().all(|e| !e.stress.passed));
        assert_eq!(edges[0].stress.ratio, 0.5);
        assert_eq!(edges[2].stress.s_occ_mpa, peak(1.1).stress.s_occ_mpa);
    }
}
