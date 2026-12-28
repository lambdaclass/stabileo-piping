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

## Three overlapping pulses and a flexible support

The second synthetic exercise adds a compliant node at N4. The largest
discrepancy occurs at **N8 in the axial direction**. At 76.875 ms the
direct model gives −84.187 N in X and the 32-mode beam at 1.25 ms gives
−11.685 N. Both have the same sign. The largest vector discrepancy at
that anchor reaches 86.06% of its reference peak. Selecting only the
flexible seat would hide the discrepancy.

### Reproduce the traces and open the comparison

Run from the repository root. The regular test exercises 32 modes and the
original time grid. The release command writes all 12 runs. Use a fresh
HTML filename. The optional Chromium check uses the web test dependencies.

```sh
cargo test --offline -p piping-stress --test calculix_references three_axis_pulse
PIPING_PULSE_TRACE=1 cargo test --offline -p piping-stress --release --test calculix_references three_axis_pulse -- --nocapture > three-axis.log
node experimental/transient-review/three-axis-report.mjs three-axis.log three-axis.html
node web/tests/three-axis-report.mjs three-axis.log
```

The local HTML file works offline. Select a support or motion probe,
plant axis, mode count and integration step. Each table entry opens one
run at its largest **vector** discrepancy. Click the plot or use the
slider and arrow keys to read a signed component at another instant.
Open the warning list to review the selected run. The trace contains kN,
kN·m and m. The plot uses N, N·m and µm. The reader recomputes the largest
simultaneous difference over XYZ divided by the peak reference norm. It
checks sample counts, clocks, signed channel products, vectors at the
critical time and coverage of the 12 combinations. These consistency checks
cannot authenticate a log. Generate it from the indicated source.

### Inputs and interpretation

The same public DN 100 frame has anchors at N1 and N8. N4 has translational
springs of 30, 40 and 50 kN/m along X, Y and Z, without rotational restraint.
The three sin² pulses have 5 ms knots and linear interpolation between
knots. N6 receives +80 N in X over 0–150 ms, N3 receives −125 N in Y over
40–140 ms and N5 receives +100 N in Z over 20–220 ms. The impulses overlap,
so these runs cannot separate individual load contributions. There is no
damping, gravity or thermal loading. The 320 ms window includes just 100 ms
of free response. The first beam frequency was about 1.35 Hz.

For each of 256 intervals of 1.25 ms, compare the forces at N1, N4 and N8
and moments at N1 and N8 at midpoints. Compare translations at N3–N6 at
step ends. For a finer beam integration use the central subinterval for
loads and the final endpoint for translations. The central interval average
and instantaneous solid result still differ in their time convention.
The diagnostic asserts coverage, finite values and positive signed channel
products. Weak axial translations can have large relative component errors.
A whole-channel sign check cannot establish timing or magnitude agreement.

The table gives the largest simultaneous difference relative to each
reference series peak for a beam step of 0.05 ms.

| Retained modes | X modal mass | Force N1 | Force N4 | Force N8 | Moment N1 | Moment N8 |
|---:|---:|---:|---:|---:|---:|---:|
| 12 | 35.67% | 16.65% | 1.06% | 97.10% | 4.40% | 2.83% |
| 32 | 46.15% | 14.33% | 0.45% | 86.06% | 0.72% | 0.49% |
| 64 | 88.84% | 4.41% | 0.45% | 24.67% | 0.73% | 0.50% |
| 80 | 93.58% | 2.48% | 0.45% | 7.68% | 0.73% | 0.50% |

The 32-mode N8 discrepancy stayed near 86% across all steps. The 64-mode
model overshot the reference on X. At 80 modes all three modal masses
exceeded the target and the finest step cleared the coarse-step warning.
The internal support check still requested review in every run. Changing
the retained modes can also alter spatial discretization. This comparison
provides no basis for a numerical pass band or extrapolation to plant loads.

### Regenerate the four CalculiX runs

With Python checks enabled, use CalculiX 2.24 and a new empty directory.
The [generator](../crates/piping-stress/tests/data/calculix/pulse/three_axis.py)
uses the existing frame geometry. It reads no Piping result.

```sh
src="$PWD/crates/piping-stress/tests/data/calculix/pulse"
work=$(mktemp -d)
(cd "$work" && python3 -B "$src/three_axis.py" /absolute/path/to/ccx)
(cd "$work" && python3 -B "$src/three_axis.py" --read-existing)
cmp "$src/three-axis.json" "$work/three-axis.json"
cmp "$src/three-axis-checks.json" "$work/three-axis-checks.json"
```

A second local generation and re-read reproduced both files byte for byte.
The static model balances forces to 0.000011 N and moments to 0.00015 N·m.
The direct reference at 0.625 ms checks spring forces against −K·u
(maximum residual 0.000029 N) and work against energy (relative residual
1.44 × 10⁻⁶). These are checks within CalculiX. Changing from one to two
B32R elements per metre also changes the short massless ends. The force
history change was 1.55% at N1, 0.47% at N4 and 1.18% at N8. The N4
difference between solvers is comparable to this mesh sensitivity.
The coarser 1.25 ms CalculiX run is compared only at shared step ends.
Shear and rotary inertia differ between models. Convergence, measured loads and industrial transfer remain open.
The next section extends the observation window.

## After the last pulse

The extended three-axis run keeps the 220 ms of forcing and observes another 980 ms. The fine CalculiX frequency run gives 1.351607 Hz for the first mode, so the free interval covers 1.325 cycles. The original 320 ms exercise remains reproducible. The longer window uses the same signed loads, support locations, material and nominal mesh. Seven CalculiX 2.24 jobs generate the static balance, two modal runs, three transient histories and a displacement-only history covering every station.

| CalculiX vector | Peak through 320 ms | Peak through 1200 ms | Time of extended peak (ms) |
| --- | ---: | ---: | ---: |
| N1 force (N) | 45.412 | 56.822 | 945.625 |
| N4 force (N) | 77.585 | 85.518 | 1119.375 |
| N8 force (N) | 84.260 | 84.260 | 76.875 |
| N1 moment (N·m) | 121.865 | 209.099 | 665.625 |
| N8 moment (N·m) | 278.895 | 279.435 | 321.875 |
| N3 translation (mm) | 1.222 | 4.346 | 668.750 |
| N4 translation (mm) | 1.692 | 2.005 | 1122.500 |
| N5 translation (mm) | 3.708 | 4.220 | 1086.250 |
| N6 translation (mm) | 5.019 | 5.019 | 306.250 |

These are maxima of the simultaneous XYZ norms within each observation window. Seven of nine maxima increased. The first 256 time pairs match exactly. In that common interval only five force vectors changed, by at most 0.0000001 N. The extended reference and checks were reproduced in a separate run, with identical numeric contents. Both sets of inputs and results were also re-read from their generated decks.

### Cross-check the reference

The displacement job records U on the whole centreline. At zero numerical damping the change of displacement divided by the step is the mean of the endpoint velocities. Integrate each massive B32R element with Simpson weights and compare the line momentum with the mean cumulative impulse at the same two times. The impulse includes applied and support forces with their original signs. All four shared displacement probes must reproduce the main calculation.

The line mass was 628.082 kg. The largest linear discrepancy was 0.000107 N·s, 9.07 × 10⁻⁶ of peak impulse. Reversing only one support force on copies of the histories raised the relative discrepancy to 0.829 at N1, 1.475 at N4 and 0.996 at N8. The corresponding angular calculation includes the anchor couples and force moments about N1. The orbital estimate omits rotary inertia and had relative discrepancy 1.99 × 10⁻⁴. N1 is at the origin, so reversing its force alone leaves that angular check unchanged. These controls test bookkeeping, timing and sign within the reference.

### Compare both solvers

Piping with 80 modes and 0.05 ms integration steps reached a sampled N1 moment peak of 209.382 N·m at 666.875 ms. The largest *simultaneous* N1 moment difference was 2.97% of the reference peak. At those same settings, maximum force differences were 4.23% at N1, 3.02% at N4 and 7.68% at N8. All twelve internal support checks require review. Each support comparison samples the central Piping interval average at the clock of a CalculiX instantaneous reading. Probe translations use step ends.

The change between the two CalculiX meshes reached 7.68%, 3.31% and 5.66% for forces at N1, N4 and N8 respectively, and 3.89% and 3.48% for the two anchor moments. Mesh changes also change the massless end lengths. The doubled-step CalculiX check uses shared endpoints only, with a 1.54% N1 force difference. These sensitivities limit interpretation of small differences. Neither mesh convergence nor industrial load transfer has been established.

### Reproduce the extended check

```sh
src="$PWD/crates/piping-stress/tests/data/calculix/pulse"
work=$(mktemp -d)
(cd "$work" && python3 -B "$src/three_axis.py" /absolute/path/to/ccx --long)
(cd "$work" && python3 -B "$src/three_axis.py" --read-existing --long)
cmp "$src/three-axis-long.json" "$work/three-axis-long.json"
cmp "$src/three-axis-long-checks.json" "$work/three-axis-long-checks.json"
(cd "$src" && python3 -B compare_windows.py)
PIPING_LONG_TRACE=1 cargo test --offline -p piping-stress --release --test calculix_references flexible_support_after_unloading -- --nocapture > "$work/long.log"
node experimental/transient-review/three-axis-report.mjs "$work/long.log" "$work/long.html" --long
node web/tests/three-axis-report.mjs "$work/long.log" --long
```

The window audit outputs kN, kN·m, m and seconds. The chart converts readings to N, N·m, µm and milliseconds. **CalculiX peak** and **Piping peak** locate each source's XYZ maximum. **Max vector difference** locates the largest simultaneous difference. Switch the component at the same instant to inspect signs. The log formats differ to prevent mixing the two windows.

## Separate mesh refinement and anchor end length

The original long comparison changed two inputs together. Holding the
length of each zero-density piece fixed leaves a **6.58%** difference in
the N1 support force over 1.2 s. The discrepancy persists in both pairs.
This is sensitivity of the CalculiX reference itself. It gives neither
a convergence bound nor an estimate of Piping accuracy.

Four CCX 2.24 frequency runs and four direct dynamic runs used the public
XYZ pulse. Each direct run used 1,920 steps of 0.625 ms. The retained
reaction samples are the odd steps and translation samples are the even
steps. Every comparison uses the same 960 native sample times per channel.

| Case | Nominal B32R elements per metre | Zero-density length per end | Moving mass (kg) | First frequency (Hz) |
|---|---:|---:|---:|---:|
| A | 1 | 125 mm | 625.047814 | 1.352973 |
| B | 1 | 62.5 mm | 628.082026 | 1.352508 |
| C | 2 | 125 mm | 625.047814 | 1.352047 |
| D | 2 | 62.5 mm | 628.082026 | 1.351607 |

For each channel, take the largest norm of the simultaneous vector difference
and divide by the peak norm of that channel in D. The common denominator
allows comparison across columns. Values are percentages of that peak.

| Support action on pipe | A−D | A−C, 125 mm | B−D, 62.5 mm | A−B, coarse | C−D, fine |
|---|---:|---:|---:|---:|---:|
| N1 force | 7.68236 | 6.58225 | 6.58479 | 1.24955 | 1.13835 |
| N4 force | 3.31161 | 2.99915 | 2.97489 | 0.38676 | 0.35742 |
| N8 force | 5.65637 | 4.88702 | 4.91376 | 1.05071 | 0.90241 |
| N1 moment | 3.89498 | 3.47413 | 3.45002 | 0.56955 | 0.53813 |
| N8 moment | 3.48060 | 3.03846 | 3.01492 | 0.51804 | 0.50798 |

The N1 difference A−D peaks at 0.923125 s. Its XYZ components are
(+0.74191, −4.29811, −0.17780) N. The peak of D is 56.82234 N at 0.945625 s.
At the first of these times, project each signed contribution onto the
direction of A−D and divide by the same D peak. Refining first contributes
6.58045 percentage points and shortening the ends then adds 1.10190.
Reversing the order gives 1.22049 points for the ends and 6.46186 for
refinement. Equal weighting gives 6.52116 and 1.16120 points respectively
for refinement and end length. This split depends on the weighting.
Independent peak differences cannot be added. The factors interact, and
shortening the ends both moves six nodes and adds 3.034 kg of moving mass.

### Reproduce the four traces

Use Python 3 with assertions enabled. Run the following from the repository
root. A full rerun took about 130 seconds of CPU time on one thread here.

```sh
src="$PWD/crates/piping-stress/tests/data/calculix/pulse"
work=$(mktemp -d)
(cd "$work" && python3 -B "$src/cross.py" /absolute/path/to/ccx)
(cd "$work" && python3 -B "$src/cross.py" --read-existing)
(cd "$work" && python3 -B "$src/contrast.py" controls.json "$src")
node web/tests/mesh-review.mjs "$work"
```

The second command checks the generated decks against the files used for
the runs. The third compares the full D histories and both time arrays to
the stored long run, plus all nine A−D peak differences. Without the optional
fixture path, it processes only the new solver output. Open `mesh-review.html`
offline to select a quantity, pair and axis. The two peak buttons distinguish
the largest XYZ difference from the largest absolute component difference.
`tables.md` lists per-axis peaks with their signs and times. `summary.json`
includes simultaneous vectors, interaction and both projection paths.
The optional Chromium test checks all 135 selections against the Python results.

## Comparing midpoint and endpoint sampling

At N8 with 32 modes the largest force difference changes from 86.05852%
to 85.92007% of the reference peak. Sampling accounts for little of the gap
in this example. The four support comparisons still require review.

This control uses the same 1.2 s CalculiX 2.24 run and the same Piping
histories. Piping reports an interval average at each midpoint. CalculiX
provides 1,920 instantaneous readings at 0.625 ms intervals. For the
1.25 ms Piping steps, compare each signed force or moment vector on the
pipe first to the odd CalculiX increment, then to the arithmetic mean of
the two bounding even increments. The initial reaction is zero for this
unloaded model at rest. We use actual endpoint readings. Their average
approximates the interval response.

For each channel, divide both maximum simultaneous XYZ differences by
the peak norm of the instantaneous midpoint reference. The second column
bounds the absolute change in the maximum difference by the triangle
inequality. Columns three through six show the observed change in percentage
points, with a negative value indicating a smaller maximum for the mean.

| Reaction | Max mean vs midpoint (% of peak) | 12 modes | 32 modes | 64 modes | 80 modes |
|---|---:|---:|---:|---:|---:|
| N1 force | 0.202224 | −0.050207 | −0.046442 | +0.081607 | +0.081614 |
| N4 force | 0.004785 | +0.000661 | +0.000667 | +0.000667 | +0.000667 |
| N8 force | 0.222653 | −0.137831 | −0.138450 | −0.057805 | −0.051723 |
| N1 moment | 0.022490 | −0.000149 | −0.003442 | −0.004172 | −0.004172 |
| N8 moment | 0.014712 | +0.000102 | −0.003910 | −0.003913 | −0.003911 |

The worst instant can move. For N8 force with 80 modes it shifts from
76.875 to 69.375 ms. The table compares maxima that can occur at different
times. It cannot attribute a discrepancy at a particular instant. No mesh
or time step changes here. At subdivisions 9 and 25 the central interval
is narrower than the available reference increments, so the chart omits
the mean. Translation probes keep their original endpoint clock.

### Reproduce the sampling check

Reuse `src`, `work`, raw solver files and `long.log` from the extended
check above. Run Python with assertions enabled. The Python check rereads
the forces and anchor moments independently from the DAT and FRD files.
The HTML generator checks the maxima and their times against the signed
series. Rerun the Python check on the original files to audit all samples.

```sh
export PULSE="$src" CCX_RUN="$work" PIPING_LOG="$work/long.log"
python3 -B "$src/sampling.py" "$work" "$PIPING_LOG" > "$work/sampling.json"
(cd "$src" && python3 -B -m unittest -v test_sampling)
node experimental/transient-review/three-axis-report.mjs "$PIPING_LOG" "$work/sampling.html" --long --sampling "$work/sampling.json"
node web/tests/three-axis-report.mjs "$PIPING_LOG" --long --sampling "$work/sampling.json"
```

Open the generated file offline. Choose N8 force and 80 modes at 1.25 ms.
Use **Max |Piping − midpoint|** and **Max |Piping − mean|** to compare
the two instants. The dashed curve shows the endpoint mean. All component
readings retain their signs.

## Isolating the CalculiX time step

The long pulse has a second CalculiX run on the same mesh. Its input deck
differs only in its integration step. For each of the 960 intervals take
four signed XYZ vectors on the pipe. The two endpoint means use the
same two times 1.25 ms apart.

| Vector | Reading |
|---|---|
| M | Instantaneous midpoint from CalculiX with a 0.625 ms step |
| A | Mean of endpoint readings from that same run |
| B | Mean of endpoint readings from CalculiX with a 1.25 ms step |
| P | Piping reaction with a 1.25 ms step |

Find the first maximum of the norm of P − M for the selected reaction
and modal basis. At that instant, project A − M, B − A and P − B along
the unit vector in the direction P − M. Divide each projection by the
peak norm of M over the window and multiply by 100. The results in
percentage points add to the original percentage before display rounding.
Opposing shifts subtract. A zero difference has no projection direction.

| Force | Modes | Instant (ms) | Original (%) | Sampling (pp) | CCX step (pp) | Remaining (pp) |
|---|---:|---:|---:|---:|---:|---:|
| N8 | 32 | 76.875 | 86.05852 | +0.13845 | +0.09793 | +85.82214 |
| N1 | 80 | 1199.375 | 5.29102 | −0.08160 | +1.15758 | +4.21505 |

At N8 the two reference changes explain little of the original difference
along that direction. The maximum against B occurs earlier, at 74.375 ms.
The panel stays at the original maximum when the chart cursor moves.
**Show this sample** returns to its time. The remaining projection combines
every other difference between the two calculations. This comparison
cannot establish the cause or convergence. All four modal bases remain
under review.

The JSON includes discrete impulses in kN·s and kN·m·s about each support
using the signed vectors and 1.25 ms rectangles. Endpoint means give the
trapezoid rule on that grid. M uses midpoint quadrature. These are estimates.
N4 supplies no moment. The check excludes translations and narrower Piping
subintervals.

### Reproduce the time step check

After [the sampling check](#reproduce-the-sampling-check), keep the same
paths and raw files. The tests read forces from DAT and recover couples
from FRD independently for both decks. The offline chart checks clocks,
maxima, projected components and cumulative impulse differences against
the supplied series. Keep the original DAT and FRD files for a full audit.

```sh
python3 -B "$src/step_control.py" "$work" "$PIPING_LOG" > "$work/step.json"
(cd "$src" && python3 -B -m unittest -v test_step_control test_sampling)
node experimental/transient-review/three-axis-report.mjs "$PIPING_LOG" "$work/step.html" --long --sampling "$work/sampling.json" --step-control "$work/step.json"
node web/tests/three-axis-report.mjs "$PIPING_LOG" --long --sampling "$work/sampling.json" --step-control "$work/step.json"
```

### Signed cancellation in the chart

The chart adds the three rounded products with Neumaier compensation.
If two large opposite products cancel, a smaller term between them can
be the entire projection. Losing that term used to reject valid Python
results. The comparison tolerance and mechanical calculation are unchanged.

Run `PULSE_PYTHON=python3 node --test web/tests/three-axis-projections.test.mjs`
from the repository root. The two direct checks include a deliberately
damaged projection. The optional Python cross-check uses 4,096 seeded
permutations with two cancelling components. These are arithmetic tests
of the chart reader and supply no evidence of physical convergence.

## N8 before and after unloading

Select **N8 · Force** with the 1.25 ms Piping step in the offline
time-step report. Each peak time jumps to the signed readings in the
chart. The two windows contain 176 and 784 complete intervals,
respectively. The final applied load reaches zero at 220 ms.

All differences below are Piping minus the instantaneous CalculiX
midpoint, acting on the pipe. X is the direction from N7 to N8.
Each row uses the earliest maximum of the simultaneous XYZ difference
in each window. The X value is signed at that sample.

| Modes | Loaded max (N) | Time (ms) | X there (N) | Free max (N) | Time (ms) | Free RMS (N) | Loaded ΔJx (N·s) | Free ΔJx (N·s) |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 12 | 81.813 | 76.875 | +81.725 | 3.297 | 1051.875 | 1.368 | +6.438 | −0.027 |
| 32 | 72.513 | 76.875 | +72.502 | 3.273 | 1081.875 | 1.303 | +5.488 | −0.028 |
| 64 | 20.810 | 74.375 | −20.772 | 3.294 | 1081.875 | 1.315 | −1.529 | −0.028 |
| 80 | 6.451 | 76.875 | +6.136 | 3.340 | 1081.875 | 1.315 | +0.349 | −0.028 |

The impulse estimate sums each signed difference times 1.25 ms over
that window alone. At 32 modes the cumulative X difference at 1.2 s
is +5.460 N·s. The JSON also brackets the **time** of the 32-mode
maximum for each basis. The half-step estimate treats the current
sample as constant, without bounding the unknown in-step response.
Use the whole-run CCX peak of 84.259887 N for percentages.

The largest discrepancy occurs during loading. Its X component changes
sign, and the free-response RMS stays similar at 32 and 80 modes.
The pulses overlap, the models have different inertia and the Piping mesh
can change with the requested modes. All four support checks remain in
review. This comparison establishes neither a cause nor convergence.

After [the step control](#reproduce-the-time-step-check), use the same
public trace, reference, step JSON and environment. The Python reader
checks the N8 comparisons and final impulses against that control.
The browser computes its rows from the actual samples. The last command
compares all eight rows to the Python output to nine decimal places.

```sh
export STEP_JSON="$work/step.json" N8_WINDOWS="$work/n8.json"
python3 -B "$src/n8_windows.py" "$PIPING_LOG" "$STEP_JSON" > "$N8_WINDOWS"
(cd "$src" && python3 -B -m unittest -v test_n8_windows)
node web/tests/three-axis-report.mjs "$PIPING_LOG" --long --sampling "$work/sampling.json" --step-control "$STEP_JSON"
```
