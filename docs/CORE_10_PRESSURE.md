# Core 10 | Separating lift-off from bearing load

On the [two-elbow riser](examples/pressure-bend.json), matching the sampled transitions at the upper seat N5 leaves a significant reaction difference at the lower seat N2. The pressure-cycle design check remains open. These are numerical comparisons with shared assumptions. No plant measurements were available.

## Two independent pressure grids per model

The [bend study](VIEWER_12_BENDS.md) now replays the prescribed rotations from zero slip on a second pressure grid. For an even number of increments per leg of at least four, the second grid has half as many increments. The comparison pairs the same leg, cycle, pressure, node, gap and normal. The output `bendOpeningStudy.stepSensitivity` contains maximum differences for normal force, friction vector and seat-relative motion, plus classification changes and the first differing sample. The existing top-level comparison still describes the base model. Missing comparisons are omitted with a warning. Only runs with prescribed rotations incur the extra replay.

With 46.677356 µrad/MPa at each elbow, two round trips and 16 increments per leg, the 8-increment replay has 33 shared samples. No state changes appear at the shared samples, yet the maximum normal difference is 0.01030 kN and the maximum motion difference is 0.00494 mm. An agreement on a sampled grid gives no bound on behavior between samples.

The first lift-off interval in the base run goes from 6.025 to 6.51875 MPa. In the rotation study it goes from 3.0625 to 3.55625 MPa. The latter first closes on the descending interval from 3.55625 to 3.0625 MPa. The viewer keeps both endpoints in traversal order, including on the second excursion.

## Separate the inputs to the contact calculation

[Replay script](../crates/piping-stress/tests/data/pressure_split.py) · [Frozen inputs](../crates/piping-stress/tests/data/pressure_split.json) · [Numerical controls](../crates/piping-stress/tests/data/test_pressure_split.py)

At each sample, the two seat motions equal the free motion under gravity plus the free pressure response plus the six-by-six compliance times the reactions. Start with the [beam virtual-work reference](CORE_9_PRESSURE.md) and the rotation from an isolated elbow. Replace one or more inputs with values from the assembled quadratic solid (Q2). Each replay has its own friction memory. All use the same contact enumerator. The mixed runs are sensitivity experiments and reuse parts of the target.

- **P** replaces the entire free pressure field, including axial extension and the rotation contribution.
- **G** replaces free displacement under gravity. **C** replaces the seat compliance. The beam versions depend on pressure through bend flexibility, while Q2 is linear with a fixed compliance.
- **K** replaces the contact penalty based on chord lengths with that based on the curved centreline length.
- **PGCK** is the full solid reference. The script compares it with the earlier frozen Q2 histories. The beam reference with rotation is checked against the earlier virtual-work history.

The table uses the 2,304-element Q2 reference, radius 228.6 mm, 16 increments per leg, two round trips and 130 seat samples. The normal column retains the sign of the largest absolute difference, candidate minus Q2. Motion is the largest absolute component difference at a shared seat and step. Each column finds its own maximum.

| Inputs | Normal difference at N2 (kN) | Motion (µm) | Different seat states |
| --- | ---: | ---: | ---: |
| Beam with prescribed rotation | +0.219402 | 21.652 | 0 |
| P | +0.219949 | 15.812 | 0 |
| G | +0.497307 | 43.741 | 4 |
| C | −0.261229 | 38.316 | 0 |
| K | +0.219402 | 21.652 | 0 |
| G and C together | −0.012861 | 7.272 | 0 |
| Beam with rotation and transverse shear | −0.065306 | 25.707 | 0 |

Changing the pressure field alone leaves the N2 discrepancy. Replacing the gravity response and compliance together reduces it below 0.018 kN across the four meshes and both grids tested. The individual substitutions move the results in opposite directions. The experiment cannot assign independent percentages of the discrepancy to each input.

A separate trial adds transverse shear work to every beam segment. With thin-ring tangential stress proportional to the cosine of the circumferential angle, the mean square stress is twice the square of the average shear force per area. The resulting shear area is A/2. This lowers the reaction discrepancy but increases the motion discrepancy on the fine nominal mesh. At 32 increments it predicts lift and reseating at steps 14 and 51 instead of 13 and 52. This trial stays out of the production solver. Independent measurements at both seats are still needed.

## Compare a pressure export with independent readings

Use **Export JSON** in the pressure review. The [comparison tool](../experimental/pressure-review/compare.py) runs with the Python standard library. Keep the original JSON unchanged. The first command generates one row per sample and face.

```sh
python3 -B experimental/pressure-review/compare.py pressure-cycle.json --template > readings.csv
# Fill in observations before running the comparison.
python3 -B experimental/pressure-review/compare.py pressure-cycle.json --readings readings.csv > differences.csv
python3 -B experimental/pressure-review/test_compare.py
```

Preserve the first seven columns exactly. Match observed gauge pressure in Pa, step, cycle, leg and contact. Enter `observed_pa` and at least one of `normal_kn` (compressive force on the pipe, positive) and `opening_mm` (nonnegative separation from the seat). Leave missing readings blank. Preserve measured zeros. Keep the source of measurements, calibration and mapping to node and face with the run. The snapshot digest binds the template to the exported bytes, including formatting. It does not authenticate observations.

Pressure pairing is exact by default. An explicitly supplied `--pressure-tolerance-pa` allows a documented pairing tolerance. The tool rejects unmatched, repeated or incomplete observations before writing differences. It reports signed predicted minus observed values without interpolation, fitting or a verdict. A sparse file only covers the samples supplied.

For a numerical exercise, the finest [CalculiX reference](../crates/piping-stress/tests/data/ccx_cycle.json) has 4,608 elements. Pair contacts in order N2, N5. Convert pressure from kPa to Pa and opening from positive seat-relative Z motion in m to mm. With the same nominal two-cycle run, the maximum absolute N5 opening difference drops from 0.128700 mm to 0.004379 mm with the supplied rotation. The maximum absolute N2 normal difference remains 0.224977 kN. These values use CalculiX, a different reference from the Q2 table above.

## Reproduce the split

Run from the repository root. Frozen response replay needs NumPy. Regeneration also needs SciPy and the existing Q2 solver.

```sh
cargo test --release --locked -p piping-stress --test pressure_cycle
cargo test --release --locked -p piping-api --test bend_opening
cd crates/piping-stress/tests/data
python3 -B test_pressure_split.py
python3 -B pressure_split.py --steps 16
python3 -B pressure_split.py --steps 32
OPENBLAS_NUM_THREADS=1 VECLIB_MAXIMUM_THREADS=1 python3 -B pressure_split.py --solve > /tmp/pressure_split.json
```

The four response sets use 1,440 elements at radii 160, 228.6 and 350 mm, plus 2,304 elements at 228.6 mm. No fitted pressure correction, fatigue rating or approval rule is installed.

## Core 10.1 | Why the lower reaction changes

Once N5 lifts, its three reaction components vanish. The lower seat remains in contact. Write the vertical row of the elastic response as

    (Czz + 1/kn) N2 = −(gz + p dz + Czx Tx + Czy Ty)

Here C is the local compliance at N2, g the free gravity displacement, d the free displacement per unit pressure and T the tangential reaction at N2. Pressure and tangential contributions to that row are negligible on this inlet. The angle imposed on the downstream elbows cannot directly change this balance when N5 is open. This explains why the peak N2 discrepancy persists even after correcting the sampled lift and reseat steps.

At the first 8 MPa sample the penalty adds 0.001778 µm/kN. The beam and wall solutions give different values for **both** terms in the gravity-to-compliance ratio.

| Model | Gravity at N2, µm | Czz, µm/kN | N2 reaction, kN |
| --- | ---: | ---: | ---: |
| Beam with rotation | −45.42831 | 17.78160 | 2.55454 |
| Beam with rotation and transverse shear | −49.66514 | 21.39225 | 2.32145 |
| Harmonic wall, order 6, 24 elements per bend | −49.41791 | 21.19863 | 2.33099 |
| CalculiX, 4,608 elements | — | — | 2.32956 |

The shear experiment explains much of the difference when the upper seat is open. It still moves a contact transition on the finer pressure grid. While N5 carries load the omitted cross-seat terms must be restored. A constant offset to the N2 reaction would give a different error on that part of the path.

### Wall discretization

The [harmonic wall solver](../crates/piping-stress/tests/data/harmonic_riser.py) builds the geometry and stiffness from scratch. It uses the prescribed dimensions and elastic properties. No recorded forces, rotations or compliance matrices enter the solve. There are 144 quadratic axial elements, three stations across the thickness and 13 real angular functions per Cartesian component (constant plus six sine and cosine pairs). Clamping the inlet leaves 33,696 free coefficients. The interpolation also represents the geometry and rigid rotations. Three Gauss points in each polynomial direction and 28 equally spaced angles integrate the elastic energy for order six.

A banded positive-definite solve handles six unit ring loads, gravity and pressure. The pressure acts on the bore and includes closed-end thrust. Ring loads and displacements use the same inner and outer surface averages. Tests check the pressure wrench, rigid motion, constant strain, reciprocal compliance and positive definiteness. The [test suite](../crates/piping-stress/tests/data/test_harmonic_riser.py) includes an under-resolved first harmonic as a negative control.

All differences below are maximum absolute differences from the frozen 4,608-element CalculiX history at matched samples. The normal column covers both seats. The opening column uses positive separation at N5. State mismatches count both seats and all 65 samples.

| Elements per bend | Angular order | Normal, N | Opening, µm | State mismatches |
| ---: | ---: | ---: | ---: | ---: |
| 12 | 1 | 147.938 | 54.988 | 13 |
| 12 | 3 | 29.851 | 8.249 | 4 |
| 12 | 6 | 6.441 | 0.174 | 0 |
| 24 | 6 | 1.603 | 0.034 | 0 |
| 32 | 6 | 0.824 | 0.041 | 0 |
| 48 | 6 | 0.292 | 0.052 | 0 |

At 24 elements per bend, the largest N2 normal difference is at step 6. The largest N5 opening difference is at step 25. Further axial refinement reduces force differences while the opening difference rises slightly. The reference has its own discretization error. The order-six model also recovers the four Q2 transition indices at radii 160, 228.6 and 350 mm for both 16 and 32 increments per leg.

The three elastic calculations **share the same Coulomb enumerator** for this comparison. The experiment checks the effect of the elastic response, with fixed linear material, small displacements, one thickness layer and averaged seat motion. It supplies neither an independent friction validation nor physical measurements, local contact stresses or a design rating. The workbench displays the stored comparison only on the matching example. The production beam model and stress checks are unchanged.

### Reproduce the comparison

Use Python 3 with NumPy and SciPy. Run from the repository root. The first command runs the controls. The second emits the complete experimental history. The third regenerates the bundled benchmark. The last command accepts the matching pressure JSON export and writes two CSVs into a new directory for use with the [reference panel](VIEWER_12_BENDS.md#compare-readings).

```sh
export OPENBLAS_NUM_THREADS=1 VECLIB_MAXIMUM_THREADS=1
python3 -B crates/piping-stress/tests/data/test_harmonic_riser.py
python3 -B crates/piping-stress/tests/data/harmonic_riser.py --axial 24 --order 6 --steps 16 > /tmp/harmonic.json
python3 -B experimental/pressure-review/riser.py --fixture > /tmp/pressure-riser.json
python3 -B experimental/pressure-review/riser.py pressure-cycle.json riser-readings
```

The compact web fixture stores the original wire network and one row per step. Each row starts with pressure in Pa, then N2 force and opening and N5 force and opening for CalculiX, followed by the same four values for the harmonic wall. Units are kN and mm. The separate CSV generator checks the exported base response against the frozen beam history because that export lacks the input network. Confirm the original model before using those files.
