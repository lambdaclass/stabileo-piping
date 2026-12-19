//! Formal 2.2: `LinkedModel`s (PipingCertRecovery.lean) from the records Piping emitted, and
//! the recovery cancellation cases.
//!
//! A linked model is the model of `model.rs` plus one recovery bundle per (condition,
//! friction-envelope case, load case, member), rebuilt from the recorded solver input and
//! displacements (`recovery_model::extract`, which checks the engine and a replay against the
//! recorded forces bit for bit), and a link from every recorded end to the recovery bundles of
//! its element.

use crate::lean_export::dy;
use crate::model::{append_manifest, end_bundle_lean, Rec};
use crate::recovery::{input_of, Elem, RECOVERY_ROUNDING};
use crate::recovery_model::{dd_errors, displacement_vector, extract, forces12, rec_lean, MatPool, RecData};
use crate::rigorous::Rig;
use dedaliano_engine::certify::forces::force_bounds_3d;
use dedaliano_engine::solver::linear::compute_internal_forces_3d_with_loads;
use dedaliano_engine::types::SolverInput3D;
use serde_json::Value;
use std::collections::HashMap;
use std::fmt::Write;
use std::fs;
use std::path::Path;

fn fl(v: &Value) -> f64 {
    v.as_f64().unwrap_or_else(|| panic!("not a finite number: {v}"))
}
fn arr<const N: usize>(v: &Value) -> [f64; N] {
    let a = v.as_array().expect("array");
    assert_eq!(a.len(), N);
    std::array::from_fn(|i| fl(&a[i]))
}
fn by_id<const N: usize>(v: &Value) -> HashMap<usize, [f64; N]> {
    let mut rows = HashMap::new();
    for e in v.as_array().unwrap() {
        let id = e[0].as_u64().unwrap() as usize;
        assert!(rows.insert(id, arr::<N>(&e[1])).is_none(), "duplicate member {id}");
    }
    rows
}

pub(crate) struct Tagged {
    pub cond: String,
    pub case: u64,
    pub load: String,
    pub data: RecData,
    /// the pre-2.1 allowance `γ·(‖row‖·‖ũ‖ + max|f|)` per component (reporting only)
    legacy: [f64; 6],
}

/// The pre-2.1 recovery allowance (check.rs `widen_for_recovery` before Formal 2.1).
fn legacy_allowance(input: &SolverInput3D, r: &RecData) -> [f64; 6] {
    let unit = force_bounds_3d(input, 1.0).into_iter().find(|b| b.element_id == r.elem).unwrap();
    let sq = |s: &[f64]| s.iter().map(|x| x * x).sum::<f64>();
    let ue = (sq(&r.u[0..6]) + sq(&r.u[6..12])).sqrt();
    let rows = [unit.n, unit.vy, unit.vz, unit.t, unit.my, unit.mz];
    std::array::from_fn(|c| RECOVERY_ROUNDING * (rows[c] * ue + r.f[c].abs().max(r.f[c + 6].abs())))
}

enum Variant {
    Recorded,
    /// one displacement of one recovery bundle off by 1e-6 relative: its check must fail
    Displacement,
    /// one fixed-end force vector dropped: its check must fail
    DroppedFef,
    /// one recovery bundle's `w` above its end's bound: the link must fail
    WAboveEnd,
    /// the last link removed: coverage must fail
    Unlinked,
}

/// One recovery bundle per (condition, case, load case, member), rebuilt from the records and
/// checked bit for bit against the engine; prints the recovery report.
pub(crate) fn rebuild(v: &Value) -> Vec<Tagged> {
    let mut tagged: Vec<Tagged> = Vec::new();
    let mut skipped_total = (0, 0, 0, 0);
    let mut seen = std::collections::BTreeSet::new();
    for r in v["recovery"].as_array().unwrap() {
        let cond = r["condition_id"].as_str().unwrap().to_owned();
        let case = r["case"].as_u64().unwrap();
        let load = r["load"].as_str().unwrap().to_owned();
        assert!(seen.insert((cond.clone(), case, load.clone())), "duplicate recovery state");
        let input: SolverInput3D = serde_json::from_value(r["input"].clone()).expect("solver input");
        let disp: Vec<(usize, [f64; 6])> = r["displacements"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| (e[0].as_u64().unwrap() as usize, arr::<6>(&e[1])))
            .collect();
        let forces = by_id::<12>(&r["forces"]);
        let b0 = by_id::<6>(&r["b0"]);
        let w = by_id::<6>(&r["w"]);
        let rigid: Vec<usize> =
            r["rigid_ids"].as_array().unwrap().iter().map(|x| x.as_u64().unwrap() as usize).collect();
        let (datas, sk) = extract(&input, &disp, &forces, &b0, &w, &rigid);
        skipped_total.0 += sk.not_frame;
        skipped_total.1 += sk.partial_or_mapped_load;
        skipped_total.2 += sk.rigid;
        skipped_total.3 += sk.no_bound;
        for d in datas {
            let legacy = legacy_allowance(&input, &d);
            tagged.push(Tagged { cond: cond.clone(), case, load: load.clone(), data: d, legacy });
        }
    }
    // Report: the exact recovery error against the allowance actually used (w − b0) and the
    // pre-2.1 one.
    let (mut worst_cur, mut worst_old) = (0.0_f64, 0.0_f64);
    for t in &tagged {
        let e = dd_errors(&t.data);
        for i in 0..12 {
            let c = i % 6;
            let g = t.data.w[c] - t.data.b0[c];
            worst_cur = worst_cur.max(if g > 0.0 { e[i] / g } else { f64::INFINITY * e[i] });
            worst_old = worst_old.max(if t.legacy[c] > 0.0 { e[i] / t.legacy[c] } else { f64::INFINITY * e[i] });
        }
    }
    let nfef: usize = tagged.iter().map(|t| t.data.fefs.len()).sum();
    println!(
        "  recovery: {} member load cases rebuilt ({nfef} fixed-end force vectors); engine and replay equal the recorded forces bit for bit; skipped: {} non-frame, {} partial loads, {} rigid, {} without bound",
        tagged.len(),
        skipped_total.0,
        skipped_total.1,
        skipped_total.2,
        skipped_total.3
    );
    println!(
        "  recovery: worst exact error / (w − b0) = {worst_cur:e}; / pre-2.1 allowance = {worst_old:e}"
    );
    tagged
}

pub fn run(name: &str, v: &Value, recs: &[Rec], rigs: &[Rig], max_ub: f64, out: &Path) {
    let tagged = rebuild(v);

    let index: HashMap<(&str, u64, &str, usize), usize> = tagged
        .iter()
        .enumerate()
        .map(|(i, t)| ((t.cond.as_str(), t.case, t.load.as_str(), t.data.elem), i))
        .collect();
    let mut links: Vec<(usize, usize, usize, usize)> = Vec::new();
    let mut unlinked = 0;
    for (i, r) in recs.iter().enumerate() {
        let (elem, _, case) = r.key;
        let at = |load: &str| index.get(&(r.condition.as_str(), case, load, elem as usize)).copied();
        match (at("sus"), at("ope")) {
            (Some(s), Some(o)) => {
                let inst = if r.x.inst.is_some() { at("sus_installed") } else { Some(s) };
                match inst {
                    Some(ii) => links.push((i, s, ii, o)),
                    None => unlinked += 1,
                }
            }
            _ => unlinked += 1,
        }
    }
    println!("  links: {} of {} ends ({unlinked} without recovery bundles)", links.len(), recs.len());

    // Targets of the tampered variants: the first link's held bundle.
    let target = links.first().map(|l| l.1).expect("a link");
    let fef_target = (0..tagged.len())
        .filter(|&i| !tagged[i].data.fefs.is_empty())
        .max_by(|&a, &b| {
            let m = |i: usize| tagged[i].data.fefs.iter().flatten().fold(0.0_f64, |s, x| s.max(x.abs()));
            m(a).total_cmp(&m(b))
        })
        .expect("a fixed-end force");

    for (variant, suffix, ok) in [
        (Variant::Recorded, "_linked", true),
        (Variant::Displacement, "_linked_tampered_displacement", false),
        (Variant::DroppedFef, "_linked_dropped_fef", false),
        (Variant::WAboveEnd, "_linked_w_above_end_bound", false),
        (Variant::Unlinked, "_linked_unlinked_end", false),
    ] {
        let mname = format!("{name}{suffix}");
        let mut datas: Vec<RecData> = tagged.iter().map(|t| t.data.clone()).collect();
        let mut lk = links.clone();
        match variant {
            Variant::Recorded => {}
            Variant::Displacement => {
                let d = &mut datas[target];
                let j = (0..12).max_by(|&a, &b| d.u[a].abs().total_cmp(&d.u[b].abs())).unwrap();
                d.u[j] *= 1.0 + 1e-6;
            }
            Variant::DroppedFef => {
                let d = &mut datas[fef_target];
                let j = (0..d.fefs.len())
                    .max_by(|&a, &b| {
                        let m = |k: usize| d.fefs[k].iter().fold(0.0_f64, |s, x| s.max(x.abs()));
                        m(a).total_cmp(&m(b))
                    })
                    .unwrap();
                d.fefs.remove(j);
            }
            Variant::WAboveEnd => {
                let d = &mut datas[target];
                d.w[4] = 2.0 * d.w[4] + 1.0;
            }
            Variant::Unlinked => {
                lk.pop();
            }
        }
        let mut s = String::new();
        writeln!(s, "-- Generated by f64-bridge model (Formal 2.2) from records Piping emitted. Do not edit.").unwrap();
        writeln!(s, "import PipingCertRecovery\nopen PipingCert\n").unwrap();
        let mut pool = MatPool::default();
        let mut body = String::new();
        let mut ends = Vec::new();
        for (i, (r, rig)) in recs.iter().zip(rigs).enumerate() {
            let en = format!("{mname}_e{i}");
            writeln!(body, "def {en} : Bundle where\n{}", end_bundle_lean(r, rig)).unwrap();
            ends.push(format!("⟨⟨{}, {}, {}⟩, {}, {en}⟩", r.key.0, r.key.1, r.key.2, r.x.floor_ub.is_some()));
        }
        let mut rec_defs = String::new();
        let mut rec_names = Vec::new();
        for (i, d) in datas.iter().enumerate() {
            let rn = format!("{mname}_r{i}");
            writeln!(rec_defs, "def {rn} : RecBundle := {}\n", rec_lean(&mut pool, &mname, d)).unwrap();
            rec_names.push(rn);
        }
        s.push_str(&pool.defs);
        s.push_str(&body);
        s.push_str(&rec_defs);
        writeln!(s, "def {mname}_recs : List RecBundle := [\n  {}]\n", rec_names.join(",\n  ")).unwrap();
        let lks: Vec<String> = lk.iter().map(|(a, b, c, d)| format!("({a}, {b}, {c}, {d})")).collect();
        writeln!(
            s,
            "/-- {} ends of `{name}`, {} recovery bundles, {} links. -/\ndef {mname} : LinkedModel where\n  m := ⟨[\n    {}],\n    {}⟩\n  recs := {mname}_recs\n  links := [{}]\n",
            recs.len(),
            datas.len(),
            lk.len(),
            ends.join(",\n    "),
            dy(max_ub),
            lks.join(", ")
        )
        .unwrap();
        if ok {
            writeln!(s, "/-- By `LinkedModel.sound` and `LinkedModel.covers`: every end's exact ratio, at the exact recovered forces of any displacements within the engine's guarantee, is at most `max_ub`. -/").unwrap();
            writeln!(s, "theorem {mname}_accepted : {mname}.check = true := by decide +kernel").unwrap();
            writeln!(s, "#print axioms {mname}_accepted").unwrap();
        } else {
            writeln!(s, "theorem {mname}_rejected : {mname}.check = false := by decide +kernel").unwrap();
            writeln!(s, "#print axioms {mname}_rejected").unwrap();
        }
        fs::write(out.join(format!("{mname}.lean")), s).unwrap();
        append_manifest(out, &mname, if ok { "accept" } else { "reject" });
    }
}

/// One synthetic member (`recovery::Elem`, the real engine) as recovery data with `b0 = 0`
/// and `w` the recovery allowance alone: the pre-2.1 one or the current one.
fn synthetic(el: &Elem, current: bool) -> (RecData, f64) {
    let input = input_of(el);
    let disp = vec![(1usize, std::array::from_fn(|i| el.u[i])), (2usize, std::array::from_fn(|i| el.u[6 + i]))];
    let (dof, u) = displacement_vector(&input, &disp);
    let eng = compute_internal_forces_3d_with_loads(&input, &input.loads, &dof, &u);
    let forces: HashMap<usize, [f64; 12]> = eng.iter().map(|f| (f.element_id, forces12(f))).collect();
    let zero: HashMap<usize, [f64; 6]> = HashMap::from([(1, [0.0; 6])]);
    let (mut d, _) = extract(&input, &disp, &forces, &zero, &zero, &[]);
    let mut d = d.remove(0);
    let legacy = legacy_allowance(&input, &d);
    let q = piping_stress::recovery_bound::fixed_end_force_bounds(&input).get(&1).copied().unwrap_or([0.0; 6]);
    let unit = force_bounds_3d(&input, 1.0).remove(0);
    let norm = |s: &[f64]| s.iter().copied().fold(0.0, f64::hypot);
    let ue = norm(&d.u[0..6]).hypot(norm(&d.u[6..12]));
    let rows = [unit.n, unit.vy, unit.vz, unit.t, unit.my, unit.mz];
    // check.rs `widen_for_recovery`: `fb + g(row, f_start, f_end, q)`, here with `fb = 0`.
    // VERBATIM check.rs closure widen_for_recovery g
    let g = |unit_row: f64, a: f64, b: f64, q: f64| {
        if a.is_nan() || b.is_nan() {
            return f64::INFINITY;
        }
        RECOVERY_ROUNDING * (unit_row * ue + a.abs().max(b.abs()) + q)
    };
    // END VERBATIM
    let cur: [f64; 6] = std::array::from_fn(|c| 0.0 + g(rows[c], d.f[c], d.f[c + 6], q[c]));
    d.w = if current { cur } else { legacy };
    let e = dd_errors(&d);
    let worst = (0..12).map(|i| e[i] / d.w[i % 6]).fold(0.0, f64::max);
    (d, worst)
}

/// The cancellation cases: the same member and data, the pre-2.1 allowance refuted (a
/// kernel-checked counterexample to the 2.0 `RECOVERY_ROUNDING` hypothesis), the current one
/// accepted.
pub fn write_recovery_cases(out: &Path, members: &[(&str, Elem)]) {
    for (name, el) in members {
        for (current, suffix, verdict) in [(false, "_legacy_allowance", "refute"), (true, "_current_allowance", "accept")] {
            let (d, worst) = synthetic(el, current);
            let n = format!("{name}{suffix}");
            println!("{n:<46} worst exact error / allowance = {worst:e}  {verdict}");
            let mut pool = MatPool::default();
            let lit = rec_lean(&mut pool, &n, &d);
            let mut s = String::new();
            writeln!(s, "-- Generated by f64-bridge cases (Formal 2.2). Do not edit.").unwrap();
            writeln!(s, "-- {name}: the real engine's recovery of one member whose fixed-end forces nearly cancel;").unwrap();
            writeln!(s, "-- b0 = 0 and w = the {} recovery allowance alone.", if current { "current" } else { "pre-2.1" }).unwrap();
            writeln!(s, "import PipingCertRecovery\nopen PipingCert\n").unwrap();
            s.push_str(&pool.defs);
            writeln!(s, "def {n} : RecBundle := {lit}\n").unwrap();
            if current {
                writeln!(s, "/-- By `RecBundle.sound`: the allowance covers the exact recovery error. -/").unwrap();
                writeln!(s, "theorem {n}_accepted : {n}.check = true := by decide +kernel").unwrap();
                writeln!(s, "#print axioms {n}_accepted").unwrap();
            } else {
                writeln!(s, "theorem {n}_refutable : {n}.Refute := of_decide_eq_true (by decide +kernel)").unwrap();
                writeln!(s, "/-- The exact recovered force at the solved displacements is outside the allowance. -/").unwrap();
                writeln!(s, "theorem {n}_refuted : {n}.Refuted := RecBundle.refute_sound {n} {n}_refutable").unwrap();
                writeln!(s, "#print axioms {n}_refuted").unwrap();
            }
            fs::write(out.join(format!("{n}.lean")), s).unwrap();
            append_manifest(out, &n, verdict);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::synthetic;

    /// Experiment C through the extraction path: the replay checks pass, the pre-2.1
    /// allowance is exceeded and the current one is not (Lean decides the same exactly).
    #[test]
    fn cancellation_exceeds_the_legacy_allowance_only() {
        let (d, old) = synthetic(&crate::cancel_c_elem(), false);
        let (_, new) = synthetic(&crate::cancel_c_elem(), true);
        assert_eq!(d.fefs.len(), 2);
        assert!(old > 1.0, "{old}");
        assert!(new < 1.0, "{new}");
    }
}
