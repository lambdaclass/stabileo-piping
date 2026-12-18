# Core 7 | Nominal wall stress through a pressure cycle

`reviewPressureCycle` now follows the nominal pipe-wall stress at each equilibrated step of the [pressure history](CORE_6_PRESSURE.md). A step includes the current pressure, pressure elongation, temperature, gravity, prescribed movements and the forces from the current contact state and slip history. The two states at the same pressure on opposite legs can have different stresses.

**The B31.3 pressure-cycle gate stays closed.** This diagnostic gives neither a displacement stress check nor a fatigue or design verdict. `solveStress`, its support states and the rules for accepting a pressure-changing range are unchanged. The response has no `passed`, `verified` or allowable ratio.

For interactive playback, see [Industrial Viewer 10](INDUSTRIAL_VIEWER_10.md).

## Reproduce the spatial example

Use the [offset riser](examples/pressure-3d.json), LOW to HIGH, 16 steps per leg, two cycles. The file holds the network used by the following request. Run these commands from the repository root.

```sh
python3 - <<'PY'
import json
from pathlib import Path
network = json.loads(Path('docs/examples/pressure-3d.json').read_text())['network']
request = dict(command='reviewPressureCycle', network=network, fromCondition='LOW',
               toCondition='HIGH', stepsPerLeg=16, cycles=2)
Path('/tmp/pressure-riser.json').write_text(json.dumps(request))
PY
cargo run --locked --release -p piping-api --bin piping-cli -- --input /tmp/pressure-riser.json
cargo test --locked --release -p piping-stress --test pressure_cycle
```

The upper support N5 lifts and then comes back into contact. The maximum nominal range on E1 involves the initial loading. The governing pairs on E3 and E4 reach the last return. Comparing just the initial and first high-pressure states misses those pairs.

| Pipe | Governing steps | Element end | Wall | Local angle (degrees) | Nominal range (MPa) |
|---|---|---|---|---:|---:|
| E1 | 0 → 16 | 1 end | Inner | 257.686 | 84.556990 |
| E2 | 0 → 16 | 2 start | Inner | 77.686 | 84.556228 |
| E3 | 16 → 64 | 3 end | Inner | 180.000 | 84.554736 |
| E4 | 16 → 64 | 4 start | Inner | 275.569 | 84.553639 |

The last digits distinguish this regression at its chosen resolution. Nearly equal maxima can exchange order as the increments or numerical precision change.

## What the values mean

- `steps[i].motions` gives each network `nodeId` and its absolute displacement vector `displacementM` in metres along global XYZ. The vector for a corner removed by bend trimming follows the actual arc midpoint. Contact `relativeM` still subtracts the support movement.
- `steps[i].stresses` gives the largest nominal `vonMisesMpa` among the modeled element ends on each eligible `edgeId` at that step.
- `stressRanges` gives the largest `rangeMpa` on each eligible pipe. It compares every pair of stored steps at one common material point. The pair `fromStep`, `toStep` indexes the requested history, starting at zero. Its value is the equivalent stress of the **change of tensor**. Taking the difference of the scalar peak values discards the direction and location of the stresses.
- `involvesInitialState` is true when the reported pair starts at step 0. The first equilibrium applies the full starting load with zero prior slip. It may never recur. The maximum spans the entire recorded history, including startup and pairs across different cycles. Even a pair entirely after startup gives no evidence of cyclic stabilization by itself.
- Both outputs identify the solver `elementId`, its `end` (start or end), the governing `surface` (inner or outer) and the circumferential `angleDeg` from local +Y towards +Z. The unit vector `radialDirection` points from the centreline to that wall point in global XYZ. Each element uses its ordered chord as local +X. The engine projects global +Z into the section for local +Z, switching to global +X as the reference when the absolute vertical component of the chord unit vector exceeds 0.999. Local +Y is local +Z crossed with local +X. Compare the global vector near this switch, where small changes in orientation can shift the local angle abruptly. Bend chords have their own local frames. A zero bending resultant uses angle zero. Either opposite bending extreme governs for zero mechanical axial load.

The solver reassembles the pressure-dependent stiffness at each step. Before comparing actions, the [wall calculation](../crates/piping-stress/src/pressure_cycle/stress.rs) checks member identity, nominal section, ordered end coordinates and default axes. Pumps, valves, entered rigid masses and the artificial rigid lengths inside a tee are excluded. Inconsistent layouts, missing results or invalid stresses withhold the entire stress history and ranges with a warning. Contact results remain available. If M members and S samples would require more than 8,000,000 end comparisons, M × S × (S − 1), the calculation omits only the ranges with a warning. An empty result signifies unavailable data.

## Mechanics

Use consistent force and length units. Let a and b denote the bore and outer radii, A the metal area, I the second moment, J = 2I, r the radius under review and p the internal gauge pressure. For local y = r cos θ and z = r sin θ the circular closed-end cylinder has

```text
C = p a² / (b² − a²)                  D = C b² / r²
σr = C − D                            σθ = C + D
σx = C + N/A + (Mz y − My z)/I        |τxθ| = |Mx| r/J
```

N is the tension-positive mechanical axial resultant. M uses the engine's negative-face convention at both stations. C in the axial component represents the end thrust pπa² divided by the metal area. The frame already responds to free pressure elongation and retains any restraint reaction in N. Adding the thrust twice would produce a spurious axial term.

For a range replace **each signed** action and p by its later value minus its earlier value before finding the critical point. The common C cancels from the differences of normal stresses. The equivalent stress squared after maximizing over angle is

```text
(|N|/A + r hypot(My, Mz)/I)² + 3 D² + 3 (Mx r/J)²
```

The controlling radial direction in the local YZ plane is parallel to (Mz, −My), reversed for negative N. The squared expression is convex in positive r since it adds a square of an affine function, a positive multiple of 1/r⁴ and a positive multiple of r². Its maximum through the nominal wall therefore occurs at the bore or exterior. This result applies to the stated nominal cylinder model.

## Independent checks and limitations

The [spatial reference](../crates/piping-stress/tests/data/pressure_3d.py) determines support loads by virtual work and separate contact-state enumeration. The [wall regression](../crates/piping-stress/tests/pressure_cycle/nominal.rs) takes those independent loads, cuts the riser at both ends of each member and sums downstream forces and moments including the weight at each centroid. It reconstructs the three signed normal stresses and the torsional shear directly. It subtracts the two tensors at the same wall point and evaluates the equivalent stress from the pairwise normal differences and shear.

The reference and production share the initial zero slip, the penalty stiffness model and the last sampled free position used at reseating. Agreement tests the implementation under these assumptions. It leaves the contact idealization and the physical instant of reclosure unvalidated.

Across both starting orders, two cycles and 8 or 16 increments per leg, the check covers 784 per-pipe stress maxima and 16 governing ranges. The reported location and step pair must attain the independently calculated maximum within 10⁻⁸ MPa. For each of the 16 governing pairs the regression also samples 21 radii and 1,440 equally spaced azimuths at the reported end, independently of the predicted angle or wall. The sampled maximum must reach the reported value within 3 parts per million and cannot exceed it by more than 10⁻⁸ MPa. A second check applies constant torque to the horizontal cantilever. It governs at the outside in the absolute stress, cancels in the tensor difference and leaves an inside-wall range. A rigid-only example checks that the contact history survives without a fabricated stress.

The physical comparison covers a straight pipe and a spatial frame with ideal rigid corners. A positive effective corrosion allowance at line or section level triggers a warning that nominal wall results omit the allowance. The cylinder approximation excludes fitting stress concentrations, cross-section distortion, transverse shear, external pressure, corrosion loss and wall tolerance. Beam end recovery can miss extrema between stations. Saved steps can miss changes between increments. Refine both as needed. Independent checks of curved fittings under lift-off, the code classification of pressure cycling and its full stress and fatigue criteria remain open.
