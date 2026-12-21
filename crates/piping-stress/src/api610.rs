//! API 610 centrifugal pump nozzle load evaluation (12th ed., January 2021: §6.5, Table 5 and
//! Annex F, checked against the text; Table 5 is unchanged from the 11th edition).
//!
//! Each nozzle's six load components are transformed into the pump's coordinate system
//! (`X` along the shaft, `Z` vertical up, `Y = Z × X` across) and screened against Table 5.
//! When any nozzle component exceeds Table 5 and at least two nozzles are present, Annex F
//! screening is evaluated:
//! - F.1.2 (a): every individual component within twice Table 5,
//! - F.1.2 (b): per-nozzle force/moment interaction eq. (F.1)/(F.2) <= 2,
//! - F.1.2 (c): combined pump-centre loads transferred from all nozzles, eqs. (F.3)–(F.5).
//!
//! Acceptance under Annex F requires purchaser approval.

pub mod vertical;

use std::f64::consts::FRAC_1_SQRT_2;

use piping_ir::Vec3;
use serde::{Deserialize, Serialize};

/// Flange nominal sizes (DN) tabulated in API 610 Table 5.
///
/// A size between two tabulated values is checked against the smaller tabulated size;
/// nozzles above DN 400 require vendor-specified allowables.
pub const API610_SIZES: [u32; 9] = [50, 80, 100, 150, 200, 250, 300, 350, 400];

const SMALL: [f64; 9] = [580.0, 890.0, 1160.0, 2050.0, 3110.0, 4450.0, 5340.0, 5780.0, 6670.0];
const MID: [f64; 9] = [710.0, 1070.0, 1420.0, 2490.0, 3780.0, 5340.0, 6670.0, 7120.0, 8450.0];
const LARGE: [f64; 9] = [890.0, 1330.0, 1780.0, 3110.0, 4890.0, 6670.0, 8000.0, 8900.0, 10230.0];
const FR: [f64; 9] = [1280.0, 1930.0, 2560.0, 4480.0, 6920.0, 9630.0, 11700.0, 12780.0, 14850.0];

const MX: [f64; 9] = [460.0, 950.0, 1330.0, 2300.0, 3530.0, 5020.0, 6100.0, 6370.0, 7320.0];
const MY: [f64; 9] = [230.0, 470.0, 680.0, 1180.0, 1760.0, 2440.0, 2980.0, 3120.0, 3660.0];
const MZ: [f64; 9] = [350.0, 720.0, 1000.0, 1760.0, 2580.0, 3800.0, 4610.0, 4750.0, 5420.0];
const MR: [f64; 9] = [620.0, 1280.0, 1800.0, 3130.0, 4710.0, 6750.0, 8210.0, 8540.0, 9820.0];

const UP: Vec3 = [0.0, 0.0, 1.0];

/// Six-component load applied by the piping onto an equipment nozzle or support
/// in global coordinates (kN and kN·m).
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Load6 {
    pub fx: f64,
    pub fy: f64,
    pub fz: f64,
    pub mx: f64,
    pub my: f64,
    pub mz: f64,
}

impl Load6 {
    /// Creates a six-component load in kN and kN·m.
    pub const fn new(fx: f64, fy: f64, fz: f64, mx: f64, my: f64, mz: f64) -> Self {
        Self { fx, fy, fz, mx, my, mz }
    }

    /// Returns a zero load vector.
    pub const fn zero() -> Self {
        Self::new(0.0, 0.0, 0.0, 0.0, 0.0, 0.0)
    }

    /// Creates a `Load6` from force (kN) and moment (kN·m) 3-vectors.
    pub const fn from_vectors(force_kn: Vec3, moment_knm: Vec3) -> Self {
        Self {
            fx: force_kn[0],
            fy: force_kn[1],
            fz: force_kn[2],
            mx: moment_knm[0],
            my: moment_knm[1],
            mz: moment_knm[2],
        }
    }

    /// Converts a support reaction exerted *by* the support *on* the pipe into
    /// the load applied *by* the pipe *onto* the support/nozzle (negated).
    pub fn from_support_reaction(force_kn: Vec3, moment_knm: Vec3) -> Self {
        let neg = |v: f64| if v == 0.0 { 0.0 } else { -v };
        Self {
            fx: neg(force_kn[0]),
            fy: neg(force_kn[1]),
            fz: neg(force_kn[2]),
            mx: neg(moment_knm[0]),
            my: neg(moment_knm[1]),
            mz: neg(moment_knm[2]),
        }
    }

    /// Force components `[fx, fy, fz]` in kN.
    pub const fn force_vec(&self) -> Vec3 {
        [self.fx, self.fy, self.fz]
    }

    /// Moment components `[mx, my, mz]` in kN·m.
    pub const fn moment_vec(&self) -> Vec3 {
        [self.mx, self.my, self.mz]
    }
}

/// Orientation of a pump nozzle relative to the pump shaft and vertical axis.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum Api610Face {
    /// A declared shaft does not define a usable horizontal pump frame.
    Unknown,
    /// Vertical nozzle (top or bottom).
    Top,
    /// Horizontal nozzle perpendicular to the pump shaft.
    Side,
    /// Horizontal nozzle aligned with the pump shaft (end suction/discharge).
    End,
}

/// Governing acceptance basis for an API 610 pump nozzle check.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum Api610Basis {
    /// Direct screening against API 610 Table 5 (all components within 1× Table 5).
    Table5,
    /// Extended screening under API 610 Annex F (requires purchaser approval).
    AnnexF,
}

/// Table 5 allowable ranges or applied loads in pump axes (N and N·m), with force/moment resultants.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Api610Loads {
    pub fx: f64,
    pub fy: f64,
    pub fz: f64,
    pub fr: f64,
    pub mx: f64,
    pub my: f64,
    pub mz: f64,
    pub mr: f64,
}

/// Per-component utilization ratios `|applied| / Table 5` for one nozzle.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Api610ComponentRatios {
    pub fx: f64,
    pub fy: f64,
    pub fz: f64,
    pub mx: f64,
    pub my: f64,
    pub mz: f64,
}

impl Api610ComponentRatios {
    /// Returns the largest individual component utilization ratio.
    pub fn max_ratio(&self) -> f64 {
        self.fx
            .max(self.fy)
            .max(self.fz)
            .max(self.mx)
            .max(self.my)
            .max(self.mz)
    }

    fn governing_label(&self) -> (&'static str, f64) {
        let pairs = [
            ("Fx", self.fx),
            ("Fy", self.fy),
            ("Fz", self.fz),
            ("Mx", self.mx),
            ("My", self.my),
            ("Mz", self.mz),
        ];
        pairs
            .into_iter()
            .fold(("Fx", self.fx), |best, cur| if cur.1 > best.1 { cur } else { best })
    }
}

/// Input describing one pump nozzle for API 610 evaluation.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Api610NozzleInput {
    /// Nozzle label (e.g. `"S"`, `"D"`, `"Suction"`).
    pub name: String,
    /// Flange nominal size, DN.
    pub dn: u32,
    /// Nozzle axis direction in global coordinates (only its line matters).
    pub axis: Vec3,
    /// Flange face location in global coordinates (m).
    pub at: Vec3,
    /// Load applied by the pipe at the flange in global coordinates (kN and kN·m).
    pub load: Load6,
}

/// API 610 screening result for a single pump nozzle.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Api610CheckResult {
    pub name: String,
    pub dn: u32,
    pub face: Api610Face,
    /// Table 5 allowable ranges, absent for an unsupported shaft or size.
    pub table: Option<Api610Loads>,
    /// Applied loads in pump axes (N and N·m), or plant axes for an unknown face.
    pub applied: Api610Loads,
    /// Direction from the flange into the adjoining pipe, in plant coordinates.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub axis_global: Option<Vec3>,
    /// Flange offset in pump axes (m), or plant axes for an unknown face.
    pub position: Vec3,
    /// Per-component utilization ratios against Table 5.
    pub component_ratios: Option<Api610ComponentRatios>,
    /// Largest individual component ratio against Table 5.
    pub table5: Option<f64>,
    /// Annex F.1.2 (a): largest component ratio against twice Table 5 (`table5 / 2`).
    pub twice: Option<f64>,
    /// Annex F.1.2 (b), eq. (F.1) or (F.2), divided by its limit of 2.
    pub interaction: Option<f64>,
    /// Whether all individual components satisfy Table 5 directly (`table5 <= 1.0`).
    pub table5_passed: Option<bool>,
    /// Whether nozzle-level Annex F checks pass (`twice <= 1.0 && interaction <= 1.0`).
    pub annex_f_passed: Option<bool>,
    /// Human-readable diagnostic messages for this nozzle.
    pub diagnostics: Vec<String>,
}

/// Simultaneous network cases in the pump envelope. The first case supplies
/// the detailed nozzle vectors. Never compare Table 5 and Annex F as one scale.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PumpCase {
    pub condition_id: String,
    pub operating: bool,
    pub support_basis: crate::NozzleBasis,
    pub frictionless_repeat: bool,
    pub table5: Option<f64>,
    pub annex_f: Option<f64>,
    pub basis: Api610Basis,
    pub passed: Option<bool>,
    pub requires_purchaser_approval: bool,
}

/// Complete pump-level API 610 evaluation covering all nozzles and Annex F centre transfer.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Api610PumpCheckResult {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cases: Vec<PumpCase>,
    pub label: String,
    pub nozzles: Vec<Api610CheckResult>,
    /// Plant coordinates actually used for the load transformation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub center_m: Option<Vec3>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shaft_axis: Option<Vec3>,
    #[serde(default)]
    pub center_inferred: bool,
    #[serde(default)]
    pub shaft_inferred: bool,
    /// Combined loads of all nozzles transferred to the pump centre (N and N·m);
    /// `None` when fewer than two nozzles are provided.
    pub centre: Option<Api610Loads>,
    /// Annex F eq. (F.3) resultant force ratio at pump centre (`F_rc / (1.5 * sum(F_r))`).
    pub frca: Option<f64>,
    /// Annex F eq. (F.4) Y-axis moment ratio at pump centre (`|M_yc| / (2.0 * sum(M_y))`).
    pub myca: Option<f64>,
    /// Annex F eq. (F.5) resultant moment ratio at pump centre (`M_rc / (1.5 * sum(M_r))`).
    pub mrca: Option<f64>,
    /// Largest nozzle ratio against Table 5; `None` if empty or any nozzle is outside Table 5.
    pub table5: Option<f64>,
    /// Largest ratio across all Annex F conditions; `None` if any condition cannot be evaluated.
    pub annex_f: Option<f64>,
    /// Governing utilization ratio: `table5` when within Table 5, `annex_f` when evaluated under Annex F.
    pub ratio: Option<f64>,
    /// Governing acceptance basis (`table5` or `annexF`).
    pub basis: Api610Basis,
    /// Overall pass/fail (`ratio <= 1.0`); `None` if governing ratio cannot be evaluated.
    pub passed: Option<bool>,
    /// True when Table 5 is exceeded and the pump passes under Annex F (requires purchaser approval).
    pub requires_purchaser_approval: bool,
    /// Pump-level diagnostic notes.
    pub diagnostics: Vec<String>,
    /// The pump edge, when the check comes from a network solve.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edge_id: Option<piping_ir::EdgeId>,
    /// Operating condition the check was evaluated at (the worst one after enveloping).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub condition_id: Option<String>,
}

/// Never combine load cases from different equipment if one solve omitted a pump.
pub(crate) fn paired_checks(
    mut base: Vec<Api610PumpCheckResult>,
    mut repeat: Vec<Api610PumpCheckResult>,
) -> Result<Vec<Api610PumpCheckResult>, String> {
    if base.len() != repeat.len() {
        return Err("Friction repeat has a different number of pump checks.".into());
    }
    for pump in &mut base {
        let index = repeat
            .iter()
            .position(|p| p.edge_id == pump.edge_id && p.label == pump.label)
            .ok_or_else(|| format!("Friction repeat missing pump check for {}.", pump.label))?;
        pump.include(repeat.swap_remove(index));
    }
    Ok(base)
}

impl Api610PumpCheckResult {
    /// Retain the complete case trace, with the most restrictive decision first.
    /// Ratios are comparable only within the same acceptance basis.
    pub(crate) fn include(&mut self, mut other: Self) {
        let priority = |check: &Self| match check.passed {
            None => 3,
            Some(false) => 2,
            Some(true) if check.requires_purchaser_approval => 1,
            Some(true) => 0,
        };
        let current = priority(self);
        let next = priority(&other);
        if next > current || (next == current && other.basis == self.basis && other.ratio > self.ratio) {
            std::mem::swap(self, &mut other);
        }
        self.cases.append(&mut other.cases);
    }
}

/// Returns the API 610 Table 5 column index for a flange size `dn` (DN).
///
/// Sizes between two tabulated values map to the smaller size; sizes `<= 50` map to
/// column 0 (DN 50); `dn == 0` or `dn > 400` returns `None`.
pub fn api610_column(dn: u32) -> Option<usize> {
    if dn == 0 || dn > API610_SIZES[API610_SIZES.len() - 1] {
        return None;
    }
    let mut k = 0;
    for (i, &size) in API610_SIZES.iter().enumerate() {
        if dn >= size {
            k = i;
        }
    }
    Some(k)
}

/// Returns API 610 Table 5 allowable force and moment ranges (N and N·m) for one nozzle.
///
/// Each component may range from `-value` to `+value`. Returns `None` for `dn == 0` or `dn > 400`.
pub fn api610_table5(dn: u32, face: Api610Face) -> Option<Api610Loads> {
    let k = api610_column(dn)?;
    let (fx, fy, fz) = match face {
        Api610Face::Unknown => return None,
        Api610Face::Top => (MID[k], SMALL[k], LARGE[k]),
        Api610Face::Side => (MID[k], LARGE[k], SMALL[k]),
        Api610Face::End => (LARGE[k], MID[k], SMALL[k]),
    };
    Some(Api610Loads {
        fx,
        fy,
        fz,
        fr: FR[k],
        mx: MX[k],
        my: MY[k],
        mz: MZ[k],
        mr: MR[k],
    })
}

/// A shaft is a direction, so the vertical tolerance must be independent of its length.
pub fn shaft_issue(shaft: Vec3) -> Option<&'static str> {
    let horizontal = shaft[0].hypot(shaft[1]);
    if !shaft.iter().all(|v| v.is_finite()) || !horizontal.is_finite() || shaft == [0.0; 3] {
        Some("Invalid pump shaft axis. Supply a finite, nonzero shaft direction.")
    } else if horizontal <= 1e-9 * shaft[2].abs() {
        Some("The declared shaft axis is vertical. The automatic horizontal check cannot evaluate it. Use reviewVerticalPump separately for eligible in-line pairs.")
    } else {
        None
    }
}

/// Returns the pump's right-handed local axes `[X, Y, Z]` in global coordinates:
/// `X` horizontal along the shaft, `Z` vertical up (`[0, 0, 1]`), and `Y = Z × X`.
pub fn pump_axes(shaft: Vec3) -> [Vec3; 3] {
    let hx = shaft[0];
    let hy = shaft[1];
    let len = hx.hypot(hy);
    // Keep the full load vector in plant axes for an unevaluated nozzle.
    if shaft_issue(shaft).is_some() {
        return [[1., 0., 0.], [0., 1., 0.], UP];
    }
    let x = [hx / len, hy / len, 0.0];
    let y = cross(UP, x);
    [x, y, UP]
}

/// Determines which face of the pump a nozzle lies on (`Top`, `End`, or `Side`).
pub fn api610_face(axis: Vec3, shaft: Vec3) -> Api610Face {
    if shaft_issue(shaft).is_some() {
        return Api610Face::Unknown;
    }
    let [x, _, z] = in_axes(axis, &pump_axes(shaft));
    let len = resultant(axis[0], axis[1], axis[2]);
    let denom = if len == 0.0 { 1.0 } else { len };
    if z.abs() / denom >= FRAC_1_SQRT_2 {
        Api610Face::Top
    } else if x.abs() / denom >= FRAC_1_SQRT_2 {
        Api610Face::End
    } else {
        Api610Face::Side
    }
}

/// Evaluates a single pump nozzle against API 610 Table 5 and Annex F.1.2 (a)–(b).
pub fn check_api610_nozzle(
    input: &Api610NozzleInput,
    centre: Vec3,
    shaft: Vec3,
) -> Api610CheckResult {
    let axes = pump_axes(shaft);
    let f_pump = in_axes(input.load.force_vec(), &axes);
    let m_pump = in_axes(input.load.moment_vec(), &axes);
    let fx = f_pump[0] * 1000.0;
    let fy = f_pump[1] * 1000.0;
    let fz = f_pump[2] * 1000.0;
    let mx = m_pump[0] * 1000.0;
    let my = m_pump[1] * 1000.0;
    let mz = m_pump[2] * 1000.0;

    let applied = Api610Loads {
        fx,
        fy,
        fz,
        fr: resultant(fx, fy, fz),
        mx,
        my,
        mz,
        mr: resultant(mx, my, mz),
    };

    let face = api610_face(input.axis, shaft);
    let table = api610_table5(input.dn, face);
    let rel_global = [
        input.at[0] - centre[0],
        input.at[1] - centre[1],
        input.at[2] - centre[2],
    ];
    let position = in_axes(rel_global, &axes);

    let mut diagnostics = Vec::new();
    let (component_ratios, table5, twice, interaction, table5_passed, annex_f_passed) =
        if let Some(t) = table {
            let ratios = Api610ComponentRatios {
                fx: applied.fx.abs() / t.fx,
                fy: applied.fy.abs() / t.fy,
                fz: applied.fz.abs() / t.fz,
                mx: applied.mx.abs() / t.mx,
                my: applied.my.abs() / t.my,
                mz: applied.mz.abs() / t.mz,
            };
            let t5 = ratios.max_ratio();
            let tw = t5 / 2.0;
            let inter = (applied.fr / (1.5 * t.fr) + applied.mr / (1.5 * t.mr)) / 2.0;
            let t5_ok = t5 <= 1.0;
            let af_ok = tw <= 1.0 && inter <= 1.0;

            if !t5_ok {
                let (comp, val) = ratios.governing_label();
                diagnostics.push(format!(
                    "Nozzle '{}': {} exceeds API 610 Table 5 (ratio {:.3}); Annex F screening required.",
                    input.name, comp, val
                ));
            }
            if tw > 1.0 {
                diagnostics.push(format!(
                    "Nozzle '{}': exceeds 2× Table 5 limit per Annex F.1.2(a) (ratio {:.3}).",
                    input.name, tw
                ));
            }
            if inter > 1.0 {
                diagnostics.push(format!(
                    "Nozzle '{}': exceeds Annex F.1.2(b) interaction limit of 2.0 (value {:.3}, ratio {:.3}).",
                    input.name,
                    inter * 2.0,
                    inter
                ));
            }
            (Some(ratios), Some(t5), Some(tw), Some(inter), Some(t5_ok), Some(af_ok))
        } else {
            if let Some(reason) = shaft_issue(shaft) {
                diagnostics.push(reason.into());
            } else {
                diagnostics.push(format!(
                    "Nozzle '{}': DN {} is outside API 610 Table 5 (DN <= 400); vendor allowables required.",
                    input.name, input.dn
                ));
            }
            (None, None, None, None, None, None)
        };

    Api610CheckResult {
        name: input.name.clone(),
        dn: input.dn,
        face,
        table,
        applied,
        position,
        axis_global: Some(input.axis),
        component_ratios,
        table5,
        twice,
        interaction,
        table5_passed,
        annex_f_passed,
        diagnostics,
    }
}

/// Evaluates one load case of a centrifugal pump with all its nozzles against
/// API 610 Table 5, and Annex F where Table 5 is exceeded.
pub fn check_api610(
    label: impl Into<String>,
    centre: Vec3,
    shaft: Vec3,
    inputs: &[Api610NozzleInput],
) -> Api610PumpCheckResult {
    let label = label.into();
    let nozzles: Vec<Api610CheckResult> = inputs
        .iter()
        .map(|n| check_api610_nozzle(n, centre, shaft))
        .collect();

    let mut centre_loads: Option<Api610Loads> = None;
    let mut frca: Option<f64> = None;
    let mut myca: Option<f64> = None;
    let mut mrca: Option<f64> = None;
    let mut diagnostics = Vec::new();

    if let Some(reason) = shaft_issue(shaft) {
        diagnostics.push(format!("{reason} Loads and relative positions are shown in plant axes only."));
    }
    if nozzles.len() >= 2 {
        let mut f = [0.0_f64; 3];
        let mut m = [0.0_f64; 3];
        for n in &nozzles {
            let force = [n.applied.fx, n.applied.fy, n.applied.fz];
            let moment = [n.applied.mx, n.applied.my, n.applied.mz];
            let arm = cross(n.position, force);
            for k in 0..3 {
                f[k] += force[k];
                m[k] += moment[k] + arm[k];
            }
        }
        let c = Api610Loads {
            fx: f[0],
            fy: f[1],
            fz: f[2],
            fr: resultant(f[0], f[1], f[2]),
            mx: m[0],
            my: m[1],
            mz: m[2],
            mr: resultant(m[0], m[1], m[2]),
        };
        if nozzles.iter().all(|n| n.table.is_some()) {
            let sum_fr: f64 = nozzles.iter().map(|n| n.table.unwrap().fr).sum();
            let sum_my: f64 = nozzles.iter().map(|n| n.table.unwrap().my).sum();
            let sum_mr: f64 = nozzles.iter().map(|n| n.table.unwrap().mr).sum();
            let fr_r = c.fr / (1.5 * sum_fr);
            let my_r = c.my.abs() / (2.0 * sum_my);
            let mr_r = c.mr / (1.5 * sum_mr);
            if fr_r > 1.0 {
                diagnostics.push(format!(
                    "Pump centre resultant force exceeds Annex F eq. (F.3) (ratio {fr_r:.3})."
                ));
            }
            if my_r > 1.0 {
                diagnostics.push(format!(
                    "Pump centre Y-moment exceeds Annex F eq. (F.4) (ratio {my_r:.3})."
                ));
            }
            if mr_r > 1.0 {
                diagnostics.push(format!(
                    "Pump centre resultant moment exceeds Annex F eq. (F.5) (ratio {mr_r:.3})."
                ));
            }
            frca = Some(fr_r);
            myca = Some(my_r);
            mrca = Some(mr_r);
        }
        centre_loads = Some(c);
    } else if nozzles.len() == 1 {
        diagnostics.push(
            "Fewer than two nozzles supplied; pump-centre Annex F transfer (F.3)–(F.5) omitted."
                .into(),
        );
    }

    let table5_vals: Vec<Option<f64>> = nozzles.iter().map(|n| n.table5).collect();
    let table5 = max_all(&table5_vals);

    let mut annex_f_vals: Vec<Option<f64>> = Vec::with_capacity(nozzles.len() * 2 + 3);
    for n in &nozzles {
        annex_f_vals.push(n.twice);
        annex_f_vals.push(n.interaction);
    }
    annex_f_vals.push(frca);
    annex_f_vals.push(myca);
    annex_f_vals.push(mrca);
    let annex_f = max_all(&annex_f_vals);

    let basis = if table5.is_some_and(|r| r > 1.0) && annex_f.is_some() {
        Api610Basis::AnnexF
    } else {
        Api610Basis::Table5
    };
    let ratio = match basis {
        Api610Basis::AnnexF => annex_f,
        Api610Basis::Table5 => table5,
    };
    let passed = ratio.map(|r| r <= 1.0);
    let requires_purchaser_approval = basis == Api610Basis::AnnexF && passed == Some(true);

    if requires_purchaser_approval {
        diagnostics.push(
            "Table 5 exceeded; pump satisfies API 610 Annex F criteria (purchaser approval required)."
                .into(),
        );
    }

    Api610PumpCheckResult {
        cases: Vec::new(),
        label,
        nozzles,
        center_m: Some(centre),
        shaft_axis: shaft_issue(shaft).is_none().then(|| pump_axes(shaft)[0]),
        center_inferred: false,
        shaft_inferred: false,
        centre: centre_loads,
        frca,
        myca,
        mrca,
        table5,
        annex_f,
        ratio,
        basis,
        passed,
        requires_purchaser_approval,
        diagnostics,
        edge_id: None,
        condition_id: None,
    }
}

fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn in_axes(v: Vec3, axes: &[Vec3; 3]) -> Vec3 {
    [dot(v, axes[0]), dot(v, axes[1]), dot(v, axes[2])]
}

fn resultant(a: f64, b: f64, c: f64) -> f64 {
    (a * a + b * b + c * c).sqrt()
}

fn max_all(xs: &[Option<f64>]) -> Option<f64> {
    if xs.is_empty() {
        return None;
    }
    let mut best = f64::NEG_INFINITY;
    for &x in xs {
        let v = x?;
        if v > best {
            best = v;
        }
    }
    Some(best)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn approx_eq(actual: f64, expected: f64, tol: f64) {
        assert!(
            (actual - expected).abs() <= tol,
            "expected {expected} ± {tol}, got {actual} (diff {})",
            (actual - expected).abs()
        );
    }

    /// API 610 Annex F, Example 1A (SI): an OH2 pump, DN 250 end suction and DN 200 top discharge,
    /// its shaft along X.
    fn example_1a() -> Vec<Api610NozzleInput> {
        vec![
            Api610NozzleInput {
                name: "S".into(),
                dn: 250,
                axis: [1.0, 0.0, 0.0],
                at: [0.267, 0.0, 0.0],
                load: Load6::new(12.9, 0.0, -8.852, -1.356, -4.879, -7.458),
            },
            Api610NozzleInput {
                name: "D".into(),
                dn: 200,
                axis: [0.0, 0.0, 1.0],
                at: [0.0, -0.311, 0.381],
                load: Load6::new(7.117, -0.445, 8.674, 0.678, -3.39, -4.882),
            },
        ]
    }

    #[test]
    fn table5_column_maps_intermediate_sizes_down_and_rejects_above_dn400() {
        assert_eq!(api610_column(0), None);
        assert_eq!(api610_column(25), Some(0));
        assert_eq!(api610_column(50), Some(0));
        assert_eq!(api610_column(65), Some(0));
        assert_eq!(api610_column(150), Some(3));
        assert_eq!(api610_column(400), Some(8));
        assert_eq!(api610_column(450), None);
    }

    #[test]
    fn table5_gives_largest_force_along_nozzle_axis() {
        assert_eq!(
            api610_table5(250, Api610Face::End),
            Some(Api610Loads {
                fx: 6670.0,
                fy: 5340.0,
                fz: 4450.0,
                fr: 9630.0,
                mx: 5020.0,
                my: 2440.0,
                mz: 3800.0,
                mr: 6750.0,
            })
        );
        assert_eq!(
            api610_table5(200, Api610Face::Top),
            Some(Api610Loads {
                fx: 3780.0,
                fy: 3110.0,
                fz: 4890.0,
                fr: 6920.0,
                mx: 3530.0,
                my: 1760.0,
                mz: 2580.0,
                mr: 4710.0,
            })
        );
        let side100 = api610_table5(100, Api610Face::Side).unwrap();
        assert_eq!(side100.fx, 1420.0);
        assert_eq!(side100.fy, 1780.0);
        assert_eq!(side100.fz, 1160.0);
    }

    #[test]
    fn face_detection_and_right_handed_pump_axes() {
        assert_eq!(api610_face([0.0, 0.0, -1.0], [0.0, 1.0, 0.0]), Api610Face::Top);
        assert_eq!(api610_face([0.0, 1.0, 0.0], [0.0, 1.0, 0.0]), Api610Face::End);
        assert_eq!(api610_face([1.0, 0.0, 0.0], [0.0, 1.0, 0.0]), Api610Face::Side);

        let axes = pump_axes([0.0, 2.0, 0.0]);
        assert_eq!(axes, [[0.0, 1.0, 0.0], [-1.0, 0.0, 0.0], [0.0, 0.0, 1.0]]);
    }

    #[test]
    fn unsupported_shaft_retains_loads_in_plant_axes_without_a_verdict() {
        for shaft in [[0., 0., 1.], [1e-12, 0., -1.], [0., 0., 0.]] {
            let result = check_api610("OPE", [0.; 3], shaft, &example_1a());
            assert!(result.passed.is_none() && result.ratio.is_none());
            assert!(result.shaft_axis.is_none() && !result.requires_purchaser_approval);
            assert!(result.nozzles.iter().all(|n| n.face == Api610Face::Unknown
                && n.table.is_none() && n.table5_passed.is_none() && n.annex_f_passed.is_none()));
            approx_eq(result.nozzles[0].applied.fx, 12900., 1e-8);
            approx_eq(result.centre.unwrap().fy, -445., 1e-8);
        }
        assert_eq!(pump_axes([0., 1e-12, 0.]), pump_axes([0., 1., 0.]));
    }

    #[test]
    fn failed_cases_only_break_ratio_ties_within_one_basis() {
        let failure = |basis, ratio| {
            let mut check = check_api610("A", [0.; 3], [1., 0., 0.], &example_1a());
            check.basis = basis;
            check.passed = Some(false);
            check.requires_purchaser_approval = false;
            check.ratio = Some(ratio);
            check
        };
        for (first, second) in [
            (Api610Basis::AnnexF, Api610Basis::Table5),
            (Api610Basis::Table5, Api610Basis::AnnexF),
        ] {
            let mut result = failure(first, 1.2);
            result.include(failure(second, 3.0));
            assert_eq!(result.basis, first);
            assert_eq!(result.ratio, Some(1.2));
            result.include(failure(first, 1.6));
            assert_eq!(result.ratio, Some(1.6));
            assert_eq!(result.passed, Some(false));
        }
    }

    #[test]
    fn friction_repeat_matches_equipment_before_ranking_decisions() {
        let mut a = check_api610("A", [0.; 3], [1., 0., 0.], &example_1a());
        a.edge_id = Some(4);
        assert!(a.requires_purchaser_approval);
        let mut b = a.clone();
        b.edge_id = Some(6);
        let mut failed = a.clone();
        failed.passed = Some(false);
        failed.requires_purchaser_approval = false;
        failed.ratio = Some(0.);
        let checks = paired_checks(vec![a.clone(), b.clone()], vec![b.clone(), failed.clone()]).unwrap();
        assert_eq!(checks[0].passed, Some(false));
        assert!(checks[1].requires_purchaser_approval);
        let mut unknown = a.clone();
        unknown.passed = None;
        failed.include(unknown);
        assert_eq!(failed.passed, None);
        assert!(paired_checks(vec![a.clone()], vec![b]).is_err());
        assert!(paired_checks(vec![a], vec![]).is_err());
    }

    #[test]
    fn annex_f_example_1a_matches_standard_values() {
        let c = check_api610("OPE", [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], &example_1a());

        assert_eq!(c.nozzles[0].face, Api610Face::End);
        assert_eq!(c.nozzles[1].face, Api610Face::Top);
        approx_eq(c.nozzles[0].table5.unwrap(), 4879.0 / 2440.0, 1e-6);
        approx_eq(c.nozzles[1].table5.unwrap(), 3390.0 / 1760.0, 1e-6);
        assert!(c.nozzles[0].twice.unwrap() < 1.0);
        assert_eq!(c.nozzles[0].table5_passed, Some(false));
        assert_eq!(c.nozzles[0].annex_f_passed, Some(true));

        // Interaction equations (F.1) and (F.2), standard rounds to 1.96 and 1.93.
        approx_eq(c.nozzles[0].applied.fr, 15645.0, 5.0);
        approx_eq(c.nozzles[0].applied.mr, 9015.0, 5.0);
        approx_eq(
            c.nozzles[0].interaction.unwrap() * 2.0,
            15645.0 / (1.5 * 9630.0) + 9015.0 / (1.5 * 6750.0),
            1e-3,
        );
        approx_eq(c.nozzles[1].interaction.unwrap() * 2.0, 1.93, 5e-3);

        // Pump centre transfer (F.3)–(F.5).
        let centre = c.centre.expect("pump centre loads");
        approx_eq(centre.fx, 20017.0, 1e-3);
        approx_eq(centre.fr, 20023.0, 5.0);
        approx_eq(centre.mx, -3206.0, 1.0);
        approx_eq(centre.my, -3194.0, 1.0);
        approx_eq(centre.mz, -10127.0, 1.0);
        approx_eq(centre.mr, 11092.0, 5.0);
        approx_eq(c.frca.unwrap(), 20023.0 / 24825.0, 1e-3);
        approx_eq(c.myca.unwrap(), 3194.0 / 8400.0, 1e-3);
        approx_eq(c.mrca.unwrap(), 11092.0 / (1.5 * (6750.0 + 4710.0)), 1e-3);

        // Passes under Annex F once Table 5 is exceeded.
        assert_eq!(c.basis, Api610Basis::AnnexF);
        assert_eq!(c.passed, Some(true));
        assert!(c.requires_purchaser_approval);
        let ratio = c.ratio.unwrap();
        assert!(ratio < 1.0);
        approx_eq(
            ratio,
            c.nozzles[0].interaction.unwrap().max(4879.0 / 2440.0 / 2.0),
            1e-9,
        );
    }

    #[test]
    fn rotated_pump_in_plan_gives_identical_results() {
        let base = check_api610("OPE", [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], &example_1a());
        let turn = |v: Vec3| [-v[1], v[0], v[2]];
        let turned: Vec<Api610NozzleInput> = example_1a()
            .into_iter()
            .map(|n| Api610NozzleInput {
                name: n.name,
                dn: n.dn,
                axis: turn(n.axis),
                at: turn(n.at),
                load: Load6::new(
                    -n.load.fy,
                    n.load.fx,
                    n.load.fz,
                    -n.load.my,
                    n.load.mx,
                    n.load.mz,
                ),
            })
            .collect();

        let rot = check_api610("OPE", [0.0, 0.0, 0.0], [0.0, 1.0, 0.0], &turned);
        assert_eq!(rot.shaft_axis, Some([0.0, 1.0, 0.0]));
        assert_eq!(rot.nozzles[0].axis_global, Some(turned[0].axis));
        approx_eq(rot.centre.unwrap().mz, base.centre.unwrap().mz, 1e-6);
        approx_eq(rot.ratio.unwrap(), base.ratio.unwrap(), 1e-9);
        assert_eq!(rot.basis, base.basis);
    }

    #[test]
    fn small_single_nozzle_stays_on_table5_without_centre_transfer() {
        let mut single = example_1a().remove(1);
        single.load = Load6::new(1.0, 1.0, 1.0, 0.5, 0.5, 0.5);
        let res = check_api610("SUS", [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], &[single]);

        assert_eq!(res.basis, Api610Basis::Table5);
        assert!(res.centre.is_none());
        assert_eq!(res.passed, Some(true));
        assert!(!res.requires_purchaser_approval);
        approx_eq(res.ratio.unwrap(), 1000.0 / 3110.0, 1e-6);
    }

    #[test]
    fn oversize_nozzle_above_dn400_reports_vendor_diagnostic() {
        let mut big = example_1a();
        big[0].dn = 500;
        let res = check_api610("OPE", [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], &big);

        assert!(res.nozzles[0].table.is_none());
        assert!(res.nozzles[0].table5.is_none());
        assert!(res.ratio.is_none());
        assert!(res.passed.is_none());
        assert!(!res.nozzles[0].diagnostics.is_empty());
    }

    #[test]
    fn dto_serde_uses_camel_case() {
        let res = check_api610("OPE", [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], &example_1a());
        let json = serde_json::to_string(&res).expect("serialize");
        assert!(json.contains("\"annexF\""));
        assert!(json.contains("\"requiresPurchaserApproval\":true"));
        let back: Api610PumpCheckResult = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(res, back);
    }
}
