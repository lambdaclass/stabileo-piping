# Receiving static support loads in Stabileo

This note records what was checked about the static load records that Piping writes with `supportLoadSheet` and `exportStabileoLoads`, against Stabileo commit `31d33fe708`. The transient side is in [CORE_RECEIVER_PROBE.md](CORE_RECEIVER_PROBE.md).

On the public pump example with synthetic steel, the receiver parsed the merged file, cut the beams and solved all five cases. The 75 reaction vectors from the Stabileo WASM matched the native control component by component. This is a check of the file and calculation path. The interactive Stabileo editor, real seat geometry and project combinations remain to be checked.

## Run the probe

Run it from the repository root with `../stabileo` checked out beside it.

```sh
node experimental/structure-exchange/static-receiver.mjs
node --test experimental/structure-exchange/{static-receiver,web-receiver}.test.mjs
node experimental/structure-exchange/web-receiver.mjs
node experimental/structure-exchange/web-receiver.mjs --wasm
```

It needs the built Piping WASM in `web/src/wasm`, the Rust toolchain Stabileo pins and its crates in the local cargo cache. It builds offline and takes about 35 s. It copies `engine/src` and the manifest to a temporary directory, adds one binary that calls `solve_3d`, and deletes the copy afterwards. Nothing in `../stabileo` is written. `--keep` retains the copy and `--stabileo DIR` points elsewhere.

The web probe also needs Piping's installed web dependencies and a compatible Stabileo web dependency tree, including Svelte, Three, polygon-clipping and robust-predicates. Set `STABILEO_WEB_MODULES` to its absolute `node_modules` path if it is outside the receiver. The probe also recognizes the sibling `../stabileo-piping/web/node_modules`. It bundles the receiver sources in memory, with empty locale overlays. The optional `--wasm` additionally builds the receiver's engine from the temporary copy. Install the Rust `wasm32-unknown-unknown` target and the wasm-bindgen CLI version in its lockfile. Set `WASM_BINDGEN` to the executable if needed. The fast web tests exercise parsing and assembly. Run the CLI with `--wasm` for the full comparison.

- Exit 0 means every observation below still holds.
- Exit 1 means something changed. The `changed` list names the observation.
- Exit 2 means the probe could not run. The test file skips in that case.

## Fixture

The pipe is the public `pump-to-vessel` example, condition `OPE1`, with 11 supports. The structure is synthetic: one fixed-base stub per support, written by the probe. It is placed with a 90° rotation about Z and a translation of (10, 5, 0) m, and attached with a tolerance of 100 mm. The supports cycle through three targets.

| Target | Supports | Offset from the pipe support | Record written |
| --- | ---: | --- | --- |
| Model node at the support | 4 | none | `nodal3d` |
| Inside a beam, 0.4 m from its end | 4 | beam axis 20 mm to one side | `pointOnElement3d`, `frame="global"` |
| Model node near the support | 3 | (30, 20, −40) mm | `nodal3d` |

Piping wrote 33 `nodal3d` and 20 `pointOnElement3d` records in five cases: Do, De, Dt, Af and Ff. The reference cases OPE and SUS are not exported. Two rows whose six components are all zero are omitted.

## What was executed

| Step | Code that ran | Whose code |
| --- | --- | --- |
| Sheet and export | `supportLoadSheet`, `exportStabileoLoads` through the WASM | Piping |
| Reading the merged file | `codeToModel` | Stabileo web sources |
| Member cuts and solver input | `buildSolverInput3D` and `serializeInput3D` | Stabileo web sources |
| Static solve | native `solve_3d` and the typed WASM via `initSolver` and `solve3D` | Stabileo |
| Independent record mapping and equilibrium | separate reader, beam cuts and vector sums in `static-receiver.mjs` | the probe |

In a separate browser check, the Piping workbench downloaded the same merged file byte for byte. The receiver web functions ran in Node. The harness selects the records for each case before building the input. It checks names, types, action categories and the shared dead-load alternatives group for Do and De. There are four beam cuts in each case. The signed loads on the resulting nodes agreed with rotation and eccentricity calculated from the sheet within 6e-16 per component. The real web assembly and the independent reader produced identical native reactions. The WASM solve repeated that agreement for all six components at each of 15 nodes per case.

## Controls

All values are in kN and kN·m about the global origin of the structure. The largest component of a single support wrench about the origin is 4212, which sets the scale for the tolerances.

1. **Each record against the sheet.** For every case and support the probe computes the wrench about the origin from the sheet alone: it rotates force and moment, places the support and adds r × F. It compares that with the wrench of the record taken from where the record acts in the structure. The largest difference is 9.1e-13.
2. **The offset couple.** The largest couple of an offset is 19.7 kN·m. Leaving it out fails the same comparison by 19.7 kN·m, so the control would catch a missing or doubled arm.
3. **Six-component equilibrium in the engine.** The sum of the sheet's wrenches plus the sum of the engine's reactions, both about the origin, is below 6.4e-12 in every component of every case.

| Case | Net force on the structure (kN) | Net moment about the origin (kN·m) | Largest residual |
| --- | --- | --- | ---: |
| Do | (0, 0, −23.674) | (−320.532, 212.281, 0) | 1.7e-13 |
| De | (0, 0, −15.814) | (−213.381, 142.131, 0) | 1.1e-13 |
| Dt | (0, 0, −24.370) | (−330.020, 218.493, 0) | 1.1e-13 |
| Af | 0 | 0 | 6.4e-12 |
| Ff | 0 | 0 | 2.4e-14 |

4. **A tampered load.** Adding 1 kN to one load leaves a residual of (0, 0, −1, −5, 10, 0), so the equilibrium check is able to fail.

The per-support check can detect errors that cancel in the global balance. Negative controls change the category, alternatives group, load sign, frame, cut position and individual moments.

## Why the receiving path matters

The engine refuses an unsplit member point load that includes a moment. The tested web path splits that member at the load and applies all six components to the new node. This step matters for the offset seats in this example.

## Scope still open

- Open or paste the model in the interactive Stabileo editor and exercise case selection and combinations.
- Check fragment placement separately. These solves used the merged model with all seats assigned.
- Confirm axes, units, eccentricities, material properties and load combinations against the actual structure. The harness uses one consistent system of kN, m and kN·m.
- Verify member forces, displacements and capacity against an independent reference. Equilibrium and agreement across two builds of one engine cannot establish these quantities.
