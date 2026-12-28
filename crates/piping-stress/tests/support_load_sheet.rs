//! Hand-checkable cases of the support load sheet (`piping_stress::support_loads`).

use piping_ir::{
    lookup_pipe, units::GRAVITY, EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, NodeId,
    OperatingCondition, PipingEdge, PipingNetwork, PipingNode, SupportKind,
};
use piping_stress::occasional::{solve_occasional, OccasionalLoadCase};
use piping_stress::support_loads::{
    stabileo_fragment, support_load_envelope, support_load_sheet, OccasionalKind, SheetOccasionalCase, SupportLoadSheet,
    SeatState, SupportLoadSheetOptions,
};
use piping_stress::{solve_stress, StressOptions};

const DN: u32 = 200;
const SCHEDULE: &str = "40";
const MATERIAL: &str = "a106";
const INSTALL_C: f64 = 21.0;

fn fluid(density: f64) -> Fluid {
    Fluid {
        name: "Process".into(),
        density_kg_m3: density,
        ..Fluid::water_20c()
    }
}

/// Weight per metre (kN/m) of the catalog pipe with contents of `density`.
fn q(net: &PipingNetwork, density: f64) -> f64 {
    let dims = lookup_pipe(DN, SCHEDULE).unwrap();
    (net.materials[MATERIAL].density_kg_m3 * dims.area_metal_m2 + density * dims.area_bore_m2)
        * GRAVITY
        / 1000.0
}

fn network(
    points: &[[f64; 3]],
    supports: Vec<SupportKind>,
    hot_c: f64,
    density: f64,
) -> PipingNetwork {
    let nodes = points
        .iter()
        .zip(supports)
        .enumerate()
        .map(|(i, (&position, support))| PipingNode {
            id: i + 1,
            name: None,
            position,
            hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
            support,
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
        name: "sheet".into(),
        install_temperature_c: INSTALL_C,
        fluid: fluid(density),
        materials: [(MATERIAL.into(), MaterialSpec::a106_gr_b())].into(),
        conditions: vec![OperatingCondition {
            id: "T1".into(),
            name: "Operating".into(),
            temperature_c: hot_c,
            pressure_pa: 0.0,
            cycles: 7000,
        }],
        nodes,
        edges,
        stress_data: Default::default(),
        obstacles: vec![],
    }
}

fn sheet(net: &PipingNetwork, opts: &SupportLoadSheetOptions) -> SupportLoadSheet {
    let s = support_load_sheet(net, &net.conditions[0], &StressOptions::default(), opts).unwrap();
    assert!(s.converged, "warnings: {:?}", s.warnings);
    s
}

fn load(s: &SupportLoadSheet, node: NodeId, case: &str) -> [f64; 6] {
    let col = s
        .cases
        .iter()
        .position(|c| c.id == case)
        .unwrap_or_else(|| panic!("no case {case}"));
    s.supports.iter().find(|r| r.node_id == node).unwrap().loads[col]
}

fn close(label: &str, actual: f64, expected: f64, rel: f64) {
    let err = (actual - expected).abs() / expected.abs().max(1e-12);
    assert!(
        err <= rel,
        "{label}: {actual} vs {expected} (relative error {err:.2e})"
    );
}

const K: f64 = 1e8;

/// A span of `length` along X, pinned at node 1 (translations and torsion held) and carried
/// at node 3 by `end`; node 1 also holds the rotation about Z when `hold_plan_rotation`.
fn span(length: f64, density: f64, end: SupportKind, hold_plan_rotation: bool) -> PipingNetwork {
    let rz = if hold_plan_rotation { K } else { 0.0 };
    network(
        &[
            [0.0, 0.0, 5.0],
            [length / 2.0, 0.0, 5.0],
            [length, 0.0, 5.0],
        ],
        vec![
            SupportKind::Flexible {
                k_trans_kn_m: [K; 3],
                k_rot_knm_rad: [K, 0.0, rz],
            },
            SupportKind::Free,
            end,
        ],
        INSTALL_C,
        density,
    )
}

/// Simply supported in the vertical plane: a pin and a frictionless rest (one-way, so the
/// sheet takes the contact path). The plan rotation is held at the pin to keep the span
/// stable sideways; it does not enter the vertical reactions.
fn simply_supported(length: f64, density: f64) -> PipingNetwork {
    span(length, density, SupportKind::Rest { friction: 0.0 }, true)
}

/// Simply supported in both planes with linear supports: a pin and a roller along X.
fn simply_supported_linear(length: f64, density: f64) -> PipingNetwork {
    span(
        length,
        density,
        SupportKind::Flexible {
            k_trans_kn_m: [0.0, K, K],
            k_rot_knm_rad: [0.0; 3],
        },
        false,
    )
}

#[test]
fn simply_supported_span_carries_half_the_weight_at_each_end() {
    let l = 6.0;
    let rho = 700.0;
    let net = simply_supported(l, rho);
    let s = sheet(&net, &SupportLoadSheetOptions::default());
    assert!(
        s.nonlinear_supports,
        "the rest is a one-way vertical bearing"
    );
    let expect = |density: f64| -q(&net, density) * l / 2.0;
    for node in [1, 3] {
        close("Do Fz", load(&s, node, "Do")[2], expect(rho), 1e-6);
        close("De Fz", load(&s, node, "De")[2], expect(0.0), 1e-6);
        close(
            "Dt Fz",
            load(&s, node, "Dt")[2],
            expect(Fluid::water_20c().density_kg_m3),
            1e-6,
        );
        // Loads on the support point down: De < Do < Dt in magnitude for these densities.
        let (de, d_o, dt) = (
            load(&s, node, "De")[2],
            load(&s, node, "Do")[2],
            load(&s, node, "Dt")[2],
        );
        assert!(
            dt < d_o && d_o < de && de < 0.0,
            "De {de}, Do {d_o}, Dt {dt}"
        );
        // Ambient condition: nothing thermal, nothing from friction.
        for k in 0..6 {
            assert!(load(&s, node, "Af")[k].abs() < 1e-6, "Af[{k}] at {node}");
            assert!(load(&s, node, "Ff")[k].abs() < 1e-9, "Ff[{k}] at {node}");
        }
    }
    // Do is the stress check's sustained reaction, with the sign of a load on the support.
    let res = solve_stress(&net, &StressOptions::default()).unwrap();
    for r in &res.reactions {
        for k in 0..3 {
            close(
                "Do vs SUS",
                load(&s, r.node_id, "Do")[k],
                -r.sus_force_kn[k],
                1e-9,
            );
        }
    }
    // The rest is a one-way vertical gap; its normal force is the weight it carries.
    let rest = s.supports.iter().find(|r| r.node_id == 3).unwrap();
    let vertical = rest
        .gaps
        .iter()
        .find(|g| g.normal == [0.0, 0.0, 1.0])
        .expect("vertical gap");
    close(
        "rest gap normal",
        vertical.sustained.normal_kn,
        q(&net, rho) * l / 2.0,
        1e-6,
    );
    assert_eq!(vertical.sustained.status, "closed");
}

#[test]
fn wind_on_a_simply_supported_span_splits_evenly() {
    let l = 6.0;
    let rho = 700.0;
    let net = simply_supported_linear(l, rho);
    let opts = SupportLoadSheetOptions {
        occasional: vec![SheetOccasionalCase::solve(
            OccasionalKind::Wind,
            OccasionalLoadCase::seismic("Wind +Y", [0.0, 0.1, 0.0]),
        )],
        ..Default::default()
    };
    let s = sheet(&net, &opts);
    assert!(s.superposable);
    let w = s.cases.iter().find(|c| c.id == "W1").unwrap();
    assert_eq!(w.action_category.as_deref(), Some("wind"));
    for node in [1, 3] {
        // The pipe pushed toward +Y loads each support toward +Y with half the lateral load.
        close(
            "W Fy",
            load(&s, node, "W1")[1],
            0.1 * q(&net, rho) * l / 2.0,
            1e-6,
        );
        assert!(load(&s, node, "W1")[2].abs() < 1e-9);
    }
}

/// An occasional result already computed (as the web has after running a wind or seismic
/// command) gives the same column as solving its load case in the sheet.
#[test]
fn a_computed_occasional_result_gives_the_same_column_as_its_load_case() {
    let net = simply_supported_linear(6.0, 700.0);
    let load_case = OccasionalLoadCase::seismic("Seismic +X+Y", [0.2, 0.15, 0.0]);
    let solved = sheet(
        &net,
        &SupportLoadSheetOptions {
            occasional: vec![SheetOccasionalCase::solve(OccasionalKind::Seismic, load_case.clone())],
            ..Default::default()
        },
    );
    let result = solve_occasional(&net, &net.conditions[0], &load_case, &StressOptions::default())
        .unwrap();
    let given = sheet(
        &net,
        &SupportLoadSheetOptions {
            occasional: vec![SheetOccasionalCase::from_result(OccasionalKind::Seismic, result.clone())],
            ..Default::default()
        },
    );
    let e = given.cases.iter().find(|c| c.id == "E1").unwrap();
    assert_eq!(e.name, "Seismic +X+Y");
    assert_eq!(e.action_category.as_deref(), Some("seismic"));
    for node in [1, 3] {
        let (a, b) = (load(&solved, node, "E1"), load(&given, node, "E1"));
        assert!(a.iter().any(|v| v.abs() > 1e-3), "{a:?}");
        for k in 0..6 {
            close("E column", b[k], a[k], 1e-9);
        }
    }

    // Another model with the same support nodes (a longer span) is refused by its
    // fingerprint, though every reaction sits on a support of this one.
    let longer = simply_supported_linear(7.0, 700.0);
    let other = solve_occasional(&longer, &longer.conditions[0], &load_case, &StressOptions::default())
        .unwrap();
    let err = support_load_sheet(
        &net,
        &net.conditions[0],
        &StressOptions::default(),
        &SupportLoadSheetOptions {
            occasional: vec![SheetOccasionalCase::from_result(OccasionalKind::Seismic, other)],
            ..Default::default()
        },
    )
    .unwrap_err();
    assert!(err.contains("another model"), "{err}");

    // Old serialized reactions could be unsigned even if stress was verified.
    let mut legacy = serde_json::to_value(&result).unwrap();
    assert_eq!(legacy.as_object_mut().unwrap().remove("signedReactions"), Some(true.into()));
    let options = SupportLoadSheetOptions {
        occasional: vec![SheetOccasionalCase::from_result(
            OccasionalKind::Seismic, serde_json::from_value(legacy).unwrap(),
        )],
        ..Default::default()
    };
    let err = support_load_sheet(&net, &net.conditions[0], &StressOptions::default(), &options).unwrap_err();
    assert!(err.contains("signed reactions"), "{err}");

    // A signed result without a fingerprint is still accepted with a warning.
    let mut unmarked = result.clone();
    unmarked.network_fingerprint = None;
    let taken = sheet(
        &net,
        &SupportLoadSheetOptions {
            occasional: vec![SheetOccasionalCase::from_result(OccasionalKind::Seismic, unmarked)],
            ..Default::default()
        },
    );
    assert!(taken.warnings.iter().any(|w| w.contains("no network fingerprint")), "{:?}", taken.warnings);

    // A result whose reactions sit on nodes that are not supports here is another model's.
    let mut foreign = result;
    foreign.reactions[0].node_id = 2;
    let err = support_load_sheet(
        &net,
        &net.conditions[0],
        &StressOptions::default(),
        &SupportLoadSheetOptions {
            occasional: vec![SheetOccasionalCase::from_result(OccasionalKind::Seismic, foreign)],
            ..Default::default()
        },
    )
    .unwrap_err();
    assert!(err.contains("not a support"), "{err}");
}

#[test]
fn thermal_l_bend_between_anchors_af_is_the_operating_minus_sustained_range() {
    let net = network(
        &[[0.0, 0.0, 3.0], [4.0, 0.0, 3.0], [4.0, 3.0, 3.0]],
        vec![SupportKind::Anchor, SupportKind::Free, SupportKind::Anchor],
        150.0,
        1000.0,
    );
    let s = sheet(&net, &SupportLoadSheetOptions::default());
    assert!(!s.nonlinear_supports && s.superposable);
    let res = solve_stress(&net, &StressOptions::default()).unwrap();
    let total_weight = q(&net, 1000.0) * 7.0;
    let mut sum_af = [0.0; 6];
    let mut sum_do_fz = 0.0;
    for r in &res.reactions {
        // The stress check scales OPE − SUS by Em/Ea (no cold spring): undo it.
        let af = load(&s, r.node_id, "Af");
        for k in 0..3 {
            let range = (r.ope_force_kn[k] - r.sus_force_kn[k]) / r.reaction_modulus_ratio;
            close("Af force", af[k], -range, 1e-9);
            let range_m = (r.ope_moment_knm[k] - r.sus_moment_knm[k]) / r.reaction_modulus_ratio;
            close("Af moment", af[3 + k], -range_m, 1e-9);
        }
        for k in 0..6 {
            sum_af[k] += af[k];
        }
        sum_do_fz += load(&s, r.node_id, "Do")[2];
        let row = s.supports.iter().find(|x| x.node_id == r.node_id).unwrap();
        close(
            "B31.3 factor",
            row.operating_reaction_factor,
            r.reaction_modulus_ratio,
            1e-12,
        );
        assert!(row.closure_residual < 1e-9, "linear model closes exactly");
    }
    // Thermal anchor loads are self-equilibrated; the dead load is the whole weight. The
    // forces at the anchors are large (a 4 m × 3 m L at 150 °C), so this is not trivially zero.
    assert!(load(&s, 1, "Af")[0].abs() > 10.0);
    for (k, v) in sum_af.iter().take(3).enumerate() {
        assert!(
            v.abs() < 1e-6 * load(&s, 1, "Af")[0].abs(),
            "sum Af[{k}] = {v}"
        );
    }
    close("sum Do", sum_do_fz, -total_weight, 1e-9);
    assert!(s.notes.iter().any(|n| n.contains("Ff is zero")));
}

#[test]
fn sliding_rest_friction_is_mu_times_the_normal_load() {
    let mu = 0.3;
    let net = network(
        &[[0.0, 0.0, 2.0], [3.0, 0.0, 2.0], [6.0, 0.0, 2.0]],
        vec![
            SupportKind::Anchor,
            SupportKind::Free,
            SupportKind::Rest { friction: mu },
        ],
        200.0,
        1000.0,
    );
    let s = sheet(&net, &SupportLoadSheetOptions::default());
    assert!(s.nonlinear_supports && !s.superposable);
    let ope = load(&s, 3, "OPE");
    let ff = load(&s, 3, "Ff");
    let af = load(&s, 3, "Af");
    // The pipe grows toward +X and slides on the rest: friction on the pipe points −X, so the
    // load on the rest points +X with μ·N, N the operating normal load.
    assert!(ope[2] < 0.0);
    close("Ff = mu N", ff[0], mu * -ope[2], 1e-4);
    assert!(ff[1].abs() < 1e-6 * ff[0]);
    // Without friction a straight pipe anchored at one end grows freely: no thermal load.
    for (k, v) in af.iter().enumerate() {
        assert!(v.abs() < 1e-6, "Af[{k}] at the rest = {v}");
    }
    // The anchor takes the friction back.
    close("anchor Ff", load(&s, 1, "Ff")[0], -ff[0], 1e-6);
    // The contact result agrees: the rest gap slides with |friction| = μ·N.
    let gap = &s.supports.iter().find(|r| r.node_id == 3).unwrap().gaps[0];
    let f = gap.operating.friction_kn;
    close(
        "gap friction",
        f[0].hypot(f[1]),
        mu * gap.operating.normal_kn,
        1e-4,
    );
    close("gap normal", gap.operating.normal_kn, -ope[2], 1e-9);
    // No support changes state here, so the categories add up to the operating load.
    for r in &s.supports {
        assert!(
            r.closure_residual < 1e-6,
            "closure at {}: {}",
            r.node_id,
            r.closure_residual
        );
    }
}

#[test]
fn stabileo_fragment_writes_nodes_cases_and_nodal_loads() {
    let net = simply_supported(6.0, 700.0);
    let s = sheet(&net, &SupportLoadSheetOptions::default());
    let text = stabileo_fragment(&s, Some([0.0, 0.0, 5.0]));
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines[0], "stabileo-model 1");
    for l in &lines {
        let word = l.split_whitespace().next().unwrap_or("#");
        assert!(
            ["#", "stabileo-model", "node", "case", "load"].contains(&word)
                || word.starts_with('#'),
            "unexpected line {l}"
        );
    }
    assert!(lines.contains(&"node 1 0 0 0 # N1 flexible"), "{text}");
    assert!(lines.contains(&"node 2 6 0 0 # N3 rest"), "{text}");
    let cases: Vec<&&str> = lines.iter().filter(|l| l.starts_with("case ")).collect();
    // Do, De, Dt, Af, Ff (no So, no occasional, no reference totals).
    assert_eq!(cases.len(), 5, "{text}");
    assert!(cases[0].starts_with("case 1 D \"Do: ") && cases[0].contains("category=\"permanent\""));
    assert!(cases[0].contains("alternatives=\"piping-dead-load\""));
    assert!(cases[3].starts_with("case 4 T \"Af: ") && cases[3].contains("category=\"thermal\""));
    // Do, De and Dt at both supports; Af and Ff are zero at ambient and are left out.
    let loads: Vec<&&str> = lines
        .iter()
        .filter(|l| l.starts_with("load nodal3d "))
        .collect();
    assert_eq!(loads.len(), 6, "{text}");
    let fz = -q(&net, 700.0) * 3.0;
    let first = loads[0];
    assert!(
        first.starts_with("load nodal3d 1 nodeId=1 ") && first.ends_with(" caseId=1"),
        "{first}"
    );
    let value = first
        .split_whitespace()
        .find_map(|t| t.strip_prefix("fz="))
        .unwrap();
    close("fragment fz", value.parse::<f64>().unwrap(), fz, 1e-6);
}

#[test]
fn external_sustained_force_goes_to_its_own_category() {
    let l = 6.0;
    let rho = 700.0;
    let mut net = simply_supported(l, rho);
    // 5 kN down at midspan.
    net.nodes[1].external_load_kn = Some([0.0, 0.0, -5.0, 0.0, 0.0, 0.0]);
    let s = sheet(&net, &SupportLoadSheetOptions::default());
    assert!(s.cases.iter().any(|c| c.id == "So"));
    for node in [1, 3] {
        close(
            "Do Fz",
            load(&s, node, "Do")[2],
            -q(&net, rho) * l / 2.0,
            1e-6,
        );
        close("So Fz", load(&s, node, "So")[2], -2.5, 1e-6);
        let sus = load(&s, node, "SUS")[2];
        close(
            "Do + So = SUS",
            load(&s, node, "Do")[2] + load(&s, node, "So")[2],
            sus,
            1e-9,
        );
    }
}

#[test]
fn a_rest_that_lifts_off_hot_breaks_the_closure_and_says_so() {
    // A riser anchored at the bottom pushes a hot horizontal run up off its rest.
    let net = network(
        &[
            [0.0, 0.0, 0.0],
            [0.0, 0.0, 3.0],
            [4.0, 0.0, 3.0],
            [8.0, 0.0, 3.0],
        ],
        vec![
            SupportKind::Anchor,
            SupportKind::Free,
            SupportKind::Rest { friction: 0.0 },
            SupportKind::Anchor,
        ],
        200.0,
        1000.0,
    );
    let s = sheet(&net, &SupportLoadSheetOptions::default());
    let rest = s.supports.iter().find(|r| r.node_id == 3).unwrap();
    assert_eq!(rest.gaps[0].operating.status, "open", "{:?}", rest.gaps);
    assert_eq!(rest.gaps[0].sustained.status, "closed");
    let seat = rest.vertical_seat.as_ref().unwrap();
    assert_eq!(seat.gap_id, Some(rest.gaps[0].gap_id));
    assert_eq!(seat.sustained, SeatState::Closed);
    assert_eq!(seat.sustained_opening_m, Some(0.));
    assert_eq!(seat.operating, SeatState::Open);
    assert!(seat.operating_opening_m.unwrap() > 0.);
    let json = serde_json::to_value(rest).unwrap();
    assert_eq!(json["verticalSeat"]["operating"], "open");
    assert_eq!(json["verticalSeat"]["sustained"], "closed");
    assert!(s
        .supports
        .iter()
        .filter(|r| r.node_id != 3)
        .all(|r| r.vertical_seat.is_none()));
    // Lifted: nothing on the rest in operation, its share of weight in Do.
    assert!(load(&s, 3, "OPE")[2].abs() < 1e-9);
    assert!(load(&s, 3, "Do")[2] < -1.0);
    // Held operating state: Af at the lifted rest is zero, so Do + Af does not close there.
    assert!(load(&s, 3, "Af")[2].abs() < 1e-9);
    assert!(rest.closure_residual > 1.0, "{}", rest.closure_residual);
    assert!(!s.superposable);
}

#[test]
fn an_open_guide_side_or_riser_stop_does_not_indicate_lift_off() {
    let mut net = network(
        &[[0., 0., 0.], [2., 0., 0.], [4., 0., 0.]],
        vec![
            SupportKind::Anchor,
            SupportKind::Guide {
                clearance_m: 0.02,
                friction: 0.,
            },
            SupportKind::Free,
        ],
        INSTALL_C,
        1000.,
    );
    let s = sheet(&net, &Default::default());
    let guide = s.supports.iter().find(|r| r.node_id == 2).unwrap();
    assert!(guide.gaps.iter().any(|g| g.operating.status == "open"));
    let seat = guide.vertical_seat.as_ref().unwrap();
    assert_eq!(seat.operating, SeatState::Closed);
    assert_eq!(seat.sustained, SeatState::Closed);
    assert_eq!(
        seat.gap_id,
        guide
            .gaps
            .iter()
            .find(|g| g.normal == [0., 0., 1.])
            .map(|g| g.gap_id)
    );

    net.nodes[1].support = SupportKind::LineStop {
        clearance_m: 0.02,
        friction: 0.,
    };
    net.nodes[1].position = [0., 0., 2.];
    net.nodes[2].position = [0., 0., 4.];
    let s = sheet(&net, &Default::default());
    let stop = s.supports.iter().find(|r| r.node_id == 2).unwrap();
    assert!(stop.gaps.iter().any(|g| g.normal == [0., 0., 1.]));
    assert!(stop.vertical_seat.is_none());
}

#[test]
fn operating_movements_must_reach_a_restraint_or_contact() {
    let mut net = network(
        &[[0., 0., 0.], [2., 0., 0.], [4., 0., 0.]],
        vec![SupportKind::Anchor, SupportKind::Rest { friction: 0. }, SupportKind::Free],
        INSTALL_C,
        1000.,
    );
    let opts = StressOptions::default();
    let loads = |n: &PipingNetwork| support_load_sheet(n, &n.conditions[0], &opts, &Default::default());
    let reject = |n: &PipingNetwork, location: &str| {
        for err in [solve_stress(n, &opts).unwrap_err(), loads(n).unwrap_err()] {
            assert!(err.contains(location) && err.contains("prescribed movements"), "{err}");
        }
    };

    // N4 exists only as the generated ground of the rest at N2.
    let case = net.stress_data.cases.entry("T1".into()).or_default();
    case.movements.insert(4, [None, None, Some(0.), None, None, None]);
    reject(&net, "T1 N4 Z");
    net.stress_data.cases.clear();

    net.nodes[2].imposed_displacement_m = Some([0., 0., -0.02]);
    reject(&net, "T1 N3 Z");
    // An all-null case row leaves the node translation in effect.
    net.stress_data.cases.entry("T1".into()).or_default().movements.insert(3, [None; 6]);
    reject(&net, "T1 N3 Z");

    // A zero legacy translation is inert. Tangential motion of the seat
    // requires friction, even when the vertical travel is supported.
    net.nodes[2].imposed_displacement_m = Some([0.; 3]);
    net.nodes[1].imposed_displacement_m = Some([0.001, 0., 0.0001]);
    reject(&net, "T1 N2 X");
    net.nodes[1].support = SupportKind::Rest { friction: 0.3 };
    solve_stress(&net, &opts).unwrap();
    loads(&net).unwrap();
}

#[test]
fn opening_is_relative_to_the_moving_seat_and_unknown_for_linearized_contact() {
    let mut net = network(
        &[[0., 0., 0.], [2., 0., 0.], [4., 0., 0.]],
        vec![
            SupportKind::Anchor,
            SupportKind::Rest { friction: 0. },
            SupportKind::Free,
        ],
        INSTALL_C,
        1000.,
    );
    net.nodes[1].imposed_displacement_m = Some([0., 0., -0.1]);
    let s = sheet(&net, &Default::default());
    let seat = s.supports[1].vertical_seat.as_ref().unwrap();
    assert_eq!(seat.sustained, SeatState::Closed);
    assert_eq!(seat.operating, SeatState::Open);
    assert!((0.09..0.10).contains(&seat.operating_opening_m.unwrap()));
    let linear = StressOptions {
        use_nonlinear_contact: false,
        ..Default::default()
    };
    let s = support_load_sheet(&net, &net.conditions[0], &linear, &Default::default()).unwrap();
    let seat = s.supports[1].vertical_seat.as_ref().unwrap();
    assert_eq!(seat.gap_id, None);
    assert_eq!(seat.sustained, SeatState::Unknown);
    assert_eq!(seat.operating, SeatState::Unknown);
    assert_eq!(seat.operating_opening_m, None);
}

/// Two equal spans: pin at node 1, a preset spring hanger at node 2, a linear roller at
/// node 3. Locked for the test, the hanger is a rigid middle support of a two-span beam and
/// takes `1.25·q·a` (a = span); left free, it takes its preset minus `rate·uz`.
#[test]
fn spring_hangers_are_locked_for_the_hydrotest_unless_asked_otherwise() {
    let l = 12.0;
    let a = l / 2.0;
    let rho = 700.0;
    let rate = 50.0;
    let mut net = span(
        l,
        rho,
        SupportKind::Flexible {
            k_trans_kn_m: [0.0, K, K],
            k_rot_knm_rad: [0.0; 3],
        },
        true,
    );
    let preset = 1.25 * q(&net, rho) * a;
    net.nodes[1].support = SupportKind::Spring {
        rate_kn_m: rate,
        cold_load_kn: Some(preset),
    };
    let water = Fluid::water_20c().density_kg_m3;
    let total = q(&net, water) * l;
    let sum_fz = |s: &SupportLoadSheet| -> f64 { [1, 2, 3].map(|n| load(s, n, "Dt")[2]).iter().sum() };

    let locked = sheet(&net, &SupportLoadSheetOptions::default());
    close("locked hanger Dt", load(&locked, 2, "Dt")[2], -1.25 * q(&net, water) * a, 1e-4);
    close("locked Dt total", sum_fz(&locked), -total, 1e-6);
    assert!(locked.notes.iter().any(|n| n.contains("locked")), "{:?}", locked.notes);
    // De is not a test case: the hanger stays free there.
    let free_de = load(&locked, 2, "De")[2];
    assert!((free_de + 1.25 * q(&net, 0.0) * a).abs() > 1e-3, "De {free_de}");

    let free = sheet(
        &net,
        &SupportLoadSheetOptions {
            springs_free_in_test: true,
            ..Default::default()
        },
    );
    close("free Dt total", sum_fz(&free), -total, 1e-6);
    // Free, the soft hanger sags under the extra test weight and sheds it to the ends.
    let (hanger_locked, hanger_free) = (load(&locked, 2, "Dt")[2], load(&free, 2, "Dt")[2]);
    assert!(
        hanger_free > hanger_locked + 0.1,
        "free {hanger_free} vs locked {hanger_locked}"
    );
    assert_eq!(load(&free, 2, "De"), load(&locked, 2, "De"));

    // The hydrotest stress check locks the hangers the same way, and says so.
    let hydro = piping_stress::occasional::solve_hydrotest(&net, 1.0e6, &StressOptions::default()).unwrap();
    assert!(hydro.warnings.iter().any(|w| w.contains("locked")), "{:?}", hydro.warnings);
}

/// Hot and cold conditions of the anchored L: the envelope's OPE max/min of each component
/// is the larger/smaller of the two sheets, with the condition that gives it; cases common to
/// both (Do) envelope to themselves.
#[test]
fn envelope_takes_each_component_from_its_governing_condition() {
    let mut net = network(
        &[[0.0, 0.0, 3.0], [4.0, 0.0, 3.0], [4.0, 3.0, 3.0]],
        vec![SupportKind::Anchor, SupportKind::Free, SupportKind::Anchor],
        150.0,
        1000.0,
    );
    net.conditions.push(OperatingCondition {
        id: "T2".into(),
        name: "Cold".into(),
        temperature_c: -20.0,
        pressure_pa: 0.0,
        cycles: 100,
    });
    let sheets: Vec<SupportLoadSheet> = (0..2)
        .map(|i| {
            support_load_sheet(&net, &net.conditions[i], &StressOptions::default(), &Default::default())
                .unwrap()
        })
        .collect();
    let env = support_load_envelope(&sheets).unwrap();
    assert_eq!(env.conditions, ["T1", "T2"]);
    let col = |id: &str| env.cases.iter().position(|c| c.id == id).unwrap();
    let (ope, d_o) = (col("OPE"), col("Do"));
    assert_eq!(env.cases[ope].conditions, [0, 1]);
    for (row, e) in env.supports.iter().enumerate() {
        let a = load(&sheets[0], e.node_id, "OPE");
        let b = load(&sheets[1], e.node_id, "OPE");
        for j in 0..6 {
            assert_eq!(e.max[ope][j], a[j].max(b[j]));
            assert_eq!(e.min[ope][j], a[j].min(b[j]));
            let hot_governs_max = a[j] >= b[j];
            assert_eq!(e.max_condition[ope][j], if hot_governs_max { 0 } else { 1 }, "row {row} comp {j}");
        }
        assert_eq!(e.max[d_o], load(&sheets[0], e.node_id, "Do"));
        assert_eq!(e.min[d_o], e.max[d_o]);
    }
    // Hot and cold push the anchor in opposite directions along X: both signs show up, and
    // the hot one (129 K above installation, against 41 K below) is the larger in magnitude.
    let anchor = &env.supports[0];
    let af = col("Af");
    let (hi, lo) = (anchor.max[af][0], anchor.min[af][0]);
    assert!(hi > 1.0 && lo < -1.0, "{hi} {lo}");
    let hot = if anchor.max_condition[af][0] == 0 { hi } else { lo };
    assert!(hot.abs() > 2.0 * hi.abs().min(lo.abs()), "hot {hot}, range {lo}..{hi}");

    let mut other = sheets[1].clone();
    other.supports.pop();
    assert!(support_load_envelope(&[sheets[0].clone(), other]).is_err());
    let mut short = sheets[1].clone();
    short.supports[0].loads.pop();
    assert!(support_load_envelope(&[sheets[0].clone(), short]).unwrap_err().contains("loads for"));
    assert!(support_load_envelope(&[]).is_err());
}

#[test]
fn pressure_friction_enters_the_operating_sum_once_and_never_as_weight() {
    let request: serde_json::Value =
        serde_json::from_str(include_str!("../../../docs/examples/pressure-contact.json")).unwrap();
    let net: PipingNetwork = serde_json::from_value(request["network"].clone()).unwrap();
    let opts = StressOptions { enable_bourdon: true, ..Default::default() };
    for condition in &net.conditions {
        let s = support_load_sheet(&net, condition, &opts, &Default::default()).unwrap();
        assert!(s.converged, "{:?}", s.warnings);
        assert!(!s.warnings.iter().any(|w| w.starts_with("Do: Held state")));
        for r in &s.supports {
            for column in ["Do", "So", "Af"] {
                assert!(load(&s, r.node_id, column)[0].abs() < 1e-7, "{column} at {}", r.node_id);
            }
            let ff = load(&s, r.node_id, "Ff")[0];
            assert!((ff - load(&s, r.node_id, "OPE")[0]).abs() < 1e-7);
            if condition.id != "LIFT" {
                assert!(r.closure_residual < 1e-7, "{r:?}");
                assert!((ff - load(&s, r.node_id, "SUS")[0]).abs() < 1e-7);
            }
        }
        let sus = load(&s, 2, "SUS");
        assert!(sus[0] > 0.);
        if condition.id == "HIGH" {
            close("sliding pressure friction", sus[0], -0.3 * sus[2], 1e-6);
        } else if condition.id == "LIFT" {
            assert!(load(&s, 2, "Ff")[0].abs() < 1e-7);
            assert!(s.supports.iter().any(|r| r.closure_residual > 0.1));
        }
    }
}

#[test]
fn missing_restraints_identify_the_failed_sheet_solve() {
    // A single rest cannot restrain the rigid-body modes of this span.
    let net = network(
        &[[0., 0., 0.], [2., 0., 0.], [4., 0., 0.]],
        vec![SupportKind::Free, SupportKind::Rest { friction: 0.3 }, SupportKind::Free],
        INSTALL_C,
        998.,
    );
    for use_nonlinear_contact in [true, false] {
        let opts = StressOptions { use_nonlinear_contact, ..Default::default() };
        let err = support_load_sheet(&net, &net.conditions[0], &opts, &Default::default()).unwrap_err();
        assert!(err.starts_with("SUS (installed):"), "{err}");
        assert!(err.contains("mechanism"), "{err}");
    }
}
