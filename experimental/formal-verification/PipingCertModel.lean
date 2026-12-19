import PipingCertBundle

/-!
# A whole model: every member end of every condition, and the reported maximum

`Model` collects the bundles that Piping itself emitted (feature `formal-bundle`) for every
member end of every solved operating condition of one analysis, keyed by
(solver element, end, case), together with the certificate's `max_ratio_upper_bound`.

`Model.check` (decidable, exact ℚ) asks for three things:

1. every bundle passes `Bundle.check`;
2. the reported maximum is at least every bundle's `ratio_ub`;
3. the S_L floor of eq. (1b) is covered: an end that took a floor from other conditions has
   `floor_ub` at least the `sl_ub` of every bundle of the same (element, end, case).

`model_sound` composes them: for every bundle, every exact force state within its bounds,
and the exact floor taken as the largest exact sustained stress of the same end over the
model's conditions (each within its own bounds), the exact B31.3 ratio is at most the
reported maximum. The ratios of the ranges between operating conditions (`operating_range`)
are not bundled: they can only raise the reported maximum, and are not covered.
-/

namespace PipingCert

/-- (solver element id, start end?, friction-envelope case index). -/
structure EndKey where
  elem : Nat
  start : Bool
  case_ : Nat
  deriving DecidableEq

/-- One recorded end: its key, whether S_A took a floor from the conditions, the bundle. -/
structure ModelEnd where
  key : EndKey
  floored : Bool
  b : Bundle

structure Model where
  ends : List ModelEnd
  /-- `StressCertificate::max_ratio_upper_bound` as Piping reported it. -/
  max_ub : ℚ

def Model.check (m : Model) : Bool :=
  m.ends.all (fun e => e.b.check) &&
  (!m.ends.isEmpty && m.ends.all (fun e => decide (e.b.ratio_ub ≤ m.max_ub))) &&
  m.ends.all (fun e => (!e.floored && (!e.b.eq1b ||
    (m.ends.countP (fun t => decide (t.key = e.key))) == 1)) ||
    m.ends.all (fun e' => !(decide (e'.key = e.key)) || decide (e'.b.sl_ub ≤ e.b.floor_ub)))

/-- The exact sustained stress at an end, for its held and installed states. -/
noncomputable def Bundle.slExact (b : Bundle) (sus' inst' : F4) : ℝ :=
  let B := (b.map (fun q : ℚ => (q : ℝ))).toEnd
  max (sustainedF B.a_corr B.z_corr B.thrust B.i_sus B.i_t_sus sus')
      (sustainedF B.a_corr B.z_corr B.thrust B.i_sus B.i_t_sus inst')

/-- Exact states of a bundle: within its certified force bounds. -/
def Bundle.Admits (b : Bundle) (sus' inst' ope' : F4) : Prop :=
  let B := (b.map (fun q : ℚ => (q : ℝ))).toEnd
  Within sus' B.sus B.b_sus ∧ Within inst' B.inst B.b_inst ∧ Within ope' B.ope B.b_ope

/-- The sustained part of `conds_sound`: the exact S_L is at most the reported `sl_ub`. -/
theorem conds_sl_sound (b : BundleG ℝ) (h : b.Conds) {sus' inst' : F4}
    (hs : Within sus' b.toEnd.sus b.toEnd.b_sus) (hi : Within inst' b.toEnd.inst b.toEnd.b_inst) :
    max (sustainedF b.a_corr b.z_corr b.thrust b.i_sus b.i_t_sus sus')
        (sustainedF b.a_corr b.z_corr b.thrust b.i_sus b.i_t_sus inst') ≤ b.sl_ub := by
  obtain ⟨⟨ha, hz, hT, his, hit⟩, -, -, -, ⟨hbs, hbi, -⟩, wsH, hwsH, wsI, hwsI, -⟩ := h
  exact max_le
    (le_trans (le_trans (sustainedF_le_UB ha hz hT his hit hs)
      (sustainedUB_le_wit ha hz hT his hit hbs.1 hbs.2.1 wsH)) hwsH)
    (le_trans (le_trans (sustainedF_le_UB ha hz hT his hit hi)
      (sustainedUB_le_wit ha hz hT his hit hbi.1 hbi.2.1 wsI)) hwsI)

theorem Bundle.sl_sound (b : Bundle) (h : b.check = true) {sus' inst' ope' : F4}
    (ha : b.Admits sus' inst' ope') : b.slExact sus' inst' ≤ (b.sl_ub : ℝ) :=
  conds_sl_sound _ (conds_cast b (of_decide_eq_true h)) ha.1 ha.2.1

/-- **Floor coverage.** If the model checks, an end that took a floor has `floor_ub` at least
the exact sustained stress of every recorded condition at the same end. -/
theorem model_floor_sound (m : Model) (h : m.check = true) {e e' : ModelEnd}
    (he : e ∈ m.ends) (he' : e' ∈ m.ends) (hk : e'.key = e.key) (hf : e.floored = true)
    {sus' inst' ope' : F4} (ha : e'.b.Admits sus' inst' ope') :
    e'.b.slExact sus' inst' ≤ (e.b.floor_ub : ℝ) := by
  simp only [Model.check, Bool.and_eq_true, List.all_eq_true] at h
  obtain ⟨⟨hc, -⟩, hfl⟩ := h
  have h1 := hfl e he
  simp only [hf, Bool.not_true, Bool.false_and, Bool.false_or, List.all_eq_true] at h1
  have h2 := h1 e' he'
  simp only [hk, decide_true, Bool.not_true, Bool.false_or, decide_eq_true_eq] at h2
  exact le_trans (e'.b.sl_sound (hc e' he') ha) (by exact_mod_cast h2)

/-- **Model soundness.** If the model checks, then for every recorded end, every exact force
state within its bounds, and every exact floor at most `floor_ub` (by `model_floor_sound`,
the largest exact S_L of the same end over the recorded conditions is one), the exact B31.3
ratio is at most the reported `max_ratio_upper_bound`. -/
theorem model_sound (m : Model) (h : m.check = true) {e : ModelEnd} (he : e ∈ m.ends)
    {sus' inst' ope' : F4} (ha : e.b.Admits sus' inst' ope') {floor' : ℝ}
    (hfl : floor' ≤ (e.b.floor_ub : ℝ)) :
    (e.b.map (fun q : ℚ => (q : ℝ))).toEnd.ratioExact sus' inst' ope' floor' ≤ (m.max_ub : ℝ) := by
  simp only [Model.check, Bool.and_eq_true, List.all_eq_true] at h
  obtain ⟨⟨hc, -, hmax⟩, -⟩ := h
  have hm := hmax e he
  simp only [decide_eq_true_eq] at hm
  exact le_trans (e.b.check_sound (hc e he) ha.1 ha.2.1 ha.2.2 hfl) (by exact_mod_cast hm)

/-- The two together, for an end with a floor: the floor is the exact largest S_L of the same
end over any recorded condition `e'` (each in its own admissible state). -/
theorem model_sound_floored (m : Model) (h : m.check = true) {e e' : ModelEnd}
    (he : e ∈ m.ends) (he' : e' ∈ m.ends) (hk : e'.key = e.key) (hf : e.floored = true)
    {sus' inst' ope' s2 i2 o2 : F4} (ha : e.b.Admits sus' inst' ope') (ha' : e'.b.Admits s2 i2 o2) :
    (e.b.map (fun q : ℚ => (q : ℝ))).toEnd.ratioExact sus' inst' ope' (e'.b.slExact s2 i2)
      ≤ (m.max_ub : ℝ) :=
  model_sound m h he ha (model_floor_sound m h he he' hk hf ha')

end PipingCert

#print axioms PipingCert.conds_sl_sound
#print axioms PipingCert.Bundle.sl_sound
#print axioms PipingCert.model_floor_sound
#print axioms PipingCert.model_sound
#print axioms PipingCert.model_sound_floored
