import init from "./wasm/piping_wasm.js";
import { seatFeedback, type FeedbackInput } from "./pump-seat-feedback.ts";
self.onmessage = async ({ data }: MessageEvent<FeedbackInput>) => {
  try {
    await init();
    self.postMessage({ result: seatFeedback(data, (n) => self.postMessage({ progress: n })) });
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : String(e) });
  }
};
