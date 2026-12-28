// Synthetic reactions for supports added to the public DEMO input.
// Add to the sustained table only. Preserve the two existing anchors.
export function withSusReactions(xml, extra) {
  const table = /<RESTRAINT_REPORT NUM_RESTRAINTS="2" LOADCASE="CASE 2 \(SUS\) [^]*?<\/RESTRAINT_REPORT>/;
  if (!table.test(xml)) throw new Error("Expected the DEMO sustained restraint table");
  const rows = extra.map(([node, type, fx, fy, fz]) =>
    `<RESTRAINT NODE="${node}" TYPE="${type}"><FORCES UNITS="N." FX="${fx}" FY="${fy}" FZ="${fz}" CNVCON="4.448222"/><MOMENTS MX="0" MY="0" MZ="0" CNVCON="0.112985"/></RESTRAINT>`
  );
  return xml.replace(table, block => block
    .replace('NUM_RESTRAINTS="2"', `NUM_RESTRAINTS="${2 + rows.length}"`)
    .replace("</RESTRAINT_REPORT>", rows.join("\n") + "</RESTRAINT_REPORT>"));
}

// The two gapped faces are unloaded in this invented reference.
export const guideAt20 = [
  [20, "Rigid Y", 0, -1000, 0],
  [20, "Rigid GUI w/gap", 0, 0, 0],
  [20, "Rigid LIM w/gap", 0, 0, 0],
];
