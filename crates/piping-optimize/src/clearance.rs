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

const MIN_INDEX_SIZE: usize = 64;
const LEAF_SIZE: usize = 8;

struct EdgeGeom<'a> {
    edge: &'a PipingEdge,
    p0: Vec3,
    p1: Vec3,
    outer_radius: f64,
}

#[derive(Clone, Copy)]
struct Bounds {
    lo: Vec3,
    hi: Vec3,
    radius: f64,
}

impl Bounds {
    fn segment(g: &EdgeGeom<'_>) -> Self {
        // add_scaled is monotone on [0,1] in each coordinate. Its value at
        // t=1 may differ from p1 by much more than an ulp of p1 after cancellation.
        let end = add_scaled(g.p0, sub(g.p1, g.p0), 1.0);
        Self {
            lo: std::array::from_fn(|k| g.p0[k].min(g.p1[k]).min(end[k])),
            hi: std::array::from_fn(|k| g.p0[k].max(g.p1[k]).max(end[k])),
            radius: g.outer_radius,
        }
    }

    fn include(&mut self, b: Self) {
        for k in 0..3 {
            self.lo[k] = self.lo[k].min(b.lo[k]);
            self.hi[k] = self.hi[k].max(b.hi[k]);
        }
        self.radius = self.radius.max(b.radius);
    }

    fn excludes(&self, b: &Self, worst: f64, minimum: f64) -> bool {
        // Monotone lower bound in the same arithmetic order as the exact
        // test, including the two separate radius subtractions. Never drop a tie.
        let gap =
            std::array::from_fn(|k| (self.lo[k] - b.hi[k]).max(b.lo[k] - self.hi[k]).max(0.0));
        let squared = dot(gap, gap);
        if squared == 0.0 {
            return false;
        }
        let lower = (squared.sqrt() - self.radius - b.radius).next_down();
        lower.is_finite() && lower > worst && lower > minimum
    }
}

// Consecutive edge ranges in preorder. Skipping a subtree jumps directly
// to the next range. Visiting both children retains the original pair order.
struct Group {
    bounds: Bounds,
    start: usize,
    end: usize,
    next: usize,
}

impl Group {
    fn append(groups: &mut Vec<Self>, geoms: &[EdgeGeom<'_>], start: usize) -> Bounds {
        let at = groups.len();
        let mut bounds = Bounds::segment(&geoms[0]);
        groups.push(Self {
            bounds,
            start,
            end: start + geoms.len(),
            next: 0,
        });
        if geoms.len() <= LEAF_SIZE {
            for g in &geoms[1..] {
                bounds.include(Bounds::segment(g));
            }
        } else {
            let mid = geoms.len() / 2;
            bounds = Self::append(groups, &geoms[..mid], start);
            bounds.include(Self::append(groups, &geoms[mid..], start + mid));
        }
        groups[at].bounds = bounds;
        groups[at].next = groups.len();
        bounds
    }
}

fn can_index(g: &EdgeGeom<'_>) -> bool {
    // The distance routine forms differences, dot products and products of
    // two dots. With |coordinate| <= M those numerators are <= 288 M^4.
    // Fall back before overflowing intermediates could defeat monotonicity.
    let limit = f64::MAX.sqrt().sqrt() / 8.0;
    g.outer_radius >= 0.0
        && g.outer_radius <= limit
        && g.p0.iter().chain(&g.p1).all(|x| x.abs() <= limit)
}

fn edge_geometries(net: &PipingNetwork, indexed: bool) -> Vec<EdgeGeom<'_>> {
    // Preserve net.node's first match, even on unvalidated input.
    let mut nodes = std::collections::HashMap::new();
    if indexed {
        for n in &net.nodes {
            nodes.entry(n.id).or_insert(n);
        }
    }
    let node = |id| {
        if indexed {
            nodes.get(&id).copied()
        } else {
            net.node(id)
        }
    };
    let mut geoms: Vec<EdgeGeom<'_>> = Vec::with_capacity(net.edges.len());
    for edge in &net.edges {
        let (Some(n0), Some(n1)) = (node(edge.from), node(edge.to)) else {
            continue;
        };
        geoms.push(EdgeGeom {
            edge,
            p0: n0.position,
            p1: n1.position,
            outer_radius: edge_outer_radius_m(edge),
        });
    }
    geoms
}

/// Checks capsule-vs-AABB clearance against all obstacles and capsule-vs-capsule
/// clearance between every pair of non-adjacent piping edges.
pub fn check_clearance(net: &PipingNetwork, min_clearance_m: f64) -> ClearanceReport {
    check_with_index(net, min_clearance_m, net.edges.len() >= MIN_INDEX_SIZE)
}

fn check_with_index(net: &PipingNetwork, min_clearance_m: f64, indexed: bool) -> ClearanceReport {
    let mut collision_count = 0usize;
    let mut worst_clearance = f64::INFINITY;
    let mut colliding_edges: Vec<(EdgeId, String)> = Vec::new();

    let geoms = edge_geometries(net, indexed);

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
    let mut groups = Vec::new();
    if indexed
        && geoms.len() >= MIN_INDEX_SIZE
        && min_clearance_m.is_finite()
        && geoms.iter().all(can_index)
    {
        Group::append(&mut groups, &geoms, 0);
    }
    for (i, a) in geoms.iter().enumerate() {
        let mut check = |others: &[EdgeGeom<'_>], worst: &mut f64| {
            for b in others {
                if edges_share_node(a.edge, b.edge) {
                    continue;
                }
                let dist = segment_to_segment_distance(a.p0, a.p1, b.p0, b.p1);
                let clearance = dist - a.outer_radius - b.outer_radius;
                if clearance < *worst {
                    *worst = clearance;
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
        };
        if groups.is_empty() {
            check(&geoms[i + 1..], &mut worst_clearance);
            continue;
        }
        let bounds = Bounds::segment(a);
        let mut k = 0;
        while let Some(group) = groups.get(k) {
            if group.end <= i + 1
                || bounds.excludes(&group.bounds, worst_clearance, min_clearance_m)
            {
                k = group.next;
                continue;
            }
            k += 1;
            if k == group.next {
                check(
                    &geoms[group.start.max(i + 1)..group.end],
                    &mut worst_clearance,
                );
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

    let mut min_dist_sq =
        point_to_aabb_dist_sq(p0, bmin, bmax).min(point_to_aabb_dist_sq(p1, bmin, bmax));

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

#[cfg(test)]
mod tests {
    use super::*;
    use piping_ir::{Fluid, HydraulicNodeKind, ObstacleBox, PipingNode, SupportKind};

    fn line(n: usize) -> PipingNetwork {
        let id = |i| 17 * i + 9;
        let nodes = (0..=n)
            .map(|i| PipingNode {
                id: id(i),
                name: None,
                position: [i as f64, 0., 0.],
                hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0. },
                support: SupportKind::Free,
                imposed_displacement_m: None,
                external_load_kn: None,
            })
            .collect();
        let edges = (0..n)
            .map(|i| PipingEdge {
                id: id(n - i),
                name: None,
                from: id(i),
                to: id(i + 1),
                kind: EdgeKind::Pipe {
                    dn: 150,
                    schedule: "40".into(),
                    roughness_m: 0.,
                    minor_loss_k: 0.,
                    bend_radius_m: None,
                    insulation_thickness_m: 0.,
                    insulation_density_kg_m3: 0.,
                },
                material: "steel".into(),
                hydraulic_data: Default::default(),
            })
            .collect();
        PipingNetwork {
            version: 1,
            name: "Clearance".into(),
            install_temperature_c: 21.,
            fluid: Fluid::water_20c(),
            materials: Default::default(),
            conditions: vec![],
            nodes,
            edges,
            stress_data: Default::default(),
            obstacles: vec![],
        }
    }

    fn compare(net: &PipingNetwork, minimum: f64) -> ClearanceReport {
        let expected = check_with_index(net, minimum, false);
        let actual = check_clearance(net, minimum);
        assert_eq!(
            actual.min_clearance_m.to_bits(),
            expected.min_clearance_m.to_bits()
        );
        assert_eq!(actual, expected);
        actual
    }

    #[test]
    fn preserve_minimum_ties_and_pair_order() {
        for n in [0, 1, 2, MIN_INDEX_SIZE - 1, MIN_INDEX_SIZE, 199] {
            let mut net = line(n);
            let report = compare(&net, 0.05);
            if n < 3 {
                assert_eq!(report.min_clearance_m, NO_PAIRS_CLEARANCE_M);
                continue;
            }
            let tie = report.min_clearance_m;
            assert_eq!(compare(&net, tie).collision_count, 0);
            assert_eq!(compare(&net, tie.next_up()).collision_count, n - 2);
            net.edges.reverse();
            compare(&net, 3.);
            net.edges.sort_by_key(|e| e.id % 19);
            compare(&net, 3.);
            // First matching node wins. Missing endpoints are skipped.
            let mut duplicate = net.nodes[2].clone();
            duplicate.position = [100., 50., 50.];
            net.nodes.push(duplicate);
            net.edges[3].to = usize::MAX;
            compare(&net, 2.);
            for edge in &mut net.edges {
                edge.from = net.nodes[0].id;
            }
            assert_eq!(compare(&net, 1.).min_clearance_m, NO_PAIRS_CLEARANCE_M);
        }
    }

    #[test]
    fn preserve_obstacle_order_radii_and_overlapping_boxes() {
        let mut net = line(129);
        net.obstacles.push(ObstacleBox {
            id: "column".into(),
            name: "Column".into(),
            min: [0.3, 0.4, -2.],
            max: [0.7, 0.6, 2.],
            margin_m: 0.2,
        });
        for (i, edge) in net.edges.iter_mut().enumerate() {
            if let EdgeKind::Pipe {
                insulation_thickness_m,
                ..
            } = &mut edge.kind
            {
                *insulation_thickness_m = if i == 101 { 4. } else { (i % 4) as f64 * 0.02 };
            }
        }
        compare(&net, 0.25);
        for (i, node) in net.nodes.iter_mut().enumerate() {
            let t = (i / 2) as f64;
            node.position = [t.cos(), t.sin(), (t * 0.03).sin()];
        }
        for threshold in [-1., 0., 0.05, 1.] {
            compare(&net, threshold);
        }
    }

    #[test]
    fn cancellation_and_nonfinite_inputs_preserve_the_exhaustive_result() {
        let mut net = line(83);
        net.nodes[65].position[0] = 1e18;
        net.nodes[66].position[0] = 3.;
        // The endpoint reconstructed at t=1 is zero, outside the geometric box.
        let g = EdgeGeom {
            edge: &net.edges[65],
            p0: net.nodes[65].position,
            p1: net.nodes[66].position,
            outer_radius: 0.,
        };
        assert!(Bounds::segment(&g).lo[0] <= 0.);
        compare(&net, 0.);
        for x in [1e-200, 1e70, 1e150, f64::MAX, f64::INFINITY, f64::NAN] {
            net.nodes[20].position[1] = x;
            compare(&net, 0.05);
        }
        net.nodes[20].position[1] = 0.;
        for x in [f64::MAX, f64::INFINITY, f64::NAN] {
            compare(&net, x);
            if let EdgeKind::Pipe {
                insulation_thickness_m,
                ..
            } = &mut net.edges[72].kind
            {
                *insulation_thickness_m = x;
            }
            compare(&net, 0.05);
        }
    }

    #[test]
    fn mixed_scales_and_order_match_every_exhaustive_pair() {
        let mut state = 48_723_u64;
        let mut random = || {
            state = state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1);
            (state >> 11) as f64 / ((1_u64 << 53) as f64)
        };
        for trial in 0..60 {
            let n = MIN_INDEX_SIZE + (100. * random()) as usize;
            let mut net = line(n);
            let scale = [1., 1e-180, 1e65, 1e3, 1e16, 1e-12][trial % 6];
            let origin = if trial % 4 == 0 { 1e17 } else { 0. };
            for (j, node) in net.nodes.iter_mut().enumerate() {
                let x = if trial % 7 == 0 { random() } else { j as f64 };
                node.position = [
                    origin + x * scale,
                    (random() - 0.5) * scale,
                    (random() - 0.5) * scale,
                ];
            }
            for j in 0..n {
                if random() < 0.25 {
                    net.edges.swap(j, (random() * n as f64) as usize);
                }
                if let EdgeKind::Pipe {
                    insulation_thickness_m,
                    ..
                } = &mut net.edges[j].kind
                {
                    *insulation_thickness_m = random() * 0.1;
                }
            }
            let tie = compare(&net, 0.05).min_clearance_m;
            compare(&net, tie.next_up());
        }
    }

    #[test]
    #[ignore = "serial release timing probe, see PLANT_WORKBENCH.md"]
    fn measure_clearance() {
        use std::hint::black_box;
        use std::time::Instant;
        let indexed = match std::env::var("CLEARANCE_MODE").as_deref() {
            Ok("index") => true,
            Ok("scan") => false,
            _ => panic!("set CLEARANCE_MODE to index or scan"),
        };
        for n in [64, 640, 1_800, 3_200] {
            for layout in ["ordered", "shuffled", "overlap"] {
                let mut net = line(n);
                let threshold = match layout {
                    "shuffled" => {
                        net.edges
                            .sort_by_key(|e| (e.id as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15));
                        0.05
                    }
                    "overlap" => {
                        for (i, node) in net.nodes.iter_mut().enumerate() {
                            node.position[0] = (i % 2) as f64;
                        }
                        // Keep all pairs in the exact path without allocating
                        // millions of diagnostic strings in the timing loop.
                        -0.2
                    }
                    _ => 0.05,
                };
                let run = || check_with_index(black_box(&net), threshold, indexed);
                let expected = run();
                assert_eq!(expected.collision_count, 0);
                let mut samples = [0_u128; 5];
                for sample in &mut samples {
                    let start = Instant::now();
                    let result = black_box(run());
                    *sample = start.elapsed().as_nanos();
                    assert_eq!(result, expected);
                }
                samples.sort_unstable();
                println!(
                    "clearance {indexed} {n} {layout} {} {:?} median_ns {}",
                    expected.min_clearance_m.to_bits(),
                    samples,
                    samples[2]
                );
            }
        }
    }
}
