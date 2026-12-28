//! Signed actions of the node on the member, in the original export axes.
//! Each endpoint is keyed by (station, other run end). Never substitute a nearby section.
use super::{
    parse_difference, runs, BTreeMap, CaesarCase, CaesarOutput, CaseReport, Comparison, HashMap,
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

fn subtract(a: Load, b: Load) -> Load {
    std::array::from_fn(|i| std::array::from_fn(|j| a[i][j] - b[i][j]))
}

impl Actions {
    pub(super) fn collect(&mut self, net: &PipingNetwork, sol: &ConditionSolution) {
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
                for (node, p, load) in [
                    (
                        edge.from,
                        a,
                        [
                            global(-f.n_start, f.vy_start, f.vz_start),
                            global(f.mx_start, f.my_start, f.mz_start),
                        ],
                    ),
                    (
                        edge.to,
                        b,
                        [
                            global(f.n_end, -f.vy_end, -f.vz_end),
                            global(-f.mx_end, -f.my_end, -f.mz_end),
                        ],
                    ),
                ] {
                    let Some(q) = points.get(&node) else { continue };
                    let pos = [p.x + c.plan_offset[0], p.y + c.plan_offset[1], p.z];
                    if (0..3).all(|i| (q[i] - pos[i]).abs() < 1e-7) {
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
        let (a, b) = if !case.forces.is_empty() {
            (case, None)
        } else if let (Source::Diff(..), Some((i, j))) = (src, parse_difference(&case.definition)) {
            let lookup = |id| {
                out.cases
                    .iter()
                    .find(|c| c.number == Some(id) && !c.forces.is_empty())
            };
            let (Some(a), Some(b)) = (lookup(i), lookup(j)) else {
                return;
            };
            report.notes.push(format!(
                "Signed end actions reconstructed from global reports L{i} minus L{j}."
            ));
            (a, Some(b))
        } else {
            return;
        };
        let common: HashSet<_> = a
            .forces
            .iter()
            .flat_map(|f| [f.from, f.to])
            .filter(|n| ours.has_node(*n))
            .collect();
        let members: Vec<_> = net.edges.iter().map(|e| (e.from, e.to, e.id)).collect();
        let groups = runs(&members, &common);
        let edges: HashMap<_, _> = net.edges.iter().map(|e| (e.id, e)).collect();
        let refs = |c: &CaesarCase| {
            let mut ends = Ends::new();
            let list: Vec<_> = c
                .forces
                .iter()
                .enumerate()
                .map(|(i, e)| (e.from, e.to, i))
                .collect();
            for ((lo, hi), parts) in runs(&list, &common) {
                for (n, other) in [(lo, hi), (hi, lo)] {
                    let mut found = parts.iter().flat_map(|&i| {
                        let f = &c.forces[i];
                        [f.from, f.to]
                            .into_iter()
                            .enumerate()
                            .filter_map(move |(k, node)| {
                                (n == node).then_some([f.force_n[k], f.moment_nm[k]])
                            })
                    });
                    let load = found.next().filter(|_| found.next().is_none() && lo != hi);
                    ends.insert((n, other), load);
                }
            }
            ends
        };
        let first = refs(a);
        let second = b.map(refs);
        let mut keys: BTreeMap<_, _> = first.iter().map(|(&k, &v)| (k, v)).collect();
        if let Some(s) = &second {
            for &key in s.keys() {
                keys.entry(key).or_default();
            }
        }
        for ((n, other), row) in keys {
            let pair = || {
                let reference = if let Some(s) = &second {
                    subtract(row?, s.get(&(n, other)).copied().flatten()?)
                } else {
                    row?
                };
                let mut adjacent = groups
                    .get(&(n.min(other), n.max(other)))?
                    .iter()
                    .filter(|id| {
                        let edge = edges[id];
                        edge.from == n || edge.to == n
                    });
                let calculated = self.get(src, (*adjacent.next()?, n))?;
                adjacent.next().is_none().then_some((reference, calculated))
            };
            let Some((reference, calculated)) = pair() else {
                report.unmatched.push(format!(
                    "End N{n} toward N{other} · no unique coincident member end in both results."
                ));
                continue;
            };
            for (k, quantity) in ["End force", "End moment"].into_iter().enumerate() {
                report.rows.push(Comparison {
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
