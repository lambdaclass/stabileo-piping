//! Re-evaluate both formulae using only the exported member-end inputs.
use piping_ir::PipingNetwork;
use piping_stress::{solve_stress, StressEnd, StressOptions};

fn riser() -> PipingNetwork {
    let file: serde_json::Value =
        serde_json::from_str(include_str!("../../../docs/examples/pressure-bend.json")).unwrap();
    serde_json::from_value(file["network"].clone()).unwrap()
}

fn replay(t: &StressEnd) -> f64 {
    let [torsion, my, mz] = t.moments_knm;
    let [axial, ii, io, it] = t.indices;
    let a = (t.axial_kn + t.pressure_thrust_kn.unwrap_or_default()).abs() * axial / t.area_m2;
    let angle = t.in_plane_yz.map_or(0.0, |[ny, nz]| nz.atan2(ny));
    let (s, c) = angle.sin_cos();
    let b = (ii * (my * c + mz * s)).hypot(io * (mz * c - my * s)) / t.section_modulus_m3;
    let shear = it * torsion / t.section_modulus_m3;
    (a + b).hypot(shear) * t.stress_scale / 1000.
}

#[test]
fn traced_ends_follow_envelopes_and_leave_default_results_intact() {
    let mut net = riser();
    net.conditions[0].temperature_c = -25.;
    net.conditions[1].temperature_c = 105.;
    let options = StressOptions {
        friction_envelope: true,
        enable_bourdon: true,
        ..Default::default()
    };
    let plain = solve_stress(&net, &options).unwrap();
    let traced = solve_stress(
        &net,
        &StressOptions {
            record_end_actions: true,
            ..options
        },
    )
    .unwrap();
    assert!(traced.converged && traced.friction_enveloped);
    let mut pair_count = 0;
    for edge in &traced.edges {
        let sl = edge.sl_end.as_ref().unwrap();
        let se = edge.se_end.as_ref().unwrap();
        assert!(sl.pressure_thrust_kn.is_some());
        assert!(se.pressure_thrust_kn.is_none());
        assert!((replay(sl) - edge.sl_mpa).abs() < 1e-8);
        assert!((replay(se) - edge.se_mpa).abs() < 1e-8);
        if let Some(ref second) = se.subtract_condition_id {
            let pair = edge.se_range.as_ref().unwrap();
            assert_eq!(pair.from_condition.as_ref(), Some(&se.condition_id));
            assert_eq!(&pair.to_condition, second);
            assert_eq!(
                Some(se.frictionless_repeat),
                se.subtract_frictionless_repeat
            );
            pair_count += 1;
        }
    }
    assert!(pair_count > 0);
    let mut stripped = serde_json::to_value(&traced).unwrap();
    fn remove_evidence(value: &mut serde_json::Value) {
        match value {
            serde_json::Value::Object(entries) => {
                entries.remove("slEnd");
                entries.remove("seEnd");
                entries.values_mut().for_each(remove_evidence);
            }
            serde_json::Value::Array(entries) => entries.iter_mut().for_each(remove_evidence),
            _ => {}
        }
    }
    remove_evidence(&mut stripped);
    // Recording end actions changes the request, while every shared output must be identical.
    let mut baseline = serde_json::to_value(plain).unwrap();
    let first = baseline.as_object_mut().unwrap().remove("optionsFingerprint").unwrap();
    let second = stripped.as_object_mut().unwrap().remove("optionsFingerprint").unwrap();
    assert_ne!(first, second);
    assert_eq!(stripped, baseline);
}
