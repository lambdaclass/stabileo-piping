import { calculatedFile, checkRecord, recordMismatch } from "./calculation-record.ts";

// Structured cloning captures both the model and the result at click time.
// Keep canonicalization, the digest and formatting off the UI thread.
self.onmessage = async ({ data }) => {
  try {
    let text: string;
    if (data.copy) {
      const original = JSON.parse(await data.copy.text());
      if (!await checkRecord(original)) throw Error(recordMismatch);
      text = JSON.stringify({ ...original, reportInfo:data.reportInfo }, null, 2);
    } else {
      text = await calculatedFile(data.project);
    }
    self.postMessage({ file: new Blob([text], { type: "application/json;charset=utf-8" }) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
