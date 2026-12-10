//! Liquid water per the International Association for the Properties of Water and Steam.

use super::FluidProperties;

/// IAPWS R7-97(2012), Region 1, Eq. (7) and Tables 2–4.
/// Inputs must satisfy 273.15 ≤ T ≤ 623.15 K and p_sat(T) ≤ p ≤ 100 MPa.
/// https://iapws.org/technical-guidance/release/IF97-Rev
pub(super) fn liquid(temperature_k: f64, pressure_pa: f64) -> FluidProperties {
    // Table 2: I, J, n for gamma = sum n (7.1 - pi)^I (tau - 1.222)^J.
    const TERMS: [(i32, i32, f64); 34] = [
        (0, -2, 0.146_329_712_131_67),
        (0, -1, -0.845_481_871_691_14),
        (0, 0, -3.756_360_367_204),
        (0, 1, 3.385_516_916_838_5),
        (0, 2, -0.957_919_633_878_72),
        (0, 3, 0.157_720_385_132_28),
        (0, 4, -0.016_616_417_199_501),
        (0, 5, 0.000_812_146_299_835_68),
        (1, -9, 0.000_283_190_801_238_04),
        (1, -7, -0.000_607_063_015_658_74),
        (1, -1, -0.018_990_068_218_419),
        (1, 0, -0.032_529_748_770_505),
        (1, 1, -0.021_841_717_175_414),
        (1, 3, -5.283_835_796_993e-5),
        (2, -3, -4.718_432_107_326_7e-4),
        (2, 0, -3.000_178_079_302_6e-4),
        (2, 1, 4.766_139_390_698_7e-5),
        (2, 3, -4.414_184_533_084_6e-6),
        (2, 17, -7.269_499_629_759_4e-16),
        (3, -4, -3.167_964_484_505_4e-5),
        (3, 0, -2.827_079_798_531_2e-6),
        (3, 6, -8.520_512_812_010_3e-10),
        (4, -5, -2.242_528_190_8e-6),
        (4, -2, -6.517_122_289_560_1e-7),
        (4, 10, -1.434_172_993_792_4e-13),
        (5, -8, -4.051_699_686_011_7e-7),
        (8, -11, -1.273_430_174_164_1e-9),
        (8, -6, -1.742_487_123_063_4e-10),
        (21, -29, -6.876_213_129_553_1e-19),
        (23, -31, 1.447_830_782_852_1e-20),
        (29, -38, 2.633_578_166_279_5e-23),
        (30, -39, -1.194_762_264_007_1e-23),
        (31, -40, 1.822_809_458_140_4e-24),
        (32, -41, -9.353_708_729_245_8e-26),
    ];
    const R: f64 = 461.526;
    const PRESSURE_SCALE_PA: f64 = 16.53e6;
    let tau = 1386.0 / temperature_k;
    let x = 7.1 - pressure_pa / PRESSURE_SCALE_PA;
    let y = tau - 1.222;
    let mut gamma_pi = 0.0;
    let mut gamma_tau_tau = 0.0;
    for (i, j, n) in TERMS {
        if i != 0 {
            gamma_pi -= n * f64::from(i) * x.powi(i - 1) * y.powi(j);
        }
        if j != 0 && j != 1 {
            gamma_tau_tau += n * f64::from(j * (j - 1)) * x.powi(i) * y.powi(j - 2);
        }
    }
    let density = PRESSURE_SCALE_PA / (gamma_pi * R * temperature_k);
    FluidProperties {
        density_kg_m3: density,
        dynamic_viscosity_pa_s: viscosity(temperature_k, density),
        vapor_pressure_pa: saturation_pressure(temperature_k),
        specific_heat_j_kg_k: Some(-R * tau * tau * gamma_tau_tau),
    }
}

/// IAPWS R7-97(2012), Region 4, Eq. (30), Table 34 (273.15–647.096 K).
pub(super) fn saturation_pressure(t: f64) -> f64 {
    let theta = t - 0.238_555_575_678_49 / (t - 650.175_348_447_98);
    let a = theta * theta + 1_167.052_145_276_7 * theta - 724_213.167_032_06;
    let b = -17.073_846_940_092 * theta * theta + 12_020.824_702_47 * theta - 3_232_555.032_233_3;
    let c = 14.915_108_613_53 * theta * theta - 4_823.265_736_159_1 * theta + 405_113.405_420_57;
    1e6 * (2.0 * c / (-b + (b * b - 4.0 * a * c).sqrt())).powi(4)
}

/// IAPWS R12-08, Eqs. (10)–(12), Tables 1–2. The prescribed industrial
/// approximation sets the near-critical enhancement to 1. Used here in Region 1.
/// https://iapws.org/technical-guidance/release/viscosity
fn viscosity(temperature_k: f64, density_kg_m3: f64) -> f64 {
    const TERMS: [(i32, i32, f64); 21] = [
        (0, 0, 0.520094),
        (1, 0, 0.0850895),
        (2, 0, -1.08374),
        (3, 0, -0.289555),
        (0, 1, 0.222531),
        (1, 1, 0.999115),
        (2, 1, 1.88797),
        (3, 1, 1.26613),
        (5, 1, 0.120573),
        (0, 2, -0.281378),
        (1, 2, -0.906851),
        (2, 2, -0.772479),
        (3, 2, -0.489837),
        (4, 2, -0.257040),
        (0, 3, 0.161913),
        (1, 3, 0.257399),
        (0, 4, -0.0325372),
        (3, 4, 0.0698452),
        (4, 5, 0.00872102),
        (3, 6, -0.00435673),
        (5, 6, -0.000593264),
    ];
    let t = temperature_k / 647.096;
    let r = density_kg_m3 / 322.0;
    let inv_t = 1.0 / t;
    let dilute =
        100.0 * t.sqrt() / (1.67752 + inv_t * (2.20462 + inv_t * (0.6366564 - inv_t * 0.241605)));
    let correction = TERMS
        .iter()
        .map(|&(i, j, h)| h * (inv_t - 1.0).powi(i) * (r - 1.0).powi(j))
        .sum::<f64>();
    dilute * (r * correction).exp() * 1e-6
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn if97_region_1_table_5_and_region_4_table_35() {
        // Published program verification points. Relative tolerance 5e-9 for
        // the rounding of v, cp and ps in the IAPWS tables.
        for (t, p, v, cp) in [
            (300.0, 3e6, 0.001_002_151_68, 4173.01218),
            (300.0, 80e6, 0.000_971_180_894, 4010.08987),
            (500.0, 3e6, 0.001_202_418_00, 4655.80682),
        ] {
            let state = liquid(t, p);
            assert!((state.density_kg_m3 * v - 1.0).abs() < 5e-9);
            assert!((state.specific_heat_j_kg_k.unwrap() / cp - 1.0).abs() < 5e-9);
        }
        for (t, p_sat) in [
            (300.0, 3536.58941),
            (500.0, 2_638_897.76),
            (600.0, 12_344_314.6),
        ] {
            assert!((saturation_pressure(t) / p_sat - 1.0).abs() < 5e-9);
        }
    }

    #[test]
    fn iapws_viscosity_table_4() {
        // R12-08 Table 4 in µPa·s, rounded to 1e-6 µPa·s.
        for (t, rho, mu) in [
            (298.15, 998.0, 889.735100),
            (298.15, 1200.0, 1437.649467),
            (373.15, 1000.0, 307.883622),
            (433.15, 1000.0, 217.685358),
        ] {
            assert!((viscosity(t, rho) * 1e6 - mu).abs() < 1e-6);
        }
    }
}
