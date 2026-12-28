# CAESAR II unresolved fittings: population and effect on the compared ends

**25 December 2026 · Diagnostic on `dc715c8`, six local pairs (A to F)**

The independent counts below were checked again with the rebuilt WASM and matched the new directed `fittingChecks` labels on 216 expansion rows, 164 with different factors by the audit criterion. The product notes inventory refers to the earlier build. The new **Check fittings** filter also names changes outside the catalogue and untyped junctions. The UI's separate **Bending mismatch** filter uses rounding to three decimals, whereas this study uses the relative test below.

The input identifies potential fitting issues before any load results are read. On the six pairs, all 164 expansion end results outside bends where the two sides use different factors lie on an end flagged this way. 37 of those 164 pass the stress screen, so the comparison does not reveal them. One population, size changes whose length is not the catalogue length, is not named by any product note in E, where it holds 16 expansion peaks.

Nothing was fitted, no factor was guessed and no tolerance was changed. Only aggregates are reported.

## Method

[fitting-coverage.mjs](../experimental/caesar-mechanics/fitting-coverage.mjs) works in three steps.

1. **Input alone.** Each node goes into at most one population. Every pipe end at that node is a flagged directed end. For a size change whose body the gate measures, the far end of the body is flagged too.
2. **Comparison report.** Each flagged end is looked up in every expansion and sustained case. It is counted as passing, between or a peak. For expansion cases the printed reference factor is compared with the calculated one.
3. **Product notes.** The node lists of the importer and solver notes in the same report say which flagged nodes the product names today.

| Population | Rule, from the input only |
|---|---|
| Typed record, two elements | A `SIF` record with a type code at a node with fewer than three elements, which the importer leaves at a unit factor |
| Blank record | A `SIF` record with no type code. Split by entered values or empty, and by number of elements |
| Junction without type | Three or more elements meet and the node has no record |
| Size change | Two elements of different outside diameter meet with no `REDUCER` record. Split by the importer's catalogue gate: candidate, length outside catalogue, large end not listed, small end below range, offset, not measured |
| Control | Typed records the importer reads from a table |

A record outranks topology, so a blank record at a junction is counted as a blank record. The catalogue is read from the importer source and not restated. Type codes are grouped as the importer groups them and are not interpreted further.

The pass limit is the existing stress screen, 1 MPa plus 5 % of the reference. A peak is a difference above 10 MPa, as in the earlier audits. Factors are compared in expansion cases only. Sustained indices are a different quantity.

## Population found

Model B has no expansion case and no unresolved node. Its eleven records are all read by the importer.

| Population | Model | Nodes | Flagged ends | Nodes named by a product note |
|---|---|---:|---:|---:|
| Typed record (branch type), two elements | D | 5 | 10 | 5 |
| Blank record, empty, two elements | D | 6 | 12 | 6 |
| Blank record, empty, three or more elements | E | 1 | 3 | 1 |
| Junction without type, no record | C, F | 2, 1 | 6, 3 | 2, 1 |
| Size change, catalogue candidate | A, D, E, F | 1, 4, 4, 1 | 2, 11, 10, 2 | all |
| Size change, length outside catalogue | C, E | 2, 3 | 4, 8 | 2, **0** |
| Size change, large end not listed | C | 2 | 6 | **0** |

Flagged ends are 2 of 24 pipe ends in A, 16 of 38 in C, 33 of 152 in D, 21 of 362 in E and 5 of 382 in F.

## Effect on the expansion ends

Counts are end results, one per flagged end and expansion case. "Factor differs" means the calculated bending factor is not the printed one.

| Population | Model | Compared | Pass | Between | Peaks | Reference factor above one | Factor differs | Pass with factor difference | Worst, MPa |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Typed record, two elements | D | 18 | 0 | 4 | 14 | 18 | 18 | 0 | −22.8 |
| Blank record, empty, two elements | D | 24 | 24 | 0 | 0 | 0 | 0 | 0 | +0.8 |
| Blank record, empty, three or more | E | 15 | 0 | 1 | 14 | 0 | 15 | 0 | +87.7 |
| Junction without type | C | 12 | 0 | 4 | 8 | 0 | 12 | 0 | +75.6 |
| Junction without type | F | 12 | 7 | 5 | 0 | 0 | 12 | 7 | −5.0 |
| Size change, candidate | A | 2 | 1 | 0 | 1 | 0 | 0 | 0 | +31.2 |
| Size change, candidate | D | 20 | 7 | 4 | 9 | 16 | 16 | 3 | −100.8 |
| Size change, candidate | E | 50 | 16 | 16 | 18 | 40 | 40 | 14 | −116.6 |
| Size change, candidate | F | 8 | 2 | 3 | 3 | 8 | 8 | 2 | −22.1 |
| Size change, length outside catalogue | C | 8 | 8 | 0 | 0 | 0 | 0 | 0 | 0.0 |
| Size change, length outside catalogue | E | 35 | 3 | 16 | 16 | 30 | 35 | 3 | −118.9 |
| Size change, large end not listed | C | 12 | 12 | 0 | 0 | 0 | 8 | 8 | 0.0 |
| Control, typed record at a junction | D, E, F | 10, 110, 36 | 10, 65, 25 | 0, 37, 11 | 0, 8, 0 | 10, 95, 36 | 0 | 0 | +13.8 |

Nine flagged expansion end results have no comparable stress row (4 in D, 5 in E). Twelve more belong to the control (2 in D, 10 in E).

### Blank and typed records behave differently

- **Typed, two elements.** The reference intensifies all 18 compared results and the calculated side stays at one. None passes.
- **Blank and empty, two elements.** The reference prints a unit factor on all 24 results and both sides agree. Ignoring these records matches the reference here.
- **Blank and empty at a junction.** The reference prints a unit factor on all 15 results. The calculated side intensifies them as an undeclared tee. 14 are peaks, all positive.
- **Junction with no record.** Same direction as the blank junction: reference at one on all 24 results, calculated factor above it.
- **Blank with entered values.** None of the six inputs has one. Untested.

### Ends that pass and should still be flagged

80 flagged expansion results outside the control pass the screen.

- **37 pass with a different factor on the two sides** (8 in C, 3 in D, 17 in E, 9 in F). They pass because the end is lightly loaded in these cases. On 20 of them the reference intensifies and the calculated side is at one (3 in D, 15 in E, 2 in F).
- **43 pass with equal factors.** 24 are the empty blank records of D. The rest are size-change ends where both sides print one.

The flag can therefore be raised from the input for every population in the first table, whatever the stress result. The evidence supports a different wording per population:

| Population | What the input supports saying |
|---|---|
| Typed record, two elements | A fitting is named and no factor is applied. Reference intensified every compared end |
| Blank record, empty, two elements | Record without content. No effect seen in the reference. Informative only |
| Blank record or no record at a junction | The intersection is not typed. The applied factor is an assumption, and the reference used one |
| Size change, any gate outcome | No reducer record. The gate outcome says whether a catalogue body exists, not what the reference did |

## Coverage

| Expansion end results | Flagged, outside the control | Control | Not flagged |
|---|---:|---:|---:|
| Compared | 216 | 156 | 3427 |
| Factor differs | 164 | 0 | 108, all on bend ends (6 in D, 102 in E) |
| Peaks | 83 | 8 | 38 (37 in E, 1 in F) |
| Peaks with a factor difference | 80 | 0 | 0 |

- Outside bends, every factor difference is on a flagged end, and the control has none.
- The 38 peaks that are not flagged have equal factors. They are end action differences, which this audit does not address.
- Sustained cases: 18 flagged end results are peaks (4 and 2 in C, 2 and 8 in E, 2 in F). No sustained peak exists outside the flagged ends or in the control, in any of the six models.

## Defects found

1. **Size changes with a length outside the catalogue are not named.** E has three such nodes and eight ends. No importer or solver note lists them. They hold 16 expansion peaks, up to −118.9 MPa, and the reference intensifies 30 of the 35 compared results. The reducer note lists catalogue matches only.
2. **Size changes whose large end is not in the catalogue are not named.** Two nodes in C. The factor differs on 8 of 12 results. The ends carry almost no stress in these cases, so nothing shows in the comparison.
3. **In C the length-outside nodes are named by a solver note only.** No import note lists them, so the two notes cover different nodes in different models.

## Limits

- Six pairs. Blank records with entered values, typed records of a class the importer does not read, and the gate outcomes "small end below range", "offset" and "not measured" do not occur in them.
- The typed two-element population comes from one model and one type class.
- "Named by the product" reads the notes of the comparison report. Other surfaces of the web application were not inspected.
- The far end of a size-change body is flagged only when the gate measures the body. For other size changes only the ends at the node are flagged.
- A size change at a node that also has a record or three or more elements is counted under the record or junction.
- Passing and peak counts depend on the load cases in each export. A flagged end that passes here may not pass under other loads.
- The calculated factor is the bending factor of the comparison report. The audit does not say which side is right.

## Reproduce

```
node experimental/caesar-mechanics/fitting-coverage.mjs crates/piping-interop/src/caesar_xml.rs <input.xml> <output.xml> [more pairs]
node --test experimental/caesar-mechanics/fitting-coverage.test.mjs
```

With an input alone the tool prints the population and the flagged end counts. The tests use an invented line.
