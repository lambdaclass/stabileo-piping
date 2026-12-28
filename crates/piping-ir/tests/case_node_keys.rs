use piping_ir::StressCase;
use serde::Deserialize;

#[derive(Debug, Deserialize)]
#[serde(tag = "command")]
enum Command {
    Solve { case: StressCase },
}

#[test]
fn one_numeric_key_is_canonicalized_independently_in_each_map() {
    let text = r#"{"command":"Solve","case":{"loads":{"03":[0,0,0,0,0,8]},"movements":{"+3":[null,0,null,null,null,null]}}}"#;
    let Command::Solve { case } = serde_json::from_str(text).unwrap();
    assert_eq!(case.loads[&3][5], 8.);
    assert_eq!(case.movements[&3][1], Some(0.));
    let value = serde_json::to_value(&case).unwrap();
    assert_eq!(value["loads"]["3"][5], 8.);
    assert_eq!(serde_json::from_value::<StressCase>(value).unwrap(), case);
}

#[test]
fn aliases_never_choose_the_winning_load_or_movement() {
    for field in ["loads", "movements"] {
        for (first, second) in [("03", "3"), ("3", "03"), ("+3", "3"), ("3", "3")] {
            let text = format!(
                r#"{{"{field}":{{"{first}":[0,0,0,0,0,8],"{second}":[0,0,0,0,0,0]}}}}"#
            );
            let command = format!(r#"{{"command":"Solve","case":{text}}}"#);
            let mut errors = vec![
                serde_json::from_str::<StressCase>(&text).unwrap_err(),
                serde_json::from_str::<Command>(&command).unwrap_err(),
            ];
            // A Value already coalesces byte-identical JSON object keys.
            if first != second {
                let value = serde_json::from_str(&text).unwrap();
                errors.push(serde_json::from_value::<StressCase>(value).unwrap_err());
            }
            for error in errors {
                assert!(error.to_string().contains("Duplicate stress case vector for N3"), "{error}");
            }
        }
    }
}
