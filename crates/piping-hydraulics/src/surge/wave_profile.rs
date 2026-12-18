//! Spatial recording reads the same committed heads as the hydraulic envelopes.
//! It never changes the time step, reach grid, or structural excitation.

use super::Pipe;
use piping_ir::EdgeId;
use serde::{Deserialize, Serialize};

/// One million scalar values, excluding the per-pipe station coordinates.
const MAX_SAMPLES: usize = 1_000_000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WaveProfile {
    /// Pipes only. Lumped valves and pumps have no internal travel distance.
    pub pipes: Vec<PipeWaveProfile>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PipeWaveProfile {
    pub edge_id: EdgeId,
    /// Distance along the original edge, normalized from 0 (from) to 1 (to).
    pub fractions: Vec<f64>,
    /// Signed change from the local steady head, in metres. Rows follow
    /// `historyTimesS` and columns follow `fractions`. Row zero is all zeros.
    pub delta_head_m: Vec<Vec<f64>>,
}

pub(super) struct WaveRecorder {
    pub(super) profile: WaveProfile,
    /// MOC station index and steady head at that station, in profile order.
    stations: Vec<Vec<(usize, f64)>>,
}

impl WaveRecorder {
    pub(super) fn new(
        pipes: &[Pipe],
        frames: usize,
        warnings: &mut Vec<String>,
        assumptions: &mut Vec<String>,
    ) -> Option<Self> {
        // Divide before allocating. Even a very long time grid cannot overflow
        // a frames × stations product or cause a partially recorded network.
        let budget = MAX_SAMPLES / frames;
        if pipes.len() > budget / 2 {
            warnings.push(format!(
                "Wave profile omitted. Both ends of every pipe at all history times exceed the {MAX_SAMPLES} sample limit. Reduce maxHistoryPoints or shorten the simulation."
            ));
            return None;
        }
        let available = budget - 2 * pipes.len();
        let interior: usize = pipes.iter().map(|p| p.reaches - 1).sum();
        // For each pipe we retain floor((reaches - 1) / stride) interior
        // stations plus both ends, even when the stride does not divide it.
        let stride = if available == 0 {
            interior + 1
        } else {
            interior.div_ceil(available).max(1)
        };
        if stride > 1 {
            assumptions.push(format!(
                "Wave profile uses a stride of {stride} MOC stations and retains both pipe ends to stay within {MAX_SAMPLES} samples. Pressure envelopes still use every station and time step."
            ));
        }
        let mut stations = Vec::with_capacity(pipes.len());
        let mut profile = WaveProfile {
            pipes: Vec::with_capacity(pipes.len()),
        };
        for pipe in pipes {
            let indices = (0..pipe.reaches).step_by(stride).chain([pipe.reaches]);
            let fractions: Vec<_> = indices
                .clone()
                .map(|i| i as f64 / pipe.reaches as f64)
                .collect();
            let mut delta_head_m = Vec::with_capacity(frames);
            delta_head_m.push(vec![0.0; fractions.len()]);
            stations.push(indices.map(|i| (i, pipe.h[i])).collect());
            profile.pipes.push(PipeWaveProfile {
                edge_id: pipe.edge_id,
                fractions,
                delta_head_m,
            });
        }
        Some(Self { profile, stations })
    }

    pub(super) fn sample(&mut self, pipes: &[Pipe]) -> Result<(), String> {
        for ((record, stations), pipe) in
            self.profile.pipes.iter_mut().zip(&self.stations).zip(pipes)
        {
            let mut row = Vec::with_capacity(stations.len());
            for &(i, steady) in stations {
                let delta = pipe.h[i] - steady;
                if !delta.is_finite() {
                    return Err(format!(
                        "Wave profile omitted. Non-finite head change on edge {}.",
                        pipe.edge_id
                    ));
                }
                row.push(delta);
            }
            record.delta_head_m.push(row);
        }
        Ok(())
    }
}
