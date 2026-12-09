# Known issues

Last updated: 2026-12-09, at the merge of `feat/upstream-engine` into `main`.

These defects were found by an independent audit and then reproduced one by one against the code (most of them through `piping-cli`). Until each one is fixed, **a `passed: true`, `PASS` or `certified: true` from the affected paths must not be trusted**. Each fix lands with a regression test that fails before it, and the entry is then removed from this list.

## Verdicts that can claim a pass that is not there

None known: every entry found by the audit has been fixed with a regression test.

## Results that are wrong but not reported as a pass

- Support contact: a friction rest can cycle between stuck-closed and lifted in the fixed-point contact iteration (seen at the tee rests of manifold router designs). It is now reported as not converged, so those designs come out infeasible; resolving it needs a better contact algorithm (active set with an exact Coulomb projection, or incremental loading).
- Spring hanger preset in the web editor: `design_spring_hangers` now writes the preset (`cold_load_kn`) into the sized model and the solver applies it, but `web/src/types.ts` and `web/src/engine.ts` keep only `rate_kn_m` when they read and write a spring, so a sized model that goes through the web editor is re-solved without preset and its springs again hold only what their stiffness picks up.
- Multiple operating conditions in `evaluate_coupled` (`piping-optimize/src/coupled.rs`): hydraulics is solved once, and `solve_thermal` keeps the thermal result of a single condition (the one with the hottest surface); both are passed to `solve_stress` as `StressOptions::edge_pressures_pa` / `edge_temperatures_c`, which `compile_network` applies to every condition. All conditions are then analysed at the same per-edge pressure and temperature, so the displacement ranges between them come out zero and a cold condition is checked hot. Fixing it needs per-condition overrides in `StressOptions` and one thermal solve per condition.
- Multiple operating conditions, still open in `solve_stress`: the allowable S_A of a range between two conditions uses f at the larger of their two cycle counts; the equivalent-cycle combination of B31.3 §302.3.5(d) is not implemented. The B31.4 / B31.8 pipeline checks are still enveloped condition by condition, without ranges between conditions.
- ASCE 7: at grade, 7-22 divides by R_μ = 1.3; `direction_xy` is not normalized; oblique wind uses sin θ.
- B31.4 restrained lines omit torsion; B31.8 §833.8(b) does not separate cold and hot T.
- API 610: Annex F takes the flange midpoint as the pump centre.
- Response spectrum returns displacements and base shear only (no member forces, stresses or missing mass).
- Interop: DN 750 cannot be imported with the default schedule; CAESAR II import forces A106 Gr B.

## Not defects

These were claimed by the audit and found false: the B31.3 cycle factor `f = 6.0·N^-0.2` is current; `Storage::step` near the air-vessel pole is bounded and converges; the web UI does not render Lean theorem names.
