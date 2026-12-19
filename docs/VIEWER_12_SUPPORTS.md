# Viewer 12 · Support lift-off

Open **Deliverables → Support load sheet**. The **Vertical seats — SUS to OPE** table lists one bearing per operating condition and compares two equilibrium solutions for that same node. Both include friction where the model specifies it.

| Installed SUS | Operating OPE | Change |
| --- | --- | --- |
| Closed | Open | Lift-off |
| Open | Closed | Seats |
| Closed | Closed | Closed both |
| Open | Open | Open both |
| Either state unknown | | Unknown |

The comparison describes two reference states. It cannot establish when contact changed, whether it changed more than once, or whether a design passes. A closed bearing may have zero normal force. A zero reaction by itself gives no evidence of lift-off.

## Locate a bearing

Click a support in the summary to focus the model. On screens at least 1000 CSS pixels wide, the side panel opens with markers at undeformed stations. The summary starts in OPE. In the detailed load table, clicking a SUS or OPE reference row opens that reference directly. The selector in the panel switches between installed and operating contact for the indicated sheet. The main design case stays selected. Choose **Full table** to return.

Amber markers identify open seats and turquoise markers identify closed seats. Unknown states have no marker. The panel gives the opening relative to the support base in mm or inches, including any movement of that base. The overlays are screen annotations. CSV and print include the comparison and openings.

Try [the two-rest elbow](examples/pressure-rests.json). In HOT_LIFT, N2 stays seated. N4 is seated in SUS and opens by about 5.88 mm in OPE. The other four conditions keep both bearings seated. The [single-rest example](examples/pressure-contact.json) has one lift-off at N2 in LIFT.

## Data contract and limits

The optional `verticalSeat` object on each `piping-support-loads/2` support row contains the compiled bearing's `gapId` when uniquely identifiable, `sustained` and `operating` states, and `sustainedOpeningM` and `operatingOpeningM` in metres when known. Existing sheets without this object remain readable. The report leaves the seat column blank (—) when inapplicable or unavailable. Exported structural loads and design checks are unchanged.

The compiler identifies vertical bearings. Only their +Z face is eligible. Side faces of guides and axial faces of riser stops stay in the detailed contact-force table. Each reference uses its own settled contact result. Missing or ambiguous faces, frozen or unconverged contact, nonfinite displacement and initial-stiffness-only diagnostics yield `unknown` with no opening. For an open seat the opening is the nonnegative part of relative normal displacement. A closed seat reports zero opening.

The report never assigns either reference state to a difference, a load category, an occasional column or a component envelope. The sheet's existing transfer restrictions still apply, including when a different load solve failed.
