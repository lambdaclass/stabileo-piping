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
