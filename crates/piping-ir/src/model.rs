use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use crate::catalog::MaterialSpec;
use crate::units::{WATER_DENSITY_20C, WATER_VAPOR_PRESSURE_20C, WATER_VISCOSITY_20C};

pub type Vec3 = [f64; 3];
pub type NodeId = usize;
pub type EdgeId = usize;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Fluid {
    pub name: String,
    pub density_kg_m3: f64,
    pub dynamic_viscosity_pa_s: f64,
    pub vapor_pressure_pa: f64,
}

impl Fluid {
    pub fn water_20c() -> Self {
        Self {
            name: "Water 20C".into(),
            density_kg_m3: WATER_DENSITY_20C,
            dynamic_viscosity_pa_s: WATER_VISCOSITY_20C,
            vapor_pressure_pa: WATER_VAPOR_PRESSURE_20C,
        }
    }

    pub fn hot_water_150c() -> Self {
        Self {
            name: "Water 150C".into(),
            density_kg_m3: 917.0,
            dynamic_viscosity_pa_s: 1.825e-4,
            vapor_pressure_pa: 475_800.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum HydraulicNodeKind {
    /// Positive demand = outflow leaving the network (m³/s); negative = inflow.
    Junction {
        #[serde(default)]
        demand_m3_s: f64,
    },
    /// Infinite source/sink with fixed total hydraulic head H = z + P/(ρg) (m).
    Reservoir {
        total_head_m: f64,
    },
    /// Tank with fixed water surface elevation = elevation_m + level_m (m).
    Tank {
        level_m: f64,
        diameter_m: f64,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SupportKind {
    Free,
    Anchor,
    Rest {
        #[serde(default)]
        friction: f64,
    },
    Guide {
        #[serde(default)]
        clearance_m: f64,
        #[serde(default)]
        friction: f64,
    },
    LineStop {
        #[serde(default)]
        clearance_m: f64,
        #[serde(default)]
        friction: f64,
    },
    /// Variable spring hanger acting on the vertical (Z) degree of freedom.
    ///
    /// The force it exerts upward on the pipe is `cold_load_kn - rate_kn_m * uz`, where `uz`
    /// is the vertical displacement (positive upward, m) from the modelled geometry, which is
    /// taken as the installed (cold) position. A spring sized for a hot load `H` with
    /// installed-to-operating travel `Δ` (positive upward) has `cold_load_kn = H + rate_kn_m·Δ`
    /// (MSS SP-58 sign convention, see `piping_stress::springs::size_spring`), so it carries
    /// the cold load at the installed position and about `H` once it has moved `Δ`.
    ///
    /// Without `cold_load_kn` (JSON written before the field existed, or a spring not yet
    /// sized) the hanger is a bare stiffness with no preset: it only picks up `-rate·uz`.
    Spring {
        rate_kn_m: f64,
        /// Preset (installation, cold) load, kN, positive when the hanger pushes the pipe up.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cold_load_kn: Option<f64>,
    },
    Flexible {
        k_trans_kn_m: [f64; 3],
        k_rot_knm_rad: [f64; 3],
    },
}

impl Default for SupportKind {
    fn default() -> Self {
        Self::Free
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PipingNode {
    pub id: NodeId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Global coordinates [x, y, z] in meters, Z up.
    pub position: Vec3,
    pub hydraulic: HydraulicNodeKind,
    #[serde(default)]
    pub support: SupportKind,
    /// Optional imposed thermal displacement in operating condition, meters.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub imposed_displacement_m: Option<Vec3>,
    /// Optional external nodal load [fx, fy, fz, mx, my, mz] in kN and kN·m.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub external_load_kn: Option<[f64; 6]>,
}

/// Parabolic pump curve: H(Q) = shutoff_head_m - r * Q^2 (m, for Q >= 0).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PumpCurve {
    pub shutoff_head_m: f64,
    pub design_flow_m3_s: f64,
    pub design_head_m: f64,
    #[serde(default)]
    pub npsh_required_m: f64,
}

impl PumpCurve {
    /// Coefficient r in H(Q) = H0 - r * Q^2, matching (design_flow, design_head).
    pub fn resistance_coeff(&self) -> f64 {
        (self.shutoff_head_m - self.design_head_m) / (self.design_flow_m3_s * self.design_flow_m3_s)
    }

    pub fn head_gain_m(&self, flow_m3_s: f64) -> f64 {
        let q = flow_m3_s.max(0.0);
        self.shutoff_head_m - self.resistance_coeff() * q * q
    }

    pub fn dhead_dq(&self, flow_m3_s: f64) -> f64 {
        let q = flow_m3_s.max(0.0);
        -2.0 * self.resistance_coeff() * q
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum EdgeKind {
    Pipe {
        dn: u32,
        schedule: String,
        /// Absolute wall roughness (m), e.g. 4.5e-5 for commercial steel.
        roughness_m: f64,
        /// Sum of minor loss coefficients K along the run.
        #[serde(default)]
        minor_loss_k: f64,
        /// Optional bend radius at the `to` node (m), e.g. 1.5 * OD.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        bend_radius_m: Option<f64>,
        #[serde(default)]
        insulation_thickness_m: f64,
        #[serde(default)]
        insulation_density_kg_m3: f64,
    },
    Pump {
        curve: PumpCurve,
        /// Nominal DN used for mechanical/velocity reference.
        dn: u32,
        schedule: String,
        /// Suction nozzle flange size (DN) for the API 610 nozzle-load check, when it
        /// differs from `dn`. `None` checks the suction nozzle at `dn`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        suction_dn: Option<u32>,
        /// Discharge nozzle flange size (DN) for the API 610 nozzle-load check, when it
        /// differs from `dn`. `None` checks the discharge nozzle at `dn`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        discharge_dn: Option<u32>,
    },
    Valve {
        dn: u32,
        schedule: String,
        minor_loss_k: f64,
        #[serde(default = "default_true")]
        open: bool,
        #[serde(default)]
        mass_kg: f64,
    },
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PipingEdge {
    pub id: EdgeId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub from: NodeId,
    pub to: NodeId,
    pub kind: EdgeKind,
    pub material: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OperatingCondition {
    pub id: String,
    pub name: String,
    pub temperature_c: f64,
    pub pressure_pa: f64,
    #[serde(default = "default_cycles")]
    pub cycles: u64,
}

fn default_cycles() -> u64 {
    7_000
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ObstacleBox {
    pub id: String,
    pub name: String,
    pub min: Vec3,
    pub max: Vec3,
    #[serde(default)]
    pub margin_m: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PipingNetwork {
    #[serde(default = "default_version")]
    pub version: u32,
    pub name: String,
    pub install_temperature_c: f64,
    pub fluid: Fluid,
    pub materials: BTreeMap<String, MaterialSpec>,
    pub conditions: Vec<OperatingCondition>,
    pub nodes: Vec<PipingNode>,
    pub edges: Vec<PipingEdge>,
    #[serde(default)]
    pub obstacles: Vec<ObstacleBox>,
    #[serde(default, skip_serializing_if = "StressModelData::is_empty")]
    pub stress_data: StressModelData,
}

/// Optional structural inputs for exact sections, load cases, and directional restraints.
///
/// Omitted maps are empty, so networks written before these overrides use catalog sections
/// and the standard network conditions.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct StressModelData {
    /// As-entered dimensions, weights and bend geometry keyed by edge ID.
    #[serde(skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "deserialize_id_map")]
    pub sections: BTreeMap<EdgeId, StressSection>,
    /// Overrides keyed by operating condition ID.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub cases: BTreeMap<String, StressCase>,
    /// Declared branch connection types keyed by junction node ID.
    #[serde(skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "deserialize_id_map")]
    pub branches: BTreeMap<NodeId, BranchType>,
    /// Axial stop clearance (m) at a supported guide.
    #[serde(skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "deserialize_id_map")]
    pub guide_stops: BTreeMap<NodeId, f64>,
    /// Exactly fixed components of a directional support, in global DOF order.
    #[serde(skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "deserialize_id_map")]
    pub fixed_dofs: BTreeMap<NodeId, [bool; 6]>,
}

impl StressModelData {
    pub fn is_empty(&self) -> bool {
        self.sections.is_empty()
            && self.cases.is_empty()
            && self.branches.is_empty()
            && self.guide_stops.is_empty()
            && self.fixed_dofs.is_empty()
    }
}

/// As-entered pipe dimensions and content density. A rigid mass takes the place of
/// the pipe metal, and zero denotes a weightless construction element.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StressSection {
    /// As-entered outer diameter (m).
    pub od_m: f64,
    /// As-entered wall thickness (m).
    pub wall_m: f64,
    /// Density of the contents of this edge (kg/m³), including zero for empty pipe.
    pub fluid_density_kg_m3: f64,
    /// Entered rigid component mass (kg), replacing the pipe metal weight.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rigid_mass_kg: Option<f64>,
    /// Radial insulation thickness (m).
    #[serde(default)]
    pub insulation_thickness_m: f64,
    /// Insulation density (kg/m³).
    #[serde(default)]
    pub insulation_density_kg_m3: f64,
    /// Circular bend geometry for an edge already represented as a chord.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bend_arc: Option<StressBendArc>,
    /// Number of explicit flanged ends on the source bend (0–2).
    #[serde(default)]
    pub bend_flanged_ends: u8,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StressBendArc {
    /// Bend centerline radius (m).
    pub radius_m: f64,
    /// Global unit normal to the bend plane.
    pub normal: Vec3,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct StressCase {
    /// Temperature, pressure and thermal strain keyed by edge ID.
    #[serde(skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "deserialize_id_map")]
    pub edges: BTreeMap<EdgeId, StressEdgeCase>,
    /// Prescribed global translation (m) and rotation (rad). None is a free DOF.
    #[serde(skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "deserialize_id_map")]
    pub movements: BTreeMap<NodeId, [Option<f64>; 6]>,
    /// Operating-only forces (kN) and moments (kN·m).
    #[serde(skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "deserialize_id_map")]
    pub loads: BTreeMap<NodeId, [f64; 6]>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StressEdgeCase {
    /// Operating temperature (°C).
    pub temperature_c: f64,
    /// Operating pressure (Pa).
    pub pressure_pa: f64,
    /// Dimensionless free expansion strain supplied directly by the source.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thermal_strain: Option<f64>,
}

// Internally tagged commands buffer the network before decoding it. In that
// buffer, JSON object keys arrive as strings even when they represent IDs.
fn deserialize_id_map<'de, D, T>(deserializer: D) -> Result<BTreeMap<usize, T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    #[derive(Deserialize, PartialEq, Eq, PartialOrd, Ord)]
    #[serde(untagged)]
    enum Key {
        Number(usize),
        Text(String),
    }

    BTreeMap::<Key, T>::deserialize(deserializer)?
        .into_iter()
        .map(|(key, value)| {
            let id = match key {
                Key::Number(id) => id,
                Key::Text(text) => text.parse().map_err(serde::de::Error::custom)?,
            };
            Ok((id, value))
        })
        .collect()
}

fn default_version() -> u32 {
    1
}

impl PipingNetwork {
    pub fn node(&self, id: NodeId) -> Option<&PipingNode> {
        self.nodes.iter().find(|n| n.id == id)
    }

    pub fn edge(&self, id: EdgeId) -> Option<&PipingEdge> {
        self.edges.iter().find(|e| e.id == id)
    }

    pub fn edge_length(&self, edge: &PipingEdge) -> Option<f64> {
        let a = self.node(edge.from)?.position;
        let b = self.node(edge.to)?.position;
        let dx = b[0] - a[0];
        let dy = b[1] - a[1];
        let dz = b[2] - a[2];
        Some((dx * dx + dy * dy + dz * dz).sqrt())
    }
}

/// The six branch connection types of ASME B31J-2017 Table 1-1, sketches 2.1 through 2.6.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum BranchType {
    /// Sketch 2.1: ASME B16.9 welding tee.
    WeldingTee,
    /// Sketch 2.2: Reinforced fabricated tee (pad or saddle).
    ReinforcedTee,
    /// Sketch 2.3: Unreinforced fabricated tee (stub-in); Note (7) ceiling.
    FabricatedTee,
    /// Sketch 2.4: Extruded welding tee / extruded outlet.
    ExtrudedOutlet,
    /// Sketch 2.5: Welded-in contour insert (e.g. sweepolet).
    ContourInsert,
    /// Sketch 2.6: Integrally reinforced welded-on fitting (e.g. weldolet).
    WeldedOnFitting,
}
