//! Only the source XML can tell a held zero from an absent displacement.
use piping_interop::caesar_xml::{geometry_reference_with_loads, Coverage};

const INPUT: &str = include_str!("../../../docs/examples/commercial-review/DEMO_INPUT.XML");
const OUTPUT: &str = include_str!("../../../docs/examples/commercial-review/DEMO_OUTPUT.XML");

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
