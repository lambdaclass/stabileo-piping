import type { BranchType, PipeJointType, PipingEdge, PipingNetwork } from "./types.ts";
import { checkWall, wallCells, wallColumns, type WallRule, type WallResult } from "./class-wall.ts";
import { textCell, type MetalArea } from "./revision-quantities.ts";

/**
 * Project piping classes and the check of numbered lines against them.
 *
 * Every limit is typed or imported by the user. Nothing here supplies a
 * default, reads a code table or interpolates. An absent field means that the
 * class says nothing, and the check reports that instead of a pass.
 */
export interface ClassSize extends Partial<WallRule> {
  dnMin: number;
  dnMax: number;
  schedules: string[];
  /** Material name as shown in the model, for example "ASTM A106 Gr. B". */
  material: string;
}
/** Applies up to its temperature. The next row takes over above it. */
export interface ClassLimit {
  maxTemperatureC: number;
  maxPressureBarG: number;
}
/** A design case typed by the user. Pressure and temperature act together. */
export interface DesignScenario {
  name: string;
  /** Exact line number. The scenario covers the runs of this line in this class. */
  line: string;
  /** Document behind the pressure and temperature. */
  source: string;
  pressureBarG: number;
  temperatureC: number;
}
export interface PipingClassRule {
  name: string;
  revision: string;
  /** Document and clause behind the size and fitting rules. */
  source: string;
  sizes: ClassSize[];
  /** Bend radius as a multiple of nominal pipe size (NPS), as in a 1.5D elbow. */
  minBendRadiusNps?: number;
  miters?: "allowed" | "prohibited";
  /** Absent: not defined. Empty: none allowed. */
  branches?: BranchType[];
  joints?: PipeJointType[];
  limitSource: string;
  minTemperatureC?: number;
  limits: ClassLimit[];
  /** Absent when none is entered, so earlier files keep their exact form. */
  designScenarios?: DesignScenario[];
}

export const branchNames: Record<BranchType, string> = {
  weldingTee: "Welding tee",
  reinforcedTee: "Reinforced fabricated tee",
  fabricatedTee: "Unreinforced fabricated tee",
  extrudedOutlet: "Extruded outlet",
  contourInsert: "Welded-in contour insert",
  weldedOnFitting: "Branch welded-on fitting",
};
export const jointNames: Record<PipeJointType, string> = {
  doubleWeldedSlipOnFlange: "Double-welded slip-on flange",
  lapJointFlange: "Lap joint flange",
  threaded: "Threaded joint",
};

const FORMAT = "stabileo-piping-classes";

function line(value: unknown, name: string, max: number) {
  if (typeof value !== "string" || /[\u0000-\u001f\u007f]/.test(value) || value.trim().length > max)
    throw Error(name + " must be a single line of up to " + max + " characters.");
  return value.trim();
}
function finite(value: unknown, name: string, min: number, max: number) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max)
    throw Error(name + " must be a number from " + min + " to " + max + ".");
  return value;
}
function rows(value: unknown, name: string): unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 200) throw Error(name + " must be a list of up to 200 rows.");
  return value;
}
function kinds<T extends string>(value: unknown, names: Record<T, string>, name: string): T[] | undefined {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.some((k) => typeof k !== "string" || !Object.hasOwn(names, k)))
    throw Error(name + " contains an unknown type.");
  return [...new Set(value as T[])];
}

/** Validates saved, imported or edited rules and returns clean copies. */
export function pipingClassRules(value: unknown): PipingClassRule[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 200)
    throw Error("Piping classes must be a list of up to 200 classes.");
  const seen = new Set<string>();
  return value.map((item, i) => {
    const r = (item ?? {}) as Partial<PipingClassRule>;
    const name = line(r.name, "Class " + (i + 1) + " name", 64);
    if (!name) throw Error("Enter a name for class " + (i + 1) + ".");
    if (seen.has(name)) throw Error("Class " + name + " is defined twice.");
    seen.add(name);
    const rule: PipingClassRule = {
      name,
      revision: line(r.revision ?? "", name + " revision", 64),
      source: line(r.source ?? "", name + " source", 200),
      sizes: rows(r.sizes, name + " sizes").map((raw, j) => {
        const s = (raw ?? {}) as Partial<ClassSize>,
          at = name + " size row " + (j + 1);
        const dnMin = finite(s.dnMin, at + " DN from", 1, 5000),
          dnMax = finite(s.dnMax, at + " DN to", 1, 5000);
        if (dnMin > dnMax) throw Error(at + ": DN from exceeds DN to.");
        if (!Array.isArray(s.schedules)) throw Error(at + " needs a schedule.");
        const schedules = [...new Set(s.schedules.map((x) => line(x, at + " schedule", 32)).filter(Boolean))];
        if (!schedules.length) throw Error(at + " needs a schedule.");
        const material = line(s.material ?? "", at + " material", 100);
        if (!material) throw Error(at + " needs a material.");
        const size: ClassSize = { dnMin, dnMax, schedules, material };
        if (
          s.minRemainingWallMm !== undefined ||
          s.millTolerancePct !== undefined ||
          s.minCorrosionMm !== undefined
        ) {
          size.minRemainingWallMm = finite(s.minRemainingWallMm, at + " minimum remaining wall (mm)", 0, 5000);
          if (!size.minRemainingWallMm) throw Error(at + " needs a positive minimum remaining wall.");
          size.millTolerancePct = finite(s.millTolerancePct, at + " mill tolerance (%)", 0, 100);
          if (size.millTolerancePct === 100) throw Error(at + " needs a mill tolerance below 100%.");
          size.minCorrosionMm = finite(s.minCorrosionMm, at + " minimum corrosion allowance (mm)", 0, 5000);
        }
        return size;
      }),
      limitSource: line(r.limitSource ?? "", name + " limit source", 200),
      limits: rows(r.limits, name + " limits")
        .map((raw, j) => {
          const l = (raw ?? {}) as Partial<ClassLimit>,
            at = name + " limit row " + (j + 1);
          return {
            maxTemperatureC: finite(l.maxTemperatureC, at + " temperature", -273.15, 2000),
            maxPressureBarG: finite(l.maxPressureBarG, at + " pressure", 0, 100000),
          };
        })
        .sort((a, b) => a.maxTemperatureC - b.maxTemperatureC),
    };
    // An overlapping schedule row must never bypass or silently replace a wall rule.
    for (const [index, size] of rule.sizes.entries()) {
      if (size.minRemainingWallMm === undefined) continue;
      const matches = new Set(size.schedules.map((s) => s.toUpperCase()));
      const conflict = rule.sizes.findIndex(
        (other) =>
          other !== size &&
          other.material === size.material &&
          other.dnMin <= size.dnMax &&
          other.dnMax >= size.dnMin &&
          other.schedules.some((s) => matches.has(s.toUpperCase())) &&
          (other.minRemainingWallMm !== size.minRemainingWallMm ||
            other.minCorrosionMm !== size.minCorrosionMm ||
            other.millTolerancePct !== size.millTolerancePct),
      );
      if (conflict >= 0)
        throw Error(
          name + " has overlapping wall rules on size rows " + (index + 1) + " and " + (conflict + 1) + ".",
        );
    }
    if (rule.limits.some((l, j) => j && l.maxTemperatureC === rule.limits[j - 1].maxTemperatureC))
      throw Error(name + " repeats a limit temperature.");
    if (r.minBendRadiusNps !== undefined)
      rule.minBendRadiusNps = finite(r.minBendRadiusNps, name + " minimum bend radius", 0.1, 100);
    if (r.miters !== undefined) {
      if (r.miters !== "allowed" && r.miters !== "prohibited") throw Error(name + " miter rule is unknown.");
      rule.miters = r.miters;
    }
    const branches = kinds(r.branches, branchNames, name + " branches"),
      joints = kinds(r.joints, jointNames, name + " joints");
    if (branches) rule.branches = branches;
    if (joints) rule.joints = joints;
    if (r.minTemperatureC !== undefined) {
      rule.minTemperatureC = finite(r.minTemperatureC, name + " minimum temperature", -273.15, 2000);
      if (rule.limits.length && rule.minTemperatureC > rule.limits.at(-1)!.maxTemperatureC)
        throw Error(name + " minimum temperature exceeds its last limit row.");
    }
    const scenarios = rows(r.designScenarios, name + " design scenarios").map((raw, j) => {
      const s = (raw ?? {}) as Partial<DesignScenario>,
        at = name + " design scenario " + (j + 1);
      const scenario = {
        name: line(s.name ?? "", at + " name", 64),
        line: line(s.line ?? "", at + " line number", 64),
        source: line(s.source ?? "", at + " source", 200),
        pressureBarG: finite(s.pressureBarG, at + " pressure", -1.01325, 100000),
        temperatureC: finite(s.temperatureC, at + " temperature", -273.15, 2000),
      };
      if (!scenario.name) throw Error(at + " needs a name.");
      if (!scenario.line) throw Error(at + " needs a line number.");
      return scenario;
    });
    if (new Set(scenarios.map((s) => JSON.stringify([s.line, s.name]))).size !== scenarios.length)
      throw Error(name + " repeats a design scenario name on one line.");
    if (scenarios.length) rule.designScenarios = scenarios;
    return rule;
  });
}

export function pipingClassesJson(rules: PipingClassRule[]) {
  const classes = pipingClassRules(rules);
  const version = classes.some((c) => c.sizes.some((s) => s.minRemainingWallMm !== undefined)) ? 2 : 1;
  return JSON.stringify({ format: FORMAT, version, classes }, null, 2) + "\n";
}
export function parsePipingClasses(text: string): PipingClassRule[] {
  const file = JSON.parse(text) as { format?: unknown; version?: unknown; classes?: unknown } | null;
  if (file?.format !== FORMAT || (file.version !== 1 && file.version !== 2) || !Array.isArray(file.classes))
    throw Error("Not a piping class file (format " + FORMAT + ", version 1 or 2).");
  return pipingClassRules(file.classes);
}

/** Worst first. A run takes the first status that any of its checks has. */
export const statuses = ["deviation", "missing", "undefined", "unassigned", "within"] as const;
export type ClassStatus = (typeof statuses)[number];
export const statusNames: Record<ClassStatus, string> = {
  deviation: "Deviation",
  missing: "Missing data",
  undefined: "Rule not defined",
  unassigned: "No line number",
  within: "Within rules",
};
export type CheckArea = "Class" | "Size" | "Fittings" | "Limits";
export interface ClassFinding {
  area: CheckArea;
  status: ClassStatus;
  text: string;
}
export interface DesignFinding {
  /** Absent when the finding is about the lack of a scenario. */
  scenario?: string;
  status: ClassStatus;
  text: string;
}
export interface DesignResult {
  status: ClassStatus;
  /** Scenarios entered for this run's line. */
  scenarios: number;
  findings: DesignFinding[];
}
export interface ClassRow {
  id: number;
  tag: string;
  kind: "Pipe" | "Pump" | "Valve" | "Rigid link" | "Inline";
  line: string;
  service: string;
  pipingClass: string;
  rule?: PipingClassRule;
  dn: number;
  schedule: string;
  material: string;
  wall?: WallResult;
  /** Class rules and operating conditions only. It never includes `design`. */
  status: ClassStatus;
  findings: ClassFinding[];
  /** Absent when the class has no design scenarios. Absence is not a pass. */
  design?: DesignResult;
}

// NPS in millimetres. The designation, not DN: a DN80 1.5D elbow is 114.3 mm.
const SMALL_NPS: Record<number, number> = {
  15: 0.5,
  20: 0.75,
  25: 1,
  32: 1.25,
  40: 1.5,
  50: 2,
  65: 2.5,
  80: 3,
  90: 3.5,
};
export function npsMm(dn: number): number | undefined {
  const inches = SMALL_NPS[dn] ?? (dn >= 100 && dn <= 1200 && dn % 25 === 0 ? dn / 25 : undefined);
  return inches === undefined ? undefined : inches * 25.4;
}
/** Catalogues round radii to whole millimetres. */
const RADIUS_ROUNDING_MM = 0.5;
const short = (n: number) => String(+n.toFixed(3));

export function limitAt(rule: PipingClassRule, temperatureC: number) {
  return rule.limits.find((l) => temperatureC <= l.maxTemperatureC);
}

/** Scenarios whose line has no run in the class that defines them. */
export function unmatchedScenarios(net: PipingNetwork, rules: PipingClassRule[]) {
  const key = (pipingClass: string, number: string) => JSON.stringify([pipingClass, number]);
  const present = new Set(net.edges.map((e) => e.lineSpec && key(e.lineSpec.pipingClass, e.lineSpec.number)));
  return rules.flatMap((r) =>
    (r.designScenarios ?? [])
      .filter((s) => !present.has(key(r.name, s.line)))
      .map((s) => ({ pipingClass: r.name, line: s.line, scenario: s.name })),
  );
}

function designResult(
  rule: PipingClassRule,
  number: string,
  kind: ClassRow["kind"],
  unmatched: ReturnType<typeof unmatchedScenarios>,
): DesignResult {
  const findings: DesignFinding[] = [];
  const own = rule.designScenarios!.filter((s) => s.line === number);
  if (!own.length)
    findings.push({ status: "missing", text: "No design scenario entered for line " + (number || "(blank)") });
  else {
    if (kind !== "Pipe")
      findings.push({ status: "missing", text: kind + " rating is not in the model. Check its datasheet" });
    if (rule.limits.length && !rule.limitSource)
      findings.push({ status: "missing", text: "Class " + rule.name + " limit source not recorded" });
    if (rule.limits.length && rule.minTemperatureC === undefined)
      findings.push({ status: "undefined", text: "Minimum temperature is not defined" });
  }
  for (const s of own) {
    const add = (status: ClassStatus, text: string) => {
      findings.push({ scenario: s.name, status, text: s.name + ": " + text });
    };
    if (!s.source) add("missing", "scenario source not recorded");
    const entered = short(s.pressureBarG) + " bar(g) at " + short(s.temperatureC) + " °C",
      top = rule.limits.at(-1)?.maxTemperatureC,
      limit = limitAt(rule, s.temperatureC);
    if (top === undefined)
      add("undefined", entered + ". Class " + rule.name + " has no pressure and temperature limits");
    else if (rule.minTemperatureC !== undefined && s.temperatureC < rule.minTemperatureC)
      add("deviation", entered + " is below the minimum " + rule.minTemperatureC + " °C");
    else if (!limit) add("deviation", entered + " is above the last limit temperature " + top + " °C");
    else if (s.pressureBarG < 0)
      add("undefined", entered + " is below atmospheric. Classes do not define vacuum limits");
    else
      add(
        s.pressureBarG > limit.maxPressureBarG + 1e-9 ? "deviation" : "within",
        entered + ", limit " + limit.maxPressureBarG + " bar(g) up to " + limit.maxTemperatureC + " °C",
      );
  }
  for (const u of unmatched)
    if (u.pipingClass === rule.name)
      findings.push({
        scenario: u.scenario,
        status: "missing",
        text: u.scenario + ": line " + u.line + " has no run in class " + rule.name + ", so it is not checked",
      });
  return {
    status: statuses.find((s) => findings.some((f) => f.status === s))!,
    scenarios: own.length,
    findings,
  };
}

/**
 * `nodePressuresPa` holds solved gauge pressures by node ID. Without them a
 * network with a pump cannot pass: its recorded condition misses the pump head.
 */
export function checkPipingClasses(
  net: PipingNetwork,
  rules: PipingClassRule[],
  nodePressuresPa?: ReadonlyMap<number, number>,
  area?: MetalArea,
): ClassRow[] {
  const byName = new Map(rules.map((r) => [r.name, r]));
  const nodes = new Map(net.nodes.map((n) => [n.id, n]));
  const data = net.stressData,
    incident = new Map<number, PipingEdge[]>();
  for (const e of net.edges)
    for (const id of new Set([e.from, e.to])) {
      const list = incident.get(id);
      if (list) list.push(e);
      else incident.set(id, [e]);
    }
  const unmatched = unmatchedScenarios(net, rules);
  const pumped = net.edges.some((e) => e.kind.kind === "pump");
  const kindOf = (e: PipingEdge): ClassRow["kind"] =>
    e.kind.kind === "pump"
      ? "Pump"
      : e.kind.kind === "valve"
        ? "Valve"
        : data?.sections?.[e.id]?.rigidMassKg != null
          ? "Rigid link"
          : data?.inlineComponents?.[e.id]
            ? "Inline"
            : "Pipe";
  const radiusM = (e: PipingEdge) =>
    data?.sections?.[e.id]?.bendArc?.radiusM ?? (e.kind.kind === "pipe" ? e.kind.bendRadiusM : undefined) ?? 0;
  const outward = (e: PipingEdge, id: number) => {
    const a = nodes.get(id)?.position,
      b = nodes.get(e.from === id ? e.to : e.from)?.position;
    const v = a && b && a.map((x, i) => b[i] - x),
      l = v ? Math.hypot(...v) : 0;
    return l > 1e-6 ? v!.map((x) => x / l) : undefined;
  };
  // A corner between two pipes with no bend on either side.
  const bareCorner = (id: number) => {
    const list = incident.get(id)!;
    if (
      list.length !== 2 ||
      list.some((e) => kindOf(e) !== "Pipe" || data?.sections?.[e.id]?.bendArc || (e.to === id && radiusM(e) > 0))
    )
      return false;
    const [a, b] = list.map((e) => outward(e, id));
    return !!a && !!b && a.reduce((s, x, i) => s + x * b[i], 0) > -Math.cos(Math.PI / 180);
  };

  return net.edges.map((e) => {
    const spec = e.lineSpec,
      kind = kindOf(e),
      known = Object.hasOwn(net.materials, e.material);
    const material = known ? net.materials[e.material].name : e.material;
    const rule = spec ? byName.get(spec.pipingClass) : undefined;
    const findings: ClassFinding[] = [];
    let wall: WallResult | undefined;
    const add = (area: CheckArea, status: ClassStatus, text: string) => {
      findings.push({ area, status, text });
    };
    if (!spec) add("Class", "unassigned", "Assign a line number to check this run");
    else if (!spec.pipingClass) add("Class", "missing", "Line " + spec.number + " has no piping class");
    else if (!rule) add("Class", "undefined", "Class " + spec.pipingClass + " has no rules in this project");
    else {
      if (!rule.source) add("Class", "missing", "Class " + rule.name + " rule source not recorded");
      size(rule);
      fittings(rule);
      limits(rule);
    }
    const status = statuses.find((s) => findings.some((f) => f.status === s))!;
    return {
      id: e.id,
      tag: e.name ?? "",
      kind,
      line: spec?.number ?? "",
      service: spec?.service ?? "",
      pipingClass: spec?.pipingClass ?? "",
      rule,
      dn: e.kind.dn,
      schedule: e.kind.schedule,
      material,
      status,
      findings,
      ...(wall ? { wall } : {}),
      ...(rule?.designScenarios?.length ? { design: designResult(rule, spec!.number, kind, unmatched) } : {}),
    };

    function size(rule: PipingClassRule) {
      if (kind !== "Pipe")
        return add("Size", "missing", kind + " rating and body material are not in the model. Check its datasheet");
      if (!rule.sizes.length) return add("Size", "undefined", "Class " + rule.name + " lists no sizes");
      if (!known) return add("Size", "missing", "Material " + e.material + " is not defined");
      const { dn, schedule } = e.kind,
        label = "DN" + dn + " Sch " + schedule + " " + material;
      const bySize = rule.sizes.filter((s) => dn >= s.dnMin && dn <= s.dnMax);
      const byWall = bySize.filter((s) => s.schedules.some((x) => x.toUpperCase() === schedule.toUpperCase()));
      if (!bySize.length) return add("Size", "deviation", "DN" + dn + " is outside the class sizes");
      if (!byWall.length)
        add(
          "Size",
          "deviation",
          "Sch " +
            schedule +
            " is not listed for DN" +
            dn +
            ". Class lists " +
            [...new Set(bySize.flatMap((s) => s.schedules))].join(", "),
        );
      else if (!byWall.some((s) => s.material === material))
        add(
          "Size",
          "deviation",
          material +
            " is not listed for DN" +
            dn +
            " Sch " +
            schedule +
            ". Class lists " +
            [...new Set(byWall.map((s) => s.material))].join(", "),
        );
      const match = byWall.find((s) => s.material === material);
      if (
        match?.minRemainingWallMm !== undefined &&
        match.millTolerancePct !== undefined &&
        match.minCorrosionMm !== undefined
      ) {
        wall = checkWall(
          net,
          e,
          {
            minRemainingWallMm: match.minRemainingWallMm,
            millTolerancePct: match.millTolerancePct,
            minCorrosionMm: match.minCorrosionMm,
          },
          rule.source,
          area,
        );
        add("Size", wall.status, wall.text);
      }
      const section = data?.sections?.[e.id];
      if (section)
        add(
          "Size",
          "missing",
          "Recorded section " +
            short(section.odM * 1000) +
            " × " +
            short(section.wallM * 1000) +
            " mm is used instead of the schedule. Confirm its schedule",
        );
      else if (byWall.some((s) => s.material === material)) add("Size", "within", label);
    }

    function fittings(rule: PipingClassRule) {
      const before = findings.length;
      const radius = radiusM(e),
        miter = data?.miterBends?.[e.id];
      if (kind === "Pipe" && radius > 0) {
        const nps = npsMm(e.kind.dn),
          at = "Bend R " + short(radius * 1000) + " mm";
        if (rule.minBendRadiusNps === undefined)
          add("Fittings", "undefined", "Minimum bend radius is not defined. " + at);
        else if (nps === undefined)
          add("Fittings", "missing", "No NPS designation for DN" + e.kind.dn + " to check the bend radius");
        else {
          const least = rule.minBendRadiusNps * nps,
            text = at + ", minimum " + short(least) + " mm (" + rule.minBendRadiusNps + "D)";
          add("Fittings", radius * 1000 < least - RADIUS_ROUNDING_MM ? "deviation" : "within", text);
        }
      }
      if (miter)
        add(
          "Fittings",
          rule.miters === undefined ? "undefined" : rule.miters === "allowed" ? "within" : "deviation",
          "Miter bend, " +
            miter.joints +
            (miter.joints === 1 ? " joint" : " joints") +
            (rule.miters ? " · " + rule.miters : " · rule not defined"),
        );
      for (const id of new Set([e.from, e.to])) {
        if (bareCorner(id)) add("Fittings", "missing", "Corner at N" + id + " has no recorded bend");
        if (incident.get(id)!.length > 2) typed(id, data?.branches?.[id], branchNames, rule.branches, "Branch");
        const joint = data?.joints?.[id];
        if (joint) typed(id, joint, jointNames, rule.joints, "Joint");
      }
      if (findings.length === before) add("Fittings", "within", "No bend, branch or special joint recorded");
    }
    function typed<T extends string>(
      id: number,
      type: T | undefined,
      names: Record<T, string>,
      allowed: T[] | undefined,
      what: string,
    ) {
      if (!type) return add("Fittings", "missing", what + " type at N" + id + " not recorded");
      add(
        "Fittings",
        !allowed ? "undefined" : allowed.includes(type) ? "within" : "deviation",
        names[type] +
          " at N" +
          id +
          (!allowed
            ? " · " + what.toLowerCase() + " types not defined"
            : allowed.includes(type)
              ? ""
              : " is not allowed"),
      );
    }

    function limits(rule: PipingClassRule) {
      if (!rule.limits.length)
        return add("Limits", "undefined", "Class " + rule.name + " has no pressure and temperature limits");
      if (!rule.limitSource) add("Limits", "missing", "Class " + rule.name + " limit source not recorded");
      if (rule.minTemperatureC === undefined) add("Limits", "undefined", "Minimum temperature is not defined");
      const top = rule.limits.at(-1)!.maxTemperatureC;
      const temperature = (t: number, name: string) => {
        if (!Number.isFinite(t)) add("Limits", "missing", name + " temperature not recorded");
        else if (rule.minTemperatureC !== undefined && t < rule.minTemperatureC)
          add("Limits", "deviation", name + " " + short(t) + " °C is below " + rule.minTemperatureC + " °C");
        else if (t > top) add("Limits", "deviation", name + " " + short(t) + " °C is above " + top + " °C");
        else return limitAt(rule, t);
      };
      const pressure = (pa: number | undefined, limit: ClassLimit, name: string) => {
        if (pa === undefined || !Number.isFinite(pa))
          return add("Limits", "missing", name + " pressure not recorded");
        const bar = pa / 1e5,
          text =
            name +
            " " +
            short(bar) +
            " bar(g), limit " +
            limit.maxPressureBarG +
            " bar(g) up to " +
            limit.maxTemperatureC +
            " °C";
        if (bar < 0)
          return add(
            "Limits",
            "undefined",
            name + " " + short(bar) + " bar(g) is below atmospheric. Classes do not define vacuum limits",
          );
        add("Limits", bar > limit.maxPressureBarG + 1e-9 ? "deviation" : "within", text);
      };
      if (!net.conditions.length) add("Limits", "missing", "No operating conditions recorded");
      const solved = (t: number, limit: ClassLimit) => {
        if (nodePressuresPa)
          for (const id of new Set([e.from, e.to]))
            pressure(nodePressuresPa.get(id), limit, "Solved N" + id + " at " + short(t) + " °C,");
      };
      const cases = net.conditions.map((c) => {
        const local = data?.cases?.[c.id]?.edges?.[e.id];
        return { name: local ? c.id + " E" + e.id : c.name || c.id, values: local ?? c };
      });
      for (const { name, values } of cases) {
        const limit = temperature(values.temperatureC, name);
        if (!limit) continue;
        pressure(values.pressurePa, limit, name);
        solved(values.temperatureC, limit);
      }
      if (pumped && !nodePressuresPa)
        add(
          "Limits",
          "missing",
          "The network has a pump. Solved pressures were not available, so its head is not checked",
        );
      if (e.hydraulicData?.temperatureC !== undefined) {
        const t = e.hydraulicData.temperatureC,
          limit = temperature(t, "Run fluid");
        if (limit) {
          for (const { name, values } of cases)
            pressure(values.pressurePa, limit, name + " at run fluid " + short(t) + " °C,");
          solved(t, limit);
        }
      }
      if (e.hydraulicData?.pressureAbsPa !== undefined)
        add(
          "Limits",
          "missing",
          "Run pressure " +
            short(e.hydraulicData.pressureAbsPa / 1e5) +
            " bar(a) is absolute and is not compared with gauge limits",
        );
    }
  });
}

/** Status of one area, or undefined when the run was not checked for it. */
export function areaStatus(row: ClassRow, area: CheckArea): ClassStatus | undefined {
  return statuses.find((s) => row.findings.some((f) => f.area === area && f.status === s));
}

export const classColumns = [
  "Line number",
  "Service",
  "Piping class",
  "Class revision",
  "Rule source",
  "Limit source",
  "Run",
  "Tag",
  "Type",
  "DN",
  "Schedule",
  "Material",
  "Result",
  "Size",
  "Fittings",
  "Limits",
  "Findings",
  "Network",
  "Network SHA-256",
];
/** Appended after `classColumns` when a checked class has design scenarios. */
export const designColumns = ["Design scenarios entered", "Design result", "Design findings", "Design sources"];
const text = (value: string) => textCell(/^\s*[＝＋－＠]/.test(value) ? "'" + value : value);

/** One row per run. The file includes unassigned runs and equipment. */
export function pipingClassCsv(rows: ClassRow[], network: string, networkSha256: string) {
  const area = (r: ClassRow, a: CheckArea) => {
    const s = areaStatus(r, a);
    return s ? statusNames[s] : "Not checked";
  };
  const withWall = rows.some((r) => r.wall);
  const withDesign = rows.some((r) => r.design);
  const design = ({ design: d, rule, line: number }: ClassRow) =>
    !withDesign
      ? []
      : !d
        ? ["0", "Not checked", "No design scenarios entered for this class", ""]
        : [
            String(d.scenarios),
            statusNames[d.status],
            text(d.findings.map((f) => statusNames[f.status] + ": " + f.text).join("; ")),
            text(
              rule!
                .designScenarios!.filter((s) => s.line === number)
                .map((s) => s.name + ": " + (s.source || "not recorded"))
                .join("; "),
            ),
          ];
  return (
    [
      [...classColumns, ...(withWall ? wallColumns : []), ...(withDesign ? designColumns : [])].join(","),
      ...rows.map((r) =>
        [
          text(r.line),
          text(r.service),
          text(r.pipingClass),
          text(r.rule?.revision ?? ""),
          text(r.rule?.source ?? ""),
          text(r.rule?.limitSource ?? ""),
          "E" + r.id,
          text(r.tag),
          r.kind,
          r.dn,
          text(r.schedule),
          text(r.material),
          statusNames[r.status],
          area(r, "Size"),
          area(r, "Fittings"),
          area(r, "Limits"),
          text(r.findings.map((f) => statusNames[f.status] + ": " + f.text).join("; ")),
          text(network),
          text(networkSha256),
          ...(withWall ? wallCells(r.wall) : []),
          ...design(r),
        ].join(","),
      ),
    ].join("\r\n") + "\r\n"
  );
}
