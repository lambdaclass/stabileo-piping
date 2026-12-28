use piping_ir::{model::deserialize_id_map, StressModelData};
use serde::Deserialize;
use std::collections::BTreeMap;

#[derive(Debug, Deserialize)]
#[serde(tag = "command")]
enum Request {
    Solve { inputs: StressModelData },
}

#[test]
fn condition_names_are_exact_and_duplicates_are_rejected_before_collection() {
    let text = r#"{"command":"Solve","inputs":{"cases":{"HOT":{},"hot":{},"1":{},"01":{}}}}"#;
    let Request::Solve { inputs } = serde_json::from_str(text).unwrap();
    assert_eq!(inputs.cases.len(), 4);

    for name in ["OPE1", r"OPE\u0031"] {
        let text = format!(r#"{{"cases":{{"OPE1":{{"loads":{{"3":[0,0,0,0,0,80]}}}},"{name}":{{}}}}}}"#);
        let tagged = format!(r#"{{"command":"Solve","inputs":{text}}}"#);
        for err in [
            serde_json::from_str::<StressModelData>(&text).unwrap_err(),
            serde_json::from_str::<Request>(&tagged).unwrap_err(),
        ] {
            assert!(err.to_string().contains("Duplicate operating condition key 'OPE1'"), "{err}");
        }
    }
}

#[test]
fn typed_numeric_keys_and_padded_ids_still_work() {
    use serde::de::value::{Error, MapDeserializer};
    let pairs = [(1_usize, 2_u32), (4, 7)];
    let map = MapDeserializer::<_, Error>::new(pairs.into_iter());
    let decoded: BTreeMap<usize, u32> = deserialize_id_map(map).unwrap();
    assert_eq!(decoded, BTreeMap::from(pairs));

    let text = r#"{"joints":{"01":"threaded"},"cases":{"1":{"edges":{"+1":{"temperatureC":21,"pressurePa":0}}}}}"#;
    let inputs: StressModelData = serde_json::from_str(text).unwrap();
    assert!(inputs.joints.contains_key(&1));
    assert_eq!(inputs.cases["1"].edges[&1].pressure_pa, 0.);
}

#[test]
fn numeric_aliases_do_not_choose_a_section_branch_or_case_input() {
    for key in ["1", "01", "+1", r"\u0031"] {
        // The first entry is valid. Detect duplication on the second key itself.
        for text in [
            r#"{"sections":{"1":{"odM":0.1143,"wallM":0.001,"fluidDensityKgM3":998},"ID":{}}}"#,
            r#"{"branches":{"1":"weldingTee","ID":"fabricatedTee"}}"#,
            r#"{"pendingBranchSifs":{"1":"weldingTee","ID":"fabricatedTee"}}"#,
            r#"{"joints":{"1":"threaded","ID":"doubleWeldedSlipOnFlange"}}"#,
            r#"{"cases":{"HOT":{"edges":{"1":{"temperatureC":21,"pressurePa":0},"ID":{}}}}}"#,
        ] {
            let raw = text.replace("ID", key);
            let tagged = format!(r#"{{"command":"Solve","inputs":{raw}}}"#);
            for error in [
                serde_json::from_str::<StressModelData>(&raw).unwrap_err(),
                serde_json::from_str::<Request>(&tagged).unwrap_err(),
            ] {
                assert!(error.to_string().contains("Duplicate numeric ID 1"), "{error}");
            }
        }
    }
}
