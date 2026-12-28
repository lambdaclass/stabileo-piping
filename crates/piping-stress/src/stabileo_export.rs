//! Support loads of a [`SupportLoadSheet`] written as Stabileo model code (`stabileo-model 1`),
//! placed in the structural model's coordinates and, when that model is given, attached to its
//! nodes and members.
//!
//! The original format review used Stabileo (`lambdaclass/stabileo` a0907d2,
//! `web/src/lib/model/`). Nothing was pasted into
//! a running Stabileo. What that code shows, and what this module does about it:
//!
//! - `code/format.ts` (`codeToModel`) reads `node id x y z`, `member id frame|truss nodeI nodeJ
//!   field=json...`, `case id type "name" field=json...` and `load type id field=json...`; `#`
//!   starts a comment. It refuses a load whose `nodeId` or `elementId` names a node or member
//!   the same text does not define (format.ts:411-417).
//! - A pasted fragment is placed by `insertFragment` (`edit/transformed-copy.ts`). Its ids are
//!   its own: a node that lands within the weld tolerance (0.1 mm by default,
//!   `weld-tolerance.ts`) of a model node becomes that node, any other gets a new id; cases are
//!   matched by type and name or added (`edit/fragment.ts:202-207`); loads get new ids. So the
//!   fragment needs no id offset. A fragment member whose two ends weld onto an existing
//!   member's ends is not added (`edit/copy-topology.ts:77-83`), and a load on it is dropped
//!   with it (`edit/transform-fields.ts:289-293`): a fragment cannot load an existing member.
//! - Applying model code (`code/apply.ts`) replaces what the code covers with the text, ids as
//!   written. The *merged model* is the structural model's own code with the support loads
//!   appended, so its loads name the model's nodes and members by their ids; new ids (cases,
//!   loads, loose nodes) are numbered after the highest in use.
//! - A point load on a member is `pointOnElement3d` with `elementId`, `a` (m from node I),
//!   `px py pz mx my mz` and `frame="global"` for global components (`store/model.svelte.ts:685`,
//!   `engine/member-point-loads.ts`); the solve cuts the member there for an axial force or a
//!   moment, so moments are carried, not approximated.

use std::collections::BTreeMap;

use piping_ir::{NodeId, Vec3};
use serde::{Deserialize, Serialize};

use crate::support_loads::{
    SheetCategory, SheetLoadCase, SupportLoadSheet, SUPPORT_LOAD_SHEET_SCHEMA,
};

/// Default distance (m) within which a support is attached to a structural node or member.
pub const DEFAULT_MATCH_TOLERANCE_M: f64 = 0.005;

/// Smallest load component written (kN, kN·m); below it a component is solver noise and is 0.
const STABILEO_ZERO: f64 = 1e-9;

/// Stabileo's `POINT_END_TOL` (`engine/member-point-loads.ts`): a point load closer than this to
/// a member end is a load on the end node.
const MEMBER_END_TOL_M: f64 = 1e-6;

/// Where the piping model sits in the structural model: `p' = Rz(θ)·(p − origin) + translation`
/// for points, `v' = Rz(θ)·v` for forces and moments. Rotation about the global Z axis (up in
/// both models), counter-clockwise seen from above.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct StabileoPlacement {
    /// Plant point (m) that is the pivot of the rotation; subtracted first.
    pub origin_m: Vec3,
    /// Rotation about global Z, degrees.
    pub rotation_z_deg: f64,
    /// Added last (m): where the pivot lands in the structural model (dx, dy, dz).
    pub translation_m: Vec3,
}

impl StabileoPlacement {
    pub fn is_identity(&self) -> bool {
        self.origin_m == [0.0; 3] && self.translation_m == [0.0; 3] && self.rotation_z_deg == 0.0
    }

    /// `(cos θ, sin θ)`, exact for multiples of 90° so that a quarter turn writes clean numbers.
    fn cos_sin(&self) -> (f64, f64) {
        let deg = self.rotation_z_deg.rem_euclid(360.0);
        if deg % 90.0 == 0.0 {
            match (deg / 90.0) as u32 {
                0 => (1.0, 0.0),
                1 => (0.0, 1.0),
                2 => (-1.0, 0.0),
                _ => (0.0, -1.0),
            }
        } else {
            let r = deg.to_radians();
            (r.cos(), r.sin())
        }
    }

    /// A force or moment vector in the structural model's axes.
    pub fn vector(&self, v: Vec3) -> Vec3 {
        let (c, s) = self.cos_sin();
        [c * v[0] - s * v[1], s * v[0] + c * v[1], v[2]]
    }

    /// A plant point in the structural model's coordinates.
    pub fn point(&self, p: Vec3) -> Vec3 {
        let o = self.origin_m;
        let r = self.vector([p[0] - o[0], p[1] - o[1], p[2] - o[2]]);
        let t = self.translation_m;
        [r[0] + t[0], r[1] + t[1], r[2] + t[2]]
    }

    /// `[Fx, Fy, Fz, Mx, My, Mz]` in the structural model's axes.
    pub fn load(&self, l: [f64; 6]) -> [f64; 6] {
        let f = self.vector([l[0], l[1], l[2]]);
        let m = self.vector([l[3], l[4], l[5]]);
        [f[0], f[1], f[2], m[0], m[1], m[2]]
    }
}

/// Options of [`stabileo_export`].
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct StabileoExportOptions {
    pub placement: StabileoPlacement,
    /// The structural model as Stabileo model code (`stabileo-model 1`, as its code panel shows
    /// it). With it, each support is attached to a node or a member of that model.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub structural_model: Option<String>,
    /// Attachment distance, m. Default [`DEFAULT_MATCH_TOLERANCE_M`] (5 mm).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tolerance_m: Option<f64>,
}

/// What a support was attached to in the structural model.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum StabileoTarget {
    /// No structural model was given: a node of its own, as before.
    Free,
    /// An existing node of the structural model.
    #[serde(rename_all = "camelCase")]
    Node { model_node_id: u64, distance_m: f64 },
    /// A point inside a frame member: the load is a point load on that member.
    #[serde(rename_all = "camelCase")]
    Member {
        member_id: u64,
        node_i: u64,
        node_j: u64,
        /// Distance from node I along the member axis, m (Stabileo's `a`).
        a_m: f64,
        length_m: f64,
        /// `a / length`.
        fraction: f64,
        /// Distance from the support point to the member axis, m.
        distance_m: f64,
    },
    /// Nothing within tolerance: a loose node carries the load.
    #[serde(rename_all = "camelCase")]
    Unmatched {
        /// Distance to the nearest node or member of the model, m (none if it has neither).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        nearest_m: Option<f64>,
    },
}

/// One support of the export.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StabileoSupportPlacement {
    pub node_id: NodeId,
    pub tag: String,
    pub support_type: String,
    /// Plant coordinates (the sheet's), m.
    pub plant_position_m: Vec3,
    /// The same point in the structural model's coordinates, m.
    pub position_m: Vec3,
    pub target: StabileoTarget,
}

/// Result of [`stabileo_export`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StabileoExport {
    /// Model code to paste into a Stabileo model (paste in place).
    pub fragment: String,
    /// The structural model's code with the loads appended, to apply in Stabileo's code panel.
    /// Only when a structural model was given.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub merged_model: Option<String>,
    pub placement: StabileoPlacement,
    pub tolerance_m: f64,
    pub supports: Vec<StabileoSupportPlacement>,
    pub notes: Vec<String>,
    pub warnings: Vec<String>,
}

// ─── Reading a structural model ──────────────────────────────────────────────────────────

/// A member of a structural model, as far as matching needs it.
#[derive(Debug, Clone, PartialEq)]
pub struct StabileoMember {
    pub id: u64,
    /// `frame` or `truss`.
    pub kind: String,
    pub node_i: u64,
    pub node_j: u64,
    /// Has an `arc` (curved member) or an `offset` (rigid end offsets): its axis is not the
    /// straight line between its nodes, so no support is attached along it.
    pub not_straight: bool,
}

/// The part of a Stabileo model code that the export reads.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct StabileoModel {
    pub nodes: BTreeMap<u64, Vec3>,
    pub members: Vec<StabileoMember>,
    pub max_case_id: u64,
    pub max_load_id: u64,
}

struct Token {
    text: String,
    key: Option<String>,
    value: Option<String>,
}

/// Split a line as `tokenize` in Stabileo's `code/format.ts` does: words, quoted strings,
/// balanced `[..]` / `{..}` and `name=value`; a token that starts with `#` ends the line.
fn tokenize(line: &str) -> Result<Vec<Token>, String> {
    let c: Vec<char> = line.chars().collect();
    let mut i = 0;
    let mut out = Vec::new();
    let read_value = |i: &mut usize| -> Option<String> {
        let start = *i;
        match c.get(*i) {
            Some('"') => {
                *i += 1;
                while *i < c.len() && c[*i] != '"' {
                    if c[*i] == '\\' {
                        *i += 1;
                    }
                    *i += 1;
                }
                if *i >= c.len() {
                    return None;
                }
                *i += 1;
                Some(c[start..*i].iter().collect())
            }
            Some('[') | Some('{') => {
                let mut depth = 0i32;
                while *i < c.len() {
                    let ch = c[*i];
                    if ch == '"' {
                        *i += 1;
                        while *i < c.len() && c[*i] != '"' {
                            if c[*i] == '\\' {
                                *i += 1;
                            }
                            *i += 1;
                        }
                    } else if ch == '[' || ch == '{' {
                        depth += 1;
                    } else if ch == ']' || ch == '}' {
                        depth -= 1;
                        if depth == 0 {
                            *i += 1;
                            return Some(c[start..*i].iter().collect());
                        }
                    }
                    *i += 1;
                }
                None
            }
            _ => {
                while *i < c.len() && !c[*i].is_whitespace() {
                    *i += 1;
                }
                Some(c[start..*i].iter().collect())
            }
        }
    };
    while i < c.len() {
        if c[i].is_whitespace() {
            i += 1;
            continue;
        }
        if c[i] == '#' {
            break;
        }
        // `name=` with name an identifier.
        let mut j = i;
        if c[j].is_ascii_alphabetic() || c[j] == '_' {
            while j < c.len() && (c[j].is_ascii_alphanumeric() || c[j] == '_') {
                j += 1;
            }
        }
        if j > i && j < c.len() && c[j] == '=' {
            let key: String = c[i..j].iter().collect();
            i = j + 1;
            match read_value(&mut i) {
                Some(v) if !v.is_empty() => out.push(Token {
                    text: format!("{key}={v}"),
                    key: Some(key),
                    value: Some(v),
                }),
                _ => return Err(format!("the value of \"{key}\" is not closed")),
            }
            continue;
        }
        match read_value(&mut i) {
            Some(v) => out.push(Token {
                text: v,
                key: None,
                value: None,
            }),
            None => return Err("a quoted string or a bracket is not closed".into()),
        }
    }
    Ok(out)
}

/// Read the nodes and members of a Stabileo model code (`stabileo-model 1`), and the highest
/// case and load ids in use. Other lines are not interpreted. A model declared in another frame
/// than the default (Z up, X right, right-handed) or in 2D mode is refused: its coordinates are
/// not the sheet's axes.
pub fn parse_stabileo_model(text: &str) -> Result<StabileoModel, String> {
    let mut m = StabileoModel::default();
    let mut header = false;
    let mut member_ids = std::collections::BTreeSet::new();
    let mut load_ids = std::collections::BTreeSet::new();
    let mut case_ids = std::collections::BTreeSet::new();
    let id_of = |t: Option<&String>, what: &str, ln: usize| -> Result<u64, String> {
        let v: f64 = t
            .and_then(|s| s.parse().ok())
            .ok_or_else(|| format!("line {ln}: the {what} id must be a number"))?;
        if v < 0.0 || v.fract() != 0.0 || !v.is_finite() {
            return Err(format!("line {ln}: the {what} id must be a whole number"));
        }
        Ok(v as u64)
    };
    let num = |t: Option<&String>, what: &str, ln: usize| -> Result<f64, String> {
        t.and_then(|s| s.parse::<f64>().ok())
            .filter(|v| v.is_finite())
            .ok_or_else(|| format!("line {ln}: {what} must be a number"))
    };
    for (idx, raw) in text.lines().enumerate() {
        let ln = idx + 1;
        let tokens = tokenize(raw).map_err(|e| format!("line {ln}: {e}"))?;
        let Some((kw, args)) = tokens.split_first() else {
            continue;
        };
        let pos: Vec<&String> = args
            .iter()
            .filter(|t| t.key.is_none())
            .map(|t| &t.text)
            .collect();
        let field = |k: &str| -> Option<&str> {
            args.iter()
                .find(|t| t.key.as_deref() == Some(k))
                .and_then(|t| t.value.as_deref())
        };
        match kw.text.as_str() {
            "stabileo-model" => {
                let v = num(pos.first().copied(), "the format version", ln)?;
                if v > 1.0 {
                    return Err(format!(
                        "line {ln}: this code is format {v}; this export reads up to 1"
                    ));
                }
                header = true;
            }
            "mode" => {
                if pos.first().map(|s| s.as_str()) == Some("2d") {
                    return Err(format!(
                        "line {ln}: a 2D model; the support loads are 3D, export a 3D model"
                    ));
                }
            }
            "frame" => {
                let up = field("up").unwrap_or("");
                let right = field("right").unwrap_or("");
                let hand = field("hand").unwrap_or("");
                if (up, right, hand) != ("\"+Z\"", "\"+X\"", "\"right\"") {
                    return Err(format!(
                        "line {ln}: the model code is written in another frame ({}); write it \
                         with the default axes (Z up, X right, right-handed), the sheet's",
                        raw.trim()
                    ));
                }
            }
            "node" => {
                let id = id_of(pos.first().copied(), "node", ln)?;
                let x = num(pos.get(1).copied(), "x", ln)?;
                let y = num(pos.get(2).copied(), "y", ln)?;
                let z = match pos.get(3) {
                    Some(t) => num(Some(t), "z", ln)?,
                    None => 0.0,
                };
                if m.nodes.insert(id, [x, y, z]).is_some() {
                    return Err(format!("line {ln}: node {id} is defined twice"));
                }
            }
            "member" => {
                let id = id_of(pos.first().copied(), "member", ln)?;
                let kind = pos.get(1).map(|s| s.as_str()).unwrap_or("");
                if kind != "frame" && kind != "truss" {
                    return Err(format!(
                        "line {ln}: a member is \"frame\" or \"truss\", not \"{kind}\""
                    ));
                }
                let node_i = id_of(pos.get(2).copied(), "node I", ln)?;
                let node_j = id_of(pos.get(3).copied(), "node J", ln)?;
                if !member_ids.insert(id) {
                    return Err(format!("line {ln}: member {id} is defined twice"));
                }
                let not_straight = field("arc").is_some_and(|v| v != "null")
                    || field("offset").is_some_and(|v| v != "null");
                m.members.push(StabileoMember {
                    id,
                    kind: kind.to_string(),
                    node_i,
                    node_j,
                    not_straight,
                });
            }
            "case" => {
                let id = id_of(pos.first().copied(), "case", ln)?;
                if !case_ids.insert(id) {
                    return Err(format!("line {ln}: case {id} is defined twice"));
                }
                m.max_case_id = m.max_case_id.max(id);
            }
            "load" => {
                let id = id_of(pos.get(1).copied(), "load", ln)?;
                if !load_ids.insert(id) {
                    return Err(format!("line {ln}: load {id} is defined twice"));
                }
                m.max_load_id = m.max_load_id.max(id);
            }
            _ => {}
        }
    }
    if !header {
        return Err(
            "the structural model must be Stabileo model code starting with \"stabileo-model 1\""
                .into(),
        );
    }
    for e in &m.members {
        for n in [e.node_i, e.node_j] {
            if !m.nodes.contains_key(&n) {
                return Err(format!(
                    "member {} names node {n}, which is not defined",
                    e.id
                ));
            }
        }
    }
    Ok(m)
}

// ─── Matching ────────────────────────────────────────────────────────────────────────────

fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn norm(a: Vec3) -> f64 {
    dot(a, a).sqrt()
}

/// Projection of `p` on the segment of member `e`: `(a, length, distance to the infinite axis,
/// distance to the clamped segment)`.
fn project(model: &StabileoModel, e: &StabileoMember, p: Vec3) -> Option<(f64, f64, f64, f64)> {
    let pi = model.nodes[&e.node_i];
    let pj = model.nodes[&e.node_j];
    let d = sub(pj, pi);
    let l = norm(d);
    if l < 1e-9 {
        return None;
    }
    let a = dot(sub(p, pi), d) / l;
    let foot = |s: f64| {
        [
            pi[0] + d[0] * s / l,
            pi[1] + d[1] * s / l,
            pi[2] + d[2] * s / l,
        ]
    };
    let axis = norm(sub(p, foot(a)));
    let clamped = norm(sub(p, foot(a.clamp(0.0, l))));
    Some((a, l, axis, clamped))
}

/// A shorter offset does not establish which of two possible seats carries the load.
/// Bound the list in the error even when the user entered a plant-sized tolerance.
fn ambiguous(kind: &str, ids: impl Iterator<Item = u64>, tol: f64) -> String {
    let mut candidates = ids.take(6).map(|id| id.to_string()).collect::<Vec<_>>();
    if candidates.len() == 6 {
        candidates[5] = "…".into();
    }
    format!(
        "ambiguous destination. Structural {kind} {} are within {} mm. Check the placement, tolerance or rack geometry.",
        candidates.join(", "),
        tol * 1000.0
    )
}

/// A node has priority over a straight frame member. Require a unique candidate
/// at that priority before producing either the fragment or the merged model.
fn match_point(model: &StabileoModel, p: Vec3, tol: f64) -> Result<(StabileoTarget, Vec<String>), String> {
    let mut warnings = Vec::new();
    let mut nearest: Option<f64> = None;
    let mut nodes = Vec::new();
    for (&id, &q) in &model.nodes {
        let d = norm(sub(p, q));
        nearest = Some(nearest.map_or(d, |n| n.min(d)));
        if d <= tol {
            nodes.push((id, d));
        }
    }
    if nodes.len() > 1 {
        return Err(ambiguous("nodes", nodes.iter().map(|n| n.0), tol));
    }
    if let Some(&(id, d)) = nodes.first() {
        if !model.members.iter().any(|e| e.node_i == id || e.node_j == id) {
            warnings.push(format!(
                "structural node {id} has no connected member in the supplied geometry. Check its restraints and load path"
            ));
        }
        return Ok((
            StabileoTarget::Node {
                model_node_id: id,
                distance_m: d,
            },
            warnings,
        ));
    }
    let mut hits: Vec<(f64, &StabileoMember, f64, f64)> = Vec::new();
    let mut skipped: Vec<u64> = Vec::new();
    for e in &model.members {
        let Some((a, l, axis, clamped)) = project(model, e, p) else {
            continue;
        };
        nearest = Some(nearest.map_or(clamped, |n: f64| n.min(clamped)));
        let inside = a > MEMBER_END_TOL_M && a < l - MEMBER_END_TOL_M;
        if !(inside && axis <= tol) {
            continue;
        }
        if e.kind != "frame" || e.not_straight {
            skipped.push(e.id);
            continue;
        }
        hits.push((axis, e, a, l));
    }
    hits.sort_by(|x, y| x.0.total_cmp(&y.0).then(x.1.id.cmp(&y.1.id)));
    if hits.len() > 1 {
        return Err(ambiguous("members", hits.iter().map(|h| h.1.id), tol));
    }
    if let Some(&(axis, e, a, l)) = hits.first() {
        return Ok((
            StabileoTarget::Member {
                member_id: e.id,
                node_i: e.node_i,
                node_j: e.node_j,
                a_m: a,
                length_m: l,
                fraction: a / l,
                distance_m: axis,
            },
            warnings,
        ));
    }
    if !skipped.is_empty() {
        warnings.push(format!(
            "lies on member(s) {} (truss, curved or with end offsets), which get no point load \
             from this export",
            skipped
                .iter()
                .map(u64::to_string)
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    Ok((StabileoTarget::Unmatched { nearest_m: nearest }, warnings))
}

// ─── Writing ─────────────────────────────────────────────────────────────────────────────

/// Shortest round-trip form; components below `STABILEO_ZERO` (solver noise) are written 0.
fn num(v: f64) -> String {
    if v.abs() < STABILEO_ZERO {
        "0".into()
    } else {
        format!("{v}")
    }
}

/// A coordinate rounded to the nanometre, so that a rotation leaves no `1e-16` tails.
fn coord(v: f64) -> String {
    let r = (v * 1e9).round() / 1e9;
    if r == 0.0 {
        "0".into()
    } else {
        format!("{r}")
    }
}

fn quoted(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_else(|_| "\"\"".into())
}

/// Stabileo load case type written for a sheet case.
fn stabileo_case_type(case: &SheetLoadCase) -> &'static str {
    match case.category {
        SheetCategory::OperatingDead | SheetCategory::EmptyDead => "D",
        SheetCategory::TestDead => "Dt",
        SheetCategory::OtherSustained => "So",
        SheetCategory::ThermalAnchor => "T",
        SheetCategory::Friction => "Ff",
        SheetCategory::Wind => "W",
        SheetCategory::Seismic => "E",
        SheetCategory::OtherOccasional => "Occ",
        SheetCategory::OperatingTotal | SheetCategory::SustainedTotal => "",
    }
}

/// `case` lines of the exported (non-reference) categories, numbered from `first_id`, with the
/// sheet column each one comes from.
fn case_lines(sheet: &SupportLoadSheet, first_id: u64) -> Vec<(usize, u64, String)> {
    sheet
        .cases
        .iter()
        .enumerate()
        .filter(|(_, c)| !c.reference)
        .enumerate()
        .map(|(n, (col, c))| {
            let id = first_id + n as u64;
            let alternatives = if matches!(
                c.category,
                SheetCategory::OperatingDead | SheetCategory::EmptyDead
            ) {
                " alternatives=\"piping-dead-load\""
            } else {
                ""
            };
            let line = format!(
                "case {id} {} {} category={}{alternatives}",
                stabileo_case_type(c),
                quoted(&format!("{}: {}", c.id, c.name)),
                quoted(c.action_category.as_deref().unwrap_or("other")),
            );
            (col, id, line)
        })
        .collect()
}

fn components(l: [f64; 6]) -> String {
    format!(
        "fx={} fy={} fz={} mx={} my={} mz={}",
        num(l[0]),
        num(l[1]),
        num(l[2]),
        num(l[3]),
        num(l[4]),
        num(l[5])
    )
}

fn placement_comment(p: &StabileoPlacement) -> Option<String> {
    if p.is_identity() {
        return None;
    }
    Some(format!(
        "# Placement: p' = Rz({} deg)*(p - ({}, {}, {})) + ({}, {}, {}) m; forces and moments turned by Rz.",
        p.rotation_z_deg,
        p.origin_m[0],
        p.origin_m[1],
        p.origin_m[2],
        p.translation_m[0],
        p.translation_m[1],
        p.translation_m[2]
    ))
}

fn describe(t: &StabileoTarget, tol: f64) -> String {
    match t {
        StabileoTarget::Free => String::new(),
        StabileoTarget::Node {
            model_node_id,
            distance_m,
        } => format!("model node {model_node_id} ({:.1} mm)", distance_m * 1e3),
        StabileoTarget::Member {
            member_id,
            a_m,
            fraction,
            distance_m,
            ..
        } => format!(
            "member {member_id} at a={} m ({:.4} of its length, {:.1} mm off its axis)",
            coord(*a_m),
            fraction,
            distance_m * 1e3
        ),
        StabileoTarget::Unmatched { nearest_m } => match nearest_m {
            Some(d) if *d <= tol => format!(
                "no eligible node or member within {:.1} mm (nearest geometry {:.1} mm)",
                tol * 1e3,
                d * 1e3
            ),
            Some(d) => format!(
                "no node or member within {:.1} mm (nearest {:.1} mm)",
                tol * 1e3,
                d * 1e3
            ),
            None => format!("no node or member within {:.1} mm", tol * 1e3),
        },
    }
}

/// The support loads of `sheet` as Stabileo model code, placed and (with a structural model)
/// attached to it. See the module documentation for the format and how ids are handled.
///
/// - `fragment`: one node per support (ids local to the fragment), one case per category and
///   `nodal3d` loads, to paste in place. A support attached to a model node is written at that
///   node's exact coordinates, so the paste welds it there. A support on a member is written on
///   the member's axis, but a pasted node does not split the member: it stays loose, and the
///   warnings say so.
/// - `merged_model` (with a structural model): that model's code with the cases and loads
///   appended, naming its nodes (`nodal3d`) and members (`pointOnElement3d`, global components,
///   moments included) by their ids. Unmatched supports get loose nodes there too.
pub fn stabileo_export(
    sheet: &SupportLoadSheet,
    options: &StabileoExportOptions,
) -> Result<StabileoExport, String> {
    if let Some(issue) = sheet.transfer_issue() {
        return Err(format!("Stabileo export unavailable. {issue}"));
    }
    let placement = options.placement.clone();
    for v in placement
        .origin_m
        .iter()
        .chain(placement.translation_m.iter())
        .chain(std::iter::once(&placement.rotation_z_deg))
    {
        if !v.is_finite() {
            return Err("the placement must be finite numbers".into());
        }
    }
    let tol = options.tolerance_m.unwrap_or(DEFAULT_MATCH_TOLERANCE_M);
    if !(tol.is_finite() && tol >= 0.0) {
        return Err("toleranceM must be a non-negative number".into());
    }
    let model = match options.structural_model.as_deref() {
        Some(text) if text.trim().is_empty() => {
            return Err("The structural model is empty. Load a model or clear the destination.".into());
        }
        Some(text) => Some(parse_stabileo_model(text)?),
        None => None,
    };

    let mut warnings = sheet.warnings.clone();
    let mut notes = Vec::new();
    let supports: Vec<StabileoSupportPlacement> = sheet
        .supports
        .iter()
        .map(|s| {
            let position = placement.point(s.position_m);
            let target = match &model {
                None => StabileoTarget::Free,
                Some(m) => {
                    let (t, w) = match_point(m, position, tol)
                        .map_err(|msg| format!("Support N{} ({}): {msg}", s.node_id, s.tag))?;
                    for w in w {
                        warnings.push(format!("Support {}: {w}.", s.tag));
                    }
                    t
                }
            };
            Ok(StabileoSupportPlacement {
                node_id: s.node_id,
                tag: s.tag.clone(),
                support_type: s.support_type.clone(),
                plant_position_m: s.position_m,
                position_m: position,
                target,
            })
        })
        .collect::<Result<_, String>>()?;
    if model.is_some() {
        for p in &supports {
            match &p.target {
                StabileoTarget::Unmatched { .. } => warnings.push(format!(
                    "Support {} at ({}, {}, {}) m: {}. Its load goes to a loose node that is \
                     connected to nothing; check the placement or the tolerance.",
                    p.tag,
                    coord(p.position_m[0]),
                    coord(p.position_m[1]),
                    coord(p.position_m[2]),
                    describe(&p.target, tol)
                )),
                StabileoTarget::Member { member_id, .. } => warnings.push(format!(
                    "Support {} lies inside member {member_id}: the merged model loads the \
                     member there; in the pasted fragment its node stays loose (a paste does not \
                     split members), so use the merged model or split member {member_id} at that \
                     node in Stabileo.",
                    p.tag
                )),
                _ => {}
            }
        }
        if supports.iter().any(|p| p.position_m != p.application_point(model.as_ref())) {
            notes.push("Attached loads include the moment of each force about its target (offset × force). Verify the physical seat and its ability to transmit that moment.".into());
        }
        notes.push(
            "Merged model: the structural model's code with the support load cases and loads \
             appended; apply it in Stabileo's code panel (it replaces what the code covers, so \
             start from the model's current code). New case, load and node ids start after the \
             highest in use."
                .into(),
        );
    }
    notes.push(
        "Fragment: ids are local; on paste Stabileo welds a node that lands within its weld \
         tolerance (0.1 mm by default) of a model node, gives the others new ids, matches cases \
         by type and name, and numbers the loads anew."
            .into(),
    );

    let fragment = write_fragment(sheet, &placement, &supports, model.as_ref(), tol);
    let merged_model = match (&model, options.structural_model.as_deref()) {
        (Some(m), Some(text)) => Some(write_merged(sheet, &placement, &supports, m, text, tol)),
        _ => None,
    };
    Ok(StabileoExport {
        fragment,
        merged_model,
        placement,
        tolerance_m: tol,
        supports,
        notes,
        warnings,
    })
}

fn header_lines(sheet: &SupportLoadSheet, placement: &StabileoPlacement) -> Vec<String> {
    let mut out = vec![
        format!("# Support loads from a piping stress analysis ({SUPPORT_LOAD_SHEET_SCHEMA})"),
        format!(
            "# Model {}, condition {}",
            quoted(&sheet.network_name),
            quoted(&sheet.condition_id)
        ),
        "# Global axes, Z up (Stabileo's default frame). Forces kN, moments kN*m.".into(),
        "# Loads the pipe exerts on each support.".into(),
    ];
    out.push("# Attached moments include offset x force from the pipe node to the target (pipe position minus target position). Do not add it twice.".into());
    // Quote the whole warning so a newline in an imported name cannot emit model code.
    out.extend(sheet.warnings.iter().map(|w| format!("# Pipe warning: {}", quoted(w))));
    out.extend(placement_comment(placement));
    if !sheet.superposable {
        out.push(
            "# One-way or friction supports: the categories are not strictly superposable.".into(),
        );
    }
    out
}

impl StabileoSupportPlacement {
    fn application_point(&self, model: Option<&StabileoModel>) -> Vec3 {
        match (&self.target, model) {
            (StabileoTarget::Node { model_node_id, .. }, Some(m)) => m.nodes[model_node_id],
            (StabileoTarget::Member { node_i, node_j, fraction, .. }, Some(m)) => {
                let (a, b) = (m.nodes[node_i], m.nodes[node_j]);
                std::array::from_fn(|i| a[i] + (b[i] - a[i]) * fraction)
            }
            _ => self.position_m,
        }
    }

    // Keep the resultant about any origin when moving a wrench from the pipe
    // centreline to a structural node or member axis. Both vectors are now in rack axes.
    fn at_target(&self, model: Option<&StabileoModel>, mut load: [f64; 6]) -> [f64; 6] {
        let [x, y, z] = sub(self.position_m, self.application_point(model));
        let [fx, fy, fz, ..] = load;
        load[3] += y * fz - z * fy;
        load[4] += z * fx - x * fz;
        load[5] += x * fy - y * fx;
        load
    }
}

fn write_fragment(
    sheet: &SupportLoadSheet,
    placement: &StabileoPlacement,
    supports: &[StabileoSupportPlacement],
    model: Option<&StabileoModel>,
    tol: f64,
) -> String {
    let mut out = vec!["stabileo-model 1".to_string()];
    out.extend(header_lines(sheet, placement));
    out.push(
        "# A pasted node that lands on an existing node is welded to it; elsewhere it is a new, loose node."
            .into(),
    );
    out.push(String::new());
    out.push("# Nodes: id x y z".into());
    for (i, (s, p)) in sheet.supports.iter().zip(supports).enumerate() {
        let at = p.application_point(model);
        // Model node coordinates are written as read, so that the weld distance is 0.
        let xyz = if matches!(p.target, StabileoTarget::Node { .. }) {
            format!("{} {} {}", at[0], at[1], at[2])
        } else {
            format!("{} {} {}", coord(at[0]), coord(at[1]), coord(at[2]))
        };
        let target = describe(&p.target, tol);
        let target = if target.is_empty() {
            String::new()
        } else if matches!(p.target, StabileoTarget::Member { .. }) {
            format!(" -> {target}; not connected when pasted")
        } else {
            format!(" -> {target}")
        };
        out.push(format!(
            "node {} {xyz} # {} {}{target}",
            i + 1,
            s.tag.replace('#', ""),
            s.support_type
        ));
    }
    out.push(String::new());
    out.push("# Load cases: id type name".into());
    let cases = case_lines(sheet, 1);
    out.extend(cases.iter().map(|(_, _, l)| l.clone()));
    out.push(String::new());
    out.push("# Loads: type id fields".into());
    let mut load_id = 0;
    for (col, case_id, _) in &cases {
        for (i, s) in sheet.supports.iter().enumerate() {
            let l = supports[i].at_target(model, placement.load(s.loads[*col]));
            if l.iter().all(|v| v.abs() < STABILEO_ZERO) {
                continue;
            }
            load_id += 1;
            out.push(format!(
                "load nodal3d {load_id} nodeId={} {} caseId={case_id}",
                i + 1,
                components(l)
            ));
        }
    }
    out.join("\n") + "\n"
}

fn write_merged(
    sheet: &SupportLoadSheet,
    placement: &StabileoPlacement,
    supports: &[StabileoSupportPlacement],
    model: &StabileoModel,
    text: &str,
    tol: f64,
) -> String {
    let mut out = vec![text.trim_end().to_string(), String::new()];
    out.push("# ── Support loads appended by stabileo-piping-v2 ──".into());
    out.extend(header_lines(sheet, placement));
    out.push(format!(
        "# Attached within {} mm: nodal3d on a model node, pointOnElement3d (global components) on a member.",
        tol * 1e3
    ));
    for p in supports {
        out.push(format!(
            "# {} {}: {}",
            p.tag.replace('#', ""),
            p.support_type,
            describe(&p.target, tol)
        ));
    }
    // Loose nodes for unmatched supports, after the highest node id.
    let mut next_node = model.nodes.keys().next_back().copied().unwrap_or(0);
    let mut loose: BTreeMap<usize, u64> = BTreeMap::new();
    let unmatched: Vec<(usize, &StabileoSupportPlacement)> = supports
        .iter()
        .enumerate()
        .filter(|(_, p)| matches!(p.target, StabileoTarget::Unmatched { .. }))
        .collect();
    if !unmatched.is_empty() {
        out.push(String::new());
        out.push("# Loose nodes: supports with no eligible node or member within tolerance".into());
        for (i, p) in unmatched {
            next_node += 1;
            loose.insert(i, next_node);
            out.push(format!(
                "node {next_node} {} {} {} # {} {}",
                coord(p.position_m[0]),
                coord(p.position_m[1]),
                coord(p.position_m[2]),
                p.tag.replace('#', ""),
                p.support_type
            ));
        }
    }
    out.push(String::new());
    out.push("# Support load cases".into());
    let cases = case_lines(sheet, model.max_case_id + 1);
    out.extend(cases.iter().map(|(_, _, l)| l.clone()));
    out.push(String::new());
    out.push("# Support loads".into());
    let mut load_id = model.max_load_id;
    for (col, case_id, _) in &cases {
        for (i, (s, p)) in sheet.supports.iter().zip(supports).enumerate() {
            let l = p.at_target(Some(model), placement.load(s.loads[*col]));
            if l.iter().all(|v| v.abs() < STABILEO_ZERO) {
                continue;
            }
            load_id += 1;
            let line = match &p.target {
                StabileoTarget::Member { member_id, a_m, .. } => format!(
                    "load pointOnElement3d {load_id} elementId={member_id} a={} frame=\"global\" \
                     px={} py={} pz={} mx={} my={} mz={} caseId={case_id}",
                    coord(*a_m),
                    num(l[0]),
                    num(l[1]),
                    num(l[2]),
                    num(l[3]),
                    num(l[4]),
                    num(l[5])
                ),
                StabileoTarget::Node { model_node_id, .. } => format!(
                    "load nodal3d {load_id} nodeId={model_node_id} {} caseId={case_id}",
                    components(l)
                ),
                _ => format!(
                    "load nodal3d {load_id} nodeId={} {} caseId={case_id}",
                    loose[&i],
                    components(l)
                ),
            };
            out.push(line);
        }
    }
    out.join("\n") + "\n"
}

/// The sheet as a Stabileo fragment with no structural model: one node per support at its plant
/// coordinates minus `origin_m`. Kept for callers of the first export; [`stabileo_export`] is
/// the full form.
pub fn stabileo_fragment(sheet: &SupportLoadSheet, origin_m: Option<Vec3>) -> String {
    let options = StabileoExportOptions {
        placement: StabileoPlacement {
            origin_m: origin_m.unwrap_or([0.0; 3]),
            ..StabileoPlacement::default()
        },
        ..StabileoExportOptions::default()
    };
    stabileo_export(sheet, &options)
        .map(|e| e.fragment)
        .unwrap_or_default()
}

/// Drawing data for the optional reference layer. The same parser as load placement
/// validates the frame and endpoints. Undefined profiles stay as axes in the viewer.
pub fn structural_preview(text: &str) -> Result<serde_json::Value, String> {
    let model = parse_stabileo_model(text)?;
    let mut sections = BTreeMap::new();
    let mut materials = BTreeMap::new();
    let mut members = Vec::new();
    let mut skipped = 0;
    let mut parsed = model.members.iter();
    for line in text.lines() {
        let Some(keyword @ ("section" | "member" | "material")) = line.split_whitespace().next()
        else {
            continue;
        };
        let tokens = tokenize(line)?;
        let fields = |keys: &[&str]| {
            let mut data = serde_json::Map::new();
            for t in &tokens {
                if let (Some(k), Some(v)) = (&t.key, &t.value) {
                    if keys.contains(&k.as_str()) {
                        data.insert(k.clone(), serde_json::from_str(v).unwrap_or_default());
                    }
                }
            }
            serde_json::Value::Object(data)
        };
        if keyword == "section" || keyword == "material" {
            let Some(id) = tokens
                .iter()
                .skip(1)
                .find(|t| t.key.is_none())
                .and_then(|t| t.text.parse::<u64>().ok())
            else {
                continue;
            };
            if keyword == "material" {
                materials.insert(id, fields(&["name", "gradeId"]));
                continue;
            }
            let section = fields(&["name", "shape", "h", "b", "tw", "tf", "t", "rotation"]);
            if sections.insert(id, section).is_some() {
                return Err(format!("section {id} is defined twice"));
            }
        } else {
            let member = parsed.next().ok_or("inconsistent member list")?;
            let attrs = fields(&[
                "sectionId",
                "materialId",
                "rollAngle",
                "localYx",
                "localYy",
                "localYz",
                "variableSection",
            ]);
            let start = model.nodes[&member.node_i];
            let end = model.nodes[&member.node_j];
            if member.not_straight || start == end {
                skipped += 1;
                continue;
            }
            members.push(
                serde_json::json!({"id": member.id, "nodeI": member.node_i, "nodeJ": member.node_j, "start": start, "end": end, "attrs": attrs}),
            );
        }
    }
    Ok(
        serde_json::json!({"members": members, "sections": sections, "materials": materials, "skipped": skipped}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokenizer_reads_fields_quotes_and_comments() {
        let t =
            tokenize(r#"case 3 D "Dead # load" category="permanent" x=[1, "a b"] # note"#).unwrap();
        let texts: Vec<&str> = t.iter().map(|t| t.text.as_str()).collect();
        assert_eq!(
            texts,
            vec![
                "case",
                "3",
                "D",
                "\"Dead # load\"",
                "category=\"permanent\"",
                "x=[1, \"a b\"]"
            ]
        );
        assert!(tokenize("name \"open").is_err());
    }

    #[test]
    fn a_non_default_frame_or_2d_model_is_refused() {
        let frame = "stabileo-model 1\nframe up=\"+Y\" right=\"+X\" hand=\"right\"\nnode 1 0 0 0\n";
        assert!(parse_stabileo_model(frame)
            .unwrap_err()
            .contains("another frame"));
        let ok = "stabileo-model 1\nframe up=\"+Z\" right=\"+X\" hand=\"right\"\nnode 1 0 0 0\n";
        assert!(parse_stabileo_model(ok).is_ok());
        assert!(parse_stabileo_model("stabileo-model 1\nmode 2d\n").is_err());
        assert!(parse_stabileo_model("node 1 0 0 0\n").is_err());
    }
}
