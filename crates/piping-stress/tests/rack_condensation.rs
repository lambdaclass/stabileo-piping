//! One-way rack research fixture. No rack displacement is fed into the pipe solve.
//! See docs/STRUCTURAL_COUPLING.md for axes, units and the limits of this comparison.
use dedaliano_engine::solver::{
    dof::DofNumbering,
    linear::solve_3d,
    reduction::{guyan_reduce_3d, GuyanInput3D},
};
use piping_ir::{PipingNetwork, SupportKind};
use piping_stress::support_loads::support_load_sheet;
use serde_json::json;

const PORTS: [usize; 3] = [3, 4, 5];
const X: [f64; 5] = [0., 1., 2., 5., 8.];

// Forces and moments exerted by the pipe on the rack. The rack root is 2 m upstream
// of the pipe anchor. Keep the complete operating case including the anchor moment.
fn operating_loads() -> [[f64; 6]; 3] {
    let q: serde_json::Value =
        serde_json::from_str(include_str!("../../../docs/examples/pressure-contact.json")).unwrap();
    let mut net: PipingNetwork = serde_json::from_value(q["network"].clone()).unwrap();
    net.conditions.retain(|c| c.id == "HIGH");
    net.stress_data = Default::default();
    net.nodes[1].support = SupportKind::Rest { friction: 0. };
    net.nodes[1].position[0] = 3.;
    let mut tip = net.nodes[1].clone();
    tip.id = 3;
    tip.position[0] = 6.;
    net.nodes.push(tip);
    let mut span = net.edges[0].clone();
    span.id = 2;
    span.from = 2;
    span.to = 3;
    net.edges.push(span);
    let opts = serde_json::from_value(q["options"].clone()).unwrap();
    let sheet = support_load_sheet(&net, &net.conditions[0], &opts, &Default::default()).unwrap();
    assert!(sheet.converged);
    let ope = sheet.cases.iter().position(|c| c.id == "OPE").unwrap();
    std::array::from_fn(|i| {
        let s = sheet.supports.iter().find(|s| s.node_id == i + 1).unwrap();
        assert_eq!(s.position_m[0] + 2., X[PORTS[i] - 1]);
        assert!(s.loads[ope][2] < 0.);
        s.loads[ope]
    })
}

fn rack(loads: &[[f64; 6]; 3], internal_fz: f64) -> GuyanInput3D {
    let mut model = json!({
        "nodes": {}, "elements": {},
        "materials": {"1": {"id":1,"e":200000.0,"nu":0.3}},
        "sections": {"1":{"id":1,"a":0.01,"iy":0.001,"iz":0.001,"j":0.002}},
        "supports": {"1":{"nodeId":1,"rx":true,"ry":true,"rz":true,"rrx":true,"rry":true,"rrz":true}},
        "loads": []
    });
    for (i, x) in X.into_iter().enumerate() {
        let id = i + 1;
        model["nodes"][id.to_string()] = json!({"id":id,"x":x,"y":0.,"z":0.});
        if i > 0 {
            model["elements"][i.to_string()] =
                json!({"id":i,"type":"frame","nodeI":i,"nodeJ":id,"materialId":1,"sectionId":1});
            let [fx, fy, fz, mx, my, mz] = if i == 1 {
                [0., 0., internal_fz, 0., 0., 0.]
            } else {
                loads[i - 2]
            };
            model["loads"].as_array_mut().unwrap().push(json!({"type":"nodal","data":{"nodeId":id,"fx":fx,"fy":fy,"fz":fz,"mx":mx,"my":my,"mz":mz}}));
        }
    }
    GuyanInput3D {
        solver: serde_json::from_value(model).unwrap(),
        boundary_nodes: vec![5, 3, 4], // Deliberately different from physical order.
    }
}

// Response at x to a unit action at a. Integrate the two bending moment diagrams
// over [0,min(x,a)]. Positive rotation about Y moves the +X cantilever toward -Z.
fn influence(x: f64, a: f64, component: usize) -> [f64; 6] {
    let e = 200e6;
    let ei = e * 0.001;
    let s = x.min(a);
    let bend = s * s * (3. * x.max(a) - s) / (6. * ei);
    let rotation = s * (a - s / 2.) / ei;
    let translation = s * (x - s / 2.) / ei;
    match component {
        0 => [s / (e * 0.01), 0., 0., 0., 0., 0.],
        1 => [0., bend, 0., 0., 0., rotation],
        2 => [0., 0., bend, 0., -rotation, 0.],
        3 => [0., 0., 0., s / (e / 2.6 * 0.002), 0., 0.],
        4 => [0., 0., -translation, 0., s / ei, 0.],
        5 => [0., translation, 0., 0., 0., s / ei],
        _ => unreachable!(),
    }
}

fn close(value: f64, expected: f64, tolerance: f64) {
    assert!(
        (value - expected).abs() <= tolerance,
        "{value} vs {expected}"
    );
}

fn compare(name: &str, expected: f64, actual: f64, tolerance: f64) {
    let tol = piping_vv::Tol::Abs(tolerance);
    let pass = tol.accepts(expected, actual);
    piping_vv::record(env!("CARGO_CRATE_NAME"), name, expected, actual, tol, pass);
    assert!(pass, "{name}: expected {expected}, got {actual}");
}

/// Unit force and moment columns checked against cantilever flexibility in global axes.
/// Absolute bounds cover floating-point error on this small, well-conditioned example.
#[test]
fn three_port_stiffness_inverts_all_cantilever_influence_columns() {
    let input = rack(&[[0.; 6]; 3], 0.);
    let reduced = guyan_reduce_3d(&input).unwrap();
    assert_eq!((reduced.n_boundary, reduced.n_interior), (18, 6));
    assert_eq!(reduced.k_condensed.len(), 18 * 18);
    let mut max_motion_error = 0_f64;
    let mut max_action_error = 0_f64;
    let numbering = DofNumbering::build_3d(&input.solver);
    let index = |node, axis| {
        let dof = numbering.global_dof(node, axis).unwrap();
        reduced
            .boundary_dofs
            .iter()
            .position(|&d| d == dof)
            .unwrap()
    };
    for (port, source) in PORTS.into_iter().enumerate() {
        for component in 0..6 {
            let mut units = [[0.; 6]; 3];
            units[port][component] = 1.;
            let full = solve_3d(&rack(&units, 0.).solver).unwrap();
            let mut column = [0.; 18];
            for target in PORTS {
                let d = full
                    .displacements
                    .iter()
                    .find(|d| d.node_id == target)
                    .unwrap();
                let exact = influence(X[target - 1], X[source - 1], component);
                for (axis, value) in [d.ux, d.uy, d.uz, d.rx, d.ry, d.rz].into_iter().enumerate() {
                    max_motion_error = max_motion_error.max((value - exact[axis]).abs());
                    assert!(value.is_finite());
                    column[index(target, axis)] = exact[axis];
                }
            }
            for (row, k) in reduced.k_condensed.chunks_exact(18).enumerate() {
                let action: f64 = k.iter().zip(column).map(|(a, b)| a * b).sum();
                assert!(action.is_finite());
                let unit = if row == index(source, component) {
                    1.
                } else {
                    0.
                };
                max_action_error = max_action_error.max((action - unit).abs());
            }
        }
    }
    compare(
        "Full frame, max absolute error in unit responses (m, rad)",
        0.,
        max_motion_error,
        1e-13,
    );
    compare(
        "Condensed stiffness times analytical flexibility, max identity residual (kN, kN m)",
        0.,
        max_action_error,
        1e-9,
    );
}

/// Apply the operating reactions directly, then repeat with a vertical load on the eliminated
/// node. Compare vertical motion and root equilibrium against superposition and statics.
#[test]
fn operating_reactions_drive_the_rack_including_cross_terms_and_interior_loads() {
    let loads = operating_loads();
    for interior in [0., -2.] {
        let input = rack(&loads, interior);
        let reduced = guyan_reduce_3d(&input).unwrap();
        let full = solve_3d(&input.solver).unwrap();
        let mut force = interior;
        let mut moment = -X[1] * interior;
        for (node, load) in PORTS.into_iter().zip(loads) {
            force += load[2];
            moment += load[4] - X[node - 1] * load[2];
        }
        let root = reduced.reactions.iter().find(|r| r.node_id == 1).unwrap();
        compare(
            &format!("Interior {interior} kN, root Fz [kN]"),
            -force,
            root.fz,
            1e-9,
        );
        compare(
            &format!("Interior {interior} kN, root My [kN m]"),
            -moment,
            root.my,
            1e-9,
        );
        for node in PORTS {
            let x = X[node - 1];
            let mut expected = influence(x, X[1], 2)[2] * interior;
            for (source, load) in PORTS.into_iter().zip(loads) {
                let a = X[source - 1];
                expected += influence(x, a, 2)[2] * load[2] + influence(x, a, 4)[2] * load[4];
            }
            for (method, solution) in [
                ("reduced", &reduced.displacements),
                ("full", &full.displacements),
            ] {
                let d = solution.iter().find(|d| d.node_id == node).unwrap();
                compare(
                    &format!("{method} frame, interior {interior} kN, x = {x} m, Uz [mm]"),
                    1000. * expected,
                    1000. * d.uz,
                    1e-9,
                );
            }
            if interior == 0. {
                let own = loads[node - 3];
                let local = influence(x, x, 2)[2] * own[2] + influence(x, x, 4)[2] * own[4];
                println!(
                    "x={x} m, coupled {:.6} mm, local {:.6} mm",
                    1000. * expected,
                    1000. * local
                );
                if node == 5 {
                    close(expected * 1000., -1.153833, 1e-6);
                    close(local * 1000., -0.462488, 1e-6);
                }
            }
        }
    }
}
