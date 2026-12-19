//! Verbatim copies of the Piping f64 code that computes the certified ratio bound of one
//! member end. The production items are `pub(crate)` or inline in a larger function, so
//! they cannot be called from outside the crate. `../drift-check.py` extracts each block
//! marked `VERBATIM` from `crates/piping-stress/src` and fails if the text differs
//! (whitespace and `pub(crate)` → `pub` normalized). The only public production function,
//! `piping_stress::b31j::allowable_displacement_range_mpa`, is also called directly and
//! compared bitwise (`check_real_link`).

use dedaliano_engine::certify::forces::ForceBound3D;

// VERBATIM check.rs const FORMULA_ROUNDING
const FORMULA_ROUNDING: f64 = 1e-12;
// END VERBATIM

// VERBATIM check.rs const FORMULA_ABS_MPA
const FORMULA_ABS_MPA: f64 = 1e-200;
// END VERBATIM

// VERBATIM check.rs fn formula_ub
fn formula_ub(x: f64) -> f64 {
    let u = x * (1.0 + FORMULA_ROUNDING) + FORMULA_ABS_MPA;
    if u.is_nan() { f64::INFINITY } else { u }
}
// END VERBATIM

// VERBATIM check.rs fn allowable_lb
fn allowable_lb(raw: f64) -> f64 {
    if raw.is_finite() && raw >= f64::MIN_POSITIVE {
        (raw * (1.0 - FORMULA_ROUNDING)).next_down()
    } else {
        0.0
    }
}
// END VERBATIM

// VERBATIM check.rs fn ratio_up
pub fn ratio_up(x: f64, y: f64) -> f64 {
    let q = x / y;
    if q.is_nan() { f64::INFINITY } else { q.next_up() }
}
// END VERBATIM

// VERBATIM check.rs fn nan_max
fn nan_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { f64::NAN } else { a.max(b) }
}
// END VERBATIM


pub mod b31j {
    // VERBATIM b31j.rs const SA_BASIC_STRESS_CAP_MPA
    pub const SA_BASIC_STRESS_CAP_MPA: f64 = 138.0;
    // END VERBATIM

    // VERBATIM b31j.rs fn allowable_displacement_range_mpa
    pub fn allowable_displacement_range_mpa(f: f64, sc_mpa: f64, sh_mpa: f64, sl_mpa: f64) -> f64 {
        if sc_mpa.is_nan() || sh_mpa.is_nan() || sl_mpa.is_nan() {
            return f64::NAN;
        }
        let sc = sc_mpa.min(SA_BASIC_STRESS_CAP_MPA);
        let sh = sh_mpa.min(SA_BASIC_STRESS_CAP_MPA);
        f * (1.25 * sc + 0.25 * sh + (sh - sl_mpa).max(0.0))
    }
    // END VERBATIM
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum AllowableRangeEquation {
    Eq1a,
    Eq1b,
}

pub struct StressOptions {
    pub allowable_range_equation: AllowableRangeEquation,
}

impl StressOptions {
    // VERBATIM lib.rs fn allowable_range
    pub fn allowable_range(&self, f: f64, sc_mpa: f64, sh_mpa: f64, sl_mpa: f64) -> f64 {
        match self.allowable_range_equation {
            // Eq. (1a) is eq. (1b) with no `Sh − SL` term, i.e. SL at Sh.
            AllowableRangeEquation::Eq1a => {
                b31j::allowable_displacement_range_mpa(f, sc_mpa, sh_mpa, f64::INFINITY)
            }
            AllowableRangeEquation::Eq1b => {
                b31j::allowable_displacement_range_mpa(f, sc_mpa, sh_mpa, sl_mpa)
            }
        }
    }
    // END VERBATIM
}

#[derive(Clone, Copy, Debug)]
pub struct EdgeSection {
    pub a_nom: f64,
    pub z_nom: f64,
    pub a_corr: f64,
    pub z_corr: f64,
    pub thrust_kn: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct ExpansionSifs {
    pub i_in: f64,
    pub i_out: f64,
    pub i_t: f64,
    pub i_a: f64,
    pub in_plane: Option<[f64; 2]>,
    pub is_bend: bool,
}

impl EdgeSection {
    // VERBATIM check.rs fn sustained
    pub fn sustained(&self, n: f64, mt: f64, my: f64, mz: f64, i_sus: f64, i_t_sus: f64) -> f64 {
        self.longitudinal((n + self.thrust_kn).abs(), mt, my, mz, i_sus, i_t_sus)
    }
    // END VERBATIM

    // VERBATIM check.rs fn longitudinal
    fn longitudinal(&self, fa_kn: f64, mt: f64, my: f64, mz: f64, i_sus: f64, i_t_sus: f64) -> f64 {
        let s_a = fa_kn / self.a_corr / 1000.0;
        let s_b = (i_sus * my.hypot(mz)) / self.z_corr / 1000.0;
        let s_t = (i_t_sus * mt.abs()) / (2.0 * self.z_corr) / 1000.0;
        (s_a + s_b).hypot(2.0 * s_t)
    }
    // END VERBATIM

    // VERBATIM check.rs fn expansion
    pub fn expansion(&self, [n, mt, my, mz]: [f64; 4], sif: &ExpansionSifs, error: [f64; 4]) -> f64 {
        let (mi, mo) = match sif.in_plane {
            Some([ny, nz]) => {
                let len = ny.hypot(nz);
                if len.is_normal() {
                    let (ny, nz) = (ny / len, nz / len);
                    (ny * my + nz * mz, -nz * my + ny * mz)
                } else {
                    // A degenerate direction (the compiler projects a bend normal that is
                    // perpendicular to the member, so this is not expected) would give NaN,
                    // which `f64::max` drops downstream. Use the bound valid for every unit
                    // direction instead: hypot(i_in·Mi, i_out·Mo) ≤ max(i_in, i_out)·hypot(My, Mz).
                    let m = my.hypot(mz);
                    if sif.i_in >= sif.i_out { (m, 0.0) } else { (0.0, m) }
                }
            }
            // Straight members and concentric reducers have equal bending SIFs.
            None => (my, mz),
        };
        let s_a = sif.i_a * (n.abs() + error[0]) / self.a_nom;
        // The rotation preserves the moment error norm; the largest bending SIF bounds
        // its amplification. Add it to the intensified norm by the triangle inequality.
        let bending_error = sif.i_in.max(sif.i_out) * error[2].hypot(error[3]);
        let s_b = ((sif.i_in * mi).hypot(sif.i_out * mo) + bending_error) / self.z_nom;
        let two_s_t = sif.i_t * (mt.abs() + error[1]) / self.z_nom;
        (s_a + s_b).hypot(two_s_t) / 1000.0
    }
    // END VERBATIM
}

pub struct EdgeMeta {
    pub displacement_scale: f64,
}

/// Everything the inline block of `evaluate_compiled_results` reads at one member end.
#[derive(Clone, Debug)]
pub struct EndInput {
    pub sec: EdgeSection,
    pub sif: ExpansionSifs,
    pub i_sus: f64,
    pub i_t_sus: f64,
    pub displacement_scale: f64,
    /// held sustained, operating, installed sustained end forces `[n, mt, my, mz]`
    pub sus: [f64; 4],
    pub ope: [f64; 4],
    pub inst: Option<[f64; 4]>,
    pub b_sus: ForceBound3D,
    pub b_ope: ForceBound3D,
    pub b_inst: Option<ForceBound3D>,
    /// `(S_L floor, its upper bound)` from other conditions, when there is one
    pub floor_ub: Option<f64>,
    pub eq: AllowableRangeEquation,
    pub f_cycle: f64,
    pub sc_cycle: f64,
    pub sh_cycle: f64,
    pub sh: f64,
}

/// The end's contribution to `ratio_upper_bound`, computed by the VERBATIM block of
/// check.rs (starting from `0.0`, as `ratio_upper_bound` does).
#[allow(clippy::too_many_lines)]
pub fn end_ratio_contribution(x: &EndInput) -> f64 {
    let sec = &x.sec;
    let sif = x.sif;
    let (i_sus, i_t_sus) = (x.i_sus, x.i_t_sus);
    let [n_s, mt_s, my_s, mz_s] = x.sus;
    let [n_o, mt_o, my_o, mz_o] = x.ope;
    let inst = x.inst;
    let d = [n_o - n_s, mt_o - mt_s, my_o - my_s, mz_o - mz_s];
    let d_inst = inst.map(|[n, mt, my, mz]| [n_o - n, mt_o - mt, my_o - my, mz_o - mz]);
    let edge_meta = EdgeMeta { displacement_scale: x.displacement_scale };
    let floor_pair = x.floor_ub.map(|u| (0.0_f64, Some(u)));
    let floor_end: Option<&(f64, Option<f64>)> = floor_pair.as_ref();
    let opts = StressOptions { allowable_range_equation: x.eq };
    let (f_cycle, sc_cycle, sh_cycle, sh) = (x.f_cycle, x.sc_cycle, x.sh_cycle, x.sh);
    let mut ratio_upper_bound = Some(0.0_f64);
    let element_bounds = Some((&x.b_sus, &x.b_ope, x.b_inst.as_ref()));

    // VERBATIM check.rs block ratio_upper_bound
                // Bound the stresses using the member force errors. SA shrinks as SL grows.
                if let (Some(ub), Some((bs, bo, bi))) = (ratio_upper_bound.as_mut(), element_bounds) {
                    let w = |v: f64, b: f64| v.abs() + b;
                    let sl_inst_ub = match (inst, bi) {
                        (Some([n, mt, my, mz]), Some(bi)) => {
                            sec.sustained(w(n, bi.n), w(mt, bi.t), w(my, bi.my), w(mz, bi.mz), i_sus, i_t_sus)
                        }
                        _ => 0.0,
                    };
                    let sl_ub = formula_ub(nan_max(
                        sec.sustained(w(n_s, bs.n), w(mt_s, bs.t), w(my_s, bs.my), w(mz_s, bs.mz), i_sus, i_t_sus),
                        sl_inst_ub,
                    ));
                    let error = [bs.n + bo.n, bs.t + bo.t, bs.my + bo.my, bs.mz + bo.mz];
                    let se_inst_ub = match (d_inst, bi) {
                        (Some(di), Some(bi)) => {
                            let error = [bi.n + bo.n, bi.t + bo.t, bi.my + bo.my, bi.mz + bo.mz];
                            sec.expansion(di, &sif, error)
                        }
                        _ => 0.0,
                    };
                    let se_ub =
                        formula_ub(nan_max(sec.expansion(d, &sif, error), se_inst_ub) * edge_meta.displacement_scale);
                    let sl_sa_ub = floor_end.and_then(|(_, u)| *u).map_or(sl_ub, |u| nan_max(sl_ub, u));
                    let sa_lb = allowable_lb(opts.allowable_range(f_cycle, sc_cycle, sh_cycle, sl_sa_ub));
                    let sl_r_ub = if sh > 0.0 { ratio_up(sl_ub, sh) } else { f64::INFINITY };
                    let se_r_ub = if sa_lb > 0.0 { ratio_up(se_ub, sa_lb) } else { f64::INFINITY };
                    *ub = ub.max(sl_r_ub).max(se_r_ub);
                    #[cfg(feature = "formal-bundle")]
                    if crate::formal_bundle::is_recording() {
                        let (condition_id, case) = crate::formal_bundle::context();
                        let q = |b: &ForceBound3D| [b.n, b.t, b.my, b.mz];
                        crate::formal_bundle::record(crate::formal_bundle::EndRecord {
                            condition_id,
                            case,
                            edge: format!("{:?}", edge_meta.edge_id),
                            element: em.solver_element_id,
                            start,
                            a_corr: sec.a_corr,
                            z_corr: sec.z_corr,
                            thrust_kn: sec.thrust_kn,
                            a_nom: sec.a_nom,
                            z_nom: sec.z_nom,
                            i_a: sif.i_a,
                            i_in: sif.i_in,
                            i_out: sif.i_out,
                            i_t: sif.i_t,
                            in_plane: sif.in_plane,
                            i_sus,
                            i_t_sus,
                            displacement_scale: edge_meta.displacement_scale,
                            sus: [n_s, mt_s, my_s, mz_s],
                            ope: [n_o, mt_o, my_o, mz_o],
                            inst,
                            b_sus: q(bs),
                            b_ope: q(bo),
                            b_inst: bi.map(q),
                            floor_ub: floor_end.and_then(|(_, u)| *u),
                            eq1b: opts.allowable_range_equation == crate::AllowableRangeEquation::Eq1b,
                            f: f_cycle,
                            sc: sc_cycle,
                            sh_a: sh_cycle,
                            sh,
                            sl_ub,
                            se_ub,
                            sa_lb,
                            ratio_ub: sl_r_ub.max(se_r_ub),
                        });
                    }
                }
    // END VERBATIM
    ratio_upper_bound.unwrap()
}

/// The intermediate values of the same block (`sl_ub`, `se_ub`, `sa_lb`), recomputed with
/// the same expressions. `trace` asserts that they reproduce `end_ratio_contribution`
/// bit for bit, so a bundle never carries numbers production would not have produced.
pub struct Trace {
    pub sl_ub: f64,
    pub se_ub: f64,
    pub sa_lb: f64,
    pub ratio: f64,
}

pub fn trace(x: &EndInput) -> Trace {
    let sec = &x.sec;
    let w = |v: f64, b: f64| v.abs() + b;
    let (bs, bo) = (&x.b_sus, &x.b_ope);
    let [n_s, mt_s, my_s, mz_s] = x.sus;
    let [n_o, mt_o, my_o, mz_o] = x.ope;
    let d = [n_o - n_s, mt_o - mt_s, my_o - my_s, mz_o - mz_s];
    let sl_inst_ub = match (x.inst, x.b_inst.as_ref()) {
        (Some([n, mt, my, mz]), Some(bi)) => {
            sec.sustained(w(n, bi.n), w(mt, bi.t), w(my, bi.my), w(mz, bi.mz), x.i_sus, x.i_t_sus)
        }
        _ => 0.0,
    };
    let sl_ub = formula_ub(nan_max(
        sec.sustained(w(n_s, bs.n), w(mt_s, bs.t), w(my_s, bs.my), w(mz_s, bs.mz), x.i_sus, x.i_t_sus),
        sl_inst_ub,
    ));
    let error = [bs.n + bo.n, bs.t + bo.t, bs.my + bo.my, bs.mz + bo.mz];
    let se_inst_ub = match (x.inst, x.b_inst.as_ref()) {
        (Some([n, mt, my, mz]), Some(bi)) => {
            let di = [n_o - n, mt_o - mt, my_o - my, mz_o - mz];
            sec.expansion(di, &x.sif, [bi.n + bo.n, bi.t + bo.t, bi.my + bo.my, bi.mz + bo.mz])
        }
        _ => 0.0,
    };
    let se_ub = formula_ub(nan_max(sec.expansion(d, &x.sif, error), se_inst_ub) * x.displacement_scale);
    let sl_sa_ub = x.floor_ub.map_or(sl_ub, |u| nan_max(sl_ub, u));
    let opts = StressOptions { allowable_range_equation: x.eq };
    let sa_lb = allowable_lb(opts.allowable_range(x.f_cycle, x.sc_cycle, x.sh_cycle, sl_sa_ub));
    let sl_r_ub = if x.sh > 0.0 { ratio_up(sl_ub, x.sh) } else { f64::INFINITY };
    let se_r_ub = if sa_lb > 0.0 { ratio_up(se_ub, sa_lb) } else { f64::INFINITY };
    let ratio = 0.0_f64.max(sl_r_ub).max(se_r_ub);
    let verbatim = end_ratio_contribution(x);
    assert!(
        ratio.to_bits() == verbatim.to_bits() || (ratio.is_nan() && verbatim.is_nan()),
        "trace {ratio:e} != verbatim block {verbatim:e}"
    );
    Trace { sl_ub, se_ub, sa_lb, ratio: verbatim }
}

/// Calls the real `piping_stress::b31j::allowable_displacement_range_mpa` and the copy on
/// the same inputs; returns the number of bitwise mismatches.
pub fn check_real_link(samples: &[[f64; 4]]) -> usize {
    samples
        .iter()
        .filter(|[f, sc, sh, sl]| {
            let real = piping_stress::b31j::allowable_displacement_range_mpa(*f, *sc, *sh, *sl);
            let copy = b31j::allowable_displacement_range_mpa(*f, *sc, *sh, *sl);
            real.to_bits() != copy.to_bits()
        })
        .count()
}
