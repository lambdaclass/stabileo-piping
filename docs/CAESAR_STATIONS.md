# Stations of the ends printed at a bend

`crates/piping-stress/src/caesar_xml_bench/stations.rs` answers one question for the end
comparison of `compare_caesar_exports`: when CAESAR II prints an end on the node of a bend,
which member end of our frame model stands at the same physical point?

## Why ends were missing

The earlier version of `end_stresses.rs` kept a member end only when it lay on the network node. A bend corner is
trimmed out of the frame model: the compiler puts solver nodes on the near tangent, the arc
midpoint and the far tangent (`CompiledModel::bend_points`), so no member end lies on the
corner. Every such end was reported as `no calculated member end on the node`.

On the reference exports all the ends reported with that reason are trimmed bend corners,
half on each side of the far tangent. None is a trimmed tee branch or another cause.
`stations::diagnose` classifies any `(edge, node)` and keeps that claim checkable.

## The station

CAESAR II numbers a bend by its corner. The element that carries the bend ends at the far
tangent, and the next element starts there. This is the convention `displacement_points`
already uses for displacements. It is a modeling convention of the program, not something
the exports state, so it is the one assumption of this module.

Two ends meet at the far tangent and they are different components:

| Side | CAESAR II | Frame model |
| --- | --- | --- |
| Arc | `to` end of the bend element, or of its last piece after a station | end of the last chord of the arc |
| Straight | end of the next element at the corner | end of the first beam of the other edge |

The near tangent and the arc midpoint are never offered. Their CAESAR II station numbers are
not network nodes, so they are not ends of a compared run.

## What must hold

Calculated model (`far_ends`, `model_far_ends`):

- one bend record for the corner, with distinct near and far solver nodes;
- exactly two member ends on the far tangent, from two different edges;
- exactly one of those edges also reaches the near tangent. That edge carries the arc. The
  side follows from connectivity, not from which edge holds the radius.

CAESAR II input (`PrintedBends`):

- one bend element ends at the corner and exactly one other element touches it;
- the printed element is the bend element (whole, or from one of its listed stations) or the
  next element (whole, or up to one of its own bend stations);
- the bend has an entered radius and a real change of direction.

Both (`Station::agree`):

- same side;
- same distance from the corner to the far tangent: `R tan(θ/2)` from the input radius and
  element directions, against the distance from the corner node to our far solver node.
  The tolerance is 10 µm plus 1e-6 of the distance;
- a bend in only one of the two models is refused. This covers a corner the compiler kept
  straight.

Anything else returns a `Missing` reason. No fallback picks another section.

## Bends the importer already placed

A bend imported with physical stations (`StressModelData::cii_bends`) keeps its corner node on
the far tangent, so its ends were already compared. `PlacedBends` gives their station so the
same agreement can be checked. When the importer absorbed a tangent shorter than its
negligible length, the node stands on the next pipe node and not exactly on the tangent.
Those ends fail the distance check by a few tenths of a millimetre. We withhold these ends. In the six paired exports, 46 stress records fail the distance check and 14 fail element identification.

## Why the withheld ends stay withheld

Both groups were traced on the six pairs on 25 December 2026, from the geometry of the input and the element list of the output. No stress, action or error value was read.

**Distance (46 records).** Seven bends in three models, on both sides of the far tangent: 14 directed ends, repeated in each stress case. Every one is a placed bend whose far tangent was absorbed (`absorbed_tangents[1]`). The element after the bend is the tangent `R tan(θ/2)` plus a leftover of +0.4 mm (three bends), +0.6 mm (two), +0.7 mm (one) and −0.2 mm (one). No other placed or trimmed bend fails the distance check.

- CAESAR II prints the arc end and the start of the next element at the far tangent. Our corner node stands on the next pipe node, so both of our ends are the leftover away: 20 to 70 times the tolerance.
- They are two points on the same straight, not one station. The moment differs by the shear times the leftover. That is small, but it is not zero, and the shear is a result, so it cannot support the match.
- The negative leftover is a tangent longer than its element. The input does not say where CAESAR II puts that end.
- The end that does coincide is the far end of the leftover element, on the next pipe node. It is not a bend end and this module does not decide it.

Recovering them needs a model end on the far tangent itself, which is an importer change, not a wider tolerance.

**Identification (14 records).** Two bends in one model: 2 directed ends, both on the straight side. The corner joins exactly two input elements and the next one ends on a tee. The output prints that element in two pieces, split at a node that is no element node of the input. The only mention of that number in the input is `BRANCHNODE` on the `SIF` record of the tee, which is entered on a header element, not on the split one.

- The input does not place that node on the axis of the next element, and the output has no coordinates.
- [The import review](CAESAR_IMPORT_REVIEW.md) records that the meaning of such a `BRANCHNODE` has not been checked against CAESAR II documentation.
- `PrintedBends` does not see the record: `CiiRaw` keeps the node and type of a `SIF`, not its branch node.

The piece at the corner is probably the next element up to a generated surface node, and then its end is the far tangent. Accepting it needs two things outside this module: the branch node in `CiiRaw`, and the documented rule that the generated node lies on the branch axis. Until then the end is refused as `UnknownElement`.

The tests `a_far_tangent_moved_to_the_next_pipe_node_is_another_station`, `the_distance_tolerance_is_ten_micrometres_plus_one_part_per_million` and `a_piece_that_ends_on_a_node_absent_from_the_input_is_not_identified` hold both refusals.

## How matching works

`StationMap` reads the source bend records before import and requires the same solver member end in every condition. Both signed actions and stress recovery select that member. The matcher checks the printed element on each term in a signed action difference. Pre-placed bends use the same side and distance checks as trimmed bends.

## Limits

- The arc-side actions are those of the last chord, in the chord's axes. The chord is rotated
  from the true tangent by half its angle about the bend normal. The in-plane moment is not
  affected; torsion and the out-of-plane moment mix by the sine of that angle. The design
  check has the same approximation.
- A bend without an entered radius has no station here: its default is not in the file.
- A synthetic solved bend checks force and moment balance at the two ends and rejects a wrong radius. The full XML adapter has also been exercised with the six historical pairs.
