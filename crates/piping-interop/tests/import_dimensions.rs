//! Pipe sizes on import: the catalog pipe matches the source, or the import says how it differs.
//! All models are synthetic. Walls and diameters come from the project catalog.
use piping_interop::{export_pcf, import_cii, import_pcf, ImportResult, ImportWarning};
use piping_ir::{lookup_pipe, EdgeKind};

fn sizes(result: &ImportResult) -> Vec<(u32, String)> {
    assert!(piping_ir::validate_network(&result.network).is_ok());
    result
        .network
        .edges
        .iter()
        .map(|e| match &e.kind {
            EdgeKind::Pipe { dn, schedule, .. }
            | EdgeKind::Valve { dn, schedule, .. }
            | EdgeKind::Pump { dn, schedule, .. } => (*dn, schedule.clone()),
        })
        .collect()
}

fn size(dn: u32, schedule: &str) -> (u32, String) {
    (dn, schedule.to_string())
}

fn warnings<'a>(result: &'a ImportResult, code: &str) -> Vec<&'a ImportWarning> {
    result.warnings.iter().filter(|w| w.code == code).collect()
}

// --- CAESAR II ---------------------------------------------------------------------------

fn row(values: &[f64]) -> String {
    values.iter().map(|v| format!(" {v:>13}")).collect::<String>() + "\n"
}

/// One 100 in run in English units, with its diameter and wall in inches.
fn cii(od_in: f64, wall_in: f64) -> ImportResult {
    let mut elements = row(&[10.0, 20.0, 100.0, 0.0, 0.0, od_in]);
    elements += &row(&[wall_in, 0.0, 0.0, 300.0, 0.0, 0.0]);
    elements += &row(&[0.0; 6]);
    elements += &row(&[150.0, 0.0, 0.0, 0.0, 0.0, 0.0]);
    elements += &row(&[0.0, 0.0, 0.0, 2.95e7, 0.292, 0.283]);
    for _ in 5..14 {
        elements += &row(&[0.0; 6]);
    }
    elements += &row(&[0.0; 3]);
    let control = row(&[1.0, 0.0, 0.0, 0.0, 0.0, 0.0])
        + &row(&[0.0; 6])
        + &row(&[0.0, 0.0, 0.0, 0.0, 0.0, 1.0]);
    let text = format!(
        "#$ VERSION\n{}#$ CONTROL\n{control}#$ ELEMENTS\n{elements}",
        row(&[5.0, 11.0, 0.0])
    );
    import_cii(&text).unwrap()
}

#[test]
fn cii_sections_find_every_catalog_schedule() {
    // Before, only Sch 10, 30, 40 and 80 were tried, and NPS 30 became DN 600.
    for (od, wall, dn, schedule) in [
        (4.5, 0.237, 100, "40"),
        (4.5, 0.438, 100, "120"),
        (2.375, 0.436, 50, "XXS"),
        (0.84, 0.294, 15, "XXS"),
        (8.625, 0.906, 200, "160"),
        (12.75, 0.375, 300, "STD"),
        (12.75, 0.5, 300, "XS"),
        (10.75, 0.165, 250, "10"),
        (30.0, 0.375, 750, "STD"),
        (36.0, 0.5, 900, "XS"),
    ] {
        let result = cii(od, wall);
        assert_eq!(sizes(&result), [size(dn, schedule)], "{od} x {wall}");
        assert!(warnings(&result, "ciiPipeNotExact").is_empty(), "{od} x {wall}");
        let section = &result.network.stress_data.sections[&1];
        assert!((section.wall_m - wall * 0.0254).abs() < 1e-9);
    }
}

#[test]
fn every_catalog_pipe_survives_a_cii_import() {
    for &dn in piping_ir::STANDARD_DNS {
        for schedule in piping_ir::catalog::available_schedules(dn) {
            let source = lookup_pipe(dn, schedule).unwrap();
            let result = cii(source.od_m / 0.0254, source.wall_m / 0.0254);
            let (got_dn, got) = sizes(&result).remove(0);
            assert_eq!(got_dn, dn);
            let back = lookup_pipe(got_dn, &got).unwrap();
            assert_eq!(back.wall_m, source.wall_m, "DN {dn} Sch {schedule} became Sch {got}");
            assert!(warnings(&result, "ciiPipeNotExact").is_empty());
        }
    }
}

#[test]
fn a_section_outside_the_catalog_reports_its_substitute() {
    // Within the former 5 % wall tolerance, and one diameter that is no pipe size.
    for (od, wall, substitute) in [
        (6.625, 0.29, "DN 150 Sch 40, 168.3x7.11 mm (+0.7 % bore area)"),
        (4.75, 0.1875, "DN 100 Sch 30, 114.3x4.78 mm (-11.2 % bore area)"),
    ] {
        let result = cii(od, wall);
        let found = warnings(&result, "ciiPipeNotExact");
        assert_eq!(found.len(), 1, "{od} x {wall}");
        assert!(found[0].message.contains(substitute), "{}", found[0].message);
        assert!(found[0].message.contains("flow, heat loss and material lists"));
        let section = &result.network.stress_data.sections[&1];
        assert!((section.od_m - od * 0.0254).abs() < 1e-9);
    }
}

// --- PCF ---------------------------------------------------------------------------------

const MM: &str = "UNITS-BORE MM\nUNITS-CO-ORDS MM\nPIPELINE-REFERENCE SIZES\n";
const INCH: &str = "UNITS-BORE INCH\nUNITS-CO-ORDS MM\nPIPELINE-REFERENCE SIZES\n";

fn pipe(x0: u32, x1: u32, bore: &str, attributes: &str) -> String {
    let mut out = format!("PIPE\n    END-POINT {x0} 0 0 {bore}\n    END-POINT {x1} 0 0 {bore}\n");
    for line in attributes.lines() {
        out += &format!("    {line}\n");
    }
    out
}

fn pcf(text: &str) -> ImportResult {
    import_pcf(text).unwrap()
}

#[test]
fn pcf_schedule_is_read_from_the_component_or_its_material() {
    for (attributes, tail, schedule) in [
        ("ITEM-DESCRIPTION PIPE, SMLS, SCH 160", "", "160"),
        ("ITEM-DESCRIPTION PIPE, S-XS", "", "XS"),
        ("SCHEDULE 80", "", "80"),
        ("WALL-THICKNESS 17.12", "", "XXS"),
        ("WALL-THICKNESS 0.674 IN", "", "XXS"),
        // The wall settles text that is not a designation.
        ("ITEM-DESCRIPTION PIPE, SCH 0.438\" WALL\nWALL-THICKNESS 11.13", "", "120"),
        ("ITEM-CODE P1", "MATERIALS\nITEM-CODE P1\n    DESCRIPTION PIPE, SCH 10S\n", "10S"),
    ] {
        let result = pcf(&format!("{MM}{}{tail}", pipe(0, 4000, "100", attributes)));
        assert_eq!(sizes(&result), [size(100, schedule)], "{attributes}");
        assert_eq!(warnings(&result, "pcfScheduleRead").len(), 1);
        assert!(warnings(&result, "assumedSchedule").is_empty());
        assert!(warnings(&result, "pcfScheduleUnresolved").is_empty());
    }
}

#[test]
fn pcf_wall_that_cannot_be_used_names_the_line_and_the_default() {
    for (attributes, reason) in [
        ("ITEM-DESCRIPTION PIPE, SCH SPC1.429", "SPC1.429"),
        ("WALL-THICKNESS 7.32", "7.32 mm matches no catalog schedule"),
        ("ITEM-DESCRIPTION PIPE, SCH 100", "not in the catalog for DN 100"),
        ("ITEM-DESCRIPTION PIPE, SCH 80\nWALL-THICKNESS 6.02", "6.02, 8.56 mm"),
        ("ITEM-DESCRIPTION REDUCER, SCH 40 X SCH 80", "6.02, 8.56 mm"),
    ] {
        let result = pcf(&format!("{MM}{}", pipe(0, 4000, "100", attributes)));
        assert_eq!(sizes(&result), [size(100, "40")], "{attributes}");
        let found = warnings(&result, "pcfScheduleUnresolved");
        assert_eq!(found.len(), 1, "{attributes}");
        assert_eq!(found[0].line, Some(4));
        assert!(found[0].message.contains(reason), "{}", found[0].message);
        assert!(found[0].message.contains("Sch 40 is in the model"));
    }
}

#[test]
fn pcf_run_keeps_a_wall_change_and_lists_undeclared_components() {
    let text = format!(
        "{MM}{}{}{}",
        pipe(0, 1000, "100", "ITEM-DESCRIPTION PIPE, SCH 80"),
        pipe(1000, 2000, "100", "ITEM-DESCRIPTION PIPE, SCH 80"),
        pipe(2000, 3000, "100", ""),
    );
    let result = pcf(&text);
    // Equal walls still merge into one run.
    assert_eq!(sizes(&result), [size(100, "80"), size(100, "40")]);
    let assumed = warnings(&result, "assumedSchedule");
    assert_eq!(assumed.len(), 1);
    assert_eq!(assumed[0].line, Some(12));
    assert!(assumed[0].message.contains("Assumed Schedule 40 for 1 component"));
}

#[test]
fn pcf_duplicate_keeps_the_declared_wall() {
    let declared = pipe(0, 4000, "100", "ITEM-DESCRIPTION PIPE, SCH 80");
    let plain = pipe(0, 4000, "100", "");
    for text in [format!("{MM}{declared}{plain}"), format!("{MM}{plain}{declared}")] {
        let result = pcf(&text);
        assert_eq!(sizes(&result), [size(100, "80")]);
        assert!(warnings(&result, "pcfScheduleUnresolved").is_empty());
    }
    let other = pipe(0, 4000, "100", "ITEM-DESCRIPTION PIPE, SCH 160");
    let result = pcf(&format!("{MM}{declared}{other}"));
    assert_eq!(sizes(&result), [size(100, "80")]);
    let found = warnings(&result, "pcfScheduleUnresolved");
    assert!(found[0].message.contains("Sch 80 kept over Sch 160"));
}

#[test]
fn pcf_size_without_schedule_40_gets_standard_weight() {
    // DN 750 Sch 40 does not exist. The network used to fail validation.
    let result = pcf(&format!("{INCH}{}", pipe(0, 4000, "30", "")));
    assert_eq!(sizes(&result), [size(750, "STD")]);
    let assumed = warnings(&result, "assumedSchedule");
    assert!(assumed[0].message.contains("Assumed Schedule STD"));
}

#[test]
fn pcf_bores_are_exact_only_for_nominal_sizes() {
    for (header, bore, dn, warned) in [
        (MM, "100", 100, false),
        (MM, "101.6", 100, true),
        (INCH, "4", 100, true),
        (MM, "12.7", 15, false),
        (MM, "152", 150, false),
        (INCH, "0.5", 15, false),
        (INCH, "1.25", 32, false),
        (INCH, "36", 900, false),
        // Outside diameters. 48.3 mm used to become DN 50 without a warning.
        (MM, "48.3", 40, true),
        (MM, "26.7", 20, true),
        (MM, "33.4", 25, true),
        (INCH, "1.315", 25, true),
        // NPS 3 1/2, or the outside diameter of DN 80.
        (MM, "88.9", 90, true),
        (INCH, "3.5", 90, true),
        // No size at all.
        (MM, "95", 90, true),
        (INCH, "22", 500, true),
    ] {
        let result = pcf(&format!("{header}{}", pipe(0, 4000, bore, "")));
        assert_eq!(sizes(&result)[0].0, dn, "{bore}");
        assert_eq!(warnings(&result, "approximatedBore").len(), usize::from(warned), "{bore}");
    }
}

#[test]
fn ambiguous_bores_keep_the_nominal_size_and_identify_the_alternate_od() {
    for (bore, nominal, outside) in [("88.9", 90, 80), ("101.6", 100, 90)] {
        let result = pcf(&format!("{MM}{}", pipe(0, 4000, bore, "")));
        let found = warnings(&result, "approximatedBore");
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].line, Some(4));
        assert!(found[0].message.contains(&format!("read as DN {nominal}.")));
        assert!(found[0].message.contains(&format!("outside diameter of DN {outside}.")));
    }
}

#[test]
fn pcf_units_are_never_guessed() {
    let body = pipe(0, 4000, "4", "");
    let inches = format!("UNITS-BORE INCHES\nUNITS-CO-ORDS MM\n{body}");
    assert_eq!(sizes(&pcf(&inches)), [size(100, "40")]);

    for (header, unit) in [
        ("UNITS-BORE FURLONG\nUNITS-CO-ORDS MM\n", "UNITS-BORE 'FURLONG'"),
        ("UNITS-BORE INCH\nUNITS-CO-ORDS FEET\n", "UNITS-CO-ORDS 'FEET'"),
    ] {
        let error = import_pcf(&format!("{header}{body}")).unwrap_err();
        assert!(error.contains(unit), "{error}");
    }

    let result = pcf(&format!("UNITS-CO-ORDS MM\n{}", pipe(0, 4000, "100", "")));
    let found = warnings(&result, "pcfAssumedUnits");
    assert_eq!(found.len(), 1);
    assert!(found[0].message.starts_with("UNITS-BORE missing"));
}

#[test]
fn pcf_transfer_keeps_the_schedule() {
    let source = pcf(&format!(
        "{MM}{}{}",
        pipe(0, 2000, "200", "SCHEDULE 120"),
        pipe(2000, 4000, "200", "SCHEDULE 20"),
    ));
    let back = pcf(&export_pcf(&source.network).unwrap());
    assert_eq!(sizes(&back), [size(200, "120"), size(200, "20")]);
}

const VALVE: &str = "VALVE\n    END-POINT 0 0 0 100\n    END-POINT 400 0 0 100\n    SKEY VGFL\n";

#[test]
fn component_weight_has_one_unambiguous_scale() {
    for (header, value, expected, assumed) in [
        ("UNITS-WEIGHT LBS\n", "100", 45.359237, false),
        ("UNITS-WEIGHT KG\nUNITS-WEIGHT KGS\n", "100 kg", 100., false),
        ("", "100 lb", 45.359237, false),
        ("", "100", 100., true),
    ] {
        let result = pcf(&format!("{header}{MM}{VALVE}    WEIGHT {value}\n"));
        let EdgeKind::Valve { mass_kg, .. } = result.network.edges[0].kind else { panic!("expected valve") };
        assert!((mass_kg - expected).abs() < 1e-10);
        assert_eq!(warnings(&result, "pcfAssumedWeightUnit").len(), usize::from(assumed));
    }
    for header in [
        "UNITS-WEIGHT TONNES\n",
        "UNITS-WEIGHT KG\nUNITS-WEIGHT LB\n",
        "UNITS-BORE INCH\n",
        "UNITS-CO-ORDS M\n",
    ] {
        let error = import_pcf(&format!("{header}{MM}{VALVE}    WEIGHT 80\n")).unwrap_err();
        assert!(error.contains("UNITS-") && error.contains("line"), "{error}");
    }
    for value in ["-1", "NaN", "infinity", "", "45 lb", "45 units", "45 kg dry", "45\n    WEIGHT 52"] {
        let error = import_pcf(&format!("UNITS-WEIGHT KG\n{MM}{VALVE}    WEIGHT {value}\n")).unwrap_err();
        assert!(error.contains("WEIGHT") && error.contains("line"), "{error}");
    }
}

#[test]
fn component_mass_gaps_are_visible_and_angle_valve_mass_is_counted_once() {
    for line in ["", "    WEIGHT 0\n"] {
        let result = pcf(&format!("{MM}{VALVE}{line}"));
        assert_eq!(warnings(&result, "componentNoWeight")[0].line, Some(4));
    }
    let flange = VALVE.replace("VALVE", "FLANGE").replace("VGFL", "FLWN");
    let result = pcf(&format!("UNITS-WEIGHT LB\n{MM}{flange}    WEIGHT 100\n"));
    let component = result.network.stress_data.inline_components[&1];
    assert!((component.mass_kg - 45.359237).abs() < 1e-10);
    let warning = warnings(&result, "pcfComponentMass")[0];
    assert!(warning.message.contains("45.3592 kg"));
    assert_eq!(warning.line, Some(5));
    let angle = VALVE.replace("400 0 0", "200 200 0");
    let result = pcf(&format!("{MM}{angle}    CENTRE-POINT 200 0 0\n    WEIGHT 100 lb\n"));
    assert_eq!(result.network.edges.len(), 2);
    for edge in result.network.edges {
        let EdgeKind::Valve { mass_kg, .. } = edge.kind else { panic!("expected valve arm") };
        assert!((mass_kg - 45.359237 / 2.).abs() < 1e-10);
    }
}

#[test]
fn weighted_spans_survive_pcf_and_replace_stock_in_the_bom() {
    for (kind, points, arms) in [
        ("FLANGE", "", 1),
        ("INSTRUMENT", "    CENTRE-POINT 200 200 0\n", 2),
        ("FILTER", "    END-POINT 200 200 0 100\n    CENTRE-POINT 200 0 0\n", 3),
    ] {
        let source = format!("{MM}{kind}\n    END-POINT 0 0 0 100\n    END-POINT 400 0 0 100\n{points}    SCHEDULE 80\n    WEIGHT 45 lb\n");
        let result = pcf(&source);
        let net = &result.network;
        let kg = 45. * 0.45359237;
        assert_eq!(net.stress_data.inline_components.len(), arms);
        assert!(warnings(&result, "pcfComponentMassOmitted").is_empty());
        let exported = export_pcf(net).unwrap();
        let round = pcf(&exported);
        assert_eq!(sizes(&round), vec![(100, "80".into()); arms]);
        for model in [net, &round.network] {
            let masses = &model.stress_data.inline_components;
            assert_eq!(masses.len(), arms);
            for span in masses.values() {
                assert!((span.mass_kg - kg / arms as f64).abs() < 1e-10);
            }
            let bom = piping_interop::generate_bom(model);
            assert_eq!(bom.total_pipe_length_m, 0.);
            assert!(bom.fittings.is_empty());
            assert_eq!(bom.valves_and_pumps[0].count, arms);
            assert!((bom.total_steel_mass_kg - kg).abs() < 1e-6);
        }
        if arms == 1 {
            let cii = piping_interop::export_cii(net, &Default::default()).unwrap();
            assert!(cii.warnings.iter().any(|w| w.contains("dry masses are lost")));
        }
    }
}

#[test]
fn dropped_and_duplicate_weighted_spans_cannot_leave_stale_mass() {
    let flange = "FLANGE\n    END-POINT 0 0 0 100\n    END-POINT 200 0 0 100\n    WEIGHT 9 kg\n";
    let result = pcf(&format!("{MM}{flange}{flange}"));
    assert_eq!(result.network.stress_data.inline_components.len(), 1);
    assert_eq!(warnings(&result, "pcfComponentMassOmitted").len(), 1);
    assert!(import_pcf(&format!("{MM}{flange}{}", flange.replace("9 kg", "7 kg"))).unwrap_err().contains("disagree"));
    let result = pcf(&format!("{MM}{flange}PIPE\n    END-POINT 0 1000 0 100\n    END-POINT 1000 1000 0 100\nVALVE\n    END-POINT 1000 1000 0 100\n    END-POINT 1200 1000 0 100\n"));
    assert!(result.network.stress_data.inline_components.is_empty());
    assert_eq!(warnings(&result, "pcfComponentMassOmitted").len(), 1);
    let mut network = pcf(&format!("{MM}{flange}")).network;
    let mut span = network.stress_data.inline_components.remove(&1).unwrap();
    network.stress_data.inline_components.insert(99, span);
    assert!(piping_ir::validate_network(&network).is_err());
    network.stress_data.inline_components.clear();
    for invalid in [-10., 0., f64::NAN, f64::INFINITY] {
        span.mass_kg = invalid;
        network.stress_data.inline_components.insert(1, span);
        assert!(piping_ir::validate_network(&network).is_err());
    }
}
