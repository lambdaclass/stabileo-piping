# HX-201 operating studies

Use the [synthetic twin-pump station](INDUSTRIAL_STATION.md) to compare thermal cycles, lateral loads, spring assumptions and dynamic response. No calculation here releases a model for design. A successful replay means that placing the pipe on the calculated seat positions reproduced the interface loads and displacements within tolerance. The solver can stop searching before it finds all possible friction equilibria. The steel frame can also produce conditioning warnings.

For other drawings and imports, use [Project studies](PROJECT_STUDIES.md) under **Analysis**.

## Station studies in the workbench

Open **Model → Examples → HX-201 · proposed seats**. Expand **Structure** in the project explorer, then choose **Station studies**. Keep the original network, steel and placement. Each run uses the built-in example in a local worker and checks the source fingerprints. A changed model blocks new runs and downloads. Reopen the example to restore it.

| Study | What to inspect |
| --- | --- |
| [Thermal cycles](STATION_THERMAL_PATH.md) | Compare the first return to the installed state. Shading marks heating. The graph shows the vertical component, while the summary uses the magnitude of the change in the three-component force vector. |
| [Moving cycles](STATION_THERMAL_FEEDBACK.md) | Watch the 20 steel seats move while friction carries over between steps. For the first hot state, the control run holds the seats fixed in the same solver. Review the contact sensitivity and nine numerical checks. |
| [Wind & inertia](STATION_LATERAL_CONTACT.md) | Change speed or acceleration and solve eight separate static cases on fixed seats. The command-line comparison below also loads the frame. |
| [Support stiffness](STATION_STIFFNESS.md) | Run the synthetic example or load a local JSON file of test pairs. Compare N17 across four operating cases. Check which actions exceed the fitted range and how many bases lack samples. |
| [Seismic spectrum](STATION_SEISMIC.md) | Inspect modal mass, base shear, peak displacement and supports that may lose contact. These unsigned amplitudes cannot be added to OPE or transferred as a simultaneous load set. |

Choose **Run study**. Cancel before switching studies during a solve. Completed results remain available when switching tabs until the dialog closes. Changing an input clears that study. **Export JSON** saves the current calculation, limitations and source fingerprints. The studies are independent. A fitted spring does not change the thermal, lateral or seismic models.

The thermal tabs default to two cycles and eight steps per heating or cooling leg. Select 16 steps per leg in both to reproduce the report below. At that resolution N48 lifts in the fixed-seat history and stays loaded on moving steel. The peak seat travel is 3.780 mm at N51. The two histories use different contact formulations. Use the moving study's own fixed-seat control to isolate frame flexibility.

## Try the moving supports in the workbench

1. Open **Model → Examples → HX-201 · proposed seats**. After the network solves, expand **Structure** in the project explorer and choose **Moving supports**.
2. Choose the operating condition. Check the beam number, position along the beam and arm height. Confirm the material and fixed nodes against the steel model. The initial fixed node list contains every node at the lowest elevation. The node numbers are structural IDs. Replace the list if needed.
3. Confirm the trial assumptions and choose **Run feedback**. Cancel at any time. The solver runs in a worker. Closing the dialog or changing the network or steel prevents a late result from being used.
4. Inspect the changes in downward force. Select **Contact changes only** to find N48, then expand **Outside steel** for the six equipment connections and N1. **Export JSON** retains the two model fingerprints, input settings, raw actions, gaps, imposed translations, calculated translations, residuals and warnings. Changing inputs discards the previous trial. Neither the trial nor the reference steel file is saved into the piping network.

The dialog works with other solved projects and geometry-only Stabileo references in plant coordinates. It accepts `stabileo-model 1`, `mode 3d`, explicit H, I or RHS dimensions, straight frame or truss members, and nodes. It rejects loads, releases, material or support declarations, custom axes, rotations and placement offsets. Use the separate **Rack exchange** workflow for its supported declared frames.

Only a single clear rest or guide directly above the interior of a horizontal frame beam can move. The axis must be within 250 mm vertically. The [load-path search](LINE_TAKEOFF.md) identifies equipment, ambiguity and insulated clearance. Ambiguous attachments and interfering seats stop the study. Other boundaries retain their original restraint conditions. Review every excluded point. Existing imposed movements are unsupported. The study assumes a uniform elastic material with Poisson ratio 0.3, local Y along plant −Y on vertical members, four divisions per frame member plus seat cuts and weightless arms with 100 times the section properties of the lowest section ID. Gravity acts on the actual members once.

The workbench uses raw OPE support actions, checks contact against individual gap forces, and checks the change in total force and moment across all boundaries. It solves the linear and P-Δ frame and checks stable convergence and equilibrium. The [iteration and replay limits](STATION_FEEDBACK.md#calculation-and-checks) are shared with the station runner. The Moving supports dialog does not run the station-specific member screens, refinement or base checks.

## Compare separate load studies

- [Installation and two thermal cycles](STATION_THERMAL_PATH.md) retain prior slip at fixed supports. Weight with contents is applied in one step. At N31 the first cold return changes the force vector by 3.963 kN at 32 steps per leg. Reactions are reconstructed using an instrumented copy of the pipe.
- [Equipment and base springs](STATION_FLEXIBLE_BASES.md) use independent assumptions for the connections and foundations. Under static OPE the base springs alone change the vertical action at N17 from 0.921 kN upward to 0.733 kN downward. Adding equipment flexibility changes it again. Neither stiffness is a vendor or soil value. The spring case uses an independent reaction balance because the linear engine summary omits the translational spring reactions.
- [Lateral pipe loading](STATION_LATERAL_CONTACT.md) uses simultaneous OPE and horizontal nodal loads. The [coupled runner](../experimental/station-structure/lateral-feedback.mjs) also applies the steel's own distributed wind or inertia load. Pipe wind uses 30 m/s. Steel wind uses an independent illustrative pressure of 0.5 kPa. Both inertia models use 0.10 g. Only the proposed steel layout is used. This lateral study excludes response spectra, time histories, deck loads and site-specific combinations.

In each coupled lateral case all 20 seats move together. The pipe equilibrium check compares the 27 support actions to the zero-motion OPE reference plus the exact applied lateral wrench. The steel receives the total updated pipe actions at the arm tops, its own weight and one set of lateral loads. A fresh calculation checks the accepted state against the physical members and bases. Equipment and N1 retain their original boundaries. Each trial starts from zero seat movement and carries no prior thermal history.

The standard search verified six of eight directions within 80 steps. Two wind cases required a restart. The extended search retains up to 30 independent changes in the residual. The damped search uses 52 initial relaxation steps and damping 0.85. Both allow 128 steps. They only change the numerical search. The physical loads, acceptance limits and mandatory replay stay fixed. The automatic strategy retries only an exhausted iteration budget. A failed solve, contact check or equilibrium check still stops the calculation.

| Lateral case | Moving seat peak (mm) | Node | Open seats | Accepted search steps |
| --- | ---: | --- | --- | ---: |
| Wind +X | 5.030 | N51 | N10, N30 | 69 |
| Wind −X | 3.241 | N53 | N10, N30 | 14 |
| Wind +Y | 7.951 | N48 | N10, N30 | 24 |
| Wind −Y | 8.007 | N48 | N10, N30 | 61 |
| Inertia +X | 4.492 | N51 | N10, N30, N48 | 55 |
| Inertia −X | 2.902 | N51 | N10, N30 | 58 |
| Inertia +Y | 4.530 | N48 | N10, N30 | 37 |
| Inertia −Y | 4.436 | N48 | N10, N30 | 43 |

The largest replay differences were below 7 × 10⁻¹⁰ m, 1.3 × 10⁻⁷ kN and 2.7 × 10⁻⁸ kN·m. No allowable movement is implied.

## Reproduce the standalone report

Use the built web WASM module. From the repository root run the following commands in a shell. The two longer searches are selected directly to avoid repeating unsuccessful steps. Omitting the last argument of the coupled runner selects the automatic strategy.

```sh
set -e
study=experimental/station-structure
dest=$(mktemp -d)
node "$study/thermal-path.mjs" --steps 16 --json > "$dest/history.json"
node "$study/thermal-feedback.mjs" --steps 16 --json > "$dest/moving.json"
node "$study/seismic.mjs" --json > "$dest/spectrum.json"
node "$study/flexible-bases.mjs" --evidence docs/examples/industrial-station.stiffness.json --json > "$dest/springs.json"
node "$study/lateral-contact.mjs" --json > "$dest/fixed.json"
for action in Wind Inertia
do
  for direction in +X -X +Y -Y
  do
    mode=standard
    if [ "$action$direction" = Wind+X ]; then mode=extended; fi
    if [ "$action$direction" = Wind-Y ]; then mode=damped; fi
    node "$study/lateral-feedback.mjs" "$action" "$direction" "$mode" > "$dest/seat-$action$direction.json"
  done
done
node "$study/operating-report.mjs" "$dest/index.html" "$dest/history.json" "$dest/fixed.json" "$dest/springs.json" "$dest/moving.json" "$dest/spectrum.json" "$dest"/seat-*.json
echo "$dest/index.html"
```

An omitted coupled file leaves the corresponding cells withheld. The report rejects conflicting comparisons, including inconsistent fixed-seat actions, changed frame hashes, duplicate cases and failed replay tolerances. It never substitutes a fixed-seat result for a missing coupled solution.

The extra moving-cycle and spectrum files are optional. The moving history must use the same thermal condition, cycle count and steps as the fixed history. The structural file digest must agree with the flexibility study. The spectrum is a separate linear pipe calculation. All sections remain on hold.
