//! Equipment nozzle load screening, 3D shell-model nozzle flexibility springs,
//! and ASME VIII Div. 2 local shell stress assessment.
//!
//! Combines three capabilities ported from Stabileo:
//! 1. **Generic equipment nozzle allowables & NEMA SM 23** (`check_nozzle`, `nema_ratio`,
//!    `nozzle_loads`, `nozzle_axis`): decomposes global pipe loads along and across a nozzle axis
//!    and checks manufacturer allowables plus NEMA SM 23 (`3F + M <= 500 De`) across service cases.
//! 2. **3D shell FEA nozzle flexibility springs** (`nozzle_shell_model`, `unit_responses`,
//!    `nozzle_stiffness`, `global_nozzle_stiffness`): meshes a radial nozzle on a cylindrical
//!    vessel shell (or clamped flat plate when `vessel_od` is `f64::INFINITY`) using concentric
//!    MITC4 quad rings, DKT transition triangles, and rigid-link coupling in `dedaliano-engine`,
//!    recovering all 6 local spring stiffnesses and mapping them to global coordinates.
//! 3. **Local nozzle shell stress assessment** (`nozzle_local_stresses`, `nozzle_frame_load`,
//!    `nozzle_local_check`): superposes shell membrane and bending stress tensors from the six
//!    unit-load responses with the internal-pressure membrane stress of the unpierced shell (the
//!    superposition WRC 107 uses; WRC 107 itself is not verified against its text here) and
//!    evaluates ASME VIII-2 (2015) Part 5 elastic limits (`PL <= 1.5 S` for sustained cases,
//!    `PL + Pb + Q <= 3.0 S` for operating cases). This is an elastic stress classification on a
//!    shell FE model, not the WRC 107/537 or WRC 297 procedures.
//! 4. **Vessel nozzle check from a stress solve** (`check_vessel_nozzle`, `check_vessel_nozzles`):
//!    takes the support reaction at a nozzle node from `solve_stress`, per operating condition and
//!    per `SUS`/`OPE`/`EXP` case, and runs part 3 on it, optionally feeding the shell stiffness back
//!    into the stress model as a flexible support.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::f64::consts::PI;
use std::sync::{Mutex, OnceLock};

use dedaliano_engine::load_session::LoadSession3D;
use dedaliano_engine::types::{
    Constraint, Displacement3D, MassInput3D, RigidLinkConstraint, SolverInput3D, SolverLoad3D,
    SolverMaterial, SolverNodalLoad3D, SolverNode3D, SolverPlateElement, SolverQuadElement,
    SolverSupport3D,
};
use piping_ir::{NodeId, PipingNetwork, SupportKind, Vec3};
use serde::{Deserialize, Serialize};

pub use crate::api610::Load6;

const LB_PER_KN: f64 = 224.80894;
const FTLB_PER_KNM: f64 = 737.56215;
const MASTER: usize = 1;
const UNIT_CACHE_CAPACITY: usize = 16;

// ============================================================================
// Part 1: Generic Equipment Nozzle Allowables & NEMA SM 23
// ============================================================================

/// Kind of piping load case row in a support/nozzle load summary.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "UPPERCASE")]
pub enum SupportRowKind {
    Ope,
    Sus,
    Exp,
    Occ,
    Hyd,
    Max,
    Min,
}

impl SupportRowKind {
    /// Returns true for service cases that load equipment (`OPE`, `SUS`, `OCC`),
    /// excluding displacement ranges (`EXP`), hydrotest (`HYD`), and envelopes (`MAX`/`MIN`).
    pub const fn loads_equipment(self) -> bool {
        matches!(self, Self::Ope | Self::Sus | Self::Occ)
    }
}

/// One load case row at a support or equipment nozzle node.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SupportLoadRow {
    pub label: String,
    pub kind: SupportRowKind,
    /// Load applied by the pipe onto the support/nozzle in global kN and kN·m.
    pub load: Load6,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub case_id: Option<usize>,
}

/// User- or manufacturer-defined equipment nozzle allowable specification.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NozzleSpec {
    pub node_id: NodeId,
    pub name: String,
    /// Allowable axial force along the nozzle axis (kN); `None` if not checked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fa: Option<f64>,
    /// Allowable resultant shear force across the nozzle axis (kN); `None` if not checked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fs: Option<f64>,
    /// Allowable torsional moment about the nozzle axis (kN·m); `None` if not checked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mt: Option<f64>,
    /// Allowable resultant bending moment across the nozzle axis (kN·m); `None` if not checked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mb: Option<f64>,
    /// NEMA SM 23 effective nominal connection diameter `De` (in): checked by `3F + M <= 500 De`
    /// where `F` (lb) and `M` (ft·lb) are resultant force and moment.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nema_de: Option<f64>,
}

/// Applied piping loads decomposed relative to the nozzle axis (kN and kN·m).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NozzleLoads {
    /// Axial force magnitude along the nozzle axis (kN).
    pub fa: f64,
    /// Resultant shear force magnitude perpendicular to the nozzle axis (kN).
    pub fs: f64,
    /// Torsional moment magnitude about the nozzle axis (kN·m).
    pub mt: f64,
    /// Resultant bending moment magnitude perpendicular to the nozzle axis (kN·m).
    pub mb: f64,
}

/// Generic allowable check result for one service load case at a nozzle.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NozzleCaseCheck {
    pub label: String,
    pub loads: NozzleLoads,
    /// Governing utilization ratio across all specified allowables and NEMA SM 23; `None` if none set.
    pub ratio: Option<f64>,
    /// NEMA SM 23 single-nozzle ratio `(3F + M) / (500 De)` when `nema_de > 0`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nema: Option<f64>,
}

/// Complete manufacturer-allowable and NEMA SM 23 check result for one equipment nozzle.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NozzleCheck {
    pub spec: NozzleSpec,
    pub axis: Option<Vec3>,
    pub cases: Vec<NozzleCaseCheck>,
    /// Largest utilization ratio over all evaluated cases; `None` if no axis or no allowables.
    pub ratio: Option<f64>,
}

/// Determines the unit nozzle axis at `node_id` from the single pipe member connected to it.
///
/// Returns `None` if zero or more than one member meets `node_id`, if an endpoint coordinate is
/// missing, or if the member has zero length.
pub fn nozzle_axis(
    node_id: NodeId,
    members: &[(NodeId, NodeId)],
    nodes: &BTreeMap<NodeId, Vec3>,
) -> Option<Vec3> {
    let mut connected = members
        .iter()
        .copied()
        .filter(|&(ni, nj)| ni == node_id || nj == node_id);
    let (ni, nj) = connected.next()?;
    if connected.next().is_some() {
        return None;
    }
    let a = *nodes.get(&ni)?;
    let b = *nodes.get(&nj)?;
    let v = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    let len = norm3(v);
    if len > 0.0 && len.is_finite() {
        Some([v[0] / len, v[1] / len, v[2] / len])
    } else {
        None
    }
}

/// Splits a global 6-DOF nozzle load (kN and kN·m) into axial force, resultant shear,
/// torsion, and resultant bending relative to unit `axis`.
pub fn nozzle_loads(load: &Load6, axis: Vec3) -> NozzleLoads {
    let f = load.force_vec();
    let m = load.moment_vec();
    NozzleLoads {
        fa: along(f, axis),
        fs: across(f, axis),
        mt: along(m, axis),
        mb: across(m, axis),
    }
}

/// Computes the NEMA SM 23 single-nozzle screening ratio `(3F + M) / (500 De)`,
/// converting resultant force `F` from kN to lb and resultant moment `M` from kN·m to ft·lb.
pub fn nema_ratio(load: &Load6, de_in: f64) -> f64 {
    let f_lb = norm3(load.force_vec()) * LB_PER_KN;
    let m_ftlb = norm3(load.moment_vec()) * FTLB_PER_KNM;
    (3.0 * f_lb + m_ftlb) / (500.0 * de_in)
}

/// Checks an equipment nozzle against manufacturer allowables and optional NEMA SM 23 across
/// all service load cases (`OPE`, `SUS`, `OCC`).
pub fn check_nozzle(
    spec: &NozzleSpec,
    rows: &[SupportLoadRow],
    axis: Option<Vec3>,
) -> NozzleCheck {
    let cases = match axis {
        None => Vec::new(),
        Some(ax) => rows
            .iter()
            .filter(|r| r.kind.loads_equipment())
            .map(|r| {
                let loads = nozzle_loads(&r.load, ax);
                let mut ratios = Vec::with_capacity(5);
                if let Some(allow) = spec.fa.filter(|&v| v > 0.0) {
                    ratios.push(loads.fa / allow);
                }
                if let Some(allow) = spec.fs.filter(|&v| v > 0.0) {
                    ratios.push(loads.fs / allow);
                }
                if let Some(allow) = spec.mt.filter(|&v| v > 0.0) {
                    ratios.push(loads.mt / allow);
                }
                if let Some(allow) = spec.mb.filter(|&v| v > 0.0) {
                    ratios.push(loads.mb / allow);
                }
                let nema = spec
                    .nema_de
                    .filter(|&de| de > 0.0)
                    .map(|de| nema_ratio(&r.load, de));
                if let Some(n) = nema {
                    ratios.push(n);
                }
                let ratio = ratios.into_iter().reduce(f64::max);
                NozzleCaseCheck {
                    label: r.label.clone(),
                    loads,
                    ratio,
                    nema,
                }
            })
            .collect(),
    };

    let ratio = cases.iter().filter_map(|c| c.ratio).reduce(f64::max);
    NozzleCheck {
        spec: spec.clone(),
        axis,
        cases,
        ratio,
    }
}

// ============================================================================
// Part 2: 3D Shell FEM Nozzle Flexibility Springs & Frame Transforms
// ============================================================================

mod serde_f64_or_inf {
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(v: &f64, s: S) -> Result<S::Ok, S::Error> {
        if v.is_finite() {
            s.serialize_f64(*v)
        } else {
            s.serialize_none()
        }
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<f64, D::Error> {
        let opt = Option::<f64>::deserialize(d)?;
        Ok(opt.unwrap_or(f64::INFINITY))
    }
}

/// Geometry and elastic material properties of a radial nozzle on a cylindrical shell (m and MPa).
///
/// Set `vessel_od` to `f64::INFINITY` (or use `NozzleShell::flat_plate`) to model a rigid boss
/// on a clamped flat circular plate of radius `plate_radius`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NozzleShell {
    /// Vessel outside diameter (m); `f64::INFINITY` denotes a flat plate.
    #[serde(with = "serde_f64_or_inf")]
    pub vessel_od: f64,
    /// Vessel shell wall thickness (m).
    pub vessel_wall: f64,
    /// Nozzle outside diameter (m).
    pub nozzle_od: f64,
    /// Shell Young's modulus (MPa).
    pub e: f64,
    /// Poisson's ratio (defaults to `0.3` when `None`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nu: Option<f64>,
    /// Cylinder half-length retained each side of the nozzle along the vessel axis (m);
    /// ends are fixed. Defaults to three mean shell radii when `None`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub half_length: Option<f64>,
    /// Clamped outer radius (m) for flat plate models (`vessel_od = f64::INFINITY`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plate_radius: Option<f64>,
}

impl NozzleShell {
    /// Creates a radial nozzle on a cylindrical vessel shell (m and MPa).
    pub fn cylindrical(vessel_od: f64, vessel_wall: f64, nozzle_od: f64, e_mpa: f64) -> Self {
        Self {
            vessel_od,
            vessel_wall,
            nozzle_od,
            e: e_mpa,
            nu: None,
            half_length: None,
            plate_radius: None,
        }
    }

    /// Creates a rigid boss of diameter `nozzle_od` on a clamped flat plate of radius `plate_radius`.
    pub fn flat_plate(
        plate_radius: f64,
        wall: f64,
        nozzle_od: f64,
        e_mpa: f64,
        nu: f64,
    ) -> Self {
        Self {
            vessel_od: f64::INFINITY,
            vessel_wall: wall,
            nozzle_od,
            e: e_mpa,
            nu: Some(nu),
            half_length: None,
            plate_radius: Some(plate_radius),
        }
    }
}

/// Mesh controls for the 3D shell model around the nozzle.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NozzleMesh {
    /// Number of circumferential divisions around the nozzle footprint (floored at 64).
    pub spokes: usize,
    /// Maximum outer grid element size (m); computed automatically when `None`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub h_max: Option<f64>,
}

impl Default for NozzleMesh {
    fn default() -> Self {
        Self {
            spokes: 64,
            h_max: None,
        }
    }
}

/// The six local nozzle degrees of freedom in the nozzle's frame (`n`, `l`, `c`).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[serde(rename_all = "camelCase")]
pub enum NozzleDof {
    Radial,
    LongitudinalShear,
    CircumferentialShear,
    Torsion,
    LongitudinalMoment,
    CircumferentialMoment,
}

impl NozzleDof {
    /// All six local nozzle degrees of freedom in canonical order.
    pub const ALL: [NozzleDof; 6] = [
        Self::Radial,
        Self::LongitudinalShear,
        Self::CircumferentialShear,
        Self::Torsion,
        Self::LongitudinalMoment,
        Self::CircumferentialMoment,
    ];

    fn unit_load(self, node_id: usize) -> SolverLoad3D {
        let (fx, fy, fz, mx, my, mz) = match self {
            Self::Radial => (1.0, 0.0, 0.0, 0.0, 0.0, 0.0),
            Self::CircumferentialShear => (0.0, 1.0, 0.0, 0.0, 0.0, 0.0),
            Self::LongitudinalShear => (0.0, 0.0, 1.0, 0.0, 0.0, 0.0),
            Self::Torsion => (0.0, 0.0, 0.0, 1.0, 0.0, 0.0),
            Self::LongitudinalMoment => (0.0, 0.0, 0.0, 0.0, 1.0, 0.0),
            Self::CircumferentialMoment => (0.0, 0.0, 0.0, 0.0, 0.0, 1.0),
        };
        SolverLoad3D::Nodal(SolverNodalLoad3D {
            node_id,
            fx,
            fy,
            fz,
            mx,
            my,
            mz,
            bw: None,
        })
    }

    fn displacement_component(self, d: &Displacement3D) -> f64 {
        match self {
            Self::Radial => d.ux,
            Self::CircumferentialShear => d.uy,
            Self::LongitudinalShear => d.uz,
            Self::Torsion => d.rx,
            Self::LongitudinalMoment => d.ry,
            Self::CircumferentialMoment => d.rz,
        }
    }
}

/// Nozzle shell flexibility spring constants in the nozzle's local frame (kN/m and kN·m/rad).
///
/// Frame axes: `n` outward along the nozzle, `l` along the vessel axis, `c = l × n` around it.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NozzleStiffness {
    pub radial: f64,
    pub longitudinal_shear: f64,
    pub circumferential_shear: f64,
    pub torsion: f64,
    pub longitudinal_moment: f64,
    pub circumferential_moment: f64,
}

impl NozzleStiffness {
    /// Returns the stiffness value for a specific local `NozzleDof`.
    pub const fn get(&self, dof: NozzleDof) -> f64 {
        match dof {
            NozzleDof::Radial => self.radial,
            NozzleDof::LongitudinalShear => self.longitudinal_shear,
            NozzleDof::CircumferentialShear => self.circumferential_shear,
            NozzleDof::Torsion => self.torsion,
            NozzleDof::LongitudinalMoment => self.longitudinal_moment,
            NozzleDof::CircumferentialMoment => self.circumferential_moment,
        }
    }
}

/// Orthonormal local frame of a radial nozzle on a cylindrical vessel in global coordinates.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NozzleFrame {
    /// Unit vector outward along the nozzle axis.
    pub n: Vec3,
    /// Unit vector along the vessel longitudinal axis.
    pub l: Vec3,
    /// Unit circumferential tangent vector (`c = l × n`).
    pub c: Vec3,
}

impl NozzleFrame {
    /// Builds a right-handed `NozzleFrame` from outward nozzle direction `n` and vessel axis `l`,
    /// normalizing both and computing `c = l × n`. Returns an error if `n` and `l` are not
    /// perpendicular or have zero length.
    pub fn from_radial_and_vessel_axis(n: Vec3, l: Vec3) -> Result<Self, String> {
        let ln = norm3(n);
        let ll = norm3(l);
        if !(ln > 0.0 && ll > 0.0 && ln.is_finite() && ll.is_finite()) {
            return Err("nozzle and vessel axes must be non-zero finite vectors".into());
        }
        let nu = [n[0] / ln, n[1] / ln, n[2] / ln];
        let lu = [l[0] / ll, l[1] / ll, l[2] / ll];
        if dot(nu, lu).abs() > 1e-6 {
            return Err("nozzle axis is not radial (perpendicular to vessel axis)".into());
        }
        let c = cross(lu, nu);
        Ok(Self { n: nu, l: lu, c })
    }
}

/// 6-DOF nozzle flexibility spring stiffness in global coordinates (kN/m and kN·m/rad).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GlobalNozzleStiffness {
    pub tx: f64,
    pub ty: f64,
    pub tz: f64,
    pub rx: f64,
    pub ry: f64,
    pub rz: f64,
}

impl GlobalNozzleStiffness {
    /// Converts this global 6-DOF nozzle stiffness into a `piping_ir::SupportKind::Flexible`.
    pub const fn to_support_kind(&self) -> SupportKind {
        SupportKind::Flexible {
            k_trans_kn_m: [self.tx, self.ty, self.tz],
            k_rot_knm_rad: [self.rx, self.ry, self.rz],
        }
    }
}

/// Transforms local nozzle stiffnesses (`n`, `l`, `c`) into global 6-DOF diagonal stiffnesses.
///
/// Uses `K_global_ii = sum_a (e_a[i]^2 * k_a)`, where:
/// - Translational axes map `(n, l, c) -> (radial, longitudinal_shear, circumferential_shear)`.
/// - Rotational axes map `(n, l, c) -> (torsion, circumferential_moment, longitudinal_moment)`
///   (a moment about `l` bends the nozzle circumferentially; about `c` bends it longitudinally).
///
/// For axis-aligned frames this reduces identically to an exact permutation of components.
pub fn global_nozzle_stiffness(
    k: &NozzleStiffness,
    frame: &NozzleFrame,
) -> GlobalNozzleStiffness {
    let trans = |g: usize| {
        frame.n[g].powi(2) * k.radial
            + frame.l[g].powi(2) * k.longitudinal_shear
            + frame.c[g].powi(2) * k.circumferential_shear
    };
    let rot = |g: usize| {
        frame.n[g].powi(2) * k.torsion
            + frame.l[g].powi(2) * k.circumferential_moment
            + frame.c[g].powi(2) * k.longitudinal_moment
    };
    GlobalNozzleStiffness {
        tx: trans(0),
        ty: trans(1),
        tz: trans(2),
        rx: rot(0),
        ry: rot(1),
        rz: rot(2),
    }
}

/// Plane stress tensor `[sigma_s, sigma_z, tau_sz]` in the developed shell axes (MPa).
pub type Tensor = [f64; 3];

/// Membrane and outer-surface bending stress tensors at one shell node for a unit load (MPa).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NodalMembraneBending {
    pub membrane: Tensor,
    pub bending: Tensor,
}

/// Shell response to a unit load at the nozzle master node: compliance along that DOF
/// (`m/kN` or `rad/(kN·m)`) and averaged nodal membrane/bending stress tensors around the nozzle.
#[derive(Debug, Clone)]
pub struct UnitResponse {
    pub flexibility: f64,
    pub at: BTreeMap<usize, NodalMembraneBending>,
}

/// Generated 3D shell finite element model of a radial nozzle on a cylindrical vessel or flat plate.
#[derive(Debug, Clone)]
pub struct NozzleShellModel {
    pub input: SolverInput3D,
    /// Master node ID at the nozzle centre, rigidly linked to the nozzle-shell intersection ring.
    pub master: usize,
    /// Total shell element count (`quads + plates`).
    pub size: usize,
    /// Node IDs belonging to the polar quad rings around the nozzle where local stresses are recovered.
    pub zone: BTreeSet<usize>,
    /// Developed flat coordinates `[s, z]` (circumferential arc length, longitudinal position) per node.
    pub sz: HashMap<usize, [f64; 2]>,
}

/// Builds the 3-zone 3D shell mesh around a nozzle:
/// 1. Concentric polar rings of nearly square MITC4 quads around the nozzle circle out to `~2a`,
/// 2. A ring of DKT transition triangles bridging the outer polar ring to a square grid cutout,
/// 3. A graded rectangular MITC4 quad grid covering the full vessel cylinder (closing the opposite
///    seam) or flat clamped plate.
pub fn nozzle_shell_model(g: &NozzleShell, mesh: &NozzleMesh) -> Result<NozzleShellModel, String> {
    if !(g.vessel_wall > 0.0 && g.vessel_wall.is_finite()) {
        return Err("vessel wall thickness must be positive and finite".into());
    }
    if !(g.nozzle_od > 0.0 && g.nozzle_od.is_finite()) {
        return Err("nozzle OD must be positive and finite".into());
    }
    if !(g.e > 0.0 && g.e.is_finite()) {
        return Err("shell Young's modulus must be positive and finite".into());
    }
    let nu = g.nu.unwrap_or(0.3);
    if !(nu > -1.0 && nu < 0.5 && nu.is_finite()) {
        return Err("shell Poisson's ratio must be in (-1, 0.5)".into());
    }

    let flat = !g.vessel_od.is_finite();
    let rm = if flat {
        f64::INFINITY
    } else {
        (g.vessel_od - g.vessel_wall) / 2.0
    };
    let a = g.nozzle_od / 2.0;
    let half = if flat {
        let r = g
            .plate_radius
            .ok_or_else(|| "a flat plate needs a plateRadius beyond the nozzle".to_string())?;
        if !(r > a && r.is_finite()) {
            return Err("a flat plate needs a plateRadius beyond the nozzle".into());
        }
        r
    } else {
        g.half_length.unwrap_or(3.0 * rm)
    };
    if !flat && (!(rm > 0.0) || a >= rm || half <= a || !half.is_finite()) {
        return Err("the nozzle does not fit the shell".into());
    }

    let spokes = mesh.spokes.max(64);
    let grow = 1.09_f64.min(1.0 + (2.0 * PI) / (spokes as f64));
    let rings = (2.0_f64.ln() / grow.ln()).ceil() as usize;
    let rho = a * grow.powi(rings as i32);
    let h0 = (1.2 * 2.0 * PI * rho) / (spokes as f64);
    let m = ((1.25 * rho) / h0).ceil() as usize;
    let default_h_max = (if flat { half } else { half.min(PI * rm) }) / 8.0;
    let h_max = h0.max(mesh.h_max.unwrap_or(default_h_max));

    let s_limit = if flat { half } else { PI * rm };
    let ss = axis_coords(s_limit, (m as f64 + 0.5) * h0, h0, 1.2, h_max);
    let zs = axis_coords(half, (m as f64 + 0.5) * h0, h0, 1.2, h_max);
    let ci = (ss.len() - 1) / 2;
    let cj = (zs.len() - 1) / 2;
    if ci < m + 1 || cj < m + 1 {
        return Err("the nozzle does not fit the shell".into());
    }

    let mut nodes: HashMap<String, SolverNode3D> = HashMap::new();
    let mut sz: HashMap<usize, [f64; 2]> = HashMap::new();
    let mut by_key: HashMap<(i64, i64, i64), usize> = HashMap::new();
    let mut fixed: BTreeSet<usize> = BTreeSet::new();
    let mut zone: BTreeSet<usize> = BTreeSet::new();

    let master_pos = place(0.0, 0.0, rm);
    nodes.insert(
        MASTER.to_string(),
        SolverNode3D {
            id: MASTER,
            x: master_pos[0],
            y: master_pos[1],
            z: master_pos[2],
        },
    );
    let mut next_id = MASTER;

    let mut get_node = |s: f64, z: f64| -> usize {
        let p = place(s, z, rm);
        let key = (
            (p[0] * 1e9).round() as i64,
            (p[1] * 1e9).round() as i64,
            (p[2] * 1e9).round() as i64,
        );
        if let Some(&id) = by_key.get(&key) {
            return id;
        }
        next_id += 1;
        let id = next_id;
        by_key.insert(key, id);
        nodes.insert(
            id.to_string(),
            SolverNode3D {
                id,
                x: p[0],
                y: p[1],
                z: p[2],
            },
        );
        sz.insert(id, [s, z]);
        let is_fixed = if flat {
            s.hypot(z) >= half - 1e-9
        } else {
            (z.abs() - half).abs() < 1e-9
        };
        if is_fixed {
            fixed.insert(id);
        }
        id
    };

    let mut grid = vec![vec![0_usize; zs.len()]; ss.len()];
    for (i, &s) in ss.iter().enumerate() {
        for (j, &z) in zs.iter().enumerate() {
            if i.abs_diff(ci) < m && j.abs_diff(cj) < m {
                grid[i][j] = 0;
            } else {
                grid[i][j] = get_node(s, z);
            }
        }
    }

    let mut polar = Vec::with_capacity(rings + 1);
    for k in 0..=rings {
        let r = a * grow.powi(k as i32);
        let mut ring = Vec::with_capacity(spokes);
        for j in 0..spokes {
            let t = (2.0 * PI * j as f64) / (spokes as f64);
            let id = get_node(r * t.cos(), r * t.sin());
            zone.insert(id);
            ring.push(id);
        }
        polar.push(ring);
    }
    drop(get_node);

    let mut quads: HashMap<String, SolverQuadElement> = HashMap::new();
    let mut add_quad = |q: [usize; 4]| {
        if q.iter().all(|n| fixed.contains(n)) {
            return;
        }
        let id = quads.len() + 1;
        quads.insert(
            id.to_string(),
            SolverQuadElement {
                id,
                nodes: q,
                material_id: 1,
                thickness: g.vessel_wall,
            },
        );
    };

    for i in 0..(ss.len() - 1) {
        for j in 0..(zs.len() - 1) {
            let di = (i as f64 + 0.5 - ci as f64).abs();
            let dj = (j as f64 + 0.5 - cj as f64).abs();
            if di < m as f64 && dj < m as f64 {
                continue;
            }
            add_quad([grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]]);
        }
    }

    for k in 0..rings {
        for j in 0..spokes {
            let n = (j + 1) % spokes;
            add_quad([polar[k][j], polar[k + 1][j], polar[k + 1][n], polar[k][n]]);
        }
    }

    // Build CCW boundary of the square cutout in the outer grid and zip with outer polar ring.
    let ci_i = ci as isize;
    let cj_i = cj as isize;
    let m_i = m as isize;
    let mut square: Vec<(usize, usize)> = Vec::with_capacity(8 * m);
    for k in 0..m_i {
        square.push(((ci_i + m_i) as usize, (cj_i + k) as usize));
    }
    for k in (-m_i + 1..=m_i).rev() {
        square.push(((ci_i + k) as usize, (cj_i + m_i) as usize));
    }
    for k in (-m_i + 1..=m_i).rev() {
        square.push(((ci_i - m_i) as usize, (cj_i + k) as usize));
    }
    for k in -m_i..m_i {
        square.push(((ci_i + k) as usize, (cj_i - m_i) as usize));
    }
    for k in -m_i..0 {
        square.push(((ci_i + m_i) as usize, (cj_i + k) as usize));
    }

    let outer: Vec<(usize, f64)> = square
        .into_iter()
        .map(|(i, j)| (grid[i][j], shell_angle(ss[i], zs[j])))
        .collect();
    let inner: Vec<(usize, f64)> = polar[rings]
        .iter()
        .enumerate()
        .map(|(j, &id)| (id, (2.0 * PI * j as f64) / (spokes as f64)))
        .collect();

    let mut plates: HashMap<String, SolverPlateElement> = HashMap::new();
    let mut add_plate = |tri: [usize; 3]| {
        let id = plates.len() + 1;
        plates.insert(
            id.to_string(),
            SolverPlateElement {
                id,
                nodes: tri,
                material_id: 1,
                thickness: g.vessel_wall,
            },
        );
    };

    let mut i = 0_usize;
    let mut o = 0_usize;
    while i < inner.len() || o < outer.len() {
        let ni = if i + 1 < inner.len() {
            inner[i + 1].1
        } else {
            2.0 * PI
        };
        let no = if o + 1 < outer.len() {
            outer[o + 1].1
        } else {
            2.0 * PI
        };
        let a0 = inner[i % inner.len()].0;
        let b0 = outer[o % outer.len()].0;
        if (ni <= no && i < inner.len()) || o >= outer.len() {
            let next_in = inner[(i + 1) % inner.len()].0;
            add_plate([a0, b0, next_in]);
            i += 1;
        } else {
            let next_out = outer[(o + 1) % outer.len()].0;
            add_plate([a0, b0, next_out]);
            o += 1;
        }
    }

    let mut supports: HashMap<String, SolverSupport3D> = HashMap::with_capacity(fixed.len());
    for &id in &fixed {
        supports.insert(id.to_string(), fixed_support(id));
    }

    let constraints: Vec<Constraint> = polar[0]
        .iter()
        .map(|&slave_node| {
            Constraint::RigidLink(RigidLinkConstraint {
                master_node: MASTER,
                slave_node,
                dofs: vec![0, 1, 2, 3, 4, 5],
            })
        })
        .collect();

    let mut materials: HashMap<String, SolverMaterial> = HashMap::with_capacity(1);
    materials.insert("1".into(), SolverMaterial { id: 1, e: g.e, nu });

    let size = quads.len() + plates.len();
    let input = SolverInput3D {
        nodes,
        materials,
        sections: HashMap::new(),
        elements: HashMap::new(),
        supports,
        loads: Vec::new(),
        constraints,
        left_hand: None,
        plates,
        quads,
        quad9s: HashMap::new(),
        solid_shells: HashMap::new(),
        curved_shells: HashMap::new(),
        curved_beams: Vec::new(),
        connectors: HashMap::new(),
        solver_options: None,
        masses: MassInput3D::default(),
    };

    Ok(NozzleShellModel {
        input,
        master: MASTER,
        size,
        zone,
        sz,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct UnitCacheKey {
    vessel_od: u64,
    vessel_wall: u64,
    nozzle_od: u64,
    e: u64,
    nu: u64,
    half_length: Option<u64>,
    plate_radius: Option<u64>,
    spokes: usize,
    h_max: Option<u64>,
}

impl UnitCacheKey {
    fn new(g: &NozzleShell, mesh: &NozzleMesh) -> Self {
        let bits = |v: f64| if v == 0.0 { 0.0_f64.to_bits() } else { v.to_bits() };
        Self {
            vessel_od: bits(g.vessel_od),
            vessel_wall: bits(g.vessel_wall),
            nozzle_od: bits(g.nozzle_od),
            e: bits(g.e),
            nu: bits(g.nu.unwrap_or(0.3)),
            half_length: g.half_length.map(bits),
            plate_radius: g.plate_radius.map(bits),
            spokes: mesh.spokes.max(64),
            h_max: mesh.h_max.map(bits),
        }
    }
}

type CacheEntry = (UnitCacheKey, BTreeMap<NozzleDof, UnitResponse>);

fn unit_cache() -> &'static Mutex<Vec<CacheEntry>> {
    static CACHE: OnceLock<Mutex<Vec<CacheEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(Vec::new()))
}

/// Computes (and caches) the shell's response to each requested unit load at the nozzle master node.
///
/// Each node's membrane and bending stress tensors in `zone` are rotated from each quad's local
/// axes into the developed shell axes `(s, z)` and averaged over all quads sharing the node.
pub fn unit_responses(
    g: &NozzleShell,
    mesh: &NozzleMesh,
    dofs: &[NozzleDof],
) -> Result<BTreeMap<NozzleDof, UnitResponse>, String> {
    let key = UnitCacheKey::new(g, mesh);

    let (mut known, missing): (BTreeMap<NozzleDof, UnitResponse>, Vec<NozzleDof>) = {
        let mut cache = unit_cache()
            .lock()
            .map_err(|_| "nozzle unit response cache lock poisoned".to_string())?;
        let existing = if let Some(pos) = cache.iter().position(|(k, _)| *k == key) {
            let entry = cache.remove(pos);
            let map = entry.1.clone();
            cache.push(entry);
            map
        } else {
            BTreeMap::new()
        };
        let mut miss = Vec::new();
        for &dof in dofs {
            if !existing.contains_key(&dof) && !miss.contains(&dof) {
                miss.push(dof);
            }
        }
        (existing, miss)
    };

    if missing.is_empty() {
        return Ok(known);
    }

    let model = nozzle_shell_model(g, mesh)?;
    let mut frame: HashMap<[usize; 4], (f64, f64)> = HashMap::with_capacity(model.input.quads.len());
    for q in model.input.quads.values() {
        if let (Some(&p), Some(&r)) = (model.sz.get(&q.nodes[0]), model.sz.get(&q.nodes[1])) {
            let ds = r[0] - p[0];
            let dz = r[1] - p[1];
            let l = ds.hypot(dz);
            if l > 0.0 {
                frame.insert(sorted4(q.nodes), (ds / l, dz / l));
            }
        }
    }

    let t = g.vessel_wall;
    let b_scale = 6.0 / (t * t);
    let session = LoadSession3D::from_input(model.input)?;

    let mut newly_solved: Vec<(NozzleDof, UnitResponse)> = Vec::with_capacity(missing.len());
    for dof in missing {
        let load = dof.unit_load(model.master);
        let res = session.solve_loads(&[load])?;

        let master_disp = res
            .displacements
            .iter()
            .find(|d| d.node_id == model.master)
            .ok_or_else(|| "master node displacement missing from shell solve".to_string())?;
        let flexibility = dof.displacement_component(master_disp).abs();

        let mut accum: HashMap<usize, (usize, Tensor, Tensor)> = HashMap::new();
        for chunk in res.quad_nodal_stresses.chunks_exact(4) {
            if !chunk.iter().any(|x| model.zone.contains(&x.node_index)) {
                continue;
            }
            let own_key = sorted4([
                chunk[0].node_index,
                chunk[1].node_index,
                chunk[2].node_index,
                chunk[3].node_index,
            ]);
            let Some(&(c, s)) = frame.get(&own_key) else {
                continue;
            };
            for x in chunk {
                if !model.zone.contains(&x.node_index) {
                    continue;
                }
                let m = rotated([x.sigma_xx, x.sigma_yy, x.tau_xy], c, s);
                let b = rotated([x.mx * b_scale, x.my * b_scale, x.mxy * b_scale], c, s);
                let entry = accum.entry(x.node_index).or_insert((0, [0.0; 3], [0.0; 3]));
                entry.0 += 1;
                for i in 0..3 {
                    entry.1[i] += m[i] / 1000.0;
                    entry.2[i] += b[i] / 1000.0;
                }
            }
        }

        let at: BTreeMap<usize, NodalMembraneBending> = accum
            .into_iter()
            .map(|(id, (n, mem, ben))| {
                let nf = n as f64;
                (
                    id,
                    NodalMembraneBending {
                        membrane: [mem[0] / nf, mem[1] / nf, mem[2] / nf],
                        bending: [ben[0] / nf, ben[1] / nf, ben[2] / nf],
                    },
                )
            })
            .collect();

        newly_solved.push((dof, UnitResponse { flexibility, at }));
    }

    for (dof, resp) in &newly_solved {
        known.insert(*dof, resp.clone());
    }

    {
        let mut cache = unit_cache()
            .lock()
            .map_err(|_| "nozzle unit response cache lock poisoned".to_string())?;
        if let Some(pos) = cache.iter().position(|(k, _)| *k == key) {
            let mut entry = cache.remove(pos);
            for (dof, resp) in newly_solved {
                entry.1.insert(dof, resp);
            }
            cache.push(entry);
        } else {
            let mut map = BTreeMap::new();
            for (dof, resp) in newly_solved {
                map.insert(dof, resp);
            }
            cache.push((key, map));
            if cache.len() > UNIT_CACHE_CAPACITY {
                cache.remove(0);
            }
        }
    }

    Ok(known)
}

/// Solves a selected subset of nozzle stiffnesses (kN/m and kN·m/rad) by applying unit loads
/// at the nozzle master node with all other DOFs free.
pub fn nozzle_stiffness_selected(
    g: &NozzleShell,
    mesh: Option<&NozzleMesh>,
    only: &[NozzleDof],
) -> Result<BTreeMap<NozzleDof, f64>, String> {
    let default_mesh = NozzleMesh::default();
    let mesh = mesh.unwrap_or(&default_mesh);
    let responses = unit_responses(g, mesh, only)?;
    let mut out = BTreeMap::new();
    for &dof in only {
        let resp = responses
            .get(&dof)
            .ok_or_else(|| format!("missing unit response for {dof:?}"))?;
        out.insert(dof, 1.0 / resp.flexibility);
    }
    Ok(out)
}

/// Computes all six local nozzle shell stiffnesses (kN/m and kN·m/rad).
pub fn nozzle_stiffness(
    g: &NozzleShell,
    mesh: Option<&NozzleMesh>,
) -> Result<NozzleStiffness, String> {
    let map = nozzle_stiffness_selected(g, mesh, &NozzleDof::ALL)?;
    Ok(NozzleStiffness {
        radial: map[&NozzleDof::Radial],
        longitudinal_shear: map[&NozzleDof::LongitudinalShear],
        circumferential_shear: map[&NozzleDof::CircumferentialShear],
        torsion: map[&NozzleDof::Torsion],
        longitudinal_moment: map[&NozzleDof::LongitudinalMoment],
        circumferential_moment: map[&NozzleDof::CircumferentialMoment],
    })
}

// ============================================================================
// Part 3: Local Nozzle Shell Stress Assessment (ASME VIII-2 Part 5)
// ============================================================================

/// Loads applied by the pipe onto the nozzle in the nozzle's local frame (kN and kN·m).
///
/// Sign convention: `radial` outward along `n`, `longitudinal_shear` along `l`,
/// `circumferential_shear` along `c`, `torsion` about `n`, `longitudinal_moment` about `c`,
/// `circumferential_moment` about `l`.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NozzleLoad {
    pub radial: f64,
    pub longitudinal_shear: f64,
    pub circumferential_shear: f64,
    pub torsion: f64,
    pub longitudinal_moment: f64,
    pub circumferential_moment: f64,
}

impl NozzleLoad {
    /// Returns a zero local nozzle load vector.
    pub const fn zero() -> Self {
        Self {
            radial: 0.0,
            longitudinal_shear: 0.0,
            circumferential_shear: 0.0,
            torsion: 0.0,
            longitudinal_moment: 0.0,
            circumferential_moment: 0.0,
        }
    }

    const fn get(&self, dof: NozzleDof) -> f64 {
        match dof {
            NozzleDof::Radial => self.radial,
            NozzleDof::LongitudinalShear => self.longitudinal_shear,
            NozzleDof::CircumferentialShear => self.circumferential_shear,
            NozzleDof::Torsion => self.torsion,
            NozzleDof::LongitudinalMoment => self.longitudinal_moment,
            NozzleDof::CircumferentialMoment => self.circumferential_moment,
        }
    }
}

/// One load case for local nozzle shell stress evaluation.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NozzleLocalCaseInput {
    pub load: NozzleLoad,
    /// Vessel internal pressure (MPa); ignored for flat plates.
    #[serde(default)]
    pub pressure_mpa: f64,
}

/// Peak von Mises stresses around the nozzle intersection (MPa).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NozzleLocalStress {
    /// Peak membrane von Mises stress around the nozzle (MPa), compared to `PL <= 1.5 S`.
    pub membrane: f64,
    /// Peak outer/inner surface von Mises stress around the nozzle (MPa), compared to `PL + Pb + Q <= 3.0 S`.
    pub surface: f64,
}

/// ASME VIII Div. 2 Part 5 elastic stress category for local shell checks.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub enum LocalStressCategory {
    /// Primary local membrane stress, `PL <= 1.5 S`. `1.5 S` is the smaller candidate of `S_PL` in
    /// ASME VIII-2 (2015) 5.2.2.4 Eq. (5.2); the `S_y` alternative is not used.
    #[serde(rename = "PL")]
    Pl,
    /// Primary plus secondary surface stress range, `PL + Pb + Q <= 3.0 S`. `3 S` is the smaller
    /// candidate of `S_PS` in ASME VIII-2 (2015) 5.5.6.1(d); the `2 S_y` alternative is not used.
    #[serde(rename = "PL+Pb+Q")]
    PlPbQ,
}

/// ASME VIII Div. 2 local shell stress evaluation for one sustained or operating load case.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NozzleLocalCase {
    pub label: String,
    pub category: LocalStressCategory,
    /// Governing von Mises stress around the nozzle (MPa).
    pub stress: f64,
    /// ASME VIII Div. 2 allowable stress limit (MPa): `1.5 S` for `PL`, `3.0 S` for `PL+Pb+Q`.
    pub limit: f64,
    /// Utilization ratio `stress / limit`.
    pub ratio: f64,
}

/// Transforms a global 6-DOF piping load (kN and kN·m) into the nozzle's local frame (`n`, `l`, `c`).
pub fn nozzle_frame_load(load: &Load6, frame: &NozzleFrame) -> NozzleLoad {
    let f = load.force_vec();
    let m = load.moment_vec();
    NozzleLoad {
        radial: dot(f, frame.n),
        longitudinal_shear: dot(f, frame.l),
        circumferential_shear: dot(f, frame.c),
        torsion: dot(m, frame.n),
        longitudinal_moment: dot(m, frame.c),
        circumferential_moment: dot(m, frame.l),
    }
}

/// Computes peak membrane and surface von Mises stresses (MPa) around the nozzle for each load case
/// by superposing the six unit-load shell responses with unpierced-shell internal pressure membrane
/// stress (`[P Rm / t, P Rm / (2t), 0]`), the pressure superposition WRC 107 uses (WRC 107 not
/// verified against its text). The pressure stress concentration at the opening is not modeled.
///
/// On a flat plate (`vessel_od = f64::INFINITY`), pressure is ignored.
pub fn nozzle_local_stresses(
    g: &NozzleShell,
    cases: &[NozzleLocalCaseInput],
    mesh: Option<&NozzleMesh>,
) -> Result<Vec<NozzleLocalStress>, String> {
    if cases.is_empty() {
        return Ok(Vec::new());
    }
    let default_mesh = NozzleMesh::default();
    let mesh = mesh.unwrap_or(&default_mesh);
    let units = unit_responses(g, mesh, &NozzleDof::ALL)?;
    let first = units
        .get(&NozzleDof::Radial)
        .ok_or_else(|| "missing radial unit response".to_string())?;
    let node_ids: Vec<usize> = first.at.keys().copied().collect();

    let t = g.vessel_wall;
    let rm = if g.vessel_od.is_finite() {
        (g.vessel_od - t) / 2.0
    } else {
        f64::INFINITY
    };

    let mut results = Vec::with_capacity(cases.len());
    for case in cases {
        let p_mem: Tensor = if rm.is_finite() {
            [(case.pressure_mpa * rm) / t, (case.pressure_mpa * rm) / (2.0 * t), 0.0]
        } else {
            [0.0; 3]
        };

        let mut membrane = 0.0_f64;
        let mut surface = 0.0_f64;

        for &id in &node_ids {
            let mut mem = p_mem;
            let mut ben = [0.0_f64; 3];
            for dof in NozzleDof::ALL {
                let f = case.load.get(dof);
                if f == 0.0 {
                    continue;
                }
                if let Some(at) = units[&dof].at.get(&id) {
                    for i in 0..3 {
                        mem[i] += f * at.membrane[i];
                        ben[i] += f * at.bending[i];
                    }
                }
            }
            membrane = membrane.max(von_mises(mem));
            for sign in [1.0_f64, -1.0_f64] {
                let surf = [
                    mem[0] + sign * ben[0],
                    mem[1] + sign * ben[1],
                    mem[2] + sign * ben[2],
                ];
                surface = surface.max(von_mises(surf));
            }
        }

        results.push(NozzleLocalStress { membrane, surface });
    }

    Ok(results)
}

/// Evaluates sustained (`SUS`) and operating (`OPE`) support load rows at a vessel nozzle against
/// ASME VIII Div. 2 Part 5 elastic stress limits (`1.5 * S` for `PL`, `3.0 * S` for `PL + Pb + Q`).
///
/// Non-`SUS`/`OPE` rows (such as `EXP`, `MAX`, `MIN`) are skipped.
pub fn nozzle_local_check(
    shell: &NozzleShell,
    frame: &NozzleFrame,
    rows: &[SupportLoadRow],
    pressure_mpa: f64,
    allowable_mpa: f64,
    mesh: Option<&NozzleMesh>,
) -> Result<Vec<NozzleLocalCase>, String> {
    if !(allowable_mpa > 0.0 && allowable_mpa.is_finite()) {
        return Err("allowable stress S must be positive and finite".into());
    }
    let used: Vec<&SupportLoadRow> = rows
        .iter()
        .filter(|r| matches!(r.kind, SupportRowKind::Sus | SupportRowKind::Ope))
        .collect();
    if used.is_empty() {
        return Ok(Vec::new());
    }
    let inputs: Vec<NozzleLocalCaseInput> = used
        .iter()
        .map(|r| NozzleLocalCaseInput {
            load: nozzle_frame_load(&r.load, frame),
            pressure_mpa,
        })
        .collect();
    let stresses = nozzle_local_stresses(shell, &inputs, mesh)?;

    Ok(used
        .into_iter()
        .zip(stresses)
        .map(|(r, st)| {
            let sustained = r.kind == SupportRowKind::Sus;
            let stress = if sustained { st.membrane } else { st.surface };
            let limit = (if sustained { 1.5 } else { 3.0 }) * allowable_mpa;
            NozzleLocalCase {
                label: r.label.clone(),
                category: if sustained {
                    LocalStressCategory::Pl
                } else {
                    LocalStressCategory::PlPbQ
                },
                stress,
                limit,
                ratio: stress / limit,
            }
        })
        .collect())
}

// ============================================================================
// Part 4: Vessel nozzle check from a piping stress solve
// ============================================================================

/// Young's modulus used for the vessel shell when a spec gives none (MPa).
pub const DEFAULT_VESSEL_E_MPA: f64 = 200_000.0;

/// A radial nozzle on a cylindrical vessel shell, declared at a piping network node.
///
/// The node is the point where the pipe meets the nozzle (usually its flange). It must carry an
/// `Anchor` or `Flexible` support in the network: the support reaction there is the load the pipe
/// puts on the nozzle.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VesselNozzleSpec {
    pub node_id: NodeId,
    #[serde(default)]
    pub name: String,
    /// Vessel shell outside diameter (m).
    pub vessel_od_m: f64,
    /// Vessel shell wall thickness (m), corroded if that is what is to be checked.
    pub vessel_wall_m: f64,
    /// Vessel longitudinal axis in global coordinates. It must be perpendicular to the nozzle
    /// axis: only radial nozzles on a cylinder are modeled.
    pub vessel_axis: Vec3,
    /// Nozzle outside diameter (m).
    pub nozzle_od_m: f64,
    /// Nozzle neck wall thickness (m). Recorded and checked for consistency only: the shell model
    /// treats the nozzle neck as rigid at the shell intersection.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nozzle_wall_m: Option<f64>,
    /// Distance along the nozzle axis from the vessel shell outside surface to the node (m).
    /// The neck is rigid, so the moments at the shell are the node moments plus the force times
    /// this distance plus half the shell wall (the model loads the shell mid-surface).
    #[serde(default)]
    pub nozzle_length_m: f64,
    /// Allowable stress `S` of the shell material at the design temperature (MPa).
    pub allowable_mpa: f64,
    /// Internal pressure for the sustained (`SUS`) case (Pa). Defaults to each operating
    /// condition's pressure.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub design_pressure_pa: Option<f64>,
    /// Internal pressure for the operating (`OPE`) case (Pa). Defaults to each operating
    /// condition's pressure.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub operating_pressure_pa: Option<f64>,
    /// Shell Young's modulus (MPa); defaults to [`DEFAULT_VESSEL_E_MPA`]. It sets the nozzle
    /// stiffness only: the stresses of a load-controlled linear model do not depend on it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub e_mpa: Option<f64>,
    /// Shell Poisson's ratio; defaults to 0.3.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nu: Option<f64>,
    /// Outward nozzle axis (from the vessel towards the pipe) in global coordinates. Defaults to
    /// the direction of the single pipe member at the node, pointing away from it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nozzle_axis: Option<Vec3>,
    /// Shell mesh controls; defaults to [`NozzleMesh::default`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mesh: Option<NozzleMesh>,
}

impl VesselNozzleSpec {
    /// The shell geometry and material this spec describes.
    pub fn shell(&self) -> NozzleShell {
        NozzleShell {
            nu: self.nu,
            ..NozzleShell::cylindrical(
                self.vessel_od_m,
                self.vessel_wall_m,
                self.nozzle_od_m,
                self.e_mpa.unwrap_or(DEFAULT_VESSEL_E_MPA),
            )
        }
    }

    fn validate(&self) -> Result<(), String> {
        let positive = |v: f64| v > 0.0 && v.is_finite();
        if !positive(self.vessel_od_m) || !positive(self.vessel_wall_m) || 2.0 * self.vessel_wall_m >= self.vessel_od_m {
            return Err("vesselOdM and vesselWallM must be finite with vesselOdM > 2 vesselWallM > 0".into());
        }
        if !positive(self.nozzle_od_m) || self.nozzle_od_m >= self.vessel_od_m - 2.0 * self.vessel_wall_m {
            return Err("nozzleOdM must be positive and smaller than the vessel inside diameter".into());
        }
        if let Some(t) = self.nozzle_wall_m {
            if !positive(t) || 2.0 * t >= self.nozzle_od_m {
                return Err("nozzleWallM must be finite with nozzleOdM > 2 nozzleWallM > 0".into());
            }
        }
        if !(self.nozzle_length_m >= 0.0 && self.nozzle_length_m.is_finite()) {
            return Err("nozzleLengthM must be finite and non-negative".into());
        }
        if !positive(self.allowable_mpa) {
            return Err("allowableMpa must be positive and finite".into());
        }
        for (name, p) in [
            ("designPressurePa", self.design_pressure_pa),
            ("operatingPressurePa", self.operating_pressure_pa),
        ] {
            if p.is_some_and(|p| !p.is_finite()) {
                return Err(format!("{name} must be finite"));
            }
        }
        Ok(())
    }
}

/// One load case at a vessel nozzle: the load the pipe puts on the nozzle at the node, in global
/// kN and kN·m, and the vessel internal pressure acting with it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VesselNozzleRow {
    pub label: String,
    pub kind: SupportRowKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub condition_id: Option<String>,
    pub load: Load6,
    pub pressure_pa: f64,
}

/// Result of one load case at a vessel nozzle.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VesselNozzleCase {
    pub label: String,
    pub kind: SupportRowKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub condition_id: Option<String>,
    /// Load the pipe puts on the nozzle at the node (global kN and kN·m).
    pub load: Load6,
    /// The same load moved to the shell intersection, in the nozzle frame.
    pub local_load: NozzleLoad,
    pub pressure_mpa: f64,
    /// Largest von Mises stress of the shell membrane stresses around the nozzle (MPa).
    pub membrane_mpa: f64,
    /// Largest von Mises stress of membrane plus bending on either shell surface (MPa).
    pub membrane_bending_mpa: f64,
    pub category: LocalStressCategory,
    /// The stress compared to the limit: `membrane_mpa` for `PL`, `membrane_bending_mpa` for
    /// `PL+Pb+Q`.
    pub stress_mpa: f64,
    pub limit_mpa: f64,
    pub ratio: f64,
    pub passed: bool,
}

/// Shell check of one vessel nozzle.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VesselNozzleResult {
    pub node_id: NodeId,
    pub name: String,
    pub spec: VesselNozzleSpec,
    /// Why the nozzle could not be checked; `cases` is then empty and `passed` is `None`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frame: Option<NozzleFrame>,
    /// Shell stiffness at the nozzle in its own frame (kN/m and kN·m/rad).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stiffness: Option<NozzleStiffness>,
    /// Diagonal of that stiffness in global axes (exact only when the nozzle frame is aligned with
    /// the global axes).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub global_stiffness: Option<GlobalNozzleStiffness>,
    /// True when `global_stiffness` replaced the node's support in the stress solve.
    #[serde(default)]
    pub flexibility_applied: bool,
    pub cases: Vec<VesselNozzleCase>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_ratio: Option<f64>,
    pub passed: Option<bool>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<String>,
}

impl VesselNozzleResult {
    fn unevaluated(spec: &VesselNozzleSpec, error: String) -> Self {
        Self {
            node_id: spec.node_id,
            name: spec.name.clone(),
            spec: spec.clone(),
            error: Some(error),
            frame: None,
            stiffness: None,
            global_stiffness: None,
            flexibility_applied: false,
            cases: Vec::new(),
            max_ratio: None,
            passed: None,
            notes: Vec::new(),
        }
    }
}

/// Moves a load on the nozzle at the node to the shell intersection, `d` behind it along `n`,
/// and expresses it in the nozzle frame. The neck is rigid: `M_shell = M_node + d (n × F)`.
fn load_at_shell(load: &Load6, frame: &NozzleFrame, d: f64) -> NozzleLoad {
    let f = load.force_vec();
    let arm = cross(frame.n, f);
    let m = load.moment_vec();
    let moved = Load6::from_vectors(f, [m[0] + d * arm[0], m[1] + d * arm[1], m[2] + d * arm[2]]);
    nozzle_frame_load(&moved, frame)
}

/// Checks the vessel shell around one radial nozzle for the given load cases.
///
/// The shell around the nozzle is the MITC4/DKT model of [`nozzle_shell_model`], loaded at the
/// nozzle by six unit loads whose membrane and bending stresses are superposed, plus the
/// pressure membrane stress of the unpierced cylinder (`[P Rm/t, P Rm/(2t), 0]`). Stresses are
/// classified as ASME VIII-2 Table 5.6 does near a nozzle: membrane is `PL`, bending is `Q`.
///
/// - `SUS` rows: `PL` (membrane, design pressure) against `1.5 S`, the smaller candidate of
///   `S_PL` in 5.2.2.4 Eq. (5.2) (the `S_y` alternative is not used).
/// - `OPE` rows: `PL+Pb+Q` (membrane plus bending on either surface, operating pressure) against
///   `3 S`, the smaller candidate of `S_PS` in 5.5.6.1(d). The operating state is taken as a
///   range from the unloaded, unpressurized state.
/// - `EXP` rows: `PL+Pb+Q` of the range between `SUS` and `OPE` at constant pressure (no
///   pressure term) against `3 S`.
///
/// Other row kinds are skipped. `axis` is the outward nozzle axis.
pub fn check_vessel_nozzle(
    spec: &VesselNozzleSpec,
    axis: Vec3,
    rows: &[VesselNozzleRow],
) -> Result<VesselNozzleResult, String> {
    spec.validate()?;
    let frame = NozzleFrame::from_radial_and_vessel_axis(axis, spec.vessel_axis)?;
    let shell = spec.shell();
    let mesh = spec.mesh.unwrap_or_default();
    let stiffness = nozzle_stiffness(&shell, Some(&mesh))?;
    let global = global_nozzle_stiffness(&stiffness, &frame);
    let d = spec.nozzle_length_m + spec.vessel_wall_m / 2.0;

    let used: Vec<&VesselNozzleRow> = rows
        .iter()
        .filter(|r| matches!(r.kind, SupportRowKind::Sus | SupportRowKind::Ope | SupportRowKind::Exp))
        .collect();
    let inputs: Vec<NozzleLocalCaseInput> = used
        .iter()
        .map(|r| NozzleLocalCaseInput {
            load: load_at_shell(&r.load, &frame, d),
            pressure_mpa: if r.kind == SupportRowKind::Exp { 0.0 } else { r.pressure_pa * 1e-6 },
        })
        .collect();
    let stresses = nozzle_local_stresses(&shell, &inputs, Some(&mesh))?;

    let s = spec.allowable_mpa;
    let cases: Vec<VesselNozzleCase> = used
        .into_iter()
        .zip(inputs)
        .zip(stresses)
        .map(|((r, input), st)| {
            let sustained = r.kind == SupportRowKind::Sus;
            let (category, stress, limit) = if sustained {
                (LocalStressCategory::Pl, st.membrane, 1.5 * s)
            } else {
                (LocalStressCategory::PlPbQ, st.surface, 3.0 * s)
            };
            let ratio = stress / limit;
            VesselNozzleCase {
                label: r.label.clone(),
                kind: r.kind,
                condition_id: r.condition_id.clone(),
                load: r.load,
                local_load: input.load,
                pressure_mpa: input.pressure_mpa,
                membrane_mpa: st.membrane,
                membrane_bending_mpa: st.surface,
                category,
                stress_mpa: stress,
                limit_mpa: limit,
                ratio,
                passed: ratio <= 1.0,
            }
        })
        .collect();

    let mut notes = vec![
        "The nozzle neck is rigid at the shell intersection: nozzleWallM does not enter the model, and stresses in the neck itself are not checked.".to_string(),
        "Pressure enters as the membrane stress of the unpierced shell; the pressure stress concentration at the opening and reinforcement are not modeled.".to_string(),
        "Peak stresses (F) and fatigue are not evaluated.".to_string(),
    ];
    if !aligned_with_global(&frame) {
        notes.push("The nozzle frame is not aligned with the global axes: globalStiffness keeps only the diagonal and drops the coupling terms.".into());
    }
    let max_ratio = cases.iter().map(|c| c.ratio).reduce(f64::max);
    let passed = if cases.is_empty() {
        notes.push("No SUS, OPE or EXP load case reached the nozzle.".into());
        None
    } else {
        Some(cases.iter().all(|c| c.passed))
    };
    Ok(VesselNozzleResult {
        node_id: spec.node_id,
        name: spec.name.clone(),
        spec: spec.clone(),
        error: None,
        frame: Some(frame),
        stiffness: Some(stiffness),
        global_stiffness: Some(global),
        flexibility_applied: false,
        cases,
        max_ratio,
        passed,
        notes,
    })
}

fn aligned_with_global(frame: &NozzleFrame) -> bool {
    [frame.n, frame.l, frame.c]
        .iter()
        .all(|v| v.iter().all(|x| x.abs() < 1e-9 || (x.abs() - 1.0).abs() < 1e-9))
}

/// Outward nozzle axis at `node_id`: from the node away from the far end of its single pipe
/// member, using [`nozzle_axis`].
pub fn outward_nozzle_axis(net: &PipingNetwork, node_id: NodeId) -> Option<Vec3> {
    let members: Vec<(NodeId, NodeId)> = net.edges.iter().map(|e| (e.from, e.to)).collect();
    let nodes: BTreeMap<NodeId, Vec3> = net.nodes.iter().map(|n| (n.id, n.position)).collect();
    let axis = nozzle_axis(node_id, &members, &nodes)?;
    // `nozzle_axis` points from the member's first node to its second.
    let starts_here = members.iter().any(|&(ni, nj)| ni == node_id && nj != node_id);
    Some(if starts_here { axis } else { [-axis[0], -axis[1], -axis[2]] })
}

/// Vessel nozzle checks of a network, with the stress solve they used.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VesselNozzleReport {
    pub nozzles: Vec<VesselNozzleResult>,
    /// `Some(false)` when a nozzle fails or the stress solve did not converge, `None` when no
    /// nozzle fails but one could not be checked, `Some(true)` otherwise.
    pub passed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_ratio: Option<f64>,
    pub stress_converged: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

/// Solves the network's stresses and checks the vessel shell at every declared nozzle, for the
/// `SUS`, `OPE` and `EXP` cases of every operating condition.
///
/// With `apply_flexibility`, each nozzle's shell stiffness replaces the support at its node (as
/// a `SupportKind::Flexible` spring) before the stress solve. Nozzles whose frame is not aligned
/// with the global axes keep their support, since the flexible support has no coupling terms.
pub fn check_vessel_nozzles(
    net: &PipingNetwork,
    opts: &crate::StressOptions,
    specs: &[VesselNozzleSpec],
    apply_flexibility: bool,
) -> Result<VesselNozzleReport, String> {
    if specs.is_empty() {
        return Err("declare at least one vessel nozzle".into());
    }
    let mut seen = BTreeSet::new();
    for spec in specs {
        if net.node(spec.node_id).is_none() {
            return Err(format!("vessel nozzle node {} is not in the network", spec.node_id));
        }
        if !seen.insert(spec.node_id) {
            return Err(format!("node {} has more than one vessel nozzle", spec.node_id));
        }
    }

    // Frame and stiffness first: they do not depend on the stress solve.
    let mut prepared: Vec<Result<(NozzleFrame, GlobalNozzleStiffness), String>> = Vec::with_capacity(specs.len());
    for spec in specs {
        let attempt = (|| {
            spec.validate()?;
            let axis = match spec.nozzle_axis {
                Some(a) => a,
                None => outward_nozzle_axis(net, spec.node_id).ok_or_else(|| {
                    format!(
                        "node {} does not have exactly one pipe member to give the nozzle axis; set nozzleAxis",
                        spec.node_id
                    )
                })?,
            };
            let frame = NozzleFrame::from_radial_and_vessel_axis(axis, spec.vessel_axis)?;
            let k = nozzle_stiffness(&spec.shell(), Some(&spec.mesh.unwrap_or_default()))?;
            Ok((frame, global_nozzle_stiffness(&k, &frame)))
        })();
        prepared.push(attempt);
    }

    let mut warnings = Vec::new();
    let mut solved_net;
    let mut flexible = BTreeSet::new();
    let net = if apply_flexibility {
        solved_net = net.clone();
        for (spec, prep) in specs.iter().zip(&prepared) {
            let Ok((frame, k)) = prep else { continue };
            if !aligned_with_global(frame) {
                warnings.push(format!(
                    "Nozzle at node {}: its frame is not aligned with the global axes, so its stiffness was not applied as a support.",
                    spec.node_id
                ));
                continue;
            }
            if let Some(node) = solved_net.nodes.iter_mut().find(|n| n.id == spec.node_id) {
                node.support = k.to_support_kind();
                flexible.insert(spec.node_id);
            }
        }
        &solved_net
    } else {
        net
    };
    let stress = crate::solve_stress(net, opts)?;
    if !stress.converged {
        warnings.push("The stress solve did not converge: the nozzle loads, and so the verdict, are not reliable.".into());
    }

    let reactions_by_condition: Vec<(Option<&str>, &[crate::SupportReactionResult])> =
        if stress.condition_reactions.is_empty() {
            let id = stress
                .governing_condition_id
                .as_deref()
                .or_else(|| net.conditions.first().map(|c| c.id.as_str()));
            vec![(id, stress.reactions.as_slice())]
        } else {
            stress
                .condition_reactions
                .iter()
                .map(|c| (Some(c.condition_id.as_str()), c.reactions.as_slice()))
                .collect()
        };

    let mut nozzles = Vec::with_capacity(specs.len());
    for (spec, prep) in specs.iter().zip(prepared) {
        let frame = match prep {
            Ok((frame, _)) => frame,
            Err(e) => {
                nozzles.push(VesselNozzleResult::unevaluated(spec, e));
                continue;
            }
        };
        let mut rows = Vec::new();
        for (cond_id, reactions) in &reactions_by_condition {
            let Some(r) = reactions.iter().find(|r| r.node_id == spec.node_id) else { continue };
            let cond_p = cond_id
                .and_then(|id| net.conditions.iter().find(|c| c.id == id))
                .map_or(0.0, |c| c.pressure_pa);
            let prefix = match (cond_id, reactions_by_condition.len()) {
                (Some(id), n) if n > 1 => format!("{id} "),
                _ => String::new(),
            };
            let sus = Load6::from_support_reaction(r.sus_force_kn, r.sus_moment_knm);
            let ope = Load6::from_support_reaction(r.ope_force_kn, r.ope_moment_knm);
            let exp = Load6::new(
                ope.fx - sus.fx,
                ope.fy - sus.fy,
                ope.fz - sus.fz,
                ope.mx - sus.mx,
                ope.my - sus.my,
                ope.mz - sus.mz,
            );
            for (kind, load, p) in [
                (SupportRowKind::Sus, sus, spec.design_pressure_pa.unwrap_or(cond_p)),
                (SupportRowKind::Ope, ope, spec.operating_pressure_pa.unwrap_or(cond_p)),
                (SupportRowKind::Exp, exp, 0.0),
            ] {
                let tag = match kind {
                    SupportRowKind::Sus => "SUS",
                    SupportRowKind::Ope => "OPE",
                    _ => "EXP",
                };
                rows.push(VesselNozzleRow {
                    label: format!("{prefix}{tag}"),
                    kind,
                    condition_id: cond_id.map(str::to_string),
                    load,
                    pressure_pa: p,
                });
            }
        }
        if rows.is_empty() {
            nozzles.push(VesselNozzleResult::unevaluated(
                spec,
                format!(
                    "node {} has no support reaction: model the vessel nozzle as an anchor (or flexible support) in the network",
                    spec.node_id
                ),
            ));
            continue;
        }
        match check_vessel_nozzle(spec, frame.n, &rows) {
            Ok(mut res) => {
                res.flexibility_applied = flexible.contains(&spec.node_id);
                if res.flexibility_applied {
                    res.notes.push("The shell stiffness was applied as a diagonal spring at the node; the rigid neck offset (nozzleLengthM) is not carried into the spring.".into());
                }
                if !stress.converged {
                    res.passed = Some(false);
                }
                nozzles.push(res);
            }
            Err(e) => nozzles.push(VesselNozzleResult::unevaluated(spec, e)),
        }
    }

    let max_ratio = nozzles.iter().filter_map(|n| n.max_ratio).reduce(f64::max);
    let passed = if !stress.converged || nozzles.iter().any(|n| n.passed == Some(false)) {
        Some(false)
    } else if nozzles.iter().any(|n| n.passed.is_none()) {
        None
    } else {
        Some(true)
    };
    Ok(VesselNozzleReport {
        nozzles,
        passed,
        max_ratio,
        stress_converged: stress.converged,
        warnings,
    })
}

// ============================================================================
// Internal Helpers
// ============================================================================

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

fn norm3(v: Vec3) -> f64 {
    (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt()
}

fn along(v: Vec3, axis: Vec3) -> f64 {
    dot(v, axis).abs()
}

fn across(v: Vec3, axis: Vec3) -> f64 {
    let d = dot(v, axis);
    norm3([
        v[0] - d * axis[0],
        v[1] - d * axis[1],
        v[2] - d * axis[2],
    ])
}

fn place(s: f64, z: f64, rm: f64) -> Vec3 {
    if !rm.is_finite() {
        return [0.0, s, z];
    }
    [rm * (s / rm).cos(), rm * (s / rm).sin(), z]
}

fn axis_coords(limit: f64, flat: f64, h0: f64, growth: f64, h_max: f64) -> Vec<f64> {
    let mut pos = vec![0.0_f64];
    let mut x = 0.0_f64;
    let mut h = h0;
    while x < limit - 1e-12 {
        if x >= flat {
            h = (h * growth).min(h_max);
        }
        let left = limit - x;
        x = if left < 1.5 * h { limit } else { x + h };
        pos.push(x);
    }
    let mut out = Vec::with_capacity(pos.len() * 2 - 1);
    for &v in pos[1..].iter().rev() {
        out.push(-v);
    }
    out.extend_from_slice(&pos);
    out
}

fn shell_angle(s: f64, z: f64) -> f64 {
    let t = z.atan2(s);
    if t < -1e-12 {
        t + 2.0 * PI
    } else {
        t.max(0.0)
    }
}

fn sorted4(mut nodes: [usize; 4]) -> [usize; 4] {
    nodes.sort_unstable();
    nodes
}

fn rotated(t: Tensor, c: f64, s: f64) -> Tensor {
    let [x, y, tau] = t;
    let c2 = c * c;
    let s2 = s * s;
    let sc = s * c;
    [
        x * c2 + y * s2 - 2.0 * tau * sc,
        x * s2 + y * c2 + 2.0 * tau * sc,
        (x - y) * sc + tau * (c2 - s2),
    ]
}

fn von_mises([a, b, tau]: Tensor) -> f64 {
    (a * a - a * b + b * b + 3.0 * tau * tau).sqrt()
}

fn fixed_support(node_id: usize) -> SolverSupport3D {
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
        dx: None,
        dy: None,
        dz: None,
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::{FRAC_1_SQRT_2, SQRT_2};

    fn approx_eq(actual: f64, expected: f64, tol: f64) {
        assert!(
            (actual - expected).abs() <= tol,
            "expected {expected} ± {tol}, got {actual} (diff {})",
            (actual - expected).abs()
        );
    }

    fn annular_plate_stiffness(a: f64, b: f64, t: f64, e_mpa: f64, nu: f64) -> f64 {
        let d = (e_mpa * 1000.0 * t.powi(3)) / (12.0 * (1.0 - nu * nu));
        let k = 1.0 / (8.0 * PI * d);
        let r1 = -k * a * (2.0 * a.ln() + 1.0);
        let r2 = -k * b * (2.0 * b.ln() + 1.0);
        let det = 2.0 * a / b - 2.0 * b / a;
        let bb = (r1 / b - r2 / a) / det;
        let cc = (2.0 * a * r2 - 2.0 * b * r1) / det;
        let delta = bb * (a * a - b * b)
            + cc * (a / b).ln()
            + k * (a * a * a.ln() - b * b * b.ln());
        1.0 / delta.abs()
    }

    fn boss_moment(a: f64, b: f64, t: f64, e_mpa: f64, nu: f64, w: f64) -> f64 {
        let d = (e_mpa * 1000.0 * t.powi(3)) / (12.0 * (1.0 - nu * nu));
        let k = w / (8.0 * PI * d);
        let r1 = -k * a * (2.0 * a.ln() + 1.0);
        let r2 = -k * b * (2.0 * b.ln() + 1.0);
        let det = 2.0 * a / b - 2.0 * b / a;
        let bb = (r1 / b - r2 / a) / det;
        let cc = (2.0 * a * r2 - 2.0 * b * r1) / det;
        let w1 = 2.0 * bb * a + cc / a + k * (2.0 * a * a.ln() + a);
        let w2 = 2.0 * bb - cc / (a * a) + k * (2.0 * a.ln() + 3.0);
        -d * (w2 + (nu * w1) / a)
    }

    // ---- Generic nozzle checks & NEMA SM 23 (nozzles.test.ts) ----

    #[test]
    fn nozzle_loads_splits_force_and_moment_along_and_across_axis() {
        let l = nozzle_loads(&Load6::new(3.0, 4.0, 12.0, 1.0, 2.0, 2.0), [0.0, 0.0, 1.0]);
        approx_eq(l.fa, 12.0, 1e-12);
        approx_eq(l.fs, 5.0, 1e-12);
        approx_eq(l.mt, 2.0, 1e-12);
        approx_eq(l.mb, 1.0_f64.hypot(2.0), 1e-12);

        let diag = nozzle_loads(
            &Load6::new(1.0, 1.0, 0.0, 0.0, 0.0, 0.0),
            [FRAC_1_SQRT_2, FRAC_1_SQRT_2, 0.0],
        );
        approx_eq(diag.fa, SQRT_2, 1e-12);
        approx_eq(diag.fs, 0.0, 1e-12);
    }

    #[test]
    fn nozzle_axis_from_single_member_and_none_at_junction() {
        let mut nodes = BTreeMap::new();
        nodes.insert(1, [0.0, 0.0, 0.0]);
        nodes.insert(2, [0.0, 0.0, 2.0]);
        nodes.insert(3, [3.0, 0.0, 2.0]);
        let members = [(1, 2), (2, 3)];

        assert_eq!(nozzle_axis(1, &members, &nodes), Some([0.0, 0.0, 1.0]));
        assert_eq!(nozzle_axis(2, &members, &nodes), None);
        assert_eq!(nozzle_axis(99, &members, &nodes), None);
    }

    #[test]
    fn nema_sm23_turbine_nozzle_check_matches_exact_formula() {
        let f = 1.0 / 0.22480894;
        let m = 1.0 / 0.73756215;
        // 1000 lb and 1500 ft·lb on a 6 in nozzle: (3*1000 + 1500) / (500*6) = 4500/3000 = 1.5
        approx_eq(
            nema_ratio(&Load6::new(f * 0.6, 0.0, f * 0.8, 0.0, m * 1.5, 0.0), 6.0),
            4500.0 / 3000.0,
            1e-6,
        );

        let rows = [SupportLoadRow {
            label: "OPE1".into(),
            kind: SupportRowKind::Ope,
            load: Load6::new(0.0, 0.0, f, 0.0, 0.0, 0.0),
            case_id: None,
        }];
        let spec = NozzleSpec {
            node_id: 1,
            name: "T1".into(),
            fa: Some(100.0),
            fs: None,
            mt: None,
            mb: None,
            nema_de: Some(4.0),
        };
        let chk = check_nozzle(&spec, &rows, Some([0.0, 0.0, 1.0]));
        approx_eq(chk.cases[0].nema.unwrap(), 3000.0 / 2000.0, 1e-6);
        approx_eq(chk.ratio.unwrap(), 1.5, 1e-6);

        let no_nema = check_nozzle(
            &NozzleSpec {
                nema_de: None,
                ..spec
            },
            &rows,
            Some([0.0, 0.0, 1.0]),
        );
        assert!(no_nema.cases[0].nema.is_none());
    }

    #[test]
    fn check_nozzle_filters_service_cases_only() {
        let rows = [
            SupportLoadRow {
                label: "OPE1".into(),
                kind: SupportRowKind::Ope,
                load: Load6::new(0.0, 0.0, 10.0, 0.0, 0.0, 0.0),
                case_id: None,
            },
            SupportLoadRow {
                label: "SUS".into(),
                kind: SupportRowKind::Sus,
                load: Load6::new(0.0, 0.0, 4.0, 0.0, 0.0, 0.0),
                case_id: None,
            },
            SupportLoadRow {
                label: "EXP1".into(),
                kind: SupportRowKind::Exp,
                load: Load6::new(0.0, 0.0, 99.0, 0.0, 0.0, 0.0),
                case_id: None,
            },
            SupportLoadRow {
                label: "MAX".into(),
                kind: SupportRowKind::Max,
                load: Load6::new(0.0, 0.0, 99.0, 0.0, 0.0, 0.0),
                case_id: None,
            },
        ];
        let spec = NozzleSpec {
            node_id: 1,
            name: "N1".into(),
            fa: Some(8.0),
            fs: None,
            mt: None,
            mb: None,
            nema_de: None,
        };
        let chk = check_nozzle(&spec, &rows, Some([0.0, 0.0, 1.0]));
        let labels: Vec<&str> = chk.cases.iter().map(|c| c.label.as_str()).collect();
        assert_eq!(labels, vec!["OPE1", "SUS"]);
        approx_eq(chk.ratio.unwrap(), 10.0 / 8.0, 1e-12);

        let no_allow = check_nozzle(
            &NozzleSpec {
                fa: None,
                ..spec.clone()
            },
            &rows,
            Some([0.0, 0.0, 1.0]),
        );
        assert!(no_allow.ratio.is_none());

        let no_axis = check_nozzle(&spec, &rows, None);
        assert!(no_axis.cases.is_empty());
        assert!(no_axis.ratio.is_none());
    }

    // ---- Frame transforms (nozzle-flex.ts & nozzle-local-check.test.ts) ----

    #[test]
    fn nozzle_frame_load_and_global_stiffness_match_axes() {
        let frame = NozzleFrame {
            n: [0.0, -1.0, 0.0],
            l: [1.0, 0.0, 0.0],
            c: [0.0, 0.0, 1.0],
        };
        let fl = nozzle_frame_load(&Load6::new(1.0, 2.0, 3.0, 4.0, 5.0, 6.0), &frame);
        assert_eq!(
            fl,
            NozzleLoad {
                radial: -2.0,
                longitudinal_shear: 1.0,
                circumferential_shear: 3.0,
                torsion: -5.0,
                longitudinal_moment: 6.0,
                circumferential_moment: 4.0,
            }
        );

        let local_k = NozzleStiffness {
            radial: 100.0,
            longitudinal_shear: 200.0,
            circumferential_shear: 300.0,
            torsion: 400.0,
            longitudinal_moment: 500.0,
            circumferential_moment: 600.0,
        };
        let gk = global_nozzle_stiffness(&local_k, &frame);
        assert_eq!(
            gk,
            GlobalNozzleStiffness {
                tx: 200.0,
                ty: 100.0,
                tz: 300.0,
                rx: 600.0,
                ry: 400.0,
                rz: 500.0,
            }
        );
        assert_eq!(
            gk.to_support_kind(),
            SupportKind::Flexible {
                k_trans_kn_m: [200.0, 100.0, 300.0],
                k_rot_knm_rad: [600.0, 400.0, 500.0],
            }
        );
    }

    // ---- 3D shell mesh & stiffness (nozzle-stiffness.test.ts) ----

    #[test]
    fn shell_mesh_closes_vessel_seam_and_ties_round_nozzle_footprint() {
        let g = NozzleShell::cylindrical(1.5, 0.012, 0.32, 200_000.0);
        let model = nozzle_shell_model(&g, &NozzleMesh { spokes: 64, h_max: None }).unwrap();

        let seam: Vec<&SolverNode3D> = model
            .input
            .nodes
            .values()
            .filter(|n| n.x < -0.74)
            .collect();
        assert!(!seam.is_empty());
        assert!(seam.iter().all(|n| n.y.abs() < 1e-6));

        let tied: Vec<usize> = model
            .input
            .constraints
            .iter()
            .filter_map(|c| match c {
                Constraint::RigidLink(rl) if rl.master_node == model.master => Some(rl.slave_node),
                _ => None,
            })
            .collect();
        assert_eq!(tied.len(), 64);
        for slave_id in tied {
            let n = &model.input.nodes[&slave_id.to_string()];
            let r_surf = (0.744 * n.y.atan2(n.x)).hypot(n.z);
            approx_eq(r_surf, 0.16, 1e-9);
        }
        assert!(model.input.plates.len() > 64);
    }

    #[test]
    fn flat_plate_stiffness_and_boss_stress_match_annular_plate_theory() {
        let (a, b, t, e_mpa, nu) = (0.1, 1.0, 0.01, 200_000.0, 0.3);
        let g = NozzleShell::flat_plate(b, t, 2.0 * a, e_mpa, nu);

        let exact_k = annular_plate_stiffness(a, b, t, e_mpa, nu);
        let coarse_k = nozzle_stiffness_selected(
            &g,
            Some(&NozzleMesh { spokes: 64, h_max: None }),
            &[NozzleDof::Radial],
        )
        .unwrap()[&NozzleDof::Radial];
        let fine_k = nozzle_stiffness_selected(
            &g,
            Some(&NozzleMesh {
                spokes: 96,
                h_max: Some(0.025),
            }),
            &[NozzleDof::Radial],
        )
        .unwrap()[&NozzleDof::Radial];

        assert!(
            (fine_k - exact_k).abs() / exact_k < 0.05,
            "fine flat-plate k={fine_k} vs exact={exact_k}"
        );
        assert!(
            (fine_k - exact_k).abs() < (coarse_k - exact_k).abs() / 2.0,
            "expected mesh refinement to cut error by >2x"
        );

        // Local bending stress at rigid boss matches analytical von Mises stress.
        let sigma = (6.0 * boss_moment(a, b, t, e_mpa, nu, 1.0).abs()) / (t * t) / 1000.0;
        let exact_vm = sigma * (1.0 - nu + nu * nu).sqrt();
        let st = nozzle_local_stresses(
            &g,
            &[NozzleLocalCaseInput {
                load: NozzleLoad {
                    radial: 1.0,
                    ..NozzleLoad::zero()
                },
                pressure_mpa: 0.0,
            }],
            None,
        )
        .unwrap();
        assert!(st[0].membrane < 1e-6 * st[0].surface);
        assert!(
            (st[0].surface - exact_vm).abs() / exact_vm < 0.05,
            "flat-plate surface vm={} vs exact={exact_vm}",
            st[0].surface
        );
    }

    #[test]
    fn vessel_nozzle_stiffness_and_local_stress_converge_and_match_asme_viii_2() {
        let g = NozzleShell::cylindrical(1.5, 0.012, 0.32, 200_000.0);
        let coarse_mesh = NozzleMesh { spokes: 64, h_max: None };
        let fine_mesh = NozzleMesh { spokes: 96, h_max: None };

        let coarse_k = nozzle_stiffness(&g, Some(&coarse_mesh)).unwrap();
        let fine_k = nozzle_stiffness(&g, Some(&fine_mesh)).unwrap();
        for dof in NozzleDof::ALL {
            let ck = coarse_k.get(dof);
            let fk = fine_k.get(dof);
            assert!(
                (ck - fk).abs() / fk < 0.02,
                "{dof:?} coarse={ck} vs fine={fk}"
            );
        }
        assert!(fine_k.longitudinal_moment > fine_k.circumferential_moment);
        assert!(fine_k.longitudinal_shear > 50.0 * fine_k.radial);

        // Unpierced pressure-only membrane stress.
        let p_only = nozzle_local_stresses(
            &g,
            &[NozzleLocalCaseInput {
                load: NozzleLoad::zero(),
                pressure_mpa: 1.0,
            }],
            Some(&coarse_mesh),
        )
        .unwrap();
        let hoop: f64 = 0.744 / 0.012;
        let expected_vm = (hoop * hoop - hoop * (hoop / 2.0) + (hoop / 2.0).powi(2)).sqrt();
        approx_eq(p_only[0].membrane, expected_vm, 1e-6);
        approx_eq(p_only[0].surface, p_only[0].membrane, 1e-6);

        // Mesh convergence of local shell stresses under radial, longitudinal, and circumferential loads.
        let load_cases = [
            NozzleLocalCaseInput {
                load: NozzleLoad {
                    radial: 10.0,
                    ..NozzleLoad::zero()
                },
                pressure_mpa: 0.0,
            },
            NozzleLocalCaseInput {
                load: NozzleLoad {
                    longitudinal_moment: 10.0,
                    ..NozzleLoad::zero()
                },
                pressure_mpa: 0.0,
            },
            NozzleLocalCaseInput {
                load: NozzleLoad {
                    circumferential_moment: 10.0,
                    ..NozzleLoad::zero()
                },
                pressure_mpa: 0.0,
            },
        ];
        let coarse_s = nozzle_local_stresses(&g, &load_cases, Some(&coarse_mesh)).unwrap();
        let fine_s = nozzle_local_stresses(&g, &load_cases, Some(&fine_mesh)).unwrap();
        for (c, f) in coarse_s.iter().zip(fine_s.iter()) {
            assert!((c.membrane - f.membrane).abs() / f.membrane < 0.02);
            assert!(c.surface < f.surface);
            assert!(c.surface > 0.92 * f.surface);
        }
        assert!(fine_s[2].surface > fine_s[1].surface);

        // ASME VIII-2 check: SUS -> PL (1.5 S), OPE1 -> PL+Pb+Q (3.0 S), EXP1 skipped.
        let frame = NozzleFrame {
            n: [1.0, 0.0, 0.0],
            l: [0.0, 0.0, 1.0],
            c: [0.0, 1.0, 0.0],
        };
        let rows = [
            SupportLoadRow {
                label: "SUS".into(),
                kind: SupportRowKind::Sus,
                load: Load6::new(-5.0, 0.0, -20.0, 0.0, 3.0, 0.0),
                case_id: None,
            },
            SupportLoadRow {
                label: "OPE1".into(),
                kind: SupportRowKind::Ope,
                load: Load6::new(10.0, 4.0, -20.0, 1.0, -8.0, 6.0),
                case_id: None,
            },
            SupportLoadRow {
                label: "EXP1".into(),
                kind: SupportRowKind::Exp,
                load: Load6::new(15.0, 4.0, 0.0, 1.0, -11.0, 6.0),
                case_id: None,
            },
        ];
        let checked = nozzle_local_check(&g, &frame, &rows, 1.2, 138.0, Some(&coarse_mesh)).unwrap();
        let direct = nozzle_local_stresses(
            &g,
            &[
                NozzleLocalCaseInput {
                    load: nozzle_frame_load(&rows[0].load, &frame),
                    pressure_mpa: 1.2,
                },
                NozzleLocalCaseInput {
                    load: nozzle_frame_load(&rows[1].load, &frame),
                    pressure_mpa: 1.2,
                },
            ],
            Some(&coarse_mesh),
        )
        .unwrap();
        assert_eq!(checked.len(), 2);
        assert_eq!(checked[0].label, "SUS");
        assert_eq!(checked[0].category, LocalStressCategory::Pl);
        approx_eq(checked[0].limit, 207.0, 1e-12);
        approx_eq(checked[0].stress, direct[0].membrane, 1e-9);

        assert_eq!(checked[1].label, "OPE1");
        assert_eq!(checked[1].category, LocalStressCategory::PlPbQ);
        approx_eq(checked[1].limit, 414.0, 1e-12);
        approx_eq(checked[1].stress, direct[1].surface, 1e-9);
        approx_eq(checked[1].ratio, direct[1].surface / 414.0, 1e-12);
        assert!(direct[1].surface > direct[1].membrane);
    }

    #[test]
    fn thick_vessel_solves_without_skew_refusal() {
        let g = NozzleShell::cylindrical(1.5, 0.02, 0.32, 200_000.0);
        let k = nozzle_stiffness_selected(
            &g,
            None,
            &[NozzleDof::Radial, NozzleDof::CircumferentialMoment],
        )
        .unwrap();
        assert!(k[&NozzleDof::Radial] > 0.0);
        assert!(k[&NozzleDof::CircumferentialMoment] > 0.0);
    }

    #[test]
    fn nozzle_shell_serde_round_trips_cylindrical_and_flat_plate() {
        let cyl = NozzleShell::cylindrical(1.5, 0.012, 0.32, 200_000.0);
        let cyl_json = serde_json::to_string(&cyl).unwrap();
        assert!(cyl_json.contains("\"vesselOd\":1.5"));
        let cyl_back: NozzleShell = serde_json::from_str(&cyl_json).unwrap();
        assert_eq!(cyl, cyl_back);

        let flat = NozzleShell::flat_plate(1.0, 0.01, 0.2, 200_000.0, 0.3);
        let flat_json = serde_json::to_string(&flat).unwrap();
        assert!(flat_json.contains("\"vesselOd\":null"));
        let flat_back: NozzleShell = serde_json::from_str(&flat_json).unwrap();
        assert_eq!(flat, flat_back);
    }

    // ---- Vessel nozzle check (part 4) ----

    /// Vertical separator (axis Z), DN150 nozzle pointing along -X.
    fn separator_nozzle() -> VesselNozzleSpec {
        VesselNozzleSpec {
            node_id: 17,
            name: "N1".into(),
            vessel_od_m: 1.5,
            vessel_wall_m: 0.012,
            vessel_axis: [0.0, 0.0, 1.0],
            nozzle_od_m: 0.1683,
            nozzle_wall_m: Some(0.00711),
            nozzle_length_m: 0.0,
            allowable_mpa: 138.0,
            design_pressure_pa: None,
            operating_pressure_pa: None,
            e_mpa: None,
            nu: None,
            nozzle_axis: None,
            mesh: None,
        }
    }

    fn row(label: &str, kind: SupportRowKind, load: Load6, pressure_pa: f64) -> VesselNozzleRow {
        VesselNozzleRow {
            label: label.into(),
            kind,
            condition_id: None,
            load,
            pressure_pa,
        }
    }

    #[test]
    fn vessel_nozzle_pressure_only_matches_thin_cylinder_hoop_stress() {
        // Pressure-only membrane stress is that of the unpierced cylinder at every node: hoop
        // P·D/(2t) on the mean diameter, axial half of it, so von Mises = (√3/2)·hoop. The
        // pressure is not an FE load in this model (see `nozzle_local_stresses`), so this checks
        // the superposition path and the Pa → MPa and diameter conventions, not the shell solve.
        let spec = separator_nozzle();
        let p_pa = 1.5e6;
        let res = check_vessel_nozzle(
            &spec,
            [-1.0, 0.0, 0.0],
            &[
                row("SUS", SupportRowKind::Sus, Load6::zero(), p_pa),
                row("OPE", SupportRowKind::Ope, Load6::zero(), p_pa),
                row("EXP", SupportRowKind::Exp, Load6::zero(), p_pa),
                row("HYD", SupportRowKind::Hyd, Load6::zero(), p_pa),
            ],
        )
        .unwrap();
        let d_mean = spec.vessel_od_m - spec.vessel_wall_m;
        let hoop = (p_pa * 1e-6) * d_mean / (2.0 * spec.vessel_wall_m);
        let vm = hoop * 3.0_f64.sqrt() / 2.0;

        assert_eq!(res.cases.len(), 3, "HYD is not a checked case");
        let sus = &res.cases[0];
        assert_eq!(sus.category, LocalStressCategory::Pl);
        approx_eq(sus.membrane_mpa, vm, 1e-9 * vm);
        approx_eq(sus.membrane_bending_mpa, vm, 1e-9 * vm);
        approx_eq(sus.limit_mpa, 1.5 * 138.0, 1e-12);
        approx_eq(sus.ratio, vm / 207.0, 1e-12);
        assert!(sus.passed);

        let ope = &res.cases[1];
        assert_eq!(ope.category, LocalStressCategory::PlPbQ);
        approx_eq(ope.stress_mpa, vm, 1e-9 * vm);
        approx_eq(ope.limit_mpa, 3.0 * 138.0, 1e-12);

        // EXP is the range between SUS and OPE at constant pressure: no pressure term.
        let exp = &res.cases[2];
        assert_eq!(exp.pressure_mpa, 0.0);
        assert!(exp.membrane_bending_mpa < 1e-9);
        assert_eq!(res.passed, Some(true));

        // Frame of a -X nozzle on a vertical vessel; the global stiffness is a permutation.
        let frame = res.frame.unwrap();
        assert_eq!(frame.n, [-1.0, 0.0, 0.0]);
        let k = res.stiffness.unwrap();
        let gk = res.global_stiffness.unwrap();
        approx_eq(gk.tx, k.radial, 1e-9 * k.radial);
        approx_eq(gk.tz, k.longitudinal_shear, 1e-9 * k.longitudinal_shear);
        approx_eq(gk.rx, k.torsion, 1e-9 * k.torsion);
        approx_eq(gk.rz, k.circumferential_moment, 1e-9 * k.circumferential_moment);
    }

    #[test]
    fn vessel_nozzle_neck_length_moves_shear_into_shell_moment() {
        // A shear V at the flange, a rigid neck of length L above the shell outside surface:
        // the shell sees V plus a moment V·(L + t/2) about the circumferential axis.
        let mut spec = separator_nozzle();
        spec.nozzle_length_m = 0.25;
        let v = 8.0;
        let n = [-1.0, 0.0, 0.0];
        let at_flange = check_vessel_nozzle(&spec, n, &[row("OPE", SupportRowKind::Ope, Load6::new(0.0, 0.0, v, 0.0, 0.0, 0.0), 0.0)]).unwrap();

        let d = spec.nozzle_length_m + spec.vessel_wall_m / 2.0;
        // n × F = (-X) × (V Z) = V·Y.
        spec.nozzle_length_m = 0.0;
        let moved = Load6::new(0.0, 0.0, v, 0.0, v * d - v * spec.vessel_wall_m / 2.0, 0.0);
        let at_shell = check_vessel_nozzle(&spec, n, &[row("OPE", SupportRowKind::Ope, moved, 0.0)]).unwrap();

        let (a, b) = (&at_flange.cases[0], &at_shell.cases[0]);
        approx_eq(a.local_load.longitudinal_shear, v, 1e-12);
        approx_eq(a.local_load.longitudinal_moment, b.local_load.longitudinal_moment, 1e-12);
        approx_eq(a.local_load.longitudinal_moment.abs(), v * d, 1e-12);
        approx_eq(a.membrane_bending_mpa, b.membrane_bending_mpa, 1e-9 * b.membrane_bending_mpa);
    }

    #[test]
    fn vessel_nozzle_case_is_mirror_symmetric_frame_invariant_and_mesh_converged() {
        // One operating case with radial force, both shears, torsion and both moments, plus
        // pressure. No closed form exists for it; the reference is internal consistency.
        let spec = separator_nozzle();
        let n = [-1.0, 0.0, 0.0];
        let p = 1.5e6;
        let base = Load6::new(-12.0, 3.0, 5.0, 1.5, 4.0, -6.0);
        let res = check_vessel_nozzle(&spec, n, &[row("OPE", SupportRowKind::Ope, base, p)]).unwrap();
        let c = &res.cases[0];
        assert!(c.membrane_bending_mpa > c.membrane_mpa);

        // 1. Mirror symmetry. Radial pull plus a moment that bends the nozzle along the vessel,
        //    against the same pull with the moment reversed: the two are mirror images about the
        //    plane through the nozzle axis normal to the vessel axis, not negatives of each other,
        //    so they agree only because the shell model is symmetric. Likewise for the moment
        //    that bends it around the vessel. The mesh is symmetric up to the orientation of its
        //    transition triangles and the nodal averaging, hence 0.5 %.
        for moment in [[0.0, 6.0, 0.0], [0.0, 0.0, 6.0]] {
            let plus = Load6::from_vectors([-12.0, 0.0, 0.0], moment);
            let minus = Load6::from_vectors([-12.0, 0.0, 0.0], [-moment[0], -moment[1], -moment[2]]);
            let r = check_vessel_nozzle(
                &spec,
                n,
                &[row("A", SupportRowKind::Ope, plus, p), row("B", SupportRowKind::Ope, minus, p)],
            )
            .unwrap();
            let (a, b) = (&r.cases[0], &r.cases[1]);
            assert!(
                (a.membrane_mpa - b.membrane_mpa).abs() < 5e-3 * a.membrane_mpa
                    && (a.membrane_bending_mpa - b.membrane_bending_mpa).abs() < 5e-3 * a.membrane_bending_mpa,
                "mirror {moment:?}: {a:?} vs {b:?}"
            );
            // The pull alone gives a different peak, so the moment is not negligible here.
            let pull = check_vessel_nozzle(&spec, n, &[row("F", SupportRowKind::Ope, Load6::from_vectors([-12.0, 0.0, 0.0], [0.0; 3]), p)]).unwrap();
            assert!(a.membrane_bending_mpa > 1.2 * pull.cases[0].membrane_bending_mpa);
        }

        // 2. Frame invariance: the same nozzle on a vessel along global Y with the nozzle along
        //    +Z, loaded with the same local components, gives the same stresses. The rotation maps
        //    (-X, Y, Z) -> (+Z, X, Y) for (n, c, l).
        let mut rotated_spec = spec.clone();
        rotated_spec.vessel_axis = [0.0, 1.0, 0.0];
        // n = +Z, l = +Y, c = l × n = +X. Original: n = -X, l = +Z, c = Z × (-X) = -Y.
        // Local components: radial = F·n, long. shear = F·l, circ. shear = F·c (same for M).
        // The node load in local components (`local_load` already holds the rigid-neck offset).
        let local = nozzle_frame_load(&base, &res.frame.unwrap());
        let rotated = Load6::new(
            local.circumferential_shear,
            local.longitudinal_shear,
            local.radial,
            local.longitudinal_moment,
            local.circumferential_moment,
            local.torsion,
        );
        let rot = check_vessel_nozzle(&rotated_spec, [0.0, 0.0, 1.0], &[row("OPE", SupportRowKind::Ope, rotated, p)]).unwrap();
        let r = &rot.cases[0];
        for dof in NozzleDof::ALL {
            approx_eq(r.local_load.get(dof), c.local_load.get(dof), 1e-12);
        }
        approx_eq(r.membrane_mpa, c.membrane_mpa, 1e-9 * c.membrane_mpa);
        approx_eq(r.membrane_bending_mpa, c.membrane_bending_mpa, 1e-9 * c.membrane_bending_mpa);

        // 3. Mesh convergence: 64 -> 80 spokes. The membrane peak moves 0.24 % and the surface
        //    peak, which sits at the rigid nozzle edge and still rises slowly, 1.2 % (measured
        //    129.56 -> 129.87 MPa and 567.5 -> 574.6 MPa); the bounds are 1 % and 3 %.
        let mut fine = spec.clone();
        fine.mesh = Some(NozzleMesh { spokes: 80, h_max: None });
        let f = check_vessel_nozzle(&fine, n, &[row("OPE", SupportRowKind::Ope, base, p)]).unwrap();
        let fc = &f.cases[0];
        assert!(
            (c.membrane_mpa - fc.membrane_mpa).abs() / fc.membrane_mpa < 0.01,
            "membrane 64={} 80={}",
            c.membrane_mpa,
            fc.membrane_mpa
        );
        assert!(
            (c.membrane_bending_mpa - fc.membrane_bending_mpa).abs() / fc.membrane_bending_mpa < 0.03,
            "surface 64={} 80={}",
            c.membrane_bending_mpa,
            fc.membrane_bending_mpa
        );
        let (ck, fk) = (res.stiffness.unwrap(), f.stiffness.unwrap());
        for dof in NozzleDof::ALL {
            assert!((ck.get(dof) - fk.get(dof)).abs() / fk.get(dof) < 0.02, "{dof:?}");
        }
    }

    #[test]
    fn vessel_nozzle_rejects_non_radial_axis_and_bad_geometry() {
        let spec = separator_nozzle();
        let err = check_vessel_nozzle(&spec, [0.0, 0.0, 1.0], &[]).unwrap_err();
        assert!(err.contains("not radial"), "{err}");
        let mut big = spec.clone();
        big.nozzle_od_m = 1.6;
        assert!(check_vessel_nozzle(&big, [-1.0, 0.0, 0.0], &[]).is_err());
        let mut no_s = spec;
        no_s.allowable_mpa = 0.0;
        assert!(check_vessel_nozzle(&no_s, [-1.0, 0.0, 0.0], &[]).is_err());
    }
}
