//! Pipeline code checks: ASME B31.4 (liquid pipelines) and ASME B31.8 (gas pipelines).
//!
//! The FEA is the same as for B31.3; only the stress definitions and limits change. Clauses
//! are those of the editions publicly available for reference, ASME B31.4-2002 and
//! ASME B31.8-2003 (incorporated by reference in 49 CFR 195/192); later editions renumber
//! several paragraphs and must be checked before relying on a verdict.
//!
//! B31.4-2002
//! * §404.1.2 / §402.3.1(a): `t = P·D / (2·S)`, `S = 0.72·E·SMYS`; hoop stress ≤ S.
//! * Restrained lines, §419.6.4(b) and §402.3.2(c): `SL = E·α·(T2 − T1) − ν·SH`
//!   (compression positive), beam bending added for supported above-ground portions; the
//!   equivalent tensile stress (maximum shear) ≤ 0.90·SMYS.
//! * Unrestrained lines, §419.6.4(c), §402.3.2(c)–(d): `SE = √(Sb² + 4·St²)` from the
//!   expansion moments ≤ `SA = 0.72·SMYS`; pressure + weight + sustained longitudinal
//!   stress ≤ `0.75·SA`.
//!
//! B31.8-2003
//! * §841.11: `P = (2·S·t / D)·F·E·T` with F from Table 841.114A and T from Table 841.116A.
//! * Restrained, §833.2–§833.4: `SL = SP + ST + SX + SB`, `SP = 0.3·SH`, `ST = E·α·(T1 − T2)`;
//!   `|SL| ≤ 0.9·S·T`; combined `|SH − SL|` (or von Mises) ≤ `k·S·T` with `k = 0.90`.
//! * Unrestrained, §833.6: `SL = SP + SX + SB`, `SP = 0.5·SH`, ≤ `0.75·S·T`.
//! * Unrestrained, §833.8: `SE = ME / Z` ≤ `SA = f·[1.25·(Sc + Sh) − SL]`,
//!   `Sc = Sh = 0.33·Su·T`, `f = 6·N^−0.2 ≤ 1.0`.
//!
//! Occasional loads (wind, earthquake, thrusts), `check_pipeline_occasional`, per element end
//! and condition with signed section forces:
//! * B31.4-2002 §402.3.3(a): longitudinal stress from pressure, live and dead loads plus the
//!   occasional loads ≤ 0.80·SMYS (pressure term ν·SH restrained, P·D/4t unrestrained).
//! * B31.8-2003 restrained: |SL| ≤ 0.9·S·T (§833.3(b)) and |SH − SL| ≤ k·S·T with k = 1.0 for
//!   occasional non-periodic loads of short duration (§833.4(c)).
//! * B31.8-2003 unrestrained: §833.6 gives no occasional allowance, so SL with the occasional
//!   stress is held to 0.75·S·T (conservative reading).
//!
//! Restrained lines add the sustained FEA axial stress SX (signed) at each end.
//!
//! Bending moments come from the FEA with the in/out-of-plane SIFs of the B31.3 model
//! (governing of the two, applied to the resultant). Sustained bending uses `0.75·i ≥ 1`
//! (B31.8 §833.2(e)); expansion bending uses `i`.

use std::collections::HashMap;
use std::f64::consts::PI;

use dedaliano_engine::types::{AnalysisResults3D, ElementForces3D};
use piping_ir::{EdgeId, EdgeKind, NodeId, OperatingCondition, PipingNetwork};
use serde::{Deserialize, Serialize};

use crate::compiler::{CompiledElementMeta, CompiledModel};
use crate::occasional::{lifted_rests, occasional_solutions, OccasionalLoadCase};
use crate::StressOptions;

/// Which pipeline code to check.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", tag = "code")]
pub enum PipelineCode {
    /// ASME B31.4 liquid hydrocarbon pipelines.
    #[serde(rename = "B31.4", alias = "b31_4", alias = "B31_4")]
    B31_4,
    /// ASME B31.8 gas transmission pipelines.
    #[serde(rename = "B31.8", alias = "b31_8", alias = "B31_8")]
    B31_8 {
        #[serde(default, rename = "locationClass", alias = "location_class")]
        location_class: LocationClass,
    },
}

/// ASME B31.8 location class (Table 841.114A basic design factor).
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum LocationClass {
    #[default]
    Class1Div1,
    Class1Div2,
    Class2,
    Class3,
    Class4,
}

impl LocationClass {
    /// Basic design factor F, ASME B31.8-2003 Table 841.114A.
    pub fn design_factor(self) -> f64 {
        match self {
            Self::Class1Div1 => 0.80,
            Self::Class1Div2 => 0.72,
            Self::Class2 => 0.60,
            Self::Class3 => 0.50,
            Self::Class4 => 0.40,
        }
    }
}

/// Axial restraint condition of the line (B31.4 §419.6.4(a), B31.8 §833.1).
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AxialRestraint {
    /// Buried, or above ground on rigid supports: axial growth is prevented.
    Restrained,
    /// Free to displace axially and flex at bends (above-ground, flexible layout).
    #[default]
    Unrestrained,
}

/// Options for the pipeline code check.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PipelineCheckOptions {
    #[serde(flatten)]
    pub code: PipelineCode,
    #[serde(default)]
    pub restraint: AxialRestraint,
    /// Longitudinal weld joint factor E (B31.4 Table 402.4.3, B31.8 Table 841.115A).
    #[serde(default = "one")]
    pub weld_joint_factor: f64,
    /// Overrides the material SMYS, MPa.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub smys_mpa: Option<f64>,
    /// B31.8 §833.4 k for long-duration loads (≤ 0.90).
    #[serde(default = "default_k")]
    pub combined_k: f64,
}

fn one() -> f64 {
    1.0
}

fn default_k() -> f64 {
    0.90
}

impl PipelineCheckOptions {
    pub fn new(code: PipelineCode) -> Self {
        Self {
            code,
            restraint: AxialRestraint::default(),
            weld_joint_factor: 1.0,
            smys_mpa: None,
            combined_k: 0.90,
        }
    }
}

/// Temperature derating factor T, ASME B31.8-2003 Table 841.116A (interpolated; 1.0 at
/// 121 °C (250 °F) and below). Above 232 °C (450 °F) the table ends and the last slope is
/// extrapolated, with a warning from the caller.
pub fn temperature_derating_factor(temp_c: f64) -> f64 {
    const TABLE_F: [(f64, f64); 5] = [(250.0, 1.000), (300.0, 0.967), (350.0, 0.933), (400.0, 0.900), (450.0, 0.867)];
    let temp_f = temp_c * 9.0 / 5.0 + 32.0;
    if temp_f <= TABLE_F[0].0 {
        return 1.0;
    }
    let seg = TABLE_F
        .windows(2)
        .find(|w| temp_f <= w[1].0)
        .unwrap_or(&TABLE_F[3..5]);
    let (t0, f0) = seg[0];
    let (t1, f1) = seg[1];
    f0 + (f1 - f0) * (temp_f - t0) / (t1 - t0)
}

/// One stress check of one edge: value, allowable and ratio.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PipelineStressCheck {
    pub name: String,
    pub clause: String,
    pub stress_mpa: f64,
    pub allowable_mpa: f64,
    pub ratio: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PipelineEdgeResult {
    pub edge_id: EdgeId,
    pub smys_mpa: f64,
    pub hoop_stress_mpa: f64,
    /// Pressure design wall (B31.4 §404.1.2 / B31.8 §841.11 solved for t), m.
    pub required_wall_m: f64,
    /// Design pressure the nominal wall allows, Pa gauge.
    pub design_pressure_pa: f64,
    /// B31.8 temperature derating factor T (1 for B31.4).
    pub temperature_factor: f64,
    /// FEA components on the nominal section less corrosion allowance, MPa: sustained
    /// axial + bending (no pressure), operating bending and torsional shear, expansion range.
    pub sustained_longitudinal_mpa: f64,
    pub operating_bending_mpa: f64,
    pub operating_torsion_mpa: f64,
    pub expansion_range_mpa: f64,
    /// Fully restrained thermal stress E·α·(T2 − T1), MPa (compression when positive).
    pub thermal_stress_mpa: f64,
    pub checks: Vec<PipelineStressCheck>,
    pub governing_ratio: f64,
    pub passed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PipelineCodeResult {
    pub code: String,
    pub edition: String,
    pub restraint: AxialRestraint,
    /// Design factor: 0.72 for B31.4, F of the location class for B31.8.
    pub design_factor: f64,
    pub edges: Vec<PipelineEdgeResult>,
    pub max_ratio: f64,
    pub passed: bool,
    pub warnings: Vec<String>,
}

fn check(name: &str, clause: &str, stress: f64, allowable: f64) -> PipelineStressCheck {
    PipelineStressCheck {
        name: name.into(),
        clause: clause.into(),
        stress_mpa: stress,
        allowable_mpa: allowable,
        ratio: if allowable > 0.0 { stress / allowable } else { f64::INFINITY },
    }
}

/// Element-end stresses from the FEA, MPa, for one edge.
#[derive(Default)]
struct EndStresses {
    /// Max sustained bending + axial (non-pressure) longitudinal stress, tension positive.
    sus_long: f64,
    /// Max expansion stress range √(Sb² + 4·St²).
    expansion: f64,
    /// Max operating bending stress (magnitude; checked with both signs).
    ope_bending: f64,
    /// Max operating torsional shear.
    ope_torsion: f64,
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn evaluate_pipeline_code(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    opts: &StressOptions,
    pipeline: &PipelineCheckOptions,
    compiled: &CompiledModel,
    elems_by_edge: &HashMap<EdgeId, Vec<&CompiledElementMeta>>,
    sus_ef: &HashMap<usize, &ElementForces3D>,
    ope_ef: &HashMap<usize, &ElementForces3D>,
) -> Result<PipelineCodeResult, String> {
    let mut warnings = Vec::new();
    let (code, edition, design_factor) = match pipeline.code {
        PipelineCode::B31_4 => ("ASME B31.4", "2002", 0.72),
        PipelineCode::B31_8 { location_class } => ("ASME B31.8", "2003", location_class.design_factor()),
    };
    let e_joint = pipeline.weld_joint_factor;
    if !(e_joint > 0.0 && e_joint <= 1.0) {
        return Err(format!("weldJointFactor must be in (0, 1], got {e_joint}"));
    }
    let k = pipeline.combined_k;
    if !(k > 0.0 && k <= 0.90) {
        return Err(format!("combinedK must be in (0, 0.90] for long-duration loads, got {k}"));
    }
    let mut edges = Vec::new();
    let mut beyond_scope: Vec<EdgeId> = Vec::new();
    let mut max_temp = f64::NEG_INFINITY;
    for meta in &compiled.edges {
        let Some(edge) = net.edge(meta.edge_id) else { continue };
        if !matches!(edge.kind, EdgeKind::Pipe { .. }) {
            continue;
        }
        let mat = net
            .materials
            .get(&meta.material_key)
            .ok_or_else(|| format!("Missing material '{}'", meta.material_key))?;
        let smys = pipeline.smys_mpa.unwrap_or(mat.sy_mpa);
        if smys.is_nan() || smys <= 0.0 {
            return Err(format!("Edge {}: SMYS must be positive", meta.edge_id));
        }
        let od = meta.dims.od_m;
        let t = meta.dims.wall_m - opts.corrosion_allowance_m.max(0.0);
        if !(t > 1e-6 && 2.0 * t < od) {
            return Err(format!("Edge {}: corrosion allowance exceeds the wall", meta.edge_id));
        }
        let p_mpa = meta.pressure_pa.max(0.0) * 1e-6;
        let hoop = p_mpa * od / (2.0 * t);
        let temp_factor = match pipeline.code {
            PipelineCode::B31_4 => {
                if meta.temperature_c > 120.0 {
                    beyond_scope.push(meta.edge_id);
                    max_temp = max_temp.max(meta.temperature_c);
                }
                1.0
            }
            PipelineCode::B31_8 { .. } => {
                if meta.temperature_c > 232.0 {
                    beyond_scope.push(meta.edge_id);
                    max_temp = max_temp.max(meta.temperature_c);
                }
                temperature_derating_factor(meta.temperature_c)
            }
        };
        let s_hoop = design_factor * e_joint * temp_factor * smys;
        let required_wall_m = p_mpa * od / (2.0 * s_hoop);
        let design_pressure_pa = 2.0 * s_hoop * t / od * 1e6;

        // FEA stresses on the nominal (corroded) section.
        let id = od - 2.0 * t;
        let area = 0.25 * PI * (od * od - id * id);
        let z = (PI / 32.0) * (od.powi(4) - id.powi(4)) / od;
        let mut s = EndStresses::default();
        // Per end: signed sustained axial stress SX (tension positive), OPE bending SB and
        // OPE torsional shear, for the restrained checks.
        let mut restrained_ends: Vec<(f64, f64, f64)> = Vec::new();
        for em in elems_by_edge.get(&meta.edge_id).map(Vec::as_slice).unwrap_or(&[]) {
            let (Some(fs), Some(fo)) = (sus_ef.get(&em.solver_element_id), ope_ef.get(&em.solver_element_id)) else {
                continue;
            };
            let ends = [
                ((fs.n_start, fs.mx_start, fs.my_start, fs.mz_start), (fo.mx_start, fo.my_start, fo.mz_start), em.i_in_start.max(em.i_out_start)),
                ((fs.n_end, fs.mx_end, fs.my_end, fs.mz_end), (fo.mx_end, fo.my_end, fo.mz_end), em.i_in_end.max(em.i_out_end)),
            ];
            for ((n_s, mt_s, my_s, mz_s), (mt_o, my_o, mz_o), i) in ends {
                let i_sus = (0.75 * i).max(1.0);
                // kN / m² / 1000 = MPa.
                let sus_axial = n_s.abs() / area / 1000.0;
                let sus_bend = i_sus * my_s.hypot(mz_s) / z / 1000.0;
                s.sus_long = s.sus_long.max(sus_axial + sus_bend);
                let sb = i * (my_o - my_s).hypot(mz_o - mz_s) / z / 1000.0;
                let st = (mt_o - mt_s).abs() / (2.0 * z) / 1000.0;
                s.expansion = s.expansion.max(sb.hypot(2.0 * st));
                s.ope_bending = s.ope_bending.max(i_sus * my_o.hypot(mz_o) / z / 1000.0);
                s.ope_torsion = s.ope_torsion.max(mt_o.abs() / (2.0 * z) / 1000.0);
                restrained_ends.push((
                    n_s / area / 1000.0,
                    i_sus * my_o.hypot(mz_o) / z / 1000.0,
                    mt_o.abs() / (2.0 * z) / 1000.0,
                ));
            }
        }

        let e_mod = mat.e_ambient();
        let alpha = mat.equivalent_alpha(net.install_temperature_c, meta.temperature_c);
        let delta_t = meta.temperature_c - net.install_temperature_c;
        // False when a check the code requires could not be run on this edge.
        let mut complete = true;
        let mut checks = vec![check(
            "Hoop stress",
            match pipeline.code {
                PipelineCode::B31_4 => "B31.4 §402.3.2(a), S = 0.72·E·SMYS",
                PipelineCode::B31_8 { .. } => "B31.8 §841.11, F·E·T·S",
            },
            hoop,
            s_hoop,
        )];
        let nu = 0.3;
        match (pipeline.code, pipeline.restraint) {
            (PipelineCode::B31_4, AxialRestraint::Restrained) => {
                // Tension-positive longitudinal stress, both signs of the beam bending, plus the
                // sustained axial stress SX at the same end.
                let base = nu * hoop - e_mod * alpha * delta_t;
                let eq = restrained_ends
                    .iter()
                    .flat_map(|&(sx, sb, _)| [base + sx + sb, base + sx - sb])
                    .map(|sl| (hoop - sl).abs().max(hoop.abs()).max(sl.abs()))
                    .fold((hoop - base).abs().max(hoop.abs()).max(base.abs()), f64::max);
                checks.push(check(
                    "Equivalent tensile stress (restrained)",
                    "B31.4 §419.6.4(b), §402.3.2(c): ≤ 0.90·SMYS",
                    eq,
                    0.90 * smys,
                ));
            }
            (PipelineCode::B31_4, AxialRestraint::Unrestrained) => {
                let sa = 0.72 * smys;
                checks.push(check("Expansion stress range", "B31.4 §419.6.4(c): SE ≤ SA = 0.72·SMYS", s.expansion, sa));
                checks.push(check(
                    "Additive longitudinal stress",
                    "B31.4 §402.3.2(d): pressure + weight + sustained ≤ 0.75·SA",
                    p_mpa * od / (4.0 * t) + s.sus_long,
                    0.75 * sa,
                ));
            }
            (PipelineCode::B31_8 { .. }, AxialRestraint::Restrained) => {
                // SL = SP + ST + SX + SB per end (§833.2), both signs of SB.
                let base = 0.3 * hoop + e_mod * alpha * (-delta_t);
                let ends: Vec<(f64, f64, f64)> =
                    if restrained_ends.is_empty() { vec![(0.0, 0.0, 0.0)] } else { restrained_ends.clone() };
                let sl_max = ends
                    .iter()
                    .flat_map(|&(sx, sb, _)| [base + sx + sb, base + sx - sb])
                    .fold(0.0_f64, |m, v| m.max(v.abs()));
                checks.push(check("Longitudinal stress |SL|", "B31.8 §833.3(b): ≤ 0.9·S·T", sl_max, 0.9 * smys * temp_factor));
                let tresca = ends
                    .iter()
                    .map(|&(sx, sb, tau)| {
                        [base + sx + sb, base + sx - sb]
                            .iter()
                            .fold(0.0_f64, |m, sl| m.max((hoop - sl).abs()))
                            .hypot(2.0 * tau)
                    })
                    .fold(0.0_f64, f64::max);
                checks.push(check(
                    "Combined biaxial stress (Tresca)",
                    "B31.8 §833.4(a)(1): |SH − SL| ≤ k·S·T",
                    tresca,
                    k * smys * temp_factor,
                ));
            }
            (PipelineCode::B31_8 { .. }, AxialRestraint::Unrestrained) => {
                let sl = 0.5 * hoop + s.sus_long;
                checks.push(check("Longitudinal stress", "B31.8 §833.6(b): SL ≤ 0.75·S·T", sl, 0.75 * smys * temp_factor));
                match mat.tensile_strength_mpa() {
                    Some(su) => {
                        let f = (6.0 * (cond.cycles.max(1) as f64).powf(-0.2)).min(1.0);
                        let sch = 0.33 * su * temp_factor;
                        let sa = f * (1.25 * (sch + sch) - sl);
                        checks.push(check(
                            "Expansion stress range",
                            "B31.8 §833.8: SE = ME/Z ≤ f·[1.25·(Sc + Sh) − SL]",
                            s.expansion,
                            sa.max(0.0),
                        ));
                    }
                    None => {
                        complete = false;
                        warnings.push(format!(
                            "Edge {}: material '{}' has no tensile strength; B31.8 §833.8 expansion range not checked, so the edge cannot pass.",
                            meta.edge_id, meta.material_key
                        ));
                    }
                }
            }
        }
        let governing_ratio = checks.iter().map(|c| c.ratio).fold(0.0, f64::max);
        edges.push(PipelineEdgeResult {
            edge_id: meta.edge_id,
            smys_mpa: smys,
            hoop_stress_mpa: hoop,
            required_wall_m,
            design_pressure_pa,
            temperature_factor: temp_factor,
            sustained_longitudinal_mpa: s.sus_long,
            operating_bending_mpa: s.ope_bending,
            operating_torsion_mpa: s.ope_torsion,
            expansion_range_mpa: s.expansion,
            thermal_stress_mpa: e_mod * alpha * delta_t,
            checks,
            governing_ratio,
            passed: complete && governing_ratio <= 1.0,
        });
    }
    if edges.is_empty() {
        warnings.push("No pipe edges to check against the pipeline code; nothing passes.".into());
    }
    if !beyond_scope.is_empty() {
        warnings.insert(
            0,
            match pipeline.code {
                PipelineCode::B31_4 => format!(
                    "Edges {beyond_scope:?} run up to {max_temp:.0} °C, above the 120 °C (250 °F) scope of B31.4 §400.1."
                ),
                PipelineCode::B31_8 { .. } => format!(
                    "Edges {beyond_scope:?} run up to {max_temp:.0} °C, beyond Table 841.116A (232 °C / 450 °F); T extrapolated."
                ),
            },
        );
    }
    let max_ratio = edges.iter().map(|e| e.governing_ratio).fold(0.0, f64::max);
    Ok(PipelineCodeResult {
        code: code.into(),
        edition: edition.into(),
        restraint: pipeline.restraint,
        design_factor,
        passed: !edges.is_empty() && edges.iter().all(|e| e.passed),
        edges,
        max_ratio,
        warnings,
    })
}

/// One edge of an occasional load case checked against the pipeline code.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PipelineOccasionalEdge {
    pub edge_id: EdgeId,
    /// Operating condition that governs this edge.
    pub condition_id: String,
    /// Occasional longitudinal stress (axial + intensified bending) at the governing end, MPa.
    pub occasional_mpa: f64,
    pub checks: Vec<PipelineStressCheck>,
    pub governing_ratio: f64,
    pub passed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PipelineOccasionalResult {
    pub case_name: String,
    pub edges: Vec<PipelineOccasionalEdge>,
    pub max_ratio: f64,
    /// Rests that lift off under SUS ± OCC in some condition. The linear occasional solve
    /// holds them, so the case is not verified when this is not empty.
    pub lifted_rests: Vec<NodeId>,
    pub verified: bool,
    pub passed: bool,
    pub notes: Vec<String>,
    pub warnings: Vec<String>,
}

/// Section forces at one element end: axial (kN, tension positive), torsion and the two
/// bending moments (kN·m).
#[derive(Clone, Copy)]
struct EndForces {
    n: f64,
    t: f64,
    m: [f64; 2],
}

impl EndForces {
    fn plus(self, o: EndForces, sign: f64) -> EndForces {
        EndForces { n: self.n + sign * o.n, t: self.t + sign * o.t, m: [self.m[0] + sign * o.m[0], self.m[1] + sign * o.m[1]] }
    }
}

fn end_forces(ef: &ElementForces3D) -> [EndForces; 2] {
    [
        EndForces { n: ef.n_start, t: ef.mx_start, m: [ef.my_start, ef.mz_start] },
        EndForces { n: ef.n_end, t: ef.mx_end, m: [ef.my_end, ef.mz_end] },
    ]
}

/// Checks occasional load cases (wind, earthquake, thrusts) against the pipeline code.
///
/// For every operating condition the linear model (rests and guides bilateral) is solved for
/// SUS, OPE and the pure occasional load, and at every element end, with the occasional
/// load in both senses, the signed section forces are combined before the code rule is
/// applied: axial N/A and intensified bending i·|M|/Z (0.75·i ≥ 1), torsion as shear.
/// * B31.4 §402.3.3(a): |S_P + N/A ± S_B| ≤ 0.80·SMYS, S_P = ν·SH restrained or SH/2
///   unrestrained, with SUS + OCC forces.
/// * B31.8 restrained: SL = 0.3·SH − E·α·ΔT + N_SUS±OCC/A ± S_B(OPE ± OCC); |SL| ≤ 0.9·S·T
///   (§833.3(b)) and the Tresca combination with torsion ≤ 1.0·S·T (§833.4(c)).
/// * B31.8 unrestrained: |0.5·SH + N/A ± S_B| ≤ 0.75·S·T (§833.6(b), no occasional
///   allowance), with SUS + OCC forces.
///
/// The governing end and condition are chosen after applying the rule.
pub fn check_pipeline_occasional(
    net: &PipingNetwork,
    opts: &StressOptions,
    pipeline: &PipelineCheckOptions,
    cases: &[OccasionalLoadCase],
) -> Result<Vec<PipelineOccasionalResult>, String> {
    let conditions = if net.conditions.is_empty() {
        vec![OperatingCondition {
            id: "DEFAULT".into(),
            name: "Ambient".into(),
            temperature_c: net.install_temperature_c,
            pressure_pa: 0.0,
            cycles: 7_000,
        }]
    } else {
        net.conditions.clone()
    };
    let nu = 0.3;
    cases
        .iter()
        .map(|case| {
            let mut best: HashMap<EdgeId, PipelineOccasionalEdge> = HashMap::new();
            let mut lifted: Vec<NodeId> = Vec::new();
            let mut warnings: Vec<String> = Vec::new();
            for cond in &conditions {
                let sol = occasional_solutions(net, cond, case, opts)?;
                for w in &sol.warnings {
                    if !warnings.contains(w) {
                        warnings.push(w.clone());
                    }
                }
                for id in lifted_rests(net, &sol) {
                    if !lifted.contains(&id) {
                        lifted.push(id);
                    }
                }
                let by_id = |r: &AnalysisResults3D| -> HashMap<usize, [EndForces; 2]> {
                    r.element_forces.iter().map(|ef| (ef.element_id, end_forces(ef))).collect()
                };
                let (sus, ope, occ) = (by_id(&sol.sus), by_id(&sol.ope), by_id(&sol.occ));
                for meta in &sol.compiled.edges {
                    let Some(edge) = net.edge(meta.edge_id) else { continue };
                    if !matches!(edge.kind, EdgeKind::Pipe { .. }) {
                        continue;
                    }
                    let mat = net
                        .materials
                        .get(&meta.material_key)
                        .ok_or_else(|| format!("Missing material '{}'", meta.material_key))?;
                    let smys = pipeline.smys_mpa.unwrap_or(mat.sy_mpa);
                    let od = meta.dims.od_m;
                    let t = meta.dims.wall_m - opts.corrosion_allowance_m.max(0.0);
                    if !(t > 1e-6 && 2.0 * t < od) {
                        return Err(format!("Edge {}: corrosion allowance exceeds the wall", meta.edge_id));
                    }
                    let hoop = meta.pressure_pa.max(0.0) * 1e-6 * od / (2.0 * t);
                    let st = smys
                        * match pipeline.code {
                            PipelineCode::B31_4 => 1.0,
                            PipelineCode::B31_8 { .. } => temperature_derating_factor(meta.temperature_c),
                        };
                    let id = od - 2.0 * t;
                    let area = 0.25 * PI * (od * od - id * id);
                    let z = (PI / 32.0) * (od.powi(4) - id.powi(4)) / od;
                    let thermal = mat.e_ambient()
                        * mat.equivalent_alpha(net.install_temperature_c, meta.temperature_c)
                        * (meta.temperature_c - net.install_temperature_c);
                    for em in sol.compiled.elements.iter().filter(|em| em.edge_id == meta.edge_id) {
                        let id_e = em.solver_element_id;
                        let (Some(fs), Some(fo), Some(fc)) = (sus.get(&id_e), ope.get(&id_e), occ.get(&id_e)) else {
                            continue;
                        };
                        let sif = [em.i_in_start.max(em.i_out_start), em.i_in_end.max(em.i_out_end)];
                        for end in 0..2 {
                            let i_sus = (0.75 * sif[end]).max(1.0);
                            let c = fc[end];
                            // kN / m² / 1000 = MPa.
                            let s_occ = (c.n.abs() / area + i_sus * c.m[0].hypot(c.m[1]) / z) / 1000.0;
                            for sign in [1.0, -1.0] {
                                let sus_occ = fs[end].plus(c, sign);
                                let axial = sus_occ.n / area / 1000.0;
                                let checks = match (pipeline.code, pipeline.restraint) {
                                    (PipelineCode::B31_4, restraint) => {
                                        let sp = match restraint {
                                            AxialRestraint::Restrained => nu * hoop,
                                            AxialRestraint::Unrestrained => 0.5 * hoop,
                                        };
                                        let sb = i_sus * sus_occ.m[0].hypot(sus_occ.m[1]) / z / 1000.0;
                                        let sl = (sp + axial + sb).abs().max((sp + axial - sb).abs());
                                        vec![check(
                                            "Longitudinal stress with occasional loads",
                                            "B31.4 §402.3.3(a): pressure + live + dead + occasional ≤ 0.80·SMYS",
                                            sl,
                                            0.80 * smys,
                                        )]
                                    }
                                    (PipelineCode::B31_8 { .. }, AxialRestraint::Restrained) => {
                                        let ope_occ = fo[end].plus(c, sign);
                                        let sb = i_sus * ope_occ.m[0].hypot(ope_occ.m[1]) / z / 1000.0;
                                        let tau = ope_occ.t.abs() / (2.0 * z) / 1000.0;
                                        let base = 0.3 * hoop - thermal + axial;
                                        let sls = [base + sb, base - sb];
                                        let sl_max = sls.iter().fold(0.0_f64, |m, v| m.max(v.abs()));
                                        let tresca =
                                            sls.iter().fold(0.0_f64, |m, sl| m.max((hoop - sl).abs())).hypot(2.0 * tau);
                                        vec![
                                            check("Longitudinal stress |SL| with occasional loads", "B31.8 §833.3(b): ≤ 0.9·S·T", sl_max, 0.9 * st),
                                            check(
                                                "Combined biaxial stress with occasional loads",
                                                "B31.8 §833.4(c): |SH − SL| ≤ 1.0·S·T for occasional short-duration loads",
                                                tresca,
                                                st,
                                            ),
                                        ]
                                    }
                                    (PipelineCode::B31_8 { .. }, AxialRestraint::Unrestrained) => {
                                        let sb = i_sus * sus_occ.m[0].hypot(sus_occ.m[1]) / z / 1000.0;
                                        let sp = 0.5 * hoop + axial;
                                        vec![check(
                                            "Longitudinal stress with occasional loads",
                                            "B31.8 §833.6(b): SL ≤ 0.75·S·T",
                                            (sp + sb).abs().max((sp - sb).abs()),
                                            0.75 * st,
                                        )]
                                    }
                                };
                                let ratio = checks.iter().map(|c| c.ratio).fold(0.0, f64::max);
                                let better = best.get(&meta.edge_id).is_none_or(|b| ratio > b.governing_ratio);
                                if better {
                                    best.insert(
                                        meta.edge_id,
                                        PipelineOccasionalEdge {
                                            edge_id: meta.edge_id,
                                            condition_id: cond.id.clone(),
                                            occasional_mpa: s_occ,
                                            checks,
                                            governing_ratio: ratio,
                                            passed: ratio <= 1.0,
                                        },
                                    );
                                }
                            }
                        }
                    }
                }
            }
            let mut edges: Vec<PipelineOccasionalEdge> = best.into_values().collect();
            edges.sort_by_key(|e| e.edge_id);
            let mut notes = vec![
                "Signed SUS (or OPE) and occasional section forces are combined at each element end, with the occasional load in both senses; the governing end and condition are taken after the code rule.".to_string(),
                "Wind and earthquake need not act together (B31.4 §402.3.3(a)); run them as separate cases.".to_string(),
                "Occasional loads are taken in both senses (wind and earthquake reverse; for a one-way thrust this is conservative).".to_string(),
                "Linear supports: rests and guides are bilateral in the occasional solve; rests that would lift off are reported and the case is then not verified.".to_string(),
            ];
            if matches!((pipeline.code, pipeline.restraint), (PipelineCode::B31_8 { .. }, AxialRestraint::Unrestrained)) {
                notes.push("B31.8-2003 §833.6 has no occasional allowance; the 0.75·S·T limit is applied with the occasional stress included.".into());
            }
            if matches!((pipeline.code, pipeline.restraint), (PipelineCode::B31_8 { .. }, AxialRestraint::Restrained)) {
                notes.push("Restrained B31.8: ST = E·α·(T1 − T2) is the closed form; SX is the sustained (plus occasional) FEA axial force; SB combines OPE and occasional moments.".into());
            }
            lifted.sort_unstable();
            let verified = lifted.is_empty();
            if !verified {
                warnings.push(format!(
                    "Rest(s) at node(s) {lifted:?} lift off under SUS ± OCC: the linear occasional solve holds them down, so this case is not verified."
                ));
            }
            let max_ratio = edges.iter().map(|e| e.governing_ratio).fold(0.0, f64::max);
            Ok(PipelineOccasionalResult {
                case_name: case.name.clone(),
                passed: verified && edges.iter().all(|e| e.passed),
                edges,
                max_ratio,
                lifted_rests: lifted,
                verified,
                notes,
                warnings,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn temperature_derating_follows_table_841_116a() {
        assert_eq!(temperature_derating_factor(20.0), 1.0);
        assert_eq!(temperature_derating_factor(121.0), 1.0);
        // 300 °F = 148.89 °C, 400 °F = 204.44 °C.
        assert!((temperature_derating_factor((300.0 - 32.0) * 5.0 / 9.0) - 0.967).abs() < 1e-12);
        assert!((temperature_derating_factor((400.0 - 32.0) * 5.0 / 9.0) - 0.900).abs() < 1e-12);
        // 325 °F interpolates between 0.967 and 0.933.
        assert!((temperature_derating_factor((325.0 - 32.0) * 5.0 / 9.0) - 0.950).abs() < 1e-12);
    }

    #[test]
    fn location_class_design_factors_follow_table_841_114a() {
        let f: Vec<f64> = [
            LocationClass::Class1Div1,
            LocationClass::Class1Div2,
            LocationClass::Class2,
            LocationClass::Class3,
            LocationClass::Class4,
        ]
        .iter()
        .map(|c| c.design_factor())
        .collect();
        assert_eq!(f, vec![0.80, 0.72, 0.60, 0.50, 0.40]);
    }

    #[test]
    fn options_parse_from_json() {
        let o: PipelineCheckOptions =
            serde_json::from_str(r#"{"code":"B31.8","locationClass":"class3","restraint":"restrained"}"#).unwrap();
        assert_eq!(o.code, PipelineCode::B31_8 { location_class: LocationClass::Class3 });
        assert_eq!(o.restraint, AxialRestraint::Restrained);
        assert_eq!(o.weld_joint_factor, 1.0);
        let o: PipelineCheckOptions = serde_json::from_str(r#"{"code":"B31.4"}"#).unwrap();
        assert_eq!(o.code, PipelineCode::B31_4);
        assert_eq!(o.restraint, AxialRestraint::Unrestrained);
    }
}
