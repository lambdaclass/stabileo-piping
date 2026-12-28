//! Intersection data in CAESAR II XML input exports. All models are synthetic, in mm and N.
use piping_interop::{import_caesar_input_xml, ImportResult};

const UNITS: &str = r#"<UNITS>
<LENGTH LABEL="mm." FACTOR="25.4"/><FORCE LABEL="N." FACTOR="4.448222"/>
<MASS-DYNAMICS LABEL="Kg." FACTOR="0.453592"/><MOMENT-INPUT LABEL="N.m." FACTOR="0.112985"/>
<MOMENT-OUTPUT LABEL="N.m." FACTOR="0.112985"/><STRESS LABEL="KPa" FACTOR="6.894757"/>
<TEMP LABEL="C" FACTOR="0.555556"/><PRESSURE LABEL="KPa" FACTOR="6.894757"/>
<EMOD LABEL="KPa" FACTOR="6.894757"/><PDENS LABEL="kg. / cu.cm." FACTOR="0.027680"/>
<IDENS LABEL="kg. / cu.cm." FACTOR="0.027680"/><FDENS LABEL="kg. / cu.cm." FACTOR="0.027680"/>
<TRANS_STIFF LABEL="N. / cm." FACTOR="1.751269"/><ROTL_STIFF LABEL="N.m. / deg" FACTOR="0.112985"/>
<UNIF_LOAD LABEL="N. / cm." FACTOR="1.751269"/><G_LOAD LABEL="g's" FACTOR="1.0"/>
<WIND_LOAD LABEL="KPa" FACTOR="6.894757"/><ELEVATION LABEL="m." FACTOR="0.0254"/>
<COMPOUND_LENGTH LABEL="mm." FACTOR="25.4"/><DIAMETER LABEL="mm." FACTOR="25.4"/>
<THICKNESS LABEL="mm." FACTOR="25.4"/></UNITS>"#;

/// Run 10-20-30 of 6 in. pipe, with a 4 in. branch 20-40 when `branch`; `sif` is nested in
/// the first element.
fn import(branch: bool, sif: &str) -> ImportResult {
    let element = |from: u32, to: u32, dx: f64, dy: f64, od: f64, wall: f64, inner: &str| {
        format!(
            r#"<PIPINGELEMENT FROM_NODE="{from}" TO_NODE="{to}" DELTA_X="{dx}" DELTA_Y="{dy}" DIAMETER="{od}" WALL_THICK="{wall}" TEMP_EXP_C1="150" PRESSURE1="1000" MODULUS="203395328" POISSONS="0.292" PIPE_DENSITY="0.007833" FLUID_DENSITY="0.001">{inner}</PIPINGELEMENT>"#
        )
    };
    let anchor = r#"<RESTRAINT NUM="1" NODE="10" TYPE="0"/>"#;
    let mut elements = vec![
        element(
            10,
            20,
            1000.0,
            0.0,
            168.275,
            7.11,
            &format!("{anchor}{sif}"),
        ),
        element(20, 30, 1000.0, 0.0, 168.275, 7.11, ""),
    ];
    if branch {
        elements.push(element(20, 40, 0.0, 1000.0, 114.3, 6.02, ""));
    }
    import_caesar_input_xml(&format!(
        r#"<CAESARII VERSION="14.00" XML_TYPE="Input"><PIPINGMODEL NUMELT="{}">{}{UNITS}</PIPINGMODEL></CAESARII>"#,
        elements.len(),
        elements.concat()
    ))
    .unwrap()
}

fn sif(node: &str, kind: &str, extra: &str) -> String {
    format!(
        r#"<SIF SIF_NUM="1" NODE="{node}" TYPE="{kind}" SIF_IN="-1.010100" SUBTYPE="0.000000" NC="0.000000" {extra}/>"#
    )
}

fn message<'a>(result: &'a ImportResult, code: &str) -> Option<&'a str> {
    result
        .warnings
        .iter()
        .find(|w| w.code == code)
        .map(|w| w.message.as_str())
}

fn reports_entered_sif(result: &ImportResult) -> bool {
    message(result, "ciiNotRead").is_some_and(|m| m.contains("SIF 20"))
}

#[test]
fn branch_node_is_not_an_entered_sif() {
    let tee = import(true, &sif("20", "3", r#"BRANCHNODE="21""#));
    assert_eq!(tee.network.stress_data.branches.len(), 1);
    assert!(!reports_entered_sif(&tee));
    assert!(message(&tee, "ciiXmlBranchNode")
        .unwrap()
        .contains("20 (BRANCHNODE 21)"));
    assert!(message(&tee, "ciiXmlIntersectionUntyped").is_none());

    let modelled = import(true, &sif("20", "3", r#"BRANCHNODE="40""#));
    assert!(message(&modelled, "ciiXmlBranchNode").is_none());

    // A factor entered beside it is still reported.
    let entered = import(true, &sif("20", "3", r#"SIF_OUT="1.7" BRANCHNODE="40""#));
    assert!(reports_entered_sif(&entered));
}

/// A joint takes its B31J SIF only when no value is entered; a branch node is not a value.
#[test]
fn branch_node_does_not_discard_a_joint_sif() {
    let joint = import(false, &sif("20", "11", r#"BRANCHNODE="30""#));
    assert_eq!(joint.network.stress_data.joints.len(), 1);
    let entered = import(false, &sif("20", "11", r#"SIF_OUT="1.7""#));
    assert!(entered.network.stress_data.joints.is_empty());
}

#[test]
fn intersection_without_a_type_is_reported_and_not_assumed() {
    for records in [String::new(), sif("20", "-1.010100", "")] {
        let result = import(true, &records);
        assert!(result.network.stress_data.branches.is_empty());
        assert!(message(&result, "ciiXmlIntersectionUntyped")
            .unwrap()
            .ends_with("at: 20"));
        assert!(message(&result, "ciiXmlSifEmpty").is_none());
    }
}

#[test]
fn empty_sif_record_on_a_run_is_reported() {
    let result = import(false, &sif("20", "-1.010100", ""));
    assert!(message(&result, "ciiXmlSifEmpty")
        .unwrap()
        .ends_with("at: 20"));
    assert!(message(&result, "ciiXmlIntersectionUntyped").is_none());

    // Unused slots of the export carry no node and stay silent.
    let unused = import(false, &sif("-1.010100", "-1.010100", ""));
    assert!(message(&unused, "ciiXmlSifEmpty").is_none());
}
