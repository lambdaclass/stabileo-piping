//! Local corpus check. Run with CII_REAL_DIR=/path/to/corpus
//! cargo test -p piping-stress --release real_cii -- --ignored --nocapture

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Instant;

use dedaliano_engine::types::{SolverInput3D, SolverLoad3D};
use piping_interop::{detect_and_import, ImportFormat};

use crate::compiler::{compile_network, CompiledModel};
use crate::tees::{pipe_junctions, Junction, PipeLeg};
use crate::{solve_stress, StressOptions};

fn collect_cii(dir: &Path, paths: &mut Vec<PathBuf>) -> std::io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let path = entry.path();
        if kind.is_dir() {
            collect_cii(&path, paths)?;
        } else if kind.is_file()
            && path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("cii"))
        {
            paths.push(path);
        }
    }
    Ok(())
}

/// Integrate the uniform gravity loads over the FE geometry (including elbow chords).
fn gravity_kn(input: &SolverInput3D) -> f64 {
    input
        .loads
        .iter()
        .filter_map(|load| {
            let SolverLoad3D::Distributed(q) = load else {
                return None;
            };
            let elem = &input.elements[&q.element_id.to_string()];
            let a = &input.nodes[&elem.node_i.to_string()];
            let b = &input.nodes[&elem.node_j.to_string()];
            let length = (b.x - a.x).hypot(b.y - a.y).hypot(b.z - a.z);
            Some(length * q.q_xi.hypot(q.q_yi).hypot(q.q_zi))
        })
        .sum()
}

fn report_text(path: &Path) -> Result<String, String> {
    let output = Command::new("pdftotext")
        .arg("-layout")
        .arg(path)
        .arg("-")
        .output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(format!("pdftotext failed for {}", path.display()));
    }
    String::from_utf8(output.stdout).map_err(|error| error.to_string())
}

fn input_echo_dimensions(echo: &str) -> BTreeMap<usize, (f64, f64, Option<f64>)> {
    let mut result = BTreeMap::new();
    let mut node = None;
    let mut dimensions = (0.0, 0.0);
    let number_at = |line: &str, key: &str| -> Option<f64> {
        line.split_once(key)?
            .1
            .split_whitespace()
            .next()?
            .parse()
            .ok()
    };
    for line in echo
        .lines()
        .take_while(|line| line.trim() != "BEND ELEMENTS")
    {
        let fields: Vec<_> = line.split_whitespace().collect();
        if fields.first() == Some(&"From") {
            node = fields
                .iter()
                .position(|&word| word == "To")
                .and_then(|index| fields.get(index + 1))
                .and_then(|number| number.parse::<usize>().ok());
            if let Some(node) = node {
                result.insert(node, (dimensions.0, dimensions.1, None));
            }
        }
        if let Some(entry) = node.and_then(|id| result.get_mut(&id)) {
            if let (Some(od), Some(wall)) = (number_at(line, "Dia="), number_at(line, "Wall=")) {
                dimensions = (od * 25.4, wall * 25.4);
                (entry.0, entry.1) = dimensions;
            }
            if let Some(radius) = number_at(line, "Radius=") {
                entry.2 = Some(radius * 25.4);
            }
        }
    }
    result
}

fn compare_bm_cii(
    path: &Path,
    net: &piping_ir::PipingNetwork,
    compiled: &CompiledModel,
) -> Result<(), String> {
    let misc_path = path.with_file_name("BM_CII_Report-Misc-data.pdf");
    let echo_path = path.with_file_name("BM_CII_Report-Input-echo.pdf");
    if !path.file_stem().is_some_and(|stem| stem == "BM_CII_SOURCE")
        || (!misc_path.exists() && !echo_path.exists())
    {
        return Ok(());
    }
    let misc = report_text(&misc_path)?;
    let echo = report_text(&echo_path)?;
    let input = input_echo_dimensions(&echo);
    let mut bends = 0;
    let mut tees = 0;
    println!("  BM_CII source code and configuration:");
    for line in echo.lines().filter(|line| {
        line.contains("B31.3 (") || line.contains("CODE CASE 178") || line.contains("APP-P")
    }) {
        println!("    {}", line.trim());
    }

    let pipe_legs: Vec<_> = net
        .edges
        .iter()
        .zip(&compiled.edges)
        .map(|(edge, meta)| PipeLeg {
            id: edge.id,
            node_i: edge.from,
            node_j: edge.to,
            od: Some(meta.dims.od_m),
            wall: Some(meta.dims.wall_m),
            rolled: false,
            rigid: !matches!(edge.kind, piping_ir::EdgeKind::Pipe { .. }),
            bend_radius: meta.bend_radius_m,
        })
        .collect();
    let coords = net
        .nodes
        .iter()
        .map(|node| (node.id, node.position))
        .collect();
    let junctions = pipe_junctions(&pipe_legs, &coords, &[]);
    let member_end = |id, node| {
        let edge = net.edge(id)?;
        let meta = compiled
            .elements
            .iter()
            .find(|meta| meta.edge_id == id && !meta.is_bend)?;
        Some(if edge.from == node {
            (meta.i_in_start, meta.i_out_start)
        } else {
            (meta.i_in_end, meta.i_out_end)
        })
    };
    for line in misc.lines() {
        let fields: Vec<_> = line.split_whitespace().collect();
        let Some(node) = fields.first().and_then(|field| field.parse::<usize>().ok()) else {
            continue;
        };
        if fields.get(2) == Some(&"Flanges") && fields.len() == 11 {
            bends += 1;
            let calculated = net
                .edges
                .iter()
                .zip(&compiled.edges)
                .find(|(edge, meta)| edge.to == node && meta.bend_radius_m.is_some())
                .and_then(|(edge, meta)| {
                    let chord = compiled
                        .elements
                        .iter()
                        .find(|element| element.edge_id == edge.id && element.is_bend)?;
                    let element =
                        &compiled.sus_input.elements[&chord.solver_element_id.to_string()];
                    let section = &compiled.sus_input.sections[&element.section_id.to_string()];
                    Some((
                        meta.dims.od_m * 1000.0,
                        meta.dims.wall_m * 1000.0,
                        meta.bend_radius_m? * 1000.0,
                        meta.pressure_pa / 1e6,
                        chord.i_in_start.min(chord.i_in_end),
                        chord.i_out_start.min(chord.i_out_end),
                        meta.dims.moment_of_inertia_m4 / section.iy,
                    ))
                });
            println!("  BM bend {node}: echo OD/t/R mm={:?} model OD/t/R mm, P MPa, ii/io/k={calculated:?} CAESAR ii={} {} io={} {} ki={} {} ko={} {}",
                input.get(&node), fields[3], fields[4], fields[5], fields[6],
                fields[7], fields[8], fields[9], fields[10]);
        } else if fields.len() == 7
            && fields[1].parse::<u8>().is_ok()
            && fields[2..].iter().all(|value| value.parse::<f64>().is_ok())
            && net.stress_data.branches.contains_key(&node)
        {
            tees += 1;
            let calculated = junctions.iter().find_map(|junction| {
                let Junction::Tee {
                    node_id,
                    run,
                    branch,
                    ..
                } = *junction
                else {
                    return None;
                };
                (node_id == node).then(|| {
                    let dimensions = |id| {
                        let meta = compiled
                            .edges
                            .iter()
                            .find(|meta| meta.edge_id == id)
                            .unwrap();
                        (1000.0 * meta.dims.od_m, 1000.0 * meta.dims.wall_m)
                    };
                    (
                        [dimensions(run[0]), dimensions(run[1]), dimensions(branch)],
                        [
                            member_end(run[0], node),
                            member_end(run[1], node),
                            member_end(branch, node),
                        ],
                    )
                })
            });
            println!("  BM tee {node}: source type={} imported={:?} model OD/t mm and ii/io (run/run/branch)={calculated:?} CAESAR run ii/io={}/{} branch ii/io={}/{} effective branch t={} mm",
                fields[1], net.stress_data.branches[&node], fields[3], fields[2], fields[6], fields[5], fields[4]);
        }
    }
    if bends == 0 || tees == 0 {
        return Err("BM_CII miscellaneous report yielded no bend or tee comparisons".into());
    }
    Ok(())
}

fn check_file(path: &Path) -> Result<(), String> {
    let start = Instant::now();
    let content = fs::read(path).map_err(|error| error.to_string())?;
    let imported = detect_and_import(&String::from_utf8_lossy(&content))?;
    assert_eq!(imported.summary.format, ImportFormat::Cii);
    let net = &imported.network;
    let mut warning_counts = BTreeMap::new();
    for warning in &imported.warnings {
        *warning_counts.entry(warning.code.as_str()).or_insert(0) += 1;
        if std::env::var_os("CII_REAL_VERBOSE").is_some() {
            println!("  {} {:?}: {}", warning.code, warning.line, warning.message);
        }
    }
    println!(
        "import=ok source_elements={} edges={} nodes={} supports={} conditions={} warnings={warning_counts:?}",
        imported.summary.component_count, net.edges.len(), net.nodes.len(),
        imported.summary.support_count, net.conditions.len(),
    );

    let options = StressOptions::default();
    let compiled = compile_network(net, &net.conditions[0], &options)?;
    let weight = gravity_kn(&compiled.sus_input);
    let solution = solve_stress(net, &options);
    let elapsed = start.elapsed().as_secs_f64();
    let result = solution.map_err(|error| {
        println!("solve=error time_s={elapsed:.3} weight_kn={weight:.6}: {error}");
        error
    })?;
    println!(
        "solve=ok converged={} max_ratio={:.6} max_disp_m={:.6} time_s={elapsed:.3}",
        result.converged, result.max_ratio, result.max_displacement_m,
    );
    if std::env::var_os("CII_REAL_VERBOSE").is_some() {
        for warning in &result.warnings {
            println!("  solver: {warning}");
        }
    }

    compare_bm_cii(path, net, &compiled)?;
    let sum_vertical = |reactions: &[crate::SupportReactionResult]| {
        reactions.iter().map(|r| r.sus_force_kn[2]).sum::<f64>()
    };
    let sum_rz = sum_vertical(&result.reactions);
    let difference_kn = |reaction: f64| (weight - reaction).abs();
    let imbalance_kn = result
        .condition_reactions
        .iter()
        .map(|case| difference_kn(sum_vertical(&case.reactions)))
        .fold(difference_kn(sum_rz), f64::max);
    let imbalance = if weight == 0.0 {
        if imbalance_kn <= 1e-9 {
            0.0
        } else {
            f64::INFINITY
        }
    } else {
        imbalance_kn / weight
    };
    let finite = result
        .reactions
        .iter()
        .chain(
            result
                .condition_reactions
                .iter()
                .flat_map(|case| &case.reactions),
        )
        .all(|r| {
            r.sus_force_kn
                .iter()
                .chain(&r.sus_moment_knm)
                .chain(&r.ope_force_kn)
                .chain(&r.ope_moment_knm)
                .chain(r.cold_force_kn.iter().flatten())
                .chain(r.cold_moment_knm.iter().flatten())
                .all(|v| v.is_finite())
        });
    println!(
        "weight_kn={weight:.6} sum_rz_kn={sum_rz:.6} imbalance_pct={:.6} reactions_finite={finite}",
        imbalance * 100.0,
    );
    if result.converged
        && result.max_ratio.is_finite()
        && finite
        && result.max_displacement_m.is_finite()
        && imbalance <= 0.001
    {
        Ok(())
    } else {
        Err("solver convergence, finite results, or 0.1% balance check failed".into())
    }
}

#[test]
#[ignore = "requires a private local CAESAR II corpus via CII_REAL_DIR"]
fn real_cii_import_and_solve() {
    let Some(dir) = std::env::var_os("CII_REAL_DIR") else {
        return;
    };
    let dir = PathBuf::from(dir);
    let mut paths = Vec::new();
    collect_cii(&dir, &mut paths).expect("read CII_REAL_DIR");
    paths.sort();
    if let Ok(pattern) = std::env::var("CII_REAL_MATCH") {
        paths.retain(|p| {
            p.file_name()
                .is_some_and(|name| name.to_string_lossy().contains(&pattern))
        });
    }
    assert!(!paths.is_empty(), "no .cii files found in CII_REAL_DIR");
    let mut failures = Vec::new();
    for path in paths {
        let label = path.strip_prefix(&dir).unwrap_or(&path).display();
        println!("\n{label}");
        match std::panic::catch_unwind(|| check_file(&path)) {
            Ok(Ok(())) => {}
            Ok(Err(error)) => failures.push(format!("{label}: {error}")),
            Err(_) => failures.push(format!("{label}: panic")),
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

fn numbers(values: &[f64]) -> String {
    format!(
        "  {}\n",
        values
            .iter()
            .map(|x| format!("{x:>13.6e}"))
            .collect::<String>()
    )
}

fn synthetic_beam(od: f64, wall: f64, rigid: bool) -> String {
    let zero = numbers(&[0.0; 6]);
    let mut cii = String::from("#$ VERSION\n");
    cii += &numbers(&[5.0, 11.0, 98.0]);
    cii += "#$ ELEMENTS\n";
    cii += &numbers(&[13.0, 79.0, 93.0, 0.0, 0.0, od]);
    cii += &numbers(&[wall, 0.0, 0.0, 69.8, 69.8, 0.0]);
    cii += &zero.repeat(6);
    cii += &numbers(&[0.0; 5]);
    cii += "  0\n  0\n";
    cii += &numbers(&[-1.0, -1.0]);
    cii += &numbers(&[0.0, u8::from(rigid) as f64, 0.0, 0.0, 1.0, 0.0]);
    cii += &zero;
    cii += &numbers(&[0.0; 3]);
    cii
}

#[test]
fn cii_solver_uses_non_catalog_outer_diameter_and_wall() {
    let mut cii = synthetic_beam(4.75, 0.1875, false);
    cii += "#$ DISPLMNT\n";
    for node in [13.0, 79.0] {
        cii += &numbers(&[node]);
        cii += &numbers(&[0.0; 6]).repeat(9);
    }

    let imported = detect_and_import(&cii).expect("synthetic neutral file");
    assert!(imported
        .warnings
        .iter()
        .any(|warning| warning.code == "ciiPipeNotExact"));
    let net = imported.network;
    let opts = StressOptions::default();
    let compiled = compile_network(&net, &net.conditions[0], &opts).unwrap();
    let (od_m, wall_m) = (4.75 * 0.0254, 0.1875 * 0.0254);
    assert!((compiled.edges[0].dims.od_m - od_m).abs() < 1e-12);
    assert!((compiled.edges[0].dims.wall_m - wall_m).abs() < 1e-12);
    let expected_area = std::f64::consts::PI * (od_m - wall_m) * wall_m;
    let element = compiled.sus_input.elements.values().next().unwrap();
    let solver_section = &compiled.sus_input.sections[&element.section_id.to_string()];
    assert!((solver_section.a - expected_area).abs() < 1e-12);
    let expected_gravity = expected_area
        * (93.0 * 0.0254)
        * net.materials[&net.edges[0].material].density_kg_m3
        * piping_ir::units::GRAVITY
        / 1000.0;
    let result = solve_stress(&net, &opts).unwrap();
    let vertical = result
        .reactions
        .iter()
        .map(|r| r.sus_force_kn[2])
        .sum::<f64>();
    assert!(result.converged);
    assert!((vertical - expected_gravity).abs() < 1e-9);
}

/// Two anchored endpoints and a weight-bearing rigid with different prescribed movements.
#[test]
fn cii_solver_uses_rigid_weight_and_case_specific_movements() {
    let mut cii = synthetic_beam(4.5, 0.125, true);
    let zero = numbers(&[0.0; 6]);
    cii += "#$ RIGID\n";
    cii += &numbers(&[320.0, 0.0]);
    cii += "#$ DISPLMNT\n";
    cii += &numbers(&[13.0]);
    cii += &zero.repeat(2);
    let free = numbers(&[9999.99; 6]);
    cii += &free.repeat(7);
    cii += &numbers(&[79.0]);
    cii += &numbers(&[0.003, 0.0, 0.0, 0.0, 0.0, 0.0]);
    cii += &numbers(&[0.007, 0.0, 0.0, 0.0, 0.0, 0.0]);
    cii += &free.repeat(7);

    let imported = detect_and_import(&cii).expect("synthetic rigid CII");
    let net = &imported.network;
    let result = solve_stress(net, &StressOptions::default()).expect("stress solve");
    assert!(result.converged);
    assert_eq!(result.condition_reactions.len(), 2);
    let case_1 = &result.condition_reactions[0].reactions;
    let case_2 = &result.condition_reactions[1].reactions;
    let sum_rz = case_1.iter().map(|r| r.sus_force_kn[2]).sum::<f64>();
    assert!((sum_rz - 320.0 * 4.448222 / 1000.0).abs() < 1e-6);
    let fx_at_79 = |reactions: &[crate::SupportReactionResult]| {
        reactions
            .iter()
            .find(|r| r.node_id == 79)
            .unwrap()
            .ope_force_kn[0]
    };
    let base_material = &net.materials[&net.edges[0].material];
    // The rigid keeps the 4.25" bore with a wall ten times the pipe's (CAESAR II's rigid).
    let stiff_section = piping_ir::PipeDimensions::from_od_wall(
        100,
        (4.5 - 2.0 * 0.125 + 20.0 * 0.125) * 0.0254,
        0.125 * 0.0254 * 10.0,
        base_material.density_kg_m3,
    )
    .unwrap();
    let expected = base_material.e_ambient() * 1000.0 * stiff_section.area_metal_m2 * 0.004 / 93.0;
    assert!((fx_at_79(case_2) - fx_at_79(case_1) - expected).abs() < expected * 1e-6);
    assert!(result.edges.is_empty());
    assert!((result.max_displacement_m - 0.007 * 0.0254).abs() < 1e-10);
}
