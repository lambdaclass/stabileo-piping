import init, { compare_caesar_exports, compare_caesar_trial, version } from "./wasm/piping_wasm.js";
import { sha256Hex } from "./offline/snapshot.ts";
import { difference, type Report } from "./commercial-benchmark.ts";
import { changes, readReducers, readOutlets, describeTrial, type TrialSettings } from "./commercial-trial.ts";
async function local(file: Blob) {
  if (!file.size || file.size > 32 * 1024 * 1024)
    throw Error("Each local file must be nonempty and at most 32 MiB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), hash: sha256Hex(bytes) };
}
type Request = {
  input: Blob;
  output: Blob;
  fittings?: Blob;
  bilinear: boolean;
  frictionless: boolean;
  mode: string;
  synthetic: boolean;
};
self.onmessage = async ({ data }: { data: Request }) => {
  try {
    const [input, output, table] = await Promise.all([
      local(data.input),
      local(data.output),
      data.fittings ? local(data.fittings) : undefined,
      init(),
    ]);
    const settings: TrialSettings = {
      bilinear: data.bilinear,
      frictionless: data.frictionless,
      plainJunctions: data.mode === "plain",
      inferReducers: data.mode === "infer",
      reducers: table ? readReducers(table.text) : [],
      outlets: table && data.mode === "outlets" ? readOutlets(table.text) : [],
    };
    if (!table && ["report", "outlets"].includes(data.mode))
      throw Error("Select the matching metric fitting report.");
    const base = JSON.parse(compare_caesar_exports(input.text, output.text, false));
    const trial = !!describeTrial(settings);
    const result = trial
      ? JSON.parse(compare_caesar_trial(input.text, output.text, JSON.stringify(settings)))
      : base;
    if (result.status !== "ok")
      throw Error(
        trial
          ? "Trial withheld · " +
              result.message +
              (base.status === "ok" ? " Run the base model separately." : " Base withheld · " + base.message)
          : result.message,
      );
    const report: Report = {
      ...result.data,
      inputSha256: input.hash,
      outputSha256: output.hash,
      version: version(),
      synthetic: data.synthetic || output.text.includes("Synthetic UI exercise."),
    };
    for (const c of report.cases) for (const r of c.rows) difference(r, {});
    if (trial) {
      report.trial = {
        settings,
        reportSha256: table?.hash,
        cases: base.data ? changes(base.data, report) : [],
        baselineError: base.data ? undefined : base.message,
      };
      if (settings.bilinear && !report.bilinear)
        throw Error("No bilinear stops found. Clear Bilinear stops and compare again.");
      if (settings.inferReducers && !report.notes.some((n) => n.startsWith("ciiXmlReducerInferred")))
        throw Error("No supported reducer candidates found in this input.");
    }
    self.postMessage({ report });
  } catch (err) {
    self.postMessage({ error: err instanceof Error ? err.message : String(err) });
  }
};
