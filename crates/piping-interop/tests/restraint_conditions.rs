//! Restraint conditions sharing a node in CAESAR II input: the import keeps each one or says
//! that it does not. All models are synthetic, in English units (in, lb, lb/in), Z up.
use piping_interop::{
    export_cii, import_caesar_input_xml, import_cii, import_pcf, ImportResult, ImportWarning,
};
use piping_ir::SupportKind;

const RIGID: f64 = 1.0e12;
const KN_M_PER_LB_IN: f64 = 0.175_126_83;

/// Neutral-file restraint codes used here.
const ANC: u8 = 1;
const X: u8 = 2;
const Z: u8 = 4;
const GUI: u8 = 8;
const LIM: u8 = 9;
const PLUS_Z: u8 = 15;

#[derive(Clone, Copy)]
struct Restraint {
    code: u8,
    stiffness: f64,
    gap: f64,
    friction: f64,
}

fn rigid(code: u8) -> Restraint {
    Restraint {
        code,
        stiffness: RIGID,
        gap: 0.0,
        friction: 0.0,
    }
}

fn row(values: &[f64]) -> String {
    values
        .iter()
        .map(|v| format!(" {v:>13}"))
        .collect::<String>()
        + "\n"
}

/// Two 100 in runs 10-20-30 along `axis`, anchored at 10, with `at_20` restraining node 20
/// and optionally one hanger there (rate in lb/in, cold load in lb).
fn cii(axis: usize, at_20: &[Restraint], hanger: Option<(f64, f64)>) -> String {
    let mut elements = String::new();
    let mut restraints = String::new();
    let mut pointer = 0.0;
    for (from, to, node, list) in [
        (10.0, 20.0, 10.0, &[rigid(ANC)][..]),
        (20.0, 30.0, 20.0, at_20),
    ] {
        let mut delta = [0.0; 3];
        delta[axis] = 100.0;
        elements += &row(&[from, to, delta[0], delta[1], delta[2], 4.5]);
        elements += &row(&[0.237, 0.0, 0.0, 300.0, 0.0, 0.0]);
        elements += &row(&[0.0; 6]);
        elements += &row(&[150.0, 0.0, 0.0, 0.0, 0.0, 0.0]);
        elements += &row(&[0.0, 0.0, 0.0, 2.95e7, 0.292, 0.283]);
        for _ in 5..12 {
            elements += &row(&[0.0; 6]);
        }
        pointer += 1.0;
        elements += &row(&[0.0, 0.0, 0.0, pointer, 0.0, 0.0]);
        elements += &row(&[0.0; 6]);
        elements += &row(&[0.0; 3]);
        for slot in 0..6 {
            let r = list.get(slot);
            restraints += &r.map_or_else(
                || row(&[0.0; 6]),
                |r| row(&[node, f64::from(r.code), r.stiffness, r.gap, r.friction, 0.0]),
            );
            restraints += &row(&[0.0; 3]);
            restraints += "           0\n           0\n";
        }
    }
    let mut misc = row(&[0.0; 2]) + &row(&[0.0; 6]) + &row(&[0.0; 5]);
    if let Some((rate, load)) = hanger {
        misc += &row(&[20.0]);
        misc += &row(&[rate, 0.0, 0.0, 0.0, load, 0.0]);
        misc += &row(&[0.0; 5]);
        misc += "           0\n           0\n";
        misc += &row(&[0.0; 4]);
        for value in [1.0, 0.0, 0.0, 0.0] {
            misc += &row(&[value]);
        }
    }
    misc += &(row(&[0.0; 6]) + &row(&[0.0, 0.0, 70.0]) + &row(&[0.0; 6]) + &row(&[0.0]));
    let hangers = f64::from(u8::from(hanger.is_some()));
    let control = row(&[2.0, 0.0, hangers, 0.0, 0.0, 0.0])
        + &row(&[0.0, 0.0, 0.0, 2.0, 0.0, 0.0])
        + &row(&[0.0, 0.0, 0.0, 0.0, 0.0, 1.0]);
    format!(
        "#$ VERSION\n{}#$ CONTROL\n{control}#$ ELEMENTS\n{elements}#$ RESTRANT\n{restraints}#$ MISCEL_1\n{misc}",
        row(&[5.0, 11.0, 0.0])
    )
}

fn import(axis: usize, at_20: &[Restraint]) -> ImportResult {
    let result = import_cii(&cii(axis, at_20, None)).unwrap();
    assert!(piping_ir::validate_network(&result.network).is_ok());
    result
}

fn support(result: &ImportResult) -> &SupportKind {
    &result.network.node(20).unwrap().support
}

fn warning<'a>(result: &'a ImportResult, code: &str) -> Option<&'a ImportWarning> {
    result.warnings.iter().find(|w| w.code == code)
}

fn translations(result: &ImportResult) -> [f64; 3] {
    match support(result) {
        SupportKind::Flexible { k_trans_kn_m, .. } => *k_trans_kn_m,
        other => panic!("expected a directional support, got {other:?}"),
    }
}

#[test]
fn guide_and_limit_stop_do_not_hold_a_horizontal_pipe_up() {
    for (axis, across) in [(0, 1), (1, 0)] {
        let result = import(axis, &[rigid(GUI), rigid(LIM)]);
        let k = translations(&result);
        assert!(k[axis] > 0.0 && k[across] > 0.0);
        assert_eq!(k[2], 0.0, "no restraint in the file is vertical");
        assert_eq!(
            result.network.stress_data.fixed_dofs[&20],
            [true, true, false, false, false, false]
        );
    }
}

#[test]
fn guide_beside_a_hanger_keeps_the_hanger_rate() {
    let result = import_cii(&cii(0, &[rigid(GUI)], Some((100.0, 500.0)))).unwrap();
    let k = translations(&result);
    assert_eq!(k[0], 0.0);
    assert!(k[1] > 1.0e8);
    assert!((k[2] - 100.0 * KN_M_PER_LB_IN).abs() < 1e-3, "{k:?}");
    assert!(!result.network.stress_data.fixed_dofs[&20][2]);
    // The preload of a combined hanger is still outside the model, and still reported.
    assert!(warning(&result, "ciiSupportApproximation")
        .unwrap()
        .message
        .contains("Cold preload"));
}

#[test]
fn guide_on_a_riser_still_holds_both_horizontal_directions() {
    let result = import(2, &[rigid(GUI), rigid(PLUS_Z)]);
    assert!(translations(&result).iter().all(|&k| k > 0.0));
    // The rest is taken as two-way here, which the import states.
    assert!(warning(&result, "ciiSupportApproximation")
        .unwrap()
        .message
        .contains("bilateral vertical restraint"));
}

#[test]
fn friction_without_a_place_in_the_support_is_reported() {
    let sliding = Restraint {
        friction: 0.3,
        ..rigid(Z)
    };
    let result = import(0, &[sliding]);
    assert!(matches!(support(&result), SupportKind::Flexible { .. }));
    let message = &warning(&result, "ciiFrictionLoss").unwrap().message;
    assert!(message.contains("20 Z (0.3)"), "{message}");
}

#[test]
fn friction_carried_by_the_support_is_not_reported() {
    let rest = Restraint {
        friction: 0.3,
        ..rigid(PLUS_Z)
    };
    for list in [&[rest][..], &[rest, rigid(GUI)], &[rest, rigid(LIM)]] {
        let result = import(0, list);
        assert!(matches!(
            support(&result),
            SupportKind::Rest { friction }
            | SupportKind::Guide { friction, .. }
            | SupportKind::LineStop { friction, .. } if *friction == 0.3
        ));
        assert!(warning(&result, "ciiFrictionLoss").is_none());
    }
}

#[test]
fn unequal_friction_coefficients_name_the_replaced_one() {
    let with = |code, friction| Restraint {
        friction,
        ..rigid(code)
    };
    let result = import(0, &[with(GUI, 0.1), with(PLUS_Z, 0.3)]);
    let message = &warning(&result, "ciiFrictionLoss").unwrap().message;
    assert!(
        message.contains("20 GUI (0.1, replaced by 0.3)"),
        "{message}"
    );
    assert!(!message.contains("+Z"), "{message}");
}

#[test]
fn stiffness_is_called_preserved_only_when_it_is() {
    let finite = |code| Restraint {
        stiffness: 5000.0,
        ..rigid(code)
    };
    let kept = import(0, &[finite(X)]);
    assert!((translations(&kept)[0] - 5000.0 * KN_M_PER_LB_IN).abs() < 1e-6);
    assert!(warning(&kept, "ciiStiffness").is_some());
    assert!(warning(&kept, "ciiStiffnessLoss").is_none());

    for (list, label) in [
        (vec![finite(PLUS_Z)], "20 +Z"),
        (vec![finite(ANC)], "20 ANC"),
        (vec![finite(GUI), rigid(PLUS_Z)], "20 GUI"),
        (vec![finite(X), rigid(X)], "20 X"),
    ] {
        let result = import(0, &list);
        let lost = warning(&result, "ciiStiffnessLoss").unwrap();
        assert!(lost.message.contains(label), "{}", lost.message);
        assert!(lost.line.is_some());
        assert!(warning(&result, "ciiStiffness").is_none(), "{label}");
    }
}

#[test]
fn skipped_restraint_is_not_called_preserved() {
    let guide = Restraint {
        stiffness: 5000.0,
        ..rigid(GUI)
    };
    let skewed = cii(0, &[guide], None).replace(
        &row(&[10.0, 20.0, 100.0, 0.0, 0.0, 4.5]),
        &row(&[10.0, 20.0, 100.0, 100.0, 0.0, 4.5]),
    );
    let result = import_cii(&skewed).unwrap();
    assert_eq!(support(&result), &SupportKind::Free);
    assert!(warning(&result, "ciiSkewed").is_some());
    assert!(warning(&result, "ciiStiffness").is_none());
}

#[test]
fn anchor_gap_is_reported() {
    let result = import(
        0,
        &[Restraint {
            gap: 0.5,
            ..rigid(ANC)
        }],
    );
    assert_eq!(support(&result), &SupportKind::Anchor);
    let message = &warning(&result, "ciiGap").unwrap().message;
    assert!(message.contains("20 ANC (12.70 mm)"), "{message}");
}

#[test]
fn xml_input_reports_the_same_losses() {
    let units: String = [
        "LENGTH",
        "FORCE",
        "MASS",
        "MOMENT",
        "STRESS",
        "PRESSURE",
        "EMOD",
        "PDENS",
        "IDENS",
        "FDENS",
        "TRANS_STIFF",
        "ROTL_STIFF",
        "UNIF_LOAD",
        "G_LOAD",
        "WIND_LOAD",
        "ELEVATION",
        "COMPOUND_LENGTH",
        "DIAMETER",
        "THICKNESS",
    ]
    .iter()
    .map(|name| format!("<{name} FACTOR=\"1.0\" LABEL=\"\"/>"))
    .collect();
    // XML restraint types: 0 ANC, 1 X, 2 Y (vertical by default), 7 GUI, 10 LIM.
    let text = format!(
        r#"<CAESARII VERSION="14.0" XML_TYPE="Input"><PIPINGMODEL NUMELT="4">
<UNITS>{units}<TEMP FACTOR="1.0" LABEL="F"/></UNITS>
<PIPINGELEMENT FROM_NODE="10" TO_NODE="20" DELTA_X="100" DIAMETER="4.5" WALL_THICK="0.237" TEMP_EXP_C1="300" PRESSURE1="150">
<RESTRAINT NODE="10" TYPE="0" STIFFNESS="-1.0101" GAP="-1.0101" FRIC_COEF="-1.0101"/>
<RESTRAINT NODE="20" TYPE="2" STIFFNESS="-1.0101" GAP="-1.0101" FRIC_COEF="0.3"/>
</PIPINGELEMENT>
<PIPINGELEMENT FROM_NODE="20" TO_NODE="30" DELTA_X="100">
<RESTRAINT NODE="30" TYPE="7" STIFFNESS="-1.0101" GAP="-1.0101" FRIC_COEF="-1.0101"/>
<RESTRAINT NODE="30" TYPE="10" STIFFNESS="-1.0101" GAP="-1.0101" FRIC_COEF="-1.0101"/>
</PIPINGELEMENT>
<PIPINGELEMENT FROM_NODE="30" TO_NODE="40" DELTA_X="100">
<RESTRAINT NODE="40" CNODE="110" TYPE="1" STIFFNESS="-1.0101" GAP="-1.0101" FRIC_COEF="0.2"/>
</PIPINGELEMENT>
<PIPINGELEMENT FROM_NODE="110" TO_NODE="120" DELTA_X="100"/>
</PIPINGMODEL></CAESARII>"#
    );
    let result = import_caesar_input_xml(&text).unwrap();
    let message = &warning(&result, "ciiFrictionLoss").unwrap().message;
    assert!(message.contains("20 Y (0.3)"), "{message}");
    // A restraint between two pipe nodes becomes a link, which has no friction.
    assert_eq!(result.network.stress_data.node_links.len(), 1);
    assert!(message.contains("40 X (0.2)"), "{message}");
    let SupportKind::Flexible { k_trans_kn_m, .. } = result.network.node(30).unwrap().support
    else {
        panic!("directional support expected");
    };
    assert!(k_trans_kn_m[0] > 0.0 && k_trans_kn_m[1] > 0.0);
    assert_eq!(k_trans_kn_m[2], 0.0);
}

#[test]
fn pcf_supports_survive_the_cii_transfer_without_a_loss_report() {
    let source = import_pcf(
        "PIPELINE-REFERENCE SYNTHETIC-1
PIPE
    END-POINT 0 0 0 100
    END-POINT 2000 0 0 100
PIPE
    END-POINT 2000 0 0 100
    END-POINT 4000 0 0 100
SUPPORT
    CO-ORDS 0 0 0 100
    NAME ANCHOR
SUPPORT
    CO-ORDS 2000 0 0 100
    NAME GUIDE
SUPPORT
    CO-ORDS 4000 0 0 100
    NAME REST
",
    )
    .unwrap()
    .network;
    let back = import_cii(&export_cii(&source, &Default::default()).unwrap().cii).unwrap();
    let supports = |net: &piping_ir::PipingNetwork| {
        net.nodes
            .iter()
            .map(|n| n.support.clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(supports(&source).len(), 3);
    assert_eq!(supports(&back.network), supports(&source));
    for code in ["ciiFrictionLoss", "ciiStiffnessLoss", "ciiGap"] {
        assert!(warning(&back, code).is_none(), "{code}");
    }
}

#[test]
fn combined_unsized_hanger_reports_rigid_vertical_assumption() {
    let result = import_cii(&cii(0, &[rigid(GUI)], Some((0.0, 0.0)))).unwrap();
    assert_eq!(translations(&result), [0., 1.0e9, 1.0e9]);
    assert!(result
        .warnings
        .iter()
        .any(|w| w.code == "ciiSupportApproximation"
            && w.message.contains("rigid vertical")
            && w.message.contains("20 HANGER")));
}

#[test]
fn repeated_direction_reports_only_the_displaced_rate_as_lost() {
    let result = import(
        0,
        &[
            Restraint {
                stiffness: 100.,
                ..rigid(X)
            },
            Restraint {
                stiffness: 200.,
                ..rigid(X)
            },
        ],
    );
    assert!((translations(&result)[0] - 200. * KN_M_PER_LB_IN).abs() < 1e-6);
    for code in ["ciiStiffness", "ciiStiffnessLoss"] {
        assert_eq!(result.warnings.iter().filter(|w| w.code == code).count(), 1);
    }
}
