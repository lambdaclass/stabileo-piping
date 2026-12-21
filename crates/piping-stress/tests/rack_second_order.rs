//! Rack P-Delta feedback against independently assembled planar frames.
//! The references build their own Euler–Bernoulli and consistent geometric
//! stiffness matrices and never call the piping compiler or the engine solvers.
use dedaliano_engine::linalg::lu_solve;
use piping_ir::{PipingNetwork, SupportKind};
use piping_stress::rack_coupling::{review, review_second_order, review_with, RackStudy};
use serde_json::{json, Value};

const E: f64 = 200e6;

fn fixture() -> (PipingNetwork, RackStudy) {
    let req: Value =
        serde_json::from_str(include_str!("../../../docs/examples/rack-coupling.json")).unwrap();
    (
        serde_json::from_value(req["network"].clone()).unwrap(),
        serde_json::from_value(req["study"].clone()).unwrap(),
    )
}

fn near(a: f64, b: f64, tol: f64) {
    assert!((a - b).abs() < tol, "{a} vs {b}");
}

fn pipe_section() -> (f64, f64, f64) {
    let od: f64 = 0.1683;
    let id = od - 2. * 0.00711;
    let ei = E * std::f64::consts::PI * (od.powi(4) - id.powi(4)) / 64.;
    let ea = E * std::f64::consts::PI / 4. * (od * od - id * id);
    let w = 9.80665 / 1000. * std::f64::consts::PI / 4.
        * (7850. * (od * od - id * id) + 998.2 * id * id);
    (ea, ei, w)
}

/// Transverse beam (w, dw/dx) with the consistent geometric stiffness of a
/// constant axial force `axial`, tension positive.
fn bending(l: f64, ei: f64, axial: f64) -> [[f64; 4]; 4] {
    let k = [
        [12., 6. * l, -12., 6. * l],
        [6. * l, 4. * l * l, -6. * l, 2. * l * l],
        [-12., -6. * l, 12., -6. * l],
        [6. * l, 2. * l * l, -6. * l, 4. * l * l],
    ];
    let g = [
        [36., 3. * l, -36., 3. * l],
        [3. * l, 4. * l * l, -3. * l, -l * l],
        [-36., -3. * l, 36., -3. * l],
        [3. * l, -l * l, -3. * l, 4. * l * l],
    ];
    std::array::from_fn(|i| {
        std::array::from_fn(|j| ei / l.powi(3) * k[i][j] + axial / (30. * l) * g[i][j])
    })
}

// The fixture with rack compression P along the cantilever. The axial force is
// statically determinate (-P in every rack span), so the reference is linear
// in (w, dw/dx). DOFs as in tests/rack_coupling.rs: 0..8 rack nodes 2..5, 8,9
// pipe slopes, 10 the lifted tip.
fn cantilever_reference(ope: bool, lifted: bool, p: f64) -> Vec<f64> {
    cantilever_with(ope, lifted, p, 0.9)
}

fn cantilever_with(ope: bool, lifted: bool, p: f64, uplift: f64) -> Vec<f64> {
    let n = if lifted { 11 } else { 10 };
    let mut k = vec![0.; n * n];
    let mut f = vec![0.; n];
    let tip = if lifted { 10 } else { 6 };
    f[0] = -2.;
    if ope {
        f[tip] += uplift;
    }
    let mut beam = |d: [usize; 4], l: f64, ei: f64, axial: f64, w: f64| {
        let m = bending(l, ei, axial);
        for (i, &a) in d.iter().enumerate().filter(|(_, a)| **a < n) {
            f[a] -= w * l * [0.5, l / 12., 0.5, -l / 12.][i];
            for (j, &b) in d.iter().enumerate().filter(|(_, b)| **b < n) {
                k[a * n + b] += m[i][j];
            }
        }
    };
    let rack = E * 0.001;
    beam([n, n, 0, 1], 1., rack, -p, 0.);
    beam([0, 1, 2, 3], 1., rack, -p, 0.);
    beam([2, 3, 4, 5], 3., rack, -p, 0.);
    beam([4, 5, 6, 7], 3., rack, -p, 0.);
    let (_, ei, w) = pipe_section();
    beam([2, 3, 4, 8], 3., ei, 0., w);
    beam([4, 8, tip, 9], 3., ei, 0., w);
    lu_solve(&mut k, &mut f, n).unwrap()
}

fn compressed(p: f64) -> (PipingNetwork, RackStudy) {
    uplifted(p, 0.9)
}

/// `uplift` replaces the fixture's 0.9 kN OPE load at the end rest.
fn uplifted(p: f64, uplift: f64) -> (PipingNetwork, RackStudy) {
    let (net, mut study) = fixture();
    let mut net = serde_json::to_value(&net).unwrap();
    net["stressData"]["cases"]["HOT"]["loads"]["3"] = json!([0, 0, uplift, 0, 0, 0]);
    let net = serde_json::from_value(net).unwrap();
    let mut frame = serde_json::to_value(&study.frame).unwrap();
    frame["loads"]
        .as_array_mut()
        .unwrap()
        .push(json!({"type": "nodal", "data":
        {"nodeId": 5, "fx": -p, "fy": 0, "fz": 0, "mx": 0, "my": 0, "mz": 0}}));
    study.frame = serde_json::from_value(frame).unwrap();
    (net, study)
}

#[test]
fn compressed_cantilever_rack_matches_independent_pdelta_with_contact_selection() {
    // Euler load of the 8 m rack cantilever, about 7.7 MN.
    let critical = std::f64::consts::PI.powi(2) * E * 0.001 / (4. * 64.);
    for share in [0.2, 0.5, 0.8] {
        let p = share * critical;
        let (net, study) = compressed(p);
        let linear = review(&net, "HOT", &study).unwrap();
        let r = review_second_order(&net, "HOT", &study).unwrap();
        assert_ne!(linear.study_fingerprint, r.study_fingerprint);
        assert_eq!(linear.stiffness, r.stiffness);
        for (case, lin) in r.cases.iter().zip(&linear.cases) {
            assert!(lin.second_order.is_none());
            let so = case.second_order.as_ref().unwrap();
            assert!(so.b2_factor > 1. && so.relative_residual <= 1e-6, "{so:?}");
            assert!(so.coupling_iterations >= 2);
            // Exactly one contact set is admissible below the Euler load.
            let ope = case.label == "OPE";
            let free = cantilever_reference(ope, true, p);
            let lifted = free[10] - free[6] >= 0.;
            let u = if lifted {
                free
            } else {
                cantilever_reference(ope, false, p)
            };
            let tip = &case.connections[2];
            assert_eq!(tip.state, if lifted { "lifted" } else { "seated" }, "P={p}");
            for (i, c) in case.connections.iter().enumerate() {
                near(c.rack_motion[2], u[2 + 2 * i], 1e-9);
                near(c.rack_motion[4], -u[3 + 2 * i], 1e-9);
                let pipe = if lifted && i == 2 { 10 } else { 2 + 2 * i };
                near(c.pipe_motion[2], u[pipe], 1e-9);
                near(c.pipe_motion[4], -u[[3, 8, 9][i]], 1e-9);
                near(c.on_pipe[2], -c.on_rack[2], 1e-9);
            }
            if lifted {
                assert_eq!(tip.on_pipe, [0.; 6]);
                assert!(tip.clearance_m >= 0.);
            } else {
                assert!(tip.on_pipe[2] > 0.);
            }
            // P-Delta deepens the rack sag at the tip.
            assert!(case.connections[2].rack_motion[2] < lin.connections[2].rack_motion[2]);
            assert!(case.max_force_residual_kn < 1e-6 && case.max_translation_residual_m < 1e-9);
        }
    }
}

#[test]
fn second_order_feedback_flips_a_seated_rest_found_by_the_linear_seed() {
    let critical = std::f64::consts::PI.powi(2) * E * 0.001 / (4. * 64.);
    // A smaller uplift keeps the linear OPE seed seated. The deeper P-Delta sag
    // of the rack tip lifts the pipe off it.
    let uplift = 0.45;
    let flip = (1..20).map(|i| 0.05 * i as f64 * critical).find(|&p| {
        let (net, study) = uplifted(p, uplift);
        let lin = review(&net, "HOT", &study).unwrap();
        let so = review_second_order(&net, "HOT", &study).unwrap();
        lin.cases
            .iter()
            .zip(&so.cases)
            .any(|(a, b)| a.connections[2].state != b.connections[2].state)
    });
    let p = flip.expect("expected P-Delta feedback to change a rest contact");
    let (net, study) = uplifted(p, uplift);
    let so = review_second_order(&net, "HOT", &study).unwrap();
    let lin = review(&net, "HOT", &study).unwrap();
    let mut flipped = 0;
    for (a, b) in lin.cases.iter().zip(&so.cases) {
        if a.connections[2].state != b.connections[2].state {
            // The contact loop ran past the seed.
            assert!(b.iterations > a.iterations);
            let ope = b.label == "OPE";
            let free = cantilever_with(ope, true, p, uplift);
            let lifted = free[10] - free[6] >= 0.;
            assert_eq!(
                b.connections[2].state,
                if lifted { "lifted" } else { "seated" }
            );
            let u = if lifted {
                free
            } else {
                cantilever_with(ope, false, p, uplift)
            };
            for (i, c) in b.connections.iter().enumerate() {
                near(c.rack_motion[2], u[2 + 2 * i], 1e-9);
                near(
                    c.pipe_motion[2],
                    u[if lifted && i == 2 { 10 } else { 2 + 2 * i }],
                    1e-9,
                );
            }
            flipped += 1;
        }
    }
    assert!(flipped > 0);
}

/// Planar portal of two cantilever columns joined only by an anchored pipe.
/// Column 1 is slender and carries P, column 2 is stout. The pipe is the only
/// lateral path, so its thrust and weight change the column axial forces and
/// the rack sway changes the pipe actions: a genuine two-way feedback.
const H: f64 = 4.;
const L: f64 = 6.;
const SEGMENTS: usize = 4;
const SLENDER: (f64, f64) = (0.01, 1e-5);
const STOUT: (f64, f64) = (0.02, 1e-3);

fn portal(p: f64, lateral: f64, temperature: f64) -> (PipingNetwork, RackStudy) {
    let (net, _) = fixture();
    let mut net = serde_json::to_value(&net).unwrap();
    net["conditions"][0]["pressurePa"] = json!(0.);
    net["conditions"][0]["temperatureC"] = json!(temperature);
    net["nodes"] = json!([
        {"id": 1, "name": "A", "position": [0, 0, 0], "support": {"kind": "anchor"},
         "hydraulic": {"kind": "reservoir", "total_head_m": 80}},
        {"id": 2, "name": "B", "position": [L, 0, 0], "support": {"kind": "anchor"},
         "hydraulic": {"kind": "junction", "demand_m3_s": 0.001}}
    ]);
    let edge = net["edges"][0].clone();
    net["edges"] = json!([edge]);
    net["stressData"] = json!({});
    let mut nodes = serde_json::Map::new();
    let mut elements = serde_json::Map::new();
    let mut supports = serde_json::Map::new();
    for (c, x) in [(0, 0.), (1, L)] {
        for s in 0..=SEGMENTS {
            let id = c * (SEGMENTS + 1) + s + 1;
            nodes.insert(
                id.to_string(),
                json!({"id": id, "x": x, "y": 0, "z": H * s as f64 / SEGMENTS as f64}),
            );
            if s == 0 {
                supports.insert(id.to_string(), json!({"nodeId": id, "rx": true, "ry": true, "rz": true, "rrx": true, "rry": true, "rrz": true}));
            } else {
                let e = c * SEGMENTS + s;
                elements.insert(e.to_string(), json!({"id": e, "type": "frame", "nodeI": id - 1, "nodeJ": id, "materialId": 1, "sectionId": c + 1}));
            }
        }
    }
    let section =
        |id: usize, (a, i): (f64, f64)| json!({"id": id, "a": a, "iy": i, "iz": i, "j": 2. * i});
    let top = (SEGMENTS + 1, 2 * (SEGMENTS + 1));
    let frame = json!({
        "nodes": nodes, "elements": elements, "supports": supports,
        "sections": {"1": section(1, SLENDER), "2": section(2, STOUT)},
        "materials": {"1": {"id": 1, "e": 200000, "nu": 0.3}},
        "loads": [{"type": "nodal", "data": {"nodeId": top.0, "fx": lateral, "fy": 0, "fz": -p, "mx": 0, "my": 0, "mz": 0}}]
    });
    let study = json!({
        "frame": frame,
        "placement": {"translationM": [0, 0, H]},
        "attachments": [{"pipeNode": 1, "rackNode": top.0}, {"pipeNode": 2, "rackNode": top.1}]
    });
    (
        serde_json::from_value(net).unwrap(),
        serde_json::from_value(study).unwrap(),
    )
}

struct Element {
    ends: [usize; 2],
    ea: f64,
    ei: f64,
    geometric: bool,
}

/// Monolithic planar frame. DOFs (X, Z, θ) per node, θ counterclockwise from X
/// to Z, so the engine's ry is −θ. Column axial forces follow the current motion
/// and are iterated to a fixed point. Returns (motion, pipe end actions on the pipe).
fn portal_reference(
    p: f64,
    lateral: f64,
    thermal_strain: f64,
    second_order: bool,
) -> (Vec<f64>, [f64; 6]) {
    let per = SEGMENTS + 1;
    let xz = |node: usize| {
        let c = node / per;
        let s = node % per;
        ([0., L][c], H * s as f64 / SEGMENTS as f64)
    };
    let mut elements = vec![];
    for c in 0..2 {
        let (a, i) = [SLENDER, STOUT][c];
        for s in 0..SEGMENTS {
            elements.push(Element {
                ends: [c * per + s, c * per + s + 1],
                ea: E * a,
                ei: E * i,
                geometric: true,
            });
        }
    }
    let (ea, ei, w) = pipe_section();
    let pipe = Element {
        ends: [per - 1, 2 * per - 1],
        ea,
        ei,
        geometric: false,
    };
    // Bases 0 and `per` are fixed. Map node DOFs to equations.
    let mut index = vec![usize::MAX; 6 * per];
    let mut n = 0;
    for node in 0..2 * per {
        if node % per != 0 {
            for a in 0..3 {
                index[3 * node + a] = n;
                n += 1;
            }
        }
    }
    let local = |e: &Element| {
        let (xi, zi) = xz(e.ends[0]);
        let (xj, zj) = xz(e.ends[1]);
        let l = ((xj - xi).powi(2) + (zj - zi).powi(2)).sqrt();
        (l, (xj - xi) / l, (zj - zi) / l)
    };
    // Rows of the rotation: local (u, v, θ) from global (X, Z, θ).
    let rotate = |c: f64, s: f64| -> [[f64; 6]; 6] {
        let mut t = [[0.; 6]; 6];
        for k in [0, 3] {
            t[k][k] = c;
            t[k][k + 1] = s;
            t[k + 1][k] = -s;
            t[k + 1][k + 1] = c;
            t[k + 2][k + 2] = 1.;
        }
        t
    };
    let stiffness = |e: &Element, axial: f64| -> [[f64; 6]; 6] {
        let (l, c, s) = local(e);
        let b = bending(l, e.ei, if e.geometric { axial } else { 0. });
        let mut kl = [[0.; 6]; 6];
        let v = [1, 2, 4, 5];
        for i in 0..4 {
            for j in 0..4 {
                kl[v[i]][v[j]] = b[i][j];
            }
        }
        kl[0][0] = e.ea / l;
        kl[3][3] = e.ea / l;
        kl[0][3] = -e.ea / l;
        kl[3][0] = -e.ea / l;
        let t = rotate(c, s);
        std::array::from_fn(|i| {
            std::array::from_fn(|j| {
                (0..6)
                    .map(|a| (0..6).map(|b| t[a][i] * kl[a][b] * t[b][j]).sum::<f64>())
                    .sum()
            })
        })
    };
    let dofs = |e: &Element| -> [usize; 6] { std::array::from_fn(|k| 3 * e.ends[k / 3] + k % 3) };
    // Pipe equivalent loads in (X, Z, θ): weight and free thermal growth.
    let nt = ea * thermal_strain;
    let pipe_load = [
        -nt,
        -w * L / 2.,
        -w * L * L / 12.,
        nt,
        -w * L / 2.,
        w * L * L / 12.,
    ];
    let mut f = vec![0.; n];
    f[index[3 * (per - 1)]] += lateral;
    f[index[3 * (per - 1) + 1]] -= p;
    for (k, d) in dofs(&pipe).iter().enumerate() {
        f[index[*d]] += pipe_load[k];
    }
    let gather = |u: &[f64], e: &Element| -> [f64; 6] {
        dofs(e).map(|d| {
            if index[d] == usize::MAX {
                0.
            } else {
                u[index[d]]
            }
        })
    };
    let mut u = vec![0.; n];
    for _ in 0..200 {
        let mut k = vec![0.; n * n];
        for e in elements.iter().chain([&pipe]) {
            let ue = gather(&u, e);
            let (l, c, s) = local(e);
            let axial = if second_order {
                e.ea / l * ((ue[3] - ue[0]) * c + (ue[4] - ue[1]) * s)
            } else {
                0.
            };
            let ke = stiffness(e, axial);
            let d = dofs(e);
            for i in 0..6 {
                for j in 0..6 {
                    if index[d[i]] != usize::MAX && index[d[j]] != usize::MAX {
                        k[index[d[i]] * n + index[d[j]]] += ke[i][j];
                    }
                }
            }
        }
        let mut rhs = f.clone();
        let next = lu_solve(&mut k, &mut rhs, n).unwrap();
        let change = next
            .iter()
            .zip(&u)
            .map(|(a, b)| (a - b).abs())
            .fold(0., f64::max);
        u = next;
        if change < 1e-15 {
            break;
        }
    }
    let ue = gather(&u, &pipe);
    let kp = stiffness(&pipe, 0.);
    let end: [f64; 6] =
        std::array::from_fn(|i| (0..6).map(|j| kp[i][j] * ue[j]).sum::<f64>() - pipe_load[i]);
    let top = |node: usize| -> [f64; 3] { std::array::from_fn(|a| u[index[3 * node + a]]) };
    let mut out = top(per - 1).to_vec();
    out.extend(top(2 * per - 1));
    (out, end)
}

#[test]
fn pipe_braced_portal_matches_monolithic_pdelta_with_column_force_feedback() {
    // The slender column alone buckles near π²EI/(4H²) ≈ 308 kN.
    let (p, lateral, hot) = (200., 1.5, 81.);
    let (net, study) = portal(p, lateral, hot);
    let linear = review(&net, "HOT", &study).unwrap();
    let r = review_second_order(&net, "HOT", &study).unwrap();
    for (case, lin) in r.cases.iter().zip(&linear.cases) {
        let strain = if case.label == "OPE" {
            1.2e-5 * (hot - 21.)
        } else {
            0.
        };
        for (second, result) in [(false, lin), (true, case)] {
            let (u, end) = portal_reference(p, lateral, strain, second);
            for (k, c) in result.connections.iter().enumerate() {
                let tol = 1e-8 * u.iter().fold(0f64, |m, v| m.max(v.abs())).max(1e-3);
                near(c.rack_motion[0], u[3 * k], tol);
                near(c.rack_motion[2], u[3 * k + 1], tol);
                near(c.rack_motion[4], -u[3 * k + 2], tol);
                near(c.pipe_motion[0], u[3 * k], tol);
                near(c.on_pipe[0], end[3 * k], 1e-5);
                near(c.on_pipe[2], end[3 * k + 1], 1e-5);
                near(c.on_pipe[4], -end[3 * k + 2], 1e-5);
            }
        }
        // In OPE the softened slender column takes less of the pipe thrust and the
        // stout column top moves about 10 % less: a genuine change in the actions.
        if case.label == "OPE" {
            let (a, b) = (&lin.connections, &case.connections);
            assert!(
                a[0].on_pipe[0] - b[0].on_pipe[0] > 0.1,
                "{} {}",
                a[0].on_pipe[0],
                b[0].on_pipe[0]
            );
            assert!(b[1].rack_motion[0] < 0.95 * a[1].rack_motion[0]);
        }
        let so = case.second_order.as_ref().unwrap();
        assert!(so.b2_factor > 1. && so.relative_residual <= 1e-6);
        assert!(case.max_force_residual_kn < 1e-6 && case.max_moment_residual_knm < 1e-6);
    }
}

#[test]
fn second_order_balance_warnings_identify_each_affected_case() {
    let req: Value =
        serde_json::from_str(include_str!("../../../docs/examples/rack-braced.json")).unwrap();
    let net = serde_json::from_value(req["network"].clone()).unwrap();
    let study = serde_json::from_value(req["study"].clone()).unwrap();
    let report = review_second_order(&net, "HOT", &study).unwrap();
    let balance: Vec<_> = report
        .warnings
        .iter()
        .filter(|w| w.contains("P-Delta satisfies"))
        .collect();
    assert_eq!(balance.len(), 2, "{balance:?}");
    for case in &report.cases {
        assert!(!case.second_order.as_ref().unwrap().deformed_equilibrium_ok);
        let prefix = format!("{}: ", case.label);
        assert!(balance.iter().any(|w| w.starts_with(&prefix)), "{prefix}");
    }
}

#[test]
fn default_path_is_unchanged_and_the_option_is_explicit() {
    let (net, study) = fixture();
    let a = serde_json::to_value(review(&net, "HOT", &study).unwrap()).unwrap();
    let b = serde_json::to_value(review_with(&net, "HOT", &study, false).unwrap()).unwrap();
    assert_eq!(a, b);
    assert!(a["cases"]
        .as_array()
        .unwrap()
        .iter()
        .all(|c| c.get("secondOrder").is_none()));
    let so = serde_json::to_value(review_second_order(&net, "HOT", &study).unwrap()).unwrap();
    assert_eq!(so["stiffness"], a["stiffness"]);
    assert_eq!(so["condensedLoad"], a["condensedLoad"]);
    for case in so["cases"].as_array().unwrap() {
        let s = &case["secondOrder"];
        for key in [
            "iterations",
            "b2Factor",
            "relativeResidual",
            "deformedMaxImbalance",
            "couplingIterations",
        ] {
            assert!(s[key].is_number(), "{key}");
        }
        assert!(s["deformedEquilibriumOk"].is_boolean());
        assert!(case.get("passed").is_none());
    }
    // Without rack compression the feedback reproduces the linear coupling.
    for (x, y) in a["cases"]
        .as_array()
        .unwrap()
        .iter()
        .zip(so["cases"].as_array().unwrap())
    {
        for (c, d) in x["connections"]
            .as_array()
            .unwrap()
            .iter()
            .zip(y["connections"].as_array().unwrap())
        {
            assert_eq!(c["state"], d["state"]);
            for j in 0..6 {
                near(
                    c["rackMotion"][j].as_f64().unwrap(),
                    d["rackMotion"][j].as_f64().unwrap(),
                    1e-9,
                );
                near(
                    c["onPipe"][j].as_f64().unwrap(),
                    d["onPipe"][j].as_f64().unwrap(),
                    1e-6,
                );
            }
        }
    }
}

#[test]
fn rejects_instability_and_unsupported_combinations() {
    let critical = std::f64::consts::PI.powi(2) * E * 0.001 / (4. * 64.);
    let (net, study) = compressed(1.2 * critical);
    assert!(review(&net, "HOT", &study).is_ok());
    let error = review_second_order(&net, "HOT", &study).unwrap_err();
    assert!(
        error.contains("unstable") || error.contains("did not converge"),
        "{error}"
    );

    // Slender column of the portal over its own Euler load.
    let (net, study) = portal(400., 0., 21.);
    assert!(review_second_order(&net, "HOT", &study).is_err());

    let (net, mut study) = fixture();
    study.member_screen = Some(
        serde_json::from_value(
            json!({"limits":[{"members":[1,2,3,4],"tensionKn":120,"compressionKn":10,
            "shearYKn":20,"shearZKn":20,"torsionKnm":6,"bendingYKnm":4,"bendingZKnm":12}]}),
        )
        .unwrap(),
    );
    assert!(review(&net, "HOT", &study).is_ok());
    let error = review_second_order(&net, "HOT", &study).unwrap_err();
    assert!(error.contains("memberScreen"), "{error}");

    let (mut net, study) = fixture();
    net.nodes[2].support = SupportKind::Guide {
        clearance_m: 0.,
        friction: 0.,
    };
    // Frictionless guides are admitted. See tests/rack_second_order_restraints.rs.
    assert!(review(&net, "HOT", &study).is_ok());
    assert!(review_second_order(&net, "HOT", &study).is_ok());

    let (mut net, mut study) = fixture();
    net.nodes[1].support = SupportKind::Rest { friction: 0.3 };
    study.friction_steps_per_leg = Some(4);
    let error = review_second_order(&net, "HOT", &study).unwrap_err();
    assert!(error.contains("rackSecondOrder"), "{error}");
}
