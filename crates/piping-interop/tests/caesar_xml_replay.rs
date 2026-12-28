//! Only the source XML can tell a held zero from an absent displacement.
use piping_interop::caesar_xml::{geometry_reference_with_loads, Coverage};

const INPUT: &str = include_str!("../../../docs/examples/commercial-review/DEMO_INPUT.XML");
const OUTPUT: &str = include_str!("../../../docs/examples/commercial-review/DEMO_OUTPUT.XML");

#[test]
fn geometry_keeps_one_warning_for_each_unconfirmed_station_number() {
    let input = INPUT
        .replace(r#"DELTA_X="0" DELTA_Y="2000""#, r#"DELTA_X="0.349066" DELTA_Y="2000""#)
        .replacen(
            "</PIPINGELEMENT>\n<PIPINGELEMENT FROM_NODE=\"30\"",
            r#"<BEND RADIUS="381" NODE1="30" ANGLE1="90" NODE2="30" ANGLE2="90"/>
</PIPINGELEMENT><PIPINGELEMENT FROM_NODE="30""#,
            1,
        );
    let (_, warnings, _) = geometry_reference_with_loads(&input, OUTPUT).unwrap();
    assert_eq!(
        warnings
            .iter()
            .filter(|w| w.code == "ciiBendStationReview")
            .count(),
        1
    );
}

#[test]
fn geometry_coverage_keeps_zero_but_marks_blank_and_lost_vectors_separately() {
    let input = INPUT.replacen(
        "</PIPINGELEMENT>",
        r#"<DISPLACEMENTS NODE_NUM="20">
        <VECTOR NUMBER="1" DX="0"/><VECTOR NUMBER="2" DX="-1.010100"/>
        </DISPLACEMENTS>
        <DISPLACEMENTS NODE_NUM="98765"><VECTOR NUMBER="3" DX="0"/></DISPLACEMENTS>
        </PIPINGELEMENT>"#,
        1,
    );
    let (_, _, loads) = geometry_reference_with_loads(&input, OUTPUT).unwrap();
    assert_eq!(
        loads.movements[..3],
        [Coverage::Available, Coverage::Absent, Coverage::Incomplete]
    );
    assert_eq!(loads.temperatures[0], Coverage::Available);
    assert_eq!(loads.pressures[0], Coverage::Available);
    assert_eq!(loads.forces, [Coverage::Absent; 9]);
}
