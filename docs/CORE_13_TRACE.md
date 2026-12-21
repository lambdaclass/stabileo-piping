# Core 13 · Independent checks of the governing end

The [reference](../experimental/code-trace/reference.mjs) calculates signed actions from the applied loads and boundary conditions of a straight span with three different tip restraints and of a loaded leg of an equal welding tee. The [test](../experimental/code-trace/governing.test.mjs) sends each network to WASM `generateReport` and passes the response through the [Core 12 trace](CORE_12_TRACE.md). No member forces, section properties, stress results or winning stations from the report enter the reference calculation.

Run from the repository root with Node 22.18+ and the generated `web/src/wasm` package present.

```sh
node --test experimental/code-trace/governing.test.mjs
```

The first 12 comparisons cover both edge directions, each individual cantilever case, both orders of the pair, and two imposed rotation levels. Another 19 tests change copies of the trace. They check that the **independent test** detects each sign reversal of N, T, My and Mz, a wrong station or end, missing evidence, stale case data, double thrust, incorrect credit, changed ratio and unsupported approval. These tests make no change to runtime trace validation.

## Reference model

The span runs 3 m along +X from node 11 to 22. DN150 Schedule 40 has outside diameter 168.3 mm and nominal wall 7.11 mm. Metal and fluid densities are 7850 and 998 kg/m³. The stress inputs use the declared pressure and temperature in each case, with hydraulic pressure and thermal profile coupling disabled. The material has E = 200 GPa, ν = 0.30, α = 12 × 10⁻⁶/K and S_c = S_h = 138 MPa. The straight span uses unit stress indices. The tee below uses different factors for each bending plane.

For bore diameter d and outside diameter D, use A = π(D² − d²)/4, I = π(D⁴ − d⁴)/64 and Z = 2I/D. The weight w in kN/m uses nominal metal and bore areas and g = 9.80665 m/s². Sustained stress uses 1 mm internal corrosion loss, including the enlarged bore for pressure thrust. Expansion uses nominal dimensions. In kN and kN·m the comparison stress in MPa is

```text
hypot(|N + thrust| / A + hypot(My, Mz) / Z, T / Z) / 1000
```

Thrust equals pressure times bore area for sustained stress and zero for expansion. The checks compare the signed vectors before taking any magnitudes. Reversing this particular span swaps start/end and reverses the reported Mz at a fixed physical station.

### Cantilever

Node 11 is fixed. Node 22 carries permanent forces and moments (−8, 1.4, −1.8, 1.2, 0.5, −0.3). PUSH adds (2, 1, −2, 1.1, −5, −3) at 0.3 MPa and PULL adds (−3, −2, 1, −1.2, 4, 3) at 2 MPa during operation only. The free tip permits uniform thermal growth. This fixture exercises the engine's OPE − SUS treatment of case loads.

For the forward span, take a cut a metres from the tip. The trace components from tip load (Fx, Fy, Fz, Tx, Ty, Tz) are (Fx, −Tx, −Ty + a Fz − w a²/2, −Tz − a Fy). Dead weight cancels from each displacement range. Evaluate both cuts, both individual cases and the ordered difference.

| Forward check | Node | N (kN) | T, My, Mz (kN·m) | Computed / allowable (MPa) | Ratio |
|---|---:|---:|---|---|---:|
| Sustained PULL | 11 | −8 | −1.2, −7.968465, −3.9 | 83.130570 / 138 | 0.602395 |
| Expansion PUSH − PULL | 22 | 5 | −2.3, 9, 6 | 80.784672 / 318.402885 | 0.253718 |

The expansion allowable credits 17.535962 MPa sustained at node 22. The maximum at node 11 would give a different answer. With 7000 cycles per case, the largest range uses N = ceil(7000 × [1 + (S_PUSH/S_pair)³ + (S_PULL/S_pair)³]) = 8782 and f = min(1, 20 N⁻⁰·³³³). The allowable is f × (345 − 17.535962) MPa. Reversing the case order negates all four range components. Unequal operating pressures leave the expansion verdict null.

### Restrained thermal span

Both ends are fixed under gravity, giving equal hogging moments −wL²/12 at the two cuts. Either tied end is accepted with its correct node and start/end flag. The pipe heats from 20 to 60 °C at 0.3 MPa. Node 22 rotates by (3, 4, −5) mrad with zero translation. Uniform axial restraint gives −EAαΔT = −345.643824 kN. At node 22 the forward trace has torsion −G(2I)θx/L and bending −4EI(θy, θz)/L. At node 11 the bending coefficient is +2EI/L. Node 22 governs expansion.

| Rotation multiplier | S_E (MPa) | S_A (MPa) | Ratio | Expansion row |
|---|---:|---:|---:|---|
| 1 | 240.035483 | 340.326460 | 0.705309 | Pass |
| 2 | 384.245582 | 340.326460 | 1.129050 | Fail |

### One-way rest at the tip

A frictionless rest at node 22 allows lift-off. The six single-condition cases use 60 °C and 0.3 MPa. The tip moment about global Y changes from +0.1 kN·m installed to −0.1 kN·m operating. The vertical tip force F in the table includes the permanent tip load and any case increment. Gravity acts separately along −Z.

The reference integrates Euler–Bernoulli bending. Under tip force F, tip moment M and distributed weight w, the free vertical displacement and the vertical flexibility at the tip are

```text
c = L³/(3EI)
z_free = c F − M L²/(2EI) − w L⁴/(8EI)
```

The reference uses the declared finite seat stiffness k = 10,000/c. When z_free < 0 the rest closes, z = z_free/(1 + kc), and its reaction on the pipe is R = −kz. Otherwise R = 0 and the opening equals z_free. A cut a metres from the tip gives My = −M + a(F + R) − wa²/2. The anchor reaction along Z equals wL − F − R.

| Case | F installed → operating (kN) | Seat installed → operating | Operating R (kN) | Operating opening (mm) | S_L (MPa) | S_E (MPa) | Expansion end |
|---|---|---|---:|---:|---:|---:|---|
| LIFT | −1 → 1 | closed → open | 0 | 2.046714 | 44.269150 | 44.530531 | N11 |
| SEAT | 1 → −1 | open → closed | 1.466969 | 0 | 8.669377 | 10.048757 | N11 |
| CLOSED | −1 → −2 | closed → closed | 2.466869 | 0 | 5.681892 | 1.436469 | N22 |
| OPEN | 1 → 2 | open → open | 0 | 5.887539 | 8.669377 | 22.983500 | N11 |
| BELOW | −1 → 0.457116 | closed → closed | 0.009999 | 0 | 5.681892 | 1.436469 | N22 |
| ABOVE | −1 → 0.477116 | closed → open | 0 | 0.038408 | 44.269150 | 33.263936 | N11 |

BELOW and ABOVE bracket the analytical opening threshold F = 3wL/8 + 3M/(2L) by ±10 N. The jump in reported stresses comes from considering a second sustained support state when the contact changes. For each end, the reference evaluates both the installed SUS and the SUS with the operating contact pattern held. It takes the larger sustained stress and the larger of the two OPE − SUS ranges independently. It uses the local sustained maximum to calculate the allowable before selecting the governing ratio.

In LIFT, the installed seat reaction is 1.566959 kN. The held-open state governs both checks. In SEAT, the installed state governs both. Freezing the closed operating spring for the SEAT sustained comparison gives −0.432841 kN. That signed value belongs only to the auxiliary calculation. The actual installed seat is open and transfers zero force.

The 12 additional comparisons run each case in both edge directions through `generateReport` and `supportLoadSheet`. They check the seat status, opening, tip displacement, reactions, anchor moment, governing stress evidence and the opposite sign of the load transferred to the structure. Seven additional negative controls corrupt the seat, opening, sheet sign, installed reaction or governing support labels. Together these straight-span cases account for 24 reference comparisons and 26 negative controls.

### Equal welding tee under biaxial bending

The same span E7 runs from the fixed intersection N11 to the free tip N22. Two more 3 m legs end freely. Set v = (0, c, s) with c² + s² = 1. N44 is at 3v. Putting N33 at (−3, 0, 0) makes E7 a run. Moving N33 to −3v makes E7 the branch. The fixture declares the welding tee explicitly. Each free leg is statically determinate, so the actions on E7 follow from the loads on that leg alone, even with a flexible branch joint.

The permanent tip load stays the same. PUSH now adds (10, 1, 2.6, 5.2, −6, 0.4), giving the forward expansion cut (N, T, My, Mz) = (10, −5.2, 13.8, −3.4) at N11. The branch includes a weightless rigid length R = D/2. Its gravity moment there is −w(L² − R²)/2. Tip forces still act over all 3 m. The branch comparison includes the plain cut at the run surface and the intensified cut at the intersection on solver element 4. The run has no offset and uses element 1.

The [reference](../experimental/code-trace/reference.mjs) simplifies the [project's welding-tee equations](../crates/piping-stress/src/tees.rs) to equal diameters and wall thicknesses. With r = (168.3 − 7.11)/(2 × 7.11), the run factors (iᵢ, iₒ, iₜ) are (0.98 r^0.35, 0.61 r^0.29, 0.34 r^(2/3)) ≈ (2.292343, 1.233437, 1.715686). The branch factors are (0.33, 0.42, 0.42) × r^(2/3) ≈ (1.665225, 2.119377, 2.119377).

For expansion use the physical forward moments, independent of the solver's local orientation. A bending moment **normal to the tee plane** bends the pipe in that plane. Either sign of the reported unit normal represents the same plane.

```text
Mi = c Mz − s My
Mo = −c My − s Mz
S_E = hypot(iₒ |N| / A + hypot(iᵢ Mi, iₒ Mo) / Z, iₜ T / Z) / 1000
```

The sustained check uses unit axial index, max(1, 0.75 max(iᵢ, iₒ)) for both bending indices and max(1, 0.75 iₜ) for torsion. S_L at N11 is 126.564097 MPa on the run and 117.509603 MPa on the branch. All four plane orientations keep the signed expansion actions and the sustained stress fixed within each leg type. Rotation alone changes which index multiplies the larger bending component.

| E7 role | Plane (c, s) | S_E (MPa) | S_A (MPa) | Ratio | Expansion row |
|---|---|---:|---:|---:|---|
| Run | flat (1, 0) | 152.047981 | 218.435903 | 0.696076 | Pass |
| Run | vertical (0, 1) | 241.286255 | 218.435903 | 1.104609 | Fail |
| Run | up (0.8, 0.6) | 211.259820 | 218.435903 | 0.967148 | Pass |
| Run | down (0.8, −0.6) | 164.123469 | 218.435903 | 0.751358 | Pass |
| Branch | flat (1, 0) | 233.666463 | 227.490397 | 1.027149 | Fail |
| Branch | vertical (0, 1) | 195.593938 | 227.490397 | 0.859790 | Pass |
| Branch | up (0.8, 0.6) | 211.219415 | 227.490397 | 0.928476 | Pass |
| Branch | down (0.8, −0.6) | 229.861614 | 227.490397 | 1.010423 | Fail |

A fifth case on each leg uses the up plane and (5, 0.9, −2, 1.1, −5, −3). N22 now governs expansion at 43.983998 MPa, with unit indices and local sustained credit of 11.287711 MPa. The edge still reports the fitting factors at N11. This distinguishes the metadata for E7 from the factors actually used at its winning end.

Both edge directions give 20 tee comparisons. Ten negative controls cover plane orientation, moment and index swaps, unit substitutions, leg identity, element and end selection, and internally consistent check rows calculated for the mirrored plane. Overall the independent suite runs 44 reference comparisons and 36 negative controls.

## Reviewing a tee in the workbench

Generate two importable JSON files from the repository root.

```sh
node --input-type=module <<'JS'
import { writeFileSync } from 'node:fs';
import { tee } from './experimental/code-trace/reference.mjs';
for (const plane of ['flat', 'vertical']) {
  writeFileSync('/tmp/tee-' + plane + '.json', JSON.stringify({ network: tee({ plane }) }));
}
JS
```

Open each file in the workbench and select **Results → Code trace → E7 → Expansion**. Check the four signed actions and download **Trace JSON**. The local Y/Z coordinates of the bending axis in `result.seEnd.inPlaneYz` change from [0, 1] to [−1, 0]. The projected moments (ΔMi, ΔMo) change from (−3.4, −13.8) to (−13.8, +3.4) kN·m. With the current workbench defaults, coupled pressure and zero corrosion allowance change the sustained credit. The allowable is 233.570813 MPa for both runs. The two expansion stresses still match the first two rows of the table and cross this limit.

The [browser test](../experimental/code-trace/tee-browser.test.mjs) requires a current web build and Playwright Chromium. Set `CODE_TRACE_SHOTS` to an output directory to save both views.

```sh
cd web
node --test ../experimental/code-trace/tee-browser.test.mjs
```

## Reviewing the support states in the workbench

Open **Results → Code trace** and select a sustained or expansion check. When the solver returns a separate installed peak, **Support states** displays that peak and the governing sustained check. For expansion it also identifies the sustained state subtracted in a single-condition range and any sustained stress credited at the governing expansion end. The credited value can differ from the maximum along the run. With multiple operating conditions the installed peak is an envelope, so it need not belong to the same condition as the governing stress ratio.

The browser test uses the LIFT geometry with the workbench defaults and checks the values against its exported JSON. The independent comparisons above use the explicit reference constraints instead.

## Limits

The numerical tolerance is 10⁻¹⁰ × max(10⁻⁶, |reference|) in each reported unit. The tee comparison covers E7 alone. It shares the project’s index model and rigid-offset convention. It cannot validate rotational compliance, unequal branches, fitting selection or the underlying standard independently. The rest reference shares the assumed penalty stiffness and tests static states on either side of lift-off. It does not establish a physical support stiffness or locate a transition during a load history. Coverage excludes generated bend stations, friction, pressure-cycle verification, hydraulic and thermal coupling, and a full B31.3 compliance assessment.
