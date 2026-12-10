use piping_ir::{
    lookup_pipe, validate_network, EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, ObstacleBox,
    OperatingCondition, PipingEdge, PipingNetwork, PipingNode, SupportKind, Vec3,
};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::{BTreeMap, BinaryHeap, HashMap};

/// Sentinel clearance reported when no obstacles, existing pipes, or non-adjacent self-segments exist.
const NO_PAIRS_CLEARANCE_M: f64 = 1_000.0;
/// Coordinate deduplication tolerance for Hanan lattice plane generation (m).
const COORD_DEDUP_TOL_M: f64 = 1e-4;
/// Safety margin added to inflated obstacle/pipe clearance planes so exact clearance checks
/// never fail due to floating-point rounding (m).
const CLEARANCE_SAFETY_M: f64 = 5e-4;
/// Standard long-radius 90-degree elbow minor loss coefficient K.
const ELBOW_MINOR_LOSS_K: f64 = 0.25;
/// Standard commercial carbon steel absolute wall roughness (m).
const DEFAULT_STEEL_ROUGHNESS_M: f64 = 4.5e-5;
/// Default ambient installation temperature (°C).
const DEFAULT_INSTALL_TEMP_C: f64 = 21.0;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct RouteOptions {
    pub dn: u32,
    pub schedule: String,
    /// Minimum required free clearance beyond pipe outer radius + obstacle margin (m).
    pub min_clearance_m: f64,
    /// Equivalent straight-pipe length penalized per 90° bend to minimize elbows (m).
    pub bend_penalty_m: f64,
    /// Optional preferred pipe-rack elevation Z (m); horizontal runs at this elevation
    /// incur zero elevation-deviation penalty.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preferred_elevation_z: Option<f64>,
    /// Cost weight per horizontal meter per meter of vertical deviation from `preferred_elevation_z`.
    pub elevation_deviation_weight: f64,
    /// Extra search-space margin added outside the bounding box of endpoints and obstacles (m).
    pub bounds_margin_m: f64,
    /// Maximum A* state expansions before aborting search.
    pub max_expansions: usize,
}

impl Default for RouteOptions {
    fn default() -> Self {
        Self {
            dn: 150,
            schedule: "40".to_string(),
            min_clearance_m: 0.15,
            bend_penalty_m: 1.5,
            preferred_elevation_z: None,
            elevation_deviation_weight: 0.15,
            bounds_margin_m: 3.0,
            max_expansions: 50_000,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RouteRequest {
    pub start: Vec3,
    pub end: Vec3,
    /// Optional start nozzle exit direction (snapped to dominant cardinal axis).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_direction: Option<Vec3>,
    /// Optional destination nozzle axis (snapped to dominant cardinal axis).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_direction: Option<Vec3>,
    #[serde(default)]
    pub obstacles: Vec<ObstacleBox>,
    /// Existing pipe segments `(p0, p1, outer_radius_m)` to maintain clearance against.
    #[serde(default)]
    pub existing_pipes: Vec<(Vec3, Vec3, f64)>,
    #[serde(default)]
    pub options: RouteOptions,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RouteResult {
    /// Simplified orthogonal polyline containing start, true 90° corners, and end.
    pub waypoints: Vec<Vec3>,
    pub total_length_m: f64,
    pub bend_count: usize,
    pub min_clearance_m: f64,
    pub nodes_expanded: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[repr(u8)]
enum Dir {
    PosX = 0,
    NegX = 1,
    PosY = 2,
    NegY = 3,
    PosZ = 4,
    NegZ = 5,
}

const ALL_DIRS: [Dir; 6] = [
    Dir::PosX,
    Dir::NegX,
    Dir::PosY,
    Dir::NegY,
    Dir::PosZ,
    Dir::NegZ,
];

const NO_DIR_CODE: u8 = 6;

impl Dir {
    fn from_code(code: u8) -> Option<Self> {
        match code {
            0 => Some(Dir::PosX),
            1 => Some(Dir::NegX),
            2 => Some(Dir::PosY),
            3 => Some(Dir::NegY),
            4 => Some(Dir::PosZ),
            5 => Some(Dir::NegZ),
            _ => None,
        }
    }

    fn code(self) -> u8 {
        self as u8
    }

    fn axis(self) -> usize {
        match self {
            Dir::PosX | Dir::NegX => 0,
            Dir::PosY | Dir::NegY => 1,
            Dir::PosZ | Dir::NegZ => 2,
        }
    }

    fn sign(self) -> f64 {
        match self {
            Dir::PosX | Dir::PosY | Dir::PosZ => 1.0,
            Dir::NegX | Dir::NegY | Dir::NegZ => -1.0,
        }
    }

    fn is_horizontal(self) -> bool {
        !matches!(self, Dir::PosZ | Dir::NegZ)
    }

    fn opposite(self) -> Self {
        match self {
            Dir::PosX => Dir::NegX,
            Dir::NegX => Dir::PosX,
            Dir::PosY => Dir::NegY,
            Dir::NegY => Dir::PosY,
            Dir::PosZ => Dir::NegZ,
            Dir::NegZ => Dir::PosZ,
        }
    }

    fn unit_vec(self) -> Vec3 {
        match self {
            Dir::PosX => [1.0, 0.0, 0.0],
            Dir::NegX => [-1.0, 0.0, 0.0],
            Dir::PosY => [0.0, 1.0, 0.0],
            Dir::NegY => [0.0, -1.0, 0.0],
            Dir::PosZ => [0.0, 0.0, 1.0],
            Dir::NegZ => [0.0, 0.0, -1.0],
        }
    }

    fn from_vec3(v: Vec3) -> Result<Self, String> {
        if !v.iter().all(|c| c.is_finite()) {
            return Err("nozzle direction vector must contain finite components".to_string());
        }
        let ax = v[0].abs();
        let ay = v[1].abs();
        let az = v[2].abs();
        let max_c = ax.max(ay).max(az);
        if max_c <= 1e-12 {
            return Err("nozzle direction vector must be non-zero".to_string());
        }
        if ax >= ay && ax >= az {
            Ok(if v[0] >= 0.0 { Dir::PosX } else { Dir::NegX })
        } else if ay >= ax && ay >= az {
            Ok(if v[1] >= 0.0 { Dir::PosY } else { Dir::NegY })
        } else {
            Ok(if v[2] >= 0.0 { Dir::PosZ } else { Dir::NegZ })
        }
    }
}

struct NormalizedObstacle<'a> {
    name: &'a str,
    min: Vec3,
    max: Vec3,
    margin_m: f64,
}

struct Lattice {
    xs: Vec<f64>,
    ys: Vec<f64>,
    zs: Vec<f64>,
    start_idx: (usize, usize, usize),
    end_idx: (usize, usize, usize),
}

impl Lattice {
    fn point(&self, ix: usize, iy: usize, iz: usize) -> Vec3 {
        [self.xs[ix], self.ys[iy], self.zs[iz]]
    }

    fn step(&self, ix: usize, iy: usize, iz: usize, dir: Dir) -> Option<(usize, usize, usize)> {
        match dir {
            Dir::PosX => (ix + 1 < self.xs.len()).then_some((ix + 1, iy, iz)),
            Dir::NegX => ix.checked_sub(1).map(|nx| (nx, iy, iz)),
            Dir::PosY => (iy + 1 < self.ys.len()).then_some((ix, iy + 1, iz)),
            Dir::NegY => iy.checked_sub(1).map(|ny| (ix, ny, iz)),
            Dir::PosZ => (iz + 1 < self.zs.len()).then_some((ix, iy, iz + 1)),
            Dir::NegZ => iz.checked_sub(1).map(|nz| (ix, iy, nz)),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
struct StateKey {
    ix: u16,
    iy: u16,
    iz: u16,
    dir: u8,
    can_turn: bool,
}

#[derive(Debug, Clone, Copy)]
struct OpenEntry {
    f_cost: f64,
    g_cost: f64,
    run_len: f64,
    state: StateKey,
}

impl PartialEq for OpenEntry {
    fn eq(&self, other: &Self) -> bool {
        self.f_cost.to_bits() == other.f_cost.to_bits()
            && self.g_cost.to_bits() == other.g_cost.to_bits()
            && self.state == other.state
    }
}

impl Eq for OpenEntry {}

impl PartialOrd for OpenEntry {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for OpenEntry {
    fn cmp(&self, other: &Self) -> Ordering {
        // Min-heap on f_cost; tie-break by preferring larger g_cost (smaller h_cost),
        // then deterministic StateKey order.
        other
            .f_cost
            .total_cmp(&self.f_cost)
            .then_with(|| self.g_cost.total_cmp(&other.g_cost))
            .then_with(|| other.state.cmp(&self.state))
    }
}

/// Computes an obstacle-aware, bend-minimizing 3D orthogonal pipe route from `req.start` to
/// `req.end` using a continuous-coordinate 3D Hanan lattice and direction-aware A* search.
///
/// Every candidate segment is verified analytically against all `obstacles` (capsule-vs-AABB)
/// and `existing_pipes` (capsule-vs-capsule) so the resulting polyline satisfies
/// `min_clearance_m` with zero collisions.
pub fn route_pipe_3d(req: &RouteRequest) -> Result<RouteResult, String> {
    validate_request(req)?;

    let pipe_dim = lookup_pipe(req.options.dn, &req.options.schedule).ok_or_else(|| {
        format!(
            "unknown pipe size DN{} Sch {}",
            req.options.dn, req.options.schedule
        )
    })?;
    let pipe_outer_radius = 0.5 * pipe_dim.od_m;

    let start_dir = match req.start_direction {
        Some(v) => Some(Dir::from_vec3(v)?),
        None => None,
    };
    let end_dir = match req.end_direction {
        Some(v) => Some(Dir::from_vec3(v)?),
        None => None,
    };

    let obstacles: Vec<NormalizedObstacle<'_>> = req
        .obstacles
        .iter()
        .map(|obs| NormalizedObstacle {
            name: obs.name.as_str(),
            min: [
                obs.min[0].min(obs.max[0]),
                obs.min[1].min(obs.max[1]),
                obs.min[2].min(obs.max[2]),
            ],
            max: [
                obs.min[0].max(obs.max[0]),
                obs.min[1].max(obs.max[1]),
                obs.min[2].max(obs.max[2]),
            ],
            margin_m: obs.margin_m,
        })
        .collect();

    // Check that start and end endpoints themselves do not violate required clearance.
    check_endpoint_clearance(
        "start",
        req.start,
        pipe_outer_radius,
        &obstacles,
        &req.existing_pipes,
        req.options.min_clearance_m,
    )?;
    check_endpoint_clearance(
        "end",
        req.end,
        pipe_outer_radius,
        &obstacles,
        &req.existing_pipes,
        req.options.min_clearance_m,
    )?;

    let standoff_m = (3.0 * pipe_dim.od_m)
        .max(2.0 * pipe_outer_radius + req.options.min_clearance_m + 0.05)
        .max(0.5);

    let lattice = build_hanan_lattice(
        req,
        &obstacles,
        pipe_outer_radius,
        start_dir,
        end_dir,
        standoff_m,
    )?;

    let min_self_sep = 2.0 * pipe_outer_radius + req.options.min_clearance_m + CLEARANCE_SAFETY_M;

    // First run with interior-leg separation enforced (prevents self-clearance collisions on Z/U jogs).
    // If tightly constrained geometry leaves no such route, retry without the interior-leg constraint.
    let (raw_path, nodes_expanded) = match run_astar(
        &lattice,
        req,
        &obstacles,
        pipe_outer_radius,
        start_dir,
        end_dir,
        min_self_sep,
        true,
    ) {
        Ok(res) => res,
        Err(_) => run_astar(
            &lattice,
            req,
            &obstacles,
            pipe_outer_radius,
            start_dir,
            end_dir,
            min_self_sep,
            false,
        )?,
    };

    let waypoints = simplify_orthogonal_path(&raw_path);
    if waypoints.len() < 2 {
        return Err("routing produced a degenerate polyline".to_string());
    }

    let mut total_length_m = 0.0;
    for seg in waypoints.windows(2) {
        total_length_m += vec_dist(seg[0], seg[1]);
    }
    let bend_count = waypoints.len().saturating_sub(2);
    let min_clearance_m = evaluate_polyline_clearance(
        &waypoints,
        pipe_outer_radius,
        &obstacles,
        &req.existing_pipes,
    );

    if min_clearance_m < req.options.min_clearance_m {
        return Err(format!(
            "routed polyline failed clearance verification ({:.4} m < {:.4} m)",
            min_clearance_m, req.options.min_clearance_m
        ));
    }

    Ok(RouteResult {
        waypoints,
        total_length_m,
        bend_count,
        min_clearance_m,
        nodes_expanded,
    })
}

/// Converts a `RouteResult` together with pipe sizing, fluid, material, operating condition,
/// boundary hydraulics, and obstacles into a validated, end-anchored `PipingNetwork` with
/// long-radius (ASME B16.9, `1.5 * NPS`) elbows at all interior corners.
#[allow(clippy::too_many_arguments)]
pub fn build_routed_network(
    name: impl Into<String>,
    route: &RouteResult,
    dn: u32,
    schedule: &str,
    fluid: Fluid,
    material: MaterialSpec,
    condition: OperatingCondition,
    reservoir_head_m: f64,
    demand_m3_s: f64,
    obstacles: Vec<ObstacleBox>,
) -> Result<PipingNetwork, String> {
    if route.waypoints.len() < 2 {
        return Err("route must contain at least 2 waypoints".to_string());
    }
    if !reservoir_head_m.is_finite() {
        return Err("reservoir_head_m must be finite".to_string());
    }
    if !demand_m3_s.is_finite() {
        return Err("demand_m3_s must be finite".to_string());
    }

    let dim = lookup_pipe(dn, schedule)
        .ok_or_else(|| format!("unknown pipe size DN{} Sch {}", dn, schedule))?;
    let long_radius_m = dim.long_radius_m();

    let mat_key = "pipe_material".to_string();
    let mut materials = BTreeMap::new();
    materials.insert(mat_key.clone(), material);

    let n = route.waypoints.len();
    let mut nodes = Vec::with_capacity(n);
    for (idx, &pos) in route.waypoints.iter().enumerate() {
        let id = idx + 1;
        let (node_name, hydraulic, support) = if idx == 0 {
            (
                "N_START".to_string(),
                HydraulicNodeKind::Reservoir {
                    total_head_m: reservoir_head_m,
                },
                SupportKind::Anchor,
            )
        } else if idx + 1 == n {
            (
                "N_END".to_string(),
                HydraulicNodeKind::Junction { demand_m3_s },
                SupportKind::Anchor,
            )
        } else {
            (
                format!("N_BEND_{}", idx),
                HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                SupportKind::Free,
            )
        };

        nodes.push(PipingNode {
            id,
            name: Some(node_name),
            position: pos,
            hydraulic,
            support,
            imposed_displacement_m: None,
            external_load_kn: None,
        });
    }

    let mut edges = Vec::with_capacity(n - 1);
    for idx in 0..(n - 1) {
        let from_id = idx + 1;
        let to_id = idx + 2;
        let has_bend_at_to = to_id < n;

        edges.push(PipingEdge {
            hydraulic_data: Default::default(),
            id: idx + 1,
            name: Some(format!("P_SEG_{}", idx + 1)),
            from: from_id,
            to: to_id,
            kind: EdgeKind::Pipe {
                dn,
                schedule: schedule.to_string(),
                roughness_m: DEFAULT_STEEL_ROUGHNESS_M,
                minor_loss_k: if has_bend_at_to {
                    ELBOW_MINOR_LOSS_K
                } else {
                    0.0
                },
                bend_radius_m: if has_bend_at_to {
                    Some(long_radius_m)
                } else {
                    None
                },
                insulation_thickness_m: 0.0,
                insulation_density_kg_m3: 0.0,
            },
            material: mat_key.clone(),
        });
    }

    let net = PipingNetwork {
        version: 1,
        name: name.into(),
        install_temperature_c: DEFAULT_INSTALL_TEMP_C,
        fluid,
        materials,
        conditions: vec![condition],
        nodes,
        edges,
        stress_data: Default::default(),
        obstacles,
    };

    validate_network(&net)
        .map_err(|errs| format!("built routed network failed validation: {:?}", errs))?;

    Ok(net)
}

fn validate_request(req: &RouteRequest) -> Result<(), String> {
    if !req.start.iter().all(|v| v.is_finite()) {
        return Err("start coordinates must be finite".to_string());
    }
    if !req.end.iter().all(|v| v.is_finite()) {
        return Err("end coordinates must be finite".to_string());
    }
    if vec_dist(req.start, req.end) <= 1e-6 {
        return Err("start and end points must be distinct".to_string());
    }
    if !(req.options.min_clearance_m.is_finite() && req.options.min_clearance_m >= 0.0) {
        return Err("min_clearance_m must be finite and non-negative".to_string());
    }
    if !(req.options.bend_penalty_m.is_finite() && req.options.bend_penalty_m >= 0.0) {
        return Err("bend_penalty_m must be finite and non-negative".to_string());
    }
    if !(req.options.elevation_deviation_weight.is_finite()
        && req.options.elevation_deviation_weight >= 0.0)
    {
        return Err("elevation_deviation_weight must be finite and non-negative".to_string());
    }
    if let Some(z_pref) = req.options.preferred_elevation_z {
        if !z_pref.is_finite() {
            return Err("preferred_elevation_z must be finite".to_string());
        }
    }
    if !(req.options.bounds_margin_m.is_finite() && req.options.bounds_margin_m >= 0.0) {
        return Err("bounds_margin_m must be finite and non-negative".to_string());
    }
    if req.options.max_expansions == 0 {
        return Err("max_expansions must be greater than zero".to_string());
    }
    for obs in &req.obstacles {
        if !obs.min.iter().all(|v| v.is_finite())
            || !obs.max.iter().all(|v| v.is_finite())
            || !obs.margin_m.is_finite()
        {
            return Err(format!(
                "obstacle '{}' has non-finite geometry or margin",
                obs.name
            ));
        }
    }
    for (idx, &(a, b, r)) in req.existing_pipes.iter().enumerate() {
        if !a.iter().all(|v| v.is_finite())
            || !b.iter().all(|v| v.is_finite())
            || !(r.is_finite() && r >= 0.0)
        {
            return Err(format!(
                "existing pipe {} has non-finite coordinates or negative radius",
                idx
            ));
        }
    }
    Ok(())
}

fn check_endpoint_clearance(
    label: &str,
    pt: Vec3,
    pipe_outer_radius: f64,
    obstacles: &[NormalizedObstacle<'_>],
    existing_pipes: &[(Vec3, Vec3, f64)],
    min_clearance_m: f64,
) -> Result<(), String> {
    for obs in obstacles {
        let dist = point_to_aabb_dist_sq(pt, obs.min, obs.max).sqrt();
        let clearance = dist - pipe_outer_radius - obs.margin_m;
        if clearance < min_clearance_m {
            return Err(format!(
                "{} point violates clearance against obstacle '{}' ({:.4} m < {:.4} m)",
                label, obs.name, clearance, min_clearance_m
            ));
        }
    }
    for (idx, &(a, b, r_other)) in existing_pipes.iter().enumerate() {
        let dist = point_to_segment_dist_sq(pt, a, b).sqrt();
        let clearance = dist - pipe_outer_radius - r_other;
        if clearance < min_clearance_m {
            return Err(format!(
                "{} point violates clearance against existing pipe {} ({:.4} m < {:.4} m)",
                label, idx, clearance, min_clearance_m
            ));
        }
    }
    Ok(())
}

fn build_hanan_lattice(
    req: &RouteRequest,
    obstacles: &[NormalizedObstacle<'_>],
    pipe_outer_radius: f64,
    start_dir: Option<Dir>,
    end_dir: Option<Dir>,
    standoff_m: f64,
) -> Result<Lattice, String> {
    let mut pinned: [Vec<f64>; 3] = [
        vec![req.start[0], req.end[0]],
        vec![req.start[1], req.end[1]],
        vec![req.start[2], req.end[2]],
    ];
    if let Some(z_pref) = req.options.preferred_elevation_z {
        pinned[2].push(z_pref);
    }

    let mut candidates: [Vec<f64>; 3] = [Vec::new(), Vec::new(), Vec::new()];

    if let Some(sdir) = start_dir {
        let u = sdir.unit_vec();
        for k in 0..3 {
            if u[k] != 0.0 {
                candidates[k].push(req.start[k] + u[k] * standoff_m);
            }
        }
    }
    if let Some(edir) = end_dir {
        let u = edir.unit_vec();
        for k in 0..3 {
            if u[k] != 0.0 {
                candidates[k].push(req.end[k] + u[k] * standoff_m);
                candidates[k].push(req.end[k] - u[k] * standoff_m);
            }
        }
    }

    for obs in obstacles {
        let inflate =
            pipe_outer_radius + obs.margin_m.max(0.0) + req.options.min_clearance_m + CLEARANCE_SAFETY_M;
        for k in 0..3 {
            candidates[k].push(obs.min[k] - inflate);
            candidates[k].push(obs.max[k] + inflate);
        }
    }

    for &(a, b, r_other) in &req.existing_pipes {
        let inflate =
            pipe_outer_radius + r_other.max(0.0) + req.options.min_clearance_m + CLEARANCE_SAFETY_M;
        for k in 0..3 {
            let lo = a[k].min(b[k]);
            let hi = a[k].max(b[k]);
            candidates[k].push(lo - inflate);
            candidates[k].push(hi + inflate);
        }
    }

    // Add outer boundary planes around the full envelope of pinned & obstacle planes.
    for k in 0..3 {
        let mut lo = f64::INFINITY;
        let mut hi = f64::NEG_INFINITY;
        for &v in pinned[k].iter().chain(candidates[k].iter()) {
            lo = lo.min(v);
            hi = hi.max(v);
        }
        if req.options.bounds_margin_m > COORD_DEDUP_TOL_M {
            candidates[k].push(lo - req.options.bounds_margin_m);
            candidates[k].push(hi + req.options.bounds_margin_m);
        }
    }

    let xs = merge_axis_coords(&pinned[0], &candidates[0]);
    let ys = merge_axis_coords(&pinned[1], &candidates[1]);
    let zs = merge_axis_coords(&pinned[2], &candidates[2]);

    if xs.len() > u16::MAX as usize
        || ys.len() > u16::MAX as usize
        || zs.len() > u16::MAX as usize
    {
        return Err("Hanan lattice exceeds maximum supported axis resolution".to_string());
    }

    let start_idx = (
        find_coord_idx(&xs, req.start[0])?,
        find_coord_idx(&ys, req.start[1])?,
        find_coord_idx(&zs, req.start[2])?,
    );
    let end_idx = (
        find_coord_idx(&xs, req.end[0])?,
        find_coord_idx(&ys, req.end[1])?,
        find_coord_idx(&zs, req.end[2])?,
    );

    Ok(Lattice {
        xs,
        ys,
        zs,
        start_idx,
        end_idx,
    })
}

fn merge_axis_coords(pinned_raw: &[f64], candidates_raw: &[f64]) -> Vec<f64> {
    let mut pinned = pinned_raw.to_vec();
    pinned.sort_by(|a, b| a.total_cmp(b));
    let mut pinned_dedup = Vec::with_capacity(pinned.len());
    for v in pinned {
        if pinned_dedup
            .last()
            .map_or(true, |&prev: &f64| (v - prev).abs() > 1e-9)
        {
            pinned_dedup.push(v);
        }
    }

    let mut cand = candidates_raw.to_vec();
    cand.sort_by(|a, b| a.total_cmp(b));
    let mut cand_dedup = Vec::with_capacity(cand.len());
    for v in cand {
        if cand_dedup
            .last()
            .map_or(true, |&prev: &f64| (v - prev).abs() > COORD_DEDUP_TOL_M)
        {
            cand_dedup.push(v);
        }
    }

    let mut out = pinned_dedup.clone();
    for v in cand_dedup {
        let too_close_to_pinned = pinned_dedup.iter().any(|&p| (v - p).abs() <= 1e-6);
        if !too_close_to_pinned {
            out.push(v);
        }
    }
    out.sort_by(|a, b| a.total_cmp(b));
    out
}

fn find_coord_idx(coords: &[f64], target: f64) -> Result<usize, String> {
    coords
        .iter()
        .enumerate()
        .min_by(|(_, a), (_, b)| (*a - target).abs().total_cmp(&(*b - target).abs()))
        .and_then(|(idx, &val)| ((val - target).abs() <= 1e-6).then_some(idx))
        .ok_or_else(|| format!("failed to locate coordinate {:.6} in Hanan lattice", target))
}

#[allow(clippy::too_many_arguments)]
fn run_astar(
    lattice: &Lattice,
    req: &RouteRequest,
    obstacles: &[NormalizedObstacle<'_>],
    pipe_outer_radius: f64,
    start_dir: Option<Dir>,
    end_dir: Option<Dir>,
    min_self_sep: f64,
    enforce_min_interior_leg: bool,
) -> Result<(Vec<Vec3>, usize), String> {
    let start_key = StateKey {
        ix: lattice.start_idx.0 as u16,
        iy: lattice.start_idx.1 as u16,
        iz: lattice.start_idx.2 as u16,
        dir: NO_DIR_CODE,
        can_turn: true,
    };

    let mut open = BinaryHeap::new();
    let mut best_g: HashMap<StateKey, f64> = HashMap::new();
    let mut came_from: HashMap<StateKey, StateKey> = HashMap::new();

    let h0 = heuristic(req.start, req.end, start_dir, req.options.bend_penalty_m);
    best_g.insert(start_key, 0.0);
    open.push(OpenEntry {
        f_cost: h0,
        g_cost: 0.0,
        run_len: 0.0,
        state: start_key,
    });

    let mut nodes_expanded = 0usize;

    while let Some(curr) = open.pop() {
        if let Some(&recorded_g) = best_g.get(&curr.state) {
            if curr.g_cost > recorded_g + 1e-12 {
                continue;
            }
        }

        let ix = curr.state.ix as usize;
        let iy = curr.state.iy as usize;
        let iz = curr.state.iz as usize;

        if (ix, iy, iz) == lattice.end_idx {
            let path = reconstruct_path(lattice, &came_from, curr.state);
            return Ok((path, nodes_expanded));
        }

        nodes_expanded += 1;
        if nodes_expanded > req.options.max_expansions {
            return Err(format!(
                "A* routing exceeded max_expansions ({})",
                req.options.max_expansions
            ));
        }

        let u_pos = lattice.point(ix, iy, iz);
        let curr_dir = Dir::from_code(curr.state.dir);
        let at_start = curr_dir.is_none();

        for next_dir in ALL_DIRS {
            // Enforce optional start nozzle exit direction on the first step.
            if at_start {
                if let Some(sdir) = start_dir {
                    if next_dir != sdir {
                        continue;
                    }
                }
            }

            // Never reverse 180° onto the incoming segment.
            if let Some(prev_dir) = curr_dir {
                if next_dir == prev_dir.opposite() {
                    continue;
                }
            }

            let is_turn = curr_dir.map_or(false, |d| d != next_dir);
            if is_turn && enforce_min_interior_leg && !curr.state.can_turn {
                continue;
            }

            let Some((nx, ny, nz)) = lattice.step(ix, iy, iz, next_dir) else {
                continue;
            };

            let reaching_end = (nx, ny, nz) == lattice.end_idx;

            // Enforce optional destination nozzle axis when entering the end point.
            let mut end_dir_tiebreak = 0.0;
            if reaching_end {
                if let Some(edir) = end_dir {
                    if next_dir.axis() != edir.axis() {
                        continue;
                    }
                    if next_dir != edir.opposite() {
                        end_dir_tiebreak = 1e-3;
                    }
                }
            }

            let v_pos = lattice.point(nx, ny, nz);
            let step_len = (v_pos[next_dir.axis()] - u_pos[next_dir.axis()]).abs();
            if step_len <= 1e-12 {
                continue;
            }

            if !axis_segment_is_clear(
                u_pos,
                v_pos,
                next_dir.axis(),
                pipe_outer_radius,
                obstacles,
                &req.existing_pipes,
                req.options.min_clearance_m,
            ) {
                continue;
            }

            let bend_cost = if is_turn {
                req.options.bend_penalty_m
            } else {
                0.0
            };

            let elev_cost = if next_dir.is_horizontal() {
                if let Some(z_pref) = req.options.preferred_elevation_z {
                    let z_dev = (u_pos[2] - z_pref).abs();
                    if z_dev > 1e-6 {
                        step_len * req.options.elevation_deviation_weight * (z_dev + 0.25)
                    } else {
                        0.0
                    }
                } else {
                    0.0
                }
            } else {
                0.0
            };

            let new_g = curr.g_cost + step_len + bend_cost + elev_cost + end_dir_tiebreak;

            let (new_run_len, new_can_turn) = if at_start {
                // First straight segment from start has no preceding edge, so turning
                // at its end cannot create a non-adjacent self-clearance pair.
                (step_len, true)
            } else if is_turn {
                (step_len, step_len >= min_self_sep)
            } else {
                let rl = curr.run_len + step_len;
                (rl, curr.state.can_turn || rl >= min_self_sep)
            };

            let next_key = StateKey {
                ix: nx as u16,
                iy: ny as u16,
                iz: nz as u16,
                dir: next_dir.code(),
                can_turn: new_can_turn,
            };

            if best_g
                .get(&next_key)
                .map_or(true, |&prev_g| new_g < prev_g - 1e-12)
            {
                best_g.insert(next_key, new_g);
                came_from.insert(next_key, curr.state);
                let h = heuristic(v_pos, req.end, Some(next_dir), req.options.bend_penalty_m);
                open.push(OpenEntry {
                    f_cost: new_g + h,
                    g_cost: new_g,
                    run_len: new_run_len,
                    state: next_key,
                });
            }
        }
    }

    Err("no collision-free orthogonal route found between start and end".to_string())
}

/// Admissible lower bound on remaining cost: Manhattan distance plus the minimum number of
/// 90° direction changes required to align with all remaining non-zero displacement axes.
fn heuristic(pos: Vec3, goal: Vec3, incoming_dir: Option<Dir>, bend_penalty_m: f64) -> f64 {
    let dx = goal[0] - pos[0];
    let dy = goal[1] - pos[1];
    let dz = goal[2] - pos[2];
    let manhattan = dx.abs() + dy.abs() + dz.abs();

    let deltas = [dx, dy, dz];
    let rem_axes = deltas.iter().filter(|&&d| d.abs() > 1e-6).count();
    if rem_axes == 0 {
        return 0.0;
    }

    let min_bends = match incoming_dir {
        None => rem_axes - 1,
        Some(d) => {
            let axis_delta = deltas[d.axis()];
            if axis_delta * d.sign() > 1e-6 {
                // Already moving toward the goal along one of the remaining axes.
                rem_axes - 1
            } else if rem_axes == 1 && axis_delta * d.sign() < -1e-6 {
                // Only remaining displacement is directly behind us; no 180° turns allowed.
                2
            } else {
                rem_axes
            }
        }
    };

    manhattan + (min_bends as f64) * bend_penalty_m
}

fn reconstruct_path(
    lattice: &Lattice,
    came_from: &HashMap<StateKey, StateKey>,
    goal: StateKey,
) -> Vec<Vec3> {
    let mut pts = Vec::new();
    let mut curr = goal;
    loop {
        pts.push(lattice.point(curr.ix as usize, curr.iy as usize, curr.iz as usize));
        match came_from.get(&curr) {
            Some(&prev) => curr = prev,
            None => break,
        }
    }
    pts.reverse();
    pts
}

fn simplify_orthogonal_path(raw: &[Vec3]) -> Vec<Vec3> {
    if raw.len() <= 2 {
        return raw.to_vec();
    }
    let mut out = Vec::with_capacity(raw.len());
    out.push(raw[0]);

    for i in 1..(raw.len() - 1) {
        let prev = *out.last().unwrap();
        let curr = raw[i];
        let next = raw[i + 1];
        if vec_dist(prev, curr) <= 1e-7 {
            continue;
        }
        if is_collinear_same_dir(prev, curr, next) {
            continue;
        }
        out.push(curr);
    }

    let last = *raw.last().unwrap();
    if vec_dist(*out.last().unwrap(), last) > 1e-7 {
        out.push(last);
    } else if out.len() >= 2 {
        *out.last_mut().unwrap() = last;
    }

    out
}

fn is_collinear_same_dir(a: Vec3, b: Vec3, c: Vec3) -> bool {
    let u = sub(b, a);
    let v = sub(c, b);
    let lu = vec_norm(u);
    let lv = vec_norm(v);
    if lu <= 1e-9 || lv <= 1e-9 {
        return true;
    }
    dot(u, v) / (lu * lv) > 1.0 - 1e-9
}

fn axis_segment_is_clear(
    p0: Vec3,
    p1: Vec3,
    axis: usize,
    pipe_outer_radius: f64,
    obstacles: &[NormalizedObstacle<'_>],
    existing_pipes: &[(Vec3, Vec3, f64)],
    min_clearance_m: f64,
) -> bool {
    let seg_lo = p0[axis].min(p1[axis]);
    let seg_hi = p0[axis].max(p1[axis]);

    for obs in obstacles {
        let mut d2 = 0.0;
        for k in 0..3 {
            let dk = if k == axis {
                (obs.min[k] - seg_hi).max(0.0).max(seg_lo - obs.max[k])
            } else {
                (obs.min[k] - p0[k]).max(0.0).max(p0[k] - obs.max[k])
            };
            d2 += dk * dk;
        }
        let dist = d2.sqrt();
        let clearance = dist - pipe_outer_radius - obs.margin_m;
        if clearance < min_clearance_m {
            return false;
        }
    }

    for &(a, b, r_other) in existing_pipes {
        let dist = segment_to_segment_distance(p0, p1, a, b);
        let clearance = dist - pipe_outer_radius - r_other;
        if clearance < min_clearance_m {
            return false;
        }
    }

    true
}

fn evaluate_polyline_clearance(
    waypoints: &[Vec3],
    pipe_outer_radius: f64,
    obstacles: &[NormalizedObstacle<'_>],
    existing_pipes: &[(Vec3, Vec3, f64)],
) -> f64 {
    let mut worst = f64::INFINITY;
    let seg_count = waypoints.len().saturating_sub(1);

    for i in 0..seg_count {
        let p0 = waypoints[i];
        let p1 = waypoints[i + 1];

        for obs in obstacles {
            let dist = segment_to_aabb_distance(p0, p1, obs.min, obs.max);
            let clearance = dist - pipe_outer_radius - obs.margin_m;
            if clearance < worst {
                worst = clearance;
            }
        }

        for &(a, b, r_other) in existing_pipes {
            let dist = segment_to_segment_distance(p0, p1, a, b);
            let clearance = dist - pipe_outer_radius - r_other;
            if clearance < worst {
                worst = clearance;
            }
        }

        // Non-adjacent self-clearance between segments of the routed polyline.
        for j in (i + 2)..seg_count {
            let q0 = waypoints[j];
            let q1 = waypoints[j + 1];
            let dist = segment_to_segment_distance(p0, p1, q0, q1);
            let clearance = dist - 2.0 * pipe_outer_radius;
            if clearance < worst {
                worst = clearance;
            }
        }
    }

    if worst.is_finite() {
        worst
    } else {
        NO_PAIRS_CLEARANCE_M
    }
}

/// Exact analytical Euclidean distance between 3D line segment `(p0, p1)` and AABB `[bmin, bmax]`.
fn segment_to_aabb_distance(p0: Vec3, p1: Vec3, raw_min: Vec3, raw_max: Vec3) -> f64 {
    let bmin = [
        raw_min[0].min(raw_max[0]),
        raw_min[1].min(raw_max[1]),
        raw_min[2].min(raw_max[2]),
    ];
    let bmax = [
        raw_min[0].max(raw_max[0]),
        raw_min[1].max(raw_max[1]),
        raw_min[2].max(raw_max[2]),
    ];
    let d = sub(p1, p0);

    let mut ts = [0.0_f64; 8];
    ts[0] = 0.0;
    ts[1] = 1.0;
    let mut n = 2usize;

    for k in 0..3 {
        if d[k].abs() > 1e-15 {
            let t_lo = (bmin[k] - p0[k]) / d[k];
            if t_lo > 0.0 && t_lo < 1.0 {
                ts[n] = t_lo;
                n += 1;
            }
            let t_hi = (bmax[k] - p0[k]) / d[k];
            if t_hi > 0.0 && t_hi < 1.0 {
                ts[n] = t_hi;
                n += 1;
            }
        }
    }

    let breaks = &mut ts[..n];
    breaks.sort_by(|a, b| a.total_cmp(b));

    let mut min_dist_sq =
        point_to_aabb_dist_sq(p0, bmin, bmax).min(point_to_aabb_dist_sq(p1, bmin, bmax));

    for idx in 0..(breaks.len() - 1) {
        let ta = breaks[idx];
        let tb = breaks[idx + 1];
        if tb - ta <= 1e-15 {
            continue;
        }
        let tm = 0.5 * (ta + tb);
        let pm = add_scaled(p0, d, tm);

        let mut coeff_a = 0.0;
        let mut coeff_b = 0.0;
        for k in 0..3 {
            if pm[k] < bmin[k] {
                coeff_a += d[k] * d[k];
                coeff_b += d[k] * (p0[k] - bmin[k]);
            } else if pm[k] > bmax[k] {
                coeff_a += d[k] * d[k];
                coeff_b += d[k] * (p0[k] - bmax[k]);
            }
        }

        let t_star = if coeff_a > 1e-30 {
            (-coeff_b / coeff_a).clamp(ta, tb)
        } else {
            tm
        };

        for t in [ta, t_star, tb] {
            let pt = add_scaled(p0, d, t);
            let d2 = point_to_aabb_dist_sq(pt, bmin, bmax);
            if d2 < min_dist_sq {
                min_dist_sq = d2;
            }
        }
        if min_dist_sq == 0.0 {
            return 0.0;
        }
    }

    min_dist_sq.max(0.0).sqrt()
}

fn point_to_aabb_dist_sq(p: Vec3, bmin: Vec3, bmax: Vec3) -> f64 {
    let mut sum = 0.0;
    for k in 0..3 {
        let clamped = p[k].clamp(bmin[k], bmax[k]);
        let diff = p[k] - clamped;
        sum += diff * diff;
    }
    sum
}

/// Exact analytical Euclidean distance between two 3D line segments `(a0, a1)` and `(b0, b1)`.
fn segment_to_segment_distance(a0: Vec3, a1: Vec3, b0: Vec3, b1: Vec3) -> f64 {
    let u = sub(a1, a0);
    let v = sub(b1, b0);
    let w0 = sub(a0, b0);

    let a = dot(u, u);
    let b = dot(u, v);
    let c = dot(v, v);
    let d = dot(u, w0);
    let e = dot(v, w0);

    let mut min_dist_sq = f64::INFINITY;

    let denom = a * c - b * b;
    if denom > 1e-18 * a * c && denom > 1e-30 {
        let s = (b * e - c * d) / denom;
        let t = (a * e - b * d) / denom;
        if (0.0..=1.0).contains(&s) && (0.0..=1.0).contains(&t) {
            let pa = add_scaled(a0, u, s);
            let pb = add_scaled(b0, v, t);
            let diff = sub(pa, pb);
            min_dist_sq = min_dist_sq.min(dot(diff, diff));
        }
    }

    min_dist_sq = min_dist_sq.min(point_to_segment_dist_sq(a0, b0, b1));
    min_dist_sq = min_dist_sq.min(point_to_segment_dist_sq(a1, b0, b1));
    min_dist_sq = min_dist_sq.min(point_to_segment_dist_sq(b0, a0, a1));
    min_dist_sq = min_dist_sq.min(point_to_segment_dist_sq(b1, a0, a1));

    min_dist_sq.max(0.0).sqrt()
}

fn point_to_segment_dist_sq(p: Vec3, s0: Vec3, s1: Vec3) -> f64 {
    let seg = sub(s1, s0);
    let len_sq = dot(seg, seg);
    let t = if len_sq > 1e-30 {
        (dot(sub(p, s0), seg) / len_sq).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let proj = add_scaled(s0, seg, t);
    let diff = sub(p, proj);
    dot(diff, diff)
}

fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn add_scaled(a: Vec3, v: Vec3, s: f64) -> Vec3 {
    [a[0] + v[0] * s, a[1] + v[1] * s, a[2] + v[2] * s]
}

fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn vec_norm(v: Vec3) -> f64 {
    dot(v, v).sqrt()
}

fn vec_dist(a: Vec3, b: Vec3) -> f64 {
    vec_norm(sub(b, a))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clearance::check_clearance;
    use crate::coupled::{evaluate_coupled, CoupledConstraints};
    use crate::spans::place_supports_for_spans;

    fn default_condition() -> OperatingCondition {
        OperatingCondition {
            id: "OPE1".into(),
            name: "Normal Operating".into(),
            temperature_c: 40.0,
            pressure_pa: 600_000.0,
            cycles: 7_000,
        }
    }

    #[test]
    fn direct_unobstructed_l_route_minimizes_bends() {
        let req = RouteRequest {
            start: [0.0, 0.0, 3.0],
            end: [10.0, 6.0, 3.0],
            start_direction: None,
            end_direction: None,
            obstacles: vec![],
            existing_pipes: vec![],
            options: RouteOptions::default(),
        };

        let res = route_pipe_3d(&req).expect("unobstructed L-route must succeed");
        assert_eq!(res.bend_count, 1, "expected single 90-degree elbow L-route");
        assert_eq!(res.waypoints.len(), 3);
        assert!((res.total_length_m - 16.0).abs() < 1e-6);
        assert_eq!(res.waypoints[0], req.start);
        assert_eq!(*res.waypoints.last().unwrap(), req.end);
        assert!(res.nodes_expanded > 0);
        assert!(res.min_clearance_m >= req.options.min_clearance_m);

        // Verify every segment is strictly orthogonal.
        for seg in res.waypoints.windows(2) {
            let d = sub(seg[1], seg[0]);
            let non_zero_axes = d.iter().filter(|&&c| c.abs() > 1e-6).count();
            assert_eq!(non_zero_axes, 1, "segment {:?} -> {:?} must be orthogonal", seg[0], seg[1]);
        }
    }

    #[test]
    fn routes_around_central_obstacle_with_zero_collisions_in_clearance_check() {
        let obstacle = ObstacleBox {
            id: "EQUIP_CENTER".into(),
            name: "Central Separator Vessel".into(),
            min: [4.0, -1.5, 0.0],
            max: [8.0, 1.5, 6.0],
            margin_m: 0.05,
        };
        let options = RouteOptions {
            dn: 150,
            schedule: "40".into(),
            min_clearance_m: 0.15,
            bend_penalty_m: 1.5,
            ..RouteOptions::default()
        };
        let req = RouteRequest {
            start: [0.0, 0.0, 3.0],
            end: [12.0, 0.0, 3.0],
            start_direction: None,
            end_direction: None,
            obstacles: vec![obstacle.clone()],
            existing_pipes: vec![],
            options: options.clone(),
        };

        let res = route_pipe_3d(&req).expect("route around central obstacle must succeed");
        assert!(res.bend_count >= 2, "must bend around central obstacle");
        assert!(res.total_length_m > 12.0);
        assert!(
            res.min_clearance_m >= options.min_clearance_m,
            "route clearance {:.4} m < required {:.4} m",
            res.min_clearance_m,
            options.min_clearance_m
        );

        let net = build_routed_network(
            "around-obstacle",
            &res,
            options.dn,
            &options.schedule,
            Fluid::water_20c(),
            MaterialSpec::a106_gr_b(),
            default_condition(),
            45.0,
            0.03,
            vec![obstacle],
        )
        .expect("routed network must build and validate");

        let report = check_clearance(&net, options.min_clearance_m);
        assert_eq!(
            report.collision_count, 0,
            "expected zero collisions, got {:?}",
            report.colliding_edges
        );
        assert!(
            report.min_clearance_m >= options.min_clearance_m,
            "clearance report {:.4} m < required {:.4} m",
            report.min_clearance_m,
            options.min_clearance_m
        );
    }

    #[test]
    fn routes_over_or_around_multiple_rack_obstacles_respecting_preferred_elevation() {
        let obstacles = vec![
            ObstacleBox {
                id: "PUMP_SKID_1".into(),
                name: "Pump Skid A".into(),
                min: [3.0, -5.0, 0.0],
                max: [7.0, 5.0, 3.2],
                margin_m: 0.05,
            },
            ObstacleBox {
                id: "HEAT_EXCH_2".into(),
                name: "Heat Exchanger B".into(),
                min: [10.0, -5.0, 0.0],
                max: [15.0, 5.0, 3.5],
                margin_m: 0.05,
            },
            ObstacleBox {
                id: "STRUCT_BEAM_3".into(),
                name: "Portal Frame Beam".into(),
                min: [17.0, -5.0, 0.0],
                max: [18.5, 5.0, 3.0],
                margin_m: 0.05,
            },
        ];

        let rack_z = 4.5;
        let options = RouteOptions {
            dn: 150,
            schedule: "40".into(),
            min_clearance_m: 0.15,
            bend_penalty_m: 1.5,
            preferred_elevation_z: Some(rack_z),
            elevation_deviation_weight: 0.15,
            ..RouteOptions::default()
        };

        let req = RouteRequest {
            start: [0.0, 0.0, 1.5],
            end: [22.0, 0.0, 1.5],
            start_direction: None,
            end_direction: None,
            obstacles: obstacles.clone(),
            existing_pipes: vec![],
            options: options.clone(),
        };

        let res = route_pipe_3d(&req).expect("multi-obstacle rack route must succeed");
        assert!(res.min_clearance_m >= options.min_clearance_m);

        // Compute total horizontal length executed directly on the preferred pipe rack elevation.
        let mut horiz_on_rack = 0.0;
        let mut horiz_total = 0.0;
        for seg in res.waypoints.windows(2) {
            let d = sub(seg[1], seg[0]);
            let horiz = d[0].hypot(d[1]);
            if horiz > 1e-6 {
                horiz_total += horiz;
                if (seg[0][2] - rack_z).abs() < 1e-4 && (seg[1][2] - rack_z).abs() < 1e-4 {
                    horiz_on_rack += horiz;
                }
            }
        }

        assert!(
            horiz_on_rack > 0.8 * horiz_total,
            "expected main horizontal run on pipe rack z={:.2}, got {:.2}/{:.2} m on rack; waypoints: {:?}",
            rack_z,
            horiz_on_rack,
            horiz_total,
            res.waypoints
        );

        let net = build_routed_network(
            "rack-route",
            &res,
            options.dn,
            &options.schedule,
            Fluid::water_20c(),
            MaterialSpec::a106_gr_b(),
            default_condition(),
            50.0,
            0.03,
            obstacles,
        )
        .expect("rack network must validate");

        let report = check_clearance(&net, options.min_clearance_m);
        assert_eq!(report.collision_count, 0);
    }

    #[test]
    fn avoids_existing_pipe_segment_clearance() {
        // Existing DN200 Sch 40 pipe (OD = 0.2191 m -> radius = 0.10955 m) crossing directly
        // across the straight line from start to end at x = 5.0, z = 3.0.
        let existing_r = 0.5 * lookup_pipe(200, "40").unwrap().od_m;
        let existing_pipe = ([5.0, -4.0, 3.0], [5.0, 4.0, 3.0], existing_r);

        let options = RouteOptions {
            dn: 150,
            schedule: "40".into(),
            min_clearance_m: 0.20,
            bend_penalty_m: 1.5,
            ..RouteOptions::default()
        };
        let req = RouteRequest {
            start: [0.0, 0.0, 3.0],
            end: [10.0, 0.0, 3.0],
            start_direction: Some([1.0, 0.0, 0.0]),
            end_direction: Some([-1.0, 0.0, 0.0]),
            obstacles: vec![],
            existing_pipes: vec![existing_pipe],
            options: options.clone(),
        };

        let res = route_pipe_3d(&req).expect("route avoiding existing pipe must succeed");
        assert!(res.bend_count >= 2, "must hop over or under crossing pipe");
        assert!(
            res.min_clearance_m >= options.min_clearance_m,
            "min clearance {:.4} m < required {:.4} m",
            res.min_clearance_m,
            options.min_clearance_m
        );

        let new_r = 0.5 * lookup_pipe(options.dn, &options.schedule).unwrap().od_m;
        for seg in res.waypoints.windows(2) {
            let dist = segment_to_segment_distance(seg[0], seg[1], existing_pipe.0, existing_pipe.1);
            let clearance = dist - new_r - existing_r;
            assert!(
                clearance >= options.min_clearance_m,
                "segment {:?} -> {:?} violates existing pipe clearance: {:.4} m < {:.4} m",
                seg[0],
                seg[1],
                clearance,
                options.min_clearance_m
            );
        }

        // Verify start nozzle exited along +X.
        let first_dir = sub(res.waypoints[1], res.waypoints[0]);
        assert!(first_dir[0] > 0.0 && first_dir[1].abs() < 1e-6 && first_dir[2].abs() < 1e-6);
    }

    #[test]
    fn routed_network_passes_coupled_hydraulics_stress_and_clearance_evaluation() {
        let obstacle = ObstacleBox {
            id: "VESSEL_1".into(),
            name: "Separator Drum".into(),
            min: [4.5, -1.5, 0.0],
            max: [7.5, 1.5, 5.5],
            margin_m: 0.05,
        };
        let options = RouteOptions {
            dn: 150,
            schedule: "40".into(),
            min_clearance_m: 0.15,
            bend_penalty_m: 1.5,
            ..RouteOptions::default()
        };
        let req = RouteRequest {
            start: [0.0, 0.0, 3.0],
            end: [12.0, 0.0, 3.0],
            start_direction: None,
            end_direction: None,
            obstacles: vec![obstacle.clone()],
            existing_pipes: vec![],
            options: options.clone(),
        };

        let route = route_pipe_3d(&req).expect("3D routing must succeed");
        let net = build_routed_network(
            "pump-to-separator",
            &route,
            options.dn,
            &options.schedule,
            Fluid::water_20c(),
            MaterialSpec::a106_gr_b(),
            default_condition(),
            45.0,
            0.03,
            vec![obstacle],
        )
        .expect("network construction must succeed");

        // Confirm every interior corner has a long-radius (B16.9, 1.5 * NPS) bend assigned.
        let expected_r = lookup_pipe(options.dn, &options.schedule)
            .unwrap()
            .long_radius_m();
        let bend_edges = net
            .edges
            .iter()
            .filter(|e| match &e.kind {
                EdgeKind::Pipe {
                    bend_radius_m: Some(r),
                    ..
                } => (*r - expected_r).abs() < 1e-9,
                _ => false,
            })
            .count();
        assert_eq!(bend_edges, route.bend_count);

        let (supported_net, added_supports) = place_supports_for_spans(&net);
        assert!(added_supports > 0, "expected intermediate Rest supports on long horizontal run");

        let constraints = CoupledConstraints {
            min_clearance_m: options.min_clearance_m,
            ..CoupledConstraints::default()
        };
        let eval = evaluate_coupled(&supported_net, &constraints)
            .expect("coupled hydraulic + stress + clearance evaluation must succeed");

        assert!(
            eval.feasible,
            "expected feasible routed network, got violations: {:?}",
            eval.violations
        );
        assert_eq!(eval.clearance.collision_count, 0);
        assert!(eval.clearance.min_clearance_m >= constraints.min_clearance_m);
        assert!(eval.long_span_edges.is_empty());
        assert!(eval.stress.max_ratio <= constraints.max_stress_ratio);
        assert!(eval.max_velocity_m_s <= constraints.max_velocity_m_s);
    }
}
