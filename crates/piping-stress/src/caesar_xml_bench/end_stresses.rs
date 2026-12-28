//! Code stress at the physical ends of each run, from the calculated member actions.
//! Printed stresses and SIFs are only compared, never used as inputs. An end that cannot
//! be identified uniquely in both results is reported, never replaced by a run maximum.
use super::{
    actions::single_routes, is_alternate, runs, BTreeMap, CaesarCase, CaseReport, Comparison,
    HashMap, HashSet, Ours, PipingNetwork, Source, StressOptions,
};
use crate::check::{
    edge_section, end_forces, member_list, ConditionSolution, EdgeSection, ExpansionSifs,
};

mod adjacent;

fn operating_range(s: &Source) -> bool {
    matches!(s, Source::Diff(x, y)
        if matches!((&**x, &**y), (Source::Ope(_), Source::Sus(_))))
}

// For ordinary (non-held) cases, this includes all supported run comparisons
// plus two end-only states: a heated primary and a difference of ranges.
pub(super) fn quantity(
    case: &CaesarCase,
    src: &Source,
    primary_sustained: bool,
) -> Option<&'static str> {
    match (case.kind.as_str(), src) {
        ("SUS", Source::Sus(_)) => Some("End S_L"),
        ("SUS", Source::Ope(_)) if primary_sustained => Some("End S_L"),
        ("EXP", Source::Diff(a, b))
            if matches!(
                (&**a, &**b),
                (Source::Ope(_), Source::Ope(_) | Source::Sus(_))
            ) || (operating_range(a) && operating_range(b)) =>
        {
            Some("End S_E")
        }
        _ => None,
    }
}

/// (network edge, physical end node).
type Key = (usize, usize);

#[derive(Default)]
pub(super) struct EndStresses {
    conditions: HashMap<String, Result<Condition, String>>,
}

struct Condition {
    members: Vec<(usize, usize)>,
    sections: HashMap<usize, Section>,
    /// `None` when more than one member end lies on the node.
    ends: HashMap<Key, Option<End>>,
    /// Pipe leaving the outlet of a short size change without an explicit reducer.
    adjacent: HashMap<Key, usize>,
}

struct Section {
    properties: EdgeSection,
    od_m: f64,
    wall_m: f64,
    pressure_pa: f64,
    displacement_scale: f64,
}

/// Local signed actions [N, Mt, My, Mz] in kN and kN m.
struct End {
    member: (usize, bool),
    ope: [f64; 4],
    installed: [f64; 4],
    sif: ExpansionSifs,
    reducer: bool,
    sustained_index: f64,
    sustained_torsion: f64,
}

/// A diagnostic on the exact section used for the stress row. No printed
/// factor enters the solve, range subtraction or primary stress.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct FactorReport {
    pub(super) node: usize,
    toward: usize,
    reported: [Option<f64>; 2],
    bending: [f64; 2],
    /// Componentwise envelope of the two operating bend factors.
    #[serde(skip_serializing_if = "Option::is_none")]
    range_bending: Option<[[f64; 2]; 2]>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    reducer: bool,
    axial: f64,
    torsion: f64,
    // Re-evaluate bending only, keeping our actions, section, axial and
    // torsion terms unchanged. This is not a second design result.
    with_reported_bending_mpa: Option<f64>,
    /// All four intensification factors set to one at unchanged signed actions.
    #[serde(skip_serializing_if = "Option::is_none")]
    with_unit_factors_mpa: Option<f64>,
    /// Outlet of a short size change: the same actions on the adjoining section.
    #[serde(skip_serializing_if = "Option::is_none")]
    adjacent_section: Option<adjacent::AdjacentSection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    historical_tee: Option<HistoricalTee>,
}

/// Local, bending-only sensitivity. A missing leg cannot establish a real tee
/// or the code edition that produced the reference factors.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct HistoricalTee {
    factor: f64,
    stress_mpa: f64,
}

// Some exports label W+T+P(+H) as SUS. Use the actual actions of that named
// solve for a diagnostic only. Check the imported slots before the comparison
// plan replaces them. Never infer a missing slot from the installation state.
pub(super) fn heated_primary(net: &PipingNetwork, case: &CaesarCase) -> bool {
    if case.kind != "SUS" || case.stresses.is_empty() {
        return false;
    }
    let terms = super::parse_terms(&case.definition);
    let (Some(t), Some(p)) = (terms.temperature, terms.pressure) else {
        return false;
    };
    let complete = |slot| {
        net.stress_data
            .cases
            .get(&format!("OPE{slot}"))
            .is_some_and(|c| {
                !net.edges.is_empty() && net.edges.iter().all(|e| c.edges.contains_key(&e.id))
            })
    };
    terms.weight
        && terms.other.is_empty()
        && terms.forces.is_empty()
        && terms.displacements.is_empty()
        && case.definition.split('+').count() == 3 + usize::from(terms.hanger)
        && complete(t)
        && complete(p)
}

enum ActionsAtEnd {
    Installed,
    HeatedPrimary,
    Expansion([f64; 4]),
}

struct Recovery<'a> {
    end: &'a End,
    section: &'a EdgeSection,
    actions: ActionsAtEnd,
    range: Option<(ExpansionSifs, [[f64; 2]; 2])>,
}

impl Recovery<'_> {
    fn sif(&self) -> &ExpansionSifs {
        self.range.as_ref().map_or(&self.end.sif, |r| &r.0)
    }

    fn bending(&self) -> [f64; 2] {
        if matches!(self.actions, ActionsAtEnd::Expansion(_)) {
            [self.sif().i_in, self.sif().i_out]
        } else {
            [self.end.sustained_index; 2]
        }
    }

    fn stress(&self, bending: [f64; 2]) -> f64 {
        self.stress_on(self.section, bending)
    }

    fn stress_on(&self, section: &EdgeSection, [i_in, i_out]: [f64; 2]) -> f64 {
        if let ActionsAtEnd::Expansion(delta) = self.actions {
            let sif = ExpansionSifs {
                i_in,
                i_out,
                ..*self.sif()
            };
            section.expansion(delta, &sif, [0.; 4])
        } else {
            let [n, t, y, z] = if matches!(self.actions, ActionsAtEnd::HeatedPrimary) {
                self.end.ope
            } else {
                self.end.installed
            };
            section.sustained(n, t, y, z, i_in, self.end.sustained_torsion)
        }
    }

    fn historical_tee(
        &self,
        net: &PipingNetwork,
        node: usize,
        edge: usize,
    ) -> Option<HistoricalTee> {
        let data = &net.stress_data;
        if !matches!(self.actions, ActionsAtEnd::Expansion(_))
            || self.end.reducer
            || !matches!(
                data.pending_branch_sifs.get(&node),
                Some(piping_ir::BranchType::WeldingTee)
            )
            || data.branches.contains_key(&node)
            || data.joints.contains_key(&node)
        {
            return None;
        }
        let mut legs = net.edges.iter().filter(|e| e.from == node || e.to == node);
        let (a, b) = (legs.next()?, legs.next()?);
        if legs.next().is_some() || ![a.id, b.id].contains(&edge) {
            return None;
        }
        let section = |id| data.sections.get(&id).map(|s| (s.od_m, s.wall_m));
        let (d, t) = section(a.id)?;
        if section(b.id)? != (d, t) || !(d > 2. * t && t > 0.) {
            return None;
        }
        // Historical single-factor alternative for a welding tee. Hold the
        // signed actions, section, axial and torsion factors fixed. Never
        // reduce either bending factor already present at a bend tangent.
        let h = 3.1 * t / ((d - t) / 2.);
        let factor = (0.9 / h.powf(2. / 3.)).max(1.);
        let applied = self.bending().map(|v| v.max(factor));
        Some(HistoricalTee {
            factor,
            stress_mpa: finite(self.stress(applied)).ok()?,
        })
    }

    fn report(&self, node: usize, toward: usize, pair: [f64; 2]) -> FactorReport {
        let reported = pair.map(|x| (x.is_finite() && x > 0.).then_some(x));
        let expansion = matches!(self.actions, ActionsAtEnd::Expansion(_));
        let sif = self.sif();
        let directional = expansion && sif.in_plane.is_some_and(|[y, z]| y.hypot(z).is_normal());
        let with_reported_bending_mpa = match reported {
            [Some(i), Some(o)] if i >= 1. && o >= 1. && (i == o || directional) => {
                finite(self.stress([i, o])).ok()
            }
            _ => None,
        };
        FactorReport {
            node,
            toward,
            reported,
            bending: self.bending(),
            range_bending: self.range.as_ref().map(|r| r.1),
            reducer: self.end.reducer,
            axial: if expansion { sif.i_a } else { 1. },
            torsion: if expansion {
                sif.i_t
            } else {
                self.end.sustained_torsion
            },
            with_reported_bending_mpa,
            with_unit_factors_mpa: match self.actions {
                ActionsAtEnd::Expansion(delta) if !sif.is_bend && !self.end.reducer => {
                    let unit = ExpansionSifs {
                        i_in: 1.,
                        i_out: 1.,
                        i_t: 1.,
                        i_a: 1.,
                        ..*sif
                    };
                    finite(self.section.expansion(delta, &unit, [0.; 4])).ok()
                }
                _ => None,
            },
            adjacent_section: None,
            historical_tee: None,
        }
    }
}

impl Condition {
    fn new(
        net: &PipingNetwork,
        opts: &StressOptions,
        sol: &ConditionSolution,
        stations: &super::StationMap,
    ) -> Result<Self, String> {
        let [case] = sol.cases.as_slice() else {
            return Err("more than one friction setting was solved".into());
        };
        if !case.converged {
            return Err("the solve did not converge".into());
        }
        let c = &sol.compiled;
        let mut sections = HashMap::new();
        for e in &c.edges {
            // Rigid items have no pipe stress, as in the design check.
            if is_rigid(net, e.edge_id) {
                continue;
            }
            sections.insert(
                e.edge_id,
                Section {
                    properties: edge_section(net, opts, e)?,
                    od_m: e.dims.od_m,
                    wall_m: e.dims.wall_m,
                    pressure_pa: e.pressure_pa,
                    displacement_scale: e.displacement_scale,
                },
            );
        }
        let input = &c.ope_input;
        let nodes: HashMap<_, _> = input.nodes.values().map(|n| (n.id, n)).collect();
        let elements: HashMap<_, _> = input.elements.values().map(|e| (e.id, e)).collect();
        let edges: HashMap<_, _> = net.edges.iter().map(|e| (e.id, e)).collect();
        let points: HashMap<_, _> = net.nodes.iter().map(|n| (n.id, n.position)).collect();
        let ope: HashMap<_, _> = case
            .ope
            .element_forces
            .iter()
            .map(|f| (f.element_id, f))
            .collect();
        let installed: HashMap<_, _> = case
            .sus_installed
            .as_ref()
            .unwrap_or(&case.sus)
            .element_forces
            .iter()
            .map(|f| (f.element_id, f))
            .collect();
        let mut ends = HashMap::new();
        for m in &c.elements {
            let id = m.solver_element_id;
            let (Some(edge), Some(_), Some(e)) = (
                edges.get(&m.edge_id),
                sections.get(&m.edge_id),
                elements.get(&id),
            ) else {
                continue;
            };
            let (Some(o), Some(s)) = (ope.get(&id), installed.get(&id)) else {
                return Err(format!("member {id} has no recovered actions"));
            };
            for (node, solver_node, start) in
                [(edge.from, e.node_i, true), (edge.to, e.node_j, false)]
            {
                let (Some(q), Some(p)) = (points.get(&node), nodes.get(&solver_node)) else {
                    continue;
                };
                // For a bend use the verified tangent member, never the corner position.
                let pos = [p.x + c.plan_offset[0], p.y + c.plan_offset[1], p.z];
                if !stations.is_member(
                    (m.edge_id, node),
                    id,
                    start,
                    (0..3).all(|i| (q[i] - pos[i]).abs() < 1e-7),
                ) {
                    continue;
                }
                let sif = ExpansionSifs::at_end(m, start);
                let index = opts.sustained_index(sif.i_in.max(sif.i_out), sif.is_bend);
                let torsion = (0.75 * sif.i_t).max(1.0);
                let x = end_forces(s, start);
                let end = End {
                    member: (id, start),
                    ope: end_forces(o, start),
                    installed: x,
                    sustained_index: index,
                    sustained_torsion: torsion,
                    reducer: false,
                    sif,
                };
                ends.entry((m.edge_id, node))
                    .and_modify(|v| *v = None)
                    .or_insert(Some(end));
            }
        }
        // XML trials split a reducer into two different pipe sections. The
        // compiled fitting is at their shared synthetic node. Propagate its
        // factors only for the report, preserving the actions and section at
        // each source end. Never substitute the printed stress or factor.
        for &mid in &net.stress_data.cii_reducer_midpoints {
            let mut halves = c.edges.iter().filter(
                |e| matches!(e.sif_source, crate::SifSource::Reducer { node_id } if node_id == mid),
            );
            let (Some(a), Some(b), None) = (halves.next(), halves.next(), halves.next()) else {
                continue;
            };
            let outer = |id| {
                let edge = edges.get(&id)?;
                match (edge.from == mid, edge.to == mid) {
                    (true, false) => Some((id, edge.to)),
                    (false, true) => Some((id, edge.from)),
                    _ => None,
                }
            };
            let (Some(x), Some(y)) = (outer(a.edge_id), outer(b.edge_id)) else {
                continue;
            };
            let factors = |id| {
                let sif = &ends.get(&(id, mid))?.as_ref()?.sif;
                (!sif.is_bend && sif.i_in == sif.i_out && sif.in_plane.is_none())
                    .then_some([sif.i_in, sif.i_t])
            };
            let (Some(pair), Some(other)) = (factors(a.edge_id), factors(b.edge_id)) else {
                continue;
            };
            if pair != other || x.1 == y.1 || !pair.iter().all(|v| v.is_finite() && *v >= 1.) {
                continue;
            }
            // Another fitting governing either physical end would require
            // choosing between two models. Keep both original ends in that case.
            if ![x, y].iter().all(|key| {
                ends.get(key).and_then(Option::as_ref).is_some_and(|e| {
                    !e.sif.is_bend
                        && e.sif.in_plane.is_none()
                        && [e.sif.i_in, e.sif.i_out, e.sif.i_t, e.sif.i_a] == [1.; 4]
                })
            }) {
                continue;
            }
            let [i, t] = pair;
            for key in [x, y] {
                let e = ends.get_mut(&key).unwrap().as_mut().unwrap();
                e.sif.i_in = i;
                e.sif.i_out = i;
                e.sif.i_a = i;
                e.sif.i_t = t;
                e.sustained_index = opts.sustained_index(i, false);
                e.sustained_torsion = (0.75 * t).max(1.);
                e.reducer = true;
            }
        }
        let adjacent = adjacent::outlets(net, opts, c, &sections, &ends)
            .into_iter()
            .collect();
        Ok(Self {
            members: member_list(c),
            sections,
            ends,
            adjacent,
        })
    }

    fn end(&self, key: Key) -> Result<&End, String> {
        self.ends
            .get(&key)
            .ok_or("no calculated member end on the node")?
            .as_ref()
            .ok_or_else(|| "more than one calculated member end on the node".into())
    }
}

fn is_rigid(net: &PipingNetwork, edge: usize) -> bool {
    net.stress_data
        .sections
        .get(&edge)
        .is_some_and(|s| s.rigid_mass_kg.is_some())
}

fn finite(v: f64) -> Result<f64, String> {
    v.is_finite()
        .then_some(v)
        .ok_or_else(|| "calculated stress is not finite".into())
}

/// Printed code stress at one end, MPa. A row of zeros without a SIF
/// is withheld even if we cannot identify the item as rigid.
fn printed(case: &CaesarCase, row: usize, k: usize) -> Result<Option<f64>, String> {
    let s = &case.stresses[row];
    let code = s.code_pa[k];
    let parts = [s.axial_pa[k], s.bending_pa[k], s.torsion_pa[k]];
    if !code.is_finite() || code < 0.0 {
        return Err("invalid printed code stress".into());
    }
    if code == 0.0 {
        if parts.iter().any(|v| *v != 0.0) {
            return Err("printed stress components without a code stress".into());
        }
        if s.sif_in[k] == 0.0 && s.sif_out[k] == 0.0 {
            return Ok(None);
        }
    }
    Ok(Some(code * 1e-6))
}

/// The one item, or why there is none.
fn only<T>(mut items: impl Iterator<Item = T>, what: &str) -> Result<T, String> {
    let first = items.next().ok_or_else(|| format!("no {what}"))?;
    match items.next() {
        None => Ok(first),
        Some(_) => Err(format!("more than one {what}")),
    }
}

impl EndStresses {
    pub(super) fn collect(
        &mut self,
        net: &PipingNetwork,
        opts: &StressOptions,
        sol: &ConditionSolution,
        stations: &super::StationMap,
    ) {
        self.conditions.insert(
            sol.cond.id.clone(),
            Condition::new(net, opts, sol, stations),
        );
    }

    fn condition(&self, id: &str) -> Result<&Condition, String> {
        self.conditions
            .get(id)
            .ok_or_else(|| format!("condition {id} was not recorded"))?
            .as_ref()
            .map_err(|e| format!("condition {id}: {e}"))
    }

    fn compatible_ends(
        &self,
        left: &str,
        right: &str,
        key: Key,
        between_ranges: bool,
    ) -> Result<((&End, &Section), (&End, &Section)), String> {
        let (ca, cb) = (self.condition(left)?, self.condition(right)?);
        if ca.members != cb.members {
            return Err("the two conditions have different members".into());
        }
        let (ea, eb) = (ca.end(key)?, cb.end(key)?);
        let (Some(sa), Some(sb)) = (ca.sections.get(&key.0), cb.sections.get(&key.0)) else {
            return Err("no calculated section".into());
        };
        if ea.member != eb.member || sa.od_m != sb.od_m || sa.wall_m != sb.wall_m {
            return Err("the two conditions have different sections or member ends".into());
        }
        let (i, j) = (&ea.sif, &eb.sif);
        // Only the pressure-dependent bend terms may differ between two
        // complete ranges. Both the members and the bending frame must match.
        let bend_range = between_ranges
            && sa.pressure_pa != sb.pressure_pa
            && i.is_bend
            && j.is_bend
            && i.in_plane.is_some_and(|[y, z]| y.hypot(z).is_normal())
            && [i.i_in, i.i_out, j.i_in, j.i_out]
                .iter()
                .all(|x| x.is_finite() && *x >= 1.);
        if ea.reducer != eb.reducer
            || i.in_plane != j.in_plane
            || i.is_bend != j.is_bend
            || i.i_a != j.i_a
            || i.i_t != j.i_t
            || (!bend_range && [i.i_in, i.i_out] != [j.i_in, j.i_out])
        {
            return Err("the two conditions have different stress factors".into());
        }
        Ok(((ea, sa), (eb, sb)))
    }

    // A single subtraction still requires matching pressures. Scale its signed
    // components with the operating condition's modulus before combining ranges.
    fn delta(&self, a: &Source, b: &Source, key: Key) -> Result<[f64; 4], String> {
        let (Source::Ope(left), Source::Ope(right) | Source::Sus(right)) = (a, b) else {
            return Err("unsupported load combination".into());
        };
        let ((ea, sa), (eb, sb)) = self.compatible_ends(left, right, key, false)?;
        if sa.pressure_pa != sb.pressure_pa {
            return Err("the two conditions have different pressures".into());
        }
        let range = matches!(b, Source::Ope(_));
        if range && sa.displacement_scale != sb.displacement_scale {
            return Err("the two conditions have different modulus scales".into());
        }
        let subtract = if range { &eb.ope } else { &eb.installed };
        Ok(std::array::from_fn(|k| {
            sa.displacement_scale * (ea.ope[k] - subtract[k])
        }))
    }

    // A difference of two installed ranges has four named states. As in
    // check.rs, pressure must match WITHIN each OPE - SUS pair. Between
    // ranges use the operating_range bend envelope on the same physical section.
    fn expansion(&self, a: &Source, b: &Source, key: Key) -> Result<Recovery<'_>, String> {
        let (base, delta, range) = match (a, b) {
            (Source::Diff(hot, installed), Source::Diff(warm, cold))
                if matches!((&**installed, &**cold), (Source::Sus(_), Source::Sus(_))) =>
            {
                let first = self.delta(hot, installed, key)?;
                let second = self.delta(warm, cold, key)?;
                let (Source::Ope(left), Source::Ope(right)) = (&**hot, &**warm) else {
                    return Err("unsupported operating range".into());
                };
                let ((ea, _), (eb, _)) = self.compatible_ends(left, right, key, true)?;
                let pair = [&ea.sif, &eb.sif].map(|s| [s.i_in, s.i_out]);
                let range = (pair[0] != pair[1]).then(|| (ea.sif.envelope(&eb.sif), pair));
                (&**hot, std::array::from_fn(|k| first[k] - second[k]), range)
            }
            _ => (a, self.delta(a, b, key)?, None),
        };
        let Source::Ope(id) = base else {
            return Err("unsupported range source".into());
        };
        let c = self.condition(id)?;
        let section = c.sections.get(&key.0).ok_or("no calculated section")?;
        Ok(Recovery {
            end: c.end(key)?,
            section: &section.properties,
            range,
            actions: ActionsAtEnd::Expansion(delta),
        })
    }

    fn recovery(&self, src: &Source, key: Key) -> Result<Recovery<'_>, String> {
        match src {
            Source::Sus(id) | Source::Ope(id) => {
                let c = self.condition(id)?;
                let end = c.end(key)?;
                let section = &c
                    .sections
                    .get(&key.0)
                    .ok_or("no calculated section")?
                    .properties;
                Ok(Recovery {
                    end,
                    section,
                    range: None,
                    actions: if matches!(src, Source::Ope(_)) {
                        ActionsAtEnd::HeatedPrimary
                    } else {
                        ActionsAtEnd::Installed
                    },
                })
            }
            Source::Diff(a, b) => self.expansion(a, b, key),
        }
    }

    pub(super) fn compare(
        &self,
        net: &PipingNetwork,
        ours: &Ours,
        out: &super::CaesarOutput,
        case: &CaesarCase,
        src: &Source,
        report: &mut CaseReport,
    ) {
        if (case.stresses.is_empty() && !report.withheld_stress) || is_alternate(case) {
            return;
        }
        let Some(quantity) = quantity(case, src, report.primary_sustained) else {
            if matches!(case.kind.as_str(), "SUS" | "EXP") {
                report.notes.push(
                    "End stresses withheld · no matching calculated state for this load combination."
                        .into(),
                );
            }
            return;
        };
        if matches!(src, Source::Ope(_)) {
            report.notes.push("Heated primary SUS · End S_L uses the named case actions including temperature, with sustained indices and pressure thrust. Diagnostic only. No installed sustained result is inferred.".into());
        }
        if matches!(src, Source::Diff(a,b) if operating_range(a) && operating_range(b)) {
            report.notes.push("End S_E uses two signed operating minus installed ranges. Each range must match its own pressure and uses its operating modulus scale. Pressures may differ between ranges. Diagnostic only.".into());
        }
        // Inspect each available source separately. Subtraction can hide an intermediate
        // reaction present in both load cases.
        let mut terms = Vec::new();
        super::actions::printed_terms(out, case, src, 1.0, &mut terms);
        let unbalanced: HashSet<_> = terms
            .iter()
            .flat_map(|(_, c)| super::actions::unbalanced_nodes(c))
            .collect();
        let common: HashSet<_> = out
            .cases
            .iter()
            .chain([case])
            .flat_map(|c| &c.stresses)
            .flat_map(|s| [s.from, s.to])
            .filter(|n| ours.has_node(*n))
            .collect();
        let members: Vec<_> = net.edges.iter().map(|e| (e.from, e.to, e.id)).collect();
        let our_runs = runs(&members, &common);
        let our_routes = single_routes(net.edges.iter().map(|e| (e.from, e.to)), &common);
        let edges: HashMap<_, _> = net.edges.iter().map(|e| (e.id, e)).collect();
        let list: Vec<_> = case
            .stresses
            .iter()
            .enumerate()
            .map(|(k, s)| (s.from, s.to, k))
            .collect();
        let printed_runs: BTreeMap<_, _> = runs(&list, &common);
        let printed_routes = single_routes(case.stresses.iter().map(|s| (s.from, s.to)), &common);
        for (&(lo, hi), rows) in &printed_runs {
            if lo == hi {
                report.unmatched.push(format!(
                    "End N{lo} toward N{lo} · stress · the run closes on the same node."
                ));
                continue;
            }
            let loaded_inside = rows.iter().any(|&i| {
                let s = &case.stresses[i];
                [s.from, s.to]
                    .iter()
                    .any(|&n| n != lo && n != hi && unbalanced.contains(&n))
            });
            for (node, other) in [(lo, hi), (hi, lo)] {
                let mut pair = || -> Result<Option<(f64, f64)>, String> {
                    let (row, k) = only(
                        rows.iter().flat_map(|&row| {
                            let s = &case.stresses[row];
                            [s.from, s.to]
                                .into_iter()
                                .enumerate()
                                .filter_map(move |(k, n)| (n == node).then_some((row, k)))
                        }),
                        "printed element end",
                    )?;
                    let Some(reference) = printed(case, row, k)? else {
                        return Ok(None);
                    };
                    // With parallel routes the node numbers cannot tell which one was printed.
                    if !printed_routes.contains(&(lo, hi)) || !our_routes.contains(&(lo, hi)) {
                        return Err("no single route between the two nodes in both models".into());
                    }
                    if loaded_inside {
                        return Err(
                            "unbalanced actions at an intermediate station missing from the model"
                                .into(),
                        );
                    }
                    let edge = only(
                        our_runs
                            .get(&(lo, hi))
                            .ok_or("no corresponding run")?
                            .iter()
                            .copied()
                            .filter(|id| edges[id].from == node || edges[id].to == node),
                        "calculated run end",
                    )?;
                    if is_rigid(net, edge) {
                        return Err("printed stress on an item modeled as rigid".into());
                    }
                    let printed = &case.stresses[row];
                    ours.stations
                        .check((edge, node), printed.from, printed.to)?;
                    let recovery = self.recovery(src, (edge, node))?;
                    let value = finite(recovery.stress(recovery.bending()))?;
                    let mut factors =
                        recovery.report(node, other, [printed.sif_in[k], printed.sif_out[k]]);
                    factors.adjacent_section = self.adjacent(net, src, (edge, node), &recovery);
                    factors.historical_tee = recovery.historical_tee(net, node, edge);
                    report.end_factors.push(factors);
                    if ours.stations.is_tangent((edge, node)) {
                        report.tangent_ends.insert((node, other));
                    }
                    Ok(Some((reference, value)))
                };
                match pair() {
                    Ok(Some((reference, calculated))) => report.rows.push(Comparison {
                        partial_ends: None,
                        quantity,
                        node,
                        to: Some(other),
                        reference: vec![reference],
                        calculated: vec![calculated],
                    }),
                    Ok(None) => {
                        report.unstressed_ends.push((node, other));
                        if rows.len() == 1
                            && printed_routes.contains(&(lo, hi))
                            && our_routes.contains(&(lo, hi))
                            && our_runs
                                .get(&(lo, hi))
                                .is_some_and(|ids| ids.len() == 1 && is_rigid(net, ids[0]))
                        {
                            report.unstressed_rigid_ends.push((node, other));
                        }
                    }
                    Err(why) => report
                        .unmatched
                        .push(format!("End N{node} toward N{other} · stress · {why}.")),
                }
            }
        }
        let reducers = report.end_factors.iter().filter(|f| f.reducer).count();
        if reducers > 0 {
            report.notes.push(format!("Reducer factors · {reducers} directed ends use their common compiled midpoint factors and their own section and actions. Review only."));
        }
        let enveloped = report
            .end_factors
            .iter()
            .filter(|f| f.range_bending.is_some())
            .count();
        if enveloped != 0 {
            report.notes.push(format!("Bend pressure envelope · {enveloped} ends use the larger computed factor in each plane across two operating pressures. The XML does not identify its range rule."));
        }
        let unstressed = report.unstressed_ends.len();
        if unstressed > 0 {
            report.notes.push(format!(
                "End stresses · {unstressed} ends have neither printed stress nor SIF and are not compared."
            ));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::actions::Actions;
    use super::*;
    use piping_interop::caesar_xml::{CaesarElementForce, CaesarElementStress, CaesarOutput};

    fn stress(from: usize, to: usize, code: [f64; 2]) -> CaesarElementStress {
        CaesarElementStress {
            from,
            to,
            axial_pa: [0.0; 2],
            bending_pa: [0.0; 2],
            torsion_pa: [0.0; 2],
            hoop_pa: [0.0; 2],
            code_pa: code.map(|v| v * 1e6),
            allowable_pa: [0.0; 2],
            sif_in: [1.0; 2],
            sif_out: [1.0; 2],
        }
    }

    fn case(kind: &str, stresses: Vec<CaesarElementStress>) -> CaesarCase {
        CaesarCase {
            label: String::new(),
            number: Some(1),
            kind: kind.into(),
            definition: String::new(),
            displacements: BTreeMap::new(),
            restraints: vec![],
            stress_codes: Default::default(),
            stresses,
            forces: vec![],
        }
    }

    fn diff(a: Source, b: Source) -> Source {
        Source::Diff(Box::new(a), Box::new(b))
    }

    struct Solved {
        net: PipingNetwork,
        result: crate::StressResult,
        stresses: EndStresses,
        actions: Actions,
        range: HashMap<usize, f64>,
    }

    impl Solved {
        /// Two conditions at the same pressure on the tee example.
        fn new() -> Self {
            Self::with(|_| {})
        }

        fn with(change: impl FnOnce(&mut PipingNetwork)) -> Self {
            let request: serde_json::Value = serde_json::from_str(include_str!(
                "../../../../docs/examples/tee-comparison.json"
            ))
            .unwrap();
            let mut net: PipingNetwork =
                serde_json::from_value(request["network"].clone()).unwrap();
            let mut warm = net.conditions[0].clone();
            net.conditions[0].id = "HOT".into();
            warm.id = "WARM".into();
            warm.temperature_c = 150.0;
            net.conditions.push(warm);
            net.stress_data.cases.clear();
            change(&mut net);
            let opts = StressOptions::default();
            let mut stresses = EndStresses::default();
            let mut actions = Actions::default();
            let mut range = HashMap::new();
            let result = crate::solve_observed(&net, &opts, false, &mut |sols| {
                for sol in sols {
                    stresses.collect(&net, &opts, sol, &Default::default());
                    actions.collect(&net, sol, &Default::default());
                }
                range =
                    crate::check::xml_expansion_by_edge(&net, &opts, &sols[0], &sols[0]).unwrap();
            })
            .unwrap();
            assert!(result.converged);
            Self {
                net,
                result,
                stresses,
                actions,
                range,
            }
        }

        fn ours(&self) -> Ours<'_> {
            Ours {
                stations: Default::default(),
                expansion: HashMap::new(),
                held: HashMap::new(),
                result: &self.result,
                single: false,
                y_up: false,
                nodes: self.net.nodes.iter().map(|n| n.id).collect(),
            }
        }

        fn compare(&self, case: &CaesarCase, src: &Source) -> CaseReport {
            let mut report = CaseReport::default();
            self.stresses.compare(
                &self.net,
                &self.ours(),
                &CaesarOutput::default(),
                case,
                src,
                &mut report,
            );
            report
        }

        /// Calculated force and moment in plant axes (kN, kN m) from the "End force" rows.
        fn load(&self, case: &CaesarCase, src: &Source, node: usize) -> [[f64; 3]; 2] {
            let mut case = case.clone();
            case.forces = case
                .stresses
                .iter()
                .map(|s| CaesarElementForce {
                    from: s.from,
                    to: s.to,
                    force_n: [[0.0; 3]; 2],
                    moment_nm: [[0.0; 3]; 2],
                })
                .collect();
            let mut report = CaseReport::default();
            let out = CaesarOutput::default();
            self.actions
                .compare(&self.net, &self.ours(), &out, &case, src, &mut report);
            ["End force", "End moment"].map(|quantity| {
                let row = report
                    .rows
                    .iter()
                    .find(|r| r.node == node && r.quantity == quantity)
                    .unwrap();
                row.calculated.clone().try_into().unwrap()
            })
        }
    }

    fn hot() -> Source {
        Source::Ope("HOT".into())
    }
    fn sus() -> Source {
        Source::Sus("HOT".into())
    }

    /// Hand calculation from the independently transformed global actions, on a plain pipe
    /// end (unit indices): E12, N36 to N40, along -Y.
    #[test]
    fn plain_pipe_end_agrees_with_a_hand_calculation() {
        let s = Solved::new();
        let (od, wall) = (0.2191, 0.00818);
        let corrosion = s.net.stress_data.corrosion_allowance_m.unwrap();
        let props = |t: f64| {
            let d: f64 = od - 2.0 * t;
            let pi = std::f64::consts::PI;
            (
                pi / 4.0 * (od.powi(2) - d.powi(2)),
                pi / 32.0 * (od.powi(4) - d.powi(4)) / od,
                pi / 4.0 * d * d,
            )
        };
        let pressure = s.net.conditions[0].pressure_pa;
        let expected = |[f, m]: [[f64; 3]; 2], sustained: bool| {
            let t = if sustained { wall - corrosion } else { wall };
            let (area, z, bore) = props(t);
            // The node pulls the TO end along -Y in tension.
            let thrust = if sustained { pressure * bore } else { 0.0 };
            let axial = (-f[1] * 1000.0 + thrust).abs() / area;
            let bend = m[0].hypot(m[2]) * 1000.0 / z;
            (axial + bend).hypot(m[1] * 1000.0 / z) / 1e6
        };
        let close = |a: f64, b: f64| assert!((a - b).abs() <= 2e-3 * b.max(1.0), "{a} vs {b}");
        let reference = case("SUS", vec![stress(36, 40, [11.0, 12.0])]);
        for (kind, src, name) in [
            ("SUS", sus(), "End S_L"),
            ("EXP", diff(hot(), sus()), "End S_E"),
            ("EXP", diff(hot(), Source::Ope("WARM".into())), "End S_E"),
        ] {
            let mut c = reference.clone();
            c.kind = kind.into();
            let r = s.compare(&c, &src);
            assert_eq!(
                (r.rows.len(), r.unmatched.len()),
                (2, 0),
                "{:?}",
                r.unmatched
            );
            let row = r.rows.iter().find(|r| r.node == 40).unwrap();
            assert_eq!((row.quantity, row.to), (name, Some(36)));
            assert_eq!(row.reference, [12.0]);
            let load = s.load(&c, &src, 40);
            close(row.calculated[0], expected(load, kind == "SUS"));
            assert!(row.calculated[0] > 0.1);
        }
    }

    /// Each end keeps its own value whichever way the export draws the element, and the
    /// printed values never enter the calculated ones.
    #[test]
    fn printed_factors_stay_on_the_directed_end_and_do_not_change_recovery() {
        let s = Solved::new();
        for (kind, source) in [("EXP", diff(hot(), sus())), ("SUS", sus())] {
            let mut row = stress(40, 36, [20., 12.]);
            row.sif_in = [2., 3.];
            row.sif_out = [2., 3.];
            let r = s.compare(&case(kind, vec![row]), &source);
            let control = s.compare(&case(kind, vec![stress(36, 40, [12., 20.])]), &source);
            assert_eq!(r.end_factors.len(), 2);
            for f in &r.end_factors {
                let index = if f.node == 36 { 3. } else { 2. };
                assert_eq!(f.reported, [Some(index); 2]);
                assert_eq!(f.bending, [1.; 2]);
                assert_eq!((f.torsion, f.axial), (1., 1.));
                let at = |c: &CaseReport| {
                    c.rows
                        .iter()
                        .find(|x| x.node == f.node && x.to == Some(f.toward))
                        .unwrap()
                        .calculated[0]
                };
                assert_eq!(at(&r), at(&control));
                assert!(f.with_reported_bending_mpa.unwrap() > at(&r));
            }
        }
    }

    #[test]
    fn no_substitution_for_unavailable_or_unoriented_bending() {
        let s = Solved::new();
        for (kind, source) in [("EXP", diff(hot(), sus())), ("SUS", sus())] {
            let mut row = stress(36, 40, [10., 10.]);
            row.sif_in = [0., 2.];
            row.sif_out = [1., 1.];
            let r = s.compare(&case(kind, vec![row]), &source);
            assert_eq!(r.end_factors.len(), 2);
            assert!(r
                .end_factors
                .iter()
                .all(|x| x.with_reported_bending_mpa.is_none()));
            assert_eq!(
                r.end_factors
                    .iter()
                    .find(|f| f.node == 36)
                    .unwrap()
                    .reported,
                [None, Some(1.)]
            );
        }
    }

    #[test]
    fn ends_follow_their_node_and_ignore_the_reference() {
        let s = Solved::new();
        let src = diff(hot(), sus());
        let forward = s.compare(&case("EXP", vec![stress(36, 40, [1.0, 2.0])]), &src);
        let reversed = s.compare(&case("EXP", vec![stress(40, 36, [200.0, 100.0])]), &src);
        let at = |r: &CaseReport, node| {
            let row = r.rows.iter().find(|r| r.node == node).unwrap();
            (row.to, row.reference[0], row.calculated[0])
        };
        let (a, b) = (at(&forward, 36), at(&forward, 40));
        assert_eq!((a.0, b.0), (Some(40), Some(36)));
        assert_ne!(a.2, b.2);
        assert_eq!(at(&reversed, 36), (Some(40), 100.0, a.2));
        assert_eq!(at(&reversed, 40), (Some(36), 200.0, b.2));
        // Neither end can exceed the edge maximum of the solver diagnostic.
        assert!(a.2.max(b.2) <= s.range[&12]);
    }

    /// A run with a station that only the export has keeps its physical ends.
    #[test]
    fn unshared_station_does_not_supply_an_end() {
        let s = Solved::new();
        let rows = vec![stress(36, 900, [5.0, 99.0]), stress(900, 40, [98.0, 6.0])];
        let r = s.compare(&case("SUS", rows), &sus());
        let mut got: Vec<_> = r.rows.iter().map(|r| (r.node, r.reference[0])).collect();
        got.sort_by_key(|r| r.0);
        assert_eq!(got, [(36, 5.0), (40, 6.0)]);
    }

    #[test]
    fn unshared_loaded_station_withholds_both_stresses() {
        let s = Solved::new();
        let mut c = case(
            "SUS",
            vec![stress(36, 900, [1., 2.]), stress(900, 40, [3., 4.])],
        );
        c.forces = c
            .stresses
            .iter()
            .map(|e| CaesarElementForce {
                from: e.from,
                to: e.to,
                force_n: [[0.; 3]; 2],
                moment_nm: [[0.; 3]; 2],
            })
            .collect();
        c.forces[0].moment_nm[1][0] = 65.;
        let r = s.compare(&c, &sus());
        assert!(r.rows.is_empty());
        assert_eq!(r.unmatched.len(), 2);
        assert!(r.unmatched[0].contains("unbalanced"));
        c.forces[1].moment_nm[0][0] = -65.;
        assert_eq!(s.compare(&c, &sus()).rows.len(), 2);
    }

    #[test]
    fn ambiguous_or_missing_ends_are_reported() {
        let s = Solved::new();
        let twice = vec![stress(36, 40, [5.0, 6.0]), stress(36, 40, [5.0, 6.0])];
        let r = s.compare(&case("SUS", twice), &sus());
        assert!(r.rows.is_empty());
        assert_eq!(r.unmatched.len(), 2);
        assert!(r.unmatched[0].contains("more than one printed element end"));

        // N300 is a bend corner, with no member end on it.
        let r = s.compare(&case("SUS", vec![stress(28, 300, [5.0, 6.0])]), &sus());
        assert_eq!(r.rows.iter().map(|r| r.node).collect::<Vec<_>>(), [28]);
        assert_eq!(r.unmatched.len(), 1);
        assert!(r.unmatched[0].contains("N300") && r.unmatched[0].contains("no calculated"));

        // Components without a code stress are an incomplete record, not a zero.
        let mut row = stress(36, 40, [0.0, 6.0]);
        row.bending_pa[0] = 1.0;
        let r = s.compare(&case("SUS", vec![row]), &sus());
        assert_eq!((r.rows.len(), r.unmatched.len()), (1, 1));

        // A rigid prints neither stress nor SIF.
        let mut row = stress(36, 40, [0.0; 2]);
        (row.sif_in, row.sif_out) = ([0.0; 2], [0.0; 2]);
        let r = s.compare(&case("SUS", vec![row]), &sus());
        assert_eq!((r.rows.len(), r.unmatched.len(), r.notes.len()), (0, 0, 1));
        assert_eq!(r.unstressed_ends, [(36, 40), (40, 36)]);
    }

    /// Our second route from 36 to 40 branches at 901, a node the export lacks.
    #[test]
    fn a_parallel_route_through_an_unshared_branch_is_not_matched() {
        let s = Solved::with(|net| {
            let mut node = net.nodes.iter().find(|n| n.id == 36).unwrap().clone();
            let edge = net.edges.iter().find(|e| e.id == 12).unwrap().clone();
            for (id, x, y) in [(901, 1.0, -3.0), (902, 2.0, -3.0)] {
                node.id = id;
                node.position[0] += x;
                node.position[1] = y;
                net.nodes.push(node.clone());
                node.position[0] -= x;
            }
            for (id, from, to) in [(901, 36, 901), (902, 901, 40), (903, 901, 902)] {
                let mut e = edge.clone();
                (e.id, e.from, e.to) = (id, from, to);
                net.edges.push(e);
            }
        });
        let r = s.compare(&case("SUS", vec![stress(36, 40, [5.0, 6.0])]), &sus());
        assert!(r.rows.is_empty());
        assert_eq!(r.unmatched.len(), 2);
        assert!(r.unmatched.iter().all(|u| u.contains("no single route")));
    }

    #[test]
    fn nested_expansion_cancels_shared_installed_actions_before_stress() {
        let s = Solved::new();
        let c = case("EXP", vec![stress(36, 40, [4., 7.])]);
        let warm = || Source::Ope("WARM".into());
        let nested = diff(diff(hot(), sus()), diff(warm(), sus()));
        let expect = s.compare(&c, &diff(hot(), warm()));
        let got = s.compare(&c, &nested);
        assert_eq!(expect.rows.len(), 2);
        assert_eq!(got.rows.len(), 2);
        for (a, b) in got.rows.iter().zip(&expect.rows) {
            assert!(b.calculated[0] > 0.0);
            assert!((a.calculated[0] - b.calculated[0]).abs() < 1e-9);
        }
        let changed = Solved::with(|net| net.conditions[1].pressure_pa *= 2.0);
        let held = changed.compare(&c, &nested);
        assert!(held.rows.is_empty());
        assert_eq!(held.unmatched.len(), 2);
    }

    #[test]
    fn two_pressure_ranges_match_global_statics_at_each_end() {
        let s = Solved::with(|net| net.conditions[1].pressure_pa *= 2.0);
        let c = case("EXP", vec![stress(36, 40, [11., 33.])]);
        let source = || {
            diff(
                diff(hot(), sus()),
                diff(Source::Ope("WARM".into()), Source::Sus("WARM".into())),
            )
        };
        let got = s.compare(&c, &source());
        assert_eq!(got.rows.len(), 2, "{:?}", got.unmatched);
        let (d, t) = (0.2191_f64, 0.00818);
        let bore = d - 2. * t;
        let area = std::f64::consts::PI * (d * d - bore * bore) / 4.;
        let z = std::f64::consts::PI * (d.powi(4) - bore.powi(4)) / (32. * d);
        for row in &got.rows {
            let [f, m] = s.load(&c, &source(), row.node);
            let hand = (f[1].abs() / area + m[0].hypot(m[2]) / z).hypot(m[1] / z) / 1000.;
            assert!(
                hand > 0. && (row.calculated[0] - hand).abs() < 0.002 * hand.max(1.),
                "{} vs {hand}",
                row.calculated[0]
            );
        }
        let reversed = diff(
            diff(Source::Ope("WARM".into()), Source::Sus("WARM".into())),
            diff(hot(), sus()),
        );
        let other = s.compare(&c, &reversed);
        assert_eq!(other.rows.len(), 2);
        for (x, y) in got.rows.iter().zip(other.rows) {
            assert_eq!(x.calculated, y.calculated);
        }
    }

    #[test]
    fn heated_sus_uses_the_primary_end_loads_only_when_slots_are_complete() {
        let mut s = Solved::new();
        let mut c = case("SUS", vec![stress(36, 40, [5., 6.])]);
        c.definition = "W+T2+P1+H".into();
        assert!(!heated_primary(&s.net, &c));
        for name in ["OPE1", "OPE2"] {
            let slot = s.net.stress_data.cases.entry(name.into()).or_default();
            for edge in &s.net.edges {
                slot.edges.insert(
                    edge.id,
                    piping_ir::StressEdgeCase {
                        temperature_c: 100.,
                        pressure_pa: 1e6,
                        thermal_strain: None,
                    },
                );
            }
        }
        assert!(heated_primary(&s.net, &c));
        for rejected in [
            "W+T3+P1",
            "W+T2+P2+F1",
            "W+T2+P2+D1",
            "W+P1",
            "W+T2+P2+W",
            "W+T2+P2+H+H",
        ] {
            let mut other = c.clone();
            other.definition = rejected.into();
            assert!(!heated_primary(&s.net, &other));
        }
        let mut r = CaseReport {
            primary_sustained: true,
            ..Default::default()
        };
        s.stresses.compare(
            &s.net,
            &s.ours(),
            &CaesarOutput::default(),
            &c,
            &hot(),
            &mut r,
        );
        let end = r.rows.iter().find(|x| x.node == 40).unwrap();
        let [f, m] = s.load(&c, &hot(), 40);
        let od: f64 = 0.2191;
        let bore = od - 2. * (0.00818 - s.net.stress_data.corrosion_allowance_m.unwrap());
        let area = std::f64::consts::PI / 4. * (od * od - bore * bore);
        let z = std::f64::consts::PI / 32. * (od.powi(4) - bore.powi(4)) / od;
        let thrust = s.net.conditions[0].pressure_pa * std::f64::consts::PI / 4. * bore * bore;
        let expected = ((-f[1] * 1000. + thrust).abs() / area + m[0].hypot(m[2]) * 1000. / z)
            .hypot(m[1] * 1000. / z)
            / 1e6;
        assert!((end.calculated[0] - expected).abs() < 0.002 * expected.max(1.));
        let installed = s.compare(&c, &sus());
        assert!(
            (end.calculated[0]
                - installed
                    .rows
                    .iter()
                    .find(|x| x.node == 40)
                    .unwrap()
                    .calculated[0])
                .abs()
                > 0.1
        );
        assert!(r.notes[0].starts_with("Heated primary SUS"));
    }

    #[test]
    fn incompatible_states_are_withheld() {
        let rows = || vec![stress(36, 40, [5.0, 6.0])];
        let warm = || Source::Ope("WARM".into());
        let s = Solved::with(|net| net.conditions[1].pressure_pa *= 2.0);
        let r = s.compare(&case("EXP", rows()), &diff(hot(), warm()));
        assert!(r.rows.is_empty());
        assert!(r
            .unmatched
            .iter()
            .all(|u| u.contains("different pressures")));
        assert_eq!(r.unmatched.len(), 2);

        // An operating state is not the sustained one, nor a nested range a plain one.
        for (kind, src) in [
            ("SUS", hot()),
            ("EXP", diff(diff(hot(), sus()), warm())),
            ("EXP", diff(sus(), hot())),
        ] {
            let r = s.compare(&case(kind, rows()), &src);
            assert_eq!((r.rows.len(), r.notes.len()), (0, 1));
        }
        let r = s.compare(&case("OPE", rows()), &hot());
        assert!(r.rows.is_empty() && r.notes.is_empty());
    }
    #[test]
    fn bend_range_reports_both_pressure_factors_and_uses_the_same_envelope_in_reverse() {
        let mut s = Solved::with(|net| net.conditions[1].pressure_pa *= 2.0);
        let key = (12, 36);
        let c = case("EXP", vec![stress(36, 40, [7., 9.])]);
        let src = |reverse: bool| {
            let a = diff(hot(), sus());
            let b = diff(Source::Ope("WARM".into()), Source::Sus("WARM".into()));
            if reverse {
                diff(b, a)
            } else {
                diff(a, b)
            }
        };
        // Isolate recovery using a manufactured bending frame on an end
        // whose signed forces are also available in the global axes.
        let set = |s: &mut Solved, id: &str, bending: [f64; 2], plane: [f64; 2]| {
            let e = s
                .stresses
                .conditions
                .get_mut(id)
                .unwrap()
                .as_mut()
                .unwrap()
                .ends
                .get_mut(&key)
                .unwrap()
                .as_mut()
                .unwrap();
            e.sif.is_bend = true;
            e.sif.i_a = 1.;
            e.sif.i_in = bending[0];
            e.sif.i_out = bending[1];
            e.sif.in_plane = Some(plane);
        };
        set(&mut s, "HOT", [1.4, 1.2], [1., 0.]);
        set(&mut s, "WARM", [1.1, 1.6], [1., 0.]);
        let r = s.compare(&c, &src(false));
        let f = r.end_factors.iter().find(|f| f.node == 36).unwrap();
        assert_eq!(f.range_bending, Some([[1.4, 1.2], [1.1, 1.6]]));
        assert_eq!(f.bending, [1.4, 1.6]);
        let value = |r: &CaseReport| r.rows.iter().find(|x| x.node == 36).unwrap().calculated[0];
        assert_eq!(value(&r), value(&s.compare(&c, &src(true))));
        assert_eq!(
            value(&r),
            value(&s.compare(&case("EXP", vec![stress(36, 40, [3., 5.])]), &src(false)))
        );
        // Both factors set to the expected envelope should be identical.
        set(&mut s, "HOT", [1.4, 1.6], [1., 0.]);
        set(&mut s, "WARM", [1.4, 1.6], [1., 0.]);
        let both = s.compare(&c, &src(false));
        assert_eq!(value(&r), value(&both));
        assert!(both.end_factors.iter().all(|f| f.range_bending.is_none()));
        for plane in [[0., 1.], [0., 0.]] {
            set(&mut s, "WARM", [1.1, 1.6], plane);
            let got = s.compare(&c, &src(false));
            assert!(got.rows.iter().all(|x| x.node != 36));
            assert!(got
                .unmatched
                .iter()
                .any(|x| x.contains("different stress factors")));
        }
        set(&mut s, "WARM", [1.1, 1.6], [1., 0.]);
        s.stresses
            .conditions
            .get_mut("WARM")
            .unwrap()
            .as_mut()
            .unwrap()
            .sections
            .get_mut(&12)
            .unwrap()
            .wall_m *= 1.01;
        let got = s.compare(&c, &src(false));
        assert!(got
            .unmatched
            .iter()
            .any(|x| x.contains("different sections")));
    }

    /// E11, N35 to N36, is a 12.7 mm body on the same line as E12, N36 to N40.
    const NEXT: (f64, f64) = (0.3239, 0.00953);

    fn size_change(net: &mut PipingNetwork) {
        let section = serde_json::from_value(serde_json::json!({
            "odM": NEXT.0, "wallM": NEXT.1, "fluidDensityKgM3": 800.0
        }))
        .unwrap();
        net.stress_data.sections.insert(12, section);
    }

    fn factor(r: &CaseReport, node: usize, toward: usize) -> &FactorReport {
        r.end_factors
            .iter()
            .find(|f| (f.node, f.toward) == (node, toward))
            .unwrap_or_else(|| panic!("N{node}: {:?}", r.unmatched))
    }

    #[test]
    fn outlet_probe_uses_the_adjoining_section_and_thrust_at_fixed_actions() {
        let s = Solved::with(size_change);
        let corrosion = s.net.stress_data.corrosion_allowance_m.unwrap();
        let pressure = s.net.conditions[0].pressure_pa;
        let pi = std::f64::consts::PI;
        for (kind, src) in [
            ("SUS", sus()),
            ("EXP", diff(hot(), sus())),
            ("EXP", diff(hot(), Source::Ope("WARM".into()))),
        ] {
            let sustained = kind == "SUS";
            let c = case(
                kind,
                vec![stress(35, 36, [5., 6.]), stress(36, 40, [7., 8.])],
            );
            let r = s.compare(&c, &src);
            assert_eq!(
                (r.rows.len(), r.end_factors.len()),
                (4, 4),
                "{:?}",
                r.unmatched
            );
            let body = case(kind, vec![stress(35, 36, [5., 6.])]);
            let [f, m] = s.load(&body, &src, 36);
            let found = factor(&r, 36, 35);
            let hand = |(od, wall): (f64, f64)| {
                let bore = od - 2. * (wall - if sustained { corrosion } else { 0. });
                let area = pi / 4. * (od * od - bore * bore);
                let z = pi / 32. * (od.powi(4) - bore.powi(4)) / od;
                let thrust = if sustained {
                    pressure * pi / 4. * bore * bore
                } else {
                    0.
                };
                // N36 pulls the TO end of the body along -Y in tension.
                let axial = found.axial * (-f[1] * 1000. + thrust).abs() / area;
                let bend = found.bending[0] * m[0].hypot(m[2]) * 1000. / z;
                (axial + bend).hypot(found.torsion * m[1] * 1000. / z) / 1e6
            };
            let close = |a: f64, b: f64| assert!((a - b).abs() <= 2e-3 * b.max(1.), "{a} vs {b}");
            let probe = found.adjacent_section.as_ref().unwrap();
            close(probe.stress_mpa, hand(NEXT));
            // The compared value stays on the section of the body itself.
            let row = r
                .rows
                .iter()
                .find(|x| (x.node, x.to) == (36, Some(35)))
                .unwrap();
            close(row.calculated[0], hand((0.2191, 0.00818)));
            assert!((probe.stress_mpa - row.calculated[0]).abs() > 0.01);
            let json = serde_json::to_value(found).unwrap();
            assert_eq!(json["adjacentSection"]["toward"], 40);
            assert!(json["adjacentSection"]["stressMpa"].is_f64());
            // Neither the inlet, nor the long pipe, takes another section.
            for (node, toward) in [(35, 36), (36, 40), (40, 36)] {
                let other = factor(&r, node, toward);
                assert!(other.adjacent_section.is_none());
                assert!(serde_json::to_value(other)
                    .unwrap()
                    .get("adjacentSection")
                    .is_none());
            }
        }
    }

    #[test]
    fn outlet_probe_ignores_printed_values_and_printed_direction() {
        let s = Solved::with(size_change);
        let mut other = stress(36, 35, [900., 1.]);
        other.sif_in = [4., 5.];
        other.sif_out = [6., 7.];
        for (kind, src) in [("SUS", sus()), ("EXP", diff(hot(), sus()))] {
            let value = |row| {
                let r = s.compare(&case(kind, vec![row]), &src);
                factor(&r, 36, 35)
                    .adjacent_section
                    .as_ref()
                    .unwrap()
                    .stress_mpa
            };
            assert_eq!(value(stress(35, 36, [5., 6.])), value(other.clone()));
        }
    }

    #[test]
    fn outlet_probe_is_withheld_without_one_compatible_straight_pipe() {
        let changes: [(&str, fn(&mut PipingNetwork)); 7] = [
            ("constant section", |_| {}),
            ("branch at the outlet", |net| {
                size_change(net);
                let mut node = net.nodes.iter().find(|n| n.id == 36).unwrap().clone();
                node.id = 901;
                node.position[0] += 1.;
                net.nodes.push(node);
                let mut e = net.edges.iter().find(|e| e.id == 11).unwrap().clone();
                (e.id, e.from, e.to) = (901, 36, 901);
                net.edges.push(e);
            }),
            ("turn at the outlet", |net| {
                size_change(net);
                net.nodes.iter_mut().find(|n| n.id == 40).unwrap().position[0] += 1.;
            }),
            ("opposed input directions", |net| {
                size_change(net);
                let e = net.edges.iter_mut().find(|e| e.id == 12).unwrap();
                (e.from, e.to) = (e.to, e.from);
            }),
            ("explicit reducer", |net| {
                size_change(net);
                net.stress_data.cii_reducer_midpoints.push(36);
            }),
            ("rigid neighbour", |net| {
                size_change(net);
                let section = net.stress_data.sections.get_mut(&12).unwrap();
                section.rigid_mass_kg = Some(100.);
            }),
            ("long body", |net| {
                size_change(net);
                for n in net.nodes.iter_mut().filter(|n| [36, 40].contains(&n.id)) {
                    n.position[1] -= 1.;
                }
            }),
        ];
        for (name, change) in changes {
            let s = Solved::with(change);
            let c = case("SUS", vec![stress(35, 36, [5., 6.])]);
            let r = s.compare(&c, &sus());
            assert_eq!(r.end_factors.len(), 2, "{name}: {:?}", r.unmatched);
            assert!(
                r.end_factors.iter().all(|f| f.adjacent_section.is_none()),
                "{name}"
            );
        }
    }
}
