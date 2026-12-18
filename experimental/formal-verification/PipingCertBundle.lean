/-
# Exact checker for one member end's certified ratio bound ("stress bundle")

`PipingCert.lean` proves the ratio bound over ℝ. Piping computes it in f64. This file closes
that gap for one member end at a time, by checking the numbers Rust actually produced:

* a *bundle* carries the f64 inputs of one end (forces, force bounds, section, SIFs,
  allowables) and the f64 outputs Piping reports (`sl_ub`, `se_ub`, `sa_lb`, the end's
  ratio upper bound), every f64 as an exact dyadic `m·2^e`;
* `sqrt`/`hypot` are not computed: the bundle carries *witnesses* `w` (in practice the upper
  endpoints of an outward-rounded interval evaluation) and the checker verifies
  `0 ≤ w ∧ x² + y² ≤ w²` exactly, which implies `hypot x y ≤ w`;
* `Bundle.check` is plain exact rational arithmetic (no floating point, no rounding);
* `Bundle.check_sound`: if `check b = true` then, for every exact force state within the
  bundle's force bounds and every exact `S_L` floor below `floor_ub`, the exact B31.3 ratio
  of the end (`EndData.ratioExact`, PipingCert.lean) is `≤ b.ratio_ub`.

So an accepted bundle certifies the *reported f64 value* `ratio_ub`, not a real-number
idealization of it. What remains trusted is listed in README.md ("Formal 2.0").
-/
import PipingCert

namespace PipingCert

/-! ## 1. Generic data and conditions (instantiated at ℚ to compute, at ℝ to reason) -/

structure Q4 (α : Type) where
  n : α
  mt : α
  my : α
  mz : α

def Q4.map {α β : Type} (g : α → β) (x : Q4 α) : Q4 β := ⟨g x.n, g x.mt, g x.my, g x.mz⟩
def Q4.sub' {α : Type} [Sub α] (o s : Q4 α) : Q4 α := ⟨o.n - s.n, o.mt - s.mt, o.my - s.my, o.mz - s.mz⟩
def Q4.add' {α : Type} [Add α] (a b : Q4 α) : Q4 α := ⟨a.n + b.n, a.mt + b.mt, a.my + b.my, a.mz + b.mz⟩

section Generic
variable {α : Type} [Field α] [LinearOrder α]

def Q4.Nonneg (x : Q4 α) : Prop := 0 ≤ x.n ∧ 0 ≤ x.mt ∧ 0 ≤ x.my ∧ 0 ≤ x.mz

/-- `w` is an upper witness for `hypot x y`. -/
def SqWit (x y w : α) : Prop := 0 ≤ w ∧ x ^ 2 + y ^ 2 ≤ w ^ 2

/-- `hypot(x, y) / √s ≤ w`, without a square root: `0 ≤ w ∧ x² + y² ≤ s·w²`. -/
def SqWitS (s x y w : α) : Prop := 0 ≤ w ∧ x ^ 2 + y ^ 2 ≤ s * w ^ 2

/-- Witnesses for `sustained(|x| + b)` (`ub_of`): `w1 ≥ hypot(My, Mz)`, `w2 ≥` the result. -/
def SustWit (a z thrust i it : α) (x b : Q4 α) (w1 w2 : α) : Prop :=
  SqWit (|x.my| + b.my) (|x.mz| + b.mz) w1 ∧
  SqWit ((|x.n| + b.n + thrust) / a / 1000 + i * w1 / z / 1000)
        (2 * (it * (|x.mt| + b.mt) / (2 * z) / 1000)) w2

/-- Witnesses for `expansion(d, e)`: `w1 ≥ hypot(i_in·M_i, i_out·M_o)`,
`w2 ≥ hypot(e_my, e_mz)`, `1000·result ≤ w3`. -/
def ExpWit (a_nom z_nom i_a i_in i_out i_t ny nz : α) (d e : Q4 α) (w1 w2 w3 : α) : Prop :=
  SqWitS (ny ^ 2 + nz ^ 2) (i_in * (ny * d.my + nz * d.mz)) (i_out * (-nz * d.my + ny * d.mz)) w1 ∧
  SqWit e.my e.mz w2 ∧
  SqWit (i_a * (|d.n| + e.n) / a_nom + (w1 + max i_in i_out * w2) / z_nom)
        (i_t * (|d.mt| + e.mt) / z_nom) w3

/-- `allowable_displacement_range_mpa` / `allowable_range`, with exact constants. -/
def allowableG (eq1b : Bool) (f sc sh sl : α) : α :=
  if eq1b then f * (5 / 4 * min sc 138 + 1 / 4 * min sh 138 + max (min sh 138 - sl) 0)
  else f * (5 / 4 * min sc 138 + 1 / 4 * min sh 138)

end Generic

/-- One member end, every number as it came out of Rust (an exact dyadic in practice). -/
structure BundleG (α : Type) where
  a_corr : α
  z_corr : α
  thrust : α
  i_sus : α
  i_t_sus : α
  a_nom : α
  z_nom : α
  i_a : α
  i_in : α
  i_out : α
  i_t : α
  ny : α
  nz : α
  ds : α
  sus : Q4 α
  inst : Q4 α
  ope : Q4 α
  b_sus : Q4 α
  b_inst : Q4 α
  b_ope : Q4 α
  floor_ub : α
  eq1b : Bool
  f : α
  sc : α
  shA : α
  shL : α
  /-- reported by Piping (f64) -/
  sl_ub : α
  se_ub : α
  sa_lb : α
  ratio_ub : α
  /-- witnesses -/
  wsH1 : α
  wsH2 : α
  wsI1 : α
  wsI2 : α
  weH1 : α
  weH2 : α
  weH3 : α
  weI1 : α
  weI2 : α
  weI3 : α

def BundleG.map {α β : Type} (g : α → β) (b : BundleG α) : BundleG β where
  a_corr := g b.a_corr
  z_corr := g b.z_corr
  thrust := g b.thrust
  i_sus := g b.i_sus
  i_t_sus := g b.i_t_sus
  a_nom := g b.a_nom
  z_nom := g b.z_nom
  i_a := g b.i_a
  i_in := g b.i_in
  i_out := g b.i_out
  i_t := g b.i_t
  ny := g b.ny
  nz := g b.nz
  ds := g b.ds
  sus := b.sus.map g
  inst := b.inst.map g
  ope := b.ope.map g
  b_sus := b.b_sus.map g
  b_inst := b.b_inst.map g
  b_ope := b.b_ope.map g
  floor_ub := g b.floor_ub
  eq1b := b.eq1b
  f := g b.f
  sc := g b.sc
  shA := g b.shA
  shL := g b.shL
  sl_ub := g b.sl_ub
  se_ub := g b.se_ub
  sa_lb := g b.sa_lb
  ratio_ub := g b.ratio_ub
  wsH1 := g b.wsH1
  wsH2 := g b.wsH2
  wsI1 := g b.wsI1
  wsI2 := g b.wsI2
  weH1 := g b.weH1
  weH2 := g b.weH2
  weH3 := g b.weH3
  weI1 := g b.weI1
  weI2 := g b.weI2
  weI3 := g b.weI3

section Conds
variable {α : Type} [Field α] [LinearOrder α]

/-- Everything the checker verifies. -/
def BundleG.Conds (b : BundleG α) : Prop :=
  -- hypotheses of the ℝ theorems, checked on the actual inputs
  (0 < b.a_corr ∧ 0 < b.z_corr ∧ 0 ≤ b.thrust ∧ 0 ≤ b.i_sus ∧ 0 ≤ b.i_t_sus) ∧
  (0 < b.a_nom ∧ 0 < b.z_nom ∧ 0 ≤ b.i_a ∧ 0 ≤ b.i_in ∧ 0 ≤ b.i_out ∧ 0 ≤ b.i_t) ∧
  0 < b.ny ^ 2 + b.nz ^ 2 ∧
  (0 ≤ b.ds ∧ 0 ≤ b.f ∧ 0 < b.shL) ∧
  (b.b_sus.Nonneg ∧ b.b_inst.Nonneg ∧ b.b_ope.Nonneg) ∧
  -- S_L upper bound, held and installed
  SustWit b.a_corr b.z_corr b.thrust b.i_sus b.i_t_sus b.sus b.b_sus b.wsH1 b.wsH2 ∧
  b.wsH2 ≤ b.sl_ub ∧
  SustWit b.a_corr b.z_corr b.thrust b.i_sus b.i_t_sus b.inst b.b_inst b.wsI1 b.wsI2 ∧
  b.wsI2 ≤ b.sl_ub ∧
  -- S_E upper bound, against the held and the installed sustained state
  ExpWit b.a_nom b.z_nom b.i_a b.i_in b.i_out b.i_t b.ny b.nz
    (b.ope.sub' b.sus) (b.b_sus.add' b.b_ope) b.weH1 b.weH2 b.weH3 ∧
  b.weH3 / 1000 * b.ds ≤ b.se_ub ∧
  ExpWit b.a_nom b.z_nom b.i_a b.i_in b.i_out b.i_t b.ny b.nz
    (b.ope.sub' b.inst) (b.b_inst.add' b.b_ope) b.weI1 b.weI2 b.weI3 ∧
  b.weI3 / 1000 * b.ds ≤ b.se_ub ∧
  -- S_A lower bound at the S_L upper bound (incl. the floor of other conditions)
  0 < b.sa_lb ∧ b.sa_lb ≤ allowableG b.eq1b b.f b.sc b.shA (max b.sl_ub b.floor_ub) ∧
  -- the reported ratio bound, against the exact witnesses: production's final quotients
  -- `sl_ub / sh` and `se_ub / sa_lb` round to nearest, so `ratio_ub` may sit half an ulp
  -- below them; only the witnesses (which `sl_ub`, `se_ub` exceed by FORMULA_ROUNDING) are
  -- guaranteed below `ratio_ub`
  0 ≤ b.ratio_ub ∧
  (b.wsH2 ≤ b.ratio_ub * b.shL ∧ b.wsI2 ≤ b.ratio_ub * b.shL) ∧
  (b.weH3 / 1000 * b.ds ≤ b.ratio_ub * b.sa_lb ∧ b.weI3 / 1000 * b.ds ≤ b.ratio_ub * b.sa_lb)

end Conds

abbrev Bundle := BundleG ℚ

instance {x y w : ℚ} : Decidable (SqWit x y w) := by unfold SqWit; infer_instance
instance {s x y w : ℚ} : Decidable (SqWitS s x y w) := by unfold SqWitS; infer_instance
instance {a z t i it w1 w2 : ℚ} {x c : Q4 ℚ} : Decidable (SustWit a z t i it x c w1 w2) := by
  unfold SustWit; infer_instance
instance {a z i1 i2 i3 i4 ny nz w1 w2 w3 : ℚ} {d e : Q4 ℚ} :
    Decidable (ExpWit a z i1 i2 i3 i4 ny nz d e w1 w2 w3) := by unfold ExpWit; infer_instance
instance {x : Q4 ℚ} : Decidable x.Nonneg := by unfold Q4.Nonneg; infer_instance

instance (b : Bundle) : Decidable b.Conds := by
  unfold BundleG.Conds SustWit ExpWit SqWit SqWitS Q4.Nonneg; infer_instance

/-- The checker: exact rational arithmetic only. -/
def Bundle.check (b : Bundle) : Bool := decide b.Conds

/-- For debugging a rejected bundle: each of the 18 groups of `Conds`, in order. -/
def Bundle.diagnose (b : Bundle) : List Bool :=
  [decide (0 < b.a_corr ∧ 0 < b.z_corr ∧ 0 ≤ b.thrust ∧ 0 ≤ b.i_sus ∧ 0 ≤ b.i_t_sus),
   decide (0 < b.a_nom ∧ 0 < b.z_nom ∧ 0 ≤ b.i_a ∧ 0 ≤ b.i_in ∧ 0 ≤ b.i_out ∧ 0 ≤ b.i_t),
   decide (0 < b.ny ^ 2 + b.nz ^ 2),
   decide (0 ≤ b.ds ∧ 0 ≤ b.f ∧ 0 < b.shL),
   decide (b.b_sus.Nonneg ∧ b.b_inst.Nonneg ∧ b.b_ope.Nonneg),
   decide (SustWit b.a_corr b.z_corr b.thrust b.i_sus b.i_t_sus b.sus b.b_sus b.wsH1 b.wsH2),
   decide (b.wsH2 ≤ b.sl_ub),
   decide (SustWit b.a_corr b.z_corr b.thrust b.i_sus b.i_t_sus b.inst b.b_inst b.wsI1 b.wsI2),
   decide (b.wsI2 ≤ b.sl_ub),
   decide (ExpWit b.a_nom b.z_nom b.i_a b.i_in b.i_out b.i_t b.ny b.nz
     (b.ope.sub' b.sus) (b.b_sus.add' b.b_ope) b.weH1 b.weH2 b.weH3),
   decide (b.weH3 / 1000 * b.ds ≤ b.se_ub),
   decide (ExpWit b.a_nom b.z_nom b.i_a b.i_in b.i_out b.i_t b.ny b.nz
     (b.ope.sub' b.inst) (b.b_inst.add' b.b_ope) b.weI1 b.weI2 b.weI3),
   decide (b.weI3 / 1000 * b.ds ≤ b.se_ub),
   decide (0 < b.sa_lb),
   decide (b.sa_lb ≤ allowableG b.eq1b b.f b.sc b.shA (max b.sl_ub b.floor_ub)),
   decide (0 ≤ b.ratio_ub),
   decide (b.wsH2 ≤ b.ratio_ub * b.shL ∧ b.wsI2 ≤ b.ratio_ub * b.shL),
   decide (b.weH3 / 1000 * b.ds ≤ b.ratio_ub * b.sa_lb ∧ b.weI3 / 1000 * b.ds ≤ b.ratio_ub * b.sa_lb)]

/-- An f64 as an exact dyadic `m·2^e` (what `f64::integer_decode` gives). -/
def dy (m e : Int) : ℚ :=
  if 0 ≤ e then (m : ℚ) * 2 ^ e.toNat else (m : ℚ) / 2 ^ (-e).toNat

/-! ## 2. From ℚ to ℝ -/

lemma cast_allowableG (eq1b : Bool) (f sc sh sl : ℚ) :
    ((allowableG eq1b f sc sh sl : ℚ) : ℝ) = allowableG eq1b (f : ℝ) (sc : ℝ) (sh : ℝ) (sl : ℝ) := by
  cases eq1b <;> simp only [allowableG] <;> push_cast <;> ring_nf

theorem conds_cast (b : Bundle) (h : b.Conds) : (b.map (fun q : ℚ => (q : ℝ))).Conds := by
  obtain ⟨c1, c2, c3, c4, c5, c6, c7, c8, c9, c10, c11, c12, c13, c14, c15, c16, c17, c18⟩ := h
  have c15' : ((b.sa_lb : ℚ) : ℝ) ≤ allowableG b.eq1b (b.f : ℝ) (b.sc : ℝ) (b.shA : ℝ)
      (max (b.sl_ub : ℝ) (b.floor_ub : ℝ)) := by
    rw [← Rat.cast_max, ← cast_allowableG]; exact_mod_cast c15
  unfold BundleG.Conds
  simp only [BundleG.map, SustWit, ExpWit, SqWit, SqWitS, Q4.Nonneg, Q4.map, Q4.sub', Q4.add']
    at c1 c2 c3 c4 c5 c6 c7 c8 c9 c10 c11 c12 c13 c14 c16 c17 c18 ⊢
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, c15', ?_, ?_, ?_⟩
  · exact_mod_cast c1
  · exact_mod_cast c2
  · exact_mod_cast c3
  · exact_mod_cast c4
  · exact_mod_cast c5
  · exact_mod_cast c6
  · exact_mod_cast c7
  · exact_mod_cast c8
  · exact_mod_cast c9
  · exact_mod_cast c10
  · exact_mod_cast c11
  · exact_mod_cast c12
  · exact_mod_cast c13
  · exact_mod_cast c14
  · exact_mod_cast c16
  · exact ⟨by exact_mod_cast c17.1, by exact_mod_cast c17.2⟩
  · exact ⟨by exact_mod_cast c18.1, by exact_mod_cast c18.2⟩

/-! ## 3. Witness lemmas over ℝ -/

lemma hypot_le_of_wit {x y w : ℝ} (h : SqWit x y w) : hypot x y ≤ w := by
  unfold hypot
  calc √(x ^ 2 + y ^ 2) ≤ √(w ^ 2) := Real.sqrt_le_sqrt h.2
    _ = w := Real.sqrt_sq h.1

/-- The in-plane direction of a bundle is the raw f64 pair `(py, pz)` that the compiler
produces; the exact model uses its normalization `(py, pz)/hypot(py, pz)`. The witness
condition `SqWitS` is stated on the raw pair, so no square root of `py² + pz²` is needed. -/
lemma hypot_dir_le {py pz ii io x y w : ℝ} (hpos : 0 < hypot py pz)
    (h : SqWitS (py ^ 2 + pz ^ 2) (ii * (py * x + pz * y)) (io * (-pz * x + py * y)) w) :
    hypot (ii * (py / hypot py pz * x + pz / hypot py pz * y))
      (io * (-(pz / hypot py pz) * x + py / hypot py pz * y)) ≤ w := by
  obtain ⟨hw, h2⟩ := h
  set r := hypot py pz with hr
  have hr2 : r ^ 2 = py ^ 2 + pz ^ 2 := by
    rw [hr]; unfold hypot; exact Real.sq_sqrt (by positivity)
  have e1 : ii * (py / r * x + pz / r * y) = ii * (py * x + pz * y) / r := by field_simp
  have e2 : io * (-(pz / r) * x + py / r * y) = io * (-pz * x + py * y) / r := by field_simp
  rw [e1, e2]
  set a := ii * (py * x + pz * y)
  set c := io * (-pz * x + py * y)
  have key : (a / r) ^ 2 + (c / r) ^ 2 ≤ w ^ 2 := by
    rw [div_pow, div_pow, ← add_div, div_le_iff₀ (by positivity), hr2]; linarith
  unfold hypot
  calc √((a / r) ^ 2 + (c / r) ^ 2) ≤ √(w ^ 2) := Real.sqrt_le_sqrt key
    _ = w := Real.sqrt_sq hw

lemma sustainedUB_le_wit {a z thrust i it w1 w2 : ℝ} {x b : F4}
    (ha : 0 < a) (hz : 0 < z) (hT : 0 ≤ thrust) (hi : 0 ≤ i) (hit : 0 ≤ it)
    (hbn : 0 ≤ b.n) (hbt : 0 ≤ b.mt)
    (h : SustWit a z thrust i it (⟨x.n, x.mt, x.my, x.mz⟩ : Q4 ℝ) ⟨b.n, b.mt, b.my, b.mz⟩ w1 w2) :
    sustainedUB a z thrust i it x b ≤ w2 := by
  obtain ⟨h1, h2⟩ := h
  simp only at h1 h2
  have hm := hypot_le_of_wit h1
  unfold sustainedUB sustained longitudinal
  have hfa : 0 ≤ |x.n| + b.n + thrust := by positivity
  have hmt : 0 ≤ |x.mt| + b.mt := by positivity
  rw [abs_of_nonneg hfa, abs_of_nonneg hmt]
  have hY : 0 ≤ 2 * (it * (|x.mt| + b.mt) / (2 * z) / 1000) := by positivity
  have hX0 : 0 ≤ (|x.n| + b.n + thrust) / a / 1000 + i * hypot (|x.my| + b.my) (|x.mz| + b.mz) / z / 1000 := by
    have := hypot_nonneg (|x.my| + b.my) (|x.mz| + b.mz); positivity
  calc hypot ((|x.n| + b.n + thrust) / a / 1000 + i * hypot (|x.my| + b.my) (|x.mz| + b.mz) / z / 1000)
        (2 * (it * (|x.mt| + b.mt) / (2 * z) / 1000))
      ≤ hypot ((|x.n| + b.n + thrust) / a / 1000 + i * w1 / z / 1000)
        (2 * (it * (|x.mt| + b.mt) / (2 * z) / 1000)) := by
        apply hypot_mono_abs
        · rw [abs_of_nonneg hX0]; gcongr
        · rw [abs_of_nonneg hY]
    _ ≤ w2 := hypot_le_of_wit h2

lemma expansion_le_wit (s : Sec) (hs : s.Ok) {py pz : ℝ} (hp : 0 < hypot py pz)
    (hny : s.ny = py / hypot py pz) (hnz : s.nz = pz / hypot py pz) {d e : F4} {w1 w2 w3 : ℝ}
    (he0 : 0 ≤ e.n) (he1 : 0 ≤ e.mt)
    (h : ExpWit s.a_nom s.z_nom s.i_a s.i_in s.i_out s.i_t py pz
      (⟨d.n, d.mt, d.my, d.mz⟩ : Q4 ℝ) ⟨e.n, e.mt, e.my, e.mz⟩ w1 w2 w3) :
    expansionF s d e ≤ w3 / 1000 := by
  obtain ⟨hA, hZ, hia, hii, hio, hit, _⟩ := hs
  obtain ⟨h1, h2, h3⟩ := h
  simp only at h1 h2 h3
  have hm1 : hypot (s.i_in * (s.ny * d.my + s.nz * d.mz)) (s.i_out * (-s.nz * d.my + s.ny * d.mz)) ≤ w1 := by
    rw [hny, hnz]; exact hypot_dir_le hp h1
  have hm2 := hypot_le_of_wit h2
  have hmax : 0 ≤ max s.i_in s.i_out := le_trans hii (le_max_left _ _)
  unfold expansionF expansion
  simp only
  apply div_le_div_of_nonneg_right _ (by norm_num : (0 : ℝ) ≤ 1000)
  have hb0 := hypot_nonneg (s.i_in * (s.ny * d.my + s.nz * d.mz)) (s.i_out * (-s.nz * d.my + s.ny * d.mz))
  have he0' := hypot_nonneg e.my e.mz
  have hX0 : 0 ≤ s.i_a * (|d.n| + e.n) / s.a_nom +
      (hypot (s.i_in * (s.ny * d.my + s.nz * d.mz)) (s.i_out * (-s.nz * d.my + s.ny * d.mz))
        + max s.i_in s.i_out * hypot e.my e.mz) / s.z_nom := by positivity
  have hY : 0 ≤ s.i_t * (|d.mt| + e.mt) / s.z_nom := by positivity
  calc hypot (s.i_a * (|d.n| + e.n) / s.a_nom +
        (hypot (s.i_in * (s.ny * d.my + s.nz * d.mz)) (s.i_out * (-s.nz * d.my + s.ny * d.mz))
          + max s.i_in s.i_out * hypot e.my e.mz) / s.z_nom) (s.i_t * (|d.mt| + e.mt) / s.z_nom)
      ≤ hypot (s.i_a * (|d.n| + e.n) / s.a_nom + (w1 + max s.i_in s.i_out * w2) / s.z_nom)
          (s.i_t * (|d.mt| + e.mt) / s.z_nom) := by
        apply hypot_mono_abs
        · rw [abs_of_nonneg hX0]
          gcongr
        · rw [abs_of_nonneg hY]
    _ ≤ w3 := hypot_le_of_wit h3

/-! ## 4. Soundness -/

/-- The ℝ end data of a bundle (`ρ = 0`: the reported values already include Piping's
margins, and the checker compares against them directly). -/
noncomputable def BundleG.toEnd (b : BundleG ℝ) : EndData where
  a_corr := b.a_corr
  z_corr := b.z_corr
  thrust := b.thrust
  i_sus := b.i_sus
  i_t_sus := b.i_t_sus
  sec := ⟨b.a_nom, b.z_nom, b.i_a, b.i_in, b.i_out, b.i_t,
    b.ny / hypot b.ny b.nz, b.nz / hypot b.ny b.nz⟩
  ds := b.ds
  sus := ⟨b.sus.n, b.sus.mt, b.sus.my, b.sus.mz⟩
  inst := ⟨b.inst.n, b.inst.mt, b.inst.my, b.inst.mz⟩
  ope := ⟨b.ope.n, b.ope.mt, b.ope.my, b.ope.mz⟩
  b_sus := ⟨b.b_sus.n, b.b_sus.mt, b.b_sus.my, b.b_sus.mz⟩
  b_inst := ⟨b.b_inst.n, b.b_inst.mt, b.b_inst.my, b.b_inst.mz⟩
  b_ope := ⟨b.b_ope.n, b.b_ope.mt, b.b_ope.my, b.b_ope.mz⟩
  floor_ub := b.floor_ub
  eq1b := b.eq1b
  f := b.f
  sc := b.sc
  shA := b.shA
  shL := b.shL
  ρ := 0

/-- **Soundness over ℝ** of the conditions, for a bundle with real entries. -/
theorem conds_sound (b : BundleG ℝ) (h : b.Conds) {sus' inst' ope' : F4} {floor' : ℝ}
    (hs : Within sus' b.toEnd.sus b.toEnd.b_sus) (hi : Within inst' b.toEnd.inst b.toEnd.b_inst)
    (ho : Within ope' b.toEnd.ope b.toEnd.b_ope) (hfl : floor' ≤ b.floor_ub) :
    b.toEnd.ratioExact sus' inst' ope' floor' ≤ b.ratio_ub := by
  obtain ⟨⟨ha, hz, hT, his, hit⟩, ⟨hA, hZ, hia, hii, hio, hitt⟩, hunit, ⟨hds, hf, hshL⟩,
    ⟨hbs, hbi, hbo⟩, wsH, hwsH, wsI, hwsI, weH, hweH, weI, hweI, hsa0, hsa, hr0, ⟨hrl1, hrl2⟩, ⟨hre1, hre2⟩⟩ := h
  have hp : 0 < hypot b.ny b.nz := Real.sqrt_pos.mpr hunit
  have hsec : Sec.Ok b.toEnd.sec := ⟨hA, hZ, hia, hii, hio, hitt, normalized_unit _ _ hp⟩
  -- S_L
  have sl1w : sustainedF b.a_corr b.z_corr b.thrust b.i_sus b.i_t_sus sus' ≤ b.wsH2 :=
    le_trans (sustainedF_le_UB ha hz hT his hit hs)
      (sustainedUB_le_wit ha hz hT his hit hbs.1 hbs.2.1 wsH)
  have sl2w : sustainedF b.a_corr b.z_corr b.thrust b.i_sus b.i_t_sus inst' ≤ b.wsI2 :=
    le_trans (sustainedF_le_UB ha hz hT his hit hi)
      (sustainedUB_le_wit ha hz hT his hit hbi.1 hbi.2.1 wsI)
  have sl1 := le_trans sl1w hwsH
  have sl2 := le_trans sl2w hwsI
  -- S_E
  have se1 : expansionF b.toEnd.sec (ope'.sub sus') ⟨0, 0, 0, 0⟩ * b.ds ≤ b.weH3 / 1000 * b.ds := by
    have e1 := expansion_range_upper_bound b.toEnd.sec hsec ho hs
    have e2 := expansion_le_wit b.toEnd.sec hsec hp rfl rfl (e := b.toEnd.b_sus.add b.toEnd.b_ope)
      (d := b.toEnd.ope.sub b.toEnd.sus)
      (by simp [BundleG.toEnd, F4.add]; linarith [hbs.1, hbo.1])
      (by simp [BundleG.toEnd, F4.add]; linarith [hbs.2.1, hbo.2.1]) weH
    exact mul_le_mul_of_nonneg_right (le_trans e1 e2) hds
  have se2 : expansionF b.toEnd.sec (ope'.sub inst') ⟨0, 0, 0, 0⟩ * b.ds ≤ b.weI3 / 1000 * b.ds := by
    have e1 := expansion_range_upper_bound b.toEnd.sec hsec ho hi
    have e2 := expansion_le_wit b.toEnd.sec hsec hp rfl rfl (e := b.toEnd.b_inst.add b.toEnd.b_ope)
      (d := b.toEnd.ope.sub b.toEnd.inst)
      (by simp [BundleG.toEnd, F4.add]; linarith [hbi.1, hbo.1])
      (by simp [BundleG.toEnd, F4.add]; linarith [hbi.2.1, hbo.2.1]) weI
    exact mul_le_mul_of_nonneg_right (le_trans e1 e2) hds
  -- assemble
  set slx := max (sustainedF b.a_corr b.z_corr b.thrust b.i_sus b.i_t_sus sus')
                 (sustainedF b.a_corr b.z_corr b.thrust b.i_sus b.i_t_sus inst')
  set sex := max (expansionF b.toEnd.sec (ope'.sub sus') ⟨0, 0, 0, 0⟩)
                 (expansionF b.toEnd.sec (ope'.sub inst') ⟨0, 0, 0, 0⟩) * b.ds
  have hsl : slx ≤ b.sl_ub := max_le sl1 sl2
  have hslw : slx ≤ max b.wsH2 b.wsI2 := max_le_max sl1w sl2w
  have hse : sex ≤ max (b.weH3 / 1000 * b.ds) (b.weI3 / 1000 * b.ds) := by
    simp only [sex, max_mul_of_nonneg _ _ hds]; exact max_le_max se1 se2
  have se0 : 0 ≤ sex := mul_nonneg (le_trans (expansion_nonneg _ _ _ _ _ _ _ _ _)
    (le_max_left _ _)) hds
  have hsa' : max slx floor' ≤ max b.sl_ub b.floor_ub := max_le_max hsl hfl
  have hAeq : allowableG b.eq1b b.f b.sc b.shA (max b.sl_ub b.floor_ub)
      = allowableRange b.eq1b b.f b.sc b.shA (max b.sl_ub b.floor_ub) := by
    cases hb : b.eq1b <;> simp [allowableG, allowableRange, sa1b, sa1a] <;> norm_num
  rw [hAeq] at hsa
  have hpos : 0 < allowableRange b.eq1b b.f b.sc b.shA (max b.sl_ub b.floor_ub) * (1 - 0) := by
    rw [sub_zero, mul_one]; exact lt_of_lt_of_le hsa0 hsa
  have key := end_ratio_sound b.eq1b (ρ := 0) hshL hf (by norm_num) se0 hslw hse hsa' hpos le_rfl
  rw [sub_zero, mul_one] at key
  have hse_ub0 : 0 ≤ max (b.weH3 / 1000 * b.ds) (b.weI3 / 1000 * b.ds) := le_trans se0 hse
  unfold EndData.ratioExact
  simp only [BundleG.toEnd]
  refine le_trans key (max_le ?_ ?_)
  · rw [div_le_iff₀ hshL]; exact max_le hrl1 hrl2
  · calc max (b.weH3 / 1000 * b.ds) (b.weI3 / 1000 * b.ds)
          / allowableRange b.eq1b b.f b.sc b.shA (max b.sl_ub b.floor_ub)
        ≤ max (b.weH3 / 1000 * b.ds) (b.weI3 / 1000 * b.ds) / b.sa_lb :=
          div_le_div_of_nonneg_left hse_ub0 hsa0 hsa
      _ ≤ b.ratio_ub := by rw [div_le_iff₀ hsa0]; exact max_le hre1 hre2

/-- **Checker soundness.** If `check b = true`, then for every exact force state within the
bundle's force bounds and every exact `S_L` floor `≤ floor_ub`, the exact B31.3 ratio of the
end is at most the reported f64 value `b.ratio_ub`. -/
theorem Bundle.check_sound (b : Bundle) (h : b.check = true) {sus' inst' ope' : F4} {floor' : ℝ}
    (hs : Within sus' (b.map (fun q : ℚ => (q : ℝ))).toEnd.sus (b.map (fun q : ℚ => (q : ℝ))).toEnd.b_sus)
    (hi : Within inst' (b.map (fun q : ℚ => (q : ℝ))).toEnd.inst (b.map (fun q : ℚ => (q : ℝ))).toEnd.b_inst)
    (ho : Within ope' (b.map (fun q : ℚ => (q : ℝ))).toEnd.ope (b.map (fun q : ℚ => (q : ℝ))).toEnd.b_ope)
    (hfl : floor' ≤ (b.floor_ub : ℝ)) :
    (b.map (fun q : ℚ => (q : ℝ))).toEnd.ratioExact sus' inst' ope' floor' ≤ (b.ratio_ub : ℝ) :=
  conds_sound _ (conds_cast b (of_decide_eq_true h)) hs hi ho hfl

/-! ## 5. Refutation: a machine-checked counterexample to a reported bound

For an end with no moments and no range (`ope = inst = sus`, moments zero), the exact
ratio at the computed forces is `|n + P·A_f| / A_corr / 1000 / S_h` (no square root), and
the computed forces are themselves an admissible exact state (distance 0 ≤ any bound).
`Refute b` is decidable; `refute_sound` turns it into a statement that the reported value
`b.ratio_ub` is **not** an upper bound. -/

theorem ratioExact_axial_only (d : EndData) (n : ℝ) (ha : 0 < d.a_corr) (hshL : 0 < d.shL) :
    d.ratioExact ⟨n, 0, 0, 0⟩ ⟨n, 0, 0, 0⟩ ⟨n, 0, 0, 0⟩ 0 = |n + d.thrust| / d.a_corr / 1000 / d.shL := by
  have hx : 0 ≤ |n + d.thrust| / d.a_corr / 1000 / d.shL := by positivity
  simp only [EndData.ratioExact, sustainedF, sustained, longitudinal, expansionF, expansion, F4.sub,
    hypot, sub_self, abs_zero, add_zero, mul_zero, zero_div, zero_pow two_ne_zero,
    Real.sqrt_zero, max_self, zero_mul, mul_zero]
  rw [Real.sqrt_sq_eq_abs, abs_of_nonneg (by positivity), max_eq_left (by positivity)]

def Bundle.Refute (b : Bundle) : Prop :=
  b.sus.mt = 0 ∧ b.sus.my = 0 ∧ b.sus.mz = 0 ∧
  b.inst.n = b.sus.n ∧ b.inst.mt = 0 ∧ b.inst.my = 0 ∧ b.inst.mz = 0 ∧
  b.ope.n = b.sus.n ∧ b.ope.mt = 0 ∧ b.ope.my = 0 ∧ b.ope.mz = 0 ∧
  b.b_sus.Nonneg ∧ b.b_inst.Nonneg ∧ b.b_ope.Nonneg ∧ 0 ≤ b.floor_ub ∧
  0 < b.a_corr ∧ 0 < b.shL ∧
  b.ratio_ub < |b.sus.n + b.thrust| / b.a_corr / 1000 / b.shL

instance (b : Bundle) : Decidable b.Refute := by unfold Bundle.Refute Q4.Nonneg; infer_instance

/-- What a refutation establishes: the computed forces are an exact state within the bundle's
bounds (with a nonnegative floor) whose exact B31.3 ratio exceeds the reported `ratio_ub`. -/
def Bundle.Refuted (b : Bundle) : Prop :=
    let B := b.map (fun q : ℚ => (q : ℝ))
    let x : F4 := ⟨(b.sus.n : ℝ), 0, 0, 0⟩
    Within x B.toEnd.sus B.toEnd.b_sus ∧ Within x B.toEnd.inst B.toEnd.b_inst ∧
    Within x B.toEnd.ope B.toEnd.b_ope ∧ (0 : ℝ) ≤ B.floor_ub ∧
    (b.ratio_ub : ℝ) < B.toEnd.ratioExact x x x 0

/-- **A certified counterexample.** If `Refute b`, the computed forces are an exact state
within the bundle's bounds whose exact B31.3 ratio exceeds the reported `ratio_ub`. -/
theorem Bundle.refute_sound (b : Bundle) (h : b.Refute) : b.Refuted := by
  show
    let B := b.map (fun q : ℚ => (q : ℝ))
    let x : F4 := ⟨(b.sus.n : ℝ), 0, 0, 0⟩
    Within x B.toEnd.sus B.toEnd.b_sus ∧ Within x B.toEnd.inst B.toEnd.b_inst ∧
    Within x B.toEnd.ope B.toEnd.b_ope ∧ (0 : ℝ) ≤ B.floor_ub ∧
    (b.ratio_ub : ℝ) < B.toEnd.ratioExact x x x 0
  obtain ⟨h1, h2, h3, h4, h5, h6, h7, h8, h9, h10, h11, hbs, hbi, hbo, hfl, ha, hsh, hr⟩ := h
  intro B x
  have hbs' : (0 : ℝ) ≤ b.b_sus.n ∧ (0 : ℝ) ≤ b.b_sus.mt ∧ (0 : ℝ) ≤ b.b_sus.my ∧ (0 : ℝ) ≤ b.b_sus.mz := by
    obtain ⟨a, b', c, d⟩ := hbs; exact ⟨by exact_mod_cast a, by exact_mod_cast b', by exact_mod_cast c, by exact_mod_cast d⟩
  have hbi' : (0 : ℝ) ≤ b.b_inst.n ∧ (0 : ℝ) ≤ b.b_inst.mt ∧ (0 : ℝ) ≤ b.b_inst.my ∧ (0 : ℝ) ≤ b.b_inst.mz := by
    obtain ⟨a, b', c, d⟩ := hbi; exact ⟨by exact_mod_cast a, by exact_mod_cast b', by exact_mod_cast c, by exact_mod_cast d⟩
  have hbo' : (0 : ℝ) ≤ b.b_ope.n ∧ (0 : ℝ) ≤ b.b_ope.mt ∧ (0 : ℝ) ≤ b.b_ope.my ∧ (0 : ℝ) ≤ b.b_ope.mz := by
    obtain ⟨a, b', c, d⟩ := hbo; exact ⟨by exact_mod_cast a, by exact_mod_cast b', by exact_mod_cast c, by exact_mod_cast d⟩
  refine ⟨?_, ?_, ?_, ?_, ?_⟩
  · simp only [B, x, Within, BundleG.toEnd, BundleG.map, Q4.map, h1, h2, h3, Rat.cast_zero, sub_self,
      abs_zero]; exact hbs'
  · simp only [B, x, Within, BundleG.toEnd, BundleG.map, Q4.map, h4, h5, h6, h7, Rat.cast_zero, sub_self,
      abs_zero]; exact hbi'
  · simp only [B, x, Within, BundleG.toEnd, BundleG.map, Q4.map, h8, h9, h10, h11, Rat.cast_zero, sub_self,
      abs_zero]; exact hbo'
  · show (0 : ℝ) ≤ (b.floor_ub : ℝ); exact_mod_cast hfl
  · have ha' : 0 < B.toEnd.a_corr := by show (0 : ℝ) < (b.a_corr : ℝ); exact_mod_cast ha
    have hsh' : 0 < B.toEnd.shL := by show (0 : ℝ) < (b.shL : ℝ); exact_mod_cast hsh
    have e := ratioExact_axial_only B.toEnd (b.sus.n : ℝ) ha' hsh'
    rw [e]
    show (b.ratio_ub : ℝ) < |(b.sus.n : ℝ) + (b.thrust : ℝ)| / (b.a_corr : ℝ) / 1000 / (b.shL : ℝ)
    exact_mod_cast hr

end PipingCert

#print axioms PipingCert.conds_cast
#print axioms PipingCert.conds_sound
#print axioms PipingCert.Bundle.check_sound
#print axioms PipingCert.Bundle.refute_sound
