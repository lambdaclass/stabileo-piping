//! CAESAR II neutral-file writer. Targets the v14 layout (also documented in v15.1).

mod geometry;

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write;

use piping_ir::{
    lookup_pipe, units::GRAVITY, BranchType, EdgeKind, HydraulicNodeKind, MaterialGrade, NodeId,
    OperatingCondition, PipeJoint, PipingNetwork, PipingNode, StressEdgeCase, SupportKind,
};
use serde::{Deserialize, Serialize};

use crate::{axis_of, cii::CNODE_COINCIDENCE_M, norm3, sub3};
use geometry::{Element, ExportGeometry};

const SLOTS: usize = 9;
const FREE_DOF: f64 = 9999.99;
const MM_PER_M: f64 = 1000.0;
const STIFFNESS_N_CM_PER_KN_M: f64 = 1.75127 / 0.17512683;
const STIFFNESS_NM_DEG_PER_KNM_RAD: f64 =
    1000.0 * (0.112985 / 0.1129848) * (std::f64::consts::PI / 180.0);
const RIGID_STIFFNESS: f64 = 1.0e12;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct CiiExportOptions {
    /// Default corrosion allowance for elements without an as-entered allowance.
    pub corrosion_allowance_m: f64,
    /// CAESAR material database numbers keyed by Stabileo material ID.
    /// A106 Grade B and A53 Grade B have verified CAESAR IDs. Other
    /// unmapped materials use (1) LOW CARBON with their explicit properties.
    pub material_ids: BTreeMap<String, u16>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiiExport {
    pub cii: String,
    pub line_count: usize,
    pub byte_length: usize,
    pub warnings: Vec<String>,
}

type Restraint = [f64; 9];
type Vectors = (NodeId, [[f64; 6]; SLOTS]);

#[derive(Default)]
struct NodalData {
    restraints: Vec<Restraint>,
    displacement: Option<Vectors>,
    force: Option<Vectors>,
    sifs: Vec<(NodeId, u8)>,
}

struct Hanger {
    node: NodeId,
    rate: f64,
    preload: f64,
}

#[derive(Default)]
struct Auxiliary {
    bends: Vec<[f64; 14]>,
    rigids: Vec<[f64; 2]>,
    restraints: Vec<Vec<Restraint>>,
    displacements: Vec<Vec<Vectors>>,
    forces: Vec<Vec<Vectors>>,
    allowables: Vec<[f64; 168]>,
    intersections: Vec<Vec<(NodeId, u8)>>,
    reducers: Vec<[f64; 2]>,
}

struct Output {
    text: String,
    // Field overflow and non-finite values cannot be encoded as neutral-file numbers.
    invalid: bool,
}

impl Output {
    fn new() -> Self {
        Self {
            text: String::new(),
            invalid: false,
        }
    }

    fn section(&mut self, name: &str) {
        writeln!(self.text, "#$ {name}\r").unwrap();
    }

    fn reals(&mut self, fields: &[f64]) {
        self.text.push_str("  ");
        for &value in fields {
            self.real(value);
        }
        self.text.push_str("\r\n");
    }

    fn real(&mut self, value: f64) {
        let (mantissa, exponent) = format!("{value:.6E}")
            .split_once('E')
            .map(|(m, e)| (m.to_owned(), e.parse::<i32>().unwrap()))
            .unwrap_or_default();
        if !value.is_finite() || exponent.abs() > 99 {
            self.invalid = true;
        }
        let mut field = format!("{mantissa}E{exponent:+03}");
        // G13.6 input accepts an explicit decimal point. Use the room in
        // the field when E13.6 would round geometry or a material property.
        if value.is_finite()
            && (-4..=10).contains(&exponent)
            && (field.parse::<f64>().unwrap() - value).abs() > 2e-15 * value.abs()
        {
            let whole = (exponent + 1).max(1) as usize + usize::from(value.is_sign_negative());
            let precision = 13 - whole - 1;
            let fixed = format!("{value:.precision$}");
            if precision > 0 && fixed.len() <= 13 {
                field = fixed;
            }
        }
        write!(self.text, "{field:>13}").unwrap();
    }

    fn integers(&mut self, fields: &[usize]) {
        self.text.push_str("  ");
        for value in fields {
            self.integer(*value);
        }
        self.text.push_str("\r\n");
    }

    fn integer(&mut self, value: usize) {
        self.invalid |= value as u64 >= 10_000_000_000_000;
        write!(self.text, "{value:>13}").unwrap();
    }

    fn tag(&mut self, value: &str) {
        write!(self.text, "       {:>5} ", value.len()).unwrap();
        self.text.push_str(value);
        self.text.push_str("\r\n");
    }

    fn coord(&mut self, node: NodeId, position: [f64; 3]) {
        self.text.push_str("  ");
        self.integer(node);
        for v in position {
            let field = format!("{:.4}", v * MM_PER_M);
            self.invalid |= !v.is_finite() || field.len() > 13;
            write!(self.text, "{field:>13}").unwrap();
        }
        self.text.push_str("\r\n");
    }
}

fn ascii(value: &str, limit: usize) -> String {
    value
        .chars()
        .take(limit)
        .map(|c| {
            if c.is_ascii_graphic() || c == ' ' {
                c
            } else {
                '?'
            }
        })
        .collect()
}

fn append<T>(records: &mut Vec<T>, record: T) -> usize {
    records.push(record);
    records.len()
}

fn conditions<'a>(
    net: &'a PipingNetwork,
    warnings: &mut BTreeSet<String>,
) -> [Option<&'a OperatingCondition>; SLOTS] {
    let mut slots = [None; SLOTS];
    let inferred_slot = |condition: &OperatingCondition| {
        condition
            .id
            .strip_prefix("OPE")
            .and_then(|i| i.parse::<usize>().ok())
            .filter(|i| (1..=SLOTS).contains(i))
            .map(|i| i - 1)
    };
    for c in &net.conditions {
        if let Some(i) = inferred_slot(c).filter(|&i| slots[i].is_none()) {
            slots[i] = Some(c);
        }
    }
    for c in &net.conditions {
        if slots.iter().flatten().any(|old| std::ptr::eq(*old, c)) {
            continue;
        }
        if let Some(slot) = slots.iter_mut().find(|s| s.is_none()) {
            *slot = Some(c);
        } else {
            warnings.insert(format!(
                "Condition {} exceeds the nine CAESAR operating slots.",
                c.id
            ));
        }
    }
    for (i, c) in slots.iter().enumerate() {
        if let Some(c) = c {
            if c.id != format!("OPE{}", i + 1) || c.name != format!("Operating {}", i + 1) {
                warnings.insert(format!(
                    "Condition {} exported as T{}/P{}/D{}/F{}.",
                    c.id,
                    i + 1,
                    i + 1,
                    i + 1,
                    i + 1
                ));
            }
            if c.cycles != 7_000 {
                warnings.insert(format!(
                    "Condition {} cycle count is unavailable in the neutral operating slots.",
                    c.id
                ));
            }
        }
    }
    slots
}

fn edge_case(net: &PipingNetwork, element: &Element<'_>, c: &OperatingCondition) -> StressEdgeCase {
    net.stress_data
        .cases
        .get(&c.id)
        .and_then(|case| case.edges.get(&element.edge.id))
        .copied()
        .unwrap_or(StressEdgeCase {
            temperature_c: c.temperature_c,
            pressure_pa: c.pressure_pa,
            thermal_strain: None,
        })
}

fn restraint(
    node: NodeId,
    code: u8,
    stiffness: f64,
    gap: f64,
    friction: f64,
    direction: [f64; 3],
) -> Restraint {
    [
        node as f64,
        code as f64,
        stiffness,
        gap * MM_PER_M,
        friction,
        0.0,
        direction[0],
        direction[1],
        direction[2],
    ]
}

fn nodal_data(
    net: &PipingNetwork,
    n: &PipingNode,
    id: NodeId,
    axis: [f64; 3],
    slots: &[Option<&OperatingCondition>; SLOTS],
    hangers: &mut Vec<Hanger>,
    warnings: &mut BTreeSet<String>,
) -> NodalData {
    let mut data = NodalData::default();
    let cases = slots.map(|slot| slot.and_then(|c| net.stress_data.cases.get(&c.id)));
    let mut displacements = [[FREE_DOF; 6]; SLOTS];
    let mut forces = [[0.0; 6]; SLOTS];
    let mut prescribed = [false; 6];
    for (i, c) in cases
        .into_iter()
        .enumerate()
        .filter(|(i, _)| slots[*i].is_some())
    {
        let movement = c.and_then(|c| c.movement(n.id)).or_else(|| {
            let imposed = n.imposed_displacement_m?;
            let supported = match n.support {
                SupportKind::Anchor => [true; 3],
                SupportKind::Rest { .. } => [false, false, true],
                _ => [false; 3],
            };
            Some(std::array::from_fn(|j| {
                (j < 3 && supported[j]).then(|| imposed[j])
            }))
        });
        if let Some(movement) = movement {
            for (j, value) in movement
                .into_iter()
                .enumerate()
                .filter_map(|(j, v)| v.map(|v| (j, v)))
            {
                let value = if j < 3 {
                    value * MM_PER_M
                } else {
                    value.to_degrees()
                };
                if (value - FREE_DOF).abs() < 0.01 {
                    warnings.insert(format!(
                        "Node {} movement collides with CAESAR's free-DOF value.",
                        n.id
                    ));
                    continue;
                }
                prescribed[j] = true;
                displacements[i][j] = value;
            }
        }
        let operating = c
            .and_then(|c| c.loads.get(&n.id))
            .copied()
            .unwrap_or([0.0; 6]);
        let all_cases = n.external_load_kn.unwrap_or([0.0; 6]);
        forces[i] = std::array::from_fn(|j| (operating[j] + all_cases[j]) * 1000.0);
    }
    if n.external_load_kn.is_some_and(|v| v != [0.0; 6]) {
        warnings.insert("Permanent nodal loads were included in F vectors. Include them in the CAESAR sustained load case as needed.".into());
    }
    if n.imposed_displacement_m.is_some()
        && !matches!(n.support, SupportKind::Anchor | SupportKind::Rest { .. })
    {
        warnings.insert(format!(
            "Node {} has an imposed displacement outside a supported CAESAR displacement mapping.",
            n.id
        ));
    }
    if prescribed.iter().any(|&b| b) {
        if matches!(
            n.support,
            SupportKind::Guide { .. }
                | SupportKind::LineStop { .. }
                | SupportKind::Spring { .. }
                | SupportKind::Rest { .. }
        ) {
            warnings.insert(format!("Node {} has both prescribed movement and a contact restraint or hanger. Check their interaction in CAESAR.", n.id));
        }
        if displacements.iter().enumerate().any(|(i, row)| {
            slots[i].is_some()
                && row
                    .iter()
                    .enumerate()
                    .any(|(j, v)| prescribed[j] && *v == FREE_DOF)
        }) {
            warnings.insert(format!(
                "Node {} has case-dependent held DOFs. CAESAR holds omitted components at zero.",
                n.id
            ));
        }
        data.displacement = Some((id, displacements));
    }
    if forces.iter().any(|v| *v != [0.0; 6]) {
        data.force = Some((id, forces));
    }

    let mut add = |code, stiffness, gap, friction, dir| {
        data.restraints
            .push(restraint(id, code, stiffness, gap, friction, dir));
    };
    let along = axis_of(axis);
    let axial_stop = net.stress_data.guide_stops.get(&n.id).copied();
    match n.support {
        SupportKind::Free => {}
        SupportKind::Anchor if prescribed.iter().all(|&b| !b) => {
            add(1, RIGID_STIFFNESS, 0.0, 0.0, [0.0; 3]);
        }
        SupportKind::Anchor => {
            for (j, _) in prescribed.iter().enumerate().filter(|(_, held)| !**held) {
                add(2 + j as u8, RIGID_STIFFNESS, 0.0, 0.0, [0.0; 3]);
            }
        }
        SupportKind::Rest { friction } => add(15, RIGID_STIFFNESS, 0.0, friction, [0.0; 3]),
        SupportKind::Guide {
            clearance_m,
            friction,
        } => {
            add(8, RIGID_STIFFNESS, clearance_m, friction, [0.0; 3]);
            if along != Some(2) {
                add(15, RIGID_STIFFNESS, 0.0, friction, [0.0; 3]);
            }
            if let Some(gap) = axial_stop {
                add(9, RIGID_STIFFNESS, gap, friction, [0.0; 3]);
            }
        }
        SupportKind::LineStop {
            clearance_m,
            friction,
        } => {
            add(9, RIGID_STIFFNESS, clearance_m, friction, [0.0; 3]);
            add(15, RIGID_STIFFNESS, 0.0, friction, [0.0; 3]);
        }
        SupportKind::Spring {
            rate_kn_m,
            cold_load_kn,
        } => {
            if cold_load_kn.is_some_and(|v| v < 0.0) {
                warnings.insert(format!("Node {} has a negative hanger preload. CAESAR hanger preload is exported as zero.", n.id));
            }
            hangers.push(Hanger {
                node: id,
                rate: rate_kn_m * STIFFNESS_N_CM_PER_KN_M,
                preload: cold_load_kn.unwrap_or(0.0).max(0.0) * 1000.0,
            });
        }
        SupportKind::Flexible {
            k_trans_kn_m,
            k_rot_knm_rad,
        } => {
            let fixed = net
                .stress_data
                .fixed_dofs
                .get(&n.id)
                .copied()
                .unwrap_or([false; 6]);
            let one_way = net
                .stress_data
                .one_way_dofs
                .get(&n.id)
                .copied()
                .unwrap_or([0; 3]);
            for (j, k) in k_trans_kn_m.into_iter().chain(k_rot_knm_rad).enumerate() {
                if prescribed[j] || !(fixed[j] || k > 0.0) {
                    continue;
                }
                let code = match one_way.get(j).copied().unwrap_or(0) {
                    1 => 13 + j as u8,
                    -1 => 16 + j as u8,
                    _ => 2 + j as u8,
                };
                if one_way.get(j).is_some_and(|&sign| sign != 0) && !fixed[j] {
                    warnings.insert(format!("Node {} exports a one-way stop with finite stiffness. Stabileo's contact solver uses a local penalty stiffness for one-way stops.", n.id));
                }
                let stiffness = if fixed[j] {
                    RIGID_STIFFNESS
                } else if j < 3 {
                    k * STIFFNESS_N_CM_PER_KN_M
                } else {
                    k * STIFFNESS_NM_DEG_PER_KNM_RAD
                };
                if !fixed[j] && stiffness >= RIGID_STIFFNESS / 10.0 {
                    warnings.insert(format!(
                        "Node {} has a stiffness near or above CAESAR's rigid restraint limit.",
                        n.id
                    ));
                }
                add(code, stiffness, 0.0, 0.0, [0.0; 3]);
            }
        }
    }
    for s in net.stress_data.snubbers.get(&n.id).into_iter().flatten() {
        let len = crate::norm3(s.direction);
        if !len.is_finite()
            || len <= 1e-12
            || s.stiffness_kn_m.is_some_and(|k| !k.is_finite() || k <= 0.0)
        {
            warnings.insert(format!(
                "Node {} has an invalid snubber axis or stiffness. Snubber omitted.",
                n.id
            ));
            continue;
        }
        let (code, cosines) = match (0..3).find(|&j| s.direction[j].abs() == len) {
            Some(j) => (10 + j as u8, [0.0; 3]),
            None => (10, crate::mul3(s.direction, 1.0 / len)),
        };
        let stiffness = s
            .stiffness_kn_m
            .map_or(RIGID_STIFFNESS, |k| k * STIFFNESS_N_CM_PER_KN_M);
        add(code, stiffness, 0.0, 0.0, cosines);
    }
    // X2..RZ2 reuse the gap and friction columns for K2 and Fy in file units.
    // Never turn a missing threshold or a one-way stop into a two-slope model.
    if let Some(stops) = net.stress_data.bilinear_stops.get(&n.id) {
        for stop in stops {
            let j = stop.dof;
            let valid = j < 6
                && matches!(n.support, SupportKind::Flexible { .. })
                && stops.iter().filter(|s| s.dof == j).count() == 1
                && stop.yield_load.is_some_and(|fy| fy.is_finite() && fy > 0.0)
                && stop.second_stiffness.is_finite()
                && stop.second_stiffness > 0.0;
            let row = data
                .restraints
                .iter_mut()
                .find(|r| valid && r[1] == 2.0 + j as f64 && r[2] < RIGID_STIFFNESS / 10.0);
            if let Some(row) = row {
                row[1] = 36.0 + j as f64;
                row[3] = stop.second_stiffness
                    * if j < 3 {
                        STIFFNESS_N_CM_PER_KN_M
                    } else {
                        STIFFNESS_NM_DEG_PER_KNM_RAD
                    };
                row[4] = stop.yield_load.unwrap() * 1000.0;
                warnings.insert("Double-acting bilinear stops include K1, K2 and Fy. Check activation against the CAESAR cases. Stabileo uses K1 by default.".into());
            } else {
                warnings.insert(format!("Node {} DOF {j} omitted bilinear K2/Fy. Check for a unique two-way flexible axis, no imposed motion, and positive stiffness and yield values.", n.id));
            }
        }
    }
    if along.is_none()
        && matches!(
            n.support,
            SupportKind::Guide { .. } | SupportKind::LineStop { .. }
        )
    {
        warnings.insert(format!("Node {} uses a pipe-relative restraint on a skewed run. Our CII importer skips skewed GUI/LIM restraints.", n.id));
    }
    if let Some(branch) = net.stress_data.branches.get(&n.id) {
        data.sifs.push((
            id,
            match branch {
                BranchType::ReinforcedTee => 1,
                BranchType::FabricatedTee => 2,
                BranchType::WeldingTee => 3,
                BranchType::ContourInsert => 4,
                BranchType::WeldedOnFitting => 5,
                BranchType::ExtrudedOutlet => 6,
            },
        ));
    }
    if let Some(joint) = net.stress_data.joints.get(&n.id) {
        data.sifs.push((
            id,
            match joint {
                PipeJoint::Threaded => 11,
                PipeJoint::DoubleWeldedSlipOnFlange => 12,
                PipeJoint::LapJointFlange => 13,
            },
        ));
    }
    data
}

impl Auxiliary {
    fn write(&self, out: &mut Output) {
        out.section("AUX_DATA");
        out.section("BEND");
        for bend in &self.bends {
            for row in bend.chunks(6) {
                out.reals(row);
            }
        }
        out.section("RIGID");
        for rigid in &self.rigids {
            out.reals(rigid);
        }
        out.section("EXPJT");
        out.section("RESTRANT");
        for block in &self.restraints {
            for i in 0..6 {
                let restraint = block.get(i).copied().unwrap_or([0.0; 9]);
                out.reals(&restraint[..6]);
                out.reals(&restraint[6..]);
                out.tag("");
                out.tag("");
            }
        }
        for (name, blocks, missing) in [
            ("DISPLMNT", &self.displacements, FREE_DOF),
            ("FORCMNT", &self.forces, 0.0),
        ] {
            out.section(name);
            for block in blocks {
                for i in 0..2 {
                    let (node, vectors) =
                        block.get(i).copied().unwrap_or((0, [[missing; 6]; SLOTS]));
                    out.reals(&[node as f64]);
                    for row in &vectors {
                        out.reals(row);
                    }
                }
            }
        }
        for name in ["UNIFORM", "WIND", "OFFSETS", "ALLOWBLS"] {
            out.section(name);
        }
        for allowable in &self.allowables {
            for row in allowable.chunks(6) {
                out.reals(row);
            }
        }
        out.section("SIF&TEES");
        for block in &self.intersections {
            for i in 0..2 {
                let (node, kind) = block.get(i).copied().unwrap_or((0, 0));
                let mut values = [0.0; 42];
                values[0] = node as f64;
                values[1] = kind.into();
                if node != 0 {
                    for i in [2, 3, 10, 11, 12, 13, 14, 15, 16, 17, 22, 23, 24, 25] {
                        values[i] = FREE_DOF;
                    }
                }
                for row in values.chunks(6) {
                    out.reals(row);
                }
            }
        }
        out.section("REDUCERS");
        for [od, wall] in &self.reducers {
            out.reals(&[*od, *wall, 0.0, 0.0, 0.0]);
            out.reals(&[0.0; 5]);
        }
        out.section("FLANGES");
        out.section("EQUIPMNT");
    }
}

fn write_misc(out: &mut Output, materials: &[f64], hangers: &[Hanger], ambient: f64) {
    out.section("MISCEL_1");
    for row in materials.chunks(6) {
        out.reals(row);
    }
    if !hangers.is_empty() {
        out.text.push_str("  ");
        out.integer(1);
        for value in [25.0, 0.0, FREE_DOF, 0.0, 0.0] {
            out.real(value);
        }
        out.text.push_str("\r\n");
        out.integers(&[1, 0, 0, 0, 1]);
        for chunk in hangers.chunks(6) {
            out.integers(&chunk.iter().map(|h| h.node).collect::<Vec<_>>());
        }
        for h in hangers {
            out.reals(&[h.rate, 25.0, 0.0, FREE_DOF, h.preload, 0.0]);
            out.reals(&[0.0, FREE_DOF, 0.0, 0.0, 0.0]);
            out.tag("");
            out.tag("");
        }
        for _ in hangers {
            out.integers(&[0; 4]);
        }
        for value in [1, 1, 0, 0] {
            for group in hangers.chunks(6) {
                out.integers(&vec![value; group.len()]);
            }
        }
    }
    for option_row in 0..3 {
        out.text.push_str("  ");
        for field in 0..6 {
            match (option_row, field) {
                (1, 2) => out.real(ambient),
                (1, 1) | (0 | 2, 4) => out.real(0.0),
                _ => out.integer(0),
            }
        }
        out.text.push_str("\r\n");
    }
    out.integers(&[0]);
}

fn write_units(out: &mut Output, fahrenheit: bool) {
    out.section("UNITS");
    let (scale, offset, temperature) = if fahrenheit {
        (1.0, 0.0, "F")
    } else {
        (5.0 / 9.0, -160.0 / 9.0, "C")
    };
    out.reals(&[25.4, 4.44822, 0.453592, 0.112985, 0.112985, 6.89476]);
    out.reals(&[scale, offset, 6.89476, 6.89476, 0.0276799, 0.0276799]);
    out.reals(&[0.0276799, 1.75127, 0.112985, 1.75127, 1.0, 6.89476]);
    out.reals(&[0.0254, 25.4, 25.4, 25.4]);
    for (label, width) in [
        ("SI (mm)", 15),
        ("off", 3),
        ("mm.", 3),
        ("N.", 3),
        ("kg.", 3),
        ("N.m.", 6),
        ("N.m.", 6),
        ("kPa", 10),
        (temperature, 1),
        (temperature, 1),
        ("kPa", 10),
        ("kPa", 10),
        ("kg./cm3", 10),
        ("kg./cm3", 10),
        ("kg./cm3", 10),
        ("N./cm.", 7),
        ("N.m./deg", 10),
        ("N./cm.", 7),
        ("g's", 3),
        ("kPa", 10),
        ("m.", 3),
        ("mm.", 3),
        ("mm.", 3),
        ("mm.", 3),
    ] {
        writeln!(out.text, "  {label:<width$}\r").unwrap();
    }
}

fn available_owner<T>(
    blocks: &[Vec<T>],
    candidates: &[usize],
    len: usize,
    capacity: usize,
) -> Option<usize> {
    candidates
        .iter()
        .copied()
        .chain(0..blocks.len())
        .find(|&i| blocks[i].len() + len <= capacity)
}

fn report_unmapped(net: &PipingNetwork, warnings: &mut BTreeSet<String>) {
    for (id, kind) in &net.stress_data.pending_branch_sifs {
        warnings.insert(format!("CII omits the unresolved {kind:?} declaration at N{id}. Keep the project JSON and verify the branch SIF."));
    }
    for (id, k) in &net.stress_data.line_stop_stiffness_kn_m {
        warnings.insert(format!("Node {id} exports its line stop as rigid. Its entered axial stiffness {k} kN/m was omitted. Enter it in CAESAR before comparing reactions."));
    }
    if !net.stress_data.inline_components.is_empty() {
        warnings.insert(format!("CII exports {} weighted flange or inline spans as pipe. Their dry masses are lost. Restore component weights before using reactions.", net.stress_data.inline_components.len()));
    }
    if net.nodes.iter().any(|n| {
        n.name.as_ref().is_some_and(|name| {
            let generated = format!("N{}", n.id);
            name != &generated && !name.starts_with(&format!("{generated} ("))
        })
    }) || net.edges.iter().any(|e| {
        e.name
            .as_ref()
            .is_some_and(|n| n != &format!("E{}-{}", e.from, e.to))
    }) {
        warnings.insert(
            "Node and element labels were omitted. The file identifies the model by node numbers."
                .into(),
        );
    }
    if !net.conditions.is_empty() {
        warnings.insert("The neutral file supplies T/P/D/F vectors. Define the operating and sustained load combinations in CAESAR.".into());
    }
    if !net.obstacles.is_empty() {
        warnings.insert("Routing obstacles are outside the CAESAR neutral model.".into());
    }
    if !net.stress_data.miter_bends.is_empty() {
        let edges: Vec<String> = net.stress_data.miter_bends.keys().map(|id| id.to_string()).collect();
        warnings.insert(format!(
            "Miter bends on edges {} were exported as smooth bends; enter their miter points in CAESAR.",
            edges.join(", ")
        ));
    }
    if net
        .nodes
        .iter()
        .any(|n| n.hydraulic != (HydraulicNodeKind::Junction { demand_m3_s: 0.0 }))
    {
        warnings.insert("Hydraulic boundaries, demands and fluid properties other than density are outside the CAESAR stress inputs.".into());
    }
    if net
        .stress_data
        .cases
        .values()
        .any(|c| c.without_hanger_preset)
    {
        warnings.insert("The hanger-preload flag belongs to the CAESAR load combination. Set the H term in CAESAR when building load cases.".into());
    }
    if net
        .stress_data
        .cases
        .values()
        .any(|c| c.friction_multiplier.is_some())
    {
        warnings.insert("Case friction multipliers are omitted. Reapply them when defining CAESAR load combinations.".into());
    }
    if net.stress_data.cases.keys().any(|id| {
        !(net.conditions.is_empty() && id == "DEFAULT")
            && !net.conditions.iter().any(|c| &c.id == id)
    }) {
        warnings.insert(
            "Orphan stress cases with no matching operating condition were omitted.".into(),
        );
    }
}

/// Write the supported structural inputs as CAESAR II neutral text. The result
/// includes the ASCII file and diagnostics about exchange or modeling limitations.
pub fn export_cii(net: &PipingNetwork, options: &CiiExportOptions) -> Result<CiiExport, String> {
    piping_ir::validate::validate_support_targets(net)?;
    piping_ir::validate::validate_bend_owners(net)?;
    piping_ir::validate::validate_case_nodes(net)?;
    if !options.corrosion_allowance_m.is_finite() || options.corrosion_allowance_m < 0.0 {
        return Err("Corrosion allowance must be finite and nonnegative.".into());
    }
    if options
        .material_ids
        .values()
        .any(|&id| !(1..=699).contains(&id))
    {
        return Err("CAESAR material IDs must be in 1–699.".into());
    }
    let mut warnings = BTreeSet::new();
    report_unmapped(net, &mut warnings);
    let geometry = ExportGeometry::build(net, &mut warnings)?;
    let mut slots = conditions(net, &mut warnings);
    let ambient_case = OperatingCondition {
        id: "DEFAULT".into(),
        name: "Ambient".into(),
        temperature_c: net.install_temperature_c,
        pressure_pa: 0.0,
        cycles: 7_000,
    };
    if net.conditions.is_empty() {
        warnings.insert("No operating conditions were supplied. Slot 1 uses installation temperature and zero pressure.".into());
        slots[0] = Some(&ambient_case);
    }
    let fahrenheit = geometry.elements.iter().any(|e| {
        slots.iter().flatten().any(|c| {
            let t = edge_case(net, e, c);
            t.thermal_strain.is_none() && t.temperature_c.abs() < 0.1
        })
    });
    let temp_unit = |c: f64| if fahrenheit { c * 1.8 + 32.0 } else { c };
    let pressure_present = slots.map(|slot| {
        slot.is_some_and(|c| {
            geometry
                .elements
                .iter()
                .any(|e| edge_case(net, e, c).pressure_pa != 0.0)
        })
    });
    let mut auxiliary = Auxiliary::default();
    let count = geometry.elements.len();
    let mut restraints = vec![Vec::new(); count];
    let mut displacements = vec![Vec::new(); count];
    let mut forces = vec![Vec::new(); count];
    let mut intersections = vec![Vec::new(); count];
    let mut hangers = Vec::new();
    let mut titles = crate::cii::titles::Titles::default();
    // Keep the physical point positions for both axes and CNODE distances.
    // The export geometry can use a virtual bend corner at the same number.
    let points: BTreeMap<_, _> = net.nodes.iter().map(|n| (n.id, n.position)).collect();
    let mut axes = BTreeMap::new();
    for e in &net.edges {
        let from = geometry.numbers[&e.from];
        let to = geometry.numbers[&e.to];
        let axis = sub3(points[&e.to], points[&e.from]);
        for node in [from, to] {
            axes.entry(node).or_insert(axis);
        }
    }
    for node in &net.nodes {
        let Some(owners) = geometry.owners.get(&node.id) else {
            if node.support != SupportKind::Free
                || node.external_load_kn.is_some()
                || node.imposed_displacement_m.is_some()
                || net.stress_data.snubbers.contains_key(&node.id)
                || net.stress_data.bilinear_stops.contains_key(&node.id)
                || net.stress_data.branches.contains_key(&node.id)
                || net.stress_data.joints.contains_key(&node.id)
                || net
                    .stress_data
                    .cases
                    .values()
                    .any(|c| c.loads.contains_key(&node.id) || c.movements.contains_key(&node.id))
            {
                warnings.insert(format!(
                    "Node {} has inputs but no eligible CAESAR element or bend station.",
                    node.id
                ));
            }
            continue;
        };
        let id = geometry.numbers[&node.id];
        if let Some(permanent) = node.external_load_kn {
            let operating = slots.map(|slot| {
                slot.and_then(|c| net.stress_data.cases.get(&c.id))
                    .and_then(|case| case.loads.get(&node.id))
                    .copied()
            });
            titles.loads.push(crate::cii::titles::LoadRecord {
                node: id,
                permanent,
                operating,
            });
        }
        let nodal = nodal_data(
            net,
            node,
            id,
            axes[&id],
            &slots,
            &mut hangers,
            &mut warnings,
        );
        macro_rules! assign {
            ($list:ident, $values:expr, $cap:expr, $section:literal) => {{
                let values = $values;
                if !values.is_empty() {
                    if let Some(i) = available_owner(&$list, owners, values.len(), $cap) {
                        $list[i].extend(values);
                    } else {
                        return Err(format!(
                            "Insufficient {} input slots for node {}.",
                            $section, node.id
                        ));
                    }
                }
            }};
        }
        assign!(restraints, nodal.restraints, 6, "RESTRANT");
        assign!(
            displacements,
            nodal.displacement.into_iter().collect::<Vec<_>>(),
            2,
            "DISPLMNT"
        );
        assign!(
            forces,
            nodal.force.into_iter().collect::<Vec<_>>(),
            2,
            "FORCMNT"
        );
        assign!(intersections, nodal.sifs, 2, "SIF&TEES");
    }

    // A node link is written as one rigid X…RZ restraint per held DOF on node `a`, with `b`
    // as its connecting node: CAESAR's hinge or swivel between coincident pipe ends, and the
    // form the importer reads back into `node_links`. Six DOFs stay six restraints, because a
    // type-1 anchor with a connecting node would merge the two nodes on import.
    let mut check_links = Vec::new();
    for link in &net.stress_data.node_links {
        let (Some(&a), Some(&b)) = (
            geometry.numbers.get(&link.a),
            geometry.numbers.get(&link.b),
        ) else {
            return Err(format!(
                "Node link {}-{} references a missing node.",
                link.a, link.b
            ));
        };
        let values: Vec<Restraint> = link
            .dofs
            .iter()
            .enumerate()
            .filter(|(_, held)| **held)
            .map(|(j, _)| {
                let mut r = restraint(a, 2 + j as u8, RIGID_STIFFNESS, 0.0, 0.0, [0.0; 3]);
                r[5] = b as f64;
                r
            })
            .collect();
        if values.is_empty() {
            continue;
        }
        let Some(owners) = geometry.owners.get(&link.a) else {
            warnings.insert(format!(
                "Node link {}-{} has no eligible CAESAR element and was not exported.",
                link.a, link.b
            ));
            continue;
        };
        let Some(i) = available_owner(&restraints, owners, values.len(), 6) else {
            return Err(format!(
                "Insufficient RESTRANT input slots for node link {}-{}.",
                link.a, link.b
            ));
        };
        // Historical offsets remain exportable with their original CNODE.
        let gap = norm3(sub3(points[&link.a], points[&link.b]));
        if gap > CNODE_COINCIDENCE_M {
            warnings.insert(format!(
                "CNODE N{}-N{} spans {} mm, exceeding the {} mm CII import limit. \
                 Reopening in Stabileo Piping may ground the restraint at N{} and lose the link. \
                 Check both positions before using the exported file.",
                link.a,
                link.b,
                gap * MM_PER_M,
                CNODE_COINCIDENCE_M * MM_PER_M,
                link.a,
            ));
        } else {
            check_links.push((link, (a.min(b), a.max(b))));
        }
        restraints[i].extend(values);
    }

    let mut materials = Vec::with_capacity(count);
    let mut el = Output::new();
    el.section("ELEMENTS");
    for (i, element) in geometry.elements.iter().enumerate() {
        let edge = element.edge;
        let material = net.materials.get(&edge.material).ok_or_else(|| {
            format!(
                "Edge {} references missing material {}.",
                edge.id, edge.material
            )
        })?;
        let material_id = match options.material_ids.get(&edge.material).copied() {
            Some(id) => id,
            None if material.grade == MaterialGrade::A106GrB => 106,
            None if material.grade == MaterialGrade::A53GrB => 102,
            None => {
                warnings.insert(format!("Material {} uses CAESAR (1) LOW CARBON. Set its CAESAR material number to select the correct expansion curve.", edge.material));
                1
            }
        };
        materials.push(material_id.into());
        let (dn, schedule, ins, ins_density, mass) = match &edge.kind {
            EdgeKind::Pipe {
                dn,
                schedule,
                insulation_thickness_m,
                insulation_density_kg_m3,
                roughness_m,
                minor_loss_k,
                ..
            } => {
                if *minor_loss_k != 0.0 || *roughness_m != 4.5e-5 {
                    warnings.insert("Pipe roughness and minor-loss coefficients are outside the CAESAR stress inputs.".into());
                }
                (
                    *dn,
                    schedule,
                    *insulation_thickness_m,
                    *insulation_density_kg_m3,
                    None,
                )
            }
            EdgeKind::Valve {
                dn,
                schedule,
                mass_kg,
                ..
            } => {
                warnings.insert("Valve hydraulic behavior is outside the CAESAR stress inputs. Valves are written as RIGID elements.".into());
                (*dn, schedule, 0.0, 0.0, Some(*mass_kg))
            }
            EdgeKind::Pump { dn, schedule, .. } => {
                let representation = match net.stress_data.sections.get(&edge.id) {
                    Some(s) if s.rigid_mass_kg.is_none() => "a pipe section",
                    _ => "a RIGID element",
                };
                warnings.insert(format!("Pump E{} uses {representation}. CAESAR receives no native pump curve or nozzle ratings.", edge.id));
                let pump = crate::pcf::pump::Pump::from_edge(
                    edge,
                    geometry.positions[&element.from],
                    geometry.positions[&element.to],
                    net.stress_data.pumps.get(&edge.id).copied(),
                );
                if pump.valid_dn().is_none() {
                    warnings.insert(format!("Pump E{} has invalid hydraulic or geometry data. Its private pump definition was omitted.", edge.id));
                } else {
                    titles.pumps.push(crate::cii::titles::PumpRecord {
                        index: i,
                        from: element.from,
                        to: element.to,
                        pump,
                    });
                }
                (*dn, schedule, 0.0, 0.0, Some(0.0))
            }
        };
        let section = net.stress_data.sections.get(&edge.id);
        let (od, wall, ins, ins_density, fluid_density, corrosion, mass) = if let Some(s) = section
        {
            (
                s.od_m,
                s.wall_m,
                s.insulation_thickness_m,
                s.insulation_density_kg_m3,
                s.fluid_density_kg_m3,
                net.stress_data
                    .corrosion_allowance_for(edge.id)
                    .unwrap_or(options.corrosion_allowance_m),
                s.rigid_mass_kg,
            )
        } else {
            let dims = lookup_pipe(dn, schedule)
                .ok_or_else(|| format!("Edge {} has unknown DN{dn} Sch {schedule}.", edge.id))?;
            // CAESAR RIGID weight takes the place of the pipe shell. Include the
            // shell mass that the native valve/pump model adds to its component mass.
            let mass = mass.map(|m| {
                m + dims.area_metal_m2 * material.density_kg_m3 * net.edge_length(edge).unwrap()
            });
            if mass.is_some() {
                warnings.insert("Native pump/valve weight includes pipe metal in RIGID. CAESAR uses its own rigid stiffness and insulation rules.".into());
            }
            (
                dims.od_m,
                dims.wall_m,
                ins,
                ins_density,
                net.fluid.density_kg_m3,
                net.stress_data
                    .corrosion_allowance_m
                    .unwrap_or(options.corrosion_allowance_m),
                mass,
            )
        };
        if od <= 0.0 || wall <= 0.0 || 2.0 * wall >= od {
            warnings.insert(format!(
                "Edge {} has invalid pipe dimensions (OD {}, wall {} mm). Its recorded values were carried into CII.",
                edge.id, od * MM_PER_M, wall * MM_PER_M
            ));
        }
        let mut properties = [0.0; 53];
        let delta = sub3(
            geometry.positions[&element.to],
            geometry.positions[&element.from],
        );
        properties[..9].copy_from_slice(&[
            element.from as f64,
            element.to as f64,
            delta[0] * MM_PER_M,
            delta[1] * MM_PER_M,
            delta[2] * MM_PER_M,
            od * MM_PER_M,
            wall * MM_PER_M,
            ins * MM_PER_M,
            corrosion * MM_PER_M,
        ]);
        properties[27..32].copy_from_slice(&[
            material.e_ambient_mpa * 1000.0,
            material.nu,
            material.density_kg_m3 / 1e6,
            ins_density / 1e6,
            fluid_density / 1e6,
        ]);
        let mut allowable = [0.0; 168];
        allowable[0] = material.allowable_mpa_for_wall(net.install_temperature_c, wall) * 1000.0;
        allowable[4..7].fill(1.0);
        allowable[8] = material.sy_mpa * 1000.0;
        allowable[9] = FREE_DOF;
        allowable[11] = 3.0; // ASME B31.3
        allowable[18..24].fill(1.0);
        for (j, c) in slots
            .iter()
            .enumerate()
            .filter_map(|(i, s)| s.map(|c| (i, c)))
        {
            let state = edge_case(net, element, c);
            let temperature = temp_unit(state.temperature_c);
            let t = state.thermal_strain.unwrap_or(
                if state.temperature_c == net.install_temperature_c
                    && state.temperature_c != c.temperature_c
                {
                    0.0
                } else {
                    temperature
                },
            );
            if !t.is_finite() || !temperature.is_finite() || !state.pressure_pa.is_finite() {
                return Err(format!(
                    "Edge {} has non-finite operating inputs in {}.",
                    edge.id, c.id
                ));
            }
            if (state.thermal_strain.is_none() && t != 0.0 && t.abs() < 0.1)
                || (state.thermal_strain.is_none()
                    && temperature == 0.0
                    && state.temperature_c != net.install_temperature_c)
                || state
                    .thermal_strain
                    .is_some_and(|eps| eps == 0.0 || eps.abs() >= 0.1)
            {
                warnings.insert(format!("Edge {} in {} has a temperature or direct strain that collides with CAESAR's T-field convention.", edge.id, c.id));
            }
            properties[9 + j] = t;
            properties[18 + j] = if j > 0 && !pressure_present[j] && pressure_present[0] {
                // A completely blank Pn with a Tn is interpreted as P1. A
                // numerically negligible pressure marks an explicitly empty case.
                1e-20
            } else {
                state.pressure_pa / 1000.0
            };
            properties[36 + j] = material.modulus_mpa(state.temperature_c) * 1000.0;
            allowable[if j < 3 { j + 1 } else { 9 + j }] =
                material.allowable_mpa_for_wall(state.temperature_c, wall) * 1000.0;
        }
        let allowable_index = match auxiliary
            .allowables
            .iter()
            .position(|old| old == &allowable)
        {
            Some(i) => i + 1,
            None => append(&mut auxiliary.allowables, allowable),
        };
        let bend = element.bend.as_ref().map_or(0, |bend| {
            let mut fields = [0.0; 14];
            fields[0] = bend.radius * MM_PER_M;
            fields[1] = bend.flanged_ends.into();
            for (i, (angle, node)) in bend.stations.iter().enumerate() {
                fields[2 + 2 * i] = *angle;
                fields[3 + 2 * i] = *node as f64;
            }
            fields[11] = bend.flexibility;
            append(&mut auxiliary.bends, fields)
        });
        let rigid = mass.map_or(0, |m| append(&mut auxiliary.rigids, [m * GRAVITY, 0.0]));
        let reducer = element.reducer.map_or(0, |e| {
            let far = net.stress_data.sections[&e.id];
            append(
                &mut auxiliary.reducers,
                [far.od_m * MM_PER_M, far.wall_m * MM_PER_M],
            )
        });
        let res = std::mem::take(&mut restraints[i]);
        let disp = std::mem::take(&mut displacements[i]);
        let force = std::mem::take(&mut forces[i]);
        let sif = std::mem::take(&mut intersections[i]);
        let res = if res.is_empty() {
            0
        } else {
            append(&mut auxiliary.restraints, res)
        };
        let disp = if disp.is_empty() {
            0
        } else {
            append(&mut auxiliary.displacements, disp)
        };
        let force = if force.is_empty() {
            0
        } else {
            append(&mut auxiliary.forces, force)
        };
        let sif = if sif.is_empty() {
            0
        } else {
            append(&mut auxiliary.intersections, sif)
        };
        for row in properties.chunks(6) {
            el.reals(row);
        }
        el.tag("");
        el.tag("");
        el.text.push_str("             -1           -1\r\n");
        el.integers(&[bend, rigid, 0, res, disp, force]);
        el.integers(&[0, 0, 0, allowable_index, sif, 0]);
        el.integers(&[reducer, 0, 0]);
    }

    let mut out = Output::new();
    out.section("VERSION");
    out.text
        .push_str("   5.000000E+00 1.400000E+01    1252\r\n");
    let title = ascii(&net.name, 75);
    if title != net.name {
        warnings.insert("The job title was shortened or converted to ASCII.".into());
    }
    writeln!(out.text, "  {title:<75}\r").unwrap();
    let mut header = std::mem::take(&mut out.text);
    out.section("CONTROL");
    out.integers(&[count, 0, hangers.len(), 0, auxiliary.reducers.len(), 0]);
    out.integers(&[
        auxiliary.bends.len(),
        auxiliary.rigids.len(),
        0,
        auxiliary.restraints.len(),
        auxiliary.displacements.len(),
        auxiliary.forces.len(),
    ]);
    out.integers(&[
        0,
        0,
        0,
        auxiliary.allowables.len(),
        auxiliary.intersections.len(),
        1,
    ]);
    out.integers(&[0]);
    out.text.push_str(&el.text);
    out.invalid |= el.invalid;
    auxiliary.write(&mut out);
    write_misc(
        &mut out,
        &materials,
        &hangers,
        temp_unit(net.install_temperature_c),
    );
    write_units(&mut out, fahrenheit);
    out.section("COORDS");
    out.integers(&[geometry.seeds.len()]);
    for node in geometry.seeds {
        out.coord(node, geometry.positions[&node]);
    }
    if out.invalid {
        return Err("A CAESAR II number is non-finite or exceeds its fixed-width field.".into());
    }
    titles.write(&mut header, &out.text, &mut warnings);
    header.push_str(&out.text);
    // Even a separation inside the limit can cross it when the reader
    // accumulates the fixed-width element deltas. Reopen once for all
    // otherwise eligible links. Keep the actual CII and solver inputs intact.
    if !check_links.is_empty() {
        match crate::cii::import_cii(&header) {
            Ok(back) => {
                let read: BTreeMap<_, _> = back.network.stress_data.node_links.iter()
                    .map(|l| ((l.a.min(l.b), l.a.max(l.b)), l.dofs))
                    .collect();
                for (link, key) in check_links {
                    if !read.get(&key).is_some_and(|dofs| {
                        link.dofs.iter().zip(dofs).all(|(&held, &found)| !held || found)
                    }) {
                        warnings.insert(format!(
                            "CNODE N{}-N{} was not fully recovered on local CII reopen. \
                             Check the exported coordinates and connected restraints before use.",
                            link.a, link.b
                        ));
                    }
                }
            }
            Err(_) => {
                warnings.insert(
                    "Could not reopen the exported CII to check CNODE links. Verify the connected restraints before use.".into(),
                );
            }
        }
    }
    Ok(CiiExport {
        line_count: header.lines().count(),
        byte_length: header.len(),
        cii: header,
        warnings: warnings.into_iter().collect(),
    })
}
