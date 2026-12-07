//! Darcy–Weisbach friction factor evaluation across laminar, transitional,
//! and turbulent regimes with C1 continuity for Newton–Raphson convergence.

const RE_LAMINAR_MAX: f64 = 2100.0;
const RE_TURBULENT_MIN: f64 = 4000.0;
const TWO_OVER_LN10: f64 = 2.0 / std::f64::consts::LN_10;

/// Exact Colebrook–White friction factor and its derivative `df/dRe` via
/// 8 Newton–Raphson iterations seeded from the Swamee–Jain approximation.
fn colebrook_white_and_deriv(reynolds: f64, eps_d: f64) -> (f64, f64) {
    let re = reynolds.max(1.0);
    let a = eps_d / 3.7;
    let b = 2.51 / re;

    // Swamee–Jain seed for x = 1 / sqrt(f)
    let arg0 = (a + 5.74 / re.powf(0.9)).max(1e-30);
    let mut x = (-2.0 * arg0.log10()).max(0.5);

    // Solve g(x) = x + 2 * log10(a + b * x) = 0
    for _ in 0..8 {
        let arg = (a + b * x).max(1e-30);
        let g = x + 2.0 * arg.log10();
        let dg = 1.0 + TWO_OVER_LN10 * b / arg;
        x = (x - g / dg).max(0.1);
    }

    let f = 1.0 / (x * x);
    let arg = (a + b * x).max(1e-30);
    let c = TWO_OVER_LN10 * b / arg;
    // Implicit differentiation: dx/dRe = (c / (1 + c)) * (x / Re)
    // df/dRe = -2 * x^(-3) * dx/dRe = -2 * (f / Re) * (c / (1 + c))
    let df_dre = -2.0 * (f / re) * (c / (1.0 + c));
    (f, df_dre)
}

/// Evaluate Darcy–Weisbach friction factor `f` and its derivative `df/dRe`.
///
/// - Laminar (`Re < 2100`): `f = 64 / max(Re, 1)`.
/// - Turbulent (`Re > 4000`): Colebrook–White solved to `< 1e-12` via 8 Newton steps.
/// - Transition (`2100 <= Re <= 4000`): cubic Hermite interpolation matching both
///   value and first derivative at `Re = 2100` and `Re = 4000` (C1-continuous).
pub(crate) fn darcy_friction_and_deriv(reynolds: f64, relative_roughness: f64) -> (f64, f64) {
    let eps_d = relative_roughness.max(0.0);

    if reynolds < RE_LAMINAR_MAX {
        if reynolds <= 1.0 {
            return (64.0, 0.0);
        }
        let f = 64.0 / reynolds;
        let df_dre = -64.0 / (reynolds * reynolds);
        return (f, df_dre);
    }

    if reynolds > RE_TURBULENT_MIN {
        return colebrook_white_and_deriv(reynolds, eps_d);
    }

    // Smooth cubic Hermite interpolation across [2100, 4000]
    let h = RE_TURBULENT_MIN - RE_LAMINAR_MAX;
    let t = (reynolds - RE_LAMINAR_MAX) / h;

    let f1 = 64.0 / RE_LAMINAR_MAX;
    let m1 = -64.0 / (RE_LAMINAR_MAX * RE_LAMINAR_MAX);
    let (f2, m2) = colebrook_white_and_deriv(RE_TURBULENT_MIN, eps_d);

    let t2 = t * t;
    let t3 = t2 * t;

    let h00 = 2.0 * t3 - 3.0 * t2 + 1.0;
    let h10 = t3 - 2.0 * t2 + t;
    let h01 = -2.0 * t3 + 3.0 * t2;
    let h11 = t3 - t2;

    let dh00 = 6.0 * t2 - 6.0 * t;
    let dh10 = 3.0 * t2 - 4.0 * t + 1.0;
    let dh01 = -6.0 * t2 + 6.0 * t;
    let dh11 = 3.0 * t2 - 2.0 * t;

    let f = h00 * f1 + h10 * (h * m1) + h01 * f2 + h11 * (h * m2);
    let df_dre = (dh00 * f1 + dh10 * (h * m1) + dh01 * f2 + dh11 * (h * m2)) / h;

    (f.max(1e-6), df_dre)
}

/// Darcy–Weisbach friction factor `f(Re, ε/D)`.
///
/// - Laminar (`Re < 2100`): `64.0 / Re.max(1.0)`.
/// - Turbulent (`Re > 4000`): exact Colebrook–White via 8 Newton–Raphson
///   iterations seeded from Swamee–Jain (accurate to `< 1e-12`).
/// - Transition (`2100..=4000`): C1-continuous cubic Hermite interpolation
///   between the laminar branch at `Re = 2100` and Colebrook–White at `Re = 4000`.
pub fn darcy_friction_factor(reynolds: f64, relative_roughness: f64) -> f64 {
    darcy_friction_and_deriv(reynolds, relative_roughness).0
}
