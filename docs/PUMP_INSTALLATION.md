# Build a cooling-water transfer line

Try [the straight suction](examples/cooling-water-straight.json) and
[the supported offset](examples/cooling-water-p101.json) with **Model → Open**.
Both files contain only the model. The workbench solves it when opened.
In **Results → Pumps**, compare the two nozzle loads in pump axes.

The assignment is to connect a supply at (0, 0, 1.1) m to HX-201 at
(16.5, 4, 2.1) m using an inline P-101. The exchanger is represented by
an anchored demand node. The flow is fixed at 72 m³/h. The model does
not establish whether a real exchanger receives adequate differential
pressure, or whether a pump will deliver this flow on its system curve.

## Sketch both alternatives

1. Open **Model → New**. Choose water, DN150 Schedule 40, A106 Gr. B,
   1 mm corrosion allowance and no insulation. Set the start Z to 1.1 m,
   flow to 72 m³/h, inlet pressure to 3 bar(g), operating temperature to
   32 °C and installation temperature to 21 °C. Anchor both ends.
2. In **Sketch legs**, select the indicated axis and enter each signed
   distance in metres. Keep consecutive entries on the same axis as
   separate legs. These create support stations. Leave automatic midpoint
   creation off.

   | Alternative | Legs in order |
   |---|---|
   | Straight suction | X 7.5, Z 3.5, Y 4, X 6, Z −2.5, X 3 |
   | Supported offset | X 0.6, Y 1.5, X 0.5, X 0.5, Y −1.5, X 1.4, X 3.6, X 0.9, Z 3.5, Y 0.6, Y 3.4, X 1.2, X 3.6, X 1.2, Z −2.5, X 1.5, X 1.5 |

3. Choose **Use legs**. Enable long-radius elbows and hydraulic losses for
   90° elbows. Disable automatic supports. For the offset, tick **Rest**
   after legs 3, 6, 7, 10, 12, 13 and 16. The green markers show the
   selected stations. Each rest has a sliding friction coefficient of 0.30.
   Select **Create & solve**.
4. In the line table select E1 for the straight suction or E7 for the offset.
   In **Properties → Insert pump**, set the centre distance from the start
   of the selected run to 3 m or 1.5 m respectively. The resulting global
   X positions are 3 m and 4.5 m.
5. Enter P-101, forward flow, 900 mm between nozzle faces, design flow
   72 m³/h, design head 28 m, shutoff head 34 m and required NPSH 2.8 m.
   Anchor both flanges and choose the shaft to the left when facing downstream.
6. **Check pump** solves a temporary network. Inspect the governing nozzle,
   signed component and limit. A feasible network still shows **REVIEW**
   if Annex F requires purchaser approval or the pump geometry is inferred.
   With the offset, try 2.5 m from the start of E7 to see the approval
   warning, then return to 1.5 m. Changing a field clears the trial. **Insert
   & solve** accepts the geometry even if a design check fails, so it can
   be investigated. One **Undo** restores the line.

## What changed

| Workbench reading | Straight suction | Supported offset |
|---|---:|---:|
| Governing component in pump axes | Suction Fy −106.456 kN | Discharge Fy +1.237 kN |
| Table 5 utilization, component limit ±3.110 kN | 3,423.03% | 39.76% |
| Peak pipe stress utilization | 86.39% | 8.19% |
| NPSH margin | 37.88 m | 37.79 m |
| Network check | Fail | Pass |

In the straight layout, both ends of the short suction spool are anchored.
Returning the operating temperature to 21 °C reduces suction Fy to under
2 N in magnitude. Other loads still fail. Removing all seven rests from
the offset layout gives 358.87% nozzle utilization. Keeping the rests
and setting friction to zero gives 34.61%. These trials help distinguish
the effects of temperature, support location and sliding friction.

This is a synthetic exercise with an assumed quadratic pump curve and
idealized supports. Check actual nozzle geometry, allowable loads, supports,
foundation, access and operating conditions separately. The workbench
result provides no equipment or construction approval.

## Editing limits

Insertion uses an axis-aligned horizontal straight with room for pipe
stubs and bend tangents on each side. Recorded sections and catalog
assignments can prevent splitting. A single 90° loss at the downstream
bend stays with that bend. Other fitting lists prevent insertion. The
remaining pipe lengths share the original lumped K proportionally.
Review any localized loss before relying on that allocation.

The [browser test](../web/tests/pump-install-ui.test.mjs) builds both
files through the form and checks Undo. The [solver tests](../web/tests/pump-insert.test.mjs)
reopen the examples and exercise the variations above.

## Editing a pump curve

Select the pump and open **Hydraulic properties**. A table takes precedence over the parabolic heads shown in Properties. The four columns are flow in m³/h, head in m, efficiency in percent and required NPSH in m. Enter one point per line with a decimal point. Separate all four values with commas or all four with spaces. A missing NPSHr is an incomplete row. An explicit zero is a measured or assumed value that changes the margin. Check its source before applying.

Editing another property preserves the original curve. In a retained table, changing a head at a given row keeps that row's original flow and efficiency if their displayed values are unchanged. Verify the new best efficiency point after editing or reordering points. Choosing a preset replaces the table and operating ratios after confirmation. The editor labels matches to illustrative points. Matching points alone cannot establish a manufacturer's curve or identify its provenance.

When changing speed or impeller diameter, review the previous NPSHr factor. Confirm that it still applies, enter a replacement or leave it blank. Without the factor the solver can withhold the margin. Switching back to the parabolic curve requires explicit confirmation of table removal. Review the displayed shutoff and design data first. Cancel leaves the saved curve unchanged.

The browser tests in `web/tests/pump-editor-ui.test.mjs` use synthetic variants of the public cooling water example. Erasing the last cell in a row used to replace a 50 m requirement with zero and move the margin from −9.41 m to +40.59 m. The editor now identifies that cell and keeps the draft open. A separate control changes only the temperature and checks the full saved network and best efficiency point.

## Required NPSH evidence

For a running pump with a tabulated curve, a scaled operating point without a measured NPSHr factor or a flow beyond the table can leave the required head and margin unavailable. Check the manufacturer's data at that operating point. The **Pumps NPSH** table shows which margin is incomplete, and **Issues** links the finding to the pump. The margin is in metres.

| Condition | Effect on the coupled check with the default requirement |
| --- | --- |
| Nonnegative margin | Satisfies this constraint |
| Negative margin | Fails this constraint and reports cavitation risk |
| Operating point without a margin | Blocks feasibility and diameter selection. The design check is incomplete when only evidence is missing |
| Pump shut by backpressure | No running point to check |

An independent failure still takes precedence. A hydraulic balance certificate alone cannot establish the margin. The web and Markdown reports distinguish missing evidence from a negative margin. The API reports missing evidence as a blocking issue with source `npsh` and the edge ID. This leaves the optimizer's ranking of infeasible designs unchanged.

An API caller can still explicitly disable the NPSH constraint with `requireNpshPositive: false`. The evaluation records that choice. A disabled check supplies no evidence of a safe margin. The browser assumes the default requirement when older results lack the flag. It withholds a stale PASS if the tabulated operating point is missing, duplicated or lacks the required values. Recalculate from the network to obtain a current result. The reader does not authenticate the saved flags or independently reproduce the hydraulics.

For the synthetic cooling water tests use `node --test tests/pump-margin.test.mjs tests/pump-editor-ui.test.mjs` from `web/` after building the WASM module and app. The controls cover an explicit waiver, changed speed, flow outside the table, negative and positive margins, damaged older results and a separate failure. Native tests also cover a closed pump and diameter optimization. These fixtures exercise the software contract. Field measurements and pump performance data are separate engineering inputs.
