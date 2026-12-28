import { computeSheets } from "./support-sheets.ts";
import { engine } from "./engine.ts";
import { importNotes, type ImportNotes } from "./history.ts";
import { parseReportInfo, type ReportInfo } from "./report-info.ts";
import type { SolveRequest } from "./worksheet-solve.ts";

// Keep the source and any previous evaluation off the UI thread. Only carry
// author metadata and import provenance across the fresh solve.
async function readProject({ file, reducerElements, preview }: Extract<SolveRequest, { kind: "import" }>) {
  self.postMessage({stage:"reading"});
  const content = await file.text();
  self.postMessage({stage:"solving"});
  const ciiName = file.name.replace(/\.(xml|cii)$/i, "");
  const xml = content.trimStart().startsWith("<");
  let notes: ImportNotes = {};
  let reportInfo: ReportInfo | undefined;
  const res = await engine.importText(content, {ciiName, reducerElements}, source => {
    notes = importNotes(source);
    reportInfo = parseReportInfo(source.reportInfo);
  });
  const { teeConditionId } = notes;
  if (!res.bundle.teeConditionId && teeConditionId &&
      res.bundle.network.conditions.some(c => c.id === teeConditionId)) {
    res.bundle.teeConditionId = teeConditionId;
  }
  if (notes.importWarnings && !preview) {
    res.bundle.importFormat = notes.importFormat;
    const previous = new Set(notes.importWarnings);
    res.bundle.importWarnings = [...notes.importWarnings, ...res.warnings.filter(w => !previous.has(w))];
    if (notes.importWarningRecords) {
      res.bundle.importWarningRecords = [...notes.importWarningRecords, ...(res.bundle.importWarningRecords ?? [])];
    }
  }
  return {...res, reportInfo, xml};
}

// One worker per attempt. Termination interrupts even a synchronous WASM solve.
self.onmessage = async ({data}:{data:SolveRequest}) => {
  try {
    if (data.kind !== "import" || !data.preview) {
      await engine.init();
      if (engine.mode !== "wasm") throw Error("Unable to load the calculation engine.");
    }
    if (data.kind === "import") {
      self.postMessage({result:await readProject(data)});
    } else if (data.kind === "sheets") {
      self.postMessage({stage:"solving"});
      self.postMessage({result:await computeSheets(data)});
    } else if (data.kind === "console") {
      self.postMessage({stage:"solving"});
      self.postMessage({result:await engine.evaluateWireNetwork(data.network)});
    } else {
      self.postMessage({stage:"solving"});
      const format = data.kind === "worksheet" ? undefined : data.importFormat;
      self.postMessage({result:await engine.evaluateStored(data.network, format, data.kind === "edit")});
    }
  } catch (e) {
    self.postMessage({error:e instanceof Error ? e.message : String(e)});
  }
};
