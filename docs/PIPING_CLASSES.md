# Piping classes

Define the project's piping classes and compare numbered lines with them. The check reads model data and the rules you enter. It does not certify a line, select components or verify that a rule matches its source document.

The workbench supplies no limits. Enter every size, fitting rule and pressure limit from your project specification.

## Check a line

1. Give the runs a line number and a piping class in the [line schedule](LINE_SCHEDULE.md#assign-line-numbers). Class names are case-sensitive.
2. Open **Model → Pipe classes**. On **Class rules**, choose **Define …** for a class that the line list uses, or **Add class**.
3. Enter the revision and the source document. The size and fitting rules have one source. The pressure and temperature limits have another.
4. Add the allowed sizes. Each row allows its schedules with one material over a DN range. Add another row for another combination.
5. Set the fitting rules and the limits. Leave a rule as **Not defined** if the specification does not cover it.
6. Open **Line check**. It previews the draft. Select a status to filter the runs.
7. Choose **Apply rules**. Reopen the dialog to export the results.

## Results

A run takes its worst status.

| Status | Meaning |
|---|---|
| Deviation | A recorded value conflicts with an entered rule |
| Missing data | The model or the class source lacks something the check needs |
| Rule not defined | The class has no rules, or none for something on the run |
| No line number | The run is not assigned to a line |
| Within rules | Every check found data, a rule and a source, with no conflict |

## What is compared

- **Size** compares DN, schedule label and material name, as one combination. Schedule labels must match. STD and 40 are different entries. A recorded section replaces the schedule in the analysis, so its run is flagged for review.
- **Bends** compare centreline radius divided by nominal pipe size (NPS). A 1.5 minimum on DN150 is 228.6 mm. Radii may be up to 0.5 mm below the minimum to allow for rounding.
- **Miters, branches and joints** use the recorded types at the run or its end nodes. An untyped branch and a corner without a bend are missing data. Hydraulic loss entries do not count as fittings.
- **Temperature and pressure** cover every operating condition, in °C and bar(g). A limit row applies up to its temperature. Between rows the hotter row applies. There is no interpolation. A recorded run fluid temperature is checked too.
- **Solved pressures** at both end nodes are checked against the limit at each condition temperature. Without them, a network with a pump shows missing data because the recorded condition may exclude the pump head.

## Check the remaining wall against a project rule

Under **Class rules → Sizes and fittings**, use the three optional fields on a size row together. Leave all three blank to omit this check. Use the project specification as the source for the minimum remaining wall, mill tolerance and minimum corrosion allowance. For a different requirement on one size, split the DN range into distinct rows. The editor rejects overlapping rules that disagree for the same DN, material and schedule.

The workbench uses the recorded section when present. Otherwise it looks up the nominal wall for the exact catalogue size. An invalid recorded section cannot fall back to a catalogue wall. A recorded section still requires confirmation of its schedule. The section corrosion allowance takes priority over the network allowance, including an explicit zero. If neither is present, the comparison labels the model default of zero.

The check subtracts the specified manufacturing tolerance from the nominal wall, then deducts the model corrosion allowance. It compares this remaining thickness and the corrosion allowance against their respective minima. A shortfall in either gives a size deviation. A missing source or unavailable thickness prevents a result of **Within rules**.

To reproduce a small deviation, open the [cooling water review](examples/cooling-water-review.json). In the DN150 row enter 5.25 mm minimum remaining wall, 12.5% mill tolerance and 1 mm minimum corrosion allowance. Filter **Line check** to E1. The catalogue wall is 7.11 mm and the network has a 1 mm allowance. The remaining thickness is 7.11 × 0.875 − 1 = 5.22125 mm, a shortfall of 0.02875 mm against this illustrative requirement. The corrosion allowance itself meets its minimum.

These fields only affect the class review. They leave the solver settings, loads and pressure checks unchanged. The comparison does not calculate a code-required wall or estimate in-service metal loss.

## Try a pressure deviation

Open the [cooling water review](examples/cooling-water-review.json). The DEMO class uses an invented 5 bar(g) limit through 60 °C. The recorded operating pressure is 3 bar(g). The solved discharge reaches about 5.72 bar(g) at the pump. The check identifies all 11 discharge runs as deviations. Seven suction runs are within the example rules. The pump has no line number and needs separate equipment review.

A run-specific pressure and temperature pair in the matching structural case takes precedence over that condition’s general values. Solved end pressures are also checked at the run fluid temperature if one is recorded. The workbench compares its available hydraulic solution against the entered limits. It does not solve a separate hydraulic scenario for each temperature.

## Design scenarios

A design scenario is an optional pressure and temperature that occur together on one line, such as a blocked outlet. Add it under **Class rules → Design scenarios**.

1. Enter a scenario name and the exact line number.
2. Enter the gauge pressure in bar(g) and the simultaneous temperature in °C.
3. Enter the source document. A scenario without a source cannot pass.
4. Open **Line check**. The **Design scenarios** column and filters appear once a class in use has a scenario.

The entered pressure is compared with the class limit at the entered temperature, for every run on the line. The worst scenario sets the design result. It does not change the run status, which covers class rules and operating conditions only. Read both.

A missing scenario is never a design approval:

- A line without a scenario shows **Missing data** if its class has scenarios for other lines.
- If the class has no scenarios, the design check does not run. The run status then says nothing about design conditions.
- A scenario whose line has no run in the class is listed above the table. It also gives every run in that class a **Missing data** design finding.
- Pumps and other components, and valves or flanges without a datasheet record, need a datasheet review even if the pressure is within the class limit.

### Try a blocked outlet on P-101

1. Open the [cooling water review](examples/cooling-water-review.json) and choose **Model → Pipe classes → Class rules**.
2. Under **Design scenarios**, choose **Add design scenario row**.
3. Enter `Blocked outlet`, line `CW-102`, 6.5 bar(g), 40 °C and source `Invented example`.
4. Open **Line check**. The 11 discharge runs show a design deviation against the invented 5 bar(g) limit. The seven suction runs show missing data because CW-101 has no scenario.
5. Add a second scenario for `CW-101` at 4 bar(g) and 40 °C with a source. The suction runs are now within the example limit.

These pressures are invented. Take real values from the pump curve, relief settings and design basis.

## Review valve and flange datasheets

Record the rating of each in-line valve or flange and compare it with the class and the project conditions. Find the section under **Class rules → Valves and flanges**. Enter every value from your documents. The workbench does not derive a pressure limit from a rating class.

1. Under **Accepted component**, list each rating class and body material that the project class accepts, with its DN range. These rows use the source of the size and fitting rules.
2. Choose a run and select **Add datasheet**. Only valve and flange runs assigned to this class appear.
3. Enter the document, revision and page, then the rating class, body material and DN from the datasheet.
4. Enter the lowest temperature and the pressure limits. Each row applies up to its temperature, with no interpolation.
5. Open **Line check**. The datasheet findings start with **Datasheet:**.

The review makes these comparisons:

- **Size** compares the datasheet DN with the model, and the rating and material with the accepted rows. Rating classes ignore letter case. `150` and `Class 150` are different entries. Materials must match exactly. A valve or flange datasheet leaves the modelled run’s schedule, section, wall and corrosion checks in force. Those checks concern the run section and do not establish component body thickness.
- **Limits** compares every operating condition, solved end pressure and run fluid temperature with the datasheet limits. The class limits still apply separately.
- **Design scenarios** compares each scenario on the line with the datasheet limits as well as the class limits. This result also requires a sourced component record with matching DN and an accepted rating and body material.

A missing source, size, rating, material or limit prevents a result of **Within rules**. That result means only that the entered values agree. It is not an approval of the component.

### When the run changes

A record keeps the run number, type, tag, line, DN, schedule, model material, valve control type and end nodes. If any of them changes, the record is out of date. The run then shows **Missing data**, and the old values are not compared. Check the datasheet against the run, then choose **Datasheet still applies** or correct the record. Moving a node or changing a pressure does not make the record out of date, because the comparison uses the current values.

A record whose run was deleted, moved to another class or changed to another type is listed above the **Line check** table.

## Files

- **Export rules JSON** and **Import rules JSON** move classes between projects. An imported class replaces one with the same name. Others stay. Nothing changes in the project until you apply.
- **Export results CSV** has one row per run, including unassigned runs and equipment. Extra rows labelled **Unmatched datasheet** identify records without a matching component and explain why they were excluded. It records the class revision, both sources, all findings and the SHA-256 of the network. It ignores the filter on screen.
- When any run has a wall check, the CSV adds the thickness and allowance sources, input values, minima, remaining wall and result. The printable line package includes the corresponding register. Standalone class files with wall rules use version 2 so older importers reject them. Other class files keep version 1.
- Class files with accepted ratings or datasheets use version 3. When a class in use has either, the results CSV adds the datasheet result, design result, source, values, recorded run and changes at the end.
- Review imported datasheets in another project. A record matches a run by its recorded identity, so a copied model with the same runs accepts it.
- When a class in use has design scenarios, the CSV also includes scenario counts, results, findings and sources at the end.

## Limitations

- Operating conditions are not design conditions. Pump shutoff, surge, relief settings, hydrotest and occasional allowances are not calculated. Enter a design scenario to compare a known value with the class limits.
- A scenario applies one pressure to the whole line. It adds no static head or pump head, so enter the highest pressure on the line. It is not compared with the operating or solved pressures.
- The [line sheets](LINE_TAKEOFF.md) report operating and design findings separately. The printable package lists the scenario findings and sources for each run.
- Pumps, rigid links and other in-line components always need review. Valves and flange runs need a [datasheet record](#review-valve-and-flange-datasheets).
- The flange review covers runs recorded as flanges. A flange that is only a joint type on a pipe run has no datasheet record.
- A datasheet record is one comparison per run. It does not cover end connections, valve trim, seats, actuators, a mating flange with a different rating, or external loads on the flange.
- Gaskets, bolting, weld requirements and fluid service remain outside this check.
- Vacuum is reported as not defined. A run pressure recorded as absolute is flagged, not converted.

## Tests

Run the tests from the web directory.

```sh
npm run build
node --test tests/piping-class.test.mjs tests/detail-review-ui.test.mjs
```

The tests assign the [P-101 example](examples/cooling-water-p101.json) to two lines. Their class values are invented to exercise the comparison and are not a piping specification.
