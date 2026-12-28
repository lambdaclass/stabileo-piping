# HX-201 stiffness evidence

`readStiffnessEvidence()` converts load/deflection pairs into the spring inputs of the [flexible-base study](STATION_FLEXIBLE_BASES.md) and checks them against held-out pairs. The result stays on hold, has no verdict and approves nothing.

**No genuine HX-201 test data was found in this repository.** It has no vendor stiffness, load test or foundation test for the pumps, exchanger or steel bases. HX-201 is itself a synthetic station. The supplied example is invented.

## Use

In [Station studies](STATION_OPERATING_STUDIES.md#station-studies-in-the-workbench), select **Support stiffness → Example JSON** for the input format. With no file selected, **Run study** uses the same synthetic pairs. Selecting a file replaces them. If the file fails validation, the study stops. The CLI accepts the same input from the repository root.

```sh
node experimental/station-structure/flexible-bases.mjs --evidence docs/examples/industrial-station.stiffness.json --json
```

A fit must refer to the original station network and steel reference. The proposed seat geometry has a separate fingerprint. The fitted calculation uses a multiplier of one. Each active translational or rotational component is compared with the common signed range for its group. Equipment actions are pipe on equipment. Ground reactions on steel are reversed for the foundation check. A value beyond the range is reported as extrapolated. Unmeasured locations still need review even if the loads are within range.

```ts
import { readStiffnessEvidence } from "./station-stiffness.ts";
const review = readStiffnessEvidence(JSON.parse(text)); // throws with the reason
// Pass the original evidence document to flexibleBases({ evidence }) to preserve the audit trail.
```

The module has no dependencies and runs in the browser. Run its tests from `web/`:

```sh
node --test tests/station-stiffness.test.mjs
```

## Evidence file

`schema` is `hx201-stiffness-evidence/1`. Every field is required and unknown fields are rejected.

| Field | Content |
| --- | --- |
| `id`, `statement` | Identifier and a plain description of the evidence |
| `basis` | `"synthetic"` or `"measured"` |
| `scope` | `station: "HX-201"`, `axes: "plant"`, `networkSha256`, `frameSha256` |
| `units` | `force`: N, kN. `moment`: N·m, kN·m. `translation`: mm, m. `rotation`: mrad, rad |
| `method` | `loading: "single-component"`, `movementReference: "ground"`, `setup` |
| `sources[]` | `id`, `kind`, `title`, `revision`, `date`, `issuer`, `locator`, `calibration`, `sha256` |
| `steelBaseSampling` | Why the tested steel bases represent the others |
| `series[]` | `group`, `node`, `component`, `source`, `uncertainty: {load, movement}`, `fit`, `heldOut` |
| `fit`, `heldOut` | `run` and `pairs: [[load, movement], ...]` |

Measured evidence requires `kind: "test-report"`, a calibration reference and the report's SHA-256. Synthetic evidence requires `kind: "generated"`, with both of those null.

Load is the action on the support. Movement is at the same location, along or about the same plant axis, positive in the same direction and zeroed at no load. `fx`, `fy`, `fz` use force and translation. `mx`, `my`, `mz` use moment and rotation. Uncertainties use the same units as the pairs.

### Required coverage

| Group | Translation, all three axes | Rotation, all three axes |
| --- | --- | --- |
| `pump` | N4, N5, N6, N7 | N5, N7 |
| `exchanger` | N17, N46 | N17, N46 |
| `steelBase` | At least 2 of 47 base nodes | At least 2 of 47 base nodes |

## Checks

1. The fit run needs three different nonzero loads in each direction, and the held-out run needs two. The study's springs act both ways, so a test in one direction is incomplete.
2. Held-out loads must differ from the fit loads and lie inside their range. Run identifiers and run data cannot repeat anywhere in the file.
3. Each series gets a least-squares flexibility through zero, using only its fit run.
4. The adopted spring for a group is the inverse of the mean flexibility. It is one value for three axes because the study accepts only one.
5. The adopted spring, not the individual fit, must predict each held-out run.

| Quantity | Limit |
| --- | ---: |
| Largest fit residual / largest fit movement | 5% |
| Largest held-out residual / largest held-out movement | 10% |
| Any series stiffness against the adopted spring | 10% |
| Stiffness uncertainty from the stated reading errors | 10% |

The uncertainty is the first-order bound `Σ|F| / ΣF² × (δu / flexibility + δF)`. All four limits are workflow choices, not code requirements. They are fixed in the module so a file cannot relax them.

Any failure throws. Numerical rejections name the group, node, component and value. Real supports often differ between axes by more than 10%. Such evidence is rejected, and the remedy is a study with springs per axis, not a wider limit.

## Result

`schema` is `hx201-stiffness-review/1`. Values are in kN, kN·m, m and rad.

| Field | Content |
| --- | --- |
| `status`, `verdict` | Always `"hold"` and `null` |
| `stiffness` | `pump`, `exchanger`, `steelBase`, each with `translationKnM` and `rotationKnmRad` |
| `evidenceId`, `basis`, `synthetic`, `statement`, `scope`, `method`, `sources`, `steelBaseSampling` | The record behind the values |
| `groups[group].translation`, `.rotation` | `stiffness`, `lowest`, `highest`, `testedNodes`, `untestedNodes`, `checkedRange` |
| `series[]` | Own `stiffness`, `fitError`, `heldOutError`, `adoptedDifference`, `uncertaintyRatio`, runs, range and converted pairs |
| `limits`, `units`, `warnings` | Limits applied, output units and limitations |

Before relying on a study result, the caller must:

- compare `scope` hashes with the network and frame in use;
- compare every support action with `checkedRange`, the load range shared by all fit and held-out runs in the group;
- keep the study's `factor` at 1, since a multiplied spring no longer matches the evidence;
- show `synthetic` and `warnings`.

## Synthetic example

[industrial-station.stiffness.json](examples/industrial-station.stiffness.json) contains 42 invented series. They come from springs of 50,000, 20,000 and 50,000 kN/m, and 5,000 kN·m/rad, with fixed deviations of up to 3% per series and small deviations per reading. No physical test exists. Passing shows that the import works, not that the springs are right.

| Group | Translation (kN/m) | Rotation (kN·m/rad) | Checked force (kN) | Checked moment (kN·m) |
| --- | ---: | ---: | ---: | ---: |
| Pump | 49,941 | 4,998 | ±4.5 | ±1.8 |
| Exchanger | 20,058 | 4,974 | ±4.5 | ±3.6 |
| Steel base | 49,895 | 5,024 | ±18 | ±4.5 |

The largest fit error is 0.7%, held-out error 3.8%, difference from an adopted spring 3.3% and reading uncertainty 2.0%.

These springs were run once through the flexible-base study with both flexibilities active. It converged, and every pump, exchanger and steel-base action was inside the checked range. The largest exchanger moment was 2.80 kN·m at N46. The example's loads were chosen to cover these actions.

## Limits

- The reader records report identity, calibration and SHA-256 as declared. It does not open the reports or detect invented data labelled as measured.
- A wrong unit label within the accepted units can pass. Compare the resulting stiffness with the report.
- Coupling between axes and between connections is not checked. The two connections of one pump or exchanger share a body, which the study does not represent.
- Agreement at sampled steel bases does not prove the others. The sampling reason needs engineering review.
- Strength, uplift, sliding, settlement over time, temperature and dynamic stiffness are outside this check.
