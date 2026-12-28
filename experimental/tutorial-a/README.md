# Inverse checks for the eleven Tutorial A differences

Only the tracked public test `crates/piping-stress/tests/caesar_tutorial_a.rs`,
`crates/piping-stress/tests/tee_comparison.rs`, the Tutorial A section of
`docs/CAESAR_COMPARISON.md`, `docs/CORE_4_TEE_COMPARISON.md` and the corresponding
public tables in §5.22 of `docs/VV_MANUAL.md` supply the numerical inputs and
model assumptions. No commercial model, solver output file or rerun is needed.

Run from this directory using Python 3 with its standard library.

```sh
python3 -B tutorial_a_inverse.py
python3 -B -m unittest -v test_tutorial_a_inverse.py
```

## What the printed stresses require

All observations are assumed rounded to the nearest last digit shown in
the local public transcription. This gives closed decimal intervals of
±0.5 lb for forces, ±0.05 ft-lb for moments and ±0.05 psi for stresses.
Each candidate's nominal dimensions and the 2 ft arm are fixed in the
forward calculations. Closed intervals retain both rounding boundaries.
The calculated in-plane value 2.12531 is a fixed sensitivity input.

At the N10 end of E1, subtract installed SUS from OPE at N5, then transport
the moment through the 2 ft Y offset. Both states include weight. The local
moment magnitude ranges in ft-lb are [4916.4, 4920.6] in plane, [8563.7,
8567.9] out of plane, and [2956.3, 2956.5] in torsion. Apply the historical
expression already documented in CORE_4_TEE_COMPARISON, with nominal Z, no
axial stress in the range, and unit torsional factor. Eliminating Z before
solving for the out-of-plane factor gives

```text
R = Sb |Mt| / sqrt(SE² − Sb²)
io = sqrt(R² − (ii Mi)²) / |Mo|
```

- Using the printed in-plane factor 1.996 gives **2.32514–2.32933** for io.
  This admits 2.328. Swapping the two bending axes requires 2.87959–2.89179.
- Even using the B31J run in-plane value 2.12531 in this historical
  expression would require 2.28717–2.29117 for io. The value 1.000 is excluded
  without assuming either catalog dimension. This checks one printed endpoint
  only. It does not infer the branch factors or re-evaluate the B31J envelope.

## Two section checks

At N10, eliminating bending instead gives Z = 12 |Mt| / sqrt(SE² − Sb²),
or 16.800796–16.813956 in³. At the straight N40 anchor in CASE 4, the line
runs along Z. Its bending moments and printed bending stress alone imply
Z_corroded = 12 hypot(Mx,My) / Sb, or 15.341835–15.343924 in³. The latter
uses neither the tee factors nor the expansion expression.

| Observable | 8.625 × 0.322 in | 219.1 × 8.18 mm |
|---|---:|---:|
| Nominal Z in³ | 16.809099 | 16.815341 |
| Historical ii, io at full precision, rounded for display | 1.996, 2.328 | 1.996, 2.328 |
| N10 CASE 5 Sb possible from printed actions, psi | 15860.312–15869.216 | 15854.076–15862.976 |
| N10 CASE 5 SE at printed centers, psi | 16004.538 | 15998.251 |
| N40 Z at 0.0313 in corrosion, in³ | 15.343034 | 15.348954 |
| N40 CASE 4 Sb at printed centers, psi | 1392.586 | 1392.049 |

The fixed inch inputs admit both N10 printed stresses simultaneously and
reproduce N40 Sb of 1392.6 psi at display precision. At the exact millimetre values, the modulus
exceeds the N10 upper bound only slightly. Adding 0.1 psi uncertainty in
SE alone removes that particular exclusion. At N40 the modulus for exactly 219.1 × 8.18 mm remains above the
inferred interval even allowing ±0.00005 in uncertainty in the corrosion
deduction. N40 torsion cannot distinguish these candidates.

## What rounding can hide

- With the historical factors calculated at full precision, the exact
  millimetre dimensions give a maximum bending stress of 15862.976 psi
  at N10. The printed interval starts at 15865.05 psi. Using the displayed
  factors 1.996 and 2.328 instead raises the maximum to 15866.253 psi and
  restores the bending overlap. To also reach the printed SE interval
  would require at least 15865.173 psi in bending, just 0.023 psi above
  the printed upper bound. This is sensitive to printing precision.
- 8.625 × 0.322 in converts to 219.075 × 8.1788 mm. Both numbers lie
  inside the display intervals [219.05, 219.15] and [8.175, 8.185] mm.
  If 219.1 × 8.18 mm are rounded display values, the same physical pipe
  can satisfy both labels. Neither endpoint establishes the catalog units.

These are consistency tests conditional on the local transcriptions,
definitions and rounding assumptions. The two exact nominal pairs change the
reconstruction by 6.29 psi using identical printed loads. It cannot explain
the default 4490 psi discrepancy. Five repeated factor pairs and a single
printed stress do not supply eleven independent confirmations. A matched rerun
would need the exact OD, wall, corrosion, effective moduli, unrounded local
actions, tee orientation and factor definitions, load combination and support
state for the governing local station. Keep the original 11 comparisons.
