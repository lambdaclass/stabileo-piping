//! Benchmark against the CAESAR II "Tutorial A" model (job TUTOR-A, bottoms pump to steam
//! stripper), the only public model with both full CAESAR II input and output.
//!
//! Source of every CAESAR number below: CAESAR II Applications Guide 15.1, Tutorial A
//! (Hexagon). The input is taken from the step-by-step model description and the input
//! screenshots; the results from the output listings (hanger table, CASE 3 (OPE) and
//! CASE 4 (SUS) displacements, restraint summary, CASE 4 (SUS) stresses, CASE 5 (EXP)
//! stress summary). Run with `--nocapture` to print the whole comparison table.
//!
//! # Model (CAESAR English units -> SI)
//!
//! * 8" STD pipe (OD 8.625 in, wall 0.322 in) and 6" STD bypass (OD 6.625 in, wall
//!   0.280 in): DN 200 / DN 150 Sch STD of the catalog.
//! * Material (1) LOW CARBON as shown in the input screen: Ec = 29.5e6 psi = 203 395 MPa,
//!   nu = 0.292, density 0.283 lb/in3 = 7 833.4 kg/m3. The drawing gives the thermal strain
//!   at 600 F as 0.003832 in/in; with installation at 70 F (21.11 C) the constant
//!   coefficient is 0.003832 / (315.56 - 21.11) = 1.3014e-5 /C.
//! * T1 = 600 F = 315.56 C, P1 = 30 psi = 206.84 kPa, corrosion 0.0313 in = 0.795 mm,
//!   mill tolerance 12.5%, B31.3 with Sc = 20 000 psi = 137.90 MPa, Sh = 17 300 psi =
//!   119.28 MPa.
//! * Fluid SG 0.8: 0.02889 lb/in3 = 799.7 kg/m3. Insulation 3 in = 76.2 mm of calcium
//!   silicate, 0.00666 lb/in3 = 184.3 kg/m3.
//! * Check valve 15-20: 2 ft 3.75 in = 0.7049 m, rigid weight 470 lb; gate valve 610-615:
//!   1 ft 5.75 in = 0.4509 m, rigid weight 225 lb (CAESAR generic database, flanged).
//! * Long-radius elbows: 1.5 x NPS, R = 12 in (8") and 9 in (6").
//! * Imposed movements (all six DOF given, rotations zero, so anchors with displacement):
//!   node 5 DY = 0.077 in, DZ = 0.046 in; node 40 DY = 0.28 in, DZ = -0.1 in.
//! * Spring hanger at 28 (elbow near point): CAESAR sized an Anvil B-268 size 10,
//!   rate 260 lb/in = 45.53 kN/m, cold (installed) load 1404 lb = 6.245 kN. It is
//!   installed here as that spring, so hanger sizing is not part of the comparison.
//! * +Y support at node 35 (far point of the second elbow): rigid, one-way (lift-off),
//!   frictionless (the tutorial gives no friction).
//!
//! Coordinates: CAESAR uses Y up, `PipingNode::position` uses Z up. The model is built with
//! the proper rotation ours = (X, -Z, Y), so vectors and moments map the same way
//! (no reflection): (DX, DY, DZ) = (ux, uz, -uy), (RX, RY, RZ) = (rx, rz, -ry).
//!
//! # What cannot be expressed exactly, and the closest equivalent used
//!
//! * Nodes on elbow tangent points (28, 30, 33, 35, 605, 620 of CAESAR). Our bends are
//!   built at the corner of two straight edges and need at least 2% straight beyond the
//!   tangent length, so a node can only sit close to a tangent point. Nodes 28, 30, 33,
//!   35, 610 and 621 (for CAESAR 620) sit 0.5 in from the tangent point, on the straight. The
//!   hanger therefore acts 0.5 in below the elbow near point and the +Y support 0.5 in past
//!   the far point. CAESAR itself inserts 0.45 in between 605 and 610 for the same reason;
//!   here 610 is 9.5 in above the bypass corner, which lifts the gate valve by 0.5 in.
//! * Rigid weight convention. The output shows CAESAR adds the contents and 1.75 times the
//!   insulation of the same length of pipe to the rigid weight (sum of SUS vertical loads
//!   3319 lb; with 1.0 times the insulation it would be 3295 lb). Our valve edge carries
//!   pipe metal + contents + `mass_kg` and no insulation, so `mass_kg` is set to
//!   rigid weight + 1.75 x insulation - pipe metal over the valve length.
//! * Rigid stiffness: ours is 100 x the pipe; CAESAR uses its own rigid convention. Both
//!   are effectively rigid over 0.70 and 0.45 m.
//! * Tees: CAESAR reports the welding tee SIFs i_i = 1.996, i_o = 2.328 at nodes 10 and 25,
//!   which are 0.75 i_o + 0.25 and 0.9 / h^(2/3) with h = 3.1 T / r2 (nominal T): the
//!   pre-B31J B31.3 Appendix D welding tee, which carries no tee flexibility. The
//!   mechanics comparison therefore runs with `enable_tee_fittings = false` (rigid tee,
//!   unit SIF) and the B31J tee model is compared separately.
//! * WRC 297 nozzle flexibility at 40 is drawn on the isometric for Tutorial B; Tutorial A
//!   defines node 40 as fixed with imposed movements (rotations 0 in the output), and so does
//!   this model.
//! * Displacements are read from `StressResult::displacements`. The CAESAR elbow tangent
//!   points 30, 33, 35 and 620 are read at the solver's bend points (the far point of the
//!   corner 300, the near point of 350, the far point of 350 and the far point of 620), which
//!   sit exactly where CAESAR's nodes do; the other nodes at the network node of the same
//!   number.
//!
//! # Load cases
//!
//! CAESAR CASE 3 (OPE) = W+D1+T1+P1+H; CASE 4 (SUS) = W+P1+H with the support state of the
//! installed (cold) system: the +Y at 35 carries 740 lb; CASE 5 (EXP) = L3 - L4.
//! Our solver's sustained reactions (`sus_force_kn`) are the installed state too, so OPE and
//! SUS loads and displacements come from one model, with the one-way contact support. The +Y
//! at 35 lifts off in OPE; the solver also solves the sustained case with that operating state
//! held (CAESAR's *alternate* sustained case, `sus_held_force_kn`), takes the larger S_L of the
//! two (B31.3 §302.3.5(d)) and the larger S_E of the ranges from either. The S_L comparison
//! with CASE 4 alone therefore uses the model with the +Y support made two-way (it bears down
//! in CASE 4, so a two-way support gives the same installed solution).

use std::collections::BTreeMap;
use std::f64::consts::PI;

use piping_ir::{
    lookup_pipe, EdgeKind, Fluid, HydraulicNodeKind, MaterialGrade, MaterialSpec,
    OperatingCondition, PipingEdge, PipingNetwork, PipingNode, SupportKind, Vec3,
};
use piping_stress::{
    solve_stress,
    tees::{BranchGeometry, BranchSpec, BranchType},
    BendPoint, StressOptions, StressResult, SupportReactionResult,
};

// Exact unit conversions.
const IN: f64 = 0.0254; // m
const LBF: f64 = 4.448_221_615_260_5e-3; // kN
const FT_LBF: f64 = 1.355_817_948_331_4e-3; // kN m
const PSI: f64 = 6.894_757_293_168e-3; // MPa
const LBM: f64 = 0.453_592_37; // kg
const LB_PER_IN3: f64 = LBM / (IN * IN * IN); // kg/m3

fn f_to_c(f: f64) -> f64 {
    (f - 32.0) / 1.8
}

const T_INSTALL_F: f64 = 70.0;
const T1_F: f64 = 600.0;
const THERMAL_STRAIN_600F: f64 = 0.003832;
const P1_PSI: f64 = 30.0;
const CORROSION_IN: f64 = 0.0313;
const INSUL_IN: f64 = 3.0;
const INSUL_DENSITY_LB_IN3: f64 = 0.00666;
const FLUID_DENSITY_LB_IN3: f64 = 0.02889;
const PIPE_DENSITY_LB_IN3: f64 = 0.283;
const SPRING_RATE_LB_IN: f64 = 260.0;
const SPRING_COLD_LOAD_LB: f64 = 1404.0;

/// Distance of nodes placed next to an elbow tangent point (see module docs).
const TANGENT_OFFSET_IN: f64 = 0.5;

const MAT: &str = "low_carbon";

/// CAESAR (X, Y, Z) in inches, Y up -> our position in metres, Z up.
fn pos(x: f64, y: f64, z: f64) -> Vec3 {
    [x * IN, -z * IN, y * IN]
}

fn node(id: usize, p: Vec3, support: SupportKind, imposed: Option<Vec3>) -> PipingNode {
    PipingNode {
        id,
        name: Some(format!("{id}")),
        position: p,
        hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
        support,
        imposed_displacement_m: imposed,
        external_load_kn: None,
    }
}

fn pipe(id: usize, from: usize, to: usize, dn: u32, bend_radius_in: Option<f64>) -> PipingEdge {
    PipingEdge {
        hydraulic_data: Default::default(),
        id,
        name: None,
        from,
        to,
        kind: EdgeKind::Pipe {
            dn,
            schedule: "STD".into(),
            roughness_m: 4.5e-5,
            minor_loss_k: 0.0,
            bend_radius_m: bend_radius_in.map(|r| r * IN),
            insulation_thickness_m: INSUL_IN * IN,
            insulation_density_kg_m3: INSUL_DENSITY_LB_IN3 * LB_PER_IN3,
        },
        material: MAT.into(),
    }
}

/// Mass per metre of pipe metal and of insulation for a catalog size, kg/m.
fn metal_and_insulation_kg_m(dn: u32) -> (f64, f64) {
    let d = lookup_pipe(dn, "STD").expect("catalog STD size");
    let metal = d.area_metal_m2 * PIPE_DENSITY_LB_IN3 * LB_PER_IN3;
    let od_ins = d.od_m + 2.0 * INSUL_IN * IN;
    let ins = 0.25 * PI * (od_ins * od_ins - d.od_m * d.od_m) * INSUL_DENSITY_LB_IN3 * LB_PER_IN3;
    (metal, ins)
}

/// Valve edge reproducing CAESAR's rigid weight: rigid weight + contents + 1.75 x insulation.
/// Our valve edge adds pipe metal and contents to `mass_kg` (and no insulation).
fn valve(
    id: usize,
    from: usize,
    to: usize,
    dn: u32,
    length_in: f64,
    rigid_weight_lb: f64,
) -> PipingEdge {
    let (metal, ins) = metal_and_insulation_kg_m(dn);
    let l = length_in * IN;
    PipingEdge {
        hydraulic_data: Default::default(),
        id,
        name: None,
        from,
        to,
        kind: EdgeKind::Valve {
            dn,
            schedule: "STD".into(),
            minor_loss_k: 0.0,
            open: true,
            mass_kg: rigid_weight_lb * LBM + (1.75 * ins - metal) * l,
            control: None,
        },
        material: MAT.into(),
    }
}

const CHECK_VALVE_IN: f64 = 27.75;
const GATE_VALVE_IN: f64 = 17.75;

/// TUTOR-A, with the +Y support at 35 as a one-way `Rest` (see the load case notes).
fn tutor_a() -> PipingNetwork {
    let d = TANGENT_OFFSET_IN;
    let r8 = 12.0;
    let r6 = 9.0;
    let y25 = 65.75;
    let y30 = y25 + 122.0; // 10 ft 2 in
    let mut materials = BTreeMap::new();
    let alpha = THERMAL_STRAIN_600F / (f_to_c(T1_F) - f_to_c(T_INSTALL_F));
    materials.insert(
        MAT.into(),
        MaterialSpec {
            name: "CAESAR II (1) LOW CARBON".into(),
            grade: MaterialGrade::Custom,
            e_ambient_mpa: 29.5e6 * PSI,
            nu: 0.292,
            density_kg_m3: PIPE_DENSITY_LB_IN3 * LB_PER_IN3,
            alpha_per_c: alpha,
            sc_mpa: 20_000.0 * PSI,
            sh_mpa: 17_300.0 * PSI,
            sy_mpa: 30_000.0 * PSI,
            product_form: None,
        },
    );
    let free = || SupportKind::Free;
    let y610 = 24.0 + r6 + d;
    let y615 = y610 + GATE_VALVE_IN;
    PipingNetwork {
        version: 1,
        name: "CAESAR II Applications Guide 15.1, Tutorial A (TUTOR-A)".into(),
        install_temperature_c: f_to_c(T_INSTALL_F),
        fluid: Fluid {
            property_model: None,
            specific_heat_j_kg_k: None,
            name: "Bottoms, SG 0.8".into(),
            density_kg_m3: FLUID_DENSITY_LB_IN3 * LB_PER_IN3,
            dynamic_viscosity_pa_s: 1e-3,
            vapor_pressure_pa: 0.0,
        },
        materials,
        conditions: vec![OperatingCondition {
            id: "T1P1".into(),
            name: "600 F, 30 psi".into(),
            temperature_c: f_to_c(T1_F),
            pressure_pa: P1_PSI * PSI * 1e6,
            cycles: 7_000,
        }],
        nodes: vec![
            node(
                5,
                pos(0.0, 0.0, 0.0),
                SupportKind::Anchor,
                Some(pos(0.0, 0.077, 0.046)),
            ),
            node(10, pos(0.0, 24.0, 0.0), free(), None),
            node(15, pos(0.0, 31.0, 0.0), free(), None),
            node(20, pos(0.0, 31.0 + CHECK_VALVE_IN, 0.0), free(), None),
            node(25, pos(0.0, y25, 0.0), free(), None),
            node(
                28,
                pos(0.0, y30 - r8 - d, 0.0),
                SupportKind::Spring {
                    rate_kn_m: SPRING_RATE_LB_IN * LBF / IN,
                    cold_load_kn: Some(SPRING_COLD_LOAD_LB * LBF),
                },
                None,
            ),
            node(300, pos(0.0, y30, 0.0), free(), None),
            node(30, pos(-(r8 + d), y30, 0.0), free(), None),
            node(33, pos(-(144.0 - r8 - d), y30, 0.0), free(), None),
            node(350, pos(-144.0, y30, 0.0), free(), None),
            node(
                35,
                pos(-144.0, y30, r8 + d),
                SupportKind::Rest { friction: 0.0 },
                None,
            ),
            node(36, pos(-144.0, y30, r8 + 2.0 * d), free(), None),
            node(
                40,
                pos(-144.0, y30, 216.0),
                SupportKind::Anchor,
                Some(pos(0.0, 0.28, -0.1)),
            ),
            node(605, pos(-24.0, 24.0, 0.0), free(), None),
            node(610, pos(-24.0, y610, 0.0), free(), None),
            node(615, pos(-24.0, y615, 0.0), free(), None),
            node(620, pos(-24.0, y25, 0.0), free(), None),
            node(621, pos(-24.0 + r6 + d, y25, 0.0), free(), None),
        ],
        edges: vec![
            pipe(1, 5, 10, 200, None),
            pipe(2, 10, 15, 200, None),
            valve(3, 15, 20, 200, CHECK_VALVE_IN, 470.0),
            pipe(4, 20, 25, 200, None),
            pipe(5, 25, 28, 200, None),
            pipe(6, 28, 300, 200, Some(r8)),
            pipe(7, 300, 30, 200, None),
            pipe(8, 30, 33, 200, None),
            pipe(9, 33, 350, 200, Some(r8)),
            pipe(10, 350, 35, 200, None),
            pipe(11, 35, 36, 200, None),
            pipe(12, 36, 40, 200, None),
            pipe(13, 10, 605, 150, Some(r6)),
            pipe(14, 605, 610, 150, None),
            valve(15, 610, 615, 150, GATE_VALVE_IN, 225.0),
            pipe(16, 615, 620, 150, Some(r6)),
            pipe(17, 620, 621, 150, None),
            pipe(18, 621, 25, 150, None),
        ],
        obstacles: vec![],
        stress_data: Default::default(),
    }
}

/// CAESAR's B31.3 settings for TUTOR-A. `tees`: B31J tee model on (welding tees declared at
/// 10 and 25) or off (rigid, unit-SIF junctions as in the pre-B31J Appendix D).
fn options(contact: bool, tees: bool) -> StressOptions {
    let welding = |node_id| BranchSpec {
        node_id,
        branch_type: BranchType::WeldingTee,
        geometry: BranchGeometry::default(),
    };
    StressOptions {
        corrosion_allowance_m: CORROSION_IN * IN,
        mill_tolerance: 0.125,
        quality_factor_e: 1.0,
        weld_factor_w: 1.0,
        y_coeff: 0.4,
        use_nonlinear_contact: contact,
        enable_tee_fittings: tees,
        branch_specs: vec![welding(10), welding(25)],
        // The bypass elbows are "1 - Single Flange" in CAESAR, "flanged on the end closest to
        // the gate valve". The compiler detects the one at 605 (0.5 in of straight to the
        // valve); the one at 620 has 5.5 in of straight to the valve, more than the 2.21 in
        // adjacency length of the 6" STD line, and is declared here as CAESAR declares it.
        flanged_bend_ends: BTreeMap::from([(16, 1)]),
        ..StressOptions::default()
    }
}

fn solve(contact: bool, tees: bool) -> StressResult {
    let res = solve_stress(&tutor_a(), &options(contact, tees)).expect("TUTOR-A solve");
    assert!(res.converged, "TUTOR-A must converge: {:?}", res.warnings);
    res
}

fn reaction(res: &StressResult, node: usize) -> &SupportReactionResult {
    res.reactions
        .iter()
        .find(|r| r.node_id == node)
        .unwrap_or_else(|| panic!("no reaction at node {node}"))
}

/// Where a CAESAR node's displacement is read: a network node, or a point of the bend at a
/// corner node.
#[derive(Clone, Copy)]
enum At {
    Node(usize),
    Bend(usize, BendPoint),
}

/// Displacement in CAESAR axes: ([DX, DY, DZ] in, [RX, RY, RZ] deg).
fn disp(res: &StressResult, at: At, ope: bool) -> ([f64; 3], [f64; 3]) {
    let (node, point) = match at {
        At::Node(n) => (n, None),
        At::Bend(n, p) => (n, Some(p)),
    };
    let d = res
        .displacements
        .iter()
        .find(|d| d.node_id == node && d.bend_point == point)
        .unwrap_or_else(|| panic!("no displacement at node {node} {point:?}"));
    let d = if ope { d.ope } else { d.sus };
    let u = d.translation_m.map(|v| v / IN);
    let th = d.rotation_rad.map(f64::to_degrees);
    ([u[0], u[2], -u[1]], [th[0], th[2], -th[1]])
}

/// Load on the restraint in CAESAR axes: ([FX, FY, FZ] lb, [MX, MY, MZ] ft lb).
fn restraint_load(r: &SupportReactionResult, ope: bool) -> ([f64; 3], [f64; 3]) {
    let (f, m) = if ope {
        (r.ope_force_kn, r.ope_moment_knm)
    } else {
        (r.sus_force_kn, r.sus_moment_knm)
    };
    // Ours is the support on the pipe: the restraint load is its negative.
    let f = f.map(|v| -v / LBF);
    let m = m.map(|v| -v / FT_LBF);
    ([f[0], f[2], -f[1]], [m[0], m[2], -m[1]])
}

/// Prints one comparison row and returns whether it is inside `max(rel |caesar|, abs)`.
fn row(what: &str, caesar: f64, ours: f64, rel: f64, abs: f64) -> bool {
    let tol = (rel * caesar.abs()).max(abs);
    let err = ours - caesar;
    let ok = err.abs() <= tol;
    piping_vv::record(
        env!("CARGO_CRATE_NAME"),
        what,
        caesar,
        ours,
        piping_vv::Tol::RelOrAbs(rel, abs),
        ok,
    );
    let pct = if caesar != 0.0 {
        format!("{:>8.2}%", 100.0 * err / caesar.abs())
    } else {
        "       -".into()
    };
    println!(
        "{what:<34} CAESAR {caesar:>11.4}  ours {ours:>11.4}  err {err:>10.4} {pct}  tol {tol:>9.4}  {}",
        if ok { "ok" } else { "OUT" }
    );
    ok
}

fn assert_all(label: &str, oks: &[bool]) {
    let bad = oks.iter().filter(|ok| !**ok).count();
    assert_eq!(
        bad,
        0,
        "{label}: {bad} of {} quantities outside tolerance (see table)",
        oks.len()
    );
}

// ---------------------------------------------------------------------------------------
// CAESAR II results (Applications Guide 15.1, Tutorial A, output listings).
// ---------------------------------------------------------------------------------------

/// CASE 3 (OPE) displacements: node, where ours is read, DX DY DZ (in), RX RY RZ (deg).
const OPE_DISP: &[(usize, At, [f64; 3], [f64; 3])] = &[
    (
        10,
        At::Node(10),
        [0.0091, 0.1688, 0.0300],
        [-0.0725, -0.0297, -0.0393],
    ),
    (
        15,
        At::Node(15),
        [0.0145, 0.1956, 0.0199],
        [-0.0904, -0.0375, -0.0474],
    ),
    (
        20,
        At::Node(20),
        [0.0377, 0.3019, -0.0245],
        [-0.0927, -0.0387, -0.0483],
    ),
    (
        25,
        At::Node(25),
        [0.0440, 0.3287, -0.0367],
        [-0.1063, -0.0466, -0.0517],
    ),
    (
        30,
        At::Bend(300, BendPoint::Far),
        [0.0707, 0.7633, -0.4440],
        [-0.1802, -0.2299, 0.2420],
    ),
    (
        33,
        At::Bend(350, BendPoint::Near),
        [-0.3888, 0.1687, -0.9119],
        [-0.0818, -0.1650, 0.2769],
    ),
    (
        35,
        At::Bend(350, BendPoint::Far),
        [-0.4350, 0.1323, -0.8811],
        [-0.0662, 0.0912, 0.2322],
    ),
    (
        610,
        At::Node(610),
        [-0.0752, 0.2220, 0.0018],
        [-0.0981, -0.0422, -0.0489],
    ),
    (
        615,
        At::Node(615),
        [-0.0601, 0.2900, -0.0286],
        [-0.0983, -0.0422, -0.0488],
    ),
    (
        620,
        At::Bend(620, BendPoint::Far),
        [-0.0135, 0.3409, -0.0485],
        [-0.1046, -0.0441, -0.0447],
    ),
];

/// CASE 4 (SUS) displacements, same layout.
const SUS_DISP: &[(usize, At, [f64; 3], [f64; 3])] = &[
    (
        10,
        At::Node(10),
        [-0.0010, -0.0001, -0.0001],
        [-0.0005, -0.0002, 0.0048],
    ),
    (
        15,
        At::Node(15),
        [-0.0016, -0.0001, -0.0002],
        [-0.0006, -0.0002, 0.0054],
    ),
    (
        20,
        At::Node(20),
        [-0.0042, -0.0001, -0.0005],
        [-0.0006, -0.0002, 0.0055],
    ),
    (
        25,
        At::Node(25),
        [-0.0049, -0.0001, -0.0006],
        [-0.0007, -0.0003, 0.0059],
    ),
    (
        30,
        At::Bend(300, BendPoint::Far),
        [-0.0193, -0.0021, -0.0010],
        [0.0028, -0.0004, 0.0108],
    ),
    (
        33,
        At::Bend(350, BendPoint::Near),
        [-0.0193, -0.0007, -0.0007],
        [0.0078, 0.0015, -0.0124],
    ),
    (
        35,
        At::Bend(350, BendPoint::Far),
        [-0.0184, -0.0000, 0.0000],
        [0.0148, 0.0061, -0.0109],
    ),
    (
        610,
        At::Node(610),
        [-0.0020, -0.0030, -0.0003],
        [-0.0007, -0.0003, 0.0049],
    ),
    (
        615,
        At::Node(615),
        [-0.0035, -0.0030, -0.0005],
        [-0.0007, -0.0003, 0.0048],
    ),
    (
        620,
        At::Bend(620, BendPoint::Far),
        [-0.0049, -0.0019, -0.0007],
        [-0.0007, -0.0003, 0.0072],
    ),
];

/// Restraint summary, loads on the restraints: node, OPE (F lb, M ft lb), SUS (F, M).
type Load = ([f64; 3], [f64; 3]);
const RESTRAINTS: &[(usize, Load, Load)] = &[
    (
        5,
        ([814.0, -1556.0, -776.0], [-10173.6, -2975.2, -5905.3]),
        ([22.0, -632.0, -11.0], [-77.8, -18.8, 597.2]),
    ),
    (
        28,
        ([0.0, -1209.0, 0.0], [0.0; 3]),
        ([0.0, -1404.0, 0.0], [0.0; 3]),
    ),
    (
        35,
        ([0.0, 0.0, 0.0], [0.0; 3]),
        ([0.0, -740.0, 0.0], [0.0; 3]),
    ),
    (
        40,
        ([-814.0, -553.0, 776.0], [-3082.0, 8306.7, 2740.1]),
        ([-22.0, -543.0, 11.0], [-1758.1, 281.8, -128.7]),
    ),
];

/// CASE 3 hanger travel: node 28 moves up 0.7502 in (hanger table: 0.750).
const OPE_DY_28_IN: f64 = 0.7502;
/// CASE 4 (SUS) stress report rows on straight pipe: node, bending, torsion, code stress (psi).
const SUS_STRAIGHT: &[(&str, f64, f64, f64)] = &[
    ("30 on 30-33", 96.5, 38.6, 293.9),
    ("33 on 30-33", 156.9, -38.6, 354.3),
    ("35 on 35-40", 338.1, -50.3, 536.9),
    ("40 on 35-40", 1392.6, 50.3, 1591.4),
];
/// CASE 4 (SUS) bend SIFs on the 8" elbows (28-29, 29-30, 33-34, 34-35).
const SIF_8IN_ELBOW: (f64, f64) = (2.429, 2.024);
/// CASE 4 (SUS) SIFs of the single-flanged 6" bypass elbows (603-604, 604-605 and 618-619,
/// 619-620).
const SIF_6IN_FLANGED_ELBOW: (f64, f64) = (1.794, 1.495);
/// CASE 4 (SUS) SIFs of the 8x6 welding tees at 10 and 25, on all three legs.
const SIF_WELDING_TEE: (f64, f64) = (1.996, 2.328);
/// CASE 5 (EXP) summary: highest code stress at node 10, its bending part, and its allowable.
const EXP_NODE_10: (f64, f64, f64) = (16004.9, 15865.1, 45487.1);
/// CASE 4 (SUS) code stress at node 10 on 5-10, the S_L in the node 10 allowable.
const SUS_NODE_10: f64 = 1137.9;

// Tolerances (|ours - CAESAR| <= max(rel |CAESAR|, abs)). See each test for the reasoning.
const DISP_REL: f64 = 0.03;
const DISP_ABS_IN: f64 = 0.005;
const ROT_ABS_DEG: f64 = 0.005;
const LOAD_REL: f64 = 0.03;
const FORCE_ABS_LB: f64 = 15.0;
const MOMENT_ABS_FTLB: f64 = 50.0;
const STRESS_REL: f64 = 0.03;

/// The mechanics model: the one-way +Y at 35, OPE = CAESAR CASE 3 and SUS = CASE 4 (installed
/// state). Tees rigid with unit SIF as in CAESAR's Appendix D tee.
fn model() -> StressResult {
    solve(true, false)
}
/// The +Y at 35 two-way: CASE 4's installed state is then the only sustained state, so its S_L
/// is not enveloped with the held operating state (S_L comparisons with CASE 4 alone).
fn installed_only_model() -> StressResult {
    solve(false, false)
}

/// Longitudinal pressure stress P d^2 / (D^2 - d^2) on the corroded bore, psi (as CAESAR).
fn pressure_term_psi() -> f64 {
    let d = lookup_pipe(200, "STD").unwrap();
    let od = d.od_m / IN;
    let id = od - 2.0 * (d.wall_m / IN - CORROSION_IN);
    P1_PSI * id * id / (od * od - id * id)
}

/// Nominal section modulus of 8" STD, in^3.
fn z_nominal_8in() -> f64 {
    lookup_pipe(200, "STD").unwrap().section_modulus_m3 / (IN * IN * IN)
}

/// Expansion stress at node 10 on element 5-10 the way CAESAR evaluates it (pre-B31J
/// Appendix D tee: S_E = sqrt(S_b^2 + 4 S_t^2), S_b = sqrt((i_i M_i)^2 + (i_o M_o)^2) / Z,
/// S_t = M_t / (2 Z), nominal Z), from the OPE and SUS loads on the node 5 anchor.
///
/// Element 5-10 carries no load in the range (its weight is in both cases), so the range
/// moment at 10 is the anchor range moment carried 2 ft up: M_10 = dM_5 + (p5 - p10) x dF_5,
/// with dF, dM the loads on the restraint. The tee plane is X-Y (header Y, branch X), so
/// M_i = MZ, M_o = MX and M_t = MY. Returns (S_b, S_E) in psi.
fn exp_node_10_appendix_d(ope: Load, sus: Load) -> (f64, f64) {
    let df: Vec<f64> = (0..3).map(|i| ope.0[i] - sus.0[i]).collect();
    let dm: Vec<f64> = (0..3).map(|i| ope.1[i] - sus.1[i]).collect();
    let arm_ft = -2.0; // p5 - p10 along Y
                       // (0, a, 0) x (Fx, Fy, Fz) = (a Fz, 0, -a Fx)
    let m10 = [dm[0] + arm_ft * df[2], dm[1], dm[2] - arm_ft * df[0]];
    let (mi, mo, mt) = (m10[2] * 12.0, m10[0] * 12.0, m10[1] * 12.0); // in lb
    let z = z_nominal_8in();
    let (ii, io) = SIF_WELDING_TEE;
    let sb = (ii * mi).hypot(io * mo) / z;
    let st = mt.abs() / (2.0 * z);
    (sb, sb.hypot(2.0 * st))
}

fn edge_result(res: &StressResult, id: usize) -> &piping_stress::EdgeStressResult {
    res.edges.iter().find(|e| e.edge_id == id).unwrap()
}

// ---------------------------------------------------------------------------------------
// Agreement tests
// ---------------------------------------------------------------------------------------

/// Total weight and hanger loads. The SUS vertical loads (632 + 1404 + 740 + 543 lb = 3319 lb)
/// are the whole weight, which checks the rigid weight convention (contents + 1.75 x
/// insulation). Tolerance 0.1%: CAESAR prints whole pounds (4 x 0.5 lb) and our chorded
/// elbows are 0.16% shorter than the arc (under 1 lb here). The hanger loads have 1%: the
/// installed load is the input preset, the operating load is preset minus rate x travel and
/// a 3% travel error moves it by 0.5%.
#[test]
fn tutorial_a_total_weight_and_hanger_loads() {
    let res = model();
    let (sus, ope) = (&res, &res);
    let total_lb: f64 = sus.reactions.iter().map(|r| r.sus_force_kn[2]).sum::<f64>() / LBF;
    let caesar_total: f64 = RESTRAINTS.iter().map(|(_, _, s)| -s.0[1]).sum();
    let mut oks = vec![row(
        "sum of SUS vertical loads, lb",
        caesar_total,
        total_lb,
        0.001,
        0.0,
    )];
    let hot = restraint_load(reaction(ope, 28), true).0[1];
    let cold = restraint_load(reaction(sus, 28), false).0[1];
    oks.push(row("hanger 28 OPE load, lb", -1209.0, hot, 0.01, 0.0));
    oks.push(row(
        "hanger 28 SUS (installed) load, lb",
        -1404.0,
        cold,
        0.01,
        0.0,
    ));
    // Spring force = cold load - rate * uz, so the OPE travel follows from the reported load.
    let travel = (SPRING_COLD_LOAD_LB + hot) / SPRING_RATE_LB_IN;
    oks.push(row(
        "node 28 OPE DY (hanger travel), in",
        OPE_DY_28_IN,
        travel,
        DISP_REL,
        DISP_ABS_IN,
    ));
    // The same travel read directly from the node displacement (the hanger acts 0.5 in below
    // CAESAR's 28, as the module notes explain).
    oks.push(row(
        "node 28 OPE DY (displacement), in",
        OPE_DY_28_IN,
        disp(&res, At::Node(28), true).0[1],
        DISP_REL,
        DISP_ABS_IN,
    ));
    assert_all("weight and hanger", &oks);
}

/// CASE 3 (OPE) displacements. Tolerance max(3%, 0.005 in) and max(3%, 0.005 deg), kept from
/// when these were read from probe supports 0.5-1 in away from the CAESAR nodes; they are now
/// read at the CAESAR node positions (bend tangent points included). The absolute floors still
/// cover the hanger and +Y support acting 0.5 in from their CAESAR nodes. The 3% covers the stiffness conventions (rigid valves, no shear deformation, 8
/// chords per elbow) that also move the reactions by about 1%.
#[test]
fn tutorial_a_operating_displacements_match_case_3() {
    let res = model();
    let mut oks = Vec::new();
    for &(c_node, at, u, th) in OPE_DISP {
        let (du, dth) = disp(&res, at, true);
        for (i, axis) in ["DX", "DY", "DZ"].iter().enumerate() {
            oks.push(row(
                &format!("OPE {c_node} {axis}, in"),
                u[i],
                du[i],
                DISP_REL,
                DISP_ABS_IN,
            ));
        }
        for (i, axis) in ["RX", "RY", "RZ"].iter().enumerate() {
            oks.push(row(
                &format!("OPE {c_node} {axis}, deg"),
                th[i],
                dth[i],
                DISP_REL,
                ROT_ABS_DEG,
            ));
        }
    }
    // The +Y support at 35 lifts off in operation, as in CAESAR (load 0, DY = +0.1323 in).
    assert_eq!(
        reaction(&res, 35).ope_force_kn[2],
        0.0,
        "+Y at 35 must lift off in OPE"
    );
    assert_all("CASE 3 displacements", &oks);
}

/// CASE 4 (SUS, installed) displacements, same tolerances: here every value is below
/// 0.02 in and 0.015 deg, so the absolute floors govern.
#[test]
fn tutorial_a_installed_displacements_match_case_4() {
    let res = model();
    let mut oks = Vec::new();
    for &(c_node, at, u, th) in SUS_DISP {
        let (du, dth) = disp(&res, at, false);
        for (i, axis) in ["DX", "DY", "DZ"].iter().enumerate() {
            oks.push(row(
                &format!("SUS {c_node} {axis}, in"),
                u[i],
                du[i],
                DISP_REL,
                DISP_ABS_IN,
            ));
        }
        for (i, axis) in ["RX", "RY", "RZ"].iter().enumerate() {
            oks.push(row(
                &format!("SUS {c_node} {axis}, deg"),
                th[i],
                dth[i],
                DISP_REL,
                ROT_ABS_DEG,
            ));
        }
    }
    assert_all("CASE 4 displacements", &oks);
}

/// Restraint summary, CASE 3 and CASE 4, at 5, 28, 35 and 40. Tolerance max(3%, 15 lb) for
/// forces and max(3%, 50 ft lb) for moments. 15 lb is 0.5% of the 3319 lb line weight and
/// 50 ft lb is that force over the 3.3 ft between the hanger offset and the elbow: the
/// hanger and +Y support act 0.5 in from the CAESAR nodes and the gate valve sits 0.5 in
/// higher, which redistributes weight by a few pounds. The 3% covers the stiffness
/// conventions listed for the displacements. OPE and SUS come from the same solve: the
/// sustained reactions are the installed state, as CASE 4.
#[test]
fn tutorial_a_restraint_loads_match_the_restraint_summary() {
    let res = model();
    let mut oks = Vec::new();
    for &(n, c_ope, c_sus) in RESTRAINTS {
        for (case, c, is_ope) in [("OPE", c_ope, true), ("SUS", c_sus, false)] {
            let (f, m) = restraint_load(reaction(&res, n), is_ope);
            for (i, axis) in ["FX", "FY", "FZ"].iter().enumerate() {
                oks.push(row(
                    &format!("{case} {n} {axis}, lb"),
                    c.0[i],
                    f[i],
                    LOAD_REL,
                    FORCE_ABS_LB,
                ));
            }
            for (i, axis) in ["MX", "MY", "MZ"].iter().enumerate() {
                oks.push(row(
                    &format!("{case} {n} {axis}, ft lb"),
                    c.1[i],
                    m[i],
                    LOAD_REL,
                    MOMENT_ABS_FTLB,
                ));
            }
        }
    }
    assert_all("restraint summary", &oks);
}

/// 8" long-radius elbow SIFs. Same formula in both (0.9/h^(2/3), 0.75/h^(2/3), divided by
/// the pressure term with the cold modulus), so the tolerance is CAESAR's print resolution.
#[test]
fn tutorial_a_8in_elbow_sifs_match() {
    let res = model();
    let mut oks = Vec::new();
    for id in [6, 9] {
        let e = edge_result(&res, id);
        oks.push(row(
            &format!("edge {id} elbow i_i"),
            SIF_8IN_ELBOW.0,
            e.sif_in_plane,
            0.0,
            0.0005,
        ));
        oks.push(row(
            &format!("edge {id} elbow i_o"),
            SIF_8IN_ELBOW.1,
            e.sif_out_plane,
            0.0,
            0.0005,
        ));
    }
    assert_all("8in elbow SIFs", &oks);
}

/// CASE 4 sustained stress on straight pipe (SIF 1), installed state. CAESAR prints
/// S_L = S_a + S_b with signed S_a = F_ax / A + P d^2/(D^2 - d^2) on the corroded section and
/// no torsion term (pre-2018 B31.3). Our check is B31.3-2022 eq. (23a):
/// sqrt((|F_ax|/A + P d^2/(D^2 - d^2) + S_b)^2 + (2 S_t)^2). The CAESAR rows are therefore
/// recombined with eq. (23a) from their own printed S_b, S_t and S_a, so the comparison is
/// of the moments, not of the edition. Tolerance 3%, the moment tolerance of the reactions.
/// Edges: 7 = 30 far point (0.5 in piece), 8 = 30..33 straight, 10 = 35 far point, 12 = 36..40.
#[test]
fn tutorial_a_sustained_stresses_on_straight_pipe_match_case_4() {
    let res = installed_only_model();
    let p = pressure_term_psi();
    let eq23a = |sb: f64, st: f64, code: f64| {
        let axial = code - sb - p; // F_ax / A, signed, from CAESAR's S_a
        (axial.abs() + p + sb).hypot(2.0 * st)
    };
    let c: Vec<f64> = SUS_STRAIGHT
        .iter()
        .map(|&(_, sb, st, code)| eq23a(sb, st, code))
        .collect();
    let sl = |id| edge_result(&res, id).sl_mpa / PSI;
    let oks = [
        row("SUS S_L edge 7 (CAESAR 30)", c[0], sl(7), STRESS_REL, 0.0),
        row(
            "SUS S_L edge 8 (CAESAR max 30, 33)",
            c[0].max(c[1]),
            sl(8),
            STRESS_REL,
            0.0,
        ),
        row("SUS S_L edge 10 (CAESAR 35)", c[2], sl(10), STRESS_REL, 0.0),
        row("SUS S_L edge 12 (CAESAR 40)", c[3], sl(12), STRESS_REL, 0.0),
    ];
    // The recombination stays within 0.4% of CAESAR's own printed values at the anchor.
    row(
        "  (CAESAR 40 as printed)",
        SUS_STRAIGHT[3].3,
        sl(12),
        STRESS_REL,
        0.0,
    );
    assert_all("CASE 4 straight-pipe S_L", &oks);
}

/// CASE 5 (EXP) highest stress, at the node 10 tee, rebuilt from the anchor 5 loads with
/// CAESAR's own tee SIFs and formula. With CAESAR's printed restraint loads the rebuild gives
/// CAESAR's printed S_b and S_E within 0.1%, which validates it; with ours it compares the
/// moment range at the governing point. Tolerance 3%, as for the moments it is made of.
#[test]
fn tutorial_a_expansion_stress_at_node_10_matches_case_5() {
    let (c_ope, c_sus) = (RESTRAINTS[0].1, RESTRAINTS[0].2);
    let (sb_c, se_c) = exp_node_10_appendix_d(c_ope, c_sus);
    let self_check = [
        row(
            "EXP 10 S_b rebuilt from CAESAR loads",
            EXP_NODE_10.1,
            sb_c,
            0.001,
            0.0,
        ),
        row(
            "EXP 10 S_E rebuilt from CAESAR loads",
            EXP_NODE_10.0,
            se_c,
            0.001,
            0.0,
        ),
    ];
    assert_all("rebuild of CAESAR's own node 10 stress", &self_check);

    let res = model();
    let (sb, se) = exp_node_10_appendix_d(
        restraint_load(reaction(&res, 5), true),
        restraint_load(reaction(&res, 5), false),
    );
    let oks = [
        row(
            "EXP 10 S_b (ours, Appendix D tee)",
            EXP_NODE_10.1,
            sb,
            STRESS_REL,
            0.0,
        ),
        row(
            "EXP 10 S_E (ours, Appendix D tee)",
            EXP_NODE_10.0,
            se,
            STRESS_REL,
            0.0,
        ),
    ];
    assert_all("CASE 5 node 10", &oks);
}

// ---------------------------------------------------------------------------------------
// Disagreements, kept as regression tests (see docs/KNOWN_ISSUES.md)
// ---------------------------------------------------------------------------------------

/// The solver's own sustained check (ASME B31.3 §302.3.5(d): the maximum S_L over all support
/// conditions). The +Y at 35 lifts off in OPE, so the solver evaluates two sustained cases:
/// the installed state (CAESAR's CASE 4, the primary sustained reactions, compared with the
/// restraint summary in `tutorial_a_restraint_loads_match_the_restraint_summary`) and the
/// operating support state held (CAESAR's alternate sustained case, `sus_held_force_kn`, with
/// the +Y at 35 inactive). S_L is the larger of the two per edge: at the node 40 anchor the
/// held state (6470 psi, above CASE 4's 1591.4), and on the 6" branch into the node 25 tee
/// too, at the intersection point with the B31J tee (807 psi; 615 psi installed).
#[test]
fn tutorial_a_sustained_check_envelopes_both_support_states() {
    use piping_stress::SustainedSupportState::Operating;
    let res = model();
    // The installed state seats the +Y at 35 (CASE 4: 740 lb); the held state keeps it inactive.
    let r35 = reaction(&res, 35);
    let held = SupportReactionResult {
        sus_force_kn: r35.sus_held_force_kn.expect("held state reported"),
        sus_moment_knm: r35.sus_held_moment_knm.expect("held state reported"),
        ..r35.clone()
    };
    let oks = [
        row("SUS 35 FY (installed), lb", -740.0, restraint_load(r35, false).0[1], LOAD_REL, FORCE_ABS_LB),
        row("SUS held 35 FY, lb", 0.0, restraint_load(&held, false).0[1], 0.0, FORCE_ABS_LB),
    ];
    assert_all("sustained support states at 35", &oks);

    // At the anchor the held state governs: above CASE 4.
    let e12 = edge_result(&res, 12);
    assert_eq!(e12.sl_support_state, Some(Operating));
    assert!(e12.sl_mpa / PSI > SUS_STRAIGHT[3].3, "{}", e12.sl_mpa / PSI);

    // On the 6" branch into tee 25, with the B31J tee: the installed state gives the S_L of the
    // two-way (installed) model, and S_L is the larger of it and the held state. The branch
    // SIF applies at the intersection point (do/Do = 0.77, B31J Table 1-1 Note (1)), past the
    // rigid length of B31J Figure 1-6, where the held state governs.
    let with_tees = solve(true, true);
    let installed_tees = solve(false, true);
    let e18 = edge_result(&with_tees, 18);
    let i18 = edge_result(&installed_tees, 18).sl_mpa;
    let inst18 = e18.sl_installed_mpa.expect("installed state reported");
    assert!(
        row("SUS S_L edge 18, installed state, psi", i18 / PSI, inst18 / PSI, 0.01, 0.0),
        "edge 18"
    );
    assert_eq!(e18.sl_support_state, Some(Operating));
    assert!(e18.sl_mpa > inst18, "{} <= {}", e18.sl_mpa / PSI, inst18 / PSI);
}

/// Eq. (17) S_E with unit SIFs on edge 1 (5-10, along CAESAR Y) at the node 5 anchor and at
/// node 10, from the node 5 restraint loads in OPE and in a sustained state, psi. Edge 1 carries
/// no load in the range, so the range moment at 10 is the anchor's carried 2 ft up.
fn edge_1_unit_sif_se(ope: Load, sus: Load) -> [f64; 2] {
    let df: Vec<f64> = (0..3).map(|i| ope.0[i] - sus.0[i]).collect();
    let dm: Vec<f64> = (0..3).map(|i| ope.1[i] - sus.1[i]).collect();
    let m10 = [dm[0] - 2.0 * df[2], dm[1], dm[2] + 2.0 * df[0]];
    let area_in2 = lookup_pipe(200, "STD").unwrap().area_metal_m2 / (IN * IN);
    let z = z_nominal_8in();
    let se = |m: [f64; 3]| (df[1].abs() / area_in2 + 12.0 * m[0].hypot(m[2]) / z).hypot(12.0 * m[1].abs() / z);
    [se([dm[0], dm[1], dm[2]]), se(m10)]
}

/// The solver's S_E is the larger of the ranges from the installed SUS (CAESAR's CASE 5,
/// EXP = L3 - L4) and from the held SUS. On edge 1 (5-10, unit SIF tees in `model`) the range
/// from the installed state is the larger, the solver names it, and its S_E is that range
/// rebuilt from the node 5 anchor loads. With CAESAR's Appendix D tee SIFs the installed range
/// at node 10 is 16 200 psi (CASE 5: 16 004.9) and the held one 15 840 psi.
#[test]
fn tutorial_a_expansion_range_takes_the_installed_sustained_state() {
    use piping_stress::SustainedSupportState::Installed;
    let res = model();
    let r5 = reaction(&res, 5);
    let held = SupportReactionResult {
        sus_force_kn: r5.sus_held_force_kn.expect("held state reported"),
        sus_moment_knm: r5.sus_held_moment_knm.expect("held state reported"),
        ..r5.clone()
    };
    let (ope, installed, held) =
        (restraint_load(r5, true), restraint_load(r5, false), restraint_load(&held, false));
    let (_, tee_installed) = exp_node_10_appendix_d(ope, installed);
    let (_, tee_held) = exp_node_10_appendix_d(ope, held);
    println!("EXP 10 S_E with CAESAR's tee SIFs: installed range {tee_installed:.1} psi, held {tee_held:.1} psi");
    assert!(tee_installed > tee_held);

    let [i5, i10] = edge_1_unit_sif_se(ope, installed);
    let [h5, h10] = edge_1_unit_sif_se(ope, held);
    println!("edge 1 unit SIF S_E at 5 / 10: installed {i5:.1} / {i10:.1} psi, held {h5:.1} / {h10:.1} psi");
    let e1 = edge_result(&res, 1);
    assert_eq!(e1.se_support_state, Some(Installed));
    let oks = [row("EXP S_E edge 1 (unit SIF), psi", i5.max(i10).max(h5).max(h10), e1.se_mpa / PSI, 0.001, 0.0)];
    assert_all("solver range on edge 1", &oks);
}

/// Keep the B31J tee model and its solved loads, then reconstruct CASE 5 at node 10
/// with the reference Appendix D factors and installed SUS. This isolates the effect
/// of the stress calculation from differences in the loads. Same 3% criterion as the
/// rigid-tee mechanics check. The solver's own stress remains a separate comparison.
#[test]
fn tutorial_a_case_5_with_b31j_model_loads_and_reference_tee_factors() {
    let res = solve(true, true);
    let r5 = reaction(&res, 5);
    let installed = exp_node_10_appendix_d(restraint_load(r5, true), restraint_load(r5, false));
    assert!(row(
        "EXP 10 S_E, B31J model loads, Appendix D tee, installed SUS",
        EXP_NODE_10.0,
        installed.1,
        STRESS_REL,
        0.0,
    ));
}

/// Solver expansion envelope at the node 10 tee with B31J-2017 welding tee factors
/// against the published Appendix D case. Retain the original tolerance and reference.
#[test]
#[ignore = "CAESAR II Tutorial A uses Appendix D tee factors, including run i_o 2.328 vs B31J 1.000"]
fn tutorial_a_expansion_check_as_reported_by_the_solver() {
    let res = solve(true, true);
    let oks = [row(
        "EXP S_E node 10 (solver default)",
        EXP_NODE_10.0,
        edge_result(&res, 1).se_mpa / PSI,
        STRESS_REL,
        0.0,
    )];
    assert_all("solver expansion check", &oks);
}

/// Welding tee SIFs at 10 and 25: CAESAR applies the pre-B31J Appendix D tee to all three
/// legs; ours is the B31J-2017 welding tee (run and branch factors differ).
#[test]
#[ignore = "disagrees with CAESAR II Tutorial A: welding tee i_i/i_o run 2.125/1.000, branch 1.567/1.985 vs 1.996/2.328 (B31J-2017 vs B31.3 Appendix D; run i_o = max(0.816, 1.0) per B31J General Note (b)(1), checked)"]
fn tutorial_a_welding_tee_sifs() {
    let res = solve(true, true);
    let mut oks = Vec::new();
    for (id, leg) in [
        (1, "run 5-10"),
        (2, "run 10-15"),
        (4, "run 20-25"),
        (5, "run 25-28"),
        (18, "branch 621-25"),
    ] {
        let e = edge_result(&res, id);
        oks.push(row(
            &format!("tee i_i on {leg}"),
            SIF_WELDING_TEE.0,
            e.sif_in_plane,
            0.0,
            0.0005,
        ));
        oks.push(row(
            &format!("tee i_o on {leg}"),
            SIF_WELDING_TEE.1,
            e.sif_out_plane,
            0.0,
            0.0005,
        ));
    }
    assert_all("welding tee SIFs", &oks);
}

/// 6" bypass elbows, flanged on the valve side: B31J-2017 Table 1-1 Note (2) multiplies k and
/// i by c = h^(1/6) (Figure 1-5, one end flanged). CAESAR uses the pre-B31J Table D300, whose
/// Note (4) corrects k and i by C1 from Chart B for flanges at one or both ends (B31.3-2014);
/// its 1.794/1.495 equal 0.9·c/h^(2/3) and 0.75·c/h^(2/3) with c = h^(1/6) to four digits.
/// Edge 13 (bend at 605) is detected from the gate valve, edge 16 (bend at 620) is declared in
/// `flanged_bend_ends` (see `options`).
#[test]
fn tutorial_a_flanged_bypass_elbow_sifs() {
    let res = model();
    let mut oks = Vec::new();
    for id in [13, 16] {
        let e = edge_result(&res, id);
        oks.push(row(
            &format!("edge {id} flanged elbow i_i"),
            SIF_6IN_FLANGED_ELBOW.0,
            e.sif_in_plane,
            0.0,
            0.0005,
        ));
        oks.push(row(
            &format!("edge {id} flanged elbow i_o"),
            SIF_6IN_FLANGED_ELBOW.1,
            e.sif_out_plane,
            0.0,
            0.0005,
        ));
    }
    assert_all("6in flanged elbow SIFs", &oks);
}

/// Allowable displacement stress range, eq. (1b) liberal: CAESAR's allowable at node 10 is
/// 1.25 (Sc + Sh) - S_L = 46625 - 1137.9 = 45487.1 psi. On a straight edge whose S_L and S_E
/// govern at the same station (12, at the anchor) ours is S_A + S_L. The 70 F installation
/// (21.11 C) is in the ambient band of Table A-1M ("Min. Temp. to 40"), so the `Custom`
/// material gives S_c there (before the fix it gave S_h above 21.0 C: 43250 = 2.5 S_h).
#[test]
fn tutorial_a_allowable_displacement_stress_range() {
    let res = installed_only_model();
    // The formula itself, from CAESAR's printed values.
    assert!((1.25 * (20_000.0 + 17_300.0) - SUS_NODE_10 - EXP_NODE_10.2).abs() < 0.1);
    let e = edge_result(&res, 12);
    let oks = [row(
        "S_A + S_L on edge 12, psi",
        1.25 * (20_000.0 + 17_300.0),
        (e.sa_mpa + e.sl_mpa) / PSI,
        0.001,
        0.0,
    )];
    assert_all("allowable range", &oks);
}


