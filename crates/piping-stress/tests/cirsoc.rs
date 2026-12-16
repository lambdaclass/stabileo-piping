use piping_ir::{
    EdgeKind, Fluid, HydraulicNodeKind, MaterialSpec, OperatingCondition, PipingEdge,
    PipingNetwork, PipingNode, SupportKind,
};
use piping_stress::cirsoc::*;
use piping_stress::dynamics::{
    asce7_design_spectrum, interpolate_spectrum, ModalCombinationRule, ModalOptions,
};
use piping_stress::occasional::{
    solve_asce7_seismic, solve_asce7_wind, Asce7SeismicSpec, Asce7WindSpec, WindDirection,
    WindExposure,
};
use piping_stress::StressOptions;

#[track_caller]
fn close(actual: f64, expected: f64) {
    let tolerance = 1e-8 * expected.abs().max(1.0);
    let at = std::panic::Location::caller();
    piping_vv::record_with(
        env!("CARGO_CRATE_NAME"),
        &format!("value checked at cirsoc.rs:{}", at.line()),
        expected,
        actual,
        "1e-8·max(|D|, 1)",
        (actual - expected).abs() <= tolerance,
    );
    assert!(
        (actual - expected).abs() <= tolerance,
        "got {actual}, expected {expected}"
    );
}

fn seismic_spec() -> CirsocSeismicSpec {
    CirsocSeismicSpec {
        site: CirsocSeismicSite {
            zone: Some(4),
            as_g: None,
            location: None,
            soil: CirsocSoil::SC,
        },
        group: CirsocSeismicGroup::B,
        structure_height_m: 20.0,
        reference_z_m: 0.0,
        high_importance: false,
        response_modification_rp: None,
        vertical: CirsocVerticalSeismic::PermanentDown,
        contents_permanent: false,
        k_factor: None,
    }
}

fn wind_spec() -> CirsocWindSpec {
    CirsocWindSpec {
        city: Some("Comodoro Rivadavia".into()),
        speed_m_s: None,
        risk_category: CirsocWindRisk::II,
        exposure: WindExposure::C,
        direction: WindDirection::PlusY,
        ground_z_m: 0.0,
        terrain_altitude_m: None,
        kzt: None,
        gust_factor_g: None,
        surface: CirsocPipeSurface::Smooth,
        members: Default::default(),
        k_factor: None,
    }
}

fn cantilever() -> PipingNetwork {
    let node = |id, position, support| PipingNode {
        id,
        name: None,
        position,
        hydraulic: HydraulicNodeKind::Junction { demand_m3_s: 0.0 },
        support,
        imposed_displacement_m: None,
        external_load_kn: None,
    };
    PipingNetwork {
        version: 1,
        name: "6 m cantilever at z = 10 m".into(),
        install_temperature_c: 21.0,
        fluid: Fluid::water_20c(),
        materials: [("steel".into(), MaterialSpec::a106_gr_b())].into(),
        conditions: vec![OperatingCondition {
            id: "OPE".into(),
            name: "Ambient".into(),
            temperature_c: 21.0,
            pressure_pa: 0.0,
            cycles: 1,
        }],
        nodes: vec![
            node(1, [0.0, 0.0, 10.0], SupportKind::Anchor),
            node(2, [6.0, 0.0, 10.0], SupportKind::Free),
        ],
        edges: vec![PipingEdge {
            hydraulic_data: Default::default(),
            id: 1,
            name: None,
            from: 1,
            to: 2,
            kind: EdgeKind::Pipe {
                dn: 200,
                schedule: "40".into(),
                roughness_m: 0.0,
                minor_loss_k: 0.0,
                bend_radius_m: None,
                insulation_thickness_m: 0.0,
                insulation_density_kg_m3: 0.0,
            },
            material: "steel".into(),
        }],
        obstacles: vec![],
        stress_data: Default::default(),
    }
}

#[test]
fn seismic_tables_height_and_limits() {
    let mut spec = seismic_spec();
    let coefficients = spec.site.design_coefficients().unwrap();
    close(coefficients.ca, 0.37);
    close(coefficients.cv, 0.612); // 0.51 × Nv = 0.51 × 1.2
    close(coefficients.t1_s, 0.132_324_324_324);
    close(coefficients.t2_s, 0.661_621_621_622);
    close(coefficients.t3_s, 13.0);

    let factors = CirsocPipeFactors::ductile(&spec).unwrap();
    close(
        factors.horizontal_fp_wp(0.37, 0.5).unwrap(),
        0.308_333_333_333,
    );
    close(factors.horizontal_fp_wp(0.37, 0.0).unwrap(), 0.2775);
    close(factors.horizontal_fp_wp(0.37, 1.0).unwrap(), 0.4625);
    assert!(factors.horizontal_fp_wp(0.37, 1.2).is_err());
    assert!(factors.horizontal_fp_wp(f64::NAN, 0.5).is_err());

    spec.group = CirsocSeismicGroup::Ao;
    spec.response_modification_rp = Some(1.0); // elastic response under §10.2.3
    let factors = CirsocPipeFactors::ductile(&spec).unwrap();
    close(factors.ip, 1.5);
    close(factors.horizontal_fp_wp(0.37, 1.0).unwrap(), 2.22); // 4 × 0.37 × 1.5

    spec.site.zone = None;
    spec.site.as_g = Some(0.15);
    spec.site.soil = CirsocSoil::SD;
    let coefficients = spec.site.design_coefficients().unwrap();
    assert_eq!((coefficients.zone, coefficients.spectral_type), (2, 2));
    close(coefficients.ca, 0.22);
    close(coefficients.cv, 0.32); // no Nv multiplier in zones 1–2
    close(coefficients.t3_s, 5.0);

    for (group, gamma) in [
        (CirsocSeismicGroup::Ao, 1.5),
        (CirsocSeismicGroup::A, 1.3),
        (CirsocSeismicGroup::B, 1.0),
        (CirsocSeismicGroup::C, 0.8),
    ] {
        close(group.gamma_r(), gamma);
    }
}

#[test]
fn annex_a_locations_and_unsupported_seismic_inputs() {
    for (province, department, zone) in [
        ("Neuquen", "Añelo", 1),
        ("Mendoza", "Luján de Cuyo", 4),
        ("Rio Negro", "Bariloche", 2),
        ("Chubut", "Escalante", 0),
        ("Santa Cruz", "Magallanes", 0),
        ("Salta", "La Capital", 3),
    ] {
        assert_eq!(seismic_zone(province, department).unwrap(), zone);
    }
    assert!(seismic_zone("Tierra del Fuego", "Ushuaia")
        .unwrap_err()
        .contains("multiple"));
    assert!(seismic_zone("Mendoza", "Malargue")
        .unwrap_err()
        .contains("multiple"));

    let mut spec = seismic_spec();
    spec.site.soil = CirsocSoil::SF;
    assert!(spec
        .site
        .design_coefficients()
        .unwrap_err()
        .contains("site-specific"));
    spec.site.soil = CirsocSoil::SB;
    spec.site.zone = Some(5);
    assert!(spec.site.design_coefficients().is_err());
    spec.site.zone = Some(4);
    spec.site.as_g = Some(0.35);
    assert!(spec.site.design_coefficients().is_err());
    spec.site.zone = None;
    spec.site.as_g = Some(0.36);
    assert!(spec.site.design_coefficients().is_err());
    spec.group = CirsocSeismicGroup::C;
    assert!(CirsocPipeFactors::ductile(&spec).is_err());
}

#[test]
fn seismic_spectrum_branches_and_modal_path() {
    let spec = seismic_spec();
    let coefficients = spec.site.design_coefficients().unwrap();
    for (period, acc) in [
        (0.0, 0.37),
        (coefficients.t1_s / 2.0, 0.6475),
        (coefficients.t1_s, 0.925),
        (coefficients.t2_s, 0.925),
        (2.0, 0.306),
        (13.0, 0.047_076_923_076_923),
        (26.0, 0.011_769_230_769_231),
        (52.0, 0.002_942_307_692_308),
    ] {
        close(
            coefficients.spectral_acceleration_g(period, 0.05).unwrap(),
            acc,
        );
    }
    close(
        coefficients.spectral_acceleration_g(0.0, 0.02).unwrap(),
        0.37,
    );
    close(
        coefficients.spectral_acceleration_g(0.3, 0.02).unwrap(),
        1.223_659_981_367,
    );
    assert!(coefficients.spectral_acceleration_g(1.0, 0.07).is_err());

    let response = solve_cirsoc_response_spectrum(
        &cantilever(),
        &ModalOptions::default(),
        &spec.site,
        [0.0, 1.0],
        ModalCombinationRule::Cqc,
    )
    .unwrap();
    assert!(response.response.total_base_shear_kn > 0.0);
    assert!(response.response.max_displacement_m > 0.0);
    assert!(!response.response.modal_sa_g.is_empty());
    for (mode, sa) in response
        .response
        .modal
        .modes
        .iter()
        .zip(&response.response.modal_sa_g)
    {
        close(
            *sa,
            coefficients
                .spectral_acceleration_g(mode.period_s, 0.05)
                .unwrap(),
        );
    }

    // The matching ASCE 7 spectrum retains its original sampled ordinates.
    let asce = asce7_design_spectrum(1.0, 0.6, 8.0);
    close(interpolate_spectrum(&asce, 0.0), 0.4);
    close(interpolate_spectrum(&asce, 0.06), 0.7);
    close(interpolate_spectrum(&asce, 0.6), 1.0);
    close(interpolate_spectrum(&asce, 16.0), 0.01875);
}

#[test]
fn wind_pressure_and_annex_i_transitions() {
    let spec = wind_spec();
    close(spec.basic_speed_m_s().unwrap(), 82.7);
    close(
        CirsocWindRisk::I
            .city_speed_m_s("Comodoro Rivadavia")
            .unwrap(),
        77.1,
    );
    for risk in [CirsocWindRisk::III, CirsocWindRisk::IV] {
        close(risk.city_speed_m_s("Comodoro Rivadavia").unwrap(), 88.7);
    }
    close(
        spec.risk_category
            .city_speed_m_s("  RIO   GALLEGOS ")
            .unwrap(),
        73.5,
    );
    let kz = cirsoc_wind_kz(WindExposure::C, 10.0).unwrap();
    close(kz, 0.998_507_838_713);
    close(
        cirsoc_wind_velocity_pressure_pa(WindExposure::C, 10.0, 82.7, 1.0, 1.0).unwrap(),
        4_186.228_906_531,
    );
    for exposure in [WindExposure::B, WindExposure::C, WindExposure::D] {
        close(
            cirsoc_wind_kz(exposure, 0.0).unwrap(),
            cirsoc_wind_kz(exposure, 5.0).unwrap(),
        );
        close(cirsoc_wind_kz(exposure, 1000.0).unwrap(), 2.41);
    }
    assert!(cirsoc_wind_kz(WindExposure::D, 1001.0).is_err());
    let ke = cirsoc_wind_altitude_factor(1200.0).unwrap();
    close(ke, 0.866_927_437_046);
    let kzt = cirsoc_wind_topographic_factor(0.5, 0.8, 0.5).unwrap();
    close(kzt, 1.44);
    close(
        cirsoc_wind_velocity_pressure_pa(WindExposure::C, 10.0, 82.7, kzt, ke).unwrap(),
        4_186.228_906_531 * 1.44 * 0.866_927_437_046,
    );

    let smooth = CirsocPipeSurface::Smooth;
    let rough = CirsocPipeSurface::ModeratelyRough;
    for (surface, vz_b, slenderness, expected_cf, expected_ke) in [
        (smooth, 3.0, 8.0, 1.2, 0.7),
        (smooth, 4.0, 11.0, 1.2, 0.75),
        (smooth, 7.0, 22.0, 0.9, 0.85),
        (smooth, 10.0, 35.0, 0.6, 0.95),
        (smooth, 11.0, 39.0, 0.6, 0.99),
        (rough, 11.0, 30.0, 1.2, 0.9),
        (smooth, 0.599, 40.0, 1.2, 1.0),
        (smooth, 0.6, 40.0, 0.50, 1.0),
        (rough, 0.6, 45.0, 0.70, 1.0),
    ] {
        let (cf, ke) = cirsoc_pipe_wind_coefficients(surface, vz_b, slenderness).unwrap();
        close(cf, expected_cf);
        close(ke, expected_ke);
    }
    assert!(cirsoc_pipe_wind_coefficients(smooth, 10.0, 7.99).is_err());
}

#[test]
fn cantilever_occasional_checks_and_asce_regression() {
    let net = cantilever();
    let condition = &net.conditions[0];
    let options = StressOptions::default();
    let mut seismic = seismic_spec();
    let result = solve_cirsoc_seismic(&net, condition, &seismic, [0.0, 2.0], &options).unwrap();
    assert!(result.stress.passed);
    assert_eq!(result.direction_xy, [0.0, 1.0]);
    // 2.503586 kN of steel and 1.896087 kN of water at z/H = 0.5.
    close(
        result.stress.reactions[0].occ_force_kn[1],
        -1.356_565_850_204,
    );
    // Only steel participates in permanent D by default: (0.37 / 2) × 2.503586.
    close(
        result.stress.reactions[0].occ_force_kn[2],
        0.463_163_417_901,
    );
    close(
        result.stress.edges[0].total_stress_mpa,
        result.stress.edges[0].sl_mpa + result.stress.edges[0].s_occ_mpa,
    );
    close(result.stress.k_factor, 1.33);

    for (vertical, group, contents_permanent, expected_reaction) in [
        (
            CirsocVerticalSeismic::PermanentUp,
            CirsocSeismicGroup::B,
            true,
            -0.813_939_510_122,
        ),
        (
            CirsocVerticalSeismic::SensitiveUp,
            CirsocSeismicGroup::A,
            false,
            -1.627_879_020_245,
        ),
        (
            CirsocVerticalSeismic::SensitiveDown,
            CirsocSeismicGroup::A,
            false,
            2.116_242_726_318,
        ),
    ] {
        seismic.vertical = vertical;
        seismic.group = group;
        seismic.contents_permanent = contents_permanent;
        let result = solve_cirsoc_seismic(&net, condition, &seismic, [0.0, 1.0], &options).unwrap();
        close(
            result.stress.reactions[0].occ_force_kn[2],
            expected_reaction,
        );
        close(
            result.stress.reactions[0].occ_force_kn[1],
            -1.356_565_850_204,
        );
    }

    let wind = solve_cirsoc_wind(&net, condition, &wind_spec(), &options).unwrap();
    assert!(wind.stress.passed);
    close(wind.kd, 1.0);
    // Table I.6: λ/D = 27.38476, Ke = .88365472. Equation (I.1) gives 413.35018 N/m.
    close(wind.pipe_loads[&1].line_load_n_m, 413.350_178_362);
    close(wind.stress.reactions[0].occ_force_kn[1], -2.480_101_070_170);
    close(
        wind.stress.reactions[0].occ_moment_knm[2].abs(),
        7.440_303_210_511,
    );

    // Original ASCE defaults give 0.35 g for this 7-16 seismic case.
    let asce_seismic = Asce7SeismicSpec::asce7_16(1.0, 1.5, 2.5, 6.0, 20.0, 0.0);
    let asce = solve_asce7_seismic(&net, condition, &asce_seismic, [0.0, 1.0], &options).unwrap();
    close(asce.reactions[0].occ_force_kn[1], -1.539_885_559_691);

    // ASCE profile retains its 2.01 coefficient, gradient height and Kd = 0.95.
    let asce_wind = Asce7WindSpec {
        speed_m_s: 82.7,
        ..Asce7WindSpec::default()
    };
    let asce = solve_asce7_wind(&net, condition, &asce_wind, &options).unwrap();
    let kz_asce = 2.01 * (10.0_f64 / 274.32).powf(2.0 / 9.5);
    let asce_force_kn =
        0.613 * kz_asce * 0.95 * 82.7_f64.powi(2) * 0.85 * 0.7 * 0.2191 * 6.0 / 1000.0;
    close(asce.reactions[0].occ_force_kn[1], -asce_force_kn);
}

#[test]
fn zone_zero_only_reports_exemption_when_supported() {
    let net = cantilever();
    let mut spec = seismic_spec();
    spec.site.zone = Some(0);
    spec.structure_height_m = 12.0;
    let solve = |spec: &CirsocSeismicSpec| {
        solve_cirsoc_seismic(
            &net,
            &net.conditions[0],
            spec,
            [0.0, 1.0],
            &StressOptions::default(),
        )
    };
    let exempt = solve(&spec).unwrap();
    assert!(exempt.zone0_exempt && exempt.coefficients.is_none());
    assert_eq!(exempt.stress.reactions[0].occ_force_kn, [0.0; 3]);
    assert!(spec.site.design_coefficients().is_err());

    spec.structure_height_m = 11.0;
    spec.group = CirsocSeismicGroup::Ao;
    assert!(solve(&spec).unwrap_err().contains("unverified"));
    spec.group = CirsocSeismicGroup::B;
    spec.structure_height_m = 13.0;
    assert!(solve(&spec).unwrap_err().contains("unverified"));
}

#[test]
fn wind_member_geometry_uses_override_and_exposed_insulation() {
    let mut net = cantilever();
    if let EdgeKind::Pipe {
        insulation_thickness_m,
        ..
    } = &mut net.edges[0].kind
    {
        *insulation_thickness_m = 0.01;
    }
    let mut spec = wind_spec();
    spec.city = None;
    spec.speed_m_s = Some(82.7);
    spec.surface = CirsocPipeSurface::ModeratelyRough;
    spec.members.insert(
        1,
        CirsocWindMember {
            span_m: 10.0,
            centroid_z_m: Some(40.0),
        },
    );

    let result =
        solve_cirsoc_wind(&net, &net.conditions[0], &spec, &StressOptions::default()).unwrap();
    let pipe = result.pipe_loads[&1];
    close(pipe.diameter_m, 0.2391);
    close(pipe.vz_m_s, 95.266_498_376_298);
    close(pipe.qz_pa, 5_555.106_100_550);
    close(pipe.cf, 0.7); // 10 / .2391 > 40, so Table I.5 applies.
    close(pipe.line_load_n_m, 790.294_391_842);
    close(
        result.stress.reactions[0].occ_force_kn[1],
        -4.741_766_351_050,
    );

    spec.city = Some("Comodoro Rivadavia".into());
    assert!(spec.basic_speed_m_s().is_err());
    spec.city = None;
    spec.speed_m_s = Some(-82.7);
    assert!(spec.basic_speed_m_s().is_err());
}

/// The CIRSOC 103 spectrum as a B31.3 occasional case gives the same modal summary as the
/// spectrum-only command and checks S_L + S_occ with the combined member forces.
#[test]
fn cirsoc_spectrum_occasional_matches_the_spectrum_and_checks_b313() {
    let spec = seismic_spec();
    let net = cantilever();
    let only = solve_cirsoc_response_spectrum(
        &net,
        &ModalOptions::default(),
        &spec.site,
        [0.0, 1.0],
        ModalCombinationRule::Cqc,
    )
    .unwrap();
    let occ = solve_cirsoc_response_spectrum_occasional(
        &net,
        &net.conditions[0],
        &ModalOptions::default(),
        &spec.site,
        [0.0, 1.0],
        ModalCombinationRule::Cqc,
        &StressOptions::default(),
        1.33,
    )
    .unwrap();
    let r = &occ.response;
    close(r.spectrum.total_base_shear_kn, only.response.total_base_shear_kn);
    close(r.spectrum.max_displacement_m, only.response.max_displacement_m);
    assert_eq!(r.spectrum.modal_sa_g, only.response.modal_sa_g);
    assert!((r.occasional.max_occ_displacement_m - only.response.max_displacement_m).abs() < 1e-9);
    assert!(r.occasional.edges.iter().all(|e| e.s_occ_mpa > 0.0
        && (e.total_stress_mpa - e.sl_mpa - e.s_occ_mpa).abs() < 1e-9
        && (e.ratio - e.total_stress_mpa / e.allowable_mpa).abs() < 1e-12));
    assert_eq!(r.occasional.passed, r.occasional.edges.iter().all(|e| e.passed));
}
