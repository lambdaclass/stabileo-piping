# Twin pumps and exchanger HX-201

Open **Model → Examples → Twin pumps & exchanger**. The workbench solves the model locally and loads the visual catalog and the steel reference. This exercise uses synthetic equipment records and deliberately leaves one design deviation visible.

## Trace the flow

The hot water model has three numbered DN150 lines and two pump bodies. Follow the runs from the fixed-head header at N1, through both operating pumps and into the exchanger at N17. Follow the return from N46 back to N1.

| Line | Service | Runs | Pipe centreline |
| --- | --- | ---: | ---: |
| HW-101 | Pump suction | 14 | 16.8 m |
| HW-102 | Pump discharge | 29 | 32.0 m |
| HW-103 | Exchanger return | 18 | 39.4 m |

The model imposes a 44 L/s withdrawal at N17 and an equal injection at N46. Each pump carries 22 L/s in this symmetric hydraulic layout. The fixed-head node sets the pressure reference. The model assumes water at 150 °C on both sides. It does not predict exchanger pressure drop, heat transfer or the operating flow of an unrestricted circuit.

## Review three decisions

1. **Model → Equipment → Nozzle loads**. HX-201 has one 3.2 m shell, 1.2 m in diameter, with opposing nozzles 4.6 m apart. Select the register to see the two pipe terminals. The loads table keeps operating and sustained cases separate at each nozzle. Only global FX and MY have example limits. The other four components remain unchecked. Each pipe ends at its own anchor, so the shell transfers no stiffness between ends. See [equipment and nozzles](PLANT_EQUIPMENT.md).
2. **Model → Pipe classes → Line check**. Filter for E11. The example control valve is within its entered operating limits. Its datasheet permits 15.5 bar(g) up to 180 °C. The design case calls for 16 bar(g) at 160 °C and the piping class permits 18 bar(g). The valve determines the deviation. To try an alternate record, edit both the source and limit in **Class rules** and apply the change. The missing branch detail at N10 remains a separate finding. All nine valve and flange records use invented values for this exercise. No pressure limit is inferred from a class number. See [project rules](PIPING_CLASSES.md).
3. **Deliverables → Line sheets → HW-103**. The saved plan splits at N61 and N62. W-01 and W-02 are field welds at these boundaries. W-03 is a shop weld at N63 inside the third spool. Only the three explicit entries count. The **Fittings** tab counts five modelled elbows and leaves the five corresponding hydraulic loss entries blank. Choose **Line package HTML** for all sheets and registers for this line. Export HW-102 separately to see the valve deviation. See [line sheets](LINE_TAKEOFF.md) and [fitting quantities](LINE_FITTINGS.md).

## Locate a change in support contact

In **Deliverables → Line sheets**, select **HW-102 → Supports**. At N30 the sustained case has a closed seat. The operating case opens it by about 1.123 mm. Click N30 to locate it in 3D. Reopen the sheet on **HW-103** to inspect the smaller opening at N48 (about 0.049 mm). The [dimensioned return drawing](LINE_DIMENSIONS.md) shows the 24 m header in three 8 m sections.

The [station assessment](STATION_STRUCTURE.md) accounts for all 27 support points. A search within 250 mm of steel matches 15 seats, each 240 mm above the member axis. Six points belong to equipment and six still need a load path. The export includes the moment from the offset. A geometric match alone cannot establish a connection.

Choose **All runs → Supports → Load paths → Unassigned** to locate the six points. N14 carries about 5.16 kN downwards in OPE. Under **Beam candidate**, check the 14.15 mm insulation overlap at the seats.

A [separate synthetic steel scenario](STATION_STEEL_SCENARIO.md) assumes fixed bases and weightless seat arms. It leaves equipment and unmatched loads outside the steel analysis. Its results never replace the source project.

The structural overlay has 118 members for visual coordination. It has no capacity or stability result. Project checks can remain open even when the hydraulic and stress calculations converge. Drawings, welds and quantities are for planning review only.

## Reopen the files

The built-in example loads the [network](examples/industrial-station.json), [visual catalog](examples/industrial-station.catalog.json) and [steel reference](examples/industrial-station.frame.txt) together. When opening the network file directly, load the other two files separately from **Visual catalog** and **Structure**. The saved network includes nozzle records, line assignments, project rules and the return weld plan.

From the web directory, run the integration checks with a built WASM module and Playwright Chromium installed.

```sh
npm run build
node --test tests/industrial-station-ui.test.mjs tests/line-supports*.test.mjs
```

## Compare a support layout

Open **Model → Examples → HX-201 · proposed seats**. It loads the same pipe network, pump duties and equipment records with an alternative steel reference. The original **Twin pumps & exchanger** example remains available for comparison.

- In **Structure → Check clearances**, select **All declared geometry**, enable **Insulation**, set the margin to 0 mm and scan. The 54 pipe runs and six component envelopes give zero overlap pairs with the 130 profiles. No handwheel rim dimensions are available for the seven valves. A positive installation or maintenance margin is a separate check.
- In **All runs → Supports → Load paths**, inspect N3, N10, N14, N40 and N41. The 20 proposed beam seats have a 25.85 mm nominal gap to insulation. Open **Path totals** to see which loads go to steel. N10 is open in both cases. The model retains the seat for other load states.
- N1 remains **Unassigned**. The [structural report](STATION_STEEL_SCENARIO.md#proposed-seat-alternative) lists all six components for the header designer. Its anchor and the six equipment connections are outside the steel solve.

The structural reference is separate from a saved piping project. Reopen the example to restore its reference. Choose **Structure → Moving supports** to compare fixed and moving seats under operating loads. In **HX-201 · proposed seats**, choose **Structure → Station studies** for [thermal histories, wind, stiffness and seismic comparisons](STATION_OPERATING_STUDIES.md#station-studies-in-the-workbench).

## Compare the platform braces

Open **Model → Examples → HX-201 · braced platform** to inspect the [seven diagonal struts](examples/industrial-station.braces.txt) below the platform. The example retains the proposed seats, pipe network and equipment. Its 137 steel members clear the 54 insulated runs and six declared envelopes in the zero-margin scan. The scan omits seven valve handwheel rims and the space a worker needs to use the platform.

For the [platform load comparison](STATION_STEEL_SCENARIO.md#platform-comparison), run the following from the repository root with WASM built.

```sh
node experimental/station-structure/report.mjs --seats > hx201-review.html
```

The report compares the two steel layouts with the same operating pipe loads and three illustrative platform loads. Review M60, the anchors and the shoe contact states before drawing any conclusions about the layout. The steel model remains on hold.
