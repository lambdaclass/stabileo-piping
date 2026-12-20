//! Optional 3D wall contact history. No beam motions or stresses are reused
//! as wall results. The only shared data are the model, sample grid and face IDs.
mod adaptive;
mod branch;
mod contact;
mod solid;
pub use adaptive::AdaptiveHistory;
mod element;
use super::{difference, OpeningStep, PressureCycle};
use element::{Assembly, Element};
use piping_ir::{EdgeKind, NodeId, PipingNetwork, SupportKind, Vec3 as Vector};
use serde::Serialize;
use std::f64::consts::PI;

const ORDER: usize = 6;
const MAX_ELEMENTS: usize = 192;
const MAX_AXIAL_ELEMENTS: usize = 320;
const EYE: [Vector; 3] = [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WallContactStudy {
    /// Each listed node joins three coincident ring centres by one rigid motion.
    pub rigid_tee_nodes: Vec<NodeId>,
    /// Ports with continuous bore and metal across the intersection.
    pub flexible_tee_nodes: Vec<NodeId>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub harmonic_order: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub solid_mesh: Option<SolidMesh>,
    pub elements: usize,
    pub steps: Vec<OpeningStep>,
    pub state_differences: usize,
    pub max_normal_difference_kn: f64,
    pub max_opening_difference_m: f64,
    /// Wall vs a fresh twice-as-fine pressure replay, across all seats.
    pub refinement: WallRefinement,
    pub adaptive: AdaptiveHistory,
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WallRefinement {
    pub steps_per_leg: usize,
    pub state_differences: usize,
    pub max_normal_difference_kn: f64,
    pub max_opening_difference_m: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SolidMesh {
    pub sectors: usize,
    pub layers: usize,
    pub nodes_per_brick: usize,
}

struct Seat {
    id: NodeId,
    gap: usize,
    mu: f64,
    kn: f64,
}
struct Section {
    ri: f64,
    ro: f64,
    e: f64,
    nu: f64,
    body: f64,
    cap_ratio: f64,
}
#[derive(Clone, Copy)]
struct Frame {
    p: Vector,
    a: Vector,
    b: Vector,
}
fn add(a: Vector, b: Vector) -> Vector {
    std::array::from_fn(|i| a[i] + b[i])
}
fn scale(a: Vector, s: f64) -> Vector {
    a.map(|x| x * s)
}
fn dot(a: Vector, b: Vector) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: Vector, b: Vector) -> Vector {
    std::array::from_fn(|i| a[(i + 1) % 3] * b[(i + 2) % 3] - a[(i + 2) % 3] * b[(i + 1) % 3])
}
fn rotate(v: Vector, axis: Vector, angle: f64) -> Vector {
    let (s, c) = angle.sin_cos();
    add(
        add(scale(v, c), scale(cross(axis, v), s)),
        scale(axis, dot(axis, v) * (1. - c)),
    )
}

enum Span {
    Straight {
        length: f64,
        tangent: Vector,
        start_refined: bool,
        end_refined: bool,
        seat: Option<usize>,
    },
    Bend {
        axis: Vector,
        radius: f64,
        angle: f64,
        tangent: Vector,
    },
}
impl Span {
    fn count(&self, ro: f64, axial: bool) -> usize {
        let spacing = if axial { ro / 8. } else { ro / 2. };
        let per_pi = if axial { 64. } else { 32. };
        match *self {
            Self::Straight { length, .. } => (length / spacing).ceil().max(4.) as usize,
            Self::Bend { angle, .. } => (angle * per_pi / PI).ceil().max(2.) as usize,
        }
    }
    fn elements(&self, ro: f64, axial: bool) -> usize {
        let n = self.count(ro, axial);
        match *self {
            Self::Straight {
                start_refined,
                end_refined,
                ..
            } => n.saturating_add(3 * (start_refined as usize + end_refined as usize)),
            _ => n,
        }
    }
}

struct Run {
    spans: Vec<Span>,
    end: NodeId,
    joint: Option<Vec<branch::Wrench>>,
}
struct Model {
    origin: Vector,
    section: Section,
    runs: Vec<Run>,
    seats: Vec<Seat>,
    axial: bool,
    elements: usize,
}

impl Model {
    fn build(net: &PipingNetwork, base: &PressureCycle) -> Result<Self, String> {
        let invalid = "Wall contact needs uniform bare pipes from one end anchor and one to eight vertical rests";
        let contacts = &base.steps[0].contacts;
        if net.edges.len() + 1 != net.nodes.len() {
            return Err("Wall contact needs a single connected tree without loops".into());
        }
        if net.edges.len() > 24 {
            return Err("Wall contact supports at most 24 pipe runs".into());
        }
        if !(1..=8).contains(&contacts.len()) || contacts.iter().any(|c| c.normal != EYE[2]) {
            return Err(invalid.into());
        }
        if !net.stress_data.is_empty()
            || net.fluid.property_model.is_some()
            || net
                .nodes
                .iter()
                .any(|n| n.imposed_displacement_m.is_some() || n.external_load_kn.is_some())
            || net
                .conditions
                .iter()
                .filter(|c| c.id == base.from_condition || c.id == base.to_condition)
                .any(|c| c.temperature_c != net.install_temperature_c)
        {
            return Err("Wall contact requires installation temperature, constant density and no stress overrides, imposed motions or nodal loads".into());
        }
        let anchor = net
            .nodes
            .iter()
            .find(|n| matches!(n.support, SupportKind::Anchor))
            .ok_or(invalid)?;
        let paths = branch::paths(net, anchor.id)?;
        let branched = paths.len() > 1;
        let mut dims = None;
        let first = net.edges.first().ok_or(invalid)?;
        let material = net.materials.get(&first.material).ok_or(invalid)?;
        for edge in &net.edges {
            if edge.material != first.material {
                return Err(invalid.into());
            }
            let EdgeKind::Pipe {
                dn,
                ref schedule,
                bend_radius_m,
                insulation_thickness_m,
                ..
            } = edge.kind
            else {
                return Err(invalid.into());
            };
            let dim = piping_ir::lookup_pipe(dn, schedule)
                .ok_or("Wall contact requires catalog pipe dimensions")?;
            if dims.replace(dim).is_some_and(|old| old != dim) || insulation_thickness_m != 0. {
                return Err("Wall contact requires one bare pipe section".into());
            }
            if bend_radius_m.is_some_and(|r| !r.is_finite() || r < 0.) {
                return Err(invalid.into());
            }
            if branched && bend_radius_m.is_some_and(|r| r > 0.) {
                return Err(
                    "Branched wall contact currently requires straight runs between tees".into(),
                );
            }
        }
        let dim = dims.ok_or(invalid)?;
        let e = material.e_ambient() * 1000.;
        let cap_ratio = dim.area_bore_m2 / dim.area_metal_m2;
        let body = 9.80665e-3 * (material.density_kg_m3 + net.fluid.density_kg_m3 * cap_ratio);
        let section = Section {
            ri: dim.id_m / 2.,
            ro: dim.od_m / 2.,
            e,
            nu: material.nu,
            body,
            cap_ratio,
        };
        if !(e > 0.
            && e.is_finite()
            && body.is_finite()
            && body > 0.
            && (0.0..0.5).contains(&section.nu))
        {
            return Err("Invalid wall material".into());
        }
        let mut runs = Vec::new();
        let mut seats = Vec::new();
        let mut distances = Vec::new();
        for path in paths {
            let mut nodes = vec![net.node(path[0].from).ok_or(invalid)?];
            let mut tangents = Vec::new();
            let mut lengths = Vec::new();
            let mut radii = Vec::new();
            for edge in path {
                let EdgeKind::Pipe { bend_radius_m, .. } = edge.kind else {
                    unreachable!()
                };
                let next = net.node(edge.to).ok_or(invalid)?;
                let v = difference(next.position, nodes.last().unwrap().position);
                let len = dot(v, v).sqrt();
                if !len.is_finite() || len <= 1e-6 {
                    return Err(invalid.into());
                }
                lengths.push(len);
                tangents.push(scale(v, 1. / len));
                radii.push(bend_radius_m.unwrap_or(0.));
                nodes.push(next);
            }
            let mut spans = Vec::new();
            let tip = nodes.last().unwrap().id;
            let mut distance = 0.;
            let mut cut = 0.;
            for (i, &tangent) in tangents.iter().enumerate() {
                let node = nodes[i + 1];
                let seat = match node.support {
                    SupportKind::Free => None,
                    SupportKind::Rest { friction } => {
                        let c = contacts
                            .iter()
                            .find(|c| c.node_id == node.id)
                            .ok_or(invalid)?;
                        seats.push(Seat {
                            id: node.id,
                            gap: c.gap_id,
                            mu: friction,
                            kn: 0.,
                        });
                        Some(seats.len() - 1)
                    }
                    _ => return Err(invalid.into()),
                };
                let radius = radii[i];
                let mut turn = None;
                let mut trim = 0.;
                if let Some(&next) = tangents.get(i + 1) {
                    let normal = cross(tangent, next);
                    let sin = dot(normal, normal).sqrt();
                    let angle = sin.atan2(dot(tangent, next));
                    if angle > 1e-9 {
                        if !(radius > section.ro && seat.is_none() && sin > 1e-6) {
                            return Err(invalid.into());
                        }
                        trim = radius * (angle / 2.).tan();
                        turn = Some(Span::Bend {
                            axis: scale(normal, 1. / sin),
                            radius,
                            angle,
                            tangent,
                        });
                    }
                }
                if radius > 0. && turn.is_none() {
                    return Err(invalid.into());
                }
                let length = lengths[i] - cut - trim;
                if length <= 1e-6 {
                    return Err("Overlapping wall bend tangents".into());
                }
                spans.push(Span::Straight {
                    length,
                    tangent,
                    start_refined: i == 0 || !matches!(nodes[i].support, SupportKind::Free),
                    end_refined: seat.is_some()
                        || (node.id == tip && net.edges.iter().any(|e| e.from == tip)),
                    seat,
                });
                distance += length;
                if seat.is_some() {
                    distances.push(distance)
                }
                if let Some(Span::Bend { angle, .. }) = turn {
                    distance += angle * radius
                }
                spans.extend(turn);
                cut = trim;
            }
            runs.push(Run {
                spans,
                end: tip,
                joint: None,
            });
        }
        if seats.len() != contacts.len() {
            return Err(invalid.into());
        }
        if branched {
            branch::couple(
                net,
                &mut runs,
                &mut seats,
                section.body * dim.area_metal_m2,
                e * dim.moment_of_inertia_m4,
            );
        } else {
            // Use the closest neighbouring support along the pipe, counting the anchor.
            for (i, s) in seats.iter_mut().enumerate() {
                let left = distances[i] - if i == 0 { 0. } else { distances[i - 1] };
                let length = distances
                    .get(i + 1)
                    .map_or(left, |r| left.min(r - distances[i]));
                s.kn = (3e4 * e * dim.moment_of_inertia_m4 / length.max(0.25).powi(3))
                    .clamp(1e4, 1e10);
            }
        }
        // A rest on an inclined run couples normal load to axial strain.
        // Resolve the entire load path more finely in this case.
        let axial = runs.iter().flat_map(|r| &r.spans).any(
            |span| matches!(span, Span::Straight{seat:Some(_),tangent,..} if tangent[2].abs()>1e-9),
        );
        let elements = runs
            .iter()
            .flat_map(|r| &r.spans)
            .try_fold(0usize, |n, s| n.checked_add(s.elements(section.ro, axial)))
            .unwrap_or(usize::MAX);
        Ok(Self {
            origin: anchor.position,
            section,
            runs,
            seats,
            axial,
            elements,
        })
    }

    fn elastic(&self) -> Result<Vec<Vec<f64>>, String> {
        // Only this path allocates the harmonic mesh. Flexible junctions
        // use the independent solid brick budget during mesh generation.
        let max_elements = if self.axial {
            MAX_AXIAL_ELEMENTS
        } else {
            MAX_ELEMENTS
        };
        if self.elements > max_elements {
            return Err(format!("Wall mesh exceeds {max_elements} elements"));
        }
        let n = 3 * self.seats.len();
        let mut fields = vec![vec![0.; n + 2]; n];
        for run in &self.runs {
            self.accumulate_run(run, &mut fields)?;
        }
        element::check_work(&fields)?;
        Ok(fields)
    }

    fn accumulate_run(&self, run: &Run, fields: &mut [Vec<f64>]) -> Result<(), String> {
        let Span::Straight { tangent: t, .. } = run.spans[0] else {
            unreachable!()
        };
        let mut a = cross(if t[2].abs() < 0.9 { EYE[2] } else { EYE[1] }, t);
        a = scale(a, 1. / dot(a, a).sqrt());
        let mut b = cross(t, a);
        let mut assembly = Assembly::new(self.seats.len());
        for (k, span) in run.spans.iter().enumerate() {
            let n = span.count(self.section.ro, self.axial);
            match *span {
                Span::Straight {
                    length,
                    tangent,
                    start_refined,
                    end_refined,
                    seat,
                } => {
                    let mut pieces = Vec::new();
                    for j in 0..n {
                        if j == 0 && start_refined {
                            pieces.extend([8, 8, 4, 2])
                        } else if j == n - 1 && end_refined {
                            pieces.extend([2, 4, 8, 8])
                        } else {
                            pieces.push(1)
                        }
                    }
                    let mut cache = std::collections::HashMap::new();
                    for (j, &div) in pieces.iter().enumerate() {
                        let end = j + 1 == pieces.len();
                        let cap = end && k + 1 == run.spans.len();
                        let key = (div, cap);
                        if let std::collections::hash_map::Entry::Vacant(entry) = cache.entry(key) {
                            let dx = length / n as f64 / div as f64;
                            let frames = [0., 0.5, 1.].map(|q| Frame {
                                p: scale(tangent, q * dx),
                                a,
                                b,
                            });
                            entry.insert(Element::new(frames, &self.section, cap)?);
                        }
                        assembly.push(&cache[&key], EYE, if end { seat } else { None })?;
                    }
                }
                Span::Bend {
                    axis,
                    radius,
                    angle,
                    tangent,
                } => {
                    let inward = cross(axis, tangent);
                    let step = angle / n as f64;
                    let frames = [0., 0.5, 1.].map(|q| {
                        let phi = step * q;
                        let p = scale(
                            add(scale(tangent, phi.sin()), scale(inward, 1. - phi.cos())),
                            radius,
                        );
                        Frame {
                            p,
                            a: rotate(a, axis, phi),
                            b: rotate(b, axis, phi),
                        }
                    });
                    let element = Element::new(frames, &self.section, false)?;
                    for j in 0..n {
                        // Rows of the active rotation, not its columns.
                        let rot = EYE.map(|v| rotate(v, axis, -step * j as f64));
                        assembly.push(&element, rot, None)?;
                    }
                    a = rotate(a, axis, angle);
                    b = rotate(b, axis, angle);
                }
            }
        }
        if let Some(loads) = &run.joint {
            assembly.rigid_tip(&self.section, a, b, loads)?;
        } else {
            assembly.free_tip()?;
        }
        assembly.add_work(fields);
        Ok(())
    }
}

pub(super) fn solve(
    net: &PipingNetwork,
    base: &PressureCycle,
    tee_model: super::WallTeeModel,
) -> Result<WallContactStudy, String> {
    let model = Model::build(net, base)?;
    let tees: Vec<_> = model
        .runs
        .iter()
        .filter(|r| r.joint.is_some())
        .map(|r| r.end)
        .collect();
    let flexible = !tees.is_empty() && tee_model == super::WallTeeModel::Flexible;
    let (fields, elements) = if flexible {
        solid::solve(net, &model)?
    } else {
        (model.elastic()?, model.elements)
    };
    let (flexible_tee_nodes, rigid_tee_nodes) = if flexible {
        (tees, Vec::new())
    } else {
        (Vec::new(), tees)
    };
    let mut state = contact::Memory::new(model.seats.len());
    let mut refined = contact::Memory::new(model.seats.len());
    let mut result = WallContactStudy {
        adaptive: adaptive::Replay::new(&fields, &model.seats)
            .run(base.steps.iter().map(|s| s.pressure_pa))
            .map_err(|e| format!("Adaptive wall history: {e}"))?,
        rigid_tee_nodes,
        flexible_tee_nodes,
        solid_mesh: flexible.then_some(SolidMesh {
            sectors: solid::SECTORS,
            layers: solid::LAYERS,
            nodes_per_brick: 20,
        }),
        harmonic_order: (!flexible).then_some(ORDER),
        elements,
        steps: Vec::new(),
        refinement: WallRefinement {
            steps_per_leg: 2 * base.steps_per_leg,
            ..Default::default()
        },
        state_differences: 0,
        max_normal_difference_kn: 0.,
        max_opening_difference_m: 0.,
    };
    for (i, s) in base.steps.iter().enumerate() {
        let mut contacts = state
            .advance(&fields, &model.seats, s.pressure_pa / 1e6)
            .map_err(|e| format!("Wall step {i}: {e}"))?;
        // Two independent friction histories. Advance the finer path through
        // a midpoint before comparing at each common endpoint, even on return.
        if i > 0 {
            let mid = 0.5 * (base.steps[i - 1].pressure_pa + s.pressure_pa);
            refined
                .advance(&fields, &model.seats, mid / 1e6)
                .map_err(|e| format!("Wall refinement before step {i}: {e}"))?;
        }
        let fine = refined
            .advance(&fields, &model.seats, s.pressure_pa / 1e6)
            .map_err(|e| format!("Wall refinement at step {i}: {e}"))?;
        let check = &mut result.refinement;
        for (c, r) in contacts.iter().zip(fine) {
            check.state_differences += usize::from(c.state != r.state);
            check.max_normal_difference_kn = check
                .max_normal_difference_kn
                .max((c.normal_kn - r.normal_kn).abs());
            check.max_opening_difference_m = check
                .max_opening_difference_m
                .max((c.opening_m - r.opening_m).abs());
        }
        // Condensation uses pipe order. Public histories follow the beam face IDs.
        let adaptive = &mut result.adaptive.steps[i].contacts;
        if contacts.len() != s.contacts.len() {
            return Err("Wall contact count changed".into());
        }
        let position = |c: &super::PressureContact| {
            s.contacts
                .iter()
                .position(|r| r.node_id == c.node_id && r.gap_id == c.gap_id)
        };
        contacts.sort_by_key(position);
        adaptive.sort_by_key(position);
        for (c, r) in contacts.iter().zip(&s.contacts) {
            if c.node_id != r.node_id || c.gap_id != r.gap_id {
                return Err("Wall contact identity changed".into());
            }
            result.state_differences += usize::from(c.state != r.state);
            result.max_normal_difference_kn = result
                .max_normal_difference_kn
                .max((c.normal_kn - r.normal_kn).abs());
            result.max_opening_difference_m = result
                .max_opening_difference_m
                .max((c.opening_m - r.opening_m).abs());
        }
        result.steps.push(OpeningStep {
            pressure_pa: s.pressure_pa,
            contacts,
        });
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adaptive_path_against_4096_increments_on_identical_elastic_fields() {
        // Isolate integration error from changes in wall mesh and contact solver.
        for source in [
            include_str!("../../../../../docs/examples/pressure-bend.json"),
            include_str!("../../../../../docs/examples/pressure-three-rests.json"),
        ] {
            let input: serde_json::Value = serde_json::from_str(source).unwrap();
            let net = serde_json::from_value(input["network"].clone()).unwrap();
            let base = super::super::review_pressure_cycle(&net, "LOW", "HIGH", 16, 2).unwrap();
            let model = Model::build(&net, &base).unwrap();
            let fields = model.elastic().unwrap();
            let history = adaptive::Replay::new(&fields, &model.seats)
                .run(base.steps.iter().map(|s| s.pressure_pa))
                .unwrap();
            assert_eq!(history.steps.len(), 65);
            assert!(history.solves < 4 * 4096 + 1);
            assert!(history.subdivisions > 0);
            let mut dense = contact::Memory::new(model.seats.len());
            let mut max_n = 0_f64;
            for i in 0..=4 * 4096usize {
                let phase = (i % 8192).min(8192 - i % 8192) as f64 / 4096.;
                let exact = dense
                    .advance(&fields, &model.seats, 0.1 + 7.9 * phase)
                    .unwrap();
                if i % 256 != 0 {
                    continue;
                }
                for (c, r) in history.steps[i / 256].contacts.iter().zip(exact) {
                    assert_eq!(c.node_id, r.node_id);
                    assert_eq!(c.state, r.state);
                    max_n = max_n.max(1000. * (c.normal_kn - r.normal_kn).abs());
                }
            }
            eprintln!(
                "{} rests: max normal difference {max_n} N",
                model.seats.len()
            );
            assert!(max_n < 1.);
        }
    }
}
