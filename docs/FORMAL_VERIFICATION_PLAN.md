# Formal verification plan for Stabileo Piping

The [Formal 2.3 experiment](../experimental/formal-verification/README.md) checks
the upper bound on the B31.3 stress ratio for recorded models. It uses the force
bounds supplied by Stabileo. The contact state, the choice of equivalent cycles
and the physical model remain assumptions. Sections 5.1–5.4 describe the progression
from individual member ends to linked models and operating ranges.

The conservative rounding changes apply to the default stress calculation.
Only recording requires the `formal-bundle` feature. The engine and its dependencies
are unchanged. The original investigation used Piping `f20615c` on 2026-12-17.

## 1. What was looked at

| Thing | Revision | Date (committer) | Where |
|---|---|---|---|
| Stabileo, default branch `main` of `lambdaclass/stabileo` | `df9ff6c35ead4641e96f49ab6ca8c57b422e133e` | 2026-12-17 10:48 UTC | <https://github.com/lambdaclass/stabileo/tree/df9ff6c35ead4641e96f49ab6ca8c57b422e133e> |
| Stabileo revision Piping pins (`Cargo.toml:25`, `dedaliano-engine`) | `a0907d2684642a7da5ea5bd40df24c2465477d1c` | 2026-12-08 19:32 UTC | <https://github.com/lambdaclass/stabileo/tree/a0907d2684642a7da5ea5bd40df24c2465477d1c> |
| Piping (this repo) | `f20615c9977f2ee5f27993adb13bc219f0d5110b` | 2026-12-17 | original investigation |

`main` is 849 commits ahead of `a0907d2` and 0 behind (GitHub compare API). The `Verify`
workflow (Lean + Kani + symbolic) passed on `df9ff6c` (push run, 2026-12-17 11:57 UTC).
Note: a local Stabileo checkout may be far behind both (one examined was at `453ca97`,
2026-11-30, older than the pin); always compare against the remote.

Below, `S@main` and `S@pin` abbreviate links into those two trees; `P:` is a path in this repo.

## 2. What Stabileo's "formal verification" is

It is **a posteriori certification with machine-checked soundness of the checks**, not a
verified solver. After an ordinary f64 solve, a certifier computes an enclosure such as
`‖u* − ũ‖₂ ≤ ‖r‖₂/σ` using interval arithmetic with outward rounding; Lean proves, over the
reals, that the check implies the enclosure. Five distinct layers exist:

1. **Mathematical proofs (Lean 4 + Mathlib)** in `verify/`, toolchain `v4.34.1`, Mathlib
   pinned. Statements are over `ℝ` (`Matrix (Fin n) (Fin n) ℝ`), with an *abstract*
   rounding model `down x ≤ x ≤ up x`
   ([S@main verify/Certify/Interval.lean:15-19](https://github.com/lambdaclass/stabileo/blob/df9ff6c35ead4641e96f49ab6ca8c57b422e133e/verify/Certify/Interval.lean#L15-L19)).
   Example: `error_bound`
   ([Basic.lean:85](https://github.com/lambdaclass/stabileo/blob/df9ff6c35ead4641e96f49ab6ca8c57b422e133e/verify/Certify/Basic.lean#L85)).
2. **Verified checkers that actually run**: `certcheck` (`lake exe certcheck bundle.json`)
   re-checks exported *bundles* in exact dyadic/rational arithmetic (no floating point), and
   the Lean code that runs is the code the theorems are about (`Bundle.check_sound`,
   [BundleSound.lean:654](https://github.com/lambdaclass/stabileo/blob/df9ff6c35ead4641e96f49ab6ca8c57b422e133e/verify/Certify/BundleSound.lean#L654);
   also `Plastic.check`, `Combo.check`, and on `main` only, `PDelta.check`).
3. **Bounded model checking of Rust (Kani/CBMC)**: 54 harnesses in
   `engine/src/kani_proofs.rs` for f64 interval `+ − ×` on bit-width slices, element-level
   finiteness/symmetry, CSC index plumbing. √, full-width ÷ and x² are not covered by Kani
   ([S@main testing/docs/TRUSTED_BASE.md, "What Kani covers"](https://github.com/lambdaclass/stabileo/blob/df9ff6c35ead4641e96f49ab6ca8c57b422e133e/testing/docs/TRUSTED_BASE.md)).
4. **Gate in CI**: `verify/scripts/check-axioms.sh` pins toolchain/Mathlib, rejects
   `sorry|admit|native_decide`
   ([check-axioms.sh:71](https://github.com/lambdaclass/stabileo/blob/df9ff6c35ead4641e96f49ab6ca8c57b422e133e/verify/scripts/check-axioms.sh#L71)),
   `axiom`, `implemented_by`, `extern`, prints `#print axioms` for the top-level theorems and
   scans every constant (`AxiomScan.lean`). `check-bundles.sh` requires tampered bundles to
   be rejected. Workflow: `.github/workflows/verify.yml` (jobs `lean`, `symbolic`,
   `kani-shard`).
5. **V&V and tests (not proofs)**: NAFEMS/textbook benchmarks, OpenSees and Code_Aster
   differentials, fuzzing and mutants, cross-browser bit-identity (`web/determinism/`),
   `engine/tests/fp_environment.rs` (round-to-nearest-even, no FMA contraction, subnormals).

### Floats and numerics

* Theorems are over `ℝ`. The f64 bridge is the hypothesis T3 (`down x ≤ x ≤ up x`), which
  the Rust interval code (T4: round-to-nearest then `next_down`/`next_up`) is **trusted** to
  implement for all inputs; Kani checks it only on slices, and the slice-to-full-range
  extension "rests on IEEE scale invariance (an argument, not machine-checked)".
* `K` is never assumed bitwise symmetric: Kani found counterexamples, so certificates use
  `sym(K)`.
* Bundles avoid rounding entirely (exact dyadics `m·2^e`); the f64→dyadic export is checked
  by round trip, JSON parsing (T9) is trusted and fuzzed.
* Design checks use libm `pow`/`tan` trusted within 8 ulps (T6).

### What is explicitly *not* guaranteed

* **Model → `K`, `f`**: "f64 assembly of K, f, M, K_G, C … **NOT CERTIFIED.** Tested only"
  ([TRUSTED_BASE.md:33](https://github.com/lambdaclass/stabileo/blob/df9ff6c35ead4641e96f49ab6ca8c57b422e133e/testing/docs/TRUSTED_BASE.md#L33)).
  End-to-end re-assembly certificates exist for frame/truss linear static only.
* **Discretization error**: "estimated, never certified"
  ([CERTIFY.md:6-8](https://github.com/lambdaclass/stabileo/blob/df9ff6c35ead4641e96f49ab6ca8c57b422e133e/testing/docs/CERTIFY.md#L6-L8)).
* **Rust ↔ Lean algorithm match** for everything except the bundle checkers.
* **Code-clause formulas** (AISC, EC3, …): interval inclusion only; the formulas are not
  formalized
  ([TRUSTED_BASE.md:61](https://github.com/lambdaclass/stabileo/blob/df9ff6c35ead4641e96f49ab6ca8c57b422e133e/testing/docs/TRUSTED_BASE.md#L61)).
  Example of the gap: `design_utilization_interval_and_aisc_h1_boundary`
  ([Design.lean:18](https://github.com/lambdaclass/stabileo/blob/df9ff6c35ead4641e96f49ab6ca8c57b422e133e/verify/Certify/Design.lean#L18))
  proves a true algebraic fact about AISC H1-1a/b over `ℝ`, but nothing ties it to
  `certify/design.rs`.
* Physical validity (that the beam model represents the plant) is V&V, never proof.

### Pin vs. main: what moved

* `verify/Certify.lean` imports 17 modules at `a0907d2` and 27 on `main`. Added after the
  pin (2026-12-09/10, commits `580b6dc12`, `308514230`, `709549520`, `5dfd4ab46`):
  P-Delta executable checker and soundness (`PDeltaCheck.lean`, `PDeltaSound.lean`,
  2 513 lines), Dynamics (Newmark/HHT-α), Harmonic, Spectral, Modal, Constrained, Inclined,
  Diagrams, Design. Several commits say the proofs came from an automated prover
  ("Goedel-Prover"). The kernel checks them, so the risk is not unsoundness but **statements
  that do not say what the Rust does** (see Design.lean above).
* `testing/docs/TRUSTED_BASE.md` is byte-identical at the pin and on `main` and still says
  P-Delta, harmonic, spectral and time history are "not formalized" (line 56 and following).
  On `main` that table is stale. Trust the sources and `check-axioms.sh`'s theorem list over
  the table.
* **Piping uses only the pin**: it consumes `certify_linear_3d` and `force_bounds_3d`
  (`P:crates/piping-stress/src/check.rs:9-10, 2441-2453`), i.e. linear static and member
  force bounds, which were already covered at the pin. Nothing that landed after the pin
  changes what Piping relies on.

## 3. What Piping already does with it, and the gap

With `certify_linear` on, Piping certifies the sustained and operating solves, takes the
engine's member force bounds, and propagates them into an upper bound on the governing code
ratio, `StressCertificate::max_ratio_upper_bound` (`P:crates/piping-stress/src/lib.rs:567`):

* `EdgeSection::expansion` (`P:crates/piping-stress/src/check.rs:502`) evaluates B31.3
  eqs. (17)/(18) with an `error` that "encloses each force range";
* `sustained` / `longitudinal` (`check.rs:481-498`) with `|force| + bound`;
* `S_A` is evaluated at the upper bound of `S_L`, using that "SA shrinks as SL grows"
  (`check.rs:862`, `b31j.rs:87`);
* every step is multiplied by `1 ± FORMULA_ROUNDING` (`1e-12`, `check.rs:2514`).

None of these steps is proved. They are the link between "Stabileo proved the forces are
within ±e" and "Piping says the ratio is at most R". Note also that Piping's hydraulic
"certificate" (`P:crates/piping-hydraulics/src/certificate.rs`) is a different thing: f64
residuals against fixed tolerances (`1e-8 m³/s`, `1e-6 m`), not an enclosure. It should not
be described as certified in Stabileo's sense.

## 4. Candidates, ranked

### Candidate 1 (recommended first): soundness of the stress-ratio upper bound, over ℝ

* **Code**: `EdgeSection::expansion` (`check.rs:502`), `EdgeSection::sustained` /
  `longitudinal` (`check.rs:481-498`), `allowable_displacement_range_mpa` (`b31j.rs:87`),
  the composition at `check.rs:862-890`.
* **Statement**: if the exact member forces lie within the engine's force bounds, then the
  exact B31.3 `S_E/S_A` and `S_L/S_h` are at most the reported upper bounds.
* **Hypotheses** (each must be checked against the code, and is a finding if false):
  `A_nom, Z_nom > 0`; SIFs `i_a, i_in, i_out, i_t ≥ 0`; in-plane direction `(ny, nz)` unit
  (in f64 it is normalized, hence only approximately unit; the straight-member branch is
  `(1, 0)`); `f ≥ 0`; `S_A(S_L,ub) > 0`; `displacement_scale ≥ 0`; operating-minus-sustained
  error is `b_sus + b_ope` (triangle inequality).
* **Tool**: Lean 4 + Mathlib, same conventions as Stabileo's `verify/` (pinned toolchain,
  axiom gate).
* **Cost / status**: done over ℝ in the prototype (section 5), per member end and per
  edge, including `S_L` with pressure thrust, the installed state, the `S_L` floor from
  other conditions, `displacement_scale`, B31J rigid lengths and the max over ends. Open:
  the hypotheses marked "assumed" in the prototype's README (catalog A, Z; SIF ≥ 0;
  bend direction not degenerate) and Piping's force-recovery widening.
* **Does not cover**: that the f64 evaluation matches the ℝ formulas (the `1e-12` margin
  stays an argument), that the SIFs/flexibility factors are the right ones for the fitting,
  or that B31.3 is transcribed correctly. Those are candidate 3 and V&V.

### Candidate 2: `S_A` laws

* **Code**: `allowable_displacement_range_mpa` (`b31j.rs:87-91`) and
  `StressOptions::allowable_range` (`lib.rs:165`).
* **Statements**: `S_A` is non-increasing in `S_L` for `f ≥ 0`; eq. (1b) ≥ eq. (1a)
  (eq. (1a) is computed with `S_L = +∞`); `S_A` non-decreasing in `f`, `S_c`, `S_h`.
* **Tool/cost**: Lean, `linarith`-level, hours. All of these are proved in the prototype,
  plus `(1b) ≤ (1a) + f·min(S_h,138)` and the 138 MPa cap. Its f64 counterpart (`+ × min max`, no transcendental) is a good first Kani
  harness or a property test against exact rationals, without touching production code.

### Candidate 3 (closes the float gap): rigorous evaluation of the Piping bound

Replace the `FORMULA_ROUNDING` margin by a bound that is sound in f64. Two routes:

* **(a)** evaluate `expansion`/`sustained`/`S_A` with outward-rounded intervals (Stabileo
  already exposes `dedaliano_engine::certify::interval` at the pin), so the proved ℝ
  theorem applies through T3, as in Stabileo;
* **(b)** export a small "stress bundle" (forces, bounds, section, SIFs as dyadics) and check
  it with a Lean checker in exact arithmetic, like `certcheck`. `hypot`/`sqrt` need care:
  compare squares instead of taking roots.

Cost: 1–2 weeks for (a); 2–3 weeks for (b). This touches production code, so it needs a
separate decision; it is listed only to make the remaining gap explicit.

Status 2026-12-18: route (b) prototyped outside production for one member end (section
5.1), with route (a)'s intervals used only to propose witnesses that Lean re-checks.

## 5. Prototype (run)

Location: `experimental/formal-verification/` (local, untracked, not part of the Cargo
workspace; no dependency added). Details, hypothesis table and open items:
[`experimental/formal-verification/README.md`](../experimental/formal-verification/README.md).

* `PipingCert.lean`: 20 theorems, each naming the Rust it transcribes. The two top-level
  ones are `EndData.ratio_sound` (per member end: the exact `max(S_L/S_h, S_E/S_A)` is at
  most the end's contribution to `ratio_upper_bound`, check.rs:829-891) and
  `edge_ratio_sound` (max over ends and conditions, then `max(ub, governing_ratio)`).
  Building blocks: `expansion_upper_bound`, `expansion_range_upper_bound`,
  `sustained_upper_bound`, `sustained_floor_sound`, `rigid_length_bound`, the `S_A` laws
  (`sa1b_*`, `allowableRange_antitone_sl`), and hypotheses discharged from code guards
  (`corroded_section_pos`, `sustained_indices_ge_one`, `normalized_unit`).
* `check.sh`: checks the file against an existing Mathlib build through `LEAN_PATH` (no lake
  project, nothing written into the Mathlib checkout); fails on
  `sorry|admit|native_decide|axiom|implemented_by|extern`, any Lean error, any non-standard
  axiom, or a missing `#print axioms` report.
* `negative-controls.sh`: 7 mutants (dropped error terms, `S_A` without the floor, rounding
  in the wrong direction, a planted `sorry`) that must all fail.

Reproduce:

```sh
cd experimental/formal-verification
MATHLIB_PROJECT=/path/to/a/lake/project/with/built/mathlib ./check.sh
MATHLIB_PROJECT=/path/to/a/lake/project/with/built/mathlib ./negative-controls.sh
```

What was run on 2026-12-17: Lean `v4.36.0`, Mathlib `fc4f59e577fe` (tag `v4.36.0`, borrowed
read-only from an unrelated local project; Stabileo itself pins `v4.34.1`, not tried).
`check.sh`: 20 theorems, all depending only on `[propext, Classical.choice, Quot.sound]`.
`negative-controls.sh`: 7/7 mutants killed (two of them by the proof timing out rather than
by an explicit `sorryAx`; see the README).

What the result means: **in real arithmetic**, given the engine's certified force bounds
and the hypotheses listed in the README, Piping's ratio upper bound is sound. It does not
cover f64 evaluation (the `1e-12` margin), Piping's force-recovery widening, the B31.3/B31J
transcription, the catalog and SIF inputs, or anything Stabileo trusts.

Not run: Stabileo's `lake build` / `check-axioms.sh` / Kani locally (their CI result on
`df9ff6c` is quoted above), any Piping test, any Kani harness for Piping.

### 5.1 Formal 2.0: candidate 3, route (b), one member end (run 2026-12-18)

Full description, case table, scope and open gaps in the README section "Formal 2.0".

* `PipingCertBundle.lean` (imports `PipingCert`): an exact ℚ checker for one end's bundle
  (inputs, computed forces, certified bounds, the reported f64 `sl_ub`, `se_ub`, `sa_lb`,
  `ratio_ub`, and square-root witnesses). `Bundle.check_sound`: kernel acceptance implies
  the exact B31.3 ratio is at most the reported f64 `ratio_ub` for every force state within
  the bounds. `Bundle.refute_sound`: a decidable `Refute` gives a machine-checked
  counterexample. Standard axioms only; every verdict by `decide +kernel`.
* `f64-bridge/`: isolated crate that runs verbatim copies of the production f64 code
  (drift-checked against `crates/piping-stress/src`; the one public function also compared
  bit for bit with the real one), proposes witnesses with outward-rounded intervals, and
  writes Lean bundles. 15 cases: 7 accepted, 6 rejected (5 tampered, 1 out of scope),
  2 refuted.
* Findings: (1) `FORMULA_ROUNDING` is refuted for subnormal forces (production reports 0 or
  5e-324 below a positive exact ratio; certified in Lean); no violation in 200751 random
  finite ends, minimum relative slack 9.98e-13. (2) The final quotients of check.rs:889-890
  round to nearest, so `ratio_ub` can be below `sl_ub / S_h`; soundness rests on the slack
  already in `sl_ub`. (3) A NaN in-plane direction silently drops the expansion term
  through `f64::max` (not expected reachable). (4) `RECOVERY_ROUNDING` holds in experiments
  with Piping's load pattern (worst 1.27e-2 of the allowance) but fails by a factor 2.2e4
  with two cancelling distributed loads: the allowance scales with final forces, the error
  with individual fixed-end forces. Open hypothesis, not proved.

### 5.2 Formal 2.1: fixes, skewed bends, real-code bundles, models (run 2026-12-18)

Full description in the README section "Formal 2.1".

* Production (`crates/piping-stress`, conservative rounding): absolute term
  `1e-200 MPa` on every formula bound (subnormal underflow), quotients rounded up one ulp
  (`ratio_up`, also for eq. (1d) scaling), NaN kept and turned into `+∞`, a degenerate
  in-plane direction bounded by `max(i_in, i_out)·hypot(My, Mz)`, and the recovery
  allowance extended with a statics bound on `Σ|fef|` (`recovery_bound.rs`). 395/395
  existing tests pass; each end's bound moved by one ulp on the models run.
* Feature `formal-bundle` (off by default; no dependency added): the real
  `evaluate_compiled_results` records every f64 of each end's bound; the bridge reproduces
  all of them bit for bit with the drift-checked copy.
* Lean: the checker accepts any nonzero in-plane direction (normalized in ℝ), and
  `PipingCertModel.lean` composes ends into a model: the reported `max_ratio_upper_bound`
  bounds every exact ratio, and each S_L floor covers the other conditions' exact S_L.
  A two-condition 3D line with a skewed bend (112 ends) and its one-condition variant are
  accepted by the kernel; tampered variants are rejected.
* Recovery: the cancelling-load counterexamples drop from 2.2e4 and 3.4e12 times the
  allowance to 8e-4 and 8e-3. Still an argument, not a proof.
* Open: ranges between operating conditions are fixed but not bundled; the recovery and
  fixed-end-force bounds are tested hypotheses; the compiler's in-plane direction is an
  input.

### 5.3 Formal 2.2: recovery rounding checked exactly, linked models (run 2026-12-18)

Full description in the README section "Formal 2.2".

* Feature `formal-bundle` also records each load case's solver input, displacements, the
  engine's forces and the bounds before and after `widen_for_recovery`. The bridge reruns
  the engine's recovery and replays `s ⊙ (K·T·ũ − Σ fef)` with rebuilt data, both bit for
  bit against the recorded forces.
* `PipingCertRecovery.lean`: per member and load case, the exact recovery error plus
  Stabileo's displacement bound is checked against Piping's widened bound
  (`RecBundle.sound`); `LinkedModel.sound` composes it with the model: for recorded models
  the exact ratio is bounded given only Stabileo's displacement guarantee.
* Three geometries (the 2.1 skewed line with one and two conditions, a new expansion loop
  with a spring hanger and a flexible support): 226 member load cases, accepted; 12
  tampered variants rejected. The pre-2.1 allowance is refuted by the kernel on the
  cancelling-load members of experiments C and E; the current one is accepted.
* Still assumed: Stabileo's `force_bounds_3d` guarantee; that the rebuilt `K`, `T`, `fef`
  are the engine's (evidence: exact replay). Not covered: unrecorded models, B31J rigid
  lengths, trusses/warping/partial loads, operating ranges.

### 5.4 Formal 2.3: rigid lengths, installed state, ranges, eq. (1d) (run 2026-12-18)

Full description in the README section "Formal 2.3".

* `PipingCertRange.lean`: links through a statics transport (`xOk`, `RecBundle.xwithin`),
  so the ends of a B31J rigid length are tied to the branch member's recovery; range
  bundles (`RangeG`, `range_conds_sound`) for `operating_range`, held and installed;
  `FullModel` with every end and range end linked and its eq. (1d) scale checked
  (`end_sound`, `range_sound`, `range_floor_sound`, `covers`).
* Production: `rigid_length_bounds` adds the rounding of the transport
  (`RIGID_TRANSPORT_ROUNDING = 4ε`); without it the kernel rejected the tee's rigid start.
  Bounds only grow; regression test added.
* Two new geometries: a welding tee with a rigid length, and risers on rests with
  nonlinear contact that lift off (installed state in every range). Five full models
  accepted; tampered variants and 10 new Lean mutants rejected/killed.
* Still assumed: the rigid-length forces are *defined* as the transport of the branch's
  (Piping's model); `b0` refers to the converged contact state's linear system (contact
  physics not certified); the eq. (1d) scale is production's (the equivalent-cycle rule is
  not checked).

### Post-review checks for Formal 2.3

The checker rejects negative force bounds and verifies the recorded displacement
as a witness for the engine-bound hypothesis. The full-model check validates
member ends, condition pairs, recovery identities and transports against the
declared solve inventory. The bridge also checks duplicate records and scale
coverage. See [the updated assumptions and controls](../experimental/formal-verification/README.md#inventory-and-link-checks-after-review).

The solver treats subnormal in-plane directions conservatively, widens the
transport bound for underflow, guards invalid allowables and rounds down the
scale used in the ratio bound. The nominal cycle scale stays unchanged. The
recovery allowance now covers the thermal gradient moment at the fixed end
of a member with the opposite end released. The exact check remains per export.
It relies on Stabileo's force bounds, the supplied inventory and the physical
model, including the selected contact state.

## 6. Acceptance criteria for adopting candidate 1

1. A `verify/` directory in Piping (or a separate repo) with a pinned `lean-toolchain`
   equal to Mathlib's, pinned Mathlib commit, and a gate equivalent to Stabileo's
   `check-axioms.sh` (no `sorry`/`admit`/`native_decide`/`axiom`, `#print axioms` limited to
   the standard three).
2. Each theorem names the Rust function and line it transcribes; a reviewer can match the
   ℝ definition to the Rust expression term by term. Any hypothesis the code does not
   guarantee (e.g. unit `(ny, nz)`, nonnegative SIFs) is either proved from the compiler
   (`compiler.rs`) or turned into a runtime guard that returns "no certified ratio".
3. A negative control per theorem (a weakened bound must fail to prove).
4. The note states plainly what remains trusted: f64 evaluation (until candidate 3), the
   engine's T1–T12, the B31.3 transcription, the SIFs and flexibility factors.
5. Wording in reports: "the ratio upper bound is sound in real arithmetic given the
   engine's certified force bounds", never "the piping analysis is formally verified".

## 7. Next steps

1. Run the proofs with the Stabileo toolchain pinned at Lean 4.34.1. The current
   reproduction uses Lean 4.36.0 and the matching Mathlib.
2. Check the origin of the recorded operating-range inputs and the calculation of
   the equivalent-cycle factor. The checker currently takes the scale as input.
3. Exercise positive friction and compare the held and installed states. Establish
   the physical admissibility of each contact state separately from its linear solve.
4. Audit the compiler assumptions on SIFs, bend directions and catalog section properties.
5. Evaluate the cost of validating recovery bounds in production. The current exact
   replay is an offline check for recorded examples.
