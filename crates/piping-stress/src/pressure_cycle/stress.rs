//! Nominal elastic pipe-wall diagnostic. This does not enter the code checks.
//! An excursion compares the change of tensor at one material point. Subtract
//! signed section actions first, then maximize over the wall and azimuth.
use crate::compiler::CompiledModel;
use dedaliano_engine::types::ElementForces3D;
use piping_ir::{EdgeId, EdgeKind, PipingNetwork};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PipeStress {
    pub edge_id: EdgeId,
    pub von_mises_mpa: f64,
    #[serde(flatten)]
    pub location: Location,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StressRange {
    pub edge_id: EdgeId,
    pub range_mpa: f64,
    /// Zero-based indices into the same requested history, in path order.
    pub from_step: usize,
    pub to_step: usize,
    /// Step zero starts with no prior slip and may never recur.
    pub involves_initial_state: bool,
    #[serde(flatten)]
    pub location: Location,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Location {
    pub element_id: usize,
    pub end: &'static str,
    pub surface: &'static str,
    /// From local +Y towards local +Z. Zero for axisymmetric loading.
    pub angle_deg: f64,
    /// Unit radius to the reported wall point, in plant XYZ coordinates.
    pub radial_direction: [f64; 3],
}

// Each section uses the nominal pipe dimensions, never the artificially
// softened bend stiffness or the stiffness of a rigid fitting connector.
#[derive(Clone, Copy, PartialEq)]
struct Section {
    ri: f64,
    ro: f64,
    area: f64,
    inertia: f64,
    polar: f64,
}

// Pair identity must survive pressure-dependent recompilation. Anchoring
// elements by their ID alone could pair loads on different material axes.
#[derive(PartialEq)]
struct Member {
    id: usize,
    edge: EdgeId,
    section: Section,
    ends: [(usize, [f64; 3]); 2],
    ey: [f64; 3],
    ez: [f64; 3],
}

fn layout(net: &PipingNetwork, model: &CompiledModel) -> Result<Vec<Member>, String> {
    let mut sections = HashMap::new();
    for (edge, meta) in net.edges.iter().zip(&model.edges) {
        if edge.id != meta.edge_id {
            return Err("pipe identifiers changed".into());
        }
        if !matches!(edge.kind, EdgeKind::Pipe { .. })
            || net
                .stress_data
                .sections
                .get(&edge.id)
                .is_some_and(|s| s.rigid_mass_kg.is_some())
        {
            continue;
        }
        let d = meta.dims;
        sections.insert(
            edge.id,
            Section {
                ri: d.id_m / 2.,
                ro: d.od_m / 2.,
                area: d.area_metal_m2,
                inertia: d.moment_of_inertia_m4,
                polar: d.polar_inertia_m4,
            },
        );
    }
    let mut members = Vec::new();
    let mut seen = HashSet::new();
    let input = &model.ope_input;
    for meta in &model.elements {
        let Some(&section) = sections.get(&meta.edge_id) else {
            continue;
        };
        let id = meta.solver_element_id;
        if model.is_rigid_length(id) {
            continue;
        }
        let m = input
            .elements
            .get(&id.to_string())
            .ok_or_else(|| format!("missing element {id}"))?;
        // The compiler defines the local axes from the ordered end points.
        if m.local_yx.is_some()
            || m.local_yy.is_some()
            || m.local_yz.is_some()
            || m.roll_angle.is_some()
        {
            return Err(format!("custom axes on element {id}"));
        }
        let node = |n: usize| {
            input
                .nodes
                .get(&n.to_string())
                .map(|p| (n, [p.x, p.y, p.z]))
                .ok_or_else(|| format!("missing end of element {id}"))
        };
        let ends = [node(m.node_i)?, node(m.node_j)?];
        let [(_, [x, y, z]), (_, [u, v, w])] = ends;
        let (_, ey, ez) = dedaliano_engine::element::compute_local_axes_3d(
            x, y, z, u, v, w, None, None, None, None, false,
        );
        if !ey.iter().chain(&ez).all(|v| v.is_finite()) {
            return Err(format!("invalid local frame on element {id}"));
        }
        members.push(Member {
            id,
            edge: meta.edge_id,
            section,
            ends,
            ey,
            ez,
        });
        seen.insert(meta.edge_id);
    }
    if members.is_empty() || seen.len() != sections.len() {
        return Err("missing nominal pipe members".into());
    }
    members.sort_unstable_by_key(|m| m.id);
    Ok(members)
}

#[derive(Clone, Copy)]
struct Load {
    p: f64,  // MPa
    n: f64,  // kN, tension positive, excluding free pressure thrust
    mx: f64, // kN m, moments on the negative face at either end
    my: f64,
    mz: f64,
}

impl Load {
    fn difference(self, before: Self) -> Self {
        Self {
            p: self.p - before.p,
            n: self.n - before.n,
            mx: self.mx - before.mx,
            my: self.my - before.my,
            mz: self.mz - before.mz,
        }
    }

    fn peak(self, section: Section) -> Result<(f64, &'static str), String> {
        let Section {
            ri,
            ro,
            area,
            inertia,
            polar,
        } = section;
        // Lamé hoop and radial stresses are C+D and C-D. The axial
        // closed-end pressure term is also C, and cancels only in the
        // deviatoric stress. D is largest at the bore. Keep the axial
        // reaction to restrained pressure elongation in n.
        let d = self.p / (ro * ro - ri * ri);
        let axial = self.n.abs() / (1000. * area);
        let bending = self.my.hypot(self.mz) / (1000. * inertia);
        let torsion = self.mx / (1000. * polar);
        let vm = |r: f64, half_diff: f64| {
            ((axial + bending * r).powi(2) + 3. * (half_diff.powi(2) + (torsion * r).powi(2)))
                .sqrt()
        };
        let inner = vm(ri, d * ro * ro);
        let outer = vm(ro, d * ri * ri);
        if !(inner.is_finite() && outer.is_finite()) {
            return Err("nonfinite stress at a pipe end".into());
        }
        Ok(if outer > inner {
            (outer, "outer")
        } else {
            (inner, "inner")
        })
    }

    fn location(self, member: &Member, end: &'static str, surface: &'static str) -> Location {
        // Positive-face bending stress is (Mz*y - My*z)/I with the
        // solver's negative-face moments. Select the extreme that adds
        // to signed axial stress, using the same fibre at both steps.
        let sign = if self.n < 0. { -1. } else { 1. };
        let angle = if self.my == 0. && self.mz == 0. {
            0.
        } else {
            (-sign * self.my).atan2(sign * self.mz)
        };
        let (sin, cos) = angle.sin_cos();
        let degrees = angle.to_degrees().rem_euclid(360.);
        Location {
            element_id: member.id,
            end,
            surface,
            // Canonical zero covers negative zero and rounding up to 360°.
            angle_deg: if degrees == 0. || degrees == 360. {
                0.
            } else {
                degrees
            },
            radial_direction: std::array::from_fn(|i| member.ey[i] * cos + member.ez[i] * sin),
        }
    }
}

// The path can contain 257 steps. Bound the quadratic pass separately
// from the per-step envelope so a large study retains linear playback.
const MAX_END_PAIRS: usize = 8_000_000;

#[derive(Default)]
pub(super) struct StressHistory {
    members: Vec<Member>,
    loads: Vec<Vec<[Load; 2]>>,
    ranges: BTreeMap<EdgeId, StressRange>,
    unavailable: bool,
}

impl StressHistory {
    pub(super) fn capture_layout(
        &mut self,
        net: &PipingNetwork,
        model: &CompiledModel,
        samples: usize,
        warnings: &mut BTreeSet<String>,
    ) {
        if self.unavailable {
            return;
        }
        let result = layout(net, model).and_then(|members| {
            if self.members.is_empty() {
                // Two ends per member and samples*(samples-1)/2 pairs per end.
                if members.len().saturating_mul(samples*(samples-1)) <= MAX_END_PAIRS {
                    self.loads = vec![Vec::new(); members.len()];
                } else {
                    warnings.insert(format!("Nominal stress ranges omitted above {MAX_END_PAIRS} member-end pairs. Reduce cycles or use a smaller network. Per-step stresses remain independent of this limit."));
                }
                self.members = members;
            } else if self.members != members {
                return Err("member geometry or axes changed during the cycle".into());
            }
            Ok(())
        });
        if let Err(reason) = result {
            self.disable(reason, warnings);
        }
    }

    fn disable(&mut self, reason: String, warnings: &mut BTreeSet<String>) {
        self.unavailable = true;
        self.ranges.clear();
        warnings.insert(format!(
            "Nominal pipe stresses and ranges unavailable: {reason}."
        ));
    }

    pub(super) fn record(
        &mut self,
        pressure_pa: f64,
        forces: &[ElementForces3D],
        warnings: &mut BTreeSet<String>,
    ) -> Vec<PipeStress> {
        if self.unavailable {
            return vec![];
        }
        match self.try_record(pressure_pa, forces) {
            Ok(stresses) => stresses,
            Err(reason) => {
                self.disable(reason, warnings);
                vec![]
            }
        }
    }

    fn try_record(
        &mut self,
        pressure_pa: f64,
        forces: &[ElementForces3D],
    ) -> Result<Vec<PipeStress>, String> {
        let by_id: HashMap<_, _> = forces.iter().map(|f| (f.element_id, f)).collect();
        let mut peaks = BTreeMap::<EdgeId, PipeStress>::new();
        let p = pressure_pa / 1e6;
        for (i, m) in self.members.iter().enumerate() {
            let f = by_id
                .get(&m.id)
                .ok_or_else(|| format!("missing forces for element {}", m.id))?;
            let actions = [
                Load {
                    p,
                    n: f.n_start,
                    mx: f.mx_start,
                    my: f.my_start,
                    mz: f.mz_start,
                },
                Load {
                    p,
                    n: f.n_end,
                    mx: f.mx_end,
                    my: f.my_end,
                    mz: f.mz_end,
                },
            ];
            for (e, &load) in actions.iter().enumerate() {
                let end = ["start", "end"][e];
                let (value, surface) = load.peak(m.section)?;
                if peaks
                    .get(&m.edge)
                    .is_none_or(|row| value > row.von_mises_mpa)
                {
                    peaks.insert(
                        m.edge,
                        PipeStress {
                            edge_id: m.edge,
                            von_mises_mpa: value,
                            location: load.location(m, end, surface),
                        },
                    );
                }
                let Some(prior) = self.loads.get(i) else {
                    continue;
                };
                for (from_step, before) in prior.iter().enumerate() {
                    let delta = load.difference(before[e]);
                    let (value, surface) = delta.peak(m.section)?;
                    if self
                        .ranges
                        .get(&m.edge)
                        .is_none_or(|row| value > row.range_mpa)
                    {
                        self.ranges.insert(
                            m.edge,
                            StressRange {
                                edge_id: m.edge,
                                range_mpa: value,
                                from_step,
                                to_step: prior.len(),
                                involves_initial_state: from_step == 0,
                                location: delta.location(m, end, surface),
                            },
                        );
                    }
                }
            }
            if let Some(prior) = self.loads.get_mut(i) {
                prior.push(actions);
            }
        }
        Ok(peaks.into_values().collect())
    }

    pub(super) fn finish(self, steps: &mut [super::PressureStep]) -> Vec<StressRange> {
        if self.unavailable {
            for step in steps {
                step.stresses.clear();
            }
        }
        self.ranges.into_values().collect()
    }
}
