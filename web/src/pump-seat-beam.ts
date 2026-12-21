import type { RackBeam } from "./bypass-rack.ts";
import type { seatLoads } from "./pump-rack.ts";
import type { TrialRest } from "./pump-routing.ts";

type Point = { node: number; stationM: number; downKn: number };

// Isolate one simply supported span. Positive end reactions act upwards.
// With point loads the signed moment is linear between stations, so checking
// every station also locates the peak absolute bending moment.
export function simpleSpan(lengthM: number, points: Point[]) {
  if (
    !(lengthM > 0 && Number.isFinite(lengthM)) ||
    !points.length ||
    points.some((p) => !(p.stationM >= 0 && p.stationM <= lengthM && Number.isFinite(p.downKn)))
  )
    throw Error("Invalid beam span or point load.");
  const endKn = points.reduce((sum, p) => sum + (p.downKn * p.stationM) / lengthM, 0);
  const startKn = points.reduce((sum, p) => sum + p.downKn * (1 - p.stationM / lengthM), 0);
  const stations = [...new Set([0, ...points.map((p) => p.stationM), lengthM])].sort((a, b) => a - b);
  const diagram = stations.map((stationM) => ({
    stationM,
    momentKnm:
      startKn * stationM - points.reduce((sum, p) => sum + p.downKn * Math.max(0, stationM - p.stationM), 0),
  }));
  const peakKnm = Math.max(...diagram.map((d) => Math.abs(d.momentKnm)));
  const forceError = startKn + endKn - points.reduce((sum, p) => sum + p.downKn, 0);
  const scale = Math.max(1, ...points.map((p) => Math.abs(p.downKn)));
  if (
    ![startKn, endKn, peakKnm, forceError].every(Number.isFinite) ||
    Math.abs(forceError) > 1e-9 * scale ||
    Math.abs(diagram.at(-1)!.momentKnm) > 1e-9 * scale * lengthM
  )
    throw Error("Beam equilibrium did not close.");
  return { lengthM, points, startKn, endKn, peakKnm, diagram };
}

export function beamCases(beams: RackBeam[], rests: TrialRest[], loads: ReturnType<typeof seatLoads>) {
  const members = [...new Set(rests.map((r) => r.bearing?.member))];
  if (!loads.length || !members.length) throw Error("Missing seat data.");
  return members.flatMap((member) => {
    const matches = beams.filter((b) => b.id === member);
    if (member == null || matches.length !== 1) throw Error("Missing or ambiguous seat beam.");
    const { a, b } = matches[0],
      dx = b[0] - a[0],
      dy = b[1] - a[1],
      length = Math.hypot(dx, dy);
    if (!(length > 0 && Math.abs(a[2] - b[2]) <= 1e-7)) throw Error("Expected a horizontal support span.");
    const seats = rests.filter((r) => r.bearing?.member === member);
    return [...new Set(loads.map((l) => l.conditionId))].flatMap((conditionId) => {
      const rows = seats.map(({ node, position: [x, y] }) => {
        const selected = loads.filter(
          (l) => l.conditionId === conditionId && l.member === member && l.node === node,
        );
        if (selected.length !== 1 || Math.abs((x - a[0]) * dy - (y - a[1]) * dx) > 1e-6 * length)
          throw Error("Check load and beam alignment at N" + node + ".");
        return { row: selected[0], stationM: ((x - a[0]) * dx + (y - a[1]) * dy) / length };
      });
      return (["opeForceKn", "susForceKn", "susHeldForceKn"] as const).map((key) => {
        const base = { member, conditionId, key };
        if (rows.some(({ row }) => !row[key])) return { ...base, span: null };
        return {
          ...base,
          span: simpleSpan(
            length,
            rows.map(({ row, stationM }) => ({ node: row.node, stationM, downKn: -row[key]![2] })),
          ),
        };
      });
    });
  });
}
