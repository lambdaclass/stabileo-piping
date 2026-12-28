# CAESAR II reducers: an independent source for the records the XML drops

**26 December 2026 · Follow-up to the [section evidence](CAESAR_SECTION_EVIDENCE.md), the [reducer audit](CAESAR_REDUCER_AUDIT.md) and the [peak group](CAESAR_PEAK_GROUP.md), on `e4f5f4f`**

Diagnostic. Input export, output export and one report of the reference. No Stabileo run, no default change. Nothing here is a statement about what a code requires, and nothing was adjusted to the reference.

## Question

The section evidence left one to end in D and one in E as `external`: the printed bending and torsion imply a wall that the XML does not hold. Is there a source other than the printed stresses that gives the modeled wall and taper geometry of those reducers? If not, what exactly is missing?

## What was searched

Private material only, read in place, none of it copied.

| Source | D | E |
|---|---|---|
| Input and output XML | yes | yes |
| Reducer table in a miscellaneous-data report of the reference | **yes** | no |
| Neutral file of the same model | no | no |
| Neutral file that contains the model (shared run of element vectors) | no | no |
| Component file, isometric, input echo or database export | no | no |

- The neutral files on disk hold reducer records, 66 in 22 files, some of them copies of one another. None is D or E. The longest run of consecutive element vectors that D or E shares with any of them is four elements, out of 96 and 287. That is chance level for short standard lengths.
- No input XML of the six pairs has a reducer record, and no output XML has a reducer table.
- The one report with a reducer table belongs to D. It lists, for each reducer, both diameters, both walls, cone angle, knuckle radius, small-end length and the factors. It is an echo of the record the reference solved with. It is not a stress.

## Method

[fitting-sources.mjs](../experimental/caesar-mechanics/fitting-sources.mjs) reads the reducer table, links each row to the input by its node pair and its two diameters, and classifies:

1. Each wall as `asInput` or `other`, against the body and its only continuation.
2. The cone angle as `default` (what the repository equation assumes), `bodyLength` (a straight cone over 0.6 of the body's length) or `other`. Knuckle radius and small-end length as `default` or `other`.
3. Whether the repository equation on the row's own data gives the factor the row lists.

With the output export it adds whether the row's far section closes the modulus that `section-evidence.mjs` reported as a conflict, and whether the factor printed at the body is the row's or the one the input defaults give. Only one input body with a unique continuation and one report record can establish a link. Duplicate records are withheld. Output values do not select a record. The printed factor comparison requires an identical factor in both planes at both ends in every expansion case with moments. A missing or duplicated row withholds that comparison.

## Findings for D

| Reducer table against the input | Rows |
|---|---:|
| Rows, all linked to a gated body | 4 of 4 |
| Own wall as the input | 4 |
| Far wall as the input | 3 |
| Far wall another value | 1 |
| … that value held by any element of the input | 0 |
| Cone angle: repository default | 2 |
| Cone angle: body length rule | 2 |
| Knuckle radius and small-end length: default | 4 |
| Repository equation on the row gives the listed factor | 4 |
| Repository equation on the input with defaults gives it | 1 |
| Rows flagged as user-overwritten factor | 0 |

| Against the output | |
|---|---:|
| To-end conflicts | 1 |
| … on a body whose row has another far wall | 1 |
| … closed by the row's far section, to 0.5 % | 1 |
| Supported to ends whose row has another far wall | 0 |
| Printed factor equals the equation on the row | 4 of 4 |
| Printed factor equals the equation on input defaults | 1 of 4 |

- **The conflict in D is confirmed by input.** The record holds a far wall that differs from the next pipe's and that no element of the XML has. That wall closes the modulus the printed stresses implied. The earlier `external` verdict is now supported by a source that is not a stress.
- **The recorded cone angles explain two more factors in D.** Their walls equal the input. Their angle is the body-length rule, about half the repository default for that size pair, which is what the exploratory fit of the audit had suggested. The rule needs only the two diameters and the body length, all of which the XML holds.
- The XML does not say which angle a record holds. Two rows carry one value and two the other, all four bodies are eccentric by the gate, and no field of the export separates them. Whether the body-length value is the reference's own default or was typed is **not established**. Only one model shows it.
- With the row's data the repository equation gives all four listed factors. This accounts for the four observed factor differences or agreements using the recorded geometry.

## E: what is missing

The available E files lack the reducer records. The [two sustained and five expansion checks](CAESAR_SUSTAINED_EVIDENCE.md) support a section conflict. They cannot establish the actual fitting. A miscellaneous-data report with the reducer table, native or neutral model, or input echo could establish the modeled dimensions. The installed fitting needs a traceable drawing or data sheet. The body in question fails the length gate, so its length is also unconfirmed as a catalogue reducer.

## Do symmetry or wall inheritance force the diagnosis?

No.

- In D the far wall of the conflicting body is entered in the XML, not inherited, and the record still differs from it. A size change with both walls entered can therefore carry a third wall in its record. Entered walls do not rule a conflict out.
- The opposite also holds: three records equal the input, and one far section in E inherited across a size change is supported by the output.
- The same size pair appears twice in D in opposite directions with identical rows. Direction changes which end is the far one. It does not change the record.
- So neither inheritance nor symmetry decides the record. The input can only flag that a size change exists. The record has to be read from a source that holds it.

## What follows

- `sectionConflict` stays a warning and the import stays as it is. A reducer table, when the user has one, is the source to ask for. Reading it into the comparison is a possible next step and was not done here.
- The body-length cone angle is a candidate for the report-only sensitivity, next to the default. It should not replace the default on one model.
- For E, ask the owner of the model for the report or the native file.

## Run it

```sh
node experimental/caesar-mechanics/fitting-sources.mjs INPUT.XML MISC_REPORT.TXT [OUTPUT.XML]
node --test experimental/caesar-mechanics/fitting-sources.test.mjs
```

The output is aggregated and holds no names, paths, node numbers or dimensions. It does not need the WebAssembly package.

## Limits

- One report, one model, four rows. The table is the reference's echo of its records, not a data sheet. It does not establish the installed fitting.
- The equation on explicit geometry was transcribed from the audit's probe and not checked against the code text. The 0.6 in the body-length rule was found by comparison with the table, on two identical rows. No document on disk was checked for it.
- A row is linked only when its node pair is an element with a single continuation and both diameters agree to 0.1 mm. A table in units other than millimetres or inches is not read.
- The search for a containing neutral file compared element vectors only, in millimetres and inches. A copy with renumbered nodes would be found. A copy with re-split elements would not.
- The tests use invented lines and rows. They cover the table reader with stray bytes, a page end, inch units and a missing unit line, both directions of a body, a wall the input holds elsewhere, rows that do not link, the three cone-angle classes, a factor the equation does not give, the user flag, and the closure of a conflict by the row's section and not by the input's.
