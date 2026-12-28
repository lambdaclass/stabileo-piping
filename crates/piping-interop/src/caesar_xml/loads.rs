//! Input coverage for comparison only. The neutral-file representation cannot
//! distinguish an empty XML field from a real zero for all four load families.
use super::{given, CiiRaw, ImportResult, XmlElement, PRESSURE_KEYS, TEMPERATURE_KEYS};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Coverage {
    #[default]
    Absent,
    Available,
    Incomplete,
}

#[derive(Clone, Debug, Default)]
pub struct ReviewLoads {
    /// Surviving node -> original XML reaction ID, for single ground rests only.
    pub short_rest_sources: std::collections::BTreeMap<usize, usize>,
    pub temperatures: [Coverage; 9],
    pub pressures: [Coverage; 9],
    pub forces: [Coverage; 9],
    pub movements: [Coverage; 9],
    // Even a declared all-zero F vector needs a destination. The neutral
    // format omits these when constructing the nodal load map.
    pub(crate) force_targets: Vec<(usize, usize)>,
}

impl ReviewLoads {
    pub fn rest_source(&self, node: usize) -> usize {
        self.short_rest_sources.get(&node).copied().unwrap_or(node)
    }

    pub(super) fn read(model: &XmlElement) -> Result<Self, String> {
        let mut loads = Self::default();
        for (i, el) in model.children_named("PIPINGELEMENT").enumerate() {
            // A value on the first run carries forward through blanks. A later
            // first occurrence leaves an unknown prefix, even for an explicit zero.
            for (keys, fields) in [
                (TEMPERATURE_KEYS, &mut loads.temperatures),
                (PRESSURE_KEYS, &mut loads.pressures),
            ] {
                for (field, key) in fields.iter_mut().zip(keys) {
                    if *field == Coverage::Absent && given(el, key).is_some() {
                        *field = if i == 0 {
                            Coverage::Available
                        } else {
                            Coverage::Incomplete
                        };
                    }
                }
            }
            for (name, components, fields) in [
                (
                    "FORCESMOMENTS",
                    ["FX", "FY", "FZ", "MX", "MY", "MZ"],
                    &mut loads.forces,
                ),
                (
                    "DISPLACEMENTS",
                    ["DX", "DY", "DZ", "RX", "RY", "RZ"],
                    &mut loads.movements,
                ),
            ] {
                for (j, record) in el.children_named(name).enumerate() {
                    for vector in record.children_named("VECTOR") {
                        if !components.iter().any(|key| given(vector, key).is_some()) {
                            continue;
                        }
                        let n = given(vector, "NUMBER")
                            .filter(|n| n.fract() == 0.0 && (1.0..=9.0).contains(n))
                            .ok_or_else(|| {
                                format!("Invalid {name} VECTOR NUMBER. Expected 1 to 9.")
                            })?;
                        let field = &mut fields[n as usize - 1];
                        // The neutral record accepts only two blocks on each element.
                        if j >= 2
                            || !given(record, "NODE_NUM")
                                .is_some_and(|n| n > 0.0 && n.fract() == 0.0)
                        {
                            *field = Coverage::Incomplete;
                        } else {
                            if name == "FORCESMOMENTS" {
                                loads
                                    .force_targets
                                    .push((n as usize - 1, super::node_number(record, "NODE_NUM")));
                            }
                            if *field == Coverage::Absent {
                                *field = Coverage::Available;
                            }
                        }
                    }
                }
            }
        }
        Ok(loads)
    }

    pub(crate) fn uses(&self, i: usize) -> bool {
        [
            self.temperatures[i],
            self.pressures[i],
            self.forces[i],
            self.movements[i],
        ]
        .contains(&Coverage::Available)
    }

    /// Convert the checked pair's raw input. Keep explicit zeros and record
    /// loads lost during mapping before building the comparison's load cases.
    pub fn import(&mut self, raw: CiiRaw) -> Result<ImportResult, String> {
        self.short_rest_sources.clear();
        crate::cii::import_records(raw, None, Some(self))
    }
}
