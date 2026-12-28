//! 3D modal analysis and CQC / SRSS response spectrum analysis for piping networks.
//!
//! Built directly on `dedaliano_engine::solver::modal::solve_modal_3d` with consistent
//! mass matrices covering pipe metal, internal fluid contents, external insulation, and
//! valve body mass. All quantities use SI units (m, kg, kN, Hz, rad/s, s).

use std::collections::{BTreeMap, HashMap};
use std::f64::consts::PI;

use dedaliano_engine::solver::dof::DofNumbering;
use dedaliano_engine::solver::linear::{prepare_static_3d, solve_3d, PreparedStatic3D};
use dedaliano_engine::solver::mass_matrix::assemble_mass_matrix_3d_sparse_block;
use dedaliano_engine::solver::modal::{solve_modal_3d, ModalResult3D};
use dedaliano_engine::types::{
    AnalysisResults3D, LineMass, SolverInput3D, SolverLoad3D, SolverMaterial, SolverNodalLoad3D,
};
use piping_ir::units::GRAVITY;
use piping_ir::{EdgeId, EdgeKind, NodeId, OperatingCondition, PipingNetwork};
use serde::{Deserialize, Serialize};

use crate::compiler::{compile_network, CompiledModel};
use crate::StressOptions;

/// Configuration options for 3D piping modal analysis.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct ModalOptions {
    /// Number of lowest positive-frequency modes to extract (default `12`).
    pub num_modes: usize,
    /// Include internal fluid contents mass (`A_bore * rho_fluid`) in the consistent mass matrix.
    pub include_fluid_mass: bool,
    /// Include external pipe insulation mass in the consistent mass matrix.
    pub include_insulation_mass: bool,
    /// Modal viscous damping ratio `ξ` (default `0.05`, 5% ASME/ASCE piping damping).
    pub damping_ratio: f64,
    /// Target cumulative modal mass participation ratio (default `0.90` per ASCE 7 §12.9.1).
    pub min_mass_participation: f64,
}

impl Default for ModalOptions {
    fn default() -> Self {
        Self {
            num_modes: 12,
            include_fluid_mass: true,
            include_insulation_mass: true,
            damping_ratio: 0.05,
            min_mass_participation: 0.90,
        }
    }
}

/// Summary properties of one extracted 3D structural vibration mode.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PipeModeSummary {
    /// 1-based mode index ordered by ascending frequency.
    pub mode_number: usize,
    /// Natural frequency `f` (Hz).
    pub frequency_hz: f64,
    /// Natural period `T = 1 / f` (s).
    pub period_s: f64,
    /// Circular natural frequency `ω = 2π f` (rad/s).
    pub omega_rad_s: f64,
    /// Modal participation factor `Γ_x` (referenced to the unit-normalized mode shape).
    pub participation_x: f64,
    /// Modal participation factor `Γ_y` (referenced to the unit-normalized mode shape).
    pub participation_y: f64,
    /// Modal participation factor `Γ_z` (referenced to the unit-normalized mode shape).
    pub participation_z: f64,
    /// Modal effective mass participation ratio in global X (`M_eff,x / M_total`).
    pub mass_ratio_x: f64,
    /// Modal effective mass participation ratio in global Y (`M_eff,y / M_total`).
    pub mass_ratio_y: f64,
    /// Modal effective mass participation ratio in global Z (`M_eff,z / M_total`).
    pub mass_ratio_z: f64,
    /// Maximum translational mode-shape amplitude across all nodes (dimensionless / normalized m).
    pub max_modal_disp_m: f64,
}

/// Complete 3D modal analysis output for a `PipingNetwork`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModalAnalysisResult {
    /// Diagnostics of the retained basis. Missing in legacy summaries.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modal_diagnostics: Option<transient::ModalDiagnostics>,
    /// Optional display geometry, excluded from spectrum and transient summaries.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shape_mesh: Option<ShapeMesh>,
    /// The straight-span mesh or its frequency target hit a refinement limit.
    #[serde(default)]
    pub span_mesh_limited: bool,
    pub modes: Vec<PipeModeSummary>,
    /// Lowest positive natural frequency `f_1` (Hz).
    pub fundamental_frequency_hz: f64,
    /// Total participating structural + contents mass (kg).
    pub total_mass_kg: f64,
    pub cumulative_mass_ratio_x: f64,
    pub cumulative_mass_ratio_y: f64,
    pub cumulative_mass_ratio_z: f64,
    /// Actual target for this basis. Legacy summaries did not record it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_mass_participation: Option<f64>,
    pub meets_90_percent_mass_x: bool,
    pub meets_90_percent_mass_y: bool,
    pub meets_90_percent_mass_z: bool,
    pub warnings: Vec<String>,
}

/// Modal combination rule for response spectrum analysis.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
#[derive(Default)]
pub enum ModalCombinationRule {
    /// Square-Root-of-Sum-of-Squares (for well-separated modes).
    Srss,
    /// Complete Quadratic Combination (Der Kiureghian 1981; accounts for closely spaced modes).
    #[default]
    Cqc,
}


/// Single `(period, spectral acceleration)` point on a design response spectrum.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpectrumPoint {
    /// Vibration period `T` (s).
    pub period_s: f64,
    /// Spectral pseudo-acceleration `S_a` in multiples of `g`.
    pub sa_g: f64,
}

/// Response spectrum excitation specification.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct ResponseSpectrumSpec {
    /// Tabulated `(period_s, sa_g)` spectrum curve.
    pub points: Vec<SpectrumPoint>,
    /// Ground excitation direction vector `[dx, dy, dz]` (automatically normalized to unit length).
    pub direction: [f64; 3],
    /// Uniform modal damping ratio `ξ` used for CQC cross-modal correlation (default `0.05`).
    pub damping_ratio: f64,
    /// Modal combination rule (`Cqc` default, or `Srss`).
    pub combination_rule: ModalCombinationRule,
    /// Scalar multiplier applied to spectral accelerations (e.g. `I_p / R_p` or ASD factor, default `1.0`).
    pub scale_factor: f64,
}

impl Default for ResponseSpectrumSpec {
    fn default() -> Self {
        Self {
            points: asce7_design_spectrum(1.0, 0.6, 8.0),
            direction: [1.0, 0.0, 0.0],
            damping_ratio: 0.05,
            combination_rule: ModalCombinationRule::Cqc,
            scale_factor: 1.0,
        }
    }
}

/// Combined spectral translational displacement response at a piping node.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NodeSpectrumResponse {
    pub node_id: NodeId,
    pub ux_m: f64,
    pub uy_m: f64,
    pub uz_m: f64,
    pub resultant_disp_m: f64,
}

/// Complete 3D response spectrum analysis output.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResponseSpectrumResult {
    pub modal: ModalAnalysisResult,
    pub combination_rule: ModalCombinationRule,
    /// Normalized unit excitation direction `[dx, dy, dz]`.
    pub direction: [f64; 3],
    /// Combined modal base shear components `[Vx, Vy, Vz]` (kN).
    pub base_shear_kn: [f64; 3],
    /// Resultant total base shear magnitude `sqrt(Vx² + Vy² + Vz²)` (kN).
    pub total_base_shear_kn: f64,
    /// Peak combined translational displacement magnitude across the structure (m).
    pub max_displacement_m: f64,
    pub node_responses: Vec<NodeSpectrumResponse>,
    /// Scaled spectral acceleration `Sa(T_k) * scale_factor` (in `g`) evaluated for each mode.
    pub modal_sa_g: Vec<f64>,
    pub warnings: Vec<String>,
}

/// Generates an ASCE 7 Chapter 11 (§11.4.6) design response spectrum curve
/// `(period_s, sa_g)` from `S_DS`, `S_D1`, and long-period transition `T_L`:
/// - `T < T_0 = 0.2 * S_D1 / S_DS`: `S_a(T) = S_DS * (0.4 + 0.6 * T / T_0)`
/// - `T_0 <= T <= T_S = S_D1 / S_DS`: `S_a(T) = S_DS`
/// - `T_S < T <= T_L`: `S_a(T) = S_D1 / T`
/// - `T > T_L`: `S_a(T) = S_D1 * T_L / T^2`
pub fn asce7_design_spectrum(sds_g: f64, sd1_g: f64, tl_s: f64) -> Vec<SpectrumPoint> {
    let sds = if sds_g.is_finite() { sds_g.max(0.0) } else { 0.0 };
    let sd1 = if sd1_g.is_finite() { sd1_g.max(0.0) } else { 0.0 };
    let tl_raw = if tl_s.is_finite() { tl_s.max(0.0) } else { 0.0 };

    if sds <= 0.0 {
        return vec![
            SpectrumPoint {
                period_s: 0.0,
                sa_g: 0.0,
            },
            SpectrumPoint {
                period_s: 10.0,
                sa_g: 0.0,
            },
        ];
    }

    if sd1 <= 0.0 {
        return vec![
            SpectrumPoint {
                period_s: 0.0,
                sa_g: 0.4 * sds,
            },
            SpectrumPoint {
                period_s: 0.1,
                sa_g: sds,
            },
            SpectrumPoint {
                period_s: 10.0,
                sa_g: sds,
            },
        ];
    }

    let ts = sd1 / sds;
    let t0 = 0.2 * ts;
    let tl = tl_raw.max(ts);
    let t_max = (2.0 * tl).max(ts + 4.0).max(10.0);

    let eval_sa = |t: f64| -> f64 {
        if t <= 0.0 {
            0.4 * sds
        } else if t < t0 {
            sds * (0.4 + 0.6 * t / t0)
        } else if t <= ts {
            sds
        } else if t <= tl {
            sd1 / t
        } else {
            sd1 * tl / (t * t)
        }
    };

    let mut periods = vec![0.0, t0, ts];

    // Dense log-spaced sampling on the 1/T decay branch (ts, tl].
    if tl > ts * (1.0 + 1e-9) {
        let n_decay = 48usize;
        let ln_start = ts.ln();
        let ln_end = tl.ln();
        for i in 1..=n_decay {
            let frac = i as f64 / n_decay as f64;
            periods.push((ln_start + frac * (ln_end - ln_start)).exp());
        }
    }

    // Log-spaced sampling on the 1/T^2 long-period tail (tl, t_max].
    if t_max > tl * (1.0 + 1e-9) {
        let n_tail = 24usize;
        let ln_start = tl.ln();
        let ln_end = t_max.ln();
        for i in 1..=n_tail {
            let frac = i as f64 / n_tail as f64;
            periods.push((ln_start + frac * (ln_end - ln_start)).exp());
        }
    }

    periods.sort_by(|a, b| a.total_cmp(b));
    let mut out: Vec<SpectrumPoint> = Vec::with_capacity(periods.len());
    for t in periods {
        if let Some(last) = out.last() {
            if (t - last.period_s).abs() <= 1e-12 {
                continue;
            }
        }
        out.push(SpectrumPoint {
            period_s: t,
            sa_g: eval_sa(t),
        });
    }
    out
}

/// Linearly interpolates spectral acceleration `S_a` (in `g`) at `period_s` from a
/// tabulated response spectrum, clamping outside the table's period range.
pub fn interpolate_spectrum(points: &[SpectrumPoint], period_s: f64) -> f64 {
    if points.is_empty() || !period_s.is_finite() {
        return 0.0;
    }

    let is_sorted = points
        .windows(2)
        .all(|w| w[0].period_s <= w[1].period_s);

    if is_sorted {
        interpolate_sorted_spectrum(points, period_s)
    } else {
        let mut sorted = points.to_vec();
        sorted.sort_by(|a, b| a.period_s.total_cmp(&b.period_s));
        interpolate_sorted_spectrum(&sorted, period_s)
    }
}

fn interpolate_sorted_spectrum(points: &[SpectrumPoint], period_s: f64) -> f64 {
    if period_s <= points[0].period_s {
        return points[0].sa_g;
    }
    let last = points.len() - 1;
    if period_s >= points[last].period_s {
        return points[last].sa_g;
    }

    let idx = points.partition_point(|p| p.period_s < period_s);
    if idx == 0 {
        return points[0].sa_g;
    }
    let p0 = points[idx - 1];
    let p1 = points[idx];
    let dt = p1.period_s - p0.period_s;
    if dt <= 0.0 {
        return p0.sa_g;
    }
    let frac = (period_s - p0.period_s) / dt;
    p0.sa_g + frac * (p1.sa_g - p0.sa_g)
}

/// Der Kiureghian (1981) exact CQC cross-modal correlation coefficient `ρ_ij` for
/// circular frequencies `omega_i`, `omega_j` (rad/s) and modal damping ratios `xi_i`, `xi_j`.
///
/// ```text
/// r = ω_j / ω_i
/// ρ_ij = [8 * sqrt(ξ_i ξ_j) * (ξ_i + r ξ_j) * r^(3/2)]
///        / [(1 - r^2)^2 + 4 ξ_i ξ_j r (1 + r^2) + 4 (ξ_i^2 + ξ_j^2) r^2]
/// ```
pub fn cqc_correlation(omega_i: f64, omega_j: f64, xi_i: f64, xi_j: f64) -> f64 {
    if !(omega_i.is_finite()
        && omega_j.is_finite()
        && xi_i.is_finite()
        && xi_j.is_finite()
        && omega_i > 0.0
        && omega_j > 0.0
        && xi_i >= 0.0
        && xi_j >= 0.0)
    {
        return 0.0;
    }

    let r = omega_j / omega_i;
    if (r - 1.0).abs() <= 1e-12 && (xi_i - xi_j).abs() <= 1e-12 {
        return 1.0;
    }
    if xi_i == 0.0 && xi_j == 0.0 {
        return 0.0;
    }

    let r2 = r * r;
    let num = 8.0 * (xi_i * xi_j).sqrt() * (xi_i + r * xi_j) * r.powf(1.5);
    let den = (1.0 - r2).powi(2)
        + 4.0 * xi_i * xi_j * r * (1.0 + r2)
        + 4.0 * (xi_i * xi_i + xi_j * xi_j) * r2;

    if den > 0.0 && num.is_finite() && den.is_finite() {
        (num / den).clamp(0.0, 1.0)
    } else {
        0.0
    }
}

/// Display stations include span subdivisions and trimmed elbows. Indices are
/// shared by all modes. No physical vibration amplitudes are implied.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ShapeMesh {
    pub positions_m: Vec<[f64; 3]>,
    /// [edge id, start station index, end station index]
    pub members: Vec<[usize; 3]>,
    /// Translation vectors scaled to unit peak per mode, in summary order.
    pub shapes: Vec<Vec<[f64; 3]>>,
}

fn shape_mesh(compiled: &CompiledModel, raw: &ModalResult3D) -> ShapeMesh {
    let frame = &compiled.sus_input;
    let mut positions_m = Vec::new();
    let mut indices = HashMap::new();
    let mut station = |id: usize| {
        *indices.entry(id).or_insert_with(|| {
            let n = &frame.nodes[&id.to_string()];
            positions_m.push([n.x + compiled.plan_offset[0], n.y + compiled.plan_offset[1], n.z]);
            positions_m.len() - 1
        })
    };
    let members = compiled.elements.iter().map(|m| {
        let e = &frame.elements[&m.solver_element_id.to_string()];
        [m.edge_id, station(e.node_i), station(e.node_j)]
    }).collect();
    // Bound serialization cost for large jobs without truncating an eigenvector.
    let limit = 250_000 / positions_m.len().max(1);
    let shapes = raw.modes.iter().take(limit).map(|mode| {
        let mut offsets = vec![[0.; 3]; indices.len()];
        let mut peak = 0_f64;
        for d in &mode.displacements {
            if let Some(&i) = indices.get(&d.node_id) {
                offsets[i] = [d.ux, d.uy, d.uz];
                peak = peak.max(d.ux.hypot(d.uy).hypot(d.uz));
            }
        }
        if peak > 0. {
            for value in offsets.iter_mut().flatten() {
                *value /= peak;
            }
        }
        offsets
    }).collect();
    ShapeMesh { positions_m, members, shapes }
}

/// Runs a 3D natural-frequency and mode-shape analysis of a `PipingNetwork` using
/// `dedaliano-engine`'s sparse Lanczos consistent-mass eigensolver.
pub fn solve_modal_piping(
    net: &PipingNetwork,
    opts: &ModalOptions,
) -> Result<ModalAnalysisResult, String> {
    let (compiled, _, raw_modal, mut warnings) = run_raw_modal(net, opts)?;
    let mut summary = summarize_modal(&raw_modal, opts, compiled.span_mesh_limited, &mut warnings);
    let mesh = shape_mesh(&compiled, &raw_modal);
    if mesh.shapes.len() < summary.modes.len() {
        summary.warnings.push(format!("Animation available for the first {} modes due to mesh size.", mesh.shapes.len()));
    }
    summary.shape_mesh = Some(mesh);
    Ok(summary)
}

/// Runs a 3D response spectrum analysis of a `PipingNetwork` using CQC or SRSS modal
/// combination, returning directional base shears and combined nodal displacements.
pub fn solve_response_spectrum(
    net: &PipingNetwork,
    modal_opts: &ModalOptions,
    spectrum: &ResponseSpectrumSpec,
) -> Result<ResponseSpectrumResult, String> {
    if spectrum.points.is_empty() {
        return Err("Response spectrum must contain at least one (period, sa) point".into());
    }
    solve_response_spectrum_with(net, modal_opts, spectrum, |period| {
        interpolate_spectrum(&spectrum.points, period)
    })
}

pub(crate) fn solve_response_spectrum_with(
    net: &PipingNetwork,
    modal_opts: &ModalOptions,
    spectrum: &ResponseSpectrumSpec,
    spectral_acceleration: impl Fn(f64) -> f64,
) -> Result<ResponseSpectrumResult, String> {
    let dir = spectrum_direction(spectrum)?;

    validate_spectrum_spec(spectrum)?;

    let (compiled, _, raw_modal, warnings) = run_raw_modal(net, modal_opts)?;
    spectrum_from_modal(net, modal_opts, spectrum, dir, &spectral_acceleration, &raw_modal, compiled.span_mesh_limited, warnings)
}

fn validate_spectrum_spec(spectrum: &ResponseSpectrumSpec) -> Result<(), String> {
    if !(spectrum.damping_ratio.is_finite()
        && spectrum.damping_ratio >= 0.0
        && spectrum.damping_ratio < 1.0)
    {
        return Err(format!(
            "Response spectrum damping_ratio must be in [0, 1), got {}",
            spectrum.damping_ratio
        ));
    }
    if !(spectrum.scale_factor.is_finite() && spectrum.scale_factor >= 0.0) {
        return Err(format!(
            "Response spectrum scale_factor must be finite and >= 0, got {}",
            spectrum.scale_factor
        ));
    }
    Ok(())
}

/// Unit excitation direction of a spectrum, or an error for a zero or non-finite vector.
fn spectrum_direction(spectrum: &ResponseSpectrumSpec) -> Result<[f64; 3], String> {
    if !spectrum.direction.iter().all(|v| v.is_finite()) {
        return Err("Response spectrum direction contains non-finite values".into());
    }
    let n = spectrum.direction.iter().map(|v| v * v).sum::<f64>().sqrt();
    if !(n.is_finite() && n > 1e-12) {
        return Err("Response spectrum direction vector must be non-zero".into());
    }
    Ok(spectrum.direction.map(|v| v / n))
}

fn spectrum_from_modal(
    net: &PipingNetwork,
    modal_opts: &ModalOptions,
    spectrum: &ResponseSpectrumSpec,
    dir: [f64; 3],
    spectral_acceleration: &impl Fn(f64) -> f64,
    raw_modal: &ModalResult3D,
    span_mesh_limited: bool,
    mut warnings: Vec<String>,
) -> Result<ResponseSpectrumResult, String> {
    let modal = summarize_modal(raw_modal, modal_opts, span_mesh_limited, &mut warnings);

    let n_modes = raw_modal.modes.len();
    let omegas: Vec<f64> = raw_modal.modes.iter().map(|m| m.omega).collect();
    let mut modal_sa_g = Vec::with_capacity(n_modes);

    // Per-mode base shear in global X, Y, Z (kN).
    let mut vx_modes = Vec::with_capacity(n_modes);
    let mut vy_modes = Vec::with_capacity(n_modes);
    let mut vz_modes = Vec::with_capacity(n_modes);

    // Collect per-mode displacements indexed by solver node_id.
    let mut disp_modes_by_node: BTreeMap<NodeId, (Vec<f64>, Vec<f64>, Vec<f64>)> = BTreeMap::new();
    for mode in &raw_modal.modes {
        for d in &mode.displacements {
            disp_modes_by_node
                .entry(d.node_id)
                .or_insert_with(|| (Vec::with_capacity(n_modes), Vec::with_capacity(n_modes), Vec::with_capacity(n_modes)));
        }
    }

    for mode in &raw_modal.modes {
        let sa_g = spectral_acceleration(mode.period) * spectrum.scale_factor;
        let sa_mps2 = sa_g * GRAVITY;
        modal_sa_g.push(sa_g);

        // Directional modal participation factor Γ_d referenced to the published mode shape φ.
        let gamma_d = dir[0] * mode.participation_x
            + dir[1] * mode.participation_y
            + dir[2] * mode.participation_z;

        // Generalized modal mass M_k* = φ^T M φ (in tonnes) recovered from the dominant
        // axis where M_eff,α = Γ_α^2 * M_k*. This preserves exact cross-axis signs for CQC
        // and simplifies to V_{α,k} = M_eff,α * Sa_k for uniaxial excitation.
        let m_star_t = recover_modal_mass_tonnes(
            [
                mode.participation_x,
                mode.participation_y,
                mode.participation_z,
            ],
            [
                mode.effective_mass_x,
                mode.effective_mass_y,
                mode.effective_mass_z,
            ],
        );

        vx_modes.push(mode.participation_x * gamma_d * m_star_t * sa_mps2);
        vy_modes.push(mode.participation_y * gamma_d * m_star_t * sa_mps2);
        vz_modes.push(mode.participation_z * gamma_d * m_star_t * sa_mps2);

        let sd_factor = if mode.omega > 1e-12 {
            gamma_d * sa_mps2 / (mode.omega * mode.omega)
        } else {
            0.0
        };

        let mode_map: HashMap<usize, (f64, f64, f64)> = mode
            .displacements
            .iter()
            .map(|d| (d.node_id, (d.ux, d.uy, d.uz)))
            .collect();

        for (&nid, (uxs, uys, uzs)) in &mut disp_modes_by_node {
            let (px, py, pz) = mode_map.get(&nid).copied().unwrap_or((0.0, 0.0, 0.0));
            uxs.push(sd_factor * px);
            uys.push(sd_factor * py);
            uzs.push(sd_factor * pz);
        }
    }

    let xi = spectrum.damping_ratio;
    let rule = spectrum.combination_rule;

    let base_shear_kn = [
        combine_modal_responses(&vx_modes, &omegas, xi, rule),
        combine_modal_responses(&vy_modes, &omegas, xi, rule),
        combine_modal_responses(&vz_modes, &omegas, xi, rule),
    ];
    let total_base_shear_kn = (base_shear_kn[0].powi(2)
        + base_shear_kn[1].powi(2)
        + base_shear_kn[2].powi(2))
    .sqrt();

    let orig_node_ids: HashMap<NodeId, ()> = net.nodes.iter().map(|n| (n.id, ())).collect();
    let mut node_responses = Vec::with_capacity(net.nodes.len());
    let mut max_displacement_m = 0.0_f64;

    for (nid, (uxs, uys, uzs)) in &disp_modes_by_node {
        let ux_m = combine_modal_responses(uxs, &omegas, xi, rule);
        let uy_m = combine_modal_responses(uys, &omegas, xi, rule);
        let uz_m = combine_modal_responses(uzs, &omegas, xi, rule);
        let resultant_disp_m = (ux_m * ux_m + uy_m * uy_m + uz_m * uz_m).sqrt();
        max_displacement_m = max_displacement_m.max(resultant_disp_m);

        if orig_node_ids.contains_key(nid) {
            node_responses.push(NodeSpectrumResponse {
                node_id: *nid,
                ux_m,
                uy_m,
                uz_m,
                resultant_disp_m,
            });
        }
    }

    let spec_warnings = warnings.clone();
    Ok(ResponseSpectrumResult {
        modal,
        combination_rule: rule,
        direction: dir,
        base_shear_kn,
        total_base_shear_kn,
        max_displacement_m,
        node_responses,
        modal_sa_g,
        warnings: spec_warnings,
    })
}

fn validate_modal_options(opts: &ModalOptions) -> Result<(), String> {
    if opts.num_modes == 0 {
        return Err("ModalOptions.num_modes must be >= 1".into());
    }
    if !(opts.damping_ratio.is_finite() && opts.damping_ratio >= 0.0 && opts.damping_ratio < 1.0) {
        return Err(format!(
            "ModalOptions.damping_ratio must be in [0, 1), got {}",
            opts.damping_ratio
        ));
    }
    if !(opts.min_mass_participation.is_finite()
        && opts.min_mass_participation >= 0.0
        && opts.min_mass_participation <= 1.0)
    {
        return Err(format!(
            "ModalOptions.min_mass_participation must be in [0, 1], got {}",
            opts.min_mass_participation
        ));
    }
    Ok(())
}

fn run_raw_modal(
    net: &PipingNetwork,
    opts: &ModalOptions,
) -> Result<(CompiledModel, HashMap<String, f64>, ModalResult3D, Vec<String>), String> {
    let fallback_cond = OperatingCondition {
        id: "MODAL".into(),
        name: "Modal".into(),
        temperature_c: net.install_temperature_c,
        pressure_pa: 0.0,
        cycles: 7_000,
    };
    let cond = net.conditions.first().unwrap_or(&fallback_cond);
    let (compiled, _, densities, modal_res, warnings) =
        run_modal_on(net, cond, &StressOptions::default(), opts)?;
    Ok((compiled, densities, modal_res, warnings))
}

/// Frequency the pipes are first divided for in a modal analysis, and the largest one.
const FIRST_SPAN_MESH_HZ: f64 = 10.0;
const MAX_SPAN_MESH_HZ: f64 = 1.0e4;
/// Largest rise of that frequency between two solves: it halves the elements.
const SPAN_MESH_STEP: f64 = 4.0;

fn highest_mode_hz(raw: &ModalResult3D) -> f64 {
    raw.modes.iter().map(|m| m.frequency).fold(0.0, f64::max)
}

/// Compiles `net` at `cond` with linear supports and the given stress options and solves
/// its modes; also returns the modal solver input the modes belong to.
#[allow(clippy::type_complexity)]
fn run_modal_on(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    stress_opts: &StressOptions,
    opts: &ModalOptions,
) -> Result<(CompiledModel, SolverInput3D, HashMap<String, f64>, ModalResult3D, Vec<String>), String> {
    validate_modal_options(opts)?;
    // The pipes are divided for the highest mode solved. A coarse mesh overestimates it, so the
    // target rises by steps until it covers the modes found.
    let mut hz = FIRST_SPAN_MESH_HZ;
    let (mut compiled, solver_input, densities, modal_res) = loop {
        let linear_opts = StressOptions {
            use_nonlinear_contact: false,
            certify_linear: false,
            span_mesh_hz: Some(hz),
            ..stress_opts.clone()
        };
        let compiled = compile_network(net, cond, &linear_opts)?;
        let (solver_input, densities) = build_modal_solver_input(net, &compiled, opts)?;
        let solved = solve_modal_3d(&solver_input, &densities, opts.num_modes);
        let highest = match &solved {
            Ok(r) => highest_mode_hz(r),
            // A short pipe between two supports has no free node until it is divided.
            Err(_) => f64::INFINITY,
        };
        if highest <= hz || hz >= MAX_SPAN_MESH_HZ {
            break (compiled, solver_input, densities, solved?);
        }
        hz = highest.min(hz * SPAN_MESH_STEP).min(MAX_SPAN_MESH_HZ);
    };
    let mut warnings = compiled.warnings.clone();
    let highest = highest_mode_hz(&modal_res);
    if highest > hz {
        compiled.span_mesh_limited = true;
        warnings.push(format!(
            "Dynamic mesh target capped at {hz:.0} Hz below the highest solved mode ({highest:.2} Hz). Subdivide and verify frequency convergence."
        ));
    }

    if let Some(ref diag) = modal_res.finite_spectrum_diagnostic {
        warnings.push(diag.clone());
    }
    // The engine's own modal warnings (a non-orthogonal or duplicate basis, conditioning),
    // which the spectrum, the DLF and the participation masses all rest on.
    let mut solver = Vec::new();
    crate::merge_solver_diagnostics(&mut solver, "modal", &modal_res.structured_diagnostics);
    warnings.extend(solver.iter().map(|d| format!("Modal solver: {}", d.message)));
    if !modal_res.null_modes.is_empty() {
        warnings.push(format!(
            "Modal solver: {} zero-frequency mode(s): part of the model can move without straining. Check that the supports restrain it.",
            modal_res.null_modes.len()
        ));
    }

    Ok((compiled, solver_input, densities, modal_res, warnings))
}

/// Builds the 3D modal `SolverInput3D` (with `masses.line` in t/m for fluid, insulation,
/// and valve mass) and the material density map (`material_id -> kg/m³`) for pipe metal.
fn build_modal_solver_input(
    net: &PipingNetwork,
    compiled: &CompiledModel,
    opts: &ModalOptions,
) -> Result<(SolverInput3D, HashMap<String, f64>), String> {
    // Snubbers lock under vibration: the modal model holds them.
    let mut solver_input = compiled.with_snubbers(&compiled.sus_input, None);
    solver_input.loads.clear();
    solver_input.masses.line.clear();

    let edge_meta_by_id: HashMap<EdgeId, &crate::compiler::CompiledEdgeMeta> = compiled
        .edges
        .iter()
        .map(|em| (em.edge_id, em))
        .collect();

    let mut densities: HashMap<String, f64> = HashMap::new();
    // Rigidized valves and pumps carry a section area multiplied by `RIGID_STIFFNESS_FACTOR`,
    // and the engine takes metal mass as `density * A`. Those elements get their own material,
    // with the density divided by the same ratio, so their mass stays the nominal metal.
    let mut scaled_materials: HashMap<(usize, u64), usize> = HashMap::new();
    let mut next_material_id = solver_input.materials.values().map(|m| m.id).max().unwrap_or(0) + 1;

    // The B31J rigid lengths from a branch's intersection point to the run surface carry no
    // mass (B31J-2017 Figure C-2-3: "rigid element, zero weight"); the run elements carry it.
    let rigid_lengths: std::collections::HashSet<usize> =
        compiled.branch_rigid_lengths.iter().map(|r| r.rigid_id).collect();
    if !rigid_lengths.is_empty() {
        let massless = next_material_id;
        next_material_id += 1;
        for &id in &rigid_lengths {
            if let Some(e) = solver_input.elements.get_mut(&id.to_string()) {
                if let Some(base) = solver_input.materials.get(&e.material_id.to_string()).cloned() {
                    solver_input.materials.insert(massless.to_string(), SolverMaterial { id: massless, ..base });
                    e.material_id = massless;
                }
            }
        }
        densities.insert(massless.to_string(), 0.0);
    }

    for em in &compiled.elements {
        if rigid_lengths.contains(&em.solver_element_id) {
            continue;
        }
        let elem_key = em.solver_element_id.to_string();
        let Some(solver_elem) = solver_input.elements.get(&elem_key).cloned() else {
            continue;
        };
        let Some(&edge_meta) = edge_meta_by_id.get(&em.edge_id) else {
            continue;
        };
        let edge = net
            .edge(em.edge_id)
            .ok_or_else(|| format!("Missing piping edge {}", em.edge_id))?;
        let mat = net
            .materials
            .get(&edge_meta.material_key)
            .ok_or_else(|| format!("Missing material '{}'", edge_meta.material_key))?;

        // Material density in kg/m³ (dedaliano-engine divides by 1000 internally to get t/m³).
        let rho = mat.density_kg_m3.max(0.0);
        let section_area = solver_input
            .sections
            .get(&solver_elem.section_id.to_string())
            .map(|s| s.a)
            .unwrap_or(edge_meta.dims.area_metal_m2);
        let area_ratio = if edge_meta.dims.area_metal_m2 > 0.0 {
            section_area / edge_meta.dims.area_metal_m2
        } else {
            1.0
        };
        let component = net.stress_data.inline_components.get(&edge.id);
        if component.is_some() || ((area_ratio - 1.0).abs() > 1e-9 && area_ratio.is_finite() && area_ratio > 0.0) {
            // Use the full span length, even when the modal mesh subdivides it.
            // Isolate density from ordinary pipe sharing the same material.
            let density = if let Some(component) = component {
                let length = net.edge_length(edge).ok_or_else(|| format!("No length for E{}", edge.id))?;
                component.mass_kg / (length * section_area)
            } else {
                rho / area_ratio
            };
            let key = (solver_elem.material_id, density.to_bits());
            let scaled_id = match scaled_materials.get(&key) {
                Some(&id) => id,
                None => {
                    let id = next_material_id;
                    next_material_id += 1;
                    let base = solver_input
                        .materials
                        .get(&solver_elem.material_id.to_string())
                        .cloned()
                        .ok_or_else(|| format!("Missing solver material {}", solver_elem.material_id))?;
                    solver_input
                        .materials
                        .insert(id.to_string(), SolverMaterial { id, ..base });
                    densities.insert(id.to_string(), density);
                    scaled_materials.insert(key, id);
                    id
                }
            };
            if let Some(e) = solver_input.elements.get_mut(&elem_key) {
                e.material_id = scaled_id;
            }
        } else {
            densities
                .entry(solver_elem.material_id.to_string())
                .or_insert(rho);
        }

        // Added distributed mass along the element in kg/m -> converted to t/m for `LineMass`.
        let mut added_kg_m = 0.0_f64;

        if opts.include_fluid_mass {
            let rho_fluid = net.fluid.density_kg_m3.max(0.0);
            added_kg_m += edge_meta.dims.area_bore_m2 * rho_fluid;
        }

        match &edge.kind {
            EdgeKind::Pipe {
                insulation_thickness_m,
                insulation_density_kg_m3,
                ..
            } => {
                if opts.include_insulation_mass
                    && *insulation_thickness_m > 0.0
                    && *insulation_density_kg_m3 > 0.0
                {
                    let od = edge_meta.dims.od_m;
                    let od_ins = od + 2.0 * insulation_thickness_m;
                    added_kg_m +=
                        0.25 * PI * (od_ins * od_ins - od * od) * insulation_density_kg_m3;
                }
            }
            EdgeKind::Valve { mass_kg, .. } => {
                if *mass_kg > 0.0 {
                    if let Some(len) = net.edge_length(edge) {
                        if len > 1e-9 {
                            added_kg_m += mass_kg / len;
                        }
                    }
                }
            }
            EdgeKind::Pump { .. } => {}
        }

        if added_kg_m > 0.0 {
            solver_input.masses.line.push(LineMass {
                element_id: em.solver_element_id,
                mass_per_length: added_kg_m / 1000.0, // kg/m -> t/m
            });
        }
    }

    Ok((solver_input, densities))
}

fn summarize_modal(
    raw: &ModalResult3D,
    opts: &ModalOptions,
    span_mesh_limited: bool,
    warnings: &mut Vec<String>,
) -> ModalAnalysisResult {
    let mut modes = Vec::with_capacity(raw.modes.len());
    for (idx, m) in raw.modes.iter().enumerate() {
        let max_modal_disp_m = m
            .displacements
            .iter()
            .map(|d| (d.ux * d.ux + d.uy * d.uy + d.uz * d.uz).sqrt())
            .fold(0.0_f64, f64::max);

        modes.push(PipeModeSummary {
            mode_number: idx + 1,
            frequency_hz: m.frequency,
            period_s: m.period,
            omega_rad_s: m.omega,
            participation_x: m.participation_x,
            participation_y: m.participation_y,
            participation_z: m.participation_z,
            mass_ratio_x: m.mass_ratio_x,
            mass_ratio_y: m.mass_ratio_y,
            mass_ratio_z: m.mass_ratio_z,
            max_modal_disp_m,
        });
    }

    let fundamental_frequency_hz = modes.first().map_or(0.0, |m| m.frequency_hz);
    let total_mass_kg = raw.total_mass * 1000.0; // dedaliano-engine reports tonnes
    let threshold = opts.min_mass_participation;

    let meets_90_percent_mass_x = raw.cumulative_mass_ratio_x >= threshold;
    let meets_90_percent_mass_y = raw.cumulative_mass_ratio_y >= threshold;
    let meets_90_percent_mass_z = raw.cumulative_mass_ratio_z >= threshold;

    for (axis, ratio, meets) in [
        ("X", raw.cumulative_mass_ratio_x, meets_90_percent_mass_x),
        ("Y", raw.cumulative_mass_ratio_y, meets_90_percent_mass_y),
        ("Z", raw.cumulative_mass_ratio_z, meets_90_percent_mass_z),
    ] {
        if !meets {
            warnings.push(format!(
                "Cumulative modal mass participation along {axis} ({:.1}%) is below the {:.0}% target; consider extracting more modes.",
                ratio * 100.0,
                threshold * 100.0
            ));
        }
    }

    ModalAnalysisResult {
        modal_diagnostics: Some(transient::ModalDiagnostics::from(raw)),
        shape_mesh: None,
        span_mesh_limited,
        modes,
        fundamental_frequency_hz,
        total_mass_kg,
        cumulative_mass_ratio_x: raw.cumulative_mass_ratio_x,
        cumulative_mass_ratio_y: raw.cumulative_mass_ratio_y,
        cumulative_mass_ratio_z: raw.cumulative_mass_ratio_z,
        min_mass_participation: Some(threshold),
        meets_90_percent_mass_x,
        meets_90_percent_mass_y,
        meets_90_percent_mass_z,
        warnings: warnings.clone(),
    }
}

fn recover_modal_mass_tonnes(gammas: [f64; 3], meffs: [f64; 3]) -> f64 {
    let mut best_idx = 0usize;
    let mut best_abs = gammas[0].abs();
    for k in 1..3 {
        if gammas[k].abs() > best_abs {
            best_abs = gammas[k].abs();
            best_idx = k;
        }
    }
    if best_abs > 1e-15 {
        meffs[best_idx] / (gammas[best_idx] * gammas[best_idx])
    } else {
        0.0
    }
}

/// A response spectrum taken as an occasional load case: the modal summary and the
/// ASME B31.3 §302.3.6 check of S_L + S_occ, with S_occ from the combined modal member
/// forces.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpectrumOccasionalResult {
    pub spectrum: ResponseSpectrumResult,
    pub occasional: crate::occasional::OccasionalStressResult,
}

/// Response spectrum analysis with member forces, reactions and the B31.3 occasional check.
///
/// Each mode's peak response is the static solution under its equivalent inertia load
/// `Γ_d · S_a · M φ` (M the consistent mass matrix of the modal solve), which equals
/// `K u` for `u = Γ_d S_a / ω² · φ`; displacements, member end forces and support reactions
/// then follow the engine's own recovery. Each component (and each member end) is combined
/// over the modes by the spectrum's CQC or SRSS rule, so the combined values are magnitudes.
/// S_L is the sustained stress of the condition, the larger of its support states
/// (§302.3.5(d)), and S_occ uses the combined N, M_t, M_y, M_z at each end with the SIFs of
/// §320.2. No missing-mass (residual rigid) term is added: modes past the last one solved
/// are dropped, so the modal mass participation along the excitation must be checked.
pub fn solve_response_spectrum_occasional(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    modal_opts: &ModalOptions,
    spectrum: &ResponseSpectrumSpec,
    opts: &StressOptions,
    k_factor: f64,
) -> Result<SpectrumOccasionalResult, String> {
    if spectrum.points.is_empty() {
        return Err("Response spectrum must contain at least one (period, sa) point".into());
    }
    solve_response_spectrum_occasional_with(net, cond, modal_opts, spectrum, opts, k_factor, |period| {
        interpolate_spectrum(&spectrum.points, period)
    })
}

/// [`solve_response_spectrum_occasional`] with the spectral acceleration (in g, before
/// `scale_factor`) given as a function of the period.
pub(crate) fn solve_response_spectrum_occasional_with(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    modal_opts: &ModalOptions,
    spectrum: &ResponseSpectrumSpec,
    opts: &StressOptions,
    k_factor: f64,
    sa_of: impl Fn(f64) -> f64,
) -> Result<SpectrumOccasionalResult, String> {
    if !(k_factor.is_finite() && k_factor > 0.0) {
        return Err(format!("Occasional k_factor must be positive and finite, got {k_factor}"));
    }
    let dir = spectrum_direction(spectrum)?;
    validate_spectrum_spec(spectrum)?;
    let (compiled, solver_input, densities, raw_modal, mut warnings) =
        run_modal_on(net, cond, opts, modal_opts)?;
    let spec = spectrum_from_modal(
        net,
        modal_opts,
        spectrum,
        dir,
        &sa_of,
        &raw_modal,
        compiled.span_mesh_limited,
        warnings.clone(),
    )?;
    if raw_modal.modes.is_empty() {
        return Err("Response spectrum: the modal solve returned no modes".into());
    }

    let dof_num = DofNumbering::build_3d(&solver_input);
    let n = dof_num.n_total;
    let mass = assemble_mass_matrix_3d_sparse_block(&solver_input, &dof_num, &densities, n);
    // One factorization of the stiffness serves every mode's inertia load.
    let prepared = prepare_static_3d(&solver_input)?;
    let mut per_mode: Vec<AnalysisResults3D> = Vec::with_capacity(raw_modal.modes.len());
    for mode in &raw_modal.modes {
        let accel = sa_of(mode.period) * spectrum.scale_factor * GRAVITY;
        let gamma_d =
            dir[0] * mode.participation_x + dir[1] * mode.participation_y + dir[2] * mode.participation_z;
        let mut phi = vec![0.0; n];
        for d in &mode.displacements {
            for (k, v) in [d.ux, d.uy, d.uz, d.rx, d.ry, d.rz].into_iter().enumerate() {
                if let Some(&idx) = dof_num.map.get(&(d.node_id, k)) {
                    phi[idx] = v;
                }
            }
        }
        // Restrained DOFs carry inertia too (consistent-mass coupling M_rf·φ); loading them
        // sends it straight into the support, so the reaction matches M_eff·S_a.
        let m_phi = mass.sym_mat_vec(&phi);
        let res = modal_static_response(&prepared, &dof_num, &m_phi, gamma_d * accel)?;
        per_mode.push(res);
    }

    let omegas: Vec<f64> = raw_modal.modes.iter().map(|m| m.omega).collect();
    let combine = |values: &dyn Fn(&AnalysisResults3D) -> f64| {
        let v: Vec<f64> = per_mode.iter().map(values).collect();
        combine_modal_responses(&v, &omegas, spectrum.damping_ratio, spectrum.combination_rule)
    };
    // Each component is combined on its own and the stress check takes the resultant
    // afterwards. Combining each mode's resultant instead discards the direction of the
    // response and overestimates it (17 % on the degenerate cantilever pair of
    // tests/response_spectrum.rs), while the resultant of the component peaks already
    // bounds the peak of the resultant.
    let mut occ = per_mode[0].clone();
    for (i, f) in occ.element_forces.iter_mut().enumerate() {
        macro_rules! comb {
            ($($field:ident),*) => { $( f.$field = combine(&|r: &AnalysisResults3D| r.element_forces[i].$field); )* };
        }
        comb!(n_start, n_end, vy_start, vy_end, vz_start, vz_end, mx_start, mx_end, my_start, my_end, mz_start, mz_end);
    }
    for (i, r) in occ.reactions.iter_mut().enumerate() {
        macro_rules! comb {
            ($($field:ident),*) => { $( r.$field = combine(&|x: &AnalysisResults3D| x.reactions[i].$field); )* };
        }
        comb!(fx, fy, fz, mx, my, mz);
    }
    for (i, d) in occ.displacements.iter_mut().enumerate() {
        macro_rules! comb {
            ($($field:ident),*) => { $( d.$field = combine(&|x: &AnalysisResults3D| x.displacements[i].$field); )* };
        }
        comb!(ux, uy, uz, rx, ry, rz);
    }

    let sus_results = solve_3d(&compiled.sus_input)?;
    let contact_sus =
        crate::occasional::contact_sustained_cases(net, cond, opts, &compiled, &mut warnings)?;
    warnings.push(format!(
        "Response spectrum: {} modes combined by {:?}; no missing-mass term, so the response of the modes not solved is left out (modal mass participation along the excitation must be checked).",
        raw_modal.modes.len(),
        spectrum.combination_rule
    ));
    let mut occasional = crate::occasional::evaluate_occasional_results(
        &compiled,
        &sus_results,
        &contact_sus,
        std::slice::from_ref(&occ),
        net,
        opts,
        "Response spectrum".into(),
        k_factor,
        warnings,
        true,
    )?;
    if compiled.span_mesh_limited {
        occasional.invalidate_for_mesh_limit();
    }
    Ok(SpectrumOccasionalResult { spectrum: spec, occasional })
}

fn combine_modal_responses(
    responses: &[f64],
    omegas: &[f64],
    xi: f64,
    rule: ModalCombinationRule,
) -> f64 {
    match rule {
        ModalCombinationRule::Srss => responses.iter().map(|r| r * r).sum::<f64>().sqrt(),
        ModalCombinationRule::Cqc => {
            let mut sum = 0.0_f64;
            for i in 0..responses.len() {
                for j in 0..responses.len() {
                    let rho = if i == j {
                        1.0
                    } else {
                        cqc_correlation(omegas[i], omegas[j], xi, xi)
                    };
                    sum += rho * responses[i] * responses[j];
                }
            }
            sum.max(0.0).sqrt()
        }
    }
}

/// Static response to the nodal load `factor`·M·φ, with members, reactions and displacements
/// in id order.
fn modal_static_response(
    prepared: &PreparedStatic3D,
    dof_num: &DofNumbering,
    m_phi: &[f64],
    factor: f64,
) -> Result<AnalysisResults3D, String> {
    let load_at = |node: usize, k: usize| {
        dof_num
            .map
            .get(&(node, k))
            .map_or(0.0, |&idx| factor * m_phi[idx])
    };
    let loads: Vec<SolverLoad3D> = dof_num
        .node_order
        .iter()
        .map(|&node| {
            SolverLoad3D::Nodal(SolverNodalLoad3D {
                node_id: node,
                fx: load_at(node, 0),
                fy: load_at(node, 1),
                fz: load_at(node, 2),
                mx: load_at(node, 3),
                my: load_at(node, 4),
                mz: load_at(node, 5),
                bw: None,
            })
        })
        .filter(|l| match l {
            SolverLoad3D::Nodal(l) => [l.fx, l.fy, l.fz, l.mx, l.my, l.mz].iter().any(|v| *v != 0.0),
            _ => true,
        })
        .collect();
    let mut res = prepared.solve_loads(&loads)?;
    res.element_forces.sort_by_key(|f| f.element_id);
    res.reactions.sort_by_key(|r| r.node_id);
    res.displacements.sort_by_key(|d| d.node_id);
    Ok(res)
}

pub mod ritz;
pub mod transient;

#[cfg(test)]
mod tests {
    use super::*;
    use piping_ir::{
        lookup_pipe, Fluid, HydraulicNodeKind, MaterialSpec, PipingEdge, PipingNode, SupportKind,
    };

    fn cantilever_network(length_m: f64, segments: usize, fluid_density: f64) -> PipingNetwork {
        let mut materials = BTreeMap::new();
        materials.insert("a106".into(), MaterialSpec::a106_gr_b());

        let mut nodes = Vec::with_capacity(segments + 1);
        let mut edges = Vec::with_capacity(segments);
        let dx = length_m / segments as f64;

        for i in 0..=segments {
            nodes.push(PipingNode {
                id: i + 1,
                name: Some(format!("N{}", i + 1)),
                position: [i as f64 * dx, 0.0, 0.0],
                hydraulic: if i == 0 {
                    HydraulicNodeKind::Reservoir { total_head_m: 10.0 }
                } else {
                    HydraulicNodeKind::Junction { demand_m3_s: 0.0 }
                },
                support: if i == 0 {
                    SupportKind::Anchor
                } else {
                    SupportKind::Free
                },
                imposed_displacement_m: None,
                external_load_kn: None,
            });
        }

        for i in 0..segments {
            edges.push(PipingEdge {
                hydraulic_data: Default::default(),
                id: i + 1,
                name: Some(format!("P{}", i + 1)),
                from: i + 1,
                to: i + 2,
                kind: EdgeKind::Pipe {
                    dn: 150,
                    schedule: "40".into(),
                    roughness_m: 4.5e-5,
                    minor_loss_k: 0.0,
                    bend_radius_m: None,
                    insulation_thickness_m: 0.0,
                    insulation_density_kg_m3: 0.0,
                },
                material: "a106".into(),
            });
        }

        PipingNetwork {
            version: 1,
            name: "cantilever-modal".into(),
            install_temperature_c: 21.0,
            fluid: Fluid {
                property_model: None,
                specific_heat_j_kg_k: None,
                name: "TestFluid".into(),
                density_kg_m3: fluid_density,
                dynamic_viscosity_pa_s: 1.0e-3,
                vapor_pressure_pa: 2_339.0,
            },
            materials,
            conditions: vec![OperatingCondition {
                id: "OPE1".into(),
                name: "Ambient".into(),
                temperature_c: 21.0,
                pressure_pa: 0.0,
                cycles: 7_000,
            }],
            nodes,
            edges,
            stress_data: Default::default(),
            obstacles: vec![],
        }
    }

    /// A rigidized valve is stiffened by `RIGID_STIFFNESS_FACTOR` on its section area, but
    /// its modal mass must stay the nominal pipe metal plus the valve's own mass.
    #[test]
    fn rigid_valve_keeps_its_nominal_mass_in_the_modal_model() {
        let length_m = 6.0;
        let mut net = cantilever_network(length_m, 6, 0.0);
        let valve_mass_kg = 120.0;
        net.edges[2].kind = EdgeKind::Valve {
            dn: 150,
            schedule: "40".into(),
            minor_loss_k: 0.2,
            open: true,
            mass_kg: valve_mass_kg,
            control: None,
        };

        let mat = MaterialSpec::a106_gr_b();
        let dims = lookup_pipe(150, "40").expect("DN150 Sch 40");
        let expected_kg = dims.area_metal_m2 * mat.density_kg_m3 * length_m + valve_mass_kg;

        let opts = ModalOptions {
            num_modes: 4,
            include_fluid_mass: false,
            include_insulation_mass: false,
            ..ModalOptions::default()
        };
        let res = solve_modal_piping(&net, &opts).expect("modal solve");
        assert!(
            (res.total_mass_kg - expected_kg).abs() / expected_kg < 1e-6,
            "total_mass_kg {} vs expected {}",
            res.total_mass_kg,
            expected_kg
        );
    }

    #[test]
    fn inline_dry_mass_replaces_only_its_own_modal_steel() {
        use piping_ir::model::{InlineComponent, InlineKind};
        let mut net = cantilever_network(6., 6, 998.);
        for (id, mass_kg) in [(2, 90.), (4, 8.)] {
            net.stress_data.inline_components.insert(id, InlineComponent { kind: InlineKind::Flange, mass_kg });
        }
        let dims = lookup_pipe(150, "40").unwrap();
        let dry = dims.area_metal_m2 * MaterialSpec::a106_gr_b().density_kg_m3 * 4. + 98.;
        for filled in [false, true] {
            let opts = ModalOptions { num_modes: 4, include_fluid_mass: filled, ..Default::default() };
            let actual = solve_modal_piping(&net, &opts).unwrap().total_mass_kg;
            let expected = dry + if filled { dims.area_bore_m2 * 6. * 998. } else { 0. };
            assert!((actual - expected).abs() < expected * 1e-6, "{actual} vs {expected}");
        }
    }

    #[test]
    fn cantilever_pipe_fundamental_frequency_matches_euler_bernoulli_within_2_percent() {
        let length_m = 6.0;
        let fluid_rho = 998.2;
        let net = cantilever_network(length_m, 6, fluid_rho);

        let mat = MaterialSpec::a106_gr_b();
        let dims = lookup_pipe(150, "40").expect("DN150 Sch 40");

        let e_pa = mat.e_ambient() * 1.0e6;
        let i_m4 = dims.moment_of_inertia_m4;
        let m_per_m_filled =
            dims.area_metal_m2 * mat.density_kg_m3 + dims.area_bore_m2 * fluid_rho;
        let m_per_m_empty = dims.area_metal_m2 * mat.density_kg_m3;

        // Exact Euler-Bernoulli cantilever first bending frequency:
        // f_1 = (1.87510407^2 / (2 * pi * L^2)) * sqrt(E * I / m_per_m)
        let beta1_l = 1.875_104_068_711_961;
        let f1_analytical_filled =
            (beta1_l * beta1_l / (2.0 * PI * length_m * length_m)) * (e_pa * i_m4 / m_per_m_filled).sqrt();
        let f1_analytical_empty =
            (beta1_l * beta1_l / (2.0 * PI * length_m * length_m)) * (e_pa * i_m4 / m_per_m_empty).sqrt();

        let opts_filled = ModalOptions {
            num_modes: 8,
            include_fluid_mass: true,
            include_insulation_mass: false,
            ..ModalOptions::default()
        };
        let res_filled = solve_modal_piping(&net, &opts_filled).expect("filled modal solve");
        let rel_err_filled =
            (res_filled.fundamental_frequency_hz - f1_analytical_filled).abs() / f1_analytical_filled;
        assert!(
            rel_err_filled < 0.02,
            "filled cantilever f1={} Hz vs analytical {} Hz (rel err {:.4})",
            res_filled.fundamental_frequency_hz,
            f1_analytical_filled,
            rel_err_filled
        );

        let expected_total_mass_kg = m_per_m_filled * length_m;
        assert!(
            (res_filled.total_mass_kg - expected_total_mass_kg).abs() / expected_total_mass_kg < 1e-6,
            "total_mass_kg {} vs expected {}",
            res_filled.total_mass_kg,
            expected_total_mass_kg
        );

        // Verify empty pipe frequency rises cleanly by sqrt(m_filled / m_empty).
        let opts_empty = ModalOptions {
            include_fluid_mass: false,
            ..opts_filled
        };
        let res_empty = solve_modal_piping(&net, &opts_empty).expect("empty modal solve");
        let rel_err_empty =
            (res_empty.fundamental_frequency_hz - f1_analytical_empty).abs() / f1_analytical_empty;
        assert!(
            rel_err_empty < 0.02,
            "empty cantilever f1={} Hz vs analytical {} Hz (rel err {:.4})",
            res_empty.fundamental_frequency_hz,
            f1_analytical_empty,
            rel_err_empty
        );
        assert!(res_empty.fundamental_frequency_hz > res_filled.fundamental_frequency_hz);
    }

    #[test]
    fn cqc_correlation_matches_limits_and_symmetry() {
        // Identical frequencies -> rho = 1.0 (approaches absolute sum)
        assert!((cqc_correlation(10.0, 10.0, 0.05, 0.05) - 1.0).abs() < 1e-12);
        // Well-separated frequencies -> rho -> 0 (approaches SRSS)
        let rho_sep = cqc_correlation(5.0, 100.0, 0.05, 0.05);
        assert!(rho_sep < 0.01, "expected near-zero correlation, got {rho_sep}");
        // Exact symmetry rho(i, j) == rho(j, i)
        let rho_ab = cqc_correlation(12.0, 14.5, 0.05, 0.03);
        let rho_ba = cqc_correlation(14.5, 12.0, 0.03, 0.05);
        assert!((rho_ab - rho_ba).abs() < 1e-12);

        // Verify CQC combination behavior directly:
        let r = [3.0, 4.0];
        let srss = combine_modal_responses(&r, &[10.0, 10.0], 0.05, ModalCombinationRule::Srss);
        let cqc_same = combine_modal_responses(&r, &[10.0, 10.0], 0.05, ModalCombinationRule::Cqc);
        let cqc_far = combine_modal_responses(&r, &[5.0, 500.0], 0.05, ModalCombinationRule::Cqc);
        assert!((srss - 5.0).abs() < 1e-12);
        assert!((cqc_same - 7.0).abs() < 1e-12); // |3 + 4|
        assert!((cqc_far - 5.0).abs() < 1e-3);
    }

    #[test]
    fn asce7_design_spectrum_matches_chapter_11_equations() {
        let sds = 1.2;
        let sd1 = 0.6;
        let tl = 6.0;
        let pts = asce7_design_spectrum(sds, sd1, tl);

        let ts = sd1 / sds; // 0.5 s
        let t0 = 0.2 * ts; // 0.1 s

        // T = 0: 0.4 * SDS
        assert!((interpolate_spectrum(&pts, 0.0) - 0.4 * sds).abs() < 1e-12);
        // Mid-ramp T = 0.5 * T0: 0.7 * SDS
        assert!((interpolate_spectrum(&pts, 0.5 * t0) - 0.7 * sds).abs() < 1e-12);
        // Plateau T0 <= T <= Ts: SDS
        assert!((interpolate_spectrum(&pts, t0) - sds).abs() < 1e-12);
        assert!((interpolate_spectrum(&pts, 0.3) - sds).abs() < 1e-12);
        assert!((interpolate_spectrum(&pts, ts) - sds).abs() < 1e-12);
        // 1/T decay branch: T = 2.0 s -> SD1 / 2.0 = 0.30 g
        let sa_2 = interpolate_spectrum(&pts, 2.0);
        assert!((sa_2 - sd1 / 2.0).abs() < 2e-3, "Sa(2.0)={sa_2} vs 0.30");
        // Long-period tail: T = 8.0 s -> SD1 * TL / 64 = 0.05625 g
        let sa_8 = interpolate_spectrum(&pts, 8.0);
        let expected_8 = sd1 * tl / 64.0;
        assert!(
            (sa_8 - expected_8).abs() < 1e-3,
            "Sa(8.0)={sa_8} vs {expected_8}"
        );
    }

    #[test]
    fn cantilever_response_spectrum_base_shear_matches_meff_times_sa() {
        let net = cantilever_network(6.0, 6, 998.2);
        // Extract just the first two bending modes (identical Y and Z cantilever frequencies).
        let modal_opts = ModalOptions {
            num_modes: 2,
            include_fluid_mass: true,
            include_insulation_mass: false,
            min_mass_participation: 0.50,
            ..ModalOptions::default()
        };

        // Constant flat spectrum Sa = 0.5 g across all periods so exact check is simple.
        let sa_g = 0.5;
        let spectrum = ResponseSpectrumSpec {
            points: vec![
                SpectrumPoint {
                    period_s: 0.0,
                    sa_g,
                },
                SpectrumPoint {
                    period_s: 10.0,
                    sa_g,
                },
            ],
            direction: [0.0, 0.0, 1.0],
            damping_ratio: 0.05,
            combination_rule: ModalCombinationRule::Cqc,
            scale_factor: 1.0,
        };

        let res = solve_response_spectrum(&net, &modal_opts, &spectrum)
            .expect("cantilever response spectrum");

        // Total effective mass in Z across the extracted fundamental Z bending mode(s):
        // M_eff,z = cumulative_mass_ratio_z * total_mass_kg / 1000 (tonnes).
        let expected_vz_kn =
            (res.modal.cumulative_mass_ratio_z * res.modal.total_mass_kg / 1000.0)
                * sa_g
                * GRAVITY;

        assert!(
            (res.base_shear_kn[2] - expected_vz_kn).abs() / expected_vz_kn < 1e-5,
            "Vz={} kN vs M_eff*Sa={} kN",
            res.base_shear_kn[2],
            expected_vz_kn
        );
        assert!(res.base_shear_kn[0].abs() < 1e-6);
        assert!(res.base_shear_kn[1].abs() < 1e-6);
        assert!((res.total_base_shear_kn - res.base_shear_kn[2]).abs() < 1e-6);

        // Tip displacement should be strictly positive in Z and dominate the anchor (0 m).
        let tip = res
            .node_responses
            .iter()
            .find(|r| r.node_id == 7)
            .expect("tip node response");
        let anchor = res
            .node_responses
            .iter()
            .find(|r| r.node_id == 1)
            .expect("anchor node response");
        assert!(tip.uz_m > 0.0);
        assert!(anchor.resultant_disp_m < 1e-12);
        assert!((res.max_displacement_m - tip.resultant_disp_m).abs() < 1e-12);
    }
}
