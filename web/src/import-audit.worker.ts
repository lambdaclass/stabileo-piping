import {compareRestraints} from "./restraint-trials.ts";
import {checkSupportSheets} from "./import-boundaries.ts";
import initWasm, {execute_command_json,version} from "./wasm/piping_wasm.js";
import {toWasmNetwork} from "./engine.ts";
import {fingerprint} from "./offline/snapshot.ts";
import {compareReceived,roundTrip} from "./import-audit-roundtrip.ts";

self.onmessage = async ({data}) => {
  try {
    await initWasm();
    if(data.format==="restraint-trials"){
      self.postMessage({report:compareRestraints(data.net,data.inputs,execute_command_json)});
      return;
    }
    const network=toWasmNetwork(data.net);
    if (data.format==="boundaries") {
      self.postMessage({checks:checkSupportSheets(network,execute_command_json)});
      return;
    }
    if (data.format==="received") {
      const audit=await compareReceived(network,data.file,execute_command_json,data.tie);
      self.postMessage({audit:{...audit,engine:version()}});
      return;
    }
    const {content,audit} = roundTrip(network,data.format,execute_command_json);
    self.postMessage({audit:{...audit,engine:version(),fileSha256:await fingerprint(content)},content});
  } catch (e) { self.postMessage({error:String(e)}); }
};
