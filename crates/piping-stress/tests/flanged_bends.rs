//! ASME B31J-2017 Table 1-1 Note (2): "Where flanges or other rigid components are attached
//! to one or both ends, the in-plane and out-of-plane values of k and i shall be multiplied
//! by the factor c from Figure 1-5, entering with the computed h." Figure 1-5 gives
//! c = h^(1/6) with one end flanged and c = h^(1/3) with both, and Note (2) is cited by
//! items 1.1 (bends and elbows) and 1.2 (closely spaced miters).
//!
//! The compiler treats a bend end as flanged when the straight pipe between its tangent
//! point and a valve or pump edge is no longer than 0.1·D^1.4/T^0.4, the length within which
//! B31J calls a rigid component adjacent to a branch connection (paragraph under Table 1-1
//! Note (7)). `StressOptions::flanged_bend_ends` overrides the count per bend.

use std::collections::BTreeMap;

use piping_ir::{
    lookup_pipe, EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingEdge,
    PipingNetwork, PipingNode, SupportKind,
};
use piping_stress::tees::bend_factors;
use piping_stress::{solve_stress, StressOptions, StressResult};

const DN: u32 = 150;
const SCH: &str = "40";
/// Long-radius elbow, 1.5 x NPS 6 = 9 in.
const R: f64 = 0.2286;
const PRESSURE_PA: f64 = 1_000_000.0;
/// Edge carrying `bend_radius_m`: the bend sits at its `to` node.
const BEND_EDGE: usize = 3;

fn node(id: usize, p: [f64; 3], support: SupportKind) -> PipingNode {
    PipingNode {
        id,
        name: None,
        position: p,
        hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
        support,
        imposed_displacement_m: None,
        external_load_kn: None,
    }
}

fn pipe(id: usize, from: usize, to: usize, bend: bool) -> PipingEdge {
    PipingEdge {
        hydraulic_data: Default::default(),
        id,
        name: None,
        from,
        to,
        kind: EdgeKind::Pipe {
            dn: DN,
            schedule: SCH.into(),
            roughness_m: 4.5e-5,
            minor_loss_k: 0.0,
            bend_radius_m: bend.then_some(R),
            insulation_thickness_m: 0.0,
            insulation_density_kg_m3: 0.0,
        },
        material: "a106".into(),
    }
}

fn valve(id: usize, from: usize, to: usize) -> PipingEdge {
    PipingEdge {
        hydraulic_data: Default::default(),
        id,
        name: None,
        from,
        to,
        kind: EdgeKind::Valve {
            dn: DN,
            schedule: SCH.into(),
            minor_loss_k: 0.0,
            open: true,
            mass_kg: 60.0,
            control: None,
        },
        material: "a106".into(),
    }
}

/// Anchor (1) - 2 m pipe - (2) - valve 0.4 m - (3) - straight `gap_in` past the tangent -
/// corner (4) - straight `gap_out` past the tangent - (5) - valve 0.4 m - (6) - 2 m pipe -
/// anchor (7). A valve is only placed on a side when `valve_in` / `valve_out` is set; otherwise
/// that side is plain pipe. The 90 deg elbow at node 4 is carried by edge 3 (3 -> 4).
fn elbow_between(valve_in: bool, valve_out: bool, gap_in: f64, gap_out: f64) -> PipingNetwork {
    let mut materials = BTreeMap::new();
    materials.insert("a106".into(), MaterialSpec::a106_gr_b());
    let x3 = 2.4;
    let x4 = x3 + R + gap_in;
    let y5 = R + gap_out;
    let nodes = vec![
        node(1, [0.0, 0.0, 0.0], SupportKind::Anchor),
        node(2, [2.0, 0.0, 0.0], SupportKind::Free),
        node(3, [x3, 0.0, 0.0], SupportKind::Free),
        node(4, [x4, 0.0, 0.0], SupportKind::Free),
        node(5, [x4, y5, 0.0], SupportKind::Free),
        node(6, [x4, y5 + 0.4, 0.0], SupportKind::Free),
        node(7, [x4, y5 + 2.4, 0.0], SupportKind::Anchor),
    ];
    let edges = vec![
        pipe(1, 1, 2, false),
        if valve_in {
            valve(2, 2, 3)
        } else {
            pipe(2, 2, 3, false)
        },
        pipe(BEND_EDGE, 3, 4, true),
        pipe(4, 4, 5, false),
        if valve_out {
            valve(5, 5, 6)
        } else {
            pipe(5, 5, 6, false)
        },
        pipe(6, 6, 7, false),
    ];
    PipingNetwork {
        version: 1,
        name: "elbow next to valves".into(),
        install_temperature_c: 21.0,
        fluid: Fluid::water_20c(),
        materials,
        conditions: vec![OperatingCondition {
            id: "HOT".into(),
            name: "HOT".into(),
            temperature_c: 200.0,
            pressure_pa: PRESSURE_PA,
            cycles: 7_000,
        }],
        nodes,
        edges,
        obstacles: vec![],
        stress_data: Default::default(),
    }
}

fn linear() -> StressOptions {
    StressOptions {
        use_nonlinear_contact: false,
        ..StressOptions::default()
    }
}

fn solve(net: &PipingNetwork, opts: &StressOptions) -> StressResult {
    let res = solve_stress(net, opts).expect("solve");
    assert!(res.converged, "{:?}", res.warnings);
    res
}

/// Expected `(k, i_i, i_o)` from `tees::bend_factors` with `flanged` rigid ends, at the same
/// pressure and ambient modulus the compiler uses.
fn expected(flanged: u8) -> (f64, f64, f64) {
    let d = lookup_pipe(DN, SCH).unwrap();
    let e = MaterialSpec::a106_gr_b().e_ambient();
    let b = bend_factors(d.od_m, d.wall_m, R, PRESSURE_PA / 1000.0, e, flanged).unwrap();
    (b.k, b.i_in, b.i_out)
}

fn assert_bend(res: &StressResult, flanged: u8) {
    let e = res.edges.iter().find(|e| e.edge_id == BEND_EDGE).unwrap();
    let (k, ii, io) = expected(flanged);
    let close = |a: f64, b: f64| (a - b).abs() <= 1e-9 * b;
    for (what, got, want) in [
        ("k", e.flexibility_factor_k, k),
        ("i_i", e.sif_in_plane, ii),
        ("i_o", e.sif_out_plane, io),
    ] {
        piping_vv::record(
            env!("CARGO_CRATE_NAME"),
            &format!("{what} of the elbow with {flanged} flanged end(s)"),
            want,
            got,
            piping_vv::Tol::Rel(1e-9),
            close(got, want),
        );
    }
    assert!(
        close(e.flexibility_factor_k, k) && close(e.sif_in_plane, ii) && close(e.sif_out_plane, io),
        "{flanged} flanged end(s): k, i_i, i_o = {:.4}, {:.4}, {:.4}, expected {k:.4}, {ii:.4}, {io:.4}",
        e.flexibility_factor_k,
        e.sif_in_plane,
        e.sif_out_plane
    );
}

fn flanged_warning(res: &StressResult) -> Option<&String> {
    res.warnings.iter().find(|w| w.contains("Note (2)"))
}

/// The 6 in Sch 40 long-radius elbow (h = 0.250) is a case where c matters: c = 0.794 one
/// end, 0.630 both, so the flanged and plain factors differ well beyond the comparison tolerance.
#[test]
fn flanged_end_factor_is_material_for_this_elbow() {
    let (k0, i0, _) = expected(0);
    let (k1, i1, _) = expected(1);
    let (k2, i2, _) = expected(2);
    assert!(k1 < 0.8 * k0 && i1 < 0.8 * i0);
    assert!(k2 < 0.65 * k0 && i2 < 0.65 * i0);
}

#[test]
fn elbow_welded_to_a_valve_on_one_end_takes_c_for_one_flanged_end() {
    let res = solve(&elbow_between(false, true, 0.005, 0.005), &linear());
    assert_bend(&res, 1);
    let w = flanged_warning(&res).expect("a warning names the flanged bend");
    assert!(w.contains("edge 3") && w.contains("node 4"), "{w}");
}

#[test]
fn elbow_between_two_valves_takes_c_for_two_flanged_ends() {
    let res = solve(&elbow_between(true, true, 0.005, 0.005), &linear());
    assert_bend(&res, 2);
}

/// The valve on the incoming side counts the same as one on the outgoing side.
#[test]
fn valve_on_the_incoming_leg_also_counts() {
    let res = solve(&elbow_between(true, false, 0.005, 0.005), &linear());
    assert_bend(&res, 1);
}

/// For DN 150 Sch 40, 0.1·D^1.4/T^0.4 = 0.0562 m (D = 0.1612 m, T = 7.11 mm). A valve 0.10 m
/// past the tangent point is not attached to the bend.
#[test]
fn valve_beyond_the_adjacency_length_does_not_flange_the_bend() {
    let res = solve(&elbow_between(true, true, 0.10, 0.10), &linear());
    assert_bend(&res, 0);
    assert!(flanged_warning(&res).is_none(), "{:?}", res.warnings);
}

#[test]
fn plain_elbow_keeps_the_unflanged_factors() {
    let res = solve(&elbow_between(false, false, 0.005, 0.005), &linear());
    assert_bend(&res, 0);
    assert!(flanged_warning(&res).is_none(), "{:?}", res.warnings);
}

/// A flanged bend is stiffer: the flanged elbow pushes harder on the anchors than the plain one
/// with the same geometry and loads.
#[test]
fn flanged_bend_raises_the_anchor_reactions() {
    let plain = solve(
        &elbow_between(true, true, 0.005, 0.005),
        &StressOptions {
            flanged_bend_ends: BTreeMap::from([(BEND_EDGE, 0)]),
            ..linear()
        },
    );
    let flanged = solve(&elbow_between(true, true, 0.005, 0.005), &linear());
    assert_bend(&plain, 0);
    let fx = |r: &StressResult| {
        let a = r.reactions.iter().find(|s| s.node_id == 1).unwrap();
        a.ope_force_kn[0].abs()
    };
    assert!(
        fx(&flanged) > 1.05 * fx(&plain),
        "{} vs {}",
        fx(&flanged),
        fx(&plain)
    );
}

/// `StressOptions::flanged_bend_ends` sets the count per bend, as CAESAR II's bend "Type"
/// input does: it can declare a flange the detector does not see, or remove one it does.
#[test]
fn explicit_flanged_end_count_overrides_detection() {
    let far = elbow_between(false, false, 0.10, 0.10);
    let declared = StressOptions {
        flanged_bend_ends: BTreeMap::from([(BEND_EDGE, 2)]),
        ..linear()
    };
    let res = solve(&far, &declared);
    assert_bend(&res, 2);
    assert!(flanged_warning(&res).is_some(), "{:?}", res.warnings);
}

/// The edge result names the bend as the source of its SIFs, with its flanged ends.
#[test]
fn the_bend_is_reported_as_the_sif_source_with_its_flanged_ends() {
    for (valve_in, valve_out, n) in [(false, false, 0), (false, true, 1), (true, true, 2)] {
        let res = solve(&elbow_between(valve_in, valve_out, 0.005, 0.005), &linear());
        let e = res.edges.iter().find(|e| e.edge_id == BEND_EDGE).unwrap();
        assert_eq!(e.sif_source, piping_stress::SifSource::Bend { flanged_ends: n });
    }
}

fn with_count(edge: usize, count: u8) -> StressOptions {
    StressOptions {
        flanged_bend_ends: BTreeMap::from([(edge, count)]),
        ..linear()
    }
}

fn section(count: u8) -> piping_ir::StressSection {
    let pipe = lookup_pipe(DN, SCH).unwrap();
    serde_json::from_value(serde_json::json!({
        "odM": pipe.od_m, "wallM": pipe.wall_m, "fluidDensityKgM3": 998.0,
        "bendFlangedEnds": count
    }))
    .unwrap()
}

fn rejected(net: &PipingNetwork, opts: &StressOptions, parts: &[&str]) {
    let error = solve_stress(net, opts).expect_err("invalid flange declaration");
    for part in parts {
        assert!(error.contains(part), "{error} should identify {part}");
    }
}

#[test]
fn flange_counts_must_fit_the_bend_and_identify_a_modeled_edge() {
    let mut net = elbow_between(false, false, 0.10, 0.10);
    for n in [3, 255] {
        rejected(
            &net,
            &with_count(BEND_EDGE, n),
            &["flangedBendEnds", "E3", "0, 1 or 2"],
        );
    }
    rejected(
        &net,
        &with_count(7, 1),
        &["flangedBendEnds", "unknown edge E7"],
    );
    rejected(
        &net,
        &with_count(2, 0),
        &["flangedBendEnds", "E2", "modeled bend"],
    );
    net.stress_data.sections.insert(2, section(1));
    rejected(&net, &linear(), &["bendFlangedEnds", "E2", "modeled bend"]);
    net.stress_data.sections.insert(2, section(0));
    assert_bend(&solve(&net, &linear()), 0);
    // A radius can be present but discarded. The ordinary review stays available.
    net.nodes[3].support = SupportKind::Anchor;
    assert_eq!(solve(&net, &linear()).ignored_bend_nodes, [4].into());
    rejected(
        &net,
        &with_count(BEND_EDGE, 1),
        &["flangedBendEnds", "E3", "modeled bend"],
    );
}

#[test]
fn generated_bend_keeps_the_option_unless_a_positive_section_disagrees() {
    let mut net = elbow_between(false, false, 0.10, 0.10);
    net.stress_data.sections.insert(BEND_EDGE, section(0));
    assert_bend(&solve(&net, &with_count(BEND_EDGE, 2)), 2);
    net.stress_data.sections.insert(BEND_EDGE, section(1));
    assert_bend(&solve(&net, &linear()), 1);
    assert_bend(&solve(&net, &with_count(BEND_EDGE, 1)), 1);
    for n in [0, 2] {
        rejected(
            &net,
            &with_count(BEND_EDGE, n),
            &["flangedBendEnds", "E3", "conflicts", "bendFlangedEnds"],
        );
    }
    net.stress_data.sections.insert(BEND_EDGE, section(3));
    rejected(&net, &linear(), &["bendFlangedEnds", "E3", "0, 1 or 2"]);
}

#[test]
fn imported_bend_chord_uses_only_its_section() {
    let mut net = elbow_between(false, false, 0.01, 0.01);
    net.edges[2] = pipe(BEND_EDGE, 3, 4, false);
    for n in [0, 1, 2, 3] {
        let mut chord = section(n);
        chord.bend_arc = Some(piping_ir::StressBendArc {
            radius_m: R,
            normal: [0., 0., 1.],
            angle_rad: None,
        });
        net.stress_data.sections.insert(BEND_EDGE, chord);
        if n == 3 {
            rejected(&net, &linear(), &["bendFlangedEnds", "E3", "0, 1 or 2"]);
            continue;
        }
        assert_bend(&solve(&net, &linear()), n);
        assert_bend(&solve(&net, &with_count(BEND_EDGE, n)), n);
        rejected(
            &net,
            &with_count(BEND_EDGE, (n + 1) % 3),
            &["E3", "conflicts", "bendFlangedEnds"],
        );
    }
}
