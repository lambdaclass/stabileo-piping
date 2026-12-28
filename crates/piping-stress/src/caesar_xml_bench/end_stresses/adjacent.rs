//! Fixed-action probe at the outlet of a short pipe body that changes section without an
//! explicit reducer. The export stores the section at the FROM end, so only the TO end can
//! take the section of the next element. The candidate comes from the model alone.
//! It proves neither a reducer nor its factors and never replaces the end stress.
use super::*;
use piping_ir::EdgeKind;

/// The other section evaluated at one end, with its own pressure thrust in S_L.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AdjacentSection {
    /// Far node of the adjoining pipe.
    toward: usize,
    od_mm: f64,
    wall_mm: f64,
    /// Same signed actions and factors as the end stress, on the adjoining section.
    pub(super) stress_mpa: f64,
}

/// Body length limit in large diameters, as in the short transition screen of
/// `reducer_ends`. A diagnostic filter, not a fitting dimension or a design rule.
const MAX_LENGTH_OD: f64 = 2.0;

/// (body edge, outlet node) and the one straight pipe leaving that node.
pub(super) fn outlets(
    net: &PipingNetwork,
    opts: &StressOptions,
    c: &crate::compiler::CompiledModel,
    sections: &HashMap<usize, Section>,
    ends: &HashMap<Key, Option<End>>,
) -> Vec<(Key, usize)> {
    let data = &net.stress_data;
    let points: HashMap<_, _> = net.nodes.iter().map(|n| (n.id, n.position)).collect();
    let mut at: HashMap<usize, Vec<&piping_ir::PipingEdge>> = HashMap::new();
    for e in &net.edges {
        at.entry(e.from).or_default().push(e);
        at.entry(e.to).or_default().push(e);
    }
    let mut curved: HashSet<_> = c
        .elements
        .iter()
        .filter(|m| m.is_bend)
        .map(|m| m.edge_id)
        .collect();
    curved.extend(
        c.edges
            .iter()
            .filter(|e| e.bend_radius_m.is_some() || e.miter.is_some())
            .map(|e| e.edge_id),
    );
    let straight = |e: &piping_ir::PipingEdge| {
        matches!(e.kind, EdgeKind::Pipe { .. })
            && !curved.contains(&e.id)
            && !data.inline_components.contains_key(&e.id)
    };
    let declared = |n: usize| {
        data.branches.contains_key(&n)
            || data.pending_branch_sifs.contains_key(&n)
            || data.joints.contains_key(&n)
            || data.node_links.iter().any(|l| l.a == n || l.b == n)
            || opts.branch_specs.iter().any(|b| b.node_id == n)
            || opts.review_geometry.reducers.contains_key(&n)
            || opts.review_geometry.run_only.contains_key(&n)
    };
    let chord = |e: &piping_ir::PipingEdge| {
        let (a, b) = (points.get(&e.from)?, points.get(&e.to)?);
        let d: [f64; 3] = std::array::from_fn(|k| b[k] - a[k]);
        let length = d.iter().map(|x| x * x).sum::<f64>().sqrt();
        length.is_normal().then(|| (d.map(|x| x / length), length))
    };
    let mut found = Vec::new();
    for body in &net.edges {
        let node = body.to;
        let Some([a, b]) = at.get(&node).map(Vec::as_slice) else {
            continue;
        };
        let next = if a.id == body.id { *b } else { *a };
        if next.id == body.id
            || next.from != node
            || next.to == body.from
            || !straight(body)
            || !straight(next)
            || declared(node)
            || [body.from, node, next.to]
                .iter()
                .any(|n| data.cii_reducer_midpoints.contains(n))
        {
            continue;
        }
        // Rigid items have no entry here.
        let (Some(own), Some(other)) = (sections.get(&body.id), sections.get(&next.id)) else {
            continue;
        };
        let differs = |x: f64, y: f64| (x - y).abs() > 1e-6;
        if !differs(own.od_m, other.od_m)
            || own.pressure_pa != other.pressure_pa
            || own.displacement_scale != other.displacement_scale
        {
            continue;
        }
        let (Some((u, length)), Some((v, _))) = (chord(body), chord(next)) else {
            continue;
        };
        let cos: f64 = (0..3).map(|k| u[k] * v[k]).sum();
        // The tolerance only absorbs coordinates rounded in the export.
        if cos < 1. - 1e-6 || length > MAX_LENGTH_OD * own.od_m.max(other.od_m) {
            continue;
        }
        let end = |id| ends.get(&(id, node)).and_then(Option::as_ref);
        let (Some(x), Some(y)) = (end(body.id), end(next.id)) else {
            continue;
        };
        // A size change can carry factors of its own. They must be common to both sides,
        // otherwise the probe would also have to choose a factor.
        let factors = |e: &End| [e.sif.i_in, e.sif.i_out, e.sif.i_t, e.sif.i_a];
        if [x, y]
            .iter()
            .any(|e| e.reducer || e.sif.is_bend || e.sif.in_plane.is_some())
            || x.sif.i_in != x.sif.i_out
            || factors(x) != factors(y)
        {
            continue;
        }
        found.push(((body.id, node), next.id));
    }
    found
}

fn conditions<'a>(src: &'a Source, out: &mut Vec<&'a str>) {
    match src {
        Source::Ope(id) | Source::Sus(id) => out.push(id),
        Source::Diff(a, b) => {
            conditions(a, out);
            conditions(b, out);
        }
    }
}

impl EndStresses {
    /// `None` unless every condition of the load combination selects the same pipe and size.
    pub(super) fn adjacent(
        &self,
        net: &PipingNetwork,
        src: &Source,
        key: Key,
        recovery: &Recovery<'_>,
    ) -> Option<AdjacentSection> {
        let mut ids = Vec::new();
        conditions(src, &mut ids);
        let mut chosen: Option<(usize, &Section)> = None;
        for id in ids {
            let c = self.condition(id).ok()?;
            let edge = *c.adjacent.get(&key)?;
            let section = c.sections.get(&edge)?;
            match chosen {
                None => chosen = Some((edge, section)),
                Some((e, s))
                    if e == edge && s.od_m == section.od_m && s.wall_m == section.wall_m => {}
                Some(_) => return None,
            }
        }
        // The first condition is the one whose section the end stress uses.
        let (edge, section) = chosen?;
        let stress_mpa =
            finite(recovery.stress_on(&section.properties, recovery.bending())).ok()?;
        Some(AdjacentSection {
            toward: net.edge(edge)?.to,
            od_mm: section.od_m * 1000.,
            wall_mm: section.wall_m * 1000.,
            stress_mpa,
        })
    }
}
