// Independent watchdog: a synchronous WASM call cannot service its own timer.
// node tests/condition-envelope-scale.mjs CONTROL CANDIDATE [--timeout-ms 30000]
import { fork } from "node:child_process";
import { parseArgs } from "node:util";

const {values, positionals} = parseArgs({
  allowPositionals:true,
  options:{"timeout-ms":{type:"string",default:"30000"}},
});
const limit = Number(values["timeout-ms"]);
if (positionals.length !== 2 || !Number.isSafeInteger(limit) || limit < 1 || limit > 300000)
  throw Error("Provide two wasm-pack directories and a timeout from 1 to 300000 ms.");

const child = fork(new URL("./condition-envelope.mjs", import.meta.url), [...positionals,"--large"]);
let pending, timer;
function arm(step) {
  clearTimeout(timer);
  pending = step;
  timer = setTimeout(() => {
    console.error(JSON.stringify({status:"timeout", timeoutMs:limit, pending}));
    process.exitCode = 124;
    child.kill("SIGKILL");
  }, limit);
}
arm({stage:"startup"});
child.on("message", arm);
child.once("exit", (code,signal) => {
  clearTimeout(timer);
  if (process.exitCode === 124) return;
  if (code !== 0) {
    console.error(JSON.stringify({status:"failed",code,signal,pending}));
    process.exitCode = code || 1;
  }
});
