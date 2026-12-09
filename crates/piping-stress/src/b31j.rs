//! ASME B31J-2017 bend flexibility/stress intensification factors and
//! ASME B31.3 cycle factor & pressure design thickness helpers.

use piping_ir::MaterialSpec;

/// ASME B31J-2017 Table 1-1 item 1.1 bend flexibility and stress intensification
/// factors `(k, i_in, i_out)`, including Note (4) internal pressure stiffening.
///
/// Arguments:
/// - `od_m`: pipe outside diameter (m)
/// - `wall_m`: nominal pipe wall thickness (m)
/// - `bend_radius_m`: bend centerline radius `R1` (m)
/// - `pressure_pa`: internal gage pressure (Pa)
/// - `e_mpa`: ambient Young's modulus (MPa)
///
/// Returns `(k, i_in, i_out)`, each floored at `1.0`.
pub fn b31j_bend_factors(
    od_m: f64,
    wall_m: f64,
    bend_radius_m: f64,
    pressure_pa: f64,
    e_mpa: f64,
) -> (f64, f64, f64) {
    let r_m = 0.5 * (od_m - wall_m);
    if !(r_m > 0.0
        && wall_m > 0.0
        && bend_radius_m > 0.0
        && od_m.is_finite()
        && wall_m.is_finite()
        && bend_radius_m.is_finite())
    {
        return (1.0, 1.0, 1.0);
    }

    let h = wall_m * bend_radius_m / (r_m * r_m);
    if !(h > 0.0 && h.is_finite()) {
        return (1.0, 1.0, 1.0);
    }

    let p_mpa = pressure_pa.max(0.0) * 1e-6;
    let pe = if e_mpa > 0.0 && e_mpa.is_finite() && p_mpa.is_finite() {
        p_mpa / e_mpa
    } else {
        0.0
    };

    let rt = r_m / wall_m;
    let rr = bend_radius_m / r_m;
    let k_div = 1.0 + 6.0 * pe * rt.powf(7.0 / 3.0) * rr.powf(1.0 / 3.0);
    let i_div = 1.0 + 3.25 * pe * rt.powf(2.5) * rr.powf(2.0 / 3.0);

    let h_2_3 = h.powf(2.0 / 3.0);
    let k = (1.65 / h / k_div).max(1.0);
    let i_in = (0.9 / h_2_3 / i_div).max(1.0);
    let i_out = (0.75 / h_2_3 / i_div).max(1.0);

    (k, i_in, i_out)
}

/// ASME B31.3-2022 stress range factor `f` per eq. (1c): `f = 20·N^-0.333 ≤ f_m`, never below
/// 0.15 (footnote 4). `f_max` is `f_m` ([`max_stress_range_factor`]); `N = 0` is taken as one
/// cycle.
pub fn cycle_factor_f(cycles: u64, f_max: f64) -> f64 {
    let n = cycles.max(1) as f64;
    (20.0 * n.powf(-0.333)).min(f_max).max(0.15)
}

/// `f_m` of ASME B31.3-2022 eq. (1c): 1.2 for ferrous materials with a specified minimum
/// tensile strength ≤ 517 MPa at metal temperatures ≤ 371 °C, otherwise 1.0. `t_max_c` is the
/// highest metal temperature of the displacement cycle. Every catalog grade is a steel; a
/// `Custom` material has no tensile strength on record and gets 1.0.
pub fn max_stress_range_factor(mat: &MaterialSpec, t_max_c: f64) -> f64 {
    match mat.tensile_strength_mpa() {
        Some(su) if su <= 517.0 && t_max_c <= 371.0 => 1.2,
        _ => 1.0,
    }
}

/// Upper limit on `Sc` and `Sh` in ASME B31.3-2022 eqs. (1a) and (1b), MPa.
pub const SA_BASIC_STRESS_CAP_MPA: f64 = 138.0;

/// Allowable displacement stress range `S_A` (MPa) per ASME B31.3-2022 §302.3.5(d): eq. (1a)
/// `f·(1.25·Sc + 0.25·Sh)`, plus `Sh − SL` when `Sh > SL` (eq. (1b)), with `Sc` and `Sh`
/// limited to 138 MPa. `sc_mpa` and `sh_mpa` are the basic allowables at the lowest and highest
/// metal temperatures of the cycle. Decreases as `sl_mpa` grows.
pub fn allowable_displacement_range_mpa(f: f64, sc_mpa: f64, sh_mpa: f64, sl_mpa: f64) -> f64 {
    let sc = sc_mpa.min(SA_BASIC_STRESS_CAP_MPA);
    let sh = sh_mpa.min(SA_BASIC_STRESS_CAP_MPA);
    f * (1.25 * sc + 0.25 * sh + (sh - sl_mpa).max(0.0))
}

/// Minimum required nominal wall thickness (m) for internal design pressure per
/// ASME B31.3 para. 304.1.1 / 304.1.2 eq. (3a), including corrosion allowance
/// and mill under-tolerance:
///
/// `t_p = P * D / (2 * (S * E * W + P * Y))`
/// `t_req_nom = (t_p + corrosion_m) / (1 - mill_tol)`
pub fn pressure_design_thickness_m(
    p_pa: f64,
    od_m: f64,
    s_mpa: f64,
    e_quality: f64,
    w_weld: f64,
    y_coeff: f64,
    corrosion_m: f64,
    mill_tol: f64,
) -> f64 {
    let p_mpa = p_pa.max(0.0) * 1e-6;
    let c = corrosion_m.max(0.0);
    let mill_factor = 1.0 - mill_tol;
    if !(od_m > 0.0 && mill_factor > 0.0 && p_mpa.is_finite()) {
        return f64::INFINITY;
    }
    if p_mpa == 0.0 {
        return c / mill_factor;
    }
    let denom = 2.0 * (s_mpa * e_quality * w_weld + p_mpa * y_coeff);
    if !(denom > 0.0 && denom.is_finite()) {
        return f64::INFINITY;
    }
    let t_p = (p_mpa * od_m) / denom;
    (t_p + c) / mill_factor
}
