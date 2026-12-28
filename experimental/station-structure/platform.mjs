// Station-specific one-way deck. The grating spans in X. The outer rail
// gets no load. The two end brackets carry half a bay each.
export function platformLoads(frame, pressureKPa) {
  if (!(Number.isFinite(pressureKPa) && pressureKPa > 0)) throw Error("Invalid platform pressure");
  const spans = [51, 54, 60, 66, 72].map((id) => {
    const e = frame.elements[id];
    const a = frame.nodes[e.nodeI],
      b = frame.nodes[e.nodeJ];
    if (a.x !== b.x || a.z !== b.z || b.y >= a.y) throw Error("Unexpected platform geometry");
    return { id, x: a.x, length: a.y - b.y, y: (a.y + b.y) / 2, z: a.z };
  });
  const loads = {};
  for (const [i, s] of spans.entries()) {
    const left = i === 0 ? s.x : spans[i - 1].x;
    const right = i === spans.length - 1 ? s.x : spans[i + 1].x;
    const width = (right - left) / 2;
    if (!(width > 0)) throw Error("Invalid platform bay");
    loads[s.id] = {
      length: s.length,
      centre: [s.x, s.y, s.z],
      action: [0, 0, -width * s.length * pressureKPa, 0, 0, 0],
    };
  }
  return loads;
}

export function deckLoads(split, actions) {
  return Object.values(split.elements).flatMap((m) => {
    const row = actions[split.origin[m.id]];
    if (!row) return [];
    const q = row.action[2] / row.length;
    return [{ type: "distributed", data: { elementId: m.id, qXI: 0, qXJ: 0, qYI: 0, qYJ: 0, qZI: q, qZJ: q } }];
  });
}
