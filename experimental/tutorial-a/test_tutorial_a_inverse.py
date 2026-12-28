import unittest
from tutorial_a_inverse import (
    D, I_IN, I_OUT, MI, MO, MT, SB, SE, implied_modulus, mid, overlaps,
    FX, FZ, MX, MZ, magnitude, mul, sub, required_out_of_plane, review,
)


class TutorialA(unittest.TestCase):
    def test_anchor_transfer_and_print_precision(self):
        self.assertEqual([mid(MI),mid(MO),mid(MT)],list(map(D,['4918.5','8565.8','2956.4'])))
        self.assertEqual([b-a for a,b in [MI,MO,MT]],list(map(D,['4.2','4.2','0.2'])))

    def test_axis_and_factor_controls(self):
        ref = review()
        self.assertTrue(overlaps(ref['requiredOutPlaneGivenPrintedInPlane'], I_OUT))
        self.assertFalse(overlaps(ref['requiredOutPlaneIfAxesSwapped'], I_OUT))
        self.assertGreater(ref['requiredOutPlaneGivenB31JRunInPlane'][0], 1)
        # Using a wrong arm direction changes the projected moments.
        wrong_in = magnitude(sub(MZ, mul(2, FX)))
        wrong_out = magnitude(sub(MX, mul(-2, FZ)))
        self.assertEqual([b-a for a,b in (wrong_in, wrong_out)], [D("4.2")]*2)
        self.assertFalse(overlaps(required_out_of_plane(I_IN, wrong_in, wrong_out), I_OUT))

    def test_interval_endpoints_and_catalog_effect(self):
        ref = review()
        bounds = ref["requiredOutPlaneGivenPrintedInPlane"]
        self.assertEqual([i.quantize(D("0.00001")) for i in bounds],
                         [D("2.32514"), D("2.32933")])
        delta = ref["nominalInch"]["centerSePsi"] - ref["nominalMetric"]["centerSePsi"]
        self.assertEqual(delta.quantize(D("0.01")), D("6.29"))
        for candidate in ("nominalInch", "nominalMetric", "metricWithDisplayedFactors"):
            row = ref[candidate]
            for stress in ("Sb", "Se"):
                low, high = row[stress.lower() + "FromActionsPsi"]
                self.assertLess(low, row["center" + stress + "Psi"])
                self.assertGreater(high, row["center" + stress + "Psi"])

    def test_both_nominals_round_to_the_reported_factors(self):
        for key in ['nominalInch','nominalMetric']:
            self.assertTrue(review()[key]['factorsRoundToPrint'])

    def test_nominal_dimensions_at_report_precision(self):
        ref = review()
        self.assertTrue(ref['nominalInch']['insideImpliedModulus'])
        self.assertTrue(ref['nominalInch']['overlapsPrintedBending'])
        self.assertIsNotNone(ref['nominalInch']['feasibleSbIntervalPsi'])
        self.assertFalse(ref['nominalMetric']['insideImpliedModulus'])
        self.assertFalse(ref['nominalMetric']['overlapsPrintedBending'])
        self.assertIsNone(ref['nominalMetric']['feasibleSbIntervalPsi'])

    def test_straight_anchor_case4_on_corroded_section(self):
        ref = review()
        inch = ref['nominalInch']['node40Case4']
        metric = ref['nominalMetric']['node40Case4']
        self.assertTrue(inch['overlapsBending'])
        self.assertTrue(inch['overlapsTorsion'])
        self.assertFalse(metric['overlapsBending'])
        self.assertTrue(metric['overlapsTorsion'])
        self.assertGreater(metric['zAllowingCorrosionRoundingIn3'][0],metric['impliedZFromBendingIn3'][1])
        self.assertEqual(inch['centerSbPsi'].quantize(D('0.1')),D('1392.6'))
        self.assertEqual(inch['centerStPsi'].quantize(D('0.1')),D('50.3'))

    def test_metric_display_can_describe_the_inch_section(self):
        info = review()["metricDisplayMm"]
        self.assertEqual(info["inchPairMm"], (D("219.075"), D("8.1788")))
        self.assertTrue(info["containsInchPair"])
        self.assertEqual(info["od"], (D("219.05"), D("219.15")))
        self.assertEqual(info["wall"], (D("8.175"), D("8.185")))

    def test_displayed_factors_restore_bending_overlap_only(self):
        ref = review()
        shown = ref["metricWithDisplayedFactors"]
        self.assertTrue(shown["overlapsPrintedBending"])
        self.assertIsNone(shown["feasibleSbIntervalPsi"])
        self.assertGreater(shown["minSbForPrintedSePsi"], SB[1])
        self.assertEqual(shown["node40Case4"], ref["nominalMetric"]["node40Case4"])
        self.assertEqual(shown["zIn3"], ref["nominalMetric"]["zIn3"])
        self.assertEqual(ref["status"], "hold")
        self.assertIsNone(ref["verdict"])

    def test_conclusion_depends_on_decimal_precision(self):
        z = review()['nominalMetric']['zIn3']
        self.assertGreater(z, implied_modulus()[1])
        # A single extra tenth of printed SE uncertainty already changes
        # that particular exclusion. No acceptance screen is changed.
        wider = (SE[0]-D('0.1'),SE[1]+D('0.1'))
        self.assertLess(z, implied_modulus(SB,wider)[1])


if __name__=='__main__':
    unittest.main()
