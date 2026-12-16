//! Steady-state comparisons with OWA EPANET 2.2, tag v2.2.
//!
//! From the workspace root, regenerate the INP and reference tables with:
//!
//! ```sh
//! epanet_dir=$(mktemp -d /tmp/stabileo-epanet.XXXXXX)
//! git clone --branch v2.2 --depth 1 https://github.com/OpenWaterAnalytics/EPANET.git "$epanet_dir/source"
//! test "$(git -C "$epanet_dir/source" rev-parse HEAD)" = 4d8d82ddc260fce216af9321fc3d9a4646ac6827
//! /opt/homebrew/bin/cmake -S "$epanet_dir/source" -B "$epanet_dir/build" -DCMAKE_BUILD_TYPE=Release -DCMAKE_POLICY_VERSION_MINIMUM=3.5
//! /opt/homebrew/bin/cmake --build "$epanet_dir/build" --target runepanet --parallel
//! EPANET_BUILD_DIR="$epanet_dir/build" CARGO_NET_GIT_FETCH_WITH_CLI=true cargo test --release -p piping-hydraulics --test epanet_reference regenerate_epanet_references -- --ignored --nocapture
//! CARGO_NET_GIT_FETCH_WITH_CLI=true cargo test --release -p piping-hydraulics --test epanet_reference -- --nocapture
//! ```
//!
//! The ordinary tests use the saved tables and check that each saved INP still
//! matches the IR used by the Rust solver. The regeneration test runs runepanet
//! in the external build directory and extracts total heads and signed flows.

use std::collections::BTreeMap;
use std::fmt::Write;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use piping_hydraulics::{solve_hydraulics, HydraulicOptions};
use piping_ir::units::GRAVITY;
use piping_ir::{
    lookup_pipe, EdgeId, EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, NodeId, PipingEdge,
    PipingNetwork, PipingNode, PumpCurve, SupportKind, ValveCharacteristic, ValveControl,
    ValveFlowCoeff, ValveType,
};

const EPANET_VERSION: &str = "2.2.0";
const EPANET_COMMIT: &str = "4d8d82ddc260fce216af9321fc3d9a4646ac6827";
const LPS_PER_M3_S: f64 = 1_000.0;
const MM_PER_M: f64 = 1_000.0;
// EPANET v2.2 uses VISCOS = 1.1e-5 ft²/s (types.h, input1.c), about 1e-6 m²/s.
const EPANET_WATER_KINEMATIC_VISCOSITY_M2_S: f64 = 1.1e-5 * 0.3048 * 0.3048;
// EPANET v2.2 minor losses use g = 32.2 ft/s² (hydcoeffs.c: 0.02517 = 8/(g·π²) in ft, s).
const EPANET_GRAVITY_M_S2: f64 = 32.2 * 0.3048;

fn node(id: NodeId, position: [f64; 3], hydraulic: HydraulicNodeKind) -> PipingNode {
    PipingNode {
        id,
        name: None,
        position,
        hydraulic,
        support: SupportKind::Anchor,
        imposed_displacement_m: None,
        external_load_kn: None,
    }
}

fn junction(id: NodeId, position: [f64; 3], demand_lps: f64) -> PipingNode {
    node(
        id,
        position,
        HydraulicNodeKind::Junction {
            demand_m3_s: demand_lps / LPS_PER_M3_S,
        },
    )
}

fn reservoir(id: NodeId, position: [f64; 3], total_head_m: f64) -> PipingNode {
    node(id, position, HydraulicNodeKind::Reservoir { total_head_m })
}

fn link(id: EdgeId, from: NodeId, to: NodeId, kind: EdgeKind) -> PipingEdge {
    PipingEdge {
        hydraulic_data: Default::default(),
        id,
        name: None,
        from,
        to,
        kind,
        material: "a106".into(),
    }
}

fn pipe(id: EdgeId, from: NodeId, to: NodeId, dn: u32, schedule: &str, k: f64) -> PipingEdge {
    link(
        id,
        from,
        to,
        EdgeKind::Pipe {
            dn,
            schedule: schedule.into(),
            roughness_m: 4.5e-5,
            minor_loss_k: k,
            bend_radius_m: None,
            insulation_thickness_m: 0.0,
            insulation_density_kg_m3: 0.0,
        },
    )
}

fn network(name: &str, nodes: Vec<PipingNode>, edges: Vec<PipingEdge>) -> PipingNetwork {
    PipingNetwork {
        version: 1,
        name: name.into(),
        install_temperature_c: 20.0,
        fluid: Fluid::water_20c(),
        materials: BTreeMap::from([("a106".into(), MaterialSpec::a106_gr_b())]),
        conditions: Vec::new(),
        nodes,
        edges,
        stress_data: Default::default(),
        obstacles: Vec::new(),
    }
}

fn two_loop_gravity() -> PipingNetwork {
    // N1 feeds two loops (N2-N3-N5-N4 and N4-N5-N7-N6) sharing E4.
    // E4 is oriented toward N4 to exercise negative flow in the comparison.
    network(
        "two_loop_gravity",
        vec![
            reservoir(1, [-180.0, 0.0, 18.0], 66.0),
            junction(2, [0.0, 0.0, 20.0], 6.0),
            junction(3, [120.0, 0.0, 25.0], 11.0),
            junction(4, [0.0, 105.0, 22.0], 8.0),
            junction(5, [120.0, 105.0, 28.0], 18.0),
            junction(6, [0.0, 240.0, 26.0], 16.0),
            junction(7, [120.0, 240.0, 29.0], 12.0),
        ],
        vec![
            pipe(1, 1, 2, 250, "40", 1.2),
            pipe(2, 2, 3, 150, "40", 0.8),
            pipe(3, 2, 4, 200, "40", 0.5),
            pipe(4, 5, 4, 125, "80", 1.3),
            pipe(5, 4, 6, 150, "40", 0.6),
            pipe(6, 6, 7, 100, "40", 0.7),
            pipe(7, 3, 5, 150, "40", 0.4),
            pipe(8, 5, 7, 125, "40", 1.1),
        ],
    )
}

fn pump_to_tank() -> PipingNetwork {
    network(
        "pump_to_tank",
        vec![
            reservoir(1, [0.0, 0.0, 0.0], 8.0),
            junction(2, [25.0, 4.0, 1.0], 0.0),
            junction(3, [27.0, 4.0, 1.0], 0.0),
            junction(4, [120.0, 4.0, 11.0], 9.0),
            node(
                5,
                [216.0, 32.0, 26.0],
                HydraulicNodeKind::Tank {
                    level_m: 5.0,
                    diameter_m: 4.0,
                },
            ),
        ],
        vec![
            pipe(1, 1, 2, 150, "40", 0.7),
            link(
                2,
                2,
                3,
                EdgeKind::Pump {
                    curve: PumpCurve {
                        shutoff_head_m: 45.0,
                        design_flow_m3_s: 0.035,
                        design_head_m: 35.0,
                        npsh_required_m: 3.5,
                    },
                    dn: 150,
                    schedule: "40".into(),
                    suction_dn: None,
                    discharge_dn: None,
                },
            ),
            pipe(3, 3, 4, 125, "40", 1.8),
            pipe(4, 4, 5, 125, "40", 2.2),
        ],
    )
}

fn control_valve(
    id: EdgeId,
    from: NodeId,
    to: NodeId,
    valve_type: ValveType,
    setpoint: Option<f64>,
) -> PipingEdge {
    let (setpoint_pa, setpoint_m3_s) = match valve_type {
        ValveType::Prv | ValveType::Psv => (setpoint, None),
        ValveType::Fcv => (None, setpoint),
        _ => (None, None),
    };
    link(
        id,
        from,
        to,
        EdgeKind::Valve {
            dn: 100,
            schedule: "40".into(),
            minor_loss_k: 3.0,
            open: true,
            mass_kg: 0.0,
            control: Some(ValveControl {
                valve_type,
                setpoint_pa,
                setpoint_m3_s,
                ..ValveControl::default()
            }),
        },
    )
}

/// A PRV zone, a PSV discharging to a low reservoir, an FCV branch feeding the PRV
/// zone through a loop, a check valve facing a higher reservoir (closed) and one
/// passing forward flow (open).
fn control_valves() -> PipingNetwork {
    network(
        "control_valves",
        vec![
            reservoir(1, [-150.0, 0.0, 0.0], 70.0),
            junction(2, [0.0, 0.0, 5.0], 0.0),
            junction(3, [2.0, 0.0, 3.0], 4.0),
            junction(4, [120.0, 0.0, 0.0], 6.0),
            junction(5, [0.0, 90.0, 10.0], 0.0),
            junction(6, [2.0, 90.0, 2.0], 0.0),
            reservoir(7, [100.0, 90.0, 0.0], 25.0),
            junction(8, [0.0, -80.0, 4.0], 0.0),
            junction(9, [2.0, -80.0, 4.0], 2.0),
            reservoir(10, [220.0, 0.0, 0.0], 40.0),
            junction(11, [-2.0, 0.0, 5.0], 1.0),
        ],
        vec![
            pipe(1, 1, 2, 150, "40", 0.5),
            control_valve(2, 2, 3, ValveType::Prv, Some(2.5e5)),
            pipe(3, 3, 4, 100, "40", 0.5),
            pipe(4, 2, 5, 100, "40", 0.5),
            control_valve(5, 5, 6, ValveType::Psv, Some(4.0e5)),
            pipe(6, 6, 7, 100, "40", 0.5),
            pipe(7, 2, 8, 80, "40", 0.5),
            control_valve(8, 8, 9, ValveType::Fcv, Some(0.005)),
            pipe(9, 9, 4, 80, "40", 0.5),
            control_valve(10, 4, 10, ValveType::Check, None),
            control_valve(11, 2, 11, ValveType::Check, None),
        ],
    )
}

fn throttle_valve(
    id: EdgeId,
    from: NodeId,
    to: NodeId,
    dn: u32,
    minor_loss_k: f64,
    flow_coeff: Option<ValveFlowCoeff>,
    opening: f64,
    characteristic: ValveCharacteristic,
) -> PipingEdge {
    link(
        id,
        from,
        to,
        EdgeKind::Valve {
            dn,
            schedule: "40".into(),
            minor_loss_k,
            open: true,
            mass_kg: 0.0,
            control: Some(ValveControl {
                valve_type: ValveType::Throttle,
                flow_coeff,
                opening,
                characteristic,
                ..ValveControl::default()
            }),
        },
    )
}

/// Two parallel branches between N2 and N4, each throttled by a valve at part opening
/// (Kv with the equal-percentage characteristic, Cv with the linear one), and a
/// throttle valve with only its minor loss feeding the demand at N8. EPANET models each
/// as a TCV whose loss coefficient is the valve's total open resistance.
fn throttle_valves() -> PipingNetwork {
    network(
        "throttle_valves",
        vec![
            reservoir(1, [-150.0, 0.0, 0.0], 60.0),
            junction(2, [0.0, 0.0, 5.0], 0.0),
            junction(3, [2.0, 0.0, 5.0], 0.0),
            junction(4, [120.0, 0.0, 2.0], 8.0),
            junction(5, [0.0, 80.0, 6.0], 0.0),
            junction(6, [2.0, 80.0, 6.0], 0.0),
            reservoir(7, [250.0, 0.0, 0.0], 30.0),
            junction(8, [122.0, 0.0, 2.0], 3.0),
        ],
        vec![
            pipe(1, 1, 2, 150, "40", 0.5),
            throttle_valve(2, 2, 3, 100, 2.0, Some(ValveFlowCoeff::Kv(120.0)), 0.6, ValveCharacteristic::EqualPercentage),
            pipe(3, 3, 4, 100, "40", 0.5),
            pipe(4, 2, 5, 100, "40", 0.5),
            throttle_valve(5, 5, 6, 100, 0.0, Some(ValveFlowCoeff::Cv(150.0)), 0.4, ValveCharacteristic::Linear),
            pipe(6, 6, 4, 100, "40", 0.5),
            pipe(7, 4, 7, 150, "40", 0.5),
            throttle_valve(8, 4, 8, 80, 6.0, None, 1.0, ValveCharacteristic::Linear),
        ],
    )
}

fn epanet_input(net: &PipingNetwork) -> String {
    let mut inp = format!("[TITLE]\n{}\n", net.name);
    let mut reservoirs = String::new();
    let mut tanks = String::new();
    let mut pumps = String::new();
    let mut curves = String::new();
    let mut valves = String::new();
    inp.push_str("\n[JUNCTIONS]\n; ID  elevation_m  demand_L/s\n");
    for node in &net.nodes {
        let id = node.id;
        let z = node.position[2];
        match node.hydraulic {
            HydraulicNodeKind::Junction { demand_m3_s } => {
                writeln!(inp, "N{id} {z} {}", demand_m3_s * LPS_PER_M3_S).unwrap();
            }
            HydraulicNodeKind::Reservoir { total_head_m } => {
                writeln!(reservoirs, "N{id} {total_head_m}").unwrap();
            }
            HydraulicNodeKind::Tank {
                level_m,
                diameter_m,
            } => {
                // Put the initial level strictly inside EPANET's operating range.
                // Duration 0 keeps the tank at z + level_m, as in the IR.
                let max_level_m = level_m + 5.0;
                writeln!(tanks, "N{id} {z} {level_m} 0 {max_level_m} {diameter_m} 0").unwrap();
            }
        }
    }
    writeln!(inp, "\n[RESERVOIRS]\n; ID  head_m\n{reservoirs}").unwrap();
    if !tanks.is_empty() {
        writeln!(inp, "[TANKS]\n; ID  elevation_m  initial_m  min_m  max_m  diameter_m  min_volume_m3\n{tanks}").unwrap();
    }

    inp.push_str("[PIPES]\n; ID  from  to  length_m  diameter_mm  roughness_mm  K  status\n");
    for edge in &net.edges {
        let (id, from, to) = (edge.id, edge.from, edge.to);
        match &edge.kind {
            EdgeKind::Pipe {
                dn,
                schedule,
                roughness_m,
                minor_loss_k,
                ..
            } => {
                let length_m = net.edge_length(edge).unwrap();
                let diameter_mm = lookup_pipe(*dn, schedule).unwrap().id_m * MM_PER_M;
                let roughness_mm = roughness_m * MM_PER_M;
                writeln!(
                    inp,
                    "E{id} N{from} N{to} {length_m:.9} {diameter_mm:.6} {roughness_mm:.9} {minor_loss_k} Open"
                )
                .unwrap();
            }
            EdgeKind::Pump { curve, .. } => {
                writeln!(pumps, "E{id} N{from} N{to} HEAD C{id}").unwrap();
                // v2 uses H(Q) = H0 - rQ² for forward flow. An EPANET curve
                // starting at Q=0 with exactly three points triggers the power
                // fit A - BQ^C (input2.c, input3.c). With Q2/Q1=1.5, the head
                // deficits have ratio 2.25, so C=ln(2.25)/ln(1.5)=2.
                for q in [0.0, curve.design_flow_m3_s, 1.5 * curve.design_flow_m3_s] {
                    let q_lps = q * LPS_PER_M3_S;
                    let head_m = curve.head_gain_m(q);
                    writeln!(curves, "C{id} {q_lps:.9} {head_m:.9}").unwrap();
                }
            }
            EdgeKind::Valve {
                dn,
                schedule,
                minor_loss_k,
                open: true,
                control: Some(ctrl),
                ..
            } => {
                let diameter_mm = lookup_pipe(*dn, schedule).unwrap().id_m * MM_PER_M;
                let rho_g = net.fluid.density_kg_m3 * GRAVITY;
                match ctrl.valve_type {
                    // EPANET's check valve is a pipe with status CV. A 0.1 mm length
                    // makes its friction loss ~1e-5 of the valve's K loss.
                    ValveType::Check => writeln!(
                        inp,
                        "E{id} N{from} N{to} 0.0001 {diameter_mm:.6} 0.045 {minor_loss_k} CV"
                    )
                    .unwrap(),
                    // PRV/PSV settings are pressure heads (m) in SI units, FCV
                    // settings flows (L/s); the minor loss applies when OPEN.
                    ValveType::Prv | ValveType::Psv => writeln!(
                        valves,
                        "E{id} N{from} N{to} {diameter_mm:.6} {} {:.9} {minor_loss_k}",
                        if ctrl.valve_type == ValveType::Prv { "PRV" } else { "PSV" },
                        ctrl.setpoint_pa.unwrap() / rho_g
                    )
                    .unwrap(),
                    ValveType::Fcv => writeln!(
                        valves,
                        "E{id} N{from} N{to} {diameter_mm:.6} FCV {:.9} {minor_loss_k}",
                        ctrl.setpoint_m3_s.unwrap() * LPS_PER_M3_S
                    )
                    .unwrap(),
                    // A TCV's setting is its loss coefficient on the valve's velocity head
                    // (the K column is not used): the valve's whole open resistance, the
                    // minor loss and the Cv/Kv part, as K = r·2g·A² with EPANET's g.
                    ValveType::Throttle => {
                        let area = lookup_pipe(*dn, schedule).unwrap().area_bore_m2;
                        let r = ctrl.open_resistance(*minor_loss_k, area).unwrap();
                        writeln!(
                            valves,
                            "E{id} N{from} N{to} {diameter_mm:.6} TCV {:.9} 0",
                            r * 2.0 * EPANET_GRAVITY_M_S2 * area * area
                        )
                        .unwrap()
                    }
                }
            }
            other => panic!("Unsupported EPANET fixture link: {other:?}"),
        }
    }
    if !valves.is_empty() {
        write!(
            inp,
            "\n[VALVES]\n; ID  from  to  diameter_mm  type  setting  K\n{valves}"
        )
        .unwrap();
    }
    if !pumps.is_empty() {
        write!(
            inp,
            "\n[PUMPS]\n{pumps}\n[CURVES]\n; ID  flow_L/s  head_m (power fit C = 2)\n{curves}"
        )
        .unwrap();
    }

    let viscosity = net.fluid.dynamic_viscosity_pa_s
        / net.fluid.density_kg_m3
        / EPANET_WATER_KINEMATIC_VISCOSITY_M2_S;
    write!(
        inp,
        "\n[OPTIONS]\nUnits LPS\nHeadloss D-W\nViscosity {viscosity:.12}\nDemand Model DDA\nQuality None\n\
         Trials 100\nAccuracy 0.000001\nHeadError 0.000001\nFlowChange 0.000001\n\
         \n[TIMES]\nDuration 0\n\
         \n[REPORT]\nSummary No\nNodes All\nLinks All\nDemand No\nPressure No\n\
         Head Precision 6\nVelocity No\nHeadloss No\nFlow Precision 6\n\n[END]\n"
    )
    .unwrap();
    inp
}

fn fixture_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/data/epanet")
}

fn read_values(table: &str, flow_scale: f64) -> BTreeMap<&str, f64> {
    let mut values = BTreeMap::new();
    for line in table.lines() {
        let mut fields = line.split_whitespace();
        let Some(id) = fields.next() else { continue };
        if !id
            .strip_prefix(['N', 'E'])
            .is_some_and(|suffix| suffix.parse::<usize>().is_ok())
        {
            continue;
        }
        let value = fields.next().unwrap().parse::<f64>().unwrap();
        assert!(value.is_finite(), "{id}: {value}");
        let scale = if id.starts_with('E') { flow_scale } else { 1.0 };
        assert!(values.insert(id, value * scale).is_none(), "Duplicate {id}");
    }
    values
}

#[test]
#[ignore = "regenerates fixtures with the source-built EPANET; see module header"]
fn regenerate_epanet_references() {
    let build_dir = fs::canonicalize(std::env::var_os("EPANET_BUILD_DIR").unwrap()).unwrap();
    let source = build_dir.join("../source");
    let revision = Command::new("git")
        .arg("-C")
        .arg(source)
        .args(["rev-parse", "HEAD"])
        .output()
        .unwrap();
    assert!(revision.status.success());
    assert_eq!(
        String::from_utf8(revision.stdout).unwrap().trim(),
        EPANET_COMMIT
    );

    let dir = fixture_dir();
    fs::create_dir_all(&dir).unwrap();
    for net in [two_loop_gravity(), pump_to_tank(), control_valves(), throttle_valves()] {
        let inp = epanet_input(&net);
        let input_path = build_dir.join(format!("{}.inp", net.name));
        let report_path = input_path.with_extension("rpt");
        fs::write(&input_path, &inp).unwrap();
        let output = Command::new(build_dir.join("bin/runepanet"))
            .current_dir(&build_dir)
            .args([&input_path, &report_path])
            .output()
            .unwrap();
        let stdout = String::from_utf8(output.stdout).unwrap();
        // runepanet also returns 0 when the solver reports warnings.
        assert!(
            output.status.success()
                && stdout.contains(&format!("Running EPANET Version {EPANET_VERSION}"))
                && stdout.contains("EPANET ran successfully."),
            "{}: {stdout}\n{}\nReport: {}",
            net.name,
            String::from_utf8_lossy(&output.stderr),
            report_path.display()
        );
        let report = fs::read_to_string(&report_path).unwrap();
        let values = read_values(&report, 1.0 / LPS_PER_M3_S);
        assert_eq!(values.len(), net.nodes.len() + net.edges.len());
        let mut table = format!(
            "# OWA EPANET {EPANET_VERSION} (v2.2), commit {EPANET_COMMIT}\n\
             # N: total head (m), E: signed flow in INP link direction (m^3/s)\n"
        );
        for node in &net.nodes {
            let id = format!("N{}", node.id);
            writeln!(table, "{id}\t{:.6}", values[id.as_str()]).unwrap();
        }
        for edge in &net.edges {
            let id = format!("E{}", edge.id);
            writeln!(table, "{id}\t{:.9}", values[id.as_str()]).unwrap();
        }
        fs::write(dir.join(format!("{}.inp", net.name)), inp).unwrap();
        fs::write(dir.join(format!("{}.tsv", net.name)), table).unwrap();
        println!("{}: {}", net.name, stdout.replace('\r', "\n").trim());
    }
}

fn compare_reference(net: PipingNetwork, head_tolerance_m: f64, flow_relative_tolerance: f64) {
    let dir = fixture_dir();
    let name = &net.name;
    let saved_inp = fs::read_to_string(dir.join(format!("{name}.inp"))).unwrap();
    assert_eq!(
        epanet_input(&net),
        saved_inp.replace("\r\n", "\n"),
        "{name}: regenerate EPANET fixtures"
    );
    let table = fs::read_to_string(dir.join(format!("{name}.tsv"))).unwrap();
    let header = format!("# OWA EPANET {EPANET_VERSION} (v2.2), commit {EPANET_COMMIT}");
    assert_eq!(
        table.lines().next(),
        Some(header.as_str()),
        "{name}: reference provenance"
    );
    let mut epanet = read_values(&table, 1.0);
    assert_eq!(epanet.len(), net.nodes.len() + net.edges.len());
    let result = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap();
    assert!(
        result.converged && result.certificate.certified,
        "{name}: {:?}",
        result.certificate
    );
    assert_eq!(result.nodes.len(), net.nodes.len());
    assert_eq!(result.edges.len(), net.edges.len());

    let mut max_head = (0, 0.0);
    for node in &result.nodes {
        let id = node.node_id;
        let expected = epanet.remove(format!("N{id}").as_str()).unwrap();
        let error = (node.total_head_m - expected).abs();
        piping_vv::record(
            env!("CARGO_CRATE_NAME"),
            &format!("{name} N{id} total head, m"),
            expected,
            node.total_head_m,
            piping_vv::Tol::Abs(head_tolerance_m),
            error <= head_tolerance_m,
        );
        assert!(
            error <= head_tolerance_m,
            "{name} N{id}: v2 head {:.9} m, EPANET {expected:.9} m, error {error:.6} m > {head_tolerance_m} m",
            node.total_head_m,
        );
        if error > max_head.1 {
            max_head = (id, error);
        }
    }

    let mut max_flow = (0, 0.0);
    for edge in &result.edges {
        let id = edge.edge_id;
        let expected = epanet.remove(format!("E{id}").as_str()).unwrap();
        if expected == 0.0 {
            // A closed link (the report prints 0 to 6 decimals in L/s).
            let error = edge.flow_m3_s.abs();
            piping_vv::record(
                env!("CARGO_CRATE_NAME"),
                &format!("{name} E{id} flow (closed), m³/s"),
                expected,
                edge.flow_m3_s,
                piping_vv::Tol::Abs(1e-9),
                error <= 1e-9,
            );
            assert!(error <= 1e-9, "{name} E{id}: closed in EPANET, v2 flow {:.3e} m³/s", edge.flow_m3_s);
            continue;
        }
        let relative_error = (edge.flow_m3_s - expected).abs() / expected.abs();
        piping_vv::record(
            env!("CARGO_CRATE_NAME"),
            &format!("{name} E{id} flow, m³/s"),
            expected,
            edge.flow_m3_s,
            piping_vv::Tol::Rel(flow_relative_tolerance),
            relative_error <= flow_relative_tolerance,
        );
        assert!(
            relative_error <= flow_relative_tolerance,
            "{name} E{id}: v2 flow {:.9} m³/s, EPANET {expected:.9} m³/s, relative error {relative_error:.6} > {flow_relative_tolerance}",
            edge.flow_m3_s,
        );
        if relative_error > max_flow.1 {
            max_flow = (id, relative_error);
        }
    }
    println!(
        "{name}: max |ΔH| = {:.9} m at N{}, max |ΔQ|/|Q_EPANET| = {:.6}% at E{}",
        max_head.1,
        max_head.0,
        max_flow.1 * 100.0,
        max_flow.0
    );
}

// All fixture pipes have Re > 54,000, so EPANET uses Swamee–Jain (its
// transitional interpolation is inactive) and v2 solves Colebrook–White.
// EPANET also uses g = 32.2 ft/s² (9.81456 m/s²) and rounded conversions.
// The report stores single-precision results, whose rounding is substantially
// smaller than the differences from the friction and gravity models.
#[test]
fn two_loop_gravity_matches_epanet() {
    // At the reference flows the two f formulas differ by up to 0.39%.
    // That changes individual pipe losses by up to 4 mm including gravity.
    // Allow 15 mm across the network and 0.1% in the signed flow split
    // (the observed maxima are 7.3 mm and 0.010%).
    compare_reference(two_loop_gravity(), 0.015, 0.001);
}

#[test]
fn pump_to_tank_matches_epanet() {
    // The f difference reaches 0.60%, changing E3's ~6 m loss by ~26 mm
    // at the reference flow. The resulting shift of the pump operating point
    // gives observed maxima of 21 mm and 0.128%, so allow 35 mm and 0.25%.
    compare_reference(pump_to_tank(), 0.035, 0.0025);
}

// Valve statuses at the reference: PRV E2, PSV E5 and FCV E8 ACTIVE, check valve
// E10 CLOSED (reservoir N10 is above N4), check valve E11 OPEN. The valve heads are
// imposed exactly by both programs (N3 = z + setting, N5 likewise); EPANET's FCV
// flow is 0.005000031 m³/s against its 0.005 setting (single-precision report and
// its 1/CBIG link). The differences left are the pipes' friction factor and gravity,
// as in the cases above: E4/E6 carry whatever the fixed 13.8 m drop N2 → N5 passes,
// and Q ∝ f^(-1/2): the observed 0.29% corresponds to ~0.6% in f. Allow
// 15 mm and 0.5% (observed maxima 7.6 mm at N8 and 0.29% at E6).
#[test]
fn control_valves_match_epanet() {
    let net = control_valves();
    let result = solve_hydraulics(&net, &HydraulicOptions::default()).unwrap();
    let status = |id: EdgeId| {
        let e = result.edges.iter().find(|e| e.edge_id == id).unwrap();
        format!("{:?}", e.valve.as_ref().unwrap().status)
    };
    assert_eq!(
        [status(2), status(5), status(8), status(10), status(11)],
        ["Active", "Active", "Active", "Closed", "Open"].map(String::from)
    );
    compare_reference(net, 0.015, 0.005);
}

// Each throttle valve is an EPANET TCV with K = r·2g·A² (EPANET's g), so both programs
// put the same loss on the same flow through it; what is left is the pipes' friction
// factor and gravity, as above. The valves take most of the 30 m available (E2 ~25 m,
// E5 ~16.6 m), so a ~0.1% flow shift moves the heads around them by tens of mm.
// Allow 30 mm and 0.25% (observed maxima 19.7 mm at N6 and 0.110% at E7).
#[test]
fn throttle_valves_match_epanet_tcvs() {
    compare_reference(throttle_valves(), 0.030, 0.0025);
}
