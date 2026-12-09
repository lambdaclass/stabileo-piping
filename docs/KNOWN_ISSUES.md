# Known issues

Last updated: 2026-12-09, at the merge of `feat/upstream-engine` into `main`.

These defects were found by an independent audit and then reproduced one by one against the code (most of them through `piping-cli`). Until each one is fixed, **a `passed: true`, `PASS` or `certified: true` from the affected paths must not be trusted**. Each fix lands with a regression test that fails before it, and the entry is then removed from this list.

## Verdicts that can claim a pass that is not there

None known: every entry found by the audit has been fixed with a regression test.

## Results that are wrong but not reported as a pass

- Support contact: a friction rest can cycle between stuck-closed and lifted in the fixed-point contact iteration (seen at the tee rests of manifold router designs). It is now reported as not converged, so those designs come out infeasible; resolving it needs a better contact algorithm (active set with an exact Coulomb projection, or incremental loading).
- Multiple operating conditions in `evaluate_coupled` (`piping-optimize/src/coupled.rs`): hydraulics is solved once, and `solve_thermal` keeps the thermal result of a single condition (the one with the hottest surface); both are passed to `solve_stress` as `StressOptions::edge_pressures_pa` / `edge_temperatures_c`, which `compile_network` applies to every condition. All conditions are then analysed at the same per-edge pressure and temperature, so the displacement ranges between them come out zero and a cold condition is checked hot. Fixing it needs per-condition overrides in `StressOptions` and one thermal solve per condition.
- Multiple operating conditions, still open in `solve_stress`: the allowable S_A of a range between two conditions uses f at the larger of their two cycle counts; the equivalent-cycle combination of B31.3 §302.3.5(d), eq. (1d) (N = N_E + Σ r_i³·N_i in the 2022 edition), is not implemented. The B31.4 / B31.8 pipeline checks are still enveloped condition by condition, without ranges between conditions.
- ASCE 7: at grade, 7-22 divides by R_μ = 1.3; `direction_xy` is not normalized; oblique wind uses sin θ.
- B31.4 restrained lines omit torsion; B31.8 §833.8(b) does not separate cold and hot T.
- API 610: Annex F takes the flange midpoint as the pump centre.
- Response spectrum returns displacements and base shear only (no member forces, stresses or missing mass).
- Interop: DN 750 cannot be imported with the default schedule; CAESAR II import forces A106 Gr B.
- ASME B31.3-2022 Appendix S, Example 1: the sustained stress at the node 30 elbow is 60.5 MPa against the published "30 far" station of 73.3 MPa (−17.6%). Our station is the bend tangent point, not the ASME "30 far" node, and the other elbow (node 40) lands 11% above its published stations instead, so the chorded elbow redistributes the moment along the arc differently. Regression test: `appendix_s_example_1_disagreement_at_the_node_30_elbow` (ignored).
- ASME B31.3-2022 Appendix S, Example 3: the in-plane ranges of the closed header/branch frame come out 19–32% below the published values — 24.7–28.5 MPa against 35.2 MPa in the branch runs, 78.5 against 110 MPa at the far tees 330/340, and 122.4 against 180 kN·m at the node 310 anchor. With B31J tee flexibility disabled the anchor moment rises to 333 kN·m against 180 published, so the averaged vendor results include the tee flexibility only partially; Table S303.7 Note (1) states the ranges depend on the assumed stiffness of valves, flanges, meters and branch connections, none of which the example specifies. The published tables also report every mirror pair (including both anchors) as identical, which Table S303.3's unequal anchor legs (1.52 m at node 10, 3.05 m at node 310) cannot produce: our two anchors differ by 22%. Regression tests: `appendix_s_example_3_node_310_anchor_moment_range` and `appendix_s_example_3_far_tee_and_branch_stress_ranges` (ignored).

## Not defects

These were claimed by the audit and found false: `Storage::step` near the air-vessel pole is bounded and converges; the web UI does not render Lean theorem names.
