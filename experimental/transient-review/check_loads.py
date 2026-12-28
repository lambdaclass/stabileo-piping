"""Read complete workbench load CSVs. Exit 0 = no flags, 1 = review, 2 = invalid.
No exit code authorizes load transfer or verifies support or device capacity.
"""
import argparse
import csv
from decimal import Decimal, InvalidOperation
import hashlib
import json
import math
import re
import struct
import sys

TRACE = ("run_id", "network_sha256", "condition_id", "event", "event_edge_id",
         "stress_verified", "stress_issues")
RUN = TRACE + ("network_peak_stress_ratio",)
# VerificationIssue in piping-stress/src/dynamics/transient.rs. A placeholder
# such as "unverified" signals that the export lacks the solver's evidence.
ISSUES = {"bilinearInitialStiffness", "sustainedContactFallback", "spanMeshLimit", "unverifiedSif",
          "ignoredBend", "modeSensitive", "modeNotCompared", "coarseTimeStep"}


def valid_history_issues(codes):
    # Histories may carry an explicit placeholder from an earlier engine.
    return (len(codes) == len(set(codes)) and set(codes) <= ISSUES | {"unknownIssue", "unverified"}
            and ("unverified" not in codes or len(codes) == 1))


def require(ok, message):
    if not ok:
        raise ValueError(message)


def number(value, signed=False):
    n = float(value)
    require(math.isfinite(n) and (signed or n >= 0), "invalid physical value")
    return n


def consistent(a, b):
    require(math.isclose(a, b, rel_tol=1e-10, abs_tol=1e-12), "inconsistent difference")


def bounded(value, maximum, message):
    require(value <= maximum * (1 + 1e-10) + 1e-12, message)


def check_peaks(low, high, delta):
    # The peak change cannot exceed the maximum simultaneous difference.
    # Compare at the scale of the peaks to allow for rounding of their norms.
    bounded(max(low, high), min(low, high) + delta, "peak change exceeds maximum difference")


def flagged(value, peak, floor, flag):
    limit = max(peak * 0.05, floor)
    # At the rounding boundary, retain the engine's strict comparison.
    require(flag in ("true", "false"), "missing comparison flag")
    if not math.isclose(limit, value, rel_tol=1e-12):
        require((value > limit) == (flag == "true"), "inconsistent threshold flag")
    return flag == "true"


def supports(rows):
    pairs = set()
    review = False
    modes = {(int(r["reduced_modes"]), int(r["full_modes"])) for r in rows}
    require(len(modes) == 1, "mixed modal bases")
    reduced, full = modes.pop()
    require(0 < reduced < full, "invalid mode counts")
    for r in rows:
        key = (int(r["node_id"]), r["quantity"])
        require(0 <= key[0] < 2**53 and key not in pairs, "invalid or duplicate support")
        pairs.add(key)
        require((key[1], r["unit"]) in (("Force", "kN"), ("Moment", "kN·m")), "invalid units")
        number(r["time_s"])
        low, high = ([number(r[b + "_" + d], True) for d in "xyz"] for b in ("reduced", "full"))
        delta = number(r["difference_norm"])
        consistent(math.dist(low, high), delta)
        peak, previous = number(r["full_peak_norm"]), number(r["reduced_peak_norm"])
        for vector, maximum in ((low, previous), (high, peak)):
            bounded(math.hypot(*vector), maximum, "vector exceeds peak")
        check_peaks(previous, peak, delta)
        review |= flagged(delta, peak, 1e-6, r["vector_review"])
        review |= flagged(abs(previous - peak), peak, 1e-6, r["peak_review"])
    require(len(pairs) == 2 * len({node for node, _ in pairs}), "missing force or moment")
    return ("review" if review else "withinThreshold"), (reduced, full)


def support_digest(rows):
    """After supports() validates each pair, mirror reactionDigest in the workbench."""
    digest = hashlib.sha256()
    for row in sorted(rows, key=lambda r: (int(r["node_id"]), r["quantity"])):
        values = [int(row["node_id"]), row["quantity"] == "Moment", float(row["time_s"])]
        values.extend(float(row[b + "_" + d]) for b in ("reduced", "full") for d in "xyz")
        values.extend(float(row[k]) for k in ("difference_norm", "full_peak_norm", "reduced_peak_norm"))
        values.extend(row[k] == "true" for k in ("vector_review", "peak_review"))
        digest.update(struct.pack("<14d", *(v or 0.0 for v in values)))
    return digest.hexdigest()


def dampers(rows):
    devices = {}
    fields = ("node_id", "axis_x", "axis_y", "axis_z", "damping_Ns_m", "deadband_m_s",
              "difference_time_s", "reduced_N", "full_N", "difference_N", "same_time_review",
              "peak_review", "mode_check")
    bases = {}
    for r in rows:
        device, basis, count = int(r["device"]), r["basis"], int(r["modes"])
        pair = devices.setdefault(device, {})
        require(device > 0 and basis in ("full", "reduced") and basis not in pair, "duplicate or invalid device basis")
        require(count > 0 and bases.setdefault(basis, count) == count, "mixed mode counts")
        require(int(r["node_id"]) >= 0 and number(r["damping_Ns_m"]) > 0, "invalid device")
        number(r["deadband_m_s"])
        require(math.hypot(*(number(r["axis_" + a], True) for a in "xyz")) > 0, "empty axis")
        number(r["peak_time_s"])
        number(r["dissipated_energy_J"])
        number(r["peak_force_on_pipe_N"], True)
        pair[basis] = r
    review = False
    # Repeated eigenfrequencies can eliminate the entire smaller basis.
    for pair in devices.values():
        require("full" in pair, "missing full basis")
        r = pair["full"]
        if "reduced" not in bases:
            require(len(pair) == 1 and r["mode_check"] == "Not compared" and
                    all(not r[k] for k in fields[6:-1]), "unexpected comparison without reduced basis")
            continue
        require("reduced" in pair and bases["reduced"] < bases["full"], "missing or invalid reduced basis")
        require(all(r[k] == pair["reduced"][k] for k in fields), "inconsistent device pair")
        time = number(r["difference_time_s"])
        delta = number(r["difference_N"])
        low, high = number(r["reduced_N"], True), number(r["full_N"], True)
        consistent(abs(high - low), delta)
        previous, peak = (number(pair[b]["peak_force_on_pipe_N"], True) for b in ("reduced", "full"))
        for basis, force, maximum in (("reduced", low, previous), ("full", high, peak)):
            row = pair[basis]
            bounded(abs(force), abs(maximum), "damper force exceeds peak")
            if time == number(row["peak_time_s"]):
                require(force == maximum, "wrong signed damper force at peak time")
        previous, peak = abs(previous), abs(peak)
        check_peaks(previous, peak, delta)
        changed = flagged(delta, peak, 0.001, r["same_time_review"])
        changed |= flagged(abs(previous - peak), peak, 0.001, r["peak_review"])
        require(r["mode_check"] == ("Review" if changed else "Within threshold"), "inconsistent device status")
        review |= changed
    if "reduced" not in bases:
        return "notCompared", (None, bases["full"])
    return ("review" if review else "withinThreshold"), (bases["reduced"], bases["full"])


def table(stream):
    reader = csv.DictReader(stream, strict=True)
    keys = reader.fieldnames
    require(keys and len(set(keys)) == len(keys), "missing or repeated headers")
    return reader


def timeline_check(stream, identity, support_times, device_times, dt=None, mass=None, record=None):
    """Stream the structural grid. Store only the instants cited in the load CSVs."""
    previous, probe, peak, count = None, None, 0.0, 0
    for row in table(stream):
        require(None not in row and None not in row.values(), "ragged timeline")
        if mass is not None:
            mass.check(row)
        require(all(row[k] == identity[k] for k in TRACE), "mixed timeline run, revision or stress evidence")
        node = int(row["probe_node_id"])
        t = number(row["time_s"])
        if previous is None:
            require(t == 0 and node >= 0, "invalid timeline origin or probe")
            probe = node
            check_timeline_motion(record, probe, row)
        else:
            require(t > previous and node == probe, "invalid timeline clock or mixed probes")
            # Match the two midpoint expressions in transient.rs exactly.
            support_times.discard((previous + t) / 2)
            device_times.discard(previous + (t - previous) / 2)
        previous = t
        require(dt is None or t == count*dt, "timeline settings mismatch")
        peak = max(peak, number(row["network_governing_ratio"]))
        count += 1
    require(count >= 2, "missing structural timeline")
    require(peak == number(identity["network_peak_stress_ratio"]), "inconsistent timeline peak stress ratio")
    require(not support_times and not device_times, "load time outside structural midpoints")
    return {"probe_node_id": probe, "samples": count}


def unique_keys(pairs):
    data = dict(pairs)
    require(len(data) == len(pairs), "duplicate run record field")
    return data


def finite(x):
    return type(x) in (int, float) and math.isfinite(x)


def modal_mass(record):
    """Only this solve's cumulative effective mass can clear this check."""
    resolved = {} if record is None else record.get("resolved", {})
    require(isinstance(resolved, dict), "invalid resolved run settings")
    return classify_mass(resolved.get("modalMass"))


def classify_mass(mass):
    if mass is None:
        return dict(modal_mass=None, modal_mass_check="unknown", low_mass_axes=[])
    # The time-history command uses ModalOptions::default(). Do not let
    # a lower target in a receipt relax that solver setting.
    require(type(mass) is dict and set(mass) == {"x", "y", "z", "target"}
            and all(type(v) in (int, float) and 0 <= v <= 1 for v in mass.values())
            and mass["target"] == .9, "invalid modal mass evidence")
    low = [k.upper() for k in ("x", "y", "z") if mass[k] < mass["target"]]
    return dict(modal_mass=mass, modal_mass_check="belowTarget" if low else "meetsTarget", low_mass_axes=low)


MASS_KEYS = ("x", "y", "z", "target")
MASS_COLUMNS = ["modal_mass_" + k for k in MASS_KEYS]


class MassColumns:
    """Cross-check all rows and families with the separately retained run.

    A legacy record has no declaration. Once declared, the four columns
    must all be present, even for a basis with no available mass data.
    """
    def __init__(self, record):
        self.present = None if record is None else "modal_mass_columns" in record
        if self.present:
            require(record["modal_mass_columns"] is True, "invalid modal mass declaration")
        self.expected = None
        self.bound = record is not None
        if self.present:
            mass = modal_mass(record)["modal_mass"]
            self.expected = None if mass is None else tuple(mass[k] for k in MASS_KEYS)
        self.previous = None

    def check(self, row):
        n = sum(k in row for k in MASS_COLUMNS)
        require(n in (0, len(MASS_COLUMNS)), "incomplete modal mass columns")
        if self.present is None:
            self.present = bool(n)
        require(self.present == bool(n), "modal mass columns differ across exports or run")
        if not n:
            return
        cells = tuple(row[k] for k in MASS_COLUMNS)
        if cells == self.previous:
            return
        values = None
        if any(cells):
            require(all(re.fullmatch(r"[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?", s) for s in cells),
                    "invalid modal mass number")
            values = tuple(float(s) for s in cells)
            # A decimal that underflows must not stand in for a true zero.
            for value, text in zip(values, cells):
                if value == 0:
                    require(not re.search("[1-9]", text.lower().split("e")[0]), "invalid modal mass zero")
            classify_mass(dict(zip(MASS_KEYS, values)))
        if not self.bound:
            self.expected, self.bound = values, True
        require(values == self.expected, "modal mass differs across exports or run")
        self.previous = cells


def modal_diagnostics_review(value):
    """An absent diagnostic block cannot establish that the basis had no null modes."""
    if value is None:
        return True
    require(type(value) is dict and set(value) == {"nullModeCount", "finiteSpectrumReported", "solver"}
            and type(value["nullModeCount"]) is int and 0 <= value["nullModeCount"] < 2**53
            and type(value["finiteSpectrumReported"]) is bool and type(value["solver"]) is list,
            "invalid modal diagnostics")
    seen = set()
    review = value["nullModeCount"] > 0
    for row in value["solver"]:
        require(type(row) is dict and set(row) == {"code", "severity"}
                and type(row["code"]) is str and re.fullmatch(r"[A-Za-z][A-Za-z0-9_]*", row["code"])
                and row["severity"] in ("error", "warning"), "invalid modal solver diagnostic")
        pair = row["code"], row["severity"]
        require(pair not in seen, "duplicate modal solver diagnostic")
        seen.add(pair)
        review |= row["severity"] == "error"
    return review


DIAGNOSTIC_COLUMNS = ["modal_null_mode_count", "modal_finite_spectrum_reported", "modal_solver_diagnostics"]


def diagnostic_cells(cells):
    """Decode once per export set, retaining solver order and the final empty cell."""
    if cells == ("", "", ""):
        return None
    count, finite, solver = cells
    require(re.fullmatch(r"0|[1-9][0-9]{0,15}", count) and finite in ("true", "false"),
            "invalid modal diagnostics columns")
    entries = []
    for item in solver.split("|") if solver else ():
        code, _, severity = item.partition(":")
        entries.append(dict(code=code, severity=severity))
    value = dict(nullModeCount=int(count), finiteSpectrumReported=finite == "true", solver=entries)
    modal_diagnostics_review(value)
    return value


class ModalColumns(MassColumns):
    """Share one independent comparison across load families, probe and history rows."""
    def __init__(self, record):
        super().__init__(record)
        self.diagnostics_present = None if record is None else "modal_diagnostics_columns" in record
        grid = {} if record is None else record.get("resolved", {})
        require(isinstance(grid, dict), "invalid resolved run settings")
        if self.diagnostics_present:
            require(record["modal_diagnostics_columns"] is True and "modalDiagnostics" in grid,
                    "invalid modal diagnostics declaration")
        self.diagnostics = grid.get("modalDiagnostics")
        modal_diagnostics_review(self.diagnostics)
        self.retained = record is not None
        self.cells = None

    def check(self, row):
        super().check(row)
        n = sum(key in row for key in DIAGNOSTIC_COLUMNS)
        require(n in (0, len(DIAGNOSTIC_COLUMNS)), "incomplete modal diagnostics columns")
        if self.diagnostics_present is None:
            self.diagnostics_present = bool(n)
        require(self.diagnostics_present == bool(n), "modal diagnostics columns differ across exports or run")
        if not n:
            return
        suffix = (MASS_COLUMNS if self.present else []) + DIAGNOSTIC_COLUMNS
        require(list(row)[-len(suffix):] == suffix, "invalid modal diagnostics column order")
        cells = tuple(row[k] for k in DIAGNOSTIC_COLUMNS)
        if self.cells is None:
            value = diagnostic_cells(cells)
            if self.retained:
                require(value == self.diagnostics, "modal diagnostics differ from run")
            self.diagnostics, self.cells = value, cells
        else:
            require(cells == self.cells, "modal diagnostics differ across exports or rows")


def modal_evidence(record, columns):
    """An axis can be represented and still have zero response in this event."""
    mass = modal_mass(record)
    if record is None and columns.expected is not None:
        mass = classify_mass(dict(zip(MASS_KEYS, columns.expected)))
    if mass["modal_mass"] is None:
        source = "unknown"
    elif record is None:
        source = "csvOnly"
    else:
        source = "runAndCsv" if columns.present else "legacyRun"
    mass["modal_mass_source"] = source
    counts = record.get("load_rows") if record is not None else None
    grid = record.get("resolved", {}) if record is not None else {}
    motion = grid.get("damperMotion")
    if isinstance(counts, dict) and counts.get("dampers") == 0:
        status = "noDampers"
    elif motion is None:
        status = "unknown"
    elif any(not item["modalMotion"] or item["reducedModalMotion"] is False for item in motion):
        status = "unprojected"
    else:
        status = "projected"
    review = record is None or mass["modal_mass_check"] != "meetsTarget" or status in ("unknown", "unprojected")
    # The force comparison is independent of whether an axis projects.
    # A support history or a probe timeline cannot reconstruct this check.
    mode = "noDampers" if status == "noDampers" else grid.get("damperModeCheck", "unknown")
    review |= mode not in ("withinThreshold", "noDampers")
    supports = grid.get("supportModeCheck", "unknown")
    review |= supports not in ("withinThreshold", "noSupports")
    diagnostics = columns.diagnostics
    diagnostic_review = modal_diagnostics_review(diagnostics) or record is None or not columns.diagnostics_present
    diagnostic_source = ("unknown" if diagnostics is None else "csvOnly" if record is None
                         else "runAndCsv" if columns.diagnostics_present else "legacyRun")
    review |= diagnostic_review
    evidence = dict(mass, damper_motion=motion, damper_motion_check=status, damper_mode_check=mode,
                    support_mode_check=supports, reacting_supports=grid.get("reactingSupports"),
                    modal_diagnostics=diagnostics, modal_diagnostics_review_required=diagnostic_review,
                    modal_diagnostics_source=diagnostic_source)
    # A matched record can locate a hold outside the selected probes.
    # A CSV alone supplies issue codes, never the affected node lists.
    if "meshRefinement" in grid:
        evidence["mesh_refinement"] = grid["meshRefinement"]
    if "unverifiedSifNodes" in grid:
        evidence["unverified_sif_nodes"] = grid["unverifiedSifNodes"]
    if "ignoredBendNodes" in grid:
        evidence["ignored_bend_nodes"] = grid["ignoredBendNodes"]
    if "recordingOmissions" in grid:
        evidence["recording_omissions"] = grid["recordingOmissions"]
        review |= any(r["reason"] != "noReaction" for r in grid["recordingOmissions"])
    return evidence, review


def check_liquid(record, settings, options):
    """Compare the declared source with the actual liquid used for surge and thrust."""
    require(isinstance(options, dict), "invalid surge options")
    freeze = options.get("freezeLiquid", False)
    require(type(freeze) is bool, "invalid freezeLiquid switch")
    if not freeze and "liquid_basis" not in record and "frozen_liquid" not in record:
        return  # Run settings predate liquid evidence.

    basis = record.get("liquid_basis")
    source = "uniformOperatingState" if freeze else "projectConstants"
    require(isinstance(basis, dict) and basis.get("source") == source
            and ("frozen_liquid" in record) == freeze, "inconsistent liquid source")
    fields = ("densityKgM3", "dynamicViscosityPaS", "vaporPressurePa")
    require(all(finite(basis.get(k)) for k in fields) and basis["densityKgM3"] > 0
            and basis["dynamicViscosityPaS"] > 0 and basis["vaporPressurePa"] >= 0,
            "invalid liquid basis")
    if not freeze:
        return

    hydraulics, state = settings.get("hydraulicOptions"), record["frozen_liquid"]
    require(isinstance(hydraulics, dict) and hydraulics.get("useFluidProperties") is True,
            "frozen liquid requires hydraulic property evaluation")
    require(isinstance(state, dict) and finite(state.get("temperatureC"))
            and finite(state.get("pressureAbsPa")) and state["pressureAbsPa"] > 0,
            "invalid frozen liquid state")
    for k in ("temperatureC", "pressureAbsPa"):
        if hydraulics.get(k) is not None:
            require(finite(hydraulics[k]) and hydraulics[k] == state[k], "inconsistent frozen liquid state")
    props = state.get("properties")
    require(isinstance(props, dict) and all(finite(props.get(k)) and props[k] == basis[k] for k in fields),
            "frozen liquid differs from hydraulic basis")


def check_omissions(grid, stress, probes, receipts):
    """A legacy record has no omission list. Never infer a missing reaction as zero."""
    if "recordingOmissions" not in grid:
        return
    rows = grid["recordingOmissions"]
    require(type(rows) is list and rows, "invalid recording omissions")
    selected = set(probes)
    # With no explicit selection the event supplies its two end nodes.
    # Their ids are not available from the record alone.
    count = len(selected) or 2
    limited = count * (grid["steps"] + 1) > 250_000
    motion, supports = set(), set(receipts)
    for row in rows:
        require(type(row) is dict and set(row) == {"nodeId", "quantity", "reason"},
                "invalid recording omission")
        node, kind, reason = row["nodeId"], row["quantity"], row["reason"]
        require(type(node) is int and 0 <= node < 2**53 and (not selected or node in selected),
                "unexpected recording omission node")
        if kind == "probeMotion":
            require(stress.get("recordProbeMotion") is True and node not in motion and
                    (reason == "sampleLimit" if limited else reason in ("stationUnavailable", "nonFiniteMotion")),
                    "invalid or duplicate motion omission")
            motion.add(node)
        else:
            # check_request requires every requested reaction to have a
            # receipt. A sample-limit run cannot supply any such receipt.
            require(kind == "supportHistory" and stress.get("recordSupportHistory") is True
                    and node not in supports and reason in ("noReaction", "incompleteHistory"),
                    "invalid or conflicting support omission")
            supports.add(node)
    require(len(motion) <= count and (not limited or stress.get("recordProbeMotion") is not True
            or len(motion) == count), "incomplete motion omissions")
    require(not receipts or supports == selected, "incomplete support recording coverage")


def check_timeline_motion(record, node, columns):
    if record is None:
        return
    rows = record.get("resolved", {}).get("recordingOmissions", [])
    if rows:
        missing = {r["nodeId"] for r in rows if r["quantity"] == "probeMotion"}
        enabled = record["settings"]["stress"].get("recordProbeMotion") is True
        motion = {"probe_point", "probe_ux_m", "probe_uy_m", "probe_uz_m", "probe_displacement_m"}
        expected = motion if enabled and node not in missing else set()
        require(motion.intersection(columns) == expected, "timeline motion contradicts run record")


def check_request(record):
    """Legacy records lack run settings and liquid evidence."""
    require("support_history_error" not in record, "incomplete support histories")
    if "support_differences_sha256" in record:
        digest = record["support_differences_sha256"]
        rows = record["load_rows"]["supports"]
        require(type(rows) is int and rows > 0 and isinstance(digest, str) and re.fullmatch("[0-9a-f]{64}", digest),
                "invalid support differences digest")
    fields = {"settings", "requested_supports", "resolved"}
    if fields.isdisjoint(record) and "liquid_basis" not in record and "frozen_liquid" not in record:
        return None
    require(fields <= record.keys(), "incomplete run settings")

    def integer(x, minimum=0):
        return type(x) is int and minimum <= x < 2**53

    settings = record["settings"]
    event, options, stress = (settings[k] for k in ("event", "options", "stress"))
    check_liquid(record, settings, options)
    require(event["kind"] == record["event"] and integer(event["edgeId"])
            and event["edgeId"] == record["event_edge_id"], "event settings mismatch")
    if event["kind"] == "valveClosure":
        require(finite(event["closureTimeS"]) and event["closureTimeS"] >= 0, "invalid valve settings")
    probes, requested = options["historyNodes"], record["requested_supports"]
    for ids in (probes, requested):
        require(type(ids) is list and all(integer(n) for n in ids) and len(ids) == len(set(ids)),
                "invalid or duplicate requested nodes")
    require(set(requested) <= set(probes) and stress["timeHistory"] is True
            and stress.get("recordSupportHistory", False) is bool(requested),
            "contradictory support request")
    require(integer(stress["modes"], 1) and finite(stress["damping"]) and 0 <= stress["damping"] < 1,
            "invalid modal settings")
    grid = record["resolved"]
    retained = grid["retainedModes"]
    require(integer(retained, 1) and retained <= stress["modes"], "invalid retained mode count")
    # Earlier run records lack the two reduced-basis fields. Cross-check
    # them whenever either is present, including a valid zero stress ratio.
    require(isinstance(record.get("stress_issues"), str), "invalid stress issues")
    codes = record["stress_issues"].split("|")
    # Older records have only the issue code. Either limit can occur on its own.
    if "meshRefinement" in grid:
        mesh = grid["meshRefinement"]
        require(type(mesh) is dict and set(mesh) == {"limitedEdgeIds", "targetHz", "highestHz"},
                "invalid mesh refinement")
        ids, target, highest = mesh["limitedEdgeIds"], mesh["targetHz"], mesh["highestHz"]
        require(type(ids) is list and all(integer(n) and (i == 0 or n > ids[i-1]) for i, n in enumerate(ids))
                and finite(target) and 0 < target <= 10_000 and finite(highest) and highest > 0,
                "invalid mesh refinement")
        require((bool(ids) or highest > target) == ("spanMeshLimit" in codes),
                "inconsistent mesh refinement")
    for code, field, label in (("unverifiedSif", "unverifiedSifNodes", "stress intensification factor"),
                               ("ignoredBend", "ignoredBendNodes", "ignored bend")):
        if code in codes or field in grid:
            nodes = grid.get(field)
            require(code in codes and type(nodes) is list and nodes and
                    all(integer(n) for n in nodes) and nodes == sorted(set(nodes)),
                    "inconsistent " + label + " evidence")
    if retained == 1:
        require("modeNotCompared" in codes, "one mode without a stress hold")
    if {"reducedModes", "reducedPeakRatio"}.intersection(grid):
        reduced = grid.get("reducedModes")
        ratio = grid.get("reducedPeakRatio")
        require(integer(reduced) and reduced < retained and "reducedPeakRatio" in grid and
                (ratio is None if reduced == 0 else finite(ratio) and ratio >= 0) and
                (reduced == 0) == ("modeNotCompared" in codes), "inconsistent reduced stress basis")
    dt, steps, duration, end = (grid[k] for k in ("timeStepS", "steps", "durationS", "lastSampleS"))
    # Structural history records every step. The last boundary can exceed
    # the requested duration, unlike a grid compressed to fit the request.
    require(integer(steps, 1) and steps + 1 == record["timeline_samples"]
            and all(finite(x) and x > 0 for x in (dt, duration, end))
            and steps == max(1, math.ceil(duration/dt)) and end == steps*dt
            and finite(options.get("durationS", duration)) and options.get("durationS", duration) == duration,
            "inconsistent resolved clock")
    if "sampleWindow" in grid:
        # The ceiling step above leaves at most one endpoint and one
        # midpoint beyond the duration. Count the complete generated grid
        # independently of saved probes, supports and hydraulic decimation.
        window = grid["sampleWindow"]
        midpoint = ((steps - 1)*dt + end)/2
        require(type(window) is dict and set(window) == {"lastMidpointS", "timelineSamples", "supportMidpoints"}
                and finite(window["lastMidpointS"]) and window["lastMidpointS"] == midpoint
                and type(window["timelineSamples"]) is int
                and window["timelineSamples"] == steps + 1 - int(end > duration)
                and type(window["supportMidpoints"]) is int
                and window["supportMidpoints"] == steps - int(midpoint > duration),
                "inconsistent sample window")
    onset = record["hydraulics"]["separation_time_s"]
    require(onset is None or onset <= end, "separation after final sample")
    receipts = record.get("support_histories", [])
    require(type(receipts) is list and bool(requested) == ("support_histories" in record)
            and len(receipts) == len(requested), "incomplete support histories")
    seen = set()
    for h in receipts:
        n = h["node_id"]
        require(integer(n) and n in requested and n not in seen and integer(h["rows"], 1)
                and h["rows"] == steps and re.fullmatch("[0-9a-f]{64}", h["on_pipe_sha256"]),
                "unexpected or incomplete support receipt")
        require(integer(h["full_modes"], 1) and h["full_modes"] == retained
                and h["load_mode_check"] in ("withinThreshold", "review", "notCompared", "unknown")
                and all(h[k] == receipts[0][k] for k in ("full_modes", "load_mode_check")),
                "inconsistent modal receipt")
        seen.add(n)
    require(not seen or len(probes)*steps <= 250_000, "support receipts exceed recording limit")
    # Selected histories need not cover all reacting nodes. Zero exported
    # differences can mean either no reactions or no reduced basis.
    if "supportModeCheck" in grid or "reactingSupports" in grid:
        count = grid.get("reactingSupports")
        status = grid.get("supportModeCheck")
        rows = record["load_rows"]["supports"]
        reduced = grid.get("reducedModes")
        require(integer(count) and integer(rows) and integer(reduced) and count >= len(seen)
                and rows == (2 * count if reduced else 0), "inconsistent reacting support count")
        require((status == "noSupports" if not count else
                 status == "notCompared" if not reduced else status in ("review", "withinThreshold"))
                and all(h["load_mode_check"] == status for h in receipts), "inconsistent support comparison")
    check_omissions(grid, stress, probes, seen)
    devices = stress["dampers"]
    rows = record["load_rows"]["dampers"]
    require(type(devices) is list and type(rows) is int and rows in (len(devices), 2*len(devices)),
            "inconsistent damper count")
    if "reducedModes" in grid:
        require(rows == len(devices) * (2 if grid["reducedModes"] else 1), "inconsistent damper basis count")
    for d in devices:
        axis = d["axis"]
        require(integer(d["nodeId"]) and type(axis) is list and len(axis) == 3
                and all(finite(x) for x in axis) and any(axis) and finite(d["dampingNsM"])
                and d["dampingNsM"] > 0 and finite(d["deadbandMS"]) and d["deadbandMS"] >= 0,
                "invalid damper settings")
    if "damperModeCheck" in grid:
        mode = grid["damperModeCheck"]
        require(devices and "reducedModes" in grid and
                (mode in ("withinThreshold", "review") if grid["reducedModes"] else mode == "notCompared"),
                "inconsistent damper mode check")
    if "damperMotion" in grid:
        motion = grid["damperMotion"]
        require(type(motion) is list and len(motion) == len(devices)
                and (not devices or "reducedModes" in grid), "inconsistent damper motion count or basis")
        for d, item in zip(devices, motion):
            require(type(item) is dict and set(item) == {"nodeId", "modalMotion", "reducedModalMotion"}
                    and integer(item["nodeId"]) and item["nodeId"] == d["nodeId"]
                    and type(item["modalMotion"]) is bool, "invalid damper motion evidence")
            reduced_motion = item["reducedModalMotion"]
            require((type(reduced_motion) is bool if grid["reducedModes"] else reduced_motion is None)
                    and (not reduced_motion or item["modalMotion"]), "inconsistent reduced damper motion")
    return dt


def check_damper_response(rows, motion):
    # Rows have been paired and matched to settings by device number. Two
    # dampers at the same node may act on different axes.
    for row in rows:
        item = motion[int(row["device"])-1]
        basis = row["basis"]
        if item["modalMotion" if basis == "full" else "reducedModalMotion"] is False:
            fields = ["peak_force_on_pipe_N", "dissipated_energy_J", basis + "_N"]
            if basis == "full":  # Neither basis projects the axis.
                fields.append("difference_N")
            # A validated no-comparison row leaves the simultaneous cells
            # blank. Nonzero decimal inputs must not underflow to an accepted zero.
            for key in fields:
                value = row[key]
                try:
                    require(not value or Decimal(value).is_zero(), "nonzero damper response without modal motion")
                except InvalidOperation as error:
                    raise ValueError("invalid damper response") from error


def match_identity(record, identity):
    for key in RUN:
        value = record[key]
        # JSON has one numeric type. Never let true compare equal to 1.
        expected = identity[key]
        valid_type = type(value) is type(expected) or (type(expected) is float and type(value) is int)
        require(valid_type and value == expected, "run record mismatch for " + key)


def match_record(record, identity, counts, families, modes, checks):
    """Check an independently retained run record, including the expected load families."""
    match_identity(record, identity)
    rows = record["load_rows"]
    require(isinstance(rows, dict) and all(type(n) is int for n in rows.values()) and rows == counts,
            "missing or unexpected load rows for this run")
    samples = record["timeline_samples"]
    require(type(samples) is int and samples >= 2, "invalid run sample count")
    if "timeline" in identity:
        require(samples == identity["timeline"]["samples"], "incomplete timeline for this run")
    flags = record["hydraulics"]
    require(isinstance(flags, dict) and type(flags["pass"]) is bool and type(flags["column_separation"]) is bool
            and all(type(flags[k]) is int and flags[k] >= 0 for k in ("warnings", "violations")),
            "invalid hydraulic flags")
    time = flags["separation_time_s"]
    require((flags["column_separation"] and type(time) in (int, float) and math.isfinite(time) and time >= 0)
            or (not flags["column_separation"] and time is None), "invalid separation time")
    if "settings" in record:
        settings = record["settings"]
        probes = settings["options"]["historyNodes"]
        if "timeline" in identity and probes:
            require(identity["timeline"]["probe_node_id"] in probes, "unexpected timeline probe")
        require(modes[1] == record["resolved"]["retainedModes"], "unexpected modal count")
        if "reducedModes" in record["resolved"]:
            require(record["resolved"]["reducedModes"] == (modes[0] or 0), "unexpected reduced mode count")
        grid = record["resolved"]
        if "supportModeCheck" in grid and counts["supports"]:
            require(grid["supportModeCheck"] == checks["supports"], "support comparison mismatch")
        nodes = {int(row["node_id"]) for row in families.get("supports", [])}
        for omission in record["resolved"].get("recordingOmissions", []):
            require(omission["reason"] != "noReaction" or omission["nodeId"] not in nodes,
                    "omitted reaction appears in support comparison")
        for receipt in record.get("support_histories", []):
            require(receipt["full_modes"] == modes[1] and receipt["load_mode_check"] ==
                    checks.get("supports", "notCompared") and (not nodes or receipt["node_id"] in nodes),
                    "support comparison mismatch")
        devices = settings["stress"]["dampers"]
        full = {int(r["device"]): r for r in families.get("dampers", []) if r["basis"] == "full"}
        require(set(full) == set(range(1, len(devices)+1)), "missing or unexpected damper")
        for i, d in enumerate(devices, 1):
            row = full[i]
            require(int(row["node_id"]) == d["nodeId"] and float(row["damping_Ns_m"]) == d["dampingNsM"]
                    and float(row["deadband_m_s"]) == d["deadbandMS"]
                    and [float(row["axis_"+a]) for a in "xyz"] == d["axis"], "damper settings mismatch")
        if "damperModeCheck" in record["resolved"]:
            require(record["resolved"]["damperModeCheck"] == checks.get("dampers"), "damper comparison mismatch")
        if "damperMotion" in record["resolved"]:
            check_damper_response(families.get("dampers", []), record["resolved"]["damperMotion"])
    return {k: flags[k] for k in ("pass", "warnings", "violations", "column_separation", "separation_time_s")}


def inspect(files, timeline=None, expected_run=None):
    identity, checks, modes = None, {}, None
    families, dt, record = {}, None, None
    if expected_run is not None:
        record = json.load(expected_run, object_pairs_hook=unique_keys)
        require(isinstance(record, dict) and record.get("format") == "piping-load-review/v1",
                "unsupported run record")
        dt = check_request(record)
    mass = ModalColumns(record)
    counts = {"supports": 0, "dampers": 0}
    support_times, device_times = set(), set()
    for stream in files:
        reader = table(stream)
        rows = list(reader)
        require(rows and all(None not in r and None not in r.values() for r in rows), "empty or ragged export")
        family = "dampers" if "device" in reader.fieldnames else "supports"
        require(family not in checks, "duplicate load family")
        counts[family] = len(rows)
        families[family] = rows
        if record is not None:
            require(rows[0]["run_id"] == record["run_id"], "run record mismatch for run_id")
        for row in rows:
            mass.check(row)
            current = {key: row[key] for key in RUN}
            identity = identity or current
            require(current == identity, "mixed runs, revisions or stress evidence")
            require(int(row["export_rows"]) == len(rows), "incomplete export")
        status, bases = (dampers if family == "dampers" else supports)(rows)
        require(modes is None or modes == bases, "mixed modal bases across load families")
        modes = bases
        if timeline is not None or dt is not None:
            if family == "supports":
                support_times.update(number(r["time_s"]) for r in rows)
            else:
                device_times.update(number(r["peak_time_s"]) for r in rows)
                device_times.update(number(r["difference_time_s"]) for r in rows if r["difference_time_s"])
        require(all(r["load_mode_check"] == status for r in rows), "missing or contradictory aggregate check")
        checks[family] = status
    require(identity and re.fullmatch("[0-9a-f]{32}", identity["run_id"]) and
            re.fullmatch("[0-9a-f]{64}", identity["network_sha256"]), "missing run identity")
    require(identity["condition_id"].strip() and identity["event"] in ("valveClosure", "pumpTrip")
            and int(identity["event_edge_id"]) >= 0, "invalid event or case")
    # A stale package may also have another clock. Identify the wrong run
    # before testing sample times against the expected run's time step.
    if expected_run is not None:
        require(record["run_id"] == identity["run_id"], "run record mismatch for run_id")
    verified = identity["stress_verified"]
    issues = identity["stress_issues"].split("|") if identity["stress_issues"] else []
    require(verified in ("true", "false") and (verified == "true") == (not issues) and
            set(issues) <= ISSUES and len(issues) == len(set(issues)),
            "missing or contradictory stress evidence")
    require("modeSensitive" not in issues or modes[0] is not None, "mode sensitivity without reduced basis")
    require(("modeNotCompared" in issues) == (modes[0] is None), "inconsistent modal stress comparison")
    if timeline is not None:
        identity["timeline"] = timeline_check(timeline, identity, support_times, device_times, dt, mass, record)
    elif dt is not None:
        # Validate cited midpoints directly when no full timeline was supplied.
        for times in (support_times, device_times):
            for t in times:
                i = math.floor(t/dt)
                a, b = i*dt, (i+1)*dt
                midpoint = (a+b)/2 if times is support_times else a+(b-a)/2
                require(i < record["resolved"]["steps"] and t == midpoint, "load outside resolved midpoints")
    # Downstream JSON readers must never treat the non-empty string "false" as true.
    identity["stress_verified"] = verified == "true"
    identity["event_edge_id"] = int(identity["event_edge_id"])
    identity["network_peak_stress_ratio"] = number(identity["network_peak_stress_ratio"])
    over = identity["network_peak_stress_ratio"] > 1
    review = not identity["stress_verified"] or over or any(s != "withinThreshold" for s in checks.values())
    if expected_run is not None:
        flags = match_record(record, identity, counts, families, modes, checks)
        identity["expected_run_matched"] = True
        identity["hydraulics"] = flags
        review |= not flags["pass"] or bool(flags["warnings"] or flags["violations"] or flags["column_separation"])
    if "supports" in families:
        digest = record.get("support_differences_sha256") if record is not None else None
        if digest is not None:
            require(support_digest(families["supports"]) == digest, "support differences digest mismatch")
        identity["support_differences_check"] = "matched" if digest is not None else "unknown"
        review |= digest is None
    else:
        identity["support_differences_check"] = "noRows"
    evidence, modal_review = modal_evidence(record, mass)
    review |= modal_review
    return {**identity, **evidence, "over_limit": over, "comparisons": checks, "review_required": review,
            "scope": "Export consistency only. No load transfer or capacity approval."}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("files", nargs="+", type=argparse.FileType("r", encoding="utf-8-sig"))
    parser.add_argument("--timeline", type=argparse.FileType("r", encoding="utf-8-sig"), action="append",
                        help="cross-check a structural timeline from the same run")
    parser.add_argument("--expect-run", type=argparse.FileType("r", encoding="utf-8-sig"), action="append",
                        help="check CSVs against a run JSON. Missing modal mass or diagnostics require review")
    try:
        args = parser.parse_args()
        if args.timeline and len(args.timeline) > 1:
            parser.error("supply only one structural timeline")
        if args.expect_run and len(args.expect_run) > 1:
            parser.error("supply only one expected run")
        result = inspect(args.files, args.timeline[0] if args.timeline else None,
                         args.expect_run[0] if args.expect_run else None)
    except (KeyError, ValueError, TypeError, csv.Error, OSError, OverflowError, RecursionError) as error:
        print(f"Invalid load export: {error}", file=sys.stderr)
        sys.exit(2)
    print(json.dumps(result, indent=2))
    sys.exit(int(result["review_required"]))
