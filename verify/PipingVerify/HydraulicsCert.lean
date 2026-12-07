/-
Soundness of hydraulic certificates (nodal mass balance + loop energy closure)
and the general coercivity / linear-system a posteriori error-bound lemma.

Mirrors `piping-hydraulics::HydraulicCertificate` and connects to the certified
linear FEM error bound in `dedaliano-engine` / Stabileo `Certify.Basic`.
-/
import PipingVerify.Incidence

open Matrix Finset

namespace PipingVerify

/-! ### Real-valued incidence matrix -/

/-- Real-valued signed incidence matrix `A ∈ ℝ^{n × m}`, lifting `incidence G`. -/
def incidenceR {n m : ℕ} (G : PipeGraph n m) : Matrix (Fin n) (Fin m) ℝ :=
  fun v e =>
    (if v = G.dst e then (1 : ℝ) else 0) - (if v = G.src e then (1 : ℝ) else 0)

lemma incidenceR_eq_cast {n m : ℕ} (G : PipeGraph n m) (v : Fin n) (e : Fin m) :
    incidenceR G v e = (incidence G v e : ℝ) := by
  unfold incidenceR incidence
  by_cases hd : v = G.dst e <;> by_cases hs : v = G.src e <;> simp [hd, hs]

lemma incidenceR_col_sum_zero {n m : ℕ} (G : PipeGraph n m) (e : Fin m) :
    ∑ v : Fin n, incidenceR G v e = 0 := by
  unfold incidenceR
  rw [Finset.sum_sub_distrib]
  simp [Finset.sum_ite_eq']

lemma sum_incidenceR_mulVec_zero {n m : ℕ} (G : PipeGraph n m) (q : Fin m → ℝ) :
    ∑ v : Fin n, (incidenceR G *ᵥ q) v = 0 := by
  simp only [Matrix.mulVec, dotProduct]
  rw [Finset.sum_comm]
  refine Finset.sum_eq_zero fun e _ => ?_
  rw [← Finset.sum_mul, incidenceR_col_sum_zero, zero_mul]

lemma nodal_residual_bound_real {n m : ℕ}
    (G : PipeGraph n m) (q : Fin m → ℝ) (d : Fin n → ℝ) {ε : ℝ}
    (hres : ∀ v : Fin n, |(incidenceR G *ᵥ q) v - d v| ≤ ε) :
    |∑ v : Fin n, d v| ≤ (n : ℝ) * ε := by
  have hsum : ∑ v : Fin n, ((incidenceR G *ᵥ q) v - d v) = -∑ v : Fin n, d v := by
    rw [Finset.sum_sub_distrib, sum_incidenceR_mulVec_zero, zero_sub]
  have hconst : ∑ _v : Fin n, ε = (n : ℝ) * ε := by
    simp [Finset.sum_const, nsmul_eq_mul]
  have hupper : ∑ v : Fin n, ((incidenceR G *ᵥ q) v - d v) ≤ (n : ℝ) * ε := by
    calc ∑ v : Fin n, ((incidenceR G *ᵥ q) v - d v)
        ≤ ∑ _v : Fin n, ε := Finset.sum_le_sum fun v _ => (abs_le.mp (hres v)).2
      _ = (n : ℝ) * ε := hconst
  have hlower : -((n : ℝ) * ε) ≤ ∑ v : Fin n, ((incidenceR G *ᵥ q) v - d v) := by
    calc -((n : ℝ) * ε)
        = -(∑ _v : Fin n, ε) := by rw [hconst]
      _ = ∑ _v : Fin n, (-ε) := by rw [Finset.sum_neg_distrib]
      _ ≤ ∑ v : Fin n, ((incidenceR G *ᵥ q) v - d v) :=
          Finset.sum_le_sum fun v _ => (abs_le.mp (hres v)).1
  rw [hsum] at hupper hlower
  exact abs_le.mpr ⟨by linarith, by linarith⟩

/-! ### Oriented walks and closed cycles -/

/-- An oriented traversal of a pipe edge: `forward = true` traverses `src → dst`,
and `forward = false` traverses `dst → src`. -/
structure OrientedEdge (m : ℕ) where
  edge : Fin m
  forward : Bool

/-- Starting junction of an oriented edge in `G`. -/
def OrientedEdge.startVertex {n m : ℕ} (G : PipeGraph n m) (oe : OrientedEdge m) : Fin n :=
  if oe.forward then G.src oe.edge else G.dst oe.edge

/-- Ending junction of an oriented edge in `G`. -/
def OrientedEdge.endVertex {n m : ℕ} (G : PipeGraph n m) (oe : OrientedEdge m) : Fin n :=
  if oe.forward then G.dst oe.edge else G.src oe.edge

/-- Orientation sign: `+1` along `src → dst`, `-1` along `dst → src`. -/
def OrientedEdge.sign {m : ℕ} (oe : OrientedEdge m) : ℝ :=
  if oe.forward then 1 else -1

lemma abs_oriented_sign {m : ℕ} (oe : OrientedEdge m) : |oe.sign| = 1 := by
  cases h : oe.forward <;> simp [OrientedEdge.sign, h]

lemma oriented_head_diff {n m : ℕ} (G : PipeGraph n m) (H : Fin n → ℝ) (oe : OrientedEdge m) :
    oe.sign * (H (G.src oe.edge) - H (G.dst oe.edge)) =
      H (oe.startVertex G) - H (oe.endVertex G) := by
  cases h : oe.forward <;>
    simp [OrientedEdge.sign, OrientedEdge.startVertex, OrientedEdge.endVertex, h] <;>
    ring

/-- Predicate stating that `L` is a contiguous oriented walk from `u` to `v` in `G`. -/
def IsWalk {n m : ℕ} (G : PipeGraph n m) : Fin n → Fin n → List (OrientedEdge m) → Prop
  | u, v, [] => u = v
  | u, v, oe :: rest => oe.startVertex G = u ∧ IsWalk G (oe.endVertex G) v rest

/-- A closed cycle in `G` beginning and ending at `base`. -/
structure ClosedCycle {n m : ℕ} (G : PipeGraph n m) where
  base : Fin n
  edges : List (OrientedEdge m)
  closed : IsWalk G base base edges

lemma walk_head_sum {n m : ℕ} (G : PipeGraph n m) (H : Fin n → ℝ) :
    ∀ {u v : Fin n} (L : List (OrientedEdge m)),
      IsWalk G u v L →
      (L.map fun oe => oe.sign * (H (G.src oe.edge) - H (G.dst oe.edge))).sum = H u - H v
  | u, v, [], h => by
      simp only [IsWalk] at h
      subst h
      simp
  | u, v, oe :: rest, ⟨hstart, hrest⟩ => by
      simp only [List.map_cons, List.sum_cons]
      rw [oriented_head_diff, hstart, walk_head_sum G H rest hrest]
      ring

/-- Telescoping head potential around any closed cycle vanishes identically. -/
theorem cycle_head_sum_zero {n m : ℕ} (G : PipeGraph n m) (H : Fin n → ℝ)
    (C : ClosedCycle G) :
    (C.edges.map fun oe => oe.sign * (H (G.src oe.edge) - H (G.dst oe.edge))).sum = 0 := by
  rw [walk_head_sum G H C.edges C.closed, sub_self]

lemma list_map_sub_sum {α : Type*} (L : List α) (f g : α → ℝ) :
    (L.map fun x => f x - g x).sum = (L.map f).sum - (L.map g).sum := by
  induction L with
  | nil => simp
  | cons a t ih =>
      simp only [List.map_cons, List.sum_cons, ih]
      ring

lemma abs_list_map_sum_le {α : Type*} (L : List α) (f : α → ℝ) {B : ℝ}
    (hf : ∀ x ∈ L, |f x| ≤ B) :
    |(L.map f).sum| ≤ (L.length : ℝ) * B := by
  induction L with
  | nil => simp
  | cons a t ih =>
      simp only [List.map_cons, List.sum_cons, List.length_cons, Nat.cast_add, Nat.cast_one]
      have ha : |f a| ≤ B := hf a (by simp)
      have ht : |(t.map f).sum| ≤ (t.length : ℝ) * B :=
        ih fun x hx => hf x (by simp [hx])
      calc |f a + (t.map f).sum|
          ≤ |f a| + |(t.map f).sum| := abs_add_le _ _
        _ ≤ B + (t.length : ℝ) * B := add_le_add ha ht
        _ = ((t.length : ℝ) + 1) * B := by ring

/-! ### Hydraulic certificate soundness -/

/-- Formal counterpart of `piping-hydraulics::HydraulicCertificate`.
Records the maximum nodal mass-balance residual and maximum pipe energy-equation
residual alongside their acceptance tolerances. -/
structure HydraulicCert where
  maxMassResidual : ℝ
  maxEnergyResidual : ℝ
  tolMass : ℝ
  tolEnergy : ℝ

/-- Acceptance predicate checked at runtime before emitting a certified hydraulic verdict. -/
def HydraulicCert.accepted (c : HydraulicCert) : Prop :=
  0 ≤ c.tolMass ∧ 0 ≤ c.tolEnergy ∧
    c.maxMassResidual ≤ c.tolMass ∧ c.maxEnergyResidual ≤ c.tolEnergy

/-- **Soundness of an accepted hydraulic certificate.**
If `cert.accepted` holds and `cert` bounds the nodal mass residuals
`|(A *ᵥ q) v - d v|` and edge energy residuals `|(H (src e) - H (dst e)) - dh e|`, then:
1. Every junction `v` satisfies `|(A *ᵥ q) v - d v| ≤ cert.tolMass`,
2. Global demand imbalance satisfies `|∑ v, d v| ≤ n * cert.tolMass`, and
3. Around any closed cycle `C`, the loop energy closure error
   `|∑_{oe ∈ C} sign(oe) * dh(oe.edge)|` is bounded by `|C| * cert.tolEnergy`. -/
theorem cert_sound_mass_and_energy {n m : ℕ}
    (G : PipeGraph n m)
    (cert : HydraulicCert) (hacc : cert.accepted)
    (q : Fin m → ℝ) (d : Fin n → ℝ) (H : Fin n → ℝ) (dh : Fin m → ℝ)
    (hMass : ∀ v : Fin n, |(incidenceR G *ᵥ q) v - d v| ≤ cert.maxMassResidual)
    (hEnergy : ∀ e : Fin m, |(H (G.src e) - H (G.dst e)) - dh e| ≤ cert.maxEnergyResidual) :
    (∀ v : Fin n, |(incidenceR G *ᵥ q) v - d v| ≤ cert.tolMass) ∧
    |∑ v : Fin n, d v| ≤ (n : ℝ) * cert.tolMass ∧
    (∀ C : ClosedCycle G,
      |(C.edges.map fun oe => oe.sign * dh oe.edge).sum| ≤
        (C.edges.length : ℝ) * cert.tolEnergy) := by
  have hMassTol : ∀ v : Fin n, |(incidenceR G *ᵥ q) v - d v| ≤ cert.tolMass :=
    fun v => (hMass v).trans hacc.2.2.1
  have hGlobal : |∑ v : Fin n, d v| ≤ (n : ℝ) * cert.tolMass :=
    nodal_residual_bound_real G q d hMassTol
  refine ⟨hMassTol, hGlobal, fun C => ?_⟩
  have hsplit :
      (C.edges.map fun oe => oe.sign * dh oe.edge).sum =
        (C.edges.map fun oe => oe.sign * (H (G.src oe.edge) - H (G.dst oe.edge))).sum -
        (C.edges.map fun oe =>
          oe.sign * ((H (G.src oe.edge) - H (G.dst oe.edge)) - dh oe.edge)).sum := by
    rw [← list_map_sub_sum]
    congr 1
    exact List.map_congr_left fun oe _ => by ring
  rw [cycle_head_sum_zero G H C, zero_sub] at hsplit
  rw [hsplit, abs_neg]
  refine abs_list_map_sum_le C.edges
    (fun oe => oe.sign * ((H (G.src oe.edge) - H (G.dst oe.edge)) - dh oe.edge)) ?_
  intro oe _
  rw [abs_mul, abs_oriented_sign, one_mul]
  exact (hEnergy oe.edge).trans hacc.2.2.2

/-! ### General linear-system error-bound lemma (Roadmap §4) -/

/-- Scalar form of the coercivity / conditioning error bound:
if `α * norm_e ≤ norm_r` with `α > 0` and `norm_r ≤ ε`, then `norm_e ≤ ε / α`. -/
theorem linear_error_bound_scalar {α norm_e norm_r ε : ℝ}
    (hα : 0 < α) (hres : norm_r ≤ ε) (hcoerc : α * norm_e ≤ norm_r) :
    norm_e ≤ ε / α := by
  rw [le_div_iff₀ hα, mul_comm]
  exact hcoerc.trans hres

/-- **General linear error-bound lemma (Roadmap §4).**
In any seminormed spaces `E` and `F`, if the residual satisfies `‖r‖ ≤ ε` and
the operator coercivity / lower bound satisfies `α * ‖e‖ ≤ ‖r‖` with `α > 0`,
then the solution error satisfies `‖e‖ ≤ ε / α`. -/
theorem linear_error_bound {E F : Type*} [SeminormedAddCommGroup E] [SeminormedAddCommGroup F]
    {e : E} {r : F} {α ε : ℝ}
    (hα : 0 < α) (hres : ‖r‖ ≤ ε) (hcoerc : α * ‖e‖ ≤ ‖r‖) :
    ‖e‖ ≤ ε / α :=
  linear_error_bound_scalar hα hres hcoerc

end PipingVerify
