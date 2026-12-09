use std::f64::consts::{FRAC_PI_2, PI};

use piping_hydraulics::darcy_friction_factor;
use piping_hydraulics::multiphase::{
    multiphase_gradient, solve_multiphase_path, solve_multiphase_segment, FlowPattern, GasDensity,
    MultiphaseError, MultiphaseModel, MultiphaseOptions, MultiphaseSegment, MultiphaseState,
    MultiphaseWarning, PhaseFlowRates, TwoPhaseFluid,
};
use piping_ir::units::GRAVITY;

const P: f64 = 400_000.0;
const PIPE: MultiphaseSegment = MultiphaseSegment {
    diameter_m: 0.0381,
    length_m: 10.0,
    roughness_m: 0.0,
    inclination_rad: 0.0,
};
const FLUID: TwoPhaseFluid = TwoPhaseFluid {
    liquid_density_kg_m3: 998.0,
    liquid_viscosity_pa_s: 1.0e-3,
    surface_tension_n_m: 0.072,
    gas_density: GasDensity::Constant { density_kg_m3: 4.5 },
    gas_viscosity_pa_s: 1.8e-5,
};
const COMPRESSIBLE_FLUID: TwoPhaseFluid = TwoPhaseFluid {
    gas_density: GasDensity::IdealGas {
        molar_mass_kg_mol: 0.028_965,
        compressibility_factor: 1.0,
        temperature_k: 293.15,
    },
    ..FLUID
};

#[track_caller]
fn close(actual: f64, expected: f64, tolerance: f64) {
    let at = std::panic::Location::caller();
    piping_vv::record(
        env!("CARGO_CRATE_NAME"),
        &format!("value checked at multiphase_reference.rs:{}", at.line()),
        expected,
        actual,
        piping_vv::Tol::Abs(tolerance),
        (actual - expected).abs() <= tolerance,
    );
    assert!(
        (actual - expected).abs() <= tolerance,
        "got {actual:.12e}, expected {expected:.12e} ± {tolerance:.3e}"
    );
}

fn rates(pipe: MultiphaseSegment, v_sl: f64, v_sg: f64) -> PhaseFlowRates {
    let area = PI * pipe.diameter_m.powi(2) / 4.0;
    PhaseFlowRates::InSitu {
        liquid_m3_s: v_sl * area,
        gas_m3_s: v_sg * area,
    }
}

#[test]
fn brill_mukherjee_example_4_7_vertical_pressure_gradient() {
    // Brill & Mukherjee, Multiphase Flow in Wells, SPE Monograph 17 (1999),
    // Example 4.7, pp. 43–44, using the in-situ velocities from Example 3.2.
    // https://www.scribd.com/document/231273530/Multiphase-Flow-in-Wells
    // Intermittent; lambda = 0.507, H_L(0) = 0.574, Payne H_L(90) = 0.530.
    // Moody-chart Darcy f_ns = 0.0155, f_tp = 0.0228. Friction and elevation
    // losses are 1.17 and 28.00 lbf/ft³, totaling 0.203 psi/ft (rounded).
    // Holdups and total gradient allow half the last printed decimal.
    // Friction allows one last digit for the Moody-chart reading and rounding.
    let ft_m: f64 = 0.3048;
    let psi_pa = 6_894.757_293_168;
    let lbm_ft3_to_kg_m3 = 0.453_592_37 / ft_m.powi(3);
    let pipe = MultiphaseSegment {
        diameter_m: 0.5 * ft_m,
        length_m: 1.0,
        roughness_m: 0.000_06 * ft_m,
        inclination_rad: FRAC_PI_2,
    };
    let fluid = TwoPhaseFluid {
        liquid_density_kg_m3: 47.61 * lbm_ft3_to_kg_m3,
        liquid_viscosity_pa_s: 0.97e-3,
        surface_tension_n_m: 8.41e-3,
        gas_density: GasDensity::Constant {
            density_kg_m3: 5.88 * lbm_ft3_to_kg_m3,
        },
        gas_viscosity_pa_s: 0.016e-3,
    };
    let result = solve_multiphase_segment(
        pipe,
        fluid,
        rates(pipe, 3.97 * ft_m, 3.86 * ft_m),
        1_700.0 * psi_pa,
        MultiphaseOptions::default(),
    )
    .unwrap();
    let state = result.inlet;
    let pa_m_to_psf_ft = 144.0 * ft_m / psi_pa;
    assert_eq!(state.flow_pattern, Some(FlowPattern::Intermittent));
    close(state.no_slip_liquid_holdup, 0.507, 0.0005);
    close(state.horizontal_liquid_holdup, 0.574, 0.0005);
    close(state.liquid_holdup, 0.530, 0.0005);
    close(state.friction_factor, 0.0228, 0.0001);
    close(state.gradient.friction_pa_m * pa_m_to_psf_ft, 1.17, 0.01);
    // The published elevation calculation uses the rounded holdup of 0.53.
    // Its rounding alone can shift the gradient by up to 0.021 lbf/ft³.
    close(state.gradient.elevation_pa_m * pa_m_to_psf_ft, 28.00, 0.026);
    close(state.gradient.total_pa_m * ft_m / psi_pa, 0.203, 0.0005);
    close(
        result.outlet.pressure_pa,
        state.pressure_pa - state.gradient.total_pa_m,
        1e-6,
    );
    assert!(result
        .warnings
        .contains(&MultiphaseWarning::DiameterOutsideBeggsBrillData));
    assert!(result
        .warnings
        .contains(&MultiphaseWarning::PressureOutsideBeggsBrillData));
}

#[test]
fn both_single_phase_limits_match_darcy_weisbach() {
    let pipe = MultiphaseSegment {
        roughness_m: 4.5e-5,
        inclination_rad: 0.2,
        ..PIPE
    };
    for (v_sl, v_sg, rho, mu, lambda) in [
        (
            0.7,
            0.0,
            FLUID.liquid_density_kg_m3,
            FLUID.liquid_viscosity_pa_s,
            1.0,
        ),
        (0.0, 3.0, 4.5, FLUID.gas_viscosity_pa_s, 0.0),
    ] {
        let v = v_sl + v_sg;
        let re = rho * v * pipe.diameter_m / mu;
        let f = darcy_friction_factor(re, pipe.roughness_m / pipe.diameter_m);
        let friction = f * rho * v * v / (2.0 * pipe.diameter_m);
        let elevation = rho * GRAVITY * pipe.inclination_rad.sin();
        for model in [MultiphaseModel::BeggsBrill, MultiphaseModel::Homogeneous] {
            let result = solve_multiphase_segment(
                pipe,
                FLUID,
                rates(pipe, v_sl, v_sg),
                P,
                MultiphaseOptions {
                    model,
                    ..MultiphaseOptions::default()
                },
            )
            .unwrap();
            assert_eq!(result.inlet.flow_pattern, None);
            assert_eq!(result.inlet.liquid_holdup, lambda);
            close(result.inlet.friction_factor, f, 1e-14);
            close(result.inlet.gradient.friction_pa_m, friction, 1e-12);
            close(result.inlet.gradient.elevation_pa_m, elevation, 1e-12);
            assert_eq!(result.inlet.gradient.acceleration_pa_m, 0.0);
            close(
                result.outlet.pressure_pa,
                P - pipe.length_m * (friction + elevation),
                1e-8,
            );
            assert!(result.warnings.is_empty());
        }
    }
}

fn at_froude(lambda: f64, froude: f64, angle: f64) -> MultiphaseState {
    let pipe = MultiphaseSegment {
        inclination_rad: angle,
        ..PIPE
    };
    let v_m = (froude * GRAVITY * pipe.diameter_m).sqrt();
    multiphase_gradient(
        pipe,
        FLUID,
        rates(pipe, lambda * v_m, (1.0 - lambda) * v_m),
        P,
        MultiphaseModel::BeggsBrill,
    )
    .unwrap()
}

#[test]
fn horizontal_and_downhill_holdup() {
    let lambda: f64 = 0.1;
    let froude: f64 = 0.2;
    let horizontal = 0.98 * lambda.powf(0.4846) / froude.powf(0.0868);
    let flat = at_froude(lambda, froude, 0.0);
    assert_eq!(flat.flow_pattern, Some(FlowPattern::Segregated));
    close(flat.horizontal_liquid_holdup, horizontal, 1e-14);
    assert_eq!(flat.liquid_holdup, flat.horizontal_liquid_holdup);
    assert_eq!(flat.gradient.elevation_pa_m, 0.0);

    let angle: f64 = -0.08;
    let n_lv = lambda
        * (froude * GRAVITY * PIPE.diameter_m).sqrt()
        * (FLUID.liquid_density_kg_m3 / (GRAVITY * FLUID.surface_tension_n_m)).powf(0.25);
    let c = (1.0 - lambda)
        * (4.7 * lambda.powf(-0.3692) * n_lv.powf(0.1244) * froude.powf(-0.5056)).ln();
    let sine = (1.8 * angle).sin();
    let expected = 0.685 * horizontal * (1.0 + c * (sine - 0.333 * sine.powi(3)));
    let downhill = at_froude(lambda, froude, angle);
    close(downhill.horizontal_liquid_holdup, horizontal, 1e-14);
    close(downhill.liquid_holdup, expected, 1e-14);
    assert!(downhill.gradient.elevation_pa_m < 0.0);
}

#[test]
fn revised_flow_map_boundaries_and_transition_continuity() {
    use FlowPattern::*;
    let lambda: f64 = 0.1;
    let l2 = 0.000_925_2 * lambda.powf(-2.4684);
    let l3 = 0.1 * lambda.powf(-1.4516);
    for (lambda, fr, below, above) in [
        (
            0.005,
            316.0 * 0.005_f64.powf(0.302),
            Segregated,
            Distributed,
        ),
        (
            lambda,
            316.0 * lambda.powf(0.302),
            Intermittent,
            Distributed,
        ),
        (lambda, l2, Segregated, Transition),
        (lambda, l3, Transition, Intermittent),
        (0.5, 0.5 * 0.5_f64.powf(-6.738), Intermittent, Distributed),
    ] {
        let left = at_froude(lambda, fr * (1.0 - 1e-8), 0.3);
        let right = at_froude(lambda, fr * (1.0 + 1e-8), 0.3);
        assert_eq!(left.flow_pattern, Some(below));
        assert_eq!(right.flow_pattern, Some(above));
        if below == Transition || above == Transition {
            close(left.liquid_holdup, right.liquid_holdup, 1e-7);
            close(left.gradient.total_pa_m, right.gradient.total_pa_m, 1e-3);
        }
    }

    let fr = (l2 + l3) / 2.0;
    let h_seg = 0.98 * lambda.powf(0.4846) / fr.powf(0.0868);
    let h_int = 0.845 * lambda.powf(0.5351) / fr.powf(0.0173);
    close(
        at_froude(lambda, fr, 0.0).liquid_holdup,
        (h_seg + h_int) / 2.0,
        1e-14,
    );
}

#[test]
fn homogeneous_model_uses_no_slip_mixture_properties() {
    let pipe = MultiphaseSegment {
        inclination_rad: 0.2,
        ..PIPE
    };
    let state = multiphase_gradient(
        pipe,
        FLUID,
        rates(pipe, 0.5, 1.5),
        P,
        MultiphaseModel::Homogeneous,
    )
    .unwrap();
    let rho = 0.25 * 998.0 + 0.75 * 4.5;
    let mu = 0.25 * 1e-3 + 0.75 * 1.8e-5;
    let f = darcy_friction_factor(rho * 2.0 * pipe.diameter_m / mu, 0.0);
    assert_eq!(state.flow_pattern, None);
    close(state.liquid_holdup, 0.25, 1e-14);
    assert_eq!(state.liquid_holdup, state.no_slip_liquid_holdup);
    assert_eq!(state.liquid_holdup, state.horizontal_liquid_holdup);
    close(state.mixture_density_kg_m3, rho, 1e-12);
    close(state.friction_factor, f, 1e-14);
    close(
        state.gradient.total_pa_m,
        rho * GRAVITY * pipe.inclination_rad.sin()
            + f * rho * 2.0_f64.powi(2) / (2.0 * pipe.diameter_m),
        1e-12,
    );
}

#[test]
fn path_preserves_mass_with_pressure_dependent_gas_density() {
    let pipes = [
        MultiphaseSegment {
            length_m: 150.0,
            ..PIPE
        },
        MultiphaseSegment {
            inclination_rad: 0.1,
            ..PIPE
        },
    ];
    let rates = rates(PIPE, 0.2, 4.0);
    let options = MultiphaseOptions::default();
    let result = solve_multiphase_path(&pipes, COMPRESSIBLE_FLUID, rates, P, options).unwrap();
    let first = &result.segments[0];
    let second = &result.segments[1];
    assert!(result.outlet_pressure_pa < first.outlet.pressure_pa);
    assert_eq!(first.outlet.pressure_pa, second.inlet.pressure_pa);
    assert_eq!(
        first.outlet.gas_density_kg_m3,
        second.inlet.gas_density_kg_m3
    );
    assert_eq!(
        first.outlet.no_slip_liquid_holdup,
        second.inlet.no_slip_liquid_holdup
    );
    assert!(second.outlet.gas_density_kg_m3 < first.inlet.gas_density_kg_m3);
    assert!(second.outlet.no_slip_liquid_holdup < first.inlet.no_slip_liquid_holdup);

    let gradient = first.inlet.gradient;
    let rho = first.inlet.no_slip_liquid_holdup * COMPRESSIBLE_FLUID.liquid_density_kg_m3
        + (1.0 - first.inlet.no_slip_liquid_holdup) * first.inlet.gas_density_kg_m3;
    let kinetic = rho * 4.2 * 4.0 / P;
    close(
        gradient.acceleration_pa_m,
        gradient.total_pa_m * kinetic,
        1e-12,
    );
    for (segment, pipe) in result.segments.iter().zip(pipes) {
        assert!(segment.mean_gradient.acceleration_pa_m > 0.0);
        close(
            segment.inlet.pressure_pa - segment.outlet.pressure_pa,
            segment.mean_gradient.total_pa_m * pipe.length_m,
            1e-8,
        );
    }
}

#[test]
fn rejects_invalid_inputs_and_out_of_domain_pressure_marches() {
    let nominal_rates = rates(PIPE, 0.1, 2.0);
    for (pipe, pressure, options) in [
        (
            MultiphaseSegment {
                inclination_rad: f64::NAN,
                ..PIPE
            },
            P,
            MultiphaseOptions::default(),
        ),
        (
            MultiphaseSegment {
                diameter_m: 0.0,
                ..PIPE
            },
            P,
            MultiphaseOptions::default(),
        ),
        (PIPE, 0.0, MultiphaseOptions::default()),
        (
            PIPE,
            P,
            MultiphaseOptions {
                substeps: 0,
                ..MultiphaseOptions::default()
            },
        ),
    ] {
        assert!(matches!(
            solve_multiphase_segment(pipe, FLUID, nominal_rates, pressure, options),
            Err(MultiphaseError::InvalidInput(_))
        ));
    }
    let pipe = MultiphaseSegment {
        length_m: 100.0,
        inclination_rad: FRAC_PI_2,
        ..PIPE
    };
    assert!(matches!(
        solve_multiphase_segment(
            pipe,
            FLUID,
            rates(pipe, 1.0, 0.0),
            P,
            MultiphaseOptions::default()
        ),
        Err(MultiphaseError::NonPositivePressure { .. })
    ));
    assert!(matches!(
        multiphase_gradient(
            PIPE,
            COMPRESSIBLE_FLUID,
            rates(PIPE, 0.0, 500.0),
            P,
            MultiphaseModel::Homogeneous
        ),
        Err(MultiphaseError::AccelerationLimit { .. })
    ));
}
