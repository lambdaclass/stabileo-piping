//! Our own models solved with CalculiX CrunchiX 2.24, meshed with 3D solid elements: a line in
//! space (displacements, support loads, lift-off, natural frequencies), 90° elbows
//! (flexibility factor, with and without pressure) and unreinforced branch connections
//! (flexibility factors). `data/calculix/generate.py` writes
//! `data/calculix/reference.json` and documents the models.
//!
//! Modelling differences: the solid elements carry the shear deformation that the engine's
//! Euler–Bernoulli beams omit, and the corners of the line have the size of the pipe. Two mesh
//! densities of the original reference.json differ by less than 0.3 % (0.9 % for the branches).

use std::collections::BTreeMap;
use std::f64::consts::PI;

use piping_ir::{
    lookup_pipe, EdgeKind, Fluid, HydraulicNodeKind, MaterialGrade, MaterialSpec, OperatingCondition, PipingEdge,
    PipingNetwork, PipingNode, SupportKind,
};
use piping_stress::dynamics::{solve_modal_piping, ModalOptions};
use piping_stress::tees::{BranchSpec, BranchType};
use piping_stress::{solve_stress, BendPoint, NodalDisplacement, StressOptions, StressResult};
use serde_json::Value;

const T_INSTALL: f64 = 21.0;
const T_HOT: f64 = 150.0;

fn reference() -> Value {
    serde_json::from_str(include_str!("data/calculix/reference.json")).expect("reference.json")
}

fn vec3(v: &Value) -> [f64; 3] {
    std::array::from_fn(|i| v[i].as_f64().expect("number"))
}

fn check(quantity: &str, reference: f64, computed: f64, tol: piping_vv::Tol) {
    let pass = tol.accepts(reference, computed);
    println!("{quantity}: CalculiX {reference:.5}, engine {computed:.5}");
    piping_vv::record(env!("CARGO_CRATE_NAME"), quantity, reference, computed, tol, pass);
    assert!(pass, "{quantity}: CalculiX {reference}, engine {computed}, tolerance {tol:?}");
}

/// Elastic constants that do not change with temperature, as in the CalculiX decks.
fn steel() -> MaterialSpec {
    MaterialSpec {
        name: "steel".into(),
        grade: MaterialGrade::Custom,
        e_ambient_mpa: 200_000.0,
        nu: 0.3,
        density_kg_m3: 7850.0,
        alpha_per_c: 1.2e-5,
        ..MaterialSpec::a106_gr_b()
    }
}

fn network(points: &[[f64; 3]], dn: u32, schedule: &str) -> PipingNetwork {
    let last = points.len();
    PipingNetwork {
        version: 1,
        name: "calculix".into(),
        install_temperature_c: T_INSTALL,
        fluid: Fluid { density_kg_m3: 998.2, ..Fluid::water_20c() },
        materials: BTreeMap::from([("steel".to_string(), steel())]),
        conditions: vec![OperatingCondition {
            id: "HOT".into(),
            name: "Hot".into(),
            temperature_c: T_HOT,
            pressure_pa: 0.0,
            cycles: 7000,
        }],
        nodes: (1..=last)
            .map(|id| PipingNode {
                id,
                name: None,
                position: points[id - 1],
                hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                support: if id == 1 || id == last { SupportKind::Anchor } else { SupportKind::Free },
                imposed_displacement_m: None,
                external_load_kn: None,
            })
            .collect(),
        edges: (1..last)
            .map(|id| PipingEdge {
                hydraulic_data: Default::default(),
                id,
                name: None,
                from: id,
                to: id + 1,
                material: "steel".into(),
                kind: EdgeKind::Pipe {
                    dn,
                    schedule: schedule.into(),
                    roughness_m: 4.5e-5,
                    minor_loss_k: 0.0,
                    bend_radius_m: None,
                    insulation_thickness_m: 0.0,
                    insulation_density_kg_m3: 0.0,
                },
            })
            .collect(),
        stress_data: Default::default(),
        obstacles: vec![],
    }
}

const POINTS: [[f64; 3]; 8] = [
    [0.0, 0.0, 0.0],
    [4.0, 0.0, 0.0],
    [8.0, 0.0, 0.0],
    [8.0, 3.0, 0.0],
    [8.0, 6.0, 0.0],
    [8.0, 6.0, 5.0],
    [11.0, 6.0, 5.0],
    [15.0, 6.0, 5.0],
];
/// Nodes with an intermediate support.
const SUPPORTED: [usize; 3] = [2, 4, 7];

fn frame(support: SupportKind) -> PipingNetwork {
    let mut net = network(&POINTS, 100, "40");
    for id in SUPPORTED {
        net.nodes[id - 1].support = support.clone();
    }
    net.nodes[7].imposed_displacement_m = Some([0.010, -0.005, 0.050]);
    net
}

/// Displacements and support loads within `tol` times the largest one of the case: the small
/// components come out of the difference of large ones.
fn compare_frame(kind: &str, support: SupportKind, tol: f64) -> StressResult {
    let reference = &reference()["frame"][kind];
    let res = solve_stress(&frame(support), &StressOptions::default()).expect("solves");
    assert!(res.converged, "{:?}", res.warnings);
    for case in ["sustained", "operating"] {
        let rows = reference[case].as_array().unwrap();
        check_frame_rows(kind, case, rows, &res, tol);
    }
    res
}

fn check_frame_rows(kind: &str, case: &str, rows: &[Value], res: &StressResult, tol: f64) {
    assert_eq!(rows.len(), POINTS.len());
    let largest = |key: &str| {
        rows.iter().filter(|r| !r[key].is_null()).flat_map(|r| vec3(&r[key])).fold(0.0, |m: f64, x| m.max(x.abs()))
    };
    let (disp_tol, force_tol) = (tol * largest("displacement") * 1e3, tol * largest("supportForce") / 1e3);
    for (i, row) in rows.iter().enumerate() {
        let id = i + 1;
        assert_eq!(vec3(&row["position"]), POINTS[i]);
        let d = res.displacements.iter().find(|d| d.node_id == id).unwrap();
        let got: NodalDisplacement = match case {
            "sustained" => d.sus,
            "held" => d.sus_held.unwrap_or(d.sus),
            "operating" => d.ope,
            _ => panic!("unknown frame case {case}"),
        };
        let expected = vec3(&row["displacement"]);
        for (k, axis) in ["dx", "dy", "dz"].iter().enumerate() {
            check(
                &format!("{kind}, {case}, node {id} {axis} [mm]"),
                expected[k] * 1e3,
                got.translation_m[k] * 1e3,
                piping_vv::Tol::Abs(disp_tol),
            );
        }
        if row["supportForce"].is_null() {
            continue;
        }
        let r = res.reactions.iter().find(|r| r.node_id == id).unwrap();
        let got = match case {
            "sustained" => r.sus_force_kn,
            "held" => r.sus_held_force_kn.unwrap_or(r.sus_force_kn),
            "operating" => r.ope_force_kn,
            _ => panic!("unknown frame case {case}"),
        };
        let expected = vec3(&row["supportForce"]);
        for (k, axis) in ["Fx", "Fy", "Fz"].iter().enumerate() {
            check(
                &format!("{kind}, {case}, node {id} {axis} [kN]"),
                expected[k] / 1e3,
                got[k],
                piping_vv::Tol::Abs(force_tol),
            );
        }
    }
}

#[test]
fn line_on_spring_hangers() {
    compare_frame("springs", SupportKind::Spring { rate_kn_m: 50.0, cold_load_kn: Some(1.5) }, 0.005);
}

/// The hot anchor lifts the line off its last rest.
#[test]
fn line_on_one_way_rests() {
    let res = compare_frame("rests", SupportKind::Rest { friction: 0.0 }, 0.005);
    let last = SUPPORTED[2];
    let reaction = res.reactions.iter().find(|r| r.node_id == last).unwrap();
    let moved = res.displacements.iter().find(|d| d.node_id == last).unwrap();
    assert!(reaction.sus_force_kn[2] > 2.0 && reaction.ope_force_kn[2].abs() < 1e-9, "{reaction:?}");
    assert!(moved.ope.translation_m[2] > 1e-3, "{moved:?}");
}

/// Drawn with one pipe per span, up to 5 m long: the modal analysis divides them.
#[test]
fn natural_frequencies() {
    let expected = &reference()["frame"]["modes"]["frequencyHz"];
    let res = solve_modal_piping(&network(&POINTS, 100, "40"), &ModalOptions::default()).expect("modes");
    for (i, f) in expected.as_array().unwrap().iter().enumerate() {
        check(
            &format!("frequency of mode {} [Hz]", i + 1),
            f.as_f64().unwrap(),
            res.modes[i].frequency_hz,
            piping_vv::Tol::Rel(0.005),
        );
    }
}

/// Flexibility factors (in plane, out of plane) of a 90° elbow, read from the end rotations of
/// an anchored elbow with tangents, the same way as `generate.py` reads them.
fn elbow_flexibility(case: &Value, note3: bool) -> (f64, f64) {
    let num = |k: &str| case[k].as_f64().unwrap();
    let (od, wall, radius) = (num("odM"), num("wallM"), num("bendRadiusM"));
    let (dn, schedule) = (num("dn") as u32, case["schedule"].as_str().unwrap());
    let dims = lookup_pipe(dn, schedule).expect("catalog pipe");
    assert!((dims.od_m - od).abs() < 1e-9 && (dims.wall_m - wall).abs() < 1e-9, "{} x {}", dims.od_m, dims.wall_m);

    let tangent = 6.0 * od;
    let corner = tangent + radius;
    let mut net = network(&[[0.0; 3], [corner, 0.0, 0.0], [corner, 0.0, corner]], dn, schedule);
    net.conditions[0].temperature_c = T_INSTALL;
    net.conditions[0].pressure_pa = num("pressurePa");
    net.nodes[2].support = SupportKind::Free;
    let EdgeKind::Pipe { bend_radius_m, .. } = &mut net.edges[0].kind else { unreachable!() };
    *bend_radius_m = Some(radius);
    let options = StressOptions { bend_k_90deg_note3: note3, ..Default::default() };
    let moment_knm = 1.0;
    let turn = |axis: usize| {
        let rotation = |m: f64| {
            let mut net = net.clone();
            let mut load = [0.0; 6];
            load[3 + axis] = m;
            net.nodes[2].external_load_kn = Some(load);
            let res = solve_stress(&net, &options).expect("solves");
            let tip = res.displacements.iter().find(|d| d.node_id == 3 && d.bend_point.is_none()).unwrap();
            assert!(res.displacements.iter().any(|d| d.bend_point == Some(BendPoint::Mid)));
            tip.sus.rotation_rad[axis]
        };
        // The difference removes the weight.
        (rotation(moment_knm) - rotation(0.0)).abs()
    };
    let i = PI / 64.0 * (od.powi(4) - (od - 2.0 * wall).powi(4));
    let ei = 200e6 * i;
    let gj = 200e6 / 2.6 * 2.0 * i;
    let in_plane = (turn(1) / moment_knm - 2.0 * tangent / ei) * ei / (radius * PI / 2.0);
    let twist = (tangent + radius * PI / 4.0) / gj;
    let out_of_plane = (turn(0) / moment_knm - twist - tangent / ei) * ei / (radius * PI / 4.0);
    (in_plane, out_of_plane)
}

/// B31J gives two flexibility factors for a 90° elbow: 1.65/h (Table 1-1, the default) and 1.3/h
/// (Note (3)). Both are fits, so the solid model is not expected to match either: the check is
/// that it lies between them, which makes the default the more flexible bend and Note (3) the
/// stiffer one. The same holds with the pressure correction of Note (4).
#[test]
fn elbow_flexibility_lies_between_the_two_b31j_factors() {
    for case in reference()["elbows"].as_array().unwrap() {
        let (table, note3) = (elbow_flexibility(case, false), elbow_flexibility(case, true));
        let pressure_mpa = case["pressurePa"].as_f64().unwrap() / 1e6;
        for (plane, key, upper, lower) in
            [("in plane", "kInPlane", table.0, note3.0), ("out of plane", "kOutOfPlane", table.1, note3.1)]
        {
            let solid = case[key].as_f64().unwrap();
            for (factor, k, (min, max), band) in
                [("1.65/h", upper, (1.0, 1.3), "0 to +30%"), ("1.3/h", lower, (0.85, 1.01), "-15% to +1%")]
            {
                let quantity = format!("DN {} elbow, {pressure_mpa} MPa, k {plane} with {factor}", case["dn"]);
                println!("{quantity}: CalculiX {solid:.3}, engine {k:.3}");
                let pass = k >= min * solid && k <= max * solid;
                piping_vv::record_with(env!("CARGO_CRATE_NAME"), &quantity, solid, k, band, pass);
                assert!(pass, "{quantity}: CalculiX {solid}, engine {k}");
            }
        }
    }
}

/// Branch flexibility factors (out of plane, in plane, torsion) of a branch along +Z on a header
/// along X, read from the end rotations the same way as `generate.py` reads them.
fn branch_flexibility(case: &Value) -> [f64; 3] {
    let size = |dn: &str, schedule: &str| {
        let dn = case[dn].as_u64().unwrap() as u32;
        let schedule = case[schedule].as_str().unwrap();
        (dn, schedule, lookup_pipe(dn, schedule).expect("catalog pipe"))
    };
    let (header_dn, header_schedule, header) = size("dn", "schedule");
    let (branch_dn, branch_schedule, branch) = size("branchDn", "branchSchedule");
    let (half, length) = (20.0 * header.od_m, 6.0 * branch.od_m);
    let mut net = network(&[[-half, 0.0, 0.0], [0.0; 3], [half, 0.0, 0.0]], header_dn, header_schedule);
    net.conditions[0].temperature_c = T_INSTALL;
    let mut tip = net.nodes[1].clone();
    (tip.id, tip.position) = (4, [0.0, 0.0, 0.5 * header.od_m + length]);
    net.nodes.push(tip);
    let mut edge = net.edges[0].clone();
    (edge.id, edge.from, edge.to) = (3, 2, 4);
    let EdgeKind::Pipe { dn, schedule, .. } = &mut edge.kind else { unreachable!() };
    (*dn, *schedule) = (branch_dn, branch_schedule.into());
    net.edges.push(edge);
    let options = StressOptions {
        branch_specs: vec![BranchSpec { node_id: 2, branch_type: BranchType::FabricatedTee, geometry: Default::default() }],
        ..Default::default()
    };

    let inertia = |od: f64, wall: f64| PI / 64.0 * (od.powi(4) - (od - 2.0 * wall).powi(4));
    let (ei, ei_b) = (200e6 * inertia(header.od_m, header.wall_m), 200e6 * inertia(branch.od_m, branch.wall_m));
    // GJ over EI of a round pipe.
    let shear = 1.0 / 1.3;
    let beams = [
        half / (2.0 * ei * shear) + length / ei_b,
        half / (8.0 * ei) + length / ei_b,
        half / (8.0 * ei) + length / (ei_b * shear),
    ];
    std::array::from_fn(|axis| {
        let rotation = |moment_knm: f64| {
            let mut net = net.clone();
            let mut load = [0.0; 6];
            load[3 + axis] = moment_knm;
            net.nodes[3].external_load_kn = Some(load);
            let res = solve_stress(&net, &options).expect("solves");
            res.displacements.iter().find(|d| d.node_id == 4).unwrap().sus.rotation_rad[axis]
        };
        (rotation(1.0) - rotation(0.0) - beams[axis]) * ei_b / (branch.od_m - branch.wall_m)
    })
}

/// B31J-2017 Table 1-1 Sketch 2.3 against the solid branch. The factors are fits over many
/// geometries, hence the band. A factor of 1 or less is a rigid connection (Note (7)):
/// the torsion of the two small branches, where the solid factor is below 1 as well.
#[test]
fn unreinforced_branch_flexibility() {
    for case in reference()["tees"].as_array().unwrap() {
        let factors = branch_flexibility(case);
        for (k, (key, name)) in
            [("kOutOfPlane", "out of plane"), ("kInPlane", "in plane"), ("kTorsion", "torsion")].into_iter().enumerate()
        {
            let quantity = format!("DN {} branch on DN {}, k {name}", case["branchDn"], case["dn"]);
            let solid = case[key].as_f64().unwrap();
            if solid < 1.0 {
                // What is left is the twist of the rigid length from the header axis to its surface.
                println!("{quantity}: CalculiX {solid:.5}, engine {:.5} (rigid)", factors[k]);
                let pass = factors[k].abs() < 0.05;
                piping_vv::record_with(env!("CARGO_CRATE_NAME"), &quantity, solid, factors[k], "rigid, k ≤ 1", pass);
                assert!(pass, "{quantity}: {}", factors[k]);
            } else {
                check(&quantity, solid, factors[k], piping_vv::Tol::Rel(0.2));
            }
        }
    }
}

#[path = "calculix_references/mixed_contacts.rs"]
mod mixed_contacts;

#[path = "calculix_references/pulse.rs"]
mod pulse;

#[path = "calculix_references/three_axis.rs"]
mod three_axis;

// Reuse only the network builder. This reference uses wave propagation in
// a uniform axial bar and does not use CalculiX data or the V&V recorder.
#[path = "calculix_references/axial.rs"]
mod axial;
