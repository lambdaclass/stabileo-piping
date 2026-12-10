//! 3D Multi-Terminal Manifold Router.
//!
//! Connects `N >= 2` sources (gravity/pressurized headers or parallel pump trains)
//! via a shared collector/header with orthogonal 90° tees to a destination vessel
//! or terminal while:
//! - sizing branch and header nominal diameters by continuity (`Q_header = Σ Q_i`)
//!   and target velocity (`STANDARD_DNS`, `header_dn >= max(branch_dn)` for ASME B31J),
//! - placing collision-free collector lines, tee junctions, pumps, isolation valves,
//!   long-radius elbows (`1.5 * OD`), and ASME B31.1 intermediate pipe supports,
//! - routing the discharge trunk and every branch in 3D around obstacles and
//!   already-placed piping via [`crate::router::route_pipe_3d`], and
//! - verifying the assembled network with full coupled hydraulics (including NPSH),
//!   ASME B31.3 stress, and 3D capsule clearance via [`crate::coupled::evaluate_coupled`].

use piping_ir::catalog::{lookup_valve, ValveType};
use piping_ir::{
    lookup_pipe, validate_network, EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, NodeId,
    ObstacleBox, OperatingCondition, PipingEdge, PipingNetwork, PipingNode, PumpCurve,
    SupportKind, Vec3, STANDARD_DNS,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::f64::consts::PI;

use crate::coupled::{evaluate_coupled, CoupledConstraints, CoupledEvaluation};
use crate::nozzle_relief::relieve_pump_nozzle_loads;

/// Most rest supports the router adds to relieve pump nozzle loads.
const MAX_NOZZLE_RELIEF_RESTS: usize = 4;
use crate::router::{route_pipe_3d, RouteOptions, RouteRequest};
use crate::spans::place_supports_for_spans;

/// Standard commercial carbon steel absolute wall roughness (m).
const DEFAULT_STEEL_ROUGHNESS_M: f64 = 4.5e-5;
/// Default ambient installation temperature (°C).
const DEFAULT_INSTALL_TEMP_C: f64 = 21.0;
/// Standard long-radius 90-degree elbow minor loss coefficient K.
const ELBOW_MINOR_LOSS_K: f64 = 0.25;
/// Branch-entry tee minor loss coefficient K (Crane TP-410 combining branch flow).
const TEE_BRANCH_MINOR_LOSS_K: f64 = 0.6;
/// Fully open gate/isolation valve minor loss coefficient K.
const ISOLATION_VALVE_MINOR_LOSS_K: f64 = 0.2;
/// Nominal pump spool length along discharge axis (m).
const BASE_PUMP_LENGTH_M: f64 = 0.8;
/// Nominal branch isolation valve face-to-face spool length (m).
const BASE_VALVE_LENGTH_M: f64 = 0.4;
/// Safety margin above minimum clearance when laying out headers and standoffs (m).
const CLEARANCE_BUFFER_M: f64 = 0.05;
/// Spatial tolerance for snapping/deduplicating shared manifold vertices (m).
const VERTEX_SNAP_TOL_M: f64 = 1e-4;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ManifoldSource {
    pub id: String,
    /// Suction/source anchor point or pump inlet position `[x, y, z]` (m).
    pub position: Vec3,
    /// Optional discharge direction (snapped to dominant cardinal axis).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_direction: Option<Vec3>,
    /// Design branch volumetric flow rate (m³/s, must be > 0).
    pub flow_m3_s: f64,
    /// Supply total hydraulic head at source reservoir (m).
    pub reservoir_head_m: f64,
    /// Optional pump curve; when present, inserts an `EdgeKind::Pump` (and optional
    /// isolation valve) near the source before routing to the collector header.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pump_curve: Option<PumpCurve>,
    /// Optional manual branch nominal diameter override (mm); otherwise auto-sized.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dn_override: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ManifoldDestination {
    pub name: String,
    /// Destination vessel nozzle position `[x, y, z]` (m).
    pub position: Vec3,
    /// Optional destination nozzle axis (snapped to dominant cardinal axis).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entry_direction: Option<Vec3>,
    /// Optional destination demand (m³/s); defaults to `Σ source.flow_m3_s` by continuity.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub demand_m3_s: Option<f64>,
    /// Optional fixed total hydraulic head (m). When `Some`, destination is modeled as
    /// a `Reservoir`; when `None`, destination is a `Junction` with demand.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fixed_head_m: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ManifoldOptions {
    pub schedule: String,
    pub target_velocity_m_s: f64,
    pub max_velocity_m_s: f64,
    pub min_clearance_m: f64,
    pub bend_penalty_m: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header_elevation_z: Option<f64>,
    pub header_offset_m: f64,
    pub min_tee_spacing_m: f64,
    pub temperature_c: f64,
    pub pressure_pa: f64,
    pub auto_place_supports: bool,
    pub include_branch_isolation_valves: bool,
    /// When a pump fails its API 610 nozzle check, add rest supports next to the pumps
    /// (see [`crate::nozzle_relief`]).
    pub relieve_pump_nozzles: bool,
    pub constraints: CoupledConstraints,
}

impl Default for ManifoldOptions {
    fn default() -> Self {
        Self {
            schedule: "40".to_string(),
            target_velocity_m_s: 2.2,
            max_velocity_m_s: 3.0,
            min_clearance_m: 0.15,
            bend_penalty_m: 1.5,
            header_elevation_z: None,
            header_offset_m: 1.5,
            min_tee_spacing_m: 0.6,
            temperature_c: 60.0,
            pressure_pa: 600_000.0,
            auto_place_supports: true,
            include_branch_isolation_valves: true,
            relieve_pump_nozzles: true,
            constraints: CoupledConstraints::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ManifoldRequest {
    pub name: String,
    pub sources: Vec<ManifoldSource>,
    pub destination: ManifoldDestination,
    #[serde(default)]
    pub obstacles: Vec<ObstacleBox>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fluid: Option<Fluid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub material: Option<MaterialSpec>,
    #[serde(default)]
    pub options: ManifoldOptions,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BranchSizingSummary {
    pub source_id: String,
    pub flow_m3_s: f64,
    pub dn: u32,
    pub estimated_velocity_m_s: f64,
    pub tee_position: Vec3,
    pub branch_length_m: f64,
    pub bend_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HeaderSegmentSummary {
    pub from: Vec3,
    pub to: Vec3,
    pub cumulative_flow_m3_s: f64,
    pub dn: u32,
    pub estimated_velocity_m_s: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifoldResult {
    pub network: PipingNetwork,
    pub branches: Vec<BranchSizingSummary>,
    pub header_segments: Vec<HeaderSegmentSummary>,
    pub header_dn: u32,
    pub total_flow_m3_s: f64,
    pub tee_node_ids: Vec<NodeId>,
    pub added_supports: usize,
    pub evaluation: CoupledEvaluation,
    pub warnings: Vec<String>,
}

/// Selects the smallest standard ASME nominal diameter in `STANDARD_DNS` (for `schedule`)
/// whose bore velocity `flow_m3_s / area_bore_m2` does not exceed `target_velocity_m_s`.
///
/// If no standard size meets `target_velocity_m_s`, relaxes to `max_velocity_m_s`, and
/// finally falls back to DN 600 (or the largest available size for the given schedule).
pub fn select_dn_for_flow(
    flow_m3_s: f64,
    schedule: &str,
    target_velocity_m_s: f64,
    max_velocity_m_s: f64,
) -> u32 {
    let q = flow_m3_s.abs();
    let v_target = if target_velocity_m_s.is_finite() && target_velocity_m_s > 0.0 {
        target_velocity_m_s
    } else {
        2.2
    };
    let v_max = if max_velocity_m_s.is_finite() && max_velocity_m_s > 0.0 {
        max_velocity_m_s.max(v_target)
    } else {
        v_target.max(3.0)
    };

    for &dn in STANDARD_DNS {
        if let Some(dim) = lookup_pipe(dn, schedule) {
            let vel = q / dim.area_bore_m2;
            if vel <= v_target + 1e-12 {
                return dn;
            }
        }
    }

    for &dn in STANDARD_DNS {
        if let Some(dim) = lookup_pipe(dn, schedule) {
            let vel = q / dim.area_bore_m2;
            if vel <= v_max + 1e-12 {
                return dn;
            }
        }
    }

    if lookup_pipe(600, schedule).is_some() {
        return 600;
    }

    STANDARD_DNS
        .iter()
        .copied()
        .rev()
        .find(|&dn| lookup_pipe(dn, schedule).is_some())
        .unwrap_or(600)
}

#[derive(Debug, Clone)]
struct PreparedSource {
    orig_idx: usize,
    id: String,
    position: Vec3,
    flow_m3_s: f64,
    reservoir_head_m: f64,
    pump_curve: Option<PumpCurve>,
    dn: u32,
    od_m: f64,
    outer_radius_m: f64,
    area_bore_m2: f64,
    stub_dir: Vec3,
    pump_end: Option<Vec3>,
    valve_end: Option<Vec3>,
    branch_start: Vec3,
    branch_standoff_m: f64,
}

#[derive(Debug, Clone)]
struct NormalizedObstacle<'a> {
    min: Vec3,
    max: Vec3,
    margin_m: f64,
    _name: &'a str,
}

#[derive(Debug, Clone)]
struct HeaderLayout {
    header_axis: usize,
    header_sign: f64,
    z_coord: f64,
    tee_positions: Vec<Vec3>,
    tee_ports: Vec<Vec3>,
    tee_approach_dirs: Vec<Vec3>,
    trunk_start: Vec3,
    shifted_from_preferred_z: bool,
}

/// Designs, routes in 3D around obstacles, assembles, supports, validates, and runs
/// coupled hydraulic + B31.3 stress + 3D clearance evaluation on a multi-terminal manifold.
pub fn route_manifold_3d(req: &ManifoldRequest) -> Result<ManifoldResult, String> {
    validate_manifold_request(req)?;

    let opts = &req.options;
    let schedule = opts.schedule.as_str();
    let routing_clearance_m = opts.min_clearance_m.max(opts.constraints.min_clearance_m);
    let max_vel_limit = opts.max_velocity_m_s.min(opts.constraints.max_velocity_m_s);

    let obstacles: Vec<NormalizedObstacle<'_>> = req
        .obstacles
        .iter()
        .map(|o| NormalizedObstacle {
            min: [
                o.min[0].min(o.max[0]),
                o.min[1].min(o.max[1]),
                o.min[2].min(o.max[2]),
            ],
            max: [
                o.min[0].max(o.max[0]),
                o.min[1].max(o.max[1]),
                o.min[2].max(o.max[2]),
            ],
            margin_m: o.margin_m,
            _name: o.name.as_str(),
        })
        .collect();

    // 1. Continuity & DN sizing.
    let total_flow_m3_s: f64 = req.sources.iter().map(|s| s.flow_m3_s).sum();
    let mut branch_dns = Vec::with_capacity(req.sources.len());
    let mut max_branch_dn = 0u32;

    for src in &req.sources {
        let dn = match src.dn_override {
            Some(ov) => {
                if lookup_pipe(ov, schedule).is_none() {
                    return Err(format!(
                        "source '{}' dn_override DN{} is unavailable for schedule '{}'",
                        src.id, ov, schedule
                    ));
                }
                ov
            }
            None => select_dn_for_flow(src.flow_m3_s, schedule, opts.target_velocity_m_s, max_vel_limit),
        };
        max_branch_dn = max_branch_dn.max(dn);
        branch_dns.push(dn);
    }

    let raw_header_dn =
        select_dn_for_flow(total_flow_m3_s, schedule, opts.target_velocity_m_s, max_vel_limit);
    let header_dn = raw_header_dn.max(max_branch_dn);
    let header_dim = lookup_pipe(header_dn, schedule)
        .ok_or_else(|| format!("unknown header pipe size DN{} Sch '{}'", header_dn, schedule))?;
    let header_radius_m = 0.5 * header_dim.od_m;

    // 2. Principal horizontal header axis and flow direction toward destination.
    let (mut min_x, mut max_x) = (f64::INFINITY, f64::NEG_INFINITY);
    let (mut min_y, mut max_y) = (f64::INFINITY, f64::NEG_INFINITY);
    let mut sum_x = 0.0;
    let mut sum_y = 0.0;
    for s in &req.sources {
        min_x = min_x.min(s.position[0]);
        max_x = max_x.max(s.position[0]);
        min_y = min_y.min(s.position[1]);
        max_y = max_y.max(s.position[1]);
        sum_x += s.position[0];
        sum_y += s.position[1];
    }
    let n_src_f = req.sources.len() as f64;
    let mean_src = [sum_x / n_src_f, sum_y / n_src_f];

    let header_axis = if (max_x - min_x) >= (max_y - min_y) {
        0usize
    } else {
        1usize
    };
    let perp_axis = 1 - header_axis;

    let header_sign = if req.destination.position[header_axis] >= mean_src[header_axis] {
        1.0
    } else {
        -1.0
    };
    let perp_sign = if req.destination.position[perp_axis] >= mean_src[perp_axis] {
        1.0
    } else {
        -1.0
    };

    // 3. Prepare ordered sources (monotonic along header_sign * header_axis toward destination)
    //    and compute pump + isolation valve stubs.
    let mut order: Vec<usize> = (0..req.sources.len()).collect();
    order.sort_by(|&a, &b| {
        let ha = header_sign * req.sources[a].position[header_axis];
        let hb = header_sign * req.sources[b].position[header_axis];
        ha.total_cmp(&hb)
            .then_with(|| req.sources[a].id.cmp(&req.sources[b].id))
    });

    let default_perp_dir = cardinal_vec(perp_axis, perp_sign);
    let mut prepared: Vec<PreparedSource> = Vec::with_capacity(order.len());

    for orig_idx in order {
        let src = &req.sources[orig_idx];
        let dn = branch_dns[orig_idx];
        let dim = lookup_pipe(dn, schedule)
            .ok_or_else(|| format!("unknown branch pipe size DN{} Sch '{}'", dn, schedule))?;
        let r_branch = 0.5 * dim.od_m;

        let pump_len = BASE_PUMP_LENGTH_M.max(2.0 * r_branch + routing_clearance_m + CLEARANCE_BUFFER_M);
        let valve_len =
            BASE_VALVE_LENGTH_M.max(2.0 * r_branch + routing_clearance_m + CLEARANCE_BUFFER_M);
        let has_pump = src.pump_curve.is_some();
        let has_valve = opts.include_branch_isolation_valves;
        let total_stub_len =
            if has_pump { pump_len } else { 0.0 } + if has_valve { valve_len } else { 0.0 };

        let stub_dir = if let Some(v) = src.exit_direction {
            snap_cardinal(v)?
        } else if total_stub_len > 0.0 {
            pick_clear_stub_dir(
                src.position,
                default_perp_dir,
                total_stub_len,
                r_branch,
                &obstacles,
                routing_clearance_m,
            )
        } else {
            default_perp_dir
        };

        let mut cursor = src.position;
        let pump_end = if has_pump {
            cursor = add_scaled(cursor, stub_dir, pump_len);
            Some(cursor)
        } else {
            None
        };
        let valve_end = if has_valve {
            cursor = add_scaled(cursor, stub_dir, valve_len);
            Some(cursor)
        } else {
            None
        };

        let branch_standoff_m = (3.0 * dim.od_m)
            .max(r_branch + header_radius_m + routing_clearance_m + 0.15)
            .max(0.5);

        prepared.push(PreparedSource {
            orig_idx,
            id: src.id.clone(),
            position: src.position,
            flow_m3_s: src.flow_m3_s,
            reservoir_head_m: src.reservoir_head_m,
            pump_curve: src.pump_curve,
            dn,
            od_m: dim.od_m,
            outer_radius_m: r_branch,
            area_bore_m2: dim.area_bore_m2,
            stub_dir,
            pump_end,
            valve_end,
            branch_start: cursor,
            branch_standoff_m,
        });
    }

    // 4. Select collision-free header line, tee coordinates, tee standoff ports, and trunk start.
    let layout = place_header_and_tees(
        &prepared,
        req.destination.position,
        header_axis,
        perp_axis,
        header_sign,
        perp_sign,
        header_dim.od_m,
        header_radius_m,
        opts,
        routing_clearance_m,
        &obstacles,
    )?;

    let mut warnings = Vec::new();
    if layout.shifted_from_preferred_z {
        warnings.push(format!(
            "Header elevation adjusted to z = {:.2} m to clear obstacles and branch equipment",
            layout.z_coord
        ));
    }

    // 5. Reserve fixed segments (header collector + source pump/valve stubs + tee standoff stubs)
    //    so routed runs maintain clearance from all equipment and junctions.
    let mut existing_pipes: Vec<(Vec3, Vec3, f64)> = Vec::new();

    // 5a. Collector segments between adjacent tees.
    for pair in layout.tee_positions.windows(2) {
        existing_pipes.push((pair[0], pair[1], header_radius_m));
    }

    // 5b. Source equipment stubs (tagged by source index so branch i can exclude its own incident stub).
    let mut source_stub_ranges: Vec<(usize, usize)> = Vec::with_capacity(prepared.len());
    for (idx, ps) in prepared.iter().enumerate() {
        let start_len = existing_pipes.len();
        if let Some(p_end) = ps.pump_end {
            existing_pipes.push((ps.position, p_end, ps.outer_radius_m));
            if let Some(v_end) = ps.valve_end {
                existing_pipes.push((p_end, v_end, ps.outer_radius_m));
            }
        } else if let Some(v_end) = ps.valve_end {
            existing_pipes.push((ps.position, v_end, ps.outer_radius_m));
        } else {
            // Reserve the source anchor point itself so other branches and the trunk keep clearance.
            existing_pipes.push((ps.position, ps.position, ps.outer_radius_m));
        }
        // Reserve each branch's perpendicular tee entry stub as well.
        existing_pipes.push((
            layout.tee_ports[idx],
            layout.tee_positions[idx],
            ps.outer_radius_m,
        ));
        source_stub_ranges.push((start_len, existing_pipes.len()));
    }

    // 6. Route main discharge trunk from last tee (via collinear trunk_start standoff) to destination.
    let last_tee = *layout.tee_positions.last().unwrap();
    let header_dir = cardinal_vec(layout.header_axis, layout.header_sign);
    let trunk_waypoints = route_discharge_trunk(
        last_tee,
        layout.trunk_start,
        req.destination.position,
        header_dir,
        req.destination.entry_direction,
        header_dn,
        schedule,
        layout.z_coord,
        routing_clearance_m,
        opts.bend_penalty_m,
        &req.obstacles,
        &existing_pipes,
    )?;

    // Add discharge trunk segments to existing_pipes so branches avoid the trunk.
    for seg in trunk_waypoints.windows(2) {
        existing_pipes.push((seg[0], seg[1], header_radius_m));
    }

    // 7. Route each branch from branch_start -> tee_port -> tee_position.
    let mut branch_polylines: Vec<Vec<Vec3>> = Vec::with_capacity(prepared.len());
    for (idx, ps) in prepared.iter().enumerate() {
        let tee_pos = layout.tee_positions[idx];
        let tee_port = layout.tee_ports[idx];
        let approach_dir = layout.tee_approach_dirs[idx];

        // Build per-branch existing_pipes excluding ONLY this source's own incident stub
        // ending at branch_start and its own tee entry stub (tee_port -> tee_pos).
        let (stub_lo, stub_hi) = source_stub_ranges[idx];
        let has_pump_and_valve = ps.pump_end.is_some() && ps.valve_end.is_some();
        let mut branch_existing: Vec<(Vec3, Vec3, f64)> =
            Vec::with_capacity(existing_pipes.len());

        for (e_idx, &seg) in existing_pipes.iter().enumerate() {
            if e_idx >= stub_lo && e_idx < stub_hi {
                // Keep this source's pump segment when separated by a valve, since valve_len
                // already satisfies non-adjacent clearance from branch_start.
                if has_pump_and_valve && e_idx == stub_lo {
                    branch_existing.push(seg);
                }
                continue;
            }
            branch_existing.push(seg);
        }

        let has_stub = ps.pump_end.is_some() || ps.valve_end.is_some();
        let preferred_start_dir = if has_stub || req.sources[ps.orig_idx].exit_direction.is_some() {
            Some(ps.stub_dir)
        } else {
            None
        };

        let prev_stub_start = if ps.valve_end.is_some() {
            Some(ps.pump_end.unwrap_or(ps.position))
        } else if ps.pump_end.is_some() {
            Some(ps.position)
        } else {
            None
        };

        let branch_pts = route_branch_to_tee(
            prev_stub_start,
            ps.branch_start,
            tee_port,
            tee_pos,
            preferred_start_dir,
            approach_dir,
            ps.dn,
            ps.outer_radius_m,
            schedule,
            layout.z_coord,
            routing_clearance_m,
            opts.bend_penalty_m,
            &req.obstacles,
            &branch_existing,
        )?;

        // Register newly routed pipe segments (excluding the already-reserved tee stub)
        // into global existing_pipes so subsequent branches never collide with this branch.
        for seg in branch_pts.windows(2) {
            if vec_dist(seg[1], tee_pos) > VERTEX_SNAP_TOL_M {
                existing_pipes.push((seg[0], seg[1], ps.outer_radius_m));
            } else if vec_dist(seg[0], tee_port) > VERTEX_SNAP_TOL_M {
                // Collinear simplification merged the last segment with the tee stub;
                // add the portion up to tee_port.
                existing_pipes.push((seg[0], tee_port, ps.outer_radius_m));
            }
        }

        branch_polylines.push(branch_pts);
    }

    // 8. Assemble PipingNetwork (nodes, edges, elbows, tees, anchors).
    let (mut net, tee_node_ids, branches, header_segments) = assemble_manifold_network(
        req,
        &prepared,
        &layout,
        header_dn,
        header_dim.area_bore_m2,
        total_flow_m3_s,
        &trunk_waypoints,
        &branch_polylines,
    )?;

    // 9. Optional ASME B31.1 intermediate pipe support placement.
    let added_supports = if opts.auto_place_supports {
        let (supported, count) = place_supports_for_spans(&net);
        net = supported;
        count
    } else {
        0
    };

    // 10. Validate topology & run full coupled verification.
    validate_network(&net)
        .map_err(|errs| format!("assembled manifold network failed validation: {:?}", errs))?;

    // 11. Support the piping next to the pumps when their API 610 nozzle loads fail.
    let mut evaluation = evaluate_coupled(&net, &opts.constraints)?;
    let pumps_fail = evaluation
        .stress
        .pump_checks
        .iter()
        .any(|p| p.passed != Some(true) || p.requires_purchaser_approval);
    let mut added_supports = added_supports;
    if opts.relieve_pump_nozzles && pumps_fail {
        let relief = relieve_pump_nozzle_loads(&net, &opts.constraints, MAX_NOZZLE_RELIEF_RESTS)?;
        if !relief.added_rests.is_empty() {
            warnings.push(format!(
                "Added rest supports at node(s) {:?} to relieve API 610 pump nozzle loads.",
                relief.added_rests
            ));
            added_supports += relief.added_rests.len();
            net = relief.network;
            evaluation = relief.evaluation;
        }
    }

    for w in &evaluation.hydraulics.warnings {
        warnings.push(format!("hydraulics: {}", w));
    }
    for w in &evaluation.stress.warnings {
        warnings.push(format!("stress: {}", w));
    }

    Ok(ManifoldResult {
        network: net,
        branches,
        header_segments,
        header_dn,
        total_flow_m3_s,
        tee_node_ids,
        added_supports,
        evaluation,
        warnings,
    })
}

fn validate_manifold_request(req: &ManifoldRequest) -> Result<(), String> {
    if req.sources.len() < 2 {
        return Err(format!(
            "manifold requires at least 2 sources, got {}",
            req.sources.len()
        ));
    }

    let mut seen_ids = HashSet::with_capacity(req.sources.len());
    for (idx, src) in req.sources.iter().enumerate() {
        if src.id.trim().is_empty() {
            return Err(format!("source at index {} has an empty id", idx));
        }
        if !seen_ids.insert(src.id.as_str()) {
            return Err(format!("duplicate manifold source id '{}'", src.id));
        }
        if !is_finite_vec3(src.position) {
            return Err(format!(
                "source '{}' has non-finite position coordinates",
                src.id
            ));
        }
        if let Some(dir) = src.exit_direction {
            if !is_finite_vec3(dir) || vec_norm(dir) <= 1e-12 {
                return Err(format!(
                    "source '{}' has non-finite or zero exit_direction",
                    src.id
                ));
            }
        }
        if !(src.flow_m3_s.is_finite() && src.flow_m3_s > 0.0) {
            return Err(format!(
                "source '{}' flow_m3_s must be finite and positive (got {})",
                src.id, src.flow_m3_s
            ));
        }
        if !src.reservoir_head_m.is_finite() {
            return Err(format!(
                "source '{}' reservoir_head_m must be finite",
                src.id
            ));
        }
        if let Some(curve) = src.pump_curve {
            if !(curve.shutoff_head_m.is_finite()
                && curve.design_head_m.is_finite()
                && curve.design_flow_m3_s.is_finite()
                && curve.npsh_required_m.is_finite()
                && curve.shutoff_head_m > curve.design_head_m
                && curve.design_head_m > 0.0
                && curve.design_flow_m3_s > 0.0
                && curve.npsh_required_m >= 0.0)
            {
                return Err(format!(
                    "source '{}' has invalid pump curve parameters",
                    src.id
                ));
            }
        }
    }

    if !is_finite_vec3(req.destination.position) {
        return Err("destination position must have finite coordinates".to_string());
    }
    if let Some(dir) = req.destination.entry_direction {
        if !is_finite_vec3(dir) || vec_norm(dir) <= 1e-12 {
            return Err("destination entry_direction must be finite and non-zero".to_string());
        }
    }
    if let Some(d) = req.destination.demand_m3_s {
        if !(d.is_finite() && d >= 0.0) {
            return Err("destination demand_m3_s must be finite and non-negative".to_string());
        }
    }
    if let Some(h) = req.destination.fixed_head_m {
        if !h.is_finite() {
            return Err("destination fixed_head_m must be finite".to_string());
        }
    }

    for obs in &req.obstacles {
        if !is_finite_vec3(obs.min) || !is_finite_vec3(obs.max) || !obs.margin_m.is_finite() {
            return Err(format!(
                "obstacle '{}' has non-finite geometry or margin",
                obs.name
            ));
        }
    }

    let opts = &req.options;
    if !(opts.target_velocity_m_s.is_finite() && opts.target_velocity_m_s > 0.0) {
        return Err("target_velocity_m_s must be finite and positive".to_string());
    }
    if !(opts.max_velocity_m_s.is_finite() && opts.max_velocity_m_s > 0.0) {
        return Err("max_velocity_m_s must be finite and positive".to_string());
    }
    if !(opts.min_clearance_m.is_finite() && opts.min_clearance_m >= 0.0) {
        return Err("min_clearance_m must be finite and non-negative".to_string());
    }
    if !(opts.bend_penalty_m.is_finite() && opts.bend_penalty_m >= 0.0) {
        return Err("bend_penalty_m must be finite and non-negative".to_string());
    }
    if !(opts.header_offset_m.is_finite() && opts.header_offset_m >= 0.0) {
        return Err("header_offset_m must be finite and non-negative".to_string());
    }
    if !(opts.min_tee_spacing_m.is_finite() && opts.min_tee_spacing_m > 0.0) {
        return Err("min_tee_spacing_m must be finite and positive".to_string());
    }
    if !opts.temperature_c.is_finite() {
        return Err("temperature_c must be finite".to_string());
    }
    if !(opts.pressure_pa.is_finite() && opts.pressure_pa >= 0.0) {
        return Err("pressure_pa must be finite and non-negative".to_string());
    }
    if let Some(z) = opts.header_elevation_z {
        if !z.is_finite() {
            return Err("header_elevation_z must be finite".to_string());
        }
    }

    Ok(())
}

fn pick_clear_stub_dir(
    origin: Vec3,
    preferred: Vec3,
    length_m: f64,
    radius_m: f64,
    obstacles: &[NormalizedObstacle<'_>],
    min_clearance_m: f64,
) -> Vec3 {
    let candidates = [
        preferred,
        [0.0, 0.0, 1.0],
        [-preferred[0], -preferred[1], -preferred[2]],
        [0.0, 0.0, -1.0],
    ];
    for dir in candidates {
        let end = add_scaled(origin, dir, length_m);
        if segment_clear_of_obstacles(origin, end, radius_m, obstacles, min_clearance_m) {
            return dir;
        }
    }
    preferred
}

#[allow(clippy::too_many_arguments)]
fn place_header_and_tees(
    sources: &[PreparedSource],
    dest_pos: Vec3,
    header_axis: usize,
    perp_axis: usize,
    header_sign: f64,
    perp_sign: f64,
    header_od_m: f64,
    header_radius_m: f64,
    opts: &ManifoldOptions,
    routing_clearance_m: f64,
    obstacles: &[NormalizedObstacle<'_>],
) -> Result<HeaderLayout, String> {
    let n = sources.len();
    let effective_min_spacing = opts
        .min_tee_spacing_m
        .max(2.0 * header_radius_m + routing_clearance_m + CLEARANCE_BUFFER_M);

    // Project sources onto monotonic header_sign * header_axis and enforce minimum spacing.
    let orig_h: Vec<f64> = sources
        .iter()
        .map(|s| header_sign * s.position[header_axis])
        .collect();
    let mut spaced_h = orig_h.clone();
    for i in 1..n {
        if spaced_h[i] < spaced_h[i - 1] + effective_min_spacing {
            spaced_h[i] = spaced_h[i - 1] + effective_min_spacing;
        }
    }
    // Re-center any expansion symmetrically around original source projections.
    let avg_shift: f64 = spaced_h
        .iter()
        .zip(orig_h.iter())
        .map(|(a, b)| a - b)
        .sum::<f64>()
        / (n as f64);
    for h in &mut spaced_h {
        *h -= avg_shift;
    }
    let tee_h_coords: Vec<f64> = spaced_h.iter().map(|&h| header_sign * h).collect();

    let trunk_standoff_m = (3.0 * header_od_m)
        .max(2.0 * header_radius_m + routing_clearance_m + 0.15)
        .max(0.5);

    // Compute preferred perp coordinate and preferred Z elevation.
    let mean_src_perp =
        sources.iter().map(|s| s.position[perp_axis]).sum::<f64>() / (n as f64);
    let mean_src_z = sources.iter().map(|s| s.position[2]).sum::<f64>() / (n as f64);
    let max_vout_z = sources
        .iter()
        .map(|s| s.branch_start[2])
        .fold(f64::NEG_INFINITY, f64::max);

    let max_vout_signed_perp = sources
        .iter()
        .map(|s| perp_sign * s.branch_start[perp_axis])
        .fold(f64::NEG_INFINITY, f64::max);
    let min_src_signed_perp = sources
        .iter()
        .map(|s| perp_sign * s.position[perp_axis])
        .fold(f64::INFINITY, f64::min);
    let max_branch_standoff = sources
        .iter()
        .map(|s| s.branch_standoff_m)
        .fold(0.5_f64, f64::max);
    let max_branch_od = sources
        .iter()
        .map(|s| s.od_m)
        .fold(0.0_f64, f64::max);

    let raw_perp = mean_src_perp + perp_sign * opts.header_offset_m;
    let min_clear_gap_from_vout = max_branch_standoff + (2.0 * max_branch_od).max(0.4);
    let safe_signed_perp = (perp_sign * raw_perp).max(max_vout_signed_perp + min_clear_gap_from_vout);
    let preferred_perp = perp_sign * safe_signed_perp;

    let preferred_z = match opts.header_elevation_z {
        Some(z) => z,
        None => {
            let mid_z = 0.5 * (mean_src_z + dest_pos[2]);
            let any_vertical_stub = sources.iter().any(|s| s.stub_dir[2].abs() > 0.5);
            if any_vertical_stub {
                mid_z.max(max_vout_z + 0.5)
            } else {
                mid_z.max(mean_src_z)
            }
        }
    };

    // Build candidate perp coordinates and Z elevations.
    let mut cand_perps = vec![
        preferred_perp,
        raw_perp,
        preferred_perp + perp_sign * 0.75,
        preferred_perp + perp_sign * 1.5,
        preferred_perp + perp_sign * 2.5,
        preferred_perp + perp_sign * 4.0,
        perp_sign * (min_src_signed_perp - opts.header_offset_m.max(min_clear_gap_from_vout)),
        perp_sign * (min_src_signed_perp - opts.header_offset_m.max(min_clear_gap_from_vout) - 1.5),
    ];

    let mut cand_zs = vec![
        preferred_z,
        preferred_z + 0.75,
        preferred_z + 1.5,
        preferred_z + 2.5,
        preferred_z + 4.0,
        mean_src_z,
        dest_pos[2],
    ];
    if preferred_z - 1.0 >= 0.3 {
        cand_zs.push(preferred_z - 1.0);
    }

    for obs in obstacles {
        let inflate = header_radius_m + obs.margin_m.max(0.0) + routing_clearance_m + 0.15;
        cand_perps.push(obs.min[perp_axis] - inflate);
        cand_perps.push(obs.max[perp_axis] + inflate);
        cand_zs.push(obs.max[2] + inflate);
        if obs.min[2] - inflate >= 0.3 {
            cand_zs.push(obs.min[2] - inflate);
        }
    }

    dedup_coords(&mut cand_perps, 0.05);
    dedup_coords(&mut cand_zs, 0.05);

    let header_dir = cardinal_vec(header_axis, header_sign);
    let mut best: Option<(f64, HeaderLayout)> = None;

    for &perp_c in &cand_perps {
        for &z_c in &cand_zs {
            let mut tee_positions = Vec::with_capacity(n);
            for &hc in &tee_h_coords {
                let mut p = [0.0; 3];
                p[header_axis] = hc;
                p[perp_axis] = perp_c;
                p[2] = z_c;
                tee_positions.push(p);
            }

            let trunk_start = add_scaled(tee_positions[n - 1], header_dir, trunk_standoff_m);

            // Check full header line (tee_0 -> tee_{n-1} -> trunk_start) against obstacles.
            if !segment_clear_of_obstacles(
                tee_positions[0],
                trunk_start,
                header_radius_m,
                obstacles,
                routing_clearance_m,
            ) {
                continue;
            }

            // Check that every source's pump/valve stub and branch_start clears the header line.
            let mut stubs_clear = true;
            for ps in sources {
                let req_sep = ps.outer_radius_m + header_radius_m + routing_clearance_m + 0.02;
                if point_to_segment_distance(ps.branch_start, tee_positions[0], trunk_start) < req_sep
                {
                    stubs_clear = false;
                    break;
                }
                if let Some(p_end) = ps.pump_end {
                    if segment_to_segment_distance(
                        ps.position,
                        p_end,
                        tee_positions[0],
                        trunk_start,
                    ) < req_sep
                    {
                        stubs_clear = false;
                        break;
                    }
                    if let Some(v_end) = ps.valve_end {
                        if segment_to_segment_distance(
                            p_end,
                            v_end,
                            tee_positions[0],
                            trunk_start,
                        ) < req_sep
                        {
                            stubs_clear = false;
                            break;
                        }
                    }
                } else if let Some(v_end) = ps.valve_end {
                    if segment_to_segment_distance(
                        ps.position,
                        v_end,
                        tee_positions[0],
                        trunk_start,
                    ) < req_sep
                    {
                        stubs_clear = false;
                        break;
                    }
                }
            }
            if !stubs_clear {
                continue;
            }

            // For each tee, select an orthogonal approach direction (perpendicular to header_axis)
            // such that the standoff stub (tee_port -> tee_pos) clears all obstacles and source stubs.
            let mut tee_ports = Vec::with_capacity(n);
            let mut tee_approach_dirs = Vec::with_capacity(n);
            let mut all_ports_ok = true;

            for (i, ps) in sources.iter().enumerate() {
                let tp = tee_positions[i];
                let side_sign = if ps.branch_start[perp_axis] <= tp[perp_axis] {
                    -1.0
                } else {
                    1.0
                };
                let z_sign = if ps.branch_start[2] <= tp[2] { -1.0 } else { 1.0 };

                let dir_candidates = [
                    cardinal_vec(perp_axis, side_sign),
                    [0.0, 0.0, z_sign],
                    cardinal_vec(perp_axis, -side_sign),
                    [0.0, 0.0, -z_sign],
                ];

                let mut chosen: Option<(Vec3, Vec3)> = None;
                for dir in dir_candidates {
                    let port = add_scaled(tp, dir, ps.branch_standoff_m);
                    if !segment_clear_of_obstacles(
                        port,
                        tp,
                        ps.outer_radius_m,
                        obstacles,
                        routing_clearance_m,
                    ) {
                        continue;
                    }
                    // Ensure tee_port itself does not collide with any other source's pump/valve stub.
                    let mut port_clear = true;
                    for (j, other) in sources.iter().enumerate() {
                        if j == i {
                            continue;
                        }
                        let req_sep =
                            ps.outer_radius_m + other.outer_radius_m + routing_clearance_m + 0.02;
                        if segment_to_segment_distance(port, tp, other.position, other.branch_start)
                            < req_sep
                        {
                            port_clear = false;
                            break;
                        }
                    }
                    if port_clear {
                        chosen = Some((port, dir));
                        break;
                    }
                }

                if let Some((port, dir)) = chosen {
                    tee_ports.push(port);
                    tee_approach_dirs.push(dir);
                } else {
                    all_ports_ok = false;
                    break;
                }
            }

            if !all_ports_ok {
                continue;
            }

            // Prefer candidate closest to preferred (perp, z), strongly honoring user header_elevation_z.
            let z_weight = if opts.header_elevation_z.is_some() {
                4.0
            } else {
                1.5
            };
            let z_diff = (z_c - preferred_z).abs();
            let perp_diff = (perp_c - preferred_perp).abs();
            let side_penalty = if (perp_c - mean_src_perp) * perp_sign < 0.0 {
                2.5
            } else {
                0.0
            };
            let score = perp_diff + z_weight * z_diff + side_penalty;

            if best.as_ref().is_none_or(|(best_s, _)| score < *best_s) {
                best = Some((
                    score,
                    HeaderLayout {
                        header_axis,
                        header_sign,
                        z_coord: z_c,
                        tee_positions,
                        tee_ports,
                        tee_approach_dirs,
                        trunk_start,
                        shifted_from_preferred_z: opts
                            .header_elevation_z
                            .is_some_and(|pz| (z_c - pz).abs() > 0.05),
                    },
                ));
            }
        }
    }

    best.map(|(_, layout)| layout).ok_or_else(|| {
        "unable to place a collision-free manifold collector header clearing all obstacles"
            .to_string()
    })
}

#[allow(clippy::too_many_arguments)]
fn route_discharge_trunk(
    last_tee: Vec3,
    trunk_start: Vec3,
    dest_pos: Vec3,
    header_dir: Vec3,
    dest_entry_dir: Option<Vec3>,
    header_dn: u32,
    schedule: &str,
    preferred_z: f64,
    min_clearance_m: f64,
    bend_penalty_m: f64,
    obstacles: &[ObstacleBox],
    existing_pipes: &[(Vec3, Vec3, f64)],
) -> Result<Vec<Vec3>, String> {
    if vec_dist(trunk_start, dest_pos) <= VERTEX_SNAP_TOL_M {
        return Ok(vec![last_tee, dest_pos]);
    }

    let route_opts = RouteOptions {
        dn: header_dn,
        schedule: schedule.to_string(),
        min_clearance_m,
        bend_penalty_m,
        preferred_elevation_z: Some(preferred_z),
        ..RouteOptions::default()
    };

    // First attempt: continue collinearly out of trunk_start along header_dir.
    let req_collinear = RouteRequest {
        start: trunk_start,
        end: dest_pos,
        start_direction: Some(header_dir),
        end_direction: dest_entry_dir,
        obstacles: obstacles.to_vec(),
        existing_pipes: existing_pipes.to_vec(),
        options: route_opts.clone(),
    };

    let routed = match route_pipe_3d(&req_collinear) {
        Ok(res) => res,
        Err(_) => {
            // Fallback: allow turning 90° right at trunk_start (still forms a clean collinear
            // tee run from last_tee -> trunk_start), rejecting any 180° foldback onto the stub.
            let req_free = RouteRequest {
                start: trunk_start,
                end: dest_pos,
                start_direction: None,
                end_direction: dest_entry_dir,
                obstacles: obstacles.to_vec(),
                existing_pipes: existing_pipes.to_vec(),
                options: route_opts.clone(),
            };
            let res = route_pipe_3d(&req_free).or_else(|_| {
                let req_no_end = RouteRequest {
                    end_direction: None,
                    ..req_free.clone()
                };
                route_pipe_3d(&req_no_end)
            })?;
            if res.waypoints.len() >= 2
                && is_foldback(last_tee, trunk_start, res.waypoints[1])
            {
                return Err(
                    "discharge trunk folded back onto collector header at last tee".to_string()
                );
            }
            res
        }
    };

    let mut full = Vec::with_capacity(routed.waypoints.len() + 1);
    full.push(last_tee);
    full.extend_from_slice(&routed.waypoints);
    Ok(simplify_polyline(&full))
}

#[allow(clippy::too_many_arguments)]
fn route_branch_to_tee(
    prev_stub_start: Option<Vec3>,
    branch_start: Vec3,
    tee_port: Vec3,
    tee_pos: Vec3,
    start_dir: Option<Vec3>,
    approach_dir: Vec3,
    branch_dn: u32,
    branch_radius_m: f64,
    schedule: &str,
    preferred_z: f64,
    min_clearance_m: f64,
    bend_penalty_m: f64,
    obstacles: &[ObstacleBox],
    existing_pipes: &[(Vec3, Vec3, f64)],
) -> Result<Vec<Vec3>, String> {
    if vec_dist(branch_start, tee_port) <= VERTEX_SNAP_TOL_M {
        return Ok(vec![branch_start, tee_pos]);
    }

    let route_opts = RouteOptions {
        dn: branch_dn,
        schedule: schedule.to_string(),
        min_clearance_m,
        bend_penalty_m,
        preferred_elevation_z: Some(preferred_z),
        ..RouteOptions::default()
    };

    // Ordered candidate constraints: verify full-chain self-clearance (including any
    // preceding pump/valve edge and the appended tee entry stub) before accepting.
    let attempts = [
        (start_dir, Some(approach_dir)),
        (start_dir, None),
        (None, Some(approach_dir)),
        (None, None),
    ];

    let mut fallback: Option<Vec<Vec3>> = None;
    let mut last_err = String::from("no route found from branch source to manifold tee");

    for (s_dir, e_dir) in attempts {
        let req = RouteRequest {
            start: branch_start,
            end: tee_port,
            start_direction: s_dir,
            end_direction: e_dir,
            obstacles: obstacles.to_vec(),
            existing_pipes: existing_pipes.to_vec(),
            options: route_opts.clone(),
        };
        match route_pipe_3d(&req) {
            Ok(res) => {
                if ends_with_foldback(&res.waypoints, tee_pos) {
                    continue;
                }
                let mut full = res.waypoints;
                full.push(tee_pos);
                let simplified = simplify_polyline(&full);
                if branch_chain_self_clear(
                    prev_stub_start,
                    &simplified,
                    branch_radius_m,
                    min_clearance_m,
                ) {
                    return Ok(simplified);
                }
                if fallback.is_none() {
                    fallback = Some(simplified);
                }
            }
            Err(e) => {
                last_err = e;
            }
        }
    }

    // If a preceding stub caused a short first turn leg, enforce a straight exit spool of
    // length >= 2*r + min_clearance + buffer before handing off to the 3D router.
    if let (Some(stub_prev), Some(s_dir)) = (prev_stub_start, start_dir) {
        let exit_len = (2.0 * branch_radius_m + min_clearance_m + 0.08).max(0.45);
        let exit_pt = add_scaled(branch_start, s_dir, exit_len);
        if vec_dist(exit_pt, tee_port) > VERTEX_SNAP_TOL_M {
            let mut ext_existing = existing_pipes.to_vec();
            ext_existing.push((stub_prev, branch_start, branch_radius_m));
            for e_dir in [Some(approach_dir), None] {
                let req = RouteRequest {
                    start: exit_pt,
                    end: tee_port,
                    start_direction: None,
                    end_direction: e_dir,
                    obstacles: obstacles.to_vec(),
                    existing_pipes: ext_existing.clone(),
                    options: route_opts.clone(),
                };
                if let Ok(res) = route_pipe_3d(&req) {
                    if ends_with_foldback(&res.waypoints, tee_pos)
                        || (res.waypoints.len() >= 2
                            && is_foldback(branch_start, exit_pt, res.waypoints[1]))
                    {
                        continue;
                    }
                    let mut full = Vec::with_capacity(res.waypoints.len() + 2);
                    full.push(branch_start);
                    full.extend_from_slice(&res.waypoints);
                    full.push(tee_pos);
                    let simplified = simplify_polyline(&full);
                    if branch_chain_self_clear(
                        prev_stub_start,
                        &simplified,
                        branch_radius_m,
                        min_clearance_m,
                    ) {
                        return Ok(simplified);
                    }
                }
            }
        }
    }

    fallback.ok_or(last_err)
}

fn branch_chain_self_clear(
    prev_stub_start: Option<Vec3>,
    pipe_waypoints: &[Vec3],
    radius_m: f64,
    min_clearance_m: f64,
) -> bool {
    let mut chain: Vec<Vec3> = Vec::with_capacity(pipe_waypoints.len() + 1);
    if let Some(p0) = prev_stub_start {
        chain.push(p0);
    }
    chain.extend_from_slice(pipe_waypoints);

    let segs = chain.len().saturating_sub(1);
    for i in 0..segs {
        for j in (i + 2)..segs {
            let dist = segment_to_segment_distance(
                chain[i],
                chain[i + 1],
                chain[j],
                chain[j + 1],
            );
            if dist - 2.0 * radius_m < min_clearance_m {
                return false;
            }
        }
    }
    true
}

#[allow(clippy::too_many_arguments, clippy::type_complexity)]
fn assemble_manifold_network(
    req: &ManifoldRequest,
    sources: &[PreparedSource],
    layout: &HeaderLayout,
    header_dn: u32,
    header_area_bore_m2: f64,
    total_flow_m3_s: f64,
    trunk_waypoints: &[Vec3],
    branch_polylines: &[Vec<Vec3>],
) -> Result<
    (
        PipingNetwork,
        Vec<NodeId>,
        Vec<BranchSizingSummary>,
        Vec<HeaderSegmentSummary>,
    ),
    String,
> {
    let opts = &req.options;
    let schedule = opts.schedule.as_str();
    let mat_key = "pipe_material".to_string();

    let material = req
        .material
        .clone()
        .unwrap_or_else(MaterialSpec::a106_gr_b);
    let mut materials = BTreeMap::new();
    materials.insert(mat_key.clone(), material);

    let fluid = req.fluid.clone().unwrap_or_else(|| {
        if opts.temperature_c >= 100.0 {
            Fluid::hot_water_150c()
        } else {
            Fluid::water_20c()
        }
    });

    let condition = OperatingCondition {
        id: "OPE1".to_string(),
        name: "Manifold Operating".to_string(),
        temperature_c: opts.temperature_c,
        pressure_pa: opts.pressure_pa,
        cycles: 7_000,
    };

    let mut nodes: Vec<PipingNode> = Vec::new();
    let mut edges: Vec<PipingEdge> = Vec::new();

    let add_or_find_node = |nodes: &mut Vec<PipingNode>,
                            pos: Vec3,
                            name: String,
                            hydraulic: HydraulicNodeKind,
                            support: SupportKind|
     -> NodeId {
        if let Some(existing) = nodes
            .iter()
            .find(|n| vec_dist(n.position, pos) <= VERTEX_SNAP_TOL_M)
        {
            return existing.id;
        }
        let id = nodes.len() + 1;
        nodes.push(PipingNode {
            id,
            name: Some(name),
            position: pos,
            hydraulic,
            support,
            imposed_displacement_m: None,
            external_load_kn: None,
        });
        id
    };

    // 1. Pre-create tee nodes along the collector header (kept SupportKind::Free for B31J tees).
    let mut tee_node_ids = Vec::with_capacity(sources.len());
    for (idx, &tp) in layout.tee_positions.iter().enumerate() {
        let tid = add_or_find_node(
            &mut nodes,
            tp,
            format!("TEE_{}", idx + 1),
            HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            SupportKind::Free,
        );
        tee_node_ids.push(tid);
    }
    let tee_set: HashSet<NodeId> = tee_node_ids.iter().copied().collect();

    // 2. Collector header segments between consecutive tees.
    let mut header_segments = Vec::new();
    let mut cum_flow = 0.0;
    for idx in 0..(sources.len() - 1) {
        cum_flow += sources[idx].flow_m3_s;
        let from_id = tee_node_ids[idx];
        let to_id = tee_node_ids[idx + 1];
        let eid = edges.len() + 1;
        edges.push(PipingEdge {
            hydraulic_data: Default::default(),
            id: eid,
            name: Some(format!("HDR_SEG_{}", idx + 1)),
            from: from_id,
            to: to_id,
            kind: EdgeKind::Pipe {
                dn: header_dn,
                schedule: schedule.to_string(),
                roughness_m: DEFAULT_STEEL_ROUGHNESS_M,
                minor_loss_k: 0.0,
                bend_radius_m: None,
                insulation_thickness_m: 0.0,
                insulation_density_kg_m3: 0.0,
            },
            material: mat_key.clone(),
        });
        header_segments.push(HeaderSegmentSummary {
            from: layout.tee_positions[idx],
            to: layout.tee_positions[idx + 1],
            cumulative_flow_m3_s: cum_flow,
            dn: header_dn,
            estimated_velocity_m_s: cum_flow / header_area_bore_m2,
        });
    }

    // 3. Discharge trunk from last tee to destination anchor.
    let dest_hydraulic = match req.destination.fixed_head_m {
        Some(total_head_m) => HydraulicNodeKind::Reservoir { total_head_m },
        None => HydraulicNodeKind::Junction {
            demand_m3_s: req.destination.demand_m3_s.unwrap_or(total_flow_m3_s),
        },
    };
    let mut prev_id = *tee_node_ids.last().unwrap();
    let trunk_n = trunk_waypoints.len();
    for seg_idx in 0..(trunk_n - 1) {
        let p0 = trunk_waypoints[seg_idx];
        let p1 = trunk_waypoints[seg_idx + 1];
        if vec_dist(p0, p1) <= VERTEX_SNAP_TOL_M {
            continue;
        }
        let is_dest = seg_idx + 2 == trunk_n;
        let to_id = if is_dest {
            add_or_find_node(
                &mut nodes,
                p1,
                req.destination.name.clone(),
                dest_hydraulic.clone(),
                SupportKind::Anchor,
            )
        } else {
            add_or_find_node(
                &mut nodes,
                p1,
                format!("TRUNK_N_{}", seg_idx + 1),
                HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                SupportKind::Free,
            )
        };
        if prev_id != to_id {
            let eid = edges.len() + 1;
            edges.push(PipingEdge {
                hydraulic_data: Default::default(),
                id: eid,
                name: Some(format!("TRUNK_SEG_{}", seg_idx + 1)),
                from: prev_id,
                to: to_id,
                kind: EdgeKind::Pipe {
                    dn: header_dn,
                    schedule: schedule.to_string(),
                    roughness_m: DEFAULT_STEEL_ROUGHNESS_M,
                    minor_loss_k: 0.0,
                    bend_radius_m: None,
                    insulation_thickness_m: 0.0,
                    insulation_density_kg_m3: 0.0,
                },
                material: mat_key.clone(),
            });
            header_segments.push(HeaderSegmentSummary {
                from: p0,
                to: p1,
                cumulative_flow_m3_s: total_flow_m3_s,
                dn: header_dn,
                estimated_velocity_m_s: total_flow_m3_s / header_area_bore_m2,
            });
            prev_id = to_id;
        }
    }

    // 4. Branches: source reservoir -> optional pump -> optional valve -> routed branch pipe -> tee.
    let mut branches = Vec::with_capacity(sources.len());
    for (idx, ps) in sources.iter().enumerate() {
        let tee_id = tee_node_ids[idx];
        let tee_pos = layout.tee_positions[idx];
        let mut branch_len_m = 0.0;

        let src_id = add_or_find_node(
            &mut nodes,
            ps.position,
            format!("SRC_{}", ps.id),
            HydraulicNodeKind::Reservoir {
                total_head_m: ps.reservoir_head_m,
            },
            SupportKind::Anchor,
        );
        let mut curr_id = src_id;
        let mut curr_pos = ps.position;

        if let (Some(curve), Some(p_end)) = (ps.pump_curve, ps.pump_end) {
            let pid = add_or_find_node(
                &mut nodes,
                p_end,
                format!("PUMP_OUT_{}", ps.id),
                HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                SupportKind::Free,
            );
            let eid = edges.len() + 1;
            edges.push(PipingEdge {
                hydraulic_data: Default::default(),
                id: eid,
                name: Some(format!("PUMP_{}", ps.id)),
                from: curr_id,
                to: pid,
                kind: EdgeKind::Pump {
                    curve,
                    dn: ps.dn,
                    schedule: schedule.to_string(),
                    suction_dn: None,
                    discharge_dn: None,
                },
                material: mat_key.clone(),
            });
            branch_len_m += vec_dist(curr_pos, p_end);
            curr_id = pid;
            curr_pos = p_end;
        }

        if let Some(v_end) = ps.valve_end {
            let vid = add_or_find_node(
                &mut nodes,
                v_end,
                format!("VALVE_OUT_{}", ps.id),
                HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                SupportKind::Free,
            );
            let valve_mass_kg = lookup_valve(ValveType::Gate, 150, ps.dn, None)
                .and_then(|v| v.mass_kg)
                .unwrap_or(0.0);
            let eid = edges.len() + 1;
            edges.push(PipingEdge {
                hydraulic_data: Default::default(),
                id: eid,
                name: Some(format!("ISO_VALVE_{}", ps.id)),
                from: curr_id,
                to: vid,
                kind: EdgeKind::Valve {
                    dn: ps.dn,
                    schedule: schedule.to_string(),
                    minor_loss_k: ISOLATION_VALVE_MINOR_LOSS_K,
                    open: true,
                    mass_kg: valve_mass_kg,
                    control: None,
                },
                material: mat_key.clone(),
            });
            branch_len_m += vec_dist(curr_pos, v_end);
            curr_id = vid;
            curr_pos = v_end;
        }

        let poly = &branch_polylines[idx];
        let poly_n = poly.len();
        for seg_idx in 0..(poly_n - 1) {
            let p0 = poly[seg_idx];
            let p1 = poly[seg_idx + 1];
            let seg_len = vec_dist(p0, p1);
            if seg_len <= VERTEX_SNAP_TOL_M {
                continue;
            }
            let is_tee = seg_idx + 2 == poly_n;
            let to_id = if is_tee {
                tee_id
            } else {
                add_or_find_node(
                    &mut nodes,
                    p1,
                    format!("BR_{}_N_{}", ps.id, seg_idx + 1),
                    HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    SupportKind::Free,
                )
            };
            if curr_id != to_id {
                let eid = edges.len() + 1;
                edges.push(PipingEdge {
                    hydraulic_data: Default::default(),
                    id: eid,
                    name: Some(format!("BR_{}_SEG_{}", ps.id, seg_idx + 1)),
                    from: curr_id,
                    to: to_id,
                    kind: EdgeKind::Pipe {
                        dn: ps.dn,
                        schedule: schedule.to_string(),
                        roughness_m: DEFAULT_STEEL_ROUGHNESS_M,
                        minor_loss_k: if is_tee { TEE_BRANCH_MINOR_LOSS_K } else { 0.0 },
                        bend_radius_m: None,
                        insulation_thickness_m: 0.0,
                        insulation_density_kg_m3: 0.0,
                    },
                    material: mat_key.clone(),
                });
                branch_len_m += vec_dist(curr_pos, p1);
                curr_id = to_id;
                curr_pos = p1;
            }
        }

        let bend_count = poly.len().saturating_sub(2);
        branches.push(BranchSizingSummary {
            source_id: ps.id.clone(),
            flow_m3_s: ps.flow_m3_s,
            dn: ps.dn,
            estimated_velocity_m_s: ps.flow_m3_s / ps.area_bore_m2,
            tee_position: tee_pos,
            branch_length_m: branch_len_m,
            bend_count,
        });
    }

    // 5. Assign long-radius (B16.9, 1.5 * NPS) elbows to true degree-2 orthogonal pipe corners
    //    (never on tee nodes, anchored nodes, or pump/valve junctions).
    assign_long_radius_elbows(&nodes, &mut edges, &tee_set);

    let net = PipingNetwork {
        version: 1,
        name: req.name.clone(),
        install_temperature_c: DEFAULT_INSTALL_TEMP_C,
        fluid,
        materials,
        conditions: vec![condition],
        nodes,
        edges,
        stress_data: Default::default(),
        obstacles: req.obstacles.clone(),
    };

    Ok((net, tee_node_ids, branches, header_segments))
}

fn assign_long_radius_elbows(
    nodes: &[PipingNode],
    edges: &mut [PipingEdge],
    tee_set: &HashSet<NodeId>,
) {
    let mut node_map: BTreeMap<NodeId, &PipingNode> = BTreeMap::new();
    for n in nodes {
        node_map.insert(n.id, n);
    }

    let mut adj: BTreeMap<NodeId, Vec<usize>> = BTreeMap::new();
    let mut edge_lens = vec![0.0_f64; edges.len()];
    for (idx, e) in edges.iter().enumerate() {
        adj.entry(e.from).or_default().push(idx);
        adj.entry(e.to).or_default().push(idx);
        if let (Some(a), Some(b)) = (node_map.get(&e.from), node_map.get(&e.to)) {
            edge_lens[idx] = vec_dist(a.position, b.position);
        }
    }

    let mut used_trim = vec![0.0_f64; edges.len()];

    for (&nid, connected) in &adj {
        if tee_set.contains(&nid) || connected.len() != 2 {
            continue;
        }
        let Some(node) = node_map.get(&nid) else {
            continue;
        };
        if !matches!(node.support, SupportKind::Free) {
            continue;
        }

        let i0 = connected[0];
        let i1 = connected[1];

        let (in_idx, out_idx) = if edges[i0].to == nid {
            (i0, i1)
        } else if edges[i1].to == nid {
            (i1, i0)
        } else {
            continue;
        };

        let (in_dn, in_sched) = match &edges[in_idx].kind {
            EdgeKind::Pipe { dn, schedule, .. } => (*dn, schedule.clone()),
            _ => continue,
        };
        let out_is_matching_pipe = match &edges[out_idx].kind {
            EdgeKind::Pipe { dn, .. } => *dn == in_dn,
            _ => false,
        };
        if !out_is_matching_pipe {
            continue;
        }

        let other_in = if edges[in_idx].from == nid {
            edges[in_idx].to
        } else {
            edges[in_idx].from
        };
        let other_out = if edges[out_idx].from == nid {
            edges[out_idx].to
        } else {
            edges[out_idx].from
        };

        let p_v = node.position;
        let p_a = node_map[&other_in].position;
        let p_b = node_map[&other_out].position;
        let len_in = edge_lens[in_idx];
        let len_out = edge_lens[out_idx];
        if len_in <= 1e-6 || len_out <= 1e-6 {
            continue;
        }

        let u1 = scale(sub(p_a, p_v), 1.0 / len_in);
        let u2 = scale(sub(p_b, p_v), 1.0 / len_out);
        let cos_theta = dot(u1, u2).clamp(-1.0, 1.0);
        let theta = cos_theta.acos();
        let deflection = PI - theta;
        if !(deflection > 0.1 && theta > 0.1) {
            continue;
        }

        let Some(dims) = lookup_pipe(in_dn, &in_sched) else {
            continue;
        };
        let long_r = dims.long_radius_m();
        let tangent = long_r * (0.5 * deflection).tan();

        if let EdgeKind::Pipe {
            minor_loss_k,
            bend_radius_m,
            ..
        } = &mut edges[in_idx].kind
        {
            *minor_loss_k += ELBOW_MINOR_LOSS_K;
            if tangent.is_finite()
                && tangent > 1e-6
                && used_trim[in_idx] + tangent < 0.95 * len_in
                && used_trim[out_idx] + tangent < 0.95 * len_out
            {
                *bend_radius_m = Some(long_r);
                used_trim[in_idx] += tangent;
                used_trim[out_idx] += tangent;
            }
        }
    }
}

fn simplify_polyline(raw: &[Vec3]) -> Vec<Vec3> {
    if raw.len() <= 2 {
        return raw.to_vec();
    }
    let mut out = Vec::with_capacity(raw.len());
    out.push(raw[0]);
    for i in 1..(raw.len() - 1) {
        let prev = *out.last().unwrap();
        let curr = raw[i];
        let next = raw[i + 1];
        if vec_dist(prev, curr) <= VERTEX_SNAP_TOL_M {
            continue;
        }
        if is_collinear_same_dir(prev, curr, next) {
            continue;
        }
        out.push(curr);
    }
    let last = *raw.last().unwrap();
    if vec_dist(*out.last().unwrap(), last) > VERTEX_SNAP_TOL_M {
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
    dot(u, v) / (lu * lv) > 1.0 - 1e-7
}

fn is_foldback(a: Vec3, b: Vec3, c: Vec3) -> bool {
    let u = sub(b, a);
    let v = sub(c, b);
    let lu = vec_norm(u);
    let lv = vec_norm(v);
    if lu <= 1e-9 || lv <= 1e-9 {
        return false;
    }
    dot(u, v) / (lu * lv) < -0.5
}

fn ends_with_foldback(waypoints: &[Vec3], next_pt: Vec3) -> bool {
    if waypoints.len() < 2 {
        return false;
    }
    let n = waypoints.len();
    is_foldback(waypoints[n - 2], waypoints[n - 1], next_pt)
}

fn snap_cardinal(v: Vec3) -> Result<Vec3, String> {
    if !is_finite_vec3(v) {
        return Err("direction vector must have finite components".to_string());
    }
    let ax = v[0].abs();
    let ay = v[1].abs();
    let az = v[2].abs();
    if ax.max(ay).max(az) <= 1e-12 {
        return Err("direction vector must be non-zero".to_string());
    }
    if ax >= ay && ax >= az {
        Ok([if v[0] >= 0.0 { 1.0 } else { -1.0 }, 0.0, 0.0])
    } else if ay >= ax && ay >= az {
        Ok([0.0, if v[1] >= 0.0 { 1.0 } else { -1.0 }, 0.0])
    } else {
        Ok([0.0, 0.0, if v[2] >= 0.0 { 1.0 } else { -1.0 }])
    }
}

fn cardinal_vec(axis: usize, sign: f64) -> Vec3 {
    let mut v = [0.0; 3];
    v[axis] = if sign >= 0.0 { 1.0 } else { -1.0 };
    v
}

fn dedup_coords(coords: &mut Vec<f64>, tol: f64) {
    let mut out = Vec::with_capacity(coords.len());
    for &c in coords.iter() {
        if c.is_finite() && !out.iter().any(|&x: &f64| (x - c).abs() <= tol) {
            out.push(c);
        }
    }
    *coords = out;
}

fn segment_clear_of_obstacles(
    p0: Vec3,
    p1: Vec3,
    pipe_radius_m: f64,
    obstacles: &[NormalizedObstacle<'_>],
    min_clearance_m: f64,
) -> bool {
    for obs in obstacles {
        let dist = segment_to_aabb_distance(p0, p1, obs.min, obs.max);
        let clearance = dist - pipe_radius_m - obs.margin_m;
        if clearance < min_clearance_m + 1e-3 {
            return false;
        }
    }
    true
}

fn segment_to_aabb_distance(p0: Vec3, p1: Vec3, bmin: Vec3, bmax: Vec3) -> f64 {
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

fn point_to_segment_distance(p: Vec3, s0: Vec3, s1: Vec3) -> f64 {
    point_to_segment_dist_sq(p, s0, s1).max(0.0).sqrt()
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

fn is_finite_vec3(v: Vec3) -> bool {
    v.iter().all(|c| c.is_finite())
}

fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn scale(v: Vec3, s: f64) -> Vec3 {
    [v[0] * s, v[1] * s, v[2] * s]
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
    use crate::coupled::IssueSeverity;

    /// Two pumps feeding an elevated vessel around a central skid (60 °C, 6 bar).
    fn two_pump_request(relieve_pump_nozzles: bool) -> ManifoldRequest {
        let pump_curve = PumpCurve {
            shutoff_head_m: 48.0,
            design_flow_m3_s: 0.025,
            design_head_m: 38.0,
            npsh_required_m: 3.5,
        };

        let obstacle = ObstacleBox {
            id: "CENTRAL_SKID".to_string(),
            name: "Central Pipe Rack / Equipment Skid".to_string(),
            min: [5.5, 0.5, 0.0],
            max: [8.5, 5.5, 5.0],
            margin_m: 0.05,
        };

        ManifoldRequest {
            name: "two-pump-manifold".to_string(),
            sources: vec![
                ManifoldSource {
                    id: "P101A".to_string(),
                    position: [0.0, 0.0, 1.0],
                    exit_direction: Some([0.0, 1.0, 0.0]),
                    flow_m3_s: 0.025,
                    reservoir_head_m: 8.0,
                    pump_curve: Some(pump_curve),
                    dn_override: None,
                },
                ManifoldSource {
                    id: "P101B".to_string(),
                    position: [3.0, 0.0, 1.0],
                    exit_direction: Some([0.0, 1.0, 0.0]),
                    flow_m3_s: 0.025,
                    reservoir_head_m: 8.0,
                    pump_curve: Some(pump_curve),
                    dn_override: None,
                },
            ],
            destination: ManifoldDestination {
                name: "V201_INLET".to_string(),
                position: [12.0, 3.0, 6.0],
                entry_direction: Some([-1.0, 0.0, 0.0]),
                demand_m3_s: None,
                fixed_head_m: None,
            },
            obstacles: vec![obstacle],
            fluid: None,
            material: None,
            options: ManifoldOptions {
                min_clearance_m: 0.15,
                relieve_pump_nozzles,
                constraints: CoupledConstraints {
                    min_clearance_m: 0.15,
                    ..CoupledConstraints::default()
                },
                ..ManifoldOptions::default()
            },
        }
    }

    #[test]
    fn two_pump_parallel_manifold_to_elevated_vessel_around_obstacle() {
        let req = two_pump_request(true);
        let res = route_manifold_3d(&req).expect("2-pump manifold routing must succeed");

        assert!(validate_network(&res.network).is_ok());
        assert_eq!(res.branches.len(), 2);
        assert_eq!(res.tee_node_ids.len(), 2);
        assert!((res.total_flow_m3_s - 0.050).abs() < 1e-9);

        // Continuity & B31J tee rule: header_dn >= branch_dn.
        for br in &res.branches {
            assert!(
                res.header_dn >= br.dn,
                "header DN{} must be >= branch DN{}",
                res.header_dn,
                br.dn
            );
        }
        assert!(
            res.header_dn > res.branches[0].dn,
            "expected header DN{} > branch DN{} for 2x parallel flow",
            res.header_dn,
            res.branches[0].dn
        );

        // Converged hydraulics, stress, B31J tee detection, zero collisions, positive NPSH on both pumps.
        assert!(res.evaluation.hydraulics.converged);
        assert!(res.evaluation.hydraulics.certificate.certified);
        assert!(res.evaluation.stress.converged);
        assert!(
            res.evaluation.stress.detected_tees >= 1,
            "expected at least 1 B31J tee detected at last tee junction, got {}",
            res.evaluation.stress.detected_tees
        );
        assert_eq!(
            res.evaluation.clearance.collision_count, 0,
            "expected zero collisions, got {:?}",
            res.evaluation.clearance.colliding_edges
        );

        let pump_edges: Vec<_> = res
            .evaluation
            .hydraulics
            .edges
            .iter()
            .filter(|e| e.npsh_margin_m.is_some())
            .collect();
        assert_eq!(pump_edges.len(), 2, "expected 2 pump edges in manifold");

        let mut sum_pump_flow = 0.0;
        for pe in &pump_edges {
            let margin = pe.npsh_margin_m.unwrap();
            assert!(
                margin > 0.0,
                "pump edge {} must have positive NPSH margin, got {:.2} m",
                pe.edge_id,
                margin
            );
            assert!(
                pe.flow_m3_s > 0.0,
                "pump edge {} must deliver positive forward flow, got {:.5}",
                pe.edge_id,
                pe.flow_m3_s
            );
            sum_pump_flow += pe.flow_m3_s;
        }
        assert!(
            (sum_pump_flow - res.total_flow_m3_s).abs() < 1e-6,
            "pump flows sum ({:.6}) must equal total demand ({:.6})",
            sum_pump_flow,
            res.total_flow_m3_s
        );

        // The router supports the piping next to the pumps until API 610 passes.
        assert!(
            res.evaluation.stress.pump_checks.iter().all(|p| p.passed == Some(true)),
            "pump nozzle loads must pass after relief: {:?}",
            res.evaluation.stress.pump_checks.iter().map(|p| p.ratio).collect::<Vec<_>>()
        );
        assert!(
            res.warnings.iter().any(|w| w.contains("relieve API 610")),
            "the added rests are reported: {:?}",
            res.warnings
        );
        assert!(
            res.evaluation.feasible,
            "expected feasible 2-pump manifold, got violations: {:?}",
            res.evaluation.violations
        );
    }

    #[test]
    fn unsupported_manifold_fails_api610_and_the_verdict_says_so() {
        let res = route_manifold_3d(&two_pump_request(false)).expect("routing");
        let ev = &res.evaluation;
        // Hanging on its pumps, the manifold overloads both nozzles.
        assert!(ev.stress.pump_checks.iter().all(|p| p.passed == Some(false)));
        assert!(!ev.feasible);
        let api610: Vec<_> = ev
            .issues
            .iter()
            .filter(|i| i.severity == IssueSeverity::Fail && i.source == "api610")
            .collect();
        assert_eq!(api610.len(), 2);
        for issue in &api610 {
            let edge = res.network.edge(issue.edge_id.expect("pump edge")).expect("edge exists");
            assert!(matches!(edge.kind, EdgeKind::Pump { .. }));
        }
        // `violations` are exactly the fail messages, in order.
        let fails: Vec<_> = ev
            .issues
            .iter()
            .filter(|i| i.severity == IssueSeverity::Fail)
            .map(|i| i.message.clone())
            .collect();
        assert_eq!(fails, ev.violations);

        // Not enforcing API 610 turns the same findings into review items.
        let relaxed = evaluate_coupled(
            &res.network,
            &CoupledConstraints {
                min_clearance_m: 0.15,
                enforce_api610: false,
                ..CoupledConstraints::default()
            },
        )
        .unwrap();
        assert!(relaxed.feasible, "{:?}", relaxed.violations);
        assert_eq!(
            relaxed
                .issues
                .iter()
                .filter(|i| i.source == "api610" && i.severity == IssueSeverity::Warn)
                .count(),
            2
        );
    }

    #[test]
    fn nozzle_relief_supports_the_pumps_with_few_rests() {
        let unsupported = route_manifold_3d(&two_pump_request(false)).expect("routing");
        let constraints = CoupledConstraints {
            min_clearance_m: 0.15,
            ..CoupledConstraints::default()
        };
        let relief =
            crate::nozzle_relief::relieve_pump_nozzle_loads(&unsupported.network, &constraints, 4)
                .unwrap();
        assert!(relief.evaluation.stress.pump_checks.iter().all(|p| p.passed == Some(true)));
        assert!(!relief.added_rests.is_empty() && relief.added_rests.len() <= 4);
        for id in &relief.added_rests {
            let node = relief.network.node(*id).unwrap();
            assert!(matches!(node.support, SupportKind::Rest { .. }));
            // Only free nodes are candidates.
            assert!(matches!(unsupported.network.node(*id).unwrap().support, SupportKind::Free));
        }
        // A budget of zero changes nothing.
        let none =
            crate::nozzle_relief::relieve_pump_nozzle_loads(&unsupported.network, &constraints, 0)
                .unwrap();
        assert!(none.added_rests.is_empty());
    }

    #[test]
    fn three_source_mixed_flow_manifold_without_pumps_conserves_mass_and_sizes_header() {
        let req = ManifoldRequest {
            name: "three-source-collector".to_string(),
            sources: vec![
                ManifoldSource {
                    id: "S1".to_string(),
                    position: [0.0, 0.0, 2.0],
                    exit_direction: None,
                    flow_m3_s: 0.015,
                    reservoir_head_m: 40.0,
                    pump_curve: None,
                    dn_override: None,
                },
                ManifoldSource {
                    id: "S2".to_string(),
                    position: [2.5, 0.0, 2.0],
                    exit_direction: None,
                    flow_m3_s: 0.025,
                    reservoir_head_m: 40.0,
                    pump_curve: None,
                    dn_override: None,
                },
                ManifoldSource {
                    id: "S3".to_string(),
                    position: [5.0, 0.0, 2.0],
                    exit_direction: None,
                    flow_m3_s: 0.020,
                    reservoir_head_m: 40.0,
                    pump_curve: None,
                    dn_override: None,
                },
            ],
            destination: ManifoldDestination {
                name: "HEADER_OUT".to_string(),
                position: [12.0, 4.0, 3.0],
                entry_direction: None,
                demand_m3_s: None,
                fixed_head_m: None,
            },
            obstacles: vec![],
            fluid: None,
            material: None,
            options: ManifoldOptions {
                min_clearance_m: 0.15,
                constraints: CoupledConstraints {
                    min_clearance_m: 0.15,
                    ..CoupledConstraints::default()
                },
                ..ManifoldOptions::default()
            },
        };

        let res = route_manifold_3d(&req).expect("3-source manifold must succeed");

        assert!(validate_network(&res.network).is_ok());
        assert_eq!(res.tee_node_ids.len(), 3);
        assert_eq!(res.branches.len(), 3);
        assert!((res.total_flow_m3_s - 0.060).abs() < 1e-9);

        // Smaller branch DNs vs larger header DN.
        for br in &res.branches {
            assert!(
                br.dn < res.header_dn,
                "expected branch '{}' DN{} < header DN{}",
                br.source_id,
                br.dn,
                res.header_dn
            );
        }

        // Verify mass conservation across all 3 source reservoirs into destination.
        let src_inflow_sum: f64 = res
            .network
            .nodes
            .iter()
            .filter(|n| matches!(n.hydraulic, HydraulicNodeKind::Reservoir { .. }))
            .map(|n| {
                let nh = res
                    .evaluation
                    .hydraulics
                    .nodes
                    .iter()
                    .find(|r| r.node_id == n.id)
                    .unwrap();
                // Reservoir net_outflow_m3_s is negative when supplying fluid into the network.
                -nh.net_outflow_m3_s
            })
            .sum();

        assert!(
            (src_inflow_sum - res.total_flow_m3_s).abs() < 1e-6,
            "total inflow from 3 sources ({:.6}) must equal destination demand ({:.6})",
            src_inflow_sum,
            res.total_flow_m3_s
        );

        assert!(res.evaluation.hydraulics.converged);
        assert!(res.evaluation.hydraulics.certificate.certified);
        assert!(
            res.evaluation.stress.detected_tees >= 2,
            "expected at least 2 B31J 3-way tees in 3-source manifold, got {}",
            res.evaluation.stress.detected_tees
        );
        assert_eq!(res.evaluation.clearance.collision_count, 0);
        // The friction rests at the two tees used to cycle between stuck-closed and lifted in
        // the old active-set contact iteration (reported as not converged). The semi-smooth
        // Newton contact solve settles them, with the contact conditions checked on the final
        // solution, and the design is feasible.
        assert!(res.evaluation.stress.converged);
        assert!(
            res.evaluation.feasible,
            "expected feasible 3-source manifold, got violations: {:?}",
            res.evaluation.violations
        );
    }

    #[test]
    fn rejects_fewer_than_two_sources_or_non_positive_flow() {
        let single_source = ManifoldRequest {
            name: "too-few".to_string(),
            sources: vec![ManifoldSource {
                id: "S1".to_string(),
                position: [0.0, 0.0, 1.0],
                exit_direction: None,
                flow_m3_s: 0.02,
                reservoir_head_m: 30.0,
                pump_curve: None,
                dn_override: None,
            }],
            destination: ManifoldDestination {
                name: "DEST".to_string(),
                position: [10.0, 2.0, 2.0],
                entry_direction: None,
                demand_m3_s: None,
                fixed_head_m: None,
            },
            obstacles: vec![],
            fluid: None,
            material: None,
            options: ManifoldOptions::default(),
        };
        assert!(
            route_manifold_3d(&single_source).is_err(),
            "must reject manifold with < 2 sources"
        );

        let zero_flow = ManifoldRequest {
            name: "non-positive-flow".to_string(),
            sources: vec![
                ManifoldSource {
                    id: "S1".to_string(),
                    position: [0.0, 0.0, 1.0],
                    exit_direction: None,
                    flow_m3_s: 0.02,
                    reservoir_head_m: 30.0,
                    pump_curve: None,
                    dn_override: None,
                },
                ManifoldSource {
                    id: "S2".to_string(),
                    position: [2.0, 0.0, 1.0],
                    exit_direction: None,
                    flow_m3_s: 0.0,
                    reservoir_head_m: 30.0,
                    pump_curve: None,
                    dn_override: None,
                },
            ],
            destination: ManifoldDestination {
                name: "DEST".to_string(),
                position: [10.0, 2.0, 2.0],
                entry_direction: None,
                demand_m3_s: None,
                fixed_head_m: None,
            },
            obstacles: vec![],
            fluid: None,
            material: None,
            options: ManifoldOptions::default(),
        };
        assert!(
            route_manifold_3d(&zero_flow).is_err(),
            "must reject manifold with zero flow"
        );

        let neg_flow = ManifoldRequest {
            sources: vec![
                zero_flow.sources[0].clone(),
                ManifoldSource {
                    flow_m3_s: -0.01,
                    ..zero_flow.sources[1].clone()
                },
            ],
            ..zero_flow
        };
        assert!(
            route_manifold_3d(&neg_flow).is_err(),
            "must reject manifold with negative flow"
        );
    }

    #[test]
    fn select_dn_for_flow_respects_target_velocity_and_bounds() {
        let dn_small = select_dn_for_flow(0.015, "40", 2.2, 3.0);
        let dim_small = lookup_pipe(dn_small, "40").unwrap();
        assert!(0.015 / dim_small.area_bore_m2 <= 2.2);

        let dn_large = select_dn_for_flow(0.060, "40", 2.2, 3.0);
        let dim_large = lookup_pipe(dn_large, "40").unwrap();
        assert!(0.060 / dim_large.area_bore_m2 <= 2.2);
        assert!(dn_large > dn_small);

        // Extreme flow falls back cleanly to DN 600.
        assert_eq!(select_dn_for_flow(10.0, "40", 2.2, 3.0), 600);
    }

    #[test]
    fn y_axis_manifold_with_header_obstacle_and_tight_sources_enforces_tee_spacing() {
        // Sources aligned along Y (only 0.3 m apart -> must expand to >= min_tee_spacing_m),
        // destination in -X / -Y with fixed reservoir head, obstacle blocking primary header zone.
        let req = ManifoldRequest {
            name: "y-axis-relocated-header".to_string(),
            sources: vec![
                ManifoldSource {
                    id: "A".to_string(),
                    position: [0.0, 0.3, 1.5],
                    exit_direction: None,
                    flow_m3_s: 0.012,
                    reservoir_head_m: 35.0,
                    pump_curve: None,
                    dn_override: None,
                },
                ManifoldSource {
                    id: "B".to_string(),
                    position: [0.0, 0.0, 1.5],
                    exit_direction: None,
                    flow_m3_s: 0.018,
                    reservoir_head_m: 35.0,
                    pump_curve: None,
                    dn_override: None,
                },
            ],
            destination: ManifoldDestination {
                name: "TANK_DEST".to_string(),
                position: [-8.0, -3.0, 2.5],
                entry_direction: None,
                demand_m3_s: None,
                fixed_head_m: Some(25.0),
            },
            obstacles: vec![ObstacleBox {
                id: "BLOCK_HDR".to_string(),
                name: "Primary Header Obstruction".to_string(),
                min: [-2.8, -1.5, 0.0],
                max: [-1.0, 1.8, 3.0],
                margin_m: 0.05,
            }],
            fluid: None,
            material: None,
            options: ManifoldOptions {
                min_tee_spacing_m: 0.8,
                min_clearance_m: 0.15,
                include_branch_isolation_valves: false,
                constraints: CoupledConstraints {
                    min_clearance_m: 0.15,
                    ..CoupledConstraints::default()
                },
                ..ManifoldOptions::default()
            },
        };

        let res = route_manifold_3d(&req).expect("Y-axis manifold around header obstacle must succeed");
        assert!(validate_network(&res.network).is_ok());
        assert_eq!(res.tee_node_ids.len(), 2);

        let tee_dist = vec_dist(res.branches[0].tee_position, res.branches[1].tee_position);
        assert!(
            tee_dist >= 0.8 - 1e-6,
            "tee spacing {:.3} m must be >= min_tee_spacing_m 0.8 m",
            tee_dist
        );
        assert_eq!(
            res.evaluation.clearance.collision_count, 0,
            "expected zero collisions, got {:?}",
            res.evaluation.clearance.colliding_edges
        );
        assert!(res.evaluation.hydraulics.converged);
        // Same tee rests as in the three-source manifold: they settle now. (This design is
        // still infeasible, for its 9.3 m/s velocity, which this test does not cover.)
        assert!(res.evaluation.stress.converged);
    }
}
