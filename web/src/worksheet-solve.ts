import type { ImportSolveResult, TimedBundleResult } from "./engine.ts";
import type { PipingNetwork } from "./types.ts";
import type { ReportInfo } from "./report-info.ts";

export type SolveRequest =
  | {kind:"worksheet"; network:PipingNetwork}
  | {kind:"console"; network:{nodes:unknown[];edges:unknown[]}}
  | {kind:"restore"|"revision"|"edit"; network:PipingNetwork; importFormat?:string}
  | {kind:"import"; file:File; preview:boolean; reducerElements?:[number, number][]};

type ProjectResult = ImportSolveResult & {reportInfo?:ReportInfo; xml:boolean};

export function checkReturnedNetwork(network:{nodes:unknown[];edges:unknown[]}) {
  return run<TimedBundleResult>({kind:"console", network});
}

export function solveWorksheet(network:PipingNetwork):Promise<TimedBundleResult|undefined> {
  return run({kind:"worksheet", network});
}

export function importProject(file:File, preview:boolean, signal:AbortSignal, reducerElements?:[number, number][]) {
  return run<ProjectResult>({kind:"import",file,preview,reducerElements}, signal);
}

// Keep quick edits synchronous on small lines. The benchmark jumps from
// sub-second solves around 100 runs to seconds at 241 and minutes at 1,779.
// This is a scheduling choice only. Both paths call the same engine methods.
export function largeModel(network:PipingNetwork): boolean {
  return network.edges.length >= 200;
}

export function solveStoredInputs(kind:"restore"|"revision"|"edit", network:PipingNetwork, importFormat?:string, signal?:AbortSignal) {
  return run<TimedBundleResult & {solveError?:string}>({kind,network,importFormat},signal);
}

const messages = {
  console: ["Checking returned network…", "The current model and undo history stay unchanged until you apply the checked revision.", "Stop check"],
  worksheet: ["Solving worksheet…", "The current model is unchanged. Stop to return to your draft.", "Stop calculation"],
  import: ["Importing and solving…", "Your current project and undo history stay intact until the import finishes.", "Stop import"],
  restore: ["Restoring session…", "Recalculating saved inputs. If you stop, the original stays protected for download or retry on reload.", "Stop recovery"],
  revision: ["Checking revision…", "Your current model and history stay intact until this revision has been checked.", "Keep current revision"],
  edit: ["Solving model…", "Stop to keep editing. Your last saved revision stays intact.", "Stop calculation"],
};

// A modal keeps the original project, undo stack and drafts intact until the
// caller has checked the revision and accepted the complete worker response.
function run<T extends TimedBundleResult>(job:SolveRequest, signal?:AbortSignal):Promise<T|undefined> {
  if (signal?.aborted) return Promise.resolve(undefined);
  return new Promise((resolve,reject)=>{
    const importing = job.kind === "import";
    const panel = document.createElement("dialog");
    panel.id = job.kind + "-solve";
    const [progress,description,button] = messages[job.kind];
    panel.className = "modal-card calculation-progress";
    panel.setAttribute("aria-labelledby",panel.id+"-title");
    panel.innerHTML = '<h2 role="status"></h2><div><span></span><time>0 s</time></div>'+
      '<p></p><button type="button" class="btn btn-sm"></button>';
    const title = panel.querySelector("h2")!;
    title.id = panel.id+"-title";
    title.textContent = importing ? "Opening project…" : "Starting calculation…";
    panel.querySelector("span")!.textContent = importing
      ? job.file.name+" · "+Math.ceil(job.file.size/1024).toLocaleString()+" KiB"
      : job.network.nodes.length+" nodes · "+job.network.edges.length+" elements";
    const hint = panel.querySelector("p")!;
    hint.textContent = description;
    const stop = panel.querySelector("button")!;
    stop.textContent = button;
    const start = performance.now();
    const worker = new Worker(new URL("./worksheet-solve.worker.ts",import.meta.url),{type:"module"});
    const ticker = window.setInterval(()=>{
      const seconds = Math.floor((performance.now()-start)/1000);
      panel.querySelector("time")!.textContent = seconds+" s";
      if (seconds >= 30 && !hint.dataset.slow) {
        hint.dataset.slow = "true";
        hint.textContent = "Large contact models can take minutes. " + description;
      }
    },500);
    let ended=false;
    const cancel=()=>finish();
    function finish(result?:T, error?:unknown) {
      if (ended) return;
      ended=true;
      signal?.removeEventListener("abort",cancel);
      clearInterval(ticker);
      worker.terminate();
      panel.close();
      panel.remove();
      if (error!==undefined) reject(error); else resolve(result);
    }
    const fail=()=>finish(undefined,Error(importing ? "Import interrupted. The current project is unchanged. Retry opening the file."
      : "Calculation interrupted. Check the engine and retry."));
    worker.onerror=event=>{ event.preventDefault();fail(); };
    worker.onmessageerror=fail;
    worker.onmessage=({data})=>{
      if (data?.stage==="reading") title.textContent="Reading file…";
      else if (data?.stage==="solving") title.textContent=importing && job.preview ? "Reading saved results…"
        : importing && job.reducerElements?.length ? "Solving with selected reducers…" : progress;
      else if (data?.error) finish(undefined,Error(data.error));
      else if (data?.result?.bundle?.network && data.result.bundle.evaluation && Number.isFinite(data.result.solveMs) &&
        (!importing || (typeof data.result.format==="string" && Array.isArray(data.result.warnings)))) finish(data.result);
      else fail();
    };
    signal?.addEventListener("abort",cancel);
    panel.oncancel=event=>{ event.preventDefault();cancel(); };
    panel.onclose=cancel;
    stop.onclick=cancel;
    try {
      document.body.append(panel);
      panel.showModal();
      worker.postMessage(job);
    } catch (e) { finish(undefined,e); }
  });
}
