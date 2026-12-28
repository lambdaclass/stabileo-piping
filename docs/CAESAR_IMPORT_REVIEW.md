# CAESAR II XML import review: intersections

The XML input export nests `SIF` records in the elements. The importer reads their node and type, and maps types 1–6 to a branch type and 11–13 to a joint SIF. This review covers what those records leave open. It uses input exports only; no assumption is taken from CAESAR II output.

## What changed

| Input | Before | Now |
| --- | --- | --- |
| `BRANCHNODE` on a typed record | Reported in `ciiNotRead` as an entered SIF. On joint types 11–13 the B31J joint SIF was also discarded. | Treated as a node number. The type is applied as usual. |
| `BRANCHNODE` that is not an element node | No specific message | `ciiXmlBranchNode` lists the node pair. |
| Three or more elements meeting with no typed `SIF` record | No import warning; the stress analysis reported undeclared tees | `ciiXmlIntersectionUntyped` lists the nodes. |
| `SIF` record with a node but no type or values, elsewhere | Silent | `ciiXmlSifEmpty` lists the nodes. |

Entered factors and fitting dimensions (`SIF_IN`, `PAD_THK`, `CROTCH` and the rest) are still not transferred and still appear in `ciiNotRead`.

## What to do with the warnings

- **`ciiXmlIntersectionUntyped`**: confirm the fitting and set its branch type. The import leaves the node undeclared. The stress analysis evaluates an undeclared 90° tee as a fabricated tee and reports it, which can differ from the CAESAR II calculation.
- **`ciiXmlSifEmpty`**: check whether a type or value was meant in the source input. No SIF is applied.
- **`ciiXmlBranchNode`**: check that the connected branch is the intended one. The importer takes the branch from the connected elements.

## Limitations

- The meaning of a `BRANCHNODE` that matches no element node has not been checked against CAESAR II documentation. The value is reported and not used.
- The intersection check counts elements by source node number. It does not detect branches joined through a connecting node (`CNODE`) or by coincident coordinates.
- The three new warnings apply to the XML input export, not to the neutral file (`.cii`).

The synthetic cases are in [caesar_xml_intersections.rs](../crates/piping-interop/tests/caesar_xml_intersections.rs).
