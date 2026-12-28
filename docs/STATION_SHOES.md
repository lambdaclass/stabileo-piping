# HX-201 seat-to-steel diagnostic

**Status: on hold. This is a demand study, not a connection design.** The station has no shoe, plate or weld details. This diagnostic invents one simple detail and shows what the 20 proposed seats would ask of it. It gives no capacity, utilization or approval.

The [module](../experimental/station-structure/shoe-screen.mjs) covers the seats in the [proposed seat alternative](STATION_STEEL_SCENARIO.md#proposed-seat-alternative). Its [tests](../experimental/station-structure/shoe-screen.test.mjs) run without a server or rebuild:

```sh
node --test experimental/station-structure/shoe-screen.test.mjs
```

## Assumed detail

The shoe is fixed to the pipe and slides on a bearing plate. Only the plate is welded to the beam. The shoe is not.

| Item | Illustrative value |
| --- | --- |
| Beam | 160 mm deep, 140 mm flange |
| Pipe outside radius | 84.15 mm |
| Plate | 120 × 120 × 10 mm |
| Plate weld | 5 mm equal-leg fillet on all four edges |
| Shoe height, plate top to bare pipe | 65.85 mm |
| Friction coefficient | 0.3, matching the station supports |

The plate is square because the seat rows do not give the beam or pipe direction. Results are the same if it turns by 90°.

## Calculation

Loads are the pipe action on the support in plant axes, in kN and kN·m. Negative Fz pushes down. OPE and SUS stay separate. The pipe factor scales frozen loads and does not solve the pipe again.

1. **Transfer.** The force F and moment M act at the pipe centre. At another level the moment is M + r × F, with r measured from that level to the pipe centre. The vertical arms are 240 mm to the beam axis, 160 mm to the beam top and 150 mm to the sliding plane. Any plan offset is included.
2. **Contact.** The vertical reaction acts at x = −My/Fz and y = Mx/Fz from the plate centre. Contact is full while (|x| + |y|)/120 mm is no more than 1/6. Outside that area it is partial. At or beyond the plate edge the shoe tips.
3. **Slip.** The horizontal force is compared with 0.3 times the normal force. A ratio within 0.1% of 1 is reported at the limit.
4. **Plate weld.** The square weld is treated as a line. With side a, its length is 4a, its bending inertia is 2a³/3 and its polar inertia is 4a³/3, all per unit throat. The peak combined flow is divided by the throat, leg/√2.

The weld carries all six components with no help from bearing under the plate. This is a simple model, not a proven upper bound. Full contact also gives a linear peak pressure. Partial contact gives only a uniform equilibrium pressure on a reduced rectangle, which is not the local peak.

## Results with unit pipe factor

| Result | SUS | OPE |
| --- | --- | --- |
| Highest plate weld throat stress | 6.45 MPa at N31 | 7.42 MPa at N14 |
| No contact | N10 | N10, N30, N48 |
| Partial contact | N11, N14, N30, N48, N51, N59 | All 17 loaded seats |
| At the friction limit | None | 15 rests |

N53 is the only loaded OPE rest below the friction limit. N12 is a guide. Its horizontal force can combine friction and a side stop, so its slip state is not separated. Its OPE ratio of 1.032 is not a slip failure.

The OPE resultant falls up to 46.4 mm from the plate centre. In this detail the shoe height, rather than weld stress, is the first item to review. Low stress does not show that the connection is adequate.

## Holds

Every row keeps `capacity` and `ratio` null. A row has no weld stress if the shoe cannot deliver the action, such as uplift, tipping or excess friction on a rest.

- Shoe, plate and weld dimensions need a project detail.
- Weld, plate, shoe, flange and web resistances are not checked.
- Pipe travel is not checked. The shoe must still cover the plate after moving.
- N12 needs a guide stop with a known height and force path.
- N10, N30 and N48 need a lift-off and re-seating review.
- Fatigue, weld ends, minimum weld size, insulation cutback and flange flexibility are outside this study.
- The pipe model holds each action at the pipe centre. Real shoe rocking would change the load path.

No code compliance is claimed. The weld and contact formulas follow from statics and linear elasticity, and the tests recover the applied actions independently.
