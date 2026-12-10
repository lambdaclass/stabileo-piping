use super::{
    bounded, bracket, lerp, low_pressure_warning, validate_table, FluidProperties,
    VaporPressurePoint,
};

/// NIST Chemistry WebBook SRD 69, fluid C112403, saturated liquid, 0–200 °C.
/// Linear interpolation for density and cp; interpolate ln(mu) in T and
/// ln(p_sat) in 1/(T + 273.15). The saturation values approximate a
/// low-pressure liquid. Pure n-dodecane is a diesel surrogate (Antonov et al.,
/// IJMF 179 (2024) 104922, section 4), with its own composition and vapour pressure.
/// https://webbook.nist.gov/chemistry/fluid/
pub(super) fn dodecane(t: f64, p: f64, warnings: &mut Vec<String>) -> FluidProperties {
    let rows = [
        (0.0, 764.28, 2.2663, 1.7553, 2137.5),
        (25.0, 745.66, 1.3571, 17.878, 2212.4),
        (50.0, 727.17, 0.91483, 117.75, 2297.7),
        (75.0, 708.64, 0.66461, 555.97, 2390.1),
        (100.0, 689.88, 0.50761, 2026.9, 2487.0),
        (125.0, 670.73, 0.40111, 6027.5, 2586.7),
        (150.0, 650.99, 0.32427, 15242.0, 2688.3),
        (175.0, 630.44, 0.26598, 33841.0, 2791.1),
        (200.0, 608.82, 0.21992, 67635.0, 2895.2),
    ];
    low_pressure_warning(p, "n-Dodecane", warnings);
    let (a, b, x) = bracket(&rows, |r| r.0, t, "n-Dodecane temperature (°C)", warnings);
    let k = lerp(a.0, b.0, x) + 273.15;
    let inverse_temperature_fraction = x * (b.0 + 273.15) / k;
    FluidProperties {
        density_kg_m3: lerp(a.1, b.1, x),
        dynamic_viscosity_pa_s: lerp(f64::ln(a.2), f64::ln(b.2), x).exp() * 1e-3,
        vapor_pressure_pa: lerp(f64::ln(a.3), f64::ln(b.3), inverse_temperature_fraction).exp(),
        specific_heat_j_kg_k: Some(lerp(a.4, b.4, x)),
    }
}

/// Representative No. 2 diesel. Kedzierski (2006), NISTIR 7355, Appendix B,
/// Eqs. B.1 and B.2 for density and kinematic viscosity (mu = rho·nu).
/// Operational range 14–24.8 °C, the temperature span of the density measurements.
/// EPA AP-42 Chapter 7.1, Eq. 1-25 and Table 7.1-2, supplies a generic
/// vapour-pressure fit: psia = exp(A - B/T_R). Cragoe, Eq. (5), supplies
/// general petroleum cp using the NIST sample's gravity at 60 °F.
/// Vapour pressure and heat capacity for the NIST sample itself: not verified.
/// https://www.govinfo.gov/content/pkg/GOVPUB-C13-45f9240d9b5587d456bd31014400c1cc/pdf/GOVPUB-C13-45f9240d9b5587d456bd31014400c1cc.pdf
/// https://www.epa.gov/sites/default/files/2020-11/documents/ap42_chapter_7_section_7-1_revisions.pdf
pub(super) fn diesel_no2(t: f64, p: f64, warnings: &mut Vec<String>) -> FluidProperties {
    let t = bounded(t, 14.0, 24.8, "No. 2 diesel temperature (°C)", warnings);
    low_pressure_warning(p, "No. 2 diesel", warnings);
    let k = t + 273.15;
    let rho = 1056.29 - 0.700 * k;
    let nu = 4.434e-9 * (2020.17 / k).exp();
    let sg_at_60f = (1056.29 - 0.700 * (273.15 + (60.0 - 32.0) / 1.8)) / 999.016;
    FluidProperties {
        density_kg_m3: rho,
        dynamic_viscosity_pa_s: rho * nu,
        vapor_pressure_pa: (12.101 - 8907.0 / (1.8 * k)).exp() * crate::model::PA_PER_PSI,
        specific_heat_j_kg_k: Some(cragoe_cp(sg_at_60f, t * 1.8 + 32.0)),
    }
}

/// Stock-tank oil. Beggs & Robinson (1975), SPE-5434-PA, Table 1 and
/// USGS TM 7-C16 Eqs. (29)–(30), viscosity at 16–58 °API and 70–295 °F.
/// Cragoe (1929), NBS Misc. Pub. 97, Eq. (5) and Table 20, low-pressure
/// density (32–200 °F) and cp (SG 0.72–0.96, 32–750 °F).
/// Vapour pressure is linearly interpolated from sample-specific input.
/// https://doi.org/10.2118/5434-PA
/// https://pubs.usgs.gov/tm/07/c16/tm7c16.pdf
/// https://nvlpubs.nist.gov/nistpubs/Legacy/MP/nbsmiscellaneouspub97.pdf
pub(super) fn crude(
    t: f64,
    p: f64,
    api: f64,
    vapor: &[VaporPressurePoint],
    warnings: &mut Vec<String>,
) -> Result<FluidProperties, String> {
    if !api.is_finite() {
        return Err("Crude oil API gravity must be finite".into());
    }
    validate_table(vapor, |r| {
        (
            r.temperature_c,
            r.vapor_pressure_pa.is_finite() && r.vapor_pressure_pa >= 0.0,
        )
    })?;
    let api = bounded(api, 16.0, 58.0, "Crude oil gravity (°API)", warnings);
    let t_f = t * 1.8 + 32.0;
    let viscosity_t_f = bounded(
        t_f,
        70.0,
        295.0,
        "Beggs–Robinson temperature (°F)",
        warnings,
    );
    let density_t_f = bounded(
        t_f,
        32.0,
        200.0,
        "Cragoe density temperature (°F)",
        warnings,
    );
    let cp_t_f = bounded(
        t_f,
        32.0,
        750.0,
        "Cragoe heat capacity temperature (°F)",
        warnings,
    );
    low_pressure_warning(p, "Dead crude oil", warnings);
    let (a, b, x) = bracket(
        vapor,
        |r| r.temperature_c,
        t,
        "Crude oil vapour-pressure temperature (°C)",
        warnings,
    );
    let sg = 141.5 / (131.5 + api);
    let (rho, cp) = cragoe(sg, density_t_f, cp_t_f);
    Ok(FluidProperties {
        density_kg_m3: rho,
        dynamic_viscosity_pa_s: dead_oil_viscosity(api, viscosity_t_f),
        vapor_pressure_pa: lerp(a.vapor_pressure_pa, b.vapor_pressure_pa, x),
        specific_heat_j_kg_k: Some(cp),
    })
}

fn cragoe(sg: f64, density_t_f: f64, cp_t_f: f64) -> (f64, f64) {
    // Integrate (1/V60)dV/dT = A + 2B(T - 60), then conserve mass.
    let a = 10_f64.powf(0.835 + 0.70 / sg) * 1e-5;
    let b = 10_f64.powf(2.10 / sg - 1.20) * 1e-8;
    let delta = density_t_f - 60.0;
    let rho = 999.016 * sg / (1.0 + a * delta + b * delta * delta);
    (rho, cragoe_cp(sg, cp_t_f))
}

fn cragoe_cp(sg: f64, t_f: f64) -> f64 {
    (0.388 + 0.00045 * t_f) / sg.sqrt() * 4186.8
}

fn dead_oil_viscosity(api: f64, t_f: f64) -> f64 {
    let x = 10_f64.powf(3.0324 - 0.02023 * api) / t_f.powf(1.163);
    (x * std::f64::consts::LN_10).exp_m1() * 1e-3
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dodecane_against_nist_saturation_between_knots() {
        // NIST SRD 69, saturation by T, n-dodecane liquid rows. Relative
        // interpolation tolerances: rho 0.1%, mu 2.1%, psat 1.3%, cp 0.2%.
        for (t, rho, mu, pv, cp) in [
            (12.5, 754.94, 0.0017210, 5.9629, 2173.4),
            (62.5, 717.92, 0.00077390, 265.35, 2343.2),
            (112.5, 680.37, 0.00044967, 3575.2, 2536.6),
            (162.5, 640.83, 0.00029328, 23044.0, 2739.5),
        ] {
            let v = dodecane(t, 101325.0, &mut Vec::new());
            for (got, expected, tolerance) in [
                (v.density_kg_m3, rho, 0.001),
                (v.dynamic_viscosity_pa_s, mu, 0.021),
                (v.vapor_pressure_pa, pv, 0.013),
                (v.specific_heat_j_kg_k.unwrap(), cp, 0.002),
            ] {
                assert!(
                    (got / expected - 1.0).abs() < tolerance,
                    "{t} °C: {got} vs {expected}"
                );
            }
        }
    }

    #[test]
    fn diesel_against_nist_and_epa_reference_values() {
        let at_room = diesel_no2(297.6 - 273.15, 101325.0, &mut Vec::new());
        // NISTIR 7355, Appendix B, Table B.1 at 20 °C and room-temperature
        // viscosity measurement. Tolerances are the stated fit/measurement uncertainties.
        let at_20 = diesel_no2(20.0, 101325.0, &mut Vec::new());
        assert!((at_20.density_kg_m3 - 851.02).abs() < 0.2);
        assert!(
            (at_room.dynamic_viscosity_pa_s / at_room.density_kg_m3 * 1e6 - 3.93).abs() < 0.024
        );
        // AP-42 Table 7.1-2: tolerance 0.0005 psia (rounding of the table).
        // Cragoe Table 12: approximate interpolation at 34 °API, 60 °F,
        // tolerance 0.001 Btu/(lb °F), one printed digit.
        let at_60f = diesel_no2((60.0 - 32.0) / 1.8, 101325.0, &mut Vec::new());
        assert!((at_60f.vapor_pressure_pa / crate::model::PA_PER_PSI - 0.006).abs() < 0.0005);
        assert!((at_60f.specific_heat_j_kg_k.unwrap() / 4186.8 - 0.4486).abs() < 0.001);
    }

    #[test]
    fn crude_matches_cragoe_table_12_and_usgs_equation() {
        let (rho, cp) = cragoe(141.5 / 161.5, 60.0, 100.0);
        // Cragoe Table 12: 30 API, SG 0.8762 and cp 0.463 Btu/(lb °F)
        // at 100 °F. Tolerances are one unit in the last published digit.
        assert!((rho / 999.016 - 0.8762).abs() < 0.0001);
        assert!((cp / 4186.8 - 0.463).abs() < 0.001);
        // T. Ahmed, Reservoir Engineering Handbook, Examples 2-30 and 2-36,
        // oils 1, 4 and 6. Tolerance 0.001 cP against the Beggs–Robinson
        // column; measured values show the sample-dependent correlation error.
        // https://irmat-ucan.com/library/admin/books_pdf/pdf_67b37d361af199.01955125.pdf#page=129
        for (api, t, measured, published) in [
            (47.1, 250.0, 0.765, 0.568),
            (40.5, 237.0, 1.014, 0.917),
            (27.3, 180.0, 4.166, 4.246),
        ] {
            let calculated = dead_oil_viscosity(api, t) * 1000.0;
            assert!(
                (calculated - published).abs() < 0.001,
                "{calculated} vs {published}"
            );
            assert!((calculated / measured - 1.0).abs() < 0.27);
        }
        // Independent thermal expansion measurements: not verified.
    }
}
