//! `f64-bridge model`: turns the records Piping emitted itself (feature `formal-bundle`,
//! `crates/piping-stress/tests/formal_bundles.rs`) into a Lean `Model` (PipingCertModel.lean).
//!
//! Each record is first replayed through the drift-checked copy (`production::trace`); the
//! replay must reproduce the recorded `sl_ub`, `se_ub`, `sa_lb` and ratio bit for bit, so the
//! copy and the real code agree on every end of the model. The bundle then carries the
//! recorded numbers, and witnesses from the interval evaluation (`rigorous`).

use crate::lean_export::{bundle_fields, dy};
use crate::production::{trace, AllowableRangeEquation, EdgeSection, EndInput, ExpansionSifs};
use crate::rigorous;
use dedaliano_engine::certify::forces::ForceBound3D;
use serde_json::Value;
use std::fmt::Write;
use std::fs;
use std::path::Path;

fn f(v: &Value) -> f64 {
    v.as_f64().unwrap_or_else(|| panic!("not a finite number: {v}"))
}
fn arr4(v: &Value) -> [f64; 4] {
    let a = v.as_array().expect("array");
    [f(&a[0]), f(&a[1]), f(&a[2]), f(&a[3])]
}
fn opt4(v: &Value) -> Option<[f64; 4]> {
    (!v.is_null()).then(|| arr4(v))
}
fn bound(b: [f64; 4]) -> ForceBound3D {
    ForceBound3D { element_id: 0, n: b[0], vy: 0.0, vz: 0.0, t: b[1], my: b[2], mz: b[3], bimoment: 0.0 }
}

#[derive(Clone)]
pub struct Rec {
    pub x: EndInput,
    pub condition: String,
    pub key: (u64, bool, u64),
    pub sl_ub: f64,
    pub se_ub: f64,
    pub sa_lb: f64,
    pub ratio_ub: f64,
}

fn parse(r: &Value) -> Rec {
    let in_plane = (!r["in_plane"].is_null()).then(|| {
        let a = r["in_plane"].as_array().unwrap();
        [f(&a[0]), f(&a[1])]
    });
    let x = EndInput {
        sec: EdgeSection {
            a_nom: f(&r["a_nom"]),
            z_nom: f(&r["z_nom"]),
            a_corr: f(&r["a_corr"]),
            z_corr: f(&r["z_corr"]),
            thrust_kn: f(&r["thrust_kn"]),
        },
        sif: ExpansionSifs {
            i_in: f(&r["i_in"]),
            i_out: f(&r["i_out"]),
            i_t: f(&r["i_t"]),
            i_a: f(&r["i_a"]),
            in_plane,
            is_bend: in_plane.is_some(),
        },
        i_sus: f(&r["i_sus"]),
        i_t_sus: f(&r["i_t_sus"]),
        displacement_scale: f(&r["displacement_scale"]),
        sus: arr4(&r["sus"]),
        ope: arr4(&r["ope"]),
        inst: opt4(&r["inst"]),
        b_sus: bound(arr4(&r["b_sus"])),
        b_ope: bound(arr4(&r["b_ope"])),
        b_inst: opt4(&r["b_inst"]).map(bound),
        floor_ub: r["floor_ub"].as_f64(),
        eq: if r["eq1b"].as_bool().unwrap() { AllowableRangeEquation::Eq1b } else { AllowableRangeEquation::Eq1a },
        f_cycle: f(&r["f"]),
        sc_cycle: f(&r["sc"]),
        sh_cycle: f(&r["sh_a"]),
        sh: f(&r["sh"]),
    };
    Rec {
        x,
        condition: r["condition_id"].as_str().unwrap().to_owned(),
        key: (r["element"].as_u64().unwrap(), r["start"].as_bool().unwrap(), r["case"].as_u64().unwrap()),
        sl_ub: f(&r["sl_ub"]),
        se_ub: f(&r["se_ub"]),
        sa_lb: f(&r["sa_lb"]),
        ratio_ub: f(&r["ratio_ub"]),
    }
}

/// A variant of the model, as written to Lean.
pub enum Variant {
    /// as recorded: must be accepted
    Recorded,
    /// `max_ub` one ulp below the largest end ratio: must be rejected
    MaxBelowEnd,
    /// one floored end's `floor_ub` below another condition's `sl_ub` at the same end
    FloorBelowOtherCondition,
    /// one end's expansion witness 0.1 % short
    ShortWitness,
}

pub fn run(json: &Path, out: &Path) {
    let v: Value = serde_json::from_str(&fs::read_to_string(json).unwrap()).unwrap();
    let name = v["model"].as_str().unwrap().to_owned();
    if v.get("inventory").is_some() {
        for field in ["records", "ranges", "recovery", "scales"] {
            assert!(v[field].is_array(), "missing full model field {field}");
        }
    }
    let max_ub = f(&v["max_ratio_upper_bound"]);
    let recs: Vec<Rec> = v["records"].as_array().unwrap().iter().map(parse).collect();
    // The copy reproduces every recorded value bit for bit.
    let mut mismatches = 0;
    for r in &recs {
        let t = trace(&r.x);
        for (a, b) in [(t.sl_ub, r.sl_ub), (t.se_ub, r.se_ub), (t.sa_lb, r.sa_lb), (t.ratio, r.ratio_ub)] {
            if a.to_bits() != b.to_bits() {
                mismatches += 1;
            }
        }
    }
    let conditions: std::collections::BTreeSet<&str> = recs.iter().map(|r| r.condition.as_str()).collect();
    let floored = recs.iter().filter(|r| r.x.floor_ub.is_some()).count();
    let bends = recs.iter().filter(|r| r.x.sif.in_plane.is_some()).count();
    let nonunit = recs
        .iter()
        .filter_map(|r| r.x.sif.in_plane)
        // Exactly unit iff one component is 0 and the other ±1: a dyadic a² + b² = 1 with
        // both nonzero would need odd p² + q² = 4^k (p, q the odd mantissas), impossible mod 4.
        .filter(|[a, b]| !((*a == 0.0 && b.abs() == 1.0) || (*b == 0.0 && a.abs() == 1.0)))
        .count();
    println!(
        "model {name}: {} ends, {} conditions, {floored} with an S_L floor, {bends} bend ends ({nonunit} with a direction not exactly unit), max_ratio_upper_bound {max_ub:e}",
        recs.len(),
        conditions.len()
    );
    println!("  copy vs real code: {mismatches} bitwise mismatches over {} values", 4 * recs.len());
    assert_eq!(mismatches, 0, "the drift-checked copy does not reproduce the real code");
    // How much the Formal 2.1 fixes moved each end's bound (same inputs through the frozen
    // pre-2.1 block): never down, and by a few ulps up.
    let (mut lo, mut hi, mut below) = (f64::INFINITY, 0.0_f64, 0usize);
    for r in &recs {
        let old = crate::legacy::trace(&crate::legacy::from_production(&r.x)).ratio;
        let rel = r.ratio_ub / old - 1.0;
        lo = lo.min(rel);
        hi = hi.max(rel);
        below += usize::from(r.ratio_ub < old);
    }
    println!("  current vs pre-2.1 block on the same inputs: relative change in [{lo:e}, {hi:e}], {below} ends lower");

    fs::create_dir_all(out).unwrap();
    let rigs: Vec<_> = recs.iter().map(|r| rigorous::rigorous(&r.x)).collect();
    let worst = recs.iter().map(|r| r.ratio_ub).fold(0.0, f64::max);
    for (variant, suffix, expect_ok) in [
        (Variant::Recorded, "", true),
        (Variant::MaxBelowEnd, "_tampered_max", false),
        (Variant::FloorBelowOtherCondition, "_tampered_floor", false),
        (Variant::ShortWitness, "_tampered_witness", false),
    ] {
        if matches!(variant, Variant::FloorBelowOtherCondition) && floored == 0 {
            continue; // no end took a floor: nothing to tamper with
        }
        let mname = format!("{name}{suffix}");
        let mut s = String::new();
        writeln!(s, "-- Generated by f64-bridge model from records Piping emitted (feature formal-bundle). Do not edit.").unwrap();
        writeln!(s, "import PipingCertModel\nopen PipingCert\n").unwrap();
        // Which end to tamper with: the floored end whose floor is closest to another
        // condition's sl_ub (for the floor), the worst end (for the witness).
        let floor_target = recs
            .iter()
            .enumerate()
            .filter(|(_, r)| r.x.floor_ub.is_some())
            .max_by(|a, b| a.1.sl_ub.total_cmp(&b.1.sl_ub))
            .map(|(i, _)| i);
        let worst_i = recs.iter().position(|r| r.ratio_ub == worst).unwrap();
        let mut names = Vec::new();
        for (i, (r, rig)) in recs.iter().zip(&rigs).enumerate() {
            let en = format!("{mname}_e{i}");
            let mut x = r.x.clone();
            if matches!(variant, Variant::FloorBelowOtherCondition) && Some(i) == floor_target {
                // strictly below the largest sl_ub of the same key
                let other = recs.iter().filter(|o| o.key == r.key).map(|o| o.sl_ub).fold(0.0, f64::max);
                x.floor_ub = Some(other.next_down());
            }
            let we_h3 = if matches!(variant, Variant::ShortWitness) && i == worst_i { rig.eh.w3 * 0.999 } else { rig.eh.w3 };
            let fields = bundle_fields(
                &x,
                rig,
                rigorous::direction(&x),
                &x.b_sus,
                (r.sl_ub, r.se_ub, r.sa_lb, r.ratio_ub),
                we_h3,
            );
            writeln!(s, "def {en} : Bundle where").unwrap();
            for (k, val) in fields {
                writeln!(s, "  {k} := {val}").unwrap();
            }
            writeln!(s).unwrap();
            names.push(format!(
                "⟨⟨{}, {}, {}⟩, {}, {en}⟩",
                r.key.0,
                r.key.1,
                r.key.2,
                x.floor_ub.is_some()
            ));
        }
        let m_ub = if matches!(variant, Variant::MaxBelowEnd) { worst.next_down() } else { max_ub };
        writeln!(s, "/-- {} ends of model `{name}`; `max_ub` is the certificate's `max_ratio_upper_bound`. -/", recs.len()).unwrap();
        writeln!(s, "def {mname} : Model where\n  ends := [\n    {}]\n  max_ub := {}\n", names.join(",\n    "), dy(m_ub)).unwrap();
        if expect_ok {
            writeln!(s, "/-- By `model_sound` / `model_sound_floored`: every exact ratio is at most `max_ub`. -/").unwrap();
            writeln!(s, "theorem {mname}_accepted : {mname}.check = true := by decide +kernel").unwrap();
            writeln!(s, "#print axioms {mname}_accepted").unwrap();
        } else {
            writeln!(s, "theorem {mname}_rejected : {mname}.check = false := by decide +kernel").unwrap();
            writeln!(s, "#print axioms {mname}_rejected").unwrap();
        }
        fs::write(out.join(format!("{mname}.lean")), s).unwrap();
        append_manifest(out, &mname, if expect_ok { "accept" } else { "reject" });
    }
    if v.get("recovery").is_some() {
        if v.get("ranges").is_some() {
            // Formal 2.3: transported links, ranges and eq. (1d) scales. The negative variants
            // run on the two models built for 2.3 (rigid length; installed state).
            let negatives = matches!(name.as_str(), "tee_two_conditions" | "rests_two_conditions");
            crate::full::run(&name, &v, &recs, &rigs, max_ub, out, negatives);
        } else {
            crate::linked::run(&name, &v, &recs, &rigs, max_ub, out);
        }
    }
}

pub fn append_manifest(out: &Path, name: &str, verdict: &str) {
    let mut manifest = fs::read_to_string(out.join("MANIFEST")).unwrap_or_default();
    manifest.push_str(&format!("{name} {verdict}\n"));
    fs::write(out.join("MANIFEST"), manifest).unwrap();
}

/// The `Bundle` literal of a recorded end, as the recorded model variant writes it.
pub fn end_bundle_lean(r: &Rec, rig: &rigorous::Rig) -> String {
    let fields =
        bundle_fields(&r.x, rig, rigorous::direction(&r.x), &r.x.b_sus, (r.sl_ub, r.se_ub, r.sa_lb, r.ratio_ub), rig.eh.w3);
    let mut s = String::new();
    for (k, val) in fields {
        writeln!(s, "  {k} := {val}").unwrap();
    }
    s
}
