/-
# Soundness of Piping's certified code-ratio upper bound (ASME B31.3), over ℝ

Transcribes, in real arithmetic, the steps that turn Stabileo's certified member-force
bounds into `EdgeStressResult::governing_ratio_upper_bound` /
`StressCertificate::max_ratio_upper_bound` in `crates/piping-stress`:

* `EdgeSection::longitudinal` / `sustained`          check.rs:481-498   (B31.3 eq. (23a))
* `EdgeSection::expansion`                           check.rs:502-520   (eqs. (17), (18))
* `edge_section` (corroded A, Z)                     check.rs:526-556
* `allowable_displacement_range_mpa`                 b31j.rs:87-91      (eqs. (1a), (1b))
* `StressOptions::allowable_range`                   lib.rs:165-175
* the per-end bound and the max over ends            check.rs:744-945
* `case_sustained_stress` (S_L floor bounds)         check.rs:280-333

What this file proves: if the exact member end forces lie within the engine's force bounds,
then the exact B31.3 ratios `S_L/S_h` and `S_E/S_A` (the same formulas evaluated in ℝ at
the exact forces) are at most the bound Piping reports, read as a real-arithmetic
computation. See README.md for hypotheses, what is not proved, and how to run it.
-/
import Mathlib

namespace PipingCert

open Real

/-! ## 1. `hypot` and elementary lemmas -/

/-- `f64::hypot`, over ℝ. -/
noncomputable def hypot (x y : ℝ) : ℝ := √(x ^ 2 + y ^ 2)

lemma hypot_nonneg (x y : ℝ) : 0 ≤ hypot x y := Real.sqrt_nonneg _

lemma sq_le_of_abs_le {x x' : ℝ} (h : |x| ≤ x') : x ^ 2 ≤ x' ^ 2 := by
  have h0 : 0 ≤ |x| := abs_nonneg x
  have : |x| ^ 2 ≤ x' ^ 2 := by nlinarith
  simpa [sq_abs] using this

lemma hypot_mono_abs {x x' y y' : ℝ} (hx : |x| ≤ x') (hy : |y| ≤ y') :
    hypot x y ≤ hypot x' y' := by
  unfold hypot
  apply Real.sqrt_le_sqrt
  linarith [sq_le_of_abs_le hx, sq_le_of_abs_le hy]

/-- Minkowski in ℝ²: `hypot (a+c) (b+d) ≤ hypot a b + hypot c d`. -/
lemma hypot_add_le (a b c d : ℝ) :
    hypot (a + c) (b + d) ≤ hypot a b + hypot c d := by
  unfold hypot
  set P := a ^ 2 + b ^ 2 with hP
  set Q := c ^ 2 + d ^ 2 with hQ
  have hP0 : 0 ≤ P := by positivity
  have hQ0 : 0 ≤ Q := by positivity
  have sP : (√P) ^ 2 = P := Real.sq_sqrt hP0
  have sQ : (√Q) ^ 2 = Q := Real.sq_sqrt hQ0
  have nP : 0 ≤ √P := Real.sqrt_nonneg _
  have nQ : 0 ≤ √Q := Real.sqrt_nonneg _
  have cs_sq : (a * c + b * d) ^ 2 ≤ (√P * √Q) ^ 2 := by
    rw [mul_pow, sP, sQ, hP, hQ]
    nlinarith [sq_nonneg (a * d - b * c)]
  have cs : a * c + b * d ≤ √P * √Q := by
    have hs : 0 ≤ √P * √Q := mul_nonneg nP nQ
    nlinarith [sq_nonneg (a * c + b * d - √P * √Q), sq_nonneg (a * c + b * d + √P * √Q)]
  have key : (a + c) ^ 2 + (b + d) ^ 2 ≤ (√P + √Q) ^ 2 := by
    have : (√P + √Q) ^ 2 = P + Q + 2 * (√P * √Q) := by rw [add_sq, sP, sQ]; ring
    rw [this, hP, hQ]; nlinarith [cs]
  calc √((a + c) ^ 2 + (b + d) ^ 2) ≤ √((√P + √Q) ^ 2) := Real.sqrt_le_sqrt key
    _ = √P + √Q := Real.sqrt_sq (add_nonneg nP nQ)

/-- `hypot (i x) (j y) ≤ max i j · hypot x y` for nonnegative factors. -/
lemma hypot_scale_le {i j : ℝ} (hi : 0 ≤ i) (hj : 0 ≤ j) (x y : ℝ) :
    hypot (i * x) (j * y) ≤ max i j * hypot x y := by
  unfold hypot
  have hm : 0 ≤ max i j := le_trans hi (le_max_left _ _)
  rw [← Real.sqrt_sq hm, ← Real.sqrt_mul (sq_nonneg _)]
  apply Real.sqrt_le_sqrt
  have h1 : i ^ 2 ≤ (max i j) ^ 2 := by
    have := le_max_left i j; nlinarith
  have h2 : j ^ 2 ≤ (max i j) ^ 2 := by
    have := le_max_right i j; nlinarith
  nlinarith [mul_le_mul_of_nonneg_right h1 (sq_nonneg x),
             mul_le_mul_of_nonneg_right h2 (sq_nonneg y)]

lemma le_mul_one_add {x ρ : ℝ} (hx : 0 ≤ x) (hρ : 0 ≤ ρ) : x ≤ x * (1 + ρ) := by
  nlinarith

/-- Difference of two enclosed quantities: the error of `o − s` is at most `bs + bo`. -/
lemma abs_sub_sub_le {s s' o o' bs bo : ℝ} (hs : |s' - s| ≤ bs) (ho : |o' - o| ≤ bo) :
    |(o' - s') - (o - s)| ≤ bs + bo := by
  have h1 := abs_le.mp hs
  have h2 := abs_le.mp ho
  rw [abs_le]; constructor <;> linarith [h1.1, h1.2, h2.1, h2.2]

/-! ## 2. Hypotheses the code must supply, proved from the code's own guards -/

/-- `in_plane` is normalized in check.rs:505-507 (`ny/len, nz/len`). Over ℝ the result is a
unit vector whenever `len > 0`. (`len = 0` would give NaN in f64; not excluded here.) -/
lemma normalized_unit (a b : ℝ) (h : 0 < hypot a b) :
    (a / hypot a b) ^ 2 + (b / hypot a b) ^ 2 = 1 := by
  have hs : hypot a b ^ 2 = a ^ 2 + b ^ 2 := by unfold hypot; exact Real.sq_sqrt (by positivity)
  rw [div_pow, div_pow, ← add_div, ← hs]
  exact div_self (ne_of_gt (pow_pos h 2))

/-- `edge_section` (check.rs:544-555): its guard `t_corr > 1e-6 ∧ 2·t_corr < od` makes the
corroded area and section modulus strictly positive (for a positive casing factor). -/
theorem corroded_section_pos {od t cf : ℝ} (ht : 1e-6 < t) (h2 : 2 * t < od) (hcf : 0 < cf) :
    0 < 0.25 * π * (od * od - (od - 2 * t) * (od - 2 * t)) * cf ∧
    0 < (π / 32) * (od ^ 4 - (od - 2 * t) ^ 4) / od * cf := by
  set id := od - 2 * t with hid_def
  have hid : 0 < id := by rw [hid_def]; linarith
  have hlt : id < od := by rw [hid_def]; linarith
  have hod : 0 < od := by linarith
  have hpi := Real.pi_pos
  have h2' : 0 < od * od - id * id := by nlinarith
  have h4 : 0 < od ^ 4 - id ^ 4 := by
    have e : od ^ 4 - id ^ 4 = (od * od - id * id) * (od * od + id * id) := by ring
    rw [e]; exact mul_pos h2' (by positivity)
  refine ⟨mul_pos (mul_pos (by positivity) h2') hcf, ?_⟩
  exact mul_pos (div_pos (mul_pos (by positivity) h4) hod) hcf

/-- `sustained_index` and `i_t_sus` (lib.rs:184-190, check.rs:315) are at least 1. -/
lemma sustained_indices_ge_one (i it : ℝ) (bend_is_sif : Bool) :
    1 ≤ (if bend_is_sif then max i 1 else max (0.75 * i) 1) ∧ 1 ≤ max (0.75 * it) 1 := by
  refine ⟨?_, le_max_right _ _⟩
  cases bend_is_sif <;> simp

/-! ## 3. Sustained longitudinal stress S_L (check.rs:481-498) -/

/-- `EdgeSection::longitudinal`: `√((S_a + S_b)² + (2·S_t)²)`, MPa, forces in kN, kN·m. -/
noncomputable def longitudinal (a z fa mt my mz i it : ℝ) : ℝ :=
  hypot (fa / a / 1000 + i * hypot my mz / z / 1000) (2 * (it * |mt| / (2 * z) / 1000))

/-- `EdgeSection::sustained`: `F_a = |n + P·A_f|`. -/
noncomputable def sustained (a z thrust n mt my mz i it : ℝ) : ℝ :=
  longitudinal a z |n + thrust| mt my mz i it

lemma longitudinal_mono {a z fa fa' mt mt' my mz my' mz' i it : ℝ}
    (ha : 0 < a) (hz : 0 < z) (hi : 0 ≤ i) (hit : 0 ≤ it)
    (hfa0 : 0 ≤ fa) (hfa : fa ≤ fa') (hmt : |mt| ≤ |mt'|)
    (hb : hypot my mz ≤ hypot my' mz') :
    longitudinal a z fa mt my mz i it ≤ longitudinal a z fa' mt' my' mz' i it := by
  unfold longitudinal
  have hsb0 : 0 ≤ i * hypot my mz / z / 1000 := by
    have := hypot_nonneg my mz; positivity
  have hst0 : 0 ≤ 2 * (it * |mt| / (2 * z) / 1000) := by positivity
  apply hypot_mono_abs
  · rw [abs_of_nonneg (by positivity)]
    gcongr
  · rw [abs_of_nonneg hst0]
    gcongr

/-- **S_L upper bound.** `ub_of` in check.rs:318-320 and the `sl_ub` of check.rs:866-873:
evaluating `sustained` at `|force| + bound` bounds the exact sustained stress. -/
theorem sustained_upper_bound {a z thrust i it : ℝ}
    (ha : 0 < a) (hz : 0 < z) (hT : 0 ≤ thrust) (hi : 0 ≤ i) (hit : 0 ≤ it)
    {n mt my mz n' mt' my' mz' bn bt bmy bmz : ℝ}
    (h0 : |n' - n| ≤ bn) (h1 : |mt' - mt| ≤ bt) (h2 : |my' - my| ≤ bmy) (h3 : |mz' - mz| ≤ bmz) :
    sustained a z thrust n' mt' my' mz' i it
      ≤ sustained a z thrust (|n| + bn) (|mt| + bt) (|my| + bmy) (|mz| + bmz) i it := by
  unfold sustained
  have bn0 : 0 ≤ bn := le_trans (abs_nonneg _) h0
  have bt0 : 0 ≤ bt := le_trans (abs_nonneg _) h1
  have hn : |n'| ≤ |n| + bn := by have := abs_sub_abs_le_abs_sub n' n; linarith
  have hmt : |mt'| ≤ |mt| + bt := by have := abs_sub_abs_le_abs_sub mt' mt; linarith
  have hmy : |my'| ≤ |my| + bmy := by have := abs_sub_abs_le_abs_sub my' my; linarith
  have hmz : |mz'| ≤ |mz| + bmz := by have := abs_sub_abs_le_abs_sub mz' mz; linarith
  apply longitudinal_mono ha hz hi hit (abs_nonneg _)
  · rw [abs_of_nonneg (by positivity : 0 ≤ |n| + bn + thrust)]
    calc |n' + thrust| ≤ |n'| + |thrust| := abs_add_le _ _
      _ = |n'| + thrust := by rw [abs_of_nonneg hT]
      _ ≤ |n| + bn + thrust := by linarith
  · rw [abs_of_nonneg (by positivity : 0 ≤ |mt| + bt)]; exact hmt
  · exact hypot_mono_abs hmy hmz

/-! ## 4. Expansion stress range S_E (check.rs:502-520) -/

/-- Data `EdgeSection::expansion` reads. `(ny, nz)` is the normalized in-plane direction;
the straight-member branch (`None`) is `(1, 0)`. -/
structure Sec where
  a_nom : ℝ
  z_nom : ℝ
  i_a : ℝ
  i_in : ℝ
  i_out : ℝ
  i_t : ℝ
  ny : ℝ
  nz : ℝ

/-- `EdgeSection::expansion` over ℝ, `error = (e0, e1, e2, e3)`. -/
noncomputable def expansion (s : Sec) (n mt my mz e0 e1 e2 e3 : ℝ) : ℝ :=
  let mi := s.ny * my + s.nz * mz
  let mo := -s.nz * my + s.ny * mz
  let s_a := s.i_a * (|n| + e0) / s.a_nom
  let bending_error := max s.i_in s.i_out * hypot e2 e3
  let s_b := (hypot (s.i_in * mi) (s.i_out * mo) + bending_error) / s.z_nom
  let two_s_t := s.i_t * (|mt| + e1) / s.z_nom
  hypot (s_a + s_b) two_s_t / 1000

/-- Hypotheses on the expansion data. -/
structure Sec.Ok (s : Sec) : Prop where
  a_pos : 0 < s.a_nom
  z_pos : 0 < s.z_nom
  i_a : 0 ≤ s.i_a
  i_in : 0 ≤ s.i_in
  i_out : 0 ≤ s.i_out
  i_t : 0 ≤ s.i_t
  unit : s.ny ^ 2 + s.nz ^ 2 = 1

lemma expansion_nonneg (s : Sec) (n mt my mz e0 e1 e2 e3 : ℝ) :
    0 ≤ expansion s n mt my mz e0 e1 e2 e3 := by
  unfold expansion; exact div_nonneg (hypot_nonneg _ _) (by norm_num)

/-- **Soundness of the expansion-stress bound** (the prototype's first theorem). -/
theorem expansion_upper_bound (s : Sec) (hs : s.Ok)
    {n mt my mz n' mt' my' mz' e0 e1 e2 e3 : ℝ}
    (h0 : |n' - n| ≤ e0) (h1 : |mt' - mt| ≤ e1)
    (h2 : |my' - my| ≤ e2) (h3 : |mz' - mz| ≤ e3) :
    expansion s n' mt' my' mz' 0 0 0 0 ≤ expansion s n mt my mz e0 e1 e2 e3 := by
  obtain ⟨hA, hZ, hia, hii, hio, hit, hunit⟩ := hs
  unfold expansion
  simp only [add_zero, hypot, max_def]
  have hn : |n'| ≤ |n| + e0 := by
    have := abs_sub_abs_le_abs_sub n' n; linarith
  have hmt : |mt'| ≤ |mt| + e1 := by
    have := abs_sub_abs_le_abs_sub mt' mt; linarith
  have sa : s.i_a * |n'| / s.a_nom ≤ s.i_a * (|n| + e0) / s.a_nom :=
    div_le_div_of_nonneg_right (mul_le_mul_of_nonneg_left hn hia) hA.le
  have st : s.i_t * |mt'| / s.z_nom ≤ s.i_t * (|mt| + e1) / s.z_nom :=
    div_le_div_of_nonneg_right (mul_le_mul_of_nonneg_left hmt hit) hZ.le
  set dmy := my' - my
  set dmz := mz' - mz
  have rot : (s.ny * dmy + s.nz * dmz) ^ 2 + (-s.nz * dmy + s.ny * dmz) ^ 2
      = dmy ^ 2 + dmz ^ 2 := by
    have : (s.ny * dmy + s.nz * dmz) ^ 2 + (-s.nz * dmy + s.ny * dmz) ^ 2
        = (s.ny ^ 2 + s.nz ^ 2) * (dmy ^ 2 + dmz ^ 2) := by ring
    rw [this, hunit, one_mul]
  have tri := hypot_add_le (s.i_in * (s.ny * my + s.nz * mz)) (s.i_out * (-s.nz * my + s.ny * mz))
    (s.i_in * (s.ny * dmy + s.nz * dmz)) (s.i_out * (-s.nz * dmy + s.ny * dmz))
  have scl := hypot_scale_le hii hio (s.ny * dmy + s.nz * dmz) (-s.nz * dmy + s.ny * dmz)
  have err : hypot (s.ny * dmy + s.nz * dmz) (-s.nz * dmy + s.ny * dmz) ≤ hypot e2 e3 := by
    unfold hypot; rw [rot]
    apply Real.sqrt_le_sqrt
    linarith [sq_le_of_abs_le h2, sq_le_of_abs_le h3]
  have hm : 0 ≤ max s.i_in s.i_out := le_trans hii (le_max_left _ _)
  have bend : hypot (s.i_in * (s.ny * my' + s.nz * mz')) (s.i_out * (-s.nz * my' + s.ny * mz'))
      ≤ hypot (s.i_in * (s.ny * my + s.nz * mz)) (s.i_out * (-s.nz * my + s.ny * mz))
        + max s.i_in s.i_out * hypot e2 e3 := by
    have e1' : s.i_in * (s.ny * my' + s.nz * mz')
        = s.i_in * (s.ny * my + s.nz * mz) + s.i_in * (s.ny * dmy + s.nz * dmz) := by
      simp only [dmy, dmz]; ring
    have e2' : s.i_out * (-s.nz * my' + s.ny * mz')
        = s.i_out * (-s.nz * my + s.ny * mz) + s.i_out * (-s.nz * dmy + s.ny * dmz) := by
      simp only [dmy, dmz]; ring
    rw [e1', e2']
    have := mul_le_mul_of_nonneg_left err hm
    linarith
  have sb := div_le_div_of_nonneg_right bend hZ.le
  have sa0 : 0 ≤ s.i_a * |n'| / s.a_nom := div_nonneg (mul_nonneg hia (abs_nonneg _)) hA.le
  have sb0 : 0 ≤ hypot (s.i_in * (s.ny * my' + s.nz * mz')) (s.i_out * (-s.nz * my' + s.ny * mz'))
      / s.z_nom := div_nonneg (hypot_nonneg _ _) hZ.le
  have st0 : 0 ≤ s.i_t * |mt'| / s.z_nom := div_nonneg (mul_nonneg hit (abs_nonneg _)) hZ.le
  have st' : |s.i_t * |mt'| / s.z_nom| ≤ s.i_t * (|mt| + e1) / s.z_nom := by
    rw [abs_of_nonneg st0]; exact st
  have hsum : |s.i_a * |n'| / s.a_nom
      + hypot (s.i_in * (s.ny * my' + s.nz * mz')) (s.i_out * (-s.nz * my' + s.ny * mz')) / s.z_nom|
      ≤ s.i_a * (|n| + e0) / s.a_nom
        + (hypot (s.i_in * (s.ny * my + s.nz * mz)) (s.i_out * (-s.nz * my + s.ny * mz))
          + max s.i_in s.i_out * hypot e2 e3) / s.z_nom := by
    rw [abs_of_nonneg (add_nonneg sa0 sb0)]; exact add_le_add sa sb
  have outer := hypot_mono_abs hsum st'
  have := div_le_div_of_nonneg_right outer (by norm_num : (0 : ℝ) ≤ 1000)
  simpa [hypot, max_def, abs_zero, add_zero] using this

/-- Forces of one member end: axial `n`, torsion `mt`, bending `my`, `mz`. -/
structure F4 where
  n : ℝ
  mt : ℝ
  my : ℝ
  mz : ℝ

/-- A `ForceBound3D` restricted to one end: `|exact − computed| ≤ bound`, per component. -/
def Within (exact computed bound : F4) : Prop :=
  |exact.n - computed.n| ≤ bound.n ∧ |exact.mt - computed.mt| ≤ bound.mt ∧
  |exact.my - computed.my| ≤ bound.my ∧ |exact.mz - computed.mz| ≤ bound.mz

def F4.sub (o s : F4) : F4 := ⟨o.n - s.n, o.mt - s.mt, o.my - s.my, o.mz - s.mz⟩
def F4.add (a b : F4) : F4 := ⟨a.n + b.n, a.mt + b.mt, a.my + b.my, a.mz + b.mz⟩

/-- `sec.expansion(d, &sif, error)` with `d` and `error` as `F4`. -/
noncomputable def expansionF (s : Sec) (d e : F4) : ℝ :=
  expansion s d.n d.mt d.my d.mz e.n e.mt e.my e.mz

/-- `sec.sustained(...)` with an `F4`. -/
noncomputable def sustainedF (a z thrust i it : ℝ) (x : F4) : ℝ :=
  sustained a z thrust x.n x.mt x.my x.mz i it

/-- `ub_of(x, b)`: `sustained` at `|x| + b`, componentwise. -/
noncomputable def sustainedUB (a z thrust i it : ℝ) (x b : F4) : ℝ :=
  sustained a z thrust (|x.n| + b.n) (|x.mt| + b.mt) (|x.my| + b.my) (|x.mz| + b.mz) i it

theorem sustainedF_le_UB {a z thrust i it : ℝ}
    (ha : 0 < a) (hz : 0 < z) (hT : 0 ≤ thrust) (hi : 0 ≤ i) (hit : 0 ≤ it)
    {x' x b : F4} (h : Within x' x b) :
    sustainedF a z thrust i it x' ≤ sustainedUB a z thrust i it x b :=
  sustained_upper_bound ha hz hT hi hit h.1 h.2.1 h.2.2.1 h.2.2.2

/-- **B31J rigid-length bounds** (`transport_rigid_lengths` / `rigid_length_bounds`,
check.rs:2531-2575): a moment carried across a rigid length `r ≥ 0` by statics,
`M ± V·r`, is enclosed by `b_M + r·b_V`. Covers all four sign cases in the code. -/
theorem rigid_length_bound {m m' v v' bm bv r : ℝ} (hr : 0 ≤ r) (sgn : ℝ) (hs : |sgn| = 1)
    (hm : |m' - m| ≤ bm) (hv : |v' - v| ≤ bv) :
    |(m' + sgn * v' * r) - (m + sgn * v * r)| ≤ bm + r * bv := by
  have e : (m' + sgn * v' * r) - (m + sgn * v * r) = (m' - m) + sgn * r * (v' - v) := by ring
  rw [e]
  calc |(m' - m) + sgn * r * (v' - v)| ≤ |m' - m| + |sgn * r * (v' - v)| := abs_add_le _ _
    _ = |m' - m| + r * |v' - v| := by rw [abs_mul, abs_mul, hs, abs_of_nonneg hr, one_mul]
    _ ≤ bm + r * bv := add_le_add hm (mul_le_mul_of_nonneg_left hv hr)

/-- **S_L floor bound** (`case_sustained_stress`, check.rs:318-330): the larger exact
`S_L` of the held and installed states is at most `max(ub_of(held), ub_of(installed))·(1+ρ)`.
This is the `floor_ub` hypothesis of `EndData.ratio_sound` for the other conditions. -/
theorem sustained_floor_sound {a z thrust i it ρ : ℝ}
    (ha : 0 < a) (hz : 0 < z) (hT : 0 ≤ thrust) (hi : 0 ≤ i) (hit : 0 ≤ it) (hρ : 0 ≤ ρ)
    {held held' inst inst' bh bi : F4} (hh : Within held' held bh) (hin : Within inst' inst bi) :
    max (sustainedF a z thrust i it held') (sustainedF a z thrust i it inst')
      ≤ max (sustainedUB a z thrust i it held bh) (sustainedUB a z thrust i it inst bi) * (1 + ρ) := by
  have raw := max_le_max (sustainedF_le_UB ha hz hT hi hit hh) (sustainedF_le_UB ha hz hT hi hit hin)
  have h0 : 0 ≤ max (sustainedF a z thrust i it held') (sustainedF a z thrust i it inst') :=
    le_trans (by unfold sustainedF sustained longitudinal; exact hypot_nonneg _ _) (le_max_left _ _)
  exact le_trans raw (le_mul_one_add (le_trans h0 raw) hρ)

/-- **Expansion range bound** (check.rs:874-883): the range `o − s` is enclosed with error
`bs + bo`, so `expansion(o − s, bs + bo)` bounds the exact range stress. -/
theorem expansion_range_upper_bound (s : Sec) (hs : s.Ok) {o o' x x' bo bx : F4}
    (ho : Within o' o bo) (hx : Within x' x bx) :
    expansionF s (o'.sub x') ⟨0, 0, 0, 0⟩ ≤ expansionF s (o.sub x) (bx.add bo) := by
  unfold expansionF F4.sub F4.add
  exact expansion_upper_bound s hs (abs_sub_sub_le hx.1 ho.1) (abs_sub_sub_le hx.2.1 ho.2.1)
    (abs_sub_sub_le hx.2.2.1 ho.2.2.1) (abs_sub_sub_le hx.2.2.2 ho.2.2.2)

/-! ## 5. Allowable displacement stress range S_A (b31j.rs:87-91, lib.rs:165-175) -/

/-- `allowable_displacement_range_mpa`: eq. (1b) with `S_c, S_h ≤ 138 MPa`. -/
noncomputable def sa1b (f sc sh sl : ℝ) : ℝ :=
  f * (1.25 * min sc 138 + 0.25 * min sh 138 + max (min sh 138 - sl) 0)

/-- Eq. (1a): `f·(1.25·S_c + 0.25·S_h)`, same caps. -/
noncomputable def sa1a (f sc sh : ℝ) : ℝ :=
  f * (1.25 * min sc 138 + 0.25 * min sh 138)

/-- `StressOptions::allowable_range`; `eq1b = false` is `AllowableRangeEquation::Eq1a`. -/
noncomputable def allowableRange (eq1b : Bool) (f sc sh sl : ℝ) : ℝ :=
  if eq1b then sa1b f sc sh sl else sa1a f sc sh

/-- lib.rs:169 computes eq. (1a) as eq. (1b) with `S_L = +∞`. Over ℝ: eq. (1b) equals
eq. (1a) as soon as `S_L ≥ min(S_h, 138)`, which `+∞` satisfies. -/
theorem sa1b_eq_sa1a_of_le {f sc sh sl : ℝ} (h : min sh 138 ≤ sl) :
    sa1b f sc sh sl = sa1a f sc sh := by
  unfold sa1b sa1a
  rw [max_eq_right (by linarith)]; ring

/-- Eq. (1b) never gives less than eq. (1a). -/
theorem sa1a_le_sa1b {f sc sh sl : ℝ} (hf : 0 ≤ f) : sa1a f sc sh ≤ sa1b f sc sh sl := by
  unfold sa1a sa1b
  apply mul_le_mul_of_nonneg_left _ hf
  linarith [le_max_right (min sh 138 - sl) 0]

/-- The eq. (1b) credit is at most `f·min(S_h,138)` when `S_L ≥ 0`. -/
theorem sa1b_le_sa1a_add {f sc sh sl : ℝ} (hf : 0 ≤ f) (hsl : 0 ≤ sl) :
    sa1b f sc sh sl ≤ sa1a f sc sh + f * max (min sh 138) 0 := by
  unfold sa1a sa1b
  have : max (min sh 138 - sl) 0 ≤ max (min sh 138) 0 := max_le_max (by linarith) le_rfl
  nlinarith [mul_le_mul_of_nonneg_left this hf]

/-- **S_A is antitone in S_L** (check.rs:862 "SA shrinks as SL grows"). -/
theorem sa1b_antitone_sl {f sc sh sl sl' : ℝ} (hf : 0 ≤ f) (h : sl ≤ sl') :
    sa1b f sc sh sl' ≤ sa1b f sc sh sl := by
  unfold sa1b
  apply mul_le_mul_of_nonneg_left _ hf
  have : max (min sh 138 - sl') 0 ≤ max (min sh 138 - sl) 0 :=
    max_le_max (by linarith) le_rfl
  linarith

theorem allowableRange_antitone_sl (eq1b : Bool) {f sc sh sl sl' : ℝ} (hf : 0 ≤ f)
    (h : sl ≤ sl') : allowableRange eq1b f sc sh sl' ≤ allowableRange eq1b f sc sh sl := by
  unfold allowableRange
  cases eq1b
  · simp
  · simpa using sa1b_antitone_sl hf h

theorem sa1b_nonneg {f sc sh sl : ℝ} (hf : 0 ≤ f) (hsc : 0 ≤ sc) (hsh : 0 ≤ sh) :
    0 ≤ sa1b f sc sh sl := by
  unfold sa1b
  have : 0 ≤ min sc 138 := le_min hsc (by norm_num)
  have : 0 ≤ min sh 138 := le_min hsh (by norm_num)
  have : 0 ≤ max (min sh 138 - sl) 0 := le_max_right _ _
  positivity

theorem sa1b_mono_f {f f' sc sh sl : ℝ} (hsc : 0 ≤ sc) (hsh : 0 ≤ sh) (h : f ≤ f') :
    sa1b f sc sh sl ≤ sa1b f' sc sh sl := by
  unfold sa1b
  have : 0 ≤ min sc 138 := le_min hsc (by norm_num)
  have : 0 ≤ min sh 138 := le_min hsh (by norm_num)
  have : 0 ≤ max (min sh 138 - sl) 0 := le_max_right _ _
  apply mul_le_mul_of_nonneg_right h; positivity

theorem sa1b_mono_sc {f sc sc' sh sl : ℝ} (hf : 0 ≤ f) (h : sc ≤ sc') :
    sa1b f sc sh sl ≤ sa1b f sc' sh sl := by
  unfold sa1b
  apply mul_le_mul_of_nonneg_left _ hf
  have : min sc 138 ≤ min sc' 138 := min_le_min h le_rfl
  linarith

theorem sa1b_mono_sh {f sc sh sh' sl : ℝ} (hf : 0 ≤ f) (h : sh ≤ sh') :
    sa1b f sc sh sl ≤ sa1b f sc sh' sl := by
  unfold sa1b
  apply mul_le_mul_of_nonneg_left _ hf
  have h1 : min sh 138 ≤ min sh' 138 := min_le_min h le_rfl
  have h2 : max (min sh 138 - sl) 0 ≤ max (min sh' 138 - sl) 0 :=
    max_le_max (by linarith) le_rfl
  linarith

/-- The 138 MPa cap: allowables above it do not change S_A. -/
theorem sa1b_cap {f sc sh sl : ℝ} : sa1b f (min sc 138) (min sh 138) sl = sa1b f sc sh sl := by
  unfold sa1b; simp

/-! ## 6. Composition: one member end (check.rs:829-893) -/

/-- Abstract end step: if the exact `S_L`, `S_E` and the `S_L` that enters `S_A` are below
their upper bounds, the exact governing ratio of the end is below Piping's
`max(sl_r_ub, se_r_ub)`. `ρ` is `FORMULA_ROUNDING`; `shL` is the `S_h` of `S_L/S_h`,
`shA` the `S_h` of the cycle in `S_A`. -/
theorem end_ratio_sound (eq1b : Bool) {f sc shA shL ρ sl sl_ub se se_ub sl_sa sl_sa_ub : ℝ}
    (hshL : 0 < shL) (hf : 0 ≤ f) (hρ1 : ρ < 1)
    (hse0 : 0 ≤ se) (hsl : sl ≤ sl_ub) (hse : se ≤ se_ub) (hsa : sl_sa ≤ sl_sa_ub)
    (hpos : 0 < allowableRange eq1b f sc shA sl_sa_ub * (1 - ρ)) (hρ0 : 0 ≤ ρ) :
    max (sl / shL) (se / allowableRange eq1b f sc shA sl_sa)
      ≤ max (sl_ub / shL) (se_ub / (allowableRange eq1b f sc shA sl_sa_ub * (1 - ρ))) := by
  set A := allowableRange eq1b f sc shA sl_sa
  set Aub := allowableRange eq1b f sc shA sl_sa_ub
  have hanti : Aub ≤ A := allowableRange_antitone_sl eq1b hf hsa
  have h1ρ : 0 < 1 - ρ := by linarith
  have hAub : 0 < Aub := by
    by_contra h; have h' := not_lt.mp h; nlinarith
  have hlb : Aub * (1 - ρ) ≤ A := by nlinarith
  apply max_le_max
  · exact div_le_div_of_nonneg_right hsl hshL.le
  · calc se / A ≤ se / (Aub * (1 - ρ)) := div_le_div_of_nonneg_left hse0 hpos hlb
      _ ≤ se_ub / (Aub * (1 - ρ)) := div_le_div_of_nonneg_right hse hpos.le

/-- Everything the code reads at one member end. The installed-support state and the
`S_L` floor from other conditions are always present here: a case without an installed
state is the instance `inst = sus`, `b_inst = b_sus` (then every `max` below collapses to
the held value, as in the code's `None` branches); an end without a floor is the instance
`floor = floor_ub = 0` (`S_L ≥ 0`, so `max(S_L, 0) = S_L`). -/
structure EndData where
  /-- corroded A, Z (S_L) and pressure thrust `P·A_f`, kN -/
  a_corr : ℝ
  z_corr : ℝ
  thrust : ℝ
  /-- sustained indices `i_sus`, `i_t_sus` -/
  i_sus : ℝ
  i_t_sus : ℝ
  /-- nominal section and SIFs (S_E) -/
  sec : Sec
  /-- `displacement_scale` (E_a/E_m or 1) -/
  ds : ℝ
  /-- computed end forces: sustained (held), installed sustained, operating -/
  sus : F4
  inst : F4
  ope : F4
  /-- force bounds (`ForceBound3D`) of the three solves -/
  b_sus : F4
  b_inst : F4
  b_ope : F4
  /-- S_L floor from other conditions (`case_sustained_stress`) and its upper bound -/
  floor_ub : ℝ
  /-- allowable data -/
  eq1b : Bool
  f : ℝ
  sc : ℝ
  shA : ℝ
  shL : ℝ
  /-- `FORMULA_ROUNDING` -/
  ρ : ℝ

namespace EndData
variable (d : EndData)

/-- `sl_ub` (check.rs:866-873). -/
noncomputable def slUB : ℝ :=
  max (sustainedUB d.a_corr d.z_corr d.thrust d.i_sus d.i_t_sus d.sus d.b_sus)
      (sustainedUB d.a_corr d.z_corr d.thrust d.i_sus d.i_t_sus d.inst d.b_inst) * (1 + d.ρ)

/-- `se_ub` (check.rs:874-885). -/
noncomputable def seUB : ℝ :=
  max (expansionF d.sec (d.ope.sub d.sus) (d.b_sus.add d.b_ope))
      (expansionF d.sec (d.ope.sub d.inst) (d.b_inst.add d.b_ope)) * d.ds * (1 + d.ρ)

/-- `sa_lb` (check.rs:886-888), with `sl_sa_ub = max(sl_ub, floor_ub)`. -/
noncomputable def saLB : ℝ :=
  allowableRange d.eq1b d.f d.sc d.shA (max d.slUB d.floor_ub) * (1 - d.ρ)

/-- Contribution of this end to `ratio_upper_bound` (check.rs:889-891). -/
noncomputable def ratioUB : ℝ := max (d.slUB / d.shL) (d.seUB / d.saLB)

/-- The exact governing ratio of this end: the same B31.3 formulas at the exact forces
`sus'`, `inst'`, `ope'` and the exact floor `floor'` (check.rs:829-861). -/
noncomputable def ratioExact (sus' inst' ope' : F4) (floor' : ℝ) : ℝ :=
  let sl := max (sustainedF d.a_corr d.z_corr d.thrust d.i_sus d.i_t_sus sus')
                (sustainedF d.a_corr d.z_corr d.thrust d.i_sus d.i_t_sus inst')
  let se := max (expansionF d.sec (ope'.sub sus') ⟨0, 0, 0, 0⟩)
                (expansionF d.sec (ope'.sub inst') ⟨0, 0, 0, 0⟩) * d.ds
  max (sl / d.shL) (se / allowableRange d.eq1b d.f d.sc d.shA (max sl floor'))

/-- Hypotheses of the end theorem. Each line says where it comes from. -/
structure Ok : Prop where
  /-- `corroded_section_pos` from the `edge_section` guard -/
  a_corr : 0 < d.a_corr
  z_corr : 0 < d.z_corr
  /-- `max(P,0)·A_bore ≥ 0` -/
  thrust : 0 ≤ d.thrust
  /-- `sustained_indices_ge_one` -/
  i_sus : 0 ≤ d.i_sus
  i_t_sus : 0 ≤ d.i_t_sus
  /-- catalog section and compiler SIFs; NOT proved from the code -/
  sec : d.sec.Ok
  ds : 0 ≤ d.ds
  f : 0 ≤ d.f
  shL : 0 < d.shL
  ρ0 : 0 ≤ d.ρ
  ρ1 : d.ρ < 1
  /-- the branch where the code divides (otherwise it reports `+∞`, trivially sound) -/
  saLB : 0 < d.saLB

/-- **End theorem.** If the exact forces of the three solves are within the certified
bounds and the exact `S_L` floor is below its bound, the exact governing ratio of the end
is at most the end's contribution to `ratio_upper_bound`. -/
theorem ratio_sound (h : d.Ok) {sus' inst' ope' : F4} {floor' : ℝ}
    (hs : Within sus' d.sus d.b_sus) (hi : Within inst' d.inst d.b_inst)
    (ho : Within ope' d.ope d.b_ope) (hfl : floor' ≤ d.floor_ub) :
    d.ratioExact sus' inst' ope' floor' ≤ d.ratioUB := by
  obtain ⟨ha, hz, hT, his, hit, hsec, hds, hf, hshL, hρ0, hρ1, hsaLB⟩ := h
  -- S_L
  have sl1 := sustainedF_le_UB ha hz hT his hit hs
  have sl2 := sustainedF_le_UB ha hz hT his hit hi
  set slx := max (sustainedF d.a_corr d.z_corr d.thrust d.i_sus d.i_t_sus sus')
                 (sustainedF d.a_corr d.z_corr d.thrust d.i_sus d.i_t_sus inst') with hslx
  have slraw : slx ≤ max (sustainedUB d.a_corr d.z_corr d.thrust d.i_sus d.i_t_sus d.sus d.b_sus)
      (sustainedUB d.a_corr d.z_corr d.thrust d.i_sus d.i_t_sus d.inst d.b_inst) :=
    max_le_max sl1 sl2
  have sl0 : 0 ≤ slx := le_trans (by unfold sustainedF sustained longitudinal; exact hypot_nonneg _ _)
    (le_max_left _ _)
  have hsl : slx ≤ d.slUB := by
    unfold slUB; exact le_trans slraw (le_mul_one_add (le_trans sl0 slraw) hρ0)
  -- S_E
  have se1 := expansion_range_upper_bound d.sec hsec ho hs
  have se2 := expansion_range_upper_bound d.sec hsec ho hi
  set sex := max (expansionF d.sec (ope'.sub sus') ⟨0, 0, 0, 0⟩)
                 (expansionF d.sec (ope'.sub inst') ⟨0, 0, 0, 0⟩) * d.ds with hsex
  have seraw := mul_le_mul_of_nonneg_right (max_le_max se1 se2) hds
  have se0 : 0 ≤ sex := mul_nonneg (le_trans (expansion_nonneg _ _ _ _ _ _ _ _ _)
    (le_max_left _ _)) hds
  have hse : sex ≤ d.seUB := by
    unfold seUB; exact le_trans seraw (le_mul_one_add (le_trans se0 seraw) hρ0)
  -- S_L entering S_A
  have hsa : max slx floor' ≤ max d.slUB d.floor_ub := max_le_max hsl hfl
  unfold ratioExact ratioUB
  exact end_ratio_sound d.eq1b hshL hf hρ1 se0 hsl hse hsa hsaLB hρ0

end EndData

/-! ## 7. Edge and model: the max over ends and conditions (check.rs:751-971) -/

/-- Running maxima from equal or ordered starts stay ordered (`best_*_ratio` and
`ratio_upper_bound` both start at `0.0`, check.rs:751-759). -/
lemma foldl_max_mono (L : List (ℝ × ℝ)) (h : ∀ p ∈ L, p.1 ≤ p.2) {a b : ℝ} (hab : a ≤ b) :
    L.foldl (fun m p => max m p.1) a ≤ L.foldl (fun m p => max m p.2) b := by
  induction L generalizing a b with
  | nil => simpa using hab
  | cons p L ih =>
    simp only [List.foldl_cons]
    exact ih (fun q hq => h q (by simp [hq])) (max_le_max hab (h p (by simp)))

/-- **Edge theorem.** With every end of every condition sound (`EndData.ratio_sound`), the
exact governing ratio of the edge, `max` over its ends of `max(S_L/S_h, S_E/S_A)` from `0`,
is at most `governing_ratio_upper_bound = max(ratio_upper_bound, governing_ratio)`
(check.rs:915, 937), for any computed `governing_ratio`. -/
theorem edge_ratio_sound (L : List (ℝ × ℝ)) (h : ∀ p ∈ L, p.1 ≤ p.2) (governing : ℝ) :
    L.foldl (fun m p => max m p.1) 0 ≤ max (L.foldl (fun m p => max m p.2) 0) governing :=
  le_trans (foldl_max_mono L h le_rfl) (le_max_left _ _)

end PipingCert

#print axioms PipingCert.corroded_section_pos
#print axioms PipingCert.normalized_unit
#print axioms PipingCert.sustained_upper_bound
#print axioms PipingCert.expansion_upper_bound
#print axioms PipingCert.rigid_length_bound
#print axioms PipingCert.sustained_floor_sound
#print axioms PipingCert.expansion_range_upper_bound
#print axioms PipingCert.sa1b_eq_sa1a_of_le
#print axioms PipingCert.sa1a_le_sa1b
#print axioms PipingCert.sa1b_le_sa1a_add
#print axioms PipingCert.sa1b_antitone_sl
#print axioms PipingCert.allowableRange_antitone_sl
#print axioms PipingCert.sa1b_nonneg
#print axioms PipingCert.sa1b_mono_f
#print axioms PipingCert.sa1b_mono_sc
#print axioms PipingCert.sa1b_mono_sh
#print axioms PipingCert.sa1b_cap
#print axioms PipingCert.end_ratio_sound
#print axioms PipingCert.EndData.ratio_sound
#print axioms PipingCert.edge_ratio_sound
