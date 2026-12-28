# CAESAR II tee evidence: model C

**23 December 2026 · Diagnostic, not a design check**

The large discrepancies in model C come from comparing two different junction models. The CAESAR II export behaves as **plain rigid junctions with unit stress factors**. Stabileo evaluates the same undeclared junctions as B31J fabricated tees. This resolves the question left open in the [comparison](CAESAR_COMPARISON.md) about the reference's flexibility settings. It says nothing about the fitting that was built.

## Evidence

[tee-evidence.mjs](../experimental/caesar-mechanics/tee-evidence.mjs) reads only the CAESAR II input and output. No Stabileo result enters the classification.

| Question | Test | Model C, L8 and L9 |
|---|---|---|
| Was an intersection declared? | `NUMISECT` and `SIF` records in the input | 0 and 0 |
| Were stress factors applied? | Printed bending stress divided by \|M\|/Z from the printed end moments | 0.99994 at all six tee ends. The unit factors were really used. |
| Is the joint flexible? | Relative end rotation of each leg minus the beam rotation from its end moments | Residual at most 0.0063% of the pipe rotation on every leg |
| Was a surface offset generated? | Branch node in the output that is absent from the input | None |

The rotation residual is about the same as on two plain pipes away from the tees (0.006%). Written as a flexibility factor on the branch (added rotation = k·M·D/(E·I), D the outside diameter), the residual is 0.0002 and the detection band is 0.0008. Stabileo's largest factor on that branch is 4.04, defined on the mean diameter.

### The tests can fail

Two other local exports declare intersections (`NUMISECT` 9 and 13).

- All seven junctions the tool recognizes there print a generated node beside the tee. The tool reports three as `unresolved` because a branch bend also generates nodes.
- On the one loaded, straight branch with usable controls, the rotation test finds an added k of 0.27 (norm over all directions) against a band of 0.0009 and reports it as flexible.
- On the four tee run ends with SIFs above one, the plane-by-plane reconstruction reproduces the printed bending stress within 1 part in 10⁶.

Five of the seven branches could not be tested for flexibility: bends, unloaded branches or split records. The larger model also has control pipes that do not close, so its rotation test is withheld. Its worst four are the known reducer candidates.

## What each difference contributes

Both branches are free beyond the tee, so statics alone fixes their end actions. Joint flexibility cannot change the branch stress.

| L8 | CAESAR II | Stabileo, tees active | CAESAR II actions with Stabileo factors | Stabileo, tees disabled |
|---|---:|---:|---:|---:|
| Branch expansion stress, MPa | 17.476 | 93.052 | 93.057 | 17.476 |
| Largest translation difference, mm | — | 11.49 | — | 1.41 |

- **Stress:** the whole 75.576 MPa difference on the branch comes from the factors (axial and out-of-plane 5.325, in-plane 2.238). End actions agree.
- **Displacement:** about 10 mm of the L8 difference comes from joint flexibility and offset, amplified by the long free branches.
- **Still unexplained:** 1.41 mm on L8 with tees disabled. This study does not address it.

The Stabileo columns are local two-condition solves with the hanger rates from the output. They reproduce the harness value of 93.052 MPa.

## Recommended change

1. **Import.** Read `NUMISECT`. If it is zero and an untyped junction exists, extend `ciiXmlIntersectionUntyped` to say that the source declares no intersections. Keep the fabricated tee default.
2. **Comparison.** Run this check on the pair and show the result next to the tee assumption. If every leg of every junction has unit factors that reproduce the stress, a rigid closure and no surface stub, offer a **second, labelled run** with plain junctions. Keep the default run and its 75.576 MPa difference visible.
3. **Engine.** Add a plain junction choice per node. `enableTeeFittings: false` also disables reducers. That happens to be harmless in C, where both reducers already fall back to a factor of one.

Do not switch junction models because the difference gets smaller. The trigger must be the evidence above, which never reads a Stabileo result. A matching plain-junction run shows that the solvers agree on that model. It does not show that unit factors are acceptable for the real fitting, which still has to be declared.

## Run it

```sh
node experimental/caesar-mechanics/tee-evidence.mjs INPUT.XML OUTPUT.XML
node --test experimental/caesar-mechanics/tee-evidence.test.mjs
```

The output uses ordinal tee numbers and omits names, paths and node numbers. It uses expansion cases, or operating minus sustained when there are none, so that weight cancels.

## Limits

- Only 90° junctions of three elements are recognized. Skewed branches, `CNODE` links and coincident nodes are ignored.
- Legs with a bend or rigid element, too little moment, or no closing control pipe are **inconclusive**, never rigid. Any element between two tees shares its residual and is marked.
- A rigid result excludes flexibility along the loaded directions only. In C the branch moment is purely out-of-plane.
- The generated surface node is an observation from these exports, not documented CAESAR II behavior.
- The tests use an invented, statically determinate tee. They cover joint flexibility and stress factors separately, a printed factor that contradicts its stress, and reversed legs.
