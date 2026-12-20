# Equipment 2.0 | Vertical in-line pump loads

Open **Results → Pump loads → Vertical in-line…** to review a single simultaneous pair of pipe-on-pump loads. Use **Load example** for a synthetic exercise. The dialog is independent of the selected pump and network. Edits clear the result and disable export until the next calculation. JSON export includes the input, the review with its provenance and an `exampleDerived` flag that stays true after editing an example.

The separate command is `reviewVerticalPump`. Its scope comes from API 610, 12th edition, §6.5, Table 5, Figure 21 and Annex F.2. Only use this review for a confirmed OH3 or OH6 steel or alloy-steel casing with two opposing horizontal side nozzles. Suspended pumps, offsets, other orientations and vendor-specific limits remain outside this tool. The existing horizontal check continues to leave explicitly vertical shafts unevaluated.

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

The remaining work is to preserve simultaneous loads per network condition, record the equipment and support declarations with the model and compare a complete installation against independent vendor data.
