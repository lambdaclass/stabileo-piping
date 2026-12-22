import type { ClassFinding, ClassLimit, ClassStatus, PipingClassRule } from "./piping-class.ts";
import type { PipingEdge, PipingNetwork } from "./types.ts";

/**
 * Datasheet records for in-line valves and flanges.
 *
 * Every rating, material and limit is typed by the user from a named document.
 * Nothing here knows what a rating class permits, and no value is derived from one.
 */
export const componentNames = { valve: "Valve", flange: "Flange" } as const;
export type ComponentType = keyof typeof componentNames;

/** A rating and body material that the project class accepts over a DN range. */
export interface ComponentRule {
  type: ComponentType;
  dnMin: number;
  dnMax: number;
  /** As written in the datasheets, for example "Class 150". Compared as text. */
  ratingClass: string;
  material: string;
}
/** The run as it was when the datasheet was recorded or last confirmed. */
export interface ComponentIdentity {
  run: number;
  type: ComponentType;
  tag: string;
  line: string;
  dn: number;
  schedule: string;
  /** Name of the run material in the model, not the datasheet body material. */
  modelMaterial: string;
  /** Valve control type, or blank for a plain valve or flange. */
  control: string;
  from: number;
  to: number;
}
export interface ComponentDatasheet {
  identity: ComponentIdentity;
  /** Document, revision and page. */
  source: string;
  ratingClass: string;
  material: string;
  /** Size printed on the datasheet. Never copied from the model. */
  dn?: number;
  minTemperatureC?: number;
  /** Each row applies up to its temperature, as in the class limits. */
  limits: ClassLimit[];
}
export interface ComponentResult {
  type: ComponentType;
  /** Datasheet checks under operating conditions only. */
  status: ClassStatus;
  /** Datasheet checks of the design scenarios. Absent when the class has none. */
  designStatus?: ClassStatus;
  /** Present for a stale record too. Read `changes` before using its values. */
  sheet?: ComponentDatasheet;
  /** What changed on the run since the record. Its values are then not compared. */
  changes: string[];
  findings: ClassFinding[];
}

export function singleLine(value: unknown, name: string, max: number) {
  if (typeof value !== "string" || /[\u0000-\u001f\u007f]/.test(value) || value.trim().length > max)
    throw Error(name + " must be a single line of up to " + max + " characters.");
  return value.trim();
}
export function finiteNumber(value: unknown, name: string, min: number, max: number) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max)
    throw Error(name + " must be a number from " + min + " to " + max + ".");
  return value;
}
export function listRows(value: unknown, name: string, max = 200): unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max) throw Error(name + " must be a list of up to " + max + " rows.");
  return value;
}
/** Sorted by temperature, with each temperature once. */
export function limitRows(value: unknown, name: string): ClassLimit[] {
  const limits = listRows(value, name + " limits")
    .map((raw, j) => {
      const l = (raw ?? {}) as Partial<ClassLimit>,
        at = name + " limit row " + (j + 1);
      return {
        maxTemperatureC: finiteNumber(l.maxTemperatureC, at + " temperature", -273.15, 2000),
        maxPressureBarG: finiteNumber(l.maxPressureBarG, at + " pressure", 0, 100000),
      };
    })
    .sort((a, b) => a.maxTemperatureC - b.maxTemperatureC);
  if (limits.some((l, j) => j && l.maxTemperatureC === limits[j - 1].maxTemperatureC))
    throw Error(name + " repeats a limit temperature.");
  return limits;
}
function componentKind(value: unknown, name: string): ComponentType {
  if (typeof value !== "string" || !Object.hasOwn(componentNames, value))
    throw Error(name + " must be a valve or a flange.");
  return value as ComponentType;
}
function whole(value: unknown, name: string) {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw Error(name + " must be a whole number.");
  return value as number;
}

export function componentRules(value: unknown, name: string): ComponentRule[] {
  return listRows(value, name + " accepted components").map((raw, j) => {
    const r = (raw ?? {}) as Partial<ComponentRule>,
      at = name + " accepted component row " + (j + 1);
    const rule = {
      type: componentKind(r.type, at + " type"),
      dnMin: finiteNumber(r.dnMin, at + " DN from", 1, 5000),
      dnMax: finiteNumber(r.dnMax, at + " DN to", 1, 5000),
      ratingClass: singleLine(r.ratingClass ?? "", at + " rating class", 64),
      material: singleLine(r.material ?? "", at + " body material", 100),
    };
    if (rule.dnMin > rule.dnMax) throw Error(at + ": DN from exceeds DN to.");
    if (!rule.ratingClass) throw Error(at + " needs a rating class.");
    if (!rule.material) throw Error(at + " needs a body material.");
    return rule;
  });
}

/** Blank evidence is kept, so a record can be saved incomplete. It then cannot pass. */
export function componentDatasheets(value: unknown, name: string): ComponentDatasheet[] {
  const seen = new Set<number>();
  return listRows(value, name + " datasheets", 10000).map((raw, j) => {
    const s = (raw ?? {}) as Partial<ComponentDatasheet>,
      i = (s.identity ?? {}) as Partial<ComponentIdentity>;
    const run = whole(i.run, name + " datasheet " + (j + 1) + " run"),
      at = name + " datasheet E" + run;
    if (seen.has(run)) throw Error(name + " has two datasheets for E" + run + ".");
    seen.add(run);
    const sheet: ComponentDatasheet = {
      identity: {
        run,
        type: componentKind(i.type, at + " type"),
        tag: singleLine(i.tag ?? "", at + " run tag", 500),
        line: singleLine(i.line ?? "", at + " line number", 64),
        dn: finiteNumber(i.dn, at + " run DN", 0, 5000),
        schedule: singleLine(i.schedule ?? "", at + " run schedule", 100),
        modelMaterial: singleLine(i.modelMaterial ?? "", at + " run material", 500),
        control: singleLine(i.control ?? "", at + " valve control", 64),
        from: whole(i.from, at + " start node"),
        to: whole(i.to, at + " end node"),
      },
      source: singleLine(s.source ?? "", at + " source", 200),
      ratingClass: singleLine(s.ratingClass ?? "", at + " rating class", 64),
      material: singleLine(s.material ?? "", at + " body material", 100),
      limits: limitRows(s.limits, at),
    };
    if (s.dn !== undefined) sheet.dn = finiteNumber(s.dn, at + " DN", 1, 5000);
    if (s.minTemperatureC !== undefined) {
      sheet.minTemperatureC = finiteNumber(s.minTemperatureC, at + " lowest temperature", -273.15, 2000);
      if (sheet.limits.length && sheet.minTemperatureC > sheet.limits.at(-1)!.maxTemperatureC)
        throw Error(at + " lowest temperature exceeds its last limit row.");
    }
    return sheet;
  });
}

export function componentType(net: PipingNetwork, e: PipingEdge): ComponentType | undefined {
  if (e.kind.kind === "valve") return "valve";
  if (e.kind.kind === "pipe" && net.stressData?.inlineComponents?.[e.id]?.kind === "flange") return "flange";
}
const clean = (value: string) => value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();

/** Identity of a valve or flange run, or undefined for any other run. */
export function componentIdentity(net: PipingNetwork, e: PipingEdge): ComponentIdentity | undefined {
  const type = componentType(net, e);
  if (!type) return;
  return {
    run: e.id,
    type,
    tag: clean(e.name ?? ""),
    line: clean(e.lineSpec?.number ?? ""),
    dn: e.kind.dn,
    schedule: clean(e.kind.schedule),
    modelMaterial: clean(Object.hasOwn(net.materials, e.material) ? net.materials[e.material].name : e.material),
    control: e.kind.kind === "valve" ? (e.kind.control?.type ?? "") : "",
    from: e.from,
    to: e.to,
  };
}

const identityLabels: Record<keyof ComponentIdentity, string> = {
  run: "run",
  type: "type",
  tag: "tag",
  line: "line",
  dn: "DN",
  schedule: "schedule",
  modelMaterial: "model material",
  control: "valve control",
  from: "start node",
  to: "end node",
};
/** Differences between a recorded identity and the run now. Empty: still the same run. */
export function identityChanges(recorded: ComponentIdentity, now: ComponentIdentity | undefined): string[] {
  if (!now) return ["the run is no longer a valve or flange"];
  return (Object.keys(identityLabels) as (keyof ComponentIdentity)[])
    .filter((k) => recorded[k] !== now[k])
    .map((k) => identityLabels[k] + " " + (recorded[k] || "blank") + " → " + (now[k] || "blank"));
}

export interface UnmatchedDatasheet {
  pipingClass: string;
  run: number;
  tag: string;
  reason: string;
}
/** Records with no valve or flange run in their class. They are not compared with anything. */
export function unmatchedDatasheets(net: PipingNetwork, rules: PipingClassRule[]): UnmatchedDatasheet[] {
  const edges = new Map(net.edges.map((e) => [e.id, e]));
  return rules.flatMap((r) =>
    (r.componentDatasheets ?? []).flatMap(({ identity }) => {
      const e = edges.get(identity.run);
      const reason = !e
        ? "the run no longer exists"
        : e.lineSpec?.pipingClass !== r.name
          ? "the run is not in this class"
          : !componentType(net, e)
            ? "the run is no longer a valve or flange"
            : "";
      return reason ? [{ pipingClass: r.name, run: identity.run, tag: identity.tag, reason }] : [];
    }),
  );
}

type Add = (status: ClassStatus, text: string) => void;
/** Datasheet size, rating and body material against the rows the class accepts. */
export function checkRating(rule: PipingClassRule, sheet: ComponentDatasheet, add: Add) {
  const { type, dn } = sheet.identity,
    name = componentNames[type].toLowerCase();
  if (!sheet.source) add("missing", "source document not recorded");
  if (sheet.dn === undefined) add("missing", "size not recorded");
  else
    add(sheet.dn === dn ? "within" : "deviation", "DN" + sheet.dn + (sheet.dn === dn ? "" : ", model has DN" + dn));
  if (!sheet.ratingClass) add("missing", "rating class not recorded");
  if (!sheet.material) add("missing", "body material not recorded");
  const typed = (rule.componentRules ?? []).filter((r) => r.type === type),
    sized = typed.filter((r) => dn >= r.dnMin && dn <= r.dnMax);
  if (!typed.length) return add("undefined", "class " + rule.name + " lists no accepted " + name + " ratings");
  if (!sized.length) return add("deviation", "DN" + dn + " is outside the accepted " + name + " sizes");
  if (!sheet.ratingClass || !sheet.material) return;
  const label = sheet.ratingClass + " " + sheet.material;
  const accepted = sized.some(
    (r) => r.ratingClass.toUpperCase() === sheet.ratingClass.toUpperCase() && r.material === sheet.material,
  );
  add(
    accepted ? "within" : "deviation",
    label +
      (accepted
        ? " is accepted"
        : " is not accepted for DN" +
          dn +
          ". Class lists " +
          [...new Set(sized.map((r) => r.ratingClass + " " + r.material))].join(", ")),
  );
}

export const componentColumns = [
  "Component type",
  "Datasheet result",
  "Datasheet design result",
  "Datasheet source",
  "Datasheet DN",
  "Datasheet rating class",
  "Datasheet body material",
  "Datasheet lowest temperature (°C)",
  "Datasheet limits",
  "Datasheet recorded for",
  "Changes since record",
];
/** Plain text shared by the HTML report and CSV writer. Escape at the output boundary. */
export function componentCells(c: ComponentResult | undefined, names: Record<ClassStatus, string>): string[] {
  if (!c) return componentColumns.map((_, i) => (i === 1 || i === 2 ? "Not checked" : ""));
  const s = c.sheet,
    i = s?.identity;
  return [
    componentNames[c.type],
    names[c.status],
    c.designStatus ? names[c.designStatus] : "Not checked",
    s?.source ?? "",
    String(s?.dn ?? ""),
    s?.ratingClass ?? "",
    s?.material ?? "",
    String(s?.minTemperatureC ?? ""),
    (s?.limits ?? []).map((l) => l.maxPressureBarG + " bar(g) up to " + l.maxTemperatureC + " °C").join("; "),
    i
      ? ["E" + i.run, i.tag, i.line, "DN" + i.dn + " Sch " + i.schedule, "N" + i.from + "-N" + i.to]
          .filter(Boolean)
          .join(" / ")
      : "",
    c.changes.join("; "),
  ];
}
