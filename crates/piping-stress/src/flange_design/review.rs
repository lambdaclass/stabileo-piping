//! One structural solve per condition, regardless of the number of declared cuts.
use super::{cut_loads, solve_condition, FlangeLoadState, FlangeLocation};
use crate::flanges::{
    b165_pressure_rating_kpa, equivalent_pressure_kpa, FlangeClass, FlangeMaterialGroup,
};
use crate::occasional::{network_fingerprint, uses_initial_stop_stiffness};
use crate::StressOptions;
use piping_ir::{EdgeKind, PipingNetwork};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FlangeSpec {
    pub location: FlangeLocation,
    pub flange_class: FlangeClass,
    pub material_group: FlangeMaterialGroup,
    /// Effective gasket reaction diameter, never inferred from nominal bore.
    pub gasket_diameter_mm: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreeningCase {
    pub condition_id: String,
    pub load_state: FlangeLoadState,
    pub frictionless: bool,
    pub temperature_c: f64,
    pub pressure_kpa: f64,
    pub axial_kn: f64,
    pub bending_knm: f64,
    /// Signed section components [My, Mz] in the solver member frame.
    pub local_bending_knm: [f64; 2],
    /// Unit directions of local +Y and +Z expressed in plant XYZ.
    pub local_axes_yz: [[f64; 3]; 2],
    pub external_kpa: f64,
    pub total_kpa: f64,
    pub rating_kpa: f64,
    pub ratio: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlangeRow {
    pub spec: FlangeSpec,
    pub cases: Vec<ScreeningCase>,
    pub issue: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlangeReview {
    pub network_fingerprint: String,
    pub rows: Vec<FlangeRow>,
    pub warnings: Vec<String>,
}

fn check_cut(net: &PipingNetwork, spec: FlangeSpec) -> Result<(), String> {
    let loc = spec.location;
    let edge = net
        .edges
        .iter()
        .find(|e| e.id == loc.edge_id)
        .ok_or("Unknown pipe")?;
    if edge.from != loc.node_id && edge.to != loc.node_id {
        return Err("Node is not an end of this pipe".into());
    }
    let EdgeKind::Pipe { dn, .. } = edge.kind else {
        return Err("Choose the adjacent pipe, not the equipment".into());
    };
    let max_dn = if spec.flange_class == FlangeClass::Class2500 {
        300
    } else {
        600
    };
    if !(15..=max_dn).contains(&dn) {
        return Err("Outside the B16.5 nominal size range for this class".into());
    }
    super::positive(
        "Gasket reaction diameter G (mm)",
        &[spec.gasket_diameter_mm, spec.gasket_diameter_mm / 1000.],
    )
}

pub fn review_flanges(
    net: &PipingNetwork,
    specs: &[FlangeSpec],
    options: &StressOptions,
) -> Result<FlangeReview, String> {
    if specs.is_empty() {
        return Err("Declare at least one flange cut".into());
    }
    if uses_initial_stop_stiffness(net) {
        return Err("Bilinear stops require a separate nonlinear review".into());
    }
    let mut keys = HashSet::new();
    let mut rows = Vec::new();
    for &spec in specs {
        if !keys.insert((spec.location.edge_id, spec.location.node_id)) {
            return Err("Duplicate flange cut".into());
        }
        rows.push(FlangeRow {
            spec,
            cases: vec![],
            issue: check_cut(net, spec).err(),
        });
    }
    let mut ids = HashSet::new();
    if net.conditions.is_empty()
        || net
            .conditions
            .iter()
            .any(|c| c.id.trim().is_empty() || !ids.insert(&c.id))
    {
        return Err("Provide operating conditions with unique, non-empty IDs".into());
    }
    let mut warnings = vec![];
    for condition in &net.conditions {
        let (stress, solution) = solve_condition(net, condition, options)?;
        if !stress.converged {
            return Err(format!(
                "Stress solve did not converge for {}",
                condition.id
            ));
        }
        for warning in stress.warnings {
            warnings.push(format!("{} · {warning}", condition.id));
        }
        for row in rows.iter_mut().filter(|row| row.issue.is_none()) {
            if let Err(issue) = row.add_condition(&solution) {
                // A partial envelope can hide the governing load.
                row.cases.clear();
                row.issue = Some(format!("{} · {issue}", condition.id));
            }
        }
    }
    Ok(FlangeReview {
        network_fingerprint: network_fingerprint(net),
        rows,
        warnings,
    })
}

impl FlangeRow {
    fn add_condition(&mut self, solution: &crate::check::ConditionSolution) -> Result<(), String> {
        let spec = self.spec;
        let super::CutLoads {
            temperature_c,
            loads,
            local_axes_yz,
        } = cut_loads(solution, spec.location)?;
        let rating_kpa =
            b165_pressure_rating_kpa(spec.material_group, spec.flange_class, temperature_c)
                .filter(|r| r.is_finite() && *r > 0.)
                .ok_or("Temperature outside the rating table")?;
        if loads.is_empty() {
            return Err("No structural load cases".into());
        }
        for load in loads {
            let pressure_kpa = load.pressure_mpa * 1000.;
            let axial_kn = load.axial_kn;
            let bending_knm = load.bending_knm;
            let external_kpa =
                equivalent_pressure_kpa(axial_kn, bending_knm, spec.gasket_diameter_mm / 1000.);
            let total_kpa = pressure_kpa + external_kpa;
            let ratio = total_kpa / rating_kpa;
            if !axial_kn.is_finite() || !temperature_c.is_finite() {
                return Err("Invalid section data".into());
            }
            super::nonnegative(
                "Pressure, bending and utilization",
                &[pressure_kpa, bending_knm, external_kpa, total_kpa, ratio],
            )?;
            self.cases.push(ScreeningCase {
                condition_id: solution.cond.id.clone(),
                load_state: load.state,
                frictionless: load.frictionless,
                temperature_c,
                pressure_kpa,
                axial_kn,
                bending_knm,
                local_bending_knm: load.local_bending_knm,
                local_axes_yz,
                external_kpa,
                total_kpa,
                rating_kpa,
                ratio,
            });
        }
        Ok(())
    }
}
