# Formal verification prototype: Piping's certified ratio bound

The Lean checker and Rust bridge run offline, outside the main Cargo workspace and CI.
The stress solver includes conservative rounding fixes by default. Enable
`formal-bundle` only to record solver data. The checks cover individual recorded
models under the assumptions below. They do not establish code compliance or
validate physical contact states.

[Run Formal 2.3](#how-to-run-23) · [Scope and assumptions](#formal-23-b31j-rigid-lengths-nonlinear-contact-with-an-installed-state-ranges-between-conditions) ·
[`docs/FORMAL_VERIFICATION_PLAN.md`](../../docs/FORMAL_VERIFICATION_PLAN.md).

## What is proved

`PipingCert.lean` proves, in Lean 4 + Mathlib, over **real numbers**, that the B31.3
stress-ratio upper bound Piping reports (`EdgeStressResult::governing_ratio_upper_bound`,
`StressCertificate::max_ratio_upper_bound`) is at least the exact ratio, **given** that the
exact member end forces lie within the force bounds the engine certifies. "Exact ratio"
means the same B31.3 formulas evaluated in ℝ at the exact forces.

| Theorem | Rust it transcribes | Statement |
|---|---|---|
| `expansion_upper_bound` | `EdgeSection::expansion`, check.rs:502-520 | eq. (17) stress at exact forces ≤ `expansion(computed, error)` |
| `expansion_range_upper_bound` | check.rs:874-883 | range `ope − sus` enclosed with error `b_sus + b_ope` |
| `sustained_upper_bound`, `sustainedF_le_UB` | `sustained`/`longitudinal`, check.rs:481-498; `ub_of`, check.rs:318 | eq. (23a) `S_L` at exact forces ≤ `sustained(|x| + b)`, pressure thrust included |
| `sustained_floor_sound` | `case_sustained_stress`, check.rs:318-330 | `max(S_L held, S_L installed)` ≤ its bound · (1+ρ) |
| `rigid_length_bound` | `transport_rigid_lengths`/`rigid_length_bounds`, check.rs:2531-2575 | `M ± V·r` enclosed by `b_M + r·b_V` |
| `sa1b_antitone_sl`, `allowableRange_antitone_sl` | b31j.rs:87-91, lib.rs:165-175 | `S_A` non-increasing in `S_L` (eqs. 1a and 1b) |
| `sa1b_eq_sa1a_of_le` | lib.rs:169 (`f64::INFINITY` trick) | eq. (1b) = eq. (1a) once `S_L ≥ min(S_h,138)` |
| `sa1a_le_sa1b`, `sa1b_le_sa1a_add` | b31j.rs:87-91 | (1a) ≤ (1b) ≤ (1a) + f·min(S_h,138) |
| `sa1b_mono_f`, `_sc`, `_sh`, `sa1b_nonneg`, `sa1b_cap` | b31j.rs:87-91 | monotone in f, S_c, S_h; nonnegative; 138 MPa cap idempotent |
| `corroded_section_pos` | `edge_section` guard, check.rs:544-555 | corroded A, Z > 0 |
| `normalized_unit` | check.rs:505-507 | normalized in-plane direction is a unit vector when `len > 0` |
| `end_ratio_sound` | check.rs:886-891 | abstract end step: bounds on S_L, S_E, S_L-for-S_A ⇒ ratio bound |
| `EndData.ratio_sound` | check.rs:829-891 | **per member end**: exact `max(S_L/S_h, S_E/S_A)` ≤ the end's `ratio_upper_bound` contribution |
| `edge_ratio_sound` | check.rs:751-759, 915, 937 | **per edge**: max over ends and conditions from 0, then `max(ub, governing_ratio)` |

Modeling choices, stated so a reviewer can check them against the code:

* `Option`s are modeled by instances, not by `Option`: an end without an installed state is
  `inst = sus, b_inst = b_sus` (every `max` collapses to the held value, as in the code's
  `None` branches); an end without an `S_L` floor is `floor = floor_ub = 0` (valid since
  `S_L ≥ 0`). This equivalence is argued, not proved against the Rust.
* The code's `+∞` branches (`sh ≤ 0`, `sa_lb ≤ 0`) are not modeled: `+∞` is trivially an
  upper bound. The theorem assumes the dividing branch (`0 < shL`, `0 < saLB`).
* `FORMULA_ROUNDING` (`ρ = 1e-12`) is kept, with `0 ≤ ρ < 1`. Over ℝ it only loosens the
  bound; it is **not** shown to cover f64 rounding.

## Hypotheses (`EndData.Ok`, `Sec.Ok`) and where they come from

| Hypothesis | Source | Status |
|---|---|---|
| exact forces within `ForceBound3D` (`Within`) | Stabileo `force_bounds_3d` + Piping `widen_for_recovery` (`RECOVERY_ROUNDING = 64ε`, check.rs:2522) | engine: Lean `force_bound` at the pin, with `‖T‖₂ ≤ 1+4ε` assumed (Stabileo TRUSTED_BASE.md); Piping's recovery widening: argued in a comment, **not proved** |
| `a_corr, z_corr > 0` | `edge_section` guard | **proved** (`corroded_section_pos`, for casing factor > 0) |
| `thrust ≥ 0` | `max(P,0)·A_bore` | evident from the code, not separately proved |
| `i_sus, i_t_sus ≥ 0` | `max(…, 1)` | **proved** (`sustained_indices_ge_one`) |
| `a_nom, z_nom > 0` | pipe catalog | **assumed** |
| SIFs `i_a, i_in, i_out, i_t ≥ 0` | compiler / B31J tables | **assumed** (not audited in `compiler.rs`, `tees.rs`) |
| `ny² + nz² = 1` | normalization in `expansion` | normalization step **proved** for `len > 0`; `len > 0` (bend normal not along the chord) **assumed**; f64 normalization is only approximately unit |
| `displacement_scale ≥ 0`, `f ≥ 0`, `S_h > 0` | E ratio, cycle factor, material table | **assumed** |

## What is not proved (open)

1. **f64 vs ℝ.** The code evaluates these formulas in round-to-nearest f64 and widens by
   `1 ± 1e-12`. No theorem says that is enough in general (and it is not, in the subnormal
   range). Formal 2.0 below checks it per bundle, exactly, and refutes it for subnormal
   forces.
2. Piping's force-recovery widening `widen_for_recovery` (`RECOVERY_ROUNDING`): tested in
   Formal 2.0, insufficient for general engine loads, argued for Piping's load pattern.
3. That the formulas transcribe ASME B31.3-2022 / B31J-2017 correctly (eq. numbers, the
   0.75·i rule, `i_a = 1` for bends, the 138 MPa cap). That is V&V, not proof.
4. That the `Option`-by-instance modeling matches the Rust control flow (argued above).
5. Whether the code's `ratio_upper_bound = None` cases (a member or floor without a bound)
   are all the cases where a bound is missing.
6. Occasional loads (`occasional`), pipeline codes, CIRSOC, flanges, nozzles: not covered.
7. Everything Stabileo trusts (its T1–T13: assembly of `K, f`, mesh error, interval
   arithmetic implementation, JSON, runtime). Piping inherits it all.

## How to run

Needs a Lean toolchain via `elan` and a lake project with Mathlib already built. Nothing is
installed or written outside a temp dir.

```sh
cd experimental/formal-verification
MATHLIB_PROJECT=/path/to/lake/project/with/built/mathlib ./check.sh
MATHLIB_PROJECT=/path/to/lake/project/with/built/mathlib ./negative-controls.sh
```

`check.sh` fails on `sorry`/`admit`/`native_decide`/`axiom`/`implemented_by`/`extern` in
the source, on any Lean error, on any axiom other than `propext`, `Classical.choice`,
`Quot.sound` behind the 20 `#print axioms` lines, or if a report is missing.

`negative-controls.sh` writes mutants to a temp dir and requires each to fail:

| Mutant | Simulated bug | Killed by |
|---|---|---|
| `no-bending-error` | drop the bending error term in `expansion` | `expansion_upper_bound` (sorry) |
| `range-error-ope-only` | range error `b_ope` instead of `b_sus + b_ope` | `EndData.ratio_sound` |
| `sa-ignores-floor` | `S_A` at `sl_ub` instead of `max(sl_ub, floor_ub)` | `EndData.ratio_sound` |
| `sl-ub-drops-axial-bound` | `|n|` instead of `|n| + b.n` in `ub_of` | proof no longer closes (elaboration timeout) |
| `sa-lb-rounds-up` | `S_A · (1+ρ)` instead of `(1−ρ)` | proof no longer closes (elaboration timeout) |
| `sl-ub-held-only` | `S_L` bound without the installed state | `EndData.ratio_sound` |
| `gate-planted-sorry` | a `sorry` appended to the file | the gate (source grep) |

A killed mutant shows the proof depends on that term. It is not a proof that the mutant is
false: the two timeouts mean the proof failed to close, not that a counterexample was
found.

## Run log (2026-12-17)

* Lean `v4.36.0`, Mathlib `fc4f59e577fe` (tag `v4.36.0`) from an unrelated local project
  (`MATHLIB_PROJECT`), used read-only through `LEAN_PATH`. Stabileo pins Lean `v4.34.1`;
  nothing here depends on a feature newer than that, but it was not checked on `v4.34.1`.
* `./check.sh`: `ok: 20 theorems, standard axioms only` (about 5–35 s depending on cache).
* `./negative-controls.sh`: 7 of 7 mutants killed (about 45 s).
* Piping code read at `f20615c` (`crates/piping-stress/src/check.rs`, `b31j.rs`, `lib.rs`).
  No Rust code was changed or run.

## Formal 2.0: checking f64 outputs against the ℝ theorem (candidate 3, route b)

Added 2026-12-18. **Historical record of the state before Formal 2.1** (next section): the
production fixes of 2.1 change several verdicts below (skewed bends are accepted; the
subnormal counterexamples now refute only the frozen pre-2.1 code, `legacy.rs`; the
recovery margin of experiments C and E is now sufficient). Commands now run through
`run-formal21.sh`. The ℝ theorems above say nothing about what the f64 code prints. This part
links the two for **one member end**: an exact bundle checker in Lean, fed with the real
f64 inputs and outputs of the Piping formulas, whose acceptance is proved to imply the ℝ
soundness statement for those exact numbers.

### Pieces

| File | Role |
|---|---|
| `PipingCertBundle.lean` | The checker. `Bundle` holds one end's inputs (section, SIFs, unit in-plane direction, computed forces of the held/installed/operating states, their certified bounds, `floor_ub`, S_A inputs), the reported f64 `sl_ub`, `se_ub`, `sa_lb`, `ratio_ub`, and 10 square-root witnesses. `Bundle.check` decides `Conds` in exact ℚ arithmetic (no square root: `hypot(x,y) ≤ w` is checked as `0 ≤ w ∧ x²+y² ≤ w²`). |
| `f64-bridge/` | Isolated Rust crate (own `[workspace]`, `cargo --offline`, own `target/`). Computes production values, proposes witnesses with outward-rounded intervals, writes bundles as Lean files. |
| `f64-bridge/src/production.rs` | Verbatim copies of the f64 code (`FORMULA_ROUNDING`, `SA_BASIC_STRESS_CAP_MPA`, `allowable_displacement_range_mpa`, `allowable_range`, `sustained`, `longitudinal`, `expansion`, and the inline `ratio_upper_bound` block, check.rs:862-891). They are `pub(crate)` or inline, so they cannot be called from outside. |
| `drift-check.py` | Fails if any `VERBATIM` block no longer occurs, line for line (whitespace, comments and `pub(crate)` normalized), in `crates/piping-stress/src`. |
| `f64-bridge/src/interval.rs`, `rigorous.rs` | Outward-rounded intervals (exact directed rounding through TwoSum/FMA residuals; forced one-ulp widening below 2^-962) and the witnesses they produce. **Untrusted**: Lean re-checks every inequality. |
| `f64-bridge/src/recovery.rs` | `RECOVERY_ROUNDING` experiment against the real engine force recovery (pinned `a0907d2`). |
| `run-formal2.sh` | End to end: drift check, compile both Lean files into `build/` with the gate, build the bridge, write `bundles/`, check every bundle, compare verdicts with `bundles/MANIFEST`. |
| `negative-controls-bundle.sh` | 5 mutants of `BundleG.Conds`; each must break the soundness proof. |

### Theorems (all `#print axioms`: `propext`, `Classical.choice`, `Quot.sound` only)

* `conds_cast`: the ℚ conditions transfer to ℝ (`Rat.cast` is an ordered field map).
* `conds_sound`: for a real bundle satisfying `Conds`, every exact force state within the
  bounds and every exact floor `≤ floor_ub` gives `EndData.ratioExact ≤ ratio_ub`. It goes
  through the round-2 theorems (`sustainedF_le_UB`, `expansion_range_upper_bound`,
  `end_ratio_sound`) and three witness lemmas (`hypot_le_of_wit`, `sustainedUB_le_wit`,
  `expansion_le_wit`).
* `Bundle.check_sound`: `b.check = true →` the same statement for the bundle's numbers
  read as reals. This is the end-to-end statement: **if the kernel accepts the bundle, the
  f64 value `ratio_ub` Piping reported for that end is a sound upper bound of the exact
  B31.3 ratio** for every force state the engine's bounds admit.
* `Bundle.refute_sound`: `b.Refute → b.Refuted`. `Refute` (decidable) holds for an end with
  axial force only and `ratio_ub < |n + P·A_f| / A_corr / 1000 / S_h`; `Refuted` says the
  computed forces are themselves an admissible exact state whose exact ratio exceeds
  `ratio_ub`, i.e. a machine-checked counterexample to the reported bound.

Every bundle verdict is proved by `decide +kernel` (kernel evaluation of the ℚ decision; no
`native_decide`, no compiled code in the trust base).

### Cases (`bundles/MANIFEST`)

| Case | Kind | Verdict |
|---|---|---|
| `straight_typical`, `bend_axis_aligned`, `eq1a_with_floor`, `sl_near_sh_credit` | positive, production f64 values | accepted |
| `zero_forces_pressure_only` | edge: zero forces and bounds, S_L from thrust only | accepted |
| `bend_axis_aligned_rigorous`, `subnormal_axial_rigorous` | positive, interval-rigorous values instead of production | accepted |
| `bend_skewed_direction` | out of scope: f64-normalized `(0.6, 0.8)` is not exactly unit | rejected (condition 3) |
| `tampered_ratio`, `tampered_witness`, `tampered_sa`, `tampered_negative_bound`, `tampered_direction` | negative: one number perturbed | rejected |
| `subnormal_axial_production`, `subnormal_axial_production_nonzero` | edge: production values with subnormal forces | **refuted** (certified counterexamples) |

`Bundle.diagnose` lists which of the 18 condition groups fail (used for the table above).

### Results on `FORMULA_ROUNDING` (= 1e-12)

1. **Proved for the accepted cases, and only for them**: the production ratio is sound.
   There is no theorem that it is sound for every input; the margin argument is checked per
   bundle.
2. **Counterexample, subnormal range** (proved in Lean, `subnormal_axial_production*`): with
   no thrust, no moments and axial force `n = 5e-324 kN`, production reports `ratio_ub = 0`
   while the exact ratio is positive; with `n = 2.475e-321 kN` it reports `5e-324`, below
   the exact ratio. A relative margin cannot cover underflow of `n / A / 1000 / S_h`.
   Physically irrelevant (forces of 1e-321 kN), but it shows the margin argument needs a
   hypothesis: intermediate values stay in the normal range.
3. **The final quotients are not outward-rounded.** `sl_ub / sh` and `se_ub / sa_lb`
   (check.rs:889-890) round to nearest; in `straight_typical` the reported
   `ratio_ub · S_h < sl_ub` exactly. The ratio is still sound because `sl_ub` itself carries
   the `1e-12` slack above the exact bound; the checker therefore compares `ratio_ub` with
   the witnesses, not with the reported intermediates. A first version that compared with
   `sl_ub` rejected correct production output.
4. **Random search, no violation found.** `f64-bridge search 100000 1`: production ≥ the
   interval-rigorous upper bound in 100000/100000 realistic ends (forces 1e-3..1e4), 751/751
   finite extreme ends (1e-320..1e300; the rest overflow), 100000/100000 tiny-force ends
   (1e-323..1e-300, where the pressure thrust dominates). Minimum relative slack
   `9.98e-13`: the f64 error of the formulas uses about 0.2 % of the margin.
5. **NaN is swallowed.** An in-plane direction `[0, 0]` gives `se_ub = NaN`; `f64::max`
   drops it, and the end's contribution equals the S_L-only ratio (the expansion term
   vanishes silently). `compiler.rs:985` builds the direction from the bend normal
   projected on the element's local `y, z`, which is a unit vector when the normal is
   perpendicular to the element, so this is not expected to be reachable; nothing in the
   code checks it. The bundle checker requires `ny² + nz² = 1` exactly.

### Results on `RECOVERY_ROUNDING` (= 64ε, `widen_for_recovery`)

`f64-bridge recovery 2000 1` runs the real `compute_internal_forces_3d_with_loads` and
compares it with the same expression in double-double arithmetic (a plain-f64 replay must
match the engine bit for bit). Worst error / allowance, where allowance =
`64ε·(‖row(k)‖·‖u_e‖ + max(|f_start|, |f_end|))`:

| Experiment | Worst ratio | |
|---|---|---|
| A: Piping load pattern (one weight + one uniform thermal), random states | 1.24e-2 | within |
| B: 1 m rigid translation + 1e-9 m stretch | 1.27e-2 | within |
| C: two distributed loads of ±1000 kN/m that nearly cancel | **2.18e4** | **insufficient** |
| D: Piping pattern, vertical held run, thermal ΔT tuned to cancel the weight's axial fixed-end force at one end | 1.14e-2 | within |

The allowance scales with the *final* forces, but the engine subtracts each fixed-end force
in turn, so its error scales with the individual fixed-end forces. C shows the margin is
not a general property of the engine. It holds for Piping's pattern because the compiler
emits at most one weight load and one uniform thermal load per element, and the thermal
fixed-end force is antisymmetric while the weight's is symmetric: they cannot cancel at
both ends, and `max(|f_start|, |f_end|)` covers the end where they do (D). That is an
argument plus experiments, **not a proof**: an open hypothesis.

### Scope and trust

What `Bundle.check_sound` covers, exactly: one member end, the formulas of check.rs:862-891
with `displacement_scale = 1`, an exactly unit in-plane direction (axis-aligned bends and
straight members), `floor_ub` given as an input (its own bound is not checked), the
engine's force bounds taken as given (after `widen_for_recovery`). What it trusts: the
Lean kernel; that the copies in `production.rs` are the production code (drift-checked,
and `allowable_displacement_range_mpa` also compared bit for bit with the real public
function on 100001 samples); that the bundle's numbers are what production computed (the
bridge asserts its trace reproduces the verbatim block bit for bit); the dyadic export
(`f64::integer_decode`).

### Open gaps

1. Production does not emit bundles; the bridge recomputes the end from copies. Hooking the
   export into `check.rs` (behind a feature) would remove the copy step.
2. `RECOVERY_ROUNDING`: hypothesis above, not proved; a proof needs a bound in terms of
   the individual fixed-end forces, or a runtime check that the compiled load pattern is
   the one argued.
3. Skewed bend directions: the f64-normalized direction is not exactly unit. The ℝ theorem
   needs `ny² + nz² = 1`; extending it to `|ny² + nz² − 1| ≤ δ` with an explicit error
   term is the next proof step.
4. Multi-range path `u / scale` (check.rs:2087) and `displacement_scale ≠ 1`: argued to
   be covered by the margin, not checked.
5. The floor (`floor_ub`) and the governing ratio of other load conditions: separate bundles
   would be needed.
6. A hypothesis "no underflow" (or a subnormal guard in production) is required for any
   general statement about `FORMULA_ROUNDING`.
7. Lean `v4.36.0` here vs Stabileo's `v4.34.1`, not tried.

### How to run

```sh
cd experimental/formal-verification
export MATHLIB_PROJECT=/path/to/lake/project/with/built/mathlib
./run-formal2.sh                     # drift check, Lean libraries, bridge, 15 bundles
./negative-controls-bundle.sh        # needs build/ from run-formal2.sh
./f64-bridge/target/release/f64-bridge search 100000 1
./f64-bridge/target/release/f64-bridge recovery 2000 1
```

The bridge builds with `cargo build --release --offline` from the local cargo cache
(`Cargo.lock` copied from the workspace; engine at git rev `a0907d2`, the same pin as
production; ~1 min cold). It writes only to `f64-bridge/target/` (git-ignored), `bundles/`
and `build/` (untracked, regenerated by `run-formal2.sh`).

### Run log (2026-12-18)

* `./run-formal2.sh`: drift check 8/8 blocks; `PipingCert.lean` 20 and
  `PipingCertBundle.lean` 4 `#print axioms` reports, standard axioms only; real link
  100001 samples, 0 bitwise mismatches; 15/15 bundles with the expected verdict
  (7 accepted, 6 rejected, 2 refuted; refuted bundles also prove `check = false`). About
  55 s.
* `./check.sh` (20 theorems) and `./negative-controls.sh` (7/7 killed): unchanged.
* `./negative-controls-bundle.sh`: 5/5 mutants killed (`no-unit-direction`,
  `witness-skips-bound`, `sa-ignores-floor`, `ratio-drops-displacement-scale`,
  `sl-ratio-held-only`), all by the proof no longer elaborating.
* `drift-check.py` also run against a copy of `crates/piping-stress/src` with
  `FORMULA_ROUNDING` changed to `1e-13`: reported `DRIFT`, exit 1.
* `search 100000 1` and `recovery 2000 1`: results above.

## Formal 2.1: conservative fixes in production, skewed bends, bundles from the real code

Formal 2.1 changes production code in
`crates/piping-stress`, always in the conservative direction: no bound can decrease, and a
degenerate input now yields a finite conservative value or `+∞` (no certified bound)
instead of being dropped.

### Production changes (`crates/piping-stress`)

| Weakness found in 2.0 | Fix | Where |
|---|---|---|
| Subnormal forces: the relative margin `1e-12` cannot cover underflow; bound 0 for a positive exact ratio | `formula_ub(x) = x·(1 + 1e-12) + 1e-200 MPa` for every `sl_ub`, `se_ub` and S_L-floor bound | check.rs `FORMULA_ABS_MPA`, `formula_ub` |
| Final quotients `sl_ub/S_h`, `se_ub/sa_lb` (and the eq. (1d) `u/scale`) round to nearest | `ratio_up(x, y) = (x/y).next_up()`: never below the exact quotient (FMA residual test in `ratio_up_is_an_upper_bound_of_the_exact_quotient`) | check.rs `ratio_up`; main block, range block, `envelope_conditions` |
| NaN swallowed by `f64::max` | `nan_max` keeps NaN; `formula_ub` and `ratio_up` turn NaN into `+∞`, which `diagnostics` reports as "Invalid stress ratio bound" | check.rs `nan_max` |
| Degenerate in-plane direction gives `S_E = NaN` (also in the *reported* ratio) | `expansion` falls back to `max(i_in, i_out)·hypot(My, Mz)`, an upper bound for every unit direction (test sweeps 360 directions) | check.rs `expansion` |
| `RECOVERY_ROUNDING` allowance scales with the final force; the engine's error scales with each fixed-end force | allowance `64ε·(‖row k‖·‖u‖ + max|f| + Σ|fef|)` with a statics bound on `Σ|fef|` per element and component | new `recovery_bound.rs`; check.rs `widen_for_recovery` |

The same fixes apply to the range path between operating conditions (`operating_range`).
`fixed_end_force_bounds` bounds each element load from statics, independent of position,
coordinate system and end releases: a distributed load of resultant `W ≤ L·max‖q‖` (or a
point load `‖P‖`) has end forces `≤ W` and fixed-end moments `≤ W·L/4` (the largest is
`4/27·W·L`, a point load at a third of a fixed–fixed span); a thermal load has axial force
`E·A·α·|ΔT|`, moments `E·I·α·|∇T|/h`, and with a release a shear `≤ 2M/L`.

Measured effect: on the two models below, every end's ratio bound moved by exactly one ulp
(relative `+2.2e-16`), none down. All 395 existing `piping-stress` tests pass unchanged
(399 with the 4 new regressions, 402 with feature `formal-bundle`).

### Opt-in export from the real code (feature `formal-bundle`)

`crates/piping-stress/src/formal_bundle.rs` (compiled only with the feature) records, per
member end and solved case, every f64 the ratio block reads and writes (`EndRecord`), from
inside the real `evaluate_compiled_results`. Recording is per thread, off until
`formal_bundle::start()`, and never changes a value (`recording_is_off_by_default_and_changes_nothing`
compares the certificate bit for bit with and without it). `tests/formal_bundles.rs`
solves real models through `solve_stress` and writes the records as JSON when
`FORMAL_BUNDLE_OUT` is set.

`f64-bridge model <JSON> <OUT>` replays each record through the drift-checked copy, which
must reproduce `sl_ub`, `se_ub`, `sa_lb` and the end's ratio **bit for bit** (it does: 0
mismatches over 672 values), then writes a Lean `Model` with interval witnesses.

### Skewed bends (PipingCertBundle.lean, generalized)

The bundle now carries the compiler's raw in-plane pair `(py, pz)`; the exact model
(`toEnd`) normalizes it in ℝ, `(py, pz)/hypot(py, pz)`, and the checker requires only
`0 < py² + pz²`. The in-plane witness condition is `x² + y² ≤ (py² + pz²)·w²`
(`SqWitS`), and `hypot_dir_le` proves it bounds the normalized expression. No square root
of `py² + pz²` is ever computed. In the models below, 72 of 144 bend ends have a direction
that is not exactly unit (every one with both components nonzero: a dyadic `a² + b² = 1`
with `a, b ≠ 0` is impossible); Formal 2.0 rejected all of them.

What is assumed: that `normalize(in_plane)` is the bend's true in-plane direction at that
end. The compiler computes `in_plane` in f64 from the bend normal and the element's local
axes (compiler.rs:985); that rounding is a modeling input here, like the section
properties.

### Whole models (PipingCertModel.lean)

`Model` = the bundles of every recorded end (keyed by element, end, case), a flag for
ends whose S_A took a floor, and the certificate's `max_ratio_upper_bound`. `Model.check`
requires every bundle to pass, `max_ub ≥` every bundle's `ratio_ub`, and, for a floored
end, `floor_ub ≥` the `sl_ub` of every bundle of the same key. Theorems (standard axioms):

* `conds_sl_sound`, `Bundle.sl_sound`: the exact S_L is at most the reported `sl_ub`.
* `model_floor_sound`: a floored end's `floor_ub` covers the exact S_L of every recorded
  condition at the same end, so the floor is no longer a trusted input at model level.
* `model_sound`: every exact ratio of every recorded end, for every admissible state and
  floor `≤ floor_ub`, is at most the reported `max_ratio_upper_bound`.
* `model_sound_floored`: the two combined, with the floor taken as another condition's
  exact S_L.

Models run (`crates/piping-stress/tests/formal_bundles.rs`): a 3D line of four DN200 runs,
one along `(3, 4, 0)/5`, three bends (the first in a skewed plane, 8 chords each), anchors
at both ends; two operating conditions (230 °C / 2 MPa and −20 °C / 1 MPa), and the same
line with one condition.

| Model | Ends | Conditions | Floored | Bend ends (not exactly unit) | Verdict |
|---|---|---|---|---|---|
| `skewed_single_condition` | 56 | 1 | 0 | 48 (24) | accepted |
| `skewed_two_conditions` | 112 | 2 | 112 | 96 (48) | accepted |
| `*_tampered_max` (max one ulp below the worst end) | | | | | rejected |
| `*_tampered_witness` (worst end's witness 0.1 % short) | | | | | rejected |
| `skewed_two_conditions_tampered_floor` (a floor one ulp below another condition's `sl_ub`) | | | | | rejected |

### Cases (`bundles/MANIFEST`), changes from 2.0

* `bend_skewed_direction`: now **accepted**.
* `tampered_direction`: now the degenerate `(0, 0)` (the NaN case): rejected.
* `subnormal_axial_production`, `_nonzero`: production values of the current code,
  **accepted** (bound `7.8e-203`).
* `legacy_subnormal_axial`, `_nonzero`: the same ends through the frozen pre-2.1 code
  (`f64-bridge/src/legacy.rs`, not drift-checked): still **refuted** in Lean, kept as
  regressions.

### Results

* `FORMULA_ROUNDING` (+ `FORMULA_ABS_MPA`), `f64-bridge search 100000 1`: production at
  least the interval-rigorous bound in 100000/100000 ends of each of four regimes
  (realistic forces; extreme 1e-320..1e300, all now finite after making the interval
  `hypot` overflow-safe; tiny; tiny without pressure thrust); 0 certified violations.
  Minimum relative slack `9.98e-13` outside the tiny-without-thrust regime, where the
  absolute term dominates. The random search does not detect the legacy subnormal bug (its
  interval lower bounds are too loose there); the targeted search does, exactly.
* `RECOVERY_ROUNDING`, `f64-bridge recovery 2000 1`, worst error/allowance:

  | Experiment | Before (2.0 allowance) | Now |
  |---|---|---|
  | A: Piping load pattern, random states | 1.24e-2 | 1.24e-2 |
  | B: 1 m rigid translation + 1e-9 m stretch | 1.27e-2 | 1.25e-2 |
  | C: two cancelling ±1000 kN/m loads | **2.18e4** | 8.12e-4 |
  | D: Piping pattern, thermal cancelling weight at one end | 1.14e-2 | 4.58e-3 |
  | E (new): 2–4 cancelling distributed + 2 cancelling thermal loads, random | **3.38e12** | 8.18e-3 |

### Proved vs. pending

Proved (Lean, standard axioms): soundness of the per-end checker for any nonzero in-plane
direction; model-level composition (maximum and floors). Checked by kernel evaluation, per
run: the 17 bundles and 7 models above. Checked bit for bit: the copy against the real
code on every recorded end.

Pending hypotheses (argued and tested, not proved):

1. `RECOVERY_ROUNDING`: that `64ε·(‖row k‖·‖u‖ + max|f| + Σ|fef|)` covers the engine's
   recovery rounding. The new term matches the error structure (and C, E pass with a
   margin of more than 100×), but there is no proof about the engine's loop.
   *(Formal 2.2: now checked exactly, per member and load case, on every recorded model;
   see "Formal 2.2" below. Still a hypothesis for models that are not recorded.)*
2. `fixed_end_force_bounds`: the statics constants (`W`, `W·L/4`, `2M/L`) for the engine's
   fixed-end force formulas, including its hinge adjustment.
3. That `FORMULA_ABS_MPA = 1e-200 MPa` exceeds every underflow error. True by orders of
   magnitude for pipe sections, but it is a per-bundle fact (checked), not a theorem.
4. The engine's certified force bounds (Stabileo T1–T13), the B31.3 transcription, the
   compiler's in-plane direction.

Not covered:

5. Ranges between operating conditions (`operating_range`, eq. (1d) scaling): fixed
   conservatively, but not bundled; they can only raise the reported maximum.
6. Ends without a certified bound (`ratio_upper_bound = None`) and models whose conditions
   compile to different meshes (no shared floor).
7. Occasional loads and the other codes.

### How to run (2.1, superseded by "How to run (2.2)")

```sh
cd experimental/formal-verification
export MATHLIB_PROJECT=/path/to/lake/project/with/built/mathlib
./run-formal21.sh               # drift check, 3 Lean libraries, Piping tests with the
                                # feature (writes models-json/), bridge, 17 bundles, 7 models
./negative-controls-bundle.sh   # 9 mutants of Conds / Model.check
./check.sh && ./negative-controls.sh
./f64-bridge/target/release/f64-bridge search 100000 1
./f64-bridge/target/release/f64-bridge recovery 2000 1
# Piping's full suite, with and without the feature:
(cd ../.. && cargo test -p piping-stress --release -j 2 -- --test-threads=2)
(cd ../.. && cargo test -p piping-stress --release -j 2 --features formal-bundle -- --test-threads=2)
```

Cargo uses 2 jobs (`run-formal21.sh` sets `CARGO_BUILD_JOBS=2` unless already set) and
honors `CARGO_TARGET_DIR`. `run-formal2.sh` is now an alias of `run-formal21.sh`.

### Run log (2026-12-18, Formal 2.1)

* Baseline before any change: `cargo test -p piping-stress --release` on a clean copy of
  `f20615c`: 395 passed, 0 failed.
* After: 399 passed (395 + 4 regressions); with `--features formal-bundle`: 402 passed.
* `./run-formal21.sh`: drift check 12/12 blocks; `PipingCert` 20, `PipingCertBundle` 4,
  `PipingCertModel` 5 axiom reports, standard axioms only; 7 Piping tests with the
  feature; copy vs real code 0/672 mismatches; 17 bundles and 7 models with the expected
  verdicts. About 2 min with warm build directories.
* `./negative-controls-bundle.sh`: 9/9 killed (`no-direction-check`,
  `witness-ignores-direction-length`, `witness-skips-bound`, `sa-ignores-floor`,
  `ratio-drops-displacement-scale`, `sl-ratio-held-only`, `model-skips-floor`,
  `model-skips-max`, `model-floor-other-keys-only`), all by the proof no longer
  elaborating.
* `./check.sh` 20 theorems; `./negative-controls.sh` 7/7: unchanged.
* `search 100000 1`, `recovery 2000 1`: above.
* A first full run failed on `subnormal_axial_production`: the scaled interval `hypot`
  used `2f64.powi(1074) = ∞` and its reciprocal `0`, so `hypot([0, 2^-1074], 0)` came out
  `[0, 0]` and the witnesses were 0 (Lean rejected the bundle, as it should: `SustWit`
  failed). Fixed by clamping the scaling exponent to `[-1022, 1022]` and building `2^k`
  exactly (`pow2`); regression `interval::tests::hypot_of_the_smallest_subnormal_is_not_zero`
  (`cargo test --release` in `f64-bridge`). Re-run: exit 0, 27 `ok` lines; search and
  negative controls repeated with the same results.

## Formal 2.2: the recovery rounding checked exactly, linked models, a second geometry

This step closes the `RECOVERY_ROUNDING` gap
(the last tested-but-unproved step between Stabileo's certified displacement error and the
force bounds the ratio checker consumes) with a per-bundle check on real recovery data,
in Lean, with cancellation controls.

### What is checked, and how

The engine recovers the forces of a frame member as (`compute_internal_forces_3d_with_loads`,
standard 12-DOF branch) `f = s ⊙ (K·(T·ũ) − Σ fef)`: local stiffness `K`, rotation `T`,
the member's 12 solved global displacements `ũ`, each load's fixed-end forces, and the
`ElementForces3D` sign convention `s`. Piping's bound for a member component is
`w = b0 + γ·(‖row‖·‖ũ‖ + max|f| + q)` (`widen_for_recovery`), with `b0` Stabileo's
`force_bounds_3d` (displacement error only).

1. **Recording (production, feature `formal-bundle` only).** `solve_solution` records, per
   condition, friction-envelope case and load case (`sus`, `ope`, `sus_installed`): the
   solver input, the solved displacements, the engine's forces before the rigid lengths are
   carried across, and `b0` and `w` per element (`formal_bundle::RecoveryRecord`,
   `check.rs::record_recovery`). Without the feature nothing is compiled; with it, nothing
   computed changes (`recording_is_off_by_default_and_changes_nothing`).
2. **Rebuild and replay (bridge, Rust).** `recovery_model::extract` reruns the real
   `compute_internal_forces_3d_with_loads` on the recorded input and displacements (must
   equal the recorded forces bit for bit), rebuilds `K`, `T`, `ũ` and every `fef` with the
   engine's own public element functions, and replays `s ⊙ (K·(T·ũ) − Σ fef)` in f64 in the
   engine's loop order (must equal the engine bit for bit). JSON floats are parsed with
   `serde_json/float_roundtrip`; the two replays would catch a miss.
3. **Exact check (Lean, `PipingCertRecovery.lean`).** A `RecBundle` carries those f64 data
   as exact dyadics. `RecBundle.check` decides in ℚ, for each of the 12 rows,
   `|f̃ᵢ − sᵢ·(K·T·ũ − Σ fef)ᵢ| + b0_{c(i)} ≤ w_{c(i)}`. No rounding model, no error
   analysis of the engine's loop: the error is measured exactly on the recorded data.
4. **Link (Lean).** A `LinkedModel` is the `Model` of Formal 2.1 plus every recovery bundle
   and, for each end, the indices of its element's held, installed and operating bundles.
   `linkOk` requires the end's forces to be those bundles' f64 forces at that end and the
   end's bounds to be at least their `w`; `LinkedModel.check` requires every end to be
   linked.

| Theorem (`PipingCertRecovery.lean`, standard axioms only) | Statement |
|---|---|
| `RecBundle.sound` | check passes ⇒ for every `u*` with `|(K·T·(u* − ũ))ᵢ| ≤ b0_{c(i)}` (`EngineBound`), `|sᵢ·(K·T·u* − Σ fef)ᵢ − f̃ᵢ| ≤ w_{c(i)}` |
| `RecBundle.within` | the same, as `Within` for one end's `[n, t, my, mz]`, against any bound ≥ `w` |
| `RecBundle.refute_sound` | `Refute` (decidable; `b0 = 0` and some row's exact error > `w`) ⇒ `ũ` satisfies `EngineBound` and the conclusion of `sound` fails: `w` is not a sound recovery bound |
| `LinkedModel.covers` | check passes ⇒ every recorded end has a link |
| `LinkedModel.sound` | check passes ⇒ for every end, every exact displacement vectors of its element (held, installed, operating) within the engine's guarantee, and every floor ≤ `floor_ub`: the exact B31.3 ratio at the exact recovered forces ≤ the reported `max_ratio_upper_bound` |

So, for the recorded models, `LinkedModel.sound` replaces the `Within` hypothesis of
Formal 2.1 by Stabileo's own displacement guarantee: **the recovery allowance is no longer
a hypothesis there**.

### Geometries

| Model (Piping test, real `solve_stress`) | Ends | Member load cases | `fef` vectors | Worst exact error / `(w − b0)` | Worst / pre-2.1 allowance | Linked verdict |
|---|---|---|---|---|---|---|
| `skewed_single_condition`: 3D line, skewed + axis-aligned bends, 2 anchors | 56 | 56 | 84 | 7.10e-3 | 7.10e-3 | accepted |
| `skewed_two_conditions`: same, HOT and COLD, S_L floors | 112 | 112 | 168 | 9.32e-3 | 9.32e-3 | accepted |
| `expansion_loop` (new): horizontal loop, 4 bends, preset spring hanger, flexible end support | 58 | 58 | 87 | 4.43e-3 | 4.43e-3 | accepted |

On Piping's own load pattern (one weight and one uniform thermal load per member) the
allowance is used at under 1 %, and the 2.1 `Σ|fef|` term changes nothing visible: the
pre-2.1 allowance would also have passed. No member was skipped (no trusses, warping,
partial loads or B31J rigid lengths in these models).

### Cancellation controls

| Case (`bundles/`) | Data | Allowance | Exact error / allowance | Verdict (kernel) |
|---|---|---|---|---|
| `recovery_cancel_c_legacy_allowance` | experiment C: ±1000 kN/m loads that nearly cancel, real engine | pre-2.1 | 2.18e4 | **refuted** |
| `recovery_cancel_c_current_allowance` | same data | current | 8.12e-4 | accepted |
| `recovery_cancel_e_legacy_allowance` | worst of 2000 experiment-E members (seed 1): 2–4 cancelling distributed + 2 cancelling thermal loads | pre-2.1 | 2.97e12 | **refuted** |
| `recovery_cancel_e_current_allowance` | same data | current | 2.14e-3 | accepted |

The refutations are kernel-checked counterexamples to the Formal 2.0 recovery allowance
(`RecBundle.Refuted`: the exact recovered force at the solved displacements lies outside
the allowance). The current allowance on the same data is accepted exactly.

Tampered linked models (each of the three geometries), all rejected by the kernel:
`_linked_tampered_displacement` (one `ũ` entry × (1 + 1e-6)), `_linked_dropped_fef` (the
largest fixed-end force vector removed: the cancellation term the check must see),
`_linked_w_above_end_bound` (a `w` above its end's bound: the link fails),
`_linked_unlinked_end` (one end without a link: coverage fails).

Lean mutants (`negative-controls-bundle.sh`, 7 new, all killed): `rec-check-drops-b0`,
`rec-check-start-rows-only`, `engine-bound-wrong-sign`, `end-bound-wrong-component`,
`link-skips-held-bound`, `link-ope-from-held`, `linked-without-coverage`.

### Proved, checked, assumed

* **Proved in Lean, for all data:** the five theorems above, plus everything of 2.1.
* **Checked by the Lean kernel, per run:** the 3 linked models (226 member load cases,
  339 fixed-end force vectors, 226 ends) and their 12 tampered variants; the 4
  cancellation cases.
* **Checked bit for bit in Rust, per run:** the engine's recovery rerun on the recorded
  displacements equals the recorded forces; the replay with the rebuilt `K`, `T`, `fef`
  equals the engine; the drift-checked copies equal production (14 blocks, now including
  `RECOVERY_ROUNDING` and the allowance formula the synthetic cases use).
* **Imported hypotheses (not proved here):**
  1. Stabileo's `force_bounds_3d` guarantee, `EngineBound` (its T1–T13, `‖u* − ũ‖₂ ≤
     abs_bound`, `‖T‖₂ ≤ T_NORM`). The theorems take it per member, as a hypothesis.
  2. That the rebuilt `K`, `T`, `fef` are the engine's data. Evidence: the engine's own
     public functions on the recorded input, and an exact f64 replay. Not a proof: the
     check is about the rebuilt data.
  3. That the recorded input and displacements are what the solve used. The engine's
     recovery rerun from them gives the recorded forces bit for bit.
  4. The B31.3 transcription, the SIFs, the compiler's in-plane direction (as in 2.1).
* **Not covered:** models that are not recorded (for them `RECOVERY_ROUNDING` and the
  statics bound `fixed_end_force_bounds` remain argued and tested); B31J rigid lengths
  (`rigid_length_bound` is proved over ℝ, but rigid members are skipped by the recovery
  export and their ends would be unlinked); trusses, warping members, partial-span loads
  (skipped, counted); the installed sustained state of nonlinear-contact models (recorded
  and linkable, not exercised by these models); ranges between operating conditions; the
  physical model itself (mesh, B31J flexibility, loads). *(Formal 2.3 covers rigid
  lengths, the installed state and the ranges for recorded models; see below.)*

### How to run (2.2, superseded by "How to run (2.3)")

```sh
cd experimental/formal-verification
export MATHLIB_PROJECT=/path/to/lake/project/with/built/mathlib
./run-formal22.sh               # drift check (14 blocks), 4 Lean libraries, Piping tests with
                                # the feature (writes models-json/), bridge, 21 bundles,
                                # 25 models (incl. 15 linked)
./negative-controls-bundle.sh   # 16 mutants
(cd f64-bridge && cargo test --release -j 2)
# Piping's full suite, with and without the feature:
(cd ../.. && cargo test -p piping-stress --release -j 2 -- --test-threads=2)
(cd ../.. && cargo test -p piping-stress --release -j 2 --features formal-bundle -- --test-threads=2)
```

`run-formal21.sh` and `run-formal2.sh` are aliases of `run-formal22.sh`. Lean files are
checked one at a time; the largest linked model takes about 36 s and peaks at about 12 GB
resident (6 GB of it is the mapped Mathlib `.olean` files, as for any file here).

### Run log (2026-12-18, Formal 2.2)

* `./run-formal22.sh`: exit 0, 50 `ok` lines (4 libraries: `PipingCertRecovery` 6 axiom
  reports; 21 bundles; 25 models), 7 min 36 s with warm build directories.
* `./negative-controls-bundle.sh`: 16/16 killed, all by the proof no longer elaborating.
* `cargo test -p piping-stress --release`: 399 passed; with `--features formal-bundle`:
  403 passed (402 + `records_expansion_loop`). `cargo clippy --features formal-bundle
  --all-targets`: no warnings.

## Formal 2.3: B31J rigid lengths, nonlinear contact with an installed state, ranges between conditions

This step extends the chain of 2.2 (Stabileo's
displacement guarantee → exact recovery → exact ratio) to the parts of a recorded model it
did not reach: the ends of B31J rigid lengths, the installed sustained state of a
nonlinear-contact model, the ranges between operating conditions (`operating_range`), and
the eq. (1d) scaling of the greatest range (`envelope_conditions`).

### Inventory and link checks after review

The model export includes an inventory of solver member IDs, the number of load
cases per condition and the edges that received an equivalent-cycle correction.
The bridge derives numeric condition IDs in sorted order. Load tags 0, 1 and 2
identify held, operating and installed recovery records. A missing installed
state reuses the held record. A shorter friction envelope reuses its last case,
matching the solver.

* `RecBundle.Conds` rejects negative engine bounds. `engineBound_self` proves that
  the recorded displacement satisfies the hypothesis for every accepted bundle.
* `FullModel.inventoryOk` checks a nonempty roster, unique member and end keys,
  both ends of each member in each case, and both ends for every unordered
  condition pair. Unique in-domain keys and exact counts establish coverage
  relative to the supplied roster. The checker requires a sustained floor for
  repeated eq. (1b) ends.
* `FullModel.audit` checks the member, side, condition, case, load and scale
  before checking forces. It reconstructs the permitted rigid transfer from the
  table, including the sign. A zero-arm link requires exact equality of the
  recorded force components. `xOk` still covers rounding for transported ends.
* A recording session ends at `take()`. Read auxiliary buffers first. With
  recording off the optional feature avoids cloning the solve results.
* The Rust bridge rejects duplicate records, extra or missing scales, orphaned
  scales and contributions above the reported maximum. `check-records.py`
  exercises nine malformed inputs. Seven additional full-model variants test
  negative bounds, wrong links, deleted ends or ranges, a missing floor and a
  removed scale. The older run log below predates these controls.

The guarantees are conditional on the recorded solver input, inventory and
mapping from source IDs to tags. Replacing those inputs consistently can
describe a different model. The check cannot authenticate the original network,
establish that every required scale was selected by production, or validate
the catalogue or code transcription. The five examples use frictionless
contact. Positive-friction validation remains open.

### What is checked, and how

1. **Recording (production, feature `formal-bundle` only).** Besides the 2.2 records,
   `operating_range` records every range end (`RangeRecord`: both conditions' sections,
   the enveloped SIFs, the displacement scales, the six force states and their bounds,
   the floor, and the computed `sl_ub`, `se_ub`, `sa_lb`, `ratio_ub`);
   `envelope_conditions` records every eq. (1d) scale it applies (`ScaleRecord`), and the
   recovery records name the rigid lengths (`rigid_lengths`: rigid id, branch id, side,
   length).
2. **Transported links (`PipingCertRange.lean`, `Xport`, `xOk`, `RecBundle.xwithin`).**
   An end is tied to the recovery bundle of one member at one side through
   `N, T` unchanged, `My + cy·Vz`, `Mz + cz·Vy`. An ordinary end uses its own member with
   `cy = cz = 0`; the ends of a rigid length use the branch member with the coefficients of
   `transport_rigid_lengths` (`at_start`: rigid start `(−r, +r)`, rigid end a copy;
   otherwise rigid start a copy, rigid end `(+r, −r)`). `xOk` decides in ℚ, per
   component, `|x − transport(f̃)| + transport(w) ≤ bound`, with `transport(w) = (w_N,
   w_T, w_My + |cy|·w_Vz, w_Mz + |cz|·w_Vy)`. So the f64 rounding of the transport and of
   the bound sum is measured exactly, not assumed.
3. **Range bundles (`RangeG`, `Range.check`, `range_conds_sound`).** The exact range is
   `ka·(oa − sa) − kb·(ob − sb)` (each condition's operating minus held sustained state,
   times its displacement scale), and the same with the installed states; its S_E error
   is `ka·(b_sa + b_oa) + kb·(b_sb + b_ob)`; S_A takes the largest exact S_L of both
   conditions' held and installed states and the floor. `RangeG.Conds` carries interval
   witnesses for the four S_L and the two S_E and checks them exactly against the
   recorded `sl_ub`, `se_ub`, `sa_lb`, `ratio_ub`, as `BundleG.Conds` does for one
   condition.
4. **Eq. (1d) scales (`scaleOk`).** A scale is data: the checker requires `0 < scale ≤ 1`
   and `ratio_ub ≤ max_ub · scale` for every end or range end it is attached to (the
   condition's installed candidate `(None, to)` scales that condition's ends of the edge;
   a range candidate `(from, to)` scales that range's ends of the edge; 1 otherwise).
5. **Full model (`FullModel.check`).** The 2.1 `Model`, every recovery bundle checks,
   every end has a transported link (held, installed, operating) with its scale, every
   range bundle checks, every range floor is at least the `sl_ub` of every recorded
   condition at the same end, and every range end has a transported link (six bundles)
   with its scale.

| Theorem (`PipingCertRange.lean`, standard axioms only) | Statement |
|---|---|
| `RecBundle.xwithin` | recovery check passes and `xOk` ⇒ for every `u*` within the engine's guarantee, the transported exact forces are within the end's bound |
| `range_conds_sound` / `Range.check_sound` | range check passes ⇒ for all exact states within their bounds, every floor ≤ `floor_ub` and every `scale > 0`: `S_E,exact / (scale · S_A(max(S_L,exact, floor))) ≤ ratio_ub / scale` |
| `FullModel.covers` | check passes ⇒ every end and every range end is linked |
| `FullModel.end_sound` | check passes ⇒ for every end, the exact ratio at the transported exact recovered forces of any displacements within the engine's guarantee, **divided by the end's eq. (1d) scale**, is ≤ `max_ratio_upper_bound` |
| `FullModel.range_sound` | check passes ⇒ for every range end, the exact range ratio at the transported exact forces of the six members' displacements within the engine's guarantee, with S_A multiplied by the scale, is ≤ `max_ratio_upper_bound` |
| `FullModel.range_floor_sound` | check passes ⇒ a range's floor bounds the exact S_L of every recorded condition at the same end |

### Production change (`crates/piping-stress/src/check.rs`)

The first full tee model was **rejected** by the kernel: at the rigid start of the B31J
branch (`at_start`, `My = My_b − Vz_b·r`), the bound `b_My + r·b_Vz`, summed in f64 to
nearest, sat below the exact sum plus the rounding of the transport itself.
`rigid_length_bounds` now adds `RIGID_TRANSPORT_ROUNDING = 4ε` times
`(b_M + r·b_V) + |M| + |V|·r` at the branch end the transport carries, and drops the
bound of a rigid length whose branch has no forces. Bounds only grow, so no verdict is
loosened. Regression test: `rigid_moment_bound_covers_the_transport_rounding` (10⁵
random cases plus the tee's data, residuals recovered exactly with TwoSum and FMA). The
tampered variant `tee_two_conditions_full_rigid_pre23_bound` rebuilds the rigid ends with
the pre-2.3 bound and is rejected by the kernel.

### Geometries (new)

| Model (Piping test, real `solve_stress`) | Ends | Range ends | Member load cases | Worst exact error / `(w − b0)` | Full verdict |
|---|---|---|---|---|---|
| `tee_two_conditions`: DN200 header with a DN150 branch through a B31J welding tee (rigid length 0.10955 m at the branch start), a bend in the branch; HOT 200 °C / 1.5 MPa and WARM 120 °C / 1 MPa | 52 (4 on the rigid length) | 26 | 48 (4 rigid skipped: transported) | 7.23e-3 | accepted |
| `rests_two_conditions`: risers to a run on two frictionless rests with nonlinear contact; HOT 250 °C lifts the run off the rests, so HOT keeps an installed sustained state | 84 (42 with an installed state) | 42 (all with an installed state; all scaled by eq. (1d), ≈ 0.84) | 105 (incl. 21 `sus_installed`) | 1.09e-2 | accepted |

The 2.1/2.2 geometries (`skewed_single_condition`, `skewed_two_conditions`,
`expansion_loop`) now also give a `FullModel` each (their JSON has range records), which
supersedes their 2.2 `LinkedModel`.

### Negative controls

Tampered full models, all rejected by the kernel (tee and rests models):
`_full_tampered_displacement`, `_full_dropped_fef`, `_full_w_above_end_bound`,
`_full_unlinked_end` (as in 2.2), `_full_unlinked_range` (range coverage),
`_full_range_short_witness` (one range's S_E witness 0.1 % short),
`_full_range_floor_lowered` (a range floor one ulp below a condition's `sl_ub` at the same
end), and per geometry: `_full_rigid_untransported` (rigid ends linked with `cy = cz = 0`),
`_full_rigid_pre23_bound` (tee), `_full_scale_halved` (the scale of the tightest scaled
end halved, tee; of the tightest scaled range end, rests), `_full_installed_as_held` (a range's installed states linked to the held
recovery: the installed state is not the held one, rests).

Lean mutants (`negative-controls-bundle.sh`, 10 new): `transport-bound-drops-shear`,
`transport-wrong-sign`, `range-sl-skips-installed-a`, `range-error-drops-held-bound`,
`range-sa-ignores-floor`, `scale-skips-max`, `scale-unbounded`, `range-floor-unchecked`,
`rlink-ope-from-held`, `full-without-range-coverage`.

### Proved, checked, assumed

* **Proved in Lean, for all data:** the theorems above, plus everything of 2.0–2.2.
* **Checked by the Lean kernel, per run:** the five full models and their tampered
  variants (numbers in the run log).
* **Checked in Rust, per run:** as 2.2 (engine rerun and replay bit for bit, drift check);
  the range witnesses are proposed by interval evaluation and only pre-checked in f64.
  There is no drift-checked copy of `operating_range`: the range bundle checks the
  recorded outputs against exact witnesses, so a copy is not needed for soundness, but a
  difference between the recorded inputs and what `operating_range` meant would not be
  caught (as for any recorded datum).
* **Assumed, and stated as such:**
  1. Stabileo's `force_bounds_3d` guarantee per member (`EngineBound`), as in 2.2.
  2. **Rigid lengths:** the exact forces of a rigid length are *defined* as the statics
     transport of the branch member's exact forces. That is Piping's model (the 100×
     stiffened member carries no load, B31J-2017 Fig. C-2-3), not something proved about
     the stiffened member the solver sees; the solver's own forces on that member are not
     used.
  3. **Nonlinear contact:** `b0` and the recovery are those of the linear system of the
     converged contact state (the support configuration the solver ended in). Nothing
     here says that state is the physical one, that the contact iteration converged to
     the right state, or that another state would not govern. The installed state is
     whatever production kept (`sus_installed`); the check covers it as data.
  4. **Eq. (1d):** the scale used for certification is the next smaller float below the nominal `f(N_eq)/f(N)` from production. The equivalent-cycle
     count `N_eq = N_E + Σ (S_i/S_E)³·N_i`, the choice of the greatest range and the `f`
     table are **not** checked; the theorems only say the reported maximum bounds the
     exact ratios *with* those scales. A wrong scale ≤ 1 would make the claim refer to a
     wrong S_A, not an unsound one relative to that S_A.
  5. The B31.3 transcription, the SIFs and the compiler's direction (as in 2.1); the range
     uses condition a's nominal section and the enveloped SIFs, as production does.
* **Not covered:** unrecorded models; trusses, warping members, partial-span loads
  (skipped, counted); friction (the rests model is frictionless, the friction envelope is
  recorded per case but not exercised with friction > 0 here); the physical model itself.

### Files (2.3)

| File | Change |
|---|---|
| `PipingCertRange.lean` | new: `Xport`, `xOk`, `RecBundle.xwithin`; `RangeG`, `range_conds_sound`, `Range.check_sound`; `scaleOk`, `FullModel` and its four theorems |
| `f64-bridge/src/full.rs` | new: parses range, scale and rigid-length records; interval witnesses for range bundles; transported links; writes `FullModel`s and their tampered variants |
| `f64-bridge/src/linked.rs`, `model.rs`, `main.rs` | the recovery rebuild is shared (`linked::rebuild`); a JSON with range records goes to `full::run` |
| `crates/piping-stress/src/check.rs` | `RIGID_TRANSPORT_ROUNDING`, `rigid_moment_bound`, `rigid_length_bounds` with the branch forces; records ranges, scales and rigid lengths (feature only); regression test |
| `crates/piping-stress/src/formal_bundle.rs` | `RangeRecord`, `ScaleRecord`, `rigid_lengths` |
| `crates/piping-stress/tests/formal_bundles.rs` | `records_tee_with_rigid_length`, `records_rests_with_installed_state` |
| `run-formal23.sh`, `negative-controls-bundle.sh` | the new library, filter and mutants |

### How to run (2.3)

Use a Lake project with Lean 4.36.0 and Mathlib v4.36.0 already built, plus
Python 3, Bash, elan and Rust. Populate both Cargo caches once with
`cargo fetch --locked` at the repository root and
`cargo fetch --locked --manifest-path experimental/formal-verification/f64-bridge/Cargo.toml`.
The script builds offline with two Cargo jobs by default. Allow at least 12 GB
of available memory for larger Lean examples.

The runner recreates `models-json/`, `models/` and `bundles/`. Keep personal data
outside those directories. It compares generated verdict lists to
`expected-models.txt` and `expected-bundles.txt` before checking each proof.

```sh
cd experimental/formal-verification
export MATHLIB_PROJECT=/path/to/lake/project/with/built/mathlib
./run-formal23.sh               # drift check (15 blocks), 5 Lean libraries, Piping tests with
                                # the feature (writes models-json/), bridge, bundles, models
                                # (incl. full models and their tampered variants)
./negative-controls-bundle.sh   # 27 mutants
(cd f64-bridge && cargo test --release -j 2)
(cd ../.. && cargo test -p piping-stress --release -j 2 -- --test-threads=2)
(cd ../.. && cargo test -p piping-stress --release -j 2 --features formal-bundle -- --test-threads=2)
```

`run-formal22.sh`, `run-formal21.sh` and `run-formal2.sh` are aliases of `run-formal23.sh`.

### Run log (2026-12-18, Formal 2.3)

* `./run-formal23.sh`: exit 0, 68 `ok` lines (5 libraries: `PipingCertRange` 7 axiom
  reports; 21 bundles; 42 models: 10 accepted, 32 rejected as their MANIFEST says, of
  which 24 full models: 5 accepted, 19 tampered and rejected), 12 min 14 s with warm build
  directories. Measured alone, the tee full model took 53 s and 8.5 GB resident (most of
  it the mapped Mathlib `.olean` files); the larger files were not measured separately.
* All five full models linked every end and every range end (0 unlinked); the recovery
  rebuild matched the engine bit for bit everywhere (4 rigid member cases of the tee
  skipped and covered by transport instead).
* `./negative-controls-bundle.sh`: 26/26 killed (16 from 2.2, 10 new), all by the proof no
  longer elaborating; 2 min 6 s.
* `cargo test -p piping-stress --release`: 400 passed (399 + the rigid-length regression);
  with `--features formal-bundle`: 406 passed (+ 6 `formal_bundles` tests). `cargo clippy
  -p piping-stress --all-targets`, with and without the feature: no warnings.
* `f64-bridge`: `cargo test --release`: 3 passed (new: `transport_matches_transport_rigid_lengths`).
* Drift check: 14/14 blocks (no new block: `rigid_length_bounds` and `operating_range` are
  not copied; see "Proved, checked, assumed").
