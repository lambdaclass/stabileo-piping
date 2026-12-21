//! Restraint properties that the combined support of a node does not carry.
//! The support itself is decided in `combine_parts`; nothing here changes it.
use super::{axis_of, CiiPartKind, CiiRestraintPart, ImportWarning, SupportKind, Vec3};
use std::collections::BTreeSet;

#[derive(Default)]
pub(super) struct SupportLosses {
    friction: Vec<String>,
    // Repeated restraints can have the same node and type but different rates.
    stiffness: BTreeSet<(String, u64)>,
    anchor_gaps: Vec<String>,
}

impl SupportLosses {
    /// Compare what each restraint of a node states with the support built from all of them.
    pub(super) fn check(
        &mut self,
        parts: &[CiiRestraintPart],
        support: &SupportKind,
        pipe_axis: Option<Vec3>,
    ) {
        let along = pipe_axis.and_then(axis_of);
        for part in parts {
            if let Some(mu) = part.friction {
                match support {
                    // Nothing slides at a fully fixed node.
                    SupportKind::Anchor => {}
                    SupportKind::Rest { friction }
                    | SupportKind::Guide { friction, .. }
                    | SupportKind::LineStop { friction, .. } => {
                        if *friction != mu {
                            self.friction
                                .push(format!("{} ({mu}, replaced by {friction})", part.at));
                        }
                    }
                    _ => self.friction.push(format!("{} ({mu})", part.at)),
                }
            }
            if let Some(k) = part
                .flex_stiffness
                .filter(|&k| !holds(support, part, k, along))
            {
                self.stiffness.insert((part.at.clone(), k.to_bits()));
            }
            if let (CiiPartKind::Anchor, Some(gap)) = (&part.kind, part.gap_m) {
                self.anchor_gaps
                    .push(format!("{} ({:.2} mm)", part.at, gap * 1000.0));
            }
        }
    }

    /// A link between two pipe nodes has no friction either.
    pub(super) fn link_friction(&mut self, at: &str, mu: f64) {
        self.friction.push(format!("{at} ({mu})"));
    }

    /// `finite` lists the restraints read with a finite stiffness and their source lines.
    pub(super) fn report(
        self,
        finite: Vec<(String, f64, usize)>,
        warnings: &mut Vec<ImportWarning>,
    ) {
        for (at, k, line) in finite {
            let (code, message) = if self.stiffness.contains(&(at.clone(), k.to_bits())) {
                (
                    "ciiStiffnessLoss",
                    format!("Finite stiffness of restraint {at} is not in the combined support, which holds that direction with another stiffness. Review before analysis."),
                )
            } else {
                (
                    "ciiStiffness",
                    format!("Flexible restraint stiffness preserved on {at}"),
                )
            };
            warnings.push(ImportWarning::new(code, message, Some(line)));
        }
        if !self.friction.is_empty() {
            warnings.push(ImportWarning::new(
                "ciiFrictionLoss",
                format!(
                    "Friction coefficients the combined supports do not carry. Unless a replacement is given, the restraint acts without friction: {}",
                    self.friction.join(", ")
                ),
                None,
            ));
        }
        if !self.anchor_gaps.is_empty() {
            warnings.push(ImportWarning::new(
                "ciiGap",
                format!(
                    "Gaps on anchors are not modeled; the nodes are fully fixed: {}",
                    self.anchor_gaps.join(", ")
                ),
                None,
            ));
        }
    }
}

/// Whether the support has stiffness `k` in every direction the restraint acts.
fn holds(support: &SupportKind, part: &CiiRestraintPart, k: f64, along: Option<usize>) -> bool {
    let SupportKind::Flexible {
        k_trans_kn_m,
        k_rot_knm_rad,
    } = support
    else {
        return false;
    };
    let dofs: [bool; 6] = match &part.kind {
        CiiPartKind::Custom(dofs) => *dofs,
        CiiPartKind::Rest => std::array::from_fn(|j| j == 2),
        CiiPartKind::LineStop => std::array::from_fn(|j| Some(j) == along),
        CiiPartKind::Guide => std::array::from_fn(|j| j < 2 && Some(j) != along),
        CiiPartKind::Anchor | CiiPartKind::Spring { .. } => return false,
    };
    dofs.contains(&true)
        && (0..6).filter(|&j| dofs[j]).all(|j| {
            k == if j < 3 {
                k_trans_kn_m[j]
            } else {
                k_rot_knm_rad[j - 3]
            }
        })
}
