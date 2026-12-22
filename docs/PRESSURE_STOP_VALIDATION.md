# Pressure changes at a gapped line stop

This audit checks what happens when a pressure change alone closes or opens a line stop with clearance. It extends the [pressure range validation](PRESSURE_RANGE_VALIDATION.md), which has no contact, and covers part of item 102 of the [status list](STATUS_AND_NEXT_STEPS.md).

- **The contact calculation matches the reference.** Signed motions, reactions, contact states and pressure holds agree in all six conditions, in both pipe directions and in both condition orders.
- **The stop reaction is lower than on a rigid stop.** The solver models a closed stop as a spring based on pipe bending stiffness. The reaction is 27% low on the 6 m run and 51% low on a 10 m run. The strict audit withholds sign-off when an axial stop face carries load.

Item 102 remains partial. This audit approves no design and interprets no code clause.

## Model

DN 150 Schedule 40 steel pipe filled with water, installed at 20 °C, with closed-end pressure elongation on and no friction.

```text
anchor ------- 6 m ------- line stop ---- 2 m ---- free end
                      0.25 mm clearance
                        on each face
```

With a warm or neutral pipe, pressure pushes it onto the far face. At 12 °C the pipe rests on the near face at 1 MPa, and pressure lifts it off.

## Reference

[`reference.mjs`](../experimental/pressure-review/stop-audit/reference.mjs) uses bar theory and never reads an engine result. It takes the pipe dimensions and steel constants from the earlier [closed-form reference](../experimental/pressure-review/range-audit/reference.mjs).

1. The free strain is e = (1 − 2ν)·p·Aᵢ/(E·Aₛ) + α·ΔT. Aᵢ is the bore area and Aₛ the metal area.
2. The free pipe would move e·L₁ at the stop. If that is less than the gap g, the stop is open.
3. In contact, the far-face force is N = −(e·L₁ − g)/(1/kₐ + 1/kₙ), where kₐ = E·Aₛ/L₁. The near face uses e·L₁ + g.
4. All three contact states are solved. Exactly one must be admissible, otherwise the script stops.

The reference is evaluated twice. A rigid stop has 1/kₙ = 0. The second uses the stop stiffness given in [known limitations](KNOWN_ISSUES.md), kₙ = 10⁴·3EI/L³, with L the distance to the nearest support. Agreement with the second checks the calculation, but does not validate that stiffness.

## Results

Forces are operating reactions at the stop, positive along +X on the pipe.

| Condition | MPa | °C | Contact | Stop force, reference and engine (kN) | Stop motion (mm) | Free end motion (mm) | Force on a rigid stop (kN) |
| --- | ---: | ---: | --- | ---: | ---: | ---: | ---: |
| LOW | 1 | 20 | Open | 0 | 0.0621 | 0.0829 | 0 |
| HIGH | 8 | 20 | Far face | −21.6713 | 0.3166 | 0.4823 | −29.6629 |
| COOL | 1 | 12 | Near face | 23.1352 | −0.3211 | −0.4924 | 31.6666 |
| COOLHI | 8 | 12 | Open | 0 | −0.0788 | −0.1051 | 0 |
| HOT | 1 | 30 | Far face | −46.6592 | 0.3934 | 0.6541 | −63.8655 |
| HOTHI | 8 | 30 | Far face | −84.8019 | 0.5106 | 0.9163 | −116.0739 |

The largest differences are 3.6 × 10⁻¹⁴ kN and 2.2 × 10⁻¹⁹ m. The tests allow 10⁻⁶ kN and 10⁻¹¹ m. Motion past 0.25 mm is compression of the stop spring.

- **Pressure cycles.** Five cycles, two excursions each at eight steps per leg, match in force, state and motion at all 33 steps. The reference puts first contact at 4.0229 MPa at 20 °C and release at 5.2458 MPa at 12 °C. The engine changes state between the samples on either side.
- **Holds.** All nine pairs with a pressure change are held, and the six pairs with equal pressures are not. LOW to HIGH, COOL to COOLHI and HOT to HOTHI each give an incomplete audit when solved alone. LOW to COOL clears the pressure check but still requires stop review. LOW alone has no axial contact and passes the audit.
- **Reversed order.** States and holds are unchanged, and every pressure change flips sign.
- **Shared hydraulic pressure.** A coupled solve at zero flow applies 0.785 MPa to every condition. HIGH then stays open and COOLHI stays in contact, so both contact changes disappear. The masked pressure rows still hold those pairs.

### The stress range can miss a contact change

S_E subtracts each condition's sustained solution. The last column uses the reference to compare the two operating states directly, on the same spring stop.

| Pair | Stop force change (kN) | S_E, engine and reference (MPa) | Operating to operating (MPa) |
| --- | ---: | ---: | ---: |
| LOW to HIGH | −21.67 | 0 | 6.02 |
| COOL to COOLHI | −23.14 | 0.41 | 6.43 |
| HIGH to COOL | +44.81 | 6.43 | 12.44 |

All three are held. Review the reactions, because a low S_E does not show that the stop load is steady.

### Negative controls

- With pressure elongation off, HIGH never reaches the stop. The comparison rejects the result and the pair stays held.
- With a 2 mm gap the stop stays open in all six conditions.
- The comparison rejects a gap 1 µm too wide, a mirrored sign, a 1% pressure error, a 0.1% stiffness error, a rigid stop and the wrong condition. It also rejects seven altered pair tables.

## Known difference: stop stiffness

In contact, the solver loses the share kₐ/(kₐ + kₙ) of the rigid-stop force. The share does not depend on load or gap. It grows with span because kₙ falls with L³ and kₐ only with L.

This table uses COOL alone, a gap of 0.04 mm per metre and no overhang.

| Run (m) | Rigid stop (kN) | Engine (kN) | Lost | Engine with a rest 1 m before the stop (kN) |
| ---: | ---: | ---: | ---: | ---: |
| 2 | 32.867 | 31.573 | 3.9% | 32.699 |
| 4 | 32.867 | 28.239 | 14.1% | 32.783 |
| 6 | 32.867 | 24.012 | 26.9% | 32.811 |
| 10 | 32.867 | 16.236 | 50.6% | 32.833 |
| 15 | 32.867 | 9.945 | 69.7% | 32.844 |
| 20 | 32.867 | 7.144 | 78.3% | 32.850 |

The last column adds a frictionless vertical rest, which carries no axial force. The axial reaction still doubles on the 10 m run, because the nearest support is now 1 m away and the stop spring becomes 1,000 times stiffer.

Two saved requests reproduce this at 10 m, [without the rest](../experimental/pressure-review/stop-audit/repro/long-run.json) and [with it](../experimental/pressure-review/stop-audit/repro/long-run-extra-rest.json). Both originally returned `pass` and `signable: true`. The new `LineStopStiffness` diagnostic identifies the node and affected cases. Both strict audits now return `incomplete` and `signable: false`. The same hold applies to loaded axial faces of a guide with `guideStops` and loaded `oneWayDofs` with an axial component on any adjoining run. An orthogonal bearing alone does not trigger the hold. The force calculation itself is unchanged.

Support sheets check the individual contact solutions, including empty weight (`De`), test weight (`Dt`), operating weight (`Do`) and frictionless variants when solved. A stop can engage under test weight alone. Stabileo exports carry the sheet warnings in the response and in both file headers. Pressure cycles flag loaded faces once per node.

[Known limitations](KNOWN_ISSUES.md) already gives the formula and says that supports held by friction share load when EA/L is comparable. The audit distinguishes axial contact from the vertical bearing at the same node.

A real stop is not rigid either, so the rigid value is a comparison and not a measured load. The concern is that the modelled stiffness depends on support spacing instead of the stop. No tolerance was adjusted to hide the difference. Two tests pin it and will fail if the stiffness changes.

**Until this is resolved,** do not size a line stop or anchor from these reactions on long runs without a separate axial check. If the stiffness of the stop assembly is known, [enter it](#entered-stop-stiffness). The derived default is unchanged.

## Entered stop stiffness

`stressData.lineStopStiffnessKnM` maps a line-stop node ID to its axial stiffness in kN/m. It is optional, and an omitted or empty map leaves every result as before.

```json
"stressData": { "lineStopStiffnessKnM": { "3": 50000 } }
```

- **Use.** The value replaces the derived stiffness on both axial faces. The vertical bearing of a horizontal stop keeps the derived value. For an absolute vertical component of the unit run direction above 0.95, the solver treats the run as a riser, with both faces vertical. Otherwise the stop acts along the horizontal projection, including on sloped runs.
- **Checks.** Each node must exist and be a `lineStop`. Guide stops and one-way restraints still use the automatic estimate. Each value must be finite and greater than 0. Anything else is an error.
- **Provenance.** The stress results, support sheets, load paths and pressure cycles carry a warning with the node, the value and the statement that the program has not verified it.
- **Review.** A loaded face raises `LineStopStiffnessInput` in place of `LineStopStiffness`. Both keep the strict audit at `incomplete` and `signable: false`. Entering a stiffness does not approve the stop.

### Comparison with the bar reference

[`line_stop_stiffness.rs`](../crates/piping-stress/tests/line_stop_stiffness.rs) evaluates the reference above with the entered value as kₙ. It covers three stiffnesses, both faces, runs along +X, −X and an oblique horizontal direction, and a riser. Forces agree within 10⁻⁶ kN and motions within 10⁻¹¹ m.

These are the COOL forces on the 10 m run. A frictionless rest at 5 m or 9 m gives the same force within the same tolerance.

| Entered stiffness (kN/m) | Stop force (kN) |
| ---: | ---: |
| 500 | 0.227 |
| 50,000 | 13.469 |
| 2,000,000 | 31.725 |
| Rigid reference | 32.867 |

### Where it applies

Entered values work in static stress solves with contact supports, bilinear and load-path reviews, pressure cycles without wall contact, and support load sheets without occasional cases.

Analyses that cannot apply the value return an error instead of ignoring it:

- any solve with `useNonlinearContact: false`
- occasional loads, wind, seismic, slug, hydrotest, modal, spectrum and transient analyses, because they build a model with linear supports
- spring hanger sizing, support influence and support layout optimization
- rack reviews, which hold a closed stop exactly at its gap

CAESAR neutral-file export writes the stop as rigid and warns that the value was omitted. The PCF export command warns which nodes lose their stiffness. The PCF text itself does not include the warning or the value.

The model has one linear stiffness per stop, equal in both directions. It has no separate faces, yielding or friction on the axial faces. Very large values lose precision: 10¹² kN/m still matches the reference, while 10³⁰⁰ does not converge and does not pass.

## Reproduce

Run from the repository root with Node 26 and the existing WebAssembly build in `web/src/wasm`. The Cargo command tests the entered stiffness natively and does not use that build.

```sh
cargo test -p piping-stress --test line_stop_stiffness
node --test experimental/pressure-review/stop-audit/audit.test.mjs
node experimental/pressure-review/stop-audit/show.mjs
node experimental/pressure-review/stop-audit/show.mjs experimental/pressure-review/stop-audit/repro/long-run.json
node experimental/pressure-review/stop-audit/show.mjs experimental/pressure-review/stop-audit/repro/long-run-extra-rest.json
```

The first `show.mjs` command prints the tested WASM hash and the full tables.

## Limits

- One straight horizontal pipe size with a double-acting line stop. Guides, risers, bends, tees and several stops are not covered.
- No friction, so there is no slip history or competing equilibrium.
- Linear bars and small displacements. The solver warns that second-order effects may matter in the compressed conditions, and the reference does not include them.
- Constant material properties. No stop flexibility, impact, wear or measured loads.
- The reports and workbench tables were not checked for this model.
