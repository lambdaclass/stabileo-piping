//! Closed-form checks of the public piping stress solver. Run with `--nocapture`
//! to see signed values and relative errors at each mesh density.
//!
//! The piping compiler omits both effective shear areas, so the engine uses
//! Euler–Bernoulli bending (zero Timoshenko shear flexibility) in both planes.
//! The references retain axial deformation and use small-displacement theory.

use std::f64::consts::{FRAC_PI_2, FRAC_PI_4, PI};

use piping_ir::{
    lookup_pipe, units::GRAVITY, EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, NodeId,
    OperatingCondition, PipingEdge, PipingNetwork, PipingNode, SupportKind,
};
use piping_stress::{
    occasional::solve_hydrotest, solve_stress, BendPoint, NodeDisplacementResult, StressOptions,
    StressResult, SupportReactionResult,
};

const DN: u32 = 200;
const SCHEDULE: &str = "40";
const MATERIAL: &str = "a106";
const INSTALL_C: f64 = 21.0;
const HOT_C: f64 = 100.0;
const L_X: f64 = 2.5;
const L_Y: f64 = 3.5;
const ENGINE_BEND_CHORDS: usize = 8;

// The straight-element references are exact at the nodes. Allow 1e-8 relative
// for floating-point reaction recovery and cancellation in OPE minus SUS on
// the refined meshes. Chord geometry error is calculated separately.
const REL_TOL: f64 = 1e-8;

struct Section {
    od_m: f64,
    wall_m: f64,
    bore_m2: f64,
    area_m2: f64,
    i_m4: f64,
    z_m3: f64,
}

fn section() -> Section {
    let dims = lookup_pipe(DN, SCHEDULE).expect("ASME B36.10M size in the pipe catalog");
    // Annulus properties from Roark's Formulas for Stress and Strain, 7th ed.,
    // Appendix A. Recompute A, I and Z from the catalog OD and nominal wall.
    let id_m = dims.od_m - 2.0 * dims.wall_m;
    let i_m4 = PI / 64.0 * (dims.od_m.powi(4) - id_m.powi(4));
    Section {
        od_m: dims.od_m,
        wall_m: dims.wall_m,
        bore_m2: PI / 4.0 * id_m.powi(2),
        area_m2: PI / 4.0 * (dims.od_m.powi(2) - id_m.powi(2)),
        i_m4,
        z_m3: i_m4 / (dims.od_m / 2.0),
    }
}

fn weight_kn_per_m(net: &PipingNetwork, section: &Section) -> f64 {
    // Weight per length is g times mass per length, including the full bore.
    let steel = net.materials[MATERIAL].density_kg_m3 * section.area_m2;
    let contents = net.fluid.density_kg_m3 * section.bore_m2;
    (steel + contents) * GRAVITY / 1000.0
}

fn network(name: &str, points: Vec<[f64; 3]>, anchor_b: bool) -> PipingNetwork {
    let nodes = points
        .iter()
        .enumerate()
        .map(|(index, &position)| PipingNode {
            id: index + 1,
            name: None,
            position,
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support: if index == 0 || (anchor_b && index + 1 == points.len()) {
                SupportKind::Anchor
            } else {
                SupportKind::Free
            },
            imposed_displacement_m: None,
            external_load_kn: None,
        })
        .collect();
    let edges = (1..points.len())
        .map(|id| PipingEdge {
            hydraulic_data: Default::default(),
            id,
            name: None,
            from: id,
            to: id + 1,
            material: MATERIAL.into(),
            kind: EdgeKind::Pipe {
                dn: DN,
                schedule: SCHEDULE.into(),
                roughness_m: 4.5e-5,
                minor_loss_k: 0.0,
                bend_radius_m: None,
                insulation_thickness_m: 0.0,
                insulation_density_kg_m3: 0.0,
            },
        })
        .collect();
    PipingNetwork {
        version: 1,
        name: name.into(),
        install_temperature_c: INSTALL_C,
        fluid: Fluid::water_20c(),
        materials: [(MATERIAL.into(), MaterialSpec::a106_gr_b())].into(),
        conditions: vec![OperatingCondition {
            id: "benchmark".into(),
            name: "Benchmark".into(),
            temperature_c: INSTALL_C,
            pressure_pa: 0.0,
            cycles: 7000,
        }],
        nodes,
        edges,
        stress_data: Default::default(),
        obstacles: vec![],
    }
}

fn straight_points(length: f64, segments: usize) -> Vec<[f64; 3]> {
    (0..=segments)
        .map(|i| [length * i as f64 / segments as f64, 0.0, 0.0])
        .collect()
}

fn solve(net: &PipingNetwork) -> StressResult {
    let result = solve_stress(net, &StressOptions::default()).expect("linear benchmark solve");
    assert!(result.converged, "{}: {:?}", net.name, result.warnings);
    result
}

fn reaction(result: &StressResult, id: NodeId) -> &SupportReactionResult {
    result
        .reactions
        .iter()
        .find(|reaction| reaction.node_id == id)
        .expect("anchor reaction")
}

fn displacement(result: &StressResult, id: NodeId) -> &NodeDisplacementResult {
    result
        .displacements
        .iter()
        .find(|d| d.node_id == id && d.bend_point.is_none())
        .expect("network node displacement")
}

/// Absolute check for displacements whose exact value is zero, relative to a scale.
fn check_zero(label: &str, actual: f64, scale: f64) {
    println!("{label}: analytical 0, solver {actual:.3e}");
    piping_vv::record(
        env!("CARGO_CRATE_NAME"),
        label,
        0.0,
        actual,
        piping_vv::Tol::Abs(REL_TOL * scale),
        actual.abs() <= REL_TOL * scale,
    );
    assert!(actual.abs() <= REL_TOL * scale, "{label}: {actual:.3e} vs 0 (scale {scale:.3e})");
}

fn relative_error(actual: f64, expected: f64) -> f64 {
    ((actual - expected) / expected).abs()
}

fn report(label: &str, actual: f64, expected: f64) -> f64 {
    let error = relative_error(actual, expected);
    println!("{label}: analytical {expected:.9}, solver {actual:.9}, relative error {error:.3e}");
    error
}

fn check(label: &str, actual: f64, expected: f64) {
    let error = report(label, actual, expected);
    piping_vv::record(
        env!("CARGO_CRATE_NAME"),
        label,
        expected,
        actual,
        piping_vv::Tol::Rel(REL_TOL),
        error <= REL_TOL,
    );
    assert!(
        error <= REL_TOL,
        "{label}: {actual:.12} vs {expected:.12} (relative error {error:.3e})"
    );
}

#[test]
fn fixed_straight_pipe_uniform_heating() {
    let section = section();
    let length = 5.0;
    // Peng & Peng, Pipe Stress Engineering, eq. (3.1). Compatibility of the fixed
    // ends gives 0 = N/(EA) + alpha*delta_T, so N = -EA*alpha*delta_T and
    // sigma = N/A. B31.3 §§319.3.2 and 319.5.1 use ambient Ea for the expansion
    // stress range and the E_hot/Ea scaling for the thermal anchor reactions.
    for segments in [1, 4, 8] {
        let mut net = network("fixed straight", straight_points(length, segments), true);
        net.conditions[0].temperature_c = HOT_C;
        let material = &net.materials[MATERIAL];
        let strain = material.equivalent_alpha(INSTALL_C, HOT_C) * (HOT_C - INSTALL_C);
        let force_kn = material.modulus_mpa(HOT_C) * 1000.0 * section.area_m2 * strain;
        let stress_mpa = material.e_ambient() * strain;
        let result = solve(&net);
        let a = reaction(&result, 1);
        let b = reaction(&result, segments + 1);
        println!("fixed straight, {segments} elements");
        check("A Fx [kN]", a.ope_force_kn[0] - a.sus_force_kn[0], force_kn);
        check(
            "B Fx [kN]",
            b.ope_force_kn[0] - b.sus_force_kn[0],
            -force_kn,
        );
        for edge in &result.edges {
            check("axial stress range [MPa]", edge.se_mpa, stress_mpa);
        }
        // Uniform heating between rigid anchors leaves every node in place.
        for d in &result.displacements {
            check_zero("node expansion dx [m]", d.exp.translation_m[0], strain * length);
        }
    }
}

#[test]
fn free_pipe_thermal_growth_equals_alpha_delta_t_length() {
    let length = 6.0;
    // A pipe anchored at one end and free elsewhere grows freely: each node moves
    // u(x) = alpha*delta_T*x along the axis (Peng & Peng §3.2), with no rotation. The
    // weight sag is in both SUS and OPE (same modulus Ea), so it cancels in EXP = OPE - SUS.
    for segments in [1, 4, 8] {
        let mut net = network("free growth", straight_points(length, segments), false);
        net.conditions[0].temperature_c = HOT_C;
        let strain = net.materials[MATERIAL].equivalent_alpha(INSTALL_C, HOT_C) * (HOT_C - INSTALL_C);
        let result = solve(&net);
        println!("free growth, {segments} elements");
        for (i, node) in net.nodes.iter().enumerate() {
            let x = length * i as f64 / segments as f64;
            let d = displacement(&result, node.id);
            assert_eq!(d.position_m, node.position);
            if i == 0 {
                check_zero("anchor dx [m]", d.exp.translation_m[0], strain * length);
                continue;
            }
            check("node expansion dx [m]", d.exp.translation_m[0], strain * x);
            check(
                "node OPE dx [m]",
                d.ope.translation_m[0] - d.sus.translation_m[0],
                strain * x,
            );
            for k in [1, 2] {
                check_zero("node expansion transverse [m]", d.exp.translation_m[k], strain * length);
            }
            for k in 0..3 {
                check_zero("node expansion rotation [rad]", d.exp.rotation_rad[k], strain);
            }
            assert!(d.sus_held.is_none() && d.exp_held.is_none());
        }
    }
}

#[test]
fn displacements_are_reported_in_plant_coordinates_far_from_the_origin() {
    // The frame model is built about the plan centre for plant coordinates (UTM-like
    // values); displacements are translation invariant and positions come back in the
    // input frame.
    let length = 6.0;
    let near = {
        let mut net = network("near", straight_points(length, 4), false);
        net.conditions[0].temperature_c = HOT_C;
        net
    };
    let mut far = near.clone();
    for node in &mut far.nodes {
        node.position[0] += 512_345.0;
        node.position[1] += 6_123_456.0;
    }
    let (a, b) = (solve(&near), solve(&far));
    assert_eq!(a.displacements.len(), b.displacements.len());
    for (da, (db, node)) in a.displacements.iter().zip(b.displacements.iter().zip(&far.nodes)) {
        assert_eq!(db.position_m, node.position);
        for k in 0..3 {
            assert!((da.exp.translation_m[k] - db.exp.translation_m[k]).abs() < 1e-9);
            assert!((da.sus.translation_m[k] - db.sus.translation_m[k]).abs() < 1e-9);
            assert!((da.ope.rotation_rad[k] - db.ope.rotation_rad[k]).abs() < 1e-9);
        }
    }
}

#[test]
fn cantilever_weight_and_tip_load() {
    let section = section();
    let length: f64 = 4.0;
    // Roark, 7th ed., Table 8.1 (cantilever under uniform and tip loads).
    // Superpose delta = wL^4/(8EI) + PL^3/(3EI), Rz = wL + P, and
    // My = -(wL^2/2 + PL) for downward loads and a beam along +X. The root
    // extreme-fiber bending stress magnitude is |My|/Z.
    // The maximum nodal translation occurs at the free tip. A consistent
    // uniform load vector gives the exact nodal deflection even for one element.
    for segments in [1, 4, 8] {
        let mut net = network("cantilever", straight_points(length, segments), false);
        let weight = weight_kn_per_m(&net, &section);
        let ei = net.materials[MATERIAL].e_ambient() * 1000.0 * section.i_m4;
        for tip_kn in [0.0, 1.0] {
            net.nodes.last_mut().unwrap().external_load_kn =
                Some([0.0, 0.0, -tip_kn, 0.0, 0.0, 0.0]);
            let result = solve(&net);
            let root = reaction(&result, 1);
            let tip_m = weight * length.powi(4) / (8.0 * ei) + tip_kn * length.powi(3) / (3.0 * ei);
            let root_moment = weight * length.powi(2) / 2.0 + tip_kn * length;
            println!("cantilever, {segments} elements, {tip_kn} kN tip load");
            check(
                "tip deflection [mm]",
                result.max_displacement_m * 1000.0,
                tip_m * 1000.0,
            );
            // Roark Table 8.1: y(x) = w x²(6L² - 4Lx + x²)/(24EI) + P x²(3L - x)/(6EI),
            // slope θ(L) = wL³/(6EI) + PL²/(2EI). A beam along +X sagging in -Z turns
            // positively about +Y.
            for (i, node) in net.nodes.iter().enumerate().skip(1) {
                let x = length * i as f64 / segments as f64;
                let y = weight * x * x * (6.0 * length * length - 4.0 * length * x + x * x)
                    / (24.0 * ei)
                    + tip_kn * x * x * (3.0 * length - x) / (6.0 * ei);
                let d = displacement(&result, node.id);
                check("node SUS dz [mm]", d.sus.translation_m[2] * 1000.0, -y * 1000.0);
                check_zero("node EXP dz [m]", d.exp.translation_m[2], tip_m);
            }
            let theta = weight * length.powi(3) / (6.0 * ei) + tip_kn * length.powi(2) / (2.0 * ei);
            let tip = displacement(&result, net.nodes.last().unwrap().id);
            check("tip SUS ry [rad]", tip.sus.rotation_rad[1], theta);
            check("tip deflection from max [mm]", -tip.sus.translation_m[2] * 1000.0, tip_m * 1000.0);
            check(
                "root Fz [kN]",
                root.sus_force_kn[2],
                weight * length + tip_kn,
            );
            check("root My [kN m]", root.sus_moment_knm[1], -root_moment);
            check(
                "root bending stress [MPa]",
                result.edges[0].sl_mpa,
                root_moment / section.z_m3 / 1000.0,
            );
        }
    }
}

// Store exact path integrals for the Castigliano flexibility calculation, with
// E factored out because it is common to the whole pipe.
#[derive(Default)]
struct PathIntegrals {
    bend_length: f64,
    first: [f64; 2],
    second: [[f64; 2]; 2],
    axial: [[f64; 2]; 2],
}

impl PathIntegrals {
    fn add(
        &mut self,
        length: f64,
        k: f64,
        first: [f64; 2],
        second: [[f64; 2]; 2],
        axial: [[f64; 2]; 2],
    ) {
        self.bend_length += k * length;
        for i in 0..2 {
            self.first[i] += k * first[i];
            for j in 0..2 {
                self.second[i][j] += k * second[i][j];
                self.axial[i][j] += axial[i][j];
            }
        }
    }

    // A straight leg or chord has a constant tangent and linearly varying
    // moment arms. Their exact second product integral is L*(mid_i*mid_j +
    // delta_i*delta_j/12), from integrating about the midpoint.
    fn straight(&mut self, start: [f64; 2], end: [f64; 2], k: f64) {
        let mid: [f64; 2] = std::array::from_fn(|i| (start[i] + end[i]) / 2.0);
        let delta = [end[0] - start[0], end[1] - start[1]];
        let length = delta[0].hypot(delta[1]);
        let tangent = [-delta[1] / length, delta[0] / length];
        self.add(
            length,
            k,
            mid.map(|value| length * value),
            std::array::from_fn(|i| {
                std::array::from_fn(|j| length * (mid[i] * mid[j] + delta[i] * delta[j] / 12.0))
            }),
            std::array::from_fn(|i| std::array::from_fn(|j| length * tangent[i] * tangent[j])),
        );
    }
}

// Peng & Peng, Pipe Stress Engineering, §§3.2, 3.4 and 3.8, and the force
// derivative form of Castigliano's theorem (UC Irvine, Structural Analysis
// Lecture 13). Subtract sustained reactions to isolate the thermal load. Cut anchor B
// of the planar frame A=(0,0), corner=(a,0), B=(a,b), and apply redundants
// F=(Fx,Fy) and MB there. The free thermal travel of B is e*(a,b), with
// e=alpha*delta_T and zero rotation for either centerline path.
//
// With w=(y,a-x) and Q=MB-b*Fx, section equilibrium gives M=Q+w·F and
// N=t·F, with t the unit tangent. Set the derivatives of the complementary
// strain energy integral (k*M^2/I + N^2/A)/(2E) equal to the mechanical
// displacements needed to cancel the free thermal travel. Zero end rotation
// gives Q=-mean(w)·F, with mean weighted by k*ds. Then H*F=-E*e*(a,b),
// where H_ij = integral[k*(w_i-mean_i)*(w_j-mean_j)/I + t_i*t_j/A] ds.
// For the sharp L, w=(0,a-x) and w=(y,0) on the two legs, so the uncentered
// bending integrals are (b²/2,a²/2) and diag(b³/3,a³/3), and the axial
// integral is diag(a,b). The rounded case integrates the same expressions
// over the trimmed legs and the arc. Solve the 2x2 system by Cramer's rule.
// By equilibrium FA=-F, MA=-(Q+a*Fy), MB=Q+b*Fx and the sharp corner moment is Q.
fn l_reference(
    material: &MaterialSpec,
    section: &Section,
    radius: f64,
    k: f64,
    arc_chords: Option<usize>,
) -> [f64; 5] {
    let mut path = PathIntegrals::default();
    path.straight([0.0, L_X], [0.0, radius], 1.0);
    path.straight([radius, 0.0], [L_Y, 0.0], 1.0);
    let arc_arms = |angle: f64| [radius * (1.0 - angle.cos()), radius * (1.0 - angle.sin())];
    if let Some(chords) = arc_chords {
        let step = FRAC_PI_2 / chords as f64;
        for i in 0..chords {
            path.straight(
                arc_arms(i as f64 * step),
                arc_arms((i + 1) as f64 * step),
                k,
            );
        }
    } else if radius > 0.0 {
        // Exact quarter circle with w=R*(1-cos(phi),1-sin(phi)),
        // t=(cos(phi),sin(phi)), and ds=R*dphi for phi from 0 to pi/2.
        // B31J k multiplies the bending integral only. This centerline
        // model omits the additional curved-section axial/bending coupling
        // term described by Perry in Pipe Elbow Stiffness Coefficients, §2.2.
        let first = radius.powi(2) * (FRAC_PI_2 - 1.0);
        let diagonal = radius.powi(3) * (3.0 * FRAC_PI_4 - 2.0);
        let cross = radius.powi(3) * (FRAC_PI_2 - 1.5);
        path.add(
            radius * FRAC_PI_2,
            k,
            [first; 2],
            [[diagonal, cross], [cross, diagonal]],
            [
                [radius * FRAC_PI_4, radius / 2.0],
                [radius / 2.0, radius * FRAC_PI_4],
            ],
        );
    }

    let mean = path.first.map(|first| first / path.bend_length);
    let h = |i: usize, j: usize| {
        (path.second[i][j] - path.first[i] * mean[j]) / section.i_m4
            + path.axial[i][j] / section.area_m2
    };
    let determinant = h(0, 0) * h(1, 1) - h(0, 1).powi(2);
    // Use E_hot to get the B31.3 §319.5.1 operating thermal reaction range.
    let strain = material.thermal_strain(INSTALL_C, HOT_C);
    let scale = -material.modulus_mpa(HOT_C) * 1000.0 * strain / determinant;
    let fx = scale * (h(1, 1) * L_X - h(0, 1) * L_Y);
    let fy = scale * (h(0, 0) * L_Y - h(0, 1) * L_X);
    let q = -mean[0] * fx - mean[1] * fy;
    let [y, x_arm] = arc_arms(FRAC_PI_4);
    [
        fx,
        fy,
        -(q + L_X * fy),
        q + L_Y * fx,
        q + y * fx + x_arm * fy,
    ]
}

fn l_network(segments: usize, radius: Option<f64>) -> PipingNetwork {
    let mut points = straight_points(L_X, segments);
    points.extend((1..=segments).map(|i| [L_X, L_Y * i as f64 / segments as f64, 0.0]));
    let mut net = network("thermal L", points, true);
    net.conditions[0].temperature_c = HOT_C;
    let EdgeKind::Pipe { bend_radius_m, .. } = &mut net.edges[segments - 1].kind else {
        unreachable!("incoming leg is a pipe");
    };
    *bend_radius_m = radius;
    net
}

#[test]
fn network_pressure_check_uses_material_temperature_and_respects_an_override() {
    let mut net = network("high-temperature Y", straight_points(3.0, 1), true);
    let t = section().wall_m * 0.875;
    let s = net.materials[MATERIAL].allowable_mpa(550.0);
    net.conditions[0].temperature_c = 550.0;
    net.conditions[0].pressure_pa = 2.0 * t * s * 1e6 / (section().od_m - 2.0 * t * 0.55);
    assert!(solve(&net).edges[0].pressure_thickness_ok);
    let opts = StressOptions { y_coeff: 0.4, ..Default::default() };
    assert!(!solve_stress(&net, &opts).unwrap().edges[0].pressure_thickness_ok);
}

#[test]
fn network_pressure_check_uses_the_bend_intrados() {
    let radius = lookup_pipe(DN, SCHEDULE).unwrap().long_radius_m();
    let mut straight = l_network(1, None);
    let mut bend = l_network(1, Some(radius));
    let t = section().wall_m * 0.875;
    let s = straight.materials[MATERIAL].allowable_mpa(HOT_C);
    let pressure_pa = 0.9 * 2.0 * t * s * 1e6 / (section().od_m - 0.8 * t);
    straight.conditions[0].pressure_pa = pressure_pa;
    bend.conditions[0].pressure_pa = pressure_pa;
    assert!(solve(&straight).edges[0].pressure_thickness_ok);
    let result = solve(&bend);
    assert!(!result.edges[0].pressure_thickness_ok);
    assert!(result.edges[1].pressure_thickness_ok);
}

#[test]
fn network_pressure_check_takes_external_pressure_to_ug28_and_rejects_thick_wall_pressure() {
    let mut net = network("pressure domain", straight_points(3.0, 1), true);
    net.conditions[0].pressure_pa = -50_000.0;
    let edge = &solve(&net).edges[0];
    let external = edge.external_pressure.expect("B31.3 §304.1.3 check under vacuum");
    assert!(edge.pressure_design.is_none());
    assert_eq!(edge.pressure_thickness_ok, external.pass);

    net.edges[0].kind = EdgeKind::Pipe {
        dn: 15,
        schedule: "XXS".into(),
        roughness_m: 4.5e-5,
        minor_loss_k: 0.0,
        bend_radius_m: None,
        insulation_thickness_m: 0.0,
        insulation_density_kg_m3: 0.0,
    };
    net.conditions[0].pressure_pa = 60_000_000.0;
    assert!(!solve(&net).edges[0].pressure_thickness_ok);
}

#[test]
fn bend_displacement_stress_uses_out_of_plane_sif_on_the_nominal_wall() {
    let radius = 0.18;
    let incoming_length = 0.24;
    let mut net = l_network(1, Some(radius));
    net.nodes[1].position[0] = incoming_length;
    net.nodes[2].position[0] = incoming_length;
    net.conditions[0].temperature_c = INSTALL_C;
    net.nodes[2].imposed_displacement_m = Some([0.0, 0.0, 0.01]);
    let opts = StressOptions { corrosion_allowance_m: 0.001, ..Default::default() };
    let result = solve_stress(&net, &opts).unwrap();
    let bend = &result.edges[0];
    assert!(bend.sif_in_plane > bend.sif_out_plane);
    let a = reaction(&result, 1);
    let fz = a.ope_force_kn[2] - a.sus_force_kn[2];
    let mx = a.ope_moment_knm[0] - a.sus_moment_knm[0];
    let my = a.ope_moment_knm[1] - a.sus_moment_knm[1];
    let sec = section();
    let cut_moments = |x, y| [mx - y * fz, my + x * fz];
    let straight = my.abs().max(cut_moments(incoming_length - radius, 0.0)[1].abs()).hypot(mx);
    let mut expected: f64 = 0.0;
    let step = FRAC_PI_2 / ENGINE_BEND_CHORDS as f64;
    for i in 0..ENGINE_BEND_CHORDS {
        let mid = (i as f64 + 0.5) * step;
        for angle in [i as f64 * step, (i + 1) as f64 * step] {
            let [mx, my] = cut_moments(incoming_length - radius * (1.0 - angle.sin()), radius * (1.0 - angle.cos()));
            let mo = -mid.sin() * mx + mid.cos() * my;
            let mt = mid.cos() * mx + mid.sin() * my;
            expected = expected.max((bend.sif_out_plane * mo).hypot(mt));
        }
    }
    assert!(expected > straight, "the bend governs: {expected} vs {straight}");
    check("bend S_E per B31.3 eqs. (17) and (18)", bend.se_mpa, expected / (sec.z_m3 * 1000.0));
    assert!(result.certificate.max_ratio_upper_bound.unwrap() >= result.max_ratio);

    // Rotate the entire pipe and the imposed displacement about X. The fitting's
    // in-plane bending axis is now oblique to the solver's default local axes.
    let (sin, cos) = 0.5_f64.sin_cos();
    let rotate = |[x, y, z]: [f64; 3]| [x, cos * y - sin * z, sin * y + cos * z];
    for node in &mut net.nodes {
        node.position = rotate(node.position);
        node.imposed_displacement_m = node.imposed_displacement_m.map(rotate);
    }
    let tilted = solve_stress(&net, &opts).unwrap();
    check("tilted bend S_E [MPa]", tilted.edges[0].se_mpa, bend.se_mpa);
}

#[test]
fn tee_branch_displacement_stress_uses_directional_bending_and_axial_sifs() {
    use piping_stress::tees::{branch_factors, BranchGeometry, BranchType, PipeDims};

    let mut net = network("tee with branch displacement", vec![
        [-2.5, 0.0, 0.0], [0.0, 0.0, 0.0], [2.5, 0.0, 0.0], [0.0, 3.0, 0.0],
    ], true);
    net.nodes[2].support = SupportKind::Anchor;
    net.edges[2].from = 2;
    net.nodes[3].imposed_displacement_m = Some([0.002, 0.003, 0.004]);
    let result = solve(&net);
    let branch = &result.edges[2];
    assert!(branch.sif_out_plane > branch.sif_in_plane);

    let a = reaction(&result, 4);
    let [fx, fy, fz] = std::array::from_fn(|i| a.ope_force_kn[i] - a.sus_force_kn[i]);
    let [mx, my, mz] = std::array::from_fn(|i| a.ope_moment_knm[i] - a.sus_moment_knm[i]);
    let sec = section();
    let dims = PipeDims { od: sec.od_m, wall: sec.wall_m };
    let i_t = branch_factors(BranchType::FabricatedTee, dims, dims, BranchGeometry::default(), 0)
        .unwrap().branch.i_t;
    let sa = branch.sif_out_plane * fy.abs() / sec.area_m2;
    let sb = (branch.sif_in_plane * (mz - 3.0 * fx))
        .hypot(branch.sif_out_plane * (mx + 3.0 * fz)) / sec.z_m3;
    let expected = (sa + sb).hypot(i_t * my / sec.z_m3) / 1000.0;
    check("tee branch S_E per B31.3 eqs. (17) and (18)", branch.se_mpa, expected);
}

const L_QUANTITIES: [&str; 5] = [
    "B Fx [kN]",
    "B Fy [kN]",
    "A Mz [kN m]",
    "B Mz [kN m]",
    "section Mz from equilibrium [kN m]",
];

fn l_solver_values(result: &StressResult, b_id: NodeId, radius: f64) -> [f64; 5] {
    let a = reaction(result, 1);
    let b = reaction(result, b_id);
    let fx = b.ope_force_kn[0] - b.sus_force_kn[0];
    let fy = b.ope_force_kn[1] - b.sus_force_kn[1];
    let ma = a.ope_moment_knm[2] - a.sus_moment_knm[2];
    let mb = b.ope_moment_knm[2] - b.sus_moment_knm[2];
    let arm = radius * (1.0 - FRAC_PI_4.cos());
    [fx, fy, ma, mb, mb - (L_Y - arm) * fx + arm * fy]
}

fn check_l_anchors(a: &SupportReactionResult, expected: [f64; 5]) {
    check(
        "A Fx [kN]",
        a.ope_force_kn[0] - a.sus_force_kn[0],
        -expected[0],
    );
    check(
        "A Fy [kN]",
        a.ope_force_kn[1] - a.sus_force_kn[1],
        -expected[1],
    );
}

#[test]
fn fixed_sharp_l_uniform_heating() {
    let section = section();
    for segments in [1, 4, 8] {
        let net = l_network(segments, None);
        let material = &net.materials[MATERIAL];
        let expected = l_reference(material, &section, 0.0, 1.0, None);
        let result = solve(&net);
        let actual = l_solver_values(&result, 2 * segments + 1, 0.0);
        println!("sharp L, {segments} elements per leg");
        check_l_anchors(reaction(&result, 1), expected);
        for (i, label) in L_QUANTITIES.iter().enumerate() {
            check(label, actual[i], expected[i]);
        }

        // Independent corner check through the first outgoing edge's SE. Its
        // axial force is constant and its moment varies linearly from the
        // corner to B. The larger absolute moment is at the corner for this
        // geometry, so SE=|N|/A+|M_corner|/Z at ambient modulus and unit SIF.
        assert!(expected[4].abs() > expected[3].abs());
        let edge = result
            .edges
            .iter()
            .find(|edge| edge.edge_id == segments + 1)
            .unwrap();
        let hot_scale = material.modulus_mpa(HOT_C) / material.e_ambient();
        let moment_knm =
            (edge.se_mpa * 1000.0 * hot_scale - actual[1].abs() / section.area_m2) * section.z_m3;
        check("corner |Mz| from SE [kN m]", moment_knm, expected[4].abs());
    }
}

#[test]
fn fixed_long_radius_l_uniform_heating() {
    let section = section();
    // ASME B16.9-2018 Table 6.1-1 lists a 305 mm center-to-end dimension
    // for the DN200 long-radius 90-degree elbow, equal to centerline radius.
    let radius = 0.305;
    // ASME B31J-2017 Table 1-1 item 1.1. With no internal pressure or nearby
    // flanges, use k=1.65/h, h=t*R/r_mean², r_mean=(OD-t)/2.
    let h = section.wall_m * radius / ((section.od_m - section.wall_m) / 2.0).powi(2);
    let k = 1.65 / h;
    let material = MaterialSpec::a106_gr_b();
    let arc = l_reference(&material, &section, radius, k, None);
    let mut last_error = f64::INFINITY;
    // The public API fixes the elbow at eight chords. Refine the independent
    // polygon reference to demonstrate convergence to the true arc, and
    // refine the public solver's straight runs to check mesh invariance.
    for count in [4, 8, 16, 32] {
        let polygon = l_reference(&material, &section, radius, k, Some(count));
        let error = polygon
            .iter()
            .zip(arc)
            .map(|(&value, exact)| relative_error(value, exact))
            .fold(0.0, f64::max);
        println!("{count} chords: max relative error to exact arc {error:.3e}");
        // Linear chords approximate a smooth arc to second order. Doubling
        // the density should cut the error by about four from these meshes.
        assert!(error < 0.27 * last_error);
        last_error = error;
    }

    let chord = l_reference(&material, &section, radius, k, Some(ENGINE_BEND_CHORDS));
    for segments in [1, 4, 8] {
        let net = l_network(segments, Some(radius));
        let result = solve(&net);
        let bend = result
            .edges
            .iter()
            .find(|edge| edge.edge_id == segments)
            .unwrap();
        println!(
            "rounded L, {segments} straight elements per leg, {ENGINE_BEND_CHORDS} bend chords"
        );
        check("bend flexibility k", bend.flexibility_factor_k, k);
        check_l_anchors(reaction(&result, 1), chord);
        let actual = l_solver_values(&result, 2 * segments + 1, radius);
        for (i, label) in L_QUANTITIES.iter().enumerate() {
            // The polygon reference applies the same k to bending along each
            // straight chord. This predicts the arc discrepancy independently
            // of the engine and retains the tight numerical tolerance.
            report(&format!("{label}, exact arc"), actual[i], arc[i]);
            check(&format!("{label}, eight-chord model"), actual[i], chord[i]);
        }
    }
}

#[test]
fn straight_pipe_longitudinal_pressure_and_hydrotest_hoop_stress() {
    let section = section();
    let pressure_pa = 2_000_000.0;
    let mut net = network("pressure terms", straight_points(4.0, 1), false);
    let zero_pressure = solve(&net);
    net.conditions[0].pressure_pa = pressure_pa;
    let pressurized = solve(&net);
    // B31.3-2022 §320.2. The pressure contribution is P*A_bore/A_metal
    // with unit axial index and zero corrosion allowance. The difference
    // of the two SL values cancels the common gravity bending stress.
    let pressure_mpa = pressure_pa * 1e-6;
    check(
        "SL pressure component [MPa]",
        pressurized.edges[0].sl_mpa - zero_pressure.edges[0].sl_mpa,
        pressure_mpa * section.bore_m2 / section.area_m2,
    );
    // Barlow's OD-based hoop stress convention for straight pipe (Peng &
    // Peng, Pipe Stress Engineering, eqs. (2.14) and (4.7)).
    // The public §345 hydrotest path screens hoop stress on the minimum wall
    // (B31.3-2022 §345.2.1(a)): nominal less the mill tolerance.
    let opts = StressOptions::default();
    let hydro = solve_hydrotest(&net, pressure_pa, &opts).expect("hydrotest solve");
    check(
        "hydrotest hoop stress [MPa]",
        hydro.edges[0].hoop_mpa,
        pressure_mpa * section.od_m / (2.0 * section.wall_m * (1.0 - opts.mill_tolerance)),
    );
}

/// Review case: a 10 mm DN100 pipe between anchors moved rigidly by 1 m with a 0.1 µm
/// stretch. The member force comes from subtracting two end displacements of 1 m, which
/// loses about nine digits, so the certified ratio bound must cover the rounding of the force
/// recovery itself, not just the solver's displacement error.
#[test]
fn ratio_bound_covers_force_recovery_cancellation() {
    let length = 0.01;
    let mut net = network("cancellation", vec![[0.0, 0.0, 0.0], [length, 0.0, 0.0]], true);
    if let EdgeKind::Pipe { dn, .. } = &mut net.edges[0].kind {
        *dn = 100;
    }
    let stretch = 1.0e-7;
    net.nodes[0].imposed_displacement_m = Some([1.0, 0.0, 0.0]);
    net.nodes[1].imposed_displacement_m = Some([1.0 + stretch, 0.0, 0.0]);
    let res = solve_stress(&net, &StressOptions::default()).expect("stress");
    let ub = res.certificate.max_ratio_upper_bound.expect("ratio bound");
    // Exact expansion stress: E·Δ/L (the imposed motion acts in OPE only), against the SA
    // the solver used for the governing edge.
    let edge = &res.edges[0];
    let e_mpa = net.materials[MATERIAL].e_ambient();
    let exact_se = e_mpa * ((1.0 + stretch) - 1.0) / length;
    let exact_ratio = (exact_se / edge.sa_mpa).max(edge.sl_ratio);
    assert!(
        ub >= exact_ratio,
        "bound {ub:.15e} below the exact ratio {exact_ratio:.15e} (computed {:.15e})",
        res.max_ratio
    );
    // Still a bound, not a blanket factor: about 1e-5 relative on this 10 mm member, where
    // the bending rows (12EI/L³) dominate the Cauchy–Schwarz estimate.
    assert!(ub <= exact_ratio * (1.0 + 1e-4), "bound {ub} too loose for {exact_ratio}");
}

#[test]
fn free_long_radius_l_grows_rigidly_from_its_anchor_through_the_bend() {
    // With anchor B removed, nothing restrains the heated L: every point of it, the bend arc
    // included, moves by alpha*delta_T*(p - p_A) with no rotation (free thermal expansion of
    // an unrestrained body). The bend corner is not a frame node; it is reported at the near
    // tangent point (on the incoming leg), the arc midpoint and the far tangent point.
    let radius = 0.305;
    for segments in [1, 4] {
        let mut net = l_network(segments, Some(radius));
        net.nodes.last_mut().unwrap().support = SupportKind::Free;
        let strain = net.materials[MATERIAL].equivalent_alpha(INSTALL_C, HOT_C) * (HOT_C - INSTALL_C);
        let result = solve(&net);
        let corner = segments + 1;
        assert!(
            !result.displacements.iter().any(|d| d.node_id == corner && d.bend_point.is_none()),
            "the trimmed corner must not be reported as a plain node"
        );
        let points: Vec<_> = result
            .displacements
            .iter()
            .filter(|d| d.node_id == corner)
            .map(|d| (d.bend_point.unwrap(), d.position_m))
            .collect();
        let s = FRAC_PI_4.sin();
        let expected_positions = [
            (BendPoint::Near, [L_X - radius, 0.0, 0.0]),
            (BendPoint::Mid, [L_X - radius + radius * s, radius * (1.0 - s), 0.0]),
            (BendPoint::Far, [L_X, radius, 0.0]),
        ];
        assert_eq!(points.len(), 3);
        for ((which, pos), (want_which, want)) in points.iter().zip(expected_positions) {
            assert_eq!(*which, want_which);
            for k in 0..3 {
                assert!((pos[k] - want[k]).abs() < 1e-12, "{which:?} position {pos:?} vs {want:?}");
            }
        }
        assert_eq!(result.displacements.len(), net.nodes.len() - 1 + 3);
        println!("free rounded L, {segments} straight elements per leg");
        for d in &result.displacements {
            for k in 0..2 {
                let want = strain * d.position_m[k];
                if want.abs() > 1e-12 {
                    check("expansion translation [m]", d.exp.translation_m[k], want);
                } else {
                    check_zero("expansion translation [m]", d.exp.translation_m[k], strain * L_Y);
                }
            }
            for k in 0..3 {
                check_zero("expansion rotation [rad]", d.exp.rotation_rad[k], strain);
            }
        }
    }
}

#[test]
fn free_pipe_growth_is_reported_for_every_operating_condition() {
    // Two conditions on the free pipe: each grows by its own alpha*delta_T*x, and the range
    // between them is the difference of their OPE displacements.
    let length = 6.0;
    let mut net = network("free growth, two conditions", straight_points(length, 4), false);
    net.conditions[0].temperature_c = HOT_C;
    let mut hotter = net.conditions[0].clone();
    hotter.id = "hotter".into();
    hotter.temperature_c = 2.0 * HOT_C;
    net.conditions.push(hotter);
    let result = solve(&net);
    assert_eq!(result.condition_displacements.len(), 2);
    let governing = result.governing_condition_id.clone().expect("governing condition");
    for (cond, per_cond) in net.conditions.iter().zip(&result.condition_displacements) {
        assert_eq!(per_cond.condition_id, cond.id);
        let t = cond.temperature_c;
        let strain = net.materials[MATERIAL].equivalent_alpha(INSTALL_C, t) * (t - INSTALL_C);
        for (i, d) in per_cond.displacements.iter().enumerate().skip(1) {
            let x = length * i as f64 / 4.0;
            check(&format!("{} expansion dx [m]", cond.id), d.exp.translation_m[0], strain * x);
        }
        if cond.id == governing {
            assert_eq!(per_cond.displacements, result.displacements);
        }
    }

    // Serialised in camelCase, and optional: a result written before these fields existed
    // still reads back, with them empty.
    let mut json = serde_json::to_value(&result).unwrap();
    assert!(json["displacements"][0]["exp"]["translationM"].is_array());
    assert!(json["conditionDisplacements"][1]["displacements"].is_array());
    let map = json.as_object_mut().unwrap();
    map.remove("displacements");
    map.remove("conditionDisplacements");
    let old: StressResult = serde_json::from_value(json).unwrap();
    assert!(old.displacements.is_empty() && old.condition_displacements.is_empty());
}
