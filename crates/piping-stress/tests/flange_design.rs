use piping_ir::{
    EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingEdge,
    PipingNetwork, PipingNode, SupportKind,
};
use piping_stress::flange_design::{
    check_flange_design, BoltPattern, FlangeAllowables, FlangeDesignInput, FlangeDesignType,
    FlangeGasket, FlangeGeometry, FlangeLoadState, FlangeLocation, FlangeStressChecks, FlangeYield,
    GasketFacing, GasketFactors, GasketTableBasis, Pcc1Input,
};
use piping_stress::{flanges::equivalent_pressure_kpa, StressOptions};

const IN: f64 = 25.4;
const IN2: f64 = IN * IN;
const PSI: f64 = 0.006_894_757_293_168;
const KSI: f64 = PSI * 1000.0;
const LBF_KN: f64 = PSI * IN2 / 1000.0;
const IN_LBF_KNM: f64 = LBF_KN * IN / 1000.0;

/// Compares each value with its published counterpart (relative tolerance) and records it
/// for the V&V manual under `labels` (quantity and unit).
fn check_values(labels: &[&str], actual: &[f64], published: &[f64], tolerance: f64) {
    assert_eq!(actual.len(), published.len());
    assert_eq!(labels.len(), published.len());
    let max_error = actual
        .iter()
        .zip(published)
        .zip(labels)
        .map(|((&a, &p), label)| {
            let error = ((a - p) / p).abs();
            piping_vv::record(
                env!("CARGO_CRATE_NAME"),
                label,
                p,
                a,
                piping_vv::Tol::Rel(tolerance),
                error <= tolerance,
            );
            assert!(
                error <= tolerance,
                "{label}: {a} vs {p}, relative error {error}"
            );
            error
        })
        .fold(0.0_f64, f64::max);
    println!("maximum relative error {:.5}%", max_error * 100.0);
}

/// Labels of [`stresses`], prefixed with the load state.
fn stress_labels(state: &str) -> [String; 5] {
    [
        format!("{state} flange moment M_o, in·lbf"),
        format!("{state} longitudinal hub stress S_H, psi"),
        format!("{state} radial flange stress S_R, psi"),
        format!("{state} tangential flange stress S_T, psi"),
        format!("{state} rigidity index J"),
    ]
}

fn labels(v: &[String]) -> Vec<&str> {
    v.iter().map(String::as_str).collect()
}

fn allowables() -> (FlangeAllowables, FlangeAllowables) {
    (
        FlangeAllowables {
            flange_mpa: 17800.0 * PSI,
            neck_mpa: 18800.0 * PSI,
            bolt_mpa: 25.0 * KSI,
            modulus_mpa: 26e6 * PSI,
        },
        FlangeAllowables {
            flange_mpa: 20000.0 * PSI,
            neck_mpa: 20000.0 * PSI,
            bolt_mpa: 25.0 * KSI,
            modulus_mpa: 29.4e6 * PSI,
        },
    )
}

fn e4_16_1_input() -> FlangeDesignInput {
    let (operating, seating) = allowables();
    FlangeDesignInput {
        geometry: FlangeGeometry {
            flange_type: FlangeDesignType::IntegralWeldNeck,
            outside_diameter_mm: 32.875 * IN,
            bore_mm: 26.25 * IN,
            bolt_circle_mm: 31.25 * IN,
            thickness_mm: 1.4375 * IN,
            hub_small_mm: 0.3125 * IN,
            hub_large_mm: 0.6875 * IN,
            hub_length_mm: 2.125 * IN,
        },
        bolts: BoltPattern {
            count: 44,
            diameter_mm: 0.75 * IN,
            hole_diameter_mm: 0.875 * IN,
            root_area_per_bolt_mm2: 0.302 * IN2,
            check_spacing: false,
        },
        gasket: FlangeGasket {
            contact_id_mm: 29.0 * IN,
            contact_od_mm: 30.0 * IN,
            facing: GasketFacing::NubbinColumnIi {
                nubbin_width_mm: 0.125 * IN,
            },
            factors: GasketFactors::FlatJacketedIronOrSoftSteel,
            table_basis: GasketTableBasis::UsCustomary,
        },
        design_pressure_mpa: 135.0 * PSI,
        operating,
        seating,
        pcc1: None,
    }
}

fn stresses(checks: &FlangeStressChecks) -> [f64; 5] {
    [
        checks.moment_knm / IN_LBF_KNM,
        checks.sh_mpa.value / PSI,
        checks.sr_mpa.value / PSI,
        checks.st_mpa.value / PSI,
        checks.rigidity_j.value,
    ]
}

/// ASME PTB-4-2013 E4.16.1, integral flange.
#[test]
fn ptb_4_2013_e4_16_1_integral() {
    let result = check_flange_design(&e4_16_1_input(), None).unwrap();
    let operating = &result.operating_cases[0];
    check_values(
        &[
            "gasket factor m",
            "gasket seating stress y, psi",
            "effective gasket width b, in",
            "gasket reaction diameter G, in",
            "operating bolt load W_m1, lbf",
            "operating flange design bolt load W, lbf",
            "seating bolt load W_m2, lbf",
            "seating flange design bolt load W, lbf",
            "required bolt area A_m, in²",
        ],
        &[
            result.m,
            result.y_mpa / PSI,
            result.effective_gasket_width_mm / IN,
            result.gasket_reaction_diameter_mm / IN,
            operating.wm1_kn / LBF_KN,
            operating.w_kn / LBF_KN,
            result.wm2_kn / LBF_KN,
            result.seating_w_kn / LBF_KN,
            result.bolt_area_mm2.limit / IN2,
        ],
        &[
            3.75, 7600.0, 0.2031, 29.5, 111329.5, 111329.5, 143052.5, 237626.3, 5.7221,
        ],
        0.001,
    );
    check_values(
        &labels(&stress_labels("operating")),
        &stresses(&operating.checks),
        &[206634.6, 17789.3, 6153.9, 5553.8, 0.8319],
        0.001,
    );
    check_values(
        &labels(&stress_labels("seating")),
        &stresses(&result.seating),
        &[207923.0, 17900.3, 6192.3, 5588.3, 0.7403],
        0.001,
    );
    assert_eq!(operating.checks.sh_mpa.limit, 1.5 * 17800.0 * PSI);
    assert!(result.passed);
}

/// ASME PTB-4-2013 E4.16.2, loose slip-on flange with hub.
#[test]
fn ptb_4_2013_e4_16_2_loose_slip_on() {
    let (operating, seating) = allowables();
    let input = FlangeDesignInput {
        geometry: FlangeGeometry {
            flange_type: FlangeDesignType::LooseHub,
            outside_diameter_mm: 30.5 * IN,
            bore_mm: 20.20 * IN,
            bolt_circle_mm: 27.0 * IN,
            thickness_mm: 2.44 * IN,
            hub_small_mm: 1.46 * IN,
            hub_large_mm: 1.46 * IN,
            hub_length_mm: 1.25 * IN,
        },
        bolts: BoltPattern {
            count: 24,
            diameter_mm: 1.25 * IN,
            hole_diameter_mm: 1.375 * IN,
            root_area_per_bolt_mm2: 0.929 * IN2,
            check_spacing: false,
        },
        gasket: FlangeGasket {
            contact_id_mm: 20.875 * IN,
            contact_od_mm: 22.875 * IN,
            facing: GasketFacing::Flat,
            factors: GasketFactors::Custom {
                m: 2.0,
                y_mpa: 2500.0 * PSI,
            },
            table_basis: GasketTableBasis::UsCustomary,
        },
        design_pressure_mpa: 450.0 * PSI,
        operating,
        seating,
        pcc1: None,
    };
    let result = check_flange_design(&input, None).unwrap();
    let operating = &result.operating_cases[0];
    check_values(
        &[
            "effective gasket width b, in",
            "gasket reaction diameter G, in",
            "operating bolt load W_m1, lbf",
            "seating bolt load W_m2, lbf",
            "seating flange design bolt load W, lbf",
        ],
        &[
            result.effective_gasket_width_mm / IN,
            result.gasket_reaction_diameter_mm / IN,
            operating.wm1_kn / LBF_KN,
            result.wm2_kn / LBF_KN,
            result.seating_w_kn / LBF_KN,
        ],
        &[0.3536, 22.1678, 218005.0, 61563.7, 387702.5],
        0.001,
    );
    check_values(
        &labels(&stress_labels("operating")),
        &stresses(&operating.checks),
        &[683110.5, 3866.4, 4082.0, 17286.6, 1.6399],
        0.001,
    );
    check_values(
        &labels(&stress_labels("seating")),
        &stresses(&result.seating),
        &[936728.0, 5301.9, 5597.5, 23704.6, 1.9887],
        0.001,
    );
    assert!(!result.seating.st_mpa.passed);
    assert!(!operating.checks.rigidity_j.passed);
    assert!(!result.seating.rigidity_j.passed);
    assert!(!result.passed);
}

/// ASME PCC-1-2010 O-4.3, NPS 3 Class 300 at ambient temperature.
#[test]
fn pcc_1_2010_o_4_3_nps_3_class_300() {
    // VIII-1 geometry has no effect on this assembly benchmark. O-4.3 supplies its own limits.
    let mut input = e4_16_1_input();
    input.bolts.count = 8;
    input.bolts.root_area_per_bolt_mm2 = 0.3019 * IN2;
    input.design_pressure_mpa = 750.0 * PSI;
    input.pcc1 = Some(Pcc1Input {
        gasket_area_mm2: 5.17 * IN2,
        gasket_id_mm: 4.19 * IN,
        gasket_target_mpa: 30.0 * KSI,
        gasket_min_seating_mpa: 12.5 * KSI,
        gasket_min_operating_mpa: 6.0 * KSI,
        gasket_max_mpa: 40.0 * KSI,
        gasket_retained_fraction: None,
        gasket_max_rotation_deg: 1.0,
        bolt_min_mpa: 35.0 * KSI,
        bolt_max_mpa: 75.0 * KSI,
        flange_limit_mpa: 63.0 * KSI,
        flange_rotation_at_limit_deg: 0.32,
        flange_yield: Some(FlangeYield {
            assembly_mpa: 36.0 * KSI,
            operating_mpa: 36.0 * KSI,
        }),
        nut_factor: Some(0.2),
        assembly_stress_mpa: None,
    });
    let output = check_flange_design(&input, None).unwrap().pcc1.unwrap();
    check_values(
        &[
            "selected bolt assembly stress, ksi",
            "assembly bolt load (8 bolts), lbf",
        ],
        &[
            output.selected_stress_mpa / KSI,
            output.assembly_load_kn / LBF_KN,
        ],
        &[63.0, 63000.0 * 8.0 * 0.3019],
        1e-12,
    );
    // The publication reports several limits to whole ksi and the torque approximately.
    check_values(
        &[
            "bolt stress for the gasket target stress, ksi",
            "bolt stress limit for minimum gasket seating, ksi",
            "bolt stress limit for minimum gasket operating stress, ksi",
            "bolt stress limit for maximum gasket stress, ksi",
            "bolt stress limit for flange rotation, ksi",
            "torque per bolt, ft·lbf",
        ],
        &[
            output.target_from_gasket_mpa / KSI,
            output.gasket_seating.limit / KSI,
            output.gasket_operating.limit / KSI,
            output.gasket_max.limit / KSI,
            output.flange_rotation.limit / KSI,
            output.torque_per_bolt_nm.unwrap() / (12.0 * IN_LBF_KNM * 1000.0),
        ],
        &[64.0, 26.7, 24.0, 85.0, 197.0, 240.0],
        0.025,
    );
    assert!(output.passed);
    assert_eq!(output.gasket_retained_fraction, 0.7);

    let pcc = input.pcc1.as_mut().unwrap();
    pcc.gasket_max_rotation_deg = 0.1;
    let failed = check_flange_design(&input, None).unwrap().pcc1.unwrap();
    assert!(!failed.passed);
    assert!(!failed.flange_rotation.passed);
}

#[test]
fn flange_checks_use_local_cut_forces_in_each_condition() {
    let node = |id, x, support, external_load_kn| PipingNode {
        id,
        name: None,
        position: [x, 0.0, 0.0],
        support,
        external_load_kn,
        hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
        imposed_displacement_m: None,
    };
    let condition = |id: &str, pressure_pa| OperatingCondition {
        id: id.into(),
        name: id.into(),
        temperature_c: 20.0,
        pressure_pa,
        cycles: 7000,
    };
    let mut network = PipingNetwork {
        name: "Flange cantilever".into(),
        version: 1,
        install_temperature_c: 20.0,
        fluid: Fluid::water_20c(),
        materials: [("a106".into(), MaterialSpec::a106_gr_b())].into(),
        conditions: vec![condition("low", 200_000.0), condition("high", 1_200_000.0)],
        nodes: vec![
            node(1, 0.0, SupportKind::Anchor, None),
            node(
                2,
                2.0,
                SupportKind::Free,
                Some([25.0, 0.0, 0.0, 19.0, 3.0, 4.0]),
            ),
        ],
        edges: vec![PipingEdge {
            hydraulic_data: Default::default(),
            id: 7,
            name: None,
            from: 1,
            to: 2,
            material: "a106".into(),
            kind: EdgeKind::Pipe {
                dn: 150,
                schedule: "40".into(),
                roughness_m: 0.0,
                minor_loss_k: 0.0,
                bend_radius_m: None,
                insulation_thickness_m: 0.0,
                insulation_density_kg_m3: 0.0,
            },
        }],
        stress_data: Default::default(),
        obstacles: vec![],
    };
    let input = e4_16_1_input();
    let options = StressOptions::default();
    let fixed = FlangeLocation {
        node_id: 1,
        edge_id: 7,
    };
    let free = FlangeLocation {
        node_id: 2,
        edge_id: 7,
    };
    let solve = |network: &PipingNetwork, location| {
        check_flange_design(&input, Some((network, location, &options))).unwrap()
    };
    let fixed_result = solve(&network, fixed);
    let free_result = solve(&network, free);
    assert_eq!(free_result.operating_cases.len(), 5);
    for (i, (id, pressure)) in [("low", 0.2), ("high", 1.2)].into_iter().enumerate() {
        let free_case = &free_result.operating_cases[2 * i + 2];
        let fixed_case = &fixed_result.operating_cases[2 * i + 2];
        assert_eq!(free_case.load_state, FlangeLoadState::Operating);
        assert_eq!(free_case.condition_id.as_deref(), Some(id));
        assert!((free_case.external_axial_kn - 25.0).abs() < 1e-8);
        assert!((free_case.external_bending_knm - 5.0).abs() < 1e-8);
        assert_ne!(
            free_case.external_bending_knm,
            fixed_case.external_bending_knm
        );
        let external =
            equivalent_pressure_kpa(25.0, 5.0, free_result.gasket_reaction_diameter_mm / 1000.0)
                / 1000.0;
        assert!((free_case.equivalent_pressure_mpa - (pressure + external)).abs() < 1e-10);
        let pressure_only = check_flange_design(
            &FlangeDesignInput {
                design_pressure_mpa: pressure + external,
                ..input
            },
            None,
        )
        .unwrap();
        assert!(
            (free_case.checks.st_mpa.value - pressure_only.operating_cases[0].checks.st_mpa.value)
                .abs()
                < 1e-8
        );
    }

    // The register must use simultaneous loads at both ends, not
    // mix the highest pressure with another condition's section forces.
    use piping_stress::flange_design::{review_flanges, FlangeSpec};
    use piping_stress::flanges::{FlangeClass, FlangeMaterialGroup};
    let cut = |location| FlangeSpec {
        location,
        flange_class: FlangeClass::Class300,
        material_group: FlangeMaterialGroup::Group1_1,
        gasket_diameter_mm: 200.0,
    };
    let register = [cut(free), cut(fixed)];
    let batch = review_flanges(&network, &register, &options).unwrap();
    for (row, reference) in batch.rows.iter().zip([&free_result, &fixed_result]) {
        assert!(row.issue.is_none());
        assert_eq!(row.cases.len(), 4);
        for (reading, single) in row.cases.iter().zip(&reference.operating_cases[1..]) {
            assert_eq!(&reading.condition_id, single.condition_id.as_ref().unwrap());
            assert_eq!(reading.load_state, single.load_state);
            assert_eq!(reading.axial_kn, single.external_axial_kn);
            assert_eq!(reading.bending_knm, single.external_bending_knm);
            assert_eq!(reading.pressure_kpa, single.pressure_mpa * 1000.);
        }
    }
    let governing = &batch.rows[0].cases[3];
    let expected = 1200.0
        + (4.0 * 25.0 / 0.2_f64.powi(2) + 16.0 * 5.0 / 0.2_f64.powi(3)) / std::f64::consts::PI;
    assert!((governing.ratio - expected / 5110.).abs() < 1e-10);
    let mut outside = options.clone();
    outside
        .edge_temperatures_c_by_condition
        .insert("high".into(), [(7, 460.)].into());
    let mut short_table = cut(fixed);
    short_table.material_group = FlangeMaterialGroup::Group2_3;
    let partial = review_flanges(&network, &[cut(free), short_table], &outside).unwrap();
    assert_eq!(partial.rows[0].cases[3].temperature_c, 460.);
    assert!(partial.rows[1].issue.as_ref().unwrap().contains("high"));
    assert!(partial.rows[1].cases.is_empty());

    // Reverse the element so the same free cut is evaluated at its local start.
    (network.edges[0].from, network.edges[0].to) = (2, 1);
    let reversed = solve(&network, free);
    assert!((reversed.operating_cases[2].external_axial_kn - 25.0).abs() < 1e-8);
    assert!((reversed.operating_cases[2].external_bending_knm - 5.0).abs() < 1e-8);
}
