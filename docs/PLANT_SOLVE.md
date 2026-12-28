# Structural solve time on imported plants

`experimental/plant-solve/plant_solve.py` measures how long an imported plant takes to
import and to solve, and how much memory each step needs. It runs an existing
`piping-cli` binary, one model at a time, and stops any step that passes its limits.

It reports time, memory and how each solve ended. It does not compare results with
another program and says nothing about compliance with a code.

## Use

Python 3.9 or later, standard library only. The binary is the release `piping-cli`.

```sh
# What is in the folder: sizes and import time, no solve.
python3 experimental/plant-solve/plant_solve.py inventory \
  --cli target/release/piping-cli --corpus <folder>

# Import and solve every model, at most 60 s per solve and 7 minutes in total.
python3 experimental/plant-solve/plant_solve.py run \
  --cli target/release/piping-cli --corpus <folder> --json report.json

# Only some models, three solves each, with a memory limit.
python3 experimental/plant-solve/plant_solve.py run \
  --cli target/release/piping-cli --corpus <folder> \
  --only case-16,case-18 --repeat 3 --max-memory-mb 4096
```

`--corpus` takes files or folders and reads `.cii` and `.pcf`. Identical files count
once. Labels go from the smallest file to the largest, so `case-07` is the same model
on every run over the same folder.

| Option | Default | Effect |
| --- | ---: | --- |
| `--solve-timeout` | 60 s | A solve still running is killed and reported as `timeout`. |
| `--import-timeout` | 30 s | The same for the import. |
| `--max-memory-mb` | none | A step whose resident memory passes the value is killed. |
| `--budget` | 420 s | A model starts only if its two limits still fit in the total. |
| `--repeat` | 1 | Solves each model N times and reports the fastest. |
| `--cpus` | 1 | Processors per step. See the limits below. |
| `--show-private` | off | Adds file names and CLI error messages to the report. |

The exit code is 1 when a step fails, stays incomplete or yields differing repeated solve responses. Check the separate counts of unverified and skipped models even with exit code 0.

## What the outcomes mean

| Outcome | Class | Meaning |
| --- | --- | --- |
| `completed` | completed | The solve finished, reported convergence, carries the solver's floating-point certificate and has no error-level solver diagnostic. |
| `unverified` | unverified | The solve finished and reported convergence, without that certificate or with an error-level diagnostic. |
| `not-converged` | incomplete | The solve finished and reported that it did not converge. |
| `timeout`, `memory-limit` | incomplete | The solve was killed at a limit. There is no result. |
| `solve-error` | failed | The CLI answered with an error, for example a model it rejects. |
| `crashed` | failed | The process ended abnormally or printed no usable answer. |
| `import-error`, `import-crashed`, `import-timeout`, `import-memory-limit` | failed or incomplete | The same, for the import. No solve is attempted. |
| `skipped-budget` | not run | The remaining budget could not cover the limits. |

The floating-point certificate bounds the rounding error of the linear solve. It does
not cover modelling error. A `completed` model can still carry warnings, solver
diagnostics and nodes with an unverified stress intensification factor. The JSON report
counts them per model.

When runs disagree, the report shows the fastest run with the least favourable outcome
and lists both outcomes. Peak RSS is the largest across attempts. The JSON includes
all recorded durations and, for repeated successful CLI responses, an
`identicalResponses` flag. The comparison covers every byte including any metadata.
A difference needs investigation and can arise from presentation alone. Only
aggregate counters are retained in memory between attempts.

## What is measured

- **Wall time** of the whole CLI process per step. The solve figure includes reading
  the request and writing the answer, which reached 39 MB in the run below.
- **CPU time** and the ratio of CPU to wall time. A ratio above 1 means the process
  used more than one processor at once.
- **Peak resident memory** as the operating system accounts it for the process. For a
  killed step it is the peak reached before the kill.
- Nodes, edges and operating conditions after import, and the size of the answer.

Requests and answers contain the model. They are written to a private temporary folder
and removed at the end. Without `--show-private` the report has no file name, path,
identifier or message from the model, only the label, the first eight characters of
the file hash and counts.

## Limits

- The memory limit is sampled four times a second. A short spike can pass it before
  the kill.
- `--cpus` pins the process on Linux. macOS has no equivalent, so there the value is
  only exported as `RAYON_NUM_THREADS` and `OMP_NUM_THREADS` and the header says
  `requested, not enforced`. The native contact solver uses up to four threads including
  the caller for large dense sweeps and reads neither variable.
- The time covers one `solveStress` call with default options: every operating
  condition in the file, with no occasional cases, reports or optimisation.
- The tool times the binary it is given. It prints the hash and date of that binary
  and does not check that it matches the source tree.
- A timeout at 60 s says the solve needs more than 60 s here. It does not say how
  much more.

## Run of 26 December 2026

Twenty distinct private CII files, on one Apple Silicon laptop with 14 logical
processors, a 60 s limit per solve and an 8 GiB memory limit. The binary was built
one commit before the tree used for this page. The whole run took 94 s.

Import took at most 0.06 s and 42 MiB for every file.

| Models | Edges | Conditions | Solve wall time | Peak memory | Outcome |
| ---: | ---: | ---: | ---: | ---: | --- |
| 15 | 41 to 131 | 1 to 3 | 0.06 to 1.18 s, median 0.12 s | 15 to 36 MiB | 5 completed, 10 unverified |
| 1 | 241 | 5 | 2.25 s | 88 MiB | unverified |
| 1 | 442 | 3 | 0.08 s | 29 MiB | solve-error |
| 1 | 619 | 3 | 0.03 s | 18 MiB | solve-error |
| 1 | 867 | 8 | 25.8 s | 341 MiB | unverified |
| 1 | 1,779 | 6 | over 60 s, killed | 877 MiB at the kill | timeout |

- Seventeen of twenty solves finished. Five are `completed` and twelve `unverified`.
  All twelve lack the floating-point certificate. None has an error-level diagnostic.
- The two errors are rejections of the model before any solve: one for stability and
  one for a pipe dimension. They are fast and they are not performance results.
- Time does not follow size alone. Models with support contact and several conditions
  cost about ten times more than models of the same size without them.
- The largest model used 1.27 processors on average. Every other solve stayed at or
  below one.
- The answer of the 867-edge model is 39 MB of JSON.

A 50 s sample of the largest solve put about 66% of the time in the dense
factorisation of the contact system (`support_contact::factor::dense_lu`), 16% in the
contact residual (`Condensed::eval`) and 10% in the engine's stability check
(`lanczos_top`). Assembly and the sparse solves were under 3%.
[Contact solve performance on large imports](CAESAR_CONTACT_PERFORMANCE.md) describes
the earlier work on this path.

## Rebuilt solver and long contact case

The release build processes six independent rows of the compliance product together.
Every row keeps its original summation order, including the handling of signed zero.
The scalar comparison test checks identical bits. The contact iteration, factorization,
retry policy, stability check and acceptance criteria are unchanged.

On the same machine, the median for a 1,350-row synthetic matrix was 1,045 µs per
scalar product and 274 µs with the new loop. This measures one matrix-vector product,
which accounts for only part of the solve.

```sh
cargo test --release --offline -j2 -p piping-stress --lib support_contact::tests::time_compliance_product -- --exact --ignored --nocapture
cargo build --release --offline -j2 -p piping-api --bin piping-cli
python3 experimental/plant-solve/plant_solve.py run --cli target/release/piping-cli \
  --corpus <folder> --solve-timeout 90 --max-memory-mb 8192
```

With a 90 s limit per solve, 18 of the same 20 models converged. Five met the
benchmark's internal completion checks, 13 lacked a linear certificate and two
models were rejected. The 241, 867 and 1,779 element models took 2.74, 26.48 and
72.53 s and peaked at 89, 354 and 992 MiB respectively. All three remain unverified.
The largest case still exceeds the original 60 s budget. A second run of the 241
element model with two repeats gave identical CLI responses at 2.148 and 2.138 s.

In a separate paired check, the previous local release executable and the rebuilt
one produced byte-identical solve requests and complete responses on all three
plants. This checks the entire CLI output, including diagnostics. The older executable
predates other source edits. Each timing is a single run on a shared laptop.

| Elements | Earlier build | Rebuilt |
| ---: | ---: | ---: |
| 241 | 2.178 s | 2.073 s |
| 867 | 25.514 s | 24.367 s |
| 1,779 | 79.579 s | 69.351 s |

## Parallel contact panels

The native CLI finishes each independent contact group in order. A group factors
its dense tangent in panels of 48 columns. After the pivot rows in a panel are
final, up to four threads including the caller update independent rows below
the panel, taking 16 rows at a time. The caller alone handles sweeps of fewer
than 512 remaining rows and the WebAssembly build. A failed thread start leaves
all unclaimed rows available to the other workers.

Each row still uses the same multipliers, pivot order and zero skips. In release
tests the blocked solver and the plain elimination agree bit for bit on the
right-hand side or report the same failure, including for dense and sparse
systems up to 1,101 rows. The convergence and contact criteria are unchanged.

To repeat a comparison, retain the release CLI for the earlier version and
build the new one. On Linux select at least four available CPUs to exercise
the parallel path at its cap.

```sh
cargo test --release --offline -p piping-stress --lib dense_lu_tests
cargo build --release --offline -p piping-api --bin piping-cli
python3 experimental/plant-solve/plant_solve.py run --cli target/release/piping-cli \
  --baseline "$EARLIER_CLI" --corpus "$MODEL_DIR" --cpus 4 --solve-timeout 140 \
  --max-memory-mb 8192 --budget 900 --json comparison.json
```

The candidate runs first for each model. Swap the two binaries to reverse the
order. The summary covers the candidate. Each row includes the baseline solve
time, memory, outcome and two exact comparisons of the request and full response
files. The comparison fields are null if either exchange was incomplete, including
a skipped run. Differences and incomplete comparisons produce exit code 1.
Matching error responses still count as solver errors. Both binaries share the
wall budget. Use a single run per binary with this option.

### Paired measurements

The first comparison covered 20 distinct imports on the same 14-CPU laptop.
The earlier CLI used the solver sources at `3cd43e1`, unchanged through `f8c8921`.
Both executables produced byte-identical solve requests and responses for all
20 models, including the two rejected before solving. Five met the internal
completion checks and 13 converged without a linear certificate.

The three larger converged models were repeated in the opposite order with a
fresh build. Each cell gives elapsed seconds and peak RSS in MiB. The first
pair ran the parallel version first, the second pair ran the earlier version
first. The 140 s timeout and 8 GiB memory limit applied to each solve.

| Edges | Earlier 1 | Parallel 1 | Earlier 2 | Parallel 2 |
| ---: | ---: | ---: | ---: | ---: |
| 241 | 2.18 s / 88.6 | 2.177 s / 88.0 | 2.13 s / 75.3 | 2.111 s / 80.8 |
| 867 | 24.865 s / 341.2 | 20.297 s / 337.9 | 24.797 s / 340.3 | 20.242 s / 336.3 |
| 1,779 | 70.509 s / 999.0 | 62.043 s / 1015.9 | 68.982 s / 1015.8 | 61.008 s / 979.0 |

These are paired observations on a shared machine. Component scheduling can
perform differently on a model with many small independent groups. The largest
plant still exceeded 60 s and all three remain unverified. These timings apply
only to native execution. Browser solves still use one thread.

## Tests

```sh
python3 -m unittest discover -s experimental/plant-solve -v
```

Twenty-two tests replace the solver with a script that answers like the CLI and can hang,
crash, truncate its answer, allocate memory or change its answer between runs. They
need no model and no built binary.
