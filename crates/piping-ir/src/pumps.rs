//! Point-based centrifugal pump curves. Flow is in m³/s and head is in m.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PumpPoint {
    pub flow_m3_s: f64,
    pub head_m: f64,
    /// Hydraulic efficiency on [0, 1].
    pub efficiency: f64,
    pub npsh_required_m: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TabulatedPumpCurve {
    pub points: Vec<PumpPoint>,
    #[serde(default = "one")]
    pub speed_ratio: f64,
    #[serde(default = "one")]
    pub impeller_diameter_ratio: f64,
    /// Optional user-supplied multiplier for NPSHr at scaled conditions.
    /// The affinity rules do not predict NPSHr.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub npsh_required_factor: Option<f64>,
}

fn one() -> f64 {
    1.0
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PumpPerformance {
    pub head_m: f64,
    pub head_slope: f64,
    pub efficiency: Option<f64>,
    pub npsh_required_m: Option<f64>,
    pub outside_rated_flow: bool,
}

impl TabulatedPumpCurve {
    pub fn validate(&self) -> Result<(), String> {
        if self.points.len() < 2 || self.points[0].flow_m3_s != 0.0 || self.points[0].head_m <= 0.0
        {
            return Err(
                "Pump needs at least two points, beginning at zero flow with positive shutoff head"
                    .into(),
            );
        }
        if self.points.iter().any(|p| {
            !p.flow_m3_s.is_finite()
                || !p.head_m.is_finite()
                || p.head_m < 0.0
                || !(0.0..=1.0).contains(&p.efficiency)
                || !p.npsh_required_m.is_finite()
                || p.npsh_required_m < 0.0
        }) || self
            .points
            .windows(2)
            .any(|w| w[0].flow_m3_s >= w[1].flow_m3_s || w[0].head_m <= w[1].head_m)
            || !self.points[1..]
                .iter()
                .any(|p| p.efficiency > 0.0 && p.head_m > 0.0)
        {
            return Err("Pump needs increasing flow, strictly decreasing nonnegative head, efficiencies on [0, 1], and nonnegative NPSHr".into());
        }
        let scale = self.affinity_ratio();
        if !self.speed_ratio.is_finite()
            || self.speed_ratio <= 0.0
            || !(self.impeller_diameter_ratio > 0.0 && self.impeller_diameter_ratio <= 1.0)
            || !(scale * scale).is_normal()
            || !(self.points[0].head_m * scale * scale).is_normal()
            || !(self.points[self.points.len() - 1].flow_m3_s * scale).is_normal()
            || self.npsh_required_factor.is_some_and(|f| {
                !f.is_finite()
                    || f <= 0.0
                    || self
                        .points
                        .iter()
                        .any(|p| !(p.npsh_required_m * f).is_finite())
            })
        {
            return Err("Pump needs a positive speed ratio, diameter ratio in (0, 1], and positive NPSHr factor when supplied".into());
        }
        Ok(())
    }

    /// Hydraulic Institute Data Tool, Pump Curves, Affinity Rules 1–2.
    /// Q' = Q n d, H' = H (n d)², eta' ≈ eta. Diameter scaling is
    /// approximate for limited trimming within the same casing.
    /// https://datatool.pumps.org/pump-fundamentals/pump-curves.html
    fn affinity_ratio(&self) -> f64 {
        self.speed_ratio * self.impeller_diameter_ratio
    }

    pub fn shutoff_head_m(&self) -> f64 {
        self.points[0].head_m * self.affinity_ratio().powi(2)
    }

    pub fn bep_flow_m3_s(&self) -> f64 {
        self.points
            .iter()
            .filter(|p| p.flow_m3_s > 0.0 && p.head_m > 0.0)
            .max_by(|a, b| {
                a.efficiency
                    .total_cmp(&b.efficiency)
                    .then_with(|| b.flow_m3_s.total_cmp(&a.flow_m3_s))
            })
            .expect("validated pump has a nonzero-flow point with positive head")
            .flow_m3_s
            * self.affinity_ratio()
    }

    /// Piecewise-linear curve with end-segment head continuation for Newton.
    /// Efficiency and NPSHr are available only inside the measured flow range.
    pub fn performance(&self, flow_m3_s: f64) -> PumpPerformance {
        let s = self.affinity_ratio();
        let q = flow_m3_s.abs() / s;
        let upper = self
            .points
            .partition_point(|p| p.flow_m3_s <= q)
            .clamp(1, self.points.len() - 1);
        let a = self.points[upper - 1];
        let b = self.points[upper];
        let dq = b.flow_m3_s - a.flow_m3_s;
        let x = (q - a.flow_m3_s) / dq;
        let in_range =
            flow_m3_s >= 0.0 && flow_m3_s <= self.points[self.points.len() - 1].flow_m3_s * s;
        let interp = |a: f64, b: f64| a + (b - a) * x.clamp(0.0, 1.0);
        let npsh_factor = self.npsh_required_factor.or_else(|| {
            (self.speed_ratio == 1.0 && self.impeller_diameter_ratio == 1.0).then_some(1.0)
        });
        PumpPerformance {
            head_m: (a.head_m + (b.head_m - a.head_m) * x) * s * s,
            head_slope: (b.head_m - a.head_m) / dq * s,
            efficiency: in_range.then(|| interp(a.efficiency, b.efficiency)),
            npsh_required_m: npsh_factor
                .filter(|_| in_range)
                .map(|f| interp(a.npsh_required_m, b.npsh_required_m) * f),
            outside_rated_flow: !in_range,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PumpCatalogEntry {
    pub id: &'static str,
    pub name: &'static str,
    pub illustrative: bool,
    pub curve: TabulatedPumpCurve,
}

pub fn pump_catalog() -> Vec<PumpCatalogEntry> {
    const SHAPE: [(f64, f64, f64, f64); 5] = [
        (0.0, 1.25, 0.0, 0.70),
        (0.5, 1.19, 0.78, 0.75),
        (1.0, 1.0, 1.0, 1.0),
        (1.3, 0.78, 0.93, 1.32),
        (1.5, 0.53, 0.78, 1.70),
    ];
    [
        (
            "transfer",
            "Illustrative transfer pump",
            0.008,
            18.0,
            0.67,
            2.1,
        ),
        (
            "process",
            "Illustrative process pump",
            0.03,
            40.0,
            0.78,
            3.3,
        ),
        (
            "highHead",
            "Illustrative high-head pump",
            0.018,
            85.0,
            0.72,
            4.5,
        ),
    ]
    .into_iter()
    .map(|(id, name, q, h, eta, npsh)| PumpCatalogEntry {
        id,
        name,
        illustrative: true,
        curve: TabulatedPumpCurve {
            speed_ratio: 1.0,
            impeller_diameter_ratio: 1.0,
            npsh_required_factor: None,
            points: SHAPE
                .iter()
                .map(|&(flow, head, eff, suction)| PumpPoint {
                    flow_m3_s: flow * q,
                    head_m: head * h,
                    efficiency: eff * eta,
                    npsh_required_m: suction * npsh,
                })
                .collect(),
        },
    })
    .collect()
}
