# Line fitting register

`fittingRegister(network, line)` in `web/src/line-fittings.ts` (re-exported by
`line-takeoff.ts`) lists the fittings evidenced by the model for one line. It is
separate from the material takeoff. Do not add the two together.

| Evidence | Meaning | Counted |
|---|---|---|
| recorded | branch type, joint, miter, imported bend arc or reducer, flange span, bend flanged ends | yes |
| modelled | bend radius at a valid two-pipe corner | yes |
| unconfirmed | branch without type, size change without reducer record, invalid bend | no |
| hydraulic only | elbow, tee or transition loss entry | no |

An item shared by several lines is counted by the line with its lowest run ID.

## Check the return line

Open [Twin pumps and exchanger](INDUSTRIAL_STATION.md) and choose **Deliverables → Line sheets → HW-103 → Fittings**. Export the visible scope with **Export CSV**. The full line register is also part of **Line package HTML**. Only sum filled quantities. The hydraulic entries explain losses already applied to the model.

## Limitations

- This is not a purchase list. Rating, facing, gaskets, bolting and end preparation
  are not modelled. No standard compliance is claimed.
- A flange joint record is one record. It does not say whether it is one flange or a pair.
- A flanged end is not counted where the bend also touches a listed flange.
- Imported bends are recovered from chords with identical arc data. A mismatch with
  the recorded angle leaves the quantity blank.
- Valves, pumps, rigid links and non-flange inline components stay in the takeoff only.
- Tees, reducers and elbows that exist only as loss entries are never counted.
