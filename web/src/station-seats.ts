// This variant is specific to the example. Never rewrite user-supplied frames.
const seatBeams = [7, 8, 9, 13, 80, 83, 86, 89, 94, 97, 100, 103, 106, 109, 112, 115, 118];
export function stationSeatOption(reference: string, addition: string): string {
  const replace = new Set(seatBeams);
  const rows = reference
    .trimEnd()
    .split(/\r?\n/)
    .map((row) => {
      const m = /^member (\d+) frame \d+ \d+ sectionId=2$/.exec(row);
      return m && replace.delete(+m[1]) ? row.replace("sectionId=2", "sectionId=5") : row;
    });
  if (replace.size) throw Error("Review the HX-201 seat beams after changing the reference frame.");
  return rows.join("\n") + "\n" + addition;
}
