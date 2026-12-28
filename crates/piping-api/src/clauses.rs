//! Per-element code compliance table: every check of every element with the equation and the
//! clause of ASME B31.3-2022 (or ASME B31J-2017) it applies, the computed value, the allowable,
//! the ratio, the governing load case and support state, and the stress intensification
//! factor with its source.
//!
//! Every clause cited here was checked against the text of ASME B31.3-2022 and ASME
//! B31J-2017. A criterion that is the engine's own and not a code requirement says so, and
//! [`Clause::verified`] is `false` for any citation that has not been checked against the text.

use std::fmt::Write as _;

use serde::{Deserialize, Serialize};

use piping_ir::{BranchType, EdgeId, PipingNetwork};
use piping_optimize::CoupledEvaluation;
use piping_stress::occasional::{HydrotestResult, OccasionalStressResult};
use piping_stress::{EdgeStressResult, SifSource, SustainedSupportState};

/// Optional checks run outside the coupled evaluation, to be reported with it.
#[derive(Debug, Clone, Default)]
pub struct ReportExtras {
    /// ASME B31.3 §302.3.6 occasional load cases (one result per case).
    pub occasional: Vec<OccasionalStressResult>,
    /// Hydrostatic test check.
    pub hydrotest: Option<HydrotestResult>,
}

/// The check a row reports.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum CheckKind {
    WallThickness,
    Sustained,
    Expansion,
    Occasional,
    HydrotestHoop,
    HydrotestLongitudinal,
}

impl CheckKind {
    fn label(self) -> &'static str {
        match self {
            CheckKind::WallThickness => "Wall thickness",
            CheckKind::Sustained => "Sustained S_L",
            CheckKind::Expansion => "Displacement range S_E",
            CheckKind::Occasional => "Occasional S_L + S_occ",
            CheckKind::HydrotestHoop => "Hydrotest hoop",
            CheckKind::HydrotestLongitudinal => "Hydrotest longitudinal",
        }
    }
}

/// The equation and clause a check applies, and whether the citation was checked against the
/// text of the standard. Rows carry the short forms; the legend prints the full ones once.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CodeRef {
    /// Short equation reference for the table row.
    pub equation: &'static str,
    /// The criterion written out.
    pub formula: &'static str,
    /// Short clause reference for the table row.
    pub clause: &'static str,
    /// Full citation.
    pub citation: &'static str,
    /// Checked against the text of the standard.
    pub verified: bool,
}

const WALL_STRAIGHT: CodeRef = CodeRef {
    equation: "eqs. (2), (3a)",
    formula: "t = PD / [2(SEW + PY)] (3a); t_m = t + c (2); available T(1 − mill tolerance) ≥ t_m",
    clause: "§304.1.1(a), §304.1.2(a)",
    citation: "ASME B31.3-2022 §304.1.1(a) eq. (2) and §304.1.2(a) eq. (3a): the minimum thickness of the pipe selected, considering the manufacturer's minus tolerance, shall be not less than t_m.",
    verified: true,
};
const WALL_BEND: CodeRef = CodeRef {
    equation: "eqs. (2), (3c), (3d)",
    formula: "t = PD / [2(SEW/I + PY)] (3c) with I = [4(R1/D) − 1] / [4(R1/D) − 2] at the intrados (3d); t_m = t + c (2)",
    clause: "§304.2.1",
    citation: "ASME B31.3-2022 §304.2.1 Pipe Bends: minimum required thickness after bending by eqs. (2) and (3c), I at the intrados by eq. (3d).",
    verified: true,
};
const WALL_MITER: CodeRef = CodeRef {
    equation: "eqs. (4a), (4b), (4c), (5)",
    formula: "P_m = SEW(T − c)/r2 · (T − c)/[(T − c) + 0.643 tan θ √(r2(T − c))] (4a); · (R1 − r2)/(R1 − 0.5r2) (4b); 1.25 for 0.643 (4c). Multiple miters: lesser of (4a), (4b), θ ≤ 22.5°; single: (4a), or (4c) for θ > 22.5°. R1 ≥ A/tan θ + D/2 (5); P ≤ P_m",
    clause: "§304.2.3",
    citation: "ASME B31.3-2022 §304.2.3 Miter Bends: maximum allowable internal pressure of multiple miter bends as the lesser of eqs. (4a) and (4b), not applicable when θ exceeds 22.5 deg; of single miter bends by eq. (4a) for θ not greater than 22.5 deg and eq. (4c) otherwise; R1 not less than eq. (5).",
    verified: true,
};
const WALL_OUT_OF_RANGE: CodeRef = CodeRef {
    equation: "—",
    formula: "t ≥ D/6 or P/(SE) > 0.385: eqs. (3a)/(3c) do not apply; not evaluated",
    clause: "§304.1.2(b)",
    citation: "ASME B31.3-2022 §304.1.2(b): for t ≥ D/6 or P/SE > 0.385 the pressure design thickness requires special consideration (theory of failure, fatigue, thermal stress).",
    verified: true,
};
const WALL_EXTERNAL: CodeRef = CodeRef {
    equation: "UG-28(c)",
    formula: "D_o/t ≥ 10: P_a = 4B/[3(D_o/t)], or 2AE/[3(D_o/t)] left of the material line; D_o/t < 10: P_a = min{[2.167/(D_o/t) − 0.0833]B, 2S/(D_o/t)·[1 − 1/(D_o/t)]}, S = min(1.5S, 0.9S_y); A from II-D Fig. G at L/D_o = 50 (no stiffeners modelled), B from the Table 1A chart; P ≤ P_a",
    clause: "§304.1.3, §304.2.4; BPVC VIII-1 UG-28(c)",
    citation: "ASME B31.3-2022 §304.1.3: wall thickness of straight pipe under external pressure by ASME BPVC Section VIII Division 1 UG-28 through UG-30, with L the centreline length between sections stiffened per UG-29 and, for D_o/t < 10, S the lesser of 1.5 times the Table A-1M stress and 0.9 times the Table Y-1 yield strength; §304.2.4: bends as for straight pipe. VIII-1 (2015) UG-28(c) and II-D (2015) Subpart 3 Table G and charts CS-2, CS-3, HA-1 to HA-4.",
    verified: true,
};
const SUSTAINED: CodeRef = CodeRef {
    equation: "eqs. (23a)–(23d)",
    formula: "S_L = √[(abs(S_a) + S_b)² + (2S_t)²] (23a), S_b = √[(I_i M_i)² + (I_o M_o)²]/Z (23b), I = max(0.75i, 1.0), on nominal dimensions less allowances; S_L ≤ S_h",
    clause: "§302.3.5(c), (d); §320.2",
    citation: "ASME B31.3-2022 §302.3.5(c): S_L shall not exceed S_h at the metal temperature of the condition; §302.3.5(d), definition of S_L: where supports may be active in some conditions and inactive in others, the maximum sustained stress over all support conditions; §320.2 eqs. (23a)–(23d).",
    verified: true,
};
const EXPANSION: CodeRef = CodeRef {
    equation: "eq. (17) ≤ eq. (1a)/(1b), (1c)",
    formula: "S_E = √[(abs(S_a) + S_b)² + (2S_t)²] (17) with E_a and the B31J factors; S_A = f(1.25S_c + 0.25S_h) (1a), or, when S_h > S_L, f[1.25(S_c + S_h) − S_L] (1b); f = 20N^−0.333 ≤ f_m (1c); S_c, S_h ≤ 138 MPa in (1a)/(1b)",
    clause: "§319.4.4(a); §302.3.5(d); §319.2.3(b)",
    citation: "ASME B31.3-2022 §319.4.4(a) eq. (17); §302.3.5(d) eqs. (1a)–(1c); §319.2.3(b): where supports are active in some conditions and not others, the range is the difference between the calculated positions, each including the sustained loads present in its condition.",
    verified: true,
};
const OCCASIONAL: CodeRef = CodeRef {
    equation: "§320.2 eqs.; ≤ 1.33·S_h",
    formula: "S_L + S_occ ≤ 1.33·S_h at the metal temperature of the occasional condition, S_occ by the equations of §320.2",
    clause: "§302.3.6(a)(1)",
    citation: "ASME B31.3-2022 §302.3.6(a) and (a)(1): the sum of the sustained stress S_L and the stresses of occasional loads shall not exceed 1.33 times the basic allowable stress at the metal temperature of the occasional condition; wind and earthquake need not act concurrently.",
    verified: true,
};
const OCCASIONAL_OTHER_K: CodeRef = CodeRef {
    equation: "§320.2 eqs.; ≤ k·S_h",
    formula: "S_L + S_occ ≤ k·S_h with a user k other than 1.33",
    clause: "user k (not §302.3.6(a)(1))",
    citation: "§302.3.6(a)(1) sets 1.33; another k is the user's input. Its basis (e.g. the alternative of §302.3.6(a)(2) for Elevated Temperature Fluid Service) has not been checked by the engine.",
    verified: false,
};
const HYDRO_HOOP: CodeRef = CodeRef {
    equation: "P_T·D/(2T_min) ≤ S_y",
    formula: "Hoop stress at the supplied test pressure on the minimum wall T(1 − mill tolerance) ≤ S_y at test temperature. This row does not verify the minimum test pressure.",
    clause: "§345.2.1(a); §345.4.2",
    citation: "ASME B31.3-2022 §345.2.1(a): if the test pressure would produce a circumferential or longitudinal stress (based on minimum pipe wall thickness) above the yield strength at test temperature, it may be reduced; §345.4.2 eq. (24) minimum test pressure.",
    verified: true,
};
const HYDRO_LONGITUDINAL: CodeRef = CodeRef {
    equation: "S_L,test ≤ 0.90·S_y",
    formula: "Longitudinal stress of the water-filled line at the test pressure ≤ 0.90·S_y. Bending uses the sustained index from the larger compiled in-plane and out-of-plane SIF.",
    clause: "engine criterion",
    citation:
        "Not a B31.3 requirement: an engine criterion stricter than the yield limit of §345.2.1(a).",
    verified: true,
};

/// One row of the per-element table.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ElementCheck {
    pub edge_id: EdgeId,
    pub element: String,
    pub check: CheckKind,
    pub code: CodeRef,
    /// Computed value (MPa, or mm for the wall thickness: the required t_m).
    pub computed: Option<f64>,
    /// Allowable (MPa, or mm for the wall thickness: the available T(1 − mill tol.)).
    pub allowable: Option<f64>,
    pub unit: String,
    pub ratio: Option<f64>,
    pub load_case: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub support_state: Option<String>,
    /// `(i_i, i_o)` used for the element.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sif: Option<[f64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sif_source: Option<String>,
    /// Separates missing load verification from a pending junction SIF.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub occasional_verified: Option<bool>,
    /// Reason an otherwise passing expansion or occasional row cannot be verified.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub incomplete_reason: Option<&'static str>,
    /// `None` when the check could not be evaluated (see `equation`).
    pub pass: Option<bool>,
}

/// B31J-2017 Table 1-1 item of a branch connection type.
fn tee_item(t: BranchType) -> &'static str {
    match t {
        BranchType::WeldingTee => "2.1",
        BranchType::ReinforcedTee => "2.2",
        BranchType::FabricatedTee => "2.3",
        BranchType::ExtrudedOutlet => "2.4",
        BranchType::ContourInsert => "2.5",
        BranchType::WeldedOnFitting => "2.6",
    }
}

/// Where the reported SIF comes from, with the ASME B31J-2017 Table 1-1 item. An undeclared
/// branch type is marked `*` (evaluated as item 2.3, the engine's conservative default).
pub fn sif_source_text(source: &SifSource) -> String {
    match *source {
        SifSource::StraightPipe => "straight pipe, i = 1 (§319.3.6)".into(),
        SifSource::Bend { flanged_ends: 0 } => "B31J T1-1 item 1.1 (bend/elbow)".into(),
        SifSource::Bend { flanged_ends } => format!(
            "B31J T1-1 item 1.1 (bend/elbow) × c, Note (2), {flanged_ends} flanged end{}",
            if flanged_ends == 1 { "" } else { "s" }
        ),
        SifSource::Miter { joints, closely_spaced, flanged_ends } => format!(
            "B31J T1-1 item {} ({} miter bend, {joints} joint{}){}",
            if closely_spaced { "1.2" } else { "1.3" },
            if closely_spaced { "closely spaced" } else { "widely spaced" },
            if joints == 1 { "" } else { "s" },
            if flanged_ends > 0 {
                format!(" × c, Note (2), {flanged_ends} flanged end{}", if flanged_ends == 1 { "" } else { "s" })
            } else {
                String::new()
            }
        ),
        SifSource::Tee {
            node_id,
            branch,
            branch_type,
        } => format!(
            "B31J T1-1 item {}{} (tee), node {node_id} {}",
            branch_type.map_or("2.3", tee_item),
            if branch_type.is_none() { "*" } else { "" },
            if branch { "branch" } else { "run" }
        ),
        SifSource::Reducer { node_id } => format!("B31J T1-1 item 3.1 (reducer), node {node_id}"),
        SifSource::Flange { node_id } => {
            format!("B31J T1-1 items 4.3–5.1 (flange), node {node_id}")
        }
    }
}

fn state_label(s: Option<SustainedSupportState>) -> Option<String> {
    s.map(|s| {
        match s {
            SustainedSupportState::Installed => "installed",
            SustainedSupportState::Operating => "operating (held)",
        }
        .to_string()
    })
}

/// Condition whose sustained case gives the edge's enveloped S_L.
fn sl_condition<'a>(eval: &'a CoupledEvaluation, e: &'a EdgeStressResult) -> Option<&'a str> {
    if let Some(end) = &e.sl_end {
        return Some(&end.condition_id);
    }
    // envelope_conditions copies the winning ratio verbatim. Its seed wins
    // ties, then the first matching condition in solve order.
    let governing = eval.stress.governing_condition_id.as_deref();
    let mut first = None;
    for c in &eval.stress.condition_stresses {
        if c.edges
            .iter()
            .any(|x| x.edge_id == e.edge_id && x.sl_ratio == e.sl_ratio)
        {
            let id = c.condition_id.as_str();
            if Some(id) == governing {
                return Some(id);
            }
            first.get_or_insert(id);
        }
    }
    first
}

/// Every check of every element, in network edge order. Returns no checks
/// if the evaluation cannot be associated with this network.
pub fn element_checks(
    net: &PipingNetwork,
    eval: &CoupledEvaluation,
    extras: &ReportExtras,
) -> Vec<ElementCheck> {
    if !eval.stress.matches_network(net) {
        return Vec::new();
    }
    matched_element_checks(net, eval, extras)
}

// The report already validated the whole network before emitting its first table.
pub(crate) fn matched_element_checks(
    net: &PipingNetwork,
    eval: &CoupledEvaluation,
    extras: &ReportExtras,
) -> Vec<ElementCheck> {
    let stress = &eval.stress;
    let governing = stress
        .governing_condition_id
        .clone()
        .or_else(|| net.conditions.first().map(|c| c.id.clone()))
        // solve_stress synthesizes DEFAULT for a network without operating cases.
        .unwrap_or_else(|| "DEFAULT".into());
    let mut rows = Vec::new();
    let ranges_verified = stress.ranges_verified_for(net);
    let ignored_bends = stress.ignored_bends_for_review();
    for edge in &net.edges {
        let first = rows.len();
        let Some(es) = stress.edges.iter().find(|e| e.edge_id == edge.id) else {
            continue;
        };
        let element = edge.name.clone().unwrap_or_else(|| format!("E{}", edge.id));
        let row = |check: CheckKind, code: CodeRef| ElementCheck {
            edge_id: edge.id,
            element: element.clone(),
            check,
            code,
            computed: None,
            allowable: None,
            unit: "MPa".into(),
            ratio: None,
            load_case: String::new(),
            support_state: None,
            sif: None,
            sif_source: None,
            occasional_verified: None,
            incomplete_reason: None,
            pass: None,
        };

        // Wall thickness under external pressure.
        if let Some(x) = &es.external_pressure {
            let mut ext = row(CheckKind::WallThickness, WALL_EXTERNAL);
            ext.unit = "kPa".into();
            ext.load_case = format!(
                "external pressure, chart {}, A = {:.3e}, B = {:.1} MPa",
                x.chart.label(),
                x.factor_a,
                x.factor_b_mpa
            );
            ext.computed = Some(x.external_kpa);
            ext.allowable = Some(x.allowable_kpa);
            ext.ratio = (x.allowable_kpa > 0.0).then(|| x.external_kpa / x.allowable_kpa);
            ext.pass = Some(x.pass);
            rows.push(ext);
        }

        // Wall thickness.
        let mut wall = match &es.pressure_design {
            Some(d) if d.intrados_i > 1.0 => row(CheckKind::WallThickness, WALL_BEND),
            Some(_) => row(CheckKind::WallThickness, WALL_STRAIGHT),
            None => row(CheckKind::WallThickness, WALL_OUT_OF_RANGE),
        };
        wall.unit = "mm".into();
        wall.load_case = "pressure design, governing condition".into();
        if let Some(d) = &es.pressure_design {
            wall.computed = Some(d.tm_m * 1000.0);
            wall.allowable = Some(d.available_m * 1000.0);
            wall.ratio = (d.available_m > 0.0).then(|| d.tm_m / d.available_m);
            wall.pass = d.pass;
        }
        // A line only under external pressure has no internal pressure design row.
        if es.pressure_design.is_some() || es.external_pressure.is_none() {
            rows.push(wall);
        }
        if let Some(m) = &es.miter_pressure {
            let mut miter = row(CheckKind::WallThickness, WALL_MITER);
            miter.unit = "kPa".into();
            miter.load_case = format!(
                "pressure design, miter bend ({} joint{}, θ = {:.1}°), governing condition",
                m.joints,
                if m.joints == 1 { "" } else { "s" },
                m.cut_angle_deg
            );
            miter.computed = Some(m.pressure_kpa);
            miter.allowable = m.pm_kpa;
            miter.ratio = m.pm_kpa.filter(|&pm| pm > 0.0).map(|pm| m.pressure_kpa / pm);
            miter.pass = m.pass;
            rows.push(miter);
        }

        let sif = Some([es.sif_in_plane, es.sif_out_plane]);
        let sif_source = Some(sif_source_text(&es.sif_source));

        // Sustained.
        let mut sl = row(CheckKind::Sustained, SUSTAINED);
        sl.computed = Some(es.sl_mpa);
        sl.allowable = Some(es.sh_mpa);
        sl.ratio = Some(es.sl_ratio);
        sl.pass = stress.sif_check(edge, es.sl_ratio <= 1.0);
        sl.load_case = format!(
            "SUS (W + P), condition {}",
            sl_condition(eval, es).unwrap_or(governing.as_str())
        );
        sl.support_state = state_label(es.sl_support_state);
        sl.sif = sif;
        sl.sif_source = sif_source.clone();
        rows.push(sl);

        // Displacement stress range.
        let mut se = row(CheckKind::Expansion, EXPANSION);
        se.computed = Some(es.se_mpa);
        se.allowable = Some(es.sa_mpa);
        se.ratio = Some(es.se_ratio);
        se.pass = stress.sif_check(edge, es.se_ratio <= 1.0);
        if !ranges_verified && se.pass != Some(false) {
            se.incomplete_reason = Some(if se.pass.is_none() { "range and SIF" } else { "range" });
            se.pass = None;
        }
        se.load_case = match &es.se_range {
            Some(r) => format!(
                "EXP: {} → condition {}",
                r.from_condition
                    .as_deref()
                    .map_or("installed".to_string(), |c| format!("condition {c}")),
                r.to_condition
            ),
            None => format!(
                "EXP = OPE − SUS, condition {}",
                es.se_end.as_ref().map_or(governing.as_str(), |end| &end.condition_id)
            ),
        };
        if let Some(n) = es.se_equivalent_cycles {
            se.load_case.push_str(&format!("; f from N = {n} equivalent cycles, eq. (1d)"));
        }
        if let Some(s) = &es.sa_sustained {
            let state = state_label(s.support_state).map_or(String::new(), |l| format!(", {l}"));
            se.load_case.push_str(&format!(
                "; S_A takes S_L = {:.1} MPa of condition {}{state}, eq. (1b)",
                s.sl_mpa, s.condition_id
            ));
        }
        se.support_state = state_label(es.se_support_state).map(|s| format!("SUS {s}"));
        se.sif = sif;
        se.sif_source = sif_source;
        rows.push(se);

        // An omitted bend changes the stiffness used for the entire static solution.
        // Leave independently evaluated occasional and hydrotest results to their own checks.
        if !ignored_bends.is_empty() {
            for r in &mut rows[first..] {
                if r.pass == Some(false) {
                    continue;
                }
                r.incomplete_reason = Some(match r.incomplete_reason {
                    Some("range and SIF") => "range, ignored bend and SIF",
                    Some("range") => "range and ignored bend",
                    _ if r.pass.is_none() && r.sif.is_some() => "ignored bend and SIF",
                    _ => "ignored bend",
                });
                r.pass = None;
            }
        }

        // Occasional cases.
        for occ in &extras.occasional {
            let Some(oe) = occ.edges.iter().find(|x| x.edge_id == edge.id) else {
                continue;
            };
            let code = if (occ.k_factor - 1.33).abs() > 1e-9 {
                OCCASIONAL_OTHER_K
            } else {
                OCCASIONAL
            };
            let mut r = row(CheckKind::Occasional, code);
            let verified = occ.verified && occ.unverified_sif_nodes.is_empty() && occ.ignored_bend_nodes.is_empty();
            let ignored = occ.ignored_bend_nodes.contains(&edge.from) || occ.ignored_bend_nodes.contains(&edge.to);
            let pending = occ.unverified_sif_nodes.contains(&edge.from) || occ.unverified_sif_nodes.contains(&edge.to);
            r.occasional_verified = Some(verified);
            r.computed = Some(oe.total_stress_mpa);
            r.allowable = Some(oe.allowable_mpa);
            r.ratio = Some(oe.ratio);
            r.pass = if oe.ratio > 1.0 {
                Some(false)
            } else if ignored || pending {
                r.incomplete_reason = Some(if ignored && pending {
                    "ignored bend and SIF"
                } else if ignored {
                    "ignored bend"
                } else {
                    "SIF"
                });
                None
            } else if verified {
                stress.sif_check(edge, oe.passed)
            } else {
                None
            };
            r.load_case = format!("SUS + OCC \"{}\", k = {:.2}", occ.case_name, occ.k_factor);
            if !verified {
                r.load_case.push_str(" (unverified occasional result)");
            }
            r.sif = Some([es.sif_in_plane, es.sif_out_plane]);
            r.sif_source = Some(sif_source_text(&es.sif_source));
            rows.push(r);
        }

        // Hydrostatic test.
        if let Some(h) = &extras.hydrotest {
            if let Some(he) = h.edges.iter().find(|x| x.edge_id == edge.id) {
                let case = format!(
                    "Hydrotest, P_T = {:.1} kPa, water filled, ambient",
                    h.test_pressure_pa / 1000.0
                );
                let mut hoop = row(CheckKind::HydrotestHoop, HYDRO_HOOP);
                hoop.computed = Some(he.hoop_mpa);
                hoop.allowable = Some(he.hoop_allowable_mpa);
                hoop.ratio = Some(he.hoop_ratio);
                hoop.pass = Some(he.hoop_ratio <= 1.0);
                hoop.load_case = case.clone();
                rows.push(hoop);
                let mut long = row(CheckKind::HydrotestLongitudinal, HYDRO_LONGITUDINAL);
                long.computed = Some(he.sl_hydro_mpa);
                long.allowable = Some(he.sl_allowable_mpa);
                long.ratio = Some(he.sl_ratio);
                // The hydrotest has its own compiled geometry and junction checks.
                // A missing review flag in an older result cannot supply verification.
                let ignored = !h.ignored_bend_nodes.is_empty();
                let pending = h.unverified_sif_nodes.contains(&edge.from)
                    || h.unverified_sif_nodes.contains(&edge.to);
                long.pass = if he.sl_ratio > 1.0 {
                    Some(false)
                } else if ignored || pending || !he.longitudinal_verified
                    || (!h.verified && h.unverified_sif_nodes.is_empty())
                {
                    long.incomplete_reason = Some(match (ignored, pending) {
                        (true, true) => "ignored bend and SIF",
                        (true, false) => "ignored bend",
                        (false, true) => "SIF",
                        (false, false) => "hydrotest verification",
                    });
                    None
                } else {
                    Some(he.sl_ratio <= 1.0)
                };
                long.load_case = case;
                rows.push(long);
            }
        }
    }
    rows
}

fn cell(v: Option<f64>, decimals: usize) -> String {
    v.filter(|x| x.is_finite())
        .map_or("—".into(), |x| format!("{x:.decimals$}"))
}

fn esc(s: &str) -> String {
    s.replace('|', "\\|")
}

/// Writes the per-element code compliance section of the Markdown report.
pub fn write_clause_section(out: &mut String, rows: &[ElementCheck], extras: &ReportExtras) {
    let _ = writeln!(out, "### Code Compliance by Element (ASME B31.3-2022)");
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "One row per check and element: the equation and clause that apply (written out in the legend below), the computed value against its allowable, the governing load case and support state, and the stress intensification factors i_i / i_o with their source (B31J T1-1 = ASME B31J-2017 Table 1-1). Wall thickness rows compare the required t_m with the available wall T(1 − mill tolerance), in mm. Citations marked † have not been checked against the text of the standard."
    );
    let _ = writeln!(out);
    if extras.occasional.is_empty() {
        let _ = writeln!(
            out,
            "_No occasional load case was run with this report (ASME B31.3 §302.3.6)._  "
        );
    }
    if let Some(h) = &extras.hydrotest {
        if !h.ignored_bend_nodes.is_empty() {
            let nodes = h.ignored_bend_nodes.iter().map(|n| format!("N{n}")).collect::<Vec<_>>().join(", ");
            let _ = writeln!(out, "**Hydrotest:** Ignored bend radii at {nodes}. All longitudinal checks require review.  ");
        }
        if !h.unverified_sif_nodes.is_empty() {
            let nodes = h.unverified_sif_nodes.iter().map(|n| format!("N{n}")).collect::<Vec<_>>().join(", ");
            let _ = writeln!(out, "**Hydrotest:** Unverified junction SIFs at {nodes}. Review longitudinal checks on the incident runs.  ");
        }
        if !h.verified && h.ignored_bend_nodes.is_empty() && h.unverified_sif_nodes.is_empty() {
            let _ = writeln!(out, "**Hydrotest:** Longitudinal verification unavailable. Recalculate the test.  ");
        }
        let _ = writeln!(out);
    } else {
        let _ = writeln!(
            out,
            "_No hydrostatic test check was run with this report (ASME B31.3 §345)._"
        );
    }
    if extras.occasional.is_empty() || extras.hydrotest.is_none() {
        let _ = writeln!(out);
    }
    let _ = writeln!(
        out,
        "| Element | Check | Equation | Clause | Computed | Allowable | Unit | Ratio | Load case | Support state | i_i / i_o | SIF source | Status |"
    );
    let _ = writeln!(
        out,
        "|---|---|---|---|---:|---:|---|---:|---|---|---:|---|---|"
    );
    let mut used: Vec<CodeRef> = Vec::new();
    for r in rows {
        if !used.contains(&r.code) {
            used.push(r.code);
        }
        let status = match r.pass {
            Some(true) => "PASS",
            Some(false) => "**FAIL**",
            None if r.incomplete_reason == Some("range, ignored bend and SIF") => "INCOMPLETE (range, ignored bend and SIF)",
            None if r.incomplete_reason == Some("range and ignored bend") => "INCOMPLETE (range and ignored bend)",
            None if r.incomplete_reason == Some("range and SIF") => "INCOMPLETE (range and SIF)",
            None if r.incomplete_reason == Some("range") => "INCOMPLETE (range)",
            None if r.incomplete_reason == Some("SIF") => "INCOMPLETE (SIF)",
            None if r.incomplete_reason == Some("ignored bend") => "INCOMPLETE (ignored bend)",
            None if r.incomplete_reason == Some("ignored bend and SIF") => "INCOMPLETE (ignored bend and SIF)",
            None if r.occasional_verified == Some(false) => "INCOMPLETE",
            None if r.check == CheckKind::HydrotestLongitudinal => "INCOMPLETE (hydrotest verification)",
            None if r.sif.is_some() => "INCOMPLETE (SIF)",
            None => "NOT EVALUATED",
        };
        let decimals = if r.unit == "mm" { 3 } else { 2 };
        let _ = writeln!(
            out,
            "| {} | {} | {} | {}{} | {} | {} | {} | {} | {} | {} | {} | {} | {} |",
            esc(&r.element),
            r.check.label(),
            esc(r.code.equation),
            esc(r.code.clause),
            if r.code.verified { "" } else { " †" },
            cell(r.computed, decimals),
            cell(r.allowable, decimals),
            r.unit,
            cell(r.ratio, 3),
            esc(&r.load_case),
            r.support_state.as_deref().unwrap_or("—"),
            r.sif
                .map_or("—".into(), |[a, b]| format!("{a:.3} / {b:.3}")),
            r.sif_source.as_deref().map_or("—".into(), esc),
            status
        );
    }
    let _ = writeln!(out);
    let _ = writeln!(out, "**Legend: equations and clauses**");
    let _ = writeln!(out);
    let _ = writeln!(out, "| Equation | Criterion | Citation |");
    let _ = writeln!(out, "|---|---|---|");
    for c in &used {
        let _ = writeln!(
            out,
            "| {} | {} | {}{} |",
            esc(c.equation),
            esc(c.formula),
            esc(c.citation),
            if c.verified { "" } else { " †" }
        );
    }
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "Support state: _installed_ is the sustained case with every support as it settles under the sustained loads; _operating (held)_ keeps the support state of the operating case (supports that lift off in operation are inactive). S_L takes the larger of the two (§302.3.5(d)); S_E the larger of the ranges from either."
    );
    if rows
        .iter()
        .any(|r| r.sif_source.as_deref().is_some_and(|s| s.contains('*')))
    {
        let _ = writeln!(
            out,
            "\\* Branch type not declared in the model: evaluated as B31J-2017 Table 1-1 item 2.3 (fabricated tee), the engine's conservative default. This default is not a B31J rule; declare the branch type."
        );
    }
    let _ = writeln!(out);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::examples::pump_to_vessel_example;
    use crate::html::render_html_report;
    use crate::report::render_markdown_report_with;
    use piping_optimize::{evaluate_coupled, CoupledConstraints};
    use piping_stress::occasional::{solve_hydrotest, solve_occasional, OccasionalLoadCase};

    fn evaluated() -> (PipingNetwork, CoupledEvaluation) {
        let net = pump_to_vessel_example();
        let eval =
            evaluate_coupled(&net, &CoupledConstraints::default()).expect("coupled evaluation");
        (net, eval)
    }

    #[test]
    fn every_stress_edge_gets_wall_sustained_and_expansion_rows_with_verified_clauses() {
        let (net, eval) = evaluated();
        let rows = element_checks(&net, &eval, &ReportExtras::default());
        for es in &eval.stress.edges {
            let of_edge: Vec<_> = rows.iter().filter(|r| r.edge_id == es.edge_id).collect();
            let kinds: Vec<_> = of_edge.iter().map(|r| r.check).collect();
            assert_eq!(
                kinds,
                [
                    CheckKind::WallThickness,
                    CheckKind::Sustained,
                    CheckKind::Expansion
                ]
            );
            let sl = of_edge[1];
            assert_eq!(sl.computed, Some(es.sl_mpa));
            assert_eq!(sl.allowable, Some(es.sh_mpa));
            assert_eq!(sl.ratio, Some(es.sl_ratio));
            assert_eq!(sl.sif, Some([es.sif_in_plane, es.sif_out_plane]));
            let se = of_edge[2];
            assert_eq!(se.computed, Some(es.se_mpa));
            assert_eq!(se.allowable, Some(es.sa_mpa));
            assert_eq!(se.pass, Some(es.se_ratio <= 1.0));
            let wall = of_edge[0];
            let d = es.pressure_design.expect("thin-wall pressure design");
            assert_eq!(wall.pass, d.pass);
            assert!((wall.computed.unwrap() - d.tm_m * 1000.0).abs() < 1e-12);
            assert_eq!(
                wall.code,
                if d.intrados_i > 1.0 {
                    WALL_BEND
                } else {
                    WALL_STRAIGHT
                }
            );
        }
        assert!(rows.iter().all(|r| r.code.verified));
        // Both bends and undeclared tees occur in the example, each with its B31J item.
        let sources: Vec<_> = rows
            .iter()
            .filter_map(|r| r.sif_source.as_deref())
            .collect();
        assert!(
            sources.iter().any(|s| s.starts_with("B31J T1-1 item 1.1")),
            "{sources:?}"
        );
        assert!(
            sources.iter().any(|s| s.starts_with("B31J T1-1 item 2.3*")),
            "{sources:?}"
        );
        assert!(
            sources.iter().any(|s| s.starts_with("straight pipe")),
            "{sources:?}"
        );
    }

    #[test]
    fn lateral_junction_withholds_the_occasional_case_and_identifies_the_affected_edges() {
        let mut net = pump_to_vessel_example();
        net.nodes.iter_mut().find(|n| n.id == 3).unwrap().position[0] += 0.35;
        let eval = evaluate_coupled(&net, &CoupledConstraints::default()).unwrap();
        let mut cases = vec![];
        for (name, accel) in [("Light", 0.01), ("Heavy", 40.)] {
            let case = OccasionalLoadCase::seismic(name, [accel, 0., 0.]);
            let occ = solve_occasional(&net, &net.conditions[0], &case, &Default::default()).unwrap();
            assert!(!occ.verified && !occ.passed && !occ.edges.is_empty());
            assert!(occ.edges.iter().all(|e| !e.passed));
            assert_eq!(occ.governing_ratio > 1., name == "Heavy");
            assert_eq!(serde_json::to_value(&occ).unwrap()["unverifiedSifNodes"], serde_json::json!([3]));
            cases.push(occ);
        }
        let extras = ReportExtras { occasional: cases, ..Default::default() };
        let md = render_markdown_report_with(&net, &eval, &extras);
        let light: Vec<_> = md.lines().filter(|s| s.contains("Light") && s.contains("SUS + OCC")).collect();
        assert!(!light.is_empty() && light.iter().all(|s| s.contains("INCOMPLETE")));
        assert_eq!(light.iter().filter(|s| s.contains("INCOMPLETE (SIF)")).count(),
            net.edges.iter().filter(|e| e.from == 3 || e.to == 3).count());
        assert!(md.lines().any(|s| s.contains("Heavy") && s.contains("**FAIL**")));
    }

    #[test]
    fn ignored_bends_are_distinct_from_unverified_sifs_and_overloads() {
        let mut net = pump_to_vessel_example();
        net.nodes.iter_mut().find(|n| n.id == 2).unwrap().support = piping_ir::SupportKind::Rest { friction: 0. };
        net.nodes.iter_mut().find(|n| n.id == 3).unwrap().position[0] += 0.35;
        let eval = evaluate_coupled(&net, &CoupledConstraints::default()).unwrap();
        let mut extras = ReportExtras::default();
        for (name, accel) in [("Light", 0.01), ("Heavy", 40.)] {
            let case = OccasionalLoadCase::seismic(name, [accel, 0., 0.]);
            let occ = solve_occasional(&net, &net.conditions[0], &case, &Default::default()).unwrap();
            assert!(!occ.verified && !occ.passed);
            assert_eq!(occ.ignored_bend_nodes, [2].into_iter().collect());
            assert_eq!(occ.unverified_sif_nodes, [3].into_iter().collect());
            extras.occasional.push(occ);
        }
        let md = render_markdown_report_with(&net, &eval, &extras);
        for status in ["INCOMPLETE (ignored bend)", "INCOMPLETE (ignored bend and SIF)", "INCOMPLETE (SIF)"] {
            assert!(md.lines().any(|s| s.contains("Light") && s.contains(status)));
        }
        assert!(md.lines().any(|s| s.contains("Heavy") && s.contains("**FAIL**")));
    }

    #[test]
    fn verified_occasional_with_missing_sif_preserves_the_reason() {
        let (net, mut eval) = evaluated();
        let case = OccasionalLoadCase::seismic("Pending junction", [0.01, 0., 0.]);
        let mut occ = solve_occasional(&net, &net.conditions[0], &case, &Default::default()).unwrap();
        assert!(occ.verified);
        occ.edges[0].ratio = 0.8;
        occ.edges[0].passed = true;
        let edge = net.edges.iter().find(|edge| edge.id == occ.edges[0].edge_id).unwrap();
        eval.stress.unverified_sif_nodes.insert(edge.from);
        let extras = ReportExtras { occasional: vec![occ], ..Default::default() };
        let md = render_markdown_report_with(&net, &eval, &extras);
        assert!(md.lines().any(|s| s.contains("Pending junction") && s.contains("INCOMPLETE (SIF)")));
    }

    #[test]
    fn unverified_occasional_loads_retain_overloads_without_a_passing_row() {
        let (net, eval) = evaluated();
        let case = OccasionalLoadCase::seismic("Unverified seismic", [0.1, 0., 0.]);
        let mut occ = solve_occasional(&net, &net.conditions[0], &case, &Default::default()).unwrap();
        occ.invalidate_for_mesh_limit();
        occ.edges[0].ratio = 0.8;
        occ.edges[0].passed = true; // stale flag from a legacy producer
        occ.edges[1].ratio = 1.2;
        let extras = ReportExtras { occasional: vec![occ], ..Default::default() };
        let rows = element_checks(&net, &eval, &extras);
        let row = |i: usize| rows.iter().find(|r| r.check == CheckKind::Occasional
            && r.edge_id == extras.occasional[0].edges[i].edge_id).unwrap();
        assert_eq!(row(0).pass, None);
        assert_eq!(row(1).pass, Some(false));
        let md = render_markdown_report_with(&net, &eval, &extras);
        let lines: Vec<_> = md.lines().filter(|s| s.contains("unverified occasional result")).collect();
        assert!(lines.iter().any(|s| s.contains("INCOMPLETE")));
        assert!(lines.iter().any(|s| s.contains("**FAIL**")));
        assert!(lines.iter().all(|s| !s.contains("PASS")));
        assert!(render_html_report(&net, &eval, &extras).contains("unverified occasional result"));
    }

    #[test]
    fn hydrotest_ignored_bend_holds_the_longitudinal_model_but_keeps_each_overload() {
        let example: serde_json::Value = serde_json::from_str(
            include_str!("../../../docs/examples/rotation-bend.json")
        ).unwrap();
        let mut net: PipingNetwork = serde_json::from_value(example["network"].clone()).unwrap();
        // E1 has the modelled bend at N2. E2 requests another radius at the terminal N3.
        for (span, pressure, hoop, long) in [
            (2., 2e6, Some(true), None),
            (2., 25e6, Some(false), None),
            (24., 2e6, Some(true), Some(false)),
        ] {
            net.nodes.iter_mut().find(|n| n.id == 3).unwrap().position[1] = span;
            let eval = evaluate_coupled(&net, &Default::default()).unwrap();
            let hydro = solve_hydrotest(&net, pressure, &Default::default()).unwrap();
            assert_eq!(hydro.ignored_bend_nodes, [3].into_iter().collect());
            assert!(hydro.unverified_sif_nodes.is_empty());
            assert!(!hydro.verified && !hydro.passed);
            assert!(hydro.edges.iter().all(|e| !e.longitudinal_verified && !e.passed));
            let extras = ReportExtras { hydrotest: Some(hydro), ..Default::default() };
            let rows = element_checks(&net, &eval, &extras);
            for edge in &net.edges {
                let row = |kind| rows.iter().find(|r| r.check == kind && r.edge_id == edge.id).unwrap();
                let h = row(CheckKind::HydrotestHoop);
                let l = row(CheckKind::HydrotestLongitudinal);
                assert_eq!(h.pass, hoop);
                assert_eq!(h.incomplete_reason, None);
                assert_eq!(l.pass, long);
                assert_eq!(l.incomplete_reason, long.is_none().then_some("ignored bend"));
            }
            let md = render_markdown_report_with(&net, &eval, &extras);
            assert!(md.contains("**Hydrotest:** Ignored bend radii at N3."));
            let expected = if long.is_none() { "INCOMPLETE (ignored bend)" } else { "**FAIL**" };
            assert!(md.lines().any(|s| s.contains("| Hydrotest longitudinal |") && s.contains(expected)));
        }
    }

    #[test]
    fn hydrotest_uses_its_own_junctions_and_keeps_both_review_reasons() {
        let mut net = pump_to_vessel_example();
        net.nodes.iter_mut().find(|n| n.id == 3).unwrap().position[0] += 0.35;
        for supported in [false, true] {
            if supported {
                net.nodes.iter_mut().find(|n| n.id == 2).unwrap().support = piping_ir::SupportKind::Rest { friction: 0. };
            }
            let hydro = solve_hydrotest(&net, 2e6, &Default::default()).unwrap();
            assert_eq!(hydro.unverified_sif_nodes, [3].into_iter().collect());
            assert!(!hydro.passed && !hydro.verified && hydro.governing_ratio < 1.);
            let mut eval = evaluate_coupled(&net, &Default::default()).unwrap();
            // The operating result must neither clear N3 nor invent a hydrotest hold at N1.
            eval.stress.unverified_sif_nodes = [1].into_iter().collect();
            let extras = ReportExtras { hydrotest: Some(hydro), ..Default::default() };
            let rows = element_checks(&net, &eval, &extras);
            for edge in &net.edges {
                let incident = edge.from == 3 || edge.to == 3;
                let verified = !supported && !incident;
                let he = extras.hydrotest.as_ref().unwrap().edges.iter().find(|h| h.edge_id == edge.id).unwrap();
                assert_eq!(he.longitudinal_verified, verified);
                assert_eq!(he.passed, verified);
                let r = rows.iter().find(|r| r.edge_id == edge.id && r.check == CheckKind::HydrotestLongitudinal).unwrap();
                assert_eq!(r.pass, verified.then_some(true));
                assert_eq!(r.incomplete_reason, match (supported, incident) {
                    (true, true) => Some("ignored bend and SIF"),
                    (true, false) => Some("ignored bend"),
                    (false, true) => Some("SIF"),
                    (false, false) => None,
                });
            }
        }
    }

    #[test]
    fn hydrotest_legacy_rows_cannot_supply_longitudinal_verification() {
        let (net, eval) = evaluated();
        let hydro = solve_hydrotest(&net, 2e6, &Default::default()).unwrap();
        assert!(hydro.verified && hydro.passed);
        let mut legacy = serde_json::to_value(hydro).unwrap();
        legacy.as_object_mut().unwrap().remove("verified");
        for edge in legacy["edges"].as_array_mut().unwrap() {
            edge.as_object_mut().unwrap().remove("longitudinalVerified");
        }
        let extras = ReportExtras {
            hydrotest: Some(serde_json::from_value(legacy).unwrap()), ..Default::default()
        };
        let rows = element_checks(&net, &eval, &extras);
        for row in rows {
            match row.check {
                CheckKind::HydrotestHoop => assert_eq!(row.pass, Some(true)),
                CheckKind::HydrotestLongitudinal => {
                    assert_eq!(row.pass, None);
                    assert_eq!(row.incomplete_reason, Some("hydrotest verification"));
                }
                _ => {}
            }
        }
    }

    #[test]
    fn occasional_and_hydrotest_rows_follow_their_results() {
        let (net, eval) = evaluated();
        let opts = piping_stress::StressOptions::default();
        let case = OccasionalLoadCase::seismic("Seismic +X", [0.3, 0.0, 0.0]);
        let occ = solve_occasional(&net, &net.conditions[0], &case, &opts).unwrap();
        let mut other_k = case.clone();
        other_k.k_factor = Some(1.5);
        let occ_k = solve_occasional(&net, &net.conditions[0], &other_k, &opts).unwrap();
        let hydro = solve_hydrotest(&net, 2.0e6, &opts).unwrap();
        let extras = ReportExtras {
            occasional: vec![occ.clone(), occ_k],
            hydrotest: Some(hydro.clone()),
        };
        let rows = element_checks(&net, &eval, &extras);
        let e = occ.edges[0].edge_id;
        let occ_rows: Vec<_> = rows
            .iter()
            .filter(|r| r.edge_id == e && r.check == CheckKind::Occasional)
            .collect();
        assert_eq!(occ_rows.len(), 2);
        assert_eq!(occ_rows[0].computed, Some(occ.edges[0].total_stress_mpa));
        assert_eq!(occ_rows[0].code, OCCASIONAL);
        assert!(
            !occ_rows[1].code.verified,
            "a k other than 1.33 is not the §302.3.6(a)(1) limit"
        );
        let h = &hydro.edges[0];
        let hoop = rows
            .iter()
            .find(|r| r.edge_id == h.edge_id && r.check == CheckKind::HydrotestHoop)
            .unwrap();
        assert_eq!(hoop.computed, Some(h.hoop_mpa));
        let long = rows
            .iter()
            .find(|r| r.edge_id == h.edge_id && r.check == CheckKind::HydrotestLongitudinal)
            .unwrap();
        assert_eq!(long.code.clause, "engine criterion");

        let md = render_markdown_report_with(&net, &eval, &extras);
        assert!(
            md.contains("### Code Compliance by Element (ASME B31.3-2022)"),
            "{md}"
        );
        assert!(md.contains("| §302.3.6(a)(1) |"), "{md}");
        assert!(md.contains("user k (not §302.3.6(a)(1)) †"), "{md}");
        assert!(md.contains("Not a B31.3 requirement"), "{md}");
        assert!(!md.contains("No hydrostatic test check was run"), "{md}");
        let html = render_html_report(&net, &eval, &extras);
        assert!(html.starts_with("<!doctype html>"));
        assert!(html.contains("<h3>Code Compliance by Element (ASME B31.3-2022)</h3>"));
        assert!(html.contains("@page"));
    }

    #[test]
    fn report_without_extras_says_what_was_not_run() {
        let (net, eval) = evaluated();
        let md = crate::report::render_markdown_report(&net, &eval);
        assert!(
            md.contains("No occasional load case was run with this report"),
            "{md}"
        );
        assert!(
            md.contains("No hydrostatic test check was run with this report"),
            "{md}"
        );
        // The legend writes out each criterion once.
        assert_eq!(
            md.matches("ASME B31.3-2022 §319.4.4(a) eq. (17);").count(),
            1,
            "{md}"
        );
    }
}
