# Dynamics 11 · Finding local reaction errors by refining the Ritz basis

The default `diagnose` command flags a support if **any** of three checks fires for
its force or moment. These checks combine the Core 10.1 estimate, a comparison with
half the blocks and a forward comparison with a quarter more Krylov blocks. The
forward check asks whether the signed reaction **at a particular support** changes
with further enrichment. On the 40-mode loop it
found two moment errors at N10 missed by both guards in
[Core 10.1](CORE_10_DYNAMICS.md). Other supports already triggered review of those
histories. The gain here is locating *which* support needs attention.

This is a research diagnostic. It leaves production integration, defaults, acceptance,
verification and transfer of dynamic support loads unchanged. A quiet result gives no
bound on either reaction.

## Method

Call `RitzModel::reaction_review_basis(b)` once per block count. This prepares
the candidate, half, next and forward bases on the same model. Call
`ReactionReviewBasis::review` for each load history. It returns the actual
candidate trace and a decision per support and vector, including which signals
triggered it. A single flagged vector sets the history's `check` to `review`.
A required enrichment failure propagates as an error. The API accepts no complete
reference. The benchmark compares the returned candidate against that reference
only for scoring. The standalone `error_estimate` retains the Core 10.1 rule.

The nested test compares analytical responses on the half and candidate bases.
For Newmark it also checks the candidate against a run with twice the substeps.
Either difference beyond 5% of the corresponding finer peak (absolute floor
1e−6) raises the nested flag. The older coarse-step warning remains visible
in `oldGuard`. It is excluded from this per-support test.

For a candidate with `b` blocks, build a second basis with `b + ceil(b/4)` blocks from
the same Ritz model. Use the same retained modes, force channels, reaction rows, mesh,
damping (3.5%) and load history. The implementation rejects a different model, block
count or truncated basis. A dependent direction causes the
benchmark to reject the requested enrichment.

Run the candidate with its own integration method (analytical or Newmark). Integrate the
larger basis analytically for the piecewise linear loads. Each history starts from rest
and samples 2,400 matching interval midpoints over 1.2 s. For each support, separately
for the signed XYZ force and moment vectors, compute

```text
D = max_t ||candidate(t) − refined(t)||
P = max_t ||refined(t)||
forwardOnly = 1.5 D > max(0.05 P, 1e−6)
```

The absolute floor uses kN or kN·m. The factor 1.5 comes from Core 10.1. The larger
basis can reveal drift over several blocks where the adjacent block changes little.
The Newmark comparison also includes integration error. Common errors may cancel.
The complete basis plays no role in these flags.

| Score name | Rule for requesting review |
| --- | --- |
| `estimate` | Core 10.1 residual, adjacent block and integration checks |
| `either` | `estimate` or the nested check (half the blocks and, for Newmark, time refinement) |
| `forwardOnly` | The test on D and P above |
| `forward` | `estimate` or `forwardOnly` |
| `threeWay` | `either` or `forwardOnly` |
| `review` | Decision emitted by the library, checked against `threeWay` |

For scoring, repeat the comparison with the complete analytical modal solution on
the same mesh replacing the refined history. An actual exceedance is
`D > max(0.05 P, 1e−6)` using that solution's peak, without the factor 1.5.
This tests model reduction and integration on a shared beam model. Mesh error,
physical validation and peaks between samples remain outside its scope.

The JSON retains solver warnings about bending rotary inertia and modal
orthogonality. Several models also have low cumulative modal participation in the
retained modes. For example, the header reaches 83.8% along X and 81.4% along Z.
These experiments do not remove those limitations.

## Results

Entries are **detected / missed / false alarms**. Each support contributes one check
for force and one for moment per history. One history is one combination of model,
basis size, excitation and integration method. At history level, any flagged support
triggers review and any actual exceedance makes the history positive.

### Individual support checks

| Set | Count | estimate | either | forwardOnly | forward | threeWay |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Header 128 | 1008 | 339/4/74 | 343/0/207 | 343/0/54 | 343/0/87 | 343/0/207 |
| Loop 32 | 300 | 148/4/7 | 152/0/42 | 146/6/6 | 150/2/10 | 152/0/42 |
| Core 10.1 series | 1664 | 575/4/116 | 579/0/320 | 579/0/86 | 579/0/136 | 579/0/322 |
| Loop 40, s=16 | 300 | 138/8/10 | 144/2/40 | 144/2/8 | 144/2/12 | 146/0/40 |
| Loop 40, s=4 | 300 | 141/6/18 | 145/2/39 | 145/2/13 | 145/2/19 | 147/0/39 |
| Riser 32 | 192 | 88/0/11 | 88/0/46 | 88/0/8 | 88/0/13 | 88/0/46 |
| Riser 36, reserved | 192 | 94/4/17 | 98/0/36 | 94/4/7 | 96/2/17 | 98/0/36 |

### Whole histories

| Set | Count | estimate | either | forwardOnly | forward | threeWay |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Header 128 | 36 | 18/0/5 | 18/0/6 | 18/0/2 | 18/0/5 | 18/0/6 |
| Loop 32 | 30 | 22/0/0 | 22/0/2 | 22/0/0 | 22/0/0 | 22/0/2 |
| Core 10.1 series | 108 | 56/0/11 | 56/0/20 | 56/0/9 | 56/0/13 | 56/0/20 |
| Loop 40, s=16 | 30 | 22/0/0 | 22/0/2 | 22/0/0 | 22/0/0 | 22/0/2 |
| Loop 40, s=4 | 30 | 22/0/0 | 22/0/2 | 22/0/0 | 22/0/0 | 22/0/2 |
| Riser 32 | 24 | 14/0/4 | 14/0/6 | 14/0/2 | 14/0/4 | 14/0/6 |
| Riser 36, reserved | 24 | 16/0/2 | 16/0/4 | 16/0/0 | 16/0/2 | 16/0/4 |

The Core 10.1 series includes Header 128, Loop 48, Loop 96 and Riser 24. It excludes the
24-mode calibration loop. The two Loop 40 rows share analytical histories and vary the
Newmark substeps `s`. Do not pool overlapping rows. The inherited `heldOut` field refers
to the original Core 10.1 calibration split.

- **Known misses.** On Header 128 with 64 blocks, the forward check picked up N14
  force under `burst` and N1 force under `sweep` for both integrations. On Loop 32 it
  caught the N10 moment for `burst` at 48 blocks. For `fast` at 24 blocks the forward
  differences were only 3.27% and 3.24%, while actual errors exceeded 5%. The nested
  check caught both. Combining all three flags covered these eight known misses.
- **Exploratory configurations.** On Loop 40 with analytical integration the N10
  `fast` moment error was 5.70% at 24 blocks. The estimate was 2.48%, the nested
  difference 3.58% and the forward difference 4.76%. Only the forward test fired.
  At 12 blocks the error was 6.14% and only the nested test fired. Both effects
  persisted under Newmark. This motivated retaining both directions of refinement.
- **Reserved configuration.** After fixing the three-way rule we ran Riser 36 with
  8 substeps. It matched `either` with 98 detections and 36 false alarms. The forward
  and estimate combination still missed both N6 `burst` moments at 10 blocks.
  This is a new discretization of a familiar topology with familiar excitations.
  Zero observed misses of `threeWay` in this small set gives no guarantee on new loads.

For review prioritization, `forward` reduced false alarms relative to `either` on the
original series, but it missed local errors elsewhere. The conservative union can
only add flags to `either`. It added two false alarms on that series. All rules that
include `estimate` already caught every affected whole history in these runs.

## Reproduction

Run from the repository root in Bash or zsh. The forward check adds one larger
basis per block count and an analytical history per candidate. Building the bases
once and reusing candidate traces saves repeated solves. The benchmark also
builds the full reference for scoring and inherits the Core 10 dense reference limit.

```sh
cargo test --release --offline --locked -j 2 -p piping-stress --lib dynamics::ritz
cargo test --release --offline --locked -j 2 -p piping-stress --example core10_dynamics
cargo build --release --offline --locked -j 2 -p piping-stress --example core10_dynamics
B="${CARGO_TARGET_DIR:-target}/release/examples/core10_dynamics"
mkdir -p /tmp/core11-dyn
diagnose_forward() {
  "$B" diagnose "$2" "$3" "$4" 2400 --blocks "$5" --substeps "$6" \
    --json "/tmp/core11-dyn/$1.json"
}
# File stem, topology, subdivisions, retained modes, block counts, Newmark substeps
diagnose_forward header header 8 128 32,64,128 16
diagnose_forward loop48 loop 8 48 16,32 16
diagnose_forward loop96 loop 8 96 32,64 16
diagnose_forward riser24 riser 8 24 8,16,32,64 16
diagnose_forward extra-loop loop 6 32 16,24,48 16
diagnose_forward new-loop loop 10 40 12,24,48 16
diagnose_forward coarse-loop loop 10 40 12,24,48 4
diagnose_forward new-riser riser 10 32 12,24,48 16
diagnose_forward held-riser riser 12 36 10,20,40 8
"$B" summarize /tmp/core11-dyn/{header,loop48,loop96,riser24}.json \
  --json /tmp/core11-dyn/original-scores.json
```

Use the `all` subset of each report. The older `--forward` switch remains accepted
for compatibility. All new reports contain the three signals and their union in
`configs[].histories[].anchors[].force` and `.moment`. The history's `check`
combines these decisions. The flat `records[].reviewFlag` is the library decision.
If a legacy file omits this field, `summarize` omits the `review` score.
In the JSON, `records[].forward` gives the
refined block count, raw percent and factored flag. The complete comparison in
`configs[].histories[].forward` retains the raw 5% sensitivity test and the peak
difference details. If any input lacks the optional field, `summarize` omits
all three forward scores to avoid treating missing data as agreement.

## Locked validation plan · skew ring

Test a closed skew ring with three anchor legs, a topology absent from the design
runs. Use six subdivisions per run, 24 retained modes, 8, 16 and 32 Ritz blocks,
2,400 midpoints and 8 Newmark substeps. Run both analytical and Newmark candidates
for twelve simultaneous three-channel histories from seed 11235813. Use the fixed
rules above without retuning. Score the 432 individual support checks and 72 whole
histories, including all false alarms. A single missed exceedance on either level
disqualifies a detector from promotion. Even a clean run is only evidence on this
sample. Any failed run must be reported.

Independently recompute the complete modal frequencies and integrate the
piecewise linear inputs with SciPy matrix exponentials using the same physical
operators. Require relative frequency agreement within 1e−6 and every signed
support reaction sample within 1e−6 kN or kN·m plus 1e−6 relative to its absolute
value. Retain these checks independently of the detector outcome.

### Independent integration

The example exports static responses to unit loads on every free DOF, mass action
on each unit vector, channel directions, force knots and support row IDs. The
SciPy script reconstructs free stiffness by solving against the unsymmetrized
flexibility matrix. It multiplies the static reaction columns by this stiffness
to recover the coupling to the anchors. It obtains its own modes with the
generalized symmetric eigensolver `eigh(K, M)`, using kN, m and tonnes.

On each load interval, a matrix exponential advances the augmented state
`[ω² q, ω q̇, p, Δp]` by half an interval twice. This samples the midpoint and
then updates the state for the next ramp. The script recovers every signed
reaction vector from these displacements and modal accelerations including
damping. It requires neither Rust modal coefficients nor a Rust time stepper.

The two paths share the beam mesh, static solves, physical mass, loads and
damping model. This tests the complete reference's numerical implementation.
It leaves model adequacy unresolved. In particular, the ring carries warnings
about omitted rotary inertia, possible modal nonorthogonality and retained
mass participation of 87.4%, 86.8% and 76.6% along X, Y and Z respectively.

### Locked results

All 306 frequencies agreed within 1.67e−10 relative. Across 518,400 scalar
reactions (12 loads × 2,400 times × 3 supports × 6 components), maximum absolute
differences were 7.51e−10 kN and 1.96e−9 kN·m. The worst sample used 0.153% of its
tolerance. The independent history also reproduced all 432 classifications using
the support peaks and the signed vectors at the worst times selected by Rust.
The search over candidate times still runs in Rust.

| Detector | Support checks, detected / missed / false alarms | Histories, detected / missed / false alarms |
| --- | ---: | ---: |
| estimate | 272/2/36 | 54/2/6 |
| either | 274/0/66 | 56/0/10 |
| forwardOnly | 274/0/26 | 56/0/4 |
| forward | 274/0/38 | 56/0/6 |
| threeWay | 274/0/66 | 56/0/10 |
| review (default) | 274/0/66 | 56/0/10 |

The estimate failed the zero-miss criterion for two **whole histories**. Both
are the N7 force for excitation r07 at 32 blocks. The actual analytical error
was 5.106%, against an estimate of 2.628%. Newmark returned 5.084% against
2.882%. The forward changes were 3.857% and 3.838%, triggering the fixed 1.5
factor in both cases. The nested changes were 20.463% and 20.653%. Both
signals independently requested review. The original estimate still misses
these two cases. The combined rule uses the same thresholds fixed above.

The trade-off on this ring is **30 additional false alarms** among the 432
support checks and **4 additional false alarms** among the 72 histories.
Of the 16 histories within the reference threshold, 10 now request review.
Repeating the same loads with seven subdivisions and 28 retained modes gave
278/0/28 and 56/0/4 for the original estimate, versus 278/0/64 and 56/0/14
for `review`. Only two histories stayed quiet. This additional discretization
measures sensitivity to the mesh and retained modes on the same loads.
On the nine earlier configurations above, the new decision reproduces the
`threeWay` counts, including 322 false alarms on the Core 10.1 series.

Three local release runs of the locked ring (including complete reference,
both integrations and JSON output) took a median 4.76 s with shared bases and
traces, versus 11.19 s for the previous default command without forward
refinement. Peak resident memory stayed below 23 MiB in all six runs. These
wall times include concurrent machine load and do not isolate the incremental
cost of a single comparison.

The twelve random excitations have correlated variants across basis sizes
and integration methods. A zero count cannot establish an error bound.
The earlier loop and riser misses remain evidence against using the forward
test alone. All guards remain experimental.

### Reproduce the locked test

The example uses the high 32 bits of a fixed 64-bit linear congruential generator.
Each channel has an independent sequence of twelve signed integer amplitudes
between −3,000 and +3,000 N. Knot spacings use 1–4 ticks scaled by 1, 2, 6 or 24,
with a tick of 0.5 ms. The three oblique channels act at N2, N4 and N6.
The Rust test pins the seed output and checks the grid. Python requires NumPy and
SciPy. The independent run below uses direct array contractions for products to
avoid spurious floating point warnings seen with NumPy's BLAS matrix multiply.

```sh
cargo build --release --offline --locked -j 2 -p piping-stress --example core10_dynamics
B="${CARGO_TARGET_DIR:-target}/release/examples/core10_dynamics"
mkdir -p /tmp/core11-dyn
"$B" ring-validation /tmp/core11-dyn/operators.json
"$B" diagnose ring 6 24 2400 --blocks 8,16,32 --substeps 8 \
  --json /tmp/core11-dyn/ring.json
OPENBLAS_NUM_THREADS=1 python3 -W error crates/piping-stress/tests/data/validate_ring_dynamics.py \
  /tmp/core11-dyn/operators.json /tmp/core11-dyn/ring.json /tmp/core11-dynamic-validation.json
```

To repeat the additional discretization, run the following after the locked test.

```sh
"$B" diagnose ring 7 28 2400 --blocks 8,16,32 --substeps 8 \
  --json /tmp/core11-dyn/ring7.json
```

The Python validator applies to the locked 6/24 run. It reconstructs all three
signals from the exported estimates and signed differences, checks each support
and history decision and verifies the counts against the flat records. It fails
on a reference discrepancy, missing records, inconsistent scoring or a missed
exceedance in the default decision. Baseline misses remain in `estimateMisses`.
Manual negative controls rejected a 1% frequency change and a 0.001 kN
perturbation, a removed record, a flipped truth flag and a 0.01 kN change to
a reference vector in the diagnostic export.

## Additional locked test · ladder and fork

This protocol was set before solving either topology. Use six subdivisions per
run, 24 retained modes, 8, 16 and 32 Ritz blocks, 2,400 midpoints in 1.2 s,
3.5% damping and both analytical and 8-substep Newmark candidates. The
geometries are a spatial ladder with two adjacent circuits and an asymmetric
two-fork tree with one unsupported end. Each has three anchors, N7–N9.
Disable fitting flexibility as in the other dynamics benchmarks.

Use twelve new synthetic excitations per geometry. The first two channels
apply forces along the same oblique axis at N1 and N4. The third acts along
global Z at N6. Run three signed travelling pulse and echo patterns, three
balanced force couples with distinct rise times, three staggered triangular
trains and three asymmetric reversals. Preserve the force knots and the
geometry in the physical export. Count every prescribed run, including any
solver or enrichment failure. Do not choose frequencies from the computed
modes or adjust the thresholds, block counts or histories after the run.

Per geometry, score 72 histories and 432 support/vector checks against the
complete modal response. Apply the same 5% relative rule and 1e−6 absolute
floor. Require zero misses at both levels and report false alarms separately.
Repeat the SciPy integration and signal checks with the same tolerances as
the skew ring. Count the two datasets separately since they share load
patterns. Passing these checks gives no guarantee on another network.

### Results on the two new topologies

The [geometry and force definitions](../crates/piping-stress/examples/core10_dynamics/holdout.rs)
use DN 80 to DN 200 steel pipe. Forces at N1 and N4 are parallel to (1, 2, −1).
The third channel at N6 lies along +Z. The twelve patterns are h01–h03 with
an echo of opposite sign, h04–h06 with exactly opposing 2.1 kN forces,
h07–h09 with twelve triangular cycles at 12.5, 100 and 250 Hz and h10–h12
with a 150% reversal. The two geometries share these patterns.

All 144 histories completed. Counts below are detected / missed / false alarms.
The combined rule located every sampled exceedance. It also flagged 10 of the
30 histories within tolerance on the ladder and 12 of 32 on the fork.

| Geometry and diagnostic | Support checks (432 per row) | Histories (72 per row) |
|---|---:|---:|
| Ladder, estimate | 190/2/22 | 42/0/4 |
| Ladder, forwardOnly | 192/0/15 | 42/0/2 |
| Ladder, review | 192/0/60 | 42/0/10 |
| Fork, estimate | 156/0/31 | 40/0/6 |
| Fork, forwardOnly | 154/2/22 | 40/0/4 |
| Fork, review | 156/0/68 | 40/0/12 |

Two opposing force pairs illustrate why whole-history counts can hide local misses.
The following ranges span analytical integration and Newmark.

* Ladder h05 with 8 blocks and a 10 ms rise produced a 5.239–5.242% force
  error at N9. The estimate was 3.112–3.127%. Both refinement checks flagged
  the force.
* Fork h04 with 16 blocks and a 1 ms rise produced a 13.267–13.295% moment
  error at N8. The forward difference was just 2.248–2.264% before multiplication
  by 1.5. The estimate and nested comparison both flagged the moment.

The nested signal alone accounted for 34 of the 60 ladder false alarms and 35
of 68 on the fork at support level. The largest actual error on an unflagged
support vector was 2.660% on the ladder and 2.625% on the fork, rounded up.
These are sample maxima. The classifiers share the same model and related grids.

SciPy reproduced all 336 ladder and 276 fork frequencies with maximum relative
differences of 5.80e−11 and 7.64e−10, respectively. For 518,400 signed scalar
reactions per topology, the two worst samples used 0.508% and 1.059% of the
allowed tolerance. The independent reference preserved all 864 classifications.
The underlying mesh and mass assumptions remain shared. Cumulative participation
of the retained modes falls to 68.0% along Z on the ladder and 32.7% along X
on the fork. The solver warnings about rotary inertia and modal orthogonality
still apply. None of this authorizes transfer of support loads.

### Repeat the ladder and fork checks

Run in Bash or zsh from the repository root. Each validator invocation checks
the geometry tag, all twelve history IDs, sample comparisons, flags and counts.
The default invocation without the case option still checks the skew ring.
The physical export includes the network, the complete operators and the loads.

```sh
cargo test --release --offline --locked -j 2 -p piping-stress --example core10_dynamics
cargo build --release --offline --locked -j 2 -p piping-stress --example core10_dynamics
B="${CARGO_TARGET_DIR:-target}/release/examples/core10_dynamics"
O=$(mktemp -d)
for c in ladder fork; do
  "$B" diagnose "$c" 6 24 2400 --blocks 8,16,32 --substeps 8 \
    --json "$O/$c.json" || exit 1
  "$B" "$c-validation" "$O/$c-operators.json" || exit 1
  OPENBLAS_NUM_THREADS=1 VECLIB_MAXIMUM_THREADS=1 python3 -B -W error \
    crates/piping-stress/tests/data/validate_ring_dynamics.py --case "$c" \
    "$O/$c-operators.json" "$O/$c.json" "$O/$c-validation.json" || exit 1
done
```
