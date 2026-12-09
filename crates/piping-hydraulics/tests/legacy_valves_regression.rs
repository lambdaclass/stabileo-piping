//! Backward compatibility of the steady-state solver with models written before
//! valves had `control`.
//!
//! `tests/data/legacy/*.model.json` and `*.result.json` were produced by the solver at
//! commit 48f099d (before valve control existed): the models are the
//! `pump_to_vessel` and `epanet_loop` examples of piping-api and a looped network
//! with open and closed plain valves. Each model must still load, serialize to the
//! same bytes, and solve to the same bytes of result JSON: serde_json writes the
//! shortest round-trip representation of every float, so equal text means
//! bit-identical heads, flows and certificate.

use std::fs;
use std::path::Path;

use piping_hydraulics::{solve_hydraulics, HydraulicOptions};
use piping_ir::PipingNetwork;

fn check(name: &str) {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/data/legacy");
    let model_json = fs::read_to_string(dir.join(format!("{name}.model.json"))).unwrap();
    let expected = fs::read_to_string(dir.join(format!("{name}.result.json"))).unwrap();

    let net: PipingNetwork = serde_json::from_str(&model_json).unwrap();
    assert_eq!(
        serde_json::to_string_pretty(&net).unwrap() + "\n",
        model_json,
        "{name}: the old model must serialize exactly as before"
    );

    let res = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap();
    let got = serde_json::to_string_pretty(&res).unwrap() + "\n";
    assert!(
        got == expected,
        "{name}: result differs from the pre-control solver\n--- expected\n{expected}\n--- got\n{got}"
    );
}

#[test]
fn legacy_valve_loop_gives_bit_identical_results() {
    check("legacy_valves_loop");
}

#[test]
fn legacy_pump_to_vessel_gives_bit_identical_results() {
    check("pump_to_vessel");
}

#[test]
fn legacy_epanet_loop_gives_bit_identical_results() {
    check("epanet_loop");
}
