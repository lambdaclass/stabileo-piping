# NRG4 reference checks

The [Brookhaven report, Problem 4](https://www.osti.gov/servlets/purl/6559754#page=109)
uses an imposed end displacement. Check the end, local axes and moment units
before comparing a value from another report. The calculations below use the
public fixture in `crates/piping-stress/tests/nrc_benchmarks.rs`.

## Anchor 1-I

[Table 4-6, p. 105](https://www.osti.gov/servlets/purl/6559754#page=119)
lists signed components at both ends of element 1. Compare the anchor to
end I. Take the Euclidean norm of each triplet within its own row. Do not
combine values from different ends or programs.

| Basis | Force (lb) | Difference | Moment (in·lb) | Difference |
| --- | ---: | ---: | ---: | ---: |
| Piping | 42,447.893 | — | 6,271,871.262 | — |
| EPIPE components | 41,821.936 | 1.497% | 6,173,162.375 | 1.599% |
| Spence components | 41,822.156 | 1.496% | 6,173,233.200 | 1.598% |
| Earlier scalar targets, source unconfirmed | 41,340 | 2.680% | 6,190,000 | 1.323% |

The last pair remains a regression check at the original 3% limit. Table 4-6
does not give those resultants. The new norms use the same components as the
existing signed comparisons and add no independent measurement.

## Torque at node 5

[Table 4-3, p. 100](https://www.osti.gov/servlets/purl/6559754#page=114)
gives −47,565.59 in·lb at 4-J and 5-I. Dividing by 12 gives −3,963.799 ft·lb.
Piping's member comparison uses magnitudes. Its 4,116.067 ft·lb differs by
3.841% from that primary row and 4.072% from the 3,955 ft·lb magnitude in
the EPIPE row of the CAESAR II comparison already transcribed in the fixture.
Both use the existing 5% limit. The secondary CAESAR II value of 3,535 ft·lb
remains outside this comparison. Its difference from Piping is about 16.4%.
Confirm the original model, station, end, signs and units before assigning
a cause. No new commercial run was made.

### Check the reference by statics

Use the coordinates in [Table 4-1](https://www.osti.gov/servlets/purl/6559754#page=112)
and the signed end actions in Table 4-3, including
[18-J on p. 101](https://www.osti.gov/servlets/purl/6559754#page=115).
Transport the moment along the unloaded line, using inches for all offsets.
Here N, V, T and M are the local axial force, shear, torsion and moment.
The signs refer to the printed ends.

| Balance | Residual (in·lb) | Half-width (in·lb) |
| --- | ---: | ---: |
| Mz(1-I) − 216 Vy(1-I) + T(4-J) | +0.018 | 0.118 |
| −T(7-J) + T(4-J) + 96 N(1-I) | −0.018 | 0.058 |
| −T(11-J) + T(1-J) + 72 N(4-J) − 396 N(18-J) | +0.066 | 0.244 |

Treat the coordinates as fixed inputs. Under nearest rounding, each force
contributes at most 0.0005 lb times its absolute lever arm, and each moment
0.005 in·lb. The test uses integer last digits. These bounds apply only to
the printed balance. The check uses no Piping results.

## Reproduce the records

```sh
records=$(mktemp -d)
PIPING_VV_OUT="$records" cargo test --release -p piping-stress --test nrc_benchmarks nrg4 -- --nocapture
```

The six NRG4 tests record 140 quantities, including the 51 signed displacement
components previously checked only in the test output. For those components,
the existing acceptance rule divides the absolute component error by the
**reference displacement vector norm** at that node. The manual's generic
relative-error column divides by the individual component instead. Small
components can show a large percentage there. Node 19 is the prescribed
movement. Its reproduction checks the boundary input.
