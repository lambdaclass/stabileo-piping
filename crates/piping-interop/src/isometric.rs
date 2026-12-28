//! Annotated ISO A3 engineering isometric SVG renderer.
//!
//! Ported from Stabileo Piping v1 (`isometric.ts` + `isometric-layout.ts`), providing:
//! - True 30° isometric projection (`x_iso = (x - y) cos 30°`, `y_iso = -((x + y)/2 + z)`)
//! - Axis crowd-warping and auto-fit scaling to an ISO A3 (`1189 × 841`) drawing frame
//! - Spatial-grid convex quadrilateral collision avoidance ([`Taken`]) for all callouts and dimensions
//! - Straight pipe runs, quadratic Bézier elbow fillets, reducers, flow arrows, valves, and pumps
//! - Structural support symbols (`Anchor`, `Rest`, `Guide`, `LineStop`, `Spring`, `Flexible`)
//! - Center-to-center length dimensions, pipe size callouts, key `EL +X.XX m` elevations, and node bubbles
//! - ASME B31.3 6-band stress ratio color coding, legend, worst-ratio flags, North arrow, Z-up triad,
//!   and bottom-right engineering title block

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::f64::consts::PI;
use std::fmt::Write as _;

use piping_ir::{EdgeId, EdgeKind, NodeId, PipingEdge, PipingNetwork, SupportKind, Vec3};
use serde::{Deserialize, Serialize};

use crate::{add3, dot3, mul3, norm3, sub3};

/// 2D point on the SVG sheet `[x, y]` (mm, Y growing downward).
pub type P2 = [f64; 2];

/// Convex quadrilateral on the SVG sheet, 4 corners in cyclic order.
pub type Shape = [P2; 4];

/// ISO A3 landscape sheet width (mm).
pub const SHEET_WIDTH: f64 = 1189.0;
/// ISO A3 landscape sheet height (mm).
pub const SHEET_HEIGHT: f64 = 841.0;

const COS30: f64 = 0.866_025_403_784_438_6; // cos(30°) = sqrt(3)/2
const MARGIN: f64 = 24.0;
const BAND: f64 = 200.0;
const LABEL_ROOM: f64 = 70.0;
const MIN_GAP: f64 = 0.08;
const CELL_SIZE: f64 = 40.0;
const OUT_OF_BOUNDS_PENALTY: usize = 1_000_000;

const PIPE_GREY: &str = "#555555";
const INK: &str = "#111111";

/// ASME B31.3 6-band utilization color palette: `(upper_limit, hex_color, legend_label)`.
pub const B313_COLOR_BANDS: [(f64, &str, &str); 6] = [
    (0.25, "#0284c7", "0.00 - 0.25"),
    (0.50, "#16a34a", "0.25 - 0.50"),
    (0.75, "#eab308", "0.50 - 0.75"),
    (0.90, "#ea580c", "0.75 - 0.90"),
    (1.00, "#dc2626", "0.90 - 1.00"),
    (f64::INFINITY, "#c026d3", "> 1.00 OVER"),
];

/// Options controlling isometric sheet metadata, stress ratio overlays, and SVG embedding.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct IsometricSheetOptions {
    pub title: String,
    pub project: String,
    pub client: String,
    pub drawing_number: String,
    pub revision: String,
    pub date: String,
    pub designer: String,
    #[serde(default, deserialize_with = "piping_ir::model::deserialize_id_map")]
    pub edge_ratios: BTreeMap<EdgeId, f64>,
    #[serde(default, deserialize_with = "piping_ir::model::deserialize_id_map")]
    pub node_ratios: BTreeMap<NodeId, f64>,
    #[serde(default)]
    pub embed: bool,
}

impl Default for IsometricSheetOptions {
    fn default() -> Self {
        Self {
            title: "PIPING STRESS ISOMETRIC".to_string(),
            project: String::new(),
            client: "—".to_string(),
            drawing_number: "ISO-001".to_string(),
            revision: "0".to_string(),
            date: "—".to_string(),
            designer: "—".to_string(),
            edge_ratios: BTreeMap::new(),
            node_ratios: BTreeMap::new(),
            embed: false,
        }
    }
}

// ---------------------------------------------------------------------------
// 2D layout & collision-avoidance geometry (`isometric-layout.ts` port)
// ---------------------------------------------------------------------------

/// Axis-aligned rectangle `(x0, y0) .. (x1, y1)` as a 4-corner [`Shape`].
pub fn rect(x0: f64, y0: f64, x1: f64, y1: f64) -> Shape {
    let (lx, hx) = if x0 <= x1 { (x0, x1) } else { (x1, x0) };
    let (ly, hy) = if y0 <= y1 { (y0, y1) } else { (y1, y0) };
    [[lx, ly], [hx, ly], [hx, hy], [lx, hy]]
}

/// Flips `dir` if needed so text written along `dir` stays upright on the sheet.
pub fn upright(dir: P2) -> P2 {
    if dir[0] < -1e-9 || (dir[0].abs() <= 1e-9 && dir[1] < 0.0) {
        [-dir[0], -dir[1]]
    } else {
        dir
    }
}

/// Oriented bounding box of text of width `w` and height `h` along `dir` with baseline centered at `at`.
pub fn text_shape(at: P2, dir: P2, w: f64, h: f64) -> Shape {
    let u = upright(dir);
    let v: P2 = [-u[1], u[0]];
    let c: P2 = [at[0] - v[0] * h * 0.35, at[1] - v[1] * h * 0.35];
    let corner = |a: f64, b: f64| -> P2 {
        [
            c[0] + u[0] * a * w * 0.5 + v[0] * b * h * 0.5,
            c[1] + u[1] * a * w * 0.5 + v[1] * b * h * 0.5,
        ]
    };
    [
        corner(-1.0, -1.0),
        corner(1.0, -1.0),
        corner(1.0, 1.0),
        corner(-1.0, 1.0),
    ]
}

/// Axis-aligned bounding box `[min_x, min_y, max_x, max_y]` of a [`Shape`].
pub fn bounds(s: &Shape) -> [f64; 4] {
    let mut min_x = s[0][0];
    let mut min_y = s[0][1];
    let mut max_x = s[0][0];
    let mut max_y = s[0][1];
    for p in s.iter().skip(1) {
        min_x = min_x.min(p[0]);
        min_y = min_y.min(p[1]);
        max_x = max_x.max(p[0]);
        max_y = max_y.max(p[1]);
    }
    [min_x, min_y, max_x, max_y]
}

fn separated(a: &Shape, b: &Shape) -> bool {
    for poly in [a, b] {
        for i in 0..4 {
            let p = poly[i];
            let q = poly[(i + 1) % 4];
            let n: P2 = [q[1] - p[1], p[0] - q[0]];
            if n[0].abs() < 1e-12 && n[1].abs() < 1e-12 {
                continue;
            }
            let mut min_a = f64::INFINITY;
            let mut max_a = f64::NEG_INFINITY;
            for c in a {
                let proj = c[0] * n[0] + c[1] * n[1];
                min_a = min_a.min(proj);
                max_a = max_a.max(proj);
            }
            let mut min_b = f64::INFINITY;
            let mut max_b = f64::NEG_INFINITY;
            for c in b {
                let proj = c[0] * n[0] + c[1] * n[1];
                min_b = min_b.min(proj);
                max_b = max_b.max(proj);
            }
            if max_a <= min_b || max_b <= min_a {
                return true;
            }
        }
    }
    false
}

/// Separating-axis overlap test for two convex quadrilaterals.
pub fn shapes_overlap(a: &Shape, b: &Shape) -> bool {
    let ba = bounds(a);
    let bb = bounds(b);
    if !(ba[0] < bb[2] && bb[0] < ba[2] && ba[1] < bb[3] && bb[1] < ba[3]) {
        return false;
    }
    !separated(a, b)
}

/// Spatial-grid index of occupied shapes on the drawing sheet for collision-avoiding label placement.
#[derive(Debug, Clone)]
pub struct Taken {
    area: [f64; 4],
    shapes: Vec<Shape>,
    cells: HashMap<(i32, i32), Vec<usize>>,
}

impl Taken {
    pub fn new(area: [f64; 4]) -> Self {
        Self {
            area,
            shapes: Vec::new(),
            cells: HashMap::new(),
        }
    }

    fn cell_range(s: &Shape) -> (i32, i32, i32, i32) {
        let [x0, y0, x1, y1] = bounds(s);
        (
            (x0 / CELL_SIZE).floor() as i32,
            (x1 / CELL_SIZE).floor() as i32,
            (y0 / CELL_SIZE).floor() as i32,
            (y1 / CELL_SIZE).floor() as i32,
        )
    }

    /// Record `s` as occupied on the sheet.
    pub fn add(&mut self, s: Shape) {
        let idx = self.shapes.len();
        let (ix0, ix1, iy0, iy1) = Self::cell_range(&s);
        self.shapes.push(s);
        for ix in ix0..=ix1 {
            for iy in iy0..=iy1 {
                self.cells.entry((ix, iy)).or_default().push(idx);
            }
        }
    }

    /// Count how many existing shapes `s` overlaps (adding `OUT_OF_BOUNDS_PENALTY` if outside `area`).
    pub fn hits(&self, s: &Shape, limit: usize) -> usize {
        let [x0, y0, x1, y1] = bounds(s);
        let oob = if x0 < self.area[0]
            || y0 < self.area[1]
            || x1 > self.area[2]
            || y1 > self.area[3]
        {
            OUT_OF_BOUNDS_PENALTY
        } else {
            0
        };
        if oob >= limit {
            return oob;
        }

        let (ix0, ix1, iy0, iy1) = Self::cell_range(s);
        let mut seen = HashSet::new();
        for ix in ix0..=ix1 {
            for iy in iy0..=iy1 {
                if let Some(bucket) = self.cells.get(&(ix, iy)) {
                    for &id in bucket {
                        if seen.contains(&id) || !shapes_overlap(&self.shapes[id], s) {
                            continue;
                        }
                        seen.insert(id);
                        if oob + seen.len() >= limit {
                            return oob + seen.len();
                        }
                    }
                }
            }
        }
        oob + seen.len()
    }

    /// Pick the first candidate shape with zero collisions and mark it occupied, or `None`.
    pub fn free(&mut self, candidates: &[Shape]) -> Option<usize> {
        let pos = candidates.iter().position(|s| self.hits(s, 1) == 0)?;
        self.add(candidates[pos]);
        Some(pos)
    }

    /// Pick the first candidate with zero collisions, or the candidate with minimum collisions,
    /// mark it occupied, and return its index.
    pub fn choose(&mut self, candidates: &[Shape]) -> usize {
        let mut best = 0usize;
        let mut best_hits = usize::MAX;
        for (i, cand) in candidates.iter().enumerate() {
            let h = self.hits(cand, best_hits);
            if h < best_hits {
                best = i;
                best_hits = h;
            }
            if h == 0 {
                break;
            }
        }
        if let Some(&picked) = candidates.get(best) {
            self.add(picked);
        }
        best
    }
}

// ---------------------------------------------------------------------------
// Projection, color mapping & formatting helpers
// ---------------------------------------------------------------------------

/// True 30° isometric projection (`X` down-right at 30°, `Y`/North up-left at 30°, `Z` straight up).
pub fn iso_project(p: Vec3) -> P2 {
    [(p[0] - p[1]) * COS30, -((p[0] + p[1]) * 0.5 + p[2])]
}

/// Map an optional ASME B31.3 utilization ratio to its 6-band stroke color (or neutral pipe grey).
pub fn ratio_color(ratio: Option<f64>) -> &'static str {
    let Some(r) = ratio.filter(|v| v.is_finite()) else {
        return PIPE_GREY;
    };
    let clamped = r.max(0.0);
    for &(upper, color, _) in &B313_COLOR_BANDS {
        if clamped <= upper {
            return color;
        }
    }
    B313_COLOR_BANDS[5].1
}

/// Format an elevation in meters as `EL +X.XX m` / `EL -X.XX m`.
pub fn format_elevation_m(z_m: f64) -> String {
    let clean = if z_m.abs() < 5e-4 { 0.0 } else { z_m };
    if clean < 0.0 {
        format!("EL -{:.2} m", clean.abs())
    } else {
        format!("EL +{:.2} m", clean)
    }
}

fn fmt(v: f64) -> String {
    let r = (v * 10.0).round() / 10.0;
    let clean = if r.abs() < 1e-6 { 0.0 } else { r };
    if (clean - clean.round()).abs() < 1e-6 {
        format!("{}", clean.round() as i64)
    } else {
        format!("{:.1}", clean)
    }
}

fn esc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

fn text_width(text: &str, font_size: f64) -> f64 {
    text.chars().count() as f64 * font_size * 0.58
}

fn unit3(v: Vec3) -> Vec3 {
    let n = norm3(v);
    if n < 1e-12 {
        [1.0, 0.0, 0.0]
    } else {
        mul3(v, 1.0 / n)
    }
}

fn band(a: P2, b: P2, half: f64) -> Shape {
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let l = dx.hypot(dy).max(1.0);
    let nx = (-dy / l) * half;
    let ny = (dx / l) * half;
    [
        [a[0] + nx, a[1] + ny],
        [b[0] + nx, b[1] + ny],
        [b[0] - nx, b[1] - ny],
        [a[0] - nx, a[1] - ny],
    ]
}

fn place_label(taken: &mut Taken, pt: P2, w: f64, h: f64) -> P2 {
    let [x, y] = pt;
    let mut spots: Vec<P2> = Vec::with_capacity(36);
    for k in [1.0, 1.8, 2.8, 4.0, 5.5, 7.5] {
        spots.push([x + 12.0 * k, y + 8.0 * k]);
        spots.push([x + 12.0 * k, y - h - 8.0 * k]);
        spots.push([x - w - 12.0 * k, y + 8.0 * k]);
        spots.push([x - w - 12.0 * k, y - h - 8.0 * k]);
        spots.push([x - 0.5 * w, y + 12.0 * k]);
        spots.push([x - 0.5 * w, y - h - 12.0 * k]);
    }
    let shapes: Vec<Shape> = spots
        .iter()
        .map(|&[sx, sy]| rect(sx, sy, sx + w, sy + h))
        .collect();
    let idx = taken.choose(&shapes);
    spots[idx]
}

fn leader(anchor: P2, box_origin: P2, w: f64, h: f64) -> String {
    let ex = anchor[0].clamp(box_origin[0], box_origin[0] + w);
    let ey = anchor[1].clamp(box_origin[1], box_origin[1] + h);
    if (ex - anchor[0]).hypot(ey - anchor[1]) < 22.0 {
        String::new()
    } else {
        format!(
            r##"<path d="M{} {}L{} {}" stroke="#777777" stroke-width="0.7" fill="none"/>"##,
            fmt(anchor[0]),
            fmt(anchor[1]),
            fmt(ex),
            fmt(ey)
        )
    }
}

fn along_text(text: &str, at: P2, dir: P2, cls: &str, size: f64, fill: &str) -> String {
    let u = upright(dir);
    let deg = u[1].atan2(u[0]).to_degrees();
    format!(
        r#"<text class="{}" x="{}" y="{}" font-size="{}" fill="{}" text-anchor="middle" transform="rotate({} {} {})">{}</text>"#,
        cls,
        fmt(at[0]),
        fmt(at[1]),
        fmt(size),
        fill,
        fmt(deg),
        fmt(at[0]),
        fmt(at[1]),
        esc(text)
    )
}

/// Stretch crowded coordinate gaps along each principal axis so short fittings remain legible
/// while preserving axis-aligned runs and closed loops.
fn drawn_positions(raw_pos: &BTreeMap<NodeId, Vec3>) -> BTreeMap<NodeId, Vec3> {
    if raw_pos.len() <= 1 {
        return raw_pos.clone();
    }
    let mut span = 0.0_f64;
    for axis in 0..3 {
        let min_v = raw_pos
            .values()
            .map(|p| p[axis])
            .fold(f64::INFINITY, f64::min);
        let max_v = raw_pos
            .values()
            .map(|p| p[axis])
            .fold(f64::NEG_INFINITY, f64::max);
        span = span.max(max_v - min_v);
    }
    if span <= 1e-6 {
        return raw_pos.clone();
    }

    let mut maps: [Vec<(f64, f64)>; 3] = [Vec::new(), Vec::new(), Vec::new()];
    for axis in 0..3 {
        let mut coords: Vec<f64> = raw_pos.values().map(|p| p[axis]).collect();
        coords.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let mut table: Vec<(f64, f64)> = Vec::new();
        for v in coords {
            match table.last() {
                None => table.push((v, v)),
                Some(&(prev_raw, prev_warped)) => {
                    if v - prev_raw > 1e-6 {
                        let step = (v - prev_raw).max(MIN_GAP * span);
                        table.push((v, prev_warped + step));
                    }
                }
            }
        }
        maps[axis] = table;
    }

    let lookup = |table: &[(f64, f64)], v: f64| -> f64 {
        table
            .iter()
            .min_by(|a, b| {
                (a.0 - v)
                    .abs()
                    .partial_cmp(&(b.0 - v).abs())
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .map(|x| x.1)
            .unwrap_or(v)
    };

    raw_pos
        .iter()
        .map(|(&id, &p)| {
            (
                id,
                [
                    lookup(&maps[0], p[0]),
                    lookup(&maps[1], p[1]),
                    lookup(&maps[2], p[2]),
                ],
            )
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Engineering symbols (Supports, Valves, Pumps, Reducers, Frame, Legends)
// ---------------------------------------------------------------------------

fn support_label_and_detail(support: &SupportKind) -> Option<(&'static str, String, &'static str)> {
    match support {
        SupportKind::Free => None,
        SupportKind::Anchor => Some(("Anchor", String::new(), "anchor")),
        SupportKind::Rest { friction } => {
            let det = if *friction > 0.0 {
                format!("μ = {:.2}", friction)
            } else {
                String::new()
            };
            Some(("Rest", det, "rest"))
        }
        SupportKind::Guide {
            clearance_m,
            friction,
        } => {
            let mut parts = Vec::new();
            if *friction > 0.0 {
                parts.push(format!("μ = {:.2}", friction));
            }
            if *clearance_m > 0.0 {
                parts.push(format!("gap {:.1} mm", clearance_m * 1000.0));
            }
            Some(("Guide", parts.join(" · "), "guide"))
        }
        SupportKind::LineStop {
            clearance_m,
            friction,
        } => {
            let mut parts = Vec::new();
            if *friction > 0.0 {
                parts.push(format!("μ = {:.2}", friction));
            }
            if *clearance_m > 0.0 {
                parts.push(format!("gap {:.1} mm", clearance_m * 1000.0));
            }
            Some(("Line Stop", parts.join(" · "), "lineStop"))
        }
        SupportKind::Spring { rate_kn_m, .. } => Some((
            "Spring Hanger",
            format!("k = {:.1} kN/m", rate_kn_m),
            "spring",
        )),
        SupportKind::Flexible { k_trans_kn_m, .. } => Some((
            "Flexible",
            format!(
                "k = {:.0}/{:.0}/{:.0} kN/m",
                k_trans_kn_m[0], k_trans_kn_m[1], k_trans_kn_m[2]
            ),
            "flexible",
        )),
    }
}

fn support_symbol(support: &SupportKind, pt: P2, along: P2) -> String {
    let [x, y] = pt;
    let s = format!(r#"stroke="{}" stroke-width="1.6" fill="none""#, INK);
    match support {
        SupportKind::Free => String::new(),
        SupportKind::Anchor => format!(
            r#"<g class="iso-sup-anchor"><rect x="{}" y="{}" width="18" height="18" {}/><path d="M{} {}L{} {}M{} {}L{} {}" {}/></g>"#,
            fmt(x - 9.0),
            fmt(y - 9.0),
            s,
            fmt(x - 9.0),
            fmt(y - 9.0),
            fmt(x + 9.0),
            fmt(y + 9.0),
            fmt(x + 9.0),
            fmt(y - 9.0),
            fmt(x - 9.0),
            fmt(y + 9.0),
            s
        ),
        SupportKind::Rest { .. } => format!(
            r#"<g class="iso-sup-rest"><path d="M{} {}L{} {}L{} {}Z" {}/><path d="M{} {}L{} {}" {}/></g>"#,
            fmt(x),
            fmt(y + 4.0),
            fmt(x - 8.0),
            fmt(y + 18.0),
            fmt(x + 8.0),
            fmt(y + 18.0),
            s,
            fmt(x - 12.0),
            fmt(y + 21.0),
            fmt(x + 12.0),
            fmt(y + 21.0),
            s
        ),
        SupportKind::Guide { .. } => {
            let n: P2 = [-along[1], along[0]];
            let bar = |k: f64| -> String {
                let cx = x + n[0] * k;
                let cy = y + n[1] * k;
                format!(
                    "M{} {}L{} {}",
                    fmt(cx - along[0] * 10.0),
                    fmt(cy - along[1] * 10.0),
                    fmt(cx + along[0] * 10.0),
                    fmt(cy + along[1] * 10.0)
                )
            };
            format!(
                r#"<g class="iso-sup-guide"><path d="{}{}" {}/><path d="M{} {}L{} {}L{} {}Z" {}/></g>"#,
                bar(7.0),
                bar(-7.0),
                s,
                fmt(x),
                fmt(y + 4.0),
                fmt(x - 8.0),
                fmt(y + 18.0),
                fmt(x + 8.0),
                fmt(y + 18.0),
                s
            )
        }
        SupportKind::LineStop { .. } => {
            let n: P2 = [-along[1], along[0]];
            let bar = |k: f64| -> String {
                format!(
                    "M{} {}L{} {}",
                    fmt(x + along[0] * k - n[0] * 10.0),
                    fmt(y + along[1] * k - n[1] * 10.0),
                    fmt(x + along[0] * k + n[0] * 10.0),
                    fmt(y + along[1] * k + n[1] * 10.0)
                )
            };
            format!(
                r#"<g class="iso-sup-stop"><path d="{}{}" {}/><path d="M{} {}L{} {}L{} {}Z" {}/></g>"#,
                bar(-6.0),
                bar(6.0),
                s,
                fmt(x),
                fmt(y + 4.0),
                fmt(x - 8.0),
                fmt(y + 18.0),
                fmt(x + 8.0),
                fmt(y + 18.0),
                s
            )
        }
        SupportKind::Spring { .. } => {
            let pts: Vec<String> = (0..=6)
                .map(|k| {
                    let dx = if k == 0 || k == 6 {
                        0.0
                    } else if k % 2 == 1 {
                        -6.0
                    } else {
                        6.0
                    };
                    format!("{} {}", fmt(x + dx), fmt(y - 4.0 - k as f64 * 4.0))
                })
                .collect();
            format!(
                r#"<g class="iso-sup-spring"><path d="M{}" {}/><path d="M{} {}L{} {}" {}/></g>"#,
                pts.join("L"),
                s,
                fmt(x - 9.0),
                fmt(y - 32.0),
                fmt(x + 9.0),
                fmt(y - 32.0),
                s
            )
        }
        SupportKind::Flexible { .. } => format!(
            r#"<g class="iso-sup-flexible"><rect x="{}" y="{}" width="18" height="18" {}/><path d="M{} {}L{} {}L{} {}L{} {}" {}/></g>"#,
            fmt(x - 9.0),
            fmt(y - 9.0),
            s,
            fmt(x - 6.0),
            fmt(y),
            fmt(x - 2.0),
            fmt(y - 5.0),
            fmt(x + 2.0),
            fmt(y + 5.0),
            fmt(x + 6.0),
            fmt(y),
            s
        ),
    }
}

fn valve_symbol(pt: P2, along: P2, open: bool, edge_id: EdgeId) -> String {
    let [x, y] = pt;
    let mut n: P2 = [-along[1], along[0]];
    if n[1] > 0.0 {
        n = [-n[0], -n[1]];
    }
    let at = |a: f64, b: f64| -> String {
        format!(
            "{} {}",
            fmt(x + along[0] * a + n[0] * b),
            fmt(y + along[1] * a + n[1] * b)
        )
    };
    let fill = if open { "#ffffff" } else { "#333333" };
    format!(
        r#"<g class="iso-valve" data-edge="{}"><path d="M{}L{}L{}L{}Z" stroke="{}" stroke-width="1.6" fill="{}"/><path d="M{}L{}M{}L{}" stroke="{}" stroke-width="1.5" fill="none"/></g>"#,
        edge_id,
        at(-11.0, -7.5),
        at(11.0, 7.5),
        at(11.0, -7.5),
        at(-11.0, 7.5),
        INK,
        fill,
        at(0.0, 0.0),
        at(0.0, 13.0),
        at(-6.0, 13.0),
        at(6.0, 13.0),
        INK
    )
}

fn pump_symbol(pt: P2, along: P2, edge_id: EdgeId) -> String {
    let [x, y] = pt;
    let n: P2 = [-along[1], along[0]];
    let at = |a: f64, b: f64| -> String {
        format!(
            "{} {}",
            fmt(x + along[0] * a + n[0] * b),
            fmt(y + along[1] * a + n[1] * b)
        )
    };
    format!(
        r##"<g class="iso-pump" data-edge="{}"><circle cx="{}" cy="{}" r="12" stroke="{}" stroke-width="1.8" fill="#ffffff"/><path d="M{}L{}L{}Z" stroke="{}" stroke-width="1.4" fill="#e2e8f0"/><path d="M{} {}L{} {}L{} {}" stroke="{}" stroke-width="1.5" fill="none"/></g>"##,
        edge_id,
        fmt(x),
        fmt(y),
        INK,
        at(10.0, 0.0),
        at(-6.0, -7.0),
        at(-6.0, 7.0),
        INK,
        fmt(x - 10.0),
        fmt(y + 15.0),
        fmt(x - 5.0),
        fmt(y + 11.0),
        fmt(x + 10.0),
        fmt(y + 15.0),
        INK
    )
}

fn reducer_symbol(pt: P2, along: P2, from_dn: u32, to_dn: u32, node_id: NodeId) -> String {
    let [x, y] = pt;
    let n: P2 = [-along[1], along[0]];
    let (w0, w1) = if from_dn > to_dn {
        (8.0, 4.0)
    } else {
        (4.0, 8.0)
    };
    let at = |a: f64, b: f64| -> String {
        format!(
            "{} {}",
            fmt(x + along[0] * a + n[0] * b),
            fmt(y + along[1] * a + n[1] * b)
        )
    };
    format!(
        r##"<path class="iso-reducer" data-node="{}" data-sizes="{}x{}" d="M{}L{}L{}L{}Z" stroke="{}" stroke-width="1.6" fill="#ffffff"/>"##,
        node_id,
        from_dn,
        to_dn,
        at(2.0, -w0),
        at(16.0, -w1),
        at(16.0, w1),
        at(2.0, w0),
        INK
    )
}

fn render_sheet_border() -> String {
    let mut s = String::with_capacity(1024);
    let outer = MARGIN * 0.5;
    let inner = MARGIN;
    write!(
        s,
        r##"<rect x="0" y="0" width="{}" height="{}" fill="#ffffff"/>"##,
        fmt(SHEET_WIDTH),
        fmt(SHEET_HEIGHT)
    )
    .unwrap();
    write!(
        s,
        r#"<rect x="{}" y="{}" width="{}" height="{}" fill="none" stroke="{}" stroke-width="0.9"/>"#,
        fmt(outer),
        fmt(outer),
        fmt(SHEET_WIDTH - MARGIN),
        fmt(SHEET_HEIGHT - MARGIN),
        INK
    )
    .unwrap();
    write!(
        s,
        r#"<rect x="{}" y="{}" width="{}" height="{}" fill="none" stroke="{}" stroke-width="1.8"/>"#,
        fmt(inner),
        fmt(inner),
        fmt(SHEET_WIDTH - 2.0 * MARGIN),
        fmt(SHEET_HEIGHT - 2.0 * MARGIN),
        INK
    )
    .unwrap();

    // Horizontal zone numbers 1..8
    let col_w = (SHEET_WIDTH - 2.0 * MARGIN) / 8.0;
    for i in 0..8 {
        let cx = inner + (i as f64 + 0.5) * col_w;
        write!(
            s,
            r##"<text x="{}" y="{}" font-size="9" fill="#444444" text-anchor="middle">{}</text>"##,
            fmt(cx),
            fmt(inner - 3.0),
            i + 1
        )
        .unwrap();
        if i > 0 {
            let tx = inner + i as f64 * col_w;
            write!(
                s,
                r##"<path d="M{} {}L{} {}" stroke="#444444" stroke-width="0.7"/>"##,
                fmt(tx),
                fmt(outer),
                fmt(tx),
                fmt(inner)
            )
            .unwrap();
        }
    }

    // Vertical zone letters A..F
    let row_h = (SHEET_HEIGHT - 2.0 * MARGIN) / 6.0;
    let letters = ['A', 'B', 'C', 'D', 'E', 'F'];
    for (j, ch) in letters.iter().enumerate() {
        let cy = inner + (j as f64 + 0.5) * row_h + 3.0;
        write!(
            s,
            r##"<text x="{}" y="{}" font-size="9" fill="#444444" text-anchor="middle">{}</text>"##,
            fmt(inner - 6.0),
            fmt(cy),
            ch
        )
        .unwrap();
        if j > 0 {
            let ty = inner + j as f64 * row_h;
            write!(
                s,
                r##"<path d="M{} {}L{} {}" stroke="#444444" stroke-width="0.7"/>"##,
                fmt(outer),
                fmt(ty),
                fmt(inner),
                fmt(ty)
            )
            .unwrap();
        }
    }
    s
}

fn render_north_arrow(cx: f64, cy: f64) -> String {
    // North is +Y in isometric coordinates: iso_project([0, 1, 0]) = [-COS30, -0.5].
    let dir = iso_project([0.0, 1.0, 0.0]);
    let len = dir[0].hypot(dir[1]).max(1e-9);
    let ux = dir[0] / len;
    let uy = dir[1] / len;
    let nx = -uy;
    let ny = ux;

    let tail = [cx - ux * 24.0, cy - uy * 24.0];
    let tip = [cx + ux * 28.0, cy + uy * 28.0];
    let wing_l = [cx + ux * 8.0 + nx * 8.0, cy + uy * 8.0 + ny * 8.0];
    let wing_r = [cx + ux * 8.0 - nx * 8.0, cy + uy * 8.0 - ny * 8.0];
    let label = [cx + ux * 40.0, cy + uy * 40.0 + 5.0];

    format!(
        r##"<g class="iso-north-arrow" fill="{ink}"><circle cx="{cx}" cy="{cy}" r="28" fill="#f8fafc" stroke="{ink}" stroke-width="1.0"/><path d="M{tx} {ty}L{px} {py}" stroke="{ink}" stroke-width="2.0"/><path d="M{px} {py}L{lx} {ly}L{cx2} {cy2}Z" fill="{ink}"/><path d="M{px} {py}L{rx} {ry}L{cx2} {cy2}Z" fill="#ffffff" stroke="{ink}" stroke-width="1.0"/><text x="{nx_t}" y="{ny_t}" font-size="14" font-weight="bold" text-anchor="middle">N</text></g>"##,
        ink = INK,
        cx = fmt(cx),
        cy = fmt(cy),
        tx = fmt(tail[0]),
        ty = fmt(tail[1]),
        px = fmt(tip[0]),
        py = fmt(tip[1]),
        lx = fmt(wing_l[0]),
        ly = fmt(wing_l[1]),
        rx = fmt(wing_r[0]),
        ry = fmt(wing_r[1]),
        cx2 = fmt(cx + ux * 13.0),
        cy2 = fmt(cy + uy * 13.0),
        nx_t = fmt(label[0]),
        ny_t = fmt(label[1]),
    )
}

fn render_axes_triad(x: f64, y: f64) -> String {
    let arm = |v: Vec3, label: &str| -> String {
        let [px, py] = iso_project(mul3(v, 38.0));
        format!(
            r#"<path d="M{} {}L{} {}" stroke="{}" stroke-width="1.5" marker-end="url(#iso-triad-arrow)"/><text x="{}" y="{}" text-anchor="middle" font-weight="bold">{}</text>"#,
            fmt(x),
            fmt(y),
            fmt(x + px),
            fmt(y + py),
            INK,
            fmt(x + px * 1.32),
            fmt(y + py * 1.32 + 4.0),
            esc(label)
        )
    };
    format!(
        r#"<g class="iso-axes" font-size="12" fill="{ink}"><defs><marker id="iso-triad-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0L10 5L0 10Z" fill="{ink}"/></marker></defs>{}{}{}</g>"#,
        arm([1.0, 0.0, 0.0], "X (E)"),
        arm([0.0, 1.0, 0.0], "Y (N)"),
        arm([0.0, 0.0, 1.0], "Z (UP)"),
        ink = INK,
    )
}

fn render_b313_legend(x: f64, y: f64) -> String {
    let mut s = String::with_capacity(1024);
    write!(
        s,
        r##"<g class="iso-legend" font-size="11" fill="{}"><rect x="{}" y="{}" width="370" height="148" fill="#ffffff" stroke="{}" stroke-width="1.0"/><text x="{}" y="{}" font-size="12" font-weight="bold">ASME B31.3 STRESS UTILIZATION RATIO</text>"##,
        INK,
        fmt(x),
        fmt(y),
        INK,
        fmt(x + 10.0),
        fmt(y + 18.0)
    )
    .unwrap();

    for (idx, &(_, color, label)) in B313_COLOR_BANDS.iter().enumerate() {
        let col = idx / 3;
        let row = idx % 3;
        let bx = x + 12.0 + col as f64 * 180.0;
        let by = y + 30.0 + row as f64 * 26.0;
        write!(
            s,
            r#"<rect x="{}" y="{}" width="26" height="14" rx="2" fill="{}" stroke="{}" stroke-width="0.7"/><text x="{}" y="{}">{}</text>"#,
            fmt(bx),
            fmt(by),
            color,
            INK,
            fmt(bx + 34.0),
            fmt(by + 11.0),
            esc(label)
        )
        .unwrap();
    }

    let gy = y + 114.0;
    write!(
        s,
        r#"<rect x="{}" y="{}" width="26" height="14" rx="2" fill="{}" stroke="{}" stroke-width="0.7"/><text x="{}" y="{}">Unchecked / Reference Run</text></g>"#,
        fmt(x + 12.0),
        fmt(gy),
        PIPE_GREY,
        INK,
        fmt(x + 46.0),
        fmt(gy + 11.0)
    )
    .unwrap();
    s
}

fn render_title_block(
    net: &PipingNetwork,
    opts: &IsometricSheetOptions,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
) -> String {
    let project_display = if opts.project.trim().is_empty() {
        net.name.as_str()
    } else {
        opts.project.as_str()
    };
    let title_display = if opts.title.trim().is_empty() {
        "PIPING STRESS ISOMETRIC"
    } else {
        opts.title.as_str()
    };
    let cond_summary = if let Some(c) = net.conditions.first() {
        format!(
            "{:.0} C / {:.2} bar",
            c.temperature_c,
            c.pressure_pa / 100_000.0
        )
    } else {
        format!("{:.0} C (Install)", net.install_temperature_c)
    };

    let rows: [(&str, String); 8] = [
        ("CLIENT", opts.client.clone()),
        ("PROJECT", project_display.to_string()),
        ("DRAWING NO.", opts.drawing_number.clone()),
        ("REVISION", opts.revision.clone()),
        ("DESIGNER", opts.designer.clone()),
        ("DATE", opts.date.clone()),
        ("FLUID / DESIGN", format!("{} ({})", net.fluid.name, cond_summary)),
        ("DESIGN CODE / SCALE", "ASME B31.3 — NOT TO SCALE".to_string()),
    ];

    let head = 52.0;
    let grid_rows = 4usize;
    let row_h = (h - head) / grid_rows as f64;
    let half_w = w * 0.5;

    let mut cells = String::with_capacity(1536);
    for (i, (label, value)) in rows.iter().enumerate() {
        let cx = x + (i % 2) as f64 * half_w;
        let cy = y + head + (i / 2) as f64 * row_h;
        let val_str = if value.trim().is_empty() {
            "—"
        } else {
            value.as_str()
        };
        write!(
            cells,
            r##"<rect x="{}" y="{}" width="{}" height="{}" fill="none" stroke="{}" stroke-width="0.8"/><text x="{}" y="{}" font-size="8.5" fill="#555555">{}</text><text class="iso-tb-value" x="{}" y="{}" font-size="11.5" font-weight="bold">{}</text>"##,
            fmt(cx),
            fmt(cy),
            fmt(half_w),
            fmt(row_h),
            INK,
            fmt(cx + 6.0),
            fmt(cy + 11.0),
            esc(label),
            fmt(cx + 6.0),
            fmt(cy + row_h - 6.0),
            esc(val_str)
        )
        .unwrap();
    }

    format!(
        r##"<g class="iso-title-block" fill="{ink}"><rect x="{x}" y="{y}" width="{w}" height="{h}" fill="#ffffff" stroke="{ink}" stroke-width="1.6"/><line x1="{x}" y1="{yh}" x2="{xr}" y2="{yh}" stroke="{ink}" stroke-width="1.2"/><text x="{xt}" y="{yt1}" font-size="15" font-weight="bold">{title}</text><text class="iso-sheet-no" x="{xs}" y="{yt1}" font-size="12" font-weight="bold" text-anchor="end">SHEET 1 OF 1 (ISO A3)</text><text x="{xt}" y="{yt2}" font-size="12" fill="#333333">LINE: {line} — UNITS: MM / M</text>{cells}</g>"##,
        ink = INK,
        x = fmt(x),
        y = fmt(y),
        w = fmt(w),
        h = fmt(h),
        yh = fmt(y + head),
        xr = fmt(x + w),
        xt = fmt(x + 8.0),
        yt1 = fmt(y + 21.0),
        xs = fmt(x + w - 8.0),
        yt2 = fmt(y + 41.0),
        title = esc(title_display),
        line = esc(&net.name),
        cells = cells,
    )
}

fn edge_dn_schedule(edge: &PipingEdge) -> (u32, &str) {
    match &edge.kind {
        EdgeKind::Pipe { dn, schedule, .. }
        | EdgeKind::Valve { dn, schedule, .. }
        | EdgeKind::Pump { dn, schedule, .. } => (*dn, schedule.as_str()),
    }
}

/// Render an annotated engineering isometric SVG drawing of `net` on an ISO A3 (`1189 × 841`) sheet.
pub fn render_isometric_svg(net: &PipingNetwork, opts: &IsometricSheetOptions) -> String {
    render_isometric_svg_with_scope(net, opts, "")
}

/// Place a short result-scope label in the reserved band above the legend.
pub fn render_isometric_svg_with_scope(
    net: &PipingNetwork,
    opts: &IsometricSheetOptions,
    scope: &str,
) -> String {
    let prolog = if opts.embed {
        ""
    } else {
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
    };
    let size_attr = if opts.embed {
        r#"width="100%""#.to_string()
    } else {
        format!(r#"width="{}mm" height="{}mm""#, SHEET_WIDTH as u32, SHEET_HEIGHT as u32)
    };
    let band_y = SHEET_HEIGHT - MARGIN - BAND;
    let scope_label = if scope.is_empty() {
        String::new()
    } else {
        format!(
            r##"<text class="iso-scope" x="{}" y="{}" fill="#824619" font-size="12" font-weight="bold">{}</text>"##,
            fmt(MARGIN + 175.0), fmt(band_y + 26.0), esc(scope)
        )
    };
    let tb_w = 560.0;
    let has_ratios = !opts.edge_ratios.is_empty() || !opts.node_ratios.is_empty();

    let raw_pos: BTreeMap<NodeId, Vec3> = net.nodes.iter().map(|n| (n.id, n.position)).collect();
    let valid_edges: Vec<&PipingEdge> = net
        .edges
        .iter()
        .filter(|e| {
            e.from != e.to
                && match (raw_pos.get(&e.from), raw_pos.get(&e.to)) {
                    (Some(&a), Some(&b)) => norm3(sub3(b, a)) > 1e-6,
                    _ => false,
                }
        })
        .collect();

    if valid_edges.is_empty() {
        return format!(
            r#"{prolog}<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" {size_attr} font-family="Helvetica, Arial, sans-serif" data-testid="piping-isometric">{border}{north}{axes}{scope_label}{legend}{tb}</svg>"#,
            prolog = prolog,
            w = fmt(SHEET_WIDTH),
            h = fmt(SHEET_HEIGHT),
            size_attr = size_attr,
            border = render_sheet_border(),
            north = render_north_arrow(MARGIN + 52.0, MARGIN + 56.0),
            axes = render_axes_triad(MARGIN + 65.0, band_y + 118.0),
            legend = if has_ratios {
                render_b313_legend(MARGIN + 175.0, band_y + 38.0)
            } else {
                String::new()
            },
            tb = render_title_block(
                net,
                opts,
                SHEET_WIDTH - MARGIN - tb_w,
                band_y + 10.0,
                tb_w,
                BAND - 10.0
            ),
        );
    }

    let used_ids: BTreeSet<NodeId> = valid_edges
        .iter()
        .flat_map(|e| [e.from, e.to])
        .collect();
    let used_raw: BTreeMap<NodeId, Vec3> = used_ids
        .iter()
        .filter_map(|id| raw_pos.get(id).map(|&p| (*id, p)))
        .collect();
    let warped = drawn_positions(&used_raw);

    let proj: BTreeMap<NodeId, P2> = warped
        .iter()
        .map(|(&id, &p)| (id, iso_project(p)))
        .collect();
    let min_x = proj.values().map(|p| p[0]).fold(f64::INFINITY, f64::min);
    let max_x = proj.values().map(|p| p[0]).fold(f64::NEG_INFINITY, f64::max);
    let min_y = proj.values().map(|p| p[1]).fold(f64::INFINITY, f64::min);
    let max_y = proj.values().map(|p| p[1]).fold(f64::NEG_INFINITY, f64::max);

    let area_w = SHEET_WIDTH - 2.0 * MARGIN - 2.0 * LABEL_ROOM;
    let area_h = SHEET_HEIGHT - 2.0 * MARGIN - BAND - 2.0 * LABEL_ROOM;
    let span_x = (max_x - min_x).max(1e-6);
    let span_y = (max_y - min_y).max(1e-6);
    let scale = if max_x - min_x < 1e-6 && max_y - min_y < 1e-6 {
        100.0
    } else if max_x - min_x < 1e-6 {
        area_h / span_y
    } else if max_y - min_y < 1e-6 {
        area_w / span_x
    } else {
        (area_w / span_x).min(area_h / span_y)
    };

    let off_x = MARGIN + LABEL_ROOM + (area_w - (max_x - min_x) * scale) * 0.5 - min_x * scale;
    let off_y = MARGIN + LABEL_ROOM + (area_h - (max_y - min_y) * scale) * 0.5 - min_y * scale;

    let to_sheet = |p: Vec3| -> P2 {
        let [ix, iy] = iso_project(p);
        [ix * scale + off_x, iy * scale + off_y]
    };
    let dir_on = |d: Vec3| -> P2 {
        let [ix, iy] = iso_project(d);
        let l = ix.hypot(iy);
        if l < 1e-9 {
            [1.0, 0.0]
        } else {
            [ix / l, iy / l]
        }
    };
    let centre: P2 = [
        (min_x + max_x) * 0.5 * scale + off_x,
        (min_y + max_y) * 0.5 * scale + off_y,
    ];

    // Node degree & elbow trim calculation in warped coordinates.
    let mut incident: BTreeMap<NodeId, Vec<usize>> = BTreeMap::new();
    for (idx, e) in valid_edges.iter().enumerate() {
        incident.entry(e.from).or_default().push(idx);
        incident.entry(e.to).or_default().push(idx);
    }

    struct ElbowFillet {
        node_id: NodeId,
        p1: P2,
        pc: P2,
        p2: P2,
        ratio: Option<f64>,
    }

    let mut trim_from = vec![0.0_f64; valid_edges.len()];
    let mut trim_to = vec![0.0_f64; valid_edges.len()];
    let mut elbow_fillets: Vec<ElbowFillet> = Vec::new();
    let mut is_bend_node: HashSet<NodeId> = HashSet::new();

    for (&nid, inc) in &incident {
        if inc.len() != 2 {
            continue;
        }
        let i1 = inc[0];
        let i2 = inc[1];
        let e1 = valid_edges[i1];
        let e2 = valid_edges[i2];
        let bend_info = match (&e1.kind, &e2.kind) {
            (EdgeKind::Pipe { bend_radius_m: Some(r), .. }, EdgeKind::Pipe { .. })
                if e1.to == nid && *r > 0.0 =>
            {
                Some((*r, e1.id))
            }
            (EdgeKind::Pipe { .. }, EdgeKind::Pipe { bend_radius_m: Some(r), .. })
                if e2.to == nid && *r > 0.0 =>
            {
                Some((*r, e2.id))
            }
            _ => None,
        };
        let Some((radius, bend_edge_id)) = bend_info else {
            continue;
        };

        let c_pos = warped[&nid];
        let other1 = if e1.from == nid { e1.to } else { e1.from };
        let other2 = if e2.from == nid { e2.to } else { e2.from };
        let v1 = sub3(warped[&other1], c_pos);
        let v2 = sub3(warped[&other2], c_pos);
        let len1 = norm3(v1);
        let len2 = norm3(v2);
        let u1 = unit3(v1);
        let u2 = unit3(v2);
        let cos_t = dot3(u1, u2).clamp(-1.0, 1.0);
        let deflection = PI - cos_t.acos();
        if deflection <= 1e-3 || deflection >= PI - 1e-3 {
            continue;
        }

        let t = (radius * (0.5 * deflection).tan())
            .min(0.42 * len1)
            .min(0.42 * len2);
        if t <= 1e-4 {
            continue;
        }

        if e1.from == nid {
            trim_from[i1] = t;
        } else {
            trim_to[i1] = t;
        }
        if e2.from == nid {
            trim_from[i2] = t;
        } else {
            trim_to[i2] = t;
        }

        let bend_ratio = opts
            .node_ratios
            .get(&nid)
            .copied()
            .or_else(|| opts.edge_ratios.get(&bend_edge_id).copied());

        is_bend_node.insert(nid);
        elbow_fillets.push(ElbowFillet {
            node_id: nid,
            p1: to_sheet(add3(c_pos, mul3(u1, t))),
            pc: to_sheet(c_pos),
            p2: to_sheet(add3(c_pos, mul3(u2, t))),
            ratio: bend_ratio,
        });
    }

    let mut taken = Taken::new([
        MARGIN,
        MARGIN,
        SHEET_WIDTH - MARGIN,
        SHEET_HEIGHT - MARGIN - BAND,
    ]);
    // Reserve North arrow corner box so labels never collide with it.
    taken.add(rect(MARGIN, MARGIN, MARGIN + 95.0, MARGIN + 95.0));

    let mut pipes_svg = Vec::new();
    let mut bends_svg = Vec::new();
    let mut parts_svg = Vec::new();
    let mut dims_svg = Vec::new();
    let mut sizes_svg = Vec::new();
    let mut supports_svg = Vec::new();
    let mut nodes_svg = Vec::new();
    let mut elevations_svg = Vec::new();
    let mut ratios_svg = Vec::new();

    struct RunDraw<'a> {
        idx: usize,
        edge: &'a PipingEdge,
        a_warped: Vec3,
        b_warped: Vec3,
        d_warped: Vec3,
        real_len_m: f64,
        along: P2,
        pa: P2,
        pb: P2,
        normal: P2,
    }

    let runs: Vec<RunDraw<'_>> = valid_edges
        .iter()
        .enumerate()
        .map(|(idx, &edge)| {
            let a_warped = warped[&edge.from];
            let b_warped = warped[&edge.to];
            let d_warped = sub3(b_warped, a_warped);
            let real_len_m = norm3(sub3(raw_pos[&edge.to], raw_pos[&edge.from]));
            let along = dir_on(d_warped);
            let pa = to_sheet(a_warped);
            let pb = to_sheet(b_warped);
            let mid: P2 = [(pa[0] + pb[0]) * 0.5, (pa[1] + pb[1]) * 0.5];
            let mut normal: P2 = [-along[1], along[0]];
            if (mid[0] - centre[0]) * normal[0] + (mid[1] - centre[1]) * normal[1] < 0.0 {
                normal = [-normal[0], -normal[1]];
            }
            RunDraw {
                idx,
                edge,
                a_warped,
                b_warped,
                d_warped,
                real_len_m,
                along,
                pa,
                pb,
                normal,
            }
        })
        .collect();

    let governing_edge_ratio = |edge: &PipingEdge| -> Option<f64> {
        if let Some(&r) = opts.edge_ratios.get(&edge.id) {
            return Some(r);
        }
        match (
            opts.node_ratios.get(&edge.from),
            opts.node_ratios.get(&edge.to),
        ) {
            (Some(&a), Some(&b)) => Some(a.max(b)),
            (Some(&a), None) => Some(a),
            (None, Some(&b)) => Some(b),
            (None, None) => None,
        }
    };

    // 1. Draw straight runs, flow arrows, valves, pumps, and reducers.
    for run in &runs {
        let u = unit3(run.d_warped);
        let a2 = add3(run.a_warped, mul3(u, trim_from[run.idx]));
        let b2 = sub3(run.b_warped, mul3(u, trim_to[run.idx]));
        let [x1, y1] = to_sheet(a2);
        let [x2, y2] = to_sheet(b2);
        let r = governing_edge_ratio(run.edge);
        let stroke = ratio_color(r);
        let is_rigid = matches!(run.edge.kind, EdgeKind::Valve { .. } | EdgeKind::Pump { .. });
        let ratio_attr = match r {
            Some(val) if val.is_finite() => format!(r#" data-ratio="{:.3}""#, val),
            _ => String::new(),
        };

        pipes_svg.push(format!(
            r#"<path class="iso-run" data-edge="{}" data-from="{}" data-to="{}"{} d="M{} {}L{} {}" stroke="{}" stroke-width="{}" stroke-linecap="round" fill="none"/>"#,
            run.edge.id,
            run.edge.from,
            run.edge.to,
            ratio_attr,
            fmt(x1),
            fmt(y1),
            fmt(x2),
            fmt(y2),
            stroke,
            if is_rigid { "6.5" } else { "4.5" }
        ));
        taken.add(band(run.pa, run.pb, 4.5));

        let sheet_len = (run.pb[0] - run.pa[0]).hypot(run.pb[1] - run.pa[1]);
        match &run.edge.kind {
            EdgeKind::Pipe { dn, .. } => {
                if sheet_len > 65.0 {
                    let tip = to_sheet(add3(run.a_warped, mul3(run.d_warped, 0.35)));
                    let back = |k: f64, side: f64| -> String {
                        format!(
                            "{} {}",
                            fmt(tip[0] - run.along[0] * k - run.along[1] * side),
                            fmt(tip[1] - run.along[1] * k + run.along[0] * side)
                        )
                    };
                    parts_svg.push(format!(
                        r#"<path class="iso-flow" data-edge="{}" d="M{} {}L{}L{}Z" fill="{}"/>"#,
                        run.edge.id,
                        fmt(tip[0]),
                        fmt(tip[1]),
                        back(9.0, 4.0),
                        back(9.0, -4.0),
                        INK
                    ));
                    taken.add(rect(tip[0] - 10.0, tip[1] - 10.0, tip[0] + 10.0, tip[1] + 10.0));
                }

                // Check for reducer at `edge.from` when degree == 2 and incoming pipe has different DN.
                if let Some(inc) = incident.get(&run.edge.from) {
                    if inc.len() == 2 {
                        let other_idx = if inc[0] == run.idx { inc[1] } else { inc[0] };
                        let other_edge = valid_edges[other_idx];
                        if other_edge.to == run.edge.from {
                            let (prev_dn, _) = edge_dn_schedule(other_edge);
                            if prev_dn != *dn {
                                parts_svg.push(reducer_symbol(
                                    run.pa,
                                    run.along,
                                    prev_dn,
                                    *dn,
                                    run.edge.from,
                                ));
                                taken.add(rect(
                                    run.pa[0] - 14.0,
                                    run.pa[1] - 14.0,
                                    run.pa[0] + 14.0,
                                    run.pa[1] + 14.0,
                                ));
                            }
                        }
                    }
                }
            }
            EdgeKind::Valve { open, .. } => {
                let mid = to_sheet(add3(run.a_warped, mul3(run.d_warped, 0.5)));
                parts_svg.push(valve_symbol(mid, run.along, *open, run.edge.id));
                taken.add(rect(mid[0] - 14.0, mid[1] - 15.0, mid[0] + 14.0, mid[1] + 15.0));
            }
            EdgeKind::Pump { .. } => {
                let mid = to_sheet(add3(run.a_warped, mul3(run.d_warped, 0.5)));
                parts_svg.push(pump_symbol(mid, run.along, run.edge.id));
                taken.add(rect(mid[0] - 15.0, mid[1] - 16.0, mid[0] + 15.0, mid[1] + 17.0));
            }
        }
    }

    // 2. Curved elbow fillets.
    for fil in &elbow_fillets {
        bends_svg.push(format!(
            r#"<path class="iso-bend" data-node="{}" d="M{} {}Q{} {} {} {}" stroke="{}" stroke-width="4.5" fill="none" stroke-linecap="round"/>"#,
            fil.node_id,
            fmt(fil.p1[0]),
            fmt(fil.p1[1]),
            fmt(fil.pc[0]),
            fmt(fil.pc[1]),
            fmt(fil.p2[0]),
            fmt(fil.p2[1]),
            ratio_color(fil.ratio)
        ));
    }

    // 3. Reserve node & support symbol footprints in `Taken`.
    let nodes_by_id: BTreeMap<NodeId, _> = net.nodes.iter().map(|n| (n.id, n)).collect();
    let mut support_tag_num: BTreeMap<NodeId, usize> = BTreeMap::new();
    let mut sup_seq = 1usize;
    for &nid in &used_ids {
        let [x, y] = to_sheet(warped[&nid]);
        taken.add(rect(x - 5.0, y - 5.0, x + 5.0, y + 5.0));
        if let Some(node) = nodes_by_id.get(&nid) {
            if !matches!(node.support, SupportKind::Free) {
                support_tag_num.insert(nid, sup_seq);
                sup_seq += 1;
                let sym_box = if matches!(node.support, SupportKind::Spring { .. }) {
                    rect(x - 10.0, y - 34.0, x + 10.0, y)
                } else {
                    rect(x - 13.0, y - 10.0, x + 13.0, y + 23.0)
                };
                taken.add(sym_box);
            }
        }
    }

    // 4. Node bubbles (`class="iso-node"`).
    for &nid in &used_ids {
        let [x, y] = to_sheet(warped[&nid]);
        let deg = incident.get(&nid).map(Vec::len).unwrap_or(0);
        let label = format!("N{}", nid);
        let bw = (text_width(&label, 11.0) + 10.0).max(24.0);
        let bh = 18.0;

        let mut boxes: Vec<[f64; 4]> = Vec::with_capacity(20);
        for k in [1.0, 1.8, 2.8, 4.0, 5.5] {
            let g = 8.0 * k;
            boxes.push([x - g - bw, y - g - bh, x - g, y - g]);
            boxes.push([x + g, y - g - bh, x + g + bw, y - g]);
            boxes.push([x - g - bw, y + g, x - g, y + g + bh]);
            boxes.push([x + g, y + g, x + g + bw, y + g + bh]);
        }
        let shapes: Vec<Shape> = boxes
            .iter()
            .map(|&[x0, y0, x1, y1]| rect(x0, y0, x1, y1))
            .collect();
        let pick = taken.choose(&shapes);
        let [bx, by0, _, _] = boxes[pick];
        let ldr = if pick >= 4 {
            leader([x, y], [bx, by0], bw, bh)
        } else {
            String::new()
        };
        let tee = if deg >= 3 {
            format!(
                r#"<circle class="iso-tee" cx="{}" cy="{}" r="5.5" fill="{}"/>"#,
                fmt(x),
                fmt(y),
                INK
            )
        } else {
            String::new()
        };

        nodes_svg.push(format!(
            r##"<g class="iso-node" data-node="{nid}"><circle cx="{x}" cy="{y}" r="3" fill="{ink}"/>{tee}{ldr}<rect x="{bx}" y="{by}" width="{bw}" height="{bh}" rx="9" fill="#ffffff" stroke="{ink}" stroke-width="1.1"/><text x="{tx}" y="{ty}" font-size="11" font-weight="bold" fill="{ink}" text-anchor="middle">{lbl}</text></g>"##,
            nid = nid,
            x = fmt(x),
            y = fmt(y),
            ink = INK,
            tee = tee,
            ldr = ldr,
            bx = fmt(bx),
            by = fmt(by0),
            bw = fmt(bw),
            bh = fmt(bh),
            tx = fmt(bx + bw * 0.5),
            ty = fmt(by0 + 12.5),
            lbl = esc(&label),
        ));
    }

    // 5. Center-to-center length dimensions (`class="iso-dim"`).
    for run in &runs {
        let dim_text = if run.real_len_m >= 100.0 {
            format!("{:.2} m", run.real_len_m)
        } else {
            format!("{} mm", (run.real_len_m * 1000.0).round() as i64)
        };
        let w = text_width(&dim_text, 11.5);
        let mut opts_dim: Vec<(f64, P2, P2)> = Vec::with_capacity(30);
        for side in [run.normal, [-run.normal[0], -run.normal[1]]] {
            for off in [24.0, 38.0, 52.0, 66.0, 80.0] {
                for t in [0.5, 0.32, 0.68] {
                    let at = [
                        run.pa[0] + (run.pb[0] - run.pa[0]) * t + side[0] * (off + 5.0),
                        run.pa[1] + (run.pb[1] - run.pa[1]) * t + side[1] * (off + 5.0),
                    ];
                    opts_dim.push((off, side, at));
                }
            }
        }
        let dim_shapes: Vec<Shape> = opts_dim
            .iter()
            .map(|&(_, _, at)| text_shape(at, run.along, w, 13.0))
            .collect();
        let (off, side, at) = opts_dim[taken.choose(&dim_shapes)];

        let d1: P2 = [run.pa[0] + side[0] * off, run.pa[1] + side[1] * off];
        let d2: P2 = [run.pb[0] + side[0] * off, run.pb[1] + side[1] * off];
        let tick = |p: P2| -> String {
            format!(
                "M{} {}L{} {}",
                fmt(p[0] - (run.along[0] + side[0]) * 4.0),
                fmt(p[1] - (run.along[1] + side[1]) * 4.0),
                fmt(p[0] + (run.along[0] + side[0]) * 4.0),
                fmt(p[1] + (run.along[1] + side[1]) * 4.0)
            )
        };
        let ext = |p: P2| -> String {
            format!(
                "M{} {}L{} {}",
                fmt(p[0] + side[0] * 6.0),
                fmt(p[1] + side[1] * 6.0),
                fmt(p[0] + side[0] * (off + 4.0)),
                fmt(p[1] + side[1] * (off + 4.0))
            )
        };

        dims_svg.push(format!(
            r##"<g class="iso-dim" data-edge="{}" data-length="{}"><path d="{}{}M{} {}L{} {}{}{}" stroke="#333333" stroke-width="0.7" fill="none"/>{}</g>"##,
            run.edge.id,
            esc(&dim_text),
            ext(run.pa),
            ext(run.pb),
            fmt(d1[0]),
            fmt(d1[1]),
            fmt(d2[0]),
            fmt(d2[1]),
            tick(d1),
            tick(d2),
            along_text(&dim_text, at, run.along, "iso-dim-text", 11.5, INK)
        ));
    }

    // 6. Pipe size labels (`class="iso-size"`) when starting or changing bore/schedule.
    for run in &runs {
        if !matches!(run.edge.kind, EdgeKind::Pipe { .. }) {
            continue;
        }
        let (dn, sch) = edge_dn_schedule(run.edge);
        let incoming_same = runs
            .iter()
            .filter(|x| x.edge.to == run.edge.from || (x.edge.from == run.edge.from && x.idx < run.idx))
            .collect::<Vec<_>>();
        if !incoming_same.is_empty()
            && incoming_same
                .iter()
                .all(|x| edge_dn_schedule(x.edge) == (dn, sch))
        {
            continue;
        }
        let label = format!("DN {} Sch {}", dn, sch);
        let w = text_width(&label, 11.5);
        let mut spots: Vec<P2> = Vec::with_capacity(30);
        for side in [[-run.normal[0], -run.normal[1]], run.normal] {
            for off in [13.0, 27.0, 41.0] {
                for t in [0.5, 0.3, 0.7, 0.18, 0.82] {
                    spots.push([
                        run.pa[0] + (run.pb[0] - run.pa[0]) * t + side[0] * off,
                        run.pa[1] + (run.pb[1] - run.pa[1]) * t + side[1] * off + 4.0,
                    ]);
                }
            }
        }
        let spot_shapes: Vec<Shape> = spots
            .iter()
            .map(|&p| text_shape(p, run.along, w, 13.0))
            .collect();
        if let Some(free_idx) = taken.free(&spot_shapes) {
            sizes_svg.push(along_text(
                &label,
                spots[free_idx],
                run.along,
                "iso-size",
                11.5,
                "#0b4f8a",
            ));
        } else {
            let mid: P2 = [(run.pa[0] + run.pb[0]) * 0.5, (run.pa[1] + run.pb[1]) * 0.5];
            let [lx, ly] = place_label(&mut taken, mid, w, 14.0);
            sizes_svg.push(format!(
                r##"{}<text class="iso-size" data-edge="{}" font-weight="bold" x="{}" y="{}" font-size="11.5" fill="#0b4f8a">{}</text>"##,
                leader(mid, [lx, ly], w, 14.0),
                run.edge.id,
                fmt(lx),
                fmt(ly + 11.0),
                esc(&label)
            ));
        }
    }

    // 7. Support symbols + callouts (with elevation) and standalone key elevation callouts.
    let mut has_elevation_callout: HashSet<NodeId> = HashSet::new();
    for &nid in &used_ids {
        let Some(node) = nodes_by_id.get(&nid) else {
            continue;
        };
        let Some((sup_name, detail, sup_kind_tag)) = support_label_and_detail(&node.support) else {
            continue;
        };
        let [x, y] = to_sheet(warped[&nid]);
        let along = incident
            .get(&nid)
            .and_then(|inc| inc.first())
            .map(|&r_idx| runs[r_idx].along)
            .unwrap_or([1.0, 0.0]);

        // The support's own tag (as in the model's support table), else a sheet number. A bare
        // `N<id>` name only repeats the node bubble, so it counts as no tag.
        let tag = node
            .name
            .as_deref()
            .map(str::trim)
            .filter(|t| !t.is_empty() && *t != format!("N{nid}"))
            .map(str::to_string)
            .unwrap_or_else(|| format!("S{}", support_tag_num[&nid]));
        let tag_str = format!("{tag} · {sup_name}");
        let el_str = format_elevation_m(raw_pos[&nid][2]);
        let w = text_width(&tag_str, 12.0)
            .max(text_width(&detail, 11.0))
            .max(text_width(&el_str, 11.0))
            + 6.0;
        let h = if detail.is_empty() { 28.0 } else { 42.0 };
        let [lx, ly] = place_label(&mut taken, [x, y], w, h);
        has_elevation_callout.insert(nid);

        let detail_svg = if detail.is_empty() {
            String::new()
        } else {
            format!(
                r##"<text x="{}" y="{}" font-size="11" fill="#333333">{}</text>"##,
                fmt(lx),
                fmt(ly + 25.0),
                esc(&detail)
            )
        };

        supports_svg.push(format!(
            r##"<g class="iso-support" data-node="{}" data-type="{}">{}{}<text class="iso-tag" x="{}" y="{}" font-size="12" font-weight="bold" fill="{}">{}</text>{}<text class="iso-el" x="{}" y="{}" font-size="11" fill="#333333">{}</text></g>"##,
            nid,
            sup_kind_tag,
            support_symbol(&node.support, [x, y], along),
            leader([x, y], [lx, ly], w, h),
            fmt(lx),
            fmt(ly + 11.0),
            INK,
            esc(&tag_str),
            detail_svg,
            fmt(lx),
            fmt(ly + h - 3.0),
            esc(&el_str)
        ));
    }

    // Key standalone elevation tags (`EL +X.XX m`) at non-supported endpoints, tees, or vertical transitions.
    let mut marked_z_levels: Vec<f64> = has_elevation_callout
        .iter()
        .map(|id| raw_pos[id][2])
        .collect();
    for &nid in &used_ids {
        if has_elevation_callout.contains(&nid) {
            continue;
        }
        let deg = incident.get(&nid).map(Vec::len).unwrap_or(0);
        let z = raw_pos[&nid][2];
        let novel_z = !marked_z_levels.iter().any(|&mz| (mz - z).abs() < 1e-3);
        if deg == 1 || deg >= 3 || (is_bend_node.contains(&nid) && novel_z) {
            let [x, y] = to_sheet(warped[&nid]);
            let el_str = format_elevation_m(z);
            let w = text_width(&el_str, 11.0) + 10.0;
            let h = 17.0;
            let [lx, ly] = place_label(&mut taken, [x, y], w, h);
            marked_z_levels.push(z);
            elevations_svg.push(format!(
                r##"<g class="iso-elevation" data-node="{nid}">{ldr}<rect x="{lx}" y="{ly}" width="{w}" height="{h}" rx="2" fill="#f8fafc" stroke="#64748b" stroke-width="0.8"/><text class="iso-el" x="{tx}" y="{ty}" font-size="11" fill="#1e293b">{el}</text></g>"##,
                nid = nid,
                ldr = leader([x, y], [lx, ly], w, h),
                lx = fmt(lx),
                ly = fmt(ly),
                w = fmt(w),
                h = fmt(h),
                tx = fmt(lx + 5.0),
                ty = fmt(ly + 12.0),
                el = esc(&el_str),
            ));
        }
    }

    // 8. Worst-ratio callout flags (`class="iso-ratio"`).
    if has_ratios {
        let mut worst_candidates: Vec<(String, P2, f64)> = Vec::new();
        if !opts.node_ratios.is_empty() {
            for (&nid, &r) in &opts.node_ratios {
                if r.is_finite() && warped.contains_key(&nid) {
                    worst_candidates.push((
                        format!("data-node=\"{}\"", nid),
                        to_sheet(warped[&nid]),
                        r,
                    ));
                }
            }
        } else {
            for run in &runs {
                if let Some(&r) = opts.edge_ratios.get(&run.edge.id) {
                    if r.is_finite() {
                        let mid = [
                            (run.pa[0] + run.pb[0]) * 0.5,
                            (run.pa[1] + run.pb[1]) * 0.5,
                        ];
                        worst_candidates.push((format!("data-edge=\"{}\"", run.edge.id), mid, r));
                    }
                }
            }
        }

        worst_candidates.sort_by(|a, b| {
            b.2.partial_cmp(&a.2)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        for (attr, anchor, r) in worst_candidates.into_iter().take(5) {
            let text = format!("R = {:.2}", r);
            let w = text_width(&text, 11.5) + 12.0;
            let h = 19.0;
            let [fx, fy] = place_label(&mut taken, anchor, w, h);
            ratios_svg.push(format!(
                r##"<g class="iso-ratio" {attr} data-ratio="{r:.3}"><path d="M{ax} {ay}L{cx} {cy}" stroke="#666666" stroke-width="0.8"/><rect x="{fx}" y="{fy}" width="{w}" height="{h}" rx="3" fill="#ffffff" stroke="{col}" stroke-width="2.2"/><text x="{tx}" y="{ty}" font-size="11.5" font-weight="bold" fill="{ink}">{txt}</text></g>"##,
                attr = attr,
                ax = fmt(anchor[0]),
                ay = fmt(anchor[1]),
                cx = fmt(fx + w * 0.5),
                cy = fmt(fy + h * 0.5),
                fx = fmt(fx),
                fy = fmt(fy),
                w = fmt(w),
                h = fmt(h),
                col = ratio_color(Some(r)),
                tx = fmt(fx + 6.0),
                ty = fmt(fy + 13.5),
                ink = INK,
                txt = esc(&text),
            ));
        }
    }

    let doc_title = if opts.title.trim().is_empty() {
        net.name.clone()
    } else {
        format!("{} — {}", opts.title, net.name)
    };

    format!(
        r#"{prolog}<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" {size_attr} font-family="Helvetica, Arial, sans-serif" data-testid="piping-isometric" data-sheet="1">
<title>{title}</title>
{border}
<g class="iso-dims">{dims}</g>
<g class="iso-pipes">{pipes}{bends}</g>
<g class="iso-parts">{parts}</g>
<g class="iso-sizes">{sizes}</g>
<g class="iso-supports">{supports}</g>
<g class="iso-elevations">{elevations}</g>
<g class="iso-nodes">{nodes}</g>
<g class="iso-ratios">{ratios}</g>
{north}
{axes}
{scope_label}
{legend}
{tb}
</svg>
"#,
        prolog = prolog,
        w = fmt(SHEET_WIDTH),
        h = fmt(SHEET_HEIGHT),
        size_attr = size_attr,
        title = esc(&doc_title),
        border = render_sheet_border(),
        dims = dims_svg.join(""),
        pipes = pipes_svg.join(""),
        bends = bends_svg.join(""),
        parts = parts_svg.join(""),
        sizes = sizes_svg.join(""),
        supports = supports_svg.join(""),
        elevations = elevations_svg.join(""),
        nodes = nodes_svg.join(""),
        ratios = ratios_svg.join(""),
        north = render_north_arrow(MARGIN + 52.0, MARGIN + 56.0),
        axes = render_axes_triad(MARGIN + 65.0, band_y + 118.0),
        legend = if has_ratios {
            render_b313_legend(MARGIN + 175.0, band_y + 38.0)
        } else {
            String::new()
        },
        tb = render_title_block(
            net,
            opts,
            SHEET_WIDTH - MARGIN - tb_w,
            band_y + 10.0,
            tb_w,
            BAND - 10.0
        ),
    )
}

#[cfg(test)]
mod tests {
    #[test]
    fn partial_sheet_options_keep_the_other_defaults() {
        let options: super::IsometricSheetOptions =
            serde_json::from_str(r#"{"client":"Client A","drawingNumber":"ISO-104"}"#).unwrap();
        assert_eq!(options.client, "Client A");
        assert_eq!(options.drawing_number, "ISO-104");
        assert_eq!(options.revision, "0");
        assert_eq!(options.title, "PIPING STRESS ISOMETRIC");
    }

    use super::*;
    use piping_ir::{
        Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingNode, PumpCurve,
    };

    /// A support's own tag reaches the sheet; one without a tag gets a sheet number.
    #[test]
    fn support_callouts_use_the_model_tags() {
        let mut net = rich_test_network();
        let rest = net.nodes.iter().position(|n| matches!(n.support, SupportKind::Rest { .. })).unwrap();
        net.nodes[rest].name = Some("PS-7".into());
        let anchor = net.nodes.iter().rposition(|n| matches!(n.support, SupportKind::Anchor)).unwrap();
        net.nodes[anchor].name = Some(format!("N{}", net.nodes[anchor].id));
        let svg = render_isometric_svg(&net, &IsometricSheetOptions::default());
        assert!(svg.contains("PS-7 · Rest"), "the rest keeps its tag");
        assert!(svg.contains("SUCTION · Anchor"), "a named anchor keeps its name");
        assert!(!svg.contains(&format!("N{} · Anchor", net.nodes[anchor].id)), "a bare node name is not a tag");
        assert!(svg.contains("S") && svg.contains(" · Anchor"));
    }

    fn rich_test_network() -> PipingNetwork {
        let mut materials = BTreeMap::new();
        materials.insert("a106".to_string(), MaterialSpec::a106_gr_b());

        PipingNetwork {
            version: 1,
            name: "150-HWR-204".to_string(),
            install_temperature_c: 21.0,
            fluid: Fluid::hot_water_150c(),
            materials,
            conditions: vec![OperatingCondition {
                id: "OPE1".to_string(),
                name: "Operating".to_string(),
                temperature_c: 165.0,
                pressure_pa: 1_200_000.0,
                cycles: 7_000,
            }],
            nodes: vec![
                PipingNode {
                    id: 10,
                    name: Some("SUCTION".to_string()),
                    position: [0.0, 0.0, 1.5],
                    hydraulic: HydraulicNodeKind::Reservoir { total_head_m: 35.0 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 20,
                    name: None,
                    position: [2.5, 0.0, 1.5],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Rest { friction: 0.3 },
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 30,
                    name: None,
                    position: [7.5, 0.0, 1.5],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Free,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 40,
                    name: None,
                    position: [7.5, 0.0, 5.25],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Spring { rate_kn_m: 180.0, cold_load_kn: None },
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 50,
                    name: None,
                    position: [7.5, 4.0, 5.25],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::Guide {
                        clearance_m: 0.003,
                        friction: 0.3,
                    },
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 60,
                    name: None,
                    position: [7.5, 5.0, 5.25],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
                    support: SupportKind::LineStop {
                        clearance_m: 0.0,
                        friction: 0.25,
                    },
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
                PipingNode {
                    id: 70,
                    name: None,
                    position: [7.5, 9.0, 5.25],
                    hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.025 },
                    support: SupportKind::Anchor,
                    imposed_displacement_m: None,
                    external_load_kn: None,
                },
            ],
            edges: vec![
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 1,
                    name: Some("P-101A".to_string()),
                    from: 10,
                    to: 20,
                    kind: EdgeKind::Pump {
                        curve: PumpCurve {
                            shutoff_head_m: 55.0,
                            design_flow_m3_s: 0.04,
                            design_head_m: 42.0,
                            npsh_required_m: 3.5,
                        },
                        dn: 150,
                        schedule: "40".to_string(),
                        suction_dn: None,
                        discharge_dn: None,
                    },
                    material: "a106".to_string(),
                },
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 2,
                    name: None,
                    from: 20,
                    to: 30,
                    kind: EdgeKind::Pipe {
                        dn: 150,
                        schedule: "40".to_string(),
                        roughness_m: 4.5e-5,
                        minor_loss_k: 0.0,
                        bend_radius_m: Some(0.2525),
                        insulation_thickness_m: 0.05,
                        insulation_density_kg_m3: 130.0,
                    },
                    material: "a106".to_string(),
                },
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 3,
                    name: None,
                    from: 30,
                    to: 40,
                    kind: EdgeKind::Pipe {
                        dn: 150,
                        schedule: "40".to_string(),
                        roughness_m: 4.5e-5,
                        minor_loss_k: 0.0,
                        bend_radius_m: Some(0.2525),
                        insulation_thickness_m: 0.05,
                        insulation_density_kg_m3: 130.0,
                    },
                    material: "a106".to_string(),
                },
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 4,
                    name: None,
                    from: 40,
                    to: 50,
                    kind: EdgeKind::Pipe {
                        dn: 150,
                        schedule: "40".to_string(),
                        roughness_m: 4.5e-5,
                        minor_loss_k: 0.0,
                        bend_radius_m: None,
                        insulation_thickness_m: 0.05,
                        insulation_density_kg_m3: 130.0,
                    },
                    material: "a106".to_string(),
                },
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 5,
                    name: Some("HV-204".to_string()),
                    from: 50,
                    to: 60,
                    kind: EdgeKind::Valve {
                        dn: 150,
                        schedule: "40".to_string(),
                        minor_loss_k: 0.2,
                        open: true,
                        mass_kg: 60.0,
                        control: None,
                    },
                    material: "a106".to_string(),
                },
                PipingEdge {
                    hydraulic_data: Default::default(),
                    id: 6,
                    name: None,
                    from: 60,
                    to: 70,
                    kind: EdgeKind::Pipe {
                        dn: 100,
                        schedule: "80".to_string(),
                        roughness_m: 4.5e-5,
                        minor_loss_k: 0.0,
                        bend_radius_m: None,
                        insulation_thickness_m: 0.05,
                        insulation_density_kg_m3: 130.0,
                    },
                    material: "a106".to_string(),
                },
            ],
            stress_data: Default::default(),
            obstacles: vec![],
        }
    }

    #[test]
    fn true_30_degree_isometric_projection_matches_spec() {
        let px = iso_project([1.0, 0.0, 0.0]);
        assert!((px[0] - COS30).abs() < 1e-12);
        assert!((px[1] - (-0.5)).abs() < 1e-12);

        let py = iso_project([0.0, 1.0, 0.0]);
        assert!((py[0] - (-COS30)).abs() < 1e-12);
        assert!((py[1] - (-0.5)).abs() < 1e-12);

        let pz = iso_project([0.0, 0.0, 1.0]);
        assert!(pz[0].abs() < 1e-12);
        assert!((pz[1] - (-1.0)).abs() < 1e-12);
    }

    #[test]
    fn taken_avoids_overlapping_labels_and_detects_collisions() {
        let mut taken = Taken::new([0.0, 0.0, 500.0, 500.0]);
        let r1 = rect(100.0, 100.0, 180.0, 130.0);
        taken.add(r1);

        assert_eq!(taken.hits(&rect(120.0, 110.0, 160.0, 125.0), 10), 1);
        assert_eq!(taken.hits(&rect(200.0, 200.0, 260.0, 230.0), 10), 0);

        // Place 8 labels around the same anchor point and verify zero pairwise overlap!
        let mut placed_shapes = Vec::new();
        for _ in 0..8 {
            let [lx, ly] = place_label(&mut taken, [250.0, 250.0], 60.0, 20.0);
            placed_shapes.push(rect(lx, ly, lx + 60.0, ly + 20.0));
        }
        for i in 0..placed_shapes.len() {
            for j in (i + 1)..placed_shapes.len() {
                assert!(
                    !shapes_overlap(&placed_shapes[i], &placed_shapes[j]),
                    "placed labels {} and {} must not overlap",
                    i,
                    j
                );
            }
        }
    }

    #[test]
    fn render_isometric_svg_renders_symbols_ratios_elevations_and_title_block() {
        let net = rich_test_network();
        let mut edge_ratios = BTreeMap::new();
        edge_ratios.insert(1, 0.18);
        edge_ratios.insert(2, 0.42);
        edge_ratios.insert(3, 0.86);
        edge_ratios.insert(4, 0.95);
        edge_ratios.insert(6, 1.12);

        let mut node_ratios = BTreeMap::new();
        node_ratios.insert(30, 0.88);
        node_ratios.insert(70, 1.12);

        let opts = IsometricSheetOptions {
            title: "HP HOT WATER RETURN".to_string(),
            project: "Refinery Unit 4 & Offsites".to_string(),
            client: "Stabileo Energy <Corp>".to_string(),
            drawing_number: "ISO-204-R1".to_string(),
            revision: "A".to_string(),
            date: "2026-12-08".to_string(),
            designer: "J. Engineer".to_string(),
            edge_ratios,
            node_ratios,
            embed: false,
        };

        let svg = render_isometric_svg(&net, &opts);
        assert!(svg.starts_with("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<svg "));
        assert!(svg.trim_end().ends_with("</svg>"));
        assert!(svg.contains("viewBox=\"0 0 1189 841\""));
        assert!(svg.contains("width=\"1189mm\" height=\"841mm\""));

        // North arrow, triad, B31.3 6-band legend & ratio colors
        assert!(svg.contains("class=\"iso-north-arrow\""));
        assert!(svg.contains("class=\"iso-axes\""));
        assert!(svg.contains("class=\"iso-legend\""));
        assert!(svg.contains("#0284c7")); // 0.00-0.25
        assert!(svg.contains("#16a34a")); // 0.25-0.50
        assert!(svg.contains("#ea580c")); // 0.75-0.90
        assert!(svg.contains("#dc2626")); // 0.90-1.00
        assert!(svg.contains("#c026d3")); // > 1.00 OVER
        assert!(svg.contains("class=\"iso-ratio\""));

        // Supports, valves, pumps, elbows, reducers, elevations, dimensions & node bubbles
        assert!(svg.contains("class=\"iso-sup-anchor\""));
        assert!(svg.contains("class=\"iso-sup-rest\""));
        assert!(svg.contains("class=\"iso-sup-guide\""));
        assert!(svg.contains("class=\"iso-sup-stop\""));
        assert!(svg.contains("class=\"iso-sup-spring\""));
        assert!(svg.contains("class=\"iso-valve\""));
        assert!(svg.contains("class=\"iso-pump\""));
        assert!(svg.contains("class=\"iso-bend\""));
        assert!(svg.contains("class=\"iso-reducer\""));
        assert!(svg.contains("EL +1.50 m"));
        assert!(svg.contains("EL +5.25 m"));
        assert!(svg.contains("class=\"iso-node\""));
        assert!(svg.contains("DN 100 Sch 80"));

        // Title block with XML-escaped metadata
        assert!(svg.contains("class=\"iso-title-block\""));
        assert!(svg.contains("HP HOT WATER RETURN"));
        assert!(svg.contains("Refinery Unit 4 &amp; Offsites"));
        assert!(svg.contains("Stabileo Energy &lt;Corp&gt;"));
        assert!(svg.contains("ISO-204-R1"));
        assert!(svg.contains("J. Engineer"));

        // Embed mode omits XML prolog and uses width="100%"
        let mut embed_opts = opts.clone();
        embed_opts.embed = true;
        let embed_svg = render_isometric_svg(&net, &embed_opts);
        assert!(embed_svg.starts_with("<svg "));
        assert!(embed_svg.contains("width=\"100%\""));
    }
}
