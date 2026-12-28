//! ASME B31J-2017 branch connections (sketches 2.1–2.6), concentric/eccentric reducers
//! (item 3.1), closely/widely spaced miter bends (items 1.2–1.3), flanged-end bend
//! and branch corrections (Figure 1-5 and Table 1-3), topology junction detection, and
//! local rotational fitting stiffness (`E * I / (k * d)`).

use std::collections::{BTreeMap, BTreeSet};
use std::f64::consts::PI;

use serde::{Deserialize, Serialize};

/// B31.3 para. 319.3.6: a flexibility factor is never less than unity.
pub const MIN_FLEXIBILITY_FACTOR: f64 = 1.0;

/// Pipe outside diameter and nominal wall thickness, in meters.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PipeDims {
    pub od: f64,
    pub wall: f64,
}

/// Flexibility and stress intensification factors for one leg (run or branch) of a tee.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LegFactors {
    pub k_in: f64,
    pub k_out: f64,
    pub k_t: f64,
    pub i_in: f64,
    pub i_out: f64,
    pub i_t: f64,
}

/// Flexibility and stress intensification factors for both the run and branch legs.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TeeFactors {
    pub run: LegFactors,
    pub branch: LegFactors,
}

/// Range limit violated by a branch connection geometry under ASME B31J Table 1-1.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TeeLimit {
    BranchOverRun,
    RunSlenderness,
    BranchSlenderness,
    BranchWall,
}

pub use piping_ir::BranchType;

/// All six B31J Table 1-1 branch connection types in sketch order.
pub const BRANCH_TYPES: &[BranchType] = &[
    BranchType::WeldingTee,
    BranchType::ReinforcedTee,
    BranchType::FabricatedTee,
    BranchType::ExtrudedOutlet,
    BranchType::ContourInsert,
    BranchType::WeldedOnFitting,
];

/// Default conservative type for an undeclared branch connection per B31J Table 1-1 Note (7).
pub const UNDECLARED_BRANCH: BranchType = BranchType::FabricatedTee;

/// Optional local dimensions of a branch connection (m), used by the sketches that require them.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BranchGeometry {
    /// Reinforcing pad or saddle thickness `tp` (m), sketch 2.2.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pad_thickness: Option<f64>,
    /// External crotch radius `rx` (m), sketches 2.4 and 2.5.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub crotch_radius: Option<f64>,
    /// Radius to the outside edge of the fitting `rp` (m), sketch 2.6.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fitting_radius: Option<f64>,
}

/// Declared branch connection specification at a network node.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BranchSpec {
    pub node_id: usize,
    #[serde(rename = "type")]
    pub branch_type: BranchType,
    #[serde(flatten)]
    pub geometry: BranchGeometry,
}

/// Table 1-3 flanged-end flexibility multipliers for a branch connection.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RunFlangeCorrection {
    pub k_in: f64,
    pub k_out: f64,
    pub k_t: f64,
}

#[derive(Debug, Clone, Copy)]
struct Geo {
    t_run: f64,
    t_branch: f64,
    r_run: f64,
    r_branch: f64,
    branch_od: f64,
    /// Ratio of mean diameters `d / D`.
    x: f64,
    rt: f64,
    tt: f64,
    dt: f64,
    rx: Option<f64>,
    tp: Option<f64>,
    rp: Option<f64>,
}

#[inline]
fn cubic(a: f64, b: f64, c: f64, x: f64) -> f64 {
    a * x - b * x * x + c * x * x * x
}

fn build_geo(run: PipeDims, branch: PipeDims, given: BranchGeometry) -> Geo {
    let t_run = run.wall;
    let t_branch = branch.wall;
    let r_run = 0.5 * (run.od - t_run);
    let r_branch = 0.5 * (branch.od - t_branch);
    Geo {
        t_run,
        t_branch,
        r_run,
        r_branch,
        branch_od: branch.od,
        x: r_branch / r_run,
        rt: r_run / t_run,
        tt: t_branch / t_run,
        dt: (run.od - t_run) / t_run,
        rx: given.crotch_radius,
        tp: given.pad_thickness,
        rp: given.fitting_radius,
    }
}

/// Sketch 2.1: Welding tee meeting ASME B16.9.
fn sketch_21(g: &Geo) -> TeeFactors {
    let (rt, x, tt) = (g.rt, g.x, g.tt);
    let rt_2_3 = rt.powf(2.0 / 3.0);
    TeeFactors {
        run: LegFactors {
            k_in: 0.18 * rt.powf(0.8) * x.powi(5),
            k_out: 1.0,
            k_t: 0.08 * rt.powf(0.91) * x.powf(5.7),
            i_in: 0.98 * rt.powf(0.35) * x.powf(0.72) * tt.powf(-0.52),
            i_out: 0.61 * rt.powf(0.29) * x.powf(1.95) * tt.powf(-0.53),
            i_t: 0.34 * rt_2_3 * x * tt.powf(-0.5),
        },
        branch: LegFactors {
            k_in: cubic(1.91, 4.32, 2.7, x) * rt.powf(0.77) * x.powf(0.47) * tt,
            k_out: cubic(0.34, 0.49, 0.18, x) * rt.powf(1.46) * tt,
            k_t: cubic(1.08, 2.44, 1.52, x) * rt.powf(0.77) * x.powf(1.61) * tt,
            i_in: 0.33 * rt_2_3 * x.powf(0.18) * tt.powf(0.7),
            i_out: 0.42 * rt_2_3 * x.powf(0.37) * tt.powf(0.37),
            i_t: 0.42 * rt_2_3 * x.powf(1.1) * tt.powf(1.1),
        },
    }
}

/// Sketch 2.2: Reinforced fabricated tee with pad thickness capped at `1.5 * T`.
fn sketch_22(g: &Geo) -> TeeFactors {
    let (t_run, r_run, x, tt, dt) = (g.t_run, g.r_run, g.x, g.tt, g.dt);
    let tp = g.tp.unwrap_or(0.0).min(1.5 * t_run);
    let te = t_run + 0.5 * tp;
    let rte = r_run / te;
    let branch_term = t_run * r_run.powf(2.0 / 3.0) * te.powf(-5.0 / 3.0);
    let thick_enough = tt.max(0.85);
    let thin_bump = if tt <= 0.85 && x < 1.0 && dt >= 25.0 {
        ((1.07 * tt - 1.08 * tt * tt + 0.026) * dt.powf(0.34)).max(1.0)
    } else {
        1.0
    };
    TeeFactors {
        run: LegFactors {
            k_in: 0.21 * rte.powf(0.97) * tt.powf(-0.65) * x.powf(6.2),
            k_out: 1.0,
            k_t: 0.12 * rte.powf(1.39) * tt.powf(-0.74) * x.powf(8.5),
            i_in: (rte.powf(0.45) * x.powf(0.54) * tt.powf(0.34)).max(1.5),
            i_out: cubic(1.29, 2.87, 2.39, x) * tt.powf(-0.25) * rte.powf(0.35),
            i_t: 0.36 * rte.powf(2.0 / 3.0) * tt.powf(-0.6) * x.powf(1.4),
        },
        branch: LegFactors {
            k_in: cubic(1.29, 2.73, 1.62, x) * rte.powf(1.2) * tt.powf(0.56) * x.powf(0.33),
            k_out: cubic(0.84, 1.27, 0.5, x) * rte.powf(1.69) * tt.powf(0.68) * x.powf(0.21),
            k_t: 1.1 * rte.powf(0.5) * x.powf(5.42),
            i_in: cubic(3.33, 5.49, 2.94, x) * branch_term * tt.powf(0.3),
            i_out: (2.86 * x + 2.4 * x * x - 4.34 * x * x * x)
                * branch_term
                * thick_enough.powf(0.3)
                * thin_bump,
            i_t: 0.642 * x * x * branch_term * tt.powf(0.3),
        },
    }
}

/// Sketch 2.3: Unreinforced fabricated tee (stub-in).
fn sketch_23(g: &Geo) -> TeeFactors {
    let (rt, x, tt, dt) = (g.rt, g.x, g.tt, g.dt);
    let thin_bump = if tt <= 0.85 && x < 1.0 && dt >= 25.0 {
        ((0.75 * tt - 0.89 * tt * tt + 0.18) * dt.powf(0.34)).max(1.0)
    } else {
        1.0
    };
    let xr = x.max(0.5);
    let tr = tt.max(0.5);
    TeeFactors {
        run: LegFactors {
            k_in: 1.23 * rt.powf(0.47) * tt.powf(-0.47) * x.powf(5.3),
            k_out: 1.0,
            k_t: rt.powf(0.78) * tt.powf(-0.8) * x.powf(7.8),
            i_in: (1.2 * x.powf(0.5) * rt.powf(0.4) * tt.powf(-0.35)).max(1.5),
            i_out: cubic(1.0, 2.7, 2.62, xr) * rt.powf(0.43) * tr.powf(-0.7),
            i_t: 1.2 * rt.powf(0.46) * tt.max(0.15).powf(-0.45) * x.powf(1.37),
        },
        branch: LegFactors {
            k_in: cubic(3.15, 6.4, 4.0, x) * rt.powf(0.83) * tt.powf(0.49) * x.powf(-0.2),
            k_out: cubic(2.05, 2.94, 1.1, x) * rt.powf(1.4) * tt.powf(0.6) * x.powf(0.12),
            k_t: 0.95 * rt.powf(0.83) * x.powf(5.42),
            i_in: (0.038 + cubic(1.45, 2.39, 1.34, x)) * rt.powf(0.76) * tt.max(1.0).powf(0.74),
            i_out: (0.038 + 2.0 * x + 2.0 * x * x - 3.1 * x * x * x)
                * rt.powf(2.0 / 3.0)
                * tt.max(0.85)
                * thin_bump,
            i_t: 0.45 * rt.powf(0.8) * tt.powf(0.29) * x * x,
        },
    }
}

/// Sketch 2.4: Extruded outlet. Note (9): `rx` defaults to `0.05 * do` and is capped at the
/// branch mean radius `r` ("If rx/r > 1 use rx/r = 1").
fn sketch_24(g: &Geo) -> TeeFactors {
    let (rt, x, tt, r_run) = (g.rt, g.x, g.tt, g.r_run);
    let rx = g.rx.unwrap_or(0.05 * g.branch_od).min(g.r_branch);
    let c = (1.0 + rx / r_run).powf(-2.0 / 3.0);
    let rt_2_3 = rt.powf(2.0 / 3.0);
    let tee = sketch_21(g);
    TeeFactors {
        run: LegFactors {
            k_in: tee.run.k_in,
            k_out: 1.0,
            k_t: tee.run.k_t,
            // Table 1-1 prints this exponent positive for sketch 2.4.
            i_in: 1.45 * c * rt.powf(0.35) * x.powf(0.72) * tt.powf(0.52),
            i_out: 0.58 * c * rt_2_3 * x.powf(2.69),
            i_t: 0.55 * c * rt_2_3 * x * tt.powf(-0.5),
        },
        branch: LegFactors {
            k_in: tee.branch.k_in,
            k_out: tee.branch.k_out,
            k_t: cubic(1.08, 2.44, 1.52, x) * rt.powf(0.77) * x.powf(1.79) * tt,
            i_in: 0.56 * c * rt_2_3 * x.powf(0.68),
            i_out: 0.85 * c * rt_2_3 * x.powf(0.5),
            i_t: 0.71 * c * rt_2_3 * x * x,
        },
    }
}

/// Sketch 2.5: Welded-in contour insert (sweepolet); `rx` defaults to `0.0`.
fn sketch_25(g: &Geo) -> TeeFactors {
    let (rt, x, tt, r_run) = (g.rt, g.x, g.tt, g.r_run);
    let rx = g.rx.unwrap_or(0.0);
    let rt_2_3 = rt.powf(2.0 / 3.0);
    TeeFactors {
        run: LegFactors {
            k_in: 0.18 * rt.powf(0.84) * x.powi(5),
            k_out: 1.0,
            k_t: 0.1 * rt.powf(0.91) * x.powf(5.7),
            i_in: rt.powf(0.35) * x.powf(0.72) * tt.powf(-0.52),
            i_out: 0.72 * rt.powf(0.29) * x.powf(1.95) * tt.powf(-0.53),
            i_t: 0.36 * rt_2_3 * x * tt.powf(-0.5),
        },
        branch: LegFactors {
            k_in: cubic(2.36, 5.33, 3.33, x) * rt.powf(0.77) * x.powf(0.47) * tt,
            k_out: (1.0 + rx / r_run) * cubic(0.67, 0.97, 0.36, x) * rt.powf(1.46) * tt,
            k_t: cubic(1.05, 2.36, 1.49, x) * rt.powf(0.77) * x.powf(1.61) * tt,
            i_in: 0.35 * rt_2_3 * x.powf(0.18) * tt.powf(0.7),
            i_out: 0.48 * rt_2_3 * x.powf(0.37) * tt.powf(0.37),
            i_t: 0.44 * rt_2_3 * x.powf(1.1) * tt.powf(1.1),
        },
    }
}

/// Sketch 2.6: Integrally reinforced welded-on fitting (weldolet).
/// `r / rp` defaults to `1.0` when `fitting_radius` is omitted (worst-case SIF; Note (10)
/// permits 0.85) and is floored at 0.6 per Note (10).
fn sketch_26(g: &Geo) -> TeeFactors {
    let (rt, x, tt, r_branch) = (g.rt, g.x, g.tt, g.r_branch);
    let rrp = match g.rp {
        Some(rp) if rp > r_branch => (r_branch / rp).max(0.6),
        _ => 1.0,
    };
    TeeFactors {
        run: LegFactors {
            k_in: 0.5 * rt.powf(0.5) * x.powi(5),
            k_out: 1.0,
            k_t: 0.1 * rt * x.powf(5.7),
            i_in: (rt.powf(0.43) * x.powf(0.2)).max(1.5),
            i_out: (0.02 + cubic(0.88, 2.56, 2.58, x)) * rt.powf(0.43),
            i_t: 1.3 * rt.powf(0.45) * x.powf(1.37),
        },
        branch: LegFactors {
            k_in: cubic(0.55, 1.13, 0.69, x) * rt * tt,
            k_out: cubic(1.03, 1.55, 0.59, x) * rt.powf(1.4) * tt * x.powf(0.33),
            k_t: cubic(0.37, 0.75, 0.46, x) * rt * tt * x.powf(1.2),
            i_in: (0.08 + cubic(1.28, 2.35, 1.45, x)) * rt.powf(0.81) * tt * rrp,
            i_out: (1.83 * x - 1.07 * x * x * x) * rt.powf(0.82) * tt * rrp.powf(1.18),
            i_t: 0.77 * rt.powf(2.0 / 3.0) * tt * x * x * rrp,
        },
    }
}

fn eval_sketch(branch_type: BranchType, g: &Geo) -> TeeFactors {
    match branch_type {
        BranchType::WeldingTee => sketch_21(g),
        BranchType::ReinforcedTee => sketch_22(g),
        BranchType::FabricatedTee => sketch_23(g),
        BranchType::ExtrudedOutlet => sketch_24(g),
        BranchType::ContourInsert => sketch_25(g),
        BranchType::WeldedOnFitting => sketch_26(g),
    }
}

fn check_range_limit(branch_type: BranchType, g: &Geo) -> Option<TeeLimit> {
    if g.x > 1.0 + 1e-9 {
        return Some(TeeLimit::BranchOverRun);
    }
    if g.rt > 50.0 {
        return Some(TeeLimit::RunSlenderness);
    }
    if g.r_branch / g.t_branch > 50.0 {
        return Some(TeeLimit::BranchSlenderness);
    }
    if g.tt > 1.2
        && matches!(
            branch_type,
            BranchType::WeldingTee | BranchType::ExtrudedOutlet | BranchType::ContourInsert
        )
    {
        return Some(TeeLimit::BranchWall);
    }
    None
}

fn combine_leg(a: LegFactors, b: LegFactors, pick: fn(f64, f64) -> f64) -> LegFactors {
    LegFactors {
        k_in: pick(a.k_in, b.k_in),
        k_out: pick(a.k_out, b.k_out),
        k_t: pick(a.k_t, b.k_t),
        i_in: pick(a.i_in, b.i_in),
        i_out: pick(a.i_out, b.i_out),
        i_t: pick(a.i_t, b.i_t),
    }
}

fn combine_tee(a: TeeFactors, b: TeeFactors, pick: fn(f64, f64) -> f64) -> TeeFactors {
    TeeFactors {
        run: combine_leg(a.run, b.run, pick),
        branch: combine_leg(a.branch, b.branch, pick),
    }
}

/// Applies B31J Table 1-1 Notes (1) and (7):
/// - Bounded above by sketch 2.3 (unreinforced fabricated tee) and below by sketch 2.1 (welding tee).
/// - `run.i_in >= run.i_out`, `branch.i_out >= branch.i_in`.
/// - All factors floored at `1.0`.
fn bound_factors(branch_type: BranchType, raw: TeeFactors, g: &Geo) -> TeeFactors {
    let mut f = raw;
    if branch_type != BranchType::FabricatedTee {
        f = combine_tee(f, sketch_23(g), f64::min);
    }
    if branch_type != BranchType::WeldingTee {
        f = combine_tee(f, sketch_21(g), f64::max);
    }
    TeeFactors {
        run: LegFactors {
            k_in: f.run.k_in.max(1.0),
            k_out: f.run.k_out.max(1.0),
            k_t: f.run.k_t.max(1.0),
            i_in: f.run.i_in.max(f.run.i_out).max(1.0),
            i_out: f.run.i_out.max(1.0),
            i_t: f.run.i_t.max(1.0),
        },
        branch: LegFactors {
            k_in: f.branch.k_in.max(1.0),
            k_out: f.branch.k_out.max(1.0),
            k_t: f.branch.k_t.max(1.0),
            i_in: f.branch.i_in.max(1.0),
            i_out: f.branch.i_out.max(f.branch.i_in).max(1.0),
            i_t: f.branch.i_t.max(1.0),
        },
    }
}

/// ASME B31J Table 1-3 flanged-end correction for branch flexibility factors when `flanges`
/// (1 or 2) rigid components are adjacent to the run pipe ends.
///
/// Only the three branch flexibility factors (`k_in`, `k_out`, `k_t`) are multiplied; SIFs
/// and run flexibility factors are unchanged.
pub fn flanged_run_correction(flanges: u8, dt_ratio: f64, dd_ratio: f64) -> RunFlangeCorrection {
    if flanges == 0 {
        return RunFlangeCorrection {
            k_in: 1.0,
            k_out: 1.0,
            k_t: 1.0,
        };
    }
    let nc = f64::from(flanges.min(2));
    let coeff = |a: f64, p: f64, q: f64, r: f64| -> f64 {
        (1.0 - a * nc.powf(p) * dt_ratio.powf(q) * dd_ratio.powf(r)).max(0.0)
    };
    RunFlangeCorrection {
        k_in: coeff(0.032, 1.345, 0.431, 0.903),
        k_out: coeff(0.07, 0.61, 0.44, 0.339),
        k_t: coeff(0.003, 3.962, 0.548, 0.693),
    }
}

/// Computes ASME B31J-2017 Table 1-1 flexibility and stress intensification factors for a
/// branch connection given run `(Do, T)` and branch `(do, t)` dimensions (m).
///
/// A `ReinforcedTee` with no `pad_thickness` is evaluated conservatively as `FabricatedTee`
/// (sketch 2.3). Table 1-3 flanged-run stiffening (`flanges_on_run`, 0..=2) is applied after
/// the Note (7) sketch bounds and floored at `1.0`.
pub fn branch_factors(
    branch_type: BranchType,
    run: PipeDims,
    branch: PipeDims,
    given: BranchGeometry,
    flanges_on_run: u8,
) -> Result<TeeFactors, TeeLimit> {
    let g = build_geo(run, same_size_branch(run, branch), given);
    let kind = if branch_type == BranchType::ReinforcedTee && g.tp.is_none() {
        BranchType::FabricatedTee
    } else {
        branch_type
    };
    if let Some(limit) = check_range_limit(kind, &g) {
        return Err(limit);
    }
    let mut factors = bound_factors(kind, eval_sketch(kind, &g), &g);
    if flanges_on_run > 0 {
        let c = flanged_run_correction(flanges_on_run, g.dt, g.x);
        factors.branch.k_in = (factors.branch.k_in * c.k_in).max(1.0);
        factors.branch.k_out = (factors.branch.k_out * c.k_out).max(1.0);
        factors.branch.k_t = (factors.branch.k_t * c.k_t).max(1.0);
    }
    Ok(factors)
}

/// A branch whose outside diameter exceeds the run's by no more than the rounding of the
/// metric pipe ODs is the run size. ASME B36.10M (Foreword) rounds the converted outside
/// diameters of 16 in. and smaller to the nearest 0.1 mm and larger ones to the nearest
/// millimetre, so the same size can come as 168.275 mm (6.625 in.) and 168.3 mm; read
/// literally, B31J Note (7)(c) (`d/D ≤ 1`) would reject that equal tee.
fn same_size_branch(run: PipeDims, branch: PipeDims) -> PipeDims {
    let rounding = if run.od <= 16.0 * 0.0254 + 1e-9 {
        0.05e-3
    } else {
        0.5e-3
    };
    if branch.od > run.od && branch.od - run.od <= rounding + 1e-12 {
        PipeDims {
            od: run.od,
            ..branch
        }
    } else {
        branch
    }
}

/// Convenience wrapper for an ASME B16.9 welding tee (sketch 2.1) with no flanged run ends.
pub fn welding_tee_factors(run: PipeDims, branch: PipeDims) -> Result<TeeFactors, TeeLimit> {
    branch_factors(BranchType::WeldingTee, run, branch, BranchGeometry::default(), 0)
}

// ---------------------------------------------------------------------------
// ASME B31J-2017 Table 1-1 Items 1.1, 1.2, 1.3: Flanged bends and miter bends
// ---------------------------------------------------------------------------

/// ASME B31J-2017 bend or miter bend flexibility and stress intensification factors.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BendFactors {
    /// Flexibility characteristic `h`.
    pub h: f64,
    /// Flexibility factor `k >= 1.0`.
    pub k: f64,
    /// In-plane stress intensification factor `i_in >= 1.0`.
    pub i_in: f64,
    /// Out-of-plane stress intensification factor `i_out >= 1.0`.
    pub i_out: f64,
    /// Torsional stress intensification factor `i_t >= 1.0`.
    pub i_t: f64,
    /// Sustained stress index per B31.3 para. 320.1: `max(0.75 * max(i_in, i_out), 1.0)`.
    pub i_sustained: f64,
}

/// ASME B31J-2017 Table 1-1 Note (2) / Figure 1-5 flanged-end correction `c_1` for a bend
/// with 1 or 2 flanged/rigid ends:
/// - `ends == 0`: `1.0`
/// - `ends == 1`: `min(1.0, h^(1/6))`
/// - `ends >= 2`: `min(1.0, h^(1/3))`
pub fn flanged_end_correction(h: f64, flanged_ends: u8) -> f64 {
    if flanged_ends == 0 || !(h > 0.0 && h.is_finite()) {
        return 1.0;
    }
    let exp = if flanged_ends >= 2 {
        1.0 / 3.0
    } else {
        1.0 / 6.0
    };
    h.powf(exp).min(1.0)
}

/// ASME B31J-2017 Table 1-1 Note (4): the divisors of k and of i for pressure,
/// `1 + 6 (P/E)(R/T)^(7/3)(R1/R)^(1/3)` and `1 + 3.25 (P/E)(R/T)^(5/2)(R1/R)^(2/3)`, with R the
/// mean radius of the matching pipe and R1 the bend (or effective miter) radius. No pressure,
/// or an invalid one, gives `(1, 1)`.
fn pressure_divisors(r_m: f64, wall_m: f64, r1_m: f64, pressure_kpa: f64, e_mpa: f64) -> (f64, f64) {
    let pe = if pressure_kpa > 0.0 && e_mpa > 0.0 && pressure_kpa.is_finite() && e_mpa.is_finite() {
        (pressure_kpa / 1000.0) / e_mpa
    } else {
        0.0
    };
    let rt = r_m / wall_m;
    let rr = r1_m / r_m;
    (
        1.0 + 6.0 * pe * rt.powf(7.0 / 3.0) * rr.powf(1.0 / 3.0),
        1.0 + 3.25 * pe * rt.powf(2.5) * rr.powf(2.0 / 3.0),
    )
}

/// ASME B31J-2017 Table 1-1 item 1.1 smooth bend / B16.9 elbow factors with Note (2)
/// flanged-end correction (`flanged_ends` = 0, 1, or 2) and Note (4) pressure stiffening.
///
/// Arguments:
/// - `od_m`, `wall_m`, `bend_radius_m`: geometry in meters
/// - `pressure_kpa`: internal gage pressure in kPa
/// - `e_mpa`: ambient Young's modulus in MPa
/// - `flanged_ends`: number of rigid/flanged ends (0, 1, or 2)
pub fn bend_factors(
    od_m: f64,
    wall_m: f64,
    bend_radius_m: f64,
    pressure_kpa: f64,
    e_mpa: f64,
    flanged_ends: u8,
) -> Option<BendFactors> {
    let r_m = 0.5 * (od_m - wall_m);
    if !(r_m > 0.0
        && wall_m > 0.0
        && bend_radius_m > 0.0
        && od_m.is_finite()
        && wall_m.is_finite()
        && bend_radius_m.is_finite())
    {
        return None;
    }
    let h = wall_m * bend_radius_m / (r_m * r_m);
    if !(h > 0.0 && h.is_finite()) {
        return None;
    }
    let (k_div, i_div) = pressure_divisors(r_m, wall_m, bend_radius_m, pressure_kpa, e_mpa);

    let c = flanged_end_correction(h, flanged_ends);
    let h_2_3 = h.powf(2.0 / 3.0);
    let k = ((1.65 * c) / h / k_div).max(1.0);
    let i_in = ((0.9 * c) / h_2_3 / i_div).max(1.0);
    let i_out = ((0.75 * c) / h_2_3 / i_div).max(1.0);
    let i_sustained = (0.75 * i_in.max(i_out)).max(1.0);
    Some(BendFactors {
        h,
        k,
        i_in,
        i_out,
        i_t: 1.0,
        i_sustained,
    })
}

/// Classification of a miter bend by centerline cut spacing `s` vs `r2 * (1 + tan(theta))`.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MiterSpacingKind {
    /// Item 1.2: `s < r2 * (1 + tan(theta))`.
    CloselySpaced,
    /// Item 1.3: `s >= r2 * (1 + tan(theta))` (includes single miter bends).
    WidelySpaced,
}

/// Output of an ASME B31J-2017 Table 1-1 item 1.2 / 1.3 miter bend evaluation.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MiterBendFactors {
    pub spacing_kind: MiterSpacingKind,
    /// Equivalent bend radius `R1` (m).
    pub effective_radius_m: f64,
    /// Flexibility characteristic `h`.
    pub h: f64,
    /// Flexibility factor `k >= 1.0`.
    pub k: f64,
    /// In-plane SIF `i_in >= 1.0`.
    pub i_in: f64,
    /// Out-of-plane SIF `i_out >= 1.0`.
    pub i_out: f64,
    /// Torsional SIF `i_t = 1.0`.
    pub i_t: f64,
    /// Sustained stress index `max(0.75 * max(i_in, i_out), 1.0)`.
    pub i_sustained: f64,
}

/// ASME B31J-2017 Table 1-1 items 1.2 (closely spaced) and 1.3 (widely spaced) miter bend
/// flexibility and stress intensification factors.
///
/// Arguments:
/// - `od_m`, `wall_m`: pipe outside diameter and nominal wall thickness (m)
/// - `half_angle_deg`: miter half-angle `theta` in degrees (one-half the angle between
///   adjacent miter axes; must satisfy `0 < theta < 90`)
/// - `spacing_m`: centerline miter spacing `s` (m); pass `None` or `f64::INFINITY` for a single
///   (widely spaced) miter bend
/// - `flanged_ends`: number of rigid/flanged ends (0, 1, or 2) for the Figure 1-5 correction,
///   which Note (2) and General Note (a) give for closely spaced miters (sketch 1.2) only; a
///   widely spaced or single miter (sketch 1.3) ignores it
/// - `pressure_kpa`, `e_mpa`: design gage pressure and ambient modulus for the Note (4)
///   pressure division of k and i, which the table cites for both miter items, with R1 the
///   effective radius; pass `0.0` for no pressure correction
pub fn miter_bend_factors(
    od_m: f64,
    wall_m: f64,
    half_angle_deg: f64,
    spacing_m: Option<f64>,
    flanged_ends: u8,
    pressure_kpa: f64,
    e_mpa: f64,
) -> Option<MiterBendFactors> {
    let r2 = 0.5 * (od_m - wall_m);
    if !(r2 > 0.0
        && wall_m > 0.0
        && half_angle_deg > 0.0
        && half_angle_deg < 90.0
        && od_m.is_finite()
        && wall_m.is_finite()
        && half_angle_deg.is_finite())
    {
        return None;
    }
    let theta = half_angle_deg.to_radians();
    let tan_t = theta.tan();
    let cot_t = 1.0 / tan_t;
    let threshold = r2 * (1.0 + tan_t);

    let (spacing_kind, effective_radius_m) = match spacing_m {
        Some(s) if s > 0.0 && s.is_finite() && s < threshold => {
            (MiterSpacingKind::CloselySpaced, 0.5 * s * cot_t)
        }
        Some(s) if !(s > 0.0) => return None,
        _ => (MiterSpacingKind::WidelySpaced, 0.5 * r2 * (1.0 + cot_t)),
    };

    let h = wall_m * effective_radius_m / (r2 * r2);
    if !(h > 0.0 && h.is_finite()) {
        return None;
    }

    let c = match spacing_kind {
        MiterSpacingKind::CloselySpaced => flanged_end_correction(h, flanged_ends),
        MiterSpacingKind::WidelySpaced => 1.0,
    };
    let (k_div, i_div) = pressure_divisors(r2, wall_m, effective_radius_m, pressure_kpa, e_mpa);
    let k = ((1.52 * c) / h.powf(5.0 / 6.0) / k_div).max(1.0);
    let i_bend = ((0.9 * c) / h.powf(2.0 / 3.0) / i_div).max(1.0);
    let i_sustained = (0.75 * i_bend).max(1.0);

    Some(MiterBendFactors {
        spacing_kind,
        effective_radius_m,
        h,
        k,
        i_in: i_bend,
        i_out: i_bend,
        i_t: 1.0,
        i_sustained,
    })
}

// ---------------------------------------------------------------------------
// ASME B31J-2017 Table 1-1 Item 3.1: Concentric and eccentric reducers
// ---------------------------------------------------------------------------

/// ASME B16.9 reducer type. ASME B31J-2017 Table 1-1 item 3.1 covers both with the same
/// equations.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ReducerKind {
    Concentric,
    /// Note (11): take the dimensions where the cone angle `alpha` is largest.
    Eccentric,
}

/// Non-serializable overrides for explicit XML and rotation reviews.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ReviewGeometry {
    pub(crate) reducers: BTreeMap<usize, ReducerGeometry>,
    pub(crate) run_only: BTreeMap<usize, LegFactors>,
    pub(crate) plain: std::collections::BTreeSet<usize>,
    pub(crate) bilateral_guides: Vec<usize>,
}

/// Optional geometric overrides for an ASME B16.9 concentric reducer (item 3.1).
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReducerGeometry {
    /// Cone half-angle `alpha` (deg). Defaults to `min(60 * (D1/D2 - 1), 60)`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cone_deg: Option<f64>,
    /// Small-end knuckle radius `r2` (m). Defaults to `0.1 * D1`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub knuckle: Option<f64>,
    /// Small-end cylindrical tangent length `L2` (m). Defaults to `0.1 * D2`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub small_end_length: Option<f64>,
}

/// Range limit violated by a concentric reducer geometry under B31J item 3.1.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ReducerLimit {
    ConeAngle,
    SmallEndSlenderness,
    KnuckleRadius,
    WallRatio,
}

/// Stress intensification factors for a reducer (flexibility factor `k = 1.0`).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReducerFactors {
    pub i_in: f64,
    pub i_out: f64,
    pub i_t: f64,
}

/// ASME B31J-2017 Table 1-1 item 3.1 reducer SIFs from large `(D1, T1)` and small
/// `(D2, T2)` end dimensions (m).
///
/// Defaults `alpha`, `r2`, and `L2` per Note (11) when omitted, raises the SIF for a short
/// small-end cylinder (`L2 < sqrt(D2 * T2)`), and clamps results to `[1.0, 2.0]`.
pub fn reducer_factors(
    large: PipeDims,
    small: PipeDims,
    given: ReducerGeometry,
) -> Result<ReducerFactors, ReducerLimit> {
    let (d1, t1) = (large.od, large.wall);
    let (d2, t2) = (small.od, small.wall);
    let alpha = given.cone_deg.unwrap_or_else(|| (60.0 * (d1 / d2 - 1.0)).min(60.0));
    let r2 = given.knuckle.unwrap_or(0.1 * d1);
    let l2 = given.small_end_length.unwrap_or(0.1 * d2);

    // B31J-2017 Table 1-1, Note (11)(a) and (e) give open intervals.
    // The default estimator can reach its cap. This does not extend
    // applicability of the equation to the cap or to equal matching walls.
    if !(alpha > 5.0 && alpha < 60.0) {
        return Err(ReducerLimit::ConeAngle);
    }
    if !(d2 / t2 > 5.0 && d2 / t2 < 80.0) {
        return Err(ReducerLimit::SmallEndSlenderness);
    }
    if !(r2 / d2 > 0.08 && r2 / d2 < 0.7) {
        return Err(ReducerLimit::KnuckleRadius);
    }
    if !(t1 / t2 > 1.0 && t1 / t2 < 2.12) {
        return Err(ReducerLimit::WallRatio);
    }

    Ok(reducer_equation(d2, t1, t2, alpha, r2, l2))
}

// Algebra only. All design calls must go through reducer_factors above.
fn reducer_equation(d2: f64, t1: f64, t2: f64, alpha: f64, r2: f64, l2: f64) -> ReducerFactors {
    let term = (alpha * t2 / t1).powf(0.8) * (d2 / t2).powf(0.25) * (d2 / r2);
    let short_end = (d2 * t2).sqrt();
    let length_factor = if l2 < short_end {
        2.0 - l2 / short_end
    } else {
        1.0
    };
    let clamp = |v: f64| (v * length_factor).clamp(1.0, 2.0);
    let i = clamp(0.6 + 0.003 * term);
    ReducerFactors {
        i_in: i,
        i_out: i,
        i_t: clamp(0.3 + 0.0015 * term),
    }
}

/// Outside-range sensitivity for a paired XML report only. Never feed this
/// extrapolation back into the compiled model or stress checks.
#[cfg(any(test, feature = "commercial-review"))]
pub(crate) fn xml_wall_sensitivity(large: PipeDims, small: PipeDims) -> Option<ReducerFactors> {
    if reducer_factors(large, small, ReducerGeometry::default()) != Err(ReducerLimit::WallRatio)
        || large.wall >= small.wall || large.wall <= 0. || 2. * small.wall >= small.od
    {
        return None;
    }
    let angle = (60. * (large.od / small.od - 1.)).min(60.);
    Some(reducer_equation(small.od, large.wall, small.wall, angle, 0.1 * large.od, 0.1 * small.od))
}

/// Isolated XML sensitivity for a thick small end. The ordinary factor
/// function returns the first failed limit, so also check every later limit.
#[cfg(any(test, feature = "commercial-review"))]
pub(crate) fn xml_thick_end_sensitivity(large: PipeDims, small: PipeDims) -> Option<ReducerFactors> {
    let r2 = 0.1 * large.od;
    let t = large.wall / small.wall;
    if reducer_factors(large, small, ReducerGeometry::default()) != Err(ReducerLimit::SmallEndSlenderness)
        || !(small.od > 2. * small.wall && small.od / small.wall <= 5.)
        || !(r2 / small.od > 0.08 && r2 / small.od < 0.7)
        || !(t > 1.0 && t < 2.12)
        || !(large.od > 2. * large.wall && small.wall > 0.)
    {
        return None;
    }
    let angle = (60. * (large.od / small.od - 1.)).min(60.);
    Some(reducer_equation(small.od, large.wall, small.wall, angle, r2, 0.1 * small.od))
}

/// ASME B31J-2017 Table 1-1 item 3.1 SIFs for either reducer kind. The table has no separate
/// eccentric item: Note (11) evaluates an eccentric reducer with the same equations, using the
/// dimensions where `alpha` is largest, which the caller passes in `given`.
pub fn reducer_factors_for_kind(
    _kind: ReducerKind,
    large: PipeDims,
    small: PipeDims,
    given: ReducerGeometry,
) -> Result<ReducerFactors, ReducerLimit> {
    reducer_factors(large, small, given)
}

// ---------------------------------------------------------------------------
// Junction detection, EndSif assignment, and branch fitting extraction
// ---------------------------------------------------------------------------

/// Source of an end stress intensification factor on a pipe member.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum EndSifSource {
    TeeRun,
    TeeBranch,
    Reducer,
    Flange,
}

/// Stress intensification factors assigned to one end of a pipe member.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EndSif {
    /// Governing bending SIF (`max(i_in, i_out)`).
    pub i: f64,
    pub i_in: f64,
    pub i_out: f64,
    pub i_t: f64,
    pub i_sustained: f64,
    pub source: EndSifSource,
    /// Unit normal to the tee plane projected onto the member's local `(ey, ez)` axes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub in_plane: Option<[f64; 2]>,
}

/// Start (`i`) and end (`j`) SIFs attached to a member.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MemberEndSifs {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub i: Option<EndSif>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub j: Option<EndSif>,
}

/// Minimal pipe member descriptor used for topology junction detection.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PipeLeg {
    pub id: usize,
    pub node_i: usize,
    pub node_j: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub od: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wall: Option<f64>,
    #[serde(default)]
    pub rolled: bool,
    #[serde(default)]
    pub rigid: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bend_radius: Option<f64>,
}

/// Detected branch connection or reducer junction in a piping network.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Junction {
    Tee {
        #[serde(rename = "nodeId")]
        node_id: usize,
        run: [usize; 2],
        branch: usize,
        /// Declared branch type, or `None` if undeclared.
        #[serde(rename = "type")]
        branch_type: Option<BranchType>,
        geometry: BranchGeometry,
        /// Count of adjacent flanges/rigid components on run pipe ends (`0..=2`).
        #[serde(rename = "flangesOnRun")]
        flanges_on_run: u8,
    },
    Reducer {
        #[serde(rename = "nodeId")]
        node_id: usize,
        large: usize,
        small: usize,
    },
}

/// Out-of-range limit encountered when evaluating a junction.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum JunctionLimit {
    Tee(TeeLimit),
    Reducer(ReducerLimit),
}

/// Record of a junction whose geometry fell outside B31J formula limits.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct JunctionOutOfRange {
    pub node_id: usize,
    pub limit: JunctionLimit,
}

/// Result of assigning ASME B31J SIFs to member ends at detected junctions.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JunctionSifSummary {
    pub by_end: BTreeMap<usize, MemberEndSifs>,
    pub out_of_range: Vec<JunctionOutOfRange>,
    pub undeclared: Vec<usize>,
}

#[inline]
pub(crate) fn cross3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

#[inline]
fn dot3(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

#[inline]
fn norm3(v: [f64; 3]) -> f64 {
    (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt()
}

#[inline]
fn unit3(v: [f64; 3]) -> Option<[f64; 3]> {
    let len = norm3(v);
    if len > 1e-12 {
        Some([v[0] / len, v[1] / len, v[2] / len])
    } else {
        None
    }
}

/// Computes default local `(ey, ez)` axes for an unrolled member with unit axis `ex`:
/// `ez` points towards global `+Z` (or `+X` for vertical members) and `ey = ez x ex`.
pub fn default_local_yz(ex: [f64; 3]) -> ([f64; 3], [f64; 3]) {
    let reference = if ex[2].abs() > 0.999 {
        [1.0, 0.0, 0.0]
    } else {
        [0.0, 0.0, 1.0]
    };
    let d = dot3(ex, reference);
    let ez = unit3([
        reference[0] - d * ex[0],
        reference[1] - d * ex[1],
        reference[2] - d * ex[2],
    ])
    .expect("reference vector is never collinear with ex");
    (cross3(ez, ex), ez)
}

/// Detects branch connections (3 pipes meeting: 2 collinear within 1°, 3rd within 5° of normal)
/// and concentric/in-line reducers (2 collinear pipes of differing OD) from mesh geometry.
///
/// Adjacent flanges on run ends are detected by walking straight collinear run pipe up to
/// B31J Table 1-1 Note (7) distance `0.1 * D^1.4 / T^0.4`.
pub fn pipe_junctions(
    members: &[PipeLeg],
    nodes: &BTreeMap<usize, [f64; 3]>,
    branches: &[BranchSpec],
) -> Vec<Junction> {
    let collinear_cos = (179.0_f64 * PI / 180.0).cos();
    let normal_sin = (5.0_f64 * PI / 180.0).sin();
    let collinear_run_cos = (PI / 180.0).cos();

    let declared: BTreeMap<usize, &BranchSpec> = branches.iter().map(|b| (b.node_id, b)).collect();
    let mut at: BTreeMap<usize, Vec<&PipeLeg>> = BTreeMap::new();
    for m in members {
        if m.od.is_none() || m.wall.is_none() {
            continue;
        }
        at.entry(m.node_i).or_default().push(m);
        at.entry(m.node_j).or_default().push(m);
    }

    let away = |m: &PipeLeg, node_id: usize| -> Option<[f64; 3]> {
        let a = nodes.get(&node_id)?;
        let other = if m.node_i == node_id {
            m.node_j
        } else {
            m.node_i
        };
        let b = nodes.get(&other)?;
        let v = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let len = norm3(v);
        if len > 0.0 {
            Some([v[0] / len, v[1] / len, v[2] / len])
        } else {
            None
        }
    };

    let leg_length = |m: &PipeLeg| -> f64 {
        match (nodes.get(&m.node_i), nodes.get(&m.node_j)) {
            (Some(a), Some(b)) => norm3([b[0] - a[0], b[1] - a[1], b[2] - a[2]]),
            _ => f64::INFINITY,
        }
    };

    let flange_near = |first: &PipeLeg, from: usize, limit: f64| -> bool {
        let Some(along) = away(first, from) else {
            return false;
        };
        let mut leg = first;
        let mut node = from;
        let mut straight = 0.0;
        let mut walked = BTreeSet::new();
        while walked.insert(leg.id) {
            if leg.rigid {
                return true;
            }
            if leg.bend_radius.is_some() {
                return false;
            }
            let Some(dir) = away(leg, node) else {
                return false;
            };
            if dot3(along, dir) < collinear_run_cos {
                return false;
            }
            straight += leg_length(leg);
            if !(straight < limit) {
                return false;
            }
            let far = if leg.node_i == node {
                leg.node_j
            } else {
                leg.node_i
            };
            let next: Vec<&PipeLeg> = at
                .get(&far)
                .map(|v| v.iter().copied().filter(|m| m.id != leg.id).collect())
                .unwrap_or_default();
            if next.len() != 1 {
                return false;
            }
            leg = next[0];
            node = far;
        }
        false
    };

    let mut out = Vec::new();
    for (&node_id, legs) in &at {
        let mut dirs = Vec::with_capacity(legs.len());
        let mut all_valid = true;
        for m in legs {
            if let Some(d) = away(m, node_id) {
                dirs.push(d);
            } else {
                all_valid = false;
                break;
            }
        }
        if !all_valid {
            continue;
        }

        if legs.len() == 3 {
            for [a, b, c] in [[0, 1, 2], [0, 2, 1], [1, 2, 0]] {
                if dot3(dirs[a], dirs[b]) > collinear_cos {
                    continue;
                }
                if dot3(dirs[a], dirs[c]).abs() > normal_sin {
                    continue;
                }
                let spec = declared.get(&node_id).copied();
                let t_run = legs[a].wall.unwrap();
                let d_mean = legs[a].od.unwrap() - t_run;
                let limit = 0.1 * d_mean.powf(1.4) / t_run.powf(0.4);
                let mut run_ids = [legs[a].id, legs[b].id];
                run_ids.sort_unstable();
                let flanges = u8::from(flange_near(legs[a], node_id, limit))
                    + u8::from(flange_near(legs[b], node_id, limit));
                out.push(Junction::Tee {
                    node_id,
                    run: run_ids,
                    branch: legs[c].id,
                    branch_type: spec.map(|s| s.branch_type),
                    geometry: spec.map(|s| s.geometry).unwrap_or_default(),
                    flanges_on_run: flanges,
                });
                break;
            }
        } else if legs.len() == 2 && dot3(dirs[0], dirs[1]) <= collinear_cos {
            let od0 = legs[0].od.unwrap();
            let od1 = legs[1].od.unwrap();
            if (od0 - od1).abs() > 0.0 {
                let (large, small) = if od0 > od1 {
                    (legs[0].id, legs[1].id)
                } else {
                    (legs[1].id, legs[0].id)
                };
                out.push(Junction::Reducer {
                    node_id,
                    large,
                    small,
                });
            }
        }
    }
    out
}

/// B31J-2017 Table 1-1 Note (7) conditions that the detector can check from the mesh, beyond
/// the formula limits of `branch_factors`, for every detected tee.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Note7Issue {
    /// (e): the run pipe changes diameter or wall within two run diameters of the branch
    /// centreline on at least one side.
    RunNotMaintained,
    /// Three or more pipes meet at the node but not as a branch connection the factors cover
    /// (run collinear within 1°, branch within 5° of normal to it): no tee SIF is applied.
    NotABranchConnection,
}

/// Note (7) issues per node: (e) for each detected tee, and nodes where three or more pipes
/// meet without forming a detected tee.
pub fn note7_issues(
    members: &[PipeLeg],
    nodes: &BTreeMap<usize, [f64; 3]>,
    junctions: &[Junction],
) -> Vec<(usize, Note7Issue)> {
    let mut at: BTreeMap<usize, Vec<&PipeLeg>> = BTreeMap::new();
    for m in members.iter().filter(|m| m.od.is_some() && m.wall.is_some()) {
        at.entry(m.node_i).or_default().push(m);
        at.entry(m.node_j).or_default().push(m);
    }
    let length = |m: &PipeLeg| match (nodes.get(&m.node_i), nodes.get(&m.node_j)) {
        (Some(a), Some(b)) => norm3([b[0] - a[0], b[1] - a[1], b[2] - a[2]]),
        _ => f64::INFINITY,
    };
    let same = |a: f64, b: f64| (a - b).abs() <= 1e-6 * a.abs().max(b.abs());
    // Walks the run from `node` along `first` until two run diameters are covered; false when
    // a pipe of another diameter or wall comes first. A rigid component (flange, valve), the
    // end of the line or another junction ends the walk: no other run pipe follows.
    let maintained = |first: &PipeLeg, node: usize| -> bool {
        let (od, wall) = (first.od.unwrap(), first.wall.unwrap());
        let limit = 2.0 * od;
        let (mut leg, mut at_node, mut covered) = (first, node, 0.0);
        let mut walked = BTreeSet::new();
        while walked.insert(leg.id) {
            if leg.rigid {
                return true;
            }
            if !same(leg.od.unwrap(), od) || !same(leg.wall.unwrap(), wall) {
                return false;
            }
            covered += length(leg);
            if covered >= limit {
                return true;
            }
            let far = if leg.node_i == at_node { leg.node_j } else { leg.node_i };
            let next: Vec<&PipeLeg> = at
                .get(&far)
                .map(|v| v.iter().copied().filter(|m| m.id != leg.id).collect())
                .unwrap_or_default();
            if next.len() != 1 {
                return true;
            }
            leg = next[0];
            at_node = far;
        }
        true
    };
    let by_id: BTreeMap<usize, &PipeLeg> = members.iter().map(|m| (m.id, m)).collect();
    let mut out = Vec::new();
    let mut tees = BTreeSet::new();
    for j in junctions {
        if let Junction::Tee { node_id, run, .. } = *j {
            tees.insert(node_id);
            let ok = run
                .iter()
                .filter_map(|id| by_id.get(id))
                .all(|m| maintained(m, node_id));
            if !ok {
                out.push((node_id, Note7Issue::RunNotMaintained));
            }
        }
    }
    for (&node_id, legs) in &at {
        if legs.iter().filter(|m| !m.rigid).count() >= 3 && !tees.contains(&node_id) {
            out.push((node_id, Note7Issue::NotABranchConnection));
        }
    }
    out.sort_unstable_by_key(|(n, _)| *n);
    out
}

/// Evaluates ASME B31J SIFs for every member end meeting a detected branch connection or
/// concentric reducer.
///
/// Junctions outside B31J formula limits are reported in `out_of_range` and left without
/// elevated SIFs; undeclared branches are conservatively evaluated as `FabricatedTee` and
/// recorded in `undeclared`.
pub fn junction_sifs(
    members: &[PipeLeg],
    junctions: &[Junction],
    nodes: Option<&BTreeMap<usize, [f64; 3]>>,
) -> JunctionSifSummary {
    junction_sifs_with_geometry(members, junctions, nodes, &BTreeMap::new())
}

pub(crate) fn junction_sifs_with_geometry(
    members: &[PipeLeg],
    junctions: &[Junction],
    nodes: Option<&BTreeMap<usize, [f64; 3]>>,
    geometry: &BTreeMap<usize, ReducerGeometry>,
) -> JunctionSifSummary {
    let by_id: BTreeMap<usize, &PipeLeg> = members.iter().map(|m| (m.id, m)).collect();
    let mut summary = JunctionSifSummary::default();

    let member_axis = |m: &PipeLeg| -> Option<[f64; 3]> {
        let map = nodes?;
        let a = map.get(&m.node_i)?;
        let b = map.get(&m.node_j)?;
        unit3([b[0] - a[0], b[1] - a[1], b[2] - a[2]])
    };

    let dims = |id: usize| -> PipeDims {
        let m = by_id[&id];
        PipeDims {
            od: m.od.unwrap(),
            wall: m.wall.unwrap(),
        }
    };

    let mut put = |member_id: usize,
                   node_id: usize,
                   i_in: f64,
                   i_out: f64,
                   i_t: f64,
                   source: EndSifSource,
                   normal: Option<[f64; 3]>| {
        let m = by_id[&member_id];
        let i = i_in.max(i_out);
        let in_plane = match (normal, m.rolled) {
            (Some(n), false) => member_axis(m).map(|ex| {
                let (ey, ez) = default_local_yz(ex);
                [dot3(n, ey), dot3(n, ez)]
            }),
            _ => None,
        };
        let sif = EndSif {
            i,
            i_in,
            i_out,
            i_t,
            i_sustained: (0.75 * i).max(1.0),
            source,
            in_plane,
        };
        let entry = summary.by_end.entry(member_id).or_default();
        if m.node_i == node_id {
            entry.i = Some(sif);
        } else {
            entry.j = Some(sif);
        }
    };

    for j in junctions {
        match *j {
            Junction::Tee {
                node_id,
                run,
                branch,
                branch_type,
                geometry,
                flanges_on_run,
            } => {
                if branch_type.is_none() {
                    summary.undeclared.push(node_id);
                }
                let kind = branch_type.unwrap_or(UNDECLARED_BRANCH);
                match branch_factors(kind, dims(run[0]), dims(branch), geometry, flanges_on_run) {
                    Err(limit) => summary.out_of_range.push(JunctionOutOfRange {
                        node_id,
                        limit: JunctionLimit::Tee(limit),
                    }),
                    Ok(factors) => {
                        let normal = match (member_axis(by_id[&run[0]]), member_axis(by_id[&branch])) {
                            (Some(ra), Some(ba)) => unit3(cross3(ra, ba)),
                            _ => None,
                        };
                        for run_id in run {
                            put(
                                run_id,
                                node_id,
                                factors.run.i_in,
                                factors.run.i_out,
                                factors.run.i_t,
                                EndSifSource::TeeRun,
                                normal,
                            );
                        }
                        put(
                            branch,
                            node_id,
                            factors.branch.i_in,
                            factors.branch.i_out,
                            factors.branch.i_t,
                            EndSifSource::TeeBranch,
                            normal,
                        );
                    }
                }
            }
            Junction::Reducer {
                node_id,
                large,
                small,
            } => match reducer_factors(
                dims(large), dims(small), geometry.get(&node_id).copied().unwrap_or_default(),
            ) {
                Err(limit) => summary.out_of_range.push(JunctionOutOfRange {
                    node_id,
                    limit: JunctionLimit::Reducer(limit),
                }),
                Ok(r) => {
                    put(large, node_id, r.i_in, r.i_out, r.i_t, EndSifSource::Reducer, None);
                    put(small, node_id, r.i_in, r.i_out, r.i_t, EndSifSource::Reducer, None);
                }
            },
        }
    }
    summary
}

// ---------------------------------------------------------------------------
// Local rotational fitting flexibility (fittings.ts + B31J Table 1-2)
// ---------------------------------------------------------------------------

/// Flexibility factor standing for a rigid direction of a branch connection. B31J-2017
/// Table 1-1 Note (7): a Table 1-2 flexibility factor ≤ 1.0 makes that direction rigid. The
/// spring keeps `E * I / (k * d)` with this `k`: a rotation of `1e-4` pipe diameters of the
/// branch, negligible next to any pipe element, while staying within four orders of magnitude
/// of the flexible directions at the same node so the solver's conditioning check passes.
pub const RIGID_FLEXIBILITY_FACTOR: f64 = 1.0e-4;

/// Global orientation of a branch connection, unit vectors in global coordinates.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BranchAxes {
    /// Branch leg axis, the torsional direction of `k_tb`.
    pub branch: [f64; 3],
    /// Normal to the plane of the run and branch axes, the in-plane bending axis of `k_ib`.
    pub normal: [f64; 3],
}

/// B31J flexibility factors of a branch leg at the node where it meets the run.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NodeFitting {
    pub element_id: usize,
    pub node_id: usize,
    /// In-plane, out-of-plane and torsional flexibility factors `k_ib`, `k_ob`, `k_tb`
    /// (each `>= 1.0`; `1.0` is rigid).
    pub k_in: f64,
    pub k_out: f64,
    pub k_t: f64,
    /// Orientation of the connection, when the node coordinates are known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub axes: Option<BranchAxes>,
    /// Outside diameter of the run pipe, m. B31J-2017 Figure 1-6 places the branch flexibility
    /// on the run pipe surface, with a rigid length from the run centerline to it.
    #[serde(default)]
    pub run_od_m: f64,
    /// Outside diameter of the branch pipe, m.
    #[serde(default)]
    pub branch_od_m: f64,
}

/// Leg properties used to convert a B31J flexibility factor `k` into rotational stiffness.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FittingPipe {
    /// Young's modulus of the leg, MPa.
    pub e_mpa: f64,
    /// Second moment of area of the leg, m^4.
    pub i_m4: f64,
    /// Mean diameter of the leg, m.
    pub d_mean_m: f64,
}

/// Rotational stiffnesses `E * I / (k * d)` (kN·m/rad) of a branch connection,
/// with the local directions and global diagonal where available.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FittingSpec {
    pub element_id: usize,
    pub node_id: usize,
    pub stiffness_knm_per_rad: [f64; 3],
    /// True when the global diagonal above represents all three principal
    /// stiffnesses directly. For inclined joints the compiler instead
    /// projects the rotations onto `axes` and uses the local stiffnesses.
    pub directional: bool,
    /// Branch and in-plane bending axes, when the run and branch define a plane.
    #[serde(default)]
    pub axes: Option<BranchAxes>,
    /// Rotational stiffness in-plane, out-of-plane and in torsion (kN·m/rad), for a joint that
    /// carries its own axes instead of the global ones.
    #[serde(default)]
    pub joint_stiffness_knm_per_rad: [f64; 3],
    /// Distance from the intersection point to the run pipe surface along the branch, m: the
    /// rigid length of B31J-2017 Figure 1-6, at the end of which the connector sits.
    #[serde(default)]
    pub surface_offset_m: f64,
    /// B31J-2017 Table 1-1 Note (1): the branch SIFs apply at the intersection point when
    /// do/Do > 0.5 (`true`), and at the branch centerline on the run pipe surface otherwise.
    #[serde(default)]
    pub sif_at_intersection: bool,
}

/// Reason a [`NodeFitting`] could not be translated into a rotational stiffness.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FittingSkipReason {
    NoPipe,
    FactorBelowOne,
    NoStiffness,
}

/// Record of a skipped fitting during translation.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SkippedFitting {
    pub element_id: usize,
    pub node_id: usize,
    pub reason: FittingSkipReason,
}

/// Output of translating [`NodeFitting`] declarations into solver rotational stiffnesses.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FittingTranslation {
    pub fittings: Vec<FittingSpec>,
    pub skipped: Vec<SkippedFitting>,
}

/// Converts a B31J flexibility factor `k` into rotational stiffness `E * I / (k * d)` in
/// kN·m/rad (with `E` in MPa, `I` in m^4, `d` in m).
///
/// Returns `0.0` if `factor < 1.0` or any pipe property is non-positive / non-finite.
pub fn fitting_stiffness(factor: f64, pipe: FittingPipe) -> f64 {
    if !(factor >= MIN_FLEXIBILITY_FACTOR && factor.is_finite()) {
        return 0.0;
    }
    if !(pipe.e_mpa > 0.0
        && pipe.i_m4 > 0.0
        && pipe.d_mean_m > 0.0
        && pipe.e_mpa.is_finite()
        && pipe.i_m4.is_finite()
        && pipe.d_mean_m.is_finite())
    {
        return 0.0;
    }
    (pipe.e_mpa * 1000.0 * pipe.i_m4) / (factor * pipe.d_mean_m)
}

/// Index of the global axis a unit vector lies on, if any.
fn global_axis(v: [f64; 3]) -> Option<usize> {
    (0..3).find(|&a| v[a].abs() > 1.0 - 1e-9)
}

/// Translates model fittings into rotational stiffnesses, reporting invalid entries instead
/// of silently clamping or dropping them. A factor of exactly `1.0` is rigid
/// ([`RIGID_FLEXIBILITY_FACTOR`]).
pub fn fittings_of<F>(fittings: &[NodeFitting], pipe_of: F) -> FittingTranslation
where
    F: Fn(usize) -> Option<FittingPipe>,
{
    let mut out = FittingTranslation::default();
    for f in fittings {
        let skip = |reason| SkippedFitting {
            element_id: f.element_id,
            node_id: f.node_id,
            reason,
        };
        let Some(pipe) = pipe_of(f.element_id) else {
            out.skipped.push(skip(FittingSkipReason::NoPipe));
            continue;
        };
        let factors = [f.k_in, f.k_out, f.k_t];
        if !factors.iter().all(|&k| k >= MIN_FLEXIBILITY_FACTOR && k.is_finite()) {
            out.skipped.push(skip(FittingSkipReason::FactorBelowOne));
            continue;
        }
        let stiffness = |k: f64| {
            if k > MIN_FLEXIBILITY_FACTOR {
                fitting_stiffness(k, pipe)
            } else {
                fitting_stiffness(MIN_FLEXIBILITY_FACTOR, pipe) * (MIN_FLEXIBILITY_FACTOR / RIGID_FLEXIBILITY_FACTOR)
            }
        };
        let [k_in, k_out, k_t] = factors.map(stiffness);
        if ![k_in, k_out, k_t].iter().all(|&k| k > 0.0 && k.is_finite()) {
            out.skipped.push(skip(FittingSkipReason::NoStiffness));
            continue;
        }
        let aligned = f.axes.and_then(|a| {
            let (b, n) = (global_axis(a.branch)?, global_axis(a.normal)?);
            (b != n).then_some((b, n))
        });
        let (stiffness_knm_per_rad, directional) = match aligned {
            Some((b, n)) => {
                let mut by_axis = [k_out; 3];
                by_axis[b] = k_t;
                by_axis[n] = k_in;
                (by_axis, true)
            }
            None => ([k_in; 3], false),
        };
        out.fittings.push(FittingSpec {
            element_id: f.element_id,
            node_id: f.node_id,
            stiffness_knm_per_rad,
            directional,
            axes: f.axes,
            joint_stiffness_knm_per_rad: [k_in, k_out, k_t],
            surface_offset_m: 0.5 * f.run_od_m,
            sif_at_intersection: f.run_od_m > 0.0 && f.branch_od_m > 0.5 * f.run_od_m,
        });
    }
    out
}

/// Extracts the branch leg's rotational flexibility (`k_ib`, `k_ob`, `k_tb`) for every
/// in-range tee junction with any factor above 1.0: the branch-side model of ASME B31J-2017
/// Figure C-2-3. Run leg factors are not modelled (Figure C-2-3 treats the run as rigid). With
/// `nodes`, each fitting carries the global orientation of its connection.
pub fn tee_branch_fittings(
    members: &[PipeLeg],
    junctions: &[Junction],
    nodes: Option<&BTreeMap<usize, [f64; 3]>>,
) -> Vec<NodeFitting> {
    let by_id: BTreeMap<usize, &PipeLeg> = members.iter().map(|m| (m.id, m)).collect();
    let away = |m: &PipeLeg, from: usize| -> Option<[f64; 3]> {
        let map = nodes?;
        let to = if m.node_i == from { m.node_j } else { m.node_i };
        let (a, b) = (map.get(&from)?, map.get(&to)?);
        unit3([b[0] - a[0], b[1] - a[1], b[2] - a[2]])
    };
    let mut out = Vec::new();
    for j in junctions {
        let Junction::Tee {
            node_id,
            run,
            branch,
            branch_type,
            geometry,
            flanges_on_run,
        } = *j
        else {
            continue;
        };
        let run_leg = by_id[&run[0]];
        let branch_leg = by_id[&branch];
        let Ok(factors) = branch_factors(
            branch_type.unwrap_or(UNDECLARED_BRANCH),
            PipeDims {
                od: run_leg.od.unwrap(),
                wall: run_leg.wall.unwrap(),
            },
            PipeDims {
                od: branch_leg.od.unwrap(),
                wall: branch_leg.wall.unwrap(),
            },
            geometry,
            flanges_on_run,
        ) else {
            continue;
        };
        let k = factors.branch;
        if k.k_in.max(k.k_out).max(k.k_t) > MIN_FLEXIBILITY_FACTOR {
            let axes = match (away(run_leg, node_id), away(branch_leg, node_id)) {
                (Some(r), Some(b)) => unit3(cross3(r, b)).map(|normal| BranchAxes { branch: b, normal }),
                _ => None,
            };
            out.push(NodeFitting {
                element_id: branch,
                node_id,
                k_in: k.k_in,
                k_out: k.k_out,
                k_t: k.k_t,
                axes,
                run_od_m: run_leg.od.unwrap(),
                branch_od_m: branch_leg.od.unwrap(),
            });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const DN600: PipeDims = PipeDims {
        od: 0.6096,
        wall: 0.00953,
    };
    const DN500: PipeDims = PipeDims {
        od: 0.508,
        wall: 0.00953,
    };

    fn assert_close(actual: f64, expected: f64, tol: f64) {
        assert!(
            (actual - expected).abs() <= tol,
            "actual {actual} != expected {expected} (tol {tol})"
        );
    }

    #[test]
    fn welding_tee_dn600_x_dn500_and_size_on_size_match_b31j() {
        let f = welding_tee_factors(DN600, DN500).expect("in range");
        assert_close(f.run.i_in, 2.8678, 5e-4);
        assert_close(f.run.i_out, 1.1552, 5e-4);
        assert_close(f.run.i_t, 2.8160, 5e-4);
        assert_close(f.run.k_in, 1.1244, 5e-4);
        assert_eq!(f.run.k_out, 1.0);
        assert_close(f.branch.i_in, 3.1822, 5e-4);
        assert_close(f.branch.i_out, 3.9099, 5e-4);
        assert_close(f.branch.i_t, 3.4147, 5e-4);
        assert_close(f.branch.k_in, 2.0007, 5e-4);
        assert_close(f.branch.k_out, 7.3081, 5e-4);

        let sos = welding_tee_factors(DN600, DN600).expect("size on size");
        assert_close(sos.branch.k_in, 4.1297, 5e-4);
        assert_close(sos.run.i_in, 3.2776, 5e-4);
        assert_close(sos.branch.i_out, 4.1876, 5e-4);
    }

    /// The 8" x 6" STD welding tee of CAESAR II Tutorial A, checked by hand against B31J-2017
    /// Table 1-1 item 2.1 with R = (D_o - T)/2 and r = (d_o - t)/2 (General Notes):
    /// R/T = 12.893, d/D = 0.7642, t/T = 0.8696. The run out-of-plane equation
    /// 0.61 (R/T)^0.29 (d/D)^1.95 (t/T)^-0.53 gives 0.816, and General Note (b)(1) ("Flexibility
    /// and stress intensification factors shall not be less than 1.0") makes it 1.0. Note (7)
    /// only raises i_ir to i_or and i_ob to i_ib, which does not apply here (2.125 > 1.0,
    /// 1.985 > 1.567).
    #[test]
    fn welding_tee_8_x_6_std_run_out_of_plane_sif_is_the_unit_floor() {
        const IN: f64 = 0.0254;
        let run = PipeDims { od: 8.625 * IN, wall: 0.322 * IN };
        let branch = PipeDims { od: 6.625 * IN, wall: 0.280 * IN };
        let (rt, x, tt) = (
            (8.625 - 0.322) / 2.0 / 0.322,
            (6.625 - 0.280) / (8.625 - 0.322),
            0.280 / 0.322,
        );
        let i_or_raw = 0.61 * f64::powf(rt, 0.29) * f64::powf(x, 1.95) * f64::powf(tt, -0.53);
        assert_close(i_or_raw, 0.8162, 5e-4);
        let f = welding_tee_factors(run, branch).expect("in range");
        assert_eq!(f.run.i_out, 1.0);
        assert_close(f.run.i_in, 2.125, 1e-3);
        assert_close(f.branch.i_in, 1.567, 1e-3);
        assert_close(f.branch.i_out, 1.985, 1e-3);
    }

    #[test]
    fn branch_factors_floor_at_one_and_enforce_range_limits() {
        let small = welding_tee_factors(
            PipeDims {
                od: 0.6096,
                wall: 0.0381,
            },
            PipeDims {
                od: 0.0603,
                wall: 0.00391,
            },
        )
        .expect("in range");
        for leg in [small.run, small.branch] {
            assert!(leg.k_in >= 1.0 && leg.k_out >= 1.0 && leg.k_t >= 1.0);
            assert!(leg.i_in >= 1.0 && leg.i_out >= 1.0 && leg.i_t >= 1.0);
        }

        assert_eq!(
            welding_tee_factors(DN500, DN600),
            Err(TeeLimit::BranchOverRun)
        );
        assert_eq!(
            welding_tee_factors(PipeDims { od: 1.2, wall: 0.006 }, DN500),
            Err(TeeLimit::RunSlenderness)
        );
        assert_eq!(
            welding_tee_factors(DN600, PipeDims { od: 0.508, wall: 0.0127 }),
            Err(TeeLimit::BranchWall)
        );
    }

    /// The same pipe size written with the inch OD (168.275 mm) on the run and the rounded
    /// metric OD of ASME B36.10M (168.3 mm) on the branch is an equal tee, not a branch over
    /// its run; a branch a full rounding step larger still is.
    #[test]
    fn equal_tee_with_rounded_metric_branch_od() {
        let run = PipeDims { od: 0.168275, wall: 0.0109728 };
        let metric = PipeDims { od: 0.1683, wall: 0.0109728 };
        assert_eq!(welding_tee_factors(run, metric), welding_tee_factors(run, run));
        assert!(welding_tee_factors(run, run).is_ok());
        let larger = PipeDims { od: 0.1684, wall: 0.0109728 };
        assert_eq!(welding_tee_factors(run, larger), Err(TeeLimit::BranchOverRun));
    }

    #[test]
    fn all_six_b31j_branch_sketches_and_note7_bounds() {
        let tee = branch_factors(BranchType::WeldingTee, DN600, DN500, BranchGeometry::default(), 0).unwrap();
        let reinf = branch_factors(
            BranchType::ReinforcedTee,
            DN600,
            DN500,
            BranchGeometry {
                pad_thickness: Some(0.0127),
                ..Default::default()
            },
            0,
        )
        .unwrap();
        assert_close(reinf.run.i_in, 3.3950, 5e-4);
        assert_close(reinf.run.i_t, 2.8160, 5e-4);
        assert_close(reinf.branch.i_out, 6.5737, 5e-4);
        assert_close(reinf.branch.k_in, 3.7226, 5e-4);

        let fab = branch_factors(BranchType::FabricatedTee, DN600, DN500, BranchGeometry::default(), 0).unwrap();
        assert_close(fab.run.i_in, 4.3464, 5e-4);
        assert_close(fab.branch.i_in, 4.9719, 5e-4);
        assert_close(fab.branch.i_out, 12.9868, 5e-4);
        assert_close(fab.branch.k_in, 8.9654, 5e-4);

        let ext = branch_factors(BranchType::ExtrudedOutlet, DN600, DN500, BranchGeometry::default(), 0).unwrap();
        assert_close(ext.run.i_in, 4.0194, 5e-4);
        assert_close(ext.branch.i_in, 4.6623, 5e-4);
        assert_close(ext.branch.i_out, 7.3169, 5e-4);
        let ext_big_rx = branch_factors(
            BranchType::ExtrudedOutlet,
            DN600,
            DN500,
            BranchGeometry {
                crotch_radius: Some(0.08),
                ..Default::default()
            },
            0,
        )
        .unwrap();
        assert!(ext_big_rx.run.i_in < ext.run.i_in);

        let insert = branch_factors(BranchType::ContourInsert, DN600, DN500, BranchGeometry::default(), 0).unwrap();
        assert_close(insert.run.i_in, 2.9263, 5e-4);
        assert_close(insert.branch.i_out, 4.4684, 5e-4);
        assert_close(insert.branch.k_in, 2.4965, 5e-4);

        let olet = branch_factors(
            BranchType::WeldedOnFitting,
            DN600,
            DN500,
            BranchGeometry {
                fitting_radius: Some(0.35),
                ..Default::default()
            },
            0,
        )
        .unwrap();
        assert_close(olet.run.i_in, 4.2468, 5e-4);
        assert_close(olet.branch.i_in, 4.1073, 5e-4);
        assert_close(olet.branch.i_out, 10.2789, 5e-4);
        assert_close(olet.branch.k_in, 2.2871, 5e-4);

        // Reinforced tee without pad thickness falls back to fabricated tee.
        assert_eq!(
            branch_factors(BranchType::ReinforcedTee, DN600, DN500, BranchGeometry::default(), 0).unwrap(),
            fab
        );

        // Every sketch stays within [welding tee, fabricated tee] per Note (7).
        for bt in [
            BranchType::ReinforcedTee,
            BranchType::ExtrudedOutlet,
            BranchType::ContourInsert,
            BranchType::WeldedOnFitting,
        ] {
            let f = branch_factors(
                bt,
                DN600,
                DN500,
                BranchGeometry {
                    pad_thickness: Some(0.0127),
                    crotch_radius: Some(0.03),
                    fitting_radius: Some(0.35),
                },
                0,
            )
            .unwrap();
            for (l, lo, hi) in [(f.run, tee.run, fab.run), (f.branch, tee.branch, fab.branch)] {
                assert!(l.k_in >= lo.k_in - 1e-12 && l.k_in <= hi.k_in + 1e-12);
                assert!(l.k_out >= lo.k_out - 1e-12 && l.k_out <= hi.k_out + 1e-12);
                assert!(l.k_t >= lo.k_t - 1e-12 && l.k_t <= hi.k_t + 1e-12);
                assert!(l.i_in >= lo.i_in - 1e-12 && l.i_in <= hi.i_in + 1e-12);
                assert!(l.i_out >= lo.i_out - 1e-12 && l.i_out <= hi.i_out + 1e-12);
                assert!(l.i_t >= lo.i_t - 1e-12 && l.i_t <= hi.i_t + 1e-12);
            }
        }
    }

    #[test]
    fn note_9_caps_rx_at_r_and_note_10_floors_r_over_rp_at_0_6() {
        let r_branch = 0.5 * (DN500.od - DN500.wall);
        let geo = |given| build_geo(DN600, DN500, given);

        // Note (9), sketch 2.4: "If rx/r > 1 use rx/r = 1".
        let rx = |v| BranchGeometry {
            crotch_radius: Some(v),
            ..Default::default()
        };
        assert_eq!(sketch_24(&geo(rx(1.6 * r_branch))), sketch_24(&geo(rx(r_branch))));
        assert_ne!(sketch_24(&geo(rx(0.9 * r_branch))), sketch_24(&geo(rx(r_branch))));

        // Note (10), sketch 2.6: "If r/rp < 0.6, then use r/rp = 0.6".
        let rp = |v| BranchGeometry {
            fitting_radius: Some(v),
            ..Default::default()
        };
        assert_eq!(sketch_26(&geo(rp(r_branch / 0.4))), sketch_26(&geo(rp(r_branch / 0.6))));
        assert_ne!(sketch_26(&geo(rp(r_branch / 0.7))), sketch_26(&geo(rp(r_branch / 0.6))));
    }

    #[test]
    fn flanged_end_bend_and_run_corrections_match_b31j_fig15_and_table13() {
        let b0 = bend_factors(0.6096, 0.00953, 0.6096, 0.0, 202_300.0, 0).unwrap();
        assert_close(b0.h, 0.064535, 1e-6);
        assert_close(b0.k, 25.5676, 5e-4);
        assert_close(b0.i_in, 5.5939, 5e-4);
        assert_close(b0.i_out, 4.6616, 5e-4);

        let b1 = bend_factors(0.6096, 0.00953, 0.6096, 0.0, 202_300.0, 1).unwrap();
        assert_close(flanged_end_correction(b1.h, 1), 0.633333, 1e-6);
        assert_close(b1.k, 16.1928, 5e-4);
        assert_close(b1.i_in, 3.5428, 5e-4);
        assert_close(b1.i_out, 2.9523, 5e-4);
        assert_close(b1.i_sustained, 2.6571, 5e-4);

        let b2 = bend_factors(0.6096, 0.00953, 0.6096, 0.0, 202_300.0, 2).unwrap();
        assert_close(flanged_end_correction(b2.h, 2), 0.401111, 1e-6);
        assert_close(b2.k, 10.2554, 5e-4);
        assert_close(b2.i_in, 2.2438, 5e-4);
        assert_close(b2.i_out, 1.8698, 5e-4);
        assert_eq!(flanged_end_correction(1.5, 1), 1.0);
        assert_eq!(flanged_end_correction(1.5, 2), 1.0);

        let one = flanged_run_correction(1, 62.96642, 0.830686);
        assert_close(one.k_in, 0.83863198, 1e-7);
        assert_close(one.k_out, 0.593186734, 1e-7);
        assert_close(one.k_t, 0.974461067, 1e-7);

        let two = flanged_run_correction(2, 62.96642, 0.830686);
        assert_close(two.k_in, 0.590076501, 1e-7);
        assert_close(two.k_out, 0.379097506, 1e-7);
        assert_close(two.k_t, 0.60199952, 1e-7);

        let plain = branch_factors(BranchType::WeldingTee, DN600, DN500, BranchGeometry::default(), 0).unwrap();
        let stiff = branch_factors(BranchType::WeldingTee, DN600, DN500, BranchGeometry::default(), 1).unwrap();
        assert_close(stiff.branch.k_in, plain.branch.k_in * 0.83863198, 1e-4);
        assert_eq!(stiff.branch.i_in, plain.branch.i_in);
        assert_eq!(stiff.run, plain.run);
    }

    #[test]
    fn miter_bends_closely_and_widely_spaced() {
        // DN600 Sch STD (r2 = 0.300035 m), 15 deg half-angle (30 deg per cut, 3-cut 90 deg miter)
        let close = miter_bend_factors(0.6096, 0.00953, 15.0, Some(0.25), 0, 0.0, 0.0).unwrap();
        assert_eq!(close.spacing_kind, MiterSpacingKind::CloselySpaced);
        let r2 = 0.5 * (0.6096 - 0.00953);
        let cot15 = 1.0 / 15.0_f64.to_radians().tan();
        let expected_h = 0.00953 * (0.5 * 0.25 * cot15) / (r2 * r2);
        assert_close(close.h, expected_h, 1e-9);
        assert_close(close.k, 1.52 / expected_h.powf(5.0 / 6.0), 1e-6);
        assert_close(close.i_in, 0.9 / expected_h.powf(2.0 / 3.0), 1e-6);

        let wide = miter_bend_factors(0.6096, 0.00953, 22.5, None, 0, 0.0, 0.0).unwrap();
        assert_eq!(wide.spacing_kind, MiterSpacingKind::WidelySpaced);
        let cot225 = 1.0 / 22.5_f64.to_radians().tan();
        let h_wide = 0.00953 * (0.5 * r2 * (1.0 + cot225)) / (r2 * r2);
        assert_close(wide.h, h_wide, 1e-9);
        assert!(wide.k > 1.0 && wide.i_in > 1.0);

        // Note (2) and the factor c of General Note (a) cover sketches 1.1 and 1.2 only:
        // a flanged end reduces a closely spaced miter, never a widely spaced one (1.3).
        let close_flanged = miter_bend_factors(0.6096, 0.00953, 15.0, Some(0.25), 2, 0.0, 0.0).unwrap();
        assert!(close_flanged.k < close.k);
        assert!(close_flanged.i_in < close.i_in);
        let wide_flanged = miter_bend_factors(0.6096, 0.00953, 22.5, None, 2, 0.0, 0.0).unwrap();
        assert_eq!(wide_flanged, wide);
    }

    #[test]
    fn reducer_uses_open_limits_including_default_angle() {
        let large = PipeDims { od: 0.2, wall: 0.010 };
        let small = PipeDims { od: 0.15, wall: 0.008 };
        let explicit = |a| ReducerGeometry { cone_deg: Some(a), ..Default::default() };
        for a in [5., 60., 60.0000000005] {
            assert_eq!(reducer_factors(large, small, explicit(a)), Err(ReducerLimit::ConeAngle));
        }
        for a in [5.001, 59.999] {
            assert!(reducer_factors(large, small, explicit(a)).is_ok());
        }
        for od in [0.3, 0.31] {
            let body = PipeDims { od, ..large };
            assert_eq!(reducer_factors(body, small, Default::default()), Err(ReducerLimit::ConeAngle));
            // An actual supported angle supersedes the estimate.
            assert!(reducer_factors(body, small, explicit(45.)).is_ok());
        }
        for ratio in [1. - 5e-10, 1., 2.12] {
            let body = PipeDims { wall: ratio * small.wall, ..large };
            assert_eq!(reducer_factors(body, small, Default::default()), Err(ReducerLimit::WallRatio));
        }
        for ratio in [1.001, 2.119] {
            let body = PipeDims { wall: ratio * small.wall, ..large };
            assert!(reducer_factors(body, small, Default::default()).is_ok());
        }
    }

    #[test]
    fn thick_end_review_cannot_bypass_another_reducer_limit() {
        let small = PipeDims { od: 0.15, wall: 0.035 };
        let large = PipeDims { od: 0.2, wall: 0.04 };
        assert_eq!(reducer_factors(large, small, Default::default()), Err(ReducerLimit::SmallEndSlenderness));
        assert!(xml_thick_end_sensitivity(large, small).is_some());
        let equal = PipeDims { wall: small.wall, ..large };
        assert!(xml_thick_end_sensitivity(equal, small).is_none());
        assert!(xml_wall_sensitivity(equal, small).is_none());
        assert!(xml_thick_end_sensitivity(PipeDims { od: 0.30, ..large }, small).is_none());
    }

    #[test]
    fn concentric_and_eccentric_reducers() {
        let large = PipeDims {
            od: 0.3239,
            wall: 0.00953,
        };
        let small = PipeDims {
            od: 0.2191,
            wall: 0.00818,
        };
        let r = reducer_factors(large, small, ReducerGeometry::default()).unwrap();
        assert_close(r.i_in, 1.7777, 5e-4);
        assert_eq!(r.i_out, r.i_in);
        assert_eq!(r.i_t, 1.0);

        assert_eq!(
            reducer_factors(
                large,
                small,
                ReducerGeometry {
                    cone_deg: Some(70.0),
                    ..Default::default()
                },
            ),
            Err(ReducerLimit::ConeAngle)
        );

    }

    #[test]
    fn eccentric_reducer_uses_the_item_3_1_equations() {
        // B31J-2017 Table 1-1 has no item 3.2: item 3.1 covers concentric and eccentric
        // reducers, with an eccentric reducer's dimensions taken where alpha is largest.
        let large = PipeDims {
            od: 0.3239,
            wall: 0.00953,
        };
        let small = PipeDims {
            od: 0.2191,
            wall: 0.00818,
        };
        // A tight knuckle and the default short small-end cylinder give i_t > 1.
        let sharp = ReducerGeometry {
            knuckle: Some(0.02),
            ..Default::default()
        };
        let concentric = reducer_factors(large, small, sharp).unwrap();
        let alpha = 60.0 * (0.3239 / 0.2191 - 1.0);
        let term = (alpha * 0.00818 / 0.00953_f64).powf(0.8) * (0.2191_f64 / 0.00818).powf(0.25) * (0.2191 / 0.02);
        let length_factor = 2.0 - 0.1 * 0.2191 / (0.2191_f64 * 0.00818).sqrt();
        assert_close(concentric.i_t, (0.3 + 0.0015 * term) * length_factor, 1e-9);
        assert!(concentric.i_t > 1.1);
        for geometry in [ReducerGeometry::default(), sharp] {
            assert_eq!(
                reducer_factors_for_kind(ReducerKind::Eccentric, large, small, geometry),
                reducer_factors(large, small, geometry)
            );
        }
    }

    #[test]
    fn junction_detection_sifs_and_fitting_stiffness() {
        let nodes = BTreeMap::from([
            (1, [-2.0, 0.0, 0.0]),
            (2, [0.0, 0.0, 0.0]),
            (3, [2.0, 0.0, 0.0]),
            (4, [0.0, 2.0, 0.0]),
        ]);
        let leg = |id, ni, nj, d: PipeDims| PipeLeg {
            id,
            node_i: ni,
            node_j: nj,
            od: Some(d.od),
            wall: Some(d.wall),
            rolled: false,
            rigid: false,
            bend_radius: None,
        };
        let members = vec![leg(1, 1, 2, DN600), leg(2, 2, 3, DN600), leg(3, 2, 4, DN500)];
        let spec = [BranchSpec {
            node_id: 2,
            branch_type: BranchType::WeldingTee,
            geometry: BranchGeometry::default(),
        }];

        let junctions = pipe_junctions(&members, &nodes, &spec);
        assert_eq!(junctions.len(), 1);
        let sifs = junction_sifs(&members, &junctions, Some(&nodes));
        assert!(sifs.out_of_range.is_empty());
        assert!(sifs.undeclared.is_empty());
        assert_eq!(sifs.by_end[&1].j.unwrap().in_plane, Some([0.0, 1.0]));

        let branch_fittings = tee_branch_fittings(&members, &junctions, Some(&nodes));
        assert_eq!(branch_fittings.len(), 1);
        let bf = branch_fittings[0];
        assert_eq!(bf.element_id, 3);
        let factors = welding_tee_factors(DN600, DN500).unwrap().branch;
        assert_close(bf.k_in, 2.0007, 5e-4);
        assert_eq!((bf.k_out, bf.k_t), (factors.k_out, factors.k_t));
        let axes = bf.axes.unwrap();
        assert_eq!(axes.branch, [0.0, 1.0, 0.0]);
        assert_eq!(axes.normal.map(f64::abs), [0.0, 0.0, 1.0]);

        // Fitting stiffness E*I / (k*d)
        let pipe = FittingPipe {
            e_mpa: 202_300.0,
            i_m4: 8.09e-4,
            d_mean_m: 0.6096,
        };
        let k2 = fitting_stiffness(2.0, pipe);
        assert_close(k2, (202_300.0 * 1000.0 * 8.09e-4) / (2.0 * 0.6096), 1e-3);
        assert_close(fitting_stiffness(4.0, pipe), k2 / 2.0, 1e-6);
        assert_eq!(fitting_stiffness(0.9, pipe), 0.0);

        let fitting = |element_id, k_in, axes| NodeFitting {
            element_id,
            node_id: 7,
            k_in,
            k_out: 4.0,
            k_t: 1.0,
            axes,
            run_od_m: 0.0,
            branch_od_m: 0.0,
        };
        let aligned = BranchAxes {
            branch: [0.0, 1.0, 0.0],
            normal: [0.0, 0.0, -1.0],
        };
        let s = std::f64::consts::FRAC_1_SQRT_2;
        let skewed = BranchAxes {
            branch: [s, s, 0.0],
            normal: [0.0, 0.0, 1.0],
        };
        let trans = fittings_of(
            &[
                fitting(1, 2.0, Some(aligned)),
                fitting(1, 2.0, Some(skewed)),
                fitting(1, 0.5, Some(aligned)),
                fitting(9, 2.0, Some(aligned)),
            ],
            |id| if id == 1 { Some(pipe) } else { None },
        );
        assert_eq!(trans.fittings.len(), 2);
        // Out of plane about X (the run), rigid torsion about Y (k_tb = 1), in plane about Z.
        assert_eq!(
            trans.fittings[0].stiffness_knm_per_rad,
            [fitting_stiffness(4.0, pipe), 2.0e4 * k2, k2]
        );
        assert!(trans.fittings[0].directional);
        assert_eq!(trans.fittings[1].stiffness_knm_per_rad, [k2; 3]);
        assert!(!trans.fittings[1].directional);
        assert_eq!(trans.skipped.len(), 2);
        assert_eq!(trans.skipped[0].reason, FittingSkipReason::FactorBelowOne);
        assert_eq!(trans.skipped[1].reason, FittingSkipReason::NoPipe);
    }

    #[test]
    fn note7_flags_a_run_change_within_two_diameters_and_a_lateral() {
        let leg = |id, ni, nj, d: PipeDims, rigid| PipeLeg {
            id,
            node_i: ni,
            node_j: nj,
            od: Some(d.od),
            wall: Some(d.wall),
            rolled: false,
            rigid,
            bend_radius: None,
        };
        // DN600 run with a DN500 branch; 2D of the run is 1.219 m.
        let run_reduced_at = |x: f64, rigid| {
            let nodes = BTreeMap::from([
                (1, [-3.0, 0.0, 0.0]),
                (2, [0.0, 0.0, 0.0]),
                (3, [x, 0.0, 0.0]),
                (4, [x + 1.0, 0.0, 0.0]),
                (5, [0.0, 2.0, 0.0]),
            ]);
            let members = vec![
                leg(1, 1, 2, DN600, false),
                leg(2, 2, 3, DN600, rigid),
                leg(3, 3, 4, DN500, false),
                leg(4, 2, 5, DN500, false),
            ];
            let junctions = pipe_junctions(&members, &nodes, &[]);
            note7_issues(&members, &nodes, &junctions)
        };
        assert_eq!(run_reduced_at(0.8, false), vec![(2, Note7Issue::RunNotMaintained)]);
        assert!(run_reduced_at(1.3, false).is_empty());
        // A flange or valve on the run ends the walk: the run pipe is not reduced beyond it.
        assert!(run_reduced_at(0.8, true).is_empty());

        // 45 deg lateral: run collinear, branch not within 5 deg of normal (Note (7)(a)).
        let s = std::f64::consts::FRAC_1_SQRT_2;
        let nodes = BTreeMap::from([
            (1, [-2.0, 0.0, 0.0]),
            (2, [0.0, 0.0, 0.0]),
            (3, [2.0, 0.0, 0.0]),
            (4, [2.0 * s, 2.0 * s, 0.0]),
        ]);
        let members = vec![
            leg(1, 1, 2, DN600, false),
            leg(2, 2, 3, DN600, false),
            leg(3, 2, 4, DN500, false),
        ];
        let junctions = pipe_junctions(&members, &nodes, &[]);
        assert!(junctions.iter().all(|j| !matches!(j, Junction::Tee { .. })));
        assert_eq!(
            note7_issues(&members, &nodes, &junctions),
            vec![(2, Note7Issue::NotABranchConnection)]
        );
    }
}
