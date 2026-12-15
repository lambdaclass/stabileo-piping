//! Variable and constant-force spring hanger sizing per MSS SP-58:
//! - Hot load, vertical thermal travel (positive upward), cold (installation) load
//! - Variability `|hot - cold| / hot <= 25%` check and maximum permissible spring rate
//! - Multi-operating-condition hanger verification
//! - Catalog selection across standard spring sizes/figures with travel margin and
//!   engineering warning diagnostics.
//!
//! Units: loads in kN (positive downward on the hanger), travel in m (positive upward),
//! spring rates in kN/m.

use piping_ir::{PipingNetwork, SupportKind};
use serde::{Deserialize, Serialize};

/// Default maximum permitted load variability between hot and cold conditions (25%, MSS SP-58).
pub const MAX_VARIABILITY: f64 = 0.25;

/// Recommended minimum travel margin (6 mm / ~0.25 in) from working-range limits per MSS SP-58.
pub const MIN_TRAVEL_MARGIN_M: f64 = 0.006;

/// Input for sizing a single variable spring hanger.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpringSizing {
    /// Operating (hot) load carried by the hanger, kN (positive downward).
    pub hot_load_kn: f64,
    /// Vertical pipe displacement from installed to operating condition, m (positive upward).
    pub travel_m: f64,
    /// Variable spring rate, kN/m.
    pub rate_kn_m: f64,
}

/// Computed loads and variability check for a variable or constant-force hanger.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpringLoads {
    pub hot_load_kn: f64,
    /// Installation (cold) load: `hot_load_kn + rate_kn_m * travel_m`.
    pub cold_load_kn: f64,
    pub travel_m: f64,
    /// Fractional load variability `|cold - hot| / hot` (`0.0` when constant or not hanging).
    pub variability: f64,
    pub within_limit: bool,
    /// True when `hot_load_kn <= 0` (pipe lifts/pushes upward; hanger cannot serve this node).
    pub not_hanging: bool,
}

/// Computes cold (installation) load and variability for a variable spring of known rate.
pub fn size_spring(s: &SpringSizing, max_variability: f64) -> SpringLoads {
    let cold_load_kn = s.hot_load_kn + s.rate_kn_m * s.travel_m;
    let not_hanging = !(s.hot_load_kn > 0.0);
    let variability = if not_hanging {
        0.0
    } else {
        (cold_load_kn - s.hot_load_kn).abs() / s.hot_load_kn
    };
    SpringLoads {
        hot_load_kn: s.hot_load_kn,
        cold_load_kn,
        travel_m: s.travel_m,
        variability,
        within_limit: !not_hanging && variability <= max_variability,
        not_hanging,
    }
}

/// Returns the stiffest spring rate (kN/m) that keeps variability within `max_variability`.
///
/// Returns `0.0` when `hot_load_kn <= 0`, and `f64::INFINITY` when `travel_m == 0.0`
/// (indicating a rigid hanger suffices).
pub fn max_rate_for(hot_load_kn: f64, travel_m: f64, max_variability: f64) -> f64 {
    if !(hot_load_kn > 0.0) {
        return 0.0;
    }
    if travel_m == 0.0 {
        return f64::INFINITY;
    }
    (max_variability * hot_load_kn) / travel_m.abs()
}

/// Computes loads for a constant-force hanger (zero variability across all travel).
pub fn constant_hanger(hot_load_kn: f64, travel_m: f64) -> SpringLoads {
    let not_hanging = !(hot_load_kn > 0.0);
    SpringLoads {
        hot_load_kn,
        cold_load_kn: hot_load_kn,
        travel_m,
        variability: 0.0,
        within_limit: !not_hanging,
        not_hanging,
    }
}

/// Hanger support type in a piping hanger schedule.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum HangerKind {
    /// Variable-effort coil spring hanger.
    Spring,
    /// Constant-effort hanger.
    Constant,
    /// Rigid rod hanger.
    Rigid,
}

/// Returns `true` when a variable spring hanger has no positive spring rate assigned yet.
pub fn spring_to_choose(kind: HangerKind, rate_kn_m: f64) -> bool {
    kind == HangerKind::Spring && !(rate_kn_m > 0.0)
}

/// Hanger performance in a secondary operating condition after its cold load is locked.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HangerInCondition {
    /// Zero-based operating condition index.
    pub condition: usize,
    pub travel_m: f64,
    pub hot_load_kn: f64,
    pub variability: f64,
    pub within_limit: bool,
}

/// Evaluates a hanger locked at `cold_load_kn` under another operating condition's `travel_m`.
pub fn hanger_in_condition(
    kind: HangerKind,
    rate_kn_m: f64,
    cold_load_kn: f64,
    condition: usize,
    travel_m: f64,
    max_variability: f64,
) -> HangerInCondition {
    let hot_load_kn = if kind == HangerKind::Spring {
        cold_load_kn - rate_kn_m * travel_m
    } else {
        cold_load_kn
    };
    let hanging = hot_load_kn > 0.0;
    let variability = if hanging {
        (cold_load_kn - hot_load_kn).abs() / hot_load_kn
    } else {
        0.0
    };
    let within_limit =
        hanging && variability <= max_variability && !spring_to_choose(kind, rate_kn_m);
    HangerInCondition {
        condition,
        travel_m,
        hot_load_kn,
        variability,
        within_limit,
    }
}

/// Specification of a hanger node to include in the hanger schedule.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HangerSpec {
    pub node_id: usize,
    pub kind: HangerKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rate_kn_m: Option<f64>,
}

/// One row of the piping hanger schedule with loads, limits, multi-condition checks,
/// and engineering warning diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HangerRow {
    pub node_id: usize,
    pub kind: HangerKind,
    pub rate_kn_m: f64,
    pub max_rate_kn_m: f64,
    pub hot_load_kn: f64,
    pub cold_load_kn: f64,
    pub travel_m: f64,
    pub variability: f64,
    pub within_limit: bool,
    pub not_hanging: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub conditions: Vec<HangerInCondition>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

/// Builds the hanger schedule from solved hot loads and thermal travels at each hanger node.
///
/// Nodes whose load or travel is missing are omitted. Emits engineering warnings for uplift
/// (`not_hanging`), unassigned spring rate, excessive variability, or rigid hangers at nodes
/// with non-zero vertical thermal movement.
pub fn hanger_schedule<FL, FT>(
    hangers: &[HangerSpec],
    hot_load_at: FL,
    travel_at: FT,
    max_variability: f64,
) -> Vec<HangerRow>
where
    FL: Fn(usize) -> Option<f64>,
    FT: Fn(usize) -> Option<f64>,
{
    let mut rows = Vec::new();
    for h in hangers {
        let (Some(hot_load_kn), Some(travel_m)) = (hot_load_at(h.node_id), travel_at(h.node_id))
        else {
            continue;
        };
        let rate_kn_m = if h.kind == HangerKind::Spring {
            h.rate_kn_m.unwrap_or(0.0)
        } else {
            0.0
        };
        let mut loads = if h.kind == HangerKind::Constant {
            constant_hanger(hot_load_kn, travel_m)
        } else {
            size_spring(
                &SpringSizing {
                    hot_load_kn,
                    travel_m,
                    rate_kn_m,
                },
                max_variability,
            )
        };
        let to_choose = spring_to_choose(h.kind, rate_kn_m);
        if to_choose {
            loads.within_limit = false;
        }
        let max_rate_kn_m = max_rate_for(hot_load_kn, travel_m, max_variability);
        let mut warnings = Vec::new();
        if loads.not_hanging {
            warnings.push(format!(
                "Node {} has non-positive hot load ({:.2} kN); a hanger cannot resist uplift.",
                h.node_id, hot_load_kn
            ));
        } else if to_choose {
            warnings.push(format!(
                "Node {} variable spring has no rate assigned; choose a spring with rate <= {:.1} kN/m.",
                h.node_id, max_rate_kn_m
            ));
        } else if h.kind == HangerKind::Spring && !loads.within_limit {
            warnings.push(format!(
                "Node {} variability {:.1}% exceeds {:.1}% limit (max rate {:.1} kN/m); select a softer spring or constant-force hanger.",
                h.node_id,
                loads.variability * 100.0,
                max_variability * 100.0,
                max_rate_kn_m
            ));
        } else if h.kind == HangerKind::Rigid && travel_m.abs() > 1e-4 {
            warnings.push(format!(
                "Node {} rigid hanger sees {:.1} mm vertical thermal travel; consider a spring hanger.",
                h.node_id,
                travel_m * 1000.0
            ));
        }
        rows.push(HangerRow {
            node_id: h.node_id,
            kind: h.kind,
            rate_kn_m,
            max_rate_kn_m,
            hot_load_kn: loads.hot_load_kn,
            cold_load_kn: loads.cold_load_kn,
            travel_m: loads.travel_m,
            variability: loads.variability,
            within_limit: loads.within_limit,
            not_hanging: loads.not_hanging,
            conditions: Vec::new(),
            warnings,
        });
    }
    rows
}

/// One catalog entry of a manufacturer's variable spring table.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpringSize {
    pub name: String,
    /// Optional catalog figure designation (e.g. `"Fig. 82"`, `"Fig. 268"`, `"Fig. 98"`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub figure: Option<String>,
    /// Minimum working load (kN).
    pub min_load_kn: f64,
    /// Maximum working load (kN).
    pub max_load_kn: f64,
    /// Spring rate (kN/m).
    pub rate_kn_m: f64,
    /// Nominal total working travel range (m), if specified.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub working_range_m: Option<f64>,
}

impl SpringSize {
    /// Convenience constructor for a custom catalog spring size without figure metadata.
    pub fn new(name: impl Into<String>, min_load_kn: f64, max_load_kn: f64, rate_kn_m: f64) -> Self {
        let working_range_m = if rate_kn_m > 0.0 && max_load_kn > min_load_kn {
            Some((max_load_kn - min_load_kn) / rate_kn_m)
        } else {
            None
        };
        Self {
            name: name.into(),
            figure: None,
            min_load_kn,
            max_load_kn,
            rate_kn_m,
            working_range_m,
        }
    }
}

/// Selected catalog variable spring with loads, remaining working-range travel margin,
/// and diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpringSelection {
    pub size: SpringSize,
    pub loads: SpringLoads,
    /// Minimum travel distance (m) from either operating or cold load to the working-range stops.
    pub travel_margin_m: f64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

/// Selects the stiffest catalog variable spring whose working range covers both hot and cold
/// loads and whose variability stays within `max_variability`.
///
/// Ties on spring rate prefer the smaller `max_load_kn`. Returns `None` when no catalog size
/// fits (indicating a constant-force hanger is required) or when `hot_load_kn <= 0`.
pub fn choose_spring(
    catalog: &[SpringSize],
    hot_load_kn: f64,
    travel_m: f64,
    max_variability: f64,
) -> Option<SpringSelection> {
    if !(hot_load_kn > 0.0 && hot_load_kn.is_finite() && travel_m.is_finite()) {
        return None;
    }
    let mut fits: Vec<(&SpringSize, SpringLoads)> = Vec::new();
    for size in catalog {
        if !(size.rate_kn_m > 0.0 && size.rate_kn_m.is_finite()) {
            continue;
        }
        let loads = size_spring(
            &SpringSizing {
                hot_load_kn,
                travel_m,
                rate_kn_m: size.rate_kn_m,
            },
            max_variability,
        );
        let low = loads.hot_load_kn.min(loads.cold_load_kn);
        let high = loads.hot_load_kn.max(loads.cold_load_kn);
        if loads.within_limit && low >= size.min_load_kn && high <= size.max_load_kn {
            fits.push((size, loads));
        }
    }
    fits.sort_by(|a, b| {
        b.0.rate_kn_m
            .total_cmp(&a.0.rate_kn_m)
            .then_with(|| a.0.max_load_kn.total_cmp(&b.0.max_load_kn))
    });
    let (size, loads) = fits.into_iter().next()?;
    let low = loads.hot_load_kn.min(loads.cold_load_kn);
    let high = loads.hot_load_kn.max(loads.cold_load_kn);
    let margin_low = (low - size.min_load_kn) / size.rate_kn_m;
    let margin_high = (size.max_load_kn - high) / size.rate_kn_m;
    let travel_margin_m = margin_low.min(margin_high).max(0.0);

    let mut warnings = Vec::new();
    if travel_margin_m < MIN_TRAVEL_MARGIN_M {
        warnings.push(format!(
            "Selected spring '{}' has only {:.1} mm travel margin to working-range stop (< {:.1} mm recommended).",
            size.name,
            travel_margin_m * 1000.0,
            MIN_TRAVEL_MARGIN_M * 1000.0
        ));
    }
    Some(SpringSelection {
        size: size.clone(),
        loads,
        travel_margin_m,
        warnings,
    })
}

/// Representative MSS SP-58 / Anvil-Grinnell standard variable spring hanger catalog across
/// three travel series:
/// - **Fig. 82** (short range, 32 mm working travel)
/// - **Fig. 268** (standard range, 64 mm working travel)
/// - **Fig. 98** (long range, 127 mm working travel)
///
/// Load sizes cover 0.19 kN through 148 kN across Sizes 0 through 18.
pub fn standard_spring_catalog() -> Vec<SpringSize> {
    // Representative working load bands (min_kN, max_kN) for MSS SP-58 sizes 0..=18.
    const LOAD_BANDS: &[(u8, f64, f64)] = &[
        (0, 0.19, 0.32),
        (1, 0.28, 0.47),
        (2, 0.37, 0.62),
        (3, 0.50, 0.84),
        (4, 0.67, 1.11),
        (5, 0.89, 1.48),
        (6, 1.20, 2.00),
        (7, 1.60, 2.67),
        (8, 2.13, 3.56),
        (9, 2.85, 4.76),
        (10, 3.80, 6.34),
        (11, 5.07, 8.45),
        (12, 6.76, 11.27),
        (13, 9.01, 15.02),
        (14, 12.01, 20.02),
        (15, 16.01, 26.69),
        (16, 21.35, 35.59),
        (17, 28.47, 47.45),
        (18, 37.96, 63.26),
        (19, 50.61, 84.35),
        (20, 67.48, 112.47),
        (21, 89.98, 149.96),
    ];

    const FIGURES: &[(&str, f64)] = &[
        ("Fig. 82", 0.032),
        ("Fig. 268", 0.064),
        ("Fig. 98", 0.127),
    ];

    let mut catalog = Vec::with_capacity(LOAD_BANDS.len() * FIGURES.len());
    for &(fig, range_m) in FIGURES {
        for &(size_no, min_kn, max_kn) in LOAD_BANDS {
            let rate_kn_m = (max_kn - min_kn) / range_m;
            catalog.push(SpringSize {
                name: format!("{fig} Size {size_no}"),
                figure: Some(fig.to_string()),
                min_load_kn: min_kn,
                max_load_kn: max_kn,
                rate_kn_m,
                working_range_m: Some(range_m),
            });
        }
    }
    catalog
}

/// Vertical stiffness of a spring hanger locked for the hydrotest, kN/m: rigid, as the
/// zero-length connectors of fittings and node links.
pub const LOCKED_SPRING_KN_M: f64 = 1.0e12;

/// The network with each spring hanger locked at its installed position, as its travel stops
/// hold it for a hydrotest: rigid vertically and with no preset, so its reaction is the whole
/// vertical force it takes. Other supports are untouched.
pub fn with_springs_locked(mut net: PipingNetwork) -> PipingNetwork {
    for n in &mut net.nodes {
        if let SupportKind::Spring { .. } = n.support {
            n.support = SupportKind::Spring {
                rate_kn_m: LOCKED_SPRING_KN_M,
                cold_load_kn: None,
            };
        }
    }
    net
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_close(actual: f64, expected: f64, tol: f64) {
        assert!(
            (actual - expected).abs() <= tol,
            "actual {actual} != expected {expected} (tol {tol})"
        );
    }

    #[test]
    fn variable_spring_cold_load_and_variability() {
        let up = size_spring(
            &SpringSizing {
                hot_load_kn: 10.0,
                travel_m: 0.02,
                rate_kn_m: 100.0,
            },
            MAX_VARIABILITY,
        );
        assert_close(up.cold_load_kn, 12.0, 1e-9);
        assert_close(up.variability, 0.2, 1e-9);
        assert!(up.within_limit);
        assert!(!up.not_hanging);

        let down = size_spring(
            &SpringSizing {
                hot_load_kn: 10.0,
                travel_m: -0.02,
                rate_kn_m: 100.0,
            },
            MAX_VARIABILITY,
        );
        assert_close(down.cold_load_kn, 8.0, 1e-9);
        assert_close(down.variability, up.variability, 1e-12);

        let still = size_spring(
            &SpringSizing {
                hot_load_kn: 10.0,
                travel_m: 0.0,
                rate_kn_m: 100.0,
            },
            MAX_VARIABILITY,
        );
        assert_eq!(still.cold_load_kn, 10.0);
        assert_eq!(still.variability, 0.0);

        // At and past 25% limit
        assert!(
            size_spring(
                &SpringSizing {
                    hot_load_kn: 10.0,
                    travel_m: 0.025,
                    rate_kn_m: 100.0
                },
                MAX_VARIABILITY
            )
            .within_limit
        );
        assert!(
            !size_spring(
                &SpringSizing {
                    hot_load_kn: 10.0,
                    travel_m: 0.0251,
                    rate_kn_m: 100.0
                },
                MAX_VARIABILITY
            )
            .within_limit
        );
        // Tighter project limit
        assert!(
            !size_spring(
                &SpringSizing {
                    hot_load_kn: 10.0,
                    travel_m: 0.02,
                    rate_kn_m: 100.0
                },
                0.10
            )
            .within_limit
        );
    }

    #[test]
    fn not_hanging_max_rate_and_constant_hanger() {
        let uplift = size_spring(
            &SpringSizing {
                hot_load_kn: -5.0,
                travel_m: 0.02,
                rate_kn_m: 100.0,
            },
            MAX_VARIABILITY,
        );
        assert!(uplift.not_hanging);
        assert!(!uplift.within_limit);
        assert_eq!(
            size_spring(
                &SpringSizing {
                    hot_load_kn: 0.0,
                    travel_m: 0.02,
                    rate_kn_m: 100.0
                },
                MAX_VARIABILITY
            )
            .variability,
            0.0
        );
        assert_eq!(max_rate_for(-5.0, 0.02, MAX_VARIABILITY), 0.0);

        let r_max = max_rate_for(10.0, 0.02, MAX_VARIABILITY);
        assert_close(r_max, 125.0, 1e-9);
        assert_close(
            size_spring(
                &SpringSizing {
                    hot_load_kn: 10.0,
                    travel_m: 0.02,
                    rate_kn_m: r_max,
                },
                MAX_VARIABILITY,
            )
            .variability,
            MAX_VARIABILITY,
            1e-12,
        );
        assert!(max_rate_for(10.0, 0.0, MAX_VARIABILITY).is_infinite());

        let constant = constant_hanger(10.0, 0.2);
        assert_eq!(constant.cold_load_kn, 10.0);
        assert_eq!(constant.variability, 0.0);
        assert!(constant.within_limit);
        assert!(constant_hanger(-1.0, 0.2).not_hanging);
    }

    #[test]
    fn hanger_schedule_and_multi_condition_checks() {
        let hangers = [
            HangerSpec {
                node_id: 1,
                kind: HangerKind::Spring,
                rate_kn_m: Some(100.0),
            },
            HangerSpec {
                node_id: 2,
                kind: HangerKind::Constant,
                rate_kn_m: None,
            },
            HangerSpec {
                node_id: 3,
                kind: HangerKind::Rigid,
                rate_kn_m: None,
            },
        ];
        let hot = |n| match n {
            1..=3 => Some(10.0),
            _ => None,
        };
        let travel = |n| match n {
            1 => Some(0.02),
            2 => Some(0.2),
            3 => Some(0.004),
            _ => None,
        };
        let rows = hanger_schedule(&hangers, hot, travel, MAX_VARIABILITY);
        assert_eq!(rows.len(), 3);
        assert_close(rows[0].cold_load_kn, 12.0, 1e-9);
        assert_eq!(rows[1].variability, 0.0);
        assert_eq!(rows[2].rate_kn_m, 0.0);
        assert_eq!(rows[2].travel_m, 0.004);
        assert!(!rows[2].warnings.is_empty());

        // Over-stiff spring triggers warning and reports max rate
        let stiff = hanger_schedule(
            &[HangerSpec {
                node_id: 1,
                kind: HangerKind::Spring,
                rate_kn_m: Some(400.0),
            }],
            hot,
            travel,
            MAX_VARIABILITY,
        );
        assert!(!stiff[0].within_limit);
        assert_close(stiff[0].max_rate_kn_m, 125.0, 1e-9);
        assert!(!stiff[0].warnings.is_empty());

        // Multi-condition check from hanger-conditions.test.ts
        let design = size_spring(
            &SpringSizing {
                hot_load_kn: 60.0,
                travel_m: -0.02,
                rate_kn_m: 50.0,
            },
            MAX_VARIABILITY,
        );
        let c0 = hanger_in_condition(HangerKind::Spring, 50.0, design.cold_load_kn, 0, -0.02, MAX_VARIABILITY);
        assert_close(c0.hot_load_kn, 60.0, 1e-12);
        let c1 = hanger_in_condition(HangerKind::Spring, 50.0, design.cold_load_kn, 1, -0.4, MAX_VARIABILITY);
        assert_close(c1.hot_load_kn, design.cold_load_kn + 50.0 * 0.4, 1e-12);
        assert!(!c1.within_limit);
        let unchosen = hanger_in_condition(HangerKind::Spring, 0.0, 60.0, 0, 0.01, MAX_VARIABILITY);
        assert!(!unchosen.within_limit);
    }

    #[test]
    fn catalog_selection_custom_and_standard_figures() {
        let catalog = vec![
            SpringSize::new("A short", 5.0, 10.0, 400.0),
            SpringSize::new("A long", 5.0, 10.0, 200.0),
            SpringSize::new("B short", 10.0, 20.0, 800.0),
            SpringSize::new("B long", 10.0, 20.0, 400.0),
        ];

        let got = choose_spring(&catalog, 12.0, 0.003, MAX_VARIABILITY).unwrap();
        assert_eq!(got.size.name, "B short");
        assert_close(got.loads.cold_load_kn, 12.0 + 800.0 * 0.003, 1e-12);
        assert!(got.loads.within_limit);
        // Margin to min_load (10) is (12 - 10) / 800 = 0.0025 m (< 6 mm -> warning emitted)
        assert_close(got.travel_margin_m, 0.0025, 1e-12);
        assert!(!got.warnings.is_empty());

        assert_eq!(
            choose_spring(&catalog, 12.0, 0.006, MAX_VARIABILITY).unwrap().size.name,
            "B long"
        );
        assert_eq!(
            choose_spring(&catalog, 9.0, 0.004, MAX_VARIABILITY).unwrap().size.name,
            "A long"
        );
        assert_eq!(choose_spring(&catalog, 50.0, 0.01, MAX_VARIABILITY), None);
        assert_eq!(choose_spring(&catalog, -3.0, 0.01, MAX_VARIABILITY), None);

        // Standard MSS SP-58 catalog selects across Fig. 82 / Fig. 268 / Fig. 98
        let std_cat = standard_spring_catalog();
        let short_travel = choose_spring(&std_cat, 15.0, 0.005, MAX_VARIABILITY).unwrap();
        assert_eq!(short_travel.size.figure.as_deref(), Some("Fig. 82"));

        let longer_travel = choose_spring(&std_cat, 15.0, 0.025, MAX_VARIABILITY).unwrap();
        assert!(longer_travel.loads.within_limit);
        assert_ne!(longer_travel.size.figure.as_deref(), Some("Fig. 82"));

        // Huge travel exceeds even Fig. 98 -> returns None (use constant hanger)
        assert_eq!(choose_spring(&std_cat, 15.0, 0.15, MAX_VARIABILITY), None);
    }
}
