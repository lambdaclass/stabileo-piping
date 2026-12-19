import PipingCertRecovery

/-!
# Formal 2.3: rigid lengths, the installed state, ranges between conditions, eq. (1d)

Three extensions of the linked model of `PipingCertRecovery.lean`.

1. **Transported links** (`Xport`). An end's forces are tied to a recovery bundle's forces at
   one end of its member, carried across a rigid length of length `r` by statics:
   `N, T` unchanged, `My + cy·Vz`, `Mz + cz·Vy` (`cy, cz ∈ {0, ±r}`, check.rs
   `transport_rigid_lengths`). An ordinary end is the case `cy = cz = 0` at its own member.
   For a B31J rigid length (a member stiffened 100×) the *exact* forces are **defined** as the
   transport of the branch member's exact recovered forces: that is Piping's model (the rigid
   length carries no load, B31J-2017 Figure C-2-3), stated here, not certified. The check
   `xOk` decides, per component, `|x − transport(f̃)| + transport(w) ≤ bound` exactly, so the
   f64 rounding of the transport and of the bound are both covered (or the end is rejected).

2. **Ranges between two operating conditions** (`RangeG`, check.rs `operating_range`). The
   exact range is `ka·(oa − sa) − kb·(ob − sb)` (each side's operating minus its held or
   installed sustained state, scaled by its displacement scale), its S_E bound has error
   `ka·(b_sa + b_oa) + kb·(b_sb + b_ob)`, its S_A takes the largest exact S_L of both
   conditions' held and installed states and of the floor. `RangeG.Conds` mirrors
   `BundleG.Conds` (witnesses, exact ℚ); `range_conds_sound` is the ℝ statement.

3. **Eq. (1d)** (check.rs `envelope_conditions`). Production divides the bound of the
   greatest range of an edge by `scale = f(N_eq)/f(N)`. Here `scale` is an **input** (the
   equivalent-cycle rule and the `f` table are not checked): the model checks
   `0 < scale ≤ 1` and `ratio_ub ≤ max_ub · scale`, and the theorems bound the exact ratio
   with `S_A` multiplied by `scale`.

`FullModel` collects a 2.1 `Model`, recovery bundles, transported links for every end, range
bundles with transported links for every range end, and per-link scales. `FullModel.end_sound`
and `FullModel.range_sound` bound every exact (scaled) ratio by the reported maximum, given
only Stabileo's displacement guarantee (`EngineBound`) for each member and load case.
-/

namespace PipingCert

/-! ## 1. Transported links -/

/-- Which end of the recovery bundle's member, and the transport coefficients. -/
structure Xport where
  start : Bool
  cy : ℚ
  cz : ℚ
  deriving DecidableEq

def rN (s : Bool) : Fin 12 := if s then 0 else 6
def rVy (s : Bool) : Fin 12 := if s then 1 else 7
def rVz (s : Bool) : Fin 12 := if s then 2 else 8
def rT (s : Bool) : Fin 12 := if s then 3 else 9
def rMy (s : Bool) : Fin 12 := if s then 4 else 10
def rMz (s : Bool) : Fin 12 := if s then 5 else 11

lemma comp_rN (s : Bool) : comp (rN s) = 0 := by cases s <;> rfl
lemma comp_rVy (s : Bool) : comp (rVy s) = 1 := by cases s <;> rfl
lemma comp_rVz (s : Bool) : comp (rVz s) = 2 := by cases s <;> rfl
lemma comp_rT (s : Bool) : comp (rT s) = 3 := by cases s <;> rfl
lemma comp_rMy (s : Bool) : comp (rMy s) = 4 := by cases s <;> rfl
lemma comp_rMz (s : Bool) : comp (rMz s) = 5 := by cases s <;> rfl

/-- The f64 forces of the bundle, transported (exactly, in ℚ). -/
def RecBundle.xF (b : RecBundle) (x : Xport) : Q4 ℚ :=
  ⟨b.f (rN x.start), b.f (rT x.start), b.f (rMy x.start) + x.cy * b.f (rVz x.start),
    b.f (rMz x.start) + x.cz * b.f (rVy x.start)⟩

/-- The widened bound, transported. -/
def RecBundle.xW (b : RecBundle) (x : Xport) : Q4 ℚ :=
  ⟨b.w 0, b.w 3, b.w 4 + |x.cy| * b.w 2, b.w 5 + |x.cz| * b.w 1⟩

/-- The exact forces at displacements `v`, transported. -/
noncomputable def RecBundle.xEnd (b : RecBundle) (v : Fin 12 → ℝ) (x : Xport) : F4 :=
  ⟨b.exact v (rN x.start), b.exact v (rT x.start),
    b.exact v (rMy x.start) + (x.cy : ℝ) * b.exact v (rVz x.start),
    b.exact v (rMz x.start) + (x.cz : ℝ) * b.exact v (rVy x.start)⟩

/-- The end's forces `e` and bound `bd` cover the transported bundle. -/
def xOk (b : RecBundle) (x : Xport) (e bd : Q4 ℚ) : Bool :=
  decide (|e.n - (b.xF x).n| + (b.xW x).n ≤ bd.n ∧ |e.mt - (b.xF x).mt| + (b.xW x).mt ≤ bd.mt ∧
    |e.my - (b.xF x).my| + (b.xW x).my ≤ bd.my ∧ |e.mz - (b.xF x).mz| + (b.xW x).mz ≤ bd.mz)

/-- `|exact − f̃| ≤ w` for one row, as `RecBundle.sound` gives it. -/
lemma RecBundle.row (b : RecBundle) (h : b.check = true) {v : Fin 12 → ℝ} (hv : b.EngineBound v)
    (k : Fin 12) {c : Fin 6} (hc : comp k = c) : |b.exact v k - (b.f k : ℝ)| ≤ (b.w c : ℝ) := by
  have := b.sound h hv k; rwa [hc] at this

lemma abs_transport {E F x X W1 W2 c : ℝ} (h1 : |E - F| ≤ W1) (h2 : |X - x| ≤ W2) :
    |E + c * X - (F + c * x)| ≤ W1 + |c| * W2 := by
  calc |E + c * X - (F + c * x)| = |(E - F) + c * (X - x)| := by ring_nf
    _ ≤ |E - F| + |c * (X - x)| := abs_add_le _ _
    _ = |E - F| + |c| * |X - x| := by rw [abs_mul]
    _ ≤ W1 + |c| * W2 := by gcongr

lemma within_comp {E F e W bd : ℝ} (h1 : |E - F| ≤ W) (h2 : |e - F| + W ≤ bd) :
    |E - e| ≤ bd := by
  calc |E - e| = |(E - F) - (e - F)| := by ring_nf
    _ ≤ |E - F| + |e - F| := abs_sub _ _
    _ ≤ bd := by linarith

/-- **Transported recovery.** If the bundle checks and `xOk` holds, the transported exact
forces of every displacement vector within the engine's guarantee are within the bound. -/
theorem RecBundle.xwithin (b : RecBundle) (h : b.check = true) {v : Fin 12 → ℝ}
    (hv : b.EngineBound v) (x : Xport) {e bd : Q4 ℚ} (hx : xOk b x e bd = true) :
    Within (b.xEnd v x) ⟨e.n, e.mt, e.my, e.mz⟩ ⟨bd.n, bd.mt, bd.my, bd.mz⟩ := by
  obtain ⟨h1, h2, h3, h4⟩ := of_decide_eq_true hx
  have cn := b.row h hv (rN x.start) (comp_rN _)
  have ct := b.row h hv (rT x.start) (comp_rT _)
  have cmy := b.row h hv (rMy x.start) (comp_rMy _)
  have cmz := b.row h hv (rMz x.start) (comp_rMz _)
  have cvy := b.row h hv (rVy x.start) (comp_rVy _)
  have cvz := b.row h hv (rVz x.start) (comp_rVz _)
  have h1' : |(e.n : ℝ) - (b.f (rN x.start) : ℝ)| + (b.w 0 : ℝ) ≤ (bd.n : ℝ) := by
    simp only [RecBundle.xF, RecBundle.xW] at h1; exact_mod_cast h1
  have h2' : |(e.mt : ℝ) - (b.f (rT x.start) : ℝ)| + (b.w 3 : ℝ) ≤ (bd.mt : ℝ) := by
    simp only [RecBundle.xF, RecBundle.xW] at h2; exact_mod_cast h2
  have h3' : |(e.my : ℝ) - ((b.f (rMy x.start) : ℝ) + (x.cy : ℝ) * (b.f (rVz x.start) : ℝ))|
      + ((b.w 4 : ℝ) + |(x.cy : ℝ)| * (b.w 2 : ℝ)) ≤ (bd.my : ℝ) := by
    simp only [RecBundle.xF, RecBundle.xW] at h3; exact_mod_cast h3
  have h4' : |(e.mz : ℝ) - ((b.f (rMz x.start) : ℝ) + (x.cz : ℝ) * (b.f (rVy x.start) : ℝ))|
      + ((b.w 5 : ℝ) + |(x.cz : ℝ)| * (b.w 1 : ℝ)) ≤ (bd.mz : ℝ) := by
    simp only [RecBundle.xF, RecBundle.xW] at h4; exact_mod_cast h4
  refine ⟨within_comp cn h1', within_comp ct h2', ?_, ?_⟩
  · exact within_comp (abs_transport cmy cvz) h3'
  · exact within_comp (abs_transport cmz cvy) h4'

/-! ## 2. Ranges between two operating conditions -/

section Generic
variable {α : Type} [Field α] [LinearOrder α]

/-- `ka·(o − s) − kb·(p − t)`, componentwise. -/
def rangeD (ka kb : α) (o s p t : Q4 α) : Q4 α :=
  ⟨ka * (o.n - s.n) - kb * (p.n - t.n), ka * (o.mt - s.mt) - kb * (p.mt - t.mt),
    ka * (o.my - s.my) - kb * (p.my - t.my), ka * (o.mz - s.mz) - kb * (p.mz - t.mz)⟩

/-- `ka·(bs + bo) + kb·(bt + bp)`, componentwise. -/
def rangeE (ka kb : α) (bs bo bt bp : Q4 α) : Q4 α :=
  ⟨ka * (bs.n + bo.n) + kb * (bt.n + bp.n), ka * (bs.mt + bo.mt) + kb * (bt.mt + bp.mt),
    ka * (bs.my + bo.my) + kb * (bt.my + bp.my), ka * (bs.mz + bo.mz) + kb * (bt.mz + bp.mz)⟩

end Generic

/-- One member end of one range between conditions `a` and `b`. -/
structure RangeG (α : Type) where
  aA : α
  zA : α
  tA : α
  aB : α
  zB : α
  tB : α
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
  ka : α
  kb : α
  /-- held sustained, installed sustained (the held one when not kept), operating -/
  sa : Q4 α
  ia : Q4 α
  oa : Q4 α
  sb : Q4 α
  ib : Q4 α
  ob : Q4 α
  bsa : Q4 α
  bia : Q4 α
  boa : Q4 α
  bsb : Q4 α
  bib : Q4 α
  bob : Q4 α
  floor_ub : α
  eq1b : Bool
  f : α
  sc : α
  sh : α
  /-- reported (f64) -/
  sl_ub : α
  se_ub : α
  sa_lb : α
  ratio_ub : α
  /-- witnesses -/
  wsa1 : α
  wsa2 : α
  wsb1 : α
  wsb2 : α
  wia1 : α
  wia2 : α
  wib1 : α
  wib2 : α
  weH1 : α
  weH2 : α
  weH3 : α
  weI1 : α
  weI2 : α
  weI3 : α

def RangeG.map {α β : Type} (g : α → β) (r : RangeG α) : RangeG β :=
  ⟨g r.aA, g r.zA, g r.tA, g r.aB, g r.zB, g r.tB, g r.i_sus, g r.i_t_sus, g r.a_nom, g r.z_nom,
   g r.i_a, g r.i_in, g r.i_out, g r.i_t, g r.ny, g r.nz, g r.ka, g r.kb,
   r.sa.map g, r.ia.map g, r.oa.map g, r.sb.map g, r.ib.map g, r.ob.map g,
   r.bsa.map g, r.bia.map g, r.boa.map g, r.bsb.map g, r.bib.map g, r.bob.map g,
   g r.floor_ub, r.eq1b, g r.f, g r.sc, g r.sh, g r.sl_ub, g r.se_ub, g r.sa_lb, g r.ratio_ub,
   g r.wsa1, g r.wsa2, g r.wsb1, g r.wsb2, g r.wia1, g r.wia2, g r.wib1, g r.wib2,
   g r.weH1, g r.weH2, g r.weH3, g r.weI1, g r.weI2, g r.weI3⟩

section Conds
variable {α : Type} [Field α] [LinearOrder α]

def RangeG.Conds (r : RangeG α) : Prop :=
  (0 < r.aA ∧ 0 < r.zA ∧ 0 ≤ r.tA ∧ 0 < r.aB ∧ 0 < r.zB ∧ 0 ≤ r.tB ∧ 0 ≤ r.i_sus ∧
    0 ≤ r.i_t_sus) ∧
  (0 < r.a_nom ∧ 0 < r.z_nom ∧ 0 ≤ r.i_a ∧ 0 ≤ r.i_in ∧ 0 ≤ r.i_out ∧ 0 ≤ r.i_t) ∧
  0 < r.ny ^ 2 + r.nz ^ 2 ∧
  (0 ≤ r.ka ∧ 0 ≤ r.kb ∧ 0 ≤ r.f) ∧
  (r.bsa.Nonneg ∧ r.bia.Nonneg ∧ r.boa.Nonneg ∧ r.bsb.Nonneg ∧ r.bib.Nonneg ∧ r.bob.Nonneg) ∧
  -- S_L of both conditions, held and installed
  SustWit r.aA r.zA r.tA r.i_sus r.i_t_sus r.sa r.bsa r.wsa1 r.wsa2 ∧ r.wsa2 ≤ r.sl_ub ∧
  SustWit r.aB r.zB r.tB r.i_sus r.i_t_sus r.sb r.bsb r.wsb1 r.wsb2 ∧ r.wsb2 ≤ r.sl_ub ∧
  SustWit r.aA r.zA r.tA r.i_sus r.i_t_sus r.ia r.bia r.wia1 r.wia2 ∧ r.wia2 ≤ r.sl_ub ∧
  SustWit r.aB r.zB r.tB r.i_sus r.i_t_sus r.ib r.bib r.wib1 r.wib2 ∧ r.wib2 ≤ r.sl_ub ∧
  -- S_E of the range, against the held and the installed states
  ExpWit r.a_nom r.z_nom r.i_a r.i_in r.i_out r.i_t r.ny r.nz
    (rangeD r.ka r.kb r.oa r.sa r.ob r.sb) (rangeE r.ka r.kb r.bsa r.boa r.bsb r.bob)
    r.weH1 r.weH2 r.weH3 ∧ r.weH3 / 1000 ≤ r.se_ub ∧
  ExpWit r.a_nom r.z_nom r.i_a r.i_in r.i_out r.i_t r.ny r.nz
    (rangeD r.ka r.kb r.oa r.ia r.ob r.ib) (rangeE r.ka r.kb r.bia r.boa r.bib r.bob)
    r.weI1 r.weI2 r.weI3 ∧ r.weI3 / 1000 ≤ r.se_ub ∧
  -- S_A at the S_L upper bound and the floor
  0 < r.sa_lb ∧ r.sa_lb ≤ allowableG r.eq1b r.f r.sc r.sh (max r.sl_ub r.floor_ub) ∧
  -- the reported ratio bound against the witnesses
  0 ≤ r.ratio_ub ∧ r.weH3 / 1000 ≤ r.ratio_ub * r.sa_lb ∧ r.weI3 / 1000 ≤ r.ratio_ub * r.sa_lb

end Conds

abbrev Range := RangeG ℚ

instance (r : Range) : Decidable r.Conds := by unfold RangeG.Conds; infer_instance

def Range.check (r : Range) : Bool := decide r.Conds

def Range.diagnose (r : Range) : List Bool :=
  [decide (0 < r.aA ∧ 0 < r.zA ∧ 0 ≤ r.tA ∧ 0 < r.aB ∧ 0 < r.zB ∧ 0 ≤ r.tB ∧ 0 ≤ r.i_sus ∧
    0 ≤ r.i_t_sus),
   decide (SustWit r.aA r.zA r.tA r.i_sus r.i_t_sus r.sa r.bsa r.wsa1 r.wsa2 ∧ r.wsa2 ≤ r.sl_ub),
   decide (SustWit r.aB r.zB r.tB r.i_sus r.i_t_sus r.sb r.bsb r.wsb1 r.wsb2 ∧ r.wsb2 ≤ r.sl_ub),
   decide (SustWit r.aA r.zA r.tA r.i_sus r.i_t_sus r.ia r.bia r.wia1 r.wia2 ∧ r.wia2 ≤ r.sl_ub),
   decide (SustWit r.aB r.zB r.tB r.i_sus r.i_t_sus r.ib r.bib r.wib1 r.wib2 ∧ r.wib2 ≤ r.sl_ub),
   decide (ExpWit r.a_nom r.z_nom r.i_a r.i_in r.i_out r.i_t r.ny r.nz
    (rangeD r.ka r.kb r.oa r.sa r.ob r.sb) (rangeE r.ka r.kb r.bsa r.boa r.bsb r.bob)
    r.weH1 r.weH2 r.weH3 ∧ r.weH3 / 1000 ≤ r.se_ub),
   decide (ExpWit r.a_nom r.z_nom r.i_a r.i_in r.i_out r.i_t r.ny r.nz
    (rangeD r.ka r.kb r.oa r.ia r.ob r.ib) (rangeE r.ka r.kb r.bia r.boa r.bib r.bob)
    r.weI1 r.weI2 r.weI3 ∧ r.weI3 / 1000 ≤ r.se_ub),
   decide (0 < r.sa_lb ∧ r.sa_lb ≤ allowableG r.eq1b r.f r.sc r.sh (max r.sl_ub r.floor_ub)),
   decide (0 ≤ r.ratio_ub ∧ r.weH3 / 1000 ≤ r.ratio_ub * r.sa_lb ∧
    r.weI3 / 1000 ≤ r.ratio_ub * r.sa_lb)]

theorem range_conds_cast (r : Range) (h : r.Conds) : (r.map (fun q : ℚ => (q : ℝ))).Conds := by
  obtain ⟨c1, c2, c3, c4, c5, c6, c7, c8, c9, c10, c11, c12, c13, c14, c15, c16, c17, c18,
    c19, c20, c21, c22⟩ := h
  have c19' : ((r.sa_lb : ℚ) : ℝ) ≤ allowableG r.eq1b (r.f : ℝ) (r.sc : ℝ) (r.sh : ℝ)
      (max (r.sl_ub : ℝ) (r.floor_ub : ℝ)) := by
    rw [← Rat.cast_max, ← cast_allowableG]; exact_mod_cast c19
  unfold RangeG.Conds
  simp only [RangeG.map, SustWit, ExpWit, SqWit, SqWitS, Q4.Nonneg, Q4.map, rangeD, rangeE]
    at c1 c2 c3 c4 c5 c6 c7 c8 c9 c10 c11 c12 c13 c14 c15 c16 c17 c18 c20 c21 c22 ⊢
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, c19', ?_, ?_, ?_⟩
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
  · exact_mod_cast c15
  · exact_mod_cast c16
  · exact_mod_cast c17
  · exact_mod_cast c18
  · exact_mod_cast c20
  · exact_mod_cast c21
  · exact_mod_cast c22

/-! ### Over ℝ -/

def F4.ofQ (x : Q4 ℝ) : F4 := ⟨x.n, x.mt, x.my, x.mz⟩

/-- The exact range `ka·(o − s) − kb·(p − t)` of exact states. -/
def rangeF (ka kb : ℝ) (o s p t : F4) : F4 :=
  ⟨ka * (o.n - s.n) - kb * (p.n - t.n), ka * (o.mt - s.mt) - kb * (p.mt - t.mt),
    ka * (o.my - s.my) - kb * (p.my - t.my), ka * (o.mz - s.mz) - kb * (p.mz - t.mz)⟩

lemma abs_range_le {ka kb o o' s s' p p' t t' bo bs bp bt : ℝ} (hka : 0 ≤ ka) (hkb : 0 ≤ kb)
    (ho : |o' - o| ≤ bo) (hs : |s' - s| ≤ bs) (hp : |p' - p| ≤ bp) (ht : |t' - t| ≤ bt) :
    |ka * (o' - s') - kb * (p' - t') - (ka * (o - s) - kb * (p - t))|
      ≤ ka * (bs + bo) + kb * (bt + bp) := by
  have e : ka * (o' - s') - kb * (p' - t') - (ka * (o - s) - kb * (p - t))
      = ka * ((o' - o) - (s' - s)) - kb * ((p' - p) - (t' - t)) := by ring
  rw [e]
  have h1 : |(o' - o) - (s' - s)| ≤ bs + bo := by
    have := abs_sub (o' - o) (s' - s); linarith
  have h2 : |(p' - p) - (t' - t)| ≤ bt + bp := by
    have := abs_sub (p' - p) (t' - t); linarith
  calc |ka * ((o' - o) - (s' - s)) - kb * ((p' - p) - (t' - t))|
      ≤ |ka * ((o' - o) - (s' - s))| + |kb * ((p' - p) - (t' - t))| := abs_sub _ _
    _ = ka * |(o' - o) - (s' - s)| + kb * |(p' - p) - (t' - t)| := by
        rw [abs_mul, abs_mul, abs_of_nonneg hka, abs_of_nonneg hkb]
    _ ≤ ka * (bs + bo) + kb * (bt + bp) := by gcongr

/-- The section `S_E` uses (condition a's nominal section, enveloped SIFs). -/
noncomputable def RangeG.sec (r : RangeG ℝ) : Sec :=
  ⟨r.a_nom, r.z_nom, r.i_a, r.i_in, r.i_out, r.i_t, r.ny / hypot r.ny r.nz, r.nz / hypot r.ny r.nz⟩

/-- The exact S_L that sets S_A: the largest of both conditions' held and installed states. -/
noncomputable def RangeG.slExact (r : RangeG ℝ) (sa ia sb ib : F4) : ℝ :=
  max (max (sustainedF r.aA r.zA r.tA r.i_sus r.i_t_sus sa) (sustainedF r.aB r.zB r.tB r.i_sus r.i_t_sus sb))
      (max (sustainedF r.aA r.zA r.tA r.i_sus r.i_t_sus ia) (sustainedF r.aB r.zB r.tB r.i_sus r.i_t_sus ib))

/-- The exact S_E of the range: the larger of the held and installed ranges. -/
noncomputable def RangeG.seExact (r : RangeG ℝ) (sa ia oa sb ib ob : F4) : ℝ :=
  max (expansionF r.sec (rangeF r.ka r.kb oa sa ob sb) ⟨0, 0, 0, 0⟩)
      (expansionF r.sec (rangeF r.ka r.kb oa ia ob ib) ⟨0, 0, 0, 0⟩)

/-- The exact ratio of the range, with `S_A` multiplied by `scale` (eq. (1d); 1 if none). -/
noncomputable def RangeG.ratioExact (r : RangeG ℝ) (sa ia oa sb ib ob : F4) (floor' scale : ℝ) : ℝ :=
  r.seExact sa ia oa sb ib ob /
    (scale * allowableRange r.eq1b r.f r.sc r.sh (max (r.slExact sa ia sb ib) floor'))

/-- **Range soundness over ℝ.** -/
theorem range_conds_sound (r : RangeG ℝ) (h : r.Conds) {sa ia oa sb ib ob : F4} {floor' scale : ℝ}
    (hsa : Within sa (F4.ofQ r.sa) (F4.ofQ r.bsa)) (hia : Within ia (F4.ofQ r.ia) (F4.ofQ r.bia))
    (hoa : Within oa (F4.ofQ r.oa) (F4.ofQ r.boa)) (hsb : Within sb (F4.ofQ r.sb) (F4.ofQ r.bsb))
    (hib : Within ib (F4.ofQ r.ib) (F4.ofQ r.bib)) (hob : Within ob (F4.ofQ r.ob) (F4.ofQ r.bob))
    (hfl : floor' ≤ r.floor_ub) (hsc : 0 < scale) :
    r.ratioExact sa ia oa sb ib ob floor' scale ≤ r.ratio_ub / scale := by
  obtain ⟨⟨haA, hzA, htA, haB, hzB, htB, his, hit⟩, ⟨hA, hZ, hia', hii, hio, hitt⟩, hunit,
    ⟨hka, hkb, hf⟩, ⟨bsa, bia, boa, bsb, bib, bob⟩, wsa, hwsa, wsb, hwsb, wia, hwia, wib, hwib,
    weH, hweH, weI, hweI, hsa0, hsaA, hr0, hre1, hre2⟩ := h
  have hp : 0 < hypot r.ny r.nz := Real.sqrt_pos.mpr hunit
  have hsec : Sec.Ok r.sec := ⟨hA, hZ, hia', hii, hio, hitt, normalized_unit _ _ hp⟩
  -- S_L
  have s1 := le_trans (le_trans (sustainedF_le_UB haA hzA htA his hit hsa)
    (sustainedUB_le_wit haA hzA htA his hit bsa.1 bsa.2.1 wsa)) hwsa
  have s2 := le_trans (le_trans (sustainedF_le_UB haB hzB htB his hit hsb)
    (sustainedUB_le_wit haB hzB htB his hit bsb.1 bsb.2.1 wsb)) hwsb
  have s3 := le_trans (le_trans (sustainedF_le_UB haA hzA htA his hit hia)
    (sustainedUB_le_wit haA hzA htA his hit bia.1 bia.2.1 wia)) hwia
  have s4 := le_trans (le_trans (sustainedF_le_UB haB hzB htB his hit hib)
    (sustainedUB_le_wit haB hzB htB his hit bib.1 bib.2.1 wib)) hwib
  have hsl : r.slExact sa ia sb ib ≤ r.sl_ub := max_le (max_le s1 s2) (max_le s3 s4)
  -- S_E
  have se_of : ∀ (s t : F4) (S T bS bT : Q4 ℝ) (w1 w2 w3 : ℝ),
      Within s (F4.ofQ S) (F4.ofQ bS) → Within t (F4.ofQ T) (F4.ofQ bT) →
      bS.Nonneg → bT.Nonneg →
      ExpWit r.a_nom r.z_nom r.i_a r.i_in r.i_out r.i_t r.ny r.nz
        (rangeD r.ka r.kb r.oa S r.ob T) (rangeE r.ka r.kb bS r.boa bT r.bob) w1 w2 w3 →
      expansionF r.sec (rangeF r.ka r.kb oa s ob t) ⟨0, 0, 0, 0⟩ ≤ w3 / 1000 := by
    intro s t S T bS bT w1 w2 w3 hs ht hbS hbT hw
    have e1 : expansionF r.sec (rangeF r.ka r.kb oa s ob t) ⟨0, 0, 0, 0⟩ ≤
        expansionF r.sec (F4.ofQ (rangeD r.ka r.kb r.oa S r.ob T))
          (F4.ofQ (rangeE r.ka r.kb bS r.boa bT r.bob)) := by
      unfold expansionF
      simp only [rangeF, F4.ofQ, rangeD, rangeE]
      exact expansion_upper_bound r.sec hsec
        (abs_range_le hka hkb hoa.1 hs.1 hob.1 ht.1)
        (abs_range_le hka hkb hoa.2.1 hs.2.1 hob.2.1 ht.2.1)
        (abs_range_le hka hkb hoa.2.2.1 hs.2.2.1 hob.2.2.1 ht.2.2.1)
        (abs_range_le hka hkb hoa.2.2.2 hs.2.2.2 hob.2.2.2 ht.2.2.2)
    have e2 := expansion_le_wit r.sec hsec hp rfl rfl
      (d := F4.ofQ (rangeD r.ka r.kb r.oa S r.ob T))
      (e := F4.ofQ (rangeE r.ka r.kb bS r.boa bT r.bob))
      (by simp only [F4.ofQ, rangeE]
          exact add_nonneg (mul_nonneg hka (add_nonneg hbS.1 boa.1))
            (mul_nonneg hkb (add_nonneg hbT.1 bob.1)))
      (by simp only [F4.ofQ, rangeE]
          exact add_nonneg (mul_nonneg hka (add_nonneg hbS.2.1 boa.2.1))
            (mul_nonneg hkb (add_nonneg hbT.2.1 bob.2.1)))
      hw
    exact le_trans e1 e2
  have se1 := se_of sa sb r.sa r.sb r.bsa r.bsb _ _ _ hsa hsb bsa bsb weH
  have se2 := se_of ia ib r.ia r.ib r.bia r.bib _ _ _ hia hib bia bib weI
  have hse : r.seExact sa ia oa sb ib ob ≤ r.ratio_ub * r.sa_lb :=
    max_le (le_trans se1 hre1) (le_trans se2 hre2)
  have se0 : 0 ≤ r.seExact sa ia oa sb ib ob :=
    le_trans (expansion_nonneg _ _ _ _ _ _ _ _ _) (le_max_left _ _)
  -- S_A
  have hAeq : allowableG r.eq1b r.f r.sc r.sh (max r.sl_ub r.floor_ub)
      = allowableRange r.eq1b r.f r.sc r.sh (max r.sl_ub r.floor_ub) := by
    cases hb : r.eq1b <;> simp [allowableG, allowableRange, sa1b, sa1a] <;> norm_num
  rw [hAeq] at hsaA
  have hanti : allowableRange r.eq1b r.f r.sc r.sh (max r.sl_ub r.floor_ub) ≤
      allowableRange r.eq1b r.f r.sc r.sh (max (r.slExact sa ia sb ib) floor') :=
    allowableRange_antitone_sl r.eq1b hf (max_le_max hsl hfl)
  have hA0 : 0 < allowableRange r.eq1b r.f r.sc r.sh (max (r.slExact sa ia sb ib) floor') :=
    lt_of_lt_of_le hsa0 (le_trans hsaA hanti)
  unfold RangeG.ratioExact
  rw [mul_comm scale, ← div_div]
  apply div_le_div_of_nonneg_right _ hsc.le
  calc r.seExact sa ia oa sb ib ob /
        allowableRange r.eq1b r.f r.sc r.sh (max (r.slExact sa ia sb ib) floor')
      ≤ r.seExact sa ia oa sb ib ob / r.sa_lb :=
        div_le_div_of_nonneg_left se0 hsa0 (le_trans hsaA hanti)
    _ ≤ r.ratio_ub := by rw [div_le_iff₀ hsa0]; exact hse

theorem Range.check_sound (r : Range) (h : r.check = true) {sa ia oa sb ib ob : F4}
    {floor' scale : ℝ}
    (hsa : Within sa (F4.ofQ (r.sa.map (fun q : ℚ => (q : ℝ)))) (F4.ofQ (r.bsa.map (fun q : ℚ => (q : ℝ)))))
    (hia : Within ia (F4.ofQ (r.ia.map (fun q : ℚ => (q : ℝ)))) (F4.ofQ (r.bia.map (fun q : ℚ => (q : ℝ)))))
    (hoa : Within oa (F4.ofQ (r.oa.map (fun q : ℚ => (q : ℝ)))) (F4.ofQ (r.boa.map (fun q : ℚ => (q : ℝ)))))
    (hsb : Within sb (F4.ofQ (r.sb.map (fun q : ℚ => (q : ℝ)))) (F4.ofQ (r.bsb.map (fun q : ℚ => (q : ℝ)))))
    (hib : Within ib (F4.ofQ (r.ib.map (fun q : ℚ => (q : ℝ)))) (F4.ofQ (r.bib.map (fun q : ℚ => (q : ℝ)))))
    (hob : Within ob (F4.ofQ (r.ob.map (fun q : ℚ => (q : ℝ)))) (F4.ofQ (r.bob.map (fun q : ℚ => (q : ℝ)))))
    (hfl : floor' ≤ (r.floor_ub : ℝ)) (hsc : 0 < scale) :
    (r.map (fun q : ℚ => (q : ℝ))).ratioExact sa ia oa sb ib ob floor' scale ≤ (r.ratio_ub : ℝ) / scale :=
  range_conds_sound _ (range_conds_cast r (of_decide_eq_true h)) hsa hia hoa hsb hib hob hfl hsc

/-! ## 3. The full model -/

/-- An end of `m`, tied to the recovery bundles of its held, installed and operating states
(through a transport, the identity for an ordinary end), and the eq. (1d) scale of its
edge in its condition (1 when none). -/
structure XLink where
  e : Nat
  s : Nat
  i : Nat
  o : Nat
  x : Xport
  sc : ℚ

/-- One end of one range: its key (element, side, friction case) and its bundle. -/
structure RangeEnd where
  key : EndKey
  r : Range

/-- A range end, tied to the six recovery bundles of its states, and its eq. (1d) scale. -/
structure RLink where
  k : Nat
  sa : Nat
  ia : Nat
  oa : Nat
  sb : Nat
  ib : Nat
  ob : Nat
  x : Xport
  sc : ℚ

/-- The supplied geometry and solve inventory are inputs to the certificate. -/
structure Rigid where
  elem : Nat
  branch : Nat
  start : Bool
  radius : ℚ

structure FullModel where
  m : Model
  recs : List RecBundle
  links : List XLink
  ranges : List RangeEnd
  rlinks : List RLink
  /-- Recovery order: condition, friction case, load (0 held, 1 operating, 2 installed). -/
  origins : List (Nat × Nat × Nat)
  rigids : List Rigid
  cases : List Nat
  members : List Nat
  endPlan : List (Nat × EndKey × ℚ)
  rangePlan : List (Nat × Nat × EndKey × ℚ)

/-- Reconstruct the permitted transfer from the branch table, including the end sign. -/
def FullModel.transfer (F : FullModel) (key : EndKey) : Nat × Xport :=
  match F.rigids.find? (fun r => r.elem == key.elem) with
  | none => (key.elem, ⟨key.start, 0, 0⟩)
  | some r =>
    let arm := if key.start != r.start then 0 else if r.start then -r.radius else r.radius
    (r.branch, ⟨r.start, arm, -arm⟩)

def FullModel.stateOk (F : FullModel) (idx elem c k load : Nat) (x : Xport) (value : Q4 ℚ) : Bool :=
  match F.recs[idx]? with
  | none => false
  | some b =>
    F.origins[idx]? == some (c, k, load) && b.elem == elem &&
    (!(decide (x.cy = 0 ∧ x.cz = 0)) || Q4.eqb value (b.endQ x.start))

def FullModel.tripleOk (F : FullModel) (key : EndKey) (c : Nat) (x : Xport)
    (s i o : Nat) (vs vi vo : Q4 ℚ) : Bool :=
  let (elem, expected) := F.transfer key
  let k := min key.case_ (F.cases[c]?.getD 0 - 1)
  let inst := if F.origins.contains (c, k, 2) then 2 else 0
  decide (x = expected) && F.stateOk s elem c k 0 x vs &&
    F.stateOk i elem c k inst x vi && F.stateOk o elem c k 1 x vo

def FullModel.endIdentity (F : FullModel) (l : XLink) : Bool :=
  match F.endPlan[l.e]?, F.m.ends[l.e]? with
  | some (c, key, sc), some e =>
    decide (key = e.key ∧ sc = l.sc) && F.tripleOk key c l.x l.s l.i l.o e.b.sus e.b.inst e.b.ope
  | _, _ => false

def FullModel.rangeIdentity (F : FullModel) (l : RLink) : Bool :=
  match F.rangePlan[l.k]?, F.ranges[l.k]? with
  | some (a, b, key, sc), some q =>
    decide (key = q.key ∧ sc = l.sc) &&
    F.tripleOk key a l.x l.sa l.ia l.oa q.r.sa q.r.ia q.r.oa &&
    F.tripleOk key b l.x l.sb l.ib l.ob q.r.sb q.r.ib q.r.ob
  | _, _ => false

/-- Both ends of every member, for every case and every distinct condition pair.
A single-case condition reuses its last case when paired with a longer envelope. -/
def FullModel.inventoryOk (F : FullModel) : Bool :=
  let cs := List.range F.cases.length
  let ends : List (Nat × Nat × Nat × Bool) := F.endPlan.map fun (c, k, _) => (c, k.case_, k.elem, k.start)
  let ranges : List (Nat × Nat × Nat × Nat × Bool) := F.rangePlan.map fun (a, b, k, _) => (min a b, max a b, k.case_, k.elem, k.start)
  let pairs := cs.flatMap fun a => (cs.filter (a < ·)).map fun b => (a,b)
  let count := fun (c : Nat) => F.cases[c]?.getD 0
  !F.members.isEmpty && !F.cases.isEmpty && F.cases.all (· > 0) &&
  decide F.members.Nodup && decide (F.rigids.map Rigid.elem).Nodup &&
  F.rigids.all (fun r => decide (0 < r.radius) && F.members.contains r.elem &&
    F.members.contains r.branch && !(F.rigids.any (fun t => t.elem == r.branch))) &&
  ends.length == F.m.ends.length && ends.length == 2 * F.members.length * F.cases.sum &&
  ranges.length == F.ranges.length &&
  ranges.length == 2 * F.members.length * (pairs.map fun (a,b) => max (count a) (count b)).sum &&
  ends.all (fun (c,k,m,_) => k < count c && F.members.contains m) &&
  ranges.all (fun (a,b,k,m,_) => a < b && b < cs.length && k < max (count a) (count b) &&
    F.members.contains m) &&
  decide ends.Nodup && decide ranges.Nodup

def FullModel.audit (F : FullModel) : Bool :=
  F.inventoryOk && F.origins.length == F.recs.length &&
  F.links.map XLink.e == List.range F.m.ends.length &&
  F.rlinks.map RLink.k == List.range F.ranges.length &&
  F.links.all F.endIdentity && F.rlinks.all F.rangeIdentity

/-- `0 < scale ≤ 1` and `ub / scale ≤ max_ub`. -/
def scaleOk (ub max_ub sc : ℚ) : Bool := decide (0 < sc ∧ sc ≤ 1 ∧ ub ≤ max_ub * sc)

def FullModel.xlinkAt (F : FullModel) (l : XLink) : Bool :=
  match F.m.ends[l.e]?, F.recs[l.s]?, F.recs[l.i]?, F.recs[l.o]? with
  | some e, some rs, some ri, some ro =>
    xOk rs l.x e.b.sus e.b.b_sus && xOk ri l.x e.b.inst e.b.b_inst &&
    xOk ro l.x e.b.ope e.b.b_ope && scaleOk e.b.ratio_ub F.m.max_ub l.sc
  | _, _, _, _ => false

def FullModel.rlinkAt (F : FullModel) (l : RLink) : Bool :=
  match F.ranges[l.k]?, F.recs[l.sa]?, F.recs[l.ia]?, F.recs[l.oa]?, F.recs[l.sb]?,
    F.recs[l.ib]?, F.recs[l.ob]? with
  | some q, some a1, some a2, some a3, some b1, some b2, some b3 =>
    xOk a1 l.x q.r.sa q.r.bsa && xOk a2 l.x q.r.ia q.r.bia && xOk a3 l.x q.r.oa q.r.boa &&
    xOk b1 l.x q.r.sb q.r.bsb && xOk b2 l.x q.r.ib q.r.bib && xOk b3 l.x q.r.ob q.r.bob &&
    scaleOk q.r.ratio_ub F.m.max_ub l.sc
  | _, _, _, _, _, _, _ => false

/-- The range's floor is at least the S_L bound of every recorded condition at the same end. -/
def FullModel.rangeFloorOk (F : FullModel) (q : RangeEnd) : Bool :=
  F.m.ends.all (fun e => !(decide (e.key = q.key)) || decide (e.b.sl_ub ≤ q.r.floor_ub))

def FullModel.check (F : FullModel) : Bool :=
  (F.audit && F.m.check) && F.recs.all (fun r => r.check) && F.links.all F.xlinkAt &&
  (List.range F.m.ends.length).all (fun k => F.links.any (fun l => l.e == k)) &&
  F.ranges.all (fun q => q.r.check) && F.ranges.all F.rangeFloorOk &&
  F.rlinks.all F.rlinkAt &&
  (List.range F.ranges.length).all (fun k => F.rlinks.any (fun l => l.k == k))

theorem FullModel.audited (F : FullModel) (h : F.check = true) : F.audit = true := by
  simp only [FullModel.check, Bool.and_eq_true] at h
  exact h.1.1.1.1.1.1.1.1

#print axioms FullModel.audited

/-- Every end and every range end is linked. -/
theorem FullModel.covers (F : FullModel) (h : F.check = true) :
    (∀ k < F.m.ends.length, ∃ l ∈ F.links, l.e = k) ∧
    (∀ k < F.ranges.length, ∃ l ∈ F.rlinks, l.k = k) := by
  simp only [FullModel.check, Bool.and_eq_true, List.all_eq_true, List.any_eq_true,
    beq_iff_eq, List.mem_range] at h
  exact ⟨h.1.1.1.1.2, h.2⟩

/-- **End soundness, transported and scaled.** If the full model checks, then for every
linked end, all exact displacement vectors of the linked members within the engine's
guarantee, and every exact floor at most `floor_ub`, the exact B31.3 ratio of the end at the
transported exact forces, divided by the eq. (1d) scale of the link, is at most the reported
`max_ratio_upper_bound`. -/
theorem FullModel.end_sound (F : FullModel) (h : F.check = true) {l : XLink} (hl : l ∈ F.links)
    {e : ModelEnd} {rs ri ro : RecBundle} (he : F.m.ends[l.e]? = some e)
    (hs : F.recs[l.s]? = some rs) (hi : F.recs[l.i]? = some ri) (ho : F.recs[l.o]? = some ro)
    {vs vi vo : Fin 12 → ℝ} (hvs : rs.EngineBound vs) (hvi : ri.EngineBound vi)
    (hvo : ro.EngineBound vo) {floor' : ℝ} (hfl : floor' ≤ (e.b.floor_ub : ℝ)) :
    (e.b.map (fun q : ℚ => (q : ℝ))).toEnd.ratioExact (rs.xEnd vs l.x) (ri.xEnd vi l.x)
      (ro.xEnd vo l.x) floor' / (l.sc : ℝ) ≤ (F.m.max_ub : ℝ) := by
  simp only [FullModel.check, Bool.and_eq_true, List.all_eq_true] at h
  obtain ⟨⟨⟨⟨⟨⟨⟨⟨-, hm⟩, hr⟩, hlk⟩, -⟩, -⟩, -⟩, -⟩, -⟩ := h
  have hla := hlk l hl
  simp only [FullModel.xlinkAt, he, hs, hi, ho, Bool.and_eq_true] at hla
  obtain ⟨⟨⟨x1, x2⟩, x3⟩, hsc⟩ := hla
  obtain ⟨hsc0, -, hub⟩ := of_decide_eq_true hsc
  have hmc : e.b.check = true := by
    simp only [Model.check, Bool.and_eq_true, List.all_eq_true] at hm
    exact hm.1.1 e (List.mem_of_getElem? he)
  have key := e.b.check_sound hmc
    (rs.xwithin (hr rs (List.mem_of_getElem? hs)) hvs l.x x1)
    (ri.xwithin (hr ri (List.mem_of_getElem? hi)) hvi l.x x2)
    (ro.xwithin (hr ro (List.mem_of_getElem? ho)) hvo l.x x3) hfl
  have hsc0' : (0 : ℝ) < l.sc := by exact_mod_cast hsc0
  have hub' : (e.b.ratio_ub : ℝ) ≤ (F.m.max_ub : ℝ) * (l.sc : ℝ) := by exact_mod_cast hub
  rw [div_le_iff₀ hsc0']
  exact le_trans key hub'

/-- **Range soundness.** If the full model checks, then for every linked range end, all
exact displacement vectors of the six linked members (held, installed and operating states
of both conditions) within the engine's guarantee, and every exact floor at most
`floor_ub`, the exact range ratio with `S_A` multiplied by the link's eq. (1d) scale is at
most the reported `max_ratio_upper_bound`. -/
theorem FullModel.range_sound (F : FullModel) (h : F.check = true) {l : RLink}
    (hl : l ∈ F.rlinks) {q : RangeEnd} {a1 a2 a3 b1 b2 b3 : RecBundle}
    (hq : F.ranges[l.k]? = some q) (h1 : F.recs[l.sa]? = some a1) (h2 : F.recs[l.ia]? = some a2)
    (h3 : F.recs[l.oa]? = some a3) (h4 : F.recs[l.sb]? = some b1) (h5 : F.recs[l.ib]? = some b2)
    (h6 : F.recs[l.ob]? = some b3) {v1 v2 v3 v4 v5 v6 : Fin 12 → ℝ}
    (hv1 : a1.EngineBound v1) (hv2 : a2.EngineBound v2) (hv3 : a3.EngineBound v3)
    (hv4 : b1.EngineBound v4) (hv5 : b2.EngineBound v5) (hv6 : b3.EngineBound v6)
    {floor' : ℝ} (hfl : floor' ≤ (q.r.floor_ub : ℝ)) :
    (q.r.map (fun x : ℚ => (x : ℝ))).ratioExact (a1.xEnd v1 l.x) (a2.xEnd v2 l.x)
      (a3.xEnd v3 l.x) (b1.xEnd v4 l.x) (b2.xEnd v5 l.x) (b3.xEnd v6 l.x) floor' (l.sc : ℝ)
      ≤ (F.m.max_ub : ℝ) := by
  simp only [FullModel.check, Bool.and_eq_true, List.all_eq_true] at h
  obtain ⟨⟨⟨⟨⟨⟨⟨-, hr⟩, -⟩, -⟩, hrc⟩, -⟩, hrl⟩, -⟩ := h
  have hla := hrl l hl
  simp only [FullModel.rlinkAt, hq, h1, h2, h3, h4, h5, h6, Bool.and_eq_true] at hla
  obtain ⟨⟨⟨⟨⟨⟨x1, x2⟩, x3⟩, x4⟩, x5⟩, x6⟩, hsc⟩ := hla
  obtain ⟨hsc0, -, hub⟩ := of_decide_eq_true hsc
  have hsc0' : (0 : ℝ) < l.sc := by exact_mod_cast hsc0
  have hub' : (q.r.ratio_ub : ℝ) ≤ (F.m.max_ub : ℝ) * (l.sc : ℝ) := by exact_mod_cast hub
  have key := q.r.check_sound (hrc q (List.mem_of_getElem? hq))
    (a1.xwithin (hr a1 (List.mem_of_getElem? h1)) hv1 l.x x1)
    (a2.xwithin (hr a2 (List.mem_of_getElem? h2)) hv2 l.x x2)
    (a3.xwithin (hr a3 (List.mem_of_getElem? h3)) hv3 l.x x3)
    (b1.xwithin (hr b1 (List.mem_of_getElem? h4)) hv4 l.x x4)
    (b2.xwithin (hr b2 (List.mem_of_getElem? h5)) hv5 l.x x5)
    (b3.xwithin (hr b3 (List.mem_of_getElem? h6)) hv6 l.x x6) hfl hsc0'
  exact le_trans key (by rw [div_le_iff₀ hsc0']; exact hub')

/-- **Range floor coverage.** The floor of a range end is at least the exact S_L of every
recorded condition at the same end (each in an admissible state). -/
theorem FullModel.range_floor_sound (F : FullModel) (h : F.check = true) {q : RangeEnd}
    (hq : q ∈ F.ranges) {e' : ModelEnd} (he' : e' ∈ F.m.ends) (hk : e'.key = q.key)
    {sus' inst' ope' : F4} (ha : e'.b.Admits sus' inst' ope') :
    e'.b.slExact sus' inst' ≤ (q.r.floor_ub : ℝ) := by
  simp only [FullModel.check, Bool.and_eq_true, List.all_eq_true] at h
  obtain ⟨⟨⟨⟨⟨⟨⟨⟨-, hm⟩, -⟩, -⟩, -⟩, -⟩, hfl⟩, -⟩, -⟩ := h
  have hmc : e'.b.check = true := by
    simp only [Model.check, Bool.and_eq_true, List.all_eq_true] at hm
    exact hm.1.1 e' he'
  have h1 := hfl q hq
  simp only [FullModel.rangeFloorOk, List.all_eq_true] at h1
  have h2 := h1 e' he'
  simp only [hk, decide_true, Bool.not_true, Bool.false_or, decide_eq_true_eq] at h2
  exact le_trans (e'.b.sl_sound hmc ha) (by exact_mod_cast h2)

end PipingCert

#print axioms PipingCert.RecBundle.xwithin
#print axioms PipingCert.range_conds_sound
#print axioms PipingCert.Range.check_sound
#print axioms PipingCert.FullModel.covers
#print axioms PipingCert.FullModel.end_sound
#print axioms PipingCert.FullModel.range_sound
#print axioms PipingCert.FullModel.range_floor_sound
