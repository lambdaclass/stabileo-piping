import init from "./wasm/piping_wasm.js";
import { seatResponse } from "./seat-response.ts";
import type { SeatSettings } from "./seat-layout.ts";
import type { PipingNetwork } from "./types.ts";

self.onmessage = async ({
  data,
}: MessageEvent<{ net: PipingNetwork; text: string; settings: SeatSettings }>) => {
  try {
    await init();
    const report = seatResponse(data.net, data.text, data.settings, (step) => self.postMessage({ step }));
    self.postMessage({ report });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
