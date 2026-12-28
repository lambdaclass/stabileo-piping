import { engine } from "./engine.ts";
import type { McpToolManifest } from "./types.ts";

/** Keep first-use compilation of the tool schema off the calculation UI. */
export async function discoverCatalog(): Promise<McpToolManifest> {
  if (engine.mode !== "wasm" || typeof Worker === "undefined") return engine.describeTools();
  let worker: Worker | undefined;
  let timeout: number | undefined;
  try {
    const task = worker = new Worker(new URL("./mcp-catalog.worker.ts", import.meta.url), {type:"module"});
    const manifest = await new Promise<McpToolManifest | undefined>(resolve => {
      // A worker can start but never finish fetching its module or WASM.
      timeout = window.setTimeout(() => resolve(undefined), 30_000);
      task.onmessage = ({data}) => resolve(data);
      task.onmessageerror = () => resolve(undefined);
      task.onerror = event => { event.preventDefault(); resolve(undefined); };
    });
    if (manifest && typeof manifest.protocol === "string" && Array.isArray(manifest.tools) &&
        manifest.tools.length && manifest.tools.every(tool => typeof tool?.name === "string" && typeof tool.description === "string"))
      return manifest;
  } catch {
    // The browser may block worker creation. The same local engine is already loaded.
  } finally {
    window.clearTimeout(timeout);
    worker?.terminate();
  }
  return engine.describeTools();
}
