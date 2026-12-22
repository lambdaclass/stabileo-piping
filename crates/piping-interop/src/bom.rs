//! Bill of Materials (BOM) and Material Take-Off (MTO) schedule generator.
//!
//! Aggregates pipe runs, ASME B16.9 butt-weld fittings (90°/45° long-radius elbows, equal &
//! reducing tees, concentric reducers), valves & pumps, structural pipe supports, and thermal
//! insulation from a [`piping_ir::PipingNetwork`], with CSV and Markdown schedule exporters.

use std::collections::BTreeMap;
use std::f64::consts::PI;
use std::fmt::Write as _;

use piping_ir::catalog::{estimate_valve_mass_kg, lookup_pipe, MaterialSpec, ValveType};
use piping_ir::units::STEEL_DENSITY_KG_M3;
use piping_ir::{EdgeKind, NodeId, PipingEdge, PipingNetwork, SupportKind, Vec3};
use serde::{Deserialize, Serialize};

use crate::{dot3, mul3, norm3, sub3};

/// Pipe run line item aggregated by `(dn, schedule, material_name)`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BomPipeItem {
    pub dn: u32,
    pub schedule: String,
    pub material_name: String,
    pub od_mm: f64,
    pub wall_mm: f64,
    pub total_length_m: f64,
    pub unit_mass_kg_m: f64,
    pub total_mass_kg: f64,
}

/// Butt-weld pipe fitting category.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub enum FittingCategory {
    Elbow90Lr,
    Elbow45Lr,
    BendCustom { angle_deg: u32 },
    WeldingTee,
    ReducingTee,
    ConcentricReducer,
}

impl FittingCategory {
    pub fn label(self) -> String {
        match self {
            Self::Elbow90Lr => "90 deg LR Elbow".to_string(),
            Self::Elbow45Lr => "45 deg LR Elbow".to_string(),
            Self::BendCustom { angle_deg } => format!("{} deg Elbow/Bend", angle_deg),
            Self::WeldingTee => "Welding Equal Tee".to_string(),
            Self::ReducingTee => "Welding Reducing Tee".to_string(),
            Self::ConcentricReducer => "Concentric Reducer".to_string(),
        }
    }
}

/// Aggregated butt-weld fitting MTO line item.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BomFittingItem {
    pub category: FittingCategory,
    pub description: String,
    /// Primary bore (`dn` for elbows, `run_dn` for tees, larger `dn` for reducers).
    pub primary_dn: u32,
    /// Secondary bore (`branch_dn` for tees, smaller `dn` for reducers, `None` for elbows).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_dn: Option<u32>,
    pub schedule: String,
    pub material_name: String,
    pub count: usize,
    /// Mean estimated mass in this group. Bend radii and angles can differ.
    pub unit_mass_kg: f64,
    pub total_mass_kg: f64,
}

/// Inline equipment category in the BOM schedule.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub enum ValvePumpKind {
    Valve,
    Pump,
    FlangeSpan,
    InlineSpan,
}

impl ValvePumpKind {
    pub fn label(self) -> &'static str {
        match self {
            Self::Valve => "Valve",
            Self::Pump => "Centrifugal Pump",
            Self::FlangeSpan => "Flange span",
            Self::InlineSpan => "Inline component span",
        }
    }
}

/// Aggregated inline valve / pump line item grouped by `(kind, dn, schedule)`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BomValvePumpItem {
    pub kind: ValvePumpKind,
    pub dn: u32,
    pub schedule: String,
    pub count: usize,
    pub total_mass_kg: f64,
}

/// Structural pipe support category.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub enum SupportCategory {
    Anchor,
    Rest,
    Guide,
    LineStop,
    Spring,
    Flexible,
}

impl SupportCategory {
    pub fn from_support_kind(kind: &SupportKind) -> Option<Self> {
        match kind {
            SupportKind::Free => None,
            SupportKind::Anchor => Some(Self::Anchor),
            SupportKind::Rest { .. } => Some(Self::Rest),
            SupportKind::Guide { .. } => Some(Self::Guide),
            SupportKind::LineStop { .. } => Some(Self::LineStop),
            SupportKind::Spring { .. } => Some(Self::Spring),
            SupportKind::Flexible { .. } => Some(Self::Flexible),
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Anchor => "Anchor",
            Self::Rest => "Sliding Rest",
            Self::Guide => "Axial Guide",
            Self::LineStop => "Line Stop",
            Self::Spring => "Spring Hanger",
            Self::Flexible => "Flexible Restraint",
        }
    }
}

/// Support count line item grouped by [`SupportCategory`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BomSupportItem {
    pub category: SupportCategory,
    pub count: usize,
}

/// Thermal insulation MTO line item grouped by `(thickness_mm, density_kg_m3)`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BomInsulationItem {
    pub thickness_mm: f64,
    pub density_kg_m3: f64,
    pub total_length_m: f64,
    pub volume_m3: f64,
    pub total_mass_kg: f64,
}

/// Complete Bill of Materials / Material Take-Off report for a [`PipingNetwork`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BomReport {
    pub network_name: String,
    pub pipe_items: Vec<BomPipeItem>,
    pub fittings: Vec<BomFittingItem>,
    pub valves_and_pumps: Vec<BomValvePumpItem>,
    pub supports: Vec<BomSupportItem>,
    pub insulation: Vec<BomInsulationItem>,
    pub total_pipe_length_m: f64,
    pub total_steel_mass_kg: f64,
    pub total_insulation_mass_kg: f64,
}

fn round6(v: f64) -> f64 {
    (v * 1e6).round() / 1e6
}

fn resolve_material(net: &PipingNetwork, mat_id: &str) -> (String, f64) {
    if let Some(spec) = net.materials.get(mat_id) {
        return (spec.name.clone(), spec.density_kg_m3);
    }
    if let Some(spec) = MaterialSpec::from_name(mat_id) {
        return (spec.name, spec.density_kg_m3);
    }
    let fallback_name = if mat_id.trim().is_empty() {
        "Carbon Steel".to_string()
    } else {
        mat_id.trim().to_string()
    };
    (fallback_name, STEEL_DENSITY_KG_M3)
}

fn resolve_pipe_geom(dn: u32, schedule: &str, density_kg_m3: f64) -> (f64, f64, f64) {
    if let Some(dim) = lookup_pipe(dn, schedule).or_else(|| lookup_pipe(dn, "40")) {
        let unit_mass = dim.area_metal_m2 * density_kg_m3;
        return (dim.od_m, dim.wall_m, unit_mass);
    }
    // Approximate fallback for any non-catalog DN
    let od_m = (dn as f64 * 1.10) / 1000.0;
    let wall_m = (od_m * 0.06).max(0.003);
    let id_m = (od_m - 2.0 * wall_m).max(0.0);
    let area = 0.25 * PI * (od_m * od_m - id_m * id_m);
    (od_m, wall_m, area * density_kg_m3)
}

fn edge_dn_sched_mat(edge: &PipingEdge) -> (u32, &str, &str) {
    match &edge.kind {
        EdgeKind::Pipe { dn, schedule, .. }
        | EdgeKind::Valve { dn, schedule, .. }
        | EdgeKind::Pump { dn, schedule, .. } => (*dn, schedule.as_str(), edge.material.as_str()),
    }
}

/// Generate a complete Bill of Materials / MTO report for `net`.
pub fn generate_bom(net: &PipingNetwork) -> BomReport {
    let node_pos: BTreeMap<NodeId, Vec3> = net.nodes.iter().map(|n| (n.id, n.position)).collect();

    // 1. Aggregate straight pipe items, valves/pumps, and thermal insulation.
    struct PipeAccum {
        od_mm: f64,
        wall_mm: f64,
        unit_mass_kg_m: f64,
        total_length_m: f64,
    }
    let mut pipe_groups: BTreeMap<(u32, String, String), PipeAccum> = BTreeMap::new();
    let mut equip_groups: BTreeMap<(ValvePumpKind, u32, String), (usize, f64)> = BTreeMap::new();
    let mut ins_groups: BTreeMap<(i64, i64), BomInsulationItem> = BTreeMap::new();

    let mut incident: BTreeMap<NodeId, Vec<usize>> = BTreeMap::new();

    for (idx, edge) in net.edges.iter().enumerate() {
        let Some(len_m) = net.edge_length(edge).filter(|&l| l > 1e-6 && edge.from != edge.to) else {
            continue;
        };
        // Imported rigid links occupy geometry but specify neither pipe stock
        // nor a pipe connection from which to infer a fitting.
        if matches!(edge.kind, EdgeKind::Pipe { .. })
            && net.stress_data.sections.get(&edge.id).is_some_and(|s| s.rigid_mass_kg.is_some())
        {
            continue;
        }
        incident.entry(edge.from).or_default().push(idx);
        incident.entry(edge.to).or_default().push(idx);

        match &edge.kind {
            EdgeKind::Pipe {
                dn,
                schedule,
                insulation_thickness_m,
                insulation_density_kg_m3,
                ..
            } => {
                let (mat_name, density) = resolve_material(net, &edge.material);
                let (od_m, wall_m, unit_mass) = resolve_pipe_geom(*dn, schedule, density);
                if let Some(component) = net.stress_data.inline_components.get(&edge.id) {
                    let kind = match component.kind {
                        piping_ir::model::InlineKind::Flange => ValvePumpKind::FlangeSpan,
                        piping_ir::model::InlineKind::Inline => ValvePumpKind::InlineSpan,
                    };
                    let group = equip_groups.entry((kind, *dn, schedule.clone())).or_default();
                    group.0 += 1;
                    group.1 += component.mass_kg;
                } else {
                    let entry = pipe_groups
                        .entry((*dn, schedule.clone(), mat_name))
                        .or_insert(PipeAccum {
                            od_mm: od_m * 1000.0,
                            wall_mm: wall_m * 1000.0,
                            unit_mass_kg_m: unit_mass,
                            total_length_m: 0.0,
                        });
                    entry.total_length_m += len_m;
                }

                if *insulation_thickness_m > 0.0 && *insulation_density_kg_m3 > 0.0 {
                    let thk_mm = *insulation_thickness_m * 1000.0;
                    let key = (
                        (thk_mm * 100.0).round() as i64,
                        (*insulation_density_kg_m3 * 100.0).round() as i64,
                    );
                    let od_ins = od_m + 2.0 * *insulation_thickness_m;
                    let area_ins_m2 = 0.25 * PI * (od_ins * od_ins - od_m * od_m);
                    let vol_m3 = area_ins_m2 * len_m;
                    let mass_kg = vol_m3 * *insulation_density_kg_m3;

                    let ins_entry = ins_groups.entry(key).or_insert(BomInsulationItem {
                        thickness_mm: round6(thk_mm),
                        density_kg_m3: round6(*insulation_density_kg_m3),
                        total_length_m: 0.0,
                        volume_m3: 0.0,
                        total_mass_kg: 0.0,
                    });
                    ins_entry.total_length_m += len_m;
                    ins_entry.volume_m3 += vol_m3;
                    ins_entry.total_mass_kg += mass_kg;
                }
            }
            EdgeKind::Valve {
                dn,
                schedule,
                mass_kg,
                ..
            } => {
                let m = if *mass_kg > 0.0 {
                    *mass_kg
                } else {
                    estimate_valve_mass_kg(ValveType::Gate, 150, *dn).unwrap_or(25.0)
                };
                let entry = equip_groups
                    .entry((ValvePumpKind::Valve, *dn, schedule.clone()))
                    .or_insert((0, 0.0));
                entry.0 += 1;
                entry.1 += m;
            }
            EdgeKind::Pump { dn, schedule, .. } => {
                let m = 2.5 * estimate_valve_mass_kg(ValveType::Gate, 150, *dn).unwrap_or(60.0);
                let entry = equip_groups
                    .entry((ValvePumpKind::Pump, *dn, schedule.clone()))
                    .or_insert((0, 0.0));
                entry.0 += 1;
                entry.1 += m;
            }
        }
    }

    // 2. Aggregate fittings (elbows, welding/reducing tees, and concentric reducers).
    #[derive(PartialEq, Eq, PartialOrd, Ord)]
    struct FittingKey {
        category: FittingCategory,
        primary_dn: u32,
        secondary_dn: Option<u32>,
        schedule: String,
        material_name: String,
    }
    let mut fitting_groups: BTreeMap<FittingKey, (usize, f64)> = BTreeMap::new();

    for (&nid, inc) in &incident {
        let Some(&center) = node_pos.get(&nid) else {
            continue;
        };

        // The centre of a multi-port instrument is already accounted for
        // by its weighted arms. Do not invent a tee or reducer there.
        if inc.iter().all(|&i| net.stress_data.inline_components.contains_key(&net.edges[i].id)) {
            continue;
        }
        if inc.len() == 2 {
            let e1 = &net.edges[inc[0]];
            let e2 = &net.edges[inc[1]];
            let (dn1, sch1, mat1) = edge_dn_sched_mat(e1);
            let (dn2, sch2, mat2) = edge_dn_sched_mat(e2);

            // Check for elbow at `nid`
            let bend_info = match (&e1.kind, &e2.kind) {
                (EdgeKind::Pipe { bend_radius_m: Some(r), .. }, EdgeKind::Pipe { .. })
                    if e1.to == nid && *r > 0.0 =>
                {
                    Some((*r, dn1, sch1, mat1))
                }
                (EdgeKind::Pipe { .. }, EdgeKind::Pipe { bend_radius_m: Some(r), .. })
                    if e2.to == nid && *r > 0.0 =>
                {
                    Some((*r, dn2, sch2, mat2))
                }
                _ => None,
            };

            if let Some((r_m, elb_dn, elb_sch, elb_mat_id)) = bend_info {
                let other1 = if e1.from == nid { e1.to } else { e1.from };
                let other2 = if e2.from == nid { e2.to } else { e2.from };
                let v1 = sub3(node_pos[&other1], center);
                let v2 = sub3(node_pos[&other2], center);
                let d_prod = norm3(v1) * norm3(v2);
                if d_prod > 1e-12 {
                    let cos_theta = (dot3(v1, v2) / d_prod).clamp(-1.0, 1.0);
                    let defl_rad = PI - cos_theta.acos();
                    let defl_deg = defl_rad.to_degrees();
                    if defl_deg > 2.0 {
                        let category = if (defl_deg - 90.0).abs() <= 7.5 {
                            FittingCategory::Elbow90Lr
                        } else if (defl_deg - 45.0).abs() <= 7.5 {
                            FittingCategory::Elbow45Lr
                        } else {
                            FittingCategory::BendCustom {
                                angle_deg: defl_deg.round() as u32,
                            }
                        };
                        let (mat_name, density) = resolve_material(net, elb_mat_id);
                        let (_, _, unit_pipe_mass) = resolve_pipe_geom(elb_dn, elb_sch, density);
                        let arc_mass_kg = unit_pipe_mass * r_m * defl_rad;

                        let entry = fitting_groups
                            .entry(FittingKey {
                                category,
                                primary_dn: elb_dn,
                                secondary_dn: None,
                                schedule: elb_sch.to_string(),
                                material_name: mat_name,
                            })
                            .or_default();
                        entry.0 += 1;
                        entry.1 += arc_mass_kg;
                    }
                }
            }

            // Check for reducer where DN changes at a degree-2 node
            if dn1 != dn2 {
                let (large_dn, small_dn, red_sch, red_mat_id) = if dn1 > dn2 {
                    (dn1, dn2, sch1, mat1)
                } else {
                    (dn2, dn1, sch2, mat2)
                };
                let (mat_name, density) = resolve_material(net, red_mat_id);
                let (od_large, _, mass_large) = resolve_pipe_geom(large_dn, red_sch, density);
                let (_, _, mass_small) = resolve_pipe_geom(small_dn, red_sch, density);
                // ASME B16.9 concentric reducer overall length H ≈ max(0.9 * OD_large, 0.075 m)
                let h_m = (0.9 * od_large).max(0.075);
                let red_mass_kg = 0.5 * (mass_large + mass_small) * h_m;

                let entry = fitting_groups
                    .entry(FittingKey {
                        category: FittingCategory::ConcentricReducer,
                        primary_dn: large_dn,
                        secondary_dn: Some(small_dn),
                        schedule: red_sch.to_string(),
                        material_name: mat_name,
                    })
                    .or_default();
                entry.0 += 1;
                entry.1 += red_mass_kg;
            }
        } else if inc.len() == 3 {
            // Degree-3 junction -> Welding Equal Tee or Reducing Tee
            let mut dirs = [[0.0_f64; 3]; 3];
            for k in 0..3 {
                let e = &net.edges[inc[k]];
                let other = if e.from == nid { e.to } else { e.from };
                let v = sub3(node_pos[&other], center);
                let n = norm3(v).max(1e-12);
                dirs[k] = mul3(v, 1.0 / n);
            }
            let pairs = [(0usize, 1usize, 2usize), (0, 2, 1), (1, 2, 0)];
            let &(a, b, c) = pairs
                .iter()
                .min_by(|&&(a1, b1, _), &&(a2, b2, _)| {
                    dot3(dirs[a1], dirs[b1])
                        .partial_cmp(&dot3(dirs[a2], dirs[b2]))
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
                .unwrap();

            let (dna, scha, mata) = edge_dn_sched_mat(&net.edges[inc[a]]);
            let (dnb, schb, matb) = edge_dn_sched_mat(&net.edges[inc[b]]);
            let (dnc, _, _) = edge_dn_sched_mat(&net.edges[inc[c]]);
            let (run_dn, run_sch, run_mat_id) = if dna >= dnb {
                (dna, scha, mata)
            } else {
                (dnb, schb, matb)
            };
            let branch_dn = dnc;
            let category = if run_dn == branch_dn {
                FittingCategory::WeldingTee
            } else {
                FittingCategory::ReducingTee
            };

            let (mat_name, density) = resolve_material(net, run_mat_id);
            let (od_run, _, mass_run) = resolve_pipe_geom(run_dn, run_sch, density);
            let (_, _, mass_br) = resolve_pipe_geom(branch_dn, run_sch, density);
            // ASME B16.9 butt-weld tee metal body estimate: ~2*C header + 1*M branch reinforcement
            let c_dim_m = (0.85 * od_run + 0.025).max(0.060);
            let tee_mass_kg = (2.0 * mass_run * c_dim_m + mass_br * c_dim_m) * 1.15;

            let entry = fitting_groups
                .entry(FittingKey {
                    category,
                    primary_dn: run_dn,
                    secondary_dn: Some(branch_dn),
                    schedule: run_sch.to_string(),
                    material_name: mat_name,
                })
                .or_default();
            entry.0 += 1;
            entry.1 += tee_mass_kg;
        }
    }

    // 3. Aggregate supports by category.
    let mut support_counts: BTreeMap<SupportCategory, usize> = BTreeMap::new();
    for node in &net.nodes {
        if let Some(cat) = SupportCategory::from_support_kind(&node.support) {
            *support_counts.entry(cat).or_insert(0) += 1;
        }
    }

    // 4. Finalize sorted vectors and totals.
    let mut total_pipe_length_m = 0.0_f64;
    let mut total_steel_mass_kg = 0.0_f64;
    let mut total_insulation_mass_kg = 0.0_f64;

    let pipe_items: Vec<BomPipeItem> = pipe_groups
        .into_iter()
        .map(|((dn, schedule, material_name), acc)| {
            let total_mass = acc.total_length_m * acc.unit_mass_kg_m;
            total_pipe_length_m += acc.total_length_m;
            total_steel_mass_kg += total_mass;
            BomPipeItem {
                dn,
                schedule,
                material_name,
                od_mm: round6(acc.od_mm),
                wall_mm: round6(acc.wall_mm),
                total_length_m: round6(acc.total_length_m),
                unit_mass_kg_m: round6(acc.unit_mass_kg_m),
                total_mass_kg: round6(total_mass),
            }
        })
        .collect();

    let fittings: Vec<BomFittingItem> = fitting_groups
        .into_iter()
        .map(|(key, (count, total_mass))| {
            let unit_mass = total_mass / count as f64;
            total_steel_mass_kg += total_mass;
            BomFittingItem {
                category: key.category,
                description: key.category.label(),
                primary_dn: key.primary_dn,
                secondary_dn: key.secondary_dn,
                schedule: key.schedule,
                material_name: key.material_name,
                count,
                unit_mass_kg: round6(unit_mass),
                total_mass_kg: round6(total_mass),
            }
        })
        .collect();

    let valves_and_pumps: Vec<BomValvePumpItem> = equip_groups
        .into_iter()
        .map(|((kind, dn, schedule), (count, mass))| {
            total_steel_mass_kg += mass;
            BomValvePumpItem {
                kind,
                dn,
                schedule,
                count,
                total_mass_kg: round6(mass),
            }
        })
        .collect();

    let supports: Vec<BomSupportItem> = support_counts
        .into_iter()
        .map(|(category, count)| BomSupportItem { category, count })
        .collect();

    let insulation: Vec<BomInsulationItem> = ins_groups
        .into_values()
        .map(|mut item| {
            total_insulation_mass_kg += item.total_mass_kg;
            item.total_length_m = round6(item.total_length_m);
            item.volume_m3 = round6(item.volume_m3);
            item.total_mass_kg = round6(item.total_mass_kg);
            item
        })
        .collect();

    BomReport {
        network_name: net.name.clone(),
        pipe_items,
        fittings,
        valves_and_pumps,
        supports,
        insulation,
        total_pipe_length_m: round6(total_pipe_length_m),
        total_steel_mass_kg: round6(total_steel_mass_kg),
        total_insulation_mass_kg: round6(total_insulation_mass_kg),
    }
}

fn csv_cell(val: &str) -> String {
    if val.contains(',') || val.contains('"') || val.contains('\n') || val.contains('\r') {
        format!("\"{}\"", val.replace('"', "\"\""))
    } else {
        val.to_string()
    }
}

/// Render a [`BomReport`] as an RFC-4180 CSV schedule.
pub fn render_bom_csv(report: &BomReport) -> String {
    let mut out = String::with_capacity(2048);
    writeln!(
        out,
        "Section,Description,PrimaryDN,SecondaryDN,Schedule,Material,Quantity,Unit,UnitMassKg,TotalMassKg"
    )
    .unwrap();

    for p in &report.pipe_items {
        writeln!(
            out,
            "PIPE,{},{},,Sch {},{},{:.3},m,{:.3},{:.3}",
            csv_cell(&format!("Seamless/Welded Pipe DN {}", p.dn)),
            p.dn,
            csv_cell(&p.schedule),
            csv_cell(&p.material_name),
            p.total_length_m,
            p.unit_mass_kg_m,
            p.total_mass_kg
        )
        .unwrap();
    }

    for f in &report.fittings {
        let sec = f.secondary_dn.map(|d| d.to_string()).unwrap_or_default();
        writeln!(
            out,
            "FITTING,{},{},{},Sch {},{},{},ea,{:.3},{:.3}",
            csv_cell(&f.description),
            f.primary_dn,
            sec,
            csv_cell(&f.schedule),
            csv_cell(&f.material_name),
            f.count,
            f.unit_mass_kg,
            f.total_mass_kg
        )
        .unwrap();
    }

    for vp in &report.valves_and_pumps {
        let unit_m = if vp.count > 0 {
            vp.total_mass_kg / vp.count as f64
        } else {
            0.0
        };
        writeln!(
            out,
            "{},{},{},,Sch {},,{},ea,{:.3},{:.3}",
            match vp.kind {
                ValvePumpKind::FlangeSpan | ValvePumpKind::InlineSpan => "COMPONENT_SPAN",
                _ => "VALVE_PUMP",
            },
            csv_cell(vp.kind.label()),
            vp.dn,
            csv_cell(&vp.schedule),
            vp.count,
            unit_m,
            vp.total_mass_kg
        )
        .unwrap();
    }

    for s in &report.supports {
        writeln!(
            out,
            "SUPPORT,{},,,,,{},ea,,",
            csv_cell(s.category.label()),
            s.count
        )
        .unwrap();
    }

    for ins in &report.insulation {
        writeln!(
            out,
            "INSULATION,{},,,,,{:.4},m3,{:.1},{:.3}",
            csv_cell(&format!(
                "Pipe Insulation {:.1} mm ({:.0} kg/m3)",
                ins.thickness_mm, ins.density_kg_m3
            )),
            ins.volume_m3,
            ins.density_kg_m3,
            ins.total_mass_kg
        )
        .unwrap();
    }

    writeln!(
        out,
        "TOTAL,Total Pipe Length,,,,,{:.3},m,,",
        report.total_pipe_length_m
    )
    .unwrap();
    writeln!(
        out,
        "TOTAL,Total Steel & Equipment Mass,,,,,,,,{:.3}",
        report.total_steel_mass_kg
    )
    .unwrap();
    writeln!(
        out,
        "TOTAL,Total Insulation Mass,,,,,,,,{:.3}",
        report.total_insulation_mass_kg
    )
    .unwrap();

    out
}

/// Render a [`BomReport`] as a GitHub-Flavored Markdown engineering MTO schedule.
pub fn render_bom_markdown(report: &BomReport) -> String {
    let mut md = String::with_capacity(2560);
    writeln!(
        md,
        "# Bill of Materials / MTO Schedule — {}",
        report.network_name
    )
    .unwrap();
    writeln!(md).unwrap();

    writeln!(md, "## 1. Straight Pipe Runs").unwrap();
    writeln!(
        md,
        "| DN | Schedule | Material | OD (mm) | Wall (mm) | Length (m) | Unit Mass (kg/m) | Total Mass (kg) |"
    )
    .unwrap();
    writeln!(
        md,
        "|---:|:---|:---|---:|---:|---:|---:|---:|"
    )
    .unwrap();
    if report.pipe_items.is_empty() {
        writeln!(md, "| — | — | — | — | — | 0.00 | — | 0.00 |").unwrap();
    } else {
        for p in &report.pipe_items {
            writeln!(
                md,
                "| DN {} | Sch {} | {} | {:.1} | {:.2} | {:.2} | {:.2} | {:.2} |",
                p.dn,
                p.schedule,
                p.material_name,
                p.od_mm,
                p.wall_mm,
                p.total_length_m,
                p.unit_mass_kg_m,
                p.total_mass_kg
            )
            .unwrap();
        }
    }
    writeln!(md).unwrap();

    writeln!(md, "## 2. Butt-Weld Pipe Fittings").unwrap();
    writeln!(
        md,
        "| Fitting Type | Size | Schedule | Material | Qty | Unit Mass (kg) | Total Mass (kg) |"
    )
    .unwrap();
    writeln!(md, "|:---|:---|:---|:---|---:|---:|---:|").unwrap();
    if report.fittings.is_empty() {
        writeln!(md, "| None | — | — | — | 0 | 0.00 | 0.00 |").unwrap();
    } else {
        for f in &report.fittings {
            let size_str = match f.secondary_dn {
                Some(sec) if sec != f.primary_dn => format!("DN {} x DN {}", f.primary_dn, sec),
                _ => format!("DN {}", f.primary_dn),
            };
            writeln!(
                md,
                "| {} | {} | Sch {} | {} | {} | {:.2} | {:.2} |",
                f.description,
                size_str,
                f.schedule,
                f.material_name,
                f.count,
                f.unit_mass_kg,
                f.total_mass_kg
            )
            .unwrap();
        }
    }
    writeln!(md).unwrap();

    writeln!(md, "## 3. Valves & Rotating Equipment and Inline Components").unwrap();
    writeln!(
        md,
        "| Equipment | DN | Schedule | Qty | Total Mass (kg) |"
    )
    .unwrap();
    writeln!(md, "|:---|---:|:---|---:|---:|").unwrap();
    if report.valves_and_pumps.is_empty() {
        writeln!(md, "| None | — | — | 0 | 0.00 |").unwrap();
    } else {
        for vp in &report.valves_and_pumps {
            writeln!(
                md,
                "| {} | DN {} | Sch {} | {} | {:.2} |",
                vp.kind.label(),
                vp.dn,
                vp.schedule,
                vp.count,
                vp.total_mass_kg
            )
            .unwrap();
        }
    }
    writeln!(md).unwrap();

    writeln!(md, "## 4. Structural Pipe Supports").unwrap();
    writeln!(md, "| Support Category | Qty |").unwrap();
    writeln!(md, "|:---|---:|").unwrap();
    if report.supports.is_empty() {
        writeln!(md, "| None | 0 |").unwrap();
    } else {
        for s in &report.supports {
            writeln!(md, "| {} | {} |", s.category.label(), s.count).unwrap();
        }
    }
    writeln!(md).unwrap();

    writeln!(md, "## 5. Thermal Insulation").unwrap();
    writeln!(
        md,
        "| Thickness (mm) | Density (kg/m3) | Insulated Length (m) | Volume (m3) | Total Mass (kg) |"
    )
    .unwrap();
    writeln!(md, "|---:|---:|---:|---:|---:|").unwrap();
    if report.insulation.is_empty() {
        writeln!(md, "| — | — | 0.00 | 0.000 | 0.00 |").unwrap();
    } else {
        for ins in &report.insulation {
            writeln!(
                md,
                "| {:.1} | {:.0} | {:.2} | {:.4} | {:.2} |",
                ins.thickness_mm,
                ins.density_kg_m3,
                ins.total_length_m,
                ins.volume_m3,
                ins.total_mass_kg
            )
            .unwrap();
        }
    }
    writeln!(md).unwrap();

    writeln!(md, "## 6. Summary Totals").unwrap();
    writeln!(md, "- **Total Pipe Length:** {:.2} m", report.total_pipe_length_m).unwrap();
    writeln!(
        md,
        "- **Total Steel & Equipment Mass:** {:.2} kg",
        report.total_steel_mass_kg
    )
    .unwrap();
    writeln!(
        md,
        "- **Total Insulation Mass:** {:.2} kg",
        report.total_insulation_mass_kg
    )
    .unwrap();

    md
}

#[cfg(test)]
mod tests {
    use super::*;
    use piping_ir::{Fluid, HydraulicNodeKind, OperatingCondition, PipingNode, PumpCurve};

    fn mto_test_network() -> PipingNetwork {
        let mut materials = BTreeMap::new();
        materials.insert("a106".to_string(), MaterialSpec::a106_gr_b());

        // Main header (DN 200 Sch 40):
        // N1(0,0,0) --[10m]--> N2(10,0,0)[Reducing Tee] --[8m, 90° Elbow at N3]--> N3(18,0,0) --[6m]--> N4(18,0,6)[45° Elbow] --[5m]--> N5(18, 3.535534, 9.535534)
        // Branch from N2(10,0,0):
        // N2(10,0,0) --[4m, DN 150]--> N6(10,4,0)[Reducer 150x100] --[3m, DN 100]--> N7(10,7,0) --[Valve DN 100]--> N8(10,7.5,0) --[Pump DN 100]--> N9(10,8.5,0)
        PipingNetwork {
            version: 1,
            name: "MTO-HEADER-01".to_string(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials,
            conditions: vec![OperatingCondition {
                id: "OPE1".to_string(),
                name: "Normal".to_string(),
                temperature_c: 140.0,
                pressure_pa: 1_000_000.0,
                cycles: 7_000,
            }],
            nodes: vec![
                PipingNode {
                    id: 1,
                    name: None,
                    position: [0.0, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Reservoir { total_head_m: 30.0 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 2,
                    name: None,
                    position: [10.0, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Rest { friction: 0.3 },
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 3,
                    name: None,
                    position: [18.0, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Free,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 4,
                    name: None,
                    position: [18.0, 0.0, 6.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Free,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 5,
                    name: None,
                    position: [18.0, 3.535_533_9, 9.535_533_9],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.02 },
                    support: SupportKind::Spring { rate_kn_m: 150.0, cold_load_kn: None },
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 6,
                    name: None,
                    position: [10.0, 4.0, 0.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Guide {
                        clearance_m: 0.0,
                        friction: 0.3,
                    },
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 7,
                    name: None,
                    position: [10.0, 7.0, 0.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::LineStop {
                        clearance_m: 0.0,
                        friction: 0.0,
                    },
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 8,
                    name: None,
                    position: [10.0, 7.5, 0.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Free,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 9,
                    name: None,
                    position: [10.0, 8.5, 0.0],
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
                        bend_radius_m: Some(0.32865),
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
                        bend_radius_m: Some(0.32865),
                        insulation_thickness_m: 0.05,
                        insulation_density_kg_m3: 130.0,
                    },
                    material: "a106".to_string(),
                },
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 4,
                    name: None,
                    from: 4,
                    to: 5,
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
                    id: 5,
                    name: None,
                    from: 2,
                    to: 6,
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
                    id: 6,
                    name: None,
                    from: 6,
                    to: 7,
                    kind: EdgeKind::Pipe {
                        dn: 100,
                        schedule: "40".to_string(),
                        roughness_m: 4.5e-5,
                        minor_loss_k: 0.0,
                        bend_radius_m: None,
                        insulation_thickness_m: 0.0,
                        insulation_density_kg_m3: 0.0,
                    },
                    material: "a106".to_string(),
                },
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 7,
                    name: Some("V-100".to_string()),
                    from: 7,
                    to: 8,
                    kind: EdgeKind::Valve {
                        dn: 100,
                        schedule: "40".to_string(),
                        minor_loss_k: 0.2,
                        open: true,
                        mass_kg: 32.0,
                        control: None,
                    },
                    material: "a106".to_string(),
                },
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 8,
                    name: Some("P-100".to_string()),
                    from: 8,
                    to: 9,
                    kind: EdgeKind::Pump {
                        curve: PumpCurve {
                            shutoff_head_m: 40.0,
                            design_flow_m3_s: 0.02,
                            design_head_m: 30.0,
                            npsh_required_m: 2.5,
                        },
                        dn: 100,
                        schedule: "40".to_string(),
                        suction_dn: None,
                        discharge_dn: None,
                    },
                    material: "a106".to_string(),
                },
            ],
            stress_data: Default::default(),
            obstacles: vec![],
        }
    }

    #[test]
    fn grouped_bends_sum_individual_arc_masses_regardless_of_radius_order() {
        let mut net = mto_test_network();
        // Both bends turn 90 degrees, with different radii in the same DN group.
        net.nodes[4].position = [18., 5., 6.];
        let mut totals = Vec::new();
        for radii in [[0.3, 0.6], [0.6, 0.3]] {
            for (edge, r) in net.edges[1..3].iter_mut().zip(radii) {
                let EdgeKind::Pipe { bend_radius_m, .. } = &mut edge.kind else {
                    panic!("expected two pipe bends");
                };
                *bend_radius_m = Some(r);
            }
            let bom = generate_bom(&net);
            let group = bom
                .fittings
                .iter()
                .find(|f| f.category == FittingCategory::Elbow90Lr)
                .unwrap();
            let expected = 0.9 * PI / 2. * lookup_pipe(200, "40").unwrap().metal_mass_kg_per_m;
            assert_eq!(group.count, 2);
            assert!((group.total_mass_kg - expected).abs() < 1e-6);
            assert!((group.unit_mass_kg - expected / 2.).abs() < 1e-6);
            totals.push(bom.total_steel_mass_kg);
        }
        assert_eq!(totals[0], totals[1]);
    }

    #[test]
    fn imported_rigid_links_contribute_no_pipe_insulation_or_inferred_fittings() {
        let mut net = mto_test_network();
        if let EdgeKind::Pipe { dn, .. } = &mut net.edges[1].kind {
            *dn = 250;
        }
        let mut without = net.clone();
        without.edges.remove(1);
        let expected = render_bom_csv(&generate_bom(&without));
        assert_ne!(render_bom_csv(&generate_bom(&net)), expected);
        for mass in [0., 40.] {
            let section = serde_json::from_value(serde_json::json!({
                "odM": 0.273, "wallM": 0.00927, "fluidDensityKgM3": 0., "rigidMassKg": mass
            })).unwrap();
            net.stress_data.sections.insert(2, section);
            assert_eq!(render_bom_csv(&generate_bom(&net)), expected);
        }
    }

    #[test]
    fn generate_bom_aggregates_pipes_fittings_valves_supports_and_insulation() {
        let net = mto_test_network();
        let bom = generate_bom(&net);

        // Pipe lengths: DN 200 = 10 + 8 + 6 + 5 = 29 m; DN 150 = 4 m; DN 100 = 3 m => 36 m total
        assert_eq!(bom.pipe_items.len(), 3);
        assert!((bom.total_pipe_length_m - 36.0).abs() < 1e-4);

        let dn200 = bom.pipe_items.iter().find(|p| p.dn == 200).unwrap();
        let cat200 = lookup_pipe(200, "40").unwrap();
        assert!((dn200.total_length_m - 29.0).abs() < 1e-4);
        assert!((dn200.unit_mass_kg_m - cat200.metal_mass_kg_per_m).abs() < 1e-4);
        assert!((dn200.total_mass_kg - 29.0 * cat200.metal_mass_kg_per_m).abs() < 1e-3);

        // Fittings: 1x 90° elbow (DN200), 1x 45° elbow (DN200), 1x Reducing Tee (200x150), 1x Reducer (150x100)
        assert_eq!(bom.fittings.len(), 4);
        assert!(bom.fittings.iter().any(|f| {
            f.category == FittingCategory::Elbow90Lr && f.primary_dn == 200 && f.count == 1
        }));
        assert!(bom.fittings.iter().any(|f| {
            f.category == FittingCategory::Elbow45Lr && f.primary_dn == 200 && f.count == 1
        }));
        assert!(bom.fittings.iter().any(|f| {
            f.category == FittingCategory::ReducingTee
                && f.primary_dn == 200
                && f.secondary_dn == Some(150)
                && f.count == 1
        }));
        assert!(bom.fittings.iter().any(|f| {
            f.category == FittingCategory::ConcentricReducer
                && f.primary_dn == 150
                && f.secondary_dn == Some(100)
                && f.count == 1
        }));

        // Valves & pumps: 1x Valve DN100 (32 kg), 1x Pump DN100
        assert_eq!(bom.valves_and_pumps.len(), 2);
        let v_item = bom
            .valves_and_pumps
            .iter()
            .find(|x| x.kind == ValvePumpKind::Valve)
            .unwrap();
        assert_eq!(v_item.count, 1);
        assert!((v_item.total_mass_kg - 32.0).abs() < 1e-6);

        // Supports: 2x Anchor, 1x Rest, 1x Guide, 1x LineStop, 1x Spring
        let sup_map: BTreeMap<_, _> = bom.supports.iter().map(|s| (s.category, s.count)).collect();
        assert_eq!(sup_map.get(&SupportCategory::Anchor), Some(&2));
        assert_eq!(sup_map.get(&SupportCategory::Rest), Some(&1));
        assert_eq!(sup_map.get(&SupportCategory::Guide), Some(&1));
        assert_eq!(sup_map.get(&SupportCategory::LineStop), Some(&1));
        assert_eq!(sup_map.get(&SupportCategory::Spring), Some(&1));

        // Insulation: 29 m (DN 200) + 4 m (DN 150) = 33 m of 50 mm, 130 kg/m3 mineral wool
        assert_eq!(bom.insulation.len(), 1);
        assert!((bom.insulation[0].thickness_mm - 50.0).abs() < 1e-6);
        assert!((bom.insulation[0].density_kg_m3 - 130.0).abs() < 1e-6);
        assert!((bom.insulation[0].total_length_m - 33.0).abs() < 1e-4);
        assert!(bom.total_insulation_mass_kg > 0.0);
        assert!(bom.total_steel_mass_kg > dn200.total_mass_kg + 32.0);
    }

    #[test]
    fn render_bom_csv_and_markdown_contain_all_sections_and_totals() {
        let net = mto_test_network();
        let bom = generate_bom(&net);

        let csv = render_bom_csv(&bom);
        assert!(csv.starts_with("Section,Description,PrimaryDN,SecondaryDN,Schedule,Material,Quantity,Unit,UnitMassKg,TotalMassKg\n"));
        assert!(csv.contains("PIPE,Seamless/Welded Pipe DN 200,200,,Sch 40,ASTM A106 Gr. B,29.000,m"));
        assert!(csv.contains("FITTING,90 deg LR Elbow,200,,Sch 40,ASTM A106 Gr. B,1,ea"));
        assert!(csv.contains("FITTING,Welding Reducing Tee,200,150,Sch 40,ASTM A106 Gr. B,1,ea"));
        assert!(csv.contains("FITTING,Concentric Reducer,150,100,Sch 40,ASTM A106 Gr. B,1,ea"));
        assert!(csv.contains("VALVE_PUMP,Valve,100,,Sch 40,,1,ea,32.000,32.000"));
        assert!(csv.contains("SUPPORT,Anchor,,,,,2,ea"));
        assert!(csv.contains("TOTAL,Total Pipe Length,,,,,36.000,m"));

        let md = render_bom_markdown(&bom);
        assert!(md.contains("# Bill of Materials / MTO Schedule — MTO-HEADER-01"));
        assert!(md.contains("## 1. Straight Pipe Runs"));
        assert!(md.contains("## 2. Butt-Weld Pipe Fittings"));
        assert!(md.contains("DN 200 x DN 150"));
        assert!(md.contains("DN 150 x DN 100"));
        assert!(md.contains("## 3. Valves & Rotating Equipment"));
        assert!(md.contains("## 4. Structural Pipe Supports"));
        assert!(md.contains("## 5. Thermal Insulation"));
        assert!(md.contains("**Total Pipe Length:** 36.00 m"));
    }
}
