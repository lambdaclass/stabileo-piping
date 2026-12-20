//! Continuous equal tees for the pressure-cycle wall calculation. Each tube
//! terminates at the analytic intersection with the other two. Only sections
//! at the same network node can share vertices. There are no interior caps.
mod brick;
mod front;
use super::{add, cross, difference, dot, element, rotate, scale, Model, Section, Vector};
use piping_ir::{NodeId, PipingNetwork, SupportKind};
use std::collections::HashMap;
use std::f64::consts::TAU;

pub(super) const SECTORS: usize = 28;
pub(super) const LAYERS: usize = 2;
const RING: usize = 2 * SECTORS;
const COLLAR: usize = 15;
const LIMIT: usize = 20_000;

struct Cell {
    vertices: [usize; 20],
    bore: bool,
    cap: bool,
}
#[derive(Default)]
struct Mesh {
    cells: Vec<Cell>,
    points: Vec<Vector>,
    // A local dimensionless key at a particular junction. Never merge close
    // but unrelated runs, even when their global coordinates coincide.
    ports: HashMap<(NodeId, [i64; 3]), usize>,
    loads: Vec<(usize, usize)>,
    fixed: Vec<usize>,
}
#[derive(Clone, Copy)]
struct Seam {
    axis: Vector,
    branch: bool,
}
impl Seam {
    fn cut(self, v: Vector) -> f64 {
        let a = dot(self.axis, v);
        if self.branch {
            a.abs()
        } else {
            a.max(0.)
        }
    }
}

fn seam(net: &PipingNetwork, id: NodeId, t: Vector) -> Option<Seam> {
    let p = net.node(id).unwrap().position;
    let mut perpendicular = Vec::new();
    for e in &net.edges {
        let other = if e.from == id {
            e.to
        } else if e.to == id {
            e.from
        } else {
            continue;
        };
        let d = difference(net.node(other).unwrap().position, p);
        if dot(d, t).abs() < 0.5 * dot(d, d).sqrt() {
            let a = difference(d, scale(t, dot(d, t)));
            perpendicular.push((other, scale(a, 1. / dot(a, a).sqrt())));
        }
    }
    perpendicular.sort_by_key(|r| r.0);
    perpendicular.first().map(|&(_, axis)| Seam {
        axis,
        branch: perpendicular.len() == 2,
    })
}

impl Mesh {
    fn vertex(&mut self, p: Vector, boundary: Option<(NodeId, Vector)>, ro: f64) -> usize {
        let mut next = self.points.len();
        if let Some((id, offset)) = boundary {
            let key = offset.map(|v| (v / ro * 1e8).round() as i64);
            next = *self.ports.entry((id, key)).or_insert(next);
        }
        if next == self.points.len() {
            self.points.push(p);
        }
        next
    }

    fn run(
        &mut self,
        net: &PipingNetwork,
        model: &Model,
        path: &[&piping_ir::PipingEdge],
    ) -> Result<(), String> {
        let sec = &model.section;
        let point = |id| net.node(id).unwrap().position;
        let from = path[0].from;
        let to = path.last().unwrap().to;
        let d = difference(point(to), point(from));
        let length = dot(d, d).sqrt();
        let t = scale(d, 1. / length);
        let start = seam(net, from, t);
        let end = seam(net, to, t);
        let a = start.or(end).ok_or("Missing wall junction")?.axis;
        // Align the two angular grids modulo a whole sector. If successive
        // branches are in different planes, spread the remaining twist over
        // the run. Quarter-circle seam breakpoints must be brick boundaries.
        let twist = if let Some(s) = end {
            let angle = dot(cross(a, s.axis), t).atan2(dot(a, s.axis));
            let pitch = TAU / SECTORS as f64;
            angle - (angle / pitch).round() * pitch
        } else {
            0.
        };
        let mut distance = length;
        for &edge in path.iter().rev() {
            let delta = difference(point(edge.to), point(edge.from));
            let len = dot(delta, delta).sqrt();
            distance -= len;
            let left = start.filter(|_| edge.from == from);
            let right = end.filter(|_| edge.to == to);
            let count = usize::from(left.is_some()) + usize::from(right.is_some());
            let zone = (sec.ro * 2.4).min(len / count.max(1) as f64);
            if count > 0 && zone <= sec.ro * 1.01 {
                return Err(
                    "Insufficient straight length for continuous wall tee intersection".into(),
                );
            }
            let mid = (len - zone * count as f64).max(0.);
            let middle = if mid > 1e-10 * sec.ro {
                (mid / (0.6 * sec.ro)).ceil() as usize
            } else {
                0
            };
            let nl = if left.is_some() { COLLAR } else { 0 };
            let nr = if right.is_some() { COLLAR } else { 0 };
            let n = middle.saturating_add(nl + nr);
            if n == 0 || n > (LIMIT - self.cells.len()) / (SECTORS * LAYERS) {
                return Err(format!("Continuous tee wall mesh exceeds {LIMIT} bricks"));
            }
            let anchor = matches!(net.node(edge.from).unwrap().support, SupportKind::Anchor);
            let seat = model.seats.iter().position(|s| s.id == edge.to);
            let mut nodes = HashMap::new();
            for i in (0..n).rev() {
                for j in 0..SECTORS {
                    for k in 0..LAYERS {
                        let vertices = brick::NODES.map(|[dr, da, dx]| {
                            let u = 2 * i + (1 + dx) as usize;
                            let v = (2 * j + (1 + da) as usize) % RING;
                            let w = 2 * k + (1 + dr) as usize;
                            *nodes.entry((u, v, w)).or_insert_with(|| {
                                let radius =
                                    sec.ri + (sec.ro - sec.ri) * w as f64 / (2 * LAYERS) as f64;
                                let grade = |s: f64| s * (0.12 + 0.88 * s);
                                let (x, fade) = if u < 2 * nl {
                                    let f = grade(u as f64 / (2 * nl) as f64);
                                    (zone * f, 1. - f)
                                } else if u > 2 * (n - nr) {
                                    let f = grade((2 * n - u) as f64 / (2 * nr) as f64);
                                    (len - zone * f, f - 1.)
                                } else {
                                    let base = if nl > 0 { zone } else { 0. };
                                    (
                                        base + mid * (u - 2 * nl) as f64
                                            / (2 * middle.max(1)) as f64,
                                        0.,
                                    )
                                };
                                let theta =
                                    TAU * v as f64 / RING as f64 + twist * (distance + x) / length;
                                let radial = scale(rotate(a, t, theta), radius);
                                let offset = if fade > 0. {
                                    left.unwrap().cut(radial) * fade
                                } else if fade < 0. {
                                    right.unwrap().cut(radial) * fade
                                } else {
                                    0.
                                };
                                let rel = add(radial, scale(t, offset));
                                let boundary = if u == 0 {
                                    Some((edge.from, rel))
                                } else if u == 2 * n {
                                    Some((edge.to, rel))
                                } else {
                                    None
                                };
                                let p = add(scale(t, x), rel);
                                let id = self.vertex(
                                    add(difference(point(edge.from), model.origin), p),
                                    boundary,
                                    sec.ro,
                                );
                                if anchor && u == 0 {
                                    self.fixed.push(id);
                                }
                                if u == 2 * n && (w == 0 || w == 2 * LAYERS) {
                                    if let Some(s) = seat {
                                        self.loads.push((id, s));
                                    }
                                }
                                id
                            })
                        });
                        self.cells.push(Cell {
                            vertices,
                            bore: k == 0,
                            cap: i + 1 == n && edge.to == to && end.is_none(),
                        });
                    }
                }
            }
        }
        Ok(())
    }
}

pub(super) fn solve(net: &PipingNetwork, model: &Model) -> Result<(Vec<Vec<f64>>, usize), String> {
    let clamp = net
        .nodes
        .iter()
        .find(|n| matches!(n.support, SupportKind::Anchor))
        .unwrap();
    let mut mesh = Mesh::default();
    mesh.points.push([0.; 3]);
    let paths = super::branch::paths(net, clamp.id)?;
    // Visit the largest subtree first, so disconnected child fronts do
    // not accumulate along the straight run of a header.
    fn visit(
        mesh: &mut Mesh,
        net: &PipingNetwork,
        model: &Model,
        paths: &[Vec<&piping_ir::PipingEdge>],
        id: NodeId,
    ) -> Result<(), String> {
        fn count(paths: &[Vec<&piping_ir::PipingEdge>], id: NodeId) -> usize {
            paths
                .iter()
                .filter(|p| p[0].from == id)
                .map(|p| p.len() + count(paths, p.last().unwrap().to))
                .sum()
        }
        let mut next = paths.iter().filter(|p| p[0].from == id).collect::<Vec<_>>();
        next.sort_by_key(|p| std::cmp::Reverse(count(paths, p.last().unwrap().to)));
        for p in next {
            visit(mesh, net, model, paths, p.last().unwrap().to)?;
            // The mesh generator emits each edge from tip to base.
            mesh.run(net, model, p)?;
        }
        Ok(())
    }
    visit(&mut mesh, net, model, &paths, clamp.id)?;
    // Check shared topology separately at each network port. Each tee
    // has two radial lines where all three wall sectors meet.
    let ring = SECTORS * (3 * LAYERS + 2);
    for node in &net.nodes {
        let degree = net
            .edges
            .iter()
            .filter(|e| e.from == node.id || e.to == node.id)
            .count();
        let expected = if degree == 3 {
            3 * ring / 2 - (2 * LAYERS + 1)
        } else {
            ring
        };
        if mesh.ports.keys().filter(|(id, _)| *id == node.id).count() != expected {
            return Err("Nonconforming continuous tee seam".into());
        }
    }
    let size = mesh.points.len();
    let mut fixed = vec![false; size];
    for &id in &mesh.fixed {
        fixed[id] = true;
    }
    let mut last = vec![0; size];
    for (i, cell) in mesh.cells.iter().enumerate() {
        for &id in &cell.vertices {
            last[id] = i;
        }
    }
    let mut load = vec![None; size];
    for &(id, s) in &mesh.loads {
        load[id] = Some(s);
    }
    let n = model.seats.len() * 3;
    let mut front = front::Front::new(size, n + 2);
    let rule = brick::Rule::new();
    for (i, cell) in mesh.cells.iter().enumerate() {
        let ids = cell
            .vertices
            .map(|id| front.insert(if fixed[id] { 0 } else { id }));
        let origin = mesh.points[cell.vertices[0]];
        let xyz = cell.vertices.map(|id| difference(mesh.points[id], origin));
        rule.assemble(
            &model.section,
            xyz,
            ids,
            cell.bore,
            cell.cap,
            &mut front.rows,
            n,
        )?;
        let mut done = Vec::new();
        for (id, at) in cell.vertices.into_iter().zip(ids) {
            if let Some(at) = at {
                if last[id] == i {
                    if let Some(s) = load[id] {
                        for a in 0..3 {
                            front.rows[at + a][3 * s + a] += 1. / (2 * RING) as f64;
                        }
                    }
                    done.push(id);
                }
            }
        }
        front.release(&done)?;
    }
    let mut fields = vec![vec![0.; n + 2]; n];
    for (i, row) in fields.iter_mut().enumerate() {
        for (j, v) in row.iter_mut().enumerate() {
            *v = -front.rows[i.max(j)][i.min(j)];
        }
    }
    element::check_work(&fields)?;
    Ok((fields, mesh.cells.len()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pressure_cycle::review_pressure_cycle;

    #[test]
    fn signed_solid_fields_agree_with_independent_mesh() {
        let doc: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../../../docs/examples/pressure-tee.json"
        ))
        .unwrap();
        let net: PipingNetwork = serde_json::from_value(doc["network"].clone()).unwrap();
        let base = review_pressure_cycle(&net, "LOW", "HIGH", 2, 1).unwrap();
        let model = Model::build(&net, &base).unwrap();
        let (fields, count) = solve(&net, &model).unwrap();
        assert_eq!(count, 5208);
        let reference: serde_json::Value =
            serde_json::from_str(include_str!("../../../../tests/data/ccx_flexible_tee.json"))
                .unwrap();
        let (h, g, p): (Vec<Vec<f64>>, Vec<f64>, Vec<f64>) =
            serde_json::from_value(reference["32"].clone()).unwrap();
        for cols in [0..6, 6..7, 7..8] {
            let (mut peak, mut err) = (0_f64, 0_f64);
            for i in 0..6 {
                for j in cols.clone() {
                    let y = match j {
                        6 => g[i],
                        7 => p[i],
                        _ => h[i][j],
                    };
                    peak = peak.max(y.abs());
                    err = err.max((fields[i][j] - y).abs());
                }
            }
            assert!(
                err < 0.0005 * peak,
                "{cols:?} relative error {}",
                err / peak
            );
        }
    }
}
