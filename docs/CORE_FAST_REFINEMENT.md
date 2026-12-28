# Core 103/104 · Time and basis refinement under fast loads

A reproducible trial that reruns the existing dynamics engine on one synthetic model
while refining the output grid and the Ritz basis, and compares the same force pulse
at three durations. It reports support reactions in kN and kN·m per support.

This is a research script. It changes no solver, default, tolerance or export. The
thresholds are the ones fixed in [Dynamics 11](CORE_11_DYNAMICS.md) and were set
before the first run. No private data is used.

## Result in brief

- The slow control and the 150 ms pulse stayed within 5% on every support, basis and
  grid, and no detector fired. The 15 ms pulse exceeded 5% on 70 to 80 of 168 support
  checks. The default `review` decision flagged every one of them.
- **Outside the detector.** On the coarsest admissible grid the *reference* peak
  itself moved by more than 5% on five support vectors: 0.0931 against 0.0986 kN at
  N32 for the 15 ms pulse, and up to 8.9% under `impact`. All detectors compare
  histories on one shared grid, so none of them can see this.
- The 5% verdict changed with the grid on 59 support checks, 55 of them Newmark. All
  59 had been flagged for review.
- A grid of 1,200 samples is refused by the engine and produces no file.

## Method

Engine: `target/release/examples/core10_dynamics diagnose`, the binary documented in
Dynamics 11, used as built. Model: the synthetic `header` with 8 subdivisions per run,
128 retained modes and 3.5% damping. It has 1,698 free DOFs and 14 anchors: N1 and
the even nodes N14 to N38.

| Parameter | Values |
| --- | --- |
| Output samples over 1.2 s | 2,400, 4,800 and 9,600 (0.5, 0.25 and 0.125 ms) |
| Ritz blocks | 32, 64 and 128 |
| Candidate integration | analytical, and Newmark with 4 substeps per sample |
| Reference | complete analytical modal solution on the same mesh and grid |

The three histories of the duration family apply one two-channel pulse (2.0 kN along
Z at N6 and 1.2 kN along Y at N31) with its time axis scaled.

| History | Role | Loaded window | Shortest ramp | Samples per shortest ramp at 2,400 |
| --- | --- | ---: | ---: | ---: |
| `slow` | control | 600 ms | 80 ms | 160 |
| `original` | load | 150 ms | 20 ms | 40 |
| `fast` | load | 15 ms | 2 ms | 4 |

The binary also runs `burst`, `impact` and `sweep`. They are reported and kept out of
the duration comparison because their shapes differ.

Each grid gives 1,008 support checks: 3 bases × 2 integrations × 6 histories ×
28 support vectors (force and moment at 14 anchors). For each check the script reads

```text
D = max_t ||candidate(t) − reference(t)||     P = max_t ||reference(t)||
exceeds = D > max(0.05 P, 1e−6)               from the engine, unchanged
```

and the engine's `estimate` and `review` decisions. It then adds two comparisons
across grids, using the same 5% and 1e−6 rule with the 9,600 grid as the finer side:

- **Sampling.** `|P(9600) − P(grid)| > max(0.05 P(9600), 1e−6)`, per support vector.
- **Verdict stability.** Whether `exceeds` differs between a grid and 9,600 for the
  same basis, integration, history, support and vector.

## Results

Counts are **detected / missed / false alarms** over 168 checks per row.

### Duration family

| History | Samples | Exceed 5% | review | estimate | Largest force error | Largest moment error |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| slow, 600 ms | 2,400 | 0 | 0/0/0 | 0/0/0 | 0.0013 kN (0.08%) N24 | 0.0003 kN·m (0.02%) N1 |
| slow, 600 ms | 9,600 | 0 | 0/0/0 | 0/0/0 | 0.0013 kN (0.08%) N24 | 0.0004 kN·m (0.02%) N1 |
| original, 150 ms | 2,400 | 0 | 0/0/0 | 0/0/0 | 0.0048 kN (1.64%) N24 | 0.0015 kN·m (0.07%) N1 |
| original, 150 ms | 9,600 | 0 | 0/0/0 | 0/0/0 | 0.0048 kN (1.65%) N24 | 0.0014 kN·m (0.07%) N1 |
| fast, 15 ms | 2,400 | 80 | 80/0/51 | 80/0/27 | 0.0997 kN (37.48%) N24 | 0.0217 kN·m (7.55%) N1 |
| fast, 15 ms | 4,800 | 71 | 71/0/55 | 71/0/19 | 0.1014 kN (37.53%) N24 | 0.0225 kN·m (7.78%) N1 |
| fast, 15 ms | 9,600 | 70 | 70/0/56 | 70/0/18 | 0.1010 kN (37.32%) N24 | 0.0227 kN·m (7.82%) N1 |

All largest errors occur with 32 blocks. The 4,800 rows for `slow` and `original`
match the ones shown.

For the 15 ms pulse the basis dominates. Exceedances out of 28 checks per cell:

| Blocks | Analytical, all three grids | Newmark at 2,400 | Newmark at 4,800 | Newmark at 9,600 |
| ---: | ---: | ---: | ---: | ---: |
| 32 | 24 | 25 | 24 | 24 |
| 64 | 11 | 12 | 11 | 11 |
| 128 | 0 | 8 | 1 | 0 |

With the full 128 blocks, the eight exceedances at 2,400 come from the Newmark step
of 0.125 ms alone. The largest was 11.56% at N32, against 2.55% at 9,600.

### Other histories

| History | Samples | Exceed 5% | review | estimate |
| --- | ---: | ---: | ---: | ---: |
| burst | 2,400 / 4,800 / 9,600 | 70 / 69 / 70 | 70/0/52, 69/0/53, 70/0/52 | 69/1/33, 69/0/19, 68/2/17 |
| impact | 2,400 / 4,800 / 9,600 | 142 / 130 / 126 | 142/0/25, 130/0/36, 126/0/40 | 142/0/10, 130/0/19, 126/0/16 |
| sweep | 2,400 / 4,800 / 9,600 | 94 / 85 / 84 | 94/0/47, 85/0/55, 84/0/56 | 93/1/23, 84/1/26, 82/2/26 |

`review` missed nothing in 3,024 support checks. The Core 10.1 `estimate` missed
seven, all in `burst` and `sweep`.

### What the current detector does not see

**Peaks between samples.** Reference peaks against the 9,600 grid, 28 support
vectors per row:

| History | Samples | Peaks off by more than 5% | Largest change |
| --- | ---: | ---: | --- |
| slow | 2,400 | 0 | 0.00004 kN·m (0.002%) N1 moment |
| original | 2,400 | 0 | 0.00006 kN (0.028%) N26 force |
| fast | 2,400 | 1 | 0.0055 kN (5.62%) N32 force, 0.0931 against 0.0986 kN |
| burst | 2,400 | 0 | 0.0025 kN (3.61%) N30 force |
| impact | 2,400 | 4 | 0.0093 kN (8.85%) N28 force, 0.0959 against 0.1052 kN |
| sweep | 2,400 | 0 | 0.0105 kN (4.96%) N24 force |
| fast | 4,800 | 0 | 0.0019 kN (1.88%) N32 force |
| impact | 4,800 | 0 | 0.0021 kN·m (2.27%) N32 moment |

The other three `impact` vectors at 2,400 were N32 force (0.3519 against 0.3717 kN,
5.34%), N32 moment (8.03%) and N38 force (5.90%). These are understated peaks of the
complete solution. Candidate and reference are sampled at the same midpoints, so the
error cancels in `D` and none of `estimate`, nested or forward can report it. In
this run the affected histories were flagged for review for other reasons. Nothing
ties those flags to the sampling loss.

**Verdicts that depend on the grid.** 59 checks changed side of the 5% line: 50
exceeded only on a coarser grid and 9 only when refined. 55 were Newmark candidates.
The four analytical ones were `burst` errors between 4.92% and 5.67%. The largest
swing was `impact` force at N34 with 128 blocks: 0.0267 kN (18.20%) at 2,400 against
0.0053 kN (3.59%) at 9,600. All 59 carried a `review` flag on the coarser grid.

**Grids the engine refuses.** With 1,200 samples (1 ms) the run stops with
`Every load slope change must lie on the output grid for step integration` and writes
no JSON. The `sweep` history has knots on a 0.5 ms raster. This is a hard stop in the
existing engine. It also means 2,400 is the coarsest grid this load set admits, so
the trial cannot show what a grid coarser than the load knots would hide.

## Limitations

- One synthetic topology and one pulse shape. Durations differ by scaling one
  history, so the three rows are correlated.
- The reference is the complete modal solution of the same beam mesh. Mesh error and
  physical validity are outside the trial. The engine repeats its warnings on omitted
  bending rotary inertia (#370), possible modal non-orthogonality (#759) and
  cumulative participation of 83.8% along X and 81.4% along Z.
- The 9,600 grid is the finer side of the comparison and no bound. Its midpoints are
  not a subset of the coarser ones, and peaks may still lie between its samples.
- Newmark substeps are tied to the output grid (4 per sample), so refining the grid
  refines the integration step too. The two effects are not separated.
- Zero misses of `review` here is a count on this sample. A quiet result bounds
  neither reaction.
- Run against the binary built on 26 December 2026 (SHA-256 prefix
  `52770c484094319c`), with `crates/` unmodified at `b784f24`. Nothing was rebuilt.
- The sampling and stability comparisons live in the script alone. They are not part
  of the engine's decision.

## Reproduction

From the repository root, with Node 20 or later. The four engine runs go in parallel
and took 96 s of wall time on a laptop, about 235 s of CPU.

```sh
node experimental/fast-refinement/trial.mjs --out /tmp/fast-refinement
```

The command prints the tables and writes `header-<samples>.json` (engine output) and
`summary.json` (all rows, including per-support sampling and unstable verdicts).
Add `--reuse` to analyse existing engine files, or `--bin PATH` for another build of
`core10_dynamics`. If the binary is missing, build it as in Dynamics 11:

```sh
cargo build --release --offline --locked -j 2 -p piping-stress --example core10_dynamics
```

A second full run reproduced the printed tables exactly.

## Tests

```sh
node --test experimental/fast-refinement/
```

Ten tests. Positive cases on synthetic reports: a peak lost to sampling is reported
in kN with its support, a missed exceedance is listed, detections and false alarms
are counted apart, and verdict changes are reported in both directions. Negative
cases: equal grids and a 4% shortfall stay quiet, and the script rejects a single
grid, duplicate grids, differing substeps or modes, a missing history, non-finite or
negative values, reordered supports and flat records that disagree with the nested
ones. One test runs the real engine on a reduced header (2 subdivisions, 16 modes,
blocks 4 and 8, about 6 s) and checks that the 1,200 grid is refused. That model
under-resolves even the slow pulse (18 of 112 checks exceed), so the test asserts the
ordering between fast and slow and nothing about absolute levels. It is skipped if
the binary is absent.

## Compare retained modes in Water Hammer

Enable structural history and run the event. Beside the original run record,
**Compare with … modes** submits one additional solve from the same captured
network, event, device settings and hydraulic options. Only the requested
number of modes doubles. The table shows the numbers actually retained. The
structural mesh can change when the target mode count changes. The original
results, run record and export files stay attached to the first solve.
Changing the form discards the comparison.

The comparison requires more retained modes, matching solver times, the same
saved hydraulic head readings and matching probe locations. No resampling
takes place. For each probe with recorded motion, it finds the instant with
the largest norm of the signed XYZ difference in millimetres. All three
components come from that instant. Opposite displacements with equal peak
magnitudes are distinguishable. Missing motion from both runs leaves that
probe out. A missing counterpart on one side blocks the comparison.

In the built-in pump-to-vessel example, close valve E11 over 0.05 s with a
0.2 s duration, 4 minimum reaches, 100 target samples, probes 10, 11 and 13,
DLF 0 and 8 requested modes. With the example's other defaults the two solves
shared 471 structural samples. The peak stress ratio changed from 0.750 to
1.994 with 16 modes. The second run flagged mode sensitivity. Both runs
required support review and reported column separation. Samples after
separation are included in the diagnostic. Check the hydraulic assumptions
and warnings before interpreting the numbers. Neither solve is a field
reference. This is a separate case from the synthetic header above.

After building the web app, run `node --test tests/surge-refinement.test.mjs`
from `web/` to reproduce the browser check and the signed reversal controls.
