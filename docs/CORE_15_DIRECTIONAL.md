# Core 15 · Directional flexibility of inclined tees

The ordinary stress calculation uses the three principal rotational
stiffnesses of each B31J tee with a defined branch plane. An inclined
branch with a restrained outlet can redistribute load to a different
pipe or support. In the [DN80 example](CORE_15_RESTRAINED_TEE.md), using
the directional law raises the peak expansion ratio from 99.593% to
100.354% relative to the former all-axis in-plane approximation.

`solveStress` and `generateReport` apply the directional law automatically.
The optional `reviewTeeDirection` command keeps the former approximation
in the `base` column for comparison. Its `directional` column uses the
ordinary frame calculation at the selected structural inputs. Running the
comparison leaves the model and project limits unchanged.

## Run the comparison

In **Results → Code trace**, open **Compare directional flexibility**.
Choose one operating condition, enter the fallback corrosion allowance
in mm and select **Compare**. Expand the reaction table to see the
actions of the supports on the pipe in global coordinates. **Study JSON**
exports the result and identifies the selected condition and input model.

The command accepts a network, an optional `conditionId` and an optional
`options.corrosionAllowanceM` in metres. The allowance defaults to zero.
A section or line allowance takes precedence. With several operating
conditions the selected ID must be unique. A network with no operating
conditions uses `DEFAULT` at installation temperature and zero pressure.

The following Node command generates an input for the CLI. Run it from
the repository root after building `piping-cli`.

```sh
cargo build --locked -p piping-api --bin piping-cli
node --input-type=module <<'JS' | target/debug/piping-cli
import { restrainedTee } from './experimental/code-trace/restrained-tee-reference.mjs';
const network = restrainedTee(80, 'up', 0, 'vertical', 'pin');
console.log(JSON.stringify({
  command: 'reviewTeeDirection', network, conditionId: 'PUSH',
  options: { corrosionAllowanceM: 0.001 },
}));
JS
```

Both columns use the same structural inputs, including gravity, pressure,
temperature, specified loads and prescribed movements. The separate
workbench report can use coupled hydraulic and thermal results, a
different allowance, and an envelope of several operating conditions.
Compare the two study columns directly. A crossing refers to the ratio
of expansion stress to its allowable reaching the opposite side of 1.
The project may impose a lower limit.

## Calculation

The [frame compiler](../crates/piping-stress/src/compiler.rs) forms a
matrix R with three unit rows. They are the tee plane normal, the
cross product of that normal with the branch axis, and the branch axis.
The diagonal entries of K are the in-plane, out-of-plane and torsional
stiffnesses in kN·m/rad.

For an inclined tee, the compiler attaches a dependent node to each
side of the coincident connector. The dependent nodes share the physical
translations. Three linear multipoint constraints per node set their
rotations to Rθ, where θ is the rotation of the physical node. Eliminating
those coordinates assembles Rᵀ K R on the difference between branch and
run rotations. There are no extra independent motions or external loads.
The rigid length, translation penalty and member action recovery stay the
same. Aligned connectors use a permutation of K directly.

This assembly runs before the sustained and operating solves. It also
applies inside contact iterations, installed and held support states,
frictionless repeats and operating ranges. The normal stress output
lists inclined joints with resolved directions in `directionalTeeNodes`.
It omits the field when that list is empty. A missing plane still gives
an approximation warning. The engine may also emit its general warning
about anisotropic connector axes. The coincident spring here uses a fixed
axis convention and the constraint equations orient the rotations.

The [comparison](../crates/piping-stress/src/tee_direction.rs) repeats
SUS and OPE with each inclined connector's diagonal set to the in-plane
stiffness in all three directions. It checks the directional solve by
projecting the physical relative rotation, multiplying by K and comparing
the result with the constraint moments at both ends on all three axes.
The tolerance is 10⁻⁶ kN·m. It also checks the frame residual and force
balance including elastic support reactions for both models.
For each force component the allowed mismatch in kN is 10⁻⁶ times the
larger of 1 and the sum of the absolute applied resultant and absolute
support reactions. A failed check returns an error.

## Evidence

The [WASM test](../experimental/code-trace/directional-tee.test.mjs)
compares both columns to an independent
[virtual-work calculation](../experimental/code-trace/restrained-tee-reference.mjs).
It uses all 54 inclined cases of the restrained tee benchmark with
1 mm corrosion allowance. Eight member direction permutations per
case give 432 comparisons. Every comparison checks all three runs and
both six-component support reactions for SUS and OPE. An additional
control releases the tip support. In this statically determinate tree,
the anchor reaction and member stresses stay the same under both laws.
A before-and-after call to `solveStress` also checks that running the
study leaves the ordinary solution intact and its directional column
matches the production stresses and reactions.

| Quantity | Largest absolute difference | Test tolerance |
| --- | ---: | ---: |
| Force component, kN | 1.86 × 10⁻⁷ | 10⁻⁶ |
| Moment component, kN·m | 1.62 × 10⁻⁷ | 10⁻⁶ |
| Sustained, expansion or allowable stress, MPa | 1.09 × 10⁻⁶ | 10⁻⁵ |
| Expansion ratio | 3.57 × 10⁻⁹ | 10⁻⁷ |
| Connector law residual, kN·m | 1.02 × 10⁻¹⁰ | 10⁻⁶ |

The maxima are rounded up. The last row measures internal equilibrium.
The other rows compare the frame solution with the independent calculation.
The optimized WASM tested had SHA-256
`958b0f85671915ece54f32928e7cf0ab55dfe75311c4d60ecfdae50ef5c7d08b`.

Three of the 54 configurations changed sides of the expansion threshold
in all eight permutations.

| Branch | Load | End restraint | Base | Directional |
| --- | --- | --- | ---: | ---: |
| DN65 upward | Vertical | Translation and rotation springs | 99.700% | 100.224% |
| DN80 upward | Vertical | Translation springs, free rotation | 99.593% | 100.354% |
| DN80 downward | Combined | Anchor | 103.487% | 91.185% |

The [native frame test](../crates/piping-stress/tests/tee_direction.rs)
also exercises two interacting tees. It replaces the one-sided support
at N35 in the [tutorial network](examples/tee-comparison.json) with an
anchor. It rotates the entire model and its prescribed movements about
the vertical axis through three different angles. Stresses and rotated
reactions must agree with the aligned frame where the linear solver
implements the three stiffnesses directly. A second test uses a frictional
rest at N35, two operating temperatures and the frictionless repeat.
It checks the vertical support reactions and operating stress ranges
against the same installation rotated about the vertical axis. A third
test removes the vertical hanger and tilts the anchored frame until every
principal axis has three nonzero global components. The incremental
translations and rotations must follow the same rotation as the pipe.

```sh
cargo test --locked -p piping-stress --test tee_direction
cargo test --locked -p piping-api --lib describe_tools
(cd web && npm run build:wasm)
node --test experimental/code-trace/directional-tee.test.mjs
```

## Limits

- The one-to-twelve inclined connector limit and linear support restriction
  apply only to the comparison. The production stress solve retains its
  existing support and load case options.
  The comparison rejects contact, friction, one-way restraints, bilinear stops,
  unverified junction geometry and ambiguous operating conditions.
- The comparison ratios apply only to the selected condition. There is
  no cross-condition sustained stress floor, operating range envelope,
  hydraulic solve, thermal profile solve or certification.
- Both columns share the same beam idealization, flexibility
  factors, stress indices and stress recovery conventions.
- The tests cover synthetic frames and selected loads near a threshold.
  They establish numerical agreement for those cases. They provide no
  experimental validation of tee shell behavior or estimate of how
  often the approximation changes an engineering decision.
