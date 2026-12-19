#!/usr/bin/env bash
# Formal 2.3 end to end. Cargo runs with at most 2 jobs (CARGO_BUILD_JOBS, default 2); Lean
# files are checked one at a time (the largest model peaks at about 12 GB resident, most of
# it Mathlib's mapped .olean files).
#   MATHLIB_PROJECT=/path/to/lake/project/with/built/mathlib ./run-formal23.sh
# Steps:
#   1. drift-check.py: the f64 copies in f64-bridge/src/production.rs match Piping.
#   2. Compile PipingCert, PipingCertBundle, PipingCertModel, PipingCertRecovery,
#      PipingCertRange into build/ (gated).
#   3. Piping's own tests with feature `formal-bundle`: the rounding regressions in check.rs
#      and tests/formal_bundles.rs, which solves real models (five: a skewed line with one and
#      two conditions, an expansion loop with a spring, a B31J welding tee with a rigid length,
#      a riser line on rests with nonlinear contact that lift off) and writes their end,
#      force-recovery, range and eq. (1d) records to models-json/.
#   4. Build f64-bridge; write bundles/ (hand-made ends and the recovery cancellation cases)
#      and models/ (from the records; the bridge first checks that its copy reproduces every
#      recorded value bit for bit, and that the engine's recovery, rerun on the recorded
#      displacements, and a replay with the rebuilt K, T, fef reproduce every recorded force;
#      a JSON with range records gives FullModels, PipingCertRange.lean).
#   5. Check every bundle and model with Lean; each verdict must match its MANIFEST.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
proj="${MATHLIB_PROJECT:?set MATHLIB_PROJECT to a lake project with a built Mathlib}"
toolchain="$(tr -d '[:space:]' < "$proj/lean-toolchain")"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}"
paths=()
for p in "$proj"/.lake/packages/*/.lake/build/lib/lean; do paths+=("$p"); done
mkdir -p "$here/build"
LEAN_PATH="$(IFS=:; echo "${paths[*]}"):$here/build"
export LEAN_PATH

gate() { # file, lean output
  local f="$1" out="$2"
  if grep -nE '(^|[^[:alnum:]_])(sorry|admit|native_decide)([^[:alnum:]_]|$)|^[[:space:]]*axiom[[:space:]]|implemented_by|@\[extern' "$f"; then
    echo "error: forbidden token in $f" >&2; exit 1
  fi
  if echo "$out" | grep -qE 'sorryAx|error'; then echo "$out"; echo "error: sorry or error in $f" >&2; exit 1; fi
  if echo "$out" | grep -oE '\[[^]]*\]' | tr -d '[]' | tr ',' '\n' | sed 's/^ *//' |
     grep -vxE 'propext|Classical\.choice|Quot\.sound' | grep -q .; then
    echo "$out"; echo "error: unexpected axiom in $f" >&2; exit 1
  fi
  local want got
  want=$(grep -c '^#print axioms' "$f" || true)
  got=$(echo "$out" | grep -cE 'depends on axioms|does not depend on any axioms' || true)
  if [ "$want" != "$got" ]; then echo "error: $f: $want #print axioms, $got reports" >&2; exit 1; fi
  echo "ok: $(basename "$f"): $got axiom reports, standard axioms only"
}

verdicts() { # dir: check every file of dir/MANIFEST
  local dir="$1" fail=0 name expect f out
  while read -r name expect; do
    f="$dir/$name.lean"
    out="$(elan run "$toolchain" lean "$f" 2>&1)" || { echo "$out"; echo "error: lean failed on $name" >&2; exit 1; }
    gate "$f" "$out"
    case "$expect" in
      accept) grep -q "^theorem ${name}_accepted : ${name}.check = true" "$f" || fail=1 ;;
      reject) grep -q "^theorem ${name}_rejected : ${name}.check = false" "$f" || fail=1 ;;
      refute) grep -q "^theorem ${name}_refuted : ${name}.Refuted" "$f" || fail=1 ;;
      *) fail=1 ;;
    esac
    echo "   $name: $expect (proved by decide +kernel)"
  done < "$dir/MANIFEST"
  [ "$fail" = 0 ] || { echo "error: a file in $dir does not state its expected verdict" >&2; exit 1; }
}

echo "== 1. drift check"
"$here/drift-check.py"

echo "== 2. Lean libraries ($toolchain)"
for m in PipingCert PipingCertBundle PipingCertModel PipingCertRecovery PipingCertRange; do
  out="$(cd "$here" && elan run "$toolchain" lean -o "build/$m.olean" -i "build/$m.ilean" "$m.lean" 2>&1)" ||
    { echo "$out"; echo "error: lean failed on $m" >&2; exit 1; }
  gate "$here/$m.lean" "$out"
done

echo "== 3. Piping tests with feature formal-bundle (records to models-json/)"
rm -rf "$here/models-json"
(cd "$root" && FORMAL_BUNDLE_OUT="$here/models-json" cargo test -p piping-stress --release --offline \
  --locked --features formal-bundle --lib --test formal_bundles -- --test-threads=2 \
  formula_bound ratio_up nan_reaches degenerate_in_plane rigid_moment_bound records_ recording_)

echo "== 4. f64 bridge"
(cd "$here/f64-bridge" && cargo build --locked --release --offline --quiet)
bridge="${CARGO_TARGET_DIR:-$here/f64-bridge/target}/release/f64-bridge"
rm -rf "$here/bundles" "$here/models"
"$bridge" cases "$here/bundles"
for j in "$here"/models-json/*.json; do "$bridge" model "$j" "$here/models"; done

python3 "$here/check-records.py" "$bridge"

echo "== 5. Lean verdicts"
# Missing models or a changed expected verdict must fail even if every
# remaining generated theorem compiles.
diff -u "$here/expected-bundles.txt" "$here/bundles/MANIFEST"
diff -u "$here/expected-models.txt" "$here/models/MANIFEST"
verdicts "$here/bundles"
verdicts "$here/models"
echo "all bundles and models checked"
