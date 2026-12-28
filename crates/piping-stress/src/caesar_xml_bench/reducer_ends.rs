//! Separate post-processing of an inferred concentric fitting. Calculations use
//! signed global end actions and nominal sections, never printed SIFs as inputs.
use super::{cross, dot, unit, CaesarCase, CaseReport, CiiRaw, Source};
use crate::tees::{xml_wall_sensitivity, PipeDims, ReducerFactors};

pub(super) struct Candidate {
    nodes: [usize; 2],
    sections: [PipeDims; 2],
    axis: [f64; 3],
    factors: ReducerFactors,
    ratio: f64,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct End {
    node: usize,
    toward: usize,
    side: &'static str,
    wall_ratio: f64,
    reported_sif: [f64; 2],
    bending_sif: f64,
    torsion_sif: f64,
    reference_mpa: f64,
    reference_actions_mpa: f64,
    trial_actions_mpa: f64,
}

pub(super) fn candidates(raw: &CiiRaw, notes: &mut Vec<String>) -> Vec<Candidate> {
    let Some(units) = raw.units else {
        return vec![];
    };
    let section = |od, wall| PipeDims {
        od: od * 0.0254 / units[20],
        wall: wall * 0.0254 / units[21],
    };
    let mut out = vec![];
    for e in raw.elements.iter().filter(|e| e.aux.reducer != 0) {
        let far = &raw.reducers[e.aux.reducer - 1];
        let sections = [section(e.od, e.wall), section(far.od, far.wall)];
        if sections.iter().any(|s| {
            !s.od.is_finite() || !s.wall.is_finite() || s.wall <= 0. || s.od <= 2. * s.wall
        }) {
            continue;
        }
        let [large, small] = if sections[0].od > sections[1].od {
            sections
        } else {
            [sections[1], sections[0]]
        };
        let Some(factors) = xml_wall_sensitivity(large, small) else {
            continue;
        };
        let Some(axis) = unit(e.delta) else { continue };
        let next = raw
            .elements
            .iter()
            .find(|p| p.from == e.to)
            .and_then(|p| unit(p.delta));
        if !next.is_some_and(|v| dot(axis, v) > 1. - 1e-10) {
            notes.push(format!(
                "Reducer N{}–N{} · end sensitivity withheld for offset or unknown axis.",
                e.from, e.to
            ));
            continue;
        }
        let ratio = large.wall / small.wall;
        notes.push(format!("Reducer N{}–N{} · large/small wall ratio {ratio:.6} below 1. End sensitivity extrapolates the default equation using the adjoining wall. Outside range, excluded from all design and run results.",e.from,e.to));
        out.push(Candidate {
            nodes: [e.from, e.to],
            sections,
            axis,
            factors,
            ratio,
        });
    }
    out
}

fn stress(
    section: PipeDims,
    axis: [f64; 3],
    factors: ReducerFactors,
    force: [f64; 3],
    moment: [f64; 3],
) -> f64 {
    let d = section.od - 2. * section.wall;
    let area = std::f64::consts::PI / 4. * (section.od.powi(2) - d.powi(2));
    let z = std::f64::consts::PI / 32. * (section.od.powi(4) - d.powi(4)) / section.od;
    let bending = cross(axis, moment);
    let axial = dot(force, axis).abs() / area;
    let bend = dot(bending, bending).sqrt() / z;
    (factors.i_in * (axial + bend)).hypot(factors.i_t * dot(moment, axis) / z) / 1000.
}

impl Candidate {
    fn pair(&self, case: &CaesarCase, report: &CaseReport) -> Option<[End; 2]> {
        let [a, b] = self.nodes;
        let mut printed = case.stresses.iter().filter(|s| s.from == a && s.to == b);
        let s = printed.next()?;
        if printed.next().is_some() || case.stresses.iter().any(|s| s.from == b && s.to == a) {
            return None;
        }
        let end = |k: usize| {
            let node = self.nodes[k];
            let toward = self.nodes[1 - k];
            let row = |quantity| {
                let mut hits = report
                    .rows
                    .iter()
                    .filter(|r| r.node == node && r.to == Some(toward) && r.quantity == quantity);
                let one = hits.next()?;
                hits.next().is_none().then_some(one)
            };
            let f = row("End force")?;
            let m = row("End moment")?;
            let section = self.sections[k];
            let compute = |force: &[f64], moment: &[f64]| {
                let x = stress(
                    section,
                    self.axis,
                    self.factors,
                    force.try_into().ok()?,
                    moment.try_into().ok()?,
                );
                x.is_finite().then_some(x)
            };
            Some(End {
                node,
                toward,
                side: if section.od > self.sections[1 - k].od {
                    "large"
                } else {
                    "small"
                },
                wall_ratio: self.ratio,
                reported_sif: [s.sif_in[k], s.sif_out[k]],
                bending_sif: self.factors.i_in,
                torsion_sif: self.factors.i_t,
                reference_mpa: s.code_pa[k] / 1e6,
                reference_actions_mpa: compute(&f.reference, &m.reference)?,
                trial_actions_mpa: compute(&f.calculated, &m.calculated)?,
            })
        };
        Some([end(0)?, end(1)?])
    }
}

pub(super) fn inspect(
    candidates: &[Candidate],
    case: &CaesarCase,
    src: &Source,
    report: &mut CaseReport,
) {
    if case.kind != "EXP"
        || !report.rows.iter().any(|r| r.quantity == "S_E")
        || !matches!(src, Source::Diff(a,b) if matches!((&**a,&**b),(Source::Ope(_),Source::Sus(_))))
    {
        return;
    }
    for c in candidates {
        if let Some(ends) = c.pair(case, report) {
            report.reducer_ends.extend(ends);
        } else {
            report.notes.push(format!("Reducer N{}–N{} · end sensitivity withheld. Need a unique directed stress record and both signed end actions.",c.nodes[0],c.nodes[1]));
        }
    }
}
