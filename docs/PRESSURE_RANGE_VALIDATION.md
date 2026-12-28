# Pressure range validation

This audit checks whether a pressure change between two operating conditions can pass unnoticed. It covers item 102 of the [status list](STATUS_AND_NEXT_STEPS.md). The numbers and holds agree with a closed-form reference on a straight line. The audit exposed two ways to obtain a false pass and one misleading report label in `94a86e0`. The regression tests exercise the corrected behavior below.

**Engineering sign-off stays blocked for unverified ranges.** This audit tests the software guard. Item 102 remains partial.

## Input and reporting regressions

Each request uses a 3 m run between two anchors. The original reproductions remain in the test directory.

| Request | Result in `94a86e0` | Required behavior |
| --- | --- | --- |
| [Two conditions named A](../experimental/pressure-review/range-audit/repro/duplicate-condition-ids.json) at 1 and 3 MPa, no flow | The shared hydraulic field hid the pressure step and the coupled solve returned feasible | Reject the duplicate ID even without a thermal profile |
| [Override keyed High for condition HIGH](../experimental/pressure-review/range-audit/repro/unmatched-override-key.json) | The override was dropped and the audit was signable | Reject the unmatched condition and identify its key |
| [Pressure change on straight pipe](../experimental/pressure-review/range-audit/repro/range-hold-label.json) | The expansion row attributed the hold to a missing SIF | Show `INCOMPLETE (range)` in the Markdown and HTML reports |

Condition IDs are case-sensitive. When extracting a subset of a model, remove overrides and `stressData.cases` entries for conditions outside that subset. Pressure and temperature maps must name existing runs, including common overrides. `DEFAULT` identifies the synthetic ambient case when the operating list is empty. A real overload still fails when a range is held. Where both range and junction reviews are pending the expansion row identifies both.

## Review a pressure change in the workbench

Choose **Issues → Review pressure changes**. Each table belongs to one ordered pair of operating conditions. Selecting a run activates that expansion case and locates the run in 3D. The element report can then show the selected case alone. Condition IDs may include colons and percent signs.

- Read ΔP as To minus From. **Applied** shows the two pressures used in the solve. **Masked** shows the two input pressures and the single hydraulic pressure used on both sides. A shared pressure of zero is a reading.
- **SUS** identifies the matched sustained reference for S_E. Held uses each side's operating support state. Installed uses each side's installed state. A dash means the solver did not report a separate basis. The label cannot identify which individual supports opened.
- **S_L source** gives the actual condition and support basis used for the sustained contribution to S_A. Another condition outside the pair can govern. The adjacent S_L is in the selected stress units.
- Check the whole envelope as well. These per-pair ratios precede the equivalent-cycle adjustment. A run above the allowable shows **FAIL**. A smaller value on the pressure review remains **INCOMPLETE**. An unchanged run can still govern.

A four-condition browser regression uses IDs `A`, `B:C`, `A:B` and `C`. Previously both end pairs selected the same case. On the public two-span test, one pair is at 0.7% and the other at 112.8%. Opening the governing case, selecting its run and exporting the selected element table must all resolve to the same pair. The public [contact example](examples/pressure-contact.json) checks support bases, units, CSV and print.

Saved multi-condition results need one stress table per named condition. Missing or invalid pair values cannot supply zero stress, a zero allowance or zero hydraulic pressure. The full-precision ratio must agree with the reported S_E divided by S_A. A truncated or rounded record may require a fresh solve. A reported overload in a constituent case takes precedence over an older favorable summary. This cannot establish the authenticity of a file or recover a pressure field that was never saved.

From `web/`, run `npm run build` followed by `node --test --test-concurrency=1 tests/pressure-ranges.test.mjs tests/pressure-review-ui.test.mjs tests/verification.test.mjs`.

## Reusing a stress result after input changes

A list of IDs can still match after moving a node, changing an operating pressure or applying a different load. Public static stress solves now include separate fingerprints for the typed network and the effective stress options. The Rust stress audit compares both. A difference produces an outdated-result issue. An older result without a fingerprint remains readable and cannot be signed off. A previous failure remains a failure.

The regression uses two straight DN 150 Schedule 40 runs between anchors, with one free node in the middle. The original stress ratio is 0.294. Each edit below starts from the same original calculation and retains the IDs.

| Independent change | Old result audited after the edit | Fresh solve, maximum ratio |
| --- | --- | ---: |
| Condition pressure increased to 40 MPa | Incomplete | 1.551 |
| Vertical point load of −300 kN | Incomplete | 9.846 |
| Total length increased to 50 m | Incomplete | 5.022 |
| Pressure overridden at 40 MPa on both runs through the stress options | Incomplete | 1.551 |

The numbers are from synthetic regression tests. They demonstrate when a new solve is needed. They do not establish the accuracy of the pressure-cycle model.

Markdown, HTML and per-element checks receive the network and coupled evaluation. They withhold the tables if the network differs or its fingerprint is absent. Those interfaces do not receive an independent copy of the effective options. When auditing a coupled stress result directly, pass the same effective options that produced it, including hydraulic and thermal overrides.

The versioned FNV-1a fingerprints detect accidental edits. They include labels, ordered lists, obstacles and internal stress overrides. Reordering the model or changing serialization may require another solve. These fields do not protect the contents of the result against tampering. The [browser project record](RESULT_REVIEW_AND_RECOVERY.md#reopen-a-saved-calculation) separately covers the saved inputs, results and report.

## Reusing an evaluation in a Rust report

Pass the original network to `StressResult::ranges_verified_for` before relying on a multi-condition result. The Rust audit, element checks and Markdown and HTML reports use that check. It compares the ordered operating conditions with the model, requires one copy of each ordered pair and compares the run IDs of each table with the envelope and the network. Reordering entire pair rows or individual run rows is harmless. Swapping the two conditions inside a pair changes its meaning.

The regression starts with an otherwise signable single-condition calculation. Adding another condition to the model without recalculating used to leave the audit signable. That result now needs review. The tests also replace a pair with a duplicate, remove a run, disagree with the stored ratio and raise a constituent ratio above the envelope. A recorded failure still takes precedence over an incomplete range.

`ranges_verified()` alone only checks the supplied result. These range checks complement the network and options checks above. Always solve after editing. The numerical certificate applies to the calculation that produced it. No independent pressure-cycle validation is implied.

Run the Rust checks from the repository root.

```sh
cargo test -p piping-stress --test multi_condition
cargo test -p piping-stress --lib diagnostics::tests
cargo test -p piping-api --lib report::tests
cargo test -p piping-api --lib clauses::tests
```

## What was checked

The model has three runs of 1.2, 2.0 and 1.8 m in DN 150 Schedule 40, 80 and 120, anchored at both ends and installed at 20 °C. Bourdon elongation is on. Six conditions give 15 pairs.

| Condition | °C | Source of the pressures | E1, E2, E3 (MPa) | Anchor force change from BASE (kN) |
| --- | ---: | --- | --- | ---: |
| BASE | 60 | Nominal | 1, 1, 1 | 0 |
| HOT | 100 | Nominal, same pressures as BASE | 1, 1, 1 | +498.534114 |
| BOOST | 60 | Nominal | 3, 3, 3 | +13.642602 |
| LOCAL | 60 | Case data on E2 | 1, 2.5, 1 | +3.867244 |
| TRIM | 60 | Condition overrides on E1 and E3 | 1.579142, 1, 0.1 | 0 |
| LAYER | 60 | Override on E1 over case data over a nominal 4 MPa | 0.6, 2.2, 5 | +8.706505 |

Forces are operating reactions at N1, positive along +X on the pipe. The largest difference from the engine is 2.3 × 10⁻¹³ kN over all conditions.

- **Low stress does not clear a change.** From BASE to BOOST, LOCAL or TRIM the displacement stress range is zero on every run. All three stay on hold. TRIM is the hardest case because the anchor force does not change either, while the joint at N2 moves 7.2 µm.
- **Unchanged pair.** BASE to HOT is the only verified pair of the 15. Solved alone it passes the stress audit, the coupled check and the report. The guard therefore does not simply block everything.
- **Override order.** Condition override, then common override, then case data, then nominal pressure. A common value on E3 replaces every source except the TRIM override.
- **Reversed order.** Every From and To swaps, every change flips sign, and no hold is lost.
- **Size of the change.** One floating-point step above 1 MPa is held, with Bourdon elongation on or off.

### Coupled solves and reports

The coupled runs use a viscous fluid, so the flow is laminar and Hagen–Poiseuille gives shared pressures of 0.782363, 0.775755 and 0.766510 MPa. The hydraulic solver agrees within 10⁻⁴ Pa.

- The 14 held pairs contain 14 applied rows and 22 masked rows. Some pairs carry both kinds.
- From BASE to BOOST the coupled solve sees no pressure step. The closed form for the declared pressures gives 13.64 kN. The masked rows are the only sign of that difference.
- The Markdown report, HTML report and workbench table list the same 36 rows, signs and shared values. The workbench CSV has the same number of rows.
- The design check reads **INCOMPLETE** and no S_E row passes. Diameter optimization reports the design as not feasible.

### Limits visible in the table

These follow the documented pressure order and are pinned by tests.

- A common override on every run hides a declared step with no hold. Conditions at 1 and 3 MPa with `edgePressuresPa` at 1 MPa on all runs pass. The hydraulic default would hold the same pair.
- An applied row can show the opposite sign to the declared change. With 1 MPa declared in both conditions and an override of 0.9 MPa in the second, the coupled table shows a rise from 0.782 to 0.9 MPa. In the main model the BASE to LAYER force change is +8.71 kN with declared pressures and −0.47 kN with the shared ones. Both pairs are held.

## Reference calculation

[`reference.mjs`](../experimental/pressure-review/range-audit/reference.mjs) imports nothing from the product. Lamé's solution for a closed tube gives a free axial strain of (1 − 2ν)·p·Aᵢ/(E·Aₛ), where Aᵢ is the bore area and Aₛ the metal area. The thermal strain is α·ΔT. At fixed temperature, zero total elongation between the anchors gives the following force change.

ΔR = (1 − 2ν)·Σ(L·Aᵢ/Aₛ·Δp) / Σ(L/Aₛ)

The same equation gives the joint motions. Those match within 10⁻¹² m, and pair stresses within 10⁻⁷ MPa. The effective pressures were also written out by hand and compared with the resolver used to build the expected rows.

Pipe dimensions come from ASME B36.10M-2004. Schedule 120 replaced 160 in the model because the catalog lists 18.24 mm for DN 150 Schedule 160 against 18.26 mm in that edition.

## What this adds to earlier evidence

The [line regression](../crates/piping-stress/tests/multi_condition.rs) already checks the size of one uniform pressure step on two equal runs. The [contact](CORE_2_PRESSURE_CONTACT.md), [moving guide and two-rest](CORE_3_VALIDATION.md) references cover lift-off, friction and an elbow. This audit adds signed reactions with different sections and pressures by run, the full override order, a zero-reaction case, masked and applied rows in one pair, and agreement across the exported reports.

The following checks remain outside this audit.

- Contact, friction, bends, tees, valves or pumps
- Temperature-dependent materials, or axial-bending interaction (the solver reports a second-order caution on this stiff line)
- Pairs with different structural models
- B31.4 and B31.8 pass flags
- Clicks in the built workbench. The table and CSV functions run from source.
- Measured loads, fatigue, or the code reading of a pressure cycle

## Reproduce

Run from the repository root with Node 26 and the WebAssembly build in `web/src/wasm`. Rebuild the WASM module from this checkout before running the audit.

```sh
(cd web && npm run build:wasm)
node --test experimental/pressure-review/range-audit/audit.test.mjs
node experimental/pressure-review/range-audit/show.mjs
```

The tests run unconditionally. The comparison command prints the WASM SHA-256. To replay individual inputs, use the following commands. The first two must report an input error. The third must show an incomplete range.

```sh
cd experimental/pressure-review/range-audit
node show.mjs repro/duplicate-condition-ids.json
node show.mjs repro/unmatched-override-key.json
node show.mjs repro/range-hold-label.json
```

Seven tampered results (wrong sign, order, basis, flag, or missing rows) are also fed to the comparison, which must reject each one.
