import initWasm, {execute_command_json,version} from "./wasm/piping_wasm.js";
import {toWasmNetwork} from "./engine.ts";
import {fingerprint} from "./offline/snapshot.ts";
import {roundTrip} from "./import-audit-roundtrip.ts";

self.onmessage = async ({data}) => {
  try {
    await initWasm();
    const {content,audit} = roundTrip(toWasmNetwork(data.net),data.format,execute_command_json);
    self.postMessage({audit:{...audit,engine:version(),fileSha256:await fingerprint(content)},content});
  } catch (e) { self.postMessage({error:String(e)}); }
};
