//! ASME PCC-1 (2010), Appendix O joint-component method.

use std::f64::consts::PI;

use serde::{Deserialize, Serialize};

use super::{nonnegative, positive, BoltPattern, LimitCheck};

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pcc1Input {
    /// Full effective sealing area for PCC-1, independent of the Appendix 2 width b.
    pub gasket_area_mm2: f64,
    pub gasket_id_mm: f64,
    pub gasket_target_mpa: f64,
    pub gasket_min_seating_mpa: f64,
    pub gasket_min_operating_mpa: f64,
    pub gasket_max_mpa: f64,
    /// Fraction of gasket load remaining after relaxation. O-4.1(i) defaults to 0.7.
    pub gasket_retained_fraction: Option<f64>,
    pub gasket_max_rotation_deg: f64,
    pub bolt_min_mpa: f64,
    pub bolt_max_mpa: f64,
    /// Limiting bolt stress from an applicable O-5 analysis or table.
    pub flange_limit_mpa: f64,
    /// Sum of flange rotations at the supplied flange limit.
    pub flange_rotation_at_limit_deg: f64,
    pub flange_yield: Option<FlangeYield>,
    pub nut_factor: Option<f64>,
    /// User-selected assembly stress for evaluating a different candidate under O-4.2.
    pub assembly_stress_mpa: Option<f64>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlangeYield {
    pub assembly_mpa: f64,
    pub operating_mpa: f64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pcc1Result {
    pub target_from_gasket_mpa: f64,
    pub selected_stress_mpa: f64,
    pub assembly_load_kn: f64,
    pub torque_per_bolt_nm: Option<f64>,
    pub max_pressure_mpa: f64,
    pub gasket_retained_fraction: f64,
    /// None when the assembly and operating yield stresses were not supplied.
    pub yielding_limit_adjusted: Option<bool>,
    pub bolt_min: LimitCheck,
    pub bolt_max: LimitCheck,
    pub flange_limit: LimitCheck,
    pub gasket_seating: LimitCheck,
    pub gasket_operating: LimitCheck,
    pub gasket_max: LimitCheck,
    pub flange_rotation: LimitCheck,
    pub feasible_min_mpa: f64,
    pub feasible_max_mpa: f64,
    pub passed: bool,
}

impl Pcc1Input {
    pub(super) fn evaluate(
        self,
        bolts: BoltPattern,
        max_pressure_mpa: f64,
    ) -> Result<Pcc1Result, String> {
        positive(
            "PCC-1 area, limits, rotation and target",
            &[
                self.gasket_area_mm2,
                self.gasket_id_mm,
                self.gasket_target_mpa,
                self.gasket_max_mpa,
                self.gasket_max_rotation_deg,
                self.bolt_max_mpa,
                self.flange_limit_mpa,
                self.flange_rotation_at_limit_deg,
            ],
        )?;
        nonnegative(
            "PCC-1 minimum stresses",
            &[
                self.bolt_min_mpa,
                self.gasket_min_seating_mpa,
                self.gasket_min_operating_mpa,
            ],
        )?;
        if self.bolt_min_mpa > self.bolt_max_mpa
            || self.gasket_min_seating_mpa > self.gasket_max_mpa
        {
            return Err("PCC-1 minimum stress exceeds the corresponding maximum".into());
        }
        let retained = self.gasket_retained_fraction.unwrap_or(0.7);
        if !(0.0 < retained && retained <= 1.0) {
            return Err("PCC-1 gasket retained fraction must be in (0, 1]".into());
        }

        // O-4.2 Step 4, footnote 2: adjust the deformation limit when the yield drop triggers it.
        let yield_factor = if let Some(yield_stress) = self.flange_yield {
            positive(
                "PCC-1 flange yield stresses",
                &[yield_stress.assembly_mpa, yield_stress.operating_mpa],
            )?;
            let ratio = yield_stress.operating_mpa / yield_stress.assembly_mpa;
            if 1.0 - ratio > 1.25 * retained {
                ratio
            } else {
                1.0
            }
        } else {
            1.0
        };

        let total_bolt_area = bolts.total_root_area_mm2();
        let area_ratio = self.gasket_area_mm2 / total_bolt_area;
        let flange_limit = self.flange_limit_mpa * yield_factor;
        // O-4.2 Steps 1–4, equations (O-1), (O-4), (O-5), (O-6).
        let target = self.gasket_target_mpa * area_ratio;
        let proposal = target
            .min(self.bolt_max_mpa)
            .max(self.bolt_min_mpa)
            .min(flange_limit);
        let selected = self.assembly_stress_mpa.unwrap_or(proposal);
        nonnegative("PCC-1 selected assembly stress", &[selected])?;

        // O-4.2 Steps 5–8, equations (O-7) through (O-10).
        let seating_min = self.gasket_min_seating_mpa * area_ratio;
        let operating_min = (self.gasket_min_operating_mpa * self.gasket_area_mm2
            + PI / 4.0 * max_pressure_mpa * self.gasket_id_mm.powi(2))
            / (retained * total_bolt_area);
        let gasket_max = self.gasket_max_mpa * area_ratio;
        let rotation_max =
            flange_limit * self.gasket_max_rotation_deg / self.flange_rotation_at_limit_deg;
        nonnegative(
            "PCC-1 calculated stress limits",
            &[target, seating_min, operating_min, gasket_max, rotation_max],
        )?;
        let feasible_min = self.bolt_min_mpa.max(seating_min).max(operating_min);
        let feasible_max = self
            .bolt_max_mpa
            .min(flange_limit)
            .min(gasket_max)
            .min(rotation_max);
        let torque_per_bolt_nm = if let Some(nut_factor) = self.nut_factor {
            positive("PCC-1 nut factor", &[nut_factor])?;
            // O-3.2 equation (O-2M), stress in MPa, area in mm², diameter in mm.
            let torque =
                selected * nut_factor * bolts.root_area_per_bolt_mm2 * bolts.diameter_mm / 1000.0;
            nonnegative("PCC-1 calculated torque", &[torque])?;
            Some(torque)
        } else {
            None
        };
        let assembly_load_kn = selected * total_bolt_area / 1000.0;
        nonnegative("PCC-1 calculated assembly load", &[assembly_load_kn])?;
        Ok(Pcc1Result {
            target_from_gasket_mpa: target,
            selected_stress_mpa: selected,
            assembly_load_kn,
            torque_per_bolt_nm,
            max_pressure_mpa,
            gasket_retained_fraction: retained,
            yielding_limit_adjusted: self.flange_yield.map(|_| yield_factor < 1.0),
            bolt_min: LimitCheck::minimum(selected, self.bolt_min_mpa),
            bolt_max: LimitCheck::maximum(selected, self.bolt_max_mpa),
            flange_limit: LimitCheck::maximum(selected, flange_limit),
            gasket_seating: LimitCheck::minimum(selected, seating_min),
            gasket_operating: LimitCheck::minimum(selected, operating_min),
            gasket_max: LimitCheck::maximum(selected, gasket_max),
            flange_rotation: LimitCheck::maximum(selected, rotation_max),
            feasible_min_mpa: feasible_min,
            feasible_max_mpa: feasible_max,
            passed: selected >= feasible_min && selected <= feasible_max,
        })
    }
}
