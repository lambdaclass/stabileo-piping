# Comparing assumptions against historical CAESAR II exports

23 December 2026 · Engineering review required

These are local replays of previously exported files. No new CAESAR II run was available. The trials help locate differences between models. They cannot establish what was built or whether a design complies with a code.

## Run the public example

1. Open **Analysis → Commercial benchmark**. Select the synthetic [reducer input](examples/commercial-review/DEMO_REDUCER_INPUT.XML) and [output](examples/commercial-review/DEMO_OUTPUT.XML).
2. Choose **Reported reducers** and supply the [metric report](examples/commercial-review/DEMO_REDUCERS.txt). Confirm the revision, then select **Compare XML**.
3. Select case 3 and **SIF**. The maximum absolute difference increases from 0.606 to 0.811 across seven common runs. All reference values are invented. This example checks that an unfavorable result stays visible.
4. Download the printable report or JSON. Both identify the trial, file fingerprints, common locations and peaks. JSON also includes the input dimensions and individual trial results. Run **As imported** with both checkboxes cleared for every base row.

Changing the fitting mode or any file clears the revision confirmation. Changing either checkbox clears the previous comparison. No project edits are made. Keep exports private when the source files are private.

## Interpreting the comparison

Each trial uses the original input and output again. Peaks use the same case, quantity, directed endpoints and reference vector. A changed reference counts as one unmatched location on each side. A missing comparison has no peak. The largest differences may come from different locations. Vector errors use the norm of the signed differences. All figures below are maxima of absolute differences.

### C · What the junction evidence supports

The [independent tee study](CAESAR_TEE_EVIDENCE.md) found unit factors and rigid rotation closure in the loaded directions at both junctions. The browser requires an explicit zero intersection count, no declared SIF records and unit EXP factors covering the three original legs at each candidate. It does not check the independent rotation evidence automatically. Review that evidence before choosing **Plain undeclared tees**. Reducers remain active.

| Quantity | As imported | Plain trial | Common locations |
|---|---:|---:|---:|
| L3 translation, mm | 19.800 | 1.649 | 25 |
| L8 translation, mm | 11.491 | 1.413 | 25 |
| L8 expansion stress, MPa | 75.576 | 0.943 | 19 |

The default still treats undeclared ordinary tees as fabricated tees. Neither a smaller difference nor the XML count identifies the physical joint.

### D · Information missing from the input XML

| Fitting treatment | L21 expansion, MPa | L40 expansion, MPa | L2 translation, mm |
|---|---:|---:|---:|
| As imported | 100.785 | 85.700 | 2.381 |
| Four reducer candidates inferred from dimensions | 41.390 | 39.331 | 1.599 |
| Four reducers with reported dimensions | 23.101 | 20.410 | 1.590 |
| Reported reducers and four run outlets | 3.960 | 5.019 | 1.590 |

Each expansion comparison covers the same 83 runs and each translation comparison covers the same 104 locations. In L21 the translation difference increased from 1.031 to 1.086 mm. In A, inferring reducers increased the L5 expansion difference from 1.747 to 24.239 MPa. There is no automatic selection.

**Reported reducers** reads one contiguous metric CAESAR II REDUCER REPORT table. It checks directed pairs, candidate geometry, both diameters and the starting wall. The far wall applies to the fitting only. The calculation uses the reported cone angle, small-end radius and length. It recomputes intensification factors and ignores printed factor values. Rows with user flags or unsupported units are rejected. The TXT must come from the same revision. Its fingerprint records the file supplied and cannot verify its origin.

**Reported reducers + 2.6 run outlets** also reads metric outlet blocks. Each requires a corresponding XML type 5 on two matching collinear pipe ends. The trial uses the larger calculated bending factor in both planes because orientation is unknown. It adds no branch or stiffness. Outlet data remain unverified. Confirm the plane, attachment geometry and reducer walls with the source model before drawing conclusions.

### E · Contact recovered, large rotation unresolved

The [original contact replay](CAESAR_CONTACT.md) isolated a friction mismatch of 2.78 × 10⁻⁶ kN against a 1.19 × 10⁻⁶ kN limit at gap 33. The [corrected solver](CONTACT_REFINEMENT.md) repeats the full check at the original tolerance. Full movement still produces an 80.31° linear rotation in the bilinear trial. Keep that condition outside acceptance.

### F · Two different sources of sensitivity

With friction retained, the bilinear stop trial lowers the L9 expansion difference from 33.487 to 21.580 MPa. Adding the inferred reducer gives 19.354 MPa across the same 192 runs. Inference alone increases it to 34.433 MPa. The L2 translation peak stays at 10.804 mm across 318 locations. Removing friction raises it to 159.052 mm. Review the [paired friction study](CAESAR_FRICTION.md) for support forces, slip assumptions and the remaining fitting discrepancy. The two-slope trial omits unloading history.
