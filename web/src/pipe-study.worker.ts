import { engine } from "./engine.ts";
import { fingerprint } from "./offline/snapshot.ts";
import { resizePipes, studyPipes, summarizeSize, type StudyRequest, type StudyRow } from "./pipe-study.ts";
import { STANDARD_SCHEDULES } from "./types.ts";
import { pipe_metal_area_m2 } from "./wasm/piping_wasm.js";

self.onmessage = async ({data}: MessageEvent<StudyRequest>) => {
  const {network, ids, dn} = data;
  try {
    const { version } = await engine.init();
    studyPipes(network, ids);
    // Both sides go through the normal live solve, even for a saved bundle.
    const base = (await engine.evaluate(network)).bundle;
    const current = summarizeSize(base);
    current.networkSha256 = await fingerprint(JSON.stringify(network));
    const rows = [current];
    for (const schedule of STANDARD_SCHEDULES) {
      const size = { dn, schedule };
      try {
        const draft = resizePipes(network, ids, size, pipe_metal_area_m2);
        if (!draft.changed.length) continue;
        const result = (await engine.evaluate(draft.network)).bundle;
        const row = summarizeSize(result, base);
        row.size = size;
        row.changed = draft.changed;
        row.review.unshift(...draft.review);
        row.networkSha256 = await fingerprint(JSON.stringify(draft.network));
        rows.push(row);
      } catch (error) {
        rows.push({ size, changed: [], status: "unavailable", issues: [], review: [], error: String(error) } satisfies StudyRow);
      }
    }
    self.postMessage({rows, version});
  } catch (error) {
    self.postMessage({error: String(error)});
  }
};
