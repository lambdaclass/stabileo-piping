#!/usr/bin/env bash
# Negative controls for the bundle, model and recovery checkers: each mutant drops or weakens
# one condition of `BundleG.Conds` (PipingCertBundle.lean), `Model.check`
# (PipingCertModel.lean), `RecBundle.Conds` / `linkOk` / `LinkedModel.check`
# (PipingCertRecovery.lean), or `xOk` / `RangeG.Conds` / `scaleOk` / `FullModel.check`
# (PipingCertRange.lean).
# Every mutant must fail to compile or report sorryAx; the unmutated files must pass. Needs
# build/PipingCert.olean, PipingCertBundle.olean, PipingCertModel.olean and
# PipingCertRecovery.olean (run-formal23.sh step 2). Mutants go
# to a temporary directory, never over the sources.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
proj="${MATHLIB_PROJECT:?set MATHLIB_PROJECT to a lake project with a built Mathlib}"
toolchain="$(tr -d '[:space:]' < "$proj/lean-toolchain")"
paths=()
for p in "$proj"/.lake/packages/*/.lake/build/lib/lean; do paths+=("$p"); done
LEAN_PATH="$(IFS=:; echo "${paths[*]}"):$here/build"
export LEAN_PATH
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
mutants=(
  # name|perl substitution (applied once: the first match is inside BundleG.Conds)
  'PipingCertBundle|no-direction-check|s/  0 < b\.ny \^ 2 \+ b\.nz \^ 2 ∧/  True ∧/'
  'PipingCertBundle|witness-ignores-direction-length|s/x \^ 2 \+ y \^ 2 ≤ s \* w \^ 2/x ^ 2 + y ^ 2 ≤ w ^ 2/'
  'PipingCertBundle|witness-skips-bound|s/SqWit \(\|x\.my\| \+ b\.my\) \(\|x\.mz\| \+ b\.mz\) w1/SqWit (|x.my|) (|x.mz|) w1/'
  'PipingCertBundle|sa-ignores-floor|s/b\.sa_lb ≤ allowableG b\.eq1b b\.f b\.sc b\.shA \(max b\.sl_ub b\.floor_ub\) ∧/b.sa_lb ≤ allowableG b.eq1b b.f b.sc b.shA b.sl_ub ∧/'
  'PipingCertBundle|ratio-drops-displacement-scale|s/\(b\.weH3 \/ 1000 \* b\.ds ≤ b\.ratio_ub \* b\.sa_lb ∧ b\.weI3 \/ 1000 \* b\.ds ≤ b\.ratio_ub \* b\.sa_lb\)/(b.weH3 \/ 1000 ≤ b.ratio_ub * b.sa_lb ∧ b.weI3 \/ 1000 ≤ b.ratio_ub * b.sa_lb)/'
  'PipingCertBundle|sl-ratio-held-only|s/\(b\.wsH2 ≤ b\.ratio_ub \* b\.shL ∧ b\.wsI2 ≤ b\.ratio_ub \* b\.shL\)/(b.wsH2 ≤ b.ratio_ub * b.shL ∧ True)/'
  'PipingCertModel|model-skips-floor|s/decide \(e.\.b\.sl_ub ≤ e\.b\.floor_ub\)/true/'
  'PipingCertModel|model-skips-max|s/decide \(e\.b\.ratio_ub ≤ m\.max_ub\)/true/'
  'PipingCertModel|model-floor-other-keys-only|s/!\(decide \(e.\.key = e\.key\)\)/decide (e'"'"'.key = e.key)/'
  'PipingCertRecovery|rec-negative-b0|s/∀ c : Fin 6, 0 ≤ b\.b0 c/∀ c : Fin 6, -1 ≤ b.b0 c/'
  'PipingCertRecovery|rec-check-drops-b0|s/\|b\.f i - recF b\.K b\.T b\.fef b\.u i\| \+ b\.b0 \(comp i\) ≤ b\.w \(comp i\)/|b.f i - recF b.K b.T b.fef b.u i| ≤ b.w (comp i)/'
  'PipingCertRecovery|rec-check-start-rows-only|s/∀ i : Fin 12, \|b\.f i/∀ i : Fin 12, i.val < 6 → |b.f i/'
  'PipingCertRecovery|engine-bound-wrong-sign|s/fun l => v l - b\.u'"'"' l/fun l => v l + b.u'"'"' l/'
  'PipingCertRecovery|end-bound-wrong-component|s/⟨b\.w 0, b\.w 3, b\.w 4, b\.w 5⟩/⟨b.w 0, b.w 2, b.w 4, b.w 5⟩/'
  'PipingCertRecovery|link-skips-held-bound|s/ && Q4\.leb rs\.wQ e\.b\.b_sus//'
  'PipingCertRecovery|link-ope-from-held|s/Q4\.eqb e\.b\.ope \(ro\.endQ/Q4.eqb e.b.ope (rs.endQ/'
  'PipingCertRecovery|linked-without-coverage|s/ &&\n  \(List\.range L\.m\.ends\.length\)\.all \(fun k => L\.links\.any \(fun l => l\.1 == k\)\)//'
  'PipingCertRange|transport-bound-drops-shear|s/b\.w 4 \+ \|x\.cy\| \* b\.w 2/b.w 4/'
  'PipingCertRange|transport-wrong-sign|s/b\.f \(rMy x\.start\) \+ x\.cy \* b\.f \(rVz x\.start\)/b.f (rMy x.start) - x.cy * b.f (rVz x.start)/'
  'PipingCertRange|range-sl-skips-installed-a|s/SustWit r\.aA r\.zA r\.tA r\.i_sus r\.i_t_sus r\.ia r\.bia r\.wia1 r\.wia2 ∧ r\.wia2 ≤ r\.sl_ub ∧/True ∧ True ∧/'
  'PipingCertRange|range-error-drops-held-bound|s/\(rangeE r\.ka r\.kb r\.bsa r\.boa r\.bsb r\.bob\)/(rangeE r.ka r.kb r.boa r.boa r.bob r.bob)/'
  'PipingCertRange|range-sa-ignores-floor|s/r\.sa_lb ≤ allowableG r\.eq1b r\.f r\.sc r\.sh \(max r\.sl_ub r\.floor_ub\) ∧/r.sa_lb ≤ allowableG r.eq1b r.f r.sc r.sh r.sl_ub ∧/'
  'PipingCertRange|scale-skips-max|s/decide \(0 < sc ∧ sc ≤ 1 ∧ ub ≤ max_ub \* sc\)/decide (0 < sc ∧ sc ≤ 1 ∧ True)/'
  'PipingCertRange|scale-unbounded|s/decide \(0 < sc ∧ sc ≤ 1 ∧ ub ≤ max_ub \* sc\)/decide (True ∧ sc ≤ 1 ∧ ub ≤ max_ub * sc)/'
  'PipingCertRange|range-floor-unchecked|s/decide \(e\.b\.sl_ub ≤ q\.r\.floor_ub\)/true/'
  'PipingCertRange|rlink-ope-from-held|s/xOk a3 l\.x q\.r\.oa q\.r\.boa/xOk a1 l.x q.r.oa q.r.boa/'
  'PipingCertRange|full-without-range-coverage|s/ &&\n  \(List\.range F\.ranges\.length\)\.all \(fun k => F\.rlinks\.any \(fun l => l\.k == k\)\)//'
)
run() { # file -> 0 iff it compiles cleanly with no sorryAx
  local out
  out="$(cd "$(dirname "$1")" && elan run "$toolchain" lean "$1" 2>&1)" || { echo "$out"; return 1; }
  echo "$out"
  ! echo "$out" | grep -qE 'sorryAx|error'
}
for base in PipingCertBundle PipingCertModel PipingCertRecovery PipingCertRange; do
  run "$here/$base.lean" > "$tmp/base.log" || { cat "$tmp/base.log"; echo "error: unmutated $base.lean fails" >&2; exit 1; }
  echo "unmutated $base.lean: passes"
done
fail=0
for m in "${mutants[@]}"; do
  base="${m%%|*}"; rest="${m#*|}"; name="${rest%%|*}"; expr="${rest#*|}"
  f="$tmp/$base.lean"
  perl -0pe "$expr" "$here/$base.lean" > "$f"
  if cmp -s "$f" "$here/$base.lean"; then
    echo "MUTANT NOT APPLIED: $name" >&2; fail=1; continue
  fi
  if run "$f" > "$tmp/$name.log" 2>&1; then
    echo "SURVIVED (bad): $name" >&2; fail=1
  else
    echo "killed: $name ($(grep -m1 -oE 'error: [^.]*' "$tmp/$name.log" | head -c 90 || echo sorryAx))"
  fi
done
exit $fail
