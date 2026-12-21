import { engine } from "./engine.ts";
import { summarizeSize } from "./pipe-study.ts";
import type { PipingNetwork } from "./types.ts";

self.onmessage = async ({ data }: { data: PipingNetwork }) => {
  try {
    await engine.init();
    const { bundle } = await engine.evaluate(data);
    const { status, ratio, velocity, issues, review } = summarizeSize(bundle);
    const approvals = bundle.evaluation.stress.pumpChecks?.filter(
      (p) => p.passed && p.requiresPurchaserApproval,
    ).length;
    self.postMessage({ status, ratio, velocity, approvals, notes: [...review, ...issues.map((i) => i.message)] });
  } catch (e) {
    self.postMessage({ error: String(e) });
  }
};
