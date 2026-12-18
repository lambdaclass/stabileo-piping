//! f64-bridge: links Piping's f64 ratio bound to the Lean checker, and searches for
//! counterexamples to `FORMULA_ROUNDING` and `RECOVERY_ROUNDING`.
//!
//!   f64-bridge cases <OUT_DIR>        write Lean bundles (positive, negative, edge cases)
//!   f64-bridge search <N> <SEED>      random search: FORMULA_ROUNDING vs rigorous bounds
//!   f64-bridge recovery <N> <SEED>    RECOVERY_ROUNDING vs the real engine recovery
//!   f64-bridge model <JSON> <OUT_DIR> Lean model from records Piping emitted itself

mod full;
mod interval;
mod lean_export;
mod legacy;
mod linked;
mod model;
mod production;
mod recovery;
mod recovery_model;
mod rigorous;

use dedaliano_engine::certify::forces::ForceBound3D;
use lean_export::{bundle_lean, Expect, Outputs, Tamper};
use production::{trace, AllowableRangeEquation, EdgeSection, EndInput, ExpansionSifs};
use std::f64::consts::PI;
use std::fs;
use std::path::Path;

fn fb(n: f64, t: f64, my: f64, mz: f64) -> ForceBound3D {
    ForceBound3D { element_id: 1, n, vy: 0.0, vz: 0.0, t, my, mz, bimoment: 0.0 }
}

/// 6" STD (168.3 × 7.11 mm), 1.5 mm corrosion, 2 MPa: `edge_section` in f64.
fn section_6in(pressure_pa: f64) -> EdgeSection {
    let (od, t_nom, ca) = (0.1683_f64, 0.00711_f64, 0.0015_f64);
    let id = od - 2.0 * t_nom;
    let t_corr = t_nom - ca;
    let id_corr = od - 2.0 * t_corr;
    let a_bore_corr = 0.25 * PI * id_corr * id_corr;
    EdgeSection {
        a_nom: 0.25 * PI * (od * od - id * id),
        z_nom: (PI / 32.0) * (od.powi(4) - id.powi(4)) / od,
        a_corr: 0.25 * PI * (od * od - id_corr * id_corr),
        z_corr: (PI / 32.0) * (od.powi(4) - id_corr.powi(4)) / od,
        thrust_kn: (pressure_pa.max(0.0) * 1e-3) * a_bore_corr,
    }
}

fn straight() -> ExpansionSifs {
    ExpansionSifs { i_in: 1.0, i_out: 1.0, i_t: 1.0, i_a: 1.0, in_plane: None, is_bend: false }
}

fn sustained_index(i: f64) -> f64 {
    (0.75 * i).max(1.0)
}

fn base_case() -> EndInput {
    let sif = straight();
    EndInput {
        sec: section_6in(2.0e6),
        sif,
        i_sus: sustained_index(sif.i_in.max(sif.i_out)),
        i_t_sus: (0.75 * sif.i_t).max(1.0),
        displacement_scale: 1.0,
        sus: [-2.1, 0.31, 1.83, -0.92],
        ope: [15.4, 2.2, -6.1, 4.05],
        inst: None,
        b_sus: fb(3.1e-9, 2.2e-9, 4.7e-9, 4.1e-9),
        b_ope: fb(8.3e-9, 5.0e-9, 9.9e-9, 7.4e-9),
        b_inst: None,
        floor_ub: None,
        eq: AllowableRangeEquation::Eq1b,
        f_cycle: 1.0,
        sc_cycle: 137.9,
        sh_cycle: 120.6,
        sh: 120.6,
    }
}

fn bend_case() -> EndInput {
    let sif = ExpansionSifs { i_in: 2.31, i_out: 1.93, i_t: 1.0, i_a: 1.0, in_plane: Some([0.0, 1.0]), is_bend: true };
    EndInput {
        sif,
        i_sus: sustained_index(sif.i_in.max(sif.i_out)),
        displacement_scale: 0.92,
        inst: Some([-1.7, 0.2, 2.4, -1.1]),
        b_inst: Some(fb(2.0e-9, 1.0e-9, 3.0e-9, 2.0e-9)),
        floor_ub: Some(31.7),
        ..base_case()
    }
}

/// Which numbers a bundle claims.
#[derive(Clone, Copy, PartialEq)]
enum Which {
    /// the current production code (drift-checked copy)
    Production,
    /// the frozen pre-2.1 code (`legacy.rs`)
    Legacy,
    /// outward-rounded interval values
    Rigorous,
}

/// Trace of the same end through the frozen pre-2.1 code, in the production `Trace` type.
fn legacy_trace(x: &EndInput) -> production::Trace {
    let t = legacy::trace(&legacy::from_production(x));
    production::Trace { sl_ub: t.sl_ub, se_ub: t.se_ub, sa_lb: t.sa_lb, ratio: t.ratio }
}

struct Case {
    name: &'static str,
    x: EndInput,
    which: Which,
    tamper: Tamper,
    expect: Expect,
    note: String,
}

fn write_cases(out: &Path) {
    fs::create_dir_all(out).unwrap();
    // Real link: the copy of `allowable_displacement_range_mpa` against the real one.
    let mut samples = Vec::new();
    let mut r = Rng(7);
    for _ in 0..100_000 {
        samples.push([r.range(0.0, 1.2), r.range(0.0, 300.0), r.range(0.0, 300.0), r.range(-50.0, 400.0)]);
    }
    samples.push([1.0, 137.9, 120.6, f64::INFINITY]);
    let mism = production::check_real_link(&samples);
    println!("real-link allowable_displacement_range_mpa: {} samples, {} bitwise mismatches", samples.len(), mism);
    assert_eq!(mism, 0);

    let mut cases: Vec<Case> = Vec::new();
    let pos = |name, x: EndInput, note: &str| Case {
        name,
        x,
        which: Which::Production,
        tamper: Tamper::none(),
        expect: Expect::Accept,
        note: note.to_string(),
    };
    cases.push(pos("straight_typical", base_case(), "6in STD straight pipe, eq. (1b), held state only"));
    cases.push(pos("bend_axis_aligned", bend_case(), "bend, in_plane (0,1), installed state, S_L floor, E ratio 0.92"));
    cases.push(pos(
        "eq1a_with_floor",
        EndInput { eq: AllowableRangeEquation::Eq1a, ..bend_case() },
        "eq. (1a): S_A does not depend on S_L",
    ));
    cases.push(pos(
        "zero_forces_pressure_only",
        EndInput { sus: [0.0; 4], ope: [0.0; 4], b_sus: fb(0.0, 0.0, 0.0, 0.0), b_ope: fb(0.0, 0.0, 0.0, 0.0), ..base_case() },
        "edge: zero forces and zero bounds; S_L from pressure thrust only",
    ));
    cases.push(pos(
        "sl_near_sh_credit",
        EndInput { sus: [-2.1, 0.31, 1310.0, -0.92], sh: 120.6, ..base_case() },
        "edge: S_L close to S_h, the eq. (1b) credit S_h − S_L nearly cancels",
    ));
    cases.push(Case {
        name: "bend_skewed_direction",
        x: EndInput { sif: ExpansionSifs { in_plane: Some([0.6, 0.8]), ..bend_case().sif }, ..bend_case() },
        which: Which::Production,
        tamper: Tamper::none(),
        expect: Expect::Accept,
        note: "skewed bend: raw direction (0.6, 0.8) is not exactly unit in f64; the model normalizes it in ℝ".into(),
    });
    let neg = |name, t: Tamper, note: &str| Case {
        name,
        x: bend_case(),
        which: Which::Production,
        tamper: t,
        expect: Expect::Reject,
        note: note.to_string(),
    };
    cases.push(neg("tampered_ratio", Tamper { ratio_scale: Some(1.0 - 1e-6), ..Tamper::none() }, "negative: ratio bound lowered by 1e-6 relative"));
    cases.push(neg("tampered_witness", Tamper { we_h3_scale: Some(0.999), ..Tamper::none() }, "negative: expansion witness 0.1% too small"));
    cases.push(neg("tampered_sa", Tamper { sa_lb_scale: Some(1.0 + 1e-6), ..Tamper::none() }, "negative: S_A lower bound raised by 1e-6 relative"));
    cases.push(neg("tampered_negative_bound", Tamper { b_sus_n: Some(-1e-9), ..Tamper::none() }, "negative: a force bound below zero"));
    cases.push(neg(
        "tampered_direction",
        Tamper { direction: Some((0.0, 0.0)), ..Tamper::none() },
        "negative: degenerate in-plane direction (0, 0), the NaN case of Formal 2.0",
    ));

    // Subnormal axial-only end: find a case where production under-reports, certified.
    let sub = find_subnormal_counterexample(false).expect("no subnormal counterexample found");
    let sub_pos = find_subnormal_counterexample(true).expect("no positive subnormal counterexample found");
    cases.push(Case {
        name: "legacy_subnormal_axial",
        x: sub.clone(),
        which: Which::Legacy,
        tamper: Tamper::none(),
        expect: Expect::Refute,
        note: "regression, pre-2.1 code: subnormal force underflows; it reported 0, the exact ratio is positive".into(),
    });
    cases.push(Case {
        name: "legacy_subnormal_axial_nonzero",
        x: sub_pos.clone(),
        which: Which::Legacy,
        tamper: Tamper::none(),
        expect: Expect::Refute,
        note: "regression, pre-2.1 code: it reported a positive value below the exact ratio".into(),
    });
    cases.push(Case {
        name: "subnormal_axial_production",
        x: sub.clone(),
        which: Which::Production,
        tamper: Tamper::none(),
        expect: Expect::Accept,
        note: "edge, current code: the absolute term FORMULA_ABS_MPA keeps the bound above the exact ratio".into(),
    });
    cases.push(Case {
        name: "subnormal_axial_production_nonzero",
        x: sub_pos,
        which: Which::Production,
        tamper: Tamper::none(),
        expect: Expect::Accept,
        note: "edge, current code: same end as legacy_subnormal_axial_nonzero".into(),
    });
    cases.push(Case {
        name: "subnormal_axial_rigorous",
        x: sub,
        which: Which::Rigorous,
        tamper: Tamper::none(),
        expect: Expect::Accept,
        note: "same end, outward-rounded values: accepted".into(),
    });
    cases.push(Case {
        name: "bend_axis_aligned_rigorous",
        x: bend_case(),
        which: Which::Rigorous,
        tamper: Tamper::none(),
        expect: Expect::Accept,
        note: "same as bend_axis_aligned with outward-rounded outputs".into(),
    });

    let mut manifest = String::new();
    println!("{:<30} {:>13} {:>13} {:>13}  expect", "case", "production", "rigorous", "exact.lo");
    for c in &cases {
        let tr = if c.which == Which::Legacy { legacy_trace(&c.x) } else { trace(&c.x) };
        let rig = rigorous::rigorous(&c.x);
        let ex = rigorous::exact_ratio_at_computed(&c.x);
        let exp = match c.expect {
            Expect::Accept => "accept",
            Expect::Reject => "reject",
            Expect::Refute => "refute",
        };
        println!("{:<30} {:>13.6e} {:>13.6e} {:>13.6e}  {}", c.name, tr.ratio, rig.ratio_ub, ex.lo, exp);
        let out_kind = if c.which == Which::Rigorous { Outputs::Rigorous } else { Outputs::Production(&tr) };
        let expect = match c.expect {
            Expect::Accept => Expect::Accept,
            Expect::Reject => Expect::Reject,
            Expect::Refute => Expect::Refute,
        };
        let text = bundle_lean(c.name, &c.x, &rig, out_kind, &c.tamper, expect, &c.note);
        fs::write(out.join(format!("{}.lean", c.name)), text).unwrap();
        manifest.push_str(&format!("{} {}\n", c.name, exp));
    }
    fs::write(out.join("MANIFEST"), manifest).unwrap();

    // Formal 2.2: recovery cancellation, exact. Experiment C's member, and the member of
    // experiment E (2000 random draws, seed 1) with the worst pre-2.1 ratio.
    let mut r = Rng(1);
    let worst_e = (0..2000)
        .map(|_| cancel_elem(&mut r))
        .map(|el| (recovery::run(&el).worst, el))
        .max_by(|a, b| a.0.total_cmp(&b.0))
        .unwrap()
        .1;
    linked::write_recovery_cases(out, &[("recovery_cancel_c", cancel_c_elem()), ("recovery_cancel_e", worst_e)]);

    // NaN direction: not exportable (NaN has no dyadic); shown here.
    let nan = EndInput { sif: ExpansionSifs { in_plane: Some([0.0, 0.0]), ..bend_case().sif }, ..bend_case() };
    let tr = legacy_trace(&nan);
    let sl_only = tr.sl_ub / nan.sh;
    println!(
        "nan_direction, pre-2.1 code: se_ub = {:e}, ratio contribution = {:e}, S_L-only ratio = {:e} -> expansion term dropped: {}",
        tr.se_ub,
        tr.ratio,
        sl_only,
        tr.ratio.to_bits() == sl_only.to_bits()
    );
    let tr = trace(&nan);
    let unit_max = (0..3600)
        .map(|k| {
            let t = (k as f64 / 10.0).to_radians();
            trace(&EndInput { sif: ExpansionSifs { in_plane: Some([t.cos(), t.sin()]), ..nan.sif }, ..nan.clone() }).ratio
        })
        .fold(0.0, f64::max);
    println!(
        "nan_direction, current code: se_ub = {:e}, ratio contribution = {:e} >= max over 3600 unit directions {:e}: {}",
        tr.se_ub,
        tr.ratio,
        unit_max,
        tr.ratio >= unit_max
    );
}

/// Axial-only end with a subnormal force, `A_corr = 2^-8 m²`, `S_h = 128 MPa`, no thrust:
/// the exact ratio is `n / (A·1000·S_h) = k·2^-1073 / 1000` for `n = k·2^-1074`, compared
/// exactly (integers) with the production value. Lean re-decides the same inequality.
fn find_subnormal_counterexample(positive: bool) -> Option<EndInput> {
    let tiny = f64::from_bits(1); // 2^-1074
    for k in 1..2_000_000u64 {
        let n = tiny * (k as f64);
        let x = EndInput {
            sec: EdgeSection { a_corr: 1.0 / 256.0, z_corr: 1.0 / 4096.0, thrust_kn: 0.0, ..section_6in(0.0) },
            sus: [n, 0.0, 0.0, 0.0],
            ope: [n, 0.0, 0.0, 0.0],
            inst: None,
            b_sus: fb(0.0, 0.0, 0.0, 0.0),
            b_ope: fb(0.0, 0.0, 0.0, 0.0),
            b_inst: None,
            floor_ub: None,
            sh: 128.0,
            sh_cycle: 128.0,
            ..base_case()
        };
        let tr = legacy_trace(&x);
        // P = mp·2^ep < k·2^-1073/1000  <=>  mp·1000·2^(ep+1074) < 2k
        let (mp, ep) = lean_export::dyadic(tr.ratio);
        if mp <= 0 {
            if !positive {
                println!("subnormal counterexample: n = {n:e} kN (k = {k}), production ratio = 0, exact ratio > 0");
                return Some(x);
            }
            continue;
        }
        let sh = ep + 1074;
        if !(0..60).contains(&sh) {
            continue;
        }
        let lhs = (mp as u128) * 1000 * (1u128 << sh);
        if lhs < 2 * k as u128 {
            println!(
                "subnormal counterexample: n = {n:e} kN (k = {k}), production ratio = {:e}, exact = k·2^-1073/1000 ≈ {:e}",
                tr.ratio,
                (k as f64) * 2f64.powi(-1073) / 1000.0
            );
            return Some(x);
        }
    }
    None
}

pub(crate) struct Rng(pub(crate) u64);
impl Rng {
    pub(crate) fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    pub(crate) fn unit(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
    pub(crate) fn range(&mut self, a: f64, b: f64) -> f64 {
        a + (b - a) * self.unit()
    }
    pub(crate) fn logu(&mut self, lo: f64, hi: f64) -> f64 {
        10f64.powf(self.range(lo, hi))
    }
    pub(crate) fn sign(&mut self) -> f64 {
        if self.next() & 1 == 0 { 1.0 } else { -1.0 }
    }
}

fn random_end(r: &mut Rng, lo: f64, hi: f64) -> EndInput {
    let f4 = |r: &mut Rng| [r.sign() * r.logu(lo, hi), r.sign() * r.logu(lo, hi), r.sign() * r.logu(lo, hi), r.sign() * r.logu(lo, hi)];
    let sus = f4(r);
    let ope = f4(r);
    let inst = if r.unit() < 0.5 { Some(f4(r)) } else { None };
    let bnd = |r: &mut Rng| fb(r.logu(lo - 9.0, hi - 6.0), r.logu(lo - 9.0, hi - 6.0), r.logu(lo - 9.0, hi - 6.0), r.logu(lo - 9.0, hi - 6.0));
    let dir = match (r.next() % 3) as u8 {
        0 => None,
        1 => Some([0.0, r.sign()]),
        _ => Some([r.sign(), 0.0]),
    };
    let i_in = r.range(1.0, 6.0);
    let i_out = r.range(1.0, 6.0);
    let sif = ExpansionSifs { i_in, i_out, i_t: r.range(1.0, 2.0), i_a: 1.0, in_plane: dir, is_bend: dir.is_some() };
    let sh = r.range(20.0, 300.0);
    EndInput {
        sec: section_6in(r.range(0.0, 1.0e7)),
        sif,
        i_sus: sustained_index(i_in.max(i_out)),
        i_t_sus: (0.75 * sif.i_t).max(1.0),
        displacement_scale: r.range(0.8, 1.0),
        sus,
        ope,
        inst,
        b_sus: bnd(r),
        b_ope: bnd(r),
        b_inst: inst.map(|_| bnd(r)),
        floor_ub: if r.unit() < 0.3 { Some(r.range(0.0, 200.0)) } else { None },
        eq: if r.unit() < 0.8 { AllowableRangeEquation::Eq1b } else { AllowableRangeEquation::Eq1a },
        f_cycle: r.range(0.15, 1.2),
        sc_cycle: r.range(20.0, 300.0),
        sh_cycle: sh,
        sh,
    }
}

fn search(n: usize, seed: u64) {
    for (label, lo, hi) in [
        ("realistic forces 1e-3..1e4", -3.0, 4.0),
        ("extreme forces 1e-320..1e300", -320.0, 300.0),
        ("tiny forces 1e-323..1e-300", -323.0, -300.0),
        ("tiny forces 1e-323..1e-300, no pressure thrust", -323.0, -300.0),
    ] {
        let mut r = Rng(seed);
        let (mut tested, mut dominated, mut certified_bad, mut skipped) = (0usize, 0usize, 0usize, 0usize);
        let mut legacy_bad = 0usize;
        let mut min_slack = f64::INFINITY;
        let mut worst = String::new();
        for _ in 0..n {
            let mut x = random_end(&mut r, lo, hi);
            if label.ends_with("no pressure thrust") {
                x.sec.thrust_kn = 0.0;
            }
            let tr = trace(&x);
            let rig = rigorous::rigorous(&x);
            if !(tr.ratio.is_finite() && rig.ratio_ub.is_finite() && rig.sa_lb > 0.0) {
                skipped += 1;
                continue;
            }
            tested += 1;
            if tr.ratio >= rig.ratio_ub {
                dominated += 1;
            }
            let slack = tr.ratio / rig.ratio_ub - 1.0;
            if slack < min_slack {
                min_slack = slack;
                worst = format!("production {:e} vs rigorous {:e}", tr.ratio, rig.ratio_ub);
            }
            let ex = rigorous::exact_ratio_at_computed(&x);
            if ex.lo > tr.ratio {
                certified_bad += 1;
            }
            if ex.lo > legacy_trace(&x).ratio {
                legacy_bad += 1;
            }
        }
        println!("search [{label}], seed {seed}: {tested} ends tested ({skipped} non-finite skipped)");
        println!("  production >= rigorous upper bound: {dominated}/{tested}");
        println!("  certified violations (exact ratio at computed forces > production): {certified_bad}; pre-2.1 code: {legacy_bad}");
        println!("  min relative slack production/rigorous - 1 = {min_slack:e} ({worst})");
    }
}

/// A random pipe member (orientation, 0.5..12 m, 6in STD-like section), no loads, at rest.
pub(crate) fn pipe_elem(r: &mut Rng) -> recovery::Elem {
    let l = r.range(0.5, 12.0);
    let v = [r.range(-1.0, 1.0), r.range(-1.0, 1.0), r.range(-1.0, 1.0)];
    let nv = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt().max(1e-3);
    recovery::Elem {
        xj: [l * v[0] / nv, l * v[1] / nv, l * v[2] / nv],
        e_mpa: 203_000.0,
        nu: 0.3,
        a: 5.4193e-3,
        iy: 1.1711e-5,
        iz: 1.1711e-5,
        j: 2.3422e-5,
        dist: vec![],
        thermal: vec![],
        u: [0.0; 12],
    }
}

/// Experiment E's member: 2–4 distributed loads and a pair of thermal loads whose resultants
/// nearly cancel, random small displacements.
pub(crate) fn cancel_elem(r: &mut Rng) -> recovery::Elem {
    let mut el = pipe_elem(r);
    let k = 2 + (r.next() % 3) as usize;
    let base = [r.sign() * r.logu(0.0, 3.0), r.sign() * r.logu(0.0, 3.0), r.sign() * r.logu(0.0, 3.0)];
    let mut sum = [0.0; 3];
    for _ in 0..k - 1 {
        let s = r.range(0.2, 1.0);
        let q = [base[0] * s, base[1] * s, base[2] * s];
        for c in 0..3 {
            sum[c] += q[c];
        }
        el.dist.push(q);
    }
    let rel = r.logu(-15.0, -6.0);
    el.dist.push([-sum[0] * (1.0 - rel), -sum[1] * (1.0 + rel), -sum[2] * (1.0 - rel)]);
    let dt = r.range(10.0, 400.0);
    el.thermal.push((1.2e-5, dt));
    el.thermal.push((1.2e-5, -dt * (1.0 - r.logu(-15.0, -6.0))));
    let noise = r.logu(-15.0, -8.0);
    for v in el.u.iter_mut() {
        *v = r.sign() * noise * r.range(0.0, 1.0);
    }
    el
}

/// Experiment C's member: two distributed loads of ±1000 kN/m that nearly cancel.
pub(crate) fn cancel_c_elem() -> recovery::Elem {
    let mut el = pipe_elem(&mut Rng(1));
    el.xj = [6.0, 0.0, 0.0];
    el.dist.push([0.0, 1000.0, 0.0]);
    el.dist.push([0.0, -1000.0 * (1.0 - 1e-9), 0.0]);
    el.u = [0.0, 1.234567e-7, 0.0, 0.0, 0.0, 3.1e-8, 0.0, -2.2e-7, 0.0, 0.0, 0.0, 1.7e-8];
    el
}

fn recovery_search(n: usize, seed: u64) {
    let mut r = Rng(seed);
    let pipe = pipe_elem;
    // A: Piping-like load pattern (one weight load + one uniform thermal), random states.
    let mut worst_a = (0.0, String::new());
    let mut worst_new = 0.0_f64;
    for _ in 0..n {
        let mut el = pipe(&mut r);
        let w = r.range(0.2, 3.0);
        let l = (el.xj[0].powi(2) + el.xj[1].powi(2) + el.xj[2].powi(2)).sqrt();
        let ex = [el.xj[0] / l, el.xj[1] / l, el.xj[2] / l];
        el.dist.push([-w * ex[2], r.sign() * w * 0.5, -w * 0.7]);
        el.thermal.push((1.2e-5, r.range(-50.0, 400.0)));
        let big = r.logu(-6.0, 0.0);
        let rot = r.logu(-8.0, -1.0);
        let def = r.logu(-12.0, -3.0);
        for i in 0..3 {
            let tr = r.sign() * big;
            el.u[i] = tr + r.sign() * def;
            el.u[6 + i] = tr + r.sign() * def;
            let rt = r.sign() * rot;
            el.u[3 + i] = rt + r.sign() * def;
            el.u[9 + i] = rt + r.sign() * def;
        }
        let res = recovery::run(&el);
        worst_new = worst_new.max(res.worst_new);
        if res.worst > worst_a.0 {
            worst_a = (res.worst, format!("{} err {:e} allowance {:e}", res.worst_component, res.err, res.allowance));
        }
    }
    println!("recovery A [Piping-like loads, random states], {n} elements: worst err/allowance = {:e} ({}); current allowance: {worst_new:e}", worst_a.0, worst_a.1);

    // B: rigid translation of 1 m with a 1e-9 m stretch (the case the comment names).
    let mut worst_b = (0.0, String::new());
    let mut worst_new_b = 0.0_f64;
    for _ in 0..n {
        let mut el = pipe(&mut r);
        el.thermal.push((1.2e-5, r.range(-50.0, 400.0)));
        for i in 0..3 {
            let t = r.sign() * r.range(0.5, 1.0);
            el.u[i] = t;
            el.u[6 + i] = t + r.sign() * 1e-9;
        }
        let res = recovery::run(&el);
        worst_new_b = worst_new_b.max(res.worst_new);
        if res.worst > worst_b.0 {
            worst_b = (res.worst, format!("{} err {:e} allowance {:e}", res.worst_component, res.err, res.allowance));
        }
    }
    println!("recovery B [1 m rigid translation + 1e-9 m stretch], {n} elements: worst err/allowance = {:e} ({}); current allowance: {worst_new_b:e}", worst_b.0, worst_b.1);

    // C: adversarial: two distributed loads whose fixed-end forces nearly cancel.
    let mut el = pipe(&mut r);
    el.xj = [6.0, 0.0, 0.0];
    el.dist.push([0.0, 1000.0, 0.0]);
    el.dist.push([0.0, -1000.0 * (1.0 - 1e-9), 0.0]);
    el.u = [0.0, 1.234567e-7, 0.0, 0.0, 0.0, 3.1e-8, 0.0, -2.2e-7, 0.0, 0.0, 0.0, 1.7e-8];
    let res = recovery::run(&el);
    println!(
        "recovery C [two cancelling distributed loads, 1000 kN/m]: err/allowance = {:e} ({} err {:e} allowance {:e}) -> {}; current allowance {:e}: err/allowance = {:e} -> {}",
        res.worst,
        res.worst_component,
        res.err,
        res.allowance,
        if res.worst > 1.0 { "MARGIN INSUFFICIENT" } else { "within margin" },
        res.allowance_new,
        res.worst_new,
        if res.worst_new > 1.0 { "MARGIN INSUFFICIENT" } else { "within margin" }
    );

    // E: adversarial, random: 2–4 distributed loads and a pair of thermal loads per element
    // whose resultants nearly cancel, random small states (beyond Piping's load pattern).
    let (mut worst_e, mut worst_new_e) = (0.0_f64, 0.0_f64);
    for _ in 0..n {
        let el = cancel_elem(&mut r);
        let res = recovery::run(&el);
        worst_e = worst_e.max(res.worst);
        worst_new_e = worst_new_e.max(res.worst_new);
    }
    println!(
        "recovery E [adversarial: 2-4 cancelling distributed + 2 cancelling thermal loads], {n} elements: worst err/allowance = {worst_e:e} -> {}; current allowance: {worst_new_e:e} -> {}",
        if worst_e > 1.0 { "MARGIN INSUFFICIENT" } else { "within margin" },
        if worst_new_e > 1.0 { "MARGIN INSUFFICIENT" } else { "within margin" }
    );

    // D: Piping's own load pattern (one weight load + one uniform thermal load per element),
    // on a vertical run held at both ends (u = 0, plus noise): the weight's axial fixed-end
    // force at one end is cancelled by the thermal fixed-end force for a ΔT chosen to match.
    let mut worst_d = (0.0, String::new());
    let mut worst_new_d = 0.0_f64;
    for _ in 0..n {
        let mut el = pipe(&mut r);
        let l = r.range(0.5, 12.0);
        el.xj = [0.0, 0.0, l];
        let w = r.range(0.2, 3.0);
        el.dist.push([-w, 0.0, 0.0]);
        let alpha = 1.2e-5;
        let ea = el.e_mpa * 1000.0 * el.a;
        let rel = r.sign() * r.logu(-16.0, -6.0);
        let dt = r.sign() * w * l / 2.0 / (ea * alpha) * (1.0 + rel);
        el.thermal.push((alpha, dt));
        let noise = r.logu(-15.0, -9.0);
        for v in el.u.iter_mut() {
            *v = r.sign() * noise * r.range(0.0, 1.0);
        }
        let res = recovery::run(&el);
        worst_new_d = worst_new_d.max(res.worst_new);
        if res.worst > worst_d.0 {
            worst_d = (
                res.worst,
                format!("{} err {:e} allowance {:e}, L {l:.3} m, w {w:.3} kN/m, dT {dt:e} C", res.worst_component, res.err, res.allowance),
            );
        }
    }
    println!(
        "recovery D [Piping pattern: axial weight vs thermal, held run], {n} elements: worst err/allowance = {:e} ({}) -> {}; current allowance: {worst_new_d:e}",
        worst_d.0,
        worst_d.1,
        if worst_d.0 > 1.0 { "MARGIN INSUFFICIENT" } else { "within margin" }
    );
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("cases") => write_cases(Path::new(args.get(2).map_or("bundles", String::as_str))),
        Some("search") => search(args.get(2).map_or(100_000, |s| s.parse().unwrap()), args.get(3).map_or(1, |s| s.parse().unwrap())),
        Some("model") => model::run(Path::new(args.get(2).expect("JSON")), Path::new(args.get(3).map_or("bundles", String::as_str))),
        Some("recovery") => recovery_search(args.get(2).map_or(2000, |s| s.parse().unwrap()), args.get(3).map_or(1, |s| s.parse().unwrap())),
        _ => {
            eprintln!("usage: f64-bridge cases <OUT_DIR> | search <N> <SEED> | recovery <N> <SEED> | model <JSON> <OUT_DIR>");
            std::process::exit(2);
        }
    }
}
