import type { PipingNetwork } from "./types.ts";

export function checkStopRates(net: PipingNetwork) {
  const entries = net.stressData?.lineStopStiffnessKnM;
  if (entries === undefined) return;
  if (!entries || typeof entries !== "object" || Array.isArray(entries))
    throw Error("Expected axial stiffness by line stop node.");
  const stops = new Set(net.nodes.filter((n) => n.support.kind === "lineStop").map((n) => String(n.id)));
  for (const [id, value] of Object.entries(entries)) {
    if (!stops.has(id)) throw Error("Axial stiffness refers to a missing line stop at N" + id + ".");
    if (!Number.isFinite(value) || value <= 0)
      throw Error("Enter a positive axial stiffness in kN/m at N" + id + ".");
  }
}

// Only an intentionally empty input requests the default contact law.
export function setStopRate(net: PipingNetwork, id: number, raw: string) {
  const text = raw.trim().replace(",", ".");
  const rate = Number(text);
  if (text && (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i.test(text) || !Number.isFinite(rate) || rate <= 0))
    throw Error("Enter a positive axial stiffness in kN/m or leave blank for the automatic value.");
  if (text && !net.nodes.some((n) => n.id === id && n.support.kind === "lineStop"))
    throw Error("Select a line stop first.");
  const entries = { ...net.stressData?.lineStopStiffnessKnM };
  if (text) entries[id] = rate;
  else if (Object.hasOwn(entries, id)) delete entries[id];
  else return;
  if (Object.keys(entries).length) net.stressData = { ...net.stressData, lineStopStiffnessKnM: entries };
  else if (net.stressData) {
    delete net.stressData.lineStopStiffnessKnM;
    if (!Object.keys(net.stressData).length) delete net.stressData;
  }
}

// A web bundle served with an older WASM may accept an unknown field and
// silently remove the specified rate on the next save. Refuse that solve.
export function verifyStopRates(input: unknown, solved: PipingNetwork) {
  const wire = input as {
    stressData?: PipingNetwork["stressData"];
    stress_data?: PipingNetwork["stressData"];
  } | null;
  const requested = (wire?.stressData ?? wire?.stress_data)?.lineStopStiffnessKnM;
  if (requested === undefined) return;
  if (
    !requested ||
    typeof requested !== "object" ||
    Array.isArray(requested) ||
    Object.entries(requested).some(([id, k]) => solved.stressData?.lineStopStiffnessKnM?.[id] !== k)
  )
    throw Error(
      "The engine did not retain the specified line stop stiffness. Check the project and reload the workbench.",
    );
}
