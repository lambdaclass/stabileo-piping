//! A [`NodeLink`] holds and frees the *global* DOFs it names, whatever the direction of the few
//! micrometres that separate its two nodes. Invented two-cantilever model: pipe 1-2 anchored at
//! node 1, pipe 3-4 anchored at node 4, link 2-3 holding the three translations and two
//! rotations (a hinge about one global axis). Every check is on the response to a nodal load,
//! taken as the difference from the same model without it, so weight drops out.

use piping_ir::{NodeLink, PipingNetwork, SupportKind};
use piping_stress::{solve_stress, StressOptions, StressResult};
use serde_json::json;

type V3 = [f64; 3];

const ANCHOR_1: V3 = [-3.0, 0.0, 0.0];
/// Oblique to every global axis, so all six DOFs of the joint couple.
const ANCHOR_4: V3 = [1.5, 2.0, -1.0];
/// Force (kN) and moment (kN·m) at the loaded joint node.
const LOAD: [f64; 6] = [2.0, -3.0, 4.0, 1.5, -2.0, 2.5];

/// Unit directions oblique to every global axis, with the separation of the nodes (m).
const GAPS: [(V3, f64); 5] = [
    ([1.0 / 3.0, 2.0 / 3.0, -2.0 / 3.0], 1e-6),
    ([-2.0 / 3.0, 1.0 / 3.0, 2.0 / 3.0], 5e-6),
    ([2.0 / 7.0, -3.0 / 7.0, 6.0 / 7.0], 1e-5),
    ([-6.0 / 7.0, -2.0 / 7.0, -3.0 / 7.0], 1e-5),
    ([1., 0., 0.], 0.),
];

fn hinge(free: usize) -> [bool; 6] {
    std::array::from_fn(|dof| dof != free)
}
fn scale(v: V3, s: f64) -> V3 {
    v.map(|c| c * s)
}
fn add(a: V3, b: V3) -> V3 {
    std::array::from_fn(|i| a[i] + b[i])
}
fn sub(a: V3, b: V3) -> V3 {
    std::array::from_fn(|i| a[i] - b[i])
}
fn cross(a: V3, b: V3) -> V3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn largest(v: &[f64]) -> f64 {
    v.iter().fold(0.0, |m, x| m.max(x.abs()))
}

/// Node 3 sits `gap` away from node 2 (the origin). `link` gives the order of the link's nodes.
fn network(gap: V3, link: [usize; 2], dofs: [bool; 6]) -> PipingNetwork {
    let node = |id: usize, position: V3, kind: &str| {
        json!({"id": id, "position": position, "support": {"kind": kind},
            "hydraulic": {"kind": "junction", "demand_m3_s": 0}})
    };
    let pipe = |id: usize, from: usize, to: usize| {
        json!({"id": id, "from": from, "to": to, "material": "steel",
            "kind": {"kind": "pipe", "dn": 150, "schedule": "40", "roughness_m": 4.5e-5, "minor_loss_k": 0,
                "bend_radius_m": null, "insulation_thickness_m": 0, "insulation_density_kg_m3": 0}})
    };
    let mut net: PipingNetwork = serde_json::from_value(json!({
        "version": 1, "name": "Hinged joint", "installTemperatureC": 20,
        "fluid": {"name": "Water", "densityKgM3": 1000, "dynamicViscosityPaS": 0.001, "vaporPressurePa": 0},
        "materials": {"steel": {"name": "Steel", "grade": "custom", "eAmbientMpa": 200e3, "nu": 0.3,
            "densityKgM3": 7850, "alphaPerC": 1.2e-5, "scMpa": 138, "shMpa": 138, "syMpa": 241}},
        "conditions": [{"id": "OPE1", "name": "OPE1", "pressurePa": 0, "temperatureC": 20, "cycles": 1000}],
        "nodes": [node(1, ANCHOR_1, "anchor"), node(2, [0.0; 3], "free"), node(3, gap, "free"),
            node(4, ANCHOR_4, "anchor")],
        "edges": [pipe(1, 1, 2), pipe(2, 3, 4)],
        "obstacles": [], "stressData": {"cases": {}},
    }))
    .unwrap();
    net.stress_data.node_links = vec![NodeLink {
        a: link[0],
        b: link[1],
        dofs,
    }];
    net
}

fn solve(net: &PipingNetwork) -> StressResult {
    let result = solve_stress(net, &StressOptions::default()).unwrap();
    assert!(result.converged, "{:?}", result.warnings);
    result
}

/// Sustained response to [`LOAD`] at node `loaded`.
struct Response {
    net: PipingNetwork,
    loaded: usize,
    with: StressResult,
    without: StressResult,
}

impl Response {
    fn of(mut net: PipingNetwork, loaded: usize) -> Self {
        let without = solve(&net);
        net.nodes
            .iter_mut()
            .find(|n| n.id == loaded)
            .unwrap()
            .external_load_kn = Some(LOAD);
        Self {
            with: solve(&net),
            without,
            net,
            loaded,
        }
    }
    fn position(&self, id: usize) -> V3 {
        self.net.nodes.iter().find(|n| n.id == id).unwrap().position
    }
    /// Translations (m) and rotations (rad) of a node, in global order.
    fn motion(&self, id: usize) -> [f64; 6] {
        let of = |r: &StressResult| {
            let d = &r
                .displacements
                .iter()
                .find(|d| d.node_id == id && d.bend_point.is_none())
                .unwrap()
                .sus;
            [d.translation_m, d.rotation_rad].concat()
        };
        let (a, b) = (of(&self.with), of(&self.without));
        std::array::from_fn(|i| a[i] - b[i])
    }
    /// Force (kN) and moment (kN·m) of the support at a node on the pipe.
    fn reaction(&self, id: usize) -> (V3, V3) {
        let of = |r: &StressResult| {
            let s = r.reactions.iter().find(|s| s.node_id == id).unwrap();
            (s.sus_force_kn, s.sus_moment_knm)
        };
        let ((f, m), (f0, m0)) = (of(&self.with), of(&self.without));
        (sub(f, f0), sub(m, m0))
    }
    /// The joint node and the anchor of the pipe that carries no applied load.
    fn far_side(&self) -> (usize, usize) {
        if self.loaded == 2 {
            (3, 4)
        } else {
            (2, 1)
        }
    }
    /// Moment (kN·m) that crosses the link, from statics of the pipe without applied load:
    /// its anchor reaction taken about its joint node.
    fn moment_through_link(&self) -> V3 {
        let (joint, anchor) = self.far_side();
        let (force, moment) = self.reaction(anchor);
        add(
            moment,
            cross(sub(self.position(anchor), self.position(joint)), force),
        )
    }
    /// Everything compared between two models: joint motions and anchor reactions.
    fn summary(&self) -> (Vec<f64>, Vec<f64>) {
        let motions = [self.motion(2), self.motion(3)].concat();
        let reactions = [1, 4]
            .into_iter()
            .flat_map(|id| {
                let (f, m) = self.reaction(id);
                [f, m].concat()
            })
            .collect();
        (motions, reactions)
    }
}

/// The link's own conditions and statics of the whole model, with no reference to another solve.
fn check_hinge(r: &Response, free: usize, case: &str) {
    let (a, b) = (r.motion(2), r.motion(3));
    for dof in (0..6).filter(|&dof| dof != free) {
        assert!(
            (a[dof] - b[dof]).abs() < 1e-9,
            "{case}: held DOF {dof} differs: {} vs {}",
            a[dof],
            b[dof]
        );
    }
    // The joint moves and turns, and the free rotation really opens.
    assert!(
        largest(&a[..3]) > 1e-4 && largest(&a[3..]) > 1e-4,
        "{case}: {a:?}"
    );
    assert!(
        (a[free] - b[free]).abs() > 1e-4,
        "{case}: no relative rotation about the free axis: {a:?} vs {b:?}"
    );

    // No moment crosses about the free global axis; it does about the held ones.
    let through = r.moment_through_link();
    assert!(
        through[free - 3].abs() < 1e-4,
        "{case}: moment about the free axis: {through:?}"
    );
    assert!(
        largest(&through) > 1e-2,
        "{case}: the link carries no moment: {through:?}"
    );

    // Equilibrium of the two pipes together, moments about the origin. The gap is the lever arm
    // of the tie forces, which bounds the moment residual.
    let load_at = r.position(r.loaded);
    let (mut force, mut moment) = ([LOAD[0], LOAD[1], LOAD[2]], [LOAD[3], LOAD[4], LOAD[5]]);
    moment = add(moment, cross(load_at, force));
    for anchor in [1, 4] {
        let (f, m) = r.reaction(anchor);
        force = add(force, f);
        moment = add(moment, add(m, cross(r.position(anchor), f)));
    }
    assert!(largest(&force) < 1e-5, "{case}: force residual {force:?}");
    assert!(
        largest(&moment) < 2e-4,
        "{case}: moment residual {moment:?}"
    );
}

fn check_same(a: &Response, b: &Response, relative: f64, case: &str) {
    let ((ma, ra), (mb, rb)) = (a.summary(), b.summary());
    for (name, x, y) in [("motion", ma, mb), ("reaction", ra, rb)] {
        let tolerance = relative * largest(&y);
        for i in 0..x.len() {
            assert!(
                (x[i] - y[i]).abs() < tolerance,
                "{case}: {name} {i}: {} vs {} (tolerance {tolerance:e})",
                x[i],
                y[i]
            );
        }
    }
}

#[test]
fn hinge_about_each_global_axis_ignores_the_direction_of_a_micron_gap() {
    for free in 3..6 {
        let mut first: Option<Response> = None;
        for (direction, distance) in GAPS {
            let gap = scale(direction, distance);
            for link in [[2, 3], [3, 2]] {
                let case = format!(
                    "free DOF {free}, gap {distance:e} m along {direction:?}, link {link:?}"
                );
                let r = Response::of(network(gap, link, hinge(free)), 2);
                check_hinge(&r, free, &case);
                // Moving a node by micrometres changes metres of pipe by parts per million, so
                // every direction and size of the gap gives the same joint.
                match &first {
                    Some(reference) => check_same(&r, reference, 2e-4, &case),
                    None => first = Some(r),
                }
            }
        }
    }
}

#[test]
fn hinge_does_not_depend_on_which_node_is_named_first_or_loaded() {
    let (direction, distance) = GAPS[2];
    let gap = scale(direction, distance);
    for free in [3, 5] {
        for loaded in [2, 3] {
            let forward = Response::of(network(gap, [2, 3], hinge(free)), loaded);
            let reverse = Response::of(network(gap, [3, 2], hinge(free)), loaded);
            for (r, order) in [(&forward, "2-3"), (&reverse, "3-2")] {
                check_hinge(
                    r,
                    free,
                    &format!("free DOF {free}, load at {loaded}, link {order}"),
                );
            }
            check_same(
                &forward,
                &reverse,
                1e-7,
                &format!("free DOF {free}, load at {loaded}"),
            );
        }
    }
}

/// A spring support at one node of the link takes its share of the load in global axes: its
/// reaction is `-k u` of that node and closes the equilibrium of the model.
#[test]
fn spring_support_at_a_linked_node_reacts_in_global_axes() {
    let (direction, distance) = GAPS[1];
    let stiffness = [3000.0, 0.0, 8000.0];
    for (free, link, sprung) in [(4, [2, 3], 3), (5, [3, 2], 2), (3, [2, 3], 2)] {
        let case = format!("free DOF {free}, link {link:?}, spring at {sprung}");
        let mut net = network(scale(direction, distance), link, hinge(free));
        net.nodes
            .iter_mut()
            .find(|n| n.id == sprung)
            .unwrap()
            .support = SupportKind::Flexible {
            k_trans_kn_m: stiffness,
            k_rot_knm_rad: [0.0; 3],
        };
        let r = Response::of(net, 2);
        let (a, b) = (r.motion(2), r.motion(3));
        for dof in (0..6).filter(|&dof| dof != free) {
            assert!(
                (a[dof] - b[dof]).abs() < 1e-9,
                "{case}: held DOF {dof}: {} vs {}",
                a[dof],
                b[dof]
            );
        }
        assert!((a[free] - b[free]).abs() > 1e-5, "{case}: {a:?} vs {b:?}");

        let (spring, spring_moment) = r.reaction(sprung);
        let moved = r.motion(sprung);
        for i in 0..3 {
            assert!(
                (spring[i] + stiffness[i] * moved[i]).abs() < 1e-5,
                "{case}: spring axis {i}: {spring:?} vs {moved:?}"
            );
        }
        assert!(
            largest(&spring) > 0.1 && spring[1].abs() < 1e-9 && largest(&spring_moment) < 1e-9,
            "{case}: {spring:?}"
        );

        let (mut force, mut moment) = ([LOAD[0], LOAD[1], LOAD[2]], [LOAD[3], LOAD[4], LOAD[5]]);
        for id in [1, 4, sprung] {
            let (f, m) = r.reaction(id);
            force = add(force, f);
            moment = add(moment, add(m, cross(r.position(id), f)));
        }
        assert!(largest(&force) < 1e-5, "{case}: force residual {force:?}");
        assert!(
            largest(&moment) < 2e-4,
            "{case}: moment residual {moment:?}"
        );
    }
}

#[test]
fn nodes_further_apart_than_a_millimetre_are_not_a_link() {
    let direction = GAPS[0].0;
    for distance in [1.5e-3, 0.05] {
        for link in [[2, 3], [3, 2]] {
            let net = network(scale(direction, distance), link, hinge(5));
            let err = solve_stress(&net, &StressOptions::default()).unwrap_err();
            let name = format!("Node link {}-{}", link[0], link[1]);
            assert!(
                err.contains(&name) && err.contains("apart"),
                "{distance} m, {link:?}: {err}"
            );
        }
    }
}
