# CAESAR II two-leg declarations and transitions

**25 December 2026 · Follow-up to the [fitting factor study](CAESAR_FITTING_FACTORS.md)**

Two groups of reference factors that Stabileo does not carry can be located from the input XML alone: `SIF` records with a branch type at a node where only two elements meet, and short pipes at a size change. The output confirms that the reference intensified them. Neither group gives a factor value that can be adopted without the code text, so this note proposes no default change.

Expansion cases only. The input classification below is independent of the stress calculation. The follow-up implementation retains unresolved declarations and leaves the numerical defaults unchanged.

## Method

[joint-evidence.mjs](../experimental/caesar-mechanics/joint-evidence.mjs) reads the input first and the output only as a check.

1. **Records.** Each `SIF` record is grouped by leg count, type class and what the import does with it today. The classes follow the importer: blank, branch (codes 1 to 6), joint (11 to 13), other. "Entered value" uses the importer's rule, so a branch node number alone does not count.
2. **Transition bodies.** A straight element with no bend or rigid record whose outside diameter differs from its only neighbour at exactly one end. The neighbour may be rigid. Sizes are compared to 0.5 %, because diameters of one size are entered with different last digits. A body is *short* when its length is at most twice the larger diameter. This is not a B16.9 length check.
3. **Reference check.** With the output, the printed factors and the implied factor of the earlier study are counted on those ends.

## Findings

### Two-leg declarations (model D)

No record in the six inputs enters a factor or a fitting dimension. Every difference below comes from the type code and the leg count.

| Record at a two-leg node | Records | Printed ends | Factor above one | Equal in both planes | Stress contains it | Import today |
|---|---:|---:|---:|---:|---:|---|
| Blank type | 6 | 12 | 0 | n/a | n/a | Ignored. Agrees with the reference |
| Branch type 5 | 4 | 8 | 8 | 8 | 8 | Reported as a branch without branch pipe, unit factor |
| Branch type 3 | 1 | 1 | 1 | 1 | 1 | Same |

- The reference applies one factor to both planes on both legs. The three-leg tees of the same model print two different plane factors.
- The two-leg type 3 end does **not** print the factor of a three-leg type 3 tee with the same section and equal legs. A full-size branch through the three-leg table is therefore not what the reference did.
- That one end equals 0.9 / h^(2/3) with h = 3.1 T/r2 to four digits. The expression was written from memory and **not checked against the code text**. One end is not a rule.
- The type 5 value was not reproduced by any expression tried.
- B has six type 11 records on one- and two-leg nodes, which the import already reads as joints. B has no expansion case to check them.

The earlier study counted all eleven two-leg records as "declared inline". Six are empty and carry a unit factor on both sides. Its seven differing runs can only come from the five typed records.

### Transitions (D, E, F)

No input has a `REDUCER` record. The reference still intensifies short bodies, and only those.

| Group, first expansion case | A | C | D | E | F |
|---|---:|---:|---:|---:|---:|
| Undeclared two-leg ends with a factor above one | 0 | 0 | 8 | 14 | 2 |
| … of which on a short body | 0 | 0 | 8 | 14 | 2 |
| Short bodies printed | 1 | 0 | 5 | 7 | 1 |
| … factor above one at both ends | 0 | 0 | 4 | 7 | 1 |
| … unit factor | 1 | 0 | 1 | 0 | 0 |
| … with a rigid neighbour | 1 | 0 | 1 | 3 | 1 |
| Long bodies printed, all at unit factor | 0 | 4 | 1 | 2 | 0 |

- Every factor above one at an undeclared two-leg end sits on a short body: 24 of 24 ends. The other expansion cases give the same counts.
- The factor is printed at both ends of the body, never at one, and is equal in both planes on all 24 ends.
- This supersedes point 4 of the earlier study for D and F. The "plain" runs with 1.463 and 1.907 are short bodies next to a rigid element of another diameter. `fitting-factors.mjs` missed them because its previous size test excluded rigid neighbours. The input does identify them.
- Two of 14 short bodies carry a unit factor in the reference (A and D). Geometry alone does not decide that a body is a declared reducer. The [section audit](CAESAR_REDUCER_AUDIT.md) found that the far end in A also cannot be explained as a continuation of the inlet pipe. A unit factor alone leaves the fitting type open.
- All 12 intensified bodies pass the structural part of the importer's reducer candidate test: the neighbour is the only element leaving the far node. Whether they pass its B16.9 length and size-pair test was not checked here.
- The later [reducer audit](CAESAR_REDUCER_AUDIT.md) projects moments onto the body axis and includes rigid neighbours. It supersedes the following first-pass section check for the ten catalogue candidates.
- Of the 21 loaded body ends with a factor above one, 12 contain it on the body's own section, the same number as intensified bodies. The neighbour's entered section explains none of the other nine in the first case and one in later cases of E. The section the reference uses at the other end is unresolved.

## Code diagnosis

1. **Import and audit.** A branch type on fewer than three modeled legs is retained in `stressData.pendingBranchSifs`. The missing branch dimensions prevent a table lookup. The diagnostic calculation still runs, with a warning and a blocking audit issue. Both adjacent stresses remain unverified. A full-size branch would be an invented input.
2. **Same section, blank type.** `x.sif_type == 0 → continue` is right. No change.
3. **Reducer inference.** The [labelled trial](COMMERCIAL_BENCHMARK.md#factors-at-a-directed-end) runs the existing candidate gate unchanged. Only two of the fourteen short bodies have unit factors in the reference, but that is enough to rule out using geometry alone as proof of the fitting type.
4. **Classification.** `fitting-factors.mjs` now recognizes size changes next to rigid neighbours with a 0.5% diameter tolerance. Only the pipe side is evaluated. The record audit here distinguishes typed and empty declarations.

## Run it

```sh
node experimental/caesar-mechanics/joint-evidence.mjs INPUT.XML             # input only
node experimental/caesar-mechanics/joint-evidence.mjs INPUT.XML OUTPUT.XML  # with the reference check
node --test experimental/caesar-mechanics/joint-evidence.test.mjs
```

The output is aggregated and holds no names, paths, node numbers or dimensions.

## Limits

- No Stabileo result enters this note. The claim that the calculated side uses a unit factor comes from reading the import code and from the earlier paired study, not from a new run.
- Six local pairs. Two-leg typed records occur in one model, and only one of them is type 3.
- "Short" is a length ratio chosen here, not a standard dimension check. Sensitivity to the threshold was not measured.
- Two of E's five expansion cases have no usable moments, so the "stress contains it" counts use the other three. One short body of E is not in the printed report.
- The meaning of the type codes is the importer's table. It was not checked against CAESAR II documentation here.
- The tests use an invented line. They cover the entered-value rule, the import outcome by type and leg count, body detection against a pipe and a rigid, the diameter tolerance, a two-leg declaration against a three-leg one, a factor on plain pipe, and a stress built on the neighbour's section.
