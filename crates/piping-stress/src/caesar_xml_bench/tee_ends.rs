//! Local expansion SIFs, distinct from the stress and SIF maxima on each run.
use super::{runs, BTreeMap, CaesarOutput, HashSet, PipingNetwork, StressOptions};
use crate::{compiler::compile_network, tees::Junction};
use piping_interop::caesar_xml::CaesarElementStress;

type Run = (usize, usize);

struct Leg {
    node: usize,
    edge: usize,
    role: &'static str,
    factors: [f64; 2],
    assumption: String,
}

/// Read the physical end of each tee leg before reducing anything to a maximum.
/// Tee SIFs depend on geometry and fitting declarations, common to the cases.
fn legs(net: &PipingNetwork, opts: &StressOptions) -> Result<Vec<Leg>, String> {
    let cond = net
        .conditions
        .first()
        .ok_or("No condition for tee factors")?;
    let model = compile_network(net, cond, opts)?;
    let member = |id| {
        model
            .elements
            .iter()
            .find(|m| m.solver_element_id == id)
            .ok_or_else(|| format!("Missing tee member {id}"))
    };
    let mut legs = Vec::new();
    for &junction in &model.tees {
        let Junction::Tee {
            node_id,
            run,
            branch,
            branch_type,
            ..
        } = junction
        else {
            continue;
        };
        let mut assumption = match branch_type {
            Some(kind) => format!("{kind:?}"),
            None => format!("undeclared, default {:?}", crate::tees::UNDECLARED_BRANCH),
        };
        if model.unverified_sif_nodes.contains(&node_id) {
            assumption.push_str(", unverified geometry");
        }
        for id in [run[0], run[1], branch] {
            let original = member(id)?;
            let edge = net
                .edges
                .iter()
                .find(|e| e.id == original.edge_id)
                .ok_or_else(|| format!("Missing edge for tee member {id}"))?;
            let start = edge.from == node_id;
            if !start && edge.to != node_id {
                return Err(format!("Tee N{node_id} is not an endpoint of E{}", edge.id));
            }
            // A large branch carries its factors at the intersection on the
            // added rigid length. Its original end now has unit factors.
            let m = match model
                .branch_rigid_lengths
                .iter()
                .find(|r| r.branch_id == id && r.at_start == start && r.sif_at_intersection)
            {
                Some(r) => member(r.rigid_id)?,
                None => original,
            };
            legs.push(Leg {
                node: node_id,
                edge: edge.id,
                role: if id == branch { "branch" } else { "run" },
                factors: if start {
                    [m.i_in_start, m.i_out_start]
                } else {
                    [m.i_in_end, m.i_out_end]
                },
                assumption: assumption.clone(),
            });
        }
    }
    legs.sort_by_key(|l| (l.node, l.edge));
    Ok(legs)
}

/// A shared endpoint pair can include multiple parallel paths. Require one
/// incident element at the junction on each side, even when the paths split.
fn printed(
    node: usize,
    rows: &[CaesarElementStress],
    members: &[usize],
) -> Result<[f64; 2], &'static str> {
    let mut ends = members.iter().flat_map(|&k| {
        let s = &rows[k];
        [s.from, s.to]
            .into_iter()
            .enumerate()
            .filter_map(move |(i, n)| (n == node).then_some([s.sif_in[i], s.sif_out[i]]))
    });
    let pair = ends.next().ok_or("missing EXP endpoint")?;
    if ends.next().is_some() {
        return Err("ambiguous EXP endpoint");
    }
    // The XML reader maps absent SIF fields to zero.
    if !pair.iter().all(|v| v.is_finite() && *v > 0.) {
        return Err("missing or invalid EXP factors");
    }
    Ok(pair)
}

fn match_end(
    leg: &Leg,
    net: &PipingNetwork,
    common: &HashSet<usize>,
    our_runs: &BTreeMap<Run, Vec<usize>>,
    rows: &[CaesarElementStress],
    printed_runs: &BTreeMap<Run, Vec<usize>>,
) -> Result<[f64; 2], &'static str> {
    let (&pair, edges) = our_runs
        .iter()
        .find(|(_, edges)| edges.contains(&leg.edge))
        .ok_or("no common run")?;
    if !common.contains(&leg.node) || pair.0 == pair.1 || ![pair.0, pair.1].contains(&leg.node) {
        return Err("no shared tee endpoint");
    }
    if net
        .edges
        .iter()
        .filter(|e| edges.contains(&e.id) && (e.from == leg.node || e.to == leg.node))
        .count()
        != 1
    {
        return Err("ambiguous Piping endpoint");
    }
    let members = printed_runs.get(&pair).ok_or("missing EXP run")?;
    printed(leg.node, rows, members)
}

pub(super) fn report(
    net: &PipingNetwork,
    opts: &StressOptions,
    out: &CaesarOutput,
    common: &HashSet<usize>,
    our_runs: &BTreeMap<Run, Vec<usize>>,
) -> Result<(), String> {
    if !opts.enable_tee_fittings || !out.cases.iter().any(|c| c.kind == "EXP") {
        return Ok(());
    }
    let legs = legs(net, opts)?;
    if legs.is_empty() {
        return Ok(());
    }
    println!(
        "  Tee factors by end (in-plane, out-of-plane), independent of stress comparison coverage"
    );
    for case in out.cases.iter().filter(|c| c.kind == "EXP") {
        let printed_runs = runs(
            &case
                .stresses
                .iter()
                .enumerate()
                .map(|(k, s)| (s.from, s.to, k))
                .collect::<Vec<_>>(),
            common,
        );
        for leg in &legs {
            let reference = match_end(leg, net, common, our_runs, &case.stresses, &printed_runs);
            let [a, b] = leg.factors;
            let detail = match reference {
                Ok([x, y]) => format!("C=({x:.6}, {y:.6}) delta=({:+.6}, {:+.6})", a - x, b - y),
                Err(reason) => format!("not compared ({reason})"),
            };
            println!(
                "    {} N{} E{} {} [{}] ours=({a:.6}, {b:.6}) {detail}",
                case.label, leg.node, leg.edge, leg.role, leg.assumption
            );
        }
    }
    Ok(())
}

#[test]
fn tee_factors_follow_the_station_and_plane_in_both_directions() {
    let request: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../docs/examples/tee-comparison.json"
    ))
    .unwrap();
    let net: PipingNetwork = serde_json::from_value(request["network"].clone()).unwrap();
    let all = legs(&net, &StressOptions::default()).unwrap();
    assert_eq!(all.len(), 6);
    // Compare against the existing two-solve diagnostic, including the
    // branch whose other end carries a flanged elbow, and the reversed leg.
    let reference = crate::tee_comparison::compare(&net, "T1P1").unwrap();
    for (leg, expected) in all.iter().zip(&reference.legs) {
        assert_eq!((leg.node, leg.edge), (expected.node_id, expected.edge_id));
        assert_eq!(
            leg.factors,
            [expected.b31j.in_plane, expected.b31j.out_plane]
        );
    }
    // Artificial XML values. A reversed member split by a station on the
    // CAESAR side has its tee at TO. The largest SIF is at the other end.
    let out = piping_interop::caesar_xml::parse_caesar_output_xml(
        r#"
    <CAESARII XML_TYPE="Output"><PIPINGMODEL>
    <STRESS_REPORT LOADCASE="CASE 5 (EXP) L5=L3-L4">
    <ELEMENT FROM_NODE="605" TO_NODE="101" STRESS_CNVCON="1">
    <SIF_IN_PLANE FROM="6" TO="1"/><SIF_OUT_PLANE FROM="7" TO="1"/></ELEMENT>
    <ELEMENT FROM_NODE="101" TO_NODE="10" STRESS_CNVCON="1">
    <SIF_IN_PLANE FROM="1" TO="2"/><SIF_OUT_PLANE FROM="1" TO="3"/></ELEMENT>
    </STRESS_REPORT></PIPINGMODEL></CAESARII>"#,
    )
    .unwrap();
    let rows = &out.cases[0].stresses;
    let leg = all.iter().find(|l| l.edge == 13).unwrap();
    let shared = HashSet::from([10, 605]);
    let xml = runs(&[(605, 101, 0), (101, 10, 1)], &shared);
    let ours = runs(&[(10, 605, 13)], &shared);
    assert_eq!(
        match_end(leg, &net, &shared, &ours, rows, &xml),
        Ok([2., 3.])
    );
    let parallel = BTreeMap::from([((10, 605), vec![1, 13])]);
    assert_eq!(
        match_end(leg, &net, &shared, &parallel, rows, &xml),
        Err("ambiguous Piping endpoint")
    );
    assert_eq!(printed(605, rows, &[0, 1]), Ok([6., 7.]));
    assert_eq!(printed(10, rows, &[0]), Err("missing EXP endpoint"));
    assert_eq!(printed(10, rows, &[1, 1]), Err("ambiguous EXP endpoint"));
    let mut invalid = rows.clone();
    invalid[1].sif_out[1] = 0.;
    assert_eq!(
        printed(10, &invalid, &[0, 1]),
        Err("missing or invalid EXP factors")
    );
}
