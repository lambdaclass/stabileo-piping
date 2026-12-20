# Core 12 · Element code trace

Open **Results → Code trace** on a solved network. Select a run before opening the panel, or use **Peak stress** to find the largest unrounded stress utilization reported by the coupled solver. The peak button ranks stress ratios. Pressure checks can fail independently. **Locate** focuses the run in the model.

Each run lists the pressure, sustained and expansion checks returned by [the report engine](../crates/piping-api/src/clauses.rs). Select a row to inspect its case or range, support state when recorded, equation, intensification factors and source, and full citation. The initial detail is the highest numerical ratio among that run's checks. A pressure row can report dimensions or pressure, depending on the calculation. The unit shown on that row applies to both the computed and allowable values.

## Reading the evidence

- **Row decisions** come from the engine. A null decision remains incomplete even when utilization is low. Missing values remain absent. The citation flag records whether the engine authors checked that reference against the text. It grants no approval. A network may still fail its project limits or need a separate **Stress audit**.
- **SIF provenance** describes the factor reported at edge level. An undeclared tee uses the engine default. The details retain any operating or installed support labels and the sustained stress credited by the engine in the expansion allowable.
- **Loads** are identified through the engine's case or range label, declared condition pressures and temperatures, and stress input temperatures when available. Coupled hydraulic pressures can differ from declared pressures. The member card identifies the exact local inputs retained by each longitudinal stress check. Use **Diagrams** to inspect other stations independently.
- **Scope** covers the coupled report. The separate occasional and hydrotest tools have their own trace (next section). Equipment checks and local wall contact studies remain outside this trace. Open the notes for the solver certificate, import warnings and other checks.

## Signed actions at the governing end

The worker requests `constraints.stressOptions.recordEndActions = true`. The option is off by default. With no declared operating conditions, both reports identify the ambient case as `DEFAULT`, matching the solver. The checker records each winner in the same comparison that selects the stress ratio. For equal sustained ratios, the report and the trace both prefer the overall governing condition if it shares the maximum. Otherwise the first condition attaining that maximum in solve order wins. The selected support state, friction case and condition stay together. A different member or end can govern each row on the same run. The highest utilization can also differ from the largest stress when allowable values vary.

**Trace JSON** includes `result.slEnd` and `result.seEnd` per run, when available. The solver member ID, start/end flag and solver node ID identify a station in this calculation. Generated bend stations and rigid lengths can have their own IDs. Do not interpret those IDs as plant tags or compare solver IDs across different meshes. The pressure row has no member-end action. Older data without recorded actions displays an unavailable notice.

- **Sustained** shows signed local N in kN (positive in tension) and torsion, My and Mz in kN·m. The formula adds `pressureThrustKn` to N once before taking the absolute value. The area and modulus account for the allowances used by the calculation.
- **Expansion** shows the local difference OPE − SUS with the selected support state. A single-condition check multiplies the resulting stress by `stressScale`. For paired conditions the recorded vector is the scaled displacement action of `conditionId` minus the scaled action of `subtractConditionId`, in the order used by the solver. Each side already includes its own modulus correction, so the final stress multiplier equals one. The indices and nominal section are those used at this station.
- **Indices** are the four multipliers used for axial action, in-plane bending, out-of-plane bending and torsion. For expansion, the optional `inPlaneYz` gives the local direction used for the bending projection. The separate edge SIF line reports maxima over the edge. The JSON keeps area in m² and section modulus in m³, while the card converts them to mm² and mm³.
- **Scope** covers the inputs used for these stress numerators. Shears, complete before-and-after action vectors, global force directions and separate code checks are outside the card. An incomplete verification stays incomplete even when all these quantities are available.

## Occasional and hydrotest trace

[`code-trace-load.ts`](../web/src/code-trace-load.ts) traces the results of **Analysis → Occasional / Hydro** without recomputing them. Each block lists the case, its inputs with units and origin, one row per check with computed value, allowable value, unit (MPa), ratio and limit, and then the missing data, the solver warnings and the limits.

- **Occasional** (§302.3.6) has one row per run: `S_L + S_occ ≤ k·S_h` with the solver's `S_L` and `S_occ`. The k factor and case name come from the solver. The solver does not return the acceleration, so the trace labels it as `caller` when the UI supplies it and reports it as missing otherwise. A k other than 1.33 is marked as a user factor. When `verified` is false, a ratio above one still records an overload. Other decisions stay incomplete.
- **Hydrotest** (§345) has two rows per run: longitudinal `S_L,hydro ≤ 0.90·S_y`, a conservative project limit that is not a B31.3 clause, and hoop `P_T·D/(2·t_min) ≤ S_y` (§345.2.1(a)). The JSON repeats the combined edge flag on both rows. It cannot decide either check in isolation. P_T is shown in bar(g). Its origin is `solver (recommended §345.4.2)` or `user`, according to `recommendedPressureUsed`.
- **Provenance** comes from the solver. The standard, edition, clause, scope and exclusions are taken from the `provenance` field of the solver result. When it is absent, the trace reports it as missing and does not fill it from the web code.

The table shows up to 500 rows per tool, sorted by utilization. **Trace JSON** exports all rows from both tools, the model fingerprint, pending SIF nodes, the solver version and its warnings. These are the individual solver results. Check the pending SIF list and the workbench verdict before using them. Changing an acceleration or the test pressure clears both traces until the next run.

`node --test tests/code-trace-load.test.mjs` runs both commands through WASM on the pump example. It checks each row against the raw payload, the withheld decisions when a result is unverified, the reporting of missing values and the P_T origin.

## Reproduction

A worker repeats the normal coupled solve through `generateReport` using the workbench constraints. It checks run IDs and compares calculated edge stresses, allowables, governing ratios, wall checks and temperature applicability against the displayed results. Nonconvergence, ambiguous IDs or disagreement with those displayed quantities withhold the trace. A change of model invalidates the panel.

**Trace JSON** exports all rows, the selected run ID, envelope results, per-condition inputs, constraints, solver version, warnings, certificate and the SHA-256 fingerprint of the workbench network snapshot. Retain the original model separately. The file can include project names and case labels.

From `web/` with WASM and Chromium installed, run

```sh
npm run build
node --test tests/code-trace*.test.mjs
```

From the repository root run `cargo test --locked -p piping-stress --test trace_ends` to reconstruct both stress numerators in a two-condition riser with friction envelope, and compare all other JSON values with a run using default recording settings.

The pump example checks every row against the WASM report and reconstructs both stress numerators from the recorded inputs. A heated straight pipe restrained at both ends checks the sign of the axial action in both orientations. The two-pressure riser exercises an unverified expansion range. The browser checks selection, evidence, export and invalidation.
