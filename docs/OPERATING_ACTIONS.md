# Nodal actions by operating condition

## Check the load destination

A project gives each operating condition an exact identifier. When the list is
empty, its sole implicit condition is `DEFAULT`. In
`network.stressData.cases[condition]`, key each action by the input node ID.

| Map | Six global components | Interpretation |
| --- | --- | --- |
| `loads` | FX, FY, FZ in kN and MX, MY, MZ in kN·m | Additional operating load |
| `movements` | X, Y, Z in m and RX, RY, RZ in rad | Prescribed degrees of freedom |

Use one entry for each node in each map. A lone `"03"` becomes `"3"`.
If both names occur in the same map, check the source and reissue a single
vector. A force or moment must refer to an existing node, even for a zero
vector. A movement containing an explicit zero prescribes that degree of
freedom. Six nulls leave the default in place.

These checks run before a structural solve and before CII export. In the
workbench they also cover legacy conversion, saved-result preview and
recalculation from history. On an import error, the open project and its
results remain available. Check the filename before issuing a report.
Earlier saves may already have lost an action. Return to the original load list
and recalculate. A clean reopen cannot establish that every intended load was
entered.

The workbench passes raw node keys to the network reader. Repeated node
keys inside a load or movement map, including equivalent Unicode escapes,
stop the import. When the browser must rewrite a legacy or drawing input,
it checks the original JSON for repeated property names first. Saved-result
preview makes the same check. Other tools may discard duplicates before
writing their JSON. Reopening their output cannot recover those values.

## Reproduce the end moment check

Use [rotation-bend](examples/rotation-bend.json). Remove the redundant radius
at the free end of E2 to isolate load application from the geometry warning.
Change the last load component at N3 from 8 to 80 kN·m. In the coupled run
the anchor reacts on the pipe with approximately −80 kN·m about Z and the
maximum stress ratio is 7.42. Removing the operating load gives 0.21.
Changing its key to N4 must stop the import. The same applies to a zero Z
movement at N4. The working example has only three nodes.

Build the current web WASM package and the workbench before running the browser checks.

```sh
cargo test -p piping-ir -p piping-interop --test case_targets --test case_node_keys --test cii_targets
cd web
node --test tests/case-node-*.test.mjs tests/case-targets-*.test.mjs tests/project-json.test.mjs
```

The controls check destinations, import, save, reopening and the direction of
the reaction. Independent verification of the stress formulation is separate.

## Read the load combinations

The case list, stress summary, CSV and printed tables use the current
network's numbering. The number after `op` follows the corresponding
temperature and pressure terms, even when the original CAESAR II job used
other vector numbers.

| Term | Meaning |
| --- | --- |
| F1, M1 | Common force and moment on the nodes, present in OPE, installed and held SUS, and HYD |
| Fop1, Mop1 | Additional force and moment from condition 1, present only in its OPE |
| D1 | A default support movement still applies to at least one node |
| Dop1 | Condition 1 prescribes one or more axes, including an explicit zero. This replaces that node's entire default movement |

A zero force or moment adds no term. Equal and opposite actions stay listed
separately. Expansion ranges reference the parent load cases. The pure
occasional action stays separate from the combination with sustained load.

For a second check on the same cantilever, apply a common moment of
2 kN·m about Z and keep the original operating moment of 8 kN·m.
`W+T1+P1+M1+Mop1` gives −10 kN·m at the anchor on the pipe.
`W+P1+M1` gives −2 kN·m. In this example the support load sheet shows
+10 and +2 kN·m respectively, with +8 kN·m under Af. Its totals are raw
loads on the support. The operating restraint table can also include
modulus and cold spring adjustments. Compare both the convention and
the calculation basis before transferring loads.

Run `node --test tests/load-case-actions*.test.mjs` from the built workbench.
Set `ACTION_PDF` to an output path to retain the Chromium PDF.

## Resolve conflicting sections and cases

Use the exact operating identifier once. `HOT` and `hot` are distinct
names. Two `HOT` objects in the same cases table would let the latter
replace a complete operating load. Reissue the inputs from their source.

Run and node maps use numeric IDs. Two keys such as `"01"` and `"1"` for
one section, joint or run override stop the calculation, regardless of
order. Check the wall, joint or state for that ID against the source.
A single numeric spelling is normalized before legacy and offline project
cleanup. Existing pending branch and line stop checks still require their
exact keys and a matching solver response.

For example, using E1 of the cantilever above with the redundant radius
removed, an OD of 114.3 mm, a 1 mm wall and a fluid density of 998 kg/m³
gave a coupled stress ratio of 19.28 with the original 8 kN·m moment. With a
second entry specifying 6 mm, an earlier reader returned 0.75. Current
readers reject this pair. Neither thickness is a recommended design.

Run `node --test tests/duplicate-action-maps.test.mjs tests/case-targets-project.test.mjs`
from the built workbench. These tests cover raw command input, the three
project wrappers, live evaluation, legacy conversion and preview.
