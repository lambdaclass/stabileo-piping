// A controlled load substitution on the published hot-water transfer station.
// Both variants have identical nodes, sections, supports, bends and fluid.
import { readFileSync } from 'node:fs';

export function station() {
  const { network } = JSON.parse(
    readFileSync(new URL('../../docs/examples/twin-pump-station-table5.json', import.meta.url)),
  );
  network.name = 'Twin pump station · Component weight study';
  const point = (id) => network.nodes.find((n) => n.id === id).position;
  // Leave pipe on both sides of the instrument. Keep the original downstream
  // bend and lumped loss on the downstream pipe exactly once.
  function insert(id, length, tag) {
    const run = network.edges.find((e) => e.id === id);
    const a = point(run.from),
      b = point(run.to);
    const L = Math.hypot(...a.map((x, i) => b[i] - x));
    const start = network.nodes.length + 1;
    for (const sign of [-1, 1])
      network.nodes.push({
        id: network.nodes.length + 1,
        position: a.map((x, i) => x + ((b[i] - x) * (1 + (sign * length) / L)) / 2),
        support: { kind: 'free' },
        hydraulic: { kind: 'junction', demand_m3_s: 0 },
      });
    const middle = network.edges.length + 1;
    const end = { ...run, id: middle + 1, name: run.name + '_OUT', from: start + 1 };
    run.to = start;
    run.kind = { ...run.kind, minor_loss_k: 0 };
    delete run.kind.bend_radius_m;
    network.edges.push({ ...run, id: middle, from: start, to: start + 1, name: tag, kind: { ...run.kind } }, end);
    return middle;
  }
  const rack = insert(12, 0.6, 'FT-101');
  const riser = insert(16, 0.4, 'FE-102');
  // Deliberately unequal synthetic masses on the two discharge branches.
  network.stressData.inlineComponents = {
    21: { kind: 'flange', massKg: 25 },
    27: { kind: 'flange', massKg: 38 },
    [rack]: { kind: 'inline', massKg: 84 },
    [riser]: { kind: 'inline', massKg: 47 },
  };
  return network;
}
