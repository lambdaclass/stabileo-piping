# End stress differences with unmatched actions

25 December 2026 · Diagnostic only, engineering review required

## Replay after the global hinge correction

With bilinear stops the corrected solve leaves one expansion end in F above both
filters. E drops from 63 to zero with merged translations and from 36 to zero with
XML gaps. The [paired replay](CAESAR_GUIDE_GAPS.md) tracks the original peak separately.
Stress discrepancies can still be large when both action differences fall below the
filters. This diagnostic only selects ends for investigation.

## Earlier replay at `58d0652`

These are the ordinary XML comparison solves. In the combined vertical restraint, guide and axial stop, the custom restraint path of `piping-interop/src/cii.rs` reports `ciiGap` and discards the gaps. The separate paired-face sensitivity (historical study) restores them for the rotation review only. It cannot apportion the 63 expansion differences in E among the six reaction sources. The kinematics audit (historical study) further limits use of that export at large rotation.

### Finding before the correction

Across the six paired exports with bilinear stops, 64 directed ends differ from the reference by more than 10 MPa while their end actions differ by 1 kN or 1 kN·m or more. The [stress attribution](CAESAR_STRESS_ATTRIBUTION.md) leaves these ends out. This study traces them.

- **All 64 are expansion ranges, and 63 sit in one model.** Models are lettered as in the attribution study: E has 63 and F has 1. A to D have none.
- **The error comes from one operating case.** In E every end takes its error from the single operating case that carries imposed displacements. That case holds a median 99 % of the range error. The other basic cases add at most 0.53 kN.
- **Recovery is not the cause at 58 ends.** With the reference rule applied to the calculated actions, the recovery part is at most 0.11 MPa and the action part has a median of 26.7 MPa and a peak of 147 MPa.
- **The error is a reaction error, not a load error.** In that operating case the end force errors cancel at all 282 free bodies once the printed reaction errors are added. Six bodies feed the error, each one a restraint, with a peak of 3.7 kN.
- **One gapped support is never opened.** E has one support with gaps in two lateral directions. In the reference the pipe travels to the gap in both. In the calculation it stays at zero travel in every operating case. Its reaction differs by 3.3 kN in the dominant case.
- **The ends lie near that support.** All 63 are reached from it within 66 elements, with a median of 18. The median for every compared end of the same cases is 73.

The unused gap is established as a difference between the two solutions and as one of the six sources. Its share of each end's error is not established. The affected lines are tied into loops by connecting nodes, so statics alone cannot apportion the error between the six restraints. The XML reader retains the gap value up to the conversion to a custom restraint, as noted above.

## Selection

| Quantity | Ends |
|---|---:|
| Above 10 MPa with force error ≥ 1 kN only | 23 |
| Above 10 MPa with moment error ≥ 1 kN·m only | 34 |
| Above 10 MPa with both | 7 |
| **Total** | **64** |

| Magnitude over the 64 ends | Median | Peak |
|---|---:|---:|
| Stress difference (MPa) | 27.9 | 147 |
| Force error (kN) | 0.91 | 2.77 |
| Moment error (kN·m) | 1.07 | 2.75 |

The action errors are small in absolute terms. They move the stress this far because the ends are on small sections. The filters select ends for study. They do not define a design tolerance.

## Tests and controls

[`action-outliers.mjs`](../experimental/caesar-mechanics/action-outliers.mjs) reads a completed comparison. Nothing is fitted and all limits are fixed in advance.

| Test | Result | Control |
|---|---|---|
| Sign of the end: the calculation with reversed sign meets both action filters | 0 of 64 | — |
| Swapped member: each end meets the filters against the calculation of the other end | 0 of 64 | — |
| Range identity: the range error equals the signed sum of the basic case errors, within 0.05 | 64 of 64 | — |
| Statics of the error in the dominant operating case of E | 282 of 282 bodies close | The reference closes at 282 of 282 |
| Sources with no restraint, which would point at loads or import | 0 | Across all basic cases of the six pairs no source lacks a restraint |
| Gapped supports the calculation never opens | 1 of 1 in E | 0 of 5 in D, where the calculation shows the same gap state as the reference in 11 of 12 readings |
| Recovery split on the 64 ends | 58 actions, 2 section and unit factors, 4 reference section outside the candidates | See the attribution study |

A free body is a node, or the nodes joined by connecting-node restraints, with every member end compared. A source is a body where the end force errors sum to more than 0.5 kN. In the dominant case of E the six sources are four supports with friction, one support with gap and friction, and one plain restraint. All six are balanced by their printed reaction errors.

Gap travel is read along each restraint's own direction and compared with its gap, with a 0.05 mm band.

| Gapped restraint, operating cases of E | Reference | Calculation | Count |
|---|---|---|---:|
| Dominant case | At gap | Zero travel | 2 |
| Other two cases | At gap | Zero travel | 1 |
| Other two cases | Inside gap | Zero travel | 3 |

In the sustained cases both solutions stay at zero travel at these restraints.

## Sensitivity in two other solves

The same ends are followed into two other completed solves. These show what the ends respond to. They tune nothing and neither solve is proposed as a model.

| Solve | Ends meeting the selection, both models | Selected ends still selected | Median force error at the 63 ends of E (kN) | Median moment error (kN·m) |
|---|---:|---:|---:|---:|
| Bilinear stops | 64 | 64 | 0.91 | 1.07 |
| First slope only | 372 | 64 | 124 | 19.3 |
| Bilinear stops, support friction removed | 834 | 49 | 0.89 | 0.99 |

- **Stops.** The two-slope law is essential at these ends. Without it their force error grows by two orders of magnitude.
- **Friction.** Removing support friction leaves the error at the 63 ends of E almost unchanged, so friction does not drive them. It makes the single end of F and many other ends worse.

## The end in F

One end in F exceeds the filters by a narrow margin: 10.0 MPa, 0.48 kN and 1.29 kN·m. Its error comes from one operating case, where four supports with friction are the only sources, with a peak of 1.2 kN. F has no gapped support.

## Limits

- The study locates the unused gap and counts it among six sources. It does not prove that the gap causes each selected end's error. A solve of E with a working gap at that support is the missing test.
- 26 of the 63 ends are on other lines, reached only through connecting-node ties.
- Force errors are tested by statics. Moment errors are not, since that needs lever arms.
- Four ends have a reference section outside the tested candidates, and two show a section and factor difference on top of the action error.
- Gap travel assumes that gaps and translations share one length unit. The study skips it otherwise.
- The compiled solver in the working tree was used as found. No solver, import or factor was changed.
- This is not a statement of agreement with the reference.

## Reproduce

```sh
node --test experimental/caesar-mechanics/action-outliers.test.mjs
node experimental/caesar-mechanics/action-outliers.mjs INPUT.xml OUTPUT.xml [INPUT.xml OUTPUT.xml ...]
```

The tests use invented data. The command solves each pair three times and prints counts and magnitudes only, with no names, node numbers, tags or dimensions. Case labels keep the load terms without their numbers. Keep both exports local.
