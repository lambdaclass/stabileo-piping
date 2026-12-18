#!/usr/bin/env bash
# Negative controls: each mutant weakens one bound the way a plausible bug in check.rs would.
# Every mutant must FAIL check.sh; the unmutated file must pass. Mutants are written to a
# temporary directory, never over PipingCert.lean. Same MATHLIB_PROJECT as check.sh.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
mutants=(
  # name|perl substitution (applied once)
  'no-bending-error|s/let bending_error := max s\.i_in s\.i_out \* hypot e2 e3/let bending_error := (0 : ℝ)/'
  'range-error-ope-only|s/\(d\.b_sus\.add d\.b_ope\)/d.b_ope/'
  'sa-ignores-floor|s/\(max d\.slUB d\.floor_ub\) \* \(1 - d\.ρ\)/d.slUB * (1 - d.ρ)/'
  'sl-ub-drops-axial-bound|s/\(\|x\.n\| \+ b\.n\)/(|x.n|)/'
  'sa-lb-rounds-up|s/\(max d\.slUB d\.floor_ub\) \* \(1 - d\.ρ\)/(max d.slUB d.floor_ub) * (1 + d.ρ)/'
  'gate-planted-sorry|s/\z/\ntheorem planted : (1 : ℝ) = 2 := by sorry\n/'
  'sl-ub-held-only|s/\(sustainedUB d\.a_corr d\.z_corr d\.thrust d\.i_sus d\.i_t_sus d\.sus d\.b_sus\)\n      \(sustainedUB [^)]*\)/(sustainedUB d.a_corr d.z_corr d.thrust d.i_sus d.i_t_sus d.sus d.b_sus) (0)/'
)
fail=0
for m in "${mutants[@]}"; do
  name="${m%%|*}"; expr="${m#*|}"
  f="$tmp/PipingCert.lean"
  perl -0pe "$expr" "$here/PipingCert.lean" > "$f"
  if cmp -s "$f" "$here/PipingCert.lean"; then
    echo "MUTANT NOT APPLIED: $name" >&2; fail=1; continue
  fi
  if "$here/check.sh" "$f" > "$tmp/$name.log" 2>&1; then
    echo "SURVIVED (bad): $name" >&2; fail=1
  else
    echo "killed: $name ($(grep -m1 -oE "'PipingCert[^']*' depends on axioms: \[[^]]*sorryAx" "$tmp/$name.log" | cut -d"'" -f2 || echo 'error'))"
  fi
done
exit $fail
