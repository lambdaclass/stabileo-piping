import {engine, type SheetOccasionalInput} from "./engine.ts";
import type {PipingNetwork} from "./types.ts";
import type {SupportSheets} from "./reports.ts";

export type SheetInputs = {network:PipingNetwork; occasional:SheetOccasionalInput[]; omitted:string[]};

// The interactive report and the large-model export worker must use exactly
// the same cases, warnings and envelope. Placement stays in the workbench.
export async function computeSheets({network, occasional, omitted}:SheetInputs):Promise<SupportSheets> {
  const sheets = [];
  for (let i=0; i<Math.max(1,network.conditions.length); i++) {
    const sheet = await engine.supportLoadSheet(network, i, occasional);
    if (omitted.length) {
      sheet.warnings.push(`Unverified occasional cases omitted from the sheet and transfers: ${omitted.join(", ")}.`);
      // The original bare fragment predates this warning. Rebuild its header too.
      if (sheet.stabileoFragment) {
        try {
          sheet.stabileoFragment = (await engine.exportStabileoLoads(sheet, {})).fragment;
        } catch (err) {
          delete sheet.stabileoFragment;
          sheet.transferIssue = err instanceof Error ? err.message : String(err);
        }
      }
    }
    sheets.push(sheet);
  }
  const result:SupportSheets = {sheets};
  if (sheets.length > 1) {
    try {
      result.envelope = await engine.supportLoadEnvelope(sheets);
    } catch (err) {
      result.envelopeStatus = `Support load envelope not available: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  return result;
}
