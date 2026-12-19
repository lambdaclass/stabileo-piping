#!/usr/bin/env bash
# Check PipingCert.lean (or the .lean files given) against an already-built Mathlib, without a
# lake project and without writing into the Mathlib checkout. Usage:
#   MATHLIB_PROJECT=/path/to/lake/project/with/built/mathlib ./check.sh [FILE.lean ...]
# The project's lean-toolchain selects the Lean version (through elan).
# Fails on: sorry/admit/native_decide/axiom/implemented_by/extern in the source, any Lean
# error, any axiom beyond propext/Classical.choice/Quot.sound behind a `#print axioms`
# theorem, or a `#print axioms` line that produced no report.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
proj="${MATHLIB_PROJECT:?set MATHLIB_PROJECT to a lake project with a built Mathlib}"
toolchain="$(tr -d '[:space:]' < "$proj/lean-toolchain")"
paths=()
for p in "$proj"/.lake/packages/*/.lake/build/lib/lean; do paths+=("$p"); done
LEAN_PATH="$(IFS=:; echo "${paths[*]}")"
export LEAN_PATH
files=("$@")
[ ${#files[@]} -eq 0 ] && files=("$here/PipingCert.lean")
echo "toolchain: $toolchain"
for f in "${files[@]}"; do
  echo "== $f"
  if grep -nE '\b(sorry|admit|native_decide)\b|^[[:space:]]*axiom[[:space:]]|implemented_by|@\[extern' "$f"; then
    echo "error: forbidden token in $f" >&2; exit 1
  fi
  out="$(elan run "$toolchain" lean "$f" 2>&1)" || { echo "$out"; echo "error: lean failed" >&2; exit 1; }
  echo "$out"
  if echo "$out" | grep -qE 'sorryAx|error'; then echo "error: sorry or error" >&2; exit 1; fi
  if echo "$out" | grep -oE '\[[^]]*\]' | tr -d '[]' | tr ',' '\n' | sed 's/^ *//' |
     grep -vxE 'propext|Classical\.choice|Quot\.sound' | grep -q .; then
    echo "error: unexpected axiom" >&2; exit 1
  fi
  want=$(grep -c '^#print axioms' "$f")
  got=$(echo "$out" | grep -cE 'depends on axioms|does not depend on any axioms' || true)
  if [ "$want" != "$got" ]; then echo "error: $want #print axioms, $got reports" >&2; exit 1; fi
  echo "ok: $got theorems, standard axioms only"
done
