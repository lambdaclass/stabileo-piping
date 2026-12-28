use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use piping_api::{execute_json, load_example};
use piping_interop::{cii::parse_cii_raw, export_cii, import_cii, CiiExportOptions};
use piping_ir::{
    lookup_pipe, BranchType, EdgeKind, PipeJoint, PipingNetwork, StressEdgeCase, StressSection,
    SupportKind,
};
use piping_stress::{solve_stress, StressOptions};
use serde_json::{json, Value};

fn export(net: &PipingNetwork) -> String {
    let result = export_cii(net, &CiiExportOptions::default()).unwrap();
    assert_eq!(result.byte_length, result.cii.len());
    assert_eq!(result.line_count, result.cii.lines().count());
    assert!(result.cii.is_ascii());
    result.cii
}

fn sections(text: &str) -> Vec<(&str, Vec<&str>)> {
    let mut sections: Vec<(&str, Vec<&str>)> = Vec::new();
    for line in text.lines() {
        if let Some(name) = line.strip_prefix("#$ ") {
            sections.push((name, Vec::new()));
        } else if let Some((_, rows)) = sections.last_mut() {
            rows.push(line);
        }
    }
    sections
}

fn widths(rows: &[&str], expected: &[usize]) {
    assert_eq!(rows.len() % expected.len(), 0);
    for (i, line) in rows.iter().enumerate() {
        assert!(line.starts_with("  "));
        assert_eq!(line.len(), expected[i % expected.len()], "row {i}");
    }
}

fn check_layout(cii: &str) {
    let sections = sections(cii);
    assert_eq!(
        sections.iter().map(|(s, _)| *s).collect::<Vec<_>>(),
        [
            "VERSION", "CONTROL", "ELEMENTS", "AUX_DATA", "BEND", "RIGID", "EXPJT", "RESTRANT",
            "DISPLMNT", "FORCMNT", "UNIFORM", "WIND", "OFFSETS", "ALLOWBLS", "SIF&TEES",
            "REDUCERS", "FLANGES", "EQUIPMNT", "MISCEL_1", "UNITS", "COORDS",
        ]
    );
    let by_name: BTreeMap<_, _> = sections.into_iter().collect();
    assert_eq!(by_name["VERSION"].len(), 61);
    widths(&by_name["CONTROL"], &[80, 80, 80, 15]);
    widths(
        &by_name["ELEMENTS"],
        &[80, 80, 80, 80, 80, 80, 80, 80, 67, 13, 13, 28, 80, 80, 41],
    );
    widths(&by_name["BEND"], &[80, 80, 28]);
    widths(&by_name["RIGID"], &[28]);
    widths(&by_name["RESTRANT"], &[80, 41, 13, 13]);
    for name in ["DISPLMNT", "FORCMNT"] {
        widths(&by_name[name], &[15, 80, 80, 80, 80, 80, 80, 80, 80, 80]);
    }
    for name in ["ALLOWBLS", "SIF&TEES"] {
        widths(&by_name[name], &[80]);
    }
    widths(&by_name["REDUCERS"], &[67, 67]);
    widths(&by_name["COORDS"][..1], &[15]);
    widths(&by_name["COORDS"][1..], &[54]);
    let raw = parse_cii_raw(cii);
    assert_eq!(raw.version, Some(14.0));
    assert!(raw.units.is_some());
    for warning in &raw.format_warnings {
        assert!(
            !matches!(
                warning.code.as_str(),
                "ciiRecordCount"
                    | "ciiElementFields"
                    | "ciiRigidFields"
                    | "ciiAllowableFields"
                    | "ciiForceFields"
                    | "ciiHangerRecords"
            ),
            "{warning:?}"
        );
    }
    for rows in by_name["ELEMENTS"].chunks_exact(15) {
        for row in &rows[..9] {
            for field in row.as_bytes()[2..].chunks_exact(13) {
                let field = std::str::from_utf8(field).unwrap().trim();
                if let Some((base, exponent)) = field.split_once('E') {
                    assert_eq!(base.split_once('.').unwrap().1.len(), 6);
                    assert_eq!(exponent.len(), 3);
                } else {
                    assert!(field.contains('.'));
                }
                assert!(field.parse::<f64>().unwrap().is_finite());
            }
        }
    }
}

fn check_v14_reference_layout(cii: &str) {
    let raw = parse_cii_raw(cii);
    if raw.version != Some(14.0) {
        return;
    }
    let records: BTreeMap<_, _> = sections(cii.trim_start_matches('\u{feff}'))
        .into_iter()
        .map(|(name, lines)| (name.trim(), lines))
        .collect();
    let elements = &records["ELEMENTS"];
    assert_eq!(elements.len(), raw.elements.len() * 15);
    for chunk in elements.chunks_exact(15) {
        widths(&chunk[..9], &[80, 80, 80, 80, 80, 80, 80, 80, 67]);
        widths(&chunk[11..], &[28, 80, 80, 41]);
    }
    widths(&records["CONTROL"], &[80, 80, 80, 15]);
    widths(&records["BEND"], &[80, 80, 28]);
    widths(&records["REDUCERS"], &[67, 67]);
}

fn close(a: f64, b: f64, abs: f64, rel: f64) -> bool {
    (a - b).abs() <= abs + rel * a.abs().max(b.abs())
}

fn point_distance(a: [f64; 3], b: [f64; 3]) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1]).hypot(a[2] - b[2])
}

fn compare_network(a: &PipingNetwork, b: &PipingNetwork) -> Result<BTreeMap<usize, usize>, String> {
    if a.nodes.len() != b.nodes.len() || a.edges.len() != b.edges.len() {
        return Err(format!(
            "topology {}/{} nodes, {}/{} edges",
            a.nodes.len(),
            b.nodes.len(),
            a.edges.len(),
            b.edges.len()
        ));
    }
    if a.conditions.len() != b.conditions.len()
        || !close(a.install_temperature_c, b.install_temperature_c, 1e-3, 1e-6)
    {
        return Err("ambient temperature or condition count changed".into());
    }
    for (x, y) in a.conditions.iter().zip(&b.conditions) {
        if x.id != y.id
            || !close(x.temperature_c, y.temperature_c, 1e-3, 1e-6)
            || !close(x.pressure_pa, y.pressure_pa, 0.02, 1e-6)
        {
            return Err(format!("condition {x:?} changed to {y:?}"));
        }
    }
    let mut nodes = BTreeMap::new();
    let mut unpaired: BTreeMap<_, _> = b.nodes.iter().map(|n| (n.id, n)).collect();
    for x in &a.nodes {
        let distance = |y: &piping_ir::PipingNode| point_distance(x.position, y.position);
        let y = unpaired
            .get(&x.id)
            .copied()
            .filter(|y| distance(y) <= 1e-5)
            .or_else(|| {
                unpaired
                    .values()
                    .copied()
                    .min_by(|y, z| distance(y).total_cmp(&distance(z)))
            })
            .ok_or("could not match node")?;
        if distance(y) > 1e-4 {
            return Err(format!("node {} shifted by {} m", x.id, distance(y)));
        }
        let support_matches = match (&x.support, &y.support) {
            (
                SupportKind::Flexible {
                    k_trans_kn_m: x,
                    k_rot_knm_rad: rx,
                },
                SupportKind::Flexible {
                    k_trans_kn_m: y,
                    k_rot_knm_rad: ry,
                },
            ) => x
                .iter()
                .chain(rx)
                .zip(y.iter().chain(ry))
                .all(|(&x, &y)| close(x, y, 1e-9, 1e-6)),
            (
                SupportKind::Guide {
                    clearance_m: x,
                    friction: mx,
                },
                SupportKind::Guide {
                    clearance_m: y,
                    friction: my,
                },
            )
            | (
                SupportKind::LineStop {
                    clearance_m: x,
                    friction: mx,
                },
                SupportKind::LineStop {
                    clearance_m: y,
                    friction: my,
                },
            ) => close(*x, *y, 1e-9, 1e-6) && close(*mx, *my, 1e-9, 1e-6),
            (
                SupportKind::Spring {
                    rate_kn_m: r,
                    cold_load_kn: f,
                },
                SupportKind::Spring {
                    rate_kn_m: s,
                    cold_load_kn: g,
                },
            ) => {
                close(*r, *s, 0.001, 1e-6)
                    && close(f.unwrap_or_default(), g.unwrap_or_default(), 1e-9, 1e-6)
            }
            (x, y) => x == y,
        };
        if !support_matches
            || a.stress_data.fixed_dofs.get(&x.id) != b.stress_data.fixed_dofs.get(&y.id)
            || a.stress_data.one_way_dofs.get(&x.id) != b.stress_data.one_way_dofs.get(&y.id)
            || a.stress_data.branches.get(&x.id) != b.stress_data.branches.get(&y.id)
            || a.stress_data.joints.get(&x.id) != b.stress_data.joints.get(&y.id)
            || match (
                a.stress_data.guide_stops.get(&x.id),
                b.stress_data.guide_stops.get(&y.id),
            ) {
                (Some(x), Some(y)) => !close(*x, *y, 1e-9, 1e-6),
                (x, y) => x != y,
            }
        {
            return Err(format!(
                "node {}: {:?} changed to {:?}; fixed {:?}/{:?}; one-way {:?}/{:?}",
                x.id,
                x.support,
                y.support,
                a.stress_data.fixed_dofs.get(&x.id),
                b.stress_data.fixed_dofs.get(&y.id),
                a.stress_data.one_way_dofs.get(&x.id),
                b.stress_data.one_way_dofs.get(&y.id)
            ));
        }
        for (ca, cb) in a.conditions.iter().zip(&b.conditions) {
            let xcase = &a.stress_data.cases[&ca.id];
            let ycase = &b.stress_data.cases[&cb.id];
            let load = |case: &piping_ir::StressCase, node| {
                case.loads.get(&node).copied().unwrap_or_default()
            };
            let movement = |case: &piping_ir::StressCase, node| {
                case.movements.get(&node).copied().unwrap_or_default()
            };
            if load(xcase, x.id)
                .into_iter()
                .zip(load(ycase, y.id))
                .any(|(a, b)| !close(a, b, 1e-10, 1e-6))
                || movement(xcase, x.id)
                    .into_iter()
                    .zip(movement(ycase, y.id))
                    .any(|(a, b)| match (a, b) {
                        (Some(a), Some(b)) => !close(a, b, 1e-9, 1e-6),
                        _ => a != b,
                    })
            {
                return Err(format!(
                    "node {}: loads or movement changed in {}",
                    x.id, ca.id
                ));
            }
        }
        nodes.insert(x.id, y.id);
        unpaired.remove(&y.id);
    }
    let mut paired_edges = BTreeMap::new();
    let mut matched = std::collections::BTreeSet::new();
    for x in &a.edges {
        let Some(y) = b
            .edges
            .iter()
            .find(|y| !matched.contains(&y.id) && y.from == nodes[&x.from] && y.to == nodes[&x.to])
        else {
            return Err(format!("edge {}-{} lost its endpoints", x.from, x.to));
        };
        matched.insert(y.id);
        paired_edges.insert(x.id, y.id);
        let p = &a.stress_data.sections[&x.id];
        let q = &b.stress_data.sections[&y.id];
        for (x, y) in [
            (p.od_m, q.od_m),
            (p.wall_m, q.wall_m),
            (p.fluid_density_kg_m3, q.fluid_density_kg_m3),
            (
                p.rigid_mass_kg.unwrap_or(0.0),
                q.rigid_mass_kg.unwrap_or(0.0),
            ),
            (p.insulation_thickness_m, q.insulation_thickness_m),
            (p.insulation_density_kg_m3, q.insulation_density_kg_m3),
            (
                p.corrosion_allowance_m.unwrap_or(0.0),
                q.corrosion_allowance_m.unwrap_or(0.0),
            ),
            (
                p.bend_flexibility_factor.unwrap_or(0.0),
                q.bend_flexibility_factor.unwrap_or(0.0),
            ),
        ] {
            if !close(x, y, 1e-9, 1e-6) {
                return Err(format!("section {x} changed to {y}"));
            }
        }
        let radius = |e: &piping_ir::PipingEdge| match e.kind {
            EdgeKind::Pipe { bend_radius_m, .. } => bend_radius_m.unwrap_or(0.0),
            _ => 0.0,
        };
        if p.bend_flanged_ends != q.bend_flanged_ends
            || !close(radius(x), radius(y), 1e-9, 1e-6)
            || match (p.bend_arc, q.bend_arc) {
                (Some(a), Some(b)) => {
                    !close(a.radius_m, b.radius_m, 1e-8, 1e-6)
                        || point_distance(a.normal, b.normal) > 1e-5
                        || !close(a.angle_rad.unwrap(), b.angle_rad.unwrap(), 1e-5, 1e-6)
                }
                (a, b) => a != b,
            }
        {
            return Err(format!(
                "bend changed at edge {} ({}-{}): radius {}/{}, flange {}/{}, arc {:?}/{:?}",
                x.id,
                x.from,
                x.to,
                radius(x),
                radius(y),
                p.bend_flanged_ends,
                q.bend_flanged_ends,
                p.bend_arc,
                q.bend_arc
            ));
        }
        for (ca, cb) in a.conditions.iter().zip(&b.conditions) {
            let p = &a.stress_data.cases[&ca.id].edges[&x.id];
            let q = &b.stress_data.cases[&cb.id].edges[&y.id];
            if !close(p.temperature_c, q.temperature_c, 1e-4, 1e-6)
                || !close(p.pressure_pa, q.pressure_pa, 0.02, 1e-6)
                || !close(
                    p.thermal_strain.unwrap_or_default(),
                    q.thermal_strain.unwrap_or_default(),
                    1e-10,
                    1e-6,
                )
            {
                return Err(format!(
                    "edge {} condition {} changed from {p:?} to {q:?}",
                    x.id, ca.id
                ));
            }
        }
    }
    Ok(paired_edges)
}

#[derive(Debug, PartialEq, Eq)]
enum SolveComparison {
    MatchingResults,
    ConditioningLimit,
    InvalidSection,
}

fn compare_solves(
    a: &PipingNetwork,
    b: &PipingNetwork,
    edges: &BTreeMap<usize, usize>,
) -> Result<SolveComparison, String> {
    let opts = StressOptions {
        use_nonlinear_contact: false,
        certify_linear: false,
        ..StressOptions::default()
    };
    let (a, b) = match (solve_stress(a, &opts), solve_stress(b, &opts)) {
        (Ok(a), Ok(b)) => (a, b),
        // Some source models already exceed the solver's double-precision
        // conditioning limit. They have a round-trip status but no stresses to compare.
        (Err(a), Err(b))
            if [a.as_str(), b.as_str()]
                .iter()
                .all(|e| e.starts_with("the structure is a mechanism")) =>
        {
            return Ok(SolveComparison::ConditioningLimit)
        }
        (Err(a), Err(b)) if a == b && a.contains("has invalid pipe dimensions") => {
            return Ok(SolveComparison::InvalidSection)
        }
        (Err(e), _) => return Err(format!("original solve: {e}")),
        (_, Err(e)) => return Err(format!("round-trip solve: {e}")),
    };
    if a.converged != b.converged
        || a.passed != b.passed
        || !close(a.max_displacement_m, b.max_displacement_m, 1e-6, 2e-4)
        || !close(a.max_ratio, b.max_ratio, 1e-5, 2e-4)
    {
        return Err(format!(
            "envelope changed: displacement {}/{}, utilization {}/{}",
            a.max_displacement_m, b.max_displacement_m, a.max_ratio, b.max_ratio
        ));
    }
    let by_id: BTreeMap<_, _> = b.edges.iter().map(|e| (e.edge_id, e)).collect();
    for x in &a.edges {
        let y = by_id[&edges[&x.edge_id]];
        let id = x.edge_id;
        for (label, x, y) in [
            ("SL", x.sl_mpa, y.sl_mpa),
            ("SE", x.se_mpa, y.se_mpa),
            ("SIF in-plane", x.sif_in_plane, y.sif_in_plane),
            ("SIF out-of-plane", x.sif_out_plane, y.sif_out_plane),
            (
                "bend flexibility",
                x.flexibility_factor_k,
                y.flexibility_factor_k,
            ),
        ] {
            if !close(x, y, 1e-3, 2e-4) {
                return Err(format!("edge {id} {label}: {x}/{y}"));
            }
        }
    }
    Ok(SolveComparison::MatchingResults)
}

fn round_trip(initial: &str) -> Result<SolveComparison, String> {
    let a = import_cii(initial)?.network;
    let res = export_cii(&a, &CiiExportOptions::default())?;
    check_layout(&res.cii);
    let b = import_cii(&res.cii)?.network;
    let edges = compare_network(&a, &b).map_err(|e| {
        format!(
            "{e}; export warnings {:?}",
            res.warnings.iter().take(8).collect::<Vec<_>>()
        )
    })?;
    compare_solves(&a, &b, &edges)
}

#[test]
fn built_in_examples_round_trip_through_the_command() {
    for name in ["pump-to-vessel", "loop-network"] {
        let source = load_example(name).unwrap();
        let request = json!({"command": "exportCii", "network": source});
        let response: Value = serde_json::from_str(&execute_json(&request.to_string())).unwrap();
        assert_eq!(response["status"], "ok", "{response}");
        let cii = response["data"]["cii"].as_str().unwrap();
        assert!(response["data"]["warnings"]
            .as_array()
            .is_some_and(|a| !a.is_empty()));
        assert_eq!(response["data"]["byteLength"], cii.len());
        assert_eq!(
            round_trip(cii).unwrap_or_else(|e| panic!("{name}: {e}")),
            SolveComparison::MatchingResults
        );
        if name == "loop-network" {
            let imported = import_cii(cii).unwrap().network;
            let same_edge_ids = source.edges.iter().map(|edge| (edge.id, edge.id)).collect();
            assert_eq!(
                compare_solves(&source, &imported, &same_edge_ids).unwrap(),
                SolveComparison::MatchingResults
            );
        }
    }
}

#[test]
fn synthetic_restraints_loads_sections_and_fittings() {
    let mut net = load_example("loop-network").unwrap();
    net.edges.truncate(1);
    let prototype = net.edges[0].clone();
    let node = net.nodes[0].clone();
    let supports = [
        SupportKind::Anchor,
        SupportKind::Rest { friction: 0.25 },
        SupportKind::Guide {
            clearance_m: 0.001,
            friction: 0.1,
        },
        SupportKind::LineStop {
            clearance_m: 0.002,
            friction: 0.2,
        },
        SupportKind::Spring {
            rate_kn_m: 18.75,
            cold_load_kn: Some(1.5),
        },
        SupportKind::Flexible {
            k_trans_kn_m: [1e9, 1e9, 12.5],
            k_rot_knm_rad: [87.0, 1e9, 91.0],
        },
        SupportKind::Free,
        SupportKind::Free,
        SupportKind::Free,
        SupportKind::Anchor,
    ];
    net.nodes = supports
        .into_iter()
        .enumerate()
        .map(|(i, support)| piping_ir::PipingNode {
            id: i + 1,
            position: [i.min(8) as f64, i.saturating_sub(8) as f64, 1.25],
            support,
            ..node.clone()
        })
        .collect();
    net.edges = (1..net.nodes.len())
        .map(|i| piping_ir::PipingEdge {
            id: i,
            from: i,
            to: i + 1,
            ..prototype.clone()
        })
        .collect();
    let dims = lookup_pipe(100, "40").unwrap();
    let section = StressSection {
        od_m: dims.od_m,
        wall_m: dims.wall_m,
        corrosion_allowance_m: Some(0.0012),
        fluid_density_kg_m3: 875.0,
        rigid_mass_kg: None,
        insulation_thickness_m: 0.021,
        insulation_density_kg_m3: 123.4,
        bend_arc: None,
        bend_flanged_ends: 0,
        bend_flexibility_factor: None,
    };
    for edge in &net.edges {
        net.stress_data.sections.insert(edge.id, section);
    }
    net.stress_data.sections.get_mut(&3).unwrap().od_m = 0.1413;
    net.stress_data.sections.get_mut(&2).unwrap().od_m = 0.1413;
    net.stress_data.sections.get_mut(&1).unwrap().rigid_mass_kg = Some(25.25);
    net.stress_data
        .sections
        .get_mut(&8)
        .unwrap()
        .bend_flanged_ends = 1;
    net.stress_data
        .sections
        .get_mut(&8)
        .unwrap()
        .bend_flexibility_factor = Some(1.75);
    if let EdgeKind::Pipe { bend_radius_m, .. } = &mut net.edges[7].kind {
        *bend_radius_m = Some(0.3);
    }
    net.stress_data
        .fixed_dofs
        .insert(6, [true, true, false, false, true, false]);
    net.stress_data.one_way_dofs.insert(6, [-1, 1, 0]);
    net.stress_data.guide_stops.insert(3, 0.004);
    net.stress_data.branches.insert(2, BranchType::WeldingTee);
    net.stress_data.joints.insert(4, PipeJoint::Threaded);
    net.conditions[0].id = "OPE1".into();
    net.conditions[0].name = "Operating 1".into();
    let mut ninth = net.conditions[0].clone();
    ninth.id = "OPE9".into();
    ninth.name = "Operating 9".into();
    ninth.temperature_c = 0.0;
    ninth.pressure_pa = 0.0;
    net.conditions.push(ninth);
    let case = net.stress_data.cases.entry("OPE9".into()).or_default();
    case.loads
        .insert(9, [0.125, 0.25, -0.5, -0.015, 0.0, 0.045]);
    case.movements
        .insert(10, [Some(0.001), None, None, None, Some(0.0005), None]);
    case.edges.insert(
        1,
        StressEdgeCase {
            temperature_c: 0.0,
            pressure_pa: 0.0,
            thermal_strain: Some(0.001),
        },
    );
    // No auxiliary data at this midpoint, so it can be contracted into REDUCERS.
    net.nodes[6].position = [6.0, 0.0, 1.25];
    net.stress_data.sections.get_mut(&6).unwrap().od_m = 0.1413;
    net.stress_data.cii_reducer_midpoints.push(7);
    let cii = export(&net);
    let raw = parse_cii_raw(&cii);
    assert_eq!(raw.bends.len(), 1);
    assert_eq!(raw.reducers.len(), 1);
    assert_eq!(raw.rigids.len(), 1);
    assert_eq!(raw.hangers.len(), 1);
    assert_eq!(raw.sifs.iter().flatten().count(), 2);
    assert_eq!(raw.forces.iter().filter(|f| f.node > 0).count(), 1);
    assert_eq!(raw.displacements.iter().filter(|d| d.node > 0).count(), 1);
    assert_eq!(
        raw.restraints
            .iter()
            .flatten()
            .map(|r| r.restraint_type)
            .collect::<std::collections::BTreeSet<_>>(),
        [1, 3, 4, 5, 6, 7, 8, 9, 14, 15, 16].into_iter().collect()
    );
    assert_eq!(round_trip(&cii).unwrap(), SolveComparison::MatchingResults);
}

fn collect_cii(dir: &Path, files: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).expect("read CII_REAL_DIR") {
        let entry = entry.unwrap();
        let kind = entry.file_type().unwrap();
        if kind.is_dir() {
            collect_cii(&entry.path(), files);
        } else if kind.is_file()
            && entry
                .path()
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("cii"))
        {
            files.push(entry.path());
        }
    }
}

#[test]
fn ambient_fallback_retains_loads_and_imposed_movement() {
    let mut net = load_example("loop-network").unwrap();
    net.conditions.clear();
    net.nodes[0].support = SupportKind::Anchor;
    net.nodes[0].imposed_displacement_m = Some([0.001, 0.0, 0.0]);
    net.nodes[0].external_load_kn = Some([0.25, 0.0, 0.0, 0.0, 0.0, 0.0]);
    let raw = parse_cii_raw(&export(&net));
    assert_eq!(raw.elements[0].temperatures[0], net.install_temperature_c);
    assert_eq!(raw.displacements[0].vectors[0][0], 1.0);
    assert_eq!(raw.forces[0].vectors[0][0], 250.0);
}

#[test]
fn local_real_corpus_round_trip() {
    let Some(root) = std::env::var_os("CII_REAL_DIR").map(PathBuf::from) else {
        eprintln!("Skipped local CII corpus because CII_REAL_DIR is unset.");
        return;
    };
    let mut paths = Vec::new();
    collect_cii(&root, &mut paths);
    paths.sort();
    assert!(!paths.is_empty(), "CII_REAL_DIR contains no CII files");
    let mut failed = Vec::new();
    let mut passed = 0;
    let mut conditioning_limit = 0;
    let mut invalid_section = 0;
    for (i, path) in paths.iter().enumerate() {
        let bytes = std::fs::read(path).unwrap();
        let text = String::from_utf8_lossy(&bytes);
        check_v14_reference_layout(&text);
        match round_trip(&text) {
            Ok(SolveComparison::MatchingResults) => passed += 1,
            Ok(SolveComparison::ConditioningLimit) => conditioning_limit += 1,
            Ok(SolveComparison::InvalidSection) => invalid_section += 1,
            Err(e) => failed.push(format!("file {}: {e}", i + 1)),
        }
    }
    eprintln!(
        "{passed}/{} local CII files matched network and solve outputs; {conditioning_limit} matched the solver conditioning limit and {invalid_section} had the same invalid section",
        paths.len()
    );
    assert!(failed.is_empty(), "{}", failed.join("\n"));
}

#[test]
fn node_links_survive_the_round_trip() {
    // Two runs meeting at coincident nodes 2 and 3, joined by a hinge free in RY only.
    let mut net = load_example("loop-network").unwrap();
    net.edges.truncate(1);
    let prototype = net.edges[0].clone();
    let node = net.nodes[0].clone();
    let positions = [[0.0, 0.0, 1.0], [2.0, 0.0, 1.0], [2.0, 0.0, 1.0], [2.0, 3.0, 1.0]];
    net.nodes = positions
        .into_iter()
        .enumerate()
        .map(|(i, position)| piping_ir::PipingNode {
            id: i + 1,
            position,
            support: if i == 0 || i == 3 {
                SupportKind::Anchor
            } else {
                SupportKind::Free
            },
            ..node.clone()
        })
        .collect();
    net.edges = [(1, 1, 2), (2, 3, 4)]
        .into_iter()
        .map(|(id, from, to)| piping_ir::PipingEdge {
            id,
            from,
            to,
            ..prototype.clone()
        })
        .collect();
    let dofs = [true, true, true, true, false, true];
    net.stress_data
        .node_links
        .push(piping_ir::NodeLink { a: 2, b: 3, dofs });

    let cii = export(&net);
    let raw = parse_cii_raw(&cii);
    let linked: Vec<_> = raw
        .restraints
        .iter()
        .flatten()
        .filter(|r| r.connecting_node > 0)
        .map(|r| (r.node, r.restraint_type, r.connecting_node))
        .collect();
    assert_eq!(
        linked,
        [(2, 2, 3), (2, 3, 3), (2, 4, 3), (2, 5, 3), (2, 7, 3)]
    );

    let back = import_cii(&cii).unwrap().network;
    assert_eq!(back.stress_data.node_links.len(), 1);
    let link = back.stress_data.node_links[0];
    let pos = |id| back.node(id).unwrap().position;
    assert!(point_distance(pos(link.a), [2.0, 0.0, 1.0]) < 1e-6);
    assert!(point_distance(pos(link.b), [2.0, 0.0, 1.0]) < 1e-6);
    assert_eq!(link.dofs, dofs);
    assert_eq!(round_trip(&cii).unwrap(), SolveComparison::MatchingResults);
}

#[test]
fn cnode_offset_warns_before_export_without_removing_the_link_record() {
    // A single continuous line returns to N2 at N6. The X restraint ties
    // distinct nodes, and the test varies only their relative Y position.
    let mut net = load_example("loop-network").unwrap();
    let node = net.nodes[0].clone();
    let edge = net.edges[0].clone();
    let stations = [
        [0.0, 0.0], [2.0, 0.0], [2.0, 1.0], [3.0, 1.0],
        [3.0, 0.0], [2.0, 0.0], [2.0, -1.8],
    ];
    net.nodes = stations
        .into_iter()
        .enumerate()
        .map(|(i, [x, z])| piping_ir::PipingNode {
            id: i + 1,
            position: [x, 0.0, z],
            support: if i == 0 { SupportKind::Anchor } else { SupportKind::Free },
            ..node.clone()
        })
        .collect();
    net.edges = (1..net.nodes.len())
        .map(|id| piping_ir::PipingEdge { id, from: id, to: id + 1, ..edge.clone() })
        .collect();
    let dofs = [true, false, false, false, false, false];
    net.stress_data = Default::default();
    net.stress_data.node_links.push(piping_ir::NodeLink { a: 2, b: 6, dofs });
    for (y, grounded) in [(0.0, false), (0.00005, false), (0.0001, false), (0.0005, true)] {
        net.nodes[1].position[1] = y;
        let result = export_cii(&net, &CiiExportOptions::default()).unwrap();
        let risky = result.warnings.iter().any(|w| {
            w.contains("CNODE N2-N6") && w.contains("0.1 mm") && w.contains("ground")
        });
        assert_eq!(risky, grounded, "offset {y} m");
        let raw = parse_cii_raw(&result.cii);
        assert!(raw.restraints.iter().flatten().any(|r| {
            r.node == 2 && r.connecting_node == 6 && r.restraint_type == 2
        }));
        let back = import_cii(&result.cii).unwrap();
        let data = &back.network.stress_data;
        if grounded {
            assert!(data.node_links.is_empty());
            assert_eq!(data.fixed_dofs.get(&2), Some(&dofs));
            assert!(back.warnings.iter().any(|w| w.code == "ciiConnected"));
        } else {
            assert_eq!(data.node_links, net.stress_data.node_links);
            assert!(!data.fixed_dofs.contains_key(&2));
            assert!(!result.warnings.iter().any(|w| w.contains("CNODE")));
        }
    }

    // The requested X gap is inside the reader limit. After the element
    // deltas are written and read back, it is just outside that limit.
    net.nodes[1].position[1] = 0.;
    net.nodes[3].position[0] = 3.23451;
    net.nodes[4].position[0] = 3.334552;
    net.nodes[5].position[0] += 0.000099999999;
    assert!(net.nodes[5].position[0] - net.nodes[1].position[0] < 1e-4);
    let result = export_cii(&net, &CiiExportOptions::default()).unwrap();
    let back = import_cii(&result.cii).unwrap();
    assert!(back.network.stress_data.node_links.is_empty());
    assert!(result.warnings.iter().any(|w| w.contains("CNODE N2-N6") && w.contains("local CII reopen")));
}

#[test]
fn snubbers_survive_the_round_trip() {
    // A 4 m run between anchors with snubbers across it at midspan: rigid along Y, and
    // along Z with a stiffness.
    let mut net = load_example("loop-network").unwrap();
    net.edges.truncate(1);
    let prototype = net.edges[0].clone();
    let node = net.nodes[0].clone();
    net.nodes = [[0.0, 0.0, 1.0], [2.0, 0.0, 1.0], [4.0, 0.0, 1.0]]
        .into_iter()
        .enumerate()
        .map(|(i, position)| piping_ir::PipingNode {
            id: i + 1,
            position,
            support: if i == 1 { SupportKind::Free } else { SupportKind::Anchor },
            ..node.clone()
        })
        .collect();
    net.edges = [(1, 1, 2), (2, 2, 3)]
        .into_iter()
        .map(|(id, from, to)| piping_ir::PipingEdge { id, from, to, ..prototype.clone() })
        .collect();
    net.stress_data.snubbers.insert(
        2,
        vec![
            piping_ir::Snubber { direction: [0.0, -1.0, 0.0], stiffness_kn_m: None },
            piping_ir::Snubber { direction: [0.0, 0.0, 2.0], stiffness_kn_m: Some(5000.0) },
        ],
    );
    let cii = export(&net);
    let raw = parse_cii_raw(&cii);
    let types: Vec<_> = raw.restraints.iter().flatten().filter(|r| r.node == 2).map(|r| r.restraint_type).collect();
    assert_eq!(types, [11, 12]);

    let back = import_cii(&cii).unwrap().network;
    let pos = |id| back.node(id).unwrap().position;
    let (&mid, list) = back.stress_data.snubbers.iter().next().unwrap();
    assert!(point_distance(pos(mid), [2.0, 0.0, 1.0]) < 1e-6);
    assert_eq!(list.len(), 2);
    assert_eq!(list[0].direction, [0.0, 1.0, 0.0]);
    assert_eq!(list[0].stiffness_kn_m, None);
    assert_eq!(list[1].direction, [0.0, 0.0, 1.0]);
    assert!(close(list[1].stiffness_kn_m.unwrap(), 5000.0, 1e-9, 1e-6), "{:?}", list[1].stiffness_kn_m);
}

#[test]
fn miter_bends_are_exported_as_smooth_bends_with_a_warning() {
    let mut net = load_example("loop-network").unwrap();
    let edge = net.edges[0].id;
    let plain = export_cii(&net, &CiiExportOptions::default()).unwrap();
    assert!(!plain.warnings.iter().any(|w| w.contains("Miter")));
    net.stress_data.miter_bends.insert(edge, piping_ir::MiterBend { joints: 2 });
    let mitered = export_cii(&net, &CiiExportOptions::default()).unwrap();
    assert_eq!(mitered.cii, plain.cii);
    assert!(mitered
        .warnings
        .iter()
        .any(|w| w == &format!("Miter bends on edges {edge} were exported as smooth bends; enter their miter points in CAESAR.")));
}

#[test]
fn an_entered_line_stop_stiffness_is_omitted_from_cii_with_a_warning() {
    let mut net = load_example("loop-network").unwrap();
    let id = net.nodes[1].id;
    net.nodes[1].support = SupportKind::LineStop { clearance_m: 0.001, friction: 0.0 };
    let plain = export_cii(&net, &CiiExportOptions::default()).unwrap();
    net.stress_data.line_stop_stiffness_kn_m.insert(id, 5e4);
    let entered = export_cii(&net, &CiiExportOptions::default()).unwrap();
    assert_eq!(entered.cii, plain.cii);
    let warning = format!("Node {id} exports its line stop as rigid. Its entered axial stiffness 50000 kN/m was omitted.");
    assert!(!plain.warnings.iter().any(|w| w.contains("line stop as rigid")));
    assert!(entered.warnings.iter().any(|w| w.starts_with(&warning)));
}

#[test]
fn empty_motion_row_keeps_the_anchor_default_in_cii() {
    let mut net = load_example("loop-network").unwrap();
    net.nodes[0].support = SupportKind::Anchor;
    net.nodes[0].imposed_displacement_m = Some([0.0, 0.020, 0.0]);
    let id = net.nodes[0].id;
    let condition = net.conditions[0].id.clone();
    let reference = export(&net);
    net.stress_data.cases.entry(condition.clone()).or_default().movements.insert(id, [None; 6]);
    assert_eq!(export(&net), reference);
    net.stress_data.cases.get_mut(&condition).unwrap().movements.insert(id, [None, Some(0.), None, None, None, None]);
    assert_ne!(export(&net), reference);
}

#[path = "cii_round_trip/bends.rs"]
mod bends;
