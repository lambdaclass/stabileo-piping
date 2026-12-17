# Core 4.0 | Welding tees in CAESAR II Tutorial A

**Diagnostic comparison only.** This tool explains how the tee definition and the sustained support state affect a published result. It leaves the design check, optimization, load reports and their approval criteria unchanged.

## Reproduce the comparison

1. Open [tee-comparison.json](examples/tee-comparison.json) in the live web workbench. The example is a stress model with no hydraulic boundary. The workbench opens Issues with hydraulic results and coupled reports disabled.
2. Select **T1P1** and **Compare tees**. For a network with hydraulics use **Issues → Structural review → Welding tees**. Review the condition explicitly. The analysis uses the current network, including its section overrides, and the default stress options.
3. Choose **psi** and select the stress basis. The two SIF columns for each method always describe the tee end. Click the leg identifier to locate it in the model.
4. Inspect the solver notes, especially the lift-off at support 35. The CSV and JSON contain all three stress bases in MPa regardless of the display units. The JSON also contains local end moment changes, section moduli, warnings and a fingerprint of the solved network. These files carry no design verdict.

From the repository root, run

```sh
cargo run --release --locked -p piping-api --bin piping-cli -- --input docs/examples/tee-comparison.json
cargo test --release --locked -p piping-stress --test tee_comparison
```

The API command is `compareWeldingTees`. Supply a network and a unique `conditionId`. There is no historical switch in `solveStress`. The example reconstructs the [existing Tutorial A fixture](../crates/piping-stress/tests/caesar_tutorial_a.rs) in SI. Its line corrosion allowance, two welding tee declarations and E16 single-flange override are carried by the network. The reference values come from the printed example in the CAESAR II Applications Guide 15.1. No commercial executable or project file was used.

## What the numbers mean

The printed CASE 5 value at N10 on E1 is **16,004.9 psi**. Only the rigid tee reconstruction below is the historical comparison. The other rows show what changes when the assumptions change.

| Workbench basis | Stress location and support state | Sᴇ (psi) | Difference from print |
|---|---|---:|---:|
| B31J-2017 | Governing range anywhere on E1, operating supports held in SUS on this example | 11,514.9 | −28.05% |
| Appendix D · Tutorial A | E1 end at N10, rigid tees, installed SUS | 16,206.9 | +1.26% |
| Appendix D · Flexible tees | Same local historical expression on B31J frame actions, installed SUS | 16,250.2 | +1.53% |

The last two rows isolate a **43.3 psi** shift from the change in tee flexibility. The first row also changes the stress expression, factors and selection of the governing range. Subtracting it from the second row cannot isolate a single cause. The [earlier anchor-based reconstruction](CAESAR_COMPARISON.md#tutorial-a) uses the rounded printed factors and therefore gives slightly different values.

### Historical calculation

For the two run legs use the same nominal outside diameter D and wall T. Compute the mean radius r = (D − T) / 2 and apply the following factors to every leg of the welding tee, including the reduced branch.

- h = 3.1 T / r
- Out-of-plane factor iₒ = max(1, 0.9 / h^(2/3))
- In-plane factor iᵢ = 0.75 iₒ + 0.25

For D = 219.1 mm and T = 8.18 mm, h = 0.24045136. The computed factors are 1.99563036 and 2.32750714. Both round to the printed 1.996 and 2.328. Full precision matters because the out-of-plane difference is 0.00049286 against a tolerance of 0.0005.

For a run end subtract the installed SUS member moments from OPE at that same end. Project bending onto the tee plane normal and its transverse perpendicular to obtain Mᵢ and Mₒ. With nominal section modulus Z and torsion Mₜ, the diagnostic reports

```text
Sb = hypot(iᵢ Mᵢ, iₒ Mₒ) / Z
SE = hypot(Sb, Mₜ / Z)
```

Moments in kN·m divided by Z in m³ give kPa. Divide by 1,000 for MPa. This specific reconstruction excludes axial stress and uses a torsion factor of one. Reduced-branch effective section checks, legacy allowables, other fittings and full historical code compliance are outside its scope. Branch stresses on the historical basis stay blank. The tool requires declared welding tees with equal run sections and excludes bilinear stops, conflicting joints, unverified junction geometry and nonconverged contact.

### Audit trail

The [regression tests](../crates/piping-stress/tests/tee_comparison.rs) cover two factors on each of E1, E2, E4, E5 and E18 and the E1 range at N10. **All 11 historical values are within the existing limits** of 0.0005 absolute for each factor and 3% relative for the range. E13 is shown for completeness. Its other end has a flanged bend, so using its edge maximum as a tee factor would mix two fittings. The tests also turn the model in plan, reverse E1 and change the run wall.

The original suite still records **196 of 207** within tolerance and retains both known disagreements. Its quantities include internal consistency checks and reconstructions. The 11 diagnostic comparisons use a different basis and are tracked separately. Neither set establishes equivalence to a current CAESAR II installation.

## Next independent check

For a matched rerun, retain the CAESAR II version, piping code edition, tee sketches, flexibility and SIF settings, component dimensions, corrosion basis, flanged elbows, spring preload, prescribed movements and contact settings. Export the unrounded factors and local end actions at N10 and N25 for OPE and each SUS state, plus the restraint status at N35, local axis convention, governing station, expansion case definition and unit system. Compare the same endpoints and support states before evaluating edge envelopes. Keep the original reference and tolerances alongside any new run.
