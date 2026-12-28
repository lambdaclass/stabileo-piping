//! Signed actions of the node on the member, in the original export axes.
//! Each endpoint is keyed by (station, other run end). Never substitute a nearby section.
use super::{
    parse_difference, runs, BTreeSet, CaesarCase, CaesarOutput, CaseReport, Comparison, HashMap,
    HashSet, Ours, PipingNetwork, Source,
};
use crate::check::ConditionSolution;
use dedaliano_engine::{element::compute_local_axes_3d, types::AnalysisResults3D};

type Pair = (usize, usize);
type Load = [[f64; 3]; 2];
type Ends = HashMap<Pair, Option<Load>>;

#[derive(Default)]
pub(super) struct Actions {
    // (network edge, physical end node), in plant coordinates.
    conditions: HashMap<String, [Ends; 2]>,
}

/// Largest load (N, N m) that may be lost at a node only CAESAR II has. It covers two values
/// printed to the pound or the foot-pound.
const PRINT_ROUNDING: f64 = 5.0;

/// Pairs of common nodes joined by exactly one route that meets no other common node. A route
/// is a direct member or a connected group of members between nodes only one model has, even
/// when that group branches. With two routes the node numbers cannot tell their ends apart.
pub(super) fn single_routes(
    members: impl Iterator<Item = Pair> + Clone,
    common: &HashSet<usize>,
) -> HashSet<Pair> {
    let mut near: HashMap<usize, Vec<usize>> = HashMap::new();
    for (a, b) in members.clone() {
        near.entry(a).or_default().push(b);
        near.entry(b).or_default().push(a);
    }
    let mut routes: HashMap<Pair, usize> = HashMap::new();
    for (a, b) in members {
        if common.contains(&a) && common.contains(&b) {
            *routes.entry((a.min(b), a.max(b))).or_default() += 1;
        }
    }
    let mut seen = HashSet::new();
    for &start in near.keys().filter(|n| !common.contains(n)) {
        if !seen.insert(start) {
            continue;
        }
        let (mut stack, mut border) = (vec![start], BTreeSet::new());
        while let Some(n) = stack.pop() {
            for &m in &near[&n] {
                if common.contains(&m) {
                    border.insert(m);
                } else if seen.insert(m) {
                    stack.push(m);
                }
            }
        }
        let border: Vec<_> = border.into_iter().collect();
        for (i, &a) in border.iter().enumerate() {
            for &b in &border[i + 1..] {
                *routes.entry((a, b)).or_default() += 1;
            }
        }
    }
    routes.retain(|_, n| *n == 1);
    routes.into_keys().collect()
}

/// At a station absent from our mesh the two member actions should cancel.
/// A missing side is not evidence of equilibrium.
pub(super) fn unbalanced_nodes(case: &CaesarCase) -> HashSet<usize> {
    let mut at: HashMap<usize, Vec<Load>> = HashMap::new();
    for f in &case.forces {
        for (k, node) in [f.from, f.to].into_iter().enumerate() {
            at.entry(node)
                .or_default()
                .push([f.force_n[k], f.moment_nm[k]]);
        }
    }
    at.into_iter()
        .filter_map(|(node, loads)| {
            let balanced = loads.len() == 2
                && (0..2).all(|q| {
                    (0..3).all(|i| (loads[0][q][i] + loads[1][q][i]).abs() <= PRINT_ROUNDING)
                });
            (!balanced).then_some(node)
        })
        .collect()
}

/// Printed actions at the ends of each run. `None` marks an end that is not unique, or a run
/// that takes load at a node our model lacks. The import moved that load to another node.
type PrintedEnds = HashMap<Pair, Option<(Load, Pair)>>;
fn printed_ends(case: &CaesarCase, common: &HashSet<usize>) -> PrintedEnds {
    let list: Vec<_> = case
        .forces
        .iter()
        .enumerate()
        .map(|(i, e)| (e.from, e.to, i))
        .collect();
    let single = single_routes(list.iter().map(|&(a, b, _)| (a, b)), common);
    let mut ends = PrintedEnds::new();
    let unbalanced = unbalanced_nodes(case);
    for ((lo, hi), parts) in runs(&list, common) {
        let mut at: HashMap<usize, Vec<Load>> = HashMap::new();
        for &i in &parts {
            let f = &case.forces[i];
            for (k, node) in [f.from, f.to].into_iter().enumerate() {
                at.entry(node)
                    .or_default()
                    .push([f.force_n[k], f.moment_nm[k]]);
            }
        }
        let balanced = at
            .keys()
            .all(|&n| n == lo || n == hi || !unbalanced.contains(&n));
        for (n, other) in [(lo, hi), (hi, lo)] {
            let load = match at.get(&n).map(Vec::as_slice) {
                Some(&[load])
                    if balanced
                        && single.contains(&(lo, hi))
                        && load.iter().flatten().all(|v| v.is_finite()) =>
                {
                    parts
                        .iter()
                        .map(|&i| &case.forces[i])
                        .find(|f| f.from == n || f.to == n)
                        .map(|f| (load, (f.from, f.to)))
                }
                _ => None,
            };
            ends.insert((n, other), load);
        }
    }
    ends
}

/// Signed printed cases that add up to `case`. Its own report comes first, then the reports
/// of its difference. Returns false when one of them has no force report.
pub(super) fn printed_terms<'a>(
    out: &'a CaesarOutput,
    case: &'a CaesarCase,
    src: &Source,
    sign: f64,
    terms: &mut Vec<(f64, &'a CaesarCase)>,
) -> bool {
    if !case.forces.is_empty() {
        terms.push((sign, case));
        return true;
    }
    let (Source::Diff(a, b), Some((i, j))) = (src, parse_difference(case)) else {
        return false;
    };
    let find = |id| out.cases.iter().find(|c| c.number == Some(id));
    let (Some(first), Some(second)) = (find(i), find(j)) else {
        return false;
    };
    // Visit both, so that a half printed difference can be reported.
    let left = printed_terms(out, first, a, sign, terms);
    let right = printed_terms(out, second, b, -sign, terms);
    left && right
}

fn subtract(a: Load, b: Load) -> Load {
    std::array::from_fn(|i| std::array::from_fn(|j| a[i][j] - b[i][j]))
}

impl Actions {
    pub(super) fn collect(
        &mut self,
        net: &PipingNetwork,
        sol: &ConditionSolution,
        stations: &super::StationMap,
    ) {
        let c = &sol.compiled;
        let input = &c.ope_input;
        let nodes: HashMap<_, _> = input.nodes.values().map(|n| (n.id, n)).collect();
        let elements: HashMap<_, _> = input.elements.values().map(|e| (e.id, e)).collect();
        let edges: HashMap<_, _> = net.edges.iter().map(|e| (e.id, e)).collect();
        let points: HashMap<_, _> = net.nodes.iter().map(|n| (n.id, n.position)).collect();
        let recover = |r: &AnalysisResults3D| {
            let forces: HashMap<_, _> =
                r.element_forces.iter().map(|f| (f.element_id, f)).collect();
            let mut ends = Ends::new();
            for m in &c.elements {
                let Some(edge) = edges.get(&m.edge_id) else {
                    continue;
                };
                let (Some(e), Some(f)) = (
                    elements.get(&m.solver_element_id),
                    forces.get(&m.solver_element_id),
                ) else {
                    continue;
                };
                let (Some(a), Some(b)) = (nodes.get(&e.node_i), nodes.get(&e.node_j)) else {
                    continue;
                };
                let (x, y, z) = compute_local_axes_3d(
                    a.x,
                    a.y,
                    a.z,
                    b.x,
                    b.y,
                    b.z,
                    e.local_yx,
                    e.local_yy,
                    e.local_yz,
                    e.roll_angle,
                    false,
                );
                let global = |u: f64, v: f64, w: f64| {
                    std::array::from_fn(|k| x[k] * u + y[k] * v + z[k] * w)
                };
                // Node-on-element convention, as in the pump end loads. At a terminal
                // anchor this is opposite to the pipe-on-restraint report.
                for (node, p, start, load) in [
                    (
                        edge.from,
                        a,
                        true,
                        [
                            global(-f.n_start, f.vy_start, f.vz_start),
                            global(f.mx_start, f.my_start, f.mz_start),
                        ],
                    ),
                    (
                        edge.to,
                        b,
                        false,
                        [
                            global(f.n_end, -f.vy_end, -f.vz_end),
                            global(-f.mx_end, -f.my_end, -f.mz_end),
                        ],
                    ),
                ] {
                    let Some(q) = points.get(&node) else { continue };
                    let pos = [p.x + c.plan_offset[0], p.y + c.plan_offset[1], p.z];
                    if stations.is_member(
                        (m.edge_id, node),
                        m.solver_element_id,
                        start,
                        (0..3).all(|i| (q[i] - pos[i]).abs() < 1e-7),
                    ) {
                        ends.entry((m.edge_id, node))
                            .and_modify(|v| *v = None)
                            .or_insert(Some(load));
                    }
                }
            }
            ends
        };
        let case = &sol.cases[0];
        self.conditions.insert(
            sol.cond.id.clone(),
            [
                recover(&case.ope),
                recover(case.sus_installed.as_ref().unwrap_or(&case.sus)),
            ],
        );
    }

    fn get(&self, src: &Source, key: Pair) -> Option<Load> {
        match src {
            Source::Ope(id) => *self.conditions.get(id)?[0].get(&key)?,
            Source::Sus(id) => *self.conditions.get(id)?[1].get(&key)?,
            Source::Diff(a, b) => Some(subtract(self.get(a, key)?, self.get(b, key)?)),
        }
    }

    pub(super) fn compare(
        &self,
        net: &PipingNetwork,
        ours: &Ours,
        out: &CaesarOutput,
        case: &CaesarCase,
        src: &Source,
        report: &mut CaseReport,
    ) {
        let mut terms = Vec::new();
        if !printed_terms(out, case, src, 1.0, &mut terms) {
            if !terms.is_empty() {
                report.notes.push(
                    "Signed end actions not compared. A case in the difference has no global force report."
                        .into(),
                );
            }
            return;
        }
        if case.forces.is_empty() {
            if let Some((i, j)) = parse_difference(case) {
                // Nested differences can have no global report of their own.
                // Keep repeated operands and the sign used on each printed row.
                let printed = terms
                    .iter()
                    .filter_map(|(sign, case)| {
                        let op = if *sign < 0.0 { "-" } else { "+" };
                        case.number.map(|n| format!("{op}L{n}"))
                    })
                    .collect::<Vec<_>>()
                    .join(" ");
                report.notes.push(format!(
                    "Signed end actions reconstructed as L{i} minus L{j}. Printed global reports {printed}."
                ));
            }
        }
        // A node in another comparable action report still splits runs.
        let common: HashSet<_> = out
            .cases
            .iter()
            .chain([case])
            .filter(|c| !super::is_alternate(c))
            .flat_map(|c| &c.forces)
            .flat_map(|f| [f.from, f.to])
            .filter(|n| ours.has_node(*n))
            .collect();
        let members: Vec<_> = net.edges.iter().map(|e| (e.from, e.to, e.id)).collect();
        let groups = runs(&members, &common);
        let single = single_routes(net.edges.iter().map(|e| (e.from, e.to)), &common);
        let edges: HashMap<_, _> = net.edges.iter().map(|e| (e.id, e)).collect();
        let printed: Vec<_> = terms
            .iter()
            .map(|&(sign, c)| (sign, printed_ends(c, &common)))
            .collect();
        let keys: BTreeSet<Pair> = printed
            .iter()
            .flat_map(|(_, ends)| ends.keys().copied())
            .collect();
        for (n, other) in keys {
            let pair = || {
                let run = (n.min(other), n.max(other));
                let mut adjacent = groups
                    .get(&run)
                    .filter(|_| single.contains(&run))?
                    .iter()
                    .filter(|id| {
                        let edge = edges[id];
                        edge.from == n || edge.to == n
                    });
                let edge = *adjacent.next()?;
                let mut reference = Load::default();
                for (sign, ends) in &printed {
                    let (load, (from, to)) = (*ends.get(&(n, other))?)?;
                    ours.stations.check((edge, n), from, to).ok()?;
                    for (sum, v) in reference.iter_mut().flatten().zip(load.iter().flatten()) {
                        *sum += sign * v;
                    }
                }
                let calculated = self.get(src, (edge, n))?;
                adjacent
                    .next()
                    .is_none()
                    .then_some((reference, calculated, edge))
            };
            let Some((reference, calculated, edge)) = pair() else {
                report.unmatched.push(format!(
                    "End N{n} toward N{other} · no unique coincident member end in both results."
                ));
                continue;
            };
            if ours.stations.is_tangent((edge, n)) {
                report.tangent_ends.insert((n, other));
            }
            for (k, quantity) in ["End force", "End moment"].into_iter().enumerate() {
                report.rows.push(Comparison {
                    partial_ends: None,
                    quantity,
                    node: n,
                    to: Some(other),
                    reference: reference[k].map(|x| x / 1000.).to_vec(),
                    calculated: ours.axes(calculated[k]).to_vec(),
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{check::solve_condition, StressOptions, StressResult};
    use piping_interop::caesar_xml::CaesarElementForce;
    use piping_ir::{
        EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingEdge,
        PipingNode, StressCase, SupportKind,
    };

    /// Synthetic DN 150 pipe, anchored at the first node.
    fn network(points: &[(usize, [f64; 3])], edges: &[Pair], bend: Option<f64>) -> PipingNetwork {
        PipingNetwork {
            version: 1,
            name: "synthetic".into(),
            install_temperature_c: 21.0,
            fluid: Fluid {
                property_model: None,
                specific_heat_j_kg_k: None,
                name: "water".into(),
                density_kg_m3: 1000.0,
                dynamic_viscosity_pa_s: 1.0e-3,
                vapor_pressure_pa: 2_339.0,
            },
            materials: [("a106".to_string(), MaterialSpec::a106_gr_b())].into(),
            conditions: vec![OperatingCondition {
                id: "L1".into(),
                name: "hot".into(),
                temperature_c: 120.0,
                pressure_pa: 0.0,
                cycles: 7_000,
            }],
            nodes: points
                .iter()
                .enumerate()
                .map(|(i, &(id, position))| PipingNode {
                    id,
                    name: None,
                    position,
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: if i == 0 {
                        SupportKind::Anchor
                    } else {
                        SupportKind::Free
                    },
                    imposed_displacement_m: None,
                    external_load_kn: None,
                })
                .collect(),
            edges: edges
                .iter()
                .enumerate()
                .map(|(i, &(from, to))| PipingEdge {
                    hydraulic_data: Default::default(),
                    id: i + 1,
                    name: None,
                    from,
                    to,
                    kind: EdgeKind::Pipe {
                        dn: 150,
                        schedule: "40".into(),
                        roughness_m: 4.5e-5,
                        minor_loss_k: 0.0,
                        bend_radius_m: bend.filter(|_| i == 0),
                        insulation_thickness_m: 0.0,
                        insulation_density_kg_m3: 0.0,
                    },
                    material: "a106".into(),
                })
                .collect(),
            obstacles: vec![],
            stress_data: Default::default(),
        }
    }

    fn solve(net: &PipingNetwork) -> (StressResult, ConditionSolution, Actions) {
        let (result, sol) =
            solve_condition(net, &net.conditions[0], &StressOptions::default()).unwrap();
        let mut actions = Actions::default();
        actions.collect(net, &sol, &Default::default());
        (result, sol, actions)
    }

    fn case(number: u32, definition: &str, forces: Vec<CaesarElementForce>) -> CaesarCase {
        CaesarCase {
            label: format!("CASE {number}"),
            number: Some(number),
            kind: "OPE".into(),
            definition: definition.into(),
            displacements: Default::default(),
            restraints: vec![],
            stress_codes: Default::default(),
            stresses: vec![],
            forces,
        }
    }

    /// A weightless element under `f` (force and moment) at its `from` end.
    fn row(from: usize, to: usize, f: f64) -> CaesarElementForce {
        CaesarElementForce {
            from,
            to,
            force_n: [[f; 3], [-f; 3]],
            moment_nm: [[2. * f; 3], [-2. * f; 3]],
        }
    }

    fn ope(id: &str) -> Source {
        Source::Ope(id.into())
    }

    fn diff(a: Source, b: Source) -> Source {
        Source::Diff(Box::new(a), Box::new(b))
    }

    /// Compare case `number` of `cases`, with every end of ours at `level` kN in `L<n>`.
    fn compare(edges: &[Pair], cases: Vec<CaesarCase>, number: u32, src: &Source) -> CaseReport {
        let ids: BTreeSet<_> = edges.iter().flat_map(|e| [e.0, e.1]).collect();
        let points: Vec<_> = ids.iter().map(|&n| (n, [n as f64, 0., 0.])).collect();
        let net = network(&points, edges, None);
        let mut actions = Actions::default();
        for level in 1..=4 {
            let ends: Ends = net
                .edges
                .iter()
                .flat_map(|e| [(e.id, e.from), (e.id, e.to)])
                .map(|k| (k, Some([[level as f64; 3]; 2])))
                .collect();
            actions
                .conditions
                .insert(format!("L{level}"), [ends.clone(), ends]);
        }
        let line = network(&[(1, [0.; 3]), (2, [1., 0., 0.])], &[(1, 2)], None);
        let (result, ..) = solve(&line);
        let out = CaesarOutput {
            cases,
            ..Default::default()
        };
        let mut report = CaseReport::default();
        actions.compare(
            &net,
            &ours(&result, &net, false),
            &out,
            out.cases.iter().find(|c| c.number == Some(number)).unwrap(),
            src,
            &mut report,
        );
        report
    }

    fn ours<'a>(result: &'a StressResult, net: &PipingNetwork, y_up: bool) -> Ours<'a> {
        Ours {
            stations: Default::default(),
            expansion: HashMap::new(),
            held: HashMap::new(),
            result,
            single: true,
            y_up,
            nodes: net.nodes.iter().map(|n| n.id).collect(),
        }
    }

    fn ends_of(report: &CaseReport) -> Vec<Pair> {
        report
            .rows
            .iter()
            .filter(|r| r.quantity == "End force")
            .map(|r| (r.node, r.to.unwrap()))
            .collect()
    }

    fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
        [
            a[1] * b[2] - a[2] * b[1],
            a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0],
        ]
    }

    fn near(a: [f64; 3], b: [f64; 3]) {
        for i in 0..3 {
            assert!((a[i] - b[i]).abs() < 1e-6, "{a:?} {b:?}");
        }
    }

    const HELD: [f64; 6] = [1.1, -2.3, 0.7, 0.9, -0.4, 1.7];
    const HOT: [f64; 6] = [-0.6, 0.8, 1.9, -1.2, 0.5, 0.3];

    /// Skew pipe in space with its second edge drawn from the tip backwards.
    fn skew() -> PipingNetwork {
        let points = [
            (1, [10., -4., 2.]),
            (2, [12., -1., 3.5]),
            (3, [11., 2., 6.]),
        ];
        let mut net = network(&points, &[(1, 2), (3, 2)], None);
        net.nodes[2].external_load_kn = Some(HELD);
        net.stress_data.cases.insert(
            "L1".into(),
            StressCase {
                loads: [(3, HOT)].into(),
                ..Default::default()
            },
        );
        net
    }

    #[test]
    fn both_ends_balance_weight_and_applied_loads_in_global_axes() {
        let net = skew();
        let (_, sol, actions) = solve(&net);
        for src in [ope("L1"), Source::Sus("L1".into())] {
            for (edge, meta) in net.edges.iter().zip(&sol.compiled.edges) {
                assert_eq!(edge.id, meta.edge_id);
                let at = |n| net.nodes.iter().find(|k| k.id == n).unwrap().position;
                let (a, b) = (at(edge.from), at(edge.to));
                let arm: [f64; 3] = std::array::from_fn(|i| b[i] - a[i]);
                let length = arm.iter().map(|v| v * v).sum::<f64>().sqrt();
                let weight = [0., 0., -meta.weight_kn_m * length];
                let from = actions.get(&src, (edge.id, edge.from)).unwrap();
                let to = actions.get(&src, (edge.id, edge.to)).unwrap();
                near(
                    std::array::from_fn(|i| from[0][i] + to[0][i] + weight[i]),
                    [0.; 3],
                );
                // Moments about the `from` end.
                let (tip, own) = (cross(arm, to[0]), cross(arm.map(|v| v / 2.), weight));
                near(
                    std::array::from_fn(|i| from[1][i] + to[1][i] + tip[i] + own[i]),
                    [0.; 3],
                );
            }
            let (left, right) = (
                actions.get(&src, (1, 2)).unwrap(),
                actions.get(&src, (2, 2)).unwrap(),
            );
            for q in 0..2 {
                near(left[q], right[q].map(|v| -v));
            }
        }
        // The node passes the applied load to the free end with its own sign.
        let sus = actions.get(&Source::Sus("L1".into()), (2, 3)).unwrap();
        near(sus[0], [HELD[0], HELD[1], HELD[2]]);
        near(sus[1], [HELD[3], HELD[4], HELD[5]]);
        let exp = actions
            .get(&diff(ope("L1"), Source::Sus("L1".into())), (2, 3))
            .unwrap();
        near(exp[0], [HOT[0], HOT[1], HOT[2]]);
        near(exp[1], [HOT[3], HOT[4], HOT[5]]);
    }

    #[test]
    fn reversed_rows_keep_their_end_and_export_axes() {
        let net = skew();
        let (result, _, actions) = solve(&net);
        // Y up in the export: (x, y, z) of the plant reads (x, z, -y).
        let tip = |f: [f64; 6]| {
            (
                [f[0], f[2], -f[1]].map(|v| v * 1000.),
                [f[3], f[5], -f[4]].map(|v| v * 1000.),
            )
        };
        let (force, moment) = tip(HELD);
        let far = [[7.; 3]; 2];
        let mut out = CaesarOutput::default();
        for (from, to, k) in [(2, 3, 1), (3, 2, 0)] {
            let mut e = row(from, to, 0.);
            (e.force_n, e.moment_nm) = (far, far);
            (e.force_n[k], e.moment_nm[k]) = (force, moment);
            out.cases = vec![case(2, "W", vec![e])];
            let mut report = CaseReport::default();
            actions.compare(
                &net,
                &ours(&result, &net, true),
                &out,
                &out.cases[0],
                &Source::Sus("L1".into()),
                &mut report,
            );
            let rows: Vec<_> = report.rows.iter().filter(|r| r.node == 3).collect();
            assert_eq!(rows.len(), 2);
            for r in rows {
                assert_eq!(r.to, Some(2));
                near(
                    r.reference.clone().try_into().unwrap(),
                    r.calculated.clone().try_into().unwrap(),
                );
            }
        }
    }

    #[test]
    fn a_trimmed_bend_corner_has_no_end() {
        let points = [(1, [0.; 3]), (2, [3., 0., 0.]), (3, [3., 3., 0.])];
        let net = network(&points, &[(1, 2), (2, 3)], Some(0.229));
        let (_, _, actions) = solve(&net);
        assert!(actions.get(&ope("L1"), (1, 1)).is_some());
        assert!(actions.get(&ope("L1"), (2, 3)).is_some());
        // The export's node 2 is the far tangent. Ours is the corner.
        assert!(actions.get(&ope("L1"), (1, 2)).is_none());
        assert!(actions.get(&ope("L1"), (2, 2)).is_none());
    }

    #[test]
    fn a_verified_far_tangent_pairs_both_sides_but_never_the_wrong_radius() {
        use super::super::{
            stations::{InputBend, InputElement, PrintedBends},
            StationMap,
        };
        let points = [(1, [0.; 3]), (2, [3., 0., 0.]), (3, [3., 3., 0.])];
        let net = network(&points, &[(1, 2), (2, 3)], Some(0.229));
        let (_, sol, _) = solve(&net);
        let resolve = |radius_m| {
            let mut map = StationMap::new(PrintedBends::new(&[
                InputElement {
                    from: 1,
                    to: 2,
                    delta_m: points[1].1,
                    bend: Some(InputBend {
                        radius_m,
                        stations: vec![10],
                    }),
                },
                InputElement {
                    from: 2,
                    to: 3,
                    delta_m: [0., 3., 0.],
                    bend: None,
                },
            ]));
            map.resolve(&net, std::slice::from_ref(&sol));
            map
        };
        let map = resolve(0.229);
        use super::super::stations::{diagnose, NoEnd, Side};
        assert_eq!(
            diagnose(&net, &sol.compiled, (1, 2)),
            NoEnd::BendFarTangent(Side::Arc)
        );
        assert_eq!(
            diagnose(&net, &sol.compiled, (2, 2)),
            NoEnd::BendFarTangent(Side::Straight)
        );
        assert_eq!(diagnose(&net, &sol.compiled, (1, 1)), NoEnd::HasEnd);
        assert_eq!(
            diagnose(&net, &sol.compiled, (99, 1)),
            NoEnd::EdgeWithoutMembers
        );
        map.check((1, 2), 10, 2).unwrap();
        map.check((2, 2), 2, 3).unwrap();
        assert!(map.check((1, 2), 2, 3).is_err());
        assert!(resolve(0.230).check((2, 2), 2, 3).is_err());
        let mut actions = Actions::default();
        actions.collect(&net, &sol, &map);
        let arc = actions.get(&ope("L1"), (1, 2)).unwrap();
        let straight = actions.get(&ope("L1"), (2, 2)).unwrap();
        assert!(arc[0][2].abs() > 0.01);
        for j in 0..2 {
            near(arc[j], straight[j].map(|x| -x));
        }
    }

    #[test]
    fn parallel_routes_are_matched_only_when_a_common_node_separates_them() {
        let net = [(1, 2), (1, 3), (3, 2)];
        let report = compare(
            &net,
            vec![case(
                1,
                "W",
                vec![row(1, 2, 1.), row(1, 3, 2.), row(2, 3, 3.)],
            )],
            1,
            &ope("L1"),
        );
        assert_eq!(ends_of(&report).len(), 6);
        // Node 3 is ours alone. The printed row can be either route.
        let report = compare(&net, vec![case(1, "W", vec![row(1, 2, 1.)])], 1, &ope("L1"));
        assert!(report.rows.is_empty());
        assert_eq!(report.unmatched.len(), 2);
        // Our second route branches at node 3, so it is not a run from 1 to 2.
        let net = [(1, 2), (1, 3), (3, 2), (3, 4)];
        let report = compare(&net, vec![case(1, "W", vec![row(1, 2, 1.)])], 1, &ope("L1"));
        assert!(report.rows.is_empty());
        // Two printed routes against one of ours, one of them through a branch.
        let printed = vec![row(1, 2, 1.), row(1, 9, 1.), row(9, 2, 1.), row(9, 8, 0.)];
        let report = compare(&[(1, 2)], vec![case(1, "W", printed)], 1, &ope("L1"));
        assert!(!ends_of(&report).contains(&(1, 2)));
        assert!(!ends_of(&report).contains(&(2, 1)));
    }

    #[test]
    fn a_difference_never_mixes_routes_from_incomplete_reports() {
        // L2 omits the direct member and the branch at node 3, which L1 omits altogether.
        let net = [(1, 2), (1, 3), (3, 2), (3, 4)];
        let cases = vec![
            case(1, "W+T1", vec![row(1, 2, 5.)]),
            case(2, "W", vec![row(1, 3, 1.), row(3, 2, 1.)]),
            case(3, "L3=L1-L2", vec![]),
        ];
        let report = compare(&net, cases, 3, &diff(ope("L1"), ope("L2")));
        assert!(report.rows.is_empty());
        assert_eq!(report.unmatched.len(), 6);
    }

    #[test]
    fn a_run_loaded_at_a_node_we_lack_is_not_compared() {
        let through = |f| vec![case(1, "W", vec![row(1, 9, 1000.), row(9, 2, f)])];
        let report = compare(&[(1, 2)], through(1000.), 1, &ope("L1"));
        assert_eq!(ends_of(&report), [(1, 2), (2, 1)]);
        let report = compare(&[(1, 2)], through(400.), 1, &ope("L1"));
        assert!(report.rows.is_empty());
        assert_eq!(report.unmatched.len(), 2);
    }

    #[test]
    fn nested_differences_keep_every_sign() {
        let nested = |last: Vec<_>| {
            vec![
                case(1, "W+T1", vec![row(1, 2, 9000.)]),
                case(2, "W", vec![row(2, 1, 2000.)]),
                case(3, "W+T2", last),
                case(4, "L4=L1-L2", vec![]),
                case(5, "L5=L3-L4", vec![]),
            ]
        };
        let src = diff(ope("L3"), diff(ope("L1"), ope("L2")));
        let report = compare(&[(1, 2)], nested(vec![row(1, 2, 500.)]), 5, &src);
        // 0.5 - (9 - (-2)) kN at node 1, and 3 - (1 - 2) kN of ours.
        let at = |q, n| {
            report
                .rows
                .iter()
                .find(|r| r.quantity == q && r.node == n)
                .unwrap()
        };
        assert_eq!(at("End force", 1).reference, [-10.5; 3]);
        assert_eq!(at("End force", 2).reference, [10.5; 3]);
        assert_eq!(at("End moment", 1).reference, [-21.; 3]);
        assert_eq!(at("End force", 1).calculated, [4.; 3]);
        // Without one report there is no difference, and the page says why.
        let report = compare(&[(1, 2)], nested(vec![]), 5, &src);
        assert!(report.rows.is_empty());
        assert_eq!(report.notes.len(), 1);
    }
}
