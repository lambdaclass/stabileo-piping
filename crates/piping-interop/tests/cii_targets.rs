use piping_interop::{export_cii, import_pcf};

#[test]
fn cii_cannot_drop_a_case_vector_to_a_missing_node() {
    let mut net = import_pcf("PIPE\n    END-POINT 0 0 0 100\n    END-POINT 1000 0 0 100\n")
        .unwrap()
        .network;
    export_cii(&net, &Default::default()).unwrap();
    let condition = net.conditions[0].id.clone();
    let missing = net.nodes.iter().map(|n| n.id).max().unwrap() + 1;
    let case = net.stress_data.cases.entry(condition.clone()).or_default();
    case.loads.insert(missing, [0., 0., 0., 0., 0., 8.]);
    let err = export_cii(&net, &Default::default()).unwrap_err();
    assert!(err.contains(&format!("N{missing}")) && err.contains("loads"), "{err}");
    let case = net.stress_data.cases.get_mut(&condition).unwrap();
    case.loads.clear();
    case.movements.insert(missing, [Some(0.), None, None, None, None, None]);
    let err = export_cii(&net, &Default::default()).unwrap_err();
    assert!(err.contains(&format!("N{missing} X")) && err.contains("movements"), "{err}");
}
