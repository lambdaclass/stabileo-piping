# Known issues

Last updated 2026-12-09 after the ASME B31.3-2022 pressure and flexibility audits and the ASME B31.4-2012 and B31.8-2014 pipeline audit.

This file records reproduced defects and limits identified by the audits. Treat pass and certification results as valid only within the checks and assumptions used to produce them.

## Verdicts that can claim a pass that is not there

- B31.3 §319.3.6 and §319.4.4. Branch or reducer geometry beyond the B31J correlation limits triggers a warning and leaves the affected SIFs at unity. A passing stress result needs a verified SIF for that fitting.
- B31.3 §319.4.4(a) and §319.2.2(b)(4). The flexibility solver uses each material's reference modulus at 21 °C. When differences in operating moduli significantly redistribute stresses, the Code calls for a solve with segment operating moduli and per-segment rescaling to the reference modulus. The solver has no such mode.
- B31.3 §319.2.3(b). Ranges between operating conditions subtract each condition's held sustained solution. If supports open or close between conditions, the displacement range needs the difference of the full states, including the change in sustained load distribution.

## B31.3 design checks that require separate input or analysis

- §304.1.1–§304.1.2. Pressure design takes the aggregate allowance `c` and the purchase specification's mill under-tolerance as inputs. Include thread or groove depth, erosion, corrosion, and the 0.5 mm allowance where the machined cut tolerance is unspecified. The straight-pipe check uses the OD method in eq. (3a). Eq. (3b) would require the maximum permitted bore. Thick-wall `Y` and the special analysis at `t ≥ D/6` or `P/(SE) > 0.385` are outside the thin-wall check. The stress solver defaults to `Y = 0.4` for custom materials and accepts an explicit override. Surge ratings for custom materials assume the ferritic row.
- §304.1.2. The network wall check uses each condition's pressure and metal temperature or the supplied per-edge overrides. The caller must include the design pressure and temperature combinations in those inputs.
- §304.1.3 and §304.2.4. External-pressure wall and stiffening checks require ASME BPVC VIII-1 UG-28 through UG-30, including the B31.3 stress exception for `D/t < 10`. Negative gauge pressure leaves the internal wall check unverified. External pressure above atmosphere needs separate input and analysis.
- §304.2.1–§304.2.3. The stress model checks a single uniform wall at the governing bend intrados. It has no finished-wall measurements by station, bend thinning profile, manufactured elbow qualification, or miter pressure design per eqs. (4a)–(5). The surge rating applies the straight-pipe equation with a configurable quality factor `E` and assumes `W = 1`.
- §319.3.1–§319.3.2. Table C-1M has no exact expansion row for A335 P5 (5Cr–½Mo) or P91 (9Cr–1Mo–V). The catalog uses the 5Cr–1Mo and 9Cr–1Mo rows respectively. Table C-6M divides carbon steels at 0.30% carbon and the catalog assumes the higher-carbon row for A106 Gr C. Check these selections against authoritative material or heat data. Expansion outside the C-1M grid uses the nearest endpoint's mean coefficient, and the permissive modulus lookup clamps outside C-6M. Custom grades rely on user-supplied constant properties.
- §319.3.6 and §319.4.4. Verify B31J factors against the applicable edition. The bend compiler supplies a unit torsional SIF, applies legacy B31J-2017 bend and pressure-stiffening correlations, and has no miter element that consumes the standalone miter factors. Where a range spans two pressures it uses the larger factor in each direction.
- §319.4.1. The solver always performs formal analysis. The empirical eq. (16) screen and the two service-history and comparison exemptions are not implemented.

## Results that are wrong but not reported as a pass

- Multiple operating conditions in `evaluate_coupled` (`piping-optimize/src/coupled.rs`): hydraulics is solved once, and `solve_thermal` keeps the thermal result of a single condition (the one with the hottest surface); both are passed to `solve_stress` as `StressOptions::edge_pressures_pa` / `edge_temperatures_c`, which `compile_network` applies to every condition. All conditions are then analysed at the same per-edge pressure and temperature, so the displacement ranges between them come out zero and a cold condition is checked hot. Fixing it needs per-condition overrides in `StressOptions` and one thermal solve per condition.
- Multiple operating conditions, still open in `solve_stress`: the allowable S_A of a range between two conditions uses f at the larger of their two cycle counts; the equivalent-cycle combination of B31.3 §302.3.5(d), eq. (1d) (N = N_E + Σ r_i³·N_i in the 2022 edition), is not implemented.
- ASCE 7: at grade, 7-22 divides by R_μ = 1.3; `direction_xy` is not normalized; oblique wind uses sin θ.
- API 610: Annex F takes the flange midpoint as the pump centre.
- Response spectrum returns displacements and base shear only (no member forces, stresses or missing mass).
- Interop: DN 750 cannot be imported with the default schedule; CAESAR II import forces A106 Gr B.
- ASME B31.3-2022 Appendix S, Example 1: the sustained stress at the node 30 elbow is 60.5 MPa against the published "30 far" station of 73.3 MPa (−17.6%). Our station is the bend tangent point, not the ASME "30 far" node, and the other elbow (node 40) lands 11% above its published stations instead, so the chorded elbow redistributes the moment along the arc differently. Regression test: `appendix_s_example_1_disagreement_at_the_node_30_elbow` (ignored).
- ASME B31.3-2022 Appendix S, Example 3: the in-plane ranges of the closed header/branch frame come out 19–32% below the published values — 24.7–28.5 MPa against 35.2 MPa in the branch runs, 78.5 against 110 MPa at the far tees 330/340, and 122.4 against 180 kN·m at the node 310 anchor. With B31J tee flexibility disabled the anchor moment rises to 333 kN·m against 180 published, so the averaged vendor results include the tee flexibility only partially; Table S303.7 Note (1) states the ranges depend on the assumed stiffness of valves, flanges, meters and branch connections, none of which the example specifies. The published tables also report every mirror pair (including both anchors) as identical, which Table S303.3's unequal anchor legs (1.52 m at node 10, 3.05 m at node 310) cannot produce: our two anchors differ by 22%. Regression tests: `appendix_s_example_3_node_310_anchor_moment_range` and `appendix_s_example_3_far_tee_and_branch_stress_ranges` (ignored). With the directional SIFs of eqs. (17)–(18), the node 20 tee S_E is 192 MPa (−14%) and the node 320 tee 157.5 MPa (−30%) against 224 published, following the anchor moment deficits; the larger-SIF-on-both-components rule used before read 245/200 MPa and hid them.

## ASME B31.3-2022 §302.3 and Table A-1M: open gaps

Found by an audit against the text of the 2022 edition and left open because they need data
the model does not carry or a document that was not available.

Can give a result less conservative than the code:

- §302.3.6(a)(3)(-a): where the basic allowable exceeds two-thirds of the yield strength at temperature (austenitic stainless above about 100 °C), the occasional limit must start from 2/3·S_y(T) of BPVC II-D Table Y-1 (§302.3.2(e)(2)); `solve_occasional` uses k·S_h. The catalog's S_y(T) tables are labelled as Y-1 but were not checked against it.
- §302.3.5(e), Table 302.3.5: the weld joint strength reduction factor W is the constant `StressOptions::weld_factor_w` (default 1.0). For longitudinally welded CrMo above 427 °C or austenitic stainless above 510 °C the table gives W < 1; the model does not record whether a pipe is seamless or welded, so W is not derived.
- Table A-1M, A312 TP321: the catalog uses lines 30/31 (seamless ≤ 10 mm, or welded; 138 MPa). Seamless pipe over 10 mm is line 1 (115 MPa at 40 °C). Product form is not in the model.
- Table A-1M Notes (18), (28), (30): the A335 P22 values above 510 °C assume normalized and tempered material, and the austenitic values above 538 °C assume carbon ≥ 0.04 % (and for TP321 the heat treatment of Note (30)). Not checked.
- §302.3.5(d) S_L definition and §320.1: S_L is computed with the support state held from the operating case; the maximum over support scenarios (supports active in some conditions and not in others, Appendix S Example 2) is only reached when the user adds the corresponding conditions.

Conservative simplifications:

- Eq. (23b) takes I_i and I_o separately; the checks use the larger of the two for both moments (bend I_i = 0.75·0.9/h^⅔ against I_o = 0.75·0.75/h^⅔), because elements carry no in-plane / out-of-plane axes.
- Eq. (23c) takes I_t = 1.00 in the absence of more applicable data; the checks use max(0.75·i_t, 1). ASME B31J Table 1-1 General Note (d) is cited as that data, but B31J was not available to check it.
- Eq. (23d): S_a is taken from |N| + P·A_f instead of |N + P·A_f|. For a line with an expansion joint that does not carry the pressure thrust, F_a is the designer's (§320.2); the checks always add P·A_f.
- Minimum temperatures: Note (2) of Table 323.2.2A (X/L grades of API 5L PSL 1 normalized or quenched and tempered may use curve B) and the reduction of Figure 323.2.2B for low stress ratios are not applied. Walls over 76.2 mm keep the 76.2 mm value.
- §302.3.6(a)(2), the alternative occasional allowable for Elevated Temperature Fluid Service, is not offered.

## ASME B31.4-2012 and B31.8-2014 pipeline checks

The pipeline checks include B31.4 restrained torsion, B31.8 separate cold and hot temperature factors, and unrestrained displacement ranges between operating states. The following limits still apply.

- The modeled fatigue spectrum uses the count of each installed-to-operating range and the larger endpoint count for each operating pair. B31.8 §833.8(c) weights the modeled ranges by `(Si/SE)^5` at each element end. B31.4 §403.3.2 counts every modeled nonzero range as a full cycle range for the allowable. Use the actual operating transition history for a fatigue spectrum assessment. Installed-state ranges use the held sustained case as a reference. Periodic loads without an operating-state representation and B31.4 §403.5 fatigue mechanisms need separate analysis.
- The shared beam model uses ambient stiffness and its B31J correlations. Flexibility stresses are rescaled by the segment modulus at installation for B31.4 §402.5.2, and at the coldest installed or operating temperature for B31.8 §832.3(g). The rescaling assumes the modulus change does not redistribute load between segments or change contact. Exact values from B31.4 Table 402.1-1 and B31.8 Mandatory Appendix E, and separate pressure-induced bending and axial loads for B31.4 §402.6.2, require further work.
- The pressure check covers straight onshore steel pipe. B31.4 §403.2.1 deducts the supplied corrosion allowance for pressure capacity. Additional allowances for threads, grooves, erosion and protective thickness need project data. B31.8 §841.1.1(a) uses nominal wall. Existing wall loss requires separate assessment, such as ASME B31G where applicable. B31.4 §402.3 pipe with D/t below 20, negative gauge pressure, and temperatures outside the checked scope leave the results unverified.
- Both codes need the applicable product grade, line-pipe specification and weld process to verify SMYS, minimum tensile strength and E. The implementation uses the catalog or the explicit SMYS override, and the supplied joint factor. Verify unlisted grades and product forms against the governing purchase specification, such as API 5L. The B31.8 location class and any reduced F from Table 841.1.6-2 are caller inputs. The model has no crossing, station, population, or per-edge restraint classification. B31.4 §402.8 road and rail crossing loads need a separate analysis under API RP 1102 where applicable.
- B31.8 §§812 and 841.1.2–841.1.5 fracture control, mill test limits and minimum wall for nonpressure loads, and §§833.5 and 833.9–833.10 strain-based design, local stresses and buckling require separate checks. B31.4 §403.3.3–§403.10 strain criteria, surge, stability, used-pipe rules, and the separate slurry and offshore chapters are outside the implemented checks.
- B31.4 §401.3 depends on credible simultaneous loads. Provide those combinations explicitly. The occasional evaluator uses the linear model and both load directions. It marks lift-off cases unverified. For B31.8 unrestrained piping it uses the ordinary §833.6(b) longitudinal limit as a conservative check of sustained plus occasional loads.

## Not defects

These were claimed by the audit and found false: `Storage::step` near the air-vessel pole is bounded and converges; the web UI does not render Lean theorem names.
