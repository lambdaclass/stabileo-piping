//! Formal 2.3: `FullModel`s (PipingCertRange.lean) from the records Piping emitted.
//!
//! A full model is the linked model of `linked.rs` with three additions:
//!
//! * every end is tied to recovery bundles through a statics transport (`Xport`), the
//!   identity for an ordinary end and `M ± V·r` for the ends of a B31J rigid length, which
//!   the engine does not recover (`branch_rigid_lengths`, check.rs `transport_rigid_lengths`);
//! * one range bundle per (pair of conditions, friction case, member end), with witnesses
//!   from interval evaluation, tied to the six recovery bundles of its states;
//! * the eq. (1d) scale of every end and range end, from the scale records.
//!
//! Lean checks the inequalities, transport and links against the declared solve inventory.
//! The original geometry, condition IDs and scale selection remain inputs to the checker.

use crate::interval::I;
use crate::lean_export::dy;
use crate::linked::{rebuild, Tagged};
use crate::model::{append_manifest, end_bundle_lean, Rec};
use crate::production::AllowableRangeEquation;
use crate::recovery_model::{rec_lean, MatPool, RecData};
use crate::rigorous::{allowable, Rig};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fmt::Write;
use std::fs;
use std::path::Path;

fn p(x: f64) -> I {
    I::pt(x)
}
fn fl(v: &Value) -> f64 {
    v.as_f64().unwrap_or_else(|| panic!("not a finite number: {v}"))
}
fn a4(v: &Value) -> [f64; 4] {
    let a = v.as_array().expect("array");
    std::array::from_fn(|i| fl(&a[i]))
}
fn o4(v: &Value) -> Option<[f64; 4]> {
    (!v.is_null()).then(|| a4(v))
}

/// One range record (check.rs `operating_range`).
#[derive(Clone)]
struct RangeRec {
    a: String,
    b: String,
    case: u64,
    edge: String,
    elem: u64,
    start: bool,
    sec_a: [f64; 3],
    sec_b: [f64; 3],
    a_nom: f64,
    z_nom: f64,
    i_a: f64,
    i_in: f64,
    i_out: f64,
    i_t: f64,
    dir: (f64, f64),
    i_sus: f64,
    i_t_sus: f64,
    ka: f64,
    kb: f64,
    sa: [f64; 4],
    oa: [f64; 4],
    sb: [f64; 4],
    ob: [f64; 4],
    ia: Option<[f64; 4]>,
    ib: Option<[f64; 4]>,
    bsa: [f64; 4],
    boa: [f64; 4],
    bsb: [f64; 4],
    bob: [f64; 4],
    bia: Option<[f64; 4]>,
    bib: Option<[f64; 4]>,
    floor_ub: Option<f64>,
    eq1b: bool,
    f: f64,
    sc: f64,
    sh: f64,
    sl_ub: f64,
    se_ub: f64,
    sa_lb: f64,
    ratio_ub: f64,
}

fn parse_range(r: &Value) -> RangeRec {
    let s3 = |v: &Value| {
        let a = v.as_array().unwrap();
        [fl(&a[0]), fl(&a[1]), fl(&a[2])]
    };
    let dir = if r["in_plane"].is_null() {
        (1.0, 0.0)
    } else {
        let a = r["in_plane"].as_array().unwrap();
        (fl(&a[0]), fl(&a[1]))
    };
    RangeRec {
        a: r["condition_a"].as_str().unwrap().to_owned(),
        b: r["condition_b"].as_str().unwrap().to_owned(),
        case: r["case"].as_u64().unwrap(),
        edge: r["edge"].as_str().unwrap().to_owned(),
        elem: r["element"].as_u64().unwrap(),
        start: r["start"].as_bool().unwrap(),
        sec_a: s3(&r["sec_a"]),
        sec_b: s3(&r["sec_b"]),
        a_nom: fl(&r["a_nom"]),
        z_nom: fl(&r["z_nom"]),
        i_a: fl(&r["i_a"]),
        i_in: fl(&r["i_in"]),
        i_out: fl(&r["i_out"]),
        i_t: fl(&r["i_t"]),
        dir,
        i_sus: fl(&r["i_sus"]),
        i_t_sus: fl(&r["i_t_sus"]),
        ka: fl(&r["ka"]),
        kb: fl(&r["kb"]),
        sa: a4(&r["sa"]),
        oa: a4(&r["oa"]),
        sb: a4(&r["sb"]),
        ob: a4(&r["ob"]),
        ia: o4(&r["ia"]),
        ib: o4(&r["ib"]),
        bsa: a4(&r["b_sa"]),
        boa: a4(&r["b_oa"]),
        bsb: a4(&r["b_sb"]),
        bob: a4(&r["b_ob"]),
        bia: o4(&r["b_ia"]),
        bib: o4(&r["b_ib"]),
        floor_ub: r["floor_ub"].as_f64(),
        eq1b: r["eq1b"].as_bool().unwrap(),
        f: fl(&r["f"]),
        sc: fl(&r["sc"]),
        sh: fl(&r["sh"]),
        sl_ub: fl(&r["sl_ub"]),
        se_ub: fl(&r["se_ub"]),
        sa_lb: fl(&r["sa_lb"]),
        ratio_ub: fl(&r["ratio_ub"]),
    }
}

impl RangeRec {
    /// The installed states the bundle uses (`fia.unwrap_or(sa)`, as `operating_range`).
    fn ia(&self) -> ([f64; 4], [f64; 4]) {
        (self.ia.unwrap_or(self.sa), self.bia.unwrap_or(self.bsa))
    }
    fn ib(&self) -> ([f64; 4], [f64; 4]) {
        (self.ib.unwrap_or(self.sb), self.bib.unwrap_or(self.bsb))
    }
}

/// `SustWit` witnesses for one section (`[a_corr, z_corr, thrust]`), state and bound.
fn sust_wit(sec: [f64; 3], i: f64, it: f64, f: [f64; 4], b: [f64; 4]) -> (f64, f64) {
    let w1 = p(f[2].abs()).add(p(b[2])).hypot(p(f[3].abs()).add(p(b[3]))).hi;
    let fa = p(f[0].abs()).add(p(b[0])).add(p(sec[2]));
    let xx = fa.div(p(sec[0])).div(p(1000.0)).add(p(i).mul(p(w1)).div(p(sec[1])).div(p(1000.0)));
    let yy = p(2.0).mul(p(it).mul(p(f[1].abs()).add(p(b[1]))).div(p(2.0).mul(p(sec[1]))).div(p(1000.0)));
    (w1, xx.hypot(yy).hi)
}

/// `ExpWit` witnesses for `rangeD(ka, kb, oa, s, ob, t)` with error `rangeE(ka, kb, bs, boa, bt, bob)`.
fn exp_wit(r: &RangeRec, s: [f64; 4], bs: [f64; 4], t: [f64; 4], bt: [f64; 4]) -> (f64, f64, f64) {
    let (ka, kb) = (p(r.ka), p(r.kb));
    let d: Vec<I> =
        (0..4).map(|k| ka.mul(p(r.oa[k]).sub(p(s[k]))).sub(kb.mul(p(r.ob[k]).sub(p(t[k]))))).collect();
    let e: Vec<I> =
        (0..4).map(|k| ka.mul(p(bs[k]).add(p(r.boa[k]))).add(kb.mul(p(bt[k]).add(p(r.bob[k]))))).collect();
    let (ny, nz) = r.dir;
    let mi = p(ny).mul(d[2]).add(p(nz).mul(d[3]));
    let mo = p(-nz).mul(d[2]).add(p(ny).mul(d[3]));
    let len = p(ny).sq().add(p(nz).sq()).sqrt();
    let w1 = p(r.i_in).mul(mi).hypot(p(r.i_out).mul(mo)).div(len).hi;
    let w2 = e[2].hypot(e[3]).hi;
    let xx = p(r.i_a)
        .mul(d[0].abs().add(e[0]))
        .div(p(r.a_nom))
        .add(p(w1).add(p(r.i_in.max(r.i_out)).mul(p(w2))).div(p(r.z_nom)));
    let yy = p(r.i_t).mul(d[1].abs().add(e[1])).div(p(r.z_nom));
    (w1, w2, xx.hypot(yy).hi)
}

struct RangeWit {
    wsa: (f64, f64),
    wsb: (f64, f64),
    wia: (f64, f64),
    wib: (f64, f64),
    weh: (f64, f64, f64),
    wei: (f64, f64, f64),
}

fn range_wit(r: &RangeRec) -> RangeWit {
    let (ia, bia) = r.ia();
    let (ib, bib) = r.ib();
    RangeWit {
        wsa: sust_wit(r.sec_a, r.i_sus, r.i_t_sus, r.sa, r.bsa),
        wsb: sust_wit(r.sec_b, r.i_sus, r.i_t_sus, r.sb, r.bsb),
        wia: sust_wit(r.sec_a, r.i_sus, r.i_t_sus, ia, bia),
        wib: sust_wit(r.sec_b, r.i_sus, r.i_t_sus, ib, bib),
        weh: exp_wit(r, r.sa, r.bsa, r.sb, r.bsb),
        wei: exp_wit(r, ia, bia, ib, bib),
    }
}

/// The floating-point pre-check of `RangeG.Conds` (Lean decides it exactly): which
/// witness inequalities hold with margin, for the report.
fn range_precheck(r: &RangeRec, w: &RangeWit) -> bool {
    let sl = [w.wsa.1, w.wsb.1, w.wia.1, w.wib.1].into_iter().all(|x| x <= r.sl_ub);
    let se = [w.weh.2, w.wei.2].into_iter().all(|x| p(x).div(p(1000.0)).hi <= r.se_ub);
    let eq = if r.eq1b { AllowableRangeEquation::Eq1b } else { AllowableRangeEquation::Eq1a };
    let a = allowable(eq, r.f, r.sc, r.sh, p(r.sl_ub.max(r.floor_ub.unwrap_or(0.0)))).lo;
    let ra = [w.weh.2, w.wei.2].into_iter().all(|x| p(x).div(p(1000.0)).hi <= p(r.ratio_ub).mul(p(r.sa_lb)).lo);
    sl && se && r.sa_lb > 0.0 && r.sa_lb <= a && ra
}

fn q4(f: [f64; 4]) -> String {
    format!("⟨{}, {}, {}, {}⟩", dy(f[0]), dy(f[1]), dy(f[2]), dy(f[3]))
}

fn range_lean(r: &RangeRec, w: &RangeWit) -> String {
    let (ia, bia) = r.ia();
    let (ib, bib) = r.ib();
    let d = dy;
    let nums1 = [
        r.sec_a[0], r.sec_a[1], r.sec_a[2], r.sec_b[0], r.sec_b[1], r.sec_b[2], r.i_sus, r.i_t_sus, r.a_nom,
        r.z_nom, r.i_a, r.i_in, r.i_out, r.i_t, r.dir.0, r.dir.1, r.ka, r.kb,
    ];
    let states = [r.sa, ia, r.oa, r.sb, ib, r.ob, r.bsa, bia, r.boa, r.bsb, bib, r.bob];
    let nums2 = [w.wsa.0, w.wsa.1, w.wsb.0, w.wsb.1, w.wia.0, w.wia.1, w.wib.0, w.wib.1, w.weh.0, w.weh.1, w.weh.2, w.wei.0, w.wei.1, w.wei.2];
    format!(
        "⟨{},\n    {},\n    {}, {}, {}, {}, {}, {}, {}, {}, {},\n    {}⟩",
        nums1.iter().map(|x| d(*x)).collect::<Vec<_>>().join(", "),
        states.iter().map(|x| q4(*x)).collect::<Vec<_>>().join(", "),
        d(r.floor_ub.unwrap_or(0.0)),
        r.eq1b,
        d(r.f),
        d(r.sc),
        d(r.sh),
        d(r.sl_ub),
        d(r.se_ub),
        d(r.sa_lb),
        d(r.ratio_ub),
        nums2.iter().map(|x| d(*x)).collect::<Vec<_>>().join(", ")
    )
}

/// A transport: which end of which member's recovery, and the coefficients of `V` in `My`, `Mz`.
#[derive(Clone, Copy, Debug)]
struct Xp {
    elem: usize,
    start: bool,
    cy: f64,
    cz: f64,
}

impl Xp {
    fn lean(&self) -> String {
        format!("⟨{}, {}, {}⟩", self.start, dy(self.cy), dy(self.cz))
    }
}

/// check.rs `transport_rigid_lengths`: the ends of a rigid length carry the branch member's
/// forces at the joint (`at_start`: the branch start) across `r` by statics.
fn transport(elem: usize, start: bool, rigid: &HashMap<usize, (usize, bool, f64)>) -> Xp {
    match rigid.get(&elem) {
        None => Xp { elem, start, cy: 0.0, cz: 0.0 },
        Some(&(branch, at_start, r)) => match (at_start, start) {
            // rigid start: my = b.my_s − b.vz_s·r, mz = b.mz_s + b.vy_s·r
            (true, true) => Xp { elem: branch, start: true, cy: -r, cz: r },
            // rigid end: a copy of the branch start
            (true, false) => Xp { elem: branch, start: true, cy: 0.0, cz: 0.0 },
            // rigid start: a copy of the branch end
            (false, true) => Xp { elem: branch, start: false, cy: 0.0, cz: 0.0 },
            // rigid end: my = b.my_e + b.vz_e·r, mz = b.mz_e − b.vy_e·r
            (false, false) => Xp { elem: branch, start: false, cy: r, cz: -r },
        },
    }
}

/// Exact check of one transported link in rationals would need the Lean checker; here an
/// f64 pre-check with the exact-sum caveat (used only for the report and target choices).
fn xok_f64(d: &RecData, x: Xp, e: [f64; 4], bd: [f64; 4]) -> f64 {
    let (n, vy, vz, t, my, mz) = if x.start { (0, 1, 2, 3, 4, 5) } else { (6, 7, 8, 9, 10, 11) };
    let xf = [d.f[n], d.f[t], d.f[my] + x.cy * d.f[vz], d.f[mz] + x.cz * d.f[vy]];
    let xw = [d.w[0], d.w[3], d.w[4] + x.cy.abs() * d.w[2], d.w[5] + x.cz.abs() * d.w[1]];
    (0..4).map(|k| ((e[k] - xf[k]).abs() + xw[k]) / bd[k].max(f64::MIN_POSITIVE)).fold(0.0, f64::max)
}

enum Variant {
    Recorded,
    NegativeB0,
    WrongMember,
    WrongLoad,
    MissingEnd,
    MissingRange,
    MissingFloor,
    MissingScale,
    /// one displacement of one recovery bundle off by 1e-6 relative
    Displacement,
    /// one fixed-end force vector dropped
    DroppedFef,
    /// one recovery bundle's `w` above its end's bound
    WAboveEnd,
    /// the last end link removed
    UnlinkedEnd,
    /// the last range link removed
    UnlinkedRange,
    /// one range's expansion witness 0.1 % short
    RangeShortWitness,
    /// one range's floor below the S_L bound of a condition at the same end
    RangeFloorLowered,
    /// the rigid-length ends linked without the transport (`cy = cz = 0`)
    RigidUntransported,
    /// the rigid-length ends with the pre-2.3 bound `b_M + r·b_V` (no transport rounding)
    RigidPre23Bound,
    /// the installed state of a range linked to the held recovery
    InstalledAsHeld,
    /// the eq. (1d) scale of the tightest scaled end link (else range link) halved
    ScaleHalved,
}

#[allow(clippy::too_many_arguments)]
pub fn run(name: &str, v: &Value, recs: &[Rec], rigs: &[Rig], max_ub: f64, out: &Path, negatives: bool) {
    let tagged: Vec<Tagged> = rebuild(v);
    let index: HashMap<(&str, u64, &str, usize), usize> = tagged
        .iter()
        .enumerate()
        .map(|(i, t)| ((t.cond.as_str(), t.case, t.load.as_str(), t.data.elem), i))
        .collect();
    assert_eq!(index.len(), tagged.len(), "duplicate recovery key");
    let inv = &v["inventory"];
    let counts: BTreeMap<String, u64> = serde_json::from_value(inv["cases"].clone()).expect("case inventory");
    assert!(!counts.is_empty() && counts.values().all(|&n| n > 0));
    let condition = |c: &str| counts.keys().position(|k| k == c).expect("unlisted condition");
    let members: Vec<usize> = serde_json::from_value(inv["members"].clone()).expect("member inventory");
    let cases: Vec<_> = counts.values().copied().collect();
    let loads = v["recovery"].as_array().unwrap();
    for r in loads {
        assert_eq!(r["rigid_lengths"], loads[0]["rigid_lengths"], "inconsistent rigid table");
        assert_eq!(r["rigid_ids"], loads[0]["rigid_ids"]);
        let mut ids: Vec<_> = r["input"]["elements"].as_object().unwrap().values()
            .map(|e| e["id"].as_u64().unwrap() as usize).collect();
        ids.sort_unstable();
        assert_eq!(ids, members, "inconsistent member inventory");
        assert!(r["case"].as_u64().unwrap() < counts[r["condition_id"].as_str().unwrap()]);
    }
    assert!(tagged.iter().all(|t| t.data.b0.iter().all(|&x| x >= 0.0 && x.is_finite())), "invalid engine bound");
    let rigid: HashMap<usize, (usize, bool, f64)> = loads[0]["rigid_lengths"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| {
            (e[0].as_u64().unwrap() as usize, (e[1].as_u64().unwrap() as usize, e[2].as_bool().unwrap(), fl(&e[3])))
        })
        .collect();
    assert_eq!(rigid.len(), loads[0]["rigid_lengths"].as_array().unwrap().len());
    let ids: BTreeSet<usize> = serde_json::from_value(loads[0]["rigid_ids"].clone()).unwrap();
    assert_eq!(ids, rigid.keys().copied().collect(), "rigid inventory mismatch");
    let mut rigid_rows: Vec<_> = rigid.iter().collect();
    rigid_rows.sort_by_key(|(id,_)| **id);
    let rigids = rigid_rows.iter().map(|(id,(branch,start,r))|
        format!("⟨{id}, {branch}, {start}, {}⟩", dy(*r))).collect::<Vec<_>>().join(", ");
    let load_id = |s: &str| match s { "sus" => 0, "ope" => 1, "sus_installed" => 2, _ => panic!("unknown state") };
    let edges: Vec<String> =
        v["records"].as_array().unwrap().iter().map(|r| r["edge"].as_str().unwrap().to_owned()).collect();
    // eq. (1d) scales: (from, to, edge) → scale
    let scales: HashMap<(Option<String>, String, String), f64> = v["scales"]
        .as_array()
        .map(|a| {
            a.iter()
                .map(|s| {
                    (
                        (s["from"].as_str().map(str::to_owned), s["to"].as_str().unwrap().to_owned(), s["edge"].as_str().unwrap().to_owned()),
                        fl(&s["scale"]),
                    )
                })
                .collect()
        })
        .unwrap_or_default();
    let required: Vec<String> = serde_json::from_value(inv["scaled_edges"].clone()).expect("scale inventory");
    let mut supplied = BTreeSet::new();
    for row in v["scales"].as_array().unwrap() {
        assert!(supplied.insert(row["edge"].as_str().unwrap()), "duplicate scale");
        let ub = fl(&row["ratio_upper_bound"]);
        assert!(ub >= 0. && ub <= max_ub, "scaled contribution exceeds maximum");
        assert!(fl(&row["scale"]) > 0. && fl(&row["scale"]) <= 1.);
    }
    assert!(supplied.into_iter().eq(required.iter().map(String::as_str)), "missing or extra scale");
    let mut seen = BTreeSet::new();
    let ranges: Vec<RangeRec> = v["ranges"]
        .as_array()
        .map(|a| a.as_slice())
        .unwrap_or(&[])
        .iter()
        .map(parse_range)
        .inspect(|r| assert!(seen.insert((r.a.clone(), r.b.clone(), r.case, r.elem, r.start)), "duplicate range"))
        .collect();
    for (from, to, edge) in scales.keys() {
        let used = match from {
            None => recs.iter().zip(&edges).any(|(r,e)| e == edge && r.condition == *to),
            Some(a) => ranges.iter().any(|r| r.edge == *edge &&
                ((r.a == *a && r.b == *to) || (r.a == *to && r.b == *a))),
        };
        assert!(used, "orphan scale");
    }
    let wits: Vec<RangeWit> = ranges.iter().map(range_wit).collect();
    let pre_ok = ranges.iter().zip(&wits).filter(|(r, w)| range_precheck(r, w)).count();
    let inst_ranges = ranges.iter().filter(|r| r.ia.is_some() || r.ib.is_some()).count();
    let unfloored = ranges.iter().filter(|r| r.floor_ub.is_none()).count();

    // End links.
    let mut links: Vec<(usize, usize, usize, usize, Xp, f64)> = Vec::new();
    let (mut unlinked, mut rigid_ends, mut scaled_ends) = (0, 0, 0);
    let mut worst_link = 0.0_f64;
    for (i, r) in recs.iter().enumerate() {
        let (elem, start, case) = r.key;
        let x = transport(elem as usize, start, &rigid);
        rigid_ends += usize::from(x.elem != elem as usize);
        let at = |load: &str| index.get(&(r.condition.as_str(), case, load, x.elem)).copied();
        let sc = scales.get(&(None, r.condition.clone(), edges[i].clone())).copied().unwrap_or(1.0);
        scaled_ends += usize::from(sc != 1.0);
        let inst = if r.x.inst.is_some() { at("sus_installed") } else { at("sus") };
        match (at("sus"), inst, at("ope")) {
            (Some(s), Some(ii), Some(o)) => {
                let bs = &r.x.b_sus;
                let bo = &r.x.b_ope;
                worst_link = worst_link
                    .max(xok_f64(&tagged[s].data, x, r.x.sus, [bs.n, bs.t, bs.my, bs.mz]))
                    .max(xok_f64(&tagged[o].data, x, r.x.ope, [bo.n, bo.t, bo.my, bo.mz]));
                links.push((i, s, ii, o, x, sc));
            }
            _ => unlinked += 1,
        }
    }
    // Range links.
    // (the six recovery bundles, transport, scale, index of the range)
    let mut rlinks: Vec<([usize; 6], Xp, f64, usize)> = Vec::new();
    let mut runlinked = 0;
    let mut scaled_ranges = 0;
    for (k, r) in ranges.iter().enumerate() {
        let x = transport(r.elem as usize, r.start, &rigid);
        let at = |c: &str, load: &str| index.get(&(c, r.case.min(counts[c] - 1), load, x.elem)).copied();
        let sc = scales
            .get(&(Some(r.a.clone()), r.b.clone(), r.edge.clone()))
            .or_else(|| scales.get(&(Some(r.b.clone()), r.a.clone(), r.edge.clone())))
            .copied()
            .unwrap_or(1.0);
        scaled_ranges += usize::from(sc != 1.0);
        let ia = if r.ia.is_some() { at(&r.a, "sus_installed") } else { at(&r.a, "sus") };
        let ib = if r.ib.is_some() { at(&r.b, "sus_installed") } else { at(&r.b, "sus") };
        match (at(&r.a, "sus"), ia, at(&r.a, "ope"), at(&r.b, "sus"), ib, at(&r.b, "ope")) {
            (Some(a1), Some(a2), Some(a3), Some(b1), Some(b2), Some(b3)) => rlinks.push(([a1, a2, a3, b1, b2, b3], x, sc, k)),
            _ => runlinked += 1,
        }
    }
    println!(
        "  full: {} ends ({rigid_ends} on rigid lengths, {scaled_ends} with an eq. (1d) scale), {} linked ({unlinked} not); worst f64 link ratio (|x − transport(f)| + transport(w)) / bound = {worst_link:e}",
        recs.len(),
        links.len()
    );
    println!(
        "  full: {} ranges ({inst_ranges} with an installed state, {scaled_ranges} with an eq. (1d) scale, {unfloored} without a floor), {} linked ({runlinked} not); f64 pre-check of the range witnesses: {pre_ok}/{} hold",
        ranges.len(),
        rlinks.len(),
        ranges.len()
    );

    assert_eq!((unlinked, runlinked), (0, 0), "missing recovery link");
    let end_plan = links.iter().map(|&(i, .., sc)| {
        let r = &recs[i];
        format!("({}, ⟨{}, {}, {}⟩, {})", condition(&r.condition), r.key.0, r.key.1, r.key.2, dy(sc))
    }).collect::<Vec<_>>();
    let range_plan = rlinks.iter().map(|&(_, _, sc, k)| {
        let r = &ranges[k];
        format!("({}, {}, ⟨{}, {}, {}⟩, {})", condition(&r.a), condition(&r.b), r.elem, r.start, r.case, dy(sc))
    }).collect::<Vec<_>>();
    // Targets.
    let target = links.first().map(|l| l.1).expect("a link");
    let fef_target = (0..tagged.len()).filter(|&i| !tagged[i].data.fefs.is_empty()).max_by(|&a, &b| {
        let m = |i: usize| tagged[i].data.fefs.iter().flatten().fold(0.0_f64, |s, x| s.max(x.abs()));
        m(a).total_cmp(&m(b))
    });
    let worst_range = (0..ranges.len()).max_by(|&a, &b| ranges[a].ratio_ub.total_cmp(&ranges[b].ratio_ub));
    // a range with a recorded end at the same key (the floor check has something to bind)
    let floor_target =
        (0..ranges.len()).find(|&k| recs.iter().any(|o| o.key == (ranges[k].elem, ranges[k].start, ranges[k].case)));
    let inst_target = rlinks.iter().position(|(ix, ..)| ix[1] != ix[0]);
    // the scaled link with the least slack
    let scale_target = links
        .iter()
        .enumerate()
        .filter(|(_, l)| l.5 != 1.0)
        .max_by(|a, b| (recs[a.1 .0].ratio_ub / a.1 .5).total_cmp(&(recs[b.1 .0].ratio_ub / b.1 .5)))
        .map(|(k, _)| k);
    // without a scaled end, the scaled range link with the least slack
    let rscale_target = rlinks
        .iter()
        .enumerate()
        .filter(|(_, l)| l.2 != 1.0)
        .max_by(|a, b| (ranges[a.1 .3].ratio_ub / a.1 .2).total_cmp(&(ranges[b.1 .3].ratio_ub / b.1 .2)))
        .map(|(k, _)| k);

    let mut variants = vec![(Variant::Recorded, "_full", true)];
    if name == "tee_two_conditions" {
        variants.extend([
            (Variant::NegativeB0, "_full_negative_b0", false),
            (Variant::WrongMember, "_full_wrong_member", false),
            (Variant::WrongLoad, "_full_wrong_load", false),
            (Variant::MissingEnd, "_full_missing_end", false),
            (Variant::MissingRange, "_full_missing_range", false),
            (Variant::MissingFloor, "_full_missing_floor", false),
            (Variant::MissingScale, "_full_missing_scale", false),
        ]);
    }
    if negatives {
        variants.push((Variant::Displacement, "_full_tampered_displacement", false));
        if fef_target.is_some() {
            variants.push((Variant::DroppedFef, "_full_dropped_fef", false));
        }
        variants.push((Variant::WAboveEnd, "_full_w_above_end_bound", false));
        variants.push((Variant::UnlinkedEnd, "_full_unlinked_end", false));
        if !rlinks.is_empty() {
            variants.push((Variant::UnlinkedRange, "_full_unlinked_range", false));
            variants.push((Variant::RangeShortWitness, "_full_range_short_witness", false));
        }
        if floor_target.is_some() {
            variants.push((Variant::RangeFloorLowered, "_full_range_floor_lowered", false));
        }
        if rigid_ends > 0 {
            variants.push((Variant::RigidUntransported, "_full_rigid_untransported", false));
            variants.push((Variant::RigidPre23Bound, "_full_rigid_pre23_bound", false));
        }
        if inst_target.is_some() {
            variants.push((Variant::InstalledAsHeld, "_full_installed_as_held", false));
        }
        if scale_target.is_some() || rscale_target.is_some() {
            variants.push((Variant::ScaleHalved, "_full_scale_halved", false));
        }
    }
    for (variant, suffix, ok) in variants {
        let mname = format!("{name}{suffix}");
        let mut datas: Vec<RecData> = tagged.iter().map(|t| t.data.clone()).collect();
        let mut lk = links.clone();
        let mut rl = rlinks.clone();
        let mut rgs = ranges.clone();
        let mut rws: Vec<RangeWit> = ranges.iter().map(range_wit).collect();
        let mut recs_v: Vec<Rec> = recs.to_vec();
        let mut rigs_v: Vec<Option<Rig>> = recs.iter().map(|_| None).collect();
        let mut origins: Vec<_> = tagged.iter().map(|t|
            format!("({}, {}, {})", condition(&t.cond), t.case, load_id(&t.load))).collect();
        let mut ep = end_plan.clone();
        let mut rp = range_plan.clone();
        match variant {
            Variant::NegativeB0 => datas[target].b0[0] = -1.,
            Variant::WrongMember => datas[target].elem += 10000,
            Variant::WrongLoad => origins[target] = origins[links[0].3].clone(),
            Variant::MissingEnd => { recs_v.pop(); lk.pop(); ep.pop(); }
            Variant::MissingRange => { rgs.pop(); rl.pop(); rp.pop(); }
            Variant::MissingFloor => recs_v[0].x.floor_ub = None,
            Variant::MissingScale => lk[scale_target.unwrap()].5 = 1.,
            Variant::Recorded => {}
            Variant::Displacement => {
                let d = &mut datas[target];
                let j = (0..12).max_by(|&a, &b| d.u[a].abs().total_cmp(&d.u[b].abs())).unwrap();
                d.u[j] *= 1.0 + 1e-6;
            }
            Variant::DroppedFef => {
                let d = &mut datas[fef_target.unwrap()];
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
            Variant::UnlinkedEnd => {
                lk.pop();
            }
            Variant::UnlinkedRange => {
                rl.pop();
            }
            Variant::RangeShortWitness => {
                let k = worst_range.unwrap();
                rws[k].weh.2 *= 0.999;
            }
            Variant::RangeFloorLowered => {
                let k = floor_target.unwrap();
                let r = &rgs[k];
                let other = recs
                    .iter()
                    .filter(|o| o.key == (r.elem, r.start, r.case))
                    .map(|o| o.sl_ub)
                    .fold(0.0, f64::max);
                rgs[k].floor_ub = Some(other.next_down());
            }
            Variant::RigidUntransported => {
                for l in lk.iter_mut() {
                    if l.4.cy != 0.0 {
                        l.4.cy = 0.0;
                        l.4.cz = 0.0;
                    }
                }
            }
            Variant::RigidPre23Bound => {
                for l in &lk {
                    if l.4.elem == recs[l.0].key.0 as usize {
                        continue;
                    }
                    let r = rigid[&(recs[l.0].key.0 as usize)].2;
                    let x = &mut recs_v[l.0].x;
                    let pre = |b: &mut dedaliano_engine::certify::forces::ForceBound3D, w: &[f64; 6]| {
                        b.my = w[4] + r * w[2];
                        b.mz = w[5] + r * w[1];
                    };
                    pre(&mut x.b_sus, &tagged[l.1].data.w);
                    pre(&mut x.b_ope, &tagged[l.3].data.w);
                    if let Some(b) = x.b_inst.as_mut() {
                        pre(b, &tagged[l.2].data.w);
                    }
                    rigs_v[l.0] = Some(crate::rigorous::rigorous(x));
                }
            }
            Variant::InstalledAsHeld => {
                let k = inst_target.unwrap();
                rl[k].0[1] = rl[k].0[0];
                rl[k].0[4] = rl[k].0[3];
            }
            Variant::ScaleHalved => match scale_target {
                Some(k) => lk[k].5 *= 0.5,
                None => rl[rscale_target.unwrap()].2 *= 0.5,
            },
        }
        let mut s = String::new();
        writeln!(s, "-- Generated by f64-bridge model (Formal 2.3) from records Piping emitted. Do not edit.").unwrap();
        writeln!(s, "import PipingCertRange\nopen PipingCert\n").unwrap();
        let mut pool = MatPool::default();
        let mut body = String::new();
        let mut ends = Vec::new();
        for (i, (r, rig)) in recs_v.iter().zip(rigs).enumerate() {
            let en = format!("{mname}_e{i}");
            let rig = rigs_v[i].as_ref().unwrap_or(rig);
            writeln!(body, "def {en} : Bundle where\n{}", end_bundle_lean(r, rig)).unwrap();
            ends.push(format!("⟨⟨{}, {}, {}⟩, {}, {en}⟩", r.key.0, r.key.1, r.key.2, r.x.floor_ub.is_some()));
        }
        let mut qs = Vec::new();
        for (k, (r, w)) in rgs.iter().zip(&rws).enumerate() {
            let qn = format!("{mname}_q{k}");
            writeln!(body, "def {qn} : Range := {}\n", range_lean(r, w)).unwrap();
            qs.push(format!("⟨⟨{}, {}, {}⟩, {qn}⟩", r.elem, r.start, r.case));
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
        writeln!(s, "def {mname}_ranges : List RangeEnd := [\n  {}]\n", qs.join(",\n  ")).unwrap();
        let lks: Vec<String> =
            lk.iter().map(|(e, a, b, c, x, sc)| format!("⟨{e}, {a}, {b}, {c}, {}, {}⟩", x.lean(), dy(*sc))).collect();
        let rls: Vec<String> = rl
            .iter()
            .map(|(ix, x, sc, k)| {
                format!("⟨{k}, {}, {}, {}, {}, {}, {}, {}, {}⟩", ix[0], ix[1], ix[2], ix[3], ix[4], ix[5], x.lean(), dy(*sc))
            })
            .collect();
        writeln!(
            s,
            "/-- {} ends and {} range ends of `{name}`, {} recovery bundles. -/\ndef {mname} : FullModel where\n  m := ⟨[\n    {}],\n    {}⟩\n  recs := {mname}_recs\n  links := [\n    {}]\n  ranges := {mname}_ranges\n  rlinks := [\n    {}]\n",
            recs.len(),
            rgs.len(),
            datas.len(),
            ends.join(",\n    "),
            dy(max_ub),
            lks.join(",\n    "),
            rls.join(",\n    ")
        )
        .unwrap();
        writeln!(s, "  origins := [{}]\n  rigids := [{rigids}]\n  cases := {cases:?}\n  members := {members:?}\n  endPlan := [{}]\n  rangePlan := [{}]\n", origins.join(", "), ep.join(", "), rp.join(", ")).unwrap();
        if ok {
            writeln!(s, "/-- By `FullModel.end_sound`, `range_sound`, `range_floor_sound` and `covers`: every end's exact ratio (divided by its eq. (1d) scale) and every range's exact ratio (with S_A scaled), at the exact transported forces of any displacements within the engine's guarantee, is at most `max_ub`. -/").unwrap();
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

#[cfg(test)]
mod tests {
    use super::{transport, xok_f64};
    use crate::recovery_model::RecData;
    use std::collections::HashMap;

    /// The four ends of a rigid length, against `transport_rigid_lengths`: which branch end,
    /// and `My = My_b + cy·Vz_b`, `Mz = Mz_b + cz·Vy_b`.
    #[test]
    fn transport_matches_transport_rigid_lengths() {
        let rigid = HashMap::from([(7, (3, true, 0.25)), (8, (4, false, 0.5))]);
        let t = |e, s| {
            let x = transport(e, s, &rigid);
            (x.elem, x.start, x.cy, x.cz)
        };
        assert_eq!(t(1, true), (1, true, 0.0, 0.0));
        assert_eq!(t(7, true), (3, true, -0.25, 0.25));
        assert_eq!(t(7, false), (3, true, 0.0, 0.0));
        assert_eq!(t(8, true), (4, false, 0.0, 0.0));
        assert_eq!(t(8, false), (4, false, 0.5, -0.5));
        // the rigid start of 7, as check.rs computes it: my_s − vz_s·r, mz_s + vy_s·r
        let mut f = [0.0; 12];
        (f[1], f[2], f[4], f[5]) = (2.0, 3.0, 10.0, 20.0);
        let d = RecData { elem: 3, k: vec![], t: vec![], u: [0.0; 12], fefs: vec![], f, b0: [0.0; 6], w: [0.0; 6] };
        let e = [0.0, 0.0, 10.0 - 3.0 * 0.25, 20.0 + 2.0 * 0.25];
        assert_eq!(xok_f64(&d, transport(7, true, &rigid), e, [1.0; 4]), 0.0);
    }
}
