//! Outward-rounded evaluation of the real-number formulas of `PipingCert.lean` at the f64
//! inputs of one member end: witnesses for the Lean checker, a rigorous upper bound on the
//! certified quantity, and a rigorous *lower* bound on the exact ratio at the computed
//! forces (used to certify counterexamples).

use crate::interval::I;
use crate::production::{AllowableRangeEquation, EndInput};
use dedaliano_engine::certify::forces::ForceBound3D;

fn p(x: f64) -> I {
    I::pt(x)
}

/// The direction the bundle carries: `(1, 0)` for straight members, otherwise the
/// compiler's raw `in_plane`, before the f64 normalization `expansion` applies. The exact
/// model (PipingCertBundle.lean, `toEnd`) normalizes it in ℝ; it need not be unit in f64.
pub fn direction(x: &EndInput) -> (f64, f64) {
    match x.sif.in_plane {
        Some([ny, nz]) => (ny, nz),
        None => (1.0, 0.0),
    }
}

/// `hypot(py, pz)` as an interval (the exact length the model divides by).
fn dir_len(ny: f64, nz: f64) -> I {
    p(ny).sq().add(p(nz).sq()).sqrt()
}

/// The installed state the bundle uses (`None` → the held state, see PipingCert.lean §6).
pub fn inst_or_held(x: &EndInput) -> ([f64; 4], ForceBound3D) {
    match (x.inst, x.b_inst.as_ref()) {
        (Some(i), Some(b)) => (i, b.clone()),
        _ => (x.sus, x.b_sus.clone()),
    }
}

pub struct SustW {
    pub w1: f64,
    pub w2: f64,
}

pub fn sust_wit(x: &EndInput, f: [f64; 4], b: &ForceBound3D) -> SustW {
    let s = &x.sec;
    let a = p(f[2].abs()).add(p(b.my));
    let bb = p(f[3].abs()).add(p(b.mz));
    let w1 = a.hypot(bb).hi;
    let fa = p(f[0].abs()).add(p(b.n)).add(p(s.thrust_kn));
    let xx = fa.div(p(s.a_corr)).div(p(1000.0)).add(p(x.i_sus).mul(p(w1)).div(p(s.z_corr)).div(p(1000.0)));
    let yy = p(2.0).mul(p(x.i_t_sus).mul(p(f[1].abs()).add(p(b.t))).div(p(2.0).mul(p(s.z_corr))).div(p(1000.0)));
    SustW { w1, w2: xx.hypot(yy).hi }
}

pub struct ExpW {
    pub w1: f64,
    pub w2: f64,
    pub w3: f64,
}

/// `d = o − s` and `e = b_s + b_o` are exact real sums of f64s: carried as intervals.
pub fn exp_wit(x: &EndInput, o: [f64; 4], s4: [f64; 4], bs: &ForceBound3D, bo: &ForceBound3D) -> ExpW {
    let (ny, nz) = direction(x);
    let sec = &x.sec;
    let sif = &x.sif;
    let d: Vec<I> = (0..4).map(|k| p(o[k]).sub(p(s4[k]))).collect();
    let e = [p(bs.n).add(p(bo.n)), p(bs.t).add(p(bo.t)), p(bs.my).add(p(bo.my)), p(bs.mz).add(p(bo.mz))];
    let mi = p(ny).mul(d[2]).add(p(nz).mul(d[3]));
    let mo = p(-nz).mul(d[2]).add(p(ny).mul(d[3]));
    let w1 = p(sif.i_in).mul(mi).hypot(p(sif.i_out).mul(mo)).div(dir_len(ny, nz)).hi;
    let w2 = e[2].hypot(e[3]).hi;
    let xx = p(sif.i_a)
        .mul(d[0].abs().add(e[0]))
        .div(p(sec.a_nom))
        .add(p(w1).add(p(sif.i_in.max(sif.i_out)).mul(p(w2))).div(p(sec.z_nom)));
    let yy = p(sif.i_t).mul(d[1].abs().add(e[1])).div(p(sec.z_nom));
    ExpW { w1, w2, w3: xx.hypot(yy).hi }
}

/// `allowableG` of PipingCertBundle.lean in intervals.
pub fn allowable(eq: AllowableRangeEquation, f: f64, sc: f64, sh: f64, sl: I) -> I {
    let scc = p(sc.min(138.0));
    let shc = p(sh.min(138.0));
    let base = p(1.25).mul(scc).add(p(0.25).mul(shc));
    let credit = match eq {
        AllowableRangeEquation::Eq1b => {
            let c = shc.sub(sl);
            I { lo: c.lo.max(0.0), hi: c.hi.max(0.0) }
        }
        AllowableRangeEquation::Eq1a => p(0.0),
    };
    p(f).mul(base.add(credit))
}

/// Witnesses and the rigorous (outward-rounded) values of every bundle output.
pub struct Rig {
    pub sh: SustW,
    pub si: SustW,
    pub eh: ExpW,
    pub ei: ExpW,
    pub sl_ub: f64,
    pub se_ub: f64,
    pub sa_lb: f64,
    pub ratio_ub: f64,
}

pub fn rigorous(x: &EndInput) -> Rig {
    let (inst, b_inst) = inst_or_held(x);
    let sh = sust_wit(x, x.sus, &x.b_sus);
    let si = sust_wit(x, inst, &b_inst);
    let eh = exp_wit(x, x.ope, x.sus, &x.b_sus, &x.b_ope);
    let ei = exp_wit(x, x.ope, inst, &b_inst, &x.b_ope);
    let sl_ub = sh.w2.max(si.w2);
    let se = |w3: f64| p(w3).div(p(1000.0)).mul(p(x.displacement_scale)).hi;
    let se_ub = se(eh.w3).max(se(ei.w3));
    let sl_sa = sl_ub.max(x.floor_ub.unwrap_or(0.0));
    let sa_lb = allowable(x.eq, x.f_cycle, x.sc_cycle, x.sh_cycle, p(sl_sa)).lo;
    let ratio_ub = p(sl_ub).div(p(x.sh)).hi.max(if sa_lb > 0.0 { p(se_ub).div(p(sa_lb)).hi } else { f64::INFINITY });
    Rig { sh, si, eh, ei, sl_ub, se_ub, sa_lb, ratio_ub }
}

/// Interval of the exact sustained stress at the computed forces (bounds 0).
fn sust_exact(x: &EndInput, f: [f64; 4]) -> I {
    let s = &x.sec;
    let fa = p(f[0]).add(p(s.thrust_kn)).abs();
    let m = p(f[2]).hypot(p(f[3]));
    let xx = fa.div(p(s.a_corr)).div(p(1000.0)).add(p(x.i_sus).mul(m).div(p(s.z_corr)).div(p(1000.0)));
    let yy = p(2.0).mul(p(x.i_t_sus).mul(p(f[1].abs())).div(p(2.0).mul(p(s.z_corr))).div(p(1000.0)));
    xx.hypot(yy)
}

fn exp_exact(x: &EndInput, o: [f64; 4], s4: [f64; 4]) -> I {
    let (ny, nz) = direction(x);
    let sif = &x.sif;
    let d: Vec<I> = (0..4).map(|k| p(o[k]).sub(p(s4[k]))).collect();
    let mi = p(ny).mul(d[2]).add(p(nz).mul(d[3]));
    let mo = p(-nz).mul(d[2]).add(p(ny).mul(d[3]));
    let xx = p(sif.i_a)
        .mul(d[0].abs())
        .div(p(x.sec.a_nom))
        .add(p(sif.i_in).mul(mi).hypot(p(sif.i_out).mul(mo)).div(dir_len(ny, nz)).div(p(x.sec.z_nom)));
    let yy = p(sif.i_t).mul(d[1].abs()).div(p(x.sec.z_nom));
    xx.hypot(yy).div(p(1000.0))
}

/// Rigorous interval of the exact ratio at the computed forces, which are an admissible
/// exact state (distance 0 ≤ any bound), with the exact floor `floor_ub`. If its lower
/// end exceeds the reported bound, the reported bound is certainly wrong.
pub fn exact_ratio_at_computed(x: &EndInput) -> I {
    let (inst, _) = inst_or_held(x);
    let sl = sust_exact(x, x.sus).max(sust_exact(x, inst));
    let se = exp_exact(x, x.ope, x.sus).max(exp_exact(x, x.ope, inst)).mul(p(x.displacement_scale));
    let sl_sa = sl.max(p(x.floor_ub.unwrap_or(0.0)));
    let sa = allowable(x.eq, x.f_cycle, x.sc_cycle, x.sh_cycle, sl_sa);
    let r_sl = sl.div(p(x.sh));
    let r_se = if sa.lo > 0.0 { se.div(sa) } else { I { lo: 0.0, hi: f64::INFINITY } };
    r_sl.max(r_se)
}
