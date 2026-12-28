import { readProjectBundle, type PipingBundle } from "./types.ts";
import { importNotes } from "./history.ts";
import { readWarning, warningText } from "./import-warnings.ts";
import { restoreLineSpecs, restoreLoopLine, restoreSupportLines } from "./line-spec.ts";
import { toWasmNetwork } from "./engine.ts";

type Wire = { nodes: unknown[]; edges: unknown[] };
type Response = Record<string,unknown>;

// A solver response can have nodes and edges without being an editable network.
// Validate the project fields but keep the original wire representation for Rust.
export function returnedNetwork(data: unknown) {
  if (!data || typeof data !== "object") return;
  const response = data as Response;
  const nested = response.result as Response | undefined;
  const candidate = response.network ?? response.updatedNetwork ?? nested?.network ??
    (response.fluid && response.materials && response.conditions ? response : undefined);
  if (!candidate) return;
  readProjectBundle({network:candidate});
  return candidate as Wire;
}

// Carry assignments only through a command based on the exact open network.
// A returned import carries its own source warnings, never those of a prior file.
const derivedCommands = new Set([
  "optimizeDiameters", "placeSupports", "optimizeSupports", "optimizeSupportsExact",
  "relievePumpNozzles", "sizeExpansionLoop",
]);

export function describeReturn(raw:string, data:unknown, source:PipingBundle, result:PipingBundle) {
  const request=JSON.parse(raw);
  const net=source.network;
  const target=result.network;
  if (derivedCommands.has(request.command) && request.network && JSON.stringify(request.network)===JSON.stringify(toWasmNetwork(net))) {
    if (request.command==="sizeExpansionLoop") {
      restoreLineSpecs(net,target);
      restoreLoopLine(net,target,request.edgeId ?? request.edge_id);
    } else restoreSupportLines(net,target);
    Object.assign(result,importNotes(source));
    return { replacement:false, note:"Based on the current network. Review drawing assignments on changed runs." };
  }
  const format = request.command==="importPcf" ? "pcf" :
    request.command==="importCii" || request.command==="importCaesarXml" ? "cii" : undefined;
  if (format) {
    const warnings=(data as Response).warnings;
    const records=Array.isArray(warnings) ? warnings.map(readWarning) : [];
    Object.assign(result,{importFormat:format,importWarningRecords:records,importWarnings:records.map(warningText)});
  }
  const counts: [number, string][] = [
    [net.edges.filter(e => e.lineSpec).length, "line assignments"],
    [net.edges.filter(e => e.verticalPump).length, "vertical pump declarations"],
    [net.edges.filter(e => e.pumpDrawing).length, "pump drawings"],
    [net.edges.filter(e => e.strainer).length, "strainers"],
    [net.plantEquipment?.length ?? 0, "equipment records"],
    [net.pipingClasses?.length ?? 0, "piping classes"],
    [net.linePlans?.length ?? 0, "line plans"],
  ];
  const dropped = counts.filter(([n]) => n > 0).map(([n, label]) => label + " (" + n + ")");
  const note = [
    "Replaces all network inputs.",
    dropped.length ? "Replaces drawing data including " + dropped.join(", ") + "." : "",
    result.importWarnings?.length ? "Review " + result.importWarnings.length + " import warnings." : "",
    "Detaches external references. Check the retained project title block.",
  ].filter(Boolean).join(" ");
  return { replacement:true, note };
}
