//! Reproducible support checks on synthetic PCFs, independent of local imports.
use piping_interop::import_pcf;
use piping_ir::{lookup_pipe, units::GRAVITY};
use piping_stress::support_loads::{support_load_sheet, SupportLoadSheetOptions};
use piping_stress::{solve_stress, StressOptions};

const HEADER: &str = include_str!("../../../docs/examples/branch-conditioning.pcf");
const OVERHANG: &str = include_str!("../../../docs/examples/overhanging-guides.pcf");

#[test]
fn relative_translation_recovers_the_weight_and_first_moments() {
    let net = import_pcf(HEADER).unwrap().network;
    let opts = StressOptions::default();
    let stress = solve_stress(&net, &opts).unwrap();
    assert!(stress.converged);
    assert!(!stress.certificate.linear_certified);
    assert!(stress.certificate.max_ratio_upper_bound.is_none());
    assert!(stress
        .warnings
        .iter()
        .any(|s| s.contains("relative tee translations")));
    let sheet = support_load_sheet(
        &net,
        &net.conditions[0],
        &opts,
        &SupportLoadSheetOptions {
            occasional: vec![],
            ..Default::default()
        },
    )
    .unwrap();
    assert!(sheet.converged && sheet.supports.len() == 1);
    assert!(sheet
        .warnings
        .iter()
        .any(|s| s.contains("relative tee translations")));
    let pipe = lookup_pipe(25, "40").unwrap();
    let w = (net.materials["a106"].density_kg_m3 * pipe.area_metal_m2
        + net.fluid.density_kg_m3 * pipe.area_bore_m2)
        * GRAVITY
        / 1000.;
    // Four metres along X. The Y branch at X=3 starts at the run surface.
    let r = pipe.od_m / 2.;
    let expected = [
        0.,
        0.,
        -w * (5. - r),
        -w * (1. - r * r) / 2.,
        w * (8. + 3. * (1. - r)),
        0.,
    ];
    let col = sheet
        .cases
        .iter()
        .position(|c| c.id == "SUS" && c.reference)
        .unwrap();
    for (actual, target) in sheet.supports[0].loads[col].iter().zip(expected) {
        assert!((actual - target).abs() < 1e-6, "{actual} vs {target}");
    }
}

#[test]
fn only_the_overhang_requires_a_tensile_seat() {
    let check = |pcf: &str| {
        let n = import_pcf(pcf).unwrap().network;
        support_load_sheet(
            &n,
            &n.conditions[0],
            &StressOptions::default(),
            &SupportLoadSheetOptions {
                occasional: vec![],
                ..Default::default()
            },
        )
    };
    let error = check(OVERHANG).unwrap_err();
    assert!(error.contains("A rigid motion lifts N30 "), "{error}");
    let supported = OVERHANG.replacen("NAME GUIDE", "NAME ANCHOR", 1);
    assert!(check(&supported).unwrap().converged);
}

#[test]
fn symmetric_three_branch_header_reproduces_static_moments_or_withholds_loads() {
    for length in [7000, 20000] {
        let mut input = HEADER.split_once("\nPIPE\n").unwrap().0.to_owned();
        for i in 0..4 {
            let x = i * length / 4;
            let next = x + length / 4;
            input.push_str(&format!(
                "\nPIPE\n    END-POINT {x} 0 1000 50\n    END-POINT {next} 0 1000 50"
            ));
            if i > 0 {
                input.push_str(&format!(
                    "\nPIPE\n    END-POINT {x} 0 1000 50\n    END-POINT {x} 500 1000 50"
                ));
            }
        }
        input.push_str("\nSUPPORT\n    CO-ORDS 0 0 1000\n    NAME ANCHOR\n");
        let net = import_pcf(&input).unwrap().network;
        let result = support_load_sheet(
            &net,
            &net.conditions[0],
            &StressOptions::default(),
            &SupportLoadSheetOptions {
                occasional: vec![],
                ..Default::default()
            },
        );
        let sheet = match result {
            Err(reason) if length == 20000 => {
                assert!(reason.contains("scaled condition number"), "{reason}");
                continue;
            }
            r => r.unwrap(),
        };
        assert!(sheet.converged);
        let pipe = lookup_pipe(50, "40").unwrap();
        let q = (net.materials["a106"].density_kg_m3 * pipe.area_metal_m2
            + net.fluid.density_kg_m3 * pipe.area_bore_m2)
            * GRAVITY
            / 1000.;
        let r = pipe.od_m / 2.;
        let l = f64::from(length) / 1000.;
        let index = sheet
            .cases
            .iter()
            .position(|c| c.id == "SUS" && c.reference)
            .unwrap();
        let [_, _, fz, mx, my, _] = sheet.supports[0].loads[index];
        let w = q * (l + 3. * (0.5 - r));
        // Compare each resultant to one part per million of its static
        // scale, with a floor of 1 kN or 1 kN·m for small components.
        for (actual, expected) in [(fz, -w), (mx, -1.5 * q * (0.25 - r * r)), (my, w * l / 2.)] {
            assert!(
                (actual - expected).abs() <= 1e-6 * expected.abs().max(1.),
                "{l} m: {actual} vs {expected}"
            );
        }
    }
}
