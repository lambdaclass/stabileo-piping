//! ISOGEN metric PCF (Piping Component File) exporter.
//!
//! Converts a [`piping_ir::PipingNetwork`] into standard ISOGEN metric PCF syntax (`UNITS-BORE MM`,
//! `UNITS-CO-ORDS MM`, `UNITS-WEIGHT KGS`) suitable for CAD/CAE exchange (AutoCAD Plant 3D,
//! SmartPlant, CAESAR II PCF import) and internal exchange through [`crate::pcf::import_pcf`].
//! Pump hydraulics require a private versioned component attribute.

use std::collections::BTreeMap;
use std::f64::consts::PI;
use std::fmt::Write as _;

use piping_ir::{
    lookup_pipe, EdgeKind, MaterialSpec, NodeId, PipingEdge, PipingNetwork, SupportKind, Vec3,
};

use crate::{add3, axis_of, dot3, mul3, norm3, sub3};

/// Minimum distance (m) kept above `pcf::SAME_POINT_M` (2 mm) so component keypoints never collapse.
const MIN_FITTING_TRIM_M: f64 = 0.003;

#[derive(Debug, Clone)]
struct MaterialCatalogItem {
    code: String,
    description: String,
}

#[derive(Debug, Clone)]
struct PendingElbow {
    p1: Vec3,
    dn1: u32,
    p2: Vec3,
    dn2: u32,
    centre: Vec3,
    angle_hundredths: i64,
    item_code: String,
}

#[derive(Debug, Clone)]
struct PendingTee {
    p1: Vec3,
    dn1: u32,
    p2: Vec3,
    dn2: u32,
    centre: Vec3,
    branch1: Vec3,
    dn_branch: u32,
    item_code: String,
}

#[derive(Debug, Clone)]
struct PendingReducer {
    p1: Vec3,
    dn1: u32,
    p2: Vec3,
    dn2: u32,
    item_code: String,
}

fn fmt_mm(meters: f64) -> String {
    let mm = meters * 1000.0;
    let clean = if mm.abs() < 1e-7 { 0.0 } else { mm };
    let s = format!("{:.4}", clean);
    let trimmed = s.trim_end_matches('0');
    if trimmed.ends_with('.') {
        format!("{}0", trimmed)
    } else {
        trimmed.to_string()
    }
}

fn fmt_val(v: f64) -> String {
    let clean = if v.abs() < 1e-9 { 0.0 } else { v };
    let s = format!("{:.4}", clean);
    let trimmed = s.trim_end_matches('0');
    if trimmed.ends_with('.') {
        format!("{}0", trimmed)
    } else {
        trimmed.to_string()
    }
}

fn sanitize_token(raw: &str, fallback: &str) -> String {
    let out: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c.to_ascii_uppercase()
            } else {
                '-'
            }
        })
        .collect();
    let collapsed = out
        .split('-')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    if collapsed.is_empty() {
        fallback.to_string()
    } else {
        collapsed
    }
}

fn sanitize_line_ref(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c == '\r' || c == '\n' || c == '\t' {
                ' '
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        "LINE-1".to_string()
    } else {
        trimmed.to_string()
    }
}

fn edge_dn(edge: &PipingEdge) -> u32 {
    match &edge.kind {
        EdgeKind::Pipe { dn, .. } | EdgeKind::Valve { dn, .. } | EdgeKind::Pump { dn, .. } => *dn,
    }
}

fn edge_schedule(edge: &PipingEdge) -> &str {
    match &edge.kind {
        EdgeKind::Pipe { schedule, .. }
        | EdgeKind::Valve { schedule, .. }
        | EdgeKind::Pump { schedule, .. } => schedule.as_str(),
    }
}

fn resolve_material_desc(net: &PipingNetwork, mat_key: &str) -> String {
    if let Some(spec) = net.materials.get(mat_key) {
        spec.name.clone()
    } else if let Some(spec) = MaterialSpec::from_name(mat_key) {
        spec.name
    } else if mat_key.trim().is_empty() {
        "ASTM A106 Gr. B".to_string()
    } else {
        mat_key.trim().to_string()
    }
}

fn register_material(
    catalog: &mut BTreeMap<String, MaterialCatalogItem>,
    code: String,
    description: String,
) -> String {
    catalog.entry(code.clone()).or_insert(MaterialCatalogItem {
        code: code.clone(),
        description,
    });
    code
}

/// Export a [`PipingNetwork`] to standard ISOGEN metric PCF text.
///
/// Emits:
/// - Standard metric header (`ISOGEN-FILES ISOGEN.FLS`, `UNITS-BORE MM`, `UNITS-CO-ORDS MM`,
///   `UNITS-WEIGHT KGS`, `PIPELINE-REFERENCE <name>` with temperature, pressure, and insulation)
/// - Trimmed `PIPE` runs with matching `ELBOW` (`SKEY ELBW`), `TEE` (`SKEY TEBW`), and
///   `REDUCER-CONCENTRIC` (`SKEY RCBB`) blocks
/// - `VALVE` blocks (`SKEY VVFL` + `WEIGHT`), `MISC-COMPONENT` pump blocks, and `SUPPORT` blocks
///   (`CO-ORDS` + `SKEY ANCH`/`REST`/`GUID`/`STOP`/`SPRG`)
/// - `MATERIALS` catalog section at the bottom of the file
pub fn export_pcf(net: &PipingNetwork) -> Result<String, String> {
    piping_ir::validate::validate_support_targets(net)?;
    piping_ir::validate::validate_bend_owners(net)?;
    if !net.stress_data.inline_components.is_empty() {
        piping_ir::validate::validate_operating_cases(net)?;
    }
    if net.nodes.is_empty() || net.edges.is_empty() {
        return Err("Cannot export empty piping network to PCF".to_string());
    }

    let mut node_pos: BTreeMap<NodeId, Vec3> = BTreeMap::new();
    for node in &net.nodes {
        if !(node.position[0].is_finite()
            && node.position[1].is_finite()
            && node.position[2].is_finite())
        {
            return Err(format!("Node {} has non-finite coordinates", node.id));
        }
        node_pos.insert(node.id, node.position);
    }

    let mut incident: BTreeMap<NodeId, Vec<usize>> = BTreeMap::new();
    let mut edge_lengths: Vec<f64> = Vec::with_capacity(net.edges.len());
    // Owners were checked above. Keep each request until its ELBOW is committed,
    // including at terminals, tees, equipment and weighted inline components.
    let mut pending_bends = BTreeMap::new();

    for (idx, edge) in net.edges.iter().enumerate() {
        let Some(&pa) = node_pos.get(&edge.from) else {
            return Err(format!(
                "Edge {} references missing start node {}",
                edge.id, edge.from
            ));
        };
        let Some(&pb) = node_pos.get(&edge.to) else {
            return Err(format!(
                "Edge {} references missing end node {}",
                edge.id, edge.to
            ));
        };
        if edge.from == edge.to {
            return Err(format!(
                "Edge {} is a self-loop on node {}",
                edge.id, edge.from
            ));
        }
        let len = norm3(sub3(pb, pa));
        if !len.is_finite() || len <= 1e-6 {
            return Err(format!(
                "Edge {} between nodes {} and {} has degenerate length ({:.6} m)",
                edge.id, edge.from, edge.to, len
            ));
        }
        if let EdgeKind::Pipe {
            bend_radius_m: Some(r),
            ..
        } = edge.kind
        {
            if !r.is_finite() {
                return Err(format!(
                    "PCF: non-finite bend radius on E{} at N{}.",
                    edge.id, edge.to
                ));
            }
            if r > 0.0 {
                pending_bends.insert(edge.to, (edge.id, r));
            }
        }
        edge_lengths.push(len);
        incident.entry(edge.from).or_default().push(idx);
        incident.entry(edge.to).or_default().push(idx);
    }

    let mut trim_from = vec![0.0_f64; net.edges.len()];
    let mut trim_to = vec![0.0_f64; net.edges.len()];
    let mut materials: BTreeMap<String, MaterialCatalogItem> = BTreeMap::new();

    let mut elbows: Vec<PendingElbow> = Vec::new();
    let mut tees: Vec<PendingTee> = Vec::new();
    let mut reducers: Vec<PendingReducer> = Vec::new();

    // Analyze node junctions for elbows, tees, and reducers.
    for node in &net.nodes {
        let nid = node.id;
        let Some(inc) = incident.get(&nid) else {
            continue;
        };
        let center = node.position;
        // Fittings inferred from the centreline must never shorten a weighted span.
        if inc.iter().any(|&i| {
            net.stress_data
                .inline_components
                .contains_key(&net.edges[i].id)
        }) {
            continue;
        }

        if inc.len() == 2 {
            let i1 = inc[0];
            let i2 = inc[1];
            let e1 = &net.edges[i1];
            let e2 = &net.edges[i2];

            if let (
                EdgeKind::Pipe {
                    dn: dn1,
                    schedule: sch1,
                    ..
                },
                EdgeKind::Pipe { dn: dn2, .. },
            ) = (&e1.kind, &e2.kind)
            {
                let other1 = if e1.from == nid { e1.to } else { e1.from };
                let other2 = if e2.from == nid { e2.to } else { e2.from };
                let v1 = sub3(node_pos[&other1], center);
                let v2 = sub3(node_pos[&other2], center);
                let len1 = edge_lengths[i1];
                let len2 = edge_lengths[i2];
                let u1 = mul3(v1, 1.0 / len1);
                let u2 = mul3(v2, 1.0 / len2);
                let cos_theta = dot3(u1, u2).clamp(-1.0, 1.0);

                if let Some(&(_, r)) = pending_bends.get(&nid) {
                    let theta = cos_theta.acos();
                    let deflection = PI - theta;
                    if deflection > 1e-3 && deflection < PI - 1e-3 {
                        // PCF readers recover the radius from the tangent points. Never
                        // shorten a tangent to make the fitting appear to fit.
                        let trim = r * (0.5 * deflection).tan();
                        if trim.is_finite() && trim >= MIN_FITTING_TRIM_M {
                            if e1.from == nid {
                                trim_from[i1] = trim;
                            } else {
                                trim_to[i1] = trim;
                            }
                            if e2.from == nid {
                                trim_from[i2] = trim;
                            } else {
                                trim_to[i2] = trim;
                            }

                            let mat_slug = sanitize_token(&e1.material, "CS");
                            let mat_desc = resolve_material_desc(net, &e1.material);
                            let deg_round = deflection.to_degrees().round() as i64;
                            let code = register_material(
                                &mut materials,
                                format!(
                                    "ELBW-DN{}-SCH{}-{}DEG-{}",
                                    dn1,
                                    sanitize_token(sch1, "40"),
                                    deg_round,
                                    mat_slug
                                ),
                                format!(
                                    "ELBOW {} DEG LR DN {} SCH {} {}",
                                    deg_round, dn1, sch1, mat_desc
                                ),
                            );

                            pending_bends.remove(&nid);
                            elbows.push(PendingElbow {
                                p1: add3(center, mul3(u1, trim)),
                                dn1: *dn1,
                                p2: add3(center, mul3(u2, trim)),
                                dn2: *dn2,
                                centre: center,
                                angle_hundredths: (deflection.to_degrees() * 100.0).round() as i64,
                                item_code: code,
                            });
                            continue;
                        }
                    }
                }

                // Collinear degree-2 bore transition without bend or support -> Concentric Reducer.
                if dn1 != dn2 && matches!(node.support, SupportKind::Free) && cos_theta < -0.99 {
                    let t_red = 0.050_f64.min(0.20 * len1.min(len2));
                    if t_red >= MIN_FITTING_TRIM_M {
                        if e1.from == nid {
                            trim_from[i1] = t_red;
                        } else {
                            trim_to[i1] = t_red;
                        }
                        if e2.from == nid {
                            trim_from[i2] = t_red;
                        } else {
                            trim_to[i2] = t_red;
                        }

                        let hi_dn = (*dn1).max(*dn2);
                        let lo_dn = (*dn1).min(*dn2);
                        let mat_slug = sanitize_token(&e1.material, "CS");
                        let mat_desc = resolve_material_desc(net, &e1.material);
                        let code = register_material(
                            &mut materials,
                            format!(
                                "REDC-DN{}X{}-SCH{}-{}",
                                hi_dn,
                                lo_dn,
                                sanitize_token(sch1, "40"),
                                mat_slug
                            ),
                            format!(
                                "CONCENTRIC REDUCER DN {} X DN {} SCH {} {}",
                                hi_dn, lo_dn, sch1, mat_desc
                            ),
                        );

                        reducers.push(PendingReducer {
                            p1: add3(center, mul3(u1, t_red)),
                            dn1: *dn1,
                            p2: add3(center, mul3(u2, t_red)),
                            dn2: *dn2,
                            item_code: code,
                        });
                    }
                }
            }
        } else if inc.len() == 3 {
            let all_pipes = inc
                .iter()
                .all(|&idx| matches!(net.edges[idx].kind, EdgeKind::Pipe { .. }));
            if all_pipes {
                let mut dirs = [[0.0_f64; 3]; 3];
                let mut lens = [0.0_f64; 3];
                let mut dns = [0_u32; 3];
                for k in 0..3 {
                    let e_idx = inc[k];
                    let e = &net.edges[e_idx];
                    let other = if e.from == nid { e.to } else { e.from };
                    lens[k] = edge_lengths[e_idx];
                    dirs[k] = mul3(sub3(node_pos[&other], center), 1.0 / lens[k]);
                    dns[k] = edge_dn(e);
                }

                // Pick the most opposite pair of legs as the header run, remaining leg as branch.
                let pairs = [(0usize, 1usize, 2usize), (0, 2, 1), (1, 2, 0)];
                let &(a, b, c) = pairs
                    .iter()
                    .min_by(|&&(a1, b1, _), &&(a2, b2, _)| {
                        dot3(dirs[a1], dirs[b1])
                            .partial_cmp(&dot3(dirs[a2], dirs[b2]))
                            .unwrap_or(std::cmp::Ordering::Equal)
                    })
                    .unwrap();

                let run_dn = dns[a].max(dns[b]);
                let od_run = lookup_pipe(run_dn, edge_schedule(&net.edges[inc[a]]))
                    .or_else(|| lookup_pipe(run_dn, "40"))
                    .map(|d| d.od_m)
                    .unwrap_or(run_dn as f64 / 1000.0);
                let nom_stub = (0.75 * od_run + 0.025).max(0.050);

                let ta = nom_stub.min(0.25 * lens[a]);
                let tb = nom_stub.min(0.25 * lens[b]);
                let tc = nom_stub.min(0.25 * lens[c]);

                if ta >= MIN_FITTING_TRIM_M && tb >= MIN_FITTING_TRIM_M && tc >= MIN_FITTING_TRIM_M
                {
                    for &(leg_k, t_leg) in &[(a, ta), (b, tb), (c, tc)] {
                        let e_idx = inc[leg_k];
                        if net.edges[e_idx].from == nid {
                            trim_from[e_idx] = t_leg;
                        } else {
                            trim_to[e_idx] = t_leg;
                        }
                    }

                    let hdr_edge = &net.edges[inc[a]];
                    let sch = edge_schedule(hdr_edge);
                    let mat_slug = sanitize_token(&hdr_edge.material, "CS");
                    let mat_desc = resolve_material_desc(net, &hdr_edge.material);
                    let code = register_material(
                        &mut materials,
                        format!(
                            "TEBW-DN{}X{}-SCH{}-{}",
                            run_dn,
                            dns[c],
                            sanitize_token(sch, "40"),
                            mat_slug
                        ),
                        if run_dn == dns[c] {
                            format!("WELDING EQUAL TEE DN {} SCH {} {}", run_dn, sch, mat_desc)
                        } else {
                            format!(
                                "WELDING REDUCING TEE DN {} X DN {} SCH {} {}",
                                run_dn, dns[c], sch, mat_desc
                            )
                        },
                    );

                    tees.push(PendingTee {
                        p1: add3(center, mul3(dirs[a], ta)),
                        dn1: dns[a],
                        p2: add3(center, mul3(dirs[b], tb)),
                        dn2: dns[b],
                        centre: center,
                        branch1: add3(center, mul3(dirs[c], tc)),
                        dn_branch: dns[c],
                        item_code: code,
                    });
                }
            }
        }
    }

    if let Some((&node, &(edge, radius))) = pending_bends.iter().next() {
        return Err(format!(
            "PCF cannot represent the {} mm bend radius on E{edge} at N{node}. A bend needs two non-collinear pipes without inline components and a tangent of at least {} mm.",
            fmt_mm(radius), fmt_mm(MIN_FITTING_TRIM_M)
        ));
    }

    let mut out = String::with_capacity(4096);

    // 1. Header section
    writeln!(out, "ISOGEN-FILES ISOGEN.FLS").unwrap();
    writeln!(out, "UNITS-BORE MM").unwrap();
    writeln!(out, "UNITS-CO-ORDS MM").unwrap();
    writeln!(out, "UNITS-WEIGHT KGS").unwrap();
    writeln!(out, "PIPELINE-REFERENCE {}", sanitize_line_ref(&net.name)).unwrap();

    if let Some(cond) = net.conditions.first() {
        writeln!(out, "    PIPELINE-TEMP {} C", fmt_val(cond.temperature_c)).unwrap();
        if cond.pressure_pa > 0.0 {
            writeln!(
                out,
                "    DESIGN-PRESSURE {} BAR",
                fmt_val(cond.pressure_pa / 100_000.0)
            )
            .unwrap();
        }
    }

    let max_ins_m = net
        .edges
        .iter()
        .filter_map(|e| match &e.kind {
            EdgeKind::Pipe {
                insulation_thickness_m,
                ..
            } if *insulation_thickness_m > 0.0 => Some(*insulation_thickness_m),
            _ => None,
        })
        .fold(0.0_f64, f64::max);
    if max_ins_m > 0.0 {
        writeln!(out, "    INSULATION-THICKNESS {} MM", fmt_mm(max_ins_m)).unwrap();
    }

    // Readers without MISC-COMPONENT support may append its END-POINT
    // records to the preceding pipe. Emit these blocks before standard runs
    // so a skipped pump cannot change a pipe into a four-ended component.
    let edges = net.edges.iter().enumerate();
    let pumps = edges
        .clone()
        .filter(|(_, e)| matches!(e.kind, EdgeKind::Pump { .. }));
    let runs = edges.filter(|(_, e)| !matches!(e.kind, EdgeKind::Pump { .. }));
    let minimum_mm = fmt_mm(MIN_FITTING_TRIM_M);
    for (idx, edge) in pumps.chain(runs) {
        let pa = node_pos[&edge.from];
        let pb = node_pos[&edge.to];
        let len = edge_lengths[idx];
        let dir = mul3(sub3(pb, pa), 1.0 / len);

        match &edge.kind {
            EdgeKind::Pipe { dn, schedule, .. } => {
                let p_start = add3(pa, mul3(dir, trim_from[idx]));
                let p_end = sub3(pb, mul3(dir, trim_to[idx]));
                if let Some(component) = net.stress_data.inline_components.get(&edge.id) {
                    let kind = match component.kind {
                        piping_ir::model::InlineKind::Flange => "FLANGE",
                        piping_ir::model::InlineKind::Inline => "MISC-COMPONENT",
                    };
                    writeln!(out, "{kind}").unwrap();
                    for p in [pa, pb] {
                        writeln!(
                            out,
                            "    END-POINT {} {} {} {}",
                            fmt_mm(p[0]),
                            fmt_mm(p[1]),
                            fmt_mm(p[2]),
                            dn
                        )
                        .unwrap();
                    }
                    writeln!(out, "    SCHEDULE {}", sanitize_token(schedule, "40")).unwrap();
                    writeln!(out, "    WEIGHT {}", component.mass_kg).unwrap();
                } else {
                    // Both end fittings are known now. A norm alone accepts a
                    // reversed pipe when the trims cross. Check the signed length
                    // and the actual end points at PCF coordinate precision.
                    let remaining = len - trim_from[idx] - trim_to[idx];
                    let start = p_start.map(fmt_mm);
                    let end = p_end.map(fmt_mm);
                    let delta_mm = std::array::from_fn(|i| {
                        end[i].parse::<f64>().unwrap_or(f64::NAN)
                            - start[i].parse::<f64>().unwrap_or(f64::NAN)
                    });
                    let written = dot3(delta_mm, dir) / 1000.0;
                    if !remaining.is_finite()
                        || !written.is_finite()
                        || remaining < MIN_FITTING_TRIM_M
                        || written < MIN_FITTING_TRIM_M
                    {
                        return Err(format!(
                            "PCF cannot preserve PIPE E{} (N{} to N{}). Trims of {} and {} mm leave {} mm of {} mm. At least {minimum_mm} mm of straight pipe is required.",
                            edge.id, edge.from, edge.to, fmt_mm(trim_from[idx]), fmt_mm(trim_to[idx]),
                            fmt_mm(remaining), fmt_mm(len)
                        ));
                    }

                    let mat_slug = sanitize_token(&edge.material, "CS");
                    let mat_desc = resolve_material_desc(net, &edge.material);
                    let code = register_material(
                        &mut materials,
                        format!(
                            "PIPE-DN{}-SCH{}-{}",
                            dn,
                            sanitize_token(schedule, "40"),
                            mat_slug
                        ),
                        format!("PIPE DN {} SCH {} {}", dn, schedule, mat_desc),
                    );
                    writeln!(out, "PIPE").unwrap();
                    writeln!(
                        out,
                        "    END-POINT {} {} {} {}",
                        start[0], start[1], start[2], dn
                    )
                    .unwrap();
                    writeln!(out, "    END-POINT {} {} {} {}", end[0], end[1], end[2], dn).unwrap();
                    writeln!(out, "    ITEM-CODE {}", code).unwrap();
                }
            }
            EdgeKind::Valve {
                dn,
                schedule,
                mass_kg,
                ..
            } => {
                let mat_slug = sanitize_token(&edge.material, "CS");
                let mat_desc = resolve_material_desc(net, &edge.material);
                let code = register_material(
                    &mut materials,
                    format!(
                        "VVFL-DN{}-SCH{}-{}",
                        dn,
                        sanitize_token(schedule, "40"),
                        mat_slug
                    ),
                    format!("FLANGED VALVE DN {} SCH {} {}", dn, schedule, mat_desc),
                );
                writeln!(out, "VALVE").unwrap();
                writeln!(
                    out,
                    "    END-POINT {} {} {} {}",
                    fmt_mm(pa[0]),
                    fmt_mm(pa[1]),
                    fmt_mm(pa[2]),
                    dn
                )
                .unwrap();
                writeln!(
                    out,
                    "    END-POINT {} {} {} {}",
                    fmt_mm(pb[0]),
                    fmt_mm(pb[1]),
                    fmt_mm(pb[2]),
                    dn
                )
                .unwrap();
                writeln!(out, "    SKEY VVFL").unwrap();
                writeln!(out, "    WEIGHT {}", fmt_val(mass_kg.max(0.0))).unwrap();
                writeln!(out, "    ITEM-CODE {}", code).unwrap();
            }
            EdgeKind::Pump { dn, schedule, .. } => {
                let mat_slug = sanitize_token(&edge.material, "CS");
                let mat_desc = resolve_material_desc(net, &edge.material);
                let code = register_material(
                    &mut materials,
                    format!(
                        "PUMP-DN{}-SCH{}-{}",
                        dn,
                        sanitize_token(schedule, "40"),
                        mat_slug
                    ),
                    format!("CENTRIFUGAL PUMP DN {} SCH {} {}", dn, schedule, mat_desc),
                );
                writeln!(out, "MISC-COMPONENT").unwrap();
                writeln!(
                    out,
                    "    END-POINT {} {} {} {}",
                    fmt_mm(pa[0]),
                    fmt_mm(pa[1]),
                    fmt_mm(pa[2]),
                    dn
                )
                .unwrap();
                writeln!(
                    out,
                    "    END-POINT {} {} {} {}",
                    fmt_mm(pb[0]),
                    fmt_mm(pb[1]),
                    fmt_mm(pb[2]),
                    dn
                )
                .unwrap();
                writeln!(out, "    SKEY PUMP").unwrap();
                writeln!(
                    out,
                    "    {}",
                    crate::pcf::pump::attribute(
                        edge,
                        pa,
                        pb,
                        net.stress_data.pumps.get(&edge.id).copied()
                    )?
                )
                .unwrap();
                writeln!(out, "    ITEM-CODE {}", code).unwrap();
            }
        }
    }

    // 3. Elbows
    for elb in &elbows {
        writeln!(out, "ELBOW").unwrap();
        writeln!(
            out,
            "    END-POINT {} {} {} {}",
            fmt_mm(elb.p1[0]),
            fmt_mm(elb.p1[1]),
            fmt_mm(elb.p1[2]),
            elb.dn1
        )
        .unwrap();
        writeln!(
            out,
            "    END-POINT {} {} {} {}",
            fmt_mm(elb.p2[0]),
            fmt_mm(elb.p2[1]),
            fmt_mm(elb.p2[2]),
            elb.dn2
        )
        .unwrap();
        writeln!(
            out,
            "    CENTRE-POINT {} {} {}",
            fmt_mm(elb.centre[0]),
            fmt_mm(elb.centre[1]),
            fmt_mm(elb.centre[2])
        )
        .unwrap();
        writeln!(out, "    SKEY ELBW").unwrap();
        writeln!(out, "    ANGLE {}", elb.angle_hundredths).unwrap();
        writeln!(out, "    ITEM-CODE {}", elb.item_code).unwrap();
    }

    // 4. Tees
    for tee in &tees {
        writeln!(out, "TEE").unwrap();
        writeln!(
            out,
            "    END-POINT {} {} {} {}",
            fmt_mm(tee.p1[0]),
            fmt_mm(tee.p1[1]),
            fmt_mm(tee.p1[2]),
            tee.dn1
        )
        .unwrap();
        writeln!(
            out,
            "    END-POINT {} {} {} {}",
            fmt_mm(tee.p2[0]),
            fmt_mm(tee.p2[1]),
            fmt_mm(tee.p2[2]),
            tee.dn2
        )
        .unwrap();
        writeln!(
            out,
            "    CENTRE-POINT {} {} {}",
            fmt_mm(tee.centre[0]),
            fmt_mm(tee.centre[1]),
            fmt_mm(tee.centre[2])
        )
        .unwrap();
        writeln!(
            out,
            "    BRANCH1-POINT {} {} {} {}",
            fmt_mm(tee.branch1[0]),
            fmt_mm(tee.branch1[1]),
            fmt_mm(tee.branch1[2]),
            tee.dn_branch
        )
        .unwrap();
        writeln!(out, "    SKEY TEBW").unwrap();
        writeln!(out, "    ITEM-CODE {}", tee.item_code).unwrap();
    }

    // 5. Reducers
    for red in &reducers {
        writeln!(out, "REDUCER-CONCENTRIC").unwrap();
        writeln!(
            out,
            "    END-POINT {} {} {} {}",
            fmt_mm(red.p1[0]),
            fmt_mm(red.p1[1]),
            fmt_mm(red.p1[2]),
            red.dn1
        )
        .unwrap();
        writeln!(
            out,
            "    END-POINT {} {} {} {}",
            fmt_mm(red.p2[0]),
            fmt_mm(red.p2[1]),
            fmt_mm(red.p2[2]),
            red.dn2
        )
        .unwrap();
        writeln!(out, "    SKEY RCBB").unwrap();
        writeln!(out, "    ITEM-CODE {}", red.item_code).unwrap();
    }

    // 6. Supports
    for node in &net.nodes {
        if matches!(node.support, SupportKind::Free) {
            continue;
        }
        let bore_dn = incident
            .get(&node.id)
            .and_then(|inc| inc.first())
            .map(|&idx| edge_dn(&net.edges[idx]))
            .unwrap_or(100);
        let pos = node.position;

        writeln!(out, "SUPPORT").unwrap();
        writeln!(
            out,
            "    CO-ORDS {} {} {} {}",
            fmt_mm(pos[0]),
            fmt_mm(pos[1]),
            fmt_mm(pos[2]),
            bore_dn
        )
        .unwrap();

        match &node.support {
            SupportKind::Free => unreachable!(),
            SupportKind::Anchor => {
                writeln!(out, "    NAME ANC-{}", node.id).unwrap();
                writeln!(out, "    SKEY ANCH").unwrap();
            }
            SupportKind::Rest { .. } => {
                writeln!(out, "    NAME REST-{}", node.id).unwrap();
                writeln!(out, "    SKEY REST").unwrap();
            }
            SupportKind::Guide { .. } => {
                writeln!(out, "    NAME GUID-{}", node.id).unwrap();
                writeln!(out, "    SKEY GUID").unwrap();
            }
            SupportKind::LineStop { .. } => {
                writeln!(out, "    NAME LINE-STOP-{}", node.id).unwrap();
                writeln!(out, "    SKEY STOP").unwrap();
            }
            SupportKind::Spring { rate_kn_m, .. } => {
                writeln!(out, "    NAME SPRG-{}", node.id).unwrap();
                writeln!(out, "    SKEY SPRG").unwrap();
                if *rate_kn_m > 0.0 {
                    writeln!(out, "    SPRING-RATE {} KN/M", fmt_val(*rate_kn_m)).unwrap();
                }
            }
            SupportKind::Flexible { k_trans_kn_m, .. } => {
                let rigid = [
                    k_trans_kn_m[0] >= 1.0e6,
                    k_trans_kn_m[1] >= 1.0e6,
                    k_trans_kn_m[2] >= 1.0e6,
                ];
                let pipe_axis = incident
                    .get(&node.id)
                    .and_then(|inc| inc.first())
                    .map(|&idx| {
                        let e = &net.edges[idx];
                        sub3(node_pos[&e.to], node_pos[&e.from])
                    })
                    .and_then(axis_of);

                if rigid[0] && rigid[1] && rigid[2] {
                    writeln!(out, "    NAME ANC-{}", node.id).unwrap();
                    writeln!(out, "    SKEY ANCH").unwrap();
                } else if rigid[0] && !rigid[1] && !rigid[2] && pipe_axis != Some(0) {
                    writeln!(out, "    NAME STOP-X-{}", node.id).unwrap();
                    writeln!(out, "    SKEY STOP").unwrap();
                    writeln!(out, "    SUPPORT-DIRECTION EAST").unwrap();
                } else if !rigid[0] && rigid[1] && !rigid[2] && pipe_axis != Some(1) {
                    writeln!(out, "    NAME STOP-Y-{}", node.id).unwrap();
                    writeln!(out, "    SKEY STOP").unwrap();
                    writeln!(out, "    SUPPORT-DIRECTION NORTH").unwrap();
                } else if k_trans_kn_m[2] > 0.0 && k_trans_kn_m[2] < 1.0e6 {
                    writeln!(out, "    NAME SPRG-{}", node.id).unwrap();
                    writeln!(out, "    SKEY SPRG").unwrap();
                    writeln!(out, "    SPRING-RATE {} KN/M", fmt_val(k_trans_kn_m[2])).unwrap();
                } else {
                    writeln!(out, "    NAME REST-{}", node.id).unwrap();
                    writeln!(out, "    SKEY REST").unwrap();
                }
            }
        }
    }

    // 7. Materials section
    writeln!(out, "MATERIALS").unwrap();
    for item in materials.values() {
        writeln!(out, "ITEM-CODE {}", item.code).unwrap();
        writeln!(out, "    DESCRIPTION {}", item.description).unwrap();
    }

    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pcf::{import_pcf, parse_pcf_raw};
    use piping_ir::{validate_network, Fluid, HydraulicNodeKind, OperatingCondition, PipingNode};

    fn sample_branching_network() -> PipingNetwork {
        let mut materials = BTreeMap::new();
        materials.insert("a106".to_string(), MaterialSpec::a106_gr_b());

        // Header along X: N1(0,0,2) -> N2(6,0,2)[Tee] -> N3(12,0,2)[90° Elbow] -> N4(12,0,6) -> N5(12,1,6)[Valve] -> N6(15,1,6)
        // Branch along Y from N2(6,0,2) -> N7(6,5,2) -> N8(6,8,2)
        PipingNetwork {
            version: 1,
            name: "200-P-101-A1".to_string(),
            install_temperature_c: 21.0,
            fluid: Fluid::hot_water_150c(),
            materials,
            conditions: vec![OperatingCondition {
                id: "OPE1".to_string(),
                name: "Design".to_string(),
                temperature_c: 180.0,
                pressure_pa: 1_600_000.0,
                cycles: 7_000,
            }],
            nodes: vec![
                PipingNode {
                    id: 1,
                    name: Some("ANC-1".to_string()),
                    position: [0.0, 0.0, 2.0],
                    hydraulic: HydraulicNodeKind::Reservoir { total_head_m: 40.0 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 2,
                    name: Some("TEE-2".to_string()),
                    position: [6.0, 0.0, 2.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Rest { friction: 0.3 },
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 3,
                    name: Some("ELB-3".to_string()),
                    position: [12.0, 0.0, 2.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Free,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 4,
                    name: Some("SPR-4".to_string()),
                    position: [12.0, 0.0, 6.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Spring {
                        rate_kn_m: 125.0,
                        cold_load_kn: None,
                    },
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 5,
                    name: Some("VLV-IN".to_string()),
                    position: [12.5, 0.0, 6.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Guide {
                        clearance_m: 0.0,
                        friction: 0.3,
                    },
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 6,
                    name: Some("STOP-6".to_string()),
                    position: [16.0, 0.0, 6.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.03 },
                    support: SupportKind::LineStop {
                        clearance_m: 0.0,
                        friction: 0.0,
                    },
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 7,
                    name: Some("RED-7".to_string()),
                    position: [6.0, 5.0, 2.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Free,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 8,
                    name: Some("ANC-8".to_string()),
                    position: [6.0, 9.0, 2.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.01 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
            ],
            edges: vec![
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 1,
                    name: None,
                    from: 1,
                    to: 2,
                    kind: EdgeKind::Pipe {
                        dn: 200,
                        schedule: "40".to_string(),
                        roughness_m: 4.5e-5,
                        minor_loss_k: 0.0,
                        bend_radius_m: None,
                        insulation_thickness_m: 0.05,
                        insulation_density_kg_m3: 130.0,
                    },
                    material: "a106".to_string(),
                },
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 2,
                    name: None,
                    from: 2,
                    to: 3,
                    kind: EdgeKind::Pipe {
                        dn: 200,
                        schedule: "40".to_string(),
                        roughness_m: 4.5e-5,
                        minor_loss_k: 0.0,
                        bend_radius_m: Some(0.3048),
                        insulation_thickness_m: 0.05,
                        insulation_density_kg_m3: 130.0,
                    },
                    material: "a106".to_string(),
                },
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 3,
                    name: None,
                    from: 3,
                    to: 4,
                    kind: EdgeKind::Pipe {
                        dn: 200,
                        schedule: "40".to_string(),
                        roughness_m: 4.5e-5,
                        minor_loss_k: 0.0,
                        bend_radius_m: None,
                        insulation_thickness_m: 0.05,
                        insulation_density_kg_m3: 130.0,
                    },
                    material: "a106".to_string(),
                },
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 4,
                    name: Some("XV-101".to_string()),
                    from: 4,
                    to: 5,
                    kind: EdgeKind::Valve {
                        dn: 200,
                        schedule: "40".to_string(),
                        minor_loss_k: 0.2,
                        open: true,
                        mass_kg: 103.0,
                        control: None,
                    },
                    material: "a106".to_string(),
                },
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 5,
                    name: None,
                    from: 5,
                    to: 6,
                    kind: EdgeKind::Pipe {
                        dn: 200,
                        schedule: "40".to_string(),
                        roughness_m: 4.5e-5,
                        minor_loss_k: 0.0,
                        bend_radius_m: None,
                        insulation_thickness_m: 0.05,
                        insulation_density_kg_m3: 130.0,
                    },
                    material: "a106".to_string(),
                },
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 6,
                    name: None,
                    from: 2,
                    to: 7,
                    kind: EdgeKind::Pipe {
                        dn: 150,
                        schedule: "40".to_string(),
                        roughness_m: 4.5e-5,
                        minor_loss_k: 0.0,
                        bend_radius_m: None,
                        insulation_thickness_m: 0.05,
                        insulation_density_kg_m3: 130.0,
                    },
                    material: "a106".to_string(),
                },
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 7,
                    name: None,
                    from: 7,
                    to: 8,
                    kind: EdgeKind::Pipe {
                        dn: 100,
                        schedule: "40".to_string(),
                        roughness_m: 4.5e-5,
                        minor_loss_k: 0.0,
                        bend_radius_m: None,
                        insulation_thickness_m: 0.05,
                        insulation_density_kg_m3: 130.0,
                    },
                    material: "a106".to_string(),
                },
            ],
            stress_data: Default::default(),
            obstacles: vec![],
        }
    }

    #[test]
    fn export_pcf_emits_standard_isogen_blocks_and_materials() {
        let net = sample_branching_network();
        let pcf_text = export_pcf(&net).expect("export_pcf must succeed");

        assert!(pcf_text.contains("ISOGEN-FILES ISOGEN.FLS"));
        assert!(pcf_text.contains("UNITS-BORE MM"));
        assert!(pcf_text.contains("UNITS-CO-ORDS MM"));
        assert!(pcf_text.contains("UNITS-WEIGHT KGS"));
        assert!(pcf_text.contains("PIPELINE-REFERENCE 200-P-101-A1"));

        let raw = parse_pcf_raw(&pcf_text);
        assert_eq!(raw.header_value("UNITS-BORE").as_deref(), Some("MM"));
        assert_eq!(raw.header_value("UNITS-CO-ORDS").as_deref(), Some("MM"));
        assert_eq!(raw.header_value("UNITS-WEIGHT").as_deref(), Some("KGS"));

        let elbows: Vec<_> = raw
            .components
            .iter()
            .filter(|r| r.record_type == "ELBOW")
            .collect();
        assert_eq!(elbows.len(), 1);
        assert_eq!(elbows[0].skey(), Some("ELBW"));
        assert_eq!(elbows[0].attributes("END-POINT").len(), 2);
        assert!(elbows[0].has_attribute("CENTRE-POINT"));
        assert_eq!(
            elbows[0]
                .attribute("ANGLE")
                .and_then(|a| a.values.first())
                .map(String::as_str),
            Some("9000")
        );

        let tees: Vec<_> = raw
            .components
            .iter()
            .filter(|r| r.record_type == "TEE")
            .collect();
        assert_eq!(tees.len(), 1);
        assert_eq!(tees[0].skey(), Some("TEBW"));
        assert_eq!(tees[0].attributes("END-POINT").len(), 2);
        assert!(tees[0].has_attribute("CENTRE-POINT"));
        assert!(tees[0].has_attribute("BRANCH1-POINT"));

        let valves: Vec<_> = raw
            .components
            .iter()
            .filter(|r| r.record_type == "VALVE")
            .collect();
        assert_eq!(valves.len(), 1);
        assert_eq!(valves[0].skey(), Some("VVFL"));
        assert_eq!(
            valves[0]
                .attribute("WEIGHT")
                .and_then(|a| a.values.first())
                .map(String::as_str),
            Some("103.0")
        );

        let support_skeys: Vec<_> = raw
            .components
            .iter()
            .filter(|r| r.record_type == "SUPPORT")
            .filter_map(|r| r.skey())
            .collect();
        assert!(support_skeys.contains(&"ANCH"));
        assert!(support_skeys.contains(&"REST"));
        assert!(support_skeys.contains(&"GUID"));
        assert!(support_skeys.contains(&"STOP"));
        assert!(support_skeys.contains(&"SPRG"));

        assert!(
            !raw.materials.is_empty(),
            "MATERIALS section must contain ITEM-CODE entries"
        );
    }

    #[test]
    fn export_pcf_round_trips_cleanly_through_import_pcf() {
        let orig = sample_branching_network();
        let pcf_text = export_pcf(&orig).expect("export_pcf");
        let imported = import_pcf(&pcf_text).expect("import_pcf round-trip");

        let topo =
            validate_network(&imported.network).expect("round-tripped network must validate");
        assert!(topo.connected);

        assert_eq!(imported.network.name, "200-P-101-A1");
        assert_eq!(imported.network.nodes.len(), orig.nodes.len());
        assert_eq!(imported.network.edges.len(), orig.edges.len());
        assert_eq!(imported.summary.bend_count, 1);
        assert_eq!(imported.summary.valve_count, 1);
        assert_eq!(imported.summary.reducer_count, 1);
        assert_eq!(imported.summary.support_count, 6);
        assert_eq!(imported.summary.skipped_components, 0);
        assert_eq!(imported.summary.dns_used, vec![100, 150, 200]);

        // Verify total centerline length is preserved within 1 mm
        let orig_len: f64 = orig.edges.iter().filter_map(|e| orig.edge_length(e)).sum();
        assert!((imported.summary.total_length_m - orig_len).abs() < 1e-3);

        // Verify bend radius round-trips accurately
        let imported_bend = imported
            .network
            .edges
            .iter()
            .find_map(|e| match &e.kind {
                EdgeKind::Pipe {
                    bend_radius_m: Some(r),
                    ..
                } => Some(*r),
                _ => None,
            })
            .expect("elbow bend radius preserved");
        assert!((imported_bend - 0.3048).abs() < 1e-4);

        // Verify operating temperature, pressure, and insulation thickness round-trip
        let cond = &imported.network.conditions[0];
        assert!((cond.temperature_c - 180.0).abs() < 1e-3);
        assert!((cond.pressure_pa - 1_600_000.0).abs() < 1.0);

        // Verify all 5 distinct support kinds survive round-trip
        let n_anch = imported
            .network
            .nodes
            .iter()
            .filter(|n| matches!(n.support, SupportKind::Anchor))
            .count();
        let n_rest = imported
            .network
            .nodes
            .iter()
            .filter(|n| matches!(n.support, SupportKind::Rest { .. }))
            .count();
        let n_guid = imported
            .network
            .nodes
            .iter()
            .filter(|n| matches!(n.support, SupportKind::Guide { .. }))
            .count();
        let n_stop = imported
            .network
            .nodes
            .iter()
            .filter(|n| matches!(n.support, SupportKind::LineStop { .. }))
            .count();
        let n_sprg = imported
            .network
            .nodes
            .iter()
            .filter(|n| {
                matches!(n.support, SupportKind::Spring { rate_kn_m, .. } if (rate_kn_m - 125.0).abs() < 1e-3)
            })
            .count();
        assert_eq!(n_anch, 2);
        assert_eq!(n_rest, 1);
        assert_eq!(n_guid, 1);
        assert_eq!(n_stop, 1);
        assert_eq!(n_sprg, 1);
    }

    fn set_bend(net: &mut PipingNetwork, index: usize, radius: Option<f64>) {
        let EdgeKind::Pipe { bend_radius_m, .. } = &mut net.edges[index].kind else {
            unreachable!()
        };
        *bend_radius_m = radius;
    }

    fn offset(span: f64) -> PipingNetwork {
        let mut net = sample_branching_network();
        net.nodes.truncate(4);
        net.edges.truncate(3);
        net.nodes[1].support = SupportKind::Free;
        net.nodes[3].support = SupportKind::Anchor;
        net.nodes[2].position = [6.0, span, 2.0];
        net.nodes[3].position = [12.0, span, 2.0];
        set_bend(&mut net, 0, Some(0.2525));
        set_bend(&mut net, 1, Some(0.2525));
        net
    }

    fn assert_preserved(net: &PipingNetwork, count: usize) {
        let pcf = export_pcf(net).unwrap();
        assert_eq!(
            pcf.lines().filter(|line| *line == "PIPE").count(),
            net.edges.len()
        );
        let read = import_pcf(&pcf).unwrap();
        let radii: Vec<_> = read
            .network
            .edges
            .iter()
            .filter_map(|edge| match &edge.kind {
                EdgeKind::Pipe { bend_radius_m, .. } => *bend_radius_m,
                _ => None,
            })
            .collect();
        assert_eq!(radii.len(), count);
        assert!(radii.iter().all(|r| (*r - 0.2525).abs() < 1e-4));
    }

    #[test]
    fn pcf_uses_both_nominal_tangents_and_keeps_a_positive_pipe_record() {
        // Overlap, touching and 1 mm left, respectively.
        for span in [0.400, 0.505, 0.506] {
            let message = export_pcf(&offset(span)).unwrap_err();
            assert!(
                message.contains("PIPE E2") && message.contains("N2 to N3"),
                "{message}"
            );
        }
        // Include a 3 mm PIPE exactly at the existing export minimum.
        for span in [0.508, 0.520, 0.600] {
            let mut net = offset(span);
            assert_preserved(&net, 2);
            net.nodes.reverse();
            net.edges.reverse();
            assert_preserved(&net, 2);
        }

        // A single tangent may legitimately exceed 45% of the shared run.
        let mut net = offset(0.300);
        net.nodes.truncate(3);
        net.edges.truncate(2);
        net.nodes[2].support = SupportKind::Anchor;
        set_bend(&mut net, 1, None);
        assert_preserved(&net, 1);
        // The zero radius on a second incoming pipe must not hide the request.
        net.edges[1].from = 3;
        net.edges[1].to = 2;
        set_bend(&mut net, 1, Some(0.0));
        net.edges.reverse();
        assert_preserved(&net, 1);
    }

    #[test]
    fn pcf_counts_a_reducer_or_tee_at_the_other_end() {
        let mut net = offset(0.300);
        set_bend(&mut net, 1, None);
        net.nodes[3].position = [6.0, 3.0, 2.0];
        let EdgeKind::Pipe { dn, .. } = &mut net.edges[2].kind else {
            unreachable!()
        };
        *dn = 150;
        assert!(export_pcf(&net).unwrap_err().contains("PIPE E2"));
        net.nodes[2].position[1] = 0.320;
        assert!(export_pcf(&net).unwrap().contains("REDUCER-CONCENTRIC"));

        let mut net = offset(0.320);
        set_bend(&mut net, 1, None);
        let mut branch = net.nodes[3].clone();
        branch.id = 5;
        branch.position[0] = 0.0;
        net.nodes.push(branch);
        let mut edge = net.edges[2].clone();
        edge.id = 4;
        edge.to = 5;
        net.edges.push(edge);
        assert!(export_pcf(&net).unwrap_err().contains("PIPE E2"));
        for node in &mut net.nodes[2..] {
            node.position[1] = 0.400;
        }
        assert!(export_pcf(&net).unwrap().lines().any(|line| line == "TEE"));
    }

    #[test]
    fn pcf_refuses_to_drop_declared_bends() {
        let mut terminal = offset(0.6);
        set_bend(&mut terminal, 2, Some(0.2));
        let mut tee = sample_branching_network();
        set_bend(&mut tee, 0, Some(0.2));
        let mut inline = offset(0.6);
        set_bend(&mut inline, 1, None);
        inline.stress_data.inline_components.insert(
            2,
            piping_ir::model::InlineComponent {
                kind: piping_ir::model::InlineKind::Flange,
                mass_kg: 10.0,
            },
        );
        let mut collinear = offset(0.6);
        collinear.nodes[2].position = [7.0, 0.0, 2.0];
        let mut tiny = offset(0.6);
        set_bend(&mut tiny, 0, Some(0.001));
        for (net, node) in [
            (terminal, 4),
            (tee, 2),
            (inline, 2),
            (collinear, 2),
            (tiny, 2),
        ] {
            let message = export_pcf(&net).unwrap_err();
            assert!(
                message.contains("bend radius") && message.contains(&format!("N{node}")),
                "{message}"
            );
        }
    }

    #[test]
    fn export_pcf_rejects_empty_network() {
        let empty = PipingNetwork {
            version: 1,
            name: "empty".to_string(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials: BTreeMap::new(),
            conditions: vec![],
            nodes: vec![],
            edges: vec![],
            stress_data: Default::default(),
            obstacles: vec![],
        };
        assert!(export_pcf(&empty).is_err());
    }
}
