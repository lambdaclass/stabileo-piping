import initWasm, { execute_command_json, version } from "./wasm/piping_wasm.js";
import { toWasmNetwork } from "./engine.ts";
import { DEFAULT_CONSTRAINTS, type PipingNetwork } from "./types.ts";
import { buildTrace } from "./code-trace.ts";
import { fingerprint } from "./offline/snapshot.ts";

self.onmessage = async ({data: network}: MessageEvent<PipingNetwork>) => {
  try {
    await initWasm();
    const networkSha256 = await fingerprint(JSON.stringify(network));
    const constraints = { ...DEFAULT_CONSTRAINTS, stressOptions: { recordEndActions: true }, hydraulicOptions: {
      useFluidProperties: network.fluid.propertyModel !== undefined, includeLossDetails: true,
    }};
    const reply = JSON.parse(execute_command_json(JSON.stringify({
      command: "generateReport", network: toWasmNetwork(network), constraints,
    })));
    if (reply.status !== "ok") throw Error(reply.message || "No report available.");
    self.postMessage({trace: buildTrace(network, reply.data, version(), networkSha256, constraints)});
  } catch (e) {
    self.postMessage({error: String(e)});
  }
};
