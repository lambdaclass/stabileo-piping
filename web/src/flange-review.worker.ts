import initWasm, { execute_command_json } from "./wasm/piping_wasm.js";
self.onmessage = async ({ data }) => {
  try {
    await initWasm();
    const result = JSON.parse(execute_command_json(JSON.stringify(data)));
    if (result.status !== "ok") throw Error(result.message || "Flange review failed");
    self.postMessage({ review: result.data });
  } catch (e) {
    self.postMessage({ error: String(e) });
  }
};
