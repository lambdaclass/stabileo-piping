//! Expansion joints (bellows), EJMA pressure thrust, and tie-rod force evaluation.
//!
//! Ported from Stabileo v1 `joint-moves.ts` and extended with EJMA pressure-thrust
//! and rated-movement utilization checks in SI units (meters, Pa, kN, kN·m, rad).

use std::collections::{BTreeMap, HashMap};

use dedaliano_engine::types::{Displacement3D, ElementForces3D};
use piping_ir::{NodeId, PipingNetwork, Vec3};
use serde::{Deserialize, Serialize};

/// Expansion joint construction type per EJMA Standards.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum ExpansionJointKind {
    /// Unrestrained single bellows (pressure thrust must be carried by main anchors).
    SingleBellows,
    /// Universal expansion joint with tie rods restraining pressure thrust.
    TiedUniversal,
    /// Single-plane hinged expansion joint (hardware restrains pressure thrust).
    Hinged,
    /// Two-plane gimbal expansion joint (hardware restrains pressure thrust).
    Gimbal,
    /// Pressure-balanced expansion joint (internal balancing bellows neutralizes thrust).
    PressureBalanced,
}

impl ExpansionJointKind {
    /// Returns `true` if the joint's inherent hardware or balancing design restrains
    /// internal EJMA bellows pressure thrust (`P * A_eff`).
    pub fn restrains_pressure_thrust(self) -> bool {
        match self {
            Self::SingleBellows => false,
            Self::TiedUniversal | Self::Hinged | Self::Gimbal | Self::PressureBalanced => true,
        }
    }
}

/// Mechanical and rated-movement specification for an expansion joint connecting
/// `node_i` and `node_j`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExpansionJointSpec {
    pub id: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub node_i: NodeId,
    pub node_j: NodeId,
    pub kind: ExpansionJointKind,
    /// EJMA bellows mean convolution effective area `A_eff` (m²).
    pub effective_area_m2: f64,
    /// Axial spring rate `k_axial` (kN/m).
    pub k_axial_kn_m: f64,
    /// Lateral spring rate `k_lateral` (kN/m).
    pub k_lateral_kn_m: f64,
    /// Angular bending spring rate `k_angular` (kN·m/rad).
    pub k_angular_knm_rad: f64,
    /// Manufacturer-rated axial movement capacity (m, single-direction amplitude).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rated_axial_m: Option<f64>,
    /// Manufacturer-rated lateral offset capacity (m).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rated_lateral_m: Option<f64>,
    /// Manufacturer-rated angular rotation capacity (rad).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rated_angular_rad: Option<f64>,
    /// Whether external tie rods are installed across the bellows.
    #[serde(default)]
    pub has_tie_rods: bool,
    /// Allowable tensile force in the tie-rod assembly (kN).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tie_rod_allowable_kn: Option<f64>,
}

/// FEA element descriptor representing either a bellows or its tie-rod truss member.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct JointElement {
    pub id: usize,
    pub node_i: NodeId,
    pub node_j: NodeId,
    pub type_id: usize,
    /// `true` for a tie-rod truss spanning end-to-end; `false` for a bellows element.
    pub rods: bool,
}

/// Decomposed relative movement across an expansion joint's two ends for one load case.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JointMovement {
    pub element_id: usize,
    pub type_id: usize,
    pub node_i: NodeId,
    pub node_j: NodeId,
    pub case_id: String,
    /// Axial change in bellows length (m), positive when opening / extending.
    pub axial_m: f64,
    /// Transverse lateral offset magnitude across the joint axis (m).
    pub lateral_m: f64,
    /// Relative angular bending rotation magnitude perpendicular to the joint axis (rad).
    pub angular_rad: f64,
    /// Relative torsional twist about the joint axis (rad, signed). Bellows are not
    /// designed to take torsion, so it is reported, never folded into the ratios.
    #[serde(default)]
    pub torsion_rad: f64,
    /// Combined movement utilization: the sum of the per-component ratios against the
    /// rated capacities (see [`movement_utilization`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub movement_utilization: Option<f64>,
    /// `Some(true)` when `movement_utilization <= 1.0`, `Some(false)` when exceeded,
    /// `None` when no manufacturer ratings were provided.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub passed: Option<bool>,
}

/// Extracted axial force in an expansion joint's tie rods for one load case.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TieRodForce {
    pub element_id: usize,
    pub type_id: usize,
    pub case_id: String,
    /// Axial force in the tie rods (kN), positive in tension.
    pub force_kn: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allowable_kn: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub utilization: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub passed: Option<bool>,
}

/// EJMA bellows internal pressure thrust calculation (`F_p = P * A_eff / 1000`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BellowsPressureThrust {
    pub joint_id: usize,
    pub pressure_pa: f64,
    pub effective_area_m2: f64,
    /// Pressure thrust force `P * A_eff / 1000.0` (kN).
    pub thrust_kn: f64,
    /// `true` if tie rods, hinge/gimbal hardware, or a pressure-balanced design restrains the thrust.
    pub restrained_by_tie_rods: bool,
}

/// Aggregated expansion joint evaluation report for a load case.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JointEvaluationReport {
    pub movements: Vec<JointMovement>,
    pub rod_forces: Vec<TieRodForce>,
    pub pressure_thrusts: Vec<BellowsPressureThrust>,
    pub max_utilization: f64,
    pub passed: bool,
    pub warnings: Vec<String>,
}

/// Computes the axial, lateral, and angular relative movements of an expansion joint
/// from the 3D end-node positions and solved nodal displacements.
///
/// Decomposes `du = u_j - u_i` and `dr = r_j - r_i` along the joint unit axis
/// `e = (pos_j - pos_i) / |pos_j - pos_i|`:
/// - `axial_m = dot(du, e)` (positive = opening / extension)
/// - `lateral_m = norm(du - axial_m * e)`
/// - `angular_rad = norm(dr - dot(dr, e) * e)` (excludes torsional twist about `e`)
/// - `torsion_rad = dot(dr, e)` (reported separately; bellows must not take torsion)
///
/// Returns `None` if `pos_i` and `pos_j` coincide or contain non-finite coordinates.
pub fn compute_joint_movement(
    pos_i: Vec3,
    pos_j: Vec3,
    disp_i: &Displacement3D,
    disp_j: &Displacement3D,
    spec: &ExpansionJointSpec,
    case_id: &str,
) -> Option<JointMovement> {
    let axis = sub3(pos_j, pos_i);
    let len = norm3(axis);
    if !(len.is_finite() && len > 0.0) {
        return None;
    }
    let e = [axis[0] / len, axis[1] / len, axis[2] / len];

    let du = [
        disp_j.ux - disp_i.ux,
        disp_j.uy - disp_i.uy,
        disp_j.uz - disp_i.uz,
    ];
    let dr = [
        disp_j.rx - disp_i.rx,
        disp_j.ry - disp_i.ry,
        disp_j.rz - disp_i.rz,
    ];

    let axial_m = dot3(du, e);
    let across = sub3(du, scale3(e, axial_m));
    let lateral_m = norm3(across);

    let twist = dot3(dr, e);
    let bend_rot = sub3(dr, scale3(e, twist));
    let angular_rad = norm3(bend_rot);

    let util = movement_utilization(
        axial_m,
        lateral_m,
        angular_rad,
        spec.rated_axial_m,
        spec.rated_lateral_m,
        spec.rated_angular_rad,
    );
    let passed = util.map(|u| u <= 1.0);

    Some(JointMovement {
        element_id: spec.id,
        type_id: spec.id,
        node_i: spec.node_i,
        node_j: spec.node_j,
        case_id: case_id.to_string(),
        axial_m,
        lateral_m,
        angular_rad,
        torsion_rad: twist,
        movement_utilization: util,
        passed,
    })
}

/// Computes the combined movement utilization of a bellows:
/// `|axial_m| / rated_axial + |lateral_m| / rated_lateral + |angular_rad| / rated_angular`
/// over the ratings that are given, positive and finite.
///
/// EJMA reduces simultaneous movements to one equivalent axial movement per
/// convolution, `e = e_x + e_y + e_θ`, and checks that sum (cycle life, rated
/// movement). The bellows geometry needed to build `e_x`, `e_y` and `e_θ` directly
/// (mean diameter, convolution count, live length) is not in [`ExpansionJointSpec`];
/// the model only carries the manufacturer's rated movement for each component
/// acting alone. Each `e_*` is proportional to its own movement, and each rated
/// single movement is the one that uses up the whole rated `e`, so
/// `x/x_rated + y/y_rated + θ/θ_rated = e / e_rated`: the sum of the ratios is the
/// EJMA sum expressed in ratios. The maximum of the ratios, used before, accepts a
/// joint whose components each fit but whose sum does not.
///
/// A component without a rating contributes nothing, so a partially rated joint is
/// under-checked; the caller sees which ratings are missing in its spec. Returns
/// `None` when no valid ratings are given.
pub fn movement_utilization(
    axial_m: f64,
    lateral_m: f64,
    angular_rad: f64,
    rated_axial_m: Option<f64>,
    rated_lateral_m: Option<f64>,
    rated_angular_rad: Option<f64>,
) -> Option<f64> {
    let mut total: Option<f64> = None;
    for (val, rated) in [
        (axial_m.abs(), rated_axial_m),
        (lateral_m.abs(), rated_lateral_m),
        (angular_rad.abs(), rated_angular_rad),
    ] {
        if let Some(r) = rated {
            if r.is_finite() && r > 0.0 {
                let ratio = val / r;
                total = Some(total.unwrap_or(0.0) + ratio);
            }
        }
    }
    total
}

/// Computes the EJMA unrestrained bellows pressure thrust `F_p = P * A_eff / 1000.0` (kN)
/// and reports whether tie rods or hardware restrain it internally.
pub fn bellows_pressure_thrust(
    spec: &ExpansionJointSpec,
    pressure_pa: f64,
) -> BellowsPressureThrust {
    let p = if pressure_pa.is_finite() {
        pressure_pa.max(0.0)
    } else {
        0.0
    };
    let area = if spec.effective_area_m2.is_finite() {
        spec.effective_area_m2.max(0.0)
    } else {
        0.0
    };
    let thrust_kn = p * area / 1000.0;
    let restrained_by_tie_rods = spec.has_tie_rods || spec.kind.restrains_pressure_thrust();

    BellowsPressureThrust {
        joint_id: spec.id,
        pressure_pa: p,
        effective_area_m2: area,
        thrust_kn,
        restrained_by_tie_rods,
    }
}

/// Computes bellows elastic spring reaction loads `(axial_kn, lateral_kn, angular_knm)`
/// from a solved [`JointMovement`] and its [`ExpansionJointSpec`].
pub fn joint_spring_loads_kn(movement: &JointMovement, spec: &ExpansionJointSpec) -> (f64, f64, f64) {
    let axial_kn = spec.k_axial_kn_m.max(0.0) * movement.axial_m;
    let lateral_kn = spec.k_lateral_kn_m.max(0.0) * movement.lateral_m;
    let angular_knm = spec.k_angular_knm_rad.max(0.0) * movement.angular_rad;
    (axial_kn, lateral_kn, angular_knm)
}

/// Extracts tie-rod axial forces (kN, positive in tension) from solved 3D element forces
/// and checks each rod against `allowable_map` (keyed by `type_id`, with fallback to `id`).
pub fn extract_rod_forces(
    joints: &[JointElement],
    forces: &[ElementForces3D],
    case_id: &str,
    allowable_map: &BTreeMap<usize, f64>,
) -> Vec<TieRodForce> {
    let by_elem: HashMap<usize, &ElementForces3D> =
        forces.iter().map(|ef| (ef.element_id, ef)).collect();

    let mut out = Vec::new();
    for j in joints.iter().filter(|x| x.rods) {
        let Some(ef) = by_elem.get(&j.id) else {
            continue;
        };
        let force_kn = ef.n_start;
        let allowable_kn = allowable_map
            .get(&j.type_id)
            .or_else(|| allowable_map.get(&j.id))
            .copied()
            .filter(|a| a.is_finite() && *a > 0.0);
        let utilization = allowable_kn.map(|a| force_kn.abs() / a);
        let passed = utilization.map(|u| u <= 1.0);

        out.push(TieRodForce {
            element_id: j.id,
            type_id: j.type_id,
            case_id: case_id.to_string(),
            force_kn,
            allowable_kn,
            utilization,
            passed,
        });
    }
    out
}

/// Twist below this (rad) is treated as numerical noise when warning about torsion.
const TORSION_NOISE_RAD: f64 = 1e-6;

/// Evaluates all expansion joints on a `PipingNetwork` for a solved load case:
/// computes end-to-end movements, rated-movement utilization, EJMA pressure thrust,
/// and tie-rod forces, returning a consolidated [`JointEvaluationReport`].
pub fn evaluate_expansion_joints(
    net: &PipingNetwork,
    specs: &[ExpansionJointSpec],
    displacements: &[Displacement3D],
    forces: &[ElementForces3D],
    pressure_pa: f64,
    case_id: &str,
) -> JointEvaluationReport {
    let node_pos: HashMap<NodeId, Vec3> = net.nodes.iter().map(|n| (n.id, n.position)).collect();
    let disp_by_node: HashMap<NodeId, &Displacement3D> =
        displacements.iter().map(|d| (d.node_id, d)).collect();

    let mut movements = Vec::new();
    let mut pressure_thrusts = Vec::with_capacity(specs.len());
    let mut rod_elements = Vec::new();
    let mut allowable_map: BTreeMap<usize, f64> = BTreeMap::new();
    let mut warnings = Vec::new();
    let mut max_utilization = 0.0_f64;
    let mut all_passed = true;

    for spec in specs {
        let label = spec
            .name
            .as_deref()
            .map(|n| format!("Joint {} ({})", spec.id, n))
            .unwrap_or_else(|| format!("Joint {}", spec.id));

        let thrust = bellows_pressure_thrust(spec, pressure_pa);
        if !thrust.restrained_by_tie_rods && thrust.thrust_kn > 0.0 {
            warnings.push(format!(
                "{label}: unrestrained bellows pressure thrust {:.2} kN (P={:.0} Pa, A_eff={:.5} m²) must be resisted by main pipe anchors.",
                thrust.thrust_kn, thrust.pressure_pa, thrust.effective_area_m2
            ));
        }
        pressure_thrusts.push(thrust);

        match (
            node_pos.get(&spec.node_i).copied(),
            node_pos.get(&spec.node_j).copied(),
            disp_by_node.get(&spec.node_i).copied(),
            disp_by_node.get(&spec.node_j).copied(),
        ) {
            (Some(pi), Some(pj), Some(di), Some(dj)) => {
                if let Some(mv) = compute_joint_movement(pi, pj, di, dj, spec, case_id) {
                    // The spec has no torsional rating, so there is no threshold to fail
                    // against: warn only. The tolerance is a numerical noise floor, not
                    // an EJMA limit.
                    if mv.torsion_rad.abs() > TORSION_NOISE_RAD {
                        warnings.push(format!(
                            "{label} ({case_id}): torsion of {:.2e} rad about the bellows axis. Bellows are not designed to take torsion; this movement is not covered by the rated-movement check.",
                            mv.torsion_rad
                        ));
                    }
                    if let Some(u) = mv.movement_utilization {
                        if u.is_finite() {
                            max_utilization = max_utilization.max(u);
                        }
                        if mv.passed == Some(false) {
                            all_passed = false;
                            warnings.push(format!(
                                "{label} ({case_id}): combined bellows movement utilization {:.1}% exceeds rated capacity (axial={:.4} m, lateral={:.4} m, angular={:.4} rad).",
                                u * 100.0,
                                mv.axial_m,
                                mv.lateral_m,
                                mv.angular_rad
                            ));
                        }
                    }
                    movements.push(mv);
                } else {
                    warnings.push(format!(
                        "{label}: zero or invalid geometric length between nodes {} and {}; movement skipped.",
                        spec.node_i, spec.node_j
                    ));
                }
            }
            _ => {
                warnings.push(format!(
                    "{label}: missing node geometry or displacement for endpoints ({}, {}); movement skipped.",
                    spec.node_i, spec.node_j
                ));
            }
        }

        if spec.has_tie_rods || spec.kind.restrains_pressure_thrust() {
            rod_elements.push(JointElement {
                id: spec.id,
                node_i: spec.node_i,
                node_j: spec.node_j,
                type_id: spec.id,
                rods: true,
            });
            if let Some(allow) = spec.tie_rod_allowable_kn {
                if allow.is_finite() && allow > 0.0 {
                    allowable_map.insert(spec.id, allow);
                }
            }
        }
    }

    let rod_forces = extract_rod_forces(&rod_elements, forces, case_id, &allowable_map);
    for rf in &rod_forces {
        if let Some(u) = rf.utilization {
            if u.is_finite() {
                max_utilization = max_utilization.max(u);
            }
            if rf.passed == Some(false) {
                all_passed = false;
                warnings.push(format!(
                    "Joint {} ({case_id}): tie-rod force {:.2} kN exceeds allowable {:.2} kN (utilization {:.1}%).",
                    rf.element_id,
                    rf.force_kn,
                    rf.allowable_kn.unwrap_or(0.0),
                    u * 100.0
                ));
            }
        }
    }

    JointEvaluationReport {
        movements,
        rod_forces,
        pressure_thrusts,
        max_utilization,
        passed: all_passed,
        warnings,
    }
}

fn sub3(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn scale3(a: Vec3, s: f64) -> Vec3 {
    [a[0] * s, a[1] * s, a[2] * s]
}

fn dot3(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn norm3(a: Vec3) -> f64 {
    (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;
    use piping_ir::{Fluid, HydraulicNodeKind, MaterialSpec, PipingNode, SupportKind};

    fn disp(node_id: usize, u: [f64; 3], r: [f64; 3]) -> Displacement3D {
        Displacement3D {
            node_id,
            ux: u[0],
            uy: u[1],
            uz: u[2],
            rx: r[0],
            ry: r[1],
            rz: r[2],
            warping: None,
        }
    }

    fn force_elem(element_id: usize, n_start: f64) -> ElementForces3D {
        ElementForces3D {
            element_id,
            length: 0.5,
            n_start,
            n_end: n_start,
            vy_start: 0.0,
            vy_end: 0.0,
            vz_start: 0.0,
            vz_end: 0.0,
            mx_start: 0.0,
            mx_end: 0.0,
            my_start: 0.0,
            my_end: 0.0,
            mz_start: 0.0,
            mz_end: 0.0,
            release_my_start: false,
            release_my_end: false,
            release_mz_start: false,
            release_mz_end: false,
            release_t_start: false,
            release_t_end: false,
            q_yi: 0.0,
            q_yj: 0.0,
            distributed_loads_y: vec![],
            point_loads_y: vec![],
            q_zi: 0.0,
            q_zj: 0.0,
            distributed_loads_z: vec![],
            distributed_loads_x: vec![],
            point_loads_x: vec![],
            point_loads_z: vec![],
            bimoment_start: None,
            bimoment_end: None,
        }
    }

    fn sample_spec(id: usize, kind: ExpansionJointKind, has_tie_rods: bool) -> ExpansionJointSpec {
        ExpansionJointSpec {
            id,
            name: Some("EJ-1".into()),
            node_i: 1,
            node_j: 2,
            kind,
            effective_area_m2: 0.035,
            k_axial_kn_m: 150.0,
            k_lateral_kn_m: 400.0,
            k_angular_knm_rad: 12.0,
            rated_axial_m: Some(0.025),
            rated_lateral_m: Some(0.010),
            rated_angular_rad: Some(0.050),
            has_tie_rods,
            tie_rod_allowable_kn: Some(50.0),
        }
    }

    fn simple_network() -> PipingNetwork {
        let mut materials = BTreeMap::new();
        materials.insert("a106".into(), MaterialSpec::a106_gr_b());
        PipingNetwork {
            version: 1,
            name: "ej-test".into(),
            install_temperature_c: 21.0,
            fluid: Fluid::water_20c(),
            materials,
            conditions: vec![],
            nodes: vec![
                PipingNode {
                    id: 1,
                    name: Some("J_I".into()),
                    position: [0.0, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 2,
                    name: Some("J_J".into()),
                    position: [0.5, 0.0, 0.0],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Free,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
            ],
            edges: vec![],
            stress_data: Default::default(),
            obstacles: vec![],
        }
    }

    #[test]
    fn joint_movement_decomposes_axial_lateral_and_angular_excluding_twist() {
        // Joint axis along diagonal [1, 1, 0] / sqrt(2)
        let pos_i = [0.0, 0.0, 0.0];
        let pos_j = [1.0, 1.0, 0.0];
        let s2 = std::f64::consts::SQRT_2;
        let e = [1.0 / s2, 1.0 / s2, 0.0];
        let perp = [-1.0 / s2, 1.0 / s2, 0.0];

        // du = 0.012 * e + 0.004 * perp + 0.003 * z -> axial = +0.012, lateral = hypot(0.004, 0.003) = 0.005
        let du = [
            0.012 * e[0] + 0.004 * perp[0],
            0.012 * e[1] + 0.004 * perp[1],
            0.003,
        ];
        // dr = 0.10 * e (pure twist ignored) + 0.02 * z (bending) -> angular = 0.02 rad
        let dr = [0.10 * e[0], 0.10 * e[1], 0.02];

        let di = disp(1, [0.001, -0.002, 0.003], [0.01, 0.02, 0.03]);
        let dj = disp(
            2,
            [di.ux + du[0], di.uy + du[1], di.uz + du[2]],
            [di.rx + dr[0], di.ry + dr[1], di.rz + dr[2]],
        );

        let spec = sample_spec(10, ExpansionJointKind::SingleBellows, false);
        let mv = compute_joint_movement(pos_i, pos_j, &di, &dj, &spec, "OPE1").unwrap();

        assert!((mv.axial_m - 0.012).abs() < 1e-12);
        assert!((mv.lateral_m - 0.005).abs() < 1e-12);
        assert!((mv.angular_rad - 0.02).abs() < 1e-12);
        assert!((mv.torsion_rad - 0.10).abs() < 1e-12);
        // Sum of ratios: 0.012/0.025 + 0.005/0.010 + 0.02/0.05 = 0.48 + 0.50 + 0.40 = 1.38
        assert!((mv.movement_utilization.unwrap() - 1.38).abs() < 1e-12);
        assert_eq!(mv.passed, Some(false));
    }

    #[test]
    fn movement_utilization_handles_compression_and_missing_ratings() {
        assert_eq!(
            movement_utilization(-0.02, 0.005, 0.01, None, None, None),
            None
        );
        // 0.030/0.025 + 0.005/0.010 = 1.20 + 0.50; the unrated angular term adds nothing.
        let u = movement_utilization(-0.030, 0.005, 0.01, Some(0.025), Some(0.010), None).unwrap();
        assert!((u - 1.70).abs() < 1e-12);
    }

    #[test]
    fn bellows_pressure_thrust_matches_ejma_formula_and_restraint_flags() {
        let single = sample_spec(1, ExpansionJointKind::SingleBellows, false);
        let t1 = bellows_pressure_thrust(&single, 1_500_000.0);
        // 1.5e6 Pa * 0.035 m^2 / 1000 = 52.5 kN
        assert!((t1.thrust_kn - 52.5).abs() < 1e-12);
        assert!(!t1.restrained_by_tie_rods);

        let tied = sample_spec(2, ExpansionJointKind::TiedUniversal, true);
        let t2 = bellows_pressure_thrust(&tied, 1_500_000.0);
        assert!(t2.restrained_by_tie_rods);

        let hinged = sample_spec(3, ExpansionJointKind::Hinged, false);
        assert!(bellows_pressure_thrust(&hinged, 1_000_000.0).restrained_by_tie_rods);

        let balanced = sample_spec(4, ExpansionJointKind::PressureBalanced, false);
        assert!(bellows_pressure_thrust(&balanced, 1_000_000.0).restrained_by_tie_rods);
    }

    #[test]
    fn extract_rod_forces_filters_to_rods_and_evaluates_allowable() {
        let joints = vec![
            JointElement {
                id: 100,
                node_i: 1,
                node_j: 2,
                type_id: 7,
                rods: false,
            },
            JointElement {
                id: 101,
                node_i: 1,
                node_j: 2,
                type_id: 7,
                rods: true,
            },
        ];
        let forces = vec![force_elem(100, -5.0), force_elem(101, 42.0)];
        let mut allow = BTreeMap::new();
        allow.insert(7, 40.0);

        let rods = extract_rod_forces(&joints, &forces, "OPE1", &allow);
        assert_eq!(rods.len(), 1);
        assert_eq!(rods[0].element_id, 101);
        assert!((rods[0].force_kn - 42.0).abs() < 1e-12);
        assert!((rods[0].utilization.unwrap() - 1.05).abs() < 1e-12);
        assert_eq!(rods[0].passed, Some(false));
    }

    #[test]
    fn evaluate_expansion_joints_warns_on_unrestrained_thrust_and_over_utilization() {
        let net = simple_network();
        let spec = sample_spec(1, ExpansionJointKind::SingleBellows, false);
        let displacements = vec![
            disp(1, [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]),
            disp(2, [0.030, 0.0, 0.0], [0.0, 0.0, 0.0]), // 30 mm > 25 mm rated
        ];

        let report = evaluate_expansion_joints(
            &net,
            &[spec],
            &displacements,
            &[],
            1_000_000.0,
            "OPE1",
        );

        assert!(!report.passed);
        assert!((report.max_utilization - 1.2).abs() < 1e-12);
        assert_eq!(report.movements.len(), 1);
        assert_eq!(report.pressure_thrusts.len(), 1);
        assert!(report
            .warnings
            .iter()
            .any(|w| w.contains("unrestrained bellows pressure thrust")));
        assert!(report
            .warnings
            .iter()
            .any(|w| w.contains("exceeds rated capacity")));
    }

    #[test]
    fn evaluate_tied_joint_passes_within_movement_and_rod_limits() {
        let net = simple_network();
        let spec = sample_spec(5, ExpansionJointKind::TiedUniversal, true);
        let displacements = vec![
            disp(1, [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]),
            disp(2, [0.005, 0.004, 0.0], [0.0, 0.01, 0.0]),
        ];
        let forces = vec![force_elem(5, 35.0)]; // 35 kN <= 50 kN allowable

        let report = evaluate_expansion_joints(
            &net,
            &[spec],
            &displacements,
            &forces,
            1_000_000.0,
            "OPE1",
        );

        assert!(report.passed);
        assert!(report.warnings.is_empty());
        assert_eq!(report.rod_forces.len(), 1);
        // Movement: 0.005/0.025 + 0.004/0.010 + 0.01/0.05 = 0.80 governs the rods' 0.70.
        assert!((report.max_utilization - 0.80).abs() < 1e-12);
    }

    #[test]
    fn combined_movements_add_and_torsion_is_reported() {
        // Regression: each component sits below its own rating (0.48, 0.50, 0.40),
        // so the old max-of-ratios rule passed the joint at 50 %. EJMA combines the
        // components into one equivalent axial movement per convolution by adding
        // them, so the combined utilization is 0.48 + 0.50 + 0.40 = 1.38 and fails.
        let u = movement_utilization(0.012, 0.005, 0.02, Some(0.025), Some(0.010), Some(0.050))
            .unwrap();
        assert!((u - 1.38).abs() < 1e-12, "combined utilization {u}");

        // Torsion about the bellows axis must not be dropped silently.
        let net = simple_network();
        let spec = sample_spec(1, ExpansionJointKind::TiedUniversal, true);
        let displacements = vec![
            disp(1, [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]),
            disp(2, [0.001, 0.0, 0.0], [0.004, 0.0, 0.0]), // 0.004 rad twist about x
        ];
        let report =
            evaluate_expansion_joints(&net, &[spec], &displacements, &[], 0.0, "OPE1");
        assert!((report.movements[0].torsion_rad - 0.004).abs() < 1e-12);
        assert!(
            report.warnings.iter().any(|w| w.contains("torsion")),
            "warnings: {:?}",
            report.warnings
        );
    }
}
