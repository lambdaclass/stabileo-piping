use piping_stress::flange_design::contact::{review_flange_contact, ContactInput, ContactMap};
use std::f64::consts::{PI, TAU};

fn sample() -> ContactInput {
    ContactInput {
        stud_count: 12,
        bolt_circle_mm: 270.,
        gasket_id_mm: 160.,
        gasket_od_mm: 210.,
        gasket_diameter_mm: 186.,
        preload_kn: 40.,
        stud_stiffness_kn_mm: 300.,
        gasket_stiffness_mpa_mm: 120.,
        pressure_kpa: 0.,
        axial_kn: 0.,
        local_bending_knm: [0., 0.],
    }
}
fn near(a: f64, b: f64) {
    assert!((a - b).abs() < 1e-7, "{a} != {b}");
}
fn check_balance(out: &ContactMap) {
    let x = out.input;
    let mut force = 0.;
    let mut my = 0.;
    let mut mz = 0.;
    let mut add = |angle: f64, diameter: f64, f: f64| {
        force += f;
        my -= diameter / 2000. * angle.sin() * f;
        mz += diameter / 2000. * angle.cos() * f;
    };
    for (j, &f) in out.stud_loads_kn.iter().enumerate() {
        assert!(f >= 0.);
        add(
            TAU * (j as f64 + 0.5) / x.stud_count as f64,
            x.bolt_circle_mm,
            f,
        );
    }
    let da = x.gasket_od_mm.powi(2) - x.gasket_id_mm.powi(2);
    for (b, row) in out.compression_mpa.iter().enumerate() {
        let d = (x.gasket_id_mm.powi(2) + da * (b as f64 + 0.5) / 6.).sqrt();
        for (j, &p) in row.iter().enumerate() {
            assert!(p >= 0.);
            add(
                TAU * (j as f64 + 0.5) / 120.,
                d,
                -p * PI * da / 4. / 720000.,
            );
        }
    }
    near(
        force,
        x.axial_kn + PI * x.gasket_diameter_mm.powi(2) * x.pressure_kpa / 4e6,
    );
    near(my, x.local_bending_knm[0]);
    near(mz, x.local_bending_knm[1]);
}
#[test]
fn uniform_retained_load_and_closed_form_axial_solution() {
    let mut x = sample();
    for (pressure, n) in [(0., 0.), (1500., -8.), (1500., 8.)] {
        x.pressure_kpa = pressure;
        x.axial_kn = n;
        let r = review_flange_contact(x).unwrap();
        let area = PI * (210. * 210. - 160. * 160.) / 4.;
        let delta = (n + pressure * PI * 186. * 186. / 4e6) / (12. * 300. + area * 0.12);
        near(r.center_opening_mm, delta);
        for &b in &r.stud_loads_kn {
            near(b, 40. + 300. * delta);
        }
        for &p in r.compression_mpa.iter().flatten() {
            near(p, 480000. / area - 120. * delta);
        }
        check_balance(&r);
    }
}
#[test]
fn pure_bending_matches_annular_inertia_and_signed_axes() {
    let mut x = sample();
    x.local_bending_knm = [2., -5.];
    let r = review_flange_contact(x).unwrap();
    let inertia = PI * (210_f64.powi(4) - 160_f64.powi(4)) / 64.;
    let k = 12. * 300. * 135. * 135. / 2. + 0.12 * inertia;
    for (j, b) in r.stud_loads_kn.iter().enumerate() {
        let a = PI / 12. + j as f64 * PI / 6.;
        near(
            *b,
            40. + 300. * 135. * (-2000. * a.sin() - 5000. * a.cos()) / k,
        );
    }
    near(r.open_area_fraction, 0.);
    check_balance(&r);
}
#[test]
fn loss_of_contact_and_slack_studs_do_not_carry_reverse_loads() {
    let mut x = sample();
    x.preload_kn = 8.;
    x.local_bending_knm = [9., -16.];
    let r = review_flange_contact(x).unwrap();
    check_balance(&r);
    assert!(r.open_area_fraction > 0. && r.open_area_fraction < 1.);
    assert!(r.stud_loads_kn.contains(&0.));
    x.local_bending_knm = [-9., 16.];
    let rev = review_flange_contact(x).unwrap();
    for i in 0..12 {
        near(r.stud_loads_kn[i], rev.stud_loads_kn[(i + 6) % 12]);
    }
    for j in 0..120 {
        near(
            r.compression_mpa[5][j],
            rev.compression_mpa[5][(j + 60) % 120],
        );
    }
    x.local_bending_knm = [0., 0.];
    x.axial_kn = 500.;
    let free = review_flange_contact(x).unwrap();
    near(free.open_area_fraction, 1.);
    check_balance(&free);
    x.axial_kn = -600.;
    let compressed = review_flange_contact(x).unwrap();
    assert_eq!(compressed.stud_loads_kn, vec![0.; 12]);
    check_balance(&compressed);
}
#[test]
fn malformed_geometry_and_nonfinite_inputs_are_rejected() {
    for input in [
        ContactInput {
            stud_count: 2,
            ..sample()
        },
        ContactInput {
            gasket_diameter_mm: 210.,
            ..sample()
        },
        ContactInput {
            bolt_circle_mm: 200.,
            ..sample()
        },
        ContactInput {
            pressure_kpa: -1.,
            ..sample()
        },
        ContactInput {
            local_bending_knm: [0., f64::NAN],
            ..sample()
        },
        ContactInput {
            preload_kn: 0.,
            ..sample()
        },
        ContactInput {
            gasket_stiffness_mpa_mm: f64::INFINITY,
            ..sample()
        },
    ] {
        assert!(review_flange_contact(input).is_err());
    }
}

#[test]
fn finer_sampling_retains_the_same_closed_form_full_contact_solution() {
    let mut x = sample();
    x.local_bending_knm = [2., -5.];
    let m = review_flange_contact(x).unwrap().refinement.unwrap();
    assert_eq!((m.bands, m.sectors), (12, 240));
    near(m.max_stud_difference_kn, 0.);
    near(m.open_area_difference_pp, 0.);
    // The outermost pressure sample moves towards the outside radius.
    assert!(m.peak_pressure_difference_mpa > 0.);
}

#[test]
fn singular_intermediate_contact_does_not_reject_a_loaded_three_stud_pattern() {
    let x = ContactInput {
        stud_count: 3,
        preload_kn: 5.,
        stud_stiffness_kn_mm: 100.,
        gasket_stiffness_mpa_mm: 20.,
        axial_kn: 150.,
        local_bending_knm: [0.7074, 9.9749],
        ..sample()
    };
    let result = review_flange_contact(x).unwrap();
    check_balance(&result);
    near(result.open_area_fraction, 1.);
    let [my, mz] = x.local_bending_knm;
    for (j, &f) in result.stud_loads_kn.iter().enumerate() {
        let a = TAU * (j as f64 + 0.5) / 3.;
        let expected = (x.axial_kn + 2. * (mz * a.cos() - my * a.sin()) / 0.135) / 3.;
        assert!(expected > 0.);
        near(f, expected);
    }
}

// Stiff studs over a soft seal swap contact in one Newton step. A residual-norm
// line search stalled on both; the joint has a unique equilibrium in each.
#[test]
fn stiff_studs_on_a_soft_seal_reach_equilibrium() {
    let compressed = ContactInput {
        stud_count: 11,
        bolt_circle_mm: 109.84,
        gasket_id_mm: 74.51,
        gasket_od_mm: 106.27,
        gasket_diameter_mm: 87.56,
        preload_kn: 38.,
        stud_stiffness_kn_mm: 1503.8,
        gasket_stiffness_mpa_mm: 3.44,
        axial_kn: -551.7,
        local_bending_knm: [1.378, 2.834],
        ..sample()
    };
    check_balance(&review_flange_contact(compressed).unwrap());
    // Three studs lift the seal clear. The last step leaves too few engaged
    // springs to fix the joint before the studs alone take the load.
    let lifted = ContactInput {
        stud_count: 3,
        bolt_circle_mm: 208.09,
        gasket_id_mm: 62.69,
        gasket_od_mm: 113.64,
        gasket_diameter_mm: 83.4,
        preload_kn: 0.2047,
        stud_stiffness_kn_mm: 13.73,
        gasket_stiffness_mpa_mm: 238.6,
        pressure_kpa: 26.3,
        axial_kn: 101.6,
        local_bending_knm: [6.095, 0.1885],
    };
    let result = review_flange_contact(lifted).unwrap();
    check_balance(&result);
    near(result.open_area_fraction, 1.);
    let [my, mz] = lifted.local_bending_knm;
    let total = lifted.axial_kn + result.pressure_thrust_kn;
    for (j, &f) in result.stud_loads_kn.iter().enumerate() {
        let a = TAU * (j as f64 + 0.5) / 3.;
        near(
            f,
            (total + 2. * (mz * a.cos() - my * a.sin()) / 0.104045) / 3.,
        );
    }
}
