# HX-201 base reaction screen

**Status: on hold. This is a statics diagnostic, not an approval.** The [steel scenario](STATION_STEEL_SCENARIO.md) fixes 47 bases in the proposed seat option. This screen shows what each fixed reaction would demand from an invented plate and footing. No drawing, anchor record, concrete test or soil report supports those inputs.

```js
import { baseScreen, defaultBaseConfig } from "./base-screen.mjs";
const screen = baseScreen(loadCase.components, { ...defaultBaseConfig(), positionsM });
```

The [module](../experimental/station-structure/base-screen.mjs) reads `reactions[].secondOrder`. Run its tests with `node --test experimental/station-structure/base-screen.test.mjs`.

## Assumed inputs

| Input | Illustrative value |
| --- | --- |
| Plate | 350 × 350 mm, rigid, centred on the base node, underside at the node |
| Footing | Isolated block, 1 × 1 × 0.6 m, 24 kN/m³, centred on the node |
| Contact | 5 MPa bearing limit, friction coefficient 0.3 |
| Soil | 75 kPa gross pressure limit, friction coefficient 0.3 |
| Anchors | `unverified`, the only accepted value |

These values are placeholders, not code values or recommendations. Set `loadBasis` to `"factored"` for multiplied loads. Pressures remain, but every limit ratio becomes `null` because the assumed limits are for unfactored loads. `positionsM` maps every base node to its plan `[x, y]` and enables the footing overlap check.

## Method

Reactions are the ground's action on the steel, in kN and kN·m on plant axes. For upward force `N`, the resultant acts at `x = -My/N`, `y = Mx/N`. Moving the reaction down by the footing depth `D` adds `D × Fx` to `My` and subtracts `D × Fy` from `Mx`. The footing weight is added to `N`.

| State | Meaning | Pressure given |
| --- | --- | --- |
| `full` | `6 abs(ex)/a + 6 abs(ey)/b ≤ 1` | Effective rectangle and linear minimum and maximum |
| `partial` | Outside the kern, inside the edge | Effective rectangle only |
| `outside` | On or beyond the edge | None. Compression alone cannot balance the load |
| `no compression` | Uplift or zero force | None, and no friction |

The effective pressure is `N / ((a - 2|ex|)(b - 2|ey|))`, a uniform pressure centred on the resultant. Caltrans uses the same [reduced footing dimensions](https://dot.ca.gov/-/media/dot-media/programs/engineering/documents/memotodesigner/4-1-a11y.pdf). An [AISC Engineering Journal paper](https://ej.aisc.org/index.php/engj/article/download/714/713) separates base plates with full bearing, partial bearing and uplift that needs anchors. These sources were checked through search extracts, not read in full. They support the method only, not the input values or compliance with a standard.

Plate contact and soil are separate results. When `requiresAnchors` is true, the soil result assumes that unverified anchors transfer the whole reaction, and `soil.conditionalOnAnchors` says so.

## Result with the default inputs

Unfactored cases, with plan positions supplied:

| | OPE | SUS |
| --- | ---: | ---: |
| Bases in uplift | 0 | 0 |
| Bases whose plate cannot balance the moment without anchors | 21 | 2 |
| Further bases in partial contact | 11 | 22 |
| Bases over the assumed plate friction | 3 | 3 |
| Largest contact eccentricity | 696 mm, node 70 | 199 mm, node 99 |
| Largest effective soil pressure | 33.9 kPa, node 71 | 27.5 kPa, node 65 |
| Footings in partial soil contact | 2 | 0 |
| Bases with overlapping assumed footings | 6 | 6 |

No uplift does not mean that anchors are unnecessary: portal base moments move the resultant off the plate. The fixed-base assumption therefore depends on connections that are not recorded. Overlaps involve nodes 5 and 60, 6 and 61, and 102 and 111, so their isolated-footing results do not apply.

`summary.highest.contactKPa` covers only bases where compression can balance the load. Read it with `summary.requiresAnchors`.

## Not checked

Anchor tension and shear, plate bending, welds, concrete strength, reinforcement, settlement, bearing capacity, passive pressure, groundwater, soil cover, adjacent footings and base flexibility. Torsion is reported but not combined with sliding. The table excludes platform, wind and inertia trials. The [additional cases](STATION_STEEL_SCENARIO.md#lateral-actions-and-support-details) still omit equipment loads and site-specific hazards. The module rejects anchor capacities, other foundation types and unknown fields.
