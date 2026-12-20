//! Step doubling for the history-dependent contact law. Compare the two
//! endpoints from the same accepted state, never advancing it on rejection.
use super::{contact::Memory, Seat};
use crate::pressure_cycle::{OpeningStep, PressureContact};
use serde::Serialize;

const TOLERANCE_N: f64 = 0.01;
const MAX_DEPTH: usize = 14;
const MAX_SOLVES: usize = 50_000;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdaptiveHistory {
    /// Local component-wise discrepancy, not a bound on accumulated error.
    pub tolerance_n: f64,
    pub solves: usize,
    pub subdivisions: usize,
    pub max_depth: usize,
    /// Number of contact solves (including rejected trials) per output sample.
    pub solves_per_step: Vec<usize>,
    pub steps: Vec<OpeningStep>,
}

struct Trial {
    memory: Memory,
    contacts: Vec<PressureContact>,
}

pub(super) struct Replay<'a> {
    fields: &'a [Vec<f64>],
    seats: &'a [Seat],
    history: AdaptiveHistory,
}

impl<'a> Replay<'a> {
    pub fn new(fields: &'a [Vec<f64>], seats: &'a [Seat]) -> Self {
        Self {
            fields,
            seats,
            history: AdaptiveHistory {
                tolerance_n: TOLERANCE_N,
                solves: 0,
                subdivisions: 0,
                max_depth: 0,
                solves_per_step: Vec::new(),
                steps: Vec::new(),
            },
        }
    }

    fn trial(&mut self, start: &Memory, pa: f64) -> Result<Trial, String> {
        if self.history.solves >= MAX_SOLVES {
            return Err("Adaptive wall contact solve budget exhausted".into());
        }
        self.history.solves += 1;
        let mut memory = start.clone();
        let contacts = memory.advance(self.fields, self.seats, pa / 1e6)?;
        Ok(Trial { memory, contacts })
    }

    fn split(
        &mut self,
        start: &Memory,
        lo: f64,
        hi: f64,
        full: Trial,
        depth: usize,
    ) -> Result<Trial, String> {
        self.history.max_depth = self.history.max_depth.max(depth);
        let mid = (lo + hi) * 0.5;
        let half = self.trial(start, mid)?;
        let fine = self.trial(&half.memory, hi)?;
        let matches = full.contacts.iter().zip(&fine.contacts).all(|(a, b)| {
            a.state == b.state
                && (a.normal_kn - b.normal_kn).abs() * 1000. <= TOLERANCE_N
                && a.friction_kn
                    .iter()
                    .zip(b.friction_kn)
                    .all(|(x, y)| (x - y).abs() * 1000. <= TOLERANCE_N)
        });
        if matches {
            return Ok(fine);
        }
        if depth >= MAX_DEPTH || mid == lo || mid == hi {
            return Err("Adaptive wall step reached subdivision limit".into());
        }
        self.history.subdivisions += 1;
        let left = self.split(start, lo, mid, half, depth + 1)?;
        let right = self.trial(&left.memory, hi)?;
        self.split(&left.memory, mid, hi, right, depth + 1)
    }

    pub fn run(mut self, pressures: impl Iterator<Item = f64>) -> Result<AdaptiveHistory, String> {
        let mut memory = Memory::new(self.seats.len());
        for pressure_pa in pressures {
            let before = self.history.solves;
            let full = self.trial(&memory, pressure_pa)?;
            let accepted = match self.history.steps.last() {
                None => full,
                Some(prev) => self.split(&memory, prev.pressure_pa, pressure_pa, full, 0)?,
            };
            memory = accepted.memory;
            self.history.steps.push(OpeningStep {
                pressure_pa,
                contacts: accepted.contacts,
            });
            self.history
                .solves_per_step
                .push(self.history.solves - before);
        }
        Ok(self.history)
    }
}
