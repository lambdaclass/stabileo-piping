import init from "./wasm/piping_wasm.js";
import { solveFrame } from "./structure-exchange-frame.ts";
import { solveCoupled, solveFeedback } from "./structure-exchange-coupled.ts";
import { solveSecondOrder } from "./structure-exchange-pdelta.ts";
import type { PipingNetwork } from "./types.ts";
import type { RackAction } from "./structure-exchange-actions.ts";
import type { Exchange } from "./structure-exchange.ts";

type Job = {model:string; exchange:Exchange; densityKgM3?:number} & (
  {mode:"linear"|"second"} | {mode:"coupled"|"feedback"; network:PipingNetwork; actions?:RackAction[];allowOffsets?:boolean}
);

self.onmessage = async ({data}:MessageEvent<Job>) => {
  try {
    await init();
    if (data.mode==="feedback") self.postMessage({feedback:await solveFeedback(data.model,data.exchange,data.network,data.densityKgM3,data.actions,data.allowOffsets)});
    else if (data.mode==="second") self.postMessage({secondOrder:await solveSecondOrder(data.model,data.exchange,data.densityKgM3)});
    else if (data.mode==="coupled") self.postMessage({coupled:await solveCoupled(data.model,data.exchange,data.network,data.densityKgM3,data.actions,data.allowOffsets)});
    else self.postMessage({report:await solveFrame(data.model,data.exchange,data.densityKgM3)});
  } catch (e) { self.postMessage({error:String(e)}); }
};
