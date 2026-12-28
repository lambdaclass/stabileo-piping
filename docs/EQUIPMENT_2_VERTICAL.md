# Equipment 2.0 | Vertical in-line pump loads

Open **Results → Pump loads → Vertical in-line…** to review a single simultaneous pair of pipe-on-pump loads. Use **Load example** for a synthetic exercise. This manual dialog is independent of the selected pump and network. Edits clear the result and disable export until the next calculation. JSON export includes the input, the review with its provenance and an `exampleDerived` flag that stays true after editing an example.

The separate command is `reviewVerticalPump`. Its scope comes from API 610, 12th edition, §6.5, Table 5, Figure 21 and Annex F.2. Only use this review for a confirmed OH3 or OH6 steel or alloy-steel casing with two opposing horizontal side nozzles. Suspended pumps, offsets, other orientations and vendor-specific limits remain outside this tool. The existing horizontal check continues to leave explicitly vertical shafts unevaluated.

## Edit a pump installation

Select a pump in **Properties → Shaft and nozzles…**. The installation editor uses plant coordinates in metres even when the review tables display English units. Each face can use the pump DN or an explicit nozzle DN. The editor flags differences from connected sizes. Confirm these sizes from the equipment drawing. A deliberate mismatch can represent a real transition.

Choose automatic geometry, an explicit horizontal direction (any finite nonzero XY vector) or a vertical shaft. The centre can be automatic or given as three coordinates. Existing tilted or invalid directions require a supported direction before committing an edit. Selecting vertical leaves the horizontal API 610 review unevaluated. Changing the shaft setting does not move or rotate the piping.

For vertical equipment, **Store vertical in-line equipment details** keeps family, support arrangement and steel casing in the project. These declarations are optional. They do not change the modeled restraints or assign an equipment weight. **Apply and solve** commits the changes together. Undo restores the previous inputs. The project carries the declaration on the pump edge. The web app removes it from the calculation request and restores it by pump ID and oriented flange IDs. Structural geometry and nozzle sizes remain solver inputs.

On reopening, the separate model review offers the saved values and asks for confirmation of the current faces. An incompatible saved support arrangement must be reviewed again. Editing the review dialog only changes that review. No previous face confirmation, result or authorization is part of the stored declaration.

The [installation regression](../web/tests/pump-installation.test.mjs) covers a public cooling-water model, project and calculation inputs, undo, redo, a worker-based worksheet edit, save and reopen, and relocation along the line between the flanges.

## Review simultaneous model pairs

With a solved model, select an explicitly vertical pump in **Results → Pump loads** and open **Review model pairs…**. Check the node numbers, nozzle DNs and suction direction. Confirm the family, support arrangement, casing and flange assumptions, then choose **Review all pairs**. The review opens on the largest component ratio. Select another row with its condition button to inspect both signed vectors. A change in any declaration clears all ratios and disables export. The horizontal panel remains **NOT EVALUATED**. Its first case shows the loads of one case only.

The model path requires two distinct flange nodes on one horizontal line, a declared vertical shaft and a single straight pipe pointing away from each flange. When a pump centre is supplied its projection must lie on the segment between the flanges. The axis and centre do not prove that the two nodes are physical nozzle faces. The operator must confirm that interpretation. Nozzle DN comes from the explicit nozzle value or the pump DN. A disagreement between the pipe and the fallback size requires an explicit nozzle DN.

The current model workflow covers anchored or flexible casing connections. An anchor calls for confirmation of foundation anchoring. Two flexible connections also permit confirmation of unanchored supports. For a piping-only installation, use the manual review with independently established loads including the equipment weight, drive and eccentricity. A pipe-sized rigid element does not establish these data.

The [schedule](NOZZLE_SCHEDULE.md) supplies simultaneous pipe-on-equipment vectors in plant XYZ. Both faces use the same pump, condition, OPE or SUS, support state and friction variant. The list must agree with the pump case inventory. Missing or ambiguous loads, a nonconverged solve and an initial-stiffness screen withhold the batch. Operating loads include reporting modulus and cold-spring scaling. The review does not use component envelopes, negate flange support reactions or add a transport moment.

**Export all pairs · JSON** records the network SHA-256, pump and face identities, azimuth, units, force direction, selected row and every full-precision input and result. The network hash covers the serialized network only. The separate review file records the declarations used for this calculation. The result always has `reviewOnly: true` and `signOff: false`. It covers static operating and sustained pairs only.

## Input and axes

Enter both force vectors in kN and both moments at the nozzle faces in kN·m, in **plant XYZ**, even when the workbench displays English units. Take the two ends from the same load combination. A component envelope can combine loads from different instants or conditions and is unsuitable here. Repeat the review for every relevant pair.

Pump +Z is up. Define +Y as the outward suction direction, using an azimuth in [0°, 360°) from plant +X toward plant +Y. Pump +X is Y × Z. The diagram shows the local YZ plane. The outlet points along −Y. A positive axial reading is tension, so it equals local Fy on suction and −Fy on discharge. The two nozzle moments already refer to their respective faces. The review applies no additional lever arm.

```json
{
  "command": "reviewVerticalPump",
  "input": {
    "family": "OH3",
    "mounting": "pipingOnly",
    "steelCasing": true,
    "suctionAzimuthDeg": 90,
    "suction": {"dn": 100, "forceKn": [-1.8, -4.2, 1.1], "momentKnm": [0.2, -1.6, 1.3]},
    "discharge": {"dn": 80, "forceKn": [1.2, -2.1, 0.4], "momentKnm": [2.2, 0.35, 0.1]}
  }
}
```

## Reading the output

Each reading includes the transformed loads and six absolute component ratios in Fx, Fy, Fz, Mx, My, Mz order against the **single** side-nozzle limits. The highest ratio across both nozzles divided by the mounting multiplier gives `maxComponentRatio`. The table column follows the existing horizontal check's size convention. DN at or below 50 uses the first column. Intermediate sizes use the next smaller column. The output reports that column as `table5Dn`. Only catalog sizes up to DN 400 are supported.

| Declared support | Component comparison | If exceeded |
|---|---|---|
| `anchored` | 1× Table 5 | `aboveLimit` |
| `unanchored` | 2× side limits, subject to confirmation | `aboveLimit` |
| `pipingOnly` | 2× side limits, subject to confirmation | Review both stresses under F.2 |

The first route is `table5` when all components fit the single limits. The optional double limits yield `doubleTable5` only where the mounting allows them. For piping-only support the calculation also reports principal stresses for both nozzles using F.6–F.8 and catalog Schedule 40 dimensions at the actual nozzle DN. These stresses govern this review only above the double limits. Both must be strictly below 41 MPa for `purchaserReview`. Otherwise the result is `abovePrincipalLimit`. Decisions use unrounded values. The direction of axial load matters even when both nozzles have the same global Fy.

The example gives suction in compression at −4.2 kN and discharge in tension at +2.1 kN. The principal stresses are 31.362 and 80.096 MPa. Reducing discharge Mx to 0.6 kN·m leaves both below the threshold and still requires purchaser approval. No route approves the model, modifies a pump or replaces a vendor check.

## Verification

The [stress test](../crates/piping-stress/src/api610/vertical.rs) reproduces the two principal stresses of Annex F example 2A within 0.06 MPa using the example's rounded sections. The command uses the catalog dimensions, which differ slightly. [API tests](../crates/piping-api/tests/vertical_pump.rs) cover rotated loads, opposite signs, exact component boundaries, mounting, unsupported inputs, table selection and tensile loads just above and below 41 MPa. The [browser tests](../web/tests/vertical-pump.test.mjs) exercise the example, edits, invalidation, JSON and isolation from the network. A second case enters an OH6 pair by hand while the open model contains no pumps.

```sh
cargo test --locked -p piping-stress --lib api610
cargo test --locked -p piping-api --test vertical_pump
cd web
npm run build:wasm && npm run build
node --test tests/vertical-pump.test.mjs tests/pump-review.test.mjs
```

The [independent traction calculation and randomized WASM tests](../web/tests/vertical-pump-validation.test.mjs) exercise F.4 examples 2A and 2B and 2,048 simultaneous pairs. Run `node --test tests/vertical-pump-validation.test.mjs` in `web` after the WASM build. See the [results and tolerances](CORE_11_VALIDATION.md#dynamics-and-equipment).

## Cross-checks on public and synthetic models

The [browser regression](../web/tests/vertical-model-ui.test.mjs) adapts the public P-101 cooling water example. A declared OH3 steel pump with anchored connections has six simultaneous pairs at two temperatures. The only ratio above 1 is HOT sustained with the operating supports held (1.02928). The installed sustained state gives 0.27594. This is an invented test load.

The [cut-pipe control](../web/tests/vertical-model-oracle.mjs) removes the pump, solves the suction and discharge runs separately for both conditions and compares all 72 signed components with the exported inputs. It reuses the coupled pressure, temperature and reporting modulus data and the same structural solver. The [free-flange tests](../web/tests/free-nozzles.test.mjs) exercise weight, leverage, torsion, hot compression, rotations and edge reversal against statics. They check the modeled element weight only.

```sh
cd web
node --test --test-concurrency=1 tests/vertical-*.test.mjs tests/free-nozzles.test.mjs tests/nozzle-schedule.test.mjs tests/pump-review.test.mjs
```

Full installation validation still needs independent equipment data, actual supports, vendor limits and purchaser review where applicable.

## Inspect a horizontal split casing

Open [Cooling water · P-101 to HX-201](examples/cooling-water-p101.json) and select E18. Choose **Shaft and nozzles…** in Properties. Check **Double suction · horizontal split casing**, apply and use **Inspect casing**. The equipment label and both flange positions remain tied to the model. The casing, guard and motor fit the same solid and technical viewing modes as other pumps.

The sketch requires an explicit horizontal shaft, a centre between the two faces and a single pipe extending outward from each face. Both pipes must lie on the line between the two faces, perpendicular to the shaft. In this example suction is N19 and discharge is N20. The two sides of the impeller are internal. The model still has one suction connection and one discharge connection. The twin-pump example has a different layout and is ineligible.

If the connection layout changes later, or a solve lacks a matching nozzle frame, the inspector indicates a generic casing. Review the installation or clear the drawing selection. Undo, redo and project JSON preserve the choice. The check uses a relative geometric tolerance of 1e−8 solely for display.

Changing this drawing alone leaves the calculation inputs, loads, pump curve, nozzle checks and report unchanged. The split joint, casing, bearings, guard, driver and baseplate are schematic. Use manufacturer drawings for clearances, mounting dimensions and fabrication. Changing the shaft, centre or DN in the same editor changes the engineering model.
