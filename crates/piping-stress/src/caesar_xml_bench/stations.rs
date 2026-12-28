//! Physical station of the ends printed at a bend corner.
//!
//! CAESAR II numbers a bend by its corner, but the element that carries the bend ends at the
//! far tangent, and the next element starts there. Our frame model trims the corner out and
//! puts solver nodes on the two tangents, so no member end lies on the corner node. This module
//! finds, for each side of the far tangent, the one member end that stands at that station,
//! and refuses when either representation leaves a doubt. It never picks a nearby section.
//! See `docs/CAESAR_STATIONS.md`.
use std::collections::HashMap;
use std::fmt;

use piping_interop::cii::CiiRaw;
use piping_ir::PipingNetwork;

use crate::compiler::CompiledModel;

/// (network edge, corner node).
pub(super) type Key = (usize, usize);

/// Which side of the far tangent an end lies on. The station is the same point; the
/// component is not: the arc side carries the bend factors, the straight side does not.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Side {
    Arc,
    Straight,
}

/// The far tangent of a bend, seen from one of the two elements that meet there.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Station {
    pub side: Side,
    /// Distance from the corner to the far tangent, m.
    pub tangent_m: f64,
}

impl Station {
    /// Both ends stand on the same side of the same far tangent. The tolerance covers the
    /// micrometre rounding of the input coordinates.
    pub(super) fn same(&self, other: &Station) -> Result<(), Missing> {
        if self.side != other.side {
            return Err(Missing::OtherSide);
        }
        let tol = 1e-5 + 1e-6 * self.tangent_m.abs();
        if (self.tangent_m - other.tangent_m).abs() <= tol {
            Ok(())
        } else {
            Err(Missing::OtherDistance)
        }
    }

    /// Compare the station of a printed end with the one of the calculated end.
    /// `None` is an end that stands on its own node. A bend in only one of the two
    /// models (a corner we kept straight, or one CAESAR II does not have) is refused.
    pub(super) fn agree(printed: Option<Station>, ours: Option<Station>) -> Result<(), Missing> {
        match (printed, ours) {
            (None, None) => Ok(()),
            (Some(p), Some(o)) => o.same(&p),
            _ => Err(Missing::BendInOneModel),
        }
    }
}

/// Why a station cannot be demonstrated.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Missing {
    /// More than one bend record of either model uses the corner.
    SharedCorner,
    /// The far tangent does not join exactly one arc end and one straight end.
    NotTwoEnds,
    /// The two tangents share a solver node, or a direction or radius is unusable.
    Degenerate,
    /// The corner or its far tangent has no position.
    NoPosition,
    /// Something other than the next element is attached to the corner in the CAESAR II input.
    NotTwoElements,
    /// The printed element is neither the bend nor the element that follows it.
    UnknownElement,
    /// The printed end and the calculated end lie on different sides of the far tangent.
    OtherSide,
    /// The far tangent is not at the same distance from the corner in both models.
    OtherDistance,
    /// One model ends on a bend tangent and the other on the node itself.
    BendInOneModel,
}

impl fmt::Display for Missing {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::SharedCorner => "more than one bend uses the corner",
            Self::NotTwoEnds => "the far tangent does not join one arc end and one straight end",
            Self::Degenerate => "degenerate bend geometry",
            Self::NoPosition => "the far tangent has no position",
            Self::NotTwoElements => "the corner does not join exactly two input elements",
            Self::UnknownElement => "the printed element is not the bend or the one after it",
            Self::OtherSide => "the two ends lie on different sides of the far tangent",
            Self::OtherDistance => "the far tangent lies at different distances from the corner",
            Self::BendInOneModel => "only one of the two models has a bend tangent at this end",
        })
    }
}

// ---------------------------------------------------------------------------
// Calculated model
// ---------------------------------------------------------------------------

/// One beam of the frame model.
#[derive(Clone, Copy, Debug)]
pub(super) struct Member {
    pub id: usize,
    pub edge: usize,
    /// Solver nodes i and j.
    pub nodes: [usize; 2],
}

/// One trimmed corner of the frame model.
#[derive(Clone, Copy, Debug)]
pub(super) struct TrimmedCorner {
    pub corner: usize,
    pub near: usize,
    pub far: usize,
    /// Distance from the corner to the far tangent, m.
    pub tangent_m: f64,
}

/// The member end of one edge at the far tangent of a corner.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct FarEnd {
    /// Solver element.
    pub member: usize,
    /// Whether the far tangent is the member's node i.
    pub start: bool,
    pub side: Side,
    /// Distance from the corner to the far tangent, m.
    pub tangent_m: f64,
}

impl FarEnd {
    pub(super) fn station(&self) -> Station {
        Station {
            side: self.side,
            tangent_m: self.tangent_m,
        }
    }
}

/// Member ends at the far tangent of every trimmed corner, by (edge, corner).
/// The side follows from the connectivity alone: the edge that also reaches the near
/// tangent carries the arc.
pub(super) fn far_ends(
    corners: &[TrimmedCorner],
    members: &[Member],
) -> HashMap<Key, Result<FarEnd, Missing>> {
    let mut out = HashMap::new();
    for bend in corners {
        let at = |node: usize| {
            members.iter().flat_map(move |m| {
                [true, false]
                    .into_iter()
                    .filter(move |&start| m.nodes[usize::from(!start)] == node)
                    .map(move |start| (*m, start))
            })
        };
        let ends: Vec<_> = at(bend.far).collect();
        let reaches_near = |edge: usize| at(bend.near).any(|(m, _)| m.edge == edge);
        let side = |edge: usize| match reaches_near(edge) {
            true => Side::Arc,
            false => Side::Straight,
        };
        let problem = if corners.iter().filter(|b| b.corner == bend.corner).count() != 1 {
            Some(Missing::SharedCorner)
        } else if bend.near == bend.far {
            Some(Missing::Degenerate)
        } else if !bend.tangent_m.is_finite() {
            Some(Missing::NoPosition)
        } else if bend.tangent_m <= 0.0 {
            Some(Missing::Degenerate)
        } else if ends.len() != 2
            || ends[0].0.edge == ends[1].0.edge
            || side(ends[0].0.edge) == side(ends[1].0.edge)
        {
            Some(Missing::NotTwoEnds)
        } else {
            None
        };
        for (m, start) in &ends {
            let end = match problem {
                Some(why) => Err(why),
                None => Ok(FarEnd {
                    member: m.id,
                    start: *start,
                    side: side(m.edge),
                    tangent_m: bend.tangent_m,
                }),
            };
            out.insert((m.edge, bend.corner), end);
        }
    }
    out
}

/// [`far_ends`] of a compiled model. Positions follow `end_stresses`: solver coordinates
/// plus the plan offset are network coordinates.
pub(super) fn model_far_ends(
    net: &PipingNetwork,
    c: &CompiledModel,
) -> HashMap<Key, Result<FarEnd, Missing>> {
    let (corners, members) = model_parts(net, c);
    far_ends(&corners, &members)
}

fn model_parts(net: &PipingNetwork, c: &CompiledModel) -> (Vec<TrimmedCorner>, Vec<Member>) {
    let input = &c.ope_input;
    let solver: HashMap<_, _> = input.nodes.values().map(|n| (n.id, n)).collect();
    let nodes: HashMap<_, _> = input
        .elements
        .values()
        .map(|e| (e.id, [e.node_i, e.node_j]))
        .collect();
    let members = c
        .elements
        .iter()
        .filter_map(|m| {
            Some(Member {
                id: m.solver_element_id,
                edge: m.edge_id,
                nodes: *nodes.get(&m.solver_element_id)?,
            })
        })
        .collect();
    let corners = c
        .bend_points
        .iter()
        .map(|&(corner, [near, _, far])| {
            let q = net
                .nodes
                .iter()
                .find(|n| n.id == corner)
                .map(|n| n.position);
            let tangent_m = match (q, solver.get(&far)) {
                (Some(q), Some(p)) => {
                    let pos = [p.x + c.plan_offset[0], p.y + c.plan_offset[1], p.z];
                    (0..3).map(|i| (q[i] - pos[i]).powi(2)).sum::<f64>().sqrt()
                }
                _ => f64::NAN,
            };
            TrimmedCorner {
                corner,
                near,
                far,
                tangent_m,
            }
        })
        .collect();
    (corners, members)
}

/// Stations of the bends the importer already placed on their far tangent (a bend modeled
/// with physical stations): the corner node stands there and its member ends lie on it.
pub(super) struct PlacedBends {
    /// Corner node -> (last chord of the arc, distance to the virtual corner in m).
    corners: HashMap<usize, Option<(usize, f64)>>,
}

impl PlacedBends {
    pub(super) fn new(net: &PipingNetwork) -> Self {
        let mut corners = HashMap::new();
        for bend in &net.stress_data.cii_bends {
            let last = bend.chords.last();
            let Some(edge) = last.and_then(|id| net.edges.iter().find(|e| e.id == *id)) else {
                continue;
            };
            let tangent_m = bend
                .vertex_offset_m
                .iter()
                .map(|v| v * v)
                .sum::<f64>()
                .sqrt();
            corners
                .entry(edge.to)
                .and_modify(|c| *c = None)
                .or_insert(Some((edge.id, tangent_m)));
        }
        Self { corners }
    }

    /// `Ok(None)`: the node is not such a corner.
    pub(super) fn station(&self, key: Key) -> Result<Option<Station>, Missing> {
        let (edge, node) = key;
        match self.corners.get(&node) {
            None => Ok(None),
            Some(None) => Err(Missing::SharedCorner),
            Some(Some((arc, tangent_m))) => Ok(Some(Station {
                side: if *arc == edge {
                    Side::Arc
                } else {
                    Side::Straight
                },
                tangent_m: *tangent_m,
            })),
        }
    }
}

#[cfg(test)]
/// Why an edge has no member end on one of its nodes. Diagnosis only.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum NoEnd {
    /// There is a member end on the node: the cause lies elsewhere.
    HasEnd,
    /// The node is a trimmed bend corner and the far tangent was identified.
    BendFarTangent(Side),
    /// The node is a trimmed bend corner and the far tangent was not identified.
    BendUnresolved(Missing),
    /// The edge has no beam in the frame model (a connector, a joint, an absorbed element).
    EdgeWithoutMembers,
    /// The edge has beams, none of them ends on the node, and the node is not a bend corner
    /// (a trimmed branch or an offset end).
    EndOffNode,
}

#[cfg(test)]
impl fmt::Display for NoEnd {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::HasEnd => f.write_str("a member end stands on the node"),
            Self::BendFarTangent(_) => f.write_str("bend corner, far tangent identified"),
            Self::BendUnresolved(why) => write!(f, "bend corner, {why}"),
            Self::EdgeWithoutMembers => f.write_str("the element has no beam in the model"),
            Self::EndOffNode => f.write_str("the beam ends away from the node"),
        }
    }
}

#[cfg(test)]
/// Classify one (edge, node) of a compiled model.
pub(super) fn diagnose(net: &PipingNetwork, c: &CompiledModel, key: Key) -> NoEnd {
    let (corners, members) = model_parts(net, c);
    let (edge, node) = key;
    if !members.iter().any(|m| m.edge == edge) {
        return NoEnd::EdgeWithoutMembers;
    }
    if corners.iter().any(|b| b.corner == node) {
        return match far_ends(&corners, &members).get(&key) {
            Some(Ok(end)) => NoEnd::BendFarTangent(end.side),
            Some(Err(why)) => NoEnd::BendUnresolved(*why),
            None => NoEnd::BendUnresolved(Missing::NotTwoEnds),
        };
    }
    let solver: HashMap<_, _> = c.ope_input.nodes.values().map(|n| (n.id, n)).collect();
    let Some(q) = net.nodes.iter().find(|n| n.id == node).map(|n| n.position) else {
        return NoEnd::EndOffNode;
    };
    let on_node = |id: &usize| {
        solver.get(id).is_some_and(|p| {
            let pos = [p.x + c.plan_offset[0], p.y + c.plan_offset[1], p.z];
            (0..3).all(|i| (q[i] - pos[i]).abs() < 1e-7)
        })
    };
    if members
        .iter()
        .any(|m| m.edge == edge && m.nodes.iter().any(on_node))
    {
        NoEnd::HasEnd
    } else {
        NoEnd::EndOffNode
    }
}

// ---------------------------------------------------------------------------
// CAESAR II input
// ---------------------------------------------------------------------------

/// One element of the CAESAR II input.
#[derive(Clone, Debug)]
pub(super) struct InputElement {
    pub from: usize,
    pub to: usize,
    /// From the from node to the to node; for a bend, to its corner. m.
    pub delta_m: [f64; 3],
    pub bend: Option<InputBend>,
}

#[derive(Clone, Debug)]
pub(super) struct InputBend {
    pub radius_m: f64,
    /// Node numbers of the stations listed on the arc.
    pub stations: Vec<usize>,
}

struct InputCorner {
    /// From nodes of the printed pieces of the bend element that end at the corner.
    arc_from: Vec<usize>,
    /// Printed pieces of the next element that touch the corner, as (from, to).
    straight: Vec<(usize, usize)>,
    tangent_m: f64,
}

/// The bends of a CAESAR II input, by corner node.
pub(super) struct PrintedBends {
    corners: HashMap<usize, Result<InputCorner, Missing>>,
}

fn unit(v: [f64; 3]) -> Option<[f64; 3]> {
    let n = v.iter().map(|x| x * x).sum::<f64>().sqrt();
    (n.is_finite() && n > 0.0).then(|| v.map(|x| x / n))
}

/// Index only bend corners. Preserve file order and count a self-loop
/// once, as in the full incidence scan that this replaces.
pub(super) fn bend_index<T>(
    elements: &[T],
    ends: impl Fn(&T) -> (usize, usize, bool),
) -> HashMap<usize, Vec<&T>> {
    let mut by_corner = HashMap::<_, Vec<_>>::new();
    for e in elements {
        let (_, to, bend) = ends(e);
        if bend {
            by_corner.entry(to).or_default();
        }
    }
    for e in elements {
        let (from, to, _) = ends(e);
        if let Some(list) = by_corner.get_mut(&from) {
            list.push(e);
        }
        if from != to {
            if let Some(list) = by_corner.get_mut(&to) {
                list.push(e);
            }
        }
    }
    by_corner
}

impl PrintedBends {
    pub(super) fn new(elements: &[InputElement]) -> Self {
        let incident = bend_index(elements, |e| (e.from, e.to, e.bend.is_some()));
        let mut corners = HashMap::new();
        for e in elements {
            let Some(bend) = &e.bend else { continue };
            let corner = e.to;
            let touching = &incident[&corner];
            let found = (|| {
                if touching
                    .iter()
                    .filter(|o| o.bend.is_some() && o.to == corner)
                    .count()
                    != 1
                {
                    return Err(Missing::SharedCorner);
                }
                let [a, b] = touching.as_slice() else {
                    return Err(Missing::NotTwoElements);
                };
                let next = if std::ptr::eq(*a, e) { b } else { a };
                if next.from == next.to || e.from == e.to {
                    return Err(Missing::NotTwoElements);
                }
                let forward = next.from == corner;
                let (Some(u), Some(v)) = (unit(e.delta_m), unit(next.delta_m)) else {
                    return Err(Missing::Degenerate);
                };
                let sign = if forward { 1.0 } else { -1.0 };
                let cos = (0..3)
                    .map(|i| u[i] * v[i] * sign)
                    .sum::<f64>()
                    .clamp(-1.0, 1.0);
                let angle = cos.acos();
                let tangent_m = bend.radius_m * (angle / 2.0).tan();
                if !(angle > 1e-3
                    && angle < std::f64::consts::PI - 1e-3
                    && bend.radius_m > 0.0
                    && tangent_m.is_finite())
                {
                    return Err(Missing::Degenerate);
                }
                let mut arc_from = vec![e.from];
                arc_from.extend(bend.stations.iter().copied().filter(|&n| n > 0));
                // The next element is printed whole, or in pieces up to its own bend stations.
                let mut straight = vec![(next.from, next.to)];
                if forward {
                    if let Some(b) = &next.bend {
                        let stations = b.stations.iter().filter(|&&n| n > 0);
                        straight.extend(stations.map(|&n| (corner, n)));
                    }
                }
                Ok(InputCorner {
                    arc_from,
                    straight,
                    tangent_m,
                })
            })();
            corners
                .entry(corner)
                .and_modify(|c| *c = Err(Missing::SharedCorner))
                .or_insert(found);
        }
        Self { corners }
    }

    /// The bends of an input file. Lengths follow `bends_without_near_station`. A bend
    /// without an entered radius is left without a station: its default is not in the file.
    pub(super) fn from_raw(raw: &CiiRaw) -> Self {
        let metre = 0.0254 / raw.units.map_or(1.0, |u| u[0]);
        let elements: Vec<_> = raw
            .elements
            .iter()
            .map(|e| InputElement {
                from: e.from,
                to: e.to,
                delta_m: e.delta.map(|v| v * metre),
                bend: raw
                    .bends
                    .get(e.aux.bend.wrapping_sub(1))
                    .map(|b| InputBend {
                        radius_m: b.radius * metre,
                        stations: b.nodes.iter().map(|s| s.node).collect(),
                    }),
            })
            .collect();
        Self::new(&elements)
    }

    /// Whether the node is the corner of a bend.
    pub(super) fn is_corner(&self, node: usize) -> bool {
        self.corners.contains_key(&node)
    }

    /// The station of the end at `node` of the printed element `from`-`to`.
    /// `Ok(None)`: the node is not a bend corner, so the end stands on the node itself.
    pub(super) fn end(
        &self,
        from: usize,
        to: usize,
        node: usize,
    ) -> Result<Option<Station>, Missing> {
        let Some(corner) = self.corners.get(&node) else {
            return Ok(None);
        };
        let corner = corner.as_ref().map_err(|why| *why)?;
        let arc = to == node && corner.arc_from.contains(&from);
        let straight = corner.straight.contains(&(from, to));
        let side = match (arc, straight) {
            (true, false) => Side::Arc,
            (false, true) => Side::Straight,
            _ => return Err(Missing::UnknownElement),
        };
        Ok(Some(Station {
            side,
            tangent_m: corner.tangent_m,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const R: f64 = 0.5;

    #[test]
    fn bend_index_preserves_the_incidence_scan_on_each_corner() {
        // Reverse one continuation, keep parallel arms, a self-loop and
        // two consecutive corners. A plain endpoint is never a lookup key.
        let mut rows = [
            (1, 2, true),
            (2, 3, true),
            (4, 3, false),
            (5, 2, false),
            (5, 2, false),
            (3, 3, false),
            (6, 7, false),
        ];
        for _ in 0..rows.len() {
            let indexed = bend_index(&rows, |&r| r);
            assert_eq!(indexed.len(), 2);
            for corner in [2, 3] {
                let expected = rows
                    .iter()
                    .filter(|&&(a, b, _)| a == corner || b == corner)
                    .collect::<Vec<_>>();
                assert_eq!(indexed[&corner], expected);
            }
            rows.rotate_left(1);
        }
    }

    // Edge 1 enters corner 20 and carries the arc; edge 2 leaves it.
    // Solver nodes: 10 - 101 (near) - 102 - 103 (far) - 30.
    fn members() -> Vec<Member> {
        vec![
            Member {
                id: 1,
                edge: 1,
                nodes: [10, 101],
            },
            Member {
                id: 2,
                edge: 1,
                nodes: [101, 102],
            },
            Member {
                id: 3,
                edge: 1,
                nodes: [102, 103],
            },
            Member {
                id: 4,
                edge: 2,
                nodes: [103, 30],
            },
        ]
    }

    fn corner() -> TrimmedCorner {
        TrimmedCorner {
            corner: 20,
            near: 101,
            far: 103,
            tangent_m: R,
        }
    }

    fn pipe(from: usize, to: usize, delta_m: [f64; 3]) -> InputElement {
        InputElement {
            from,
            to,
            delta_m,
            bend: None,
        }
    }

    fn bend(from: usize, to: usize, delta_m: [f64; 3], stations: &[usize]) -> InputElement {
        InputElement {
            from,
            to,
            delta_m,
            bend: Some(InputBend {
                radius_m: R,
                stations: stations.to_vec(),
            }),
        }
    }

    // 10 -> 20 along x with a 90 degree bend at 20, then 20 -> 30 along z.
    fn input() -> Vec<InputElement> {
        vec![
            bend(10, 20, [2.0, 0.0, 0.0], &[18, 19]),
            pipe(20, 30, [0.0, 0.0, 3.0]),
        ]
    }

    #[test]
    fn each_side_of_the_far_tangent_gets_its_own_member_end() {
        let ends = far_ends(&[corner()], &members());
        assert_eq!(ends.len(), 2);
        assert_eq!(
            ends[&(1, 20)],
            Ok(FarEnd {
                member: 3,
                start: false,
                side: Side::Arc,
                tangent_m: R
            })
        );
        assert_eq!(
            ends[&(2, 20)],
            Ok(FarEnd {
                member: 4,
                start: true,
                side: Side::Straight,
                tangent_m: R
            })
        );
    }

    #[test]
    fn a_reversed_outgoing_edge_keeps_its_end() {
        let mut m = members();
        m[3].nodes = [30, 103];
        let ends = far_ends(&[corner()], &m);
        assert_eq!(ends[&(2, 20)].unwrap().member, 4);
        assert!(!ends[&(2, 20)].unwrap().start);
        assert_eq!(ends[&(2, 20)].unwrap().side, Side::Straight);
    }

    #[test]
    fn the_arc_midpoint_and_the_near_tangent_are_never_used() {
        let ends = far_ends(&[corner()], &members());
        // Members 1 and 2 end on the near tangent and the midpoint: neither is offered.
        assert!(ends
            .values()
            .all(|e| matches!(e, Ok(e) if e.member == 3 || e.member == 4)));
    }

    #[test]
    fn a_third_end_on_the_far_tangent_is_refused() {
        let mut m = members();
        m.push(Member {
            id: 5,
            edge: 3,
            nodes: [103, 40],
        });
        let ends = far_ends(&[corner()], &m);
        assert_eq!(ends.len(), 3);
        assert!(ends.values().all(|e| *e == Err(Missing::NotTwoEnds)));
    }

    #[test]
    fn a_far_tangent_without_a_straight_side_is_refused() {
        let ends = far_ends(&[corner()], &members()[..3]);
        assert_eq!(ends[&(1, 20)], Err(Missing::NotTwoEnds));
        // Two edges that both reach the near tangent do not tell arc from straight.
        let mut m = members();
        m.push(Member {
            id: 5,
            edge: 2,
            nodes: [30, 101],
        });
        let ends = far_ends(&[corner()], &m);
        assert!(ends.values().all(|e| *e == Err(Missing::NotTwoEnds)));
    }

    #[test]
    fn repeated_or_degenerate_corners_are_refused() {
        let ends = far_ends(&[corner(), corner()], &members());
        assert!(ends.values().all(|e| *e == Err(Missing::SharedCorner)));
        let same = TrimmedCorner {
            near: 103,
            ..corner()
        };
        assert!(far_ends(&[same], &members())
            .values()
            .all(|e| *e == Err(Missing::Degenerate)));
        let lost = TrimmedCorner {
            tangent_m: f64::NAN,
            ..corner()
        };
        assert!(far_ends(&[lost], &members())
            .values()
            .all(|e| *e == Err(Missing::NoPosition)));
    }

    #[test]
    fn an_untrimmed_node_has_no_entry() {
        let ends = far_ends(&[corner()], &members());
        assert!(!ends.contains_key(&(1, 10)) && !ends.contains_key(&(2, 30)));
    }

    #[test]
    fn printed_ends_are_told_apart_by_their_element() {
        let bends = PrintedBends::new(&input());
        assert!(bends.is_corner(20) && !bends.is_corner(10));
        let end = |from, to| {
            let s = bends.end(from, to, 20).unwrap().unwrap();
            assert!((s.tangent_m - R).abs() < 1e-12);
            s.side
        };
        // The bend element whole, or its last piece after a station.
        assert_eq!(end(10, 20), Side::Arc);
        assert_eq!(end(19, 20), Side::Arc);
        assert_eq!(end(20, 30), Side::Straight);
        // Ends away from the corner stand on their own nodes.
        assert_eq!(bends.end(10, 20, 10), Ok(None));
        assert_eq!(bends.end(20, 30, 30), Ok(None));
        // An element the input does not have at the corner.
        assert_eq!(bends.end(20, 99, 20), Err(Missing::UnknownElement));
        assert_eq!(bends.end(30, 20, 20), Err(Missing::UnknownElement));
    }

    #[test]
    fn the_tangent_follows_the_angle_and_the_direction_of_the_next_element() {
        // 60 degrees between the directions of travel, next element entered backwards.
        let a = 60_f64.to_radians();
        let input = vec![
            bend(10, 20, [2.0, 0.0, 0.0], &[]),
            pipe(30, 20, [-3.0 * a.cos(), -3.0 * a.sin(), 0.0]),
        ];
        let bends = PrintedBends::new(&input);
        let end = bends.end(30, 20, 20).unwrap().unwrap();
        assert_eq!(end.side, Side::Straight);
        assert!((end.tangent_m - R * (a / 2.0).tan()).abs() < 1e-12);
    }

    #[test]
    fn the_next_element_may_be_printed_up_to_its_own_bend_stations() {
        let input = vec![
            bend(10, 20, [2.0, 0.0, 0.0], &[]),
            bend(20, 30, [0.0, 0.0, 3.0], &[28, 29]),
            pipe(30, 40, [0.0, 4.0, 0.0]),
        ];
        let bends = PrintedBends::new(&input);
        assert_eq!(bends.end(20, 28, 20).unwrap().unwrap().side, Side::Straight);
        assert_eq!(bends.end(29, 30, 30).unwrap().unwrap().side, Side::Arc);
        assert_eq!(bends.end(30, 40, 30).unwrap().unwrap().side, Side::Straight);
        // A piece between two stations does not touch either far tangent.
        assert_eq!(bends.end(28, 29, 30), Err(Missing::UnknownElement));
    }

    #[test]
    fn ambiguous_inputs_are_refused() {
        // A branch on the corner.
        let mut tee = input();
        tee.push(pipe(20, 50, [0.0, 1.0, 0.0]));
        assert_eq!(
            PrintedBends::new(&tee).end(10, 20, 20),
            Err(Missing::NotTwoElements)
        );
        // A bend at the end of the line.
        let open = PrintedBends::new(&input()[..1]);
        assert_eq!(open.end(10, 20, 20), Err(Missing::NotTwoElements));
        // Two bends on one corner.
        let two = vec![
            bend(10, 20, [2.0, 0.0, 0.0], &[]),
            bend(30, 20, [0.0, 0.0, 3.0], &[]),
        ];
        assert_eq!(
            PrintedBends::new(&two).end(10, 20, 20),
            Err(Missing::SharedCorner)
        );
        // No entered radius, and a straight continuation.
        let mut flat = input();
        flat[0].bend.as_mut().unwrap().radius_m = 0.0;
        assert_eq!(
            PrintedBends::new(&flat).end(10, 20, 20),
            Err(Missing::Degenerate)
        );
        let line = vec![
            bend(10, 20, [2.0, 0.0, 0.0], &[]),
            pipe(20, 30, [3.0, 0.0, 0.0]),
        ];
        assert_eq!(
            PrintedBends::new(&line).end(10, 20, 20),
            Err(Missing::Degenerate)
        );
    }

    #[test]
    fn only_the_same_side_at_the_same_distance_is_one_station() {
        let ends = far_ends(&[corner()], &members());
        let bends = PrintedBends::new(&input());
        let arc = bends.end(19, 20, 20).unwrap().unwrap();
        let straight = bends.end(20, 30, 20).unwrap().unwrap();
        let (ours_arc, ours_straight) = (ends[&(1, 20)].unwrap(), ends[&(2, 20)].unwrap());
        let (ours_arc, ours_straight) = (ours_arc.station(), ours_straight.station());
        assert_eq!(Station::agree(Some(arc), Some(ours_arc)), Ok(()));
        assert_eq!(Station::agree(Some(straight), Some(ours_straight)), Ok(()));
        assert_eq!(
            Station::agree(Some(straight), Some(ours_arc)),
            Err(Missing::OtherSide)
        );
        assert_eq!(
            Station::agree(Some(arc), Some(ours_straight)),
            Err(Missing::OtherSide)
        );
        // An end on its own node in both models needs no station.
        assert_eq!(Station::agree(None, None), Ok(()));
        // A corner kept straight by one model is not the far tangent of the other.
        assert_eq!(
            Station::agree(Some(arc), None),
            Err(Missing::BendInOneModel)
        );
        assert_eq!(
            Station::agree(None, Some(ours_arc)),
            Err(Missing::BendInOneModel)
        );
        // A different radius moves the tangent: 1 mm is not the same station.
        let moved = Station {
            tangent_m: R + 1e-3,
            ..arc
        };
        assert_eq!(ours_arc.same(&moved), Err(Missing::OtherDistance));
        let rounded = Station {
            tangent_m: R + 2e-6,
            ..arc
        };
        assert_eq!(ours_arc.same(&rounded), Ok(()));
    }

    // A bend the importer placed on the node `corner`, whose last chord is edge 1.
    fn placed(corner: usize, tangent_m: f64) -> PlacedBends {
        PlacedBends {
            corners: HashMap::from([(corner, Some((1, tangent_m)))]),
        }
    }

    #[test]
    fn the_distance_tolerance_is_ten_micrometres_plus_one_part_per_million() {
        let at = |tangent_m| Station {
            side: Side::Arc,
            tangent_m,
        };
        let tol = 1e-5 + 1e-6 * R;
        for sign in [1.0, -1.0] {
            assert_eq!(at(R).same(&at(R + sign * 0.99 * tol)), Ok(()));
            assert_eq!(
                at(R).same(&at(R + sign * 1.01 * tol)),
                Err(Missing::OtherDistance)
            );
        }
        // The allowance does not grow with anything but the distance itself.
        assert!(tol < 1.1e-5);
    }

    #[test]
    fn a_far_tangent_moved_to_the_next_pipe_node_is_another_station() {
        // The next element is the tangent plus or minus a leftover the importer absorbed:
        // its corner node stands on the next pipe node, not on the far tangent. The
        // leftovers are those of the reference exports, 0.2 to 0.7 mm, 20 to 70 times the
        // tolerance. Neither side of the far tangent is the same station.
        let bends = PrintedBends::new(&input());
        for leftover in [7e-4, 6e-4, 4e-4, -2e-4] {
            let ours = placed(20, R + leftover);
            for (from, to, edge, side) in [
                (19, 20, 1, Side::Arc),
                (10, 20, 1, Side::Arc),
                (20, 30, 2, Side::Straight),
            ] {
                let printed = bends.end(from, to, 20).unwrap();
                let solver = ours.station((edge, 20)).unwrap();
                assert_eq!(solver.unwrap().side, side);
                assert_eq!(
                    Station::agree(printed, solver),
                    Err(Missing::OtherDistance),
                    "{leftover} {side:?}"
                );
            }
        }
        // The same bend placed on its far tangent is the station, on each side only.
        let ours = placed(20, R);
        let arc = bends.end(19, 20, 20).unwrap();
        let straight = bends.end(20, 30, 20).unwrap();
        assert_eq!(Station::agree(arc, ours.station((1, 20)).unwrap()), Ok(()));
        assert_eq!(
            Station::agree(straight, ours.station((2, 20)).unwrap()),
            Ok(())
        );
        assert_eq!(
            Station::agree(straight, ours.station((1, 20)).unwrap()),
            Err(Missing::OtherSide)
        );
        // A node that is no placed corner has no station, and a corner two bends share
        // has none either.
        assert_eq!(ours.station((1, 30)), Ok(None));
        let shared = PlacedBends {
            corners: HashMap::from([(20, None)]),
        };
        assert_eq!(shared.station((1, 20)), Err(Missing::SharedCorner));
    }

    #[test]
    fn a_piece_that_ends_on_a_node_absent_from_the_input_is_not_identified() {
        // 20 -> 30 is the branch of a tee at 30. The output prints it as 20 -> 99 and
        // 99 -> 30, where 99 is no element node of the input. Nothing in the input places
        // 99 on the axis of 20 -> 30, so the piece at the corner keeps no station.
        let mut tee = input();
        tee.push(pipe(40, 30, [1.0, 0.0, 0.0]));
        tee.push(pipe(30, 50, [1.0, 0.0, 0.0]));
        let bends = PrintedBends::new(&tee);
        assert_eq!(bends.end(20, 99, 20), Err(Missing::UnknownElement));
        assert_eq!(bends.end(99, 20, 20), Err(Missing::UnknownElement));
        // The element entered backwards is refused the same way.
        let mut back = tee.clone();
        back[1] = pipe(30, 20, [0.0, 0.0, -3.0]);
        let back = PrintedBends::new(&back);
        assert_eq!(back.end(99, 20, 20), Err(Missing::UnknownElement));
        assert_eq!(back.end(20, 99, 20), Err(Missing::UnknownElement));
        assert_eq!(back.end(30, 20, 20).unwrap().unwrap().side, Side::Straight);
        // The whole element and the arc are still told apart, and the tee end of the
        // other piece stands on its own node.
        assert_eq!(bends.end(20, 30, 20).unwrap().unwrap().side, Side::Straight);
        assert_eq!(bends.end(19, 20, 20).unwrap().unwrap().side, Side::Arc);
        assert_eq!(bends.end(99, 30, 30), Ok(None));
        // A station of the arc is not accepted as the far node of the next element.
        assert_eq!(bends.end(20, 19, 20), Err(Missing::UnknownElement));
        assert_eq!(bends.end(20, 10, 20), Err(Missing::UnknownElement));
    }
}
