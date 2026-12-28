//! Placement and matching of the Stabileo export of a support load sheet
//! (`piping_stress::stabileo_export`).

use std::collections::BTreeMap;

use piping_stress::stabileo_export::{
    parse_stabileo_model, stabileo_export, StabileoExport, StabileoExportOptions,
    StabileoPlacement, StabileoTarget,
};
use piping_stress::support_loads::{
    SheetAxes, SheetCategory, SheetLoadCase, SheetSupport, SupportLoadSheet,
};

/// A tiny structural model in Stabileo model code, written with the syntax read by `codeToModel`
/// in the original Stabileo format reference (`lambdaclass/stabileo` a0907d2, `web/src/lib/model/code/format.ts`):
/// header and `material` as in the example of format.ts:4-13; `node id x y z` (format.ts:300-306);
/// `member id frame nodeI nodeJ field=...` (format.ts:308-318); `support id node type`
/// (format.ts:330-336); `case id type "name"` (format.ts:338-344); `load type id field=...`
/// (format.ts:359-368).
///
/// A beam 10–11 along X at z = 5 on a column 12–10. Highest ids: node 12, case 1, load 7.
const RACK: &str = r#"stabileo-model 1
name "Rack"
mode 3d
material 1 name="S275" e=210000000 nu=0.3 rho=78.5 fy=275000

# Nodes: id x y z
node 10 0 0 5
node 11 6 0 5
node 12 0 0 0

# Members: id type nodeI nodeJ
member 20 frame 10 11 materialId=1 sectionId=1
member 21 frame 12 10 materialId=1 sectionId=1

# Supports: id node type
support 1 12 fixed3d

# Load cases: id type name
case 1 D "Dead load"

# Loads: type id fields
load nodal3d 7 nodeId=11 fx=0 fy=0 fz=-1 mx=0 my=0 mz=0 caseId=1
"#;

/// A sheet with the given support points and one load each, in the `Do` and `Af` columns plus
/// the `OPE` reference total (which is never exported).
fn sheet(points: &[[f64; 3]], load: [f64; 6]) -> SupportLoadSheet {
    let case = |id: &str, category, reference, action: Option<&str>| SheetLoadCase {
        id: id.into(),
        category,
        name: id.into(),
        method: String::new(),
        reference,
        action_category: action.map(str::to_string),
    };
    SupportLoadSheet {
        schema: "piping-support-loads/2".into(),
        network_name: "test".into(),
        condition_id: "OPE1".into(),
        condition_name: "Operating".into(),
        axes: SheetAxes {
            vertical_axis: "Z".into(),
            up: [0.0, 0.0, 1.0],
            description: String::new(),
        },
        units: BTreeMap::from([("force".into(), "kN".into()), ("moment".into(), "kN·m".into()), ("length".into(), "m".into())]),
        sign_convention: piping_stress::support_loads::SUPPORT_LOAD_SIGN.into(),
        cases: vec![
            case("Do", SheetCategory::OperatingDead, false, Some("permanent")),
            case("Af", SheetCategory::ThermalAnchor, false, Some("thermal")),
            case("OPE", SheetCategory::OperatingTotal, true, None),
        ],
        supports: points
            .iter()
            .enumerate()
            .map(|(i, &p)| SheetSupport {
                node_id: (i + 1) * 10,
                tag: format!("S{}", i + 1),
                support_type: "rest".into(),
                friction_coefficient: None,
                position_m: p,
                loads: vec![load, load, load],
                operating_reaction_factor: 1.0,
                line_stop_stiffness_kn_m: None,
                closure_residual: 0.0,
                vertical_seat: None,
                gaps: vec![],
            })
            .collect(),
        nonlinear_supports: false,
        superposable: true,
        converged: true,
        initial_stiffness_only: false,
        test_density_kg_m3: 998.2,
        notes: vec![],
        warnings: vec![],
    }
}

fn export(points: &[[f64; 3]], load: [f64; 6], options: StabileoExportOptions) -> StabileoExport {
    stabileo_export(&sheet(points, load), &options).expect("export")
}

fn with_model() -> StabileoExportOptions {
    StabileoExportOptions {
        structural_model: Some(RACK.into()),
        ..StabileoExportOptions::default()
    }
}

/// `key=value` of a line, as a number.
fn field(line: &str, key: &str) -> f64 {
    line.split_whitespace()
        .find_map(|t| t.strip_prefix(&format!("{key}=")))
        .unwrap_or_else(|| panic!("no {key} in {line}"))
        .parse()
        .unwrap()
}

fn close(label: &str, a: f64, b: f64) {
    assert!((a - b).abs() < 1e-9, "{label}: {a} vs {b}");
}

#[test]
fn placement_round_trip_moves_points_and_turns_force_components() {
    let p = StabileoPlacement {
        origin_m: [2.0, 3.0, 0.0],
        rotation_z_deg: 90.0,
        translation_m: [10.0, 20.0, 1.0],
    };
    // (5, 3, 4) is 3 m along +X from the pivot; a quarter turn puts it 3 m along +Y.
    assert_eq!(p.point([5.0, 3.0, 4.0]), [10.0, 23.0, 5.0]);
    // Fx → +Y, Fy → −X; Fz and Mz unchanged.
    assert_eq!(
        p.load([1.0, 2.0, 3.0, 4.0, 5.0, 6.0]),
        [-2.0, 1.0, 3.0, -5.0, 4.0, 6.0]
    );
    // The inverse placement (pivot at the translation, −90°, back to the origin) undoes it.
    let back = StabileoPlacement {
        origin_m: p.translation_m,
        rotation_z_deg: -90.0,
        translation_m: p.origin_m,
    };
    for q in [[5.0, 3.0, 4.0], [-1.25, 7.5, 0.3], [0.0, 0.0, 0.0]] {
        let r = back.point(p.point(q));
        for k in 0..3 {
            close("round trip", r[k], q[k]);
        }
    }
    // A non-quarter angle keeps lengths.
    let t = StabileoPlacement {
        rotation_z_deg: 30.0,
        ..StabileoPlacement::default()
    };
    let v = t.vector([3.0, 4.0, 0.0]);
    close("|v|", v[0].hypot(v[1]), 5.0);
    close(
        "angle",
        v[1].atan2(v[0]) - 4f64.atan2(3.0),
        30f64.to_radians(),
    );

    // The same placement applied by the export: node coordinates and load components.
    let e = export(
        &[[5.0, 3.0, 4.0]],
        [1.0, 2.0, 3.0, 4.0, 5.0, 6.0],
        StabileoExportOptions {
            placement: p.clone(),
            ..StabileoExportOptions::default()
        },
    );
    assert_eq!(e.supports[0].position_m, [10.0, 23.0, 5.0]);
    assert_eq!(e.supports[0].target, StabileoTarget::Free);
    assert!(e.merged_model.is_none());
    let lines: Vec<&str> = e.fragment.lines().collect();
    assert!(
        lines.contains(&"node 1 10 23 5 # S1 rest"),
        "{}",
        e.fragment
    );
    assert!(
        lines
            .iter()
            .any(|l| l.starts_with("# Placement: p' = Rz(90 deg)")),
        "{}",
        e.fragment
    );
    let load = lines
        .iter()
        .find(|l| l.starts_with("load nodal3d 1 "))
        .unwrap();
    for (k, v) in [
        ("fx", -2.0),
        ("fy", 1.0),
        ("fz", 3.0),
        ("mx", -5.0),
        ("my", 4.0),
        ("mz", 6.0),
    ] {
        close(k, field(load, k), v);
    }
}

#[test]
fn a_support_on_a_structural_node_loads_that_node() {
    // Plant coordinates 100 m off; the translation brings the support 3 mm from node 10.
    let e = export(
        &[[100.003, 50.0, 0.0]],
        [0.0, 0.0, -12.5, 0.0, 0.0, 0.0],
        StabileoExportOptions {
            placement: StabileoPlacement {
                translation_m: [-100.0, -50.0, 5.0],
                ..StabileoPlacement::default()
            },
            ..with_model()
        },
    );
    match &e.supports[0].target {
        StabileoTarget::Node {
            model_node_id,
            distance_m,
        } => {
            assert_eq!(*model_node_id, 10);
            close("distance", *distance_m, 0.003);
        }
        other => panic!("{other:?}"),
    }
    assert!(e.warnings.is_empty(), "{:?}", e.warnings);
    let merged = e.merged_model.as_deref().unwrap();
    // The model's own text comes first, unchanged.
    assert!(merged.starts_with(RACK.trim_end()));
    let appended = &merged[RACK.trim_end().len()..];
    // No new node; cases after case 1, loads after load 7.
    assert!(
        !appended.lines().any(|l| l.starts_with("node ")),
        "{appended}"
    );
    assert!(appended.contains(
        "\ncase 2 D \"Do: Do\" category=\"permanent\" alternatives=\"piping-dead-load\"\n"
    ));
    assert!(appended.contains("\ncase 3 T \"Af: Af\" category=\"thermal\"\n"));
    let at_node = appended.lines().find(|l| l.starts_with("load nodal3d 8 nodeId=10 ")).unwrap();
    close("Fz", field(at_node, "fz"), -12.5);
    close("My from 3 mm offset", field(at_node, "my"), 0.0375);
    close("Mx", field(at_node, "mx"), 0.0);
    close("Mz", field(at_node, "mz"), 0.0);
    assert!(
        appended.contains("\nload nodal3d 9 nodeId=10 "),
        "{appended}"
    );
    // The merged text is still a model whose ids are unique and whose references hold.
    let m = parse_stabileo_model(merged).unwrap();
    assert_eq!((m.max_case_id, m.max_load_id), (3, 9));
    // The fragment writes the node at node 10's exact coordinates, so that the paste welds it.
    assert!(
        e.fragment
            .lines()
            .any(|l| l.starts_with("node 1 0 0 5 # S1 rest -> model node 10 (3.0 mm)")),
        "{}",
        e.fragment
    );
}

#[test]
fn a_support_inside_a_beam_becomes_a_point_load_on_it() {
    // 1.5 m along beam 20 (6 m), 2 mm off its axis, with a moment.
    let e = export(
        &[[1.5, 0.002, 5.0]],
        [1.0, -2.0, -30.0, 0.5, 0.0, 0.25],
        with_model(),
    );
    match &e.supports[0].target {
        StabileoTarget::Member {
            member_id,
            node_i,
            node_j,
            a_m,
            length_m,
            fraction,
            distance_m,
        } => {
            assert_eq!((*member_id, *node_i, *node_j), (20, 10, 11));
            close("a", *a_m, 1.5);
            close("length", *length_m, 6.0);
            close("fraction", *fraction, 0.25);
            close("distance", *distance_m, 0.002);
        }
        other => panic!("{other:?}"),
    }
    let merged = e.merged_model.as_deref().unwrap();
    let point: Vec<&str> = merged
        .lines()
        .filter(|l| l.starts_with("load pointOnElement3d "))
        .collect();
    assert_eq!(point.len(), 2, "{merged}");
    assert_eq!(
        point[0],
        "load pointOnElement3d 8 elementId=20 a=1.5 frame=\"global\" px=1 py=-2 pz=-30 mx=0.44 my=0 mz=0.248 caseId=2"
    );
    // The fragment cannot load the existing member: its node is on the axis but loose, and the
    // warning says to use the merged model.
    assert!(
        e.fragment
            .lines()
            .any(|l| l.starts_with("node 1 1.5 0 5 # S1 rest -> member 20 at a=1.5 m")),
        "{}",
        e.fragment
    );
    assert!(
        e.warnings.iter().any(|w| w.contains("inside member 20")),
        "{:?}",
        e.warnings
    );
    parse_stabileo_model(merged).unwrap();
}

#[test]
fn a_support_far_from_the_structure_is_unmatched_and_warned() {
    // 1 m beside the beam.
    let e = export(
        &[[3.0, 1.0, 5.0]],
        [0.0, 0.0, -4.0, 0.0, 0.0, 0.0],
        with_model(),
    );
    match &e.supports[0].target {
        StabileoTarget::Unmatched { nearest_m } => close("nearest", nearest_m.unwrap(), 1.0),
        other => panic!("{other:?}"),
    }
    assert!(
        e.warnings
            .iter()
            .any(|w| w.starts_with("Support S1 at (3, 1, 5) m: no node or member within 5.0 mm")),
        "{:?}",
        e.warnings
    );
    let merged = e.merged_model.as_deref().unwrap();
    // A loose node after node 12 carries the load.
    assert!(merged.contains("\nnode 13 3 1 5 # S1 rest\n"), "{merged}");
    assert!(merged.contains("\nload nodal3d 8 nodeId=13 "), "{merged}");
    parse_stabileo_model(merged).unwrap();
}

#[test]
fn the_tolerance_is_the_attachment_boundary() {
    let at = |p: [f64; 3], tol: Option<f64>| {
        export(
            &[p],
            [0.0, 0.0, -1.0, 0.0, 0.0, 0.0],
            StabileoExportOptions {
                tolerance_m: tol,
                ..with_model()
            },
        )
        .supports[0]
            .target
            .clone()
    };
    // Past the free end of beam 20 (node 11 at x = 6): only the node can take it.
    assert!(matches!(
        at([6.0049, 0.0, 5.0], None),
        StabileoTarget::Node {
            model_node_id: 11,
            ..
        }
    ));
    assert!(matches!(
        at([6.0051, 0.0, 5.0], None),
        StabileoTarget::Unmatched { .. }
    ));
    assert!(matches!(
        at([6.0051, 0.0, 5.0], Some(0.006)),
        StabileoTarget::Node {
            model_node_id: 11,
            ..
        }
    ));
    // Off the axis of beam 20 at midspan.
    assert!(matches!(
        at([3.0, 0.0049, 5.0], None),
        StabileoTarget::Member { member_id: 20, .. }
    ));
    assert!(matches!(
        at([3.0, 0.0051, 5.0], None),
        StabileoTarget::Unmatched { .. }
    ));
    // A node within tolerance wins over the member it ends.
    assert!(matches!(
        at([0.004, 0.0, 5.0], None),
        StabileoTarget::Node {
            model_node_id: 10,
            ..
        }
    ));
    // Zero tolerance still takes an exact hit.
    assert!(matches!(
        at([3.0, 0.0, 5.0], Some(0.0)),
        StabileoTarget::Member { member_id: 20, .. }
    ));
}

#[test]
fn an_ineligible_member_can_still_be_within_tolerance() {
    let e = export(
        &[[0.0; 3]],
        [0.0, 0.0, -4.0, 0.0, 0.0, 0.0],
        StabileoExportOptions {
            structural_model: Some(
                "stabileo-model 1\nnode 1 -1 0 0\nnode 2 1 0 0\nmember 1 truss 1 2".into(),
            ),
            ..Default::default()
        },
    );
    assert!(matches!(e.supports[0].target, StabileoTarget::Unmatched { nearest_m: Some(0.0) }));
    for file in [&e.fragment, e.merged_model.as_ref().unwrap()] {
        assert!(file.contains("no eligible node or member within 5.0 mm (nearest geometry 0.0 mm)"), "{file}");
    }
}

#[test]
fn structural_model_errors_are_reported() {
    let bad = |text: &str| {
        stabileo_export(
            &sheet(&[[0.0; 3]], [0.0; 6]),
            &StabileoExportOptions {
                structural_model: Some(text.into()),
                ..StabileoExportOptions::default()
            },
        )
        .unwrap_err()
    };
    assert!(bad("").contains("structural model is empty"));
    assert!(bad(" \n\t").contains("structural model is empty"));
    assert!(bad("node 1 0 0 0\n").contains("stabileo-model 1"));
    assert!(bad("stabileo-model 1\nnode 1 0 0 0\nnode 1 1 0 0\n").contains("defined twice"));
    assert!(bad("stabileo-model 1\nnode 1 0 0 0\nmember 1 frame 1 2\n").contains("node 2"));
    assert!(bad("stabileo-model 1\nnode 1 x 0 0\n").contains("line 2"));
}

#[test]
fn structural_reference_uses_the_export_frame_and_omits_offset_members() {
    use piping_stress::stabileo_export::structural_preview;
    let text = format!("{RACK}\nmaterial 88 name=\"A36\"\nsection 1 name=\"Test steel\" shape=\"I\" h=0.3 b=0.15 tw=0.01 tf=0.02\nmember 22 frame 10 12 offset={{}}\nmember 23 frame 11 12 rollAngle=30 sectionId=1 materialId=88\n");
    let preview = structural_preview(&text).unwrap();
    assert_eq!(preview["skipped"], 1);
    assert_eq!(preview["materials"]["88"]["name"], "A36");
    assert_eq!(preview["members"][2]["attrs"]["materialId"], 88);
    assert_eq!(preview["members"][2]["nodeI"], 11);
    assert_eq!(preview["sections"]["1"]["shape"], "I");
    assert_eq!(preview["members"][2]["attrs"]["rollAngle"], 30);
    assert_eq!(preview["members"][2]["start"][0], 6.0);
    assert!(structural_preview("stabileo-model 1\nmode 2d").is_err());
}

#[test]
fn diagnostic_sheets_cannot_be_reexported_or_enveloped() {
    let good = sheet(&[[0., 0., 5.]], [1.; 6]);
    for initial in [false, true] {
        let mut blocked = good.clone();
        blocked.converged = initial;
        blocked.initial_stiffness_only = initial;
        let saved = serde_json::to_string(&blocked).unwrap();
        let reopened = serde_json::from_str(&saved).unwrap();
        assert!(stabileo_export(&reopened, &with_model()).is_err());
        assert!(piping_stress::support_loads::stabileo_fragment(&reopened, None).is_empty());
        assert!(piping_stress::support_loads::support_load_envelope(&[good.clone(), reopened]).is_err());
    }
}

#[test]
fn transfer_rotates_before_taking_the_seat_moment_in_both_files() {
    // Rotate the point to (3, 0, 5.24) and its force to (-3, 2, -4).
    let e = export(
        &[[0., -3., 5.24]],
        [2., 3., -4., 1., 2., 3.],
        StabileoExportOptions {
            placement: StabileoPlacement { rotation_z_deg: 90., ..Default::default() },
            tolerance_m: Some(0.25),
            ..with_model()
        },
    );
    for text in [e.fragment.as_str(), e.merged_model.as_deref().unwrap()] {
        let l = text.lines().find(|l| l.starts_with("load ") && !l.starts_with("load nodal3d 7 ")).unwrap();
        close("Mx", field(l, "mx"), -2.48);
        close("My", field(l, "my"), 0.28);
        close("Mz", field(l, "mz"), 3.);
    }
}

#[test]
fn both_files_retain_sheet_warnings_and_explain_offset_moments() {
    let mut s = sheet(&[[3., 0., 5.24]], [-16., 0., 0., 0., 0., 0.]);
    let warning = "N2 carries axial line-stop load [COOL OPE]\nnode 42 1 2 3";
    s.warnings.push(warning.into());
    let e = stabileo_export(&s, &StabileoExportOptions { tolerance_m: Some(0.25), ..with_model() }).unwrap();
    assert!(e.warnings.iter().any(|w| w == warning));
    for text in [e.fragment.as_str(), e.merged_model.as_deref().unwrap()] {
        assert!(text.contains("# Pipe warning: \"N2 carries axial line-stop load [COOL OPE]"));
        assert!(!text.lines().any(|line| line.starts_with("node 42 ")));
        assert!(text.contains("include offset x force"));
    }
}

#[test]
fn edited_sheets_cannot_change_load_basis_or_count_reference_totals_twice() {
    use piping_stress::support_loads::support_load_envelope;
    let original = sheet(&[[3., 0., 5.]], [1., 2., 3., 4., 5., 6.]);
    let reject = |edit: fn(&mut SupportLoadSheet)| {
        let mut bad = original.clone();
        edit(&mut bad);
        assert!(stabileo_export(&bad, &with_model()).is_err());
        assert!(support_load_envelope(&[bad]).is_err());
    };
    reject(|s| s.units.get_mut("moment").unwrap().push('m'));
    reject(|s| s.axes.up = [0., 1., 0.]);
    reject(|s| s.sign_convention = "support on pipe".into());
    reject(|s| s.cases[2].reference = false);
    reject(|s| s.cases[0].reference = true);
    reject(|s| s.cases[1].id = "OPE".into());
    reject(|s| s.cases[0].action_category = Some("wind".into()));
    reject(|s| s.supports.push(s.supports[0].clone()));
    reject(|s| s.supports[0].loads.clear());
    reject(|s| s.supports[0].loads[0][0] = f64::NAN);
    reject(|s| s.supports[0].position_m[0] = f64::INFINITY);
    reject(|s| {
        s.cases.push(s.cases[0].clone());
        s.supports[0].loads.push([0.; 6]);
    });
    let mut other = original.clone();
    assert!(support_load_envelope(&[original.clone(), other.clone()]).is_err());
    other.condition_id = "SECOND".into();
    assert!(support_load_envelope(&[original.clone(), other.clone()]).is_ok());
    other.supports[0].position_m[1] += 0.1;
    assert!(support_load_envelope(&[original, other]).is_err());
}

#[test]
fn a_support_needs_one_destination_at_the_selected_priority() {
    let loads = sheet(&[[3.0, 0.0, 5.0]], [0.0, 0.0, -1.0, 0.0, 0.0, 0.0]);
    let place = |extra: &str, tol| {
        stabileo_export(
            &loads,
            &StabileoExportOptions {
                structural_model: Some(format!("{RACK}\n{extra}")),
                tolerance_m: Some(tol),
                ..Default::default()
            },
        )
    };

    for (extra, tol, expected) in [
        ("node 91 3 0 5\nnode 92 3 0 5", 0.0, "nodes 91, 92"),
        (
            "node 92 3 0.001 5\nnode 91 3 -0.001 5",
            0.005,
            "nodes 91, 92",
        ),
        ("node 91 3 0 5\nnode 92 3 0.005 5", 0.005, "nodes 91, 92"),
        (
            "node 91 3 1 5\nnode 92 3 -1 5\nmember 22 frame 91 92",
            0.0,
            "members 20, 22",
        ),
        (
            "node 91 3 1 5.001\nnode 92 3 -1 5.001\nmember 22 frame 91 92",
            0.005,
            "members 20, 22",
        ),
    ] {
        let err = place(extra, tol).unwrap_err();
        assert!(
            err.contains("N10") && err.contains("S1") && err.contains(expected),
            "{err}"
        );
    }

    // A unique node still takes priority over a beam. A truss cannot take a point load.
    let ok = place(
        "node 91 3 0 5\nnode 92 3 0.0051 5\nmember 22 frame 91 92",
        0.005,
    )
    .unwrap();
    assert!(matches!(
        ok.supports[0].target,
        StabileoTarget::Node {
            model_node_id: 91,
            ..
        }
    ));
    let beam = place(
        "node 91 3 1 5\nnode 92 3 -1 5\nmember 22 truss 91 92",
        0.005,
    )
    .unwrap();
    assert!(matches!(
        beam.supports[0].target,
        StabileoTarget::Member { member_id: 20, .. }
    ));
}

#[test]
fn an_isolated_existing_node_requires_a_load_path_check() {
    let e = export(
        &[[3.0, 0.0, 5.0]],
        [0.0, 0.0, -1.0, 0.0, 0.0, 0.0],
        StabileoExportOptions {
            structural_model: Some(format!("{RACK}\nnode 91 3 0 5\n")),
            ..Default::default()
        },
    );
    assert!(matches!(
        e.supports[0].target,
        StabileoTarget::Node {
            model_node_id: 91,
            ..
        }
    ));
    assert!(e
        .warnings
        .iter()
        .any(|w| w.contains("S1") && w.contains("node 91 has no connected member")));
}
