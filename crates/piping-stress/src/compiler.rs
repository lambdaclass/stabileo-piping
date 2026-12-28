//! Compiles a `PipingNetwork` into 3D structural models (`SolverInput3D`) for
//! sustained (`SUS`) and operating (`OPE`) load cases, with ASME B31J bend-arc
//! discretization and optional nonlinear contact gap elements.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::f64::consts::PI;

use dedaliano_engine::element::compute_local_axes_3d;
use crate::support_contact::GapElement;
use dedaliano_engine::types::{
    AnalysisResults3D, ConnectorElement, Constraint, EqualDOFConstraint, LinearMPCConstraint, MPCTerm, MassInput3D, SolverDistributedLoad3D, SolverElement3D, SolverInput3D,
    SolverLoad3D, SolverMaterial, SolverNodalLoad3D, SolverNode3D, SolverSection3D,
    SolverSupport3D, SolverThermalLoad3D,
};
use piping_ir::units::GRAVITY;
use piping_ir::{
    lookup_pipe, EdgeId, EdgeKind, MaterialSpec, NodeId, OperatingCondition, PipeDimensions,
    PipingEdge, PipingNetwork, PipingNode, SupportKind, Vec3,
};

use crate::tees::{
    note7_issues, Note7Issue,
    bend_factors, cross3, default_local_yz, fittings_of, junction_sifs_with_geometry, miter_bend_factors, pipe_junctions,
    MiterBendFactors, MiterSpacingKind,
    tee_branch_fittings, BranchSpec, FittingPipe, FittingSpec, Junction, PipeLeg,
};
use crate::tees::EndSifSource;
use crate::{SifSource, StressOptions};

pub(crate) const BEND_CHORDS: usize = 8;

/// Stiffness multiplier applied to rigidized valve and pump frame sections (`a, iy, iz, j`).
pub const RIGID_STIFFNESS_FACTOR: f64 = 100.0;

/// Penalty for snubbers and rigid DOFs on structural node links.
const RIGID_LINK_STIFFNESS: f64 = 1.0e12;

/// B31J tee translations only. Several coincident legs compound the penalty at the
/// junction. 2.5e11 kN/m limits slip to 4 nm per 1000 kN while avoiding excessive
/// stiffness contrast with long flexible runs. Rotations use the fitting properties.
pub(crate) const TEE_TRANSLATION_KN_M: f64 = 2.5e11;

/// Closed-end internal pressure (Bourdon) axial strain of a pipe, from the elastic (Lamé)
/// solution of a closed thick-walled cylinder: the axial stress `σ_z = P·d²/(D² − d²)` (end
/// thrust over the metal area) and `σ_r + σ_θ = 2·σ_z` are the same through the wall, so
/// `eps = (σ_z − ν(σ_r + σ_θ))/E = (1 − 2ν)·P·d²/((D² − d²)·E)` exactly, with `d = D − 2t`.
/// The thin-wall form `P·(D − t)/(4t)` overstates `σ_z` by `(D − t)²/d²` (16 % at D/t = 15).
pub fn bourdon_axial_strain(pressure_pa: f64, od_m: f64, wall_m: f64, e_mpa: f64, nu: f64) -> f64 {
    let p_mpa = pressure_pa.max(0.0) * 1.0e-6;
    if !(p_mpa > 0.0
        && wall_m > 0.0
        && wall_m < 0.5 * od_m
        && e_mpa > 0.0
        && p_mpa.is_finite()
        && od_m.is_finite()
        && wall_m.is_finite()
        && e_mpa.is_finite()
        && nu.is_finite())
    {
        return 0.0;
    }
    let bore = od_m - 2.0 * wall_m;
    let axial_mpa = p_mpa * bore * bore / (od_m * od_m - bore * bore);
    axial_mpa / e_mpa * (1.0 - 2.0 * nu)
}

/// Metadata linking each generated FEA frame element back to its `PipingEdge`
/// and local B31J stress intensification / flexibility factors.
#[derive(Debug, Clone)]
pub(crate) struct CompiledElementMeta {
    pub solver_element_id: usize,
    pub edge_id: EdgeId,
    /// Governing in-plane SIF across both ends (retained for `occasional.rs`).
    pub i_in: f64,
    /// Governing out-of-plane SIF across both ends (retained for `occasional.rs`).
    pub i_out: f64,
    pub i_in_start: f64,
    pub i_out_start: f64,
    pub i_t_start: f64,
    pub i_in_end: f64,
    pub i_out_end: f64,
    pub i_t_end: f64,
    pub is_bend: bool,
    /// Local (y, z) components of the normal to the fitting's bend plane, at each end.
    pub in_plane_start: Option<[f64; 2]>,
    pub in_plane_end: Option<[f64; 2]>,
}

/// Per-edge mechanical metadata in original `net.edges` order.
#[derive(Debug, Clone)]
pub(crate) struct CompiledEdgeMeta {
    pub edge_id: EdgeId,
    pub dims: PipeDimensions,
    /// Modeled working weight including installed contents.
    pub weight_kn_m: f64,
    /// Modeled pipe, insulation and rigid-item weight with contents excluded.
    pub permanent_weight_kn_m: f64,
    pub material_key: String,
    pub pressure_pa: f64,
    pub temperature_c: f64,
    /// Factor on this edge's displacement member forces before S_E: E_a/E_m under
    /// `StressOptions::operating_moduli` (§319.2.2(b)(4)), 1 otherwise.
    pub displacement_scale: f64,
    /// Radius of a bend actually generated on this edge, if any.
    pub bend_radius_m: Option<f64>,
    /// The bend on this edge is a miter bend (`bend_radius_m` is then its effective radius).
    pub miter: Option<MiterMeta>,
    /// Free thermal strain from installation to the operating temperature (Bourdon
    /// elongation excluded).
    pub thermal_strain: f64,
    pub flexibility_factor_k: f64,
    pub sif_in_plane: f64,
    pub sif_out_plane: f64,
    /// Component that gives `sif_in_plane` / `sif_out_plane`.
    pub sif_source: SifSource,
    /// Wall allowance `c` (m) for this edge: the as-entered value of its section (a CAESAR II
    /// import carries one per element), else the line's `StressModelData::corrosion_allowance_m`,
    /// else `StressOptions::corrosion_allowance_m`.
    pub corrosion_allowance_m: f64,
}

/// Geometry of a miter bend generated on an edge (ASME B31.3 Figure 304.2.3).
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct MiterMeta {
    pub joints: u32,
    /// Angle of the miter cut θ (rad); each joint turns the pipe by 2θ.
    pub cut_angle_rad: f64,
    /// Effective radius R1 (m): the modelled bend radius.
    pub effective_radius_m: f64,
}

struct MiterAtCorner {
    joints: u32,
    cut_angle_rad: f64,
    factors: MiterBendFactors,
}

/// Flexibility and stress intensification factors of a miter bend of `joints` joints turning
/// the pipe by `deflection` (rad) with effective radius `radius` (m): ASME B31J-2017 Table 1-1
/// item 1.2 when the centreline spacing s = 2·R1·tan θ is below r2·(1 + tan θ), item 1.3
/// otherwise and for a single joint (Note (5)). Item 1.3 takes its own effective radius
/// r2·(1 + cot θ)/2 for h; when the modelled radius differs from it, a warning says so.
fn miter_at_corner(
    joints: u32,
    deflection: f64,
    radius: f64,
    re: &EdgeResolved<'_>,
    corner_id: NodeId,
    flanged_ends: u8,
    warnings: &mut Vec<String>,
) -> MiterAtCorner {
    let theta = deflection / (2.0 * joints as f64);
    let spacing = (joints > 1).then(|| 2.0 * radius * theta.tan());
    let factors = miter_bend_factors(
        re.dims.od_m,
        re.dims.wall_m,
        theta.to_degrees(),
        spacing,
        flanged_ends,
        re.pressure_pa / 1000.0,
        re.mat.e_ambient(),
    )
    .unwrap_or(MiterBendFactors {
        spacing_kind: MiterSpacingKind::WidelySpaced,
        effective_radius_m: radius,
        h: f64::NAN,
        k: 1.0,
        i_in: 1.0,
        i_out: 1.0,
        i_t: 1.0,
        i_sustained: 1.0,
    });
    if factors.spacing_kind == MiterSpacingKind::WidelySpaced
        && (factors.effective_radius_m - radius).abs() > 0.01 * radius
    {
        warnings.push(format!(
            "Miter bend at node {} (edge {}): {} joint(s), θ = {:.2}°, widely spaced (B31J-2017 Table 1-1 item 1.3); its factors use the effective radius r2·(1 + cot θ)/2 = {:.3} m, but the bend is modelled with radius {:.3} m.",
            corner_id,
            re.edge.id,
            joints,
            theta.to_degrees(),
            factors.effective_radius_m,
            radius
        ));
    }
    MiterAtCorner { joints, cut_angle_rad: theta, factors }
}

/// Complete compiled structural problem for one operating condition.
#[derive(Debug, Clone)]
pub(crate) struct CompiledModel {
    pub sus_input: SolverInput3D,
    pub ope_input: SolverInput3D,
    /// The weight part of `sus_input.loads`: the gravity load of pipe, contents, insulation and
    /// rigid items, plus the spring hanger presets that carry part of it. The rest of the
    /// sustained loads are external nodal forces and, with Bourdon, the pressure elongation.
    pub dead_loads: Vec<SolverLoad3D>,
    pub gap_elements: Vec<GapElement>,
    /// Axial faces only. The gravity bearing at a horizontal stop is independent.
    pub axial_stop_faces: BTreeMap<usize, NodeId>,
    /// Entered axial stiffness (kN/m) behind those faces. Other stops use the derived value.
    line_stop_stiffness: BTreeMap<NodeId, f64>,
    pub use_nonlinear_contact: bool,
    /// Maps synthetic fixed ground node IDs back to the pipe `NodeId` they support.
    pub ground_to_pipe: HashMap<usize, NodeId>,
    pub elements: Vec<CompiledElementMeta>,
    pub edges: Vec<CompiledEdgeMeta>,
    /// ASME B31.3 §319.5.1 reaction modulus ratio `Em / Ea` per supported pipe node.
    pub node_modulus_ratio: BTreeMap<NodeId, f64>,
    /// Junctions on the original members, before branch flexibility splits the frame.
    pub tees: Vec<Junction>,
    /// Rotational springs projected into the principal frames of inclined branches.
    pub inclined_fittings: Vec<InclinedFitting>,
    pub unverified_sif_nodes: BTreeSet<NodeId>,
    /// Positive corner radii requested on incoming pipes but omitted from this frame.
    pub ignored_bend_nodes: BTreeSet<NodeId>,
    pub warnings: Vec<String>,
    /// Plan translation subtracted from every node's x, y when the model was built about the
    /// plan centre (`[0, 0]` otherwise). Positions taken from the network must have it
    /// subtracted before they are compared with solver node coordinates.
    pub plan_offset: [f64; 2],
    /// Pipe nodes that sit on a one-way vertical bearing (rests, and guides and line stops on
    /// non-vertical runs): they carry weight downward and lift off if the reaction reverses.
    pub vertical_bearings: Vec<NodeId>,
    /// Preset (cold) load of each preloaded spring hanger, kN upward on the pipe. It is applied
    /// as a nodal load in both `sus_input` and `ope_input`, so it is missing from the engine's
    /// reactions and must be added to the reported vertical support force at that node.
    pub spring_preloads: BTreeMap<NodeId, f64>,
    /// The operating state was solved without the spring preset
    /// ([`piping_ir::StressCase::without_hanger_preset`]).
    pub ope_without_preset: bool,
    /// Solver nodes standing in for each bend corner, which is trimmed out of the frame model:
    /// `(corner, [near tangent point, arc midpoint, far tangent point])`. The near tangent point
    /// lies on the edge that carries `bend_radius_m` (the one entering the corner).
    pub bend_points: Vec<(NodeId, [usize; 3])>,
    /// Rigid lengths of B31J-2017 Figure 1-6, from the intersection point to the run surface.
    /// Their forces are the branch element's carried across them by statics
    /// (`check::transport_rigid_lengths`); those with `sif_at_intersection` are stress-checked
    /// there (an entry in `elements`), the others are not.
    pub branch_rigid_lengths: Vec<BranchRigidLength>,
    /// Snubbers ([`piping_ir::StressModelData::snubbers`]): absent from `sus_input` and
    /// `ope_input`, added by [`CompiledModel::with_snubbers`] to the occasional and dynamic
    /// solves. Their fixed nodes are in `ground_to_pipe`.
    pub snubbers: Vec<CompiledSnubber>,
    /// [`StressOptions::span_mesh_hz`] the straight pipes were divided for.
    pub span_mesh_hz: Option<f64>,
    /// A requested dynamic mesh target could not be met.
    pub span_mesh_limited: bool,
    /// Original pipe IDs whose straight spans needed more than MAX_SPAN_DIVISIONS.
    pub limited_span_edges: BTreeSet<EdgeId>,
}

/// A snubber of the solver model: an axial connector of stiffness `k_kn_m` along the unit
/// vector `v` from the fixed node `ground`, one `SNUBBER_ARM_M` away, to the pipe node `pipe`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct CompiledSnubber {
    pub pipe: NodeId,
    pub ground: usize,
    pub connector: usize,
    pub v: [f64; 3],
    pub k_kn_m: f64,
}

/// Length of a snubber's connector; only its direction matters.
const SNUBBER_ARM_M: f64 = 1.0;

/// A B31J rigid length from the intersection point to the run surface, stress-checked at the
/// intersection point (B31J-2017 Table 1-1 Note (1)).
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct BranchRigidLength {
    pub rigid_id: usize,
    pub branch_id: usize,
    /// Whether the intersection point is at the branch element's start (the rigid length then
    /// runs from it to the branch start); otherwise it is past the branch element's end.
    pub at_start: bool,
    pub length_m: f64,
    /// B31J-2017 Table 1-1 Note (1), do/Do > 0.5: the branch SIFs apply at the intersection
    /// point, the rigid length's end there.
    pub sif_at_intersection: bool,
}

struct EdgeResolved<'a> {
    edge: &'a PipingEdge,
    dims: PipeDimensions,
    mat: &'a MaterialSpec,
    mat_id: usize,
    /// Modulus the solver uses for this edge (MPa): E_a, or E_m under `operating_moduli`.
    e_mpa: f64,
    sec_id: usize,
    weight_kn_m: f64,
    permanent_weight_kn_m: f64,
    thermal_strain: Option<f64>,
    bend_radius_m: Option<f64>,
    /// Flanged ends declared by an imported section (`None`: not declared, detect).
    bend_flanged_ends: Option<u8>,
    /// Bend flexibility factor entered on an imported section, replacing the B31J one.
    bend_flexibility_factor: Option<f64>,
    is_pipe: bool,
    is_rigid: bool,
    imported_rigid: bool,
    pressure_pa: f64,
    temperature_c: f64,
    length: f64,
}

struct AcceptedBend {
    incoming_edge_idx: usize,
    arc_node_ids: Vec<usize>,
    k_flex: f64,
    i_in: f64,
    i_out: f64,
    normal: Vec3,
}

/// Distance from the origin beyond which the frame model is built about the plan centre.
const PLAN_OFFSET_THRESHOLD_M: f64 = 1000.0;

/// Centre of the plan bounding box when it lies beyond `PLAN_OFFSET_THRESHOLD_M`.
fn plan_offset(net: &PipingNetwork) -> Option<[f64; 2]> {
    let mut lo = [f64::INFINITY; 2];
    let mut hi = [f64::NEG_INFINITY; 2];
    for n in &net.nodes {
        for k in 0..2 {
            lo[k] = lo[k].min(n.position[k]);
            hi[k] = hi[k].max(n.position[k]);
        }
    }
    let c = [0.5 * (lo[0] + hi[0]), 0.5 * (lo[1] + hi[1])];
    (c.iter().all(|v| v.is_finite()) && c[0].hypot(c[1]) > PLAN_OFFSET_THRESHOLD_M).then_some(c)
}

/// Catch stale pressure and temperature inputs before merging case values with defaults.
fn validate_overrides(net: &PipingNetwork, opts: &StressOptions) -> Result<(), String> {
    piping_ir::validate::validate_operating_cases(net)?;
    piping_ir::validate::validate_support_targets(net)?;
    piping_ir::validate::validate_bend_owners(net)?;
    if opts.use_nonlinear_contact {
        net.validate_line_stop_stiffness()?;
    } else {
        net.reject_line_stop_stiffness("An analysis with linear supports")?;
    }
    let edge_ids = std::cell::OnceCell::new();
    let check = |source: &str, values: &BTreeMap<EdgeId, f64>| -> Result<(), String> {
        if !values.is_empty() {
            let ids = edge_ids.get_or_init(|| net.edges.iter().map(|e| e.id).collect::<BTreeSet<_>>());
            if let Some(edge) = values.keys().find(|edge| !ids.contains(*edge)) {
                return Err(format!("{source} references unknown edge E{edge}"));
            }
        }
        Ok(())
    };
    for (&id, &n) in &opts.flanged_bend_ends {
        if n > 2 {
            return Err(format!("E{id}: flangedBendEnds must be 0, 1 or 2 (got {n})"));
        }
        if let Some(section) = net.stress_data.sections.get(&id) {
            // Zero is also the default for an omitted count on a generated bend.
            // Imported chords always take their count from the section.
            let declared = section.bend_flanged_ends;
            if (declared > 0 || section.bend_arc.is_some()) && declared != n {
                return Err(format!(
                    "E{id}: flangedBendEnds {n} conflicts with section bendFlangedEnds {declared}"
                ));
            }
        }
    }
    check("edgePressuresPa", &opts.edge_pressures_pa)?;
    check("edgeTemperaturesC", &opts.edge_temperatures_c)?;
    for (field, cases) in [
        ("edgePressuresPaByCondition", &opts.edge_pressures_pa_by_condition),
        ("edgeTemperaturesCByCondition", &opts.edge_temperatures_c_by_condition),
    ] {
        for (id, values) in cases {
            if !(net.conditions.is_empty() && id == "DEFAULT")
                && !net.conditions.iter().any(|c| c.id == *id)
            {
                return Err(format!("{field} references unknown operating condition '{id}'"));
            }
            check(&format!("{field} '{id}'"), values)?;
        }
    }
    Ok(())
}

/// A pair of zero-clearance faces gives one signed vertical spring. At
/// nonzero travel exactly one is compressed. Only that face can develop
/// Coulomb friction, with the same ground motion and stiffness both ways.
fn add_bilateral_faces(
    nodes: &[usize],
    net: &PipingNetwork,
    gaps: &mut Vec<crate::support_contact::GapElement>,
) -> Result<(), String> {
    if nodes.is_empty() {
        return Ok(());
    }
    let mut ids = BTreeSet::new();
    let mut last = gaps.iter().map(|g| g.id).max().unwrap_or(0);
    for &id in nodes {
        let invalid = || {
            format!("Bilateral trial N{id} requires a horizontal guide with a lateral gap and an axial stop with positive clearance.")
        };
        if !ids.insert(id) {
            return Err(format!("Duplicate bilateral guide N{id}."));
        }
        let n = net.nodes.iter().find(|n| n.id == id).ok_or_else(invalid)?;
        if !matches!(n.support, piping_ir::SupportKind::Guide {clearance_m, ..} if clearance_m > 0.)
            || !net
                .stress_data
                .guide_stops
                .get(&id)
                .is_some_and(|&x| x > 0.)
        {
            return Err(invalid());
        }
        for e in net.edges.iter().filter(|e| e.from == id || e.to == id) {
            let other = if e.from == id { e.to } else { e.from };
            let p = net
                .nodes
                .iter()
                .find(|n| n.id == other)
                .ok_or_else(invalid)?
                .position;
            if (p[2] - n.position[2]).abs()
                > 1e-8 * (p[0] - n.position[0]).hypot(p[1] - n.position[1])
            {
                return Err(invalid());
            }
        }
        let faces: Vec<_> = gaps.iter().filter(|g| g.node_j == id).collect();
        if faces.len() != 5 {
            return Err(invalid());
        }
        let mut top = faces
            .into_iter()
            .find(|g| g.normal() == [0., 0., 1.] && g.initial_gap == 0.)
            .ok_or_else(invalid)?
            .clone();
        let [_, run, side] = top.frame.ok_or_else(invalid)?;
        top.frame = Some([[0., 0., -1.], run, side.map(|x| -x)]);
        last += 1;
        top.id = last;
        gaps.push(top);
    }
    Ok(())
}

pub(crate) fn compile_network(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    opts: &StressOptions,
) -> Result<CompiledModel, String> {
    compile_frame(net, cond, opts, FrameMode::Standard)
}

/// Subdividing straight spans for static coupling must not select the
/// mechanical-only tee model or the corotational solver's mesh limits.
#[derive(Clone, Copy)]
pub(crate) enum FrameMode {
    Standard,
    /// Double only the chords of generated bends in a static pressure review.
    RefinedBends,
    StaticRack,
    LargeRotation(usize),
}

/// Keep imported stations intact and apply mesh changes before allocating snubber IDs.
pub(crate) fn compile_frame(
    net: &PipingNetwork,
    cond: &OperatingCondition,
    opts: &StressOptions,
    mode: FrameMode,
) -> Result<CompiledModel, String> {
    let turning = matches!(mode, FrameMode::LargeRotation(_));
    let bend_chords = match mode {
        FrameMode::LargeRotation(d) => d.max(BEND_CHORDS).next_multiple_of(2),
        FrameMode::RefinedBends => 2 * BEND_CHORDS,
        _ => BEND_CHORDS,
    };
    if net.nodes.is_empty() || net.edges.is_empty() {
        return Err("Piping network must contain at least one node and one edge".into());
    }
    validate_overrides(net, opts)?;
    // Plant coordinates (e.g. UTM, 10⁵–10⁷ m) cost digits in every element length and in the
    // contact spring arms. The frame model is translation invariant, so far from the origin
    // it is built about the plan centre. z stays absolute: wind and seismic use it as height.
    let centred;
    let offset = plan_offset(net).unwrap_or([0.0, 0.0]);
    let net = match plan_offset(net) {
        Some([cx, cy]) => {
            let mut copy = net.clone();
            for n in &mut copy.nodes {
                n.position[0] -= cx;
                n.position[1] -= cy;
            }
            centred = copy;
            &centred
        }
        None => net,
    };

    let mut node_map: BTreeMap<NodeId, &PipingNode> = BTreeMap::new();
    let mut max_node_id: usize = 0;
    for n in &net.nodes {
        if node_map.insert(n.id, n).is_some() {
            return Err(format!("Duplicate node id {}", n.id));
        }
        max_node_id = max_node_id.max(n.id);
    }

    // Deterministic material and section ID tables.
    let mut mat_ids: BTreeMap<String, usize> = BTreeMap::new();
    let mut solver_materials: HashMap<String, SolverMaterial> = HashMap::new();
    let mut sec_ids: BTreeMap<(u64, u64), usize> = BTreeMap::new();
    let mut solver_sections: HashMap<String, SolverSection3D> = HashMap::new();

    let stress_case = net.stress_data.cases.get(&cond.id);
    let ope_without_preset = stress_case.is_some_and(|c| c.without_hanger_preset);
    let condition_pressures = opts.edge_pressures_pa_by_condition.get(&cond.id);
    let condition_temperatures = opts.edge_temperatures_c_by_condition.get(&cond.id);
    let mut resolved_edges: Vec<EdgeResolved<'_>> = Vec::with_capacity(net.edges.len());
    let mut node_edges: BTreeMap<NodeId, Vec<usize>> = BTreeMap::new();

    for (edge_idx, edge) in net.edges.iter().enumerate() {
        let n_from = node_map
            .get(&edge.from)
            .ok_or_else(|| format!("Edge {} references unknown from-node {}", edge.id, edge.from))?;
        let n_to = node_map
            .get(&edge.to)
            .ok_or_else(|| format!("Edge {} references unknown to-node {}", edge.id, edge.to))?;
        let len = dist3(n_from.position, n_to.position);
        if !(len.is_finite() && len > 1e-6) {
            return Err(format!("Edge {} has invalid length {}", edge.id, len));
        }

        let mat = net.materials.get(&edge.material).ok_or_else(|| {
            format!(
                "Edge {} references unknown material '{}'",
                edge.id, edge.material
            )
        })?;

        let (dn, schedule, ins_thick, ins_dens, bend_radius_m, valve_mass_kg, is_pipe) =
            match &edge.kind {
                EdgeKind::Pipe {
                    dn,
                    schedule,
                    bend_radius_m,
                    insulation_thickness_m,
                    insulation_density_kg_m3,
                    ..
                } => (
                    *dn,
                    schedule.as_str(),
                    *insulation_thickness_m,
                    *insulation_density_kg_m3,
                    *bend_radius_m,
                    0.0,
                    true,
                ),
                EdgeKind::Pump { dn, schedule, .. } => (*dn, schedule.as_str(), 0.0, 0.0, None, 0.0, false),
                EdgeKind::Valve {
                    dn,
                    schedule,
                    mass_kg,
                    ..
                } => (*dn, schedule.as_str(), 0.0, 0.0, None, *mass_kg, false),
            };

        let section = net.stress_data.sections.get(&edge.id);
        let dims = match section {
            Some(section) => {
                PipeDimensions::from_od_wall(dn, section.od_m, section.wall_m, mat.density_kg_m3)
            }
            None => lookup_pipe(dn, schedule),
        }
        .ok_or_else(|| {
            if let Some(section) = section {
                format!(
                    "Edge {} has invalid pipe dimensions (N{} to N{}, OD {} mm, wall {} mm). Check the source section and units.",
                    edge.id, edge.from, edge.to, section.od_m * 1000.0, section.wall_m * 1000.0
                )
            } else {
                format!("Edge {} has invalid pipe dimensions (DN{} Sch '{}')", edge.id, dn, schedule)
            }
        })?;
        let imported_rigid = section.is_some_and(|section| section.rigid_mass_kg.is_some());
        // CAESAR II makes a rigid element ten times the input wall thick, keeping the bore:
        // the section grows outward to OD + 18·t. Its printed rotations and moments on a
        // rigid fix the section (see `imported_rigid_keeps_bore_with_ten_times_wall`); a wall
        // capped at the solid section of the same OD is only 2–3 times the pipe and lets
        // the "rigid" bend. Keep the original dimensions for weight and fluid.
        let stiffness_dims = if imported_rigid && opts.rigidize_valves_and_pumps {
            let wall = 10.0 * dims.wall_m;
            PipeDimensions::from_od_wall(dn, dims.id_m + 2.0 * wall, wall, mat.density_kg_m3)
                .unwrap_or(dims)
        } else {
            dims
        };
        let sched_key = schedule.trim().to_ascii_uppercase();
        let sec_key = (
            stiffness_dims.od_m.to_bits(),
            stiffness_dims.wall_m.to_bits(),
        );
        let sec_id = if let Some(&id) = sec_ids.get(&sec_key) {
            id
        } else {
            let id = sec_ids.len() + 1;
            sec_ids.insert(sec_key, id);
            solver_sections.insert(
                id.to_string(),
                SolverSection3D {
                    id,
                    name: Some(format!("DN{} Sch {}", dn, sched_key)),
                    a: stiffness_dims.area_metal_m2,
                    iy: stiffness_dims.moment_of_inertia_m4,
                    iz: stiffness_dims.moment_of_inertia_m4,
                    j: stiffness_dims.polar_inertia_m4,
                    cw: None,
                    as_y: None,
                    as_z: None,
                    shear_center_y: None,
                    shear_center_z: None,
                },
            );
            id
        };

        // Imported rigid weight replaces the pipe shell. Weightless rigids also exclude contents.
        let mut mass_per_m = dims.area_metal_m2 * mat.density_kg_m3;
        let mut fluid_density = net.fluid.density_kg_m3.max(0.0);
        let mut insulation = (ins_thick, ins_dens);
        let mut insulation_factor = 1.0;
        if let Some(section) = section {
            fluid_density = section.fluid_density_kg_m3;
            insulation = (
                section.insulation_thickness_m,
                section.insulation_density_kg_m3,
            );
            if let Some(mass) = section.rigid_mass_kg {
                mass_per_m = mass / len;
                insulation_factor = 1.75;
                if mass == 0.0 {
                    fluid_density = 0.0;
                    insulation_factor = 0.0;
                }
            }
        } else if let Some(component) = net.stress_data.inline_components.get(&edge.id) {
            // PCF dry mass replaces the metal over the full face-to-face span.
            mass_per_m = component.mass_kg / len;
        } else {
            mass_per_m += valve_mass_kg.max(0.0) / len;
        }
        let mut permanent_mass_per_m = mass_per_m;
        mass_per_m += dims.area_bore_m2 * fluid_density;
        let (ins_thick, ins_dens) = insulation;
        if ins_thick > 0.0 && ins_dens > 0.0 {
            let od_ins = dims.od_m + 2.0 * ins_thick;
            let insulation_mass_per_m = 0.25
                * PI
                * (od_ins * od_ins - dims.od_m * dims.od_m)
                * ins_dens
                * insulation_factor;
            mass_per_m += insulation_mass_per_m;
            permanent_mass_per_m += insulation_mass_per_m;
        }
        let weight_kn_m = mass_per_m * GRAVITY / 1000.0;
        let permanent_weight_kn_m = permanent_mass_per_m * GRAVITY / 1000.0;

        node_edges.entry(edge.from).or_default().push(edge_idx);
        node_edges.entry(edge.to).or_default().push(edge_idx);

        let is_rigid = matches!(edge.kind, EdgeKind::Valve { .. } | EdgeKind::Pump { .. });
        let edge_case = stress_case.and_then(|case| case.edges.get(&edge.id));
        let pressure_pa = condition_pressures
            .and_then(|pressures| pressures.get(&edge.id))
            .or_else(|| opts.edge_pressures_pa.get(&edge.id))
            .copied()
            .or(edge_case.map(|data| data.pressure_pa))
            .unwrap_or(cond.pressure_pa);
        let temperature_override = condition_temperatures
            .and_then(|temperatures| temperatures.get(&edge.id))
            .or_else(|| opts.edge_temperatures_c.get(&edge.id))
            .copied();
        let temperature_c = temperature_override
            .or(edge_case.map(|data| data.temperature_c))
            .unwrap_or(cond.temperature_c);
        let thermal_strain = edge_case
            .and_then(|data| data.thermal_strain)
            .filter(|_| temperature_override.is_none());

        // ASME B31.3 §319.3.2 / §319.4.4(a): analyze at the reference modulus E_a, or, under
        // §319.2.2(b)(4) (`StressOptions::operating_moduli`), at each segment's modulus at its
        // operating temperature, one solver material per material and temperature.
        let (mat_key, e_mpa) = if opts.uses_operating_moduli() {
            (
                format!("{}@{:016x}", edge.material, temperature_c.to_bits()),
                mat.modulus_mpa(temperature_c),
            )
        } else {
            (edge.material.clone(), mat.e_ambient())
        };
        let mat_id = if let Some(&id) = mat_ids.get(&mat_key) {
            id
        } else {
            let id = mat_ids.len() + 1;
            mat_ids.insert(mat_key, id);
            solver_materials.insert(id.to_string(), SolverMaterial { id, e: e_mpa, nu: mat.nu });
            id
        };

        resolved_edges.push(EdgeResolved {
            edge,
            dims,
            mat,
            mat_id,
            e_mpa,
            sec_id,
            weight_kn_m,
            permanent_weight_kn_m,
            thermal_strain,
            bend_radius_m,
            bend_flanged_ends: section.map(|section| section.bend_flanged_ends),
            bend_flexibility_factor: section.and_then(|section| section.bend_flexibility_factor),
            is_pipe,
            is_rigid,
            imported_rigid,
            pressure_pa,
            temperature_c,
            length: len,
        });
    }

    let mut warnings = Vec::new();
    let mut next_node_id = max_node_id + 1;

    // Bend corner pre-pass: detect valid corners with bend_radius_m on an incoming pipe.
    let mut trim_from = vec![0.0_f64; resolved_edges.len()];
    let mut trim_to = vec![0.0_f64; resolved_edges.len()];
    let mut override_from: Vec<Option<usize>> = vec![None; resolved_edges.len()];
    let mut override_to: Vec<Option<usize>> = vec![None; resolved_edges.len()];
    let mut trimmed_corners: BTreeSet<NodeId> = BTreeSet::new();
    let mut extra_nodes: Vec<(usize, Vec3)> = Vec::new();
    let mut accepted_bends: Vec<AcceptedBend> = Vec::new();
    let mut bend_points: Vec<(NodeId, [usize; 3])> = Vec::new();
    let mut accepted_bend_radii = vec![None; resolved_edges.len()];
    let mut edge_bend_factors: Vec<(f64, f64, f64)> = vec![(1.0, 1.0, 1.0); resolved_edges.len()];
    let mut edge_sif_source: Vec<SifSource> = vec![SifSource::StraightPipe; resolved_edges.len()];
    let mut edge_miters: Vec<Option<MiterMeta>> = vec![None; resolved_edges.len()];
    for &id in net.stress_data.miter_bends.keys() {
        let bend = resolved_edges.iter().find(|re| re.edge.id == id).and_then(|re| re.bend_radius_m);
        if bend.is_none_or(|r| r <= 0.0) {
            warnings.push(format!(
                "Miter bend on edge {id}: the edge has no bend radius, so its miter joints are ignored."
            ));
        }
    }

    let mut ignored_bend_nodes = BTreeSet::new();
    for (&corner_id, connected) in &node_edges {
        // Check whether any incoming pipe at this corner requests a bend radius.
        let mut incoming_candidates: Vec<(usize, f64)> = connected
            .iter()
            .copied()
            .filter_map(|idx| {
                let re = &resolved_edges[idx];
                if re.edge.to == corner_id {
                    re.bend_radius_m.filter(|&r| r > 0.0).map(|r| (idx, r))
                } else {
                    None
                }
            })
            .collect();
        if incoming_candidates.is_empty() {
            continue;
        }
        incoming_candidates.sort_by_key(|&(idx, _)| resolved_edges[idx].edge.id);
        let (in_idx, radius) = incoming_candidates[0];

        // Keep the typed evidence at the five existing fallback decisions.
        // Other warnings (e.g. flanged ends) can describe a modelled bend.
        let mut ignore_bend = |message: String| {
            ignored_bend_nodes.insert(corner_id);
            warnings.push(message);
        };
        if connected.len() != 2 {
            ignore_bend(format!(
                "Node {}: bend radius {:.3} m ignored (expected 2 connected pipes, found {}); using straight corner.",
                corner_id,
                radius,
                connected.len()
            ));
            continue;
        }

        let corner_node = node_map[&corner_id];
        if !matches!(corner_node.support, SupportKind::Free)
            || net.stress_data.snubbers.contains_key(&corner_id)
            || corner_node.external_load_kn.is_some()
            || corner_node.imposed_displacement_m.is_some()
            || net
                .stress_data
                .cases
                .values()
                .any(|case| case.loads.contains_key(&corner_id))
        {
            ignore_bend(format!(
                "Node {}: bend radius {:.3} m ignored because corner carries a support, snubber or nodal load; using straight corner.",
                corner_id, radius
            ));
            continue;
        }

        let out_idx = if connected[0] == in_idx {
            connected[1]
        } else {
            connected[0]
        };
        if !resolved_edges[in_idx].is_pipe || !resolved_edges[out_idx].is_pipe {
            ignore_bend(format!(
                "Node {}: bend radius {:.3} m ignored because adjacent edge is not a pipe; using straight corner.",
                corner_id, radius
            ));
            continue;
        }

        let p_v = corner_node.position;
        let far_in = other_node(resolved_edges[in_idx].edge, corner_id);
        let far_out = other_node(resolved_edges[out_idx].edge, corner_id);
        let p_a = node_map[&far_in].position;
        let p_b = node_map[&far_out].position;

        let len1 = resolved_edges[in_idx].length;
        let len2 = resolved_edges[out_idx].length;
        let u1 = scale3(sub3(p_a, p_v), 1.0 / len1);
        let u2 = scale3(sub3(p_b, p_v), 1.0 / len2);

        let cos_theta = dot3(u1, u2).clamp(-1.0, 1.0);
        let theta = cos_theta.acos();
        let deflection = PI - theta;
        if !(deflection > 1e-3 && theta > 1e-3) {
            ignore_bend(format!(
                "Node {}: connected pipes are collinear; bend radius {:.3} m ignored.",
                corner_id, radius
            ));
            continue;
        }

        let tangent = radius * (0.5 * deflection).tan();
        let other_trim_in = if resolved_edges[in_idx].edge.to == corner_id {
            trim_from[in_idx]
        } else {
            trim_to[in_idx]
        };
        let other_trim_out = if resolved_edges[out_idx].edge.to == corner_id {
            trim_from[out_idx]
        } else {
            trim_to[out_idx]
        };

        if !(tangent.is_finite()
            && tangent > 1e-6
            && tangent + other_trim_in < 0.98 * len1
            && tangent + other_trim_out < 0.98 * len2)
        {
            ignore_bend(format!(
                "Node {}: insufficient tangent length ({:.3} m needed) for bend radius {:.3} m; falling back to straight corner.",
                corner_id, tangent, radius
            ));
            continue;
        }

        // Build 8-chord circular arc from T1 (on incoming leg) to T2 (on outgoing leg).
        for idx in [in_idx, out_idx] {
            let id = resolved_edges[idx].edge.id;
            if net.stress_data.inline_components.contains_key(&id) {
                return Err(format!("E{id}: bend at N{corner_id} would trim a weighted inline component. Insert a straight tangent run."));
            }
        }
        let t1 = add3(p_v, scale3(u1, tangent));
        let t2 = add3(p_v, scale3(u2, tangent));
        let bisector = normalize3(add3(u1, u2));
        let center = add3(p_v, scale3(bisector, radius / (0.5 * theta).sin()));

        let r1 = sub3(t1, center);
        let r2 = sub3(t2, center);
        let e_r = normalize3(r1);
        let e_t_raw = sub3(r2, scale3(e_r, dot3(r2, e_r)));
        let e_t = normalize3(e_t_raw);

        let mut arc_node_ids = Vec::with_capacity(bend_chords + 1);
        for k in 0..=bend_chords {
            let pos = if k == 0 {
                t1
            } else if k == bend_chords {
                t2
            } else {
                let phi = deflection * (k as f64 / bend_chords as f64);
                add3(
                    center,
                    scale3(
                        add3(scale3(e_r, phi.cos()), scale3(e_t, phi.sin())),
                        radius,
                    ),
                )
            };
            let nid = next_node_id;
            next_node_id += 1;
            extra_nodes.push((nid, pos));
            arc_node_ids.push(nid);
        }

        trimmed_corners.insert(corner_id);
        bend_points.push((
            corner_id,
            [arc_node_ids[0], arc_node_ids[bend_chords / 2], arc_node_ids[bend_chords]],
        ));
        let t1_id = arc_node_ids[0];
        let t2_id = *arc_node_ids.last().unwrap();

        if resolved_edges[in_idx].edge.to == corner_id {
            trim_to[in_idx] = tangent;
            override_to[in_idx] = Some(t1_id);
        } else {
            trim_from[in_idx] = tangent;
            override_from[in_idx] = Some(t1_id);
        }
        if resolved_edges[out_idx].edge.from == corner_id {
            trim_from[out_idx] = tangent;
            override_from[out_idx] = Some(t2_id);
        } else {
            trim_to[out_idx] = tangent;
            override_to[out_idx] = Some(t2_id);
        }

        let re_in = &resolved_edges[in_idx];
        let rigid_ends: Vec<(NodeId, EdgeId)> = [(far_in, len1), (far_out, len2)]
            .into_iter()
            .filter_map(|(far, len)| {
                rigid_at_bend_end(&resolved_edges, &node_edges, far, len - tangent, re_in.dims)
                    .map(|rigid| (far, rigid))
            })
            .collect();
        let declared = opts
            .flanged_bend_ends
            .get(&re_in.edge.id)
            .map(|&n| (n, "declared in flanged_bend_ends"))
            .or(re_in.bend_flanged_ends.map(|n| (n, "declared by the imported bend record")));
        let flanged_ends = declared.map_or(rigid_ends.len() as u8, |(n, _)| n);
        let miter = match net.stress_data.miter_bends.get(&re_in.edge.id) {
            None => None,
            Some(m) if m.joints == 0 => {
                return Err(format!(
                    "Miter bend on edge {}: enter at least one miter joint",
                    re_in.edge.id
                ))
            }
            Some(m) => Some(miter_at_corner(
                m.joints,
                deflection,
                radius,
                re_in,
                corner_id,
                flanged_ends,
                &mut warnings,
            )),
        };
        let (k_flex, i_in, i_out) = match &miter {
            Some(m) => (m.factors.k, m.factors.i_in, m.factors.i_out),
            None => {
                let (k_flex, i_in, i_out) = bend_factors(
                    re_in.dims.od_m,
                    re_in.dims.wall_m,
                    radius,
                    re_in.pressure_pa / 1000.0,
                    re_in.mat.e_ambient(),
                    flanged_ends,
                )
                .map_or((1.0, 1.0, 1.0), |b| (b.k, b.i_in, b.i_out));
                (opts.bend_flexibility(k_flex, Some(deflection)), i_in, i_out)
            }
        };
        let k_flex = entered_bend_k(re_in, k_flex, corner_id, &mut warnings);
        let c_applied = miter
            .as_ref()
            .is_none_or(|m| m.factors.spacing_kind == MiterSpacingKind::CloselySpaced);
        if flanged_ends > 0 && !c_applied {
            warnings.push(format!(
                "Miter bend at node {} (edge {}): {} flanged end(s) found, but B31J-2017 Table 1-1 cites Note (2) for closely spaced miters only (item 1.2); the widely spaced factors (item 1.3) take no factor c.",
                corner_id, re_in.edge.id, flanged_ends
            ));
        } else if flanged_ends > 0 {
            let source = match declared {
                Some((_, how)) => how.to_string(),
                None => rigid_ends
                    .iter()
                    .map(|(far, rigid)| format!("edge {rigid} at node {far}"))
                    .collect::<Vec<_>>()
                    .join(", "),
            };
            warnings.push(format!(
                "Bend at node {} (edge {}): treated as flanged on {} end(s) ({}); B31J-2017 Table 1-1 Note (2) factor c applied to k, i_i and i_o.",
                corner_id, re_in.edge.id, flanged_ends, source
            ));
        }
        edge_bend_factors[in_idx] = (k_flex, i_in, i_out);
        edge_sif_source[in_idx] = match &miter {
            Some(m) => SifSource::Miter {
                joints: m.joints,
                closely_spaced: m.factors.spacing_kind == MiterSpacingKind::CloselySpaced,
                flanged_ends: if c_applied { flanged_ends } else { 0 },
            },
            None => SifSource::Bend { flanged_ends },
        };
        accepted_bend_radii[in_idx] = Some(radius);
        edge_miters[in_idx] = miter.map(|m| MiterMeta {
            joints: m.joints,
            cut_angle_rad: m.cut_angle_rad,
            effective_radius_m: radius,
        });

        accepted_bends.push(AcceptedBend {
            incoming_edge_idx: in_idx,
            arc_node_ids,
            k_flex,
            i_in,
            i_out,
            normal: cross3(e_r, e_t),
        });
    }

    // An imported edge can be just one chord of a longer bend. Its
    // endpoints are physical stations and its angle field describes the
    // whole bend. Derive the angle of this piece from its chord and radius.
    let mut arc_pieces = HashMap::new();
    if turning {
        for (idx, re) in resolved_edges.iter().enumerate() {
            let Some(arc) = net.stress_data.sections.get(&re.edge.id).and_then(|s| s.bend_arc) else { continue };
            if override_from[idx].is_some() || override_to[idx].is_some() {
                return Err(format!("E{}: imported bend chord also trimmed by a bend", re.edge.id));
            }
            let start = node_map[&re.edge.from].position;
            let end = node_map[&re.edge.to].position;
            let chord = sub3(end, start);
            let length = norm3(chord);
            // CII stations round each coordinate to the nearest micrometre.
            // Test distances before normalization. Two rounded endpoints can
            // change the chord vector by up to sqrt(3) micrometres.
            let tol_m = 3_f64.sqrt() * 1e-6 + length * 1e-10;
            let diameter = 2. * arc.radius_m;
            if !(length > tol_m && diameter.is_finite() && diameter > tol_m
                && length <= diameter + tol_m
                && (norm3(arc.normal) - 1.).abs() < 1e-6
                && dot3(chord, arc.normal).abs() <= tol_m) {
                return Err(format!("E{}: invalid bend radius, chord or oriented normal", re.edge.id));
            }
            let unit = scale3(chord, 1. / length);
            let angle = 2. * (length / diameter).min(1.).asin();
            let whole = arc.angle_rad.unwrap_or(angle);
            // The chord bound stays well-conditioned near a semicircle.
            if !(whole > 0. && whole <= PI + 1e-6
                && length <= diameter * (0.5 * whole.min(PI)).sin() + tol_m) {
                return Err(format!("E{}: inconsistent bend angle", re.edge.id));
            }
            let parts = ((bend_chords as f64 * angle / whole - 1e-8).ceil() as usize).clamp(2, bend_chords);
            let side = normalize3(cross3(arc.normal, unit));
            let mid = scale3(add3(start, end), 0.5);
            let mut ids = vec![re.edge.from];
            for k in 1..parts {
                let t = (k as f64 / parts as f64 - 0.5) * angle;
                let x = arc.radius_m * t.sin();
                // Difference of cosines in a stable form for short arcs.
                let y = -2. * arc.radius_m * (0.25 * angle + 0.5 * t).sin() * (0.25 * angle - 0.5 * t).sin();
                extra_nodes.push((next_node_id, add3(mid, add3(scale3(unit, x), scale3(side, y)))));
                ids.push(next_node_id);
                next_node_id += 1;
            }
            ids.push(re.edge.to);
            arc_pieces.insert(idx, ids);
        }
    }

    // Build solver node map.
    let mut solver_nodes: HashMap<String, SolverNode3D> = HashMap::new();
    let mut node_coords: HashMap<usize, Vec3> = HashMap::new();
    for (&nid, &n) in &node_map {
        if trimmed_corners.contains(&nid) {
            continue;
        }
        solver_nodes.insert(
            nid.to_string(),
            SolverNode3D {
                id: nid,
                x: n.position[0],
                y: n.position[1],
                z: n.position[2],
            },
        );
        node_coords.insert(nid, n.position);
    }
    for &(nid, pos) in &extra_nodes {
        solver_nodes.insert(
            nid.to_string(),
            SolverNode3D {
                id: nid,
                x: pos[0],
                y: pos[1],
                z: pos[2],
            },
        );
        node_coords.insert(nid, pos);
    }

    // Emit solver frame elements and loads.
    let mut solver_elements: HashMap<String, SolverElement3D> = HashMap::new();
    let mut sus_loads: Vec<SolverLoad3D> = Vec::new();
    let mut ope_loads: Vec<SolverLoad3D> = Vec::new();
    let mut dead_loads: Vec<SolverLoad3D> = Vec::new();
    let mut compiled_elements: Vec<CompiledElementMeta> = Vec::new();
    let mut pipe_legs: Vec<PipeLeg> = Vec::new();
    let mut elem_fitting_pipe: HashMap<usize, FittingPipe> = HashMap::new();
    let mut rigid_elem_ids: Vec<usize> = Vec::new();
    // B31J bend flexibility factor per frame element, applied to the element's section
    // (iy/k, iz/k) after the support penalties are computed (see `apply_flexibility_sections`).
    let mut elem_flexibility: Vec<(usize, f64)> = Vec::new();
    let mut next_elem_id: usize = 1;

    let mut push_element = |node_i: usize,
                            node_j: usize,
                            re: &EdgeResolved<'_>,
                            bend: Option<&AcceptedBend>| {
        let elem_id = next_elem_id;
        next_elem_id += 1;
        let (i_in, i_out) = bend.map_or((1.0, 1.0), |b| (b.i_in, b.i_out));
        let in_plane = bend.map(|b| {
            let ex = normalize3(sub3(node_coords[&node_j], node_coords[&node_i]));
            let (ey, ez) = default_local_yz(ex);
            [dot3(b.normal, ey), dot3(b.normal, ez)]
        });

        solver_elements.insert(
            elem_id.to_string(),
            SolverElement3D {
                id: elem_id,
                elem_type: "frame".into(),
                node_i,
                node_j,
                material_id: re.mat_id,
                section_id: re.sec_id,
                release_my_start: false,
                release_my_end: false,
                release_mz_start: false,
                release_mz_end: false,
                release_t_start: false,
                release_t_end: false,
                local_yx: None,
                local_yy: None,
                local_yz: None,
                roll_angle: None,
            },
        );
        if let Some(b) = bend {
            elem_flexibility.push((elem_id, b.k_flex));
        }

        if re.is_rigid && !re.imported_rigid && bend.is_none() {
            rigid_elem_ids.push(elem_id);
        }

        pipe_legs.push(PipeLeg {
            id: elem_id,
            node_i,
            node_j,
            od: Some(re.dims.od_m),
            wall: Some(re.dims.wall_m),
            rolled: false,
            rigid: re.is_rigid,
            bend_radius: bend.and(re.bend_radius_m),
        });
        elem_fitting_pipe.insert(
            elem_id,
            FittingPipe {
                e_mpa: re.e_mpa,
                i_m4: re.dims.moment_of_inertia_m4,
                d_mean_m: re.dims.od_m - re.dims.wall_m,
            },
        );

        // Gravity distributed load in global -Z projected into the element's local axes.
        if re.weight_kn_m.abs() > 0.0 {
            let pi = node_coords[&node_i];
            let pj = node_coords[&node_j];
            let (ex, ey, ez) = compute_local_axes_3d(
                pi[0], pi[1], pi[2], pj[0], pj[1], pj[2], None, None, None, None, false,
            );
            let qx = -re.weight_kn_m * ex[2];
            let qy = -re.weight_kn_m * ey[2];
            let qz = -re.weight_kn_m * ez[2];
            let dload = SolverLoad3D::Distributed(SolverDistributedLoad3D {
                element_id: elem_id,
                q_xi: qx,
                q_xj: qx,
                q_yi: qy,
                q_yj: qy,
                q_zi: qz,
                q_zj: qz,
                a: None,
                b: None,
            });
            sus_loads.push(dload.clone());
            dead_loads.push(dload.clone());
            ope_loads.push(dload);
        }

        // Thermal load in OPE reproducing exact mat.thermal_strain(install, edge_t)
        // plus optional closed-end Bourdon pressure elongation strain.
        let mut eps_total = re.thermal_strain.unwrap_or_else(|| re
            .mat
            .thermal_strain(net.install_temperature_c, re.temperature_c));
        if opts.enable_bourdon {
            let eps_pressure = bourdon_axial_strain(
                re.pressure_pa,
                re.dims.od_m,
                re.dims.wall_m,
                re.mat.e_ambient(),
                re.mat.nu,
            );
            eps_total += eps_pressure;
            // The sustained state carries the same pressure, so it stretches the same way:
            // pressure is a sustained load (ASME B31.3 §319.2.3(a)), not one of the
            // displacement strains of §319.2.1(d) (thermal, reaction and imposed
            // displacements), and its elongation must cancel out of the range OPE − SUS.
            if eps_pressure.abs() > 1e-15 {
                let (alpha_ref, dt_uniform) = thermal_alpha_dt(eps_pressure, 0.0);
                sus_loads.push(SolverLoad3D::Thermal(SolverThermalLoad3D {
                    element_id: elem_id,
                    dt_uniform,
                    dt_gradient_y: 0.0,
                    dt_gradient_z: 0.0,
                    alpha: Some(alpha_ref),
                    depth_y: None,
                    depth_z: None,
                }));
            }
        }
        if eps_total.abs() > 1e-15 {
            let (alpha_ref, dt_uniform) = thermal_alpha_dt(
                eps_total,
                re.temperature_c - net.install_temperature_c,
            );
            ope_loads.push(SolverLoad3D::Thermal(SolverThermalLoad3D {
                element_id: elem_id,
                dt_uniform,
                dt_gradient_y: 0.0,
                dt_gradient_z: 0.0,
                alpha: Some(alpha_ref),
                depth_y: None,
                depth_z: None,
            }));
        }

        compiled_elements.push(CompiledElementMeta {
            solver_element_id: elem_id,
            edge_id: re.edge.id,
            i_in,
            i_out,
            i_in_start: i_in,
            i_out_start: i_out,
            i_t_start: 1.0,
            i_in_end: i_in,
            i_out_end: i_out,
            i_t_end: 1.0,
            is_bend: bend.is_some(),
            in_plane_start: in_plane,
            in_plane_end: in_plane,
        });
    };

    // Straight segments for each piping edge.
    for (idx, re) in resolved_edges.iter().enumerate() {
        let ni = override_from[idx].unwrap_or(re.edge.from);
        let nj = override_to[idx].unwrap_or(re.edge.to);
        let arc = net
            .stress_data
            .sections
            .get(&re.edge.id)
            .and_then(|s| s.bend_arc)
            .map(|arc| {
                let (k_flex, i_in, i_out) = resolved_bend_factors(re, arc.radius_m);
                let k_flex = opts.bend_flexibility(k_flex, arc.angle_rad);
                let k_flex = entered_bend_k(re, k_flex, re.edge.from, &mut warnings);
                edge_bend_factors[idx] = (k_flex, i_in, i_out);
                edge_sif_source[idx] = SifSource::Bend {
                    flanged_ends: re.bend_flanged_ends.unwrap_or(0),
                };
                accepted_bend_radii[idx] = Some(arc.radius_m);
                AcceptedBend {
                    incoming_edge_idx: idx,
                    arc_node_ids: Vec::new(),
                    k_flex,
                    i_in,
                    i_out,
                    normal: arc.normal,
                }
            });
        if let Some(ids) = arc_pieces.get(&idx) {
            for pair in ids.windows(2) {
                push_element(pair[0], pair[1], re, arc.as_ref());
            }
        } else {
            push_element(ni, nj, re, arc.as_ref());
        }
    }

    // Circular bend arcs with B31J flexibility_factor and SIFs.
    for bend in &accepted_bends {
        let re = &resolved_edges[bend.incoming_edge_idx];
        for seg in 0..bend_chords {
            push_element(
                bend.arc_node_ids[seg],
                bend.arc_node_ids[seg + 1],
                re,
                Some(bend),
            );
        }
    }

    // B31J tee & reducer auto-detection: per-end SIFs and branch rotational flexibility springs.
    let mut tees = Vec::new();
    let mut unverified_sif_nodes = BTreeSet::new();
    for (&node_id, kind) in &net.stress_data.pending_branch_sifs {
        if !net.nodes.iter().any(|node| node.id == node_id) {
            return Err(format!(
                "Unresolved branch SIF refers to missing node N{node_id}."
            ));
        }
        unverified_sif_nodes.insert(node_id);
        let basis = if opts.review_geometry.run_only.contains_key(&node_id) {
            "Run factors from the supplied outlet geometry are a sensitivity only."
        } else {
            "No branch factor was inferred from the declaration."
        };
        warnings.push(format!(
            "Node {node_id}: imported {kind:?} without a modeled branch pipe. {basis} Verify the fitting geometry and stress factors before sign-off."
        ));
    }
    let mut fitting_specs: Vec<FittingSpec> = Vec::new();
    let mut edge_idx_by_id: HashMap<EdgeId, usize> = HashMap::with_capacity(resolved_edges.len());
    for (idx, re) in resolved_edges.iter().enumerate() {
        edge_idx_by_id.insert(re.edge.id, idx);
    }
    // A declared radius can fall back to a straight corner. Check the geometry
    // actually compiled, including physical chords of imported bends.
    let require_bend = |id: EdgeId, field: &str| -> Result<(), String> {
        let Some(&idx) = edge_idx_by_id.get(&id) else {
            return Err(format!("{field} references unknown edge E{id}"));
        };
        if accepted_bend_radii[idx].is_none() {
            return Err(format!("E{id}: {field} requires a modeled bend on this edge"));
        }
        Ok(())
    };
    for &id in opts.flanged_bend_ends.keys() {
        require_bend(id, "flangedBendEnds")?;
    }
    for (&id, section) in &net.stress_data.sections {
        if section.bend_flanged_ends > 0 {
            require_bend(id, "section bendFlangedEnds")?;
        }
    }
    if opts.enable_tee_fittings {
        let node_coords_btree: BTreeMap<usize, [f64; 3]> =
            node_coords.iter().map(|(&k, &v)| (k, v)).collect();
        let mut branches = opts.branch_specs.clone();
        for (&node_id, &branch_type) in &net.stress_data.branches {
            if !opts.branch_specs.iter().any(|spec| spec.node_id == node_id) {
                branches.push(BranchSpec {
                    node_id,
                    branch_type,
                    geometry: Default::default(),
                });
            }
        }
        let mut junctions = pipe_junctions(&pipe_legs, &node_coords_btree, &branches);
        for &id in opts.review_geometry.reducers.keys() {
            if !junctions.iter().any(|j| matches!(j, Junction::Reducer { node_id, .. } if *node_id == id)) {
                return Err(format!("Reported reducer at N{id} has no matching junction."));
            }
        }
        tees = junctions
            .iter()
            .filter(|j| matches!(j, Junction::Tee { .. }))
            .copied()
            .collect();

        for (node_id, issue) in note7_issues(&pipe_legs, &node_coords_btree, &junctions) {
            unverified_sif_nodes.insert(node_id);
            warnings.push(match issue {
                Note7Issue::RunNotMaintained => format!(
                    "Node {node_id}: the run pipe changes diameter or wall within two run diameters of the branch, outside ASME B31J-2017 Table 1-1 Note (7)(e); the branch factors are applied but are not validated for this geometry."
                ),
                Note7Issue::NotABranchConnection => format!(
                    "Node {node_id}: three or more pipes meet but not as a branch connection covered by ASME B31J-2017 Table 1-1 (run collinear, branch within 5 deg of normal, Note (7)(a)); no branch SIF is applied. A lateral or other intersection needs a SIF from the designer (B31.3 §319.3.6)."
                ),
            });
        }

        // Keep all declared tees and reducers in a plain-junction sensitivity.
        for &id in &opts.review_geometry.plain {
            let count = junctions.len();
            junctions.retain(|j| !matches!(j, Junction::Tee { node_id, branch_type: None, .. } if *node_id == id));
            if junctions.len() + 1 != count {
                return Err(format!("No unique undeclared tee at N{id}."));
            }
            tees.retain(|j| !matches!(j, Junction::Tee { node_id, .. } if *node_id == id));
        }
        if !junctions.is_empty() || !opts.review_geometry.run_only.is_empty() {
            let mut sif_summary = junction_sifs_with_geometry(
                &pipe_legs, &junctions, Some(&node_coords_btree), &opts.review_geometry.reducers,
            );
            // The source report can describe a welded-on fitting without a
            // modeled branch. Bound both bending directions by the larger
            // run factor. Do not fabricate a third pipe, normal or spring.
            for (&id, factors) in &opts.review_geometry.run_only {
                let i = factors.i_in.max(factors.i_out);
                let mut count = 0;
                for leg in pipe_legs.iter().filter(|l| l.node_i == id || l.node_j == id) {
                    let ends = sif_summary.by_end.entry(leg.id).or_default();
                    let end = if leg.node_i == id { &mut ends.i } else { &mut ends.j };
                    if end.is_some() || leg.rigid {
                        return Err(format!("Conflicting fitting at N{id}."));
                    }
                    *end = Some(crate::tees::EndSif {
                        i, i_in: i, i_out: i, i_t: factors.i_t,
                        i_sustained: (0.75*i).max(1.), source: EndSifSource::TeeRun, in_plane: None,
                    });
                    count += 1;
                }
                if count != 2 { return Err(format!("Expected two pipe ends at N{id}.")); }
                unverified_sif_nodes.insert(id);
            }
            for oor in &sif_summary.out_of_range {
                unverified_sif_nodes.insert(oor.node_id);
                warnings.push(format!(
                    "Node {}: B31J junction geometry outside formula limits ({:?}); default SIF = 1.0 applied.",
                    oor.node_id, oor.limit
                ));
            }
            for &nid in &sif_summary.undeclared {
                warnings.push(format!(
                    "Node {}: the branch connection is not declared, so it is evaluated conservatively as a fabricated tee (ASME B31J Table 1-1, Note (7)).",
                    nid
                ));
            }

            let member_nodes: HashMap<usize, (usize, usize)> =
                pipe_legs.iter().map(|l| (l.id, (l.node_i, l.node_j))).collect();
            for em in &mut compiled_elements {
                if let Some(end_sifs) = sif_summary.by_end.get(&em.solver_element_id) {
                    if let Some(si) = end_sifs.i {
                        em.i_in_start = em.i_in_start.max(si.i_in);
                        em.i_out_start = em.i_out_start.max(si.i_out);
                        em.i_t_start = em.i_t_start.max(si.i_t);
                        em.in_plane_start = si.in_plane.or(em.in_plane_start);
                    }
                    if let Some(sj) = end_sifs.j {
                        em.i_in_end = em.i_in_end.max(sj.i_in);
                        em.i_out_end = em.i_out_end.max(sj.i_out);
                        em.i_t_end = em.i_t_end.max(sj.i_t);
                        em.in_plane_end = sj.in_plane.or(em.in_plane_end);
                    }
                    em.i_in = em.i_in_start.max(em.i_in_end);
                    em.i_out = em.i_out_start.max(em.i_out_end);

                    if let Some(&edge_idx) = edge_idx_by_id.get(&em.edge_id) {
                        let (k_f, i_in_e, i_out_e) = edge_bend_factors[edge_idx];
                        // The junction SIF that exceeds the edge's own names the source.
                        let current = i_in_e.max(i_out_e);
                        let ends = [(end_sifs.i, true), (end_sifs.j, false)];
                        let governing = ends
                            .iter()
                            .filter_map(|&(sif, start)| sif.map(|s| (s, start)))
                            .filter(|(s, _)| s.i_in.max(s.i_out) > current)
                            .max_by(|a, b| a.0.i.total_cmp(&b.0.i));
                        if let Some((sif, start)) = governing {
                            let node = member_nodes
                                .get(&em.solver_element_id)
                                .map(|&(ni, nj)| if start { ni } else { nj });
                            if let Some(node_id) = node {
                                edge_sif_source[edge_idx] = junction_sif_source(sif.source, node_id, &junctions);
                            }
                        }
                        edge_bend_factors[edge_idx] =
                            (k_f, i_in_e.max(em.i_in), i_out_e.max(em.i_out));
                    }
                }
            }

            let node_fittings = tee_branch_fittings(&pipe_legs, &junctions, Some(&node_coords_btree));
            for nf in &node_fittings {
                if let Some(em) = compiled_elements
                    .iter()
                    .find(|m| m.solver_element_id == nf.element_id)
                {
                    if let Some(&edge_idx) = edge_idx_by_id.get(&em.edge_id) {
                        let (k_f, i_in_e, i_out_e) = edge_bend_factors[edge_idx];
                        edge_bend_factors[edge_idx] = (k_f.max(nf.k_in), i_in_e, i_out_e);
                    }
                }
            }
            let translation = fittings_of(&node_fittings, |eid| elem_fitting_pipe.get(&eid).copied());
            for f in translation.fittings.iter().filter(|f| f.axes.is_none()) {
                warnings.push(format!(
                    "Node {}: B31J branch plane is undefined; its branch flexibility uses k_ib about every axis instead of k_ib, k_ob and k_tb in their directions.",
                    f.node_id
                ));
            }
            fitting_specs = translation.fittings;
        }
    }

    // Pipe joints declared at nodes (ASME B31J-2017 Table 1-1 items 4.7, 4.8 and 5.1): the
    // joint's SIF on every pipe end meeting there. A rigid element carries no stress check.
    if !net.stress_data.joints.is_empty() {
        let leg_ends: HashMap<usize, (usize, usize, bool)> = pipe_legs
            .iter()
            .map(|l| (l.id, (l.node_i, l.node_j, l.rigid)))
            .collect();
        for em in &mut compiled_elements {
            let Some(&(ni, nj, rigid)) = leg_ends.get(&em.solver_element_id) else {
                continue;
            };
            if rigid {
                continue;
            }
            for (node, start) in [(ni, true), (nj, false)] {
                let Some(&joint) = net.stress_data.joints.get(&node) else {
                    continue;
                };
                let i = crate::flanges::pipe_joint_sif(joint);
                let (i_in, i_out, i_t) = if start {
                    (&mut em.i_in_start, &mut em.i_out_start, &mut em.i_t_start)
                } else {
                    (&mut em.i_in_end, &mut em.i_out_end, &mut em.i_t_end)
                };
                *i_in = i_in.max(i);
                *i_out = i_out.max(i);
                *i_t = i_t.max(i);
                em.i_in = em.i_in_start.max(em.i_in_end);
                em.i_out = em.i_out_start.max(em.i_out_end);
                if let Some(&edge_idx) = edge_idx_by_id.get(&em.edge_id) {
                    let (k_f, i_in_e, i_out_e) = edge_bend_factors[edge_idx];
                    if i > i_in_e.max(i_out_e) {
                        edge_sif_source[edge_idx] = SifSource::Flange { node_id: node };
                    }
                    edge_bend_factors[edge_idx] = (k_f, i_in_e.max(em.i_in), i_out_e.max(em.i_out));
                }
            }
        }
    }

    // External nodal loads on remaining pipe nodes.
    for (&nid, &n) in &node_map {
        if trimmed_corners.contains(&nid) {
            continue;
        }
        if let Some([fx, fy, fz, mx, my, mz]) = n.external_load_kn {
            if fx != 0.0 || fy != 0.0 || fz != 0.0 || mx != 0.0 || my != 0.0 || mz != 0.0 {
                let nload = SolverLoad3D::Nodal(SolverNodalLoad3D {
                    node_id: nid,
                    fx,
                    fy,
                    fz,
                    mx,
                    my,
                    mz,
                    bw: None,
                });
                sus_loads.push(nload.clone());
                ope_loads.push(nload);
            }
        }
    }

    if let Some(case) = stress_case {
        for (&node_id, &[fx, fy, fz, mx, my, mz]) in &case.loads {
            if node_map.contains_key(&node_id) {
                ope_loads.push(SolverLoad3D::Nodal(SolverNodalLoad3D {
                    node_id,
                    fx,
                    fy,
                    fz,
                    mx,
                    my,
                    mz,
                    bw: None,
                }));
            }
        }
    }

    // Support compilation: linear vs nonlinear contact path.
    // Translations of directional supports that act one way (see `one_way_dofs`).
    let one_way_of = |n: &PipingNode| -> Option<[i8; 3]> {
        matches!(n.support, SupportKind::Flexible { .. })
            .then(|| net.stress_data.one_way_dofs.get(&n.id).copied())
            .flatten()
            .filter(|dofs| dofs.iter().any(|&d| d != 0))
    };
    let has_contact_support = node_map.values().any(|n| {
        !trimmed_corners.contains(&n.id)
            && (matches!(
                n.support,
                SupportKind::Rest { .. } | SupportKind::Guide { .. } | SupportKind::LineStop { .. }
            ) || one_way_of(n).is_some())
    });
    let use_nonlinear_contact = opts.use_nonlinear_contact && has_contact_support;

    // Precompute reaction modulus ratio Em / Ea for each supported pipe node.
    let mut node_modulus_ratio: BTreeMap<NodeId, f64> = BTreeMap::new();
    let mut supported_pipe_nodes: BTreeSet<NodeId> = BTreeSet::new();
    for (&nid, &n) in &node_map {
        if trimmed_corners.contains(&nid) || matches!(n.support, SupportKind::Free) {
            continue;
        }
        supported_pipe_nodes.insert(nid);
        let ratio = node_edges
            .get(&nid)
            .and_then(|idxs| idxs.first())
            .map(|&idx| {
                let re = &resolved_edges[idx];
                let ea = re.mat.e_ambient();
                let em = re.mat.modulus_mpa(re.temperature_c);
                // Under `operating_moduli` the solve already runs at E_m.
                if ea > 0.0 && !opts.uses_operating_moduli() { em / ea } else { 1.0 }
            })
            .unwrap_or(1.0);
        node_modulus_ratio.insert(nid, ratio);
    }

    // Precompute penalty stiffnesses for contact supports (matching Stabileo supports.ts).
    let penalties = if use_nonlinear_contact {
        compute_support_penalties(
            &supported_pipe_nodes,
            &solver_elements,
            &node_coords,
            &solver_materials,
            &solver_sections,
        )
    } else {
        BTreeMap::new()
    };

    let mut sus_supports: HashMap<String, SolverSupport3D> = HashMap::new();
    let mut ope_supports: HashMap<String, SolverSupport3D> = HashMap::new();
    let mut gap_elements: Vec<GapElement> = Vec::new();
    let mut axial_stop_faces = BTreeMap::new();
    let mut ground_to_pipe: HashMap<usize, NodeId> = HashMap::new();
    let mut next_support_id: usize = 1;
    let mut next_gap_id: usize = 1;
    let mut vertical_bearings: Vec<NodeId> = Vec::new();
    let mut spring_preloads: BTreeMap<NodeId, f64> = BTreeMap::new();

    for (&nid, &n) in &node_map {
        if trimmed_corners.contains(&nid) {
            continue;
        }
        let movement = stress_case.and_then(|case| case.movement(nid));
        let imposed = n.imposed_displacement_m.filter(|_| movement.is_none());
        let one_way = one_way_of(n).filter(|_| use_nonlinear_contact);
        match n.support {
            SupportKind::Rest { .. } => vertical_bearings.push(n.id),
            SupportKind::Flexible { .. } if one_way.is_some_and(|d| d[2] == 1) => {
                vertical_bearings.push(n.id)
            }
            SupportKind::Guide { .. } | SupportKind::LineStop { .. } => {
                let run = pipe_run_direction(nid, &node_edges, &resolved_edges, &node_map);
                if run[2].abs() <= 0.95 {
                    vertical_bearings.push(n.id);
                }
            }
            _ => {}
        }
        match n.support {
            SupportKind::Free => {}
            SupportKind::Anchor => {
                let sid = next_support_id;
                next_support_id += 1;
                let base = plain_support(nid, [true; 6]);
                sus_supports.insert(sid.to_string(), base.clone());
                let ope = match movement {
                    Some(movement) => with_case_movement(base, movement),
                    None => with_imposed_disp(base, imposed),
                };
                ope_supports.insert(sid.to_string(), ope);
            }
            SupportKind::Spring {
                rate_kn_m,
                cold_load_kn,
            } => {
                let sid = next_support_id;
                next_support_id += 1;
                let mut sup = plain_support(nid, [false; 6]);
                sup.kz = Some(rate_kn_m.max(1e-6));
                sus_supports.insert(sid.to_string(), sup.clone());
                ope_supports.insert(sid.to_string(), sup);
                // Preset: the hanger pushes the pipe up with its cold load at the modelled
                // (installed) position, and the stiffness above takes `-k·uz` off it, so the
                // hanger force is `cold_load_kn - k·uz` in every case solved on this model.
                // The engine reports only the stiffness part as a reaction; the preset is added
                // back to the reported support force from `spring_preloads`.
                if let Some(preset) = cold_load_kn.filter(|c| c.is_finite() && *c != 0.0) {
                    let nload = SolverLoad3D::Nodal(SolverNodalLoad3D {
                        node_id: nid,
                        fx: 0.0,
                        fy: 0.0,
                        fz: preset,
                        mx: 0.0,
                        my: 0.0,
                        mz: 0.0,
                        bw: None,
                    });
                    sus_loads.push(nload.clone());
                    dead_loads.push(nload.clone());
                    if !ope_without_preset {
                        ope_loads.push(nload);
                    }
                    spring_preloads.insert(nid, preset);
                }
            }
            SupportKind::Flexible {
                k_trans_kn_m,
                k_rot_knm_rad,
            } => {
                let sid = next_support_id;
                next_support_id += 1;
                // One-way translations become contact gaps below; the support keeps the rest.
                let one_way = one_way.unwrap_or([0; 3]);
                let two_way = |j: usize, k: f64| (k > 0.0 && one_way[j] == 0).then_some(k);
                let mut sup = plain_support(nid, [false; 6]);
                sup.kx = two_way(0, k_trans_kn_m[0]);
                sup.ky = two_way(1, k_trans_kn_m[1]);
                sup.kz = two_way(2, k_trans_kn_m[2]);
                sup.krx = (k_rot_knm_rad[0] > 0.0).then_some(k_rot_knm_rad[0]);
                sup.kry = (k_rot_knm_rad[1] > 0.0).then_some(k_rot_knm_rad[1]);
                sup.krz = (k_rot_knm_rad[2] > 0.0).then_some(k_rot_knm_rad[2]);
                if let Some(fixed) = net.stress_data.fixed_dofs.get(&nid) {
                    let fixed: [bool; 6] =
                        std::array::from_fn(|k| fixed[k] && (k >= 3 || one_way[k] == 0));
                    sup = with_case_movement(sup, fixed.map(|b| b.then_some(0.0)));
                }
                if one_way.iter().any(|&d| d != 0) {
                    let ground_id = next_node_id;
                    next_node_id += 1;
                    solver_nodes.insert(
                        ground_id.to_string(),
                        SolverNode3D {
                            id: ground_id,
                            x: n.position[0],
                            y: n.position[1],
                            z: n.position[2],
                        },
                    );
                    let gsid = next_support_id;
                    next_support_id += 1;
                    let g_sup = plain_support(ground_id, [true; 6]);
                    sus_supports.insert(gsid.to_string(), g_sup.clone());
                    ope_supports.insert(gsid.to_string(), with_imposed_disp(g_sup, imposed));
                    ground_to_pipe.insert(ground_id, nid);
                    let penalty = penalties.get(&nid).copied().unwrap_or(1e6);
                    for (j, &sign) in one_way.iter().enumerate().filter(|(_, &d)| d != 0) {
                        let axis = |k: usize| -> [f64; 3] { std::array::from_fn(|i| f64::from(u8::from(i == k))) };
                        let normal = axis(j).map(|v| v * f64::from(sign));
                        // At a branch the averaged run can hide an axial component.
                        // A pure transverse bearing on every adjoining run is exempt.
                        if node_edges.get(&nid).into_iter().flatten().any(|&i| {
                            let edge = resolved_edges[i].edge;
                            let dir = normalize3(sub3(node_map[&edge.to].position, node_map[&edge.from].position));
                            dir[j].abs() > 1e-9
                        }) {
                            axial_stop_faces.insert(next_gap_id, nid);
                        }
                        gap_elements.push(GapElement {
                            id: next_gap_id,
                            node_i: ground_id,
                            node_j: nid,
                            direction: j,
                            initial_gap: 0.0,
                            stiffness: penalty,
                            friction: None,
                            friction_direction: None,
                            friction_direction_2: None,
                            friction_coefficient: None,
                            frame: Some([normal, axis((j + 1) % 3), axis((j + 2) % 3)]),
                        });
                        next_gap_id += 1;
                    }
                }
                let (sus, ope) = match movement {
                    Some(values) => (
                        with_case_movement(sup.clone(), values.map(|v| v.map(|_| 0.0))),
                        with_case_movement(sup, values),
                    ),
                    None => (sup.clone(), with_imposed_disp(sup, imposed)),
                };
                sus_supports.insert(sid.to_string(), sus);
                ope_supports.insert(sid.to_string(), ope);
            }
            SupportKind::Rest { friction } => {
                if use_nonlinear_contact {
                    let ground_id = next_node_id;
                    next_node_id += 1;
                    solver_nodes.insert(
                        ground_id.to_string(),
                        SolverNode3D {
                            id: ground_id,
                            x: n.position[0],
                            y: n.position[1],
                            z: n.position[2],
                        },
                    );
                    let sid = next_support_id;
                    next_support_id += 1;
                    let g_sup = plain_support(ground_id, [true; 6]);
                    sus_supports.insert(sid.to_string(), g_sup.clone());
                    ope_supports.insert(sid.to_string(), with_imposed_disp(g_sup, imposed));
                    ground_to_pipe.insert(ground_id, nid);

                    let penalty = penalties.get(&nid).copied().unwrap_or(1e6);
                    let mu = (friction > 0.0).then_some(friction);
                    gap_elements.push(GapElement {
                        id: next_gap_id,
                        node_i: ground_id,
                        node_j: nid,
                        direction: 2,
                        initial_gap: 0.0,
                        stiffness: penalty,
                        friction: None,
                        friction_direction: mu.map(|_| 0),
                        friction_direction_2: mu.map(|_| 1),
                        friction_coefficient: mu,
                        frame: None,
                    });
                    next_gap_id += 1;
                } else {
                    let sid = next_support_id;
                    next_support_id += 1;
                    let base = plain_support(nid, [false, false, true, false, false, false]);
                    sus_supports.insert(sid.to_string(), base.clone());
                    ope_supports.insert(sid.to_string(), with_imposed_disp(base, imposed));
                }
            }
            SupportKind::Guide {
                clearance_m,
                friction,
            } => {
                let run = pipe_run_direction(nid, &node_edges, &resolved_edges, &node_map);
                let is_riser = run[2].abs() > 0.95;
                let stop = net.stress_data.guide_stops.get(&nid).copied();
                if use_nonlinear_contact {
                    let ground_id = next_node_id;
                    next_node_id += 1;
                    solver_nodes.insert(
                        ground_id.to_string(),
                        SolverNode3D {
                            id: ground_id,
                            x: n.position[0],
                            y: n.position[1],
                            z: n.position[2],
                        },
                    );
                    let sid = next_support_id;
                    next_support_id += 1;
                    let g_sup = plain_support(ground_id, [true; 6]);
                    sus_supports.insert(sid.to_string(), g_sup.clone());
                    ope_supports.insert(sid.to_string(), with_imposed_disp(g_sup, imposed));
                    ground_to_pipe.insert(ground_id, nid);

                    let penalty = penalties.get(&nid).copied().unwrap_or(1e6);
                    let clearance = clearance_m.max(0.0);
                    let mu = (friction > 0.0).then_some(friction);

                    if is_riser {
                        let sides: [([f64; 3], [f64; 3], usize); 4] = [
                            ([1.0, 0.0, 0.0], [0.0, 1.0, 0.0], 0),
                            ([-1.0, 0.0, 0.0], [0.0, 1.0, 0.0], 0),
                            ([0.0, 1.0, 0.0], [1.0, 0.0, 0.0], 1),
                            ([0.0, -1.0, 0.0], [1.0, 0.0, 0.0], 1),
                        ];
                        for (normal, across, dir) in sides {
                            gap_elements.push(GapElement {
                                id: next_gap_id,
                                node_i: ground_id,
                                node_j: nid,
                                direction: dir,
                                initial_gap: clearance,
                                stiffness: penalty,
                                friction: None,
                                friction_direction: None,
                                friction_direction_2: None,
                                friction_coefficient: mu,
                                frame: Some([normal, [0.0, 0.0, 1.0], across]),
                            });
                            next_gap_id += 1;
                        }
                    } else {
                        let (h_run, lat) = horizontal_run_and_lateral(run);
                        let up = [0.0, 0.0, 1.0];
                        let lat_dir = nearest_horizontal_axis(lat);
                        // Vertical rest bearing with 2-way Coulomb friction.
                        gap_elements.push(GapElement {
                            id: next_gap_id,
                            node_i: ground_id,
                            node_j: nid,
                            direction: 2,
                            initial_gap: 0.0,
                            stiffness: penalty,
                            friction: None,
                            friction_direction: None,
                            friction_direction_2: None,
                            friction_coefficient: mu,
                            frame: Some([up, h_run, lat]),
                        });
                        next_gap_id += 1;
                        // Two opposing lateral guide stops with clearance.
                        for side in [lat, neg3(lat)] {
                            gap_elements.push(GapElement {
                                id: next_gap_id,
                                node_i: ground_id,
                                node_j: nid,
                                direction: lat_dir,
                                initial_gap: clearance,
                                stiffness: penalty,
                                friction: None,
                                friction_direction: None,
                                friction_direction_2: None,
                                friction_coefficient: None,
                                frame: Some([side, h_run, up]),
                            });
                            next_gap_id += 1;
                        }
                    }
                    if let Some(clearance) = stop {
                        let (normal, lat, up, direction) = if is_riser {
                            ([0.0, 0.0, 1.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], 2)
                        } else {
                            let (along, lat) = horizontal_run_and_lateral(run);
                            (along, lat, [0.0, 0.0, 1.0], nearest_horizontal_axis(along))
                        };
                        for side in [normal, neg3(normal)] {
                            axial_stop_faces.insert(next_gap_id, nid);
                            gap_elements.push(GapElement {
                                id: next_gap_id,
                                node_i: ground_id,
                                node_j: nid,
                                direction,
                                initial_gap: clearance,
                                stiffness: penalty,
                                friction: None,
                                friction_direction: None,
                                friction_direction_2: None,
                                friction_coefficient: None,
                                frame: Some([side, lat, up]),
                            });
                            next_gap_id += 1;
                        }
                    }
                } else {
                    let sid = next_support_id;
                    next_support_id += 1;
                    let base = if stop.is_some() {
                        plain_support(nid, [true, true, true, false, false, false])
                    } else {
                        linear_guide_support(nid, run, is_riser)
                    };
                    sus_supports.insert(sid.to_string(), base.clone());
                    ope_supports.insert(sid.to_string(), with_imposed_disp(base, imposed));
                }
            }
            SupportKind::LineStop {
                clearance_m,
                friction,
            } => {
                let run = pipe_run_direction(nid, &node_edges, &resolved_edges, &node_map);
                let is_riser = run[2].abs() > 0.95;
                if use_nonlinear_contact {
                    let ground_id = next_node_id;
                    next_node_id += 1;
                    solver_nodes.insert(
                        ground_id.to_string(),
                        SolverNode3D {
                            id: ground_id,
                            x: n.position[0],
                            y: n.position[1],
                            z: n.position[2],
                        },
                    );
                    let sid = next_support_id;
                    next_support_id += 1;
                    let g_sup = plain_support(ground_id, [true; 6]);
                    sus_supports.insert(sid.to_string(), g_sup.clone());
                    ope_supports.insert(sid.to_string(), with_imposed_disp(g_sup, imposed));
                    ground_to_pipe.insert(ground_id, nid);

                    let penalty = penalties.get(&nid).copied().unwrap_or(1e6);
                    let entered = net.stress_data.line_stop_stiffness_kn_m.get(&nid).copied();
                    if let Some(k) = entered {
                        warnings.push(format!(
                            "N{nid}: both axial faces of the line stop use the entered stiffness {k} kN/m (lineStopStiffnessKnM). It is a user input that the program has not verified."
                        ));
                    }
                    let axial_stiffness = entered.unwrap_or(penalty);
                    let clearance = clearance_m.max(0.0);
                    let mu = (friction > 0.0).then_some(friction);

                    if is_riser {
                        for normal in [[0.0, 0.0, 1.0], [0.0, 0.0, -1.0]] {
                            axial_stop_faces.insert(next_gap_id, nid);
                            gap_elements.push(GapElement {
                                id: next_gap_id,
                                node_i: ground_id,
                                node_j: nid,
                                direction: 2,
                                initial_gap: clearance,
                                stiffness: axial_stiffness,
                                friction: None,
                                friction_direction: None,
                                friction_direction_2: None,
                                friction_coefficient: None,
                                frame: Some([normal, [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]]),
                            });
                            next_gap_id += 1;
                        }
                    } else {
                        let (h_run, lat) = horizontal_run_and_lateral(run);
                        let up = [0.0, 0.0, 1.0];
                        let run_dir = nearest_horizontal_axis(h_run);
                        // Vertical rest bearing with 2-way Coulomb friction.
                        gap_elements.push(GapElement {
                            id: next_gap_id,
                            node_i: ground_id,
                            node_j: nid,
                            direction: 2,
                            initial_gap: 0.0,
                            stiffness: penalty,
                            friction: None,
                            friction_direction: None,
                            friction_direction_2: None,
                            friction_coefficient: mu,
                            frame: Some([up, h_run, lat]),
                        });
                        next_gap_id += 1;
                        // Two opposing axial stops along the pipe run.
                        for along in [h_run, neg3(h_run)] {
                            axial_stop_faces.insert(next_gap_id, nid);
                            gap_elements.push(GapElement {
                                id: next_gap_id,
                                node_i: ground_id,
                                node_j: nid,
                                direction: run_dir,
                                initial_gap: clearance,
                                stiffness: axial_stiffness,
                                friction: None,
                                friction_direction: None,
                                friction_direction_2: None,
                                friction_coefficient: None,
                                frame: Some([along, lat, up]),
                            });
                            next_gap_id += 1;
                        }
                    }
                } else {
                    let sid = next_support_id;
                    next_support_id += 1;
                    let base = linear_linestop_support(nid, run, is_riser);
                    sus_supports.insert(sid.to_string(), base.clone());
                    ope_supports.insert(sid.to_string(), with_imposed_disp(base, imposed));
                }
            }
        }
    }

    // Supported corners keep their node. Guard any stop that still does not reach the frame.
    if let Some(id) = net
        .stress_data
        .line_stop_stiffness_kn_m
        .keys()
        .find(|&id| !axial_stop_faces.values().any(|node| node == id))
    {
        return Err(format!(
            "lineStopStiffnessKnM at N{id}: the frame model has no axial stop faces there, so the value cannot be applied."
        ));
    }

    // B31J bend flexibility: divide the bending stiffness of each bend chord by its factor.
    apply_flexibility_sections(&mut solver_sections, &mut solver_elements, &elem_flexibility);

    // Rigidize valve and pump sections in the FEA model while preserving nominal dims in CompiledEdgeMeta.
    if opts.rigidize_valves_and_pumps && !rigid_elem_ids.is_empty() {
        apply_rigid_elements(
            &mut solver_sections,
            &mut solver_elements,
            &rigid_elem_ids,
            RIGID_STIFFNESS_FACTOR,
        );
    }

    let mut sus_input = build_solver_input(
        solver_nodes.clone(),
        solver_materials.clone(),
        solver_sections.clone(),
        solver_elements.clone(),
        sus_supports,
        sus_loads,
    );
    let mut ope_input = build_solver_input(
        solver_nodes,
        solver_materials,
        solver_sections,
        solver_elements,
        ope_supports,
        ope_loads,
    );

    // Apply identical twin nodes, rigid lengths & rotational connectors to SUS and OPE models.
    let mut branch_rigid_lengths = Vec::new();
    let mut inclined_fittings = Vec::new();
    if !fitting_specs.is_empty() {
        let mut sus_next_node = next_node_id;
        let mut sus_next_conn = 1usize;
        let rigid_lengths = apply_fittings(
            &mut sus_input,
            &fitting_specs,
            &mut sus_next_node,
            &mut sus_next_conn,
            turning,
            &mut inclined_fittings,
        )?;

        let mut ope_next_node = next_node_id;
        let mut ope_next_conn = 1usize;
        let ope_rigid_lengths = apply_fittings(
            &mut ope_input,
            &fitting_specs,
            &mut ope_next_node,
            &mut ope_next_conn,
            turning,
            &mut Vec::new(),
        )?;
        debug_assert_eq!(rigid_lengths, ope_rigid_lengths);

        // B31J-2017 Table 1-1 Note (1): with do/Do > 0.5 the branch SIFs apply at the
        // intersection point, the start of the rigid length, rather than at the run surface
        // where the branch element now starts; with do/Do <= 0.5 they stay there.
        let leg_nodes: HashMap<usize, (usize, usize)> =
            pipe_legs.iter().map(|l| (l.id, (l.node_i, l.node_j))).collect();
        for (f, rigid) in fitting_specs.iter().zip(&rigid_lengths) {
            // The rotation review reports motion only. Its rigid length needs an owner, but the
            // SIFs do not move. Neither it nor the short branch member is divided.
            if let (true, Some(rigid_id)) = (turning, *rigid) {
                let Some(em) = compiled_elements.iter().find(|m| m.solver_element_id == f.element_id).cloned() else {
                    return Err(format!("Node {}: the short tee branch has no pipe", f.node_id));
                };
                if net.stress_data.inline_components.contains_key(&em.edge_id) {
                    return Err(format!("E{}: branch offset at N{} would shorten a weighted component. Model the branch stub separately.", em.edge_id, f.node_id));
                }
                for id in [rigid_id, f.element_id] {
                    branch_rigid_lengths.push(BranchRigidLength {
                        rigid_id: id,
                        branch_id: f.element_id,
                        at_start: leg_nodes.get(&f.element_id).is_some_and(|&(ni, _)| ni == f.node_id),
                        length_m: input_length(&ope_input, id),
                        sif_at_intersection: f.sif_at_intersection,
                    });
                }
                compiled_elements.push(CompiledElementMeta {
                    solver_element_id: rigid_id,
                    edge_id: em.edge_id,
                    i_in: 1.0,
                    i_out: 1.0,
                    i_in_start: 1.0,
                    i_out_start: 1.0,
                    i_t_start: 1.0,
                    i_in_end: 1.0,
                    i_out_end: 1.0,
                    i_t_end: 1.0,
                    is_bend: false,
                    in_plane_start: None,
                    in_plane_end: None,
                });
                continue;
            }
            let Some(rigid_id) = *rigid else {
                continue;
            };
            let Some(&(ni, _)) = leg_nodes.get(&f.element_id) else {
                continue;
            };
            if !net.stress_data.inline_components.is_empty() {
                if let Some(em) = compiled_elements.iter().find(|m| m.solver_element_id == f.element_id
                    && net.stress_data.inline_components.contains_key(&m.edge_id))
                {
                    return Err(format!("E{}: branch offset at N{} would shorten a weighted component. Model the branch stub separately.", em.edge_id, f.node_id));
                }
            }
            branch_rigid_lengths.push(BranchRigidLength {
                rigid_id,
                branch_id: f.element_id,
                at_start: ni == f.node_id,
                length_m: f.surface_offset_m,
                sif_at_intersection: f.sif_at_intersection,
            });
            if !f.sif_at_intersection {
                continue;
            }
            let Some(em) = compiled_elements.iter_mut().find(|m| m.solver_element_id == f.element_id) else {
                continue;
            };
            let at_start = ni == f.node_id;
            let moved = if at_start {
                let m = (em.i_in_start, em.i_out_start, em.i_t_start, em.in_plane_start);
                (em.i_in_start, em.i_out_start, em.i_t_start, em.in_plane_start) = (1.0, 1.0, 1.0, None);
                m
            } else {
                let m = (em.i_in_end, em.i_out_end, em.i_t_end, em.in_plane_end);
                (em.i_in_end, em.i_out_end, em.i_t_end, em.in_plane_end) = (1.0, 1.0, 1.0, None);
                m
            };
            em.i_in = em.i_in_start.max(em.i_in_end);
            em.i_out = em.i_out_start.max(em.i_out_end);
            let edge_id = em.edge_id;
            // The rigid length runs in the branch element's direction: the intersection point is
            // its start when it is the branch element's start.
            let (i_in, i_out, i_t, in_plane) = moved;
            let (start, end) = if at_start {
                ((i_in, i_out, i_t, in_plane), (1.0, 1.0, 1.0, None))
            } else {
                ((1.0, 1.0, 1.0, None), (i_in, i_out, i_t, in_plane))
            };
            compiled_elements.push(CompiledElementMeta {
                solver_element_id: rigid_id,
                edge_id,
                i_in,
                i_out,
                i_in_start: start.0,
                i_out_start: start.1,
                i_t_start: start.2,
                i_in_end: end.0,
                i_out_end: end.1,
                i_t_end: end.2,
                is_bend: false,
                in_plane_start: start.3,
                in_plane_end: end.3,
            });
        }
    }

    // A NodeLink always names global DOFs. Even a tiny closure discrepancy
    // gives an ordinary connector a local frame along the discrepancy.
    // Use global equality for separated ends without moving either node.
    // Also eliminate the five tied DOFs of a coincident hinge exactly:
    // penalty stiffness on its two locked rotations can obscure the free one.
    for link in &net.stress_data.node_links {
        for id in [link.a, link.b] {
            if !node_coords.contains_key(&id) {
                return Err(format!(
                    "Node link {}-{}: node {id} is not a pipe node of the stress model",
                    link.a, link.b
                ));
            }
        }
        if turning {
            continue;
        }
        let distance = norm3(sub3(node_coords[&link.a], node_coords[&link.b]));
        if !distance.is_finite() || distance > NODE_LINK_MAX_OFFSET_M {
            return Err(format!(
                "Node link {}-{}: the nodes are {distance:.3} m apart; a link joins coincident nodes",
                link.a, link.b
            ));
        }
        let hinge =
            link.dofs[..3].iter().all(|&d| d) && link.dofs[3..].iter().filter(|&&d| d).count() == 2;
        for input in [&mut sus_input, &mut ope_input] {
            if distance > 0.0 || hinge {
                // A supported DOF can be the master, never the dependent
                // coordinate. The two nodes can hold different components.
                let restrained = |node, i: usize| {
                    input
                        .supports
                        .values()
                        .any(|s| s.node_id == node && [s.rx, s.ry, s.rz, s.rrx, s.rry, s.rrz][i])
                };
                let mut forward = vec![];
                let mut reverse = vec![];
                for i in (0..6).filter(|&i| link.dofs[i]) {
                    if restrained(link.b, i) {
                        reverse.push(i);
                    } else {
                        forward.push(i);
                    }
                }
                for (master_node, slave_node, dofs) in
                    [(link.a, link.b, forward), (link.b, link.a, reverse)]
                {
                    if !dofs.is_empty() {
                        input
                            .constraints
                            .push(Constraint::EqualDOF(EqualDOFConstraint {
                                master_node,
                                slave_node,
                                dofs,
                            }));
                    }
                }
                continue;
            }
            let id = input.connectors.values().map(|c| c.id).max().unwrap_or(0) + 1;
            input
                .connectors
                .insert(id.to_string(), link_connector(id, link));
        }
    }
    if turning {
        let ties = rotation_links(&net.stress_data.node_links, &node_coords, &ope_input)
            .map_err(|why| format!("3D rotation review excludes node links {why}"))?;
        for input in [&mut sus_input, &mut ope_input] {
            input.constraints.extend(ties.iter().cloned());
        }
    }

    net.stress_data.validate_corrosion_allowances()?;
    if !(opts.corrosion_allowance_m.is_finite() && opts.corrosion_allowance_m >= 0.0) {
        return Err(format!(
            "corrosionAllowanceM {} m: enter a finite value of 0 or more",
            opts.corrosion_allowance_m
        ));
    }
    let edges: Vec<CompiledEdgeMeta> = resolved_edges
        .iter()
        .enumerate()
        .map(|(idx, re)| {
            let (k_flex, i_in, i_out) = edge_bend_factors[idx];
            let sif_source = edge_sif_source[idx];
            CompiledEdgeMeta {
                edge_id: re.edge.id,
                dims: re.dims,
                weight_kn_m: re.weight_kn_m,
                permanent_weight_kn_m: re.permanent_weight_kn_m,
                material_key: re.edge.material.clone(),
                pressure_pa: re.pressure_pa,
                temperature_c: re.temperature_c,
                displacement_scale: if opts.uses_operating_moduli() && re.e_mpa > 0.0 {
                    re.mat.e_ambient() / re.e_mpa
                } else {
                    1.0
                },
                bend_radius_m: accepted_bend_radii[idx],
                miter: edge_miters[idx],
                thermal_strain: re
                    .thermal_strain
                    .unwrap_or_else(|| re.mat.thermal_strain(net.install_temperature_c, re.temperature_c)),
                flexibility_factor_k: k_flex,
                sif_in_plane: i_in,
                sif_out_plane: i_out,
                sif_source,
                corrosion_allowance_m: net
                    .stress_data
                    .corrosion_allowance_for(re.edge.id)
                    .unwrap_or(opts.corrosion_allowance_m),
            }
        })
        .collect();

    add_bilateral_faces(&opts.review_geometry.bilateral_guides, net, &mut gap_elements)?;
    // A condition solved with a friction multiplier (CAESAR II's per-case "Friction Mult.")
    // scales every support's coefficient in all its states; 0 leaves the supports
    // frictionless, as the friction envelope's companion solve does.
    if let Some(scale) = stress_case.and_then(|c| c.friction_multiplier) {
        if !(scale.is_finite() && scale >= 0.0) {
            return Err(format!(
                "Condition {}: friction multiplier {scale} must be finite and not negative",
                cond.id
            ));
        }
        for g in &mut gap_elements {
            let mu = g.friction.or(g.friction_coefficient).map(|mu| mu * scale);
            if mu.is_some_and(|mu| mu > 0.0) {
                g.friction = None;
                g.friction_coefficient = mu;
            } else {
                g.friction = None;
                g.friction_coefficient = None;
            }
        }
    }

    let mut limited_span_edges = BTreeSet::new();
    if let Some(hz) = opts.span_mesh_hz {
        let limited = divide_spans(
            SpanMesh::Dynamic(hz),
            [&mut sus_input, &mut ope_input],
            &mut dead_loads,
            &mut compiled_elements,
            &edges,
            &mut branch_rigid_lengths,
        );
        if !limited.is_empty() {
            warnings.push(format!(
                "Dynamic mesh capped at {MAX_SPAN_DIVISIONS} divisions on edge(s) {limited:?}. The {hz:.2} Hz target was not met. Subdivide and verify frequency convergence."
            ));
            // Keep the original order in the warning. The exported IDs are sorted and unique.
            limited_span_edges.extend(limited);
        }
    }

    if let FrameMode::LargeRotation(count) = mode {
        // A zero-length connector keeps global axes at finite rotations. Tees use a short
        // member here (see `apply_fittings`) and node links exact ties (see `rotation_links`),
        // so none may remain.
        if !ope_input.connectors.is_empty() {
            return Err("3D rotation review excludes zero-length connectors. Their axes do not follow the deformed frame.".into());
        }
        let spans = compiled_elements.iter().filter(|m| !m.is_bend
            && !branch_rigid_lengths.iter().any(|r| r.rigid_id == m.solver_element_id)).count();
        let refined = ope_input.nodes.len() + spans * (count - 1);
        if refined > crate::rotation::MAX_MESH_NODES {
            return Err(format!("Rotation review needs {refined} nodes. Reduce divisions or use a smaller frame ({} node limit).",crate::rotation::MAX_MESH_NODES));
        }
    }
    // A pipe clamped at both ends needs a free interior station even in a
    // single-span rack study. Keep the ordinary static connectors and loads.
    let span_divisions = match mode {
        FrameMode::Standard | FrameMode::RefinedBends => None,
        FrameMode::StaticRack => Some(2),
        FrameMode::LargeRotation(count) => Some(count),
    };
    if let Some(count) = span_divisions {
        divide_spans(SpanMesh::Uniform(count), [&mut sus_input, &mut ope_input],
            &mut dead_loads, &mut compiled_elements, &edges, &mut branch_rigid_lengths);
    }

    let snubbers = compile_snubbers(net, &sus_input, &ope_input, &mut ground_to_pipe)?;

    Ok(CompiledModel {
        sus_input,
        ope_input,
        dead_loads,
        gap_elements,
        axial_stop_faces,
        line_stop_stiffness: net.stress_data.line_stop_stiffness_kn_m.clone(),
        use_nonlinear_contact,
        ground_to_pipe,
        elements: compiled_elements,
        edges,
        node_modulus_ratio,
        tees,
        inclined_fittings,
        unverified_sif_nodes,
        ignored_bend_nodes,
        warnings,
        plan_offset: offset,
        vertical_bearings,
        spring_preloads,
        ope_without_preset,
        bend_points,
        branch_rigid_lengths,
        snubbers,
        span_mesh_hz: opts.span_mesh_hz,
        span_mesh_limited: !limited_span_edges.is_empty(),
        limited_span_edges,
    })
}

/// Largest phase βL of a bending wave over one element: half of a half wave. The consistent
/// mass matrix then overestimates the frequency by (βL)⁴/1440 = 0.4 %.
const MAX_ELEMENT_PHASE_RAD: f64 = std::f64::consts::FRAC_PI_2;
/// Most elements a straight pipe is divided into.
const MAX_SPAN_DIVISIONS: f64 = 64.0;

enum SpanMesh { Dynamic(f64), Uniform(usize) }

/// Divides the straight pipes uniformly or into elements short enough for bending waves of `hz`
/// (β⁴ = m·ω²/EI). Each part repeats the uniform loads and the section of the whole, and only
/// the end parts keep its SIFs. Bends already have their chords.
fn divide_spans(
    mesh: SpanMesh,
    mut inputs: [&mut SolverInput3D; 2],
    dead_loads: &mut Vec<SolverLoad3D>,
    elements: &mut Vec<CompiledElementMeta>,
    edges: &[CompiledEdgeMeta],
    rigid_lengths: &mut [BranchRigidLength],
) -> Vec<EdgeId> {
    let mut limited = Vec::new();
    let mut next_node = inputs.iter().flat_map(|i| i.nodes.values().map(|n| n.id)).max().unwrap_or(0) + 1;
    let mut next_member = inputs
        .iter()
        .flat_map(|i| i.elements.values().map(|e| e.id).chain(i.connectors.values().map(|c| c.id)))
        .max()
        .unwrap_or(0)
        + 1;
    let weights: HashMap<EdgeId, f64> = edges.iter().map(|e| (e.edge_id, e.weight_kn_m)).collect();

    for idx in 0..elements.len() {
        let meta = elements[idx].clone();
        let id = meta.solver_element_id;
        if meta.is_bend || rigid_lengths.iter().any(|r| r.rigid_id == id) {
            continue;
        }
        let key = id.to_string();
        let input = &*inputs[0];
        let Some(whole) = input.elements.get(&key) else { continue };
        let ends = [whole.node_i, whole.node_j].map(|n| input.nodes.get(&n.to_string()));
        let (Some(a), Some(b)) = (ends[0], ends[1]) else { continue };
        let (Some(material), Some(section)) = (
            input.materials.get(&whole.material_id.to_string()),
            input.sections.get(&whole.section_id.to_string()),
        ) else {
            continue;
        };
        let (a, b) = ([a.x, a.y, a.z], [b.x, b.y, b.z]);
        let length = norm3([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
        let ei = material.e * 1000.0 * section.iy.min(section.iz);
        let requested = match mesh {
            SpanMesh::Uniform(count) => count as f64,
            SpanMesh::Dynamic(hz) => {
                let omega = 2.0 * std::f64::consts::PI * hz;
                let beta = (weights[&meta.edge_id] / GRAVITY * omega * omega / ei).powf(0.25);
                (beta * length / MAX_ELEMENT_PHASE_RAD).ceil()
            }
        };
        if requested > MAX_SPAN_DIVISIONS {
            limited.push(meta.edge_id);
        }
        let parts = requested.min(MAX_SPAN_DIVISIONS);
        if !(parts > 1.0) {
            continue;
        }
        let parts = parts as usize;

        // Node and element ids of the parts; the first part keeps the id of the whole.
        let nodes: Vec<usize> = (next_node..next_node + parts - 1).collect();
        let ids: Vec<usize> = std::iter::once(id).chain(next_member..next_member + parts - 1).collect();
        next_node += parts - 1;
        next_member += parts - 1;
        let positions: Vec<Vec3> = (0..=parts).map(|k| {
            if k == parts { return b; }
            let t = k as f64 / parts as f64;
            std::array::from_fn(|c| a[c] + (b[c] - a[c]) * t)
        }).collect();
        // At |ex.z| = 0.999, rounding alone can switch the local Y/Z
        // reference. Project weight on the actual axes of every piece,
        // including the first one, for SUS, OPE and dead loads alike.
        let gravity: Vec<Vec3> = positions.windows(2).map(|pair| {
            let [x, y, z] = pair[0];
            let [u, v, w] = pair[1];
            let (ex, ey, ez) = compute_local_axes_3d(x, y, z, u, v, w, None, None, None, None, false);
            [ex, ey, ez].map(|axis| -weights[&meta.edge_id] * axis[2])
        }).collect();
        for input in &mut inputs {
            let Some(whole) = input.elements.remove(&key) else { continue };
            for (&n, &[x, y, z]) in nodes.iter().zip(&positions[1..]) {
                input.nodes.insert(n.to_string(), SolverNode3D { id: n, x, y, z });
            }
            for (k, &part) in ids.iter().enumerate() {
                let (first, last) = (k == 0, k + 1 == parts);
                input.elements.insert(
                    part.to_string(),
                    SolverElement3D {
                        id: part,
                        node_i: if first { whole.node_i } else { nodes[k - 1] },
                        node_j: if last { whole.node_j } else { nodes[k] },
                        release_my_start: first && whole.release_my_start,
                        release_mz_start: first && whole.release_mz_start,
                        release_t_start: first && whole.release_t_start,
                        release_my_end: last && whole.release_my_end,
                        release_mz_end: last && whole.release_mz_end,
                        release_t_end: last && whole.release_t_end,
                        ..whole.clone()
                    },
                );
            }
            repeat_loads(&mut input.loads, &ids, &gravity);
        }
        repeat_loads(dead_loads, &ids, &gravity);

        for (k, &part) in ids.iter().enumerate() {
            let (first, last) = (k == 0, k + 1 == parts);
            let mut m = CompiledElementMeta { solver_element_id: part, ..meta.clone() };
            if !first {
                (m.i_in_start, m.i_out_start, m.i_t_start, m.in_plane_start) = (1.0, 1.0, 1.0, None);
            }
            if !last {
                (m.i_in_end, m.i_out_end, m.i_t_end, m.in_plane_end) = (1.0, 1.0, 1.0, None);
            }
            m.i_in = m.i_in_start.max(m.i_in_end);
            m.i_out = m.i_out_start.max(m.i_out_end);
            if first {
                elements[idx] = m;
            } else {
                elements.push(m);
            }
        }
        for r in rigid_lengths.iter_mut().filter(|r| r.branch_id == id && !r.at_start) {
            r.branch_id = ids[parts - 1];
        }
    }
    limited
}

/// Repeats the uniform loads of element `ids[0]` on the other elements it was divided into.
fn repeat_loads(loads: &mut Vec<SolverLoad3D>, ids: &[usize], gravity: &[Vec3]) {
    let original = loads.len();
    for i in 0..original {
        match &loads[i] {
            SolverLoad3D::Distributed(q) if q.element_id == ids[0] => {
                // The compiler emits only uniform, full-span gravity here.
                for (&element_id, &[x, y, z]) in ids.iter().zip(gravity) {
                    let load = SolverLoad3D::Distributed(SolverDistributedLoad3D {
                        element_id,
                        q_xi: x,
                        q_xj: x,
                        q_yi: y,
                        q_yj: y,
                        q_zi: z,
                        q_zj: z,
                        a: None,
                        b: None,
                    });
                    if element_id == ids[0] {
                        loads[i] = load;
                    } else {
                        loads.push(load);
                    }
                }
            }
            SolverLoad3D::Thermal(t) if t.element_id == ids[0] => {
                let t = t.clone();
                loads.extend(ids[1..].iter().map(|&element_id| {
                    SolverLoad3D::Thermal(SolverThermalLoad3D {
                        element_id,
                        ..t.clone()
                    })
                }));
            }
            _ => {}
        }
    }
}

/// Validates the model's snubbers and numbers their fixed nodes and connectors after every
/// node and member of `sus_input` and `ope_input`.
fn compile_snubbers(
    net: &PipingNetwork,
    sus_input: &SolverInput3D,
    ope_input: &SolverInput3D,
    ground_to_pipe: &mut HashMap<usize, NodeId>,
) -> Result<Vec<CompiledSnubber>, String> {
    let mut out = Vec::new();
    if net.stress_data.snubbers.is_empty() {
        return Ok(out);
    }
    let inputs = [sus_input, ope_input];
    let mut next_node = inputs.iter().flat_map(|i| i.nodes.values().map(|n| n.id)).max().unwrap_or(0) + 1;
    let mut next_member = inputs
        .iter()
        .flat_map(|i| i.elements.values().map(|e| e.id).chain(i.connectors.values().map(|c| c.id)))
        .max()
        .unwrap_or(0)
        + 1;
    for (&pipe, list) in &net.stress_data.snubbers {
        if !sus_input.nodes.contains_key(&pipe.to_string()) {
            return Err(format!("Snubber at node {pipe}: the node is not a pipe node of the stress model"));
        }
        for s in list {
            let len = norm3(s.direction);
            if !(len.is_finite() && len > 0.0) {
                return Err(format!("Snubber at node {pipe}: give a nonzero, finite direction"));
            }
            let k_kn_m = s.stiffness_kn_m.unwrap_or(RIGID_LINK_STIFFNESS);
            if !(k_kn_m.is_finite() && k_kn_m > 0.0) {
                return Err(format!("Snubber at node {pipe}: stiffness {k_kn_m} kN/m must be positive and finite"));
            }
            out.push(CompiledSnubber {
                pipe,
                ground: next_node,
                connector: next_member,
                v: s.direction.map(|c| c / len),
                k_kn_m,
            });
            ground_to_pipe.insert(next_node, pipe);
            next_node += 1;
            next_member += 1;
        }
    }
    Ok(out)
}

impl CompiledModel {
    /// Report actual forces, including a held face, rather than inferring contact
    /// from the pipe reaction (which can also include bearing friction). The value is the
    /// entered axial stiffness, if any.
    pub(crate) fn loaded_line_stops(
        &self,
        gaps: &[crate::support_contact::GapContactInfo],
    ) -> BTreeMap<NodeId, Option<f64>> {
        gaps.iter()
            .filter(|g| g.force != 0.0)
            .filter_map(|g| self.axial_stop_faces.get(&g.id))
            .map(|&node| (node, self.line_stop_stiffness.get(&node).copied()))
            .collect()
    }

    /// Whether a solver element is a B31J rigid length (`branch_rigid_lengths`). It lies inside
    /// the run pipe and carries no weight (Figure C-2-3, "Rigid element zero weight"), so the
    /// occasional cases give it no inertia and no wind.
    pub(crate) fn is_rigid_length(&self, solver_element_id: usize) -> bool {
        self.branch_rigid_lengths.iter().any(|r| r.rigid_id == solver_element_id)
    }

    /// Adds each spring hanger's preset load to the vertical force of an aggregated
    /// `node -> (force, moment)` reaction map of a case solved with the preset applied
    /// (SUS, OPE, hydrotest). Pure occasional cases, which carry no preset, must not use it.
    pub(crate) fn add_spring_preloads(&self, map: &mut BTreeMap<NodeId, ([f64; 3], [f64; 3])>) {
        for (&nid, &preset) in &self.spring_preloads {
            map.entry(nid).or_insert(([0.0; 3], [0.0; 3])).0[2] += preset;
        }
    }

    /// `input` with the snubbers added, for an occasional or dynamic solve. Each snubber's
    /// fixed end is placed where the pipe node stands in `anchor` (a base state that the
    /// occasional load is added to), or at the modelled position without one, so the snubber
    /// carries only what the solve adds to that state.
    pub(crate) fn with_snubbers(&self, input: &SolverInput3D, anchor: Option<&AnalysisResults3D>) -> SolverInput3D {
        let mut out = input.clone();
        for s in &self.snubbers {
            let Some(p) = input.nodes.get(&s.pipe.to_string()) else { continue };
            let u = anchor
                .and_then(|r| r.displacements.iter().find(|d| d.node_id == s.pipe))
                .map_or([0.0; 3], |d| [d.ux, d.uy, d.uz]);
            out.nodes.insert(
                s.ground.to_string(),
                SolverNode3D {
                    id: s.ground,
                    x: p.x - SNUBBER_ARM_M * s.v[0],
                    y: p.y - SNUBBER_ARM_M * s.v[1],
                    z: p.z - SNUBBER_ARM_M * s.v[2],
                },
            );
            let mut sup = plain_support(s.ground, [true; 6]);
            sup.dx = Some(u[0]);
            sup.dy = Some(u[1]);
            sup.dz = Some(u[2]);
            out.supports.insert(format!("snubber-{}", s.ground), sup);
            out.connectors.insert(
                s.connector.to_string(),
                ConnectorElement {
                    c_axial: 0.0,
                    c_shear: 0.0,
                    c_moment: 0.0,
                    c_shear_z: 0.0,
                    c_bend_y: 0.0,
                    c_bend_z: 0.0,
                    id: s.connector,
                    node_i: s.ground,
                    node_j: s.pipe,
                    k_axial: s.k_kn_m,
                    k_shear: 0.0,
                    k_moment: 0.0,
                    k_shear_z: 0.0,
                    k_bend_y: 0.0,
                    k_bend_z: 0.0,
                },
            );
        }
        out
    }

    /// Removes the snubbers' fixed nodes from the displacements of a solve of
    /// [`Self::with_snubbers`]; their reactions stay and fold onto the pipe node through
    /// `ground_to_pipe`.
    pub(crate) fn drop_snubber_nodes(&self, results: &mut AnalysisResults3D) {
        if self.snubbers.is_empty() {
            return;
        }
        results.displacements.retain(|d| !self.snubbers.iter().any(|s| s.ground == d.node_id));
    }

    /// Solves `input` with the snubbers added at the modelled positions (a pure occasional
    /// load), without their fixed nodes in the displacements.
    pub(crate) fn solve_with_snubbers(&self, input: &SolverInput3D) -> Result<AnalysisResults3D, String> {
        let mut r = dedaliano_engine::solver::linear::solve_3d(&self.with_snubbers(input, None))?;
        self.drop_snubber_nodes(&mut r);
        Ok(r)
    }

    /// Pipe nodes carrying a snubber.
    pub(crate) fn snubber_nodes(&self) -> BTreeSet<NodeId> {
        self.snubbers.iter().map(|s| s.pipe).collect()
    }

    /// [`Self::add_spring_preloads`] for a reaction map of the operating state.
    pub(crate) fn add_ope_spring_preloads(&self, map: &mut BTreeMap<NodeId, ([f64; 3], [f64; 3])>) {
        if !self.ope_without_preset {
            self.add_spring_preloads(map);
        }
    }
}

/// Inserts the ASME B31J branch flexibility of each branch connection as in B31J-2017 Figure
/// 1-6: a rigid length along the branch from the intersection point `f.node_id` to the run
/// pipe surface (`f.surface_offset_m`), then a zero-length connector to a twin node where the
/// branch element starts. The connector uses `TEE_TRANSLATION_KN_M` and the three rotational
/// stiffnesses in the tee frame. Without an offset, or when the branch
/// element is not longer than twice the offset, the connector sits at the intersection point.
///
/// The rigid length is a new element (`RIGID_STIFFNESS_FACTOR` times the branch section) that
/// carries the branch's thermal strain, so the branch keeps its length, and no weight (B31J
/// Figure C-2-3: "rigid element, zero weight"). It runs in the branch element's direction, so
/// the two share their local axes. Returns, per fitting, the rigid element id.
///
/// With `turning`, for finite rotations, one short member replaces both the rigid length and the
/// connector. See [`turning_tee`]. A first member under 1.5 run diameters keeps part of the
/// rigid length, whose id is returned. See [`turning_half_length`].
pub(crate) fn apply_fittings(
    input: &mut SolverInput3D,
    fittings: &[FittingSpec],
    next_node_id: &mut usize,
    next_connector_id: &mut usize,
    turning: bool,
    inclined: &mut Vec<InclinedFitting>,
) -> Result<Vec<Option<usize>>, String> {
    let mut next_elem_id = input.elements.values().map(|e| e.id).max().unwrap_or(0) + 1;
    let mut next_sec_id = input.sections.values().map(|s| s.id).max().unwrap_or(0) + 1;
    let mut rigid_ids = Vec::with_capacity(fittings.len());
    // Branch elements that became the tee member itself.
    let mut stubs = BTreeSet::new();
    for f in fittings {
        rigid_ids.push(None);
        let Some(at) = input.nodes.get(&f.node_id.to_string()).cloned() else {
            continue;
        };
        let elem_key = f.element_id.to_string();
        let Some(elem) = input.elements.get(&elem_key).cloned() else {
            continue;
        };
        if elem.node_i != f.node_id && elem.node_j != f.node_id {
            continue;
        }
        let far = if elem.node_i == f.node_id { elem.node_j } else { elem.node_i };
        let Some(far_at) = input.nodes.get(&far.to_string()).cloned() else {
            continue;
        };
        let d = [far_at.x - at.x, far_at.y - at.y, far_at.z - at.z];
        let len = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
        if turning {
            let along = d.map(|c| c / len);
            if stubs.contains(&f.element_id) {
                return Err(format!("Node {}: 3D rotation review cannot place a second tee on the short first branch member shared with N{far}.", f.node_id));
            }
            let half = turning_half_length(f, len)?;
            let mut base = at.clone();
            if half < f.surface_offset_m {
                let ids = (*next_node_id, next_sec_id, next_elem_id);
                let (node, section, member) = turning_neck(input, f, &elem, &at, along, f.surface_offset_m - half, ids)?;
                *next_node_id += 1;
                next_sec_id += 1;
                next_elem_id += 1;
                *rigid_ids.last_mut().unwrap() = Some(member.id);
                copy_member_strain(input, f.element_id, member.id);
                input.nodes.insert(node.id.to_string(), node.clone());
                input.sections.insert(section.id.to_string(), section);
                input.elements.insert(member.id.to_string(), member);
                base = node;
            }
            // The clear pipe is too short to leave any beyond the tee member. The branch element
            // itself takes that role, up to its far node.
            if len <= 1.5 * f.surface_offset_m {
                let (_, section, member) =
                    turning_tee(input, f, &elem, &base, along, half, (far, next_sec_id, elem.id))?;
                next_sec_id += 1;
                stubs.insert(elem.id);
                let weight = turning_tee_weight(input, &elem, half, [base.id, far]);
                input.loads.retain(|l| !matches!(l, SolverLoad3D::Distributed(q) if q.element_id == elem.id));
                input.loads.extend(weight);
                input.sections.insert(section.id.to_string(), section);
                input.elements.insert(elem_key, member);
                continue;
            }
            let (twin, section_id) = (*next_node_id, next_sec_id);
            let (node, section, member) =
                turning_tee(input, f, &elem, &base, along, half, (twin, section_id, next_elem_id))?;
            *next_node_id += 1;
            next_sec_id += 1;
            next_elem_id += 1;
            let branch = input.elements.get_mut(&elem_key).expect("element looked up above");
            if branch.node_i == f.node_id {
                branch.node_i = twin;
            } else {
                branch.node_j = twin;
            }
            input.loads.extend(turning_tee_weight(input, &elem, half, [base.id, twin]));
            // The finite-length tee replaces part of the branch. Keep its free expansion.
            copy_member_strain(input, f.element_id, member.id);
            input.nodes.insert(twin.to_string(), node);
            input.sections.insert(section_id.to_string(), section);
            input.elements.insert(member.id.to_string(), member);
            continue;
        }
        let offset = f.surface_offset_m;
        // The node the connector starts from: the intersection point, or the run surface.
        let mut base = f.node_id;
        let mut twin_at = at.clone();
        let base_sec = input.sections.get(&elem.section_id.to_string()).cloned();
        if let (true, Some(base_sec)) = (offset > 0.0 && len > 2.0 * offset, base_sec) {
            let u = d.map(|c| c / len);
            let surface = *next_node_id;
            *next_node_id += 1;
            twin_at = SolverNode3D {
                id: surface,
                x: at.x + u[0] * offset,
                y: at.y + u[1] * offset,
                z: at.z + u[2] * offset,
            };
            input.nodes.insert(surface.to_string(), twin_at.clone());
            let sec_id = next_sec_id;
            next_sec_id += 1;
            input.sections.insert(
                sec_id.to_string(),
                SolverSection3D {
                    id: sec_id,
                    name: base_sec.name.as_ref().map(|n| format!("{n} (B31J rigid length)")),
                    a: base_sec.a * RIGID_STIFFNESS_FACTOR,
                    iy: base_sec.iy * RIGID_STIFFNESS_FACTOR,
                    iz: base_sec.iz * RIGID_STIFFNESS_FACTOR,
                    j: base_sec.j * RIGID_STIFFNESS_FACTOR,
                    ..base_sec
                },
            );
            let rigid_id = next_elem_id;
            next_elem_id += 1;
            // Same direction as the branch element, so both share their local axes.
            let (node_i, node_j) = if elem.node_i == f.node_id {
                (f.node_id, surface)
            } else {
                (surface, f.node_id)
            };
            input.elements.insert(
                rigid_id.to_string(),
                SolverElement3D {
                    id: rigid_id,
                    node_i,
                    node_j,
                    section_id: sec_id,
                    release_my_start: false,
                    release_my_end: false,
                    release_mz_start: false,
                    release_mz_end: false,
                    release_t_start: false,
                    release_t_end: false,
                    ..elem.clone()
                },
            );
            copy_member_strain(input, f.element_id, rigid_id);
            *rigid_ids.last_mut().unwrap() = Some(rigid_id);
            base = surface;
        }
        let twin = *next_node_id;
        *next_node_id += 1;
        let elem = input.elements.get_mut(&elem_key).expect("element looked up above");
        if elem.node_i == f.node_id {
            elem.node_i = twin;
        }
        if elem.node_j == f.node_id {
            elem.node_j = twin;
        }
        input.nodes.insert(twin.to_string(), SolverNode3D { id: twin, ..twin_at });
        let cid = *next_connector_id;
        *next_connector_id += 1;
        let mut connector = fitting_connector(f, base, twin);
        connector.id = cid;
        if let Some(frame) = f.axes.filter(|_| !f.directional) {
            inclined.push(InclinedFitting { connector_id: cid, run: base, branch: twin, fitting: *f });
            let directions = [frame.normal, cross3(frame.normal, frame.branch), frame.branch];
            connector.node_i = principal_node(input, next_node_id, base, directions);
            connector.node_j = principal_node(input, next_node_id, twin, directions);
            // The zero-length connector maps global XYZ to local x, z, -y.
            [connector.k_moment, connector.k_bend_z, connector.k_bend_y] = f.joint_stiffness_knm_per_rad;
        }
        input.connectors.insert(cid.to_string(), connector);
    }
    Ok(rigid_ids)
}

#[derive(Debug, Clone)]
pub(crate) struct InclinedFitting {
    pub connector_id: usize,
    pub run: usize,
    pub branch: usize,
    pub fitting: FittingSpec,
}

/// The engine's coincident spring is diagonal. At each end introduce a
/// dependent node with the same translation and rotation Rθ. The engine
/// eliminates these coordinates, assembling Rᵀ diag(K) R on the real
/// rotations. This adds neither support reactions nor external loads.
fn principal_node(
    input: &mut SolverInput3D,
    next_id: &mut usize,
    master: usize,
    directions: [[f64; 3]; 3],
) -> usize {
    let id = *next_id;
    *next_id += 1;
    let node = input.nodes[&master.to_string()].clone();
    input.nodes.insert(id.to_string(), SolverNode3D { id, ..node });
    input.constraints.push(Constraint::EqualDOF(EqualDOFConstraint {
        master_node: master,
        slave_node: id,
        dofs: vec![0, 1, 2],
    }));
    for (row, direction) in directions.into_iter().enumerate() {
        let mut terms = Vec::with_capacity(4);
        for (axis, coefficient) in direction.into_iter().enumerate() {
            if coefficient != 0.0 {
                terms.push(MPCTerm { node_id: master, dof: axis + 3, coefficient });
            }
        }
        // The engine eliminates the last largest coefficient on ties.
        terms.push(MPCTerm { node_id: id, dof: row + 3, coefficient: -1.0 });
        input.constraints.push(Constraint::LinearMPC(LinearMPCConstraint { terms }));
    }
    id
}

/// Shortest clear pipe between the run surface and the end of the first branch member, as a part
/// of the run radius. Below it the tee member of [`turning_half_length`] is too short to resolve.
const TURNING_MIN_CLEAR: f64 = 0.1;

/// Half length s of the [`turning_tee`] member, always centred on the run surface. For a run
/// radius R and a first branch member of length L:
///
/// - L ≥ 3R: s = R, from the intersection point.
/// - 1.5R < L < 3R: s = min(L − R, R) / 2. A [`turning_neck`] fills the inner side and ordinary
///   pipe the outer side.
/// - 1.1R ≤ L ≤ 1.5R: s = L − R, so the member ends at the far node.
///
/// No piece is then shorter than R/5. Shorter ones are stiff enough for rounding to stop the
/// finite-rotation solver, which is also why these pieces are not divided further.
fn turning_half_length(f: &FittingSpec, branch_length: f64) -> Result<f64, String> {
    let radius = f.surface_offset_m;
    if radius > 0.0 && branch_length >= 3.0 * radius {
        return Ok(radius);
    }
    let clear = branch_length - radius;
    if !(radius > 0.0 && clear >= TURNING_MIN_CLEAR * radius) {
        return Err(format!(
            "Node {}: the first branch member is {:.1} mm long. 3D rotation review needs at least {:.1} mm, the run radius and {:.0} % of it in clear pipe, to place the tee flexibility on the run surface.",
            f.node_id,
            branch_length * 1e3,
            (1.0 + TURNING_MIN_CLEAR) * radius * 1e3,
            TURNING_MIN_CLEAR * 100.0
        ));
    }
    Ok(if branch_length <= 1.5 * radius { clear } else { 0.5 * clear.min(radius) })
}

/// Part of the B31J rigid length between the intersection point and a [`turning_tee`] shorter
/// than one run diameter, `RIGID_STIFFNESS_FACTOR` times the branch section and no weight, as in
/// the linear model. `ids` are its far node, section and member.
fn turning_neck(
    input: &SolverInput3D,
    f: &FittingSpec,
    pipe: &SolverElement3D,
    at: &SolverNode3D,
    along: [f64; 3],
    length: f64,
    ids: (usize, usize, usize),
) -> Result<(SolverNode3D, SolverSection3D, SolverElement3D), String> {
    let (node, _, member) = turning_tee(input, f, pipe, at, along, 0.5 * length, ids)?;
    let pipe_section = &input.sections[&pipe.section_id.to_string()];
    let section = SolverSection3D {
        id: ids.1,
        name: pipe_section.name.as_ref().map(|n| format!("{n} (B31J rigid length)")),
        a: pipe_section.a * RIGID_STIFFNESS_FACTOR,
        iy: pipe_section.iy * RIGID_STIFFNESS_FACTOR,
        iz: pipe_section.iz * RIGID_STIFFNESS_FACTOR,
        j: pipe_section.j * RIGID_STIFFNESS_FACTOR,
        ..pipe_section.clone()
    };
    Ok((node, section, member))
}

/// Tee flexibility for a finite-rotation frame: a member of length `2 * half` centred on the run
/// surface, from `at` into the branch. With `half` equal to the run radius `at` is the
/// intersection point. `ids` are its far node, section and member.
///
/// The connector of the linear model cannot be used there. Its axes stay global, and its
/// translational penalty and the stiffened rigid length put rounding above the solver's force
/// tolerance. A member turns with the joint and needs neither.
///
/// Half of it stands for the rigid length and the other half for branch pipe. Each rotation
/// therefore takes the B31J joint compliance `1/k` plus that of half its length of pipe, and
/// the axial stiffness only the latter. Local y is the in-plane bending axis. Only the pipe half
/// has weight ([`turning_tee_weight`]).
fn turning_tee(
    input: &SolverInput3D,
    f: &FittingSpec,
    pipe: &SolverElement3D,
    at: &SolverNode3D,
    along: [f64; 3],
    half: f64,
    (twin, section_id, member_id): (usize, usize, usize),
) -> Result<(SolverNode3D, SolverSection3D, SolverElement3D), String> {
    let length = 2.0 * half;
    let (Some(section), Some(material)) = (
        input.sections.get(&pipe.section_id.to_string()),
        input.materials.get(&pipe.material_id.to_string()),
    ) else {
        return Err(format!("Node {}: the tee branch has no section or material", f.node_id));
    };
    let e = material.e * 1000.0;
    let g = e / (2.0 * (1.0 + material.nu));
    let [k_in, k_out, k_t] = f.joint_stiffness_knm_per_rad;
    let series = |k: f64, modulus: f64, inertia: f64| length / (modulus / k + half / inertia);
    let normal = f.axes.map(|a| a.normal);
    Ok((
        SolverNode3D {
            id: twin,
            x: at.x + along[0] * length,
            y: at.y + along[1] * length,
            z: at.z + along[2] * length,
        },
        SolverSection3D {
            id: section_id,
            name: section.name.as_ref().map(|n| format!("{n} (B31J branch flexibility)")),
            a: 2.0 * section.a,
            iy: series(k_in, e, section.iy),
            iz: series(k_out, e, section.iz),
            j: series(k_t, g, section.j),
            ..section.clone()
        },
        SolverElement3D {
            id: member_id,
            node_i: at.id,
            node_j: twin,
            section_id,
            release_my_start: false,
            release_my_end: false,
            release_mz_start: false,
            release_mz_end: false,
            release_t_start: false,
            release_t_end: false,
            local_yx: normal.map(|n| n[0]),
            local_yy: normal.map(|n| n[1]),
            local_yz: normal.map(|n| n[2]),
            roll_angle: None,
            ..pipe.clone()
        },
    ))
}

fn input_length(input: &SolverInput3D, member: usize) -> f64 {
    let e = &input.elements[&member.to_string()];
    let [a, b] = [e.node_i, e.node_j].map(|n| &input.nodes[&n.to_string()]);
    dist3([a.x, a.y, a.z], [b.x, b.y, b.z])
}

fn copy_member_strain(input: &mut SolverInput3D, source: usize, target: usize) {
    let extra: Vec<_> = input.loads.iter().filter_map(|l| match l {
        SolverLoad3D::Thermal(t) if t.element_id == source => {
            Some(SolverLoad3D::Thermal(SolverThermalLoad3D { element_id: target, ..t.clone() }))
        }
        _ => None,
    }).collect();
    input.loads.extend(extra);
}

/// Weight of the branch pipe that a [`turning_tee`] replaces, its outer half, as loads on its two
/// `ends` with the same resultant and first moment. Call before moving the branch end: the uniform loads are
/// in the local axes of `branch`. `CompiledModel::dead_loads` does not include it.
fn turning_tee_weight(
    input: &SolverInput3D,
    branch: &SolverElement3D,
    half: f64,
    ends: [usize; 2],
) -> Vec<SolverLoad3D> {
    let [a, b] = [branch.node_i, branch.node_j].map(|n| &input.nodes[&n.to_string()]);
    let (x, y, z) = compute_local_axes_3d(a.x, a.y, a.z, b.x, b.y, b.z, None, None, None, None, false);
    let mut out = Vec::new();
    for load in &input.loads {
        let SolverLoad3D::Distributed(q) = load else { continue };
        if q.element_id != branch.id {
            continue;
        }
        let force: [f64; 3] = std::array::from_fn(|i| {
            half * (x[i] * q.q_xi + y[i] * q.q_yi + z[i] * q.q_zi)
        });
        // The centre of the outer half is at three quarters of the member.
        for (node_id, share) in [(ends[0], 0.25), (ends[1], 0.75)] {
            let [fx, fy, fz] = scale3(force, share);
            out.push(SolverLoad3D::Nodal(SolverNodalLoad3D {
                node_id, fx, fy, fz, mx: 0.0, my: 0.0, mz: 0.0, bw: None,
            }));
        }
    }
    out
}

/// Largest distance between the nodes of a [`piping_ir::NodeLink`] (a link is zero-length).
const NODE_LINK_MAX_OFFSET_M: f64 = 1e-3;

/// Coincidence tolerance of a node link at finite rotation: rounding of plant coordinates only.
/// An offset would have to turn with one of the two pipes, and the link does not say which.
const ROTATION_LINK_MAX_OFFSET_M: f64 = 1e-8;

/// Exact translational ties for the node links of a finite-rotation frame.
///
/// Equal translations keep two coincident points coincident at any rotation, and the equal and
/// opposite forces between them have no lever arm, so the tie is objective. Nothing else a
/// [`piping_ir::NodeLink`] can hold is: a partial translational link acts along a fixed global
/// axis between points that separate, and rotation components are not additive at finite
/// rotation. Those are refused, as is anything the engine cannot combine with a tie.
///
/// Links that share nodes form one joint. Every node of a joint follows the one whose support
/// holds a translation (else the lowest id), so redundant links add no equation and the
/// reaction stays at the support. The error completes "... excludes node links".
fn rotation_links(
    links: &[piping_ir::NodeLink],
    coords: &HashMap<NodeId, Vec3>,
    input: &SolverInput3D,
) -> Result<Vec<Constraint>, String> {
    let mut joints: Vec<BTreeSet<NodeId>> = Vec::new();
    for link in links {
        let name = format!("{}-{}", link.a, link.b);
        if link.a == link.b {
            return Err(format!("that join a node to itself ({name})."));
        }
        if link.dofs[3..].contains(&true) {
            return Err(format!("with rotational constraints ({name}). Only links that hold X, Y and Z and leave all rotations free are supported."));
        }
        if link.dofs[..3].contains(&false) {
            return Err(format!("that do not hold all three translations ({name}). A partial link keeps a global axis while its nodes separate."));
        }
        let offset = norm3(sub3(coords[&link.a], coords[&link.b]));
        if !offset.is_finite() || offset > ROTATION_LINK_MAX_OFFSET_M {
            return Err(format!("with an offset ({name}: {:.6} mm). The nodes must coincide.", offset * 1e3));
        }
        let mut joint = BTreeSet::from([link.a, link.b]);
        joints.retain(|other| {
            let apart = other.is_disjoint(&joint);
            if !apart {
                joint.extend(other);
            }
            apart
        });
        joints.push(joint);
    }
    if joints.is_empty() {
        return Ok(Vec::new());
    }
    let moving = input.supports.values().any(|s| {
        [s.dx, s.dy, s.dz].into_iter().flatten().any(|v| v != 0.)
    });
    let mut ties = Vec::new();
    for joint in &joints {
        let mut held = BTreeSet::new();
        for s in input.supports.values().filter(|s| joint.contains(&s.node_id)) {
            if s.is_inclined == Some(true) {
                return Err(format!("on inclined supports (node {}).", s.node_id));
            }
            if s.rx || s.ry || s.rz {
                held.insert(s.node_id);
            }
        }
        if held.len() > 1 {
            return Err(format!("between restrained nodes {held:?}. The split of the reaction between their supports is indeterminate."));
        }
        if moving && !held.is_empty() {
            return Err(format!("at restrained nodes {held:?} with prescribed movements. A moving frame needs free translations on both sides of each joint."));
        }
        let master_node = *held.first().or(joint.first()).expect("a joint has nodes");
        ties.extend(joint.iter().filter(|&&n| n != master_node).map(|&slave_node| {
            Constraint::EqualDOF(EqualDOFConstraint { master_node, slave_node, dofs: vec![0, 1, 2] })
        }));
    }
    Ok(ties)
}

/// Zero-length connector of a [`piping_ir::NodeLink`]: rigid (`1e12` kN/m, kN·m/rad) in the
/// held DOFs, free in the others. A zero-length connector acts in global axes with local
/// x = X, y = −Z and z = +Y (see [`fitting_connector`]).
fn link_connector(id: usize, link: &piping_ir::NodeLink) -> ConnectorElement {
    let k = |dof: usize| {
        if link.dofs[dof] {
            RIGID_LINK_STIFFNESS
        } else {
            0.0
        }
    };
    ConnectorElement {
        c_axial: 0.0,
        c_shear: 0.0,
        c_moment: 0.0,
        c_shear_z: 0.0,
        c_bend_y: 0.0,
        c_bend_z: 0.0,
        id,
        node_i: link.a,
        node_j: link.b,
        k_axial: k(0),
        k_shear: k(2),
        k_shear_z: k(1),
        k_moment: k(3),
        k_bend_y: k(5),
        k_bend_z: k(4),
    }
}

/// Zero-length connector from `node_i` to `node_j` with rigid translation and the rotational
/// stiffnesses of `f`. A zero-length connector acts in global axes, with local x = X, y = -Z
/// and z = +Y (the engine's `connector_axes_3d` for its [1, 0, 0] fallback direction).
fn fitting_connector(f: &FittingSpec, node_i: usize, node_j: usize) -> ConnectorElement {
    let [kx, ky, kz] = f.stiffness_knm_per_rad;
    ConnectorElement {
        c_axial: 0.0,
        c_shear: 0.0,
        c_moment: 0.0,
        c_shear_z: 0.0,
        c_bend_y: 0.0,
        c_bend_z: 0.0,
        id: 0,
        node_i,
        node_j,
        k_axial: TEE_TRANSLATION_KN_M,
        k_shear: TEE_TRANSLATION_KN_M,
        k_shear_z: TEE_TRANSLATION_KN_M,
        k_moment: kx,
        k_bend_y: kz,
        k_bend_z: ky,
    }
}

/// Replaces each rigid component's solver section with a private copy scaled by `factor`
/// (`a, iy, iz, j` × `factor`), leaving nominal pipe sections untouched for B31.3 stress checks.
/// Applies ASME B31J bend flexibility factors in the structural model: every element with a
/// factor `k > 1` gets its own copy of its section with the flexural inertias divided by `k`
/// (`iy/k`, `iz/k`). Axial (`a`), torsional (`j`) and shear stiffness are untouched, as B31J
/// gives no torsional factor for a bend. Elements sharing a section and a factor share the copy.
///
/// This replaces the per-element `flexibility_factor` that the piping fork of the engine took;
/// upstream Stabileo has no such field, and the effect on the elastic stiffness is identical.
/// The B31.3 stress check reads its section properties from `CompiledEdgeMeta`, never from
/// these solver sections, so the factor never reaches a stress.
pub(crate) fn apply_flexibility_sections(
    sections: &mut HashMap<String, SolverSection3D>,
    elements: &mut HashMap<String, SolverElement3D>,
    element_factors: &[(usize, f64)],
) {
    let mut next_sec_id = sections.values().map(|s| s.id).max().unwrap_or(0) + 1;
    let mut copies: HashMap<(usize, u64), usize> = HashMap::new();
    for &(elem_id, k) in element_factors {
        if !(k.is_finite() && k > 1.0) {
            continue;
        }
        let elem_key = elem_id.to_string();
        let Some(sec_id) = elements.get(&elem_key).map(|e| e.section_id) else {
            continue;
        };
        let flex_id = match copies.get(&(sec_id, k.to_bits())) {
            Some(&id) => id,
            None => {
                let Some(base_sec) = sections.get(&sec_id.to_string()).cloned() else {
                    continue;
                };
                let id = next_sec_id;
                next_sec_id += 1;
                let flex_sec = SolverSection3D {
                    id,
                    name: base_sec.name.clone().map(|n| format!("{n} (B31J k={k:.3})")),
                    iy: base_sec.iy / k,
                    iz: base_sec.iz / k,
                    ..base_sec
                };
                sections.insert(id.to_string(), flex_sec);
                copies.insert((sec_id, k.to_bits()), id);
                id
            }
        };
        if let Some(elem) = elements.get_mut(&elem_key) {
            elem.section_id = flex_id;
        }
    }
}

fn apply_rigid_elements(
    sections: &mut HashMap<String, SolverSection3D>,
    elements: &mut HashMap<String, SolverElement3D>,
    element_ids: &[usize],
    factor: f64,
) {
    let mut next_sec_id = sections.values().map(|s| s.id).max().unwrap_or(0) + 1;
    for &elem_id in element_ids {
        let elem_key = elem_id.to_string();
        let Some(sec_id) = elements.get(&elem_key).map(|e| e.section_id) else {
            continue;
        };
        let Some(base_sec) = sections.get(&sec_id.to_string()).cloned() else {
            continue;
        };
        let rigid_id = next_sec_id;
        next_sec_id += 1;
        let rigid_sec = SolverSection3D {
            id: rigid_id,
            name: base_sec
                .name
                .map(|n| format!("{n} (rigid x{factor:.0})")),
            a: base_sec.a * factor,
            iy: base_sec.iy * factor,
            iz: base_sec.iz * factor,
            j: base_sec.j * factor,
            ..base_sec
        };
        sections.insert(rigid_id.to_string(), rigid_sec);
        if let Some(elem) = elements.get_mut(&elem_key) {
            elem.section_id = rigid_id;
        }
    }
}

fn build_solver_input(
    nodes: HashMap<String, SolverNode3D>,
    materials: HashMap<String, SolverMaterial>,
    sections: HashMap<String, SolverSection3D>,
    elements: HashMap<String, SolverElement3D>,
    supports: HashMap<String, SolverSupport3D>,
    loads: Vec<SolverLoad3D>,
) -> SolverInput3D {
    SolverInput3D {
        nodes,
        materials,
        sections,
        elements,
        supports,
        loads,
        constraints: Vec::new(),
        left_hand: None,
        plates: HashMap::new(),
        quads: HashMap::new(),
        quad9s: HashMap::new(),
        solid_shells: HashMap::new(),
        curved_shells: HashMap::new(),
        curved_beams: Vec::new(),
        connectors: HashMap::new(),
        solver_options: None,
        masses: MassInput3D::default(),
    }
}

pub(crate) fn plain_support(node_id: usize, r: [bool; 6]) -> SolverSupport3D {
    SolverSupport3D {
        node_id,
        rx: r[0],
        ry: r[1],
        rz: r[2],
        rrx: r[3],
        rry: r[4],
        rrz: r[5],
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

/// Validate the compiled operating state before solving it. Case movements
/// prescribe the pipe DOF, including Some(0). The legacy translation vector
/// instead moves an existing restraint or contact ground, with zero inert.
pub(crate) fn check_operating_movements(
    net: &PipingNetwork,
    condition: &str,
    model: &CompiledModel,
) -> Result<(), String> {
    let axes = ["X", "Y", "Z", "RX", "RY", "RZ"];
    let case = net.stress_data.cases.get(condition);
    if let Some(case) = case {
        for (&id, motion) in &case.movements {
            // A generated contact ground can have the ID of a stale node
            // and is fixed on all axes. It must never satisfy a pipe DOF.
            let pipe_node = net.node(id).is_some();
            for (axis, &value) in motion.iter().enumerate() {
                let Some(value) = value else { continue };
                if !value.is_finite() {
                    return Err(format!("{condition} N{id} {}: prescribed movements must be finite.", axes[axis]));
                }
                let represented = model.ope_input.supports.values().any(|s| {
                    s.node_id == id
                        && s.is_inclined != Some(true)
                        && [s.rx, s.ry, s.rz, s.rrx, s.rry, s.rrz][axis]
                        && [s.dx, s.dy, s.dz, s.drx, s.dry, s.drz][axis].unwrap_or(0.) == value
                });
                if !pipe_node || !represented {
                    return Err(format!("{condition} N{id} {}: prescribed movements require a matching restrained pipe axis. Check the support and any trimmed bend corner.", axes[axis]));
                }
            }
        }
    }
    for node in &net.nodes {
        let Some(values) = node.imposed_displacement_m else {
            continue;
        };
        let id = node.id;
        if case.and_then(|c| c.movement(id)).is_some() {
            continue; // Condition-specific values override the node default.
        }
        for (axis, value) in values.into_iter().enumerate() {
            if !value.is_finite() {
                return Err(format!("{condition} N{id} {}: prescribed movements must be finite.", axes[axis]));
            }
            if value == 0. {
                continue;
            }
            let represented = model.ope_input.supports.values().any(|s| {
                let on_pipe = s.node_id == id;
                let on_ground = model.ground_to_pipe.get(&s.node_id) == Some(&id)
                    && model
                        .gap_elements
                        .iter()
                        .any(|g| g.node_i == s.node_id && g.carries_translation(axis));
                (on_pipe || on_ground) && [s.dx, s.dy, s.dz][axis] == Some(value)
            });
            if !represented {
                return Err(format!("{condition} N{id} {}: prescribed movements cannot be applied to this support. Check the restrained axes.", axes[axis]));
            }
        }
    }
    Ok(())
}

pub(crate) fn check_review_movements(
    net: &PipingNetwork,
    condition: &str,
    model: &CompiledModel,
) -> Result<(), String> {
    let case = net.stress_data.cases.get(condition);
    let axes = ["X", "Y", "Z", "RX", "RY", "RZ"];
    // Both the static backbone and cycle solver start from SUS, which has
    // no prescribed OPE travel. Check the active inputs before the first step.
    for (&id, stops) in &net.stress_data.bilinear_stops {
        let movement = case.and_then(|c| c.movement(id));
        let imposed = net.nodes.iter().find(|n| n.id == id).and_then(|n| n.imposed_displacement_m);
        for stop in stops {
            let axis = stop.dof;
            let prescribed = match movement {
                Some(values) => values.get(axis).is_some_and(Option::is_some),
                None => imposed.is_some_and(|v| axis < 3 && v[axis] != 0.),
            };
            if prescribed {
                return Err(format!("{condition} N{id} {}: prescribed movements on a bilinear stop axis are unsupported.", axes[axis]));
            }
        }
    }
    check_operating_movements(net, condition, model)
}

fn with_imposed_disp(mut sup: SolverSupport3D, imposed: Option<Vec3>) -> SolverSupport3D {
    if let Some([dx, dy, dz]) = imposed {
        if sup.is_inclined.unwrap_or(false) {
            // Engine projects (dx, dy, dz) onto the inclined normal. A support that also holds
            // the vertical does so with a stiff spring `kz`, which takes no imposed `dz`.
            sup.dx = (dx != 0.0).then_some(dx);
            sup.dy = (dy != 0.0).then_some(dy);
            if sup.kz.is_none() {
                sup.dz = (dz != 0.0).then_some(dz);
            }
        } else {
            if sup.rx && dx != 0.0 {
                sup.dx = Some(dx);
            }
            if sup.ry && dy != 0.0 {
                sup.dy = Some(dy);
            }
            if sup.rz && dz != 0.0 {
                sup.dz = Some(dz);
            }
        }
    }
    sup
}

/// SIF source of a junction end at `node_id`, with the declared branch type of a tee.
fn junction_sif_source(source: EndSifSource, node_id: NodeId, junctions: &[Junction]) -> SifSource {
    let branch_type = || {
        junctions.iter().find_map(|j| match *j {
            Junction::Tee {
                node_id: n,
                branch_type,
                ..
            } if n == node_id => Some(branch_type),
            _ => None,
        })
    };
    match source {
        EndSifSource::TeeRun | EndSifSource::TeeBranch => SifSource::Tee {
            node_id,
            branch: source == EndSifSource::TeeBranch,
            branch_type: branch_type().flatten(),
        },
        EndSifSource::Reducer => SifSource::Reducer { node_id },
        EndSifSource::Flange => SifSource::Flange { node_id },
    }
}

/// The flexibility factor entered on an imported bend, when there is one, in place of the
/// B31J value `k_b31j` (the SIFs stay B31J's). Noted once per edge.
fn entered_bend_k(edge: &EdgeResolved<'_>, k_b31j: f64, node: NodeId, warnings: &mut Vec<String>) -> f64 {
    let Some(k) = edge.bend_flexibility_factor.filter(|k| k.is_finite() && *k > 0.0) else {
        return k_b31j;
    };
    // A bend modeled as several arc edges gets one note.
    let what = format!("flexibility factor k = {k} entered on the bend replaces the ASME B31J value {k_b31j:.3}");
    if !warnings.iter().any(|w| w.contains(&what)) {
        warnings.push(format!("Bend at node {node} (edge {}): {what}; the SIFs are B31J's.", edge.edge.id));
    }
    k
}

fn resolved_bend_factors(edge: &EdgeResolved<'_>, radius_m: f64) -> (f64, f64, f64) {
    bend_factors(
        edge.dims.od_m,
        edge.dims.wall_m,
        radius_m,
        edge.pressure_pa / 1000.0,
        edge.mat.e_ambient(),
        edge.bend_flanged_ends.unwrap_or(0),
    )
    .map_or((1.0, 1.0, 1.0), |factors| {
        (factors.k, factors.i_in, factors.i_out)
    })
}

fn with_case_movement(mut sup: SolverSupport3D, values: [Option<f64>; 6]) -> SolverSupport3D {
    for (value, fixed, spring, imposed) in [
        (values[0], &mut sup.rx, &mut sup.kx, &mut sup.dx),
        (values[1], &mut sup.ry, &mut sup.ky, &mut sup.dy),
        (values[2], &mut sup.rz, &mut sup.kz, &mut sup.dz),
        (values[3], &mut sup.rrx, &mut sup.krx, &mut sup.drx),
        (values[4], &mut sup.rry, &mut sup.kry, &mut sup.dry),
        (values[5], &mut sup.rrz, &mut sup.krz, &mut sup.drz),
    ] {
        if let Some(value) = value {
            *fixed = true;
            *spring = None;
            *imposed = (value != 0.0).then_some(value);
        }
    }
    sup
}

/// Vertical stiffness (kN/m) with which a guide or line stop on a horizontal run that is skewed in
/// plan holds the pipe down. Upstream Stabileo's inclined support restrains only its normal (here
/// the horizontal direction across or along the run), so the vertical is held by a global `kz`
/// spring on the same support, stiff against any pipe (DN600 Sch XS over 1 m axially is ~4e6 kN/m).
/// The piping fork of the engine held it exactly with `holds_vertical`; the difference is below
/// 1e-4 of the reaction.
pub(crate) const HOLD_VERTICAL_STIFFNESS_KN_M: f64 = 1.0e10;

fn linear_guide_support(nid: usize, run: Vec3, is_riser: bool) -> SolverSupport3D {
    if is_riser {
        return plain_support(nid, [true, true, false, false, false, false]);
    }
    let (h_run, lat) = horizontal_run_and_lateral(run);
    if h_run[0].abs() > 0.999 {
        plain_support(nid, [false, true, true, false, false, false])
    } else if h_run[1].abs() > 0.999 {
        plain_support(nid, [true, false, true, false, false, false])
    } else {
        let mut sup = plain_support(nid, [false; 6]);
        sup.is_inclined = Some(true);
        sup.normal_x = Some(lat[0]);
        sup.normal_y = Some(lat[1]);
        sup.normal_z = Some(0.0);
        sup.kz = Some(HOLD_VERTICAL_STIFFNESS_KN_M);
        sup
    }
}

fn linear_linestop_support(nid: usize, run: Vec3, is_riser: bool) -> SolverSupport3D {
    if is_riser {
        return plain_support(nid, [false, false, true, false, false, false]);
    }
    let (h_run, _) = horizontal_run_and_lateral(run);
    if h_run[0].abs() > 0.999 {
        plain_support(nid, [true, false, true, false, false, false])
    } else if h_run[1].abs() > 0.999 {
        plain_support(nid, [false, true, true, false, false, false])
    } else {
        let mut sup = plain_support(nid, [false; 6]);
        sup.is_inclined = Some(true);
        sup.normal_x = Some(h_run[0]);
        sup.normal_y = Some(h_run[1]);
        sup.normal_z = Some(0.0);
        sup.kz = Some(HOLD_VERTICAL_STIFFNESS_KN_M);
        sup
    }
}

/// Computes `(alpha_ref, dt_uniform)` such that `alpha_ref * dt_uniform == eps_th`
/// and `|alpha_ref| < 1e-3` (as required by `dedaliano-engine` thermal validation).
fn thermal_alpha_dt(eps_th: f64, dt_raw: f64) -> (f64, f64) {
    if dt_raw.abs() > 1e-9 {
        let alpha_eff = eps_th / dt_raw;
        if alpha_eff.is_finite() && alpha_eff.abs() < 5e-4 && alpha_eff.abs() > 1e-12 {
            return (alpha_eff, dt_raw);
        }
    }
    let alpha_ref = 1.0e-5;
    (alpha_ref, eps_th / alpha_ref)
}

fn pipe_run_direction(
    node_id: NodeId,
    node_edges: &BTreeMap<NodeId, Vec<usize>>,
    resolved_edges: &[EdgeResolved<'_>],
    node_map: &BTreeMap<NodeId, &PipingNode>,
) -> Vec3 {
    let Some(indices) = node_edges.get(&node_id) else {
        return [1.0, 0.0, 0.0];
    };
    let mut sum = [0.0, 0.0, 0.0];
    let mut first_dir: Option<Vec3> = None;
    for &idx in indices {
        let e = resolved_edges[idx].edge;
        let a = node_map[&e.from].position;
        let b = node_map[&e.to].position;
        let dir = normalize3(sub3(b, a));
        if first_dir.is_none() {
            first_dir = Some(dir);
        }
        // Align edge vector consistently with the first connected edge.
        let sign = if let Some(ref f) = first_dir {
            if dot3(dir, *f) < 0.0 { -1.0 } else { 1.0 }
        } else {
            1.0
        };
        sum = add3(sum, scale3(dir, sign));
    }
    if norm3(sum) > 1e-6 {
        normalize3(sum)
    } else {
        first_dir.unwrap_or([1.0, 0.0, 0.0])
    }
}

fn horizontal_run_and_lateral(run: Vec3) -> (Vec3, Vec3) {
    let h_len = run[0].hypot(run[1]);
    let h_run = if h_len > 1e-9 {
        [run[0] / h_len, run[1] / h_len, 0.0]
    } else {
        [1.0, 0.0, 0.0]
    };
    let lat = [-h_run[1], h_run[0], 0.0];
    (h_run, lat)
}

fn nearest_horizontal_axis(v: Vec3) -> usize {
    if v[1].abs() >= v[0].abs() { 1 } else { 0 }
}

/// Computes local penalty stiffnesses (kN/m) per support node based on
/// `10_000 * 3 * E * I / span^3` (matching Stabileo's CAESAR II contact practice).
fn compute_support_penalties(
    supported: &BTreeSet<NodeId>,
    elements: &HashMap<String, SolverElement3D>,
    coords: &HashMap<usize, Vec3>,
    materials: &HashMap<String, SolverMaterial>,
    sections: &HashMap<String, SolverSection3D>,
) -> BTreeMap<NodeId, f64> {
    let mut adj: HashMap<usize, Vec<(usize, f64)>> = HashMap::new();
    let mut best_ei_kn_m2: HashMap<usize, f64> = HashMap::new();

    for elem in elements.values() {
        let Some(&pa) = coords.get(&elem.node_i) else { continue };
        let Some(&pb) = coords.get(&elem.node_j) else { continue };
        let len = dist3(pa, pb);
        if !(len > 0.0) {
            continue;
        }
        adj.entry(elem.node_i).or_default().push((elem.node_j, len));
        adj.entry(elem.node_j).or_default().push((elem.node_i, len));

        let e_mpa = materials
            .get(&elem.material_id.to_string())
            .map(|m| m.e)
            .unwrap_or(200_000.0);
        let i_m4 = sections
            .get(&elem.section_id.to_string())
            .map(|s| s.iy.max(s.iz))
            .unwrap_or(1e-5);
        let ei = e_mpa * 1000.0 * i_m4;
        for nid in [elem.node_i, elem.node_j] {
            let entry = best_ei_kn_m2.entry(nid).or_insert(0.0);
            if ei > *entry {
                *entry = ei;
            }
        }
    }

    let mut out = BTreeMap::new();
    for &start in supported {
        // Dijkstra along frame elements to nearest other supported node.
        let mut dist_map: HashMap<usize, f64> = HashMap::new();
        dist_map.insert(start, 0.0);
        let mut queue: Vec<usize> = vec![start];
        let mut span = 0.0_f64;

        while !queue.is_empty() {
            queue.sort_by(|a, b| {
                dist_map[a]
                    .partial_cmp(&dist_map[b])
                    .unwrap_or(std::cmp::Ordering::Equal)
            });
            let u = queue.remove(0);
            let d_u = dist_map[&u];
            if u != start && supported.contains(&u) {
                span = d_u;
                break;
            }
            if let Some(nbs) = adj.get(&u) {
                for &(v, w) in nbs {
                    let next = d_u + w;
                    if dist_map.get(&v).is_some_and(|&prev| prev <= next) {
                        continue;
                    }
                    dist_map.insert(v, next);
                    queue.push(v);
                }
            }
        }

        if !(span > 0.0) {
            span = adj
                .get(&start)
                .into_iter()
                .flatten()
                .map(|&(_, w)| w)
                .fold(f64::INFINITY, f64::min);
            if !span.is_finite() || span <= 0.0 {
                span = 1.0;
            }
        }
        let span_eff = span.max(0.25);
        let ei = best_ei_kn_m2.get(&start).copied().unwrap_or(2e6);
        let penalty = (10_000.0 * 3.0 * ei / span_eff.powi(3)).clamp(1.0e4, 1.0e10);
        out.insert(start, penalty);
    }
    out
}

/// Rigid component attached to a bend end, for ASME B31J-2017 Table 1-1 Note (2): the id of
/// the valve or pump edge that continues the bend leg in line at `far`, when the straight pipe
/// between the tangent point and `far` (`straight_m`) is no longer than `0.1·D^1.4/T^0.4`.
/// Note (2) says "attached" and gives no length; that one is the length within which B31J
/// calls a rigid component adjacent to a branch connection (paragraph after Note (7)), with
/// `D` the mean diameter and `T` the wall of the bend's pipe.
fn rigid_at_bend_end(
    edges: &[EdgeResolved<'_>],
    node_edges: &BTreeMap<NodeId, Vec<usize>>,
    far: NodeId,
    straight_m: f64,
    dims: PipeDimensions,
) -> Option<EdgeId> {
    let mean_d = dims.od_m - dims.wall_m;
    let adjacent_m = 0.1 * mean_d.powf(1.4) / dims.wall_m.powf(0.4);
    let at_far = node_edges.get(&far)?;
    if straight_m.is_nan() || straight_m > adjacent_m || at_far.len() != 2 {
        return None;
    }
    at_far
        .iter()
        .map(|&idx| &edges[idx])
        .find(|re| re.is_rigid)
        .map(|re| re.edge.id)
}

fn other_node(edge: &PipingEdge, node: NodeId) -> NodeId {
    if edge.from == node { edge.to } else { edge.from }
}

fn add3(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

fn sub3(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn scale3(a: Vec3, s: f64) -> Vec3 {
    [a[0] * s, a[1] * s, a[2] * s]
}

fn neg3(a: Vec3) -> Vec3 {
    [-a[0], -a[1], -a[2]]
}

fn dot3(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn norm3(a: Vec3) -> f64 {
    (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt()
}

fn dist3(a: Vec3, b: Vec3) -> f64 {
    norm3(sub3(b, a))
}

fn normalize3(a: Vec3) -> Vec3 {
    let n = norm3(a);
    if n > 0.0 {
        [a[0] / n, a[1] / n, a[2] / n]
    } else {
        [1.0, 0.0, 0.0]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use dedaliano_engine::solver::linear::solve_3d;

    #[test]
    fn branch_connector_stiffness_acts_about_the_global_axis_it_names() {
        // Node 1 is fixed; the branch connector joins it to a coincident node 2 loaded by 1000 kN and a unit
        // moment about each global axis in turn. Node 2 must rotate 1/K about that axis only.
        let stiffness = [1.0e4, 2.0e4, 5.0e4];
        let fitting = FittingSpec {
            element_id: 1,
            node_id: 1,
            stiffness_knm_per_rad: stiffness,
            directional: true,
            axes: None,
            joint_stiffness_knm_per_rad: [0.0; 3],
            surface_offset_m: 0.0,
            sif_at_intersection: false,
        };
        for axis in 0..3 {
            let mut nodes = HashMap::new();
            for (id, x) in [(1, 0.0), (2, 0.0), (3, 1.0)] {
                nodes.insert(id.to_string(), SolverNode3D { id, x, y: 0.0, z: 0.0 });
            }
            let mut supports = HashMap::new();
            for id in [1, 3] {
                supports.insert(id.to_string(), plain_support(id, [true; 6]));
            }
            // A frame between the two fixed nodes gives the model rotational DOFs and adds
            // no stiffness at node 2.
            let materials = HashMap::from([("1".to_string(), SolverMaterial { id: 1, e: 2.0e8, nu: 0.3 })]);
            let sections = HashMap::from([(
                "1".to_string(),
                SolverSection3D {
                    id: 1,
                    name: None,
                    a: 1e-2,
                    iy: 1e-4,
                    iz: 1e-4,
                    j: 2e-4,
                    cw: None,
                    as_y: None,
                    as_z: None,
                    shear_center_y: None,
                    shear_center_z: None,
                },
            )]);
            let elements = HashMap::from([(
                "1".to_string(),
                SolverElement3D {
                    id: 1,
                    elem_type: "frame".into(),
                    node_i: 1,
                    node_j: 3,
                    material_id: 1,
                    section_id: 1,
                    release_my_start: false,
                    release_my_end: false,
                    release_mz_start: false,
                    release_mz_end: false,
                    release_t_start: false,
                    release_t_end: false,
                    local_yx: None,
                    local_yy: None,
                    local_yz: None,
                    roll_angle: None,
                },
            )]);
            let mut m = [0.0; 3];
            m[axis] = 1.0;
            let loads = vec![SolverLoad3D::Nodal(SolverNodalLoad3D {
                node_id: 2,
                fx: 1000.0 * m[0],
                fy: 1000.0 * m[1],
                fz: 1000.0 * m[2],
                mx: m[0],
                my: m[1],
                mz: m[2],
                bw: None,
            })];
            let mut input = build_solver_input(nodes, materials, sections, elements, supports, loads);
            input.connectors.insert("1".into(), ConnectorElement { id: 1, ..fitting_connector(&fitting, 1, 2) });
            let res = solve_3d(&input).unwrap();
            let d = res.displacements.iter().find(|d| d.node_id == 2).unwrap();
            let slip = [d.ux, d.uy, d.uz];
            assert!((slip[axis] - 4e-9).abs() < 1e-15, "axis {axis}: {slip:?}");
            let rot = [d.rx, d.ry, d.rz];
            assert!(
                (rot[axis] * stiffness[axis] - 1.0).abs() < 1e-6,
                "axis {axis}: rotation {:?}",
                rot
            );
            for other in (0..3).filter(|&o| o != axis) {
                assert!(rot[other].abs() < 1e-12, "axis {axis}: coupling {:?}", rot);
            }
        }
    }
}
