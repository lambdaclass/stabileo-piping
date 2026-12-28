# Signed anchor reactions during a spatial pulse

This diagnostic compares the action of each support on the pipe, in plant
axes. On the public DN 100 frame, the 64-mode run with the smaller time step
differs from CalculiX by **0.012 N between the two N8 peak magnitudes**.
The largest simultaneous force difference is **2.072 N**, at 1.569375 s.
The two numbers answer different questions. The second needs all three signed
components on the same clock.

## Reproduce the comparison

Run the following from the repository root. The regular test checks sample
coverage, times, finite data and the sign of each channel by its dot product
with the entire reference trace and with the first 400 ms. It exercises 32
modes at 1.25 ms. A positive dot product rules out a whole-channel reversal
but does not establish pointwise accuracy. There is no numerical pass band.
The second command runs the full sweep and includes the engine samples.

```sh
cargo test -p piping-stress --test calculix_references spatial_pulse
PIPING_PULSE_TRACE=1 cargo test -p piping-stress --release --test calculix_references spatial_pulse -- --nocapture > pulse.log
grep '^{"' pulse.log > pulse.jsonl
```

Each JSON line includes the requested and retained modes, first frequency,
subdivision, warnings, internal support and stress checks and four series.
Match by node and quantity. Each sample is an XYZ triple in kN or kN·m.
The sample clock is in [supports.json](../crates/piping-stress/tests/data/calculix/pulse/supports.json).
The output keeps the 0.4 s window separately as `first400ms` and leaves
`verdict` null. The first 320 samples on both supports reproduced the
shorter reference run exactly.

## Model and clock

Both analyses use the 26 m spatial line of the [static tests](../crates/piping-stress/tests/calculix_references.rs)
with fixed ends N1 and N8, no intermediate supports and sharp corners. N5 at
(8, 6, 0) m receives a positive global Z load of 100 N times a piecewise linear
amplitude. The 41 knots at 5 ms intervals are sin²(πi/40) rounded to 12 decimal
places, then zero from 0.2 to 1.6 s. Both start at rest. No pressure, gravity,
heating, imposed movement or damping acts in this test. The first Piping
frequency is about 0.858 Hz. A 0.4 s window misses much of the free vibration.

CalculiX 2.24 integrates directly at 0.625 ms. Odd output steps coincide
with the 1,280 Piping interval midpoints from 0.625 to 1,599.375 ms. With
nine substeps, use the central subinterval of each original interval.
Piping recovers reactions from interval averages. CalculiX samples at the
midpoint itself. No interpolation of output or peak alignment is used.

## Measured differences

For each series take the maximum norm of the simultaneous signed difference
and divide by the largest reference vector norm in that window. The X column
uses the maximum absolute component difference and the reference peak of
that component alone. The table uses the finer Piping step (1.25 ms / 9).
All percentages except the last column cover 1.6 s.

| Modes | N1 force | N1 moment | N8 force | N8 moment | N8 force X | N8 force, first 0.4 s |
|---:|---:|---:|---:|---:|---:|---:|
| 12 | 2.470% | 1.629% | 10.679% | 1.979% | 18.993% | 12.352% |
| 18 | 2.421% | 1.614% | 6.330% | 2.016% | 13.162% | 7.322% |
| 32 | 2.196% | 1.614% | 3.381% | 2.021% | 4.813% | 2.129% |
| 40 | 2.194% | 1.614% | 5.482% | 2.021% | 12.059% | 6.341% |
| 64 | 2.207% | 1.614% | 3.386% | 2.025% | 4.844% | 2.453% |

The larger Piping step raised a coarse-step stress warning from 32 modes
onward. The smaller step cleared that warning. At 64 modes the internal
support comparison was within its threshold on both clocks, yet cumulative
mass in X was 88.8% against a 90% target. Changing mode count also changes
the structural discretization. The differences are nonmonotonic and the
reference itself changes with mesh density. These runs do not establish
convergence or validate loads for transfer.

## Regenerate the independent histories

The stored results need no external executable to read. For regeneration,
use an absolute path to CalculiX CrunchiX 2.24, Python 3 with assertions
enabled and an empty directory. The [generator](../crates/piping-stress/tests/data/calculix/pulse/frame_dynamic.py)
uses the standard library. Keep the six decks, logs, DAT and FRD files there
for inspection. Re-reading compares the decks to the current generator.

```sh
src="$PWD/crates/piping-stress/tests/data/calculix/pulse"
work=$(mktemp -d)
(cd "$work" && python3 "$src/frame_dynamic.py" /absolute/path/to/ccx)
(cd "$work" && python3 "$src/frame_dynamic.py" --read-existing)
diff "$src/checks.json" "$work/checks.json"
cmp "$src/supports.json" "$work/supports.json"
```

- A unit cube exercises the support inertia term. At 5 ms, the printed
  axial RF is −0.0000936 N, while including the consistent mass term gives
  +0.02486 N. For the line, the two end elements have zero density so that
  there is no such term at the restraints. Each removes 31.25 mm of mass
  on the fine mesh, or 0.2404% of the nominal 631.12 kg for both together.
- The support forces use the DAT node totals. Moments sum the eight FRD
  forces on each expanded end face times their signed lever arms (r × F)
  about the pipe axis at that end. A separate 100 N static run closed to
  0.000261 N·m. The fine mesh work versus kinetic plus internal energy
  residual reached 1.33 × 10⁻⁶ relative to maximum absolute work.
- From two to four elements per metre, changing the massless ends along
  with the mesh, the N1 and N8 force histories differed by 2.05% and 3.16%
  of the fine peaks. For moments the changes were 1.37% and 1.74%.
  Halving the reference step changed all four histories at common endpoints
  by at most 0.34%. Replacing explicit fine midpoints with the average
  of adjacent endpoints on the same fine solve changed all four series
  by at most 0.071%. The energy range after unloading was 1.49 × 10⁻⁶
  of the final work (0.19505 J). See [checks.json](../crates/piping-stress/tests/data/calculix/pulse/checks.json).
  The uniform-density control compares raw RF only.
- The expanded B32R pipe carries fluid mass in the wall, raising the
  distributed polar mass moment from 0.04727 for steel alone to 0.07137
  kg·m²/m. Its shear and rotary inertia differ from the Piping beam model.
  The engine also flags possible modal non-orthogonality, omitted bending
  rotary inertia and modal truncation. These effects remain unresolved.

This is a prescribed mechanical pulse on one linear geometry. Hydraulic
feedback, real restraint motion, measured loads and a complete dynamic
network remain separate checks.
