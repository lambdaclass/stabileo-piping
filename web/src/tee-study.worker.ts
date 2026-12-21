import initWasm, { execute_command_json, version } from "./wasm/piping_wasm.js";
import { toWasmNetwork } from "./engine.ts";
import { fingerprint } from "./offline/snapshot.ts";
import type { PipingNetwork } from "./types.ts";

self.onmessage = async ({
  data,
}: MessageEvent<{ network: PipingNetwork; conditionId: string; allowance: number }>) => {
  try {
    await initWasm();
    const { network, conditionId, allowance } = data;
    const digest = await fingerprint(JSON.stringify(network));
    const request = {
      command: "reviewTeeDirection",
      conditionId,
      options: { corrosionAllowanceM: allowance / 1000 },
    };
    const reply = JSON.parse(
      execute_command_json(JSON.stringify({ ...request, network: toWasmNetwork(network) })),
    );
    if (reply.status !== "ok") throw Error(reply.message || "Study unavailable.");
    self.postMessage({
      format: "piping-tee-direction/1",
      networkSha256: digest,
      version: version(),
      request,
      study: reply.data,
    });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
