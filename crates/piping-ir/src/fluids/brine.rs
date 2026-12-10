//! Reference-composition seawater equations from the MIT seawater library.
//! https://web.mit.edu/seawater/

use super::{bounded, FluidProperties};

/// Joint validity: 0–180 °C, 0–150 g/kg, liquid up to 12 MPa.
/// Viscosity is evaluated on the authors' reference isobar (P0).
pub(super) fn seawater(t: f64, s: f64, p: f64, warnings: &mut Vec<String>) -> FluidProperties {
    let t = bounded(t, 0.0, 180.0, "Seawater temperature (°C)", warnings);
    let s = bounded(s, 0.0, 150.0, "Seawater salinity (g/kg)", warnings);
    let k = t + 273.15;
    // Nayar et al. (2016), vapour-pressure correlation (Table 4):
    // p_s = p_water exp(b1 S + b2 S²). The pure-water term is the
    // Hyland & Wexler saturation-pressure equation reproduced there.
    let vapor = (-5800.2206 / k + 1.3914993 - 0.048640239 * k + 4.1764768e-5 * k * k
        - 1.4452093e-8 * k.powi(3)
        + 6.5459673 * k.ln()
        - 4.5818e-4 * s
        - 2.0443e-6 * s * s)
        .exp();
    let p0 = if t < 100.0 { 0.101325 } else { vapor * 1e-6 };
    let p = bounded(
        p * 1e-6,
        vapor * 1e-6,
        12.0,
        "Seawater absolute pressure (MPa)",
        warnings,
    );

    // Sharqawy et al. (2010), Eq. (8): polynomial rho0(T,S).
    // Nayar et al. (2016), rho = rho0 exp(integral[p0,p] kappa_T dP).
    let salt = s / 1000.0;
    let rho0 = 999.92293295
        + t * (0.020341179217
            + t * (-0.0061624591598 + t * (2.2614664708e-5 - t * 4.6570659168e-8)))
        + salt
            * (802.00240891 + t * (-2.0005183488 + t * (0.016771024982 - t * 3.0600536746e-5))
                - 1.6132224742e-5 * salt * t * t);
    let compressibility_0 = 5.0792e-4
        + t * (-3.4168e-6
            + t * (5.6931e-8 + t * (-3.7263e-10 + t * (1.4465e-12 - t * 1.7058e-15))))
        + s * (-1.1077e-6 + t * (5.5584e-9 - t * 4.2539e-11));
    let compressibility_p = -1.3389e-6 + 4.8603e-9 * t - 6.8039e-13 * t.powi(3) + 8.3702e-9 * s;
    let rho = rho0 * ((p - p0) * (compressibility_0 + 0.5 * (p + p0) * compressibility_p)).exp();

    if p > p0 + 0.1 {
        warnings.push(
            "Seawater viscosity uses the reference isobar; pressure dependence is unavailable"
                .into(),
        );
    }
    // Sharqawy et al. (2010), Eq. (22): mu_sw = mu_w (1 + A s + B s²).
    let mu_water =
        4.2844324477e-5 + 1.0 / (0.15700386464 * (t + 64.992620050).powi(2) - 91.296496657);
    let a = 1.540913604 + t * (0.019981117208 - t * 9.5203865864e-5);
    let b = 7.9739318223 + t * (-0.075614568881 + t * 4.7237011074e-4);

    // Sharqawy et al. (2010), cp0(T68, S); Nayar et al. (2016), Table 8
    // (with authors' correction), cp = cp0 + (P-P0) · polynomial(T,S).
    let k68 = 1.00024 * k;
    let cp_a = 5.328 + s * (-0.0976 + 4.04e-4 * s);
    let cp_b = -6.913e-3 + s * (7.351e-4 - 3.15e-6 * s);
    let cp_c = 9.6e-6 + s * (-1.927e-6 + 8.23e-9 * s);
    let cp_d = 2.5e-9 + s * (1.666e-9 - 7.125e-12 * s);
    let cp0 = 1000.0 * (cp_a + k68 * (cp_b + k68 * (cp_c + k68 * cp_d)));
    let cp_p = -3.1118
        + t * (0.0157 + t * (5.1014e-5 - t * 1.0302e-6))
        + s * (0.0107 + t * (-3.9716e-5 + t * (3.2088e-8 + t * 1.0119e-9)));
    FluidProperties {
        density_kg_m3: rho,
        dynamic_viscosity_pa_s: mu_water * (1.0 + a * salt + b * salt * salt),
        vapor_pressure_pa: vapor,
        specific_heat_j_kg_k: Some(cp0 + (p - p0) * cp_p),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seawater_matches_mit_property_tables() {
        // MIT 2017 property tables (2023 revision), 20 °C, 40 g/kg.
        // Tolerances of one final digit for tables 2, 11, 16, 21, 28 and 35.
        let at_atm = seawater(20.0, 40.0, 101325.0, &mut Vec::new());
        assert!((at_atm.density_kg_m3 - 1028.8).abs() < 0.1);
        assert!((at_atm.dynamic_viscosity_pa_s - 0.001089).abs() < 1e-6);
        assert!((at_atm.vapor_pressure_pa - 2289.0).abs() < 1.0);
        assert!((at_atm.specific_heat_j_kg_k.unwrap() - 3973.4).abs() < 0.1);
        let at_7mpa = seawater(20.0, 40.0, 7e6, &mut Vec::new());
        assert!((at_7mpa.density_kg_m3 - 1031.7).abs() < 0.1);
        assert!((at_7mpa.specific_heat_j_kg_k.unwrap() - 3956.9).abs() < 0.1);
    }
}
