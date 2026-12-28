"""The same synthetic support and reaction exports with different liquid evidence."""
import unittest

from check_loads import inspect
from test_check_loads import sample
from test_check_support_history import check, record
from test_expected_run import record as load_record
from test_run_settings import recordings, request


def liquid(frozen=True):
    props = dict(densityKgM3=908.037, dynamicViscosityPaS=.00017, vaporPressurePa=618139)
    basis = dict(props, source="uniformOperatingState" if frozen else "projectConstants",
                 fluidBulkModulusPa=2.19e9, waveSpeedMS=None)
    evidence = dict(liquid_basis=basis)
    if frozen:
        evidence["frozen_liquid"] = dict(temperatureC=160, pressureAbsPa=1601325, properties=props)
    return evidence


def frozen_record():
    run, rows = recordings()
    run.update(liquid())
    run["settings"]["options"]["freezeLiquid"] = True
    run["settings"]["hydraulicOptions"] = dict(useFluidProperties=True)
    return run, rows


class LiquidReceiptTest(unittest.TestCase):
    def test_legacy_constants_and_frozen_state(self):
        self.assertTrue(check(record())["valid"])
        run, rows = recordings()
        self.assertTrue(check(run, rows)["valid"])
        run.update(liquid(False))
        self.assertTrue(check(run, rows)["valid"])
        # Enabling property evaluation alone is legal for a constant project.
        run["settings"]["hydraulicOptions"] = dict(useFluidProperties=True)
        run["settings"]["options"]["freezeLiquid"] = False
        run["liquid_basis"]["vaporPressurePa"] = 0
        self.assertTrue(check(run, rows)["valid"])
        run, rows = frozen_record()
        # The pressure-rating metal temperature can differ from the liquid temperature.
        run["settings"]["options"]["temperatureC"] = 40
        run["settings"]["hydraulicOptions"].update(temperatureC=160, pressureAbsPa=1601325)
        self.assertFalse(check(run, rows)["review_required"])

    def test_no_downgrade_to_constants_or_legacy(self):
        omit = object()
        for path, value in (
            ("frozen_liquid", omit), ("liquid_basis", omit), ("liquid_basis", None),
            ("frozen_liquid", None), ("settings.hydraulicOptions", omit),
            ("settings.options.freezeLiquid", omit), ("settings.options.freezeLiquid", 1),
            ("settings.hydraulicOptions.useFluidProperties", 1),
            ("settings.hydraulicOptions.useFluidProperties", False),
            ("liquid_basis.source", "projectConstants"), ("liquid_basis.source", "unknown"),
            ("frozen_liquid.temperatureC", None), ("frozen_liquid.pressureAbsPa", 0),
            ("frozen_liquid.properties", omit), ("frozen_liquid.properties.densityKgM3", omit),
            ("settings.hydraulicOptions.temperatureC", 32),
            ("settings.hydraulicOptions.pressureAbsPa", 1500000),
        ):
            run, rows = frozen_record()
            target = run
            *keys, key = path.split(".")
            for k in keys:
                target = target[k]
            if value is omit:
                del target[key]
            else:
                target[key] = value
            with self.subTest(path=path, value=value), self.assertRaises(ValueError):
                check(run, rows)
        with self.assertRaises(ValueError):
            check(record(**liquid()))
        run, rows = recordings()
        run["settings"]["options"]["freezeLiquid"] = True
        with self.assertRaises(ValueError):
            check(run, rows)
        run.update(liquid(False))
        with self.assertRaises(ValueError):
            check(run, rows)

    def test_constant_run_cannot_include_a_frozen_state(self):
        run, rows = recordings()
        run.update(liquid(False))
        run["frozen_liquid"] = liquid()["frozen_liquid"]
        with self.assertRaises(ValueError):
            check(run, rows)

    def test_frozen_properties_match_the_hydraulic_basis(self):
        for field in ("densityKgM3", "dynamicViscosityPaS", "vaporPressurePa"):
            run, rows = frozen_record()
            run["frozen_liquid"]["properties"][field] *= 1.01
            with self.subTest(field=field), self.assertRaises(ValueError):
                check(run, rows)
            for value in (True, -1, None, float("nan"), float("inf")):
                run["liquid_basis"][field] = run["frozen_liquid"]["properties"][field] = value
                with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                    check(run, rows)

    def test_load_comparison_uses_the_same_check_without_recorded_histories(self):
        meta = request([])
        meta["settings"]["options"]["freezeLiquid"] = True
        meta["settings"]["hydraulicOptions"] = dict(useFluidProperties=True)
        report = inspect([sample()], expected_run=load_record(**meta, **liquid()))
        self.assertFalse(report["review_required"])
        with self.assertRaises(ValueError):
            inspect([sample()], expected_run=load_record(**meta, **liquid(False)))


if __name__ == "__main__":
    unittest.main()
