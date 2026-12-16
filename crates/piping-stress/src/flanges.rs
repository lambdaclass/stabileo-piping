//! ASME B31J flange joint SIFs, ASME B16.5 pressure-temperature rating tables
//! (Classes 150–2500 across standard material groups), Kellogg equivalent pressure
//! flange leakage check, Bourdon pressure elongation strain & thrust force,
//! ASME B31.3 §304.1.2/§304.2.1 pressure design thickness & MAWP, §345.4.2 hydrostatic
//! test pressure, API 520 Part II PSV relief reaction thrust, and sustained pipe sag /
//! drainage slope verification.

use std::collections::{BTreeMap, BTreeSet};
use std::f64::consts::PI;

use serde::{Deserialize, Serialize};

use crate::tees::{EndSif, EndSifSource};

// ---------------------------------------------------------------------------
// ASME B31J-2017 Table 1-1 Items 4.3 – 5.1: Flange joint SIFs
// ---------------------------------------------------------------------------

/// Welded and threaded flange joint types from ASME B31J-2017 Table 1-1 items 4.3–5.1.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum FlangeJoint {
    WeldingNeck,
    SlipOnDouble,
    SlipOnSingle,
    SocketWelded,
    LapJoint,
    Threaded,
}

/// All six flange joint types in ASME B31J Table 1-1 order.
pub const FLANGE_JOINTS: &[FlangeJoint] = &[
    FlangeJoint::WeldingNeck,
    FlangeJoint::SlipOnDouble,
    FlangeJoint::SlipOnSingle,
    FlangeJoint::SocketWelded,
    FlangeJoint::LapJoint,
    FlangeJoint::Threaded,
];

/// Conservative default for an undeclared flange joint (worst SIF in Table 1-1).
pub const UNDECLARED_FLANGE: FlangeJoint = FlangeJoint::Threaded;

const SOCKET_THIN_WALL_SIF: f64 = 2.1;

/// Stress intensification factor for a flange joint per ASME B31J-2017 Table 1-1.
///
/// When `thin_wall` is true (pipe wall thinner than the lesser of Schedule 40 and
/// Standard Weight per Note (13)), a socket-welded joint takes `2.1` instead of `1.3`.
pub fn flange_sif(joint: FlangeJoint, thin_wall: bool) -> f64 {
    match joint {
        FlangeJoint::WeldingNeck => 1.0,
        FlangeJoint::SlipOnDouble => 1.2,
        FlangeJoint::SlipOnSingle => 1.3,
        FlangeJoint::SocketWelded => {
            if thin_wall {
                SOCKET_THIN_WALL_SIF
            } else {
                1.3
            }
        }
        FlangeJoint::LapJoint => 1.6,
        FlangeJoint::Threaded => 2.3,
    }
}

/// SIF of a pipe joint declared at a node, ASME B31J-2017 Table 1-1 (`ii = io = it`).
pub fn pipe_joint_sif(joint: piping_ir::PipeJoint) -> f64 {
    match joint {
        piping_ir::PipeJoint::DoubleWeldedSlipOnFlange => flange_sif(FlangeJoint::SlipOnDouble, false),
        piping_ir::PipeJoint::LapJointFlange => flange_sif(FlangeJoint::LapJoint, false),
        piping_ir::PipeJoint::Threaded => flange_sif(FlangeJoint::Threaded, false),
    }
}

/// Returns an isotropic [`EndSif`] for a flange joint (`i = i_in = i_out = i_t`,
/// `i_sustained = max(1.0, 0.75 * i)`).
pub fn flange_end_sif(joint: FlangeJoint, thin_wall: bool) -> EndSif {
    let i = flange_sif(joint, thin_wall);
    EndSif {
        i,
        i_in: i,
        i_out: i,
        i_t: i,
        i_sustained: (0.75 * i).max(1.0),
        source: EndSifSource::Flange,
        in_plane: None,
    }
}

/// ASME B36.10M `(od_mm, min(sch40, STD)_mm)` table for B31J Table 1-1 Note (13).
const STD_WALL_TABLE_MM: &[(f64, f64)] = &[
    (21.34, 2.77),
    (26.67, 2.87),
    (33.40, 3.38),
    (42.16, 3.56),
    (48.26, 3.68),
    (60.33, 3.91),
    (73.03, 5.16),
    (88.90, 5.49),
    (101.60, 5.74),
    (114.30, 6.02),
    (141.30, 6.55),
    (168.28, 7.11),
    (219.08, 8.18),
    (273.05, 9.27),
    (323.85, 9.53),
    (355.60, 9.53),
    (406.40, 9.53),
    (457.20, 9.53),
    (508.00, 9.53),
    (609.60, 9.53),
    (762.00, 9.53),
    (914.40, 9.53),
];

/// Returns `true` if `wall_m` is thinner than the lesser of Schedule 40 and Standard Weight
/// for the given `od_m` per ASME B31J-2017 Table 1-1 Note (13). Unlisted diameters return
/// `true` conservatively so the reduced socket-weld SIF is never assumed without proof.
pub fn thinner_than_standard_wall(od_m: f64, wall_m: f64) -> bool {
    let Some(&(_, min_std_mm)) = STD_WALL_TABLE_MM
        .iter()
        .find(|&&(od_mm, _)| (od_mm / 1000.0 - od_m).abs() < 1e-6)
    else {
        return true;
    };
    wall_m < min_std_mm / 1000.0 - 1e-9
}

/// Library component category for rigid piping components.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FlangeComponentKind {
    Valve,
    Flange,
    Other,
    Joint,
}

/// Rigid piping component type from the project library.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FlangeComponentType {
    pub id: usize,
    pub name: String,
    pub kind: FlangeComponentKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flange_joint: Option<FlangeJoint>,
}

/// Element carrying an optional rigid component or rigid flag.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ComponentElement {
    pub id: usize,
    pub node_i: usize,
    pub node_j: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pipe_component: Option<usize>,
    #[serde(default)]
    pub pipe_rigid: bool,
}

/// Flange joint mapping across network nodes.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FlangeJointMap {
    /// Governing flange joint at each node (`None` if the flange pair is undeclared).
    pub by_node: BTreeMap<usize, Option<FlangeJoint>>,
    /// Element IDs that represent library components themselves (not pipe runs).
    pub component_ids: BTreeSet<usize>,
    /// Names of flange component types missing a `flange_joint` declaration.
    pub undeclared: Vec<String>,
}

/// Nodes attached to a rigid component (flange pair, valve, etc.) per B31J Table 1-1 Note (2).
pub fn rigid_end_nodes(elements: &[ComponentElement]) -> BTreeSet<usize> {
    let mut out = BTreeSet::new();
    for el in elements {
        if !el.pipe_rigid && el.pipe_component.is_none() {
            continue;
        }
        out.insert(el.node_i);
        out.insert(el.node_j);
    }
    out
}

/// Resolves flange joints at nodes where flange pairs meet pipe members; if multiple flange
/// pairs meet one node, the harsher joint governs.
pub fn flange_joints(
    elements: &[ComponentElement],
    components: &[FlangeComponentType],
) -> FlangeJointMap {
    let types: BTreeMap<usize, &FlangeComponentType> = components.iter().map(|c| (c.id, c)).collect();
    let mut by_node: BTreeMap<usize, Option<FlangeJoint>> = BTreeMap::new();
    let mut component_ids = BTreeSet::new();
    let mut undeclared_set = BTreeSet::new();

    let severity = |j: Option<FlangeJoint>| flange_sif(j.unwrap_or(UNDECLARED_FLANGE), true);

    for el in elements {
        let Some(comp_id) = el.pipe_component else {
            continue;
        };
        component_ids.insert(el.id);
        let Some(comp) = types.get(&comp_id) else {
            continue;
        };
        if comp.kind != FlangeComponentKind::Flange {
            continue;
        }
        let joint = comp.flange_joint;
        if joint.is_none() {
            undeclared_set.insert(comp.name.clone());
        }
        for node in [el.node_i, el.node_j] {
            match by_node.get(&node) {
                None => {
                    by_node.insert(node, joint);
                }
                Some(&held) if severity(joint) > severity(held) => {
                    by_node.insert(node, joint);
                }
                _ => {}
            }
        }
    }

    FlangeJointMap {
        by_node,
        component_ids,
        undeclared: undeclared_set.into_iter().collect(),
    }
}

/// Merges two [`EndSif`] records on the same member end, taking the harsher componentwise
/// maximum and preserving `in_plane` from the tee when present.
pub fn harsher_end_sif(a: Option<EndSif>, b: Option<EndSif>) -> Option<EndSif> {
    match (a, b) {
        (Some(x), Some(y)) => {
            let base = if x.i >= y.i { x } else { y };
            Some(EndSif {
                i: x.i.max(y.i),
                i_in: x.i_in.max(y.i_in),
                i_out: x.i_out.max(y.i_out),
                i_t: x.i_t.max(y.i_t),
                i_sustained: x.i_sustained.max(y.i_sustained),
                source: base.source,
                in_plane: x.in_plane.or(y.in_plane),
            })
        }
        (Some(x), None) => Some(x),
        (None, Some(y)) => Some(y),
        (None, None) => None,
    }
}

// ---------------------------------------------------------------------------
// ASME B16.5 Pressure-Temperature Rating Tables (Classes 150 through 2500)
// ---------------------------------------------------------------------------

/// ASME B16.5 standard flange pressure classes.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[serde(rename_all = "camelCase")]
pub enum FlangeClass {
    Class150,
    Class300,
    Class400,
    Class600,
    Class900,
    Class1500,
    Class2500,
}

impl FlangeClass {
    /// Numeric ANSI/ASME pressure class designation.
    pub fn as_u16(self) -> u16 {
        match self {
            Self::Class150 => 150,
            Self::Class300 => 300,
            Self::Class400 => 400,
            Self::Class600 => 600,
            Self::Class900 => 900,
            Self::Class1500 => 1500,
            Self::Class2500 => 2500,
        }
    }

    fn row_index(self) -> usize {
        match self {
            Self::Class150 => 0,
            Self::Class300 => 1,
            Self::Class400 => 2,
            Self::Class600 => 3,
            Self::Class900 => 4,
            Self::Class1500 => 5,
            Self::Class2500 => 6,
        }
    }
}

/// Representative ASME B16.5 material groups for flange pressure-temperature ratings.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum FlangeMaterialGroup {
    /// Group 1.1: Carbon steel (ASTM A105, A216 WCB, A350 LF2) — Table 2-1.1.
    Group1_1,
    /// Group 1.9: 1.25Cr-0.5Mo alloy steel (ASTM A182 F11 Cl. 2, A217 WC6) — Table 2-1.9.
    Group1_9,
    /// Group 2.1: Austenitic 18Cr-8Ni (ASTM A182 F304, A351 CF8) — Table 2-2.1.
    Group2_1,
    /// Group 2.2: Austenitic 16Cr-12Ni-2Mo (ASTM A182 F316, A351 CF8M) — Table 2-2.2.
    Group2_2,
    /// Group 2.3: Low-carbon austenitic (ASTM A182 F304L, F316L) — Table 2-2.3.
    Group2_3,
}

const B165_TEMPS_538_C: [f64; 17] = [
    -29.0, 38.0, 50.0, 100.0, 150.0, 200.0, 250.0, 300.0, 325.0, 350.0, 375.0, 400.0, 425.0,
    450.0, 475.0, 500.0, 538.0,
];

const B165_TEMPS_450_C: [f64; 14] = [
    -29.0, 38.0, 50.0, 100.0, 150.0, 200.0, 250.0, 300.0, 325.0, 350.0, 375.0, 400.0, 425.0,
    450.0,
];

/// Table 2-1.1 (Group 1.1 Carbon Steel, A105 / WCB) working pressures, bar gauge.
const GROUP_1_1_BAR: [[f64; 17]; 7] = [
    [19.6, 19.6, 19.2, 17.7, 15.8, 13.8, 12.1, 10.2, 9.3, 8.4, 7.4, 6.5, 5.5, 4.6, 3.7, 2.8, 1.4],
    [51.1, 51.1, 50.1, 46.6, 45.1, 43.8, 41.9, 39.8, 38.7, 37.6, 36.4, 34.7, 28.8, 23.0, 17.4, 11.8, 5.9],
    [68.1, 68.1, 66.8, 62.1, 60.1, 58.4, 55.9, 53.1, 51.6, 50.1, 48.5, 46.3, 38.4, 30.7, 23.2, 15.7, 7.9],
    [102.1, 102.1, 100.2, 93.2, 90.2, 87.6, 83.9, 79.6, 77.4, 75.1, 72.7, 69.4, 57.5, 46.0, 34.9, 23.5, 11.8],
    [153.2, 153.2, 150.4, 139.8, 135.2, 131.4, 125.8, 119.5, 116.1, 112.7, 109.1, 104.2, 86.3, 69.0, 52.3, 35.3, 17.7],
    [255.3, 255.3, 250.6, 233.0, 225.4, 219.0, 209.7, 199.1, 193.6, 187.8, 181.8, 173.6, 143.8, 115.0, 87.2, 58.8, 29.5],
    [425.5, 425.5, 417.7, 388.3, 375.6, 365.0, 349.5, 331.8, 322.6, 313.0, 303.1, 289.3, 239.7, 191.7, 145.3, 97.9, 49.2],
];

/// Table 2-1.9 (Group 1.9 1.25Cr-0.5Mo, A182 F11 Cl. 2 / WC6) working pressures, bar gauge.
const GROUP_1_9_BAR: [[f64; 17]; 7] = [
    [19.8, 19.8, 19.5, 17.7, 15.8, 13.8, 12.1, 10.2, 9.3, 8.4, 7.4, 6.5, 5.5, 4.6, 3.7, 2.8, 1.4],
    [51.7, 51.7, 51.7, 51.5, 49.7, 48.0, 46.3, 42.9, 41.4, 40.3, 38.9, 36.5, 35.2, 33.7, 31.7, 25.7, 14.9],
    [68.9, 68.9, 68.9, 68.7, 66.3, 63.9, 61.7, 57.2, 55.2, 53.7, 51.8, 48.7, 46.9, 45.0, 42.3, 34.3, 19.9],
    [103.4, 103.4, 103.4, 103.0, 99.5, 95.9, 92.7, 85.7, 82.6, 80.4, 77.6, 73.3, 70.0, 67.7, 63.4, 51.5, 29.8],
    [155.1, 155.1, 155.1, 154.6, 149.2, 143.9, 139.0, 128.6, 124.0, 120.7, 116.5, 109.8, 105.1, 101.4, 95.1, 77.2, 44.7],
    [258.6, 258.6, 258.6, 257.6, 248.7, 239.8, 231.8, 214.4, 206.6, 201.1, 194.1, 183.1, 175.1, 169.0, 158.2, 128.6, 74.5],
    [430.9, 430.9, 430.9, 429.4, 414.5, 399.6, 386.2, 357.1, 344.3, 335.3, 323.2, 304.9, 291.6, 281.8, 263.9, 214.4, 124.1],
];

/// Table 2-2.1 (Group 2.1 304/304H) working pressures, bar gauge.
const GROUP_2_1_BAR: [[f64; 17]; 7] = [
    [19.0, 19.0, 18.3, 15.7, 14.2, 13.2, 12.1, 10.2, 9.3, 8.4, 7.4, 6.5, 5.5, 4.6, 3.7, 2.8, 1.4],
    [49.6, 49.6, 47.8, 40.9, 37.0, 34.5, 32.5, 30.9, 30.2, 29.6, 29.0, 28.4, 28.0, 27.4, 26.9, 26.5, 24.4],
    [66.2, 66.2, 63.8, 54.5, 49.3, 46.0, 43.3, 41.2, 40.3, 39.5, 38.7, 37.9, 37.3, 36.5, 35.9, 35.3, 32.6],
    [99.3, 99.3, 95.6, 81.7, 74.0, 69.0, 65.0, 61.8, 60.4, 59.3, 58.1, 56.9, 56.0, 54.8, 53.9, 53.0, 48.9],
    [148.9, 148.9, 143.5, 122.6, 111.0, 103.4, 97.5, 92.7, 90.7, 88.9, 87.1, 85.3, 84.0, 82.2, 80.8, 79.5, 73.3],
    [248.2, 248.2, 239.1, 204.3, 185.0, 172.4, 162.4, 154.6, 151.1, 148.1, 145.2, 142.2, 140.0, 137.0, 134.7, 132.4, 122.1],
    [413.7, 413.7, 398.5, 340.4, 308.4, 287.3, 270.7, 257.6, 251.9, 246.9, 241.9, 237.0, 233.3, 228.4, 224.5, 220.7, 203.6],
];

/// Table 2-2.2 (Group 2.2 316/316H) working pressures, bar gauge.
const GROUP_2_2_BAR: [[f64; 17]; 7] = [
    [19.0, 19.0, 18.4, 16.2, 14.8, 13.7, 12.1, 10.2, 9.3, 8.4, 7.4, 6.5, 5.5, 4.6, 3.7, 2.8, 1.4],
    [49.6, 49.6, 48.1, 42.2, 38.5, 35.7, 33.4, 31.6, 30.9, 30.3, 29.9, 29.4, 29.1, 28.8, 28.7, 28.2, 25.2],
    [66.2, 66.2, 64.2, 56.3, 51.3, 47.6, 44.5, 42.2, 41.2, 40.4, 39.8, 39.2, 38.8, 38.4, 38.2, 37.6, 33.4],
    [99.3, 99.3, 96.2, 84.4, 77.0, 71.3, 66.8, 63.2, 61.8, 60.7, 59.8, 58.9, 58.3, 57.7, 57.3, 56.5, 50.0],
    [148.9, 148.9, 144.3, 126.6, 115.5, 107.0, 100.1, 94.9, 92.7, 91.0, 89.6, 88.3, 87.4, 86.5, 86.0, 84.7, 75.2],
    [248.2, 248.2, 240.6, 211.0, 192.5, 178.3, 166.9, 158.1, 154.4, 151.6, 149.4, 147.2, 145.7, 144.2, 143.4, 140.9, 125.5],
    [413.7, 413.7, 400.9, 351.6, 320.8, 297.2, 278.1, 263.5, 257.4, 252.7, 249.0, 245.3, 242.9, 240.4, 238.9, 235.0, 208.9],
];

/// Table 2-2.3 (Group 2.3 304L/316L) working pressures, bar gauge.
const GROUP_2_3_BAR: [[f64; 14]; 7] = [
    [15.9, 15.9, 15.3, 13.3, 12.0, 11.2, 10.5, 10.0, 9.3, 8.4, 7.4, 6.5, 5.5, 4.6],
    [41.4, 41.4, 40.0, 34.8, 31.4, 29.2, 27.5, 26.1, 25.5, 25.1, 24.8, 24.3, 23.9, 23.4],
    [55.2, 55.2, 53.4, 46.4, 41.9, 38.9, 36.6, 34.8, 34.0, 33.4, 33.0, 32.4, 31.8, 31.2],
    [82.7, 82.7, 80.0, 69.6, 62.8, 58.3, 54.9, 52.1, 51.0, 50.1, 49.5, 48.6, 47.7, 46.8],
    [124.1, 124.1, 120.1, 104.4, 94.2, 87.5, 82.4, 78.2, 76.4, 75.2, 74.3, 72.9, 71.6, 70.2],
    [206.8, 206.8, 200.1, 173.9, 157.0, 145.8, 137.3, 130.3, 127.4, 125.4, 123.8, 121.5, 119.3, 117.1],
    [344.7, 344.7, 333.5, 289.9, 261.6, 243.0, 228.9, 217.2, 212.3, 208.9, 206.3, 202.5, 198.8, 195.1],
];

fn interp_strict(xs: &[f64], ys: &[f64], x: f64) -> Option<f64> {
    if !x.is_finite() || xs.is_empty() || xs.len() != ys.len() {
        return None;
    }
    let last = xs.len() - 1;
    if x < xs[0] || x > xs[last] {
        return None;
    }
    if x == xs[0] {
        return Some(ys[0]);
    }
    for i in 1..xs.len() {
        if x <= xs[i] {
            let frac = (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
            return Some(ys[i - 1] + frac * (ys[i] - ys[i - 1]));
        }
    }
    Some(ys[last])
}

/// ASME B16.5 pressure-temperature working pressure rating in bar gauge, linearly
/// interpolated between tabulated temperatures. Returns `None` outside the material
/// group's tabulated temperature range.
pub fn b165_pressure_rating_bar(
    group: FlangeMaterialGroup,
    class: FlangeClass,
    temp_c: f64,
) -> Option<f64> {
    let idx = class.row_index();
    match group {
        FlangeMaterialGroup::Group1_1 => interp_strict(&B165_TEMPS_538_C, &GROUP_1_1_BAR[idx], temp_c),
        FlangeMaterialGroup::Group1_9 => interp_strict(&B165_TEMPS_538_C, &GROUP_1_9_BAR[idx], temp_c),
        FlangeMaterialGroup::Group2_1 => interp_strict(&B165_TEMPS_538_C, &GROUP_2_1_BAR[idx], temp_c),
        FlangeMaterialGroup::Group2_2 => interp_strict(&B165_TEMPS_538_C, &GROUP_2_2_BAR[idx], temp_c),
        FlangeMaterialGroup::Group2_3 => interp_strict(&B165_TEMPS_450_C, &GROUP_2_3_BAR[idx], temp_c),
    }
}

/// ASME B16.5 pressure-temperature working pressure rating in kPa gauge (`1 bar = 100 kPa`).
pub fn b165_pressure_rating_kpa(
    group: FlangeMaterialGroup,
    class: FlangeClass,
    temp_c: f64,
) -> Option<f64> {
    b165_pressure_rating_bar(group, class, temp_c).map(|bar| bar * 100.0)
}

// ---------------------------------------------------------------------------
// Kellogg Equivalent Pressure Method (Flange Leakage Check)
// ---------------------------------------------------------------------------

/// Flange gasket diameter and allowable pressure rating at design temperature.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlangeRating {
    /// Gasket reaction diameter `G` (m).
    pub gasket_diameter_m: f64,
    /// Allowable working pressure rating at design temperature (kPa).
    pub rating_kpa: f64,
}

/// Equivalent pressure increment (kPa) from external axial pull `F` (kN, positive tension;
/// compression is ignored) and bending moment `M` (kN·m) on gasket reaction diameter `G` (m):
///
/// `P_eq_ext = 4 * max(F, 0) / (pi * G^2) + 16 * |M| / (pi * G^3)`
pub fn equivalent_pressure_kpa(force_kn: f64, moment_knm: f64, gasket_diameter_m: f64) -> f64 {
    if !(gasket_diameter_m > 0.0 && gasket_diameter_m.is_finite()) {
        return 0.0;
    }
    let g = gasket_diameter_m;
    (16.0 * moment_knm.abs()) / (PI * g.powi(3)) + (4.0 * force_kn.max(0.0)) / (PI * g * g)
}

/// Total Kellogg equivalent pressure (kPa) including internal design pressure `P` (kPa):
///
/// `P_eq = P + 4 * max(F, 0) / (pi * G^2) + 16 * |M| / (pi * G^3)`
pub fn total_equivalent_pressure_kpa(
    pressure_kpa: f64,
    force_kn: f64,
    moment_knm: f64,
    gasket_diameter_m: f64,
) -> f64 {
    pressure_kpa + equivalent_pressure_kpa(force_kn, moment_knm, gasket_diameter_m)
}

/// End forces on a flange element (kN and kN·m).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlangeEndForces {
    pub element_id: usize,
    pub n_start: f64,
    pub n_end: f64,
    pub my_start: f64,
    pub my_end: f64,
    pub mz_start: f64,
    pub mz_end: f64,
}

/// Flange entry to evaluate for leakage.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlangeCheckInput {
    pub element_id: usize,
    pub rating: FlangeRating,
    pub pressure_kpa: f64,
}

/// Load case containing optional solved element end forces.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlangeLoadCase {
    pub label: String,
    pub forces: Option<Vec<FlangeEndForces>>,
}

/// Kellogg flange leakage evaluation row for one flange in one load case.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlangeLeakageRow {
    pub element_id: usize,
    pub label: String,
    pub force_kn: f64,
    pub moment_knm: f64,
    /// Equivalent pressure increment from external moment and axial pull (kPa).
    pub peq_kpa: f64,
    /// Total equivalent pressure `pressure_kpa + peq_kpa` (kPa).
    pub total_peq_kpa: f64,
    pub pressure_kpa: f64,
    pub rating_kpa: f64,
    /// Utilization ratio `(pressure_kpa + peq_kpa) / rating_kpa`.
    pub ratio: f64,
    pub passed: bool,
}

/// Evaluates Kellogg equivalent-pressure flange leakage across all flanges and load cases.
pub fn flange_leakage(
    flanges: &[FlangeCheckInput],
    cases: &[FlangeLoadCase],
) -> Vec<FlangeLeakageRow> {
    let mut rows = Vec::new();
    for c in cases {
        let Some(forces) = &c.forces else {
            continue;
        };
        let by_id: BTreeMap<usize, &FlangeEndForces> =
            forces.iter().map(|f| (f.element_id, f)).collect();
        for fl in flanges {
            let Some(&f) = by_id.get(&fl.element_id) else {
                continue;
            };
            if !(fl.rating.gasket_diameter_m > 0.0 && fl.rating.rating_kpa > 0.0) {
                continue;
            }
            let m_start = f.my_start.hypot(f.mz_start);
            let m_end = f.my_end.hypot(f.mz_end);
            let moment_knm = m_start.max(m_end);
            let force_kn = f.n_start.max(f.n_end);
            let peq_kpa = equivalent_pressure_kpa(force_kn, moment_knm, fl.rating.gasket_diameter_m);
            let total_peq_kpa = fl.pressure_kpa + peq_kpa;
            let ratio = total_peq_kpa / fl.rating.rating_kpa;
            rows.push(FlangeLeakageRow {
                element_id: fl.element_id,
                label: c.label.clone(),
                force_kn,
                moment_knm,
                peq_kpa,
                total_peq_kpa,
                pressure_kpa: fl.pressure_kpa,
                rating_kpa: fl.rating.rating_kpa,
                ratio,
                passed: ratio <= 1.0,
            });
        }
    }
    rows
}

// ---------------------------------------------------------------------------
// Bourdon Pressure Elongation Axial Strain & Thrust Force
// ---------------------------------------------------------------------------

/// Axial Bourdon strain for a closed-end straight pipe under internal gage pressure:
///
/// `eps_p = (P * D_m / (4 * t * E)) * (1 - 2 * nu)`
///
/// Pressure in kPa, `od_m` and `wall_m` in m, `e_mpa` in MPa.
pub fn pressure_strain(
    pressure_kpa: f64,
    od_m: f64,
    wall_m: f64,
    e_mpa: f64,
    nu: f64,
) -> f64 {
    if !(wall_m > 0.0
        && wall_m < 0.5 * od_m
        && e_mpa > 0.0
        && pressure_kpa.is_finite()
        && od_m.is_finite()
        && wall_m.is_finite()
        && e_mpa.is_finite()
        && nu.is_finite())
    {
        return 0.0;
    }
    ((pressure_kpa / 1000.0) * (od_m - wall_m)) / (4.0 * wall_m * e_mpa) * (1.0 - 2.0 * nu)
}

/// Closed-end internal pressure thrust force `F_p = P * A_bore = P * (pi/4) * ID^2` in kN
/// (`pressure_kpa` in kPa, `od_m` and `wall_m` in m).
pub fn pressure_thrust_kn(pressure_kpa: f64, od_m: f64, wall_m: f64) -> f64 {
    let id_m = od_m - 2.0 * wall_m;
    if !(id_m > 0.0 && wall_m > 0.0 && pressure_kpa.is_finite() && od_m.is_finite()) {
        return 0.0;
    }
    pressure_kpa * 0.25 * PI * id_m * id_m
}

/// Axial force (kN) developed in a fully axially restrained closed-end pipe due to Bourdon
/// pressure elongation: `F_b = E * A_metal * eps_p = P * (pi/4) * D_m^2 * (1 - 2 * nu)`.
pub fn bourdon_restrained_force_kn(
    pressure_kpa: f64,
    od_m: f64,
    wall_m: f64,
    nu: f64,
) -> f64 {
    if !(wall_m > 0.0
        && wall_m < 0.5 * od_m
        && pressure_kpa.is_finite()
        && od_m.is_finite()
        && nu.is_finite())
    {
        return 0.0;
    }
    let dm = od_m - wall_m;
    // A_metal = pi * dm * wall; E * A_metal * eps_p = pi * dm * wall * (P * dm / (4 * wall)) * (1 - 2*nu)
    pressure_kpa * 0.25 * PI * dm * dm * (1.0 - 2.0 * nu)
}

/// Source of pressure for a Bourdon equivalent-temperature conversion.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PressureSource {
    /// Thermal/operating condition case ID.
    Case(usize),
    /// Hydrostatic test per B31.3 §345.4.2.
    Hydro,
    /// Project default design pressure.
    Default,
}

/// Member parameters for Bourdon equivalent uniform temperature load generation.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BourdonMember {
    pub element_id: usize,
    pub od_m: f64,
    pub wall_m: f64,
    pub e_mpa: f64,
    pub nu: f64,
    pub alpha_per_c: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pressure_kpa: Option<f64>,
    #[serde(default)]
    pub pressure_by_case: BTreeMap<usize, f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sc_mpa: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sh_mpa: Option<f64>,
}

/// Project-level fallback pressure and allowables for Bourdon evaluation.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BourdonProjectSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pressure_kpa: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sc_mpa: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sh_mpa: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub test_allowable_mpa: Option<f64>,
}

/// Equivalent uniform temperature change representing Bourdon axial elongation on a member.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BourdonTempLoad {
    pub element_id: usize,
    pub dt_uniform_c: f64,
}

/// Converts Bourdon pressure elongation into an equivalent uniform temperature change
/// `dt = eps_p / alpha` for every member with positive pressure and thermal expansion.
pub fn bourdon_temperatures(
    members: &[BourdonMember],
    source: PressureSource,
    project: &BourdonProjectSettings,
) -> Vec<BourdonTempLoad> {
    let mut out = Vec::new();
    for m in members {
        if !(m.alpha_per_c > 0.0 && m.alpha_per_c.is_finite()) {
            continue;
        }
        let pressure_kpa = match source {
            PressureSource::Case(case_id) => m
                .pressure_by_case
                .get(&case_id)
                .copied()
                .or(m.pressure_kpa)
                .or(project.pressure_kpa),
            PressureSource::Default => m.pressure_kpa.or(project.pressure_kpa),
            PressureSource::Hydro => {
                let design_p = m.pressure_kpa.or(project.pressure_kpa);
                let sc = m.sc_mpa.or(project.sc_mpa);
                let sh = m.sh_mpa.or(project.sh_mpa);
                match (design_p, sc, sh) {
                    (Some(p), sc_opt, Some(sh_v)) => {
                        test_pressure_kpa(p, sc_opt, sh_v, project.test_allowable_mpa)
                    }
                    _ => None,
                }
            }
        };
        let Some(p) = pressure_kpa else {
            continue;
        };
        if p == 0.0 {
            continue;
        }
        let strain = pressure_strain(p, m.od_m, m.wall_m, m.e_mpa, m.nu);
        if strain != 0.0 {
            out.push(BourdonTempLoad {
                element_id: m.element_id,
                dt_uniform_c: strain / m.alpha_per_c,
            });
        }
    }
    out
}

// ---------------------------------------------------------------------------
// ASME B31.3 §304.1.2 / §304.2.1 Pressure Design, MAWP, and §345.4.2 Hydrotest
// ---------------------------------------------------------------------------

/// Input for ASME B31.3 §304.1.2 straight pipe or §304.2.1 bend pressure design thickness.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PressureDesignInput {
    pub od_m: f64,
    pub wall_m: f64,
    /// Bend centerline radius `R1` (m) for eq. (3c); `None` for straight pipe.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bend_radius_m: Option<f64>,
    /// Internal design gage pressure (kPa).
    pub pressure_kpa: f64,
    /// Basic allowable stress `S` at design temperature (MPa).
    pub s_mpa: f64,
    /// Quality factor `E` (Table A-1A).
    pub e_quality: f64,
    /// Weld joint strength reduction factor `W` (§302.3.5).
    pub w_weld: f64,
    /// Temperature coefficient `Y` (Table 304.1.1).
    pub y_coeff: f64,
    /// Corrosion, erosion, and mechanical allowance `c` (m).
    pub allowance_m: f64,
    /// Mill under-tolerance fraction (e.g., `0.125` for 12.5%).
    pub mill_tolerance: f64,
}

/// Output of ASME B31.3 §304.1.2 / §304.2.1 pressure design evaluation.
/// For a bend, one uniform minimum finished wall is checked at the governing intrados.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PressureDesign {
    /// Pressure design thickness `t` (m).
    pub t_m: f64,
    /// Minimum required thickness `tm = t + c` (m).
    pub tm_m: f64,
    /// Available wall after mill under-tolerance `wall * (1 - mill_tolerance)` (m).
    pub available_m: f64,
    /// Bend intrados factor `I` per eq. (3d) (`1.0` for straight pipe).
    pub intrados_i: f64,
    /// Maximum allowable working pressure at design temperature (kPa) from the thin-wall equation.
    pub mawp_kpa: Option<f64>,
    /// Whether thin-wall equations (3a)/(3c) apply (`t < D/6` and `P / (S*E) <= 0.385`).
    pub in_range: bool,
    /// `Some(available >= tm)` when `in_range`, `None` outside code equation limits.
    pub pass: Option<bool>,
}

/// ASME B31.3 eq. (3d) bend intrados thickness factor `I = (4*R1/D - 1) / (4*R1/D - 2)`.
/// Returns NaN for invalid geometry or a radius at or inside `D/2`.
pub fn intrados_factor(bend_radius_m: f64, od_m: f64) -> f64 {
    let r = 4.0 * (bend_radius_m / od_m);
    if od_m > 0.0 && r.is_finite() && r > 2.0 {
        (r - 1.0) / (r - 2.0)
    } else {
        f64::NAN
    }
}

/// Maximum allowable working pressure (MAWP) in kPa per ASME B31.3 §304.1.2 / §304.2.1
/// by inverting eqs. (3a)/(3c) on the corroded minimum wall `t_avail = wall*(1 - tol) - c`:
///
/// `MAWP = (2 * t_avail * S * E * W / I) / (D - 2 * t_avail * Y)`
/// Returns `None` when the inverted pressure or net wall is outside the thin-wall domain.
#[allow(clippy::too_many_arguments)]
pub fn mawp_kpa(
    od_m: f64,
    wall_m: f64,
    bend_radius_m: Option<f64>,
    s_mpa: f64,
    e_quality: f64,
    w_weld: f64,
    y_coeff: f64,
    allowance_m: f64,
    mill_tolerance: f64,
) -> Option<f64> {
    if !(od_m > 0.0
        && wall_m > 0.0
        && s_mpa > 0.0
        && e_quality > 0.0
        && w_weld > 0.0
        && y_coeff >= 0.0
        && allowance_m >= 0.0
        && (0.0..1.0).contains(&mill_tolerance))
    {
        return None;
    }
    let t_avail = wall_m * (1.0 - mill_tolerance) - allowance_m;
    if !(t_avail > 0.0) {
        return Some(0.0);
    }
    let i = bend_radius_m.map_or(1.0, |r| intrados_factor(r, od_m));
    let denom = od_m - 2.0 * t_avail * y_coeff;
    if !(denom > 0.0 && denom.is_finite()) {
        return None;
    }
    let se_mpa = s_mpa * e_quality;
    let p_mpa = (2.0 * t_avail * (se_mpa * w_weld / i)) / denom;
    piping_ir::pressure_design::thin_wall_equation_applies(p_mpa, se_mpa, t_avail, od_m)
        .then_some(p_mpa * 1000.0)
}

/// Evaluates ASME B31.3 §304.1.2 / §304.2.1 pressure design wall thickness and MAWP.
pub fn pressure_design(p: &PressureDesignInput) -> Option<PressureDesign> {
    let p_mpa = p.pressure_kpa / 1000.0;
    if !(p.od_m > 0.0
        && p.wall_m > 0.0
        && p_mpa >= 0.0
        && p.s_mpa > 0.0
        && p.e_quality > 0.0
        && p.w_weld > 0.0
        && p.y_coeff >= 0.0
        && p.allowance_m >= 0.0
        && (0.0..1.0).contains(&p.mill_tolerance)
        && p.od_m.is_finite()
        && p.wall_m.is_finite()
        && p_mpa.is_finite()
        && p.s_mpa.is_finite()
        && p.e_quality.is_finite()
        && p.w_weld.is_finite()
        && p.y_coeff.is_finite()
        && p.allowance_m.is_finite())
    {
        return None;
    }
    let intrados_i = p.bend_radius_m.map_or(1.0, |r| intrados_factor(r, p.od_m));
    if !intrados_i.is_finite() {
        return None;
    }
    let se_mpa = p.s_mpa * p.e_quality;
    let t_m = crate::b31j::internal_pressure_thickness(p_mpa, p.od_m, se_mpa * p.w_weld / intrados_i, p.y_coeff);
    let tm_m = t_m + p.allowance_m;
    let available_m = p.wall_m * (1.0 - p.mill_tolerance);
    let in_range = piping_ir::pressure_design::thin_wall_equation_applies(p_mpa, se_mpa, t_m, p.od_m);
    let mawp = mawp_kpa(
        p.od_m,
        p.wall_m,
        p.bend_radius_m,
        p.s_mpa,
        p.e_quality,
        p.w_weld,
        p.y_coeff,
        p.allowance_m,
        p.mill_tolerance,
    );
    Some(PressureDesign {
        t_m,
        tm_m,
        available_m,
        intrados_i,
        mawp_kpa: mawp,
        in_range,
        pass: if in_range {
            Some(available_m >= tm_m)
        } else {
            None
        },
    })
}

/// Input for the ASME B31.3 §304.2.3 pressure design of a miter bend.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MiterPressureInput {
    pub od_m: f64,
    /// Nominal wall (m); r2 is the mean radius on it.
    pub wall_m: f64,
    /// Number of miter joints (1 is a single miter bend).
    pub joints: u32,
    /// Angle of the miter cut θ (rad); each joint turns the pipe by α = 2θ.
    pub cut_angle_rad: f64,
    /// Effective radius R1 (m), for multiple miters.
    pub effective_radius_m: f64,
    /// Internal design gage pressure (kPa).
    pub pressure_kpa: f64,
    pub s_mpa: f64,
    pub e_quality: f64,
    pub w_weld: f64,
    /// Allowance `c` (m).
    pub allowance_m: f64,
    /// Mill under-tolerance fraction: T is the minimum wall `wall·(1 − tolerance)`.
    pub mill_tolerance: f64,
}

/// ASME B31.3 §304.2.3 pressure design of a miter bend.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MiterPressureDesign {
    pub joints: u32,
    /// Angle of the miter cut θ (deg).
    pub cut_angle_deg: f64,
    /// Internal design gage pressure (kPa).
    pub pressure_kpa: f64,
    /// Maximum allowable internal pressure P_m (kPa): the lesser of eqs. (4a) and (4b) for
    /// multiple miters, eq. (4a) or (4c) for a single miter. `None` for multiple miters with
    /// θ above 22.5°, where the equations do not apply.
    pub pm_kpa: Option<f64>,
    /// Equation that gives `pm_kpa`.
    pub governing_equation: Option<MiterPressureEquation>,
    /// Smallest effective radius R1 of eq. (5) (m), for multiple miters.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub r1_min_m: Option<f64>,
    /// Effective radius R1 of the bend (m), for multiple miters.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub r1_m: Option<f64>,
    /// Distance M (m) of §304.2.3(c) over which the wall T must extend from the inside crotch
    /// of the end miter welds.
    pub m_m: f64,
    /// `Some(P ≤ P_m and R1 ≥ eq. (5))`; `None` when the equations do not apply.
    pub pass: Option<bool>,
}

/// Equation of ASME B31.3 §304.2.3 that gives a miter bend's P_m.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum MiterPressureEquation {
    #[serde(rename = "4a")]
    Eq4a,
    #[serde(rename = "4b")]
    Eq4b,
    #[serde(rename = "4c")]
    Eq4c,
}

impl MiterPressureDesign {
    /// P_m / P, the margin used to pick the governing condition (infinite without pressure).
    pub fn margin(&self) -> f64 {
        match self.pm_kpa {
            Some(pm) if self.pressure_kpa > 0.0 => pm / self.pressure_kpa,
            Some(_) => f64::INFINITY,
            None => f64::NEG_INFINITY,
        }
    }
}

/// ASME B31.3-2022 eq. (5) constant A (mm) for the corroded wall `t_c = T − c` (mm), SI table.
fn miter_eq5_a_mm(t_c_mm: f64) -> f64 {
    if t_c_mm <= 13.0 {
        25.0
    } else if t_c_mm < 22.0 {
        2.0 * t_c_mm
    } else {
        2.0 * t_c_mm / 3.0 + 30.0
    }
}

/// ASME B31.3-2022 §304.2.3 maximum allowable internal pressure of a miter bend:
/// - multiple miters: the lesser of eq. (4a)
///   `P_m = SEW(T−c)/r2 · (T−c)/[(T−c) + 0.643 tan θ √(r2(T−c))]` and eq. (4b)
///   `P_m = SEW(T−c)/r2 · (R1 − r2)/(R1 − 0.5 r2)`, not applicable when θ > 22.5°;
/// - single miter: eq. (4a) for θ ≤ 22.5°, else eq. (4c), which has 1.25 for 0.643.
///
/// R1 must not be less than eq. (5), `A/tan θ + D/2`. T is the minimum wall
/// `wall·(1 − mill tolerance)` and r2 the mean radius on the nominal wall. Returns `None` for
/// invalid input or an angular offset α = 2θ of 3° or less, which is not a miter bend.
pub fn miter_pressure_design(p: &MiterPressureInput) -> Option<MiterPressureDesign> {
    let theta = p.cut_angle_rad;
    if !(p.od_m > 0.0
        && p.wall_m > 0.0
        && p.wall_m < 0.5 * p.od_m
        && p.joints >= 1
        && theta > 0.0
        && theta < std::f64::consts::FRAC_PI_2
        && p.pressure_kpa >= 0.0
        && p.s_mpa > 0.0
        && p.e_quality > 0.0
        && p.w_weld > 0.0
        && p.allowance_m >= 0.0
        && (0.0..1.0).contains(&p.mill_tolerance)
        && p.pressure_kpa.is_finite()
        && p.s_mpa.is_finite())
    {
        return None;
    }
    if (2.0 * theta).to_degrees() <= 3.0 {
        return None;
    }
    let r2 = 0.5 * (p.od_m - p.wall_m);
    let t = p.wall_m * (1.0 - p.mill_tolerance);
    let tc = t - p.allowance_m;
    let multiple = p.joints >= 2;
    let r1 = p.effective_radius_m;
    let m_m = (2.5 * (r2 * t).sqrt()).max(if multiple { theta.tan() * (r1 - r2) } else { 0.0 });
    let theta_deg = theta.to_degrees();
    let mut out = MiterPressureDesign {
        joints: p.joints,
        cut_angle_deg: theta_deg,
        pressure_kpa: p.pressure_kpa,
        pm_kpa: None,
        governing_equation: None,
        r1_min_m: None,
        r1_m: multiple.then_some(r1),
        m_m,
        pass: None,
    };
    if tc <= 0.0 {
        out.pm_kpa = Some(0.0);
        out.pass = Some(p.pressure_kpa <= 0.0);
        return Some(out);
    }
    let base_mpa = p.s_mpa * p.e_quality * p.w_weld * tc / r2;
    let shell = |coeff: f64| base_mpa * tc / (tc + coeff * theta.tan() * (r2 * tc).sqrt());
    let over_limit = theta_deg > 22.5 + 1e-9;
    let (pm_mpa, eq) = if multiple {
        if over_limit {
            return Some(out);
        }
        let p4a = shell(0.643);
        let p4b = if r1 > 0.5 * r2 { base_mpa * (r1 - r2) / (r1 - 0.5 * r2) } else { 0.0 };
        if p4b < p4a {
            (p4b.max(0.0), MiterPressureEquation::Eq4b)
        } else {
            (p4a, MiterPressureEquation::Eq4a)
        }
    } else if over_limit {
        (shell(1.25), MiterPressureEquation::Eq4c)
    } else {
        (shell(0.643), MiterPressureEquation::Eq4a)
    };
    let r1_ok = if multiple {
        let r1_min = miter_eq5_a_mm(tc * 1000.0) / 1000.0 / theta.tan() + 0.5 * p.od_m;
        out.r1_min_m = Some(r1_min);
        r1 >= r1_min * (1.0 - 1e-9)
    } else {
        true
    };
    out.pm_kpa = Some(pm_mpa * 1000.0);
    out.governing_equation = Some(eq);
    out.pass = Some(p.pressure_kpa <= pm_mpa * 1000.0 && r1_ok);
    Some(out)
}

/// Hydrostatic test pressure per ASME B31.3 §345.4.2 eq. (24), kPa:
/// `P_T = max(1.5 * P, 1.5 * P * S_T / S_h)`, where `S_T` defaults to `S_c`.
pub fn test_pressure_kpa(
    design_pressure_kpa: f64,
    sc_mpa: Option<f64>,
    sh_mpa: f64,
    test_allowable_mpa: Option<f64>,
) -> Option<f64> {
    let st = test_allowable_mpa.or(sc_mpa)?;
    if !(design_pressure_kpa > 0.0
        && sh_mpa > 0.0
        && st.is_finite()
        && design_pressure_kpa.is_finite()
        && sh_mpa.is_finite())
    {
        return None;
    }
    let min_pt = 1.5 * design_pressure_kpa;
    Some(min_pt.max(min_pt * st / sh_mpa))
}

/// Hydrostatic test check result for one pipe size.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HydrotestRow {
    pub od_m: f64,
    pub wall_m: f64,
    /// Minimum hydrostatic test gage pressure `P_T` (kPa).
    pub pt_kpa: f64,
    /// Circumferential hoop stress at `P_T` on minimum wall `P_T * D / (2 * t_min)` (MPa).
    pub hoop_mpa: f64,
    /// Pressure at which hoop stress reaches yield strength `S_y` (kPa), if `S_y` provided.
    pub yield_pressure_kpa: Option<f64>,
    /// Whether `P_T <= yield_pressure_kpa` (§345.2.1(a)), if `S_y` provided.
    pub within_yield: Option<bool>,
}

/// Evaluates hydrostatic test hoop stress and §345.2.1(a) yield ceiling for a pipe size.
pub fn hydrotest_check(
    od_m: f64,
    wall_m: f64,
    pt_kpa: f64,
    mill_tolerance: f64,
    test_yield_mpa: Option<f64>,
) -> Option<HydrotestRow> {
    let t_min = wall_m * (1.0 - mill_tolerance);
    if !(od_m > 0.0 && t_min > 0.0 && pt_kpa > 0.0 && od_m.is_finite() && t_min.is_finite()) {
        return None;
    }
    let hoop_mpa = (pt_kpa / 1000.0) * od_m / (2.0 * t_min);
    let yield_pressure_kpa = test_yield_mpa
        .filter(|&sy| sy > 0.0 && sy.is_finite())
        .map(|sy| (sy * 2.0 * t_min / od_m) * 1000.0);
    let within_yield = yield_pressure_kpa.map(|yp| pt_kpa <= yp);
    Some(HydrotestRow {
        od_m,
        wall_m,
        pt_kpa,
        hoop_mpa,
        yield_pressure_kpa,
        within_yield,
    })
}

// ---------------------------------------------------------------------------
// API 520 Part II Eq. (1): Open PSV Relief Reaction Thrust Force
// ---------------------------------------------------------------------------

/// Choked-gas open relief valve discharge conditions for API 520 Part II eq. (1).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PsvDischarge {
    /// Mass flow rate `W` (kg/s).
    pub flow_kg_s: f64,
    /// Ratio of specific heats `k = Cp / Cv`.
    pub k: f64,
    /// Flowing gas temperature at outlet `T` (K).
    pub temperature_k: f64,
    /// Molecular weight `M` (kg/kmol).
    pub molecular_weight: f64,
    /// Discharge outlet area `A` (mm^2).
    pub area_mm2: f64,
    /// Static gage pressure at outlet `P` (bar gauge).
    pub pressure_barg: f64,
}

/// Reaction thrust force (kN) of an open gas relief valve discharging to atmosphere per
/// API 520 Part II eq. (1) SI form:
///
/// `F (N) = 129 * W * sqrt(k * T / ((k + 1) * M)) + 0.1 * A * P`
pub fn psv_thrust_kn(d: &PsvDischarge) -> Option<f64> {
    if !(d.flow_kg_s >= 0.0
        && d.k > 0.0
        && d.temperature_k > 0.0
        && d.molecular_weight > 0.0
        && d.area_mm2 >= 0.0
        && d.pressure_barg >= 0.0
        && d.flow_kg_s.is_finite()
        && d.k.is_finite()
        && d.temperature_k.is_finite()
        && d.molecular_weight.is_finite()
        && d.area_mm2.is_finite()
        && d.pressure_barg.is_finite())
    {
        return None;
    }
    let newtons = 129.0 * d.flow_kg_s * ((d.k * d.temperature_k) / ((d.k + 1.0) * d.molecular_weight)).sqrt()
        + 0.1 * d.area_mm2 * d.pressure_barg;
    Some(newtons / 1000.0)
}

// ---------------------------------------------------------------------------
// Sustained Pipe Sag & Drainage Slope Check
// ---------------------------------------------------------------------------

/// Vertical nodal displacement entry (Z up, meters).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NodeVerticalDisp {
    pub node_id: usize,
    pub uz_m: f64,
}

/// Maximum downward sustained displacement among evaluated nodes.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorstSag {
    pub node_id: usize,
    pub sag_m: f64,
}

/// Summary of sustained vertical pipe sag against a project limit.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SagResult {
    pub worst: Option<WorstSag>,
    /// Node IDs whose downward sag exceeds `limit_m`, sorted lowest `uz` first.
    pub over: Vec<usize>,
}

/// Evaluates sustained pipe sag (`-uz_m`, with Z positive upward) against `limit_m`.
pub fn sustained_sag(displacements: &[NodeVerticalDisp], limit_m: f64) -> SagResult {
    let mut worst: Option<WorstSag> = None;
    for d in displacements {
        let sag = -d.uz_m;
        if sag > worst.map(|w| w.sag_m).unwrap_or(0.0) {
            worst = Some(WorstSag {
                node_id: d.node_id,
                sag_m: sag,
            });
        }
    }
    let mut exceeding: Vec<NodeVerticalDisp> = displacements
        .iter()
        .copied()
        .filter(|d| -d.uz_m > limit_m)
        .collect();
    exceeding.sort_by(|a, b| {
        a.uz_m
            .total_cmp(&b.uz_m)
            .then_with(|| a.node_id.cmp(&b.node_id))
    });
    SagResult {
        worst,
        over: exceeding.into_iter().map(|d| d.node_id).collect(),
    }
}

/// Drainage slope verification for a sloped pipe span accounting for midspan sag.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DrainageSlopeCheck {
    pub from_node: usize,
    pub to_node: usize,
    pub span_m: f64,
    /// Design slope `elevation_drop_m / span_m` (dimensionless, m/m).
    pub nominal_slope: f64,
    /// Minimum local downward slope along a parabolic sagged span: `nominal_slope - 4 * sag_mid / span`.
    pub effective_slope: f64,
    /// Required minimum free-draining slope (e.g. `0.005` for 1:200 or `0.01` for 1:100).
    pub min_slope: f64,
    /// True if `effective_slope <= 0.0` (slope reversal creates a liquid pocket).
    pub liquid_pocket: bool,
    /// True if `effective_slope >= min_slope` and no liquid pocket forms.
    pub passes: bool,
}

/// Checks whether a pipe span remains free-draining under midspan downward sag `sag_mid_m`.
///
/// For a parabolic deflection curve `w(x) = 4 * sag * (x/L) * (1 - x/L)`, the worst local
/// counter-slope at the downstream support is `4 * sag / L`, giving an effective minimum
/// drainage slope of `elevation_drop_m / span_m - 4 * sag_mid_m / span_m`.
pub fn check_drainage_slope(
    from_node: usize,
    to_node: usize,
    span_m: f64,
    elevation_drop_m: f64,
    sag_mid_m: f64,
    min_slope: f64,
) -> Option<DrainageSlopeCheck> {
    if !(span_m > 0.0
        && sag_mid_m >= 0.0
        && min_slope >= 0.0
        && span_m.is_finite()
        && elevation_drop_m.is_finite()
        && sag_mid_m.is_finite()
        && min_slope.is_finite())
    {
        return None;
    }
    let nominal_slope = elevation_drop_m / span_m;
    let effective_slope = nominal_slope - (4.0 * sag_mid_m) / span_m;
    let liquid_pocket = effective_slope <= 0.0;
    let passes = !liquid_pocket && effective_slope >= min_slope;
    Some(DrainageSlopeCheck {
        from_node,
        to_node,
        span_m,
        nominal_slope,
        effective_slope,
        min_slope,
        liquid_pocket,
        passes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_close(actual: f64, expected: f64, tol: f64) {
        assert!(
            (actual - expected).abs() <= tol,
            "actual {actual} != expected {expected} (tol {tol})"
        );
    }

    #[test]
    fn flange_joint_sifs_and_note13_wall_check() {
        assert_eq!(flange_sif(FlangeJoint::WeldingNeck, false), 1.0);
        assert_eq!(flange_sif(FlangeJoint::SlipOnDouble, false), 1.2);
        assert_eq!(flange_sif(FlangeJoint::SlipOnSingle, false), 1.3);
        assert_eq!(flange_sif(FlangeJoint::SocketWelded, false), 1.3);
        assert_eq!(flange_sif(FlangeJoint::SocketWelded, true), 2.1);
        assert_eq!(flange_sif(FlangeJoint::LapJoint, false), 1.6);
        assert_eq!(flange_sif(FlangeJoint::Threaded, false), 2.3);

        let lap = flange_end_sif(FlangeJoint::LapJoint, false);
        assert_eq!([lap.i, lap.i_in, lap.i_out, lap.i_t], [1.6, 1.6, 1.6, 1.6]);
        assert_close(lap.i_sustained, 1.2, 1e-12);
        assert_eq!(lap.source, EndSifSource::Flange);

        // B31J Note (13): lesser of Sch 40 and STD
        assert!(!thinner_than_standard_wall(0.32385, 0.01031));
        assert!(!thinner_than_standard_wall(0.32385, 0.00953));
        assert!(thinner_than_standard_wall(0.32385, 0.00838));
        assert!(!thinner_than_standard_wall(0.21908, 0.00818));
        assert!(thinner_than_standard_wall(0.21908, 0.00635));
        assert!(thinner_than_standard_wall(0.1234, 0.02));

        // Harsher merge keeps tee plane
        let tee = EndSif {
            i: 3.0,
            i_in: 3.0,
            i_out: 1.2,
            i_t: 2.0,
            i_sustained: 2.25,
            source: EndSifSource::TeeRun,
            in_plane: Some([1.0, 0.0]),
        };
        let merged = harsher_end_sif(Some(tee), Some(flange_end_sif(FlangeJoint::Threaded, false))).unwrap();
        assert_eq!(merged.i, 3.0);
        assert_eq!(merged.i_out, 2.3);
        assert_eq!(merged.i_t, 2.3);
        assert_eq!(merged.in_plane, Some([1.0, 0.0]));
    }

    #[test]
    fn b165_pressure_temperature_ratings_all_classes_and_groups() {
        // Group 1.1 (A105) at 38 C: Class 150 = 19.6 bar (1960 kPa), Class 300 = 51.1 bar, Class 600 = 102.1 bar
        assert_close(
            b165_pressure_rating_kpa(FlangeMaterialGroup::Group1_1, FlangeClass::Class150, 38.0).unwrap(),
            1960.0,
            1e-9,
        );
        assert_close(
            b165_pressure_rating_kpa(FlangeMaterialGroup::Group1_1, FlangeClass::Class300, 38.0).unwrap(),
            5110.0,
            1e-9,
        );
        assert_close(
            b165_pressure_rating_kpa(FlangeMaterialGroup::Group1_1, FlangeClass::Class600, 200.0).unwrap(),
            8760.0,
            1e-9,
        );
        // Linear interpolation at 125 C between 100 C (17.7 bar) and 150 C (15.8 bar) = 16.75 bar
        assert_close(
            b165_pressure_rating_bar(FlangeMaterialGroup::Group1_1, FlangeClass::Class150, 125.0).unwrap(),
            16.75,
            1e-9,
        );
        // Class monotonicity at 200 C across all 7 classes
        let classes = [
            FlangeClass::Class150,
            FlangeClass::Class300,
            FlangeClass::Class400,
            FlangeClass::Class600,
            FlangeClass::Class900,
            FlangeClass::Class1500,
            FlangeClass::Class2500,
        ];
        for grp in [
            FlangeMaterialGroup::Group1_1,
            FlangeMaterialGroup::Group1_9,
            FlangeMaterialGroup::Group2_1,
            FlangeMaterialGroup::Group2_2,
            FlangeMaterialGroup::Group2_3,
        ] {
            let mut prev = 0.0;
            for cls in classes {
                let r = b165_pressure_rating_bar(grp, cls, 200.0).unwrap();
                assert!(r > prev);
                prev = r;
            }
        }
        // Out of temperature bounds returns None
        assert_eq!(
            b165_pressure_rating_bar(FlangeMaterialGroup::Group1_1, FlangeClass::Class300, -40.0),
            None
        );
        assert_eq!(
            b165_pressure_rating_bar(FlangeMaterialGroup::Group2_3, FlangeClass::Class300, 500.0),
            None
        );
    }

    #[test]
    fn kellogg_equivalent_pressure_and_flange_leakage() {
        let g = 0.25;
        assert_close(
            equivalent_pressure_kpa(0.0, 10.0, g),
            (16.0 * 10.0) / (PI * g.powi(3)),
            1e-9,
        );
        assert_close(
            equivalent_pressure_kpa(50.0, 0.0, g),
            (4.0 * 50.0) / (PI * g * g),
            1e-9,
        );
        assert_eq!(equivalent_pressure_kpa(-50.0, 0.0, g), 0.0);

        let rows = flange_leakage(
            &[FlangeCheckInput {
                element_id: 7,
                rating: FlangeRating {
                    gasket_diameter_m: 0.25,
                    rating_kpa: 5000.0,
                },
                pressure_kpa: 2000.0,
            }],
            &[
                FlangeLoadCase {
                    label: "OPE1".into(),
                    forces: Some(vec![FlangeEndForces {
                        element_id: 7,
                        n_start: 20.0,
                        n_end: 20.0,
                        my_start: 3.0,
                        my_end: 0.0,
                        mz_start: 4.0,
                        mz_end: 2.0,
                    }]),
                },
                FlangeLoadCase {
                    label: "SUS".into(),
                    forces: None,
                },
            ],
        );
        assert_eq!(rows.len(), 1);
        let peq = equivalent_pressure_kpa(20.0, 5.0, 0.25);
        assert_close(rows[0].moment_knm, 5.0, 1e-12);
        assert_close(rows[0].ratio, (2000.0 + peq) / 5000.0, 1e-12);
    }

    #[test]
    fn bourdon_pressure_strain_thrust_and_equivalent_temperatures() {
        let (p, od, t, e, nu) = (2000.0, 0.21908, 0.00818, 202_300.0, 0.3);
        let dm = od - t;
        let sl = (p / 1000.0) * dm / (4.0 * t);
        let sh = (p / 1000.0) * dm / (2.0 * t);
        let eps = pressure_strain(p, od, t, e, nu);
        assert_close(eps, (sl - nu * sh) / e, 1e-15);
        assert_close(eps, 2.549e-5, 1e-8);
        assert_eq!(pressure_strain(2000.0, 0.2, 0.01, 200_000.0, 0.5), 0.0);

        let thrust = pressure_thrust_kn(p, od, t);
        let id = od - 2.0 * t;
        assert_close(thrust, p * 0.25 * PI * id * id, 1e-12);

        let restrained = bourdon_restrained_force_kn(p, od, t, nu);
        let a_metal = PI * dm * t;
        assert_close(restrained, e * 1000.0 * a_metal * eps, 1e-9);

        let m = BourdonMember {
            element_id: 4,
            od_m: 0.2,
            wall_m: 0.01,
            e_mpa: 200_000.0,
            nu: 0.3,
            alpha_per_c: 1.2e-5,
            pressure_kpa: Some(1000.0),
            pressure_by_case: BTreeMap::from([(7, 3000.0)]),
            sc_mpa: Some(144.0),
            sh_mpa: Some(120.0),
        };
        let proj = BourdonProjectSettings {
            pressure_kpa: Some(500.0),
            sc_mpa: Some(138.0),
            sh_mpa: Some(138.0),
            test_allowable_mpa: None,
        };
        let hot = bourdon_temperatures(std::slice::from_ref(&m), PressureSource::Case(7), &proj);
        assert_close(
            hot[0].dt_uniform_c * 1.2e-5,
            pressure_strain(3000.0, 0.2, 0.01, 200_000.0, 0.3),
            1e-15,
        );
        // Hydrostatic test: 1.5 * 1000 * 144 / 120 = 1800 kPa
        let hydro = bourdon_temperatures(&[m], PressureSource::Hydro, &proj);
        assert_close(
            hydro[0].dt_uniform_c * 1.2e-5,
            pressure_strain(1800.0, 0.2, 0.01, 200_000.0, 0.3),
            1e-15,
        );
    }

    #[test]
    fn b313_pressure_design_mawp_and_hydrotest() {
        let app_s = PressureDesignInput {
            od_m: 0.4064,
            wall_m: 0.00953,
            bend_radius_m: None,
            pressure_kpa: 3450.0,
            s_mpa: 130.8,
            e_quality: 1.0,
            w_weld: 1.0,
            y_coeff: 0.4,
            allowance_m: 0.00159,
            mill_tolerance: 0.125,
        };
        let r = pressure_design(&app_s).unwrap();
        assert_close(r.t_m * 1000.0, 5.304, 1e-3);
        assert_close(r.tm_m * 1000.0, 6.894, 1e-3);
        assert_close(r.available_m * 1000.0, 8.339, 1e-3);
        assert_eq!(r.intrados_i, 1.0);
        assert!(r.in_range);
        assert_eq!(r.pass, Some(true));

        // MAWP round-trip: at pressure = MAWP, tm_m == available_m
        let mawp = r.mawp_kpa.unwrap();
        let at_mawp = pressure_design(&PressureDesignInput {
            pressure_kpa: mawp,
            ..app_s
        })
        .unwrap();
        assert_close(at_mawp.tm_m, at_mawp.available_m, 1e-12);

        // Bend intrados eq. (3c) & (3d)
        assert_close(intrados_factor(0.6096, 0.4064), 1.25, 1e-12);
        let bend = pressure_design(&PressureDesignInput {
            bend_radius_m: Some(0.6096),
            ..app_s
        })
        .unwrap();
        assert_close(bend.tm_m * 1000.0, 8.202, 1e-3);
        assert_eq!(bend.pass, Some(true));

        // Hydrotest §345.4.2
        let pt = test_pressure_kpa(3450.0, Some(138.0), 130.8, None).unwrap();
        assert_close(pt, 1.5 * 3450.0 * 138.0 / 130.8, 1e-6);
        let h = hydrotest_check(0.4064, 0.00953, pt, 0.125, Some(240.0)).unwrap();
        assert_eq!(h.within_yield, Some(true));
        let h_low = hydrotest_check(0.4064, 0.00953, pt, 0.125, Some(100.0)).unwrap();
        assert_eq!(h_low.within_yield, Some(false));
    }

    #[test]
    fn thin_wall_mawp_is_unavailable_outside_the_code_limits() {
        let base = PressureDesignInput {
            od_m: 0.3,
            wall_m: 0.06,
            bend_radius_m: None,
            pressure_kpa: 38_500.0,
            s_mpa: 100.0,
            e_quality: 1.0,
            w_weld: 1.0,
            y_coeff: 0.5,
            allowance_m: 0.0,
            mill_tolerance: 0.0,
        };
        let at_limit = pressure_design(&base).unwrap();
        assert!(at_limit.in_range);
        assert_eq!(at_limit.mawp_kpa, None);
        let high_pressure = pressure_design(&PressureDesignInput {
            pressure_kpa: 38_501.0,
            ..base
        }).unwrap();
        assert_eq!(high_pressure.pass, None);

        let thick_wall = pressure_design(&PressureDesignInput {
            od_m: 0.6,
            wall_m: 0.1,
            pressure_kpa: 25_000.0,
            w_weld: 0.75,
            y_coeff: 0.0,
            ..base
        }).unwrap();
        assert_eq!(thick_wall.pass, None);
        assert_eq!(thick_wall.mawp_kpa, None);
    }

    #[test]
    fn inadmissible_bend_radius_is_not_rated_as_straight_pipe() {
        let p = PressureDesignInput {
            od_m: 0.3,
            wall_m: 0.01,
            bend_radius_m: Some(0.15),
            pressure_kpa: 1_000.0,
            s_mpa: 100.0,
            e_quality: 1.0,
            w_weld: 1.0,
            y_coeff: 0.4,
            allowance_m: 0.0,
            mill_tolerance: 0.0,
        };
        assert!(pressure_design(&p).is_none());
    }

    #[test]
    fn psv_thrust_and_sag_drainage_checks() {
        let steam = PsvDischarge {
            flow_kg_s: 10.0,
            k: 1.3,
            temperature_k: 500.0,
            molecular_weight: 18.0,
            area_mm2: 20_000.0,
            pressure_barg: 2.0,
        };
        let f_full = psv_thrust_kn(&steam).unwrap();
        let f_zero_p = psv_thrust_kn(&PsvDischarge {
            pressure_barg: 0.0,
            ..steam
        })
        .unwrap();
        assert_close(f_full - f_zero_p, (0.1 * 20_000.0 * 2.0) / 1000.0, 1e-12);
        // Customary units cross-check (lbf -> kN)
        let w_lbh = 10.0 * 3600.0 / 0.453_592_37;
        let t_r: f64 = 500.0 * 1.8;
        let a_in2: f64 = 20_000.0 / 645.16;
        let p_psig: f64 = 2.0 * 14.5038;
        let lbf = (w_lbh / 366.0) * ((1.3_f64 * t_r) / (2.3 * 18.0)).sqrt() + a_in2 * p_psig;
        assert_close(f_full, lbf * 4.448_221_6 / 1000.0, 0.1);
        assert_eq!(
            psv_thrust_kn(&PsvDischarge { k: 0.0, ..steam }),
            None
        );

        // Sustained sag
        let sag = sustained_sag(
            &[
                NodeVerticalDisp { node_id: 1, uz_m: 0.0 },
                NodeVerticalDisp { node_id: 2, uz_m: -0.004 },
                NodeVerticalDisp { node_id: 3, uz_m: -0.0026 },
                NodeVerticalDisp { node_id: 4, uz_m: 0.001 },
            ],
            0.0025,
        );
        assert_eq!(
            sag.worst,
            Some(WorstSag {
                node_id: 2,
                sag_m: 0.004
            })
        );
        assert_eq!(sag.over, vec![2, 3]);

        // Drainage slope check: 6 m span with 60 mm drop (1% slope) and 3 mm sag -> 0.8% effective >= 0.5%
        let ok_slope = check_drainage_slope(1, 2, 6.0, 0.06, 0.003, 0.005).unwrap();
        assert!(ok_slope.passes);
        assert!(!ok_slope.liquid_pocket);
        assert_close(ok_slope.effective_slope, 0.008, 1e-12);

        // 20 mm sag on 6 m span with 60 mm drop -> counter-slope 0.0133 > 0.01 -> liquid pocket!
        let pocket = check_drainage_slope(1, 2, 6.0, 0.06, 0.020, 0.005).unwrap();
        assert!(!pocket.passes);
        assert!(pocket.liquid_pocket);
    }
}
