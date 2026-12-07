use piping_ir::{lookup_pipe, EdgeId, EdgeKind, PipingEdge, PipingNetwork, Vec3};
use serde::{Deserialize, Serialize};

/// Sentinel clearance reported when no obstacles and no non-adjacent pipe pairs exist.
const NO_PAIRS_CLEARANCE_M: f64 = 1_000.0;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClearanceReport {
    pub collision_count: usize,
    pub min_clearance_m: f64,
    pub colliding_edges: Vec<(EdgeId, String)>,
}

/// Checks capsule-vs-AABB clearance against all obstacles and capsule-vs-capsule
/// clearance between every pair of non-adjacent piping edges.
pub fn check_clearance(net: &PipingNetwork, min_clearance_m: f64) -> ClearanceReport {
    let mut collision_count = 0usize;
    let mut worst_clearance = f64::INFINITY;
    let mut colliding_edges: Vec<(EdgeId, String)> = Vec::new();

    struct EdgeGeom<'a> {
        edge: &'a PipingEdge,
        p0: Vec3,
        p1: Vec3,
        outer_radius: f64,
    }

    let mut geoms: Vec<EdgeGeom<'_>> = Vec::with_capacity(net.edges.len());
    for edge in &net.edges {
        let (Some(n0), Some(n1)) = (net.node(edge.from), net.node(edge.to)) else {
            continue;
        };
        geoms.push(EdgeGeom {
            edge,
            p0: n0.position,
            p1: n1.position,
            outer_radius: edge_outer_radius_m(edge),
        });
    }

    // 1. Pipe capsule vs. obstacle AABB clearance.
    for g in &geoms {
        for obs in &net.obstacles {
            let dist = segment_to_aabb_distance(g.p0, g.p1, obs.min, obs.max);
            let clearance = dist - g.outer_radius - obs.margin_m;
            if clearance < worst_clearance {
                worst_clearance = clearance;
            }
            if clearance < min_clearance_m {
                collision_count += 1;
                colliding_edges.push((
                    g.edge.id,
                    format!(
                        "obstacle '{}' (clearance {:.3} m < {:.3} m)",
                        obs.name, clearance, min_clearance_m
                    ),
                ));
            }
        }
    }

    // 2. Non-adjacent pipe capsule vs. pipe capsule clearance.
    for i in 0..geoms.len() {
        for j in (i + 1)..geoms.len() {
            let a = &geoms[i];
            let b = &geoms[j];
            if edges_share_node(a.edge, b.edge) {
                continue;
            }
            let dist = segment_to_segment_distance(a.p0, a.p1, b.p0, b.p1);
            let clearance = dist - a.outer_radius - b.outer_radius;
            if clearance < worst_clearance {
                worst_clearance = clearance;
            }
            if clearance < min_clearance_m {
                collision_count += 1;
                colliding_edges.push((
                    a.edge.id,
                    format!(
                        "pipe edge {} (clearance {:.3} m < {:.3} m)",
                        b.edge.id, clearance, min_clearance_m
                    ),
                ));
            }
        }
    }

    let reported_min = if worst_clearance.is_finite() {
        worst_clearance
    } else {
        NO_PAIRS_CLEARANCE_M
    };

    ClearanceReport {
        collision_count,
        min_clearance_m: reported_min,
        colliding_edges,
    }
}

fn edges_share_node(a: &PipingEdge, b: &PipingEdge) -> bool {
    a.from == b.from || a.from == b.to || a.to == b.from || a.to == b.to
}

fn edge_outer_radius_m(edge: &PipingEdge) -> f64 {
    match &edge.kind {
        EdgeKind::Pipe {
            dn,
            schedule,
            insulation_thickness_m,
            ..
        } => {
            let pipe_r = lookup_pipe(*dn, schedule)
                .map(|p| 0.5 * p.od_m)
                .unwrap_or(0.0);
            pipe_r + insulation_thickness_m.max(0.0)
        }
        EdgeKind::Pump { dn, schedule, .. } | EdgeKind::Valve { dn, schedule, .. } => {
            lookup_pipe(*dn, schedule)
                .map(|p| 0.5 * p.od_m)
                .unwrap_or(0.0)
        }
    }
}

/// Exact analytical Euclidean distance between 3D line segment `(p0, p1)` and AABB `[raw_min, raw_max]`.
///
/// The squared distance `f(t) = dist(p0 + t*(p1 - p0), AABB)^2` is a convex piecewise-quadratic
/// function of `t in [0, 1]` whose pieces change only where a coordinate crosses a box face plane.
/// Splitting `[0, 1]` at all face-crossing parameters (at most 6) yields exact quadratic sub-intervals
/// minimized analytically without iterative approximation.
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
    let d = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];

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

    let mut min_dist_sq = point_to_aabb_dist_sq(p0, bmin, bmax).min(point_to_aabb_dist_sq(
        p1, bmin, bmax,
    ));

    for idx in 0..(breaks.len() - 1) {
        let ta = breaks[idx];
        let tb = breaks[idx + 1];
        if tb - ta <= 1e-15 {
            continue;
        }
        let tm = 0.5 * (ta + tb);
        let pm = [p0[0] + tm * d[0], p0[1] + tm * d[1], p0[2] + tm * d[2]];

        // On (ta, tb), the active clamping faces are constant.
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
            let pt = [p0[0] + t * d[0], p0[1] + t * d[1], p0[2] + t * d[2]];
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
///
/// The squared distance over `(s, t) in [0, 1]^2` is convex quadratic, so its global minimum
/// occurs either at the interior stationary point (when segments are non-parallel) or on one
/// of the four boundary edges of `[0, 1]^2` (point-to-segment distances).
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

    // 1. Interior stationary point (if segments are not parallel/degenerate).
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

    // 2. Four boundary edges of [0, 1]^2 (handles parallel, collinear, and degenerate segments).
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
