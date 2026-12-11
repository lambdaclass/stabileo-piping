//! Vessel nozzle shell model against closed-form solutions (`piping_stress::nozzles`).
//!
//! - Flat circular plate clamped at its outer edge with a rigid boss at the centre (an annular
//!   plate, Kirchhoff theory): stiffness to a central axial force and the surface bending
//!   stress at the boss, by direct solution of the plate equation with the boundary
//!   conditions (w = w' = 0 at the outer edge, w' = 0 and the shear of the load at the boss).
//! - Unpierced thin cylinder under internal pressure: hoop P·D/(2t) on the mean diameter,
//!   axial half of it, von Mises (√3/2)·hoop.

use std::f64::consts::PI;

use piping_stress::api610::Load6;
use piping_stress::nozzles::{
    check_vessel_nozzle, nozzle_local_stresses, nozzle_stiffness_selected, LocalStressCategory,
    NozzleDof, NozzleLoad, NozzleLocalCaseInput, NozzleMesh, NozzleShell, SupportRowKind,
    VesselNozzleRow, VesselNozzleSpec,
};

fn check(quantity: &str, reference: f64, computed: f64, rel: f64) {
    let pass = (computed - reference).abs() <= rel * reference.abs();
    piping_vv::record(
        env!("CARGO_CRATE_NAME"),
        quantity,
        reference,
        computed,
        piping_vv::Tol::Rel(rel),
        pass,
    );
    assert!(pass, "{quantity}: {computed} vs {reference}");
}

/// Axial stiffness (kN/m) of an annular plate clamped at `b`, with a rigid boss of radius `a`.
fn annular_plate_stiffness(a: f64, b: f64, t: f64, e_mpa: f64, nu: f64) -> f64 {
    let d = (e_mpa * 1000.0 * t.powi(3)) / (12.0 * (1.0 - nu * nu));
    let k = 1.0 / (8.0 * PI * d);
    let r1 = -k * a * (2.0 * a.ln() + 1.0);
    let r2 = -k * b * (2.0 * b.ln() + 1.0);
    let det = 2.0 * a / b - 2.0 * b / a;
    let bb = (r1 / b - r2 / a) / det;
    let cc = (2.0 * a * r2 - 2.0 * b * r1) / det;
    let delta =
        bb * (a * a - b * b) + cc * (a / b).ln() + k * (a * a * a.ln() - b * b * b.ln());
    1.0 / delta.abs()
}

/// Radial bending moment per unit length (kN·m/m) at the boss of the same plate under `w` kN.
fn boss_moment(a: f64, b: f64, t: f64, e_mpa: f64, nu: f64, w: f64) -> f64 {
    let d = (e_mpa * 1000.0 * t.powi(3)) / (12.0 * (1.0 - nu * nu));
    let k = w / (8.0 * PI * d);
    let r1 = -k * a * (2.0 * a.ln() + 1.0);
    let r2 = -k * b * (2.0 * b.ln() + 1.0);
    let det = 2.0 * a / b - 2.0 * b / a;
    let bb = (r1 / b - r2 / a) / det;
    let cc = (2.0 * a * r2 - 2.0 * b * r1) / det;
    let w1 = 2.0 * bb * a + cc / a + k * (2.0 * a * a.ln() + a);
    let w2 = 2.0 * bb - cc / (a * a) + k * (2.0 * a.ln() + 3.0);
    -d * (w2 + (nu * w1) / a)
}

/// Annular plate b = 1 m, t = 10 mm, boss a = 0.1 m: the fine mesh is within 5 % of the plate
/// solution and has less than half the error of the coarse mesh (64 spokes, about 6 % off);
/// the boss surface stress within 5 %.
#[test]
fn flat_plate_stiffness_and_boss_stress_match_annular_plate_theory() {
    let (a, b, t, e_mpa, nu) = (0.1, 1.0, 0.01, 200_000.0, 0.3);
    let g = NozzleShell::flat_plate(b, t, 2.0 * a, e_mpa, nu);

    let exact_k = annular_plate_stiffness(a, b, t, e_mpa, nu);
    let k_of = |mesh: NozzleMesh| {
        nozzle_stiffness_selected(&g, Some(&mesh), &[NozzleDof::Radial]).unwrap()
            [&NozzleDof::Radial]
    };
    let coarse_k = k_of(NozzleMesh { spokes: 64, h_max: None });
    let fine_k = k_of(NozzleMesh {
        spokes: 96,
        h_max: Some(0.025),
    });
    check("annular plate axial stiffness, 96 spokes h ≤ 25 mm, kN/m", exact_k, fine_k, 0.05);
    assert!(
        (fine_k - exact_k).abs() < (coarse_k - exact_k).abs() / 2.0,
        "expected mesh refinement to cut the error by more than 2x"
    );

    // Bending only (no membrane) at the boss; von Mises of σ_r and σ_θ = ν·σ_r at the surface.
    let sigma = (6.0 * boss_moment(a, b, t, e_mpa, nu, 1.0).abs()) / (t * t) / 1000.0;
    let exact_vm = sigma * (1.0 - nu + nu * nu).sqrt();
    let st = nozzle_local_stresses(
        &g,
        &[NozzleLocalCaseInput {
            load: NozzleLoad {
                radial: 1.0,
                ..NozzleLoad::zero()
            },
            pressure_mpa: 0.0,
        }],
        None,
    )
    .unwrap();
    assert!(st[0].membrane < 1e-6 * st[0].surface);
    check("boss surface von Mises stress under 1 kN, MPa", exact_vm, st[0].surface, 0.05);
}

fn separator_nozzle() -> VesselNozzleSpec {
    VesselNozzleSpec {
        node_id: 17,
        name: "N1".into(),
        vessel_od_m: 1.5,
        vessel_wall_m: 0.012,
        vessel_axis: [0.0, 0.0, 1.0],
        nozzle_od_m: 0.1683,
        nozzle_wall_m: Some(0.00711),
        nozzle_length_m: 0.0,
        allowable_mpa: 138.0,
        design_pressure_pa: None,
        operating_pressure_pa: None,
        e_mpa: None,
        nu: None,
        nozzle_axis: None,
        mesh: None,
    }
}

fn row(label: &str, kind: SupportRowKind, pressure_pa: f64) -> VesselNozzleRow {
    VesselNozzleRow {
        label: label.into(),
        kind,
        condition_id: None,
        load: Load6::zero(),
        pressure_pa,
    }
}

/// Pressure-only membrane stress is that of the unpierced cylinder. The pressure is not an FE
/// load in this model (see `nozzle_local_stresses`), so this checks the superposition path and
/// the Pa → MPa and diameter conventions, not the shell solve.
#[test]
fn vessel_nozzle_pressure_only_matches_thin_cylinder_hoop_stress() {
    let spec = separator_nozzle();
    let p_pa = 1.5e6;
    let res = check_vessel_nozzle(
        &spec,
        [-1.0, 0.0, 0.0],
        &[
            row("SUS", SupportRowKind::Sus, p_pa),
            row("OPE", SupportRowKind::Ope, p_pa),
            row("EXP", SupportRowKind::Exp, p_pa),
            row("HYD", SupportRowKind::Hyd, p_pa),
        ],
    )
    .unwrap();
    let d_mean = spec.vessel_od_m - spec.vessel_wall_m;
    let hoop = (p_pa * 1e-6) * d_mean / (2.0 * spec.vessel_wall_m);
    let vm = hoop * 3.0_f64.sqrt() / 2.0;

    assert_eq!(res.cases.len(), 3, "HYD is not a checked case");
    let sus = &res.cases[0];
    assert_eq!(sus.category, LocalStressCategory::Pl);
    check("SUS membrane von Mises (√3/2)·P·D/(2t), MPa", vm, sus.membrane_mpa, 1e-9);
    check("SUS membrane + bending von Mises, MPa", vm, sus.membrane_bending_mpa, 1e-9);
    assert!((sus.limit_mpa - 1.5 * 138.0).abs() < 1e-12);
    assert!((sus.ratio - vm / 207.0).abs() < 1e-12);
    assert!(sus.passed);

    let ope = &res.cases[1];
    assert_eq!(ope.category, LocalStressCategory::PlPbQ);
    check("OPE P_L + P_b + Q von Mises, MPa", vm, ope.stress_mpa, 1e-9);
    assert!((ope.limit_mpa - 3.0 * 138.0).abs() < 1e-12);

    // EXP is the range between SUS and OPE at constant pressure: no pressure term.
    let exp = &res.cases[2];
    assert_eq!(exp.pressure_mpa, 0.0);
    assert!(exp.membrane_bending_mpa < 1e-9);
    assert_eq!(res.passed, Some(true));

    // Frame of a -X nozzle on a vertical vessel; the global stiffness is a permutation.
    let frame = res.frame.unwrap();
    assert_eq!(frame.n, [-1.0, 0.0, 0.0]);
    let k = res.stiffness.unwrap();
    let gk = res.global_stiffness.unwrap();
    for (global, local) in [
        (gk.tx, k.radial),
        (gk.tz, k.longitudinal_shear),
        (gk.rx, k.torsion),
        (gk.rz, k.circumferential_moment),
    ] {
        assert!((global - local).abs() <= 1e-9 * local, "{global} vs {local}");
    }
}
