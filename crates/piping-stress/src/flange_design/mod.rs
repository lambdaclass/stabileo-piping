//! Circular bolted flange checks using ASME BPVC VIII-1 (2015), Mandatory
//! Appendix 2, and ASME PCC-1 (2010), Appendix O. Kellogg pressure conversion
//! is a piping-load approximation applied to the Appendix 2 operating checks.

pub mod contact;
mod hub;
mod review;
pub use review::{review_flanges, FlangeReview, FlangeSpec};
mod pcc1;

pub use self::pcc1::{FlangeYield, Pcc1Input, Pcc1Result};

use std::f64::consts::PI;

use piping_ir::{EdgeId, NodeId, OperatingCondition, PipingNetwork};
use serde::{Deserialize, Serialize};

use self::hub::{HubFactors, RingFactors};
use crate::{check::solve_condition, flanges::equivalent_pressure_kpa, StressOptions};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FlangeDesignType {
    /// Integral steel flange with a butt-welded hub, Figure 2-4 sketches (6), (6a), (6b).
    IntegralWeldNeck,
    /// Loose steel flange with the flange hub included (e.g., Figure 2-4 sketch (3) slip-on).
    LooseHub,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlangeGeometry {
    pub flange_type: FlangeDesignType,
    pub outside_diameter_mm: f64,
    pub bore_mm: f64,
    pub bolt_circle_mm: f64,
    pub thickness_mm: f64,
    pub hub_small_mm: f64,
    pub hub_large_mm: f64,
    pub hub_length_mm: f64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoltPattern {
    pub count: u32,
    pub diameter_mm: f64,
    pub hole_diameter_mm: f64,
    /// Root area of the thread, or minimum reduced shank area if smaller.
    pub root_area_per_bolt_mm2: f64,
    /// Enable the paragraph 2-5(d) spacing limit and paragraph 2-6 stress correction.
    #[serde(default)]
    pub check_spacing: bool,
}

impl BoltPattern {
    fn total_root_area_mm2(self) -> f64 {
        f64::from(self.count) * self.root_area_per_bolt_mm2
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlangeAllowables {
    pub flange_mpa: f64,
    pub neck_mpa: f64,
    pub bolt_mpa: f64,
    pub modulus_mpa: f64,
}

/// Independent unit-system conventions for the gasket tables. The request and result use mm and MPa.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GasketTableBasis {
    #[default]
    Si,
    UsCustomary,
}

/// A subset of ASME BPVC VIII-1 (2015), Table 2-5.1, with custom values for other gaskets.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum GasketFactors {
    Custom { m: f64, y_mpa: f64 },
    FlatJacketedIronOrSoftSteel,
    SpiralWoundCarbonSteelMineralFiber,
    SpiralWoundStainlessOrNickelAlloyMineralFiber,
}

impl GasketFactors {
    fn values(self, basis: GasketTableBasis) -> (f64, f64) {
        let (m, y_mpa, y_psi) = match self {
            Self::Custom { m, y_mpa } => return (m, y_mpa),
            Self::FlatJacketedIronOrSoftSteel => (3.75, 52.0, 7600.0),
            Self::SpiralWoundCarbonSteelMineralFiber => (2.50, 69.0, 10000.0),
            Self::SpiralWoundStainlessOrNickelAlloyMineralFiber => (3.00, 69.0, 10000.0),
        };
        (
            m,
            match basis {
                GasketTableBasis::Si => y_mpa,
                GasketTableBasis::UsCustomary => y_psi * 0.006_894_757_293_168,
            },
        )
    }
}

/// ASME BPVC VIII-1 (2015), Table 2-5.2 facings used by the included gasket presets.
/// BasicWidth accepts a user-verified b0 for other facings.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum GasketFacing {
    Flat,                                    // Sketches (1a), (1b), both columns.
    NubbinColumnIi { nubbin_width_mm: f64 }, // Sketch (2), column II.
    BasicWidth { basic_width_mm: f64 },
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlangeGasket {
    pub contact_id_mm: f64,
    pub contact_od_mm: f64,
    pub factors: GasketFactors,
    pub facing: GasketFacing,
    #[serde(default)]
    pub table_basis: GasketTableBasis,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlangeDesignInput {
    pub geometry: FlangeGeometry,
    pub bolts: BoltPattern,
    pub gasket: FlangeGasket,
    pub design_pressure_mpa: f64,
    /// Design-temperature properties that cover every operating case evaluated.
    pub operating: FlangeAllowables,
    pub seating: FlangeAllowables,
    pub pcc1: Option<Pcc1Input>,
}

/// Select the structural cut on either side of the flange. Supply the edge ending at the
/// selected node whose section forces pass through the flange.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FlangeLocation {
    pub node_id: NodeId,
    pub edge_id: EdgeId,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LimitCheck {
    pub value: f64,
    pub limit: f64,
    pub passed: bool,
}

impl LimitCheck {
    fn maximum(value: f64, limit: f64) -> Self {
        Self {
            value,
            limit,
            passed: value <= limit,
        }
    }

    fn minimum(value: f64, limit: f64) -> Self {
        Self {
            value,
            limit,
            passed: value >= limit,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlangeStressChecks {
    pub moment_knm: f64,
    pub stress_moment_knm: f64,
    pub sh_mpa: LimitCheck,
    pub sr_mpa: LimitCheck,
    pub st_mpa: LimitCheck,
    pub sh_sr_mpa: LimitCheck,
    pub sh_st_mpa: LimitCheck,
    pub rigidity_j: LimitCheck,
    pub passed: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FlangeLoadState {
    Design,
    Sustained,
    SustainedInstalled,
    Operating,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlangeOperatingCheck {
    pub condition_id: Option<String>,
    pub load_state: FlangeLoadState,
    pub frictionless: bool,
    pub pressure_mpa: f64,
    pub external_axial_kn: f64,
    pub external_bending_knm: f64,
    pub external_pressure_mpa: f64,
    pub equivalent_pressure_mpa: f64,
    pub wm1_kn: f64,
    pub w_kn: f64,
    pub bolt_area_mm2: LimitCheck,
    pub checks: FlangeStressChecks,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlangeDesignResult {
    pub location: Option<FlangeLocation>,
    pub m: f64,
    pub y_mpa: f64,
    pub basic_gasket_width_mm: f64,
    pub effective_gasket_width_mm: f64,
    pub gasket_reaction_diameter_mm: f64,
    pub wm2_kn: f64,
    pub seating_w_kn: f64,
    pub bolt_area_mm2: LimitCheck,
    pub bolt_spacing_mm: Option<LimitCheck>,
    pub bolt_spacing_stress_factor: f64,
    pub seating: FlangeStressChecks,
    pub operating_cases: Vec<FlangeOperatingCheck>,
    pub pcc1: Option<Pcc1Result>,
    pub appendix2_passed: bool,
    pub passed: bool,
}

pub(super) fn positive(label: &str, numbers: &[f64]) -> Result<(), String> {
    if numbers.iter().all(|&x| x.is_finite() && x > 0.0) {
        Ok(())
    } else {
        Err(format!("{label} must be finite and positive"))
    }
}

pub(super) fn nonnegative(label: &str, numbers: &[f64]) -> Result<(), String> {
    if numbers.iter().all(|&x| x.is_finite() && x >= 0.0) {
        Ok(())
    } else {
        Err(format!("{label} must be finite and nonnegative"))
    }
}

struct OperatingLoad {
    condition_id: Option<String>,
    state: FlangeLoadState,
    frictionless: bool,
    pressure_mpa: f64,
    axial_kn: f64,
    bending_knm: f64,
    local_bending_knm: [f64; 2],
}

/// Check a single flange. With a modeled cut, evaluate the solved SUS and OPE section forces
/// for each condition, with distinct rows for any alternate support or friction states.
pub fn check_flange_design(
    input: &FlangeDesignInput,
    model: Option<(&PipingNetwork, FlangeLocation, &StressOptions)>,
) -> Result<FlangeDesignResult, String> {
    let geometry = input.geometry;
    let bolts = input.bolts;
    let gasket = input.gasket;
    positive(
        "Flange and bolting dimensions",
        &[
            geometry.outside_diameter_mm,
            geometry.bore_mm,
            geometry.bolt_circle_mm,
            geometry.thickness_mm,
            geometry.hub_small_mm,
            geometry.hub_large_mm,
            geometry.hub_length_mm,
            bolts.diameter_mm,
            bolts.hole_diameter_mm,
            bolts.root_area_per_bolt_mm2,
            gasket.contact_id_mm,
            gasket.contact_od_mm,
        ],
    )?;
    for allowables in [input.operating, input.seating] {
        positive(
            "Flange, neck and bolt allowables and flange modulus",
            &[
                allowables.flange_mpa,
                allowables.neck_mpa,
                allowables.bolt_mpa,
                allowables.modulus_mpa,
            ],
        )?;
    }
    nonnegative("Design pressure", &[input.design_pressure_mpa])?;
    if bolts.count < 2
        || bolts.hole_diameter_mm < bolts.diameter_mm
        || bolts.root_area_per_bolt_mm2 > PI / 4.0 * bolts.diameter_mm.powi(2)
        || geometry.outside_diameter_mm < geometry.bolt_circle_mm + bolts.hole_diameter_mm
        || geometry.hub_large_mm < geometry.hub_small_mm
        || geometry.bolt_circle_mm - bolts.hole_diameter_mm
            < geometry.bore_mm + 2.0 * geometry.hub_large_mm
    {
        return Err("Inconsistent flange, hub, or bolt pattern dimensions".into());
    }
    if gasket.contact_id_mm < geometry.bore_mm
        || gasket.contact_od_mm <= gasket.contact_id_mm
        || gasket.contact_od_mm > geometry.bolt_circle_mm - bolts.hole_diameter_mm
    {
        return Err("Gasket contact must lie between the flange bore and the bolt holes".into());
    }

    let (m, y_mpa) = gasket.factors.values(gasket.table_basis);
    nonnegative("Gasket factors m and y", &[m, y_mpa])?;
    if m == 0.0 && y_mpa == 0.0 {
        return Err("Enter factors for a non-self-energizing gasket".into());
    }
    let (b0, b, g) = gasket_dimensions(gasket)?;
    let calc = FlangeCalculation::new(geometry, bolts, m, g)?;
    let total_bolt_area = bolts.total_root_area_mm2();
    positive("Total bolt root area", &[total_bolt_area])?;

    // 2-5(c)(2) and (d). Use the exact geometric pi as in PTB-4-2013 E4.16.1/2.
    let wm2_n = PI * b * g * y_mpa;
    let am2 = wm2_n / input.seating.bolt_mpa;
    nonnegative(
        "Calculated gasket seating load and bolt area",
        &[wm2_n, am2],
    )?;

    let mut loads = vec![OperatingLoad {
        condition_id: None,
        state: FlangeLoadState::Design,
        frictionless: false,
        pressure_mpa: input.design_pressure_mpa,
        axial_kn: 0.0,
        bending_knm: 0.0,
        local_bending_knm: [0.; 2],
    }];
    if let Some((network, location, options)) = model {
        loads.extend(model_loads(network, location, options)?);
    }

    let mut max_pressure_mpa = input.design_pressure_mpa;
    let mut am = am2;
    let mut operating_cases = Vec::with_capacity(loads.len());
    for load in loads {
        nonnegative(
            "Case pressure and bending moment",
            &[load.pressure_mpa, load.bending_knm],
        )?;
        if !load.axial_kn.is_finite() {
            return Err("Case axial force must be finite".into());
        }
        let external_pressure_mpa =
            equivalent_pressure_kpa(load.axial_kn, load.bending_knm, g / 1000.0) / 1000.0;
        let pressure = load.pressure_mpa + external_pressure_mpa;
        max_pressure_mpa = max_pressure_mpa.max(load.pressure_mpa);
        // 2-3, 2-5(c)(1), (d), (e)(4), and 2-6 with moment arms from Table 2-6.
        let h = PI / 4.0 * g.powi(2) * pressure;
        let hd = PI / 4.0 * geometry.bore_mm.powi(2) * pressure;
        let hp = 2.0 * b * PI * g * m * pressure;
        let wm1_n = h + hp;
        let required_area = wm1_n / input.operating.bolt_mpa;
        let moment = hd * calc.hd + (h - hd) * calc.ht + hp * calc.hg;
        nonnegative(
            "Calculated operating pressure, bolt load and area",
            &[pressure, wm1_n, required_area],
        )?;
        am = am.max(required_area);
        operating_cases.push(FlangeOperatingCheck {
            condition_id: load.condition_id,
            load_state: load.state,
            frictionless: load.frictionless,
            pressure_mpa: load.pressure_mpa,
            external_axial_kn: load.axial_kn,
            external_bending_knm: load.bending_knm,
            external_pressure_mpa,
            equivalent_pressure_mpa: pressure,
            wm1_kn: wm1_n / 1000.0,
            w_kn: wm1_n / 1000.0,
            bolt_area_mm2: LimitCheck::minimum(total_bolt_area, required_area),
            checks: calc.checks(moment, input.operating)?,
        });
    }

    // 2-5(e)(5) and 2-6 eq. (6). One seating design uses the governing required bolt area.
    let seating_w_n = (am + total_bolt_area) * input.seating.bolt_mpa / 2.0;
    let seating = calc.checks(seating_w_n * calc.hg, input.seating)?;
    let bolt_area = LimitCheck::minimum(total_bolt_area, am);
    let pcc1 = input
        .pcc1
        .map(|pcc| pcc.evaluate(bolts, max_pressure_mpa))
        .transpose()?;
    let appendix2_passed = bolt_area.passed
        && calc.spacing.is_none_or(|spacing| spacing.passed)
        && seating.passed
        && operating_cases.iter().all(|case| case.checks.passed);
    let passed = appendix2_passed && pcc1.is_none_or(|assembly| assembly.passed);

    Ok(FlangeDesignResult {
        location: model.map(|(_, location, _)| location),
        m,
        y_mpa,
        basic_gasket_width_mm: b0,
        effective_gasket_width_mm: b,
        gasket_reaction_diameter_mm: g,
        wm2_kn: wm2_n / 1000.0,
        seating_w_kn: seating_w_n / 1000.0,
        bolt_area_mm2: bolt_area,
        bolt_spacing_mm: calc.spacing,
        bolt_spacing_stress_factor: calc.spacing_factor,
        seating,
        operating_cases,
        pcc1,
        appendix2_passed,
        passed,
    })
}

fn gasket_dimensions(gasket: FlangeGasket) -> Result<(f64, f64, f64), String> {
    // ASME BPVC VIII-1 (2015), paragraph 2-3 and Table 2-5.2.
    let n = (gasket.contact_od_mm - gasket.contact_id_mm) / 2.0;
    let b0 = match gasket.facing {
        GasketFacing::Flat => n / 2.0,
        GasketFacing::NubbinColumnIi { nubbin_width_mm } => {
            positive("Nubbin width", &[nubbin_width_mm])?;
            if nubbin_width_mm > n / 2.0 {
                return Err("Nubbin width must be at most half the gasket contact width".into());
            }
            (nubbin_width_mm + 3.0 * n) / 8.0
        }
        GasketFacing::BasicWidth { basic_width_mm } => basic_width_mm,
    };
    positive("Basic gasket width", &[b0])?;
    if b0 > n {
        return Err("Basic gasket width exceeds the gasket contact width".into());
    }
    let (threshold, cb) = match gasket.table_basis {
        GasketTableBasis::Si => (6.0, 2.5),
        GasketTableBasis::UsCustomary => (0.25 * 25.4, 0.5 * 25.4_f64.sqrt()),
    };
    let (b, g) = if b0 <= threshold {
        (b0, (gasket.contact_id_mm + gasket.contact_od_mm) / 2.0)
    } else {
        let b = cb * b0.sqrt();
        (b, gasket.contact_od_mm - 2.0 * b)
    };
    positive("Effective gasket width and reaction diameter", &[b, g])?;
    Ok((b0, b, g))
}

struct FlangeCalculation {
    geometry: FlangeGeometry,
    integral: bool,
    ring: RingFactors,
    hub: HubFactors,
    h0: f64,
    e: f64,
    l: f64,
    hd: f64,
    ht: f64,
    hg: f64,
    spacing: Option<LimitCheck>,
    spacing_factor: f64,
}

impl FlangeCalculation {
    fn new(geometry: FlangeGeometry, bolts: BoltPattern, m: f64, g: f64) -> Result<Self, String> {
        let integral = geometry.flange_type == FlangeDesignType::IntegralWeldNeck;
        let bore = geometry.bore_mm;
        let t = geometry.thickness_mm;
        let g0 = geometry.hub_small_mm;
        let g1 = geometry.hub_large_mm;

        // 2-3, Figure 2-7.1 and Table 2-7.1.
        let h0 = (bore * g0).sqrt();
        let ring = RingFactors::new(geometry.outside_diameter_mm / bore);
        let hub = HubFactors::new(g1 / g0, geometry.hub_length_mm / h0, integral);
        positive(
            "Flange geometry factors",
            &[
                h0,
                ring.t,
                ring.u,
                ring.y,
                ring.z,
                hub.f_flexibility,
                hub.v,
                hub.f_stress,
            ],
        )?;
        let d = ring.u * g0.powi(2) * h0 / hub.v;
        let e = hub.f_flexibility / h0;
        let l = (t * e + 1.0) / ring.t + t.powi(3) / d;
        positive("Calculated flange factors d, e and L", &[d, e, l])?;

        // ASME BPVC VIII-1 (2015), Table 2-6. R + g1 = (C - B)/2.
        let hg = (geometry.bolt_circle_mm - g) / 2.0;
        let half_cb = (geometry.bolt_circle_mm - bore) / 2.0;
        let hd = if integral {
            half_cb - g1 / 2.0
        } else {
            half_cb
        };
        let ht = (half_cb + hg) / 2.0;

        // 2-3 (circumferential spacing option), 2-5(d) eq. (3), and 2-6 eq. (7).
        let bs = PI * geometry.bolt_circle_mm / f64::from(bolts.count);
        let bolt_diameters = 2.0 * bolts.diameter_mm;
        let spacing = bolts
            .check_spacing
            .then(|| LimitCheck::maximum(bs, bolt_diameters + 6.0 * t / (m + 0.5)));
        let spacing_factor = if bolts.check_spacing {
            (bs / (bolt_diameters + t)).sqrt().max(1.0)
        } else {
            1.0
        };

        Ok(Self {
            geometry,
            integral,
            ring,
            hub,
            h0,
            e,
            l,
            hd,
            ht,
            hg,
            spacing,
            spacing_factor,
        })
    }

    fn checks(
        &self,
        moment_nmm: f64,
        allowables: FlangeAllowables,
    ) -> Result<FlangeStressChecks, String> {
        let g = self.geometry;
        let stress_moment = moment_nmm * self.spacing_factor;
        // 2-7(a), eqs. (8)–(10), with bore B in the longitudinal stress formula.
        let ring_section = g.thickness_mm.powi(2) * g.bore_mm;
        let sh = self.hub.f_stress * stress_moment / (self.l * g.hub_large_mm.powi(2) * g.bore_mm);
        let sr = (1.33 * g.thickness_mm * self.e + 1.0) * stress_moment / (self.l * ring_section);
        let st = self.ring.y * stress_moment / ring_section - self.ring.z * sr;

        // 2-8(a), including the butt-welded integral hub limit in 2-8(a)(1)(-b).
        let sf = allowables.flange_mpa;
        let sh_limit = if self.integral {
            (1.5 * sf).min(2.5 * allowables.neck_mpa)
        } else {
            1.5 * sf
        };

        // ASME BPVC VIII-1 (2015), Table 2-14. Use the moment before bolt spacing correction.
        let k = if self.integral { 0.3 } else { 0.2 };
        let j = 52.14 * self.hub.v * moment_nmm
            / (self.l * allowables.modulus_mpa * g.hub_small_mm.powi(2) * k * self.h0);
        let sh_sr = (sh + sr) / 2.0;
        let sh_st = (sh + st) / 2.0;
        if ![
            moment_nmm,
            stress_moment,
            sh,
            sr,
            st,
            sh_sr,
            sh_st,
            sh_limit,
            j,
        ]
        .iter()
        .all(|x| x.is_finite())
        {
            return Err(
                "Calculated flange moments, stresses or rigidity exceed the numerical range".into(),
            );
        }
        Ok(FlangeStressChecks {
            moment_knm: moment_nmm / 1e6,
            stress_moment_knm: stress_moment / 1e6,
            sh_mpa: LimitCheck::maximum(sh, sh_limit),
            sr_mpa: LimitCheck::maximum(sr, sf),
            st_mpa: LimitCheck::maximum(st, sf),
            sh_sr_mpa: LimitCheck::maximum(sh_sr, sf),
            sh_st_mpa: LimitCheck::maximum(sh_st, sf),
            rigidity_j: LimitCheck::maximum(j, 1.0),
            passed: sh <= sh_limit
                && sr <= sf
                && st <= sf
                && sh_sr <= sf
                && sh_st <= sf
                && j <= 1.0,
        })
    }
}

fn model_loads(
    network: &PipingNetwork,
    location: FlangeLocation,
    options: &StressOptions,
) -> Result<Vec<OperatingLoad>, String> {
    let edge = network
        .edges
        .iter()
        .find(|edge| edge.id == location.edge_id)
        .ok_or_else(|| format!("Flange edge {} is missing", location.edge_id))?;
    if edge.from != location.node_id && edge.to != location.node_id {
        return Err(format!(
            "Flange node {} is not an end of edge {}",
            location.node_id, edge.id
        ));
    }
    let ambient = OperatingCondition {
        id: "DEFAULT".into(),
        name: "Ambient".into(),
        temperature_c: network.install_temperature_c,
        pressure_pa: 0.0,
        cycles: 7_000,
    };
    let conditions = if network.conditions.is_empty() {
        std::slice::from_ref(&ambient)
    } else {
        &network.conditions
    };
    let mut loads = Vec::new();
    for condition in conditions {
        let (stress, solution) = solve_condition(network, condition, options)?;
        if !stress.converged {
            return Err(format!(
                "Stress solve did not converge for condition {}",
                condition.id
            ));
        }
        loads.extend(cut_loads(&solution, location)?.loads);
    }
    Ok(loads)
}

struct CutLoads {
    temperature_c: f64,
    local_axes_yz: [[f64; 3]; 2],
    loads: Vec<OperatingLoad>,
}

// Both the single Appendix 2 check and the register take the same side
// of the same member, including alternative sustained and friction states.
fn cut_loads(
    solution: &crate::check::ConditionSolution,
    location: FlangeLocation,
) -> Result<CutLoads, String> {
    let condition = &solution.cond;
    let mut loads = Vec::new();
    let compiled = &solution.compiled;
    let edge = compiled
        .edges
        .iter()
        .find(|edge| edge.edge_id == location.edge_id)
        .ok_or_else(|| {
            format!(
                "Flange edge {} is not in the structural model",
                location.edge_id
            )
        })?;
    let pressure = edge.pressure_pa / 1e6;
    let mut members = compiled
        .elements
        .iter()
        .filter(|meta| meta.edge_id == location.edge_id)
        .filter_map(|meta| {
            compiled
                .ope_input
                .elements
                .get(&meta.solver_element_id.to_string())
        })
        .filter(|element| element.node_i == location.node_id || element.node_j == location.node_id);
    let member = members.next().ok_or_else(|| {
        format!(
            "Flange node {} has no modeled section on edge {} (check trimmed bends)",
            location.node_id, location.edge_id
        )
    })?;
    if members.next().is_some() {
        return Err(format!(
            "Flange node {} has multiple modeled sections on edge {}",
            location.node_id, location.edge_id
        ));
    }
    let at_start = member.node_i == location.node_id;
    for (index, case) in solution.cases.iter().enumerate() {
        let mut add_case = |state, forces: &[dedaliano_engine::types::ElementForces3D]| {
            let f = forces
                .iter()
                .find(|f| f.element_id == member.id)
                .ok_or_else(|| {
                    format!(
                        "Missing section forces for flange edge {} in {}",
                        location.edge_id, condition.id
                    )
                })?;
            // Axial section force is positive in tension at both solver ends.
            let (n, my, mz) = if at_start {
                (f.n_start, f.my_start, f.mz_start)
            } else {
                (f.n_end, f.my_end, f.mz_end)
            };
            loads.push(OperatingLoad {
                condition_id: Some(condition.id.clone()),
                state,
                frictionless: index > 0,
                pressure_mpa: pressure,
                axial_kn: n,
                bending_knm: my.hypot(mz),
                local_bending_knm: [my, mz],
            });
            Ok::<_, String>(())
        };
        add_case(FlangeLoadState::Sustained, &case.sus.element_forces)?;
        if let Some(installed) = &case.sus_installed {
            add_case(
                FlangeLoadState::SustainedInstalled,
                &installed.element_forces,
            )?;
        }
        add_case(FlangeLoadState::Operating, &case.ope.element_forces)?;
    }
    // Follow the frame used for member diagrams, including vertical and reversed cuts.
    let nodes = &compiled.ope_input.nodes;
    let a = nodes
        .get(&member.node_i.to_string())
        .ok_or("Missing flange member start")?;
    let b = nodes
        .get(&member.node_j.to_string())
        .ok_or("Missing flange member end")?;
    let (_, ey, ez) = dedaliano_engine::element::compute_local_axes_3d(
        a.x,
        a.y,
        a.z,
        b.x,
        b.y,
        b.z,
        member.local_yx,
        member.local_yy,
        member.local_yz,
        member.roll_angle,
        false,
    );
    if !ey.iter().chain(&ez).all(|x| x.is_finite()) {
        return Err("Invalid flange member axes".into());
    }
    Ok(CutLoads {
        temperature_c: edge.temperature_c,
        local_axes_yz: [ey, ez],
        loads,
    })
}
