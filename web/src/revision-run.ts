import type { PipingBundle, PipingNetwork } from "./types.ts";
import type { BomChange } from "./revision-bom.ts";
import type { QuantityRow } from "./revision-quantities.ts";
import type { InputChange } from "./revision-report.ts";

export type RevisionReply =
  | { view: "results"; before: PipingBundle; after: PipingBundle; changes: InputChange[] }
  | { view: "quantities"; rows: QuantityRow[] }
  | { view: "bom"; rows: BomChange[] };

export interface RevisionRequest {
  view: RevisionReply["view"];
  text: string;
  fromHistory: boolean;
  current: PipingNetwork;
}

// One worker for both solves. Termination interrupts even a synchronous WASM call.
export function runRevision(request: RevisionRequest, signal: AbortSignal): Promise<RevisionReply | undefined> {
  if (signal.aborted) return Promise.resolve(undefined);
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./revision-comparison.worker.ts", import.meta.url), { type: "module" });
    let ended = false;
    function finish(result?: RevisionReply, error?: unknown) {
      if (ended) return;
      ended = true;
      signal.removeEventListener("abort", cancel);
      worker.terminate();
      if (error !== undefined) reject(error);
      else resolve(result);
    }
    const cancel = () => finish();
    const failed = () => finish(undefined, Error("Comparison interrupted. Choose a baseline to retry."));
    signal.addEventListener("abort", cancel);
    worker.onerror = event => { event.preventDefault(); failed(); };
    worker.onmessageerror = failed;
    worker.onmessage = ({data}) => {
      if (data?.error) finish(undefined, Error(data.error));
      else if (data?.result?.view !== request.view) failed();
      else finish(data.result);
    };
    try { worker.postMessage(request); } catch (error) { finish(undefined, error); }
  });
}
