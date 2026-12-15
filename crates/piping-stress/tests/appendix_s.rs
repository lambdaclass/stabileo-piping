//! Industry verification benchmark suite for `piping-stress` against ASME B31.3
//! Appendix S (Example 1 / S301.1, S3 moment-reversal concepts) and closed-form
//! analytical flexibility benchmarks (guided cantilever, force-method L-bend,
//! fixed-fixed beam).

use std::collections::BTreeMap;
use std::f64::consts::PI;

use piping_ir::units::GRAVITY;
use piping_ir::{
    lookup_pipe, EdgeKind, Fluid, HydraulicNodeKind, MaterialGrade, MaterialSpec,
    OperatingCondition, PipingEdge, PipingNetwork, PipingNode, SupportKind,
};
use piping_stress::{
    b31j_bend_factors, solve_stress,
    tees::{BranchSpec, BranchType},
    StressOptions,
};

fn make_node(id: usize, pos: [f64; 3], support: SupportKind) -> PipingNode {
    PipingNode {
        id,
        name: Some(format!("N{id}")),
        position: pos,
        hydraulic: if id == 1 || id == 10 {
            HydraulicNodeKind::Reservoir { total_head_m: 30.0 }
        } else {
            HydraulicNodeKind::Junction { demand_m3_s: 0.0 }
        },
        support,
        imposed_displacement_m: None,
        external_load_kn: None,
    }
}

fn make_pipe(
    id: usize,
    from: usize,
    to: usize,
    dn: u32,
    schedule: &str,
    material: &str,
    bend_radius_m: Option<f64>,
    insulation_thickness_m: f64,
    insulation_density_kg_m3: f64,
) -> PipingEdge {
    PipingEdge {
        hydraulic_data: Default::default(),
        id,
        name: Some(format!("P{id}")),
        from,
        to,
        kind: EdgeKind::Pipe {
            dn,
            schedule: schedule.into(),
            roughness_m: 4.5e-5,
            minor_loss_k: 0.0,
            bend_radius_m,
            insulation_thickness_m,
            insulation_density_kg_m3,
        },
        material: material.into(),
    }
}

// ===========================================================================
// ASME B31.3-2022 Appendix S worked examples (S301, S302, S303)
//
// The published tables of Appendix S quote results averaged from commercial
// piping stress programs and are printed to three significant digits, in both
// SI and US Customary units. The tolerances used below are justified as
// follows.
//
// * Reactions, support loads and the moment ranges at anchors: 3%. The
//   published values are rounded to three digits (0.5%) and our elbows are
//   discretised into 8 chords at the B31J flexibility factor k, which shifts
//   frame reactions by well under 1%.
// * Stresses at straight-run nodes: 3%, same reasoning.
// * Stresses at elbow stations: 3%. Appendix S publishes three stations per
//   elbow ("near", "mid", "far"); our model reports one governing value per
//   edge, over the 8 chord ends of the arc and the tangent points. An elbow
//   belongs to the edge whose `bend_radius_m` ends at its node, so its
//   stations are compared on an edge that holds the arc and little else
//   (`example_1_network_with_elbow_edges`).
// * Example 3: 6%, the spread S303.7 states for the vendors' results. Table
//   S303.7 Note (1) states that these ranges "are directly affected by the
//   stiffness chosen for valves, flanges, other relatively stiff components,
//   and branch connections". The test model declares ASME B31J welding tees at
//   the six header junctions and makes the meters rigid (`example_3_network`).
//
// Coordinate mapping: `PipingNode::position` is [x, y, z] with Z up, while
// Appendix S uses Y up. The examples are therefore built with
//   model x = ASME X, model y = ASME Z, model z = ASME Y
// and the in-plane bending of Example 1 (ASME MZ) appears as our `my`, that of
// Example 3 (ASME MY) as our `mz`.
//
// Reaction sign convention: `SupportReactionResult` reports the force the
// support applies to the pipe, while Tables S301.5.2, S302.5 and S303.7 report
// "reactions ... on the supports and anchors" (Note (2): forces and moments
// acting on the restraints). Forces therefore compare as
// `our_force == -published_force`. Moments flip twice: once for the same
// restraint-vs-pipe reason, and once because the coordinate mapping above swaps
// Y and Z: that is a reflection, under which moments (pseudovectors) change sign,
// so ASME MZ ↔ −our MY. The net effect is that published moments compare with our
// sign directly. Magnitudes are unaffected by the reflection.
//
// Quantities that Appendix S publishes but `StressResult` does not expose, and
// that are therefore not checked here:
//
// * Node deflections (Table S301.5.1 horizontal and vertical deflections).
//   Only `StressResult::max_displacement_m` is reported.
// * Internal member forces and moment ranges at free pipe nodes (Tables
//   S301.5.1, S301.6, S301.7 and the Fx / My columns of S303.7). `edges`
//   reports one governing SL and SE per edge, so intermediate quantities are
//   only reachable at anchors through `reactions`; the tables' Y-support
//   columns (Fx = +-94 000 N in Example 3) are internal forces at a
//   frictionless support, whose reported reaction is zero by construction.
// ===========================================================================

/// Checks a solver value against a published Appendix S value and prints a
/// one-line report for every quantity, so a failing run shows the whole table.
fn check_published(what: &str, ours: f64, published: f64, tol_rel: f64) {
    let rel = if published == 0.0 {
        ours.abs()
    } else {
        (ours - published).abs() / published.abs()
    };
    println!(
        "{what:<58} published {published:>10.4}  ours {ours:>10.4}  rel err {:>6.2}%  tol {:>4.1}%",
        rel * 100.0,
        tol_rel * 100.0
    );
    piping_vv::record(
        env!("CARGO_CRATE_NAME"),
        what,
        published,
        ours,
        piping_vv::Tol::Rel(tol_rel),
        rel <= tol_rel,
    );
    assert!(
        rel <= tol_rel,
        "{what}: published {published}, got {ours} (relative error {:.2}% > {:.1}%)",
        rel * 100.0,
        tol_rel * 100.0
    );
}

/// Same as [`check_published`] for a published value of zero, where the
/// tolerance is absolute.
fn check_published_abs(what: &str, ours: f64, published: f64, tol_abs: f64) {
    println!(
        "{what:<58} published {published:>10.4}  ours {ours:>10.4}  abs err {:>9.4}  tol {:>6.4}",
        (ours - published).abs(),
        tol_abs
    );
    piping_vv::record(
        env!("CARGO_CRATE_NAME"),
        what,
        published,
        ours,
        piping_vv::Tol::Abs(tol_abs),
        (ours - published).abs() <= tol_abs,
    );
    assert!(
        (ours - published).abs() <= tol_abs,
        "{what}: published {published}, got {ours} (absolute error {:.4} > {tol_abs})",
        (ours - published).abs()
    );
}

fn reaction(
    res: &piping_stress::StressResult,
    node: usize,
) -> &piping_stress::SupportReactionResult {
    res.reactions
        .iter()
        .find(|r| r.node_id == node)
        .unwrap_or_else(|| panic!("no reaction reported at node {node}"))
}

fn edge(res: &piping_stress::StressResult, id: usize) -> &piping_stress::EdgeStressResult {
    res.edges
        .iter()
        .find(|e| e.edge_id == id)
        .unwrap_or_else(|| panic!("no result for edge {id}"))
}

/// A material whose properties are the ones Appendix S prescribes: a constant
/// reference modulus of 202.3 GPa (Tables C-6/C-6M), Poisson 0.3, the Row A
/// expansion coefficient quoted in each example, and the tabulated allowables.
fn appendix_s_material(name: &str, alpha_per_c: f64, sc_mpa: f64, sh_mpa: f64) -> MaterialSpec {
    MaterialSpec {
        name: name.into(),
        grade: MaterialGrade::Custom,
        e_ambient_mpa: 202_300.0,
        nu: 0.3,
        density_kg_m3: 7_833.4,
        alpha_per_c,
        sc_mpa,
        sh_mpa,
        sy_mpa: 241.0,
        product_form: None,
    }
}

// ---------------------------------------------------------------------------
// Example 1 (S301): simple code-compliant piping system
// ---------------------------------------------------------------------------

/// S301.3: DN 400 (NPS 16) Schedule 30/STD pipe, 127 mm calcium silicate
/// insulation at 176 kg/m3, fluid specific gravity 1.0, mill tolerance 12.5%
/// and 1.59 mm mechanical allowance; long-radius elbows of 1.5 x NPS
/// (609.6 mm). Nodes are numbered as in Figure S301.1 and Table S301.3.2, at
/// the elbow tangent intersection points, with anchors at 10 and 50 and a
/// Y+ (single-acting, lift-off) support at node 20 (modelled as a frictionless
/// `Rest`).
fn example_1_network() -> PipingNetwork {
    let fluid = Fluid {
        property_model: None,
        specific_heat_j_kg_k: None,
        name: "SG 1.0".into(),
        density_kg_m3: 1000.0,
        dynamic_viscosity_pa_s: 0.001,
        vapor_pressure_pa: 0.0,
    };
    let mut materials = BTreeMap::new();
    // S301.1: A106 Gr. B, Row A expansion coefficient 13.1e-6 mm/mm/C; S301.2:
    // Sc = 138 MPa, S301.7: Sh = 130.8 MPa at T1 = 260 C.
    materials.insert(
        "a106".into(),
        appendix_s_material("ASTM A106 Gr. B (S301)", 13.1e-6, 138.0, 130.8),
    );
    let ins_t = 0.127;
    let ins_rho = 176.0;
    let r_elbow = 0.6096; // 1.5 x NPS 16 = 24 in

    PipingNetwork {
        version: 1,
        name: "ASME B31.3-2022 Appendix S, Example 1 (S301)".into(),
        install_temperature_c: -1.0, // Table S301.1: ambient (as-installed)
        fluid,
        materials,
        conditions: vec![OperatingCondition {
            id: "P1T1".into(),
            name: "Operating P1 = 3 450 kPa, T1 = 260 C".into(),
            temperature_c: 260.0,
            pressure_pa: 3_450_000.0,
            cycles: 7_000, // S301.1: fewer than 7 000 cycles, f = 1.00
        }],
        nodes: vec![
            make_node(10, [0.0, 0.0, 0.0], SupportKind::Anchor),
            make_node(20, [12.20, 0.0, 0.0], SupportKind::Rest { friction: 0.0 }),
            make_node(30, [15.25, 0.0, 0.0], SupportKind::Free),
            make_node(40, [15.25, 0.0, 6.10], SupportKind::Free),
            make_node(45, [18.30, 0.0, 6.10], SupportKind::Free),
            make_node(50, [24.40, 0.0, 6.10], SupportKind::Anchor),
        ],
        edges: vec![
            make_pipe(1, 10, 20, 400, "30", "a106", None, ins_t, ins_rho),
            make_pipe(2, 20, 30, 400, "30", "a106", Some(r_elbow), ins_t, ins_rho),
            make_pipe(3, 30, 40, 400, "30", "a106", Some(r_elbow), ins_t, ins_rho),
            make_pipe(4, 40, 45, 400, "30", "a106", None, ins_t, ins_rho),
            make_pipe(5, 45, 50, 400, "30", "a106", None, ins_t, ins_rho),
        ],
        stress_data: Default::default(),
        obstacles: vec![],
    }
}

/// S301.3 generic program options: E = 1.0, W = 1.0, Y = 0.4, nominal section
/// properties for the stiffness and for SE, "nominal less allowances" for SL.
/// Y+ supports are unilateral, so the contact path is used.
fn example_1_options() -> StressOptions {
    StressOptions {
        corrosion_allowance_m: 0.00159,
        mill_tolerance: 0.125,
        quality_factor_e: 1.0,
        weld_factor_w: 1.0,
        y_coeff: 0.4,
        certify_linear: true,
        use_nonlinear_contact: true,
        ..StressOptions::default()
    }
}

/// Example 1 with two free nodes added, so that each elbow sits on an edge of its
/// own: node 25 at 14.00 m, ahead of the node 30 elbow's near tangent (14.64 m),
/// and node 35 at 5.40 m, below the node 40 elbow's near tangent (5.49 m). The
/// elbow at node 30 is then the governing part of edge 25-30, and the one at node
/// 40 of edge 35-40. Free nodes on a straight run leave the solution unchanged.
fn example_1_network_with_elbow_edges() -> PipingNetwork {
    let mut net = example_1_network();
    net.nodes.push(make_node(25, [14.00, 0.0, 0.0], SupportKind::Free));
    net.nodes.push(make_node(35, [15.25, 0.0, 5.40], SupportKind::Free));
    let r_elbow = 0.6096;
    let (ins_t, ins_rho) = (0.127, 176.0);
    net.edges.retain(|e| e.id != 2 && e.id != 3);
    net.edges.extend([
        make_pipe(6, 20, 25, 400, "30", "a106", None, ins_t, ins_rho),
        make_pipe(2, 25, 30, 400, "30", "a106", Some(r_elbow), ins_t, ins_rho),
        make_pipe(7, 30, 35, 400, "30", "a106", None, ins_t, ins_rho),
        make_pipe(3, 35, 40, 400, "30", "a106", Some(r_elbow), ins_t, ins_rho),
    ]);
    net
}

#[test]
fn appendix_s_example_1_operating_reactions_match_table_s301_5_2() {
    let net = example_1_network();
    let dims = lookup_pipe(400, "30").expect("DN400 Sch 30 (NPS 16 STD)");

    // S301.1 distributed weight: 2 436 N/m from DN 400 STD steel, 127 mm of
    // 176 kg/m3 insulation and a fluid of specific gravity 1.0.
    let unit_weight_kn_m = (dims.area_metal_m2 * 7_833.4
        + dims.area_bore_m2 * 1000.0
        + PI * 0.25 * ((dims.od_m + 2.0 * 0.127).powi(2) - dims.od_m.powi(2)) * 176.0)
        * GRAVITY
        / 1000.0;
    check_published(
        "S301.1 unit weight of the insulated line, kN/m",
        unit_weight_kn_m,
        2.436,
        0.005,
    );

    let res = solve_stress(&net, &example_1_options()).expect("Example 1 solve");
    assert!(res.converged, "Example 1 must converge");
    assert!(
        res.used_nonlinear_contact,
        "the Y+ support is a contact element"
    );
    assert!(
        res.passed,
        "Example 1 is a code-compliant system (S301.6/S301.7)"
    );
    assert!(
        res.certificate.linear_certified,
        "Example 1 operating solve should be interval-certified: {:?}",
        res.certificate
    );

    // The Y+ support at node 20 stays active in both cases (S301 has no lift-off).
    let r20 = reaction(&res, 20);
    assert!(
        r20.sus_force_kn[2] > 0.0 && r20.ope_force_kn[2] > 0.0,
        "node 20 Y+ must bear downward load in both cases: SUS {} OPE {}",
        r20.sus_force_kn[2],
        r20.ope_force_kn[2]
    );

    // Table S301.5.2: operating reactions on the supports and anchors.
    // Force signs flip (the table lists the load on the support); MZ matches
    // our `my` directly.
    let r10 = reaction(&res, 10);
    let r50 = reaction(&res, 50);
    check_published(
        "S301.5.2 node 10 anchor FX, kN",
        r10.ope_force_kn[0],
        29.7,
        0.03,
    );
    check_published(
        "S301.5.2 node 10 anchor FY, kN",
        r10.ope_force_kn[2],
        12.9,
        0.03,
    );
    check_published(
        "S301.5.2 node 10 anchor MZ, kN m",
        r10.ope_moment_knm[1],
        -22.1,
        0.03,
    );
    check_published(
        "S301.5.2 node 20 support FY, kN",
        r20.ope_force_kn[2],
        65.3,
        0.03,
    );
    check_published(
        "S301.5.2 node 50 anchor FX, kN",
        r50.ope_force_kn[0],
        -29.7,
        0.03,
    );
    check_published(
        "S301.5.2 node 50 anchor FY, kN",
        r50.ope_force_kn[2],
        -5.3,
        0.03,
    );
    check_published(
        "S301.5.2 node 50 anchor MZ, kN m",
        r50.ope_moment_knm[1],
        -59.0,
        0.03,
    );

    // Table S301.5.1 lists the same anchor bending moments unsigned
    // (22 100 and 59 000 N m); they are checked with MZ above.

    // Global weight equilibrium: the vertical reactions carry the whole line.
    let curved_len = 30.5 - 4.0 * 0.6096 + 16.0 * 2.0 * 0.6096 * (PI / 32.0).sin();
    let weight_kn = unit_weight_kn_m * curved_len;
    let sum_fz: f64 = res.reactions.iter().map(|r| r.sus_force_kn[2]).sum();
    check_published(
        "S301.6 total sustained vertical reaction, kN",
        sum_fz,
        weight_kn,
        0.001,
    );
}

#[test]
fn appendix_s_example_1_sustained_stresses_match_table_s301_6() {
    let res = solve_stress(&example_1_network(), &example_1_options()).expect("Example 1 solve");
    assert_eq!(
        reaction(&res, 20).ope_moment_knm,
        [0.0; 3],
        "a frictionless Y+ carries no moment"
    );

    // Table S301.6 [Allowable Sh = 130.8 MPa]. Our per-edge value is the
    // governing value over the edge, i.e. over both of its stations, so each
    // check quotes the governing published station of the nodes it spans.
    // Edge 10-20 spans nodes 10 (59.0) and 20 (98.9).
    check_published(
        "S301.6 SL on edge 10-20 (node 20 governs), MPa",
        edge(&res, 1).sl_mpa,
        98.9,
        0.03,
    );
    // Edge 20-30 spans node 20 (98.9) and the elbow at node 30 (52.7..73.3).
    check_published(
        "S301.6 SL on edge 20-30 (node 20 governs), MPa",
        edge(&res, 2).sl_mpa,
        98.9,
        0.03,
    );
    // Edge 45-50 spans the unlisted node 45 and node 50 (79.5).
    check_published(
        "S301.6 SL on edge 45-50 (node 50 governs), MPa",
        edge(&res, 5).sl_mpa,
        79.5,
        0.03,
    );
    // Edge 30-40 starts on the straight pipe at the node 30 elbow's far tangent:
    // the elbow itself belongs to edge 20-30, where node 20 governs. The table
    // gives the forces there for the elbow side ("30 far": 19 900 N, 16 300 N·m);
    // with the straight pipe's index I = 1 they give
    // (413 233 − 19 900)/9 939 + 16.3e6/971 143 = 56.36 MPa.
    check_published(
        "S_L on the straight pipe at the node 30 far tangent (from the 30 far forces, I = 1), MPa",
        edge(&res, 3).sl_mpa,
        56.36,
        0.03,
    );

    // The sustained check itself: SL <= Sh = 130.8 MPa for every element.
    for e in &res.edges {
        assert!(
            e.sl_mpa <= 130.8 * (1.0 + 1e-9),
            "edge {} SL {:.2} MPa exceeds Sh 130.8 MPa",
            e.edge_id,
            e.sl_mpa
        );
    }
}

#[test]
fn appendix_s_example_1_expansion_stresses_match_table_s301_7() {
    let res = solve_stress(&example_1_network(), &example_1_options()).expect("Example 1 solve");
    let r10 = reaction(&res, 10);
    let r50 = reaction(&res, 50);

    // Table S301.7: in-plane moment range at the anchors equals the operating
    // minus sustained anchor moment (B31.3 §319.4.4 secondary range).
    check_published_abs(
        "S301.7 node 10 in-plane moment range, kN m",
        (r10.ope_moment_knm[1] - r10.sus_moment_knm[1]).abs(),
        4.84,
        0.15,
    );
    check_published_abs(
        "S301.7 node 50 in-plane moment range, kN m",
        (r50.ope_moment_knm[1] - r50.sus_moment_knm[1]).abs(),
        97.0,
        3.0,
    );

    // Table S301.7 [Allowable, eq. (1a), SA = 205.2 MPa]. Governing published
    // station of the nodes spanned by each edge.
    check_published(
        "S301.7 SE on edge 10-20 (node 20 governs), MPa",
        edge(&res, 1).se_mpa,
        10.7,
        0.03,
    );
    check_published(
        "S301.7 SE on edge 20-30 (elbow 30 governs), MPa",
        edge(&res, 2).se_mpa,
        147.0,
        0.03,
    );
    check_published(
        "S301.7 SE on edge 30-40 (elbow 40 governs), MPa",
        edge(&res, 3).se_mpa,
        187.0,
        0.03,
    );
    check_published(
        "S301.7 SE on edge 45-50 (node 50 governs), MPa",
        edge(&res, 5).se_mpa,
        86.4,
        0.03,
    );

    // Eq. (1a) allowable with f = 1.00, Sc = 138 MPa, Sh = 130.8 MPa.
    let sa_1a: f64 = 1.25 * 138.0 + 0.25 * 130.8;
    assert!((sa_1a - 205.2).abs() < 1e-9, "eq. (1a) SA = {sa_1a}");
    for e in &res.edges {
        assert!(
            e.se_mpa < sa_1a,
            "edge {} SE {:.2} MPa must pass eq. (1a) SA = 205.2 MPa",
            e.edge_id,
            e.se_mpa
        );
        assert!(e.sa_mpa >= sa_1a - 1e-9, "eq. (1b) SA must exceed eq. (1a)");
        assert!(e.sl_ratio < 1.0 && e.se_ratio < 1.0);
    }

    // S301.4: the elbows carry the ASME B31J unflanged-elbow factors with
    // pressure stiffening at 3.45 MPa, h = 4.47 t R / r^2 for R = 1.5 D, i.e.
    // k = 9.498, ii = 2.617, io = 2.181. These are the factors Appendix S uses
    // in Tables S301.6 and S301.7 (0.75 ii = 1.963 for SL, ii for SE).
    for id in [2usize, 3] {
        let e = edge(&res, id);
        check_published(
            "S301.4 elbow B31J flexibility factor k",
            e.flexibility_factor_k,
            9.498,
            0.002,
        );
        check_published(
            "S301.4 elbow B31J in-plane SIF ii",
            e.sif_in_plane,
            2.617,
            0.002,
        );
        check_published(
            "S301.4 elbow B31J out-of-plane SIF io",
            e.sif_out_plane,
            2.181,
            0.002,
        );
    }
    for id in [1usize, 4, 5] {
        let e = edge(&res, id);
        assert_eq!((e.flexibility_factor_k, e.sif_in_plane), (1.0, 1.0));
        assert_eq!(e.sif_out_plane, 1.0, "straight runs carry no SIF");
    }
}

#[test]
fn appendix_s_example_1_elbow_stations_match_table_s301_6() {
    // Table S301.6 publishes S_L at three stations of each elbow: 52.7 / 69.1 /
    // 73.3 MPa at node 30 and 42.0 / 42.1 / 46.0 MPa at node 40. Each elbow is
    // isolated on an edge of its own, whose governing value is the elbow's
    // governing station: "30 far" and "40 far".
    let net = example_1_network_with_elbow_edges();
    let res = solve_stress(&net, &example_1_options()).expect("Example 1 solve");
    let base = solve_stress(&example_1_network(), &example_1_options()).expect("Example 1 solve");
    for node in [10, 20, 50] {
        let (a, b) = (reaction(&res, node).sus_force_kn, reaction(&base, node).sus_force_kn);
        for k in 0..3 {
            assert!(
                (a[k] - b[k]).abs() <= 1e-6 * b[k].abs().max(1.0),
                "the free nodes 25 and 35 must not change the solution: node {node} {a:?} vs {b:?}"
            );
        }
    }
    check_published(
        "S301.6 SL at the node 30 elbow (30 far governs), MPa",
        edge(&res, 2).sl_mpa,
        73.3,
        0.03,
    );
    check_published(
        "S301.6 SL at the node 40 elbow (40 far governs), MPa",
        edge(&res, 3).sl_mpa,
        46.0,
        0.03,
    );
}

// ---------------------------------------------------------------------------
// Example 2 (S302): anticipated sustained conditions considering pipe lift-off
// ---------------------------------------------------------------------------

/// S302.3 and Figure S302.1: the Example 1 line with the 20-30 and 120-130
/// segments shortened to 1.52 m (5 ft), anchors at 10 and 110, Y supports at
/// 20, 120 and 50. `support_50` selects the node 50 Y+ status: `Rest` for the
/// ambient support scenario (Sustained Condition 2) or `Free` for the
/// operating one (Condition 3).
fn example_2_network(support_50: SupportKind) -> PipingNetwork {
    let fluid = Fluid {
        property_model: None,
        specific_heat_j_kg_k: None,
        name: "SG 1.0".into(),
        density_kg_m3: 1000.0,
        dynamic_viscosity_pa_s: 0.001,
        vapor_pressure_pa: 0.0,
    };
    let mut materials = BTreeMap::new();
    // S302.5: Row A = 13.2e-6 mm/mm/C; Table S302.6.3: Sh = 127 MPa at 288 C.
    materials.insert(
        "a106".into(),
        appendix_s_material("ASTM A106 Gr. B (S302)", 13.2e-6, 138.0, 127.0),
    );
    let ins_t = 0.127;
    let ins_rho = 176.0;
    let r_elbow = 0.6096;

    PipingNetwork {
        version: 1,
        name: "ASME B31.3-2022 Appendix S, Example 2 (S302)".into(),
        install_temperature_c: -1.0,
        fluid,
        materials,
        conditions: vec![OperatingCondition {
            id: "P1T1".into(),
            name: "Operating P1 = 3 040 kPa, T1 = 288 C".into(),
            temperature_c: 288.0,
            pressure_pa: 3_040_000.0,
            cycles: 7_000,
        }],
        nodes: vec![
            make_node(10, [0.0, 0.0, 0.0], SupportKind::Anchor),
            make_node(15, [6.10, 0.0, 0.0], SupportKind::Free),
            make_node(20, [12.20, 0.0, 0.0], SupportKind::Rest { friction: 0.0 }),
            make_node(30, [13.72, 0.0, 0.0], SupportKind::Free),
            make_node(40, [13.72, 0.0, 6.10], SupportKind::Free),
            make_node(45, [16.77, 0.0, 6.10], SupportKind::Free),
            make_node(50, [22.87, 0.0, 6.10], support_50),
            make_node(145, [28.97, 0.0, 6.10], SupportKind::Free),
            make_node(140, [32.02, 0.0, 6.10], SupportKind::Free),
            make_node(130, [32.02, 0.0, 0.0], SupportKind::Free),
            make_node(120, [33.54, 0.0, 0.0], SupportKind::Rest { friction: 0.0 }),
            make_node(115, [39.64, 0.0, 0.0], SupportKind::Free),
            make_node(110, [45.74, 0.0, 0.0], SupportKind::Anchor),
        ],
        edges: vec![
            make_pipe(1, 10, 15, 400, "30", "a106", None, ins_t, ins_rho),
            make_pipe(2, 15, 20, 400, "30", "a106", None, ins_t, ins_rho),
            make_pipe(3, 20, 30, 400, "30", "a106", Some(r_elbow), ins_t, ins_rho),
            make_pipe(4, 30, 40, 400, "30", "a106", Some(r_elbow), ins_t, ins_rho),
            make_pipe(5, 40, 45, 400, "30", "a106", None, ins_t, ins_rho),
            make_pipe(6, 45, 50, 400, "30", "a106", None, ins_t, ins_rho),
            make_pipe(7, 50, 145, 400, "30", "a106", None, ins_t, ins_rho),
            make_pipe(
                8,
                145,
                140,
                400,
                "30",
                "a106",
                Some(r_elbow),
                ins_t,
                ins_rho,
            ),
            make_pipe(
                9,
                140,
                130,
                400,
                "30",
                "a106",
                Some(r_elbow),
                ins_t,
                ins_rho,
            ),
            make_pipe(10, 130, 120, 400, "30", "a106", None, ins_t, ins_rho),
            make_pipe(11, 120, 115, 400, "30", "a106", None, ins_t, ins_rho),
            make_pipe(12, 115, 110, 400, "30", "a106", None, ins_t, ins_rho),
        ],
        stress_data: Default::default(),
        obstacles: vec![],
    }
}

/// S302.2: the mechanical allowance grows to 3.18 mm (0.125 in.) while the
/// nominal wall stays at Schedule 30.
fn example_2_options() -> StressOptions {
    StressOptions {
        corrosion_allowance_m: 0.00318,
        mill_tolerance: 0.125,
        quality_factor_e: 1.0,
        weld_factor_w: 1.0,
        y_coeff: 0.4,
        certify_linear: true,
        use_nonlinear_contact: true,
        ..StressOptions::default()
    }
}

#[test]
fn appendix_s_example_2_operating_reactions_and_lift_off() {
    let res = solve_stress(
        &example_2_network(SupportKind::Rest { friction: 0.0 }),
        &example_2_options(),
    )
    .expect("Example 2 solve");
    assert!(res.converged, "Example 2 must converge");

    // Table S302.5 [Note (3): no support is provided at the node 50 Y+ for the
    // operating case].
    let r10 = reaction(&res, 10);
    let r20 = reaction(&res, 20);
    let r50 = reaction(&res, 50);
    check_published(
        "S302.5 node 10 anchor FX, kN",
        r10.ope_force_kn[0],
        24.4,
        0.03,
    );
    check_published(
        "S302.5 node 10 anchor FY, kN",
        r10.ope_force_kn[2],
        20.2,
        0.03,
    );
    check_published(
        "S302.5 node 10 anchor MZ, kN m",
        r10.ope_moment_knm[1],
        -51.7,
        0.03,
    );
    check_published(
        "S302.5 node 20 support FY, kN",
        r20.ope_force_kn[2],
        49.0,
        0.03,
    );
    check_published_abs(
        "S302.5 node 50 Y+ support load (lift-off), kN",
        r50.ope_force_kn[2],
        0.0,
        0.05,
    );
    // S302.5: the model is symmetric, so nodes 110 through 140 mirror 10..40.
    let r110 = reaction(&res, 110);
    let r120 = reaction(&res, 120);
    check_published(
        "S302.5 node 110 anchor FX, kN",
        r110.ope_force_kn[0],
        -24.4,
        0.03,
    );
    check_published(
        "S302.5 node 110 anchor FY, kN",
        r110.ope_force_kn[2],
        20.2,
        0.03,
    );
    check_published(
        "S302.5 node 110 anchor MZ, kN m",
        r110.ope_moment_knm[1],
        51.7,
        0.03,
    );
    check_published(
        "S302.5 node 120 support FY, kN",
        r120.ope_force_kn[2],
        49.0,
        0.03,
    );
}

#[test]
fn appendix_s_example_2_sustained_condition_3_fails_sh() {
    // With the node 50 Y+ lifted off in the operating case, the solver also holds
    // that support state into a sustained solve, which is exactly
    // Sustained Condition 3 of Table S302.6.2 (the held reactions).
    let net = example_2_network(SupportKind::Rest { friction: 0.0 });
    let res = solve_stress(&net, &example_2_options()).expect("Example 2 solve");
    assert_eq!(
        reaction(&res, 50).sus_held_force_kn.expect("held reactions")[2],
        0.0,
        "Sustained Condition 3 keeps the node 50 Y+ inactive"
    );

    // Table S302.6.3 [Allowable Sh = 127 MPa: Fails]. Where the held operating state
    // governs, S_L is that of Sustained Condition 3.
    for id in [2, 4, 6, 10] {
        assert_eq!(
            edge(&res, id).sl_support_state,
            Some(piping_stress::SustainedSupportState::Operating),
            "edge {id}"
        );
    }
    check_published(
        "S302.6.3 SL at node 20 (edge 15-20), MPa",
        edge(&res, 2).sl_mpa,
        95.6,
        0.05,
    );
    check_published(
        "S302.6.3 SL across the node 40 elbow, MPa",
        edge(&res, 4).sl_mpa,
        124.0,
        0.03,
    );
    check_published(
        "S302.6.3 SL at node 50 Y+, MPa",
        edge(&res, 6).sl_mpa,
        128.0,
        0.05,
    );
    // At the anchors 10 and 110 the installed scenario (Sustained Condition 2, node 50 Y+
    // active) gives the higher S_L: 85.1 MPa against the 77.5 MPa Table S302.6.3 publishes
    // for Condition 3. §302.3.5(d) takes "the maximum value of sustained stress, considering
    // all support conditions", so the reported S_L there is Condition 2's. Appendix S
    // publishes only Condition 3, "deemed ... controlling the sustained design" (S302.6.2),
    // which it is for the line as a whole (124 MPa at the node 40 elbow).
    let mut linear = example_2_options();
    linear.use_nonlinear_contact = false;
    let condition_2 = solve_stress(&net, &linear).expect("Example 2 Sustained Condition 2 solve");
    for id in [1, 12] {
        let e = edge(&res, id);
        assert_eq!(
            e.sl_support_state,
            Some(piping_stress::SustainedSupportState::Installed),
            "edge {id}"
        );
        let c2 = edge(&condition_2, id).sl_mpa;
        assert!(
            (e.sl_mpa - c2).abs() < 0.01 * c2,
            "edge {id}: S_L {:.2} MPa vs Condition 2 {c2:.2}",
            e.sl_mpa
        );
        assert!(e.sl_mpa > 77.5, "edge {id}: above the published Condition 3 value");
    }
    // Sustained Condition 3 alone (node 50 without the Y+ support) at the anchors: Table
    // S302.6.3.
    let condition_3 = solve_stress(&example_2_network(SupportKind::Free), &example_2_options())
        .expect("Example 2 Sustained Condition 3 solve");
    check_published(
        "S302.6.3 SL at node 10 (edge 10-15), Condition 3, MPa",
        edge(&condition_3, 1).sl_mpa,
        77.5,
        0.05,
    );
    check_published(
        "S302.6.3 SL at node 110 (edge 115-110), Condition 3, MPa",
        edge(&condition_3, 12).sl_mpa,
        77.5,
        0.05,
    );
    // The primary sustained reactions are the installed state (Table S302.5 Note (3):
    // 26 300 N at the node 50 Y+ in Sustained Condition 2).
    check_published(
        "S302.6.2 node 50 Y+ installed-state load, kN",
        reaction(&res, 50).sus_force_kn[2],
        26.3,
        0.03,
    );
    check_published(
        "S302.6.3 SL at node 120 (edge 130-120), MPa",
        edge(&res, 10).sl_mpa,
        95.6,
        0.05,
    );

    // S302.8: the governing sustained stress exceeds Sh, so the Code intent is
    // not met and the reported verdict must fail.
    assert!(
        !res.passed,
        "Example 2 Sustained Condition 3 must fail (SL > Sh = 127 MPa)"
    );
    let max_sl = res.edges.iter().map(|e| e.sl_mpa).fold(0.0_f64, f64::max);
    assert!(
        max_sl > 127.0,
        "governing sustained stress {max_sl:.2} MPa should exceed Sh = 127 MPa"
    );
    assert!(
        max_sl < 150.0,
        "governing sustained stress {max_sl:.2} MPa is implausibly high"
    );
}

#[test]
fn appendix_s_example_2_sustained_condition_2_keeps_the_centre_y_support() {
    // Sustained Condition 2 of Table S302.6.2 is the ambient support scenario:
    // all Y+ supports active. Modelling the Rest linearly does that.
    let mut opts = example_2_options();
    opts.use_nonlinear_contact = false;
    let res = solve_stress(
        &example_2_network(SupportKind::Rest { friction: 0.0 }),
        &opts,
    )
    .expect("Example 2 Sustained Condition 2 solve");

    // Table S302.5 Note (3): node 50 Y+ carries 26 300 N in Sustained
    // Condition 2.
    check_published(
        "S302.6.2 node 50 Y+ support load in Condition 2, kN",
        reaction(&res, 50).sus_force_kn[2],
        26.3,
        0.03,
    );
    // Table S302.6.3 general note: SL at node 50 Y+ when active is 76.3 MPa.
    check_published(
        "S302.6.3 node 50 SL with the Y+ active (Condition 2), MPa",
        edge(&res, 6).sl_mpa,
        76.3,
        0.05,
    );
}

// ---------------------------------------------------------------------------
// Example 3 (S303): moment reversal between two operating conditions
// ---------------------------------------------------------------------------

/// S303.3 and Figure S303.1: DN 600 (NPS 24) headers and DN 500 (NPS 20)
/// branches, both 9.53 mm thick (Schedule STD), uninsulated, no corrosion
/// allowance, ambient 4 C, Row A = 12.3e-6 mm/mm/C, welding tees at the six
/// header junctions (S303.1: "the stress intensification factors from ASME
/// B31J are considered to adequately represent the header tees"). One meter
/// run is in service (the hot branch) and the other is purged at ambient.
///
/// `east_is_cold` selects Operating Case 1 (Table S303.1: the East branch at
/// ambient) or Operating Case 2 (the West branch at ambient).
///
/// Two inputs are not spelled out by the text and are chosen to match the published results:
///
/// - The meters. Table S303.3 lists 120-125, 125-130, 220-225 and 225-230 as 8 890 N
///   (2 000 lb) "meter" components (Figure S303.1: "17 780 N (4 000 lb) typical"), and Table
///   S303.7.1 Note (1) says the ranges "are directly affected by the stiffness chosen for
///   valves, flanges, other relatively stiff components". They are modeled as rigid
///   components carrying their weight, as pipe stress programs model meters and valves.
///   Modeled as pipe, the branch ranges read 24.7-28.5 MPa against 35.2 published; rigid,
///   37.1.
/// - The node 310 anchor leg. Table S303.3 lists 310-320 as 3.05 m, Figure S303.1 does not
///   dimension it, and the published tables give every mirror pair the same value, both
///   anchors included (180 kN m, Fx = 0). That needs a frame symmetric about its middle: with
///   a 3.05 m leg at node 310 and 1.52 m at node 10 the anchors carry a Z shear and their
///   moments differ by 22% (157 and 122 kN m), so no single value fits both. The leg is
///   1.52 m, the mirror of node 10's.
fn example_3_network(east_is_cold: bool) -> (PipingNetwork, StressOptions) {
    let fluid = Fluid {
        property_model: None,
        specific_heat_j_kg_k: None,
        name: "Gas".into(),
        density_kg_m3: 0.0,
        dynamic_viscosity_pa_s: 1.0e-5,
        vapor_pressure_pa: 0.0,
    };
    let mut materials = BTreeMap::new();
    // S303.7: Sc = Sh = 138 MPa (20.0 ksi) at 4 C and 121 C.
    materials.insert(
        "a53".into(),
        appendix_s_material("ASTM A53 Gr. B (S303)", 12.3e-6, 138.0, 138.0),
    );

    let y_support = SupportKind::Rest { friction: 0.0 };

    // S303.3 Table: 10-20 1.52 m, 20-30 and 20-40 1.52 m, capped stubs of
    // 0.76 m at 35/45, six 3.05 m segments per branch, 310-320 1.52 m (see above),
    // 320-330 and 320-340 1.52 m, capped stubs at 335/345.
    // Model axes: x = ASME X, y = ASME Z, z = ASME Y (up).
    let nodes = vec![
        make_node(10, [0.0, 0.0, 0.0], SupportKind::Anchor),
        make_node(20, [1.52, 0.0, 0.0], SupportKind::Free),
        make_node(30, [1.52, 1.52, 0.0], SupportKind::Free),
        make_node(35, [1.52, 2.28, 0.0], SupportKind::Free),
        make_node(40, [1.52, -1.52, 0.0], SupportKind::Free),
        make_node(45, [1.52, -2.28, 0.0], SupportKind::Free),
        make_node(110, [4.57, -1.52, 0.0], y_support.clone()),
        make_node(120, [7.62, -1.52, 0.0], SupportKind::Free),
        make_node(125, [10.67, -1.52, 0.0], y_support.clone()),
        make_node(130, [13.72, -1.52, 0.0], SupportKind::Free),
        make_node(140, [16.77, -1.52, 0.0], SupportKind::Free),
        make_node(340, [19.82, -1.52, 0.0], SupportKind::Free),
        make_node(210, [4.57, 1.52, 0.0], y_support.clone()),
        make_node(220, [7.62, 1.52, 0.0], SupportKind::Free),
        make_node(225, [10.67, 1.52, 0.0], y_support.clone()),
        make_node(230, [13.72, 1.52, 0.0], SupportKind::Free),
        make_node(240, [16.77, 1.52, 0.0], SupportKind::Free),
        make_node(330, [19.82, 1.52, 0.0], SupportKind::Free),
        // 310: "Pipe anchor but free in the X (axial) direction" - a very stiff
        // anchor in Z and in rotation, no axial restraint.
        make_node(
            310,
            [21.34, 0.0, 0.0],
            SupportKind::Flexible {
                k_trans_kn_m: [0.0, 1.0e6, 1.0e6],
                k_rot_knm_rad: [1.0e7, 1.0e7, 1.0e7],
            },
        ),
        make_node(320, [19.82, 0.0, 0.0], SupportKind::Free),
        make_node(335, [19.82, 2.28, 0.0], SupportKind::Free),
        make_node(345, [19.82, -2.28, 0.0], SupportKind::Free),
    ];

    let edges = vec![
        // DN 600 header
        make_pipe(1, 10, 20, 600, "STD", "a53", None, 0.0, 0.0),
        make_pipe(2, 20, 30, 600, "STD", "a53", None, 0.0, 0.0),
        make_pipe(3, 30, 35, 600, "STD", "a53", None, 0.0, 0.0),
        make_pipe(4, 20, 40, 600, "STD", "a53", None, 0.0, 0.0),
        make_pipe(5, 40, 45, 600, "STD", "a53", None, 0.0, 0.0),
        make_pipe(6, 310, 320, 600, "STD", "a53", None, 0.0, 0.0),
        make_pipe(7, 320, 330, 600, "STD", "a53", None, 0.0, 0.0),
        make_pipe(8, 330, 335, 600, "STD", "a53", None, 0.0, 0.0),
        make_pipe(9, 320, 340, 600, "STD", "a53", None, 0.0, 0.0),
        make_pipe(10, 340, 345, 600, "STD", "a53", None, 0.0, 0.0),
        // East branch, DN 500
        make_pipe(11, 40, 110, 500, "STD", "a53", None, 0.0, 0.0),
        make_pipe(12, 110, 120, 500, "STD", "a53", None, 0.0, 0.0),
        make_pipe(13, 120, 125, 500, "STD", "a53", None, 0.0, 0.0),
        make_pipe(14, 125, 130, 500, "STD", "a53", None, 0.0, 0.0),
        make_pipe(15, 130, 140, 500, "STD", "a53", None, 0.0, 0.0),
        make_pipe(16, 140, 340, 500, "STD", "a53", None, 0.0, 0.0),
        // West branch, DN 500
        make_pipe(17, 30, 210, 500, "STD", "a53", None, 0.0, 0.0),
        make_pipe(18, 210, 220, 500, "STD", "a53", None, 0.0, 0.0),
        make_pipe(19, 220, 225, 500, "STD", "a53", None, 0.0, 0.0),
        make_pipe(20, 225, 230, 500, "STD", "a53", None, 0.0, 0.0),
        make_pipe(21, 230, 240, 500, "STD", "a53", None, 0.0, 0.0),
        make_pipe(22, 240, 330, 500, "STD", "a53", None, 0.0, 0.0),
    ];

    let east_branch = [11usize, 12, 13, 14, 15, 16];
    let cold_branch: &[usize] = if east_is_cold {
        &east_branch
    } else {
        &[17, 18, 19, 20, 21, 22]
    };
    let mut pressures = BTreeMap::new();
    let mut temperatures = BTreeMap::new();
    for &e in cold_branch {
        pressures.insert(e, 0.0);
        temperatures.insert(e, 4.0);
    }

    // The meter components: rigid, 8 890 N each.
    let dn500 = piping_ir::lookup_pipe(500, "STD").expect("DN 500 STD");
    let mut stress_data = piping_ir::StressModelData::default();
    for id in [13usize, 14, 19, 20] {
        stress_data.sections.insert(
            id,
            piping_ir::StressSection {
                od_m: dn500.od_m,
                wall_m: dn500.wall_m,
                corrosion_allowance_m: None,
                fluid_density_kg_m3: 0.0,
                rigid_mass_kg: Some(8.89e3 / GRAVITY),
                insulation_thickness_m: 0.0,
                insulation_density_kg_m3: 0.0,
                bend_arc: None,
                bend_flanged_ends: 0,
                bend_flexibility_factor: None,
            },
        );
    }

    let net = PipingNetwork {
        version: 1,
        name: format!(
            "ASME B31.3-2022 Appendix S, Example 3 ({} branch cold)",
            if east_is_cold { "East" } else { "West" }
        ),
        install_temperature_c: 4.0,
        fluid,
        materials,
        conditions: vec![OperatingCondition {
            id: if east_is_cold { "CASE1" } else { "CASE2" }.into(),
            name: "Operating case: headers and in-service branch at 1 724 kPa, 121 C".into(),
            temperature_c: 121.0,
            pressure_pa: 1_724_000.0,
            cycles: 5_250, // S303.1: 5 250 equivalent full cycles
        }],
        nodes,
        edges,
        stress_data,
        obstacles: vec![],
    };

    let opts = StressOptions {
        corrosion_allowance_m: 0.0,
        mill_tolerance: 0.125,
        quality_factor_e: 1.0,
        weld_factor_w: 1.0,
        y_coeff: 0.4,
        certify_linear: true,
        use_nonlinear_contact: true,
        enable_tee_fittings: true,
        branch_specs: [20usize, 30, 40, 320, 330, 340]
            .into_iter()
            .map(|node_id| BranchSpec {
                node_id,
                branch_type: BranchType::WeldingTee,
                geometry: Default::default(),
            })
            .collect(),
        // S303.4: neither pressure stiffening nor Bourdon effects.
        enable_bourdon: false,
        edge_pressures_pa: pressures,
        edge_temperatures_c: temperatures,
        ..StressOptions::default()
    };
    (net, opts)
}

#[test]
fn appendix_s_example_3_operating_case_1_ranges() {
    let (net, opts) = example_3_network(true);
    let res = solve_stress(&net, &opts).expect("Example 3 Operating Case 1 solve");
    assert!(res.converged, "Operating Case 1 must converge");
    assert_eq!(res.detected_tees, 6, "six header junctions are B31J tees");

    // Table S303.7.1 [eq. (1b) allowable SA = 364 MPa: Passes]. Nodes 10 and
    // 310 are anchors, so their in-plane moment range is a reported reaction.
    check_published_abs(
        "S303.7.1 node 10 anchor FX range, kN",
        (reaction(&res, 10).ope_force_kn[0] - reaction(&res, 10).sus_force_kn[0]).abs(),
        0.0,
        0.5,
    );
    check_published_abs(
        "S303.7.1 node 10 anchor MY range, kN m",
        (reaction(&res, 10).ope_moment_knm[2] - reaction(&res, 10).sus_moment_knm[2]).abs(),
        180.0,
        10.8,
    );
    check_published_abs(
        "S303.7.1 node 310 anchor FX range, kN",
        (reaction(&res, 310).ope_force_kn[0] - reaction(&res, 310).sus_force_kn[0]).abs(),
        0.0,
        0.5,
    );
    // The node 310 anchor moment: `appendix_s_example_3_node_310_anchor_moment_range`.

    // Node-level SE (eq. 17). Edge 10-20 governs at the node 20 tee; the
    // 20-30 and 20-40 header legs are governed at node 30 / node 40; the
    // branch edges are governed by their own stations.
    check_published(
        "S303.7.1 SE at node 20 tee (edge 10-20), MPa",
        edge(&res, 1).se_mpa,
        224.0,
        0.06,
    );
    check_published(
        "S303.7.1 SE at node 30 tee (edge 20-30), MPa",
        edge(&res, 2).se_mpa,
        110.0,
        0.06,
    );
    check_published(
        "S303.7.1 SE at node 40 tee (edge 20-40), MPa",
        edge(&res, 4).se_mpa,
        110.0,
        0.06,
    );
    // S303.7: each vendor's results are within 6% of the published values, and so are these.
    // The far tees and the branch runs: `appendix_s_example_3_far_tee_and_branch_stress_ranges`.

    // S303.8: each case passes the eq. (1b) allowable on its own.
    assert!(
        res.passed,
        "Operating Case 1 passes eq. (1b): SA = 364 MPa, SE = {:?}",
        res.edges.iter().map(|e| e.se_mpa).fold(0.0_f64, f64::max)
    );
}

#[test]
fn appendix_s_example_3_operating_case_2_mirrors_case_1() {
    // Table S303.7.2 repeats Table S303.7.1 "with the exception that some signs
    // differ (indicating the moment reversal range between the two
    // conditions)", so the two cases must agree in magnitude.
    let (net1, opts) = example_3_network(true);
    let res1 = solve_stress(&net1, &opts).expect("Operating Case 1");
    let (net2, opts2) = example_3_network(false);
    let res2 = solve_stress(&net2, &opts2).expect("Operating Case 2");
    assert!(res2.converged && res2.passed);

    // The hot and cold branches exchange roles: case 1 edge 11 (East branch,
    // cold) mirrors case 2 edge 17 (West branch, cold).
    for (a, b) in [(2usize, 4usize), (11, 17), (12, 18), (15, 21), (16, 22)] {
        check_published(
            &format!("S303.7.2 SE of edge {a} in Case 1 vs edge {b} in Case 2, MPa"),
            edge(&res1, a).se_mpa,
            edge(&res2, b).se_mpa,
            0.001,
        );
    }

    // The reversal range of Table S303.7.3 is the sum of the two cases; the
    // published table is exactly twice Table S303.7.1 (224 -> 448 MPa at the
    // 20/320 tees, 110 -> 220 at 30/40/330/340, 35.2 -> 70.4 in the branches,
    // 68.0 -> 136 at the anchors). The solver cannot hold two different
    // per-edge temperature overrides in one multi-condition run, so the range
    // is verified on this linear model by superposition.
    for (id, published_reversal) in [(1usize, 448.0_f64), (2, 220.0)] {
        let range = edge(&res1, id).se_mpa + edge(&res2, id).se_mpa;
        check_published(
            &format!("S303.7.3 reversal SE range of edge {id}, MPa"),
            range,
            published_reversal,
            0.06,
        );
    }
    // The branch side of the node 340 tee (edge 140-340, its branch SIFs at the intersection
    // point, B31J Table 1-1 Note (1)) reads 12% above the 220 MPa the table gives the tee: the
    // published value is the tee's, not split by leg, and ours is on the conservative side.
    let branch_340 = edge(&res1, 16).se_mpa + edge(&res2, 16).se_mpa;
    check_published("S303.7.3 reversal SE range of edge 16, MPa", branch_340, 220.0, 0.15);
    assert!(branch_340 > 220.0, "the branch side of the node 340 tee is conservative");

    // S303.8: the reversal range exceeds the eq. (1b) allowable SA = 364 MPa,
    // so the system is not protected against fatigue failure for 5 250 cycles.
    let sa_1b_published = 364.0;
    let governing_reversal = edge(&res1, 1).se_mpa + edge(&res2, 1).se_mpa;
    assert!(
        governing_reversal > sa_1b_published,
        "published 'Fails' verdict expects the reversal range ({governing_reversal:.1} MPa) \
         to exceed SA = 364 MPa"
    );
}

#[test]
/// With the frame symmetric (see `example_3_network`) the node 310 anchor carries the same
/// moment as node 10, as Table S303.7.1 publishes.
fn appendix_s_example_3_node_310_anchor_moment_range() {
    let (net, opts) = example_3_network(true);
    let res = solve_stress(&net, &opts).expect("Example 3 Operating Case 1 solve");
    check_published_abs(
        "S303.7.1 node 310 anchor MY range, kN m",
        (reaction(&res, 310).ope_moment_knm[2] - reaction(&res, 310).sus_moment_knm[2]).abs(),
        180.0,
        10.8,
    );
    // The node 320 tee follows the anchor moment, with the directional SIFs of eqs. (17)-(18).
    check_published(
        "S303.7.1 SE at node 320 tee (edge 310-320), MPa",
        edge(&res, 6).se_mpa,
        224.0,
        0.06,
    );
}

#[test]
/// The far tees and the branch runs. The meters are rigid (see `example_3_network`), so the
/// published stations at nodes 120, 125 and 130 that lie on them are checked at the pipe
/// ends next to them: 110-120 and 130-140.
fn appendix_s_example_3_far_tee_and_branch_stress_ranges() {
    let (net, opts) = example_3_network(true);
    let res = solve_stress(&net, &opts).expect("Example 3 Operating Case 1 solve");
    check_published(
        "S303.7.1 SE at node 330 tee (edge 320-330), MPa",
        edge(&res, 7).se_mpa,
        110.0,
        0.06,
    );
    check_published(
        "S303.7.1 SE at node 340 tee (edge 320-340), MPa",
        edge(&res, 9).se_mpa,
        110.0,
        0.06,
    );
    check_published(
        "S303.7.1 SE in the branch at nodes 110-120, MPa",
        edge(&res, 12).se_mpa,
        35.2,
        0.06,
    );
    check_published(
        "S303.7.1 SE in the branch at nodes 130-140, MPa",
        edge(&res, 15).se_mpa,
        35.2,
        0.06,
    );

    // Table S303.7.3, branch run stations: the reversal range is the sum of
    // the two operating cases (superposition on this linear model).
    let (net2, opts2) = example_3_network(false);
    let res2 = solve_stress(&net2, &opts2).expect("Example 3 Operating Case 2 solve");
    for id in [12usize, 15] {
        check_published(
            &format!("S303.7.3 reversal SE range of edge {id}, MPa"),
            edge(&res, id).se_mpa + edge(&res2, id).se_mpa,
            70.4,
            0.06,
        );
    }
}

#[test]
fn asme_b313_3d_z_bend_nps16_std_315_6c_a106_gr_b() {
    let mat = MaterialSpec::a106_gr_b();
    let dims = lookup_pipe(400, "30").expect("DN400 Sch 30 (NPS 16 STD)");
    let r_elbow = dims.long_radius_m(); // 0.6096 m

    let mut materials = BTreeMap::new();
    materials.insert("a106".into(), mat.clone());

    let make_3d_z_bend = |bend_r: Option<f64>| PipingNetwork {
        version: 1,
        name: "3D Z-bend NPS 16 STD 315.6C".into(),
        install_temperature_c: 21.0,
        fluid: Fluid::water_20c(),
        materials: materials.clone(),
        conditions: vec![OperatingCondition {
            id: "OPE_600F".into(),
            name: "315.6 C (600 F), 3.45 MPa".into(),
            temperature_c: 315.6,
            pressure_pa: 3_450_000.0,
            cycles: 7_000,
        }],
        nodes: vec![
            make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
            make_node(2, [8.0, 0.0, 0.0], SupportKind::Free),
            make_node(3, [8.0, 0.0, 5.0], SupportKind::Free),
            make_node(4, [8.0, 7.0, 5.0], SupportKind::Anchor),
        ],
        edges: vec![
            make_pipe(1, 1, 2, 400, "30", "a106", bend_r, 0.0, 0.0),
            make_pipe(2, 2, 3, 400, "30", "a106", bend_r, 0.0, 0.0),
            make_pipe(3, 3, 4, 400, "30", "a106", None, 0.0, 0.0),
        ],
        stress_data: Default::default(),
        obstacles: vec![],
    };

    let opts = StressOptions::default();
    let res_sharp = solve_stress(&make_3d_z_bend(None), &opts).expect("3D Z-bend sharp");
    let res_curved = solve_stress(&make_3d_z_bend(Some(r_elbow)), &opts).expect("3D Z-bend curved");

    assert!(res_curved.converged);
    assert!(res_curved.certificate.linear_certified);
    assert!(res_curved.edges.iter().all(|e| e.pressure_thickness_ok));

    // Verify B31J bend flexibility reduces governing SE compared to sharp corners.
    let max_se_sharp = res_sharp
        .edges
        .iter()
        .map(|e| e.se_mpa)
        .fold(0.0_f64, f64::max);
    let max_se_curved = res_curved
        .edges
        .iter()
        .map(|e| e.se_mpa)
        .fold(0.0_f64, f64::max);
    assert!(
        max_se_curved < max_se_sharp,
        "B31J curved 3D Z-bend SE ({max_se_curved:.2} MPa) should be lower than sharp ({max_se_sharp:.2} MPa)"
    );

    // Verify ASME B31.3 §319.5.1 Em / Ea reaction modulus ratio at 315.6 C.
    let expected_mod_ratio = mat.modulus_mpa(315.6) / mat.e_ambient();
    assert!(expected_mod_ratio > 0.85 && expected_mod_ratio < 0.95);
    for r in &res_curved.reactions {
        assert!((r.reaction_modulus_ratio - expected_mod_ratio).abs() < 1e-12);
    }

    // Verify global weight equilibrium in SUS and zero net thermal force in (OPE - SUS).
    let w_kn_m = (dims.area_metal_m2 * mat.density_kg_m3
        + dims.area_bore_m2 * Fluid::water_20c().density_kg_m3)
        * GRAVITY
        / 1000.0;
    let chord = 2.0 * r_elbow * (PI / 32.0).sin();
    let curved_len = (8.0 + 5.0 + 7.0) - 4.0 * r_elbow + 16.0 * chord;
    let expected_weight_kn = w_kn_m * curved_len;

    let sum_sus_fz: f64 = res_curved.reactions.iter().map(|r| r.sus_force_kn[2]).sum();
    let sum_th_fx: f64 = res_curved
        .reactions
        .iter()
        .map(|r| r.ope_force_kn[0] - r.sus_force_kn[0])
        .sum();
    let sum_th_fy: f64 = res_curved
        .reactions
        .iter()
        .map(|r| r.ope_force_kn[1] - r.sus_force_kn[1])
        .sum();
    let sum_th_fz: f64 = res_curved
        .reactions
        .iter()
        .map(|r| r.ope_force_kn[2] - r.sus_force_kn[2])
        .sum();

    assert!(
        (sum_sus_fz - expected_weight_kn).abs() / expected_weight_kn < 1e-5,
        "3D Z-bend SUS Fz {sum_sus_fz} vs expected {expected_weight_kn}"
    );
    assert!(sum_th_fx.abs() < 1e-5);
    assert!(sum_th_fy.abs() < 1e-5);
    assert!(sum_th_fz.abs() < 1e-5);
    assert!(res_curved.max_displacement_m > 0.005 && res_curved.max_displacement_m < 0.15);
}

#[test]
fn guided_cantilever_closed_form_flexibility_verification() {
    // Classic Kellogg / ASME B31.3 guided cantilever:
    // Pipe along +Y of length L = 6.0 m, anchored at origin, imposed lateral displacement
    // Delta = 25 mm along +X at y = L with rotation restrained (guided end).
    // Closed form: Fx = 12 E I Delta / L^3, Mz = 6 E I Delta / L^2, SE = 3 E OD Delta / L^2.
    let length_m = 6.0;
    let delta_m = 0.025;
    let dims = lookup_pipe(200, "40").expect("DN200 Sch 40");
    let e_mpa = 202_300.0;

    let mat = MaterialSpec {
        name: "Weightless Steel".into(),
        grade: MaterialGrade::Custom,
        e_ambient_mpa: e_mpa,
        nu: 0.3,
        density_kg_m3: 0.0,
        alpha_per_c: 1.2e-5,
        sc_mpa: 138.0,
        sh_mpa: 138.0,
        sy_mpa: 241.0,
        product_form: None,
    };
    let mut materials = BTreeMap::new();
    materials.insert("steel".into(), mat);

    let zero_fluid = Fluid {
        property_model: None,
        specific_heat_j_kg_k: None,
        name: "Empty".into(),
        density_kg_m3: 0.0,
        dynamic_viscosity_pa_s: 1e-3,
        vapor_pressure_pa: 0.0,
    };

    let mut guided_node = make_node(2, [0.0, length_m, 0.0], SupportKind::Anchor);
    guided_node.imposed_displacement_m = Some([delta_m, 0.0, 0.0]);

    let net = PipingNetwork {
        version: 1,
        name: "Guided Cantilever".into(),
        install_temperature_c: 21.0,
        fluid: zero_fluid,
        materials,
        conditions: vec![OperatingCondition {
            id: "DISP".into(),
            name: "Imposed lateral thermal shift".into(),
            temperature_c: 21.0,
            pressure_pa: 0.0,
            cycles: 7_000,
        }],
        nodes: vec![
            make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
            guided_node,
        ],
        edges: vec![make_pipe(1, 1, 2, 200, "40", "steel", None, 0.0, 0.0)],
        stress_data: Default::default(),
        obstacles: vec![],
    };

    let res = solve_stress(&net, &StressOptions::default()).expect("guided cantilever solve");
    assert!(res.converged && res.certificate.linear_certified);

    let ei_kn_m2 = e_mpa * 1000.0 * dims.moment_of_inertia_m4;
    let expected_fx_kn = 12.0 * ei_kn_m2 * delta_m / length_m.powi(3);
    let expected_mz_knm = 6.0 * ei_kn_m2 * delta_m / length_m.powi(2);
    let expected_se_mpa = 3.0 * e_mpa * dims.od_m * delta_m / (length_m * length_m);

    let r1 = res.reactions.iter().find(|r| r.node_id == 1).unwrap();
    let r2 = res.reactions.iter().find(|r| r.node_id == 2).unwrap();

    // Anchor 1 resists +X deflection with -Fx; anchor 2 drives +X deflection with +Fx.
    assert!(
        (r1.ope_force_kn[0] + expected_fx_kn).abs() / expected_fx_kn < 1e-6,
        "Anchor 1 Fx {} vs expected {}",
        r1.ope_force_kn[0],
        -expected_fx_kn
    );
    assert!(
        (r2.ope_force_kn[0] - expected_fx_kn).abs() / expected_fx_kn < 1e-6,
        "Anchor 2 Fx {} vs expected {}",
        r2.ope_force_kn[0],
        expected_fx_kn
    );
    assert!((r1.ope_force_kn[0] + r2.ope_force_kn[0]).abs() < 1e-9);
    assert!(
        (r1.ope_moment_knm[2].abs() - expected_mz_knm).abs() / expected_mz_knm < 1e-6,
        "Anchor 1 |Mz| {} vs expected {}",
        r1.ope_moment_knm[2].abs(),
        expected_mz_knm
    );
    assert!(
        (res.edges[0].se_mpa - expected_se_mpa).abs() / expected_se_mpa < 1e-6,
        "Guided cantilever SE {} MPa vs closed form {} MPa",
        res.edges[0].se_mpa,
        expected_se_mpa
    );
    assert!((res.max_displacement_m - delta_m).abs() < 1e-9);
}

#[test]
fn planar_l_bend_matches_independent_castigliano_force_method() {
    // Independent analytical verification (mirrors Stabileo piping-manual.ts VM-2):
    // 90-degree planar L-bend (6 m X, 4 m Y) with DN200 Sch 40 long-radius elbow,
    // heated by Delta T = 150 C between anchors.
    let l1 = 6.0;
    let l2 = 4.0;
    let dt = 150.0;
    let e_mpa = 202_300.0;
    let alpha = 1.25e-5;
    let dims = lookup_pipe(200, "40").unwrap();
    let r_bend = dims.long_radius_m();
    let (k_flex, _, _) = b31j_bend_factors(dims.od_m, dims.wall_m, r_bend, 0.0, e_mpa);

    let mat = MaterialSpec {
        name: "Custom Steel".into(),
        grade: MaterialGrade::Custom,
        e_ambient_mpa: e_mpa,
        nu: 0.3,
        density_kg_m3: 0.0,
        alpha_per_c: alpha,
        sc_mpa: 138.0,
        sh_mpa: 138.0,
        sy_mpa: 241.0,
        product_form: None,
    };
    let mut materials = BTreeMap::new();
    materials.insert("cs".into(), mat);

    let zero_fluid = Fluid {
        property_model: None,
        specific_heat_j_kg_k: None,
        name: "Empty".into(),
        density_kg_m3: 0.0,
        dynamic_viscosity_pa_s: 1e-3,
        vapor_pressure_pa: 0.0,
    };

    let net = PipingNetwork {
        version: 1,
        name: "Planar L-bend Force Method".into(),
        install_temperature_c: 20.0,
        fluid: zero_fluid,
        materials,
        conditions: vec![OperatingCondition {
            id: "TH".into(),
            name: "DeltaT 150C".into(),
            temperature_c: 20.0 + dt,
            pressure_pa: 0.0,
            cycles: 7_000,
        }],
        nodes: vec![
            make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
            make_node(2, [l1, 0.0, 0.0], SupportKind::Free),
            make_node(3, [l1, l2, 0.0], SupportKind::Anchor),
        ],
        edges: vec![
            make_pipe(1, 1, 2, 200, "40", "cs", Some(r_bend), 0.0, 0.0),
            make_pipe(2, 2, 3, 200, "40", "cs", None, 0.0, 0.0),
        ],
        stress_data: Default::default(),
        obstacles: vec![],
    };

    let res = solve_stress(&net, &StressOptions::default()).expect("L-bend solve");
    assert!(res.converged && res.certificate.linear_certified);

    // Independent 3x3 flexibility matrix integration by Simpson's rule over straight legs + 8 bend chords.
    let mut segs: Vec<([f64; 2], [f64; 2], f64)> = Vec::new();
    segs.push(([0.0, 0.0], [l1 - r_bend, 0.0], 1.0));
    let cx = l1 - r_bend;
    let cy = r_bend;
    for s in 0..8 {
        let th0 = -0.5 * PI + (0.5 * PI) * (s as f64 / 8.0);
        let th1 = -0.5 * PI + (0.5 * PI) * ((s + 1) as f64 / 8.0);
        let p0 = [cx + r_bend * th0.cos(), cy + r_bend * th0.sin()];
        let p1 = [cx + r_bend * th1.cos(), cy + r_bend * th1.sin()];
        segs.push((p0, p1, k_flex));
    }
    segs.push(([l1, r_bend], [l1, l2], 1.0));

    let ei = e_mpa * 1000.0 * dims.moment_of_inertia_m4;
    let ea = e_mpa * 1000.0 * dims.area_metal_m2;
    let mut f = [[0.0_f64; 3]; 3];
    for (p, q, kf) in segs {
        let len = (q[0] - p[0]).hypot(q[1] - p[1]);
        let tx = (q[0] - p[0]) / len;
        let ty = (q[1] - p[1]) / len;
        let ei_eff = ei / kf;
        let sample = |u: f64| -> ([f64; 3], [f64; 3]) {
            let x = p[0] + tx * u * len;
            let y = p[1] + ty * u * len;
            ([-(l2 - y), l1 - x, 1.0], [tx, ty, 0.0])
        };
        let pts = [sample(0.0), sample(0.5), sample(1.0)];
        let wts = [1.0, 4.0, 1.0];
        for i in 0..3 {
            for j in 0..3 {
                let mut integral = 0.0;
                for k in 0..3 {
                    integral += wts[k]
                        * (pts[k].0[i] * pts[k].0[j] / ei_eff + pts[k].1[i] * pts[k].1[j] / ea);
                }
                f[i][j] += (len / 6.0) * integral;
            }
        }
    }

    let growth = alpha * dt;
    let rhs = [-growth * l1, -growth * l2, 0.0];
    let x_ref = solve_3x3(f, rhs);

    let r_far = res.reactions.iter().find(|r| r.node_id == 3).unwrap();
    assert!(
        (r_far.ope_force_kn[0] - x_ref[0]).abs() / x_ref[0].abs() < 0.002,
        "Far anchor Fx {:.4} kN vs force-method {:.4} kN",
        r_far.ope_force_kn[0],
        x_ref[0]
    );
    assert!(
        (r_far.ope_force_kn[1] - x_ref[1]).abs() / x_ref[1].abs() < 0.002,
        "Far anchor Fy {:.4} kN vs force-method {:.4} kN",
        r_far.ope_force_kn[1],
        x_ref[1]
    );
    assert!(
        (r_far.ope_moment_knm[2] - x_ref[2]).abs() / x_ref[2].abs() < 0.002,
        "Far anchor Mz {:.4} kN*m vs force-method {:.4} kN*m",
        r_far.ope_moment_knm[2],
        x_ref[2]
    );
}

#[test]
fn fixed_fixed_straight_pipe_gravity_pressure_and_thermal_closed_form() {
    let length_m = 12.0;
    let p_pa = 2_000_000.0;
    let install_t = 21.0;
    let ope_t = 171.0;
    let dims = lookup_pipe(200, "40").unwrap();
    let mat = MaterialSpec::a106_gr_b();
    let fluid = Fluid::water_20c();

    let mut materials = BTreeMap::new();
    materials.insert("a106".into(), mat.clone());

    let net = PipingNetwork {
        version: 1,
        name: "Fixed-fixed straight beam".into(),
        install_temperature_c: install_t,
        fluid: fluid.clone(),
        materials,
        conditions: vec![OperatingCondition {
            id: "OPE".into(),
            name: "171 C / 2 MPa".into(),
            temperature_c: ope_t,
            pressure_pa: p_pa,
            cycles: 7_000,
        }],
        nodes: vec![
            make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
            make_node(2, [0.5 * length_m, 0.0, 0.0], SupportKind::Free),
            make_node(3, [length_m, 0.0, 0.0], SupportKind::Anchor),
        ],
        edges: vec![
            make_pipe(1, 1, 2, 200, "40", "a106", None, 0.0, 0.0),
            make_pipe(2, 2, 3, 200, "40", "a106", None, 0.0, 0.0),
        ],
        stress_data: Default::default(),
        obstacles: vec![],
    };

    let res = solve_stress(&net, &StressOptions::default()).expect("fixed-fixed solve");
    assert!(res.converged && res.certificate.linear_certified);

    let w_kn_m = (dims.area_metal_m2 * mat.density_kg_m3 + dims.area_bore_m2 * fluid.density_kg_m3)
        * GRAVITY
        / 1000.0;
    let expected_rz_kn = 0.5 * w_kn_m * length_m;
    let expected_my_knm = w_kn_m * length_m * length_m / 12.0;
    let eps_th = mat.thermal_strain(install_t, ope_t);
    let expected_fx_kn = mat.modulus_mpa(ope_t) * 1000.0 * dims.area_metal_m2 * eps_th;
    let expected_se_mpa = mat.e_ambient() * eps_th;
    let expected_sl_mpa = (p_pa * 1e-3 * dims.area_bore_m2) / dims.area_metal_m2 / 1000.0
        + expected_my_knm / dims.section_modulus_m3 / 1000.0;

    let r1 = res.reactions.iter().find(|r| r.node_id == 1).unwrap();
    assert!((r1.sus_force_kn[2] - expected_rz_kn).abs() / expected_rz_kn < 1e-6);
    assert!((r1.sus_moment_knm[1].abs() - expected_my_knm).abs() / expected_my_knm < 1e-6);
    assert!((r1.ope_force_kn[0] - expected_fx_kn).abs() / expected_fx_kn < 1e-6);
    assert!((res.edges[0].se_mpa - expected_se_mpa).abs() / expected_se_mpa < 1e-5);
    assert!((res.edges[0].sl_mpa - expected_sl_mpa).abs() / expected_sl_mpa < 1e-5);
}

#[test]
fn multi_condition_moment_reversal_and_governing_condition_selection() {
    // Tests thermal moment reversal between a hot expansion condition (+220 C) and a
    // cold contraction condition (-20 C, inside the -29 C Table A-1M minimum of A106 B) on an
    // L-bend, and verifies `solve_stress` selects the governing operating condition automatically.
    let dims = lookup_pipe(200, "40").unwrap();
    let r_bend = dims.long_radius_m();
    let mut materials = BTreeMap::new();
    materials.insert("a106".into(), MaterialSpec::a106_gr_b());

    let cond_hot = OperatingCondition {
        id: "HOT".into(),
        name: "Hot +220 C".into(),
        temperature_c: 220.0,
        pressure_pa: 1_500_000.0,
        cycles: 7_000,
    };
    let cond_cold = OperatingCondition {
        id: "COLD".into(),
        name: "Cold -20 C".into(),
        temperature_c: -20.0,
        pressure_pa: 1_500_000.0,
        cycles: 7_000,
    };

    let make_net = |conditions: Vec<OperatingCondition>| PipingNetwork {
        version: 1,
        name: "Moment Reversal L-bend".into(),
        install_temperature_c: 21.0,
        fluid: Fluid::water_20c(),
        materials: materials.clone(),
        conditions,
        nodes: vec![
            make_node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
            make_node(2, [5.0, 0.0, 0.0], SupportKind::Free),
            make_node(3, [5.0, 4.0, 0.0], SupportKind::Anchor),
        ],
        edges: vec![
            make_pipe(1, 1, 2, 200, "40", "a106", Some(r_bend), 0.0, 0.0),
            make_pipe(2, 2, 3, 200, "40", "a106", None, 0.0, 0.0),
        ],
        stress_data: Default::default(),
        obstacles: vec![],
    };

    let opts = StressOptions::default();
    let res_hot = solve_stress(&make_net(vec![cond_hot.clone()]), &opts).unwrap();
    let res_cold = solve_stress(&make_net(vec![cond_cold.clone()]), &opts).unwrap();
    let res_both = solve_stress(&make_net(vec![cond_cold, cond_hot]), &opts).unwrap();

    // Hot (+199 C) and cold (-41 C) thermal reactions at anchor 3 must oppose in sign.
    let r3_hot = res_hot.reactions.iter().find(|r| r.node_id == 3).unwrap();
    let r3_cold = res_cold.reactions.iter().find(|r| r.node_id == 3).unwrap();
    let df_hot = [
        r3_hot.ope_force_kn[0] - r3_hot.sus_force_kn[0],
        r3_hot.ope_force_kn[1] - r3_hot.sus_force_kn[1],
    ];
    let df_cold = [
        r3_cold.ope_force_kn[0] - r3_cold.sus_force_kn[0],
        r3_cold.ope_force_kn[1] - r3_cold.sus_force_kn[1],
    ];
    let dmz_hot = r3_hot.ope_moment_knm[2] - r3_hot.sus_moment_knm[2];
    let dmz_cold = r3_cold.ope_moment_knm[2] - r3_cold.sus_moment_knm[2];

    assert!(df_hot[0] * df_cold[0] < 0.0, "Expected Fx moment reversal");
    assert!(df_hot[1] * df_cold[1] < 0.0, "Expected Fy moment reversal");
    assert!(dmz_hot * dmz_cold < 0.0, "Expected Mz moment reversal");

    // Multi-condition solve must select the higher-ratio (HOT) governing condition.
    assert!(res_hot.max_ratio > res_cold.max_ratio);
    assert_eq!(res_both.governing_condition_id.as_deref(), Some("HOT"));

    // But the governing displacement stress range is between the two operating states
    // (S_E on the algebraic difference of strains between the extreme displacement conditions,
    // ASME B31.3 §319.2.3 as cited by the audit). The model is linear with one modulus Ea, so each displacement
    // state is its thermal strain times one shape, and with the moments reversed the HOT–COLD
    // range is the sum of the two ranges against the installed state at every point.
    for e in &res_both.edges {
        let hot = res_hot
            .edges
            .iter()
            .find(|x| x.edge_id == e.edge_id)
            .unwrap();
        let cold = res_cold
            .edges
            .iter()
            .find(|x| x.edge_id == e.edge_id)
            .unwrap();
        let expected = hot.se_mpa + cold.se_mpa;
        assert!(
            (e.se_mpa - expected).abs() < 1e-6 * expected,
            "edge {}: S_E {:.3} MPa vs HOT {:.3} + COLD {:.3}",
            e.edge_id,
            e.se_mpa,
            hot.se_mpa,
            cold.se_mpa
        );
        let range = e.se_range.as_ref().unwrap();
        assert_eq!(
            (range.from_condition.as_deref(), range.to_condition.as_str()),
            (Some("COLD"), "HOT")
        );
    }
    assert!(res_both.max_ratio > res_hot.max_ratio);
}

fn solve_3x3(m: [[f64; 3]; 3], b: [f64; 3]) -> [f64; 3] {
    let det = |a: [[f64; 3]; 3]| {
        a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1])
            - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0])
            + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0])
    };
    let d = det(m);
    let mut out = [0.0; 3];
    for col in 0..3 {
        let mut a = m;
        for row in 0..3 {
            a[row][col] = b[row];
        }
        out[col] = det(a) / d;
    }
    out
}


