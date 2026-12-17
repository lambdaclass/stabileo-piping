//! `importCaesarXml`: the B16.9 reducer inference is off unless the request asks for it.

use piping_api::execute_json;
use serde_json::{json, Value};

const UNITS_METRIC: &str = r#"<UNITS>
<LENGTH LABEL="mm." FACTOR="25.400000"/><FORCE LABEL="N." FACTOR="4.448222"/>
<MASS-DYNAMICS LABEL="Kg." FACTOR="0.453592"/><MOMENT-INPUT LABEL="N.m." FACTOR="0.112985"/>
<MOMENT-OUTPUT LABEL="N.m." FACTOR="0.112985"/><STRESS LABEL="KPa" FACTOR="6.894757"/>
<TEMP LABEL="C" FACTOR="0.555556"/><PRESSURE LABEL="KPa" FACTOR="6.894757"/>
<EMOD LABEL="KPa" FACTOR="6.894757"/><PDENS LABEL="kg. / cu.cm." FACTOR="0.027680"/>
<IDENS LABEL="kg. / cu.cm." FACTOR="0.027680"/><FDENS LABEL="kg. / cu.cm." FACTOR="0.027680"/>
<TRANS_STIFF LABEL="N. / cm." FACTOR="1.751269"/><ROTL_STIFF LABEL="N.m. / deg" FACTOR="0.112985"/>
<UNIF_LOAD LABEL="N. / cm." FACTOR="1.751269"/><G_LOAD LABEL="g's" FACTOR="1.000000"/>
<WIND_LOAD LABEL="KPa" FACTOR="6.894757"/><ELEVATION LABEL="m." FACTOR="0.025400"/>
<COMPOUND_LENGTH LABEL="mm." FACTOR="25.400000"/><DIAMETER LABEL="mm." FACTOR="25.400000"/>
<THICKNESS LABEL="mm." FACTOR="25.400000"/></UNITS>"#;

/// 10 in. pipe, a 178 mm 10 in. element (the B16.9 Table 11 length of a 10 x 8 reducer), 8 in.
/// pipe; anchored at both ends.
fn reducer_xml() -> String {
    let anchor = |node: u32| {
        format!(
            r#"<RESTRAINT NUM="1" NODE="{node}.000000" TYPE="0.000000" STIFFNESS="-1.010100" GAP="-1.010100" FRIC_COEF="-1.010100" CNODE="-1.010100" XCOSINE="0.000000" YCOSINE="0.000000" ZCOSINE="0.000000" TAG="" GUID=""/>"#
        )
    };
    let body: String = [
        (10, 20, 1000.0, 273.05, 9.27, anchor(10)),
        (20, 30, 178.0, 273.05, 9.27, String::new()),
        (30, 40, 1000.0, 219.08, 8.18, anchor(40)),
    ]
    .iter()
    .map(|(from, to, dx, od, wall, inner)| {
        format!(
            r#"<PIPINGELEMENT FROM_NODE="{from}.000000" TO_NODE="{to}.000000" DELTA_X="{dx:.6}" DELTA_Y="0.000000" DELTA_Z="-1.010100" DIAMETER="{od:.6}" WALL_THICK="{wall:.6}" INSUL_THICK="-1.010100" CORR_ALLOW="-1.010100" TEMP_EXP_C1="150.000000" PRESSURE1="1000.000000" MODULUS="203395328.000000" POISSONS="0.292000" PIPE_DENSITY="0.007833" INSUL_DENSITY="-1.010100" FLUID_DENSITY="0.001000" MATERIAL_NAME="A106 Grade B" NAME="">{inner}</PIPINGELEMENT>"#
        )
    })
    .collect();
    format!(
        r#"<CAESARII xmlns="COADE" VERSION="14.00" XML_TYPE="Input">
<PIPINGMODEL xmlns="" JOBNAME="TEST" NUMELT="3" NORTH_Z="-1" NORTH_Y="0" NORTH_X="0">
{body}
{UNITS_METRIC}
</PIPINGMODEL>
</CAESARII>"#
    )
}

fn import(request: Value) -> Value {
    let response: Value = serde_json::from_str(&execute_json(&request.to_string())).unwrap();
    assert_eq!(response["status"], "ok", "{response}");
    response["data"].clone()
}

fn codes(data: &Value) -> Vec<String> {
    data["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["code"].as_str().unwrap().to_owned())
        .collect()
}

fn reducer_midpoints(data: &Value) -> usize {
    data["network"]["stressData"]["ciiReducerMidpoints"]
        .as_array()
        .map_or(0, Vec::len)
}

#[test]
fn import_caesar_xml_infers_reducers_only_on_request() {
    let xml = reducer_xml();

    let plain = import(json!({"command": "importCaesarXml", "content": xml}));
    assert!(codes(&plain).iter().any(|c| c == "ciiXmlReducerCandidates"));
    assert!(!codes(&plain).iter().any(|c| c == "ciiXmlReducerInferred"));
    assert_eq!(reducer_midpoints(&plain), 0);

    let inferred = import(json!({
        "command": "importCaesarXml",
        "content": xml,
        "inferB169Reducers": true,
    }));
    assert!(codes(&inferred).iter().any(|c| c == "ciiXmlReducerInferred"));
    assert!(!codes(&inferred).iter().any(|c| c == "ciiXmlReducerCandidates"));
    assert_eq!(reducer_midpoints(&inferred), 1);
}

#[test]
fn import_caesar_xml_requires_matching_directed_reducer_choices() {
    let xml = reducer_xml();
    let plain = import(json!({"command":"importCaesarXml","content":xml}));
    let warning = plain["warnings"].as_array().unwrap().iter()
        .find(|w| w["code"] == "ciiXmlReducerCandidates").unwrap();
    let c = &warning["reducerCandidates"][0];
    assert_eq!(c["from"], 20);
    assert_eq!(c["to"], 30);
    assert_eq!(c["eccentric"], false);
    let selected = import(json!({"command":"importCaesarXml","content":xml,"reducerElements":[[20,30]]}));
    assert_eq!(reducer_midpoints(&selected), 1);
    for (all, pairs) in [(false, json!([[30,20]])), (true, json!([[20,30]]))] {
        let request = json!({"command":"importCaesarXml","content":xml,"inferB169Reducers":all,"reducerElements":pairs});
        let response: Value = serde_json::from_str(&execute_json(&request.to_string())).unwrap();
        assert_eq!(response["status"], "error", "{response}");
    }
}
