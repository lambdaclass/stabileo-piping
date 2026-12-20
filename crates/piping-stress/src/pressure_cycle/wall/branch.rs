//! Split the tree at rigid tees. The displacement of an outgoing run is its
//! clamped solution plus the rigid motion of its base. The conjugate operation
//! transfers its load resultants up the tree, including the lever arms.
use super::{add, cross, difference, dot, scale, Run, Seat, Vector, EYE};
use piping_ir::{NodeId, PipingEdge, PipingNetwork, SupportKind};

pub(super) fn paths(net: &PipingNetwork, anchor: NodeId) -> Result<Vec<Vec<&PipingEdge>>, String> {
    let invalid = "Wall contact needs a tree directed away from one end anchor";
    let outgoing = |n| net.edges.iter().filter(move |e| e.from == n);
    let mut seen = vec![anchor];
    let mut pending = outgoing(anchor).collect::<Vec<_>>();
    if pending.len() != 1 {
        return Err(invalid.into());
    }
    let mut runs = Vec::new();
    while let Some(mut edge) = pending.pop() {
        let mut path = Vec::new();
        loop {
            if seen.contains(&edge.to) {
                return Err(invalid.into());
            }
            seen.push(edge.to);
            path.push(edge);
            let mut children = outgoing(edge.to).collect::<Vec<_>>();
            children.sort_by_key(|e| std::cmp::Reverse(e.to));
            match children.as_slice() {
                [] => break,
                [next] => edge = next,
                [a, b] => {
                    let joint = net.node(edge.to).ok_or(invalid)?;
                    if !matches!(joint.support, SupportKind::Free) {
                        return Err("Wall tee must be free of supports".into());
                    }
                    let mut dirs = Vec::new();
                    for id in [edge.from, a.to, b.to] {
                        let delta =
                            difference(net.node(id).ok_or(invalid)?.position, joint.position);
                        dirs.push(scale(delta, 1. / dot(delta, delta).sqrt()));
                    }
                    let mut cos = [
                        dot(dirs[0], dirs[1]),
                        dot(dirs[0], dirs[2]),
                        dot(dirs[1], dirs[2]),
                    ];
                    cos.sort_by(f64::total_cmp);
                    if !((cos[0] + 1.).abs() < 1e-12 && cos[1].abs() < 1e-9 && cos[2].abs() < 1e-9)
                    {
                        return Err(
                            "Wall tee requires a straight run and a perpendicular branch".into(),
                        );
                    }
                    pending.extend(children);
                    break;
                }
                _ => {
                    return Err(
                        "Wall contact does not support crosses or manifolds at one node".into(),
                    )
                }
            }
        }
        runs.push(path);
    }
    if seen.len() != net.nodes.len() {
        return Err(invalid.into());
    }
    Ok(runs)
}

pub(super) type Wrench = [f64; 6];

fn accumulate(out: &mut Wrench, f: Vector, arm: Vector) {
    let m = cross(arm, f);
    for i in 0..3 {
        out[i] += f[i];
        out[i + 3] += m[i];
    }
}

// The branch domain currently uses straight tubes right to each junction.
// Each tube has a closed pressure surface, hence zero net rigid pressure work.
pub(super) fn couple(
    net: &PipingNetwork,
    runs: &mut [Run],
    seats: &mut [Seat],
    line_weight: f64,
    ei: f64,
) {
    let point = |id| net.node(id).unwrap().position; // every endpoint checked by build
    let len = |a, b| {
        let d = difference(point(a), point(b));
        dot(d, d).sqrt()
    };
    for seat in seats.iter_mut() {
        let mut nearest = f64::INFINITY;
        let mut pending = vec![(seat.id, None, 0.)];
        while let Some((id, prev, d)) = pending.pop() {
            if prev.is_some() && !matches!(net.node(id).unwrap().support, SupportKind::Free) {
                nearest = nearest.min(d);
                continue;
            }
            for e in &net.edges {
                let other = if e.from == id {
                    e.to
                } else if e.to == id {
                    e.from
                } else {
                    continue;
                };
                if Some(other) != prev {
                    pending.push((other, Some(id), d + len(id, other)));
                }
            }
        }
        seat.kn = (3e4 * ei / nearest.max(0.25).powi(3)).clamp(1e4, 1e10);
    }
    let n = 3 * seats.len();
    for run in runs {
        let tip = run.end;
        if !net.edges.iter().any(|e| e.from == tip) {
            continue;
        }
        let mut loads = vec![[0.; 6]; n + 2];
        let mut pending = vec![tip];
        while let Some(id) = pending.pop() {
            for edge in net.edges.iter().filter(|e| e.from == id) {
                let arm = difference(point(edge.to), point(tip));
                let center = scale(add(arm, difference(point(id), point(tip))), 0.5);
                let weight = line_weight * len(id, edge.to);
                accumulate(&mut loads[n], [0., 0., -weight], center);
                if let Some(s) = seats.iter().position(|s| s.id == edge.to) {
                    for (j, axis) in EYE.into_iter().enumerate() {
                        accumulate(&mut loads[3 * s + j], axis, arm);
                    }
                }
                pending.push(edge.to);
            }
        }
        run.joint = Some(loads);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pressure_cycle::{review_pressure_cycle, wall::Model};
    use serde_json::Value;

    #[test]
    fn coupled_wall_matches_solid_unit_loads_weight_and_pressure() {
        let reference: Value =
            serde_json::from_str(include_str!("../../../tests/data/ccx_branch.json")).unwrap();
        for (name, x, y, z) in [
            ("tee", 2., 1., 0.),
            ("offset", 2.25, -0.75, 0.),
            ("inclined", 2., 0.6, 0.8),
            ("double", 2., 1., 0.),
        ] {
            let (source, ids) = if name == "double" {
                (
                    include_str!("../../../../../docs/examples/pressure-double-tee.json"),
                    [4, 6],
                )
            } else {
                (
                    include_str!("../../../../../docs/examples/pressure-tee.json"),
                    [3, 4],
                )
            };
            let doc: Value = serde_json::from_str(source).unwrap();
            let mut net: PipingNetwork = serde_json::from_value(doc["network"].clone()).unwrap();
            net.nodes[2].position = [x, 0., 0.];
            net.nodes[3].position = [1., y, z];
            let base = review_pressure_cycle(&net, "LOW", "HIGH", 2, 1).unwrap();
            let model = Model::build(&net, &base).unwrap();
            assert_eq!(model.seats.len(), 2);
            let order = ids.map(|id| model.seats.iter().position(|s| s.id == id).unwrap());
            let index = |k: usize| if k < 6 { 3 * order[k / 3] + k % 3 } else { k };
            let actual = model.elastic().unwrap();
            let (h, g, p): (Vec<Vec<f64>>, Vec<f64>, Vec<f64>) =
                serde_json::from_value(reference[name].clone()).unwrap();
            // Compare every signed influence, including cross-arm transfer.
            for (field, columns) in [("flexibility", 0..6), ("weight", 6..7), ("pressure", 7..8)] {
                let mut largest = 0_f64;
                let mut err = 0_f64;
                for i in 0..6 {
                    for j in columns.clone() {
                        let value = match j {
                            6 => g[i],
                            7 => p[i],
                            _ => h[i][j],
                        };
                        largest = largest.max(value.abs());
                        err = err.max((actual[index(i)][index(j)] - value).abs());
                    }
                }
                eprintln!(
                    "{name} {field}: max absolute error {err:e}, fraction of peak {:e}",
                    err / largest
                );
                assert!(err < 0.002 * largest);
            }
        }
    }
}
