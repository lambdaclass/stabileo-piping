//! Pressure cycles with competing equilibria or a contact at the stick/slide boundary.
//! The force references come from the planar enumeration in experimental/support-validation.
//! See docs/CONTACT_AMBIGUITY.md for the two layout sets and replay commands.
use piping_ir::{BilinearStop, PipingNetwork, SupportKind};
use piping_stress::{
    pressure_cycle::review_pressure_cycle, solve_bilinear_stress, solve_stress,
    support_loads::{support_load_sheet, SupportLoadSheetOptions},
    StressOptions,
};

const FINDING: &str = "More than one support equilibrium";

struct Layout {
    rest: f64,
    corner: f64,
    lift: f64,
    /// Height, clearance, friction and seat offset (X, Z) of the guides at N4 and N5.
    guides: [(f64, f64, f64, [f64; 2]); 2],
}

fn network(l: &Layout) -> PipingNetwork {
    let request: serde_json::Value = serde_json::from_str(include_str!(
        "../../../experimental/support-validation/pressure-guides.json"
    ))
    .unwrap();
    let mut net: PipingNetwork = serde_json::from_value(request["network"].clone()).unwrap();
    for n in &mut net.nodes {
        match n.id {
            2 => n.position = [l.rest, 0., 0.],
            3 => {
                n.position = [l.corner, 0., 0.];
                n.external_load_kn = Some([0., 0., l.lift, 0., 0., 0.]);
            }
            4 | 5 => {
                let (z, gap, mu, [x, up]) = l.guides[n.id - 4];
                n.position = [l.corner, 0., z];
                n.imposed_displacement_m = Some([x, 0., up]);
                let SupportKind::Guide { friction, clearance_m, .. } = &mut n.support else {
                    panic!("guide")
                };
                (*friction, *clearance_m) = (mu, gap);
            }
            _ => {}
        }
    }
    net
}

/// Seed 283: three equilibria at the first load.
const FIRST_LOAD: Layout = Layout {
    rest: 5.,
    corner: 6.,
    lift: 3.2,
    guides: [(1.5, 1e-3, 0.5, [2.5e-4, 4e-3]), (4.5, 3e-4, 0.3, [-1e-3, 4e-3])],
};

/// Seed 593: three equilibria at full pressure, one equilibrium on the way there.
const FULL_PRESSURE: Layout = Layout {
    rest: 3.,
    corner: 5.,
    lift: 2.5,
    guides: [(2., 1e-3, 0.5, [1e-3, 0.012]), (3.5, 3e-4, 0.2, [-5e-4, 0.012])],
};

/// Enumerated force on the pipe at N4 (X, Y, Z) in each equilibrium, as the message writes it.
const FIRST_LOAD_N4: [&str; 3] =
    ["(0.8066, 0.0000, 0.4033)", "(0.8061, 0.0000, 0.4030)", "(0.0000, 0.0000, 0.0000)"];
const FULL_PRESSURE_N4: [&str; 3] =
    ["(3.8555, 0.0000, 1.9277)", "(3.5778, 0.0000, 1.7889)", "(0.3822, 0.0000, 0.1911)"];

fn listed(text: &str, forces: &[&str]) -> usize {
    forces.iter().filter(|f| text.contains(*f)).count()
}

fn pressure_options() -> StressOptions {
    StressOptions { enable_bourdon: true, ..Default::default() }
}

#[test]
fn a_cycle_stops_at_the_load_with_several_equilibria() {
    for (layout, step, forces) in [(FIRST_LOAD, 0, FIRST_LOAD_N4), (FULL_PRESSURE, 8, FULL_PRESSURE_N4)] {
        let error = review_pressure_cycle(&network(&layout), "LOW", "HIGH", 8, 1).unwrap_err();
        assert!(error.starts_with(&format!("Pressure step {step} at ")) && error.contains(FINDING), "{error}");
        assert!(error.contains("At N4 "), "{error}");
        assert_eq!(listed(&error, &forces), 2, "both forces must be enumerated equilibria: {error}");
    }
}

/// With friction 0.4 at N4 the enumeration finds one equilibrium at every step.
#[test]
fn the_same_layouts_with_less_friction_still_complete() {
    for mut layout in [FIRST_LOAD, FULL_PRESSURE] {
        layout.guides[0].2 = 0.4;
        let cycle = review_pressure_cycle(&network(&layout), "LOW", "HIGH", 8, 1).unwrap();
        assert_eq!(cycle.steps.len(), 17);
        assert!(!cycle.warnings.iter().any(|w| w.contains(FINDING)), "{:?}", cycle.warnings);
    }
}

#[test]
fn design_results_with_several_equilibria_never_pass() {
    let net = network(&FIRST_LOAD);
    let result = solve_stress(&net, &pressure_options()).unwrap();
    assert!(!result.converged && !result.passed && !result.certificate.linear_certified);
    let warning = result.warnings.iter().find(|w| w.contains(FINDING)).expect("explained");
    assert_eq!(listed(warning, &FIRST_LOAD_N4), 2, "{warning}");

    let sheet =
        support_load_sheet(&net, &net.conditions[0], &pressure_options(), &SupportLoadSheetOptions::default()).unwrap();
    assert!(!sheet.converged);
    assert!(sheet.warnings.iter().any(|w| w.contains(FINDING)), "{:?}", sheet.warnings);
}

/// A stop at the corner far too soft to move the pipe. Its yield travel decides which of the
/// equilibria agree with one stop state.
fn with_soft_stop(yield_m: f64) -> PipingNetwork {
    let mut net = network(&FIRST_LOAD);
    let corner = net.nodes.iter_mut().find(|n| n.id == 3).unwrap();
    corner.support = SupportKind::Flexible { k_trans_kn_m: [0., 0., 1e-3], k_rot_knm_rad: [0.; 3] };
    let stop = BilinearStop { dof: 2, yield_load: Some(1e-3 * yield_m), second_stiffness: 5e-4 };
    net.stress_data.bilinear_stops.insert(3, vec![stop]);
    net
}

#[test]
fn bilinear_stops_must_agree_with_the_second_equilibrium() {
    // Far from yield every equilibrium agrees with the stop.
    let error = solve_bilinear_stress(&with_soft_stop(1.), &pressure_options()).unwrap_err();
    assert!(error.contains(FINDING) && error.contains("Results withheld"), "{error}");
    // The stop yields at 2 mm of travel. The accepted state moves the corner 0.77 mm. The
    // others lift it 4 mm, past yield, so they are not equilibria with this stop state.
    let result = solve_bilinear_stress(&with_soft_stop(2e-3), &pressure_options()).unwrap();
    assert!(result.converged && !result.passed);
    assert!(result.warnings.iter().any(|w| w.contains("second contact state") && w.contains("bilinear stops")));
}

/// Previously the solver stalled with unique contact forces at steps 4 and 3.
/// The independent reference first admits three states at steps 6 and 4.
#[test]
fn retry_preserves_slider_history_up_to_the_first_ambiguous_step() {
    let cases = [
        (
            Layout {
                rest: 3.,
                corner: 5.,
                lift: 3.2,
                guides: [(2., 2e-4, 0.5, [2.5e-4, 0.012]), (3.5, 2e-4, 0.5, [5e-4, 0.001])],
            },
            6,
            ["(1.9649, 0.0000, 0.9825)", "(2.3615, 0.0000, 1.1807)", "(2.2477, 0.0000, 1.1239)"],
        ),
        (
            Layout {
                rest: 4.,
                corner: 7.,
                lift: 3.2,
                guides: [(1.5, 1e-3, 0.5, [2.5e-4, 0.008]), (3.5, 1e-3, 0.2, [2.5e-4, 0.004])],
            },
            4,
            ["(0.0000, 0.0000, 0.0000)", "(0.5465, 0.0000, 0.2733)", "(0.0266, 0.0000, 0.0133)"],
        ),
    ];
    for (layout, step, forces) in cases {
        let error = review_pressure_cycle(&network(&layout), "LOW", "HIGH", 8, 1).unwrap_err();
        assert!(error.starts_with(&format!("Pressure step {step} at ")) && error.contains(FINDING), "{error}");
        assert!(error.contains("At N4 "), "{error}");
        assert_eq!(listed(&error, &forces), 2, "{error}");
    }
}

/// High-friction seeds 1109 and 1311 reach the sticking boundary on unloading.
/// Compare with the enumerated force, whichever tangent represents the boundary.
#[test]
fn unloading_at_the_friction_boundary_retains_the_enumerated_force() {
    let cases = [
        (
            Layout {
                rest: 3.5,
                corner: 4.5,
                lift: 3.2,
                guides: [(2., 2e-4, 0.5, [-5e-4, 0.008]), (3.5, 2e-4, 0.6, [-1e-3, 0.012])],
            },
            9, 4, 1.501426916034, 0.750713458017,
        ),
        (
            Layout {
                rest: 2.5,
                corner: 4.5,
                lift: 3.2,
                guides: [(2., 3e-4, 0.5, [-1e-3, 0.008]), (3.5, 3e-4, 1., [1e-3, 0.012])],
            },
            16, 5, 1.066737535333, 1.066737535333,
        ),
    ];
    for (layout, step, node, normal, shear) in cases {
        let cycle = review_pressure_cycle(&network(&layout), "LOW", "HIGH", 8, 1).unwrap();
        assert_eq!(cycle.steps.len(), 17);
        let face = cycle.steps[step].contacts.iter()
            .find(|c| c.node_id == node && c.normal == [1., 0., 0.]).unwrap();
        assert_ne!(face.state, "open");
        assert!((face.normal_kn - normal).abs() < 1e-8);
        assert!((face.friction_kn[2] - shear).abs() < 1e-8);
        assert!((face.friction_kn[2] - face.limit_kn).abs() < 1e-8);
    }
}
