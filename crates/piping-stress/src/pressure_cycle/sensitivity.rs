use super::{difference, History, PressureContact, PressureStep, StressRange};
use crate::compiler::BEND_CHORDS;
use piping_ir::NodeId;
use serde::Serialize;

/// Maxima across all faces and shared pressure increments. The coarser history
/// starts independently from zero slip. This comparison is not an error bound.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StepSensitivity {
    pub coarser_steps_per_leg: usize,
    pub compared_steps: usize,
    pub max_motion_difference_m: f64,
    pub max_friction_difference_kn: f64,
    pub max_normal_difference_kn: f64,
    /// Number of (face, sample) pairs classified differently between grids.
    pub state_changes: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_state_change: Option<StateChange>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StateChange {
    /// Index into the requested history. Pressure alone cannot distinguish legs.
    pub step: usize,
    pub gap_id: usize,
    pub node_id: NodeId,
    pub coarser_state: &'static str,
    pub requested_state: &'static str,
}

fn distance(a: [f64; 3], b: [f64; 3]) -> f64 {
    let [x, y, z] = difference(a, b);
    x.hypot(y).hypot(z)
}

/// Compare independent histories on two bend meshes at identical load steps.
/// Stress differences compare edge envelopes. Refined element IDs and local
/// wall frames are mesh-specific and must never index the requested history.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BendSensitivity {
    pub base_chords_per_bend: usize,
    pub refined_chords_per_bend: usize,
    pub bend_count: usize,
    pub compared_steps: usize,
    pub max_motion_difference_m: f64,
    pub max_friction_difference_kn: f64,
    pub max_normal_difference_kn: f64,
    pub state_changes: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_state_change: Option<BendStateChange>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_stress_difference_mpa: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_range_difference_mpa: Option<f64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BendStateChange {
    pub step: usize,
    pub gap_id: usize,
    pub node_id: NodeId,
    pub base_state: &'static str,
    pub refined_state: &'static str,
}

#[derive(Default)]
struct ContactDifferences<'a> {
    motion: f64,
    friction: f64,
    normal: f64,
    changes: usize,
    first: Option<(usize, &'a PressureContact, &'a PressureContact)>,
}

fn contacts<'a>(
    base: &'a [PressureStep],
    other: &'a [PressureStep],
    stride: usize,
) -> Result<ContactDifferences<'a>, String> {
    if base.len() + stride - 1 != stride * other.len() {
        return Err("Pressure history lengths do not match".into());
    }
    let mut result = ContactDifferences::default();
    for (k, (a, b)) in base.iter().step_by(stride).zip(other).enumerate() {
        if a.factor != b.factor
            || a.pressure_pa != b.pressure_pa
            || a.contacts.len() != b.contacts.len()
        {
            return Err("Pressure samples or face counts do not match".into());
        }
        for (x, y) in a.contacts.iter().zip(&b.contacts) {
            if x.gap_id != y.gap_id || x.node_id != y.node_id || x.normal != y.normal {
                return Err("Contact identities differ across pressure grids".into());
            }
            result.motion = result.motion.max(distance(x.relative_m, y.relative_m));
            result.friction = result.friction.max(distance(x.friction_kn, y.friction_kn));
            result.normal = result.normal.max((x.normal_kn - y.normal_kn).abs());
            if x.state != y.state {
                result.changes += 1;
                result.first.get_or_insert((stride * k, x, y));
            }
        }
    }
    Ok(result)
}

pub(super) fn pressure_steps(
    fine: &[PressureStep],
    coarse: &[PressureStep],
    count: usize,
) -> Result<StepSensitivity, String> {
    let d = contacts(fine, coarse, 2)?;
    Ok(StepSensitivity {
        coarser_steps_per_leg: count,
        compared_steps: coarse.len(),
        max_motion_difference_m: d.motion,
        max_friction_difference_kn: d.friction,
        max_normal_difference_kn: d.normal,
        state_changes: d.changes,
        first_state_change: d.first.map(|(step, requested, coarse)| StateChange {
            step,
            gap_id: requested.gap_id,
            node_id: requested.node_id,
            coarser_state: coarse.state,
            requested_state: requested.state,
        }),
    })
}

// Both stress tables are emitted in ascending network edge order.
fn envelope_difference<T>(
    base: &[T],
    refined: &[T],
    read: impl Fn(&T) -> (usize, f64),
) -> Option<f64> {
    if base.is_empty() || base.len() != refined.len() {
        return None;
    }
    base.iter().zip(refined).try_fold(0_f64, |peak, (x, y)| {
        let (i, a) = read(x);
        let (j, b) = read(y);
        (i == j).then_some(peak.max((a - b).abs()))
    })
}

impl History {
    pub(super) fn check_refinement_cost(&self) -> Result<(), String> {
        // Limit the extra static solves independently of the stress pair cap.
        const MAX_ELEMENT_SAMPLES: usize = 20_000;
        let refined = self.elements + BEND_CHORDS * self.bend_nodes.len();
        if refined.saturating_mul(self.steps.len()) > MAX_ELEMENT_SAMPLES {
            return Err(format!("The refined mesh exceeds {MAX_ELEMENT_SAMPLES} element samples. Reduce steps, cycles or network size."));
        }
        Ok(())
    }

    pub(super) fn compare_bends(
        &self,
        refined: &Self,
        ranges: &[StressRange],
        refined_ranges: &[StressRange],
    ) -> Result<BendSensitivity, String> {
        if self.bend_nodes != refined.bend_nodes
            || refined.elements != self.elements + BEND_CHORDS * self.bend_nodes.len()
        {
            return Err("Generated bends differ across meshes".into());
        }
        let d = contacts(&self.steps, &refined.steps, 1)?;
        let peak = self
            .steps
            .iter()
            .zip(&refined.steps)
            .try_fold(0_f64, |peak, (x, y)| {
                envelope_difference(&x.stresses, &y.stresses, |r| (r.edge_id, r.von_mises_mpa))
                    .map(|value| peak.max(value))
            });
        Ok(BendSensitivity {
            base_chords_per_bend: BEND_CHORDS,
            refined_chords_per_bend: BEND_CHORDS * 2,
            bend_count: self.bend_nodes.len(),
            compared_steps: self.steps.len(),
            max_motion_difference_m: d.motion,
            max_friction_difference_kn: d.friction,
            max_normal_difference_kn: d.normal,
            state_changes: d.changes,
            first_state_change: d.first.map(|(step, base, refined)| BendStateChange {
                step,
                gap_id: base.gap_id,
                node_id: base.node_id,
                base_state: base.state,
                refined_state: refined.state,
            }),
            max_stress_difference_mpa: peak,
            max_range_difference_mpa: envelope_difference(ranges, refined_ranges, |r| {
                (r.edge_id, r.range_mpa)
            }),
        })
    }
}
