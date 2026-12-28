//! Check the scale the reader will actually apply. Never substitute a unit
//! inferred from a label for the factor supplied by the output export.
use super::{cnvcon, si_factor, XmlElement, SI_IN, SI_IN_LBF, SI_LBF, SI_PSI};

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Quantity {
    Length,
    Force,
    Moment,
    Stress,
    Rate,
}
use Quantity::*;

// Preserve case (mN and MN are different) and accept the punctuation
// used in the metric reports. Return the exponent of the SI scale so that
// both sides use exactly the same decade rounding as si_factor.
fn metric(label: &str) -> Option<(Quantity, i32)> {
    Some(match label.trim().trim_end_matches('.') {
        "mm" => (Length, -3),
        "cm" => (Length, -2),
        "m" => (Length, 0),
        "N" => (Force, 0),
        "kN" | "KN" => (Force, 3),
        "MN" => (Force, 6),
        "N.mm" | "N-mm" | "N·mm" | "N*mm" | "Nmm" => (Moment, -3),
        "N.m" | "N-m" | "N·m" | "N*m" | "Nm" | "kN.mm" | "kN-mm" | "kN·mm" | "kN*mm" | "kNmm" => {
            (Moment, 0)
        }
        "kN.m" | "kN-m" | "kN·m" | "kN*m" | "kNm" => (Moment, 3),
        "Pa" | "N/m2" | "N/m²" => (Stress, 0),
        "kPa" | "KPa" | "kN/m2" | "kN/m²" => (Stress, 3),
        "MPa" | "N/mm2" | "N/mm²" => (Stress, 6),
        "GPa" => (Stress, 9),
        "N/m" => (Rate, 0),
        "N/mm" | "kN/m" => (Rate, 3),
        "kN/mm" => (Rate, 6),
        _ => return None,
    })
}

impl Quantity {
    pub(super) fn scale(
        self,
        row: &XmlElement,
        label_key: &str,
        factor_key: &str,
    ) -> Result<f64, String> {
        let internal = match self {
            Length => SI_IN,
            Force => SI_LBF,
            Moment => SI_IN_LBF,
            Stress => SI_PSI,
            Rate => SI_LBF / SI_IN,
        };
        let factor = si_factor(cnvcon(row, factor_key)?, internal);
        if !factor.is_finite() || factor <= 0. {
            return Err(format!(
                "CAESAR II XML output: invalid {factor_key} scale on <{}>.",
                row.name
            ));
        }
        // A missing or unrecognized label provides no independent check.
        if let Some((quantity, power)) = row.attr(label_key).and_then(metric) {
            if self != quantity || factor != 10f64.powf(f64::from(power)) {
                return Err(format!(
                    "CAESAR II XML output: <{}> {label_key} conflicts with {factor_key}. Check the printed units and conversion factor before comparing.",
                    row.name
                ));
            }
        }
        Ok(factor)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::caesar_xml::{parse_caesar_output_xml, parse_xml};

    #[test]
    fn check_the_same_scale_used_for_recovery_including_rounded_printed_factors() {
        for (quantity, label, factor, expected) in [
            (Length, "mm.", "25.4", 1e-3),
            (Length, "cm", "2.54", 1e-2),
            (Force, " N.", "4.448000", 1.),
            (Force, "kN.", "0.004448222", 1e3),
            (Moment, " N.m. ", "0.112980", 1.),
            (Moment, "kN.m.", "0.000113", 1e3),
            (Moment, "N.mm", "112.985", 1e-3),
            (Stress, " MPa", "0.006895", 1e6),
            (Stress, "KPa", "6.894757", 1e3),
            (Rate, "N/mm", "0.175127", 1e3),
        ] {
            let row = |scale: &str| {
                parse_xml(&format!(r#"<R UNITS="{label}" CNVCON="{scale}"/>"#)).unwrap()
            };
            let actual = quantity.scale(&row(factor), "UNITS", "CNVCON").unwrap();
            assert_eq!(actual, expected, "{label}");
            assert!(
                quantity.scale(&row("1"), "UNITS", "CNVCON").is_err(),
                "{label}"
            );
        }
    }

    #[test]
    fn hanger_and_restraint_factors_are_checked_at_their_own_scale() {
        let xml = r#"<CAESARII XML_TYPE="Output"><PIPINGMODEL>
<HANGER_REPORT NUM_HANGERS="1"><HANGER NODE="10" NUMREQUIRED="1" VERT_MOVEMENT="5" HOT_LOAD="2" TH_INSTALL_LOAD="3" SPRING_RATE="80" LOAD_UNITS="kN" LOAD_CNVCON="0.004448222" MOVEMENT_UNITS="mm" MOVEMENT_CNVCON="25.4" SPRING_UNITS="N/mm" SPRING_CNVCON="0.175127"/></HANGER_REPORT>
<RESTRAINT_REPORT NUM_RESTRAINTS="1" LOADCASE="CASE 1 (OPE) W">
<RESTRAINT NODE="10"><FORCES FX="100" UNITS="N." CNVCON="4.448000"/><MOMENTS MX="0" UNITS="N.m." CNVCON="0.112980"/></RESTRAINT></RESTRAINT_REPORT>
</PIPINGMODEL></CAESARII>"#;
        let out = parse_caesar_output_xml(xml).unwrap();
        let h = &out.hangers[0];
        assert_eq!(
            (h.hot_load_n, h.vertical_movement_m, h.rate_n_m),
            (2000., 0.005, 80000.)
        );
        for (good, bad) in [
            ("0.004448222", "4.448222"),
            ("25.4", "2.54"),
            ("0.175127", "175.127"),
            ("4.448000", "0.004448"),
            ("0.112980", "0.000113"),
        ] {
            let error = parse_caesar_output_xml(&xml.replace(good, bad)).unwrap_err();
            assert!(error.contains("conflicts with"), "{error}");
        }
    }

    #[test]
    fn dimension_mismatch_is_an_error_even_when_the_decade_matches() {
        let row = parse_xml(r#"<R UNITS="N.m." CNVCON="4.448"/>"#).unwrap();
        assert!(Force.scale(&row, "UNITS", "CNVCON").is_err());
        // Unlabelled and other unit systems retain the conversion path.
        for raw in [r#"<R CNVCON="1"/>"#, r#"<R UNITS="lbf" CNVCON="1"/>"#] {
            assert_eq!(
                Force
                    .scale(&parse_xml(raw).unwrap(), "UNITS", "CNVCON")
                    .unwrap(),
                SI_LBF
            );
        }
    }
}
