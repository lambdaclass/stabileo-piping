//! Review local section actions against project-supplied limits. No code verdict.
use super::*;
use dedaliano_engine::{
    postprocess::diagrams_3d::checked_diagram_value_3d, types::ElementForces3D,
};
use std::collections::BTreeMap;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MemberScreen {
    pub limits: Vec<Limits>,
    #[serde(default)]
    pub combinations: Vec<Combination>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Limits {
    pub members: Vec<usize>,
    pub tension_kn: f64,
    pub compression_kn: f64,
    pub shear_y_kn: f64,
    pub shear_z_kn: f64,
    pub torsion_knm: f64,
    pub bending_y_knm: f64,
    pub bending_z_knm: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Combination {
    pub name: String,
    pub additional_loads: Vec<ExtraLoad>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExtraLoad {
    pub rack_node: usize,
    pub force_kn: [f64; 3],
    pub moment_knm: [f64; 3],
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberScreenResult {
    pub inputs: MemberScreen,
    pub warnings: Vec<String>,
    pub cases: Vec<MemberCase>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberCase {
    pub combination: String,
    pub label: &'static str,
    pub cycle: Option<usize>,
    pub lifted_pipe_nodes: Vec<usize>,
    pub members: Vec<MemberPeak>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberPeak {
    pub member: usize,
    pub section: usize,
    pub node_i: usize,
    pub node_j: usize,
    pub station_m: f64,
    pub side: &'static str,
    /// N (tension positive), Vy, Vz, Mx, My, Mz at the same station.
    pub actions: Six,
    pub criterion: &'static str,
    pub ratio: f64,
}

impl MemberScreen {
    pub(super) fn validate(&self, frame: &SolverInput3D) -> Result<(), String> {
        let mut ids = BTreeSet::new();
        for g in &self.limits {
            if g.members.is_empty()
                || ![
                    g.tension_kn,
                    g.compression_kn,
                    g.shear_y_kn,
                    g.shear_z_kn,
                    g.torsion_knm,
                    g.bending_y_knm,
                    g.bending_z_knm,
                ]
                .iter()
                .all(|v| v.is_finite() && *v > 0.)
            {
                return Err(
                    "Each rack group needs members and seven finite positive limits".into(),
                );
            }
            for &id in &g.members {
                if !ids.insert(id)
                    || !frame
                        .elements
                        .get(&id.to_string())
                        .is_some_and(|e| e.id == id)
                {
                    return Err(format!("Unknown or duplicate rack member {id}"));
                }
            }
        }
        if ids.is_empty() || ids.len() != frame.elements.len() {
            return Err("Supply limits for every rack member exactly once".into());
        }
        if self.combinations.len() > 12 {
            return Err("Use at most 12 additional rack combinations per study".into());
        }
        let mut names = BTreeSet::from(["base".to_string()]);
        for c in &self.combinations {
            if c.name.trim().is_empty()
                || c.name.trim() != c.name
                || c.name.chars().any(char::is_control)
                || !names.insert(c.name.to_lowercase())
                || c.additional_loads.is_empty()
            {
                return Err("Use distinct rack combination names other than Base and include additional loads".into());
            }
            for l in &c.additional_loads {
                if !frame
                    .nodes
                    .get(&l.rack_node.to_string())
                    .is_some_and(|n| n.id == l.rack_node)
                    || !l
                        .force_kn
                        .iter()
                        .chain(&l.moment_knm)
                        .all(|v| v.is_finite())
                {
                    return Err(format!(
                        "Invalid additional load at rack node {}",
                        l.rack_node
                    ));
                }
            }
        }
        Ok(())
    }

    pub(super) fn run(
        &self,
        net: &PipingNetwork,
        study: &RackStudy,
        base: &RackReview,
    ) -> Result<MemberScreenResult, String> {
        let by_id: BTreeMap<_, _> = self
            .limits
            .iter()
            .flat_map(|g| g.members.iter().map(move |&id| (id, g)))
            .collect();
        let mut cases = vec![];
        let mut collect = |name: &str, review: &RackReview| -> Result<(), String> {
            for case in &review.cases {
                let mut members = vec![];
                let mut seen = BTreeSet::new();
                for f in &case.member_forces {
                    let id = f.element_id;
                    let limit = by_id.get(&id).ok_or("Unexpected rack member in results")?;
                    if !seen.insert(id) {
                        return Err(format!("Duplicate actions for rack member {id}"));
                    }
                    let e = &study.frame.elements[&id.to_string()];
                    members.push(
                        limit.peak(f, e).map_err(|err| {
                            format!("{name} {} rack member {id}: {err}", case.label)
                        })?,
                    );
                }
                if seen.len() != by_id.len() {
                    return Err("Incomplete rack member results".into());
                }
                members.sort_by(|a, b| b.ratio.total_cmp(&a.ratio).then(a.member.cmp(&b.member)));
                cases.push(MemberCase {
                    combination: name.into(),
                    label: case.label,
                    cycle: case.cycle,
                    lifted_pipe_nodes: case
                        .connections
                        .iter()
                        .filter(|p| p.state == "lifted")
                        .map(|p| p.pipe_node)
                        .collect(),
                    members,
                });
            }
            Ok(())
        };
        collect("Base", base)?;
        let mut warnings = BTreeSet::new();
        for c in &self.combinations {
            // Recompute the condensed loads and the entire contact path. Superposing
            // reactions would preserve the wrong seated set and friction memory.
            let mut extra = study.clone();
            extra.member_screen = None;
            for l in &c.additional_loads {
                let [x, y, z] = l.force_kn;
                let [a, b, d] = l.moment_knm;
                add_load(&mut extra.frame, l.rack_node, [x, y, z, a, b, d]);
            }
            let r = solve_study(net, &base.condition_id, &extra, false)
                .map_err(|e| format!("Rack combination {}: {e}", c.name))?;
            collect(&c.name, &r)?;
            for w in r.warnings {
                if !base.warnings.contains(&w) {
                    warnings.insert(format!("{}: {w}", c.name));
                }
            }
        }
        Ok(MemberScreenResult {
            inputs: self.clone(),
            cases,
            warnings: warnings.into_iter().collect(),
        })
    }
}

fn actions(f: &ElementForces3D, x: f64, right: bool) -> Result<Six, String> {
    let mut values = [0.; 6];
    for (i, kind) in ["axial", "shearY", "shearZ", "torsion", "momentY", "momentZ"]
        .into_iter()
        .enumerate()
    {
        values[i] = checked_diagram_value_3d(f, kind, x / f.length)?;
    }
    if right {
        for (i, loads) in [&f.point_loads_x, &f.point_loads_y, &f.point_loads_z]
            .into_iter()
            .enumerate()
        {
            for p in loads.iter().filter(|p| p.a == x) {
                values[i] += if i == 0 { -p.p } else { p.p };
            }
        }
    }
    if !values.iter().all(|v| v.is_finite()) {
        return Err("Non-finite section actions".into());
    }
    Ok(values)
}

// Quadratic through values at 0, 1/2 and 1. Scale before the discriminant
// and use the product of roots to avoid subtracting nearly equal numbers.
fn roots([lo, mid, hi]: [f64; 3]) -> Result<[f64; 2], String> {
    if ![lo, mid, hi].iter().all(|v| v.is_finite()) {
        return Err("Non-finite interaction derivative".into());
    }
    let scale = lo.abs().max(mid.abs()).max(hi.abs());
    if scale == 0. {
        return Ok([0.; 2]);
    }
    let [lo, mid, hi] = [lo, mid, hi].map(|v| v / scale);
    let a = 2. * (lo + hi - 2. * mid);
    let b = hi - lo - a;
    if a == 0. {
        return Ok([if b == 0. { 0. } else { -lo / b }, 0.]);
    }
    let d = b * b - 4. * a * lo;
    if d < 0. {
        return Ok([0.; 2]);
    }
    let q = -0.5 * (b + d.sqrt().copysign(b));
    Ok([q / a, if q == 0. { 0. } else { lo / q }])
}

impl Limits {
    fn peak(
        &self,
        f: &ElementForces3D,
        e: &dedaliano_engine::types::SolverElement3D,
    ) -> Result<MemberPeak, String> {
        let mut cuts = vec![0., f.length];
        for ds in [
            &f.distributed_loads_x,
            &f.distributed_loads_y,
            &f.distributed_loads_z,
        ] {
            for d in ds {
                cuts.extend([d.a, d.b]);
            }
        }
        for ps in [&f.point_loads_x, &f.point_loads_y, &f.point_loads_z] {
            cuts.extend(ps.iter().map(|p| p.a));
        }
        cuts.sort_by(f64::total_cmp);
        cuts.dedup();
        if !(f.length > 0. && f.length.is_finite())
            || cuts.iter().any(|x| !(0.0..=f.length).contains(x))
        {
            return Err("Invalid member length or station".into());
        }
        let mut peak = None;
        let mut consider = |station_m, side, values: Six| -> Result<(), String> {
            let [n, vy, vz, mx, my, mz] = values;
            let normal = n.abs()
                / if n >= 0. {
                    self.tension_kn
                } else {
                    self.compression_kn
                }
                + my.abs() / self.bending_y_knm
                + mz.abs() / self.bending_z_knm;
            for (criterion, ratio) in [
                ("axialBending", normal),
                ("shearY", vy.abs() / self.shear_y_kn),
                ("shearZ", vz.abs() / self.shear_z_kn),
                ("torsion", mx.abs() / self.torsion_knm),
            ] {
                if !ratio.is_finite() {
                    return Err("Non-finite member ratio".into());
                }
                if peak.as_ref().is_none_or(|p: &MemberPeak| ratio > p.ratio) {
                    peak = Some(MemberPeak {
                        member: e.id,
                        section: e.section_id,
                        node_i: e.node_i,
                        node_j: e.node_j,
                        station_m,
                        side,
                        actions: values,
                        criterion,
                        ratio,
                    });
                }
            }
            Ok(())
        };
        for pair in cuts.windows(2) {
            let (x, y) = (pair[0], pair[1]);
            let h = y - x;
            let mid = x + h / 2.;
            if !(x / f.length < mid / f.length && mid / f.length < y / f.length) {
                return Err("Indistinguishable member stations".into());
            }
            let a = actions(f, x, true)?;
            let b = actions(f, mid, false)?;
            let c = actions(f, y, false)?;
            consider(x, "right", a)?;
            consider(y, "left", c)?;
            // On a segment carrying linear loads, forces are quadratic. Their
            // derivatives below are with respect to the unit segment coordinate.
            let slope = |i: usize| {
                let curvature = 2. * ((a[i] - b[i]) + (c[i] - b[i]));
                let d = c[i] - a[i];
                [d - curvature, d, d + curvature]
            };
            let mut candidates = vec![slope(1), slope(2)];
            // The interaction is the maximum of eight signed cubics. Test each
            // stationary point with the original simultaneous actions. In local
            // axes dMy/dx = Vz and dMz/dx = -Vy. Torsion is at most linear.
            let dn = slope(0);
            for axial in [1. / self.tension_kn, -1. / self.compression_kn] {
                for sy in [-1., 1.] {
                    for sz in [-1., 1.] {
                        candidates.push(std::array::from_fn(|i| {
                            let v = [a, b, c][i];
                            axial * dn[i]
                                + h * (sy * v[2] / self.bending_y_knm
                                    - sz * v[1] / self.bending_z_knm)
                        }));
                    }
                }
            }
            for derivative in candidates {
                for u in roots(derivative)? {
                    if u > 0. && u < 1. {
                        let at = x + h * u;
                        if x < at && at < y {
                            consider(at, "interior", actions(f, at, false)?)?;
                        }
                    }
                }
            }
        }
        peak.ok_or_else(|| "No rack member stations".into())
    }
}
