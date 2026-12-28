//! ASME B31.4-2012 and B31.8-2014 checks for onshore steel pipeline pipe edges.
//!
//! B31.4 uses §403.2.1 for pressure wall and allowances, §§402.3 and 402.5–402.7
//! for stresses, and Table 403.3.1-1 and §403.3.2 for limits. B31.8 uses §§805.2.3
//! and 841.1.1 for nominal-wall pressure design and §§833.1–833.4, 833.6 and 833.8
//! for longitudinal, straight-pipe biaxial and flexibility checks.
//!
//! The beam model supplies signed section forces and B31J fitting factors in place
//! of the legacy correlations in B31.4 Table 402.1-1 and B31.8 Mandatory Appendix E.
//! Restrained checks use the closed-form pressure and thermal axial stress plus
//! external axial force and operating moments. Occasional loads use the same section
//! rules with signed force combinations as described in `check_pipeline_occasional`.

use std::collections::{BTreeSet, HashMap};

use dedaliano_engine::types::{AnalysisResults3D, ElementForces3D};
use piping_ir::{EdgeId, EdgeKind, MaterialSpec, NodeId, OperatingCondition, PipingNetwork};
use serde::{Deserialize, Serialize};

use crate::check::{ConditionSolution, SolvedCases};
use crate::compiler::{CompiledEdgeMeta, CompiledElementMeta, CompiledModel};
use crate::occasional::{lifted_rests, occasional_solutions, ContactOccasional, OccasionalLoadCase};
use crate::{ExpansionRange, StressOptions};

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

/// ASME B31.8 location class (Table 841.1.6-1 basic design factor).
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
    /// Basic design factor F, ASME B31.8-2014 Table 841.1.6-1.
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

/// Axial restraint condition of the line (B31.4 §401.2.1, B31.8 §833.1).
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AxialRestraint {
    /// Soil or rigid supports prevent axial displacement or flexure at bends.
    Restrained,
    /// Free to displace axially or flex at bends, including some buried sections.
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
    /// Optional lower design factor F (§403.2.1 or B31.8 Table 841.1.6-2).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub design_factor: Option<f64>,
    /// Longitudinal weld joint factor E from the purchase specification and manufacturing
    /// process (B31.4 Table 403.2.1-1, B31.8 Table 841.1.7-1).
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
            design_factor: None,
            weld_joint_factor: 1.0,
            smys_mpa: None,
            combined_k: 0.90,
        }
    }
}

const B31_8_MAX_C: f64 = (450.0 - 32.0) * 5.0 / 9.0;

/// Interpolate T within ASME B31.8-2014 Table 841.1.8-1. Values above its last row
/// use the endpoint for diagnostics. The pipeline verdict is unverified there.
pub fn temperature_derating_factor(temp_c: f64) -> f64 {
    const TABLE_F: [(f64, f64); 5] = [
        (250.0, 1.000),
        (300.0, 0.967),
        (350.0, 0.933),
        (400.0, 0.900),
        (450.0, 0.867),
    ];
    let temp_f = (temp_c * 9.0 / 5.0 + 32.0).min(450.0);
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
    /// Pressure-only wall before B31.4 allowances (§403.2.1), or minimum nominal B31.8 wall (§841.1.1), m.
    pub required_wall_m: f64,
    /// Design pressure in Pa gauge, with the specified corrosion allowance deducted for B31.4.
    pub design_pressure_pa: f64,
    /// B31.8 temperature derating factor T (1 for B31.4).
    pub temperature_factor: f64,
    /// FEA components on the nominal section, MPa: sustained
    /// axial + bending (no pressure), operating bending and torsional shear, expansion range.
    pub sustained_longitudinal_mpa: f64,
    pub operating_bending_mpa: f64,
    pub operating_torsion_mpa: f64,
    pub expansion_range_mpa: f64,
    /// States that govern the unrestrained flexibility check.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expansion_range: Option<ExpansionRange>,
    /// Fully restrained thermal stress E·α·(T2 − T1), MPa (compression when positive).
    pub thermal_stress_mpa: f64,
    pub checks: Vec<PipelineStressCheck>,
    pub governing_ratio: f64,
    /// Whether the applicable pipeline checks had the required inputs and were in scope.
    #[serde(default = "verified_by_default")]
    pub verified: bool,
    pub passed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PipelineCodeResult {
    pub code: String,
    pub edition: String,
    pub restraint: AxialRestraint,
    /// Applied design factor F, including any user-supplied reduction.
    pub design_factor: f64,
    pub edges: Vec<PipelineEdgeResult>,
    pub max_ratio: f64,
    #[serde(flatten)]
    pub geometry: PipelineGeometry,
    #[serde(default)]
    pub verified: bool,
    pub passed: bool,
    pub warnings: Vec<String>,
}

/// Geometry used by the beam checks. Neither a corner radius nor a junction
/// stress intensification factor enters the pressure-wall calculation.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct PipelineGeometry {
    #[serde(skip_serializing_if = "BTreeSet::is_empty")]
    pub ignored_bend_nodes: BTreeSet<NodeId>,
    #[serde(skip_serializing_if = "BTreeSet::is_empty")]
    pub unverified_sif_nodes: BTreeSet<NodeId>,
    /// Restrained B31.4 uses the unscaled moment in steady and occasional
    /// longitudinal bending. Its reported expansion range is not a limit check.
    pub sif_check_applies: bool,
}

impl PipelineGeometry {
    fn new(opts: &PipelineCheckOptions) -> Self {
        Self {
            sif_check_applies: !matches!(
                (opts.code, opts.restraint),
                (PipelineCode::B31_4, AxialRestraint::Restrained)
            ),
            ..Self::default()
        }
    }

    fn include(&mut self, compiled: &CompiledModel) {
        self.ignored_bend_nodes.extend(&compiled.ignored_bend_nodes);
        self.unverified_sif_nodes.extend(&compiled.unverified_sif_nodes);
    }

    fn holds(&self) -> bool {
        !self.ignored_bend_nodes.is_empty()
            || (self.sif_check_applies && !self.unverified_sif_nodes.is_empty())
    }

    fn affects(&self, edge: &piping_ir::PipingEdge) -> bool {
        // An omitted bend changes the global beam solution. An unverified
        // junction index affects only the local checks using that index.
        !self.ignored_bend_nodes.is_empty()
            || (self.sif_check_applies && [edge.from, edge.to].iter()
                .any(|id| self.unverified_sif_nodes.contains(id)))
    }
}

impl PipelineCodeResult {
    pub(crate) fn summarize(&mut self) {
        self.max_ratio = self.edges.iter().map(|e| e.governing_ratio).fold(0.0, f64::max);
        self.verified = !self.geometry.holds()
            && !self.edges.is_empty()
            && self.edges.iter().all(|e| e.verified);
        self.passed = self.verified && self.edges.iter().all(|e| e.passed);
    }
}

fn verified_by_default() -> bool {
    true
}

pub(crate) const EXPANSION_CHECK: &str = "Expansion stress range";

fn check(name: &str, clause: &str, stress: f64, allowable: f64) -> PipelineStressCheck {
    PipelineStressCheck {
        name: name.into(),
        clause: clause.into(),
        stress_mpa: stress,
        allowable_mpa: allowable,
        ratio: if allowable > 0.0 {
            stress.max(0.0) / allowable
        } else {
            f64::INFINITY
        },
    }
}

const NU: f64 = 0.3;
const B31_4_LONGITUDINAL: &str = "B31.4 §402.6, Table 403.3.1-1";
const B31_4_COMBINED: &str = "B31.4 §402.7, Table 403.3.1-1";
const B31_8_LONGITUDINAL: &str = "B31.8 §833.3(b): ≤ 0.90·S·T";
const B31_8_UNRESTRAINED: &str = "B31.8 §833.6(b): ≤ 0.75·S·T";

#[derive(Clone, Copy)]
struct BendingFactors {
    i_in: f64,
    i_out: f64,
    normal: Option<[f64; 2]>,
    fitting: bool,
}

impl BendingFactors {
    fn at_end(em: &CompiledElementMeta, end: usize) -> Self {
        let (i_in, i_out, normal) = if end == 0 {
            (em.i_in_start, em.i_out_start, em.in_plane_start)
        } else {
            (em.i_in_end, em.i_out_end, em.in_plane_end)
        };
        Self {
            i_in,
            i_out,
            normal,
            fitting: em.is_bend || normal.is_some() || i_in > 1.0 || i_out > 1.0,
        }
    }

    fn moment(self, m: [f64; 2], scale: f64) -> f64 {
        let i_in = (scale * self.i_in).max(1.0);
        let i_out = (scale * self.i_out).max(1.0);
        let [my, mz] = m;
        if let Some([ny, nz]) = self.normal {
            let norm = ny.hypot(nz);
            (i_in * (ny * my + nz * mz)).hypot(i_out * (-nz * my + ny * mz)) / norm
        } else {
            i_in.max(i_out) * my.hypot(mz)
        }
    }

    fn longitudinal_bending(
        self,
        f: EndForces,
        code: PipelineCode,
        restraint: AxialRestraint,
    ) -> f64 {
        match (code, restraint) {
            (PipelineCode::B31_4, AxialRestraint::Restrained) => f.m[0].hypot(f.m[1]),
            (PipelineCode::B31_8 { .. }, _) if self.fitting => self.moment(f.m, 0.75).hypot(f.t),
            _ => self.moment(f.m, 0.75),
        }
    }
}

struct PipeSection {
    area: f64,
    z: f64,
    hoop: f64,
    pressure_wall: f64,
}

impl PipeSection {
    fn new(
        meta: &CompiledEdgeMeta,
        code: PipelineCode,
    ) -> Result<Self, String> {
        let dims = meta.dims;
        let allowance = match code {
            PipelineCode::B31_4 => meta.corrosion_allowance_m,
            PipelineCode::B31_8 { .. } => 0.0,
        };
        let pressure_wall = dims.wall_m - allowance;
        if !(pressure_wall > 1e-6 && 2.0 * pressure_wall < dims.od_m) {
            return Err(format!(
                "Edge {}: corrosion allowance exceeds the usable wall",
                meta.edge_id
            ));
        }
        Ok(Self {
            area: dims.area_metal_m2,
            z: dims.section_modulus_m3,
            hoop: meta.pressure_pa * 1e-6 * dims.od_m / (2.0 * pressure_wall),
            pressure_wall,
        })
    }
}

fn temperature_limits(code: PipelineCode) -> (f64, f64, &'static str) {
    match code {
        PipelineCode::B31_4 => (-30.0, 120.0, "B31.4 §400.1.2(c)"),
        PipelineCode::B31_8 { .. } => (-29.0, B31_8_MAX_C, "B31.8 §801(b)(2), §812"),
    }
}

fn verify_pressure_scope(
    meta: &CompiledEdgeMeta,
    code: PipelineCode,
    section: &PipeSection,
    warnings: &mut Vec<String>,
) -> bool {
    let (min, max, clause) = temperature_limits(code);
    let mut complete = true;
    if !(min..=max).contains(&meta.temperature_c) {
        warnings.push(format!(
            "Edge {}: {:.1} °C is outside the checked temperature range of {min:.0} to {max:.0} °C ({clause}).",
            meta.edge_id, meta.temperature_c
        ));
        complete = false;
    }
    if meta.pressure_pa < 0.0 {
        warnings.push(format!(
            "Edge {}: negative gauge pressure requires a separate external pressure check.",
            meta.edge_id
        ));
        complete = false;
    }
    if code == PipelineCode::B31_4 && meta.dims.od_m / section.pressure_wall < 20.0 {
        warnings.push(format!(
            "Edge {}: D/t < 20 requires verification of the hoop equation (B31.4 §402.3).",
            meta.edge_id
        ));
        complete = false;
    }
    complete
}

fn thermal_stress(mat: &MaterialSpec, install_c: f64, operating_c: f64) -> f64 {
    mat.e_ambient() * mat.equivalent_alpha(install_c, operating_c) * (operating_c - install_c)
}

fn b31_8_combined(hoop: f64, sl: f64) -> f64 {
    (hoop - sl).abs().max(hoop.abs()).max(sl.abs())
}

fn expansion_stress(delta: EndForces, factors: BendingFactors, z: f64, modulus_ratio: f64) -> f64 {
    factors.moment(delta.m, 1.0).hypot(delta.t) * modulus_ratio / (1000.0 * z)
}

fn expansion_modulus_ratio(
    code: PipelineCode,
    mat: &MaterialSpec,
    install_c: f64,
    min_c: f64,
) -> f64 {
    let reference_c = match code {
        PipelineCode::B31_4 => install_c,    // §402.5.2
        PipelineCode::B31_8 { .. } => min_c, // §832.3(g)
    };
    mat.modulus_mpa(reference_c) / mat.e_ambient()
}

fn expansion_check(
    code: PipelineCode,
    mat: &MaterialSpec,
    smys: f64,
    temperatures: [f64; 2],
    sl: f64,
    se: f64,
    cycles: f64,
) -> Option<PipelineStressCheck> {
    let (clause, sc_plus_sh, cap) = match code {
        PipelineCode::B31_4 => ("B31.4 §§402.5.2, 403.3.2", 4.0 * smys / 3.0, 1.2),
        PipelineCode::B31_8 { .. } => {
            let [tc, th] = temperatures;
            let factors = temperature_derating_factor(tc) + temperature_derating_factor(th);
            (
                "B31.8 §833.8",
                0.33 * mat.tensile_strength_mpa()? * factors,
                1.0,
            )
        }
    };
    let f = (6.0 * cycles.max(1.0).powf(-0.2)).min(cap);
    Some(check(
        EXPANSION_CHECK,
        clause,
        se,
        (f * (1.25 * sc_plus_sh - sl)).max(0.0),
    ))
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn evaluate_pipeline_code(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    pipeline: &PipelineCheckOptions,
    compiled: &CompiledModel,
    elems_by_edge: &HashMap<EdgeId, Vec<&CompiledElementMeta>>,
    sus_ef: &HashMap<usize, &ElementForces3D>,
    ope_ef: &HashMap<usize, &ElementForces3D>,
    installed_ef: Option<&HashMap<usize, &ElementForces3D>>,
) -> Result<PipelineCodeResult, String> {
    let mut warnings = Vec::new();
    let mut geometry = PipelineGeometry::new(pipeline);
    geometry.include(compiled);
    // B31.4-2012 §401.3: "the most critical combination of sustained, occasional,
    // construction, and transient loads that can be expected to occur shall be considered".
    // When a support changes state, the sustained loads act with the operating support state
    // (held) and with the installed one: both are taken. B31.8-2014 §833 has no such clause
    // for onshore piping (the offshore Chapter VIII asks for "the most critical expected
    // combination"), so B31.8 keeps the held state.
    let sus_states: Vec<&HashMap<usize, &ElementForces3D>> = match (pipeline.code, installed_ef) {
        (PipelineCode::B31_4, Some(inst)) => vec![sus_ef, inst],
        _ => vec![sus_ef],
    };
    let (code, edition, basic_factor) = match pipeline.code {
        PipelineCode::B31_4 => ("ASME B31.4", "2012", 0.72),
        PipelineCode::B31_8 { location_class } => {
            ("ASME B31.8", "2014", location_class.design_factor())
        }
    };
    let design_factor = pipeline.design_factor.unwrap_or(basic_factor);
    if !(design_factor > 0.0 && design_factor <= basic_factor) {
        return Err(format!(
            "designFactor must be in (0, {basic_factor}], got {design_factor}"
        ));
    }
    let e_joint = pipeline.weld_joint_factor;
    if !(e_joint > 0.0 && e_joint <= 1.0) {
        return Err(format!("weldJointFactor must be in (0, 1], got {e_joint}"));
    }
    let k = pipeline.combined_k;
    if !(k > 0.0 && k <= 0.90) {
        return Err(format!(
            "combinedK must be in (0, 0.90] for long-duration loads, got {k}"
        ));
    }
    let mut edges = Vec::new();
    for meta in &compiled.edges {
        let Some(edge) = net.edge(meta.edge_id) else {
            continue;
        };
        if !matches!(edge.kind, EdgeKind::Pipe { .. }) {
            continue;
        }
        let mat = net
            .materials
            .get(&meta.material_key)
            .ok_or_else(|| format!("Missing material '{}'", meta.material_key))?;
        let smys = pipeline.smys_mpa.unwrap_or(mat.sy_mpa);
        if !smys.is_finite() || smys <= 0.0 {
            return Err(format!(
                "Edge {}: SMYS must be finite and positive",
                meta.edge_id
            ));
        }
        let section = PipeSection::new(meta, pipeline.code)?;
        let hoop = section.hoop;
        let thermal = thermal_stress(mat, net.install_temperature_c, meta.temperature_c);
        let restrained = pipeline.restraint == AxialRestraint::Restrained;
        let sp = (if restrained { NU } else { 0.5 }) * hoop;
        let temp_factor = match pipeline.code {
            PipelineCode::B31_4 => 1.0,
            PipelineCode::B31_8 { .. } => temperature_derating_factor(meta.temperature_c),
        };
        let s_hoop = design_factor * e_joint * temp_factor * smys;
        let p_mpa = meta.pressure_pa.max(0.0) * 1e-6;
        let od = meta.dims.od_m;
        let required_wall_m = p_mpa * od / (2.0 * s_hoop);
        let design_pressure_pa = 2.0 * s_hoop * section.pressure_wall / od * 1e6;
        let mut complete = verify_pressure_scope(meta, pipeline.code, &section, &mut warnings);
        let mut checks = vec![check(
            "Hoop stress",
            match pipeline.code {
                PipelineCode::B31_4 => "B31.4 §402.3, §403.2.1, Table 403.3.1-1",
                PipelineCode::B31_8 { .. } => "B31.8 §805.2.3, §841.1.1(a)",
            },
            hoop,
            s_hoop,
        )];

        let mut sus_long: Option<f64> = None;
        let mut long = 0.0_f64;
        let mut combined: Option<f64> = None;
        let mut expansion = 0.0_f64;
        let mut ope_bending = 0.0_f64;
        let mut ope_torsion = 0.0_f64;
        let low = net.install_temperature_c.min(meta.temperature_c);
        let high = net.install_temperature_c.max(meta.temperature_c);
        let modulus_ratio =
            expansion_modulus_ratio(pipeline.code, mat, net.install_temperature_c, low);
        for em in elems_by_edge
            .get(&meta.edge_id)
            .map(Vec::as_slice)
            .unwrap_or(&[])
        {
            let id = em.solver_element_id;
            let Some(fo) = ope_ef.get(&id) else {
                continue;
            };
            let ope = end_forces(fo);
            for fs in sus_states.iter().filter_map(|m| m.get(&id)) {
                let sus = end_forces(fs);
                for end in 0..2 {
                    let factors = BendingFactors::at_end(em, end);
                    let axial = sus[end].n / (1000.0 * section.area);
                    let sb_sus =
                        factors.longitudinal_bending(sus[end], pipeline.code, pipeline.restraint)
                            / (1000.0 * section.z);
                    let sb_ope =
                        factors.longitudinal_bending(ope[end], pipeline.code, pipeline.restraint)
                            / (1000.0 * section.z);
                    let tau = ope[end].t / (2000.0 * section.z);
                    sus_long = Some(sus_long.map_or(axial + sb_sus, |v| v.max(axial + sb_sus)));
                    ope_bending = ope_bending.max(sb_ope);
                    ope_torsion = ope_torsion.max(tau.abs());
                    expansion = expansion.max(expansion_stress(
                        ope[end].plus(sus[end], -1.0),
                        factors,
                        section.z,
                        modulus_ratio,
                    ));
                    if restrained {
                        for sl in [sp - thermal + axial + sb_ope, sp - thermal + axial - sb_ope] {
                            long = long.max(sl.abs());
                            let seq = match pipeline.code {
                                PipelineCode::B31_4 => (hoop - sl).hypot(2.0 * tau),
                                PipelineCode::B31_8 { .. } if !factors.fitting => {
                                    b31_8_combined(hoop, sl)
                                }
                                PipelineCode::B31_8 { .. } => continue,
                            };
                            combined = Some(combined.map_or(seq, |v| v.max(seq)));
                        }
                    }
                }
            }
        }

        if sus_long.is_none() {
            warnings.push(format!(
                "Edge {}: no section forces for the pipe stress checks.",
                meta.edge_id
            ));
            complete = false;
        }
        let s_sus = sus_long.unwrap_or(0.0);
        match (pipeline.code, pipeline.restraint) {
            (PipelineCode::B31_4, AxialRestraint::Restrained) => {
                if let Some(seq) = combined {
                    checks.push(check(
                        "Equivalent tensile stress (restrained)",
                        B31_4_COMBINED,
                        seq,
                        0.90 * smys,
                    ));
                }
                checks.push(check(
                    "Longitudinal stress |SL|",
                    B31_4_LONGITUDINAL,
                    long,
                    0.90 * smys,
                ));
                checks.push(check(
                    "Restrained thermal expansion stress",
                    "B31.4 §402.5.1, Table 403.3.1-1",
                    thermal.abs(),
                    0.90 * smys,
                ));
            }
            (PipelineCode::B31_8 { .. }, AxialRestraint::Restrained) => {
                checks.push(check(
                    "Longitudinal stress |SL|",
                    B31_8_LONGITUDINAL,
                    long,
                    0.90 * smys * temp_factor,
                ));
                if let Some(seq) = combined {
                    checks.push(check(
                        "Combined biaxial stress (Tresca)",
                        "B31.8 §833.4(a)(1), (b), (f)",
                        seq,
                        k * smys * temp_factor,
                    ));
                }
            }
            (code, AxialRestraint::Unrestrained) => {
                let sl = sp + s_sus;
                let (name, clause) = match code {
                    PipelineCode::B31_4 => ("Additive longitudinal stress", B31_4_LONGITUDINAL),
                    PipelineCode::B31_8 { .. } => ("Longitudinal stress", B31_8_UNRESTRAINED),
                };
                checks.push(check(name, clause, sl, 0.75 * smys * temp_factor));
                if let Some(range) = expansion_check(
                    code,
                    mat,
                    smys,
                    [low, high],
                    sl,
                    expansion,
                    cond.cycles as f64,
                ) {
                    checks.push(range);
                } else {
                    complete = false;
                    warnings.push(format!(
                        "Edge {}: material '{}' needs a specified minimum tensile strength for B31.8 §833.8.",
                        meta.edge_id, meta.material_key
                    ));
                }
            }
        }
        let governing_ratio = checks.iter().map(|c| c.ratio).fold(0.0, f64::max);
        let expansion_range =
            checks
                .iter()
                .any(|c| c.name == EXPANSION_CHECK)
                .then(|| ExpansionRange {
                    from_condition: None,
                    to_condition: cond.id.clone(),
                });
        complete &= !geometry.affects(edge);
        edges.push(PipelineEdgeResult {
            edge_id: meta.edge_id,
            smys_mpa: smys,
            hoop_stress_mpa: hoop,
            required_wall_m,
            design_pressure_pa,
            temperature_factor: temp_factor,
            sustained_longitudinal_mpa: s_sus,
            operating_bending_mpa: ope_bending,
            operating_torsion_mpa: ope_torsion,
            expansion_range_mpa: expansion,
            expansion_range,
            thermal_stress_mpa: thermal,
            checks,
            governing_ratio,
            verified: complete,
            passed: complete && governing_ratio <= 1.0,
        });
    }
    if edges.is_empty() {
        warnings.push("No pipe edges to check against the pipeline code; nothing passes.".into());
    }
    let mut result = PipelineCodeResult {
        code: code.into(),
        edition: edition.into(),
        restraint: pipeline.restraint,
        design_factor,
        geometry,
        passed: false,
        verified: false,
        edges,
        max_ratio: 0.0,
        warnings,
    };
    result.summarize();
    Ok(result)
}

struct RangeCase {
    sus: HashMap<usize, [EndForces; 2]>,
    ope: HashMap<usize, [EndForces; 2]>,
}

impl From<&SolvedCases> for RangeCase {
    fn from(case: &SolvedCases) -> Self {
        Self {
            sus: section_forces(&case.sus),
            ope: section_forces(&case.ope),
        }
    }
}

struct RangeCondition<'a> {
    solution: &'a ConditionSolution,
    cases: Vec<RangeCase>,
    members: HashMap<usize, &'a CompiledElementMeta>,
    edges: HashMap<EdgeId, &'a CompiledEdgeMeta>,
}

impl<'a> From<&'a ConditionSolution> for RangeCondition<'a> {
    fn from(solution: &'a ConditionSolution) -> Self {
        Self {
            solution,
            cases: solution.cases.iter().map(RangeCase::from).collect(),
            members: solution
                .compiled
                .elements
                .iter()
                .map(|em| (em.solver_element_id, em))
                .collect(),
            edges: solution
                .compiled
                .edges
                .iter()
                .map(|em| (em.edge_id, em))
                .collect(),
        }
    }
}

struct StressRange {
    from: Option<usize>,
    to: usize,
    stress: f64,
    cycles: f64,
}

/// Determine each range at the same element end, enveloping matched friction cases.
fn member_ranges(
    conditions: &[RangeCondition<'_>],
    id: usize,
    end: usize,
    z: f64,
    modulus_ratio: f64,
) -> Option<Vec<StressRange>> {
    let mut ranges = Vec::new();
    for (i, a) in conditions.iter().enumerate() {
        let a_factors = BendingFactors::at_end(a.members[&id], end);
        let a_cycles = a.solution.cond.cycles as f64;
        let mut install_stress = 0.0_f64;
        for case in &a.cases {
            let delta = case.ope.get(&id)?[end].plus(case.sus.get(&id)?[end], -1.0);
            install_stress =
                install_stress.max(expansion_stress(delta, a_factors, z, modulus_ratio));
        }
        ranges.push(StressRange {
            from: None,
            to: i,
            stress: install_stress,
            cycles: a_cycles,
        });
        for (j, b) in conditions.iter().enumerate().skip(i + 1) {
            let b_factors = BendingFactors::at_end(b.members[&id], end);
            let factors = BendingFactors {
                i_in: a_factors.i_in.max(b_factors.i_in),
                i_out: a_factors.i_out.max(b_factors.i_out),
                normal: a_factors.normal.or(b_factors.normal),
                fitting: a_factors.fitting || b_factors.fitting,
            };
            let mut stress = 0.0_f64;
            for k in 0..a.cases.len().max(b.cases.len()) {
                let fa = &a.cases[k.min(a.cases.len() - 1)].ope.get(&id)?[end];
                let fb = &b.cases[k.min(b.cases.len() - 1)].ope.get(&id)?[end];
                // Load redistribution when supports change state is part of this range.
                stress = stress.max(expansion_stress(
                    fb.plus(*fa, -1.0),
                    factors,
                    z,
                    modulus_ratio,
                ));
            }
            let cycles = a_cycles.max(b.solution.cond.cycles as f64);
            ranges.push(StressRange {
                from: Some(i),
                to: j,
                stress,
                cycles,
            });
        }
    }
    Some(ranges)
}

fn equivalent_cycles(code: PipelineCode, ranges: &[StressRange], se: f64) -> f64 {
    if se == 0.0 {
        return 0.0;
    }
    ranges
        .iter()
        .filter(|r| r.stress > 0.0)
        .map(|r| match code {
            // §403.3.2 leaves the spectrum reduction to the designer. Count every
            // modeled nonzero range as a full range for this screening check.
            PipelineCode::B31_4 => r.cycles,
            PipelineCode::B31_8 { .. } => (r.stress / se).powi(5) * r.cycles,
        })
        .sum()
}

/// Replace the per-condition expansion checks with the check of the operating
/// spectrum. Per-condition counts describe installed-to-operating ranges. With
/// no explicit transition history, each operating pair uses the larger count.
pub(crate) fn evaluate_pipeline_ranges(
    net: &PipingNetwork,
    opts: &PipelineCheckOptions,
    runs: &[(crate::StressResult, ConditionSolution)],
    result: &mut PipelineCodeResult,
) -> Result<(), String> {
    if opts.restraint == AxialRestraint::Restrained || result.edges.is_empty() {
        return Ok(());
    }
    let conditions: Vec<_> = runs
        .iter()
        .map(|(_, sol)| RangeCondition::from(sol))
        .collect();
    let first = &conditions[0];
    let same_members = conditions.iter().all(|c| {
        c.members.len() == first.members.len()
            && first.members.iter().all(|(id, em)| {
                c.members
                    .get(id)
                    .is_some_and(|other| other.edge_id == em.edge_id)
            })
    });
    if !same_members {
        result.warnings.push("The operating conditions compile to different pipe members. Pipeline ranges between them could not be verified.".into());
        for edge in &mut result.edges {
            edge.verified = false;
            edge.passed = false;
        }
        result.summarize();
        return Ok(());
    }
    result.warnings.push("Operating-pair range cycles use the larger endpoint count. Supply a separate fatigue spectrum when actual transition counts are required.".into());

    for edge in &mut result.edges {
        let Some(idx) = edge.checks.iter().position(|c| c.name == EXPANSION_CHECK) else {
            continue;
        };
        let meta = first.edges[&edge.edge_id];
        let mat = net
            .materials
            .get(&meta.material_key)
            .ok_or_else(|| format!("Missing material '{}'", meta.material_key))?;
        let mut temperatures = [net.install_temperature_c; 2];
        for c in &conditions {
            let t = c.edges[&edge.edge_id].temperature_c;
            temperatures = [temperatures[0].min(t), temperatures[1].max(t)];
        }
        let name = match opts.code {
            PipelineCode::B31_4 => "Additive longitudinal stress",
            PipelineCode::B31_8 { .. } => "Longitudinal stress",
        };
        // Use the greatest sustained longitudinal stress in the operating set, even
        // when a different pressure/temperature state governs the steady ratio.
        let sl = runs
            .iter()
            .filter_map(|(r, _)| {
                let e = r
                    .pipeline
                    .as_ref()?
                    .edges
                    .iter()
                    .find(|e| e.edge_id == edge.edge_id)?;
                e.checks
                    .iter()
                    .find(|c| c.name == name)
                    .map(|c| c.stress_mpa)
            })
            .fold(f64::NEG_INFINITY, f64::max);
        let ratio =
            expansion_modulus_ratio(opts.code, mat, net.install_temperature_c, temperatures[0]);
        let z = meta.dims.section_modulus_m3;
        let mut governing: Option<(PipelineStressCheck, ExpansionRange)> = None;
        let was_verified = edge.verified;
        for em in first
            .solution
            .compiled
            .elements
            .iter()
            .filter(|em| em.edge_id == edge.edge_id)
        {
            for end in 0..2 {
                let Some(ranges) = member_ranges(&conditions, em.solver_element_id, end, z, ratio)
                else {
                    edge.verified = false;
                    continue;
                };
                let Some(largest) = ranges.iter().max_by(|a, b| a.stress.total_cmp(&b.stress))
                else {
                    continue;
                };
                let cycles = equivalent_cycles(opts.code, &ranges, largest.stress);
                let Some(check) = expansion_check(
                    opts.code,
                    mat,
                    edge.smys_mpa,
                    temperatures,
                    sl,
                    largest.stress,
                    cycles,
                ) else {
                    edge.verified = false;
                    continue;
                };
                if governing
                    .as_ref()
                    .is_none_or(|(old, _)| check.ratio > old.ratio)
                {
                    governing = Some((
                        check,
                        ExpansionRange {
                            from_condition: largest
                                .from
                                .map(|i| conditions[i].solution.cond.id.clone()),
                            to_condition: conditions[largest.to].solution.cond.id.clone(),
                        },
                    ));
                }
            }
        }
        if let Some((check, states)) = governing {
            edge.expansion_range_mpa = check.stress_mpa;
            edge.expansion_range = Some(states);
            edge.checks[idx] = check;
        } else {
            edge.verified = false;
        }
        if was_verified && !edge.verified {
            result.warnings.push(format!(
                "Edge {}: section forces were incomplete for the pipeline expansion spectrum.",
                edge.edge_id
            ));
        }
        edge.governing_ratio = edge.checks.iter().map(|c| c.ratio).fold(0.0, f64::max);
        edge.passed = edge.verified && edge.governing_ratio <= 1.0;
    }
    result.summarize();
    Ok(())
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
    #[serde(flatten)]
    pub geometry: PipelineGeometry,
    pub verified: bool,
    pub passed: bool,
    pub notes: Vec<String>,
    pub warnings: Vec<String>,
    /// Nodal displacements per operating condition, the occasional load added to the
    /// sustained state (see [`crate::occasional::OccasionalDisplacementResult`]).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub condition_displacements: Vec<PipelineOccasionalDisplacements>,
}

/// Nodal displacements of a pipeline occasional case in one operating condition.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PipelineOccasionalDisplacements {
    pub condition_id: String,
    pub displacements: Vec<crate::occasional::OccasionalDisplacementResult>,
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
        EndForces {
            n: self.n + sign * o.n,
            t: self.t + sign * o.t,
            m: [self.m[0] + sign * o.m[0], self.m[1] + sign * o.m[1]],
        }
    }
}

fn end_forces(ef: &ElementForces3D) -> [EndForces; 2] {
    [
        EndForces {
            n: ef.n_start,
            t: ef.mx_start,
            m: [ef.my_start, ef.mz_start],
        },
        EndForces {
            n: ef.n_end,
            t: ef.mx_end,
            m: [ef.my_end, ef.mz_end],
        },
    ]
}

fn section_forces(result: &AnalysisResults3D) -> HashMap<usize, [EndForces; 2]> {
    result
        .element_forces
        .iter()
        .map(|ef| (ef.element_id, end_forces(ef)))
        .collect()
}

/// Checks occasional loads for each operating condition and both load directions.
/// The signed SUS or OPE forces are combined with the occasional forces at each
/// element end before the stress evaluation.
///
/// B31.4 §401.3 and Table 403.3.1-1 use the applicable longitudinal limits of
/// 0.90·SMYS (restrained) and 0.80·SMYS (unrestrained), plus §402.7 for restrained
/// lines. B31.8 uses §§833.3 and 833.4(c) for restrained pipe and retains the
/// §833.6(b) limit for unrestrained pipe as a screening criterion.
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
    cases
        .iter()
        .map(|case| {
            let mut best: HashMap<EdgeId, PipelineOccasionalEdge> = HashMap::new();
            let mut lifted: Vec<NodeId> = Vec::new();
            let mut warnings: Vec<String> = Vec::new();
            let mut complete = true;
            let mut geometry = PipelineGeometry::new(pipeline);
            let mut condition_displacements = Vec::with_capacity(conditions.len());
            for cond in &conditions {
                let sol = occasional_solutions(net, cond, case, opts)?;
                geometry.include(&sol.compiled);
                for w in &sol.warnings {
                    if !warnings.contains(w) {
                        warnings.push(w.clone());
                    }
                }
                let lifted_here = lifted_rests(net, &sol);
                // A rest that the occasional load lifts carries nothing, which the linear solve
                // does not show: solve base ± OCC with the one-way supports free to lift
                // (SUS and OPE, both senses), as the B31.3 occasional check does.
                let contact = if lifted_here.is_empty() {
                    None
                } else {
                    match ContactOccasional::prepare(net, cond, opts, &sol.compiled, &mut warnings)? {
                        Some(c) => c.responses(&sol.loads, &mut warnings)?,
                        None => None,
                    }
                };
                if contact.is_none() {
                    for id in lifted_here {
                        if !lifted.contains(&id) {
                            lifted.push(id);
                        }
                    }
                }
                let mut occ_list = vec![sol.occ.clone()];
                occ_list.extend(contact.iter().flatten().cloned());
                condition_displacements.push(PipelineOccasionalDisplacements {
                    condition_id: cond.id.clone(),
                    displacements: crate::occasional::occasional_displacements(
                        net,
                        &sol.compiled,
                        &sol.sus,
                        &occ_list,
                        false,
                    ),
                });
                // [SUS +, SUS −, OPE +, OPE −] differences from their bases.
                let contact: Option<Vec<HashMap<usize, [EndForces; 2]>>> =
                    contact.map(|list| list.iter().map(section_forces).collect());
                let (sus, ope, occ) = (section_forces(&sol.sus), section_forces(&sol.ope), section_forces(&sol.occ));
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
                    let section = PipeSection::new(meta, pipeline.code)?;
                    let hoop = section.hoop;
                    complete &= verify_pressure_scope(meta, pipeline.code, &section, &mut warnings);
                    let st = smys
                        * match pipeline.code {
                            PipelineCode::B31_4 => 1.0,
                            PipelineCode::B31_8 { .. } => temperature_derating_factor(meta.temperature_c),
                        };
                    let thermal = thermal_stress(mat, net.install_temperature_c, meta.temperature_c);
                    for em in sol.compiled.elements.iter().filter(|em| em.edge_id == meta.edge_id) {
                        let id_e = em.solver_element_id;
                        let (Some(fs), Some(fo), Some(fc)) = (sus.get(&id_e), ope.get(&id_e), occ.get(&id_e)) else {
                            continue;
                        };
                        for end in 0..2 {
                            let factors = BendingFactors::at_end(em, end);
                            let c = fc[end];
                            let bending = |forces| {
                                factors.longitudinal_bending(forces, pipeline.code, pipeline.restraint) / (1000.0 * section.z)
                            };
                            let occ_stress = |c: EndForces| c.n.abs() / (1000.0 * section.area) + bending(c);
                            // (SUS + OCC, OPE + OCC, the occasional part): the linear solve in
                            // both senses, then the contact solves when a rest lifts.
                            let mut combos: Vec<(EndForces, EndForces, f64)> = [1.0, -1.0]
                                .into_iter()
                                .map(|sign| (fs[end].plus(c, sign), fo[end].plus(c, sign), occ_stress(c)))
                                .collect();
                            if let Some(list) = &contact {
                                for k in 0..2 {
                                    let (Some(cs), Some(co)) = (list[k].get(&id_e), list[k + 2].get(&id_e)) else {
                                        continue;
                                    };
                                    combos.push((
                                        fs[end].plus(cs[end], 1.0),
                                        fo[end].plus(co[end], 1.0),
                                        occ_stress(cs[end]).max(occ_stress(co[end])),
                                    ));
                                }
                            }
                            for (sus_occ, ope_occ, s_occ) in combos {
                                let axial = sus_occ.n / (1000.0 * section.area);
                                let checks = match pipeline.restraint {
                                    AxialRestraint::Unrestrained => {
                                        let sl = 0.5 * hoop + axial + bending(sus_occ);
                                        let (clause, limit) = match pipeline.code {
                                            PipelineCode::B31_4 => ("B31.4 §402.6.2, Table 403.3.1-1: ≤ 0.80·SMYS", 0.80),
                                            PipelineCode::B31_8 { .. } => (B31_8_UNRESTRAINED, 0.75),
                                        };
                                        vec![check("Longitudinal stress with occasional loads", clause, sl, limit * st)]
                                    }
                                    AxialRestraint::Restrained => {
                                        let sb = bending(ope_occ);
                                        let base = NU * hoop - thermal + axial;
                                        let sls = [base + sb, base - sb];
                                        let sl_max = base.abs() + sb;
                                        match pipeline.code {
                                            PipelineCode::B31_4 => {
                                                let tau = ope_occ.t / (2000.0 * section.z);
                                                let seq = ((hoop - base).abs() + sb).hypot(2.0 * tau);
                                                vec![
                                                    check("Longitudinal stress with occasional loads", B31_4_LONGITUDINAL, sl_max, 0.90 * st),
                                                    check("Equivalent stress with occasional loads", B31_4_COMBINED, seq, 0.90 * st),
                                                ]
                                            }
                                            PipelineCode::B31_8 { .. } => {
                                                let mut checks = vec![check(
                                                    "Longitudinal stress |SL| with occasional loads", B31_8_LONGITUDINAL, sl_max, 0.90 * st,
                                                )];
                                                if !factors.fitting {
                                                    let seq = b31_8_combined(hoop, sls[0]).max(b31_8_combined(hoop, sls[1]));
                                                    checks.push(check(
                                                        "Combined biaxial stress with occasional loads",
                                                        "B31.8 §833.4(c): ≤ 1.0·S·T for occasional short-duration loads",
                                                        seq, st,
                                                    ));
                                                }
                                                checks
                                            }
                                        }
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
                "Occasional loads are taken in both senses (wind and earthquake reverse; for a one-way thrust this is conservative).".to_string(),
                "Where a one-way support lifts off under SUS ± OCC or OPE ± OCC, the case is also solved with the one-way supports free to lift (SUS and OPE, both senses) and the larger result governs; if those solves cannot be made, the lifted supports are reported and the case is not verified.".to_string(),
            ];
            match (pipeline.code, pipeline.restraint) {
                (PipelineCode::B31_4, _) => notes.push("Supply the credible operating and environmental load combinations required by B31.4 §401.3.".into()),
                (PipelineCode::B31_8 { .. }, AxialRestraint::Unrestrained) => notes.push("The B31.8 §833.6(b) 0.75·S·T limit is used to screen unrestrained pipe with occasional stress included.".into()),
                (PipelineCode::B31_8 { .. }, AxialRestraint::Restrained) => {}
            }
            lifted.sort_unstable();
            // A different condition may govern the ratio. Keep geometry holds
            // from every condition, without replacing the governing numbers.
            if geometry.holds() {
                for row in &mut edges {
                    if net.edge(row.edge_id).is_some_and(|e| geometry.affects(e)) {
                        row.passed = false;
                    }
                }
            }
            let verified = complete && lifted.is_empty() && !edges.is_empty() && !geometry.holds();
            if !lifted.is_empty() {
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
                geometry,
                verified,
                notes,
                warnings,
                condition_displacements,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn temperature_derating_follows_table_841_1_8_1() {
        assert_eq!(temperature_derating_factor(20.0), 1.0);
        assert_eq!(temperature_derating_factor(121.0), 1.0);
        // 300 °F = 148.89 °C, 400 °F = 204.44 °C.
        assert!((temperature_derating_factor((300.0 - 32.0) * 5.0 / 9.0) - 0.967).abs() < 1e-12);
        assert!((temperature_derating_factor((400.0 - 32.0) * 5.0 / 9.0) - 0.900).abs() < 1e-12);
        // 325 °F interpolates between 0.967 and 0.933.
        assert!((temperature_derating_factor((325.0 - 32.0) * 5.0 / 9.0) - 0.950).abs() < 1e-12);
    }

    #[test]
    fn location_class_design_factors_follow_table_841_1_6_1() {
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
        let o: PipelineCheckOptions = serde_json::from_str(
            r#"{"code":"B31.8","locationClass":"class3","restraint":"restrained"}"#,
        )
        .unwrap();
        assert_eq!(
            o.code,
            PipelineCode::B31_8 {
                location_class: LocationClass::Class3
            }
        );
        assert_eq!(o.restraint, AxialRestraint::Restrained);
        assert_eq!(o.weld_joint_factor, 1.0);
        let o: PipelineCheckOptions = serde_json::from_str(r#"{"code":"B31.4"}"#).unwrap();
        assert_eq!(o.code, PipelineCode::B31_4);
        assert_eq!(o.restraint, AxialRestraint::Unrestrained);
    }
}
