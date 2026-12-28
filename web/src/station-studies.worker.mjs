import { thermalFeedback, solveTask } from "../../experimental/station-structure/thermal-feedback-core.mjs";
import init, * as wasm from "./wasm/piping_wasm.js";
import { sha256Hex } from "./offline/snapshot.ts";
import { normalizeBundle } from "./types.ts";
import { toWasmNetwork } from "./engine.ts";
import { checkSheetBasis } from "./support-transfer.ts";
import { seatLayout } from "./seat-layout.ts";
import { fixedSeatFrame } from "./seat-response.ts";
import { stationSeatOption } from "./station-seats.ts";
import { stationDynamic } from "./station-dynamic.ts";
import { readStiffnessEvidence } from "./station-stiffness.ts";
import sourceText from "../../docs/examples/industrial-station.json?raw";
import frameText from "../../docs/examples/industrial-station.frame.txt?raw";
import addition from "../../docs/examples/industrial-station.seats.txt?raw";
import example from "../../docs/examples/industrial-station.stiffness.json";
import option from "../../experimental/station-structure/hx201-seats.json";
import scenario from "../../experimental/station-structure/hx201-steel.scenario.json";
import { command, thermalPath } from "../../experimental/station-structure/thermal-core.mjs";
import { lateralContactStation, lateralContact } from "../../experimental/station-structure/lateral-core.mjs";
import { flexibleBases, runCase } from "../../experimental/station-structure/flexible-core.mjs";

const hash = (text) => sha256Hex(new TextEncoder().encode(text));
const source = JSON.parse(sourceText);
const text = stationSeatOption(frameText, addition);
const progress = (message) => self.postMessage({ progress: message });

function reference(network) {
  const { frame, seats, external, bases } = seatLayout(network, text);
  const sheet = command({
    command: "supportLoadSheet",
    network: toWasmNetwork(network),
    conditionIndex: 0,
    sheetOptions: { occasional: [] },
  });
  checkSheetBasis(sheet);
  const i = sheet.cases.findIndex((c) => c.id === "OPE");
  if (
    i < 0 ||
    sheet.transferIssue ||
    !sheet.nonlinearSupports ||
    sheet.supports.length !== 27 ||
    seats.length !== 20 ||
    bases.length !== 47 ||
    ![...scenario.bases.nodes, ...option.additionalBases].every((n) => bases.includes(n))
  )
    throw Error("Review HX-201 supports and bases.");
  const supports = sheet.supports.map((s) => {
    const node = s.nodeId;
    const other = external.find((e) => e.node === node);
    return {
      node,
      member: seats.find((a) => a.node === node)?.member,
      tag: s.tag,
      type: s.supportType,
      positionM: s.positionM,
      loads: { OPE: s.loads[i] },
      basis: other?.basis ?? "Proposed steel seat",
      role: other ? (node === option.headerBoundary ? "ambiguous" : "equipment") : "steel",
    };
  });
  const baseline = {
    supports,
    condition: sheet.conditionId,
    engine: wasm.version(),
    pipeWarnings: sheet.warnings,
    holds: [
      { id: "assumed-structure", detail: scenario.statement },
      {
        id: "boundaries",
        detail: "N1 held fixed. Equipment, anchor and steel capacities remain unverified.",
      },
    ],
  };
  const fixed = fixedSeatFrame(
    { seats, frame },
    { bases, eMPa: scenario.material.eMPa, density: scenario.material.densityKgM3 },
  );
  const steel = (actions) => {
    const { next } = fixed.apply(seats.map((s) => actions[s.node]));
    return { motion: Object.fromEntries(seats.map((s, i) => [s.node, next.slice(3 * i, 3 * i + 3)])) };
  };
  const preview = JSON.parse(wasm.structural_preview_json(text));
  if (preview.status !== "ok") throw Error("Missing section geometry.");
  return {
    source,
    frame: { ...frame, preview: preview.data },
    station: {
      seats,
      baseline,
      steel,
      scenario: { ...scenario, bases: { ...scenario.bases, nodes: bases } },
      frameSha256: option.frameSha256,
    },
  };
}

async function compute({ kind, settings, evidence }) {
  if (
    hash(sourceText) !== scenario.sources.network.sha256 ||
    hash(frameText) !== scenario.sources.frame.sha256 ||
    hash(text) !== option.frameSha256
  )
    throw Error("HX-201 source changed. Review the study inputs.");
  const { network } = normalizeBundle(source);
  if (kind === "thermal") {
    let n = 0;
    const run = (network, conditionId, stepsPerLeg, cycles) => {
      progress("Thermal history " + ++n + " of 3 · " + stepsPerLeg + " increments per leg");
      return command({ command: "reviewLoadPath", network, conditionId, stepsPerLeg, cycles });
    };
    return thermalPath(source, run, settings);
  }
  if (kind === "moving") {
    const ctx = reference(network);
    ctx.station.frameSha256 = option.frameSha256;
    let trial = 0,
      replay = 0;
    return thermalFeedback(
      ctx,
      async (task) => {
        progress(
          task.kind === "rebuild"
            ? "Rechecking motions and forces · batch " + ++replay + " of 4"
            : "Contact history · " + ++trial + " of 3",
        );
        return solveTask(task);
      },
      settings,
    );
  }
  if (kind === "seismic") return stationDynamic(network);
  if (kind === "lateral") {
    const { supports, condition } = reference(network).station.baseline;
    const station = await lateralContactStation({ source, option, supports, condition }, settings);
    return lateralContact(station);
  }
  if (kind !== "flex") throw Error("Unknown study.");
  const audit = readStiffnessEvidence(evidence ?? example);
  const ctx = reference(network);
  const result = await flexibleBases(
    () => ctx.station,
    (...args) => runCase(ctx, ...args),
    {
      evidence: audit,
      progress: (p) => progress("OPE · " + p.case + " · iteration " + p.iteration),
    },
  );
  return result;
}
self.onmessage = async ({ data }) => {
  try {
    await init();
    const report = await compute(data);
    if (report.status !== "hold" || report.verdict != null) throw Error("Unexpected design status.");
    self.postMessage({
      report: {
        ...report,
        verdict: null,
        engine: wasm.version(),
        fixture: { networkSha256: hash(sourceText), proposedFrameSha256: hash(text) },
      },
    });
  } catch (e) {
    self.postMessage({ error: String(e) });
  }
};
