import PipingCertModel

/-!
# Member force recovery, checked exactly ("recovery bundle"), and the model it feeds

`PipingCertBundle` and `PipingCertModel` take the certified member force bounds as given
(`Within exact computed bound`). Those bounds are Stabileo's `force_bounds_3d` (the error
of the *displacements*, carried through the element stiffness) widened by Piping's
`widen_for_recovery` (the f64 rounding of the *force recovery* itself, `RECOVERY_ROUNDING`).
Until Formal 2.1 the second part was an argued, tested hypothesis. This file checks it per
member and load case, from the data the engine actually used.

The engine recovers the forces of a frame member as (dedaliano-engine
`compute_internal_forces_3d_with_loads`, standard 12-DOF branch)

  `f = s ⊙ (K · (T · ũ) − Σₗ fefₗ)`

with `K` the local stiffness, `T` the rotation, `ũ` the member's 12 global displacements,
`fefₗ` the fixed-end forces of each load, and `s` the sign convention of `ElementForces3D`
(`n_start = −f₀`, `n_end = f₆`, others `start = fᵢ`, `end = −fᵢ₊₆`). A *recovery bundle*
carries those f64 data (each an exact dyadic), the f64 forces `f̃` the engine returned, the
engine's bound `b0` and the widened bound `w` Piping uses, per component
`[n, vy, vz, t, my, mz]`. `RecBundle.check` decides, in exact ℚ, for every row `i`:

  `|f̃ᵢ − sᵢ·(K·T·ũ − Σ fef)ᵢ| + b0_{c(i)} ≤ w_{c(i)}`.

`RecBundle.sound`: if the check passes, then for **every** exact displacement vector `u*`
that satisfies the engine's own guarantee for this member,
`|sᵢ·(K·T·(u* − ũ))ᵢ| ≤ b0_{c(i)}` (Stabileo's `force_bounds_3d`, an imported hypothesis),
the exact recovered force `sᵢ·(K·T·u* − Σ fef)ᵢ` is within `w_{c(i)}` of the f64 value.
No rounding model is assumed: the recovery error is measured exactly on the recorded data.

`LinkedModel` then ties each recorded member end of a `Model` to the recovery bundles of its
element (held sustained, installed sustained and operating load cases): the end's forces are
the engine's, and its bounds are at least the checked `w`. `linked_sound` composes this with
`model_sound`: the exact B31.3 ratio of every end is at most the reported maximum for every
exact solution satisfying the engine's displacement guarantee, with no recovery hypothesis.
-/

namespace PipingCert

open Finset

/-! ## 1. Data and the exact check -/

/-- `(M · v)ᵢ`. -/
def mv {α : Type} [CommRing α] (M : Fin 12 → Fin 12 → α) (v : Fin 12 → α) (i : Fin 12) : α :=
  ∑ j, M i j * v j

/-- `ElementForces3D` sign of row `i`: `n_start = −f₀`, `n_end = f₆`, other start rows `+`,
other end rows `−`. -/
def sgn {α : Type} [CommRing α] (i : Fin 12) : α := if i.val = 0 ∨ 7 ≤ i.val then -1 else 1

/-- Component `[n, vy, vz, t, my, mz]` of row `i`. -/
def comp (i : Fin 12) : Fin 6 := ⟨i.val % 6, Nat.mod_lt _ (by decide)⟩

/-- The recovered force of row `i`, exactly, at displacements `v`. -/
def recF {α : Type} [CommRing α] (K T : Fin 12 → Fin 12 → α) (fef : List (Fin 12 → α))
    (v : Fin 12 → α) (i : Fin 12) : α :=
  sgn i * (mv K (mv T v) i - (fef.map (fun g => g i)).sum)

/-- One member in one load case. -/
structure RecBundle where
  /-- solver element id (informative; the link also checks it) -/
  elem : Nat
  K : Fin 12 → Fin 12 → ℚ
  T : Fin 12 → Fin 12 → ℚ
  /-- `ũ`: the member's 12 global displacements as solved -/
  u : Fin 12 → ℚ
  fef : List (Fin 12 → ℚ)
  /-- the engine's f64 forces, `ElementForces3D` order (start, then end) -/
  f : Fin 12 → ℚ
  /-- Stabileo's `force_bounds_3d` for this member (displacement error only) -/
  b0 : Fin 6 → ℚ
  /-- the bound Piping uses, after `widen_for_recovery` -/
  w : Fin 6 → ℚ

def RecBundle.Conds (b : RecBundle) : Prop :=
  (∀ c : Fin 6, 0 ≤ b.b0 c) ∧
  ∀ i : Fin 12, |b.f i - recF b.K b.T b.fef b.u i| + b.b0 (comp i) ≤ b.w (comp i)

instance (b : RecBundle) : Decidable b.Conds := by unfold RecBundle.Conds; infer_instance

def RecBundle.check (b : RecBundle) : Bool := decide b.Conds

/-- Refutation of a recovery bound alone (`b0 = 0`): some row's exact recovery error, at the
displacements the engine solved, exceeds `w`. -/
def RecBundle.Refute (b : RecBundle) : Prop :=
  (∀ c : Fin 6, b.b0 c = 0) ∧ ∃ i : Fin 12, b.w (comp i) < |b.f i - recF b.K b.T b.fef b.u i|

instance (b : RecBundle) : Decidable b.Refute := by unfold RecBundle.Refute; infer_instance

theorem RecBundle.refute_not_conds (b : RecBundle) (h : b.Refute) : ¬ b.Conds := by
  obtain ⟨h0, i, hi⟩ := h
  intro hc
  have := hc.2 i
  rw [h0] at this
  exact absurd (by simpa using this) (not_le.mpr hi)

/-! ## 2. Over ℝ -/

/-- The entries of a bundle in ℝ. -/
def RecBundle.K' (b : RecBundle) : Fin 12 → Fin 12 → ℝ := fun i j => (b.K i j : ℝ)
def RecBundle.T' (b : RecBundle) : Fin 12 → Fin 12 → ℝ := fun i j => (b.T i j : ℝ)
def RecBundle.u' (b : RecBundle) : Fin 12 → ℝ := fun i => (b.u i : ℝ)
def RecBundle.fef' (b : RecBundle) : List (Fin 12 → ℝ) := b.fef.map (fun g i => (g i : ℝ))

/-- The exact recovered force of row `i` at displacements `v`. -/
noncomputable def RecBundle.exact (b : RecBundle) (v : Fin 12 → ℝ) (i : Fin 12) : ℝ :=
  recF b.K' b.T' b.fef' v i

/-- Stabileo's guarantee for this member, as a hypothesis on an exact displacement vector:
`|(K·T·(v − ũ))ᵢ| ≤ b0_{c(i)}` (`force_bounds_3d`, from `‖u* − ũ‖₂ ≤ abs_bound` and
`|rowᵢ(K)·T·d| ≤ ‖rowᵢ(K)‖₂·‖T‖₂·‖d‖₂`, with `‖T‖₂ ≤ T_NORM` as Stabileo assumes). -/
def RecBundle.EngineBound (b : RecBundle) (v : Fin 12 → ℝ) : Prop :=
  ∀ i : Fin 12, |mv b.K' (mv b.T' (fun l => v l - b.u' l)) i| ≤ (b.b0 (comp i) : ℝ)

/-- An accepted bound always admits at least the recorded displacement itself. -/
theorem RecBundle.engineBound_self (b : RecBundle) (h : b.check = true) : b.EngineBound b.u' := by
  intro i
  have hb := (of_decide_eq_true h : b.Conds).1 (comp i)
  simp only [mv, sub_self, mul_zero, Finset.sum_const_zero, abs_zero]
  exact_mod_cast hb

#print axioms RecBundle.engineBound_self

lemma cast_mv (M : Fin 12 → Fin 12 → ℚ) (v : Fin 12 → ℚ) (i : Fin 12) :
    ((mv M v i : ℚ) : ℝ) = mv (fun i j => (M i j : ℝ)) (fun j => (v j : ℝ)) i := by
  simp [mv, Rat.cast_sum, Rat.cast_mul]

lemma cast_sgn (i : Fin 12) : ((sgn i : ℚ) : ℝ) = sgn i := by
  unfold sgn; split_ifs <;> simp

lemma abs_sgn (i : Fin 12) : |(sgn i : ℝ)| = 1 := by
  unfold sgn; split_ifs <;> simp

lemma RecBundle.cast_recF (b : RecBundle) (i : Fin 12) :
    ((recF b.K b.T b.fef b.u i : ℚ) : ℝ) = b.exact b.u' i := by
  unfold RecBundle.exact recF
  rw [Rat.cast_mul, Rat.cast_sub, cast_sgn, cast_mv, Rat.cast_list_sum, List.map_map]
  have hT : (fun j => ((mv b.T b.u j : ℚ) : ℝ)) = mv b.T' b.u' := by
    funext j; exact cast_mv _ _ _
  rw [hT]
  simp only [RecBundle.fef', List.map_map, Function.comp_def]
  rfl

lemma mv_sub (M : Fin 12 → Fin 12 → ℝ) (v w : Fin 12 → ℝ) (i : Fin 12) :
    mv M v i - mv M w i = mv M (fun j => v j - w j) i := by
  simp [mv, mul_sub, Finset.sum_sub_distrib]

lemma RecBundle.exact_sub (b : RecBundle) (v w : Fin 12 → ℝ) (i : Fin 12) :
    b.exact v i - b.exact w i = sgn i * mv b.K' (mv b.T' (fun l => v l - w l)) i := by
  unfold RecBundle.exact recF
  have h : (fun j => mv b.T' v j - mv b.T' w j) = mv b.T' (fun l => v l - w l) := by
    funext j; exact mv_sub _ _ _ _
  rw [← h, ← mv_sub]
  ring

/-- **Recovery soundness.** If the bundle checks, then for every exact displacement vector
satisfying the engine's guarantee, every exact recovered force is within the widened bound
`w` of the f64 force the engine returned. -/
theorem RecBundle.sound (b : RecBundle) (h : b.check = true) {v : Fin 12 → ℝ}
    (hv : b.EngineBound v) (i : Fin 12) :
    |b.exact v i - (b.f i : ℝ)| ≤ (b.w (comp i) : ℝ) := by
  have hc : |b.f i - recF b.K b.T b.fef b.u i| + b.b0 (comp i) ≤ b.w (comp i) :=
    (of_decide_eq_true h : b.Conds).2 i
  have hcR : |(b.f i : ℝ) - b.exact b.u' i| + (b.b0 (comp i) : ℝ) ≤ (b.w (comp i) : ℝ) := by
    have := (Rat.cast_le (K := ℝ)).mpr hc
    rwa [Rat.cast_add, Rat.cast_abs, Rat.cast_sub, b.cast_recF] at this
  have hd : |b.exact v i - b.exact b.u' i| ≤ (b.b0 (comp i) : ℝ) := by
    rw [b.exact_sub, abs_mul, abs_sgn, one_mul]; exact hv i
  calc |b.exact v i - (b.f i : ℝ)|
      = |(b.exact v i - b.exact b.u' i) + -((b.f i : ℝ) - b.exact b.u' i)| := by ring_nf
    _ ≤ |b.exact v i - b.exact b.u' i| + |-((b.f i : ℝ) - b.exact b.u' i)| := abs_add_le _ _
    _ = |b.exact v i - b.exact b.u' i| + |(b.f i : ℝ) - b.exact b.u' i| := by rw [abs_neg]
    _ ≤ (b.b0 (comp i) : ℝ) + |(b.f i : ℝ) - b.exact b.u' i| := by gcongr
    _ ≤ (b.w (comp i) : ℝ) := by linarith

/-- The counterexample, over ℝ: `ũ` itself satisfies the engine's guarantee, and the
exact recovered force there is **not** within `w` of the f64 force: the conclusion of
`RecBundle.sound` fails, so `w` is not a sound recovery bound for these data. -/
def RecBundle.Refuted (b : RecBundle) : Prop :=
  b.EngineBound b.u' ∧ ∃ i : Fin 12, (b.w (comp i) : ℝ) < |b.exact b.u' i - (b.f i : ℝ)|

theorem RecBundle.refute_sound (b : RecBundle) (h : b.Refute) : b.Refuted := by
  obtain ⟨h0, i, hi⟩ := h
  refine ⟨fun k => ?_, i, ?_⟩
  · simp [mv, h0]
  · have := (Rat.cast_lt (K := ℝ)).mpr hi
    rw [Rat.cast_abs, Rat.cast_sub, b.cast_recF, abs_sub_comm] at this
    exact this

/-! ## 3. One member end -/

/-- The engine's forces of one end, `[n, t, my, mz]`. -/
def RecBundle.endQ (b : RecBundle) (start : Bool) : Q4 ℚ :=
  if start then ⟨b.f 0, b.f 3, b.f 4, b.f 5⟩ else ⟨b.f 6, b.f 9, b.f 10, b.f 11⟩

/-- The widened bound, `[n, t, my, mz]` (the same at both ends). -/
def RecBundle.wQ (b : RecBundle) : Q4 ℚ := ⟨b.w 0, b.w 3, b.w 4, b.w 5⟩

/-- The exact forces of one end at displacements `v`. -/
noncomputable def RecBundle.exactEnd (b : RecBundle) (v : Fin 12 → ℝ) (start : Bool) : F4 :=
  if start then ⟨b.exact v 0, b.exact v 3, b.exact v 4, b.exact v 5⟩
  else ⟨b.exact v 6, b.exact v 9, b.exact v 10, b.exact v 11⟩

def Q4.eqb (a c : Q4 ℚ) : Bool := decide (a.n = c.n ∧ a.mt = c.mt ∧ a.my = c.my ∧ a.mz = c.mz)
def Q4.leb (a c : Q4 ℚ) : Bool := decide (a.n ≤ c.n ∧ a.mt ≤ c.mt ∧ a.my ≤ c.my ∧ a.mz ≤ c.mz)

/-- An end whose forces are the engine's and whose bounds are at least `w`: the exact end
forces are within the end's bounds (the `Within` that `PipingCertBundle` assumed). -/
theorem RecBundle.within (b : RecBundle) (h : b.check = true) {v : Fin 12 → ℝ}
    (hv : b.EngineBound v) (start : Bool) {x bd : Q4 ℚ}
    (hx : Q4.eqb x (b.endQ start) = true) (hb : Q4.leb b.wQ bd = true) :
    Within (b.exactEnd v start) ⟨x.n, x.mt, x.my, x.mz⟩ ⟨bd.n, bd.mt, bd.my, bd.mz⟩ := by
  have hx := of_decide_eq_true hx
  obtain ⟨b1, b2, b3, b4⟩ := of_decide_eq_true hb
  have key : ∀ (k : Fin 12) (c : Fin 6) (y : ℚ) (z : ℚ), comp k = c → y = b.f k → b.w c ≤ z →
      |b.exact v k - (y : ℝ)| ≤ (z : ℝ) := by
    intro k c y z hk hy hz
    subst hk hy
    exact le_trans (b.sound h hv k) (by exact_mod_cast hz)
  cases start
  · simp only [RecBundle.endQ, Bool.false_eq_true, ite_false] at hx
    obtain ⟨h1, h2, h3, h4⟩ := hx
    simp only [Within, RecBundle.exactEnd, Bool.false_eq_true, ite_false]
    exact ⟨key 6 0 _ _ (by decide) h1 b1, key 9 3 _ _ (by decide) h2 b2,
      key 10 4 _ _ (by decide) h3 b3, key 11 5 _ _ (by decide) h4 b4⟩
  · simp only [RecBundle.endQ, ite_true] at hx
    obtain ⟨h1, h2, h3, h4⟩ := hx
    simp only [Within, RecBundle.exactEnd, ite_true]
    exact ⟨key 0 0 _ _ (by decide) h1 b1, key 3 3 _ _ (by decide) h2 b2,
      key 4 4 _ _ (by decide) h3 b3, key 5 5 _ _ (by decide) h4 b4⟩

/-! ## 4. A model whose force bounds are checked down to the recovery -/

/-- The end's held, installed and operating forces are those of the recovery bundles `rs`,
`ri`, `ro` of its element (at the end's side), and its bounds are at least their `w`. -/
def linkOk (e : ModelEnd) (rs ri ro : RecBundle) : Bool :=
  rs.elem == e.key.elem && ri.elem == e.key.elem && ro.elem == e.key.elem &&
  Q4.eqb e.b.sus (rs.endQ e.key.start) && Q4.leb rs.wQ e.b.b_sus &&
  Q4.eqb e.b.inst (ri.endQ e.key.start) && Q4.leb ri.wQ e.b.b_inst &&
  Q4.eqb e.b.ope (ro.endQ e.key.start) && Q4.leb ro.wQ e.b.b_ope

structure LinkedModel where
  m : Model
  recs : List RecBundle
  /-- (end index in `m.ends`, then the indices in `recs` of its held, installed and
  operating recovery bundles) -/
  links : List (Nat × Nat × Nat × Nat)

def LinkedModel.linkAt (L : LinkedModel) (l : Nat × Nat × Nat × Nat) : Bool :=
  match L.m.ends[l.1]?, L.recs[l.2.1]?, L.recs[l.2.2.1]?, L.recs[l.2.2.2]? with
  | some e, some rs, some ri, some ro => linkOk e rs ri ro
  | _, _, _, _ => false

/-- The model checks, every recovery bundle checks, every link holds, and every end has
a link. -/
def LinkedModel.check (L : LinkedModel) : Bool :=
  L.m.check && L.recs.all (fun r => r.check) && L.links.all L.linkAt &&
  (List.range L.m.ends.length).all (fun k => L.links.any (fun l => l.1 == k))

/-- Every recorded end is linked. -/
theorem LinkedModel.covers (L : LinkedModel) (h : L.check = true) {k : Nat}
    (hk : k < L.m.ends.length) : ∃ l ∈ L.links, l.1 = k := by
  simp only [LinkedModel.check, Bool.and_eq_true, List.all_eq_true, List.any_eq_true,
    beq_iff_eq, List.mem_range] at h
  exact h.2 k hk

/-- **Linked model soundness.** If the linked model checks, then for every recorded end,
every exact displacement vectors of its element in the held, installed and operating cases
that satisfy the engine's guarantee (`EngineBound`, Stabileo's `force_bounds_3d`), and every
exact floor at most `floor_ub`, the exact B31.3 ratio of the end at the exact recovered
forces is at most the reported `max_ratio_upper_bound`. No recovery-rounding hypothesis. -/
theorem LinkedModel.sound (L : LinkedModel) (h : L.check = true)
    {l : Nat × Nat × Nat × Nat} (hl : l ∈ L.links) {e : ModelEnd} {rs ri ro : RecBundle}
    (he : L.m.ends[l.1]? = some e) (hs : L.recs[l.2.1]? = some rs)
    (hi : L.recs[l.2.2.1]? = some ri) (ho : L.recs[l.2.2.2]? = some ro)
    {vs vi vo : Fin 12 → ℝ} (hvs : rs.EngineBound vs) (hvi : ri.EngineBound vi)
    (hvo : ro.EngineBound vo) {floor' : ℝ} (hfl : floor' ≤ (e.b.floor_ub : ℝ)) :
    (e.b.map (fun q : ℚ => (q : ℝ))).toEnd.ratioExact (rs.exactEnd vs e.key.start)
      (ri.exactEnd vi e.key.start) (ro.exactEnd vo e.key.start) floor' ≤ (L.m.max_ub : ℝ) := by
  simp only [LinkedModel.check, Bool.and_eq_true, List.all_eq_true] at h
  obtain ⟨⟨⟨hm, hr⟩, hlk⟩, -⟩ := h
  have hla := hlk l hl
  simp only [LinkedModel.linkAt, he, hs, hi, ho] at hla
  simp only [linkOk, Bool.and_eq_true] at hla
  obtain ⟨⟨⟨⟨⟨⟨⟨⟨-, -⟩, -⟩, s1⟩, s2⟩, i1⟩, i2⟩, o1⟩, o2⟩ := hla
  have cs := hr rs (List.mem_of_getElem? hs)
  have ci := hr ri (List.mem_of_getElem? hi)
  have co := hr ro (List.mem_of_getElem? ho)
  exact model_sound L.m hm (List.mem_of_getElem? he)
    ⟨rs.within cs hvs _ s1 s2, ri.within ci hvi _ i1 i2, ro.within co hvo _ o1 o2⟩ hfl

end PipingCert

#print axioms PipingCert.RecBundle.sound
#print axioms PipingCert.RecBundle.within
#print axioms PipingCert.RecBundle.refute_not_conds
#print axioms PipingCert.RecBundle.refute_sound
#print axioms PipingCert.LinkedModel.covers
#print axioms PipingCert.LinkedModel.sound
