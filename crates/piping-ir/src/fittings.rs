//! Local, permanent head losses for incompressible flow.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Fitting {
    Elbow90 {
        radius_ratio: f64,
    },
    Elbow45 {
        radius_ratio: f64,
    },
    TeeRun,
    TeeBranch,
    EntranceSharp,
    EntranceBorda,
    Exit,
    GateValve,
    GateValveReduced,
    GlobeValve,
    CheckValveSwing,
    BallValve,
    ButterflyValve,
    /// Flow is positive from the first bore to the second. With reverse flow
    /// a contraction becomes an expansion, or vice versa.
    Transition {
        from_diameter_m: f64,
        to_diameter_m: f64,
        /// Included cone angle in degrees; omitted for an abrupt change.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        included_angle_deg: Option<f64>,
    },
}

impl Fitting {
    pub fn validate(self) -> Result<(), String> {
        match self {
            Self::Elbow90 { radius_ratio } | Self::Elbow45 { radius_ratio }
                if !(1.0..=1.5).contains(&radius_ratio) =>
            {
                Err("Elbow radiusRatio must be in the tabulated range [1, 1.5]".into())
            }
            Self::Transition { from_diameter_m, to_diameter_m, included_angle_deg }
                if ![from_diameter_m, to_diameter_m].iter().all(|d| d.is_finite() && *d > 0.0)
                    || included_angle_deg.is_some_and(|a| !(a > 0.0 && a <= 180.0)) =>
            {
                Err("Transition needs positive, finite inside diameters and an included angle in (0, 180] degrees".into())
            }
            _ => Ok(()),
        }
    }

    /// (K1, K0) on the edge Reynolds number and edge-bore velocity basis:
    /// Δh = (K1/Re + K0) v²/(2g). The direction is evaluated from the
    /// actual flow. All catalog valves represent a fully open fitting.
    ///
    /// W. B. Hooper, “The Two-K Method Predicts Head Losses in Pipe Fittings”,
    /// Chemical Engineering, Aug. 24, 1981, pp. 96–100, table on p. 98:
    /// K0 = K∞(1 + 1/ID_in), or K0 = K∞ for entrances and exits (Fig. 3).
    /// Elbows/tees are flanged or welded; intermediate R/D values interpolate
    /// between the tabulated 1.0 and 1.5. The tee is a single flow path; a
    /// junction with simultaneous splitting/mixing needs a junction model.
    /// Coefficients for flanged/welded fittings also in NASA/TM-2011-216470,
    /// GFSSP User Guide, Table 7.
    /// https://ntrs.nasa.gov/api/citations/20110015474/downloads/20110015474.pdf#page=60
    /// https://www.scribd.com/document/48739250/1981-William-Hooper-The-two-K-Method-Predicts-Head-Losses-in-Pipe-Fittings
    pub fn coefficients(self, bore_m: f64, reverse: bool) -> (f64, f64) {
        let (k1, k_inf) = match self {
            Self::Elbow90 { radius_ratio } => (800.0, 0.25 - 0.10 * (radius_ratio - 1.0)),
            Self::Elbow45 { radius_ratio } => (500.0, 0.20 - 0.10 * (radius_ratio - 1.0)),
            Self::TeeRun => (150.0, 0.50),
            Self::TeeBranch => (800.0, 0.80),
            Self::GateValve | Self::BallValve => (300.0, 0.10),
            Self::GateValveReduced => (500.0, 0.15), // trim ratio 0.9
            Self::GlobeValve => (1500.0, 4.0),
            Self::CheckValveSwing => (1500.0, 1.5),
            Self::ButterflyValve => (800.0, 0.25),
            Self::EntranceSharp if !reverse => return (160.0, 0.5),
            Self::EntranceBorda if !reverse => return (160.0, 1.0),
            Self::Exit if reverse => return (160.0, 0.5),
            Self::EntranceSharp | Self::EntranceBorda | Self::Exit => return (0.0, 1.0),
            Self::Transition {
                from_diameter_m,
                to_diameter_m,
                included_angle_deg,
            } => {
                let (entry, exit) = if reverse {
                    (to_diameter_m, from_diameter_m)
                } else {
                    (from_diameter_m, to_diameter_m)
                };
                return (0.0, transition_k(bore_m, entry, exit, included_angle_deg));
            }
        };
        (k1, k_inf * (1.0 + 0.0254 / bore_m))
    }

    /// Reynolds number on the transition's inlet (used for its validity warning).
    pub fn transition_inlet_re(self, edge_re: f64, edge_bore_m: f64, reverse: bool) -> Option<f64> {
        match self {
            Self::Transition {
                from_diameter_m,
                to_diameter_m,
                ..
            } => {
                let inlet = if reverse {
                    to_diameter_m
                } else {
                    from_diameter_m
                };
                Some(edge_re * edge_bore_m / inlet)
            }
            _ => None,
        }
    }
}

/// Hooper, “Calculate Head Loss Caused by Change in Pipe Size”, Chemical
/// Engineering, Nov. 7, 1988, pp. 89–92, Cases A, B, F and G, high-Re limit
/// (f terms neglected). On the smaller-bore velocity basis, beta = d/D:
/// K_contraction = 0.6(1-beta²), K_expansion = (1-beta²)² (Borda–Carnot).
/// Cone corrections use the included angle; valid for turbulent flow (Re ≥
/// 4000), concentric circular bores. Wall friction in the cone is separate.
/// https://www.scribd.com/document/451970234/1988-William-Hooper-Calculate-Head-Loss-Caused-by-Change-in-Pipe-Size-pdf
fn transition_k(edge_bore: f64, inlet: f64, outlet: f64, angle: Option<f64>) -> f64 {
    let small = inlet.min(outlet);
    let beta = small / inlet.max(outlet);
    let area_change = 1.0 - beta * beta;
    let contraction = inlet > outlet;
    let correction = match angle {
        Some(a) if a <= 45.0 => {
            let multiplier = if contraction { 1.6 } else { 2.6 };
            multiplier * (a.to_radians() / 2.0).sin()
        }
        Some(a) if contraction => (a.to_radians() / 2.0).sin().sqrt(),
        _ => 1.0,
    };
    let k = if contraction {
        0.6 * area_change
    } else {
        area_change * area_change
    };
    k * correction * (edge_bore / small).powi(4)
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FittingCatalogEntry {
    pub name: &'static str,
    pub fitting: Fitting,
}

pub fn fitting_catalog() -> Vec<FittingCatalogEntry> {
    use Fitting::*;
    [
        ("90° elbow, R/D 1", Elbow90 { radius_ratio: 1.0 }),
        ("90° elbow, R/D 1.5", Elbow90 { radius_ratio: 1.5 }),
        ("45° elbow, R/D 1", Elbow45 { radius_ratio: 1.0 }),
        ("Tee, through run", TeeRun),
        ("Tee, through branch", TeeBranch),
        ("Square-edged entrance", EntranceSharp),
        ("Re-entrant (Borda) entrance", EntranceBorda),
        ("Exit to tank", Exit),
        ("Gate valve", GateValve),
        ("Gate valve, 0.9 trim", GateValveReduced),
        ("Globe valve", GlobeValve),
        ("Swing check valve (open)", CheckValveSwing),
        ("Ball valve, full bore", BallValve),
        ("Butterfly valve", ButterflyValve),
        (
            "Abrupt reducer",
            Transition {
                from_diameter_m: 0.15,
                to_diameter_m: 0.10,
                included_angle_deg: None,
            },
        ),
        (
            "Gradual reducer",
            Transition {
                from_diameter_m: 0.15,
                to_diameter_m: 0.10,
                included_angle_deg: Some(30.0),
            },
        ),
        (
            "Abrupt expander",
            Transition {
                from_diameter_m: 0.10,
                to_diameter_m: 0.15,
                included_angle_deg: None,
            },
        ),
        (
            "Gradual expander",
            Transition {
                from_diameter_m: 0.10,
                to_diameter_m: 0.15,
                included_angle_deg: Some(30.0),
            },
        ),
    ]
    .into_iter()
    .map(|(name, fitting)| FittingCatalogEntry { name, fitting })
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hooper_1981_worked_example_page_99() {
        use Fitting::*;
        let d = 15.624 * 0.0254;
        let re = 1_210_000.0;
        let mut k = 1.0; // tank exit
        for (count, fitting) in [
            (6.0, Elbow90 { radius_ratio: 1.5 }),
            (2.0, TeeBranch),
            (2.0, GateValveReduced),
        ] {
            let (k1, k0) = fitting.coefficients(d, false);
            k += count * (k1 / re + k0);
        }
        let loss_ft = (k + 0.937) * (100.0 / 64.34);
        assert!((loss_ft - 8.15).abs() < 0.02, "{loss_ft}");
    }

    #[test]
    fn hooper_1988_rounded_expansion_example() {
        // Rounded expansion (Cases H/F), 2.067 → 3.068 in. Source reports
        // K = 0.3032 including its (1 + 0.8 f) factor, f = 0.0206.
        let inlet = 2.067 * 0.0254;
        let outlet = 3.068 * 0.0254;
        let k = transition_k(inlet, inlet, outlet, None);
        assert!((k * (1.0 + 0.8 * 0.0206) - 0.3032).abs() < 0.0002);
        assert!((k - 0.3032).abs() < 0.006);
    }
}
