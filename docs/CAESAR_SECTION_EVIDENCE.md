# CAESAR II section conflicts at reducer ends: reading, candidates, external data

**25 December 2026 · Follow-up to the [reducer audit](CAESAR_REDUCER_AUDIT.md), on `dc715c8`**

Diagnostic. Input and output exports only, no Stabileo run, no default change. Nothing here is a statement about what a code requires, and no printed result sets a section, a wall or a factor.

## Question

The `reducerEnds` table marks an end with `sectionConflict` when the reference's printed bending and torsion imply one section modulus that is neither the body's nor the next element's. Three ends carry it, one each in A, D and E. Does the way the wall is read or inherited, or the order of the elements, produce any of them? Is there a candidate section that the XML alone justifies? Or is a value needed that the export does not carry?

## Method

[section-evidence.mjs](../experimental/caesar-mechanics/section-evidence.mjs) answers in three steps that do not feed a solve.

1. **Reading.** Diameter and wall are scaled with their own unit factors and carried in file order, as the importer does. Each element keeps whether the field was entered or blank. Two conditions are counted: a blank wall that crosses a size change (diameter entered, wall repeated from the file predecessor), and a blank field taken from a file predecessor that is not connected while a connected element has another section. Only the second lets element order decide a section.
2. **Candidates.** A fixed family of sections that the input already holds is declared before the output is read: the body, the next element, the first pipe past a rigid neighbour of the same diameter, the element after the next, the upstream element, the file successor and predecessor, each diameter with the other wall, and a far bend's fitting thickness. A conflict is confirmed only when bending and torsion agree, the two printed factors are equal and all loaded cases agree. Then one closing section is `xmlCandidate`, two distinct ones `ambiguous`, none `external`. Closing means 0.5 % on the modulus.
3. **External.** For a to end with no candidate, the wall on the far diameter that gives the modulus is put into the repository equation and compared with the printed factor to 0.2 %. Modulus and factor are independent printed quantities.

Two controls run on the same data. Every supported end is a negative control of the conflict test. Each conflict is also offered the families of the other bodies of its model, less its own sections. A closure there is chance.

Bodies are those the importer's gate measures as candidates or rejects on length only, which is what `reducerEnds` covers.

## Findings

| | A | D | E | F |
|---|---:|---:|---:|---:|
| Bodies | 1 | 4 | 7 | 1 |
| From ends supported | 1 | 4 | 7 | 1 |
| To ends supported | 0 | 3 | 6 | 1 |
| To ends in conflict | 1 | 1 | 1 | 0 |
| … verdict | `xmlCandidate` | `external` | `external` | |
| … wall of the assumed far section | inherited across the size change | entered | entered | |
| Chance closures over trials | 0 of 0 | 0 of 7 | 0 of 5 | |

B has no expansion case with moments. C's two bodies carry no load.

### Reading and order

- The three unit factors agree in all six inputs. The module and the importer carry blank fields the same way.
- **Element order produces none of the three conflicts.** In D the next element is far from the body in the file, but its diameter and wall are both entered, so nothing depends on where it sits. In A and E the next element follows the body directly. Elements whose section the order does decide exist in B, E and F (one, two and two), and none is a body or a far section studied here.
- **Wall inheritance produces one, in A.** There the neighbour is a rigid element with an entered diameter and a blank wall. Its wall is the body's, carried across the size change. This is a faithful reading of the file. It is not a section anyone entered for that diameter.
- Inheritance across a size change does not by itself mean a conflict. One far section in E is inherited the same way against a pipe and is supported.

### A: a candidate from the XML alone

The pipe past the rigid neighbour keeps the neighbour's diameter and has an entered wall. Its modulus closes both the bending and the torsion of the reference. No other family member does.

| To ends against a rigid neighbour | A | D | E | F |
|---|---:|---:|---:|---:|
| Ends | 1 | 1 | 3 | 1 |
| Pipe past the rigid run found, same diameter | 1 | 1 | 3 | 0 |
| … and it is another section than the neighbour | 1 | 0 | 0 | 0 |
| … reference closes on the pipe past the rigid | 1 | | | |
| … reference closes on the neighbour | 0 | | | |

- The rule "take the far section from the first pipe past a rigid run, not from the rigid element" agrees with the reference at all five ends where that pipe exists, and "take the rigid element as read" at four. Only A tells the two apart, in one case of one model. In F no such pipe exists and the neighbour as read is supported, so the rule needs that fallback.
- The rule has a reason that does not come from the output: a rigid element has no pipe section of its own, and here its wall was never entered. The output corroborates it once. That is a hypothesis to confirm with a second model, not an established behaviour.
- It does not explain A's factor. The reference printed a unit factor and the repository equation gives a factor well above one with either wall.

### D and E: a value the export does not carry

- No family member closes. No section of the model and no wall of the model on either diameter closes either (checked outside the module). The far bend in D gives no fitting thickness. Mill tolerance fields are blank.
- In both, one wall on the far diameter reproduces the modulus **and**, through the repository equation, the printed factor to 0.2 %. With the wall the XML holds the equation is several percent off. Two independent printed quantities agree on one wall that is nowhere in the input.
- This is consistent with a second wall in a reducer record that the XML export drops. It cannot be recovered from the input. The body in E is one the gate rejects on length, so it is not imported as a reducer in any case.

## What follows

- `sectionConflict` stays a warning. D and E need the native file or the fitting's data sheet.
- For A, a far section taken past a rigid run is a candidate for the `reducerEnds` sensitivity only, where it would move one end. It should not enter the import or a design check on this evidence.
- No reading defect was found in the importer.

## Run it

```sh
node experimental/caesar-mechanics/section-evidence.mjs INPUT.XML OUTPUT.XML
node --test experimental/caesar-mechanics/section-evidence.test.mjs
```

The output is aggregated and holds no names, paths, node numbers or dimensions. It does not need the WebAssembly package.

## Limits

- Six historical pairs, thirteen loaded bodies, three conflicts. Each conflict rests on one or two loaded cases.
- The family is finite and was chosen by judgement. A section outside it that the input holds would be reported as external. The wider search over all model sections and walls was run once by hand and is not part of the module.
- The chance control has few trials (none in A, which has one body), so it bounds chance closures weakly.
- The implied wall assumes the next element's diameter. Agreement of the equation with the printed factor uses default taper geometry and is not evidence of what a record contained.
- The tests use invented lines. They cover the unit factors and inheritance flags, both sides of the order test, the family and its rigid-run stop, the positive and negative rigid-neighbour cases, an external wall with and without the factor agreeing, every way a single component fails to confirm a conflict, an inherited wall that is supported, and the chance control.
