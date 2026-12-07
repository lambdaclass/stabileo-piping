//! ASME B31J-2017 bend flexibility/stress intensification factors and
//! ASME B31.3 cycle factor & pressure design thickness helpers.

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

/// ASME B31.3 stress range factor `f` per eq. (1d):
/// `1.0` for `cycles <= 7000`, otherwise `min(1.0, 6.0 * N^(-0.2))` with floor `0.15`.
pub fn cycle_factor_f(cycles: u64) -> f64 {
    if cycles <= 7_000 {
        return 1.0;
    }
    (6.0 * (cycles as f64).powf(-0.2)).clamp(0.15, 1.0)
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
