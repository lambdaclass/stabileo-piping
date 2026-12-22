//! Keep a valid run in every input so partial imports have a model to review.
use piping_interop::{import_pcf, ImportResult};
use piping_ir::SupportKind;

const LINE: &str = "UNITS-BORE MM
UNITS-CO-ORDS MM
PIPELINE-REFERENCE ASSUMPTIONS
PIPE
    END-POINT 0 0 0 100 BW
    END-POINT 4000 0 0 100 BW
SUPPORT
    CO-ORDS 0 0 0
    NAME ANCHOR
";

fn read(record: &str) -> ImportResult {
    import_pcf(&format!("{LINE}{record}")).unwrap()
}

fn lines(result: &ImportResult, code: &str) -> Vec<usize> {
    result
        .warnings
        .iter()
        .filter(|w| w.code == code)
        .map(|w| w.line.unwrap())
        .collect()
}

#[test]
fn incomplete_records_identify_the_omitted_geometry() {
    for (record, code, field) in [
        (
            "PIPE\n    END-POINT 4000 0 0 100",
            "pcfComponentOmitted",
            "END-POINT",
        ),
        (
            "PIPE\n    END-POINT 4000 0 0\n    END-POINT 5000 0 0",
            "pcfMissingBore",
            "bore",
        ),
        (
            "ELBOW\n    END-POINT 4000 0 0 100\n    END-POINT 4150 150 0 100",
            "pcfComponentOmitted",
            "CENTRE-POINT",
        ),
        (
            "BEND\n    END-POINT 4000 0 0 100\n    CENTRE-POINT 4150 0 0",
            "pcfComponentOmitted",
            "END-POINT",
        ),
        ("SUPPORT\n    NAME GUIDE", "pcfComponentOmitted", "CO-ORDS"),
        (
            "OLET\n    CENTRE-POINT 4000 0 0 100",
            "pcfBranchOmitted",
            "BRANCH1-POINT",
        ),
    ] {
        let result = read(record);
        assert_eq!(lines(&result, code), [10], "{record}");
        assert!(result
            .warnings
            .iter()
            .any(|w| w.code == code && w.message.contains(field)));
        assert_eq!(result.network.edges.len(), 1);
    }
}

#[test]
fn assumed_rest_and_guide_friction_identify_the_source_supports() {
    let result = read(
        "SUPPORT
    CO-ORDS 1000 0 0
    SKEY HGR
SUPPORT
    CO-ORDS 2000 0 0
    NAME GUIDE
SUPPORT
    CO-ORDS 3000 0 0
    NAME REST
",
    );
    assert_eq!(lines(&result, "pcfHangerAsRest"), [10]);
    assert_eq!(lines(&result, "pcfAssumedFriction"), [10, 13, 16]);
    assert_eq!(
        result
            .network
            .nodes
            .iter()
            .filter(|n| matches!(n.support, SupportKind::Rest { friction: 0.3 }))
            .count(),
        2
    );
    assert!(result
        .network
        .nodes
        .iter()
        .any(|n| matches!(n.support, SupportKind::Guide { friction: 0.3, .. })));
}

#[test]
fn explicit_spring_and_merged_anchor_do_not_claim_assumed_friction() {
    let result = read(
        "SUPPORT
    CO-ORDS 1000 0 0
    NAME SPRING
    SPRING-RATE 20 N/MM
SUPPORT
    CO-ORDS 0 0 0
    NAME REST
",
    );
    assert!(result
        .network
        .nodes
        .iter()
        .any(|n| matches!(n.support, SupportKind::Spring { rate_kn_m: 20., .. })));
    assert!(lines(&result, "pcfHangerAsRest").is_empty());
    assert!(lines(&result, "pcfAssumedFriction").is_empty());
}

#[test]
fn endpoint_or_component_bore_is_sufficient() {
    for pipe in [
        "PIPE\n    END-POINT 4000 0 0\n    END-POINT 5000 0 0 100",
        "PIPE\n    END-POINT 4000 0 0\n    END-POINT 5000 0 0\n    NOMINAL-BORE 100",
    ] {
        let result = read(pipe);
        assert!(lines(&result, "pcfMissingBore").is_empty());
        assert!(lines(&result, "pcfComponentOmitted").is_empty());
    }
}
