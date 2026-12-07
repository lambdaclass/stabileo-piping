/-
Signed node–edge incidence matrix and Kirchhoff mass conservation for directed pipe networks.

Matches the graph topology in `piping-ir` (`PipingNetwork`) and the nodal continuity
operator `A q = d` solved by `piping-hydraulics`.
-/
import Mathlib

open Matrix Finset

namespace PipingVerify

/-- A directed pipe network with `n` junctions (nodes) and `m` pipe edges. -/
structure PipeGraph (n m : ℕ) where
  src : Fin m → Fin n
  dst : Fin m → Fin n

/-- Signed node–edge incidence matrix `A ∈ ℚ^{n × m}`:
`-1` at `src e`, `+1` at `dst e`, and `0` elsewhere (and `0` on a self-loop). -/
def incidence {n m : ℕ} (G : PipeGraph n m) : Matrix (Fin n) (Fin m) ℚ :=
  fun v e =>
    (if v = G.dst e then (1 : ℚ) else 0) - (if v = G.src e then (1 : ℚ) else 0)

lemma incidence_apply_dst {n m : ℕ} (G : PipeGraph n m) (e : Fin m)
    (hne : G.src e ≠ G.dst e) : incidence G (G.dst e) e = 1 := by
  simp [incidence, hne.symm]

lemma incidence_apply_src {n m : ℕ} (G : PipeGraph n m) (e : Fin m)
    (hne : G.src e ≠ G.dst e) : incidence G (G.src e) e = -1 := by
  simp [incidence, hne]

lemma incidence_apply_other {n m : ℕ} (G : PipeGraph n m) (v : Fin n) (e : Fin m)
    (hd : v ≠ G.dst e) (hs : v ≠ G.src e) : incidence G v e = 0 := by
  simp [incidence, hd, hs]

/-- **Column-sum invariance.** Every column of the signed incidence matrix `A`
sums to zero: each pipe removes flow from `src e` (`-1`) and delivers it to `dst e` (`+1`). -/
theorem incidence_col_sum_zero {n m : ℕ} (G : PipeGraph n m) (e : Fin m) :
    ∑ v : Fin n, incidence G v e = 0 := by
  unfold incidence
  rw [Finset.sum_sub_distrib]
  simp [Finset.sum_ite_eq']

/-- The sum of net nodal inflows `(A *ᵥ q)` over all junctions is identically zero
for every flow vector `q`. -/
theorem sum_incidence_mulVec_zero {n m : ℕ} (G : PipeGraph n m) (q : Fin m → ℚ) :
    ∑ v : Fin n, (incidence G *ᵥ q) v = 0 := by
  simp only [Matrix.mulVec, dotProduct]
  rw [Finset.sum_comm]
  refine Finset.sum_eq_zero fun e _ => ?_
  rw [← Finset.sum_mul, incidence_col_sum_zero, zero_mul]

/-- **Global mass conservation.** Exact Kirchhoff nodal mass balance `A *ᵥ q = d`
implies that total network demand sums to zero (`∑ v, d v = 0`). -/
theorem nodal_mass_conservation_implies_global_balance {n m : ℕ}
    (G : PipeGraph n m) (q : Fin m → ℚ) (d : Fin n → ℚ)
    (h : incidence G *ᵥ q = d) :
    ∑ v : Fin n, d v = 0 := by
  rw [← h]
  exact sum_incidence_mulVec_zero G q

/-- **Global residual propagation bound.** If every junction's nodal mass-conservation
residual satisfies `|(A *ᵥ q) v - d v| ≤ ε`, then the global net demand imbalance
satisfies `|∑ v, d v| ≤ n * ε`. -/
theorem nodal_residual_bound {n m : ℕ}
    (G : PipeGraph n m) (q : Fin m → ℚ) (d : Fin n → ℚ) {ε : ℚ}
    (hres : ∀ v : Fin n, |(incidence G *ᵥ q) v - d v| ≤ ε) :
    |∑ v : Fin n, d v| ≤ (n : ℚ) * ε := by
  have hsum : ∑ v : Fin n, ((incidence G *ᵥ q) v - d v) = -∑ v : Fin n, d v := by
    rw [Finset.sum_sub_distrib, sum_incidence_mulVec_zero, zero_sub]
  have hconst : ∑ _v : Fin n, ε = (n : ℚ) * ε := by
    simp [Finset.sum_const, nsmul_eq_mul]
  have hupper : ∑ v : Fin n, ((incidence G *ᵥ q) v - d v) ≤ (n : ℚ) * ε := by
    calc ∑ v : Fin n, ((incidence G *ᵥ q) v - d v)
        ≤ ∑ _v : Fin n, ε := Finset.sum_le_sum fun v _ => (abs_le.mp (hres v)).2
      _ = (n : ℚ) * ε := hconst
  have hlower : -((n : ℚ) * ε) ≤ ∑ v : Fin n, ((incidence G *ᵥ q) v - d v) := by
    calc -((n : ℚ) * ε)
        = -(∑ _v : Fin n, ε) := by rw [hconst]
      _ = ∑ _v : Fin n, (-ε) := by rw [Finset.sum_neg_distrib]
      _ ≤ ∑ v : Fin n, ((incidence G *ᵥ q) v - d v) :=
          Finset.sum_le_sum fun v _ => (abs_le.mp (hres v)).1
  rw [hsum] at hupper hlower
  exact abs_le.mpr ⟨by linarith, by linarith⟩

end PipingVerify
