// Pipe response of the synthetic HX-201 station to prescribed seat motion.
// One nonlinear OPE solve per call, with every seat moved at once: bearing
// lift, friction and the N12 guide clearance are all found again.
// Seat rotation is not represented; motion is the translation of the seat
// under each pipe node. It does not iterate with the steel.
import * as wasm from "../../web/src/wasm/piping_wasm.js";
import { toWasmNetwork } from "../../web/src/engine.ts";
import { normalizeBundle } from "../../web/src/types.ts";
import { stationNetwork } from "./assess.mjs"; // Also initializes the engine.
import { bearingActions } from "./bearing-actions.mjs";
export { bearingActions };

const SEATS = 20;
const SUPPORTS = 27;
const finite = (v, length) => Array.isArray(v) && v.length === length && v.every(Number.isFinite);

/** Seat rows must be the steel seats of this station, once each. */
function seatNodes(seats, network) {
  if (!Array.isArray(seats) || seats.length !== SEATS)
    throw Error("Expected the " + SEATS + " steel seats of the station.");
  const ids = new Set();
  for (const s of seats) {
    const node = network.nodes.find((n) => n.id === s?.node);
    if (!node || s.role !== "steel" || ids.has(s.node)) throw Error("N" + s?.node + " is not a distinct steel seat.");
    if (!["rest", "guide"].includes(node.support.kind)) throw Error("N" + s.node + " is not a rest or guide.");
    if (!finite(s.positionM, 3) || s.positionM.some((v, i) => v !== node.position[i]))
      throw Error("N" + s.node + " is not at its station position.");
    ids.add(s.node);
  }
  return ids;
}

/**
 * @param seats the 20 steel rows of assess().supports
 * @param motion { [pipe node]: [x, y, z] } in metres, one entry per seat
 * @returns actions of the pipe on all 27 supports (kN, kN·m, global axes at the
 *   pipe node), vertical seat openings relative to the moved seat (m), warnings
 */
export function movingPipe(seats, motion) {
  const { network } = normalizeBundle(stationNetwork());
  const ids = seatNodes(seats, network);
  if (!motion || typeof motion !== "object") throw Error("Seat motion is missing.");
  for (const key of Object.keys(motion))
    if (!ids.has(Number(key)) || String(Number(key)) !== key)
      throw Error("Motion given for N" + key + ", which is not a steel seat.");
  for (const id of ids)
    if (!finite(motion[id], 3)) throw Error("N" + id + " needs three finite displacements in metres.");
  if (network.conditions.length !== 1) throw Error("This study covers one operating condition.");
  // The engine lets condition movements override these without reporting it.
  if (
    Object.values(network.stressData?.cases ?? {}).some((c) => Object.keys(c?.movements ?? {}).length) ||
    network.nodes.some((n) => n.imposedDisplacementM)
  )
    throw Error("The station already declares support movements.");

  const nodes = network.nodes.map((n) => (ids.has(n.id) ? { ...n, imposedDisplacementM: [...motion[n.id]] } : n));
  const request = {
    command: "supportLoadSheet",
    network: toWasmNetwork({ ...network, nodes }),
    conditionIndex: 0,
    sheetOptions: { occasional: [] },
  };
  const reply = JSON.parse(wasm.execute_command_json(JSON.stringify(request)));
  if (reply.status !== "ok") throw Error(reply.message ?? "Engine command failed.");
  const sheet = reply.data;
  // `converged` covers OPE and the category solves, so this can only over-refuse.
  if (sheet.converged !== true || sheet.initialStiffnessOnly !== false || sheet.transferIssue)
    throw Error("The moved pipe did not converge to a usable state.");
  const column = sheet.cases.findIndex((c) => c.id === "OPE" && c.reference);
  if (column < 0) throw Error("Missing the operating total.");
  if (sheet.supports.length !== SUPPORTS)
    throw Error("Expected " + SUPPORTS + " supports, got " + sheet.supports.length + ".");

  const actions = {},
    openings = {},
    contacts = {};
  for (const s of sheet.supports) {
    const load = s.loads[column];
    if (s.nodeId in actions || !finite(load, 6)) throw Error("N" + s.nodeId + " has no usable action.");
    actions[s.nodeId] = [...load];
    if (!ids.has(s.nodeId)) continue;
    const { operating, operatingOpeningM: opening } = s.verticalSeat ?? {};
    if (
      !["open", "closed"].includes(operating) ||
      !Number.isFinite(opening) ||
      s.gaps.some((g) => g.operating?.unsettled !== false)
    )
      throw Error("N" + s.nodeId + " has no settled contact state.");
    openings[s.nodeId] = operating === "closed" ? 0 : opening;
    contacts[s.nodeId] = bearingActions(s.gaps, s.nodeId, operating, load);
  }
  for (const id of ids) if (!(id in openings)) throw Error("N" + id + " is missing from the result.");
  return { actions, openings, contacts, warnings: [...sheet.warnings] };
}
