# HX-201 hollow frame members: partial capacity screen

**Status: on hold. This is a diagnostic on synthetic inputs, not an approval or a code compliance check.** It covers M51 to M77, the 27 square hollow frame members. The [member screen](../experimental/station-structure/member-screen.mjs) gives these members only a gross stress.

```sh
node --test experimental/station-structure/rhs-screen.test.mjs
```

## Interface

`rhsScreen(frame, built, forces, material, strength)` in [rhs-screen.mjs](../experimental/station-structure/rhs-screen.mjs) takes the same arguments as `screen()`. It uses no WASM and changes none of its inputs.

| Field | Content |
| --- | --- |
| `results[]` | One row per member: `member`, `ratio`, `check`, `holds` |
| Peak location | `segment`, `end`, `actions` (signed, one actual end), `parts` (the four ratios) |
| Basis | `section`, `ends`, `lengthM`, `k`, `slenderness`, `properties`, `capacity` |
| `firstYield` | Separate elastic estimate: `stressMPa`, `ratio`, `segment`, `end`. Not part of `ratio` |
| `highest` | The row with the largest `ratio` |
| `over` | Member numbers with `ratio` above 1 |

Units are m, kN and kN·m unless the name says otherwise. Missing, repeated or incomplete forces, tubes that are not square, and walls that are not compact raise an error.

## Checks

The resistance formulas follow the text of [ANSI/AISC 360-16](https://enme.umd.edu/~ccfu/ref/a360-16-spec-and-commentary.pdf), read in a university copy. The 2022 edition was not checked.

| Quantity | Formula | Clause |
| --- | --- | --- |
| Tension yield | 0.9 Fy A | D2 |
| Flexural buckling | 0.9 Fcr A | E3 |
| Bending, each axis | 0.9 Fy Z | F7.1 |
| Shear | 0.9 × 0.6 Fy × 2 h t, h = b − 3t | G4 |
| Torsion | 0.9 × 0.6 Fy C, C = 2(b − t)²t − 4.5(4 − π)t³ | H3.1 |
| Combined | N/Nc + (My + Mz)/Mc + (V/Vc + T/Tc)² | H3-6 |

- The second check is V/Vc + T/Tc. The larger of the two checks is `ratio`.
- H3.2 permits neglecting torsion up to 20% of its resistance. This screen always includes it. The linear N and M terms are also never smaller than those of H1-1.
- V is |Vy| + |Vz|. This is conservative, since different walls carry each direction.
- Walls must satisfy flat width/t ≤ 1.12√(E/Fy), so local buckling does not reduce any resistance. Lateral-torsional buckling does not apply to square tubes.
- `firstYield` is √(σ² + 3τ²) from elastic bending, axial force, shear and torsion, with all peaks placed at one point. It has no resistance factor and does not include buckling.

## Assumptions

- **Strength.** Fy comes from the option file, 250 MPa. No grade is verified.
- **Wall.** The product standard is unknown, so resistances use 0.93 of the nominal wall, as B4.2 requires for some products. Outer corner radius 2t and inner radius t are assumed. The frame solve keeps the nominal sharp-corner section.
- **Length.** Brackets and rails use the full member length. Each post is drawn as two members, so both halves use the full 1.1 m. Mesh nodes brace nothing.
- **Effective length.** K is the larger of `columnK` and `otherK`, here 2, for every tube. The rails and posts connect only to the brackets, and nothing independent holds them against sway. K = 2 is an assumption, not a computed bound.
- **Actions.** Each check uses the six P-Δ actions at one segment end.

## Hand calculation: 80 × 80 × 6, KL = 2 × 1.1 m

Design wall t = 5.58 mm. Removing the corner fillets gives A = 1,580.9 mm², I = 1.42044 × 10⁶ mm⁴, Z = 43,319 mm³ and r = 29.975 mm.

- Tension: 0.9 × 250 × 1,580.9 = 355.70 kN
- KL/r = 73.39, Fe = π² × 200,000/73.39² = 366.45 MPa, Fcr = 0.658^(250/366.45) × 250 = 187.90 MPa, resistance 267.34 kN
- Bending: 0.9 × 250 × 43,319 = 9.747 kN·m
- Shear: h = 63.26 mm, 0.9 × 150 × 2 × 63.26 × 5.58 = 95.31 kN
- Torsion: C = 61,137 mm³, 0.9 × 150 × 61,137 = 8.253 kN·m

The tests repeat these values and compare the section properties with a numerical integration of the outline.

## Result for the proposed seats

Run `node experimental/station-structure/scenario.mjs --seats --json` with the built WASM module. The table covers the six cases before adding platform or lateral actions.

| Case | Pipe × | Steel × | Highest | Ratio | Largest first-yield stress (MPa) |
| --- | ---: | ---: | --- | ---: | ---: |
| OPE | 1 | 1 | M60 | 0.150 | 41.28 |
| SUS | 1 | 1 | M60 | 0.148 | 40.61 |
| OPE | 1.2 | 1.2 | M60 | 0.180 | 49.54 |
| SUS | 1.2 | 1.2 | M60 | 0.177 | 48.74 |
| OPE | 1.5 | 1.2 | M60 | 0.181 | 49.85 |
| SUS | 1.5 | 1.2 | M60 | 0.178 | 48.85 |

Bending of the bracket at its root governs these six cases. No member exceeds 1 in this set. Eight mesh divisions instead of four give the same ratios to 1e-5. The resistances include a 0.9 factor, but the load multipliers are illustrative trials, not design combinations. These low ratios therefore do not show that the platform is adequate.

## Not checked

- Verified platform loads, equipment weights, site wind and earthquake actions. The [separate platform and lateral trials](STATION_STEEL_SCENARIO.md#platform-comparison) use illustrative inputs. At 5 kPa live load M60 reaches 1.676 before bracing and 0.238 after bracing.
- Joints, welds, chord wall failure at tube connections, cross-section distortion and net section rupture.
- Points between segment ends, deflection, vibration, fatigue and corrosion.
- Initial imperfections and stiffness reduction in the frame solve.
- The eight 2.25 m members of the 45 × 45 × 4 section have KL/r = 271. A row gets a hold when it carries compression above KL/r = 200. The formulas still evaluate its buckling resistance.
