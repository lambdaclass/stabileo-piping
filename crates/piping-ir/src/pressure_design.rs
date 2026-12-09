//! Shared ASME B31.3 internal pressure design limits.

/// Whether the straight-pipe equation and Table 304.1.1 thin-wall `Y` are
/// applicable under §304.1.2. `se_mpa` is the allowable stress times the
/// quality factor, before applying the weld strength reduction factor.
pub fn thin_wall_equation_applies(p_mpa: f64, se_mpa: f64, t_m: f64, od_m: f64) -> bool {
    p_mpa.is_finite()
        && p_mpa >= 0.0
        && se_mpa.is_finite()
        && se_mpa > 0.0
        && p_mpa <= 0.385 * se_mpa
        && t_m >= 0.0
        && t_m < od_m / 6.0
}
