/** Keep the source fields separate from the display text used by older projects. */
export interface ImportWarning {
  code: string;
  message: string;
  line?: number;
}

export function readWarning(value: unknown): ImportWarning {
  const raw = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const code = typeof raw.code === "string" ? raw.code : "";
  const message = typeof raw.message === "string" ? raw.message : String(value);
  return typeof raw.line === "number" && Number.isSafeInteger(raw.line) && raw.line > 0
    ? { code, message, line: raw.line } : { code, message };
}

export function warningText(w: ImportWarning) {
  return w.line === undefined ? w.message : w.message + " (line " + w.line + ")";
}

// Never attach a source location by array position after editing or reopening a file.
// Keep plain text for old projects or records without matching metadata.
export function sourceWarnings(messages: string[], records: unknown): ImportWarning[] {
  if (!Array.isArray(records)) return messages.map(readWarning);
  const byText = new Map<string, ImportWarning[]>();
  for (const value of records) {
    if (!value || typeof value.message !== "string" || typeof value.code !== "string") continue;
    const row = readWarning(value);
    const key = warningText(row);
    const group = byText.get(key) ?? [];
    group.push(row);
    byText.set(key, group);
  }
  for (const group of byText.values()) group.reverse();
  return messages.map(text => byText.get(text)?.pop() ?? readWarning(text));
}

export const warningGroups = {
  Omissions: {
    action: "Check missing components and connections against the source drawing.",
    codes: ["pcfComponentOmitted", "pcfBranchOmitted", "pcfMissingBore", "ciiReducerSkipped",
      "ciiRestraintSkipped", "ciiForceSkipped", "ciiXmlBranchNode", "ciiXmlIntersectionUntyped",
      "ciiXmlSifEmpty", "disconnectedComponents", "degenerateEdge"],
  },
  Supports: {
    action: "Verify support types, clearances, stiffness and friction before using reactions.",
    codes: ["pcfHangerAsRest", "pcfAssumedFriction", "assumedSupport", "supportOffLine",
      "supportOnBend", "supportsMerged", "ciiFrictionLoss", "ciiGap", "ciiStiffnessLoss",
      "ciiStiffness", "ciiSupportApproximation", "ciiGuideDirection", "ciiHanger", "ciiHangerToSize",
      "ciiOneWay", "ciiUnrestrainedComponent", "ciiFreeRotation", "ciiSnubber"],
  },
  Mass: {
    action: "Check component masses and units against the equipment list before using support reactions.",
    codes: ["componentNoWeight", "pcfComponentMass", "pcfComponentMassOmitted", "pcfAssumedWeightUnit"],
  },
  Dimensions: {
    action: "Compare nominal sizes and wall thicknesses with the line specification.",
    codes: ["pcfComponentBore", "approximatedBore", "assumedSchedule", "pcfScheduleRead",
      "pcfScheduleUnresolved", "pcfAssumedUnits", "ciiUnitsAssumed", "ciiPipeNotExact",
      "ciiBendRadius", "ciiInvalidDimensions", "ciiThinWall", "ciiReducer", "ciiXmlReducerInferred"],
  },
  Other: {
    action: "Review remaining source assumptions, loads and boundary conditions.",
    codes: [],
  },
};
export type WarningGroup = keyof typeof warningGroups;
export const groupNames = Object.keys(warningGroups) as WarningGroup[];
export function warningGroup(code: string): WarningGroup {
  return groupNames.find(group => (warningGroups[group].codes as string[]).includes(code)) ?? "Other";
}
