use super::{frame, reference, vec3, POINTS, SUPPORTED, T_HOT, T_INSTALL};
use piping_ir::SupportKind;
use piping_stress::{solve_stress, StressOptions};
use serde_json::Value;

fn check_derived(quantity: &str, reference: f64, computed: f64, tol: piping_vv::Tol) {
    let label = format!("Derived from linear CalculiX fields, {quantity}");
    let pass = tol.accepts(reference, computed);
    println!("{label} · reference {reference:.6}, engine {computed:.6}");
    piping_vv::record(
        env!("CARGO_CRATE_NAME"),
        &label,
        reference,
        computed,
        tol,
        pass,
    );
    assert!(
        pass,
        "{label} · reference {reference}, engine {computed}, tolerance {tol:?}"
    );
}

/// Two mixed support systems from the stored linear solid solutions.
/// Cut the line free at the N7 support only and treat its vertical reaction
/// as a nodal force. Interpolate this force and the imposed movement and
/// temperature together. Then close the cut with the *other* support law.
/// No superposition of unilateral contact states is assumed at N7.
#[test]
fn mixed_supports_from_linear_calculix_end_states() {
    const RATE: f64 = 50.; // kN/m
    const PRELOAD: f64 = 1.5; // kN
    let data = reference();
    let spring = SupportKind::Spring {
        rate_kn_m: RATE,
        cold_load_kn: Some(PRELOAD),
    };
    let rest = SupportKind::Rest { friction: 0. };
    for (source, common, last, lifted) in [
        ("springs", spring.clone(), rest.clone(), false),
        ("springs", spring.clone(), rest.clone(), true),
        ("rests", rest, spring, false),
    ] {
        let case = &data["frame"][source];
        let low = case["sustained"].as_array().unwrap();
        let high = case["operating"].as_array().unwrap();
        assert_eq!((low.len(), high.len()), (POINTS.len(), POINTS.len()));
        let n7_rest = matches!(last, SupportKind::Rest { .. });
        // generate.py rounds the force to 0.01 N and movement to 1e-8 m.
        // Verify the source laws first, independently of the beam calculation.
        for (rows, hot) in [(low, false), (high, true)] {
            for id in SUPPORTED {
                let r = &rows[id - 1];
                let z = vec3(&r["displacement"])[2];
                let f = vec3(&r["supportForce"])[2];
                if n7_rest {
                    let rounding_n = 0.005 + 1000. * RATE * 5e-9;
                    assert!((f - 1000. * (PRELOAD - RATE * z)).abs() <= rounding_n);
                } else if id == 7 && hot {
                    assert!(z > 0. && f == 0.);
                } else {
                    assert!(z == 0. && f > 0.);
                }
            }
        }
        let residual = |rows: &[Value]| {
            let z = vec3(&rows[6]["displacement"])[2];
            if n7_rest {
                z
            } else {
                vec3(&rows[6]["supportForce"])[2] / 1000. + RATE * z - PRELOAD
            }
        };
        let (a, b) = (residual(low), residual(high));
        assert!(a * b < 0.);
        let lambda = if lifted { 1. } else { a / (a - b) };
        // At full heat replace the spring's upward force by an external load.
        // The rest is then clear. Use exactly this same load in the closed
        // case, where the rest must supply the remainder of the push.
        let (status, load_kn) = if n7_rest {
            let f = vec3(&high[6]["supportForce"])[2] / 1000.;
            assert!(f > 0. && vec3(&high[6]["displacement"])[2] > 0.);
            (if lifted { "open rest" } else { "closed rest" }, f)
        } else {
            ("spring", 0.)
        };
        let mut net = frame(common);
        net.nodes[6].support = last;
        if load_kn != 0. {
            net.nodes[6].external_load_kn = Some([0., 0., load_kn, 0., 0., 0.]);
        }
        net.conditions[0].temperature_c = T_INSTALL + lambda * (T_HOT - T_INSTALL);
        let movement = net.nodes[7].imposed_displacement_m.as_mut().unwrap();
        *movement = movement.map(|x| x * lambda);
        let res = solve_stress(&net, &StressOptions::default()).unwrap();
        assert!(res.converged, "{:?}", res.warnings);
        let mut displacements = vec![];
        let mut forces = vec![];
        for (i, (cold, hot)) in low.iter().zip(high).enumerate() {
            let id = i + 1;
            assert_eq!(vec3(&cold["position"]), POINTS[i]);
            assert_eq!(vec3(&hot["position"]), POINTS[i]);
            let interpolate = |key: &str| {
                let (x, y) = (vec3(&cold[key]), vec3(&hot[key]));
                std::array::from_fn::<_, 3, _>(|j| (1. - lambda) * x[j] + lambda * y[j])
            };
            let u = interpolate("displacement");
            let actual = res.displacements.iter().find(|d| d.node_id == id).unwrap();
            displacements.push((
                id,
                u.map(|x| x * 1000.),
                actual.ope.translation_m.map(|x| x * 1000.),
            ));
            if ![1, 2, 4, 7, 8].contains(&id) {
                continue;
            }
            let mut f = interpolate("supportForce").map(|x| x / 1000.);
            let reaction = res
                .reactions
                .iter()
                .find(|r| r.node_id == id)
                .unwrap_or_else(|| panic!("Missing reaction at N{id}"));
            if !n7_rest && (id == 2 || id == 4) {
                assert!(f[2] > 0. && reaction.ope_force_kn[2] > 0.);
            }
            if id == 7 {
                f[2] -= load_kn;
                if lifted {
                    // At full heat the independent field supplies the applied load.
                    // The check here is lift and loss of contact in the engine.
                    assert!(actual.ope.translation_m[2] > 1e-3);
                    assert!(reaction.ope_force_kn[2].abs() < 1e-9);
                } else {
                    assert!(f[2] > 0. && reaction.ope_force_kn[2] > 0.);
                    if n7_rest {
                        assert!(actual.ope.translation_m[2] <= 0.);
                    } else {
                        assert!(actual.ope.translation_m[2] > 0.);
                    }
                }
            }
            forces.push((id, f, reaction.ope_force_kn));
        }
        for (key, rows) in [("mm", displacements), ("kN", forces)] {
            // Same case-wide absolute criterion as compare_frame.
            let peak = rows
                .iter()
                .flat_map(|r| r.1)
                .fold(0.0_f64, |p, v| p.max(v.abs()));
            let mut worst = 0.0_f64;
            for (id, expected, actual) in rows {
                for j in 0..3 {
                    let axis = ["x", "y", "z"][j];
                    check_derived(
                        &format!("mixed, N7 {status}, node {id} {axis} [{key}]"),
                        expected[j],
                        actual[j],
                        piping_vv::Tol::Abs(0.005 * peak),
                    );
                    worst = worst.max((expected[j] - actual[j]).abs() / peak);
                }
            }
            eprintln!("mixed {status} lambda={lambda} {key} peak={peak} worst={worst}");
        }
    }
}

/// Three shared and three additional load points, enumerated unilateral states and a new deck per mesh.
/// The expected displacements and reactions are read directly from CCX.
#[test]
fn mixed_supports_from_direct_calculix_decks() {
    let data: Value = serde_json::from_str(include_str!("../data/calculix/mixed.json")).unwrap();
    assert_eq!(data["perM"], serde_json::json!([4, 8]));
    assert_eq!(data["program"], "CalculiX CrunchiX 2.24");
    assert_eq!(data["cases"].as_object().unwrap().len(), 6);
    for (label, heat, travel, applied_n, springs, closed) in [
        (
            "closed",
            0.6186775755283775,
            0.6186775755283775,
            1072.47,
            &[2, 4][..],
            &[7][..],
        ),
        ("open", 1., 1., 1072.47, &[2, 4][..], &[][..]),
        (
            "spring",
            0.5043544074576476,
            0.5043544074576476,
            0.,
            &[7][..],
            &[2, 4][..],
        ),
        ("heat", 1., 0., 500., &[7][..], &[2, 4][..]),
        ("movement", 0., 1., 500., &[7][..], &[2, 4][..]),
        ("weight", 0., 0., 500., &[7][..], &[2, 4][..]),
    ] {
        let case = &data["cases"][label];
        assert_eq!(case["heat"], heat);
        assert_eq!(case["travel"], travel);
        assert_eq!(case["externalZ7N"], applied_n);
        assert_eq!(case["springs"], serde_json::json!(springs));
        assert_eq!(case["closed"], serde_json::json!(closed));
        let mut net = frame(SupportKind::Rest { friction: 0. });
        for &id in springs {
            net.nodes[id - 1].support = SupportKind::Spring {
                rate_kn_m: 50.,
                cold_load_kn: Some(1.5),
            };
        }
        if applied_n != 0. {
            net.nodes[6].external_load_kn = Some([0., 0., applied_n / 1000., 0., 0., 0.]);
        }
        net.conditions[0].temperature_c = T_INSTALL + heat * (T_HOT - T_INSTALL);
        let movement = net.nodes[7].imposed_displacement_m.as_mut().unwrap();
        *movement = movement.map(|x| x * travel);
        let res = solve_stress(&net, &StressOptions::default()).unwrap();
        assert!(res.converged, "{:?}", res.warnings);
        let rows = case["operating"].as_array().unwrap();
        for (i, row) in rows.iter().enumerate() {
            let id = i + 1;
            assert_eq!(
                row["supportForce"].is_array(),
                [1, 2, 4, 7, 8].contains(&id)
            );
            if !SUPPORTED.contains(&id) || springs.contains(&id) {
                continue;
            }
            let z = vec3(&row["displacement"])[2];
            let f = vec3(&row["supportForce"])[2];
            let actual = res.displacements.iter().find(|u| u.node_id == id).unwrap();
            let r = res.reactions.iter().find(|r| r.node_id == id).unwrap();
            if closed.contains(&id) {
                assert!(z == 0. && f > 0.);
                assert!(actual.ope.translation_m[2] <= 0. && r.ope_force_kn[2] > 0.);
            } else {
                assert!(z > 0. && f == 0.);
                assert!(actual.ope.translation_m[2] > 1e-3 && r.ope_force_kn[2].abs() < 1e-9);
            }
        }
        super::check_frame_rows(
            &format!("direct mixed, N7 {label}"),
            "operating",
            rows,
            &res,
            0.005,
        );
    }
}

/// One load model, with the operating contact pattern imposed on a
/// separate cold solve. The open N7 constraint is deliberately absent
/// in that solve even though the cold line would bear on it.
#[test]
fn mixed_rest_lift_separates_installed_and_held_sustained_states() {
    let data: Value = serde_json::from_str(include_str!("../data/calculix/held.json")).unwrap();
    assert_eq!(data["program"], "This is Version 2.24");
    assert_eq!(data["perM"], serde_json::json!([4, 8]));
    assert_eq!(data["springs"], serde_json::json!([2]));
    assert_eq!(data["installedClosed"], serde_json::json!([4, 7]));
    assert_eq!(data["operatingClosed"], serde_json::json!([4]));
    let mut net = frame(SupportKind::Rest { friction: 0. });
    net.nodes[1].support = SupportKind::Spring {
        rate_kn_m: 50.,
        cold_load_kn: Some(1.5),
    };
    let res = solve_stress(&net, &StressOptions::default()).unwrap();
    assert!(res.used_nonlinear_contact && res.converged, "{:?}", res.warnings);
    let n7 = res.displacements.iter().find(|d| d.node_id == 7).unwrap();
    let r7 = res.reactions.iter().find(|r| r.node_id == 7).unwrap();
    assert!(n7.sus.translation_m[2] <= 0. && r7.sus_force_kn[2] > 0.);
    assert!(n7.ope.translation_m[2] > 0. && r7.ope_force_kn[2].abs() < 1e-9);
    assert!(n7.sus_held.unwrap().translation_m[2] < 0.);
    assert!(r7.sus_held_force_kn.unwrap()[2].abs() < 1e-9);
    for (case, key) in [("sustained", "installed"), ("held", "held"), ("operating", "operating")] {
        let rows = data[key].as_array().unwrap();
        let change = data["meshChange"][key].as_f64().unwrap();
        assert!((0.0..0.005).contains(&change));
        for (i, row) in rows.iter().enumerate() {
            let id = i + 1;
            assert_eq!(row["supportForce"].is_array(), matches!(id, 1 | 2 | 4 | 7 | 8));
        }
        let z = vec3(&rows[6]["displacement"])[2];
        let f = vec3(&rows[6]["supportForce"])[2];
        match key {
            "installed" => assert!(z == 0. && f > 0.),
            "held" => assert!(z < 0. && f == 0.),
            _ => assert!(z > 0. && f == 0.),
        }
        super::check_frame_rows("direct mixed contact", case, rows, &res, 0.005);
    }
}
