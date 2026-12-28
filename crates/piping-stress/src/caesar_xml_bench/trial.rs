//! Explicit, isolated sensitivity runs. The reported SIFs are never inputs.
use super::*;
use crate::tees::{reducer_factors, PipeDims, ReducerGeometry};

#[derive(Default, serde::Deserialize, serde::Serialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Trial {
    pub bilinear: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub installation_temperature_c: Option<f64>,
    pub frictionless: bool,
    pub bilateral_guides: bool,
    pub plain_junctions: bool,
    pub plain_single_junction: bool,
    pub infer_reducers: bool,
    pub split_short_transitions: bool,
    pub reducers: Vec<ReducerRow>,
    pub outlets: Vec<Outlet>,
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Outlet {
    node: usize,
    mean_mm: f64,
    wall_mm: f64,
    branch_mean_mm: f64,
    branch_wall_mm: f64,
    radius_mm: f64,
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct ReducerRow {
    from: usize,
    to: usize,
    d1: f64,
    t1: f64,
    d2: f64,
    t2: f64,
    alpha: f64,
    r2: f64,
    l2: f64,
}

impl ReducerRow {
    fn geometry(&self) -> ReducerGeometry {
        ReducerGeometry {
            cone_deg: Some(self.alpha),
            knuckle: Some(self.r2 / 1000.),
            small_end_length: Some(self.l2 / 1000.),
        }
    }
}

// Select by input topology only. The output can veto the hypothesis, never
// supply a factor or choose between multiple untyped junctions.
fn single_plain_node(raw: &CiiRaw, out: &CaesarOutput) -> Result<usize, String> {
    let mut adjacent = BTreeMap::<usize, Vec<usize>>::new();
    for e in &raw.elements {
        adjacent.entry(e.from).or_default().push(e.to);
        adjacent.entry(e.to).or_default().push(e.from);
    }
    let mut declared = BTreeSet::new();
    for record in raw.sifs.iter().flatten() {
        if record.stated {
            return Err("Single junction trial cannot retain user-entered fitting data.".into());
        }
        if record.sif_type != 0 {
            declared.insert(record.node);
        }
    }
    let mut candidates = adjacent
        .into_iter()
        .filter(|(n, legs)| legs.len() >= 3 && !declared.contains(n));
    let reason = "Single junction trial requires exactly one untyped three-leg junction.";
    let (node, legs) = candidates.next().ok_or(reason)?;
    let expected: BTreeSet<_> = legs.iter().copied().collect();
    if node == 0
        || legs.len() != 3
        || expected.len() != 3
        || expected.contains(&node)
        || expected.contains(&0)
        || candidates.next().is_some()
    {
        return Err(reason.into());
    }
    let mut expansion = out.cases.iter().filter(|c| c.kind == "EXP").peekable();
    if expansion.peek().is_none() || !out.repeated_cases.is_empty() {
        return Err(
            "Single junction trial requires explicit EXP evidence and unique load cases.".into(),
        );
    }
    for case in expansion {
        let mut seen = BTreeSet::new();
        for row in &case.stresses {
            let (k, other) = if row.from == node {
                (0, row.to)
            } else if row.to == node {
                (1, row.from)
            } else {
                continue;
            };
            if !seen.insert(other) || row.sif_in[k] != 1. || row.sif_out[k] != 1. {
                return Err("Single junction trial requires one unit factor in each plane at each original EXP end.".into());
            }
        }
        if seen != expected {
            return Err(
                "Single junction trial requires all three original ends in every EXP case.".into(),
            );
        }
    }
    Ok(node)
}

// joints() vets all printed EXP ends against the original topology. Even an
// omitted report can veto a hypothesis. For positive evidence require all
// three directed ends in a single, actually paired expansion stress result.
// A movement or restraint comparison alone cannot establish stress coverage.
pub(super) fn check_plain_evidence(
    plain: &BTreeSet<usize>,
    cases: &[CaesarCase],
    reports: &[CaseReport],
) -> Result<(), String> {
    let mut remaining = plain.clone();
    for (case, report) in cases.iter().zip(reports) {
        if remaining.is_empty() {
            break;
        }
        if case.kind != "EXP" {
            continue;
        }
        let mut covered = BTreeMap::<usize, BTreeSet<usize>>::new();
        for row in &report.rows {
            if row.quantity == "End S_E" && remaining.contains(&row.node) {
                if let Some(to) = row.to {
                    covered.entry(row.node).or_default().insert(to);
                }
            }
        }
        for (node, ends) in covered {
            if ends.len() == 3 {
                remaining.remove(&node);
            }
        }
    }
    if let Some(node) = remaining.first() {
        return Err(format!(
            "Plain junction trial needs one comparable EXP case with stress results at all three ends of N{node}. Check skipped cases and unmatched ends in the base comparison."
        ));
    }
    Ok(())
}

impl Trial {
    pub fn joints(
        &self,
        raw: &CiiRaw,
        out: &CaesarOutput,
        zero_intersections: bool,
        notes: &mut Vec<String>,
    ) -> Result<crate::tees::ReviewGeometry, String> {
        use crate::tees::{branch_factors, BranchGeometry, BranchType, ReviewGeometry};
        let mut result = ReviewGeometry::default();
        if self.plain_single_junction {
            let node = single_plain_node(raw, out)?;
            result.plain.insert(node);
            notes.push(format!("Sensitivity only · untyped junction N{node} modeled as plain. All three ends report unit factors in every EXP case. Verify branch type, flexibility and offset independently."));
        }
        if self.plain_junctions {
            if !raw.sifs.is_empty() || !zero_intersections {
                return Err("Plain trial requires an explicit zero intersection count and no SIF declarations.".into());
            }
            let mut legs = BTreeMap::<usize, Vec<usize>>::new();
            for e in &raw.elements {
                legs.entry(e.from).or_default().push(e.to);
                legs.entry(e.to).or_default().push(e.from);
            }
            for (&node, edges) in &legs {
                if edges.len() != 3 {
                    continue;
                }
                let mut covered = BTreeSet::new();
                for row in out
                    .cases
                    .iter()
                    .filter(|c| c.kind == "EXP")
                    .flat_map(|c| &c.stresses)
                {
                    let (k, other) = if row.from == node {
                        (0, row.to)
                    } else if row.to == node {
                        (1, row.from)
                    } else {
                        continue;
                    };
                    if row.sif_in[k] != 1. || row.sif_out[k] != 1. {
                        return Err("Non-unit EXP factors prevent a plain tee trial.".into());
                    }
                    covered.insert(other);
                }
                if covered.len() != 3 || edges.iter().any(|e| !covered.contains(e)) {
                    return Err(
                        "Plain tee trial requires EXP evidence at all three original ends.".into(),
                    );
                }
                result.plain.insert(node);
            }
            if result.plain.is_empty() {
                return Err("No supported plain junctions.".into());
            }
            notes.push(format!("Sensitivity only · {} undeclared tees modeled as plain junctions. Unit factors do not prove rigidity. Reducers retained.",result.plain.len()));
        }
        for item in &self.outlets {
            let id = item.node;
            let rows: Vec<_> = raw.sifs.iter().flatten().filter(|s| s.node == id).collect();
            let legs: Vec<_> = raw
                .elements
                .iter()
                .filter(|e| e.from == id || e.to == id)
                .collect();
            let u = raw.units.ok_or("Missing units")?;
            if rows.is_empty()
                || rows.iter().any(|s| s.sif_type != 5)
                || legs.len() != 2
                || legs.iter().any(|e| {
                    e.aux.rigid != 0
                        || e.aux.bend != 0
                        || e.aux.reducer != 0
                        || (e.od * 25.4 / u[20] - item.mean_mm - item.wall_mm).abs() > 0.002
                        || (e.wall * 25.4 / u[21] - item.wall_mm).abs() > 0.002
                })
            {
                return Err(format!(
                    "Outlet at N{id} requires matching type 5 and two straight run sections."
                ));
            }
            let axis = |k: usize| {
                let e = legs[k];
                e.delta.map(|v| if e.from == id { v } else { -v })
            };
            let (a, b) = (axis(0), axis(1));
            let dot = |a: [f64; 3], b: [f64; 3]| (0..3).map(|i| a[i] * b[i]).sum::<f64>();
            if dot(a, b) >= -0.9999 * (dot(a, a) * dot(b, b)).sqrt()
                || item.radius_mm <= 0.
                || item.branch_mean_mm <= item.branch_wall_mm
                || item.branch_wall_mm <= 0.
            {
                return Err("Unsupported outlet geometry.".into());
            }
            let pipe = |d: f64, t: f64| PipeDims {
                od: (d + t) / 1000.,
                wall: t / 1000.,
            };
            let f = branch_factors(
                BranchType::WeldedOnFitting,
                pipe(item.mean_mm, item.wall_mm),
                pipe(item.branch_mean_mm, item.branch_wall_mm),
                BranchGeometry {
                    fitting_radius: Some(item.radius_mm / 1000.),
                    ..Default::default()
                },
                0,
            )
            .map_err(|e| format!("Reported branch geometry outside limits: {e:?}"))?;
            if result.run_only.insert(id, f.run).is_some() {
                return Err("Duplicate reported outlet".into());
            }
            notes.push(format!("N{id} · reported 2.6 fitting on two run ends. Plane unknown, using the larger bending SIF ({:.4} / {:.4}), torsion {:.4}. No branch stiffness added. Unverified.",f.run.i_in,f.run.i_out,f.run.i_t));
        }
        Ok(result)
    }
    pub fn options(&self) -> Result<CaesarXmlOptions, String> {
        if self.plain_single_junction
            && (self.plain_junctions || !self.reducers.is_empty() || !self.outlets.is_empty())
        {
            return Err("Single junction trial excludes whole-model plain junctions and reported fitting tables.".into());
        }
        if self.split_short_transitions && !self.infer_reducers {
            return Err("The short transition trial requires inferred reducers.".into());
        }
        if self.plain_junctions && (self.infer_reducers || !self.reducers.is_empty()) {
            return Err("Plain junctions cannot be combined with a reducer trial.".into());
        }
        if self.infer_reducers && !self.reducers.is_empty() {
            return Err("Choose inferred or reported reducers.".into());
        }
        if self.outlets.len() > 512 || (!self.outlets.is_empty() && self.reducers.is_empty()) {
            return Err(
                "Run outlets require the matching reducer table and at most 512 outlet records."
                    .into(),
            );
        }
        if self.reducers.len() > 512 {
            return Err("Too many reported reducers.".into());
        }
        Ok(CaesarXmlOptions {
            infer_b169_reducers: self.infer_reducers,
            reducer_elements: self.reducers.iter().map(|r| [r.from, r.to]).collect(),
        })
    }

    pub fn ambient(&self, raw: &mut CiiRaw, notes: &mut Vec<String>) -> Result<(), String> {
        // XML omits the installation temperature. Apply the sensitivity before
        // import so that every blank temperature still means "as installed".
        if let Some(c) = self.installation_temperature_c {
            if raw.ambient.is_some()
                || !c.is_finite()
                || c <= -273.15
                || (c * 1000.).round() / 1000. != c
            {
                return Err("Installation trial needs an absent ambient and a finite temperature above absolute zero with at most three decimal places.".into());
            }
            // read_input accepts only C (native Celsius) and F (zero offset).
            let units = raw.units.ok_or("Missing temperature units")?;
            raw.ambient = Some(if units[7] == 0. {
                (c * 1.8 + 32.) * units[6]
            } else {
                c
            });
            notes.push(format!("Sensitivity only · installation temperature supplied by reviewer, {:.3} °C. Check ambient and the expansion table against the original run.", c));
        }
        Ok(())
    }

    // The import already checked candidate length, offset and unique directed pair.
    // Only update the fitting itself. Its end wall can differ from the next pipe.
    pub fn dimensions(&self, raw: &mut CiiRaw, notes: &mut Vec<String>) -> Result<(), String> {
        if self.reducers.is_empty() {
            return Ok(());
        }
        let units = raw.units.ok_or("Missing diameter or wall units")?;
        if !(units[20] > 0. && units[21] > 0.) {
            return Err("Invalid diameter or wall units".into());
        }
        for row in &self.reducers {
            let (a, b) = (row.from, row.to);
            let mut matches = raw.elements.iter_mut().filter(|e| e.from == a && e.to == b);
            let e = matches.next().ok_or("Missing reducer pair")?;
            if matches.next().is_some() || e.aux.reducer == 0 {
                return Err(format!("Ambiguous or absent reducer {a}–{b}"));
            }
            let far = &mut raw.reducers[e.aux.reducer - 1];
            let near_d = e.od * 25.4 / units[20];
            let far_d = far.od * 25.4 / units[20];
            let [(d, t), (other_d, other_t)] = if near_d > far_d {
                [(row.d1, row.t1), (row.d2, row.t2)]
            } else {
                [(row.d2, row.t2), (row.d1, row.t1)]
            };
            if (near_d - d).abs() > 0.06
                || (far_d - other_d).abs() > 0.06
                || (e.wall * 25.4 / units[21] - t).abs() > 0.002
                || !(row.d1 > row.d2
                    && row.d2 > 0.
                    && row.t1 > 0.
                    && row.t2 > 0.
                    && row.t1 * 2. < row.d1
                    && row.t2 * 2. < row.d2
                    && row.l2 >= 0.)
            {
                return Err(format!(
                    "Reported reducer {a}–{b} disagrees with the source dimensions or wall."
                ));
            }
            let expected = reducer_factors(
                PipeDims {
                    od: row.d1 / 1000.,
                    wall: row.t1 / 1000.,
                },
                PipeDims {
                    od: row.d2 / 1000.,
                    wall: row.t2 / 1000.,
                },
                row.geometry(),
            )
            .map_err(|e| format!("Reducer {a}–{b} outside geometry limits: {e:?}"))?;
            notes.push(format!("Reducer {a}–{b} · angle {:.2}°, R2 {:.3} mm, L2 {:.3} mm, far wall {:.3} → {:.3} mm. Recomputed bending SIF {:.5}.",row.alpha,row.r2,row.l2,far.wall*25.4/units[21],other_t,expected.i_in));
            far.od = other_d * units[20] / 25.4;
            far.wall = other_t * units[21] / 25.4;
        }
        Ok(())
    }
    pub fn apply(
        &self,
        net: &mut PipingNetwork,
        opts: &mut StressOptions,
        notes: &mut Vec<String>,
    ) -> Result<(), String> {
        if self.frictionless {
            for c in &net.conditions {
                net.stress_data
                    .cases
                    .entry(c.id.clone())
                    .or_default()
                    .friction_multiplier = Some(0.);
            }
            notes.push(
                "Sensitivity only · support friction multiplier set to zero in every condition."
                    .into(),
            );
        }
        for row in &self.reducers {
            let (a, b) = (row.from, row.to);
            let connected = |x, y| {
                net.edges
                    .iter()
                    .any(|e| (e.from, e.to) == (x, y) || (e.from, e.to) == (y, x))
            };
            let mut matched = net
                .stress_data
                .cii_reducer_midpoints
                .iter()
                .copied()
                .filter(|&id| connected(a, id) && connected(b, id));
            let id = matched
                .next()
                .ok_or_else(|| format!("No split midpoint for reducer {a}–{b}"))?;
            if matched.next().is_some()
                || opts
                    .review_geometry
                    .reducers
                    .insert(id, row.geometry())
                    .is_some()
            {
                return Err("Ambiguous reducer midpoint".into());
            }
        }
        Ok(())
    }
}
