//! Force-method reference for the restrained quarter bend in docs/CORE_3_VALIDATION.md.
//! All lengths in m, forces in kN. The redundant is the X reaction at the outlet.
use piping_ir::PipingNetwork;
use piping_stress::{solve_stress, AllowableRangeEquation, StressOptions};
use piping_vv::Tol;
use std::f64::consts::PI;

const R: f64 = 0.2286;
const OD: f64 = 0.1683;
const ID: f64 = OD - 2. * 0.00711;
const E: f64 = 200e6;
const AREA: f64 = PI * (OD * OD - ID * ID) / 4.;
const I: f64 = PI * (OD * OD * OD * OD - ID * ID * ID * ID) / 64.;
const Z: f64 = 2. * I / OD;

fn request() -> (PipingNetwork, StressOptions) {
    let q: serde_json::Value =
        serde_json::from_str(include_str!("../../../docs/examples/pressure-elbow.json")).unwrap();
    (
        serde_json::from_value(q["network"].clone()).unwrap(),
        serde_json::from_value(q["options"].clone()).unwrap(),
    )
}

// Integral of N_i N_j / EA + k M_i M_j / EI over both tangents and the exact circular arc.
fn circular_cxx(k: f64) -> f64 {
    let b = 2. - R;
    (3. - R + PI * R / 4.) / (E * AREA)
        + (4. * (3. - R)
            + b.powi(3) / 3.
            + k * R * (b * b * PI / 2. + 2. * b * R + R * R * PI / 4.))
            / (E * I)
}

// Integrate the same unit-load products exactly on the eight straight chords used by the model.
// A unit X force at (3,2) gives Mz = -(2-y), a unit Y force gives Mz = 3-x.
fn chord_flexibility(k: f64) -> (f64, f64) {
    let mut xx = 0.;
    let mut xy = 0.;
    let (mut x, mut y) = (0., 0.);
    for j in 0..=9 {
        let a = f64::from(j) * PI / 16.;
        let (u, v) = if j == 9 {
            (3., 2.)
        } else {
            (3. - R + R * a.sin(), R - R * a.cos())
        };
        let (dx, dy) = (u - x, v - y);
        let len = dx.hypot(dy);
        let (mx, my) = ((y + v) / 2. - 2., 3. - (x + u) / 2.);
        let flex = if j == 0 || j == 9 { 1. } else { k };
        xx += dx * dx / (len * E * AREA) + flex * len * (mx * mx + dy * dy / 12.) / (E * I);
        xy += dx * dy / (len * E * AREA) + flex * len * (mx * my - dx * dy / 12.) / (E * I);
        (x, y) = (u, v);
    }
    (xx, xy)
}

fn check(name: &str, expected: f64, actual: f64, tol: Tol) {
    let pass = tol.accepts(expected, actual);
    piping_vv::record(env!("CARGO_CRATE_NAME"), name, expected, actual, tol, pass);
    assert!(pass, "{name}: expected {expected}, got {actual}");
}

// Tabulated independently of the compiler. Pressure in kPa, flexibility and in-plane SIF.
fn factors(id: &str) -> (f64, f64, f64) {
    match id {
        "HOT_LOW" | "COLD_LOW" => (100., 6.586008819716613, 2.2633137611842433),
        "HOT_HIGH" | "COLD_HIGH" => (8000., 6.005212417429273, 2.0369573826160696),
        _ => panic!("unknown condition {id}"),
    }
}

fn thermal_strain(id: &str) -> f64 {
    if id.starts_with("HOT") {
        60. * 1.2e-5
    } else {
        0.
    }
}

/// Pressure changes both the free extension and the in-plane flexibility of a restrained elbow.
#[test]
fn restrained_elbow_by_virtual_work() {
    let (net, opts) = request();
    assert!(opts.enable_bourdon);
    let result = solve_stress(&net, &opts).unwrap();
    assert!(result.converged && !result.passed);
    assert_eq!(result.condition_reactions.len(), 4);
    for c in &result.condition_reactions {
        let id = &c.condition_id;
        let (p, k, _) = factors(id);
        let (xx, xy) = chord_flexibility(k);
        let pressure = 0.4 * p * PI * ID * ID / (4. * E * AREA);
        let strain = pressure + thermal_strain(id);
        let fx = -3. * strain / xx;
        let tip = c.reactions.iter().find(|r| r.node_id == 3).unwrap();
        let d = result
            .condition_displacements
            .iter()
            .find(|d| d.condition_id == *id)
            .unwrap()
            .displacements
            .iter()
            .find(|d| d.node_id == 3)
            .unwrap();
        check(
            &format!("{id} circular arc OPE Fx [kN]"),
            -3. * strain / circular_cxx(k),
            tip.ope_force_kn[0],
            Tol::Rel(0.001),
        );
        check(
            &format!("{id} chord OPE Fx [kN]"),
            fx,
            tip.ope_force_kn[0],
            Tol::Abs(1e-8),
        );
        check(
            &format!("{id} chord SUS Fx [kN]"),
            -3. * pressure / xx,
            tip.sus_force_kn[0],
            Tol::Abs(1e-8),
        );
        check(
            &format!("{id} chord OPE Uy [mm]"),
            1000. * (2. * strain + fx * xy),
            1000. * d.ope.translation_m[1],
            Tol::Abs(1e-7),
        );
    }
}

// Peak displacement stress in MPa at the bend and on the outlet tangent.
fn displacement_ranges(df: f64, sif: f64) -> [(usize, f64); 2] {
    let bend = df * ((PI / 32.).cos() / AREA + sif * 2. / Z) / 1000.;
    let outlet = df * (2. - R) / Z / 1000.;
    [(1, bend), (2, outlet)]
}

/// The displacement component of all six pairs survives reversal and removal of Bourdon strain.
/// A numerical match never clears the separate review required by a change of pressure.
#[test]
fn displacement_component_with_pressure_stiffening() {
    let (mut net, mut opts) = request();
    // With equal allowable at every end, the highest ratio is at the peak stress.
    assert_eq!(opts.allowable_range_equation, AllowableRangeEquation::Eq1a);
    for reverse in [false, true] {
        if reverse {
            net.conditions.reverse();
        }
        for bourdon in [true, false] {
            opts.enable_bourdon = bourdon;
            let result = solve_stress(&net, &opts).unwrap();
            assert!(result.converged && !result.passed);
            assert_eq!(result.condition_ranges.len(), 6);
            for pair in &result.condition_ranges {
                let (a, b) = (&pair.from_condition, &pair.to_condition);
                let (pa, ka, ia) = factors(a);
                let (pb, kb, ib) = factors(b);
                assert_eq!(pair.verified, pa == pb);
                let df = 3.
                    * (thermal_strain(a) / chord_flexibility(ka).0
                        - thermal_strain(b) / chord_flexibility(kb).0)
                        .abs();
                for (edge, expected) in displacement_ranges(df, ia.max(ib)) {
                    let actual = pair
                        .edges
                        .iter()
                        .find(|e| e.edge_id == edge)
                        .unwrap()
                        .se_mpa;
                    let name =
                        format!("{a} to {b}, Bourdon {bourdon}, E{edge} displacement range [MPa]");
                    check(&name, expected, actual, Tol::Abs(1e-7));
                }
            }
        }
    }
}

/// Independent scalar compatibility at the outlet. Gravity and the vertical seat
/// decouple from the horizontal problem because this guide has zero friction.
fn guide_response(id: &str, bourdon: bool, movement: f64, operating: bool) -> [f64; 3] {
    let (p, k, _) = factors(id);
    let (xx, xy) = chord_flexibility(k);
    let pressure = if bourdon {
        0.4 * p * PI * ID * ID / (4. * E * AREA)
    } else {
        0.
    };
    let strain = pressure + if operating { thermal_strain(id) } else { 0. };
    let travel = 3. * strain - if operating { movement } else { 0. };
    let overtravel = travel.signum() * (travel.abs() - 0.00015).max(0.);
    // Path between N1 and N3, including eight chords and both cut-back tangents.
    let span = 5. - 2. * R + 16. * R * (PI / 32.).sin();
    let kn = 10_000. * 3. * E * I / span.powi(3);
    let fx = -overtravel / (xx + 1. / kn);
    [fx, 3. * strain + xx * fx, 2. * strain + xy * fx]
}

#[test]
fn pressure_elbow_with_moving_guide_changes_contact_face() {
    let q: serde_json::Value =
        serde_json::from_str(include_str!("../../../docs/examples/pressure-guide.json")).unwrap();
    let mut net: PipingNetwork = serde_json::from_value(q["network"].clone()).unwrap();
    let mut opts: StressOptions = serde_json::from_value(q["options"].clone()).unwrap();
    let movement = net.nodes[2].imposed_displacement_m.unwrap()[0];
    assert_eq!(movement, 0.0022);
    for dx in [movement, 0.] {
        net.nodes[2].imposed_displacement_m = Some([dx, 0., 0.]);
        for bourdon in [true, false] {
            opts.enable_bourdon = bourdon;
            let result = solve_stress(&net, &opts).unwrap();
            assert!(result.used_nonlinear_contact && result.converged && !result.passed);
            assert_eq!(result.condition_reactions.len(), 4);
            let near = |case: &str, name: &str, actual: f64, expected: f64, tol: f64| {
                assert!(
                    (actual - expected).abs() <= tol,
                    "{case}, guide dx={dx}, Bourdon={bourdon}, {name}: expected {expected}, got {actual}"
                );
            };
            for c in &result.condition_reactions {
                let id = &c.condition_id;
                let guide = c.reactions.iter().find(|r| r.node_id == 3).unwrap();
                let anchor = c.reactions.iter().find(|r| r.node_id == 1).unwrap();
                let d = result
                    .condition_displacements
                    .iter()
                    .find(|d| d.condition_id == *id)
                    .unwrap()
                    .displacements
                    .iter()
                    .find(|d| d.node_id == 3)
                    .unwrap();
                for (operating, force, base, moment, u) in [
                    (
                        false,
                        guide.sus_force_kn,
                        anchor.sus_force_kn,
                        anchor.sus_moment_knm,
                        d.sus.translation_m,
                    ),
                    (
                        true,
                        guide.ope_force_kn,
                        anchor.ope_force_kn,
                        anchor.ope_moment_knm,
                        d.ope.translation_m,
                    ),
                ] {
                    let case = format!("{id} {}", if operating { "OPE" } else { "SUS" });
                    let [fx, ux, uy] = guide_response(id, bourdon, dx, operating);
                    near(&case, "guide Fx", force[0], fx, 1e-8);
                    near(&case, "anchor Fx", base[0], -fx, 1e-8);
                    near(&case, "anchor Mz", moment[2], 2. * fx, 1e-8);
                    near(&case, "guide Ux", u[0], ux, 1e-10);
                    near(&case, "guide Uy", u[1], uy, 1e-10);
                }
            }
            assert_eq!(result.condition_ranges.len(), 6);
            for pair in &result.condition_ranges {
                let (a, b) = (&pair.from_condition, &pair.to_condition);
                let (pa, _, ia) = factors(a);
                let (pb, _, ib) = factors(b);
                assert_eq!(pair.verified, pa == pb);
                let increment = |id: &str| {
                    guide_response(id, bourdon, dx, true)[0]
                        - guide_response(id, bourdon, dx, false)[0]
                };
                let df = (increment(a) - increment(b)).abs();
                for (edge, expected) in displacement_ranges(df, ia.max(ib)) {
                    let actual = pair
                        .edges
                        .iter()
                        .find(|e| e.edge_id == edge)
                        .unwrap()
                        .se_mpa;
                    near(
                        &format!("{a} to {b}"),
                        &format!("E{edge} S_E"),
                        actual,
                        expected,
                        1e-7,
                    );
                }
            }
        }
    }
}
