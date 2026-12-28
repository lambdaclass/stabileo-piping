//! Resolve the solver member and the printed side independently. A run can span
//! multiple printed parts, so check the actual element touching each station.
use super::stations::{self, FarEnd, Key, PrintedBends};
use crate::check::ConditionSolution;
use piping_ir::PipingNetwork;
use std::collections::HashMap;

#[derive(Default)]
pub(super) struct StationMap {
    input: Option<PrintedBends>,
    placed: Option<stations::PlacedBends>,
    far: HashMap<Key, FarEnd>,
}

impl StationMap {
    pub(super) fn new(input: PrintedBends) -> Self {
        Self {
            input: Some(input),
            placed: None,
            far: HashMap::new(),
        }
    }

    pub(super) fn resolve(&mut self, net: &PipingNetwork, solutions: &[ConditionSolution]) {
        self.far.clear();
        self.placed = Some(stations::PlacedBends::new(net));
        let Some(input) = &self.input else { return };
        for (i, sol) in solutions.iter().enumerate() {
            let ends = stations::model_far_ends(net, &sol.compiled);
            if i == 0 {
                self.far.extend(ends.into_iter().filter_map(|(k, v)| {
                    let end = v.ok()?;
                    input.is_corner(k.1).then_some((k, end))
                }));
            } else {
                // All load cases must refer to the same physical member end.
                self.far
                    .retain(|key, v| ends.get(key).and_then(|x| x.as_ref().ok()) == Some(v));
            }
        }
    }

    pub(super) fn is_member(&self, key: Key, id: usize, start: bool, on_node: bool) -> bool {
        if let Some(f) = self.far.get(&key) {
            return f.member == id && f.start == start;
        }
        on_node
    }

    pub(super) fn check(&self, key: Key, from: usize, to: usize) -> Result<(), String> {
        let Some(input) = &self.input else {
            return Ok(());
        };
        let printed = input.end(from, to, key.1).map_err(|m| m.to_string())?;
        let placed = self
            .placed
            .as_ref()
            .map(|p| p.station(key))
            .transpose()
            .map_err(|m| m.to_string())?
            .flatten();
        let solver = match (self.far.get(&key), placed) {
            (Some(_), Some(_)) => {
                return Err("multiple station definitions for the same bend".into())
            }
            (Some(f), None) => Some(f.station()),
            (None, p) => p,
        };
        stations::Station::agree(printed, solver).map_err(|m| m.to_string())
    }

    pub(super) fn is_tangent(&self, key: Key) -> bool {
        self.input.as_ref().is_some_and(|b| b.is_corner(key.1))
    }
}
